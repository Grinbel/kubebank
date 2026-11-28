---
id: gitops-application-etats
titre: "Que décrit un objet Application d'Argo CD, et que signifient Synced, OutOfSync, Healthy et Degraded ?"
niveau: 2
tags: [argocd, application, sync, health]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu lis correctement les deux voyants d'Argo CD, que beaucoup confondent.
La réponse qui inquiète est « Synced veut dire que l'application fonctionne ». La bonne
réponse sépare deux questions indépendantes : le cluster est-il conforme à Git, et ce qui
tourne est-il en bonne santé.

## Réponse en 30 secondes

Une Application est une ressource personnalisée, un type d'objet qu'Argo CD ajoute à l'API
de Kubernetes, qui relie une source à une destination :
un dépôt, une révision et un chemin d'un côté, un cluster et un namespace de l'autre, avec
un projet et une politique de synchronisation. Argo CD lui attribue deux états
indépendants. Le sync status compare les manifestes de Git aux objets du cluster :
`Synced` s'ils sont identiques, `OutOfSync` sinon. Le health status ne regarde que les
objets du cluster : `Healthy`, `Progressing` pendant un déploiement, `Degraded` en cas
d'échec, `Missing` si l'objet n'existe pas. Les quatre combinaisons existent. Une
application `Synced` et `Degraded` signifie qu'Argo CD a fidèlement appliqué un Git qui
contient une erreur.

## Comprendre

Dans le laboratoire, l'Application `web` suit le dossier `web` d'un dépôt Git hébergé dans
le cluster. Tu y pousses un commit qui remplace l'image par une version qui n'existe pas,
puis tu synchronises. Trente secondes plus tard, Argo CD affiche `Synced` et `Degraded`.
Les deux mots sont vrais en même temps, parce qu'ils ne répondent pas à la même question.

```diagram
type: blocks
caption: Le sync status naît d'une comparaison entre Git et le cluster. Le health status ne lit que le cluster, il ignore Git.
nodes:
  - {id: git, label: Git, sub: "état voulu, un commit", at: [1, 1], style: store}
  - {id: sync, label: sync status, sub: "Synced ou OutOfSync", at: [2, 1], style: accent}
  - {id: live, label: objets du cluster, sub: "état réel", at: [3, 1]}
  - {id: health, label: health status, sub: "Healthy, Degraded…", at: [3, 2]}
edges:
  - git -> sync: manifestes
  - live -> sync: objets
  - live -> health: status
```

Le sync status est le résultat d'un diff. L'application controller demande les manifestes
du commit suivi, lit les objets correspondants dans le cluster et compare. S'il reste une
différence, l'Application est `OutOfSync`, que la différence vienne d'un commit pas encore
appliqué ou d'une modification faite à la main dans le cluster. Une synchronisation, ou
sync, est l'opération qui applique les manifestes pour ramener l'écart à zéro.

Le health status vient d'une autre source. Pour chaque type d'objet connu, Argo CD possède
une règle qui lit le champ `status` de l'objet. Un Deployment est `Healthy` quand tous ses
réplicas sont à jour, `Progressing` pendant un rollout, et `Degraded` quand le rollout
dépasse son délai `progressDeadlineSeconds`. La santé de l'Application est la pire santé
de ses ressources directes, dans cet ordre du meilleur au pire : `Healthy`, `Suspended`,
`Progressing`, `Missing`, `Degraded`, `Unknown`.

Le laboratoire produit ces combinaisons l'une après l'autre.

| Moment | Sync | Health | Ce que cela veut dire |
|---|---|---|---|
| Application créée, rien de déployé | `OutOfSync` | `Missing` | Git décrit des objets absents du cluster |
| juste après la synchronisation | `Synced` | `Progressing` | les objets sont conformes, les Pods démarrent |
| Pods prêts | `Synced` | `Healthy` | conforme et en bonne santé |
| `kubectl scale` à la main | `OutOfSync` | `Healthy` | une dérive, qui fonctionne très bien |
| image inexistante synchronisée | `Synced` | `Degraded` | conforme à un Git qui contient une erreur |

Un troisième état complète les deux premiers : la phase de la dernière opération,
`Succeeded` ou `Failed`. Elle dit si l'`apply` a été accepté par l'API server, rien de
plus. Dans la dernière ligne du tableau, l'opération est `Succeeded`, parce que Kubernetes
accepte sans difficulté un Deployment dont l'image n'existe pas.

L'Application ne déploie rien tant que personne ne demande une synchronisation, sauf si sa
politique est automatique, ce que détaille [[gitops-auto-sync]].

## Vérifie-le toi-même

Cette section réutilise Argo CD installé dans [[gitops-principes]]. Elle crée le dépôt Git
du chapitre. Installe d'abord le CLI `argocd` dans la même version que le serveur, la
v3.6.3. Le binaire est publié avec chaque version sur la page des releases GitHub du
projet ; sur Linux x86-64, la page d'installation du CLI donne cette commande.

```bash
curl -sSL -o argocd-linux-amd64 https://github.com/argoproj/argo-cd/releases/download/v3.6.3/argocd-linux-amd64
sudo install -m 555 argocd-linux-amd64 /usr/local/bin/argocd
```

- `-sSL` : `-s` masque la progression, `-S` affiche quand même une erreur, `-L` suit la
  redirection de GitHub vers le fichier.
- `-o argocd-linux-amd64` : le nom du fichier écrit.
- `install -m 555` : copie le binaire dans `/usr/local/bin/argocd` avec les droits de
  lecture et d'exécution pour tous.

Le fichier téléchargé ne sert plus une fois copié : `rm argocd-linux-amd64` l'efface.

Configure-le ensuite en mode core : il parle alors directement à l'API de Kubernetes avec
ton kubeconfig.

```bash
kubectl config set-context --current --namespace=argocd
argocd login --core
```

- `set-context --current --namespace=argocd` : fait du namespace `argocd` le namespace par
  défaut de ton contexte, ce que le mode core exige.
- `--core` : le CLI n'utilise pas `argocd-server` et n'a donc besoin d'aucun mot de passe.

Crée maintenant un serveur Git dans le cluster. Le Pod utilise l'image d'Argo CD, qui
contient `git`. Il crée un dépôt nu `demo.git`, un clone de travail dans `/srv/work`, et un
script `/srv/publier` qui fait le commit et le push.

```bash
kubectl create namespace demo-gitops-git
kubectl apply -n demo-gitops-git -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: depot
spec:
  replicas: 1
  selector:
    matchLabels: {app: depot}
  template:
    metadata:
      labels: {app: depot}
    spec:
      containers:
      - name: depot
        image: quay.io/argoproj/argocd:v3.6.3
        workingDir: /srv
        command: ["sh", "-c"]
        args:
        - |
          git config --global user.name demo
          git config --global user.email demo@kubebank.example
          git init -q --bare -b main /srv/demo.git
          git clone -q /srv/demo.git /srv/work
          cat > /srv/publier <<'FIN'
          #!/bin/sh
          cd /srv/work && git add -A && git commit -q -m "$1" && git push -q origin HEAD:main
          git log --oneline -1
          FIN
          chmod +x /srv/publier
          exec git daemon --base-path=/srv --export-all --reuseaddr
        ports:
        - containerPort: 9418
        volumeMounts:
        - {name: data, mountPath: /srv}
      volumes:
      - name: data
        emptyDir: {}
---
apiVersion: v1
kind: Service
metadata:
  name: depot
spec:
  selector: {app: depot}
  ports:
  - port: 9418
EOF
kubectl -n demo-gitops-git rollout status deployment/depot
```

- `-n demo-gitops-git` : le namespace du serveur Git.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `rollout status` : attend que le Pod du dépôt soit disponible.

Le conteneur prépare tout au démarrage, et ces commandes `git` tournent dans le Pod, pas
sur ta machine.

- `git config --global user.name` et `user.email` : l'auteur inscrit dans les commits.
- `git init -q --bare -b main /srv/demo.git` : crée un dépôt nu, sans fichiers de travail,
  dont la branche initiale est `main` ; `-q` rend la commande silencieuse.
- `git clone -q /srv/demo.git /srv/work` : le clone dans lequel tu écris les manifestes.
- Le script `/srv/publier` reçoit le message du commit en premier argument, `$1`. Il se
  place dans le clone, indexe tous les fichiers avec `git add -A`, fait le commit avec
  `git commit -q -m "$1"`, l'envoie sur la branche `main` du dépôt nu avec
  `git push -q origin HEAD:main`, puis affiche le commit créé avec `git log --oneline -1`.
- `git daemon` : sert les dépôts en lecture sur le port 9418 ; `--base-path=/srv` fait
  correspondre l'adresse `git://depot.demo-gitops-git/demo.git` au dossier
  `/srv/demo.git`, `--export-all` publie les dépôts sans fichier de permission, et
  `--reuseaddr` permet de rouvrir le port aussitôt après un redémarrage.

Le dépôt vit dans un volume `emptyDir` : il disparaît si le Pod est recréé, ce qui suffit
pour un laboratoire. Pousse la première version de l'application.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'mkdir -p work/web && cat > work/web/web.yaml && /srv/publier "web : première version"' <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  progressDeadlineSeconds: 20
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        ports:
        - containerPort: 8080
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
  - port: 80
    targetPort: 8080
EOF
```

- `exec -i` : exécute une commande dans le Pod en lui transmettant l'entrée standard.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `sh -c '...'` : la commande écrit le fichier reçu dans le clone, puis appelle le script
  de publication avec le message du commit.
- `mkdir -p work/web` : crée le dossier `web` du clone, sans erreur s'il existe déjà.

```console
ed6e904 web : première version
```

Déclare l'Application, sans synchronisation automatique, puis lis ses deux états.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: web
  namespace: argocd
spec:
  project: default
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: web
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-web
  syncPolicy:
    syncOptions:
    - CreateNamespace=true
EOF
sleep 5
kubectl -n argocd get application web
```

- `sleep 5` : laisse au contrôleur le temps de faire sa première comparaison.

```console
application.argoproj.io/web created
NAME   SYNC STATUS   HEALTH STATUS
web    OutOfSync     Missing
```

Rien n'est déployé. Lance la synchronisation, puis relis l'état tout de suite et cinq
secondes plus tard.

```bash
argocd app sync web
kubectl -n argocd get application web
sleep 5
kubectl -n argocd get application web
```

- `app sync web` : applique au cluster les manifestes du commit suivi.

```console
[...]
Phase:              Succeeded
Message:            successfully synced (all tasks run)

GROUP  KIND        NAMESPACE        NAME             STATUS     HEALTH   HOOK  MESSAGE
       Namespace                    demo-gitops-web  Running    Synced         namespace/demo-gitops-web created
       Service     demo-gitops-web  web              Synced     Healthy        service/web created
apps   Deployment  demo-gitops-web  web              Synced     Progressing    deployment.apps/web created
NAME   SYNC STATUS   HEALTH STATUS
web    Synced        Progressing
NAME   SYNC STATUS   HEALTH STATUS
web    Synced        Healthy
```

Crée une dérive : change le nombre de réplicas à la main. Prédis lequel des deux états va
changer.

```bash
kubectl -n demo-gitops-web scale deployment web --replicas=5
sleep 10
kubectl -n argocd get application web
argocd app diff web
```

- `--replicas=5` : le nombre de Pods demandé, alors que Git en demande deux.
- `app diff web` : affiche la différence entre l'état réel, à gauche, et Git, à droite.

```console
deployment.apps/web scaled
NAME   SYNC STATUS   HEALTH STATUS
web    OutOfSync     Healthy

===== apps/Deployment demo-gitops-web/web ======
108c108
<   replicas: 5
---
>   replicas: 2
```

Seul le sync status a changé : cinq Pods en bonne santé restent une dérive. Pousse
maintenant une image qui n'existe pas, synchronise, et regarde après trente secondes.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/agnhost:2.53/agnhost:0.0/" work/web/web.yaml && /srv/publier "web : image 0.0"'
argocd app sync web
sleep 30
kubectl -n argocd get application web -o jsonpath='{.status.sync.status}{" "}{.status.health.status}{" "}{.status.operationState.phase}{"\n"}'
kubectl -n demo-gitops-web get pods
```

- `sed -i "s/.../.../"` : remplace le tag de l'image dans le fichier du clone.
- `-o jsonpath='...'` : affiche le sync status, le health status et la phase de la dernière
  opération, séparés par des espaces.

```console
8044d2e web : image 0.0
[...]
Sync Status:        Synced to main (8044d2e)
Health Status:      Progressing
[...]
Synced Degraded Succeeded
NAME                   READY   STATUS         RESTARTS   AGE
web-758ffbdbcd-c9t9d   0/1     ErrImagePull   0          30s
web-ff6645ff4-5sl6b    1/1     Running        0          48s
web-ff6645ff4-zdhn9    1/1     Running        0          58s
```

`Synced`, `Degraded`, `Succeeded` : le cluster est conforme à Git, l'opération a réussi,
et l'application est cassée. La synchronisation a aussi ramené les réplicas à deux. Répare
par un commit, synchronise et attends la bonne santé.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/agnhost:0.0/agnhost:2.53/" work/web/web.yaml && /srv/publier "web : retour à l image 2.53"'
argocd app sync web > /dev/null
argocd app wait web --health --timeout 120
kubectl -n argocd get application web
```

- `> /dev/null` : masque le compte rendu de la synchronisation, déjà vu plus haut.
- `app wait web --health` : attend que l'Application soit `Healthy`.
- `--timeout 120` : abandonne après 120 secondes.

```console
aff05f0 web : retour à l image 2.53
[...]
GROUP  KIND        NAMESPACE        NAME  STATUS  HEALTH   HOOK  MESSAGE
       Service     demo-gitops-web  web   Synced  Healthy        service/web unchanged
apps   Deployment  demo-gitops-web  web   Synced  Healthy        deployment.apps/web configured
NAME   SYNC STATUS   HEALTH STATUS
web    Synced        Healthy
```

Garde le serveur Git, le CLI configuré et l'Application `web` : les questions suivantes du
chapitre s'en servent, et [[gitops-panne-compromission]] démonte l'ensemble.

## Idée reçue

« Si Argo CD affiche Synced, le déploiement a réussi. » `Synced` dit que les objets du
cluster sont identiques aux manifestes de Git. Si le manifeste contient une image
introuvable, une sonde fausse ou une variable manquante, le cluster reproduit l'erreur à
l'identique et reste `Synced`. Un pipeline qui veut savoir si la livraison a réussi doit
attendre les deux états, par exemple avec `argocd app wait --sync --health`.

## Relances probables

- **D'où vient le health d'une ressource personnalisée ?** D'un script Lua, livré avec Argo
  CD pour les CRD courantes ou ajouté dans la ConfigMap `argocd-cm`. Sans script, Argo CD
  ne peut pas juger de façon fiable la santé de l'objet, parce que chaque CRD range son
  état à sa manière.
- **Pourquoi une Application reste-t-elle `OutOfSync` juste après un sync réussi ?** Parce
  qu'un contrôleur ou un webhook réécrit un champ que Git définit. Le cas du HPA et son
  remède sont dans [[gitops-diff-ignoredifferences]].
- **Un Pod en `CrashLoopBackOff` rend-il toujours l'Application `Degraded` ?** Non. La santé
  d'une ressource se calcule sur elle seule, sans hériter de ses enfants. C'est le
  Deployment qui doit signaler l'échec dans son `status`, ce qu'il fait une fois le délai
  `progressDeadlineSeconds` dépassé.
- **Que met-on dans `targetRevision` en production ?** Une branche suit chaque commit, un
  tag ou un SHA fige la version. Le choix se discute avec la promotion entre
  environnements, dans [[gitops-promotion-flux]].

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/core_concepts/ — Core Concepts : les définitions de Application, target state, live state, sync status, sync et health.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/declarative-setup/#applications — Declarative Setup, section « Applications » : les champs `source`, `destination` et `project` de l'objet Application.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/health/#health-checks — Resource Health, section « Health Checks » : la santé d'une Application est la pire santé de ses ressources directes, et une ressource n'hérite pas de la santé de ses enfants.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/health/#deployment-replicaset-statefulset-daemonset — Resource Health : la règle de santé d'un Deployment, et plus bas les scripts Lua pour les ressources personnalisées.
- #link https://argo-cd.readthedocs.io/en/release-3.6/cli_installation/ — Installation : l'installation du CLI `argocd` sur Linux, macOS et Windows.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/core/#using — Argo CD Core, section « Using » : `argocd login --core`, précédé du passage du contexte courant sur le namespace `argocd`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/commands/argocd_app_diff/ — argocd app diff : la commande compare l'état cible et l'état réel, et sort avec le code 1 quand une différence existe.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-options/#create-namespace — Sync Options, section « Create Namespace » : `CreateNamespace=true` crée le namespace de destination s'il manque.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment — Deployments, section « Failed Deployment » : au-delà de `progressDeadlineSeconds`, le Deployment reçoit la condition `Progressing` à `False` avec la raison `ProgressDeadlineExceeded`.
