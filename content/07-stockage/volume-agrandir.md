---
id: sto-agrandir-volume
titre: "Comment agrandir un volume persistant ? Que se passe-t-il exactement ?"
niveau: 3
tags: [pvc, expansion, csi, storageclass]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste une opération que tout exploitant finit par faire un jour, souvent dans
l'urgence, avec un disque plein. Il attend les conditions préalables, les deux temps de
l'opération, et la limite : on ne réduit pas. La réponse qui l'inquiète est « on modifie le
PV », qui est précisément ce que la documentation dit de ne pas faire.

## Réponse en 30 secondes

On modifie la taille demandée dans le PersistentVolumeClaim, jamais dans le PV. Deux
conditions : la StorageClass du claim porte `allowVolumeExpansion: true`, et le pilote CSI
sait agrandir. L'opération se fait en deux temps. Le pilote agrandit d'abord le volume chez
le fournisseur, et la capacité du PV change. Le kubelet du nœud agrandit ensuite le système
de fichiers, ce qui exige qu'un Pod utilise le volume ; avec un pilote et un système de
fichiers qui le permettent, cela se fait à chaud, sans redémarrer le Pod. Le claim affiche
la nouvelle capacité quand les deux temps sont finis. On ne peut qu'agrandir : une demande
inférieure à la capacité actuelle est refusée par l'API.

## Comprendre

Dans le laboratoire, un Pod utilise deux claims de 1 Gi. Le premier, `fige`, vient de la
classe `standard`, qui n'autorise pas l'agrandissement : la demande de 2 Gi est refusée
par l'API à la seconde. Le second, `extensible`, vient de la classe `sto-csi`, qui
l'autorise. Sa demande est acceptée, le PV passe à 2 Gi en quelques secondes, et le claim
affiche encore 1 Gi pendant près d'une minute et demie, avec la condition
`FileSystemResizePending`. Puis il affiche 2 Gi, sans que le Pod ait redémarré.

Le refus du premier claim vient d'un contrôle d'admission de l'API server,
`PersistentVolumeClaimResize`. Il interdit tout agrandissement sauf si la classe du claim
l'autorise par `allowVolumeExpansion: true`. Ce champ se modifie sur une classe existante,
mais il ne suffit pas : il faut aussi que le pilote sache agrandir, ce qui dépend du
fournisseur.

```diagram
type: sequence
caption: L'agrandissement se fait en deux temps. Le volume grandit chez le fournisseur, puis le système de fichiers grandit sur le nœud.
actors: [kubectl, kube-apiserver, external-resizer, kubelet, pilote CSI]
steps:
  - "kubectl -> kube-apiserver: PVC : demande 2Gi"
  - "note kube-apiserver: admission : la classe l'autorise-t-elle ?"
  - "kube-apiserver -> external-resizer: watch : demande > capacité"
  - "external-resizer => pilote CSI: ControllerExpandVolume"
  - "external-resizer -> kube-apiserver: PV : 2Gi ; PVC : FileSystemResizePending"
  - "== un Pod utilise le volume =="
  - "kubelet => pilote CSI: NodeExpandVolume"
  - "kubelet -> kube-apiserver: PVC : capacité 2Gi"
```

Le premier temps appartient au control plane. Un sidecar du pilote, `external-resizer`,
observe les claims dont la taille demandée dépasse la capacité. Il appelle
`ControllerExpandVolume`, qui agrandit le volume chez le fournisseur, puis il écrit la
nouvelle capacité dans le PV. À ce stade le disque est plus grand, mais le système de
fichiers qu'il porte a gardé sa taille : l'application ne voit rien de plus. Le sidecar le
signale par la condition `FileSystemResizePending` sur le claim.

Le second temps appartient au nœud. Le kubelet constate que le volume monté est plus petit
que son PV et appelle `NodeExpandVolume`, qui étend le système de fichiers. Il n'écrit la
nouvelle capacité dans le statut du claim qu'après ce succès. Ce temps exige un nœud qui a
monté le volume, donc un Pod qui l'utilise. Un claim agrandi alors qu'aucun Pod ne s'en
sert reste en attente, et son message le dit : il attend qu'un Pod démarre pour finir.

Trois limites sont à connaître. La réduction n'existe pas : l'API refuse toute demande
inférieure à la capacité actuelle. La modification directe du PV est un piège : si tu
changes sa capacité à la main puis alignes le claim, le control plane conclut que tout est
déjà fait et n'agrandit rien. Enfin un agrandissement peut échouer, par exemple faute de
quota chez le fournisseur, et il est alors retenté sans fin. Depuis Kubernetes 1.34, tu
peux en sortir en redemandant une taille plus petite que celle qui a échoué, tant qu'elle
reste supérieure à la capacité actuelle.

## Vérifie-le toi-même

L'expérience demande le pilote de démonstration et la classe `sto-csi` installés dans
[[sto-csi-architecture]]. Crée deux claims, un par classe, et un Pod qui monte les deux.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: fige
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
  name: extensible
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
    - name: fige
      mountPath: /fige
    - name: extensible
      mountPath: /extensible
  volumes:
  - name: fige
    persistentVolumeClaim:
      claimName: fige
  - name: extensible
    persistentVolumeClaim:
      claimName: extensible
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app --timeout=120s
kubectl get storageclass
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=120s` : il abandonne après deux minutes.

```console
NAME                 PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION   AGE
standard (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   false                  66m
sto-csi              hostpath.csi.k8s.io     Delete          Immediate              true                   6m47s
```

La colonne `ALLOWVOLUMEEXPANSION` annonce la suite. Demande 2 Gi sur le claim de la classe
`standard`.

```bash
kubectl -n demo-sto patch pvc fige -p '{"spec":{"resources":{"requests":{"storage":"2Gi"}}}}'
```

- `-p '...'` : le correctif à fusionner dans le claim, ici la nouvelle taille demandée.

```console
Error from server (Forbidden): persistentvolumeclaims "fige" is forbidden: only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize
```

L'admission refuse, et rien n'a changé. Fais la même demande sur l'autre claim, puis
regarde tout de suite sa demande, sa capacité et ses conditions, ainsi que la capacité des
PV.

```bash
kubectl -n demo-sto patch pvc extensible -p '{"spec":{"resources":{"requests":{"storage":"2Gi"}}}}'
kubectl -n demo-sto get pvc extensible -o jsonpath='{.spec.resources.requests.storage} {.status.capacity.storage} {.status.conditions[*].type}{"\n"}'
kubectl get pv -o custom-columns=PV:.metadata.name,CLAIM:.spec.claimRef.name,CAPACITE:.spec.capacity.storage
```

- `-o jsonpath='...'` : affiche sur une ligne la taille demandée, la capacité constatée et
  le type des conditions du claim.
- `-o custom-columns=...` : affiche pour chaque PV son nom, son claim et sa capacité.

```console
persistentvolumeclaim/extensible patched
2Gi 1Gi Unused Resizing FileSystemResizePending
PV                                         CLAIM        CAPACITE
pvc-0ca1163a-0514-4ef1-9799-1ed5c9df1c59   fige         1Gi
pvc-65fa2a52-1993-4121-851e-df9d181ed616   extensible   2Gi
```

Le premier temps est fini : le PV fait 2 Gi. Le claim demande 2 Gi, constate encore 1 Gi,
et porte `FileSystemResizePending`. La condition `Unused` est sans rapport avec
l'agrandissement : elle dit si aucun Pod n'utilise le claim, et la commande n'affiche que
son nom, pas sa valeur. Attends une à deux minutes, le temps que le kubelet fasse sa part :
sur la machine qui a servi à écrire ce livre, il en a fallu environ 85 secondes, un ordre
de grandeur qui dépend de la tienne. La commande `sleep 120` laisse ces deux minutes ;
relis ensuite le claim et les événements liés à l'agrandissement.

```bash
sleep 120
kubectl -n demo-sto get pvc extensible
kubectl -n demo-sto get events --sort-by=.metadata.resourceVersion -o custom-columns=SOURCE:.reportingComponent,OBJ:.involvedObject.name,REASON:.reason | grep -i -E "resiz|expan"
kubectl -n demo-sto get pod app
```

- `--sort-by=.metadata.resourceVersion` : trie les événements dans l'ordre d'enregistrement.
- `-i` : option de `grep`, qui ignore la casse ; `-E` active les expressions régulières
  étendues, pour l'alternative entre deux motifs.

```console
NAME         STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
extensible   Bound    pvc-65fa2a52-1993-4121-851e-df9d181ed616   2Gi        RWO            sto-csi        <unset>                 95s
external-resizer hostpath.csi.k8s.io                                                                 extensible   Resizing
external-resizer hostpath.csi.k8s.io                                                                 extensible   FileSystemResizeRequired
kubelet                                                                                              app          FileSystemResizeSuccessful
kubelet                                                                                              extensible   FileSystemResizeSuccessful
volume_expand                                                                                        extensible   ExternalExpanding
NAME   READY   STATUS    RESTARTS   AGE
app    1/1     Running   0          96s
```

Les événements nomment les deux acteurs : `external-resizer` pour le volume, puis `kubelet`
pour le système de fichiers. La colonne `RESTARTS` vaut 0 : le Pod n'a pas redémarré. Essaie
maintenant de revenir à 1 Gi.

```bash
kubectl -n demo-sto patch pvc extensible -p '{"spec":{"resources":{"requests":{"storage":"1Gi"}}}}'
```

```console
The PersistentVolumeClaim "extensible" is invalid: spec.resources.requests.storage: Forbidden: field can not be less than status.capacity
```

Dernier cas : un claim que personne n'utilise. Crée-le, laisse-lui cinq secondes pour être
lié, agrandis-le, puis lis ses conditions quinze secondes plus tard.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: sans-pod
spec:
  storageClassName: sto-csi
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
EOF
```

```bash
sleep 5
kubectl -n demo-sto patch pvc sans-pod -p '{"spec":{"resources":{"requests":{"storage":"2Gi"}}}}'
```

```bash
sleep 15
kubectl -n demo-sto get pvc sans-pod
kubectl -n demo-sto get pvc sans-pod -o jsonpath='{range .status.conditions[*]}{.type}={.status} {.message}{"\n"}{end}'
```

```console
NAME       STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
sans-pod   Bound    pvc-b0ddce88-ee74-45e6-b870-7167c0c0af9a   1Gi        RWO            sto-csi        <unset>                 20s
Unused=True No pods are currently referencing this PVC
Resizing=True 
FileSystemResizePending=True Waiting for user to (re-)start a pod to finish file system resize of volume on node.
```

Le claim reste à 1 Gi et attend un Pod, comme le message l'écrit. Nettoie.

```bash
kubectl delete namespace demo-sto
```

## Idée reçue

« Pour agrandir, on modifie la capacité du PV. » La documentation porte un avertissement
exprès : modifier la taille d'un PV à la main peut empêcher l'agrandissement automatique.
Si le PV et le claim affichent déjà la même taille, le control plane en déduit que le
volume a été agrandi par quelqu'un d'autre et ne fait rien. Le disque réel garde sa taille,
et les objets mentent. On ne touche qu'au claim.

## Relances probables

- **Faut-il redémarrer le Pod ?** Non si le pilote et le système de fichiers savent
  s'étendre à chaud, ce qui est le cas général. Il faut en revanche qu'un Pod utilise le
  volume, puisque l'extension du système de fichiers se fait sur le nœud où il est monté.
- **Comment agrandir les volumes d'un StatefulSet ?** En modifiant chaque PVC créé par le
  StatefulSet. Le champ `volumeClaimTemplates` du StatefulSet n'est pas modifiable, donc
  les réplicas créés plus tard gardent l'ancienne taille : voir [[sto-statefulset-pvc]].
- **Et pour réduire un volume ?** Kubernetes ne le fait pas. Il faut créer un volume plus
  petit et y copier les données, avec l'outil de l'application ou une sauvegarde suivie
  d'une restauration.
- **Quels systèmes de fichiers sont agrandis automatiquement ?** XFS, ext3 et ext4, d'après
  la documentation. Un volume en mode bloc, sans système de fichiers, n'a que le premier
  temps.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#expanding-persistent-volumes-claims — Persistent Volumes, section « Expanding Persistent Volumes Claims » : on édite le claim, la classe doit porter `allowVolumeExpansion: true`, l'avertissement contre la modification du PV, les systèmes de fichiers pris en charge, l'agrandissement d'un claim en cours d'usage, et la reprise après un échec.
- #link https://kubernetes.io/docs/concepts/storage/storage-classes/#allow-volume-expansion — Storage Classes, section « Volume expansion » : le champ `allowVolumeExpansion`, et la note selon laquelle on ne peut qu'agrandir, jamais réduire.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#persistentvolumeclaimresize — Admission Control, « PersistentVolumeClaimResize » : le contrôle d'admission qui refuse tout agrandissement sauf si la classe l'autorise.
- #link https://github.com/container-storage-interface/spec/blob/master/spec.md — Spécification CSI : les appels `ControllerExpandVolume` et `NodeExpandVolume`.
- #link https://github.com/kubernetes-csi/external-resizer — README d'external-resizer : le sidecar qui observe les claims et déclenche `ControllerExpandVolume` quand la taille demandée augmente.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#RecoverVolumeExpansionFailure — Feature Gates, « RecoverVolumeExpansionFailure » : la reprise après un agrandissement échoué est stable depuis Kubernetes 1.34.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#volume-claim-templates — StatefulSets, section « Volume Claim Templates » : les claims créés à partir du modèle du StatefulSet.
