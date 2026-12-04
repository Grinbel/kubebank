---
id: sh-guillemets-expansion
titre: "Guillemets simples, doubles ou rien : que devient une variable qui contient des espaces ?"
niveau: 1
tags: [bash, guillemets, expansion, glob]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais pourquoi `rm $f` peut effacer le mauvais fichier, et que tu
connais l'ordre des expansions qui l'explique. Il attend la différence entre `"$@"` et
`$*`. Un candidat qui répond « les guillemets doubles, c'est pour les espaces » sans parler
du globbing ni du découpage en mots n'a pas compris le mécanisme.

## Réponse en 30 secondes

Sans guillemets, bash remplace la variable par sa valeur, puis découpe le résultat en mots
sur les espaces, puis traite chaque mot comme un motif de noms de fichiers. Une variable
qui contient « rapport final.txt » devient donc deux arguments, et une variable qui contient
une étoile devient la liste des fichiers du répertoire. Les guillemets doubles gardent
l'expansion de la variable mais empêchent le découpage et le globbing. Les guillemets
simples empêchent toute expansion. La règle pratique est de toujours écrire `"$var"`, et
`"$@"` pour transmettre les arguments d'un script sans les altérer.

## Comprendre

Pour voir ce que reçoit vraiment une commande, définis une petite fonction qui compte ses
arguments et les affiche entre crochets. Place-toi dans un répertoire vide, crée un fichier dont le nom contient un
espace, et passe la variable sous trois formes.

```console
$ args() { printf '%d argument(s) :' "$#"; printf ' [%s]' "$@"; echo; }
$ f="rapport final.txt"
$ touch "$f"
$ args $f
2 argument(s) : [rapport] [final.txt]
$ args "$f"
1 argument(s) : [rapport final.txt]
$ args '$f'
1 argument(s) : [$f]
$ rm $f
rm: cannot remove 'rapport': No such file or directory
rm: cannot remove 'final.txt': No such file or directory
```

Sans guillemets, `rm` a reçu deux noms qui n'existent pas. Ici l'échec est inoffensif, mais
s'il existait un fichier `rapport`, il aurait été effacé à la place du bon. Ce
comportement vient de l'ordre fixe dans lequel bash transforme chaque mot de la ligne.

```diagram
type: blocks
caption: Les guillemets doubles laissent passer l'étape 2 et bloquent les étapes 3 et 4 ; les guillemets simples bloquent tout jusqu'à leur retrait final.
nodes:
  - {id: e1, label: "1. accolades", sub: "{a,b}.log", at: [1, 1]}
  - {id: e2, label: "2. tilde, $var, $(…), $((…))", sub: "de gauche à droite", at: [2, 1], w: 2}
  - {id: e3, label: "3. découpage en mots", sub: "sur les caractères de IFS", at: [4, 1], style: accent}
  - {id: e4, label: "4. noms de fichiers", sub: "*, ?, [...]", at: [4, 2]}
  - {id: e5, label: "5. retrait des guillemets", sub: "toujours en dernier", at: [3, 2]}
  - {id: dq, label: "\"...\"", sub: "étape 2 sans le tilde", at: [1, 2], style: muted}
edges:
  - e1 -> e2
  - e2 -> e3: hors guillemets
  - e3 -> e4
  - e4 -> e5
  - dq --> e2: entre guillemets doubles
  - dq --> e5: saute 3 et 4
```

L'étape 2 remplace la variable par sa valeur. L'étape 3, le découpage en mots, coupe ce
résultat sur chaque caractère de la variable IFS, qui vaut par défaut l'espace, la
tabulation et le retour à la ligne. Le manuel est précis : seul le résultat d'une expansion
faite hors guillemets doubles est découpé. L'étape 4 examine chaque mot obtenu, et tout mot
qui contient `*`, `?` ou `[` devient la liste des fichiers correspondants. Une variable qui
vaut `*.txt` se change ainsi en deux noms de fichiers. Si aucun fichier ne correspond, bash
laisse le motif tel quel, et `args *.pdf` reçoit le texte littéral `*.pdf`.

Les guillemets doubles laissent faire l'étape 2, parce qu'on veut la valeur, et ils
interdisent les étapes 3 et 4 sur ce qui en sort. Les guillemets simples interdisent même
l'étape 2 : `'$f'` reste le texte `$f`. L'étape 5 retire ensuite les guillemets que tu as
tapés. Seules les accolades, le découpage et les noms de fichiers peuvent augmenter le
nombre de mots, ce qui fait d'eux les trois sources de surprise.

Les paramètres positionnels, les arguments d'un script, suivent la même logique avec une
exception. `$*` et `$@` sans guillemets sont découpés comme le reste. `"$*"` colle tous les
arguments en un seul mot. `"$@"` est spécial : il produit exactement un mot par argument
reçu, espaces compris. C'est la seule forme qui transmet fidèlement les arguments d'un
script à une autre commande.

Un piège classique d'exploitation en découle : `rm -rf $dossier/*` avec une variable vide
devient `rm -rf /*`. `"${dossier:?}"` arrête le script avec une erreur si la variable est
vide ou indéfinie, avant toute suppression.

## Vérifie-le toi-même

Avec la même fonction `args`, prédis le nombre d'arguments de chaque ligne.

```bash
set -- "un deux" trois
args $*
args "$*"
args "$@"
```

- `set -- "un deux" trois` : remplace les paramètres positionnels par ces deux valeurs ;
  `--` marque la fin des options de `set`.

```console
3 argument(s) : [un] [deux] [trois]
1 argument(s) : [un deux trois]
2 argument(s) : [un deux] [trois]
```

Seul `"$@"` rend les deux arguments d'origine. Regarde maintenant plusieurs expansions sur
une seule ligne.

```bash
args ~ "~" {a,b}.log "$(echo 'x y')" $(echo 'x y')
```

- `~` : remplacé par le répertoire personnel, sauf entre guillemets.
- `{a,b}.log` : expansion des accolades, qui produit deux mots.
- `$(…)` : substitution de commande, remplacée par la sortie de la commande.

```console
7 argument(s) : [/home/admin] [~] [a.log] [b.log] [x y] [x] [y]
```

La même substitution donne un mot entre guillemets et deux mots sans. Enfin, crée un second
fichier avec `touch notes.txt` : le répertoire contient alors `notes.txt` et
`rapport final.txt`. Passe une variable qui contient un motif :

```bash
v='*.txt'
args $v
args "$v"
```

- `v='*.txt'` : les guillemets simples gardent l'étoile telle quelle dans la valeur.

```console
2 argument(s) : [notes.txt] [rapport final.txt]
1 argument(s) : [*.txt]
```

## Idée reçue

« Les guillemets ne servent que si la valeur contient des espaces. » Une valeur sans espace
reste exposée au globbing : un mot de passe ou un champ qui contient `*` ou `[` devient une
liste de fichiers. Une valeur vide, sans guillemets, disparaît purement et simplement, et
`[ $x = oui ]` devient une erreur de syntaxe. Les guillemets protègent contre les trois cas.

## Relances probables

- **Comment parcourir les noms de fichiers d'un répertoire sans casser sur les espaces ?**
  Avec `for f in ./*; do …; done` et `"$f"` dans la boucle, jamais en découpant la sortie de
  `ls`. Pour des milliers de fichiers, voir [[sh-find-xargs]].
- **Que fait `shopt -s nullglob` ?** Un motif sans correspondance disparaît au lieu de
  rester littéral, ce qui évite de traiter un fichier nommé `*.pdf` qui n'existe pas.
- **Et `[[ … ]]` ?** Dans `[[ ]]`, bash ne fait ni découpage ni globbing sur les variables ;
  `[[ $x == oui ]]` fonctionne avec une valeur vide, contrairement à `[ ]`.

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXPANSION — bash(1), « EXPANSION » : l'ordre accolades, tilde et paramètres de gauche à droite, découpage, noms de fichiers, retrait des guillemets ; seules trois expansions augmentent le nombre de mots.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXPANSION — bash(1), « EXPANSION » : seuls les résultats d'expansion hors guillemets doubles sont découpés, sur les caractères de IFS.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXPANSION — bash(1), « EXPANSION » : un motif sans correspondance reste inchangé, sauf avec `nullglob`.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#PARAMETERS — bash(1), « PARAMETERS » : `"$*"` donne un seul mot, `"$@"` un mot par paramètre.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXPANSION — bash(1), « EXPANSION » : `${parameter:?word}` écrit une erreur et arrête un shell non interactif si le paramètre est vide ou indéfini.
