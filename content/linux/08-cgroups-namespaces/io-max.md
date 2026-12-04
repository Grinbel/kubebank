---
id: iso-io-max
titre: "Comment limites-tu les entrées-sorties disque d'un groupe de processus, et quels sont les pièges ?"
niveau: 4
tags: [cgroups, io, writeback, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais poser une limite de débit disque par cgroup, et surtout que
tu sais pourquoi elle semble parfois ne rien faire. Il attend `io.max` par périphérique,
le rôle du cache de pages et de l'écriture différée, et la condition qui rend `io.weight`
efficace. Annoncer une limite à 1 Mo/s sans avoir vu qu'une écriture tamponnée passe à
1 Go/s est la réponse qui inquiète.

## Réponse en 30 secondes

Le contrôleur `io` limite le débit d'un cgroup par périphérique bloc, désigné par ses
numéros majeur et mineur : le fichier `io.max` accepte `rbps`, `wbps`, `riops` et `wiops`,
et systemd l'écrit pour `IOWriteBandwidthMax=`. La limite s'applique aux requêtes qui
atteignent réellement le disque. Une écriture tamponnée va d'abord dans le cache de pages
et rend la main tout de suite, à la vitesse de la mémoire ; le disque n'est touché qu'à
l'écriture différée, que le noyau attribue au cgroup propriétaire du fichier, ou à un
`fsync`. La limite se voit donc en E/S directes ou à la synchronisation. `io.weight`, lui,
ne répartit rien sans le modèle de coût iocost ou l'ordonnanceur BFQ.

## Comprendre

Dans la VM de labo, trois `dd` écrivent 5 Mo chacun dans une unité limitée par
`IOWriteBandwidthMax=/dev/vda 1M`. Avec `oflag=direct`, `dd` met 5,25 secondes et annonce
999 kB/s. Sans option, le même `dd` termine en 4 millisecondes, à 1,2 GB/s. Avec
`conv=fsync`, il revient à 5,25 secondes et 999 kB/s. La limite est la même dans les trois
cas ; ce qui change, c'est le moment où les octets atteignent le disque.

```diagram
type: blocks
caption: Une écriture tamponnée s'arrête au cache de pages ; la limite io.max ne freine que ce qui descend vers le disque, en E/S directe, au fsync ou à l'écriture différée.
nodes:
  - {id: dd, label: dd, sub: "cgroup lr08-io", at: [1, 1]}
  - {id: cache, label: cache de pages, sub: "1,2 GB/s", at: [2, 1], style: store}
  - {id: thr, label: io.max, sub: "254:0 wbps=1000000", at: [2, 2], style: accent}
  - {id: disque, label: /dev/vda, sub: "999 kB/s mesurés", at: [3, 2]}
edges:
  - dd -> cache: write tamponné
  - dd => thr: O_DIRECT
  - cache --> thr: fsync, écriture différée
  - thr -> disque
```

La limite est appliquée par blk-throttle, au niveau de la couche bloc, sur les requêtes
qui descendent vers le périphérique. systemd traduit `/dev/vda 1M` en `254:0 wbps=1000000` :
le chemin devient les numéros majeur et mineur du disque, et le suffixe `M` vaut
1 000 000 octets, en base 1000 et non 1024. L'écriture dans la partition `vda1` est bien
freinée par la limite posée sur le disque entier, que l'expérience mesure.

L'écriture différée est le piège. La documentation du noyau explique que le contrôleur `io`
travaille avec le contrôleur `memory` : les pages salies sont comptées dans le cgroup qui les
a écrites, et les entrées-sorties qui les vident sont attribuées au cgroup propriétaire de
l'inode. Cette attribution n'existe que sur les systèmes de fichiers qui la gèrent, ext2,
ext4, btrfs, f2fs et xfs ; sur les autres, tout le vidage est compté à la racine et échappe
à la limite. Quand plusieurs cgroups écrivent dans le même fichier, une partie des E/S est
mal attribuée. Le `fsync` de l'expérience force le vidage pendant que `dd` est encore dans
son cgroup, d'où la mesure à 999 kB/s.

`io.weight` vaut `default 100` sur la VM, mais n'y fait rien : la répartition par poids
vient du modèle de coût iocost ou de BFQ. Ici, l'ordonnanceur de `vda` est `none` et
`io.cost.qos` est vide, donc seules les limites absolues de `io.max` s'appliquent.

## Vérifie-le toi-même

Pose la limite sur une unité qui dort, et lis ce que systemd a écrit.

```bash
sudo systemd-run --unit lr08-iolim -p "IOWriteBandwidthMax=/dev/vda 1M" sleep 60
cat /sys/fs/cgroup/system.slice/lr08-iolim.service/io.max
cat /sys/fs/cgroup/system.slice/lr08-iolim.service/io.weight
ls -l /dev/vda
cat /sys/fs/cgroup/system.slice/cgroup.subtree_control
sudo systemctl stop lr08-iolim
```

- `--unit` : donne un nom fixe à l'unité transitoire.
- `-p "IOWriteBandwidthMax=/dev/vda 1M"` : plafond d'écriture de 1 Mo par seconde sur le disque `vda`.
- `ls -l /dev/vda` : affiche les numéros majeur et mineur du périphérique.

```console
Running as unit: lr08-iolim.service; invocation ID: 405840a0ce7142a1b41e60411b21c4fb
254:0 rbps=max wbps=1000000 riops=max wiops=max
default 100
brw-rw---- 1 root disk 254, 0 Dec  4 08:35 /dev/vda
cpu io memory pids
```

`io` est maintenant activé sous `system.slice`, parce qu'une unité en a besoin. Prédis la
durée d'une écriture directe de 5 Mo sous cette limite.

```bash
sudo systemd-run --scope --unit lr08-io -p "IOWriteBandwidthMax=/dev/vda 1M" dd if=/dev/zero of=/srv/lr08/essai.bin bs=1M count=5 oflag=direct
```

- `--scope` : lance la commande au premier plan, dans un scope, avec sa sortie dans le terminal.
- `dd if=/dev/zero of=…` : copie des zéros dans le fichier.
- `bs=1M count=5` : cinq blocs de 1 Mio.
- `oflag=direct` : ouvre le fichier avec `O_DIRECT`, sans passer par le cache de pages.

```console
Running as unit: lr08-io.scope; invocation ID: 73a8832487e04884af7b409b4594ce12
5+0 records in
5+0 records out
5242880 bytes (5.2 MB, 5.0 MiB) copied, 5.24724 s, 999 kB/s
```

Recommence en écriture tamponnée, puis en écriture tamponnée terminée par un `fsync`.

```bash
sudo systemd-run --scope --unit lr08-io2 -p "IOWriteBandwidthMax=/dev/vda 1M" dd if=/dev/zero of=/srv/lr08/essai2.bin bs=1M count=5
sudo systemd-run --scope --unit lr08-io3 -p "IOWriteBandwidthMax=/dev/vda 1M" dd if=/dev/zero of=/srv/lr08/essai3.bin bs=1M count=5 conv=fsync
```

- `conv=fsync` : appelle `fsync()` à la fin, ce qui oblige à écrire les données sur le disque avant de terminer.

```console
Running as unit: lr08-io2.scope; invocation ID: fcdeafbeb7924d2eafb3eeee299bada8
5+0 records in
5+0 records out
5242880 bytes (5.2 MB, 5.0 MiB) copied, 0.00432073 s, 1.2 GB/s
Running as unit: lr08-io3.scope; invocation ID: 3c30157b161049589aefc41870a99243
5+0 records in
5+0 records out
5242880 bytes (5.2 MB, 5.0 MiB) copied, 5.24819 s, 999 kB/s
```

Vérifie enfin pourquoi `io.weight` n'agirait pas ici.

```bash
cat /sys/block/vda/queue/scheduler; wc -c < /sys/fs/cgroup/io.cost.qos
```

- `/sys/block/vda/queue/scheduler` : l'ordonnanceur d'E/S du disque, entre crochets.
- `wc -c` : compte les octets du fichier, ici zéro.

```console
[none] 
0
```

Supprime les fichiers d'essai avec `sudo rm /srv/lr08/essai*.bin`.

## Idée reçue

« `IOWriteBandwidthMax=` limite tout ce que le service écrit. » L'écriture tamponnée de
l'expérience passe à 1,2 GB/s malgré une limite de 1 Mo/s, parce qu'elle s'arrête au cache
de pages. La limite rattrape les données plus tard, à l'écriture différée ou au `fsync`, et
seulement si le système de fichiers attribue le vidage au cgroup.

## Relances probables

- **Pourquoi une base de données limitée en E/S peut-elle bloquer au `fsync` ?** Ses
  écritures tamponnées ont rempli le cache ; le `fsync` doit les vider à travers la limite,
  et le temps se paie d'un coup.
- **Comment voir qu'un cgroup souffre des E/S ?** Avec son fichier `io.pressure`, qui
  mesure le temps passé à attendre le disque ; voir [[iso-voisin-bruyant]].
- **Peut-on limiter un volume logique LVM ?** La limite vise un périphérique bloc ; systemd
  accepte aussi un fichier et prend alors le périphérique qui porte son système de fichiers.

## Ce qui distingue une réponse senior

Un senior mesure avant d'annoncer : il teste la limite avec `oflag=direct` et avec un
`fsync`, comme ici, parce qu'une écriture tamponnée donne toujours un chiffre flatteur. Il
sait que la limite est non conservatrice, appliquée même quand le disque est libre, donc
qu'un plafond trop bas rallonge chaque sauvegarde et chaque `fsync`. Il préfère, quand le
noyau et le matériel le permettent, une protection par poids ou par latence à un plafond
absolu, et il vérifie que le système de fichiers gère l'écriture différée par cgroup avant
de compter dessus.

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#io — Control Group v2, « IO » : limites absolues par blk-throttle sur tous les périphériques, répartition par poids par iocost ou BFQ.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#io-interface-files — « IO Interface Files » : `io.max` par `$MAJ:$MIN` avec `rbps`, `wbps`, `riops`, `wiops`, et `io.weight` à `default 100`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#writeback — « Writeback » : le vidage du cache est attribué au cgroup de l'inode, seulement sur ext2, ext4, btrfs, f2fs et xfs, et mal attribué quand plusieurs cgroups écrivent le même fichier.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#IOReadBandwidthMax=device%20bytes — systemd.resource-control(5), version 257, `IOWriteBandwidthMax=` : limite non conservatrice par périphérique, suffixes en base 1000, écrit `io.max`, chemin de fichier accepté.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_DIRECT` : les E/S contournent autant que possible le cache de pages.
