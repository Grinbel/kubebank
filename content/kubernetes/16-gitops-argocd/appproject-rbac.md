---
id: gitops-appproject
titre: "Comment empêches-tu une équipe de déployer n'importe quoi n'importe où avec Argo CD : AppProject et RBAC ?"
niveau: 3
tags: [argocd, appproject, rbac, multi-tenancy]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu as vu le problème de fond d'un Argo CD partagé : son contrôleur est
administrateur du cluster, donc toute Application hérite de ce pouvoir. La réponse qui
inquiète laisse tout le monde dans le projet `default`. La bonne réponse sépare deux
verrous, ce qu'une Application a le droit de faire et ce qu'un utilisateur a le droit de
demander à Argo CD.

## Réponse en 30 secondes

Argo CD a deux mécanismes distincts. L'AppProject borne les Applications : de quels
dépôts elles peuvent tirer, vers quels clusters et namespaces elles peuvent déployer, et
quels types d'objets elles peuvent créer. Les ressources de portée cluster sont
interdites tant qu'elles ne sont pas listées. Le RBAC d'Argo CD, ses droits par rôle,
borne les personnes :
une politique, rangée dans la ConfigMap `argocd-rbac-cm`, dit quel groupe du fournisseur
d'identité peut lire, synchroniser ou supprimer les Applications de quel projet. Le
projet `default` autorise tout, donc une plateforme partagée crée un projet par équipe
et vide `default`. Le RBAC n'est appliqué que par l'API d'Argo CD : celui qui peut créer
une Application avec `kubectl` n'est arrêté que par le projet.

## Comprendre

Dans le laboratoire, le projet `equipe-a` n'autorise qu'un dépôt et qu'un namespace,
`demo-gitops-a`. Trois Applications s'en réclament. La première déploie dans
`demo-gitops-a`. La deuxième vise `demo-gitops-b`, la troisième tire d'un dépôt public.
Les deux dernières restent à l'état `Unknown`, avec une erreur explicite, et rien n'est
créé dans le cluster. Le contrôleur aurait techniquement pu tout déployer : c'est le
projet qui l'a retenu.

```diagram
type: blocks
caption: Le RBAC filtre ce qu'une personne demande à Argo CD. Le projet filtre ce que l'Application peut faire, quelle que soit la personne qui l'a créée.
nodes:
  - {id: user, label: membre de groupe-a, at: [1, 1], style: ext}
  - {id: rbac, label: RBAC d'Argo CD, sub: "argocd-rbac-cm", at: [2, 1]}
  - {id: app, label: Application, sub: "project: equipe-a", at: [3, 1]}
  - {id: proj, label: AppProject equipe-a, sub: "borne sources et destinations", at: [3, 2], style: accent}
  - {id: ok, label: demo-gitops-a, sub: "autorisé", at: [4, 1]}
  - {id: ko, label: demo-gitops-b, sub: "refusé", at: [4, 2], style: muted}
edges:
  - user -> rbac: sync ?
  - rbac -> app: permis
  - proj -> app
  - "app -> ok: déploie"
  - "app --> ko: refusé"
```

Un AppProject contient des listes. `sourceRepos` nomme les dépôts permis, `destinations`
les couples cluster et namespace permis, et les deux acceptent des motifs et des
négations préfixées par un point d'exclamation. Les types de ressources suivent deux
logiques opposées : les ressources de portée cluster passent par une liste
d'autorisation, `clusterResourceWhitelist`, vide par défaut dans un projet neuf, alors que
les ressources de namespace passent par une liste d'interdiction,
`namespaceResourceBlacklist`. L'expérience le montre d'une façon inattendue : le projet
refuse même la création du namespace demandée par `CreateNamespace=true`, parce qu'un
Namespace est une ressource de portée cluster. Dans ce modèle, c'est l'équipe plateforme
qui crée le namespace, avec ses quotas, et l'équipe applicative le remplit.

Le RBAC répond à une autre question. Une règle a la forme
`p, sujet, ressource, action, objet, effet`, et pour les Applications l'objet s'écrit
`projet/application`. Une ligne `g` rattache un groupe du fournisseur d'identité à un
rôle. Deux rôles sont fournis, `role:readonly` et `role:admin`, et la clé
`policy.default` donne le rôle de tout utilisateur authentifié. Un projet peut aussi
porter ses propres rôles, dont on tire des jetons pour un pipeline de CI.

| | AppProject | RBAC d'Argo CD |
|---|---|---|
| Borne | les Applications | les utilisateurs et les jetons |
| Question posée | d'où, vers où, quels types d'objets | qui peut lire, synchroniser, supprimer |
| Stocké dans | l'objet AppProject | la ConfigMap `argocd-rbac-cm`, et les rôles de projet |
| Appliqué par | le contrôleur et l'API, à chaque comparaison | `argocd-server` seulement |

La dernière ligne explique pourquoi le projet est la vraie frontière. Une Application
créée par `kubectl apply` dans le namespace `argocd` ne traverse jamais le RBAC d'Argo CD.
L'accès en écriture à ce namespace équivaut donc à un droit d'administrateur, puisqu'on
peut y créer une Application dans le projet le plus permissif. Pour laisser les équipes
déclarer leurs propres Applications, Argo CD propose de les accepter dans d'autres
namespaces, chacun limité à certains projets.

Il reste une limite : dans le namespace permis, la synchronisation s'exécute avec les
droits du contrôleur. Argo CD 3.6 sait la faire exécuter par un compte de service moins
privilégié, déclaré dans le projet, mais la fonction est en bêta et désactivée par défaut.

## Vérifie-le toi-même

Cette section réutilise Argo CD, le dépôt de [[gitops-application-etats]] et le dossier
`envs/dev` créé dans [[gitops-app-of-apps-applicationset]]. Crée le projet de l'équipe.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: AppProject
metadata:
  name: equipe-a
  namespace: argocd
spec:
  description: Equipe A, bornée à son dépôt et à son namespace
  sourceRepos:
  - git://depot.demo-gitops-git/demo.git
  destinations:
  - server: https://kubernetes.default.svc
    namespace: demo-gitops-a
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
appproject.argoproj.io/equipe-a created
```

Crée trois Applications dans ce projet : une conforme, une qui vise un autre namespace,
une qui tire d'un autre dépôt. Prédis l'état de chacune après vingt secondes.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: a-boutique
  namespace: argocd
spec:
  project: equipe-a
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: envs/dev
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-a
  syncPolicy:
    automated: {}
    syncOptions:
    - CreateNamespace=true
---
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: a-evasion
  namespace: argocd
spec:
  project: equipe-a
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: envs/dev
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-b
  syncPolicy:
    automated: {}
    syncOptions:
    - CreateNamespace=true
---
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: a-autre-depot
  namespace: argocd
spec:
  project: equipe-a
  source:
    repoURL: https://github.com/argoproj/argocd-example-apps.git
    targetRevision: HEAD
    path: guestbook
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-a
  syncPolicy:
    automated: {}
EOF
sleep 20
kubectl -n argocd get applications a-boutique a-evasion a-autre-depot
```

- `sleep 20` : laisse au contrôleur le temps de comparer et de tenter les synchronisations.
- `-n argocd` : le namespace où vivent les Applications.

```console
application.argoproj.io/a-boutique created
application.argoproj.io/a-evasion created
application.argoproj.io/a-autre-depot created
NAME            SYNC STATUS   HEALTH STATUS
a-boutique      OutOfSync     Missing
a-evasion       Unknown       Unknown
a-autre-depot   Unknown       Unknown
```

Aucune n'est déployée, pas même la première. Lis la raison de chaque refus.

```bash
kubectl -n argocd get application a-evasion -o jsonpath='{range .status.conditions[*]}{.type}{" : "}{.message}{"\n"}{end}'
kubectl -n argocd get application a-autre-depot -o jsonpath='{range .status.conditions[*]}{.type}{" : "}{.message}{"\n"}{end}'
kubectl -n argocd get application a-boutique -o jsonpath='{.status.operationState.message}{"\n"}'
kubectl get namespace demo-gitops-a demo-gitops-b
```

- `-o jsonpath='{range .status.conditions[*]}...'` : affiche le type et le message de
  chaque condition d'erreur de l'Application.
- `-o jsonpath='{.status.operationState.message}{"\n"}'` : affiche le message de la
  dernière opération de synchronisation.

```console
InvalidSpecError : application destination server 'https://kubernetes.default.svc' and namespace 'demo-gitops-b' do not match any of the allowed destinations in project 'equipe-a'
InvalidSpecError : application repo https://github.com/argoproj/argocd-example-apps.git is not permitted in project 'equipe-a'
one or more synchronization tasks are not valid: resource :Namespace is not permitted in project equipe-a. Retrying attempt #3 at 2026-11-27T21:56:42Z.
Error from server (NotFound): namespaces "demo-gitops-a" not found
Error from server (NotFound): namespaces "demo-gitops-b" not found
```

Les deux Applications fautives sont refusées dès la validation. La première est conforme,
mais elle demande la création d'un Namespace, ressource de portée cluster que le projet
n'autorise pas. Le message « Retrying attempt #3 » vient de ce que la synchronisation
automatique retente par défaut une opération échouée cinq fois, après 5, 10, 20, 40 puis
80 secondes, même sans champ `retry`. Ce n'est qu'une fois ces essais épuisés qu'elle ne
retente plus le même commit. Joue le rôle de l'équipe plateforme : crée le namespace
pendant cette fenêtre, puis laisse Argo CD réessayer. Si tu arrives après le dernier
essai, `argocd app sync a-boutique` relance la synchronisation à la main.

```bash
kubectl create namespace demo-gitops-a
sleep 45
kubectl -n argocd get applications a-boutique a-evasion a-autre-depot
kubectl -n demo-gitops-a get deployments
```

- `sleep 45` : laisse passer la tentative suivante de la synchronisation automatique.

```console
namespace/demo-gitops-a created
NAME            SYNC STATUS   HEALTH STATUS
a-boutique      Synced        Healthy
a-evasion       Unknown       Unknown
a-autre-depot   Unknown       Unknown
NAME       READY   UP-TO-DATE   AVAILABLE   AGE
boutique   1/1     1            1           8s
```

Passe au second verrou. Le CLI sait évaluer une politique RBAC depuis un fichier, sans
l'installer. Écris une politique qui donne au groupe `groupe-a` le droit de lire et de
synchroniser les Applications du projet, puis pose trois questions.

```bash
cat > policy.csv <<'EOF'
p, role:equipe-a, applications, get, equipe-a/*, allow
p, role:equipe-a, applications, sync, equipe-a/*, allow
g, groupe-a, role:equipe-a
EOF
argocd admin settings rbac validate --policy-file policy.csv
argocd admin settings rbac can groupe-a sync applications 'equipe-a/a-boutique' --policy-file policy.csv
argocd admin settings rbac can groupe-a delete applications 'equipe-a/a-boutique' --policy-file policy.csv
argocd admin settings rbac can groupe-a sync applications 'default/web' --policy-file policy.csv
```

- `cat > policy.csv` : écrit dans le fichier le texte placé entre les deux `EOF`.
- `rbac validate` : vérifie que la politique est syntaxiquement correcte.
- `rbac can SUJET ACTION RESSOURCE OBJET` : dit si le sujet a le droit demandé.
- `--policy-file policy.csv` : évalue ce fichier plutôt que la ConfigMap du cluster.

```console
Policy is valid.
Yes
No
No
```

Le groupe peut synchroniser son Application, pas la supprimer, et n'a aucun droit sur
celles du projet `default`. Termine par ce que le projet `default` autorise.

```bash
kubectl -n argocd get appproject default -o jsonpath='{.spec}{"\n"}'
```

- `-o jsonpath='{.spec}{"\n"}'` : affiche la spécification complète du projet.

```console
{"clusterResourceWhitelist":[{"group":"*","kind":"*"}],"destinations":[{"namespace":"*","server":"*"}],"sourceRepos":["*"]}
```

Tous les dépôts, toutes les destinations, tous les types : une Application placée dans
`default` peut déployer un ClusterRoleBinding dans n'importe quel cluster connu.

## Idée reçue

« Le RBAC d'Argo CD suffit à isoler les équipes. » Le RBAC dit qui peut cliquer sur
« sync », pas ce que la synchronisation a le droit de créer. Une équipe limitée à ses
propres Applications, mais laissée dans le projet `default`, peut pointer l'une d'elles
vers `kube-system` ou y déployer un ClusterRole. L'isolation tient au projet, et le RBAC
empêche seulement une équipe de toucher aux Applications d'une autre.

## Relances probables

- **Comment donner un accès à un pipeline de CI ?** Par un rôle de projet, dont on tire un
  jeton JWT limité à quelques actions sur les Applications de ce projet, par exemple
  `sync`. Le jeton se révoque sans toucher aux comptes des personnes.
- **Que fais-tu du projet `default` ?** Je le vide : plus de source, plus de destination,
  et toutes les ressources de namespace interdites. Une Application qui oublie de nommer
  son projet est alors refusée au lieu d'hériter de tous les droits.
- **Comment une équipe crée-t-elle ses Applications sans accès au namespace `argocd` ?**
  Avec les Applications dans d'autres namespaces, que l'administrateur active et rattache
  à des projets précis, ou par un ApplicationSet tenu par la plateforme, décrit dans
  [[gitops-app-of-apps-applicationset]].
- **Et si Argo CD lui-même est compromis ?** Le projet ne protège plus rien, puisque
  l'attaquant détient les droits du contrôleur. Voir [[gitops-panne-compromission]].

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/projects/ — Projects : ce qu'un projet restreint, le projet `default` et la façon de le vider, les motifs et négations, la liste d'autorisation pour les ressources de portée cluster et la liste d'interdiction pour les ressources de namespace.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/projects/#project-roles — Projects, section « Project Roles » : les rôles de projet et leurs jetons JWT.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/rbac/ — RBAC Configuration : la syntaxe `p` et `g`, les rôles `role:readonly` et `role:admin`, `policy.default`, l'objet `projet/application` et les commandes `rbac validate` et `rbac can`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/cluster-bootstrapping/#app-of-apps-pattern-alternative — Cluster Bootstrapping, section « App Of Apps Pattern (Alternative) » : créer une Application dans un projet quelconque est un droit d'administrateur, et l'accès au namespace d'Argo CD équivaut à des droits d'administrateur.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/app-any-namespace/ — Applications in any namespace : accepter des Applications hors du namespace d'Argo CD, limitées à certains projets.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/app-sync-using-impersonation/ — Application Sync using impersonation : par défaut la synchronisation a les droits du control plane d'Argo CD ; fonction en bêta pour utiliser un compte de service par projet.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/application.yaml — application.yaml commenté, section `syncPolicy.automated` : la synchronisation automatique retente par défaut une opération échouée cinq fois (5 s, 10 s, 20 s, 40 s, 80 s), réglable par `retry`.
