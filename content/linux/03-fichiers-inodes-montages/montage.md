---
id: fs-montage
titre: "Qu'est-ce que monter un système de fichiers, et que changent ro, noexec, nosuid, nodev ?"
niveau: 2
tags: [mount, findmnt, noexec, mountinfo]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre que monter rattache un arbre entier à un répertoire, et que ce
répertoire disparaît derrière. Il attend le sens exact des options de durcissement et leur
limite, surtout celle de `noexec`. Présenter `noexec` comme une protection absolue contre
l'exécution de scripts inquiète.

## Réponse en 30 secondes

Monter, c'est greffer la racine d'un système de fichiers sur un répertoire existant, le
point de montage. Tant que le montage existe, ce qui se trouvait dans ce répertoire est
masqué, pas effacé. Les options s'appliquent à ce montage : `ro` interdit l'écriture,
`nodev` ignore les fichiers de périphérique, `nosuid` ignore les bits setuid et setgid et
les capabilities de fichier, et `noexec` refuse l'exécution directe des programmes.
`noexec` n'empêche pas un interpréteur de lire un script : `sh script.sh` fonctionne
toujours. `findmnt` affiche l'arbre des montages, et `/proc/self/mountinfo` en donne la
version complète, propagation comprise.

## Comprendre

Prends un répertoire `/srv/lr03/ne` qui contient un fichier `cache.txt`, et monte un tmpfs
par-dessus avec les trois options de durcissement.

```console
TARGET       SOURCE FSTYPE OPTIONS
/srv/lr03/ne tmpfs  tmpfs  rw,nosuid,nodev,noexec,relatime,size=8192k,inode64
```

Juste après le montage, `ls ne` n'affiche plus rien : `cache.txt` n'a pas disparu, il est
sous le point de montage. Quand le noyau résout le chemin `/srv/lr03/ne`, il voit que ce
répertoire porte un montage et continue sur la racine du tmpfs, qui est vide. Après
`umount`, `cache.txt` réapparaît, intact.

```diagram
type: blocks
caption: Le tmpfs se greffe sur /srv/lr03/ne ; le contenu d'origine reste sur l'ext4, inaccessible par ce chemin tant que le montage existe.
nodes:
  - {id: root, label: "/", sub: "ext4, /dev/vda1", at: [1, 1]}
  - {id: ne, label: "/srv/lr03/ne", sub: "point de montage", at: [2, 1], style: accent}
  - {id: old, label: "cache.txt", sub: "sur l'ext4, masqué", at: [2, 2], style: muted}
  - {id: tmpfs, label: "tmpfs", sub: "noexec,nosuid,nodev", at: [3, 1]}
  - {id: s, label: "s.sh", sub: "dans le tmpfs", at: [3, 2]}
edges:
  - root -> ne: chemin
  - ne => tmpfs: le noyau bascule
  - ne --> old: caché
  - tmpfs -> s
```

Les options sont des propriétés du montage, pas des fichiers. Un même fichier exécutable
peut donc être lancé par un chemin et refusé par un autre, si les deux montages diffèrent.
`noexec` agit dans l'appel `execve` : le noyau refuse de charger un programme qui vient de
ce montage, et le shell affiche « Permission denied » même si le bit `x` est posé. En
revanche, `sh ne/s.sh` exécute `/usr/bin/sh`, situé sur la racine, qui lit ensuite le
script comme un simple fichier de données. Le noyau ne voit aucune exécution venue du
tmpfs.

`nosuid` protège contre un binaire setuid root déposé sur un support amovible ou un
répertoire partagé : il s'exécuterait avec les droits de son propriétaire. `nodev` protège
contre un fichier de périphérique fabriqué ailleurs, par exemple une copie de `/dev/vda`
lisible par tous. C'est pour cela que `/tmp`, `/dev/shm` et `/run` portent `nosuid,nodev`
dans la VM, et que les volumes montés dans les conteneurs les reçoivent souvent.

Un montage bind peut même viser un fichier : dans le labo, `mount --bind src.conf
cible.conf` fait lire le contenu de `src.conf` par le nom `cible.conf`. Un `sed -i` sur
`src.conf` crée ensuite un nouvel inode, et `cible.conf` continue de montrer l'ancien
contenu, parce que le montage tient l'inode d'origine. C'est le même mécanisme qui fige
un fichier monté par `subPath` dans Kubernetes, détaillé dans [[cfg-limites-pannes]].

`findmnt` lit `/proc/self/mountinfo`, où chaque ligne décrit un montage du mount
namespace du processus : un identifiant, celui du parent, le numéro de périphérique, le
point de montage, les options du montage, des champs facultatifs comme `shared:252`, puis,
après un tiret, le type, la source et les options du superbloc. Les options de montage
(`noexec`) et celles du système de fichiers lui-même (`size=8192k`) sont ainsi séparées.

## Vérifie-le toi-même

Monte le tmpfs, dépose un script exécutable, puis prédis le résultat des deux façons de
le lancer.

```bash
cd /srv/lr03 && sudo mount -t tmpfs -o size=8M,noexec,nosuid,nodev tmpfs ne && ls ne && findmnt ne
```

- `mount -t tmpfs` : monte un système de fichiers de type tmpfs ; le mot `tmpfs` qui suit
  est la source, libre pour un tmpfs.
- `-o size=8M,noexec,nosuid,nodev` : 8 Mio au plus, et les trois options de durcissement.
- `findmnt ne` : affiche le montage posé sur ce répertoire.

```console
TARGET       SOURCE FSTYPE OPTIONS
/srv/lr03/ne tmpfs  tmpfs  rw,nosuid,nodev,noexec,relatime,size=8192k,inode64
```

Après avoir écrit un script `ne/s.sh` et lancé `sudo chmod +x ne/s.sh`, essaie les deux
façons.

```bash
cd /srv/lr03 && ./ne/s.sh
```

- `./ne/s.sh` : demande au noyau d'exécuter le fichier lui-même.

```console
bash: line 1: ./ne/s.sh: Permission denied
```

```bash
cd /srv/lr03 && sh ne/s.sh
```

- `sh ne/s.sh` : exécute `sh`, qui lit le script comme un fichier ordinaire.

```console
script lancé
```

Lis la ligne brute, puis repasse le montage en lecture seule.

```bash
grep " /srv/lr03/ne " /proc/self/mountinfo
```

- `grep " /srv/lr03/ne "` : garde la ligne dont le point de montage est ce chemin ; les
  espaces évitent les sous-chemins.

```console
218 29 0:51 / /srv/lr03/ne rw,nosuid,nodev,noexec,relatime shared:252 - tmpfs tmpfs rw,size=8192k,inode64
```

```bash
cd /srv/lr03 && sudo mount -o remount,ro ne && sudo touch ne/x
```

- `-o remount,ro` : change les options d'un montage existant sans le démonter ; `ro` le
  passe en lecture seule.

```console
touch: cannot touch 'ne/x': Read-only file system
```

Même root ne peut plus écrire. Démonte, et `cache.txt` revient.

```bash
cd /srv/lr03 && sudo umount ne && ls ne
```

- `umount` : détache le montage posé sur ce répertoire.

```console
cache.txt
```

## Idée reçue

« Avec `noexec` sur `/tmp`, un attaquant ne peut plus rien y exécuter. » Il ne peut plus
lancer directement un binaire déposé là, mais `sh /tmp/x.sh`, `python3 /tmp/x.py` ou un
interpréteur quelconque lisent le fichier sans exécution du point de vue du noyau.
`noexec` réduit la surface ; il ne remplace ni les droits, ni un contrôle d'exécution.

## Relances probables

- **Comment rendre un montage permanent ?** Par une ligne de `/etc/fstab` ou une unité
  `.mount` de systemd, que `systemd-fstab-generator` produit d'ailleurs à partir de fstab.
- **Qu'est-ce qu'un montage bind ?** Le même arbre, ou un sous-arbre, rendu visible à un
  second endroit, avec ses propres options de montage ; c'est l'objet de
  [[fs-bind-propagation]].
- **Pourquoi `umount` répond-il « target is busy » ?** Un processus a un fichier ouvert ou
  son répertoire courant sous le montage ; `findmnt` le confirme, et `lsof` ou `fuser -m`
  désigne le processus.

## Sources

- #link https://man7.org/linux/man-pages/man8/mount.8.html#FILESYSTEM-INDEPENDENT_MOUNT_OPTIONS — mount(8), options `noexec` (pas d'exécution directe de binaires), `nosuid` (bits setuid et setgid et capabilities de fichier ignorés), `nodev`, `ro` et `remount`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_mountinfo.5.html#DESCRIPTION — proc_pid_mountinfo(5) : les champs d'une ligne, des options par montage aux options du superbloc après le tiret, et les champs facultatifs de propagation.
- #link https://man7.org/linux/man-pages/man8/findmnt.8.html#DESCRIPTION — findmnt(8) : liste les montages sous forme d'arbre, à partir de `/proc/self/mountinfo`.
- #link https://man7.org/linux/man-pages/man2/mount.2.html#DESCRIPTION — mount(2) : `MS_NOEXEC`, `MS_NOSUID` et `MS_NODEV` sont des options par point de montage ; `MS_RDONLY` peut se poser sur le point de montage comme sur le superbloc.
