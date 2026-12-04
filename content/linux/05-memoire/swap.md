---
id: mem-swap
titre: "Le swap : utile ou à proscrire, et que règle swappiness ?"
niveau: 2
tags: [memoire, swap, swappiness, vmstat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend une position argumentée, pas un dogme : ce que le swap apporte, quand il
nuit, et comment le voir. Il vérifie surtout que tu sais lire `vmstat` et que tu ne prends
pas swappiness pour un seuil de déclenchement. Répondre « swappiness 60 veut dire qu'on
swappe à 60 % de RAM » est l'erreur classique qui inquiète.

## Réponse en 30 secondes

Le swap est une zone de disque où le noyau range des pages anonymes, celles qui n'ont pas de
fichier derrière, pour libérer de la RAM. Sans swap, ces pages sont bloquées en mémoire
jusqu'à la mort du processus, même si personne ne les touche plus. swappiness, 60 par
défaut, n'est pas un seuil : c'est le poids relatif que la récupération donne à l'échange
des pages anonymes face à l'abandon du cache de fichiers, sur une échelle de 0 à 200. Un swap
occupé mais sans trafic est sain : des pages froides dorment sur disque. Le problème, ce sont
les colonnes `si` et `so` de `vmstat` qui restent hautes : la machine relit sans cesse ce
qu'elle vient d'écrire.

## Comprendre

Dans un clone de la VM de labo, 967 Mio de RAM, on active un fichier d'échange de 512 Mio
puis on lance un processus qui écrit sans relâche dans 900 Mio, pendant que `vmstat 1`
relève l'état chaque seconde. Voici des lignes choisies, avant, pendant et après.

```console
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 0  0      0 768372  11564 102800    0    0     0     0   58   35  0  0 100  0  0  0
 2  0  66700  47784   1060  41716  144 65820  8136 67408 10317  675  1 47 48  3  1  0
 1  0 265004  63616    968  17032 338308 378180 338884 378936 47971 22146  8 43 29 20  0  0
 1  0 280940  73504    988  10436 350456 364680 351656 364680 48962 22654  5 43 30 21  0  0
[…]
 0  0  33584 870376    908  24892    0    0     0     0   24   12  0  0 100  0  0  0
```

Pendant le stress, `so`, la mémoire écrite vers le swap, et `si`, la mémoire relue depuis le
swap, dépassent 300 000 Kio par seconde, et `wa`, le temps passé à attendre le disque, monte
à 20 %. Le cache, colonne `cache`, est tombé de 102 800 à environ 10 000 Kio : le noyau a
d'abord jeté le cache de fichiers, puis échangé des pages anonymes. C'est le thrashing,
l'écroulement par échanges : le programme touche ses 900 Mio en boucle, donc chaque page
écrite au swap est relue presque aussitôt. Après la fin du stress, `swpd` garde 33 584 Kio
au swap, mais `si` et `so` retombent à zéro. Ce swap occupé ne coûte rien : ce sont des pages
qu'aucun processus ne réclame.

```diagram
type: blocks
caption: Sous pression, la récupération choisit entre jeter du cache de fichiers et échanger des pages anonymes ; swappiness pondère ce choix.
nodes:
  - {id: rec, label: récupération, sub: "kswapd, swappiness 60", at: [2, 1], style: accent}
  - {id: cache, label: cache de fichiers, sub: "poids 200 − 60 = 140", at: [1, 2]}
  - {id: anon, label: pages anonymes, sub: "poids 60", at: [3, 2]}
  - {id: disque, label: fichier sur disque, sub: "relu au besoin : bi", at: [1, 3], style: store}
  - {id: swap, label: swap, sub: "écrit : so, relu : si", at: [3, 3], style: store}
edges:
  - rec -> cache: jette les pages propres
  - rec -> anon: échange
  - cache --> disque
  - anon -> swap
```

swappiness règle ce choix. La documentation du noyau la définit comme le coût relatif des
entrées-sorties du swap face à celles du système de fichiers, entre 0 et 200, avec 100 pour
un coût égal. Le noyau Debian 13 active le multi-gen LRU, l'algorithme de récupération qui
classe les pages par générations : `/sys/kernel/mm/lru_gen/enabled` vaut `0x0007` dans la VM.
Dans le code de la version 6.12, cet algorithme compare les pages anonymes et le cache avec les
poids swappiness et 200 moins swappiness, corrigés par les relectures récemment observées ;
l'ancien algorithme, décrit par la documentation, pondère de la même façon. À 60, le noyau
préfère donc jeter du cache. Aucune valeur ne fixe un pourcentage de RAM à partir duquel on
échange.

La valeur 0 est le cas où les deux algorithmes divergent. La documentation, écrite pour
l'ancien, dit qu'à 0 le noyau échange encore quand la mémoire libre et le cache passent sous
le seuil haut d'une zone. Le multi-gen LRU, lui, ne parcourt alors plus du tout les pages
anonymes. Dans le clone, avec swappiness à 0 et 512 Mio de swap libres, le même stress de
900 Mio ne met aucune page au swap, et l'OOM killer tue le processus plusieurs dizaines de
fois en huit secondes, `stress-ng` le relançant à chaque fois ; à 1, le swap reprend 32 Mio
et trois processus seulement sont tués.

Faut-il du swap ? Un peu de swap laisse le noyau sortir de la RAM des pages anonymes froides,
une initialisation jamais relue, ce qui laisse plus de place au cache utile. Sans swap,
l'OOM killer arrive plus vite et plus brutalement, mais sans phase de lenteur. Sur un nœud
Kubernetes, le choix dépend de la configuration du kubelet, voir [[res-memoire-oom-swap]].

## Vérifie-le toi-même

Fais-le dans une machine jetable : `swapon` change l'état global du noyau. Relève l'état de
départ, puis crée et active le fichier d'échange.

```bash
free -h; cat /proc/sys/vm/swappiness
sudo fallocate -l 512M /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
sudo swapon --show
```

- `free -h` : tailles en unités lisibles.
- `fallocate -l 512M` : réserve un fichier de 512 Mio sans écrire ses blocs.
- `chmod 600` : réserve le fichier à root, puisqu'il contiendra des pages de mémoire de
  tous les processus.
- `mkswap` : écrit l'en-tête de zone d'échange ; `swapon` : active la zone.
- `swapon --show` : liste les zones actives, leur taille, leur usage et leur priorité.

```console
60
Setting up swapspace version 1, size = 512 MiB (536866816 bytes)
no label, UUID=412c9095-370e-42a9-9073-fc3edbd34079
NAME      TYPE SIZE USED PRIO
/swapfile file 512M   0B   -2
```

Prédis maintenant ce que montreront `si` et `so` pendant le stress, puis après.

```bash
vmstat 1 28 > /tmp/vm.txt & sleep 2; stress-ng --vm 1 --vm-bytes 900M --vm-keep --timeout 20s --metrics-brief 2>&1 | tail -4; wait; cat /tmp/vm.txt; free -h; sudo swapon --show
```

- `vmstat 1 28` : une ligne par seconde, 28 fois ; la première ligne est une moyenne depuis
  le démarrage.
- `stress-ng --vm 1 --vm-bytes 900M` : un processus qui écrit en boucle dans 900 Mio.
- `--vm-keep` : garde la même zone au lieu de la libérer et de la reprendre à chaque tour.
- `--timeout 20s` : arrête le stress après 20 secondes ; `--metrics-brief` : résumé court.
- `wait` : attend la fin de `vmstat`, lancé en arrière-plan.

Les lignes de `vmstat` sont celles de « Comprendre ». La fin de la sortie montre le swap
occupé au repos.

```console
               total        used        free      shared  buff/cache   available
Mem:           967Mi       173Mi       849Mi       4.0Ki        27Mi       794Mi
Swap:          511Mi        32Mi       479Mi
NAME      TYPE SIZE  USED PRIO
/swapfile file 512M 32.2M   -2
```

Compare enfin swappiness à 0. Prédis si `pswpout`, le compteur des pages écrites au swap,
bougera.

```bash
grep pswpout /proc/vmstat; sudo sysctl vm.swappiness=0; stress-ng --vm 1 --vm-bytes 900M --vm-keep --timeout 8s > /dev/null 2>&1; sudo journalctl -k --since "-15s" --no-pager | grep -c "Killed process"; grep pswpout /proc/vmstat; sudo sysctl vm.swappiness=60
```

- `sysctl vm.swappiness=0` : règle swappiness à 0 pour tout le noyau, jusqu'au redémarrage.
- `journalctl -k --since "-15s"` : les messages du noyau des 15 dernières secondes ;
  `--no-pager` : sans pager.
- `grep -c` : compte les lignes qui contiennent le motif, ici les meurtres de l'OOM killer.

```console
pswpout 3581295
vm.swappiness = 0
41
pswpout 3581295
vm.swappiness = 60
```

`pswpout` n'a pas bougé : aucune page n'est partie au swap, et l'OOM killer a frappé 41 fois.

## Idée reçue

« swappiness à 0 garde le swap pour le dernier recours. » C'était vrai avec l'ancien
algorithme, et c'est ce que dit encore la documentation. Avec le multi-gen LRU, actif par
défaut sur Debian 13, la valeur 0 coupe la récupération des pages anonymes : la VM tue des
processus alors que son swap est vide. Pour un swap de dernier recours, on choisit 1 ; pour
l'interdire à un service, on met `memory.swap.max` à 0 dans son cgroup ; et on vérifie
`/sys/kernel/mm/lru_gen/enabled` avant de transposer un réglage d'une machine à l'autre.

## Relances probables

- **Comment savoir quels processus sont au swap ?** Le champ `VmSwap` de
  `/proc/PID/status` donne la part de pages anonymes privées de chaque processus partie au
  swap ; le champ `Swap` de `/proc/PID/smaps` la détaille région par région, et celui de
  `smaps_rollup` en donne le total.
- **Le swap ralentit-il l'OOM ?** Oui : la machine passe par une phase de lenteur où la
  pression mémoire monte, ce que PSI mesure, voir [[mem-psi]].
- **Que veut dire la colonne `PRIO` de `swapon --show` ?** Le noyau remplit d'abord la zone
  de priorité la plus haute. Une valeur négative, comme -2 ici, est attribuée
  automatiquement quand on n'en fixe pas avec `swapon -p`.

## Sources

- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#swappiness — Documentation for /proc/sys/vm/, `swappiness` : coût relatif des entrées-sorties du swap et du système de fichiers, de 0 à 200, 100 pour un coût égal, 60 par défaut ; à 0, échange seulement sous le seuil haut d'une zone, comportement de l'ancien algorithme.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/mm/vmscan.c?h=linux-6.12.y — Code du noyau 6.12, mm/vmscan.c : `get_scan_count` (ancien algorithme) et `get_type_to_scan` (multi-gen LRU) pondèrent l'anonyme par swappiness et le cache par 200 moins swappiness ; dans `isolate_folios`, une swappiness nulle limite le multi-gen LRU au cache de fichiers.
- #link https://docs.kernel.org/admin-guide/mm/multigen_lru.html#kill-switch — Multi-Gen LRU, « Kill switch » : le fichier `/sys/kernel/mm/lru_gen/enabled`, dont le bit `0x0001` active l'algorithme ; sa valeur par défaut suit `CONFIG_LRU_GEN_ENABLED`.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#reclaim — Concepts overview, « Reclaim » : kswapd réveillé au seuil bas, récupération directe au seuil minimal, pages de cache jetées et pages anonymes échangées.
- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#FIELD_DESCRIPTION_FOR_VM_MODE — vmstat(8) : `si` et `so`, mémoire relue depuis et écrite vers le disque d'échange par seconde, `swpd`, `wa`.
- #link https://man7.org/linux/man-pages/man8/swapon.8.html#OPTIONS — swapon(8) : `--show`, et `-p` pour la priorité ; sans priorité donnée, le noyau en attribue une négative.
- #link https://man7.org/linux/man-pages/man2/swapon.2.html#DESCRIPTION — swapon(2), « Priority » : les pages d'échange sont prises dans les zones par ordre de priorité, la plus haute d'abord.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5), `VmSwap` : mémoire virtuelle anonyme privée partie au swap.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.swap.max` : plafond de swap d'un cgroup.
- #link https://manpages.debian.org/trixie/stress-ng/stress-ng.1.en.html — stress-ng(1) de Debian 13 : `--vm`, `--vm-bytes`, `--vm-keep`, `--timeout`, `--oomable` (pas de relance d'un stresseur tué par l'OOM killer) et l'ajustement des notes OOM des stresseurs, que `--no-oom-adjust` désactive.
