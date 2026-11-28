---
id: sto-multi-attach
titre: "Un nœud tombe en panne et le Pod de remplacement reste bloqué sur son volume, l'erreur « Multi-Attach » : pourquoi, et que fais-tu ?"
niveau: 4
tags: [volume, noeud, attach, incident]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est un incident de production classique, et le jury veut voir si tu comprends pourquoi
Kubernetes ne se répare pas tout seul ici. Il attend la raison du blocage, les deux sorties
possibles et la vérification à faire avant la sortie manuelle. La réponse qui l'inquiète
est la suppression forcée du Pod donnée sans condition, parce qu'elle peut corrompre un
disque.

## Réponse en 30 secondes

Un volume `ReadWriteOnce` ne s'attache qu'à un nœud à la fois. Quand un nœud cesse de
répondre, le control plane marque ses Pods à supprimer et en crée ailleurs, sans savoir si
l'ancien Pod tourne encore : seul le kubelet perdu pourrait le confirmer. Le volume reste
donc attaché à l'ancien nœud, et le nouveau Pod attend en `ContainerCreating` avec un
événement `FailedAttachVolume`, que tout le monde appelle l'erreur Multi-Attach. Si la
suppression de l'ancien Pod n'a pas abouti au bout de six minutes et que le nœud est en
mauvais état, Kubernetes force le détachement. Pour aller plus vite, je vérifie que la machine est éteinte, puis je pose le taint
`node.kubernetes.io/out-of-service` : les Pods sont supprimés de force et le volume est
détaché aussitôt.

## Comprendre

Dans un cluster jetable de deux workers, un Deployment `base` d'un réplica utilise un
volume `ReadWriteOnce`. Son Pod tourne sur `kb-sto-worker2`. On arrête ce nœud. Moins d'une
minute plus tard, l'ancien Pod est `Terminating`, un nouveau Pod est placé sur
`kb-sto-worker`, et il reste en `ContainerCreating`. Son événement dit : « Waiting for
detach for volume … Volume is already used by pod(s) base-7dd748bc9-vh7sf ». L'objet
VolumeAttachment relie toujours le volume au nœud éteint.

```diagram
type: sequence
caption: Le control plane remplace le Pod, mais il ne détache pas le volume tant que personne ne confirme que l'ancien Pod est arrêté.
actors: [worker2, worker, control plane, attach/detach]
steps:
  - "note worker2: le nœud s'arrête, plus de signe de vie"
  - "control plane -> control plane: après 50 s : nœud NotReady"
  - "control plane -> control plane: ancien Pod marqué à supprimer"
  - "note worker2: le kubelet ne confirme pas l'arrêt"
  - "control plane -> worker: nouveau Pod placé"
  - "attach/detach => attach/detach: volume attaché à worker2 : attend"
  - "== taint out-of-service posé par l'administrateur =="
  - "control plane -> control plane: ancien Pod supprimé de force"
  - "attach/detach -> worker: détache de worker2, attache à worker"
  - "worker -> worker: monte, démarre le Pod"
```

La première moitié est une suite de délais. Le contrôleur de nœuds déclare un nœud
`NotReady` quand il ne reçoit plus de nouvelles depuis 50 secondes, la valeur par défaut de
`--node-monitor-grace-period`. Il pose alors le taint `node.kubernetes.io/unreachable`.
Chaque Pod reçoit par défaut une tolérance de 300 secondes à ce taint : il reste donc lié
au nœud perdu pendant cinq minutes avant d'être marqué pour suppression. L'expérience
réduit cette tolérance à dix secondes pour ne pas attendre.

Le blocage vient de ce que « marqué pour suppression » n'est pas « supprimé ». Un Pod ne
disparaît de l'API que lorsque le kubelet de son nœud confirme que ses conteneurs sont
arrêtés. Le kubelet d'un nœud éteint ne confirme rien, donc le Pod reste `Terminating`
indéfiniment. Du point de vue du control plane, un nœud éteint et un nœud coupé du réseau
se ressemblent : dans le second cas l'ancien Pod tourne encore et
écrit sur le disque.

Le contrôleur attach/detach raisonne à partir de là. Pour lui, le volume est utilisé sur
`kb-sto-worker2` tant que ce Pod existe. Attacher un disque `ReadWriteOnce` à un second
nœud pendant qu'un premier y écrit, c'est risquer de le corrompre. Il refuse donc
d'attacher, et il attend un détachement que personne ne peut déclencher proprement.
Kubernetes choisit ici l'intégrité des données contre la disponibilité.

Deux sorties existent. La première est automatique : quand la suppression d'un Pod n'a pas
abouti depuis six minutes et que le nœud est en mauvais état, Kubernetes force le
détachement. La documentation prévient que si une charge tourne encore sur ce nœud, ce
détachement viole la spécification CSI et peut corrompre les données ; il se désactive par
l'option `--disable-force-detach-on-timeout` de `kube-controller-manager`. La seconde est
manuelle et s'appelle la gestion de l'arrêt non gracieux d'un nœud. Un administrateur pose
le taint `node.kubernetes.io/out-of-service` sur le nœud. Les Pods du nœud sont alors
supprimés de force et leurs volumes détachés immédiatement, sans attendre le kubelet. La
condition est écrite dans la documentation : avoir vérifié que le nœud est bien éteint, et
non en train de redémarrer. Le taint se retire à la main une fois le nœud rétabli.

Le nom « Multi-Attach » vient du message d'origine. Dans le code de Kubernetes v1.36.0,
l'événement s'écrit « Multi-Attach error for volume … ». Dans celui de v1.37.0, le même
événement `FailedAttachVolume` s'écrit « Waiting for detach for volume … ». Si tu
cherches l'ancien texte dans les événements d'un cluster récent, tu ne le trouveras pas.

## Vérifie-le toi-même

L'expérience arrête un nœud : fais-la sur un cluster jetable, jamais sur un cluster
partagé. Le pilote de démonstration range ses volumes dans un répertoire du nœud. Pour
qu'un volume puisse suivre un Pod d'un nœud à l'autre, comme le ferait un disque réseau,
les deux workers du cluster jetable montent le même répertoire de la machine hôte.

```bash
. lab/versions.env
mkdir -p /tmp/kb-sto-partage
kind create cluster --name kb-sto --image "$NODE_IMAGE" --kubeconfig lab/kubeconfig-sto --config - <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
  - role: worker
    extraMounts:
      - hostPath: /tmp/kb-sto-partage
        containerPath: /var/lib/csi-hostpath-data
  - role: worker
    extraMounts:
      - hostPath: /tmp/kb-sto-partage
        containerPath: /var/lib/csi-hostpath-data
EOF
export KUBECONFIG=lab/kubeconfig-sto
kubectl wait --for=condition=Ready nodes --all --timeout=120s
```

- `. lab/versions.env` : charge la variable `NODE_IMAGE`, l'image des nœuds du laboratoire.
- `-p` : option de `mkdir`, qui ne signale pas d'erreur si le répertoire existe déjà.
- `--name kb-sto` : le nom du cluster jetable.
- `--image "$NODE_IMAGE"` : la même version de Kubernetes que le laboratoire.
- `--kubeconfig lab/kubeconfig-sto` : écrit les accès dans un fichier à part.
- `--config -` : lit la description des nœuds sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : `kubectl wait` rend la main quand tous les nœuds sont prêts ;
  `--all` les désigne tous ; `--timeout=120s` abandonne après deux minutes.

Installe le pilote à partir du dossier `csi-demo` créé dans [[sto-csi-architecture]]. Le
correctif remplace son option d'attachement par `--enable-topology=false` : le pilote
n'annonce plus qu'un volume est lié à un nœud, comme le ferait un disque réseau. Le worker
`kb-sto-worker` est d'abord mis hors ordonnancement, pour que le pilote et l'application
démarrent tous les deux sur `kb-sto-worker2`.

```bash
kubectl cordon kb-sto-worker
mkdir csi-panne
cat > csi-panne/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../csi-demo
patches:
  - target:
      kind: StatefulSet
      name: csi-hostpathplugin
    patch: |-
      - op: replace
        path: /spec/template/spec/containers/0/args/4
        value: --enable-topology=false
EOF
kubectl create namespace demo-sto-csi
kubectl apply -k csi-panne
kubectl -n demo-sto-csi rollout status statefulset/csi-hostpathplugin --timeout=300s
```

- `cordon` : marque le nœud comme non ordonnançable, sans toucher aux Pods qui y tournent.
- `-k csi-panne` : applique la kustomization du dossier, qui reprend celle de `csi-demo`
  et lui ajoute un correctif.
- `-n demo-sto-csi` : le namespace du pilote.
- `--timeout=300s` : `rollout status` abandonne après cinq minutes.

Crée la classe, le claim et le Deployment, écris un fichier, puis rends `kb-sto-worker`
ordonnançable. Les deux tolérances ramènent à dix secondes le délai d'éviction après la
perte d'un nœud.

```bash
kubectl apply -f - <<'EOF'
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: sto-csi
provisioner: hostpath.csi.k8s.io
volumeBindingMode: Immediate
EOF
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: donnees
spec:
  storageClassName: sto-csi
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: base
spec:
  replicas: 1
  selector:
    matchLabels:
      app: base
  template:
    metadata:
      labels:
        app: base
    spec:
      tolerations:
      - key: node.kubernetes.io/unreachable
        operator: Exists
        effect: NoExecute
        tolerationSeconds: 10
      - key: node.kubernetes.io/not-ready
        operator: Exists
        effect: NoExecute
        tolerationSeconds: 10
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
          claimName: donnees
EOF
kubectl -n demo-sto rollout status deployment/base --timeout=180s
kubectl -n demo-sto exec deploy/base -- sh -c 'echo "ecrit avant la panne" > /data/etat.txt'
kubectl uncordon kb-sto-worker
kubectl -n demo-sto get pods -o wide
kubectl get volumeattachment
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-n demo-sto` : le namespace de l'application.
- `--timeout=180s` : `rollout status` abandonne après trois minutes.
- `--` : ce qui suit est la commande lancée dans le conteneur ; `-c` fait exécuter par `sh`
  la chaîne placée entre apostrophes.
- `uncordon` : rend le nœud de nouveau ordonnançable.
- `-o wide` : ajoute des colonnes, dont le nœud de chaque Pod.

```console
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE             NOMINATED NODE   READINESS GATES
base-7dd748bc9-vh7sf   1/1     Running   0          12s   10.244.1.5   kb-sto-worker2   <none>           <none>
NAME                                                                   ATTACHER              PV                                         NODE             ATTACHED   AGE
csi-11d698d287e5d3cf5054962afe4f410a1fec670d1b918ac28938320929704eb3   hostpath.csi.k8s.io   pvc-1be5ecf7-83d7-43bd-b589-e6fdf90cf1dc   kb-sto-worker2   true       13s
```

Le Pod et l'attachement du volume sont sur `kb-sto-worker2`. Arrête ce nœud, comme une
panne matérielle le ferait.

```bash
docker stop kb-sto-worker2
```

- `docker stop` : arrête le conteneur Docker qui tient lieu de nœud.

Attends une minute et demie : 50 secondes pour que le nœud soit déclaré `NotReady`, dix
pour la tolérance, le reste pour l'ordonnancement. Prédis l'état des deux Pods, puis
regarde.

```bash
sleep 90
kubectl get nodes
kubectl -n demo-sto get pods -o wide
kubectl -n demo-sto get events --field-selector reason=FailedAttachVolume -o custom-columns=SOURCE:.reportingComponent,REASON:.reason,MESSAGE:.message
kubectl get volumeattachment
```

- `--field-selector reason=FailedAttachVolume` : ne garde que les échecs d'attachement.
- `-o custom-columns=...` : garde trois colonnes, le composant qui a émis l'événement, la
  raison et le message.

```console
NAME                   STATUS     ROLES           AGE     VERSION
kb-sto-control-plane   Ready      control-plane   4m25s   v1.37.0
kb-sto-worker          Ready      <none>          2m13s   v1.37.0
kb-sto-worker2         NotReady   <none>          3m23s   v1.37.0
NAME                   READY   STATUS              RESTARTS   AGE   IP           NODE             NOMINATED NODE   READINESS GATES
base-7dd748bc9-nhh6c   0/1     ContainerCreating   0          16s   <none>       kb-sto-worker    <none>           <none>
base-7dd748bc9-vh7sf   1/1     Terminating         0          89s   10.244.1.5   kb-sto-worker2   <none>           <none>
SOURCE                    REASON               MESSAGE
attachdetach-controller   FailedAttachVolume   Waiting for detach for volume "pvc-1be5ecf7-83d7-43bd-b589-e6fdf90cf1dc" Volume is already used by pod(s) base-7dd748bc9-vh7sf
NAME                                                                   ATTACHER              PV                                         NODE             ATTACHED   AGE
csi-11d698d287e5d3cf5054962afe4f410a1fec670d1b918ac28938320929704eb3   hostpath.csi.k8s.io   pvc-1be5ecf7-83d7-43bd-b589-e6fdf90cf1dc   kb-sto-worker2   true       89s
```

L'ancien Pod est `Terminating` sur un nœud éteint, avec un `READY` à `1/1` qui ne veut
plus rien dire. Le nouveau attend sur `kb-sto-worker`. Le contrôleur attach/detach nomme
le Pod qui retient le volume, et le VolumeAttachment pointe toujours vers `kb-sto-worker2`.
Tu sais que ce nœud est arrêté, puisque tu l'as arrêté toi-même : c'est la condition pour
le déclarer hors service.

```bash
kubectl taint nodes kb-sto-worker2 node.kubernetes.io/out-of-service=nodeshutdown:NoExecute
```

- `node.kubernetes.io/out-of-service=nodeshutdown:NoExecute` : la clé du taint, une valeur
  libre qui en donne la raison, et l'effet `NoExecute`, qui évince les Pods du nœud.

Attends une minute, le temps que le Pod du pilote, évincé lui aussi, redémarre sur l'autre
nœud. Puis regarde les Pods, l'attachement et le fichier.

```bash
sleep 60
kubectl -n demo-sto get pods -o wide
kubectl get volumeattachment
kubectl -n demo-sto exec deploy/base -- cat /data/etat.txt
```

```console
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE            NOMINATED NODE   READINESS GATES
base-7dd748bc9-nhh6c   1/1     Running   0          79s   10.244.2.5   kb-sto-worker   <none>           <none>
NAME                                                                   ATTACHER              PV                                         NODE            ATTACHED   AGE
csi-76aa61626b57c67aac14f622de63089bb81e2e0e2c0ef7f353f19a99f16dd547   hostpath.csi.k8s.io   pvc-1be5ecf7-83d7-43bd-b589-e6fdf90cf1dc   kb-sto-worker   true       39s
ecrit avant la panne
```

L'ancien Pod a disparu sans attendre son kubelet. L'ancien attachement a été supprimé, un
nouveau relie le volume à `kb-sto-worker`, et le nouveau Pod lit le fichier écrit avant la
panne. Vide le répertoire partagé depuis un nœud, puis supprime le cluster jetable.

```bash
docker exec kb-sto-worker sh -c 'rm -rf /var/lib/csi-hostpath-data/*'
kind delete cluster --name kb-sto --kubeconfig lab/kubeconfig-sto
rm lab/kubeconfig-sto
rmdir /tmp/kb-sto-partage
export KUBECONFIG=lab/kubeconfig
```

- `docker exec kb-sto-worker` : exécute la commande dans le nœud, où les fichiers du
  répertoire partagé appartiennent à root.
- `-rf` : options de `rm`, qui supprime les répertoires et leur contenu sans confirmation.
- `--kubeconfig lab/kubeconfig-sto` : retire aussi le cluster de ce fichier d'accès.

## Idée reçue

« Il suffit de supprimer le Pod bloqué avec `--force --grace-period=0`. » La suppression
forcée retire le Pod de l'API sans rien arrêter sur le nœud. Si le nœud n'est que coupé du
réseau, le conteneur tourne encore et écrit sur le disque, pendant que le volume est
rattaché ailleurs. La documentation des StatefulSets décrit ce geste comme une affirmation
de ta part : ce Pod ne reprendra jamais contact avec les autres. Elle recommande plutôt de
supprimer l'objet Node une fois la machine confirmée morte, ou d'attendre le retour du
nœud.

## Relances probables

- **Et pour un StatefulSet ?** La situation est pire. Le contrôleur ne crée pas de Pod de
  remplacement tant que l'ancien, qui porte le même nom, existe dans l'API. L'application
  reste donc à l'arrêt jusqu'au retour du nœud, à la suppression du nœud ou au taint
  `out-of-service`. Le lien entre Pod et claim est décrit dans [[sto-statefulset-pvc]].
- **Pourquoi attendre cinq minutes avant même de remplacer le Pod ?** C'est la tolérance
  par défaut de tout Pod aux taints `not-ready` et `unreachable`. Elle évite de déplacer
  des applications pour une coupure brève. On la réduit par `tolerationSeconds` pour une
  application qui doit basculer vite, voir [[sched-taints-tolerations]].
- **Comment éviter le problème à la conception ?** En ne dépendant pas d'un seul Pod
  accroché à un seul disque : une base répliquée dont chaque membre a son volume survit à
  la perte d'un nœud sans rien détacher. Voir [[sto-base-de-donnees]].
- **Le problème existe-t-il avec un volume `ReadWriteMany` ?** Non. Un volume attachable à
  plusieurs nœuds n'a pas à quitter l'ancien nœud pour servir le nouveau. Les modes sont
  dans [[sto-modes-acces]].

## Ce qui distingue une réponse senior

Une réponse senior distingue la panne certaine de la panne supposée, parce que toute la
procédure en dépend. Chez un fournisseur de cloud, la machine détruite est constatée par le
control plane, qui supprime l'objet Node, et ses Pods avec lui. Sur du matériel, c'est à un
humain ou à un outil de coupure d'alimentation d'établir que le nœud est éteint avant de
poser le taint : l'automatiser sans cette preuve revient à programmer la corruption de
données. Elle chiffre aussi la durée de l'incident par défaut : 50 secondes de détection,
cinq minutes de tolérance, puis six minutes avant le détachement forcé, soit une douzaine
de minutes d'indisponibilité pour une application à un seul réplica. Elle sait enfin que
le message a changé en 1.37, et adapte les alertes qui cherchaient le texte
« Multi-Attach ».

## Sources

- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown — Node Shutdowns, section « Non-graceful node shutdown handling » : les Pods bloqués en `Terminating` sur un nœud arrêté, les VolumeAttachments qui ne sont pas supprimés, le taint `node.kubernetes.io/out-of-service`, la suppression forcée des Pods et le détachement immédiat, et les deux précautions.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#storage-force-detach-on-timeout — même page, section « Forced storage detach on timeout » : le détachement forcé après six minutes sur un nœud en mauvais état, son risque de corruption et l'option qui le désactive.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : la tolérance de 300 secondes ajoutée par défaut aux taints `not-ready` et `unreachable`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — Référence de kube-controller-manager : `--node-monitor-grace-period` vaut 50 secondes par défaut, et `--disable-force-detach-on-timeout` désactive le détachement forcé.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/ — Force Delete StatefulSet Pods : un Pod n'est pas supprimé automatiquement quand son nœud est injoignable, les trois façons de le retirer de l'API, et ce que la suppression forcée affirme.
- #link https://kubernetes.io/docs/concepts/architecture/nodes/#node-controller — Nodes, section « Node controller » : le contrôleur interroge le fournisseur de cloud sur une machine en mauvais état et supprime le nœud si elle n'existe plus.
- #link https://github.com/kubernetes/kubernetes/blob/v1.36.0/pkg/controller/volume/attachdetach/reconciler/reconciler.go#L432 — Code du contrôleur attach/detach en v1.36.0 : le message de l'événement commence par « Multi-Attach error ».
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/controller/volume/attachdetach/reconciler/reconciler.go#L432 — Code du contrôleur attach/detach en v1.37.0 : le même message commence par « Waiting for detach ».
