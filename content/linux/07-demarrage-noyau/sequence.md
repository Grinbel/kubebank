---
id: boot-sequence
titre: "Peux-tu raconter le démarrage d'une machine Linux, de l'allumage au login ?"
niveau: 1
tags: [demarrage, grub, initramfs, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les étapes dans l'ordre, avec ce que chacune passe à la suivante : le
firmware, le chargeur, le noyau avec son initramfs, systemd en PID 1, puis les cibles
jusqu'à `sshd`. Il vérifie surtout que tu sais où regarder quand une étape échoue. Une
réponse qui saute de « le BIOS » à « systemd lance les services » montre que l'initramfs
et la bascule vers la vraie racine restent une boîte noire.

## Réponse en 30 secondes

À l'allumage, le firmware, BIOS ou UEFI, initialise le matériel et lance le chargeur,
GRUB. GRUB lit sa configuration, charge en mémoire le noyau et l'initramfs, et passe au
noyau une ligne de commande qui désigne la racine. Le noyau démarre, décompresse
l'initramfs, une petite racine provisoire, et y exécute `/init`. Ce programme charge les
pilotes du disque, monte la vraie racine en lecture seule et lui passe la main en
exécutant `/sbin/init`, c'est-à-dire systemd, qui devient le PID 1. systemd remonte la
racine en écriture, monte le reste de `/etc/fstab`, puis avance de cible en cible jusqu'à
`default.target`, qui tire `getty` et `sshd`. La commande `systemd-analyze` donne la durée
de chaque phase.

## Comprendre

Sur la VM de labo, `systemd-analyze` résume le dernier démarrage : `2.266s (kernel) +
5.309s (userspace)`. La première partie couvre le noyau et l'initramfs, la seconde ce que
fait systemd. Le journal du noyau, lu avec `dmesg`, date chaque relais en secondes depuis
le démarrage du noyau : la ligne de commande à 0 s, l'initramfs décompressé à 1,1 s,
`Run /init` à 1,46 s, la vraie racine montée en lecture seule à 2,29 s, et systemd qui se
présente à 2,38 s.

```diagram
type: blocks
caption: Chaque étage charge le suivant et lui passe une information ; l'initramfs sert de racine provisoire jusqu'à ce que la vraie racine soit montée.
nodes:
  - {id: fw, label: firmware, sub: "SeaBIOS ou UEFI", at: [1, 1], style: ext}
  - {id: grub, label: GRUB, sub: "lit grub.cfg", at: [2, 1]}
  - {id: noyau, label: noyau, sub: "vmlinuz + cmdline", at: [3, 1]}
  - {id: initrd, label: initramfs, sub: "/init, udev, pilotes", at: [4, 1]}
  - {id: racine, label: vraie racine, sub: "root=, montée ro", at: [4, 2]}
  - {id: pid1, label: systemd PID 1, sub: "/sbin/init", at: [3, 2], style: accent}
  - {id: cibles, label: cibles, sub: "sysinit, basic, multi-user", at: [2, 2]}
  - {id: login, label: getty et sshd, sub: "default.target", at: [1, 2], style: ext}
edges:
  - fw -> grub: secteur ou ESP
  - grub -> noyau: charge
  - noyau -> initrd: décompresse
  - initrd -> racine: monte
  - racine -> pid1: run-init
  - pid1 -> cibles
  - cibles -> login
```

Le firmware n'a qu'un rôle ici : trouver un chargeur. Un BIOS lit le premier secteur du
disque, un firmware UEFI lance un fichier `.efi` de la partition système EFI. La VM de
labo démarre en BIOS, ce que montre l'absence de `/sys/firmware/efi`. GRUB lit ensuite
`/boot/grub/grub.cfg`, charge `vmlinuz` et `initrd.img` et transmet la ligne de commande,
que le noyau recopie dans `/proc/cmdline`.

Le noyau ne sait pas encore lire la racine, parce que le pilote du disque, du chiffrement
ou de LVM peut être un module rangé justement sur cette racine. L'initramfs, une archive
cpio que le noyau décompresse en mémoire, résout ce paradoxe : son `/init`, un script
shell sur Debian, lance udev pour charger les pilotes, attend le périphérique désigné par
`root=`, le monte en lecture seule, puis exécute `run-init`, qui fait de ce montage la
racine et lance `/sbin/init`. Le noyau n'a lancé qu'un seul processus, et il devient
systemd sans changer de PID.

systemd découpe la suite en cibles, des points de rendez-vous nommés que décrit la page
bootup(7). `local-fs.target` attend les montages de `/etc/fstab`, `sysinit.target` les
réglages du noyau et les modules, `basic.target` les sockets et les timers, puis
`multi-user.target` tire `ssh.service` et les `getty`. `default.target` est un alias, ici
vers `graphical.target`, qui ne fait qu'attendre `multi-user.target` sur ce serveur sans
écran. Les services se lancent en parallèle dès que leurs dépendances sont prêtes, ce qui
explique que l'ordre exact change d'un démarrage à l'autre.

Sur une VM cloud, cloud-init s'intercale dans cette séquence : la chaîne critique du labo
montre que `ssh.service` a attendu `cloud-init-network.service`, lui-même suspendu au
réseau pendant trois secondes. C'est le maillon le plus long de ce démarrage.

## Vérifie-le toi-même

Prédis laquelle des deux phases, noyau ou espace utilisateur, est la plus longue sur une
VM cloud.

```bash
systemd-analyze
```

- `systemd-analyze` : sans argument, affiche la durée du noyau et de l'espace
  utilisateur pour le démarrage en cours.

```console
Startup finished in 2.266s (kernel) + 5.309s (userspace) = 7.576s 
graphical.target reached after 5.137s in userspace.
```

Relève les relais dans le journal du noyau.

```bash
sudo dmesg | grep -E "Command line|Trying to unpack|Run /init|EXT4-fs \(vda1\): mounted|systemd\[1\]: systemd 257"
```

- `dmesg` : lit le tampon du noyau ; `sudo` est nécessaire, car la Debian réserve
  cette lecture aux administrateurs.
- `grep -E` : filtre avec une expression régulière étendue, pour garder cinq repères.

```console
[    0.000000] Command line: BOOT_IMAGE=/boot/vmlinuz-6.12.118+deb13-cloud-amd64 root=PARTUUID=1593293c-a732-44cd-acdb-651f97532215 ro console=tty0 console=ttyS0,115200 earlyprintk=ttyS0,115200 consoleblank=0
[    1.098896] Trying to unpack rootfs image as initramfs...
[    1.456210] Run /init as init process
[    2.287384] EXT4-fs (vda1): mounted filesystem 1754ee4a-7ecc-4d3a-97dd-b20eea74dce8 ro with ordered data mode. Quota mode: none.
[    2.377262] systemd[1]: systemd 257.13-1~deb13u1 running in system mode (+PAM +AUDIT […]
```

La racine est montée `ro`, en lecture seule : c'est systemd qui la remontera en écriture.
Affiche maintenant la chaîne de dépendances qui a retardé l'arrivée à la cible finale.

```bash
systemd-analyze critical-chain
```

- `critical-chain` : remonte depuis `default.target` la suite d'unités dont chacune a
  attendu la précédente ; `@` donne l'instant de démarrage, `+` la durée.

```console
graphical.target @5.137s
└─multi-user.target @5.133s
  └─ssh.service @5.011s +119ms
    └─basic.target @4.977s
      └─sockets.target @4.976s
        └─uuidd.socket @4.974s
          └─sysinit.target @4.943s
            └─cloud-init-network.service @4.605s +333ms
              └─systemd-networkd-wait-online.service @1.553s +3.049s
                └─systemd-networkd.service @1.493s +53ms
[…]
```

```bash
systemctl get-default
```

- `get-default` : affiche la cible vers laquelle pointe `default.target`.

```console
graphical.target
```

## Idée reçue

« Le noyau monte la racine, puis lance systemd. » Sur Debian comme sur la plupart des
distributions, le noyau ne monte que l'initramfs. C'est le `/init` de l'initramfs qui
trouve et monte la vraie racine, et c'est pour cela qu'un pilote absent de l'initramfs
donne une machine bloquée avant même que systemd existe.

## Relances probables

- **Où regarder si la machine s'arrête avant systemd ?** Sur la console, série pour une
  VM cloud : les messages du noyau puis ceux de l'initramfs s'y affichent ; voir
  [[boot-initramfs]] et [[boot-secours]].
- **Comment savoir quel service ralentit le démarrage ?** `systemd-analyze blame` classe
  les unités par durée et `critical-chain` montre celles qui ont réellement retardé la
  cible.
- **Quelle différence entre BIOS et UEFI pour l'administrateur ?** L'UEFI lit un fichier
  sur une partition FAT, l'ESP, montée sur `/boot/efi`, et permet Secure Boot ; voir
  [[boot-secure-boot]].

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/bootup.html#System%20Manager%20Bootup — bootup(7), « System Manager Bootup » : les cibles du démarrage, leur ordre partiel et le parallélisme.
- #link https://docs.kernel.org/filesystems/ramfs-rootfs-initramfs.html#what-is-initramfs — Ramfs, rootfs and initramfs, « What is initramfs? » : l'archive cpio décompressée par le noyau, dont le `/init` doit trouver et monter la vraie racine.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-analyze.html#systemd-analyze%20critical-chain%20%5BUNIT...%5D — systemd-analyze(1), `critical-chain` : les unités qui ont retardé la cible, avec les marqueurs `@` et `+`.
- #link https://man7.org/linux/man-pages/man7/bootparam.7.html — bootparam(7) : la ligne de commande que le chargeur passe au noyau, et le premier processus qu'il lance.
