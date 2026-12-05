---
titre: "Découvrir sans étiquettes"
resume: >-
  k-means, DBSCAN, distances et mise à l'échelle : comment un algorithme qui ne connaît pas la
  colonne « bot » a révélé les bots furtifs de la semaine 2, et comment on transforme sa
  découverte en étiquettes sans se mentir.
objectifs:
  - "dire ce qu'un modèle non supervisé apprend, et ce qu'il ne peut pas savoir sans un humain ;"
  - "faire tourner et régler k-means et DBSCAN, et lire leur résultat ;"
  - "expliquer pourquoi une distance exige des colonnes centrées-réduites ;"
  - "distinguer un point isolé, un groupe trop dense et une nouveauté, et choisir le détecteur qui va avec ;"
  - "organiser une labellisation assistée et comparer honnêtement supervisé et non supervisé."
---

Un modèle supervisé ne reconnaît que ce qu'on lui a montré. Le jour où une nouvelle famille de
bots arrive, il la range sans broncher dans la classe « humain », et le tableau de bord reste
calme. Ce chapitre rassemble les questions qu'un jury pose sur l'autre famille d'algorithmes,
celle qui reçoit les colonnes sans l'étiquette et décrit la forme des données : où les sessions
s'entassent, où elles sont rares, lesquelles ne ressemblent à rien de connu.

Toutes les réponses partent du même cas, celui de l'épisode [[m2b-non-supervise]] : la
semaine 2 du jeu Bot Hunter, ses 3000 sessions, ses 120 bots ralentis et ses 45 bots furtifs
qui rejouent une session humaine. Trois idées portent le chapitre. Un clustering rend des
numéros, jamais des noms ; il faut un humain pour dire ce qu'est un groupe. Tout clustering
repose sur une distance, donc sur l'échelle des colonnes et sur une idée de ce qu'est un
groupe, rond pour k-means, dense pour DBSCAN. Enfin, une découverte ne vaut que mesurée sur
des sessions qui n'ont servi ni à la trouver ni à l'étiqueter.

Chaque chiffre a été relevé dans le conteneur du labo (`lab/mlops`, Python 3.12.16,
scikit-learn 1.9.1), avec les scripts recopiés dans chaque question.
