---
id: gitops-app-of-apps-applicationset
titre: "App of Apps ou ApplicationSet : comment déclares-tu un grand nombre d'Applications ?"
niveau: 3
tags: [argocd, applicationset, app-of-apps]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu as dépassé la démonstration à une Application. Dès que tu as trois
environnements et dix services, quelqu'un doit créer et tenir à jour trente objets
Application. La réponse faible les crée à la main dans l'interface. La bonne réponse
range ces objets dans Git eux aussi, et sait quand écrire les fichiers et quand les faire
générer.

## Réponse en 30 secondes

Une Application est un objet Kubernetes, donc elle peut être elle-même déployée par
Argo CD. Le modèle App of Apps est une convention : une Application racine pointe vers un
dossier Git qui contient des manifestes d'Applications, et les crée. Chaque Application
reste un fichier écrit à la main, donc libre de sa forme. Un ApplicationSet est une
ressource personnalisée, gérée par un contrôleur livré avec Argo CD : un générateur
produit une liste de paramètres, par exemple les dossiers d'un dépôt ou les clusters
enregistrés, et un template en tire une Application par élément. Ajouter un
environnement revient alors à créer un dossier. Les deux se combinent : une Application
racine déploie les ApplicationSet, qui génèrent le reste.

## Comprendre

Dans le laboratoire, le dépôt contient deux dossiers, `envs/dev` et `envs/prod`, et un
fichier `bootstrap/envs.yaml` qui décrit un ApplicationSet. Tu crées à la main une seule
Application, `racine`, qui pointe vers `bootstrap`. Trente secondes plus tard, deux
Applications que tu n'as jamais écrites existent, `boutique-dev` et `boutique-prod`, et
leurs Deployments tournent.

```diagram
type: blocks
caption: L'Application racine déploie l'ApplicationSet, qui génère une Application par dossier trouvé dans Git. Seule la racine est créée à la main.
nodes:
  - {id: git, label: Git, sub: "bootstrap/ et envs/*", at: [1, 1], style: store}
  - {id: racine, label: Application racine, sub: "suit bootstrap/", at: [2, 1]}
  - {id: appset, label: ApplicationSet envs, sub: "générateur git : envs/*", at: [3, 1], style: accent}
  - {id: dev, label: boutique-dev, sub: "Application générée", at: [4, 1]}
  - {id: prod, label: boutique-prod, sub: "Application générée", at: [4, 2]}
edges:
  - git -> racine
  - racine -> appset: crée
  - appset -> dev: génère
  - appset -> prod
```

L'App of Apps n'est pas une fonctionnalité, c'est un usage. L'Application `racine` a pour
destination le namespace `argocd`, et les manifestes qu'elle applique sont des objets
Argo CD. Elle crée ici un ApplicationSet, elle aurait pu créer directement des
Applications. Ce modèle donne une liberté complète, puisque chaque fichier peut différer
des autres, et il se paie en répétition : dix services sur trois environnements font
trente fichiers presque identiques.

L'ApplicationSet retire cette répétition. Son champ `generators` produit des jeux de
paramètres et son champ `template` est une Application à trous. Le générateur `git` en
mode répertoires émet un jeu de paramètres par dossier qui correspond au motif `envs/*`,
avec le chemin dans `{{.path.path}}` et le dernier segment dans `{{.path.basename}}`.
Il existe une dizaine de générateurs, dont `list` pour une liste écrite en dur,
`clusters` pour les clusters connus d'Argo CD, `pullRequest` pour des environnements
éphémères, et `matrix` pour combiner deux générateurs.

| | App of Apps | ApplicationSet |
|---|---|---|
| Nature | une convention d'usage | un type d'objet personnalisé et son contrôleur |
| Une Application vient de | un fichier YAML écrit à la main | un élément produit par un générateur |
| Ajouter un environnement | écrire un fichier de plus | créer un dossier ou enregistrer un cluster |
| Écart entre deux Applications | libre | limité à ce que le template prévoit |
| Retrait | prune par l'Application parente | l'Application disparaît quand le générateur ne l'émet plus |

Les Applications générées appartiennent à l'ApplicationSet. Chacune porte une
`ownerReference` vers lui, un lien de propriété qui la fait supprimer avec son parent. Elle
porte aussi le finalizer `resources-finalizer.argocd.argoproj.io`, un marqueur qui retarde
sa propre suppression jusqu'à ce qu'Argo CD ait retiré ses ressources, voir
[[ext-finalizers]]. Supprimer l'ApplicationSet supprime les Applications, puis leurs ressources dans le
cluster. Le contrôleur réécrit aussi toute modification manuelle d'une Application
générée, ce que l'expérience montre. Ces deux comportements se règlent, par
`preserveResourcesOnDeletion` et par la politique `applicationsSync`.

Le générateur `git` interroge le dépôt toutes les trois minutes par défaut. Un webhook ou
l'annotation `argocd.argoproj.io/application-set-refresh` déclenche une lecture
immédiate.

## Vérifie-le toi-même

Cette section réutilise Argo CD et le dépôt de [[gitops-application-etats]]. Crée deux
dossiers d'environnement dans le clone : le fichier reçu va dans `dev`, et sa copie à
deux réplicas va dans `prod`.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'mkdir -p work/envs/dev work/envs/prod && cat > work/envs/dev/app.yaml && sed "s/replicas: 1/replicas: 2/" work/envs/dev/app.yaml > work/envs/prod/app.yaml' <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: boutique
spec:
  replicas: 1
  selector:
    matchLabels: {app: boutique}
  template:
    metadata:
      labels: {app: boutique}
    spec:
      containers:
      - name: boutique
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
EOF
```

- `-n demo-gitops-git` : le namespace du serveur Git.
- `exec -i` : transmet l'entrée standard à la commande du Pod.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `sh -c '...'` : écrit le fichier de `dev`, puis en tire celui de `prod` avec `sed`.
- `mkdir -p` : crée les dossiers, sans erreur s'ils existent déjà.

Ajoute l'ApplicationSet dans le dossier `bootstrap`, puis publie le tout en un commit.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'mkdir -p work/bootstrap && cat > work/bootstrap/envs.yaml && /srv/publier "envs dev et prod, ApplicationSet envs"' <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: ApplicationSet
metadata:
  name: envs
  namespace: argocd
spec:
  goTemplate: true
  goTemplateOptions: ["missingkey=error"]
  generators:
  - git:
      repoURL: git://depot.demo-gitops-git/demo.git
      revision: main
      directories:
      - path: envs/*
  template:
    metadata:
      name: 'boutique-{{.path.basename}}'
    spec:
      project: default
      source:
        repoURL: git://depot.demo-gitops-git/demo.git
        targetRevision: main
        path: '{{.path.path}}'
      destination:
        server: https://kubernetes.default.svc
        namespace: 'demo-gitops-{{.path.basename}}'
      syncPolicy:
        automated:
          prune: true
          selfHeal: true
        syncOptions:
        - CreateNamespace=true
EOF
```

```console
b24054e envs dev et prod, ApplicationSet envs
```

Crée la seule Application écrite à la main, la racine, puis attends trente secondes.
Prédis combien d'Applications nouvelles la liste contiendra.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: racine
  namespace: argocd
spec:
  project: default
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: bootstrap
  destination:
    server: https://kubernetes.default.svc
    namespace: argocd
  syncPolicy:
    automated:
      prune: true
      selfHeal: true
EOF
sleep 30
kubectl -n argocd get applicationsets,applications
```

- `-f -` : lit le manifeste sur l'entrée standard.
- `sleep 30` : laisse la racine se synchroniser, puis l'ApplicationSet générer.

```console
application.argoproj.io/racine created
NAME                              AGE
applicationset.argoproj.io/envs   30s

NAME                                    SYNC STATUS   HEALTH STATUS
application.argoproj.io/boutique-dev    Synced        Healthy
application.argoproj.io/boutique-prod   Synced        Healthy
application.argoproj.io/guestbook       Synced        Healthy
application.argoproj.io/racine          Synced        Healthy
application.argoproj.io/web             Synced        Healthy
```

Trois objets nouveaux pour un seul `apply` : `racine`, puis `boutique-dev` et
`boutique-prod`. Les autres lignes viennent des autres questions du chapitre, tu n'en
verras que celles que tu as déjà faites. Remonte la chaîne de propriété.

```bash
kubectl -n argocd get applicationset envs -o jsonpath='{.metadata.annotations.argocd\.argoproj\.io/tracking-id}{"\n"}'
kubectl -n argocd get application boutique-dev -o jsonpath='{.metadata.ownerReferences[0].kind}{"/"}{.metadata.ownerReferences[0].name}{"  "}{.metadata.finalizers}{"\n"}'
```

- `-o jsonpath='{.metadata.annotations.argocd\.argoproj\.io/tracking-id}{"\n"}'` : affiche
  l'annotation par laquelle Argo CD marque les objets qu'une Application gère. Les points
  du nom sont protégés par une barre oblique inverse.
- `-o jsonpath='{.metadata.ownerReferences[0].kind}...'` : affiche le propriétaire de
  l'Application générée et ses finalizers.

```console
racine:argoproj.io/ApplicationSet:argocd/envs
ApplicationSet/envs  ["resources-finalizer.argocd.argoproj.io"]
```

L'ApplicationSet est géré par `racine`, et `boutique-dev` appartient à l'ApplicationSet.
Ajoute un environnement en copiant un dossier, et demande une lecture immédiate.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'cp -r work/envs/dev work/envs/staging && /srv/publier "envs : ajoute staging"'
kubectl -n argocd annotate applicationset envs argocd.argoproj.io/application-set-refresh=true
sleep 20
kubectl -n argocd get applications
```

- `cp -r` : copie le dossier `dev` et son contenu sous le nom `staging`.
- `annotate ... application-set-refresh=true` : demande au contrôleur de relire Git sans
  attendre son délai de trois minutes.

```console
67ed6aa envs : ajoute staging
applicationset.argoproj.io/envs annotated
NAME               SYNC STATUS   HEALTH STATUS
boutique-dev       Synced        Healthy
boutique-prod      Synced        Healthy
boutique-staging   Synced        Healthy
[...]
```

Aucun manifeste d'Application n'a été écrit pour `staging`. Modifie maintenant à la main
une Application générée, et relis-la cinq secondes plus tard.

```bash
kubectl -n argocd patch application boutique-dev --type merge -p '{"spec":{"source":{"targetRevision":"autre"}}}'
sleep 5
kubectl -n argocd get application boutique-dev -o jsonpath='{.spec.source.targetRevision}{"\n"}'
```

- `--type merge` : fusionne le fragment JSON donné avec l'objet existant.
- `-p '...'` : le fragment, qui remplace la révision suivie par `autre`.

```console
application.argoproj.io/boutique-dev patched
main
```

Le contrôleur d'ApplicationSet a remis `main`. Retire enfin le dossier `staging`.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'rm -r work/envs/staging && /srv/publier "envs : retire staging"'
kubectl -n argocd annotate applicationset envs argocd.argoproj.io/application-set-refresh=true
sleep 20
kubectl -n argocd get applications
kubectl -n demo-gitops-staging get deployments
kubectl get namespace demo-gitops-staging
```

- `rm -r` : supprime le dossier et son contenu dans le clone.

```console
b7f33b4 envs : retire staging
applicationset.argoproj.io/envs annotated
NAME            SYNC STATUS   HEALTH STATUS
boutique-dev    Synced        Healthy
boutique-prod   Synced        Healthy
[...]
No resources found in demo-gitops-staging namespace.
NAME                  STATUS   AGE
demo-gitops-staging   Active   2m17s
```

L'Application `boutique-staging` a disparu, et son Deployment avec elle. Le namespace
reste : Argo CD ne supprime pas un namespace qu'il a créé par `CreateNamespace`.

## Idée reçue

« L'ApplicationSet remplace l'App of Apps. » Il remplace les fichiers d'Applications
répétitifs, pas le besoin d'un point de départ. Quelque chose doit créer l'ApplicationSet
lui-même, les projets et la configuration d'Argo CD, et ce quelque chose est le plus
souvent une Application racine appliquée une fois à la main. La documentation d'Argo CD
recommande les ApplicationSet pour équiper un nouveau cluster et présente l'App of Apps
comme l'alternative.

## Relances probables

- **Quel risque de sécurité porte un ApplicationSet ?** Celui qui peut pousser dans la
  source du générateur fait créer des Applications. Si le champ `project` du template est
  lui-même paramétré, il peut viser un projet trop permissif. On fige donc `project` et on
  borne chaque équipe par un projet, comme le décrit [[gitops-appproject]].
- **Comment déployer le même composant sur cinquante clusters ?** Avec le générateur
  `clusters`, éventuellement combiné au générateur `git` par `matrix`. L'Application
  apparaît dès qu'un cluster est enregistré avec le bon label. Les topologies sont dans
  [[gitops-multi-cluster]].
- **Peut-on déployer les Applications générées l'une après l'autre ?** Oui, avec les
  Progressive Syncs, qui attendent la bonne santé d'un groupe avant le suivant. La
  fonction est en bêta dans Argo CD 3.6 et s'active explicitement.
- **Pourquoi l'App of Apps est-il réservé aux administrateurs ?** Parce que créer une
  Application dans un projet quelconque est un droit d'administrateur. Seuls des
  administrateurs doivent pouvoir pousser dans le dépôt que suit l'Application racine.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/cluster-bootstrapping/ — Cluster Bootstrapping : les ApplicationSet recommandés, le modèle App of Apps présenté comme alternative, et l'avertissement « admin-only ».
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/ — Introduction to ApplicationSet controller : le rôle du contrôleur et la forme générateurs plus template.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Generators/ — Generators : la liste des générateurs et la source de données de chacun.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Generators-Git/ — Git Generator : le mode répertoires, les paramètres `path.path` et `path.basename`, l'intervalle d'interrogation de trois minutes et l'annotation de rafraîchissement.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Application-Deletion/ — Application Pruning & Resource Deletion : `ownerReferences`, finalizer et suppression en cascade des Applications générées.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Controlling-Resource-Modification/ — Controlling Resource Modification : la politique `sync` par défaut, qui crée, met à jour et supprime, et les politiques plus restrictives.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Security/ — ApplicationSet Security : le risque d'un champ `project` paramétré.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/Progressive-Syncs/ — Progressive Syncs : fonction en bêta, à activer sur le contrôleur.
