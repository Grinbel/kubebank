---
id: perf-load-average
titre: "Que mesure le load average, et une charge de 8 est-elle grave ?"
niveau: 1
tags: [load-average, ordonnanceur, uptime]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais ce que le chiffre compte vraiment : des tâches, pas un
pourcentage de CPU. Il attend que tu rapportes la charge au nombre de CPU et que tu
saches qu'une charge haute peut venir des disques. Répondre « 8, c'est 800 % de CPU » ou
« au-dessus de 1, c'est grave » inquiète.

## Réponse en 30 secondes

Le load average est une moyenne glissante du nombre de tâches qui veulent le CPU,
qu'elles tournent ou attendent leur tour, plus celles bloquées dans un sommeil
ininterruptible, en général une entrée-sortie disque. Linux donne trois moyennes
exponentielles, sur une, cinq et quinze minutes, et ne les divise pas par le nombre de
CPU. Une charge de 8 sur une machine à 16 cœurs laisse de la marge, sur 2 cœurs elle
dit que six tâches attendent en permanence. Avant de conclure, je regarde `nproc`, puis
`vmstat` : si la colonne `b` est haute et le CPU au repos, la charge vient des E/S, pas du
calcul.

## Comprendre

Dans une VM jetable du labo à deux vCPU, lance quatre processus de calcul avec
`stress-ng --cpu 4`. Après une minute et demie, `uptime` affiche
`load average: 3.17, 1.09, 0.39`, et `ps` montre les quatre `stress-ng-cpu` en état `R`, à
50 % de CPU chacun. Les deux cœurs sont pleins et, à chaque instant, deux tâches
attendent leur tour. La charge vise 4, le nombre de tâches exécutables, pas 2 ni 100 %.

Le chiffre vient de l'ordonnanceur du noyau, le composant qui choisit quelle tâche
occupe chaque CPU. Toutes les cinq secondes, le noyau additionne sur chaque CPU les
tâches exécutables, état `R`, et les tâches en sommeil ininterruptible, état `D`. Il
replie ce total dans trois moyennes exponentielles : chaque nouvelle mesure pèse un peu,
les anciennes s'effacent progressivement. La moyenne sur une minute n'atteint donc pas 4
après 90 secondes, parce qu'il lui faut plusieurs constantes de temps pour rejoindre la
valeur réelle. Les trois chiffres ensemble donnent une tendance : 3,17 contre 0,39 sur
quinze minutes dit que la charge monte.

```diagram
type: blocks
caption: Le load average compte les tâches qui tournent, celles qui attendent un CPU et celles bloquées en état D, sans les diviser par le nombre de CPU.
nodes:
  - {id: run, label: sur un CPU, sub: "état R, 2 tâches", at: [1, 1]}
  - {id: wait, label: file d'exécution, sub: "état R, 2 en attente", at: [1, 2]}
  - {id: d, label: sommeil ininterruptible, sub: "état D, E/S disque", at: [1, 3]}
  - {id: sum, label: nr_active, sub: "R + D, toutes les 5 s", at: [2, 2], style: accent}
  - {id: avg, label: "/proc/loadavg", sub: "moyennes 1, 5, 15 min", at: [3, 2]}
  - {id: idle, label: sommeil normal, sub: "état S, non compté", at: [3, 3], style: muted}
edges:
  - run -> sum
  - wait -> sum
  - d -> sum
  - sum -> avg: moyenne exponentielle
```

Linux compte aussi l'état `D`, parce qu'une tâche bloquée sur le disque représente une
demande de travail en suspens. Pose quatre lecteurs bloqués
sur un disque gelé : la charge grimpe à 3,68 alors que `top` affiche 0 % de temps
utilisateur et 95,2 % de `wa`, l'attente d'E/S. Une charge de 8 peut donc signifier un
CPU saturé, un disque ou un partage réseau NFS qui ne répond plus, ou un mélange des
deux.

La règle pratique tient en trois gestes. Divise la charge par `nproc` : au-dessus de 1
durablement, des tâches attendent. Compare les trois moyennes pour voir si le problème
naît ou s'éteint. Puis sépare `R` et `D` avec `vmstat 1`, colonnes `r` et `b`, ou avec la
pression CPU et E/S de `/proc/pressure`, décrite dans [[perf-attente-cpu]].

## Vérifie-le toi-même

Dans un clone jetable, lance quatre calculateurs sur deux CPU. Prédis la moyenne sur une
minute après 90 secondes : 2, 4, ou un peu moins de 4 ?

```bash
nproc
sudo systemd-run --unit lr09-cpu stress-ng --cpu 4 --timeout 150s
```

- `nproc` : affiche le nombre de CPU utilisables par le processus.
- `systemd-run --unit lr09-cpu` : lance la commande dans une unité transitoire nommée,
  dans son propre cgroup, pour la retrouver et l'arrêter facilement.
- `--cpu 4` : quatre processus qui calculent sans arrêt.
- `--timeout 150s` : stress-ng s'arrête seul après 150 secondes.

```console
2
Running as unit: lr09-cpu.service; invocation ID: 073941cb079e460f91900c3a3f67ed32
```

```bash
sleep 90; uptime; cat /proc/loadavg; ps -eo pid,stat,pcpu,comm | grep stress
```

- `sleep 90` : laisse la moyenne sur une minute monter.
- `cat /proc/loadavg` : le fichier brut d'où `uptime` tire ses chiffres.
- `ps -eo pid,stat,pcpu,comm` : `-e` prend tous les processus, `-o` choisit les colonnes PID, état, part de CPU et nom.

```console
 08:41:12 up 1 min,  1 user,  load average: 3.17, 1.09, 0.39
3.17 1.09 0.39 5/147 887
    875 SLs   0.0 stress-ng
    877 R    49.9 stress-ng-cpu
    878 R    49.9 stress-ng-cpu
    879 R    49.9 stress-ng-cpu
    880 R    49.9 stress-ng-cpu
```

Le quatrième champ, `5/147`, donne les tâches exécutables à cet instant sur le total des
tâches. Gèle maintenant un disque pour fabriquer des tâches en état `D`. Cette
manipulation passe par device-mapper, la couche du noyau qui empile des périphériques
blocs virtuels ; elle se fait en root, dans le clone seulement.

```bash
truncate -s 64M /srv/lr09/disque.img
LOOP=$(losetup -f --show /srv/lr09/disque.img)
echo "0 131072 linear $LOOP 0" | dmsetup create lr09-gel
dmsetup suspend lr09-gel
```

- `truncate -s 64M` : crée un fichier creux de 64 Mio.
- `losetup -f --show` : l'attache au premier périphérique boucle libre (`-f`) et affiche
  son nom (`--show`).
- `dmsetup create lr09-gel` : crée `/dev/mapper/lr09-gel`, qui renvoie les 131 072
  secteurs de 512 octets vers le périphérique boucle (table `linear`).
- `dmsetup suspend` : met le périphérique en pause ; toute E/S envoyée attend sa reprise.

```bash
for i in 1 2 3 4; do systemd-run --unit lr09-lit$i dd if=/dev/mapper/lr09-gel of=/dev/null bs=4k count=1 iflag=direct; done
ps -eo pid,stat,pcpu,wchan:20,comm | grep -E 'PID| dd$'
```

- `dd if=… of=/dev/null bs=4k count=1` : lit un bloc de 4 Kio du disque gelé.
- `iflag=direct` : contourne le cache de pages, pour que la lecture parte vraiment au disque.
- `-eo …,wchan:20,…` : tous les processus, avec la colonne `wchan`, la fonction du noyau où la tâche dort, sur 20 caractères.
- `grep -E 'PID| dd$'` : `-E` active l'alternative `|`, pour garder l'en-tête et les lignes des `dd` ; l'espace devant `dd` écarte `kthreadd`, dont le nom finit aussi par `dd`.
- `wchan` ne s'affiche que pour les processus qu'on a le droit de tracer : ici le shell est root, sinon la colonne montre `-`.

```console
    PID STAT %CPU WCHAN                COMMAND
    939 Ds    0.0 submit_bio_wait      dd
    941 Ds    0.0 submit_bio_wait      dd
    943 Ds    0.0 submit_bio_wait      dd
    945 Ds    0.0 submit_bio_wait      dd
```

Attends 80 secondes, le temps que la charge du calcul précédent s'éteigne presque, puis
relis la charge et l'en-tête de `top`.

```bash
uptime; top -b -n 1 | head -4
```

- `top -b` : mode lot, une sortie texte sans écran interactif.
- `-n 1` : une seule mesure, puis top s'arrête.
- `head -4` : garde les quatre premières lignes, l'en-tête résumé.

```console
 08:43:54 up 4 min,  1 user,  load average: 3.68, 2.14, 0.91
top - 08:43:54 up 4 min,  1 user,  load average: 3.68, 2.14, 0.91
Tasks: 144 total,   1 running, 143 sleeping,   0 stopped,   0 zombie
%Cpu(s):  0.0 us,  4.8 sy,  0.0 ni,  0.0 id, 95.2 wa,  0.0 hi,  0.0 si,  0.0 st
```

Aucun calcul, et pourtant une charge de 3,68. Le chiffre de `wa`, lui, varie d'un essai à l'autre : le noyau compte
l'attente d'E/S sur le CPU où chaque lecteur s'est endormi, et un CPU sans lecteur endormi
reste compté au repos. Un second essai a donné 47,6 % de `id` et 52,4 % de `wa`, pour une
charge de 3,70. Rends la main au disque avec
`dmsetup resume lr09-gel`, puis `dmsetup remove lr09-gel` et `losetup -D`.

## Idée reçue

« Une charge supérieure à 1 veut dire que la machine est surchargée. » Ce seuil ne vaut
que pour une machine à un seul CPU, parce que Linux ne divise pas la charge par le
nombre de CPU. Sur 2 vCPU, une charge de 1,5 laisse un quart de la capacité libre ; sur
64 cœurs, une charge de 20 est faible. Et même rapportée au nombre de CPU, elle ne dit pas
si l'attente porte sur le CPU ou sur le disque.

## Relances probables

- **Pourquoi trois chiffres ?** Pour lire une tendance : une charge sur une minute bien
  au-dessus de celle sur quinze dit que le problème commence, l'inverse qu'il se résorbe.
  Ce sont des moyennes exponentielles, donc une pointe de dix secondes laisse une trace
  pendant plusieurs minutes.
- **Une charge élevée et un CPU au repos, que cherches-tu ?** Des tâches en état `D` :
  `vmstat 1`, colonne `b`, puis `sudo ps -eo pid,stat,wchan:30,comm | grep ' D'` pour savoir
  où elles dorment, disque local, NFS ou verrou du noyau. [[perf-vmstat]] lit ces colonnes.
- **Le load average d'un conteneur est-il celui du conteneur ?** Non. Dans un namespace
  PID neuf, `/proc/loadavg` donne au labo les mêmes moyennes que l'hôte, `0.89 1.63 0.84`,
  et seul le dernier champ, le PID le plus récent, est traduit dans le namespace.

## Sources

- #link https://man7.org/linux/man-pages/man5/proc_loadavg.5.html#DESCRIPTION — proc_loadavg(5) : les trois premiers champs comptent les tâches en état R ou D, moyennées sur 1, 5 et 15 minutes ; le quatrième donne exécutables / existantes.
- #link https://man7.org/linux/man-pages/man1/uptime.1.html#DESCRIPTION — uptime(1) : les moyennes ne sont pas normalisées par le nombre de CPU ; une charge de 1 sature une machine à un CPU et laisse 75 % de repos sur quatre.
- #link https://man7.org/linux/man-pages/man5/proc_stat.5.html#DESCRIPTION — proc_stat(5), champ iowait : une tâche qui attend une E/S ne tourne sur aucun CPU, donc l'iowait de chaque CPU est difficile à calculer et la valeur n'est pas fiable.
- #link https://man7.org/linux/man-pages/man5/proc_pid_wchan.5.html#DESCRIPTION — proc_pid_wchan(5) : la fonction du noyau où le processus dort ; la lecture est soumise à un contrôle d'accès de type ptrace, d'où `-` pour les processus d'un autre utilisateur.
- #link https://github.com/torvalds/linux/blob/v6.12/kernel/sched/loadavg.c — kernel/sched/loadavg.c : moyenne exponentiellement amortie de nr_running + nr_uninterruptible, recalculée à chaque LOAD_FREQ.
- #link https://github.com/torvalds/linux/blob/v6.12/include/linux/sched/loadavg.h — loadavg.h : LOAD_FREQ vaut 5 secondes et EXP_1, EXP_5, EXP_15 sont les facteurs d'amortissement des trois moyennes.
