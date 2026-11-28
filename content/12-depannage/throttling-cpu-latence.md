---
id: dbg-throttling-cpu
titre: "Une API a des pics de latence intermittents : comment prouves-tu un throttling CPU ?"
niveau: 4
tags: [depannage, cpu, throttling, cgroup]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais relier une latence de queue, le p99, à un mécanisme du
noyau, et le prouver par un compteur plutôt que par une impression. Il attend `cpu.stat`
et la lecture de `nr_throttled` et `throttled_usec`. La réponse qui inquiète est « le CPU
est à 100 millicœurs sur 100 autorisés, donc tout va bien, il n'en demande pas plus ».

## Réponse en 30 secondes

Une limite CPU devient un quota du noyau : tant de microsecondes de CPU par période de
100 millisecondes. Un conteneur qui consomme son quota avant la fin de la période est
suspendu jusqu'à la suivante, et une requête qui arrive à ce moment attend, jusqu'à
90 millisecondes avec une limite de 100m. La moyenne et le p50 restent bons, seul le p99
explose. Pour le prouver, je lis `cpu.stat` dans le cgroup du conteneur à deux instants :
si `nr_throttled` augmente presque autant que `nr_periods` et que `throttled_usec`
grimpe, le conteneur est bridé. Je corrige en relevant ou en retirant la limite, ou en
réduisant ce qui consomme le quota.

## Comprendre

Dans le laboratoire, le Pod `api` sert des requêtes HTTP avec une limite de 100m, soit un
dixième de cœur. Un processus annexe du même conteneur consomme du CPU en continu, comme
le ferait un ramasse-miettes ou une tâche de fond. Sur 200 requêtes, la médiane est de
0,45 milliseconde, mais le p99 atteint 69 millisecondes, cent cinquante fois plus. Le Pod
ne redémarre pas, aucun événement n'apparaît, et `kubectl top` affiche 101m.

```diagram
type: sequence
caption: Avec 10 ms de quota par période de 100 ms, la tâche de fond épuise le quota et la requête attend la période suivante.
actors: [client, conteneur api, noyau]
steps:
  - "note noyau: période 1 : quota de 10 ms"
  - "conteneur api -> noyau: tâche de fond : 10 ms consommés"
  - "noyau => conteneur api: quota épuisé : suspendu"
  - "client -> conteneur api: requête HTTP"
  - "note conteneur api: attend la période suivante"
  - "== période 2, 90 ms plus tard =="
  - "conteneur api --> client: réponse après 69 ms"
```

Le noyau Linux applique une limite CPU par le contrôleur de bande passante du
planificateur, le CFS. Le runtime écrit dans le fichier `cpu.max` du cgroup du conteneur
deux nombres : le quota et la période, ici `10000 100000`, soit 10 millisecondes de CPU
toutes les 100 millisecondes. Dès que les processus du cgroup ont consommé leur quota,
tous sont suspendus jusqu'au début de la période suivante. Un dixième de cœur n'est donc
pas un cœur ralenti, c'est un cœur entier pendant 10 millisecondes puis rien pendant 90.

Le symptôme est intermittent parce qu'il dépend du moment d'arrivée de la requête. Si
elle arrive en début de période, quand il reste du quota, elle est servie en moins
d'une milliseconde. Si elle arrive après l'épuisement du quota, elle attend la période
suivante. C'est pourquoi la médiane reste excellente et seul le haut de la distribution
se dégrade. `kubectl top` ne voit rien d'anormal : il affiche une moyenne qui plafonne
exactement à la limite, ce qui ressemble à une application sobre.

La preuve est dans le fichier `cpu.stat` du même cgroup, que le conteneur voit à la
racine de `/sys/fs/cgroup`. `nr_periods` compte les périodes de contrôle écoulées,
`nr_throttled` celles où il a été suspendu, et `throttled_usec` la durée totale de
suspension. Deux relevés à dix secondes d'intervalle donnent dans le laboratoire 102
périodes, dont 91 bridées, et 8,1 secondes de suspension cumulée. Le conteneur a passé
presque tout son temps à attendre.

La correction dépend de la cause. Si la consommation est légitime, il faut relever la
limite ou la retirer en gardant une requête honnête, qui réserve la part du CPU sur le
nœud. Si un processus annexe gaspille le quota, il faut le corriger. Dans le
laboratoire, une limite de deux cœurs fait tomber le p99 à 0,56 milliseconde et
`nr_throttled` à zéro, mais `kubectl top` montre alors que la tâche de fond prend un cœur
entier : la limite cachait le vrai problème.

## Vérifie-le toi-même

Crée le Pod bridé et un Pod client.

```bash
kubectl create namespace demo-dbg-cpu
kubectl apply -n demo-dbg-cpu -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: api
  labels: {app: api}
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "while :; do :; done & exec /agnhost netexec --http-port=8080"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: 100m, memory: 64Mi}
---
apiVersion: v1
kind: Pod
metadata: {name: client}
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
EOF
kubectl -n demo-dbg-cpu wait --for=condition=Ready pod --all --timeout=60s
```

- `-n demo-dbg-cpu` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard.
- `while :; do :; done &` : une boucle infinie lancée en arrière-plan, la tâche de fond
  qui consomme le quota.
- `--http-port=8080` : le port du serveur de test.
- `--for=condition=Ready` : attend que les Pods soient prêts.
- `--all` : vise tous les Pods du namespace.
- `--timeout=60s` : abandonne après une minute.

Mesure la latence de 200 requêtes et calcule ses percentiles. Prédis l'écart entre p50 et
p99.

```bash
IP=$(kubectl -n demo-dbg-cpu get pod api -o jsonpath='{.status.podIP}')
kubectl -n demo-dbg-cpu exec client -- sh -c "for i in \$(seq 200); do curl -s -o /dev/null -w '%{time_total}\n' http://$IP:8080/hostname; sleep 0.05; done" | sort -n | awk '{a[NR]=$1} END {print "min", a[1], "p50", a[int(NR*0.5)], "p90", a[int(NR*0.9)], "p99", a[int(NR*0.99)], "max", a[NR]}'
kubectl -n demo-dbg-cpu top pod api
```

- `-o jsonpath='{.status.podIP}'` : n'affiche que l'adresse du Pod.
- `sh -c "..."` : fait exécuter la boucle par le shell du Pod client.
- `curl -s` : n'affiche ni progression ni erreur.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '%{time_total}\n'` : affiche la durée totale de la requête, en secondes.
- `sort -n` : trie les durées par ordre numérique.
- `awk '...'` : lit les durées triées et affiche le minimum, les percentiles et le maximum.

Si `kubectl top` répond `error: metrics not available yet`, le Pod est trop récent pour
metrics-server : relance la commande une demi-minute plus tard.

```console
min 0.000329 p50 0.000449 p90 0.000798 p99 0.068805 max 0.078708
NAME   CPU(cores)   MEMORY(bytes)
api    101m         7Mi
```

Une médiane de 0,45 ms et un p99 de 69 ms. `kubectl top` affiche la limite, sans plus.
Lis le quota, puis `cpu.stat` à dix secondes d'intervalle.

```bash
kubectl -n demo-dbg-cpu exec api -- cat /sys/fs/cgroup/cpu.max
kubectl -n demo-dbg-cpu exec api -- cat /sys/fs/cgroup/cpu.stat
sleep 10
kubectl -n demo-dbg-cpu exec api -- cat /sys/fs/cgroup/cpu.stat
```

```console
10000 100000
usage_usec 4277282
user_usec 4197375
system_usec 79906
core_sched.force_idle_usec 0
nr_periods 427
nr_throttled 427
throttled_usec 41223380
nr_bursts 0
burst_usec 0
usage_usec 5292312
user_usec 5206833
system_usec 85478
core_sched.force_idle_usec 0
nr_periods 529
nr_throttled 518
throttled_usec 49293977
nr_bursts 0
burst_usec 0
```

En dix secondes, `usage_usec` a augmenté d'une seconde, exactement le dixième de cœur
autorisé. `nr_periods` a augmenté de 102 et `nr_throttled` de 91 : le conteneur a été
suspendu dans neuf périodes sur dix. `throttled_usec` a augmenté de 8,07 secondes.
Recrée le Pod avec une limite de deux cœurs, puis mesure à nouveau.

```bash
kubectl -n demo-dbg-cpu delete pod api
kubectl apply -n demo-dbg-cpu -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: api
  labels: {app: api}
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "while :; do :; done & exec /agnhost netexec --http-port=8080"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: "2", memory: 64Mi}
EOF
kubectl -n demo-dbg-cpu wait --for=condition=Ready pod/api --timeout=60s
```

```bash
IP=$(kubectl -n demo-dbg-cpu get pod api -o jsonpath='{.status.podIP}')
kubectl -n demo-dbg-cpu exec api -- cat /sys/fs/cgroup/cpu.max
kubectl -n demo-dbg-cpu exec client -- sh -c "for i in \$(seq 200); do curl -s -o /dev/null -w '%{time_total}\n' http://$IP:8080/hostname; sleep 0.05; done" | sort -n | awk '{a[NR]=$1} END {print "min", a[1], "p50", a[int(NR*0.5)], "p90", a[int(NR*0.9)], "p99", a[int(NR*0.99)], "max", a[NR]}'
kubectl -n demo-dbg-cpu exec api -- grep -E 'nr_periods|nr_throttled|throttled_usec' /sys/fs/cgroup/cpu.stat
kubectl -n demo-dbg-cpu top pod api
```

- `grep -E 'nr_periods|nr_throttled|throttled_usec'` : ne garde que les trois compteurs
  de bridage.

```console
200000 100000
min 0.000272 p50 0.000372 p90 0.000431 p99 0.000558 max 0.000615
nr_periods 312
nr_throttled 0
throttled_usec 0
NAME   CPU(cores)   MEMORY(bytes)
api    998m         6Mi
```

Le quota passe à 200 ms par période, le p99 tombe à 0,56 ms et plus aucune période n'est
bridée. `kubectl top` révèle maintenant que la tâche de fond prend un cœur entier.
Supprime le namespace.

```bash
kubectl delete namespace demo-dbg-cpu
```

## Idée reçue

« Le throttling n'arrive que si le conteneur est à 100 % de sa limite en moyenne. » Le
quota se compte par période de 100 ms, pas en moyenne. Un service qui consomme 30 % de sa
limite en moyenne, mais en rafales de quelques dizaines de millisecondes à chaque
requête, épuise son quota dans chaque période chargée et se fait brider. Seul
`nr_throttled` le montre, jamais une moyenne.

## Relances probables

- **Comment le voir dans Prometheus, sans entrer dans le conteneur ?** Par le rapport
  entre `container_cpu_cfs_throttled_periods_total` et `container_cpu_cfs_periods_total`,
  que cAdvisor publie sur le kubelet, comme l'explique [[dbg-metriques-qui-mesure]].
- **Faut-il supprimer toutes les limites CPU ?** Sans limite, un conteneur peut prendre
  le CPU libre du nœud, mais la requête garantit toujours la part de chacun en cas de
  contention. Le choix et ses risques sont discutés dans [[res-throttling-oom]].
- **Et une application multithread ?** Le quota est partagé par tous les fils
  d'exécution : huit fils actifs épuisent 10 ms de quota en un peu plus d'une
  milliseconde de temps réel, puis attendent le reste de la période.

## Ce qui distingue une réponse senior

Un senior montre la distribution, pas la moyenne : p50, p99 et maximum, avec leur écart
de deux ordres de grandeur. Il prouve la cause par deux relevés de `cpu.stat`, et il dit
ce que la correction coûte : dans le laboratoire, lever la limite fait apparaître une
tâche de fond qui prend un cœur entier, et sur un nœud partagé ce cœur est pris aux
voisins. Il sait aussi que la période de 100 ms est un réglage du kubelet,
`cpuCFSQuotaPeriod`, soumis à une feature gate, et qu'une mesure d'attente côté
application, comme un histogramme de latence par requête, aurait
désigné le problème plus tôt que les plaintes des clients.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — Resource Management for Pods and Containers, section « How Kubernetes applies resource requests and limits » : la limite CPU est un plafond dur appliqué par le noyau à chaque intervalle, la requête une pondération.
- #link https://docs.kernel.org/scheduler/sched-bwc.html#statistics — CFS Bandwidth Control, section « Statistics » : les champs `nr_periods`, `nr_throttled` et le temps de bridage dans `cpu.stat`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — Control Group v2, section « CPU Interface Files » : `cpu.max` contient le quota et la période, 100000 microsecondes par défaut.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#meaning-of-cpu — Resource Management for Pods and Containers, section « CPU resource units » : 100m vaut un dixième de cœur.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : le champ `cpuCFSQuotaPeriod`, période du quota CFS, qui exige la feature gate `CustomCPUCFSQuotaPeriod`.
