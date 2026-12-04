---
titre: "systemd et journald : unités, dépendances, journaux"
resume: >-
  Comment le PID 1 d'un Linux moderne démarre, surveille, relance et range chaque service,
  et comment journald garde la trace de tout ce qu'ils écrivent.
objectifs:
  - écrire, installer et activer une unité de service, en distinguant start, enable et mask ;
  - séparer dépendance et ordre, et prédire ce qu'une transaction démarre et dans quel ordre ;
  - "choisir le bon Type= et régler Restart= sans tomber dans la limite de démarrage ;"
  - surcharger une unité de paquet par drop-in, activer un service par socket ou par timer ;
  - lire, filtrer et conserver les journaux, puis trouver pourquoi un service ne démarre pas.
---

systemd est la question où un jury distingue celui qui a lu un tutoriel de celui qui a
déjà réparé un serveur à trois heures du matin. Tout le monde sait taper
`systemctl restart` ; beaucoup moins savent dire pourquoi un service marqué `Requires=`
démarre avant sa base de données, pourquoi un démon ne redémarre plus après cinq
plantages, ou pourquoi les journaux d'hier ont disparu. Ces questions partent presque
toujours d'une sortie de `systemctl status` ou de `journalctl`, et elles demandent de lire
ce que systemd dit vraiment.

Trois idées portent le chapitre. La première est que systemd travaille par unités et par
transactions : chaque commande devient un ensemble de jobs dont il calcule les besoins et
l'ordre, et ces deux relations sont indépendantes. La deuxième est que l'état d'un service
est un contrat : le `Type=` dit à quel moment systemd considère le service comme démarré,
et toutes les unités qui l'attendent en dépendent. La troisième est que la configuration
se compose en couches, du fichier livré par le paquet aux drop-ins de l'administrateur,
et qu'il faut toujours lire la version fusionnée avant de conclure.

Toutes les manipulations ont été faites dans un clone jetable de la VM de labo, une
Debian 13 avec systemd 257, sur des unités nommées `lr06-*`. Les sorties recopiées sont
celles obtenues ; refais-les dans ta propre VM, tes PID et tes horodatages seront
différents.
