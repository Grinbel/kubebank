---
titre: GitOps et Argo CD
resume: >-
  Faire de Git la source de l'état voulu et laisser un agent du cluster le réconcilier :
  les principes, le fonctionnement d'Argo CD et ce que ce modèle change en production.
objectifs:
  - énoncer les quatre principes du GitOps et dire ce qui sépare un déploiement en pull d'un déploiement en push ;
  - nommer les composants d'Argo CD, lire les états d'une Application et régler auto-sync, self-heal et prune ;
  - ordonner un déploiement avec les phases, les sync waves et les hooks, et expliquer une dérive permanente ;
  - cloisonner des équipes avec les projets, générer des Applications à l'échelle et choisir une topologie multi-cluster ;
  - dire ce qui se passe quand Argo CD tombe ou est compromis, et comment s'en prémunir.
---

Le GitOps revient dans presque tous les entretiens de plateforme, parce qu'il touche à la
fois au déploiement, à la sécurité et à l'organisation des équipes. Les premières
questions paraissent simples, et elles servent de filtre : le jury écoute si tu décris un
agent qui tire l'état voulu et le réconcilie en continu, ou un pipeline qui lance
`kubectl apply` depuis un dépôt Git. Les questions suivantes vérifient que tu as exploité
l'outil, pas seulement installé sa démonstration.

Trois idées structurent le chapitre. La première est que l'état voulu vit dans Git et
qu'un agent du cluster va le chercher, ce qui retire les accès au cluster des mains de la
CI. La deuxième est qu'Argo CD compare en permanence deux choses, les manifestes de Git
et les objets du cluster, et que presque toutes ses surprises viennent de cette
comparaison : un état `Synced` qui ne dit rien de la santé, un HPA qui fait dériver un
Deployment, un prune qui supprime ce que Git ne décrit plus. La troisième est qu'un agent
qui peut tout déployer concentre le risque, ce qui explique la place des projets, du RBAC
et des garde-fous dans les questions de niveau senior.

Toutes les expériences ont été relevées avec Argo CD v3.6.3 et Argo Rollouts, installés
sur le cluster du laboratoire. Elles s'enchaînent : la première question installe
Argo CD, la question sur l'objet Application crée un petit serveur Git dans le cluster,
et les suivantes s'en servent. La dernière question démonte le tout. Tu peux donc suivre
le chapitre dans l'ordre sans rien préparer d'autre.
