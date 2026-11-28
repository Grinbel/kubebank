---
id: ext-apf
titre: "Comment API Priority and Fairness protège-t-il l'API server d'un client trop bavard ?"
niveau: 4
tags: [apf, api-server, surcharge, flowschema]
verifie: cluster
---

## Ce que l'intervieweur cherche

Un operator mal écrit qui liste tous les Pods en boucle peut étouffer un control plane.
Le jury veut savoir si tu connais le mécanisme qui l'en empêche, et si tu sais lire un
code 429 autrement que comme « l'API est lente ». La réponse qui l'inquiète ne connaît que
les deux anciens plafonds globaux de requêtes simultanées.

## Réponse en 30 secondes

API Priority and Fairness, ou APF, répartit la capacité de l'API server entre des niveaux
de priorité isolés. Chaque requête est classée par un FlowSchema, d'après qui la fait et
ce qu'elle vise, et rangée dans un niveau. Chaque niveau dispose d'un nombre de sièges,
c'est-à-dire de requêtes exécutées en même temps. L'élection de leader, les kubelets, les
contrôleurs natifs et les Pods ordinaires ont chacun le leur, donc un Pod qui inonde l'API
ne prive pas les kubelets. Dans un niveau, les requêtes sont réparties en flux, par
utilisateur ou par namespace, et servies équitablement depuis des files d'attente.
Quand un niveau déborde, la requête attend, puis reçoit un code 429. Les métriques
`apiserver_flowcontrol` disent quel flux est limité.

## Comprendre

Sur le laboratoire, une requête lancée avec le kubeconfig d'administration revient avec
deux en-têtes qui nomment son classement : FlowSchema `global-default`, niveau
`global-default`. La même requête faite au nom d'un ServiceAccount est classée par le
FlowSchema `service-accounts` dans le niveau `workload-low`. L'API server a trié les deux
appels avant de les exécuter, et ne leur accorde pas la même réserve de capacité.

```diagram
type: blocks
caption: Chaque requête est classée par le premier FlowSchema qui lui correspond, puis attend un siège dans son niveau de priorité. Chaque niveau a ses sièges, donc un niveau saturé n'affame pas les autres.
nodes:
  - {id: op, label: operator, sub: "un ServiceAccount", at: [1, 1], style: ext}
  - {id: kcm, label: controller-manager, sub: "contrôleurs natifs", at: [1, 2], style: ext}
  - {id: user, label: kubectl, sub: "un utilisateur", at: [1, 3], style: ext}
  - {id: fs, label: FlowSchemas, sub: "premier qui correspond", at: [2, 2], style: accent}
  - {id: low, label: workload-low, sub: "245 sièges", at: [3, 1]}
  - {id: high, label: workload-high, sub: "98 sièges", at: [3, 2]}
  - {id: gd, label: global-default, sub: "49 sièges", at: [3, 3]}
  - {id: exec, label: exécution, sub: "le traitement réel", at: [4, 2]}
groups:
  - {label: kube-apiserver, from: [2, 1], to: [4, 3]}
edges:
  - op -> fs
  - kcm -> fs
  - user -> fs
  - fs -> low
  - fs -> high
  - fs -> gd
  - low -> exec
  - high -> exec
  - gd -> exec
```

Le problème de départ est celui d'une ressource partagée. L'API server limite le nombre
de requêtes qu'il traite en même temps, par deux options de démarrage, 400 lectures et 200
écritures par défaut. Avec ce seul plafond global, un client défaillant qui occupe toutes
les places empêche les kubelets de renouveler le bail qui prouve que leur nœud est vivant,
et les contrôleurs de garder l'élection qui désigne leur instance active, et la panne d'un composant devient celle du cluster. APF, stable depuis
Kubernetes 1.29, additionne ces deux plafonds et découpe le total.

Le découpage se fait avec deux types d'objets. Un PriorityLevelConfiguration définit un
niveau de priorité et sa part du total, exprimée en parts relatives : sur le laboratoire,
`workload-low` reçoit 100 parts, ce qui donne 245 sièges sur 602. Un FlowSchema dit
quelles requêtes vont dans quel niveau, d'après le sujet, le verbe et la ressource. Les
FlowSchemas sont essayés par `matchingPrecedence` croissant, et le premier qui correspond
l'emporte. La configuration par défaut réserve ainsi un niveau à l'élection de leader, un
aux battements de cœur des nœuds, un aux contrôleurs natifs, et range tous les autres
ServiceAccounts dans `workload-low`.

L'isolation entre niveaux n'est que la moitié du mécanisme. Dans un même niveau, cent
operators partagent les mêmes sièges. APF y distingue des flux : un flux est un FlowSchema
combiné à un critère, l'utilisateur ou le namespace. Chaque flux est réparti sur quelques
files parmi toutes celles du niveau, par une technique appelée shuffle sharding, et les
files sont servies équitablement. Un client qui envoie mille requêtes remplit ses propres
files, et un client sobre garde de fortes chances d'en avoir une libre.

Une requête qui ne trouve pas de siège attend donc dans une file. Si la file est pleine,
ou si l'attente dure trop, l'API server répond 429, Too Many Requests. Un niveau peut
aussi être configuré pour rejeter sans file d'attente. Deux raffinements complètent le
tableau. Une requête ne coûte pas toujours un siège : une liste que le serveur estime très
volumineuse en occupe plusieurs. Et un niveau peu chargé prête temporairement des sièges
aux niveaux saturés, dans des bornes fixées par sa configuration.

Certaines requêtes échappent à tout cela : le niveau `exempt` sert le groupe
`system:masters` et les sondes de santé, pour qu'une mauvaise configuration d'APF ne
puisse pas verrouiller le cluster.

## Vérifie-le toi-même

La première partie est en lecture seule. Affiche les niveaux de priorité, puis le nombre de
sièges que chacun reçoit.

```bash
kubectl get prioritylevelconfigurations
kubectl get --raw /metrics | grep '^apiserver_flowcontrol_nominal_limit_seats'
```

- `--raw /metrics` : lit le point d'accès des métriques de l'API server ; `grep` ne garde
  que les lignes de la métrique voulue.

```console
NAME              TYPE      NOMINALCONCURRENCYSHARES   QUEUES   HANDSIZE   QUEUELENGTHLIMIT   AGE
catch-all         Limited   5                          <none>   <none>     <none>             73m
exempt            Exempt    <none>                     <none>   <none>     <none>             73m
global-default    Limited   20                         128      6          50                 73m
leader-election   Limited   10                         16       4          50                 73m
node-high         Limited   40                         64       6          50                 73m
system            Limited   30                         64       6          50                 73m
workload-high     Limited   40                         128      6          50                 73m
workload-low      Limited   100                        128      6          50                 73m
apiserver_flowcontrol_nominal_limit_seats{priority_level="catch-all"} 13
apiserver_flowcontrol_nominal_limit_seats{priority_level="exempt"} 0
apiserver_flowcontrol_nominal_limit_seats{priority_level="global-default"} 49
apiserver_flowcontrol_nominal_limit_seats{priority_level="leader-election"} 25
apiserver_flowcontrol_nominal_limit_seats{priority_level="node-high"} 98
apiserver_flowcontrol_nominal_limit_seats{priority_level="system"} 74
apiserver_flowcontrol_nominal_limit_seats{priority_level="workload-high"} 98
apiserver_flowcontrol_nominal_limit_seats{priority_level="workload-low"} 245
```

Les parts totalisent 245, et les sièges 602 : les 600 des deux plafonds par défaut, aux
arrondis près. Affiche maintenant les règles de classement.

```bash
kubectl get flowschemas
```

```console
NAME                           PRIORITYLEVEL     MATCHINGPRECEDENCE   DISTINGUISHERMETHOD   AGE   MISSINGPL
exempt                         exempt            1                    <none>                73m   False
probes                         exempt            2                    <none>                73m   False
system-leader-election         leader-election   100                  ByUser                73m   False
system-node-high               node-high         400                  ByUser                73m   False
system-nodes                   system            500                  ByUser                73m   False
kube-controller-manager        workload-high     800                  ByNamespace           73m   False
kube-scheduler                 workload-high     800                  ByNamespace           73m   False
kube-system-service-accounts   workload-high     900                  ByNamespace           73m   False
service-accounts               workload-low      9000                 ByUser                73m   False
global-default                 global-default    9900                 ByUser                73m   False
catch-all                      catch-all         10000                ByUser                73m   False
```

La liste est triée par priorité de correspondance. Demande à l'API server comment il
classe ta propre requête, puis la même requête faite au nom d'un ServiceAccount. Prédis
les deux FlowSchemas.

```bash
kubectl -n demo-ext get configmaps -v=8 2>&1 | grep -i 'X-Kubernetes-Pf'
kubectl -n demo-ext get configmaps -v=8 --as=system:serviceaccount:demo-ext:default 2>&1 \
  | grep -i 'X-Kubernetes-Pf'
kubectl get flowschemas -o custom-columns=NAME:.metadata.name,UID:.metadata.uid
kubectl auth whoami -o jsonpath='{.status.userInfo.username}{"  "}{.status.userInfo.groups}{"\n"}'
```

- `-n demo-ext` : un namespace quelconque, ici celui du chapitre.
- `-v=8` : niveau de journalisation qui affiche les en-têtes de la réponse HTTP.
- `2>&1` : joint la sortie d'erreur, où s'écrit ce journal, à la sortie standard.
- `-i` : `grep` ignore la casse.
- `--as=...` : fait la requête au nom d'un autre sujet, ici le ServiceAccount `default`.
- `-o custom-columns=...` : affiche le nom et l'UID de chaque FlowSchema.
- `-o jsonpath='...'` : réduit la réponse de `kubectl auth whoami` au nom et aux groupes
  sous lesquels l'API server t'a authentifié.

```console
	X-Kubernetes-Pf-Flowschema-Uid: a04691a1-14c7-42ba-9386-0a8418be358b
	X-Kubernetes-Pf-Prioritylevel-Uid: ceed4771-0ce3-4b62-a304-4695ab5b0551
	X-Kubernetes-Pf-Flowschema-Uid: a42c370d-cd18-4a60-9783-35d515087973
	X-Kubernetes-Pf-Prioritylevel-Uid: 21d02383-83ce-4148-a500-c3a4ad8b348f
NAME                           UID
global-default                 a04691a1-14c7-42ba-9386-0a8418be358b
service-accounts               a42c370d-cd18-4a60-9783-35d515087973
kubernetes-admin  ["kubeadm:cluster-admins","system:authenticated"]
```

Le kubeconfig d'administration du laboratoire tombe dans `global-default`, et non dans
`exempt` : son certificat appartient au groupe `kubeadm:cluster-admins`, pas à
`system:masters`. Le ServiceAccount tombe dans `service-accounts`, donc dans
`workload-low`, comme tout operator déployé sans réglage.

La seconde partie provoque des rejets. Fais-la sur un laboratoire à toi, pas sur un
cluster partagé. Crée un ServiceAccount autorisé à lister les ConfigMaps, un niveau de
priorité très étroit sans file d'attente, et le FlowSchema qui y envoie ce compte. La
première commande échoue sans conséquence si le namespace `demo-ext` existe déjà.

```bash
kubectl create namespace demo-ext
kubectl -n demo-ext create serviceaccount bavard
kubectl -n demo-ext create role lecteur --verb=list --resource=configmaps
kubectl -n demo-ext create rolebinding bavard-lecteur --role=lecteur --serviceaccount=demo-ext:bavard
kubectl apply -f - <<'EOF'
apiVersion: flowcontrol.apiserver.k8s.io/v1
kind: PriorityLevelConfiguration
metadata:
  name: ext-etroit
spec:
  type: Limited
  limited:
    nominalConcurrencyShares: 1
    lendablePercent: 0
    borrowingLimitPercent: 0
    limitResponse:
      type: Reject
---
apiVersion: flowcontrol.apiserver.k8s.io/v1
kind: FlowSchema
metadata:
  name: ext-bavard
spec:
  matchingPrecedence: 1000
  priorityLevelConfiguration:
    name: ext-etroit
  distinguisherMethod:
    type: ByUser
  rules:
    - subjects:
        - kind: ServiceAccount
          serviceAccount:
            namespace: demo-ext
            name: bavard
      resourceRules:
        - verbs: ["*"]
          apiGroups: ["*"]
          resources: ["*"]
          namespaces: ["*"]
EOF
```

- `--verb=list`, `--resource=configmaps` : le seul droit accordé par le rôle.
- `--role=lecteur`, `--serviceaccount=demo-ext:bavard` : lient ce rôle au ServiceAccount.
- `-f -` : lit les deux manifestes sur l'entrée standard, entre les deux `EOF`.

Attends une quinzaine de secondes que l'API server applique la configuration, puis lance
300 requêtes au nom de ce compte, 60 à la fois, et compte les codes de retour.

```bash
kubectl get --raw /metrics | grep '^apiserver_flowcontrol_nominal_limit_seats{priority_level="ext-etroit"}'
SERVER=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')
TOKEN=$(kubectl -n demo-ext create token bavard)
seq 300 | xargs -P 60 -I{} curl -sk -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $TOKEN" "$SERVER/api/v1/namespaces/demo-ext/configmaps" | sort | uniq -c
kubectl get --raw /metrics | grep '^apiserver_flowcontrol_rejected_requests_total'
```

- `--minify` : ne garde du kubeconfig que le contexte courant ; `-o jsonpath=...` en
  extrait l'adresse de l'API server.
- `create token bavard` : demande un jeton de courte durée pour le ServiceAccount.
- `-P 60` : `xargs` lance jusqu'à 60 commandes en parallèle ; `-I{}` lui fait lancer une
  commande par ligne reçue de `seq 300`.
- `-sk` : `curl` n'affiche pas de progression et ne vérifie pas le certificat du serveur.
- `-o /dev/null` : jette le corps de la réponse ; `-w '%{http_code}\n'` affiche le code HTTP.
- `-H` : ajoute l'en-tête qui porte le jeton.
- `-c` : `uniq` compte les lignes identiques, ici les codes de retour triés.

```console
apiserver_flowcontrol_nominal_limit_seats{priority_level="ext-etroit"} 3
    233 200
     67 429
apiserver_flowcontrol_rejected_requests_total{flow_schema="ext-bavard",priority_level="ext-etroit",reason="concurrency-limit"} 67
```

Le niveau n'a que 3 sièges : 67 requêtes sur 300 ont trouvé les sièges pris et ont reçu un
code 429. La métrique nomme le FlowSchema, le niveau et la raison. Pendant ce temps, les
commandes `kubectl` de ton compte, classées ailleurs, n'ont rien remarqué. Les nombres
varient d'un essai à l'autre. Supprime les objets créés ; la dernière commande retire aussi
ce que les autres questions du chapitre ont laissé dans `demo-ext`.

```bash
kubectl delete flowschema ext-bavard
kubectl delete prioritylevelconfiguration ext-etroit
kubectl delete namespace demo-ext
```

## Idée reçue

« Un code 429 de l'API server signifie que le cluster est surchargé. » Il signifie qu'un
niveau de priorité, ou un flux dans ce niveau, a dépassé sa part. L'expérience le montre :
un compte reçoit des 429 pendant que le reste de l'API répond normalement. Avant de
conclure à une surcharge, il faut lire `apiserver_flowcontrol_rejected_requests_total`,
qui dit quel FlowSchema est concerné et pourquoi.

## Relances probables

- **Dans quel niveau tombe un operator que tu déploies ?** Sauf s'il tourne dans
  `kube-system`, son ServiceAccount est classé par `service-accounts` dans `workload-low`,
  avec tous les autres Pods, séparés par utilisateur. Pour lui garantir ou lui retirer de
  la capacité, tu crées un FlowSchema de précédence plus forte.
- **Comment un contrôleur doit-il réagir à un 429 ?** En réessayant plus tard, avec un
  délai croissant. La documentation précise qu'APF est conçu pour des clients qui
  utilisent des informers et un backoff exponentiel. Voir [[ext-controleur]].
- **Les watches sont-ils comptés ?** Oui, mais seulement pendant leur phase initiale : un
  watch libère son siège une fois la rafale de départ envoyée. Les exécutions de commande
  et les suivis de journaux, eux, échappent à APF.
- **Que se passe-t-il si l'API server est indisponible et non saturé ?** C'est un autre
  sujet, traité dans [[arch-panne-control-plane]].

## Ce qui distingue une réponse senior

Une réponse senior relie APF à la conception des clients. Elle sait qu'une liste complète
de dix mille objets coûte plusieurs sièges, donc qu'un contrôleur doit lire dans le cache
de son informer et non lister à chaque passage. Elle surveille trois séries par niveau :
les rejets, la longueur des files avec `apiserver_flowcontrol_current_inqueue_requests`,
et le temps d'attente avec `apiserver_flowcontrol_request_wait_duration_seconds`, parce
qu'une file qui s'allonge précède les rejets. Elle hésite avant de créer un niveau dédié :
chaque niveau ajouté réduit la part des autres, puisque les sièges sont répartis en
proportion des parts. Elle cite enfin le chemin de diagnostic lu sur le laboratoire : les
en-têtes `X-Kubernetes-PF-*` d'une réponse disent comment une requête a été classée, et
`/debug/api_priority_and_fairness/dump_priority_levels` donne l'état de chaque niveau à
l'instant présent.

## Sources

- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/ — API Priority and Fairness : stable depuis la v1.29 ; les limites globales `--max-requests-inflight` et `--max-mutating-requests-inflight` ne suffisent pas ; conçu pour des clients à informers et backoff ; les watches comptés, pas les requêtes longues.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#priority-levels — même page, section « Priority Levels » : la somme des deux plafonds est répartie entre niveaux isolés, qui peuvent se prêter de la capacité.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#seats-occupied-by-a-request — même page, section « Seats Occupied by a Request » : la notion de siège, et les listes volumineuses qui en occupent plusieurs.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#queuing — même page, section « Queuing » : les flux, le critère de distinction et le shuffle sharding.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#flowschema — même page, section « FlowSchema » : l'ordre par `matchingPrecedence`, le premier qui correspond l'emporte.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#defaults — même page, section « Defaults » : les niveaux `exempt`, `catch-all` et les six niveaux suggérés, dont `workload-low` pour les ServiceAccounts.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/#metrics — même page, section « Metrics » : les métriques `apiserver_flowcontrol_*` et les raisons de rejet.
- #link https://kubernetes.io/docs/reference/debug-cluster/flow-control/ — Flow control (débogage) : les en-têtes `X-Kubernetes-PF-FlowSchema-UID` et `X-Kubernetes-PF-PriorityLevel-UID`, et les points d'accès `/debug/api_priority_and_fairness/`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : valeurs par défaut de `--max-requests-inflight` (400) et `--max-mutating-requests-inflight` (200).
- #link https://kubernetes.io/docs/setup/production-environment/tools/kubeadm/create-cluster-kubeadm/ — Creating a cluster with kubeadm : le certificat d'`admin.conf` appartient au groupe `kubeadm:cluster-admins`, celui de `super-admin.conf` à `system:masters`.
