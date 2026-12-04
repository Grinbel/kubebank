---
id: iso-namespaces
titre: "Quels namespaces existent, et qu'isole chacun ?"
niveau: 1
tags: [namespaces, lsns, unshare, nsenter]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les huit types de namespaces et la ressource que chacun
isole, et que tu sais les observer sur une machine réelle. Il apprécie que tu saches
qu'ils servent bien au-delà des conteneurs. Confondre namespace et cgroup, ou croire
qu'un namespace limite une consommation, est la réponse qui inquiète.

## Réponse en 30 secondes

Linux a huit namespaces. Mount isole la liste des montages, UTS le nom d'hôte, IPC les
objets IPC System V et les files de messages POSIX, PID la numérotation des
processus, network les interfaces, routes, ports et règles de pare-feu, user les UID, les
GID et les capabilities, cgroup la racine visible de l'arbre des cgroups, et time les
horloges monotone et de démarrage. Chaque processus en a un de chaque type, visible sous
forme de lien dans `/proc/PID/ns`. On les liste avec `lsns`, on en crée avec `unshare` et
on entre dans ceux d'un autre processus avec `nsenter`. Un namespace isole une vue ; il ne
limite rien, c'est le rôle des cgroups.

## Comprendre

Sur la VM de labo, une Debian sans Docker ni conteneur, `lsns` trouve déjà huit
namespaces mount, cinq namespaces UTS et deux namespaces réseau. Ils appartiennent à des
services de systemd : `polkitd` tourne dans son propre namespace réseau, parce que son
unité porte `PrivateNetwork=yes`, et `systemd-logind` dans son propre namespace UTS, parce
que la sienne porte `ProtectHostname=yes`. Les namespaces sont donc un outil général
d'isolation, que systemd emploie pour durcir des services ordinaires et que les runtimes
de conteneurs combinent tous à la fois.

Un namespace se représente par un objet du noyau qui porte un numéro d'inode. Le lien
`/proc/PID/ns/net` d'un processus pointe vers `net:[4026531840]` : deux processus qui
affichent le même numéro partagent le même namespace réseau, deux numéros différents
signalent deux piles réseau distinctes. C'est la façon la plus sûre de répondre à la
question « ces deux processus voient-ils la même chose ? ».

Chaque type isole une ressource précise, et le nom dit laquelle. Le namespace mount donne
une table de montages à part, ce qui permet de monter une racine propre sans que l'hôte la
voie. Le namespace UTS, pour UNIX Time-sharing System, ne contient que le nom d'hôte et le
nom de domaine NIS. Le namespace PID renumérote les processus à partir de 1. Le namespace
network fournit ses propres interfaces, tables de routage, sockets et règles netfilter. Le
namespace user associe des UID et des GID internes à des identifiants de l'hôte, ce qui
permet d'être root dedans sans l'être dehors. Le namespace cgroup fait apparaître le
cgroup du processus comme la racine de `/sys/fs/cgroup`. Le namespace time, enfin, décale
seulement `CLOCK_MONOTONIC` et `CLOCK_BOOTTIME`, donc l'heure murale reste celle de
l'hôte.

Deux détails reviennent en entretien. D'abord, `/proc/PID/ns` contient aussi
`pid_for_children` et `time_for_children`, parce qu'un processus ne change jamais de
namespace PID ou time lui-même : seuls ses enfants entrent dans le nouveau. C'est pourquoi
on lance `unshare --pid` avec `--fork`, pour que le programme soit cet enfant. Ensuite, un namespace disparaît avec son dernier processus,
sauf si quelque chose le retient, par exemple un montage lié de son fichier
`/proc/PID/ns/net`, ce que fait `ip netns add`.

## Vérifie-le toi-même

Prédis combien d'entrées contient le répertoire `ns` de ton propre shell.

```bash
ls -l /proc/self/ns
```

- `ls -l` : affiche le détail de chaque entrée, ici la cible de chaque lien.
- `/proc/self` : désigne le processus qui lit, donc `ls` lui-même.

```console
total 0
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 cgroup -> cgroup:[4026531835]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 ipc -> ipc:[4026531839]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 mnt -> mnt:[4026531841]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 net -> net:[4026531840]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 pid -> pid:[4026531836]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 pid_for_children -> pid:[4026531836]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 time -> time:[4026531834]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 time_for_children -> time:[4026531834]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 user -> user:[4026531837]
lrwxrwxrwx 1 admin admin 0 Dec  4 08:39 uts -> uts:[4026531838]
```

Huit types, plus les deux entrées `_for_children`. Cherche maintenant qui, sur cette
machine sans conteneur, a son propre namespace mount.

```bash
sudo lsns -t mnt -o NS,TYPE,PID,COMMAND
```

- `-t mnt` : ne liste que les namespaces de type mount.
- `-o NS,TYPE,PID,COMMAND` : choisit les colonnes, dont le PID du premier processus du namespace.

```console
        NS TYPE   PID COMMAND
4026531841 mnt      1 /sbin/init
4026532392 mnt    379 ├─/usr/lib/systemd/systemd-udevd
4026532393 mnt    368 ├─/usr/lib/systemd/systemd-resolved
4026532396 mnt    371 ├─/usr/lib/systemd/systemd-timesyncd
4026532407 mnt    539 ├─/usr/lib/systemd/systemd-networkd
4026532462 mnt    783 ├─/usr/lib/polkit-1/polkitd --no-debug --log-level=notice
4026532467 mnt    733 └─/usr/lib/systemd/systemd-logind
4026531862 mnt     34 kdevtmpfs
```

Compare ensuite les liens réseau du PID 1 et de `polkitd`.

```bash
sudo readlink /proc/1/ns/net /proc/783/ns/net
systemctl show polkit -p PrivateNetwork
```

- `readlink` : affiche la cible d'un lien symbolique.
- `systemctl show polkit -p PrivateNetwork` : affiche la seule propriété `PrivateNetwork` de l'unité `polkit`.

```console
net:[4026531840]
net:[4026532408]
PrivateNetwork=yes
```

Les deux numéros diffèrent : `polkitd` a sa propre pile réseau, demandée par son unité.
Termine par le namespace time, en décalant l'horloge de démarrage d'un jour.

```bash
cat /proc/uptime; sudo unshare --time --fork --boottime 86400 cat /proc/uptime
```

- `/proc/uptime` : le temps écoulé depuis le démarrage, en secondes, puis le temps d'inactivité cumulé.
- `--time` : crée un namespace time.
- `--fork` : lance `cat` comme enfant, seul à entrer dans le nouveau namespace.
- `--boottime 86400` : décale `CLOCK_BOOTTIME` de 86 400 secondes dans ce namespace.

```console
1201.30 1857.48
87601.31 1857.49
```

Le premier champ a gagné 86 400 secondes, soit un jour ; l'heure murale, elle, ne bouge
pas.

## Idée reçue

« Les namespaces, c'est Docker. » Ils sont un mécanisme du noyau, que n'importe quel
programme obtient par `unshare()` ou `clone()`. La VM de labo en compte onze en plus de
ceux de l'hôte et du thread noyau `kdevtmpfs`, sans aucun conteneur : six mount, quatre UTS et un réseau, tous créés par
systemd pour isoler ses propres services. Docker et runc ne font que les combiner tous en
même temps.

## Relances probables

- **Comment entrer dans les namespaces d'un processus ?** Avec `nsenter -t PID` suivi des
  types voulus, qui appelle `setns()` ; voir [[iso-nsenter]].
- **Pourquoi `unshare --pid` sans `--fork` pose-t-il problème ?** Le processus appelant
  reste dans son namespace PID ; seul son premier enfant devient le PID 1 du nouveau. Voir
  [[iso-pid-namespace]].
- **Que fait exactement le namespace user ?** Il traduit les UID internes en UID de l'hôte
  et rend les capabilities valables seulement à l'intérieur ; voir [[iso-user-namespace]].
- **Un namespace limite-t-il la mémoire ?** Non, c'est le rôle du cgroup ; voir
  [[iso-cgroups-v2]].

## Sources

- #link https://man7.org/linux/man-pages/man7/namespaces.7.html#DESCRIPTION — namespaces(7) : tableau des huit types et de ce qu'ils isolent, le répertoire `/proc/pid/ns`, `pid_for_children`, et la durée de vie d'un namespace retenu par un montage lié.
- #link https://man7.org/linux/man-pages/man7/time_namespaces.7.html#DESCRIPTION — time_namespaces(7) : seules les horloges `CLOCK_MONOTONIC` et `CLOCK_BOOTTIME` sont virtualisées ; les enfants seuls entrent dans le nouveau namespace.
- #link https://man7.org/linux/man-pages/man8/lsns.8.html#OPTIONS — lsns(8), « OPTIONS » : `-t` et `-o`.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), « OPTIONS » : `--time`, `--boottime` et `--fork`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.exec.html#PrivateNetwork= — systemd.exec(5), version 257, `PrivateNetwork=` : le service reçoit un namespace réseau neuf avec seulement une interface loopback.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.exec.html#ProtectHostname= — systemd.exec(5), version 257, `ProtectHostname=` : le service reçoit un namespace UTS à part.
