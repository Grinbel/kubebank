---
id: sto-fsgroup-selinux
titre: "Un Pod met plusieurs minutes à monter son volume, ou n'a pas le droit d'y écrire : quel rôle jouent fsGroup et SELinux ?"
niveau: 5
tags: [fsgroup, selinux, securitycontext, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a déjà vu un Pod rester en `ContainerCreating` sans erreur,
sur un volume de plusieurs millions de fichiers. Il attend le mécanisme exact : qui change
quoi sur le volume, à quel moment, et comment l'éviter. La réponse qui l'inquiète est « on
lance le conteneur en root », qui contourne le problème en sacrifiant la sécurité.

## Réponse en 30 secondes

Un conteneur qui ne tourne pas en root ne peut pas écrire dans un volume neuf, qui
appartient à root. `fsGroup`, dans le `securityContext` du Pod, règle cela : au montage, le
kubelet donne le volume à ce groupe, fichier par fichier, et ajoute ce groupe aux processus
du Pod. Le coût est un parcours complet du volume à chaque montage.
`fsGroupChangePolicy: OnRootMismatch` le supprime quand la racine du volume a déjà le bon
propriétaire. SELinux pose le même problème avec ses étiquettes : le container
runtime réétiquette chaque fichier, sauf si le volume peut être monté avec l'option
`context`, qui applique l'étiquette d'un coup. Ce montage est le comportement par défaut
depuis Kubernetes 1.37, et il interdit à deux Pods d'étiquettes différentes de partager un
volume sur un nœud.

## Comprendre

Dans le laboratoire, un volume contient 500 000 fichiers créés par root. Un Pod `lent`
tourne avec l'utilisateur 1000 et déclare `fsGroup: 2000`. Entre le moment où le pilote
monte le volume et celui où le conteneur démarre, il s'écoule environ sept secondes sur la
machine qui a servi à écrire ce livre. Un Pod `rapide`, identique à une ligne près,
démarre dans la même seconde que son montage. Entre les deux, la seule différence est
`fsGroupChangePolicy: OnRootMismatch`.

Le point de départ est un problème de permissions Unix. Un volume fraîchement créé a une
racine qui appartient à l'utilisateur 0 et au groupe 0, avec les droits `rwxr-xr-x`. Un
processus qui tourne sous l'utilisateur 1000 n'y a aucun droit d'écriture. Kubernetes
règle cela par un groupe plutôt que par un utilisateur.

`fsGroup` fait deux choses. Il ajoute le groupe indiqué aux groupes supplémentaires de
tous les processus du Pod. Et pour les volumes qui le permettent, le kubelet modifie le
volume avant de le montrer aux conteneurs : chaque fichier et répertoire passe au groupe
`fsGroup`, reçoit les droits de lecture et d'écriture pour le groupe, et les répertoires
reçoivent le bit setgid, qui fait hériter les nouveaux fichiers du même groupe. Le
processus écrit donc grâce à son appartenance au groupe, quel que soit son utilisateur.

Le coût vient du mot « chaque ». Par défaut, la politique vaut `Always` : le kubelet
parcourt tout le volume à chaque montage, même si rien n'a changé depuis la veille. Le
temps dépend du nombre de fichiers, pas de leur taille. Pendant ce parcours le Pod reste en
`ContainerCreating`, et dans l'expérience aucun événement ne le signale. `OnRootMismatch`
compare seulement la racine du volume à ce qui est attendu : si le groupe et les droits
sont bons, le parcours est sauté. Le premier montage reste lent, les suivants sont
immédiats.

Tous les volumes ne sont pas concernés. Pour un volume CSI, c'est le champ `fsGroupPolicy`
de l'objet CSIDriver qui décide : `File` autorise toujours le kubelet à appliquer
`fsGroup`, `None` l'interdit, et la valeur par défaut `ReadWriteOnceWithFSType` ne
l'applique que si le volume a un type de système de fichiers et un mode d'accès
`ReadWriteOnce`. Certains pilotes font mieux : ils annoncent la capacité
`VOLUME_MOUNT_GROUP`, et montent eux-mêmes le volume avec le bon groupe. Le kubelet ne
parcourt alors rien, et `fsGroupChangePolicy` est sans effet.

SELinux reproduit la même histoire un étage plus bas. Le laboratoire ne permet pas de le
montrer, faute de SELinux sur ses nœuds : ce paragraphe et le suivant résument la
documentation. Sur un nœud où SELinux est actif, chaque fichier porte une étiquette, et le
conteneur ne peut lire que les fichiers étiquetés pour lui. Historiquement, le container runtime réétiquette récursivement tous
les fichiers des volumes du Pod, avec le même coût que le parcours de `fsGroup`. Le
remède est de monter le volume avec l'option `-o context=<étiquette>` : le noyau présente
alors tous les fichiers sous cette étiquette, en temps constant. Il faut pour cela que le
Pod utilise un PVC, qu'il déclare au moins un niveau dans `seLinuxOptions`, qu'il ne
demande pas `seLinuxChangePolicy: Recursive`, et que le pilote annonce `seLinuxMount: true`
dans son CSIDriver. Ce montage s'applique à tous les volumes éligibles depuis
Kubernetes 1.37.

Il a un revers. Un volume monté avec une étiquette ne peut pas l'être avec une autre sur
le même nœud. Deux Pods d'étiquettes différentes qui partageaient un volume, par exemple
un Pod privilégié et un Pod ordinaire, ne peuvent plus tourner ensemble sur un nœud : le
second reste en `ContainerCreating`. Le champ `seLinuxChangePolicy: Recursive` du Pod
ramène l'ancien comportement pour ce cas.

## Vérifie-le toi-même

L'expérience demande le pilote de démonstration et la classe `sto-csi` installés dans
[[sto-csi-architecture]]. Elle ne couvre que `fsGroup` : les nœuds du laboratoire n'ont
pas SELinux, et l'annonce du projet précise que le kubelet et le container runtime ne
font alors rien pour SELinux.

Crée un volume et remplis-le de 500 000 fichiers vides, en root.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: gros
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
  name: remplissage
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
      claimName: gros
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/remplissage --timeout=120s
kubectl -n demo-sto exec remplissage -- sh -c 'cd /data && for d in 1 2 3 4 5; do mkdir d$d && (cd d$d && seq 1 100000 | xargs touch); done; ls -ldn /data /data/d1/1'
kubectl -n demo-sto delete pod remplissage --grace-period=1
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=120s` : il abandonne après deux minutes.
- `--` : ce qui suit est la commande lancée dans le conteneur ; `-c` fait exécuter par `sh`
  la chaîne placée entre apostrophes, qui crée cinq répertoires de 100 000 fichiers.
- `-ldn` : options de `ls`, qui décrit le répertoire lui-même et non son contenu, au format
  long, avec les identifiants numériques d'utilisateur et de groupe.
- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.

```console
drwxr-xr-x    7 0        0             4096 Nov 27 21:53 /data
-rw-r--r--    1 0        0                0 Nov 27 21:53 /data/d1/1
```

Tout appartient à l'utilisateur 0 et au groupe 0. Lance maintenant un Pod qui tourne sous
l'utilisateur 1000 avec `fsGroup: 2000`, et regarde ce que le volume est devenu.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: lent
spec:
  securityContext:
    runAsUser: 1000
    runAsGroup: 3000
    fsGroup: 2000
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
      claimName: gros
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/lent --timeout=600s
kubectl -n demo-sto exec lent -- sh -c 'id; ls -ldn /data /data/d1/1; touch /data/nouveau; ls -ln /data/nouveau'
```

- `--timeout=600s` : dix minutes, parce que le montage peut être long.
- `-ln` : options de `ls`, format long avec identifiants numériques.

```console
uid=1000(user-defined-in-image) gid=3000 groups=2000,3000,50000(group-defined-in-image)
drwxrwsr-x    7 0        2000          4096 Nov 27 21:53 /data
-rw-rw-r--    1 0        2000             0 Nov 27 21:53 /data/d1/1
-rw-r--r--    1 1000     2000             0 Nov 27 21:54 /data/nouveau
```

Le processus appartient au groupe 2000. La racine et les fichiers sont passés au groupe
2000, avec l'écriture pour le groupe, et le `s` de `drwxrwsr-x` est le bit setgid : le
fichier `nouveau`, créé par l'utilisateur 1000, hérite du groupe 2000. Mesure le prix de ce
changement, entre l'appel de montage reçu par le pilote et le démarrage du conteneur.

```bash
kubectl -n demo-sto-csi logs csi-hostpathplugin-0 -c hostpath --since=2m | grep 'GRPC call: /csi.v1.Node/NodePublishVolume' | tail -1
kubectl -n demo-sto get pod lent -o jsonpath='{.status.containerStatuses[0].state.running.startedAt}{"\n"}'
```

- `-n demo-sto-csi` : le namespace du pilote ; `-c hostpath` lit le journal du conteneur du
  pilote.
- `--since=2m` : ne garde que les deux dernières minutes du journal.
- `tail -1` : n'affiche que la dernière ligne, donc le dernier appel de montage.
- `-o jsonpath='...'` : n'affiche que l'heure de démarrage du conteneur.

```console
I1127 21:54:03.300182       1 server.go:98] GRPC call: /csi.v1.Node/NodePublishVolume
2026-11-27T21:54:10Z
```

Le pilote a fini son travail à 21:54:03, le conteneur démarre à 21:54:10. Ces sept
secondes d'écart sont le parcours des 500 000 fichiers par le kubelet ; la durée exacte
dépend de ta machine, l'ordre de grandeur reste. Supprime ce Pod et lance le même avec
`OnRootMismatch`. Prédis l'écart.

```bash
kubectl -n demo-sto delete pod lent --grace-period=1
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: rapide
spec:
  securityContext:
    runAsUser: 1000
    runAsGroup: 3000
    fsGroup: 2000
    fsGroupChangePolicy: OnRootMismatch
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
      claimName: gros
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/rapide --timeout=600s
kubectl -n demo-sto-csi logs csi-hostpathplugin-0 -c hostpath --since=2m | grep 'GRPC call: /csi.v1.Node/NodePublishVolume' | tail -1
kubectl -n demo-sto get pod rapide -o jsonpath='{.status.containerStatuses[0].state.running.startedAt}{"\n"}'
```

```console
I1127 21:54:23.519776       1 server.go:98] GRPC call: /csi.v1.Node/NodePublishVolume
2026-11-27T21:54:23Z
```

Montage et démarrage dans la même seconde : la racine du volume avait déjà le bon groupe,
le kubelet n'a rien parcouru. Pour vérifier que `Always` reparcourt même un volume déjà
correct, supprime `rapide`, recrée le Pod `lent` avec son manifeste d'origine, attends
qu'il soit prêt et relance les deux commandes de mesure en remplaçant `rapide` par `lent`.

```console
I1127 21:54:33.680479       1 server.go:98] GRPC call: /csi.v1.Node/NodePublishVolume
2026-11-27T21:54:39Z
```

Plus de cinq secondes encore, pour ne rien changer. Regarde enfin pourquoi le kubelet
applique `fsGroup` à ce pilote, puis nettoie.

```bash
kubectl get csidriver hostpath.csi.k8s.io -o jsonpath='{.spec.fsGroupPolicy}{"\n"}'
kubectl delete namespace demo-sto
```

```console
File
namespace "demo-sto" deleted
```

## Idée reçue

« `fsGroup` ne coûte rien, c'est une ligne de configuration. » C'est une ligne qui
déclenche, à chaque démarrage du Pod, un changement de propriétaire sur chaque fichier du
volume. Sur un volume de quelques fichiers, personne ne le voit. Sur le volume d'une base
de données ou d'un dépôt d'artefacts, le Pod met des minutes à démarrer après chaque
redémarrage, et l'incident est attribué à tort au stockage ou au nœud.

## Relances probables

- **`OnRootMismatch` est-il toujours sûr ?** Il suppose que la racine reflète l'état du
  volume entier. Si des fichiers ont été créés avec un autre groupe par un autre moyen,
  une restauration de sauvegarde par exemple, la racine peut être correcte et des fichiers
  inaccessibles. Il faut alors corriger les permissions une fois, à la main ou par un
  montage en `Always`.
- **Pourquoi mon volume NFS ignore-t-il `fsGroup` ?** Parce que l'application de `fsGroup`
  dépend du pilote. Avec la politique par défaut d'un CSIDriver, elle exige un type de
  système de fichiers déclaré et le mode `ReadWriteOnce`, ce qu'un partage en `ReadWriteMany`
  ne remplit pas. Le pilote peut déclarer `fsGroupPolicy: File`, ou gérer le groupe
  lui-même au montage.
- **Qu'est-ce qui a changé pour SELinux en 1.37 ?** Le montage avec l'option `context`
  n'est plus réservé aux volumes `ReadWriteOncePod`, il vaut pour tous les volumes
  éligibles. Avant de migrer, la documentation recommande d'activer le contrôleur
  `SELinuxWarningController`, qui signale les Pods partageant un volume avec des étiquettes
  différentes.
- **Les volumes `secret` et `configMap` sont-ils concernés ?** `fsGroupChangePolicy` n'a
  aucun effet sur eux ni sur `emptyDir`. Pour SELinux, la documentation précise que
  `secret`, `configMap` et `projected` sont toujours réétiquetés récursivement.

## Ce qui distingue une réponse senior

Une réponse senior part du symptôme et le mesure. Un Pod qui reste en `ContainerCreating`
sur un gros volume : elle compare l'heure du montage par le pilote et celle du démarrage
du conteneur, comme dans l'expérience, avant d'accuser le stockage.
Elle sait que le remède dépend de l'étage : `OnRootMismatch` pour le kubelet, un pilote
qui monte avec le bon groupe pour ne plus rien parcourir, le montage `context` pour
SELinux. Elle connaît aussi le prix de chaque remède : `OnRootMismatch` fait confiance à
la racine, et le montage SELinux casse le partage d'un volume entre Pods d'étiquettes
différentes, ce qui se prépare avant une montée de version vers 1.37 et non après. Elle
refuse enfin le faux remède, lancer le conteneur en root, qui supprime la question des
permissions en supprimant la protection.

## Sources

- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#set-the-security-context-for-a-pod — Configure a Security Context for a Pod or Container, section « Set the security context for a Pod » : `fsGroup` ajoute un groupe supplémentaire aux processus, et le volume ainsi que les fichiers qu'on y crée appartiennent à ce groupe.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#configure-volume-permission-and-ownership-change-policy-for-pods — même page, section « Configure volume permission and ownership change policy for Pods » : le changement récursif par défaut, sa lenteur sur les gros volumes, les valeurs `OnRootMismatch` et `Always`, et l'absence d'effet sur `secret`, `configMap` et `emptyDir`.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#delegating-volume-permission-and-ownership-change-to-csi-driver — même page, section « Delegating volume permission and ownership change to CSI driver » : un pilote qui annonce `VOLUME_MOUNT_GROUP` applique lui-même le groupe, et `fsGroupChangePolicy` est alors sans effet.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/ — Référence de l'API Pod : `fsGroup` donne le volume au groupe, pose le bit setgid et ajoute les droits `rw-rw----` ; `fsGroupChangePolicy` vaut `Always` par défaut.
- #link https://github.com/kubernetes-csi/docs/blob/master/book/src/support-fsgroup.md — Documentation Kubernetes CSI, « CSI Driver fsGroup Support » : les trois valeurs de `fsGroupPolicy`, `None`, `File` et `ReadWriteOnceWithFSType`.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/security-context/#efficient-selinux-volume-relabeling — même page, section « Efficient SELinux volume relabeling » : les conditions du montage avec `-o context`, le réétiquetage récursif par le container runtime sinon, le conflit entre Pods d'étiquettes différentes, `seLinuxChangePolicy: Recursive`, le contrôleur d'avertissement et l'état des feature gates, dont `SELinuxMount` stable en 1.37.
- #link https://kubernetes.io/blog/2026/04/22/breaking-changes-in-selinux-volume-labeling/ — SELinux Volume Label Changes goes GA (and likely implications in v1.37) : le réétiquetage récursif historique et son coût, le montage en temps constant, et le fait que rien ne change sur les nœuds sans SELinux.
