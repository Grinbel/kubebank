---
id: pod-partage
titre: "Comment deux conteneurs d'un même Pod partagent-ils des fichiers et des processus ?"
niveau: 3
tags: [pod, emptydir, volumes, namespaces]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais ce que les conteneurs d'un Pod ne partagent pas par défaut, et
quels champs ouvrent le partage. La réponse qui l'inquiète suppose que deux conteneurs
du même Pod voient les mêmes fichiers, ou ignore ce que le partage des processus expose.

## Réponse en 30 secondes

Par défaut, les conteneurs d'un Pod partagent le réseau, mais chacun a son système de
fichiers et son arbre de processus. Pour partager des fichiers, je déclare un volume dans
le Pod, le plus souvent un `emptyDir`, et je le monte dans chaque conteneur, au chemin que
je veux. Un `emptyDir` est un dossier vide créé sur le nœud quand le Pod y arrive : il
survit au redémarrage d'un conteneur et disparaît avec le Pod. Pour partager les
processus, je mets `shareProcessNamespace: true` : tous les conteneurs voient alors les
processus des autres et peuvent leur envoyer des signaux. C'est utile pour déboguer ou
piloter un voisin, mais cela expose aussi ses variables d'environnement et ses fichiers.

## Comprendre

Dans le laboratoire, le Pod `atelier` a deux conteneurs, `web` et `outil`, et un volume
`emptyDir` nommé `donnees`. `outil` écrit `bonjour` dans `/partage/message`, et `web` lit
le même contenu dans `/srv/message`. En revanche, le fichier `/tmp/prive` que `web` crée
dans son propre système de fichiers reste introuvable depuis `outil`. Le premier fichier
est dans le volume, le second est dans la couche d'écriture du conteneur.

```diagram
type: blocks
caption: Le volume est le même dossier monté à deux chemins différents. Le système de fichiers de chaque conteneur reste privé, et le namespace PID n'est commun que si le Pod le demande.
nodes:
  - {id: web, label: conteneur web, sub: "/tmp/prive, privé", at: [1, 1]}
  - {id: vol, label: emptyDir donnees, sub: "un dossier du nœud", at: [2, 1], style: store}
  - {id: outil, label: conteneur outil, sub: "ses propres fichiers", at: [3, 1]}
  - {id: pid, label: namespace PID commun, sub: "1 /pause, 7 netexec, 30 pause", at: [1, 2], w: 3, style: accent}
groups:
  - {label: "Pod atelier", from: [1, 1], to: [3, 2]}
edges:
  - web <-> vol: /srv
  - outil <-> vol: /partage
  - web -- pid
  - outil -- pid
```

Chaque conteneur démarre avec le système de fichiers de son image, auquel le container
runtime, le logiciel qui crée les conteneurs sur le nœud, ajoute une couche d'écriture qui lui est propre. Cette couche disparaît quand le
conteneur est remplacé : après le redémarrage de `web`, `/tmp/prive` n'existe plus. Un
volume échappe à cette règle parce qu'il n'appartient pas au conteneur. Il est déclaré au
niveau du Pod, dans `spec.volumes`, puis monté par chaque conteneur qui en a besoin, dans
`volumeMounts`. Le même volume peut être monté à des chemins différents, et un conteneur
qui ne le monte pas ne le voit pas.

Un `emptyDir` est le volume le plus simple. Le kubelet, l'agent qui fait tourner les Pods
sur chaque nœud, crée un dossier vide sur le nœud
quand le Pod lui est attribué, sous `/var/lib/kubelet/pods/`, dans un sous-dossier qui
porte l'identifiant du Pod. Sa durée de vie est celle du Pod sur ce nœud : un conteneur
qui plante ne l'efface pas, mais la suppression du Pod l'efface définitivement. Avec
`medium: Memory`, le dossier devient un système de fichiers en mémoire vive, plus rapide,
et les fichiers écrits comptent alors dans la limite mémoire du conteneur qui les écrit.
Les usages typiques sont un init container, un conteneur qui s'exécute jusqu'au bout avant
l'application, qui lui prépare des fichiers, ou un sidecar, un conteneur auxiliaire qui
tourne à côté d'elle, qui lit les logs qu'elle écrit.

Le partage des processus passe par le namespace PID, la vue qu'un processus a de l'arbre
des processus. Sans réglage, chaque conteneur a le sien et y porte le numéro 1. Avec
`shareProcessNamespace: true`, tous les conteneurs rejoignent le namespace PID du
sandbox, l'enveloppe que le runtime crée pour le Pod autour d'un petit processus, `/pause`,
lancé avant les conteneurs. Trois choses changent. Le processus numéro 1 devient `/pause`, et ton
application reçoit un autre numéro. Chaque conteneur voit les processus des autres et
peut leur envoyer un signal, par exemple pour faire recharger une configuration. Enfin
le système de fichiers d'un voisin devient accessible par le lien `/proc/<pid>/root` :
dans le laboratoire, `outil` lit ainsi le fichier `/tmp/prive` de `web`.

Ce dernier point est la raison pour laquelle le partage n'est pas activé par défaut. Dans
un namespace PID commun, les secrets passés en arguments ou en variables d'environnement,
et les fichiers de chaque conteneur, ne sont plus protégés que par les permissions Unix.
Si tous les conteneurs tournent sous l'utilisateur `root`, comme ici, il n'y a plus de
frontière entre eux.

## Vérifie-le toi-même

Crée le Pod, puis écris un fichier dans le volume depuis `outil`. Prédis ce que `web`
verra dans `/srv`, et ce que `outil` verra de `/tmp/prive`.

```bash
kubectl create namespace demo-pod-partage
kubectl apply -n demo-pod-partage -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: atelier
spec:
  shareProcessNamespace: true
  volumes:
  - name: donnees
    emptyDir: {}
  containers:
  - name: web
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    volumeMounts:
    - name: donnees
      mountPath: /srv
  - name: outil
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: donnees
      mountPath: /partage
EOF
kubectl -n demo-pod-partage wait --for=condition=Ready pod/atelier --timeout=60s
```

- `-n demo-pod-partage` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : abandonne
  après une minute.

```bash
kubectl -n demo-pod-partage exec atelier -c outil -- sh -c 'echo bonjour > /partage/message'
kubectl -n demo-pod-partage exec atelier -c web -- cat /srv/message
kubectl -n demo-pod-partage exec atelier -c web -- sh -c 'echo secret > /tmp/prive'
kubectl -n demo-pod-partage exec atelier -c outil -- cat /tmp/prive
```

- `-c outil` : le conteneur du Pod dans lequel la commande s'exécute.
- `--` : ce qui suit est la commande à exécuter dans le conteneur.
- `sh -c '...'` : fait interpréter la redirection `>` par un shell du conteneur, et non
  par ton terminal.

```console
bonjour
cat: can't open '/tmp/prive': No such file or directory
command terminated with exit code 1
```

Le volume est commun, le reste du système de fichiers ne l'est pas. Liste maintenant les
processus depuis `outil`.

```bash
kubectl -n demo-pod-partage exec atelier -c outil -- ps
```

```console
PID   USER     TIME  COMMAND
    1 65535     0:00 /pause
    7 root      0:00 /agnhost netexec --http-port=8080
   30 root      0:00 /agnhost pause
   78 root      0:00 ps
```

`outil` voit le processus du sandbox, celui de `web` et le sien. Passe par `/proc` pour
lire le fichier privé de `web`, puis tue son processus. Remplace 7 par le PID que tu as
obtenu pour `netexec`.

```bash
kubectl -n demo-pod-partage exec atelier -c outil -- cat /proc/7/root/tmp/prive
kubectl -n demo-pod-partage exec atelier -c outil -- kill 7
sleep 3
kubectl -n demo-pod-partage get pod atelier
```

- `/proc/7/root` : un lien vers la racine du système de fichiers telle que la voit le
  processus 7.
- `kill 7` : envoie SIGTERM au processus 7, qui appartient à l'autre conteneur.

```console
secret
NAME      READY   STATUS    RESTARTS     AGE
atelier   2/2     Running   1 (3s ago)   4s
```

Un conteneur a lu un fichier de son voisin, puis l'a arrêté. Le kubelet a relancé `web`.
Vérifie ce qui a survécu au redémarrage.

```bash
kubectl -n demo-pod-partage exec atelier -c web -- cat /srv/message
kubectl -n demo-pod-partage exec atelier -c web -- cat /tmp/prive
```

```console
bonjour
cat: can't open '/tmp/prive': No such file or directory
command terminated with exit code 1
```

Le fichier du volume est toujours là, celui de la couche d'écriture a disparu avec
l'ancien conteneur. Cherche enfin le volume sur le nœud.

```bash
kubectl -n demo-pod-partage get pod atelier -o jsonpath='{.spec.nodeName} {.metadata.uid}{"\n"}'
```

- `-o jsonpath='...'` : affiche le nom du nœud et l'identifiant unique du Pod.

```console
kubebank-worker2 4c8bc5dc-b789-41ee-87e2-23500d3da802
```

Remplace le nœud et l'identifiant par les tiens dans les commandes suivantes.

```bash
docker exec kubebank-worker2 ls /var/lib/kubelet/pods/4c8bc5dc-b789-41ee-87e2-23500d3da802/volumes/kubernetes.io~empty-dir/donnees
kubectl -n demo-pod-partage delete pod atelier
docker exec kubebank-worker2 ls /var/lib/kubelet/pods/4c8bc5dc-b789-41ee-87e2-23500d3da802/volumes/kubernetes.io~empty-dir/donnees
```

- `docker exec kubebank-worker2` : exécute la commande dans le nœud, qui est un conteneur
  Docker dans ce laboratoire.

```console
message
pod "atelier" deleted from demo-pod-partage namespace
ls: cannot access '/var/lib/kubelet/pods/4c8bc5dc-b789-41ee-87e2-23500d3da802/volumes/kubernetes.io~empty-dir/donnees': No such file or directory
```

Le volume était un dossier ordinaire du nœud, et il a été effacé avec le Pod.

```bash
kubectl delete namespace demo-pod-partage
```

## Idée reçue

« Un `emptyDir` est perdu dès qu'un conteneur redémarre. » C'est la couche d'écriture du
conteneur qui est perdue. L'`emptyDir` vit aussi longtemps que le Pod reste sur son nœud,
et il a survécu ici au redémarrage de `web`. Il ne survit pas, en revanche, à la
suppression du Pod ni à son remplacement par un nouveau Pod : pour cela il faut un volume
persistant.

## Relances probables

- **Pourquoi `/pause` porte-t-il le numéro 1 ?** Parce que le namespace PID commun est
  celui du sandbox, dont `/pause` est le premier processus. Une application qui suppose
  être le processus 1, ou qui exécute `kill -HUP 1`, se comporte donc autrement. Voir
  [[pod-definition]].
- **Comment limiter la taille d'un `emptyDir` ?** Avec le champ `sizeLimit`. Sur disque,
  l'espace est pris sur le stockage éphémère du nœud ; en mémoire, sans limite déclarée,
  le volume peut grandir jusqu'à la mémoire allouable du nœud. La comparaison avec les
  volumes qui survivent au Pod est dans [[sto-ephemere-persistant]].
- **Comment un init container transmet-il des données à l'application ?** Par un
  `emptyDir`, justement : l'init container n'existe plus quand l'application démarre,
  donc un fichier dans un volume est le seul canal entre eux. Voir [[pod-init-sidecar]].
- **Que devient ce partage au niveau du runtime ?** Les conteneurs rejoignent les
  namespaces du sandbox. Voir [[pod-podspec-linux]].

## Sources

- #link https://kubernetes.io/docs/reference/storage/volume-types/#emptydir — Volume Types, section « emptyDir » : créé vide quand le Pod est attribué à un nœud, monté au même chemin ou à des chemins différents, conservé si un conteneur plante, effacé quand le Pod quitte le nœud ; `medium: Memory` et la limite de taille.
- #link https://kubernetes.io/docs/concepts/workloads/pods/#pod-storage — Pods, section « Storage in Pods » : les volumes d'un Pod sont accessibles à tous ses conteneurs et survivent au redémarrage d'un conteneur.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/share-process-namespace/ — Share Process Namespace between Containers in a Pod : le champ `shareProcessNamespace`, `/pause` en processus 1, les processus visibles et l'accès aux fichiers par `/proc/$pid/root`, protégés par les seules permissions Unix.
- #link https://kubernetes.io/docs/concepts/storage/volumes/ — Volumes : un volume se déclare dans `spec.volumes` et se monte par `volumeMounts`, et les fichiers écrits hors volume sont perdus quand le conteneur redémarre.
