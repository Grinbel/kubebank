---
titre: "Mémoire : mémoire virtuelle, cache, swap et OOM"
resume: >-
  Comment Linux donne à chaque processus l'illusion d'une mémoire entière, ce qu'il garde en
  cache, ce qu'il récupère sous pression, et qui il tue quand plus rien ne se récupère.
objectifs:
  - expliquer la mémoire virtuelle, la table des pages et la différence entre défaut de page mineur et majeur ;
  - "lire `free`, `/proc/meminfo` et `smaps_rollup` sans confondre cache récupérable et mémoire anonyme ;"
  - régler le swap et le surengagement en sachant ce que chaque valeur change vraiment ;
  - prédire la victime de l'OOM killer et distinguer un OOM du système d'un OOM de cgroup ;
  - mesurer la pression mémoire avant la panne, avec PSI et les compteurs des cgroups.
---

La mémoire est le sujet où un jury repère le plus vite les réflexes appris par cœur. Le
candidat qui s'inquiète d'une colonne `free` presque vide, qui additionne les RSS de vingt
processus ou qui conseille de couper le swap par principe se trahit en une phrase. Les
questions partent donc d'une sortie réelle, `free -h`, un dump OOM du noyau, le
`memory.events` d'un service, et demandent ce qu'elle dit vraiment.

Trois idées portent le chapitre. La première est que la mémoire d'un processus est virtuelle
: une adresse ne coûte rien tant qu'aucune page physique ne lui est attachée, ce qui explique
l'allocation paresseuse, les défauts de page et le surengagement. La deuxième sépare deux
familles de pages : le cache de fichiers, que le noyau peut jeter puisque le disque en garde
une copie, et la mémoire anonyme, qui ne peut aller qu'au swap. Presque toutes les erreurs
de lecture viennent d'un mélange des deux. La troisième est que la pénurie a des seuils
distincts : la récupération, le bridage par `memory.high`, puis l'OOM killer, global ou
limité à un cgroup.

Chaque sortie de ce chapitre a été relevée dans la VM de labo Debian 13 (noyau 6.12,
systemd 257), sans swap, avec 2 Gio de mémoire. Les expériences qui changent un réglage
global du noyau, le swap, le surengagement, les pages énormes ou l'OOM du système entier, ont
été faites dans un clone jetable de cette VM.
