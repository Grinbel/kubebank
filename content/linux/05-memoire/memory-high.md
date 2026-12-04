---
id: mem-memory-high
titre: "memory.high ou memory.max : ralentir ou tuer ?"
niveau: 3
tags: [memoire, cgroup, memory-high, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les deux seuils mémoire d'un cgroup v2 et ce qui se passe à
chacun. Il attend que `memory.high` bride sans jamais tuer, que `memory.max` déclenche
l'OOM, et que tu saches reconnaître un processus bridé. Présenter `memory.high` comme une
« limite douce qui tue plus tard » est la réponse qui inquiète.

## Réponse en 30 secondes

Un cgroup v2 a deux seuils. `memory.max` est la limite dure : si l'usage l'atteint et que la
récupération échoue, l'OOM killer tue un processus du cgroup. `memory.high` est un seuil de
bridage : au-delà, chaque allocation oblige le processus à récupérer lui-même de la mémoire
et, s'il n'y parvient pas, le noyau le met en pause, de plus en plus longtemps. Il ne
déclenche jamais l'OOM killer et peut même être dépassé. Le processus devient lent, en état
D, et le compteur `high` de `memory.events` grimpe. systemd les expose sous les noms
`MemoryHigh=` et `MemoryMax=`.

## Comprendre

Dans la VM de labo, un script Python alloue de la mémoire par pas de 10 Mio et affiche, à
chaque pas, le temps écoulé et le `memory.current` de son cgroup. Il tourne dans un scope
systemd avec `MemoryHigh=100M`, sans `memory.max` et sans swap.

```console
  10 Mio alloues  t=  0.00 s  memory.current=13 Mio
[…]
  90 Mio alloues  t=  0.02 s  memory.current=93 Mio
 100 Mio alloues  t=  4.21 s  memory.current=103 Mio
 110 Mio alloues  t= 24.57 s  memory.current=113 Mio
 120 Mio alloues  t= 97.24 s  memory.current=124 Mio
 130 Mio alloues  t=304.89 s  memory.current=134 Mio
```

Jusqu'à 90 Mio, tout prend deux centièmes de seconde. Au passage de 100 Mio, il faut quatre
secondes ; chaque pas suivant coûte de plus en plus, et le dixième de plus prend plus de
trois minutes. Le processus n'est jamais tué : il dépasse le seuil, 134 Mio contre 100, mais
à une allure qui le rend inutilisable. Pendant ce temps, l'état du processus et les
compteurs du cgroup disent tout.

```console
    PID STAT WCHAN                              RSS COMMAND
   7899 D    -                                143800 python3
[<0>] mem_cgroup_handle_over_high+0x2d1/0x330
[<0>] irqentry_exit_to_user_mode+0x152/0x1a0
[<0>] asm_exc_page_fault+0x26/0x30
```

Le processus est en état D, en sommeil non interruptible, et sa pile noyau montre
`mem_cgroup_handle_over_high` : au retour d'un défaut de page, le noyau lui impose une pause
parce que son cgroup dépasse `memory.high`. Le `memory.events` du scope affiche `high 4982`,
le nombre de bridages, et `oom 0`. La pression mémoire du cgroup, `memory.pressure`, indique
que pendant 72 % des dix dernières secondes ses tâches attendaient la mémoire.

```diagram
type: blocks
caption: Deux seuils, deux réponses ; au-delà de memory.high le processus est mis en pause, seul memory.max mène à l'OOM killer.
nodes:
  - {id: proc, label: python3, sub: "alloue 10 Mio par pas", at: [1, 2], style: ext}
  - {id: sous, label: sous memory.high, sub: "90 Mio en 0,02 s", at: [2, 1]}
  - {id: high, label: memory.high 100 Mio, sub: "récupération, pause, état D", at: [2, 2], style: accent}
  - {id: max, label: memory.max, sub: "vaut « max », sans limite", at: [2, 3]}
  - {id: lent, label: 130 Mio à 305 s, sub: "lent, jamais tué", at: [3, 2]}
  - {id: oom, label: OOM killer, sub: "seulement à memory.max", at: [3, 3]}
edges:
  - proc -> sous
  - proc -> high
  - high => lent: bridage
  - max --> oom
```

Le mécanisme suit la documentation des cgroups v2. Au-delà de `memory.high`, les processus
du cgroup sont bridés et soumis à une forte pression de récupération. Le noyau tente d'abord
de libérer des pages du cgroup lui-même : du cache de fichiers, ou des pages anonymes vers
le swap. Ici il n'y a ni cache à jeter ni swap, donc rien ne se récupère, et le noyau
allonge les pauses. La documentation dit que le dépassement de `memory.high` ne déclenche
jamais l'OOM killer et que la limite peut être franchie dans les cas extrêmes, ce que montre
le dernier pas.

Les deux seuils servent à des choses différentes. `memory.high` est conçu pour un agent qui
surveille le cgroup et décide quoi faire : lui donner plus, ou l'arrêter proprement. Seul,
sans agent, il peut transformer un service qui fuit en service figé, ce qui est souvent pire
qu'un redémarrage. On le place donc un peu sous `memory.max` : le service ralentit, l'alerte
part, et la limite dure reste le filet. Côté Kubernetes, la limite mémoire d'un conteneur
devient son `memory.max`, voir [[res-throttling-oom]].

## Vérifie-le toi-même

Crée le script qui monte par pas de 10 Mio et lit le `memory.current` de son propre cgroup.

```bash
cat > /srv/lr05/monte.py <<'EOF'
import time
cg = "/sys/fs/cgroup" + open("/proc/self/cgroup").read().split("::")[1].strip()
blocs, t0 = [], time.monotonic()
for i in range(1, 16):
    b = bytearray(10 * 1024 * 1024)
    for j in range(0, len(b), 4096):
        b[j] = 1
    blocs.append(b)
    cur = int(open(cg + "/memory.current").read()) // 2**20
    print(f"{i*10:4d} Mio alloues  t={time.monotonic()-t0:6.2f} s  memory.current={cur} Mio", flush=True)
EOF
```

- `/proc/self/cgroup` : donne le chemin du cgroup du processus, après `0::` en cgroup v2.

Prédis le temps du pas à 110 Mio, puis lance le script dans un scope plafonné par
`memory.high`. Il ne finira pas : laisse-le tourner pendant que tu observes depuis un second
terminal.

```bash
sudo systemd-run --scope --unit lr05-high2 -p MemoryHigh=100M -p MemorySwapMax=0 python3 /srv/lr05/monte.py
```

- `systemd-run --scope --unit lr05-high2` : lance la commande au premier plan dans un scope
  nommé, donc dans son propre cgroup.
- `-p MemoryHigh=100M` : écrit `memory.high` ; `-p MemorySwapMax=0` : interdit le swap.

Dans le second terminal, lis les seuils, les compteurs et l'état du processus.

```bash
d=/sys/fs/cgroup/system.slice/lr05-high2.scope; cat $d/memory.high $d/memory.current; cat $d/memory.events; cat $d/memory.pressure; ps -o pid,stat,wchan:32,rss,comm $(cat $d/cgroup.procs); sudo cat /proc/$(cat $d/cgroup.procs)/stack
```

- `cgroup.procs` : la liste des PID du cgroup.
- `ps -o pid,stat,wchan:32,rss,comm` : choisit les colonnes, dont l'état et la fonction
  noyau où le processus dort, sur 32 caractères.
- `/proc/PID/stack` : la pile noyau du processus, lisible par root seulement.

```console
104857600
140812288
low 0
high 4982
max 0
oom 0
oom_kill 0
oom_group_kill 0
some avg10=72.34 avg60=73.25 avg300=51.65 total=306235230
full avg10=72.34 avg60=73.25 avg300=51.65 total=306235230
```

La suite de la sortie est l'état D et la pile de « Comprendre ». Arrête le scope.

```bash
sudo systemctl stop lr05-high2.scope
```

- `systemctl stop` : arrête l'unité, ce qui tue les processus du scope.

## Idée reçue

« `memory.high`, c'est une limite douce : on peut la dépasser un moment, puis le noyau
tue. » Le noyau ne tue jamais à cause de `memory.high`. Le processus peut rester des heures
juste au-dessus, presque immobile, sans aucune trace dans le journal du noyau. Seuls
`memory.events`, la pression mémoire et l'état D des processus le révèlent.

## Relances probables

- **Comment repérer un service bridé sans connaître sa configuration ?** Le compteur `high`
  de `memory.events` qui augmente, et `memory.pressure` élevé, voir [[mem-psi]].
- **Que se passe-t-il avec du swap ?** Le noyau envoie au swap les pages anonymes du cgroup
  au lieu de le mettre en pause ; le service ralentit moins, mais il échange, voir
  [[mem-swap]].
- **Et si on fixe `memory.high` égal à `memory.max` ?** Le bridage n'a plus de marge : la
  limite dure arrive en même temps, et l'OOM tranche, voir [[mem-oom-cgroup]].

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.high` : au-delà, les processus sont bridés et soumis à une forte récupération ; jamais d'OOM killer, limite franchissable dans les cas extrêmes, destinée à un agent extérieur ; `memory.events` : `high` compte les bridages.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#usage-guidelines — Control Group v2, « Usage Guidelines » : `memory.high` comme mécanisme principal de contrôle, un agent de gestion surveille et agit.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html#MemoryHigh=bytes — systemd.resource-control(5), `MemoryHigh=` : écrit `memory.high`, limite de bridage.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html#MemorySwapMax=bytes — systemd.resource-control(5), `MemorySwapMax=` : écrit `memory.swap.max`.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1), codes d'état : D, sommeil non interruptible.
- #link https://docs.kernel.org/accounting/psi.html#cgroup2-interface — PSI, « Cgroup2 interface » : `memory.pressure` donne la pression propre au cgroup.
