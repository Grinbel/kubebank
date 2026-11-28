---
id: sto-wait-for-first-consumer
titre: "À quoi sert volumeBindingMode: WaitForFirstConsumer ?"
niveau: 3
tags: [storageclass, topologie, scheduler]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais qu'un volume a un lieu, zone ou nœud, et que ce lieu contraint le
scheduler. Il attend le scénario de l'échec en mode `Immediate`, pas seulement la
définition. La réponse qui l'inquiète est « ça retarde la création du volume », sans dire
pourquoi ce retard évite un Pod impossible à placer.

## Réponse en 30 secondes

`volumeBindingMode` est un champ de la StorageClass qui dit quand le volume est créé et
lié. En `Immediate`, la valeur par défaut, le volume est créé dès que le claim existe, sans
rien savoir du Pod qui l'utilisera. Si le stockage est lié à une zone ou à un nœud, le
volume peut naître là où le Pod ne peut pas aller, et le Pod reste `Pending`. En
`WaitForFirstConsumer`, le claim attend. Quand un Pod qui l'utilise arrive, le scheduler
choisit un nœud en tenant compte de toutes les contraintes du Pod, puis le volume est créé
dans la topologie de ce nœud. On l'utilise pour tout stockage qui n'est pas accessible
depuis tous les nœuds : disques de zone chez un fournisseur de cloud, volumes locaux.

## Comprendre

Le laboratoire a trois workers, un par zone : `kubebank-worker` en `zone-a`,
`kubebank-worker2` en `zone-b`, `kubebank-worker3` en `zone-c`. On crée deux claims. Le
premier, `immediat`, utilise une classe en mode `Immediate` : son volume est créé dans la
seconde, sur `kubebank-worker3`, là où tourne le pilote de stockage. Le second, `tardif`,
utilise une classe en `WaitForFirstConsumer` : il reste `Pending`, sans volume. On lance
ensuite deux Pods identiques, contraints à `zone-a`, un sur chaque claim. Celui de `tardif`
démarre sur `kubebank-worker`. Celui de `immediat` ne démarrera jamais : son volume est en
`zone-c` et lui doit aller en `zone-a`.

Un PersistentVolume peut porter un champ `nodeAffinity`, qui liste les nœuds depuis
lesquels il est accessible. Pour un disque de cloud, c'est une zone ; pour un volume local,
un seul nœud. Le scheduler lit ce champ : un Pod qui utilise un PV n'est placé que sur un
nœud que l'affinité du PV accepte. Un volume déjà créé est donc une contrainte de
placement de plus pour le Pod, et elle ne se négocie pas.

En mode `Immediate`, cette contrainte est fixée trop tôt. Le provisioner crée le volume à
la création du claim, à un moment où aucun Pod n'existe. Il choisit une zone sans connaître
le `nodeSelector` du futur Pod, ses affinités, ses demandes de CPU, ni les taints des
nœuds. Si son choix contredit l'une de ces contraintes, aucun nœud ne satisfait à la fois
le Pod et le volume.

```diagram
type: sequence
caption: En WaitForFirstConsumer, le scheduler choisit le nœud d'abord. Le volume est créé ensuite, dans la topologie de ce nœud.
actors: [kubectl, kube-apiserver, kube-scheduler, provisioner]
steps:
  - "kubectl -> kube-apiserver: crée le PVC tardif"
  - "note kube-apiserver: PVC Pending, aucun volume"
  - "kubectl -> kube-apiserver: crée le Pod, contraint à zone-a"
  - "kube-apiserver -> kube-scheduler: watch : Pod sans nœud"
  - "kube-scheduler -> kube-scheduler: filtre : seul kubebank-worker convient"
  - "kube-scheduler => kube-apiserver: annote le PVC : selected-node"
  - "kube-apiserver -> provisioner: watch : PVC avec un nœud choisi"
  - "provisioner -> kube-apiserver: crée le PV, affinité kubebank-worker"
  - "kube-scheduler -> kube-apiserver: binding du Pod sur kubebank-worker"
```

`WaitForFirstConsumer` inverse l'ordre. Le contrôleur de volumes ne fait rien tant qu'aucun
Pod n'utilise le claim. Quand le Pod arrive, le scheduler évalue les nœuds avec toutes les
contraintes du Pod, et son plugin `VolumeBinding` vérifie pour chacun que le volume manquant
pourra y être créé. Il retient un nœud et l'écrit sur le claim, dans l'annotation
`volume.kubernetes.io/selected-node`. Le provisioner lit cette annotation et crée le volume
dans la topologie de ce nœud. Le Pod n'est lié au nœud qu'une fois le volume prêt.

Ce mode n'est pas un choix du scheduler à chaque redémarrage. Une fois créé, le volume a
son affinité, et le Pod y reviendra toujours. `WaitForFirstConsumer` choisit bien le
premier emplacement, il ne rend pas le volume mobile.

Deux précautions vont avec. La documentation demande de ne pas fixer le nœud par
`spec.nodeName` dans le Pod : ce champ contourne le scheduler, donc personne n'écrit
l'annotation, et le claim reste `Pending`. Il faut passer par un `nodeSelector`. Et si la
classe doit se limiter à certaines zones, son champ `allowedTopologies` les énumère.

## Vérifie-le toi-même

L'expérience utilise la classe `standard` du laboratoire, en `WaitForFirstConsumer`, et la
classe `sto-csi` du pilote de démonstration, en `Immediate`. Installe d'abord ce pilote et
cette classe en suivant [[sto-csi-architecture]], si ce n'est pas fait. Vérifie les deux
classes et les zones des nœuds, puis crée un claim dans chacune.

```bash
kubectl get storageclass -o custom-columns=CLASSE:.metadata.name,PROVISIONER:.provisioner,BINDING:.volumeBindingMode
kubectl get nodes -L topology.kubernetes.io/zone
```

- `-o custom-columns=...` : garde trois colonnes, le nom de la classe, son provisioner et
  son mode de liaison.
- `-L topology.kubernetes.io/zone` : ajoute une colonne avec la valeur de ce label, ici la
  zone de chaque nœud.

```console
CLASSE     PROVISIONER             BINDING
standard   rancher.io/local-path   WaitForFirstConsumer
sto-csi    hostpath.csi.k8s.io     Immediate
NAME                     STATUS   ROLES           AGE   VERSION   ZONE
kubebank-control-plane   Ready    control-plane   54m   v1.37.0   
kubebank-worker          Ready    <none>          54m   v1.37.0   zone-a
kubebank-worker2         Ready    <none>          54m   v1.37.0   zone-b
kubebank-worker3         Ready    <none>          54m   v1.37.0   zone-c
```

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: tardif
spec:
  storageClassName: standard
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: immediat
spec:
  storageClassName: sto-csi
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
EOF
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

Prédis l'état de chaque claim, puis, après cinq secondes, regarde les claims et l'affinité
des PV qui existent.

```bash
sleep 5
kubectl -n demo-sto get pvc
kubectl get pv -o custom-columns='PV:.metadata.name,CLAIM:.spec.claimRef.name,AFFINITE:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].key,VALEUR:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]'
```

```console
NAME       STATUS    VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
immediat   Bound     pvc-252a863d-233b-48ff-ab70-f269769edd09   1Gi        RWO            sto-csi        <unset>                 6s
tardif     Pending                                                                        standard       <unset>                 6s
PV                                         CLAIM      AFFINITE                     VALEUR
pvc-252a863d-233b-48ff-ab70-f269769edd09   immediat   topology.hostpath.csi/node   kubebank-worker3
```

Le volume de `immediat` existe déjà, et son affinité le fixe sur `kubebank-worker3`, en
`zone-c`. Personne n'a encore dit où irait le Pod. Lance maintenant deux Pods contraints à
`zone-a`, un par claim. Si chez toi le volume est né sur `kubebank-worker`, donc en
`zone-a`, remplace `zone-a` par `zone-b` dans les deux manifestes : l'expérience demande une
zone qui n'est pas celle du volume.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: pod-tardif
spec:
  nodeSelector:
    topology.kubernetes.io/zone: zone-a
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
      claimName: tardif
---
apiVersion: v1
kind: Pod
metadata:
  name: pod-immediat
spec:
  nodeSelector:
    topology.kubernetes.io/zone: zone-a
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
      claimName: immediat
EOF
```

Laisse dix secondes au scheduler et au provisioner, puis compare.

```bash
sleep 10
kubectl -n demo-sto get pods -o wide
kubectl -n demo-sto get events --field-selector involvedObject.name=pod-immediat -o custom-columns=SOURCE:.reportingComponent,REASON:.reason,MESSAGE:.message
```

- `-o wide` : ajoute des colonnes, dont le nœud de chaque Pod.
- `--field-selector involvedObject.name=pod-immediat` : ne garde que les événements de ce Pod.

```console
NAME           READY   STATUS    RESTARTS   AGE   IP             NODE              NOMINATED NODE   READINESS GATES
pod-immediat   0/1     Pending   0          10s   <none>         <none>            <none>           <none>
pod-tardif     1/1     Running   0          10s   10.244.2.126   kubebank-worker   <none>           <none>
SOURCE              REASON             MESSAGE
default-scheduler   FailedScheduling   0/4 nodes are available: 1 node(s) didn't match PersistentVolume's node affinity, 1 node(s) had untolerated taint(s), 2 node(s) didn't match Pod's node affinity/selector. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Le message du scheduler compte les quatre nœuds. Le seul nœud de `zone-a` est écarté parce
qu'il ne correspond pas à l'affinité du PV, les deux autres workers parce qu'ils ne
correspondent pas au `nodeSelector` du Pod, et le nœud du control plane à cause de son
taint. Aucune attente ne résoudra cela. Regarde enfin ce que le scheduler a écrit sur le
claim `tardif`, et où son volume a été créé.

```bash
kubectl -n demo-sto get pvc tardif -o jsonpath='{.metadata.annotations.volume\.kubernetes\.io/selected-node}{"\n"}'
kubectl get pv -o custom-columns='PV:.metadata.name,CLAIM:.spec.claimRef.name,AFFINITE:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].key,VALEUR:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]'
```

- `-o jsonpath='...'` : n'affiche que la valeur de l'annotation `selected-node` du claim.
  Les barres obliques inverses protègent les points du nom de l'annotation.

```console
kubebank-worker
PV                                         CLAIM      AFFINITE                     VALEUR
pvc-252a863d-233b-48ff-ab70-f269769edd09   immediat   topology.hostpath.csi/node   kubebank-worker3
pvc-53e4f106-369e-46e7-b835-debf7dfc179f   tardif     kubernetes.io/hostname       kubebank-worker
```

Le volume de `tardif` est né sur le nœud que le scheduler avait choisi pour le Pod.
Nettoie.

```bash
kubectl delete namespace demo-sto
```

## Idée reçue

« Un PVC en `Pending` avec `WaitForFirstConsumer`, c'est une panne. » C'est l'état normal
d'un claim de ce mode tant qu'aucun Pod ne l'utilise, et son événement le dit : « waiting
for first consumer to be created before binding ». Un outil de déploiement qui attend que
tous les claims soient `Bound` avant de créer les Pods se bloque donc pour toujours avec
ces classes. Il faut créer le Pod pour que le claim se lie.

## Relances probables

- **Pourquoi `Immediate` reste-t-il la valeur par défaut ?** Parce qu'il convient à un
  stockage accessible depuis tous les nœuds, comme un partage NFS, pour lequel le lieu du
  volume ne contraint pas le Pod. Il permet aussi de préparer un volume avant tout Pod.
- **Le Pod est supprimé puis recréé : le volume suit-il ?** Non. Le PV garde son affinité,
  et le nouveau Pod ne peut aller que là où le volume est accessible. Si ce nœud ou cette
  zone n'est plus disponible, le Pod reste `Pending`.
- **Comment le scheduler sait-il qu'un nœud a assez d'espace pour le volume ?** Par défaut
  il ne le sait pas. Un pilote CSI peut publier sa capacité par topologie dans des objets
  CSIStorageCapacity, que le scheduler consulte pour écarter les nœuds trop pleins.
- **Un StatefulSet réparti sur trois zones a-t-il besoin de ce mode ?** Oui si le stockage
  est par zone. Chaque réplica a son claim, voir [[sto-statefulset-pvc]], et chaque volume
  doit naître dans la zone où le scheduler place son Pod.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode — Storage Classes, section « Volume binding mode » : `Immediate` par défaut et ses Pods impossibles à placer, `WaitForFirstConsumer` qui retarde liaison et provisionnement jusqu'au Pod, et l'avertissement sur `nodeName`.
- #link https://kubernetes.io/docs/concepts/storage/storage-classes/#allowed-topologies — Storage Classes, section « Allowed topologies » : restreindre une classe à certaines zones.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#node-affinity — Persistent Volumes, section « Node Affinity » : un Pod qui utilise un PV n'est placé que sur les nœuds sélectionnés par l'affinité de ce PV.
- #link https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins — Scheduler Configuration, section « Scheduling plugins » : le plugin `VolumeBinding` vérifie que le nœud a, ou peut lier, les volumes demandés.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/#pre-bind — Scheduling Framework, section « PreBind » : les plugins de cette étape font le travail requis avant qu'un Pod soit lié à son nœud, par exemple provisionner un volume.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/#volume-kubernetes-io-selected-node — Well-Known Labels, Annotations and Taints : l'annotation `volume.kubernetes.io/selected-node`, posée sur un PVC dont le provisionnement est déclenché par le scheduler.
- #link https://kubernetes.io/docs/concepts/storage/storage-capacity/ — Storage Capacity : les objets CSIStorageCapacity et leur usage par le scheduler.
- #link https://kubernetes.io/docs/setup/best-practices/multiple-zones/#storage-access-for-zones — Running in multiple zones, section « Storage access for zones » : le scheduler ne place un Pod que dans la zone de son volume.
