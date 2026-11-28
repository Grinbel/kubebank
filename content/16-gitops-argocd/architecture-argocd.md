---
id: gitops-architecture
titre: "De quels composants Argo CD est-il fait, et lequel détient les droits sur le cluster ?"
niveau: 2
tags: [argocd, architecture, controleurs]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui tourne quand tu « installes Argo CD », et donc quoi
regarder quand une synchronisation ne part pas. La réponse faible parle d'« Argo CD » comme
d'un seul programme. La bonne nomme trois composants centraux, dit lequel lit Git, lequel
écrit dans le cluster, et où l'état est conservé.

## Réponse en 30 secondes

Argo CD repose sur trois composants. Le repo server clone les dépôts Git et produit les
manifestes, en exécutant Helm ou Kustomize si besoin. L'application controller est une
boucle de réconciliation : il demande ces manifestes au repo server, les compare à l'état
réel du cluster, et applique la différence quand une synchronisation est demandée. L'API
server d'Argo CD sert l'interface web, le CLI et les appels de la CI, et porte
l'authentification et les droits des utilisateurs. Autour d'eux, Redis sert de cache
jetable, Dex délègue l'authentification, et deux contrôleurs gèrent les ApplicationSet et
les notifications. Argo CD n'a pas de base de données : tout son état vit dans des objets
Kubernetes, donc dans etcd.

## Comprendre

Après l'installation de la version 3.6.3 dans le laboratoire, le namespace `argocd`
contient six Deployments et un StatefulSet. Quand tu as créé l'Application `guestbook`
dans [[gitops-principes]], aucun de ces composants n'a reçu d'ordre : chacun a réagi à
l'objet Application apparu dans l'API de Kubernetes.

```diagram
type: blocks
caption: Le repo server lit Git et rend des manifestes. L'application controller les lui demande, les compare au cluster cible et applique l'écart.
nodes:
  - {id: user, label: "UI, CLI, CI", at: [1, 1], style: ext}
  - {id: server, label: argocd-server, sub: "API, SSO, RBAC", at: [2, 1]}
  - {id: repo, label: repo-server, sub: "clone, Helm, Kustomize", at: [3, 1]}
  - {id: git, label: dépôt Git, at: [4, 1], style: store}
  - {id: redis, label: redis, sub: "cache jetable", at: [2, 2], style: muted}
  - {id: ctrl, label: application-controller, sub: "compare et applique", at: [3, 2], style: accent}
  - {id: api, label: kube-apiserver, sub: "cluster cible", at: [4, 2]}
edges:
  - user -> server
  - server -> repo
  - repo -> git: clone, fetch
  - ctrl -> repo: manifestes
  - ctrl => api: watch, apply
  - ctrl -- redis
  - server -- redis
```

Le repo server est le seul composant qui touche à Git. Il garde un clone local de chaque
dépôt et, pour un dépôt, une révision et un chemin donnés, il renvoie les manifestes
Kubernetes obtenus. Il ne porte aucun droit sur Kubernetes : c'est voulu, parce que c'est
lui qui exécute du code venu du dépôt, comme un chart Helm ou un plugin.

L'application controller est le composant qui agit. Il surveille les objets Application,
demande au repo server l'état voulu, observe l'état réel par des watches sur le cluster
cible, et calcule l'écart. C'est lui qui lance `apply` lors d'une synchronisation et qui
exécute les hooks, ces tâches que le dépôt demande de lancer avant ou après une
synchronisation. Par défaut, son compte de service est lié à un ClusterRole qui autorise
tous les verbes sur toutes les ressources. Il est déployé en StatefulSet parce que, quand
il gère trop de clusters, on augmente son nombre de réplicas et chacun prend en charge une
partie des clusters, ce qu'Argo CD appelle le sharding.

L'API server d'Argo CD, `argocd-server`, ne doit pas être confondu avec celui de
Kubernetes. Il expose une API gRPC et REST à l'interface web, au CLI et aux pipelines. Il
authentifie les utilisateurs, applique le RBAC propre à Argo CD, c'est-à-dire ses droits
par rôle, gère les identifiants des
dépôts et des clusters, et reçoit les webhooks Git. Il est sans état.

| Composant | Rôle | État conservé |
|---|---|---|
| `argocd-redis` | cache des manifestes rendus et de l'arbre des ressources | aucun, reconstruit après une perte |
| `argocd-dex-server` | délègue l'authentification à un fournisseur d'identité | en mémoire |
| `argocd-applicationset-controller` | crée des Applications à partir d'un ApplicationSet | aucun |
| `argocd-notifications-controller` | envoie des notifications sur les changements d'état | aucun |

La conséquence la plus utile en exploitation est la dernière phrase de la réponse courte.
Les Applications, les projets, les dépôts et les clusters enregistrés sont des objets
Kubernetes : des ressources personnalisées, des Secrets et des ConfigMaps du namespace
`argocd`. Sauvegarder Argo CD revient à sauvegarder ces objets, et perdre Redis ne fait
perdre aucune donnée.

## Vérifie-le toi-même

Cette section réutilise l'installation et l'Application `guestbook` de
[[gitops-principes]]. Liste d'abord ce que le manifeste officiel a déployé.

```bash
kubectl -n argocd get deployments,statefulsets
```

- `-n argocd` : le namespace d'Argo CD.

```console
NAME                                               READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/argocd-applicationset-controller   1/1     1            1           6m38s
deployment.apps/argocd-dex-server                  1/1     1            1           6m38s
deployment.apps/argocd-notifications-controller    1/1     1            1           6m38s
deployment.apps/argocd-redis                       1/1     1            1           6m38s
deployment.apps/argocd-repo-server                 1/1     1            1           6m38s
deployment.apps/argocd-server                      1/1     1            1           6m38s

NAME                                             READY   AGE
statefulset.apps/argocd-application-controller   1/1     6m38s
```

Avant de lancer la suite, prédis la réponse : lequel du contrôleur et du repo server a
tous les droits sur le cluster ? Pose la question à l'API server de Kubernetes pour le
compte de service de chacun.

```bash
kubectl auth can-i '*' '*' --all-namespaces --as=system:serviceaccount:argocd:argocd-application-controller
kubectl auth can-i '*' '*' --all-namespaces --as=system:serviceaccount:argocd:argocd-repo-server
```

- `auth can-i '*' '*'` : demande si tous les verbes sont permis sur toutes les ressources.
- `--all-namespaces` : dans tous les namespaces.
- `--as=system:serviceaccount:argocd:...` : pose la question au nom de ce compte de service.

```console
yes
no
```

Le contrôleur est administrateur du cluster, le repo server n'a rien. Regarde ensuite sous
quelle forme Argo CD range son état.

```bash
kubectl api-resources --api-group=argoproj.io
```

- `--api-group=argoproj.io` : ne liste que les types d'objets du groupe d'API d'Argo CD.

```console
NAME              SHORTNAMES         APIVERSION             NAMESPACED   KIND
applications      app,apps           argoproj.io/v1alpha1   true         Application
applicationsets   appset,appsets     argoproj.io/v1alpha1   true         ApplicationSet
appprojects       appproj,appprojs   argoproj.io/v1alpha1   true         AppProject
```

Trois types de ressources personnalisées, enregistrées dans etcd comme tout objet de
Kubernetes. Détruis maintenant le cache : supprime le Pod Redis, attends son remplaçant et
relis l'état de l'Application.

```bash
kubectl -n argocd delete pod -l app.kubernetes.io/name=argocd-redis
kubectl -n argocd rollout status deployment/argocd-redis
kubectl -n argocd get applications
```

- `-l app.kubernetes.io/name=argocd-redis` : vise le Pod qui porte ce label.
- `rollout status` : attend que le Deployment ait de nouveau un Pod disponible.

```console
pod "argocd-redis-86d4d669f7-j2rhw" deleted from argocd namespace
Waiting for deployment "argocd-redis" rollout to finish: 0 of 1 updated replicas are available...
deployment "argocd-redis" successfully rolled out
NAME        SYNC STATUS   HEALTH STATUS
guestbook   Synced        Healthy
web         Synced        Healthy
```

La ligne `web` est l'Application créée dans [[gitops-application-etats]] ; si tu n'as pas
fait cette question, seule `guestbook` apparaît. Le Redis de cette installation n'a pas de
volume persistant, donc son contenu a disparu
avec le Pod. L'Application et son statut sont intacts, parce qu'ils sont dans l'objet
Application et pas dans le cache.

## Idée reçue

« Argo CD stocke ses applications dans Redis, il faut donc sauvegarder Redis. » La
documentation dit l'inverse : Redis n'est qu'un cache jetable, qui se reconstruit sans
interruption de service. Ce qu'il faut sauvegarder, ce sont les objets du namespace
`argocd`, et mieux encore les déclarer eux-mêmes dans Git.

## Relances probables

- **Qu'est-ce qui casse si le repo server tombe ?** Le contrôleur ne peut plus obtenir
  l'état voulu, donc plus aucune comparaison ni synchronisation n'aboutit, mais les
  applications déployées continuent de tourner. Le détail est dans
  [[gitops-panne-compromission]].
- **Comment Argo CD gère-t-il un autre cluster que le sien ?** Le contrôleur utilise des
  identifiants rangés dans un Secret du namespace `argocd` et parle à l'API server
  distant. Les modèles possibles sont comparés dans [[gitops-multi-cluster]].
- **Le CLI passe-t-il toujours par `argocd-server` ?** Non. En mode `--core`, le CLI lance
  sur ta machine un API server local le temps de la commande, qui parle à l'API de
  Kubernetes avec ton kubeconfig. Seul le RBAC de Kubernetes s'applique alors.
- **Où le RBAC d'Argo CD est-il appliqué ?** Dans `argocd-server` seulement. Celui qui peut
  créer une Application avec `kubectl` contourne ce RBAC, et c'est le projet qui le borne
  alors, comme l'explique [[gitops-appproject]].

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/architecture/ — Architectural Overview : le rôle de l'API server, du repository server et de l'application controller.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/high_availability/ — High Availability : toutes les données sont des objets Kubernetes stockés dans etcd, Redis est un cache jetable, et le contrôleur se répartit en shards par ses réplicas.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#cluster-rbac — Security, section « Cluster RBAC » : le rôle de niveau cluster-admin utilisé par défaut, et la possibilité de le réduire.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#git-helm-repositories — Security, section « Git & Helm Repositories » : le repo-server ne porte aucun droit Kubernetes et ne conserve aucun identifiant.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/security/#external-cluster-credentials — Security, section « External Cluster Credentials » : les identifiants des clusters gérés sont conservés dans des Secrets du namespace d'Argo CD.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/applicationset/ — Introduction to ApplicationSet controller : le contrôleur qui produit des Applications, livré avec Argo CD depuis la v2.3.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/core/ — Argo CD Core : le mode `--core` du CLI, qui s'appuie sur le seul RBAC de Kubernetes.
