---
id: proc-threads
titre: "Processus ou thread : que distingue vraiment le noyau ?"
niveau: 3
tags: [threads, clone, tgid, signaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que le noyau ne connaît qu'une sorte d'objet, la tâche, et que
« processus » et « thread » ne sont que des degrés de partage. Il attend TGID et TID, ce
que montrent `ps -L` et `/proc/<pid>/task`, et la façon dont un signal envoyé au processus
est remis. Penser qu'un thread est invisible pour les outils système inquiète.

## Réponse en 30 secondes

Pour le noyau, un processus et un thread sont tous deux des tâches, créées par l'appel
`clone`. La différence tient aux options : un thread partage l'espace mémoire, la table
des descripteurs et les gestionnaires de signaux de son créateur, grâce à `CLONE_VM`,
`CLONE_FILES`, `CLONE_SIGHAND` et `CLONE_THREAD`. Chaque tâche a un identifiant, le TID ;
les threads d'un même processus partagent le TGID, l'identifiant du groupe, qui est le PID
que montrent `ps` et `kill`. `ps -L` affiche un thread par ligne, et `/proc/<pid>/task`
contient un dossier par thread. Un signal envoyé au processus est remis à l'un de ses
threads qui ne le bloque pas, et une action par défaut comme « terminer » emporte tout le
processus.

## Comprendre

Le script Python `/srv/lr01/fils.py`, lancé par alice, crée trois threads qui dorment,
pendant que le thread principal dort aussi.

```text
import threading, time
for _ in range(3):       # trois threads secondaires qui dorment dix minutes
    threading.Thread(target=time.sleep, args=(600,), daemon=True).start()
time.sleep(600)          # le thread principal dort aussi
```

Voici ce que montre `ps -L`.

```console
    PID     LWP NLWP STAT COMMAND
   9021    9021    4 Sl   python3
   9021    9023    4 Sl   python3
   9021    9024    4 Sl   python3
   9021    9025    4 Sl   python3
```

Quatre lignes, un seul PID. La colonne LWP, pour lightweight process, donne le TID de
chaque tâche, et NLWP leur nombre. Le premier thread a un TID égal au PID : c'est le chef
du groupe, créé au lancement. Les trois autres portent 9023, 9024 et 9025. Le `l` de la
colonne STAT signale un processus multithread. Le fichier `status` du dernier thread
l'écrit clairement : `Tgid: 9021`, `Pid: 9025`, `Threads: 4`. Le champ que le noyau nomme
`Pid` est donc le TID, et ce que tout le monde appelle le PID est le TGID.

```diagram
type: blocks
caption: Les quatre tâches partagent une même mémoire et une même table de descripteurs ; la pile, les registres et le TID restent propres à chacune.
nodes:
  - {id: t1, label: TID 9021, sub: "chef du groupe", at: [1, 1], style: accent}
  - {id: t2, label: TID 9023, sub: "thread secondaire", at: [2, 1]}
  - {id: t3, label: TID 9024, sub: "thread secondaire", at: [3, 1]}
  - {id: t4, label: TID 9025, sub: "thread secondaire", at: [4, 1]}
  - {id: mem, label: "mémoire, descripteurs, gestionnaires de signaux", sub: "CLONE_VM, CLONE_FILES, CLONE_SIGHAND : un seul exemplaire", at: [1, 2], w: 4, style: store}
groups:
  - {label: "processus TGID 9021", from: [1, 1], to: [4, 2]}
edges:
  - t1 -- mem
  - t2 -- mem
  - t3 -- mem
  - t4 -- mem
```

Le partage se vérifie dans `/proc`. `/proc/9021/maps` et `/proc/9021/task/9025/maps` sont
identiques, octet pour octet : un seul espace d'adressage. Tous les threads pointent vers le
même namespace de PID, et leurs descripteurs 1 désignent le même objet. Ce qui est propre
à chaque thread se résume à sa pile, ses registres, son masque de signaux bloqués, son
TID et ses statistiques d'ordonnancement. L'ordonnanceur choisit des tâches, pas des
processus : deux threads d'un même programme peuvent tourner en même temps sur deux CPU.

`/proc` cache les TID dans son listage : `ls /proc` ne montre pas `9025`, mais
`/proc/9025` existe bel et bien et renvoie `python3`. Les outils qui parcourent `/proc`
voient donc des processus, et il faut `ps -L`, `top -H` ou `/proc/<pid>/task` pour voir les
threads.

Côté signaux, le noyau distingue deux cibles. Un signal envoyé par `kill` vise le processus
entier : il est remis à n'importe lequel de ses threads qui ne le bloque pas, et c'est
pour cela que les programmes multithreads bloquent souvent les signaux partout sauf dans
un thread dédié. Un signal provoqué par une instruction, comme SIGSEGV, vise le thread
fautif. Dans la VM, `kill -TERM 9025`, adressé au TID d'un thread secondaire, a terminé
les quatre tâches : l'action par défaut « terminer » s'applique au processus entier.

## Vérifie-le toi-même

Lance le script, puis prédis le nombre de lignes de `ps -L` et le contenu de `task/`.

```bash
python3 /srv/lr01/fils.py >/dev/null 2>&1 &
P=$!; sleep 0.5
ps -L -o pid,lwp,nlwp,stat,comm -p $P
ls /proc/$P/task
```

- `ps -L` : affiche une ligne par thread au lieu d'une par processus.
- `lwp` : le TID du thread ; `nlwp` : le nombre de threads du processus.
- `-o` : choisit les colonnes ; `-p $P` : sélectionne le processus.

```console
9021
9023
9024
9025
```

```bash
T=$(ls /proc/$P/task | sort -n | tail -1)
grep -E '^(Tgid|Pid|Threads)' /proc/$P/task/$T/status
cmp -s /proc/$P/maps /proc/$P/task/$T/maps && echo "même espace mémoire"
ls /proc | grep -x "$T" || echo "$T absent du listage de /proc, mais /proc/$T existe : $(cat /proc/$T/comm)"
```

- `sort -n | tail -1` : trie numériquement et garde le plus grand TID.
- `cmp -s` : compare deux fichiers sans rien afficher ; le code de retour vaut 0 s'ils
  sont identiques.
- `grep -x` : ne retient que les lignes entièrement égales au motif.
- `grep -E` : motif en expression régulière étendue, pour l'alternative entre parenthèses.

```console
Tgid:	9021
Pid:	9025
Threads:	4
même espace mémoire
9025 absent du listage de /proc, mais /proc/9025 existe : python3
```

```bash
kill -TERM $T; sleep 0.3
ps -o pid,stat,comm -p $P || echo "processus $P entier terminé"
```

- `kill -TERM $T` : envoie SIGTERM au TID d'un thread secondaire.
- `ps -o pid,stat,comm -p $P` : `-o` choisit les colonnes, `-p` vise le PID du processus.

```console
    PID STAT COMMAND
processus 9021 entier terminé
```

## Idée reçue

« Sous Linux, un thread est un processus léger que le noyau gère à part. » Il n'y a pas de
structure à part : le noyau n'a que des tâches, et un thread est une tâche qui partage
presque tout avec ses sœurs. C'est pourquoi les limites de tâches, comme `pids.max` d'un
cgroup, comptent chaque thread.

## Relances probables

- **Pourquoi un serveur Java peut-il atteindre une limite de processus avec un seul
  PID ?** Parce que chaque thread est une tâche et compte dans `pids.max` et dans
  `RLIMIT_NPROC` ; voir [[proc-fork-impossible]].
- **Que devient un processus multithread après `execve` ?** Tous les threads sauf
  l'appelant sont détruits ; voir [[proc-exec-et-signaux]].
- **Comment voir quel thread consomme le CPU ?** `top -H -p <pid>` ou `pidstat -t -p <pid>`
  affichent une ligne par thread, avec son TID.

## Sources

- #link https://man7.org/linux/man-pages/man2/clone.2.html#DESCRIPTION — clone(2) : drapeaux CLONE_VM, CLONE_FILES, CLONE_SIGHAND et CLONE_THREAD ; les threads d'un groupe partagent le TGID, chacun a son TID.
- #link https://man7.org/linux/man-pages/man7/signal.7.html#DESCRIPTION — signal(7) : signal dirigé vers le processus, remis à un thread qui ne le bloque pas, ou dirigé vers un thread, comme SIGSEGV.
- #link https://man7.org/linux/man-pages/man5/proc_pid_task.5.html#DESCRIPTION — proc_pid_task(5) : un sous-dossier par thread dans `/proc/<pid>/task`, nommé par son TID.
- #link https://man7.org/linux/man-pages/man5/proc.5.html#DESCRIPTION — proc(5) : les dossiers `/proc/<tid>` ne sont pas visibles quand on parcourt `/proc`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#pid — cgroup-v2, contrôleur PID : les PID comptés sont des TID.
