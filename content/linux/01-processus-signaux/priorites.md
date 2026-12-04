---
id: proc-priorites
titre: "nice, renice, chrt, ionice : que règlent-ils vraiment ?"
niveau: 3
tags: [ordonnancement, nice, temps-reel, eevdf]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais que `nice` ne ralentit rien sur une machine au repos : il
répartit le CPU seulement quand il est disputé. Il attend l'échelle de -20 à 19, l'effet
relatif d'un cran, la différence avec les politiques temps réel de `chrt`, et la
condition qui rend `ionice` utile. Croire qu'un `nice 19` protège une production d'un
traitement lourd sans condition inquiète.

## Réponse en 30 secondes

`nice` et `renice` règlent la valeur de nice, de -20 à 19, qui fixe le poids d'une tâche
sous l'ordonnanceur équitable, EEVDF depuis le noyau 6.6. Ce poids ne compte que quand
plusieurs tâches veulent le même CPU : chaque cran rend une tâche environ 1,25 fois moins
favorisée que la voisine. Un utilisateur peut augmenter son nice, pas le rebaisser. `chrt`
change de politique : `SCHED_FIFO` ou `SCHED_RR`, temps réel, passent devant toutes les
tâches normales, quel que soit leur nice, et demandent des privilèges. `ionice` règle la
priorité des entrées-sorties, mais seulement si l'ordonnanceur d'E/S du disque en tient
compte ; sur la VM, le disque n'en a pas.

## Comprendre

Dans la VM, alice épingle deux boucles de calcul `stress-ng` sur le même CPU, le numéro 1,
l'une avec nice 0, l'autre avec nice 10. `pidstat` mesure leur part pendant cinq secondes.

```console
08:45:31      UID       PID    %usr %system  %guest   %wait    %CPU   CPU  Command
08:45:36     1001      9120   90.22    0.00    0.00    9.78   90.22     1  stress-ng-cpu
08:45:36     1001      9121    9.78    0.00    0.00   90.62    9.78     1  stress-ng-cpu
```

La tâche à nice 0 obtient 90,22 % du CPU, celle à nice 10 obtient 9,78 %. La colonne
`%wait` dit le reste : chacune passe le temps qu'elle n'obtient pas à attendre son tour
dans la file. Le rapport vaut 9,2, proche de 1,25 puissance 10, soit 9,3, ce que prévoit la
règle d'un facteur 1,25 par cran de nice.

```diagram
type: blocks
caption: Sur un CPU disputé, la valeur de nice fixe le partage ; seule sur le CPU, la boucle à nice 10 en obtient 99,8 %.
nodes:
  - {id: a, label: stress-ng 9120, sub: "nice 0", at: [1, 1]}
  - {id: b, label: stress-ng 9121, sub: "nice 10", at: [1, 2]}
  - {id: sched, label: ordonnanceur EEVDF, sub: "poids relatifs", at: [2, 1], style: accent}
  - {id: cpu, label: CPU 1, sub: "taskset -c 1", at: [3, 1], style: store}
  - {id: pa, label: "90,22 %", sub: "pour 9120", at: [4, 1]}
  - {id: pb, label: "9,78 %", sub: "pour 9121", at: [4, 2]}
edges:
  - a -> sched
  - b -> sched
  - sched -> cpu
  - cpu -> pa
  - cpu -> pb
```

Le mécanisme est un partage proportionnel. L'ordonnanceur suit le temps de CPU reçu par
chaque tâche, pondéré par son poids : une tâche lourde voit son compteur avancer lentement,
donc elle reste longtemps éligible. EEVDF, pour Earliest Eligible Virtual Deadline First,
remplace CFS depuis le noyau 6.6 ; il garde ce principe de partage et calcule en plus une
échéance virtuelle, qui sert plus vite les tâches sensibles à la latence. Relancée seule sur le CPU 1, la
même boucle à nice 10 obtient 99,80 % : nice ne bride jamais, il départage.

Deux limites changent ce calcul. La première vient des groupes : le partage se fait d'abord
entre groupes de tâches, cgroups CPU ou autogroups de session, puis à l'intérieur de chaque
groupe. Un `nice 19` dans une session ne cède donc pas forcément le CPU à une autre session.
Dans l'expérience, les deux boucles viennent du même shell et sont comparées entre elles.
La seconde vient des droits : alice peut passer un processus de 0 à 5, mais le retour à 0
est refusé, parce que la limite `RLIMIT_NICE` d'un utilisateur ordinaire interdit de
remonter sa priorité.

`chrt` sort de ce partage. Une tâche en `SCHED_FIFO` ou `SCHED_RR`, avec une priorité de 1 à
99, passe devant toute tâche normale prête, quel que soit son nice. Une boucle infinie en
temps réel pourrait affamer la machine ; le noyau réserve donc par défaut 5 % du temps aux
tâches normales : `sched_rt_runtime_us` vaut 950000 sur une période de 1000000 dans la VM.
Pour alice, `chrt -f -p 10` est refusé.

`ionice` règle une classe et une priorité d'E/S. Son effet dépend de l'ordonnanceur d'E/S
du disque. Sur la VM, `/sys/block/vda/queue/scheduler` affiche `[none]` : les requêtes
partent dans l'ordre, et `ionice -c 3` n'y change rien. Il faut un ordonnanceur qui gère
les priorités, comme BFQ.

## Vérifie-le toi-même

Prédis la part de chaque boucle sur le CPU 1, puis refais l'essai sans `taskset`.

```bash
taskset -c 1 stress-ng --cpu 1 --timeout 12s --quiet &
taskset -c 1 nice -n 10 stress-ng --cpu 1 --timeout 12s --quiet &
sleep 2
pidstat -u -C stress-ng-cpu 5 1
```

- `taskset -c 1` : épingle le processus sur le CPU numéro 1.
- `stress-ng --cpu 1` : une boucle de calcul ; `--timeout 12s` l'arrête après 12 s ;
  `--quiet` supprime ses messages.
- `nice -n 10` : lance la commande avec la valeur de nice 10.
- `pidstat -u` : rapport d'utilisation du CPU par tâche ; `-C stress-ng-cpu` ne garde que
  les tâches de ce nom ; `5 1` : un relevé de cinq secondes.

La sortie est celle de la section précédente. Teste ensuite les droits.

```bash
sleep 30 &
renice -n 5 -p $!
renice -n 0 -p $!
chrt -f -p 10 $!
cat /sys/block/vda/queue/scheduler
```

- `renice -n 5 -p` : change la valeur de nice d'un processus existant.
- `chrt -f -p 10` : demande la politique `SCHED_FIFO` avec la priorité 10 pour ce PID.
- `/sys/block/vda/queue/scheduler` : liste les ordonnanceurs d'E/S du disque, l'actif
  entre crochets.

```console
19610 (process ID) old priority 0, new priority 5
renice: failed to set priority for 19610 (process ID): Permission denied
chrt: failed to set pid 19610's policy: Operation not permitted
[none]
```

## Idée reçue

« Un processus en `nice 19` ne gêne plus personne. » Il obtient très peu de CPU quand le
CPU est disputé, mais il garde toute sa mémoire, ses E/S et son cache. Un `nice 19` qui
lit tout un disque ralentit autant la production qu'avant si l'ordonnanceur d'E/S ignore
les priorités. Pour un vrai bridage, on passe par les cgroups : `CPUQuota=` plafonne le CPU,
`IOReadBandwidthMax=` le débit de lecture d'un disque.

## Relances probables

- **Quelle différence entre nice et une limite CPU de cgroup ?** Nice et `cpu.weight`
  répartissent sans jamais brider ; `cpu.max` impose un plafond même sur une machine
  inoccupée, d'où le bridage décrit dans [[res-throttling-oom]].
- **Que montre la colonne PRI de `ps` ?** Une priorité dérivée, qui baisse quand le nice
  monte : 19 pour nice 0 et 9 pour nice 10 dans la VM.
- **Pourquoi `SCHED_FIFO` est-il dangereux ?** Une tâche temps réel qui boucle prend tout
  son CPU, sauf la réserve de `sched_rt_runtime_us`, et peut bloquer les threads noyau de
  ce CPU.

## Sources

- #link https://man7.org/linux/man-pages/man7/sched.7.html#DESCRIPTION — sched(7) : nice de -20 à 19, facteur 1,25 par cran, effet seulement sur SCHED_OTHER et SCHED_BATCH, politiques temps réel de priorité 1 à 99, autogroups et ordonnancement par groupes, `sched_rt_runtime_us`.
- #link https://docs.kernel.org/scheduler/sched-eevdf.html#eevdf-scheduler — EEVDF Scheduler : le noyau passe de CFS à EEVDF à partir de la version 6.6, avec le même objectif de partage équitable ; la tâche éligible à l'échéance virtuelle la plus proche passe en premier, ce qui favorise les tâches sensibles à la latence.
- #link https://man7.org/linux/man-pages/man2/setrlimit.2.html#DESCRIPTION — setrlimit(2), RLIMIT_NICE : plafond au-delà duquel un processus non privilégié ne peut pas remonter sa priorité.
- #link https://man7.org/linux/man-pages/man2/ioprio_set.2.html#NOTES — ioprio_set(2), NOTES : les priorités d'E/S n'ont d'effet qu'avec un ordonnanceur d'E/S qui les gère.
- #link https://docs.kernel.org/block/bfq-iosched.html — BFQ : ordonnanceur d'E/S qui applique les classes et priorités d'E/S des processus.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#CPUQuota= — systemd.resource-control(5), v257 : `CPUQuota=` plafonne le temps CPU d'une unité, et `IOReadBandwidthMax=` son débit de lecture sur un périphérique donné.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu — cgroup-v2, contrôleur CPU : `cpu.weight` répartit proportionnellement, `cpu.max` impose un plafond de bande passante.
