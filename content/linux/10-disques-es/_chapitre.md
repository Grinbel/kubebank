---
titre: "Disques et entrées-sorties vus du système"
resume: >-
  Ce que le système voit d'un disque, du fichier spécial de /dev jusqu'aux écritures qui
  attendent en mémoire, et comment remonter d'un disque lent au processus qui le sature.
objectifs:
  - nommer et retrouver un disque, ses partitions et ses montages avec lsblk, findmnt, df et les liens /dev/disk/by-* ;
  - lire une ligne de /etc/fstab, et ajouter puis agrandir un disque de VM sans casser le démarrage ;
  - expliquer l'écriture différée, les pages sales et ce qu'attend fsync ;
  - trouver le processus qui écrit et raisonner sur un disque lent, de iostat jusqu'à la pression d'E/S.
---

Un jury d'entretien cloud pose ces questions parce que le disque est la ressource qu'on
manipule le plus souvent à la main : on attache un volume, on agrandit une racine, on lit
`df` un soir où un service refuse d'écrire. Il écoute surtout si tu sais dire quelle couche
tu regardes, et si tu sais remonter d'un symptôme vague, « tout est lent », jusqu'au
processus et au réglage qui l'expliquent.

Trois idées portent le chapitre. La première est qu'un disque se lit en couches, disque,
partition, système de fichiers et point de montage, et que chaque couche a son outil, sa
taille et son geste d'agrandissement. La deuxième est que les noms du noyau, `vdb` ou
`nvme1n1`, suivent l'ordre de découverte : tout ce qui doit durer passe par un identifiant
stable, UUID ou numéro de série. La troisième est qu'une écriture ne touche pas le disque
tout de suite : elle reste en mémoire comme page sale, ce qui rend l'écriture rapide puis,
quand la mémoire sature, la fige d'un coup.

Tout se rejoue dans la VM de labo Debian 13, sur un disque virtio, et dans des clones
jetables où l'on attache et agrandit des disques. Le partitionnement avancé, LVM, le RAID,
le choix entre ext4 et XFS, la journalisation et le stockage réseau appartiennent au domaine
Stockage, auquel chaque question renvoie quand elle touche sa frontière.
