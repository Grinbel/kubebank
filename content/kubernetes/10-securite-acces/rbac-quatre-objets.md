---
id: acc-rbac-objets
titre: "Quelle est la différence entre Role, ClusterRole, RoleBinding et ClusterRoleBinding ?"
niveau: 2
tags: [rbac, role, rolebinding]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares la liste de permissions de son attribution, et que tu sais
que c'est la liaison, pas le rôle, qui fixe l'étendue d'un droit. La réponse qui
l'inquiète est « un ClusterRole donne des droits sur tout le cluster ».

## Réponse en 30 secondes

RBAC repose sur deux sortes d'objets. Un rôle est une liste de permissions : des verbes
sur des ressources. Un Role vit dans un namespace, un ClusterRole n'appartient à aucun
namespace et peut aussi décrire des ressources de portée cluster, comme les nœuds. Une
liaison attribue un rôle à des sujets, qui sont des utilisateurs, des groupes ou des
ServiceAccounts. C'est elle qui décide où le droit s'applique : un RoleBinding l'accorde
dans son seul namespace, même s'il cite un ClusterRole, et un ClusterRoleBinding l'accorde
dans tout le cluster. Les permissions s'additionnent et il n'existe aucune règle
d'interdiction. Le cas le plus courant est donc un ClusterRole écrit une fois et lié
namespace par namespace avec des RoleBindings.

## Comprendre

Dans le laboratoire, un seul ClusterRole, `acc-lecture`, autorise `get`, `list` et `watch`
sur les Pods et sur les nœuds. Il est attribué à deux utilisateurs de deux façons. Pour
`acc-bob`, par un RoleBinding placé dans le namespace `demo-acc-rbac`. Pour `acc-carol`,
par un ClusterRoleBinding. Le même rôle donne alors deux résultats : `acc-bob` lit les Pods
de `demo-acc-rbac` et rien d'autre, `acc-carol` lit les Pods de tous les namespaces et les
nœuds.

```diagram
type: blocks
caption: Le même ClusterRole, lié de deux façons. La liaison fixe l'étendue du droit, le rôle n'en fixe que le contenu.
nodes:
  - {id: bob, label: acc-bob, sub: "utilisateur", at: [1, 1], style: ext}
  - {id: carol, label: acc-carol, sub: "utilisatrice", at: [1, 2], style: ext}
  - {id: rb, label: RoleBinding, sub: "namespace demo-acc-rbac", at: [2, 1], style: accent}
  - {id: crb, label: ClusterRoleBinding, sub: "tout le cluster", at: [2, 2]}
  - {id: cr, label: ClusterRole acc-lecture, sub: "get, list, watch : pods, nodes", at: [3, 1], w: 2}
edges:
  - bob -> rb: sujet
  - carol -> crb: sujet
  - rb -> cr: roleRef
  - crb -> cr: roleRef
```

Un rôle ne contient que des règles. Chaque règle nomme des groupes d'API, des ressources
et des verbes, et le groupe vide `""` désigne le groupe de base, celui des Pods, des
Services et des Secrets. Un rôle ne nomme personne. Les règles s'additionnent toujours :
RBAC (Role-Based Access Control, le contrôle d'accès par rôles) ne connaît aucune règle
« deny », donc on ne retire jamais un droit par une règle, on évite de l'accorder.

Une liaison comporte deux parties. La liste `subjects` dit à qui, et un sujet est de type
`User`, `Group` ou `ServiceAccount`. Le champ `roleRef` dit quel rôle. Aucun contrôle ne
vérifie que l'utilisateur existe, puisque Kubernetes ne tient pas de registre des
utilisateurs : le nom doit seulement être celui que l'authentification produira.

L'étendue se lit sur le type de la liaison. Un RoleBinding ne donne de droits que dans le
namespace où il est rangé. Quand il cite un ClusterRole, il n'en retient que ce qui a un
sens dans ce namespace : pour `acc-bob`, les Pods de `demo-acc-rbac`. La règle sur les
nœuds reste sans effet, parce qu'un nœud n'appartient à aucun namespace. Un
ClusterRoleBinding applique le rôle partout, ressources de portée cluster comprises.

| Rôle | Liaison | Ce que le sujet obtient |
|---|---|---|
| Role | RoleBinding | les règles, dans le namespace commun aux deux objets |
| ClusterRole | RoleBinding | les règles, limitées au namespace du RoleBinding |
| ClusterRole | ClusterRoleBinding | les règles dans tous les namespaces, et les ressources de portée cluster |

La deuxième ligne est celle qui sert le plus. Tu écris une fois un ClusterRole « lecteur »
ou « développeur », puis chaque équipe reçoit un RoleBinding dans son namespace. Kubernetes
fournit d'ailleurs des ClusterRoles prévus pour cet usage : `view`, `edit` et `admin`.

Dernière propriété : le `roleRef` d'une liaison ne se modifie pas. Pour changer le rôle
accordé, il faut supprimer la liaison et la recréer. La documentation en donne la raison :
on peut ainsi confier à quelqu'un la gestion de la liste des sujets d'une liaison sans lui
donner le moyen d'y substituer un rôle plus puissant.

## Vérifie-le toi-même

Crée deux namespaces, puis le ClusterRole qui autorise la lecture des Pods et des nœuds.

```bash
kubectl create namespace demo-acc-rbac
kubectl create namespace demo-acc-rbac2
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: acc-lecture
rules:
  - apiGroups: [""]
    resources: ["pods", "nodes"]
    verbs: ["get", "list", "watch"]
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
namespace/demo-acc-rbac created
namespace/demo-acc-rbac2 created
clusterrole.rbac.authorization.k8s.io/acc-lecture created
```

Lie ce ClusterRole à l'utilisateur `acc-bob` par un RoleBinding rangé dans `demo-acc-rbac`.

```bash
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: acc-bob-lecture
  namespace: demo-acc-rbac
subjects:
  - kind: User
    name: acc-bob
    apiGroup: rbac.authorization.k8s.io
roleRef:
  kind: ClusterRole
  name: acc-lecture
  apiGroup: rbac.authorization.k8s.io
EOF
```

```console
rolebinding.rbac.authorization.k8s.io/acc-bob-lecture created
```

L'utilisateur `acc-bob` n'existe nulle part, et la liaison est acceptée. Prédis maintenant
les trois réponses : les Pods du namespace de la liaison, ceux d'un autre namespace, puis
les nœuds, que le rôle autorise pourtant.

```bash
kubectl auth can-i list pods -n demo-acc-rbac --as=acc-bob
kubectl auth can-i list pods -n demo-acc-rbac2 --as=acc-bob
kubectl auth can-i list nodes --as=acc-bob
```

- `auth can-i` : demande à l'API server si une action serait autorisée, sans l'exécuter.
- `-n` : le namespace dans lequel la question est posée.
- `--as=acc-bob` : pose la question au nom de cet utilisateur, ce que l'administrateur a le
  droit de faire.

```console
yes
no
Warning: resource 'nodes' is not namespace scoped

no
```

Le RoleBinding a limité le ClusterRole à son namespace, et la règle sur les nœuds n'a
aucun effet. Lie le même rôle à `acc-carol` par un ClusterRoleBinding et repose les
questions.

```bash
kubectl create clusterrolebinding acc-carol-lecture --clusterrole=acc-lecture --user=acc-carol
kubectl auth can-i list pods -n demo-acc-rbac2 --as=acc-carol
kubectl auth can-i list nodes --as=acc-carol
kubectl auth can-i delete pods -n demo-acc-rbac --as=acc-carol
```

- `--clusterrole` : le ClusterRole que la liaison accorde.
- `--user` : l'utilisateur qui le reçoit.

```console
clusterrolebinding.rbac.authorization.k8s.io/acc-carol-lecture created
yes
Warning: resource 'nodes' is not namespace scoped

yes
no
```

Même rôle, étendue différente. La dernière réponse rappelle que rien n'est permis sans
règle : `delete` ne figure pas dans le rôle. Essaie enfin de remplacer le rôle d'une
liaison existante par `cluster-admin`.

```bash
kubectl -n demo-acc-rbac patch rolebinding acc-bob-lecture --type=merge -p '{"roleRef":{"kind":"ClusterRole","name":"cluster-admin","apiGroup":"rbac.authorization.k8s.io"}}'
```

- `--type=merge` : le correctif est un fragment JSON fusionné dans l'objet.
- `-p` : le correctif lui-même.

```console
The RoleBinding "acc-bob-lecture" is invalid: roleRef: Invalid value: {"APIGroup":"rbac.authorization.k8s.io","Kind":"ClusterRole","Name":"cluster-admin"}: field is immutable
```

Supprime ce que tu as créé. Les objets de portée cluster ne disparaissent pas avec les
namespaces, il faut les supprimer par leur nom.

```bash
kubectl delete namespace demo-acc-rbac demo-acc-rbac2
kubectl delete clusterrolebinding acc-carol-lecture
kubectl delete clusterrole acc-lecture
```

```console
namespace "demo-acc-rbac" deleted
namespace "demo-acc-rbac2" deleted
clusterrolebinding.rbac.authorization.k8s.io "acc-carol-lecture" deleted
clusterrole.rbac.authorization.k8s.io "acc-lecture" deleted
```

## Idée reçue

« Un ClusterRole donne des droits sur tout le cluster. » Un ClusterRole ne donne rien à
personne : c'est une liste de règles sans bénéficiaire. Lié par un RoleBinding, il ne vaut
que dans un namespace, comme `acc-bob` vient de le montrer. Le mot « Cluster » décrit
l'endroit où l'objet est rangé, hors de tout namespace, pas l'étendue du droit accordé.

## Relances probables

- **Comment interdire une action à quelqu'un qui a un rôle large ?** RBAC ne le permet pas,
  puisqu'il n'a pas de règle de refus. Il faut un rôle plus étroit, ou une règle
  d'admission qui examine la requête, comme l'explique [[acc-authn-authz-admission]] ;
  [[ext-admission-policy]] montre une telle règle écrite sans webhook.
- **Comment vérifier ce qu'un utilisateur peut faire ?** Avec `kubectl auth can-i` et
  l'option `--as`, détaillés dans [[acc-can-i-forbidden]].
- **Peut-on limiter un rôle à un objet précis ?** Oui, avec le champ `resourceNames` d'une
  règle. Il ne s'applique ni à `create` sur une ressource de premier niveau ni à
  `deletecollection`, parce que le nom n'est pas connu au moment de l'autorisation.
- **D'où viennent `view`, `edit` et `admin` ?** Ce sont des ClusterRoles créés par l'API
  server au démarrage, construits par agrégation, ce que décrit
  [[acc-clusterroles-agreges]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#role-and-clusterrole — Using RBAC Authorization, section « Role and ClusterRole » : les permissions sont purement additives, un Role est attaché à un namespace, et les trois usages d'un ClusterRole.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#rolebinding-and-clusterrolebinding — Using RBAC Authorization, section « RoleBinding and ClusterRoleBinding » : un RoleBinding peut citer un ClusterRole et le limite à son namespace.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#clusterrolebinding-example — Using RBAC Authorization, section « ClusterRoleBinding example » : le `roleRef` est immuable, avec les deux raisons de cette restriction.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-resources — Using RBAC Authorization, section « Referring to resources » : les sous-ressources, `resourceNames` et ses limites sur `create` et `deletecollection`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-subjects — Using RBAC Authorization, section « Referring to subjects » : les trois types de sujets, et les noms d'utilisateurs traités comme de simples chaînes.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#user-facing-roles — Using RBAC Authorization, section « User-facing roles » : les ClusterRoles `view`, `edit` et `admin`, prévus pour être liés dans un namespace par un RoleBinding.
