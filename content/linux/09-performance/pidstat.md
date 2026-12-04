---
id: perf-pidstat
titre: "Qui consomme quoi : que montre `pidstat`, et que disent les changements de contexte ?"
niveau: 3
tags: [pidstat, contexte, cgroup, sysstat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu passes de « la machine est chargée » à « ce processus, ce thread,
pour cette raison ». Il attend `pidstat` avec ses options `-u`, `-d`, `-w` et `-t`, et
surtout la différence entre changements de contexte volontaires et involontaires.
Regarder seulement `%CPU`, sans voir qu'un processus bridé attend 80 % du temps,
inquiète.

## Réponse en 30 secondes

`pidstat` donne, par intervalle, l'activité de chaque processus : `-u` le CPU, avec
`%wait`, le temps passé prêt à tourner sans CPU ; `-d` les lectures et écritures disque ;
`-w` les changements de contexte, et `-t` détaille par thread. Un changement de contexte
volontaire, `cswch/s`, arrive quand la tâche s'endort pour attendre quelque chose : une
E/S, un verrou, un délai. Un involontaire, `nvcswch/s`, arrive quand le noyau lui retire
le CPU : fin de sa tranche de temps, tâche plus prioritaire, ou quota de cgroup épuisé.
Beaucoup de volontaires, la tâche attend ; beaucoup d'involontaires avec un `%wait` haut,
elle manque de CPU.

## Comprendre

Dans un clone du labo, trois processus tournent dans trois unités transitoires : un
Python qui dort une milliseconde en boucle, un `dd` qui écrit en contournant le cache, et
un calculateur limité par `CPUQuota=20%`. Voici cinq secondes de `pidstat -u -d -w`.

```console
08:53:40      UID       PID    %usr %system  %guest   %wait    %CPU   CPU  Command
08:53:45        0      1356    1.40    0.20    0.00    1.00    1.60     1  python3
08:53:45        0      1360    0.00   11.20    0.00    0.20   11.20     1  dd
08:53:45        0      1362   19.80    0.00    0.00   80.00   19.80     0  stress-ng-cpu

08:53:40      UID       PID   kB_rd/s   kB_wr/s kB_ccwr/s iodelay  Command
08:53:45        0      1360      0.00 881254.40      0.00       0  dd

08:53:40      UID       PID   cswch/s nvcswch/s  Command
08:53:45        0      1356    911.80      0.20  python3
08:53:45        0      1360    860.80      7.20  dd
08:53:45        0      1362      0.00     25.40  stress-ng-cpu
```

Les trois profils se distinguent d'un coup d'œil. Le Python ne consomme presque rien et
fait 912 changements volontaires par seconde : chaque `sleep` l'endort, puis le réveille.
Le `dd` écrit 860 Mio par seconde et s'endort autant de fois, une par bloc de 1 Mio qu'il
attend. Le calculateur ne s'endort jamais, ses 25 changements par seconde sont tous
involontaires, et il passe 80 % du temps en `%wait` : prêt à tourner, mais arrêté par le
quota de son cgroup, le groupe de contrôle du noyau qui borne sa part de CPU.

```diagram
type: blocks
caption: Un changement volontaire vient de la tâche qui attend une ressource ; un involontaire vient du noyau qui lui reprend le CPU, et ce temps prêt sans CPU apparaît en %wait.
nodes:
  - {id: run, label: sur le CPU, sub: "%usr, %system", at: [2, 1], style: accent}
  - {id: sleep, label: endormie, sub: "E/S, verrou, sleep", at: [1, 2]}
  - {id: ready, label: prête sans CPU, sub: "%wait", at: [3, 2]}
edges:
  - run -> sleep: cswch, volontaire
  - sleep -> ready: réveil
  - run <-> ready: "nvcswch, puis élue"
```

Le quota s'explique par le contrôleur `cpu` des cgroups v2. `CPUQuota=20%` écrit dans le
fichier `cpu.max` du cgroup un budget de 20 ms par période de 100 ms, la période par
défaut de systemd. Quand le calculateur a consommé ses 20 ms, le noyau suspend son groupe
jusqu'à la période suivante, même si l'autre CPU est libre. pidstat tire `%wait` du deuxième
champ de `/proc/PID/schedstat`, le temps passé dans une file d'exécution sans tourner ;
le bridage en fait partie, ce qui le rend visible sans lire les fichiers du cgroup. C'est le mécanisme que
Kubernetes applique avec une limite CPU, détaillé dans [[res-limites-cpu]].

La colonne `iodelay` reste à 0 même pour le `dd`. Elle vient de la comptabilité des
délais par tâche, que Debian laisse désactivée : `/proc/sys/kernel/task_delayacct` vaut
0 sur le labo. Pour la remplir, il faut l'activer, un réglage global du noyau, ou démarrer
avec le paramètre `delayacct`.

Le détail par thread avec `-t` sert pour les programmes qui en ont plusieurs. Un `xz -T2`
y apparaît comme un processus à 199,67 % de CPU, puis trois lignes : le thread principal,
au repos, et deux threads de travail à 100 % chacun, avec quelques changements
involontaires.

## Vérifie-le toi-même

Lance les trois profils dans un clone. Prédis lequel aura des changements involontaires.

```bash
sudo systemd-run --unit lr09-dort python3 -c 'import time
while True: time.sleep(0.001)'
sudo systemd-run --unit lr09-bride -p CPUQuota=20% stress-ng --cpu 1 --timeout 60s
sudo systemd-run --unit lr09-ecrit dd if=/dev/zero of=/srv/lr09/w bs=1M count=100000 oflag=direct
```

- `systemd-run --unit` : chaque programme dans sa propre unité transitoire, donc son propre cgroup.
- `-p CPUQuota=20%` : au plus 20 % d'un CPU pour cette unité.
- `stress-ng --cpu 1 --timeout 60s` : un calculateur (`--cpu 1`) qui s'arrête seul après 60 secondes (`--timeout`).
- `python3 -c` : exécute le petit programme donné en argument, qui dort 1 ms en boucle.
- `oflag=direct` : `dd` écrit en contournant le cache de pages.

```bash
D=$(systemctl show -P MainPID lr09-dort); B=$(pgrep -f stress-ng-cpu); E=$(systemctl show -P MainPID lr09-ecrit)
sudo pidstat -u -d -w -p $D,$B,$E 5 1
```

- `systemctl show -P MainPID` : affiche seulement la propriété `MainPID`, le PID principal de l'unité.
- `pgrep -f` : cherche le motif dans toute la ligne de commande, ici le processus de travail de stress-ng.
- `sudo` : les trois processus appartiennent à root ; sans droit sur leur `/proc/PID/io`, pidstat affiche `-1.00` dans le rapport disque.
- `-u` : rapport CPU ; `-d` : rapport disque ; `-w` : changements de contexte.
- `-p` : limite aux PID listés, séparés par des virgules.
- `5 1` : un intervalle de cinq secondes, une seule fois.

La sortie est celle de la section précédente. Vérifie ensuite le réglage de comptabilité
des délais.

```bash
cat /proc/sys/kernel/task_delayacct
```

```console
0
```

Pour le détail par thread, ajoute `-t` à la commande, sur un programme à plusieurs
threads. Nettoie avec `sudo systemctl stop lr09-ecrit lr09-bride lr09-dort` et `sudo rm
/srv/lr09/w`.

## Idée reçue

« Beaucoup de changements de contexte, c'est un problème en soi. » Un serveur qui attend
le réseau ou le disque change de contexte des milliers de fois par seconde, et c'est
normal : chaque attente libère le CPU pour un autre. Le chiffre devient un signal quand il
est involontaire et accompagné de `%wait`, signe d'un manque de CPU ou d'un bridage, ou
quand des volontaires explosent sans travail utile, signe d'un verrou disputé.

## Relances probables

- **Comment savoir si un processus conteneurisé est bridé sans pidstat ?** Le fichier
  `cpu.stat` de son cgroup compte `nr_throttled` et `throttled_usec`, qui augmentent à
  chaque période où le quota est épuisé.
- **D'où viennent ces compteurs ?** De `/proc/PID/status`, lignes
  `voluntary_ctxt_switches` et `nonvoluntary_ctxt_switches`, et de `/proc/PID/schedstat`
  pour le temps d'attente ; pidstat en fait la différence par intervalle.
- **Comment trouver le processus qui écrit sans connaître son PID ?** `pidstat -d 1` sans
  `-p` liste tous les processus qui ont fait des E/S pendant l'intervalle.

## Sources

- #link https://man7.org/linux/man-pages/man1/pidstat.1.html#OPTIONS — pidstat(1) : options -u, -d, -w, -t, -p ; définitions de %wait (temps passé à attendre pour tourner), iodelay, cswch/s (la tâche se bloque sur une ressource) et nvcswch/s (le noyau lui retire le processeur).
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#CPUQuota= — systemd.resource-control(5), CPUQuota= : part maximale d'un CPU, écrite dans cpu.max ; CPUQuotaPeriodSec= vaut 100 ms par défaut.
- #link https://github.com/sysstat/sysstat/blob/master/pidstat.c — pidstat.c : %wait se calcule à partir du deuxième champ de /proc/PID/schedstat.
- #link https://docs.kernel.org/scheduler/sched-stats.html#proc-pid-schedstat — Scheduler statistics, /proc/PID/schedstat : temps sur le CPU, temps d'attente dans une file d'exécution, nombre de tranches.
- #link https://docs.kernel.org/admin-guide/kernel-parameters.html — paramètres du noyau : delayacct active la comptabilité des délais par tâche au démarrage.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#task-delayacct — sysctl kernel, task_delayacct : active ou désactive la comptabilité des délais par tâche.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — cgroup v2, fichiers du contrôleur cpu : cpu.max (quota et période), cpu.stat avec nr_throttled et throttled_usec.
- #link https://man7.org/linux/man-pages/man5/proc_pid_io.5.html#DESCRIPTION — proc_pid_io(5) : les compteurs d'E/S d'un processus, lisibles seulement après un contrôle d'accès de type ptrace.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : voluntary_ctxt_switches et nonvoluntary_ctxt_switches.
