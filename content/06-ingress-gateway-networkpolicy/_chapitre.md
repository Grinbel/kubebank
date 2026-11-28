---
titre: Ingress, Gateway API et NetworkPolicy
resume: >-
  Faire entrer le trafic HTTP dans le cluster, décider qui a le droit de parler à qui, et
  savoir à chaque saut quel composant applique réellement la règle.
objectifs:
  - expliquer pourquoi un Ingress ou une Gateway ne fait rien sans contrôleur, et lire leurs règles d'hôte, de chemin et de TLS ;
  - décrire le partage des rôles de Gateway API, attacher une route d'un autre namespace et répartir le trafic par poids ;
  - écrire un default-deny qui laisse passer le DNS, et lire sans erreur la combinaison des sélecteurs d'une NetworkPolicy ;
  - dérouler le trajet d'une requête externe jusqu'au Pod, en nommant ce qui réécrit le paquet à chaque saut ;
  - dire ce qui a été annoncé pour ingress-nginx et pour les politiques d'administrateur, et quand un service mesh se justifie.
---

Ce chapitre couvre les deux questions que pose tout cluster exposé : comment une requête
venue de l'extérieur atteint le bon Pod, et comment empêcher le reste du cluster de
l'atteindre aussi. Un jury les pose parce qu'elles séparent vite ceux qui ont appliqué des
manifestes de ceux qui ont déjà cherché pourquoi une requête n'arrivait pas.

Une même idée traverse toutes les réponses : l'objet de l'API ne fait rien, c'est un
composant qui l'exécute. Un Ingress attend un ingress controller, une Gateway attend une
implémentation de Gateway API, une NetworkPolicy attend un plugin réseau qui la met en
œuvre. Chaque question montre donc deux choses, ce que dit l'objet et ce que fait le
composant, et les expériences le prouvent par une requête qui passe ou qui échoue. Le
contrôleur utilisé dans le laboratoire est Traefik Proxy v3.8.0, avec le canal standard
v1.7.0 de Gateway API. Ce qui relève de la spécification et ce qui relève de ce contrôleur
est signalé à chaque fois.

Le chapitre suit aussi l'actualité, parce que ce domaine a beaucoup bougé. L'API Ingress
est gelée et Gateway API est la voie recommandée. Le contrôleur ingress-nginx a été retiré
en mars 2026. Les politiques réseau d'administrateur ont changé de nom et de forme. Ces
réponses datent leurs affirmations et citent leurs sources, et tu gagneras à faire de même
en entretien.
