---
id: sched-descheduler
titre: "Pourquoi le scheduler ne rééquilibre-t-il pas les Pods, et que fait le descheduler ?"
niveau: 4
tags: [descheduler, eviction, equilibrage, maintenance]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que le scheduler ne décide qu'une fois, au moment où un Pod
attend un nœud, et qu'il ne revient jamais sur une décision. Il attend que tu nommes le
descheduler, que tu saches qu'il évince sans placer, et que tu cites ses garde-fous. La
réponse qui l'inquiète est « le scheduler redistribue les Pods quand un nœud revient ».

## Réponse en 30 secondes

Le scheduler ne traite que les Pods sans nœud. Une fois `spec.nodeName` écrit, le Pod
reste sur son nœud jusqu'à sa fin, même si le cluster change : un nœud rouvert ou ajouté
reste donc vide. Le descheduler est un projet séparé de Kubernetes SIGs, qui tourne en
Job, en CronJob ou en Deployment. Il compare l'état du cluster à une politique, par
exemple « pas deux réplicas sur le même nœud » ou « pas de nœud surchargé », et évince
les Pods mal placés par l'API d'éviction, qui respecte les PodDisruptionBudgets. Il ne
place rien lui-même : les contrôleurs recréent les Pods, et le scheduler les répartit
avec l'état actuel des nœuds.

## Comprendre

Dans le laboratoire, le Deployment `web` a six réplicas, deux par worker. Tu vides
`kubebank-worker3` pour une maintenance : ses deux Pods sont évincés et recréés sur les
deux autres workers, qui en portent maintenant trois chacun. Tu rouvres le nœud avec
`uncordon`, et trente secondes plus tard il est toujours vide. Rien n'est en panne :
c'est le contrat du scheduler.

Le scheduler surveille les Pods dont le champ `spec.nodeName` est vide, les place dans sa
file d'attente, choisit un nœud et écrit ce choix dans l'API par un appel `bind`. Ensuite
le Pod ne le concerne plus. Il n'a aucune boucle qui relirait les Pods déjà placés, parce
qu'un Pod ne se déplace pas : changer de nœud veut dire arrêter le conteneur et en
démarrer un autre, avec un nouveau nom et une nouvelle adresse IP. Une telle coupure ne
peut pas être décidée en douce par le composant qui place les Pods. Les règles
« préférées », comme `preferredDuringSchedulingIgnoredDuringExecution`, le disent dans leur nom : elles
comptent au placement et sont ignorées pendant l'exécution.

Le déséquilibre arrive donc de lui-même : un nœud rouvert ou ajouté, un label retiré qui
invalide une affinité, un taint posé après coup, des contraintes de répartition par zone
qui ne tiennent plus. Le descheduler, un projet de `kubernetes-sigs` versionné comme
Kubernetes, sa v0.37 visant la v1.37, sert à corriger cela.

```diagram
type: sequence
caption: Le descheduler ne fait qu'évincer. Le remplaçant est recréé par le ReplicaSet et placé par le scheduler, qui voit maintenant le nœud vide.
actors: [descheduler, kube-apiserver, ReplicaSet, kube-scheduler]
steps:
  - "descheduler -> kube-apiserver: liste Nodes et Pods"
  - "note descheduler: worker2 porte 3 web, la moyenne est 2"
  - "descheduler => kube-apiserver: POST eviction web-…-6qg9v"
  - "note kube-apiserver: contrôle du PodDisruptionBudget"
  - "ReplicaSet -> kube-apiserver: crée un Pod web sans nœud"
  - "kube-scheduler -> kube-apiserver: bind sur kubebank-worker3"
```

Une politique du descheduler est un objet `DeschedulerPolicy` composé de profils, chacun
activant des plugins de stratégie. `RemoveDuplicates` vise les réplicas d'un même
propriétaire entassés sur un nœud, `LowNodeUtilization` déplace la charge des nœuds
au-dessus d'un seuil vers ceux en dessous, `RemovePodsViolatingTopologySpreadConstraint`
répare une répartition par zone, `PodLifeTime` recycle les Pods trop vieux. Les seuils de
`LowNodeUtilization` se calculent sur les requests des Pods, pas sur la consommation
réelle, par cohérence avec le scheduler ; la consommation mesurée peut être activée
en option.

Avant toute éviction, le plugin `DefaultEvictor` écarte ce qui serait dangereux : les Pods
critiques du système, ceux d'un DaemonSet, ceux sans contrôleur qui ne seraient recréés
par personne, et ceux qui ont du stockage local. Les évictions passent par la
sous-ressource `eviction`, donc un budget épuisé les refuse. Dans l'expérience, le
descheduler voit quatre nœuds, dont le control plane qu'un taint ferme aux Pods `web` ; il
réduit donc la moyenne à trois nœuds possibles, soit deux Pods chacun, et évince un Pod
sur chacun des deux workers surchargés.

## Vérifie-le toi-même

Ces commandes cordonnent et vident un nœud : lance-les sur un cluster à toi. Crée le
Deployment et regarde la répartition.

```bash
kubectl create namespace demo-sched
kubectl -n demo-sched create deployment web --replicas=6 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get pods --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
```

- `-n demo-sched` : le namespace de travail.
- `--replicas=6` : six Pods identiques.
- `--image=...` : l'image de test agnhost ; `--` sépare la commande du conteneur,
  `/agnhost pause`, qui ne fait qu'attendre.
- `--no-headers` : retire la ligne d'en-tête.
- `-o custom-columns=NODE:.spec.nodeName` : n'affiche que le nœud de chaque Pod.
- `sort | uniq -c` : trie puis compte les lignes identiques ; `-c` affiche le compte.

```console
deployment "web" successfully rolled out
      2 kubebank-worker
      2 kubebank-worker2
      2 kubebank-worker3
```

Vide `kubebank-worker3`, rouvre-le, attends trente secondes, et compte à nouveau. Prédis
la répartition finale.

```bash
kubectl drain kubebank-worker3 --ignore-daemonsets
kubectl -n demo-sched rollout status deployment/web
kubectl uncordon kubebank-worker3
sleep 30
kubectl -n demo-sched get pods --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
```

- `--ignore-daemonsets` : laisse en place les Pods gérés par un DaemonSet.
- `sleep 30` : laisse au cluster le temps de réagir, s'il devait le faire.

```console
node/kubebank-worker3 cordoned
Warning: ignoring DaemonSet-managed Pods: kube-system/kindnet-89pbp, kube-system/kube-proxy-wsl5j
evicting pod demo-sched/web-75bbbb76bc-q8krv
evicting pod demo-sched/web-75bbbb76bc-d5fl8
pod/web-75bbbb76bc-q8krv evicted
pod/web-75bbbb76bc-d5fl8 evicted
node/kubebank-worker3 drained
deployment "web" successfully rolled out
node/kubebank-worker3 uncordoned
      3 kubebank-worker
      3 kubebank-worker2
```

Le nœud rouvert reste vide. Lance maintenant le descheduler une fois, en Job, avec une
politique qui n'active que `RemoveDuplicates` dans ce namespace. Il lui faut un compte de
service autorisé à lire les nœuds et les Pods et à créer des évictions.

```bash
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: ServiceAccount
metadata:
  name: descheduler
  namespace: demo-sched
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: sched-descheduler
rules:
- apiGroups: ["events.k8s.io"]
  resources: ["events"]
  verbs: ["create", "update"]
- apiGroups: [""]
  resources: ["nodes", "namespaces", "pods", "persistentvolumeclaims"]
  verbs: ["get", "watch", "list"]
- apiGroups: [""]
  resources: ["pods/eviction"]
  verbs: ["create"]
- apiGroups: ["scheduling.k8s.io"]
  resources: ["priorityclasses"]
  verbs: ["get", "watch", "list"]
- apiGroups: ["policy"]
  resources: ["poddisruptionbudgets"]
  verbs: ["get", "watch", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: sched-descheduler
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: sched-descheduler
subjects:
- kind: ServiceAccount
  name: descheduler
  namespace: demo-sched
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: descheduler-policy
  namespace: demo-sched
data:
  policy.yaml: |
    apiVersion: "descheduler/v1alpha2"
    kind: "DeschedulerPolicy"
    profiles:
    - name: equilibre
      pluginConfig:
      - name: "DefaultEvictor"
      - name: "RemoveDuplicates"
        args:
          namespaces:
            include: ["demo-sched"]
      plugins:
        balance:
          enabled: ["RemoveDuplicates"]
---
apiVersion: batch/v1
kind: Job
metadata:
  name: descheduler
  namespace: demo-sched
spec:
  backoffLimit: 0
  template:
    spec:
      serviceAccountName: descheduler
      restartPolicy: Never
      containers:
      - name: descheduler
        image: registry.k8s.io/descheduler/descheduler:v0.37.0
        command: ["/bin/descheduler"]
        args: ["--policy-config-file", "/policy-dir/policy.yaml", "--v", "3"]
        volumeMounts:
        - name: policy
          mountPath: /policy-dir
      volumes:
      - name: policy
        configMap:
          name: descheduler-policy
EOF
kubectl -n demo-sched wait --for=condition=complete job/descheduler --timeout=180s
kubectl -n demo-sched logs job/descheduler
```

- `-f -` : lit les manifestes sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--policy-config-file` : le fichier de politique, monté depuis la ConfigMap.
- `--v` : le niveau de détail du journal ; 3 suffit pour voir chaque éviction.
- `--for=condition=complete` : attend la fin du Job ; `--timeout=180s` : trois minutes au plus.
- `logs job/descheduler` : le journal du Pod créé par le Job.

```console
job.batch/descheduler condition met
I1127 22:28:36.360131       1 removeduplicates.go:111] "Processing node" plugin="RemoveDuplicates" ExtensionPoint="Balance" node="kubebank-worker2"
I1127 22:28:36.360156       1 removeduplicates.go:170] "Duplicate found" plugin="RemoveDuplicates" ExtensionPoint="Balance" pod="demo-sched/web-75bbbb76bc-gsbhv"
I1127 22:28:36.360161       1 removeduplicates.go:170] "Duplicate found" plugin="RemoveDuplicates" ExtensionPoint="Balance" pod="demo-sched/web-75bbbb76bc-6qg9v"
I1127 22:28:36.360164       1 removeduplicates.go:111] "Processing node" plugin="RemoveDuplicates" ExtensionPoint="Balance" node="kubebank-worker3"
I1127 22:28:36.360167       1 removeduplicates.go:111] "Processing node" plugin="RemoveDuplicates" ExtensionPoint="Balance" node="kubebank-control-plane"
I1127 22:28:36.360171       1 removeduplicates.go:111] "Processing node" plugin="RemoveDuplicates" ExtensionPoint="Balance" node="kubebank-worker"
I1127 22:28:36.360177       1 removeduplicates.go:170] "Duplicate found" plugin="RemoveDuplicates" ExtensionPoint="Balance" pod="demo-sched/web-75bbbb76bc-tjwq8"
I1127 22:28:36.360180       1 removeduplicates.go:170] "Duplicate found" plugin="RemoveDuplicates" ExtensionPoint="Balance" pod="demo-sched/web-75bbbb76bc-jpvhl"
I1127 22:28:36.360190       1 removeduplicates.go:202] "Adjusting feasible nodes" plugin="RemoveDuplicates" ExtensionPoint="Balance" owner="demo-sched/ReplicaSet/web-75bbbb76bc/registry.k8s.io/e2e-test-images/agnhost:2.53" from=4 to=3
I1127 22:28:36.377328       1 evictions.go:603] "Evicted pod" pod="demo-sched/web-75bbbb76bc-6qg9v" reason="" strategy="RemoveDuplicates" node="kubebank-worker2" profile="equilibre"
I1127 22:28:36.484634       1 evictions.go:603] "Evicted pod" pod="demo-sched/web-75bbbb76bc-jpvhl" reason="" strategy="RemoveDuplicates" node="kubebank-worker" profile="equilibre"
I1127 22:28:36.484732       1 descheduler.go:252] "Number of evictions/requests" totalEvicted=2 evictionRequests=0
```

Le journal est raccourci aux lignes utiles. Le descheduler trouve deux doublons par worker
chargé, ramène les nœuds possibles de quatre à trois parce que le control plane refuse ces
Pods, et évince un Pod sur chaque worker surchargé. Compte de nouveau, puis lis
l'événement laissé sur un Pod évincé.

```bash
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get pods -l app=web --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
kubectl -n demo-sched get events --sort-by=.metadata.resourceVersion | grep -i -E "evict|desched" | tail
```

- `-l app=web` : ne garde que les Pods du Deployment, pas celui du Job.
- `--sort-by=.metadata.resourceVersion` : trie les événements dans l'ordre d'écriture.
- `grep -i -E "..."` : ne garde que les lignes qui parlent d'éviction ou du descheduler ;
  `-i` ignore la casse, `-E` active les expressions étendues pour le `|`.
- `tail` : n'affiche que les dix dernières lignes.

```console
deployment "web" successfully rolled out
      2 kubebank-worker
      2 kubebank-worker2
      2 kubebank-worker3
3s          Normal   SuccessfulCreate    job/descheduler             Created pod: descheduler-b274l
3s          Normal   Scheduled           pod/descheduler-b274l       Successfully assigned demo-sched/descheduler-b274l to kubebank-worker3
2s          Normal   Started             pod/descheduler-b274l       Container started
2s          Normal   RemoveDuplicates    pod/web-75bbbb76bc-6qg9v    pod eviction from kubebank-worker2 node by sigs.k8s.io/descheduler
0s          Normal   Completed           job/descheduler             Job completed
```

La répartition est revenue à deux Pods par nœud, sans que le descheduler n'ait choisi un
seul nœud : c'est le scheduler qui a placé les deux remplaçants sur le nœud vide. Nettoie.

```bash
kubectl delete namespace demo-sched
kubectl delete clusterrole,clusterrolebinding sched-descheduler
```

## Idée reçue

« Le descheduler déplace les Pods vers les bons nœuds. » Il ne fait qu'évincer. Le
remplaçant passe par le scheduler comme n'importe quel Pod neuf, qui peut très bien le
remettre sur le même nœud si les scores l'y poussent. La documentation du projet le dit
pour `HighNodeUtilization`, qui compacte les Pods : cette stratégie doit aller avec la
stratégie de score `MostAllocated` du scheduler, sinon le scheduler étale de nouveau ce
que le descheduler vient de libérer.

## Relances probables

- **Pourquoi ne pas lancer le descheduler en continu, toutes les minutes ?** Chaque
  éviction est un redémarrage d'application, avec ses connexions coupées et ses caches
  froids. On le lance plutôt en CronJob à intervalle long, avec des PodDisruptionBudgets
  sur les applications, voir [[sched-pdb]].
- **Quels Pods ne sont jamais évincés par défaut ?** Les Pods critiques du système, ceux
  d'un DaemonSet, ceux sans contrôleur et ceux qui ont du stockage local. Un Pod peut aussi
  demander à être épargné par l'annotation
  `descheduler.alpha.kubernetes.io/prefer-no-eviction`, que chaque plugin respecte ou non.
- **Les contraintes de répartition ne suffisent-elles pas ?** Elles comptent au placement
  seulement. Une contrainte `topologySpreadConstraints` devenue fausse ne se répare pas
  seule ; la stratégie `RemovePodsViolatingTopologySpreadConstraint` le fait, voir
  [[sched-topology-spread]].
- **Et l'autoscaler de cluster ?** Il retire des nœuds sous-utilisés en les vidant, ce qui
  est une autre forme de rééquilibrage. Le descheduler, lui, ne change pas le nombre de
  nœuds.

## Ce qui distingue une réponse senior

Une réponse senior pose la vraie question : quelle est la cible de l'équilibre ?
`LowNodeUtilization` étale la charge, `HighNodeUtilization` la compacte pour que
l'autoscaler puisse libérer des nœuds, et les deux se calculent par défaut sur les
requests, donc mentent si les requests mentent. Elle mesure aussi le coût : une politique
trop large évince des Pods qui retombent au même endroit, et le journal le montre. Elle
active `--v` à 4 au premier déploiement pour lire pourquoi un Pod n'est pas évinçable, et
elle limite la portée par namespace ou par label avant d'élargir.

## Sources

- #link https://github.com/kubernetes-sigs/descheduler/blob/v0.37.0/README.md#descheduler-for-kubernetes — README du descheduler, introduction : les décisions du scheduler valent pour l'état du cluster au moment du placement, et le descheduler évince sans placer les remplaçants.
- #link https://github.com/kubernetes-sigs/descheduler/blob/v0.37.0/README.md#removeduplicates — README, section « RemoveDuplicates » : un seul Pod d'un même ReplicaSet par nœud, les doublons sont évincés, Deployments compris.
- #link https://github.com/kubernetes-sigs/descheduler/blob/v0.37.0/README.md#lownodeutilization — README, section « LowNodeUtilization » : seuils `thresholds` et `targetThresholds`, calculés par défaut sur les requests, la consommation mesurée étant une option.
- #link https://github.com/kubernetes-sigs/descheduler/blob/v0.37.0/README.md#highnodeutilization — README, section « HighNodeUtilization » : la stratégie compacte les Pods pour aider l'autoscaler et doit être utilisée avec la stratégie de score `MostAllocated`.
- #link https://github.com/kubernetes-sigs/descheduler/blob/v0.37.0/README.md#pod-evictions — README, section « Pod Evictions » : les Pods critiques, de DaemonSet, sans contrôleur et à stockage local ne sont pas évincés, et les PodDisruptionBudgets sont respectés par la sous-ressource d'éviction.
- #link https://github.com/kubernetes-sigs/descheduler/blob/v0.37.0/README.md#compatibility-matrix — README, section « Compatibility Matrix » : la v0.37 du descheduler correspond à Kubernetes v1.37.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/ — Kubernetes Scheduler : le scheduler surveille les Pods nouvellement créés qui n'ont pas de nœud et leur en choisit un.
