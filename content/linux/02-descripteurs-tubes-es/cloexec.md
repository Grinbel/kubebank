---
id: fd-cloexec
titre: "Pourquoi un descripteur « fuit »-il dans un processus enfant, et à quoi sert O_CLOEXEC ?"
niveau: 3
tags: [cloexec, execve, socket, fuite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que les descripteurs traversent `execve` par défaut, et que tu
reconnais les symptômes : un port encore occupé après la mort du serveur, un fichier
supprimé qui ne libère pas son espace, un tube qui ne voit jamais sa fin. Il attend
`O_CLOEXEC` ou `FD_CLOEXEC` comme remède, posé à l'ouverture. Répondre « il suffit de
tuer le serveur » sans chercher qui tient le port inquiète.

## Réponse en 30 secondes

Un processus enfant reçoit par `fork` une copie de tous les descripteurs du parent, et
`execve` les garde ouverts dans le nouveau programme, sauf ceux qui portent le drapeau
close-on-exec, « fermer à l'exec ». Si un serveur lance un programme auxiliaire sans ce
drapeau sur sa socket d'écoute, l'auxiliaire hérite de la socket. Quand le serveur meurt,
le port reste ouvert, tenu par l'enfant, et le redémarrage échoue avec « Address already
in use ». Le remède est d'ouvrir chaque descripteur avec `O_CLOEXEC`, ou `SOCK_CLOEXEC`
pour une socket, en un seul appel, ce qui évite aussi la course entre un `fcntl` et un
`fork` lancé par un autre thread.

## Comprendre

Dans la VM de labo, un petit serveur Python écoute sur 127.0.0.1:18007, lance `sleep 600`
comme programme auxiliaire, puis se termine. On a volontairement retiré le drapeau
close-on-exec de sa socket. Après sa mort, demande à `ss` qui écoute sur le port.

```console
State  Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess                          
LISTEN 0      128        127.0.0.1:18007      0.0.0.0:*    users:(("sleep",pid=15344,fd=3))
```

Le port est en écoute, et c'est `sleep` qui le tient, sur son descripteur 3. Relancer le
serveur échoue alors avec `OSError: [Errno 98] Address already in use`, même avec
l'option `SO_REUSEADDR`, parce que la socket d'écoute existe toujours.

```diagram
type: blocks
caption: La socket d'écoute a traversé fork et execve ; le serveur est mort, mais sleep la tient et bloque le redémarrage.
nodes:
  - {id: srv, label: "serveur python", sub: "terminé", at: [1, 1], style: muted}
  - {id: sl, label: "sleep 600", sub: "PID 15344, fd 3", at: [2, 1]}
  - {id: so, label: "socket LISTEN", sub: "127.0.0.1:18007", at: [3, 1], style: accent}
  - {id: neuf, label: "nouveau serveur", sub: "bind()", at: [3, 2], style: ext}
edges:
  - srv -> sl: fork puis execve
  - sl -> so: fd 3 hérité
  - neuf --> so: EADDRINUSE
```

Le mécanisme suit deux règles. La première vient de `fork()` : l'enfant reçoit une copie
de toute la table des descripteurs, y compris la socket d'écoute. La seconde vient
d'`execve()` : les descripteurs restent ouverts dans le nouveau programme, sauf ceux qui
portent le drapeau `FD_CLOEXEC`. `sleep` ne sait rien de cette socket et ne la fermera
jamais. Comme le noyau ne libère une socket qu'à la fermeture de son dernier descripteur,
elle survit au serveur.

Ce drapeau a une particularité : il appartient au descripteur, pas à la description de
fichier ouverte. Deux numéros qui partagent une description peuvent donc avoir des
réglages différents. On le pose de trois façons : à l'ouverture avec `O_CLOEXEC` pour
`open()`, `SOCK_CLOEXEC` pour `socket()` ou `accept4()`, `pipe2(…, O_CLOEXEC)` pour un
tube ; après coup avec `fcntl(fd, F_SETFD, FD_CLOEXEC)`. La première est la seule sûre
dans un programme à plusieurs threads, car entre `open()` et `fcntl()`, un autre thread
peut appeler `fork()` puis `execve()` et emporter le descripteur.

Python pose ce drapeau par défaut sur tout ce qu'il ouvre, ce qui se lit dans `fdinfo` :
une socket fraîche affiche `flags: 02000002`, soit `O_RDWR` plus `O_CLOEXEC` (02000000).
Après `set_inheritable(True)`, elle affiche `flags: 02`. Sans cette ligne, le même serveur
ne fuit pas : `ss` ne montre plus rien après sa mort, et il redémarre sans erreur. Le
langage C, lui, ne pose rien par défaut : c'est au programmeur d'ajouter le drapeau.

Le shell, enfin, ne marque pas les descripteurs que tu ouvres toi-même. Après
`exec 5>/srv/lr02/f`, toute commande lancée hérite du descripteur 5, ce qui peut garder
ouvert un fichier qu'on croyait fermé, ou empêcher la fin d'un tube.

## Vérifie-le toi-même

Copie le serveur dans la VM. Avant de le lancer en mode `fuite`, prédis quel processus
`ss` désignera comme propriétaire du port.

```bash
cat > /srv/lr02/serveur.py <<'EOF'
import socket, subprocess, sys
fuite = len(sys.argv) > 1 and sys.argv[1] == "fuite"
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", 18007))
s.listen()
if fuite:
    s.set_inheritable(True)              # retire FD_CLOEXEC, comme un programme C sans SOCK_CLOEXEC
subprocess.Popen(["sleep", "600"], close_fds=False)
print("serveur", "avec fuite" if fuite else "propre", "lance, puis meurt")
EOF
```

- `cat > fichier <<'EOF'` : écrit le texte placé entre les deux `EOF` dans le fichier.
- `close_fds=False` : demande à Python de ne pas fermer lui-même les descripteurs avant
  `execve`, pour laisser jouer le seul drapeau close-on-exec.

```bash
cd /srv/lr02
python3 serveur.py fuite
ss -ltnp 'sport = :18007'
python3 serveur.py fuite
```

- `ss -ltnp` : liste les sockets TCP en écoute ; `-l` en écoute, `-t` TCP, `-n` sans
  résolution de noms, `-p` avec le processus propriétaire.
- `'sport = :18007'` : ne garde que les sockets dont le port local est 18007.

```console
serveur avec fuite lance, puis meurt
State  Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess                          
LISTEN 0      128        127.0.0.1:18007      0.0.0.0:*    users:(("sleep",pid=15344,fd=3))
[…]
OSError: [Errno 98] Address already in use
```

Arrête le `sleep` par son PID, lu dans la sortie de `ss`, ici `kill 15344`. Relance en
mode propre, deux fois de suite.

```bash
python3 serveur.py
ss -ltnp 'sport = :18007'
python3 serveur.py && echo relance-ok
```

- `&& echo relance-ok` : n'affiche le message que si le serveur a réussi.

```console
serveur propre lance, puis meurt
State Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
serveur propre lance, puis meurt
relance-ok
```

Personne ne tient plus le port, et le serveur redémarre. Arrête enfin les deux `sleep`
lancés en mode propre.

```bash
pgrep -a -u admin -x sleep
```

- `pgrep -a` : affiche le PID et la ligne de commande des processus trouvés.
- `-u admin` : seulement ceux du compte `admin` ; `-x sleep` : nom exactement `sleep`.

```console
15355 sleep 600
15359 sleep 600
```

Termine avec `kill 15355 15359`, en visant les PID affichés, jamais un nom : un `pkill`
sur un nom aussi courant tuerait aussi les `sleep` des autres.

## Idée reçue

« Quand un processus meurt, ses ports sont libérés. » Le noyau libère une socket quand
son dernier descripteur se ferme, pas quand son créateur meurt. Un enfant qui a hérité
de la socket la garde ouverte, et `ss -p` le désigne.

## Relances probables

- **Pourquoi poser le drapeau à l'ouverture plutôt qu'avec `fcntl` ?** Entre les deux
  appels, un autre thread peut faire `fork` puis `execve` et emporter le descripteur ;
  `open(2)` décrit cette course comme la raison d'être d'`O_CLOEXEC`.
- **Et un tube hérité par erreur ?** Le lecteur ne voit jamais la fin de fichier tant que
  la copie de l'extrémité d'écriture reste ouverte, voir [[fd-eof-bloque]].
- **Comment trouver qui tient un port ou un fichier ?** `ss -ltnp`, `lsof` ou `fuser`,
  voir [[fd-qui-tient]].

## Sources

- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2) : par défaut, les descripteurs restent ouverts à travers `execve` ; ceux marqués close-on-exec sont fermés.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_CLOEXEC` : pose le drapeau à l'ouverture et évite la course entre `fcntl` et un `fork` suivi d'`execve` dans un autre thread.
- #link https://man7.org/linux/man-pages/man2/F_GETFD.2const.html — F_GETFD(2const) : `FD_CLOEXEC` est un drapeau du descripteur, lu et posé avec `F_GETFD` et `F_SETFD` ; il ferme le descripteur lors d'un `execve` réussi.
- #link https://man7.org/linux/man-pages/man2/dup.2.html#DESCRIPTION — dup(2) : deux descripteurs dupliqués ne partagent pas le drapeau close-on-exec, et `dup3()` accepte `O_CLOEXEC`.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#DESCRIPTION — fork(2) : l'enfant hérite de copies de tous les descripteurs du parent.
- #link https://man7.org/linux/man-pages/man2/socket.2.html#DESCRIPTION — socket(2) : `SOCK_CLOEXEC` dans le type passé à `socket()` pose le drapeau close-on-exec dès la création.
- #link https://man7.org/linux/man-pages/man7/socket.7.html — socket(7) : l'option `SO_REUSEADDR`.
- #link https://man7.org/linux/man-pages/man8/ss.8.html#OPTIONS — ss(8) : options `-l`, `-t`, `-n`, `-p` et filtres de port.
