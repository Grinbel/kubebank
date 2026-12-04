---
id: dbg-apiserver-lent
titre: "kubectl est lent et les contrôleurs prennent du retard : comment diagnostiques-tu l'API server ?"
niveau: 4
tags: [depannage, apiserver, etcd, apf]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une démarche qui sépare trois causes : l'API server qui file les requêtes
dans ses files d'attente, etcd qui répond lentement, ou un client qui demande trop. Il
attend les métriques de l'API server, celles d'etcd, et la lecture des FlowSchemas. La
réponse qui inquiète est « j'ajoute des réplicas d'API server », qui ne sert à rien si
le disque d'etcd est lent.

## Réponse en 30 secondes

Je lis les métriques que l'API server publie sur `/metrics`. La latence par verbe et par
ressource, `apiserver_request_duration_seconds`, me dit quelles requêtes sont lentes. La
latence de ses appels à etcd, `etcd_request_duration_seconds`, me dit si le temps est
passé dans le stockage. Les métriques de l'API Priority and Fairness me disent si des
requêtes attendent dans une file ou sont rejetées en 429. Si etcd est lent, je regarde
ses propres métriques, d'abord la durée de `fsync` de son journal, qui doit rester sous
dix millisecondes au p99. Si ce sont les files, la FlowSchema en cause désigne le client
trop bavard.

## Comprendre

Dans le laboratoire, le cluster est sain : on y lit l'état normal de chaque indicateur,
ce qui est la première chose à connaître avant de reconnaître un état anormal. Une
requête traverse trois étages, et chacun a sa métrique.

```diagram
type: blocks
caption: Une requête traverse le classement APF, le traitement, puis etcd. Chaque étage publie sa propre latence.
nodes:
  - {id: client, label: client, sub: "kubectl, contrôleur", at: [1, 1], style: ext}
  - {id: apf, label: API Priority and Fairness, sub: "FlowSchema, file d'attente", at: [2, 1]}
  - {id: handler, label: traitement, sub: "request_duration_seconds", at: [3, 1]}
  - {id: etcd, label: etcd, sub: "wal fsync, commit", at: [3, 2], style: store}
  - {id: m1, label: wait_duration_seconds, sub: "rejected_requests_total", at: [2, 2], style: muted}
edges:
  - client -> apf: requête
  - apf -> handler: siège libre
  - handler => etcd: appel etcd
  - apf -- m1: publie
```

Le premier étage est l'API Priority and Fairness, ou APF : le mécanisme qui protège
l'API server de la surcharge. Chaque requête est comparée aux FlowSchemas dans l'ordre de
leur `matchingPrecedence`, et la première qui correspond l'envoie dans un niveau de
priorité. Chaque niveau dispose d'un nombre limité de places d'exécution simultanées,
appelées sièges. Quand ils sont tous occupés, la requête attend dans une file, puis est
rejetée avec le code 429 si la file est pleine ou l'attente trop longue. Dans le
laboratoire, l'attente moyenne du niveau `global-default` est de 0,038 milliseconde sur
463 requêtes, et aucune requête n'est en file ni rejetée.

Le deuxième étage est le traitement. L'histogramme `apiserver_request_duration_seconds`
compte les requêtes par tranche de durée, pour chaque verbe et chaque ressource. Pour les
LIST de Pods dans un namespace, 93 % des requêtes du laboratoire prennent moins de
5 millisecondes, et toutes moins de 100. Un LIST sur tout le cluster, sans
sélecteur, monte vite quand les objets se comptent par milliers : c'est souvent lui que
désigne cette métrique.

Le troisième étage est etcd. L'API server mesure la durée de ses propres appels :
`etcd_request_duration_seconds` donne 0,75 milliseconde en moyenne pour les lectures de
Pods. Si cette valeur grimpe, il faut regarder etcd lui-même. Chaque écriture n'est
confirmée qu'après l'écriture sur disque de son journal, le WAL, par un appel `fsync`.
La documentation d'etcd demande un p99 sous 10 millisecondes. Le laboratoire, sur un
disque de poste de travail, est entre 8 et 16 millisecondes au p99 : à la limite.
Un disque trop lent fait perdre ses battements de cœur au leader, et les élections
répétées se lisent dans `etcd_server_leader_changes_seen_total`.

La lecture se fait toujours de haut en bas. Des requêtes en file avec un etcd rapide
désignent un client trop bavard, que sa FlowSchema identifie. Un etcd lent, avec des
files vides, désigne le stockage, et ajouter des API servers n'y change rien.

## Vérifie-le toi-même

Ces commandes lisent seulement des métriques : elles ne chargent pas le cluster. Commence
par le nombre de requêtes en cours.

```bash
kubectl get --raw /metrics | grep -E '^apiserver_current_inflight_requests'
```

- `--raw /metrics` : lit le chemin `/metrics` de l'API server, ses métriques au format
  texte de Prometheus.
- `grep -E` : active les expressions régulières étendues ; `^` ancre le motif en début de
  ligne.

```console
apiserver_current_inflight_requests{request_kind="mutating"} 1
apiserver_current_inflight_requests{request_kind="readOnly"} 1
```

Lis l'histogramme de latence des LIST de Pods dans un namespace. Chaque ligne compte les
requêtes plus rapides que la borne `le`.

```bash
kubectl get --raw /metrics | grep -E '^apiserver_request_duration_seconds_bucket\{' | grep 'resource="pods",scope="namespace",subresource="",verb="LIST"' | sed 's/.*le=/le=/' | head -6
```

- `sed 's/.*le=/le=/'` : retire les étiquettes avant la borne pour ne garder que `le=` et
  le compte.
- `head -6` : garde les six premières bornes.

```console
le="0.005"} 38
le="0.025"} 40
le="0.05"} 40
le="0.1"} 41
le="0.2"} 41
le="0.4"} 41
```

Sur 41 requêtes, 38 ont pris moins de 5 ms. Mesure maintenant le temps passé dans
etcd pour les lectures de Pods, puis l'état des files de l'APF.

```bash
kubectl get --raw /metrics | grep -E '^etcd_request_duration_seconds_(sum|count)\{' | grep 'operation="get",resource="pods"'
kubectl get --raw /metrics | grep -E '^apiserver_flowcontrol_(rejected_requests_total|current_inqueue_requests)' | grep -v ' 0$'
kubectl get --raw /metrics | grep -E '^apiserver_flowcontrol_request_wait_duration_seconds_(sum|count)\{' | grep 'flow_schema="global-default"'
```

- `grep -v ' 0$'` : retire les lignes dont la valeur est zéro, pour ne voir que les files
  non vides et les rejets.

```console
etcd_request_duration_seconds_sum{group="",operation="get",resource="pods"} 0.42550611000000005
etcd_request_duration_seconds_count{group="",operation="get",resource="pods"} 571
apiserver_flowcontrol_request_wait_duration_seconds_sum{execute="true",flow_schema="global-default",priority_level="global-default"} 0.017547724999999986
apiserver_flowcontrol_request_wait_duration_seconds_count{execute="true",flow_schema="global-default",priority_level="global-default"} 463
```

La somme divisée par le compte donne 0,75 ms par lecture etcd et 0,038 ms d'attente APF.
La deuxième commande n'affiche rien : aucune file non vide, aucun rejet. Le compteur
`apiserver_flowcontrol_rejected_requests_total` n'apparaît d'ailleurs pas du tout dans
`/metrics` tant qu'aucune requête n'a été rejetée, parce qu'une série n'est créée qu'au
premier rejet. Regarde les FlowSchemas et les niveaux de priorité.

```bash
kubectl get flowschemas
kubectl get prioritylevelconfigurations
```

```console
NAME                           PRIORITYLEVEL     MATCHINGPRECEDENCE   DISTINGUISHERMETHOD   AGE    MISSINGPL
exempt                         exempt            1                    <none>                137m   False
probes                         exempt            2                    <none>                137m   False
system-leader-election         leader-election   100                  ByUser                137m   False
system-node-high               node-high         400                  ByUser                137m   False
system-nodes                   system            500                  ByUser                137m   False
kube-controller-manager        workload-high     800                  ByNamespace           137m   False
kube-scheduler                 workload-high     800                  ByNamespace           137m   False
kube-system-service-accounts   workload-high     900                  ByNamespace           137m   False
service-accounts               workload-low      9000                 ByUser                137m   False
global-default                 global-default    9900                 ByUser                137m   False
catch-all                      catch-all         10000                ByUser                137m   False
NAME              TYPE      NOMINALCONCURRENCYSHARES   QUEUES   HANDSIZE   QUEUELENGTHLIMIT   AGE
catch-all         Limited   5                          <none>   <none>     <none>             137m
exempt            Exempt    <none>                     <none>   <none>     <none>             137m
global-default    Limited   20                         128      6          50                 137m
leader-election   Limited   10                         16       4          50                 137m
node-high         Limited   40                         64       6          50                 137m
system            Limited   30                         64       6          50                 137m
workload-high     Limited   40                         128      6          50                 137m
workload-low      Limited   100                        128      6          50                 137m
```

Pour savoir dans quelle FlowSchema tombe ta propre requête, lis les en-têtes de la
réponse, puis retrouve l'objet par son UID.

```bash
kubectl get pods -n kube-system -v=8 2>&1 | grep 'X-Kubernetes-Pf'
kubectl get flowschemas,prioritylevelconfigurations -o custom-columns=NAME:.metadata.name,UID:.metadata.uid | grep -E 'a04691a1|ceed4771'
```

- `-n kube-system` : liste les Pods de ce namespace, une requête ordinaire.
- `-v=8` : niveau de verbosité qui affiche les en-têtes HTTP de la réponse.
- `2>&1` : envoie ces traces, écrites sur la sortie d'erreur, dans le tube.
- `-o custom-columns=...` : affiche le nom et l'UID de chaque objet.

```console
	X-Kubernetes-Pf-Flowschema-Uid: a04691a1-14c7-42ba-9386-0a8418be358b
	X-Kubernetes-Pf-Prioritylevel-Uid: ceed4771-0ce3-4b62-a304-4695ab5b0551
global-default                 a04691a1-14c7-42ba-9386-0a8418be358b
global-default                 ceed4771-0ce3-4b62-a304-4695ab5b0551
```

Ta requête, faite avec le compte administrateur du laboratoire, tombe dans
`global-default`. Lis enfin les métriques d'etcd, que le nœud de control plane de kind
publie en local sur le port 2381.

```bash
docker exec kubebank-control-plane curl -s http://127.0.0.1:2381/metrics | grep -E '^etcd_disk_wal_fsync_duration_seconds_bucket\{le="0.0(04|08|16)"\}|^etcd_disk_wal_fsync_duration_seconds_count|^etcd_server_leader_changes_seen_total|^etcd_mvcc_db_total_size_in_bytes'
```

- `docker exec kubebank-control-plane` : lance la commande dans le conteneur qui joue le
  nœud de control plane.
- `curl -s` : télécharge la page sans afficher de progression.

```console
etcd_disk_wal_fsync_duration_seconds_bucket{le="0.004"} 2695
etcd_disk_wal_fsync_duration_seconds_bucket{le="0.008"} 3090
etcd_disk_wal_fsync_duration_seconds_bucket{le="0.016"} 3577
etcd_disk_wal_fsync_duration_seconds_count 3577
etcd_mvcc_db_total_size_in_bytes 6.549504e+06
etcd_server_leader_changes_seen_total 1
```

Le p99 correspond à la 3 542e écriture sur 3 577 : elle se trouve entre les bornes de
8 et 16 ms. Le disque est à la limite de la recommandation, et le compteur de
changements de leader n'a bougé qu'une fois depuis le démarrage. La base fait 6,5 Mo.

## Idée reçue

« Des 429 de l'API server veulent dire qu'il est surchargé. » Un 429 de l'APF veut dire
qu'un niveau de priorité a épuisé ses sièges, pas que le serveur entier sature. Un seul
client bavard peut remplir le niveau `workload-low` pendant que les autres répondent
normalement. La métrique `apiserver_flowcontrol_rejected_requests_total` dit quel niveau
et quelle FlowSchema rejettent, ce qui désigne le coupable.

## Relances probables

- **Comment isoler un client trop bavard ?** Avec une FlowSchema qui le place dans un
  niveau de priorité à lui, avec peu de sièges, pour qu'il n'affame pas les autres. Le
  mécanisme est détaillé dans [[ext-apf]].
- **Etcd est lent : que fais-tu ?** Je vérifie la latence `fsync` et la taille de la
  base, je défragmente si elle a beaucoup grossi, et je donne à etcd un disque dédié et
  rapide. L'exploitation d'etcd, compaction et défragmentation comprises, est dans
  [[ops-etcd-production]].
- **Quelle requête coûte le plus cher ?** Un LIST sans sélecteur sur tout le cluster,
  surtout répété par un contrôleur mal écrit qui n'utilise pas de watch.

## Ce qui distingue une réponse senior

Un senior connaît les valeurs normales de son cluster avant l'incident : quelques
millisecondes par requête, un etcd sous la milliseconde, des files vides. Il lit des
percentiles dans les histogrammes plutôt que des moyennes, parce qu'une moyenne de
0,9 milliseconde peut cacher un p99 de plusieurs secondes. Il ne provoque pas de charge
pour tester un API server en production, et il sait que le p99 de `fsync` est le
premier chiffre à demander quand un leader etcd change souvent.

## Sources

- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#flowschema — API Priority and Fairness, section « FlowSchema » : les requêtes sont classées par `matchingPrecedence`, la première FlowSchema qui correspond l'emporte.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#metrics — API Priority and Fairness, section « Metrics » : `rejected_requests_total`, `current_inqueue_requests` et `request_wait_duration_seconds`.
- #link https://kubernetes.io/docs/reference/debug-cluster/flow-control/#response-headers — Flow control, section « Response headers » : les en-têtes `X-Kubernetes-PF-FlowSchema-UID` et `X-Kubernetes-PF-PriorityLevel-UID`.
- #link https://kubernetes.io/docs/reference/instrumentation/metrics/ — Kubernetes Metrics Reference : `apiserver_request_duration_seconds` et `etcd_request_duration_seconds`, latence des appels à etcd par opération et par type.
- #link https://etcd.io/docs/v3.7/faq/#what-does-the-etcd-warning-failed-to-send-out-heartbeat-on-time-mean — etcd FAQ : un disque lent fait manquer les battements de cœur, et le p99 de `wal_fsync_duration_seconds` doit rester sous 10 ms.
- #link https://etcd.io/docs/v3.7/metrics/ — etcd Metrics : `leader_changes_seen_total` et les métriques de disque.
- #link https://etcd.io/docs/v3.7/op-guide/maintenance/#defragmentation — etcd Maintenance, section « Defragmentation » : la défragmentation rend au système l'espace libéré dans la base.
