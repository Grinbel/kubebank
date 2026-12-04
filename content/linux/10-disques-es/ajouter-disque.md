---
id: blk-ajouter-disque
titre: "Comment ajoutes-tu un disque de données à une VM, de bout en bout ?"
niveau: 2
tags: [disque, fstab, mkfs, nofail]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une procédure complète et sûre : repérer le bon disque sans se tromper,
créer le système de fichiers, le monter de façon durable, donner les droits, et vérifier
que la machine redémarre même si le disque manque. Il écoute surtout comment tu identifies
le disque, parce qu'un `mkfs` sur le mauvais périphérique efface des données. Formater
« le disque qui vient d'apparaître en `sdb` » sans le vérifier inquiète.

## Réponse en 30 secondes

Une fois le volume attaché, je le repère par sa taille et son numéro de série dans
`lsblk` et dans `/dev/disk/by-id`, jamais par son seul nom. Je crée le système de fichiers
avec `mkfs.ext4 -L`, sur le disque entier pour un disque de données. Je crée le point de
montage, j'ajoute dans `fstab` une ligne par UUID avec `nofail`, je vérifie avec
`findmnt --verify`, je recharge systemd et je monte avec `mount -a`. Je règle enfin
propriétaire et droits sur un sous-répertoire. Avec `nofail`, si le disque disparaît, la
machine démarre quand même.

## Comprendre

Dans un clone jetable de la VM de labo, on attache à chaud un disque de 2 Gio, avec le
numéro de série `vol0lr10donnees`, comme un fournisseur cloud attache un volume. Le noyau
l'annonce aussitôt : `virtio_blk virtio5: [vdb] 4194304 512-byte logical blocks (2.15
GB/2.00 GiB)`. udev crée dans la foulée le lien `/dev/disk/by-id/virtio-vol0lr10donnees`.

```diagram
type: sequence
caption: Du volume attaché au montage durable ; seul le lien par numéro de série ou l'UUID désignent le disque sans ambiguïté.
actors: [hyperviseur, noyau, udev, admin, systemd]
steps:
  - hyperviseur -> noyau: attache vdb, série vol0lr10donnees
  - noyau -> udev: événement add vdb
  - udev -> udev: lien by-id/virtio-vol0lr10donnees
  - admin -> noyau: mkfs.ext4 -L donnees
  - admin -> systemd: ligne fstab UUID, nofail
  - note systemd: daemon-reload régénère l'unité
  - systemd => noyau: monte /srv/donnees
```

Le premier risque est de formater le mauvais disque. Le nom `vdb` dit seulement que c'est
le deuxième disque virtio découvert. La taille, le numéro de série et l'absence de système
de fichiers dans `lsblk -o NAME,SIZE,TYPE,SERIAL,FSTYPE` lèvent le doute, et le lien
`/dev/disk/by-id/virtio-<série>` permet de taper la commande sur un nom qui ne peut pas
désigner un autre disque. Chez un fournisseur cloud, ce numéro porte l'identifiant du
volume.

Faut-il partitionner ? Pour un disque de données qui ne sert qu'à un système de fichiers,
le disque entier suffit : on supprime une couche, et un agrandissement futur se limite à
`resize2fs`. Une table de partitions reste utile quand le disque doit porter plusieurs
systèmes ou être lu par d'autres outils. Le partitionnement et LVM relèvent du domaine
Stockage.

La ligne de `fstab` désigne le système par son UUID, porte `nofail` et l'ordre de
vérification 2. Après l'avoir écrite, deux pièges guettent. systemd travaille sur des unités
générées depuis `fstab`, et tant qu'on n'a pas lancé `systemctl daemon-reload`, il garde
l'ancienne version ; `findmnt --verify` le signale. Ensuite, un système de fichiers tout neuf
appartient à root avec le mode 755 : personne d'autre n'y écrit. On crée donc un
sous-répertoire pour l'équipe, avec le groupe et le bit setgid, qui fait hériter le groupe
aux fichiers créés dedans.

Reste la vérification qui compte : redémarrer sans le disque. Dans le clone, le disque est
détaché puis la machine redémarre. `multi-user.target` est atteinte à 5,8 secondes et ssh
répond. systemd attend quand même le périphérique en arrière-plan, puis abandonne au bout de
90 secondes : « Timed out waiting for device », puis « Dependency failed for
srv-donnees.mount ». Pendant cette attente, `systemctl is-system-running` répond `starting`,
puis `running`. Sans `nofail`, le même échec aurait fait basculer le démarrage en mode
d'urgence, comme le montre [[blk-fstab]].

## Vérifie-le toi-même

Côté hyperviseur, crée un disque et attache-le à ton clone avec un numéro de série.

```bash
sudo qemu-img create -f qcow2 /var/lib/libvirt/images/sysbank/sb-linux-lr10-donnees.qcow2 2G
virsh -c qemu:///system attach-disk sb-linux-lr10 /var/lib/libvirt/images/sysbank/sb-linux-lr10-donnees.qcow2 vdb \
  --driver qemu --subdriver qcow2 --targetbus virtio --serial vol0lr10donnees --live
```

- `qemu-img create -f qcow2 … 2G` : crée une image disque de 2 Gio au format qcow2.
- `virsh -c qemu:///system` : se connecte à l'instance libvirt du système, celle des VM du labo.
- `attach-disk … vdb` : attache l'image à la VM, avec `vdb` comme nom suggéré.
- `--driver qemu --subdriver qcow2` : le format de l'image.
- `--targetbus virtio` : la présente comme disque virtio.
- `--serial vol0lr10donnees` : le numéro de série vu par la VM.
- `--live` : à chaud, sans l'inscrire dans la définition permanente de la VM.

Dans la VM, prédis le nom du lien que udev aura créé.

```bash
lsblk -e 7,11 -o NAME,SIZE,TYPE,SERIAL,FSTYPE,MOUNTPOINTS
ls -l /dev/disk/by-id/
```

- `-e 7,11` : exclut les disques en boucle et le lecteur de CD.
- `-o …,SERIAL,FSTYPE` : ajoute le numéro de série et le type de système de fichiers.
- `ls -l /dev/disk/by-id/` : liste en format long les liens stables créés par udev, avec leur cible.

```console
NAME     SIZE TYPE SERIAL          FSTYPE MOUNTPOINTS
vda       12G disk                        
├─vda1  11.9G part                 ext4   /
├─vda14    3M part                        
└─vda15  124M part                 vfat   /boot/efi
vdb        2G disk vol0lr10donnees        
total 0
lrwxrwxrwx 1 root root 9 Dec  4 09:14 ata-QEMU_DVD-ROM_QM00001 -> ../../sr0
lrwxrwxrwx 1 root root 9 Dec  4 09:17 virtio-vol0lr10donnees -> ../../vdb
```

Crée le système de fichiers sur le lien stable, puis lis son UUID.

```bash
sudo mkfs.ext4 -L donnees /dev/disk/by-id/virtio-vol0lr10donnees
sudo blkid /dev/vdb
```

- `mkfs.ext4 -L donnees` : crée un système ext4 avec l'étiquette `donnees`.
- `blkid` : affiche l'étiquette, l'UUID et le type.

```console
mke2fs 1.47.2 (1-Jan-2025)
[…]
Creating filesystem with 524288 4k blocks and 131072 inodes
Filesystem UUID: d1d2e768-f256-4398-a1c7-d537d4875d76
[…]
/dev/vdb: LABEL="donnees" UUID="d1d2e768-f256-4398-a1c7-d537d4875d76" BLOCK_SIZE="4096" TYPE="ext4"
```

Ajoute la ligne de montage et vérifie-la avant de monter.

```bash
sudo mkdir /srv/donnees
echo "UUID=d1d2e768-f256-4398-a1c7-d537d4875d76 /srv/donnees ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
sudo findmnt --verify
```

- `tee -a` : ajoute la ligne à la fin du fichier au lieu de l'écraser.
- `findmnt --verify` : contrôle `/etc/fstab`.

```console
UUID=d1d2e768-f256-4398-a1c7-d537d4875d76 /srv/donnees ext4 defaults,nofail 0 2
   [W] your fstab has been modified, but systemd still uses the old version;
       use 'systemctl daemon-reload' to reload

0 parse errors, 0 errors, 1 warning
```

```bash
sudo systemctl daemon-reload
sudo mount -a
df -hT /srv/donnees
systemctl show srv-donnees.mount -p WantedBy -p RequiredBy
```

- `daemon-reload` : relance les générateurs, dont celui de `fstab`.
- `mount -a` : monte toutes les lignes qui ne portent pas `noauto`.
- `df -hT` : taille et type du système monté.
- `systemctl show … -p` : n'affiche que les propriétés demandées de l'unité générée.

```console
Filesystem     Type  Size  Used Avail Use% Mounted on
/dev/vdb       ext4  2.0G  536K  1.8G   1% /srv/donnees
RequiredBy=
WantedBy=local-fs.target
```

Donne enfin un répertoire à l'équipe `dev`.

```bash
sudo install -d -o alice -g dev -m 2770 /srv/donnees/projet
sudo -u alice touch /srv/donnees/projet/essai
sudo ls -l /srv/donnees /srv/donnees/projet
```

- `install -d -o alice -g dev` : crée le répertoire avec ce propriétaire et ce groupe.
- `-m 2770` : droits complets pour le propriétaire et le groupe, aucun pour les autres, et
  le bit setgid, le chiffre 2, pour que les fichiers créés héritent du groupe `dev`.
- `sudo -u alice touch` : crée un fichier en tant qu'`alice`.

```console
/srv/donnees:
total 20
drwx------ 2 root  root 16384 Dec  4 09:17 lost+found
drwxrws--- 2 alice dev   4096 Dec  4 09:18 projet

/srv/donnees/projet:
total 0
-rw-rw-r-- 1 alice dev 0 Dec  4 09:18 essai
```

Côté hyperviseur, détache le disque, redémarre le clone, et attends la fin du démarrage.

```bash
virsh -c qemu:///system detach-disk sb-linux-lr10 vdb --live
```

- `detach-disk … vdb --live` : retire le disque à chaud.

```bash
sudo systemctl reboot
```

- `systemctl reboot` : redémarre la VM proprement.

```bash
journalctl -b -o short-monotonic --no-pager | grep -E "d1d2e768|donnees" | head
systemctl show multi-user.target -p ActiveEnterTimestampMonotonic
```

- `journalctl -b` : le journal du démarrage en cours.
- `-o short-monotonic` : horodate en secondes depuis le démarrage.
- `--no-pager` : écrit tout sans pagineur ; `head` garde les dix premières lignes.
- `grep -E "d1d2e768|donnees"` : expression étendue, garde les lignes qui citent l'UUID ou le point de montage.
- `ActiveEnterTimestampMonotonic` : l'instant, en microsecondes depuis le démarrage, où la
  cible a été atteinte.

```console
[    2.943278] labo systemd[1]: Expecting device dev-disk-by\x2duuid-d1d2e768\x2df256\x2d4398\x2da1c7\x2dd537d4875d76.device - /dev/disk/by-uuid/d1d2e768-f256-4398-a1c7-d537d4875d76...
[   92.660430] labo systemd[1]: dev-disk-by\x2duuid-d1d2e768\x2df256\x2d4398\x2da1c7\x2dd537d4875d76.device: Job dev-disk-by\x2duuid-d1d2e768\x2df256\x2d4398\x2da1c7\x2dd537d4875d76.device/start timed out.
[   92.660450] labo systemd[1]: Timed out waiting for device dev-disk-by\x2duuid-d1d2e768\x2df256\x2d4398\x2da1c7\x2dd537d4875d76.device - /dev/disk/by-uuid/d1d2e768-f256-4398-a1c7-d537d4875d76.
[   92.660523] labo systemd[1]: Dependency failed for systemd-fsck@dev-disk-by\x2duuid-d1d2e768\x2df256\x2d4398\x2da1c7\x2dd537d4875d76.service - File System Check on /dev/disk/by-uuid/d1d2e768-f256-4398-a1c7-d537d4875d76.
[   92.660542] labo systemd[1]: Dependency failed for srv-donnees.mount - /srv/donnees.
[…]
ActiveEnterTimestampMonotonic=5849983
```

La cible multi-utilisateur est atteinte à 5,8 secondes ; le disque absent n'échoue qu'à
92 secondes, sans rien bloquer.

## Idée reçue

« Une fois monté et inscrit dans `fstab`, le disque est en place. » Tant que le démarrage
sans lui n'a pas été essayé, rien ne le prouve : une faute de frappe dans l'UUID ou un
`nofail` oublié ne se révèle qu'au redémarrage, souvent la nuit d'une maintenance, sur une
machine sans console.

## Relances probables

- **Comment retrouver ce volume si la VM en a dix ?** Par le numéro de série dans
  `/dev/disk/by-id`, qui porte l'identifiant du volume chez le fournisseur, voir
  [[blk-noms-nvme-cloud]].
- **Et pour l'agrandir plus tard ?** Sans partition, il n'y a que deux couches :
  agrandir le volume, puis `resize2fs`. Le cas à trois couches est [[blk-agrandir-racine]].
- **Pourquoi un `lost+found` ?** Chaque système ext4 en a un à sa racine, avec des blocs
  déjà réservés, pour que `e2fsck` y range les fichiers retrouvés sans nom après une
  corruption, sans avoir à allouer de place sur un disque abîmé.

## Sources

- #link https://manpages.debian.org/trixie/libvirt-clients/virsh.1.en.html#attach-disk — virsh(1), Debian trixie, `attach-disk` : options `--driver`, `--subdriver`, `--targetbus`, `--serial` et `--live`.
- #link https://man7.org/linux/man-pages/man8/mke2fs.8.html#OPTIONS — mke2fs(8), option `-L` : étiquette du système de fichiers.
- #link https://man7.org/linux/man-pages/man5/fstab.5.html#DESCRIPTION — fstab(5) : désigner la source par UUID ou LABEL, parce que les noms de périphérique dépendent de l'ordre de détection.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.mount.html#nofail — systemd.mount(5), `nofail` : le démarrage continue sans attendre le montage, quelle que soit son issue.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-fstab-generator.html — systemd-fstab-generator(8) : les unités sont régénérées au démarrage et au rechargement de systemd.
- #link https://man7.org/linux/man-pages/man7/inode.7.html#DESCRIPTION — inode(7), bit set-group-ID d'un répertoire : les fichiers créés dedans héritent du groupe du répertoire.
- #link https://man7.org/linux/man-pages/man8/mklost+found.8.html#DESCRIPTION — mklost+found(8) : un répertoire `lost+found` à la racine de chaque système ext4, aux blocs préalloués pour que `e2fsck` y range ce qu'il récupère.
