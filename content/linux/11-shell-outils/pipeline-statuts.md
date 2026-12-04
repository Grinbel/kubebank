---
id: sh-pipeline-statuts
titre: "Quel est le code de retour d'un pipeline, et comment avoir celui de chaque étage ?"
niveau: 2
tags: [bash, pipeline, pipestatus, sous-shell]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un pipeline cache par défaut l'échec de ses premiers étages.
Il attend `PIPESTATUS` et `pipefail`, puis la conséquence moins connue : chaque étage tourne
dans son propre processus, si bien qu'une variable modifiée dans un `while read` placé
après un tube est perdue. Ne connaître que `pipefail` est une réponse moyenne.

## Réponse en 30 secondes

Le code d'un pipeline est celui de sa dernière commande. Dans `grep motif fichier | sort`,
une erreur de `grep` est donc invisible, puisque `sort` réussit. `set -o pipefail` change la
règle : le pipeline prend le code du dernier étage en échec. Pour avoir tous les codes, je
lis le tableau `PIPESTATUS` juste après le pipeline, un code par étage. Autre point : chaque
étage tourne dans un sous-shell, un processus séparé, donc une variable modifiée dans une
boucle placée après le tube disparaît à la fin. On l'évite avec une substitution de
processus, ou avec l'option `lastpipe` dans un script.

## Comprendre

Dans la VM, `grep` cherche dans un fichier qui n'existe pas, et deux étages suivent.

```console
$ grep motif /fichier/absent | sort | wc -l; echo "code $?"
grep: /fichier/absent: No such file or directory
0
code 0
$ grep motif /fichier/absent | sort | wc -l; echo "${PIPESTATUS[@]}"
grep: /fichier/absent: No such file or directory
0
2 0 0
```

Le pipeline annonce un succès alors que son premier étage a échoué avec le code 2.
`PIPESTATUS` rend les trois codes dans l'ordre des étages. Ce tableau est écrasé par la
commande suivante, même par un simple `echo` : si tu as besoin des codes plus loin, copie-les
tout de suite avec `s=("${PIPESTATUS[@]}")`.

```diagram
type: blocks
caption: Chaque étage est un processus distinct relié au suivant par un tube ; le shell attend les trois, mais ne retient par défaut que le dernier code.
nodes:
  - {id: g, label: grep, sub: "sous-shell, code 2", at: [1, 1]}
  - {id: s, label: sort, sub: "sous-shell, code 0", at: [2, 1]}
  - {id: w, label: "wc -l", sub: "sous-shell, code 0", at: [3, 1]}
  - {id: sh, label: "shell parent", sub: "attend les trois", at: [2, 2], style: ext}
  - {id: ps, label: "PIPESTATUS", sub: "(2 0 0)", at: [1, 3]}
  - {id: rc, label: "$?", sub: "0, ou 2 avec pipefail", at: [3, 3], style: accent}
edges:
  - g -> s: tube
  - s -> w: tube
  - s --> sh: les trois codes par wait
  - sh -> ps: tous les codes
  - sh -> rc: un seul code
```

Avec `pipefail`, le code du pipeline devient celui de l'étage le plus à droite qui a
échoué, ou 0 si tous ont réussi. L'option a un revers. `yes | head -n 1` est un pipeline
sain : `head` lit une ligne et se termine, et `yes`, qui écrit encore dans un tube que plus
personne ne lit, reçoit le signal SIGPIPE et meurt. `PIPESTATUS` vaut alors `141 0`, soit
128+13, et sous `pipefail` le pipeline entier renvoie 141. Un script en `set -eo pipefail`
s'arrête donc sur une commande qui a fonctionné. Les producteurs interrompus par un
consommateur pressé, comme `head` ou `grep -q`, demandent un traitement explicite.

La deuxième surprise vient de l'exécution elle-même. Le manuel de bash précise que chaque
commande d'un pipeline s'exécute dans son propre sous-shell, un processus enfant qui reçoit
une copie des variables. `$BASHPID`, le PID du processus bash courant, le montre : il
change entre le shell et un étage du tube. Une boucle `while read` placée après un tube
incrémente donc un compteur qui appartient à l'enfant, et le parent garde sa valeur
initiale.

Deux remèdes existent. La substitution de processus, `< <(commande)`, met la commande dans
un processus à part et laisse la boucle dans le shell courant. L'option `shopt -s lastpipe`
fait tourner le dernier étage dans le shell lui-même, mais seulement quand le contrôle des
tâches est inactif, ce qui est le cas dans un script et pas dans un terminal interactif.

## Vérifie-le toi-même

Prédis les deux codes de `PIPESTATUS` avant de lancer la commande.

```bash
yes | head -n 1; echo "${PIPESTATUS[@]}"
```

- `yes` : écrit `y` en boucle, sans fin.
- `head -n 1` : affiche la première ligne et se termine.
- `"${PIPESTATUS[@]}"` : tous les éléments du tableau, un par étage.

```console
y
141 0
```

`kill -l 13` affiche `PIPE` : `yes` a bien été tué par SIGPIPE. Compare maintenant le PID du
shell et celui d'un étage de pipeline.

```bash
echo "shell : $BASHPID"; echo x | { echo "étage 2 : $BASHPID"; }
```

- `$BASHPID` : PID du processus bash qui évalue la variable, contrairement à `$$` qui reste
  celui du shell de départ.
- `{ …; }` : groupe de commandes, ici le second étage du pipeline.

```console
shell : 11482
étage 2 : 11492
```

Compte trois lignes avec une boucle après un tube, puis avec une substitution de processus.

```bash
n=0; printf 'a\nb\nc\n' | while read -r l; do n=$((n+1)); done; echo "n=$n"
n=0; while read -r l; do n=$((n+1)); done < <(printf 'a\nb\nc\n'); echo "n=$n"
```

- `read -r` : lit une ligne sans interpréter les barres obliques inverses.
- `< <(…)` : redirige l'entrée de la boucle depuis la sortie d'une commande lancée à part.

```console
n=0
n=3
```

Dans un script, `shopt -s lastpipe` en tête suffit à corriger la première forme : le même
pipeline y affiche `lastpipe : n=3`.

## Idée reçue

« Avec `pipefail`, un pipeline qui renvoie autre chose que 0 a forcément un problème. » Un
producteur tué par SIGPIPE parce que le consommateur a fini plus tôt renvoie 141, alors que
le résultat est juste. Lis `PIPESTATUS` pour savoir quel étage a échoué et pourquoi, au lieu
de traiter tout code non nul comme une panne.

## Relances probables

- **Pourquoi `set -e` ne réagit-il pas à l'échec de `grep` dans le pipeline ?** Parce que
  `-e` regarde le code du pipeline, celui du dernier étage sans `pipefail` ; les autres
  trous de `-e` sont dans [[sh-set-euo]].
- **Que veut dire 141 ?** 128+13, une mort par SIGPIPE, selon la convention décrite dans
  [[sh-code-retour]].
- **Comment le tube relie-t-il les étages ?** Par un tube anonyme du noyau : la sortie
  standard d'un étage est branchée sur l'entrée standard du suivant avant le lancement des
  commandes.

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_GRAMMAR — bash(1), « SHELL GRAMMAR », Pipelines : chaque commande d'un pipeline à plusieurs étages tourne dans son propre sous-shell ; `lastpipe` sans contrôle des tâches ; code du dernier étage, ou du dernier en échec avec `pipefail`.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#PARAMETERS — bash(1), « PARAMETERS » : `PIPESTATUS` contient les codes des commandes du dernier pipeline au premier plan ; `BASHPID` est le PID du processus bash courant.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `lastpipe` : le dernier étage tourne dans le shell courant si le contrôle des tâches est inactif.
- #link https://man7.org/linux/man-pages/man7/pipe.7.html — pipe(7) : écrire dans un tube dont l'extrémité de lecture est fermée envoie SIGPIPE au processus qui écrit.
