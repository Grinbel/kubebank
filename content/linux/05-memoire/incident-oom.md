---
id: mem-incident-oom
titre: "Des processus se font tuer la nuit sans alerte : comment mener l'enquête ?"
niveau: 5
tags: [memoire, oom, incident, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir une enquête menée dans l'ordre, des preuves aux remèdes, pas une liste de
commandes. Il attend que tu lises le dump OOM du noyau, la contrainte, le tableau des tâches,
la victime, que tu le recoupes avec systemd et `memory.events`, puis que tu trouves ce qui a
changé à cette heure-là. Il veut enfin des remèdes argumentés et une alerte, pour que la
prochaine fois ne soit pas silencieuse. Répondre « on ajoute de la RAM » avant d'avoir lu le
dump est la réponse qui inquiète.

## Réponse en 30 secondes

Je pars du journal du noyau : la ligne `oom-kill:` me dit s'il s'agit d'un OOM global ou de
cgroup, quel cgroup a atteint sa limite, `oom_memcg`, et où vivait la victime, `task_memcg`.
Le tableau des tâches me montre les candidats et leur mémoire. Je recoupe avec systemd, qui
marque l'unité `oom-kill` et la relance éventuellement, et avec `memory.events`. Puis je
corrèle l'heure avec ce qui démarre la nuit : timers, sauvegardes, exports. Les remèdes
viennent après : séparer les cgroups, ajuster les limites ou `oom_score_adj`, réduire le
pic. Enfin j'ajoute une alerte sur `oom_kill` et sur `Result=oom-kill`, parce qu'un service
relancé automatiquement cache l'incident.

## Comprendre

Dans la VM de labo, deux services partagent une slice systemd, `lr05.slice`, plafonnée à
200 Mio. `lr05-appli`, le service applicatif, occupe 120 Mio, et systemd le relance en cas
d'échec. Un timer démarre `lr05-export`, un traitement de 100 Mio. Le lendemain, on ne voit
qu'un service qui tourne normalement, avec un compteur de redémarrages à 1. Voici le journal
filtré de la minute en cause.

```console
2026-12-04T09:23:38+00:00 labo systemd[1]: Started lr05-export.service - [systemd-run] /usr/bin/python3 /srv/lr05/garde.py 100.
2026-12-04T09:23:38+00:00 labo kernel: python3 invoked oom-killer: gfp_mask=0xcc0(GFP_KERNEL), order=0, oom_score_adj=0
[…]
2026-12-04T09:23:39+00:00 labo kernel: oom-kill:constraint=CONSTRAINT_MEMCG,nodemask=(null),cpuset=/,mems_allowed=0,oom_memcg=/lr05.slice,task_memcg=/lr05.slice/lr05-appli.service,task=python3,pid=27853,uid=0
2026-12-04T09:23:39+00:00 labo kernel: Memory cgroup out of memory: Killed process 27853 (python3) total-vm:137432kB, anon-rss:125704kB, file-rss:6192kB, shmem-rss:0kB, UID:0 pgtables:300kB oom_score_adj:0
[…]
2026-12-04T09:23:39+00:00 labo systemd[1]: lr05-appli.service: Failed with result 'oom-kill'.
[…]
2026-12-04T09:23:39+00:00 labo systemd[1]: lr05-appli.service: Scheduled restart job, restart counter is at 1.
[…]
2026-12-04T09:23:39+00:00 labo kernel: oom-kill:constraint=CONSTRAINT_MEMCG,nodemask=(null),cpuset=/,mems_allowed=0,oom_memcg=/lr05.slice,task_memcg=/lr05.slice/lr05-export.service,task=python3,pid=27997,uid=0
[…]
2026-12-04T09:23:39+00:00 labo systemd[1]: lr05-export.service: Failed with result 'oom-kill'.
```

Lis-le comme une enquête. La contrainte est `CONSTRAINT_MEMCG` : ce n'est pas la machine
qui manquait de mémoire. `oom_memcg=/lr05.slice` désigne la limite atteinte, celle de la
slice ; `task_memcg` désigne la victime, dans `lr05-appli.service`. Celui qui a demandé la
page, l'export, n'est pas celui qui meurt : `lr05-appli` était le plus gros, 125 704 kB
d'anonyme. Dans la même seconde, systemd relance l'application, qui réalloue ses 120 Mio
et provoque un second OOM : cette fois, l'export est le plus gros et meurt à son tour.

```diagram
type: sequence
caption: L'export déclenche l'OOM de la slice, l'application meurt à sa place, sa relance tue l'export ; deux échecs en une seconde, rien de visible le matin.
actors: [lr05-export.timer, lr05-export, noyau, lr05-appli, systemd]
steps:
  - lr05-export.timer -> lr05-export: démarre à 09:23:38
  - lr05-export -> noyau: alloue 100 Mio dans lr05.slice
  - note noyau: lr05.slice à 200 Mio sur 200
  - noyau => lr05-appli: SIGKILL, la plus grosse
  - systemd -> lr05-appli: Restart=on-failure, relance
  - lr05-appli -> noyau: réalloue 120 Mio
  - noyau => lr05-export: SIGKILL, à son tour la plus grosse
  - note systemd: deux unités en oom-kill
```

Le dump complet donne les preuves chiffrées. Avant le tableau des tâches, le noyau écrit
l'usage et la limite du cgroup, puis ses statistiques.

```console
2026-12-04T09:23:38+00:00 labo kernel: memory: usage 204800kB, limit 204800kB, failcnt 25
2026-12-04T09:23:39+00:00 labo kernel: swap: usage 0kB, limit 0kB, failcnt 0
2026-12-04T09:23:39+00:00 labo kernel: Memory cgroup stats for /lr05.slice:
2026-12-04T09:23:39+00:00 labo kernel: anon 208982016
2026-12-04T09:23:39+00:00 labo kernel: file 0
[…]
2026-12-04T09:23:39+00:00 labo kernel: [  pid  ]   uid  tgid total_vm      rss rss_anon rss_file rss_shmem pgtables_bytes swapents oom_score_adj name
2026-12-04T09:23:39+00:00 labo kernel: [  27853]     0 27853    34358    32974    31426     1548         0   307200        0             0 python3
2026-12-04T09:23:39+00:00 labo kernel: [  27997]     0 27997    29238    21137    19586     1551         0   217088        0             0 python3
```

L'usage égale la limite, 204 800 kB, et tout est anonyme : aucun cache à jeter, donc aucune
issue. Le tableau, en pages de 4 Kio, montre les deux candidats : 32 974 pages résidentes
pour l'application, 21 137 pour l'export encore en train d'allouer. Le noyau choisit la plus
forte note, qui suit ces chiffres puisque les deux `oom_score_adj` valent 0.

Les remèdes découlent de la cause. Ici, deux charges sans rapport partagent une limite :
mettre l'export dans sa propre slice protège l'application. Si elles doivent la partager,
`OOMScoreAdjust=` sur l'export le désigne comme victime préférée. Si la limite est trop
basse pour le pic légitime, on la relève, ou on lisse le pic. Le swap ne sert à rien ici,
puisque la slice l'interdit. Enfin, la relance automatique a masqué l'incident : l'alerte
doit porter sur `oom_kill` dans `memory.events` et sur les unités passées par `oom-kill`.

## Vérifie-le toi-même

Démarre l'application dans une slice, plafonne la slice, puis programme l'export. Le script
`garde.py` est celui de [[mem-oom-killer]], copié dans `/srv/lr05`.

```bash
sudo systemd-run --unit lr05-appli --slice lr05.slice -p Restart=on-failure python3 /srv/lr05/garde.py 120; sudo systemctl set-property --runtime lr05.slice MemoryMax=200M MemorySwapMax=0; sleep 3; systemctl status lr05.slice --no-pager | head -12; sudo systemd-run --unit lr05-export --slice lr05.slice --on-active=10s --timer-property=AccuracySec=1s python3 /srv/lr05/garde.py 100
```

- `--unit lr05-appli` : nomme le service transitoire ; `--slice lr05.slice` : place le service dans cette slice, un cgroup parent créé à la
  volée.
- `-p Restart=on-failure` : systemd relance le service s'il échoue, ce qui inclut la mort
  par SIGKILL.
- `set-property --runtime lr05.slice MemoryMax=200M MemorySwapMax=0` : plafonne la slice
  jusqu'au prochain démarrage, sans écrire dans `/etc`.
- `--no-pager` : sans pager.
- `--on-active=10s` : crée un timer qui lance le service dix secondes plus tard.
- `--timer-property=AccuracySec=1s` : règle la précision du timer à une seconde ; par
  défaut, `AccuracySec=` vaut une minute, et le service pourrait partir jusqu'à une minute
  plus tard, après la lecture qui suit.

```console
Running as unit: lr05-appli.service; invocation ID: 80864ca452aa4eacb3c7c5557d5215e2
● lr05.slice - Slice /lr05
     Loaded: loaded
    Drop-In: /run/systemd/system.control/lr05.slice.d
             └─50-MemoryMax.conf, 50-MemorySwapMax.conf
     Active: active since Fri 2026-12-04 09:23:25 UTC; 3s ago
 Invocation: dad6e7b1730f40a296b0e64a0c64edba
      Tasks: 1
     Memory: 123.1M (max: 200M, swap max: 0B, available: 76.8M, peak: 123.3M)
        CPU: 40ms
     CGroup: /lr05.slice
             └─lr05-appli.service
               └─27853 /usr/bin/python3 /srv/lr05/garde.py 120
Running timer as unit: lr05-export.timer
Will run service as unit: lr05-export.service
```

Prédis ce que montrera l'application quinze secondes plus tard, puis regarde comme le ferait
quelqu'un qui arrive le matin.

```bash
sleep 15; systemctl status lr05-appli --no-pager; systemctl show lr05-appli -p Result -p NRestarts -p MainPID; cat /sys/fs/cgroup/lr05.slice/memory.events
```

- `systemctl show -p Result -p NRestarts -p MainPID` : le résultat de l'exécution en cours,
  le nombre de relances et le PID principal.

```console
● lr05-appli.service - [systemd-run] /usr/bin/python3 /srv/lr05/garde.py 120
[…]
     Active: active (running) since Fri 2026-12-04 09:23:39 UTC; 9s ago
[…]
MainPID=28001
Result=success
NRestarts=1
low 0
high 0
max 62
oom 2
oom_kill 2
oom_group_kill 0
```

Tout semble normal : `Result=success`, puisque c'est le résultat de la nouvelle exécution.
Seuls `NRestarts=1` et `oom_kill 2` trahissent la nuit. L'export, lui, est resté en échec.

```bash
systemctl status lr05-export --no-pager | head -6
```

- `head -6` : les six premières lignes.

```console
× lr05-export.service - [systemd-run] /usr/bin/python3 /srv/lr05/garde.py 100
     Loaded: loaded (/run/systemd/transient/lr05-export.service; transient)
  Transient: yes
     Active: failed (Result: oom-kill) since Fri 2026-12-04 09:23:39 UTC; 33s ago
   Duration: 550ms
 Invocation: 13d8b17971a34787bb84bf7b2853532c
```

Reconstitue enfin la chronologie depuis le journal, en ne gardant que ce qui touche à
l'incident.

```bash
sudo journalctl --since "2026-12-04 09:23:36" --until "2026-12-04 09:23:40" --no-pager -o short-iso | grep -E "lr05|oom-kill:|Killed process|invoked oom-killer|python3\["
```

- `--since`, `--until` : bornent la fenêtre de temps ; `-o short-iso` : horodatage ISO.
- `grep -E` : expressions étendues, pour l'alternative entre les motifs.

La sortie contient les lignes de « Comprendre », plus les messages de démarrage des
programmes. Nettoie la slice et les unités à la fin.

```bash
sudo systemctl stop lr05-appli; sudo systemctl reset-failed "lr05-*"; sudo systemctl revert lr05.slice; sudo systemctl stop lr05.slice
```

- `reset-failed` : oublie l'état d'échec des unités désignées.
- `revert` : supprime les fichiers de réglage ajoutés à l'unité ; ici, ceux que
  `set-property` avait écrits sous `/run`.

```console
Removed '/run/systemd/system.control/lr05.slice.d/50-MemorySwapMax.conf'.
Removed '/run/systemd/system.control/lr05.slice.d/50-MemoryMax.conf'.
Removed '/run/systemd/system.control/lr05.slice.d'.
```

## Idée reçue

« Le service tourne, `systemctl status` est vert, donc rien ne s'est passé. » Avec
`Restart=`, systemd relance le service et `Result` repart à `success` ; la trace ne reste que
dans `NRestarts`, dans `memory.events` et dans le journal. Un incident OOM se cherche dans ces
compteurs, pas dans l'état courant.

## Relances probables

- **Comment être alerté la prochaine fois ?** Surveiller `oom_kill` dans le `memory.events`
  des slices importantes, le compteur `NRestarts` des services, et les lignes `oom-kill:` du
  journal du noyau ; une relance automatique ne doit jamais rester silencieuse.
- **Pourquoi l'application et pas l'export, qui a déclenché le manque ?** L'OOM killer ne
  regarde que la note, presque proportionnelle à la mémoire résidente ; le demandeur n'est
  pas visé, voir [[mem-oom-killer]].
- **Et si la contrainte avait été `CONSTRAINT_NONE` ?** C'était alors la machine entière : on
  regarde l'usage global, le swap et la pression avant l'heure du meurtre, voir
  [[mem-oom-cgroup]] et [[mem-psi]].
- **Le même scénario dans Kubernetes ?** Un conteneur auxiliaire qui partage la limite du
  Pod peut tuer le conteneur principal ; la raison `OOMKilled` et le code 137 s'y lisent, voir
  [[dbg-oomkilled-codes-sortie]].

## Ce qui distingue une réponse senior

Un senior distingue `oom_memcg` et `task_memcg`, ce qui lui montre qu'une limite de slice
peut tuer un voisin innocent. Il sait que la relance automatique transforme une panne
visible en panne silencieuse, et il traite l'alerte comme une partie du remède. Il refuse la
réponse réflexe « plus de RAM » : la contrainte `CONSTRAINT_MEMCG` montre que seule la
limite partagée était en cause, et de la RAM en plus n'y aurait rien changé. Il propose un ordre d'action, isoler, désigner une
victime avec `OOMScoreAdjust=`, dimensionner la limite sur le pic mesuré par `memory.peak`,
et il vérifie après coup que `oom_kill` ne bouge plus. Il garde enfin le dump : sans
`oom_dump_tasks`, actif par défaut, le tableau des tâches manquerait à l'enquête.

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.max` (OOM dans le cgroup, jamais au-dehors), `memory.events` (`oom`, `oom_kill`) et `memory.peak`.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#oom-dump-tasks — Documentation for /proc/sys/vm/, `oom_dump_tasks` : tableau des tâches avec pid, uid, rss, pgtables_bytes, swapents et oom_score_adj, actif par défaut.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#OOMPolicy= — systemd.service(5), `OOMPolicy=` : l'unité finit dans l'état `oom-kill`, après quoi `Restart=` peut s'appliquer.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#Restart= — systemd.service(5), `Restart=` : `on-failure` relance après une sortie par signal non propre, dont SIGKILL.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemctl.html#set-property%20UNIT%20PROPERTY=VALUE%E2%80%A6 — systemctl(1), `set-property` : réglage de propriétés à chaud, `--runtime` pour qu'il disparaisse au redémarrage.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemctl.html#revert%20UNIT%E2%80%A6 — systemctl(1), `revert` : supprime les fichiers de réglage ajoutés à une unité.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html#--on-active= — systemd-run(1), `--on-active=` : crée un timer transitoire qui lance le service après le délai ; `--timer-property=` règle une propriété de ce timer.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html#AccuracySec= — systemd.timer(5), `AccuracySec=` : précision du timer, une minute par défaut ; le déclenchement tombe dans une fenêtre qui commence à l'heure prévue.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#OOMScoreAdjust= — systemd.exec(5), `OOMScoreAdjust=` : fixe `oom_score_adj` des processus de l'unité.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/mm/oom_kill.c?h=linux-6.12.y — Code du noyau 6.12, mm/oom_kill.c : ligne `oom-kill:` avec `constraint`, `oom_memcg` et `task_memcg`.
