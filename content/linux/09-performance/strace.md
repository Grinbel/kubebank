---
id: perf-strace
titre: "Que montre strace, et pourquoi ne le lances-tu pas à la légère en production ?"
niveau: 3
tags: [strace, ptrace, appels-systeme]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire une trace d'appels système et que tu connais le prix de
l'outil. Il attend `-f`, `-T`, `-c`, `-e trace=` et `-p`, la lecture d'un `ENOENT` ou d'un
`read` bloqué, et le mécanisme de ptrace qui rend strace coûteux. Lancer `strace -f -p` sur
la base de données de production qui sert 10 000 requêtes par seconde, sans savoir ce que
cela coûte, inquiète.

## Réponse en 30 secondes

strace affiche chaque appel système d'un processus, la demande qu'un programme adresse au
noyau pour ouvrir un fichier, lire, écrire ou créer un processus, avec ses arguments, sa
valeur de retour et l'erreur éventuelle. Il répond à « que fait ce programme, sur quoi
bloque-t-il, quel fichier cherche-t-il ». Mais il repose sur ptrace : le noyau arrête le
processus à l'entrée et à la sortie de chaque appel pour laisser strace lire ses
registres. Sur un programme qui fait beaucoup d'appels, le ralentissement dépasse
facilement un facteur 50. En production, je filtre avec `-e trace=`, j'ajoute
`--seccomp-bpf` quand je lance la commande, ou je passe à un outil eBPF.

## Comprendre

Un service tourne en boucle dans une unité transitoire : toutes les secondes, il lance
`cat /etc/hostname`. Attache-toi à lui sans savoir ce qu'il fait, en ne gardant que les
appels qui touchent ce fichier.

```console
strace: Process 1509 attached
[…]
strace: Process 1518 attached
[pid  1518] openat(AT_FDCWD, "/etc/hostname", O_RDONLY) = 3 <0.000032>
[pid  1518] fstat(3, {st_mode=S_IFREG|0644, st_size=5, ...}) = 0 <0.000022>
[pid  1518] fadvise64(3, 0, 0, POSIX_FADV_SEQUENTIAL) = 0 <0.000009>
[pid  1518] read(3, "labo\n", 262144)   = 5 <0.000021>
[pid  1518] read(3, "", 262144)         = 0 <0.000034>
[pid  1518] close(3)                    = 0 <0.000039>
[pid  1518] +++ exited with 0 +++
```

Chaque ligne se lit de gauche à droite : le processus, l'appel, ses arguments, puis `=`
et le résultat. `openat` renvoie le descripteur 3, le numéro par lequel le processus
désigne ensuite le fichier ouvert ; `read` renvoie 5 octets, puis 0, la fin du fichier.
Le temps entre chevrons, ajouté par `-T`, est la durée passée dans l'appel. `-f` a suivi
le processus enfant 1518 créé par le shell : sans lui, tu ne verrais que le shell.

Les erreurs sont la moitié de l'intérêt. Un `openat(...) = -1 ENOENT (No such file or
directory)` dit quel chemin exact le programme cherchait, la réponse à la moitié des
« fichier de configuration introuvable ». Un processus qui ne répond plus se trahit
autrement : attaché à un `cat` qui lit un tube nommé dont l'écrivain est ouvert mais
n'écrit rien, strace affiche `read(3, ` sans résultat, parce que l'appel n'est pas
terminé. `ps` confirme l'état `S` et la fonction du noyau `pipe_read`. Sans aucun
écrivain, `cat` resterait bloqué plus tôt, dans `openat`, sur `wait_for_partner`.

```diagram
type: sequence
caption: Chaque appel système d'un processus tracé fait deux arrêts et deux allers-retours vers strace, d'où le coût sur un programme qui en fait beaucoup.
actors: [dd, noyau, strace]
steps:
  - "dd -> noyau: write(1, buf, 1)"
  - "noyau => strace: arrêt à l'entrée de l'appel"
  - "strace -> noyau: lit les registres, relance"
  - "noyau -> noyau: exécute write"
  - "noyau => strace: arrêt à la sortie"
  - "strace -> noyau: lit le retour, relance"
  - "noyau --> dd: renvoie 1"
```

Le coût vient de ce mécanisme. strace relance le processus avec `PTRACE_SYSCALL`, ce qui
l'arrête juste avant chaque appel, puis à sa sortie. Chaque arrêt endort le processus,
réveille strace, qui lit la mémoire et les registres, formate une ligne, puis relance.
Mesuré au labo, un `dd` qui copie 200 000 octets un par un passe de 0,149 s à 8,676 s
sous strace, 58 fois plus lent. Avec `--seccomp-bpf -e trace=openat`, un filtre seccomp
dans le noyau n'arrête le processus que sur les appels demandés : 0,171 s. Cette option
exige `-f` et ne s'applique pas à un processus déjà lancé, attaché par `-p`.

`strace -c` remplace la trace par un tableau : nombre d'appels, erreurs et temps par appel
système. C'est la vue d'ensemble à prendre avant de filtrer.

## Vérifie-le toi-même

Prédis le nombre d'appels système d'un simple `ls /`, et combien échouent.

```bash
sudo strace -c ls / > /dev/null
```

- `-c` : compte les appels, leurs erreurs et leur durée, et affiche un tableau à la fin.
- `> /dev/null` : jette la sortie de `ls` ; le tableau de strace part sur la sortie d'erreur.

```console
% time     seconds  usecs/call     calls    errors syscall
------ ----------- ----------- --------- --------- ----------------
 25.96    0.000182           5        35        13 openat
 20.26    0.000142           4        35           mmap
 12.41    0.000087           3        24           close
 12.13    0.000085           3        23           fstat
[…]
------ ----------- ----------- --------- --------- ----------------
100.00    0.000701           4       161        23 total
```

161 appels pour lister un répertoire, dont 13 `openat` en échec : ce sont les fichiers
de langue. La bibliothèque C cherche `locale-archive`, absent, puis chaque fichier sous
le nom `C.UTF-8` écrit dans `LANG`, avant de le trouver sous le nom normalisé
`/usr/lib/locale/C.utf8/`. Mesure ensuite le
surcoût.

```bash
time dd if=/dev/zero of=/dev/null bs=1 count=200000
time strace -o /dev/null dd if=/dev/zero of=/dev/null bs=1 count=200000
time strace -o /dev/null -f --seccomp-bpf -e trace=openat dd if=/dev/zero of=/dev/null bs=1 count=200000
```

- `time` : mesure la durée réelle (`real`) et le temps CPU de la commande.
- `bs=1 count=200000` : 200 000 lectures et écritures d'un octet, donc 400 000 appels.
- `-o /dev/null` : écrit la trace dans un fichier, ici jeté, pour ne mesurer que le traçage.
- `-f` : suit aussi les processus enfants ; exigé par `--seccomp-bpf`.
- `--seccomp-bpf` : n'arrête le processus que sur les appels filtrés.
- `-e trace=openat` : ne trace que l'appel `openat`.

```console
real	0m0.149s
[…]
real	0m8.676s
[…]
real	0m0.171s
```

Attache-toi ensuite à un processus qui tourne, ici l'unité `lr09-boucle`.

```bash
sudo timeout 2.5 strace -f -T -P /etc/hostname -p $(systemctl show -P MainPID lr09-boucle)
```

- `timeout 2.5` : arrête strace après deux secondes et demie, qui se détache alors proprement.
- `-T` : affiche le temps passé dans chaque appel.
- `-P /etc/hostname` : ne garde que les appels qui touchent ce chemin.
- `-p` : s'attache au PID donné ; à l'arrêt de strace, le processus continue sans lui.
- `systemctl show -P MainPID` : le PID principal de l'unité.

La sortie est celle de la section précédente. Arrête l'unité avec
`sudo systemctl stop lr09-boucle`.

## Idée reçue

« strace est sans danger, il ne fait que regarder. » Il arrête le processus deux fois par
appel système, et un programme qui en fait des centaines de milliers par seconde ralentit
d'un ordre de grandeur ou plus, comme le facteur 58 mesuré ici. Une base de données ou un
proxy tracé en pleine charge peut dépasser ses délais et déclencher des bascules. Pour
compter ou mesurer la latence en production, un outil eBPF comme bpftrace fait le même
travail dans le noyau sans arrêter le processus, voir [[perf-ebpf]].

## Relances probables

- **Pourquoi `-f` est-il presque toujours nécessaire ?** Un serveur crée des threads et
  des processus enfants ; sans `-f`, strace ne trace que le fil auquel il s'est attaché et
  rate le travail réel.
- **strace peut-il s'attacher à n'importe quel processus ?** Il faut être root ou
  le même utilisateur, et le module Yama peut restreindre davantage : sur le labo,
  `/proc/sys/kernel/yama/ptrace_scope` vaut 0, donc le même utilisateur suffit ; à 1,
  seul un ancêtre du processus peut le tracer sans privilège. Un processus déjà tracé refuse un
  second traceur.
- **Comment voir un processus bloqué sans strace ?** `cat /proc/PID/stack` en root, ou
  `ps -o wchan`, montrent la fonction du noyau où il dort, sans l'arrêter. C'est l'objet
  de [[perf-on-off-cpu]].

## Sources

- #link https://man7.org/linux/man-pages/man1/strace.1.html#OPTIONS — strace(1) : options -c, -f, -T, -e trace=, -p, -P, -o, et --seccomp-bpf, qui n'arrête le processus que sur les appels tracés, exige -f et ne s'applique pas à -p.
- #link https://man7.org/linux/man-pages/man1/strace.1.html#BUGS — strace(1), BUGS : un processus tracé tourne plus lentement, ce que --seccomp-bpf atténue.
- #link https://man7.org/linux/man-pages/man2/ptrace.2.html#DESCRIPTION — ptrace(2), « Syscall-stops » : relancé par PTRACE_SYSCALL, le processus s'arrête avant d'entrer dans chaque appel système puis à sa sortie.
- #link https://man7.org/linux/man-pages/man2/ptrace.2.html#ERRORS — ptrace(2), ERRORS : EPERM si le traceur manque de privilège ou si le processus est déjà tracé.
- #link https://docs.kernel.org/admin-guide/LSM/Yama.html — Yama, ptrace_scope : 0 autorise tout processus du même utilisateur, 1 limite l'attachement aux descendants, sauf privilège.
