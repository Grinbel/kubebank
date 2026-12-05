---
titre: "Prédire avec étiquettes : du modèle simple au modèle puissant"
resume: >-
  Régression logistique, arbre de décision et forêt aléatoire sur les sessions du détecteur de
  bots : ce que chacun calcule, ce qu'il sait expliquer, et pourquoi aucun n'est le meilleur
  partout.
objectifs:
  - découper un jeu en apprentissage et test, avec stratification et graine, et dire pourquoi on ne juge jamais un modèle sur ce qu'il a appris ;
  - refaire à la main la décision d'une régression logistique et lire ses coefficients sans tomber dans le piège des unités et des colonnes corrélées ;
  - expliquer comment un arbre choisit ses coupures et pourquoi une forêt de 200 arbres tirés au hasard fait mieux qu'un seul ;
  - mesurer ce qui compte pour un modèle par permutation plutôt que par impureté, et expliquer une décision isolée ;
  - "trancher entre performance et interprétabilité, et dire ce que le théorème No Free Lunch démontre vraiment."
---

L'apprentissage supervisé est la partie du métier qu'on croit connaître parce qu'on a déjà
tapé `fit` et `predict`. Un jury l'éprouve autrement : il te demande ce que le modèle a
calculé, pourquoi la note que tu annonces est honnête, et ce que tu répondras à la personne
que le modèle vient de bloquer. Les questions de ce chapitre partent toutes des sessions de
la semaine 1 du détecteur de bots, 3000 sessions dont 121 étiquetées bots, et de scripts
que tu relances dans le conteneur de labo.

Trois idées portent le chapitre. La première est qu'une note ne vaut que sur des exemples
que le modèle n'a pas vus, découpés avec soin. La deuxième est que chaque modèle porte une
hypothèse sur la forme des données : une droite pour la logistique, des rectangles pour les
arbres, et c'est elle qui décide hors des exemples. La troisième est que l'explication a un
prix : la forêt gagne en score, la logistique gagne en raisons, et le choix dépend de qui
doit comprendre la décision.

Les questions prolongent l'épisode [[m2a-supervise]], qui raconte ce duel en entier, sans le
supposer lu. Chaque chiffre a été relevé dans le conteneur `lab/mlops`, avec scikit-learn
1.9.1 et Python 3.12.16.
