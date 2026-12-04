---
titre: Helm et Kustomize
resume: >-
  Empaqueter, paramétrer et mettre à jour une application : ce que Helm garde en mémoire,
  ce que Kustomize transforme, et ce qui arrive quand le cluster ne ressemble plus au dépôt.
objectifs:
  - définir chart, release, values, base et overlay, et dire ce qui sépare un modèle d'un patch ;
  - montrer où Helm enregistre une release, ce que contient cet enregistrement et comment un rollback s'en sert ;
  - expliquer ce que `helm upgrade` envoie au cluster, avec Helm 3 puis avec le server-side apply de Helm 4 ;
  - écrire un overlay Kustomize avec un générateur, un patch et un component, et prédire le rollout qu'il déclenche ;
  - conduire un déploiement Helm en CI, puis remettre en état une release bloquée ou un objet qui a dérivé.
---

Presque aucune équipe n'applique ses manifestes à la main. Un jury demande donc très tôt
avec quoi tu livres, puis il creuse : il veut savoir si tu utilises Helm et Kustomize
comme des boîtes noires ou si tu sais ce que chacun envoie réellement à l'API server. Les
questions de ce chapitre montent dans cet ordre, du vocabulaire jusqu'à l'incident de
production : une release bloquée, un objet modifié à la main.

Deux idées structurent le chapitre. La première est que Helm et Kustomize ne font pas le
même métier. Kustomize transforme des manifestes complets par des patches et ne retient
rien : son résultat est un flux YAML que `kubectl` applique. Helm remplit des modèles avec
des values, et surtout il tient un registre : chaque installation est une release, dont
chaque révision est enregistrée dans un Secret du cluster. Ce registre rend possibles
l'historique, le rollback et la suppression propre, et il est aussi la source des pannes
propres à Helm.

La seconde idée est que le cluster ne ressemble pas toujours à ce que l'outil croit y
avoir mis. Quelqu'un modifie un Deployment avec `kubectl edit`, un pipeline est tué au
milieu d'un upgrade, une CRD a évolué sans que le chart la mette à jour. Les réponses
attendues d'un profil senior portent sur ces écarts. Toutes les démonstrations ont été
rejouées avec Helm v4.3.2, la version stable à la date d'écriture, et avec Kustomize
v5.8.1, embarqué dans kubectl v1.37.3. Quand Helm 3 se comporte autrement, la question le
dit et le montre.
