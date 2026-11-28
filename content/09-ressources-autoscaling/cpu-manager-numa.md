---
id: res-cpu-manager
titre: "Comment donner des cœurs exclusifs à un Pod, et que font le CPU Manager et le Topology Manager ?"
niveau: 5
tags: [cpu-manager, topology-manager, numa, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question s'adresse à quelqu'un qui a fait tourner des charges sensibles à la latence :
traitement réseau, calcul, bases de données en mémoire. Le jury vérifie que tu connais
les conditions exactes pour obtenir des cœurs exclusifs, et ce que l'alignement NUMA
ajoute. La réponse qui inquiète croit qu'une limit de CPU réserve des cœurs.

## Réponse en 30 secondes

Par défaut, une limit de CPU est un quota de temps : les threads du conteneur se promènent
sur tous les cœurs du nœud. Le CPU Manager du kubelet, réglé sur la politique `static`,
change cela pour un cas précis : un conteneur d'un Pod `Guaranteed` dont la request de CPU
est un nombre entier reçoit des cœurs pour lui seul, par le contrôleur de cgroup `cpuset`.
Les autres Pods se partagent le reste. Le Topology Manager coordonne ensuite les
attributions de CPU, de mémoire et de périphériques pour les placer sur le même nœud
NUMA, selon une politique qui va de `best-effort` à `single-numa-node`. Ce sont des
réglages du kubelet, par nœud. Le scheduler n'en sait rien, donc un Pod peut être placé
sur un nœud puis refusé par le kubelet.

## Comprendre

Sur un cluster jetable dont le worker a 16 cœurs logiques, ceux de la machine hôte du
relevé, le kubelet est passé en
politique `static` avec le cœur 0 réservé au système. Trois Pods y tournent. Le Pod
`exclusif`, `Guaranteed` avec 2 CPU, voit dans `/proc/1/status` la liste de cœurs
autorisés `2-3`. Les Pods `fraction`, `Guaranteed` avec `1500m`, et `partage`,
`Burstable` avec une request de 2 CPU, voient tous deux `0-1,4-15`. Seul le premier
remplit les deux conditions.

```diagram
type: blocks
caption: Sur ce worker de 16 cœurs logiques, la politique static retire les cœurs 2 et 3 du pool partagé pour les donner au seul conteneur Guaranteed qui demande un nombre entier de CPU.
nodes:
  - {id: ex, label: Pod exclusif, sub: "Guaranteed, 2 CPU", at: [1, 1], style: accent}
  - {id: fr, label: Pod fraction, sub: "Guaranteed, 1500m", at: [2, 1]}
  - {id: pa, label: Pod partage, sub: "Burstable, 2 CPU", at: [3, 1]}
  - {id: c23, label: cœurs 2-3, sub: "exclusifs, sans quota", at: [1, 2], style: store}
  - {id: pool, label: pool partagé, sub: "cœurs 0-1 et 4-15", at: [2, 2], w: 2, style: store}
edges:
  - ex -> c23: cpuset
  - fr -> pool: quota
  - pa -> pool: quota
```

Le noyau Linux dispose de deux façons de limiter le CPU d'un cgroup, un groupe de
processus. La première est le quota de temps de `cpu.max`, qui ne dit rien de l'endroit
où tournent les threads. La seconde est le contrôleur `cpuset`, qui restreint les cœurs
utilisables. Le CPU Manager est le composant du kubelet qui pilote ce second réglage. Sa
politique par défaut, `none`, ne fait rien de plus que le quota. Sa politique `static`
maintient un pool partagé, qui contient au départ tous les cœurs. Quand un conteneur
éligible arrive, elle retire des cœurs du pool et les écrit dans le `cpuset` de ce
conteneur. Le pool rétréci est réécrit dans le `cpuset` de tous les autres.

Deux conditions rendent un conteneur éligible : son Pod est `Guaranteed`, et sa request de
CPU est un entier. Le Pod `fraction` échoue à la seconde, le Pod `partage` à la première.
Pour le conteneur exclusif, le kubelet n'utilise plus le quota : son `cpu.max` vaut
`max`, puisque les deux cœurs bornent déjà sa consommation. Il n'est donc jamais
suspendu en cours de période, ce qui est le but recherché.

L'exclusivité ne vaut qu'entre Pods. Les démons du système peuvent encore tourner sur ces
cœurs, et le cœur réservé reste dans le pool partagé tant que l'option
`strict-cpu-reservation` n'est pas activée. Le choix des cœurs suit la topologie : ici
les cœurs logiques 2 et 3 sont les deux threads matériels d'un même cœur physique.
L'option `full-pcpus-only` va plus loin et refuse un Pod qui ne peut pas recevoir des
cœurs physiques entiers.

Le **Topology Manager** traite un problème de machines à plusieurs processeurs. Sur une
machine NUMA, pour Non-Uniform Memory Access, chaque processeur a sa propre mémoire
proche, et accéder à celle d'un autre coûte plus cher. Sans coordination, le CPU Manager
peut donner des cœurs d'un nœud NUMA et le Device Manager une carte réseau branchée sur
un autre. Le Topology Manager demande à chacun de ces composants ses possibilités, sous
forme d'indices, et retient un placement commun. Sa politique décide quoi faire quand
l'alignement est impossible : `best-effort` admet le Pod quand même, `restricted` et
`single-numa-node` le refusent. Le Pod refusé passe en échec avec une erreur d'affinité
de topologie, et le scheduler ne le replace pas ailleurs de lui-même.

Le worker de l'expérience n'a qu'un nœud NUMA, donc le Topology Manager n'y a rien à
aligner. Sa politique y est `none`, la valeur par défaut, comme sur le laboratoire.

## Vérifie-le toi-même

L'expérience modifie le kubelet d'un nœud : elle se fait sur un cluster jetable. Crée-le
depuis la racine du dépôt et lis la politique actuelle du worker.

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
kubectl get --raw /api/v1/nodes/kb-res-worker/proxy/configz | grep -o -E '"(cpuManagerPolicy|topologyManagerPolicy|topologyManagerScope)":"[a-z-]*"'
```

- `. lab/versions.env` : charge la variable `NODE_IMAGE`, l'image de nœud du laboratoire.
- `--name kb-res` : le nom du cluster ; `--image` : l'image des nœuds.
- `--kubeconfig lab/kubeconfig-res` : écrit les accès dans un fichier à part.
- `--config -` : lit la description du cluster sur l'entrée standard.
- `--raw` : interroge ce chemin de l'API, qui relaie vers le kubelet et renvoie sa
  configuration courante.
- `grep -o -E` : n'affiche que les fragments qui correspondent au motif, écrit en
  expression régulière étendue.

```console
"cpuManagerPolicy":"none"
"topologyManagerPolicy":"none"
"topologyManagerScope":"container"
```

Change la politique. La documentation impose un ordre : arrêter le kubelet, supprimer le
fichier d'état du CPU Manager, modifier la configuration, redémarrer. Sur un nœud qui
porte déjà des Pods, il faudrait d'abord le vider.

```bash
docker exec kb-res-worker systemctl stop kubelet
docker exec kb-res-worker rm /var/lib/kubelet/cpu_manager_state
docker exec -i kb-res-worker sh -c 'cat >> /var/lib/kubelet/config.yaml' <<'EOF'
cpuManagerPolicy: static
reservedSystemCPUs: "0"
EOF
docker exec kb-res-worker systemctl start kubelet
```

- `docker exec kb-res-worker` : exécute la commande dans le nœud, un conteneur Docker avec kind.
- `docker exec -i` : transmet en plus l'entrée standard, ici les deux lignes à ajouter.
- `sh -c '...'` : lance un shell dans le nœud pour que la redirection `>>` s'y applique.

Attends vingt secondes, puis lis la capacité et l'allocatable en CPU, et le nouvel état.

```bash
sleep 20
kubectl get node kb-res-worker -o jsonpath='{.status.capacity.cpu}{" "}{.status.allocatable.cpu}{"\n"}'
docker exec kb-res-worker cat /var/lib/kubelet/cpu_manager_state
```

- `-o jsonpath='...'` : affiche le nombre de CPU de `capacity`, puis celui de `allocatable`.

```console
16 15
{"policyName":"static","defaultCpuSet":"0-15","checksum":4220024897,"data":"{\"policyName\":\"static\",\"defaultCpuSet\":\"0-15\"}","dataChecksum":2316970350}
```

Le cœur réservé a quitté l'allocatable, et le pool partagé, `defaultCpuSet`, contient
encore les seize cœurs. Crée les trois Pods et prédis lequel obtiendra des cœurs exclusifs.

```bash
kubectl create namespace demo-res-cpumanager
kubectl apply -n demo-res-cpumanager -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: exclusif
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: "2", memory: 64Mi}
      limits: {cpu: "2", memory: 64Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: fraction
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: 1500m, memory: 64Mi}
      limits: {cpu: 1500m, memory: 64Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: partage
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: "2", memory: 64Mi}
      limits: {cpu: "3", memory: 64Mi}
EOF
kubectl -n demo-res-cpumanager wait --for=condition=Ready pod --all --timeout=120s
for p in exclusif fraction partage; do kubectl -n demo-res-cpumanager exec $p -- grep Cpus_allowed_list /proc/1/status; done
```

- `-n demo-res-cpumanager` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que chaque Pod soit prêt ; `--all` vise tous les Pods.
- `--timeout=120s` : abandonne après deux minutes.
- `exec $p --` : exécute dans le conteneur la commande placée après `--`.

```console
Cpus_allowed_list:	2-3
Cpus_allowed_list:	0-1,4-15
Cpus_allowed_list:	0-1,4-15
```

Le Pod `exclusif` est seul sur les cœurs 2 et 3, que les deux autres ont perdus. Compare
maintenant le quota de chacun.

```bash
for p in exclusif fraction partage; do kubectl -n demo-res-cpumanager exec $p -- cat /sys/fs/cgroup/cpu.max; done
```

- `cat /sys/fs/cgroup/cpu.max` : le quota de CPU du conteneur, puis la période.

```console
max 100000
150000 100000
300000 100000
```

Le conteneur exclusif n'a plus de quota, les deux autres gardent le leur. Le fichier
d'état du kubelet enregistre l'attribution, et le système donne la topologie du nœud.

```bash
docker exec kb-res-worker cat /var/lib/kubelet/cpu_manager_state
docker exec kb-res-worker lscpu | grep -i -E "numa|thread|core|socket"
docker exec kb-res-worker sh -c 'cat /sys/devices/system/cpu/cpu1/topology/thread_siblings_list /sys/devices/system/cpu/cpu2/topology/thread_siblings_list'
```

- `grep -i` : ignore la casse ; `-E` active le `|` entre les motifs.
- `thread_siblings_list` : pour un cœur logique, la liste des cœurs logiques qui partagent
  son cœur physique.

```console
{"policyName":"static","defaultCpuSet":"0-1,4-15","entries":{"44f28d38-85e9-49c9-be41-cc80e5d8908a":{"agnhost":"2-3"}},"checksum":2728594182,"data":"{\"policyName\":\"static\",\"defaultCpuSet\":\"0-1,4-15\",\"entries\":{\"44f28d38-85e9-49c9-be41-cc80e5d8908a\":{\"agnhost\":\"2-3\"}}}","dataChecksum":660876901}
Thread(s) per core:                      2
Core(s) per socket:                      8
Socket(s):                               1
NUMA node(s):                            1
NUMA node0 CPU(s):                       0-15
0-1
2-3
```

La ligne `Flags`, qui correspond aussi au motif, est retirée de la sortie. Huit cœurs
physiques à deux threads et un seul nœud NUMA. Les deux dernières lignes montrent que les cœurs logiques 2 et 3 sont les deux threads d'un même cœur physique :
le kubelet a donné un cœur physique entier. Supprime le Pod exclusif, attends huit
secondes et relis les cœurs autorisés du Pod `partage`.

```bash
kubectl -n demo-res-cpumanager delete pod exclusif
sleep 8
kubectl -n demo-res-cpumanager exec partage -- grep Cpus_allowed_list /proc/1/status
```

- `delete pod exclusif` : supprime le Pod qui détenait les cœurs 2 et 3.

```console
pod "exclusif" deleted from demo-res-cpumanager namespace
Cpus_allowed_list:	0-15
```

Les cœurs sont revenus dans le pool partagé, et le kubelet a réécrit le `cpuset` des
conteneurs restants. Supprime le cluster jetable.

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
Deleted nodes: ["kb-res-control-plane" "kb-res-worker"]
```

## Idée reçue

« Avec une limit de 2 CPU, mon conteneur dispose de deux cœurs. » Il dispose de 200
millisecondes de CPU par période de 100, à prendre sur n'importe quel cœur du nœud. Ses
threads migrent, partagent leurs caches avec ceux des voisins et sont suspendus dès que
le quota est consommé. Deux cœurs réservés demandent la politique `static`, un Pod
`Guaranteed` et une request entière, les trois à la fois. L'expérience le montre avec le
Pod `partage`, qui demande 2 CPU et reste dans le pool commun.

## Relances probables

- **Pourquoi faut-il réserver du CPU pour activer la politique static ?** Parce que sans
  réservation les Pods exclusifs pourraient vider le pool partagé, et plus rien ne
  resterait pour les autres Pods ni pour le système. Le kubelet refuse cette
  configuration.
- **Peut-on redimensionner en place un Pod qui a des cœurs exclusifs ?** Non, c'est une
  des limites documentées du redimensionnement en place, traité dans [[res-resize]].
- **Que voit le scheduler de tout cela ?** Rien. Il place le Pod d'après les requests et
  l'allocatable. Avec une politique `restricted` ou `single-numa-node`, le kubelet peut
  refuser à l'admission un Pod que le scheduler vient de lui attribuer.
- **Quel rapport avec le débat sur les limites de CPU ?** Les cœurs exclusifs sont le cas
  où request égale limit devient un avantage net : plus de quota, plus de throttling.
  Le débat général est dans [[res-limites-cpu]].

## Ce qui distingue une réponse senior

Une réponse senior sait ce que le mécanisme coûte. Un cœur donné en exclusivité est
perdu pour le pool partagé même quand son Pod ne fait rien, ce qui baisse le taux
d'occupation du nœud. Elle réserve donc ces réglages à des pools de nœuds dédiés,
étiquetés et protégés par un taint, plutôt que de les activer partout. Elle connaît la
procédure de changement de politique, vidage du nœud et suppression du fichier d'état, et
l'erreur du kubelet quand on l'oublie. Elle sait que le Topology Manager ne gère pas plus
de huit nœuds NUMA par défaut, et que l'absence de vision du scheduler oblige à prévoir
la relance des Pods refusés par un contrôleur. Elle pense enfin au Memory Manager, qui
fait pour la mémoire et les huge pages des Pods `Guaranteed` ce que le CPU Manager fait
pour les cœurs.

## Sources

- #link https://kubernetes.io/docs/concepts/resource-management/resource-managers/#cpu-manager — Node Resource Managers, section « CPU manager » : les politiques `none` et `static`, les deux conditions d'éligibilité, et l'exclusivité qui ne vaut qu'entre Pods.
- #link https://kubernetes.io/docs/concepts/resource-management/resource-managers/#static-policy — même page, section « Static policy » : le pool partagé, la réservation de CPU obligatoire, et l'absence de quota CFS pour les conteneurs à cœurs exclusifs.
- #link https://kubernetes.io/docs/concepts/resource-management/resource-managers/#cpu-policy-static--options — même page, section « Static policy options » : `full-pcpus-only` et `strict-cpu-reservation`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/cpu-management-policies/#changing-the-cpu-manager-policy — Control CPU Management Policies on the Node, section « Changing the CPU Manager Policy » : vider le nœud, arrêter le kubelet, supprimer `cpu_manager_state`, modifier la configuration, redémarrer.
- #link https://kubernetes.io/docs/tasks/administer-cluster/topology-manager/ — Control Topology Management Policies on a Node : les fournisseurs d'indices, les politiques `none`, `best-effort`, `restricted` et `single-numa-node`, et les portées `container` et `pod`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/topology-manager/#known-limitations — même page, section « Known limitations » : huit nœuds NUMA au plus, et un scheduler qui ignore la topologie.
- #link https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/#explicitly-reserved-cpu-list — Reserve Compute Resources for System Daemons, section « Explicitly Reserved CPU List » : le champ `reservedSystemCPUs`.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/ — Resize CPU and Memory Resources assigned to Containers, section « Limitations » : les Pods gérés par une politique statique de CPU ou de mémoire ne se redimensionnent pas en place.
- #link https://kubernetes.io/docs/concepts/resource-management/resource-managers/#memory-manager — Node Resource Managers, section « Memory manager » : l'attribution de mémoire et de huge pages aux Pods Guaranteed, alignée par le Topology Manager.
