---
id: sto-modes-acces
titre: "Que signifient les modes d'accès RWO, ROX, RWX et RWOP ?"
niveau: 2
tags: [pvc, access-modes, rwo, rwx]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury attend une précision : `ReadWriteOnce` compte les nœuds, pas les Pods. Il vérifie
aussi que tu sais ce qu'un mode d'accès ne fait pas, à savoir protéger un volume en
écriture. La réponse qui l'inquiète est « RWO, c'est un seul Pod à la fois ».

## Réponse en 30 secondes

Un mode d'accès dit combien de nœuds peuvent monter un volume, et dans quel sens.
`ReadWriteOnce`, RWO, autorise le montage en lecture et écriture par un seul nœud :
plusieurs Pods de ce nœud peuvent donc écrire dans le volume en même temps. `ReadOnlyMany`,
ROX, autorise plusieurs nœuds en lecture seule. `ReadWriteMany`, RWX, autorise plusieurs
nœuds en lecture et écriture, ce qui suppose un stockage partagé, comme NFS.
`ReadWriteOncePod`, RWOP, est le seul qui compte les Pods : un seul Pod dans tout le
cluster peut utiliser le claim, et la documentation ne le garantit que pour les volumes
CSI, servis par un pilote au standard Container Storage Interface. Les modes servent
à lier un claim à un volume et à décider où le monter. Ils ne posent aucune protection en
écriture sur les données.

## Comprendre

Dans le laboratoire, deux Pods `a` et `b` citent le même claim `partage`, en mode RWO. Les
deux démarrent, sur le même nœud `kubebank-worker2`, et chacun ajoute une ligne au même
fichier. Rien ne les en empêche : RWO a limité le volume à un nœud, et les deux Pods sont
sur ce nœud. Un troisième Pod `intrus`, lui, reste `Pending` devant un autre claim : celui-là
est en mode RWOP, et un Pod l'utilise déjà.

| Mode | Abréviation | Qui peut monter le volume |
|---|---|---|
| `ReadWriteOnce` | RWO | un seul nœud, en lecture et écriture ; tous les Pods de ce nœud |
| `ReadOnlyMany` | ROX | plusieurs nœuds, en lecture seule |
| `ReadWriteMany` | RWX | plusieurs nœuds, en lecture et écriture |
| `ReadWriteOncePod` | RWOP | un seul Pod dans tout le cluster, en lecture et écriture |

Le mot « Once » de RWO vient du stockage en mode bloc. Un disque réseau porte en général
un système de fichiers local, ext4 ou XFS, écrit pour un seul noyau. Pour que plusieurs
machines utilisent le même disque sans se contredire, il faut un système de fichiers de
cluster, qui coordonne leurs écritures par des verrous. Un disque ordinaire est donc
attaché à un nœud à la fois. Une fois attaché, le noyau de ce nœud arbitre les accès, et
autant de Pods qu'on veut peuvent partager le montage.

```diagram
type: blocks
caption: En RWO, la limite est le nœud. Deux Pods du même nœud partagent le volume, un Pod d'un autre nœud ne peut pas l'obtenir.
nodes:
  - {id: a, label: Pod a, at: [1, 1]}
  - {id: b, label: Pod b, at: [2, 1]}
  - {id: vol, label: volume RWO, sub: "attaché à un seul nœud", at: [1, 2], w: 2, style: accent}
  - {id: c, label: troisième Pod, sub: "ne démarre pas", at: [3, 2], style: muted}
groups:
  - {label: "nœud kubebank-worker2", from: [1, 1], to: [2, 1]}
  - {label: "autre nœud", from: [3, 2], to: [3, 2]}
edges:
  - a -> vol: écrit
  - b -> vol: écrit
  - c --> vol: refusé
```

RWX demande donc autre chose qu'un disque : un système de fichiers partagé, conçu pour
plusieurs clients, comme NFS ou CephFS. C'est pourquoi le mode disponible dépend du
stockage. La documentation tient un tableau par type de volume, et pour CSI la réponse est
« selon le pilote ». Un claim qui demande un mode que le provisioner ne sait pas fournir
reste `Pending` : dans le laboratoire, la classe `standard` refuse RWX avec un message
explicite.

RWOP a été ajouté pour le cas où RWO ne suffit pas : une application qui exige un seul
écrivain, même sur le même nœud. Il est stable depuis Kubernetes 1.29. Il est appliqué dès
l'ordonnancement : le scheduler refuse de placer un second Pod sur un claim RWOP déjà
utilisé, et le Pod attend. Sur le laboratoire, un claim RWOP de la classe `standard`, qui
n'est pas CSI, est lui aussi accepté, et le scheduler refuse de la même façon un second
Pod : c'est une observation, que la documentation ne garantit pas. RWOP ne peut pas être
combiné avec un autre mode dans le même volume.

Reste ce que les modes ne font pas. La documentation le dit sans détour : les modes
d'accès servent à faire correspondre les claims et les volumes, et parfois à contraindre
l'endroit où le volume est monté, mais ils ne protègent pas le volume en écriture une fois
monté. Un volume ROX n'est pas garanti en lecture seule par ce seul mode. Pour monter un
volume en lecture seule dans un Pod, on écrit `readOnly: true` dans le Pod, sur le volume
ou sur son point de montage. Seul RWOP fait exception, puisqu'il limite réellement le
volume à un Pod.

## Vérifie-le toi-même

La deuxième expérience, sur RWOP, utilise la classe `sto-csi` et le pilote CSI de
démonstration installés dans [[sto-csi-architecture]] : installe-les d'abord si ce n'est
pas fait. Les deux autres n'utilisent que la classe `standard` du laboratoire.

Crée un claim RWO et deux Pods qui l'utilisent. Prédis s'ils démarrent tous les deux, et
sur quels nœuds.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: partage
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: a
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
      claimName: partage
---
apiVersion: v1
kind: Pod
metadata:
  name: b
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
      claimName: partage
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/a pod/b --timeout=90s
kubectl -n demo-sto get pods -o wide
kubectl -n demo-sto exec a -- sh -c 'echo "ligne de a" >> /data/journal.txt'
kubectl -n demo-sto exec b -- sh -c 'echo "ligne de b" >> /data/journal.txt; cat /data/journal.txt'
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : `kubectl wait` rend la main quand les deux Pods sont prêts.
- `--timeout=90s` : il abandonne après quatre-vingt-dix secondes.
- `-o wide` : ajoute des colonnes, dont le nœud de chaque Pod.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `-c` : option de `sh`, qui exécute la chaîne placée entre apostrophes.

```console
NAME   READY   STATUS    RESTARTS   AGE   IP            NODE               NOMINATED NODE   READINESS GATES
a      1/1     Running   0          4s    10.244.1.74   kubebank-worker2   <none>           <none>
b      1/1     Running   0          4s    10.244.1.73   kubebank-worker2   <none>           <none>
ligne de a
ligne de b
```

Deux Pods écrivent dans le même volume RWO. Le scheduler a placé le second sur le nœud du
premier, le seul où le volume existe. La suite utilise le pilote CSI installé dans
[[sto-csi-architecture]], parce que la documentation ne garantit RWOP que pour ces
volumes. Crée un claim RWOP et un premier Pod, puis un second sur le même claim.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: exclusif
spec:
  storageClassName: sto-csi
  accessModes: ["ReadWriteOncePod"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: seul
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
      claimName: exclusif
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/seul --timeout=90s
```

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: intrus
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
      claimName: exclusif
EOF
```

Laisse cinq secondes au scheduler, puis regarde les deux Pods et les événements du
second.

```bash
sleep 5
kubectl -n demo-sto get pods seul intrus -o wide
kubectl -n demo-sto get events --field-selector involvedObject.name=intrus -o custom-columns=SOURCE:.reportingComponent,REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=intrus` : ne garde que les événements du Pod `intrus`.
- `-o custom-columns=...` : garde trois colonnes, le composant qui a émis l'événement, la
  raison et le message.

```console
NAME     READY   STATUS    RESTARTS   AGE   IP            NODE               NOMINATED NODE   READINESS GATES
seul     1/1     Running   0          6s    10.244.3.32   kubebank-worker3   <none>           <none>
intrus   0/1     Pending   0          5s    <none>        <none>             <none>           <none>
SOURCE              REASON             MESSAGE
default-scheduler   FailedScheduling   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) unavailable due to PersistentVolumeClaim with ReadWriteOncePod access mode already in-use by another pod. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
```

Le refus vient du scheduler, et il vaut pour les trois workers, y compris celui où tourne
`seul` : RWOP compte les Pods, pas les nœuds. Supprime le premier Pod, le second démarre.

```bash
kubectl -n demo-sto delete pod seul --grace-period=1
kubectl -n demo-sto wait --for=condition=Ready pod/intrus --timeout=120s
```

- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.

```console
pod "seul" deleted from demo-sto namespace
pod/intrus condition met
```

Demande enfin RWX à la classe `standard`, dont le stockage est un répertoire d'un nœud.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: plusieurs-noeuds
spec:
  accessModes: ["ReadWriteMany"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: c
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
      claimName: plusieurs-noeuds
EOF
```

Attends dix secondes, puis regarde le claim et ses échecs de provisionnement.

```bash
sleep 10
kubectl -n demo-sto get pvc plusieurs-noeuds
kubectl -n demo-sto get events --field-selector involvedObject.name=plusieurs-noeuds,reason=ProvisioningFailed -o custom-columns=REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=plusieurs-noeuds,reason=ProvisioningFailed` : ne
  garde que les échecs de provisionnement de ce claim.

```console
NAME               STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
plusieurs-noeuds   Pending                                      standard       <unset>                 8s
REASON               MESSAGE
ProvisioningFailed   failed to provision volume with StorageClass "standard": NodePath only supports ReadWriteOnce and ReadWriteOncePod (1.22+) access modes
```

Le provisioner refuse : un répertoire local ne peut pas être monté par plusieurs nœuds. Le
mode demandé doit être un mode que le stockage sait offrir. Nettoie.

```bash
kubectl delete namespace demo-sto
```

## Idée reçue

« `ReadWriteOnce` garantit un seul écrivain. » Il garantit un seul nœud. La documentation
précise que RWO laisse plusieurs Pods lire et écrire dans le volume quand ils tournent sur
le même nœud, et renvoie vers RWOP pour l'accès par un seul Pod. Un Deployment de deux
réplicas sur un claim RWO peut donc très bien fonctionner tant que les deux Pods tombent
sur le même nœud, puis se bloquer le jour où le scheduler en place un ailleurs.

## Relances probables

- **Que se passe-t-il si deux Pods de nœuds différents demandent le même volume RWO ?** Le
  second ne peut pas obtenir le volume. Avec un disque réseau, l'attachement au second
  nœud est refusé et le Pod reste en création avec l'événement « Waiting for detach for
  volume », détaillé dans [[sto-multi-attach]].
- **Un Deployment de trois réplicas peut-il partager un seul PVC ?** Oui si le volume est
  RWX, ou si tous les Pods sont sur le même nœud avec RWO. Si chaque réplica doit avoir son
  propre volume, c'est le rôle d'un StatefulSet, voir [[sto-statefulset-pvc]].
- **Peut-on passer un volume existant de RWO à RWOP ?** Oui, c'est la seule migration
  prévue. Elle passe par la suppression du claim avec la politique `Retain`, la
  modification des modes du PV, puis la recréation du claim lié à ce PV.
- **Les modes d'accès s'appliquent-ils entre namespaces ?** Non. Un PV n'est lié qu'à un
  claim, et un claim appartient à un namespace : partager un volume RWX se fait entre Pods
  du même namespace.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes — Persistent Volumes, section « Access Modes » : la définition des quatre modes, RWO qui autorise plusieurs Pods du même nœud, RWOP stable depuis v1.29 et réservé aux volumes CSI, le tableau par type de volume, et la note selon laquelle les modes ne protègent pas en écriture.
- #link https://kubernetes.io/docs/tasks/administer-cluster/change-pv-access-mode-readwriteoncepod/ — Change the Access Mode of a PersistentVolume to ReadWriteOncePod : pourquoi RWOP existe, la migration depuis RWO, et l'interdiction de combiner RWOP avec un autre mode.
- #link https://www.kernel.org/doc/html/latest/filesystems/gfs2/index.html — Documentation du noyau Linux, « Global File System 2 » : partager un même disque entre plusieurs machines demande un système de fichiers de cluster, qui coordonne leurs entrées-sorties par un module de verrous pour garder le système de fichiers cohérent.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#a-note-on-namespaces — Persistent Volumes, section « A Note on Namespaces » : les modes « Many » ne se partagent qu'à l'intérieur d'un namespace.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#claims-as-volumes — Persistent Volumes, section « Claims As Volumes » : le Pod choisit comment il utilise le claim dans sa section `volumes`.
