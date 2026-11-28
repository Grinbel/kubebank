---
id: sched-pod-affinity
titre: "Comment rapprocher ou éloigner des Pods entre eux avec la pod affinity et l'anti-affinity ?"
niveau: 2
tags: [affinity, anti-affinity, topologie]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais placer un Pod par rapport à d'autres Pods, et que tu comprends
le rôle de `topologyKey`, le champ qui dit ce que « au même endroit » veut dire. La réponse
qui l'inquiète pose une anti-affinité requise par nœud sans voir qu'elle plafonne le
nombre de réplicas au nombre de nœuds.

## Réponse en 30 secondes

La pod affinity et l'anti-affinity placent un Pod d'après les Pods déjà présents, et non
d'après les labels des nœuds. Une règle dit : mets ce Pod dans un domaine où tourne déjà
un Pod portant tel label, ou au contraire dans un domaine où il n'y en a aucun. Le domaine
est fixé par `topologyKey`, un label de nœud : avec `kubernetes.io/hostname`, le domaine
est le nœud ; avec `topology.kubernetes.io/zone`, c'est la zone entière. Comme pour les
nœuds, la règle est requise, donc appliquée au filtrage, ou préférée, donc appliquée à la
notation. L'usage classique est l'anti-affinité d'un Deployment envers ses propres Pods,
pour qu'un nœud perdu n'emporte qu'un réplica.

## Comprendre

Dans le laboratoire, un Deployment `cache` de trois réplicas porte une anti-affinité
requise envers les Pods `app=cache`, avec `kubernetes.io/hostname` pour `topologyKey`.
Chaque worker reçoit exactement un Pod. Un Pod `db` tourne par ailleurs sur
`kubebank-worker`, et un Deployment `web` porte une affinité requise envers `app=db` : ses
trois Pods le rejoignent sur le même nœud.

```diagram
type: blocks
caption: L'anti-affinité de cache interdit deux Pods cache sur le même nœud. L'affinité de web impose le nœud où tourne déjà le Pod db.
nodes:
  - {id: c1, label: cache, sub: "anti-affinité : app=cache", at: [1, 1]}
  - {id: c2, label: cache, at: [2, 1]}
  - {id: c3, label: cache, at: [3, 1]}
  - {id: db, label: db, sub: "label app=db", at: [1, 2], style: accent}
  - {id: web, label: "web × 3", sub: "affinité : app=db", at: [1, 3]}
  - {id: c4, label: "cache n° 4", sub: "Pending : plus de nœud libre", at: [4, 1], style: muted}
groups:
  - {label: kubebank-worker, from: [1, 1], to: [1, 3]}
  - {label: kubebank-worker2, from: [2, 1], to: [2, 3]}
  - {label: kubebank-worker3, from: [3, 1], to: [3, 3]}
edges:
  - web => db: même nœud
```

Une règle a trois parties. Le `labelSelector` désigne les Pods de référence. Le champ
`namespaces`, ou `namespaceSelector`, dit où les chercher, et vaut par défaut le namespace
du Pod qui porte la règle. Le `topologyKey` nomme un label de nœud, et tous les nœuds qui
ont la même valeur pour ce label forment un domaine. Pour chaque nœud candidat, le
scheduler regarde donc le domaine auquel ce nœud appartient et y cherche des Pods de
référence. L'affinité exige d'en trouver au moins un, l'anti-affinité exige de n'en
trouver aucun.

Le choix du `topologyKey` change toute la portée de la règle. Une anti-affinité par nœud
protège de la perte d'une machine. La même anti-affinité par zone protège de la perte d'un
centre de données, mais n'autorise qu'un Pod par zone. Une affinité par zone rapproche
deux services sans les forcer sur la même machine.

La forme requise filtre, donc elle peut bloquer. Demande un quatrième réplica de `cache` :
les trois workers hébergent déjà un Pod `app=cache`, le nœud du control plane est fermé
par son taint, et le nouveau Pod reste `Pending`. Avec une anti-affinité requise par nœud,
le nombre de réplicas ne dépasse jamais le nombre de nœuds utilisables, y compris pendant
une mise à jour progressive qui crée un Pod de plus avant d'en retirer un. La forme
préférée évite ce piège : elle note mieux les nœuds sans Pod de référence, et accepte un
doublon quand il n'y a plus le choix.

L'anti-affinité requise a une propriété moins connue : elle vaut dans les deux sens. Le
scheduler respecte aussi les règles des Pods déjà en place. Un Pod sans aucune règle, mais
qui porte le label `app=cache`, est refusé sur tout nœud où tourne un Pod `cache`, parce
que c'est ce Pod-là qui refuse son voisinage.

Comme la node affinity, ces règles ne sont lues qu'au placement. Si le Pod `db` disparaît,
les Pods `web` déjà lancés continuent de tourner, et seul le suivant reste bloqué. Enfin,
ces règles coûtent cher au scheduler, qui doit examiner les Pods existants pour chaque
candidat : la documentation les déconseille au-delà de quelques centaines de nœuds, et
pour répartir des réplicas elle oriente vers les topology spread constraints.

## Vérifie-le toi-même

Crée le Deployment `cache` et regarde la répartition de ses trois Pods.

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: cache
spec:
  replicas: 3
  selector:
    matchLabels:
      app: cache
  template:
    metadata:
      labels:
        app: cache
    spec:
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - labelSelector:
              matchLabels:
                app: cache
            topologyKey: kubernetes.io/hostname
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/cache
kubectl -n demo-sched get pods --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `-n demo-sched` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--sort-by=.spec.nodeName` : trie les Pods par nœud.
- `-o custom-columns=...` : n'affiche que le nom du Pod, sa phase et son nœud.

```console
POD                      STATUS    NODE
cache-5945489c66-x5gtq   Running   kubebank-worker
cache-5945489c66-kpqhd   Running   kubebank-worker2
cache-5945489c66-76vmm   Running   kubebank-worker3
```

Demande un quatrième réplica. Il n'y a que trois workers : prédis le message du scheduler.

```bash
kubectl -n demo-sched scale deployment cache --replicas=4
kubectl -n demo-sched get events --field-selector reason=FailedScheduling \
  -o custom-columns=OBJECT:.involvedObject.name,MESSAGE:.message
```

- `--replicas=4` : le nouveau nombre de Pods voulu.
- `--field-selector reason=FailedScheduling` : ne garde que les échecs de placement.

```console
deployment.apps/cache scaled
OBJECT                   MESSAGE
cache-5945489c66-k4sqm   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't match pod anti-affinity rules. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
```

Reviens à trois réplicas, puis crée un Pod `intrus` qui n'a aucune règle d'affinité mais
porte le label `app=cache`. Prédis s'il trouvera un nœud.

```bash
kubectl -n demo-sched scale deployment cache --replicas=3
kubectl -n demo-sched run intrus --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --labels=app=cache -- pause
kubectl -n demo-sched get events --field-selector involvedObject.name=intrus \
  -o custom-columns=OBJECT:.involvedObject.name,MESSAGE:.message
```

- `--image=...` : l'image de test agnhost ; `--` sépare la commande du conteneur, ici
  `pause`, qui ne fait qu'attendre.
- `--labels=app=cache` : le label posé sur le Pod.
- `--field-selector involvedObject.name=intrus` : ne garde que les événements de ce Pod.

```console
OBJECT   MESSAGE
intrus   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't satisfy existing pods anti-affinity rules. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
```

Le message a changé : « didn't satisfy existing pods anti-affinity rules ». Ce sont les
Pods `cache` en place qui refusent `intrus`. Passe à l'affinité : crée un Pod `db`, puis
un Deployment `web` qui exige d'être sur le même nœud que lui.

```bash
kubectl -n demo-sched delete pod intrus
kubectl -n demo-sched run db --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --labels=app=db -- pause
kubectl -n demo-sched wait --for=condition=Ready pod/db --timeout=60s
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      affinity:
        podAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - labelSelector:
              matchLabels:
                app: db
            topologyKey: kubernetes.io/hostname
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get pods -l 'app in (db,web)' -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : pas plus de
  soixante secondes.
- `-l 'app in (db,web)'` : ne liste que les Pods dont le label `app` vaut `db` ou `web`.

```console
POD                    STATUS    NODE
db                     Running   kubebank-worker
web-589d5db57b-b5rw5   Running   kubebank-worker
web-589d5db57b-dmqvg   Running   kubebank-worker
web-589d5db57b-ljp6r   Running   kubebank-worker
```

Supprime enfin le Pod `db`, puis demande un quatrième Pod `web`. Prédis le sort des trois
Pods en place et celui du nouveau.

```bash
kubectl -n demo-sched delete pod db
kubectl -n demo-sched scale deployment web --replicas=4
kubectl -n demo-sched get pods -l app=web -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
kubectl -n demo-sched get events --field-selector reason=FailedScheduling \
  -o custom-columns=OBJECT:.involvedObject.name,MESSAGE:.message
```

```console
POD                    STATUS    NODE
web-589d5db57b-b5rw5   Running   kubebank-worker
web-589d5db57b-dmqvg   Running   kubebank-worker
web-589d5db57b-ljp6r   Running   kubebank-worker
web-589d5db57b-sb9pg   Pending   <none>
OBJECT                   MESSAGE
cache-5945489c66-k4sqm   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't match pod anti-affinity rules. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
intrus                   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't satisfy existing pods anti-affinity rules. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
web-589d5db57b-sb9pg     0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't match pod affinity rules. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Les trois Pods lancés restent, le quatrième n'a plus de Pod de référence à rejoindre. La
liste rassemble les trois échecs de l'exercice, et chacun nomme sa règle : « didn't match
pod anti-affinity rules », « didn't satisfy existing pods anti-affinity rules », « didn't
match pod affinity rules ». Supprime le namespace.

```bash
kubectl delete namespace demo-sched
```

## Idée reçue

« L'anti-affinité requise est la bonne façon de répartir les réplicas. » Elle garantit au
plus un Pod par domaine, ce qui est autre chose qu'une répartition. Avec trois nœuds, elle
bloque le quatrième réplica et peut bloquer une mise à jour progressive, qui a besoin d'un
Pod supplémentaire pendant le remplacement. Pour étaler dix réplicas sur trois zones avec
un écart maximal toléré, l'outil est `topologySpreadConstraints`. L'anti-affinité requise
se réserve aux cas où deux Pods ne doivent vraiment jamais cohabiter.

## Relances probables

- **Comment répartir sans plafonner le nombre de réplicas ?** Par une anti-affinité
  préférée, ou mieux par une contrainte de répartition avec un écart maximal, voir
  [[sched-topology-spread]].
- **Que se passe-t-il si un nœud n'a pas le label du `topologyKey` ?** Il n'appartient à
  aucun domaine, et le comportement devient difficile à prévoir. La documentation demande
  que tous les nœuds portent le label utilisé, surtout pour l'anti-affinité.
- **Comment le premier Pod d'un groupe en affinité avec lui-même est-il placé ?** Aucun Pod
  de référence n'existe encore, ce qui devrait le bloquer. Le scheduler fait une
  exception : si le Pod correspond à sa propre règle et qu'aucun autre Pod ne la
  satisfait, il est admis.
- **Quelle différence avec la node affinity ?** La node affinity lit les labels du nœud, la
  pod affinity lit les labels des Pods qui tournent dans le domaine du nœud. Les deux se
  cumulent, voir [[sched-node-affinity]].

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#inter-pod-affinity-and-anti-affinity — Assigning Pods to Nodes, section « Inter-pod affinity and anti-affinity » : la forme d'une règle, le rôle de `topologyKey`, le coût pour le scheduler dans les grands clusters et l'exigence de labels cohérents sur tous les nœuds.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#scheduling-behavior — Assigning Pods to Nodes, section « Scheduling Behavior » : les règles requises filtrent les nœuds d'après les Pods existants, les règles préférées les notent.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#scheduling-a-group-of-pods-with-inter-pod-affinity-to-themselves — Assigning Pods to Nodes, section « Scheduling a Group of Pods with Inter-pod Affinity to Themselves » : l'exception qui évite le blocage du premier Pod.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#an-example-of-a-pod-that-uses-pod-affinity — Assigning Pods to Nodes, section « Pod Affinity Example » : le champ `namespaces` vaut par défaut le namespace du Pod qui porte la règle.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#more-practical-use-cases — Assigning Pods to Nodes, section « More practical use-cases » : l'exemple du cache et des serveurs web, un Pod de chaque par nœud.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#max-surge — Deployments, section « Max Surge » : une mise à jour progressive crée par défaut jusqu'à 25 % de Pods en plus du nombre voulu, arrondi au supérieur.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#comparison-with-podaffinity-podantiaffinity — Pod Topology Spread Constraints, section « Comparison with podAffinity and podAntiAffinity » : l'affinité regroupe ou repousse, les contraintes de répartition donnent un contrôle plus fin de l'étalement.
