---
titre: "Déployer, surveiller, réentraîner"
resume: >-
  Servir le modèle derrière une API conteneurisée, le rendre reproductible, voir qu'il vieillit
  sans la moindre erreur, et savoir quand le réentraîner et comment revenir en arrière.
objectifs:
  - "servir un modèle par une API qui le charge une fois et valide chaque entrée ;"
  - "dire ce qu'il faut figer pour qu'un modèle se recharge et se refasse à l'identique : versions, image, graine, données ;"
  - "distinguer dérive des données et dérive de concept, et les mesurer avec le PSI et le test de Kolmogorov-Smirnov sans se laisser tromper par une valeur p ;"
  - "concevoir une surveillance qui tient compte du retard des étiquettes, des alertes écrites d'avance et une règle de promotion qui ne se réécrit pas après coup ;"
  - "juger qu'un système de machine learning est prêt pour la production, avec la dette qu'il porte."
---

Un modèle qui tourne dans ton terminal ne bloque aucun bot. Le mettre en production, c'est le
faire répondre à d'autres programmes, à toute heure, sur une machine qui n'est pas la tienne,
pendant des mois où le monde change sous lui. Ce chapitre rassemble les questions qu'un jury
pose à un ingénieur cloud qui rejoint une équipe MLOps : comment on sert un modèle, pourquoi il
casse en changeant de serveur, ce qu'on surveille quand les vraies réponses arrivent en retard,
et comment on décide de le remplacer.

Toutes les réponses partent du cas de l'épisode [[m5-usine]] : la forêt aléatoire de 200 arbres
du jeu Bot Hunter, entraînée sur la semaine 1, servie par une API FastAPI, puis confrontée à la
semaine 2. Trois idées portent le chapitre. Un modèle n'est pas un fichier isolé : c'est un
fichier, le code qui le prépare, des versions exactes et une graine, et si l'un des quatre change,
il casse ou il ment. Les pannes les plus graves sont silencieuses : des colonnes dans le désordre,
un avertissement perdu dans un journal, des bots furtifs que rien ne trahit avant les étiquettes.
Enfin, toute règle de décision, alerte ou promotion, s'écrit avant de regarder les données.

Le déploiement sur Kubernetes lui-même, les sondes, les rollouts et le retour arrière d'un
Deployment, est traité dans le domaine Kubernetes ; les questions y renvoient. Chaque chiffre a
été relevé dans le conteneur du labo (`lab/mlops`, Python 3.12.16, scikit-learn 1.9.1), avec les
scripts recopiés dans chaque question.
