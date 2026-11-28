---
id: sto-csi-architecture
titre: "Comment fonctionne CSI ? Qui crée, attache et monte un volume ?"
niveau: 3
tags: [csi, volume, kubelet, attach]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu peux localiser une panne de stockage : volume pas créé, pas
attaché ou pas monté, ce ne sont pas les mêmes composants. Il attend les trois étapes dans
l'ordre, avec l'acteur de chacune. La réponse qui l'inquiète est « le pilote CSI monte le
volume », qui fond trois opérations et deux endroits en une seule boîte.

## Réponse en 30 secondes

CSI, pour Container Storage Interface, est l'interface standard par laquelle Kubernetes
pilote un stockage externe. Le fournisseur livre un pilote qui répond à des appels gRPC,
déployé en deux parties : un contrôleur, et un agent sur chaque nœud. Un volume passe par
trois étapes. Le provisionnement crée le volume chez le fournisseur. L'attachement le rend
visible d'un nœud précis : le control plane crée un objet VolumeAttachment et le pilote
l'exécute. Le montage a lieu sur le nœud : le kubelet demande à l'agent local de monter le
volume dans le répertoire du Pod. Les deux premières étapes passent par des conteneurs
d'accompagnement qui observent l'API, la troisième par une socket locale entre le kubelet
et le pilote.

## Comprendre

Dans le laboratoire, tu installes le pilote de démonstration du projet Kubernetes, puis tu
crées un claim et un Pod. Le journal du pilote montre alors quatre appels, dans cet ordre :
`CreateVolume`, `ControllerPublishVolume`, `NodeStageVolume`, `NodePublishVolume`. Ces
quatre noms viennent de la spécification CSI, et chacun correspond à une étape et à un
appelant différent.

```diagram
type: blocks
caption: Les sidecars traduisent les objets de l'API en appels gRPC vers le pilote. Le kubelet, lui, appelle le pilote du nœud directement, par une socket locale.
nodes:
  - {id: kcm, label: kube-controller-manager, sub: "attach/detach controller", at: [1, 1]}
  - {id: api, label: kube-apiserver, sub: "PVC, PV, VolumeAttachment", at: [2, 1], w: 2}
  - {id: side, label: sidecars, sub: "provisioner, attacher", at: [2, 2]}
  - {id: ctrl, label: pilote CSI, sub: "service Controller", at: [3, 2], style: accent}
  - {id: disk, label: stockage, sub: "le volume réel", at: [4, 2], style: store}
  - {id: kubelet, label: kubelet, at: [2, 3]}
  - {id: node, label: pilote CSI, sub: "service Node", at: [3, 3]}
groups:
  - {label: "Pod contrôleur du pilote", from: [2, 2], to: [3, 2]}
  - {label: "chaque nœud", from: [2, 3], to: [3, 3]}
edges:
  - kcm -> api: écrit
  - side -> api: watch
  - side -> ctrl: gRPC
  - ctrl -> disk: crée, attache
  - kubelet -> node: gRPC
  - node -> disk: monte
```

Le pilote lui-même ne connaît pas Kubernetes. Il expose trois services gRPC sur une socket
Unix : Identity, Controller et Node. Ce qui le relie au cluster, ce sont des conteneurs
d'accompagnement fournis par le projet Kubernetes, les **sidecars**, placés dans le même
Pod que lui. Chacun observe un type d'objet dans l'API et le traduit en appel gRPC :
`external-provisioner` suit les PersistentVolumeClaims, `external-attacher` les
VolumeAttachments, `external-resizer` les agrandissements, `external-snapshotter` les
snapshots. Ce détour a une raison : le code d'un fournisseur n'a pas à tourner dans le
control plane, donc `kube-controller-manager` ne lui parle jamais directement.

```diagram
type: sequence
caption: Trois étapes, trois appelants. L'attachement passe par l'API, le montage par une socket locale du nœud.
actors: [external-provisioner, attach/detach, external-attacher, kubelet, pilote CSI]
steps:
  - "external-provisioner -> pilote CSI: CreateVolume"
  - "note external-provisioner: crée le PV ; le Pod est placé sur un nœud"
  - "attach/detach -> external-attacher: crée un VolumeAttachment"
  - "external-attacher => pilote CSI: ControllerPublishVolume"
  - "external-attacher --> attach/detach: status.attached = true"
  - "kubelet -> pilote CSI: NodeStageVolume"
  - "kubelet -> pilote CSI: NodePublishVolume"
  - "kubelet -> kubelet: démarre le conteneur"
```

L'attachement rend un volume visible d'un nœud, par exemple en branchant un disque réseau
sur une machine virtuelle. C'est une opération du côté du fournisseur, pas du nœud. Le
contrôleur attach/detach de `kube-controller-manager` voit qu'un Pod utilisant le volume a
été placé sur un nœud, et crée un objet VolumeAttachment qui nomme le volume et ce nœud.
`external-attacher` exécute la demande à l'étape 3 et note le résultat dans le statut de
l'objet. Un pilote dont le stockage n'a rien à attacher, un partage NFS par exemple,
déclare `attachRequired: false` dans son objet CSIDriver, et cette étape est sautée.

Le montage se fait sur le nœud, en deux temps. Le kubelet attend que le VolumeAttachment
soit marqué attaché. Il appelle ensuite `NodeStageVolume`, qui prépare le volume une
seule fois pour le nœud, dans un répertoire commun à tous les Pods qui l'utiliseront. Il
appelle enfin `NodePublishVolume`, qui expose ce volume dans le répertoire d'un Pod. Le
kubelet trouve la socket du pilote grâce à un dernier sidecar, `node-driver-registrar`, qui
enregistre le pilote auprès de lui au démarrage.

Le diagnostic découle de ce découpage. Un claim qui reste `Pending` relève du
provisionnement : regarde `external-provisioner`. Un Pod bloqué sur `FailedAttachVolume`
relève de l'attachement : regarde les VolumeAttachments et `external-attacher`. Un Pod
bloqué sur `FailedMount` relève du nœud : regarde le kubelet et le Pod du pilote sur ce
nœud.

## Vérifie-le toi-même

Installe le pilote de démonstration `csi-driver-host-path` dans un namespace à part. Le
fichier `kustomization.yaml` assemble les manifestes publiés par le projet : les
définitions des objets de snapshot et leur contrôleur, les droits des sidecars, puis le
pilote. Le correctif final active l'attachement dans le pilote, pour que les trois étapes
soient visibles. Les manifestes viennent de l'étiquette v1.19.0 du dépôt, qui n'a pas de
dossier propre à Kubernetes 1.37 : son dossier `kubernetes-latest` renvoie à
`kubernetes-1.36`, qui renvoie lui-même à `kubernetes-1.35`, et le README demande seulement
Kubernetes 1.17 ou plus récent. Ces manifestes lancent l'image `hostpathplugin:v1.18.0`.

```bash
mkdir csi-demo
cat > csi-demo/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: demo-sto-csi
resources:
  - https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/v8.7.0/client/config/crd/snapshot.storage.k8s.io_volumesnapshotclasses.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/v8.7.0/client/config/crd/snapshot.storage.k8s.io_volumesnapshotcontents.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/v8.7.0/client/config/crd/snapshot.storage.k8s.io_volumesnapshots.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/v8.7.0/deploy/kubernetes/snapshot-controller/rbac-snapshot-controller.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/v8.7.0/deploy/kubernetes/snapshot-controller/setup-snapshot-controller.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-provisioner/v6.4.0/deploy/kubernetes/rbac.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-attacher/v4.13.0/deploy/kubernetes/rbac.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-resizer/v2.3.0/deploy/kubernetes/rbac.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/external-snapshotter/v8.7.0/deploy/kubernetes/csi-snapshotter/rbac-csi-snapshotter.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/csi-driver-host-path/v1.19.0/deploy/kubernetes-1.35/hostpath/csi-hostpath-driverinfo.yaml
  - https://raw.githubusercontent.com/kubernetes-csi/csi-driver-host-path/v1.19.0/deploy/kubernetes-1.35/hostpath/csi-hostpath-plugin.yaml
patches:
  - target:
      kind: StatefulSet
      name: csi-hostpathplugin
    patch: |-
      - op: add
        path: /spec/template/spec/containers/0/args/-
        value: --enable-attach
EOF
kubectl create namespace demo-sto-csi
kubectl apply -k csi-demo
kubectl -n demo-sto-csi rollout status statefulset/csi-hostpathplugin --timeout=240s
kubectl -n demo-sto-csi get pods -o wide
```

- `-k csi-demo` : applique le résultat de la kustomization du dossier `csi-demo`, dont le
  champ `namespace` place tous les objets dans `demo-sto-csi`.
- `-n demo-sto-csi` : le namespace du pilote.
- `--timeout=240s` : `rollout status` abandonne après quatre minutes si le Pod n'est pas prêt.
- `-o wide` : ajoute des colonnes, dont le nœud de chaque Pod.

```console
NAME                                   READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
csi-hostpathplugin-0                   7/7     Running   0          23s   10.244.3.81    kubebank-worker3   <none>           <none>
snapshot-controller-5877cdd6c6-jd754   1/1     Running   0          23s   10.244.2.159   kubebank-worker    <none>           <none>
snapshot-controller-5877cdd6c6-xffmw   1/1     Running   0          23s   10.244.3.80    kubebank-worker3   <none>           <none>
```

Le Pod du pilote a sept conteneurs. Liste-les, puis regarde ce que le pilote a déclaré au
cluster.

```bash
kubectl -n demo-sto-csi get pod csi-hostpathplugin-0 -o jsonpath='{range .spec.containers[*]}{.name}{"\n"}{end}'
kubectl get csidriver
kubectl get csinode
```

- `-o jsonpath='{range ...}{.name}{"\n"}{end}'` : affiche le nom de chaque conteneur du
  Pod, un par ligne.

```console
hostpath
node-driver-registrar
liveness-probe
csi-attacher
csi-provisioner
csi-resizer
csi-snapshotter
NAME                  ATTACHREQUIRED   PODINFOONMOUNT   STORAGECAPACITY   TOKENREQUESTS   REQUIRESREPUBLISH   MODES                  AGE
hostpath.csi.k8s.io   true             true             false             <unset>         false               Persistent,Ephemeral   23s
NAME                     DRIVERS   AGE
kubebank-control-plane   0         59m
kubebank-worker          0         59m
kubebank-worker2         0         59m
kubebank-worker3         1         59m
```

`hostpath` est le pilote, les autres sont les sidecars. L'objet CSIDriver annonce
`ATTACHREQUIRED` à `true`. L'objet CSINode montre que le pilote n'est enregistré que sur
`kubebank-worker3` : ce pilote de démonstration range tout dans un seul Pod, sur un seul
nœud, et ses volumes sont des répertoires de ce nœud. Un pilote de production sépare le
contrôleur, en Deployment, et l'agent de nœud, en DaemonSet. Crée une classe pour ce
pilote, puis un claim et un Pod.

```bash
kubectl apply -f - <<'EOF'
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: sto-csi
provisioner: hostpath.csi.k8s.io
reclaimPolicy: Delete
volumeBindingMode: Immediate
allowVolumeExpansion: true
EOF
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: disque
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
      claimName: disque
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app --timeout=120s
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-n demo-sto` : le namespace du claim et du Pod.
- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=120s` : il abandonne après deux minutes.

Prédis l'ordre des composants qui ont agi, puis lis les événements du namespace.

```bash
kubectl -n demo-sto get events --sort-by=.metadata.resourceVersion -o custom-columns=SOURCE:.reportingComponent,OBJET:.involvedObject.name,REASON:.reason
```

- `--sort-by=.metadata.resourceVersion` : trie dans l'ordre d'enregistrement dans l'API.
- `-o custom-columns=...` : garde trois colonnes, le composant qui a émis l'événement,
  l'objet concerné et la raison.

```console
SOURCE                                                                          OBJET    REASON
persistentvolume-controller                                                     disque   ExternalProvisioning
hostpath.csi.k8s.io_csi-hostpathplugin-0_dfaab3af-cf11-469f-84b1-add3c8c22af9   disque   Provisioning
hostpath.csi.k8s.io_csi-hostpathplugin-0_dfaab3af-cf11-469f-84b1-add3c8c22af9   disque   ProvisioningSucceeded
default-scheduler                                                               app      FailedScheduling
default-scheduler                                                               app      FailedScheduling
default-scheduler                                                               app      Scheduled
attachdetach-controller                                                         app      SuccessfulAttachVolume
kubelet                                                                         app      Pulled
kubelet                                                                         app      Created
kubelet                                                                         app      Started
```

Le provisioner du pilote crée le volume, le scheduler place le Pod une fois le claim lié,
le contrôleur attach/detach attache, le kubelet monte et démarre. L'attachement a laissé
un objet, et le pilote a tenu le journal de ses appels.

```bash
kubectl get volumeattachment
kubectl -n demo-sto-csi logs csi-hostpathplugin-0 -c hostpath | grep -o 'GRPC call: /csi.v1.[A-Za-z]*/[A-Za-z]*' | grep -E 'CreateVolume|ControllerPublishVolume|NodeStageVolume|NodePublishVolume'
```

- `-c hostpath` : lit le journal du conteneur du pilote, pas celui d'un sidecar.
- `-o` : option de `grep`, qui n'affiche que la partie de la ligne correspondant au motif.
- `-E` : active les expressions régulières étendues, ici pour l'alternative entre quatre noms.

```console
NAME                                                                   ATTACHER              PV                                         NODE               ATTACHED   AGE
csi-711e0638e337454d9f525c17305909208150b649ce97ac355d2b78a0aab5c0d4   hostpath.csi.k8s.io   pvc-05619ff2-b565-47a9-90ec-7d2987863588   kubebank-worker3   true       7s
GRPC call: /csi.v1.Controller/CreateVolume
GRPC call: /csi.v1.Controller/ControllerPublishVolume
GRPC call: /csi.v1.Controller/ControllerPublishVolume
GRPC call: /csi.v1.Node/NodeStageVolume
GRPC call: /csi.v1.Node/NodePublishVolume
```

Le VolumeAttachment relie un PV à un nœud et porte `ATTACHED` à `true`. Les appels sont
dans l'ordre du schéma : le service Controller pour créer et attacher, le service Node
pour monter. Un appel peut apparaître deux fois, ici `ControllerPublishVolume`, et chez toi
peut-être `CreateVolume` : les appels sont idempotents et un sidecar peut les répéter.
Regarde enfin, sur le nœud du pilote, les deux sockets et le montage dans le répertoire du
Pod. Lors du relevé, ce nœud était `kubebank-worker3` ; la première commande relève le tien.

```bash
NODE=$(kubectl -n demo-sto-csi get pod csi-hostpathplugin-0 -o jsonpath='{.spec.nodeName}')
docker exec $NODE ls /var/lib/kubelet/plugins_registry /var/lib/kubelet/plugins/csi-hostpath
docker exec $NODE findmnt -o TARGET | grep -E "pvc-|csi"
```

- `-o jsonpath='{.spec.nodeName}'` : n'affiche que le nom du nœud qui exécute le Pod du
  pilote, rangé dans la variable `NODE`.
- `docker exec $NODE` : exécute la commande dans ce nœud, qui est un conteneur Docker avec
  kind.
- `-o TARGET` : option de `findmnt`, qui n'affiche que le point de montage de chaque système
  de fichiers monté.

```console
/var/lib/kubelet/plugins/csi-hostpath:
csi.sock

/var/lib/kubelet/plugins_registry:
hostpath.csi.k8s.io-reg.sock
  |-/var/lib/kubelet/pods/8bce6d28-a9aa-40f4-98f5-f49912325b84/volumes/kubernetes.io~csi/pvc-05619ff2-b565-47a9-90ec-7d2987863588/mount
```

`csi.sock` est la socket par laquelle le kubelet appelle le pilote, et le fichier
`-reg.sock` celle par laquelle `node-driver-registrar` l'a enregistré. Le montage est celui
que `NodePublishVolume` a posé dans le dossier du Pod. Supprime le namespace de
l'expérience, mais garde le pilote et la classe `sto-csi` : les questions [[sto-modes-acces]],
[[sto-wait-for-first-consumer]], [[sto-agrandir-volume]], [[sto-snapshots-clones]] et
[[sto-fsgroup-selinux]] s'en servent, et [[sto-multi-attach]] réutilise le dossier
`csi-demo` sur un autre cluster.

```bash
kubectl delete namespace demo-sto
```

Quand tu n'en as plus besoin, retire la classe, le pilote et son namespace. Le pilote a
aussi posé un label de topologie sur le nœud où il tournait : la dernière commande le
retire.

```bash
kubectl delete storageclass sto-csi
kubectl delete -k csi-demo
kubectl delete namespace demo-sto-csi
kubectl label nodes --all topology.hostpath.csi/node-
```

- `--all` : vise tous les nœuds du cluster.
- `topology.hostpath.csi/node-` : le tiret final retire le label de ce nom.

## Idée reçue

« Le pilote CSI tourne dans le kubelet. » C'était le modèle d'avant CSI : les pilotes de
stockage étaient compilés dans les binaires de Kubernetes, et en ajouter un demandait de
modifier le code du projet. Avec CSI le pilote est un Pod ordinaire, livré et mis à jour
par le fournisseur. Les anciens pilotes intégrés des fournisseurs de cloud ont été retirés
du code de Kubernetes, et leurs volumes sont redirigés vers le pilote CSI correspondant.

## Relances probables

- **Que se passe-t-il si le Pod contrôleur du pilote est arrêté ?** Les volumes déjà
  montés continuent de fonctionner, puisque le montage est local au nœud. En revanche plus
  aucun volume n'est créé, attaché, détaché ni agrandi : les claims restent `Pending` et
  les nouveaux Pods attendent leur attachement.
- **Et si c'est l'agent du nœud qui est arrêté ?** Le kubelet ne peut plus monter ni
  démonter de volume de ce pilote sur ce nœud. Les Pods qui y démarrent restent en création
  avec un événement `FailedMount`.
- **À quoi sert l'objet CSINode ?** Il liste, pour chaque nœud, les pilotes enregistrés,
  l'identifiant du nœud vu par chaque pilote et ses clés de topologie. Le provisioner s'en
  sert pour créer un volume au bon endroit, voir [[sto-wait-for-first-consumer]].
- **Pourquoi deux appels pour monter, Stage puis Publish ?** Parce qu'un même volume peut
  servir à plusieurs Pods du nœud. Le volume est préparé une fois pour le nœud, puis exposé
  une fois par Pod.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/volumes/#csi — Volumes, section « csi » : CSI est l'interface standard qui expose un stockage quelconque aux conteneurs, avec les champs d'un PV de type `csi`.
- #link https://github.com/kubernetes/design-proposals-archive/blob/main/storage/container-storage-interface.md — CSI Volume Plugins in Kubernetes Design Doc : le kubelet parle au pilote par une socket Unix du nœud, le control plane lui parle à travers l'API et des sidecars, le déroulé pas à pas du provisionnement, de l'attachement et du montage, et le déploiement recommandé en deux parties.
- #link https://github.com/container-storage-interface/spec/blob/master/spec.md — Spécification CSI : les services Identity, Controller et Node, et l'ordre garanti des appels `ControllerPublishVolume`, `NodeStageVolume` puis `NodePublishVolume`, tous idempotents.
- #link https://kubernetes.io/docs/reference/kubernetes-api/storage/csi-driver-v1/ — Référence de l'API CSIDriver : le champ `attachRequired`, qui dit si le contrôleur attach/detach doit attendre l'attachement avant le montage.
- #link https://kubernetes.io/docs/reference/kubernetes-api/storage/volume-attachment-v1/ — Référence de l'API VolumeAttachment : l'objet, sans namespace, qui porte l'intention d'attacher un volume à un nœud.
- #link https://github.com/kubernetes-csi/node-driver-registrar — README de node-driver-registrar : le sidecar enregistre le pilote auprès du kubelet, avec la socket d'enregistrement et la socket du pilote.
- #link https://github.com/kubernetes-csi/csi-driver-host-path — Dépôt du pilote de démonstration : un pilote destiné aux tests, à ne pas utiliser en production, et ses manifestes de déploiement.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#types-of-persistent-volumes — Persistent Volumes, section « Types of Persistent Volumes » : les pilotes intégrés retirés, version par version, et la redirection de leurs opérations vers le pilote CSI correspondant.
