---
id: perf-vmstat
titre: "Que lis-tu dans `vmstat 1` : r, b, si, so, wa, st ?"
niveau: 2
tags: [vmstat, saturation, cpu, memoire]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu tires d'une seule commande trois diagnostics : le CPU saturé, les
tâches bloquées sur les E/S, la mémoire qui part en échange. Il attend que tu ignores la
première ligne et que tu compares `r` au nombre de CPU. Lire `free` faible comme une
alerte, ou prendre la première ligne pour la mesure du moment, inquiète.

## Réponse en 30 secondes

`vmstat 1` affiche une ligne par seconde, et je jette la première, qui est une moyenne
depuis le démarrage. La colonne `r` compte les tâches qui tournent ou attendent un CPU :
durablement au-dessus du nombre de CPU, le processeur est saturé. `b` compte les tâches
bloquées sur une entrée-sortie, l'état D. `si` et `so` donnent la mémoire relue depuis
l'échange et écrite vers lui chaque seconde : non nuls de façon soutenue, la machine
manque de mémoire. `bi` et `bo` donnent le débit disque, `in` et `cs` les interruptions et
changements de contexte, puis le découpage du temps CPU, avec `wa` pour l'attente d'E/S
et `st` pour le temps volé par l'hyperviseur.

## Comprendre

Voici deux relevés du même clone à deux vCPU. D'abord avec quatre calculateurs
`stress-ng --cpu 4`, puis avec quatre `dd` qui écrivent en contournant le cache.

```console
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 5  0      0 754632  11596 129512    0    0   981    60  557    3 81  2 17  0  0  0
 4  0      0 754560  11596 129568    0    0     0     0  507  509 100  0  0  0  1  0
 4  0      0 754560  11596 129568    0    0     0     0  515  526 99  0  0  0  0  0
```

```console
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 0  4      0 753124  11852 117092    0    0     0 269804 53157 112751  5 38  0 56  0  0
 0  5      0 753124  11864 117096    0    0     0 282016 55526 118661  2 47  0 51  0  0
```

Le premier relevé montre `r` à 4 pour deux CPU et `us` à 100 : le processeur est le
goulet, deux tâches attendent leur tour en permanence. Le second montre `r` à 0, `b` à
4 ou 5, `bo` vers 270 Mio par seconde et `wa` au-dessus de 50 : les tâches ne veulent
pas le CPU, elles attendent le disque. Les deux situations donnent un load average
comparable, parce qu'il additionne `R` et `D` ; `vmstat` les sépare.

```diagram
type: blocks
caption: Chaque groupe de colonnes de vmstat répond à une question ; comparer r au nombre de CPU tranche la saturation du processeur.
nodes:
  - {id: vm, label: "vmstat 1", sub: "ligne 1 ignorée", at: [1, 2], style: accent}
  - {id: r, label: "r > nombre de CPU", sub: "us, sy hauts", at: [2, 1]}
  - {id: b, label: "b > 0 durable", sub: "wa, bo ou bi hauts", at: [2, 2]}
  - {id: s, label: "si, so > 0", sub: "échange actif", at: [2, 3]}
  - {id: cpu, label: CPU saturé, sub: "mpstat, pidstat", at: [3, 1], style: ext}
  - {id: io, label: E/S lentes, sub: "iostat -x", at: [3, 2], style: ext}
  - {id: mem, label: mémoire insuffisante, sub: "free, meminfo", at: [3, 3], style: ext}
edges:
  - vm -> r
  - vm -> b
  - vm -> s
  - r -> cpu
  - b -> io
  - s -> mem
```

La première ligne trompe parce que vmstat calcule les colonnes de débit et de CPU comme
des moyennes depuis le démarrage, alors que `r`, `b` et les colonnes mémoire sont des
instantanés. Ici, `us 81` décrit la vie de la VM, pas la seconde en cours. Le `cs 3` de
cette ligne n'est même pas un débit : vmstat 4.0.4 y divise le total des changements de
contexte par le nombre de tops d'horloge écoulés, pas par les secondes.

Les colonnes mémoire se lisent avec prudence. `free` est la mémoire que personne
n'utilise, qu'un noyau sain garde faible en remplissant le cache. Ce qui compte est
l'échange : `si`, la mémoire relue depuis le swap, signale qu'un programme attend des
pages qu'on lui a retirées. Le labo n'a pas de swap, donc `si` et `so` restent à 0 ; la
pression mémoire y finit en OOM, décrit dans [[res-memoire-oom-swap]] pour un conteneur.

Les colonnes `in` et `cs` donnent le rythme du système. Sous les quatre `dd`, `cs` dépasse
110 000 changements de contexte par seconde, parce que chaque écriture directe de 4 Kio
endort la tâche jusqu'à la fin de l'E/S, puis la réveille. Un `cs` qui explose sans
travail utile oriente vers trop de threads ou un verrou disputé, ce que [[perf-pidstat]]
attribue processus par processus. Enfin `gu` compte le temps passé à exécuter le code
d'une VM invitée ; elle vaut 0 sur une machine qui n'héberge pas de VM.

## Vérifie-le toi-même

Dans un clone, lance quatre écritures directes en parallèle. Prédis les colonnes `r` et
`b`.

```bash
for i in 1 2 3 4; do sudo systemd-run --unit lr09-dd$i dd if=/dev/zero of=/srv/lr09/f$i bs=4k count=1000000 oflag=direct; done
```

- `systemd-run --unit lr09-dd$i` : chaque `dd` dans sa propre unité transitoire.
- `dd if=/dev/zero of=/srv/lr09/f$i` : copie des zéros dans un fichier.
- `bs=4k count=1000000` : un million de blocs de 4 Kio.
- `oflag=direct` : écrit en contournant le cache de pages, chaque bloc part au disque.

```bash
vmstat 1 4
```

- `1` : une ligne par seconde ; `4` : quatre lignes, puis vmstat s'arrête.

```console
procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------
 r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu
 3  2      0 753124  11852 117092    0    0   222  2716  829    7 32  1 50 18  0  0
 0  4      0 753124  11852 117092    0    0     0 269804 53157 112751  5 38  0 56  0  0
 0  5      0 753124  11864 117096    0    0     0 282016 55526 118661  2 47  0 51  0  0
 2  2      0 753124  11864 117096    0    0     0 247884 48892 104686  2 38  0 60  0  0
```

Les tâches passent l'essentiel de leur temps en `b`. Le `sy` élevé est le coût du noyau
pour soumettre 60 000 à 70 000 petites écritures par seconde, le débit `bo` divisé par
4 Kio. Arrête et nettoie.

```bash
for i in 1 2 3 4; do sudo systemctl stop lr09-dd$i; done; sudo rm -f /srv/lr09/f*
```

- `systemctl stop` : arrête l'unité et tue son `dd`.
- `rm -f` : supprime les fichiers sans erreur s'ils n'existent pas.

## Idée reçue

« La colonne `free` est presque vide, la machine manque de mémoire. » Linux remplit la
mémoire libre avec le cache de pages, qu'il rend dès qu'un programme en demande. Une
machine saine a souvent peu de `free`. Le manque de mémoire se lit à `si` et `so` non nuls
de façon soutenue, à `MemAvailable` qui s'effondre, ou à la pression mémoire de
`/proc/pressure/memory`.

## Relances probables

- **Pourquoi `r` vaut-il 5 sur la première ligne alors que quatre calculateurs tournent ?**
  `r` est un instantané, dont vmstat retire sa propre tâche. La première lecture tombe au
  lancement de la commande, quand le shell et les autres programmes d'un tube démarrent
  encore : au labo, `vmstat 1 2 | tail -2` sur la VM au repos affiche `r` à 4 sur la
  première ligne et 0 sur la seconde. Seule une valeur soutenue a un sens.
- **Comment avoir le détail par CPU ?** `mpstat -P ALL 1` montre si un seul cœur est
  plein, le cas d'un programme à un seul thread que la moyenne de vmstat masque.
- **Et `vmstat -d` ?** Il donne les compteurs cumulés par disque ; pour la latence et la
  file d'attente, `iostat -x` est plus lisible, voir [[perf-iostat]].

## Sources

- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#FIELD_DESCRIPTION_FOR_VM_MODE — vmstat(8) : sens de r, b, si, so, bi, bo, in, cs, us, sy, id, wa, st et gu.
- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#DESCRIPTION — vmstat(8) : le premier rapport donne des moyennes depuis le dernier démarrage, les colonnes processus et mémoire sont instantanées.
- #link https://man7.org/linux/man-pages/man5/proc_loadavg.5.html#DESCRIPTION — proc_loadavg(5) : le load average additionne les tâches en état R et en état D, ce que vmstat sépare en r et b.
