---
id: sto-pvc-bloque
titre: "Un PVC reste bloqué en Pending, ou en Terminating : comment diagnostiques-tu ?"
niveau: 4
tags: [pvc, depannage, finalizer, provisioner]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste une méthode, pas une liste. Il attend que tu saches où lire la cause, que tu
relies chaque message à un composant, et que tu connaisses le geste dangereux, retirer un
finalizer, avec ce qu'il coûte. La réponse qui l'inquiète est « je supprime le finalizer »
donnée en premier réflexe.

## Réponse en 30 secondes

Un PVC `Pending` attend un volume, et la raison est écrite dans ses événements : je lis
`kubectl describe pvc`. Les causes se rangent en quatre familles. La classe demandée
n'existe pas. La classe attend un Pod, en mode `WaitForFirstConsumer`, et c'est normal.
Aucun PV ne convient et rien ne peut en créer un. Le provisioner est arrêté, ou refuse la
demande. Un PVC `Terminating` est retenu par un finalizer, presque toujours
`kubernetes.io/pvc-protection` : un Pod l'utilise encore, et le claim disparaîtra quand ce
Pod sera supprimé. Je cherche donc le Pod, je ne retire pas le finalizer : le retirer à la
main supprime le claim sous une application qui tourne.

## Comprendre

Dans le laboratoire, quatre claims sont `Pending` en même temps, et la commande
`kubectl get pvc` les montre identiques. Leurs événements, eux, donnent quatre causes
différentes, écrites par des composants différents. Le diagnostic consiste à lire ce message
et à savoir qui parle.

| Message de l'événement | Qui parle | Ce qu'il faut faire |
|---|---|---|
| `storageclass … not found` | contrôleur de volumes | corriger `storageClassName`, ou créer la classe |
| `waiting for first consumer to be created before binding` | contrôleur de volumes | rien : créer le Pod qui utilise le claim |
| `no persistent volumes available for this claim and no storage class is set` | contrôleur de volumes | créer un PV qui convient, ou donner une classe au claim |
| `Waiting for a volume to be created either by the external provisioner …` | contrôleur de volumes | vérifier que le provisioner tourne, lire ses journaux |
| `failed to provision volume with StorageClass …` | le provisioner | lire la suite du message : mode d'accès, quota, zone, paramètre refusé |

Les trois premiers viennent du contrôleur de PersistentVolumes, dans
`kube-controller-manager`, qui fait la liaison entre claims et volumes. Le quatrième vient
aussi de lui, mais il signifie qu'il a passé la main : il attend un programme externe. Si
ce message reste seul, sans événement `Provisioning` à la suite, le provisioner ne répond
pas. Le cinquième est écrit par le provisioner lui-même, et la cause est chez le
fournisseur de stockage.

Le Pod qui attend un tel claim est `Pending` lui aussi, et il peut n'afficher aucun
événement. Dans l'expérience, le scheduler lui a déjà choisi un nœud, visible dans
`status.nominatedNodeName`, et il attend que le volume soit créé avant de lier le Pod. Il
ne dit rien pendant cette attente. Devant un Pod `Pending` muet qui cite un claim, on
regarde donc le claim.

Le blocage en `Terminating` relève d'un autre mécanisme. Un **finalizer** est une
étiquette posée dans `metadata.finalizers` d'un objet. Tant qu'elle est là, une demande de
suppression ne supprime rien : elle date seulement l'objet par un `deletionTimestamp`, et
l'objet reste jusqu'à ce que le contrôleur responsable retire l'étiquette. Chaque PVC
porte `kubernetes.io/pvc-protection`. Le contrôleur qui la gère la retire quand plus aucun
Pod n'utilise le claim. La documentation appelle cela la protection des objets de stockage
en cours d'usage : sans elle, supprimer un claim retirerait son volume à une application
vivante.

Un PV a la même protection, `kubernetes.io/pv-protection`, tant qu'il est lié à un claim.
D'où une chaîne : un namespace reste `Terminating` parce qu'un PVC l'est, qui l'est parce
qu'un Pod l'est. Le vrai blocage est au bout de la chaîne, souvent un Pod sur un nœud qui
ne répond plus.

## Vérifie-le toi-même

Crée quatre claims fautifs ou en attente, et un Pod qui en utilise un. Prédis l'état de
chacun.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: classe-inconnue
spec:
  storageClassName: rapide
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: sans-classe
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
  name: mode-refuse
spec:
  accessModes: ["ReadWriteMany"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: en-attente
spec:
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
      claimName: mode-refuse
EOF
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

Attends vingt secondes, puis compare la liste des claims et leurs événements.

```bash
sleep 20
kubectl -n demo-sto get pvc
kubectl -n demo-sto get events --field-selector involvedObject.kind=PersistentVolumeClaim -o custom-columns=PVC:.involvedObject.name,REASON:.reason,MESSAGE:.message --sort-by=.involvedObject.name
```

- `--field-selector involvedObject.kind=PersistentVolumeClaim` : ne garde que les
  événements qui concernent un PVC.
- `-o custom-columns=...` : garde trois colonnes, le claim, la raison et le message.
- `--sort-by=.involvedObject.name` : regroupe les événements par claim.

```console
NAME              STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
classe-inconnue   Pending                                      rapide         <unset>                 20s
en-attente        Pending                                      standard       <unset>                 20s
mode-refuse       Pending                                      standard       <unset>                 20s
sans-classe       Pending                                                     <unset>                 20s
PVC               REASON                 MESSAGE
classe-inconnue   ProvisioningFailed     storageclass.storage.k8s.io "rapide" not found
en-attente        WaitForFirstConsumer   waiting for first consumer to be created before binding
mode-refuse       WaitForFirstConsumer   waiting for first consumer to be created before binding
mode-refuse       ExternalProvisioning   Waiting for a volume to be created either by the external provisioner 'rancher.io/local-path' or manually by the system administrator. If volume creation is delayed, please verify that the provisioner is running and correctly registered.
mode-refuse       Provisioning           External provisioner is provisioning volume for claim "demo-sto/mode-refuse"
mode-refuse       ProvisioningFailed     failed to provision volume with StorageClass "standard": NodePath only supports ReadWriteOnce and ReadWriteOncePod (1.22+) access modes
sans-classe       FailedBinding          no persistent volumes available for this claim and no storage class is set
```

Quatre `Pending` identiques dans la première liste, quatre causes dans la seconde. Le claim
`mode-refuse` montre la séquence complète : attente du Pod, passage de main au provisioner,
tentative, refus motivé. Regarde maintenant le Pod qui l'utilise.

```bash
kubectl -n demo-sto get pod app
kubectl -n demo-sto get events --field-selector involvedObject.name=app -o custom-columns=SOURCE:.reportingComponent,REASON:.reason,MESSAGE:.message
kubectl -n demo-sto get pod app -o jsonpath='{.status}{"\n"}'
```

- `--field-selector involvedObject.name=app` : ne garde que les événements du Pod `app`.
- `-o jsonpath='{.status}{"\n"}'` : affiche tout le statut du Pod, suivi d'un retour à la ligne.

```console
NAME   READY   STATUS    RESTARTS   AGE
app    0/1     Pending   0          20s
SOURCE   REASON   MESSAGE
{"nominatedNodeName":"kubebank-worker2","phase":"Pending","qosClass":"BestEffort"}
```

Le Pod n'a aucun événement. Le scheduler lui a retenu `kubebank-worker2` et attend le
volume : l'explication est sur le claim, pas sur le Pod. Passe au blocage en suppression.
Lance un Pod sur le claim sain, puis supprime ce claim.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: client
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
      claimName: en-attente
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/client --timeout=120s
kubectl -n demo-sto delete pvc en-attente --wait=false
```

- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=120s` : il abandonne après deux minutes.
- `--wait=false` : `kubectl delete` rend la main tout de suite, sans attendre la disparition
  de l'objet. Sans cette option, la commande resterait bloquée.

```bash
kubectl -n demo-sto get pvc en-attente
kubectl -n demo-sto describe pvc en-attente | grep -E "^(Status|Finalizers|Used By)"
kubectl -n demo-sto exec client -- sh -c 'echo encore-la > /data/f.txt; cat /data/f.txt'
```

- `-E` : option de `grep`, qui active les expressions régulières étendues, ici pour ne
  garder que trois lignes de la description.
- `--` : ce qui suit est la commande lancée dans le conteneur ; `-c` fait exécuter par `sh`
  la chaîne placée entre apostrophes.

```console
NAME         STATUS        VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
en-attente   Terminating   pvc-ed291b62-5593-47b8-bdc3-319aeb881f03   1Gi        RWO            standard       <unset>                 38s
Status:        Terminating (lasts 4s)
Finalizers:    [kubernetes.io/pvc-protection]
Used By:       client
encore-la
```

`kubectl` a répondu « deleted », mais le claim est seulement marqué. La ligne `Used By`
nomme le coupable, et le Pod écrit toujours dans son volume. Supprime le Pod, puis
cherche le claim.

```bash
kubectl -n demo-sto delete pod client --grace-period=1
```

- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.

Laisse-lui cinq secondes.

```bash
sleep 5
kubectl -n demo-sto get pvc en-attente
```

```console
Error from server (NotFound): persistentvolumeclaims "en-attente" not found
```

Le contrôleur a retiré le finalizer dès que le dernier Pod a disparu, et la suppression
demandée plus tôt s'est achevée seule. Nettoie.

```bash
kubectl delete namespace demo-sto
```

## Idée reçue

« Un PVC en `Terminating` est un bug, on retire le finalizer et c'est réglé. » Le
finalizer est la raison pour laquelle l'application a encore ses données. La documentation
demande d'éviter de retirer un finalizer à la main, sauf si l'on comprend son rôle et que
ce rôle est rempli autrement. Retirer `pvc-protection` supprime le claim alors qu'un Pod
l'utilise, et avec une politique `Delete` le volume part avec lui.

## Relances probables

- **Comment trouver quel Pod retient un claim ?** `kubectl describe pvc` l'écrit dans la
  ligne `Used By`. Depuis Kubernetes 1.37, où le feature gate
  `PersistentVolumeClaimUnusedSinceTime` est passé en beta et activé par défaut, un claim
  porte aussi une condition `Unused`, qui dit si un Pod le cite et depuis quand il ne sert
  plus.
- **Et si le Pod qui retient le claim est lui-même bloqué en `Terminating` ?** C'est le
  cas d'un Pod sur un nœud injoignable : le kubelet ne peut pas confirmer l'arrêt. Le
  traitement est celui de la panne de nœud, décrit dans [[sto-multi-attach]] et, côté
  exploitation, dans [[ops-arret-noeud]].
- **Un claim est `Bound` mais le Pod ne démarre pas : où regarder ?** Ce n'est plus un
  problème de provisionnement. Les événements du Pod disent si l'attachement ou le montage
  échoue, et [[sto-csi-architecture]] dit quel composant interroger dans chaque cas.
- **Un claim reste `Pending` avec `ExternalProvisioning` et rien d'autre : que vérifies-tu ?**
  Que le Pod du provisioner tourne, qu'il a les droits de créer des PV, et que le nom du
  `provisioner` de la classe correspond exactement à celui du pilote installé.

## Ce qui distingue une réponse senior

Une réponse senior remonte la chaîne au lieu de forcer le maillon visible. Devant un
namespace qui ne se supprime pas, elle liste ce qui reste dedans, trouve le claim, puis le
Pod, puis le nœud, et traite la cause : un nœud perdu, un pilote CSI désinstallé avant ses
volumes, un contrôleur arrêté qui ne peut plus retirer son propre finalizer. Elle ne retire
un finalizer qu'en dernier recours, après avoir vérifié à la main que le travail qu'il
attendait est fait, et elle le dit dans le compte rendu d'incident. Elle surveille aussi en
amont : une alerte sur les claims `Pending` depuis plus de quelques minutes, hors classes
en `WaitForFirstConsumer`, attrape une panne de provisioner avant les utilisateurs.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#storage-object-in-use-protection — Persistent Volumes, section « Storage Object in Use Protection » : la suppression d'un PVC utilisé par un Pod, ou d'un PV lié, est reportée ; l'objet reste `Terminating` avec le finalizer `kubernetes.io/pvc-protection` ou `kubernetes.io/pv-protection`.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/ — Finalizers : le fonctionnement d'un finalizer et du `deletionTimestamp`, et la note qui demande de ne pas retirer un finalizer à la main sans en comprendre le rôle.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#binding — Persistent Volumes, section « Binding » : un claim reste non lié indéfiniment tant qu'aucun volume ne convient.
- #link https://kubernetes.io/docs/concepts/storage/storage-classes/#volume-binding-mode — Storage Classes, section « Volume binding mode » : en `WaitForFirstConsumer`, la liaison et le provisionnement attendent le Pod.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#unused-pvc-tracking — Persistent Volumes, section « Unused PVC tracking » : la condition `Unused` d'un PVC, ses raisons `NoPodsUsingPVC` et `PodUsingPVC`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#PersistentVolumeClaimUnusedSinceTime — Feature Gates, « PersistentVolumeClaimUnusedSinceTime » : la fonctionnalité est en beta et activée par défaut depuis Kubernetes 1.37.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/#pre-bind — Scheduling Framework, section « PreBind » : le travail fait avant de lier un Pod à son nœud, dont le provisionnement d'un volume.
