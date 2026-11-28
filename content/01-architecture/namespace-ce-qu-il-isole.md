---
id: arch-namespaces
titre: "À quoi sert un namespace, et qu'est-ce qu'il n'isole pas ?"
niveau: 1
tags: [namespace, isolation, multi-tenant]
verifie: cluster
---

## Ce que l'intervieweur cherche

La première moitié de la question est facile, la seconde est le vrai test. Le jury veut
savoir si tu confonds un rangement dans l'API avec une frontière de sécurité. La réponse
qui l'inquiète est « chaque équipe a son namespace, donc elles sont isolées ».

## Réponse en 30 secondes

Un namespace est un espace de noms dans un cluster : deux équipes peuvent chacune avoir un
Service `web` sans se gêner. C'est aussi l'unité à laquelle on accroche les règles, puisque
les droits RBAC, les quotas de ressources et les politiques réseau se définissent par
namespace. En revanche, un namespace seul n'isole rien à l'exécution. Par défaut, un Pod
joint n'importe quel Pod ou Service d'un autre namespace. Les Pods de tous les namespaces
partagent les mêmes nœuds, donc le même noyau. Et certains objets, comme les Nodes, les
PersistentVolumes ou les StorageClasses, n'appartiennent à aucun namespace. Un namespace
cloisonne l'API, pas le réseau ni les machines : l'isolation se construit en lui ajoutant
RBAC, quotas et NetworkPolicies.

## Comprendre

Dans le laboratoire, deux équipes reçoivent chacune un namespace, `demo-arch-equipe-a` et
`demo-arch-equipe-b`. Chacune y crée un Deployment `web`, l'objet qui fait tourner une
application dans un ou plusieurs Pods, ces groupes de conteneurs que le cluster place sur
ses machines. Chacune crée aussi un Service `web`, une adresse stable et un nom DNS placés
devant ces Pods. Les deux créations réussissent, alors que deux objets du même type ne peuvent pas porter le même nom
dans un seul namespace. C'est le premier rôle d'un namespace : il délimite la portée des
noms, comme un dossier délimite celle des noms de fichiers.

```diagram
type: blocks
caption: Le namespace sépare les noms et les droits dans l'API. Le trafic, lui, franchit la frontière, et les deux Pods tournent sur le même nœud.
nodes:
  - {id: pa, label: Pod web, sub: "10.244.2.30", at: [1, 1]}
  - {id: sa, label: Service web, sub: "nom court : web", at: [2, 1]}
  - {id: sb, label: Service web, sub: "web.demo-arch-equipe-b", at: [1, 3], style: accent}
  - {id: pb, label: Pod web, sub: "10.244.2.31", at: [2, 3]}
  - {id: node, label: "nœud kubebank-worker", sub: "un seul noyau Linux pour les deux Pods", at: [1, 4], w: 2, style: muted}
groups:
  - {label: "namespace demo-arch-equipe-a", from: [1, 1], to: [2, 1]}
  - {label: "namespace demo-arch-equipe-b", from: [1, 3], to: [2, 3]}
edges:
  - pa -> sa: "http://web"
  - pa => sb: HTTP, passe
  - sb -> pb
```

Ce rôle se prolonge dans le DNS du cluster. Un Service reçoit un nom de la forme
`<service>.<namespace>.svc.cluster.local`. Un conteneur qui demande simplement `web`
obtient le Service de son propre namespace, ce qui permet de déployer la même configuration
en développement et en production. Pour viser le Service d'un autre namespace, il suffit
d'ajouter le nom de ce namespace : `web.demo-arch-equipe-b`.

Le deuxième rôle est de servir de point d'accroche aux règles. Un Role RBAC (Role-Based
Access Control, le contrôle d'accès par rôles de l'API) donne des droits dans un namespace
précis. Un ResourceQuota plafonne la consommation totale d'un namespace. Une NetworkPolicy,
qui filtre le trafic des Pods, s'applique aux Pods de son namespace. Dans le laboratoire,
le compte de service de l'équipe A, l'identité sous laquelle ses Pods appellent l'API,
reçoit le droit de lister les Pods : l'API lui répond
oui dans son namespace et non dans celui de l'équipe B.

Tout ce qui n'est pas une règle posée par quelqu'un reste ouvert, et c'est la seconde
moitié de la réponse. Côté réseau, la documentation est explicite : par défaut, tous les
Pods d'un cluster peuvent communiquer entre eux. Le Pod de l'équipe A appelle donc le
Service de l'équipe B et reçoit sa réponse : c'est la flèche accentuée du schéma. Côté
machines, des Pods de namespaces différents partagent les mêmes nœuds : dans notre relevé,
les deux Pods `web` tournent sur `kubebank-worker`, et les conteneurs sont des processus
qui partagent le noyau de leur nœud. Côté API enfin, certains types d'objets
sont de portée cluster et n'ont pas de namespace : les Nodes, qui représentent les
machines, les PersistentVolumes et les StorageClasses, qui décrivent le stockage, les
ClusterRoles, des Roles valables dans tout le cluster, les définitions de ressources personnalisées, et les
namespaces eux-mêmes.

Le namespace fournit donc le découpage, et l'isolation vient de ce que tu poses dessus :
des Roles limités au namespace, un ResourceQuota, une NetworkPolicy qui refuse le trafic
par défaut. Quand les équipes ne se font pas confiance, la documentation ajoute des nœuds
dédiés ou des conteneurs en bac à sable, voire un cluster par équipe.

## Vérifie-le toi-même

Crée les deux namespaces, puis le même Deployment et le même Service dans chacun.

```bash
kubectl create namespace demo-arch-equipe-a
kubectl create namespace demo-arch-equipe-b
kubectl -n demo-arch-equipe-a create deployment web \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-arch-equipe-a expose deployment web --port=80 --target-port=8080
kubectl -n demo-arch-equipe-b create deployment web \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-arch-equipe-b expose deployment web --port=80 --target-port=8080
kubectl -n demo-arch-equipe-a rollout status deployment/web
kubectl -n demo-arch-equipe-b rollout status deployment/web
```

- `-n` : le namespace visé par la commande.
- `--image=...` : l'image de test du projet Kubernetes ; `netexec` y lance un serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du conteneur visé.
- `rollout status` : attend que le Pod du Deployment soit prêt avant de rendre la main.

Relève le nom, l'adresse et le nœud de chaque Pod.

```bash
kubectl -n demo-arch-equipe-a get pods -o custom-columns=POD:.metadata.name,IP:.status.podIP,NODE:.spec.nodeName
kubectl -n demo-arch-equipe-b get pods -o custom-columns=POD:.metadata.name,IP:.status.podIP,NODE:.spec.nodeName
```

- `-o custom-columns=...` : n'affiche que le nom du Pod, son adresse et le nœud qui l'exécute.

```console
POD                    IP            NODE
web-65fdcb68bd-x5xcr   10.244.2.30   kubebank-worker
POD                    IP            NODE
web-65fdcb68bd-gdfk9   10.244.2.31   kubebank-worker
```

Dans ce relevé, le scheduler a placé les deux Pods sur le même nœud. Chez toi ils peuvent
tomber sur deux nœuds différents : le namespace n'entre pas dans son choix, il ne les
rapproche pas et ne les sépare pas.

Prédis maintenant qui répond à chacune de ces deux requêtes, lancées depuis le Pod de
l'équipe A. Le chemin `/hostname` renvoie le nom du Pod qui a servi la requête.

```bash
kubectl -n demo-arch-equipe-a exec deploy/web -- curl -s http://web/hostname
kubectl -n demo-arch-equipe-a exec deploy/web -- curl -s http://web.demo-arch-equipe-b/hostname
```

- `exec deploy/web --` : exécute la commande qui suit dans un Pod du Deployment `web`.
- `-s` : `curl` n'affiche pas sa barre de progression.

```console
web-65fdcb68bd-x5xcr
web-65fdcb68bd-gdfk9
```

Si une commande répond `command terminated with exit code 7`, `curl` n'a pas pu se
connecter : juste après le rollout, le serveur du Pod ou les règles du Service ne sont
pas toujours prêts. Relance-la quelques secondes plus tard.

Le nom court `web` mène au Pod de l'équipe A. Le nom suffixé du namespace mène au Pod de
l'équipe B : rien n'a arrêté la requête. Compare avec ce que l'API autorise. Donne au
compte de service de l'équipe A le droit de lister les Pods de son namespace, puis demande
à l'API ce qu'il peut faire dans chacun des deux. Prédis les deux réponses de
`kubectl auth can-i`, qui demande à l'API si une action serait autorisée.

```bash
kubectl -n demo-arch-equipe-a create role lecteur --verb=list --resource=pods
kubectl -n demo-arch-equipe-a create rolebinding lecteur --role=lecteur \
  --serviceaccount=demo-arch-equipe-a:default
kubectl auth can-i list pods -n demo-arch-equipe-a --as=system:serviceaccount:demo-arch-equipe-a:default
kubectl auth can-i list pods -n demo-arch-equipe-b --as=system:serviceaccount:demo-arch-equipe-a:default
```

- `--verb=list` et `--resource=pods` : le Role autorise l'action `list` sur les Pods.
- `--role=lecteur` : le RoleBinding attribue ce Role.
- `--serviceaccount=demo-arch-equipe-a:default` : le bénéficiaire, le compte de service
  `default` du namespace de l'équipe A.
- `--as=...` : pose la question au nom de ce compte de service plutôt qu'au tien.

```console
role.rbac.authorization.k8s.io/lecteur created
rolebinding.rbac.authorization.k8s.io/lecteur created
yes
no
```

L'API refuse à l'équipe A de lister les Pods de l'équipe B, alors que le réseau l'a laissée
leur parler. Regarde enfin les types d'objets qui échappent à tout namespace. La commande
en liste 38 sur le laboratoire neuf, dont `nodes` du groupe `metrics.k8s.io` ajouté par
metrics-server, et sept lignes sont gardées ici. Supprime ensuite les deux
namespaces, ce qui supprime tout leur contenu.

```bash
kubectl api-resources --namespaced=false
```

- `--namespaced=false` : ne liste que les types d'objets de portée cluster.

```console
NAME                                SHORTNAMES   APIVERSION                        NAMESPACED   KIND
namespaces                          ns           v1                                false        Namespace
nodes                               no           v1                                false        Node
persistentvolumes                   pv           v1                                false        PersistentVolume
customresourcedefinitions           crd,crds     apiextensions.k8s.io/v1           false        CustomResourceDefinition
clusterroles                                     rbac.authorization.k8s.io/v1      false        ClusterRole
priorityclasses                     pc           scheduling.k8s.io/v1              false        PriorityClass
storageclasses                      sc           storage.k8s.io/v1                 false        StorageClass
```

```bash
kubectl delete namespace demo-arch-equipe-a demo-arch-equipe-b
```

## Idée reçue

« Un namespace Kubernetes isole les Pods comme un namespace Linux isole des processus. »
Les deux portent le même nom et n'ont rien de commun. Les namespaces Linux sont un
mécanisme du noyau, et chaque Pod reçoit les siens, quel que soit son namespace
Kubernetes. Le namespace Kubernetes est un champ, `metadata.namespace`, que l'API server
utilise pour ranger les objets et évaluer les droits. Il n'existe pas pour le noyau du
nœud.

## Relances probables

- **Quels namespaces existent dans un cluster neuf ?** Quatre : `default`, `kube-system`
  pour les objets du système, `kube-public`, lisible par tous, et `kube-node-lease`, qui
  porte les objets Lease par lesquels chaque kubelet signale que son nœud est vivant. La
  documentation conseille de ne pas utiliser `default` en production. Sur le laboratoire
  tu en vois un cinquième, `local-path-storage`, ajouté par kind pour son stockage local.
- **Comment empêcher l'équipe A de joindre l'équipe B ?** Par une NetworkPolicy qui refuse
  tout trafic entrant par défaut dans le namespace, puis par des règles qui rouvrent ce
  qui est nécessaire. Il faut que le plugin réseau du cluster applique les NetworkPolicies.
  L'effet de la première politique posée est montré dans [[net-networkpolicy-defaut]].
- **Que se passe-t-il quand on supprime un namespace ?** Tout ce qu'il contient est
  supprimé. L'opération est asynchrone : le namespace reste à l'état `Terminating` tant
  que ses objets ne sont pas tous partis.
- **Peut-on imbriquer des namespaces ?** Non. Les namespaces ne s'imbriquent pas, et un
  objet n'appartient qu'à un seul. Pour distinguer des variantes dans un namespace, on
  utilise des labels : voir [[arch-labels-annotations]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/ — Namespaces : la portée des noms, les quatre namespaces initiaux, la forme du nom DNS d'un Service et la section « Not all objects are in a namespace ».
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#namespaces — Multi-tenancy, section « Namespaces » : les deux dimensions de l'isolation par namespace, les noms et la portée des politiques, et le fait qu'elle exige d'autres ressources pour isoler réellement.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#network-isolation — Multi-tenancy, section « Network isolation » : par défaut, tous les Pods d'un cluster peuvent communiquer entre eux.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#sandboxing-containers — Multi-tenancy, section « Sandboxing containers » : les conteneurs sont des processus sur un noyau partagé, d'où les bacs à sable (machine virtuelle ou noyau en espace utilisateur) ; la section suivante, « Node Isolation », traite des nœuds dédiés.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#role-and-clusterrole — Using RBAC Authorization, section « Role and ClusterRole » : un Role donne des droits dans un namespace précis, un ClusterRole n'a pas de namespace.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/ — Resource Quotas : un ResourceQuota limite la consommation agrégée par namespace.
- #link https://kubernetes.io/docs/tasks/administer-cluster/namespaces/#deleting-a-namespace — Share a Cluster with Namespaces, section « Deleting a namespace » : la suppression emporte tout le contenu et passe par l'état `Terminating`.
- #link https://kubernetes.io/docs/concepts/workloads/pods/ — Pods : le contexte partagé d'un Pod est un ensemble de namespaces Linux et de cgroups.
