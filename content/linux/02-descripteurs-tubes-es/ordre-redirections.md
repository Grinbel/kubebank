---
id: fd-ordre-redirections
titre: "Pourquoi cmd 2>&1 > f laisse-t-il les erreurs à l'écran ?"
niveau: 2
tags: [redirection, shell, dup2, ordre]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que les redirections s'appliquent de gauche à droite et que
`2>&1` est une copie, pas un lien. C'est la question classique pour distinguer celui qui
recopie des formules de celui qui comprend le mécanisme. Répondre « les deux écrivent
dans f » ou « c'est un bug de bash » inquiète.

## Réponse en 30 secondes

Le shell applique les redirections dans l'ordre où elles sont écrites, de gauche à
droite. `2>&1` fait du descripteur 2 une copie de ce que vise le descripteur 1 à cet
instant précis. Dans `cmd 2>&1 > f`, au moment de la copie, le 1 vise encore le terminal :
le 2 vise donc le terminal. Ensuite `> f` redirige seulement le 1 vers le fichier, et le 2
ne suit pas, puisque ce n'était pas un lien. Dans `cmd > f 2>&1`, le 1 vise déjà le
fichier quand la copie a lieu, et les deux sortent dans `f`. On le voit avec `strace`,
où les deux `dup2` apparaissent dans un ordre différent.

## Comprendre

Dans la VM de labo, demande à `ls` un chemin absent et un chemin présent, ce qui produit
une erreur et une sortie normale, puis écris les deux ordres.

```console
$ ls /absent / 2>&1 > f
ls: cannot access '/absent': No such file or directory
$ head -3 f
/:
bin
boot
```

Avec le premier ordre, l'erreur s'affiche à l'écran et le fichier ne contient que la
liste. Avec le second, `ls /absent / > f 2>&1`, l'écran reste vide et le fichier commence
par l'erreur.

```console
$ ls /absent / > f 2>&1
$ head -3 f
ls: cannot access '/absent': No such file or directory
/:
bin
```

```diagram
type: blocks
caption: État des descripteurs juste avant execve ; avec 2>&1 en premier, le 2 a copié le terminal avant que le 1 parte vers f.
nodes:
  - {id: a1, label: "fd 1", at: [1, 1]}
  - {id: a2, label: "fd 2", at: [1, 2], style: accent}
  - {id: af, label: "fichier f", at: [2, 1], style: store}
  - {id: at, label: "terminal", sub: "/dev/pts/0", at: [2, 2], style: ext}
  - {id: b1, label: "fd 1", at: [3, 1]}
  - {id: b2, label: "fd 2", at: [3, 2]}
  - {id: bf, label: "fichier f", at: [4, 1], style: store}
  - {id: bt, label: "terminal", sub: "/dev/pts/0", at: [4, 2], style: ext}
groups:
  - {label: "cmd 2>&1 > f : erreurs à l'écran", from: [1, 1], to: [2, 2]}
  - {label: "cmd > f 2>&1 : tout dans f", from: [3, 1], to: [4, 2]}
edges:
  - a1 -> af: "2e : > f"
  - a2 => at: "1re : copie du 1"
  - b1 -> bf: "1re : > f"
  - b2 -> bf: "2e : copie du 1"
```

La cause tient en deux faits. Le premier : le manuel de bash dit que les redirections
sont traitées dans l'ordre où elles apparaissent, de gauche à droite. Le second : `2>&1`
s'exécute comme l'appel système `dup2(1, 2)`, qui fait du descripteur 2 une copie du
descripteur 1. Une copie vise la même description de fichier ouverte que l'original au
moment de l'appel, puis vit sa vie. Quand le 1 est ensuite redirigé vers un autre fichier,
seule sa case de la table change ; la case du 2 continue de viser l'ancienne cible.

Prends le premier ordre pas à pas. Au départ, 1 et 2 visent le terminal. `2>&1` copie le 1
dans le 2 : rien ne change, le 2 vise toujours le terminal. Puis `> f` ouvre `f` et le
place en 1. Résultat : 1 vers `f`, 2 vers le terminal. Dans le second ordre, `> f` place
d'abord `f` en 1, puis `2>&1` copie ce 1, qui vise déjà `f`. Résultat : les deux vers `f`.

Le même principe explique pourquoi `cmd 2>&1 | grep` fonctionne. Le tube n'est pas une
redirection comme les autres : le shell branche le descripteur 1 sur le tube avant de
traiter les redirections de la commande. Quand `2>&1` arrive, le 1 vise déjà le tube, et
les erreurs y entrent aussi.

Cet ordre permet aussi des montages volontaires. `3>&1 1>&2 2>&3` échange les sorties
standard et d'erreur en passant par un troisième descripteur, comme on échange deux
variables avec une variable temporaire. Dans la VM,
`ls /absent / 3>&1 1>&2 2>&3 >/dev/null | grep -c cannot` affiche `1` : seule l'erreur
entre dans le tube, et la liste normale part vers `/dev/null`. Le principe est toujours
le même : chaque copie prend l'état courant.

## Vérifie-le toi-même

Prédis l'ordre des deux `dup2` pour chaque écriture, puis trace-les.

```bash
strace -f -e trace=openat,dup2 bash -c 'ls /absent / 2>&1 > /srv/lr02/f' 2>&1 | grep -E 'dup2|srv'
```

- `strace -f` : trace les appels système, y compris ceux des processus enfants.
- `-e trace=openat,dup2` : ne garde que l'ouverture et la duplication de descripteurs.
- `2>&1 | grep` : envoie la trace, écrite par `strace` sur sa sortie d'erreur, dans le
  tube, pour la filtrer.
- `grep -E 'dup2|srv'` : ne garde que les lignes contenant `dup2` ou le chemin du fichier.

```console
[pid  8728] dup2(1, 2)                  = 2
[pid  8728] openat(AT_FDCWD, "/srv/lr02/f", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 3
[pid  8728] dup2(3, 1)                  = 1
```

La copie du 1 dans le 2 a lieu avant l'ouverture du fichier. Relance avec
`> /srv/lr02/f 2>&1` à la place.

```console
[pid  8734] openat(AT_FDCWD, "/srv/lr02/f", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 3
[pid  8734] dup2(3, 1)                  = 1
[pid  8734] dup2(1, 2)                  = 2
```

Cette fois, le fichier est placé en 1 d'abord, et la copie arrive ensuite. Vérifie enfin
le cas du tube, en comptant les lignes d'erreur que `grep` reçoit.

```bash
ls /absent 2>&1 | grep -c cannot
ls /absent | grep -c cannot
```

- `grep -c cannot` : affiche le nombre de lignes qui contiennent `cannot`.

```console
1
```

```console
ls: cannot access '/absent': No such file or directory
0
```

Avec `2>&1`, l'erreur passe dans le tube et `grep` la compte. Sans, elle part au terminal
et `grep` ne reçoit rien.

## Idée reçue

« `> f 2>&1` et `2>&1 > f` sont deux façons d'écrire la même chose. » Le manuel de bash
donne précisément cet exemple pour dire le contraire : la seconde forme n'envoie que la
sortie standard dans le fichier, parce que la sortie d'erreur a été copiée avant.

## Relances probables

- **Comment écrire plus court la forme correcte ?** `&> f`, propre à bash, équivaut à
  `> f 2>&1`. Dans un script `sh` portable, garde la forme longue.
- **Pourquoi le tube est-il traité avant ?** Le shell crée le tube et branche les
  descripteurs de chaque côté avant d'appliquer les redirections de la commande, voir
  [[fd-tubes]].
- **Que fait vraiment le shell pour une redirection ?** Il ouvre et duplique dans le
  processus enfant, avant `execve`, voir [[fd-redirections]].

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#REDIRECTION — bash(1), REDIRECTION : traitement de gauche à droite, et l'exemple `ls > dirlist 2>&1` contre `ls 2>&1 > dirlist`, où la sortie d'erreur a été copiée avant la redirection de la sortie standard.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_GRAMMAR — bash(1), SHELL GRAMMAR, « Pipelines » : la connexion de la sortie standard au tube est faite avant toute redirection précisée par la commande.
- #link https://man7.org/linux/man-pages/man2/dup.2.html#DESCRIPTION — dup(2) : `dup2()` fait de newfd une copie de oldfd ; les deux descripteurs partagent ensuite la description de fichier ouverte.
