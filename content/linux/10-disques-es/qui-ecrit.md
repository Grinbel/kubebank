---
id: blk-qui-ecrit
titre: "Le disque est saturé : quel processus écrit ?"
niveau: 3
tags: [iotop, pidstat, bpftrace, cgroup]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une démarche qui va du disque au processus en deux ou trois commandes, et il
écoute si tu sais d'où vient chaque chiffre. Les outils par processus lisent la
comptabilité d'E/S des tâches, les cgroups ont leur propre compteur, et le traçage au niveau
du bloc voit souvent un thread du noyau au lieu du coupable. Accuser `kworker` parce qu'il
apparaît dans une trace montre qu'on ignore comment les écritures traversent le noyau.

## Réponse en 30 secondes

Je lance `iotop -o`, qui ne montre que les processus qui font des E/S, ou `pidstat -d`, qui
donne les kilo-octets écrits par seconde et par processus. Les deux lisent
`/proc/<pid>/io`, où le noyau compte pour chaque processus les octets envoyés au stockage,
au moment où il salit les pages ou soumet ses requêtes. Sur une machine à services, je lis
aussi `io.stat` du cgroup de chaque service, qui additionne tous ses processus. Si je trace
avec bpftrace au niveau du bloc, je me rappelle que la requête est souvent émise par un
thread du noyau : le nom affiché n'est pas forcément celui du coupable.

## Comprendre

Dans la VM de labo, un service lancé sous le compte `alice` écrit en continu avec
`dd oflag=direct`, limité à 10 Mo/s pour ménager la VM partagée. `iotop` le trouve
immédiatement : `dd`, utilisateur `alice`, 9,47 Mio/s en écriture. `pidstat -d` donne le même
chiffre, 9 728 Kio/s, et `/proc/<pid>/io` le cumul, 80 740 352 octets à cet instant. Le compteur
du cgroup du service, `io.stat`, annonce au même moment 79 691 776 octets écrits sur le
périphérique `254:0`.

```diagram
type: blocks
caption: Chaque outil lit un point différent du trajet ; seul le traçage au niveau du bloc voit le thread du noyau qui émet la requête.
nodes:
  - {id: dd, label: dd, sub: "alice, oflag=direct", at: [1, 1], style: accent}
  - {id: thr, label: couche bloc, sub: "io.max du cgroup", at: [2, 1]}
  - {id: kw, label: kworker, sub: "émet la requête", at: [3, 1]}
  - {id: disk, label: disque vda, sub: "254:0", at: [4, 1], style: store}
  - {id: io, label: "iotop, pidstat", sub: "/proc/PID/io", at: [1, 2], style: muted}
  - {id: st, label: io.stat, sub: "par cgroup", at: [2, 2], style: muted}
  - {id: bt, label: bpftrace, sub: "block_rq_issue", at: [3, 2], style: muted}
edges:
  - dd -> thr: bio
  - thr -> kw: retardé
  - kw -> disk
  - io --> dd
  - st --> thr
  - bt --> kw
```

La comptabilité d'E/S par tâche explique pourquoi ces outils trouvent le bon processus. Pour
une lecture, le noyau compte les octets au moment où il soumet la requête au stockage. Pour
une écriture tamponnée, il les compte au moment où le processus salit les pages du cache,
même si un thread de writeback les écrira plus tard. Le champ `write_bytes` désigne donc le
processus qui a causé l'écriture, pas celui qui l'a exécutée. La documentation signale la
limite : un fichier écrit puis supprimé avant la vidange reste compté, et ce qui ne sera
jamais écrit apparaît dans `cancelled_write_bytes`.

Le traçage au niveau du bloc voit autre chose. Le point de trace `block:block_rq_issue` se
déclenche quand une requête part vers le pilote, et `comm`, le nom du processus courant, est
celui du thread qui l'émet. Dans la VM, pendant que `dd` est le seul gros écrivain, ce point
de trace ne voit jamais `dd` : il voit des `kworker`. Le plafond du cgroup a retenu les
requêtes de `dd`, puis un thread du noyau les a relâchées. Il en irait de même pour une
écriture tamponnée, émise par les threads de writeback. Ce traçage sert donc à mesurer la
latence du périphérique, pas à nommer un coupable.

Enfin, `iotop` affiche un avertissement sur `task_delayacct`. Sans ce réglage, qui vaut 0 dans
la VM, la colonne `IO`, la part du temps passée à attendre les E/S, reste à
0 %. Les débits restent justes, parce qu'ils viennent de `/proc/<pid>/io`.

## Vérifie-le toi-même

Lance un écrivain sous `alice`, dans un service limité, puis prédis ce qu'affichera `iotop`.

```bash
sudo install -d -o alice /srv/lr10/alice
sudo systemd-run --unit lr10-ecrivain -p User=alice -p "IOWriteBandwidthMax=/dev/vda 10M" \
  dd if=/dev/zero of=/srv/lr10/alice/flux bs=1M count=600 oflag=direct
```

- `install -d -o alice` : crée le répertoire et le donne à `alice`.
- `systemd-run --unit lr10-ecrivain` : lance la commande dans un service transitoire.
- `-p User=alice` : le service tourne sous le compte `alice`.
- `-p "IOWriteBandwidthMax=/dev/vda 10M"` : plafonne l'écriture du service sur ce disque.
- `dd bs=1M count=600` : écrit 600 blocs de 1 Mio ; `oflag=direct` contourne le cache de
  pages, chaque écriture part vers le disque.

```bash
sudo iotop -b -o -P -n 2 -d 2
```

- `-b` : mode non interactif, la sortie s'imprime ligne à ligne.
- `-o` : n'affiche que les processus qui font des E/S.
- `-P` : un processus par ligne au lieu d'un thread.
- `-n 2 -d 2` : deux relevés, à deux secondes d'intervalle ; le premier sert de référence.

```console
Warning: task_delayacct is 0, enable by: echo 1 > /proc/sys/kernel/task_delayacct
  Total DISK READ:    0.00 B/s |   Total DISK WRITE:    0.00 B/s
Current DISK READ:    0.00 B/s | Current DISK WRITE:    0.00 B/s
   PID PRIO     USER   DISK READ  DISK WRITE SWAPIN     IO COMMAND
  Total DISK READ:    0.00 B/s |   Total DISK WRITE:    9.47 M/s
Current DISK READ:    0.00 B/s | Current DISK WRITE:    9.48 M/s
   PID PRIO     USER   DISK READ  DISK WRITE SWAPIN     IO COMMAND
   246 be/3 root          0.00 B/s 2040.86 B/s 0.00 % 0.00 % jbd2/vda1-8
 15611 be/4 alice         0.00 B/s    9.47 M/s 0.00 % 0.00 % dd
```

`jbd2/vda1-8` est le thread du journal d'ext4, qui écrit quelques métadonnées. Croise avec
`pidstat` et les compteurs bruts.

```bash
sudo pidstat -d 2 1
PID=$(systemctl show -p MainPID --value lr10-ecrivain)
sudo grep -E "bytes" /proc/$PID/io
cat /sys/fs/cgroup/system.slice/lr10-ecrivain.service/io.stat
```

- `pidstat -d 2 1` : statistiques d'E/S par processus, un relevé de deux secondes.
- `systemctl show -p MainPID --value` : n'affiche que le PID principal du service.
- `grep -E "bytes"` : garde les lignes en octets réels de `/proc/<pid>/io`.
- `io.stat` : les compteurs d'E/S du cgroup du service, par périphérique.

```console
08:56:28      UID       PID   kB_rd/s   kB_wr/s kB_ccwr/s iodelay  Command
08:56:30     1001     15611      0.00   9728.00      0.00       0  dd
[…]
read_bytes: 0
write_bytes: 80740352
cancelled_write_bytes: 0
254:0 rbytes=0 wbytes=79691776 rios=0 wios=152 dbytes=0 dios=0
```

Regarde maintenant qui émet les requêtes sur `vda`. Le nombre 266338304 est le numéro
`254:0` tel que le noyau le code en interne, le majeur décalé de 20 bits.

```bash
sudo bpftrace -e 'tracepoint:block:block_rq_issue /args.dev == 266338304/ { @requetes[comm] = count(); } interval:s:5 { exit(); }'
```

- `-e '…'` : le programme bpftrace à exécuter.
- `tracepoint:block:block_rq_issue` : se déclenche à chaque requête envoyée au pilote.
- `/args.dev == 266338304/` : ne garde que les requêtes du disque `vda`.
- `@requetes[comm] = count()` : compte les requêtes par nom du processus courant.
- `interval:s:5 { exit(); }` : s'arrête au bout de cinq secondes et affiche le résultat.

```console
Attaching 2 probes...


@requetes[jbd2/vda1-8]: 1
@requetes[kworker/1:1H]: 7
@requetes[kworker/1:0]: 46
@requetes[kworker/0:1]: 48
```

Aucune requête n'est attribuée à `dd`. Arrête l'écrivain et range.

```bash
sudo systemctl stop lr10-ecrivain
sudo rm -rf /srv/lr10/alice
```

- `systemctl stop` : arrête le service et tue `dd`.
- `rm -rf` : supprime le répertoire et son contenu.

## Idée reçue

« C'est `kworker` qui sature le disque, il faut trouver quel module noyau s'emballe. » Un
`kworker` est un thread générique qui exécute du travail pour le compte d'autres : vidange
de pages sales, requêtes retenues par un plafond. Le coupable se trouve en amont, dans
`iotop`, `pidstat` ou `io.stat`, qui comptent les octets au nom de qui les a causés.

## Relances probables

- **Pourquoi `pidstat` attribue-t-il parfois les écritures au shell parent ?** Quand un
  processus enfant est récolté par son parent, ses compteurs d'E/S s'ajoutent à ceux du
  parent ; une boucle de `dd` courts apparaît donc sous le nom du shell.
- **Comment mesurer la latence que le disque inflige ?** Avec un histogramme entre
  `block_rq_issue` et `block_rq_complete`, ou avec `await` dans `iostat`, la démarche de
  [[blk-disque-lent]].
- **Et si les écritures sont tamponnées ?** Le processus est compté au moment où il salit
  les pages, puis le writeback écrit pour lui, comme l'explique [[blk-ecriture-differee]].

## Sources

- #link https://docs.kernel.org/filesystems/proc.html#proc-pid-io-display-the-io-accounting-fields — /proc/<pid>/io : `read_bytes` compté à la soumission, `write_bytes` compté au moment où les pages sont salies, `cancelled_write_bytes` pour l'écriture qui n'aura pas lieu.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#io-interface-files — cgroup v2, `io.stat` et `io.max` : compteurs et plafonds d'E/S par cgroup et par périphérique.
- #link https://man7.org/linux/man-pages/man1/pidstat.1.html#OPTIONS — pidstat(1), option `-d` : kilo-octets lus et écrits par seconde et par tâche.
- #link https://github.com/Tomas-M/iotop — iotop-c, dépôt du projet : options `-b`, `-o`, `-P`, `-n` et `-d`.
- #link https://github.com/Tomas-M/iotop/blob/master/src/view_batch.c — code d'iotop-c, mode `-b` : l'avertissement « task_delayacct is 0 » quand la comptabilité des délais est coupée.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#task-delayacct — sysctl kernel, `task_delayacct` : active la comptabilité des délais par tâche, dont l'attente des E/S.
- #link https://github.com/bpftrace/bpftrace/blob/v0.23.2/man/adoc/bpftrace.adoc — manuel de bpftrace 0.23.2, la version de la VM : sondes `tracepoint` et `interval`, prédicats, cartes et `count()`.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/linux/kdev_t.h — code du noyau : `MINORBITS` vaut 20, le majeur est décalé de 20 bits dans le numéro interne.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/kernel/exit.c — code du noyau, récolte d'un enfant : ses compteurs d'E/S s'ajoutent à ceux du processus parent.
