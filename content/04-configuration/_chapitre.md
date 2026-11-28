---
titre: Configuration et secrets
resume: >-
  Sortir la configuration de l'image : ConfigMaps, Secrets, variables et fichiers, ce qui se
  met à jour tout seul et ce qui exige un redémarrage.
objectifs:
  - choisir entre ConfigMap et Secret, et dire ce qu'un Secret protège et ne protège pas ;
  - injecter une configuration en variable d'environnement ou en fichier, et prévoir ce qui suit une mise à jour ;
  - expliquer comment le kubelet remplace les fichiers d'un volume, et pourquoi `subPath` ne suit pas ;
  - diagnostiquer un Pod bloqué par un ConfigMap absent, une clé manquante ou un registre privé ;
  - comparer les outils qui gardent les secrets hors de Git et hors du cluster.
---

Un jury pose ces questions parce que la configuration est l'endroit où une application
conteneurisée casse le plus souvent en production. L'image est la même partout, et tout ce
qui change d'un environnement à l'autre passe par les objets de ce chapitre. Une réponse
vague sur la différence entre un ConfigMap et un Secret, ou la certitude qu'un Secret est
chiffré, signale un candidat qui n'a jamais eu à expliquer une fuite ou une mise à jour
ratée.

Trois idées structurent le chapitre. La première est que la configuration vit dans l'API,
à côté des Pods, et qu'elle y entre par deux portes : des variables d'environnement, lues
une fois au démarrage du conteneur, ou des fichiers, que le kubelet tient à jour. Presque
toutes les surprises viennent de cette différence. La deuxième est qu'un Secret est un
objet de l'API comme un autre : il est encodé, pas chiffré, et sa protection repose sur
les droits d'accès, sur le chiffrement au repos et sur ce que tu fais de lui hors du
cluster. La troisième est que rien ne redémarre un Pod quand sa configuration change, et
que c'est à toi d'organiser ce redémarrage.

Les questions montent du vocabulaire vers le mécanisme. Les premières posent les objets et
leurs usages. Celles du milieu traitent les cas qui bloquent un déploiement : une
référence absente, une commande mal surchargée, un registre privé. Les dernières ouvrent
le kubelet pour montrer comment un fichier monté change sous les pieds de l'application,
puis sortent du cluster pour comparer les façons de gérer des secrets en production.
