# Laboratoire Linux de sysbank

Une VM Debian 13 « trixie » sous KVM et libvirt, qui sert d'oracle au domaine Linux : chaque
comportement décrit sur le site (droits, processus, systemd, mémoire, cgroups, démarrage) peut
y être rejoué et relevé. Les expériences se font **dans la VM**, jamais sur l'hôte.

## Topologie

```
hôte (KVM, libvirt qemu:///system)
 └─ réseau libvirt « default » : NAT, 192.168.122.0/24, DHCP
     ├─ sb-linux            référence partagée : 2 vCPU, 2 Gio, disque 10 Gio
     └─ sb-linux-<préfixe>  clones jetables (3 au plus) : 2 vCPU, 1 Gio, disque 10 Gio

/var/lib/libvirt/images/sysbank/
 ├─ cache/debian-13-genericcloud-amd64-20261130-2678.qcow2   image officielle (SHA512 vérifiée)
 ├─ sb-linux-propre.qcow2     état propre figé : outils et comptes installés, jamais modifié
 ├─ sb-linux.qcow2            disque de la référence, en copie sur écriture sur l'état propre
 ├─ sb-linux-<préfixe>.qcow2  disque d'un clone, en copie sur écriture sur l'état propre
 └─ *-seed.iso                amorces cloud-init (nom d'hôte, comptes, clé, réseau)
```

**L'état propre tient lieu d'instantané « propre ».** `up.sh` installe tout une fois, nettoie
(cache apt, état de cloud-init, identifiant de machine, journaux), éteint la VM et copie son
disque, aplati, dans `sb-linux-propre.qcow2`. La référence et chaque clone démarrent sur un
disque qcow2 neuf adossé à ce fichier : leurs écritures restent dans leur propre disque. Ce
choix est plus robuste qu'un instantané interne libvirt : les clones ne dépendent pas de la
référence (on peut la remettre à zéro sans les casser), revenir à l'état propre revient à
recréer un petit fichier (`up.sh --reset`, une dizaine de secondes), et un clone se crée en
une dizaine de secondes lui aussi. Chaque VM tire au démarrage un identifiant de machine,
des clés d'hôte ssh et un bail DHCP qui lui sont propres.

La VM a une carte vidéo VGA sans écran : sans carte vidéo, le chargeur GRUB de l'image
Debian redémarre en boucle (constaté sous qemu 8.2).

## Comptes

| Compte | Rôle |
|---|---|
| `admin` | administration : `sudo` sans mot de passe, groupes `adm` et `systemd-journal` |
| `alice` | utilisatrice d'exemple, membre du groupe `dev` |
| `bob` | utilisateur d'exemple, hors de `dev` |

Nom d'hôte `labo`, fuseau UTC, langue `C.UTF-8`. Connexion par clé seulement (mot de passe
désactivé) ; la clé du labo est générée dans `lab/linux/.cle/`, ignoré par git.

## Versions relevées dans la VM (2026-12-04)

| Élément | Version | Relevé par |
|---|---|---|
| Système | Debian GNU/Linux 13 (trixie) | `/etc/os-release` |
| Noyau | 6.12.118+deb13-cloud-amd64 (noyau « cloud » de Debian) | `uname -r` |
| systemd | 257 (257.13-1~deb13u1) | `systemctl --version` |
| coreutils | 9.7 | `ls --version` |
| procps-ng | 4.0.4 | `ps --version` |
| cgroups | v2 seul ; contrôleurs `cpuset cpu io memory hugetlb pids rdma misc` | `/sys/fs/cgroup/cgroup.controllers` |

Outils installés (noms de paquets Debian 13) : `strace ltrace gdb procps psmisc sysstat
iotop-c linux-perf bpftrace stress-ng lsof acl attr util-linux e2fsprogs xfsprogs lvm2
cryptsetup systemd-container sudo man-db manpages manpages-dev less file tree htop
libcap2-bin numactl bash-completion python3 qemu-guest-agent`. Les modules `xfs`, `dm_crypt`
et `loop` se chargent avec le noyau cloud. `iotop-c` remplace l'ancien `iotop` en Python.

Réglages faits par `up.sh` :
- **journal persistant** (`/etc/systemd/journald.conf.d/sysbank.conf` : `Storage=persistent`,
  `SystemMaxUse=200M`), pour lire les journaux d'un démarrage précédent
  (`journalctl --list-boots`, `journalctl -b -1`) après un redémarrage ou un démarrage cassé ;
- **sysstat activé** (`ENABLED="true"` dans `/etc/default/sysstat`) : collecte toutes les
  10 minutes, lisible avec `sar`.

Aucun autre réglage du noyau : sysctl, `perf_event_paranoid`, `task_delayacct` gardent leur
valeur Debian.

## Les scripts

| Script | Effet |
|---|---|
| `./up.sh` | monte ce qui manque (image, état propre, référence), démarre la référence ; ne détruit rien, relançable |
| `./up.sh --reset` | remet la référence dans l'état propre : **efface le travail de tous** |
| `./up.sh --rebuild` | reconstruit l'état propre depuis l'image (refuse s'il reste des clones) |
| `./x.sh [--vm NOM] [--user COMPTE] -- commande…` | exécute une commande dans une VM |
| `./clone.sh <préfixe>` | crée et démarre le clone `sb-linux-<préfixe>` (3 au plus) |
| `./drop.sh <préfixe>` | arrête et supprime ce clone et son disque |
| `./down.sh` | supprime la référence, les clones, leurs disques et l'état propre ; garde l'image téléchargée. Jamais lancé par un agent de rédaction |

`commun.sh` porte les réglages partagés (publication de l'image et sa somme, chemins, options
ssh) ; il est chargé par les autres scripts et ne se lance pas seul. Depuis la racine du dépôt,
`make lab-linux-up` et `make lab-linux-down` lancent `up.sh` et `down.sh`.

Prérequis sur l'hôte : `/dev/kvm`, libvirt avec le réseau `default` (démarré par les scripts
s'il est arrêté), `virt-install`, `qemu-img`, `cloud-localds` (paquet `cloud-image-utils`),
`curl`, `sudo` (les disques sont sous `/var/lib/libvirt/images`, qui appartient à root, et
que qemu peut lire, contrairement au dossier personnel). L'utilisateur doit être dans le
groupe `libvirt`.

### x.sh

- `--vm NOM` : `sb-linux` par défaut ; un clone se désigne par `sb-linux-<préfixe>` ou par
  son seul préfixe.
- `--user COMPTE` : compte qui exécute la commande ; `admin` par défaut. Pour tout autre
  compte (`root`, `alice`, un compte `<préfixe>-*` créé par un agent), x.sh se connecte en
  `admin` puis lance `sudo -u COMPTE -i` : shell de connexion du compte, avec son `HOME`,
  ses groupes et son environnement.
- La commande part telle quelle au shell de la VM, comme avec `ssh` : un seul argument entre
  apostrophes peut contenir tubes et redirections. Pas de terminal alloué : la sortie est
  brute, recopiable telle quelle, et le code de retour est celui de la commande.
- L'adresse de la VM est lue dans les baux DHCP de libvirt (`virsh domifaddr --source
  lease`), à défaut auprès de l'agent invité. L'empreinte de la VM n'est ni contrôlée ni
  enregistrée (elle change à chaque recréation), et la configuration ssh de l'hôte est
  ignorée (`-F /dev/null`), pour que sa langue ne soit pas transmise.

## Règles du labo partagé

Plusieurs agents travaillent en même temps dans la référence. Chacun a un **préfixe** court
(par exemple `llab`) et s'y tient :

- **fichiers** sous `/srv/<préfixe>/` seulement ;
- **utilisateurs et groupes** nommés `<préfixe>-*` (par exemple `llab-carol`) ; `alice`,
  `bob` et `dev` se lisent mais ne se modifient pas ;
- **services** en unités transitoires : `systemd-run --unit <préfixe>-<nom> …`, jamais de
  fichier d'unité dans `/etc/systemd/system` de la référence ;
- **mémoire et OOM** : toujours dans un cgroup borné, `systemd-run -p MemoryMax=…` (service)
  ou `systemd-run --scope -p MemoryMax=…` (scope), pour que l'OOM reste local au cgroup ;
- **tout ce qui est global au noyau ou au démarrage se fait dans un clone** : `sysctl -w`,
  OOM du système entier, chargement ou retrait de modules, ligne de commande du noyau, GRUB,
  initramfs, cible par défaut, `fstab`, redémarrage, système de fichiers racine ;
- **nettoyer à la fin** : supprimer `/srv/<préfixe>/`, les comptes `<préfixe>-*`, arrêter les
  unités `<préfixe>-*` et effacer leur trace d'échec (`systemctl reset-failed '<préfixe>-*'`),
  puis `drop.sh <préfixe>` pour le clone ;
- **rien sur l'hôte** : aucune expérience Linux ne se lance sur le PC.

Le site est public : dans une sortie recopiée, seuls apparaissent le nom d'hôte `labo`, les
comptes du labo et les adresses du réseau libvirt ; jamais un nom, un chemin ou une adresse
de l'hôte.

## Exemples

```bash
./up.sh                                    # monte ou complète le labo
./x.sh -- uname -a                         # une commande en admin dans la référence
./x.sh --user alice -- id                  # la même chose sous le compte alice
./x.sh -- 'journalctl -k -b | grep -i oom' # un tube, exécuté dans la VM
```

OOM confiné à un cgroup, dans la référence (préfixe `llab`) :

```bash
./x.sh -- 'sudo systemd-run --unit llab-oom -p MemoryMax=64M -p MemorySwapMax=0 --wait \
  stress-ng --vm 1 --vm-bytes 200M --timeout 10s'
./x.sh -- 'sudo journalctl -u llab-oom --no-pager | tail -3'
./x.sh -- 'sudo systemctl reset-failed llab-oom'
```

- `systemd-run --unit llab-oom` : lance la commande dans une unité de service transitoire
  nommée `llab-oom.service`, dans son propre cgroup.
- `-p MemoryMax=64M` : plafond de mémoire du cgroup (`memory.max`) ; au-delà, l'OOM killer
  n'agit que dans ce cgroup. `-p MemorySwapMax=0` : pas de swap pour lui (la VM n'en a pas,
  mais la règle reste vraie ailleurs).
- `--wait` : attend la fin de l'unité et affiche son résultat (`Finished with result:
  oom-kill`).
- `stress-ng --vm 1 --vm-bytes 200M --timeout 10s` : un processus qui écrit sans cesse dans
  200 Mo de mémoire, pendant 10 s au plus.
- `systemctl reset-failed` : efface l'état d'échec de l'unité, qui sinon reste listée.

Modification globale dans un clone, sans toucher la référence :

```bash
./clone.sh llab
./x.sh --vm llab -- 'sudo sysctl -w vm.swappiness=1'   # dans le clone seulement
./x.sh -- cat /proc/sys/vm/swappiness                  # la référence garde 60
./drop.sh llab
```

- `sysctl -w` : écrit une valeur dans `/proc/sys`, pour tout le noyau, jusqu'au redémarrage.
