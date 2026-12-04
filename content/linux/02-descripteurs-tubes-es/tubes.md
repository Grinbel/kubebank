---
id: fd-tubes
titre: "Comment fonctionne un tube, et pourquoi yes | head -1 se termine-t-il ?"
niveau: 2
tags: [tube, sigpipe, eof, pipestatus]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les quatre règles d'un tube : un tampon de taille finie,
une lecture qui bloque quand il est vide, une fin de fichier quand plus personne ne peut
écrire, et un signal SIGPIPE quand plus personne ne peut lire. Il attend que tu expliques
le code 141. Dire que `head` « tue » `yes`, ou qu'un tube stocke tout ce qu'on y écrit,
inquiète.

## Réponse en 30 secondes

Un tube est un tampon dans le noyau, avec une extrémité d'écriture et une extrémité de
lecture, chacune vue comme un descripteur. Sur Linux, sa capacité par défaut est de
65 536 octets. Le lecteur bloque quand le tube est vide, l'écrivain bloque quand il est
plein. Quand tous les descripteurs d'écriture sont fermés, la lecture renvoie zéro octet,
ce qui signifie fin de fichier. Quand tous les descripteurs de lecture sont fermés, la
prochaine écriture déclenche le signal SIGPIPE, qui termine l'écrivain par défaut. Dans
`yes | head -1`, `head` lit une ligne et sort ; l'écriture suivante de `yes` reçoit
SIGPIPE, et bash affiche 141, soit 128 plus 13, le numéro de SIGPIPE.

## Comprendre

Lance `yes | head -1` dans la VM de labo, puis lis le statut de chaque commande du
pipeline dans le tableau `PIPESTATUS` de bash.

```console
$ yes | head -1; echo "${PIPESTATUS[@]}"
y
141 0
```

`head` a réussi avec 0. `yes`, qui écrit des `y` sans fin, s'est arrêté avec 141. Bash
code ainsi une mort par signal : 128 plus le numéro du signal, et SIGPIPE porte le
numéro 13 sur Linux. `yes` n'a donc pas terminé de lui-même ; le noyau l'a arrêté.

```diagram
type: sequence
caption: head lit une ligne et ferme le tube ; la prochaine écriture de yes ne trouve plus de lecteur et reçoit SIGPIPE.
actors: ["yes", tube, head, bash]
steps:
  - yes -> tube: write 8192 octets
  - tube -> head: read, reçoit des « y »
  - head -> head: affiche une ligne, sort
  - note tube: plus aucun lecteur
  - "yes => tube: write échoue, EPIPE"
  - tube --> yes: SIGPIPE, mort du processus
  - == fin du pipeline ==
  - "yes --> bash: tué par le signal 13, statut 141"
  - head --> bash: statut 0
```

Le mécanisme suit les règles de `pipe(7)`. Le shell crée le tube avec l'appel système
`pipe()`, qui rend deux descripteurs. Il fait de l'extrémité d'écriture la sortie
standard de `yes`, et de l'extrémité de lecture l'entrée standard de `head`, puis ferme
ses propres copies. `yes` écrit par blocs de 8 192 octets. Quand le tube est plein,
`write()` bloque jusqu'à ce que `head` lise : c'est la contre-pression, qui empêche un
écrivain rapide de remplir la mémoire.

`head -1` lit, affiche la première ligne et se termine, ce qui ferme la dernière
extrémité de lecture. À l'étape 4, l'écriture de `yes` trouve un tube sans lecteur. Le
noyau envoie alors SIGPIPE au processus écrivain, et l'action par défaut de ce signal est
de le terminer. Un programme qui ignore SIGPIPE ne meurt pas, mais son `write()` échoue
avec l'erreur `EPIPE`, qu'il doit traiter. C'est utile à un serveur réseau, qui ne veut
pas mourir parce qu'un client a fermé sa connexion.

La fin de fichier suit la règle symétrique. Un lecteur qui trouve le tube vide bloque
tant qu'au moins un descripteur d'écriture reste ouvert, quelque part. Il ne reçoit la
fin de fichier, un `read()` qui renvoie 0, qu'une fois toutes les copies de l'extrémité
d'écriture fermées. Une copie oubliée dans un autre processus suffit donc à bloquer un
pipeline pour toujours, comme le montre [[fd-eof-bloque]].

La capacité de 65 536 octets vaut seize pages de 4 Kio. Un programme peut la lire ou la
changer avec `fcntl()` et `F_GETPIPE_SZ` ou `F_SETPIPE_SZ`, jusqu'à la limite de
`/proc/sys/fs/pipe-max-size`, 1 Mio par défaut. Un tube n'a pas de nom ni de position :
c'est un flux d'octets sans frontières de messages, sur lequel `lseek()` est impossible.

## Vérifie-le toi-même

Trace les écritures de `yes` pendant le même pipeline, et prédis les deux dernières
lignes de la trace avant de la lire.

```bash
strace -e trace=write -o /srv/lr02/trace yes | head -1
tail -4 /srv/lr02/trace
```

- `strace -e trace=write` : ne trace que l'appel système `write`.
- `-o /srv/lr02/trace` : écrit la trace dans ce fichier, pour qu'elle ne se mêle pas au
  tube ni à l'écran.
- `head -1` : lit et affiche une seule ligne.
- `tail -4` : affiche les quatre dernières lignes du fichier.

```console
write(1, "y\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\n"..., 8192) = 8192
write(1, "y\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\ny\n"..., 8192) = -1 EPIPE (Broken pipe)
--- SIGPIPE {si_signo=SIGPIPE, si_code=SI_USER, si_pid=11797, si_uid=1000} ---
+++ killed by SIGPIPE +++
```

La dernière écriture échoue avec `EPIPE`, le signal arrive, et le processus meurt.
Mesure ensuite la capacité d'un tube neuf, de deux façons.

```bash
python3 -c 'import os,fcntl; r,w=os.pipe(); print(fcntl.fcntl(w, fcntl.F_GETPIPE_SZ))'
```

- `python3 -c` : exécute le programme Python donné sur la ligne.
- `os.pipe()` : crée un tube et rend ses deux descripteurs, lecture puis écriture.
- `fcntl.F_GETPIPE_SZ` : demande au noyau la capacité du tube.

```console
65536
```

```bash
python3 -c 'import os; r,w=os.pipe(); os.set_blocking(w,False); n=0
try:
    while True: n+=os.write(w,b"x")
except BlockingIOError as e: print(n, e)'
```

- `os.set_blocking(w,False)` : met l'extrémité d'écriture en mode non bloquant, pour
  qu'une écriture dans un tube plein échoue au lieu d'attendre.
- `os.write(w,b"x")` : écrit un octet ; la boucle compte les octets acceptés.

```console
65536 [Errno 11] Resource temporarily unavailable
```

Personne ne lit, donc le tube accepte exactement 65 536 octets, puis l'écriture suivante
échoue avec `EAGAIN`, l'erreur 11, au lieu de bloquer.

## Idée reçue

« Un tube garde tout ce qu'on y écrit, le lecteur lira plus tard. » Un tube contient au
plus sa capacité, 64 Kio par défaut. Au-delà, l'écrivain s'arrête et attend le lecteur.
C'est voulu : le producteur avance au rythme du consommateur, et rien ne s'accumule en
mémoire.

## Relances probables

- **Comment savoir si une commande au milieu d'un pipeline a échoué ?** Le statut d'un
  pipeline est celui de la dernière commande. `PIPESTATUS` donne chaque statut, et
  `set -o pipefail` fait échouer le pipeline si une commande échoue ; avec lui,
  `yes | head -1` renvoie 141.
- **Pourquoi un pipeline reste-t-il parfois bloqué alors que l'écrivain a fini ?** Une
  autre copie de l'extrémité d'écriture reste ouverte, voir [[fd-eof-bloque]].
- **Deux écrivains dans le même tube mélangent-ils leurs lignes ?** Pas tant que chaque
  écriture fait au plus `PIPE_BUF`, 4 096 octets, voir [[fd-ecriture-atomique]].

## Sources

- #link https://man7.org/linux/man-pages/man7/pipe.7.html — pipe(7) : lecture bloquante sur un tube vide, écriture bloquante sur un tube plein ; fin de fichier quand toutes les extrémités d'écriture sont fermées ; SIGPIPE puis EPIPE sans lecteur ; capacité de 16 pages, 65 536 octets ; `pipe-max-size` à 1 Mio par défaut ; flux d'octets sans `lseek`.
- #link https://man7.org/linux/man-pages/man7/signal.7.html — signal(7) : SIGPIPE porte le numéro 13 sur x86, et son action par défaut est de terminer le processus.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS — bash(1), EXIT STATUS : une commande terminée par le signal N a pour statut 128+N.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_GRAMMAR — bash(1), SHELL GRAMMAR, « Pipelines » : le statut d'un pipeline est celui de la dernière commande, sauf avec l'option `pipefail`.
- #link https://man7.org/linux/man-pages/man2/fcntl.2.html#DESCRIPTION — fcntl(2) : `F_GETPIPE_SZ` et `F_SETPIPE_SZ` lisent et changent la capacité d'un tube.
