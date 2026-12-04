---
id: perf-premieres-minutes
titre: "Tu te connectes à une machine lente : quelles sont tes dix premières commandes ?"
niveau: 2
tags: [methode, sysstat, diagnostic, checklist]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une méthode répétable, pas une liste d'outils récitée. Il attend que chaque
commande élimine une hypothèse, dans un ordre qui va du plus large au plus précis, et que
tu saches lire ce qu'elle dit en quelques secondes. Ouvrir `top` et trier par CPU, puis
redémarrer le service, inquiète.

## Réponse en 30 secondes

Je reprends la liste publiée par Brendan Gregg chez Netflix en 2015, dix commandes en une
minute. `uptime` pour la charge et sa tendance, `dmesg | tail` pour une erreur du noyau,
OOM ou disque. `vmstat 1` pour la file d'exécution, les tâches bloquées et l'échange.
`mpstat -P ALL 1` pour voir si un seul cœur est plein. `pidstat 1` pour savoir quel
processus consomme. `iostat -xz 1` pour la latence et la file des disques, `free -m` pour
la mémoire disponible. `sar -n DEV 1` pour le débit réseau, `sar -n TCP,ETCP 1` pour les
connexions et les retransmissions. `top` enfin, pour recouper. Je cherche d'abord les
erreurs et la saturation, qui se lisent sans ambiguïté.

## Comprendre

Dans un clone du labo à deux vCPU, deux pannes tournent ensemble : un calcul à un seul
thread et un `dd` qui écrit des blocs de 4 Kio en contournant le cache. Les dix commandes,
lancées dans l'ordre, les isolent en une minute. `uptime` d'abord :
`load average: 1.41, 0.63, 0.48`. La charge monte et approche du nombre de CPU, sans
excès ; elle ne dit pas encore laquelle des deux ressources souffre.

```diagram
type: blocks
caption: Les dix commandes vont du plus large au plus précis ; chaque colonne élimine une famille de causes avant la suivante.
nodes:
  - {id: up, label: uptime, sub: charge et tendance, at: [1, 1]}
  - {id: dm, label: "dmesg | tail", sub: "OOM, erreurs disque", at: [1, 2]}
  - {id: vm, label: "vmstat 1", sub: "r, b, si, so", at: [2, 1], style: accent}
  - {id: mp, label: "mpstat -P ALL 1", sub: "un cœur plein ?", at: [2, 2]}
  - {id: pi, label: "pidstat 1", sub: quel processus, at: [2, 3]}
  - {id: io, label: "iostat -xz 1", sub: "await, aqu-sz", at: [3, 1]}
  - {id: fr, label: "free -m", sub: available, at: [3, 2]}
  - {id: nd, label: "sar -n DEV 1", sub: débit réseau, at: [4, 1]}
  - {id: nt, label: "sar -n TCP,ETCP 1", sub: "connexions, retrans", at: [4, 2]}
  - {id: tp, label: top, sub: recoupement, at: [4, 3]}
groups:
  - {label: "charge, erreurs", from: [1, 1], to: [1, 2]}
  - {label: "CPU", from: [2, 1], to: [2, 3]}
  - {label: "disque, mémoire", from: [3, 1], to: [3, 2]}
  - {label: "réseau", from: [4, 1], to: [4, 2]}
edges:
  - up -> vm
  - vm -> io
  - io -> nd
```

`dmesg | tail` ne montre que des messages anodins, des périphériques boucle et un
avertissement de perf : pas d'OOM, pas d'erreur d'E/S. `vmstat 1` donne la première
vraie piste, `r` à 2, `b` entre 0 et 2, `us` vers 52 et `wa` vers 36 : du calcul et de
l'attente disque en même temps, et un `bo` de 76 Mio par seconde.

`mpstat -P ALL 1` sépare les deux. Le CPU 0 est à 99,01 % en temps utilisateur, le CPU 1
à 70,71 % en `iowait` : un programme à un seul thread sature un cœur, alors que la
moyenne de la machine ne dépasse pas 52 %. C'est la commande qui démasque un goulet
mono-thread. `pidstat 1` nomme les coupables : `stress-ng-cpu` à 99 % et `dd` à 25,74 %,
presque tout en temps système.

```console
09:10:20     CPU    %usr   %nice    %sys %iowait    %irq   %soft  %steal  %guest  %gnice   %idle
09:10:20     all   52.00    0.00   11.00   35.00    0.00    1.00    1.00    0.00    0.00    0.00
09:10:20       0   99.01    0.00    0.00    0.00    0.00    0.00    0.99    0.00    0.00    0.00
09:10:20       1    4.04    0.00   22.22   70.71    0.00    2.02    1.01    0.00    0.00    0.00
```

`iostat -xz 1` montre 17 646 écritures par seconde, `w_await` à 0,04 ms et `aqu-sz` à
0,75 : le disque répond vite, c'est le volume de petites écritures qui coûte, pas un
disque malade. `free -m` affiche 704 Mio disponibles : la mémoire est hors de cause. Les
deux `sar` réseau sont presque à zéro, sans retransmission : le réseau aussi. `top` recoupe
le tout, `stress-ng` à 100 % et `dd` à 30 %.

L'ordre compte parce que chaque étape réduit l'espace des causes. Les premières
commandes coûtent une seconde chacune et ne demandent aucun réglage. Si aucune ne montre
de saturation ni d'erreur, la lenteur est ailleurs : dans l'application, une dépendance
ou l'attente hors CPU décrite dans [[perf-on-off-cpu]].

## Vérifie-le toi-même

Pose les deux pannes dans un clone, attends une minute, puis lance la liste. Prédis ce
que `mpstat` montrera cœur par cœur.

```bash
sudo systemd-run --unit lr09-panne-cpu stress-ng --cpu 1 --timeout 200s
sudo systemd-run --unit lr09-panne-dd dd if=/dev/zero of=/srv/lr09/p bs=4k count=3000000 oflag=direct
```

- `systemd-run --unit` : chaque panne dans son unité transitoire, pour l'arrêter ensuite.
- `stress-ng --cpu 1 --timeout 200s` : un seul calculateur (`--cpu 1`), arrêté après 200 secondes (`--timeout`).
- `bs=4k count=3000000 oflag=direct` : trois millions d'écritures de 4 Kio qui contournent le cache.

```bash
uptime; sudo dmesg | tail -3; vmstat 1 3
```

- `dmesg` : le tampon de messages du noyau ; `tail -3` garde les trois derniers. `sudo` est
  nécessaire sur Debian, où `kernel.dmesg_restrict` vaut 1 : sans lui, `dmesg` répond
  `read kernel buffer failed: Operation not permitted`.
- `vmstat 1 3` : trois lignes à une seconde d'intervalle.

```console
 09:10:17 up 30 min,  1 user,  load average: 1.41, 0.63, 0.48
[ 1310.871709] loop0: detected capacity change from 0 to 131072
[ 1382.148234] loop0: detected capacity change from 0 to 131072
[ 1593.662228] Scheduler tracepoints stat_sleep, stat_iowait, stat_blocked and stat_runtime require the kernel parameter schedstats=enable or kernel.sched_schedstats=1
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 2  2      0 390428  16648 470692    0    0   190  8322 2697   27 15  1 77  7  0  0
 2  0      0 390428  16648 470692    0    0     0 77264 19866 38680 53 10  0 37  0  0
 2  0      0 390428  16648 470692    0    0     0 76324 19620 38184 52 12  0 36  0  0
```

```bash
mpstat -P ALL 1 1; pidstat 1 1
```

- `mpstat -P ALL` : une ligne par CPU en plus de la moyenne ; `1 1` : une mesure d'une seconde.
- `pidstat 1 1` : les processus actifs pendant une seconde.

La sortie de `mpstat` est celle de la section précédente ; voici celle de `pidstat`.

```console
09:10:20      UID       PID    %usr %system  %guest   %wait    %CPU   CPU  Command
09:10:21        0      2713    0.99   24.75    0.00    0.99   25.74     1  dd
09:10:21        0      2715   99.01    0.00    0.00    0.00   99.01     0  stress-ng-cpu
```

```bash
iostat -xz 1 2; free -m; sar -n DEV 1 1; sar -n TCP,ETCP 1 1
```

- `iostat -xz 1 2` : statistiques étendues (`-x`) des disques actifs (`-z`), deux rapports dont seul le second compte.
- `free -m` : la mémoire en Mio.
- `sar -n DEV` : débit par interface réseau ; `sar -n TCP,ETCP` : connexions TCP ouvertes et erreurs, dont les retransmissions.

```console
Device     […]     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz […]  aqu-sz  %util
vda        […] 17646.00  70628.00    11.00   0.06    0.04     4.00 […]    0.75  69.60
               total        used        free      shared  buff/cache   available
Mem:             967         263         380          16         475         704
[…]
09:10:23     active/s passive/s    iseg/s    oseg/s
09:10:24         0.00      0.00      0.00      0.00
09:10:23     atmptf/s  estres/s retrans/s isegerr/s   orsts/s
09:10:24         0.00      0.00      0.00      0.00      0.00
```

Arrête les pannes avec `sudo systemctl stop lr09-panne-cpu lr09-panne-dd`, puis efface
`/srv/lr09/p`.

## Idée reçue

« `top` suffit, il montre tout. » `top` donne une moyenne de tous les CPU et une liste de
processus, mais il cache le cœur saturé par un programme mono-thread, la latence des
disques, les retransmissions TCP et les erreurs du noyau. Ici, sa ligne CPU affichait
50 % d'utilisateur : rien d'alarmant en apparence, alors qu'un cœur était plein.

## Relances probables

- **Pourquoi commencer par `dmesg` si tôt ?** Parce qu'une erreur explique tout d'un coup :
  un OOM qui tue un processus, un disque qui renvoie des erreurs d'E/S, des requêtes TCP
  jetées par saturation de la file d'attente. Une ligne suffit à changer de piste.
- **Et si sysstat n'est pas installé ?** `mpstat`, `pidstat`, `iostat` et `sar` viennent
  du paquet sysstat. Sans lui, `vmstat`, `top` et la lecture de `/proc/stat` et
  `/proc/diskstats` donnent l'essentiel, en moins lisible.
- **Que faire après la liste ?** Creuser la ressource désignée : profil CPU avec perf,
  voir [[perf-perf-flamegraph]], latence disque par histogramme, analyse réseau, ou la
  méthode systématique de [[perf-use]].

## Sources

- #link https://www.brendangregg.com/Articles/Netflix_Linux_Perf_Analysis_60s.pdf — « Linux Performance Analysis in 60,000 Milliseconds », Netflix Tech Blog, 30 novembre 2015, copie de l'auteur : les dix commandes dans cet ordre, chercher d'abord les erreurs et la saturation, r de vmstat au-dessus du nombre de CPU signale la saturation.
- #link https://www.brendangregg.com/blog/2015-12-03/linux-perf-60s-video.html — Brendan Gregg, « Linux Performance Analysis in 60s (video) » : les conclusions tirées de chaque commande et les pistes suivantes, profil CPU et connexions.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#dmesg-restrict — sysctl kernel, dmesg_restrict : à 1, seuls les utilisateurs qui ont CAP_SYSLOG lisent le tampon du noyau avec dmesg.
- #link https://man7.org/linux/man-pages/man1/mpstat.1.html#OPTIONS — mpstat(1) : -P ALL affiche les statistiques de chaque processeur.
- #link https://man7.org/linux/man-pages/man1/sar.1.html#OPTIONS — sar(1) : -n DEV pour les interfaces réseau, -n TCP et ETCP pour l'activité et les erreurs TCP, dont retrans/s.
- #link https://man7.org/linux/man-pages/man1/free.1.html#DESCRIPTION — free(1) : la colonne available estime la mémoire disponible pour de nouvelles applications sans échange.
