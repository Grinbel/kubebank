---
id: sched-nodeselector
titre: "Comment forcer un Pod à tourner sur certains nœuds avec nodeSelector ?"
niveau: 1
tags: [nodeselector, labels, noeud]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais orienter un Pod vers un groupe de nœuds par leurs labels, et
que tu connais la limite du procédé. La réponse qui l'inquiète présente `nodeSelector` comme
une réservation du nœud, alors qu'il contraint le Pod et laisse le nœud ouvert à tous les
autres.

## Réponse en 30 secondes

Un nœud porte des labels, des paires clé-valeur, comme tout objet Kubernetes. Certains sont
posés par le kubelet, par exemple le nom d'hôte, l'architecture et la zone, et tu ajoutes
les tiens avec `kubectl label node`. Le champ `nodeSelector` d'un Pod liste des labels que
le nœud doit tous porter, avec exactement ces valeurs. Le scheduler applique cette liste
au filtrage : un nœud à qui il manque un seul label est écarté, et si aucun nœud ne
correspond, le Pod reste `Pending`. La règle ne vaut qu'au moment du placement, donc
retirer le label plus tard n'arrête pas les Pods déjà lancés. Pour une alternative, une
exclusion ou une simple préférence, on passe à la node affinity.

## Comprendre

Dans le laboratoire, suppose que seul `kubebank-worker2` dispose d'un disque SSD et qu'un
Deployment `base` en a besoin. Tu poses le label `disktype=ssd` sur ce nœud, puis tu écris
`nodeSelector: {disktype: ssd}` dans le modèle de Pod du Deployment. Les trois réplicas
vont alors sur `kubebank-worker2`, alors que sans contrainte ils se seraient répartis sur
les trois workers.

```diagram
type: blocks
caption: Le nodeSelector du Pod est comparé aux labels de chaque nœud pendant le filtrage. Seul le nœud qui porte tous les labels demandés reste candidat.
nodes:
  - {id: pod, label: Pod base, sub: "nodeSelector : disktype=ssd", at: [1, 2], style: ext}
  - {id: sched, label: scheduler, sub: "filtre sur les labels", at: [2, 2], style: accent}
  - {id: w1, label: kubebank-worker, sub: "zone=zone-a", at: [3, 1], style: muted}
  - {id: w2, label: kubebank-worker2, sub: "zone=zone-b, disktype=ssd", at: [3, 2]}
  - {id: w3, label: kubebank-worker3, sub: "zone=zone-c", at: [3, 3], style: muted}
edges:
  - pod -> sched
  - sched --> w1: écarté
  - sched => w2: retenu
  - sched --> w3: écarté
```

Le mécanisme tient en une comparaison. Pendant le filtrage, le scheduler prend chaque
paire du `nodeSelector` et vérifie que le nœud porte un label de même clé et de même
valeur. Toutes les paires doivent correspondre : c'est un « et » logique, sans « ou » ni
négation. Un nœud qui ne correspond pas est retiré de la liste, au même titre qu'un nœud
qui manquerait de mémoire. Le choix final se fait ensuite parmi les nœuds restants, par la
notation habituelle.

Tu n'as pas toujours besoin de créer un label. Le kubelet en pose plusieurs sur son nœud au
démarrage : `kubernetes.io/hostname`, `kubernetes.io/os`, `kubernetes.io/arch`, et, quand
il les connaît, `topology.kubernetes.io/zone`, `topology.kubernetes.io/region` et
`node.kubernetes.io/instance-type`. Chez un fournisseur de cloud, les groupes de nœuds
ajoutent les leurs. Un `nodeSelector` sur `kubernetes.io/arch: arm64` suffit ainsi à
envoyer un Pod sur les nœuds ARM d'un cluster mixte.

La règle est évaluée une seule fois, quand le scheduler place le Pod. Si tu retires le
label du nœud ensuite, les Pods qui y tournent continuent : rien dans Kubernetes ne
réévalue un `nodeSelector` sur un Pod en cours d'exécution. En revanche, tout nouveau Pod,
par exemple le remplaçant d'un Pod supprimé, repasse par le filtrage et reste `Pending`
s'il ne trouve plus de nœud étiqueté. Dans l'autre sens, un Pod en attente est replacé de
lui-même dès qu'un nœud reçoit le label qui manquait, parce que le scheduler retente les
Pods non placés quand un nœud change.

Deux limites orientent vers d'autres outils. D'abord, `nodeSelector` attire tes Pods vers
un nœud mais n'en éloigne personne : les Pods des autres équipes s'y placent toujours. Pour
réserver un nœud, il faut un taint, qui repousse tous les Pods ne le tolérant pas. Ensuite,
le champ ne sait exprimer ni une liste de valeurs acceptées ni une préférence, ce que
permet la node affinity.

## Vérifie-le toi-même

Commence par lire les labels d'un worker, puis ajoute le tien.

```bash
kubectl label node kubebank-worker2 --list
kubectl label node kubebank-worker2 disktype=ssd
```

- `--list` : affiche les labels de l'objet, un par ligne, au lieu d'en modifier.
- `disktype=ssd` : pose le label de clé `disktype` et de valeur `ssd` sur le nœud.

```console
beta.kubernetes.io/arch=amd64
beta.kubernetes.io/os=linux
kubernetes.io/arch=amd64
kubernetes.io/hostname=kubebank-worker2
kubernetes.io/os=linux
topology.kubernetes.io/zone=zone-b
node/kubebank-worker2 labeled
```

Crée le Deployment `base`, dont le modèle de Pod exige ce label. Prédis le nœud des trois
réplicas.

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: base
spec:
  replicas: 3
  selector:
    matchLabels:
      app: base
  template:
    metadata:
      labels:
        app: base
    spec:
      nodeSelector:
        disktype: ssd
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/base
kubectl -n demo-sched get pods -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `-n demo-sched` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-o custom-columns=...` : n'affiche que le nom du Pod, sa phase et son nœud.

```console
POD                     STATUS    NODE
base-58f59596f5-crrnz   Running   kubebank-worker2
base-58f59596f5-hzqfs   Running   kubebank-worker2
base-58f59596f5-m6lk6   Running   kubebank-worker2
```

Crée ensuite un Pod qui demande un label qu'aucun nœud ne porte, et lis ce qu'en dit le
scheduler.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: rapide
spec:
  nodeSelector:
    disktype: nvme
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
EOF
kubectl -n demo-sched get events --field-selector involvedObject.name=rapide \
  -o custom-columns=REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=rapide` : ne garde que les événements qui
  concernent ce Pod.

```console
REASON             MESSAGE
FailedScheduling   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't match Pod's node affinity/selector. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Les trois workers sont écartés pour la même raison, « didn't match Pod's node
affinity/selector ». Pose le label attendu sur `kubebank-worker3`, sans toucher au Pod.

```bash
kubectl label node kubebank-worker3 disktype=nvme
kubectl -n demo-sched wait --for=condition=Ready pod/rapide --timeout=60s
kubectl -n demo-sched get pod rapide -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `--for=condition=Ready` : attend que le Pod soit prêt.
- `--timeout=60s` : abandonne après soixante secondes.

```console
node/kubebank-worker3 labeled
pod/rapide condition met
POD      STATUS    NODE
rapide   Running   kubebank-worker3
```

Le scheduler a replacé le Pod de lui-même. Retire maintenant le label de
`kubebank-worker2`, puis demande un quatrième réplica de `base`. Prédis le sort des trois
Pods en place et celui du nouveau.

```bash
kubectl label node kubebank-worker2 disktype-
kubectl -n demo-sched scale deployment base --replicas=4
kubectl -n demo-sched get pods -l app=base -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `disktype-` : le tiret final retire le label de clé `disktype`.
- `--replicas=4` : le nouveau nombre de Pods voulu.
- `-l app=base` : ne liste que les Pods qui portent ce label.

```console
node/kubebank-worker2 unlabeled
deployment.apps/base scaled
POD                     STATUS    NODE
base-58f59596f5-crrnz   Running   kubebank-worker2
base-58f59596f5-hzqfs   Running   kubebank-worker2
base-58f59596f5-k8vzh   Pending   <none>
base-58f59596f5-m6lk6   Running   kubebank-worker2
```

Les trois anciens Pods tournent toujours sur un nœud qui ne correspond plus, et le nouveau
attend. Remets le laboratoire en état : supprime le namespace et retire le dernier label.

```bash
kubectl delete namespace demo-sched
kubectl label node kubebank-worker3 disktype-
```

## Idée reçue

« Avec un nodeSelector, le nœud est réservé à mon application. » Le champ est écrit dans
le Pod et ne dit rien aux autres Pods. Le scheduler continue de placer sur ce nœud tout
Pod qui n'a pas de contrainte, et tes Pods peuvent se retrouver sans place sur le seul
nœud qu'ils acceptent. Un nœud dédié demande deux choses : un taint sur le nœud pour
repousser les autres, et un `nodeSelector` ou une node affinity sur tes Pods pour qu'ils
n'aillent pas ailleurs.

## Relances probables

- **Comment dire « SSD ou NVMe », ou « de préférence SSD » ?** `nodeSelector` ne le permet
  pas. La node affinity apporte les opérateurs `In`, `NotIn`, `Exists` et les règles
  préférées, voir [[sched-node-affinity]].
- **Quelle différence avec `nodeName` ?** `nodeName` désigne un nœud précis et court-circuite
  le scheduler, donc aucun filtre ne s'applique. `nodeSelector` passe par le scheduler et
  laisse le choix entre tous les nœuds qui portent les labels, ce que détaille
  [[sched-filtrer-noter]].
- **Comment empêcher les autres Pods d'aller sur ces nœuds ?** Avec un taint sur le nœud
  et une toleration sur tes Pods, voir [[sched-taints-tolerations]].
- **Un nœud compromis peut-il s'attribuer un label pour attirer des Pods ?** Le kubelet
  peut modifier certains labels de son propre nœud. Pour une isolation de sécurité, on
  utilise des clés au préfixe `node-restriction.kubernetes.io/`, que le plugin d'admission
  `NodeRestriction` interdit au kubelet de poser ou de modifier.

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#nodeselector — Assigning Pods to Nodes, section « nodeSelector » : le Pod n'est placé que sur les nœuds qui portent chacun des labels listés.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/assign-pods-nodes/ — Assign Pods to Nodes : la marche à suivre, poser un label sur un nœud puis écrire le `nodeSelector` du Pod.
- #link https://kubernetes.io/docs/reference/node/node-labels/ — Node Labels Populated By The Kubelet : la liste des labels que le kubelet pose lui-même sur son nœud.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#node-isolation-restriction — Assigning Pods to Nodes, section « Node isolation/restriction » : le préfixe `node-restriction.kubernetes.io/` et le plugin d'admission `NodeRestriction`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#affinity-and-anti-affinity — Assigning Pods to Nodes, section « Affinity and anti-affinity » : ce que la node affinity ajoute à `nodeSelector`, une syntaxe plus expressive et des règles souples.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#example-use-cases — Taints and Tolerations, section « Example Use Cases » : un nœud dédié se construit avec un taint et un label, le label seul ne repousse aucun Pod.
