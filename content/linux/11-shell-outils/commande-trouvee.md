---
id: sh-commande-trouvee
titre: "Comment le shell trouve-t-il la commande que tu tapes ?"
niveau: 1
tags: [bash, path, alias, hash]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un même nom peut désigner un alias, une fonction, une
commande interne ou un fichier, et dans quel ordre bash les essaie. Il attend `type -a`
comme réflexe de diagnostic. Répondre « le shell cherche dans le PATH » sans rien d'autre
laisse croire que tu n'as jamais été piégé par un alias ou par la mémoire des chemins.

## Réponse en 30 secondes

Quand le nom ne contient pas de barre oblique, bash remplace d'abord un alias, à la
lecture de la ligne. Il cherche ensuite une fonction de ce nom, puis une commande interne,
un builtin comme `cd` ou `printf`. Seulement après, il parcourt les répertoires du PATH
dans l'ordre, et il retient le chemin trouvé dans une table de hachage pour ne plus
chercher. Si rien ne correspond, il renvoie 127. Pour savoir ce qui sera vraiment lancé,
je tape `type -a nom`, qui liste toutes les définitions dans l'ordre. Après avoir installé
un binaire plus prioritaire, `hash -r` vide la mémoire du shell.

## Comprendre

Dans un shell interactif de la VM, l'alias `ls` existe déjà : le `.bashrc` de Debian le
pose. Définis en plus une fonction avec `function ls { command ls -F "$@"; }`, puis demande
à bash ce qu'il lancerait. Le mot-clé `function` est nécessaire ici, parce que la forme
`ls () { … }` serait d'abord remplacée par l'alias et finirait en erreur de syntaxe.
`type -a` affiche toutes les définitions du nom, de la plus prioritaire à la moins
prioritaire.

```console
$ type -a ls
ls is aliased to `ls --color=auto'
ls is a function
ls () 
{ 
    command ls -F "$@"
}
ls is /usr/bin/ls
ls is /bin/ls
```

Quatre définitions coexistent, et seule la première sert. L'alias passe avant tout, parce
qu'il n'est pas une commande : c'est un remplacement de texte que bash fait en lisant la
ligne, avant même de l'analyser. Il n'agit que dans un shell interactif, sauf si un script
active l'option `expand_aliases`. Viennent ensuite la fonction, puis le builtin, une
commande codée dans bash lui-même. Le fichier n'arrive qu'en dernier, au terme d'un
parcours du PATH, la liste de répertoires séparés par des deux-points. Sur Debian 13,
`/bin` est un lien vers `/usr/bin`, d'où les deux lignes pour le même fichier.

```diagram
type: blocks
caption: Bash essaie chaque étape dans l'ordre et lance la première qui répond ; le PATH n'est parcouru que si la table de hachage ne connaît pas le nom.
nodes:
  - {id: lu, label: "nom tapé", sub: "sans barre oblique", at: [1, 1], style: ext}
  - {id: alias, label: alias, sub: "remplacé à la lecture", at: [2, 1]}
  - {id: fn, label: fonction, at: [3, 1]}
  - {id: bi, label: builtin, sub: "cd, printf, type", at: [4, 1]}
  - {id: hash, label: "table de hachage", sub: "chemins déjà trouvés", at: [4, 2], style: accent}
  - {id: path, label: "parcours du PATH", sub: "premier exécutable", at: [3, 2]}
  - {id: ko, label: "command not found", sub: "code 127", at: [2, 2], style: muted}
edges:
  - lu -> alias
  - alias -> fn
  - fn -> bi
  - bi -> hash: sinon
  - hash -> path: inconnu
  - path -> ko: rien trouvé
```

La table de hachage explique la panne la plus déroutante. Bash ne relit pas le PATH à
chaque commande : il garde le chemin complet de chaque exécutable déjà lancé. Mets
`/srv/lr11/bin` en tête du PATH, lance `ls`, puis dépose un script `ls` dans ce
répertoire. Le prochain `ls` lance toujours `/usr/bin/ls`, parce que `type ls` répond
« ls is hashed (/usr/bin/ls) ». Après `hash -r`, bash refait la recherche et trouve le
nouveau script. Affecter la variable PATH vide aussi la table, ce qui explique qu'un
`export PATH=…` « répare » parfois tout seul la situation.

Un nom qui contient une barre oblique, comme `./deploy.sh` ou `/usr/bin/ls`, saute toute
cette recherche : bash exécute directement ce fichier. Si la recherche échoue, bash appelle
la fonction `command_not_found_handle` quand elle existe, puis affiche « command not
found » et renvoie le code 127.

Trois outils contournent cet ordre. `\ls`, avec une barre oblique inverse, met le mot entre
guillemets, ce qui désactive l'alias. `command ls` ignore les fonctions et va au builtin ou
au fichier. `command -v ls` affiche ce qui serait lancé sous une forme réutilisable, ce qui
en fait la façon portable de tester dans un script qu'un outil est installé.

## Vérifie-le toi-même

Ouvre sur la VM un shell sans alias avec `bash --norc` : l'option `--norc` saute la
lecture du `.bashrc`, donc l'alias `ls` de Debian n'existe pas et `type` montre la table de
hachage. Place un répertoire vide en tête du PATH et lance `ls`. Prédis ce que lancera le
`ls` suivant, une fois un script du même nom déposé dans ce répertoire.

```bash
PATH=/srv/lr11/bin:$PATH
ls -d /srv
hash
```

- `PATH=/srv/lr11/bin:$PATH` : ajoute le répertoire en tête de la liste ; il sera fouillé
  en premier.
- `ls -d /srv` : affiche le répertoire lui-même, sans son contenu.
- `hash` : sans argument, liste la table des chemins mémorisés et leur nombre d'appels.

```console
/srv
hits	command
   1	/usr/bin/ls
```

```bash
printf '#!/bin/sh\necho "faux ls de /srv/lr11/bin"\n' > /srv/lr11/bin/ls
chmod +x /srv/lr11/bin/ls
ls -d /srv
type ls
```

- `printf '…' > /srv/lr11/bin/ls` : écrit un petit script qui affiche une phrase.
- `chmod +x` : le rend exécutable, condition pour qu'une recherche dans le PATH le retienne.
- `type ls` : dit ce que bash lancerait pour ce nom.

```console
/srv
ls is hashed (/usr/bin/ls)
```

Le nouveau script est ignoré : bash a sauté la recherche. Vide la table et recommence.

```bash
hash -r
ls -d /srv
type -a ls
```

- `hash -r` : oublie tous les chemins mémorisés.
- `type -a` : liste toutes les définitions du nom, pas seulement la première.

```console
faux ls de /srv/lr11/bin
ls is /srv/lr11/bin/ls
ls is /usr/bin/ls
ls is /bin/ls
```

```bash
nexistepas
echo $?
```

- `echo $?` : affiche le code de retour de la commande précédente.

```console
bash: nexistepas: command not found
127
```

Supprime le script avec `rm /srv/lr11/bin/ls` et ferme ce shell pour retrouver ton PATH.

## Idée reçue

« `which` dit ce que le shell va lancer. » `which` est un programme extérieur qui ne
parcourt que le PATH : il ignore les alias, les fonctions, les builtins et la table de
hachage de ton shell. Il peut donc désigner `/usr/bin/ls` alors que bash lance un alias ou
un chemin mémorisé. `type -a` interroge le shell lui-même et donne la vraie réponse.

## Relances probables

- **Pourquoi `cd` ne peut-il pas être un programme du PATH ?** Un programme tourne dans un
  processus enfant, et changer de répertoire dans l'enfant ne change pas celui du shell
  parent. `cd` doit donc être un builtin, comme l'explique [[sh-env-export]].
- **Que renvoie bash si le fichier est trouvé mais non exécutable ?** Le code 126, et 127
  quand il n'est trouvé nulle part ; les autres valeurs sont détaillées dans
  [[sh-code-retour]].
- **Pourquoi mettre `.` dans le PATH est-il dangereux ?** Le répertoire courant devient un
  lieu de recherche : si `.` précède `/usr/bin`, un fichier nommé `ls` déposé dans `/tmp`
  par un autre utilisateur serait lancé quand tu y tapes `ls`. Placé en fin de PATH, il
  piège encore les fautes de frappe, comme un `sl` posé là exprès.

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#COMMAND_EXECUTION — bash(1), « COMMAND EXECUTION » : fonction, puis builtin, puis PATH ; table de hachage consultée avant le PATH ; `command_not_found_handle`, puis code 127 ; un nom avec barre oblique est exécuté directement.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#ALIASES — bash(1), « ALIASES » : l'alias remplace un mot non entre guillemets en tête de commande, à la lecture ; il n'agit dans un shell non interactif qu'avec `expand_aliases`.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `hash` : `-r` oublie tous les chemins ; affecter PATH vide aussi la table.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `type` et `command` : `type -a` liste toutes les définitions, `command` ignore les fonctions, `command -v` décrit ce qui serait lancé.
