---
id: proc-pid1
titre: "Pourquoi le PID 1 est-il spécial, sur la machine comme dans un conteneur ?"
niveau: 3
tags: [pid1, namespaces, conteneurs, signaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend deux responsabilités et une protection : le PID 1 adopte les orphelins, il
doit récolter les zombies, et le noyau ne lui remet que les signaux pour lesquels il a un
gestionnaire. Il veut que tu en tires la conséquence pour les conteneurs : une application
lancée en PID 1 ignore SIGTERM et accumule les zombies. Citer `tini` ou `--init` sans
savoir pourquoi ne suffit pas.

## Réponse en 30 secondes

Le PID 1 d'un namespace de PID a deux rôles : il devient le parent de tous les orphelins
du namespace, et il doit les récolter avec `wait`, sinon ils restent zombies. Le noyau le
protège : les autres processus du namespace, même root, ne peuvent lui envoyer que les
signaux pour lesquels il a installé un gestionnaire. Depuis un namespace ancêtre, la même
règle vaut, sauf pour SIGKILL et SIGSTOP, qui sont remis de force. S'il meurt, le noyau tue
tout le namespace. Dans un conteneur, l'application devient souvent PID 1 : sans
gestionnaire de SIGTERM, elle ignore l'arrêt demandé, et elle ne récolte pas les zombies
de ses enfants. Un petit init comme `tini` règle les deux problèmes.

## Comprendre

Dans la VM, `unshare --pid --fork --mount-proc sleep 617` crée un namespace de PID dont le
premier processus est `sleep`. Vu de la machine, il porte le PID 8858 ; vu de l'intérieur,
il est le PID 1. On lui envoie quatre signaux, de l'intérieur puis de la machine.

```console
pid vu de l'hôte : 8858
NSpid:	8858	1
TERM de l'intérieur, rc=0
KILL de l'intérieur, rc=0
TERM depuis l'hôte, rc=0
    PID STAT COMMAND
   8858 S    sleep
bash: line 11:  8856 Killed                  unshare --pid --fork --mount-proc sleep 617
KILL depuis l'hôte : 8858 a disparu
```

La ligne `NSpid` donne les deux numéros du même processus, un par namespace. SIGTERM et
même SIGKILL envoyés de l'intérieur, par un root du même namespace, sont restés sans effet,
et `kill` a pourtant rendu 0 : le noyau a accepté l'envoi puis a jeté le signal. SIGTERM
depuis la machine n'a rien fait non plus. Seul SIGKILL venu du namespace parent a tué le
processus, et `unshare`, qui attendait son enfant, s'est terminé avec le même signal.

```diagram
type: blocks
caption: Le PID 1 d'un namespace ne reçoit que les signaux qu'il intercepte ; seuls SIGKILL et SIGSTOP venus d'un namespace ancêtre passent de force.
nodes:
  - {id: hote, label: namespace parent, sub: "kill -TERM 8858", at: [1, 1], style: ext}
  - {id: hotek, label: namespace parent, sub: "kill -KILL 8858", at: [1, 2], style: ext}
  - {id: init, label: sleep, sub: "PID 1 dedans, 8858 dehors", at: [2, 1], style: accent}
  - {id: fils, label: kill dedans, sub: "TERM ou KILL vers 1", at: [3, 1], style: ext}
  - {id: mort, label: terminé, sub: "namespace détruit", at: [2, 2], style: muted}
groups:
  - {label: "namespace de PID", from: [2, 1], to: [3, 1]}
edges:
  - hote --> init: jeté, pas de gestionnaire
  - fils --> init: jeté
  - hotek => mort: remis de force
```

Cette règle protège un vrai init. Systemd, ou n'importe quel init, ne doit jamais mourir
par accident, parce que sa mort entraîne celle de tout le namespace : le noyau envoie alors
SIGKILL à tous ses membres. Le noyau ne remet donc au PID 1 que les signaux pour lesquels
il a installé un gestionnaire, ce qui revient à ignorer toutes les actions par défaut,
« terminer » comprise.

Le second rôle se voit avec un PID 1 qui ne récolte pas. Si l'on remplace `sleep 617` par
`bash -c 'bash -c "sleep 1 &"; exec sleep 618'`, le bash intérieur meurt, son `sleep 1`
devient orphelin et passe au PID 1. Une seconde plus tard, il meurt à son tour, et comme le
`sleep 618` en PID 1 n'appelle jamais `wait`, il reste un zombie.

```console
    PID    PPID STAT COMMAND         COMMAND
      1       0 S    sleep           sleep 618
      3       1 Z    sleep           [sleep] <defunct>
      4       0 R    ps              ps -o pid,ppid,stat,comm,args -e
```

Dans un conteneur, c'est exactement la situation d'une application lancée directement en
PID 1. L'orchestrateur l'arrête avec SIGTERM, qu'elle ignore si elle n'a pas de
gestionnaire ; après le délai de grâce, il envoie SIGKILL depuis la machine, et elle meurt
sans avoir fermé ses connexions. Si elle lance des sous-processus, chaque orphelin mort
devient un zombie permanent. Un init minimal comme `tini`, intégré à Docker sous l'option
`--init`, se place en PID 1, relaie les signaux à l'application et récolte les zombies.
L'arrêt d'un Pod par Kubernetes est détaillé dans [[pod-arret-sans-perte]].

## Vérifie-le toi-même

En root dans la VM, crée le namespace, puis prédis l'effet de chaque signal.

```bash
unshare --pid --fork --mount-proc sleep 617 &
sleep 0.5; H=$(pgrep -f '^sleep 617$')
grep NSpid /proc/$H/status
nsenter -t $H -p -m ps -o pid,ppid,stat,comm -e
```

- `unshare --pid` : crée un nouveau namespace de PID.
- `--fork` : crée un enfant qui sera le PID 1 du namespace, au lieu d'y placer `unshare`.
- `--mount-proc` : remonte `/proc` dans un namespace de montage neuf, pour que `ps` à
  l'intérieur voie les bons PID.
- `nsenter -t $H -p -m` : exécute une commande dans les namespaces de PID et de montage du
  processus `$H`.
- `sleep 0.5` : laisse à `unshare` le temps de créer le `sleep` ; sans cette pause, `pgrep`
  part trop tôt et ne trouve rien.
- `pgrep -f` : cherche le motif dans la ligne de commande complète.
- `ps -o pid,ppid,stat,comm -e` : `-o` choisit les colonnes, `-e` liste tous les processus
  visibles, ici ceux du namespace.

```console
NSpid:	8858	1
    PID    PPID STAT COMMAND
      1       0 S    sleep
      2       0 R    ps
```

```bash
nsenter -t $H -p -m kill -TERM 1
nsenter -t $H -p -m kill -KILL 1
kill -TERM $H
ps -o pid,stat,comm -p $H
kill -KILL $H
```

- `kill -TERM 1` dans le namespace : vise le PID 1 depuis un membre du même namespace.
- `kill -TERM $H` : vise le même processus depuis le namespace parent.
- `ps -o pid,stat,comm -p $H` : `-o` choisit les colonnes, `-p` sélectionne le PID.

La sortie est celle de la section précédente : seul le dernier `kill -KILL` termine le
processus. Aucun init minimal n'est installé dans la VM, `command -v tini` ne trouve rien.

## Idée reçue

« Dans un conteneur, `kill -9 1` tue toujours l'application. » Lancé de l'intérieur du
conteneur, même en root, SIGKILL vers le PID 1 est jeté sans erreur. Il ne passe que
depuis la machine, c'est-à-dire depuis le namespace parent, ce que fait le moteur de
conteneurs après le délai d'arrêt.

## Relances probables

- **Comment rendre une application capable de recevoir SIGTERM en PID 1 ?** En installant
  un gestionnaire de SIGTERM dans son code, ou en la plaçant derrière un init minimal qui
  en a un et le relaie.
- **Pourquoi `bash -c 'mon-serveur'` en tête d'un conteneur ne protège-t-il pas ?** Bash
  remplace souvent son processus par la commande unique, qui se retrouve PID 1 ; voir
  [[proc-fork-exec]].
- **Que voit Kubernetes de tout cela ?** Le Pod partage parfois un seul namespace de PID
  entre conteneurs, avec un PID 1 commun ; voir [[pod-partage]].

## Sources

- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html#DESCRIPTION — pid_namespaces(7) : le PID 1 adopte les orphelins ; sa mort tue le namespace ; seuls les signaux qu'il intercepte lui sont remis, même par un processus privilégié, et SIGKILL et SIGSTOP venus d'un namespace ancêtre passent de force.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : le champ `NSpid` donne le PID du processus dans chaque namespace de PID dont il est membre.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1) : options `--pid`, `--fork` et `--mount-proc`.
- #link https://github.com/krallin/tini — tini, README : init minimal pour conteneurs qui récolte les zombies et relaie les signaux à l'enfant ; inclus dans Docker 1.13 et plus sous l'option `--init`.
