---
id: sh-env-export
titre: "Variable de shell ou d'environnement : pourquoi ton script ne voit-il pas ta variable ?"
niveau: 2
tags: [bash, environnement, export, execve]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais d'où un processus tient son environnement : une copie faite à
sa création, à partir des seules variables exportées. Il attend la conséquence inverse,
qu'un script ne peut pas modifier l'environnement ni le répertoire courant de son parent.
Répondre « il faut relancer le terminal » sans expliquer `export` et `source` montre que
le mécanisme reste flou.

## Réponse en 30 secondes

Une variable de shell n'existe que dans le shell qui l'a créée. `export` la marque pour
l'environnement, la liste de paires nom=valeur que le shell passe à chaque programme qu'il
lance, par l'appel système `execve`. Le programme reçoit une copie, figée au moment du
lancement. Il peut la modifier, mais rien ne remonte vers le parent : un script qui fait
`cd` ou change une variable ne touche pas ton shell. Pour qu'un fichier agisse sur le shell
courant, on le lit avec `source`, qui exécute ses lignes sans créer de processus. Pour
vérifier ce qu'un processus a reçu, je lis `/proc/PID/environ`.

## Comprendre

Dans la VM, crée une variable sans l'exporter, puis demande à un shell enfant de
l'afficher.

```console
$ APP_ENV=prod
$ bash -c 'echo "enfant : [$APP_ENV]"'
enfant : []
$ declare -p APP_ENV
declare -- APP_ENV="prod"
$ export APP_ENV
$ declare -p APP_ENV
declare -x APP_ENV="prod"
$ bash -c 'echo "enfant : [$APP_ENV]"'
enfant : [prod]
```

L'enfant ne voit rien tant que la variable n'est pas exportée. `declare -p` le montre :
`--` désigne une simple variable de shell, `-x` une variable exportée. La différence tient
à la façon dont Linux lance un programme. Le shell crée d'abord une copie de lui-même avec
`fork`, puis cette copie appelle `execve`, qui remplace le programme en mémoire par le
nouveau. Toute la mémoire du shell, ses variables comprises, disparaît à cet instant. Seul
survit le tableau `envp` passé à `execve`, que bash remplit avec les variables marquées
`-x`.

```diagram
type: blocks
caption: L'environnement descend du parent vers l'enfant au lancement, par copie ; aucun chemin ne le fait remonter.
nodes:
  - {id: parent, label: "shell parent", sub: "APP_ENV exportée", at: [1, 1], style: ext}
  - {id: fork, label: "fork()", sub: "copie du shell", at: [2, 1]}
  - {id: exec, label: "execve(envp)", sub: "garde les exportées", at: [3, 1], style: accent}
  - {id: prog, label: "change.sh", sub: "reçoit APP_ENV=prod", at: [4, 1]}
  - {id: modif, label: "APP_ENV=modifie ; cd /tmp", sub: "dans l'enfant seulement", at: [3, 2], w: 2}
  - {id: same, label: "parent inchangé", sub: "APP_ENV=prod, même cwd", at: [1, 2], style: muted}
edges:
  - parent -> fork
  - fork -> exec
  - exec -> prog: copie
  - prog -> modif
  - modif -- same: rien ne remonte
```

La copie est faite une fois pour toutes. Un processus déjà lancé ne voit pas les
modifications que son parent fait ensuite. Chaque copie vit dans la mémoire de son processus, et
aucun mécanisme du shell ne recopie l'environnement d'un enfant vers son parent. Le répertoire courant suit la
même règle, parce qu'il est un attribut du processus hérité au `fork`. C'est pour cela que
`cd` est obligatoirement un builtin.

Un script lancé par `./change.sh` tourne donc dans un processus neuf. `source ./change.sh`,
ou sa forme courte `. ./change.sh`, fait autre chose : le shell courant lit le fichier et
exécute chaque ligne lui-même. C'est ainsi que fonctionnent `~/.bashrc`, l'activation d'un
environnement virtuel Python ou un fichier de variables chargé avant un déploiement.

Une affectation placée devant une commande, comme `DEBUG=1 commande`, ajoute la variable à
l'environnement de cette seule commande, sans la créer dans le shell. C'est la façon propre
de régler une option pour un seul lancement.

Le fichier `/proc/PID/environ` montre l'environnement qu'un processus a reçu à son
`execve`, avec des octets nuls entre les entrées. Il ne reflète pas les modifications que le
processus fait ensuite dans sa mémoire. C'est le premier endroit à lire quand un service
semble ignorer une variable : il dit ce que le programme a vraiment reçu.

## Vérifie-le toi-même

Avec `APP_ENV` exportée, lance un processus en arrière-plan et lis son environnement.

```bash
sleep 300 &
tr '\0' '\n' < /proc/$!/environ | grep APP_ENV
kill $!
```

- `&` : lance `sleep` en arrière-plan ; `$!` contient son PID.
- `tr '\0' '\n'` : remplace les octets nuls par des retours à la ligne, une variable par
  ligne.
- `grep APP_ENV` : ne garde que la ligne de la variable.

```console
APP_ENV=prod
```

Dans un terminal, bash ajoute ses propres lignes de contrôle des tâches, comme `[1] 4242`
au lancement en arrière-plan et `[1]+  Terminated` après le `kill` ; elles ne viennent pas
des commandes et n'apparaissent pas ici, ni dans le dernier exemple. Écris maintenant un script qui modifie la variable et change de répertoire. Prédis ce que
le parent affichera après `./change.sh`, puis après `source`.

```bash
printf '#!/bin/bash\necho "enfant : APP_ENV=[$APP_ENV]"\nAPP_ENV=modifie\ncd /tmp\n' > change.sh
chmod +x change.sh
./change.sh
echo "parent : APP_ENV=[$APP_ENV], pwd=$(pwd)"
source ./change.sh
echo "parent : APP_ENV=[$APP_ENV], pwd=$(pwd)"
```

- `chmod +x` : rend le script exécutable.
- `source` : exécute le fichier dans le shell courant, sans nouveau processus.

```console
enfant : APP_ENV=[prod]
parent : APP_ENV=[prod], pwd=/srv/lr11/q4
enfant : APP_ENV=[prod]
parent : APP_ENV=[modifie], pwd=/tmp
```

Vérifie enfin qu'une copie est figée : le parent change la variable pendant que l'enfant
dort.

```bash
export X=avant; bash -c 'sleep 1; echo enfant : X=$X' & X=apres; echo parent : X=$X; wait
```

- `bash -c '…'` : lance un shell enfant qui exécute la chaîne entre apostrophes.
- `wait` : attend la fin de l'enfant lancé en arrière-plan.

```console
parent : X=apres
enfant : X=avant
```

## Idée reçue

« Mettre `export` dans un script le rend disponible pour mon terminal. » `export` ne fait
que marquer la variable pour les enfants du shell qui l'exécute. Le script lancé est
lui-même un enfant ; ses exports meurent avec lui. Seul `source` fait entrer ces variables
dans ton shell.

## Relances probables

- **Pourquoi un service systemd ne voit-il pas les variables de ton `.bashrc` ?** Il n'est
  pas un enfant de ton shell : systemd construit son environnement à partir de la
  configuration de l'unité, avec `Environment=` ou `EnvironmentFile=`.
- **Comment lancer un programme avec un environnement vide ?** `env -i commande` appelle
  `execve` avec un tableau `envp` vide, ce qui révèle les dépendances cachées à PATH ou à
  HOME.
- **Comment un processus voit-il une commande sans chemin ?** Grâce à la variable PATH de
  son environnement, que son shell parcourt dans l'ordre décrit par
  [[sh-commande-trouvee]].

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#ENVIRONMENT — bash(1), « ENVIRONMENT » : les commandes lancées héritent des variables exportées ; une affectation devant une commande ne vaut que pour son environnement.
- #link https://man7.org/linux/man-pages/man7/environ.7.html — environ(7) : l'environnement est fourni par `execve`, et un enfant créé par `fork` hérite d'une copie de celui du parent.
- #link https://man7.org/linux/man-pages/man2/execve.2.html — execve(2) : `envp` est le tableau de chaînes nom=valeur passé comme environnement du nouveau programme.
- #link https://man7.org/linux/man-pages/man5/proc_pid_environ.5.html — proc_pid_environ(5) : `/proc/pid/environ` contient l'environnement initial reçu à l'`execve`, séparé par des octets nuls, et ne reflète pas les modifications ultérieures.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `.` et `export` : `.` exécute un fichier dans le contexte du shell courant ; `export` marque un nom pour l'environnement des commandes lancées.
