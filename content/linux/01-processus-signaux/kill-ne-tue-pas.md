---
id: proc-kill-ne-tue-pas
titre: "`kill -9` ne fait pas disparaître un processus : quelles explications possibles ?"
niveau: 4
tags: [signaux, sigkill, etat-d, diagnostic]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend une liste ordonnée de causes et, pour chacune, la commande qui la prouve.
Il veut entendre l'état D et sa cause réelle, un périphérique qui ne répond plus, et le
fait que le signal reste en attente. Un senior pense aussi au zombie,
au PID 1 d'un namespace et au service relancé aussitôt par son superviseur. Conclure « le
noyau est bloqué, il faut redémarrer » sans diagnostic inquiète.

## Réponse en 30 secondes

SIGKILL ne peut être ni intercepté ni ignoré, donc s'il semble sans effet, la cause est
ailleurs que dans le programme. Quatre cas reviennent. Le processus est un zombie : il est
déjà mort et attend le `wait` de son parent. Il est en état D, sommeil ininterruptible dans
le noyau, souvent une E/S vers un périphérique qui ne répond plus : le signal est mis en
attente et sera traité au réveil. C'est le PID 1 de son namespace, visé de
l'intérieur, et le noyau jette le signal. Ou bien il est mort, mais un superviseur l'a
relancé sous un autre PID. La colonne STAT, `wchan`, `/proc/<pid>/stack` et `SigPnd`
départagent ces cas.

## Comprendre

Dans un clone jetable de la VM, on crée un périphérique device-mapper au-dessus d'un
fichier, puis on le suspend avec `dmsetup suspend` : toute lecture reste bloquée jusqu'à
la reprise, comme sur un disque qui ne répond plus. Un `dd` qui lit ce périphérique en
lecture directe se bloque aussitôt.

```console
    PID STAT WCHAN                COMMAND
    874 D    submit_bio_wait      dd
```

`dd` est en D, et WCHAN dit où : `submit_bio_wait`, la fonction qui attend la fin d'une
requête d'E/S envoyée au périphérique de bloc. `/proc/874/stack` donne toute la pile du
noyau, de l'appel système `read` jusqu'à cette attente. Après `kill -9`, rien ne change à
l'écran, mais le fichier `status` montre que le signal est arrivé.

```console
State:	D (disk sleep)
SigPnd:	0000000000000100
ShdPnd:	0000000000000100
```

Le bit 8, valeur 0x100, représente le signal 9 : SIGKILL est en attente, pour le thread et
pour le processus. Le noyau ne l'a pas perdu ; il ne peut simplement pas l'appliquer tant
que `dd` dort dans une attente que l'on ne doit pas interrompre. Dès `dmsetup resume`, la
requête se termine, le processus repasse en mode utilisateur, le noyau traite le signal en
attente, et le shell récolte le statut 137, soit 128 + 9.

```diagram
type: blocks
caption: Face à un kill -9 sans effet, l'état du processus oriente vers l'une des quatre causes et la commande qui la prouve.
nodes:
  - {id: k, label: kill -9 sans effet, sub: "ps -o pid,stat,wchan", at: [2, 1], style: accent}
  - {id: z, label: STAT Z, sub: "zombie : agir sur le parent", at: [1, 2]}
  - {id: d, label: STAT D, sub: "wchan, stack, SigPnd", at: [2, 2]}
  - {id: p1, label: PID 1 du namespace, sub: "NSpid, viser depuis l'hôte", at: [3, 2]}
  - {id: r, label: PID qui change, sub: "superviseur, NRestarts", at: [4, 2]}
  - {id: dev, label: périphérique ou NFS, sub: "à réparer ou débloquer", at: [2, 3], style: ext}
edges:
  - k -> z
  - k -> d
  - k -> p1
  - k -> r
  - d -> dev: cause réelle
```

Ce cas a un coût visible au-delà du processus. Après une minute d'attente, `/proc/loadavg`
affiche 0.69 alors que le CPU ne fait rien : la charge moyenne compte les tâches en D
comme celles qui veulent le CPU. Un serveur NFS injoignable donne un tableau voisin : avec
l'option `hard`, celle par défaut, le client réessaie ses requêtes indéfiniment, et chaque
processus qui touche au montage reste bloqué dans son E/S. Ces processus s'affichent aussi
en D, mais le client NFS attend ses réponses dans une variante dite killable,
`TASK_KILLABLE`, que seul un signal fatal comme SIGKILL interrompt : là, `kill -9` libère
souvent le processus, et `wchan` dit dans quel cas tu te trouves. La solution vise le
périphérique ou le serveur, pas les processus : on rétablit l'accès à la ressource.

Les trois autres cas se voient dans d'autres questions. Le zombie porte `Z` et
`<defunct>`, et disparaît quand son parent appelle `wait` ou meurt, voir [[proc-zombie]].
Le PID 1 d'un namespace de PID ignore même SIGKILL venu de l'intérieur ; il faut l'envoyer
depuis le namespace parent, voir [[proc-pid1]]. Le dernier cas trompe souvent : dans la
référence, `kill -9` sur un service transitoire lancé avec `Restart=always` le tue bien,
mais systemd le relance en moins d'une demi-seconde.

```console
avant : MainPID=21328
après : MainPID=21333
Dec 04 09:12:21.331534 labo systemd[1]: lr01-relance.service: Main process exited, code=killed, status=9/KILL
Dec 04 09:12:21.610464 labo systemd[1]: lr01-relance.service: Scheduled restart job, restart counter is at 1.
NRestarts=1
```

Un `pgrep` relancé après coup trouve un `sleep 600`, et l'on croit que le signal n'a rien
fait, alors que le PID a changé. C'est `systemctl stop`, pas `kill`, qui arrête un service.

## Vérifie-le toi-même

L'état D se fabrique dans un clone, `lab/linux/clone.sh`, en root : il bloque un
périphérique entier. Prédis l'état de `dd` après `kill -9`, puis après la reprise.

```bash
truncate -s 64M /root/lr01.img
L=$(losetup -f --show /root/lr01.img)
dmsetup create lr01 --table "0 $(blockdev --getsz $L) linear $L 0"
dmsetup suspend lr01
```

- `truncate -s 64M` : crée un fichier creux de 64 Mio.
- `losetup -f --show` : attache le fichier au premier périphérique de boucle libre et
  affiche son nom.
- `dmsetup create lr01 --table "0 N linear $L 0"` : crée `/dev/mapper/lr01`, qui renvoie
  ses N secteurs vers le périphérique de boucle ; `blockdev --getsz` donne N.
- `dmsetup suspend` : suspend le périphérique ; les nouvelles E/S attendent la reprise.

```bash
dd if=/dev/mapper/lr01 of=/dev/null bs=4k count=1 iflag=direct 2>/dev/null &
P=$!; sleep 2
ps -o pid,stat,wchan:20,comm -p $P
head -8 /proc/$P/stack
```

- `bs=4k count=1` : lit un seul bloc de 4 Kio ; `iflag=direct` : contourne le cache de pages,
  pour que la lecture atteigne le périphérique.
- `-o pid,stat,wchan:20,comm` : colonnes de `ps`, dont `wchan` sur 20 caractères.
- `-p $P` : limite `ps` au processus `dd`.
- `/proc/$P/stack` : la pile d'appels du noyau du processus, lisible par root.

```console
[<0>] submit_bio_wait+0x7d/0xc0
[<0>] __blkdev_direct_IO_simple+0x10b/0x240
[<0>] blkdev_read_iter+0xcd/0x160
[<0>] vfs_read+0x24a/0x370
[<0>] ksys_read+0x6d/0xf0
[<0>] do_syscall_64+0x87/0x180
[<0>] entry_SYSCALL_64_after_hwframe+0x76/0x7e
```

```bash
kill -9 $P; sleep 2
grep -E '^(State|SigPnd|ShdPnd)' /proc/$P/status
dmsetup resume lr01
wait $P; echo "statut=$?"
dmsetup remove lr01; losetup -d $L; rm -f /root/lr01.img
```

- `grep -E` : motif en expression régulière étendue, pour l'alternative entre parenthèses.
- `SigPnd`, `ShdPnd` : masques des signaux en attente pour le thread et pour le processus.
- `dmsetup resume` : reprend le périphérique ; la lecture bloquée se termine.
- `dmsetup remove`, `losetup -d` : suppriment le périphérique device-mapper et détachent la
  boucle.

```console
statut=137
```

## Idée reçue

« Un processus en D qui résiste à `kill -9` est un bogue du noyau. » C'est le comportement
prévu : le noyau diffère le signal pour ne pas laisser une E/S à moitié faite. Le blocage
dure tant que le périphérique, le pilote ou le serveur attendu ne répond pas, et c'est là
qu'est la panne.

## Relances probables

- **Pourquoi la charge moyenne monte-t-elle alors que le CPU est libre ?** Parce qu'elle
  compte les tâches en D en plus de celles en R ; quelques processus bloqués sur NFS
  suffisent.
- **Comment éviter qu'un serveur NFS mort fige les applications ?** Les options `soft`
  ou `softerr` font échouer une requête après quelques retransmissions, au prix d'un
  risque de corruption silencieuse que la documentation signale ; `hard` reste le choix
  quand l'intégrité des données prime.
- **Que montre `wchan` dans ce cas ?** La fonction du noyau qui attend, ici
  `submit_bio_wait` ; elle dit si l'attente concerne un disque, le réseau ou un verrou.

## Ce qui distingue une réponse senior

Un senior commence par la colonne STAT au lieu d'insister avec d'autres signaux. Il lit
`SigPnd` pour prouver que le signal est arrivé, puis `wchan` et `/proc/<pid>/stack` pour
nommer l'attente, et il en déduit le composant en panne : disque, contrôleur, NFS,
device-mapper suspendu par une opération oubliée. Il préfère débloquer la ressource plutôt
que redémarrer à l'aveugle. Enfin, il vérifie
toujours que le PID n'a pas simplement changé, parce qu'un superviseur qui relance un
service imite parfaitement un signal sans effet.

## Sources

- #link https://man7.org/linux/man-pages/man7/signal.7.html#DESCRIPTION — signal(7) : SIGKILL ne peut être ni intercepté ni ignoré ; un signal reste en attente jusqu'à sa remise ; ensembles de signaux en attente du thread et du processus.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : `SigPnd` et `ShdPnd`, signaux en attente pour le thread et pour tout le processus.
- #link https://man7.org/linux/man-pages/man5/proc_pid_stack.5.html#DESCRIPTION — proc_pid_stack(5) : la pile du noyau du processus.
- #link https://man7.org/linux/man-pages/man5/proc_pid_wchan.5.html#DESCRIPTION — proc_pid_wchan(5) : la fonction du noyau où le processus dort.
- #link https://man7.org/linux/man-pages/man5/proc_loadavg.5.html#DESCRIPTION — proc_loadavg(5) : la charge moyenne compte les tâches en R et en D.
- #link https://man7.org/linux/man-pages/man8/dmsetup.8.html#COMMANDS — dmsetup(8) : `create`, `suspend`, `resume` et `remove` d'un périphérique device-mapper.
- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html#DESCRIPTION — pid_namespaces(7) : le PID 1 d'un namespace ne reçoit pas les signaux sans gestionnaire envoyés de l'intérieur, SIGKILL compris.
- #link https://github.com/torvalds/linux/blob/v6.12/net/sunrpc/sched.c — noyau 6.12, `net/sunrpc/sched.c` : une requête RPC synchrone du client NFS attend en `TASK_KILLABLE`, que `include/linux/sched.h` définit comme `TASK_WAKEKILL | TASK_UNINTERRUPTIBLE`, donc un état D qu'un signal fatal réveille.
- #link https://man7.org/linux/man-pages/man5/nfs.5.html#MOUNT_OPTIONS — nfs(5), `soft / softerr / hard` : en `hard`, le défaut, les requêtes sont réessayées indéfiniment ; `soft` et `softerr` renvoient une erreur, avec un risque de corruption silencieuse.
