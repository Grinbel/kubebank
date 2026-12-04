---
id: sched-taints-tolerations
titre: "À quoi servent les taints et les tolerations ?"
niveau: 2
tags: [taint, toleration, eviction, noeud]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais dans quel sens marche le mécanisme : le taint repousse, la
toleration lève l'interdiction, et rien dans les deux n'attire un Pod. Il attend aussi les
trois effets et le cas de `NoExecute`. La réponse qui l'inquiète est « la toleration envoie
le Pod sur le nœud ».

## Réponse en 30 secondes

Un taint est une marque posée sur un nœud, faite d'une clé, d'une valeur et d'un effet, qui
repousse les Pods. Une toleration est écrite dans un Pod et lui permet d'ignorer un taint
précis. L'effet `NoSchedule` interdit le placement de nouveaux Pods, `PreferNoSchedule`
demande seulement au scheduler d'éviter le nœud, et `NoExecute` expulse en plus les Pods
déjà en place qui ne le tolèrent pas. Une toleration autorise le nœud sans y envoyer le
Pod : pour un nœud dédié, on ajoute une node affinity ou un `nodeSelector`. Kubernetes se
sert lui-même des taints : un nœud muet depuis 50 secondes reçoit un taint `NoExecute`,
que chaque Pod tolère cinq minutes par défaut avant d'être évincé.

## Comprendre

Dans le laboratoire, tu réserves `kubebank-worker3` aux traitements par lots en lui posant
le taint `dedie=batch:NoSchedule`. Un Deployment `web` de quatre réplicas, sans toleration,
se retrouve alors à deux Pods sur `kubebank-worker` et deux sur `kubebank-worker2`, et aucun
sur le troisième worker. Un Deployment `batch`, dont le modèle de Pod tolère ce taint, a le
droit d'utiliser les trois.

```diagram
type: blocks
caption: Le taint ferme le nœud à tous les Pods, et la toleration le rouvre pour ceux qui la portent. Le Pod tolérant garde le droit d'aller ailleurs.
nodes:
  - {id: web, label: Pod web, sub: "aucune toleration", at: [1, 1], style: ext}
  - {id: w12, label: "worker et worker2", sub: "aucun taint", at: [2, 1]}
  - {id: batch, label: Pod batch, sub: "tolère dedie=batch", at: [3, 1], style: ext}
  - {id: w3, label: worker3, sub: "taint dedie=batch:NoSchedule", at: [2, 2], style: accent}
edges:
  - web -> w12: admis
  - batch -> w12: admis
  - batch -> w3: admis
  - web --> w3: refusé
```

Le contrôle a lieu au filtrage. Pour chaque nœud, le scheduler prend la liste de ses taints
et retire ceux que le Pod tolère. S'il reste un taint d'effet `NoSchedule`, le nœud est
écarté. S'il reste seulement un taint `PreferNoSchedule`, le nœud reste candidat mais sa
note baisse. Une toleration correspond à un taint quand la clé et l'effet sont les mêmes et
que, selon l'opérateur, la valeur est égale (`Equal`, le défaut) ou quelconque (`Exists`).
Une toleration sans clé avec `Exists` tolère tous les taints : c'est celle des agents qui
doivent tourner partout.

Le schéma montre la moitié que les candidats oublient. Les trois Pods `batch` se sont
répartis sur les trois workers, un par nœud, alors que rien ne les empêchait d'aller tous
sur `kubebank-worker3`. La toleration retire une interdiction, elle ne crée aucune
attirance. Pour qu'un nœud soit à la fois fermé aux autres et choisi par les tiens, il
faut le taint pour repousser et un label de nœud, visé par un `nodeSelector`, pour attirer.

`NoExecute` agit aussi après le placement. Dès que le taint est posé, un contrôleur du
control plane, `taint-eviction-controller`, supprime les Pods du nœud qui ne le tolèrent
pas. Un Pod qui le tolère sans condition reste indéfiniment. Un Pod qui le tolère avec
`tolerationSeconds` reste ce nombre de secondes, puis il est supprimé si le taint est
toujours là.

Ce dernier cas explique un délai que tout le monde a observé. Quand un nœud n'a plus donné
de nouvelles depuis 50 secondes, la valeur par défaut de `--node-monitor-grace-period`, le
contrôleur de nœuds lui pose le taint `node.kubernetes.io/unreachable` ou
`node.kubernetes.io/not-ready`, avec l'effet `NoExecute`. Or l'API server ajoute à chaque
Pod, à sa création, une toleration de 300 secondes pour ces deux taints. Les Pods d'un
nœud mort restent donc liés à lui cinq minutes avant d'être supprimés, puis remplacés
ailleurs par leur contrôleur. Les pressions sur la mémoire, le disque ou les PID donnent
de la même façon des taints `NoSchedule` : le scheduler lit les taints d'un nœud, pas ses
conditions.

## Vérifie-le toi-même

Pose le taint sur `kubebank-worker3`, puis crée quatre Pods sans toleration. Prédis les
nœuds utilisés.

```bash
kubectl taint nodes kubebank-worker3 dedie=batch:NoSchedule
kubectl create namespace demo-sched
kubectl -n demo-sched create deployment web --replicas=4 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get pods --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

- `dedie=batch:NoSchedule` : le taint, sous la forme clé, valeur, puis effet après les
  deux-points.
- `-n demo-sched` : le namespace de travail.
- `--replicas=4` : quatre Pods identiques.
- `--image=...` : l'image de test agnhost ; `--` sépare la commande du conteneur, ici
  `pause`, qui ne fait qu'attendre.
- `--sort-by=.spec.nodeName` : trie les Pods par nœud.
- `-o custom-columns=...` : n'affiche que le nom du Pod et son nœud.

```console
POD                    NODE
web-75bbbb76bc-thkbc   kubebank-worker
web-75bbbb76bc-tqshg   kubebank-worker
web-75bbbb76bc-l7wjx   kubebank-worker2
web-75bbbb76bc-sjjp9   kubebank-worker2
```

Crée maintenant trois Pods qui tolèrent le taint. Prédis s'ils iront tous sur le nœud
réservé.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: batch
spec:
  replicas: 3
  selector:
    matchLabels:
      app: batch
  template:
    metadata:
      labels:
        app: batch
    spec:
      tolerations:
      - key: dedie
        operator: Equal
        value: batch
        effect: NoSchedule
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/batch
kubectl -n demo-sched get pods -l app=batch --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-l app=batch` : ne liste que les Pods qui portent ce label.

```console
POD                      NODE
batch-764cd7c9c8-qjq25   kubebank-worker
batch-764cd7c9c8-sljrl   kubebank-worker2
batch-764cd7c9c8-2g8vr   kubebank-worker3
```

Un seul des trois est sur le nœud réservé. Passe à `NoExecute` : crée sur
`kubebank-worker2` un Pod qui tolère trente secondes un taint `maintenance`, et lis toutes
ses tolerations.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: patient
spec:
  nodeSelector:
    kubernetes.io/hostname: kubebank-worker2
  tolerations:
  - key: maintenance
    operator: Exists
    effect: NoExecute
    tolerationSeconds: 30
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
EOF
kubectl -n demo-sched wait --for=condition=Ready pod/patient --timeout=60s
kubectl -n demo-sched get pod patient -o jsonpath='{range .spec.tolerations[*]}{.key}{" "}{.effect}{" "}{.tolerationSeconds}{"\n"}{end}'
```

- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : pas plus de
  soixante secondes.
- `-o jsonpath='{range ...}...{end}'` : pour chaque toleration du Pod, affiche sa clé, son
  effet et sa durée.

```console
pod/patient condition met
maintenance NoExecute 30
node.kubernetes.io/not-ready NoExecute 300
node.kubernetes.io/unreachable NoExecute 300
```

Tu n'as écrit que la première ligne : les deux autres sont les tolerations de cinq minutes
ajoutées d'office. Pose le taint `NoExecute`, attends dix secondes, puis liste les Pods.

```bash
kubectl taint nodes kubebank-worker2 maintenance=true:NoExecute
sleep 10
kubectl -n demo-sched get pods --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `maintenance=true:NoExecute` : un taint dont l'effet expulse aussi les Pods en place.
- `sleep 10` : laisse dix secondes au contrôleur pour supprimer les Pods.

```console
POD                      STATUS    NODE
batch-764cd7c9c8-qjq25   Running   kubebank-worker
web-75bbbb76bc-2xk7t     Running   kubebank-worker
web-75bbbb76bc-6mh7r     Running   kubebank-worker
web-75bbbb76bc-thkbc     Running   kubebank-worker
web-75bbbb76bc-tqshg     Running   kubebank-worker
patient                  Running   kubebank-worker2
batch-764cd7c9c8-2g8vr   Running   kubebank-worker3
batch-764cd7c9c8-v7l6h   Running   kubebank-worker3
```

Les deux Pods `web` et le Pod `batch` de `kubebank-worker2` ont été supprimés aussitôt, et
leurs ReplicaSets les ont recréés sur les nœuds qui leur restent ouverts. Seul `patient`
est encore là. Attends trente secondes de plus, puis lis qui a évincé quoi.

```bash
sleep 30
kubectl -n demo-sched get pod patient
kubectl -n demo-sched get events --field-selector reason=TaintManagerEviction \
  -o custom-columns=SOURCE:.reportingComponent,OBJECT:.involvedObject.name,MESSAGE:.message
```

- `sleep 30` : laisse passer les trente secondes de la toleration.
- `--field-selector reason=TaintManagerEviction` : ne garde que les événements
  d'éviction par taint.

```console
Error from server (NotFound): pods "patient" not found
SOURCE                      OBJECT                   MESSAGE
taint-eviction-controller   batch-764cd7c9c8-sljrl   Marking for deletion Pod demo-sched/batch-764cd7c9c8-sljrl
taint-eviction-controller   patient                  Marking for deletion Pod demo-sched/patient
taint-eviction-controller   web-75bbbb76bc-l7wjx     Marking for deletion Pod demo-sched/web-75bbbb76bc-l7wjx
taint-eviction-controller   web-75bbbb76bc-sjjp9     Marking for deletion Pod demo-sched/web-75bbbb76bc-sjjp9
```

`patient` a tenu ses trente secondes puis a disparu, sans remplaçant puisque aucun
contrôleur ne le possédait. Remets les nœuds en état : le tiret final retire un taint.

```bash
kubectl delete namespace demo-sched
kubectl taint nodes kubebank-worker3 dedie=batch:NoSchedule-
kubectl taint nodes kubebank-worker2 maintenance=true:NoExecute-
```

- `dedie=batch:NoSchedule-` et `maintenance=true:NoExecute-` : le même taint suivi d'un
  tiret, ce qui le retire du nœud.

## Idée reçue

« Je mets une toleration et mon Pod ira sur le nœud GPU. » La toleration dit seulement que
le taint ne s'applique pas à ce Pod. Le scheduler note ensuite tous les nœuds faisables,
et le nœud tainté n'a aucun avantage sur les autres : dans l'expérience, deux Pods `batch`
sur trois sont partis sur des nœuds ordinaires. Pour imposer le nœud, il faut une
contrainte qui attire, un `nodeSelector` ou une node affinity sur un label du nœud.

## Relances probables

- **Pourquoi les Pods d'un nœud tombé mettent-ils cinq minutes à repartir ailleurs ?** Le
  nœud reçoit un taint `NoExecute`, `unreachable` ou `not-ready`, une fois écoulées les
  50 secondes de `--node-monitor-grace-period`, et chaque Pod porte par défaut une
  toleration de 300 secondes pour ces deux taints. Tu raccourcis ce délai en écrivant
  toi-même la toleration avec un `tolerationSeconds` plus petit. Le diagnostic d'un nœud
  `NotReady` est dans [[dbg-noeud-notready]].
- **Comment les Pods d'un DaemonSet tournent-ils sur un nœud sous pression ou cordonné ?**
  Le contrôleur de DaemonSets ajoute à ses Pods des tolerations pour les taints de
  pression, `unschedulable`, `not-ready` et `unreachable`. Un taint que tu as posé toi-même
  n'en fait pas partie : le DaemonSet doit le tolérer explicitement.
- **Quel rapport avec `kubectl cordon` ?** Un nœud cordonné reçoit le taint
  `node.kubernetes.io/unschedulable:NoSchedule`. Le détail est dans [[sched-cordon-drain]].
- **Comment construire un nœud vraiment dédié ?** Un taint pour repousser les autres, un
  label et un `nodeSelector` pour retenir les tiens, voir [[sched-nodeselector]].

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#concepts — Taints and Tolerations, section « Concepts » : la syntaxe, la correspondance entre taint et toleration, les trois effets et `tolerationSeconds`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#example-use-cases — Taints and Tolerations, section « Example Use Cases » : les Pods tolérants peuvent utiliser les nœuds taintés comme tous les autres ; un nœud dédié demande en plus un label et une affinité.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : les taints posés automatiquement, la toleration de 300 secondes ajoutée à chaque Pod, les tolerations des DaemonSets et le `taint-eviction-controller`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-nodes-by-condition — Taints and Tolerations, section « Taint Nodes by Condition » : le scheduler regarde les taints et non les conditions du nœud, et les tolerations `NoSchedule` ajoutées aux Pods de DaemonSet.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#defaulttolerationseconds — Admission Control, section « DefaultTolerationSeconds » : le plugin d'admission qui pose la toleration par défaut de cinq minutes pour `not-ready` et `unreachable`.
- #link https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins — Scheduler Configuration, section « Scheduling plugins » : le plugin `TaintToleration` agit au filtrage et à la notation.
