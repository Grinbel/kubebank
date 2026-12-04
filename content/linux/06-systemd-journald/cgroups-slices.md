---
id: sysd-cgroups-slices
titre: "Comment systemd range-t-il chaque service dans un cgroup, et que peut-il y limiter ?"
niveau: 4
tags: [systemd, cgroup, slice, ressources]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu fais le lien entre les directives d'une unité et les fichiers du
cgroup v2 qu'elles écrivent, et que tu sais poser une limite à chaud sans redémarrer. Il
attend les slices, les scopes, et au moins une valeur par défaut qu'on découvre en
production, comme `TasksMax=`. Réécrire à la main `/sys/fs/cgroup` d'un service géré par
systemd inquiète : systemd en est le propriétaire.

## Réponse en 30 secondes

systemd crée un cgroup par unité dans une arborescence de slices : `system.slice` pour
les services, `user.slice` pour les sessions, et des scopes pour les processus lancés par
d'autres, comme une session ssh. Les directives de `systemd.resource-control`, posées sur
l'unité, deviennent des fichiers du cgroup : `MemoryMax=` écrit `memory.max`, `CPUQuota=`
écrit `cpu.max`, `TasksMax=` écrit `pids.max`, `IOWeight=` écrit `io.weight`. On les
change à chaud avec `systemctl set-property`, persistant par défaut, ou temporaire avec
`--runtime`. Un défaut surprend souvent : `TasksMax=` vaut 15 % de la limite de threads
du noyau, donc environ 1 100 sur une VM d'un gigaoctet, et un serveur qui crée beaucoup
de threads échoue sur `fork` sans que la mémoire soit en cause.

## Comprendre

Sur le clone de la VM de labo, qui a un gigaoctet de mémoire, le service `lr06-demo` et
`ssh.service` montrent les mêmes valeurs. Aucune limite de mémoire ni de CPU, mais un
plafond de tâches que personne n'a demandé.

```console
$ systemctl show -p Slice,ControlGroup,TasksMax,MemoryMax,CPUQuotaPerSecUSec,IOWeight lr06-demo
Slice=system.slice
ControlGroup=/system.slice/lr06-demo.service
CPUQuotaPerSecUSec=infinity
IOWeight=[not set]
MemoryMax=infinity
TasksMax=1126
```

Ce 1126 vient du gestionnaire. `DefaultTasksMax=` vaut par défaut 15 % du plus petit de
`kernel.pid_max`, `kernel.threads-max` et du `pids.max` racine. Le clone a un
`threads-max` de 7512, et 15 % de 7512 donnent 1126,8, arrondis à 1126. La VM de
référence, avec deux gigaoctets, a un `threads-max` de 15564 et un `TasksMax` de 2334. Le
noyau calcule `threads-max` d'après la mémoire, donc cette limite change avec la taille de
la machine. Une tâche, ici, est un thread : un serveur Java ou une base qui ouvre un
thread par connexion peut l'atteindre et voir `fork()` ou `pthread_create()` échouer
avec `EAGAIN`.

```diagram
type: blocks
caption: Chaque unité a son cgroup sous une slice ; une directive de l'unité devient un fichier du cgroup v2.
nodes:
  - {id: root, label: "-.slice", sub: "/sys/fs/cgroup", at: [2, 1], style: muted}
  - {id: sys, label: system.slice, sub: "services", at: [1, 2]}
  - {id: usr, label: user.slice, sub: "user-1000.slice", at: [3, 2]}
  - {id: demo, label: lr06-demo.service, sub: "MemoryMax=64M, CPUQuota=20%", at: [1, 3], style: accent}
  - {id: sc, label: session-5.scope, sub: "processus de sshd", at: [3, 3]}
  - {id: files, label: "fichiers du cgroup", sub: "memory.max, cpu.max, pids.max", at: [2, 3], style: store}
edges:
  - root -> sys
  - root -> usr
  - sys -> demo
  - usr -> sc
  - demo -> files: écrit
```

Le lien entre directive et fichier est direct. `MemoryMax=64M` écrit 67108864 dans
`memory.max`, la limite dure au-delà de laquelle le noyau récupère de la mémoire puis
déclenche l'OOM killer dans ce seul cgroup. `CPUQuota=20%` écrit `20000 100000` dans
`cpu.max` : vingt millisecondes de CPU par période de cent, au-delà desquelles les
processus attendent la période suivante. `TasksMax=10` écrit 10 dans `pids.max`.
`IOWeight=` et `CPUWeight=` fixent des parts relatives, qui ne jouent que quand la
ressource est disputée.

Les slices servent à limiter des groupes. Une limite posée sur une slice s'applique à la
somme de ses unités : c'est ainsi que `user.slice` protège les services du système contre
les utilisateurs, et qu'on range plusieurs services d'une même application sous une
slice commune avec `Slice=`. Les scopes, eux, regroupent des processus que systemd n'a
pas lancés, comme ceux d'une session ssh ou d'un `systemd-run --scope`.

Les limites se changent à chaud. `systemctl set-property` écrit un petit drop-in, dans
`/etc/systemd/system.control/` ou, avec `--runtime`, dans `/run/systemd/system.control/`,
et applique la valeur au cgroup immédiatement, sans redémarrer le service.

## Vérifie-le toi-même

Lis les fichiers du cgroup du service avant toute limite. Prédis les trois valeurs.

```bash
cat /sys/fs/cgroup/system.slice/lr06-demo.service/{pids.max,memory.max,cpu.max}
```

- `{pids.max,memory.max,cpu.max}` : le shell développe les accolades en trois chemins.

```console
1126
max
max 100000
```

Pose trois limites jusqu'au prochain redémarrage.

```bash
sudo systemctl set-property --runtime lr06-demo MemoryMax=64M CPUQuota=20% TasksMax=10
```

- `set-property` : change des propriétés de l'unité et les applique tout de suite.
- `--runtime` : écrit dans `/run`, donc jusqu'au redémarrage seulement.
- `MemoryMax=64M CPUQuota=20% TasksMax=10` : mémoire maximale, part de CPU et nombre de tâches.

Relis les mêmes fichiers, puis l'état du service.

```console
10
67108864
20000 100000
```

```bash
systemctl status lr06-demo --no-pager | sed -n 1,12p
```

- `--no-pager` : écrit directement sans passer par `less`.
- `sed -n 1,12p` : n'affiche que les lignes 1 à 12.

```console
● lr06-demo.service - Demo sysbank : un battement par 5 secondes
     Loaded: loaded (/etc/systemd/system/lr06-demo.service; enabled; preset: enabled)
    Drop-In: /run/systemd/system.control/lr06-demo.service.d
             └─50-CPUQuota.conf, 50-MemoryMax.conf, 50-TasksMax.conf
     Active: active (running) since Fri 2026-12-04 08:46:59 UTC; 1min 30s ago
 Invocation: f3902971b5ab4474888b75ae8ec1f19e
   Main PID: 705 (sh)
      Tasks: 2 (limit: 10)
     Memory: 444K (max: 64M, available: 63.5M, peak: 1.8M)
        CPU: 33ms
     CGroup: /system.slice/lr06-demo.service
             ├─705 /bin/sh -c "while true; do echo battement; sleep 5; done"
```

Trois drop-ins sont apparus, un par propriété, et l'état affiche les limites. Vérifie enfin
d'où vient le 1126.

```bash
cat /proc/sys/kernel/threads-max
```

- `/proc/sys/kernel/threads-max` : nombre maximal de threads que le noyau autorise.

```console
7512
```

Pour la vue d'ensemble, `systemd-cgtop` classe les cgroups par CPU, mémoire et E/S, comme
`top` le fait pour les processus. Termine par `sudo systemctl revert lr06-demo` pour
retirer les drop-ins.

## Idée reçue

« Un service sans limite déclarée n'a aucune limite. » Il hérite au moins de
`TasksMax=`, et des limites posées sur sa slice. Le plafond de tâches est la cause
classique d'un serveur qui refuse soudain des connexions avec « Resource temporarily
unavailable » alors que la mémoire et le CPU sont libres.

## Relances probables

- **Comment le noyau applique-t-il `cpu.max` ?** Par périodes : le quota épuisé, les
  processus du cgroup sont bridés jusqu'à la période suivante ; voir [[iso-cpu-max]].
- **Que se passe-t-il quand `MemoryMax=` est atteint ?** Le noyau récupère la mémoire du
  cgroup, puis l'OOM killer tue un processus de ce seul cgroup ; le service passe au
  résultat `oom-kill`.
- **Comment Kubernetes traduit-il requests et limits ?** Le kubelet et le runtime écrivent
  les mêmes fichiers `cpu.max` et `memory.max` pour chaque conteneur ; voir
  [[res-limites-cpu]] et [[iso-cgroups-v2]].

## Ce qui distingue une réponse senior

Un senior sait que la limite qui casse en production n'est pas toujours celle qu'on
regarde. Il vérifie `TasksMax` dès qu'un service très multithread échoue sur `fork`, et
compare ce plafond au nombre de threads réel avec `systemctl status` ou `pids.current`.
Il préfère `MemoryHigh=`, une limite douce qui ralentit le cgroup par récupération de
mémoire, à `MemoryMax=` seul, pour éviter un OOM brutal. Et il pose les limites sur une
slice dédiée plutôt que service par service, pour qu'une application entière ne puisse
pas affamer le reste de la machine, ce que les drop-ins et `set-property` rendent
réversible.

## Sources

- #link https://man7.org/linux/man-pages/man5/systemd.resource-control.5.html#OPTIONS — systemd.resource-control(5), « Options » : `MemoryMax=`, `MemoryHigh=`, `CPUQuota=`, `TasksMax=`, `IOWeight=`, `CPUWeight=` et les attributs `memory.max`, `cpu.max`, `pids.max`, `io.weight` qu'ils pilotent.
- #link https://man7.org/linux/man-pages/man5/systemd-system.conf.5.html#RESOURCE_MANAGEMENT — systemd-system.conf(5), « Resource Management », `DefaultTasksMax=` : 15 % du minimum de `kernel.pid_max`, `kernel.threads-max` et du `pids.max` racine.
- #link https://man7.org/linux/man-pages/man1/systemctl.1.html#COMMANDS — systemctl(1), « Commands » : `set-property`, persistant sauf avec `--runtime`, et `revert`.
- #link https://man7.org/linux/man-pages/man1/systemd-cgtop.1.html#DESCRIPTION — systemd-cgtop(1) : classe les cgroups par consommation de CPU, de mémoire et d'E/S.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#threads-max — Documentation for /proc/sys/kernel, `threads-max` : fixé au démarrage d'après la mémoire, pour que les structures de threads n'occupent qu'un huitième des pages.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#ERRORS — fork(2), « Errors » : `EAGAIN` quand la limite `pids.max` du contrôleur PIDs est atteinte.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html — Control Group v2 : `memory.max` déclenche l'OOM du groupe, `memory.high` ralentit par récupération, `cpu.max` en quota et période, `pids.max`.
- #link https://man7.org/linux/man-pages/man7/systemd.special.7.html#UNITS_MANAGED_BY_THE_SYSTEM_SERVICE_MANAGER — systemd.special(7) : `system.slice`, `user.slice`, `-.slice`.
