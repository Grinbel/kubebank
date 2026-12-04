---
id: proc-fork-exec
titre: "Comment un shell lance-t-il une commande ?"
niveau: 1
tags: [processus, fork, execve, wait]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les trois appels système dans l'ordre, `fork`, `execve` puis `wait`, et ce
que chacun garde ou change. Il regarde si tu sais pourquoi `cd` ne peut pas être un
programme externe. Dire « le shell exécute la commande » sans parler de duplication ni de
remplacement montre que le modèle de processus Unix n'est pas acquis.

## Réponse en 30 secondes

Le shell appelle `fork`, qui crée un enfant presque identique à lui : même code, copie de
la mémoire, mêmes descripteurs ouverts, mais un nouveau PID. Dans l'enfant, le shell
applique les redirections puis appelle `execve`, qui remplace le programme par `/usr/bin/ls`
en gardant le PID et les descripteurs. Pendant ce temps, le parent attend avec `wait`, qui
lui rend le code de sortie et libère l'entrée de l'enfant. Une commande interne comme `cd`
ne passe pas par ce chemin : elle doit modifier le répertoire courant du shell lui-même, ce
qu'un enfant ne peut pas faire pour son parent.

## Comprendre

Voici ce que trace `strace` quand bash exécute `ls >/dev/null; cd /srv; echo fin` dans la
VM de labo, en ne gardant que les appels liés aux processus.

```diagram
type: sequence
caption: Le shell se duplique, l'enfant devient ls par execve en gardant son PID, et le parent récolte sa fin avec wait4.
actors: [bash 6702, enfant 6703, noyau]
steps:
  - bash 6702 -> noyau: clone(SIGCHLD), le fork
  - noyau --> enfant 6703: copie de bash, PID 6703
  - bash 6702 -> noyau: wait4(-1), bloque
  - enfant 6703 => noyau: execve("/usr/bin/ls")
  - note enfant 6703: même PID, programme ls
  - enfant 6703 -> noyau: exit_group(0)
  - noyau --> bash 6702: SIGCHLD, wait4 rend 6703
  - bash 6702 -> bash 6702: cd /srv et echo, sans fork
```

La première ligne intéressante est `clone(... flags=...|SIGCHLD)`. Tu cherchais `fork`, et
tu lis `clone`, parce que la fonction `fork()` de la glibc appelle l'appel système `clone`
avec des options qui reproduisent exactement le comportement de `fork`. Le drapeau
`SIGCHLD` demande au noyau de prévenir le parent par ce signal quand l'enfant se terminera.
L'enfant reçoit un nouveau PID, 6703, et une copie de l'espace mémoire du parent. Cette
copie est paresseuse : les pages ne sont dupliquées que si l'un des deux écrit dedans, ce
qui rend `fork` rapide même pour un gros processus.

Dans l'enfant, bash ouvre `/dev/null` sur le descripteur 1, puis appelle
`execve("/usr/bin/ls", ["ls"], …)`. `execve` charge le nouveau programme dans le même
processus : le code et la mémoire de bash disparaissent, mais le PID 6703, les descripteurs
ouverts et le répertoire courant restent. C'est pour cela que la redirection est faite
avant `execve` : `ls` hérite simplement d'un descripteur 1 qui pointe déjà vers
`/dev/null`, sans savoir qu'une redirection a eu lieu.

Le parent, lui, a appelé `wait4(-1, …)` et reste bloqué. Quand `ls` appelle `exit_group(0)`,
le noyau garde une petite entrée pour l'enfant mort, envoie `SIGCHLD` au parent et réveille
`wait4`, qui renvoie 6703 et le statut `WEXITSTATUS(s) == 0`. Ce statut devient `$?` dans le
shell. Entre la mort de l'enfant et le `wait` du parent, l'enfant est un zombie, ce que
développe [[proc-zombie]].

Ensuite, `cd /srv` et `echo fin` ne produisent aucun `clone`. Ce sont des commandes internes
du shell, exécutées dans son propre processus. Pour `echo`, c'est un gain de temps. Pour
`cd`, c'est une obligation : le répertoire courant est un attribut de chaque processus, et
un enfant qui changerait le sien n'aurait aucun effet sur celui du shell.

Bash connaît aussi un raccourci. Quand la chaîne passée à `bash -c` ne contient qu'une
commande simple, sans redirection, il saute le `fork` et appelle directement `execve` : le
processus bash devient `ls`. La seconde trace de la section suivante le montre. Ce
raccourci explique qu'un `bash -c 'mon-serveur'` en tête d'un conteneur laisse
`mon-serveur` en PID 1, alors qu'un `bash -c 'mon-serveur > log'` garde bash comme parent.

## Vérifie-le toi-même

Prédis combien de `clone` tu verras pour trois commandes, dont deux internes.

```bash
strace -f -e trace=process bash -c 'ls >/dev/null; cd /srv; echo fin'
```

- `strace` : affiche les appels système d'un programme.
- `-f` : suit aussi les enfants créés par `fork` ou `clone`.
- `-e trace=process` : ne garde que les appels de gestion des processus (`clone`, `execve`,
  `wait4`, `exit_group`…).
- `bash -c '…'` : lance un bash non interactif qui exécute la chaîne donnée.

```console
execve("/usr/bin/bash", ["bash", "-c", "ls >/dev/null; cd /srv; echo fin"], 0x7fffdddaf728 /* 17 vars */) = 0
clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|CLONE_CHILD_SETTID|SIGCHLDstrace: Process 6703 attached
, child_tidptr=0x7feaa1d5be50) = 6703
[pid  6702] wait4(-1,  <unfinished ...>
[pid  6703] execve("/usr/bin/ls", ["ls"], 0x558d2929c4e0 /* 17 vars */) = 0
[pid  6703] exit_group(0)               = ?
[pid  6703] +++ exited with 0 +++
<... wait4 resumed>[{WIFEXITED(s) && WEXITSTATUS(s) == 0}], 0, NULL) = 6703
--- SIGCHLD {si_signo=SIGCHLD, si_code=CLD_EXITED, si_pid=6703, si_uid=1001, si_status=0, si_utime=0, si_stime=0} ---
wait4(-1, 0x7ffe2ff2c250, WNOHANG, NULL) = -1 ECHILD (No child processes)
fin
exit_group(0)                           = ?
+++ exited with 0 +++
```

Un seul `clone`, pour `ls`. Le second `wait4`, avec `WNOHANG`, vérifie sans bloquer qu'il
ne reste aucun enfant à récolter. Compare avec une commande unique, sans redirection.

```bash
strace -f -e trace=process bash -c 'ls' 2>&1 >/dev/null
```

- `2>&1 >/dev/null` : envoie la trace de `strace`, écrite sur l'erreur standard, vers
  l'écran, et jette la sortie de `ls`.

```console
execve("/usr/bin/bash", ["bash", "-c", "ls"], 0x7ffd83e70ba8 /* 17 vars */) = 0
execve("/usr/bin/ls", ["ls"], 0x55cc1d008450 /* 17 vars */) = 0
exit_group(0)                           = ?
+++ exited with 0 +++
```

Deux `execve` dans le même processus et aucun `clone` : bash s'est remplacé par `ls`.

## Idée reçue

« `fork` copie toute la mémoire du processus, donc c'est lent pour un gros programme. »
Le noyau ne copie que les tables de pages et marque les pages en copie sur écriture : une
page n'est dupliquée qu'au moment où le parent ou l'enfant écrit dedans. Un `fork` suivi
d'un `execve` immédiat ne copie presque rien.

## Relances probables

- **Que garde `execve`, et que perd-il ?** Le PID, les descripteurs sans close-on-exec et
  les signaux ignorés restent ; les gestionnaires de signaux et la mémoire disparaissent.
  C'est le sujet de [[proc-exec-et-signaux]].
- **Que se passe-t-il si le parent n'appelle jamais `wait` ?** L'enfant mort reste un
  zombie, visible avec l'état `Z` ; voir [[proc-zombie]].
- **Pourquoi `fork` peut-il échouer ?** Parce qu'une limite du nombre de tâches est
  atteinte, par utilisateur, par cgroup ou pour tout le système ; voir
  [[proc-fork-impossible]].

## Sources

- #link https://man7.org/linux/man-pages/man2/fork.2.html#NOTES — fork(2), NOTES : copie sur écriture des pages, et le `fork()` de la glibc qui appelle `clone(2)` avec le seul drapeau SIGCHLD.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : le programme est remplacé dans le même processus, le PID est conservé et les descripteurs restent ouverts sauf close-on-exec.
- #link https://man7.org/linux/man-pages/man2/wait.2.html#DESCRIPTION — wait(2) : le parent attend le changement d'état de l'enfant, et l'appel libère ses ressources.
