---
id: acc-escalade-rbac
titre: "Quelles permissions RBAC permettent de s'en donner d'autres, et comment l'API s'y oppose-t-elle ?"
niveau: 3
tags: [rbac, escalade, securite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire un rôle comme un attaquant : certaines permissions
d'apparence modeste valent `cluster-admin`. Il attend aussi que tu connaisses la
protection intégrée à l'API RBAC, et les deux verbes qui la lèvent. La réponse qui
l'inquiète ne surveille que les rôles qui contiennent une étoile.

## Réponse en 30 secondes

L'API RBAC interdit de créer ou de modifier un rôle qui contient des permissions que tu
n'as pas toi-même, et de créer une liaison vers un rôle plus large que tes propres droits.
Pouvoir écrire des Roles et des RoleBindings ne suffit donc pas à s'élever. Deux verbes
lèvent cette protection : `escalate` sur les rôles permet d'y écrire n'importe quelle
règle, et `bind` permet de lier un rôle qu'on ne détient pas. S'y ajoutent des
permissions qui contournent RBAC : `impersonate`, la lecture des Secrets, la création de
Pods, qui donne accès à tous les ServiceAccounts et Secrets du namespace, la création de
jetons par `serviceaccounts/token`, l'approbation de demandes de certificats, et
`nodes/proxy`, qui ouvre l'API du kubelet.

## Comprendre

Dans le laboratoire, l'utilisatrice `acc-mallory` gère RBAC (Role-Based Access Control, le
contrôle d'accès par rôles) dans son namespace : elle peut créer et modifier des Roles et
des RoleBindings, et lire les Pods. Elle tente de créer un Role qui lit les Secrets. L'API
refuse avec un message précis : `attempting to grant RBAC permissions not currently held`,
suivi de la règle qui lui manque. Elle tente ensuite de se lier à `cluster-admin` par un
RoleBinding, et reçoit le même refus. Créer un Role qui lit les Pods, en revanche,
fonctionne : elle détient déjà ce droit.

```diagram
type: sequence
caption: Deux contrôles se suivent. Le premier demande si mallory peut écrire un Role, le second si elle détient ce que le Role contient.
actors: [mallory, kube-apiserver]
steps:
  - mallory -> kube-apiserver: POST Role qui lit les Secrets
  - kube-apiserver -> kube-apiserver: autorisation, create roles, accordé
  - kube-apiserver => kube-apiserver: détient-elle get secrets, ou escalate ?
  - kube-apiserver --> mallory: 403 not currently held
```

La règle est simple à énoncer. Tu ne peux écrire dans un rôle que des permissions que tu
possèdes déjà, à la même étendue. Tu ne peux lier un rôle à quelqu'un que si tu possèdes
tout ce que ce rôle contient. Ce contrôle est fait par l'API RBAC elle-même, à l'étape 3,
en plus de l'autorisation ordinaire. Il empêche qu'un délégué, à qui l'on confie la
gestion des droits d'un namespace, distribue davantage que ce qu'il a reçu.

Deux verbes spéciaux désactivent ce contrôle. Le verbe `escalate`, sur `roles` ou
`clusterroles`, autorise à écrire n'importe quelle règle. Son détenteur n'a même pas
besoin de créer une liaison : il modifie le rôle qui lui est déjà lié, et ses droits
changent sur-le-champ. Le verbe `bind` autorise à lier un rôle sans en détenir le
contenu. Il se limite avec `resourceNames`, ce qui permet à un chef d'équipe d'attribuer
`view` et `edit` sans pouvoir attribuer `admin`. Les deux se cherchent dans les rôles des
opérateurs et des outils de déploiement, qui les reçoivent souvent par commodité.

Le contrôle d'escalade ne protège que les objets RBAC. D'autres permissions donnent des
droits supplémentaires sans jamais toucher à un rôle :

| Permission | Ce qu'elle donne en réalité |
|---|---|
| `impersonate` sur `users`, `groups` | agir au nom de n'importe qui, y compris un administrateur |
| `get`, `list` ou `watch` sur `secrets` | le contenu des Secrets ; `list` et `watch` le renvoient aussi |
| `create` sur `pods` ou un workload | monter tout Secret du namespace, tourner sous tout ServiceAccount du namespace |
| `create` sur `serviceaccounts/token` | un jeton pour tout ServiceAccount visé |
| `create` sur les demandes de certificat et `update` sur `certificatesigningrequests/approval` | un certificat client au nom de son choix |
| `get` sur `nodes/proxy` | l'API du kubelet : exécuter des commandes dans les Pods du nœud |
| écriture sur les configurations de webhooks | lire, et pour un webhook de mutation modifier, tout objet admis |

La ligne sur les Pods est celle qui surprend. Un Pod peut citer n'importe quel
ServiceAccount de son namespace et monter n'importe lequel de ses Secrets. Celui qui crée
des Pods dans un namespace y obtient donc les droits du ServiceAccount le plus puissant.
La documentation en tire la conclusion : la frontière de confiance est le namespace, et
les cloisons à l'intérieur d'un namespace sont faibles. Un opérateur doté de droits
étendus ne se déploie pas dans le namespace d'une équipe applicative.

## Vérifie-le toi-même

Crée le namespace, puis le rôle de gestion de RBAC et sa liaison à `acc-mallory`.

```bash
kubectl create namespace demo-acc-esc
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: acc-gestion-rbac
  namespace: demo-acc-esc
rules:
  - apiGroups: ["rbac.authorization.k8s.io"]
    resources: ["roles", "rolebindings"]
    verbs: ["get", "list", "create", "update", "patch"]
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list"]
EOF
kubectl -n demo-acc-esc create rolebinding acc-mallory-gestion --role=acc-gestion-rbac --user=acc-mallory
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-n demo-acc-esc` : le namespace visé.
- `--role` : le rôle que la liaison accorde ; `--user` : l'utilisatrice qui le reçoit.

```console
namespace/demo-acc-esc created
role.rbac.authorization.k8s.io/acc-gestion-rbac created
rolebinding.rbac.authorization.k8s.io/acc-mallory-gestion created
```

Agis maintenant au nom de mallory. Prédis le résultat des trois commandes : un rôle qui
lit les Pods, un rôle qui lit les Secrets, puis une liaison vers `cluster-admin`.

```bash
kubectl -n demo-acc-esc create role acc-lit-pods --verb=get,list --resource=pods --as=acc-mallory
kubectl -n demo-acc-esc create role acc-lit-secrets --verb=get,list --resource=secrets --as=acc-mallory
kubectl -n demo-acc-esc create rolebinding acc-mallory-root --clusterrole=cluster-admin --user=acc-mallory --as=acc-mallory
```

- `--verb` : les verbes que le rôle autorise ; `--resource` : la ressource visée.
- `--clusterrole` : le ClusterRole que la liaison accorde.
- `--as=acc-mallory` : exécute la commande au nom de mallory, par impersonation.

```console
role.rbac.authorization.k8s.io/acc-lit-pods created
Error from server (Forbidden): roles.rbac.authorization.k8s.io "acc-lit-secrets" is forbidden: user "acc-mallory" (groups=["system:authenticated"]) is attempting to grant RBAC permissions not currently held:
{APIGroups:[""], Resources:["secrets"], Verbs:["get" "list"]}
error: failed to create rolebinding: rolebindings.rbac.authorization.k8s.io "acc-mallory-root" is forbidden: user "acc-mallory" (groups=["system:authenticated"]) is attempting to grant RBAC permissions not currently held:
{APIGroups:["*"], Resources:["*"], Verbs:["*"]}
{NonResourceURLs:["*"], Verbs:["*"]}
```

Le premier rôle passe, parce qu'elle détient déjà la lecture des Pods. Les deux autres
sont refusés, et chaque message énumère les permissions qui lui manquent. Donne-lui, en
tant qu'administrateur, le verbe `escalate` sur les Roles du namespace.

```bash
kubectl -n demo-acc-esc create role acc-escalate --verb=escalate --resource=roles
kubectl -n demo-acc-esc create rolebinding acc-mallory-escalate --role=acc-escalate --user=acc-mallory
```

```console
role.rbac.authorization.k8s.io/acc-escalate created
rolebinding.rbac.authorization.k8s.io/acc-mallory-escalate created
```

Mallory ajoute alors la lecture des Secrets au rôle qui lui est déjà lié. Interroge l'API
avant et après.

```bash
kubectl -n demo-acc-esc auth can-i get secrets --as=acc-mallory
kubectl -n demo-acc-esc patch role acc-gestion-rbac --type=json -p '[{"op":"add","path":"/rules/-","value":{"apiGroups":[""],"resources":["secrets"],"verbs":["get","list"]}}]' --as=acc-mallory
kubectl -n demo-acc-esc auth can-i get secrets --as=acc-mallory
```

- `auth can-i` : demande à l'API server si l'action serait autorisée.
- `--type=json` : le correctif est une liste d'opérations JSON Patch.
- `-p` : le correctif, ici l'ajout d'une règle à la fin de la liste `rules`.

```console
no
role.rbac.authorization.k8s.io/acc-gestion-rbac patched
yes
```

Elle n'a créé aucune liaison : modifier son propre rôle a suffi. Le verbe `escalate` ne
lève que le contrôle sur les rôles, donc la liaison vers `cluster-admin` reste refusée.
Donne-lui maintenant le verbe `bind`, limité à ce ClusterRole, et rejoue la liaison.

```bash
kubectl -n demo-acc-esc create role acc-bind --verb=bind --resource=clusterroles --resource-name=cluster-admin
kubectl -n demo-acc-esc create rolebinding acc-mallory-bind --role=acc-bind --user=acc-mallory
kubectl -n demo-acc-esc create rolebinding acc-mallory-root --clusterrole=cluster-admin --user=acc-mallory --as=acc-mallory
kubectl -n demo-acc-esc auth can-i '*' '*' --as=acc-mallory
kubectl auth can-i list nodes --as=acc-mallory
```

- `--resource-name=cluster-admin` : restreint la règle à ce seul ClusterRole.

```console
role.rbac.authorization.k8s.io/acc-bind created
rolebinding.rbac.authorization.k8s.io/acc-mallory-bind created
rolebinding.rbac.authorization.k8s.io/acc-mallory-root created
yes
Warning: resource 'nodes' is not namespace scoped

no
```

Mallory a désormais tous les droits dans son namespace. Elle n'a rien obtenu hors de ce
namespace, parce que le verbe `bind` lui a été donné par un Role et qu'elle ne peut créer
que des RoleBindings. Supprime le namespace.

```bash
kubectl delete namespace demo-acc-esc
```

```console
namespace "demo-acc-esc" deleted
```

## Idée reçue

« Celui qui peut créer des RoleBindings peut se donner `cluster-admin`. » Non, et
l'expérience le montre : l'API refuse toute liaison vers un rôle dont on ne détient pas
le contenu. Le vrai danger est ailleurs. Il est dans les verbes `bind` et `escalate`
accordés sans `resourceNames`, et dans le rôle `admin` lui-même, qui permet à son
détenteur de redistribuer tout ce qu'il possède dans le namespace.

## Relances probables

- **Comment trouver qui détient ces permissions ?** En cherchant dans tous les
  ClusterRoles et Roles les verbes `escalate`, `bind`, `impersonate` et l'étoile, puis en
  remontant aux liaisons. Pour un compte précis, `kubectl auth can-i --list` donne ses
  règles, comme dans [[acc-can-i-forbidden]].
- **Pourquoi `list` sur les Secrets est-il aussi grave que `get` ?** Parce que la réponse
  à une requête `list` contient les objets complets, données comprises. C'est pour cette
  raison que le rôle `view` exclut les Secrets, ce que rappelle [[acc-clusterroles-agreges]].
- **Comment le premier administrateur a-t-il pu créer les premiers rôles ?** Avec une
  identité du groupe `system:masters`, que l'API server autorise à tout faire. Ce groupe
  est décrit dans [[acc-chaine-autorisation]].
- **RBAC suffit-il à empêcher un Pod privilégié ?** Non. Le droit de créer des Pods ne
  dit rien de leur contenu, qui relève de l'admission, par exemple de Pod Security
  Admission, décrite dans [[sec-pod-security-admission]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#privilege-escalation-prevention-and-bootstrapping — Using RBAC Authorization, section « Privilege escalation prevention and bootstrapping » : l'API RBAC empêche l'escalade par modification des rôles et des liaisons, même sans l'autorisateur RBAC.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#restrictions-on-role-creation-or-update — Using RBAC Authorization, section « Restrictions on role creation or update » : il faut détenir les permissions du rôle à la même étendue, ou le verbe `escalate`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#restrictions-on-role-binding-creation-or-update — Using RBAC Authorization, section « Restrictions on role binding creation or update » : il faut détenir le contenu du rôle lié, ou le verbe `bind`, avec l'exemple limité par `resourceNames`.
- #link https://kubernetes.io/docs/concepts/security/rbac-good-practices/#privilege-escalation-risks — Role Based Access Control Good Practices, section « Kubernetes RBAC - privilege escalation risks » : les permissions dangereuses du tableau, de la lecture des Secrets à `nodes/proxy`.
- #link https://kubernetes.io/docs/concepts/security/rbac-good-practices/#workload-creation — Role Based Access Control Good Practices, section « Workload creation » : créer des Pods donne accès aux Secrets et aux ServiceAccounts du namespace, dont les cloisons internes sont faibles.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#escalation-paths — Authorization, section « Escalation paths » : les chemins d'escalade ouverts à qui peut lancer des Pods dans un namespace.
