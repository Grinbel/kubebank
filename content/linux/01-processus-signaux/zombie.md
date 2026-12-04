---
id: proc-zombie
titre: "Qu'est-ce qu'un zombie, et pourquoi `kill -9` ne le fait-il pas disparaître ?"
niveau: 2
tags: [processus, zombie, wait, signaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un zombie est déjà mort, et donc qu'aucun signal ne peut
l'atteindre. Il attend la bonne correction : agir sur le parent, pas sur le zombie. Il
écoute aussi si tu mesures le danger réel, qui n'est pas la mémoire mais l'épuisement des
PID. Proposer de redémarrer la machine pour quelques zombies inquiète.

## Réponse en 30 secondes

Un zombie est un processus terminé dont le parent n'a pas encore appelé `wait`. Le noyau a
déjà libéré sa mémoire et ses fichiers, mais il garde une petite entrée avec le PID et le
statut de sortie, pour que le parent puisse lire ce statut. `ps` l'affiche avec l'état `Z`
et la mention `<defunct>`. `kill -9` n'y fait rien, parce qu'il n'y a plus de programme à
tuer. La correction se fait sur le parent : corriger son code pour qu'il appelle `wait`, ou
le tuer. Ses zombies passent alors au PID 1, qui les récolte aussitôt. Quelques zombies ne
coûtent rien ; des milliers épuisent les PID.

## Comprendre

Le script Python `/srv/lr01/zombie.py` crée un enfant qui se termine tout de suite avec le
code 3, puis le parent dort dix minutes sans jamais appeler `wait`.

```text
import os, time
pid = os.fork()
if pid == 0:
    os._exit(3)          # l'enfant meurt tout de suite avec le code 3
time.sleep(600)          # le parent dort sans jamais appeler wait()
```

Une seconde après le lancement, `ps` montre le parent 7325 endormi et son enfant 7327 en
`Z`, entre crochets avec `<defunct>`.

```console
    PID    PPID STAT COMMAND         COMMAND
   7325    7324 S    python3         python3 /srv/lr01/zombie.py
   7327    7325 Z    python3         [python3] <defunct>
```

Quand l'enfant a appelé `_exit(3)`, le noyau a fait presque tout le travail de fin : il a
fermé ses descripteurs, rendu sa mémoire et retiré ses projections. Il ne peut cependant
pas effacer l'entrée du processus, parce que le parent a le droit de demander plus tard
comment son enfant est mort. Il garde donc le PID, le code de sortie 3 et les compteurs de
ressources, et envoie SIGCHLD au parent pour le prévenir. Tant que le parent n'appelle pas
`wait`, cette entrée reste. Les crochets autour du nom sont la façon dont `ps` signale
qu'il n'a pas pu lire les arguments : il n'y a plus d'espace mémoire où les trouver.

```diagram
type: blocks
caption: Le zombie ne réagit plus à aucun signal ; il disparaît quand son parent meurt et que le PID 1, son nouveau parent, le récolte.
nodes:
  - {id: k, label: kill -9 7327, sub: "aucun effet", at: [1, 1], style: ext}
  - {id: z, label: python3 7327, sub: "Z, code 3", at: [2, 1], style: accent}
  - {id: p, label: python3 7325, sub: "dort, pas de wait", at: [3, 1]}
  - {id: k2, label: kill 7325, sub: "SIGTERM au parent", at: [4, 1], style: ext}
  - {id: init, label: systemd PID 1, sub: "adopte et récolte", at: [2, 2]}
edges:
  - k --> z: ignoré
  - p -- z: parent
  - k2 -> p
  - init -> z: wait
```

`kill -9 7327` réussit du point de vue de la commande, sans erreur, mais le zombie reste
exactement le même. Un signal est une demande adressée au code d'un processus vivant, et
ce code n'existe plus. Même SIGKILL, que rien ne peut bloquer, n'a pas de cible.

La seule action utile vise le parent. Quand `kill 7325` termine le parent, ses enfants
deviennent orphelins et le noyau les rattache au PID 1, ou au plus proche ancêtre
déclaré comme récupérateur. `systemd`, en PID 1, appelle `wait` sur tout enfant qui meurt,
et le zombie disparaît dans la demi-seconde. Si le parent est un service important, on
préfère corriger son code : appeler `wait` ou `waitpid` dans le gestionnaire de SIGCHLD,
ou déclarer SIGCHLD ignoré, ce qui demande au noyau de ne pas créer de zombies du tout.

Le coût d'un zombie est faible : `/proc/7327/status` ne contient même plus de ligne
`VmRSS`. Le danger est ailleurs. Chaque zombie occupe un PID et compte dans la limite de tâches
de son cgroup : lancé dans un scope systemd de la VM, ce même script affiche
`pids.current` à 2, alors que `systemd-cgls` n'y liste qu'un processus vivant. Un service qui crée des
enfants en boucle sans les récolter finit par provoquer l'erreur
`fork: Resource temporarily unavailable`, décrite dans [[proc-fork-impossible]].

## Vérifie-le toi-même

Prédis l'état du PID 7327 après `kill -9`, puis après la mort de son parent.

```bash
python3 /srv/lr01/zombie.py >/dev/null 2>&1 &
P=$!; sleep 1
ps -o pid,ppid,stat,comm,args --ppid $P -p $P
grep -E '^(State|VmRSS|VmSize)' /proc/$(pgrep -P $P)/status
```

- `$!` : le PID de la dernière commande lancée en arrière-plan, ici le parent.
- `--ppid $P` : sélectionne les enfants de `$P` ; `-p $P` ajoute le parent lui-même.
- `-o pid,ppid,stat,comm,args` : colonnes affichées ; `args` montre la ligne de commande
  complète, d'où le `<defunct>`.
- `pgrep -P $P` : affiche le PID des enfants de `$P`.
- `grep -E` : motif en expression régulière étendue, pour l'alternative entre parenthèses.

```console
State:	Z (zombie)
```

Seule la ligne `State` sort : le zombie n'a plus de mémoire à décrire. Envoie SIGKILL au
zombie, puis SIGTERM au parent.

```bash
Z=$(pgrep -P $P)
kill -9 $Z; sleep 0.5; ps -o pid,ppid,stat,comm -p $Z
kill $P; sleep 0.5; ps -o pid,ppid,stat,comm -p $Z,$P; echo "rc=$?"
```

- `kill -9` : envoie SIGKILL, le signal numéro 9.
- `kill $P` : sans option, envoie SIGTERM.
- `-p $Z,$P` : liste de PID séparés par une virgule.
- `rc=$?` : le code de retour de `ps`, qui vaut 1 quand aucun processus ne correspond.

```console
    PID    PPID STAT COMMAND
   7327    7325 Z    python3
    PID    PPID STAT COMMAND
rc=1
```

Le zombie a survécu à SIGKILL, puis les deux PID ont disparu dès que le parent est mort.

## Idée reçue

« Les zombies consomment de la mémoire et ralentissent la machine. » Un zombie n'a plus
d'espace mémoire ni de fichiers ouverts, et il ne reçoit jamais de temps CPU. Il ne coûte
qu'une entrée dans la table des processus ; le risque n'apparaît qu'en grand nombre, quand
les PID ou la limite de tâches s'épuisent.

## Relances probables

- **Qui récolte les zombies dans un conteneur ?** Le PID 1 du conteneur, qui est souvent
  l'application elle-même et ne le fait pas ; c'est l'objet de [[proc-pid1]].
- **Que devient précisément l'enfant quand son parent meurt ?** Il est rattaché au PID 1
  ou à un récupérateur déclaré, et son PPID change ; voir [[proc-orphelin]].
- **Comment un programme évite-t-il les zombies ?** En appelant `waitpid` dans son
  gestionnaire de SIGCHLD, ou en réglant SIGCHLD sur « ignoré », ce qui demande au noyau
  de récolter les enfants à sa place.

## Sources

- #link https://man7.org/linux/man-pages/man2/wait.2.html#NOTES — wait(2), NOTES : le zombie garde le PID, le statut et l'usage des ressources ; il occupe une entrée de la table des processus ; à la mort du parent, il est adopté par init ou par le récupérateur le plus proche, qui le récolte ; SIGCHLD ignoré évite les zombies.
- #link https://man7.org/linux/man-pages/man3/exit.3.html#DESCRIPTION — exit(3) : l'enfant terminé devient un zombie dont l'entrée n'est libérée qu'au `waitpid` du parent, et SIGCHLD est envoyé au parent.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1) : l'état Z, « defunct (zombie) process, terminated but not reaped by its parent ».
