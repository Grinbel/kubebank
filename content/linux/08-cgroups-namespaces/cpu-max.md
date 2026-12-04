---
id: iso-cpu-max
titre: "Que veut dire « 0,5 CPU » pour le noyau ?"
niveau: 2
tags: [cgroups, cpu, quota, throttling]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais traduire une limite CPU en mécanisme du noyau : un quota de
temps par période, pas un demi-cœur réservé. Il attend `cpu.max`, le bridage visible dans
`cpu.stat`, et la différence avec `cpu.weight`. Croire qu'une limite de 0,5 CPU ralentit
uniformément le processus de moitié est la réponse qui inquiète.

## Réponse en 30 secondes

« 0,5 CPU » s'écrit `50000 100000` dans le fichier `cpu.max` du cgroup : à chaque période
de 100 millisecondes, les processus du groupe peuvent consommer 50 millisecondes de temps
CPU, tous cœurs confondus. Dès que le quota est épuisé, l'ordonnanceur les retire du CPU
jusqu'à la période suivante, même si la machine est vide : c'est le bridage, ou
throttling. Il se lit dans `cpu.stat`, avec `nr_throttled` et `throttled_usec`. systemd
écrit ce fichier pour `CPUQuota=50%`. À ne pas confondre avec `cpu.weight`, une part
relative qui ne joue qu'en cas de concurrence et ne plafonne jamais rien.

## Comprendre

Dans la VM de labo, `stress-ng --cpu 1` lance un processus qui calcule sans arrêt, dans
une unité limitée par `CPUQuota=50%`. Le fichier `cpu.max` du cgroup contient
`50000 100000`, et `top` affiche le processus à 50,0 % d'un CPU, alors que la VM a deux
CPU dont un reste libre. Après 126 périodes, `cpu.stat` indique 126 périodes bridées et
6,24 secondes passées à attendre.

Le mécanisme s'appelle CFS bandwidth control, la limitation de bande passante de la classe
d'ordonnancement équitable de Linux, celle des processus ordinaires. Le premier nombre de `cpu.max` est le quota, le second la période, tous
deux en microsecondes. Pendant une période, chaque milliseconde de CPU consommée par un
thread du groupe est retirée du quota. Quand il atteint zéro, tous les threads du groupe
sont retirés de la file d'exécution et attendent le début de la période suivante. Le
processus ne tourne donc pas « à mi-vitesse » : il tourne à pleine vitesse pendant
50 millisecondes, puis il est figé pendant 50 millisecondes.

```diagram
type: blocks
caption: Avec cpu.max à 50000 100000, un thread qui calcule tourne 50 ms puis reste bridé jusqu'à la fin de chaque période de 100 ms.
nodes:
  - {id: r1, label: exécute, sub: "0 à 50 ms", at: [1, 1], style: accent}
  - {id: t1, label: bridé, sub: "50 à 100 ms", at: [2, 1], style: muted}
  - {id: r2, label: exécute, sub: "100 à 150 ms", at: [3, 1]}
  - {id: t2, label: bridé, sub: "150 à 200 ms", at: [4, 1], style: muted}
groups:
  - {label: "période 1", from: [1, 1], to: [2, 1]}
  - {label: "période 2", from: [3, 1], to: [4, 1]}
edges:
  - r1 -> t1: quota épuisé
  - t1 -> r2: nouveau quota
  - r2 -> t2
```

Le quota se compte en temps CPU cumulé sur tous les cœurs, ce qui piège les programmes
multithreadés. Sur une machine à huit cœurs, une application qui lance huit threads actifs
avec un quota de 50 millisecondes épuise ce quota en un peu plus de six millisecondes de
temps réel, puis reste figée plus de 90 millisecondes. Sa charge moyenne paraît faible,
mais chaque requête qui tombe dans la mauvaise fenêtre prend presque 100 millisecondes de
latence en plus. C'est pourquoi `nr_throttled` rapporté à `nr_periods` est le premier
compteur à lire quand un service limité a une latence en dents de scie, ce que développe
[[dbg-throttling-cpu]].

`cpu.weight`, à l'inverse, est une pondération : 100 par défaut, de 1 à 10 000. Quand
plusieurs cgroups voisins veulent le CPU en même temps, chacun reçoit une part
proportionnelle à son poids. Quand la machine est libre, un cgroup de poids faible prend
tout ce qui reste. Kubernetes traduit les requests CPU en poids et les limits en quota, comme
l'explique [[res-limites-cpu]].

## Vérifie-le toi-même

Lance un calcul continu dans une unité limitée à 50 % d'un CPU.

```bash
sudo systemd-run --unit lr08-cpu -p CPUQuota=50% stress-ng --cpu 1 --timeout 60s
cat /sys/fs/cgroup/system.slice/lr08-cpu.service/cpu.max /sys/fs/cgroup/system.slice/lr08-cpu.service/cpu.weight
```

- `--unit` : donne un nom fixe à l'unité transitoire, pour la retrouver ensuite.
- `-p CPUQuota=50%` : quota de temps CPU de l'unité, en pourcentage d'un seul CPU.
- `stress-ng --cpu 1` : un processus de calcul qui occupe un CPU en permanence.
- `--timeout 60s` : s'arrête seul après 60 secondes.

```console
Running as unit: lr08-cpu.service; invocation ID: 2d347da3a29e42fc93768941aed7326f
50000 100000
100
```

Prédis le rapport entre `nr_throttled` et `nr_periods`, puis lis `cpu.stat` deux fois, à
dix secondes d'écart.

```bash
cat /sys/fs/cgroup/system.slice/lr08-cpu.service/cpu.stat
```

```console
usage_usec 1209214
user_usec 1189639
system_usec 19574
nice_usec 0
nr_periods 24
nr_throttled 24
throttled_usec 1164226
nr_bursts 0
burst_usec 0
```

```console
usage_usec 6308707
user_usec 6289089
system_usec 19617
nice_usec 0
nr_periods 126
nr_throttled 126
throttled_usec 6243652
nr_bursts 0
burst_usec 0
```

Chaque période a été bridée. En 102 périodes, soit 10,2 secondes, `usage_usec` a progressé
de 5,1 secondes : exactement la moitié. Regarde ce que voit `top`, puis change le quota à
chaud.

```bash
top -b -n 1 -p 17947 | tail -2
sudo systemctl set-property --runtime lr08-cpu CPUQuota=20%
cat /sys/fs/cgroup/system.slice/lr08-cpu.service/cpu.max
```

- `top -b -n 1` : une seule mesure, en mode texte.
- `-p 17947` : seulement le processus de calcul, le PID lu dans `systemctl status lr08-cpu`.
- `tail -2` : garde l'en-tête des colonnes et la ligne du processus.
- `set-property --runtime` : modifie la propriété de l'unité en cours, jusqu'au prochain redémarrage seulement.

```console
    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND
  17947 root      20   0   68096   9952   5196 R  50.0   0.5   0:09.07 stress-+
20000 100000
```

Cinq secondes plus tard, la même commande `top` donne la nouvelle valeur.

```console
    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND
  17947 root      20   0   68096   9952   5196 R  20.0   0.5   0:10.33 stress-+
```

Arrête l'unité avec `sudo systemctl stop lr08-cpu`.

## Idée reçue

« Une limite de 0,5 CPU, c'est un demi-cœur réservé au conteneur. » Rien n'est réservé :
`cpu.max` est un plafond, pas une garantie, et la VM de l'expérience avait un CPU entier
inoccupé pendant que le processus était bridé. Ce qui se rapproche d'une garantie, c'est
le poids `cpu.weight`, et seulement quand la machine est saturée.

## Relances probables

- **Comment savoir si un service est bridé ?** En comparant `nr_throttled` à
  `nr_periods` dans son `cpu.stat`, et en regardant monter `throttled_usec` ; voir
  [[dbg-throttling-cpu]].
- **Peut-on changer la période ?** Oui, avec `CPUQuotaPeriodSec=`, de 1 ms à 1 s ; une
  période plus courte réduit la durée de chaque gel mais multiplie les commutations.
- **Que fait `cpu.max.burst` ?** Il permet d'accumuler du quota non consommé pour absorber
  une pointe, dans la limite de la valeur écrite ; il vaut 0 par défaut.
- **Comment Kubernetes traduit-il les requests et limits CPU ?** En poids et en quota,
  voir [[res-limites-cpu]].

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — Control Group v2, « CPU Interface Files » : `cpu.max` au format `$MAX $PERIOD` avec `max 100000` par défaut, `cpu.weight` de 1 à 10 000 avec 100 par défaut, `cpu.max.burst` à 0, et les champs `nr_periods`, `nr_throttled`, `throttled_usec` de `cpu.stat`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#weights — « Weights » : la ressource du parent se répartit entre les enfants actifs au prorata de leur poids.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#CPUQuota= — systemd.resource-control(5), version 257, `CPUQuota=` : pourcentage d'un CPU, au-delà de 100 % pour plusieurs CPU, écrit dans `cpu.max`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#CPUQuotaPeriodSec= — `CPUQuotaPeriodSec=` : période de 100 ms par défaut, bornée entre 1 ms et 1000 ms.
- #link https://docs.kernel.org/scheduler/sched-bwc.html#cfs-bandwidth-control — CFS Bandwidth Control : à chaque période, le groupe reçoit au plus le quota de temps CPU ; une fois le quota distribué, ses threads sont bridés jusqu'à la période suivante.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — Kubernetes, « How Kubernetes applies resource requests and limits » : la limit CPU est un plafond de temps CPU, la request CPU une pondération en cas de concurrence.
