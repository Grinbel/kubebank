---
id: wl-job
titre: "Que règlent `completions`, `parallelism` et `backoffLimit` dans un Job, et que change la `restartPolicy` ?"
niveau: 2
tags: [job, batch, reprise]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà dû comprendre pourquoi un Job avait échoué, ou pourquoi
il avait tourné deux fois. Il attend les quatre réglages et surtout la différence entre
relancer un conteneur et recréer un Pod. La réponse qui inquiète traite un Job comme un
Pod qu'on lance une fois.

## Réponse en 30 secondes

Un Job mène une tâche à son terme. `completions` est le nombre de Pods qui doivent réussir
et `parallelism` le nombre de Pods qui tournent en même temps, un chacun par défaut.
`backoffLimit` est le nombre de reprises tolérées avant de déclarer le Job en échec, six
par défaut, avec un délai qui double entre deux essais. La `restartPolicy` du Pod décide
de la forme de la reprise. Avec `Never`, chaque échec laisse un Pod en erreur et le Job en
crée un nouveau. Avec `OnFailure`, le kubelet relance le conteneur dans le même Pod, et
ce Pod est supprimé quand la limite est atteinte, avec ses logs. Je choisis donc `Never`
tant que je dois pouvoir déboguer. Un Job en échec ne repart jamais seul.

## Comprendre

Dans le laboratoire, un Job `casse-never` lance une commande qui sort avec le code 1, avec
`backoffLimit: 2`. Le Job exécute cette commande dans un Pod, l'enveloppe d'un ou plusieurs
conteneurs que Kubernetes place sur une machine du cluster, appelée nœud. Trente-quatre
secondes plus tard, le Job est `Failed` et trois Pods en état `Error` restent dans le namespace : l'essai initial et deux reprises. Leurs heures de
démarrage, 21:23:02, 21:23:13 et 21:23:33, montrent le délai entre deux essais.

```diagram
type: sequence
caption: Avec restartPolicy Never et backoffLimit 2, le contrôleur de Jobs crée trois Pods, en doublant le délai entre deux essais, puis déclare l'échec.
actors: [contrôleur de Jobs, Pod 1, Pod 2, Pod 3]
steps:
  - "contrôleur de Jobs -> Pod 1: crée à 21:23:02"
  - "Pod 1 --> contrôleur de Jobs: phase Failed, code 1"
  - "note contrôleur de Jobs: échec 1, attend 10 s"
  - "contrôleur de Jobs -> Pod 2: crée à 21:23:13"
  - "Pod 2 --> contrôleur de Jobs: phase Failed"
  - "note contrôleur de Jobs: échec 2, attend 20 s"
  - "contrôleur de Jobs -> Pod 3: crée à 21:23:33"
  - "Pod 3 --> contrôleur de Jobs: phase Failed"
  - "note contrôleur de Jobs: Failed, BackoffLimitExceeded"
```

Le contrôleur de Jobs compte deux choses : les Pods qui ont réussi et les échecs. Tant que
le nombre de réussites est inférieur à `completions`, il maintient jusqu'à `parallelism`
Pods en cours. Un Job avec `completions: 4` et `parallelism: 2` lance donc deux Pods,
attend qu'ils réussissent, puis en lance deux autres. Avec `parallelism` fixé et sans
`completions`, le Job fonctionne en file de travail : les Pods se partagent eux-mêmes les
tâches, et le Job est terminé quand l'un d'eux réussit et que tous se sont arrêtés.

Le modèle de Pod d'un Job n'accepte que deux valeurs de `restartPolicy`, et elles donnent
deux comportements distincts. Avec `Never`, un conteneur qui échoue fait passer tout le
Pod en phase `Failed`. Le contrôleur crée alors un Pod neuf, peut-être sur un autre nœud,
et l'ancien reste en place avec ses logs. Avec `OnFailure`, le Pod reste sur son nœud et
c'est le kubelet, l'agent de Kubernetes qui démarre les conteneurs sur chaque nœud, qui
relance le conteneur. Le contrôleur compte dans ce cas les
redémarrages du conteneur, et quand leur nombre atteint `backoffLimit`, il supprime le Pod
encore en cours. Il ne reste alors plus rien à interroger.

Entre deux reprises, le contrôleur attend dix secondes, puis vingt, puis quarante, avec un
plafond de dix minutes. Ce délai évite qu'un Job cassé ne sature le cluster de Pods. Deux
autres limites existent. `activeDeadlineSeconds` borne la durée totale du Job, quel que
soit le nombre de Pods, et l'emporte sur `backoffLimit`. `ttlSecondsAfterFinished` fait
supprimer le Job et ses Pods un certain temps après sa fin, ce qui évite d'accumuler des
objets terminés.

Deux propriétés surprennent en production. Un Job terminé est figé : une fois la condition
`Failed` posée, rien ne le relance, il faut le supprimer et le recréer. Et un Job ne
garantit pas une exécution unique. Un nœud perdu ou un Pod évincé, c'est-à-dire chassé de son nœud, peut faire démarrer le
même programme deux fois, même avec `completions: 1`. La tâche doit donc supporter d'être
rejouée : c'est ce qu'on appelle être idempotente.

## Vérifie-le toi-même

Commence par un Job qui réussit, avec quatre terminaisons demandées et deux Pods à la
fois. Prédis l'ordre de démarrage des Pods.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: batch/v1
kind: Job
metadata:
  name: lot
spec:
  completions: 4
  parallelism: 2
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: main
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo traitement en cours; sleep 5"]
EOF
kubectl -n demo-wl wait --for=condition=complete job/lot --timeout=60s
kubectl -n demo-wl get pods --sort-by=.status.startTime \
  -o 'custom-columns=POD:.metadata.name,PHASE:.status.phase,START:.status.startTime'
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `wait --for=condition=complete` : attend que le Job porte la condition `Complete`.
- `--timeout=60s` : abandonne l'attente après une minute.
- `--sort-by=.status.startTime` : trie les Pods par heure de démarrage.
- `-o 'custom-columns=...'` : affiche le nom, la phase et l'heure de démarrage de chaque Pod.

```console
job.batch/lot condition met
POD         PHASE       START
lot-8j22s   Succeeded   2026-11-27T21:22:35Z
lot-wngcr   Succeeded   2026-11-27T21:22:35Z
lot-gtxg6   Succeeded   2026-11-27T21:22:43Z
lot-hr9m2   Succeeded   2026-11-27T21:22:43Z
```

Deux Pods démarrent ensemble, et les deux suivants huit secondes plus tard, quand les
premiers ont réussi. Crée maintenant deux Jobs qui échouent toujours, identiques à la
`restartPolicy` près, et attends qu'ils soient déclarés en échec.

```bash
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: batch/v1
kind: Job
metadata:
  name: casse-never
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
      - name: main
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo connexion a la base impossible; exit 1"]
---
apiVersion: batch/v1
kind: Job
metadata:
  name: casse-onfailure
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: OnFailure
      containers:
      - name: main
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo connexion a la base impossible; exit 1"]
EOF
kubectl -n demo-wl wait --for=condition=failed job/casse-never job/casse-onfailure --timeout=180s
kubectl -n demo-wl get jobs
```

- `--for=condition=failed` : attend cette fois la condition `Failed` sur les deux Jobs.
- `--timeout=180s` : trois minutes au plus.

```console
job.batch/casse-never condition met
job.batch/casse-onfailure condition met
NAME              STATUS     COMPLETIONS   DURATION   AGE
casse-never       Failed     0/1           34s        34s
casse-onfailure   Failed     0/1           34s        34s
lot               Complete   4/4           16s        61s
```

Les deux Jobs ont échoué. Avant de lister les Pods, prédis combien il en reste pour
chacun.

```bash
kubectl -n demo-wl get pods
```

```console
NAME                READY   STATUS      RESTARTS   AGE
casse-never-7jt8l   0/1     Error       0          34s
casse-never-rtwxg   0/1     Error       0          23s
casse-never-v9vt6   0/1     Error       0          3s
lot-8j22s           0/1     Completed   0          61s
lot-gtxg6           0/1     Completed   0          53s
lot-hr9m2           0/1     Completed   0          53s
lot-wngcr           0/1     Completed   0          61s
```

Trois Pods pour `casse-never`, aucun pour `casse-onfailure`. Demande la raison de l'échec
au Job, puis les logs de chacun.

```bash
kubectl -n demo-wl get job casse-never \
  -o jsonpath='{range .status.conditions[*]}{.type}{"\t"}{.reason}{"\t"}{.message}{"\n"}{end}'
kubectl -n demo-wl logs job/casse-never
kubectl -n demo-wl logs job/casse-onfailure
```

- `-o jsonpath='{range ...}...{end}'` : parcourt les conditions du Job et affiche pour
  chacune son type, sa raison et son message, séparés par des tabulations.
- `logs job/...` : affiche les logs d'un Pod du Job, sans avoir à connaître son nom.

```console
FailureTarget	BackoffLimitExceeded	Job has reached the specified backoff limit
Failed	BackoffLimitExceeded	Job has reached the specified backoff limit
Found 3 pods, using pod/casse-never-7jt8l
connexion a la base impossible
error: timed out waiting for the condition
```

Le premier Job te donne le message d'erreur de l'application. Le second ne peut plus rien
afficher : son unique Pod a été supprimé par le contrôleur au moment où la limite a été
atteinte. Les événements du contrôleur le confirment.

```bash
kubectl -n demo-wl get events --sort-by=.metadata.resourceVersion \
  -o custom-columns=TIME:.lastTimestamp,SOURCE:.reportingComponent,OBJECT:.involvedObject.name,REASON:.reason,MESSAGE:.message
kubectl delete namespace demo-wl
```

- `--sort-by=.metadata.resourceVersion` : trie les événements dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche l'heure, le composant émetteur, l'objet, la raison et
  le message.

```console
TIME                   SOURCE              OBJECT                  REASON                 MESSAGE
2026-11-27T21:23:02Z   job-controller      casse-never             SuccessfulCreate       Created pod: casse-never-7jt8l
2026-11-27T21:23:02Z   job-controller      casse-onfailure         SuccessfulCreate       Created pod: casse-onfailure-zzcbt
2026-11-27T21:23:13Z   job-controller      casse-never             SuccessfulCreate       Created pod: casse-never-rtwxg
2026-11-27T21:23:16Z   job-controller      casse-onfailure         SuccessfulDelete       Deleted pod: casse-onfailure-zzcbt
2026-11-27T21:23:17Z   job-controller      casse-onfailure         BackoffLimitExceeded   Job has reached the specified backoff limit
2026-11-27T21:23:33Z   job-controller      casse-never             SuccessfulCreate       Created pod: casse-never-v9vt6
2026-11-27T21:23:35Z   job-controller      casse-never             BackoffLimitExceeded   Job has reached the specified backoff limit
```

La sortie est réduite aux lignes du contrôleur de Jobs pour ces deux Jobs. Onze secondes
puis vingt secondes séparent les créations de Pods de `casse-never`. Pour
`casse-onfailure`, une seule création, puis la suppression du Pod à 21:23:16.

## Idée reçue

« `backoffLimit: 6` veut dire six exécutions. » La limite compte les reprises, pas les
essais : le Job ci-dessus, réglé à 2, a lancé trois Pods. Et sous `OnFailure`, ce ne sont
pas des Pods qui sont comptés mais les redémarrages du conteneur dans un même Pod. Dans
les deux cas, un Job ne promet pas non plus « exactement une fois » : il promet d'essayer
jusqu'à réussir ou jusqu'à la limite.

## Relances probables

- **Comment éviter de rejouer six fois une erreur qui ne guérira pas ?** Avec
  `podFailurePolicy`, stable depuis Kubernetes 1.31. Une règle peut faire échouer le Job
  tout de suite sur un code de sortie donné, ou ignorer un échec dû à une éviction pour
  qu'il ne compte pas dans `backoffLimit`. Ce champ exige la `restartPolicy` `Never`.
- **Comment donner à chaque Pod une part différente du travail ?** Avec
  `completionMode: Indexed`. Chaque Pod reçoit un index de 0 à `completions` moins un,
  dans la variable `JOB_COMPLETION_INDEX`, et le Job est terminé quand chaque index a
  réussi une fois.
- **Qui nettoie les Jobs terminés ?** Personne par défaut. On règle
  `ttlSecondsAfterFinished` sur le Job, ou on laisse un CronJob appliquer ses limites
  d'historique, décrites dans [[wl-cronjob]].
- **Pourquoi un Deployment ne convient-il pas pour une migration ?** Parce que sa
  `restartPolicy` est toujours `Always` : un conteneur qui sort avec le code zéro serait
  relancé sans fin. Le choix entre contrôleurs est repris dans [[wl-choisir-controleur]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#parallel-jobs — Jobs, section « Parallel execution for Jobs » : les trois types de Jobs, les valeurs par défaut de `completions` et `parallelism`, le mode file de travail.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#handling-pod-and-container-failures — Jobs, section « Handling Pod and container failures » : la différence entre `OnFailure` et `Never`, et le fait qu'un même programme peut démarrer deux fois.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#pod-backoff-failure-policy — Jobs, section « Pod backoff failure policy » : `backoffLimit` vaut 6 par défaut, délai de 10 s, 20 s, 40 s plafonné à dix minutes, mode de calcul des reprises, Pod supprimé à la limite sous `OnFailure`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#job-termination-and-cleanup — Jobs, section « Job termination and cleanup » : `activeDeadlineSeconds` l'emporte sur `backoffLimit`, et une fois la limite atteinte le Job est marqué en échec et ses Pods en cours sont arrêtés ; la sous-section « Terminal Job conditions » range `Failed` parmi les deux états terminaux d'un Job.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#pod-failure-policy — Jobs, section « Pod failure policy » : règles sur les codes de sortie et les conditions du Pod, fonctionnalité stable.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#completion-mode — Jobs, section « Completion mode » : le mode `Indexed` et la variable `JOB_COMPLETION_INDEX`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/#ttl-mechanism-for-finished-jobs — Jobs, section « TTL mechanism for finished Jobs » : `ttlSecondsAfterFinished` supprime le Job et ses Pods après sa fin.
