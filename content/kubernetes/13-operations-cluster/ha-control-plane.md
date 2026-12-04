---
id: ops-ha-control-plane
titre: "Comment rend-on un control plane hautement disponible : etcd empilé ou externe, et quel rôle joue le load balancer ?"
niveau: 3
tags: [haute-disponibilite, control-plane, etcd, load-balancer]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre que la haute disponibilité du control plane se règle composant par
composant, parce que chacun a un mode de redondance différent. La réponse qui l'inquiète
est « on met trois masters », sans dire ce qui se passe devant eux, ni entre eux, ni
pourquoi trois plutôt que deux.

## Réponse en 30 secondes

Il faut traiter trois choses. Les API servers ne gardent aucun état, donc ils tournent
tous en même temps derrière un load balancer, dont l'adresse est la seule que connaissent
les kubelets et `kubectl`. Le controller manager et le scheduler tournent aussi en
plusieurs exemplaires, mais un seul travaille à la fois : il détient un Lease, et les
autres attendent. Enfin etcd tourne en trois membres ou plus, toujours en nombre impair,
pour garder une majorité. Avec la topologie empilée, chaque nœud du control plane héberge
un membre etcd, ce qui demande trois machines. Avec la topologie externe, etcd a ses
propres machines, ce qui en demande six mais sépare les pannes.

## Comprendre

Le laboratoire a un seul nœud de control plane. Sa configuration kubeadm contient pourtant
la ligne `controlPlaneEndpoint: kubebank-control-plane:6443`. Cette adresse est celle que
tous les kubelets et tous les kubeconfig utilisent pour joindre l'API. Dans un cluster
hautement disponible, elle ne désigne pas un nœud mais un load balancer, placé devant
plusieurs API servers.

```diagram
type: blocks
caption: Topologie empilée, avec trois nœuds de control plane. Le load balancer répartit vers les trois API servers, et chacun ne parle qu'au membre etcd de son propre nœud.
nodes:
  - {id: cli, label: "kubelets, kubectl", at: [1, 2], style: ext}
  - {id: lb, label: load balancer, sub: "TCP 6443", at: [2, 2], style: accent}
  - {id: a1, label: kube-apiserver, at: [3, 1]}
  - {id: a2, label: kube-apiserver, at: [3, 2]}
  - {id: a3, label: kube-apiserver, at: [3, 3]}
  - {id: e1, label: etcd, sub: "membre 1", at: [4, 1], style: store}
  - {id: e2, label: etcd, sub: "membre 2", at: [4, 2], style: store}
  - {id: e3, label: etcd, sub: "membre 3", at: [4, 3], style: store}
groups:
  - {label: "nœud 1", from: [3, 1], to: [4, 1]}
  - {label: "nœud 2", from: [3, 2], to: [4, 2]}
  - {label: "nœud 3", from: [3, 3], to: [4, 3]}
edges:
  - cli -> lb
  - lb -> a1
  - lb -> a2
  - lb -> a3
  - a1 -> e1
  - a2 -> e2
  - a3 -> e3
  - e1 <-> e2: Raft
  - e2 <-> e3: Raft
```

L'API server ne garde aucun état : tout est dans etcd. Plusieurs exemplaires peuvent donc
servir en même temps, et il suffit de répartir les connexions entre eux. Le load balancer
travaille au niveau TCP et contrôle la santé de chaque API server en ouvrant une connexion
sur le port 6443. Il devient lui-même un point unique de panne, donc il doit être
redondant : un load balancer du fournisseur cloud, ou deux machines qui se partagent une
adresse virtuelle. L'adresse se choisit à la création, avec l'option
`--control-plane-endpoint` de `kubeadm init`. kubeadm ne sait pas convertir après coup un
cluster créé sans elle.

Le controller manager et le scheduler posent un autre problème. Deux schedulers actifs en
même temps prendraient des décisions concurrentes. Chaque exemplaire tente donc d'obtenir
un **Lease**, un objet de l'API qui sert de verrou avec une durée de validité. Celui qui
le détient travaille et le renouvelle ; les autres attendent qu'il expire. C'est
l'élection de leader. Dans le laboratoire, ce Lease dure quinze secondes.

Reste etcd, le seul composant qui porte des données. Il lui faut une majorité de membres
pour accepter une écriture, donc trois membres pour tolérer une panne et cinq pour en
tolérer deux. Deux topologies existent.

| | etcd empilé | etcd externe |
|---|---|---|
| Où tourne etcd | sur chaque nœud du control plane | sur des machines dédiées |
| Machines pour le control plane | trois au minimum | six au minimum |
| À qui parle un API server | au membre etcd de son nœud | à tous les membres etcd |
| Perte d'une machine | un API server et un membre etcd d'un coup | l'un ou l'autre |
| Mise en place | celle de kubeadm par défaut | un cluster etcd à monter d'abord |

La topologie empilée est plus simple et suffit à la plupart des clusters. Son défaut est
de coupler deux pannes : un nœud perdu emporte à la fois de la capacité d'API et une voix
dans le quorum. La topologie externe coûte le double de machines et se justifie quand
etcd a besoin de disques et d'un dimensionnement à lui.

Les nœuds suivants rejoignent le control plane avec `kubeadm join --control-plane`. Ils
ont besoin des mêmes autorités de certification que le premier. L'option `--upload-certs`
de `kubeadm init` les dépose chiffrées dans un Secret, qui expire au bout de deux heures.

## Vérifie-le toi-même

Ces commandes en lecture seule montrent, sur un cluster à un seul control plane, les
mécanismes qui serviraient avec trois. Commence par l'adresse partagée.

```bash
kubectl -n kube-system get configmap kubeadm-config -o jsonpath='{.data.ClusterConfiguration}' | grep controlPlaneEndpoint
```

- `-n kube-system` : le namespace où kubeadm range sa configuration.
- `-o jsonpath='{.data.ClusterConfiguration}'` : n'affiche que la configuration du
  cluster contenue dans le ConfigMap.
- `grep controlPlaneEndpoint` : ne garde que la ligne de l'adresse partagée.

```console
controlPlaneEndpoint: kubebank-control-plane:6443
```

Regarde ensuite à quel etcd parle l'API server. Prédis l'adresse : celle du nœud, ou
l'adresse locale ?

```bash
docker exec kubebank-control-plane grep etcd-servers /etc/kubernetes/manifests/kube-apiserver.yaml
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud du control plane.
- `grep etcd-servers` : ne garde que la ligne de l'option `--etcd-servers`.

```console
    - --etcd-servers=https://127.0.0.1:2379
```

L'adresse est `127.0.0.1` : c'est la signature de la topologie empilée, où chaque API
server ne connaît que le membre etcd de son nœud. Termine par les Leases.

```bash
kubectl -n kube-system get leases
kubectl -n kube-system get lease kube-scheduler -o jsonpath='{.spec.leaseDurationSeconds}{"\n"}'
```

- `-o jsonpath='{.spec.leaseDurationSeconds}{"\n"}'` : n'affiche que la durée de validité
  du Lease, suivie d'un retour à la ligne.

```console
NAME                                   HOLDER                                                                      AGE
apiserver-cvmg2rq25rebscis3rw4sdt4la   apiserver-cvmg2rq25rebscis3rw4sdt4la_f38b014b-5e63-47a2-8350-c09f952f5f47   14m
kube-controller-manager                kubebank-control-plane_47c4675c-2248-4c28-b72a-b96686ae65f7                 14m
kube-scheduler                         kubebank-control-plane_9b592d9c-e176-402a-a45b-7e6bb3ebc4eb                 14m
15
```

La colonne `HOLDER` nomme l'exemplaire qui travaille : avec trois nœuds, tu y lirais le
nom de celui qui a gagné l'élection. La première ligne est d'une autre nature. Chaque API
server publie un Lease d'identité, et leur nombre dit combien d'API servers sont en
service.

## Idée reçue

« Deux nœuds de control plane, c'est déjà de la redondance. » Pour etcd, c'est pire qu'un
seul. Avec deux membres, la majorité vaut deux : la perte de l'un ou de l'autre arrête
les écritures. Tu as doublé le nombre de machines qui peuvent tomber sans tolérer une
seule panne. Le premier palier utile est trois.

## Relances probables

- **Comment répartir les nœuds du control plane entre des zones ?** Au moins un par zone
  de disponibilité, pour qu'une zone perdue ne retire qu'une voix à etcd. Avec trois
  zones et trois nœuds, le quorum survit à la perte d'une zone entière.
- **Que se passe-t-il quand le leader du scheduler meurt ?** Son Lease cesse d'être
  renouvelé. Un autre exemplaire le prend une fois la durée écoulée et reprend le travail
  à partir de l'état lu dans l'API, puisque le scheduler ne garde rien en mémoire qui
  compte. Le mécanisme est détaillé dans [[arch-leader-election]].
- **Et si deux membres etcd sur trois sont perdus ?** Le cluster ne peut plus écrire, et
  la récupération passe par une restauration. C'est le sujet de
  [[ops-etcd-perte-quorum]].
- **Qu'observe une application pendant la perte d'un nœud du control plane ?** Rien, tant
  que le quorum tient. Le détail de ce qui continue et de ce qui se fige est dans
  [[arch-panne-control-plane]].

## Sources

- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/ha-topology/ — Options for Highly Available Topology : les topologies empilée et externe, leurs avantages, leur nombre minimal de machines.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/high-availability/ — Creating Highly Available Clusters with kubeadm : le load balancer TCP et son contrôle de santé sur le port 6443, `--control-plane-endpoint`, `--upload-certs` et l'expiration du Secret après deux heures.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/#considerations-about-apiserver-advertise-address-and-controlplaneendpoint — Creating a cluster with kubeadm, section « Considerations about apiserver-advertise-address and ControlPlaneEndpoint » : la conversion d'un cluster créé sans adresse partagée n'est pas prise en charge.
- #link https://kubernetes.io/docs/concepts/architecture/leases/ — Leases : l'élection de leader du controller manager et du scheduler, et le Lease d'identité de chaque API server.
- #link https://etcd.io/docs/v3.7/faq/#what-is-failure-tolerance — etcd FAQ, section « What is failure tolerance? » : le tableau de la majorité et des pannes tolérées selon le nombre de membres.
- #link https://github.com/kubernetes/kubeadm/blob/main/docs/ha-considerations.md — High Availability Considerations : le load balancer doit lui-même être redondant, par exemple avec une adresse virtuelle partagée.
- #link https://kubernetes.io/docs/setup/best-practices/cluster-large/ — Considerations for large clusters : au moins une instance du control plane par zone de défaillance.
