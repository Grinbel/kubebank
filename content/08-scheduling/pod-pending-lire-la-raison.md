---
id: sched-pod-pending
titre: "Un Pod reste Pending : comment trouves-tu la raison ?"
niveau: 2
tags: [pending, diagnostic, evenements, scheduler]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une méthode, pas une liste de causes. Il vérifie que tu sais séparer un Pod
que le scheduler n'a pas placé d'un Pod placé qui ne démarre pas, puis lire le message
`FailedScheduling` mot à mot. La réponse qui l'inquiète est « il manque des ressources »,
donnée avant d'avoir regardé quoi que ce soit.

## Réponse en 30 secondes

`Pending` signifie que le Pod est accepté par l'API mais qu'un de ses conteneurs n'est pas
encore lancé. Je regarde d'abord si le Pod a un nœud. S'il en a un, le scheduler a fait son
travail et le blocage est sur le nœud : image introuvable, volume, conteneur d'init. S'il
n'en a pas, je lis l'événement `FailedScheduling` avec `kubectl describe pod`. Son message
commence par « 0/N nodes are available », puis compte les nœuds écartés pour chaque
raison : ressources insuffisantes, taint non toléré, affinité non satisfaite, volume
manquant. Chaque raison désigne la règle à corriger. Et si le Pod n'a ni nœud ni
événement, aucun scheduler ne s'en occupe : il attend derrière une `schedulingGate` ou
nomme un scheduler qui n'existe pas.

## Comprendre

Dans le laboratoire, tu crées cinq Pods cassés de cinq façons différentes. Tous les cinq
sont dans la phase `Pending`, et pourtant un seul manque de ressources. La phase est donc
un symptôme trop large pour conclure : la documentation la définit comme le temps passé à
attendre un nœud, mais aussi le temps passé à télécharger les images. Deux questions,
dans l'ordre du schéma, suffisent à classer n'importe quel cas.

```diagram
type: blocks
caption: Un Pod Pending se diagnostique en deux questions. Le nœud dit qui est responsable, l'événement FailedScheduling dit pourquoi.
nodes:
  - {id: p, label: Pod Pending, at: [1, 1], style: ext}
  - {id: q1, label: "spec.nodeName ?", sub: "le Pod a-t-il un nœud", at: [2, 1], style: accent}
  - {id: k, label: "regarde le nœud", sub: "image, volume, init, sandbox", at: [3, 1]}
  - {id: q2, label: "FailedScheduling ?", sub: "événement du scheduler", at: [2, 2]}
  - {id: f, label: "lis le message", sub: "une raison par groupe de nœuds", at: [3, 2]}
  - {id: n, label: "aucun scheduler", sub: "gate, schedulerName, panne", at: [2, 3]}
edges:
  - p -> q1
  - q1 -> k: rempli
  - q1 -> q2: vide
  - q2 -> f: oui
  - q2 -> n: non
```

Quand `spec.nodeName` est rempli, le scheduler a terminé. Le Pod `image` du laboratoire
est dans ce cas : il a un nœud, sa condition `PodScheduled` vaut `True`, et c'est le
kubelet qui signale qu'il ne peut pas tirer l'image. La colonne `STATUS` de
`kubectl get pods` affiche alors `ImagePullBackOff`, mais la phase reste `Pending`. Le
diagnostic se poursuit dans les événements du kubelet, et non plus dans ceux du
scheduler.

Quand le nœud est vide et qu'un événement `FailedScheduling` existe, tout est dans son
message. Prends celui du Pod `gros`, qui réserve mille cœurs et mille gibioctets :

```text
0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu, 3 Insufficient memory. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

« 0/4 nodes are available » dit qu'aucun des quatre nœuds n'a passé le filtrage. La suite
donne, pour chaque raison, le nombre de nœuds concernés. Un nœud est écarté par le taint
du control plane, ce qui est normal et apparaît dans tous les messages du laboratoire.
Trois nœuds manquent de CPU et les trois mêmes manquent de mémoire : un nœud peut compter
pour plusieurs raisons, donc la somme dépasse parfois le nombre de nœuds. La seconde
phrase, après « preemption: », rapporte une autre tentative : le scheduler a cherché si
l'expulsion de Pods moins prioritaires libérerait une place, et il conclut que non.

| Fragment du message | Règle en cause |
|---|---|
| `Insufficient cpu`, `Insufficient memory` | les requests du Pod dépassent ce qui reste libre sur le nœud |
| `had untolerated taint(s)` | un taint du nœud que le Pod ne tolère pas |
| `didn't match Pod's node affinity/selector` | `nodeSelector` ou node affinity requise |
| `didn't match pod anti-affinity rules` | anti-affinité requise entre Pods |
| `didn't match pod topology spread constraints` | contrainte de répartition en `DoNotSchedule` |
| `were unschedulable` | nœud cordonné |
| `persistentvolumeclaim "…" not found` | le volume demandé n'existe pas |

Reste le cas sans nœud et sans événement. Le Pod `orphelin` nomme dans `schedulerName` un
scheduler qui n'existe pas. Le scheduler par défaut ignore les Pods qui ne lui sont pas
adressés, donc personne ne tente de le placer et personne n'écrit d'événement. Le même
silence s'observe quand le scheduler est arrêté, ou quand le Pod porte une
`schedulingGate`, auquel cas son statut affiche `SchedulingGated`.

## Vérifie-le toi-même

Crée les cinq Pods d'un coup, attends une vingtaine de secondes, puis liste-les. Prédis
lesquels auront un nœud.

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: gros
spec:
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    resources:
      requests:
        cpu: "1000"
        memory: 1000Gi
---
apiVersion: v1
kind: Pod
metadata:
  name: selectif
spec:
  nodeSelector:
    disktype: ssd
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
---
apiVersion: v1
kind: Pod
metadata:
  name: volume
spec:
  volumes:
  - name: donnees
    persistentVolumeClaim:
      claimName: donnees
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    volumeMounts:
    - name: donnees
      mountPath: /data
---
apiVersion: v1
kind: Pod
metadata:
  name: image
spec:
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:0.0.0-absente
    args: [pause]
---
apiVersion: v1
kind: Pod
metadata:
  name: orphelin
spec:
  schedulerName: scheduler-absent
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
EOF
sleep 20
kubectl -n demo-sched get pods
```

- `-n demo-sched` : le namespace de travail.
- `sleep 20` : laisse vingt secondes au scheduler et au kubelet, le temps que l'échec du
  téléchargement de l'image apparaisse.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
NAME       READY   STATUS             RESTARTS   AGE
gros       0/1     Pending            0          20s
image      0/1     ImagePullBackOff   0          20s
orphelin   0/1     Pending            0          20s
selectif   0/1     Pending            0          20s
volume     0/1     Pending            0          20s
```

Pose maintenant les deux questions du schéma d'un seul coup : la phase, le nœud, et la
condition `PodScheduled` avec sa raison.

```bash
kubectl -n demo-sched get pods -o custom-columns='POD:.metadata.name,PHASE:.status.phase,NODE:.spec.nodeName,SCHEDULED:.status.conditions[?(@.type=="PodScheduled")].status,REASON:.status.conditions[?(@.type=="PodScheduled")].reason'
```

- `-o custom-columns='...'` : choisit les colonnes ; l'expression
  `[?(@.type=="PodScheduled")]` retient, dans la liste des conditions du Pod, celle dont
  le type est `PodScheduled`.

```console
POD        PHASE     NODE               SCHEDULED   REASON
gros       Pending   <none>             False       Unschedulable
image      Pending   kubebank-worker3   True        <none>
orphelin   Pending   <none>             <none>      <none>
selectif   Pending   <none>             False       Unschedulable
volume     Pending   <none>             False       Unschedulable
```

Les cinq sont `Pending`, et le tableau les sépare en trois familles. `image` a un nœud.
`gros`, `selectif` et `volume` ont été refusés par le scheduler. `orphelin` n'a même pas
de condition : personne ne l'a examiné. Lis les messages du scheduler.

```bash
kubectl -n demo-sched get events --field-selector reason=FailedScheduling \
  -o custom-columns=POD:.involvedObject.name,MESSAGE:.message
```

- `--field-selector reason=FailedScheduling` : ne garde que les échecs de placement.
- `-o custom-columns=...` : affiche le Pod concerné et le message.

```console
POD        MESSAGE
gros       0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu, 3 Insufficient memory. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
selectif   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
volume     0/4 nodes are available: persistentvolumeclaim "donnees" not found. not found
```

Pour `volume`, le message ne compte aucun nœud : le PersistentVolumeClaim manque, et le
scheduler s'arrête avant d'examiner les nœuds un par un. Regarde enfin les deux Pods
restants.

```bash
kubectl -n demo-sched get events --field-selector involvedObject.name=image \
  -o custom-columns=SOURCE:.reportingComponent,REASON:.reason
kubectl -n demo-sched get events --field-selector involvedObject.name=orphelin
```

- `--field-selector involvedObject.name=...` : ne garde que les événements du Pod nommé.

```console
SOURCE              REASON
default-scheduler   Scheduled
kubelet             Pulling
kubelet             Failed
kubelet             Failed
kubelet             BackOff
kubelet             Failed
No resources found in demo-sched namespace.
```

Pour `image`, le scheduler a réussi et c'est le kubelet qui échoue. Pour `orphelin`, il
n'y a rien à lire, et cette absence est elle-même l'indice. Supprime le namespace.

```bash
kubectl delete namespace demo-sched
```

## Idée reçue

« Un Pod Pending, c'est un cluster qui manque de ressources. » Sur les cinq Pods de
l'expérience, un seul est bloqué par le CPU et la mémoire. Les autres le sont par un
label, un volume, une image et un nom de scheduler. Ajouter des nœuds n'en débloquerait
aucun de ces quatre. Le message `FailedScheduling` nomme la règle qui a écarté chaque
nœud : le lire prend dix secondes et évite d'agrandir un cluster pour rien.

## Relances probables

- **Le message dit « Insufficient cpu » alors que les nœuds sont presque inactifs.
  Pourquoi ?** Le scheduler compte les requests des Pods déjà placés, pas la consommation
  mesurée. `kubectl describe node` affiche ce total sous « Allocated resources », et le
  raisonnement est détaillé dans [[sched-filtrer-noter]]. La différence entre requests et
  consommation est dans [[res-requests-limits]].
- **Que signifie la partie « preemption » du message ?** Après un filtrage sans résultat,
  le scheduler cherche si l'expulsion de Pods de priorité inférieure ferait de la place.
  « Preemption is not helpful » veut dire que non, voir [[sched-priorite-preemption]].
- **Un Pod sans nœud et sans événement, tu regardes quoi ?** Le champ `schedulerName`, les
  `schedulingGates`, puis l'état du scheduler lui-même dans `kube-system`. Ces mécanismes
  sont décrits dans [[sched-framework]].
- **Et si le Deployment n'a aucun Pod, même pas Pending ?** Le blocage est avant le
  scheduler : un quota ou une admission refuse la création des Pods. Les événements à lire
  sont ceux du ReplicaSet, comme le montre la chaîne de [[arch-apply-au-conteneur]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase — Pod Lifecycle, section « Pod phase » : la phase `Pending` couvre l'attente d'un nœud et le téléchargement des images.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-conditions — Pod Lifecycle, section « Pod conditions » : la condition `PodScheduled` indique que le Pod a été placé sur un nœud.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-pods/#my-pod-stays-pending — Debug Pods, section « My pod stays pending » : lire les messages du scheduler dans `kubectl describe pod`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/#kube-scheduler-implementation — Kubernetes Scheduler, section « Node selection in kube-scheduler » : si le filtrage ne laisse aucun nœud, le Pod n'est pas plaçable.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/#post-filter — Scheduling Framework, section « PostFilter » : la préemption est tentée après un filtrage qui n'a retenu aucun nœud.
- #link https://kubernetes.io/docs/reference/scheduling/config/#multiple-profiles — Scheduler Configuration, section « Multiple profiles » : un Pod est traité par le profil dont le nom figure dans `spec.schedulerName`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-scheduling-readiness/ — Pod Scheduling Readiness : un Pod qui porte des `schedulingGates` affiche l'état `SchedulingGated` et n'est pas examiné par le scheduler.
