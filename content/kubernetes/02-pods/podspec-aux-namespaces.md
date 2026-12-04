---
id: pod-podspec-linux
titre: "Entre la PodSpec et un processus Linux isolé, que font le kubelet, le runtime, le plugin CNI et les cgroups ?"
niveau: 5
tags: [pod, kubelet, cri, cgroups]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais où s'arrête Kubernetes et où commence Linux, et qui fait quoi
entre les deux. La réponse qui l'inquiète est « le kubelet crée les conteneurs » : le
kubelet ne crée ni namespace ni interface réseau, et savoir à qui il délègue chaque
étape est ce qui permet de diagnostiquer un Pod bloqué en `ContainerCreating`.

## Réponse en 30 secondes

Le kubelet ne crée aucun conteneur lui-même. Il prépare le cgroup du Pod et ses volumes,
puis pilote le container runtime par la CRI, une API gRPC. Un premier appel,
`RunPodSandbox`, crée le sandbox : le runtime crée un namespace réseau, appelle le plugin
CNI qui y pose une interface et une adresse, puis lance le conteneur `pause`. Le kubelet
demande ensuite l'image, puis `CreateContainer` et `StartContainer` pour chaque
conteneur. Le runtime traduit chaque demande en une spécification OCI que `runc`
exécute : des namespaces de montage et de PID neufs, les namespaces réseau, IPC et UTS
repris de `pause`, et un cgroup placé sous celui du Pod, où les limites deviennent
`cpu.max` et `memory.max`.

## Comprendre

Dans le laboratoire, le Pod `anatomie` déclare dans sa PodSpec, la partie `spec` qui
décrit ses conteneurs, un conteneur `web` limité à 500 millicores, soit une moitié de
processeur, et à 128 Mi de mémoire. Sur le nœud `kubebank-worker`, ce Pod est fait de trois processus : `/pause`,
de PID 168126, le serveur `/agnhost`, de PID 168150, et leur parent commun, un
`containerd-shim-runc-v2` de PID 168100, le petit processus intermédiaire que containerd
lance pour surveiller les conteneurs d'un Pod. Autour d'eux se trouvent un namespace réseau
nommé `cni-eca14ec0…`, une interface `vethfbf4c8e4` côté nœud, et un dossier de cgroup
dont le nom contient l'identifiant du Pod. Chacun de ces objets a été créé par un
composant différent.

```diagram
type: sequence
caption: Le kubelet ne parle qu'au runtime, par la CRI. Le runtime appelle le plugin CNI pour le réseau et runc pour créer les processus isolés.
actors: [kubelet, containerd, plugin CNI, runc]
steps:
  - "kubelet -> kubelet: cgroup du Pod, volumes"
  - "kubelet => containerd: CRI : RunPodSandbox"
  - "containerd -> containerd: crée le namespace réseau"
  - "containerd -> plugin CNI: ADD : veth, adresse, routes"
  - "containerd -> runc: lance pause dans le sandbox"
  - "containerd --> kubelet: sandbox prêt, adresse IP du Pod"
  - "kubelet -> containerd: CRI : PullImage si nécessaire"
  - "kubelet => containerd: CRI : CreateContainer, StartContainer"
  - "containerd -> runc: spec OCI : rejoindre net, ipc, uts"
  - "note runc: namespaces, cgroup, racine, puis exec"
```

Le **kubelet** traduit la PodSpec en appels, et garde pour lui deux préparatifs. Il crée
le cgroup du Pod, un dossier sous `/sys/fs/cgroup` rangé par classe de QoS, ici
`burstable`. La classe de QoS, qualité de service, est déduite des ressources déclarées :
`Burstable` désigne un Pod qui déclare des ressources sans que ses demandes égalent ses
limites, comme ici. Un cgroup est un groupe de processus auquel le noyau applique des limites
de ressources. Il monte aussi les volumes. Pour tout le reste, il est client du
container runtime à travers la CRI, la Container Runtime Interface, une API gRPC servie
ici par containerd sur un socket local.

Le premier appel, `RunPodSandbox`, construit l'enveloppe du Pod. containerd crée un
namespace réseau et l'épingle par un fichier sous `/var/run/netns`. Il exécute ensuite le
plugin CNI, un binaire du nœud choisi par un fichier de configuration : CNI, Container
Network Interface, est la convention par laquelle un runtime demande à un programme
d'attacher un namespace au réseau. Avec le plugin de ce laboratoire, l'opération `ADD`
crée une paire d'interfaces virtuelles, dont une extrémité devient `eth0` dans le
namespace, attribue l'adresse du Pod et pose la route côté nœud. containerd lance alors
`pause`, le processus qui ne fait que dormir et tient les namespaces partagés, dans ce
namespace, avec des namespaces IPC et UTS neufs. La condition `PodReadyToStartContainers`
du Pod passe à vrai à ce moment.

Viennent les conteneurs. Le kubelet demande l'image si la politique l'exige, puis
`CreateContainer` et `StartContainer`. containerd écrit une spécification OCI, le
document standard qui décrit un conteneur à lancer, et la confie à `runc`. La liste des
namespaces de cette spécification résume le modèle du Pod : `pid`, `mount` et `cgroup`
sans chemin, donc créés neufs ; `ipc`, `uts` et `network` avec un chemin
`/proc/168126/ns/…`, donc rejoints chez `pause`. `runc` place le processus dans son
cgroup, change sa racine vers le système de fichiers de l'image, réduit ses privilèges
et exécute la commande.

Les ressources suivent le même trajet. La limite de 500 millicores devient
`cpu.max = 50000 100000`, soit 50 millisecondes de processeur par période de 100, et la
limite de 128 Mi devient `memory.max = 134217728`. Ces valeurs sont écrites dans le
cgroup du Pod et dans celui du conteneur, qui en est un sous-dossier. La demande de
processeur, la request, c'est-à-dire la quantité que le scheduler compte pour choisir le nœud,
devient un
poids relatif, appliqué seulement quand le nœud est saturé.

| Champ de la PodSpec | Ce qu'il devient sur le nœud | Posé par |
|---|---|---|
| le Pod | un cgroup `…pod<uid>.slice` et un sandbox | kubelet, puis runtime |
| le réseau du Pod | un namespace réseau, une paire veth, une adresse, une route | runtime et plugin CNI |
| `containers[].image`, `args` | une racine de fichiers et un processus | runtime et `runc` |
| `resources.limits` | `cpu.max` et `memory.max` | kubelet pour le Pod, runtime pour le conteneur |
| `hostNetwork`, `hostPID`, `shareProcessNamespace` | un namespace du nœud ou du sandbox au lieu d'un neuf | runtime |

## Vérifie-le toi-même

Crée un Pod avec des ressources déclarées, épinglé sur `kubebank-worker` pour que les
commandes sur le nœud visent toujours la même machine.

```bash
kubectl create namespace demo-pod-anatomie
kubectl apply -n demo-pod-anatomie -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: anatomie
spec:
  nodeSelector:
    kubernetes.io/hostname: kubebank-worker
  containers:
  - name: web
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    resources:
      requests:
        cpu: 250m
        memory: 64Mi
      limits:
        cpu: 500m
        memory: 128Mi
EOF
kubectl -n demo-pod-anatomie wait --for=condition=Ready pod/anatomie --timeout=60s
kubectl -n demo-pod-anatomie get pod anatomie -o 'custom-columns=IP:.status.podIP,QOS:.status.qosClass,UID:.metadata.uid'
```

- `-n demo-pod-anatomie` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : abandonne
  après une minute.
- `-o 'custom-columns=...'` : affiche l'adresse, la classe de QoS et l'identifiant du Pod.

```console
pod/anatomie condition met
IP             QOS         UID
10.244.2.243   Burstable   78efab30-849e-4538-bc27-410b30d8abcd
```

Passe sur le nœud et demande au runtime ce qu'il connaît. Dans toute la suite, remplace
les identifiants et les PID par les tiens.

```bash
docker exec kubebank-worker crictl pods --name anatomie
docker exec kubebank-worker crictl ps --pod f17bc11131789
```

- `docker exec kubebank-worker` : exécute la commande dans le nœud.
- `crictl pods --name anatomie` : liste les sandboxes dont le nom contient `anatomie`.
- `crictl ps --pod f17bc11131789` : liste les conteneurs de ce sandbox.

```console
POD ID              CREATED                  STATE               NAME                NAMESPACE           ATTEMPT             RUNTIME
f17bc11131789       Less than a second ago   Ready               anatomie            demo-pod-anatomie   0                   (default)
CONTAINER           IMAGE               CREATED                  STATE               NAME                ATTEMPT             POD ID              POD                 NAMESPACE
3c341762946a8       b3167efc68942       Less than a second ago   Running             web                 0                   f17bc11131789       anatomie            demo-pod-anatomie
```

Le runtime distingue deux objets : le sandbox et le conteneur. Demande le PID du
processus de chacun, puis regarde leur parent.

```bash
docker exec kubebank-worker crictl inspectp -o go-template --template '{{.info.pid}}{{"\n"}}' f17bc11131789
docker exec kubebank-worker crictl inspect -o go-template --template '{{.info.pid}}{{"\n"}}' 3c341762946a8
docker exec kubebank-worker ps -o pid,ppid,user,args -p 168126,168150
docker exec kubebank-worker ps -o pid,ppid,args -p 168100
```

- `inspectp` décrit un sandbox, `inspect` un conteneur.
- `-o go-template` avec `--template '{{.info.pid}}{{"\n"}}'` : n'affiche que le PID du
  processus principal.
- `ps -o pid,ppid,user,args` : affiche le PID, le PID du parent, l'utilisateur et la
  ligne de commande ; `-p` : seulement pour les PID listés.

```console
168126
168150
    PID    PPID USER     COMMAND
 168126  168100 65535    /pause
 168150  168100 root     /agnhost netexec --http-port=8080
    PID    PPID COMMAND
 168100       1 /usr/local/bin/containerd-shim-runc-v2 -namespace k8s.io -id f17bc111317898749694775197b0d340ffb30ee60201d60dfc69f0bb7c371674 -address /run/containerd/containerd.sock
```

`pause` et l'application ont le même parent, un shim lancé pour ce sandbox et rattaché
au processus 1 du nœud. Lis maintenant la liste des namespaces dans la spécification OCI
du sandbox, puis dans celle du conteneur. Prédis lesquels portent un chemin.

```bash
docker exec kubebank-worker sh -c "crictl inspectp f17bc11131789 | jq -c '.info.runtimeSpec.linux.namespaces[]'"
docker exec kubebank-worker sh -c "crictl inspect 3c341762946a8 | jq -c '.info.runtimeSpec.linux.namespaces[]'"
```

- `sh -c "..."` : fait exécuter le tube `|` à l'intérieur du nœud.
- `jq -c '...'` : extrait la liste des namespaces de la description JSON, un par ligne.

```console
{"type":"pid"}
{"type":"ipc"}
{"type":"uts"}
{"type":"mount"}
{"path":"/var/run/netns/cni-eca14ec0-cc15-b48e-4f7f-7b498ca8dd24","type":"network"}
{"type":"pid"}
{"path":"/proc/168126/ns/ipc","type":"ipc"}
{"path":"/proc/168126/ns/uts","type":"uts"}
{"type":"mount"}
{"path":"/proc/168126/ns/net","type":"network"}
{"type":"cgroup"}
```

Le sandbox rejoint le namespace réseau préparé par containerd et crée les autres. Le
conteneur rejoint trois namespaces du processus 168126, c'est-à-dire `pause`. Le noyau
confirme ce partage.

```bash
docker exec kubebank-worker lsns -p 168150
```

- `lsns -p 168150` : liste les namespaces du processus 168150 ; la colonne `PID` donne le
  plus ancien processus de chaque namespace.

```console
        NS TYPE   NPROCS    PID USER  COMMAND
4026531837 user      111      1 root  /sbin/init
4026533767 time       73      1 root  /sbin/init
4026535542 net         2 168126 65535 /pause
4026535958 uts         2 168126 65535 /pause
4026535959 ipc         2 168126 65535 /pause
4026535961 mnt         1 168150 root  /agnhost netexec --http-port=8080
4026535962 pid         1 168150 root  /agnhost netexec --http-port=8080
4026535963 cgroup      1 168150 root  /agnhost netexec --http-port=8080
```

Regarde ce que le plugin CNI a laissé : l'interface dans le namespace du Pod, et la
route côté nœud.

```bash
docker exec kubebank-worker ip -n cni-eca14ec0-cc15-b48e-4f7f-7b498ca8dd24 -4 -o addr show eth0
docker exec kubebank-worker ip route show 10.244.2.243
```

- `ip -n <namespace>` : exécute la commande `ip` dans ce namespace réseau.
- `-4` : adresses IPv4 seulement ; `-o` : une interface par ligne.
- `ip route show 10.244.2.243` : affiche la route du nœud vers l'adresse du Pod.

```console
2: eth0    inet 10.244.2.243/24 brd 10.244.2.255 scope global eth0\       valid_lft forever preferred_lft forever
10.244.2.243 dev vethfbf4c8e4 scope host 
```

Termine par les cgroups. Le sandbox connaît le cgroup parent que le kubelet lui a donné.

```bash
docker exec kubebank-worker crictl inspectp -o go-template --template '{{.info.config.linux.cgroup_parent}}{{"\n"}}' f17bc11131789
docker exec kubebank-worker sh -c "cd /sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-burstable.slice/kubelet-kubepods-burstable-pod78efab30_849e_4538_bc27_410b30d8abcd.slice && grep . cpu.max memory.max memory.min */cgroup.procs"
```

- `grep . fichiers` : affiche chaque fichier précédé de son nom, ce qui tient lieu de
  `cat` sur plusieurs fichiers.

```console
/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-burstable.slice/kubelet-kubepods-burstable-pod78efab30_849e_4538_bc27_410b30d8abcd.slice
cpu.max:50000 100000
memory.max:134217728
memory.min:0
cri-containerd-3c341762946a8c82a369cac6361007f169b05d73f9e059c4ca93901b6fbf30ce.scope/cgroup.procs:168150
cri-containerd-f17bc111317898749694775197b0d340ffb30ee60201d60dfc69f0bb7c371674.scope/cgroup.procs:168126
```

Le chemin porte la classe de QoS et l'identifiant du Pod, tirets remplacés par des
soulignés. Les deux limites du manifeste sont là, la request de mémoire n'a rien
réservé dans `memory.min`, et chaque processus est rangé dans un sous-cgroup au nom de
son conteneur.

```bash
kubectl delete namespace demo-pod-anatomie
```

## Idée reçue

« Le conteneur `pause` contient les autres conteneurs. » Rien ne contient rien : ce
sont trois processus côte à côte, enfants du même shim. `pause` est seulement le premier
occupant des namespaces IPC, UTS et réseau, et les autres conteneurs sont lancés avec la
consigne de les rejoindre. Le namespace réseau n'appartient même pas à `pause` : il est
créé avant lui par containerd, qui l'épingle par un fichier sous `/var/run/netns`.

## Relances probables

- **Que change `hostNetwork: true` ?** Le sandbox n'a plus de namespace réseau à lui et
  le plugin CNI n'intervient pas : le Pod utilise la pile réseau du nœud, avec ses
  interfaces et ses ports. Le sandbox de kube-proxy, sur le même nœud, le montre : sa
  spécification ne liste aucun namespace `network` et son résultat CNI est vide.
  Ce que ce partage avec le nœud coûte en sécurité est dans [[sec-capabilities-host]].
- **Où échoue un Pod bloqué en `ContainerCreating` ?** Souvent avant tout conteneur, à
  la création du sandbox : la condition `PodReadyToStartContainers` reste fausse et un
  événement `FailedCreatePodSandBox` en donne la raison. Les états sont détaillés dans
  [[pod-phases]].
- **Pourquoi le kubelet et le runtime doivent-ils avoir le même cgroup driver ?** Parce
  que les deux écrivent dans la même hiérarchie : le kubelet crée le cgroup du Pod, le
  runtime y range les conteneurs. La documentation impose le même pilote des deux côtés,
  `systemd` ici.
- **Que partage-t-on en plus avec `shareProcessNamespace` ?** Le namespace PID, qui
  cesse d'être neuf pour chaque conteneur. Voir [[pod-partage]] et [[pod-definition]].

## Ce qui distingue une réponse senior

Une réponse senior localise une panne sur cette chaîne au lieu de la décrire. Pas de
sandbox dans `crictl pods` : le blocage est côté kubelet, avant tout appel au runtime.
Dans ce laboratoire, un Pod qui monte un ConfigMap absent reste en `ContainerCreating`
sans aucun sandbox, avec un événement `FailedMount`. Un événement
`FailedCreatePodSandBox` : le runtime ou le plugin CNI, sa configuration, son
allocation d'adresses. Un sandbox prêt mais pas de conteneur : l'image ou la création du
conteneur. Le découpage désigne à chaque fois le journal à lire, celui du kubelet, de
containerd ou du plugin réseau.

Elle sait aussi ce qui n'est pas universel dans ce récit. `pause`, `runc` et les
namespaces partagés décrivent le runtime par défaut. Avec une RuntimeClass qui
sélectionne un runtime à virtualisation matérielle, le sandbox est une machine virtuelle
et l'isolation ne repose plus sur les seuls namespaces du nœud. Le namespace `user`
affiché par `lsns` est ici celui du nœud : l'utilisateur `root` du conteneur est le
`root` du nœud, sauf si le Pod demande `hostUsers: false`, stable depuis Kubernetes 1.36.

Elle relie enfin la structure à l'exploitation. Le parent des conteneurs est le shim,
rattaché au processus 1, et non le kubelet : la documentation confirme qu'un redémarrage
du kubelet laisse tourner les Pods. Le cgroup du Pod porte la limite de l'ensemble, donc
la mémoire consommée par `pause` et par chaque conteneur se compte au même endroit. Et
la request de mémoire ne limite rien : la documentation la réserve surtout au scheduler,
et dans ce laboratoire le fichier `memory.min` du cgroup vaut 0.

## Sources

- #link https://github.com/containerd/containerd/blob/main/docs/cri/architecture.md — Architecture of The CRI Plugin : la séquence complète pour un Pod à un conteneur, du namespace réseau configuré par CNI au conteneur pause, puis à l'image et au conteneur applicatif placés dans les cgroups et namespaces du Pod.
- #link https://kubernetes.io/docs/concepts/containers/cri/ — Container Runtime Interface : le kubelet est client gRPC du container runtime, pour le service de runtime et le service d'images.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-ready-to-start-containers — Pod Lifecycle, section « Pod readiness to start containers » : volumes montés, puis sandbox et réseau configurés par le runtime, avant le téléchargement des images et la création des conteneurs.
- #link https://github.com/opencontainers/runtime-spec/blob/main/config-linux.md — OCI Runtime Specification, configuration Linux, section « Namespaces » : un namespace avec `path` est rejoint, un namespace sans `path` est créé.
- #link https://www.cni.dev/docs/spec/#add-add-container-to-network-or-apply-modifications — CNI Specification, opération « ADD » : le runtime demande au plugin de créer l'interface dans le namespace du conteneur et d'en rendre le résultat.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/network-plugins/ — Network Plugins : c'est le container runtime, et plus le kubelet depuis la 1.24, qui charge les plugins CNI.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — Resource Management for Pods and Containers, section « How Kubernetes applies resource requests and limits » : la limite CPU est un plafond, la request CPU un poids, la limite mémoire une limite de cgroup, la request mémoire sert surtout au scheduling.
- #link https://kubernetes.io/docs/tasks/administer-cluster/reserve-compute-resources/#enabling-qos-and-pod-level-cgroups — Reserve Compute Resources for System Daemons, section « Enabling QoS and Pod level cgroups » : le kubelet range les Pods sous une hiérarchie de cgroups qu'il gère ; la section suivante, « Configuring a cgroup driver », traite du pilote qui la réalise.
- #link https://kubernetes.io/docs/setup/production-environment/container-runtimes/#cgroup-drivers — Container Runtimes, section « cgroup drivers » : le kubelet et le runtime doivent utiliser le même pilote.
- #link https://man7.org/linux/man-pages/man7/namespaces.7.html — namespaces(7) : les types de namespaces, et leur durée de vie, liée au dernier processus membre ou à un fichier qui les épingle.
- #link https://kubernetes.io/docs/concepts/containers/runtime-class/ — Runtime Class : choisir par Pod un runtime différent, par exemple à virtualisation matérielle.
- #link https://kubernetes.io/docs/concepts/workloads/pods/user-namespaces/ — User Namespaces : le champ `hostUsers: false` isole les utilisateurs du conteneur de ceux du nœud.
