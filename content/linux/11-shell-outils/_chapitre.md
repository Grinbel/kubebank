---
titre: "Shell et outils du quotidien"
resume: >-
  Ce que fait vraiment bash entre la touche Entrée et le lancement d'un programme, et comment
  écrire avec lui des commandes et des scripts d'exploitation qui ne trahissent pas.
objectifs:
  - expliquer comment bash trouve une commande, et lire un code de retour selon qui l'a fixé ;
  - prédire ce que deviennent une variable et ses guillemets, et ce qu'un programme hérite de son environnement ;
  - "connaître les limites de set -euo pipefail et de PIPESTATUS, et les contourner ;"
  - traiter des milliers de fichiers et de lignes de journal avec find, xargs, awk, sort et uniq ;
  - écrire un script sûr, verrouillé et nettoyé, puis l'exécuter sur une flotte par SSH.
---

Le shell est l'outil que tout ingénieur cloud utilise chaque jour, et celui que le jury
interroge pour savoir si tu le comprends ou si tu le subis. Les questions partent d'un
symptôme concret : un script qui continue après une erreur, une variable invisible, un fichier
effacé à la place d'un autre, une boucle SSH qui s'arrête au premier hôte. Elles testent une
seule chose : sais-tu dire ce que bash a réellement fait ?

Trois idées portent le chapitre. La première est que bash transforme chaque ligne selon un
ordre fixe, de la recherche de la commande à l'expansion des variables, et qu'une surprise
vient presque toujours d'une étape oubliée de cet ordre. La deuxième est que chaque programme
lancé est un processus séparé, qui reçoit une copie de l'environnement et ne peut rien
renvoyer à son parent qu'un code de retour. La troisième est qu'un script d'exploitation se
juge à ses cas d'échec : interruption, double lancement, relance, nom de fichier inattendu.

Toutes les commandes et toutes les sorties ont été relevées dans la VM Debian 13 du labo,
avec bash 5.2, GNU findutils 4.10 et OpenSSH 10.0. Les deux dernières questions assemblent le
reste en un script robuste, puis le portent sur une flotte de machines.
