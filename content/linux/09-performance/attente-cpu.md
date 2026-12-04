---
id: perf-attente-cpu
titre: "Latence d'ordonnancement : comment vois-tu qu'un thread attend le CPU, et pourquoi ?"
niveau: 4
tags: [psi, ordonnanceur, cgroup, schedstat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais mesurer l'attente du CPU, et non seulement son utilisation.
Il attend `/proc/PID/schedstat`, `perf sched`, la pression PSI, et surtout la distinction
entre une machine saturée et un cgroup bridé alors que la machine a du CPU libre.
Conclure « le CPU est à 10 %, ce n'est pas un problème de CPU » devant un service bridé
inquiète.

## Réponse en 30 secondes

Un thread prêt qui n'a pas de CPU attend dans la file d'exécution, et ce temps s'ajoute à
chaque requête. Je le mesure à trois niveaux. Par thread, le deuxième champ de
`/proc/PID/schedstat` cumule ce temps d'attente en nanosecondes. Pour toute la machine
ou un cgroup, PSI, Pressure Stall Information, donne dans `/proc/pressure/cpu` ou dans le
`cpu.pressure` du cgroup la part du temps où des tâches attendaient. Pour le détail, `perf sched latency` donne les délais moyens
et maximaux. Ensuite je cherche la cause : si les CPU sont pleins, la machine est
saturée ; s'ils sont libres alors que l'attente monte, c'est un quota de cgroup, que
confirment `nr_throttled` et `throttled_usec` dans `cpu.stat`.

## Comprendre

Dans un clone du labo à deux vCPU, deux expériences donnent une pression CPU semblable
pour deux causes opposées. D'abord quatre calculateurs sur deux CPU. Le compteur de l'un
d'eux, relevé à cinq secondes d'intervalle, montre qu'il a tourné 2,49 s et attendu
2,51 s : la moitié de sa vie dans la file. La pression de la machine monte.

```console
some avg10=73.88 avg60=20.12 avg300=5.02 total=174209843
full avg10=0.00 avg60=0.00 avg300=0.00 total=0
```

Ensuite un seul calculateur, dans une unité limitée par `CPUQuota=20%`. Les CPU sont à
89,89 % au repos selon `mpstat`, et pourtant la pression de la machine grimpe à nouveau.

```console
some avg10=64.18 avg60=42.63 avg300=15.13 total=211187950
full avg10=0.00 avg60=0.00 avg300=0.00 total=0
```

La ligne `some` donne la part du temps où au moins une tâche attendait le CPU, en
moyennes glissantes sur 10, 60 et 300 secondes ; `total` cumule ce temps en
microsecondes. Le noyau compte comme en attente toute tâche prête qui ne tourne pas, que
ce soit faute de CPU libre ou parce que son cgroup a épuisé son quota. La ligne `full`
vaut toujours 0 au niveau de la machine pour le CPU : elle n'y est pas définie.

```diagram
type: blocks
caption: La même pression CPU de la machine vient soit de CPU pleins, soit d'un cgroup bridé ; le repos des CPU et les compteurs du cgroup tranchent.
nodes:
  - {id: sat, label: "4 tâches, 2 CPU", sub: "file d'exécution pleine", at: [1, 1]}
  - {id: sat2, label: "CPU au repos 0 %", sub: "machine saturée", at: [1, 2], style: accent}
  - {id: bri, label: "cpu.max 20000 100000", sub: "1 tâche bridée", at: [3, 1]}
  - {id: bri2, label: "CPU au repos 89,89 %", sub: "nr_throttled 150 sur 150", at: [3, 2]}
  - {id: psi, label: "/proc/pressure/cpu", sub: "some 74 % puis 64 %", at: [2, 3], style: store}
groups:
  - {label: saturation, from: [1, 1], to: [1, 2]}
  - {label: bridage, from: [3, 1], to: [3, 2]}
edges:
  - sat -> sat2
  - bri -> bri2
  - sat2 -> psi
  - bri2 -> psi
```

Pour trancher, regarde le repos des CPU puis le cgroup lui-même. Son fichier `cpu.max`
contient `20000 100000` : 20 ms de CPU par période de 100 ms. Sa `cpu.pressure` affiche
`full` à 59,78 %, parce que toutes ses tâches attendaient en même temps. Son `cpu.stat`
compte 150 périodes, 150 fois bridé, et près de 12 secondes passées suspendu. Un
service dans cet état a des temps de réponse qui grimpent par paliers de 80 ms, la part
de chaque période où il est arrêté.

`perf sched` complète la vue quand il faut des maxima. Pendant la saturation, `perf sched
latency` attribue aux calculateurs un délai moyen de 4,048 ms avant d'obtenir le CPU, et
8,018 ms au pire. Une tâche qui partage son cœur avec des calculateurs attend donc
plusieurs millisecondes à chaque passage sur le CPU, et pour un service sensible à la
latence, ces millisecondes s'ajoutent à chaque requête.

Les remèdes diffèrent donc. Une machine saturée demande moins de travail, plus de CPU ou
une meilleure répartition. Un cgroup bridé demande une limite plus haute ou plus de
répliques ; dans Kubernetes, c'est la limite CPU d'un conteneur, détaillée dans
[[dbg-throttling-cpu]].

## Vérifie-le toi-même

Bride un calculateur à 20 % et prédis : la pression de la machine restera-t-elle à zéro,
puisque les CPU sont presque libres ?

```bash
sudo systemd-run --unit lr09-bride2 -p CPUQuota=20% stress-ng --cpu 1 --timeout 60s
```

- `systemd-run --unit lr09-bride2` : lance la commande dans une unité transitoire, son propre cgroup.
- `-p CPUQuota=20%` : écrit un quota de 20 % d'un CPU dans le `cpu.max` du cgroup.
- `stress-ng --cpu 1 --timeout 60s` : un calculateur (`--cpu 1`), arrêté après 60 secondes (`--timeout`).

Attends une quinzaine de secondes, puis lis les compteurs du cgroup.

```bash
CG=/sys/fs/cgroup$(systemctl show -P ControlGroup lr09-bride2)
cat $CG/cpu.max $CG/cpu.pressure $CG/cpu.stat
```

- `systemctl show -P ControlGroup` : le chemin du cgroup de l'unité, relatif à `/sys/fs/cgroup`.
- `cpu.max` : quota et période en microsecondes ; `cpu.pressure` : la pression PSI du seul cgroup ; `cpu.stat` : consommation et bridage.

```console
20000 100000
some avg10=59.78 avg60=16.44 avg300=3.71 total=11960099
full avg10=59.78 avg60=16.44 avg300=3.71 total=11960099
usage_usec 3019457
user_usec 3007873
system_usec 11583
nice_usec 0
nr_periods 150
nr_throttled 150
throttled_usec 11919345
nr_bursts 0
burst_usec 0
```

En 15 secondes, 3 secondes de CPU consommées, 150 périodes toutes bridées et 11,9 secondes
d'arrêt. Pour la latence par tâche pendant une saturation, enregistre l'ordonnanceur.

```bash
sudo perf sched record -o /srv/lr09/sched.data -- sleep 3
sudo perf sched latency -i /srv/lr09/sched.data --sort max | head -12
```

- `perf sched record` : enregistre les événements de l'ordonnanceur ; `-o` : fichier de sortie ; `-- sleep 3` : pendant trois secondes.
- `perf sched latency` : délai entre le réveil d'une tâche et son passage sur un CPU ; `-i` : fichier lu ; `--sort max` : trie par délai maximal.

```console
  Task                  |   Runtime ms  |  Count   | Avg delay ms    | Max delay ms    | Max delay start           | Max delay end          |
 -------------------------------------------------------------------------------------------------------------------------------------------
  stress-ng-cpu:(4)     |   6000.764 ms |     1480 | avg:   4.048 ms | max:   8.018 ms | max start:  1593.816748 s | max end:  1593.824766 s
  kworker/1:3-eve:379   |      0.180 ms |        8 | avg:   0.017 ms | max:   0.075 ms | max start:  1594.036863 s | max end:  1594.036939 s
[…]
```

Arrête les unités avec `sudo systemctl stop lr09-bride2` et efface `/srv/lr09/sched.data`.

## Idée reçue

« Le CPU est à 10 %, la lenteur ne vient pas du CPU. » L'utilisation moyenne de la
machine ne voit pas un quota de cgroup. Au labo, avec 89,89 % de repos, le calculateur
bridé passait 80 % du temps arrêté. La pression CPU du cgroup et ses compteurs de
bridage le montrent, l'utilisation globale non.

## Relances probables

- **Pourquoi la pression de la machine monte-t-elle aussi pendant le bridage ?** Une tâche
  bridée reste prête sans tourner, et PSI la compte comme en attente dans son cgroup et
  dans tous ses parents jusqu'à la racine. C'est pourquoi la pression seule ne distingue
  pas les deux causes.
- **Que veut dire `full` à 60 % pour le cgroup ?** Pendant 60 % du temps, toutes les
  tâches du cgroup attendaient en même temps : aucun travail utile n'avançait pour lui.
- **PSI peut-il déclencher une alerte ?** Oui, un programme peut écrire un seuil dans un
  fichier `pressure` et attendre une notification par `poll`. systemd-oomd, lui, relit
  périodiquement la pression des cgroups pour agir avant que le noyau manque de mémoire.

## Ce qui distingue une réponse senior

Un senior regarde la latence d'ordonnancement, pas seulement l'utilisation, parce que
c'est elle qui s'ajoute aux temps de réponse. Il sait que le bridage par quota produit
une latence en paliers, alignée sur la période de 100 ms, et qu'un service à plusieurs
threads épuise son quota d'autant plus tôt dans la période qu'il a de threads actifs. Il lit
`throttled_usec` comme un coût direct en latence, compare la pression du cgroup à celle
de la machine pour situer la cause, et suit `total` plutôt que les moyennes pour repérer
des pointes brèves qu'une moyenne sur dix secondes efface.

## Sources

- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI, « Pressure interface » : sens de some et full, moyennes sur 10, 60 et 300 secondes, total en microsecondes ; CPU full non défini au niveau du système et fixé à zéro.
- #link https://docs.kernel.org/accounting/psi.html#cgroup2-interface — PSI, « Cgroup2 interface » : chaque cgroup expose cpu.pressure, memory.pressure et io.pressure.
- #link https://docs.kernel.org/accounting/psi.html#monitoring-for-pressure-thresholds — PSI : un seuil écrit dans le fichier de pression et une notification par poll.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — cgroup v2 : cpu.max (quota et période en microsecondes), cpu.stat avec nr_periods, nr_throttled et throttled_usec.
- #link https://docs.kernel.org/scheduler/sched-stats.html#proc-pid-schedstat — /proc/PID/schedstat : temps sur le CPU et temps d'attente dans une file d'exécution.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-oomd.service.html — systemd-oomd(8) : le démon agit à partir des mesures de pression PSI des cgroups.
- #link https://man7.org/linux/man-pages/man1/perf-sched.1.html#DESCRIPTION — perf-sched(1) : perf sched record enregistre les événements de l'ordonnanceur, perf sched latency donne les délais par tâche.
