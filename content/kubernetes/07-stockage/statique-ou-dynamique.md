---
id: sto-statique-dynamique
titre: "Provisionnement statique ou dynamique : comment un PVC trouve-t-il son volume ?"
niveau: 2
tags: [pv, pvc, provisioner, binding]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais qui crée le PersistentVolume dans chaque cas, et sur quels critères
un claim est lié à un volume. La réponse qui l'inquiète est « le PVC crée le PV », qui
oublie le provisioner et ne dit rien d'un claim resté `Pending`.

## Réponse en 30 secondes

En statique, un administrateur crée les PersistentVolumes à l'avance. Un contrôleur du
control plane cherche, pour chaque PVC, un PV libre qui convient : même classe, modes
d'accès compatibles, capacité au moins égale à la demande. S'il en trouve un, il lie les
deux ; sinon le claim attend, indéfiniment. En dynamique, le PVC nomme une StorageClass,
et le provisioner de cette classe, un programme qui surveille les claims, crée le stockage
réel puis le PV correspondant, déjà réservé à ce claim. Le lien est dans les deux cas
exclusif, un PV pour un PVC. Aujourd'hui le dynamique est la règle ; le statique sert à
brancher un stockage qui existe déjà, par exemple un volume de données à récupérer.

## Comprendre

Dans le laboratoire, un administrateur crée à la main un PV de 2 Gi sans classe,
`sto-pv-manuel`. Deux claims sans classe arrivent : `petit` demande 1 Gi, `trop-grand`
demande 5 Gi. Le premier est lié au PV en quelques secondes et affiche une capacité de
2 Gi, le second reste `Pending` avec l'événement « no persistent volumes available for this
claim and no storage class is set ». Un troisième claim, `auto`, nomme la classe
`standard` : un PV tout neuf apparaît pour lui, que personne n'a écrit.

Le lien entre un claim et un volume s'appelle le **binding**. Il est l'œuvre du contrôleur
de PersistentVolumes, une boucle de `kube-controller-manager`. Pour chaque claim sans
volume, elle cherche un PV à l'état `Available` qui remplit quatre conditions : le même
`storageClassName`, des modes d'accès qui contiennent ceux du claim, le même `volumeMode`,
et une capacité supérieure ou égale à la demande. Un `selector` de labels sur le claim
restreint encore le choix. Le contrôleur écrit alors le lien des deux côtés : le nom du PV
dans `spec.volumeName` du claim, et la référence du claim dans `spec.claimRef` du PV.

Deux conséquences se voient dans l'expérience. La capacité est un minimum : `petit` a
demandé 1 Gi et dispose de 2 Gi, parce que le lien est exclusif et que le PV entier lui
revient. Et un claim sans candidat n'échoue pas, il attend. `trop-grand` sera lié le jour
où un PV de 5 Gi sans classe apparaîtra.

En dynamique, la recherche d'un PV existant échoue aussi, mais le claim nomme une classe
qui a un provisioner. Le schéma montre la suite.

```diagram
type: sequence
caption: En dynamique, le contrôleur ne crée rien lui-même. Il désigne le provisioner par une annotation sur le claim, et le provisioner crée le PV.
actors: [kubectl, kube-apiserver, contrôleur PV, provisioner]
steps:
  - "kubectl -> kube-apiserver: crée le PVC auto, classe standard"
  - "kube-apiserver -> contrôleur PV: watch : PVC sans volume"
  - "note contrôleur PV: aucun PV libre ne convient"
  - "contrôleur PV -> kube-apiserver: annote le PVC : storage-provisioner"
  - "kube-apiserver -> provisioner: watch : PVC à mon nom"
  - "provisioner -> provisioner: crée le stockage réel"
  - "provisioner => kube-apiserver: crée le PV, claimRef = auto"
  - "contrôleur PV -> kube-apiserver: lie le PVC et le PV : Bound"
```

À l'étape 3, le contrôleur pose sur le claim l'annotation
`volume.kubernetes.io/storage-provisioner`, dont la valeur est le nom du provisioner de la
classe. Le provisioner est un programme séparé, un Pod dans le laboratoire, qui surveille
les claims portant son nom. Il crée le stockage, puis un PV dont le `claimRef` désigne déjà
le claim : ce PV ne peut donc être pris par personne d'autre. Il le marque de l'annotation
`pv.kubernetes.io/provisioned-by`, qui te permet de distinguer après coup un PV dynamique
d'un PV écrit à la main.

Le statique garde deux usages. Le premier est de brancher un stockage qui existe déjà : un
partage NFS, un disque restauré d'une sauvegarde, un volume conservé après la suppression
de son claim. Le second est de réserver un PV précis à un claim précis, en remplissant
`claimRef` dans le PV ou `volumeName` dans le claim. Dans les deux cas le claim doit porter
`storageClassName: ""`, la chaîne vide, sans quoi la classe par défaut lui est attribuée
et un volume neuf est créé à la place.

## Vérifie-le toi-même

Crée le PV à la main. Il n'a pas de classe, et il décrit un répertoire du nœud
`kubebank-worker`.

```bash
kubectl create namespace demo-sto
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolume
metadata:
  name: sto-pv-manuel
spec:
  capacity:
    storage: 2Gi
  accessModes: ["ReadWriteOnce"]
  persistentVolumeReclaimPolicy: Retain
  storageClassName: ""
  hostPath:
    path: /var/lib/demo-sto-pv
    type: DirectoryOrCreate
  nodeAffinity:
    required:
      nodeSelectorTerms:
      - matchExpressions:
        - key: kubernetes.io/hostname
          operator: In
          values: ["kubebank-worker"]
EOF
kubectl get pv sto-pv-manuel
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
  Aucun namespace n'est donné : un PV est un objet du cluster.

```console
persistentvolume/sto-pv-manuel created
NAME            CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS      CLAIM   STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
sto-pv-manuel   2Gi        RWO            Retain           Available                          <unset>                          0s
```

Le PV est `Available`. Crée les deux claims sans classe. Prédis lequel sera lié, et quelle
capacité il affichera.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: petit
spec:
  storageClassName: ""
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: trop-grand
spec:
  storageClassName: ""
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 5Gi
EOF
kubectl -n demo-sto get pvc
kubectl -n demo-sto get events -o custom-columns=SOURCE:.source.component,OBJ:.involvedObject.name,REASON:.reason,MESSAGE:.message
```

- `-n demo-sto` : le namespace des claims.
- `-o custom-columns=...` : garde quatre colonnes des événements, le composant qui parle,
  l'objet concerné, la raison et le message.

```console
NAME         STATUS    VOLUME          CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
petit        Bound     sto-pv-manuel   2Gi        RWO                           <unset>                 5s
trop-grand   Pending                                                            <unset>                 5s
SOURCE                        OBJ          REASON          MESSAGE
persistentvolume-controller   trop-grand   FailedBinding   no persistent volumes available for this claim and no storage class is set
```

`petit` a reçu les 2 Gi du PV. `trop-grand` attend, et le message donne les deux raisons :
aucun PV ne convient, et aucune classe ne permet d'en créer un. Passe au dynamique avec un
claim qui nomme la classe `standard`, et un Pod qui l'utilise, parce que cette classe ne
crée le volume qu'à l'arrivée du premier Pod.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: auto
spec:
  storageClassName: standard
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
      claimName: auto
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app --timeout=90s
kubectl -n demo-sto get events --field-selector involvedObject.name=auto --sort-by=.metadata.resourceVersion -o custom-columns=SOURCE:.source.component,REASON:.reason
```

- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=90s` : il abandonne après quatre-vingt-dix secondes.
- `--field-selector involvedObject.name=auto` : ne garde que les événements du claim `auto`.
- `--sort-by=.metadata.resourceVersion` : trie dans l'ordre d'enregistrement dans l'API.

```console
SOURCE                                                                                               REASON
persistentvolume-controller                                                                          WaitForFirstConsumer
persistentvolume-controller                                                                          ExternalProvisioning
rancher.io/local-path_local-path-provisioner-75f7fc7dc5-bx6dh_79a6b9d0-7fb1-4121-943b-abde7bfb152a   Provisioning
rancher.io/local-path_local-path-provisioner-75f7fc7dc5-bx6dh_79a6b9d0-7fb1-4121-943b-abde7bfb152a   ProvisioningSucceeded
```

Les deux premières lignes viennent du contrôleur de PersistentVolumes, qui attend le Pod
puis passe la main. Les deux dernières viennent du provisioner, dont le nom contient celui
de son Pod. Compare enfin les deux PV.

```bash
kubectl get pv -o custom-columns='PV:.metadata.name,CREE-PAR:.metadata.annotations.pv\.kubernetes\.io/provisioned-by,CLAIM:.spec.claimRef.name'
kubectl -n local-path-storage get pods
```

- `-o custom-columns=...` : affiche le nom du PV, son annotation `provisioned-by` et le
  claim auquel il est lié. Les barres obliques inverses protègent les points du nom de
  l'annotation.
- `-n local-path-storage` : le namespace où tourne le provisioner du laboratoire.

```console
PV                                         CREE-PAR                CLAIM
pvc-04407e3b-b4c4-4fc6-9c11-431a5ef60c71   rancher.io/local-path   auto
sto-pv-manuel                              <none>                  petit
NAME                                      READY   STATUS    RESTARTS   AGE
local-path-provisioner-75f7fc7dc5-kxcmf   1/1     Running   0          10m
```

Le PV dynamique porte le nom de son créateur, le PV manuel n'en porte aucun. Nettoie : le
PV manuel est un objet du cluster, la suppression du namespace ne l'emporte pas.

```bash
kubectl delete namespace demo-sto
kubectl delete pv sto-pv-manuel
```

## Idée reçue

« Un PVC en `Pending` finit par échouer. » Un claim n'a pas de délai d'expiration. La
documentation dit qu'il reste non lié indéfiniment tant qu'aucun volume ne convient, et
qu'il sera lié dès qu'un volume adéquat apparaîtra. C'est pour cela qu'un claim oublié en
`Pending` ne déclenche aucune alerte par lui-même : il faut lire ses événements, ou
surveiller les claims non liés.

## Relances probables

- **Comment réserver un PV précis à un claim précis ?** En remplissant `claimRef` dans le
  PV avec le nom et le namespace du claim, ou `volumeName` dans le claim. La première forme
  est la plus sûre, parce qu'elle empêche tout autre claim de prendre le PV entre-temps.
- **Que se passe-t-il si le provisioner est arrêté ?** Le claim reste `Pending` avec
  l'événement `ExternalProvisioning`, qui invite à vérifier que le provisioner tourne. Rien
  n'échoue, et le volume est créé au retour du provisioner. Les autres causes sont dans
  [[sto-pvc-bloque]].
- **Pourquoi `storageClassName: ""` et pas l'absence du champ ?** Parce qu'un claim sans
  ce champ reçoit la classe par défaut, donc un volume dynamique. La chaîne vide dit
  « aucune classe » et limite le claim aux PV sans classe.
- **Un claim avec un `selector` peut-il être provisionné dynamiquement ?** Non. La
  documentation précise qu'un claim dont le `selector` n'est pas vide ne peut pas recevoir
  de volume dynamique.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#provisioning — Persistent Volumes, section « Provisioning » : les deux façons de fournir un PV, statique par l'administrateur et dynamique par une StorageClass.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#binding — Persistent Volumes, section « Binding » : la boucle de contrôle qui lie, le lien exclusif par `claimRef`, la capacité qui peut dépasser la demande, et le claim qui reste non lié indéfiniment faute de volume.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reserving-a-persistentvolume — Persistent Volumes, section « Reserving a PersistentVolume » : la réservation par `volumeName` et par `claimRef`, et l'obligation d'écrire `storageClassName: ""`.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#selector — Persistent Volumes, section « Selector » : le filtre par labels sur les volumes candidats.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#class-1 — Persistent Volumes, section « Class » des claims : seuls les PV de la classe demandée peuvent être liés, et un claim avec `selector` ne peut pas être provisionné dynamiquement.
- #link https://kubernetes.io/docs/concepts/storage/dynamic-provisioning/ — Dynamic Volume Provisioning : la StorageClass désigne le provisioner qui crée le volume à la demande.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/#volume-kubernetes-io-storage-provisioner — Well-Known Labels, Annotations and Taints : l'annotation posée sur un PVC à provisionner dynamiquement, dont la valeur nomme le provisioner attendu.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/#pv-kubernetesiodynamically-provisioned — Well-Known Labels, Annotations and Taints : l'annotation `pv.kubernetes.io/provisioned-by`, ajoutée à un PV provisionné dynamiquement.
