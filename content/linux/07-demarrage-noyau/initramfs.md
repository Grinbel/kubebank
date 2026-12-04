---
id: boot-initramfs
titre: "À quoi sert l'initramfs, et quand faut-il le régénérer ?"
niveau: 2
tags: [initramfs, demarrage, modules, debian]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend le problème que l'initramfs résout : le noyau doit lire la racine avant
d'avoir accès aux pilotes rangés sur cette racine. Il vérifie que tu sais quand le
régénérer, après un changement qui touche l'accès à la racine, et avec quel outil sur ta
distribution. Penser que l'initramfs est une sauvegarde de `/boot`, ou qu'il se met à
jour tout seul après n'importe quelle modification, est la réponse qui inquiète.

## Réponse en 30 secondes

L'initramfs est une archive cpio que le chargeur place en mémoire à côté du noyau. Le
noyau la décompresse et en fait une racine provisoire, puis lance son `/init`. Ce
programme charge les pilotes nécessaires pour atteindre la vraie racine, disque NVMe ou
virtio, LVM, chiffrement LUKS, réseau pour une racine NFS, monte cette racine et lui passe
la main. Sur Debian, il est fabriqué par initramfs-tools : `update-initramfs -u` le
régénère et `lsinitramfs` en liste le contenu. On le régénère après un changement qui
concerne le chemin vers la racine : un module à charger tôt, une configuration de
chiffrement ou de LVM, un nouveau pilote de stockage. L'installation d'un noyau le
fabrique automatiquement.

## Comprendre

Sur la VM de labo, `/boot/initrd.img-6.12.118+deb13-cloud-amd64` pèse 22 Mo et contient
525 fichiers. On y trouve les modules `virtio_blk` pour le disque de la VM, les modules
NVMe pour d'autres machines, la configuration de LVM et ses règles udev, un shell et
`run-init`. L'image est générique parce que `/etc/initramfs-tools/initramfs.conf` vaut
`MODULES=most` : elle embarque la plupart des pilotes de stockage, pour démarrer même si
le disque change de type. Le même fichier fixe `COMPRESS=zstd` : l'image
principale est compressée, et `file` ne reconnaît au début du fichier qu'une archive cpio
non compressée, placée devant.

```diagram
type: sequence
caption: Le /init de l'initramfs fait le travail que le noyau ne peut pas faire seul, puis exécute systemd sur la vraie racine.
actors: [noyau, init initramfs, udev, vraie racine]
steps:
  - noyau -> init initramfs: décompresse le cpio, lance /init
  - init initramfs -> udev: démarre systemd-udevd
  - udev -> udev: charge virtio_blk, voit vda1
  - init initramfs -> vraie racine: fsck puis mount ro (root=)
  - init initramfs => vraie racine: run-init /sbin/init
  - note vraie racine: systemd devient le PID 1
```

La console série d'un clone montre ce trajet ligne par ligne. Après `Run /init as init
process`, le script annonce `Starting systemd-udevd`, les pilotes détectent le disque
`vda` et ses partitions, puis s'enchaînent les phases `init-premount`, `local-top`,
`local-premount`, un `fsck` de `/dev/vda1`, le montage en lecture seule et
`init-bottom`. Chacune de ces phases est un dossier de scripts dans l'image, et le
paramètre `break=` de la ligne de commande ouvre un shell juste avant l'une d'elles :
c'est l'outil de diagnostic quand la racine n'est pas trouvée.

Le contenu de l'image est figé au moment de sa création. Un module ajouté à
`/etc/initramfs-tools/modules`, une ligne modifiée dans `/etc/crypttab` ou un nouveau
volume racine en LVM ne comptent qu'après `update-initramfs -u`, qui reconstruit l'image
du noyau le plus récent, ou celle de la version donnée par `-k`. Les paquets qui fournissent des morceaux de l'image le font eux-mêmes :
sur le labo, `lvm2`, `udev`, `kmod` ou `xfsprogs` déclarent un déclencheur dpkg
`update-initramfs`, et un nouveau noyau fabrique sa propre image. L'oubli classique est une modification manuelle, comme l'ajout d'un
pilote à charger tôt, suivie d'un redémarrage sur l'ancienne image.

D'autres distributions utilisent dracut à la place d'initramfs-tools, avec `dracut -f` et
`lsinitrd`, mais le principe reste le même. Le noyau sait aussi démarrer sans initramfs si
le pilote du disque et le système de fichiers sont compilés en dur : c'est rare sur une
distribution générique, qui préfère des modules.

## Vérifie-le toi-même

Compte les fichiers de l'image et cherche les pilotes de disque virtuel.

```bash
sudo lsinitramfs /boot/initrd.img-$(uname -r) | wc -l
sudo lsinitramfs /boot/initrd.img-$(uname -r) | grep -E "virtio_blk|^init$|run-init"
```

- `lsinitramfs` : liste le contenu d'une image initramfs.
- `$(uname -r)` : remplacé par la version du noyau en cours.
- `wc -l` : compte les lignes.
- `grep -E` : garde les lignes qui correspondent à l'expression étendue.

```console
525
usr/lib/modules/6.12.118+deb13-cloud-amd64/kernel/drivers/block/virtio_blk.ko.xz
init
usr/bin/run-init
```

Dans un clone, ajoute le module `dummy`, absent de l'image, à la liste des modules à
charger tôt. Prédis s'il apparaît avant ou après `update-initramfs`.

```bash
sudo lsinitramfs /boot/initrd.img-$(uname -r) | grep -c dummy
echo dummy | sudo tee -a /etc/initramfs-tools/modules
sudo update-initramfs -u
sudo lsinitramfs /boot/initrd.img-$(uname -r) | grep dummy
```

- `grep -c` : compte les lignes trouvées, ici 0.
- `tee -a` : ajoute la ligne en fin de fichier, avec les droits de `sudo`.
- `update-initramfs -u` : met à jour l'image du noyau le plus récent.

```console
0
dummy
update-initramfs: Generating /boot/initrd.img-6.12.118+deb13-cloud-amd64
usr/lib/modules/6.12.118+deb13-cloud-amd64/kernel/drivers/net/dummy.ko.xz
```

Après redémarrage, `lsmod | grep dummy` montre le module chargé sans qu'aucun service ne
l'ait demandé : l'initramfs l'a chargé avant même que systemd démarre. Retire la ligne et
régénère l'image pour revenir à l'état initial.

```bash
sudo sed -i '/^dummy$/d' /etc/initramfs-tools/modules
sudo update-initramfs -u
```

- `sed -i '/^dummy$/d'` : supprime sur place la ligne qui contient exactement `dummy`.

## Idée reçue

« J'ai ajouté le module à `/etc/modules`, il sera là pour monter la racine. » Sur
Debian, `/etc/modules-load.d/modules.conf` est un lien vers ce fichier, lu par
systemd-modules-load, après la bascule vers la vraie racine, donc trop tard
pour y accéder. Un pilote nécessaire à la racine doit être dans l'initramfs, par
`/etc/initramfs-tools/modules` puis `update-initramfs -u`.

## Relances probables

- **Comment voir le script `/init` ?** `unmkinitramfs` extrait l'image dans un dossier ;
  sur Debian, `/init` est un script `#!/bin/sh` qui finit par `exec run-init`.
- **Que faire si la machine tombe dans un shell `(initramfs)` ?** La racine n'a pas été
  trouvée : vérifier `root=` dans `/proc/cmdline` et lister `/dev/disk/by-uuid` ; voir
  [[boot-udev]].
- **Pourquoi l'image commence-t-elle par une archive non compressée ?** Sur la trixie du
  labo, cette première archive contient les modules, déjà compressés en `.ko.xz` :
  initramfs-tools les range à part pour ne pas les compresser deux fois, et le noyau lit
  les archives à la suite. La même place peut accueillir le microcode du processeur.

## Sources

- #link https://docs.kernel.org/filesystems/ramfs-rootfs-initramfs.html#what-is-initramfs — Ramfs, rootfs and initramfs, « What is initramfs? » : une archive cpio décompressée dans rootfs, dont le `/init` doit monter la vraie racine et exécuter le vrai init.
- #link https://manpages.debian.org/trixie/initramfs-tools-core/initramfs-tools.7.en.html#break — initramfs-tools(7), paramètre `break` : un shell dans l'initramfs avant la phase choisie (top, modules, premount, mount, mountroot, bottom, init).
- #link https://manpages.debian.org/trixie/initramfs-tools-core/initramfs-tools.7.en.html#Including_a_system_firmware_preimage_(early_initramfs) — initramfs-tools(7), « Including a system firmware preimage (early initramfs) » : des données placées devant l'image principale.
- #link https://manpages.debian.org/trixie/initramfs-tools/update-initramfs.8.en.html — update-initramfs(8) : création et mise à jour des images de `/boot` ; toute la recherche de la racine se fait dans cet espace utilisateur précoce.
- #link https://manpages.debian.org/trixie/initramfs-tools-core/lsinitramfs.8.en.html — lsinitramfs(8) : liste le contenu d'une image initramfs.
