---
id: proc-exec-et-signaux
titre: "Qu'est-ce qu'execve garde du processus, et qu'est-ce qu'il remet à zéro ?"
niveau: 3
tags: [execve, signaux, descripteurs, bash]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste une règle précise, celle qui explique `nohup` et beaucoup de surprises : les
signaux ignorés traversent `execve`, les gestionnaires non. Il attend aussi les
descripteurs hérités et le close-on-exec. Le piège de bash, qui lance ses commandes
asynchrones avec SIGINT ignoré dans un script, distingue celui qui a déjà dépanné un
service qui ne s'arrête pas.

## Réponse en 30 secondes

`execve` remplace le programme mais garde le processus. Le PID, le parent, les identités
réelles, le répertoire courant, les limites de ressources, les descripteurs ouverts sans
le drapeau close-on-exec, le masque des signaux bloqués et les signaux ignorés restent.
Disparaissent l'espace mémoire, les autres threads et les gestionnaires de signaux, qui
reviennent à l'action par défaut, puisque leur code n'existe plus. Conséquence pratique :
un signal ignoré par le parent l'est encore par le programme lancé. C'est ce qu'exploite
`nohup`, et c'est le piège de `bash -c 'cmd &'` : sans contrôle de tâches, bash lance `cmd`
avec SIGINT et SIGQUIT ignorés.

## Comprendre

Un bash règle trois choses avant de s'effacer par `exec sleep 615` : SIGUSR1 ignoré, un
gestionnaire pour SIGTERM, et un descripteur 3 ouvert sur `/srv/lr01/garde.txt`. On
compare ses réglages avant et après le remplacement.

```console
avant exec : pid=8607
SigIgn:	0000000000000206
SigCgt:	0000000000014000
après exec : pid=8607
SigIgn:	0000000000000206
SigCgt:	0000000000000000
0 -> /dev/null
1 -> pipe:[57301]
2 -> pipe:[57302]
3 -> /srv/lr01/garde.txt
```

Le PID n'a pas changé : c'est le même processus, qui exécute désormais `sleep`. `SigIgn`
est identique, 0x206, soit les bits 1, 2 et 9, donc les signaux 2, 3 et 10 : SIGINT,
SIGQUIT et SIGUSR1. `SigCgt` est passé de 0x14000 à 0 : les gestionnaires de SIGTERM et de
SIGCHLD ont disparu. Le descripteur 3 est toujours ouvert sur le même fichier, sans que
`sleep` le sache.

```diagram
type: blocks
caption: execve garde le processus et ses réglages passifs, et efface ce qui pointait vers le code de l'ancien programme.
nodes:
  - {id: avant, label: bash 8607, sub: "avant execve", at: [1, 1]}
  - {id: garde, label: gardé, sub: "PID, SigIgn 0x206, fd 3", at: [2, 1], style: accent}
  - {id: apres, label: sleep 8607, sub: "après execve", at: [3, 1]}
  - {id: perdu, label: remis à zéro, sub: "SigCgt 0x14000 vers 0", at: [2, 2], style: muted}
  - {id: mem, label: effacé, sub: "mémoire, autres threads", at: [3, 2], style: muted}
edges:
  - avant -> garde
  - garde -> apres
  - avant -> perdu
  - perdu -- mem
```

La règle a une raison simple. Un gestionnaire est une adresse dans le code du programme ;
après `execve`, ce code n'existe plus, et sauter à cette adresse ferait n'importe quoi. Le
noyau remet donc chaque signal intercepté à son action par défaut. Un signal ignoré, en
revanche, ne désigne aucun code : le noyau peut garder ce réglage sans danger, et POSIX
l'exige. Le même raisonnement vaut pour les descripteurs : ce sont des numéros dans une
table du processus, qui survit. Seuls ceux marqués close-on-exec, avec `O_CLOEXEC` à
l'ouverture ou `FD_CLOEXEC` ensuite, sont fermés au passage.

D'où viennent SIGINT et SIGQUIT dans le premier masque ? Ce bash a été lancé avec `&`
depuis un script. Le manuel de bash le dit : quand le contrôle de tâches n'est pas actif,
les commandes asynchrones ignorent SIGINT et SIGQUIT. Bash règle ces deux signaux sur
« ignoré » dans l'enfant, juste avant `execve`, et le réglage traverse l'appel. Un
`bash -c 'sleep 616 &'` donne un `sleep` dont le masque vaut 6, et `kill -INT` le laisse en
vie alors que `kill -TERM` le tue.

Ce piège frappe en production. Un script d'entrée de conteneur ou un ancien script
d'initialisation lance un serveur avec `&`, puis attend. Le serveur hérite de SIGINT
ignoré et ne réagit plus à Ctrl+C ni à un orchestrateur qui envoie SIGINT. Le remède est
de lancer le serveur au premier plan avec `exec`, ou de lui rendre explicitement la
disposition par défaut dans son code.

## Vérifie-le toi-même

Prédis `SigIgn` et `SigCgt` du `sleep` après `exec`, puis le sort d'un `sleep` lancé par
`bash -c '… &'` face à SIGINT. Le premier bloc reproduit le cas du script : écris-le dans
un fichier et lance-le avec `bash`. Tapé dans ton terminal, où le contrôle de tâches est
actif, il donne `SigIgn` 0x204 avant `exec` et 0x200 après, avec des descripteurs 0 à 2
sur ton terminal : SIGINT n'est pas ignoré, et SIGQUIT, que bash ignore pour lui-même, est
rétabli avant `execve`.

```bash
bash -c 'trap "" USR1; trap "echo TERM" TERM; exec 3> /srv/lr01/garde.txt; echo "avant exec : pid=$$"; grep -E "^Sig(Ign|Cgt)" /proc/$$/status; exec sleep 615' &
sleep 0.5
P=$(pgrep -f '^sleep 615$')
echo "après exec : pid=$P"
grep -E '^Sig(Ign|Cgt)' /proc/$P/status
ls -l /proc/$P/fd | awk 'NR>1{print $9, $10, $11}'
kill $P
```

- `trap "" USR1` : règle SIGUSR1 sur « ignoré ».
- `trap "echo TERM" TERM` : installe un gestionnaire pour SIGTERM.
- `exec 3> fichier` : sans commande, `exec` ouvre seulement le descripteur 3 dans le shell
  courant.
- `exec sleep 615` : remplace le shell par `sleep`, sans `fork`.
- `grep -E` : motif en expression régulière étendue, pour l'alternative `(Ign|Cgt)`.
- `pgrep -f` : cherche le motif dans la ligne de commande complète.
- `ls -l` : format long, qui affiche la cible de chaque lien de `fd/`.
- `kill $P` : envoie SIGTERM au `sleep` pour finir.
- `awk 'NR>1{print $9, $10, $11}'` : saute la ligne `total` et garde le numéro, la flèche
  et la cible de chaque lien.

La sortie est celle de la section précédente. Passe au piège de bash.

```bash
bash -c 'sleep 616 &'
P=$(pgrep -f '^sleep 616$'); grep SigIgn /proc/$P/status
kill -INT $P; sleep 0.3; ps -o pid,stat,comm -p $P
kill -TERM $P; sleep 0.3; ps -o pid,stat,comm -p $P || echo "616 terminé par TERM"
```

- `kill -INT` : envoie SIGINT, le signal de Ctrl+C.
- `kill -TERM` : envoie SIGTERM.
- `ps -o pid,stat,comm -p $P` : `-o` choisit les colonnes, `-p` sélectionne le PID.
- `ps … || echo` : affiche le message si `ps` ne trouve plus le processus.

```console
SigIgn:	0000000000000006
    PID STAT COMMAND
   8617 S    sleep
    PID STAT COMMAND
616 terminé par TERM
```

## Idée reçue

« Un programme démarre toujours avec les signaux à leur valeur par défaut. » Il démarre
avec ceux que son parent ignorait. Un programme robuste qui compte sur SIGINT ou SIGQUIT
vérifie ou rétablit leur disposition au démarrage, au lieu de supposer un état propre.

## Relances probables

- **Pourquoi le masque des signaux bloqués est-il gardé lui aussi ?** C'est un attribut du
  thread que `execve` ne touche pas ; un signal bloqué par le parent reste en attente dans
  le programme lancé jusqu'à ce qu'il le débloque.
- **Comment éviter qu'un descripteur sensible fuie vers les programmes lancés ?** En
  l'ouvrant avec `O_CLOEXEC` ; la question des descripteurs hérités est développée dans le
  chapitre sur les descripteurs.
- **Quel lien avec `nohup` ?** `nohup` ignore SIGHUP puis appelle `execve`, et le réglage
  traverse l'appel ; voir [[proc-sighup-nohup]].

## Sources

- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2), « Effect on process attributes » : gestionnaires remis au défaut, dispositions ignorées conservées (POSIX), mémoire et autres threads détruits, descripteurs ouverts sauf close-on-exec, PID conservé.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SIGNALS — bash(1), SIGNALS : sans contrôle de tâches, les commandes asynchrones ignorent SIGINT et SIGQUIT en plus des dispositions héritées.
- #link https://man7.org/linux/man-pages/man7/signal.7.html#DESCRIPTION — signal(7) : le masque des signaux bloqués et les signaux en attente sont conservés à travers execve.
