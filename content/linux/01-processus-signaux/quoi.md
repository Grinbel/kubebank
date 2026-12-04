---
id: proc-quoi
titre: "Qu'est-ce qu'un processus, et que t'apprend `/proc/<pid>` sur lui ?"
niveau: 1
tags: [processus, proc, pid]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu vois un processus comme un objet du noyau avec un état précis, et
pas comme « un programme qui tourne ». Il attend le PID, le parent, les identités, la
mémoire, les descripteurs et le répertoire courant, et surtout que tu saches où les lire
sans outil. Ne connaître que `ps` et `top` inquiète.

## Réponse en 30 secondes

Un processus est une instance d'un programme en cours d'exécution, que le noyau suit avec
une structure à lui. Il a un identifiant, le PID, un parent, le PPID, des identités
utilisateur et groupe, un espace mémoire, une table de descripteurs de fichiers, un
répertoire courant et un état. Le noyau expose tout cela dans `/proc/<pid>`, un système de
fichiers virtuel : `status` résume l'identité et l'état, `cmdline` donne la ligne de
commande, `fd/` liste les fichiers ouverts, `maps` décrit la mémoire, `cwd` et `exe` sont
des liens vers le répertoire courant et le binaire. `ps` et `top` ne font que lire ces
fichiers.

## Comprendre

Voici le shell d'alice dans la VM de labo, connecté à un pseudo-terminal, dans le
répertoire `/tmp`. Son PID est 6509. Le répertoire `/proc/6509` ne correspond à rien sur le
disque : c'est le noyau qui fabrique son contenu au moment où tu le lis, à partir de la
structure qui décrit ce processus.

```diagram
type: blocks
caption: Chaque entrée de /proc/6509 est une vue sur une partie de la structure du noyau qui décrit le processus.
nodes:
  - {id: st, label: status, sub: "PID, PPID, Uid, état", at: [1, 1]}
  - {id: p, label: bash 6509, sub: "structure du noyau", at: [2, 1], style: accent}
  - {id: fd, label: "fd/0, 1, 2, 255", sub: "/dev/pts/0", at: [3, 1]}
  - {id: cmd, label: cmdline, sub: "bash --norc -i", at: [1, 2]}
  - {id: maps, label: maps, sub: "zones mémoire", at: [2, 2]}
  - {id: cwd, label: cwd et exe, sub: "/tmp, /usr/bin/bash", at: [3, 2]}
edges:
  - p -> st
  - p -> fd
  - p -> cmd
  - p -> maps
  - p -> cwd
```

Le fichier `status` est le plus lisible. Quand alice tape `grep … /proc/self/status`,
`self` désigne le processus qui lit, donc `grep` lui-même : la sortie montre `Pid: 6510` et
`PPid: 6509`, parce que le shell a créé `grep` comme enfant. La ligne `Uid` porte quatre
valeurs, l'identité réelle, effective, sauvegardée et celle du système de fichiers ; elles
valent toutes 1001 parce qu'alice n'a lancé aucun programme setuid. `State: R (running)`
dit que `grep` tournait au moment de lire son propre état, ce qui est logique. `VmRSS`
compte la mémoire physique effectivement occupée, et `Threads` le nombre de fils
d'exécution.

Le dossier `fd/` contient un lien symbolique par descripteur ouvert. Les descripteurs 0, 1
et 2 sont l'entrée, la sortie et l'erreur standard, et ils pointent tous vers
`/dev/pts/0`, le terminal d'alice. Le descripteur 255 est une copie que bash ouvre pour son
usage interne ; sous `strace`, on le voit s'en servir pour piloter le terminal, par
exemple `ioctl(255, TIOCSPGRP, …)` pour choisir le groupe de premier plan. C'est ici que tu
trouves quel fichier un processus tient ouvert, même s'il a été supprimé du disque.

`maps` liste les zones de l'espace d'adressage virtuel : le binaire `/usr/bin/bash` y
apparaît en plusieurs morceaux, en lecture seule pour les données (`r--p`) et en lecture et
exécution pour le code (`r-xp`). `cmdline` contient les arguments séparés par des octets
nuls, d'où le `tr '\0' ' '` pour les lire. `environ`, construit de la même façon, n'est
lisible que par un processus qui aurait le droit de tracer celui-ci, en pratique son
propriétaire ou root, parce qu'il contient souvent des secrets.

Le reste du dossier sert au diagnostic avancé : `limits` pour les limites de ressources,
`cgroup` pour le groupe de contrôle, `oom_score` pour le choix de l'OOM killer, `wchan` et
`stack` pour savoir où un processus attend dans le noyau, `task/` pour ses threads, `ns/`
pour ses namespaces. Tous ces outils, `ps`, `top`, `lsof`, `pgrep`, lisent ces mêmes
fichiers ; savoir les lire directement te sert dans un conteneur minimal où aucun de ces
outils n'est installé.

## Vérifie-le toi-même

Ouvre un shell dans la VM. Prédis d'abord : en lisant `/proc/self/status` avec `grep`, quel
PID verras-tu, celui du shell ou un autre ?

```bash
echo $$
grep -E '^(Name|State|Tgid|Pid|PPid|Uid|Gid|Threads|VmRSS|FDSize)' /proc/self/status
```

- `$$` : variable du shell qui contient son propre PID.
- `grep -E` : motif en expression régulière étendue, ici une alternative entre parenthèses.
- `^(Name|…)` : ne garde que les lignes qui commencent par l'un de ces champs.

```console
6509
Name:	grep
State:	R (running)
Tgid:	6510
Pid:	6510
PPid:	6509
Uid:	1001	1001	1001	1001
Gid:	1002	1002	1002	1002
FDSize:	256
VmRSS:	    2156 kB
Threads:	1
```

`self` a désigné `grep`, dont le parent est le shell 6509. Regarde maintenant le shell
lui-même.

```bash
ls -l /proc/$$/fd /proc/$$/cwd /proc/$$/exe
```

- `ls -l` : format long, qui affiche la cible des liens symboliques après `->`.

```console
lrwxrwxrwx 1 alice alice 0 Dec  4 08:41 /proc/6509/cwd -> /tmp
lrwxrwxrwx 1 alice alice 0 Dec  4 08:41 /proc/6509/exe -> /usr/bin/bash

/proc/6509/fd:
total 0
lrwx------ 1 alice alice 64 Dec  4 08:41 0 -> /dev/pts/0
lrwx------ 1 alice alice 64 Dec  4 08:41 1 -> /dev/pts/0
lrwx------ 1 alice alice 64 Dec  4 08:41 2 -> /dev/pts/0
lrwx------ 1 alice alice 64 Dec  4 08:41 255 -> /dev/pts/0
```

```bash
tr '\0' ' ' < /proc/$$/cmdline; echo
head -4 /proc/$$/maps
```

- `tr '\0' ' '` : remplace les octets nuls qui séparent les arguments par des espaces.
- `head -4` : n'affiche que les quatre premières lignes.

```console
bash --norc -i 
557f559f0000-557f55a1f000 r--p 00000000 fe:01 365                        /usr/bin/bash
557f55a1f000-557f55ae8000 r-xp 0002f000 fe:01 365                        /usr/bin/bash
557f55ae8000-557f55b20000 r--p 000f8000 fe:01 365                        /usr/bin/bash
557f55b20000-557f55b24000 r--p 00130000 fe:01 365                        /usr/bin/bash
```

Chaque ligne de `maps` donne une plage d'adresses, les droits, le décalage dans le fichier,
le périphérique `fe:01`, le numéro d'inode 365 et le fichier projeté.

## Idée reçue

« `/proc` est un dossier de fichiers de journal que le système écrit régulièrement. »
Rien n'y est stocké : `/proc` est un système de fichiers virtuel, et chaque lecture
interroge le noyau à l'instant même. C'est pourquoi les tailles affichées par `ls -l` y
valent souvent 0, et pourquoi `/proc/self` change de sens selon le processus qui le lit.

## Relances probables

- **Comment un shell crée-t-il le processus `grep` que tu viens de voir ?** Par `fork`
  puis `execve`, ce qui explique que `grep` ait le shell pour parent ; c'est le sujet de
  [[proc-fork-exec]].
- **Que signifient les lettres de `State` ?** R, S, D, T et Z sont les états de
  l'ordonnanceur, lisibles aussi dans la colonne STAT de `ps` ; voir [[proc-etats]].
- **Pourquoi `/proc/<pid>/environ` d'un autre utilisateur est-il illisible ?** Son accès
  est réservé au propriétaire du processus et aux processus qui ont le droit de le tracer,
  parce que l'environnement transporte souvent des mots de passe et des jetons.

## Sources

- #link https://man7.org/linux/man-pages/man5/proc_pid_status.5.html#DESCRIPTION — proc_pid_status(5) : champs `Pid`, `PPid`, `Uid` (réel, effectif, sauvegardé, système de fichiers), `State`, `VmRSS`, `Threads` et les masques de signaux.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html#DESCRIPTION — proc_pid_fd(5) : un lien symbolique par descripteur ouvert dans `/proc/<pid>/fd`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_environ.5.html#DESCRIPTION — proc_pid_environ(5) : l'accès à `environ` est soumis au contrôle d'accès de ptrace en mode lecture.
- #link https://man7.org/linux/man-pages/man5/proc.5.html#DESCRIPTION — proc(5) : `/proc` est un pseudo-système de fichiers qui sert d'interface aux structures du noyau ; `/proc/self` désigne le processus appelant.
