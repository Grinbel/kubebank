---
id: ext-operator
titre: "Qu'est-ce qu'un operator, et quand en as-tu besoin ?"
niveau: 2
tags: [operator, crd, controleurs]
verifie: docs
---

## Ce que l'intervieweur cherche

Le mot « operator » est partout, et beaucoup de candidats l'emploient pour dire « un truc
qu'on installe avec Helm ». Le jury veut la définition exacte, CRD plus contrôleur, et un
critère pour décider. La réponse qui l'inquiète propose un operator pour déployer une
application sans état qu'un Deployment gère très bien.

## Réponse en 30 secondes

Un operator est un contrôleur qui gère une application à travers une ressource
personnalisée. Il a deux moitiés. Une CRD, pour CustomResourceDefinition, ajoute à l'API un type qui décrit
l'application, par exemple une base de données avec sa version et sa politique de
sauvegarde. Un contrôleur, qui tourne dans le cluster comme n'importe quel Deployment,
surveille les objets de ce type. Il fait ce qu'un administrateur ferait : créer les
StatefulSets et les volumes, sauvegarder, enchaîner les étapes d'une montée de version. On
en a besoin quand l'exploitation demande des gestes que Kubernetes ne connaît pas, surtout
pour les systèmes à état. Pour une application sans état, un Deployment et un chart
suffisent : un operator n'ajouterait qu'un logiciel de plus à maintenir.

## Comprendre

La documentation de Kubernetes prend l'exemple d'une base de données fictive, SampleDB.
Sans operator, quelqu'un doit savoir dans quel ordre créer les volumes, le StatefulSet et
le Job d'initialisation, comment prendre une sauvegarde cohérente, et quelles migrations
lancer avant de changer de version. Ce savoir est dans la tête d'un administrateur ou dans
un document de procédures. Le pattern operator consiste à l'écrire dans un programme.

```diagram
type: blocks
caption: L'utilisateur ne décrit que la base voulue. L'operator, un Pod ordinaire, surveille cet objet et crée ou corrige les objets Kubernetes qui la réalisent.
nodes:
  - {id: user, label: utilisateur, sub: "kubectl apply", at: [1, 1], style: ext}
  - {id: cr, label: SampleDB prod, sub: "version, taille, sauvegardes", at: [2, 1]}
  - {id: op, label: operator, sub: "Deployment + ServiceAccount", at: [3, 1], style: accent}
  - {id: sts, label: StatefulSet, sub: "les Pods de la base", at: [2, 2]}
  - {id: pvc, label: PersistentVolumeClaims, sub: "les données", at: [3, 2]}
  - {id: job, label: Jobs, sub: "configuration, mise à niveau", at: [4, 2]}
groups:
  - {label: "API server", from: [2, 1], to: [2, 1]}
edges:
  - user -> cr: décrit
  - op -> cr: watch
  - op -> sts: crée
  - op -> pvc: crée
  - op -> job: crée
```

Le premier élément est la ressource personnalisée. Une CRD ajoute le type `SampleDB` à
l'API, et l'utilisateur crée un objet de ce type qui dit ce qu'il veut, par exemple une
base en telle version et de telle taille. Cet objet ne fait rien par lui-même, c'est une
demande enregistrée.

Le second élément est le contrôleur. C'est un programme client de l'API server, déployé
le plus souvent comme un Deployment dans le cluster, donc hors du control plane. Il
surveille les objets `SampleDB`. Quand il en voit un nouveau, il crée les
PersistentVolumeClaims, le StatefulSet et le Job de configuration initiale. Il planifie
les sauvegardes, en créant au bon moment un Pod qui se connecte à la base. Quand il
constate que la base tourne dans une version ancienne, il crée les Jobs qui la mettent à
niveau. Quand l'objet est supprimé, il prend un instantané puis retire le StatefulSet et
les volumes. Il suit le même principe que les contrôleurs natifs : comparer l'état voulu à l'état observé, et
agir sur l'écart, en boucle.

Cette boucle est ce qui distingue un operator d'un chart Helm. Helm est un client : il
envoie les manifestes du chart quand tu lances une installation ou une mise à jour, et il
n'a aucun composant qui tourne dans le cluster entre deux commandes. Un operator tourne en
permanence : il peut réagir à un Pod de base perdu ou à une sauvegarde en retard. Il
couvre l'exploitation courante, là où le chart ne couvre que l'installation.

Le critère de décision en découle. Si l'application se relance et se met à l'échelle sans
précaution particulière, les contrôleurs natifs savent déjà tout faire, et un operator
n'apporte rien. Si elle demande un ordre de démarrage, une élection de primaire, une
sauvegarde cohérente ou des migrations de schéma, quelqu'un doit porter ce savoir : un
operator existant, que tu installes, ou celui que tu écris.

Un operator a aussi un prix. C'est du code tiers qui s'exécute dans ton cluster, avec les
droits que tu accordes à son ServiceAccount pour créer et modifier des objets. La
documentation le rappelle : une CRD seule n'ajoute pas de point de défaillance, mais le
contrôleur livré avec elle en est un. Si son Pod est arrêté, les bases continuent de
tourner, mais plus personne ne répare, ne sauvegarde ni n'applique les changements des
objets `SampleDB`.

## Idée reçue

« Un operator est un composant du control plane, écrit en Go avec un SDK. » Un operator
est un client de l'API comme un autre. Il tourne dans des Pods ordinaires, avec un
ServiceAccount et des droits RBAC, c'est-à-dire des droits d'accès attribués par rôle. Il peut être écrit dans tout langage capable de parler
à l'API : la documentation cite des cadres pour Go, Java, Python, Rust, .NET et même le
shell. Ce qui fait un operator n'est pas l'outil, c'est le couple formé par une
ressource personnalisée et la boucle qui la réalise.

## Relances probables

- **Quelle différence entre un contrôleur et un operator ?** Tout operator est un
  contrôleur. Le mot operator désigne un contrôleur qui pilote une ressource personnalisée
  et qui porte le savoir d'exploitation d'une application précise. Le contrôleur de
  ReplicaSets est un contrôleur, pas un operator.
- **Que se passe-t-il si le Pod de l'operator tombe ?** Les applications qu'il gère
  continuent de tourner. Les objets personnalisés sont toujours acceptés par l'API server,
  mais plus rien ne les réalise jusqu'au retour du contrôleur, qui reprend alors à partir
  de l'état présent. Voir [[ext-crd]] et [[ext-controleur]].
- **Que regardes-tu avant d'installer un operator tiers ?** Les droits RBAC qu'il demande,
  ses CRD et leurs versions, ses webhooks d'admission et leur `failurePolicy`, les
  finalizers qu'il pose, et sa procédure de montée de version. Voir [[ext-webhooks]] et
  [[ext-finalizers]].
- **Comment est construit le contrôleur d'un operator ?** Autour d'un informer, d'une file
  de travail et d'une fonction de réconciliation idempotente, voir [[ext-controleur]].

## Sources

- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/ — Operator pattern : la définition, l'exemple SampleDB avec ses PersistentVolumeClaims, son StatefulSet, son Job de configuration, ses Pods de sauvegarde, ses Jobs de mise à niveau et l'instantané pris à la suppression.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/#deploying-operators — même page, section « Deploying operators » : le contrôleur tourne normalement hors du control plane, par exemple comme un Deployment.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/#writing-operator — même page, section « Writing your own operator » : tout langage capable de parler à l'API convient ; liste de cadres, dont shell-operator.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/#custom-controllers — Custom Resources, section « Custom controllers » : seule, une ressource personnalisée stocke des données ; c'est le contrôleur qui en fait une API déclarative.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/#third-party-code-and-new-points-of-failure — même page, section « Third party code and new points of failure » : la CRD n'ajoute pas de point de défaillance, le code livré avec elle si.
- #link https://helm.sh/docs/v3/faq/changes_since_helm2/#removal-of-tiller — Helm, « Changes Since Helm 2 », section « Removal of Tiller » : depuis Helm 3, plus aucun composant de Helm ne tourne dans le cluster.
- #link https://kubernetes.io/docs/concepts/architecture/controller/#running-controllers — Controllers, section « Ways of running controllers » : les contrôleurs natifs tournent dans kube-controller-manager, les autres comme des Pods ou hors du cluster.
