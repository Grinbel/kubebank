---
titre: "Mesurer honnêtement"
resume: >-
  Pourquoi l'exactitude ment quand les bots sont rares, ce que disent la matrice de confusion,
  la précision, le rappel et le F1, comment reconnaître un modèle qui a appris par cœur ou pas
  assez, et comment régler un modèle sans se tromper soi-même.
objectifs:
  - "lire une matrice de confusion et en tirer l'exactitude, la précision, le rappel et le F1 ;"
  - "choisir une métrique et un seuil de décision selon le coût de chaque erreur, avec une règle écrite d'avance ;"
  - "reconnaître le surapprentissage et le sous-apprentissage, et régulariser un arbre ou une régression logistique ;"
  - "organiser validation croisée stratifiée et jeu de test pour que le score annoncé reste honnête ;"
  - "traiter des classes déséquilibrées sans truquer la mesure."
---

Un détecteur de bots qui affiche 99 % de réussite peut n'attraper presque aucun bot. Ce
chapitre rassemble les questions qu'un jury pose pour savoir si tu sais lire un score : de
quoi il est fait, à quoi le comparer, et sur quelles données il a été mesuré. Un ingénieur
cloud dans une équipe MLOps n'entraîne pas forcément les modèles, mais c'est souvent lui qui
branche le tableau de bord et qui doit dire si un chiffre est rassurant ou trompeur. Les
réponses qui inquiètent récitent les formules sans pouvoir dire quelle erreur coûte le plus.

Toutes les questions partent du cas Bot Hunter : 3 000 sessions d'une plateforme en ligne
pour la semaine 1, dont 121 étiquetées bot par la modération, et 3 000 pour la semaine 2,
dont 181 bots qui ont en partie changé de comportement. Chaque script refait le même découpage :
70 % de la semaine 1 pour apprendre, 30 % mis de côté pour le test. C'est le terrain de
l'épisode [[m3-performance]] du parcours, que ces questions prolongent : l'épisode fait vivre
la chute d'un arbre à 99 %, les questions te donnent la version à redire à voix haute.

Chaque chiffre sort d'un script lancé dans le conteneur de labo `lab/mlops`, avec Python
3.12.16 et scikit-learn 1.9.1, et chaque sortie est recopiée telle quelle. Les notions de
statistique, comme la moyenne ou l'écart-type, sont posées là où elles servent.
