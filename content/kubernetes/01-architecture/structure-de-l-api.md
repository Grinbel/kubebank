---
id: arch-structure-api
titre: "Comment l'API Kubernetes est-elle organisée, et que garantissent alpha, beta et stable ?"
niveau: 2
tags: [api, versions, depreciation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que la ligne `apiVersion` de tes manifestes n'est pas pour toi une formule
recopiée. Il attend le vocabulaire exact, groupe, version, ressource, kind, et ce que
chaque niveau de maturité t'engage à surveiller lors d'une montée de version. La réponse
qui l'inquiète est « beta, c'est presque stable, on peut l'utiliser partout ».

## Réponse en 30 secondes

L'API est découpée en groupes, comme `apps` ou `batch`, et chaque groupe est versionné
séparément. Le champ `apiVersion` d'un manifeste donne le groupe et la version, par
exemple `apps/v1`. Le groupe historique, appelé core, s'écrit `v1` tout court. Dans un
groupe, la ressource est le nom utilisé dans l'URL, `deployments`, et le kind est le type
de l'objet, `Deployment`. La version indique le niveau d'engagement. Une version alpha est
désactivée par défaut et peut disparaître sans préavis. Une version beta est testée mais
peut encore changer, et elle a une durée de vie limitée. Une version stable reste servie
pendant toute la version majeure de Kubernetes. Un même objet peut être lu sous plusieurs
versions, parce que l'API server convertit à la volée.

## Comprendre

Dans le laboratoire, le Deployment `web` du namespace `demo-arch-api` se lit à une adresse
précise de l'API server, le programme qui expose l'API HTTP du cluster. Un Deployment est
l'objet qui fait tourner une application en un ou plusieurs Pods, des groupes de
conteneurs, et un namespace est un espace de noms qui regroupe des objets. Chaque segment de ce chemin correspond à un des mots de la
question.

```text
/apis/apps/v1/namespaces/demo-arch-api/deployments/web
  │    │   │             │                │         └─ nom de l'objet
  │    │   │             │                └─ ressource, en minuscules et au pluriel
  │    │   │             └─ namespace, absent pour une ressource de portée cluster
  │    │   └─ version du groupe
  │    └─ groupe d'API
  └─ /apis pour les groupes nommés, /api pour le groupe core
```

Un **groupe d'API** rassemble des ressources d'un même domaine : `apps` pour les
Deployments et les StatefulSets, `batch` pour les Jobs, `rbac.authorization.k8s.io` pour
les droits. Les groupes existent pour que chaque domaine évolue à son rythme et pour que
l'API puisse être étendue : une ressource personnalisée arrive avec son propre groupe. Les
premiers objets de Kubernetes, comme les Pods, les Services et les Namespaces, vivent dans
un groupe sans nom, dit core, servi sous `/api/v1`. C'est pour cela qu'un Pod s'écrit
`apiVersion: v1` et un Deployment `apiVersion: apps/v1`.

La ressource et le kind désignent la même chose vue de deux côtés. La ressource est le nom
qui figure dans l'URL et dans les règles RBAC, le contrôle d'accès par rôles de l'API :
ici `deployments`. Le kind est le nom du schéma
de l'objet échangé, `Deployment`, celui que tu écris dans le champ `kind`. La commande
`kubectl api-resources` affiche les deux en regard.

La version porte sur le groupe entier, et son nom dit ce que le projet te promet.

| Niveau | Nom de version | Servie par défaut | Engagement |
|---|---|---|---|
| Alpha | `v1alpha1` | non | peut changer de façon incompatible ou disparaître à n'importe quelle version, sans préavis |
| Beta | `v1beta1` | non, sauf les API beta antérieures à Kubernetes 1.22 | bien testée, peut encore changer ; dépréciée au plus tard 9 mois ou 3 versions mineures après son introduction, le plus long des deux, puis retirée dans le même délai |
| Stable | `v1`, `v2` | oui | reste disponible pour toutes les versions futures de la même version majeure de Kubernetes |

Plusieurs versions d'un même groupe peuvent être servies en même temps, et elles ne
désignent pas des objets différents. Dans le laboratoire, l'autoscaler `web`, un objet
HorizontalPodAutoscaler qui ajuste le nombre de Pods d'un Deployment selon la charge, est lisible
en `autoscaling/v1` et en `autoscaling/v2`. Les deux réponses portent le même identifiant
unique et pas les mêmes champs : la version 1 dit `targetCPUUtilizationPercentage: 80`, la
version 2 exprime la même cible dans une liste `metrics`. L'objet n'est stocké qu'une fois
dans etcd, et l'API server le convertit vers la version demandée. Tu peux donc migrer tes
manifestes vers une nouvelle version sans recréer les objets.

Le retrait d'une version suit une politique écrite. Un élément d'API ne peut être retiré
qu'en changeant de version, et une version ne peut être dépréciée qu'au profit d'une
version au moins aussi stable. Avant le retrait, l'API server signale chaque usage d'une
API dépréciée par un avertissement que `kubectl` affiche. Tu le vois ci-dessous avec les
Endpoints du groupe core, les listes d'adresses des Pods placés derrière un Service, dépréciés depuis Kubernetes 1.33 au profit des EndpointSlices.

## Vérifie-le toi-même

Commence par les ressources du groupe `apps`, puis crée un Deployment et lis-le par son
chemin dans l'API, sans la mise en forme de `kubectl`.

```bash
kubectl api-resources --api-group=apps
kubectl create namespace demo-arch-api
kubectl -n demo-arch-api create deployment web \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl get --raw /apis/apps/v1/namespaces/demo-arch-api/deployments/web | head -c 110
kubectl get --raw /api/v1/namespaces/demo-arch-api/pods | head -c 60
```

- `--api-group=apps` : ne liste que les ressources de ce groupe.
- `-n demo-arch-api` : le namespace de l'expérience.
- `--image=...` : l'image de test du projet Kubernetes ; `netexec` y lance un serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--raw` : envoie une requête GET sur le chemin donné et affiche la réponse brute de
  l'API server.
- `-c 110` : `head` ne garde que les 110 premiers octets de la réponse.

```console
NAME                  SHORTNAMES   APIVERSION   NAMESPACED   KIND
controllerrevisions                apps/v1      true         ControllerRevision
daemonsets            ds           apps/v1      true         DaemonSet
deployments           deploy       apps/v1      true         Deployment
replicasets           rs           apps/v1      true         ReplicaSet
statefulsets          sts          apps/v1      true         StatefulSet
namespace/demo-arch-api created
deployment.apps/web created
{"kind":"Deployment","apiVersion":"apps/v1","metadata":{"name":"web","namespace":"demo-arch-api","uid":"0ec777
{"kind":"PodList","apiVersion":"v1","metadata":{"resourceVer
```

La colonne `NAME` donne la ressource et la colonne `KIND` le kind. Le Deployment se lit
sous `/apis/apps/v1`, les Pods sous `/api/v1` : le groupe core n'a pas de segment de
groupe. Crée maintenant un autoscaler, regarde les versions que sert son groupe, et lis le
même objet dans chacune. Prédis ce qui sera identique et ce qui différera.

```bash
kubectl -n demo-arch-api autoscale deployment web --min=1 --max=3 --cpu=80%
kubectl get --raw /apis/autoscaling
kubectl -n demo-arch-api get horizontalpodautoscalers.v2.autoscaling web -o jsonpath='{.apiVersion}{" "}{.metadata.uid}{"\n"}{.spec}{"\n"}'
kubectl -n demo-arch-api get horizontalpodautoscalers.v1.autoscaling web -o jsonpath='{.apiVersion}{" "}{.metadata.uid}{"\n"}{.spec}{"\n"}'
```

- `--min=1` et `--max=3` : les bornes du nombre de réplicas.
- `--cpu=80%` : la cible, 80 % du CPU demandé par les Pods.
- `horizontalpodautoscalers.v2.autoscaling` : la forme `ressource.version.groupe` impose à
  `kubectl` la version à demander.
- `-o jsonpath='...'` : affiche la version, l'identifiant unique, puis le `spec`.

```console
horizontalpodautoscaler.autoscaling/web autoscaled
{"kind":"APIGroup","apiVersion":"v1","name":"autoscaling","versions":[{"groupVersion":"autoscaling/v2","version":"v2"},{"groupVersion":"autoscaling/v1","version":"v1"}],"preferredVersion":{"groupVersion":"autoscaling/v2","version":"v2"}}
autoscaling/v2 9d679db6-88b4-4104-85e8-a809bad39d82
{"maxReplicas":3,"metrics":[{"resource":{"name":"cpu","target":{"averageUtilization":80,"type":"Utilization"}},"type":"Resource"}],"minReplicas":1,"scaleTargetRef":{"apiVersion":"apps/v1","kind":"Deployment","name":"web"}}
autoscaling/v1 9d679db6-88b4-4104-85e8-a809bad39d82
{"maxReplicas":3,"minReplicas":1,"scaleTargetRef":{"apiVersion":"apps/v1","kind":"Deployment","name":"web"},"targetCPUUtilizationPercentage":80}
```

Le groupe `autoscaling` sert deux versions et annonce `v2` comme version préférée, celle
que `kubectl` choisit quand tu ne précises rien. L'identifiant est le même dans les deux
lectures : c'est un seul objet, converti dans deux schémas. Regarde enfin une dépréciation
et une API beta non servie.

```bash
kubectl -n demo-arch-api get endpoints
kubectl get --raw /apis/coordination.k8s.io
kubectl get leasecandidates
```

```console
Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice
No resources found in demo-arch-api namespace.
{"kind":"APIGroup","apiVersion":"v1","name":"coordination.k8s.io","versions":[{"groupVersion":"coordination.k8s.io/v1","version":"v1"}],"preferredVersion":{"groupVersion":"coordination.k8s.io/v1","version":"v1"}}
error: the server doesn't have a resource type "leasecandidates"
```

La première ligne est l'avertissement de dépréciation, renvoyé par l'API server et affiché
par `kubectl`. Les deux dernières montrent une API beta désactivée par défaut : la
ressource LeaseCandidate existe dans Kubernetes 1.37 en `coordination.k8s.io/v1beta1`,
mais le groupe ne sert que `v1` tant que personne n'a activé la version beta. Supprime le
namespace.

```bash
kubectl delete namespace demo-arch-api
```

## Idée reçue

« Une API beta est activée par défaut. » C'est vrai seulement pour les API beta introduites
avant Kubernetes 1.22. Depuis la version 1.24, une nouvelle version beta d'API n'est servie que si l'administrateur l'active avec l'option
`--runtime-config` de l'API server. La confusion vient des feature gates, les
interrupteurs de fonctionnalités : une fonctionnalité au stade beta est en général activée
par défaut, mais pas la version d'API beta qui l'accompagne. Sur un cluster managé, tu ne
peux donc compter que sur les API stables et sur ce que le fournisseur a choisi d'activer.

## Relances probables

- **Comment repérer les API dépréciées avant une montée de version ?** Par les
  avertissements que l'API server renvoie à chaque appel, visibles dans la sortie de
  `kubectl` et dans les journaux des outils, et par le guide de migration, qui liste les
  API retirées par version. Tu peux aussi désactiver une version sur un cluster de test
  avec `--runtime-config` pour simuler son retrait. L'ordre complet d'une montée de version
  est dans [[ops-mise-a-jour-version-skew]].
- **Faut-il recréer les objets quand une version d'API est retirée ?** Non, tant qu'une
  autre version du même groupe est servie. Les objets restent lisibles par la nouvelle
  version, puisque toutes les versions sont des représentations des mêmes données. Ce sont
  les manifestes et les clients qu'il faut mettre à jour.
- **Qu'est-ce qu'une sous-ressource ?** Un chemin sous un objet, qui expose une partie de
  cet objet ou une opération : `/status`, `/scale`, ou `/eviction` pour un Pod. Elle a ses
  propres verbes et ses propres droits RBAC.
- **Où va une ressource définie par une CustomResourceDefinition ?** Dans le groupe et les
  versions que sa définition déclare, sous `/apis` comme les groupes intégrés. Le même
  vocabulaire s'applique, et les mêmes commandes de découverte la listent.
  Ce que l'API server fait à la création d'une telle définition est dans [[ext-crd]].

## Sources

- #link https://kubernetes.io/docs/reference/using-api/#api-versioning — API Overview, section « API versioning » : la définition des niveaux alpha, beta et stable, les versions désactivées par défaut, la durée de vie maximale d'une version beta.
- #link https://kubernetes.io/docs/reference/using-api/#api-groups — API Overview, section « API groups » : le groupe core sous `/api/v1` et les groupes nommés sous `/apis/$GROUP_NAME/$VERSION` ; la section suivante, « Enabling or disabling API groups », décrit l'option `--runtime-config` qui active ou désactive une version.
- #link https://kubernetes.io/docs/concepts/overview/kubernetes-api/#api-groups-and-versioning — The Kubernetes API, section « API groups and versioning » : le versionnement se fait au niveau de l'API, et les différentes versions sont des représentations des mêmes données persistées.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#standard-api-terminology — Kubernetes API Concepts, section « Kubernetes API terminology » : resource type, kind, collection, sous-ressource.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-uris — Kubernetes API Concepts, section « Resource URIs » : la forme des chemins pour une ressource de portée cluster, de namespace, et pour une sous-ressource.
- #link https://kubernetes.io/docs/reference/deprecation-policy/ — Kubernetes Deprecation Policy : les règles 1 à 4, dont le retrait par changement de version, l'aller-retour sans perte entre versions et la durée de vie par niveau.
- #link https://kubernetes.io/docs/reference/using-api/deprecation-guide/ — Deprecated API Migration Guide : les API retirées par version de Kubernetes et la façon de repérer et de migrer les usages.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#feature-stages — Feature Gates, section « Feature stages » : une fonctionnalité beta est en général activée par défaut, alors que les groupes d'API beta sont désactivés par défaut ; la fin de la page précise que les nouvelles API beta ne sont plus activées par défaut depuis Kubernetes 1.24.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#endpoints — Service, section « Endpoints (deprecated) » : l'API Endpoints est dépréciée depuis la v1.33 au profit d'EndpointSlice.
- #link https://kubernetes.io/docs/concepts/cluster-administration/coordinated-leader-election/ — Coordinated Leader Election : la ressource LeaseCandidate demande d'activer le groupe `coordination.k8s.io/v1beta1`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-resources — Using RBAC Authorization, section « Referring to resources » : une sous-ressource se désigne à part dans une règle RBAC, par exemple `pods/log`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/ — Extend the Kubernetes API with CustomResourceDefinitions : une définition déclare son groupe et ses versions, et la ressource est servie sous `/apis/<groupe>/<version>`.
