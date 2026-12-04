---
titre: "Permissions, utilisateurs, sudo et capabilities"
resume: >-
  Comment le noyau décide, appel système par appel système, si un processus peut lire,
  écrire ou exécuter, et comment sudo, PAM et les capabilities donnent ou retirent des
  privilèges.
objectifs:
  - lire et calculer un mode en lettres et en octal, y compris les bits setuid, setgid et sticky ;
  - "appliquer l'algorithme du noyau : une seule classe, droit x sur chaque répertoire du chemin, puis les capabilities ;"
  - expliquer l'umask, les ACL POSIX et leur masque, et les trois UID d'un processus ;
  - décrire le chemin de sudo à travers PAM et sudoers, et ce que retirent no_new_privs et le bac à sable de systemd ;
  - dérouler dans l'ordre les causes d'un « Permission denied » qui contredit les bits de mode.
---

Les permissions sont la première chose qu'un jury vérifie chez un ingénieur qui dit
connaître Linux, parce que chaque incident de production finit un jour par un
« Permission denied ». Les questions partent d'une sortie de `ls -l` ou d'une erreur, et
elles testent une seule chose : sais-tu rejouer dans ta tête la décision du noyau, au lieu
de changer des modes au hasard jusqu'à ce que ça marche, voire de lancer `chmod 777` ?

Trois idées portent tout le chapitre. La première est que le noyau contrôle l'accès avec
les identifiants du processus, pas avec le nom de l'utilisateur : un UID effectif, des
groupes lus à l'ouverture de session, des capabilities. La deuxième est que la décision suit
un ordre strict : le droit de traverser chaque répertoire du chemin, puis une seule classe
de bits parmi trois, puis le masque d'une ACL, puis les capabilities qui peuvent passer
outre. La troisième est que les privilèges se gagnent seulement à l'`execve` d'un binaire
setuid ou doté de capabilities, ce qui explique à la fois sudo et les moyens de l'interdire.

Toutes les manipulations se font dans la VM de labo Debian 13, avec les comptes `alice`,
membre du groupe `dev`, et `bob`, qui n'en fait pas partie. Les dernières questions passent
aux défenses d'un service, no_new_privs et le bac à sable de systemd, puis à la méthode
pour remonter toutes les causes d'un refus, jusqu'à celles que les bits de mode ne montrent
pas.
