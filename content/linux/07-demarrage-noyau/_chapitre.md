---
titre: "Démarrage et noyau : chargeur, initramfs, modules, sysctl, dmesg"
resume: >-
  Ce qui se passe entre l'allumage et l'invite de connexion, comment on règle le noyau
  qui tourne, et comment on reprend la main sur une machine qui ne démarre plus.
objectifs:
  - dérouler le démarrage du firmware au login, en nommant ce que fait chaque étape et ce qu'elle passe à la suivante ;
  - lire et modifier durablement la ligne de commande du noyau, les modules et les sysctl, et dire quel fichier gagne ;
  - "expliquer l'initramfs, udev et cloud-init : qui trouve la racine, qui nomme les disques, qui configure une VM neuve ;"
  - entrer en mode secours ou en mode emergency, et réparer une machine bloquée par une ligne de fstab ;
  - lire le journal du noyau, une panique, un hung task et l'état « tainted », et préparer une mise à jour de noyau sur une flotte.
---

Le démarrage est la question où un jury distingue celui qui a déjà repris une machine
morte de celui qui n'a connu que des instances recréées en un clic. Les questions partent
d'une situation de production : une VM qui reste en mode emergency après une
modification de `/etc/fstab`, un sysctl qui revient à sa valeur après un redémarrage, un
noyau mis à jour qui ne tourne pas encore. Elles testent une seule chose : sais-tu dire
quel composant agit à chaque instant, et où il lit sa configuration ?

Trois idées portent le chapitre. La première est que le démarrage est une chaîne de
relais : le firmware charge GRUB, GRUB charge le noyau et l'initramfs, l'initramfs trouve
la vraie racine et passe la main à systemd, et chaque maillon ne voit que ce que le
précédent lui a transmis. La deuxième est que presque tout ce qui se règle à chaud se
perd au redémarrage, sauf si un fichier relu au démarrage le rejoue : `sysctl -w`,
`modprobe` et une ligne de commande modifiée au menu ne durent qu'un démarrage. La
troisième est qu'une machine en panne de démarrage se répare depuis un étage plus bas
que celui qui casse, ce qui suppose d'avoir prévu l'accès à cet étage : une console
série, un mot de passe root ou une ligne de commande modifiable.

Toutes les sorties viennent de la VM de labo, une Debian 13 « trixie » avec le noyau
6.12.118 et systemd 257, et de ses clones jetables pour ce qui casse le démarrage : une
panique provoquée, une ligne de fstab vers un disque absent, un noyau de backports
installé puis retiré. La chaîne « De l'allumage au login », dans l'onglet Chaînes, reprend
le trajet complet et ses pannes.
