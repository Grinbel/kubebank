---
id: sto-base-de-donnees
titre: "Ferais-tu tourner une base de données sur Kubernetes ?"
niveau: 4
tags: [statefulset, conception, base-de-donnees, operateur]
verifie: docs
---

## Ce que l'intervieweur cherche

C'est une question de jugement, sans bonne réponse unique. Le jury écoute si tu sais ce que
Kubernetes apporte à une base, ce qu'il n'apporte pas, et sur quels critères tu décides.
Les deux réponses qui l'inquiètent sont symétriques : « jamais, Kubernetes est fait pour le
sans état », et « oui, un StatefulSet et c'est réglé ».

## Réponse en 30 secondes

Oui, à des conditions que je vérifie avant. Kubernetes fournit les fondations : le
StatefulSet donne à chaque membre une identité et un volume stables, le stockage CSI
persiste et suit le Pod, les règles d'ordonnancement répartissent les membres. Il ne
fournit pas ce qui fait une base en production : la réplication, l'élection d'un primaire,
la bascule, les sauvegardes, les montées de version. Ces tâches reviennent à un opérateur,
un contrôleur spécialisé qui automatise le travail de l'administrateur de la base. Je dis
donc oui avec un opérateur mûr, une base répliquée sur plusieurs nœuds, des sauvegardes
hors du cluster et une restauration testée. Si l'équipe n'a pas ces compétences et qu'un
service managé existe, je le prends.

## Comprendre

Partons d'un chiffre calculé à partir des valeurs par défaut documentées. Une base à un
seul Pod sur un disque réseau `ReadWriteOnce` perd son nœud. Avec les réglages par défaut,
il faut 50 secondes pour détecter la panne, cinq minutes avant que le Pod soit remplacé, puis six minutes avant que
le volume soit détaché de force : une douzaine de minutes d'arrêt, détaillée dans
[[sto-multi-attach]]. Aucun réglage de Kubernetes ne ramène cela à quelques secondes sans
risque pour les données. Ce qui le fait, c'est une base répliquée, dont un autre membre
prend le relais pendant que le premier est indisponible. La question « faut-il mettre une
base sur Kubernetes » devient donc « qui gère la réplication et la bascule ».

| Besoin d'une base | Ce que Kubernetes apporte | Ce qui reste à faire |
|---|---|---|
| Données qui survivent au Pod | PVC, PV, pilote CSI | choisir la classe, la politique de récupération, la taille |
| Un volume par membre | StatefulSet et `volumeClaimTemplates` | nettoyer ou réutiliser les claims |
| Identité stable des membres | noms de Pods et noms DNS fixes | configurer la réplication entre ces noms |
| Membres sur des nœuds distincts | anti-affinité, contraintes de répartition | les écrire, et prévoir un volume par zone |
| Survivre à une maintenance | PodDisruptionBudget | fixer le nombre minimal de membres |
| Réplication, primaire, bascule | rien | l'opérateur, ou la base elle-même |
| Sauvegarde et restauration | snapshots, si le pilote en propose | exporter hors du cluster, tester la restauration |
| Montée de version de la base | mise à jour ordonnée des Pods | migrations de schéma, compatibilité entre versions |

La moitié haute du tableau est le travail du StatefulSet et du stockage, décrit dans
[[sto-statefulset-pvc]]. La documentation résume ce qu'un StatefulSet garantit : des
identifiants réseau stables, un stockage stable, un déploiement et des mises à jour
ordonnés. Rien dans cette liste ne concerne le contenu des volumes. Le tutoriel officiel
qui déploie un MySQL répliqué avec un StatefulSet le montre par l'absurde : il lui faut des
conteneurs d'initialisation et un conteneur d'accompagnement pour cloner les données et
démarrer la réplication, et il prévient en tête que ce n'est pas une configuration de
production.

La moitié basse est le domaine de l'**opérateur**. La documentation définit le modèle :
un contrôleur associé à une ressource personnalisée, qui automatise ce que Kubernetes ne
fait pas lui-même. Ses exemples sont justement ceux d'une base : prendre et restaurer des
sauvegardes, gérer les montées de version avec les changements de schéma, choisir un
primaire pour une application qui ne sait pas l'élire seule. Tu décris la base voulue dans
un objet, et l'opérateur crée les StatefulSets, les claims et les Services, puis surveille
et répare. La qualité de la base sur Kubernetes est donc celle de son opérateur, et c'est
lui qu'il faut évaluer.

Trois contraintes viennent du cluster lui-même. Un Pod est mobile : une maintenance de
nœud ou une mise à jour du cluster l'évince, et sans PodDisruptionBudget un `kubectl drain`
peut arrêter trop de membres à la fois. Un PodDisruptionBudget borne ces arrêts
volontaires, mais pas les pannes. Le stockage a un lieu : un disque réseau peut suivre le
Pod sur un autre nœud, un disque local reste lié au sien, et la documentation avertit
qu'une application sur volume local doit tolérer l'indisponibilité de ce nœud, voire la
perte des données. Enfin les voisins comptent : une base veut des ressources garanties,
donc des demandes égales aux limites, pour être parmi les moins susceptibles d'être
évincées quand le nœud manque de ressources.

La décision tient alors en peu de critères. Une base de développement, un cache
reconstructible, une base par environnement de test : oui sans hésiter, la perte est
acceptable. Une base de production : oui si un opérateur éprouvé existe pour ce moteur, si
l'équipe sait le dépanner, et si la restauration a été jouée. Non si le seul argument est
l'uniformité de l'outillage, alors qu'un service managé offre déjà la bascule, les
sauvegardes et les correctifs.

## Idée reçue

« Kubernetes est fait pour les applications sans état, une base n'y a pas sa place. » Le
StatefulSet, les volumes persistants et CSI existent précisément pour les applications à
état, et la documentation en fait un usage normal. Ce qui est vrai, c'est que Kubernetes
ne sait rien de la base elle-même : il redémarre un Pod, il ne répare pas une réplication
cassée. L'erreur n'est pas de mettre une base dans le cluster, c'est de croire que le
cluster l'administre.

## Relances probables

- **Pourquoi pas un Deployment d'un réplica avec un PVC ?** Pour une instance unique,
  cela fonctionne, avec la stratégie `Recreate` pour que deux Pods n'écrivent jamais en
  même temps dans le volume. Mais la disponibilité est celle d'un seul Pod, donc celle du
  scénario de panne de nœud décrit plus haut.
- **Disque local ou disque réseau ?** Le disque local lie la donnée à un nœud : il ne
  convient qu'à une base qui réplique elle-même ses données sur plusieurs membres, puisque
  la perte du nœud emporte le volume. Le disque réseau survit au nœud, au prix d'un
  détachement puis d'un rattachement à chaque déplacement. Le choix de la zone se règle par
  [[sto-wait-for-first-consumer]].
- **Comment sauvegardes-tu ?** Par l'outil de la base ou de son opérateur, vers un
  stockage hors du cluster. Un snapshot de volume aide à revenir vite en arrière, mais ce
  n'est pas une sauvegarde et il ne vaut que l'état d'un arrêt brutal, voir
  [[sto-snapshots-clones]].
- **Que surveilles-tu en plus d'une base classique ?** Les claims proches de la
  saturation, puisqu'un volume plein arrête la base, voir [[sto-agrandir-volume]] ; le
  temps de montage des gros volumes, voir [[sto-fsgroup-selinux]] ; et le respect du
  PodDisruptionBudget pendant les maintenances, détaillé dans [[sched-pdb]].

## Ce qui distingue une réponse senior

Une réponse senior renverse la question : elle demande d'abord le temps d'arrêt et la
perte de données que le métier accepte, puis elle choisit. Elle évalue l'opérateur comme
une dépendance critique : qui le maintient, comment il gère la bascule, ce qu'il fait quand
lui-même est arrêté, et si la base continue de servir pendant ce temps. Elle chiffre le
coût humain, parce qu'une base dans le cluster ajoute une astreinte qui connaît à la fois
le moteur et Kubernetes. Elle isole enfin ce qui doit l'être : des nœuds réservés ou des
ressources garanties, une classe de stockage en `Retain`, une politique de rétention des
claims choisie et non subie, et un exercice de restauration au calendrier. Elle sait dire
non quand le service managé du fournisseur fait déjà tout cela pour moins cher que le
temps de l'équipe.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#using-statefulsets — StatefulSets, section « Using StatefulSets » : ce qu'un StatefulSet apporte, identifiants réseau stables, stockage stable, déploiement et mises à jour ordonnés.
- #link https://kubernetes.io/docs/tasks/run-application/run-replicated-stateful-application/ — Run a Replicated Stateful Application : un MySQL répliqué par StatefulSet, avec ses conteneurs d'initialisation et d'accompagnement, et l'avertissement « This is not a production configuration ».
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/#example — Operator pattern, section « An example operator » : ce qu'un opérateur automatise au-delà de Kubernetes, dont les sauvegardes, les montées de version avec changement de schéma et le choix d'un leader.
- #link https://kubernetes.io/docs/concepts/workloads/pods/disruptions/#pod-disruption-budgets — Disruptions, section « Pod disruption budgets » : un PodDisruptionBudget limite les interruptions volontaires, par exemple pour garder un quorum, et ne peut pas empêcher les interruptions involontaires.
- #link https://kubernetes.io/docs/reference/storage/volume-types/#local — Volume Types, section « local » : un volume local dépend de la disponibilité de son nœud, et l'application doit tolérer cette disponibilité réduite et une perte de données possible.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/#guaranteed — Pod Quality of Service Classes, section « Guaranteed » : les Pods de cette classe sont les moins susceptibles d'être évincés.
- #link https://kubernetes.io/docs/tasks/run-application/run-single-instance-stateful-application/ — Run a Single-Instance Stateful Application : une instance unique en Deployment avec la stratégie `Recreate`, à ne pas mettre à l'échelle.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#storage-force-detach-on-timeout — Node Shutdowns, section « Forced storage detach on timeout » : le délai de six minutes avant le détachement forcé d'un volume sur un nœud en mauvais état.
