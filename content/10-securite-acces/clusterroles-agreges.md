---
id: acc-clusterroles-agreges
titre: "D'où viennent les rôles view, edit et admin, et qu'est-ce qu'un ClusterRole agrégé ?"
niveau: 3
tags: [rbac, clusterrole, agregation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les rôles fournis d'origine, pour ne pas les réécrire, et
que tu sais comment un opérateur ajoute ses propres ressources à `view` ou `edit` sans les
modifier. Il inquiète le candidat qui édite `view` à la main, ou qui croit que `edit` est
un rôle inoffensif.

## Réponse en 30 secondes

L'API server crée au démarrage une série de ClusterRoles par défaut. Quatre sont destinés
aux humains : `cluster-admin`, qui autorise tout, puis `admin`, `edit` et `view`, prévus
pour être liés dans un namespace par un RoleBinding. Ces trois derniers sont des
ClusterRoles agrégés. Un rôle agrégé n'a pas de règles à lui : il porte un sélecteur de
labels, et un contrôleur recopie dans son champ `rules` les règles de tous les
ClusterRoles qui portent le label attendu. Pour qu'une ressource personnalisée soit
visible avec `view`, il suffit donc de créer un petit ClusterRole étiqueté
`rbac.authorization.k8s.io/aggregate-to-view: "true"`. Il ne faut jamais écrire dans les
règles d'un rôle agrégé : le contrôleur les écrase.

## Comprendre

Dans le laboratoire, un utilisateur qui n'a que le rôle `view` dans un namespace peut
lister `pods.metrics.k8s.io`, les mesures de consommation que sert metrics-server. Ce
groupe d'API n'existait pas quand Kubernetes a défini `view`. Personne n'a modifié `view` :
l'installation de metrics-server a créé un ClusterRole de trois lignes,
`system:aggregated-metrics-reader`, étiqueté pour être agrégé, et ses règles sont
apparues dans `view`.

```diagram
type: blocks
caption: Les règles remontent par les labels. view est lui-même étiqueté pour edit, et edit pour admin, donc chaque rôle contient le précédent.
nodes:
  - {id: base, label: "system:aggregate-to-view", sub: "règles d'origine", at: [1, 1]}
  - {id: metrics, label: "aggregated-metrics-reader", sub: "ajouté par metrics-server", at: [1, 2], style: ext}
  - {id: view, label: view, sub: "aucune règle propre", at: [2, 1], style: accent}
  - {id: edit, label: edit, sub: "plus l'écriture", at: [3, 1]}
  - {id: admin, label: admin, sub: "plus les rôles", at: [4, 1]}
edges:
  - base -> view: label
  - metrics -> view: label
  - view -> edit: label
  - edit -> admin: label
```

Un ClusterRole agrégé se reconnaît à son champ `aggregationRule`, qui contient un ou
plusieurs sélecteurs de labels. Un contrôleur du control plane surveille les ClusterRoles.
Dès que l'un d'eux correspond au sélecteur, il réunit ses règles avec celles des autres
dans le champ `rules` du rôle agrégé. Si le ClusterRole source est modifié ou supprimé,
le rôle agrégé suit. Les liaisons existantes n'ont pas à changer : elles citent toujours
`view`, dont le contenu évolue.

Ce mécanisme répond à un problème d'extension. Chaque opérateur installe ses propres
types de ressources par des CRD (CustomResourceDefinition, la déclaration d'un nouveau
type). Sans agrégation, il faudrait soit modifier `view`, `edit` et `admin` à chaque
installation, soit distribuer un rôle de plus à chaque équipe. Avec l'agrégation,
l'opérateur livre ses petits ClusterRoles étiquetés, et les rôles standards couvrent ses
ressources dès l'installation.

Les rôles par défaut se rangent en quatre familles. Les rôles de découverte, comme
`system:discovery`, laissent toute identité authentifiée lire la liste des API. Les rôles
destinés aux humains sont les quatre déjà cités. Les rôles des composants portent le
préfixe `system:`, par exemple `system:kube-scheduler`. Ceux des contrôleurs s'appellent
`system:controller:` suivi du nom du contrôleur. Tous portent le label
`kubernetes.io/bootstrapping=rbac-defaults`. À chaque démarrage, l'API server leur rend
les permissions et les sujets qui manqueraient, ce qui répare une modification
accidentelle et met les rôles à jour lors d'une montée de version.

Il faut connaître la frontière exacte entre les trois rôles de namespace. `view` lit
presque tout, sauf les Secrets, les rôles et les liaisons. La documentation en donne la
raison : lire un Secret peut donner un jeton de ServiceAccount, donc une élévation de
privilèges. `edit` ajoute l'écriture, y compris sur les Secrets et les Pods, mais ne voit
pas les rôles. Il permet donc de lancer un Pod sous n'importe quel ServiceAccount du
namespace et d'en obtenir les droits. `admin` ajoute la gestion des Roles et RoleBindings
du namespace, sans écriture sur le namespace lui-même ni sur ses quotas.

## Vérifie-le toi-même

Lis la règle d'agrégation de `view`, puis la liste des ClusterRoles qu'elle sélectionne.
Prédis combien tu en trouveras sur un cluster où metrics-server est installé.

```bash
kubectl get clusterrole view -o jsonpath='{.aggregationRule}{"\n"}'
kubectl get clusterroles -l rbac.authorization.k8s.io/aggregate-to-view=true
```

- `-o jsonpath='{.aggregationRule}{"\n"}'` : n'affiche que la règle d'agrégation, suivie
  d'un retour à la ligne.
- `-l` : ne garde que les objets qui portent ce label.

```console
{"clusterRoleSelectors":[{"matchLabels":{"rbac.authorization.k8s.io/aggregate-to-view":"true"}}]}
NAME                               CREATED AT
system:aggregate-to-view           2026-11-28T00:06:42Z
system:aggregated-metrics-reader   2026-11-28T00:07:02Z
```

Le premier date de la création du cluster, le second, vingt secondes plus tard, de
l'installation de metrics-server par `lab/up.sh`. Chaque extension qui
livre ses propres ClusterRoles étiquetés ajoute une ligne à cette liste : après
l'installation d'Argo Rollouts, le même cluster affichait aussi
`argo-rollouts-aggregate-to-view`. Regarde maintenant ce qui alimente `edit`.

```bash
kubectl get clusterroles -l rbac.authorization.k8s.io/aggregate-to-edit=true
```

```console
NAME                               CREATED AT
system:aggregate-to-edit           2026-11-28T00:06:42Z
system:aggregated-metrics-reader   2026-11-28T00:07:02Z
view                               2026-11-28T00:06:42Z
```

`view` figure dans la liste : il porte lui-même le label d'agrégation vers `edit`. Crée
maintenant ton propre rôle agrégé, sans règle, et lis son champ `rules`.

```bash
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: acc-supervision
aggregationRule:
  clusterRoleSelectors:
    - matchLabels:
        acc.kubebank.example/aggregate-to-supervision: "true"
EOF
kubectl get clusterrole acc-supervision -o jsonpath='{.rules}{"\n"}'
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
clusterrole.rbac.authorization.k8s.io/acc-supervision created
null
```

Ajoute un premier ClusterRole étiqueté, puis relis le rôle agrégé.

```bash
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: acc-supervision-pods
  labels:
    acc.kubebank.example/aggregate-to-supervision: "true"
rules:
  - apiGroups: [""]
    resources: ["pods", "pods/log"]
    verbs: ["get", "list", "watch"]
EOF
kubectl get clusterrole acc-supervision -o jsonpath='{.rules}{"\n"}'
```

```console
clusterrole.rbac.authorization.k8s.io/acc-supervision-pods created
[{"apiGroups":[""],"resources":["pods","pods/log"],"verbs":["get","list","watch"]}]
```

Les règles sont apparues sans que tu touches à `acc-supervision`. Ajoute un second
morceau en posant le label après coup.

```bash
kubectl create clusterrole acc-supervision-events --verb=get,list,watch --resource=events
kubectl label clusterrole acc-supervision-events acc.kubebank.example/aggregate-to-supervision=true
kubectl get clusterrole acc-supervision -o jsonpath='{.rules}{"\n"}'
```

- `--verb` : les verbes autorisés par le rôle.
- `--resource` : la ressource sur laquelle ils portent.

```console
clusterrole.rbac.authorization.k8s.io/acc-supervision-events created
clusterrole.rbac.authorization.k8s.io/acc-supervision-events labeled
[{"apiGroups":[""],"resources":["events"],"verbs":["get","list","watch"]},{"apiGroups":[""],"resources":["pods","pods/log"],"verbs":["get","list","watch"]}]
```

Tente maintenant d'écrire une règle directement dans le rôle agrégé, la lecture des
Secrets. Prédis ce qu'il en restera deux secondes plus tard.

```bash
kubectl patch clusterrole acc-supervision --type=merge -p '{"rules":[{"apiGroups":[""],"resources":["secrets"],"verbs":["get"]}]}'
sleep 2
kubectl get clusterrole acc-supervision -o jsonpath='{.rules}{"\n"}'
```

- `--type=merge` : le correctif est un fragment JSON fusionné dans l'objet.
- `-p` : le correctif lui-même.

```console
clusterrole.rbac.authorization.k8s.io/acc-supervision patched
[{"apiGroups":[""],"resources":["events"],"verbs":["get","list","watch"]},{"apiGroups":[""],"resources":["pods","pods/log"],"verbs":["get","list","watch"]}]
```

Le correctif a été accepté, puis écrasé : la règle sur les Secrets a disparu. Supprime
un des morceaux et constate que le rôle agrégé le perd.

```bash
kubectl delete clusterrole acc-supervision-events
sleep 1
kubectl get clusterrole acc-supervision -o jsonpath='{.rules}{"\n"}'
```

```console
clusterrole.rbac.authorization.k8s.io "acc-supervision-events" deleted
[{"apiGroups":[""],"resources":["pods","pods/log"],"verbs":["get","list","watch"]}]
```

Vérifie enfin l'effet de l'agrégation sur `view` : un utilisateur qui n'a que ce rôle
voit-il les mesures de metrics-server, et voit-il les Secrets ?

```bash
kubectl create namespace demo-acc-agg
kubectl -n demo-acc-agg create rolebinding acc-dev-view --clusterrole=view --user=acc-dev
kubectl -n demo-acc-agg auth can-i list pods.metrics.k8s.io --as=acc-dev
kubectl -n demo-acc-agg auth can-i list secrets --as=acc-dev
```

- `-n demo-acc-agg` : le namespace de la liaison et des questions posées.
- `--clusterrole=view` : le rôle accordé ; `--user` : l'utilisateur qui le reçoit.
- `--as=acc-dev` : pose la question au nom de cet utilisateur.

```console
namespace/demo-acc-agg created
rolebinding.rbac.authorization.k8s.io/acc-dev-view created
yes
no
```

Supprime ce que tu as créé.

```bash
kubectl delete namespace demo-acc-agg
kubectl delete clusterrole acc-supervision acc-supervision-pods
```

```console
namespace "demo-acc-agg" deleted
clusterrole.rbac.authorization.k8s.io "acc-supervision" deleted
clusterrole.rbac.authorization.k8s.io "acc-supervision-pods" deleted
```

## Idée reçue

« Le rôle `edit` est sans danger, il ne touche pas à RBAC. » Il ne voit pas les rôles,
mais il lit les Secrets et crée des Pods sous n'importe quel ServiceAccount du namespace.
La documentation le dit en toutes lettres : il permet d'obtenir le niveau d'accès de
n'importe quel ServiceAccount du namespace. Dans un namespace où tourne un opérateur lié
à un rôle large, donner `edit` revient à donner ce rôle large.

## Relances probables

- **Comment rendre une CRD visible avec `view` ?** En livrant avec elle un ClusterRole
  étiqueté `rbac.authorization.k8s.io/aggregate-to-view: "true"`, qui autorise `get`,
  `list` et `watch` sur la ressource. Un second, étiqueté pour `edit` et `admin`,
  autorise l'écriture.
- **Que se passe-t-il si quelqu'un abîme un rôle `system:` ?** Au prochain démarrage de
  l'API server, les permissions manquantes sont rétablies par la réconciliation
  automatique. L'annotation `rbac.authorization.kubernetes.io/autoupdate: "false"` la
  désactive pour un objet, au risque d'un cluster qui ne fonctionne plus.
- **Pourquoi mon outil GitOps se bat-il avec un rôle agrégé ?** Parce que son manifeste
  déclare le champ `rules`. L'outil réécrit ce champ à chaque synchronisation, et le
  contrôleur d'agrégation le remplace aussitôt, comme le correctif ci-dessus : l'objet ne
  correspond jamais au manifeste. Il faut retirer `rules` du manifeste.
- **`admin` crée des RoleBindings : peut-il s'accorder plus de droits qu'il n'en a ?**
  Non. L'API l'empêche d'accorder un rôle qui contient plus que ses propres droits, ce que
  montre
  [[acc-escalade-rbac]].

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#aggregated-clusterroles — Using RBAC Authorization, section « Aggregated ClusterRoles » : le champ `aggregationRule`, le contrôleur qui remplit `rules` et écrase toute valeur écrite à la main, et l'exemple d'extension pour une CRD.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#default-roles-and-role-bindings — Using RBAC Authorization, section « Default roles and role bindings » : les rôles créés par l'API server, le préfixe `system:` et le label `kubernetes.io/bootstrapping=rbac-defaults`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#auto-reconciliation — Using RBAC Authorization, section « Auto-reconciliation » : la remise en état des rôles par défaut à chaque démarrage, et l'annotation qui la désactive.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#user-facing-roles — Using RBAC Authorization, section « User-facing roles » : ce que `cluster-admin`, `admin`, `edit` et `view` autorisent, l'exclusion des Secrets de `view`, et l'escalade que permet `edit`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#discovery-roles — Using RBAC Authorization, section « API discovery roles » : les rôles `system:basic-user`, `system:discovery` et `system:public-info-viewer`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#controller-roles — Using RBAC Authorization, section « Roles for built-in controllers » : les rôles préfixés `system:controller:`, un par contrôleur.
