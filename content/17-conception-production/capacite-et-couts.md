---
id: prod-capacite-couts
titre: "La facture du cluster double alors que le trafic est stable : où cherches-tu ?"
niveau: 4
tags: [capacite, couts, requests, autoscaling]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais ce qu'on paie réellement dans un cluster : des nœuds, et
ce qui remplit les nœuds, ce sont les requests, pas la consommation. Il attend une
méthode en trois leviers et un ordre pour les actionner. La réponse qui l'inquiète est
« on prend des instances moins chères », qui ne regarde pas pourquoi les nœuds sont pleins.

## Réponse en 30 secondes

On paie des nœuds, et un nœud est plein quand la somme des requests atteint sa capacité
allouable, même si rien n'y consomme. Je cherche donc d'abord l'écart entre ce que les
Pods réservent et ce qu'ils utilisent. Premier levier, ajuster les requests sur la
consommation mesurée, avec les recommandations d'un VerticalPodAutoscaler en mode `Off`.
Deuxième levier, remplir les nœuds : un autoscaler de nœuds qui consolide retire ceux qui
sont sous-utilisés. Troisième levier, suivre la demande : un HorizontalPodAutoscaler
réduit les réplicas aux heures creuses, et l'autoscaler de nœuds suit. Je commence par les
requests, parce que les deux autres leviers raisonnent sur elles : des requests fausses
rendent tout le reste aveugle.

## Comprendre

Dans le laboratoire, un Deployment `gourmand` demande sept réplicas qui réservent chacun
six CPU. Six démarrent, le septième reste `Pending` avec le motif `Insufficient cpu`. Au
même instant, `kubectl top` montre le nœud `kubebank-worker` à moins de 1 % de CPU, et
chaque Pod consomme un millième de CPU. Le nœud est plein pour le scheduler et vide pour
le noyau. Sur un cloud, un autoscaler de nœuds achèterait une machine de plus pour ce septième Pod.

Ce décalage a une cause précise. Le scheduler ne regarde jamais la consommation : il
additionne les requests des Pods d'un nœud et refuse de dépasser la capacité allouable.
L'autoscaler de nœuds fait de même. La documentation le dit pour l'ajout comme pour le
retrait de nœuds : seules les requests comptent, pas l'usage réel. Une request trop
large se paie donc deux fois, en nœuds achetés et en nœuds jamais retirés.

La capacité allouable est elle-même inférieure à la capacité de la machine. Le kubelet
en retire ce qu'il réserve au système, à lui-même et au seuil d'éviction. L'exemple de la
documentation part d'un nœud de 16 CPU et 32 Gi et aboutit à 14,5 CPU et 28,5 Gi
allouables : environ 9 % du CPU et 11 % de la mémoire ne sont pas vendables aux Pods.

Les trois leviers se comparent sur ce qu'ils corrigent et ce qu'ils risquent.

| Levier | Ce qu'il corrige | Outil | Risque |
|---|---|---|---|
| Ajuster les requests | l'écart entre réservé et consommé | VerticalPodAutoscaler | une request trop basse expose le Pod à l'éviction ou au manque de CPU |
| Remplir les nœuds | les nœuds à moitié vides | consolidation par l'autoscaler de nœuds | des Pods déplacés, donc redémarrés |
| Suivre la demande | la capacité payée la nuit | HorizontalPodAutoscaler et autoscaler de nœuds | le délai d'arrivée d'un nœud au retour du trafic |

Pour l'autoscaler de nœuds, la documentation présente deux projets soutenus par le SIG
Autoscaling. Cluster Autoscaler ajoute et retire des nœuds dans des groupes préconfigurés
et s'intègre à de nombreux fournisseurs. Karpenter provisionne directement des machines à
partir de contraintes, sans groupes homogènes à déclarer, et gère aussi le renouvellement
des nœuds. Mon choix suit le fournisseur : Karpenter là où une intégration existe et où
la variété des tailles de machines compte, Cluster Autoscaler ailleurs. Leur
fonctionnement est comparé dans [[res-ca-karpenter]].

Je commence toujours par les requests. C'est un jugement, et son critère est l'ordre des
dépendances : la consolidation et l'autoscaling calculent sur les requests, donc les
corriger d'abord rend les deux autres leviers justes.

## Vérifie-le toi-même

Déploie sept Pods qui réservent six CPU chacun et ne font rien. Les workers du laboratoire
ont seize CPU : prédis combien de Pods démarrent.

```bash
kubectl create namespace demo-prod-capa
kubectl apply -n demo-prod-capa -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: gourmand
spec:
  replicas: 7
  selector:
    matchLabels: {app: gourmand}
  template:
    metadata:
      labels: {app: gourmand}
    spec:
      containers:
        - name: pause
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          command: ["/agnhost", "pause"]
          resources:
            requests: {cpu: "6", memory: 64Mi}
EOF
kubectl -n demo-prod-capa get pods --field-selector status.phase=Pending
kubectl -n demo-prod-capa get events --field-selector reason=FailedScheduling -o custom-columns=MESSAGE:.message
```

- `-n demo-prod-capa` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--field-selector status.phase=Pending` : ne garde que les Pods sans nœud ;
  `--field-selector reason=FailedScheduling` ne garde que les événements du scheduler.
- `-o custom-columns=MESSAGE:.message` : n'affiche que le message de l'événement.

```console
NAME                        READY   STATUS    RESTARTS   AGE
gourmand-6cb446b756-g8vkz   0/1     Pending   0          20s
MESSAGE
0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
```

Deux Pods de six CPU tiennent sur un nœud de seize, pas trois. Compare maintenant ce que
le scheduler compte et ce que le noyau mesure. Attends une minute que les métriques
arrivent.

```bash
kubectl describe node kubebank-worker | grep -A5 "Allocated resources"
kubectl top nodes
kubectl -n demo-prod-capa top pods
kubectl delete namespace demo-prod-capa
```

- `-A5` : `grep` affiche aussi les cinq lignes qui suivent la ligne trouvée.
- `top nodes` et `top pods` : la consommation mesurée, fournie par metrics-server.

```console
Allocated resources:
  (Total limits may be over 100 percent, i.e., overcommitted.)
  Resource           Requests      Limits
  --------           --------      ------
  cpu                12100m (75%)  0 (0%)
  memory             178Mi (0%)    0 (0%)
NAME                     CPU(cores)   CPU(%)   MEMORY(bytes)   MEMORY(%)   
kubebank-control-plane   188m         1%       606Mi           1%          
kubebank-worker          33m          0%       176Mi           0%          
kubebank-worker2         41m          0%       210Mi           0%          
kubebank-worker3         38m          0%       171Mi           0%          
NAME                        CPU(cores)   MEMORY(bytes)   
gourmand-6cb446b756-2tcfp   1m           6Mi             
gourmand-6cb446b756-6dcbr   1m           6Mi             
gourmand-6cb446b756-h2859   1m           6Mi             
```

Le nœud `kubebank-worker` est réservé à 75 % et utilisé à moins de 1 %, 33 millièmes sur
seize CPU. Sur ce laboratoire neuf, les deux Pods de démonstration pèsent 12 000 des 12 100 millièmes réservés ;
les 100 restants sont ceux de `kindnet`, le seul Pod système du nœud qui demande du CPU. Chaque Pod réserve 6000 millièmes de CPU et en consomme un. Les colonnes de `describe node` et de `top nodes` ne
mesurent pas la même chose, et c'est la première qui décide des achats.

## Idée reçue

« Le cluster est à 20 % de CPU, donc il reste de la place. » La consommation ne dit rien
de la place. Le scheduler place un Pod selon les requests déjà réservées sur le nœud, et
un cluster consommé à 20 % peut refuser le prochain Pod. La mesure utile est le rapport
entre les requests et la capacité allouable, puis l'écart entre requests et consommation,
application par application.

## Relances probables

- **Gros nœuds ou petits nœuds ?** Les réservations du système et les Pods de DaemonSet se
  paient une fois par nœud, donc de gros nœuds diluent ce coût fixe. En échange, la perte
  d'un nœud emporte plus de Pods, et la limite de 110 Pods par nœud plafonne le remplissage.
- **Le VerticalPodAutoscaler redémarre-t-il mes Pods ?** Cela dépend de son mode. En mode
  `Off`, il calcule des recommandations sans rien modifier. Les autres modes appliquent
  les valeurs, à la création, par recréation ou par redimensionnement en place, comme le montre [[res-vpa]].
- **Comment éviter que la consolidation coupe le service ?** Elle évince des Pods par
  l'API d'éviction, donc un PodDisruptionBudget la borne, comme dans [[prod-deployment-pret]].
- **Et la marge pour une zone perdue ?** Elle se paie aussi, et se calcule dans
  [[prod-ha-multi-zones]].

## Ce qui distingue une réponse senior

Une réponse senior fait le calcul du remplissage. Le projet supporte au plus 110 Pods par
nœud. Sur un nœud de 16 CPU, il faut donc des Pods de 145 millièmes en moyenne pour que
le CPU soit plein avant la limite de Pods. Avec des Pods de 50 millièmes, les 110 Pods
réservent 5,5 CPU, et les deux tiers du nœud ne peuvent pas être vendus : de petits Pods
appellent de petits nœuds. Elle ajoute la part fixe de chaque nœud, 9 % du CPU et 11 % de
la mémoire dans l'exemple de la documentation, et ne promet aucune économie chiffrée
avant d'avoir mesuré l'écart entre requests et consommation sur plusieurs semaines. Elle
rappelle enfin que baisser une request de mémoire est le geste risqué : un Pod qui
dépasse sa request est parmi les premiers évincés quand le nœud manque de mémoire.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-requests-are-scheduled — Resource Management for Pods and Containers, section « How Pods with resource requests are scheduled » : le scheduler vérifie que la somme des requests tient dans la capacité du nœud, même si la consommation réelle est faible.
- #link https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/#node-allocatable — Reserve Compute Resources for System Daemons, section « Node Allocatable » : la capacité allouable est la capacité moins les réservations et le seuil d'éviction, et le scheduler ne la dépasse pas.
- #link https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/#example-scenario — Reserve Compute Resources for System Daemons, section « Example Scenario » : un nœud de 16 CPU et 32 Gi donne 14,5 CPU et 28,5 Gi allouables.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/#consolidation — Node Autoscaling, section « Node consolidation » : la consolidation, comme le provisionnement, ne considère que les requests des Pods et pas leur usage réel.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-autoscaling/#autoscalers — Node Autoscaling, section « Autoscalers » : Cluster Autoscaler et Karpenter, leurs différences de périmètre, de groupes de nœuds et d'intégrations.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/#update-modes — Vertical Pod Autoscaling, section « Update modes » : le mode `Off` calcule des recommandations sans modifier les Pods.
- #link https://kubernetes.io/docs/setup/best-practices/cluster-large/ — Considerations for large clusters : au plus 110 Pods par nœud.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#pod-selection-for-kubelet-eviction — Node-pressure Eviction, section « Pod selection for kubelet eviction » : les Pods dont l'usage dépasse les requests sont évincés en premier.
