---
id: iso-pid-namespace
titre: "Pourquoi le processus principal d'un conteneur est-il PID 1, et qu'est-ce que ça change ?"
niveau: 2
tags: [namespaces, pid, init, signaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un processus porte un PID différent dans chaque namespace
PID dont il fait partie, et que le PID 1 d'un namespace hérite des devoirs d'init. Il
attend les deux conséquences pratiques : les orphelins à récolter et les signaux ignorés
sans gestionnaire. Ne pas savoir expliquer un conteneur qui met tout son délai de grâce à
s'arrêter est le signal d'alarme.

## Réponse en 30 secondes

Un namespace PID renumérote les processus à partir de 1, et le premier processus qui y
naît devient l'init de ce namespace. Le même processus garde aussi son PID de l'hôte : le
champ `NSpid` de `/proc/PID/status` donne la liste de ses numéros, un par niveau. Être PID 1
change deux choses. Tout orphelin du namespace est rattaché à lui, donc s'il n'appelle
jamais `wait()`, les enfants terminés restent zombies. Et le noyau ne lui délivre un
signal envoyé par un autre membre du namespace, ou par l'hôte, que s'il a installé un
gestionnaire pour ce signal : un `SIGTERM` est simplement ignoré. Seuls `SIGKILL` et
`SIGSTOP` venus de l'hôte passent toujours. Si ce PID 1 meurt, le noyau tue tout le
namespace.

## Comprendre

Dans la VM de labo, un `unshare` lance `sh`, qui démarre `sleep 1000` en arrière-plan,
crée un sous-shell qui lance `sleep 2` puis se termine, et se remplace enfin par
`sleep 600`. Vu de l'hôte, `sleep 600` est le PID 16832. Vu de l'intérieur, c'est le PID 1,
et `sleep 1000` est le PID 2. Dès que `sleep 2` se termine, un troisième enfant apparaît en
état `Z`, zombie, rattaché à `sleep 600`.

```diagram
type: blocks
caption: Le même processus porte un PID par namespace ; le sleep 2 orphelin a été rattaché au PID 1 du namespace, qui ne le récolte jamais.
nodes:
  - {id: init, label: systemd, sub: "PID 1 de l'hôte", at: [1, 1], style: muted}
  - {id: unshare, label: unshare, sub: "PID 16830", at: [1, 2]}
  - {id: s600, label: sleep 600, sub: "16832 dehors, 1 dedans", at: [2, 2], style: accent}
  - {id: s1000, label: sleep 1000, sub: "16833 dehors, 2 dedans", at: [3, 1]}
  - {id: zombie, label: "[sleep] Z", sub: "16835 dehors, 4 dedans", at: [3, 3]}
groups:
  - {label: "namespace PID de l'hôte", from: [1, 1], to: [1, 2]}
  - {label: "namespace PID neuf", from: [2, 1], to: [3, 3]}
edges:
  - init -> unshare
  - unshare -> s600: fork
  - s600 -> s1000
  - s600 --> zombie: orphelin adopté
```

Le zombie s'explique par le rattachement des orphelins. Le sous-shell qui avait lancé
`sleep 2` s'est terminé avant lui, donc `sleep 2` est devenu orphelin. Le noyau rattache
un orphelin au PID 1 de son namespace, et non à systemd. Quand `sleep 2` se termine, il
attend que son nouveau parent lise son code de sortie avec `wait()`. Or `sleep` n'a jamais
été écrit pour cela, donc l'entrée reste dans la table des processus. Un conteneur qui
lance des scripts ou des sous-processus avec un programme ordinaire en PID 1 accumule ainsi
des zombies.

Les signaux suivent une règle à part. Le noyau protège l'init d'un namespace : un signal
envoyé par un autre membre du namespace, même root, ou par un processus d'un namespace
ancêtre, n'est délivré que si l'init a installé un gestionnaire pour ce signal. Le masque
`SigCgt` de `sleep 600` vaut zéro, il n'intercepte rien, donc `kill -TERM 1` lancé de
l'intérieur et `kill -TERM 16832` lancé de l'hôte n'ont aucun effet. L'action par défaut,
qui serait de terminer, ne s'applique pas à un init. Seuls `SIGKILL` et `SIGSTOP` envoyés
depuis un namespace ancêtre sont forcés.

C'est ce qui se passe quand Kubernetes arrête un conteneur dont le PID 1 ne gère pas
`SIGTERM` : le kubelet fait envoyer `SIGTERM` au processus principal, le signal est
ignoré, le délai de grâce s'écoule, puis `SIGKILL` part. Quand ce `SIGKILL` tue le PID 1, le noyau envoie
`SIGKILL` à tous les autres processus du namespace, et plus aucun processus ne peut y
naître. La parade est de mettre en PID 1 un programme qui installe ses gestionnaires et
récolte ses enfants, ou un init minimal qui le fait pour lui.

## Vérifie-le toi-même

Lance le scénario dans une unité transitoire.

```bash
sudo systemd-run --unit lr08-pid unshare --fork --pid --mount-proc sh -c "sleep 1000 & (sleep 2 &); exec sleep 600"
systemctl show -p MainPID --value lr08-pid
```

- `--unit` : donne un nom fixe à l'unité transitoire, pour la retrouver ensuite.
- `-c` : `sh -c` exécute la chaîne qui suit comme une commande du shell.
- `--fork --pid --mount-proc` : un namespace PID neuf, dont le premier processus est l'enfant de `unshare`, avec un `/proc` qui ne montre que ce namespace.
- `(sleep 2 &)` : un sous-shell lance `sleep 2` puis se termine aussitôt, ce qui rend `sleep 2` orphelin.
- `systemctl show -p MainPID --value` : affiche seulement le PID principal de l'unité, ici `unshare`.

```console
Running as unit: lr08-pid.service; invocation ID: ffe29d2097de48d193c0f743e9183bb9
16830
```

Attends quelques secondes et prédis l'état du `sleep 2` terminé.

```bash
ps --forest -o pid,ppid,stat,cmd -s 16830
```

- `--forest` : dessine l'arbre des processus.
- `-o pid,ppid,stat,cmd` : choisit les colonnes, dont l'état `STAT`.
- `-s 16830` : sélectionne les processus de la session 16830, celle de `unshare`.

```console
    PID    PPID STAT CMD
  16830       1 Ss   /usr/bin/unshare --fork --pid --mount-proc sh -c sleep 1000 & (sleep 2 &); exec sleep 600
  16832   16830 S     \_ sleep 600
  16833   16832 S         \_ sleep 1000
  16835   16832 Z         \_ [sleep] <defunct>
```

Lis les numéros de chaque processus dans chaque namespace, puis la vue intérieure.

```bash
grep NSpid /proc/16832/status /proc/16833/status
sudo nsenter -t 16832 -p -m ps -e -o pid,ppid,stat,cmd
```

- `NSpid` : la liste des PID du processus, du namespace de l'hôte au plus imbriqué.
- `nsenter -t 16832 -p -m` : exécute `ps` dans les namespaces PID et mount de `sleep 600`.
- `-e` : tous les processus visibles.

```console
/proc/16832/status:NSpid:	16832	1
/proc/16833/status:NSpid:	16833	2
    PID    PPID STAT CMD
      1       0 S    sleep 600
      2       1 S    sleep 1000
      4       1 Z    [sleep] <defunct>
      5       0 R    ps -e -o pid,ppid,stat,cmd
```

Vérifie ensuite que `sleep 600` n'intercepte aucun signal, et envoie-lui `SIGTERM` de
l'intérieur puis de l'hôte.

```bash
grep -E "^Sig(Ign|Cgt)" /proc/16832/status
sudo nsenter -t 16832 -p -m kill -TERM 1; echo "code $?"
sudo kill -TERM 16832; sleep 1; ps -o pid,stat,cmd -p 16832
```

- `grep -E` : active les expressions régulières étendues, pour l'alternative `(Ign|Cgt)`.
- `SigCgt` : le masque des signaux interceptés ; `SigIgn` : celui des signaux ignorés.
- `kill -TERM 1` : envoie `SIGTERM` au PID 1, vu de l'intérieur du namespace.
- `echo "code $?"` : affiche le code de retour de la commande précédente.
- `ps -o pid,stat,cmd -p 16832` : affiche ce processus s'il existe encore.

```console
SigIgn:	0000000000001000
SigCgt:	0000000000000000
code 0
    PID STAT CMD
  16832 S    sleep 600
```

`SigIgn` ne contient que le bit de `SIGPIPE`, que systemd fait ignorer par défaut. Les deux
`kill` réussissent, mais le signal est écarté : `sleep 600` vit toujours. Termine avec
`SIGKILL` depuis l'hôte.

```bash
sudo kill -KILL 16832; sleep 1; ps -o pid,stat,cmd -p 16830,16832,16833,16835; echo "code $?"
```

- `kill -KILL` : envoie `SIGKILL`, qui ne peut être ni intercepté ni ignoré.

```console
    PID STAT CMD
code 1
```

Plus aucun des quatre processus n'existe : la mort du PID 1 a emporté `sleep 1000`, le
zombie et `unshare`. Efface l'échec de l'unité avec `sudo systemctl reset-failed lr08-pid`.

## Idée reçue

« `kill -9` n'est pas nécessaire, root peut toujours tuer un processus avec `SIGTERM`. »
Les droits de root ne changent rien ici : la page pid_namespaces(7) précise que la
protection de l'init s'applique même aux processus privilégiés. Sans gestionnaire, le PID 1
d'un namespace ignore `SIGTERM`, quel que soit l'émetteur.

## Relances probables

- **Pourquoi `unshare` reste-t-il hors du namespace ?** Un processus ne change jamais de
  namespace PID ; seul son premier enfant entre dans le nouveau, d'où `--fork`. Voir
  [[iso-namespaces]].
- **Comment entrer dans le namespace PID d'un conteneur pour y lancer `ps` ?** Avec
  `nsenter -t PID -p -m`, le `-m` étant nécessaire pour voir son `/proc` ; voir
  [[iso-nsenter]].
- **Qu'a de particulier le PID 1 de la machine elle-même ?** Les mêmes protections
  contre les signaux et le même rôle de récolte des orphelins ; voir [[proc-pid1]].
- **Que fait Kubernetes à l'arrêt d'un Pod ?** Il envoie `SIGTERM`, attend le délai de
  grâce puis envoie `SIGKILL` ; voir [[pod-arret-sans-perte]].

## Sources

- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html#DESCRIPTION — pid_namespaces(7), « The namespace init process » : rattachement des orphelins, `SIGKILL` à tout le namespace quand l'init meurt, signaux délivrés seulement avec un gestionnaire, même pour un processus privilégié, et `SIGKILL` ou `SIGSTOP` forcés depuis un namespace ancêtre.
- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : `NSpid`, un identifiant par namespace PID, et les masques `SigIgn` et `SigCgt`.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), « OPTIONS » : `--fork` et `--mount-proc`.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination — Pod Lifecycle, « Termination of Pods » : `SIGTERM` au processus principal de chaque conteneur, puis `SIGKILL` à l'expiration du délai de grâce.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.exec.html#IgnoreSIGPIPE= — systemd.exec(5), version 257, `IgnoreSIGPIPE=` : vrai par défaut, `SIGPIPE` est ignoré par les processus lancés.
