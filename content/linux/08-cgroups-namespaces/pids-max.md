---
id: iso-pids-max
titre: "Comment limiter le nombre de processus d'un conteneur, et que voit-il à la limite ?"
niveau: 2
tags: [cgroups, pids, fork, systemd]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le contrôleur `pids` et l'erreur exacte qu'un programme
reçoit à la limite. Il attend `pids.max`, l'erreur `EAGAIN` de `fork()`, les compteurs à
lire et `TasksMax=` côté systemd. Répondre qu'une limite mémoire suffit à contenir une bombe
fork est la réponse qui inquiète.

## Réponse en 30 secondes

Le contrôleur `pids` des cgroups compte les tâches d'un groupe, processus et threads
confondus, et le fichier `pids.max` fixe un plafond. Quand un `fork()` ou un `clone()`
ferait dépasser ce plafond, le noyau le refuse avec l'erreur `EAGAIN`, « Resource
temporarily unavailable ». Les processus déjà lancés continuent normalement. Le compteur
`max` de `pids.events` dit combien de créations ont été refusées, et le noyau écrit une
ligne dans son journal à la première. systemd règle ce plafond avec `TasksMax=`, et il en
pose un par défaut sur chaque service. C'est la protection contre une bombe fork, qui
épuise les PID bien avant la mémoire.

## Comprendre

Dans la VM de labo, un petit script Python crée des enfants en boucle, chacun dormant une
minute, dans une unité limitée par `TasksMax=20`. Le script affiche
`fork n° 20 : [Errno 11] Resource temporarily unavailable`, puis `19 enfants créés`. Le
cgroup compte 20 tâches pour un plafond de 20, et `pids.events` contient `max 1`. Le
journal du noyau porte la ligne
`cgroup: fork rejected by pids controller in /system.slice/lr08-pids.service`.

```diagram
type: blocks
caption: Le contrôleur pids accepte les 19 premiers fork du script ; le vingtième ferait passer le groupe à 21 tâches, il est refusé avec EAGAIN.
nodes:
  - {id: py, label: python3, sub: "1 tâche", at: [1, 2]}
  - {id: cg, label: lr08-pids.service, sub: "pids.max 20", at: [2, 2], style: accent}
  - {id: ok, label: 19 enfants, sub: "avec le parent : 20 tâches", at: [3, 1]}
  - {id: refus, label: fork n° 20, sub: "EAGAIN, errno 11", at: [3, 3], style: muted}
  - {id: trace, label: traces, sub: "pids.events, journal", at: [4, 3], style: store}
edges:
  - py -> cg: fork()
  - cg -> ok: acceptés
  - cg --> refus: refusé
  - refus -> trace
```

Le compte se fait en tâches au sens du noyau, c'est-à-dire en identifiants de thread. Le
processus Python principal compte pour un, chaque enfant pour un, donc le vingtième
`fork()` aurait porté le total à 21. Un serveur Java ou Go qui lance des centaines de
threads consomme autant de places qu'il a de threads, ce qui surprend quand on règle
`pids.max` en pensant à des processus.

L'erreur choisie compte aussi. `EAGAIN` signifie « réessaie plus tard », et c'est ce que
font certains programmes : bash affiche `fork: retry: Resource temporarily unavailable` et
retente plusieurs fois avant d'abandonner. Un serveur qui crée un thread par connexion
refuse alors des connexions sans planter, et l'erreur n'apparaît que dans ses propres
journaux. Le compteur `pids.events` et la ligne du noyau sont les deux preuves côté
système. Le noyau n'écrit cette ligne qu'une fois par cgroup, à la première création
refusée, donc il faut lire `pids.events` pour connaître le nombre réel de refus.

Une bombe fork se défend mal avec `memory.max` : chaque processus créé consomme peu de
mémoire, et c'est la table des PID du système qui s'épuise. Sans plafond par groupe, un
seul conteneur peut empêcher tous les autres, et l'hôte lui-même, de créer un processus.
systemd pose donc un plafond par défaut : sur la VM, `DefaultTasksMax` vaut 2334, soit
15 % du plus petit de `kernel.pid_max`, `kernel.threads-max` et du `pids.max` de la racine.
Ici, `threads-max` vaut 15 564, donc il fixe la valeur.

## Vérifie-le toi-même

Écris le script qui crée des enfants jusqu'au refus.

```bash
sudo mkdir -p /srv/lr08
sudo tee /srv/lr08/fourche.py >/dev/null <<'EOF'
import os, signal, time
enfants = []
for i in range(1, 31):
    try:
        pid = os.fork()
    except OSError as e:
        print(f"fork n° {i} : {e}")
        break
    if pid == 0:
        time.sleep(60)
        os._exit(0)
    enfants.append(pid)
print(f"{len(enfants)} enfants créés")
time.sleep(60)
for pid in enfants:
    os.kill(pid, signal.SIGTERM)
EOF
```

- `mkdir -p` : crée le répertoire et ses parents s'ils manquent, sans erreur s'il existe.
- `tee ... >/dev/null` : écrit le texte placé entre les deux `EOF` dans le fichier, sans le réafficher.

Lance-le dans une unité plafonnée à 20 tâches. Prédis le numéro du `fork` refusé.

```bash
sudo systemd-run --unit lr08-pids -p TasksMax=20 python3 -u /srv/lr08/fourche.py
```

- `--unit` : donne un nom fixe à l'unité transitoire, pour la retrouver ensuite.
- `-p TasksMax=20` : écrit 20 dans le `pids.max` du cgroup de l'unité.
- `python3 -u` : sortie non tamponnée, pour que les messages arrivent tout de suite dans le journal.

```console
Running as unit: lr08-pids.service; invocation ID: 263e41a1835140a8a67a29863260c8d6
```

Lis les compteurs du cgroup, puis la sortie du script.

```bash
cd /sys/fs/cgroup/system.slice/lr08-pids.service && cat pids.max pids.current pids.peak pids.events
journalctl -u lr08-pids -o cat --no-pager | tail -2
```

- `pids.current` : tâches présentes ; `pids.peak` : le maximum atteint ; `pids.events` : le nombre de créations refusées.
- `journalctl -u lr08-pids` : le journal de l'unité.
- `-o cat` : seulement le message, sans date ni nom de machine.
- `--no-pager` : écrit directement, sans passer par `less`.

```console
20
20
20
max 1
fork n° 20 : [Errno 11] Resource temporarily unavailable
19 enfants créés
```

Cherche la trace laissée par le noyau.

```bash
sudo journalctl -k -o cat --no-pager | grep "fork rejected" | tail -1
```

- `-k` : seulement les messages du noyau, ceux de `dmesg`.
- `tail -1` : la dernière ligne trouvée.

```console
cgroup: fork rejected by pids controller in /system.slice/lr08-pids.service
```

Regarde enfin le plafond que systemd pose par défaut, et les deux valeurs du noyau dont il
dépend.

```bash
systemctl show -p DefaultTasksMax; cat /proc/sys/kernel/threads-max /proc/sys/kernel/pid_max
```

- `systemctl show -p DefaultTasksMax` : la valeur par défaut de `TasksMax=` pour toutes les unités.

```console
DefaultTasksMax=2334
15564
4194304
```

Arrête l'unité avec `sudo systemctl stop lr08-pids`.

## Idée reçue

« Une limite mémoire suffit à arrêter une bombe fork. » La documentation du noyau dit
l'inverse : le nombre de tâches peut s'épuiser d'une façon que les autres contrôleurs ne
préviennent pas, et une bombe fork épuise les tâches bien avant d'atteindre une limite
mémoire. C'est la raison d'être du contrôleur `pids`.

## Relances probables

- **Un processus peut-il dépasser `pids.max` ?** Oui, par déplacement : écrire des PID
  dans `cgroup.procs` ou baisser la limite n'est jamais refusé, seule la création par
  `fork()` ou `clone()` l'est. `pids.current` peut donc dépasser `pids.max`.
- **Quelle différence avec `ulimit -u` ?** `RLIMIT_NPROC` compte les processus et threads
  d'un UID réel sur toute la machine ; `pids.max` compte les tâches d'un groupe, quel
  que soit l'utilisateur.
- **Où se trouvent ces fichiers ?** Dans le répertoire du cgroup, sous `/sys/fs/cgroup` ;
  voir [[iso-cgroups-v2]].

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#pid — Control Group v2, « PID » : le contrôleur arrête les `fork()` et `clone()` au-delà de la limite, les PID comptés sont des TID, une bombe fork épuise les tâches avant la mémoire, `EAGAIN`, et `pids.current` peut dépasser `pids.max` par déplacement.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#pid-interface-files — « PID Interface Files » : `pids.max`, `pids.current`, `pids.peak`, `pids.events`.
- #link https://github.com/torvalds/linux/blob/v6.12/kernel/cgroup/pids.c — noyau 6.12, `kernel/cgroup/pids.c`, fonction `pids_event` : le message « fork rejected by pids controller » n'est écrit qu'à la première création refusée d'un cgroup.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#ERRORS — fork(2), « ERRORS » : `EAGAIN` quand une limite sur le nombre de threads est atteinte, dont le `pids.max` du contrôleur PIDs, `RLIMIT_NPROC`, `threads-max` et `pid_max`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#TasksMax=N — systemd.resource-control(5), version 257, `TasksMax=` : écrit `pids.max`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd-system.conf.html#DefaultTasksMax= — systemd-system.conf(5), version 257, `DefaultTasksMax=` : 15 % du plus petit de `kernel.pid_max`, `kernel.threads-max` et du `pids.max` de la racine.
- #link https://man7.org/linux/man-pages/man2/getrlimit.2.html#DESCRIPTION — getrlimit(2), `RLIMIT_NPROC` : limite du nombre de processus, en fait de threads sous Linux, pour l'UID réel de l'appelant.
