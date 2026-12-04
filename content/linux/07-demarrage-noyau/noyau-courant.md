---
id: boot-noyau-courant
titre: "Quel noyau tourne, et faut-il redémarrer après une mise à jour ?"
niveau: 1
tags: [noyau, uname, dpkg, mise-a-jour]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre la distinction entre le noyau installé sur le disque et le noyau
chargé en mémoire. Il vérifie que tu sais lire l'un avec `uname -r` et l'autre avec le
gestionnaire de paquets, et que tu sais qu'un nouveau noyau ne sert à rien tant que la
machine n'a pas redémarré. Croire qu'un `apt upgrade` corrige aussitôt une faille du
noyau est la réponse qui inquiète.

## Réponse en 30 secondes

Le noyau qui tourne se lit avec `uname -r`, qui interroge le noyau lui-même, ou dans
`/proc/version`. Les noyaux installés sont des paquets, `linux-image-*` sur Debian, avec
leurs fichiers dans `/boot` et leurs modules dans `/lib/modules/<version>`. Installer un
nouveau noyau ne remplace rien en mémoire : la machine garde l'ancien jusqu'au prochain
démarrage, et GRUB choisira alors le plus récent. Il faut donc redémarrer pour qu'une
correction du noyau s'applique. Sur Debian, le fichier `/run/reboot-required` le signale,
et on peut comparer `uname -r` à la version la plus récente présente dans `/boot`.

## Comprendre

Sur la VM de labo, `uname -r` répond `6.12.118+deb13-cloud-amd64`. Ce nom contient la
version amont, 6.12.118, le suffixe Debian et la saveur `cloud-amd64`, un noyau allégé
pour les machines virtuelles. Le paquet installé s'appelle exactement
`linux-image-6.12.118+deb13-cloud-amd64`, et un métapaquet, `linux-image-cloud-amd64`, ne
contient rien d'autre qu'une dépendance vers le dernier noyau de cette saveur. C'est lui
qui fait arriver un nouveau noyau lors d'une mise à jour.

```diagram
type: blocks
caption: Le paquet dépose un nouveau noyau sur le disque, mais la mémoire garde celui qui a démarré jusqu'au prochain redémarrage.
nodes:
  - {id: meta, label: linux-image-cloud-amd64, sub: "métapaquet", at: [1, 1], style: ext}
  - {id: disque, label: /boot et /lib/modules, sub: "6.12.118 et 7.3.4", at: [2, 1], style: store}
  - {id: grub, label: grub.cfg, sub: "plus récent en tête", at: [3, 1]}
  - {id: ram, label: noyau en mémoire, sub: "uname -r : 6.12.118", at: [3, 2], style: accent}
  - {id: flag, label: /run/reboot-required, sub: "posé par le paquet", at: [2, 2]}
edges:
  - meta -> disque: dépend de
  - disque -> grub: update-grub
  - disque -> flag: postinst
  - grub --> ram: au prochain démarrage
```

Pour voir l'écart, un clone de la VM a installé le noyau 7.3.4 des backports, les
versions récentes que Debian recompile pour sa version stable. Les scripts d'installation
du paquet ont régénéré un initramfs pour ce noyau, puis lancé `update-grub`, qui a placé
la nouvelle entrée en tête du menu. Pourtant `uname -r` répondait toujours 6.12.118, et
`modprobe` allait encore chercher ses modules dans le dossier de 6.12.118, parce qu'un
module doit correspondre exactement au noyau qui le charge. Les deux noyaux coexistent
sur le disque, ce qui permet de revenir à l'ancien. `ls /lib/modules` listait d'ailleurs deux
dossiers, un par version, chacun avec ses propres modules.

Le fichier `/run/reboot-required` est la convention Debian pour dire « une mise à jour
attend un redémarrage ». Sur la trixie du labo, c'est un script du paquet
`unattended-upgrades`, déposé dans `/etc/kernel/postinst.d/`, qui le crée, et il ajoute
le nom du paquet dans `/run/reboot-required.pkgs`. Comme `/run` est un tmpfs, le fichier
disparaît au redémarrage. Il ne s'agit que d'un drapeau : la comparaison entre `uname -r`
et le dernier noyau de `/boot` reste la preuve la plus directe.

Le redémarrage n'est pas seulement nécessaire après un nouveau noyau. Une bibliothèque
partagée mise à jour, comme la glibc ou OpenSSL, reste chargée en mémoire dans chaque
processus qui l'avait ouverte avant la mise à jour. Pour ces cas, l'outil `needrestart`
liste les services à relancer ; il n'est pas installé sur l'image cloud du labo.

## Vérifie-le toi-même

Lis le noyau en mémoire, puis les paquets installés.

```bash
uname -r
cat /proc/version
```

- `uname -r` : affiche la version du noyau en cours, le champ « release ».
- `/proc/version` : la même information, avec le compilateur et la date de construction.

```console
6.12.118+deb13-cloud-amd64
Linux version 6.12.118+deb13-cloud-amd64 (debian-kernel@lists.debian.org) (x86_64-linux-gnu-gcc-14 (Debian 14.2.0-19) 14.2.0, GNU ld (GNU Binutils for Debian) 2.44) #1 SMP PREEMPT_DYNAMIC Debian 6.12.118-1 (2026-11-20)
```

Dans un clone, installe le noyau des backports. Prédis ce que répondra `uname -r` juste
après.

```bash
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -t trixie-backports linux-image-cloud-amd64
```

- `DEBIAN_FRONTEND=noninteractive` : empêche les paquets de poser des questions.
- `-y` : répond oui à la confirmation.
- `-t trixie-backports` : prend les versions de la source backports, ignorées par défaut.

```console
[…]
Setting up linux-image-7.3.4+deb13-cloud-amd64 (7.3.4-1~bpo13+1) ...
/etc/kernel/postinst.d/initramfs-tools:
update-initramfs: Generating /boot/initrd.img-7.3.4+deb13-cloud-amd64
/etc/kernel/postinst.d/zz-update-grub:
Generating grub configuration file ...
Found linux image: /boot/vmlinuz-7.3.4+deb13-cloud-amd64
Found initrd image: /boot/initrd.img-7.3.4+deb13-cloud-amd64
Found linux image: /boot/vmlinuz-6.12.118+deb13-cloud-amd64
Found initrd image: /boot/initrd.img-6.12.118+deb13-cloud-amd64
[…]
```

```bash
uname -r
dpkg -l "linux-image*" | grep ^ii
ls /boot
ls /run/reboot-required*
```

- `dpkg -l "linux-image*"` : liste les paquets dont le nom commence ainsi.
- `grep ^ii` : garde les lignes des paquets réellement installés, marqués `ii`.
- `ls /boot` : liste les noyaux, initramfs et configurations présents sur le disque.
- `ls /run/reboot-required*` : montre si le drapeau de redémarrage existe.

```console
6.12.118+deb13-cloud-amd64
ii  linux-image-6.12.118+deb13-cloud-amd64          6.12.118-1      amd64        Linux 6.12 for x86-64 cloud (signed)
ii  linux-image-7.3.4+deb13-cloud-amd64             7.3.4-1~bpo13+1 amd64        Linux 7.3.4 for x86-64 cloud
ii  linux-image-cloud-amd64                         7.3.4-1~bpo13+1 amd64        Linux for x86-64 cloud (meta-package)
System.map-6.12.118+deb13-cloud-amd64
config-6.12.118+deb13-cloud-amd64
config-7.3.4+deb13-cloud-amd64
efi
grub
initrd.img-6.12.118+deb13-cloud-amd64
initrd.img-7.3.4+deb13-cloud-amd64
vmlinuz-6.12.118+deb13-cloud-amd64
vmlinuz-7.3.4+deb13-cloud-amd64
/run/reboot-required
/run/reboot-required.pkgs
```

Le noyau en mémoire n'a pas changé. Vérifie où `modprobe` cherche un module.

```bash
sudo modprobe -n -v vxlan
```

- `-n` : simule le chargement sans rien faire.
- `-v` : affiche les commandes qui seraient exécutées.

```console
[…]
insmod /lib/modules/6.12.118+deb13-cloud-amd64/kernel/drivers/net/vxlan/vxlan.ko.xz 
```

Après `sudo systemctl reboot`, la même commande `uname -r` répond enfin
`7.3.4+deb13-cloud-amd64`, et `/run/reboot-required` a disparu.

## Idée reçue

« Après `apt upgrade`, la faille du noyau est corrigée. » Le paquet est corrigé, le
noyau en mémoire ne l'est pas. Un scanner qui lit les versions de paquets déclarera la
machine à jour alors qu'elle exécute toujours le noyau vulnérable : c'est `uname -r` qu'il
faut comparer.

## Relances probables

- **Comment revenir à l'ancien noyau si le nouveau pose problème ?** Il reste dans
  `/boot` et dans le menu GRUB, sous « Advanced options » ; voir
  [[boot-mise-a-jour-noyau]].
- **Pourquoi un module refuse-t-il de se charger après une mise à jour ?** Un module est
  compilé pour une version précise du noyau ; voir [[boot-modules]].
- **Que dit la mention « (signed) » du paquet ?** Le noyau est signé pour Secure Boot ;
  `apt-cache show` montre que celui des backports vient du même paquet source,
  `linux-signed-amd64`, même si sa description ne le dit pas. Voir [[boot-secure-boot]].

## Sources

- #link https://man7.org/linux/man-pages/man1/uname.1.html — uname(1) : l'option `-r` affiche la version du noyau en cours.
- #link https://man7.org/linux/man-pages/man5/proc_version.5.html — proc_version(5) : `/proc/version` identifie le noyau qui tourne.
- #link https://manpages.debian.org/trixie/needrestart/needrestart.1.en.html — needrestart(1) : liste les démons à relancer après une mise à jour de bibliothèques, et l'option `-k` vérifie si le noyau est obsolète.
- #link https://man7.org/linux/man-pages/man8/modprobe.8.html — modprobe(8) : les modules se cherchent dans `/lib/modules/` sous la version du noyau en cours ; options `-n` et `-v`.
