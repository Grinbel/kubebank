---
id: res-requests-limits
titre: "Quelle est la différence entre une request et une limit ?"
niveau: 1
tags: [ressources, requests, limits, scheduler]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qui lit chaque valeur et à quel moment. La request sert au
placement, la limit sert à l'exécution, et ce ne sont pas les mêmes composants qui les
appliquent. La réponse qui inquiète est « la request est le minimum, la limit est le
maximum », parce qu'elle ne dit ni qui garantit ce minimum ni ce qui arrive au maximum.

## Réponse en 30 secondes

La request est la quantité de CPU ou de mémoire que je réserve pour un conteneur. Le
scheduler s'en sert pour placer le Pod : il additionne les requests déjà présentes sur
chaque nœud et écarte les nœuds où la somme dépasserait la capacité offerte aux Pods,
sans regarder la consommation réelle. La limit est un plafond appliqué par le noyau Linux du
nœud, à travers les cgroups, pendant que le conteneur tourne. Au-delà de sa limit de CPU,
le conteneur est ralenti. Au-delà de sa limit de mémoire, ses processus sont tués.
Entre les deux valeurs, le conteneur consomme ce que le nœud a de libre, sans garantie.

## Comprendre

Dans le laboratoire, le Pod `web` déclare une request de `100m` de CPU et `64Mi` de
mémoire, et une limit de `200m` et `128Mi`. L'unité `m` du CPU est le millième de cœur :
`100m` vaut un dixième de cœur, quel que soit le nombre de cœurs de la machine. Ces quatre
nombres ne suivent pas le même chemin, et le schéma montre où chacun aboutit.

```diagram
type: blocks
caption: Les requests servent au scheduler pour choisir le nœud. Les limits descendent jusqu'au noyau du nœud, qui les applique.
nodes:
  - {id: pod, label: Pod web, sub: "requests 100m, 64Mi / limits 200m, 128Mi", at: [1, 1], w: 2, style: accent}
  - {id: sched, label: kube-scheduler, sub: "somme des requests du nœud", at: [1, 2]}
  - {id: kubelet, label: kubelet, sub: "transmet au runtime", at: [2, 2]}
  - {id: node, label: nœud choisi, sub: "requests ≤ allocatable", at: [1, 3]}
  - {id: cg, label: cgroup du conteneur, sub: "cpu.max, memory.max", at: [2, 3], style: store}
edges:
  - pod -> sched: requests
  - pod -> kubelet: limits
  - sched -> node: place le Pod
  - kubelet -> cg: plafonds
```

La request est lue par le scheduler, le composant qui attribue un nœud à chaque Pod. Pour
chaque nœud, il additionne les requests des Pods déjà placés et vérifie que la somme, avec
le nouveau Pod, reste sous l'allocatable du nœud : sa capacité, moins ce qui est réservé
au système. Sur le laboratoire, les deux valeurs sont égales. Il ne mesure rien : un nœud
dont les Pods ne consomment presque rien est refusé si la somme de leurs requests le remplit. C'est
voulu, parce que la request est une réservation pour le moment où la charge montera.

La limit est appliquée sur le nœud. Le kubelet, l'agent de Kubernetes sur chaque nœud,
transmet les valeurs au container runtime, qui les écrit dans le cgroup du conteneur. Un
cgroup, pour control group, est le mécanisme du noyau Linux qui compte et plafonne les
ressources d'un groupe de processus. La limit de CPU devient un quota de temps par période
dans le fichier `cpu.max`, et la limit de mémoire un nombre d'octets dans `memory.max`.
C'est donc le noyau qui fait respecter la limit, pas Kubernetes.

Les deux ressources ne réagissent pas de la même façon au dépassement. Le CPU se partage
dans le temps : un conteneur qui atteint son quota attend la période suivante, il est
ralenti mais il vit. La mémoire ne se reprend pas : quand le cgroup atteint `memory.max`
et que le noyau ne peut rien libérer, il tue les processus du conteneur. Le détail est
dans [[res-throttling-oom]].

Trois règles complètent le tableau. Un conteneur qui déclare une limit sans request reçoit
une request égale à sa limit. Un conteneur sans limit n'a aucun plafond et peut consommer
tout ce que le nœud a de libre. Enfin la request de CPU sert aussi à l'exécution : elle
devient un poids, `cpu.weight`, qui répartit le CPU entre les conteneurs quand le nœud est
saturé.

## Vérifie-le toi-même

Crée le Pod avec ses quatre valeurs et attends qu'il soit prêt.

```bash
kubectl create namespace demo-res
kubectl apply -n demo-res -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: web
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    resources:
      requests:
        cpu: 100m
        memory: 64Mi
      limits:
        cpu: 200m
        memory: 128Mi
EOF
kubectl -n demo-res wait --for=condition=Ready pod/web --timeout=60s
```

- `-n demo-res` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod porte la condition `Ready`.
- `--timeout=60s` : abandonne après soixante secondes.

Avant de lancer la commande suivante, prédis ce que contiennent les deux fichiers du
cgroup : une limit de `200m` de CPU et de `128Mi` de mémoire, traduites pour le noyau.

```bash
kubectl -n demo-res exec web -- cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/memory.max
```

- `exec web --` : exécute dans le conteneur du Pod `web` la commande placée après `--`.

```console
20000 100000
134217728
```

La première ligne se lit « 20 000 microsecondes de CPU par période de 100 000 » : un
cinquième de cœur, soit `200m`. La seconde est 128 × 1024 × 1024 octets. Regarde maintenant
ce que le scheduler retient du nœud, dans la section « Allocated resources ». Le Pod a été
placé ici sur `kubebank-worker` : la colonne `NODE` de
`kubectl -n demo-res get pod web -o wide` te donne le nœud du tien, à mettre à la place.

```bash
kubectl describe node kubebank-worker
```

- `describe node` : affiche l'état du nœud, dont la somme des requests et des limits des
  Pods qu'il porte.

```console
Allocated resources:
  (Total limits may be over 100 percent, i.e., overcommitted.)
  Resource           Requests    Limits
  --------           --------    ------
  cpu                200m (1%)   200m (1%)
  memory             114Mi (0%)  128Mi (0%)
```

Les `200m` de requests additionnent les `100m` du Pod `web` et les `100m` du Pod réseau
`kindnet`, présent sur chaque nœud du laboratoire. La somme des limits peut dépasser 100 %
du nœud, alors que le scheduler ne laisse pas celle des requests le faire. Demande enfin
plus de CPU qu'aucun nœud n'en possède. Un nœud kind voit les cœurs de la machine hôte,
16 lors du relevé : si la tienne en a 32 ou plus, remplace `"32"` par un nombre plus grand
qu'elle.

```bash
kubectl apply -n demo-res -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: gourmand
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests:
        cpu: "32"
EOF
kubectl -n demo-res get events --field-selector involvedObject.name=gourmand \
  -o custom-columns=TYPE:.type,REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=gourmand` : ne garde que les événements du Pod `gourmand`.
- `-o custom-columns=...` : affiche le type, la raison et le message de chaque événement.

```console
TYPE      REASON             MESSAGE
Warning   FailedScheduling   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Les trois workers sont presque vides, et pourtant le Pod reste `Pending` : le scheduler a
comparé la request à la capacité, pas à la consommation. Supprime ce Pod, puis le
namespace.

```bash
kubectl -n demo-res delete pod gourmand
kubectl delete namespace demo-res
```

- `delete pod gourmand` : supprime le Pod resté en attente.
- `delete namespace demo-res` : supprime le namespace et le Pod `web`.

```console
pod "gourmand" deleted from demo-res namespace
namespace "demo-res" deleted
```

## Idée reçue

« La request garantit que le conteneur disposera toujours de cette quantité. » Pour le
CPU, la request devient un poids relatif : la part est tenue quand tous les conteneurs
réclament du CPU en même temps, pas une réservation de cœurs. Pour la mémoire, la request
ne réserve aucune page : elle compte pour le placement et pour l'ordre d'éviction quand le
nœud manque de mémoire. La garantie vient du fait que le scheduler ne promet jamais plus
que la capacité du nœud, à condition que tous les Pods déclarent des requests honnêtes.

## Relances probables

- **Que se passe-t-il si je ne déclare ni request ni limit ?** Le Pod est placé comme s'il
  ne demandait rien, tourne sans plafond et reçoit la classe de QoS `BestEffort`.
  Quand le nœud manque de mémoire, il est parmi les premiers évincés, parce que toute sa
  consommation dépasse une request nulle. Les classes sont le sujet de [[res-qos]].
- **Peut-on imposer des valeurs par défaut à une équipe ?** Oui, avec un objet LimitRange
  dans le namespace, qui complète les conteneurs sans valeurs, et un ResourceQuota qui
  plafonne la somme. Voir [[res-limitrange-quota]].
- **`memory: 400m`, c'est correct ?** Non. Le suffixe `m` signifie millième, donc 0,4 octet.
  La personne voulait écrire `400Mi`, 400 mébioctets, ou `400M`, 400 mégaoctets.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#requests-and-limits — Resource Management for Pods and Containers, section « Requests and limits » : la limit de CPU est appliquée par throttling, la limit de mémoire par OOM kill, et une limit sans request est recopiée comme request.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-requests-are-scheduled — même page, section « How Pods with resource requests are scheduled » : le scheduler compare la somme des requests à la capacité du nœud, même si la consommation réelle est faible.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — même page, section « How Kubernetes applies resource requests and limits » : le kubelet transmet les valeurs au runtime, qui configure les cgroups ; la request de CPU devient un poids.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#meaning-of-memory — même page, section « Memory resource units » : les suffixes de quantité et le piège de `400m`.
- #link https://kubernetes.io/docs/concepts/architecture/cgroups/ — About cgroup v2 : ce qu'est un cgroup et comment le kubelet et le runtime s'en servent pour appliquer requests et limits.
