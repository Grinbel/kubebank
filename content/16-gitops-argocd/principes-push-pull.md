---
id: gitops-principes
titre: "Qu'est-ce que le GitOps, et qu'est-ce qui distingue un déploiement en pull d'un déploiement en push ?"
niveau: 1
tags: [gitops, argocd, reconciliation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si le GitOps est pour toi une méthode avec des propriétés précises, ou
un mot posé sur « on range les YAML dans Git ». La réponse qui inquiète décrit un pipeline
qui lance `kubectl apply` à chaque commit et appelle cela du GitOps. La bonne réponse cite
l'agent qui tire l'état voulu et le réconcilie en continu.

## Réponse en 30 secondes

Le GitOps est une façon d'exploiter un système où l'état voulu est décrit de manière
déclarative dans un dépôt versionné, Git le plus souvent, et où un agent logiciel se charge
de le faire respecter. Le projet OpenGitOps le résume en quatre principes : l'état voulu
est déclaratif, il est versionné et immuable, il est tiré automatiquement par des agents,
et il est réconcilié en continu. Dans un déploiement en push, un pipeline de CI détient un
accès au cluster et lance `kubectl apply` au moment du commit, puis s'arrête. Dans un
déploiement en pull, un agent installé dans le cluster, Argo CD par exemple, lit le dépôt,
compare avec l'état réel et corrige l'écart, même quand personne n'a rien commité.

## Comprendre

Dans le laboratoire, Argo CD est installé dans le cluster et suit le dossier `guestbook`
d'un dépôt Git public. Tu supprimes à la main le Deployment `guestbook-ui`. Quinze
secondes plus tard il existe de nouveau, alors qu'aucun commit n'a eu lieu et qu'aucun
pipeline n'a tourné. Un déploiement en push ne sait pas faire cela, parce qu'il n'agit
qu'au moment où un commit le déclenche.

```diagram
type: blocks
caption: En push, le pipeline entre dans le cluster avec ses propres droits. En pull, c'est un agent du cluster qui va lire Git, et aucun accès au cluster ne sort.
nodes:
  - {id: git, label: dépôt Git, sub: "état voulu", at: [1, 2], style: store}
  - {id: ci, label: pipeline CI, sub: "détient un kubeconfig", at: [2, 1], style: ext}
  - {id: agent, label: Argo CD, sub: "agent dans le cluster", at: [2, 3], style: accent}
  - {id: api, label: kube-apiserver, at: [3, 3]}
groups:
  - {label: "cluster", from: [2, 3], to: [3, 3]}
edges:
  - git -> ci: commit déclenche
  - ci -> api: push, kubectl apply
  - agent -> git: pull, lit
  - agent => api: compare et corrige
```

Le GitOps est défini par quatre principes, publiés par OpenGitOps, un projet Sandbox de
la CNCF, la Cloud Native Computing Foundation. Chacun a une conséquence pratique.

| Principe | Ce qu'il exige | Ce qu'il apporte |
|---|---|---|
| Déclaratif | l'état voulu décrit le résultat, pas les commandes pour l'atteindre | un outil peut comparer le voulu et le réel |
| Versionné et immuable | chaque version de l'état voulu est conservée avec son historique | audit, revue par merge request, retour arrière par `git revert` |
| Tiré automatiquement | un agent va chercher l'état voulu à la source | l'agent peut le relire à tout moment, pas seulement lors d'un commit |
| Réconcilié en continu | l'agent observe l'état réel et tente d'appliquer l'état voulu | une dérive est corrigée sans intervention |

Le troisième principe existe pour rendre le quatrième possible. Le glossaire d'OpenGitOps
le dit ainsi : l'agent doit pouvoir accéder à l'état voulu à n'importe quel moment, et pas
seulement quand un changement déclenche un envoi. La réconciliation se déclenche donc dès
qu'il y a un écart, que cet écart vienne d'un commit ou d'une dérive, c'est-à-dire d'un
état réel qui s'est éloigné de l'état voulu.

La différence entre push et pull tient aussi à l'endroit où vivent les droits. En push, le
système de CI garde un kubeconfig capable d'écrire dans le cluster de production : qui
compromet la CI obtient le cluster. En pull, le cluster n'expose rien de plus, et c'est
l'agent qui détient un accès en lecture au dépôt. Le pipeline de CI se contente de
construire l'image et de pousser un commit.

Argo CD applique ces principes avec un objet nommé Application, qui relie un chemin d'un
dépôt à un namespace d'un cluster. Dans sa version 3.6, il interroge le dépôt toutes les
trois minutes environ, soit 120 secondes plus un décalage aléatoire de 60 secondes au
plus. « En continu » ne veut donc pas dire « instantané » : cela veut dire que la
comparaison ne s'arrête jamais.

## Vérifie-le toi-même

Installe Argo CD v3.6.3 avec le manifeste officiel de cette version, puis attends que ses
Pods soient prêts. Cette installation sert à toutes les questions du chapitre.

```bash
kubectl create namespace argocd
kubectl apply -n argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.3/manifests/install.yaml
kubectl -n argocd wait --for=condition=Ready pod --all --timeout=240s
```

- `-n argocd` : le namespace attendu par le manifeste officiel.
- `--server-side` : l'API server calcule lui-même la fusion. C'est obligatoire ici, parce
  que les CRD d'Argo CD dépassent la taille permise à l'annotation que pose un `apply`
  classique.
- `--force-conflicts` : prend la propriété des champs déjà gérés par un autre outil, ce
  qui sert lors d'une mise à jour.
- `-f` : l'adresse du manifeste, épinglé sur une version.
- `--for=condition=Ready` : attend que chaque Pod porte la condition `Ready`.
- `--all` : tous les Pods du namespace.
- `--timeout=240s` : abandonne après quatre minutes.

```console
namespace/argocd created
customresourcedefinition.apiextensions.k8s.io/applications.argoproj.io serverside-applied
customresourcedefinition.apiextensions.k8s.io/applicationsets.argoproj.io serverside-applied
customresourcedefinition.apiextensions.k8s.io/appprojects.argoproj.io serverside-applied
[...]
pod/argocd-application-controller-0 condition met
pod/argocd-repo-server-966c64566-7xj5w condition met
pod/argocd-server-677c666df4-j8lzl condition met
```

Déclare maintenant une Application. Elle dit à Argo CD de reproduire dans le namespace
`demo-gitops` le dossier `guestbook` du dépôt d'exemples du projet.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: guestbook
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://github.com/argoproj/argocd-example-apps.git
    targetRevision: HEAD
    path: guestbook
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops
  syncPolicy:
    automated:
      selfHeal: true
    syncOptions:
    - CreateNamespace=true
EOF
kubectl -n argocd wait --for=jsonpath='{.status.health.status}'=Healthy application/guestbook --timeout=180s
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=jsonpath='{.status.health.status}'=Healthy` : attend que ce champ du statut
  prenne la valeur `Healthy`.
- `--timeout=180s` : abandonne après trois minutes.

Dans le manifeste, `automated` demande à Argo CD de synchroniser sans attendre un clic, et
`selfHeal: true` lui demande de corriger aussi un écart né dans le cluster.
`CreateNamespace=true` lui fait créer le namespace de destination s'il n'existe pas.

Tu n'as lancé aucun `kubectl apply` pour un Deployment. Prédis ce que contient le namespace
`demo-gitops`, puis regarde.

```bash
kubectl -n argocd get application guestbook
kubectl -n demo-gitops get deployment,service
```

- `-n` : le namespace interrogé, celui d'Argo CD puis celui de l'application.

```console
NAME        SYNC STATUS   HEALTH STATUS
guestbook   Synced        Healthy
NAME                           READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/guestbook-ui   1/1     1            1           26s

NAME                   TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
service/guestbook-ui   ClusterIP   10.96.143.128   <none>        80/TCP    26s
```

Argo CD a tiré le dépôt et créé les deux objets. Supprime le Deployment, comme le ferait
une erreur de manipulation, attends quinze secondes et regarde de nouveau.

```bash
kubectl -n demo-gitops delete deployment guestbook-ui
sleep 15
kubectl -n demo-gitops get deployment guestbook-ui
```

- `sleep 15` : laisse à l'agent le temps de constater l'écart et de le corriger.

```console
deployment.apps "guestbook-ui" deleted from demo-gitops namespace
NAME           READY   UP-TO-DATE   AVAILABLE   AGE
guestbook-ui   1/1     1            1           15s
```

La colonne `AGE` montre un objet neuf. Demande à l'API qui a écrit dans cet objet, et à
quel commit Argo CD rattache l'état du cluster.

```bash
kubectl -n demo-gitops get deployment guestbook-ui -o jsonpath='{.metadata.managedFields[*].manager}{"\n"}'
kubectl -n argocd get application guestbook -o jsonpath='{.status.sync.revision}{"\n"}'
```

- `-o jsonpath='{.metadata.managedFields[*].manager}{"\n"}'` : affiche le nom de chaque
  client qui a écrit des champs de l'objet, suivi d'un retour à la ligne.
- `-o jsonpath='{.status.sync.revision}{"\n"}'` : affiche le commit que l'Application a
  comparé au cluster.

```console
argocd-controller kube-controller-manager
8088f4c0d970abb09e250248cc97e35623447cb5
```

Le Deployment a été écrit par `argocd-controller`, puis complété par le
`kube-controller-manager`. Aucun humain et aucun pipeline n'apparaît, et l'état du cluster
porte le nom d'un commit. Garde Argo CD et cette Application en place : les questions
suivantes du chapitre s'en servent, et [[gitops-panne-compromission]] démonte l'ensemble.

## Idée reçue

« Faire du GitOps, c'est stocker ses manifestes dans Git et les appliquer depuis la CI. »
Ce montage respecte les deux premiers principes et ignore les deux autres. Le pipeline
applique au moment du commit puis s'arrête : une modification faite à la main dans le
cluster reste en place jusqu'au prochain commit, et personne n'en est averti. Sans agent
qui tire et réconcilie, Git décrit ce qui a été déployé un jour, pas ce qui tourne.

## Relances probables

- **Le pull est-il toujours plus sûr que le push ?** Il retire le kubeconfig de la CI, mais
  il concentre les droits dans l'agent, qui devient la cible. Les garde-fous sont dans
  [[gitops-panne-compromission]].
- **Que devient le rôle de la CI ?** Elle construit et teste l'image, puis modifie le
  dépôt de configuration, par exemple le tag de l'image. Elle n'a plus besoin de parler au
  cluster ni à Argo CD.
- **Comment revient-on en arrière ?** Par un `git revert` du commit fautif, que l'agent
  applique comme n'importe quel changement. L'historique Git reste alors le journal exact
  de ce qui a tourné.
- **Qui fait quoi dans Argo CD ?** Voir [[gitops-architecture]], qui détaille les
  composants installés ici.

## Sources

- #link https://opengitops.dev/#principles — OpenGitOps, section « Principles » : les quatre principes du GitOps, déclaratif, versionné et immuable, tiré automatiquement, réconcilié en continu.
- #link https://github.com/open-gitops/project — OpenGitOps : un projet Sandbox de la CNCF, qui donne du GitOps une définition neutre fondée sur des principes.
- #link https://github.com/open-gitops/documents/blob/main/GLOSSARY.md — GitOps Glossary : les définitions de « Pull », « Drift », « Continuous » et « Reconciliation », et la raison pour laquelle l'état voulu doit être tiré plutôt que poussé.
- #link https://argo-cd.readthedocs.io/en/release-3.6/#how-it-works — Argo CD, Overview, section « How it works » : Argo CD utilise le dépôt Git comme source de vérité de l'état voulu.
- #link https://argo-cd.readthedocs.io/en/release-3.6/getting_started/#1-install-argo-cd — Getting Started, section « Install Argo CD » : la commande d'installation et la raison des options `--server-side --force-conflicts`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/auto_sync/#automatic-self-healing — Automated Sync Policy, section « Automatic Self-Healing » : avec `selfHeal`, un écart né dans le cluster déclenche une synchronisation.
- #link https://argo-cd.readthedocs.io/en/release-3.6/faq/#how-often-does-argo-cd-check-for-changes-to-my-git-or-helm-repository — FAQ : l'interrogation du dépôt toutes les 120 secondes, plus un décalage aléatoire de 60 secondes au plus.
