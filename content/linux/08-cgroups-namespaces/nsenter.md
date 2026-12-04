---
id: iso-nsenter
titre: "Comment entres-tu dans un conteneur qui n'a pas de shell ?"
niveau: 3
tags: [nsenter, namespaces, debogage, proc]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais déboguer un conteneur minimal depuis l'hôte, sans dépendre de
ce que l'image contient. Il attend `nsenter` avec le choix des namespaces, la différence
qu'introduit `-m`, et l'accès aux fichiers par `/proc/PID/root`. Répondre qu'il faut
reconstruire l'image avec un shell et des outils est la réponse qui inquiète.

## Réponse en 30 secondes

`nsenter -t PID` lance une commande dans les namespaces d'un processus cible, et l'on
choisit lesquels. Avec `-n` seul, la commande vit dans le réseau du conteneur mais garde le
système de fichiers de l'hôte : `ip`, `ss` ou `tcpdump` de l'hôte voient les interfaces et
les sockets du conteneur, même si l'image ne contient aucun outil. Avec `-m`, on entre dans
ses montages, donc on n'a plus que les binaires de l'image. Avec `-p`, il faut aussi `-m`
pour que `ps` lise le `/proc` du conteneur. Pour lire ou copier ses fichiers sans y entrer,
`/proc/PID/root` ouvre sa racine telle qu'il la voit. Le PID est celui de l'hôte.

## Comprendre

Dans la VM de labo tourne un conteneur réduit à l'extrême : sa racine, montée par overlay,
ne contient que `sh`, `sleep`, `mount`, `umount` et `hostname`. Son processus principal est
`sleep 3600`, PID 19928 sur l'hôte, dans ses propres namespaces mount, PID, réseau et UTS.
`nsenter -t 19928 -m -u sh -c 'hostname; ip -br a'` affiche `boite` puis
`sh: 1: ip: not found`. La même question posée avec `nsenter -t 19928 -n ip -br a` répond
`lo DOWN` : l'outil de l'hôte a vu le réseau du conteneur.

Le mécanisme est l'appel système `setns()`. `nsenter` ouvre les fichiers
`/proc/19928/ns/net`, `/proc/19928/ns/mnt` et les autres demandés, rejoint chacun de ces
namespaces, puis exécute la commande. Le programme exécuté est cherché dans le système de
fichiers du namespace mount courant au moment de l'`exec`. Sans `-m`, c'est encore celui de
l'hôte, donc tous ses outils restent disponibles ; avec `-m`, c'est la racine du conteneur,
qui n'a pas `ip`. Chaque option choisit ainsi ce que l'on emprunte au conteneur et ce que
l'on garde de l'hôte.

```diagram
type: blocks
caption: Avec -n seul, le binaire de l'hôte s'exécute dans le réseau du conteneur ; avec -m, on n'a plus que les fichiers de l'image.
nodes:
  - {id: outils, label: outils de l'hôte, sub: "ip, ss, tcpdump", at: [1, 1], style: store}
  - {id: n, label: nsenter -n, sub: "réseau seul", at: [2, 1], style: accent}
  - {id: net, label: réseau du conteneur, sub: "lo DOWN", at: [3, 1]}
  - {id: m, label: nsenter -m, sub: "montages en plus", at: [2, 2]}
  - {id: fs, label: racine du conteneur, sub: "ip: not found", at: [3, 2], style: muted}
  - {id: root, label: /proc/19928/root, sub: "lecture depuis l'hôte", at: [2, 3]}
edges:
  - outils -> n: exec
  - n -> net: setns
  - m -> fs: setns
  - root -> fs: même vue
```

Le namespace PID a un piège. `nsenter -t 19928 -p ps -e` compte 146 lignes, tous les
processus de l'hôte, parce que `ps` lit `/proc` et que le `/proc` de l'hôte est toujours
monté là. Il faut entrer aussi dans le namespace mount pour trouver le `/proc` du
conteneur, mais alors `ps` doit exister dans l'image, ce qui n'est pas le cas ici. La
solution est de lire `/proc/19928/root/proc` depuis l'hôte.

`/proc/PID/root` n'est pas un simple lien symbolique. La page proc_pid_root(5) précise
qu'il offre la même vue du système de fichiers que le processus, montages de son namespace
compris. `ls /proc/19928/root/bin` liste donc les binaires de l'image, et
`cat /proc/19928/root/proc/1/cmdline` affiche la ligne de commande du PID 1 du conteneur.
Kubernetes offre une approche voisine avec un conteneur éphémère qui rejoint les namespaces
du Pod, décrite dans [[dbg-kubectl-debug]].

## Vérifie-le toi-même

Prépare une image qui ne contient que `sh`, `sleep`, `mount`, `umount` et `hostname`,
sur le modèle de [[iso-rootfs]], et le script qui la monte en racine.

```bash
sudo mkdir -p /srv/lr08
sudo tee /srv/lr08/lower2-prep.sh >/dev/null <<'EOF'
#!/bin/bash
set -eu
cd /srv/lr08
mkdir -p lower2
for b in /bin/sh /bin/sleep /bin/mount /bin/umount /bin/hostname; do
  for f in "$b" $(ldd "$b" | grep -o '/[^ ]*'); do
    cp --parents -L "$f" lower2/
  done
done
mkdir -p lower2/proc lower2/ancienne
EOF
sudo tee /srv/lr08/boite.sh >/dev/null <<'EOF'
#!/bin/sh
set -eu
PATH=/usr/sbin:/usr/bin:/bin
cd /srv/lr08
mkdir -p upper2 work2 merged2
mount -t overlay overlay \
  -o lowerdir=/srv/lr08/lower2,upperdir=/srv/lr08/upper2,workdir=/srv/lr08/work2 \
  /srv/lr08/merged2
cd /srv/lr08/merged2
pivot_root . ancienne
cd /
mount -t proc proc /proc
umount -l /ancienne
hostname boite
exec sleep 3600
EOF
sudo bash /srv/lr08/lower2-prep.sh
```

- `set -eu` : arrête le script à la première erreur ou variable non définie.
- `ldd` et `cp --parents -L` : copient chaque binaire et ses bibliothèques sous `lower2/` en recréant leur chemin.
- `PATH=/usr/sbin:/usr/bin:/bin` : systemd lance le script avec un `PATH` sans `/bin`, le seul répertoire de l'image.
- `pivot_root . ancienne` puis `umount -l /ancienne` : l'overlay devient la racine et l'ancienne racine disparaît.
- `exec sleep 3600` : le script se remplace par `sleep`, qui reste le PID 1 du conteneur.

Lance le conteneur dans une unité transitoire.

```bash
sudo systemd-run --unit lr08-boite unshare --mount --pid --net --uts --fork sh /srv/lr08/boite.sh
systemctl status lr08-boite --no-pager | sed -n "/CGroup/,/^\$/p"
```

- `--unit` : donne un nom fixe à l'unité transitoire, pour la retrouver ensuite.
- `--mount --pid --net --uts --fork` : quatre namespaces neufs, dont le script est le PID 1.
- `--no-pager` : écrit directement, sans `less`.
- `sed -n "/CGroup/,/^\$/p"` : n'affiche que le bloc qui va de la ligne `CGroup` à la première ligne vide.

```console
Running as unit: lr08-boite.service; invocation ID: a0b4b8ad65264a9fb5fb9837d91d744c
     CGroup: /system.slice/lr08-boite.service
             ├─19927 /usr/bin/unshare --mount --pid --net --uts --fork sh /srv/lr08/boite.sh
             └─19928 sleep 3600
```

Prédis le résultat de `ip` lancé dans les montages du conteneur.

```bash
sudo ls /proc/19928/root/bin
sudo nsenter -t 19928 -m -u sh -c 'hostname; ip -br a'
```

- `-c` : `sh -c` exécute la chaîne qui suit comme une commande du shell.
- `/proc/19928/root` : la racine du processus, vue comme il la voit.
- `nsenter -t 19928` : prend les namespaces du processus 19928.
- `-m` : son namespace mount ; `-u` : son namespace UTS.

```console
hostname
mount
sh
sleep
umount
boite
sh: 1: ip: not found
```

Garde maintenant les fichiers de l'hôte et n'emprunte que le réseau.

```bash
sudo nsenter -t 19928 -n ip -br a
sudo nsenter -t 19928 -n ss -tln
```

- `-n` : seulement le namespace réseau.
- `ip -br a` : les adresses de chaque interface, en format bref.
- `ss -tln` : sockets TCP en écoute, en chiffres.

```console
lo               DOWN           
State Recv-Q Send-Q Local Address:Port Peer Address:Port
```

Essaie enfin de lister ses processus, de deux façons.

```bash
sudo nsenter -t 19928 -p ps -e | wc -l
sudo nsenter -t 19928 -p -m ps -e
```

- `-e` : `ps -e` sélectionne tous les processus.
- `-p` : le namespace PID du conteneur.
- `wc -l` : compte les lignes.

```console
146
nsenter: failed to execute ps: No such file or directory
```

Sans `-m`, `ps` lit le `/proc` de l'hôte ; avec `-m`, il n'existe pas. Lis donc le `/proc`
du conteneur depuis l'hôte.

```bash
sudo cat /proc/19928/root/proc/1/cmdline | tr '\0' ' '; echo
```

- `cmdline` : la ligne de commande du processus, arguments séparés par des octets nuls.
- `tr '\0' ' '` : remplace ces octets nuls par des espaces.

```console
sleep 3600
```

Arrête le conteneur avec `sudo systemctl kill -s SIGKILL lr08-boite`, puis efface son échec
avec `sudo systemctl reset-failed lr08-boite`. Un `systemctl stop` attendrait 90 secondes :
`unshare` bloque `SIGTERM`, et `sleep`, PID 1 du conteneur sans gestionnaire, l'écarte.

## Idée reçue

« `nsenter -a` est la façon la plus sûre d'entrer dans un conteneur. » Entrer dans tous
les namespaces, montages compris, revient à n'avoir que les outils de l'image, souvent
aucun. En débogage, on choisit au contraire le strict nécessaire, le plus souvent `-n`,
pour garder les outils de l'hôte.

## Relances probables

- **Comment trouver le PID d'un conteneur ?** Dans le cgroup de son unité ou de son scope,
  par `systemctl status` ou `cat cgroup.procs` ; voir [[iso-cgroups-v2]].
- **Pourquoi `ps` dans le namespace PID affiche-t-il les processus de l'hôte ?** Parce que
  `ps` lit `/proc`, et que `/proc` dépend du namespace mount ; voir [[iso-pid-namespace]].
- **Que faire dans Kubernetes sans accès au nœud ?** Un conteneur éphémère par
  `kubectl debug` ; voir [[dbg-kubectl-debug]].

## Sources

- #link https://man7.org/linux/man-pages/man1/nsenter.1.html#OPTIONS — nsenter(1), « OPTIONS » : `-t`, `-m`, `-u`, `-n`, `-p`, `-a`, et les chemins `/proc/pid/ns/*` utilisés.
- #link https://man7.org/linux/man-pages/man2/setns.2.html#DESCRIPTION — setns(2) : un thread rejoint le namespace désigné par un descripteur de fichier.
- #link https://man7.org/linux/man-pages/man5/proc_pid_root.5.html#DESCRIPTION — proc_pid_root(5) : `/proc/pid/root` offre la même vue du système de fichiers que le processus, montages de son namespace compris.
- #link https://man7.org/linux/man-pages/man7/namespaces.7.html#DESCRIPTION — namespaces(7) : les fichiers de `/proc/pid/ns` et leur usage avec `setns()`.
