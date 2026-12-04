---
id: fs-arborescence
titre: "Comment est rangé un système Linux, et que met-on où ?"
niveau: 1
tags: [arborescence, hier, tmpfs, usr]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais où chercher une configuration, un journal ou un état
d'exécution sans tâtonner. Il attend la différence entre ce qui est sur disque et ce qui
n'existe qu'en mémoire, comme `/proc`, `/sys` et `/run`. Répondre que `/proc` contient
des fichiers qu'on peut sauvegarder inquiète.

## Réponse en 30 secondes

Tout part d'une seule racine. `/etc` contient la configuration propre à la machine,
`/usr` les programmes et bibliothèques livrés par la distribution, en lecture seule en
principe, et `/var` ce qui grossit en fonctionnant : journaux, caches, bases. `/home`
porte les comptes, `/srv` les données servies. Trois répertoires n'occupent aucun disque :
`/proc` et `/sys` sont fabriqués par le noyau à la lecture, et `/run` est un tmpfs, un
système de fichiers en mémoire vidé à chaque démarrage. Sur Debian 13, `/tmp` est aussi en
tmpfs par défaut, et `/bin` n'est plus qu'un lien vers `/usr/bin`.

## Comprendre

Commence par `ls -l /` sur la VM de labo, une Debian 13 fraîchement installée.

```console
total 56
lrwxrwxrwx   1 root root     7 Nov  8 20:20 bin -> usr/bin
drwxr-xr-x   4 root root  4096 Dec  4 08:35 boot
drwxr-xr-x  16 root root  3020 Dec  4 08:35 dev
drwxr-xr-x  74 root root  4096 Dec  4 08:35 etc
drwxr-xr-x   5 root root  4096 Dec  4 08:34 home
lrwxrwxrwx   1 root root     7 Nov  8 20:20 lib -> usr/lib
lrwxrwxrwx   1 root root     9 Nov  8 20:20 lib64 -> usr/lib64
drwx------   2 root root 16384 Nov 30 04:55 lost+found
[…]
dr-xr-xr-x 157 root root     0 Dec  4 08:35 proc
drwx------   3 root root  4096 Nov 30 04:57 root
drwxr-xr-x  24 root root   660 Dec  4 08:39 run
lrwxrwxrwx   1 root root     8 Nov  8 20:20 sbin -> usr/sbin
drwxr-xr-x   4 root root  4096 Nov 30 04:56 srv
dr-xr-xr-x  13 root root     0 Dec  4 08:35 sys
drwxrwxrwt   8 root root   160 Dec  4 08:36 tmp
drwxr-xr-x  12 root root  4096 Nov 30 04:56 usr
drwxr-xr-x  11 root root  4096 Dec  4 08:34 var
```

Trois indices sautent aux yeux. `bin`, `sbin`, `lib` et `lib64` sont des liens
symboliques vers `usr` : c'est la fusion de `/usr`, qui range tous les programmes du
système dans `/usr` pour qu'un seul arbre, livré par les paquets, contienne tout le
logiciel. `/proc` et `/sys` affichent une taille de 0, parce que leur contenu n'est
écrit nulle part : le noyau le fabrique au moment où tu le lis. Enfin, `run` et `tmp` ont
des tailles de répertoire inhabituelles, 660 et 160, qui trahissent un autre système de
fichiers que l'ext4 de la racine.

```diagram
type: blocks
caption: Un seul arbre, plusieurs systèmes de fichiers ; la rangée du bas n’occupe aucun octet du disque.
nodes:
  - {id: root, label: "/", sub: "ext4 sur /dev/vda1", at: [2, 1], style: accent}
  - {id: etc, label: /etc, sub: "configuration locale", at: [1, 2]}
  - {id: usr, label: /usr, sub: "logiciel, /bin y pointe", at: [2, 2]}
  - {id: var, label: /var, sub: "journaux, caches", at: [3, 2]}
  - {id: run, label: /run, sub: "tmpfs, vidé au boot", at: [1, 3], style: muted}
  - {id: tmp, label: /tmp, sub: "tmpfs (Debian 13)", at: [2, 3], style: muted}
  - {id: proc, label: "/proc, /sys", sub: "fabriqués par le noyau", at: [3, 3], style: muted}
groups:
  - {label: "sur disque", from: [1, 2], to: [3, 2]}
  - {label: "en mémoire", from: [1, 3], to: [3, 3]}
edges:
  - root -> etc
  - root -> usr
  - root -> var
```

Le rôle de chaque répertoire suit une logique de cycle de vie. `/usr` contient des
données partageables et en lecture seule : on pourrait le remplacer d'un bloc par une
mise à jour. `/etc` contient ce qui rend la machine unique, donc ce qu'il faut
sauvegarder et versionner. `/var` contient ce qui change en fonctionnant ; c'est lui qui
se remplit quand un journal déborde. `/run` décrit le système depuis son démarrage,
fichiers de PID et sockets, et remplace l'ancien `/var/run`, qui n'est plus qu'un lien
vers lui.

Le tmpfs est un système de fichiers dont les données vivent en mémoire virtuelle : en
RAM, et en swap si la mémoire manque. Il est rapide et disparaît à l'extinction, donc il
convient à ce qui ne doit pas survivre au redémarrage. Depuis Debian 13, `/tmp` est monté
en tmpfs par l'unité `tmp.mount`, avec la moitié de la mémoire au plus : un gros fichier
déposé dans `/tmp` consomme désormais de la RAM, pas du disque.

Debian 13 ajoute une règle de nettoyage sur les nouvelles installations :
systemd-tmpfiles supprime les fichiers de `/tmp` inutilisés depuis 10 jours, et ceux de
`/var/tmp` après 30 jours. `/var/tmp` survit au redémarrage, `/tmp` non, puisqu'il est en
mémoire. Un programme qui garde des données de travail longues dans l'un ou l'autre les
perdra ; leur place est sous `/var/lib` ou `/srv`.

## Vérifie-le toi-même

Prédis d'abord : combien de lignes de cette commande concernent `/run` ?

```bash
findmnt -t tmpfs,proc,sysfs,cgroup2
```

- `findmnt` : affiche l'arbre des montages actifs.
- `-t tmpfs,proc,sysfs,cgroup2` : ne garde que ces types de systèmes de fichiers, tous
  sans disque.

```console
TARGET                                        SOURCE  FSTYPE  OPTIONS
/sys                                          sysfs   sysfs   rw,nosuid,nodev,noexec,relatime
└─/sys/fs/cgroup                              cgroup2 cgroup2 rw,nosuid,nodev,noexec,relatime,nsdelegate,memory_recursiveprot
/proc                                         proc    proc    rw,nosuid,nodev,noexec,relatime
/dev/shm                                      tmpfs   tmpfs   rw,nosuid,nodev,inode64
/run                                          tmpfs   tmpfs   rw,nosuid,nodev,noexec,relatime,size=202156k,mode=755,inode64
├─/run/lock                                   tmpfs   tmpfs   rw,nosuid,nodev,noexec,relatime,size=5120k,inode64
├─/run/credentials/systemd-journald.service   tmpfs   tmpfs   ro,nosuid,nodev,noexec,relatime,nosymfollow,size=1024k,nr_inodes=1024,mode=700,inode64,noswap
[…]
├─/run/user/1000                              tmpfs   tmpfs   rw,nosuid,nodev,relatime,size=202152k,nr_inodes=50538,mode=700,uid=1000,gid=1001,inode64
[…]
/tmp                                          tmpfs   tmpfs   rw,nosuid,nodev,size=1010776k,nr_inodes=1048576,inode64
```

`/run` porte plusieurs tmpfs imbriqués : un par session ouverte (`/run/user/1000`) et un
par service qui reçoit des secrets de systemd (`/run/credentials/…`). `/tmp` a une limite
de 1010776 Kio, la moitié des 2021548 Kio de mémoire que `free -k` affiche dans la VM. Vérifie ensuite où mène `/bin/ls`.

```bash
readlink -f /bin/ls
```

- `readlink -f` : suit tous les liens symboliques et affiche le chemin final.

```console
/usr/bin/ls
```

## Idée reçue

« Ce qui est dans `/tmp` est sur le disque, on peut y décompresser une archive de 5 Go. »
Sur Debian 13 et sur toute distribution qui monte `/tmp` en tmpfs, ces 5 Go se prennent
dans la mémoire, plafonnés à la moitié de la RAM. Pour un gros fichier temporaire,
`/var/tmp` reste sur disque et survit au redémarrage.

## Relances probables

- **Comment rendre `/tmp` plus grand, ou le remettre sur disque ?** Les notes de
  publication de Debian 13 proposent `systemctl edit tmp.mount` pour changer `size=`, ou
  `systemctl mask tmp.mount` puis un redémarrage pour revenir à un répertoire ordinaire.
- **Que se passe-t-il pour les fichiers qui étaient dans `/tmp` avant le tmpfs ?** Ils
  restent sur le disque, cachés sous le point de montage, comme l'explique
  [[fs-df-du]] ; un montage bind de `/` permet de les retrouver.
- **Pourquoi `/proc` n'a-t-il pas sa place dans une sauvegarde ?** Ses fichiers sont
  générés par le noyau à chaque lecture et décrivent l'instant présent. Une copie
  ne restaurerait rien : au prochain démarrage, le noyau fabrique un `/proc` neuf.

## Sources

- #link https://man7.org/linux/man-pages/man7/hier.7.html#DESCRIPTION — hier(7) : rôle de `/etc`, `/usr` (partageable, lecture seule), `/var`, `/run` (état depuis le démarrage, ancien `/var/run`), `/srv`, `/tmp`, et `/proc` et `/sys` comme points de montage de systèmes virtuels.
- #link https://www.debian.org/releases/trixie/release-notes/issues.en.html#the-temporary-files-directory-tmp-is-now-stored-in-a-tmpfs — Notes de publication de Debian 13, § 5.1.6 : `/tmp` en tmpfs par défaut, 50 % de la mémoire au plus, `systemctl edit tmp.mount` ou `systemctl mask tmp.mount`, fichiers anciens cachés sous le montage.
- #link https://www.debian.org/releases/trixie/release-notes/issues.en.html#the-directories-tmp-and-var-tmp-are-now-regularly-cleaned — Notes de publication de Debian 13, § 5.2.1 : sur une nouvelle installation, fichiers de `/tmp` supprimés après 10 jours sans usage et au redémarrage, ceux de `/var/tmp` après 30 jours.
- #link https://man7.org/linux/man-pages/man5/tmpfs.5.html#DESCRIPTION — tmpfs(5) : système de fichiers en mémoire virtuelle, contenu perdu au démontage, pages pouvant partir en swap.
