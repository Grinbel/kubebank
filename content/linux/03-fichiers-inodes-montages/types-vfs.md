---
id: fs-types-vfs
titre: "ext4, XFS, tmpfs, overlayfs, proc, sysfs : qu'ont-ils en commun ?"
niveau: 3
tags: [vfs, overlayfs, tmpfs, proc]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre le mot VFS et ce qu'il implique : un programme lit `/proc/loadavg`
avec les mêmes appels qu'un fichier sur disque. Il attend ensuite que tu classes les
systèmes de fichiers par l'endroit où vivent leurs données, et que tu saches expliquer
overlayfs, puisqu'il est sous chaque conteneur. Dire que `/proc` est « un dossier spécial
sur le disque » inquiète.

## Réponse en 30 secondes

Le VFS, Virtual File System, est la couche du noyau qui offre à tous les programmes la
même interface, `open`, `read`, `write`, `stat`, quel que soit le système de fichiers
dessous. Chaque système de fichiers fournit ses propres opérations derrière cette façade.
ext4 et XFS rangent leurs données sur un disque. tmpfs les garde en mémoire. proc, sysfs
et cgroup2 n'ont pas de données du tout : le noyau fabrique le contenu à chaque lecture.
overlayfs empile des répertoires existants : une couche inférieure en lecture seule, une
couche supérieure qui reçoit les modifications. C'est le système de fichiers racine
habituel d'un conteneur.

## Comprendre

Commence par une expérience simple : `cat` lit un fichier d'ext4 et un fichier de proc.

```console
openat(AT_FDCWD, "/etc/hostname", O_RDONLY) = 3
read(3, "labo\n", 262144)               = 5
--
openat(AT_FDCWD, "/proc/loadavg", O_RDONLY) = 3
read(3, "0.59 1.11 0.87 2/155 16018\n", 262144) = 27
```

Les deux séquences sont identiques : `openat`, puis `read`. Pourtant le premier contenu
vient d'un bloc de `/dev/vda1`, et le second a été écrit par le noyau à l'instant de la
lecture, à partir de ses compteurs internes. `cat` n'en sait rien. Le VFS reçoit l'appel,
trouve le système de fichiers qui porte le chemin, et appelle la fonction de lecture de
ce système de fichiers. Les objets communs du VFS, le superbloc pour un système de
fichiers monté, l'inode pour un fichier, la dentry pour un nom, le fichier ouvert pour un
descripteur, sont les mêmes pour tous.

```diagram
type: blocks
caption: Un seul jeu d'appels système ; le VFS aiguille vers le système de fichiers du chemin, qui décide où sont les données.
nodes:
  - {id: app, label: "cat, nginx, kubelet", sub: "open, read, stat", at: [2, 1], w: 2, style: ext}
  - {id: vfs, label: VFS, sub: "superbloc, inode, dentry", at: [2, 2], w: 2, style: accent}
  - {id: ext4, label: "ext4, XFS", sub: "/, données sur disque", at: [1, 3]}
  - {id: tmpfs, label: tmpfs, sub: "/tmp, /run : en RAM", at: [2, 3]}
  - {id: proc, label: "proc, sysfs", sub: "contenu calculé", at: [3, 3]}
  - {id: ovl, label: overlay, sub: "couches de répertoires", at: [4, 3]}
  - {id: disk, label: "/dev/vda1", sub: "blocs", at: [1, 4], style: store}
edges:
  - app -> vfs
  - vfs -> ext4
  - vfs -> tmpfs
  - vfs -> proc
  - vfs -> ovl
  - ext4 -> disk
```

`/proc/filesystems` liste les types que ce noyau connaît. Les types marqués `nodev` ne
demandent aucun périphérique bloc : dans la VM, `sysfs`, `tmpfs`, `proc`, `cgroup2`,
`overlay`, `devpts` et 18 autres. Les autres, `ext4`, `xfs`, `vfat`, `iso9660`, ont besoin
d'un disque.

Un signe trahit les systèmes de fichiers sans données : la taille. `stat` donne 0 octet
pour `/proc/loadavg` et `/proc/meminfo`, alors que `wc -c` compte 1475 octets dans le
second, parce que le contenu n'existe qu'au moment de la lecture. Un outil qui se fie à
la taille avant de lire, comme une copie qui réserve la place d'avance, se trompe sur ces
fichiers.

overlayfs mérite un détail, parce que tout conteneur en dépend. Il fusionne une couche
inférieure en lecture seule, les couches de l'image, et une couche supérieure en
écriture, propre au conteneur. Une lecture prend le fichier dans la couche la plus haute
qui le contient. Une écriture sur un fichier de la couche inférieure le copie d'abord
entier dans la couche supérieure : c'est le copy up. Une suppression ne peut pas toucher
la couche inférieure ; overlayfs pose alors dans la couche supérieure une marque
d'effacement, le whiteout, un fichier de périphérique caractère de numéro 0, 0. Le choix
entre ext4 et XFS, la journalisation et les volumes relèvent du domaine Stockage.

## Vérifie-le toi-même

Demande à `stat` le type de quelques points de montage. Prédis ce qu'il dira de la
racine, qui est un ext4.

```bash
stat -f -c "%n %T" / /proc /sys /tmp /sys/fs/cgroup
```

- `stat -f` : interroge le système de fichiers qui porte le chemin, pas le fichier.
- `-c "%n %T"` : affiche le chemin et le type en clair.

```console
/ ext2/ext3
/proc proc
/sys sysfs
/tmp tmpfs
/sys/fs/cgroup cgroup2fs
```

La racine apparaît en `ext2/ext3` : `stat` lit le numéro magique du superbloc, le même
pour ext2, ext3 et ext4. Monte maintenant un overlay à la main, comme le fait un runtime de
conteneurs.

```bash
cd /srv/lr03 && sudo mkdir -p ovl/bas ovl/haut ovl/travail ovl/vue && echo "version image" | sudo tee ovl/bas/config.txt ovl/bas/app >/dev/null
cd /srv/lr03 && sudo mount -t overlay overlay -o lowerdir=ovl/bas,upperdir=ovl/haut,workdir=ovl/travail ovl/vue && ls ovl/vue
```

- `mkdir -p` : crée les quatre répertoires, parents compris.
- `tee ovl/bas/config.txt ovl/bas/app` : écrit le même texte dans deux fichiers de la
  couche inférieure ; `>/dev/null` jette la copie sur la sortie standard.
- `mount -t overlay overlay` : monte un overlay ; le second `overlay` est un nom de source
  libre.
- `-o lowerdir=…,upperdir=…,workdir=…` : la couche lue, la couche écrite, et un
  répertoire de travail sur le même système de fichiers que la couche écrite.

```console
app
config.txt
```

Modifie un fichier et supprime l'autre à travers la vue, puis regarde les deux couches.

```bash
cd /srv/lr03 && echo "modifié dans le conteneur" | sudo tee ovl/vue/config.txt >/dev/null && sudo rm ovl/vue/app && ls -l ovl/bas ovl/haut && cat ovl/bas/config.txt ovl/vue/config.txt
```

- `ls -l ovl/bas ovl/haut` : liste les deux couches séparément.
- `cat` : affiche le fichier d'origine puis celui vu à travers l'overlay.

```console
ovl/bas:
total 8
-rw-r--r-- 1 root root 14 Dec  4 08:56 app
-rw-r--r-- 1 root root 14 Dec  4 08:56 config.txt

ovl/haut:
total 4
c--------- 2 root root 0, 0 Dec  4 08:56 app
-rw-r--r-- 1 root root   27 Dec  4 08:56 config.txt
version image
modifié dans le conteneur
```

La couche inférieure n'a pas changé. `config.txt` a été copié puis modifié en haut, et
`app` y est remplacé par un whiteout, le `c` de périphérique `0, 0` : il cache `app` dans
la vue.

## Idée reçue

« Supprimer un gros fichier dans un conteneur réduit la taille de l'image. » Le fichier
reste dans la couche inférieure, et la suppression ajoute un whiteout en haut. C'est
pour la même raison qu'une ligne `RUN rm` dans une couche séparée d'un Dockerfile ne
rend pas l'image plus légère.

## Relances probables

- **Pourquoi la première écriture sur un gros fichier est-elle lente dans un
  conteneur ?** Le copy up recopie tout le fichier dans la couche supérieure avant la
  première modification, même pour changer un octet.
- **Où voir les couches d'un conteneur ?** Dans les options du montage overlay,
  `lowerdir`, `upperdir` et `workdir`, que `findmnt -t overlay` affiche sur le nœud.
- **Que voit un conteneur de `/proc` ?** Un proc monté dans son propre PID namespace, qui
  ne montre que ses processus ; voir [[cld-namespaces-linux]] pour les namespaces, et
  [[iso-rootfs]] pour la racine d'un conteneur.

## Sources

- #link https://docs.kernel.org/filesystems/vfs.html#introduction — Overview of the Linux Virtual File System, « Introduction » : le VFS fournit l'interface de fichiers aux programmes et permet à des implémentations différentes de coexister.
- #link https://docs.kernel.org/filesystems/overlayfs.html#whiteouts-and-opaque-directories — Overlay Filesystem, « whiteouts and opaque directories » : une suppression crée un whiteout, un périphérique caractère de numéro 0/0, qui masque le nom de la couche inférieure.
- #link https://docs.kernel.org/filesystems/overlayfs.html#non-directories — Overlay Filesystem, « Non-directories » : un accès en écriture à un fichier de la couche inférieure le copie d'abord vers la couche supérieure (copy_up).
- #link https://man7.org/linux/man-pages/man5/proc_filesystems.5.html#DESCRIPTION — proc_filesystems(5) : liste des types de systèmes de fichiers connus du noyau, `nodev` pour ceux qui n'exigent pas de périphérique bloc.
- #link https://man7.org/linux/man-pages/man5/tmpfs.5.html#DESCRIPTION — tmpfs(5) : contenu en mémoire virtuelle, perdu au démontage.
- #link https://man7.org/linux/man-pages/man2/statfs.2.html#DESCRIPTION — statfs(2) : `EXT2_SUPER_MAGIC`, `EXT3_SUPER_MAGIC` et `EXT4_SUPER_MAGIC` valent tous 0xef53, d'où l'affichage `ext2/ext3` pour un ext4.
- #link https://github.com/opencontainers/image-spec/blob/main/layer.md#whiteouts — OCI Image Format, « Whiteouts » : une suppression dans une couche d'image s'enregistre comme un fichier marqueur `.wh.<nom>`, et le fichier d'origine reste dans la couche inférieure.
- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html#DESCRIPTION — pid_namespaces(7), « /proc and PID namespaces » : un `/proc` ne montre que les processus du PID namespace du processus qui l'a monté.
