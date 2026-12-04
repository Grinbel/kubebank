---
id: fd-epoll
titre: "E/S bloquantes, non bloquantes, multiplexées : comment un serveur suit-il 10 000 connexions ?"
niveau: 3
tags: [epoll, nonblock, poll, io-uring]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les trois manières d'attendre des données : bloquer sur un
descripteur, interroger sans bloquer et recevoir `EAGAIN`, ou demander au noyau lequel
de mille descripteurs est prêt. Il attend `epoll`, sa liste d'intérêt et sa liste des
prêts, et pourquoi il remplace `select` et `poll` à grande échelle. Répondre « un thread
par connexion » sans en voir le coût, ou ne pas savoir ce qu'est `EAGAIN`, inquiète.

## Réponse en 30 secondes

Par défaut, `read()` sur une socket vide bloque le thread. Avec `O_NONBLOCK`, il rend
tout de suite l'erreur `EAGAIN`, ce qui évite de bloquer mais oblige à réessayer. Le
multiplexage résout ce dilemme : un seul thread demande au noyau quels descripteurs sont
prêts. `select` et `poll` reçoivent la liste complète à chaque appel ; `select` est en plus
limité aux numéros inférieurs à 1024. `epoll` garde la liste d'intérêt dans le noyau, que
l'on remplit une fois avec `epoll_ctl`, puis `epoll_wait` ne rend que les descripteurs
prêts. C'est ce qui permet à un seul thread de suivre des milliers de connexions. io_uring va plus loin en soumettant les
opérations elles-mêmes par des files partagées avec le noyau.

## Comprendre

Regarde comment `systemd-journald`, le démon qui reçoit les journaux, attend ses
clients dans la VM de labo. Parmi ses descripteurs, le 5 est la socket
`/run/systemd/journal/dev-log`, où arrivent les messages de `logger` et de syslog, et le
7 est d'un genre particulier.

```console
lrwx------ 1 root root 64 Dec  4 08:39 /proc/325/fd/5 -> socket:[1708]
lrwx------ 1 root root 64 Dec  4 08:39 /proc/325/fd/7 -> anon_inode:[eventpoll]
```

Le descripteur 7 est une instance epoll. Son `fdinfo` liste chaque descripteur surveillé
sur une ligne `tfd`, avec le masque des événements attendus, ici 22 lignes.

```console
pos:	0
flags:	02000002
mnt_id:	17
ino:	140
tfd:       19 events:       19 data:     5619b63de0a0  pos:0 ino:ca8 sdev:9
[…]
tfd:        5 events:       19 data:     5619b63d5e90  pos:0 ino:6ac sdev:9
[…]
tfd:       18 events:       19 data:     5619b641dc70  pos:0 ino:1de56 sdev:9
```

Le masque `19`, en hexadécimal, vaut `EPOLLIN` (0x1), `EPOLLERR` (0x8) et `EPOLLHUP`
(0x10) : journald veut savoir quand une socket a des données à lire, une erreur ou une
fermeture. Trace-le pendant qu'un message arrive.

```console
epoll_wait(7, [{events=EPOLLIN, data=0x5619b63d5b80}], 70, -1) = 1
epoll_wait(7, [{events=EPOLLIN, data=0x5619b63d5e90}], 70, -1) = 1
recvmsg(5, {msg_name=0x7ffe6feb01b0, […] iov_base="<13>Dec  4 09:03:20 lr02: bonjou"..., […]}, MSG_DONTWAIT|MSG_CMSG_CLOEXEC) = 39
```

```diagram
type: blocks
caption: Les descripteurs sont inscrits une fois dans l'instance epoll ; epoll_wait ne rend que ceux qui sont prêts, ici la socket dev-log.
nodes:
  - {id: s5, label: "fd 5 dev-log", sub: "message reçu", at: [1, 1], style: accent}
  - {id: sx, label: "21 autres fd", sub: "sockets et autres", at: [1, 2]}
  - {id: ep, label: "instance epoll", sub: "fd 7, liste d'intérêt", at: [2, 1]}
  - {id: rdy, label: "liste des prêts", sub: "fd 5", at: [2, 2]}
  - {id: jd, label: "journald", sub: "epoll_wait(7, …, -1)", at: [3, 2], style: ext}
edges:
  - s5 -> ep: epoll_ctl, une fois
  - sx -> ep
  - ep -> rdy: le noyau y met fd 5
  - rdy -> jd: rendu par epoll_wait
```

Chaque appel `epoll_wait` dort jusqu'à ce qu'un descripteur soit prêt, le `-1` voulant
dire sans délai maximal. Il rend une liste d'événements, chacun avec la valeur `data`
choisie lors de l'inscription. Quand le message de `logger` arrive, il rend la valeur
`0x5619b63d5e90`, celle de la ligne `tfd: 5`, et journald lit aussitôt le descripteur 5
avec `recvmsg`. L'option `MSG_DONTWAIT` rend cette lecture non bloquante : si la socket
était déjà vide, il recevrait `EAGAIN` au lieu de rester bloqué.

Cette organisation répond à un problème d'échelle. Avec des appels bloquants, il faut un
thread par connexion, donc dix mille piles et dix mille changements de contexte. Avec
`O_NONBLOCK` seul, un thread peut passer sur chaque descripteur, mais il tourne à vide
quand rien n'arrive. `select` et `poll` laissent dormir le thread, mais le programme leur
redonne la liste complète à chaque appel, et `select` ne sait pas suivre un numéro
au-delà de 1023. `epoll` sépare l'inscription, faite une fois par `epoll_ctl`, de
l'attente : le noyau remplit lui-même la liste des prêts quand une donnée arrive.

epoll propose deux modes. En mode niveau, le défaut, `epoll_wait` signale un descripteur
tant qu'il reste des données. En mode front, `EPOLLET`, il ne le signale qu'à l'arrivée de
nouvelles données : le programme doit alors tout lire, jusqu'à `EAGAIN`, ce qui impose
`O_NONBLOCK`. io_uring change de modèle : le programme dépose ses demandes de lecture ou
d'écriture dans une file partagée avec le noyau et relève les résultats dans une autre,
sans un appel système par opération.

## Vérifie-le toi-même

Prédis ce que rend une lecture non bloquante sur un tube vide dont l'écrivain est encore
ouvert.

```bash
python3 -c 'import os; r,w=os.pipe(); os.set_blocking(r,False)
try: os.read(r,10)
except BlockingIOError as e: print(e)'
```

- `python3 -c` : exécute le programme Python donné entre apostrophes.
- `os.pipe()` : crée un tube et rend ses deux descripteurs.
- `os.set_blocking(r,False)` : pose `O_NONBLOCK` sur l'extrémité de lecture.
- `os.read(r,10)` : demande jusqu'à dix octets.

```console
[Errno 11] Resource temporarily unavailable
```

L'erreur 11 est `EAGAIN` : pas de données, mais pas de fin de fichier non plus,
puisqu'un écrivain existe. Inspecte maintenant l'instance epoll de journald.

```bash
J=$(pidof systemd-journald)
sudo ls -l /proc/$J/fd/5 /proc/$J/fd/7
sudo cat /proc/$J/fdinfo/7
```

- `pidof systemd-journald` : rend le PID du démon.
- `ls -l` : affiche la cible de chaque lien de `/proc/PID/fd`.
- `sudo` : les descripteurs d'un processus de root ne sont lisibles que par root.
- `/proc/$J/fdinfo/7` : le contenu de l'instance epoll, une ligne `tfd` par descripteur
  surveillé.

Les sorties sont celles de la section précédente ; le numéro 7 peut différer chez toi,
cherche la ligne `anon_inode:[eventpoll]`. Trace enfin le démon pendant qu'un message
arrive.

```bash
(sleep 1; logger -t lr02 "bonjour epoll") &
sudo timeout 3 strace -p $J -e trace=epoll_wait,recvmsg,epoll_ctl
```

- `logger -t lr02` : envoie un message au journal avec l'étiquette `lr02`.
- `timeout 3` : arrête `strace` au bout de trois secondes.
- `strace -p $J` : s'attache au processus déjà lancé ; `-e trace=…` ne garde que ces
  appels.

La trace montre `epoll_wait` qui rend le descripteur 5, puis `recvmsg(5, …)` qui lit le
message `bonjour epoll`, comme plus haut.

## Idée reçue

« Un serveur performant lance un thread par connexion. » Un thread par connexion coûte
une pile et des changements de contexte par client. Les serveurs qui tiennent des
dizaines de milliers de connexions utilisent quelques threads, chacun avec une boucle
autour d'`epoll_wait`, et des sockets en `O_NONBLOCK`.

## Relances probables

- **Pourquoi `select` est-il limité à 1024 ?** Son ensemble de descripteurs est un
  tableau de bits de taille fixe, `FD_SETSIZE`, 1024 ; c'est aussi pourquoi systemd garde
  1024 en limite souple, voir [[fd-trop-de-fichiers]].
- **Que se passe-t-il en mode front si on ne lit pas tout ?** `epoll_wait` peut ne plus
  jamais signaler le descripteur, puisqu'aucune nouvelle donnée n'arrive ; `epoll(7)`
  décrit ce blocage avec un tube.
- **Et pour envoyer un gros fichier sans copie ?** `sendfile` et `splice` évitent le
  passage par la mémoire du programme, voir [[fd-mmap-sendfile]].

## Sources

- #link https://man7.org/linux/man-pages/man7/epoll.7.html#DESCRIPTION — epoll(7) : instance epoll avec liste d'intérêt et liste des prêts remplie par le noyau ; `epoll_ctl` inscrit, `epoll_wait` attend ; modes niveau et front, et l'exemple du tube bloqué en mode front.
- #link https://man7.org/linux/man-pages/man5/proc_pid_fdinfo.5.html — proc_pid_fdinfo(5) : pour une instance epoll, une ligne `tfd` par descripteur surveillé, avec le masque `events` en hexadécimal et la valeur `data`.
- #link https://man7.org/linux/man-pages/man2/epoll_wait.2.html#DESCRIPTION — epoll_wait(2) : attend des événements ; un délai de -1 bloque sans limite.
- #link https://man7.org/linux/man-pages/man2/select.2.html#DESCRIPTION — select(2) : limité aux descripteurs inférieurs à `FD_SETSIZE`, 1024 ; les applications modernes doivent utiliser `poll` ou `epoll`.
- #link https://man7.org/linux/man-pages/man7/pipe.7.html — pipe(7) : en mode non bloquant, une lecture sur un tube vide avec un écrivain échoue avec `EAGAIN`.
- #link https://man7.org/linux/man-pages/man2/recv.2.html#DESCRIPTION — recv(2), `MSG_DONTWAIT` : lecture non bloquante pour un seul appel, qui échoue avec `EAGAIN` au lieu d'attendre.
- #link https://man7.org/linux/man-pages/man7/io_uring.7.html#DESCRIPTION — io_uring(7) : entrées-sorties asynchrones par une file de soumission et une file de complétion partagées entre le programme et le noyau.
- #link https://github.com/torvalds/linux/blob/v6.12/include/uapi/linux/eventpoll.h — Noyau Linux 6.12, eventpoll.h : `EPOLLIN` 0x1, `EPOLLERR` 0x8, `EPOLLHUP` 0x10.
