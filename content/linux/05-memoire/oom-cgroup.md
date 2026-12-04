---
id: mem-oom-cgroup
titre: "OOM du système ou OOM d'un cgroup : comment les distinguer ?"
niveau: 3
tags: [memoire, oom, cgroup, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire la ligne `oom-kill:` du noyau et en tirer la cause : une
machine entière à court de mémoire, ou un service qui a touché sa propre limite. Il attend
`memory.events`, la contrainte `CONSTRAINT_MEMCG`, et ce que fait systemd ensuite. Ajouter
de la RAM à un nœud pour régler un OOM de cgroup est l'erreur qui inquiète.

## Réponse en 30 secondes

Je regarde la ligne `oom-kill:` du journal du noyau. `constraint=CONSTRAINT_NONE` avec
`global_oom` signale une pénurie de toute la machine : l'OOM killer a choisi parmi tous les
processus. `constraint=CONSTRAINT_MEMCG` avec `oom_memcg=` désigne un cgroup qui a atteint
son `memory.max` : la victime est prise dans ce cgroup seulement, même si la machine a de la
mémoire libre. Le fichier `memory.events` du cgroup compte ces événements, `oom` et
`oom_kill`. Avec `memory.oom.group` à 1, le noyau tue tout le cgroup d'un coup. Côté
systemd, l'unité finit en `Result: oom-kill` et, par défaut, est arrêtée.

## Comprendre

Voici deux lignes relevées le même jour. La première vient d'un clone de la VM de labo dont
toute la RAM a été consommée.

```console
oom-kill:constraint=CONSTRAINT_NONE,nodemask=(null),cpuset=/,mems_allowed=0,global_oom,task_memcg=/user.slice/user-1000.slice/session-17.scope,task=python3,pid=1127,uid=1000
Out of memory: Killed process 1127 (python3) total-vm:3086564kB, anon-rss:853520kB, file-rss:196kB, shmem-rss:0kB, UID:1000 pgtables:1732kB oom_score_adj:0
```

La seconde vient de la VM de référence, où près de 500 Mo restaient libres selon le journal
de `stress-ng`, mais où un scope systemd était plafonné à 100 Mio.

```console
oom-kill:constraint=CONSTRAINT_MEMCG,nodemask=(null),cpuset=/,mems_allowed=0,oom_memcg=/system.slice/lr05-cg2.scope,task_memcg=/system.slice/lr05-cg2.scope,task=stress-ng-vm,pid=7157,uid=0
Memory cgroup out of memory: Killed process 7157 (stress-ng-vm) total-vm:272904kB, anon-rss:84376kB, file-rss:876kB, shmem-rss:0kB, UID:0 pgtables:248kB oom_score_adj:1000
```

Trois champs suffisent à trancher. `constraint` dit quelle limite a été atteinte :
`CONSTRAINT_NONE` pour la machine, `CONSTRAINT_MEMCG` pour un cgroup mémoire. `oom_memcg`
n'apparaît que dans le second cas et nomme le cgroup dont la limite a sauté ;
`task_memcg` nomme celui de la victime, qui peut être un descendant. Enfin le message
lui-même change : « Out of memory » contre « Memory cgroup out of memory ».

```diagram
type: blocks
caption: Un OOM de cgroup ne regarde que les processus sous la limite atteinte ; le reste de la machine n'est pas candidat.
nodes:
  - {id: root, label: machine entière, sub: "près de 500 Mo libres", at: [2, 1], style: muted}
  - {id: sys, label: system.slice, at: [1, 2]}
  - {id: user, label: user.slice, sub: "non candidat", at: [3, 2], style: muted}
  - {id: cg, label: lr05-cg2.scope, sub: "memory.max 100 Mio atteint", at: [1, 3], style: accent}
  - {id: ssh, label: ssh.service, sub: "non candidat", at: [2, 3], style: muted}
  - {id: vic, label: stress-ng-vm 7157, sub: "victime, SIGKILL", at: [1, 4]}
edges:
  - root -- sys
  - root -- user
  - sys -- cg
  - sys -- ssh
  - cg => vic: OOM local
```

La limite d'un cgroup v2 est le fichier `memory.max`. Quand la mémoire facturée au cgroup
l'atteint et que la récupération dans ce cgroup échoue, le noyau lance l'OOM killer en se
restreignant à ses processus. La documentation précise qu'il ne tue jamais hors du cgroup.
Le compteur `memory.events` du scope, lu juste après, en garde la trace.

```console
low 0
high 0
max 19
oom 1
oom_kill 1
oom_group_kill 0
```

`max` compte les fois où l'usage a touché la limite, ici 19 : la récupération a réussi
dix-huit fois. `oom` compte les fois où l'allocation allait échouer, `oom_kill` les
processus tués. Ces compteurs restent lisibles tant que le cgroup existe, ce qui en fait la
première chose à surveiller pour un service.

systemd réagit ensuite selon `OOMPolicy=`. La valeur par défaut, `stop`, arrête
proprement toute l'unité dès qu'un de ses processus est tué : lors d'un premier essai, le
shell qui lançait le test dans le scope a reçu SIGTERM. Avec `kill`, systemd met
`memory.oom.group` à 1 et le noyau tue lui-même tous les processus du cgroup, sauf ceux à
-1000. Avec `continue`, l'unité continue. Dans les deux premiers cas, l'unité finit en
`oom-kill`.

## Vérifie-le toi-même

Lance un scope plafonné à 100 Mio, sans swap, où un processus en demande 200. Prédis la
valeur de `oom_kill` dans `memory.events`.

```bash
sudo systemd-run --scope --unit lr05-cg2 -p MemoryMax=100M -p MemorySwapMax=0 -p OOMPolicy=continue --expand-environment=no bash -c "stress-ng --vm 1 --vm-bytes 200M --oomable --timeout 5s >/dev/null 2>&1; echo stress-ng=\$?; cat /sys/fs/cgroup/system.slice/lr05-cg2.scope/memory.events"
```

- `systemd-run --scope --unit lr05-cg2` : lance la commande au premier plan, dans un scope
  systemd nommé, donc dans son propre cgroup.
- `-p MemoryMax=100M` : écrit `memory.max` ; `-p MemorySwapMax=0` : interdit le swap.
- `-p OOMPolicy=continue` : laisse vivre le reste du scope après un meurtre, pour lire le
  compteur.
- `--expand-environment=no` : laisse `\$?` intact pour le shell du scope.
- `bash -c` : exécute la chaîne de commandes qui suit dans un shell.
- `stress-ng --vm 1 --vm-bytes 200M` : un processus qui écrit en boucle dans 200 Mio ;
  `--timeout 5s` : arrêt après 5 secondes.
- `--oomable` : interdit à `stress-ng` de relancer son processus tué, ce qu'il fait par
  défaut.

```console
Running as unit: lr05-cg2.scope; invocation ID: 991e51a3e4464b19b970be3c4256af0b
stress-ng=0
low 0
high 0
max 19
oom 1
oom_kill 1
oom_group_kill 0
```

Lis ensuite la ligne du noyau.

```bash
sudo journalctl -k --since "-30s" --no-pager -o short-iso | grep -E "oom-kill:|Killed process"
```

- `journalctl -k` : messages du noyau ; `--since "-30s"` : des 30 dernières secondes.
- `--no-pager` : sans pager ; `-o short-iso` : horodatage ISO.
- `grep -E` : expressions étendues, pour l'alternative `|`.

La sortie donne les deux lignes `CONSTRAINT_MEMCG` de « Comprendre ». Essaie maintenant un
OOM de groupe, dans un service où un `sleep` tient compagnie au processus gourmand.

```bash
sudo systemd-run --unit lr05-grp -p MemoryMax=100M -p MemorySwapMax=0 -p OOMPolicy=kill --wait bash -c "sleep 300 & stress-ng --vm 1 --vm-bytes 200M --oomable --timeout 10s; wait"
```

- `-p OOMPolicy=kill` : systemd pose `memory.oom.group` à 1 sur le cgroup du service.
- `--wait` : attend la fin de l'unité et affiche son résultat.

```console
Running as unit: lr05-grp.service; invocation ID: c1c57d9788914b83a77e9d6e0f815f0c
Finished with result: oom-kill
Main processes terminated with: code=killed, status=9/KILL
Service runtime: 200ms
CPU time consumed: 177ms
Memory peak: 100M (swap: 0B)
```

Le `sleep` aurait dû vivre cinq minutes ; le service entier s'arrête en 200 ms. Le journal
du noyau annonce le meurtre collectif.

```console
2026-12-04T09:12:54+00:00 labo kernel: Tasks in /system.slice/lr05-grp.service are going to be killed due to memory.oom.group set
2026-12-04T09:12:54+00:00 labo kernel: Memory cgroup out of memory: Killed process 21488 (bash) total-vm:4488kB, anon-rss:256kB, file-rss:3044kB, shmem-rss:0kB, UID:0 pgtables:48kB oom_score_adj:0
```

Efface la trace d'échec à la fin.

```bash
sudo systemctl reset-failed 'lr05-*'
```

- `reset-failed` : oublie l'état d'échec des unités désignées par le motif.

## Idée reçue

« Un OOM, c'est que la machine manque de RAM. » Un OOM de cgroup survient sur une machine à
moitié vide, parce que la limite est celle du cgroup. Ajouter de la RAM au nœud n'y change
rien ; il faut relever `memory.max`, ou réduire ce que le service garde, voir
[[mem-fuite-ou-cache]].

## Relances probables

- **Comment Kubernetes l'affiche-t-il ?** La limite mémoire d'un conteneur devient le
  `memory.max` de son cgroup, et le meurtre apparaît comme `OOMKilled`, code 137, voir
  [[res-throttling-oom]] et [[dbg-oomkilled-codes-sortie]].
- **Pourquoi `max` dépasse-t-il largement `oom` ?** Chaque contact avec la limite déclenche
  d'abord une récupération dans le cgroup ; l'OOM n'arrive que si elle échoue. Un `max` qui
  grimpe sans `oom` signale un cgroup qui vit contre sa limite en jetant son cache, voir
  [[mem-cache-cgroup]].
- **Un cgroup peut-il ralentir au lieu de tuer ?** Oui, avec `memory.high`, voir
  [[mem-memory-high]].

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.max` (limite dure, OOM dans le cgroup si l'usage ne peut être réduit), `memory.oom.group` (tout le cgroup tué ensemble, sauf les tâches à -1000, jamais hors du cgroup) et `memory.events` (`max`, `oom`, `oom_kill`, `oom_group_kill`).
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#OOMPolicy= — systemd.service(5), `OOMPolicy=` : `continue`, `stop` ou `kill` ; `kill` pose `memory.oom.group` à 1 ; état final `oom-kill` ; valeur par défaut héritée de `DefaultOOMPolicy=`.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html#MemoryMax=bytes — systemd.resource-control(5), `MemoryMax=` : écrit `memory.max` du cgroup de l'unité.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html#--scope — systemd-run(1), `--scope` : exécute la commande dans une unité scope transitoire, au premier plan ; `--wait` et `--expand-environment=` sont décrits sur la même page.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/mm/oom_kill.c?h=linux-6.12.y — Code du noyau 6.12, mm/oom_kill.c : textes `CONSTRAINT_NONE` et `CONSTRAINT_MEMCG`, `global_oom`, `oom_memcg`, « Memory cgroup out of memory ».
- #link https://manpages.debian.org/trixie/stress-ng/stress-ng.1.en.html — stress-ng(1) de Debian 13 : `--vm`, `--vm-bytes`, `--vm-keep`, `--timeout`, `--oomable` (pas de relance d'un stresseur tué par l'OOM killer) et l'ajustement des notes OOM des stresseurs, que `--no-oom-adjust` désactive.
