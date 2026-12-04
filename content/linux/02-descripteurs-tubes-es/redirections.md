---
id: fd-redirections
titre: "Que font >, >>, <, 2> et 2>&1 ?"
niveau: 1
tags: [redirection, shell, dup2, strace]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qui fait le travail d'une redirection : le shell, pas la
commande. Il attend les appels système `open` et `dup2`, faits dans le processus enfant
juste avant `execve`. Croire que `ls` reçoit le nom du fichier et écrit dedans lui-même
montre qu'on n'a jamais regardé une redirection avec `strace`.

## Réponse en 30 secondes

Une redirection est une instruction au shell. Avant de lancer la commande, il crée un
processus enfant, et dans cet enfant il ouvre le fichier puis place le descripteur obtenu
au bon numéro avec `dup2`. `>` ouvre en écriture et tronque, `>>` ouvre en ajout,
`<` ouvre en lecture sur le descripteur 0, `2>` vise le descripteur 2, et `2>&1` copie le
descripteur 1 dans le 2. Ensuite seulement, l'enfant appelle `execve` pour devenir la
commande. La commande trouve ses descripteurs 0, 1 et 2 déjà branchés et n'en sait rien :
c'est pour cela que n'importe quel programme peut écrire dans un fichier ou un tube sans
code particulier.

## Comprendre

Compare deux appels de `wc -l`, qui compte les lignes, dans la VM de labo.

```console
31 /etc/passwd
31
```

La première ligne vient de `wc -l /etc/passwd` : `wc` a reçu le nom en argument, l'a
ouvert lui-même et l'affiche. La seconde vient de `wc -l < /etc/passwd` : `wc` n'a reçu
aucun nom, il lit son entrée standard, que le shell a branchée sur le fichier. Le
programme ne connaît que le numéro 0, pas ce qui se trouve derrière.

Pour voir qui ouvre quoi, trace les appels système avec `strace` pendant que bash exécute
`ls / > /srv/lr02/o 2>&1`. Les appels utiles, numérotés comme sur le schéma, sont ceux du
processus enfant 8086.

```diagram
type: sequence
caption: Le shell ouvre et duplique les descripteurs dans l'enfant ; ls ne voit qu'un descripteur 1 et un descripteur 2 déjà branchés.
actors: [bash, enfant 8086, noyau]
steps:
  - bash -> enfant 8086: clone (fork)
  - enfant 8086 -> noyau: openat("/srv/lr02/o", O_TRUNC) = 3
  - enfant 8086 -> noyau: dup2(3, 1)
  - enfant 8086 -> noyau: close(3)
  - enfant 8086 -> noyau: dup2(1, 2)
  - enfant 8086 => noyau: execve("/usr/bin/ls")
  - note enfant 8086: devient ls, 1 et 2 visent o
```

L'ordre suit exactement le texte de la commande. À l'étape 2, `>` devient un `openat`
avec `O_WRONLY|O_CREAT|O_TRUNC` : le fichier est créé s'il manque et vidé s'il existe. Le
noyau rend le plus petit numéro libre, 3. À l'étape 3, `dup2(3, 1)` fait du descripteur 1
une copie du 3 : il vise désormais la même description de fichier ouverte, celle de `o`.
Le 3 ne sert plus et se ferme. À l'étape 5, `2>&1` devient `dup2(1, 2)` : le 2 devient une
copie de ce que vise le 1 à cet instant, donc `o` lui aussi. Ce « à cet instant » explique
pourquoi l'ordre des redirections compte, comme le détaille [[fd-ordre-redirections]].

Toutes ces opérations ont lieu dans l'enfant, après le `fork` et avant `execve`. Le shell
parent garde donc ses propres descripteurs intacts et retrouve son terminal dès que la
commande se termine. `execve` remplace le programme mais conserve la table des
descripteurs, sauf ceux marqués « fermer à l'exec ». C'est ce qui permet à `ls` de
démarrer avec ses descripteurs 1 et 2 déjà dirigés vers le fichier.

Les autres opérateurs suivent le même schéma. `>>` ouvre avec `O_APPEND`, ce qui place
chaque écriture en fin de fichier. `<` ouvre en lecture seule et place le résultat en 0.
`2>` ouvre le fichier et le place en 2. `&>` et `>&`, propres à bash, équivalent à
`> f 2>&1`. Une redirection qui échoue, par exemple vers un répertoire interdit,
empêche la commande de démarrer : avec `ls > /root/x` lancé par un compte ordinaire,
`strace` montre l'`openat` refusé par `EACCES`, le message
`bash: line 1: /root/x: Permission denied`, et aucun `execve` de `ls`.

## Vérifie-le toi-même

Lance une commande qui dure, avec ses trois descripteurs redirigés, et prédis les cibles
que tu verras dans `/proc`.

```bash
sleep 30 < /etc/hostname > /srv/lr02/o 2>> /srv/lr02/err &
ls -l /proc/$!/fd
```

- `< /etc/hostname` : branche l'entrée standard, le descripteur 0, sur ce fichier.
- `> /srv/lr02/o` : branche le descripteur 1 sur `o`, ouvert en écriture et tronqué.
- `2>> /srv/lr02/err` : branche le descripteur 2 sur `err`, ouvert en ajout.
- `&` : lance la commande en arrière-plan ; `$!` vaut alors son PID.
- `ls -l` : liste avec les détails ; pour un lien de `/proc/PID/fd`, la cible après la flèche.

```console
total 0
lr-x------ 1 admin admin 64 Dec  4 08:43 0 -> /etc/hostname
l-wx------ 1 admin admin 64 Dec  4 08:43 1 -> /srv/lr02/o
l-wx------ 1 admin admin 64 Dec  4 08:43 2 -> /srv/lr02/err
```

`sleep` n'a jamais entendu parler de ces fichiers, et pourtant ses trois descripteurs les
visent. Trace maintenant le shell pendant une redirection.

```bash
strace -f -e trace=openat,dup2,close,execve,clone bash -c 'ls / > /srv/lr02/o 2>&1'
```

- `strace` : affiche les appels système d'un programme et leur résultat.
- `-f` : suit aussi les processus enfants créés par `fork` ou `clone`.
- `-e trace=openat,dup2,close,execve,clone` : ne montre que ces appels système.
- `bash -c '…'` : lance un bash qui exécute la chaîne donnée puis se termine.

```console
execve("/usr/bin/bash", ["bash", "-c", "ls / > /srv/lr02/o 2>&1"], 0x7ffdd02c8148 /* 17 vars */) = 0
[…]
clone(child_stack=NULL, flags=CLONE_CHILD_CLEARTID|CLONE_CHILD_SETTID|SIGCHLDstrace: Process 8086 attached
, child_tidptr=0x7f75df616e50) = 8086
[pid  8086] openat(AT_FDCWD, "/srv/lr02/o", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 3
[pid  8086] dup2(3, 1)                  = 1
[pid  8086] close(3)                    = 0
[pid  8086] dup2(1, 2)                  = 2
[pid  8086] execve("/usr/bin/ls", ["ls", "/"], 0x56031b2ea2c0 /* 17 vars */) = 0
[…]
[pid  8086] +++ exited with 0 +++
```

Les lignes retirées sont le chargement des bibliothèques. Le fichier `o` est ouvert par
l'enfant 8086 avant `execve`, et `ls` ne l'ouvre jamais lui-même. Arrête enfin le
`sleep` avec `kill $!`.

## Idée reçue

« `2>&1` relie la sortie d'erreur à la sortie standard, pour toujours. » C'est une copie
faite une fois, au moment où le shell lit la redirection : `dup2(1, 2)` fait viser au 2
ce que vise le 1 à cet instant. Si le 1 change ensuite, le 2 ne suit pas.

## Relances probables

- **Pourquoi `cmd 2>&1 > f` n'envoie-t-il pas les erreurs dans `f` ?** Parce que la
  copie est faite avant que le 1 soit dirigé vers `f`, voir [[fd-ordre-redirections]].
- **Que devient un descripteur ouvert dans le shell après `execve` ?** Il est hérité par
  la commande, sauf s'il porte le drapeau « fermer à l'exec » ; c'est la source des
  fuites décrites dans [[fd-cloexec]].
- **Et `cmd1 | cmd2` ?** Le shell crée un tube, puis fait de son extrémité d'écriture le
  descripteur 1 du premier enfant et de son extrémité de lecture le descripteur 0 du
  second, voir [[fd-tubes]].

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#REDIRECTION — bash(1), REDIRECTION : les redirections sont traitées avant l'exécution, de gauche à droite ; `>`, `>>`, `<`, `[n]>&word` qui fait de n une copie d'un descripteur, et `&>` équivalent à `>word 2>&1`.
- #link https://man7.org/linux/man-pages/man2/dup.2.html#DESCRIPTION — dup(2) : `dup2(oldfd, newfd)` fait de newfd une copie de oldfd, qui partage la même description de fichier ouverte.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : les descripteurs restent ouverts à travers `execve`, sauf ceux marqués close-on-exec.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2) : `O_CREAT`, `O_TRUNC`, `O_APPEND`, et le plus petit numéro libre renvoyé.
