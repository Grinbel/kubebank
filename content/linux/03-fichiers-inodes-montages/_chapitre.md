---
titre: "Système de fichiers : inodes, liens et montages"
resume: >-
  Ce que Linux range derrière un nom de fichier, de l'entrée de répertoire à l'inode et aux
  blocs, et comment des systèmes de fichiers entiers se greffent dans un seul arbre.
objectifs:
  - situer chaque grand répertoire du système et dire lesquels n'existent qu'en mémoire ;
  - "distinguer le nom, l'inode et les données, et en déduire le comportement de `ln`, `rm` et `mv` ;"
  - expliquer un disque plein que `du` ne voit pas, ou plein d'inodes alors que `df -h` montre de la place ;
  - monter avec les bonnes options et prédire ce que voit un autre mount namespace ;
  - remplacer un fichier sans qu'un lecteur ne voie jamais un contenu à moitié écrit.
---

Un jury pose ces questions parce qu'elles séparent vite deux profils. Le premier sait
taper `df -h` et `rm`. Le second sait pourquoi `df` et `du` ne disent pas la même chose,
pourquoi supprimer un journal de 20 Go n'a rien libéré, ou pourquoi un conteneur ne voit
pas un volume monté après son démarrage. Ce sont des pannes de production fréquentes, et
chacune se résout en une minute quand on a le bon modèle en tête.

Ce modèle tient en trois étages. Un répertoire est une table qui associe des noms à des
numéros d'inode. L'inode porte tout ce qui décrit le fichier, sauf son nom. Les blocs
portent les données. Presque tout le chapitre découle de cette séparation : un lien dur
est un deuxième nom, `rm` retire un nom, `mv` dans un même système de fichiers change un
nom sans toucher aux données, et l'espace ne revient que quand plus personne ne tient
l'inode.

La seconde moitié passe des fichiers aux arbres. Monter rattache un système de fichiers
entier à un répertoire et masque ce qu'il contenait. Les options de montage, la
propagation entre mount namespaces et le cache de pages expliquent ce que voient un
conteneur, un service et un lecteur pressé. Toutes les sorties viennent de la VM de labo
Debian 13, sur des systèmes de fichiers jetables créés dans des fichiers image.
