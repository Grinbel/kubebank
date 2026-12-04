---
id: res-throttling-oom
titre: "Que se passe-t-il quand un conteneur dépasse sa limite de CPU, et quand il dépasse sa limite de mémoire ?"
niveau: 2
tags: [limits, throttling, oomkilled, cgroups]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury attend deux réponses différentes, parce que les deux ressources ne se comportent
pas de la même façon : le CPU se rationne, la mémoire non. La réponse qui inquiète est
« le Pod est tué dans les deux cas », ou l'incapacité à dire où se lit chacun des deux
symptômes.

## Réponse en 30 secondes

Pour le CPU, rien n'est tué. Le noyau accorde au conteneur un quota de temps par période
de 100 millisecondes. Quand le quota est consommé, les processus du conteneur sont
suspendus jusqu'à la période suivante : c'est le throttling. L'application ralentit, sa
latence monte, et aucun événement Kubernetes ne le signale. Cela se lit dans le fichier
`cpu.stat` du cgroup. Pour la mémoire, le noyau ne peut pas faire attendre une
allocation. Quand le conteneur atteint sa limit et que rien ne peut être libéré, l'OOM
killer du noyau tue ses processus. Le kubelet constate la fin du conteneur, note la raison
`OOMKilled` avec le code de sortie 137, et le redémarre selon la `restartPolicy` du Pod.

## Comprendre

Dans le laboratoire, deux Pods ont les mêmes limits, `200m` de CPU et `64Mi` de mémoire.
Le premier, `cpu-glouton`, fait tourner une boucle qui réclame un cœur entier. Le second,
`mem-glouton`, alloue 10 Mi de mémoire par seconde jusqu'à 200 Mi. Au bout de trente
secondes, le premier tourne toujours avec zéro redémarrage et le second a déjà été tué deux fois.

```diagram
type: sequence
caption: Le dépassement de CPU suspend le conteneur jusqu'à la période suivante. Le dépassement de mémoire le tue, et le kubelet le relance.
actors: [conteneur, noyau, kubelet]
steps:
  - == CPU, limit de 200m ==
  - conteneur -> noyau: consomme 20 ms de CPU
  - noyau => conteneur: quota épuisé, suspendu
  - note noyau: nr_throttled augmente de 1
  - noyau --> conteneur: période suivante, il repart
  - == mémoire, limit de 64Mi ==
  - conteneur -> noyau: alloue au-delà de 64Mi
  - note noyau: rien à libérer dans le cgroup
  - noyau => conteneur: SIGKILL
  - kubelet -> conteneur: note OOMKilled, relance
```

La limit de CPU est écrite dans le fichier `cpu.max` du cgroup du conteneur, le groupe de
processus dont le noyau compte les ressources. Pour `200m`, le fichier contient
`20000 100000` : 20 000 microsecondes de CPU autorisées par période de 100 000. La boucle
de `cpu-glouton` consomme ses 20 millisecondes, puis ses processus sont suspendus jusqu'à
la fin de la période. C'est ce que le noyau appelle le throttling. Le fichier `cpu.stat`
du même cgroup tient les comptes : `nr_periods` est le nombre de périodes écoulées,
`nr_throttled` le nombre de périodes où le quota a été épuisé, et `throttled_usec` le
temps total passé suspendu. Kubernetes ne tue jamais un conteneur parce qu'il consomme
trop de CPU.

La limit de mémoire est écrite dans `memory.max`. La mémoire ne se rationne pas dans le
temps : une page allouée reste allouée. Quand l'usage atteint la limite, le noyau tente
d'abord de récupérer des pages, par exemple du cache de fichiers. S'il n'y parvient pas,
il déclenche l'OOM killer, pour out of memory killer, à l'intérieur du cgroup. Le
processus reçoit le signal 9, SIGKILL, qu'il ne peut ni intercepter ni ignorer.

Le kubelet, l'agent du nœud, voit le conteneur s'arrêter. Il enregistre dans l'état du
Pod la raison `OOMKilled` et le code de sortie 137, qui vaut 128 plus le numéro du signal.
Il relance ensuite le conteneur selon la `restartPolicy`, avec un délai croissant entre
deux tentatives : le Pod alterne entre `OOMKilled` et `CrashLoopBackOff`, et la colonne
`RESTARTS` monte.

Les deux symptômes ne se cherchent donc pas au même endroit. L'OOM kill se voit dans
`kubectl get pods` et dans le journal du noyau du nœud. Le throttling ne se voit nulle part
dans l'API : il faut lire `cpu.stat`, ou la métrique `container_cpu_cfs_throttled_periods_total`
que le kubelet expose à partir de ce fichier.

## Vérifie-le toi-même

Crée le Pod qui réclame un cœur avec une limit de `200m`, puis laisse-le tourner trente
secondes.

```bash
kubectl create namespace demo-res-depassement
kubectl apply -n demo-res-depassement -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: cpu-glouton
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["stress", "--cpus", "1"]
    resources:
      requests: {cpu: 100m, memory: 32Mi}
      limits: {cpu: 200m, memory: 64Mi}
EOF
kubectl -n demo-res-depassement wait --for=condition=Ready pod/cpu-glouton --timeout=60s
```

- `-n demo-res-depassement` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod porte la condition `Ready`.
- `--timeout=60s` : abandonne après soixante secondes.

Prédis le rapport entre `nr_throttled` et `nr_periods` pour un programme qui veut cinq
fois plus de CPU que sa limit, puis lis les deux fichiers.

```bash
kubectl -n demo-res-depassement exec cpu-glouton -- cat /sys/fs/cgroup/cpu.max /sys/fs/cgroup/cpu.stat
```

- `exec cpu-glouton --` : exécute dans le conteneur la commande placée après `--`.

```console
20000 100000
usage_usec 6064039
user_usec 3117139
system_usec 2946900
core_sched.force_idle_usec 0
nr_periods 303
nr_throttled 303
throttled_usec 24704635
nr_bursts 0
burst_usec 0
```

En 303 périodes, soit 30 secondes, le conteneur a épuisé son quota 303 fois, donc à
chaque période. Il a obtenu 6 secondes de CPU, un cinquième du temps, et `throttled_usec`
compte 24,7 secondes de suspension. Tes compteurs différeront un peu selon l'instant de la
lecture ; le rapport entre `nr_throttled` et `nr_periods`, proche de un, est le signal à
retenir. Le serveur de métriques confirme la consommation, et le Pod se porte bien.

```bash
kubectl -n demo-res-depassement top pod cpu-glouton
kubectl -n demo-res-depassement get pod cpu-glouton
```

- `top pod` : affiche la consommation mesurée par metrics-server, le composant qui
  collecte le CPU et la mémoire des Pods auprès des kubelets.

```console
NAME          CPU(cores)   MEMORY(bytes)
cpu-glouton   200m         6Mi
NAME          READY   STATUS    RESTARTS   AGE
cpu-glouton   1/1     Running   0          31s
```

Passe à la mémoire. Ce Pod alloue 10 Mi par seconde et vise 200 Mi, avec une limit de
`64Mi`. Attends trente secondes avant de regarder son état.

```bash
kubectl apply -n demo-res-depassement -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: mem-glouton
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["stress", "--mem-total", "200Mi", "--mem-alloc-size", "10Mi", "--mem-alloc-sleep", "1s"]
    resources:
      requests: {cpu: 100m, memory: 32Mi}
      limits: {cpu: 200m, memory: 64Mi}
EOF
sleep 30
kubectl -n demo-res-depassement get pod mem-glouton
```

- `sleep 30` : attend les trente secondes annoncées, le temps de deux remplissages.
- `get pod mem-glouton` : affiche l'état du Pod et son nombre de redémarrages.

```console
NAME          READY   STATUS      RESTARTS      AGE
mem-glouton   1/1     Running   2 (18s ago)   30s
```

Selon l'instant où tu regardes, la colonne `STATUS` affiche `OOMKilled`, `Running` ou
`CrashLoopBackOff` : c'est la colonne `RESTARTS` qui prouve que le conteneur a été tué.
L'état du conteneur précédent donne la raison et le code de sortie.

```bash
kubectl -n demo-res-depassement get pod mem-glouton \
  -o jsonpath='{.status.containerStatuses[0].lastState.terminated}{"\n"}'
```

- `-o jsonpath='...'` : n'affiche que le champ `lastState.terminated` du premier conteneur,
  suivi d'un retour à la ligne.

```console
{"containerID":"containerd://5001ee468f63821f52a414368803e5aca36cce1e812d7a92a240b18256779b42","exitCode":137,"finishedAt":"2026-11-27T22:40:56Z","reason":"OOMKilled","startedAt":"2026-11-27T22:40:51Z"}
```

Le conteneur a vécu cinq secondes, de `startedAt` à `finishedAt`. Le noyau du nœud a
consigné sa décision dans son journal.

```bash
docker exec kubebank-worker dmesg | grep 'Killed process' | tail -n 1
```

- `docker exec kubebank-worker` : exécute la commande dans le nœud, qui est un conteneur
  Docker avec kind. Remplace le nom par le nœud de ton Pod.
- `dmesg` : affiche le journal du noyau.
- `tail -n 1` : ne garde que la dernière ligne.

```console
[ 6033.353820] Memory cgroup out of memory: Killed process 1365961 (agnhost) total-vm:1339480kB, anon-rss:63872kB, file-rss:24448kB, shmem-rss:0kB, UID:0 pgtables:304kB oom_score_adj:999
```

Les mots « Memory cgroup out of memory » disent que c'est la limite du cgroup qui a été
atteinte, pas la mémoire du nœud. Le champ `anon-rss` vaut 63 872 kB, moins de 2 Mo sous les
65 536 kB que font les 64 Mi de la limit. Supprime le namespace.

```bash
kubectl delete namespace demo-res-depassement
```

- `delete namespace` : supprime le namespace et les deux Pods.

```console
namespace "demo-res-depassement" deleted
```

## Idée reçue

« OOMKilled signifie que le nœud n'avait plus de mémoire. » Dans l'expérience, le nœud
utilisait moins de 5 % de sa mémoire d'après `kubectl top nodes` quand le conteneur a été
tué. La raison `OOMKilled` désigne le plus souvent un conteneur qui a atteint sa propre
limit : le noyau applique `memory.max` cgroup par cgroup. Un nœud réellement à court de
mémoire produit d'autres symptômes, la condition `MemoryPressure` sur le nœud et des Pods au statut `Evicted`,
décrits dans [[res-eviction]].

## Relances probables

- **Comment détecter le throttling en production ?** En surveillant le rapport entre
  périodes limitées et périodes écoulées, par conteneur, à partir des métriques du kubelet
  tirées de `cpu.stat`. Une latence qui monte alors que la consommation moyenne reste sous
  la limit est le signe classique, expliqué dans [[res-limites-cpu]].
- **Le conteneur est-il prévenu avant d'être tué pour la mémoire ?** Non. SIGKILL ne peut
  pas être intercepté, donc aucun arrêt propre n'a lieu : pas de `preStop`, pas de délai de
  grâce. Une éviction par le kubelet sur un seuil souple peut laisser un délai de grâce,
  alors qu'une éviction sur un seuil dur arrête elle aussi le Pod sans délai.
- **Que faire d'un conteneur qui est OOMKilled en boucle ?** Mesurer sa consommation
  réelle, chercher une fuite, puis relever la limit de mémoire et la request avec elle. Le
  VerticalPodAutoscaler de [[res-vpa]] automatise la mesure, et [[dbg-oomkilled-codes-sortie]]
  donne la démarche de diagnostic.

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#requests-and-limits — Resource Management for Pods and Containers, section « Requests and limits » : la limit de CPU est appliquée par throttling, la limit de mémoire par OOM kill, de façon réactive.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — même page, section « How Kubernetes applies resource requests and limits » : le runtime ne termine pas un conteneur pour excès de CPU ; au-delà de la limit de mémoire, le noyau arrête un processus et Kubernetes relance le conteneur.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — Control Group v2, section « CPU Interface Files » : le format de `cpu.max`, quota puis période, et les compteurs `nr_periods`, `nr_throttled` et `throttled_usec` de `cpu.stat`.
- #link https://docs.kernel.org/scheduler/sched-bwc.html#statistics — CFS Bandwidth Control, section « Statistics » : la définition de chaque compteur de throttling, et la période par défaut de 100 ms dans la section « Management ».
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, section « Memory Interface Files » : quand l'usage atteint `memory.max` et ne peut pas être réduit, l'OOM killer est invoqué dans le cgroup.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/assign-memory-resource/#exceed-a-container-s-memory-limit — Assign Memory Resources to Containers and Pods, section « Exceed a Container's memory limit » : un conteneur tué pour la mémoire porte la raison `OOMKilled` et est relancé par le kubelet.
- #link https://man7.org/linux/man-pages/man7/signal.7.html — signal(7) : SIGKILL porte le numéro 9 et ne peut être ni intercepté ni ignoré.
- #link https://man7.org/linux/man-pages/man1/bash.1.html — bash(1), section « EXIT STATUS » : un programme terminé par le signal N rend le code 128+N, d'où 137 pour SIGKILL.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#restart-policy — Pod Lifecycle, section « Container restarts » : le kubelet relance un conteneur terminé avec un délai croissant.
