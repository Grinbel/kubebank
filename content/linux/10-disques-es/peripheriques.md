---
id: blk-peripheriques
titre: "Comment Linux voit-il un disque ?"
niveau: 1
tags: [disque, peripherique-bloc, sysfs, lsblk]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais ce qu'est `/dev/vda` : un fichier spécial qui ne contient rien,
seulement deux numéros qui désignent un pilote du noyau. Il attend aussi que tu saches où
lire la taille, les partitions et le modèle d'un disque sans rien monter. Répondre « c'est le
disque » sans parler de périphérique bloc ni de `/sys` laisse penser que tu n'as jamais
cherché un disque perdu.

## Réponse en 30 secondes

Linux présente un disque comme un périphérique bloc, un fichier spécial de `/dev` qu'on lit
et écrit par blocs à n'importe quelle position. Ce fichier ne stocke rien : il porte un
numéro majeur, qui désigne le pilote, et un numéro mineur, qui désigne le disque ou la
partition chez ce pilote. Le disque entier s'appelle `vda` en virtio, `sda` en SCSI ou SATA,
`nvme0n1` en NVMe, et ses partitions `vda1` ou `nvme0n1p1`. Le noyau décrit chaque disque
dans `/sys/block`, avec sa taille et sa file d'attente, et `lsblk` présente ces informations
en arbre, avec `-f` pour les systèmes de fichiers.

## Comprendre

Voici les fichiers de `/dev` qui concernent le disque de la VM de labo.

```console
brw-rw---- 1 root disk 254,  0 Dec  4 08:35 /dev/vda
brw-rw---- 1 root disk 254,  1 Dec  4 08:35 /dev/vda1
brw-rw---- 1 root disk 254, 14 Dec  4 08:35 /dev/vda14
brw-rw---- 1 root disk 254, 15 Dec  4 08:35 /dev/vda15
```

Le `b` en tête des droits dit que ce sont des périphériques bloc : on y accède par blocs,
à n'importe quel décalage, et le noyau peut garder leurs données en cache. À la place de la
taille, `ls` affiche deux nombres. Le premier, 254, est le numéro majeur : il choisit le
pilote. Le second est le numéro mineur : il choisit l'unité chez ce pilote, ici 0 pour le
disque entier et 1, 14 ou 15 pour chaque partition. Le fichier lui-même est vide, parce
qu'il ne sert que de poignée : une lecture de `/dev/vda1` part vers le pilote désigné par le
majeur.

```diagram
type: blocks
caption: /dev/vda1 n'est qu'une poignée 254:1 ; le noyau suit le majeur jusqu'au pilote virtio_blk, qui publie aussi le disque dans /sys.
nodes:
  - {id: app, label: programme, sub: "open(/dev/vda1)", at: [1, 1], style: ext}
  - {id: node, label: /dev/vda1, sub: "bloc 254:1", at: [2, 1]}
  - {id: drv, label: pilote virtio_blk, sub: "majeur 254", at: [3, 1], style: accent}
  - {id: hw, label: disque virtuel, sub: "PCI 0000:04:00.0", at: [4, 1], style: ext}
  - {id: udev, label: udev, sub: "droits, liens by-*", at: [2, 2]}
  - {id: sys, label: /sys/block/vda, sub: "size, queue/, vda1/", at: [3, 2]}
edges:
  - app -> node
  - node -> drv: majeur
  - drv -> hw: requêtes
  - drv -> sys: publie
  - sys -> udev: événement
  - udev -> node: ajuste
```

Le majeur 254 n'est pas un numéro officiel. La table des numéros du noyau réserve la plage
240 à 254 aux usages locaux et aux pilotes sans numéro officiel, et `/proc/devices` montre que le
pilote virtio l'a pris au démarrage : `254 virtblk`. Un disque SCSI ou SATA aurait le
majeur 8, attribué de façon fixe. Retiens donc qu'on ne devine pas un disque par son majeur :
on le lit.

Le nom dépend du pilote. Un disque virtio s'appelle `vda`, `vdb` ; un disque SCSI, SATA ou
USB `sda`, `sdb` ; un disque NVMe `nvme0n1`, c'est-à-dire l'espace de noms 1 du contrôleur 0,
l'espace de noms étant la portion du disque que le contrôleur expose. Les partitions ajoutent leur numéro, précédé d'un `p` quand le nom finit déjà par un
chiffre : `vda1` mais `nvme0n1p1`. Ces noms suivent l'ordre de découverte, ce qui explique
qu'on ne les écrive pas dans `fstab`.

Les nœuds de `/dev` viennent du noyau lui-même. `/dev` est un devtmpfs, un système de
fichiers en mémoire où le cœur du noyau crée un nœud pour chaque périphérique qui reçoit des
numéros. udev, le gestionnaire de périphériques de systemd, reçoit ensuite l'événement,
ajuste propriétaire et droits, d'où le groupe `disk`, et ajoute des liens stables sous
`/dev/disk/`. Le noyau décrit aussi chaque disque dans `/sys/block` : sa taille, sa file
d'attente, ses partitions. C'est là que `lsblk` lit, ce qui le rend utilisable sans droits
root.

## Vérifie-le toi-même

Prédis d'abord la taille en octets du disque à partir du nombre que donne `/sys`.

```bash
lsblk -e 7 -o NAME,MAJ:MIN,TYPE,SIZE
```

- `-e 7` : exclut les périphériques de majeur 7, les disques en boucle (loop), qui
  encombrent la liste.
- `-o NAME,MAJ:MIN,TYPE,SIZE` : choisit les colonnes, ici le nom, les numéros majeur et
  mineur, le type et la taille.

```console
NAME    MAJ:MIN TYPE  SIZE
sr0      11:0   rom   368K
vda     254:0   disk   10G
├─vda1  254:1   part  9.9G
├─vda14 254:14  part    3M
└─vda15 254:15  part  124M
```

`sr0` est le lecteur de CD virtuel qui porte la configuration cloud-init ; `vda` est le
disque, de type `disk`, et ses trois partitions sont de type `part`.

```bash
grep -w virtblk /proc/devices
cat /sys/block/vda/size /sys/block/vda/queue/logical_block_size
sudo blockdev --getsize64 /dev/vda
```

- `grep -w virtblk` : cherche le mot entier `virtblk` dans la liste des pilotes et de leur
  majeur.
- `/sys/block/vda/size` : la taille du disque, comptée en secteurs de 512 octets.
- `queue/logical_block_size` : la plus petite unité que le disque accepte d'écrire.
- `blockdev --getsize64` : demande au noyau la taille du périphérique en octets.

```console
254 virtblk
20971520
512
10737418240
```

20 971 520 secteurs de 512 octets font 10 737 418 240 octets, soit 10 Gio : `size` compte
bien en secteurs de 512 octets. Regarde enfin le chemin réel d'une partition dans `/sys`.

```bash
readlink -f /sys/class/block/vda1
lsblk -f -e 7
```

- `readlink -f` : suit tous les liens symboliques et affiche le chemin final.
- `lsblk -f` : ajoute le type de système de fichiers, son étiquette, son UUID, l'espace
  libre et le point de montage.

```console
/sys/devices/pci0000:00/0000:00:02.3/0000:04:00.0/virtio2/block/vda/vda1
NAME    FSTYPE  FSVER            LABEL  UUID                                 FSAVAIL FSUSE% MOUNTPOINTS
sr0     iso9660 Joliet Extension cidata 2026-12-04-09-35-48-00                              
vda                                                                                         
├─vda1  ext4    1.0                     1754ee4a-7ecc-4d3a-97dd-b20eea74dce8    7.1G    22% /
├─vda14                                                                                     
└─vda15 vfat    FAT16                   1C61-189E                             114.8M     7% /boot/efi
```

Le chemin se lit de gauche à droite : bus PCI, carte virtio, disque `vda`, partition `vda1`.
`vda14` n'a pas de système de fichiers : c'est la petite partition de démarrage BIOS du
chargeur GRUB.

## Idée reçue

« `/dev/sda` contient les données du disque. » Le fichier ne contient rien et `ls` n'affiche
même pas de taille : il ne porte que le couple majeur et mineur. Dans la VM, un nœud créé par
`sudo mknod /srv/lr10/poignee b 254 1` est reconnu par `blkid` comme le système ext4 de
`vda1`, avec le même UUID : c'est le couple de numéros qui compte, pas le nom ni l'endroit.

## Relances probables

- **Où vois-tu qu'un disque est un SSD ?** Dans `/sys/block/<disque>/queue/rotational`, que le
  pilote renseigne. Sur la VM, virtio répond 1 alors que le disque est un fichier sur l'hôte :
  ce drapeau est une déclaration du pilote, pas une mesure.
- **Que montrent les colonnes de `lsblk -f`, et d'où viennent-elles ?** Elles viennent de la
  base d'udev ou d'une lecture directe des signatures ; leur usage pour monter est l'objet de
  [[blk-ou-est-monte]] et [[blk-fstab]].
- **Pourquoi le disque NVMe s'appelle-t-il `nvme0n1` et pas `nvme0` ?** `nvme0` est le
  contrôleur, un périphérique caractère ; le disque est l'espace de noms `n1`. Les noms changeants
  sur les instances cloud sont traités dans [[blk-noms-nvme-cloud]].

## Sources

- #link https://docs.kernel.org/admin-guide/devices.html#linux-allocated-devices-4-x-version — Linux allocated devices : majeur 8 pour les disques SCSI (`sda`, `sdb`), plage 240-254 réservée aux usages locaux, pour les pilotes sans numéro officiel, majeur 259 pour les mineurs de partition supplémentaires.
- #link https://man7.org/linux/man-pages/man5/sysfs.5.html#DESCRIPTION — sysfs(5), `/sys/block` : un lien par périphérique bloc découvert, vers son répertoire sous `/sys/devices`.
- #link https://man7.org/linux/man-pages/man8/lsblk.8.html#OPTIONS — lsblk(8) : lit sysfs et la base d'udev ; options `-e` (exclure des majeurs), `-f` (systèmes de fichiers) et `-o` (colonnes).
- #link https://www.freedesktop.org/software/systemd/man/257/udev.html — udev(7), systemd 257 : udev reçoit les événements du noyau, gère les droits des nœuds et crée des liens dans `/dev` ; le noyau nomme les périphériques dans l'ordre de découverte.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/drivers/base/Kconfig — Kconfig du cœur des pilotes, option DEVTMPFS : le noyau maintient dans `/dev` un nœud par périphérique doté d'un majeur et d'un mineur, udev ajoute droits et liens par-dessus.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/block/partitions/core.c — code du noyau, nommage des partitions : `%sp%d` quand le nom du disque finit par un chiffre, `%s%d` sinon.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/drivers/nvme/host/core.c — code du pilote NVMe : le contrôleur `nvme%d` est un périphérique caractère, le disque d'un espace de noms s'appelle `nvme%dn%d`.
- #link https://docs.kernel.org/admin-guide/abi-stable.html#abi-sys-block-disk-queue-rotational — ABI stable, `/sys/block/<disk>/queue/rotational` : indique si le périphérique se déclare rotatif ou non.
