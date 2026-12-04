---
id: perf-on-off-cpu
titre: "Le service est lent : calcul, attente disque, verrou ou dépendance externe, comment trancher ?"
niveau: 3
tags: [off-cpu, wchan, etats, diagnostic]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais qu'un service lent n'est pas forcément un service qui
calcule. Il attend la distinction entre temps sur le CPU et temps hors CPU, l'usage de
l'état du processus et de la fonction du noyau où il dort, et une méthode pour remonter à
la ressource attendue. Lancer un profileur CPU sur un processus qui passe 99 % de son
temps à attendre une base de données inquiète.

## Réponse en 30 secondes

Le temps d'une requête se partage entre le temps sur le CPU et le temps hors CPU, où le
thread attend. Je commence par l'état dans `ps` : `R`, il calcule ou attend un CPU ; `D`,
il attend une entrée-sortie disque ; `S`, il dort sur un événement, verrou, socket ou
minuterie. La colonne `wchan` donne la fonction du noyau où il dort, et
`/proc/PID/stack` toute la pile noyau. `submit_bio_wait` désigne le disque,
`locks_lock_inode_wait` un verrou de fichier, `sk_wait_data` une socket qui attend des
données d'un autre service. Je compare enfin le temps CPU consommé au temps écoulé : si
le CPU ne représente qu'une petite part, le profileur CPU ne trouvera rien.

## Comprendre

Dans un clone du labo, quatre processus sont lents chacun pour une raison différente : un
calculateur, un `dd` qui lit un disque gelé, un `flock` qui attend un verrou détenu par un
autre, et un client Python qui attend la réponse d'un serveur muet. `ps` les distingue
d'une ligne.

```console
    PID STAT WCHAN                          COMMAND
   2304 Ds   submit_bio_wait                dd
   2305 R    -                              stress-ng-cpu
   2311 Ss   locks_lock_inode_wait          flock
   2316 Ss   wait_woken                     python3
```

Le calculateur est en `R` et n'a pas de `wchan` : il tourne. Le `dd` est en `D`, le
sommeil ininterruptible, dans `submit_bio_wait`, la fonction qui attend la fin d'une
requête bloc. Le `flock` et le client sont tous deux en `S`, le sommeil ordinaire, mais
`wchan` ne montre que la fonction la plus haute. Pour le client, `wait_woken` est
générique ; la pile noyau complète lève l'ambiguïté.

```console
== 2316 python3
18263097 3267424 10
[<0>] wait_woken+0x52/0x60
[<0>] sk_wait_data+0x17e/0x1a0
[<0>] tcp_recvmsg_locked+0x237/0xa50
[<0>] tcp_recvmsg+0x87/0x210
```

La pile se lit de haut en bas, de la fonction où le thread dort vers celles qui l'y ont
mené : `tcp_recvmsg` puis `sk_wait_data`, il attend des données sur une connexion TCP.
La lenteur est chez le serveur, pas dans ce processus. La première ligne vient de
`/proc/PID/schedstat` : 18 ms passées sur le CPU et 3 ms à attendre un CPU, pour plus de
trois secondes de vie. Le calculateur, lui, affiche 4,1 s sur le CPU.

```diagram
type: blocks
caption: Le temps écoulé d'un thread se découpe en temps sur le CPU et en attentes ; chaque attente a son état, sa fonction du noyau et son outil.
nodes:
  - {id: rq, label: attend un CPU, sub: "R, schedstat champ 2", at: [1, 1]}
  - {id: oncpu, label: sur le CPU, sub: "R, pas de wchan", at: [2, 1], style: accent}
  - {id: io, label: attend le disque, sub: "D, submit_bio_wait", at: [1, 2]}
  - {id: lock, label: attend un verrou, sub: "S, locks_lock_inode_wait", at: [2, 2]}
  - {id: net, label: attend un service, sub: "S, sk_wait_data", at: [3, 2]}
  - {id: t1, label: "perf, flame graph", sub: profil CPU, at: [3, 1], style: ext}
  - {id: t2, label: "pile noyau, bpftrace", sub: analyse hors CPU, at: [4, 2], style: ext}
groups:
  - {label: "temps sur le CPU ou prêt", from: [1, 1], to: [2, 1]}
  - {label: "temps hors CPU", from: [1, 2], to: [3, 2]}
edges:
  - oncpu -> t1
  - net -> t2
```

La méthode tient en trois questions. La première : quelle part du temps écoulé est du
CPU ? Compare le temps CPU, dans `ps -o time` ou le premier champ de `schedstat`, au temps
de réponse. La deuxième : si le thread est prêt mais n'a pas de CPU, c'est une
saturation ou un bridage, traités dans [[perf-attente-cpu]]. La troisième : s'il dort,
sur quoi ? La pile noyau nomme la ressource. Échantillonner plusieurs fois `wchan` ou la
pile, toutes les secondes, donne une statistique grossière des attentes sans outil
particulier ; bpftrace fait la même chose proprement, voir [[perf-ebpf]].

Une limite à retenir : un verrou entre threads d'un même programme, un mutex en espace
utilisateur, ne passe dans le noyau que lorsqu'il y a contention, par l'appel `futex`. La
pile noyau montre alors `futex_wait`, sans dire quel verrou du programme ; il faut la pile
utilisateur, que donnent un débogueur ou un outil eBPF.

## Vérifie-le toi-même

Crée un verrou de fichier disputé dans un clone, puis observe celui qui attend. Prédis
son état et sa colonne `wchan`.

```bash
sudo systemd-run --unit lr09-detenteur flock /srv/lr09/verrou sleep 600
sudo systemd-run --unit lr09-verrou flock /srv/lr09/verrou true
```

- `systemd-run --unit` : lance chaque commande dans une unité transitoire nommée.
- `flock /srv/lr09/verrou sleep 600` : prend un verrou exclusif sur le fichier et le garde pendant `sleep 600`.
- `flock /srv/lr09/verrou true` : demande le même verrou et attend qu'il se libère.

```bash
P=$(systemctl show -P MainPID lr09-verrou)
sudo ps -o pid,stat,wchan:30,comm -p $P
sudo cat /proc/$P/schedstat; sudo head -4 /proc/$P/stack
```

- `systemctl show -P MainPID` : le PID principal de l'unité.
- `ps -o … -p` : les colonnes choisies pour ce seul PID ; `wchan:30` élargit la colonne à 30 caractères.
- `sudo` : `wchan` ne se lit que pour un processus qu'on a le droit de tracer ; sans root, la colonne afficherait `-` pour ce processus de root.
- `/proc/$P/schedstat` : temps sur le CPU, temps d'attente d'un CPU, en nanosecondes, et nombre de tranches.
- `/proc/$P/stack` : la pile du noyau, lisible par root seulement ; `head -4` garde les quatre premiers cadres.

```console
    PID STAT WCHAN                          COMMAND
   2311 Ss   locks_lock_inode_wait          flock
5084267 7100108 6
[<0>] locks_lock_inode_wait+0xb7/0x1d0
[<0>] __do_sys_flock+0x1b5/0x1e0
[<0>] do_syscall_64+0x87/0x180
[<0>] entry_SYSCALL_64_after_hwframe+0x76/0x7e
```

Le processus a passé 5 ms sur le CPU en tout et dort dans l'appel système `flock`.
Libère le verrou avec `sudo systemctl stop lr09-detenteur` : `lr09-verrou` se termine
aussitôt. Efface ensuite `/srv/lr09/verrou`.

## Idée reçue

« Un service lent, c'est un problème de CPU, il faut profiler. » Un profileur CPU
n'échantillonne que les threads qui tournent. Le client Python de cet exemple, lent de
plusieurs secondes, a consommé 18 ms de CPU : il n'apparaîtrait presque pas dans un flame
graph. Les attentes demandent une analyse hors CPU, par l'état, la pile noyau ou un
traçage des changements de contexte.

## Relances probables

- **Pourquoi l'état `D` est-il si redouté ?** Au labo, un `kill -9` sur le `dd` bloqué
  laisse le processus en `Ds` : `SigPnd` vaut `0000000000000100`, le bit de `SIGKILL`, en
  attente. Il ne meurt qu'à la reprise du disque. Un stockage qui ne répond plus laisse
  donc des processus impossibles à tuer et une charge qui grimpe, comme le montre
  [[perf-load-average]].
- **Comment voir le temps hors CPU d'un programme entier ?** En traçant les changements de
  contexte avec leurs piles, par exemple avec l'outil `offcputime` de BCC ou un script
  bpftrace, qui additionnent le temps passé endormi par pile.
- **Et un service qui attend un autre service, comment le prouver ?** La pile montre
  `tcp_recvmsg`, puis `ss -tnp` montre la connexion, son adresse distante et les données
  en attente dans les files d'envoi et de réception.

## Sources

- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1), codes d'état : D sommeil ininterruptible (en général une E/S), R en cours ou prêt, S sommeil interruptible.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#STANDARD_FORMAT_SPECIFIERS — ps(1), colonnes : wchan, la fonction du noyau où le processus dort, et time, le temps CPU cumulé.
- #link https://man7.org/linux/man-pages/man5/proc_pid_wchan.5.html#DESCRIPTION — proc_pid_wchan(5) : la fonction du noyau où dort le processus, lisible seulement après un contrôle d'accès de type ptrace.
- #link https://man7.org/linux/man-pages/man8/ss.8.html#OPTIONS — ss(8) : -t pour TCP, -n sans résolution de noms, -p pour le processus propriétaire de chaque socket.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : SigPnd et ShdPnd, masques des signaux en attente pour le thread et pour le processus.
- #link https://man7.org/linux/man-pages/man5/proc_pid_stack.5.html#DESCRIPTION — proc_pid_stack(5) : trace symbolique de la pile noyau du processus, accès soumis à un contrôle de type ptrace.
- #link https://docs.kernel.org/scheduler/sched-stats.html#proc-pid-schedstat — Scheduler statistics : /proc/PID/schedstat donne le temps sur le CPU et le temps d'attente dans une file d'exécution, en nanosecondes.
- #link https://www.brendangregg.com/offcpuanalysis.html — Off-CPU Analysis : mesurer le temps où les threads sont bloqués hors CPU, avec leurs piles, en complément du profilage CPU ; l'outil offcputime de BCC.
- #link https://man7.org/linux/man-pages/man2/futex.2.html#DESCRIPTION — futex(2) : un verrou en espace utilisateur n'appelle le noyau que pour attendre ou réveiller en cas de contention.
