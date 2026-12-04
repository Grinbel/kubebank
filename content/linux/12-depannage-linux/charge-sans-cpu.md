---
id: diag-charge-sans-cpu
titre: "Load average à 30, CPU à 5 % : où cherches-tu ?"
niveau: 3
tags: [load-average, etat-d, hung-task, stockage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que la charge Linux compte aussi les tâches bloquées en sommeil
non interruptible, l'état D, et pas seulement celles qui veulent du CPU. Il attend la
commande qui trouve ces tâches, la lecture de l'endroit où elles attendent dans le noyau, et
les suspects habituels : stockage lent, NFS injoignable, système de fichiers gelé. Le candidat
qui conclut « la machine est surchargée, il faut plus de CPU » inquiète.

## Réponse en 30 secondes

Sous Linux, la charge moyenne compte les tâches prêtes à tourner, état R, et celles en
sommeil non interruptible, état D, qui attendent presque toujours le stockage. Une charge de
30 avec un CPU au repos, ce sont donc des tâches en D. Je les liste avec
`ps -eo pid,stat,wchan:32,comm` filtré sur un D, en root pour voir la colonne `wchan`, puis je
lis `/proc/PID/stack` pour savoir où elles attendent. Les causes classiques sont un disque
ou un volume cloud qui ne répond plus, un montage NFS injoignable, ou un système de fichiers
gelé pendant un instantané. Le noyau écrit « blocked for more than 120 seconds » dans son
journal pour les plus longues attentes.

## Comprendre

Dans un clone de la VM, un système de fichiers ext4 est monté sur un périphérique
device-mapper, `lr12-lent`. `dmsetup suspend` le suspend : le noyau synchronise et gèle le
système de fichiers, puis retient toute nouvelle entrée-sortie. Six petits shells essaient
d'y écrire un fichier. Une minute et demie plus tard, la charge vaut 4,89 et monte vers 6,
tandis que `vmstat` affiche 100 % d'inactivité, 0 % d'attente d'entrées-sorties, et 0 dans
sa colonne `b` des processus bloqués.

```diagram
type: blocks
caption: Les six shells dorment en état D sur le verrou du système de fichiers gelé ; la charge les compte, vmstat et l'iowait non.
nodes:
  - {id: sh, label: "6 × sh, état D", sub: "echo > mnt/f…", at: [1, 1], style: ext}
  - {id: fs, label: "ext4 gelé", sub: "attend percpu_rwsem_wait", at: [2, 1], style: accent}
  - {id: dm, label: "dm lr12-lent", sub: "suspendu", at: [3, 1], style: muted}
  - {id: load, label: "load average", sub: "R + D : 4,89 puis 6", at: [1, 2]}
  - {id: vm, label: "vmstat", sub: "id 100, wa 0, b 0", at: [2, 2]}
edges:
  - sh -> fs: open() en écriture
  - fs -- dm
  - sh => load: comptés
  - sh --> vm: invisibles
```

La charge moyenne Linux, à la différence de celle d'autres systèmes, inclut l'état D. Le sommeil
non interruptible sert aux chemins du noyau qui ne veulent pas être interrompus par un
signal, surtout les entrées-sorties sur disque et certains verrous : la tâche dort jusqu'à
la fin de son attente. Une tâche en D ne
consomme pas de CPU, mais elle pèse 1 dans la charge. Trente tâches bloquées sur un disque
mort donnent une charge de 30 sur une machine dont le CPU dort.

Les autres compteurs ne voient pas toujours ce blocage. La colonne `b` de `vmstat` et
`procs_blocked` de `/proc/stat` comptent les processus qui attendent la fin d'une
entrée-sortie, et l'iowait suppose une entrée-sortie en cours. Ici, les shells n'ont encore
rien envoyé au disque : ils attendent un verrou du système de fichiers gelé, donc tous ces
compteurs restent à zéro. Seul l'état `D` de `ps` les montre.

La colonne `wchan` et le fichier `/proc/PID/stack` disent où la tâche dort. Ici,
`percpu_rwsem_wait` appelé par `mnt_want_write` : le shell attend la permission d'écrire sur
un système de fichiers gelé. Ces deux informations exigent les droits de root : un
utilisateur ordinaire voit un tiret dans `wchan`.

Le détecteur de tâches bloquées du noyau signale une tâche restée en D plus de
`hung_task_timeout_secs`, 120 secondes dans la VM, avec sa pile. Il ne voit pas tout : dans
une variante de l'expérience, un `dd` qui écrit sur le périphérique suspendu en contournant
le cache, avec `oflag=direct`, reste en D bien au-delà des 120 secondes sans aucun message. Le code du
noyau 6.12 l'explique : `submit_bio_wait` attend par tranches de la moitié du délai, pour ne
pas déclencher le détecteur pendant une très longue entrée-sortie. L'absence du message ne
prouve donc rien. Dès que le périphérique reprend, les tâches se réveillent et la charge
redescend lentement, à la vitesse de sa moyenne exponentielle.

## Vérifie-le toi-même

Dans un clone, parce qu'on manipule un périphérique bloc. Crée un périphérique
device-mapper au-dessus d'un fichier, puis un système de fichiers dessus.

```bash
sudo mkdir -p /srv/lr12 && sudo truncate -s 256M /srv/lr12/bloc.img
L=$(sudo losetup -f --show /srv/lr12/bloc.img); echo $L
echo "0 $(sudo blockdev --getsz $L) linear $L 0" | sudo dmsetup create lr12-lent
sudo mkfs.ext4 -q /dev/mapper/lr12-lent && sudo mkdir -p /srv/lr12/mnt && sudo mount /dev/mapper/lr12-lent /srv/lr12/mnt
```

- `mkdir -p` : crée `/srv/lr12`, puis plus bas le point de montage, sans erreur s'il existe déjà.
- `truncate -s 256M` : fichier creux de 256 Mo.
- `losetup -f --show` : l'attache au premier périphérique boucle libre et affiche son nom.
- `blockdev --getsz` : taille du périphérique en secteurs de 512 octets.
- `dmsetup create lr12-lent` : crée le périphérique avec la table lue sur l'entrée standard, ici une projection linéaire du périphérique boucle.
- `mkfs.ext4 -q` : crée un système de fichiers ext4 sans bavardage ; `mount` : le monte.

```console
/dev/loop0
```

Suspends le périphérique, puis lance un écrivain.

```bash
sudo dmsetup suspend lr12-lent
sudo systemd-run --unit lr12-sync sh -c "echo bonjour > /srv/lr12/mnt/f; sync"
```

- `dmsetup suspend` : synchronise et gèle le système de fichiers, puis retient toute nouvelle entrée-sortie.
- `systemd-run --unit lr12-sync` : lance l'écrivain comme service transitoire.
- `sh -c` : exécute la chaîne ; `sync` : demande l'écriture des données en attente.

Attends un peu plus de deux minutes, puis lis le journal du noyau et la pile de la tâche, en
remplaçant 3283 par le PID que donne `systemctl show -p MainPID lr12-sync`.

```bash
sudo dmesg | grep -A16 "blocked for more than" | head -40; sudo cat /proc/3283/stack
```

- `dmesg` : journal du noyau ; `grep -A16` : la ligne trouvée et les seize suivantes.
- `/proc/3283/stack` : pile noyau de la tâche, lisible en root.

```console
[ 1934.954116] INFO: task sh:3283 blocked for more than 120 seconds.
[ 1934.955189]       Not tainted 6.12.118+deb13-cloud-amd64 #1 Debian 6.12.118-1
[ 1934.956600] "echo 0 > /proc/sys/kernel/hung_task_timeout_secs" disables this message.
[ 1934.957890] task:sh              state:D stack:0     pid:3283  tgid:3283  ppid:1      flags:0x00000002
[ 1934.959376] Call Trace:
[…]
[ 1934.962231]  ? __pfx_percpu_rwsem_wake_function+0x10/0x10
[ 1934.963092]  __percpu_down_read+0x6c/0x120
[ 1934.963833]  mnt_want_write+0x8f/0xc0
[ 1934.964528]  path_openat+0x353/0x12e0
[…]
[<0>] percpu_rwsem_wait+0x11d/0x140
[<0>] mnt_want_write+0x8f/0xc0
[<0>] path_openat+0x353/0x12e0
[<0>] do_filp_open+0xc4/0x170
[<0>] do_sys_openat2+0xae/0xe0
[<0>] __x64_sys_openat+0x55/0xa0
[<0>] do_syscall_64+0x87/0x180
[<0>] entry_SYSCALL_64_after_hwframe+0x76/0x7e
```

Ajoute cinq écrivains, attends une minute et demie, et prédis ce que diront la charge et
`vmstat`.

```bash
for i in $(seq 2 6); do sudo systemd-run --unit lr12-ecr$i sh -c "echo bonjour > /srv/lr12/mnt/f$i"; done
sleep 90; uptime; vmstat 1 3; cat /proc/pressure/io
```

- `seq 2 6` : les nombres de 2 à 6, un écrivain par nombre.
- `uptime` : charge moyenne sur 1, 5 et 15 minutes.
- `vmstat 1 3` : trois mesures à une seconde d'intervalle ; la première est une moyenne depuis le démarrage.
- `/proc/pressure/io` : part du temps passé à attendre les entrées-sorties.

```console
 09:55:51 up 35 min,  1 user,  load average: 4.89, 3.27, 2.61
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 0  0      0 523676  15568 355168    0    0   122    81  122    0 16  0 62 22  0  0
 0  0      0 523676  15568 355168    0    0     0     0   51   45  0  1 100  0  0  0
 0  0      0 523676  15568 355168    0    0     0     0   22   18  0  0 100  0  0  0
some avg10=0.00 avg60=0.09 avg300=19.12 total=455268967
full avg10=0.00 avg60=0.09 avg300=18.96 total=453916362
```

Cherche maintenant les tâches en D, et l'endroit où elles dorment.

```bash
sudo ps -eo pid,stat,wchan:24,comm | awk 'NR==1 || $2 ~ /^D/'; grep procs_blocked /proc/stat
```

- `ps -e` : tous les processus ; `-o pid,stat,wchan:24,comm` : PID, état, fonction d'attente sur 24 caractères, commande.
- `awk 'NR==1 || $2 ~ /^D/'` : garde l'en-tête et les lignes dont l'état commence par D.
- `grep procs_blocked /proc/stat` : le compteur de processus bloqués du noyau.

```console
    PID STAT WCHAN                    COMMAND
   3283 Ds   percpu_rwsem_wait        sh
   3363 Ds   percpu_rwsem_wait        sh
   3367 Ds   percpu_rwsem_wait        sh
   3371 Ds   percpu_rwsem_wait        sh
   3375 Ds   percpu_rwsem_wait        sh
   3379 Ds   percpu_rwsem_wait        sh
procs_blocked 0
```

Reprends le périphérique et vérifie que les tâches repartent.

```bash
sudo dmsetup resume lr12-lent; sleep 1; ps -eo stat | grep -c "^D"; ls /srv/lr12/mnt; uptime
```

- `dmsetup resume` : relâche les entrées-sorties retenues et dégèle le système de fichiers.
- `ps -eo stat | grep -c "^D"` : compte les tâches encore en D.

```console
0
f
f2
f3
f4
f5
f6
lost+found
 09:56:18 up 35 min,  1 user,  load average: 5.27, 3.49, 2.70
```

Tout est écrit, plus aucune tâche n'est en D, et la charge mettra plusieurs minutes à
redescendre. Le clone se supprime entier à la fin.

## Idée reçue

« Une charge supérieure au nombre de CPU veut dire que le CPU est saturé. » Sous Linux, la
charge additionne les tâches qui veulent du CPU et celles qui attendent en D. Avant de
conclure, il faut regarder l'inactivité du CPU et compter les tâches en D : si le CPU dort
et que les D s'accumulent, le problème est en dessous, dans le stockage ou le réseau.

## Relances probables

- **Et si les tâches en D attendent un serveur NFS ?** Par défaut, un montage NFS est `hard` :
  le client réessaie indéfiniment et les tâches restent bloquées. L'option `soft` fait
  échouer la requête avec EIO après quelques retransmissions, au risque de corrompre des
  données en silence.
- **Comment la charge moyenne est-elle calculée ?** C'est une moyenne exponentielle du nombre
  de tâches R et D sur 1, 5 et 15 minutes, détaillée dans [[perf-load-average]].
- **Où cherches-tu ensuite côté stockage ?** `iostat -x` pour la latence et la file de chaque
  disque, voir [[perf-iostat]], puis le journal du noyau pour les erreurs du pilote ou du
  volume cloud.

## Sources

- #link https://man7.org/linux/man-pages/man5/proc_loadavg.5.html#DESCRIPTION — proc_loadavg(5) : la charge moyenne compte les tâches de la file d'exécution, état R, et celles qui attendent le disque, état D.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1), codes d'état : D, sommeil non interruptible, en général des entrées-sorties.
- #link https://man7.org/linux/man-pages/man5/proc_pid_stack.5.html#DESCRIPTION — proc_pid_stack(5) : trace symbolique de la pile noyau du processus, soumise à un contrôle d'accès de type ptrace.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#hung-task-timeout-secs — Documentation for /proc/sys/kernel/, `hung_task_timeout_secs` : avertissement pour une tâche en D non ordonnancée depuis plus que cette durée.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/block/blk.h?h=linux-6.12.y — block/blk.h du noyau 6.12, `blk_wait_io` : attente par tranches de la moitié de `hung_task_timeout_secs` pour que le détecteur ne se déclenche pas pendant une très longue entrée-sortie.
- #link https://man7.org/linux/man-pages/man8/dmsetup.8.html#COMMANDS — dmsetup(8), `suspend` et `resume` : les nouvelles entrées-sorties sont retenues pendant la suspension, et le système de fichiers est d'abord synchronisé sauf avec `--nolockfs`.
- #link https://www.brendangregg.com/blog/2017-08-08/linux-load-averages.html — Brendan Gregg, « Linux Load Averages: Solving the Mystery » : Linux ajoute à la charge les tâches en sommeil non interruptible, utilisé pour éviter les interruptions par signal sur les entrées-sorties disque et certains verrous, à la différence des autres systèmes.
- #link https://man7.org/linux/man-pages/man5/nfs.5.html#MOUNT_OPTIONS — nfs(5), `soft` et `hard` : requêtes réessayées indéfiniment par défaut ; avec `soft`, échec en EIO après les retransmissions, avec un risque de corruption silencieuse.
- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#FIELD_DESCRIPTION_FOR_VM_MODE — vmstat(8), colonne `b` : processus bloqués en attente de la fin d'une entrée-sortie.
