---
id: sto-ephemere-persistant
titre: "Quelle différence entre un volume éphémère et un volume persistant ? Que sont emptyDir et hostPath ?"
niveau: 1
tags: [volume, emptydir, hostpath]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais à quoi est liée la durée de vie d'une donnée : au conteneur, au
Pod, au nœud ou à rien de tout cela. La réponse qui l'inquiète confond le redémarrage d'un
conteneur avec la suppression d'un Pod, ou présente `hostPath` comme du stockage persistant.

## Réponse en 30 secondes

Un fichier écrit dans le système de fichiers d'un conteneur disparaît dès que ce conteneur
redémarre. Un volume est un répertoire monté dans le conteneur, et sa durée de vie dépend de
son type. Un volume éphémère vit autant que le Pod : `emptyDir` est un répertoire vide créé
quand le Pod arrive sur un nœud, il survit aux redémarrages des conteneurs et il est effacé
quand le Pod est supprimé. Un volume persistant existe en dehors de tout Pod : on le demande
par un PersistentVolumeClaim et il survit à la suppression du Pod. `hostPath` monte un
répertoire du nœud : la donnée reste sur ce nœud, mais elle ne suit pas le Pod s'il est
replacé ailleurs, et ce type ouvre le système de fichiers du nœud au conteneur.

## Comprendre

Dans le laboratoire, un Pod `brouillon` écrit deux fichiers : `/tmp/b.txt`, dans le système
de fichiers de son conteneur, et `/cache/a.txt`, dans un volume `emptyDir`. On tue le
processus du conteneur, et le kubelet le relance. Le fichier `b.txt` a disparu, le fichier
`a.txt` est toujours là. On supprime ensuite le Pod : cette fois `a.txt` disparaît aussi.
Trois durées de vie se cachent dans cette expérience, et la question porte sur elles.

```diagram
type: blocks
caption: Le conteneur écrit à quatre endroits. Chaque cadre franchi vers la droite allonge la vie de la donnée, du conteneur au Pod, puis au nœud, puis hors du nœud.
nodes:
  - {id: app, label: conteneur app, sub: "processus relancé", at: [2, 1], style: ext}
  - {id: couche, label: couche d'écriture, sub: "perdue au redémarrage", at: [1, 2], style: muted}
  - {id: empty, label: emptyDir, sub: "perdu avec le Pod", at: [2, 2], style: accent}
  - {id: host, label: hostPath, sub: "reste sur ce nœud", at: [3, 2]}
  - {id: pv, label: PersistentVolume, sub: "vit hors du Pod", at: [4, 2], style: store}
groups:
  - {label: "nœud du Pod", from: [1, 1], to: [3, 2]}
  - {label: "Pod brouillon", from: [1, 1], to: [2, 2]}
edges:
  - app -> couche: écrit /tmp
  - app -> empty: écrit /cache
  - app -> host: monte
  - app -> pv: monte via un PVC
```

La première durée de vie est celle du conteneur. Son système de fichiers est fait des
couches en lecture seule de l'image, surmontées d'une couche d'écriture qui lui est propre.
Quand le conteneur plante, le kubelet en démarre un nouveau à partir de l'image, donc avec
une couche d'écriture neuve. C'est pour cela que `b.txt` est perdu au premier redémarrage.

La deuxième est celle du Pod. Un volume est un répertoire que le kubelet prépare sur le
nœud avant de lancer les conteneurs, et qu'il monte dans chacun de ceux qui le demandent.
Pour un `emptyDir`, ce répertoire est créé vide sous `/var/lib/kubelet/pods/`, dans le
dossier du Pod. Il n'appartient à aucun conteneur, donc un redémarrage de conteneur ne le
touche pas, et deux conteneurs du même Pod peuvent s'y échanger des fichiers. Il est effacé
quand le Pod quitte le nœud, quelle qu'en soit la raison. Avec `medium: Memory`, le
répertoire est un tmpfs, un système de fichiers en mémoire vive, et ce qu'on y écrit compte
dans la limite mémoire du conteneur.

La troisième durée de vie ne dépend plus du Pod. Un volume persistant est un espace de
stockage décrit par un objet à part, le PersistentVolume, que le Pod réclame à travers un
PersistentVolumeClaim. Supprimer le Pod ne supprime ni l'un ni l'autre, et un nouveau Pod
qui cite le même claim retrouve les mêmes données. C'est le sujet de
[[sto-pv-pvc-storageclass]].

`hostPath` se place entre les deux. Il monte dans le conteneur un fichier ou un répertoire
du nœud, sans rien créer d'autre. La donnée survit donc au Pod, mais elle reste attachée à
une machine : un Pod recréé sur un autre nœud trouve un répertoire vide. La documentation
le déconseille pour une autre raison, la sécurité. Un `hostPath`, même monté en lecture
seule, donne au conteneur un accès direct aux fichiers du nœud, par exemple à la socket du
container runtime ou aux identifiants du kubelet. Ses usages légitimes sont ceux d'agents système,
comme un collecteur qui lit `/var/log` en lecture seule.

## Vérifie-le toi-même

Crée le Pod `brouillon`, avec un volume `emptyDir` monté sur `/cache`, et écris un fichier
dans le volume et un autre hors du volume.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: brouillon
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: cache
      mountPath: /cache
  volumes:
  - name: cache
    emptyDir: {}
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/brouillon --timeout=60s
kubectl -n demo-sto exec brouillon -- sh -c 'echo volume > /cache/a.txt; echo conteneur > /tmp/b.txt; ls /cache /tmp'
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : `kubectl wait` rend la main quand le Pod est prêt.
- `--timeout=60s` : il abandonne après soixante secondes.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `-c` : option de `sh`, qui exécute la chaîne de commandes placée entre apostrophes.

```console
/cache:
a.txt

/tmp:
b.txt
```

Tue maintenant le processus principal du conteneur. Avant de regarder, prédis lequel des
deux fichiers a survécu.

```bash
kubectl -n demo-sto exec brouillon -- kill 1
sleep 5
kubectl -n demo-sto get pod brouillon -o wide
kubectl -n demo-sto exec brouillon -- ls /cache /tmp
```

- `kill 1` : envoie le signal d'arrêt au processus numéro 1 du conteneur, ce qui le termine.
- `sleep 5` : attend cinq secondes, le temps que le kubelet relance le conteneur. Sans cette
  attente, la colonne `RESTARTS` vaut encore 0 et `exec` répond `container not found`.
- `-o wide` : ajoute des colonnes, dont le nœud qui exécute le Pod.

```console
NAME        READY   STATUS    RESTARTS     AGE   IP            NODE               NOMINATED NODE   READINESS GATES
brouillon   1/1     Running   1 (4s ago)   7s    10.244.1.25   kubebank-worker2   <none>           <none>
/cache:
a.txt

/tmp:
```

La colonne `RESTARTS` vaut 1 : c'est le même Pod, avec un conteneur neuf. Le fichier du
volume est resté, celui du conteneur est perdu. Regarde où vit le volume sur le nœud, puis
supprime le Pod et regarde de nouveau. Le nœud est celui de la colonne `NODE`, que la
première commande relève pour toi.

```bash
NODE=$(kubectl -n demo-sto get pod brouillon -o jsonpath='{.spec.nodeName}')
POD_UID=$(kubectl -n demo-sto get pod brouillon -o jsonpath='{.metadata.uid}')
docker exec $NODE ls /var/lib/kubelet/pods/$POD_UID/volumes/kubernetes.io~empty-dir/cache
kubectl -n demo-sto delete pod brouillon --grace-period=1
docker exec $NODE ls /var/lib/kubelet/pods/$POD_UID/volumes/kubernetes.io~empty-dir/cache
```

- `-o jsonpath='{.spec.nodeName}'` : n'affiche que le nom du nœud qui exécute le Pod.
- `-o jsonpath='{.metadata.uid}'` : n'affiche que l'identifiant unique du Pod, qui nomme
  son dossier sur le nœud.
- `docker exec $NODE` : exécute la commande dans ce nœud, qui est un conteneur Docker avec
  kind.
- `--grace-period=1` : laisse une seconde au conteneur pour s'arrêter, au lieu de trente.

```console
a.txt
pod "brouillon" deleted from demo-sto namespace
ls: cannot access '/var/lib/kubelet/pods/cafdabf9-6ed4-4eea-aa14-5ce19c5b25b2/volumes/kubernetes.io~empty-dir/cache': No such file or directory
```

Le kubelet a effacé le répertoire avec le Pod. Passe à `hostPath` : un Pod placé sur
`kubebank-worker` écrit un fichier dans un répertoire du nœud, puis il est supprimé.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: colle-au-noeud
spec:
  nodeSelector:
    kubernetes.io/hostname: kubebank-worker
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: data
      mountPath: /data
  volumes:
  - name: data
    hostPath:
      path: /var/lib/demo-sto
      type: DirectoryOrCreate
EOF
kubectl -n demo-sto wait --for=condition=Ready pod/colle-au-noeud --timeout=60s
kubectl -n demo-sto exec colle-au-noeud -- sh -c 'echo bonjour > /data/c.txt; ls /data'
kubectl -n demo-sto delete pod colle-au-noeud --grace-period=1
```

```console
pod/colle-au-noeud created
pod/colle-au-noeud condition met
c.txt
pod "colle-au-noeud" deleted from demo-sto namespace
```

Recrée le même Pod en remplaçant `kubebank-worker` par `kubebank-worker2` dans le
`nodeSelector`, attends qu'il soit prêt, puis liste le répertoire depuis le Pod et depuis
le premier nœud.

```bash
kubectl -n demo-sto exec colle-au-noeud -- ls -A /data
docker exec kubebank-worker ls /var/lib/demo-sto
```

- `-A` : option de `ls`, qui montre aussi les fichiers cachés, pour prouver que le
  répertoire est vide.

```console
c.txt
```

La première commande n'affiche rien : sur `kubebank-worker2`, le répertoire vient d'être
créé vide. La seule ligne de sortie vient de la seconde commande. Le fichier a survécu au
Pod, mais il est resté sur `kubebank-worker`. Nettoie les deux nœuds et le namespace.

```bash
kubectl delete namespace demo-sto
docker exec kubebank-worker rm -rf /var/lib/demo-sto
docker exec kubebank-worker2 rm -rf /var/lib/demo-sto
```

- `-rf` : options de `rm`, qui supprime le répertoire et son contenu sans demander de
  confirmation.

## Idée reçue

« Un `emptyDir` est perdu dès que le conteneur redémarre. » C'est la couche d'écriture du
conteneur qui est perdue. La documentation le dit en toutes lettres : un conteneur qui
plante ne retire pas le Pod du nœud, donc les données d'un `emptyDir` survivent au
plantage. Elles ne sont perdues que lorsque le Pod lui-même quitte le nœud : suppression,
éviction, ou remplacement par un Deployment lors d'une mise à jour.

## Relances probables

- **À quoi sert un `emptyDir` si ses données sont perdues avec le Pod ?** À ce qui n'a de
  valeur que pendant la vie du Pod : un espace de travail pour un tri sur disque, un cache,
  des fichiers qu'un conteneur prépare pour un autre conteneur du même Pod.
- **Un `emptyDir` peut-il remplir le disque du nœud ?** Oui, il consomme le stockage
  éphémère du nœud. Le champ `sizeLimit` plafonne sa capacité, et un Pod qui dépasse sa
  limite de stockage éphémère est marqué pour éviction par le kubelet.
- **Comment obtenir un stockage qui suit le Pod d'un nœud à l'autre ?** Avec un
  PersistentVolumeClaim, adossé à un stockage réseau ou à un disque que le cluster peut
  rattacher à un autre nœud. Voir [[sto-pv-pvc-storageclass]].
- **Les volumes `configMap` et `secret` sont-ils éphémères ?** Oui. Ils partagent le cycle
  de vie du Pod, comme `emptyDir`, et sont montés en lecture seule.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/volumes/#how-volumes-work — Volumes, section « How volumes work » : un volume éphémère a la durée de vie du Pod, un volume persistant lui survit, et dans tous les cas les données d'un volume survivent au redémarrage d'un conteneur.
- #link https://kubernetes.io/docs/reference/storage/volume-types/#emptydir — Volume Types, section « emptyDir » : créé quand le Pod est attribué à un nœud, effacé quand le Pod quitte le nœud, conservé quand un conteneur plante ; `medium: Memory` monte un tmpfs compté dans la limite mémoire.
- #link https://kubernetes.io/docs/reference/storage/volume-types/#hostpath — Volume Types, section « hostPath » : monte un fichier ou un répertoire du nœud, avec l'avertissement de sécurité et la liste des valeurs de `type`.
- #link https://kubernetes.io/docs/concepts/storage/ephemeral-storage/#resource-emphemeralstorage-consumption — Local ephemeral storage, section « Ephemeral storage consumption management » : les volumes `emptyDir` comptent dans le stockage éphémère du Pod, et le kubelet marque pour éviction un Pod qui dépasse sa limite.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/ — Persistent Volumes : un PersistentVolume a un cycle de vie indépendant de tout Pod qui l'utilise.
