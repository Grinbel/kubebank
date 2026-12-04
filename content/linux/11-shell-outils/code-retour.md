---
id: sh-code-retour
titre: "Que valent les codes de retour 0, 1, 2, 126, 127 et 128+n ?"
niveau: 1
tags: [bash, code-retour, signaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu lis un code de retour comme un diagnostic : qui l'a fixé, le
programme, le shell ou un signal. Il attend 126 et 127 sans hésiter, et la règle 128+n
avec 137 et 143, qu'on retrouve dans tout conteneur tué. Confondre « 137 » avec une erreur
du programme, au lieu d'un SIGKILL reçu, est la réponse qui inquiète.

## Réponse en 30 secondes

Un code de retour est un entier de 0 à 255 que bash range dans `$?`. Zéro veut dire succès,
toute autre valeur un échec. De 1 à 125, c'est le programme qui choisit : `grep` renvoie 1
quand rien ne correspond et 2 sur une vraie erreur, et les builtins renvoient 2 sur une
mauvaise utilisation. Au-delà, c'est bash qui parle : 126 si le fichier existe sans être
exécutable, 127 s'il est introuvable. Enfin, un processus tué par le signal n donne
128+n : 130 pour SIGINT, le Ctrl+C, 137 pour SIGKILL et 143 pour SIGTERM.

## Comprendre

Dans la VM, trois appels de `grep` sur `/etc/passwd` donnent trois codes différents, et
chacun dit quelque chose de précis.

```console
$ grep -q root /etc/passwd; echo $?
0
$ grep -q zzzz /etc/passwd; echo $?
1
$ grep -q root /etc/nexiste; echo $?
grep: /etc/nexiste: No such file or directory
2
```

Le 1 n'est pas une panne : `grep` a fait son travail et n'a rien trouvé. Le 2 signale une
erreur réelle, le fichier absent. Cette convention vient de la page de manuel de `grep`, pas
d'une règle générale : chaque programme documente ses propres codes entre 1 et 125, et
`ls` renvoie aussi 2 pour un fichier absent. Les builtins de bash suivent une règle commune :
2 pour une option invalide, comme le montre `cd -Z`.

```diagram
type: blocks
caption: Le code dépend de qui a terminé le processus ; par convention, 0 à 125 viennent du programme, 126, 127 et 128 + n sont écrits par bash.
nodes:
  - {id: cmd, label: "commande lancée", at: [1, 2], style: ext}
  - {id: introuv, label: "fichier introuvable", at: [2, 1]}
  - {id: noexec, label: "trouvé, non exécutable", at: [2, 2]}
  - {id: exit, label: "exit(n) du programme", at: [2, 3]}
  - {id: sig, label: "tué par le signal n", at: [2, 4]}
  - {id: c127, label: "$? = 127", sub: "écrit par bash", at: [3, 1]}
  - {id: c126, label: "$? = 126", sub: "écrit par bash", at: [3, 2]}
  - {id: cn, label: "$? = n modulo 256", sub: "0 succès, 1 à 125 échec", at: [3, 3]}
  - {id: c128, label: "$? = 128 + n", sub: "130, 137, 143", at: [3, 4], style: accent}
edges:
  - cmd -> introuv
  - cmd -> noexec
  - cmd -> exit
  - cmd -> sig
  - introuv -> c127
  - noexec -> c126
  - exit -> cn
  - sig -> c128
```

Pourquoi bash peut-il distinguer un signal d'une sortie normale ? Parce que le noyau ne lui
transmet pas seulement un nombre. L'appel système `waitpid`, par lequel le parent récupère
la fin de son enfant, rend un statut qui dit soit « terminé normalement avec le code n »,
soit « tué par le signal n ». Bash convertit le second cas en 128+n, parce que `$?` ne peut
contenir qu'un entier. C'est une convention du shell : le processus tué n'a jamais renvoyé
137 lui-même.

Un programme ne transmet que les huit bits de poids faible de son code. `exit 256` donne
donc 0, un faux succès, et `exit 300` donne 44. C'est une raison de ne jamais renvoyer un
compte d'erreurs comme code de retour. Un script qui renvoie volontairement 130 imite un
Ctrl+C, ce qui est permis mais trompe le lecteur : réserve les valeurs au-dessus de 125 au
shell.

Les codes 126 et 127 sont fabriqués par bash avant même que le programme tourne. 127
répond à un nom qu'aucune étape de la recherche n'a trouvé, souvent une faute de frappe ou
un PATH réduit. 126 répond à un fichier trouvé mais refusé par le noyau, en général un
script sans le bit d'exécution, ou situé sur un système de fichiers monté `noexec`.

Kubernetes affiche la même convention dans le code de sortie d'un conteneur : 137 dit
seulement que le processus a reçu SIGKILL, que ce soit de l'OOM killer ou d'un arrêt forcé.

## Vérifie-le toi-même

Prédis le code de chaque commande avant de lancer la ligne.

```bash
printf 'echo bonjour\n' > /srv/lr11/script.sh
/srv/lr11/script.sh; echo $?
cmdinconnue; echo $?
```

- `printf '…' > /srv/lr11/script.sh` : crée un script sans bit d'exécution.
- `echo $?` : affiche le code de la commande précédente.

```console
bash: /srv/lr11/script.sh: Permission denied
126
bash: cmdinconnue: command not found
127
```

Tue maintenant un shell avec trois signaux différents. `$$` désigne le PID du shell
lui-même, qui s'envoie donc le signal. La boucle tourne dans un shell non interactif : ton
shell interactif, voyant un enfant tué par SIGINT, réagirait comme à un Ctrl+C et
abandonnerait toute la ligne dès le premier tour.

```bash
bash -c 'for s in INT KILL TERM; do bash -c "kill -s $s \$\$"; echo "$s -> $?"; done'
```

- `bash -c '…'` : lance un shell non interactif qui exécute la boucle.
- `bash -c "…"` : dans la boucle, lance un shell enfant qui exécute la chaîne.
- `kill -s $s` : envoie le signal nommé, ici INT, KILL puis TERM.
- `\$\$` : protégé de l'expansion par le shell de la boucle, il devient le PID de l'enfant.

```console
INT -> 130
bash: line 1: 32630 Killed                  bash -c "kill -s $s \$\$"
KILL -> 137
Terminated
TERM -> 143
```

`kill -l 2 9 15` confirme que 2, 9 et 15 sont INT, KILL et TERM, d'où 130, 137 et 143. Les
lignes « Killed » et « Terminated » sont écrites par le shell de la boucle, qui a lu le
statut « tué par un signal ». Vérifie enfin la troncature à huit bits.

```bash
bash -c 'exit 256'; echo $?
bash -c 'exit 300'; echo $?
```

- `exit 256` : demande un code qui ne tient pas sur huit bits.

```console
0
44
```

Supprime le script avec `rm /srv/lr11/script.sh`.

## Idée reçue

« Un code 1 veut dire que la commande a planté. » Pour `grep`, `diff` ou `test`, le code 1
est une réponse normale : pas de correspondance, fichiers différents, condition fausse.
C'est pour cela qu'un script sous `set -e` s'arrête sur un `grep` qui ne trouve rien, comme
le montre [[sh-set-euo]]. Lis la section « EXIT STATUS » de la page de manuel avant de
conclure.

## Relances probables

- **Où trouve-t-on 137 dans Kubernetes ?** Dans le `lastState` d'un conteneur tué par
  SIGKILL, souvent avec la raison OOMKilled ; la lecture complète est dans
  [[dbg-oomkilled-codes-sortie]].
- **Quel est le code d'un pipeline ?** Celui de la dernière commande par défaut, ce qui
  masque l'échec des autres étages ; voir [[sh-pipeline-statuts]].
- **Pourquoi 127 pour une commande qui existe bien dans ton terminal ?** L'environnement
  d'exécution n'a pas le même PATH, ou un alias n'existe que dans ton shell interactif,
  comme l'explique [[sh-commande-trouvee]].

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS — bash(1), « EXIT STATUS » : 0 succès, 128+N pour un signal fatal N, 127 introuvable, 126 non exécutable, 2 pour un builtin mal utilisé.
- #link https://man7.org/linux/man-pages/man2/wait.2.html — wait(2) : `WIFEXITED` et `WEXITSTATUS` pour une fin normale, avec les huit bits de poids faible du code ; `WIFSIGNALED` et `WTERMSIG` pour une fin par signal.
- #link https://man7.org/linux/man-pages/man3/exit.3.html — exit(3) : la valeur `status & 0xFF` est rendue au parent.
- #link https://man7.org/linux/man-pages/man7/signal.7.html — signal(7) : numéros des signaux standard, dont SIGINT 2, SIGKILL 9 et SIGTERM 15 sur x86.
- #link https://man7.org/linux/man-pages/man1/grep.1.html#EXIT_STATUS — grep(1), « EXIT STATUS » : 0 si une ligne est sélectionnée, 1 sinon, 2 en cas d'erreur.
