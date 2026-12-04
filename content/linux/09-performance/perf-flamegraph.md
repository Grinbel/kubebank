---
id: perf-perf-flamegraph
titre: "perf et les flame graphs : comment sais-tu où le CPU passe son temps ?"
niveau: 3
tags: [perf, profilage, flame-graph]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais passer de « ce processus prend 100 % de CPU » à « dans
cette fonction, appelée par celle-ci ». Il attend l'échantillonnage de `perf record`, la
lecture d'un flame graph et les obstacles concrets : symboles absents, piles cassées,
droits. Lire l'axe horizontal d'un flame graph comme le temps qui passe inquiète.

## Réponse en 30 secondes

perf échantillonne : à intervalle régulier, par exemple 99 fois par seconde, le noyau
interrompt le CPU et note la fonction en cours et toute sa pile d'appels. Une fonction
présente dans 30 % des échantillons a occupé environ 30 % du temps CPU. `perf record -F 99
-g` enregistre, `perf report` classe, `perf top` montre en direct. Un flame graph empile
ces piles : chaque rectangle est une fonction, sa largeur est la part des échantillons où
elle apparaît, et la fonction du dessus est celle qui tournait. L'axe horizontal est
trié par ordre alphabétique, ce n'est pas le temps. Il faut des symboles, des piles
reconstituables et le droit de profiler, que règle `perf_event_paranoid`.

## Comprendre

Dans un clone du labo, une boucle Bash compte jusqu'à un million. perf l'échantillonne à
99 Hz et recueille 206 échantillons. Deux classements disent deux choses différentes.

```console
    11.44%  [.] cfree                            -      -
     9.56%  [.] 0x0000000000175a9e               -      -
     5.96%  [.] malloc                           -      -
[…]
     3.05%  [.] execute_command_internal         -      -
```

```console
    99.74%     3.05%  [.] execute_command_internal           -      -
    99.74%     0.00%  [.] main                               -      -
    99.74%     0.00%  [.] parse_and_execute                  -      -
```

Le premier, `--no-children`, compte le temps propre : où le CPU était au moment de
l'échantillon. La libération et l'allocation de mémoire, `cfree` et `malloc`, arrivent en
tête : Bash alloue et libère des mots à chaque tour de boucle. Le second, `--children`,
compte le temps cumulé : `execute_command_internal` n'exécute que 3 % du temps lui-même,
mais il est présent dans 99,74 % des piles, parce qu'il appelle tout le reste. Le flame
graph réunit les deux vues.

```diagram
type: blocks
caption: Flame graph simplifié de la boucle Bash, d'après les 206 piles relevées ; la largeur est la part des échantillons, le haut est ce qui tournait, l'axe horizontal n'est pas le temps.
nodes:
  - {id: unk, label: "[unknown]", sub: "67 % : fonctions sans symbole", at: [1, 1], w: 2, style: muted}
  - {id: psc, label: print_simple_command, sub: "9 %", at: [3, 1]}
  - {id: spa, label: set_pipestatus_array, sub: "6 %", at: [4, 1]}
  - {id: eci, label: execute_command_internal, sub: "99,7 % des piles, 3 % en propre", at: [1, 2], w: 4, style: accent}
  - {id: pae, label: parse_and_execute, sub: "99,7 %", at: [1, 3], w: 4}
  - {id: main, label: "_start, main", sub: "base de toutes les piles", at: [1, 4], w: 4}
```

Lis-le de bas en haut : la base est le point d'entrée du programme, chaque étage est une
fonction appelée par celle du dessous, et un plateau large au sommet désigne la fonction
qui consomme. Cherche les rectangles larges en haut, pas les tours hautes et étroites.

Trois obstacles se voient dans cette sortie. D'abord les symboles : Bash est livré sans
table de symboles complète, donc ses fonctions internes s'affichent en adresses
`0x0000000000175a9e` ou `[unknown]`. Les paquets de symboles de débogage de Debian,
nommés `-dbgsym`, les restituent. Ensuite les piles : sans pointeur de cadre, l'option par
défaut `-g`, qui suit ces pointeurs, rend des piles cassées ; `--call-graph dwarf` les
reconstruit à partir des informations de déroulement du binaire, au prix d'une copie de
la pile à chaque échantillon. Enfin les droits : sur le labo Debian, `perf_event_paranoid`
vaut 3, et un utilisateur sans la capacité `CAP_PERFMON` ne peut rien mesurer du tout.

La fréquence de 99 Hz, plutôt que 100, évite d'échantillonner au même rythme qu'une
activité périodique du système. Dans une VM, perf utilise le PMU, l'unité de comptage
matériel du processeur, si l'hyperviseur l'expose : c'est le cas au labo, qui annonce
`AMD PMU driver` au démarrage. Sinon, l'événement logiciel `-e cpu-clock` donne le même
échantillonnage par minuterie.

## Vérifie-le toi-même

Enregistre la boucle dans un clone, en root. Prédis la fonction en tête du temps propre.

```bash
sudo perf record -F 99 --call-graph dwarf -o /srv/lr09/perf.data -- bash -c 'i=0; while [ $i -lt 1000000 ]; do i=$((i+1)); done'
```

- `-F 99` : 99 échantillons par seconde et par CPU.
- `--call-graph dwarf` : enregistre la pile d'appels en la déroulant avec les informations DWARF du binaire.
- `-o /srv/lr09/perf.data` : fichier de sortie.
- `--` : sépare les options de perf de la commande à profiler.
- `bash -c '…'` : la commande profilée, une boucle Bash ; `-c` lit le programme dans l'argument, et `[ $i -lt 1000000 ]` teste « inférieur à » (`-lt`).

```console
[ perf record: Woken up 7 times to write data ]
[ perf record: Captured and wrote 1.674 MB /srv/lr09/perf.data (206 samples) ]
```

```bash
sudo perf report -i /srv/lr09/perf.data --stdio --no-children --sort symbol -g none
```

- `-i` : fichier à lire ; `--stdio` : sortie texte au lieu de l'interface interactive.
- `--no-children` : temps propre de chaque fonction ; `--children` donne le temps cumulé.
- `--sort symbol` : regroupe par fonction ; `-g none` : n'affiche pas les piles.

La sortie est le premier tableau de la section précédente. Pour un vrai flame graph, les
piles se replient une par ligne, la forme que lisent les outils de dessin.

```bash
sudo perf script -i /srv/lr09/perf.data -F ip,sym | awk '/^$/ { if (n) { s=st[n]; for (i=n-1;i>=1;i--) s=s";"st[i]; c[s]++ } n=0; next } { $1=""; sub(/^ /,""); sub(/\+0x.*/,""); n++; st[n]=$0 } END { for (k in c) print c[k], k }' | sort -rn | head -2
```

- `perf script -F ip,sym` : imprime chaque échantillon, une ligne par cadre de pile, avec l'adresse et le symbole.
- `awk` : renverse chaque pile, de la base vers le sommet, joint les cadres par `;` et compte les piles identiques.
- `sort -rn` : trie par nombre décroissant (`-n` numérique, `-r` inversé).

```console
14 _start;__libc_start_main;[unknown];main;[unknown];parse_and_execute;execute_command_internal;[unknown];execute_command_internal;[unknown];execute_command;execute_command_internal;[unknown];[unknown]
12 _start;__libc_start_main;[unknown];main;[unknown];parse_and_execute;execute_command_internal;[unknown];execute_command_internal;[unknown];execute_command;execute_command_internal;print_simple_command;[unknown];[unknown]
```

Vérifie enfin les droits d'un utilisateur ordinaire.

```bash
perf stat -e cpu-clock true
```

- `perf stat` : compte des événements pendant la commande ; `-e cpu-clock` : l'horloge logicielle du CPU.

```console
Error:
Access to performance monitoring and observability operations is limited.
[…]
perf_event_paranoid setting is 3:
  -1: Allow use of (almost) all events by all users
[…]
>= 2: Disallow kernel profiling
```

Efface ensuite `/srv/lr09/perf.data`.

## Idée reçue

« Dans un flame graph, ce qui est à gauche s'est passé en premier. » L'axe horizontal
range les fonctions par ordre alphabétique pour fusionner les piles identiques ; il ne
porte aucune information de temps. Seule la largeur compte. Une représentation où l'axe
est le temps existe, le flame chart des outils de navigateur, mais c'en est une autre.

## Relances probables

- **Quel surcoût en production ?** À 99 Hz, l'interruption elle-même pèse peu ; ce qui
  coûte est l'écriture de `perf.data`, surtout avec `dwarf`, qui copie 8 Kio de pile par
  échantillon : 1,7 Mo ici pour 206 échantillons. L'outil `profile` de BCC agrège les piles
  dans le noyau, voir [[perf-ebpf]].
- **perf voit-il le temps où le programme attend ?** Non, l'échantillonnage sur le CPU ne
  voit que ce qui tourne. Un service lent parce qu'il attend un disque ou un verrou
  n'apparaît presque pas ; il faut une analyse hors CPU, voir [[perf-on-off-cpu]].
- **Et si tu ne sais pas quel processus consomme ?** `perf record -F 99 -a -g -- sleep
  30` échantillonne tous les CPU pendant 30 secondes, noyau compris, et `perf top` montre
  les fonctions les plus chaudes de toute la machine en direct.

## Sources

- #link https://man7.org/linux/man-pages/man1/perf-record.1.html#OPTIONS — perf-record(1) : -F, -g, --call-graph (fp par défaut, dwarf quand les binaires sont compilés sans pointeur de cadre, copie de 8192 octets de pile par échantillon), -e, -o.
- #link https://www.brendangregg.com/flamegraphs.html — Flame Graphs : l'axe x est la population des piles triée par ordre alphabétique, pas le temps ; la largeur d'un cadre est sa fréquence dans les piles ; le bord supérieur est ce qui tourne.
- #link https://www.brendangregg.com/perf.html — perf Examples : 99 Hz plutôt que 100 pour éviter d'échantillonner au pas d'une activité périodique.
- #link https://docs.kernel.org/admin-guide/perf-security.html#perf-events-access-control — Perf events and tool security : perf_event_paranoid et les capacités CAP_PERFMON, CAP_SYS_ADMIN qui ouvrent l'accès.
- #link https://www.brendangregg.com/FlameGraphs/cpuflamegraphs.html — CPU Flame Graphs : perf record -F 99 -a -g sur tous les CPU, coût de l'écriture de perf.data, et l'outil eBPF profile qui agrège les piles dans le noyau avec un surcoût moindre.
- #link https://wiki.debian.org/HowToGetABacktrace — Debian, HowToGetABacktrace : les paquets -dbgsym du dépôt debian-debug fournissent les symboles de débogage.
