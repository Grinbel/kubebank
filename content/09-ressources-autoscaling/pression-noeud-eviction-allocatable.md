---
id: res-eviction
titre: "Que fait un nœud qui manque de mémoire, et que représente son allocatable ?"
niveau: 3
tags: [eviction, kubelet, allocatable, node-pressure]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui protège un nœud de l'asphyxie : ce qu'on lui réserve
d'avance, et ce que le kubelet sacrifie quand cela ne suffit pas. La réponse qui inquiète
confond l'éviction par le kubelet avec l'OOM kill du noyau, ou affirme que les Pods
`BestEffort` partent toujours les premiers sans connaître le critère réel.

## Réponse en 30 secondes

L'allocatable est la part d'un nœud offerte aux Pods : sa capacité, moins ce qu'on
réserve au système et à Kubernetes, moins le seuil d'éviction. Le scheduler ne place rien
au-delà. Comme les Pods peuvent consommer plus que leurs requests, le kubelet surveille en
plus des signaux, par exemple la mémoire disponible. Quand un signal passe sous son seuil,
il déclare la condition `MemoryPressure`, le nœud est marqué par un taint qui écarte les
nouveaux Pods, et le kubelet évince des Pods. Il commence par ceux qui consomment plus que
leur request, puis départage par priorité et par ampleur du dépassement. Un Pod évincé
passe en phase `Failed` avec la raison `Evicted` : il n'est pas redémarré sur place, son
contrôleur le recrée ailleurs.

## Comprendre

Le laboratoire partagé ne se prête pas à l'expérience : kind y règle le kubelet avec des
seuils d'éviction à zéro et aucune réserve, si bien que l'allocatable y est égal à la
capacité. La démonstration se fait donc sur un cluster jetable de deux nœuds, dont le
worker reçoit une configuration proche de la production : 1 Gi et un cœur réservés à
Kubernetes, 512 Mi au système, un seuil d'éviction dur de 200 Mi.

```diagram
type: blocks
caption: L'allocatable est ce qui reste de la capacité une fois retirées les réserves et le seuil d'éviction dur. Le scheduler ne compte que lui.
nodes:
  - {id: kr, label: kubeReserved, sub: "1Gi, 1 cœur", at: [1, 1]}
  - {id: sr, label: systemReserved, sub: "512Mi", at: [2, 1]}
  - {id: ev, label: seuil d'éviction, sub: "200Mi", at: [3, 1]}
  - {id: al, label: allocatable, sub: "30339468Ki, 15 cœurs", at: [4, 1], style: accent}
  - {id: sched, label: kube-scheduler, sub: "somme des requests", at: [4, 2]}
groups:
  - {label: "capacité du worker : 32117132Ki, 16 cœurs", from: [1, 1], to: [4, 1]}
edges:
  - sched -> al: ne dépasse pas
```

Le calcul se vérifie au kibioctet près : 32 117 132 Ki de capacité, moins 1 048 576, moins
524 288, moins 204 800, donnent 30 339 468 Ki. Cette réserve existe parce que le kubelet,
le container runtime et les démons du système consomment eux aussi de la mémoire, et que
rien d'autre ne la leur garantit.

L'allocatable borne les requests, pas la consommation. Un Pod sans limit peut dépasser sa
request, et la mémoire réelle du nœud peut s'épuiser alors que le scheduler croit avoir de
la marge. Le kubelet, l'agent du nœud, calcule donc toutes les dix secondes des signaux
d'éviction. Le principal est `memory.available` : la capacité du nœud moins la mémoire de
travail lue dans les cgroups. Chaque signal a un seuil. Un seuil dur déclenche l'éviction
immédiatement, sans délai de grâce pour le Pod. Un seuil souple doit rester franchi
pendant une durée donnée avant que le kubelet agisse. Les seuils durs par défaut sont
`memory.available<100Mi`, `nodefs.available<10%`, `imagefs.available<15%`,
`nodefs.inodesFree<5%` et `imagefs.inodesFree<5%`.

Dès qu'un seuil est franchi, le kubelet publie la condition `MemoryPressure` sur le nœud,
et le control plane la traduit en taint `node.kubernetes.io/memory-pressure` d'effet
`NoSchedule` : plus aucun Pod ordinaire n'y est placé. Le kubelet choisit ensuite une
victime selon trois critères appliqués dans l'ordre. Le premier est de savoir si la
consommation du Pod dépasse sa request. Le deuxième est la priorité du Pod. Le troisième
est l'ampleur du dépassement. La documentation précise que la classe de QoS n'entre pas
dans le calcul. Elle permet seulement d'estimer l'ordre le plus probable pour la mémoire,
puisqu'un Pod `Guaranteed` ne peut pas dépasser sa request. Elle ne vaut rien pour le
disque, où les requests de stockage éphémère ne comptent pas dans la classe, et le
manque d'inodes ou de PID se départage par la seule priorité.

Dans l'expérience, trois Pods tournent sur le worker. Le Pod `sans-rien`, `BestEffort`,
utilise 150 Mi. Le Pod `depasse`, `Burstable`, grossit de 10 Mi par seconde pour une
request de 50 Mi, et il en utilise environ 300 quand le kubelet agit. C'est `depasse` qui
est évincé, et non le `BestEffort`, parce qu'il dépasse sa request d'environ 250 Mi contre
150 Mi pour l'autre.

L'éviction n'est pas un redémarrage. Le kubelet arrête tous les conteneurs du Pod et le
laisse en phase `Failed`. Il ne consulte pas les PodDisruptionBudgets. Si le Pod appartient
à un Deployment, c'est le contrôleur qui en crée un nouveau, que le scheduler place sur un
nœud sans taint.

## Vérifie-le toi-même

Commence par lire, sur le laboratoire, les seuils d'éviction durs que le kubelet d'un
worker applique réellement. Le kubelet expose sa configuration courante à travers l'API.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker/proxy/configz | grep -o '"evictionHard":{[^}]*}'
```

- `--raw` : envoie une requête brute à ce chemin de l'API, qui relaie ici vers le kubelet
  du nœud `kubebank-worker`.
- `grep -o` : n'affiche que la partie de la réponse qui correspond au motif.

```console
"evictionHard":{"imagefs.available":"0%","nodefs.available":"0%","nodefs.inodesFree":"0%"}
```

Aucun seuil de mémoire, et des seuils de disque à zéro : ce nœud n'évincera jamais rien.
Crée donc un cluster jetable de deux nœuds, depuis la racine du dépôt, puis pointe
`kubectl` dessus. Lis la capacité et l'allocatable du worker avant toute modification.

```bash
. lab/versions.env
kind create cluster --name kb-res --image "$NODE_IMAGE" --kubeconfig lab/kubeconfig-res --config - <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
- role: worker
EOF
export KUBECONFIG=lab/kubeconfig-res
kubectl get node kb-res-worker \
  -o jsonpath='{.status.capacity.cpu}{" "}{.status.capacity.memory}{"\n"}{.status.allocatable.cpu}{" "}{.status.allocatable.memory}{"\n"}'
```

- `. lab/versions.env` : charge la variable `NODE_IMAGE`, l'image de nœud du laboratoire.
- `--name kb-res` : le nom du cluster ; `--image` : l'image des nœuds.
- `--kubeconfig lab/kubeconfig-res` : écrit les accès dans un fichier à part, sans toucher
  à celui du laboratoire.
- `--config -` : lit la description du cluster sur l'entrée standard.
- `-o jsonpath='...'` : affiche le CPU et la mémoire de `capacity`, puis ceux de `allocatable`.

```console
16 32117132Ki
16 32117132Ki
```

Sans réglage, les deux lignes sont identiques. Ajoute les réserves et les seuils à la
configuration du kubelet du worker, puis redémarre-le. Le seuil souple porte sur
`memory.available`, la capacité moins la mémoire de travail du nœud : il est franchi quand
cette mémoire de travail dépasse la capacité moins le seuil. Pour qu'il le soit vers
660 Mi, calcule ton seuil à partir de la capacité lue plus haut, en Ki : divise-la par
1 024 pour l'avoir en Mi, puis retire 660. Ici, 32 117 132 Ki font 31 364 Mi, moins 660
donnent 30 704 Mi, arrondis à `30700Mi`. Remplace cette valeur par la tienne dans le
texte ci-dessous. Le chiffre de 660 Mi suppose un nœud qui consomme peu au repos : si la
condition `MemoryPressure` est déjà vraie avant le lancement de `depasse`, augmente-le.

```bash
docker exec -i kb-res-worker sh -c 'cat >> /var/lib/kubelet/config.yaml' <<'EOF'
kubeReserved:
  cpu: "1"
  memory: 1Gi
systemReserved:
  memory: 512Mi
evictionSoft:
  memory.available: 30700Mi
evictionSoftGracePeriod:
  memory.available: 20s
evictionMaxPodGracePeriod: 10
EOF
docker exec kb-res-worker sed -i -e 's/^evictionHard:/evictionHard:\n  memory.available: 200Mi/' \
  -e 's/^evictionPressureTransitionPeriod: 0s/evictionPressureTransitionPeriod: 30s/' /var/lib/kubelet/config.yaml
docker exec kb-res-worker systemctl restart kubelet
```

- `docker exec -i` : exécute la commande dans le nœud en lui transmettant l'entrée standard,
  ici le texte à ajouter au fichier.
- `sh -c '...'` : lance un shell dans le nœud pour que la redirection `>>` s'y applique.
- `sed -i` : modifie le fichier sur place ; chaque `-e` introduit une substitution. La
  première ajoute un seuil dur de mémoire, la seconde ramène de cinq minutes à trente
  secondes le délai avant qu'une condition de pression soit levée.
- `evictionMaxPodGracePeriod: 10` : un Pod évincé sur le seuil souple dispose de dix
  secondes au plus pour s'arrêter.
- `systemctl restart kubelet` : relance le kubelet pour qu'il relise sa configuration.

Attends vingt secondes que le kubelet redémarré republie le nœud, puis relis les deux lignes.

```bash
sleep 20
kubectl get node kb-res-worker \
  -o jsonpath='{.status.capacity.cpu}{" "}{.status.capacity.memory}{"\n"}{.status.allocatable.cpu}{" "}{.status.allocatable.memory}{"\n"}'
```

- `sleep 20` : attend vingt secondes avant la lecture.
- `get node kb-res-worker` : relit le même nœud avec le même filtre.

```console
16 32117132Ki
15 30339468Ki
```

Lance deux Pods qui occupent de la mémoire sans dépasser le seuil : `sage`, `Guaranteed`,
qui utilise 100 Mi sur les 150 Mi qu'il réserve, et `sans-rien`, `BestEffort`, qui en
utilise 150.

```bash
kubectl create namespace demo-res-eviction
kubectl apply -n demo-res-eviction -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sage
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["stress", "--mem-total", "100Mi", "--mem-alloc-size", "100Mi"]
    resources:
      requests: {cpu: 100m, memory: 150Mi}
      limits: {cpu: 100m, memory: 150Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: sans-rien
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["stress", "--mem-total", "150Mi", "--mem-alloc-size", "150Mi"]
EOF
kubectl -n demo-res-eviction wait --for=condition=Ready pod --all --timeout=120s
```

- `-n demo-res-eviction` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que chaque Pod soit prêt ; `--all` vise tous les Pods.
- `--timeout=120s` : abandonne après deux minutes.

Ajoute le troisième Pod, qui alloue 10 Mi par seconde pour une request de 50 Mi. Prédis
lequel des trois sera évincé, attends trente-cinq secondes, puis lis l'état du nœud.

```bash
kubectl apply -n demo-res-eviction -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: depasse
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["stress", "--mem-total", "500Mi", "--mem-alloc-size", "10Mi", "--mem-alloc-sleep", "1s"]
    resources:
      requests: {cpu: 100m, memory: 50Mi}
      limits: {cpu: 200m, memory: 600Mi}
EOF
sleep 35
kubectl get node kb-res-worker \
  -o jsonpath='{range .status.conditions[?(@.type=="MemoryPressure")]}{.type}={.status} {.reason}{"\n"}{end}{.spec.taints}{"\n"}'
```

- `sleep 35` : laisse à `depasse` le temps d'allouer environ 350 Mi.
- `{range .status.conditions[?(@.type=="MemoryPressure")]}` : ne garde que la condition
  de pression mémoire ; `{.spec.taints}` affiche ensuite les taints du nœud.

```console
MemoryPressure=True KubeletHasInsufficientMemory
[{"effect":"NoSchedule","key":"node.kubernetes.io/memory-pressure","timeAdded":"2026-11-27T22:50:54Z"}]
```

Le seuil souple est franchi : la condition est vraie et le taint est posé, mais personne
n'est encore évincé, le délai de vingt secondes court. Attends trente secondes de plus.

```bash
sleep 30
kubectl -n demo-res-eviction get pods \
  -o custom-columns=POD:.metadata.name,QOS:.status.qosClass,PHASE:.status.phase,REASON:.status.reason
kubectl -n demo-res-eviction get pod depasse -o jsonpath='{.status.message}{"\n"}'
```

- `sleep 30` : laisse passer le délai de grâce du seuil souple.
- `-o custom-columns=...` : affiche pour chaque Pod sa classe de QoS, sa phase et la raison
  de son état.
- `-o jsonpath='{.status.message}{"\n"}'` : le message laissé par le kubelet sur le Pod.

```console
POD         QOS          PHASE     REASON
depasse     Burstable    Failed    Evicted
sage        Guaranteed   Running   <none>
sans-rien   BestEffort   Running   <none>
The node was low on resource: memory. Threshold quantity: 30700Mi, available: 31194812Ki. Container agnhost was using 315556Ki, request is 50Mi, has larger consumption of memory. 
```

Le message donne le seuil, la mémoire disponible au moment de la décision et le motif du
choix : le conteneur utilisait 308 Mi pour une request de 50 Mi. Le Pod `BestEffort` a
survécu. Supprime le cluster jetable et reviens au fichier d'accès du laboratoire.

```bash
kind delete cluster --name kb-res --kubeconfig lab/kubeconfig-res
rm lab/kubeconfig-res
export KUBECONFIG=lab/kubeconfig
```

- `delete cluster --name kb-res` : détruit les deux conteneurs qui servaient de nœuds.
- `--kubeconfig lab/kubeconfig-res` : retire aussi le cluster de ce fichier d'accès, que
  `rm` supprime ensuite.
- `export KUBECONFIG=lab/kubeconfig` : fait de nouveau pointer `kubectl` sur le laboratoire.

```console
Deleting cluster "kb-res" ...
Deleted nodes: ["kb-res-worker" "kb-res-control-plane"]
```

## Idée reçue

« En cas de pression mémoire, le kubelet évince les Pods BestEffort, puis les Burstable,
puis les Guaranteed. » L'expérience montre un `Burstable` évincé alors qu'un `BestEffort`
tournait sur le même nœud. La documentation le dit expressément : le kubelet n'utilise pas
la classe de QoS pour ordonner les évictions. Il regarde le dépassement de la request,
puis la priorité. L'ordre par classe est une approximation, vraie quand les Pods
`Burstable` restent sous leur request.

## Relances probables

- **Quelle différence entre une éviction et un OOM kill ?** L'éviction est une décision du
  kubelet, qui arrête un Pod entier et le laisse en `Failed`. L'OOM kill est une décision
  du noyau, qui tue les processus d'un conteneur, lequel est relancé sur place. Le second
  arrive quand la mémoire s'épuise plus vite que le kubelet ne l'observe, voir
  [[res-memoire-oom-swap]].
- **Comment protéger un DaemonSet critique de l'éviction ?** En lui donnant une
  PriorityClass élevée, puisque la priorité départage les Pods, et des requests réalistes,
  pour qu'il ne soit pas dans le groupe de ceux qui dépassent.
- **Pourquoi le nœud reste-t-il marqué après l'éviction ?** Le kubelet attend la durée
  `evictionPressureTransitionPeriod`, cinq minutes par défaut, avant de lever la
  condition. Sans ce délai, un nœud qui oscille autour d'un seuil ferait clignoter son
  taint.
- **Le scheduler tient-il compte de la consommation réelle ?** Non, seulement des requests
  et de l'allocatable, comme le montre [[res-requests-limits]].

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/ — Node-pressure Eviction : le kubelet surveille des signaux, passe les Pods choisis en phase `Failed`, et ne respecte ni les PodDisruptionBudgets ni le délai de grâce sur un seuil dur.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#eviction-signals — même page, section « Eviction signals » : la définition de `memory.available`, capacité moins mémoire de travail, lue dans les cgroups.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#hard-eviction-thresholds — même page, section « Hard eviction thresholds » : les seuils durs par défaut, et leur remise à zéro dès qu'on en personnalise un seul.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#pod-selection-for-kubelet-eviction — même page, section « Pod selection for kubelet eviction » : les trois critères de classement, et la note qui précise que la classe de QoS n'est pas utilisée.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#node-conditions — même page, section « Node conditions » : la condition `MemoryPressure`, sa traduction en taint et le délai de transition de cinq minutes.
- #link https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/#node-allocatable — Reserve Compute Resources for System Daemons, section « Node Allocatable » : l'allocatable est la capacité moins `kubeReserved`, `systemReserved` et les seuils d'éviction.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-nodes-by-condition — Taints and Tolerations, section « Taint Nodes by Condition » : le taint `node.kubernetes.io/memory-pressure` posé par le control plane.
