---
id: blk-ou-est-monte
titre: "Quel disque est monté où, et combien de place reste-t-il ?"
niveau: 1
tags: [disque, montage, df, findmnt]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais relier un répertoire à un disque en une commande, et que tu
connais l'outil adapté à chaque couche : `lsblk` pour les disques, `blkid` pour les
signatures, `findmnt` pour les montages, `df` pour la place. Il écoute aussi si tu sais
expliquer pourquoi `df` annonce moins de place libre que la taille moins l'occupé. Lire
`df -h` à l'œil sans savoir d'où viennent ses chiffres inquiète.

## Réponse en 30 secondes

Je pars du disque avec `lsblk`, qui montre l'arbre disque, partitions et points de montage.
Pour un répertoire précis, `findmnt -T /var/log` donne le système de fichiers qui le porte,
lu dans `/proc/self/mountinfo`. `blkid` lit sur la partition sa signature : type, UUID et
étiquette. `df -hT` donne la taille, l'occupé et le disponible de chaque système monté, et
`df -i` fait la même chose pour les inodes, qui peuvent manquer avant les blocs. Le
disponible est plus petit que la taille moins l'occupé, parce qu'ext4 réserve des blocs à
root et à son propre fonctionnement.

## Comprendre

La VM de labo a un seul disque, et `lsblk` le montre en arbre avec ses points de montage.

```console
NAME    MAJ:MIN RM  SIZE RO TYPE MOUNTPOINTS
sr0      11:0    1  368K  1 rom  
vda     254:0    0   10G  0 disk 
├─vda1  254:1    0  9.9G  0 part /
├─vda14 254:14   0    3M  0 part 
└─vda15 254:15   0  124M  0 part /boot/efi
```

Un disque se lit en quatre couches, et chaque outil en regarde une. Le disque `vda` est
découpé en partitions, des plages de secteurs décrites par une table GPT. La partition
`vda1` porte un système de fichiers ext4, c'est-à-dire une structure qui range fichiers et
répertoires dans ces secteurs. Ce système de fichiers est enfin monté, accroché à un
répertoire de l'arbre unique, ici `/`.

```diagram
type: blocks
caption: Quatre couches, quatre outils ; chacun lit une source différente, d'où des chiffres qui ne coïncident pas.
nodes:
  - {id: disk, label: disque vda, sub: "10G", at: [1, 1]}
  - {id: part, label: partition vda1, sub: "9.9G, GPT", at: [2, 1]}
  - {id: fs, label: système ext4, sub: "9.7G utiles", at: [3, 1], style: accent}
  - {id: mnt, label: point de montage, sub: "/", at: [4, 1]}
  - {id: lsblk, label: lsblk, sub: "/sys et udev", at: [1, 2], style: muted}
  - {id: blkid, label: blkid, sub: "signature lue", at: [2, 2], style: muted}
  - {id: df, label: df, sub: "statfs()", at: [3, 2], style: muted}
  - {id: findmnt, label: findmnt, sub: "mountinfo", at: [4, 2], style: muted}
edges:
  - disk -> part
  - part -> fs
  - fs -> mnt
  - lsblk --> disk
  - blkid --> part
  - df --> fs
  - findmnt --> mnt
```

`lsblk` lit `/sys/block` et la base d'udev. `blkid` ouvre la partition et y cherche une
signature connue, ce qui lui donne le type, l'UUID et l'étiquette. `findmnt` lit
`/proc/self/mountinfo`, la table des montages vue par le processus. `df` appelle `statfs()`
sur chaque système monté, et le système de fichiers répond lui-même par trois nombres : ses
blocs de données, ses blocs libres et ses blocs disponibles pour un utilisateur ordinaire.

C'est pourquoi les tailles diffèrent d'une couche à l'autre. La partition fait 9,9 Gio, mais
`df` annonce 9,7 Gio, parce qu'ext4 retire de son total la place de ses propres métadonnées.
Puis le disponible ne vaut pas la taille moins l'occupé. Dans la VM, l'écart est de
115 164 blocs de 4 Kio, soit environ 450 Mio. Il se décompose en deux réserves : 111 068
blocs que `tune2fs` déclare réservés à root, pour que les démons système continuent d'écrire
quand le disque est plein pour les autres, et 4 096 blocs qu'ext4 garde pour éviter une
erreur ENOSPC inattendue pendant ses opérations internes.

Dernier piège, les inodes. Chaque fichier consomme un inode, une fiche qui décrit le fichier,
et ext4 fixe à sa création le rapport entre leur nombre et sa taille : on n'en ajoute qu'en
agrandissant le système. Un dossier de millions de petits
fichiers peut épuiser les inodes alors que `df -h` affiche de la place : l'écriture échoue
quand même avec « No space left on device ». `df -i` le montre immédiatement, et [[fs-inodes-epuises]] traite ce cas en détail.

## Vérifie-le toi-même

Prédis quel système de fichiers porte `/var/log` avant de lancer la commande.

```bash
findmnt -T /var/log
```

- `findmnt -T /var/log` : trouve le montage qui contient ce chemin, même s'il n'est pas
  lui-même un point de montage.

```console
TARGET SOURCE    FSTYPE OPTIONS
/      /dev/vda1 ext4   rw,relatime,discard,errors=remount-ro
```

`/var/log` n'a pas de montage à lui : il vit sur la racine. Lis maintenant la place.

```bash
df -hT / /boot/efi
df -B1 /
```

- `-hT` : `-h` donne des tailles lisibles, en puissances de 1024, et `-T` ajoute la colonne
  du type de système de fichiers.
- `-B1` : compte en octets exacts, pour faire le calcul sans arrondi.

```console
Filesystem     Type  Size  Used Avail Use% Mounted on
/dev/vda1      ext4  9.7G  2.3G  7.0G  25% /
/dev/vda15     vfat  124M  8.9M  115M   8% /boot/efi
```

```console
Filesystem       1B-blocks       Used  Available Use% Mounted on
/dev/vda1      10356146176 2413826048 7470608384  25% /
```

La taille moins l'occupé donne 7 942 320 128 octets, et `df` n'en annonce que 7 470 608 384
disponibles. Retrouve les deux réserves.

```bash
stat -f -c "blocks=%b free=%f avail=%a bsize=%S" /
sudo tune2fs -l /dev/vda1 | grep -E "^Reserved block count"
cat /sys/fs/ext4/vda1/reserved_clusters
```

- `stat -f` : interroge le système de fichiers plutôt que le fichier, avec `statfs()`.
- `-c "…"` : choisit le format ; `%b` blocs totaux, `%f` blocs libres, `%a` blocs
  disponibles pour un utilisateur ordinaire, `%S` taille d'un bloc.
- `tune2fs -l` : affiche le superbloc d'un système ext4, dont le nombre de blocs réservés.
- `grep -E "^Reserved block count"` : ne garde que la ligne de la réserve de root.
- `reserved_clusters` : la réserve interne d'ext4, en blocs.

```console
blocks=2528356 free=1939042 avail=1823878 bsize=4096
Reserved block count:     111068
4096
```

Libres moins disponibles donne 115 164 blocs, exactement 111 068 plus 4 096. Termine par la
signature et les inodes.

```bash
sudo blkid /dev/vda1 /dev/vda15
df -i /
```

- `blkid` : lit sur chaque partition la signature du système de fichiers.
- `df -i` : affiche les inodes au lieu des blocs.

```console
/dev/vda1: UUID="1754ee4a-7ecc-4d3a-97dd-b20eea74dce8" BLOCK_SIZE="4096" TYPE="ext4" PARTUUID="1593293c-a732-44cd-acdb-651f97532215"
/dev/vda15: SEC_TYPE="msdos" UUID="1C61-189E" BLOCK_SIZE="512" TYPE="vfat" PARTUUID="86992d33-3347-4108-9e0b-42b69e7113c9"
```

```console
Filesystem     Inodes IUsed  IFree IUse% Mounted on
/dev/vda1      647168 36503 610665    6% /
```

L'UUID appartient au système de fichiers, le PARTUUID à l'entrée de la table GPT : les deux
servent à désigner la partition dans `fstab`, comme le montre [[blk-fstab]].

## Idée reçue

« Si `df` affiche 0 % disponible, root ne peut plus écrire non plus. » La réserve de
`tune2fs` existe justement pour root : un processus privilégié écrit encore dans ces blocs
après que les utilisateurs ordinaires ont reçu ENOSPC. C'est utile pour un journal système,
et trompeur quand un service tourne en root et remplit le disque jusqu'au dernier bloc.

## Relances probables

- **`df` et `du` ne donnent pas le même occupé : pourquoi ?** `du` additionne les fichiers
  qu'il trouve dans l'arbre, `df` demande au système de fichiers. Un fichier supprimé mais
  encore ouvert ou des fichiers cachés sous un point de montage creusent l'écart ;
  [[fs-df-du]] détaille ces cas.
- **Comment trouver d'où vient un disque sans nom parlant ?** Par `lsblk -f` et les liens
  `/dev/disk/by-*` décrits dans [[blk-peripheriques]] et [[blk-noms-nvme-cloud]].
- **Peut-on récupérer la réserve de root ?** Oui, `tune2fs -m` change le pourcentage réservé
  sur un disque de données. On la garde sur la racine, où elle protège les démons système.

## Sources

- #link https://man7.org/linux/man-pages/man8/findmnt.8.html#OPTIONS — findmnt(8) : lit `/proc/self/mountinfo` par défaut ; `-T` trouve le système de fichiers qui contient un chemin.
- #link https://man7.org/linux/man-pages/man1/df.1.html#OPTIONS — df(1) : options `-h`, `-T`, `-B` et `-i`.
- #link https://man7.org/linux/man-pages/man2/statfs.2.html#DESCRIPTION — statfs(2) : `f_blocks`, `f_bfree` (blocs libres) et `f_bavail` (blocs libres pour un utilisateur non privilégié).
- #link https://man7.org/linux/man-pages/man8/tune2fs.8.html#OPTIONS — tune2fs(8), option `-m` : blocs réservés aux processus privilégiés, pour limiter la fragmentation et laisser fonctionner les démons système.
- #link https://docs.kernel.org/admin-guide/ext4.html#sys-entries — ext4, entrées sysfs, `reserved_clusters` : réserve interne contre un ENOSPC inattendu, 2 % ou 4 096 blocs, la plus petite des deux valeurs.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/fs/ext4/super.c — code du noyau, `ext4_statfs()` : `f_blocks` retire les métadonnées du total, `f_bavail` retire des blocs libres la réserve de root et la réserve interne.
- #link https://man7.org/linux/man-pages/man8/mke2fs.8.html#OPTIONS — mke2fs(8), option `-i` : un inode par tranche d'octets, rapport impossible à changer après la création.
- #link https://man7.org/linux/man-pages/man8/blkid.8.html#DESCRIPTION — blkid(8) : identifie le type de contenu d'un périphérique bloc et ses attributs, UUID et étiquette.
- #link https://man7.org/linux/man-pages/man8/lsblk.8.html#DESCRIPTION — lsblk(8) : liste les périphériques bloc en lisant sysfs et la base d'udev.
