---
id: gitops-panne-compromission
titre: "Argo CD tombe en panne, ou il est compromis : quelles conséquences, et quels garde-fous ?"
niveau: 5
tags: [argocd, disponibilite, securite, garde-fous]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste ta capacité à raisonner sur l'outil qui déploie tout le reste. Deux
mauvaises réponses existent : « si Argo CD tombe, la production tombe », et « Argo CD
n'est qu'un outil de déploiement, sa sécurité est secondaire ». La bonne réponse sépare
la panne, qui coûte de la capacité à changer et à réparer, de la compromission, qui
donne à l'attaquant les droits du contrôleur sur tous les clusters gérés.

## Réponse en 30 secondes

Argo CD n'est pas sur le chemin du trafic. S'il tombe, les applications continuent de
tourner, mais plus rien n'est déployé, les dérives ne sont plus corrigées, et l'état
affiché se fige sur sa dernière valeur. Son état est fait d'objets Kubernetes, donc on le
reconstruit depuis Git ou un export. La compromission est d'une autre nature :
le contrôleur est par défaut administrateur du cluster, et le namespace d'Argo CD
contient les identifiants de tous les clusters gérés. Qui prend Argo CD, ou obtient
l'écriture sur un dépôt qu'il suit, déploie ce qu'il veut. Les garde-fous sont donc des
droits réduits pour le contrôleur, des projets stricts, des branches protégées, le SSO
sans compte `admin`, et un Argo CD isolé.

## Comprendre

Dans le laboratoire, l'application controller est arrêté, puis un `kubectl scale` porte
le Deployment `web` à cinq réplicas. Trente secondes plus tard, le Service `web` répond
toujours et la dérive n'est pas corrigée, alors que le self-heal est activé.
L'Application affiche pourtant `Synced` et `Healthy`, avec une dernière réconciliation
vieille de trois à quatre minutes. Cette valeur n'est pas un mensonge délibéré : plus
personne n'écrit ce champ.

| Composant arrêté | Ce qui continue | Ce qui s'arrête |
|---|---|---|
| application controller | les applications, l'interface | détection des écarts, synchronisation, self-heal ; les états se figent |
| repo server | les applications | toute comparaison avec Git, donc aussi le self-heal |
| `argocd-server` | la réconciliation automatique | interface, CLI, API, authentification, réception des webhooks Git |
| Redis | tout, le cache se reconstruit | rien de durable |

Les deux premières lignes sont rejouées plus bas. La ligne d'`argocd-server` vient de la
documentation : l'architecture lui attribue l'API, l'authentification et les webhooks,
et le mode core montre que la réconciliation tourne sans lui. La ligne de Redis vient de
la documentation de haute disponibilité, et sa perte est rejouée dans
[[gitops-architecture]].

La panne du repo server est la plus trompeuse. Le contrôleur ne peut plus obtenir les
manifestes, et dans le laboratoire il laisse d'abord l'état affiché inchangé : quarante-cinq
secondes après une dérive, l'Application dit encore `Synced`. Il faut une comparaison
complète pour qu'apparaisse l'état `Unknown`, avec une condition `ComparisonError`. Une
supervision qui ne regarde que `Synced` ne voit donc rien. Les signaux utiles sont l'âge
de `reconciledAt`, les conditions d'erreur des Applications et la disponibilité des Pods
d'Argo CD.

La reprise est simple parce qu'Argo CD est presque sans état. Applications, projets,
dépôts et clusters sont des objets du namespace `argocd`. La commande `argocd admin
export` les sauvegarde, et un Argo CD dont la configuration est elle-même dans Git se
réinstalle par un `apply`, après quoi il resynchronise tout. Pour réduire la fréquence
des pannes, le projet fournit des manifestes de haute disponibilité, qui exigent au moins
trois nœuds.

```diagram
type: blocks
caption: Deux entrées mènent aux droits du contrôleur. Écrire dans un dépôt suivi suffit, sans même toucher à Argo CD.
nodes:
  - {id: git, label: dépôt Git suivi, sub: "écrire, c'est déployer", at: [1, 1], style: store}
  - {id: acces, label: accès à Argo CD, sub: "compte admin, jeton, namespace", at: [1, 2], style: ext}
  - {id: argo, label: application controller, sub: "tous les verbes, toutes les ressources", at: [2, 1], w: 2, style: accent}
  - {id: local, label: cluster local, at: [4, 1]}
  - {id: autres, label: clusters gérés, sub: "jetons dans des Secrets", at: [4, 2]}
edges:
  - git -> argo
  - acces -> argo
  - argo => local
  - argo => autres
```

La compromission se raisonne en rayon d'action. Le ClusterRole par défaut du contrôleur
autorise tout. Pour chaque cluster distant, un Secret du namespace `argocd` contient un
jeton, celui d'un compte `argocd-manager` créé par `argocd cluster add`. Un attaquant qui
lit ces Secrets n'a plus besoin d'Argo CD. Et il existe un chemin plus court : la
documentation rappelle qu'un accès en écriture à un dépôt suivi permet de déployer une
image malveillante ou de faire supprimer des ressources par le prune. Le dépôt Git fait
donc partie du périmètre de sécurité, au même titre que le cluster.

Les garde-fous se rangent par couche.

| Couche | Garde-fou | Ce qu'il limite |
|---|---|---|
| Git | branches protégées, revue obligatoire, commits signés et vérifiés par le projet | le déploiement par simple écriture dans le dépôt |
| Application | un projet par équipe, projet `default` vidé | la destination et les types d'objets |
| Contrôleur | ClusterRole réduit, synchronisation par un compte de service moins privilégié | ce qu'un Argo CD détourné peut écrire |
| Accès | SSO, c'est-à-dire la connexion par le fournisseur d'identité de l'entreprise, compte `admin` désactivé, jetons de projet à durée limitée | qui peut demander une synchronisation |
| Réseau et hébergement | NetworkPolicies, cluster dédié à Argo CD | l'accès à Redis, au repo server et aux Secrets |
| Topologie | plusieurs instances, ou agents qui gardent les identifiants dans chaque cluster | le nombre de clusters perdus d'un coup |

## Vérifie-le toi-même

Cette section réutilise Argo CD et l'Application `web`, qui porte `selfHeal` depuis
[[gitops-auto-sync]]. Fais ces manipulations sur ton propre Argo CD de laboratoire. Arrête
le contrôleur, puis provoque une dérive.

```bash
kubectl -n argocd scale statefulset argocd-application-controller --replicas=0
kubectl -n argocd wait --for=delete pod/argocd-application-controller-0 --timeout=60s
kubectl -n demo-gitops-web scale deployment web --replicas=5
sleep 30
kubectl -n demo-gitops-web get deployment web
```

- `scale statefulset ... --replicas=0` : arrête le contrôleur en ramenant son StatefulSet
  à zéro Pod.
- `--for=delete` : attend que le Pod ait disparu.
- `--timeout=60s` : abandonne après une minute.
- `--replicas=5` : cinq Pods, alors que Git en demande trois.
- `sleep 30` : laisse à une correction le temps de se produire, si elle devait venir.

```console
statefulset.apps/argocd-application-controller scaled
pod/argocd-application-controller-0 condition met
deployment.apps/web scaled
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    5/5     5            5           38m
```

La dérive reste. Prédis ce qu'Argo CD affiche pour cette Application, puis vérifie que
le Service répond et lis l'état enregistré.

```bash
kubectl -n demo-gitops-web exec deployment/web -- wget -qO- http://web/hostname; echo
kubectl -n argocd get application web -o jsonpath='{.status.sync.status}{" "}{.status.health.status}{" reconciledAt="}{.status.reconciledAt}{"\n"}'
date -u +%FT%TZ
```

- `exec deployment/web --` : lance la commande dans un Pod du Deployment.
- `wget -qO-` : `-q` rend `wget` silencieux, `-O-` écrit la réponse sur la sortie standard.
- `echo` : ajoute un retour à la ligne après la réponse.
- `-o jsonpath='...'` : affiche le sync status, le health status et l'heure de la
  dernière réconciliation.
- `date -u +%FT%TZ` : affiche l'heure courante en UTC, au même format.

```console
web-ff6645ff4-zr79m
Synced Healthy reconciledAt=2026-11-27T22:00:22Z
2026-11-27T22:04:27Z
```

Le Service répond, et l'Application se dit `Synced` alors que le cluster a cinq réplicas
pour trois dans Git. L'état date de quatre minutes : la dernière réconciliation complète
a eu lieu avant l'arrêt, et ces réconciliations ne reviennent que toutes les trois
minutes environ. Un autre essai a donné trois minutes. Relance le contrôleur.

```bash
kubectl -n argocd scale statefulset argocd-application-controller --replicas=1
kubectl -n argocd rollout status statefulset/argocd-application-controller
sleep 20
kubectl -n demo-gitops-web get deployment web
kubectl -n argocd get application web -o jsonpath='{.status.sync.status}{" "}{.status.health.status}{" reconciledAt="}{.status.reconciledAt}{"\n"}'
```

- `rollout status` : attend que le Pod du contrôleur soit prêt.
- `sleep 20` : laisse le contrôleur reconstruire son cache et comparer.

```console
statefulset.apps/argocd-application-controller scaled
Waiting for 1 pods to be ready...
partitioned roll out complete: 1 new pods have been updated...
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    3/3     3            3           38m
Synced Healthy reconciledAt=2026-11-27T22:04:29Z
```

Le contrôleur a relu l'état voulu et corrigé la dérive sans qu'on lui dise rien. Arrête
maintenant le repo server et refais la même dérive.

```bash
kubectl -n argocd scale deployment argocd-repo-server --replicas=0
kubectl -n argocd wait --for=delete pod -l app.kubernetes.io/name=argocd-repo-server --timeout=60s
kubectl -n demo-gitops-web scale deployment web --replicas=5
sleep 45
kubectl -n argocd get application web
kubectl -n demo-gitops-web get deployment web
```

- `-l app.kubernetes.io/name=argocd-repo-server` : vise le Pod qui porte ce label.
- `sleep 45` : laisse au contrôleur le temps de plusieurs tentatives.

```console
deployment.apps/argocd-repo-server scaled
pod/argocd-repo-server-966c64566-nb2qp condition met
deployment.apps/web scaled
NAME   SYNC STATUS   HEALTH STATUS
web    Synced        Healthy
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    5/5     5            5           43m
```

Le contrôleur tourne, la dérive n'est pas corrigée, et l'état affiché n'a pas changé.
Demande une comparaison complète.

```bash
kubectl -n argocd annotate application web argocd.argoproj.io/refresh=hard
sleep 45
kubectl -n argocd get application web
kubectl -n argocd get application web -o jsonpath='{range .status.conditions[*]}{.type}{" : "}{.message}{"\n"}{end}'
```

- `annotate ... argocd.argoproj.io/refresh=hard` : demande au contrôleur une comparaison
  qui ignore ses caches.
- `-o jsonpath='{range .status.conditions[*]}...'` : affiche le type et le message de
  chaque condition d'erreur.

```console
application.argoproj.io/web annotated
NAME   SYNC STATUS   HEALTH STATUS
web    Unknown       Healthy
ComparisonError : Failed to load target state: failed to generate manifest for source 1 of 1: rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial tcp 10.96.215.31:8081: i/o timeout"
```

L'erreur nomme le coupable : le port 8081 est celui du repo server. Rétablis-le, force
une comparaison et vérifie le retour à la normale.

```bash
kubectl -n argocd scale deployment argocd-repo-server --replicas=1
kubectl -n argocd rollout status deployment/argocd-repo-server
argocd app get web --refresh > /dev/null
sleep 10
kubectl -n argocd get application web
kubectl -n demo-gitops-web get deployment web
```

- `app get web --refresh` : demande une comparaison immédiate.
- `> /dev/null` : masque la sortie.

```console
deployment.apps/argocd-repo-server scaled
[...]
deployment "argocd-repo-server" successfully rolled out
NAME   SYNC STATUS   HEALTH STATUS
web    Synced        Healthy
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    3/3     3            3           45m
```

Regarde enfin ce qu'un intrus trouverait dans le namespace d'Argo CD.

```bash
kubectl -n argocd get secrets
```

- `-n argocd` : le namespace d'Argo CD.

```console
NAME                          TYPE     DATA   AGE
argocd-initial-admin-secret   Opaque   1      53m
argocd-notifications-secret   Opaque   0      54m
argocd-redis                  Opaque   1      54m
argocd-secret                 Opaque   5      54m
```

`argocd-secret` contient le hash du mot de passe `admin` et la clé qui signe les jetons
de session, `argocd-initial-admin-secret` le mot de passe initial en clair, à supprimer
après le premier changement. Sur une instance qui gère d'autres clusters, la liste
compterait en plus un Secret par cluster, avec son jeton.

Le chapitre se termine ici. Démonte le laboratoire, en commençant par l'Application
racine : tant qu'elle existe, son self-heal recrée l'ApplicationSet dès que tu le
supprimes.

```bash
kubectl -n argocd delete application racine
kubectl -n argocd delete applicationsets --all
sleep 20
kubectl -n argocd delete applications --all
kubectl delete namespace demo-gitops demo-gitops-web demo-gitops-vagues demo-gitops-dev demo-gitops-prod demo-gitops-staging demo-gitops-hpa demo-gitops-a demo-gitops-rollout demo-gitops-git
kubectl delete -n argo-rollouts -f https://github.com/argoproj/argo-rollouts/releases/download/v1.10.2/install.yaml
kubectl delete namespace argo-rollouts
kubectl delete -n argocd -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.3/manifests/install.yaml
kubectl delete namespace argocd
kubectl config set-context --current --namespace=default
rm policy.csv
```

- `delete applicationsets --all` : supprime les ApplicationSet, donc les Applications
  générées et leurs ressources, grâce à leur finalizer.
- `sleep 20` : laisse le contrôleur finir cette suppression en cascade.
- `delete applications --all` : supprime les Applications restantes. Elles n'ont pas de
  finalizer, donc leurs ressources restent, et la suppression des namespaces les emporte.
- `-f` : relit le manifeste d'installation pour supprimer ce qu'il avait créé, CRD
  comprises.
- `set-context --current --namespace=default` : rend à ton contexte son namespace par
  défaut, modifié pour le mode core du CLI.
- `rm policy.csv` : supprime le fichier de politique RBAC écrit dans [[gitops-appproject]].

```console
application.argoproj.io "racine" deleted from argocd namespace
applicationset.argoproj.io "envs" deleted from argocd namespace
application.argoproj.io "a-autre-depot" deleted from argocd namespace
[...]
application.argoproj.io "web" deleted from argocd namespace
namespace "demo-gitops" deleted
[...]
customresourcedefinition.apiextensions.k8s.io "rollouts.argoproj.io" deleted
[...]
namespace "argo-rollouts" deleted
customresourcedefinition.apiextensions.k8s.io "applications.argoproj.io" deleted
customresourcedefinition.apiextensions.k8s.io "applicationsets.argoproj.io" deleted
customresourcedefinition.apiextensions.k8s.io "appprojects.argoproj.io" deleted
[...]
namespace "argocd" deleted
Context "kind-kubebank" modified.
```

La sortie est raccourcie : chaque `[...]` remplace des lignes de suppression, et kubectl
affiche aussi, avant les objets de portée cluster, des avertissements
`Warning: deleting cluster-scoped resources, not scoped to the provided namespace`. Les
deux binaires installés pendant le chapitre restent sur ta machine ;
`sudo rm /usr/local/bin/argocd /usr/local/bin/kubectl-argo-rollouts` les retire.

## Idée reçue

« Avec le GitOps en pull, il n'y a plus de secret d'accès au cluster à voler. » Le pull
retire le kubeconfig de la CI et le déplace dans l'agent. Un Argo CD central détient un
jeton pour chaque cluster géré, et son contrôleur local a tous les droits. La surface a
changé de place et s'est concentrée. Elle est plus facile à protéger, puisqu'elle tient
en un seul endroit, et plus coûteuse à perdre.

## Relances probables

- **Comment restaures-tu un Argo CD détruit ?** Je réinstalle la même version, puis je
  réapplique sa configuration et ses Applications depuis Git, ou depuis un fichier produit
  par `argocd admin export`. Les Applications se resynchronisent, et rien n'est redéployé
  si le cluster est déjà conforme.
- **Un attaquant a poussé un commit malveillant : que fais-tu ?** Je coupe la
  synchronisation automatique des Applications touchées, je reviens au dernier commit sûr
  par un revert, puis je traite la cause : droits sur le dépôt, protection de branche,
  vérification des signatures dans le projet.
- **Faut-il laisser `prune` et `selfHeal` en production ?** Ils rendent le cluster conforme
  à Git, donc ils amplifient aussi un Git faux. Je les garde, avec des protections sur le
  dépôt, et je pose `Prune=false` sur les objets dont la perte serait irréversible. Le
  détail est dans [[gitops-auto-sync]].
- **Une instance centrale ou une par cluster ?** L'instance centrale simplifie
  l'exploitation et agrandit le rayon d'action d'une panne ou d'une intrusion. L'arbitrage
  complet est dans [[gitops-multi-cluster]].

## Ce qui distingue une réponse senior

Une réponse senior donne des délais et des signaux. Elle dit que la panne d'Argo CD ne
se voit pas dans le trafic, donc qu'elle se détecte par des alertes dédiées : Pods du
contrôleur indisponibles, Applications en `ComparisonError`, réconciliation trop
ancienne. Elle sait qu'un état `Synced` affiché ne prouve rien quand le contrôleur ou le
repo server est arrêté. Elle traite le dépôt Git comme un système de production, avec
ses propres contrôles d'accès. Elle distingue enfin ce qui se reconstruit, à savoir
toute la configuration d'Argo CD, de ce qui se révoque après une intrusion : les jetons
des clusters gérés, les identifiants des dépôts, la clé de signature des sessions et le
mot de passe `admin`.

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/high_availability/ — High Availability : Argo CD est en grande partie sans état, ses données sont des objets Kubernetes, Redis est un cache jetable, et les manifestes de haute disponibilité exigent au moins trois nœuds.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/disaster_recovery/ — Disaster Recovery : `argocd admin export` et `argocd admin import` sauvegardent et restaurent toutes les données d'Argo CD.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/declarative-setup/#manage-argo-cd-using-argo-cd — Declarative Setup, section « Manage Argo CD Using Argo CD » : toute la configuration est faite de manifestes, donc Argo CD peut se gérer lui-même.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/architecture/ — Architectural Overview : l'API server reçoit les webhooks Git et porte l'authentification, le repo server produit les manifestes, le contrôleur compare et applique.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/core/ — Argo CD Core : une installation sans API server ni interface réconcilie quand même les Applications, ce qui montre que la réconciliation ne dépend pas d'`argocd-server`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#cluster-rbac — Security, section « Cluster RBAC » : le rôle de niveau cluster-admin par défaut, et la possibilité de restreindre les droits d'écriture.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#external-cluster-credentials — Security, section « External Cluster Credentials » : le jeton du compte `argocd-manager` de chaque cluster géré est conservé dans un Secret, et la façon de le révoquer.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#unauthorized-deployments — Security, section « Unauthorized Deployments » : un accès en écriture à un dépôt suivi permet de déployer des images malveillantes ou de faire supprimer des ressources par le prune.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#authentication — Security, section « Authentication » : le hash du mot de passe `admin` est dans `argocd-secret`, et les jetons de projet ont une durée et une révocation.
- #link https://argo-cd.readthedocs.io/en/release-3.6/getting_started/#4-log-in-using-the-cli — Getting Started, section « Log in Using The CLI » : le mot de passe initial est stocké en clair dans `argocd-initial-admin-secret`, à supprimer après l'avoir changé.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/argocd-secret-yaml/ — argocd-secret.yaml : le hash bcrypt du mot de passe `admin` et la clé `server.secretkey` qui signe les jetons.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/source-integrity/ — Source Integrity : un projet peut refuser de synchroniser des commits Git non signés.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/app-sync-using-impersonation/ — Application Sync using impersonation : synchroniser avec un compte de service moins privilégié que le control plane, en bêta.
- #link https://argo-cd.readthedocs.io/en/release-3.6/faq/#how-to-disable-admin-user — FAQ, section « How to disable admin user? » : désactiver le compte `admin` par `admin.enabled: "false"` dans `argocd-cm`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/secret-management/#mitigating-risks-of-secret-injection-plugins — Secret Management, section « Mitigating Risks of Secret-Injection Plugins » : protéger Redis et le repo server par des NetworkPolicies, et envisager un cluster réservé à Argo CD.
