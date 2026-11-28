---
id: arch-leader-election
titre: "Avec trois control planes, pourquoi un seul scheduler travaille-t-il, et comment est-il choisi ?"
niveau: 4
tags: [leader-election, lease, haute-disponibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu comprends la haute disponibilité du control plane au-delà de
« on met trois nœuds ». Il attend le mécanisme, un objet Lease renouvelé dans l'API, ses
délais, et surtout ses limites. La réponse qui l'inquiète est « les trois schedulers se
répartissent le travail ».

## Réponse en 30 secondes

Le scheduler et le controller manager tournent en plusieurs exemplaires, mais un seul
travaille : les autres attendent. Deux exemplaires actifs prendraient les mêmes décisions
en double. Ils se départagent par un objet Lease, un bail, dans le namespace `kube-system`.
Le leader y inscrit son identité et rafraîchit le champ `renewTime` toutes les deux
secondes. Les autres surveillent ce champ. S'il ne bouge plus pendant la durée du bail,
quinze secondes par défaut, un candidat écrit son nom à la place. L'écriture est protégée
par la concurrence optimiste de l'API, donc un seul candidat gagne. La bascule prend une
vingtaine de secondes. Le mécanisme ne garantit pas qu'un ancien leader s'arrête à temps,
c'est pourquoi chaque action reste protégée par l'API elle-même.

## Comprendre

Sur un cluster à trois nœuds de control plane, les machines qui pilotent le cluster, trois
Pods `kube-scheduler` tournent, un par nœud. Le scheduler choisit la machine de chaque Pod,
ce groupe de conteneurs qui est l'unité de travail de Kubernetes. Un seul des trois place
des Pods. Dans l'expérience ci-dessous, la Lease `kube-scheduler`
porte l'identité du scheduler du premier nœud. Tu figes ce nœud. Dix-huit secondes après
son dernier renouvellement, la Lease porte l'identité du scheduler du troisième nœud, et
son compteur `leaseTransitions` est passé de 0 à 1.

```diagram
type: sequence
caption: Le leader prouve qu'il vit en rafraîchissant la Lease. Quand elle n'est plus rafraîchie pendant quinze secondes, un candidat la prend par une écriture que l'API n'accorde qu'à un seul.
actors: [scheduler-1, kube-apiserver, scheduler-3]
steps:
  - "scheduler-1 -> kube-apiserver: met à jour renewTime, toutes les 2 s"
  - "scheduler-3 -> kube-apiserver: lit la Lease : tenue, attend"
  - "== scheduler-1 est figé =="
  - "note scheduler-3: renewTime immobile pendant 15 s"
  - "scheduler-3 => kube-apiserver: écrit holderIdentity = scheduler-3"
  - "kube-apiserver --> scheduler-3: 200 : tu es leader"
  - "== scheduler-1 reprend =="
  - "scheduler-1 -> kube-apiserver: tente de renouveler"
  - "note scheduler-1: Leaderelection lost : arrêt"
```

Un seul exemplaire travaille parce que le scheduler et les contrôleurs prennent leurs
décisions à partir de l'état complet du cluster. Deux schedulers actifs placeraient le
même Pod chacun de leur côté, deux contrôleurs de ReplicaSets créeraient chacun le Pod
manquant. Les exemplaires en attente sont déjà démarrés, ce qui rend la reprise rapide.
L'API server, lui, n'a pas besoin de leader : il est conçu pour être multiplié, ses
exemplaires répondent tous en même temps, et c'est etcd qui arbitre leurs écritures.

Le verrou est un objet ordinaire de l'API, une **Lease** du groupe `coordination.k8s.io`.
Son champ `holderIdentity` nomme le leader, `renewTime` date son dernier signe de vie,
`leaseDurationSeconds` fixe la durée du bail et `leaseTransitions` compte les changements
de leader. La Lease n'est rien d'autre qu'une ligne dans etcd : toute la solidité de
l'élection vient de la cohérence de l'API.

Trois délais règlent le mécanisme, avec ces valeurs par défaut pour `kube-scheduler`.

| Option | Défaut | Rôle |
|---|---|---|
| `--leader-elect-retry-period` | 2 s | intervalle entre deux tentatives de renouvellement ou d'acquisition |
| `--leader-elect-renew-deadline` | 10 s | durée pendant laquelle le leader insiste pour renouveler avant de renoncer |
| `--leader-elect-lease-duration` | 15 s | durée qu'un candidat attend, après le dernier renouvellement observé, avant de prendre la Lease |

L'écart entre dix et quinze secondes est une marge de sécurité. Un leader qui n'arrive plus
à joindre l'API renonce au bout de dix secondes, donc cinq secondes avant qu'un autre
puisse prendre sa place. Quand le bail expire, plusieurs candidats peuvent tenter de
l'écrire en même temps. L'API ne retient qu'une écriture, parce que chacune porte la
version de l'objet qu'elle a lue et qu'une seule correspond encore à la version présente.
Les perdants reçoivent un conflit et retournent attendre.

La marge suppose que le leader mesure le temps correctement, et l'expérience montre le cas
où il ne le peut pas. Un processus figé ne sait pas qu'il l'a été. À son réveil,
l'ancien leader a encore passé une dizaine de secondes à tenter de renouveler son bail
avant d'écrire `Leaderelection lost` et de s'arrêter, alors qu'un autre scheduler était
leader depuis longtemps. La bibliothèque d'élection du projet le dit sans détour : elle ne
garantit pas qu'un seul client agisse en leader. La protection finale est ailleurs.
Attribuer un nœud à un Pod qui en a déjà un est refusé par l'API, et un contrôleur qui
constate que le Pod manquant existe déjà n'en crée pas un second.

## Vérifie-le toi-même

Le laboratoire n'a qu'un nœud de control plane, donc un seul candidat. Crée un cluster
jetable à trois control planes, avec son propre fichier kubeconfig pour ne pas toucher au
contexte de ton laboratoire.

```bash
kind create cluster --name kb-arch --image kindest/node:v1.37.0 --kubeconfig kb-arch.kubeconfig --config - <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
- role: control-plane
- role: control-plane
EOF
```

- `--name kb-arch` : le nom du cluster ; ses nœuds s'appellent `kb-arch-control-plane`,
  `kb-arch-control-plane2` et `kb-arch-control-plane3`. kind ajoute un quatrième conteneur,
  `kb-arch-external-load-balancer`, qui répartit les requêtes entre les trois API servers.
- `--image kindest/node:v1.37.0` : la même version de Kubernetes que le laboratoire.
- `--kubeconfig kb-arch.kubeconfig` : écrit les accès dans ce fichier plutôt que dans ton
  kubeconfig habituel.
- `--config -` : lit la description du cluster sur l'entrée standard.

Liste les schedulers, puis lis deux fois la Lease à cinq secondes d'intervalle.

```bash
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get pods -l component=kube-scheduler
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get lease kube-scheduler \
  -o custom-columns=HOLDER:.spec.holderIdentity,TRANSITIONS:.spec.leaseTransitions,RENEW:.spec.renewTime
sleep 5
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get lease kube-scheduler \
  -o custom-columns=HOLDER:.spec.holderIdentity,TRANSITIONS:.spec.leaseTransitions,RENEW:.spec.renewTime
```

- `--kubeconfig kb-arch.kubeconfig` : vise le cluster jetable.
- `-n kube-system` : le namespace des composants du cluster et de leurs Leases.
- `-l component=kube-scheduler` : ne liste que les Pods du scheduler.
- `-o custom-columns=...` : affiche le détenteur de la Lease, le nombre de changements de
  leader et la date du dernier renouvellement.

```console
NAME                                    READY   STATUS    RESTARTS   AGE
kube-scheduler-kb-arch-control-plane    1/1     Running   0          2m32s
kube-scheduler-kb-arch-control-plane2   1/1     Running   0          2m7s
kube-scheduler-kb-arch-control-plane3   1/1     Running   0          110s
HOLDER                                                       TRANSITIONS   RENEW
kb-arch-control-plane_478bb851-1677-47d3-a125-06e70739bb61   0             2026-11-27T21:26:02.153725Z
HOLDER                                                       TRANSITIONS   RENEW
kb-arch-control-plane_478bb851-1677-47d3-a125-06e70739bb61   0             2026-11-27T21:26:08.167356Z
```

Trois Pods tournent et tous sont `Running`, mais un seul nom figure dans la Lease. Entre les
deux lectures, `renewTime` a suivi l'horloge, six secondes de plus : le leader rafraîchit
la Lease en continu, toutes les deux secondes d'après `--leader-elect-retry-period`. Relève le contenu de la
Lease, retiens le nom du nœud leader, puis fige ce nœud. Avant de relire la Lease trente secondes plus tard, prédis les champs qui auront changé.

```bash
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get lease kube-scheduler -o yaml | tail -n 6
LEADER=$(kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get lease kube-scheduler -o jsonpath="{.spec.holderIdentity}" | cut -d_ -f1)
docker pause "$LEADER"
sleep 30
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get lease kube-scheduler -o yaml | tail -n 6
```

- `-o yaml` : l'objet complet ; `tail -n 6` n'en garde que les six dernières lignes, le
  bloc `spec`.
- `-o jsonpath="{.spec.holderIdentity}"` : n'affiche que l'identité du détenteur.
- `-d_` et `-f1` : `cut` découpe cette identité au caractère `_` et garde le premier
  morceau, qui est le nom du nœud.
- `docker pause` : suspend tous les processus du nœud, donc son scheduler.

```console
spec:
  acquireTime: "2026-11-27T21:23:33.702508Z"
  holderIdentity: kb-arch-control-plane_478bb851-1677-47d3-a125-06e70739bb61
  leaseDurationSeconds: 15
  leaseTransitions: 0
  renewTime: "2026-11-27T21:26:20.189453Z"
kb-arch-control-plane
spec:
  acquireTime: "2026-11-27T21:26:38.382616Z"
  holderIdentity: kb-arch-control-plane3_33a03330-864b-4293-9af0-ab3cb1eae64e
  leaseDurationSeconds: 15
  leaseTransitions: 1
  renewTime: "2026-11-27T21:26:50.428435Z"
```

Le dernier renouvellement de l'ancien leader date de 21:26:20, et le nouveau a acquis la
Lease à 21:26:38 : dix-huit secondes sans scheduler actif, soit les quinze secondes du
bail plus le délai de la tentative suivante. Rends maintenant la main au nœud figé et
regarde ce que devient son scheduler.

```bash
docker unpause "$LEADER"
sleep 30
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system get pods -l component=kube-scheduler
kubectl --kubeconfig kb-arch.kubeconfig -n kube-system logs --previous "kube-scheduler-$LEADER" | tail -n 8
```

- `docker unpause` : reprend l'exécution des processus du nœud.
- `--previous` : affiche les journaux de l'exécution précédente du conteneur, celle qui
  s'est terminée.
- `-n 8` : `tail` garde les huit dernières lignes ; trois sont reproduites ici.

```console
kb-arch-control-plane
NAME                                    READY   STATUS    RESTARTS      AGE
kube-scheduler-kb-arch-control-plane    1/1     Running   1 (20s ago)   3m50s
kube-scheduler-kb-arch-control-plane2   1/1     Running   0             3m25s
kube-scheduler-kb-arch-control-plane3   1/1     Running   0             3m8s
E1127 21:27:01.156281       1 leaderelection.go:473] "Error retrieving lease lock" err="context deadline exceeded" lock="kube-system/kube-scheduler"
I1127 21:27:01.156303       1 leaderelection.go:304] "Failed to renew lease" lock="kube-system/kube-scheduler" err="context deadline exceeded"
E1127 21:27:01.158286       1 server.go:337] "Leaderelection lost"
```

L'ancien leader a redémarré une fois. Son journal donne la raison : il n'a pas réussi à
renouveler la Lease, il a écrit `Leaderelection lost` et son processus s'est arrêté. Le
kubelet l'a relancé, et il est redevenu un simple candidat. Note l'heure, 21:27:01 : le
troisième scheduler renouvelait déjà la Lease à 21:26:50. Supprime le cluster jetable.

```bash
kind delete cluster --name kb-arch
rm kb-arch.kubeconfig
```

## Idée reçue

« La leader election garantit qu'il n'y a jamais deux leaders. » Elle garantit qu'une
seule identité figure dans la Lease à un instant donné, ce qui n'est pas la même chose.
Entre le moment où un candidat prend la Lease et celui où l'ancien leader s'aperçoit qu'il
l'a perdue, deux processus se croient leader. Dans l'expérience, cet intervalle dure plus
de dix secondes après le réveil du nœud. Le commentaire d'en-tête de la bibliothèque
`leaderelection` de client-go le précise : cette implémentation ne garantit pas qu'un
seul client agisse en leader.

## Relances probables

- **Pourquoi l'API server n'a-t-il pas besoin de leader ?** Il est conçu pour passer à
  l'échelle en ajoutant des exemplaires, qui servent tous derrière un répartiteur de charge.
  L'état est dans etcd, pas dans l'API server. Leurs écritures concurrentes sont
  arbitrées par etcd, qui a sa propre élection interne : voir [[arch-etcd-quorum]].
- **Comment un seul candidat gagne-t-il quand plusieurs écrivent en même temps ?** Par la
  concurrence optimiste. Chaque écriture porte la `resourceVersion` lue, et l'API refuse
  par un conflit celles qui portent une version dépassée. Voir
  [[arch-concurrence-optimiste]].
- **À quoi d'autre servent les Leases ?** Chaque kubelet rafraîchit une Lease à son nom
  dans le namespace `kube-node-lease` pour signaler que son nœud est vivant, et chaque API
  server en publie une dans `kube-system` pour annoncer son identité. Tu peux aussi en
  créer une pour élire un leader parmi les réplicas de ton propre contrôleur.
- **Peut-on raccourcir les délais pour basculer plus vite ?** Oui, par les trois options
  du tableau, mais un bail court supporte moins bien une API lente : un leader en bonne
  santé qui renouvelle en retard perd son bail pour rien.

## Ce qui distingue une réponse senior

Une réponse senior donne le coût de la bascule et ne la présente pas comme instantanée :
pendant une vingtaine de secondes aucun Pod n'est placé et aucun contrôleur ne répare,
ce qui s'ajoute au temps de détection de la panne elle-même. Elle sait que l'élection
repose sur l'API, donc qu'une perte de quorum d'etcd fait perdre leur bail à tous les
leaders en même temps. Elle distingue l'exclusion par bail de l'exclusion stricte, cite
le cas du processus figé, et en tire la règle de conception : un contrôleur doit rester
correct si deux exemplaires agissent pendant quelques secondes. Elle suit enfin
`leaseTransitions` comme un signal, parce qu'un compteur qui monte sans panne visible
révèle une API lente ou des délais trop serrés. Elle peut mentionner que la sélection
coordonnée du leader, qui choisit le candidat selon sa version pendant une montée de
version, est encore en bêta et désactivée par défaut.

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/leases/ — Leases : les trois usages des Leases, battement de cœur des nœuds, élection du leader de kube-controller-manager et kube-scheduler, identité des API servers, et l'usage par un contrôleur maison.
- #link https://kubernetes.io/docs/concepts/cluster-administration/coordinated-leader-election/#leader-selection-for-kubernetes-components — Coordinated Leader Election, section « Leader selection for Kubernetes components » : les champs de la Lease, l'acquisition par concurrence optimiste sur `resourceVersion`, le renouvellement périodique, et le statut bêta de la sélection coordonnée.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-scheduler/ — kube-scheduler : les options `--leader-elect`, `--leader-elect-lease-duration` (15 s), `--leader-elect-renew-deadline` (10 s) et `--leader-elect-retry-period` (2 s), avec leur définition.
- #link https://github.com/kubernetes/client-go/blob/master/tools/leaderelection/leaderelection.go — client-go, paquet leaderelection, commentaire d'en-tête : « This implementation does not guarantee that only one client is acting as a leader (a.k.a. fencing) », et le lien entre durée du bail, délai de renouvellement et dérive d'horloge.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-api-machinery/controllers.md — Writing Controllers : même avec une élection de leader, il reste possible que plusieurs exemplaires d'un contrôleur soient actifs.
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/ha-topology/ — Options for Highly Available Topology : chaque nœud de control plane fait tourner un kube-apiserver, un kube-scheduler et un kube-controller-manager.
- #link https://kubernetes.io/docs/concepts/architecture/#kube-apiserver — Cluster Architecture, section « kube-apiserver » : l'API server est conçu pour passer à l'échelle horizontalement, plusieurs exemplaires se partageant le trafic.
