---
id: sto-snapshots-clones
titre: "Comment fonctionnent les snapshots de volume, la restauration et les clones ?"
niveau: 4
tags: [snapshot, csi, sauvegarde, pvc]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste deux choses : le modèle d'objets, calqué sur celui des volumes, et ton
jugement sur ce qu'un snapshot garantit. La réponse qui l'inquiète est « on a des
snapshots, donc on a des sauvegardes », ou l'idée qu'une restauration ramène le volume
d'origine en arrière.

## Réponse en 30 secondes

Un snapshot est une copie d'un volume à un instant donné, prise par le pilote CSI. Le
modèle reprend celui des volumes : un VolumeSnapshot est la demande, dans un namespace ; un
VolumeSnapshotContent représente le snapshot réel, à l'échelle du cluster ; une
VolumeSnapshotClass désigne le pilote et la politique de suppression. Ce sont des CRD, pas
des objets natifs, servis par un snapshot controller à installer. On ne restaure pas en
place : on crée un nouveau PVC dont le champ `dataSource` cite le snapshot, et on obtient
un nouveau volume prérempli. Un clone suit le même principe avec un PVC existant comme
source. Un snapshot n'est pas une sauvegarde : il reste dans le système de stockage du
volume, et il ne capture que ce qui était sur disque.

## Comprendre

Dans le laboratoire, un volume `source` contient un fichier qui dit « version 1 ». On prend
un snapshot `avant-migration`, puis on écrase le fichier avec « version 2, cassee ». On
crée ensuite deux claims : `restaure`, à partir du snapshot, et `clone`, à partir du claim
`source`. Le premier contient « version 1 », le second « version 2, cassee », et le volume
d'origine n'a pas bougé. On a trois volumes indépendants, pas un volume remonté dans le
temps.

```diagram
type: blocks
caption: Le snapshot a ses propres objets, calqués sur PVC et PV. Restaurer, c'est créer un nouveau volume à partir du snapshot, sans toucher à l'original.
nodes:
  - {id: pvc, label: PVC source, at: [1, 1]}
  - {id: vol, label: volume, sub: "version 2, cassee", at: [3, 1], style: store}
  - {id: vs, label: VolumeSnapshot, sub: "avant-migration", at: [1, 2], style: accent}
  - {id: vsc, label: VolumeSnapshotContent, sub: "snapcontent-8c0566e7…", at: [2, 2]}
  - {id: snap, label: snapshot, sub: "version 1", at: [3, 2], style: store}
  - {id: pvc2, label: PVC restaure, sub: "dataSource", at: [1, 3]}
  - {id: vol2, label: nouveau volume, sub: "version 1", at: [3, 3], style: store}
groups:
  - {label: "namespace demo-sto", from: [1, 1], to: [1, 3]}
  - {label: "stockage", from: [3, 1], to: [3, 3]}
edges:
  - pvc -> vol: par son PV
  - vs -> pvc: source
  - vs <-> vsc: liés un à un
  - vsc -> snap: décrit
  - pvc2 -> vs: cite
  - pvc2 -> vol2: par son PV
  - snap --> vol2: copié
```

Le découpage en trois objets a les mêmes raisons que pour les volumes. Le VolumeSnapshot
est ce que l'utilisateur écrit : il nomme un PVC de son namespace et une classe. Le
VolumeSnapshotContent est créé par le snapshot controller et porte l'identifiant du
snapshot chez le fournisseur. La VolumeSnapshotClass joue le rôle de la StorageClass : un
pilote, des paramètres, et une `deletionPolicy`. Avec `Delete`, supprimer le
VolumeSnapshot supprime le snapshot réel ; avec `Retain`, le contenu et le snapshot réel
restent.

Deux programmes se partagent le travail. Le snapshot controller, un par cluster, observe
les VolumeSnapshots et crée les VolumeSnapshotContents. Le sidecar `csi-snapshotter`,
dans le Pod du pilote, observe ces contenus et appelle `CreateSnapshot` sur le pilote.
Rien de cela n'existe dans un cluster nu : les CRD et le snapshot controller sont à la
charge de la distribution, et le pilote doit savoir prendre des snapshots.

La restauration passe par le provisionnement ordinaire. Un PVC neuf porte un `dataSource`
qui cite le VolumeSnapshot, et le provisioner demande au pilote un volume créé à partir
de ce snapshot. Le clone est le même mécanisme sans snapshot intermédiaire : le
`dataSource` cite un PVC du même namespace, et le pilote duplique le volume. Dans les deux
cas la taille demandée doit être au moins celle de la source.

Reste ce qu'un snapshot garantit. Il fige les blocs du disque à un instant : ce que
l'application gardait en mémoire n'y est pas. Le billet qui annonce la version stable des
snapshots de groupe les dit « crash-consistent », cohérents comme après un arrêt brutal,
sans mise au repos préalable de l'application. L'application doit savoir
repartir de cet état, comme elle le ferait après une panne ; ce n'est pas l'état propre
qu'on obtient en lui demandant d'abord de tout écrire sur disque. Un outil de sauvegarde
comme Velero prévoit pour cela des commandes à lancer dans le Pod juste avant et juste
après le snapshot, par exemple un gel du système de fichiers.

## Vérifie-le toi-même

L'expérience demande le pilote de démonstration, les CRD de snapshot et la classe
`sto-csi` installés dans [[sto-csi-architecture]]. Crée une classe de snapshot, un volume
et un Pod qui y écrit « version 1 ».

```bash
kubectl apply -f - <<'EOF'
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshotClass
metadata:
  name: sto-csi-snap
driver: hostpath.csi.k8s.io
deletionPolicy: Delete
EOF
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: source
spec:
  storageClassName: sto-csi
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: app
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: data
      mountPath: /data
  volumes:
  - name: data
    persistentVolumeClaim:
      claimName: source
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app --timeout=120s
kubectl -n demo-sto exec app -- sh -c 'echo "version 1" > /data/etat.txt'
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-n demo-sto` : le namespace de l'expérience. La classe de snapshot n'en a pas, c'est un
  objet du cluster.
- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=120s` : il abandonne après deux minutes.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `-c` : option de `sh`, qui exécute la chaîne placée entre apostrophes.

Prends le snapshot, attends qu'il soit utilisable et regarde les deux objets.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: snapshot.storage.k8s.io/v1
kind: VolumeSnapshot
metadata:
  name: avant-migration
spec:
  volumeSnapshotClassName: sto-csi-snap
  source:
    persistentVolumeClaimName: source
EOF
kubectl -n demo-sto wait --for=jsonpath='{.status.readyToUse}'=true volumesnapshot/avant-migration --timeout=60s
kubectl -n demo-sto get volumesnapshot
kubectl get volumesnapshotcontent
```

- `--for=jsonpath='{.status.readyToUse}'=true` : `kubectl wait` rend la main quand ce champ
  du statut vaut `true`, c'est-à-dire quand le snapshot peut servir de source.
- `--timeout=60s` : il abandonne après une minute.

```console
volumesnapshot.snapshot.storage.k8s.io/avant-migration created
volumesnapshot.snapshot.storage.k8s.io/avant-migration condition met
NAME              READYTOUSE   SOURCEPVC   SOURCESNAPSHOTCONTENT   RESTORESIZE   SNAPSHOTCLASS   SNAPSHOTCONTENT                                    CREATIONTIME   AGE
avant-migration   true         source                              1Gi           sto-csi-snap    snapcontent-8c0566e7-9212-46dd-a6e7-ce9fe5d6a1bb   0s             0s
NAME                                               READYTOUSE   RESTORESIZE   DELETIONPOLICY   DRIVER                VOLUMESNAPSHOTCLASS   VOLUMESNAPSHOT    VOLUMESNAPSHOTNAMESPACE   AGE
snapcontent-8c0566e7-9212-46dd-a6e7-ce9fe5d6a1bb   true         1073741824    Delete           hostpath.csi.k8s.io   sto-csi-snap          avant-migration   demo-sto                  0s
```

Le VolumeSnapshot vit dans le namespace, le contenu n'en a pas et renvoie vers lui : la
même paire que PVC et PV. Abîme maintenant la donnée, puis crée un claim à partir du
snapshot, un autre à partir du claim `source`, et un Pod qui monte les deux. Prédis ce que
chacun contiendra.

```bash
kubectl -n demo-sto exec app -- sh -c 'echo "version 2, cassee" > /data/etat.txt'
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: restaure
spec:
  storageClassName: sto-csi
  dataSource:
    apiGroup: snapshot.storage.k8s.io
    kind: VolumeSnapshot
    name: avant-migration
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: clone
spec:
  storageClassName: sto-csi
  dataSource:
    kind: PersistentVolumeClaim
    name: source
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: verif
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: restaure
      mountPath: /restaure
    - name: clone
      mountPath: /clone
  volumes:
  - name: restaure
    persistentVolumeClaim:
      claimName: restaure
  - name: clone
    persistentVolumeClaim:
      claimName: clone
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/verif --timeout=120s
kubectl -n demo-sto get pvc
kubectl -n demo-sto exec verif -- sh -c 'grep . /restaure/etat.txt /clone/etat.txt'
kubectl -n demo-sto exec app -- cat /data/etat.txt
```

- `grep .` : affiche chaque ligne non vide, précédée du nom de son fichier.

```console
pod/verif condition met
NAME       STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
clone      Bound    pvc-a8592cfe-f4d7-4ad4-a92b-3b293972af74   1Gi        RWO            sto-csi        <unset>                 2s
restaure   Bound    pvc-91d719fd-65d7-4cf6-af00-7c7c270fa60e   1Gi        RWO            sto-csi        <unset>                 2s
source     Bound    pvc-5ce407db-77ca-4228-a6bb-88a3179c2c9a   1Gi        RWO            sto-csi        <unset>                 12s
/restaure/etat.txt:version 1
/clone/etat.txt:version 2, cassee
version 2, cassee
```

Trois claims, trois PV différents. Le volume restauré a l'état du snapshot, le clone a
l'état du volume au moment du clonage, et la dernière ligne montre que le volume d'origine
est resté cassé. Pour « revenir en arrière », il faut faire pointer l'application vers le
claim restauré. Supprime enfin le snapshot et regarde ce qu'il reste.

```bash
kubectl -n demo-sto delete volumesnapshot avant-migration
kubectl get volumesnapshotcontent
kubectl -n demo-sto exec verif -- cat /restaure/etat.txt
```

```console
volumesnapshot.snapshot.storage.k8s.io "avant-migration" deleted from demo-sto namespace
No resources found
version 1
```

La politique `Delete` de la classe a emporté le contenu avec le VolumeSnapshot. Le volume
restauré, lui, ne dépend plus du snapshot. Nettoie.

```bash
kubectl delete namespace demo-sto
kubectl delete volumesnapshotclass sto-csi-snap
```

## Idée reçue

« Restaurer un snapshot remet le volume dans son état d'avant. » L'API VolumeSnapshot ne
modifie jamais le volume d'origine : elle crée un nouveau PVC, lié à un nouveau PV. Pour
une application déjà déployée, restaurer veut donc dire l'arrêter, lui présenter le claim
restauré à la place de l'ancien, puis la relancer. Une procédure de restauration qui n'a
jamais été jouée ne compte pas ces étapes, ni le temps qu'elles prennent.

## Relances probables

- **Un snapshot remplace-t-il une sauvegarde ?** Non. Il est pris et conservé par le
  système de stockage du volume, et tous les stockages ne garantissent pas des snapshots
  durables. Une sauvegarde exporte les données ailleurs : c'est ce que fait Velero quand il
  déplace les données d'un snapshot CSI vers un stockage de sauvegarde, puis supprime le
  snapshot.
- **Peut-on restaurer un snapshot dans un autre namespace ?** Pas directement, le
  VolumeSnapshot cité par `dataSource` doit être dans le namespace du PVC. Un
  administrateur peut créer à la main un VolumeSnapshotContent qui désigne le snapshot réel
  et le lier à un VolumeSnapshot d'un autre namespace : c'est le mode pré-provisionné.
- **Comment photographier ensemble les deux volumes d'une même application ?** Avec un
  snapshot de groupe, VolumeGroupSnapshot, qui prend plusieurs volumes au même instant. La
  fonctionnalité est stable depuis Kubernetes 1.36, pour les pilotes qui la proposent.
- **Que devient un PVC supprimé pendant qu'on en prend un snapshot ?** Sa suppression est
  retardée jusqu'à ce que le snapshot soit utilisable ou abandonné. Les autres cas de claim
  bloqué en suppression sont dans [[sto-pvc-bloque]].

## Ce qui distingue une réponse senior

Une réponse senior sépare trois besoins que le mot « snapshot » mélange. Revenir vite sur
une erreur de manipulation : le snapshot local suffit, et il est rapide. Survivre à la
perte du stockage ou du cluster : il faut une copie hors du système, donc un outil de
sauvegarde et un test de restauration régulier. Obtenir un état applicatif propre : il
faut la coopération de l'application, par un gel ou par son propre outil d'export, parce
qu'un snapshot de disque ne vaut que l'état d'un arrêt brutal. Elle ajoute les questions
qui fâchent : la `deletionPolicy` de la classe, qui décide si la suppression d'un namespace
emporte les snapshots, le coût des snapshots conservés, et le fait que le manifeste du PVC
n'est pas dans le snapshot, donc qu'il faut aussi sauvegarder les objets du cluster.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/volume-snapshots/ — Volume Snapshots : les objets VolumeSnapshot et VolumeSnapshotContent, leur statut de CRD réservées aux pilotes CSI, le partage du travail entre snapshot controller et sidecar csi-snapshotter, le mode pré-provisionné, la protection du PVC source et la `deletionPolicy`.
- #link https://kubernetes.io/docs/concepts/storage/volume-snapshot-classes/ — Volume Snapshot Classes : les champs `driver`, `deletionPolicy` et `parameters` d'une VolumeSnapshotClass.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#volume-snapshot-and-restore-volume-from-snapshot-support — Persistent Volumes, section « Volume Snapshot and Restore Volume from Snapshot Support » : la restauration par un nouveau PVC dont `dataSource` cite un VolumeSnapshot.
- #link https://kubernetes.io/docs/concepts/storage/volume-pvc-datasource/ — CSI Volume Cloning : le clone par `dataSource` de type PersistentVolumeClaim, dans le même namespace, avec une taille au moins égale à celle de la source.
- #link https://kubernetes.io/blog/2026/05/08/kubernetes-v1-36-volume-group-snapshot-ga/ — Kubernetes v1.36: Moving Volume Group Snapshots to GA : les snapshots de groupe, stables en v1.36, sont « crash-consistent » sans mise au repos de l'application et prennent plusieurs volumes au même instant.
- #link https://velero.io/docs/v1.19/backup-hooks/ — Velero, Backup Hooks : des commandes exécutées dans le Pod avant et après la sauvegarde, avec l'exemple du gel du système de fichiers pour que les écritures en attente soient terminées avant le snapshot.
- #link https://velero.io/docs/v1.19/csi-snapshot-data-movement/ — Velero, CSI Snapshot Data Movement : les données du snapshot sont copiées vers un stockage de sauvegarde puis le snapshot est supprimé, parce que le stockage ne garantit pas toujours des snapshots durables.
