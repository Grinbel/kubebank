---
id: res-limites-cpu
titre: "Faut-il mettre des limites de CPU sur les conteneurs ?"
niveau: 4
tags: [cpu, limits, cfs, cgroup-v2]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury sait que le sujet divise et n'attend pas un camp. Il attend que tu expliques les
deux mécanismes du noyau, le poids et le quota, et que tu dises dans quel contexte chaque
position se défend. La réponse qui inquiète est un dogme, « toujours » ou « jamais »,
récité sans savoir ce que le noyau fait d'une limit.

## Réponse en 30 secondes

Cela dépend de ce que je veux protéger. La request de CPU devient un poids : quand le
nœud est saturé, le noyau partage le CPU en proportion des requests. Des requests justes
suffisent donc à protéger un conteneur de ses voisins. La limit est un quota par période
de 100 millisecondes : elle plafonne le conteneur même quand le nœud est libre, et une
application qui travaille par à-coups le paie en latence. Sans limit, je gagne du débit,
mais les performances varient selon les voisins. Avec une limit, je gagne la
prévisibilité, la classe `Guaranteed` et les cœurs exclusifs. La documentation ne tranche
pas : elle recommande les limits contre un workload hostile et prévient qu'elles
ralentissent. Je décide par workload et je surveille le throttling.

## Comprendre

Dans le laboratoire, deux Pods identiques demandent `100m` de CPU. Le Pod `limite` a une
limit égale, le Pod `libre` n'en a pas. Le même calcul, une empreinte SHA-256 de 64 Mo qui
coûte de 0,3 à 0,4 seconde de CPU, répond en 0,44 seconde dans `libre` et en 3,27 secondes
dans `limite`, sur un nœud presque inoccupé. Le Pod limité n'a pas manqué de CPU, il a
manqué de droit à s'en servir.

```diagram
type: blocks
caption: La request et la limit de CPU deviennent deux réglages distincts du cgroup. Le poids ne joue qu'en cas de contention, le quota joue toujours.
nodes:
  - {id: req, label: request 100m, sub: "dans le manifeste", at: [1, 1]}
  - {id: w, label: cpu.weight, sub: "17", at: [2, 1], style: store}
  - {id: e1, label: part relative, sub: "si le nœud est saturé", at: [3, 1]}
  - {id: lim, label: limit 100m, sub: "dans le manifeste", at: [1, 2]}
  - {id: m, label: cpu.max, sub: "10000 100000", at: [2, 2], style: accent}
  - {id: e2, label: plafond absolu, sub: "même si le nœud est libre", at: [3, 2]}
edges:
  - req -> w
  - w -> e1
  - lim -> m
  - m -> e2
```

La limit s'écrit dans le fichier `cpu.max` du cgroup, le groupe de processus dont le noyau
compte les ressources. Le contenu `10000 100000` accorde 10 millisecondes de CPU par
période de 100. Le mécanisme s'appelle CFS bandwidth control, du nom de l'ordonnanceur de
Linux, et la période de 100 millisecondes est le réglage par défaut du kubelet. Une fois
le quota consommé, tous les threads du conteneur sont suspendus jusqu'à la période
suivante. Le calcul de 0,3 seconde s'étale donc sur une trentaine de périodes, soit 3
secondes. Un programme à plusieurs threads épuise son quota encore plus vite, puisque
tous ses threads le consomment en parallèle.

La request s'écrit dans `cpu.weight`. Un poids n'est pas une réservation : il ne sert que
lorsque plusieurs cgroups réclament le même cœur. La seconde expérience le montre. Deux
boucles infinies sont épinglées sur le même cœur, l'une avec une request de `100m`,
l'autre de `400m`, sans aucune limit. Le noyau leur donne `200m` et `800m` : un rapport de
un à quatre, celui des requests. Le conteneur gourmand n'a pas affamé l'autre.

Les deux positions se résument ainsi.

| Situation | Sans limit de CPU | Avec limit de CPU |
|---|---|---|
| Nœud peu chargé | utilise le CPU libre | plafonné, le CPU libre est perdu |
| Nœud saturé | part proportionnelle à la request | même part, bornée par la limit |
| Temps de réponse | dépend des voisins | reproductible d'un nœud à l'autre |
| Classe de QoS | `Burstable` au mieux | `Guaranteed` si request égale limit |
| Cœurs exclusifs du CPU Manager | impossible | possible, avec un nombre entier de cœurs |

La documentation officielle donne les deux sons de cloche. Elle établit que la limit est
un plafond dur, appliqué par throttling, et qu'un conteneur sans limit peut consommer
tout le CPU disponible du nœud. Sa liste de contrôle de sécurité recommande de poser des
limits de mémoire et de CPU pour empêcher un workload malveillant ou compromis d'épuiser
un nœud, puis ajoute que les limits de CPU ralentissent l'exécution et peuvent avoir des
effets involontaires sur l'autoscaling et l'efficacité.

Le laboratoire tourne en cgroup v2, ce que confirme la commande `stat -fc %T
/sys/fs/cgroup` dans un nœud, qui répond `cgroup2fs`. Les fichiers `cpu.max` et
`cpu.weight` sont ceux de cette version. Depuis Kubernetes 1.35, le kubelet refuse par
défaut de démarrer sur un nœud en cgroup v1.

## Vérifie-le toi-même

Vérifie d'abord la version des cgroups d'un nœud du laboratoire.

```bash
docker exec kubebank-worker stat -fc %T /sys/fs/cgroup
```

- `docker exec kubebank-worker` : exécute la commande dans le nœud, qui est un conteneur
  Docker avec kind.
- `-fc %T` : `-f` interroge le système de fichiers plutôt que le fichier, `-c %T` n'affiche
  que son type.

```console
cgroup2fs
```

Crée ensuite deux Pods au repos qui ne diffèrent que par la limit de CPU, puis lis leur
poids et leur quota.

```bash
kubectl create namespace demo-res-cpu
kubectl apply -n demo-res-cpu -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: limite
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: 100m, memory: 64Mi}
---
apiVersion: v1
kind: Pod
metadata:
  name: libre
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {memory: 64Mi}
EOF
kubectl -n demo-res-cpu wait --for=condition=Ready pod --all --timeout=60s
for p in libre limite; do kubectl -n demo-res-cpu exec $p -- cat /sys/fs/cgroup/cpu.weight /sys/fs/cgroup/cpu.max; done
```

- `-n demo-res-cpu` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que chaque Pod soit prêt ; `--all` vise tous les Pods.
- `--timeout=60s` : abandonne après soixante secondes.
- `exec $p --` : exécute dans le conteneur la commande placée après `--`.

```console
17
max 100000
17
10000 100000
```

Même poids, 17, puisque la request est la même. Le Pod `libre` a pour quota `max`,
c'est-à-dire aucun. Lance le même calcul dans chacun, en commençant par `libre`, et prédis l'écart.

```bash
kubectl -n demo-res-cpu exec libre -- sh -c 'time sh -c "dd if=/dev/zero bs=1M count=64 2>/dev/null | sha256sum"'
kubectl -n demo-res-cpu exec limite -- sh -c 'time sh -c "dd if=/dev/zero bs=1M count=64 2>/dev/null | sha256sum"'
```

- `sh -c '...'` : lance un shell dans le conteneur ; `time` mesure la durée de la commande
  qui suit.
- `dd if=/dev/zero bs=1M count=64` : produit 64 blocs de 1 Mo de zéros, que `sha256sum` condense.

```console
3b6a07d0d404fab4e23b6d34bc6696a6a312dd92821332385e5af7c01c421351  -
real	0m 0.44s
user	0m 0.33s
sys	0m 0.07s
3b6a07d0d404fab4e23b6d34bc6696a6a312dd92821332385e5af7c01c421351  -
real	0m 3.27s
user	0m 0.26s
sys	0m 0.05s
```

Le temps de CPU, `user` plus `sys`, reste du même ordre dans les deux cas, autour de
0,3 à 0,4 seconde. Le temps réel, lui, est multiplié par plus de sept. Tes chiffres
varieront un peu d'une exécution à l'autre, pas cet écart. Le compteur de throttling du Pod
limité explique où il est passé.

```bash
kubectl -n demo-res-cpu exec limite -- grep -E 'nr_periods|nr_throttled|throttled_usec' /sys/fs/cgroup/cpu.stat
```

- `grep -E` : active les expressions régulières étendues, pour le `|` qui sépare les trois
  noms de compteurs.

```console
nr_periods 42
nr_throttled 37
throttled_usec 2640829
```

Sur 42 périodes, le quota a été épuisé 37 fois, et les threads ont attendu 2,6 secondes au
total. Passe à la contention. Les deux Pods suivants tournent sur le même nœud, et `taskset` épingle leur boucle sur le cœur numéro 3.
Attends cinquante secondes que les mesures arrivent.

```bash
kubectl apply -n demo-res-cpu -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: petit
spec:
  nodeName: kubebank-worker2
  containers:
  - name: boucle
    image: registry.k8s.io/e2e-test-images/busybox:1.37.0-2
    command: ["taskset", "-c", "3", "sh", "-c", "while :; do :; done"]
    resources:
      requests: {cpu: 100m}
---
apiVersion: v1
kind: Pod
metadata:
  name: grand
spec:
  nodeName: kubebank-worker2
  containers:
  - name: boucle
    image: registry.k8s.io/e2e-test-images/busybox:1.37.0-2
    command: ["taskset", "-c", "3", "sh", "-c", "while :; do :; done"]
    resources:
      requests: {cpu: 400m}
EOF
sleep 50
kubectl -n demo-res-cpu top pods
```

- `sleep 50` : laisse à metrics-server le temps de mesurer les deux nouveaux Pods.
- `top pods` : la consommation de chaque Pod, mesurée par metrics-server.

```console
NAME     CPU(cores)   MEMORY(bytes)
grand    800m         0Mi
libre    1m           6Mi
limite   1m           6Mi
petit    200m         0Mi
```

Un cœur, deux demandeurs sans limite, et un partage à 20 % et 80 % : celui des requests.
Supprime le namespace, ce qui arrête les deux boucles.

```bash
kubectl delete namespace demo-res-cpu
```

- `delete namespace` : supprime le namespace et ses quatre Pods.

```console
namespace "demo-res-cpu" deleted
```

## Idée reçue

« Sans limit de CPU, un conteneur gourmand affame ses voisins. » La seconde expérience
montre le contraire : sans aucune limit, le Pod `petit` a obtenu exactement la part que
sa request lui donnait. Ce qui affame un conteneur, c'est une request absente ou
sous-évaluée, pas l'absence de limit chez le voisin. Un Pod `BestEffort`, sans request,
reçoit le poids minimal et passe après tous les autres. La phrase redevient vraie pour la
mémoire, qui ne se partage pas dans le temps.

## Relances probables

- **Comment sais-tu qu'une application est ralentie par sa limit ?** Je compare les
  périodes limitées aux périodes écoulées, par conteneur, avec les métriques
  `container_cpu_cfs_throttled_periods_total` et `container_cpu_cfs_periods_total` du
  kubelet. Le symptôme côté application est une latence haute avec une consommation
  moyenne sous la limit, comme dans [[res-throttling-oom]] et
  [[dbg-throttling-cpu]].
- **Pourquoi une application à plusieurs threads est-elle limitée alors que sa moyenne
  reste basse ?** Le quota se compte par période, pas en moyenne. Huit threads actifs
  consomment un quota d'un cœur en 12,5 millisecondes, puis attendent le reste de la
  période. Un runtime qui dimensionne ses threads sur les cœurs du nœud et non sur sa
  limit aggrave le phénomène.
- **Peut-on retirer le plafond pour tout un nœud ?** Oui, le champ `cpuCFSQuota` de la
  configuration du kubelet, vrai par défaut, désactive l'application des limits de CPU
  quand il est mis à faux. La période, 100 millisecondes par défaut, se règle par le champ
  voisin `cpuCFSQuotaPeriod`, qui exige la feature gate `CustomCPUCFSQuotaPeriod`.
- **Et pour la mémoire ?** Toujours une limit, puisqu'un dépassement ne se rattrape pas.
  Le détail est dans [[res-memoire-oom-swap]].

## Ce qui distingue une réponse senior

Une réponse senior relie la décision au contexte. Sur une plateforme partagée entre
équipes qui ne se font pas confiance, les limits de CPU sont une frontière, souvent
imposée par un ResourceQuota sur `limits.cpu`. Pour un service sensible à la latence dont
les requests sont mesurées, la limit coûte plus qu'elle ne rapporte. Elle connaît aussi
l'interaction avec le HPA : quand la limit égale la request, l'utilisation ne dépasse
jamais 100 %, ce qui borne la vitesse à laquelle la formule peut ajouter des Pods. Elle
sait enfin que les poids dépendent des versions. Sur ce laboratoire, runc 1.4 écrit 17
pour `100m` et 49 pour `400m` dans le cgroup du conteneur, selon la nouvelle formule de
conversion, que le runtime OCI applique et non Kubernetes. Le cgroup du Pod, un niveau
au-dessus, porte 4 et 16, les valeurs que donnait l'ancienne formule. C'est ce second
niveau qui a arbitré entre les deux Pods de l'expérience, parce que le noyau ne compare un
poids qu'à ceux de ses voisins dans l'arbre :
chaque Pod n'a qu'un conteneur, donc le poids du conteneur ne rivalise avec rien, alors
que les deux cgroups de Pod sont voisins. Le partage relevé, 20 % et 80 %, est bien le
rapport de 4 à 16, pas celui de 17 à 49.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — Resource Management for Pods and Containers, section « How Kubernetes applies resource requests and limits » : la limit de CPU est un plafond dur vérifié à chaque intervalle, la request de CPU un poids qui joue quand le système est en contention.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/assign-cpu-resource/#if-you-do-not-specify-a-cpu-limit — Assign CPU Resources to Containers and Pods, section « If you do not specify a CPU limit » : sans limit, le conteneur peut utiliser tout le CPU disponible du nœud.
- #link https://kubernetes.io/docs/concepts/security/security-checklist/#pod-security — Security Checklist, section « Pod security » : poser des limits de mémoire et de CPU contre les dénis de service, en sachant que les limits de CPU ralentissent et peuvent gêner l'autoscaling ou l'efficacité.
- #link https://docs.kernel.org/scheduler/sched-bwc.html — CFS Bandwidth Control : quota et période, suspension des threads jusqu'à la période suivante, période par défaut de 100 ms.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#weights — Control Group v2, section « Weights » : un poids partage la ressource entre les enfants actifs d'un même parent, en proportion de leurs poids.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — Control Group v2, section « CPU Interface Files » : `cpu.weight`, de 1 à 10 000, `cpu.max` au format quota puis période, et les compteurs de `cpu.stat`.
- #link https://kubernetes.io/blog/2026/01/30/new-cgroup-v1-to-v2-cpu-conversion-formula/ — New Conversion from cgroup v1 CPU Shares to v2 CPU Weight : la nouvelle formule appliquée par le runtime OCI, qui donne 17 pour `100m`, disponible à partir de runc 1.3.2.
- #link https://kubernetes.io/docs/concepts/architecture/cgroups/ — About cgroup v2 : vérifier la version par `stat -fc %T /sys/fs/cgroup/`, et le refus du kubelet de démarrer sur cgroup v1 par défaut.
- #link https://kubernetes.io/blog/2026/10/06/kubernetes-cgroups-v2-shift/ — The Shift to cgroup v2 in Kubernetes : `failCgroupV1` vaut vrai par défaut depuis la version 1.35, et la conversion des poids est faite par le runtime OCI, pas par Kubernetes.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : `cpuCFSQuota`, vrai par défaut, et `cpuCFSQuotaPeriod`, 100 ms par défaut.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/#guaranteed — Pod Quality of Service Classes, section « Guaranteed » : la classe exige request égale à limit, et ouvre l'accès aux CPU exclusifs de la politique `static`.
