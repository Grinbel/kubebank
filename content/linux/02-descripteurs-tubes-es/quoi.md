---
id: fd-quoi
titre: "Qu'est-ce qu'un descripteur de fichier ?"
niveau: 1
tags: [descripteur, proc, open]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'il y a derrière le petit entier que renvoie `open()` :
une table propre au processus, une description de fichier ouverte partagée dans le noyau,
puis l'objet lui-même. Il attend que tu saches le montrer dans `/proc`. Répondre « c'est
un pointeur vers le fichier » sans parler de la position courante ni de la table du
processus inquiète, parce que tout le reste du chapitre en découle.

## Réponse en 30 secondes

Un descripteur de fichier est un petit entier propre à un processus. Il indexe la table
des descripteurs de ce processus, et chaque case pointe vers une description de fichier
ouverte, un objet du noyau qui garde la position courante et les drapeaux d'ouverture,
comme écriture seule ou ajout en fin. Cette description pointe à son tour vers l'objet
réel : un inode de fichier, une socket, un tube ou un terminal. Par convention, 0 est
l'entrée standard, 1 la sortie standard et 2 la sortie d'erreur. Le noyau donne toujours
le plus petit numéro libre. Je le vois dans `/proc/PID/fd` pour la cible, et dans
`/proc/PID/fdinfo` pour la position et les drapeaux.

## Comprendre

Dans un terminal de la VM de labo, ouvre deux fichiers dans le shell lui-même avec
`exec 3>/srv/lr02/x` puis `exec 4>>/srv/lr02/journal`, et liste les descripteurs du shell.

```console
$ ls -l /proc/$$/fd
total 0
lrwx------ 1 admin admin 64 Dec  4 08:42 0 -> /dev/pts/0
lrwx------ 1 admin admin 64 Dec  4 08:42 1 -> /dev/pts/0
lrwx------ 1 admin admin 64 Dec  4 08:42 2 -> /dev/pts/0
lrwx------ 1 admin admin 64 Dec  4 08:42 255 -> /dev/pts/0
l-wx------ 1 admin admin 64 Dec  4 08:42 3 -> /srv/lr02/x
l-wx------ 1 admin admin 64 Dec  4 08:42 4 -> /srv/lr02/journal
```

Les numéros 0, 1 et 2 visent le terminal `/dev/pts/0` : c'est la convention qui permet
à tout programme d'écrire sur sa sortie standard sans savoir où elle mène. Le numéro 255
est un descripteur que bash ouvre pour son propre usage : le terminal dans un shell
interactif, le fichier du script quand il exécute un script. Son manuel déconseille
d'ailleurs les numéros au-delà de 9 pour cette raison. Les numéros 3 et 4 sont ceux que tu viens de demander ; ils ne sont ouverts qu'en
écriture, d'où le `l-wx`.

```diagram
type: blocks
caption: Le numéro n'est qu'un index ; la position et les drapeaux vivent dans la description de fichier ouverte, qui mène à l'inode.
nodes:
  - {id: fd3, label: "fd 3", at: [1, 1], style: accent}
  - {id: fd4, label: "fd 4", at: [1, 2]}
  - {id: d3, label: "description", sub: "pos 7, O_WRONLY", at: [2, 1]}
  - {id: d4, label: "description", sub: "pos 0, O_WRONLY|O_APPEND", at: [2, 2]}
  - {id: i3, label: "inode 262150", sub: "/srv/lr02/x", at: [3, 1], style: store}
  - {id: i4, label: "inode 262151", sub: "/srv/lr02/journal", at: [3, 2], style: store}
groups:
  - {label: "table du processus bash", from: [1, 1], to: [1, 2]}
  - {label: "table système des fichiers ouverts", from: [2, 1], to: [2, 2]}
edges:
  - fd3 => d3
  - fd4 -> d4
  - d3 -> i3
  - d4 -> i4
```

Le schéma montre trois étages, parce que le noyau sépare trois choses. La table des
descripteurs appartient au processus : le numéro 3 de ton shell n'a aucun rapport avec
le numéro 3 d'un autre processus. Chaque appel à `open()` crée ensuite une description
de fichier ouverte, une entrée de la table système des fichiers ouverts, que le noyau
appelle `struct file`. Elle garde la position courante, appelée offset, et les drapeaux
d'état. Enfin, la description mène à l'objet réel, ici un inode, c'est-à-dire la fiche
du fichier sur le disque avec son numéro.

`/proc/PID/fdinfo/N` montre le contenu de la description. Le fichier 3 affiche
`flags: 0100001`, soit `O_WRONLY` (1) plus `O_LARGEFILE` (0100000), que le noyau ajoute
lui-même à toute ouverture sur une machine 64 bits. Le fichier 4, ouvert par `>>`, ajoute `O_APPEND`
(02000) et affiche `0102001`. Après `printf bonjour >&3`, la position passe de 0 à 7,
parce que l'écriture fait avancer l'offset de la description.

Cette séparation explique des comportements qui surprennent. Deux descripteurs copiés
l'un de l'autre, par `dup()` ou par un `fork()`, partagent la même description, donc la
même position. Deux `open()` du même fichier créent deux descriptions, donc deux
positions indépendantes. Et la description tient l'inode vivant : un fichier supprimé
mais encore ouvert garde ses données tant qu'un descripteur le vise.

Le même mécanisme sert pour tout ce qui se lit et s'écrit. Une socket réseau, un tube ou
un terminal ont aussi un descripteur, et `read()` et `write()` s'y appliquent de la même
façon, ce qui permet au shell de brancher un programme sur un fichier ou sur un autre
programme sans que ce programme le sache.

## Vérifie-le toi-même

Ouvre un fichier dans ton shell. Avant de regarder, prédis le numéro qu'il recevra et la
position courante juste après l'ouverture.

```bash
exec 3>/srv/lr02/x
exec 4>>/srv/lr02/journal
```

- `exec 3>/srv/lr02/x` : sans commande, `exec` applique la redirection au shell lui-même
  et laisse le descripteur 3 ouvert en écriture, fichier tronqué.
- `exec 4>>/srv/lr02/journal` : même chose pour le descripteur 4, en mode ajout.

```bash
cat /proc/$$/fdinfo/3
cat /proc/$$/fdinfo/4
```

- `$$` : le PID du shell courant, développé par bash avant de lancer `cat`.
- `/proc/$$/fdinfo/3` : position, drapeaux, montage et inode de la description visée par
  le descripteur 3.

```console
pos:	0
flags:	0100001
mnt_id:	29
ino:	262150
```

```console
pos:	0
flags:	0102001
mnt_id:	29
ino:	262151
```

La position est 0 et la seule différence de drapeaux est `O_APPEND`. Écris maintenant sept
octets par le descripteur 3, puis relis la position et le numéro d'inode du fichier.

```bash
printf bonjour >&3
grep pos /proc/$$/fdinfo/3
ls -i /srv/lr02/x
```

- `>&3` : envoie la sortie standard de `printf` vers le descripteur 3 déjà ouvert.
- `grep pos` : ne garde que la ligne de la position.
- `ls -i` : affiche le numéro d'inode devant le nom.

```console
pos:	7
262150 /srv/lr02/x
```

La position a avancé de la taille écrite, et l'inode du fichier est bien celui de
`fdinfo`. Ferme les deux descripteurs et vérifie qu'il ne reste que ceux du départ.

```bash
exec 3>&- 4>&-
ls /proc/$$/fd
```

- `3>&-` : ferme le descripteur 3 ; `4>&-` fait de même pour le 4.

```console
0  1  2  255
```

## Idée reçue

« Le descripteur contient la position dans le fichier. » Le descripteur n'est qu'un
index. La position vit dans la description de fichier ouverte, et c'est pour cela qu'un
parent et son enfant qui partagent une description avancent dans le fichier ensemble,
comme le montre [[fd-heritage-fork]].

## Relances probables

- **Quel numéro reçoit le prochain fichier ouvert ?** Le plus petit numéro libre du
  processus. Pour imposer un numéro précis, comme 1 pour une redirection, le shell copie
  le descripteur avec `dup2()`, voir [[fd-redirections]].
- **Combien de descripteurs un processus peut-il ouvrir ?** Autant que sa limite
  `RLIMIT_NOFILE`, souvent 1024 en souple ; au-delà, `open()` échoue avec `EMFILE`, voir
  [[fd-trop-de-fichiers]].
- **Que montre `/proc/PID/fd` pour un tube ou une socket ?** Un lien de la forme
  `pipe:[inode]` ou `socket:[inode]`, puisqu'il n'y a pas de chemin. Ce numéro d'inode
  permet de retrouver la connexion dans `/proc/net/` ou avec `ss`.

## Sources

- #link https://man7.org/linux/man-pages/man2/open.2.html#NOTES — open(2), NOTES : chaque `open()` crée une description de fichier ouverte qui garde l'offset et les drapeaux d'état ; `dup()` et `fork()` donnent des descripteurs qui la partagent.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), DESCRIPTION : le descripteur renvoyé est le plus petit numéro non ouvert du processus ; rôle de `O_WRONLY` et de `O_APPEND`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fdinfo.5.html — proc_pid_fdinfo(5) : champs `pos` (offset en décimal), `flags` (mode d'accès et drapeaux d'état en octal), `mnt_id` et `ino`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html — proc_pid_fd(5) : une entrée par descripteur ouvert, sous forme de lien symbolique vers le fichier réel.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#REDIRECTION — bash(1), REDIRECTION : avec `exec`, les redirections s'appliquent au shell courant ; `n>&-` ferme le descripteur n ; les numéros au-delà de 9 peuvent entrer en conflit avec ceux du shell.
- #link https://github.com/torvalds/linux/blob/v6.12/fs/open.c — Noyau Linux 6.12, fs/open.c : `force_o_largefile()` ajoute `O_LARGEFILE` aux drapeaux de toute ouverture sur une architecture 64 bits.
- #link https://github.com/torvalds/linux/blob/v6.12/include/uapi/asm-generic/fcntl.h — Noyau Linux 6.12, fcntl.h : valeurs octales `O_WRONLY` 1, `O_APPEND` 02000, `O_LARGEFILE` 0100000.
