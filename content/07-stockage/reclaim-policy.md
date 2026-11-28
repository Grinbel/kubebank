---
id: sto-reclaim-policy
titre: "Que devient un volume quand on supprime son PVC ? Retain ou Delete ?"
niveau: 2
tags: [pv, pvc, reclaim-policy]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà perdu des données, ou évité d'en perdre. Il attend que tu
places la politique au bon endroit, sur le PersistentVolume, et que tu saches récupérer un
volume conservé. La réponse qui l'inquiète est « les données restent, c'est persistant ».

## Réponse en 30 secondes

C'est la politique de récupération du PersistentVolume, son champ
`persistentVolumeReclaimPolicy`, qui décide. Avec `Delete`, la suppression du claim entraîne
celle du PV et du stockage réel : les données sont perdues. Avec `Retain`, le PV et les
données restent, et le PV passe à l'état `Released`. Il n'est pas réutilisable tel quel,
parce qu'il garde la référence de l'ancien claim : un administrateur doit retirer cette
référence, ou supprimer le PV puis le stockage. Un volume provisionné dynamiquement hérite
de la politique de sa StorageClass, et la valeur par défaut d'une classe est `Delete`. Pour
des données qui comptent, on choisit une classe en `Retain`, ou on modifie le PV après
coup.

## Comprendre

Dans le laboratoire, un Pod écrit dans deux volumes, `jetable` et `precieux`, tous deux
créés par la classe `standard`, donc en `Delete`. Avant de supprimer quoi que ce soit, on
passe le PV de `precieux` en `Retain`. On supprime ensuite le Pod et les deux claims.
Quelques secondes plus tard, le PV de `jetable` a disparu avec son répertoire, et celui de
`precieux` est toujours là, à l'état `Released`.

```diagram
type: blocks
caption: La politique du PV décide de la branche prise quand le claim est supprimé. En Retain, le retour à Available est une action manuelle.
nodes:
  - {id: avail, label: Available, sub: "libre", at: [1, 1]}
  - {id: bound, label: Bound, sub: "lié à un claim", at: [2, 1], style: accent}
  - {id: gone, label: PV supprimé, sub: "données effacées", at: [3, 1], style: muted}
  - {id: rel, label: Released, sub: "données conservées", at: [2, 2], style: store}
edges:
  - avail -> bound: claim lié
  - bound -> gone: Delete
  - bound -> rel: Retain
  - rel --> avail: retirer claimRef
```

La politique appartient au PV, pas au claim ni au Pod. Un PV créé dynamiquement la reçoit
de sa StorageClass au moment de sa création, et la classe vaut `Delete` si son champ
`reclaimPolicy` n'est pas rempli. Un PV écrit à la main vaut `Retain` par défaut. Modifier
la classe ne change pas les PV qui existent déjà : pour eux, il faut modifier le PV, ce que
fait un simple `kubectl patch`.

`Delete` est le bon choix par défaut pour un cluster, parce qu'il évite d'accumuler des
disques orphelins qui continuent d'être facturés. Son danger est qu'il suit la suppression
du claim, quelle qu'en soit la cause. Supprimer un namespace supprime ses claims, donc
leurs volumes. Désinstaller une application avec ses claims efface ses données.

`Retain` protège la donnée, mais laisse du travail. Le PV `Released` porte encore dans
`spec.claimRef` l'identifiant unique de l'ancien claim. Un nouveau claim, même de même nom,
a un autre identifiant, donc le contrôleur refuse de le lier : c'est voulu, puisque le
volume contient les données de quelqu'un d'autre. La documentation décrit la récupération
manuelle : soit supprimer le PV, nettoyer puis supprimer le stockage réel, soit réutiliser
ce stockage par un nouveau PV. En pratique on retire `claimRef` du PV, qui redevient
`Available`, et on le réserve à un nouveau claim par `volumeName`. C'est ce que fait
l'expérience.

Une troisième valeur existe, `Recycle`, qui vidait le volume par un `rm -rf` avant de le
remettre à disposition. Elle est dépréciée au profit du provisionnement dynamique, et tu
peux te contenter de le savoir.

## Vérifie-le toi-même

Crée deux claims et un Pod qui écrit dans les deux, puis affiche la politique de chaque PV.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: jetable
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: precieux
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
    - name: jetable
      mountPath: /jetable
    - name: precieux
      mountPath: /precieux
  volumes:
  - name: jetable
    persistentVolumeClaim:
      claimName: jetable
  - name: precieux
    persistentVolumeClaim:
      claimName: precieux
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app --timeout=90s
kubectl -n demo-sto exec app -- sh -c 'echo facture-2026 > /precieux/compta.txt; echo cache > /jetable/tmp.txt'
kubectl get pv -o custom-columns=PV:.metadata.name,POLITIQUE:.spec.persistentVolumeReclaimPolicy,STATUS:.status.phase,CLAIM:.spec.claimRef.name
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=90s` : il abandonne après quatre-vingt-dix secondes.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `-c` : option de `sh`, qui exécute la chaîne placée entre apostrophes.
- `-o custom-columns=...` : affiche pour chaque PV son nom, sa politique, sa phase et le
  claim noté dans `claimRef`.

```console
PV                                         POLITIQUE   STATUS   CLAIM
pvc-2d8b9290-e67f-40aa-a15f-0193f41a03db   Delete      Bound    jetable
pvc-cb639422-d59f-4100-a91d-47deac1a1a1a   Delete      Bound    precieux
```

Passe le PV de `precieux` en `Retain`, puis supprime le Pod et les deux claims. Prédis ce
que montrera la liste des PV.

```bash
PV=$(kubectl -n demo-sto get pvc precieux -o jsonpath='{.spec.volumeName}')
kubectl patch pv $PV -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'
kubectl -n demo-sto delete pod app --grace-period=1
kubectl -n demo-sto delete pvc jetable precieux
```

- `-o jsonpath='{.spec.volumeName}'` : n'affiche que le nom du PV lié au claim, rangé dans
  la variable `PV`.
- `-p '...'` : le correctif à fusionner dans l'objet, ici la nouvelle politique.
- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.

Attends dix secondes, le temps que le provisioner efface le volume en `Delete`.

```bash
sleep 10
kubectl get pv -o custom-columns=PV:.metadata.name,POLITIQUE:.spec.persistentVolumeReclaimPolicy,STATUS:.status.phase,CLAIM:.spec.claimRef.name
```

```console
PV                                         POLITIQUE   STATUS     CLAIM
pvc-cb639422-d59f-4100-a91d-47deac1a1a1a   Retain      Released   precieux
```

Un seul PV a survécu, et il est `Released`, pas `Available`. Essaie de le reprendre avec un
nouveau claim qui le désigne par `volumeName`. Le heredoc est ouvert par `EOF` sans
apostrophes, pour que le shell remplace `$PV`.

```bash
kubectl apply -n demo-sto -f - <<EOF
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: retour
spec:
  storageClassName: standard
  volumeName: $PV
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
EOF
```

Laisse cinq secondes au contrôleur, puis regarde le claim et ses événements.

```bash
sleep 5
kubectl -n demo-sto get pvc retour
kubectl -n demo-sto get events --field-selector involvedObject.name=retour -o custom-columns=REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=retour` : ne garde que les événements du claim `retour`.

```console
NAME     STATUS    VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
retour   Pending   pvc-cb639422-d59f-4100-a91d-47deac1a1a1a   0                         standard       <unset>                 5s
REASON          MESSAGE
FailedBinding   volume "pvc-cb639422-d59f-4100-a91d-47deac1a1a1a" already bound to a different claim.
```

Le PV se souvient de l'ancien claim. Retire cette référence, attends une vingtaine de
secondes, et regarde de nouveau.

```bash
kubectl patch pv $PV --type json -p '[{"op":"remove","path":"/spec/claimRef"}]'
```

- `--type json` : le correctif est une liste d'opérations JSON Patch, ici la suppression du
  champ `spec.claimRef`.

```bash
sleep 20
kubectl get pv -o custom-columns=PV:.metadata.name,POLITIQUE:.spec.persistentVolumeReclaimPolicy,STATUS:.status.phase,CLAIM:.spec.claimRef.name
```

```console
PV                                         POLITIQUE   STATUS   CLAIM
pvc-cb639422-d59f-4100-a91d-47deac1a1a1a   Retain      Bound    retour
```

Le PV est lié au nouveau claim. Vérifie que la donnée est revenue avec lui.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: app2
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
      claimName: retour
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app2 --timeout=90s
kubectl -n demo-sto exec app2 -- cat /data/compta.txt
```

```console
pod/app2 created
pod/app2 condition met
facture-2026
```

Le nettoyage montre le prix de `Retain` : rien ne se supprime tout seul. Il faut supprimer
le PV à la main, puis le stockage réel, ici un répertoire du nœud noté dans l'affinité du
PV. Lors du relevé, c'était `kubebank-worker2` ; chez toi, ce peut être un autre worker.

```bash
NOEUD=$(kubectl get pv $PV -o jsonpath='{.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]}')
kubectl delete namespace demo-sto
kubectl delete pv $PV
docker exec $NOEUD ls /var/local-path-provisioner/
docker exec $NOEUD rm -rf /var/local-path-provisioner/${PV}_demo-sto_precieux
```

- `-o jsonpath='{.spec.nodeAffinity...}'` : n'affiche que le nom du nœud inscrit dans
  l'affinité du PV, rangé dans la variable `NOEUD` avant que le PV soit supprimé.
- `docker exec $NOEUD` : exécute la commande dans ce nœud, qui est un conteneur Docker avec
  kind.
- `-rf` : options de `rm`, qui supprime le répertoire et son contenu sans confirmation.

```console
namespace "demo-sto" deleted
persistentvolume "pvc-cb639422-d59f-4100-a91d-47deac1a1a1a" deleted
pvc-cb639422-d59f-4100-a91d-47deac1a1a1a_demo-sto_precieux
```

Le PV est supprimé, et le répertoire des données est encore sur le nœud : en `Retain`,
Kubernetes ne touche jamais au stockage réel.

## Idée reçue

« Avec `Retain`, je recrée le même PVC et je retrouve mes données. » Le nouveau claim a un
autre identifiant que celui noté dans le PV, donc il n'est pas lié au volume conservé. Avec
une classe dynamique, il reçoit même un volume neuf et vide, et l'application démarre sans
erreur sur une base de données vierge. La récupération demande toujours une action sur le
PV : retirer `claimRef`, puis désigner le PV depuis le claim.

## Relances probables

- **Comment protéger un volume déjà créé en `Delete` ?** En modifiant le PV, par
  `kubectl patch pv` sur `persistentVolumeReclaimPolicy`. Changer la StorageClass ne
  suffit pas, elle ne s'applique qu'aux volumes créés ensuite.
- **Que se passe-t-il si on supprime le PV avant le PVC, en `Delete` ?** Le stockage réel
  est tout de même supprimé. Un finalizer posé sur le PV garantit que l'objet ne disparaît
  qu'après la suppression du volume chez le fournisseur, quel que soit l'ordre des
  suppressions. Ce finalizer date de Kubernetes 1.31, et la garantie est stable depuis 1.33.
- **Supprimer un PVC utilisé par un Pod efface-t-il les données tout de suite ?** Non. Le
  claim reste `Terminating` tant qu'un Pod l'utilise, à cause d'un finalizer de
  protection. Le détail est dans [[sto-pvc-bloque]].
- **Que deviennent les PVC d'un StatefulSet supprimé ?** Ils restent par défaut, ce qui est
  une autre protection, décrite dans [[sto-statefulset-pvc]].

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#reclaiming — Persistent Volumes, section « Reclaiming » : les politiques `Retain`, `Delete` et `Recycle`, l'état « released » d'un PV conservé, les étapes de récupération manuelle et la dépréciation de `Recycle`.
- #link https://kubernetes.io/docs/concepts/storage/storage-classes/#reclaim-policy — Storage Classes, section « Reclaim policy » : un PV dynamique reçoit la politique de sa classe, qui vaut `Delete` par défaut.
- #link https://kubernetes.io/docs/tasks/administer-cluster/change-pv-reclaim-policy/ — Change the Reclaim Policy of a PersistentVolume : la commande `kubectl patch pv` qui passe un volume en `Retain`.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/persistent-volume-v1/ — Référence de l'API PersistentVolume : `Retain` est la valeur par défaut d'un PV créé à la main, `Delete` celle d'un PV provisionné dynamiquement.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#phase — Persistent Volumes, section « Phase » : les phases `Available`, `Bound`, `Released` et `Failed` d'un PV.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#persistentvolume-deletion-protection-finalizer — Persistent Volumes, section « PersistentVolume deletion protection finalizer » : le finalizer qui garantit la suppression du stockage réel avant celle du PV, quel que soit l'ordre de suppression du PV et du PVC.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates-removed/#HonorPVReclaimPolicy — Feature Gates (removed), « HonorPVReclaimPolicy » : la fonctionnalité est devenue stable en Kubernetes 1.33, et son option a ensuite été retirée puisqu'elle est toujours active.
