---
id: wl-cronjob
titre: "Comment un CronJob gère-t-il les exécutions qui se chevauchent et celles qu'il a manquées ?"
niveau: 2
tags: [cronjob, job, planification]
verifie: cluster
---

## Ce que l'intervieweur cherche

Écrire un horaire cron ne prouve rien. Le jury veut savoir si tu as déjà vu un CronJob mal
se comporter : des Jobs qui s'empilent, une sauvegarde lancée à la mauvaise heure, une
exécution perdue après une panne. La réponse qui inquiète s'arrête au champ `schedule`.

## Réponse en 30 secondes

Un CronJob crée un Job à chaque échéance de son horaire. Trois réglages décident des cas
limites. `concurrencyPolicy` dit quoi faire si le Job précédent tourne encore : `Allow`,
la valeur par défaut, en lance un second en parallèle, `Forbid` attend la fin du premier,
`Replace` le supprime et le remplace. `startingDeadlineSeconds` fixe le retard maximal
toléré : une échéance manquée de plus que ce délai est abandonnée, et sans ce champ la
dernière échéance manquée est rattrapée dès que possible. `timeZone` fixe le fuseau de
l'horaire, qui est sinon celui du kube-controller-manager. Comme une échéance peut
exceptionnellement produire deux Jobs ou aucun, la tâche doit être idempotente.

## Comprendre

Un Job est l'objet qui lance un Pod, c'est-à-dire un ou plusieurs conteneurs, et le
relance jusqu'à ce que sa tâche se termine avec succès. Dans le laboratoire, trois CronJobs
nommés `allow`, `forbid` et `replace` ont le même
horaire, `* * * * *`, donc une échéance par minute. Leur tâche dure cent secondes : à
chaque échéance, la précédente n'est pas finie. Voici ce que chacun a fait, relevé dans
les événements du cluster.

```text
échéance     21:11:00            21:12:00            21:13:00
allow        Job 1 ─────────────────────────► fin 21:12:43
                                 Job 2 ─────────────────────────►
forbid       Job 1 ─────────────────────────► fin 21:12:43
                                 refusé      Job 2, créé à 21:12:43
replace      Job 1 ──────────────✗ supprimé
                                 Job 2 ──────────────✗ supprimé
```

Avec `Allow`, deux Jobs tournent en même temps pendant une quarantaine de secondes. Si la tâche
ralentit encore, les Jobs s'empilent jusqu'à saturer le cluster ou la base qu'ils
interrogent. Avec `Replace`, le Job en cours est supprimé à chaque échéance : une tâche
plus longue que sa période ne termine jamais. Avec `Forbid`, l'échéance de 21:12 est
refusée avec la raison `JobAlreadyActive`, mais elle n'est pas perdue. Le contrôleur la
considère comme manquée et la rattrape à 21:12:43, à la seconde où le premier Job finit.

Ce rattrapage obéit à une règle générale. À chaque passage, le contrôleur calcule les
échéances écoulées depuis la dernière qu'il a honorée. S'il en trouve, il crée un seul
Job, pour la plus récente, et oublie les plus anciennes. Le champ
`startingDeadlineSeconds` borne ce rattrapage : une échéance en retard de plus que ce
nombre de secondes est abandonnée. Une sauvegarde prévue à 2 h et lancée à 9 h en pleine
charge est pire qu'une sauvegarde sautée, et c'est ce champ qui l'empêche. La
documentation prévient qu'avec une valeur inférieure à dix secondes, le CronJob risque de
ne pas être planifié du tout.

Une échéance est manquée dans trois situations : le Job précédent tournait sous `Forbid`,
le CronJob était suspendu par `spec.suspend`, ou le control plane, l'ensemble des
composants qui pilotent le cluster, était arrêté. Après une
longue panne sans `startingDeadlineSeconds`, le contrôleur peut compter plus de cent
échéances manquées. Il publie alors un événement d'avertissement `TooManyMissedTimes`,
puis lance quand même un Job pour la plus récente.

Le fuseau horaire est le piège le plus courant. Sans le champ `timeZone`, l'horaire est lu
dans le fuseau local du kube-controller-manager, le processus du control plane qui fait
tourner les contrôleurs, dont celui des CronJobs. Sur un control plane réglé en UTC, un
`0 7 * * *` pensé pour 7 h à Paris part à 8 h en hiver et à 9 h en été. Le champ
`spec.timeZone: Europe/Paris`, stable depuis Kubernetes 1.27, règle la question, heure
d'été comprise. La syntaxe `CRON_TZ=…` placée dans l'horaire est refusée par l'API.

Le CronJob ne fait rien d'autre que créer des Jobs. Les reprises sur échec, le
parallélisme et la durée maximale se règlent dans `jobTemplate`. Le CronJob garde par
défaut les trois derniers Jobs réussis et le dernier Job échoué, ce qui te laisse leurs
logs.

## Vérifie-le toi-même

Crée les trois CronJobs. La commande `kubectl create cronjob` ne connaît pas la politique
de concurrence, donc deux d'entre eux sont modifiés juste après.

```bash
kubectl create namespace demo-wl-cron
kubectl -n demo-wl-cron create cronjob allow --schedule='* * * * *' \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- sleep 100
kubectl -n demo-wl-cron create cronjob forbid --schedule='* * * * *' \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- sleep 100
kubectl -n demo-wl-cron create cronjob replace --schedule='* * * * *' \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- sleep 100
kubectl -n demo-wl-cron patch cronjob forbid --type=merge -p '{"spec":{"concurrencyPolicy":"Forbid"}}'
kubectl -n demo-wl-cron patch cronjob replace --type=merge -p '{"spec":{"concurrencyPolicy":"Replace"}}'
```

- `-n demo-wl-cron` : le namespace de l'essai.
- `--schedule='* * * * *'` : une échéance par minute.
- `--image=...` : l'image agnhost, qui contient la commande `sleep`.
- `--` : ce qui suit est la commande du conteneur, ici une attente de cent secondes.
- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet existant.
- `-p '...'` : le correctif lui-même, qui écrit le champ `spec.concurrencyPolicy`.

Laisse passer deux changements de minute. Avant de regarder, prédis combien de Pods
tournent pour chacun des trois CronJobs.

```bash
kubectl -n demo-wl-cron get pods
```

```console
NAME                     READY   STATUS        RESTARTS   AGE
allow-29930231-pgdxq     1/1     Running       0          80s
allow-29930232-rvbd5     1/1     Running       0          20s
forbid-29930231-x2vcg    1/1     Running       0          80s
replace-29930231-bhttw   1/1     Terminating   0          80s
replace-29930232-v5zdl   1/1     Running       0          20s
```

Deux Pods pour `allow`, un seul pour `forbid`, et pour `replace` un Pod en cours d'arrêt à
côté de son remplaçant. Le nombre dans le nom du Job est l'échéance, comptée en minutes
depuis le 1er janvier 1970 : 29930231 minutes correspondent au 27 novembre 2026 à 21:11
UTC. Les événements donnent la raison de chaque décision.

```bash
kubectl -n demo-wl-cron get events --field-selector involvedObject.kind=CronJob \
  --sort-by=.metadata.resourceVersion \
  -o custom-columns=TIME:.lastTimestamp,OBJECT:.involvedObject.name,REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.kind=CronJob` : ne garde que les événements qui
  concernent un CronJob.
- `--sort-by=.metadata.resourceVersion` : les trie dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche l'heure, l'objet, la raison et le message.

```console
TIME                   OBJECT    REASON             MESSAGE
2026-11-27T21:11:00Z   replace   SuccessfulCreate   Created job replace-29930231
2026-11-27T21:11:00Z   allow     SuccessfulCreate   Created job allow-29930231
2026-11-27T21:11:00Z   forbid    SuccessfulCreate   Created job forbid-29930231
2026-11-27T21:12:00Z   forbid    JobAlreadyActive   Not starting job because prior execution is running and concurrency policy is Forbid
2026-11-27T21:12:00Z   allow     SuccessfulCreate   Created job allow-29930232
2026-11-27T21:12:00Z   replace   SuccessfulDelete   Deleted job replace-29930231
2026-11-27T21:12:00Z   replace   SuccessfulCreate   Created job replace-29930232
```

Passe maintenant aux échéances manquées. Crée deux CronJobs suspendus dès leur création,
identiques à un champ près : `saute` n'accepte que vingt secondes de retard.

```bash
kubectl apply -n demo-wl-cron -f - <<'EOF'
apiVersion: batch/v1
kind: CronJob
metadata:
  name: rattrape
spec:
  schedule: "* * * * *"
  timeZone: Europe/Paris
  suspend: true
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: Never
          containers:
          - name: main
            image: registry.k8s.io/e2e-test-images/agnhost:2.53
            command: ["sleep", "5"]
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: saute
spec:
  schedule: "* * * * *"
  timeZone: Europe/Paris
  suspend: true
  startingDeadlineSeconds: 20
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: Never
          containers:
          - name: main
            image: registry.k8s.io/e2e-test-images/agnhost:2.53
            command: ["sleep", "5"]
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.

Attends qu'une minute commence, laisse passer trente secondes, puis lève la suspension
des deux. L'échéance de la minute en cours est alors manquée depuis trente secondes.
Prédis lequel des deux crée un Job tout de suite, puis attends la minute suivante et lis
les événements avec la même commande que plus haut.

```bash
kubectl -n demo-wl-cron patch cronjob rattrape saute --type=merge -p '{"spec":{"suspend":false}}'
```

- `rattrape saute` : la commande accepte plusieurs noms d'objets du même type.

Le bloc suivant n'est pas la sortie de ce `patch`. C'est celle de la commande des
événements, relancée après le changement de minute et réduite aux lignes apparues depuis
le premier relevé.

```console
TIME                   OBJECT     REASON             MESSAGE
2026-11-27T21:12:43Z   forbid     SawCompletedJob    Saw completed job: forbid-29930231, condition: Complete
2026-11-27T21:12:43Z   forbid     SuccessfulCreate   Created job forbid-29930232
2026-11-27T21:13:30Z   rattrape   SuccessfulCreate   Created job rattrape-29930233
2026-11-27T21:13:38Z   rattrape   SawCompletedJob    Saw completed job: rattrape-29930233, condition: Complete
2026-11-27T21:14:00Z   saute      SuccessfulCreate   Created job saute-29930234
2026-11-27T21:14:00Z   rattrape   SuccessfulCreate   Created job rattrape-29930234
```

La suspension a été levée à 21:13:30. `rattrape`
crée aussitôt le Job de l'échéance de 21:13, alors que `saute` l'abandonne, parce que
trente secondes de retard dépassent son délai de vingt, et ne repart qu'à 21:14. Les deux
premières lignes montrent le rattrapage de `forbid` décrit plus haut : le Job de
l'échéance de 21:12 est créé à 21:12:43. Termine par le fuseau horaire écrit dans
l'horaire, que l'API refuse.

```bash
kubectl apply -n demo-wl-cron --dry-run=server -f - <<'EOF'
apiVersion: batch/v1
kind: CronJob
metadata:
  name: fuseau
spec:
  schedule: "CRON_TZ=Europe/Paris 0 7 * * *"
  jobTemplate:
    spec:
      template:
        spec:
          restartPolicy: Never
          containers:
          - name: main
            image: registry.k8s.io/e2e-test-images/agnhost:2.53
            command: ["sleep", "5"]
EOF
kubectl delete namespace demo-wl-cron
```

- `--dry-run=server` : fait valider l'objet par l'API server sans l'enregistrer.

```console
The CronJob "fuseau" is invalid: spec.schedule: Invalid value: "CRON_TZ=Europe/Paris 0 7 * * *": cannot use TZ or CRON_TZ in schedule, use timeZone field instead
```

## Idée reçue

« Avec `Forbid`, l'exécution qui tombe pendant la précédente est sautée. » Elle est
refusée à son heure, puis rattrapée dès que le Job précédent se termine, comme le montre
la ligne de 21:12:43. Une tâche plus longue que sa période tourne donc en continu sous
`Forbid`, sans pause entre deux Jobs. Pour qu'une échéance en retard soit réellement
abandonnée, il faut ajouter `startingDeadlineSeconds`.

## Relances probables

- **Comment lancer tout de suite un CronJob sans attendre son échéance ?** Avec
  `kubectl create job <nom> --from=cronjob/<cronjob>`, qui crée un Job à partir du
  `jobTemplate`. Ce Job porte l'annotation `cronjob.kubernetes.io/instantiate: manual` et
  appartient lui aussi au CronJob.
- **Pourquoi la tâche doit-elle être idempotente ?** Parce que le contrôleur crée un Job
  « environ » une fois par échéance : la documentation prévient que deux Jobs, ou aucun,
  peuvent être créés dans certains cas. Le Job lui-même peut aussi relancer son Pod, ce
  que décrit [[wl-job]].
- **Que deviennent les Jobs terminés ?** Le CronJob garde les trois derniers réussis et
  le dernier échoué, selon `successfulJobsHistoryLimit` et `failedJobsHistoryLimit`. Les
  plus anciens sont supprimés avec leurs Pods, donc avec leurs logs.
- **Une modification du CronJob touche-t-elle un Job déjà lancé ?** Non. Le CronJob est un
  modèle pour les Jobs à venir : ceux qui tournent gardent leur définition d'origine.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#concurrency-policy — CronJob, section « Concurrency policy » : les trois valeurs `Allow`, `Forbid` et `Replace`, et la prise en compte de `startingDeadlineSeconds` quand le Job précédent se termine.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#starting-deadline — CronJob, section « Deadline for delayed Job start » : une échéance en retard de plus que le délai est abandonnée, et sans ce champ il n'y a pas de délai.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#time-zones — CronJob, section « Time zones » : sans `timeZone`, l'horaire est lu dans le fuseau local du kube-controller-manager ; le champ est stable depuis la v1.27.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#cron-job-limitations — CronJob, section « CronJob limitations » : refus de `TZ` et `CRON_TZ`, création « environ » une fois par échéance, mise en garde contre un `startingDeadlineSeconds` inférieur à dix secondes, événement `TooManyMissedTimes` au-delà de cent échéances manquées et Job lancé pour la plus récente.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#schedule-suspension — CronJob, section « Schedule suspension » : une exécution suspendue compte comme manquée, et la plus récente est lancée à la levée de la suspension s'il n'y a pas de délai.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/#jobs-history-limits — CronJob, section « Jobs history limits » : trois Jobs réussis et un Job échoué conservés par défaut.
