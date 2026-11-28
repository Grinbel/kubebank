---
id: gitops-argo-rollouts
titre: "Comment fais-tu une livraison progressive en GitOps, par exemple un canary avec Argo Rollouts ?"
niveau: 4
tags: [argo-rollouts, canary, livraison-progressive]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais limiter l'exposition d'une nouvelle version, et comment
cela s'articule avec un outil qui veut appliquer Git tout de suite. La réponse faible
confond Argo CD et Argo Rollouts, ou croit qu'un rollback réécrit Git. La bonne réponse
sépare les rôles : Argo CD livre l'intention, Argo Rollouts décide du rythme, et Git
reste en avance quand un déploiement est abandonné.

## Réponse en 30 secondes

Le Deployment de Kubernetes ne sait faire qu'une mise à jour progressive continue, sans
palier ni retour automatique. Argo Rollouts ajoute un contrôleur et une ressource
Rollout, qui remplace le Deployment et décrit une stratégie canary ou blue-green. En
canary, la stratégie est une liste d'étapes : fixer un poids, faire une pause, lancer une
analyse de métriques. En GitOps, je change l'image dans Git, Argo CD applique le Rollout
modifié, puis le contrôleur d'Argo Rollouts avance d'étape en étape. Pendant une pause,
Argo CD affiche l'Application `Suspended`. Si le déploiement est abandonné, le
contrôleur ramène le cluster à la version stable sans toucher à Git : l'Application
devient `Degraded`, et on corrige par un nouveau commit.

## Comprendre

Dans le laboratoire, un Rollout `boutique` de quatre réplicas décrit quatre étapes :
25 %, une pause sans durée, 50 %, une pause de vingt secondes. Un commit fait passer la
version de `v1` à `v2`. Vingt secondes plus tard, un seul Pod `v2` tourne à côté de trois
Pods `v1`, le Rollout attend, et sur cent requêtes envoyées au Service, une vingtaine
arrivent sur la nouvelle version : vingt-trois lors d'un essai, dix-sept lors d'un autre.

```diagram
type: sequence
caption: Argo CD applique le Rollout une seule fois. C'est le contrôleur d'Argo Rollouts qui fait avancer les étapes, et la santé remonte vers l'Application.
actors: [Git, Argo CD, Argo Rollouts, Pods]
steps:
  - "Git -> Argo CD: commit : version v2"
  - "Argo CD -> Argo Rollouts: apply du Rollout modifié"
  - "Argo Rollouts => Pods: setWeight 25 : 1 Pod v2, 3 Pods v1"
  - "note Argo Rollouts: pause sans durée"
  - "note Argo CD: Synced, Suspended"
  - "== promote =="
  - "Argo Rollouts -> Pods: setWeight 50 : 2 Pods v2, 2 Pods v1"
  - "note Argo Rollouts: pause de 20 s"
  - "Argo Rollouts -> Pods: 4 Pods v2, plus aucun v1"
  - "note Argo CD: Synced, Healthy"
```

Un Rollout a le même modèle de Pod qu'un Deployment et gère lui aussi des ReplicaSets.
La différence est dans `spec.strategy`. Quand le modèle de Pod change, le contrôleur
crée un nouveau ReplicaSet et parcourt les étapes. Le ReplicaSet de l'ancienne version
est dit stable, celui de la nouvelle est le canary. À la fin des étapes, le canary
devient le nouveau stable.

Le poids demande une précision. Sans outil de routage du trafic, Argo Rollouts
l'approche par le nombre de Pods : 25 % de quatre réplicas donnent un Pod canary et
trois Pods stables, et le Service ordinaire répartit les connexions entre les quatre. La
finesse est donc limitée par le nombre de réplicas, et la part de trafic reçue n'est
qu'une moyenne. Avec un service mesh, une couche de proxys qui achemine le trafic entre
les services, ou un contrôleur d'Ingress pris en charge, le
contrôleur règle le poids dans la couche réseau, et le pourcentage devient exact et
indépendant du nombre de Pods.

Argo CD et Argo Rollouts ne se connaissent que par l'objet Rollout. Argo CD possède une
règle de santé pour ce type : un Rollout en pause rend l'Application `Suspended`, un
Rollout abandonné la rend `Degraded`. Argo Rollouts, lui, ignore tout de Git. Quand un
déploiement est abandonné, il remet le poids à zéro et garde la version stable, mais
l'objet Rollout du cluster décrit toujours la nouvelle version, exactement comme Git.
L'Application est donc `Synced` et `Degraded`, et Argo CD n'a rien à corriger. Le retour
à un état sain passe par un commit, qui rétablit l'ancienne version ou en livre une
nouvelle.

Enfin, la stratégie ne s'applique pas à la première création : le contrôleur monte
directement tous les réplicas, puisqu'il n'existe aucune version stable à protéger.

## Vérifie-le toi-même

Cette section réutilise Argo CD, le CLI et le dépôt de [[gitops-application-etats]].
Installe le contrôleur Argo Rollouts v1.10.2. Les commandes `kubectl argo rollouts`
demandent en plus le plugin `kubectl-argo-rollouts` de la même version dans ton `PATH`.
Il est publié avec chaque version sur la page des releases GitHub du projet ; sur Linux
x86-64 :

```bash
curl -sSL -o kubectl-argo-rollouts https://github.com/argoproj/argo-rollouts/releases/download/v1.10.2/kubectl-argo-rollouts-linux-amd64
sudo install -m 555 kubectl-argo-rollouts /usr/local/bin/kubectl-argo-rollouts
```

- `-sSL` : `-s` masque la progression, `-S` affiche quand même une erreur, `-L` suit la
  redirection de GitHub vers le fichier.
- `-o kubectl-argo-rollouts` : le nom du fichier écrit. `kubectl` trouve un plugin à son
  nom, `kubectl-` suivi du nom de la sous-commande.
- `install -m 555` : copie le binaire dans `/usr/local/bin` avec les droits de lecture et
  d'exécution pour tous.

Le fichier téléchargé ne sert plus une fois copié : `rm kubectl-argo-rollouts` l'efface.

Installe ensuite le contrôleur.

```bash
kubectl create namespace argo-rollouts
kubectl apply -n argo-rollouts --server-side -f https://github.com/argoproj/argo-rollouts/releases/download/v1.10.2/install.yaml
kubectl -n argo-rollouts rollout status deployment/argo-rollouts
```

- `-n argo-rollouts` : le namespace attendu par le manifeste officiel.
- `--server-side` : nécessaire avec cette version, bien que la page d'installation
  d'Argo Rollouts ne l'indique pas. Sans cette option, les CRD `analysisruns` et
  `rollouts` sont refusées sur le laboratoire, avec l'erreur
  `metadata.annotations: Too long: may not be more than 262144 bytes`, parce qu'un
  `apply` classique recopie tout l'objet dans une annotation.
- `-f` : l'adresse du manifeste de la version 1.10.2.
- `rollout status` : attend que le contrôleur soit disponible.

```console
namespace/argo-rollouts created
customresourcedefinition.apiextensions.k8s.io/analysisruns.argoproj.io serverside-applied
[...]
customresourcedefinition.apiextensions.k8s.io/rollouts.argoproj.io serverside-applied
[...]
deployment.apps/argo-rollouts serverside-applied
Waiting for deployment "argo-rollouts" rollout to finish: 0 of 1 updated replicas are available...
deployment "argo-rollouts" successfully rolled out
```

Pousse la version `v1` du Rollout. La variable d'environnement `VERSION` sert à changer
le modèle de Pod sans changer d'image.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'mkdir -p work/rollout && cat > work/rollout/tout.yaml && /srv/publier "rollout : boutique v1"' <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Rollout
metadata:
  name: boutique
spec:
  replicas: 4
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
        env:
        - name: VERSION
          value: v1
  strategy:
    canary:
      steps:
      - setWeight: 25
      - pause: {}
      - setWeight: 50
      - pause: {duration: 20s}
---
apiVersion: v1
kind: Service
metadata:
  name: boutique
spec:
  selector: {app: boutique}
  ports:
  - port: 80
    targetPort: 8080
EOF
```

- `exec -i` : transmet l'entrée standard, ici les manifestes, à la commande du Pod.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `sh -c '...'` : écrit le fichier dans le clone puis publie le commit.
- `mkdir -p work/rollout` : crée le dossier, sans erreur s'il existe déjà.

```console
ef9d2b3 rollout : boutique v1
```

Crée l'Application en synchronisation automatique et attends qu'elle soit saine.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: canari
  namespace: argocd
spec:
  project: default
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: rollout
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-rollout
  syncPolicy:
    automated: {}
    syncOptions:
    - CreateNamespace=true
EOF
argocd app wait canari --sync --health --timeout 120 > /dev/null
kubectl argo rollouts get rollout boutique -n demo-gitops-rollout --no-color
```

- `-f -` : lit le manifeste sur l'entrée standard.
- `app wait canari --sync --health` : attend que l'Application soit `Synced` et `Healthy`.
- `--timeout 120` : abandonne après 120 secondes.
- `> /dev/null` : masque la sortie.
- `get rollout boutique` : affiche l'état du Rollout et l'arbre de ses ReplicaSets.
- `--no-color` : retire les codes de couleur de la sortie.

```console
application.argoproj.io/canari created
Name:            boutique
Namespace:       demo-gitops-rollout
Status:          ✔ Healthy
Strategy:        Canary
  Step:          4/4
  SetWeight:     100
  ActualWeight:  100
[...]
NAME                                  KIND        STATUS     AGE  INFO
⟳ boutique                            Rollout     ✔ Healthy  1s   
└──# revision:1                                                   
   └──⧉ boutique-6776b6db65           ReplicaSet  ✔ Healthy  1s   stable
      ├──□ boutique-6776b6db65-7wkrc  Pod         ✔ Running  1s   ready:1/1
      ├──□ boutique-6776b6db65-k5jht  Pod         ✔ Running  1s   ready:1/1
      ├──□ boutique-6776b6db65-n2hs6  Pod         ✔ Running  1s   ready:1/1
      └──□ boutique-6776b6db65-wl6q9  Pod         ✔ Running  1s   ready:1/1
```

Quatre Pods d'un coup, à l'étape 4/4 : la première création ne suit pas les étapes.
Livre maintenant `v2` par un commit. Prédis le nombre de Pods de chaque version vingt
secondes plus tard, et l'état de santé de l'Application.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/value: v1/value: v2/" work/rollout/tout.yaml && /srv/publier "rollout : boutique v2"'
argocd app get canari --refresh > /dev/null
sleep 20
kubectl argo rollouts get rollout boutique -n demo-gitops-rollout --no-color
kubectl -n argocd get application canari
```

- `sed -i "s/.../.../"` : remplace la valeur de `VERSION` dans le fichier du clone.
- `app get canari --refresh` : demande une comparaison immédiate avec le dernier commit.
- `sleep 20` : laisse le canary démarrer.

```console
b739e7c rollout : boutique v2
Name:            boutique
Namespace:       demo-gitops-rollout
Status:          ॥ Paused
Message:         CanaryPauseStep
Strategy:        Canary
  Step:          1/4
  SetWeight:     25
  ActualWeight:  25
[...]
NAME                                  KIND        STATUS     AGE  INFO
⟳ boutique                            Rollout     ॥ Paused   27s  
├──# revision:2                                                   
│  └──⧉ boutique-7d56b958b4           ReplicaSet  ✔ Healthy  20s  canary
│     └──□ boutique-7d56b958b4-vbh5r  Pod         ✔ Running  20s  ready:1/1
└──# revision:1                                                   
   └──⧉ boutique-6776b6db65           ReplicaSet  ✔ Healthy  27s  stable
      ├──□ boutique-6776b6db65-7wkrc  Pod         ✔ Running  27s  ready:1/1
      ├──□ boutique-6776b6db65-k5jht  Pod         ✔ Running  27s  ready:1/1
      └──□ boutique-6776b6db65-wl6q9  Pod         ✔ Running  27s  ready:1/1
NAME     SYNC STATUS   HEALTH STATUS
canari   Synced        Suspended
```

Un Pod canary, trois Pods stables, et une Application `Synced` et `Suspended`. Mesure la
part de trafic réelle : envoie cent requêtes au Service et compte les réponses par
ReplicaSet.

```bash
kubectl -n demo-gitops-rollout run client --rm -i --quiet --restart=Never --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- sh -c 'for i in $(seq 100); do wget -qO- http://boutique/hostname; echo; done | cut -d- -f2 | sort | uniq -c'
```

- `run client` : lance un Pod nommé `client`.
- `--rm` : le supprime à la fin ; `-i` : garde sa sortie attachée au terminal.
- `--quiet` : n'affiche pas les messages de `kubectl` lui-même.
- `--restart=Never` : crée un Pod simple, qui ne redémarre pas.
- `--image=...` : l'image agnhost, qui contient un shell et `wget`.
- `--command --` : ce qui suit remplace la commande de l'image.
- `wget -qO-` : `-q` rend `wget` silencieux, `-O-` écrit la réponse sur la sortie standard.
- `cut -d- -f2` : garde le deuxième champ du nom du Pod, séparé par des tirets, soit
  l'identifiant du ReplicaSet.
- `uniq -c` : compte les lignes identiques, que `sort` a regroupées.

```console
     77 6776b6db65
     23 7d56b958b4
```

Vingt-trois réponses sur cent viennent du canary. Un second essai a donné dix-sept : le
poids de 25 % est approché par un Pod sur quatre, et la part réelle varie d'un essai à
l'autre. Autorise la suite, puis regarde dix secondes et cinquante secondes après.

```bash
kubectl argo rollouts promote boutique -n demo-gitops-rollout
sleep 10
kubectl argo rollouts get rollout boutique -n demo-gitops-rollout --no-color | sed -n 3,8p
kubectl -n demo-gitops-rollout get replicasets
sleep 40
kubectl argo rollouts get rollout boutique -n demo-gitops-rollout --no-color
kubectl -n argocd get application canari
```

- `promote boutique` : lève la pause et passe à l'étape suivante.
- `sed -n 3,8p` : n'affiche que les lignes 3 à 8 de la sortie, celles de l'état.

```console
rollout 'boutique' promoted
Status:          ॥ Paused
Message:         CanaryPauseStep
Strategy:        Canary
  Step:          3/4
  SetWeight:     50
  ActualWeight:  50
NAME                  DESIRED   CURRENT   READY   AGE
boutique-6776b6db65   2         2         2       62s
boutique-7d56b958b4   2         2         2       55s
Name:            boutique
Namespace:       demo-gitops-rollout
Status:          ✔ Healthy
Strategy:        Canary
  Step:          4/4
  SetWeight:     100
  ActualWeight:  100
[...]
├──# revision:2                                                       
│  └──⧉ boutique-7d56b958b4           ReplicaSet  ✔ Healthy     96s   stable
[...]
└──# revision:1                                                       
   └──⧉ boutique-6776b6db65           ReplicaSet  • ScaledDown  103s  
NAME     SYNC STATUS   HEALTH STATUS
canari   Synced        Healthy
```

La pause de vingt secondes s'est levée seule, et le ReplicaSet de `v2` est devenu
`stable`. Livre maintenant une version `v3`, et abandonne-la pendant la première pause.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/value: v2/value: v3/" work/rollout/tout.yaml && /srv/publier "rollout : boutique v3"'
argocd app get canari --refresh > /dev/null
sleep 20
kubectl argo rollouts abort boutique -n demo-gitops-rollout
sleep 15
kubectl argo rollouts get rollout boutique -n demo-gitops-rollout --no-color
kubectl -n argocd get application canari
```

- `abort boutique` : abandonne la mise à jour en cours et ramène le poids du canary à zéro.

```console
effa7c8 rollout : boutique v3
rollout 'boutique' aborted
Name:            boutique
Namespace:       demo-gitops-rollout
Status:          ✖ Degraded
Message:         RolloutAborted: Rollout aborted update to revision 3
Strategy:        Canary
  Step:          0/4
  SetWeight:     0
  ActualWeight:  0
[...]
├──# revision:3                                                        
│  └──⧉ boutique-797d6d99b7           ReplicaSet  • ScaledDown  35s    canary
├──# revision:2                                                        
│  └──⧉ boutique-7d56b958b4           ReplicaSet  ✔ Healthy     2m16s  stable
[...]
NAME     SYNC STATUS   HEALTH STATUS
canari   Synced        Degraded
```

Les quatre Pods servent `v2`, Git demande `v3`, et Argo CD affiche `Synced` : l'objet
Rollout du cluster est bien celui de Git. Seule la santé signale l'abandon. Reviens à
`v2` dans Git.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i "s/value: v3/value: v2/" work/rollout/tout.yaml && /srv/publier "rollout : retour à boutique v2"'
argocd app get canari --refresh > /dev/null
sleep 15
kubectl argo rollouts get rollout boutique -n demo-gitops-rollout --no-color | sed -n 1,8p
kubectl -n argocd get application canari
```

- `sed -n 1,8p` : n'affiche que les huit premières lignes de la sortie.

```console
57fc61f rollout : retour à boutique v2
Name:            boutique
Namespace:       demo-gitops-rollout
Status:          ✔ Healthy
Strategy:        Canary
  Step:          4/4
  SetWeight:     100
  ActualWeight:  100
Images:          registry.k8s.io/e2e-test-images/agnhost:2.53 (stable)
NAME     SYNC STATUS   HEALTH STATUS
canari   Synced        Healthy
```

## Idée reçue

« Quand Argo Rollouts fait un rollback, Argo CD le voit comme une dérive et redéploie la
mauvaise version en boucle. » Il n'y a pas de boucle. Argo Rollouts ne modifie pas la
spécification du Rollout, il change seulement la répartition entre ReplicaSets. L'objet
du cluster reste identique à celui de Git, donc Argo CD n'a rien à synchroniser. La
documentation d'Argo Rollouts décrit cette séquence et précise qu'il n'écrit jamais dans
Git.

## Relances probables

- **Comment automatiser la décision de promouvoir ?** Par une analyse : un
  AnalysisTemplate décrit une requête de métrique, par exemple un taux de succès lu dans
  Prometheus, et son seuil. Le Rollout lance un AnalysisRun en arrière-plan ou comme
  étape, et un échec abandonne la mise à jour.
- **Que change un outil de routage du trafic ?** Le poids est appliqué par le mesh ou
  l'Ingress, donc 1 % devient possible avec quatre réplicas. Par défaut, le ReplicaSet
  stable reste alors à pleine capacité pendant la mise à jour, ce qui rend le retour
  immédiat et double temporairement le nombre de Pods.
- **Canary ou blue-green ?** Le blue-green fait tourner la nouvelle version complète à
  côté de l'ancienne, puis bascule le trafic d'un coup. Il fonctionne sans outil de trafic et convient
  aux applications qui ne supportent pas deux versions actives à la fois. Le canary
  limite l'exposition, à condition que deux versions puissent cohabiter.
- **Qui lève la pause dans une chaîne GitOps ?** Une personne, par le plugin ou par une
  action de ressource d'Argo CD, ou une analyse. Dans les deux cas l'action ne passe pas
  par Git, ce qui est un écart assumé au principe exposé dans [[gitops-principes]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre la limite du canary sans routage : avec quatre réplicas, le
plus petit palier est 25 %, et le chiffre mesuré varie d'un essai à l'autre, 23 % puis
17 % ici. Elle sait qu'un abandon laisse Git en avance sur le cluster, donc qu'une
Application `Synced` et `Degraded` après un canary n'est pas une panne d'Argo CD
mais une demande de commit. Elle précise qui a le droit de promouvoir, puisque ce geste
échappe à la revue de code. Elle rappelle enfin que l'analyse automatique ne vaut que
par la métrique choisie : un taux d'erreurs HTTP ne voit pas une régression fonctionnelle.

## Sources

- #link https://argoproj.github.io/argo-rollouts/concepts/ — Argo Rollouts, Concepts : le Rollout comme équivalent d'un Deployment, les stratégies canary et blue-green, et le tableau qui les compare.
- #link https://argoproj.github.io/argo-rollouts/features/canary/ — Canary Deployment Strategy : les étapes `setWeight` et `pause`, la pause sans durée levée par `promote`, et l'approximation du poids par le nombre de Pods en l'absence de routage du trafic.
- #link https://argoproj.github.io/argo-rollouts/FAQ/ — Argo Rollouts, FAQ : l'intégration avec Argo CD par les contrôles de santé, l'absence d'écriture dans Git lors d'un rollback, l'absence de boucle avec Argo CD, et la stratégie non suivie à la première création.
- #link https://argoproj.github.io/argo-rollouts/features/analysis/ — Analysis & Progressive Delivery : AnalysisTemplate, AnalysisRun, analyse en arrière-plan et abandon du Rollout quand l'analyse échoue.
- #link https://argoproj.github.io/argo-rollouts/features/traffic-management/ — Traffic Management : le poids appliqué par un service mesh ou un contrôleur d'Ingress.
- #link https://argoproj.github.io/argo-rollouts/installation/ — Installation : l'installation du contrôleur dans le namespace `argo-rollouts` et celle du plugin kubectl.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy — Deployments, section « Strategy » : les deux seules stratégies d'un Deployment, `Recreate` et `RollingUpdate`.
