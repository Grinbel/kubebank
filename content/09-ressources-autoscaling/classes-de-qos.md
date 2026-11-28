---
id: res-qos
titre: "Quelles sont les classes de QoS d'un Pod, et à quoi servent-elles ?"
niveau: 2
tags: [qos, ressources, eviction, cgroups]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais d'où vient la classe, puisqu'on ne l'écrit nulle part, et ce
qu'elle change quand un nœud manque de ressources. La réponse qui inquiète récite les
trois noms sans dire que la classe se déduit des requests et des limits, ou croit qu'on la
choisit avec un champ du manifeste.

## Réponse en 30 secondes

Kubernetes range chaque Pod dans une classe de qualité de service, calculée à sa création
à partir des requests et des limits de ses conteneurs. Un Pod est `Guaranteed` quand chaque
conteneur a, pour le CPU et pour la mémoire, une request égale à sa limit. Il est
`BestEffort` quand aucun conteneur ne déclare ni request ni limit. Tout le reste est
`Burstable`. La classe sert quand le nœud est à court de ressources : en pratique, les Pods
`BestEffort` sont sacrifiés les premiers et les `Guaranteed` les derniers. Elle se lit dans
`status.qosClass`, et elle se retrouve sur le nœud dans l'arborescence des cgroups et dans
la note que le noyau utilise pour choisir le processus à tuer.

## Comprendre

Dans le laboratoire, trois Pods tournent sur le nœud `kubebank-worker`. Le Pod `garanti`
demande `100m` de CPU et `64Mi` de mémoire, avec des limits identiques. Le Pod `elastique`
demande la même chose mais autorise le double en limit. Le Pod `sans-rien` ne déclare rien.
Kubernetes leur attribue `Guaranteed`, `Burstable` et `BestEffort` sans que tu aies écrit
ces mots.

La règle est une déduction. Pour être `Guaranteed`, chaque conteneur du Pod doit avoir une
request et une limit de CPU égales, et une request et une limit de mémoire égales. Un seul
conteneur qui s'écarte de cette règle fait basculer tout le Pod en `Burstable`. Pour être
`BestEffort`, aucun conteneur ne doit porter la moindre request ni limit de CPU ou de
mémoire. La classe est fixée à la création du Pod et ne change plus de toute sa vie.

Le kubelet, l'agent du nœud, traduit cette classe en deux réglages du noyau, que le schéma
situe.

```diagram
type: blocks
caption: Sur le nœud, la classe de QoS décide de la place du Pod dans l'arbre des cgroups et de sa note oom_score_adj.
nodes:
  - {id: root, label: kubepods, sub: "tous les Pods du nœud", at: [1, 1], w: 3}
  - {id: g, label: Pod garanti, sub: "Guaranteed, -997", at: [1, 2], style: accent}
  - {id: bu, label: burstable, sub: "cgroup de classe", at: [2, 2]}
  - {id: be, label: besteffort, sub: "cpu.weight 1", at: [3, 2]}
  - {id: e, label: Pod elastique, sub: "Burstable, 998", at: [2, 3]}
  - {id: s, label: Pod sans-rien, sub: "BestEffort, 1000", at: [3, 3]}
edges:
  - root -- g
  - root -- bu
  - root -- be
  - bu -- e
  - be -- s
```

Le premier réglage est la place dans l'arbre des cgroups, les groupes de processus dont le
noyau compte et plafonne les ressources. Les Pods `Guaranteed` sont rattachés directement
au cgroup `kubepods`. Les deux autres classes ont chacune un cgroup intermédiaire. Celui
des `BestEffort` porte le poids de CPU le plus faible possible, 1 sur une échelle qui va
jusqu'à 10 000 : quand le nœud est saturé, tous les Pods `BestEffort` réunis se partagent
ce qui reste après les autres.

Le second réglage est `oom_score_adj`, une note de −1000 à 1000 que le noyau ajoute au
score de chaque processus quand il doit en tuer un faute de mémoire. Plus le score est
haut, plus le processus est choisi tôt. Le kubelet écrit −997 pour un conteneur
`Guaranteed` et 1000 pour un `BestEffort`. Pour un `Burstable`, la note descend de 999 vers
2 à mesure que la request de mémoire grandit par rapport à la mémoire du nœud : ici 64 Mi
sur les 31 Gi du nœud de la machine du relevé donnent 998.

La classe influence enfin l'éviction, c'est-à-dire l'arrêt d'un Pod par le kubelet quand
le nœud manque de mémoire ou de disque. Le kubelet ne lit pas la classe elle-même : il
évince d'abord les Pods dont la consommation dépasse la request, puis départage par
priorité et par l'ampleur du dépassement. Un `BestEffort` dépasse toujours la sienne, qui vaut zéro, et un `Guaranteed` ne peut pas la dépasser, puisque sa
limit l'arrête au même niveau. La classe résume donc l'ordre le plus probable.

## Vérifie-le toi-même

Crée les trois Pods. Le champ `nodeName` les fixe sur `kubebank-worker` sans passer par le
scheduler, ce qui est acceptable pour une démonstration et permet de les trouver sur un
seul nœud.

```bash
kubectl create namespace demo-res-qos
kubectl apply -n demo-res-qos -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: garanti
spec:
  nodeName: kubebank-worker
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: 100m, memory: 64Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: elastique
spec:
  nodeName: kubebank-worker
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: 200m, memory: 128Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: sans-rien
spec:
  nodeName: kubebank-worker
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
EOF
kubectl -n demo-res-qos wait --for=condition=Ready pod --all --timeout=60s
```

- `-n demo-res-qos` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que chaque Pod porte la condition `Ready`.
- `--all` : applique l'attente à tous les Pods du namespace.
- `--timeout=60s` : abandonne après soixante secondes.

Prédis la classe de chacun, puis lis-la avec l'identifiant du Pod, qui sert à l'étape
suivante.

```bash
kubectl -n demo-res-qos get pods -o custom-columns=POD:.metadata.name,QOS:.status.qosClass,UID:.metadata.uid
```

- `-o custom-columns=...` : affiche le nom, le champ `status.qosClass` et l'identifiant
  unique de chaque Pod.

```console
POD         QOS          UID
elastique   Burstable    84f9a18a-4053-46cd-90c1-5cdaee15cce4
garanti     Guaranteed   88b06802-8475-4a30-b6db-3bba2e26701d
sans-rien   BestEffort   ca790249-f240-4e4c-85aa-10beaeece8a4
```

Cherche maintenant les cgroups de ces trois Pods dans le nœud, en remplaçant les débuts
d'identifiants par les tiens.

```bash
docker exec kubebank-worker find /sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice \
  -maxdepth 2 -name '*.slice' | grep -E '84f9a18a|88b06802|ca790249'
```

- `docker exec kubebank-worker` : avec kind, le nœud est un conteneur Docker ; la commande
  s'exécute à l'intérieur.
- `-maxdepth 2` : ne descend que de deux niveaux, celui des classes et celui des Pods.
- `-name '*.slice'` : ne garde que les cgroups créés par systemd, dont le nom finit par `.slice`.
- `-E` : active les expressions régulières étendues, pour le `|` qui sépare les trois motifs.

```console
/sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-pod88b06802_8475_4a30_b6db_3bba2e26701d.slice
/sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-besteffort.slice/kubelet-kubepods-besteffort-podca790249_f240_4e4c_85aa_10beaeece8a4.slice
/sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-burstable.slice/kubelet-kubepods-burstable-pod84f9a18a_4053_46cd_90c1_5cdaee15cce4.slice
```

L'ordre des lignes varie d'une exécution à l'autre. Le Pod `garanti`, ici en première
ligne, est rattaché directement à `kubepods` : son chemin ne contient ni `burstable` ni
`besteffort`. Les deux autres sont rangés sous le cgroup de leur classe. Lis ensuite la
note que le noyau utilisera pour choisir un processus à tuer, dans chacun des trois conteneurs.

```bash
for p in garanti elastique sans-rien; do kubectl -n demo-res-qos exec $p -- cat /proc/1/oom_score_adj; done
```

- `exec $p --` : exécute dans le conteneur du Pod la commande placée après `--`.
- `/proc/1/oom_score_adj` : la note du processus numéro 1 du conteneur.

```console
-997
998
1000
```

Tente enfin de faire passer `elastique` en `Guaranteed` en alignant ses limits sur ses
requests, sans le recréer.

```bash
kubectl -n demo-res-qos patch pod elastique --subresource resize \
  --patch '{"spec":{"containers":[{"name":"agnhost","resources":{"limits":{"cpu":"100m","memory":"64Mi"}}}]}}'
```

- `--subresource resize` : envoie la modification à la sous-ressource qui redimensionne un
  Pod en cours d'exécution.
- `--patch '...'` : les nouvelles limits du conteneur `agnhost`, en JSON.

```console
The Pod "elastique" is invalid: spec: Invalid value: "Burstable": Pod QOS Class may not change as a result of resizing
```

L'API refuse : la classe est fixée pour la vie du Pod. Supprime le namespace.

```bash
kubectl delete namespace demo-res-qos
```

- `delete namespace` : supprime le namespace et tout ce qu'il contient.

```console
namespace "demo-res-qos" deleted
```

## Idée reçue

« Un Pod Guaranteed ne peut pas être tué. » Il peut l'être de trois façons. Son conteneur
est tué par le noyau s'il dépasse sa propre limit de mémoire, quelle que soit la classe.
Il peut être évincé si les démons du système consomment plus que ce qui leur était
réservé et qu'il ne reste que des Pods sous leur request. Il peut enfin être préempté par
le scheduler pour laisser la place à un Pod plus prioritaire, car la préemption regarde
la priorité et ignore la classe de QoS.

## Relances probables

- **Comment obtenir la classe Guaranteed pour un Pod avec un sidecar ?** Chaque conteneur,
  sidecar compris, doit avoir request égale à limit pour le CPU et pour la mémoire. Un
  sidecar injecté sans ressources fait retomber tout le Pod en `Burstable`.
- **La classe de QoS est-elle la priorité du Pod ?** Non. La priorité vient d'une
  PriorityClass et sert au scheduler pour préempter, comme le décrit
  [[sched-priorite-preemption]], puis au kubelet pour départager les Pods à évincer. Les deux notions se combinent, comme le montre [[res-eviction]].
- **Que se passe-t-il quand la mémoire du nœud s'épuise avant que le kubelet réagisse ?**
  Le noyau tue lui-même un processus, en commençant par le score le plus élevé, donc par
  un conteneur `BestEffort` ou un `Burstable` gourmand. Le détail est dans
  [[res-memoire-oom-swap]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/ — Pod Quality of Service Classes : les critères de chaque classe, l'ordre BestEffort, Burstable, Guaranteed, et la classe fixée à la création du Pod.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#pod-selection-for-kubelet-eviction — Node-pressure Eviction, section « Pod selection for kubelet eviction » : le kubelet classe les Pods selon le dépassement de la request et la priorité, et n'utilise pas la classe de QoS elle-même.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#node-out-of-memory-behavior — même page, section « Node out of memory behavior » : les valeurs de `oom_score_adj` par classe, −997, 1000 et la formule des Pods Burstable.
- #link https://github.com/kubernetes/design-proposals-archive/blob/main/node/pod-resource-management.md — Proposition de conception « Pod level resource management in Kubelet » : les Pods Guaranteed à la racine, un cgroup par classe pour Burstable et BestEffort, et le poids minimal du cgroup BestEffort.
- #link https://kubernetes.io/blog/2026/01/30/new-cgroup-v1-to-v2-cpu-conversion-formula/ — New Conversion from cgroup v1 CPU Shares to v2 CPU Weight : l'échelle de `cpu.weight`, de 1 à 10 000, et sa correspondance avec les shares de cgroup v1, dont le minimum de 2 shares qui donne un poids de 1.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/kubelet/cm/qos_container_manager_linux.go — Code du kubelet à l'étiquette v1.37.0, fonction `setCPUCgroupConfig` : le cgroup `BestEffort` reçoit `MinShares` (2 shares, constante de `helpers_linux.go`), le poids le plus faible.
