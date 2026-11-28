---
id: res-memoire-oom-swap
titre: "Quand la mémoire manque, qui tue quoi, et selon quels critères ?"
niveau: 4
tags: [memoire, oom, cgroup-v2, swap]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui distingue trois événements que les tableaux de bord
confondent : un conteneur qui atteint sa propre limite, un nœud dont le kubelet évince
des Pods, et un nœud où le noyau tue un processus en urgence. La réponse qui inquiète met
tout sous le mot « OOM », ou affirme que Kubernetes interdit le swap.

## Réponse en 30 secondes

Trois acteurs peuvent agir. Quand un conteneur atteint sa limit, écrite dans `memory.max`,
l'OOM killer du noyau intervient dans son cgroup et, en cgroup v2, tue tous les processus
du conteneur ensemble. Quand c'est le nœud qui manque de mémoire, le kubelet évince des
Pods entiers avant la catastrophe. S'il n'a pas le temps, l'OOM killer global du noyau
choisit le processus au score le plus élevé. Le kubelet oriente ce choix par
`oom_score_adj` : −997 pour un conteneur `Guaranteed`, 1000 pour un `BestEffort`, entre
les deux pour un `Burstable` selon sa request. Le swap n'est plus interdit : il est
stable depuis la version 1.34, désactivé pour les Pods par défaut, et en mode
`LimitedSwap` seuls les Pods `Burstable` y ont droit.

## Comprendre

Dans le laboratoire, le Pod `memoire` fait tourner un seul processus, `pause`, qui occupe
5 Mo, avec une limit de `128Mi`. Une commande lancée dans le conteneur par `kubectl exec`
alloue 200 Mi. Le noyau tue le processus fautif, ce qui est attendu, mais aussi `pause`,
qui n'avait rien fait : le conteneur redémarre avec la raison `OOMKilled`. Le journal du
noyau donne la cause en toutes lettres, « going to be killed due to memory.oom.group set ».

Le tableau sépare les trois événements.

| Qui agit | Déclencheur | Victime | Trace |
|---|---|---|---|
| Noyau, dans le cgroup | le conteneur atteint `memory.max` | tous les processus du conteneur | `OOMKilled`, code 137, conteneur relancé |
| Kubelet | `memory.available` sous le seuil d'éviction | un Pod entier | Pod `Failed`, raison `Evicted` |
| Noyau, sur tout le nœud | mémoire épuisée avant que le kubelet réagisse | le processus au score le plus élevé | conteneur tué puis relancé |

Le premier étage est local au conteneur. Le cgroup, groupe de processus dont le noyau
compte la mémoire, porte la limit dans `memory.max`. Quand l'usage l'atteint et que rien
ne peut être récupéré, l'OOM killer est invoqué dans ce cgroup seulement. En cgroup v2,
le kubelet positionne en plus `memory.oom.group` à 1 sur le cgroup de chaque conteneur :
le noyau traite alors le conteneur comme un tout et tue tous ses processus, plutôt que de
laisser tourner un conteneur à moitié mort. En cgroup v1, un seul processus était tué, et
un serveur pouvait perdre un worker sans que personne le voie. Le réglage
`singleProcessOOMKill` du kubelet rétablit l'ancien comportement.

Le deuxième étage est l'éviction par le kubelet, décrite dans [[res-eviction]]. Elle est
préférable parce qu'elle connaît les Pods, leurs requests et leurs priorités.

Le troisième étage est le filet de sécurité. Si la mémoire du nœud s'épuise plus vite que
le kubelet ne l'observe, le noyau calcule pour chaque processus un score, fondé sur la
part de la mémoire du nœud qu'il occupe, auquel il ajoute `oom_score_adj`. Le kubelet
écrit cette note à la création de chaque conteneur. Un `Guaranteed` reçoit −997 et ne
sera tué qu'en dernier. Un `BestEffort` reçoit 1000, le maximum. Un `Burstable` reçoit
une valeur entre 2 et 999 qui baisse quand sa request de mémoire grandit : demander
beaucoup de mémoire protège, à condition de la demander honnêtement. Le kubelet et
containerd tournent à −999, donc mieux protégés encore que les Pods `Guaranteed`.

Le **swap** complète le tableau. Par défaut, le kubelet refuse de démarrer sur un nœud où
le swap est actif. Avec `failSwapOn: false` il démarre, et le comportement dépend de
`memorySwap.swapBehavior`. La valeur par défaut, `NoSwap`, fait écrire 0 dans
`memory.swap.max` de chaque conteneur : les Pods n'utilisent pas le swap, même s'il
existe. La valeur `LimitedSwap` l'ouvre aux seuls Pods `Burstable`, chacun recevant une
part du swap proportionnelle à sa request de mémoire rapportée à la mémoire du nœud. Les
Pods `Guaranteed` et `BestEffort` en restent exclus, ainsi que les Pods de haute priorité.

Reste la fonctionnalité Memory QoS, beta depuis la version 1.37. Elle utilise deux
autres fichiers de cgroup v2 : `memory.high`, au-delà duquel le noyau ralentit les
allocations au lieu de tuer, et `memory.min`, une mémoire que le noyau ne reprend jamais.
Elle exige un réglage explicite du kubelet. Sans lui, comme dans le laboratoire,
`memory.high` vaut `max` et `memory.min` vaut 0.

## Vérifie-le toi-même

Crée un Pod au repos avec une limit de mémoire, puis lis les réglages de mémoire de son
cgroup et la note du processus numéro 1.

```bash
kubectl create namespace demo-res-memoire
kubectl apply -n demo-res-memoire -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: memoire
spec:
  nodeName: kubebank-worker
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: 200m, memory: 128Mi}
EOF
kubectl -n demo-res-memoire wait --for=condition=Ready pod/memoire --timeout=60s
kubectl -n demo-res-memoire exec memoire -- sh -c 'cd /sys/fs/cgroup && grep . memory.min memory.low memory.high memory.max memory.swap.max memory.oom.group'
kubectl -n demo-res-memoire exec memoire -- cat /proc/1/oom_score_adj
```

- `-n demo-res-memoire` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` borne l'attente.
- `exec memoire --` : exécute dans le conteneur la commande placée après `--`.
- `sh -c '...'` : lance un shell pour enchaîner `cd` et `grep` ; `grep .` affiche chaque
  fichier précédé de son nom.

```console
memory.min:0
memory.low:0
memory.high:max
memory.max:134217728
memory.swap.max:0
memory.oom.group:1
998
```

La limit de `128Mi` est dans `memory.max`, le swap est à zéro, le groupe d'OOM est
activé, et la note vaut 998 pour ce Pod `Burstable`. Alloue maintenant 200 Mi depuis un
second processus du même conteneur. Prédis ce que devient le processus `pause`.

```bash
kubectl -n demo-res-memoire exec memoire -- /agnhost stress --mem-total 200Mi --mem-alloc-size 20Mi --mem-alloc-sleep 100ms
sleep 5
kubectl -n demo-res-memoire get pod memoire
```

- `--mem-total 200Mi` : la quantité totale à allouer.
- `--mem-alloc-size 20Mi` : la taille de chaque allocation.
- `--mem-alloc-sleep 100ms` : la pause entre deux allocations.
- `sleep 5` : laisse au kubelet le temps de constater la mort du conteneur ; lancé tout de
  suite, `get pod` affiche encore `RESTARTS 0`.

```console
I1127 22:43:02.977233      25 stress.go:67] Allocating "200Mi" memory, in "20Mi" chunks, with a 100ms sleep between allocations
command terminated with exit code 137
NAME      READY   STATUS    RESTARTS     AGE
memoire   1/1     Running   1 (5s ago)   6s
```

La commande a été tuée, code 137, et le compteur `RESTARTS` vaut 1 : le processus
principal est mort aussi. Le journal du noyau du nœud raconte l'ordre des faits.

```bash
docker exec kubebank-worker dmesg \
  | grep -o -E 'cri-containerd-.*oom.group set|Memory cgroup out of memory: Killed process.*' \
  | tail -n 4
```

- `docker exec kubebank-worker` : exécute la commande dans le nœud, un conteneur Docker
  avec kind.
- `dmesg` : affiche le journal du noyau. Dans un nœud kind, c'est celui de ta machine.
- `grep -o -E` : `-E` active les expressions régulières étendues, pour le `|` entre les
  deux motifs ; `-o` n'affiche que la partie de la ligne qui correspond, sans l'horodatage
  ni le début du chemin du cgroup.
- `tail -n 4` : ne garde que les quatre dernières lignes.

```console
Memory cgroup out of memory: Killed process 1389748 (agnhost) total-vm:1339224kB, anon-rss:122496kB, file-rss:24320kB, shmem-rss:0kB, UID:0 pgtables:420kB oom_score_adj:998
cri-containerd-5ed3c1a5caad5514a3a48a5ee6200543bfae1eff71f8816b56a141fa35174be0.scope are going to be killed due to memory.oom.group set
Memory cgroup out of memory: Killed process 1389612 (agnhost) total-vm:1272532kB, anon-rss:5376kB, file-rss:24320kB, shmem-rss:0kB, UID:0 pgtables:196kB oom_score_adj:998
Memory cgroup out of memory: Killed process 1389760 (agnhost) total-vm:1339224kB, anon-rss:122496kB, file-rss:24320kB, shmem-rss:0kB, UID:0 pgtables:420kB oom_score_adj:998
```

La première ligne est la victime désignée, le programme qui allouait : son champ
`anon-rss` vaut 122 496 kB, presque toute la limit. La deuxième annonce que le reste du
cgroup du conteneur va suivre. La troisième est la mort de `pause` : avec 5 376 kB, il
n'était pour rien dans le dépassement. La quatrième porte un autre numéro, mais exactement
les mêmes chiffres de mémoire que la première ; le journal ne permet pas d'en dire plus.
Les compteurs du cgroup du Pod, lus sur le nœud, gardent la trace de l'événement après le redémarrage.

```bash
u=$(kubectl -n demo-res-memoire get pod memoire -o jsonpath='{.metadata.uid}' | tr - _)
docker exec kubebank-worker cat /sys/fs/cgroup/kubelet.slice/kubelet-kubepods.slice/kubelet-kubepods-burstable.slice/kubelet-kubepods-burstable-pod$u.slice/memory.events
```

- `-o jsonpath='{.metadata.uid}'` : l'identifiant unique du Pod.
- `tr - _` : remplace les tirets par des tirets bas, comme dans le nom du cgroup.

```console
low 0
high 0
max 22
oom 1
oom_kill 3
oom_group_kill 1
```

Un événement d'OOM, un groupe tué, trois processus morts, ceux des trois lignes « Killed
process » du journal. Regarde enfin le swap : ce que le nœud possède et ce que le kubelet en fait.

```bash
docker exec kubebank-worker grep SwapTotal /proc/meminfo
kubectl get --raw /api/v1/nodes/kubebank-worker/proxy/configz | grep -o -E '"failSwapOn":[a-z]*,"memorySwap":\{[^}]*\}'
```

- `grep SwapTotal /proc/meminfo` : la quantité de swap que voit le nœud. Un nœud kind voit
  celle de ta machine, donc `0 kB` si elle n'en a pas.
- `--raw` : interroge directement ce chemin de l'API, qui relaie vers le kubelet du nœud
  et renvoie sa configuration courante.
- `grep -o` : n'affiche que le fragment qui correspond au motif.

```console
SwapTotal:       1998844 kB
"failSwapOn":false,"memorySwap":{}
```

Le nœud voit ici 2 Go de swap, le kubelet a accepté de démarrer, et `memorySwap` est vide,
donc en `NoSwap` : c'est pourquoi `memory.swap.max` valait 0 dans le conteneur. Termine
par la note des deux démons du nœud, puis supprime le namespace.

```bash
docker exec kubebank-worker sh -c 'for n in kubelet containerd; do echo "$n $(cat /proc/$(pidof $n)/oom_score_adj)"; done'
kubectl delete namespace demo-res-memoire
```

- `pidof` : donne le numéro du processus dont le nom est passé en argument.

```console
kubelet -999
containerd -999
namespace "demo-res-memoire" deleted
```

## Idée reçue

« Kubernetes exige de désactiver le swap. » C'était vrai longtemps, et le kubelet refuse
toujours par défaut de démarrer sur un nœud où le swap est actif. Mais la prise en charge
du swap est stable depuis la version 1.34. Le laboratoire le montre : lors du relevé, ses
nœuds voyaient les 2 Go de swap de la machine hôte, et le kubelet tournait, avec
`failSwapOn: false`. Ce qui reste vrai, c'est que
les Pods n'y touchent pas tant que le nœud n'est pas configuré en `LimitedSwap`, et que le
scheduler ne tient aucun compte du swap pour placer les Pods.

## Relances probables

- **Pourquoi un conteneur est-il OOMKilled alors que son application consomme peu ?**
  Parce que la limite compte tout le cgroup : les autres processus du conteneur, le cache
  de fichiers que le noyau n'a pas pu libérer, et les volumes `emptyDir` en mémoire. Avec
  `memory.oom.group`, un processus secondaire gourmand emporte le principal.
- **Comment protéger un Pod de l'OOM killer global ?** En lui donnant la classe
  `Guaranteed`, qui vaut une note de −997, ou une priorité `system-node-critical`, qui
  donne la même note. Les classes sont décrites dans [[res-qos]].
- **Faut-il activer le swap ?** Pour des workloads qui allouent beaucoup et touchent peu,
  il évite des morts lors d'un pic. Le prix est une latence imprévisible, et la
  documentation recommande un swap chiffré, sur un disque rapide, et pas de swap sur les
  nœuds du control plane.
- **À quoi sert `memory.high` ?** À ralentir un conteneur avant qu'il atteigne sa limit.
  Avec Memory QoS et un `memoryThrottlingFactor`, le kubelet le place entre la request et
  la limit des conteneurs `Burstable`.

## Ce qui distingue une réponse senior

Une réponse senior part du symptôme et remonte au bon étage. Un `OOMKilled` isolé avec un
nœud au large désigne la limit du conteneur, et le correctif est dans le manifeste. Des
Pods `Evicted` désignent le dimensionnement du nœud ou des requests sous-évaluées. Des
OOM kills sans éviction préalable signalent que la mémoire monte plus vite que le kubelet
n'observe, ce qui se traite par des réserves `kubeReserved` et `systemReserved` et par un
seuil d'éviction plus large. Elle sait aussi que le passage à cgroup v2 a changé le
comportement : un conteneur à plusieurs processus qui survivait à la mort d'un worker est
maintenant redémarré en entier. Elle cite enfin l'effet d'une request de mémoire égale à
la limit pour les charges qui font beaucoup d'entrées-sorties, que la documentation
recommande parce que le kubelet compte le cache actif comme non récupérable.

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#node-out-of-memory-behavior — Node-pressure Eviction, section « Node out of memory behavior » : les valeurs de `oom_score_adj` par classe de QoS, le calcul du score par le noyau, et le redémarrage possible d'un conteneur tué.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, section « Memory Interface Files » : `memory.max`, `memory.high`, `memory.min`, `memory.oom.group` et les compteurs `oom`, `oom_kill` et `oom_group_kill` de `memory.events`.
- #link https://kubernetes.io/blog/2026/10/06/kubernetes-cgroups-v2-shift/ — The Shift to cgroup v2 in Kubernetes, section « Container-aware OOM handling » : en cgroup v2 le kubelet positionne `memory.oom.group` sur chaque conteneur, sauf si `singleProcessOOMKill` est vrai.
- #link https://kubernetes.io/docs/reference/config-api/kubelet-config.v1beta1/ — Kubelet Configuration (v1beta1) : les champs `singleProcessOOMKill`, `oomScoreAdj`, `failSwapOn` et `memorySwap`.
- #link https://kubernetes.io/docs/concepts/cluster-administration/swap-memory-management/ — Swap memory management : le kubelet ne démarre pas par défaut avec du swap, les comportements `NoSwap` et `LimitedSwap`, et les recommandations d'usage.
- #link https://kubernetes.io/docs/concepts/cluster-administration/swap-memory-management/#how-is-the-swap-limit-being-determined-with-limitedswap — même page, section « How is the swap limit being determined with LimitedSwap? » : seuls les Pods Burstable utilisent le swap, en proportion de leur request de mémoire.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/#memory-qos-with-cgroup-v2 — Pod Quality of Service Classes, section « Memory QoS with cgroup v2 » : `memory.high` et `memory.min` ne sont posés que si `memoryThrottlingFactor` ou `memoryReservationPolicy` sont configurés.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `NodeSwap` stable depuis la version 1.34, `MemoryQoS` beta depuis la version 1.37.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#active-file-memory-is-not-considered-as-available-memory — Node-pressure Eviction, section « active_file memory is not considered as available memory » : le contournement par une request de mémoire égale à la limit.
