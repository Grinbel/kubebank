---
id: sched-node-affinity
titre: "Node affinity : quelle différence entre required et preferred ?"
niveau: 2
tags: [affinity, noeud, scheduler]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies chaque forme à un temps de la décision du scheduler : la
règle `required` filtre, la règle `preferred` note. Il attend aussi le sens de
`IgnoredDuringExecution`. La réponse qui l'inquiète traite `preferred` comme une garantie,
ou croit qu'un Pod est déplacé quand le nœud ne correspond plus.

## Réponse en 30 secondes

La node affinity choisit des nœuds d'après leurs labels, comme `nodeSelector`, avec une
syntaxe plus riche : des opérateurs comme `In`, `NotIn`, `Exists`, et deux niveaux
d'exigence. La règle `requiredDuringSchedulingIgnoredDuringExecution` est une contrainte
dure, appliquée au filtrage : si aucun nœud ne la satisfait, le Pod reste `Pending`. La
règle `preferredDuringSchedulingIgnoredDuringExecution` est une préférence, appliquée à la
notation : chaque nœud qui la satisfait gagne des points selon un poids de 1 à 100, et le
Pod est placé même si aucun nœud ne correspond. Dans les deux noms, `IgnoredDuringExecution`
signifie que la règle n'est plus regardée une fois le Pod lancé : un label de nœud qui
change ne déplace personne.

## Comprendre

Dans le laboratoire, les trois workers portent chacun un label de zone :
`topology.kubernetes.io/zone` vaut `zone-a`, `zone-b` ou `zone-c`. Un Deployment `api` qui
exige `zone-a` ou `zone-b` se retrouve sur `kubebank-worker` et `kubebank-worker2`, jamais
sur le troisième. Un Deployment `pref` qui préfère `zone-c` place ses quatre Pods sur
`kubebank-worker3`. La première règle a retiré un nœud de la liste, la seconde a seulement
changé le classement.

```diagram
type: blocks
caption: La règle required agit au filtrage et peut laisser le Pod sans nœud. La règle preferred agit à la notation et ne bloque jamais le placement.
nodes:
  - {id: pod, label: Pod, sub: "nodeAffinity", at: [1, 1], style: ext}
  - {id: f, label: Filtrer, sub: "required : doit correspondre", at: [2, 1], style: accent}
  - {id: s, label: Noter, sub: "preferred : ajoute le weight", at: [3, 1]}
  - {id: n, label: nœud choisi, sub: "le total le plus élevé", at: [4, 1]}
  - {id: p, label: Pending, sub: "aucun nœud ne correspond", at: [2, 2], style: muted}
edges:
  - pod -> f
  - f -> s: nœuds conformes
  - s -> n
  - f --> p
```

Une règle `required` contient une liste de termes, `nodeSelectorTerms`, et chaque terme
contient une liste d'expressions, `matchExpressions`. Un nœud convient s'il satisfait au
moins un terme, et un terme est satisfait quand toutes ses expressions le sont : les termes
se combinent par « ou », les expressions par « et ». Chaque expression compare un label du
nœud avec un opérateur. `In` et `NotIn` testent l'appartenance à une liste de valeurs,
`Exists` et `DoesNotExist` la présence de la clé, `Gt` et `Lt` comparent une valeur
entière. `NotIn` et `DoesNotExist` donnent une anti-affinité de nœud : « partout sauf
là ».

Une règle `preferred` est une liste de préférences, chacune avec son `weight`. Pour chaque
nœud qui a passé le filtrage, le scheduler additionne les poids des préférences que ce
nœud satisfait, puis ajoute cette somme aux notes des autres critères. Le poids ne sert
donc qu'à arbitrer entre plusieurs préférences, et entre la tienne et les critères par
défaut comme la répartition des réplicas. Une préférence qu'aucun nœud ne satisfait
n'ajoute rien à personne, et le Pod est placé comme si elle n'existait pas.

Le suffixe `IgnoredDuringExecution` est commun aux deux formes. Les labels sont lus au
moment du placement. Si le label d'un nœud change ensuite et que la règle n'est plus
vraie, le Pod continue de tourner sur ce nœud, et seul un nouveau Pod repassera par le
filtrage.

Les deux formes se combinent dans le même Pod, et c'est l'usage le plus courant : une règle
`required` large pour les contraintes réelles, par exemple l'architecture ou le type de
nœud, et une règle `preferred` pour l'optimisation, par exemple des nœuds moins chers. Si
le Pod porte aussi un `nodeSelector`, le nœud doit satisfaire les deux.

## Vérifie-le toi-même

Lis les zones des nœuds, puis crée le Deployment `api`, qui exige `zone-a` ou `zone-b`.

```bash
kubectl get nodes -L topology.kubernetes.io/zone
```

- `-L topology.kubernetes.io/zone` : ajoute une colonne avec la valeur de ce label.

```console
NAME                     STATUS   ROLES           AGE   VERSION   ZONE
kubebank-control-plane   Ready    control-plane   10m   v1.37.0   
kubebank-worker          Ready    <none>          10m   v1.37.0   zone-a
kubebank-worker2         Ready    <none>          10m   v1.37.0   zone-b
kubebank-worker3         Ready    <none>          10m   v1.37.0   zone-c
```

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 4
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms:
            - matchExpressions:
              - key: topology.kubernetes.io/zone
                operator: In
                values: [zone-a, zone-b]
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/api
kubectl -n demo-sched get pods -l app=api --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

- `-n demo-sched` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-l app=api` : ne liste que les Pods qui portent ce label.
- `--sort-by=.spec.nodeName` : trie les Pods par nœud.
- `-o custom-columns=...` : n'affiche que le nom du Pod et son nœud.

```console
POD                    NODE
api-76c55584c4-ntrss   kubebank-worker
api-76c55584c4-p2zvz   kubebank-worker
api-76c55584c4-6hwwp   kubebank-worker2
api-76c55584c4-c9xbx   kubebank-worker2
```

Crée maintenant `pref`, qui préfère `zone-c` avec le poids maximal. Rien ne l'y oblige :
prédis où iront les quatre Pods.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: pref
spec:
  replicas: 4
  selector:
    matchLabels:
      app: pref
  template:
    metadata:
      labels:
        app: pref
    spec:
      affinity:
        nodeAffinity:
          preferredDuringSchedulingIgnoredDuringExecution:
          - weight: 100
            preference:
              matchExpressions:
              - key: topology.kubernetes.io/zone
                operator: In
                values: [zone-c]
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/pref
kubectl -n demo-sched get pods -l app=pref --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

```console
POD                     NODE
pref-6f8d665557-4mxtm   kubebank-worker3
pref-6f8d665557-gn4v2   kubebank-worker3
pref-6f8d665557-mkzrr   kubebank-worker3
pref-6f8d665557-tn52t   kubebank-worker3
```

Avec un poids de 100, la préférence l'a emporté sur la répartition par défaut des
réplicas. Dernier essai : deux Pods visent un label `disktype=ssd` qu'aucun nœud ne
porte, l'un par préférence, l'autre par exigence. Prédis la phase de chacun.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: souple
spec:
  affinity:
    nodeAffinity:
      preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        preference:
          matchExpressions:
          - key: disktype
            operator: In
            values: [ssd]
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
---
apiVersion: v1
kind: Pod
metadata:
  name: strict
spec:
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
        - matchExpressions:
          - key: disktype
            operator: In
            values: [ssd]
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
EOF
kubectl -n demo-sched wait --for=condition=Ready pod/souple --timeout=60s
kubectl -n demo-sched get pods souple strict -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
kubectl -n demo-sched get events --field-selector involvedObject.name=strict \
  -o custom-columns=REASON:.reason,MESSAGE:.message
```

- `--for=condition=Ready` : attend que `souple` soit prêt ; `--timeout=60s` : pas plus de
  soixante secondes.
- `--field-selector involvedObject.name=strict` : ne garde que les événements qui
  concernent ce Pod.

```console
pod/souple condition met
POD      STATUS    NODE
souple   Running   kubebank-worker2
strict   Pending   <none>
REASON             MESSAGE
FailedScheduling   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

La même expression donne un Pod qui tourne et un Pod bloqué, selon qu'elle est écrite en
préférence ou en exigence. Supprime le namespace.

```bash
kubectl delete namespace demo-sched
```

## Idée reçue

« Si le label du nœud change, Kubernetes déplace le Pod vers un nœud conforme. » Le nom
même du champ dit le contraire : `IgnoredDuringExecution`. La règle est évaluée par le
scheduler au placement, et le scheduler ne revient pas sur un Pod lié à un nœud. Un Pod
qui ne respecte plus son affinité continue de tourner jusqu'à ce que quelqu'un le
supprime. Pour faire partir des Pods déjà en place à cause d'une marque posée sur le nœud,
l'outil est le taint d'effet `NoExecute`, pas l'affinité.

## Relances probables

- **Pourquoi garder `nodeSelector` s'il existe mieux ?** Pour sa lisibilité : une égalité
  sur un ou deux labels s'écrit en une ligne. Dès qu'il faut une liste de valeurs, une
  exclusion ou une préférence, on passe à l'affinité, voir [[sched-nodeselector]].
- **Comment obtenir un Pod par zone avec la node affinity ?** On ne peut pas : elle regarde
  les labels des nœuds, pas les Pods déjà placés. Répartir des réplicas relève de
  [[sched-topology-spread]] ou de [[sched-pod-affinity]].
- **Une préférence peut-elle perdre ?** Oui. Sa somme de poids s'ajoute aux notes des
  autres critères, et un poids faible peut être dépassé par la répartition par défaut ou
  par l'équilibre des ressources. Les deux temps de la décision sont dans
  [[sched-filtrer-noter]].
- **Comment éloigner des Pods d'un nœud plutôt que les y attirer ?** Avec `NotIn` ou
  `DoesNotExist` côté Pod, ou avec un taint côté nœud, qui s'applique à tous les Pods sans
  qu'ils aient à le savoir, voir [[sched-taints-tolerations]].

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#node-affinity — Assigning Pods to Nodes, section « Node affinity » : les deux types de règle, le sens de `IgnoredDuringExecution`, les termes combinés par « ou » et les expressions par « et », et le cumul avec `nodeSelector`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#node-affinity-weight — Assigning Pods to Nodes, section « Node affinity weight » : le poids de 1 à 100, sommé pour chaque nœud puis ajouté aux notes des autres critères.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#operators — Assigning Pods to Nodes, section « Operators » : `In`, `NotIn`, `Exists`, `DoesNotExist`, et `Gt` et `Lt` réservés à la node affinity.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/assign-pods-nodes-using-node-affinity/ — Assign Pods to Nodes using Node Affinity : un exemple complet de règle requise et de règle préférée.
- #link https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins — Scheduler Configuration, section « Scheduling plugins » : le plugin `NodeAffinity` agit aux points `filter` et `score`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#concepts — Taints and Tolerations, section « Concepts » : l'effet `NoExecute` évince les Pods déjà en place qui ne tolèrent pas le taint.
