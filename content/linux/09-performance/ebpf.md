---
id: perf-ebpf
titre: "Qu'apportent bpftrace et les outils eBPF par rapport à strace et perf ?"
niveau: 4
tags: [ebpf, bpftrace, tracage, latence]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu comprends pourquoi eBPF a changé l'observation en production :
du code exécuté dans le noyau, vérifié avant chargement, qui agrège sur place au lieu de
tout remonter. Il attend une ligne bpftrace concrète, un histogramme de latence, et les
limites : root, BTF, version du noyau. Présenter eBPF comme « un strace plus moderne »
sans parler du surcoût ni de l'agrégation inquiète.

## Réponse en 30 secondes

eBPF permet de charger de petits programmes dans le noyau et de les attacher à des points
d'observation : tracepoints, entrées de fonctions du noyau, appels système, événements
perf. Le noyau vérifie chaque programme avant de l'accepter, puis l'exécute à chaque
passage, sans arrêter le processus observé. Surtout, le programme agrège dans le noyau,
dans des tables appelées maps : un compteur ou un histogramme de latence, et seul le
résultat remonte. bpftrace offre un langage d'une ligne pour cela. Au labo, compter
400 000 appels système d'un `dd` coûte de 20 à 75 % de temps en plus, contre un facteur 58 sous
strace. Il faut être root et un noyau avec BTF pour lire ses structures.

## Comprendre

Dans un clone du labo, cette ligne affiche chaque fichier qu'ouvre un programme nommé
`cat`, pendant que tu lances `cat /etc/hostname` dans un autre terminal.

```console
Attaching 1 probe...
2507 cat /etc/ld.so.cache
2507 cat /lib/x86_64-linux-gnu/libc.so.6
2507 cat /usr/lib/locale/locale-archive
[…]
2507 cat /etc/hostname
```

La sonde `tracepoint:syscalls:sys_enter_openat` est un point d'observation stable que le
noyau déclenche à l'entrée de chaque `openat`. Le filtre `/comm == "cat"/` s'évalue dans
le noyau : les autres processus ne paient qu'un test. Jusque-là, rien que strace ne
sache faire. La différence apparaît quand on agrège.

Pour trouver la bonne sonde, `bpftrace -l` liste les points disponibles avec un motif.
Au labo, `bpftrace -l 'tracepoint:syscalls:sys_enter_openat*'` renvoie deux sondes,
`sys_enter_openat` et `sys_enter_openat2`, les deux variantes de l'appel : un programme
qui n'en surveille qu'une rate les ouvertures faites par l'autre. `bpftrace --info`
indique de son côté ce que le noyau permet, ici `btf: yes`.

```diagram
type: blocks
caption: bpftrace compile le script en programme eBPF, le noyau le vérifie puis l'exécute à chaque événement ; l'histogramme se remplit dans une map du noyau et seul le résultat remonte.
nodes:
  - {id: bt, label: bpftrace, sub: "script → bytecode eBPF", at: [1, 1], style: ext}
  - {id: ver, label: vérificateur, sub: "refuse un programme dangereux", at: [2, 1]}
  - {id: tp, label: "tracepoint block_rq_*", sub: "à chaque requête disque", at: [3, 1]}
  - {id: prog, label: programme eBPF, sub: "calcule la latence", at: [3, 2], style: accent}
  - {id: map, label: map hist, sub: "agrégée dans le noyau", at: [2, 2], style: store}
  - {id: out, label: "@usecs", sub: "affiché à la fin", at: [1, 2], style: ext}
groups:
  - {label: noyau, from: [2, 1], to: [3, 2]}
edges:
  - bt -> ver: chargement
  - ver -> tp: attache
  - tp -> prog: déclenche
  - prog -> map: hist()
  - map -> out: lecture
```

Ce second programme mesure la latence de chaque requête disque. À l'émission d'une
requête, il note l'heure dans une map indexée par périphérique et secteur ; à sa
complétion, il calcule l'écart et l'ajoute à un histogramme. Pendant qu'un `dd` écrit
20 000 blocs, aucune ligne ne remonte. À la fin, bpftrace lit la map.

```console
@usecs:
[16, 32)            5492 |@@@@@@@@@@@@@@@@@@@@                                |
[32, 64)           13923 |@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@|
[64, 128)            489 |@                                                   |
[…]
[4K, 8K)               1 |                                                    |
```

L'histogramme montre ce qu'une moyenne cache : la plupart des requêtes prennent entre 16
et 64 microsecondes, mais de rares requêtes, une ou deux sur 20 000, dépassent la
milliseconde. `iostat` n'aurait affiché
qu'une moyenne, comme les 0,04 ms de `w_await` relevées dans [[perf-iostat]], sans rien
de ces cas lents.

Les limites sont concrètes. bpftrace refuse de tourner sans root : `ERROR: bpftrace
currently only supports running as the root user`, relevé au labo sous `alice`. Lire
les structures du noyau demande BTF, le format qui décrit ses types, présent ici dans
`/sys/kernel/btf/vmlinux`. Les sondes sur fonctions internes, `kprobe` et `fentry`,
changent avec la version du noyau, alors que les tracepoints sont une interface stable.
Enfin, le vérificateur refuse les programmes qu'il ne peut pas prouver sûrs, ce qui
limite les boucles et la taille des programmes.

## Vérifie-le toi-même

Mesure le surcoût d'un comptage de tous les appels système d'un `dd`. Prédis-le, sachant
que strace multiplie la durée par 58 sur cette même commande, voir [[perf-strace]].

```bash
time dd if=/dev/zero of=/dev/null bs=1 count=200000
```

- `time` : mesure la durée de la commande.
- `bs=1 count=200000` : 200 000 lectures et écritures d'un octet, soit 400 000 appels système.

```console
real	0m0.158s
```

Dans un autre terminal, lance le compteur, puis relance le `dd`.

```bash
sudo bpftrace -e 'tracepoint:raw_syscalls:sys_enter /comm == "dd"/ { @appels = count(); }'
```

- `-e` : le programme est donné en argument.
- `tracepoint:raw_syscalls:sys_enter` : la sonde déclenchée à l'entrée de tout appel système.
- `/comm == "dd"/` : filtre évalué dans le noyau, sur le nom du processus.
- `@appels = count()` : une map qui compte les passages.

```console
Attaching 1 probe...
```

```console
real	0m0.263s
```

Arrête bpftrace avec `Ctrl-C` : il affiche la map.

```console
@appels: 400122
```

Les 400 122 appels ont été comptés pour une centaine de millisecondes de plus, parce que
le processus n'a jamais été arrêté. Le surcoût varie d'un essai à l'autre : sur six
mesures au labo, le `dd` compté a pris de 0,19 à 0,27 s, soit de 20 à 75 % de plus.
Mesure ensuite la latence disque avec l'histogramme, pendant une écriture
directe.

```bash
sudo bpftrace -e 'tracepoint:block:block_rq_issue { @debut[args.dev, args.sector] = nsecs; } tracepoint:block:block_rq_complete /@debut[args.dev, args.sector]/ { @usecs = hist((nsecs - @debut[args.dev, args.sector]) / 1000); delete(@debut[args.dev, args.sector]); } END { clear(@debut); }'
```

- `@debut[args.dev, args.sector] = nsecs` : note l'heure en nanosecondes, par disque et secteur.
- `hist(…)` : ajoute la valeur à un histogramme en puissances de deux.
- `delete`, `clear` : retirent les entrées devenues inutiles, pour ne pas les afficher à la fin.

La sortie est l'histogramme de la section précédente.

## Idée reçue

« eBPF n'a aucun surcoût. » Chaque sonde exécute un programme à chaque événement : sur un
appel système très fréquent, cela se mesure, de 20 à 75 % au labo sur une commande qui ne fait
que des appels système. Le gain vient de l'absence d'arrêt du processus et de
l'agrégation dans le noyau, pas d'une gratuité. Imprimer une ligne par événement, comme
le premier exemple, fait remonter chaque événement vers l'espace utilisateur et perd
l'avantage de l'agrégation.

## Relances probables

- **Qu'est-ce qui empêche un programme eBPF de planter le noyau ?** Le vérificateur
  simule chaque chemin du programme avant de l'accepter : accès mémoire contrôlés,
  terminaison garantie, appels limités aux fonctions autorisées.
- **Tracepoint ou kprobe ?** Le tracepoint est un point posé par les développeurs du
  noyau, avec des arguments stables. Le kprobe s'attache à n'importe quelle fonction, mais
  il casse quand la fonction change de nom ou d'arguments d'une version à l'autre.
- **bpftrace dans un conteneur ?** Il agit sur tout le noyau et demande root sur l'hôte ;
  dans Kubernetes, il tourne sur le nœud, dans un Pod privilégié ou par `kubectl debug
  node`, voir [[dbg-kubectl-debug]].

## Ce qui distingue une réponse senior

Un senior choisit l'outil au coût : un compteur de `/proc` d'abord, un histogramme eBPF
quand la moyenne ne suffit plus, strace seulement sur une commande qu'il lance lui-même
ou sur un processus qu'il peut ralentir. Il sait qu'un histogramme montre la queue de
distribution, les quelques requêtes lentes qui font les plaintes, là où `iostat` donne une
moyenne. Il vérifie avant l'incident que ses noyaux ont BTF et que les outils sont
installés sur l'image des nœuds, parce qu'en pleine panne on n'installe pas un
compilateur. Et il préfère les tracepoints aux kprobes dans tout ce qui doit survivre
à une mise à jour du noyau.

## Sources

- #link https://github.com/bpftrace/bpftrace/blob/v0.23.2/man/adoc/bpftrace.adoc — bpftrace(8), version 0.23.2 : compilation en bytecode eBPF, sondes tracepoint, kprobe, fentry, maps, fonctions count() et hist(), utilisation de BTF pour les structures du noyau ; les tracepoints offrent une interface plus stable que les kprobes, qui dépendent de l'existence d'une fonction du noyau.
- #link https://docs.kernel.org/bpf/verifier.html#ebpf-verifier — eBPF verifier : la sûreté d'un programme est établie avant chargement, par un contrôle du graphe puis une simulation de tous les chemins.
- #link https://docs.kernel.org/bpf/btf.html — BPF Type Format : le format de métadonnées qui décrit les types du noyau.
- #link https://docs.kernel.org/trace/tracepoints.html — Tracepoints : points d'instrumentation statiques placés dans le code du noyau.
