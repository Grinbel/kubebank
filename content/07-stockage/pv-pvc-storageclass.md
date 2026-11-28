---
id: sto-pv-pvc-storageclass
titre: "À quoi servent un PersistentVolume, un PersistentVolumeClaim et une StorageClass ?"
niveau: 1
tags: [pv, pvc, storageclass]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre pourquoi il y a trois objets et non un seul : qui écrit chacun, et
ce que chacun cache aux autres. La réponse qui l'inquiète récite trois définitions sans
dire que le Pod ne connaît que le claim.

## Réponse en 30 secondes

Un PersistentVolume, ou PV, représente un espace de stockage réel : un disque, un partage
NFS, un répertoire. C'est un objet du cluster, hors de tout namespace, qui décrit où est le
stockage et comment le monter. Un PersistentVolumeClaim, ou PVC, est la demande d'un
utilisateur : une taille et un mode d'accès, dans un namespace. Kubernetes lie chaque PVC à
un seul PV, et le Pod ne cite que le PVC. Une StorageClass décrit une catégorie de stockage
et nomme le programme, le provisioner, qui fabrique un PV à la demande quand un PVC arrive.
Les trois objets séparent les rôles : l'administrateur définit les classes, le développeur
réclame de l'espace, et le Pod ignore tout du stockage réel.

## Comprendre

Dans le laboratoire, tu crées un PVC `donnees` de 1 Gi sans rien dire d'autre. Quelques
secondes après le démarrage du Pod qui l'utilise, un PV nommé
`pvc-142df0f0-7103-4ced-aeb8-c627e208a7ca` existe, lié au claim, et ses données vivent dans
un répertoire du nœud `kubebank-worker2`. Tu n'as écrit ni le PV ni le chemin. Le schéma
montre qui a fait quoi.

```diagram
type: blocks
caption: Le Pod ne connaît que le PVC. La StorageClass désigne le provisioner qui fabrique le PV, et le PV décrit le stockage réel.
nodes:
  - {id: pod, label: Pod app, sub: "claimName: donnees", at: [1, 1]}
  - {id: pvc, label: PVC donnees, sub: "1Gi, RWO", at: [2, 1], style: accent}
  - {id: pv, label: PersistentVolume, sub: "pvc-142df0f0…", at: [3, 1]}
  - {id: disk, label: répertoire, sub: "sur kubebank-worker2", at: [4, 1], style: store}
  - {id: sc, label: StorageClass standard, sub: "classe par défaut", at: [2, 2]}
  - {id: prov, label: provisioner, sub: "rancher.io/local-path", at: [3, 2], style: ext}
groups:
  - {label: "namespace demo-sto", from: [1, 1], to: [2, 1]}
edges:
  - pod -> pvc: utilise
  - pvc <-> pv: liés un à un
  - pv -> disk: décrit
  - pvc -> sc: classe
  - sc -> prov: désigne
  - prov -> pv: crée
```

Le PV est la fiche du stockage réel. Il porte une capacité, des modes d'accès, et une
source qui dépend de la technologie : ici un chemin sur un nœud, ailleurs l'identifiant
d'un disque chez un fournisseur de cloud. C'est une ressource du cluster au même titre
qu'un nœud, donc il n'appartient à aucun namespace, et son cycle de vie ne dépend d'aucun
Pod.

Le PVC est la demande. Il vit dans un namespace, à côté des Pods qui s'en servent, et il
dit seulement ce dont l'application a besoin : une taille minimale et un mode d'accès. La
documentation fait le parallèle avec le Pod : un Pod consomme les ressources d'un nœud, un
PVC consomme celles d'un PV. Une boucle du control plane cherche un PV qui convient et lie
les deux. Ce lien est exclusif : un PV ne sert qu'un seul PVC, et il est inscrit des deux
côtés, dans `spec.volumeName` du PVC et dans `spec.claimRef` du PV.

Le Pod, lui, cite le nom du PVC dans `spec.volumes` et rien d'autre. Le même manifeste de
Pod fonctionne donc sur un cluster de laboratoire et chez un fournisseur de cloud : seul
change ce qu'il y a derrière le claim.

La StorageClass répond à la question « qui crée le PV ? ». Sans elle, un administrateur
doit créer les PV à la main, à l'avance. Avec elle, il décrit une catégorie de stockage et
son champ `provisioner` nomme le programme qui fabriquera un PV sur mesure pour chaque PVC
de cette classe. C'est le provisionnement dynamique, détaillé dans
[[sto-statique-dynamique]]. La classe porte aussi des `parameters` propres au provisioner,
par exemple un type de disque, et la politique appliquée au volume quand le claim
disparaît, sujet de [[sto-reclaim-policy]].

Un PVC qui ne nomme aucune classe reçoit la classe par défaut du cluster, celle qui porte
l'annotation `storageclass.kubernetes.io/is-default-class`. Dans le laboratoire c'est
`standard`, et c'est pour cela qu'un claim qui ne donne qu'une taille et un mode d'accès a suffi.

## Vérifie-le toi-même

Regarde d'abord les classes du cluster, puis crée le claim et observe son état.

```bash
kubectl get storageclass
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: donnees
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 1Gi
EOF
kubectl -n demo-sto get pvc donnees
```

- `-n demo-sto` : le namespace du claim. Un PVC appartient toujours à un namespace.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
NAME                 PROVISIONER             RECLAIMPOLICY   VOLUMEBINDINGMODE      ALLOWVOLUMEEXPANSION   AGE
standard (default)   rancher.io/local-path   Delete          WaitForFirstConsumer   false                  44m
persistentvolumeclaim/donnees created
NAME      STATUS    VOLUME   CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
donnees   Pending                                      standard       <unset>                 3s
```

Le claim a reçu la classe `standard` sans l'avoir demandée. Il reste `Pending` parce que
cette classe attend qu'un Pod utilise le claim avant de créer le volume, comportement
expliqué dans [[sto-wait-for-first-consumer]]. Crée ce Pod, écris un fichier, puis regarde
le claim et la liste des PV.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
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
      claimName: donnees
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app --timeout=90s
kubectl -n demo-sto get pvc donnees
kubectl get pv
kubectl -n demo-sto exec app -- sh -c 'echo "ecrit par le premier Pod" > /data/note.txt'
```

- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=90s` : il abandonne après quatre-vingt-dix secondes.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `-c` : option de `sh`, qui exécute la chaîne placée entre apostrophes.

```console
pod/app created
pod/app condition met
NAME      STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
donnees   Bound    pvc-142df0f0-7103-4ced-aeb8-c627e208a7ca   1Gi        RWO            standard       <unset>                 13s
NAME                                       CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM              STORAGECLASS   VOLUMEATTRIBUTESCLASS   REASON   AGE
pvc-142df0f0-7103-4ced-aeb8-c627e208a7ca   1Gi        RWO            Delete           Bound    demo-sto/donnees   standard       <unset>                          1s
```

Le PV a une seconde d'existence : le provisioner vient de le créer pour ce claim. La
commande `kubectl get pv` ne prend pas de namespace, et sa colonne `CLAIM` donne le
namespace et le nom du claim lié. Supprime maintenant le Pod, lance-en un autre sur le
même claim et relis le fichier. Prédis d'abord le résultat.

```bash
kubectl -n demo-sto delete pod app --grace-period=1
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
      claimName: donnees
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/app2 --timeout=90s
kubectl -n demo-sto exec app2 -- cat /data/note.txt
```

- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.

```console
pod "app" deleted from demo-sto namespace
pod/app2 created
pod/app2 condition met
ecrit par le premier Pod
```

Le second Pod lit ce que le premier a écrit : la donnée appartient au claim, pas au Pod.
Regarde enfin ce que le PV sait et que le Pod ignore.

```bash
kubectl get pv -o custom-columns='PV:.metadata.name,CLAIM:.spec.claimRef.name,CLASSE:.spec.storageClassName,CHEMIN:.spec.hostPath.path,NOEUD:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]'
```

- `-o custom-columns=...` : n'affiche que les champs demandés du PV : son nom, le claim
  auquel il est lié, sa classe, le chemin du stockage réel et le nœud où ce chemin existe.

```console
PV                                         CLAIM     CLASSE     CHEMIN                                                                                  NOEUD
pvc-142df0f0-7103-4ced-aeb8-c627e208a7ca   donnees   standard   /var/local-path-provisioner/pvc-142df0f0-7103-4ced-aeb8-c627e208a7ca_demo-sto_donnees   kubebank-worker2
```

Le provisioner du laboratoire range chaque volume dans un répertoire d'un nœud. Un
provisioner de cloud aurait écrit à la place l'identifiant d'un disque réseau, et ni le
claim ni le Pod n'auraient changé. Nettoie.

```bash
kubectl delete namespace demo-sto
```

## Idée reçue

« Le PVC, c'est le disque. » Le PVC est une demande, et supprimer une demande ne dit rien
de ce qui arrive au disque. Le stockage réel est décrit par le PV, et c'est la politique
de récupération du PV qui décide si les données sont effacées ou conservées quand le claim
disparaît. Confondre les deux mène soit à perdre des données en supprimant un namespace,
soit à payer des disques orphelins pendant des mois.

## Relances probables

- **Un PVC peut-il utiliser un PV d'un autre namespace ?** La question est mal posée : un
  PV n'a pas de namespace. En revanche un PV lié à un claim ne peut plus servir à aucun
  autre claim, et un Pod ne peut citer qu'un PVC de son propre namespace.
- **Que se passe-t-il si un PVC demande 5 Gi et que seul un PV de 10 Gi existe ?** Le PVC
  peut être lié à ce PV : l'utilisateur obtient au moins ce qu'il demande, parfois plus.
  Le surplus est perdu pour les autres, puisque le lien est exclusif.
- **Comment un PVC choisit-il sa classe ?** Par le champ `storageClassName`. S'il est
  absent, la classe par défaut s'applique. S'il vaut la chaîne vide, le claim refuse toute
  classe et ne peut se lier qu'à un PV sans classe.
- **Que devient le volume quand je supprime le claim ?** Cela dépend de la politique de
  récupération du PV, voir [[sto-reclaim-policy]].

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#introduction — Persistent Volumes, section « Introduction » : le PV est une ressource du cluster au cycle de vie indépendant des Pods, le PVC est une demande de stockage, et le parallèle entre Pod et nœud, PVC et PV.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#binding — Persistent Volumes, section « Binding » : la boucle qui lie un PVC à un PV, le lien un à un par `claimRef`, et le PV qui peut dépasser la taille demandée.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#claims-as-volumes — Persistent Volumes, section « Claims As Volumes » : le Pod cite le claim, qui doit être dans le même namespace que lui.
- #link https://kubernetes.io/docs/concepts/storage/storage-classes/ — Storage Classes : les champs `provisioner`, `parameters` et `reclaimPolicy` d'une classe.
- #link https://kubernetes.io/docs/concepts/storage/storage-classes/#default-storageclass — Storage Classes, section « Default StorageClass » : un PVC sans `storageClassName` reçoit la classe marquée par l'annotation `storageclass.kubernetes.io/is-default-class`.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#class-1 — Persistent Volumes, section « Class » des claims : un PVC dont `storageClassName` vaut la chaîne vide ne se lie qu'à un PV sans classe.
