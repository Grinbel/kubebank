---
id: blk-agrandir-racine
titre: "Le disque cloud a été agrandi, mais df n'a pas bougé : pourquoi ?"
niveau: 2
tags: [growpart, resize2fs, cloud-init, disque]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre qu'un disque se lit en couches et que chaque couche s'agrandit
séparément : le disque, puis la partition, puis le système de fichiers. Il attend les
commandes, `growpart` puis `resize2fs` ou `xfs_growfs`, et la remarque que tout se fait à
chaud. Le candidat qui propose de redémarrer « pour que le système voie la place » sans
savoir pourquoi un redémarrage suffit parfois inquiète.

## Réponse en 30 secondes

Agrandir le volume dans la console du fournisseur n'agrandit que la première couche, le
disque. Le noyau voit la nouvelle taille tout de suite, mais la partition garde ses bornes
dans la table de partitions, et le système de fichiers garde son nombre de blocs. Il faut donc
deux gestes : `growpart /dev/vda 1` étend la partition jusqu'à la fin du disque, puis
`resize2fs /dev/vda1` pour ext4, ou `xfs_growfs /` pour XFS, étend le système de fichiers.
Les deux marchent à chaud, racine montée. Au redémarrage, cloud-init et systemd le font
eux-mêmes, ce qui explique les machines où « redémarrer a suffi ».

## Comprendre

Dans un clone jetable de la VM de labo, le disque passe de 10 à 12 Gio côté hyperviseur,
comme on le ferait dans une console cloud. Le noyau le remarque dans la seconde et l'écrit
dans son journal :

```console
[  110.819222] virtio_blk virtio2: [vda] new size: 25165824 512-byte logical blocks (12.9 GB/12.0 GiB)
[  110.821374] vda: detected capacity change from 20971520 to 25165824
```

Pourtant `lsblk` montre `vda` à 12G, `vda1` encore à 9.9G, et `df -h /` toujours 9.7G. Rien
n'est cassé : chaque couche ne connaît que sa propre taille.

```diagram
type: blocks
caption: Trois couches, trois agrandissements ; la console cloud n'agit que sur la première.
nodes:
  - {id: cons, label: console cloud, sub: "ou virsh blockresize", at: [1, 1], style: ext}
  - {id: disk, label: disque vda, sub: "10G puis 12G", at: [2, 1]}
  - {id: part, label: partition vda1, sub: "9.9G puis 11.9G", at: [3, 1]}
  - {id: fs, label: système ext4, sub: "9.7G puis 12G", at: [4, 1], style: accent}
  - {id: gp, label: growpart, sub: "réécrit la table GPT", at: [3, 2], style: muted}
  - {id: rs, label: resize2fs, sub: "ou xfs_growfs", at: [4, 2], style: muted}
edges:
  - cons -> disk: agrandit
  - disk -- part
  - part -- fs
  - gp --> part
  - rs --> fs
```

La partition est une entrée de la table GPT, avec un secteur de début et un secteur de fin.
Agrandir le disque ajoute des secteurs après la fin, mais n'y touche pas. `growpart` réécrit
l'entrée pour que la fin rejoigne le dernier secteur utilisable, sans déplacer le début :
c'est pourquoi il ne fonctionne que sur la dernière partition du disque, ce qui est le cas de
`vda1` ici, placée après les deux petites partitions de démarrage. Le noyau relit ensuite la
nouvelle taille de la partition, même montée.

Le système de fichiers, lui, a été créé pour un nombre de blocs donné, inscrit dans son
superbloc. `resize2fs` ajoute des groupes de blocs dans la place libérée ; ext4 accepte cette
opération en ligne, racine montée. Pour XFS, `xfs_growfs` fait de même et exige au contraire
que le système soit monté. Réduire est une autre affaire : `resize2fs` ne réduit qu'un système
démonté.

Reste le cas où un redémarrage règle tout. Sur l'image cloud Debian, deux mécanismes
agrandissent la racine à chaque démarrage. Le module `growpart` de cloud-init s'exécute à
chaque boot sur `/`, suivi du module `resizefs`. Et la ligne de `/etc/fstab` porte l'option
`x-systemd.growfs`, qui fait lancer `systemd-growfs-root.service` ; le journal du clone le
montre au démarrage : « Successfully resized "/" to 9.8G bytes ». Sur une machine en production, on
ne redémarre pas pour cela : on applique les deux commandes. Les volumes LVM ajoutent une
couche de plus, traitée dans le domaine Stockage.

## Vérifie-le toi-même

Dans ton clone, et seulement là : on modifie la racine. Côté hyperviseur, agrandis le disque.

```bash
virsh -c qemu:///system blockresize sb-linux-lr10 vda 12G
```

- `-c qemu:///system` : se connecte à l'instance libvirt du système, celle des VM du labo.
- `blockresize sb-linux-lr10 vda 12G` : porte le disque `vda` de cette VM à 12 Gio, à chaud.

Prédis ce que montreront `lsblk` et `df` dans la VM avant toute autre commande.

```bash
lsblk -e 7,11 -o NAME,SIZE,TYPE,MOUNTPOINTS /dev/vda
df -h /
```

- `-e 7,11` : exclut les disques en boucle et le lecteur de CD.
- `-o NAME,SIZE,TYPE,MOUNTPOINTS` : les colonnes affichées.
- `df -h /` : la taille du système de fichiers racine, en unités lisibles.

```console
NAME     SIZE TYPE MOUNTPOINTS
vda       12G disk 
├─vda1   9.9G part /
├─vda14    3M part 
└─vda15  124M part /boot/efi
Filesystem      Size  Used Avail Use% Mounted on
/dev/vda1       9.7G  1.3G  8.0G  14% /
```

Agrandis la partition, puis le système de fichiers, en regardant `df` entre les deux.

```bash
sudo growpart /dev/vda 1
lsblk -e 7,11 -o NAME,SIZE,TYPE,MOUNTPOINTS /dev/vda
df -h /
sudo resize2fs /dev/vda1
df -h /
```

- `growpart /dev/vda 1` : étend la partition numéro 1 du disque `/dev/vda` ; le disque et le
  numéro sont deux arguments séparés.
- `resize2fs /dev/vda1` : sans taille, étend le système ext4 à toute la partition.

```console
CHANGED: partition=1 start=262144 old: size=20709343 end=20971486 new: size=24903647 end=25165790
NAME     SIZE TYPE MOUNTPOINTS
vda       12G disk 
├─vda1  11.9G part /
├─vda14    3M part 
└─vda15  124M part /boot/efi
Filesystem      Size  Used Avail Use% Mounted on
/dev/vda1       9.7G  1.3G  8.0G  14% /
resize2fs 1.47.2 (1-Jan-2025)
Filesystem at /dev/vda1 is mounted on /; on-line resizing required
old_desc_blocks = 2, new_desc_blocks = 2
The filesystem on /dev/vda1 is now 3112955 (4k) blocks long.

Filesystem      Size  Used Avail Use% Mounted on
/dev/vda1        12G  1.3G  9.9G  12% /
```

Le début de la partition, 262144, n'a pas bougé ; seule la fin a avancé, et `lsblk` voit
aussitôt `vda1` à 11.9G alors qu'elle est montée. `df` ne change
qu'après `resize2fs`, qui annonce un redimensionnement en ligne.

## Idée reçue

« Il faut démonter la racine, donc un CD de secours, pour agrandir le système de fichiers. »
C'était vrai pour réduire, et pour de vieux systèmes. Agrandir ext4 ou XFS se fait en ligne
sur un noyau moderne, et réécrire la fin de la partition aussi, tant que c'est la dernière
du disque.

## Relances probables

- **Et si la partition à agrandir n'est pas la dernière ?** `growpart` ne peut rien, parce
  qu'il faudrait déplacer la suivante. On ajoute alors un disque, voir
  [[blk-ajouter-disque]], ou on passe par LVM, sujet du domaine Stockage.
- **Pourquoi un disque de données sans partition est-il plus simple ?** Il n'y a que deux
  couches : après l'agrandissement du volume, `resize2fs` suffit.
- **Comment savoir si l'agrandissement automatique a tourné au démarrage ?** Dans
  `/var/log/cloud-init.log`, qui trace les modules `growpart` et `resizefs`, et dans le
  journal de `systemd-growfs-root.service`.

## Sources

- #link https://manpages.debian.org/trixie/cloud-guest-utils/growpart.1.en.html — growpart(1), Debian trixie : réécrit la table de partitions pour que la partition occupe toute la place disponible ; arguments disque et numéro.
- #link https://man7.org/linux/man-pages/man8/resize2fs.8.html#DESCRIPTION — resize2fs(8) : agrandit un système ext4 monté si le noyau le permet ; sans taille, prend toute la partition.
- #link https://man7.org/linux/man-pages/man8/xfs_growfs.8.html#DESCRIPTION — xfs_growfs(8) : le système XFS doit être monté pour être agrandi.
- #link https://docs.cloud-init.io/en/latest/reference/modules.html#mod-cc-growpart — cloud-init, module Growpart : actif par défaut sur `/`, fréquence « always », seulement sur la dernière partition d'une table classique.
- #link https://docs.cloud-init.io/en/latest/reference/modules.html#mod-cc-resizefs — cloud-init, module Resizefs : agrandit le système de fichiers racine après growpart.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.mount.html#x-systemd.growfs — systemd.mount(5), `x-systemd.growfs` : le système de fichiers est agrandi jusqu'à la taille du périphérique.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-growfs@.service.html — systemd-growfs@.service(8) : le service qui agrandit un système de fichiers monté au démarrage.
- #link https://docs.aws.amazon.com/ebs/latest/userguide/recognize-expanded-volume-linux.html#extend-linux — AWS EBS, Extend the file system : après l'agrandissement du volume, il faut étendre la partition avec `growpart`, puis le système de fichiers.
