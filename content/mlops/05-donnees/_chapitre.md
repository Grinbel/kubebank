---
titre: "Préparer les données sans se tromper"
resume: >-
  La fuite de données qui donne des scores parfaits, l'échelle des colonnes qui sabote
  certains modèles, le Pipeline qui protège des deux, et la construction de colonnes qui
  décrivent vraiment le phénomène.
objectifs:
  - reconnaître une fuite de données et la chercher dès qu'un score est trop beau ;
  - expliquer pourquoi l'échelle des colonnes change certains modèles et pas d'autres, et choisir un scaler ;
  - "garantir avec un `Pipeline` que la préparation n'apprend que sur le jeu d'apprentissage ;"
  - encoder une colonne catégorielle et construire une colonne utile, puis mesurer son apport ;
  - choisir un découpage fidèle à la production et automatiser les contrôles sur les données.
---

Un modèle ne voit que les colonnes qu'on lui donne, sous la forme qu'on leur donne. Ce
chapitre traite de tout ce qui se passe avant l'appel à `fit` : quelles colonnes laisser
entrer, dans quelle unité, transformées comment, et découpées de quelle façon pour juger le
résultat. C'est là que naissent les scores trop beaux pour être vrais, et c'est aussi là que
se gagne le plus gros progrès du détecteur de bots.

Trois idées portent le chapitre. La première est la fuite de données : une information que le
modèle n'aura pas au moment de prédire, ou pas avec le même sens, et qui lui donne la réponse
pendant l'apprentissage. Le numéro de session de Bot Hunter en est le cas d'école, avec un F1
de 1,000 en validation croisée et zéro bot attrapé la semaine suivante. La deuxième est que la
préparation est elle-même un apprentissage : un scaler ou un encodeur retient des statistiques,
qui doivent venir du seul jeu d'apprentissage, et un `Pipeline` le garantit par construction.
La troisième est qu'une bonne colonne construite exprime une hypothèse sur le phénomène, et ne
vaut que par son apport mesuré là où il compte.

Chaque chiffre de ce chapitre sort d'un script lancé dans le conteneur du labo MLOps
(scikit-learn 1.9.1, Python 3.12), sur le jeu Bot Hunter de deux semaines. Les questions
prolongent l'épisode [[m4-donnees]] du parcours, sans supposer qu'il a été lu.
