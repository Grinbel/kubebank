---
id: boot-udev
titre: "Qui crée /dev/vda, /dev/disk/by-uuid et le nom enp1s0 ?"
niveau: 3
tags: [udev, devtmpfs, peripheriques, reseau]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares les rôles : le noyau détecte le périphérique, lui donne un
nom selon l'ordre de découverte et crée son nœud, puis udev ajoute des liens stables et
renomme les interfaces réseau. Il attend `udevadm info` et `udevadm monitor` pour le
diagnostic. Croire que `/dev` est un dossier ordinaire du disque, ou que `eth0` est le nom
« normal » d'une carte, montre une image d'avant systemd.

## Réponse en 30 secondes

`/dev` est un devtmpfs, un système de fichiers en mémoire où le noyau crée un nœud pour
chaque périphérique qu'il détecte, avec un nom qui dépend de l'ordre de découverte, comme
`vda`. À chaque ajout ou retrait, le noyau émet un uevent. systemd-udevd le reçoit,
applique ses règles, fixe les droits et crée des liens stables : `/dev/disk/by-uuid`,
`by-partuuid`, `by-path`. Pour le réseau, la carte apparaît sous le nom `eth0` donné par le
noyau, et udev la renomme selon un schéma de nommage prévisible, ici `enp1s0`, tiré de son
emplacement PCI. `udevadm info` affiche les propriétés d'un périphérique et
`udevadm monitor` les événements en direct.

## Comprendre

Sur la VM de labo, `findmnt /dev` montre une source `udev` de type `devtmpfs` : rien de
`/dev` n'est sur le disque. Le disque virtuel s'appelle `vda`, un nom que le noyau a
attribué dans l'ordre où il a découvert les disques.
`/dev/disk/by-uuid/1754ee4a-…` pointe vers `../../vda1` : ce lien, créé par udev, suit la
partition même si elle change de nom au prochain démarrage.

```diagram
type: sequence
caption: Le noyau crée le nœud et annonce l'événement ; udev applique ses règles, puis ajoute liens et noms stables.
actors: [noyau, devtmpfs, systemd-udevd, règles]
steps:
  - noyau -> devtmpfs: crée /dev/vda, nom par ordre
  - noyau -> systemd-udevd: uevent add (KERNEL)
  - systemd-udevd -> règles: blkid, net_id, path_id
  - systemd-udevd -> devtmpfs: liens by-uuid, droits
  - note systemd-udevd: renomme eth0 en enp1s0
  - systemd-udevd --> systemd-udevd: événement traité (UDEV)
```

La page udev(7) résume ce partage : le noyau donne des noms imprévisibles, fondés sur
l'ordre de découverte, et udev fournit des liens et des noms d'interface stables, fondés
sur les propriétés du périphérique. Les règles se trouvent dans `/usr/lib/udev/rules.d/`
et `/etc/udev/rules.d/`, avec la même logique de surcharge par nom que les autres fichiers
de systemd. Les liens `by-uuid` viennent de l'identifiant du système de fichiers, lu par
le module intégré `blkid` ; `by-partuuid` vient de la table de partitions GPT ; `by-path`
vient de l'emplacement sur le bus.

Les cartes réseau suivent le même principe, avec un renommage. Sur la console série d'un
clone, le noyau annonce `virtio_net virtio0 enp1s0: renamed from eth0` pendant
l'initramfs. Le module intégré `net_id` calcule plusieurs noms candidats :
`ID_NET_NAME_PATH=enp1s0`, `en` pour Ethernet, `p1` pour le bus PCI 1, `s0` pour
l'emplacement 0, et `ID_NET_NAME_MAC=enx525400ff1b4b` d'après l'adresse MAC. Le fichier
`/usr/lib/systemd/network/99-default.link` fixe l'ordre de préférence,
`NamePolicy=keep kernel database onboard slot path` : sans nom de carte mère ni
d'emplacement, c'est le nom de chemin qui l'emporte ici. Le schéma `v257` est indiqué par `ID_NET_NAMING_SCHEME`.

Ce schéma a une version parce qu'il évolue : les notes de publication de Debian 13
préviennent que des interfaces peuvent changer de nom en passant de bookworm à trixie, et
recommandent de tester avec `udevadm test-builtin net_setup_link` avant la mise à jour.
Sur une machine distante sans console, une interface renommée et un fichier réseau qui
cite l'ancien nom coupent l'accès.

## Vérifie-le toi-même

Regarde ce qu'est `/dev` et où pointent les liens par UUID.

```bash
findmnt /dev
ls -l /dev/disk/by-uuid
```

- `findmnt /dev` : affiche le montage de `/dev`, sa source et son type.
- `ls -l` : affiche les liens symboliques et leur cible.

```console
TARGET SOURCE FSTYPE   OPTIONS
/dev   udev   devtmpfs rw,nosuid,relatime,size=996356k,nr_inodes=249089,mode=755,inode64
total 0
lrwxrwxrwx 1 root root 10 Dec  4 08:35 1754ee4a-7ecc-4d3a-97dd-b20eea74dce8 -> ../../vda1
lrwxrwxrwx 1 root root 11 Dec  4 08:35 1C61-189E -> ../../vda15
lrwxrwxrwx 1 root root  9 Dec  4 08:35 2026-12-04-09-35-48-00 -> ../../sr0
[…]
```

Interroge udev sur le disque.

```bash
udevadm info /dev/vda | grep -E "^[NS]:|ID_PATH=|ID_PART_TABLE_TYPE"
```

- `udevadm info` : affiche ce que udev sait du périphérique ; `N:` est le nœud, `S:` un
  lien, `E:` une propriété.
- `grep -E` : garde le nœud, les liens et deux propriétés.

```console
N: vda
S: disk/by-path/virtio-pci-0000:04:00.0
S: disk/by-path/pci-0000:04:00.0
S: disk/by-diskseq/1
E: ID_PATH=pci-0000:04:00.0
E: ID_PART_TABLE_TYPE=gpt
```

Interroge la carte réseau.

```bash
udevadm info /sys/class/net/enp1s0 | grep -E "ID_NET_NAME|ID_PATH=|ID_NET_NAMING"
```

- `/sys/class/net/enp1s0` : le chemin sysfs de l'interface, car elle n'a pas de nœud dans
  `/dev`.

```console
E: ID_NET_NAMING_SCHEME=v257
E: ID_NET_NAME_MAC=enx525400ff1b4b
E: ID_NET_NAME_PATH=enp1s0
E: ID_PATH=pci-0000:01:00.0
E: ID_NET_NAME=enp1s0
```

Dans un clone, observe les deux événements, celui du noyau et celui d'udev, à la création
d'une interface. Prédis lequel arrive en premier.

```bash
sudo timeout 4 udevadm monitor --kernel --udev --subsystem-match=net &
sudo ip link add lr07d type dummy
sudo ip link del lr07d
```

- `timeout 4` : arrête le moniteur au bout de quatre secondes.
- `--kernel` et `--udev` : affichent l'événement brut du noyau et celui qu'udev émet après
  ses règles.
- `--subsystem-match=net` : seulement les interfaces réseau.
- `&` : lance le moniteur en arrière-plan.

```console
monitor will print the received events for:
UDEV - the event which udev sends out after rule processing
KERNEL - the kernel uevent

KERNEL[20.946728] add      /devices/virtual/net/lr07d (net)
UDEV  [20.954225] add      /devices/virtual/net/lr07d (net)
KERNEL[22.963034] remove   /devices/virtual/net/lr07d (net)
UDEV  [22.963630] remove   /devices/virtual/net/lr07d (net)
```

L'événement `UDEV` suit de quelques millisecondes l'événement `KERNEL` : c'est le temps
d'appliquer les règles.

## Idée reçue

« `/dev/sdb` désignera toujours le même disque. » Le noyau nomme les disques dans l'ordre
où il les découvre, et un disque ajouté ou détecté plus tôt décale les lettres. Dans
fstab, un script ou un volume cloud, on désigne un disque par `UUID=`, `PARTUUID=` ou un
lien `/dev/disk/by-*`.

## Relances probables

- **Comment donner un nom fixe à une interface ?** Un fichier `.link` de systemd, avec une
  section `[Match]` sur l'adresse MAC et `Name=`, qu'udev applique au renommage.
- **Pourquoi la racine n'est-elle pas trouvée au démarrage ?** udev tourne déjà dans
  l'initramfs ; si le pilote manque, le lien attendu par `root=` n'apparaît jamais, voir
  [[boot-initramfs]].
- **Qu'est-ce qu'un namespace réseau voit de ces interfaces ?** Chaque namespace a ses
  propres interfaces ; voir [[cld-namespaces-linux]].

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/udev.html#Description — udev(7) : le noyau assigne des noms selon l'ordre de découverte ; udev reçoit les uevents, gère les droits des nœuds, crée des liens et renomme les interfaces.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.net-naming-scheme.html#ID_NET_NAME_PATH=prefixcbus_id — systemd.net-naming-scheme(7), `ID_NET_NAME_PATH=` et suivants : les noms calculés par `net_id`, et des schémas versionnés qui peuvent changer les noms.
- #link https://www.debian.org/releases/trixie/release-notes/issues.en.html#network-interface-names-may-change — Notes de publication de Debian 13, « Network interface names may change » : risque de renommage en passant à systemd 257, test avec `udevadm test-builtin net_setup_link`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.link.html#NamePolicy= — systemd.link(5), `NamePolicy=` et `Name=` : l'ordre des politiques de nommage et le nom fixé par un fichier `.link`.
- #link https://www.freedesktop.org/software/systemd/man/257/udevadm.html — udevadm(8) : sous-commandes `info`, `monitor` et `test-builtin`, et options `--kernel`, `--udev`, `--subsystem-match`.
