---
titre: Architecture et modèle déclaratif
resume: >-
  Qui décide, qui exécute, et par où passe chaque échange : le fonctionnement d'un cluster
  avant de parler de ses objets.
objectifs:
  - nommer chaque composant du control plane et d'un nœud, et dire ce qui casse quand il s'arrête ;
  - dérouler de mémoire ce qui se passe entre `kubectl apply` et un conteneur qui tourne ;
  - expliquer ce qu'est une boucle de réconciliation et pourquoi Kubernetes est déclaratif ;
  - dire ce que contient etcd, qui a le droit de lui parler et ce que coûte sa perte.
---

Un entretien Kubernetes commence presque toujours ici. La question d'ouverture paraît
scolaire, mais elle sert de sonde : le jury écoute si tu décris un mécanisme ou si tu récites
une liste de noms. Tout le reste du livre s'appuie sur trois idées posées dans ce chapitre.

La première idée est que tout passe par l'API server. Aucun composant ne donne d'ordre à un
autre : chacun lit et écrit des objets dans l'API, et réagit à ce qu'il y voit. La deuxième
est que tu décris un état voulu, jamais une suite d'actions. Des boucles de contrôle
comparent en permanence cet état voulu à l'état observé et corrigent l'écart. La troisième
est que le control plane décide et que les nœuds exécutent, ce qui explique pourquoi une
application continue de répondre quand le control plane est en panne.
