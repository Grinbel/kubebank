---
titre: "Descripteurs, tubes et entrées-sorties"
resume: >-
  Ce qu'il y a derrière le petit entier que renvoie open(), et comment le shell, les tubes,
  fork et exec s'en servent pour brancher les programmes entre eux.
objectifs:
  - expliquer la table des descripteurs, la description de fichier ouverte et ce qu'elles partagent après dup et fork ;
  - lire et écrire des redirections, y compris leur ordre, en sachant ce que fait le shell avant execve ;
  - "comprendre un tube : tampon, lecture bloquante, fin de fichier et SIGPIPE ;"
  - suivre l'héritage des descripteurs à fork et exec, et la fuite qu'évite O_CLOEXEC ;
  - "diagnostiquer « Too many open files », une fuite de descripteurs et un fichier ou un port tenu."
---

Les descripteurs de fichiers sont la question où un jury voit vite si tu as dépassé
l'usage du shell. Rediriger une sortie vers un fichier, tout le monde sait le faire ;
expliquer pourquoi `2>&1 > f` laisse les erreurs à l'écran, pourquoi un pipeline ne se
termine jamais, ou pourquoi un port reste occupé après la mort du serveur, demande de
savoir ce que le noyau garde derrière chaque numéro. Ces pannes arrivent en production
sous la forme de « Too many open files », de journaux aux lignes mélangées ou de
démontages refusés.

Trois idées portent tout le chapitre. La première est la séparation en trois étages : le
numéro appartient au processus, la description de fichier ouverte garde la position et
les drapeaux, et l'objet réel est un inode, un tube ou une socket. La deuxième est
l'héritage : `dup`, `fork` et `exec` copient des numéros qui visent les mêmes
descriptions, ce qui explique la position partagée, les fuites dans les processus
enfants et la fin de fichier qui n'arrive jamais. La troisième est que le shell fait tout
ce travail avant de lancer la commande, qui ne voit que des descripteurs déjà prêts.

Chaque comportement se rejoue dans la VM de labo Debian, avec `/proc/PID/fd`,
`/proc/PID/fdinfo`, `strace`, `lsof`, `fuser` et `ss`. Les dernières questions passent aux
serveurs : multiplexage avec epoll, copies évitées avec sendfile, atomicité des écritures
et démarche face à une fuite de descripteurs.
