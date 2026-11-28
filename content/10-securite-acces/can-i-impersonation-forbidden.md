---
id: acc-can-i-forbidden
titre: "Un compte reçoit une erreur Forbidden : comment trouves-tu ce qui lui manque ?"
niveau: 2
tags: [rbac, depannage, impersonation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une méthode, pas un réflexe. Il écoute si tu lis le message d'erreur, si tu
reproduis le refus sans emprunter les identifiants de la victime, et si tu corriges la
règle fautive. La réponse qui l'inquiète est « je lui donne `cluster-admin` pour voir ».

## Réponse en 30 secondes

Je lis d'abord le message, parce qu'il contient tout : l'identité vue par l'API, le verbe,
la ressource, le groupe d'API et le namespace. Je reproduis ensuite le refus depuis mon
poste avec `kubectl auth can-i`, en ajoutant `--as` pour poser la question au nom du
compte, et `--as-group` s'il tient ses droits d'un groupe. La même commande avec `--list`
me donne les règles qui s'appliquent à lui dans le namespace. Je compare alors mot à mot
avec le message. Les causes habituelles sont un groupe d'API faux dans le rôle, une
liaison rangée dans le mauvais namespace, un sujet mal orthographié ou une sous-ressource
oubliée, comme `pods/log`. Je corrige la règle, puis je repose la question.

## Comprendre

Dans le laboratoire, un outil de déploiement tourne sous le ServiceAccount `acc-ci` et
doit lister les Deployments de son namespace. Un rôle lui accorde `get` et `list` sur
`pods` et `deployments`, et pourtant il reçoit cette erreur :

```text
Error from server (Forbidden): deployments.apps is forbidden: User
"system:serviceaccount:demo-acc-debug:acc-ci" cannot list resource "deployments"
in API group "apps" in the namespace "demo-acc-debug"
```

Le message donne les cinq attributs que l'autorisation a examinés. L'identité est
`system:serviceaccount:demo-acc-debug:acc-ci`, le verbe est `list`, la ressource est
`deployments`, le groupe d'API est `apps` et le namespace est `demo-acc-debug`. RBAC
(Role-Based Access Control, le contrôle d'accès par rôles) n'autorise la requête que si
une liaison et la règle du rôle qu'elle accorde correspondent à ces cinq valeurs à la fois. Le rôle fautif citait `deployments` dans
le groupe `""`, le groupe de base, alors que les Deployments appartiennent au groupe
`apps`. La règle existait, mais elle décrivait une ressource qui n'existe pas.

Pour reproduire le refus, tu n'as pas besoin du jeton du compte. L'API server accepte
qu'un utilisateur autorisé agisse au nom d'un autre : c'est l'impersonation. `kubectl`
ajoute à ta requête l'en-tête `Impersonate-User` avec `--as`, et `Impersonate-Group` avec
`--as-group`.

```diagram
type: sequence
caption: L'API server authentifie d'abord l'appelant réel, vérifie qu'il a le droit d'emprunter l'identité, puis juge la requête au nom de l'identité empruntée.
actors: [kubectl, kube-apiserver]
steps:
  - kubectl -> kube-apiserver: requête + Impersonate-User acc-dev
  - note kube-apiserver: authentifie kubernetes-admin
  - kube-apiserver -> kube-apiserver: l'admin a-t-il « impersonate » ?
  - kube-apiserver => kube-apiserver: l'identité devient acc-dev
  - kube-apiserver -> kube-apiserver: acc-dev a-t-il le droit demandé ?
  - kube-apiserver --> kubectl: réponse, ou 403
```

L'étape 2 exige le verbe `impersonate` sur la ressource `users`, `groups` ou
`serviceaccounts`. L'administrateur l'a, un compte ordinaire ne l'a pas. À l'étape 3,
l'identité de la requête est remplacée, et l'autorisation ne voit plus que le nom emprunté.

Ce remplacement a une conséquence qu'il faut connaître. Avec `--as=acc-dev`, l'identité
empruntée ne porte que le nom `acc-dev` et le groupe `system:authenticated`. Les groupes
réels d'une personne viennent de son certificat ou de son fournisseur d'identité, et
l'impersonation ne les devine pas : il faut les ajouter avec `--as-group`. Les comptes de
service font exception : leurs deux groupes sont ajoutés automatiquement, comme le montre
`auth whoami` plus bas. Un `can-i` qui répond `no` pour une personne peut donc être un
faux négatif.

`kubectl auth can-i` ne fait qu'envoyer une question à l'API server, sous la forme d'un
objet SelfSubjectAccessReview. La réponse vient de la chaîne d'autorisation réelle du
cluster, quel que soit le module qui décide. Avec `--list`, il envoie un
SelfSubjectRulesReview et affiche les règles qui valent dans un namespace. C'est dans
cette liste que la faute se voit : la ligne `deployments` aurait dû s'écrire
`deployments.apps`.

Deux pièges tiennent à la syntaxe. Les journaux, `exec` et le redimensionnement sont des
sous-ressources, `pods/log`, `pods/exec` et `deployments/scale`, qu'une règle sur `pods`
n'accorde pas. Et `kubectl auth can-i get pods/log` ne teste pas la sous-ressource : la
forme `TYPE/NOM` désigne le Pod nommé `log`. Il faut écrire `--subresource=log`.

## Vérifie-le toi-même

Crée le namespace, le ServiceAccount, puis le rôle fautif et sa liaison.

```bash
kubectl create namespace demo-acc-debug
kubectl -n demo-acc-debug create serviceaccount acc-ci
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: acc-ci
  namespace: demo-acc-debug
rules:
  - apiGroups: [""]
    resources: ["pods", "deployments"]
    verbs: ["get", "list"]
EOF
kubectl -n demo-acc-debug create rolebinding acc-ci --role=acc-ci --serviceaccount=demo-acc-debug:acc-ci
```

- `-n demo-acc-debug` : le namespace visé.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--role` : le rôle que la liaison accorde.
- `--serviceaccount` : le bénéficiaire, sous la forme `namespace:nom`.

```console
namespace/demo-acc-debug created
serviceaccount/acc-ci created
role.rbac.authorization.k8s.io/acc-ci created
rolebinding.rbac.authorization.k8s.io/acc-ci created
```

Reproduis le refus au nom du compte, puis demande à l'API qui elle voit.

```bash
kubectl -n demo-acc-debug get deployments --as=system:serviceaccount:demo-acc-debug:acc-ci
kubectl auth whoami --as=system:serviceaccount:demo-acc-debug:acc-ci
```

- `--as` : exécute la commande au nom de cette identité, par impersonation.
- `auth whoami` : affiche l'identité que l'API server attribue à la requête.

```console
Error from server (Forbidden): deployments.apps is forbidden: User "system:serviceaccount:demo-acc-debug:acc-ci" cannot list resource "deployments" in API group "apps" in the namespace "demo-acc-debug"
ATTRIBUTE   VALUE
Username    system:serviceaccount:demo-acc-debug:acc-ci
Groups      [system:serviceaccounts system:serviceaccounts:demo-acc-debug system:authenticated]
```

Liste les règles qui s'appliquent à ce compte dans le namespace. Avant de lire la sortie,
cherche ce qui devrait différer entre la ligne des Pods et celle des Deployments.

```bash
kubectl -n demo-acc-debug auth can-i --list --as=system:serviceaccount:demo-acc-debug:acc-ci
```

- `--list` : affiche toutes les règles valables pour l'identité dans ce namespace, au
  lieu de tester une seule action.

```console
Resources                                       Non-Resource URLs                      Resource Names   Verbs
selfsubjectreviews.authentication.k8s.io        []                                     []               [create]
selfsubjectaccessreviews.authorization.k8s.io   []                                     []               [create]
selfsubjectrulesreviews.authorization.k8s.io    []                                     []               [create]
clustertrustbundles.certificates.k8s.io         []                                     []               [get list watch]
deployments                                     []                                     []               [get list]
pods                                            []                                     []               [get list]
                                                [/api/*]                               []               [get]
                                                [/api]                                 []               [get]
                                                [/healthz]                             []               [get]
                                                [/version]                             []               [get]
```

La ligne `deployments` ne porte aucun suffixe de groupe, alors que le message d'erreur
parlait de `deployments.apps`. Les premières lignes et les URL viennent des rôles de
découverte accordés à toute identité authentifiée. Corrige le rôle et rejoue la commande.

```bash
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: acc-ci
  namespace: demo-acc-debug
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list"]
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["get", "list"]
EOF
kubectl -n demo-acc-debug get deployments --as=system:serviceaccount:demo-acc-debug:acc-ci
```

```console
role.rbac.authorization.k8s.io/acc-ci configured
No resources found in demo-acc-debug namespace.
```

Teste maintenant le piège de la sous-ressource. Le compte lit les Pods : prédis s'il peut
lire leurs journaux, et ce que répond la troisième forme.

```bash
kubectl -n demo-acc-debug auth can-i get pods --as=system:serviceaccount:demo-acc-debug:acc-ci
kubectl -n demo-acc-debug auth can-i get pods --subresource=log --as=system:serviceaccount:demo-acc-debug:acc-ci
kubectl -n demo-acc-debug auth can-i get pods/log --as=system:serviceaccount:demo-acc-debug:acc-ci
```

- `--subresource=log` : teste la sous-ressource `pods/log`, celle que lit `kubectl logs`.

```console
yes
no
yes
```

Le troisième `yes` est trompeur : il répond à « peut-il lire le Pod nommé `log` ». Passe
aux groupes. Lie le ClusterRole `view` au groupe `acc-equipe-a`, puis interroge l'API
pour un membre de ce groupe, avec et sans le groupe.

```bash
kubectl -n demo-acc-debug create rolebinding acc-equipe-a-view --clusterrole=view --group=acc-equipe-a
kubectl -n demo-acc-debug auth can-i list configmaps --as=acc-dev
kubectl -n demo-acc-debug auth can-i list configmaps --as=acc-dev --as-group=acc-equipe-a
kubectl auth whoami --as=acc-dev --as-group=acc-equipe-a
```

- `--clusterrole=view` : le ClusterRole de lecture fourni par Kubernetes.
- `--group` : le groupe qui reçoit le rôle.
- `--as-group` : ajoute ce groupe à l'identité empruntée ; l'option se répète pour
  plusieurs groupes.

```console
rolebinding.rbac.authorization.k8s.io/acc-equipe-a-view created
no
yes
ATTRIBUTE   VALUE
Username    acc-dev
Groups      [acc-equipe-a system:authenticated]
```

Sans `--as-group`, la réponse est `no` alors que la personne réelle aurait le droit.
Vérifie enfin qu'un compte ordinaire ne peut pas emprunter d'identité, puis nettoie.

```bash
kubectl auth can-i impersonate users --as=system:serviceaccount:demo-acc-debug:acc-ci
kubectl delete namespace demo-acc-debug
```

```console
no
namespace "demo-acc-debug" deleted
```

## Idée reçue

« `kubectl auth can-i` regarde les rôles RBAC. » Il ne lit aucun rôle. Il pose la question
à l'API server, qui la soumet à toute sa chaîne d'autorisation. Sur un cluster qui ajoute
un webhook d'autorisation à RBAC, un `yes` peut donc venir de ce webhook, alors qu'aucun
RoleBinding ne l'explique. Chercher la liaison responsable d'un `yes` peut ne rien donner.

## Relances probables

- **Que permet le verbe `impersonate` à celui qui le détient ?** D'agir au nom de
  n'importe quel utilisateur ou groupe, y compris `system:masters`. C'est un droit
  équivalent à administrateur, rangé parmi les verbes dangereux de [[acc-escalade-rbac]].
  L'impersonation contrainte, en beta et active par défaut depuis la version 1.36, permet
  de le borner à certaines actions, avec les verbes `impersonate:user-info` et
  `impersonate-on:user-info:<verbe>`.
- **L'impersonation laisse-t-elle une trace ?** Oui. L'événement d'audit porte l'identité
  réelle dans `user` et l'identité empruntée dans `impersonatedUser`. Le journal d'audit
  est décrit dans [[acc-audit]].
- **Le message dit `system:anonymous`, que s'est-il passé ?** Le client n'a envoyé aucun
  identifiant. Le problème est dans le kubeconfig ou dans le montage du jeton, pas dans
  RBAC, comme l'explique [[acc-authn-authz-admission]].
- **Comment un programme pose-t-il la même question ?** Il crée un objet
  SubjectAccessReview, qui teste une identité quelconque. C'est ce que font le kubelet et
  les API d'extension pour déléguer leur autorisation à l'API server.

## Sources

- #link https://kubernetes.io/docs/reference/access-authn-authz/authorization/#checking-api-access — Authorization, section « Checking API access » : `kubectl auth can-i` s'appuie sur SelfSubjectAccessReview quel que soit le mode d'autorisation, et se combine avec l'impersonation.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_auth/kubectl_auth_can-i/ — kubectl auth can-i : la syntaxe `VERB [TYPE | TYPE/NAME | NONRESOURCEURL]` et les options `--list` et `--subresource`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/user-impersonation/ — User Impersonation : les en-têtes `Impersonate-User` et `Impersonate-Group`, l'ordre des contrôles, le verbe `impersonate` et sa portée cluster.
- #link https://kubernetes.io/docs/reference/access-authn-authz/user-impersonation/#constrained-impersonation — User Impersonation, section « Constrained Impersonation » : l'impersonation limitée à des actions précises, ses verbes `impersonate:user-info` et `impersonate-on:user-info:<verbe>`, et le repli sur le verbe `impersonate`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#ConstrainedImpersonation — Feature Gates : `ConstrainedImpersonation`, alpha en 1.35, beta et activée par défaut depuis Kubernetes 1.36.
- #link https://kubernetes.io/docs/reference/access-authn-authz/user-impersonation/#auditing — User Impersonation, section « Auditing » : le champ `impersonatedUser` de l'événement d'audit.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#referring-to-resources — Using RBAC Authorization, section « Referring to resources » : une sous-ressource s'écrit `pods/log` dans une règle.
- #link https://kubernetes.io/docs/reference/access-authn-authz/authentication/#self-subject-review — Authenticating, section « API access to authentication information for a client » : `kubectl auth whoami` et l'API SelfSubjectReview.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#discovery-roles — Using RBAC Authorization, section « API discovery roles » : les rôles de découverte accordés par défaut aux identités authentifiées.
