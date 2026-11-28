---
id: pkg-hooks-tests
titre: "Dans quel ordre Helm crée-t-il les objets, et à quoi servent les hooks et les tests ?"
niveau: 3
tags: [helm, hooks, tests, ordre]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir comment tu fais tourner une migration de base avant qu'une nouvelle
version démarre, et si tu connais les limites de ce mécanisme. La réponse qui l'inquiète
croit que Helm attend qu'une base soit prête avant de créer l'application qui en dépend.

## Réponse en 30 secondes

Helm trie les manifestes d'un chart par type, selon une liste fixe : les Namespaces
au début, puis les ServiceAccounts, Secrets et ConfigMaps, les rôles, les Services, et
enfin les Deployments, StatefulSets, Jobs et Ingress. Cet ordre règle la création, pas la
disponibilité : Helm n'attend pas qu'un objet soit prêt pour créer le suivant. Pour
agir à un moment précis du cycle de vie, on écrit un hook : un objet, souvent un
Job, annoté `helm.sh/hook` avec une valeur comme `pre-upgrade` ou `post-install`. Helm le
crée à ce moment-là, attend qu'un Job ou un Pod se termine, et fait échouer l'opération
s'il échoue. Un test est un hook de type `test`, lancé à la demande par `helm test`. Un
hook ne fait pas partie de la release : `helm uninstall` ne le supprime pas.

## Comprendre

Dans le laboratoire, le chart `web` reçoit un Job `web-migration` annoté `pre-upgrade`,
qui affiche un message puis dort cinq secondes. Tu installes le chart, puis tu changes
l'étiquette de l'image par un upgrade. Les horodatages relevés racontent la suite : le
Job démarre à 21:31:57 et se termine à 21:32:04, et le ReplicaSet de la nouvelle image
est créé à 21:32:04. La nouvelle version n'a démarré qu'une fois la migration finie.

```diagram
type: sequence
caption: Un upgrade avec un hook pre-upgrade. Helm crée le Job, attend sa fin, puis seulement applique les objets de la release.
actors: [helm, kube-apiserver]
steps:
  - "helm => kube-apiserver: crée le Job web-migration (pre-upgrade)"
  - "note kube-apiserver: le Job s'exécute, 7 secondes"
  - "kube-apiserver --> helm: Job terminé avec succès"
  - "helm -> kube-apiserver: applique ServiceAccount, Service, Deployment"
  - "note kube-apiserver: nouveau ReplicaSet, rollout"
  - "helm -> kube-apiserver: hooks post-upgrade, s'il y en a"
  - "== plus tard, à la demande =="
  - "helm -> kube-apiserver: helm test : crée le Pod de test"
```

Sans hook, Helm envoie tous les objets d'une release en une passe, triés par type. La
liste est écrite dans le code de Helm : `Namespace`, `ServiceAccount`, `Secret`,
`ConfigMap`, les volumes, les CRD, les rôles, `Service`, puis les workloads et `Ingress`.
Elle garantit qu'un Deployment trouve son ConfigMap et son ServiceAccount déjà créés. Elle
ne garantit rien de plus : deux Deployments sont créés l'un après l'autre sans attente.
La désinstallation suit une seconde liste, presque inverse : dans le laboratoire, le
Service est supprimé avant le Deployment. Si ton application exige que sa base réponde
avant de démarrer, c'est à elle de réessayer, ou à un init container d'attendre.

Un **hook** sort un objet de cette passe. L'annotation `helm.sh/hook` indique à quel
moment le créer : avant ou après une installation, un upgrade, un rollback ou une
suppression. Pour un hook de type Job ou Pod, Helm attend la fin de l'exécution. Si elle
échoue, l'opération entière échoue, ce qui empêche la nouvelle version de démarrer sur un
schéma non migré. Quand plusieurs hooks partagent le même moment, l'annotation
`helm.sh/hook-weight` les ordonne du plus petit poids au plus grand.

Un hook n'est pas un objet de la release. Il n'apparaît pas dans `helm get manifest` mais
dans `helm get hooks`, il n'est pas mis à jour par la fusion d'un upgrade, et
`helm uninstall` le laisse dans le namespace. Son nettoyage se règle par l'annotation
`helm.sh/hook-delete-policy`. La valeur par défaut, `before-hook-creation`, supprime
l'exemplaire précédent juste avant d'en créer un nouveau : c'est nécessaire, parce qu'un
Job terminé ne peut pas être relancé et que son nom est déjà pris. `hook-succeeded` le
supprime dès qu'il a réussi, au prix de ses journaux.

Un test est un hook dont l'annotation vaut `test`. Helm ne le lance jamais de lui-même :
`helm test` crée l'objet, attend la fin du conteneur et rapporte `Succeeded` si son code
de sortie est zéro. Le chart d'exemple en fournit un, qui interroge le Service avec
`wget`. C'est un contrôle de fumée à enchaîner après un déploiement, pas une suite de
tests d'intégration.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Prépare le chart et ajoute-lui un Job de
migration annoté comme hook.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
cat > web/templates/migration-job.yaml <<'EOF'
apiVersion: batch/v1
kind: Job
metadata:
  name: {{ include "web.fullname" . }}-migration
  annotations:
    "helm.sh/hook": pre-upgrade
    "helm.sh/hook-weight": "0"
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migration
          image: registry.k8s.io/e2e-test-images/busybox:1.37.0-2
          command: ["sh", "-c", "echo migration du schema; sleep 5"]
EOF
```

Le test fourni par `helm create` utilise l'image `busybox` de Docker Hub. Remplace-la par
celle du registre du projet Kubernetes, puis installe.

```bash
sed -i 's#image: busybox#image: registry.k8s.io/e2e-test-images/busybox:1.37.0-2#' web/templates/tests/test-connection.yaml
kubectl create namespace demo-pkg
helm install web ./web -n demo-pkg -f lab.yaml --wait
```

- `sed -i 's#a#b#'` : remplace `a` par `b` directement dans le fichier.
- `-n demo-pkg` : le namespace de la release.
- `-f lab.yaml` : le fichier de values.
- `--wait` : attend que les objets soient prêts avant de rendre la main.

Prédis l'ordre des types dans le manifeste, et si le Job y figure.

```bash
helm get manifest web -n demo-pkg | grep '^kind:'
helm get hooks web -n demo-pkg | grep -E '^kind:|helm.sh/hook'
kubectl -n demo-pkg get jobs
```

- `grep -E` : active les expressions régulières étendues, pour chercher deux motifs
  séparés par une barre verticale.

```console
kind: ServiceAccount
kind: Service
kind: Deployment
kind: Pod
    "helm.sh/hook": test
kind: Job
    "helm.sh/hook": pre-upgrade
    "helm.sh/hook-weight": "0"
No resources found in demo-pkg namespace.
```

Les trois objets de la release sont dans l'ordre de la liste de Helm. Le Pod de test et
le Job sont rangés à part, et le Job n'existe pas encore : une installation ne déclenche
pas un hook `pre-upgrade`. Lance un upgrade qui change l'image, puis compare les heures.

```bash
helm upgrade web ./web -n demo-pkg -f lab.yaml --set image.tag=1.28.0-2
kubectl -n demo-pkg get job web-migration -o jsonpath='{.status.startTime}{" "}{.status.completionTime}{"\n"}'
kubectl -n demo-pkg get replicasets --sort-by=.metadata.creationTimestamp \
  -o 'custom-columns=NAME:.metadata.name,CREATED:.metadata.creationTimestamp,IMAGE:.spec.template.spec.containers[0].image'
```

- `--set image.tag=1.28.0-2` : change l'étiquette de l'image, donc le modèle de Pod.
- `-o jsonpath='{.status.startTime}{" "}{.status.completionTime}{"\n"}'` : affiche
  l'heure de début et l'heure de fin du Job.
- `--sort-by=.metadata.creationTimestamp` : trie les ReplicaSets par date de création.
- `-o 'custom-columns=...'` : garde le nom, la date de création et l'image.

```console
Release "web" has been upgraded. Happy Helming!
2026-11-27T21:31:57Z 2026-11-27T21:32:04Z
NAME             CREATED                IMAGE
web-7cb97cbbcf   2026-11-27T21:31:55Z   registry.k8s.io/e2e-test-images/nginx:1.27-0
web-78b5c8dd66   2026-11-27T21:32:04Z   registry.k8s.io/e2e-test-images/nginx:1.28.0-2
```

La commande `helm upgrade` est restée bloquée sept secondes, le temps du Job. Le
ReplicaSet de la nouvelle image porte l'heure de fin du Job. Lance maintenant le test.

```bash
helm test web -n demo-pkg --logs
```

- `--logs` : affiche les journaux du Pod de test après son exécution.

```console
TEST SUITE:     web-test-connection
Last Started:   Fri Nov 27 22:32:05 2026
Last Completed: Fri Nov 27 22:32:09 2026
Phase:          Succeeded

POD LOGS: web-test-connection (wget)
Connecting to web:80 (10.96.229.249:80)
saving to 'index.html'
index.html           100% |********************************|   615  0:00:00 ETA
'index.html' saved
```

Désinstalle la release et regarde ce qui reste.

```bash
helm uninstall web -n demo-pkg
kubectl -n demo-pkg get jobs
kubectl delete namespace demo-pkg
```

```console
release "web" uninstalled
NAME            STATUS     COMPLETIONS   DURATION   AGE
web-migration   Complete   1/1           7s         12s
namespace "demo-pkg" deleted
```

Le Job a survécu à la désinstallation, comme le Pod de test : ce sont des hooks, que Helm
ne suit pas. Ici la suppression du namespace les emporte.

## Idée reçue

« Helm installe les dépendances dans l'ordre, donc la base est prête avant
l'application. » Helm crée les objets dans un ordre de types, et rend la main dès que
l'API server les a acceptés. Même avec `--wait`, il attend l'ensemble des objets à la
fin, pas chacun avant le suivant. L'ordre de démarrage entre deux workloads ne se règle
pas dans Helm : il se règle dans l'application, par des tentatives répétées, ou par un
init container.

## Relances probables

- **Que se passe-t-il si le Job d'un hook `pre-upgrade` échoue ?** L'upgrade échoue et la
  révision est marquée `failed`. Les objets de la release n'ont pas été touchés, puisque
  le hook passe avant eux. Le Job en échec reste en place pour que tu lises ses journaux,
  sauf si sa politique de suppression contient `hook-failed`.
- **Pourquoi ne pas faire la migration dans un init container ?** Parce qu'un init
  container s'exécute dans chaque Pod, donc autant de fois qu'il y a de réplicas et à
  chaque redémarrage. Un hook s'exécute une fois par upgrade.
- **Un outil de GitOps exécute-t-il les hooks Helm ?** Argo CD ne lance pas `helm
  install` : il rend le chart et traduit les annotations de hook vers ses propres phases
  de synchronisation. Le comportement exact se vérifie dans sa documentation avant d'y
  migrer un chart : voir [[gitops-sync-waves-hooks]].
- **Où les CRD se placent-elles dans cet ordre ?** Celles du dossier `crds/` sont
  installées avant tout le reste, comme le montre [[pkg-crd]].

## Sources

- #link https://helm.sh/docs/topics/charts_hooks/#the-available-hooks — Chart Hooks, section « The Available Hooks » : la liste des hooks, de `pre-install` à `test`.
- #link https://helm.sh/docs/topics/charts_hooks/#hooks-and-the-release-lifecycle — Chart Hooks, section « Hooks and the Release Lifecycle » : Helm attend la fin d'un hook de type Job ou Pod, son échec fait échouer la release, et les objets créés par un hook ne sont pas gérés avec la release.
- #link https://helm.sh/docs/topics/charts_hooks/#hook-deletion-policies — Chart Hooks, section « Hook deletion policies » : les valeurs `before-hook-creation`, `hook-succeeded` et `hook-failed`, la première étant le défaut.
- #link https://helm.sh/docs/topics/chart_tests/ — Chart Tests : un test est un objet annoté `helm.sh/hook: test`, réussi si son conteneur sort avec le code zéro, et lancé par `helm test`.
- #link https://helm.sh/docs/intro/using_helm/ — Using Helm : l'ordre dans lequel Helm installe les types d'objets, et le fait qu'il n'attend pas que les objets tournent avant de rendre la main.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/release/v1/util/kind_sorter.go — Code de Helm v4.3.2, `kind_sorter.go` : les listes `InstallOrder` et `UninstallOrder` ; la seconde est l'inverse de la première, sauf pour `Service`, placé avant les workloads.
- #link https://argo-cd.readthedocs.io/en/stable/user-guide/helm/#helm-hooks — Argo CD, Helm, section « Helm Hooks » : Argo CD fait correspondre les hooks Helm à ses propres hooks de synchronisation.
