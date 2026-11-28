---
id: sched-cordon-drain
titre: "Que font exactement kubectl cordon et kubectl drain ?"
niveau: 3
tags: [drain, cordon, maintenance, eviction]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui se passe objet par objet quand on sort un nœud du
service : un champ sur le Node pour `cordon`, une éviction par Pod pour `drain`. Il attend
les trois familles de Pods que `drain` refuse par défaut et le rôle du PodDisruptionBudget.
La réponse qui l'inquiète est « drain déplace les Pods sur les autres nœuds ».

## Réponse en 30 secondes

`kubectl cordon` écrit `spec.unschedulable: true` dans l'objet Node. Le control plane y
ajoute un taint `NoSchedule`, le scheduler n'y place plus rien, et les Pods en place ne
bougent pas. `kubectl drain` cordonne le nœud, puis demande l'éviction de chaque Pod par
l'API d'éviction, qui respecte les PodDisruptionBudgets et le délai d'arrêt des Pods, et
attend qu'ils aient disparu. Les contrôleurs recréent les Pods, que le scheduler place
ailleurs. Par défaut, `drain` refuse d'agir s'il trouve des Pods de DaemonSet, des Pods
avec un volume `emptyDir` ou des Pods sans contrôleur, parce que chacun demande une
décision explicite. `kubectl uncordon` rouvre le nœud, mais ne ramène aucun Pod.

## Comprendre

Dans le laboratoire, `kubebank-worker2` héberge deux Pods du Deployment `web` et un Pod
`seul`, créé à la main, qui monte un volume `emptyDir`. Tu dois sortir ce nœud du service
pour une maintenance. L'opération se fait en deux gestes, et le schéma montre ce que le
second déclenche.

```diagram
type: sequence
caption: kubectl drain enchaîne lui-même les appels. Il cordonne le nœud, demande une éviction par Pod, puis attend. Les remplaçants sont créés par les contrôleurs, pas par drain.
actors: [kubectl, kube-apiserver, controller-manager, kubelet]
steps:
  - "kubectl -> kube-apiserver: PATCH Node : unschedulable = true"
  - "controller-manager -> kube-apiserver: taint unschedulable:NoSchedule"
  - "kubectl -> kube-apiserver: liste les Pods du nœud"
  - "kubectl => kube-apiserver: POST eviction, une par Pod"
  - "note kube-apiserver: budget dépassé : 429, nouvel essai"
  - "kube-apiserver -> kubelet: watch : Pod à arrêter"
  - "note kubelet: preStop, SIGTERM, délai de grâce"
  - "controller-manager -> kube-apiserver: crée le Pod remplaçant"
  - "kubectl -> kube-apiserver: attend la disparition des Pods"
```

Le premier geste, `cordon`, ne touche qu'à l'objet Node. Le champ `spec.unschedulable`
passe à `true`, et le contrôleur de nœuds pose le taint
`node.kubernetes.io/unschedulable:NoSchedule`, ce qui correspond aux étapes 1 et 2.
`kubectl get nodes` affiche alors `SchedulingDisabled`. Rien n'est arrêté : l'effet
`NoSchedule` ne concerne que les nouveaux Pods. C'est l'outil pour geler un nœud suspect
sans perturber ce qui tourne.

Le second geste, `drain`, commence par le même cordon, puis fait le tri des Pods du nœud.
Trois familles l'arrêtent tant que tu n'as pas donné ton accord par une option. Les Pods
d'un DaemonSet ne peuvent pas être évacués, car leur contrôleur les recréerait aussitôt
sur le même nœud en ignorant le cordon : `--ignore-daemonsets` les laisse en place. Les
Pods qui utilisent un `emptyDir` perdraient ces données, qui vivent sur le disque du
nœud : `--delete-emptydir-data` l'accepte. Les Pods sans contrôleur ne seraient recréés
par personne : `--force` accepte de les perdre.

Pour les autres, `drain` envoie une demande d'éviction par Pod, à l'étape 4. L'API server
consulte les PodDisruptionBudgets : si le budget de l'application est épuisé, il répond
429 et `kubectl` réessaie cinq secondes plus tard, indéfiniment par défaut. Une éviction
acceptée est une suppression ordinaire, avec le hook `preStop` et le délai de grâce. Le
contrôleur propriétaire voit qu'un Pod manque et en crée un autre, que le scheduler place
sur un nœud ouvert. Ce n'est donc pas un déplacement : le remplaçant a un autre nom et une
autre adresse IP, et il démarre pendant que l'ancien s'arrête.

Deux conséquences pratiques en découlent. Toute la logique est dans `kubectl`, pas dans le
cluster : si tu interromps la commande, le nœud reste cordonné et à moitié vidé. Et une
application à un seul réplica subit une coupure, puisque rien ne garantit que le
remplaçant soit prêt avant l'arrêt de l'ancien.

## Vérifie-le toi-même

Crée six Pods `web`, et un Pod `seul` avec un `emptyDir`, épinglé sur `kubebank-worker2`.

```bash
kubectl create namespace demo-sched
kubectl -n demo-sched create deployment web --replicas=6 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: seul
spec:
  nodeSelector:
    kubernetes.io/hostname: kubebank-worker2
  volumes:
  - name: tampon
    emptyDir: {}
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    volumeMounts:
    - name: tampon
      mountPath: /tampon
EOF
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched wait --for=condition=Ready pod/seul --timeout=60s
```

- `-n demo-sched` : le namespace de travail.
- `--replicas=6` : six Pods identiques.
- `--image=...` : l'image de test agnhost ; `--` sépare la commande du conteneur, ici
  `pause`, qui ne fait qu'attendre.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : pas plus de
  soixante secondes.

Cordonne le nœud, puis lis ce qui a changé dans l'objet Node. Prédis l'état des Pods déjà
présents.

```bash
kubectl cordon kubebank-worker2
kubectl get nodes
kubectl get node kubebank-worker2 -o jsonpath='{.spec.unschedulable}{"\n"}{.spec.taints}{"\n"}'
kubectl -n demo-sched get pods --field-selector spec.nodeName=kubebank-worker2
```

- `-o jsonpath='...'` : affiche le champ `spec.unschedulable`, puis la liste des taints.
- `--field-selector spec.nodeName=kubebank-worker2` : ne garde que les Pods de ce nœud.

```console
node/kubebank-worker2 cordoned
NAME                     STATUS                     ROLES           AGE   VERSION
kubebank-control-plane   Ready                      control-plane   25m   v1.37.0
kubebank-worker          Ready                      <none>          25m   v1.37.0
kubebank-worker2         Ready,SchedulingDisabled   <none>          25m   v1.37.0
kubebank-worker3         Ready                      <none>          25m   v1.37.0
true
[{"effect":"NoSchedule","key":"node.kubernetes.io/unschedulable","timeAdded":"2026-11-27T22:14:46Z"}]
NAME                   READY   STATUS    RESTARTS   AGE
seul                   1/1     Running   0          1s
web-75bbbb76bc-dmwsp   1/1     Running   0          1s
web-75bbbb76bc-zd69h   1/1     Running   0          1s
```

Les trois Pods tournent toujours. Lance maintenant `drain` sans option.

```bash
kubectl drain kubebank-worker2
```

```console
node/kubebank-worker2 already cordoned
error: unable to drain node "kubebank-worker2" due to error: [cannot delete Pods with local storage (use --delete-emptydir-data to override): demo-sched/seul, cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): kube-system/kindnet-lnddj, kube-system/kube-proxy-4wwn5], continuing command...
There are pending nodes to be drained:
 kubebank-worker2
cannot delete Pods with local storage (use --delete-emptydir-data to override): demo-sched/seul
cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): kube-system/kindnet-lnddj, kube-system/kube-proxy-4wwn5
```

`drain` n'a évincé personne : il refuse de commencer tant qu'un Pod du nœud demande une
décision. Donne les trois accords.

```bash
kubectl drain kubebank-worker2 --ignore-daemonsets --delete-emptydir-data --force
kubectl get pods -A --field-selector spec.nodeName=kubebank-worker2
kubectl -n demo-sched get pods -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName --no-headers | sort -k2
```

- `--ignore-daemonsets` : laisse en place les Pods gérés par un DaemonSet.
- `--delete-emptydir-data` : accepte de perdre le contenu des volumes `emptyDir`.
- `--force` : accepte de supprimer les Pods qu'aucun contrôleur ne recréera.
- `-A` : liste les Pods de tous les namespaces.
- `--no-headers` : retire la ligne d'en-tête ; `sort -k2` trie sur la deuxième colonne,
  le nœud.

```console
node/kubebank-worker2 already cordoned
Warning: deleting Pods that declare no controller: demo-sched/seul; ignoring DaemonSet-managed Pods: kube-system/kindnet-lnddj, kube-system/kube-proxy-4wwn5
evicting pod demo-sched/web-75bbbb76bc-zd69h
evicting pod demo-sched/web-75bbbb76bc-dmwsp
evicting pod demo-sched/seul
pod/seul evicted
pod/web-75bbbb76bc-zd69h evicted
pod/web-75bbbb76bc-dmwsp evicted
node/kubebank-worker2 drained
NAMESPACE     NAME               READY   STATUS    RESTARTS   AGE
kube-system   kindnet-lnddj      1/1     Running   0          25m
kube-system   kube-proxy-4wwn5   1/1     Running   0          25m
web-75bbbb76bc-6ttkz   kubebank-worker
web-75bbbb76bc-c4psf   kubebank-worker
web-75bbbb76bc-ndpw9   kubebank-worker
web-75bbbb76bc-65pjx   kubebank-worker3
web-75bbbb76bc-t5tsm   kubebank-worker3
web-75bbbb76bc-zczn4   kubebank-worker3
```

Il ne reste sur le nœud que les deux Pods de DaemonSet. Les deux Pods `web` évincés ont
des remplaçants sur les autres workers, sous de nouveaux noms. Le Pod `seul` a disparu
pour de bon. Ajoute un budget qui n'autorise aucune éviction, puis tente de vider
`kubebank-worker3` avec un délai de douze secondes.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  maxUnavailable: 0
  selector:
    matchLabels:
      app: web
EOF
kubectl drain kubebank-worker3 --ignore-daemonsets --timeout=12s
```

- `--timeout=12s` : abandonne après douze secondes ; sans cette option, `drain` réessaie
  sans limite.

```console
node/kubebank-worker3 cordoned
Warning: ignoring DaemonSet-managed Pods: kube-system/kindnet-89pbp, kube-system/kube-proxy-wsl5j
evicting pod demo-sched/web-75bbbb76bc-zczn4
evicting pod demo-sched/web-75bbbb76bc-65pjx
evicting pod demo-sched/web-75bbbb76bc-t5tsm
error when evicting pods/"web-75bbbb76bc-zczn4" -n "demo-sched" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
error when evicting pods/"web-75bbbb76bc-t5tsm" -n "demo-sched" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
error when evicting pods/"web-75bbbb76bc-65pjx" -n "demo-sched" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.
evicting pod demo-sched/web-75bbbb76bc-zczn4
evicting pod demo-sched/web-75bbbb76bc-65pjx
evicting pod demo-sched/web-75bbbb76bc-t5tsm
[…]
error: unable to drain node "kubebank-worker3" due to error: [error when evicting pods/"web-75bbbb76bc-zczn4" -n "demo-sched": global timeout reached: 12s, error when evicting pods/"web-75bbbb76bc-t5tsm" -n "demo-sched": global timeout reached: 12s, error when evicting pods/"web-75bbbb76bc-65pjx" -n "demo-sched": global timeout reached: 12s], continuing command...
```

La sortie est raccourcie : `kubectl` retente toutes les cinq secondes jusqu'au délai. Le
drain échoue, et le nœud reste cordonné avec ses trois Pods. Rouvre les deux nœuds,
attends quelques secondes, et compte les Pods par nœud. Prédis si `kubebank-worker2`, vide
et rouvert, récupère des Pods.

```bash
kubectl uncordon kubebank-worker2 kubebank-worker3
kubectl -n demo-sched get pods -o custom-columns=NODE:.spec.nodeName --no-headers | sort | uniq -c
```

- `kubectl uncordon` : remet `spec.unschedulable` à faux sur chaque nœud cité.
- `sort | uniq -c` : trie puis compte les lignes identiques ; `-c` affiche le compte.

```console
node/kubebank-worker2 uncordoned
node/kubebank-worker3 uncordoned
      3 kubebank-worker
      3 kubebank-worker3
```

Le nœud rouvert reste vide. Supprime le namespace ; les deux nœuds sont déjà rouverts.

```bash
kubectl delete namespace demo-sched
```

## Idée reçue

« drain migre les Pods vers les autres nœuds. » Kubernetes ne sait pas déplacer un Pod.
`drain` demande des suppressions, et ce sont les contrôleurs qui recréent des Pods neufs,
que le scheduler place là où il peut. Deux cas le rendent visible. Un Pod sans contrôleur,
comme `seul`, n'est recréé nulle part. Et si aucun autre nœud n'a de place, les
remplaçants restent `Pending` : le drain a réussi, et l'application a perdu des réplicas.

## Relances probables

- **Un drain reste bloqué depuis dix minutes. Que regardes-tu ?** La sortie de `drain`
  nomme le Pod refusé. Je lis ensuite `kubectl get poddisruptionbudget` : zéro interruption
  autorisée indique un budget trop strict ou des Pods qui ne sont pas prêts, voir
  [[sched-pdb]]. L'option `--disable-eviction` contourne le budget par une suppression
  directe, en dernier recours.
- **Quelle différence entre cordon et un taint `NoExecute` ?** Le cordon ferme le nœud aux
  nouveaux Pods et laisse les autres. Un taint `NoExecute` fait aussi supprimer les Pods en
  place par un contrôleur, sans passer par l'API d'éviction, donc sans consulter les
  budgets, voir [[sched-taints-tolerations]].
- **Après `uncordon`, comment le nœud se remplit-il ?** Seulement par les Pods créés
  ensuite. Rien ne rééquilibre les Pods existants, ce qu'explique [[sched-descheduler]].
- **Comment vider un nœud sans coupure de service ?** Au moins deux réplicas par
  application, un PodDisruptionBudget qui en garde un disponible, une sonde de
  disponibilité fiable, et de la capacité libre sur les autres nœuds.

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/#use-kubectl-drain-to-remove-a-node-from-service — Safely Drain a Node, section « Use kubectl drain to remove a node from service » : drain évince les Pods en respectant les PodDisruptionBudgets et l'arrêt gracieux, laisse les Pods de DaemonSet, et `kubectl uncordon` rouvre le nœud.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_drain/ — Référence de `kubectl drain` : le nœud est d'abord marqué non plaçable, et les options `--ignore-daemonsets`, `--delete-emptydir-data`, `--force`, `--timeout` et `--disable-eviction`.
- #link https://kubernetes.io/docs/concepts/architecture/nodes/#manual-node-administration — Nodes, section « Manual node administration » : marquer un nœud non plaçable empêche le scheduler d'y placer de nouveaux Pods sans toucher aux Pods existants.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-nodes-by-condition — Taints and Tolerations, section « Taint Nodes by Condition » : le taint `node.kubernetes.io/unschedulable` et sa toleration ajoutée aux Pods de DaemonSet.
- #link https://kubernetes.io/docs/concepts/workloads/pods/disruptions/#pdb-example — Disruptions, section « PodDisruptionBudget example » : un drain pas à pas, avec la création des Pods de remplacement et le blocage par le budget.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/ — API-initiated Eviction : l'éviction est une suppression sous contrôle des PodDisruptionBudgets, qui respecte le délai de grâce du Pod.
