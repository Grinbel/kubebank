---
id: mem-psi
titre: "Comment mesurer la pression mémoire avant l'OOM ?"
niveau: 4
tags: [memoire, psi, pression, systemd-oomd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu surveilles autre chose qu'un pourcentage de RAM utilisée. Il
attend PSI, les lignes `some` et `full`, leur version par cgroup, et les signaux qui
l'accompagnent : défauts majeurs, swap, activité de kswapd. Il apprécie que tu saches qui
consomme PSI pour agir, comme systemd-oomd, et si cet outil est présent. Une alerte sur
« mémoire utilisée à 90 % » comme seul garde-fou est la réponse qui inquiète.

## Réponse en 30 secondes

L'usage de la mémoire ne dit pas si elle manque : un cache plein est sain. Ce qui compte,
c'est le temps que les tâches perdent à attendre de la mémoire, et le noyau le mesure
depuis la version 4.20 avec PSI, pressure stall information. Le fichier
`/proc/pressure/memory` donne deux lignes : `some`, la part du temps où au moins une tâche
attendait, et `full`, la part du temps où toutes les tâches actives attendaient en même
temps, signe d'écroulement. Chaque cgroup a son `memory.pressure`. Je complète par les
défauts majeurs, `si` et `so` de `vmstat`. systemd-oomd agit sur PSI, mais Debian 13 ne
l'installe pas par défaut.

## Comprendre

Voici `/proc/pressure/memory` dans un clone de la VM de labo, avant puis pendant un
processus qui force le swap à tourner en boucle.

```console
some avg10=0.03 avg60=1.45 avg300=1.48 total=6803807
full avg10=0.03 avg60=1.44 avg300=1.47 total=6744801
```

```console
some avg10=22.94 avg60=7.21 avg300=2.77 total=10923990
full avg10=22.86 avg60=7.17 avg300=2.75 total=10852225
```

Pendant l'essai, au moins une tâche a attendu la mémoire 22,94 % du temps des dix dernières
secondes, et c'était le cas de toutes les tâches actives 22,86 % du temps. Les trois moyennes
couvrent 10, 60 et 300 secondes, ce qui sépare un pic d'une tendance. `total` cumule le temps
d'attente en microsecondes depuis le démarrage : la différence entre deux lectures donne
l'attente exacte sur l'intervalle, même pour un pic trop court pour bouger les moyennes.

Ce qui est compté, c'est le temps passé bloqué faute de mémoire : récupération directe,
relecture d'une page jetée ou partie au swap, bridage par `memory.high`. Une machine dont
la RAM est pleine de cache mais où personne n'attend affiche 0. Une machine à moitié vide
dont un cgroup est bridé affiche une forte pression. Dans la VM de référence, un processus
bridé par `memory.high`, voir [[mem-memory-high]], donnait cette lecture, globale puis pour
son cgroup.

```console
some avg10=97.72 avg60=96.55 avg300=66.88 total=336262143
full avg10=95.66 avg60=93.09 avg300=63.11 total=316667168
some avg10=72.46 avg60=72.70 avg300=51.96 total=313208523
full avg10=72.46 avg60=72.70 avg300=51.96 total=313208523
```

```diagram
type: blocks
caption: PSI mesure le temps perdu à attendre la mémoire, pour la machine et pour chaque cgroup ; c'est ce signal qu'un agent comme systemd-oomd lit pour agir avant l'OOM du noyau.
nodes:
  - {id: t, label: tâches bloquées, sub: "récupération, swap, bridage", at: [1, 1], style: ext}
  - {id: psi, label: PSI du noyau, sub: "some et full, 10 s 60 s 300 s", at: [2, 1], style: accent}
  - {id: glob, label: /proc/pressure/memory, sub: "toute la machine", at: [3, 1]}
  - {id: alerte, label: supervision, sub: "seuil sur some et full", at: [4, 1]}
  - {id: cg, label: memory.pressure, sub: "un fichier par cgroup", at: [2, 2]}
  - {id: oomd, label: systemd-oomd, sub: "absent sur Debian 13", at: [3, 2], style: muted}
edges:
  - t -> psi
  - psi -> glob
  - psi -> cg
  - cg --> oomd
  - glob --> alerte
```

Les autres signaux confirment la cause. Pendant l'essai du clone, `pgmajfault` dans
`/proc/vmstat` est passé de 209 408 à 342 392 et `pswpin` de 1 553 948 à 2 586 471 : plus d'un
million de pages relues depuis le swap en une dizaine de secondes. Des défauts majeurs qui
s'emballent avec une pression `full` qui monte décrivent le thrashing ; une pression sans
défauts majeurs ni swap, comme dans le cgroup bridé, désigne un bridage par `memory.high`.

Pour agir, le noyau permet d'enregistrer un seuil sur ces fichiers, par exemple 150 ms
d'attente par seconde, et réveille le programme qui attend avec `poll()`. systemd-oomd
s'appuie sur ce mécanisme pour tuer un cgroup entier avant que le noyau n'en arrive à
l'OOM. Sur Debian 13, il vient d'un paquet séparé, `systemd-oomd`, qui n'est pas installé
dans la VM.

## Vérifie-le toi-même

Pendant que le script de [[mem-memory-high]] tourne dans son scope bridé, lis la pression
globale, celle du cgroup et ses compteurs de récupération.

```bash
cat /proc/pressure/memory; d=/sys/fs/cgroup/system.slice/lr05-high2.scope; cat $d/memory.pressure; grep -E "^(pgscan|pgsteal|pgmajfault|workingset_refault_anon|workingset_refault_file) " $d/memory.stat
```

- `/proc/pressure/memory` : la pression mémoire de toute la machine.
- `memory.pressure` : la même mesure, limitée aux tâches du cgroup.
- `grep -E` : expressions étendues, pour l'alternative entre les compteurs.

```console
some avg10=97.72 avg60=96.55 avg300=66.88 total=336262143
full avg10=95.66 avg60=93.09 avg300=63.11 total=316667168
some avg10=72.46 avg60=72.70 avg300=51.96 total=313208523
full avg10=72.46 avg60=72.70 avg300=51.96 total=313208523
workingset_refault_anon 0
workingset_refault_file 0
pgscan 2
pgsteal 0
pgmajfault 0
```

Le cgroup subit 72 % de pression, sans aucun défaut majeur ni page récupérée : c'est le
bridage pur. Dans une machine jetable avec du swap, compare au thrashing.

```bash
cat /proc/pressure/memory; grep -E "^(pswpin|pswpout|pgmajfault) " /proc/vmstat; stress-ng --vm 1 --vm-bytes 900M --vm-keep --timeout 15s > /dev/null 2>&1 & sleep 12; cat /proc/pressure/memory; grep -E "^(pswpin|pswpout|pgmajfault) " /proc/vmstat; ps -o pid,stat,comm -C kswapd0
```

- `pswpin`, `pswpout` : pages relues depuis le swap et écrites vers lui, depuis le démarrage.
- `stress-ng --vm 1 --vm-bytes 900M --vm-keep` : un processus qui réécrit sans cesse 900 Mio,
  plus que la RAM libre du clone ; `--timeout 15s` : arrêt après 15 secondes.
- `ps -o pid,stat,comm -C kswapd0` : l'état du démon de récupération du noyau.

```console
some avg10=0.03 avg60=1.45 avg300=1.48 total=6803807
full avg10=0.03 avg60=1.44 avg300=1.47 total=6744801
pswpin 1553948
pswpout 1508620
pgmajfault 209408
some avg10=22.94 avg60=7.21 avg300=2.77 total=10923990
full avg10=22.86 avg60=7.17 avg300=2.75 total=10852225
pswpin 2586471
pswpout 2495783
pgmajfault 342392
    PID STAT COMMAND
     53 S    kswapd0
```

Vérifie enfin la présence de systemd-oomd.

```bash
systemctl status systemd-oomd --no-pager 2>&1 | head -3; apt-cache policy systemd-oomd 2>&1 | head -3
```

- `--no-pager` : sans pager ; `head -3` : les trois premières lignes.
- `apt-cache policy` : la version installée et la version disponible du paquet.

```console
Unit systemd-oomd.service could not be found.
systemd-oomd:
  Installed: (none)
  Candidate: 257.13-1~deb13u1
```

## Idée reçue

« Si la RAM utilisée reste sous 90 %, il n'y a pas de problème de mémoire. » Un cgroup
bridé par `memory.high` peut figer un service sur une machine à moitié vide, et une machine
pleine de cache peut n'avoir aucune pression. Le pourcentage d'usage ne mesure pas l'attente ;
PSI la mesure.

## Relances probables

- **Quel seuil d'alerte poser ?** Il dépend de la charge, mais une pression `full` qui reste
  au-dessus de quelques pour cent sur 60 secondes signale des tâches entièrement à l'arrêt ;
  `some` seul tolère davantage, puisque d'autres tâches avancent encore.
- **PSI existe-t-il pour le CPU et les disques ?** Oui, `/proc/pressure/cpu` et
  `/proc/pressure/io`, avec le même format, et `cpu.pressure`, `io.pressure` par cgroup.
- **Pourquoi systemd-oomd recommande-t-il du swap ?** Sa documentation explique que le swap
  laisse assez de temps pour réagir ; sans swap, le système bascule plus brutalement dans un
  état bloqué, voir [[mem-swap]].

## Ce qui distingue une réponse senior

Un senior lit la pression avant l'usage, et la lit par cgroup : la pression globale peut
rester faible pendant qu'un seul service est bridé. Il pose des alertes sur l'évolution de
`total` plutôt que sur les moyennes, parce qu'un pic de deux secondes qui fige une requête
n'apparaît pas dans `avg60`. Il sait aussi que la pression est la bonne entrée pour décider
d'agir, et qu'un agent comme systemd-oomd ou un outil maison doit tuer un cgroup entier,
pas un processus isolé. Il vérifie enfin que l'agent est réellement installé : sur Debian 13,
le paquet manque par défaut, et compter sur lui sans l'avoir déployé laisse l'OOM du noyau
seul garde-fou.

## Sources

- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI, « Pressure interface » : fichiers de `/proc/pressure/`, sens de `some` et `full`, moyennes sur 10, 60 et 300 secondes, `total` en microsecondes.
- #link https://docs.kernel.org/accounting/psi.html#monitoring-for-pressure-thresholds — PSI, « Monitoring for pressure thresholds » : déclencheurs du type « some 150000 1000000 » réveillant un programme par `poll()`.
- #link https://docs.kernel.org/accounting/psi.html#cgroup2-interface — PSI, « Cgroup2 interface » : `memory.pressure` dans chaque cgroup, même format.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd-oomd.service.html — systemd-oomd.service(8) : tueur OOM en espace utilisateur fondé sur les cgroups v2 et PSI, noyau 4.20 ou plus, swap fortement recommandé.
- #link https://packages.debian.org/trixie/systemd-oomd — Paquet `systemd-oomd` de Debian 13, distinct du paquet `systemd`.
- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#FIELD_DESCRIPTION_FOR_VM_MODE — vmstat(8) : `si` et `so`.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#reclaim — Concepts overview, « Reclaim » : kswapd et récupération directe, où l'allocation attend.
