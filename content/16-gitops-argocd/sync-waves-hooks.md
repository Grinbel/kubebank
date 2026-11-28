---
id: gitops-sync-waves-hooks
titre: "Comment imposes-tu un ordre de déploiement dans Argo CD : phases, hooks et sync waves ?"
niveau: 3
tags: [argocd, sync-waves, hooks, ordre]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais faire passer une migration de base avant une application,
ou un opérateur avant ses ressources personnalisées. La réponse faible dit « Argo CD
applique tout d'un coup, Kubernetes se débrouille ». La bonne réponse distingue les
phases, qui encadrent le déploiement, des waves, qui ordonnent l'intérieur d'une phase,
et sait ce qu'Argo CD attend entre deux étapes.

## Réponse en 30 secondes

Une synchronisation se déroule en trois phases : PreSync, Sync, PostSync. Les manifestes
ordinaires sont appliqués en phase Sync. Un hook est une ressource, souvent un
Job, un Pod lancé jusqu'à sa réussite, que l'annotation `argocd.argoproj.io/hook` place dans une phase : une migration en
PreSync, un test de fumée en PostSync. Si un hook PreSync échoue, rien d'autre n'est
appliqué. Les sync waves ordonnent les ressources à l'intérieur d'une phase, avec
l'annotation `argocd.argoproj.io/sync-wave` : Argo CD applique la wave la plus basse,
attend que ses ressources soient saines, puis passe à la suivante. L'ordre complet est
donc la phase, puis la wave, puis le type d'objet, puis le nom. La wave par défaut est
zéro, et une wave peut être négative.

## Comprendre

Dans le laboratoire, le dossier `vagues` du dépôt contient cinq objets : un Job de
migration marqué PreSync, une ConfigMap en wave -1, un Deployment `api` sans annotation,
un Deployment `front` en wave 1 et un Job de vérification marqué PostSync. Une seule
synchronisation les crée, et leurs dates de création donnent l'ordre réel.

```diagram
type: blocks
caption: Les phases se suivent, et la phase Sync avance wave par wave. Chaque flèche est une attente, celle de la réussite du Job ou de la bonne santé de la wave précédente.
nodes:
  - {id: pre, label: PreSync, sub: "Job migration", at: [1, 1]}
  - {id: w1, label: wave -1, sub: "ConfigMap reglages", at: [2, 1]}
  - {id: w2, label: wave 0, sub: "Deployment api", at: [3, 1], style: accent}
  - {id: w3, label: wave 1, sub: "Deployment front", at: [4, 1]}
  - {id: post, label: PostSync, sub: "Job verification", at: [4, 2]}
  - {id: stop, label: sync Failed, sub: "rien n'est appliqué", at: [1, 2], style: muted}
groups:
  - {label: "phase Sync", from: [2, 1], to: [4, 1]}
edges:
  - pre -> w1: Job réussi
  - w1 -> w2: sain
  - w2 -> w3: sain
  - w3 -> post: tout est sain
  - pre --> stop: Job en échec
```

Voici ce que le laboratoire a enregistré.

| Heure de création | Objet | Place | Ce qu'Argo CD a attendu avant |
|---|---|---|---|
| 21:45:35 | Job `migration` | PreSync | rien |
| 21:45:48 | ConfigMap `reglages` | Sync, wave -1 | la réussite du Job, qui dort cinq secondes |
| 21:45:50 | Deployment `api` | Sync, wave 0 | le délai de deux secondes entre deux waves |
| 21:46:01 | Deployment `front` | Sync, wave 1 | la bonne santé de `api`, dont la sonde démarre à dix secondes |
| 21:46:03 | Job `verification` | PostSync | la bonne santé de `front` |

Une phase répond à la question « avant, pendant ou après le déploiement ». PreSync et
PostSync ne peuvent contenir que des hooks. Un hook n'appartient pas à l'état voulu de
l'application : Argo CD le crée pendant la synchronisation, attend son résultat, et ne le
compare pas ensuite pour décider si l'Application est `Synced`. Un Job nommé est
supprimé juste avant d'être recréé à la synchronisation suivante, ce qui est la politique
de nettoyage par défaut, `BeforeHookCreation`. Une quatrième phase, SyncFail, ne s'exécute
que si la synchronisation échoue, et sert au nettoyage.

Une wave répond à la question « dans quel ordre, au sein d'une phase ». Argo CD
applique toutes les ressources de la wave la plus basse, puis attend qu'elles soient
`Healthy`, parce qu'un ordre de création n'aurait aucune valeur si la ressource n'était
pas encore utilisable. Il marque ensuite une pause de deux secondes, réglable par la
variable `ARGOCD_SYNC_WAVE_DELAY`, pour laisser aux autres contrôleurs le temps de réagir.
La contrepartie est qu'une ressource qui ne devient jamais saine bloque toutes les waves
suivantes.

Deux limites se citent en entretien. Les hooks ne s'exécutent pas lors d'une
synchronisation sélective, celle où tu ne choisis que certaines ressources. Et lors d'un
prune, l'ordre des waves s'inverse : les waves les plus hautes sont supprimées d'abord.

## Vérifie-le toi-même

Cette section réutilise Argo CD, le CLI et le dépôt de [[gitops-application-etats]].
Pousse les cinq objets dans un nouveau dossier du dépôt.

```bash
kubectl -n demo-gitops-git exec -i deployment/depot -- sh -c 'mkdir -p work/vagues && cat > work/vagues/tout.yaml && /srv/publier "vagues : hooks et sync waves"' <<'EOF'
apiVersion: batch/v1
kind: Job
metadata:
  name: migration
  annotations:
    argocd.argoproj.io/hook: PreSync
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: migration
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo migration du schema; sleep 5"]
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: reglages
  annotations:
    argocd.argoproj.io/sync-wave: "-1"
data:
  mode: demo
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 1
  selector:
    matchLabels: {app: api}
  template:
    metadata:
      labels: {app: api}
    spec:
      containers:
      - name: api
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        readinessProbe:
          httpGet: {path: /healthz, port: 8080}
          initialDelaySeconds: 10
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: front
  annotations:
    argocd.argoproj.io/sync-wave: "1"
spec:
  replicas: 1
  selector:
    matchLabels: {app: front}
  template:
    metadata:
      labels: {app: front}
    spec:
      containers:
      - name: front
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
---
apiVersion: batch/v1
kind: Job
metadata:
  name: verification
  annotations:
    argocd.argoproj.io/hook: PostSync
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: verification
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo test de fumee; sleep 2"]
EOF
```

- `-n demo-gitops-git` : le namespace du serveur Git.
- `exec -i` : transmet l'entrée standard, ici les manifestes, à la commande du Pod.
- `--` : ce qui suit est la commande lancée dans le conteneur.
- `sh -c '...'` : écrit le fichier dans le clone puis publie le commit.
- `mkdir -p work/vagues` : crée le dossier, sans erreur s'il existe déjà.

```console
d640872 vagues : hooks et sync waves
```

Crée l'Application, sans synchronisation automatique, puis synchronise. La commande rend
la main quand toutes les phases sont terminées.

```bash
kubectl apply -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: vagues
  namespace: argocd
spec:
  project: default
  source:
    repoURL: git://depot.demo-gitops-git/demo.git
    targetRevision: main
    path: vagues
  destination:
    server: https://kubernetes.default.svc
    namespace: demo-gitops-vagues
  syncPolicy:
    syncOptions:
    - CreateNamespace=true
EOF
sleep 5
argocd app sync vagues
```

- `-f -` : lit le manifeste sur l'entrée standard.
- `sleep 5` : laisse au contrôleur le temps de sa première comparaison.
- `app sync vagues` : lance la synchronisation et attend sa fin.

```console
application.argoproj.io/vagues created
[...]
Duration:           38s
Message:            successfully synced (no more tasks)

GROUP  KIND        NAMESPACE           NAME                STATUS     HEALTH   HOOK      MESSAGE
       Namespace                       demo-gitops-vagues  Running    Synced             namespace/demo-gitops-vagues created
batch  Job         demo-gitops-vagues  migration           Succeeded  Synced   PreSync   Reached expected number of succeeded pods
       ConfigMap   demo-gitops-vagues  reglages            Synced                        configmap/reglages created
apps   Deployment  demo-gitops-vagues  api                 Synced     Healthy            deployment.apps/api created
apps   Deployment  demo-gitops-vagues  front               Synced     Healthy            deployment.apps/front created
batch  Job         demo-gitops-vagues  verification        Succeeded  Synced   PostSync  Reached expected number of succeeded pods
```

Trente-huit secondes pour cinq objets : Argo CD a attendu entre les étapes. Avant de
lancer la commande suivante, écris l'ordre de création que tu prédis.

```bash
kubectl -n demo-gitops-vagues get jobs,configmaps,deployments --sort-by=.metadata.creationTimestamp -o custom-columns=CREE:.metadata.creationTimestamp,TYPE:.kind,NOM:.metadata.name
```

- `--sort-by=.metadata.creationTimestamp` : trie tous les objets par date de création.
- `-o custom-columns=...` : affiche la date de création, le type et le nom.

```console
CREE                   TYPE         NOM
2026-11-27T21:45:35Z   Job          migration
2026-11-27T21:45:35Z   ConfigMap    kube-root-ca.crt
2026-11-27T21:45:48Z   ConfigMap    reglages
2026-11-27T21:45:50Z   Deployment   api
2026-11-27T21:46:01Z   Deployment   front
2026-11-27T21:46:03Z   Job          verification
```

La ConfigMap `kube-root-ca.crt` est créée par Kubernetes dans tout namespace, elle ne
vient pas du dépôt. Casse maintenant la migration et change en même temps la ConfigMap,
puis synchronise.

```bash
kubectl -n demo-gitops-git exec deployment/depot -- sh -c 'sed -i -e "s/sleep 5/exit 1/" -e "s/mode: demo/mode: v2/" work/vagues/tout.yaml && /srv/publier "vagues : migration cassée, mode v2"'
argocd app sync vagues
kubectl -n demo-gitops-vagues get configmap reglages -o jsonpath='{.data.mode}{"\n"}'
```

- `sed -i -e "..." -e "..."` : applique deux remplacements au fichier, le Job qui échoue
  et la nouvelle valeur de la ConfigMap.
- `-o jsonpath='{.data.mode}{"\n"}'` : affiche la valeur de la clé `mode` dans le cluster.

```console
1f0b6ca vagues : migration cassée, mode v2
[...]
Phase:              Failed
Message:            one or more synchronization tasks completed unsuccessfully

GROUP  KIND        NAMESPACE           NAME          STATUS     HEALTH   HOOK     MESSAGE
batch  Job         demo-gitops-vagues  migration     Failed     Synced   PreSync  Job has reached the specified backoff limit
       ConfigMap   demo-gitops-vagues  reglages      OutOfSync                    
apps   Deployment  demo-gitops-vagues  api           Synced     Healthy           
apps   Deployment  demo-gitops-vagues  front         Synced     Healthy           
batch  Job         demo-gitops-vagues  verification             Healthy           
{"level":"fatal","msg":"Operation has completed with phase: Failed","time":"2026-11-27T22:46:33+01:00"}
demo
```

Le hook PreSync a échoué, la synchronisation est `Failed`, et la ConfigMap du cluster
vaut toujours `demo`. La phase Sync n'a pas commencé.

## Idée reçue

« Les sync waves garantissent que l'application démarre dans le bon ordre. » Elles
ordonnent la synchronisation, pas la vie du cluster. Si le nœud qui porte `api`
redémarre, Kubernetes relance `api` et `front` sans aucun ordre, et Argo CD n'intervient
pas. Une application doit donc tolérer l'absence temporaire de ses dépendances, par des
sondes et des tentatives répétées. Les waves servent aux cas où l'ordre n'a de sens
qu'au déploiement : une CRD avant ses ressources, un namespace avant son contenu, une
migration avant le code.

## Relances probables

- **Comment Argo CD traite-t-il les hooks d'un chart Helm ?** Il traduit leurs annotations :
  `pre-install` et `pre-upgrade` deviennent PreSync, `post-install` et `post-upgrade`
  deviennent PostSync, et `helm.sh/hook-weight` devient une sync wave. Les hooks de test
  et de rollback sont ignorés. Les hooks côté Helm sont décrits dans [[pkg-hooks-tests]].
- **Pourquoi éviter `ttlSecondsAfterFinished` sur un Job de hook ?** Argo CD lit le Job pour
  connaître le résultat de la phase. Si Kubernetes le supprime avant, la synchronisation
  peut attendre un hook qui n'existe plus. Le nettoyage passe par
  `argocd.argoproj.io/hook-delete-policy`.
- **Peut-on ordonner des Applications entre elles ?** Avec des sync waves sur les objets
  Application d'un App of Apps, à condition de rétablir le contrôle de santé du type
  Application, retiré depuis Argo CD 1.8. Voir [[gitops-app-of-apps-applicationset]].
- **Que se passe-t-il si une ressource de la première wave ne devient jamais saine ?** La
  synchronisation reste en cours et les waves suivantes ne sont jamais appliquées. Le
  diagnostic commence par l'état de santé de cette ressource, décrit dans
  [[gitops-application-etats]].

## Sources

- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-waves/#how-phases-work — Sync Phases and Waves, section « How phases work? » : les phases PreSync, Sync et PostSync, l'arrêt de la synchronisation quand un hook PreSync échoue, l'absence de hooks en synchronisation sélective et l'ordre inversé au prune.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-waves/#how-sync-waves-work — Sync Phases and Waves, section « How sync waves work? » : l'annotation `sync-wave`, la wave zéro par défaut, les waves négatives et le délai de deux secondes réglé par `ARGOCD_SYNC_WAVE_DELAY`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-waves/#combining-sync-waves-and-hooks — Sync Phases and Waves, section « Combining Sync waves and hooks » : l'ordre phase, wave, type, nom, et l'attente de la bonne santé avant la wave suivante.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/sync-waves/#hook-lifecycle-and-cleanup — Sync Phases and Waves, section « Hook lifecycle and cleanup » : les politiques `HookSucceeded`, `HookFailed` et `BeforeHookCreation`, cette dernière par défaut, et la mise en garde sur `ttlSecondsAfterFinished`.
- #link https://argo-cd.readthedocs.io/en/release-3.6/user-guide/helm/#helm-hooks — Helm, section « Helm Hooks » : la correspondance entre les hooks Helm et les hooks d'Argo CD.
- #link https://argo-cd.readthedocs.io/en/release-3.6/operator-manual/health/#argocd-app — Resource Health, section « Argocd App » : le contrôle de santé du type Application a été retiré en 1.8 et se rétablit par une personnalisation.
