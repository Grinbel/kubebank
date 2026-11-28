---
id: arch-composants
titre: "Quels sont les composants d'un cluster Kubernetes, et que fait chacun ?"
niveau: 1
tags: [architecture, control-plane, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est la question d'ouverture. Le jury vérifie que tu sépares ce qui décide de ce qui
exécute, et que tu sais par où passe toute communication. Une liste de noms récitée sans
lien entre eux est la réponse qui l'inquiète.

## Réponse en 30 secondes

Un cluster a deux moitiés. Le control plane décide : `kube-apiserver` expose l'API et il est
le point de passage de tous les autres ; `etcd` est la base clé-valeur qui garde l'état du
cluster ; `kube-scheduler` choisit un nœud pour chaque Pod qui n'en a pas ;
`kube-controller-manager` fait tourner les boucles qui ramènent l'état réel vers l'état
demandé. Les nœuds exécutent : sur chacun, `kubelet` lance les conteneurs des Pods qui lui
sont attribués en pilotant un container runtime comme containerd, et `kube-proxy` programme
les règles réseau des Services. Aucun composant ne commande un autre : tous lisent et
écrivent des objets dans l'API server.

## Comprendre

Pars du cluster de laboratoire de ce livre : quatre machines, dont une porte le rôle
`control-plane` et trois sont des workers, les machines qui font tourner les applications.
Kubernetes n'y lance pas des conteneurs isolés mais des Pods : un Pod est un groupe d'un ou
plusieurs conteneurs qui partagent le même réseau, et c'est la plus petite unité que le
cluster place sur une machine. Sur la première tournent quatre programmes que tu
ne trouveras pas sur les autres, et sur toutes tournent deux agents. Le schéma place chacun
et montre le seul sens de dépendance qui compte : tout le monde parle à l'API server, et
l'API server est le seul à parler à etcd.

```diagram
type: blocks
caption: Tous les composants passent par kube-apiserver, qui est le seul client d'etcd. Les traits pointent vers le composant qu'on interroge.
nodes:
  - {id: sched, label: kube-scheduler, sub: "choisit un nœud", at: [2, 1]}
  - {id: cm, label: kube-controller-manager, sub: "boucles de contrôle", at: [3, 1]}
  - {id: etcd, label: etcd, sub: "état du cluster", at: [4, 1], style: store}
  - {id: kubectl, label: kubectl, sub: "toi, ou une CI", at: [1, 2], style: ext}
  - {id: api, label: kube-apiserver, sub: "API HTTPS : authentifie, autorise, valide", at: [2, 2], w: 3, style: accent}
  - {id: kubelet, label: kubelet, sub: "lance les Pods du nœud", at: [2, 3]}
  - {id: proxy, label: kube-proxy, sub: "règles des Services", at: [3, 3]}
  - {id: cri, label: containerd, sub: "container runtime", at: [2, 4]}
groups:
  - {label: control plane, from: [2, 1], to: [4, 2]}
  - {label: "chaque nœud", from: [2, 3], to: [3, 4]}
edges:
  - kubectl -> api: HTTPS
  - sched -> api: watch, bind
  - cm -> api: watch, écrit
  - api <-> etcd: lit, écrit
  - kubelet -> api: watch, status
  - proxy -> api: watch
  - kubelet -> cri: CRI
```

Le control plane tient en quatre programmes. `kube-apiserver` expose l'API HTTP de
Kubernetes : chaque requête y est authentifiée, autorisée, puis validée avant d'être
enregistrée. `etcd` est une base clé-valeur cohérente et hautement disponible où l'API
server range tous les objets du cluster. `kube-scheduler` surveille les Pods qui n'ont pas
encore de nœud et leur en attribue un. `kube-controller-manager` regroupe dans un seul
processus des dizaines de contrôleurs, chacun chargé d'un type d'objet : celui des
Deployments maintient le nombre voulu de copies d'une application, celui des Nodes
surveille les machines, celui des Jobs mène des tâches jusqu'à leur fin. Chez un fournisseur
de cloud s'ajoute un cinquième programme, optionnel, `cloud-controller-manager`, qui
porte ce qui dépend du fournisseur, par exemple créer un load balancer.

Chaque nœud, y compris celui du control plane, fait tourner deux agents. Le `kubelet`
reçoit de l'API server la liste des Pods attribués à son nœud, par un watch : une
connexion qui reste ouverte et lui envoie chaque changement, puis s'assure que leurs
conteneurs tournent. Il ne lance rien lui-même : il le demande à un container runtime,
containerd dans notre cluster, à travers une interface normalisée appelée CRI (Container
Runtime Interface). `kube-proxy` traduit les objets Service en règles réseau locales. Un
Service est une adresse stable placée devant un groupe de Pods, et ces règles font qu'un
paquet envoyé à cette adresse arrive à l'un des Pods qui répondent. La documentation le marque optionnel,
parce que certains plugins réseau se chargent eux-mêmes de ce travail.

La règle à retenir tient dans la forme du schéma, une étoile. Le scheduler ne contacte
jamais le kubelet, et le controller manager ne contacte jamais le scheduler. Le scheduler
écrit dans l'API « ce Pod va sur ce nœud », et le kubelet du nœud, qui observe l'API, le
découvre. Cette indirection permet de remplacer ou de redémarrer un composant sans prévenir
les autres, et elle fait de l'API server le seul endroit où contrôler les accès.

Reste ce que le cluster ne fournit pas seul. Le réseau des Pods vient d'un plugin CNI
(Container Network Interface), kindnet dans notre laboratoire, et la résolution des noms
de Services vient de CoreDNS. Ce sont des modules complémentaires, déployés comme des Pods
ordinaires. Le laboratoire en ajoute un troisième, metrics-server, qui relève la
consommation de processeur et de mémoire des nœuds et des Pods pour `kubectl top` et
l'autoscaling. Tu les verras tous les trois dans la liste ci-dessous.

## Vérifie-le toi-même

Prédis d'abord ce que tu dois trouver sur le nœud du control plane et sur un worker, puis
liste les Pods du namespace système avec le nœud qui porte chacun.

```bash
kubectl get pods -n kube-system -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

- `-n kube-system` : le namespace où vivent les composants du cluster.
- `-o custom-columns=...` : n'affiche que les colonnes demandées, ici le nom du Pod et le
  champ `spec.nodeName`, le nœud qui l'exécute.

```console
POD                                              NODE
coredns-559f6c778d-8l9cq                         kubebank-control-plane
coredns-559f6c778d-lk76g                         kubebank-control-plane
etcd-kubebank-control-plane                      kubebank-control-plane
kindnet-6t7hp                                    kubebank-worker
kindnet-9fs7c                                    kubebank-worker2
kindnet-nw4mf                                    kubebank-control-plane
kindnet-pzqff                                    kubebank-worker3
kube-apiserver-kubebank-control-plane            kubebank-control-plane
kube-controller-manager-kubebank-control-plane   kubebank-control-plane
kube-proxy-d5ld5                                 kubebank-worker2
kube-proxy-grbhb                                 kubebank-worker
kube-proxy-jgfvd                                 kubebank-worker3
kube-proxy-kwkx4                                 kubebank-control-plane
kube-scheduler-kubebank-control-plane            kubebank-control-plane
metrics-server-76558b4bb9-576fl                  kubebank-worker3
```

Les quatre programmes du control plane n'existent qu'en un exemplaire, sur le nœud
`kubebank-control-plane`. `kube-proxy` et le plugin réseau `kindnet` ont un Pod par nœud,
quatre en tout. CoreDNS tourne en deux exemplaires. La dernière ligne, `metrics-server`,
ne vient pas de kind : c'est le script du laboratoire, `lab/up.sh`, qui l'installe, et un
cluster kind nu ne l'a pas. C'est le scheduler qui lui a choisi un nœud, donc le tien
sera peut-être sur un autre worker. Le kubelet n'apparaît pas : il ne peut pas être un
Pod, puisque c'est lui qui lance les Pods. C'est un service du système, que tu peux voir
sur le nœud lui-même.

```bash
docker exec kubebank-worker systemctl is-active kubelet containerd
```

- `docker exec kubebank-worker` : avec kind, chaque nœud est un conteneur Docker ; cette
  commande exécute la suite à l'intérieur du nœud `kubebank-worker`.
- `systemctl is-active` : répond `active` pour chaque service systemd en cours d'exécution.

```console
active
active
```

## Idée reçue

« Le nœud master exécute les conteneurs du control plane, donc Docker tourne dessus. »
Deux erreurs dans cette phrase. Le terme en usage est control plane, et rien n'oblige ses
composants à tourner dans des conteneurs : avec kubeadm, l'outil d'installation officiel, ils sont des Pods statiques, que le kubelet lance à partir de fichiers posés
sur le disque du nœud, mais sur une offre managée comme GKE ou EKS tu ne les vois pas du tout.
Ensuite, Kubernetes ne dépend pas de Docker : le kubelet parle à tout runtime qui
implémente CRI, et c'est containerd qui tourne dans ce laboratoire.

## Relances probables

- **Lequel de ces composants garde un état ?** Seul etcd. Les autres peuvent redémarrer et
  reconstruire ce qu'ils savent en relisant l'API, ce qui est le sujet de
  [[arch-panne-control-plane]].
- **Comment le kubelet apprend-il qu'un Pod lui est destiné ?** Il maintient une connexion
  ouverte avec l'API server, un watch, filtrée sur les Pods dont `spec.nodeName` vaut le
  nom de son nœud. Le détail du trajet est dans [[arch-apply-au-conteneur]].
- **Où tournent CoreDNS, metrics-server et le plugin réseau ?** Sur les nœuds, comme des
  Pods ordinaires. Ce sont des modules complémentaires, pas des composants du control
  plane : un cluster démarre sans metrics-server, seuls `kubectl top` et l'autoscaling en
  dépendent.

## Sources

- #link https://kubernetes.io/docs/concepts/overview/components/ — Kubernetes Components : la liste des composants du control plane et des nœuds, avec une phrase pour chacun, et la mention « optional » de kube-proxy et de cloud-controller-manager.
- #link https://kubernetes.io/docs/concepts/architecture/ — Cluster Architecture : le rôle détaillé de chaque composant et la section « Addons » pour le DNS et le plugin réseau.
- #link https://kubernetes.io/docs/concepts/architecture/control-plane-node-communication/ — Communication between Nodes and the Control Plane : le modèle « hub-and-spoke », où tout usage de l'API depuis les nœuds aboutit à l'API server.
- #link https://kubernetes.io/docs/concepts/containers/cri/ — Container Runtime Interface (CRI) : le protocole entre le kubelet et le container runtime.
- #link https://kubernetes.io/docs/concepts/security/api-server-bypass-risks/#the-etcd-api — Kubernetes API Server Bypass Risks, section « The etcd API » : les seuls clients qui ont besoin d'accéder à etcd sont l'API server et l'outil de sauvegarde.
