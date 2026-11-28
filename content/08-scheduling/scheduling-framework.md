---
id: sched-framework
titre: "Qu'est-ce que le scheduling framework, et comment adapter le scheduler à un besoin particulier ?"
niveau: 4
tags: [scheduler, plugins, profils, schedulinggates]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu vois le scheduler comme une chaîne d'étapes ouvertes à des plugins,
et que tu connais les moyens de le modifier, du moins coûteux au plus coûteux. La réponse
qui l'inquiète propose d'écrire un scheduler maison pour un besoin qu'un poids de plugin
ou un profil règle en dix lignes de configuration.

## Réponse en 30 secondes

Le scheduling framework est l'architecture interne de kube-scheduler : un cœur réduit, et
des plugins compilés dans le binaire qui s'accrochent à des points d'extension. Un Pod
passe par `PreEnqueue` et `QueueSort` pour entrer dans la file, puis par `Filter`, `Score`
et `Reserve` dans le cycle de scheduling, puis par `PreBind` et `Bind` dans le cycle de
binding. Tout ce qu'on connaît du scheduler est un plugin : taints, affinités,
répartition, préemption. Pour l'adapter, je commence par la configuration : activer ou
pondérer des plugins, et déclarer plusieurs profils que les Pods choisissent par
`schedulerName`. Un second scheduler ou un plugin maison ne viennent qu'ensuite. Les
`schedulingGates`, elles, retiennent un Pod avant la file tant qu'un contrôleur externe ne
les a pas retirées.

## Comprendre

Dans le laboratoire, le scheduler tourne avec sa configuration par défaut, que tu peux
lire sur son point d'accès `/configz`. Elle contient un seul profil, nommé
`default-scheduler`, et vingt plugins. Chaque comportement vu dans ce chapitre y figure
sous son nom : `TaintToleration`, `NodeAffinity`, `PodTopologySpread`, `InterPodAffinity`,
`DefaultPreemption`. Le schéma place les points d'extension dans l'ordre où un Pod les
traverse.

```diagram
type: blocks
caption: Un Pod traverse la file, puis le cycle de scheduling qui choisit un nœud, puis le cycle de binding qui applique ce choix. Chaque case est un point d'extension où des plugins s'exécutent.
nodes:
  - {id: pe, label: PreEnqueue, sub: "schedulingGates", at: [1, 1]}
  - {id: qs, label: QueueSort, sub: "tri par priorité", at: [2, 1]}
  - {id: pf, label: PostFilter, sub: "préemption", at: [1, 2], style: muted}
  - {id: f, label: "PreFilter, Filter", sub: "écarte des nœuds", at: [2, 2], style: accent}
  - {id: s, label: "PreScore, Score", sub: "note les nœuds restants", at: [3, 2]}
  - {id: r, label: "Reserve, Permit", sub: "réserve, peut retarder", at: [4, 2]}
  - {id: b, label: "PreBind, Bind", sub: "volumes, puis spec.nodeName", at: [4, 3]}
groups:
  - {label: "file d'attente", from: [1, 1], to: [2, 1]}
  - {label: "cycle de scheduling, un Pod à la fois", from: [1, 2], to: [4, 2]}
  - {label: "cycle de binding", from: [4, 3], to: [4, 3]}
edges:
  - pe -> qs
  - qs -> f
  - f --> pf: aucun nœud
  - f -> s
  - s -> r
  - r -> b
```

Un plugin implémente un ou plusieurs points d'extension. `NodeResourcesFit` agit à
`Filter` pour écarter les nœuds trop pleins et à `Score` pour préférer les moins engagés.
`VolumeBinding` agit à `Filter`, réserve le volume à `Reserve` et le lie à `PreBind`.
`DefaultPreemption` n'est appelé qu'à `PostFilter`, quand le filtrage n'a rien laissé. À
`Score`, chaque plugin rend une note par nœud, et le scheduler additionne ces notes
multipliées par le poids du plugin : dans le laboratoire, `TaintToleration` pèse 3,
`NodeAffinity` et `PodTopologySpread` pèsent 2, `NodeResourcesFit` pèse 1.

Les deux cycles n'ont pas le même régime. Les cycles de scheduling s'exécutent l'un après
l'autre, parce que chaque décision doit tenir compte de la précédente. Les cycles de
binding peuvent s'exécuter en parallèle : attacher un volume ou écrire dans l'API prend du
temps, et le Pod suivant n'a pas à attendre. Entre les deux, le scheduler tient la place
pour prise et `Reserve` en avertit les plugins qui gardent un état, pour que le Pod
suivant ne reçoive pas la même.

Pour adapter le comportement, quatre moyens existent, du plus léger au plus lourd. Le
premier est le fichier `KubeSchedulerConfiguration`, passé par `--config` : désactiver un
plugin, changer un poids, régler ses arguments, par exemple faire noter `NodeResourcesFit`
en `MostAllocated` pour tasser les Pods au lieu de les étaler. Le deuxième est le
**profil** : la même instance du scheduler porte plusieurs configurations nommées, et un
Pod choisit la sienne par `spec.schedulerName`. Les profils partagent la file et le cache,
donc ils ne se contredisent jamais. Le troisième est un second scheduler, déployé à part.
Deux processus ne se coordonnent pas : ils peuvent promettre la même place à deux Pods, et
la documentation demande de leur donner des ensembles de nœuds disjoints. Le quatrième
est d'écrire un plugin, ce qui oblige à compiler et maintenir son propre binaire.

Les `schedulingGates` sont un mécanisme distinct, côté Pod. Un Pod créé avec une liste de
gates est arrêté à `PreEnqueue` : il n'entre pas dans la file active, le scheduler ne
tente rien, et son statut affiche `SchedulingGated`. Un contrôleur externe, par exemple
celui qui gère une file de traitements, retire les gates quand il juge le Pod prêt. On peut
retirer une gate à tout moment, jamais en ajouter après la création.

## Vérifie-le toi-même

Lis d'abord la ligne de commande du scheduler : il tourne sans fichier de configuration,
donc avec les valeurs par défaut.

```bash
kubectl -n kube-system get pod kube-scheduler-kubebank-control-plane \
  -o jsonpath='{range .spec.containers[0].command[*]}{@}{"\n"}{end}'
```

- `-n kube-system` : le namespace des composants du cluster.
- `-o jsonpath='{range ...}{@}{"\n"}{end}'` : affiche chaque élément de la commande du
  conteneur sur sa ligne.

```console
kube-scheduler
--authentication-kubeconfig=/etc/kubernetes/scheduler.conf
--authorization-kubeconfig=/etc/kubernetes/scheduler.conf
--bind-address=127.0.0.1
--kubeconfig=/etc/kubernetes/scheduler.conf
--leader-elect=true
```

Le scheduler expose sa configuration effective sur `/configz` et ses métriques sur
`/metrics`, en HTTPS sur le port 10259 du nœud du control plane. Crée un compte de service
autorisé à lire ces deux chemins, et range un jeton dans une variable.

```bash
kubectl create namespace demo-sched
kubectl -n demo-sched create serviceaccount lecteur
kubectl apply -f - <<'EOF'
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: sched-lecture-scheduler
rules:
- nonResourceURLs: ["/configz", "/metrics"]
  verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: sched-lecture-scheduler
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: sched-lecture-scheduler
subjects:
- kind: ServiceAccount
  name: lecteur
  namespace: demo-sched
EOF
TOKEN=$(kubectl -n demo-sched create token lecteur)
```

- `-n demo-sched` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `create token lecteur` : demande à l'API un jeton à durée limitée pour ce compte de
  service.

```bash
docker exec kubebank-control-plane curl -sk -H "Authorization: Bearer $TOKEN" https://127.0.0.1:10259/configz \
  | jq -r '.componentconfig.profiles[] | "profil \(.schedulerName)", (.plugins.multiPoint.enabled[] | "\(.weight) \(.name)")'
```

- `docker exec kubebank-control-plane` : exécute curl dans le nœud du control plane, où le
  scheduler écoute sur `127.0.0.1`.
- `-sk` : regroupe deux options de curl. `-s` supprime la barre de progression ; `-k`
  accepte le certificat du scheduler, qui n'est pas signé par une autorité que curl
  connaît.
- `-H "Authorization: Bearer $TOKEN"` : présente le jeton du compte de service.
- `jq -r '...'` : extrait du JSON le nom de chaque profil, puis le poids et le nom de
  chaque plugin activé ; `-r` affiche le texte sans guillemets.

```console
profil default-scheduler
0 SchedulingGates
0 PrioritySort
0 NodeName
0 NodeUnschedulable
3 TaintToleration
2 NodeAffinity
0 NodePorts
1 NodeResourcesFit
0 VolumeRestrictions
0 NodeVolumeLimits
0 VolumeBinding
0 VolumeZone
2 PodTopologySpread
2 InterPodAffinity
2 DynamicResources
0 DefaultPreemption
1 NodeResourcesBalancedAllocation
1 ImageLocality
0 DefaultBinder
0 NodeDeclaredFeatures
```

Un poids de 0 signale un plugin qui ne note pas : il filtre, trie ou lie. Crée maintenant
un Pod retenu par une gate, attends trois secondes, et prédis ce que le scheduler en dit.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: attente
spec:
  schedulingGates:
  - name: example.com/feu-vert
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
EOF
sleep 3
kubectl -n demo-sched get pod attente -o wide
kubectl -n demo-sched get events --field-selector involvedObject.name=attente
docker exec kubebank-control-plane curl -sk -H "Authorization: Bearer $TOKEN" https://127.0.0.1:10259/metrics \
  | grep '^scheduler_pending_pods'
```

- `sleep 3` : laisse au scheduler trois secondes, pendant lesquelles il pourrait tenter
  quelque chose.
- `-o wide` : ajoute les colonnes du nœud.
- `--field-selector involvedObject.name=attente` : ne garde que les événements de ce Pod.
- `grep '^scheduler_pending_pods'` : ne garde que la métrique des Pods en attente, par file.

```console
NAME      READY   STATUS            RESTARTS   AGE   IP       NODE     NOMINATED NODE   READINESS GATES
attente   0/1     SchedulingGated   0          3s    <none>   <none>   <none>           <none>
No resources found in demo-sched namespace.
scheduler_pending_pods{queue="active"} 0
scheduler_pending_pods{queue="backoff"} 0
scheduler_pending_pods{queue="gated"} 1
scheduler_pending_pods{queue="incomplete"} 0
scheduler_pending_pods{queue="pending"} 0
scheduler_pending_pods{queue="unschedulable"} 0
```

Aucun événement, puisque le scheduler n'a rien tenté, et un Pod compté dans la file
`gated`. Retire la gate comme le ferait un contrôleur.

```bash
kubectl -n demo-sched patch pod attente --type=json -p '[{"op":"remove","path":"/spec/schedulingGates"}]'
kubectl -n demo-sched wait --for=condition=Ready pod/attente --timeout=60s
kubectl -n demo-sched get events --field-selector involvedObject.name=attente \
  -o custom-columns=SOURCE:.reportingComponent,REASON:.reason
```

- `--type=json` : le correctif est une liste d'opérations JSON Patch.
- `-p '[{"op":"remove",...}]'` : retire le champ `spec.schedulingGates`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : pas plus de
  soixante secondes.
- `-o custom-columns=...` : affiche l'émetteur et la raison de chaque événement.

```console
pod/attente patched
pod/attente condition met
SOURCE              REASON
default-scheduler   Scheduled
kubelet             Pulled
kubelet             Created
kubelet             Started
```

Termine par les compteurs du framework : une ligne par point d'extension traversé avec
succès depuis le démarrage du scheduler.

```bash
docker exec kubebank-control-plane curl -sk -H "Authorization: Bearer $TOKEN" https://127.0.0.1:10259/metrics \
  | grep '^scheduler_framework_extension_point_duration_seconds_count' | grep Success
```

- `grep Success` : ne garde que les passages réussis.

```console
scheduler_framework_extension_point_duration_seconds_count{extension_point="Bind",profile="default-scheduler",status="Success"} 56
scheduler_framework_extension_point_duration_seconds_count{extension_point="Filter",profile="default-scheduler",status="Success"} 62
scheduler_framework_extension_point_duration_seconds_count{extension_point="Permit",profile="default-scheduler",status="Success"} 56
scheduler_framework_extension_point_duration_seconds_count{extension_point="PostBind",profile="default-scheduler",status="Success"} 56
scheduler_framework_extension_point_duration_seconds_count{extension_point="PreBind",profile="default-scheduler",status="Success"} 56
scheduler_framework_extension_point_duration_seconds_count{extension_point="PreEnqueue",profile="default-scheduler",status="Success"} 63
scheduler_framework_extension_point_duration_seconds_count{extension_point="PreFilter",profile="default-scheduler",status="Success"} 62
scheduler_framework_extension_point_duration_seconds_count{extension_point="PreScore",profile="default-scheduler",status="Success"} 42
scheduler_framework_extension_point_duration_seconds_count{extension_point="Reserve",profile="default-scheduler",status="Success"} 56
scheduler_framework_extension_point_duration_seconds_count{extension_point="Score",profile="default-scheduler",status="Success"} 42
scheduler_framework_extension_point_duration_seconds_count{extension_point="Sign",profile="default-scheduler",status="Success"} 65
```

Tes nombres seront différents, mais ils se lisent de la même façon. `Filter` dépasse
`Bind` : certains Pods ont été filtrés sans jamais être liés. `PostFilter` n'a aucune ligne
de succès : aucune préemption n'a abouti sur ce laboratoire. `Score` est en dessous de
`Bind`, parce que la notation est sautée quand le filtrage ne laisse qu'un seul nœud. La
ligne `Sign` ne correspond à aucun point de la configuration : c'est la signature que le
scheduler calcule pour chaque Pod afin de reconnaître les Pods équivalents et de réutiliser
un résultat de placement, la fonction `OpportunisticBatching`, en beta. Supprime le
namespace et les deux objets de portée cluster.

```bash
kubectl delete namespace demo-sched
kubectl delete clusterrole,clusterrolebinding sched-lecture-scheduler
```

## Idée reçue

« Pour un placement spécial, il faut écrire son propre scheduler. » Presque jamais. La
quasi-totalité des besoins se règle dans l'ordre suivant : un champ du Pod, puis un poids
ou un argument de plugin, puis un profil. Un second scheduler apporte un problème que les
profils n'ont pas : deux processus qui décident sans se voir peuvent surcharger le même
nœud. La documentation elle-même prévient que remplacer le scheduler est un chantier
important dont presque personne n'a besoin.

## Relances probables

- **Quelle différence entre un profil et un second scheduler ?** Un profil est une
  configuration de plus dans le même processus, avec la même file et le même cache. Un
  second scheduler est un autre processus, à déployer, à surveiller et à cantonner à ses
  propres nœuds. Dans les deux cas, le Pod choisit par `spec.schedulerName`.
- **Que devient un Pod dont le `schedulerName` ne correspond à rien ?** Il reste `Pending`
  sans aucun événement, parce qu'aucun scheduler ne le prend en charge, voir
  [[sched-pod-pending]].
- **À quoi servent les `schedulingGates` en pratique ?** À laisser un contrôleur décider du
  moment où un Pod devient candidat, sans encombrer le scheduler de Pods qu'il ne peut pas
  encore placer. Tant que le Pod est retenu, on peut encore resserrer son `nodeSelector`
  ou son affinité.
- **Où se situe la préemption dans cette chaîne ?** À `PostFilter`, par le plugin
  `DefaultPreemption`, voir [[sched-priorite-preemption]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre le coût de chaque option. Un poids ou un profil se change dans
un fichier et se teste en une heure. Un plugin maison impose de recompiler le scheduler à
chaque version de Kubernetes et de porter son astreinte. Elle sait aussi lire le scheduler
en production : `scheduler_pending_pods` par file sépare les Pods retenus par une gate des
Pods réellement implaçables, et `scheduler_plugin_execution_duration_seconds` désigne le
plugin qui ralentit tout, souvent l'affinité entre Pods sur un grand cluster. Elle connaît
la limite des extenders, ces webhooks appelés par le scheduler : ils n'interviennent qu'au
filtrage et à la notation. Elle suit enfin ce qui bouge : en v1.37, la configuration
affiche des points `placementGenerate` et `placementScore` vides, réservés au placement
d'un groupe de Pods d'un seul bloc, une fonction en beta et désactivée par défaut.

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/#interfaces — Scheduling Framework, section « Interfaces » : la liste des points d'extension, de `PreEnqueue` à `PostBind`, et le rôle de chacun.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/#scheduling-cycle-binding-cycle — Scheduling Framework, section « Scheduling cycle & binding cycle » : les cycles de scheduling sont exécutés en série, les cycles de binding peuvent l'être en parallèle.
- #link https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins — Scheduler Configuration, section « Scheduling plugins » : les plugins par défaut et les points d'extension de chacun, dont les stratégies de `NodeResourcesFit`.
- #link https://kubernetes.io/docs/reference/scheduling/config/#multiple-profiles — Scheduler Configuration, section « Multiple profiles » : plusieurs profils dans une instance, choisis par `spec.schedulerName`, avec le même plugin de tri de file.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/running-multiple-schedulers/ — Running multiple schedulers : les profils partagent file et cache, des instances séparées ne se coordonnent pas et doivent viser des nœuds disjoints.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-scheduling-readiness/ — Pod Scheduling Readiness : les `schedulingGates`, l'état `SchedulingGated`, le retrait sans ajout possible, la métrique `scheduler_pending_pods` et les directives qu'on peut resserrer sur un Pod retenu.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduler-perf-tuning/#enabling-opportunistic-batching — Scheduler Performance Tuning, section « Enabling Opportunistic Batching » : la réutilisation des résultats pour les Pods équivalents et le point d'extension `Signature`.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/scheduler/schedule_one.go — Code du scheduler à l'étiquette v1.37.0, fonction `schedulePod` : quand le filtrage ne laisse qu'un nœud faisable (`len(feasibleNodes) == 1`), ce nœud est retenu directement, sans passer par la notation.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/#scheduling-extensions — Extending Kubernetes, section « Scheduling extensions » : remplacer le scheduler est un chantier important, et un extender n'agit que sur le filtrage et la notation.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/gang-scheduling/ — Gang Scheduling : le placement tout ou rien d'un groupe de Pods, soumis au feature gate `GenericWorkload`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `GenericWorkload` est en beta depuis la v1.37, désactivé par défaut.
