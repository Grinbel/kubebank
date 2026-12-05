---
titre: "Règles, données, apprentissage"
resume: >-
  Ce qui distingue un programme qui suit des règles d'un modèle qui les tire des exemples, ce
  que contient un modèle une fois entraîné, et pourquoi une règle écrite à la main vieillit mal
  face à un adversaire qui s'adapte.
objectifs:
  - "nommer les objets du machine learning sur une vraie table : exemple, feature, étiquette, `X` et `y` ;"
  - expliquer comment une machine apprend un seuil, et ce qu'un modèle entraîné garde en mémoire ;
  - dire quand le machine learning ne se justifie pas, et contre quoi le comparer quand il se justifie ;
  - distinguer le score sur les exemples d'apprentissage de la capacité à généraliser ;
  - reconnaître que les données, étiquettes comprises, portent la connaissance et ses erreurs.
---

Ce chapitre pose les fondations sans lesquelles les autres se lisent mal. Un intervieweur qui
recrute un ingénieur cloud pour une équipe MLOps commence souvent par là : il veut entendre
la différence entre un `if` et un modèle, savoir si tu sais ce qu'un modèle contient une fois
sérialisé, et vérifier que tu ne confonds pas un bon score d'apprentissage avec un modèle qui
marche. Les réponses qui inquiètent récitent des définitions sans pouvoir montrer un seul
chiffre.

Toutes les questions partent du même cas concret, Bot Hunter : 3 000 sessions d'une
plateforme en ligne, la semaine du 2 au 8 novembre 2026, étiquetées bot ou humain par une
équipe de modération, puis 3 000 sessions de la semaine suivante, où les bots ont changé de
comportement. C'est le jeu du premier épisode du parcours, [[m1-eveil]], que ces questions
prolongent : l'épisode fait vivre l'échec de la règle écrite à la main, les questions te
donnent la version à redire à voix haute.

Chaque chiffre de ce chapitre sort d'un script lancé dans le conteneur de labo
`lab/mlops`, avec Python 3.12.16 et scikit-learn 1.9.1, et chaque sortie est recopiée telle
quelle. Le lecteur visé programme sans bagage statistique : la moyenne, la médiane et
l'écart-type sont posés là où ils servent, avec le code qui les calcule.
