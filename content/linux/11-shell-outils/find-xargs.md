---
id: sh-find-xargs
titre: "find, xargs, -exec : comment traiter des milliers de fichiers aux noms bizarres ?"
niveau: 2
tags: [find, xargs, arg-max, fichiers]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais traiter un grand nombre de fichiers sans casser sur un espace,
un retour à la ligne ou un nom qui commence par un tiret. Il attend `-print0` avec
`xargs -0`, ou `-exec … +`, et l'origine de « Argument list too long ». Un candidat qui
écrit `rm $(find …)` ou `find … | xargs rm` en production inquiète.

## Réponse en 30 secondes

`find … | xargs commande` découpe les noms sur les espaces et les retours à la ligne, donc
un fichier nommé « rapport final.log » devient deux arguments faux. La forme sûre est
`find … -print0 | xargs -0 commande` : les noms sont séparés par un octet nul, le seul
caractère interdit dans un nom de fichier. `find … -exec commande {} +` fait la même chose
sans tube. Les deux regroupent les noms en lots, ce qui évite « Argument list too long ».
Cette erreur vient du noyau : `execve` refuse une liste d'arguments et d'environnement trop
grosse, environ 2 Mio par défaut, ce qu'atteint vite un `*` sur cent mille fichiers.

## Comprendre

Un répertoire `logs` contient quatre fichiers : `normal.log`, `rapport final.log`,
`-v.log` et un nom qui contient un retour à la ligne, `saut` puis `ligne.log`. Passe-les à
`ls -l` avec un simple tube.

```console
$ find logs -name '*.log' | xargs ls -l
ls: cannot access 'logs/rapport': No such file or directory
ls: cannot access 'final.log': No such file or directory
ls: cannot access 'logs/saut': No such file or directory
ls: cannot access 'ligne.log': No such file or directory
-rw-rw-r-- 1 admin admin 0 Dec  4 08:50 logs/-v.log
-rw-rw-r-- 1 admin admin 0 Dec  4 08:50 logs/normal.log
```

Deux fichiers sur quatre sont perdus, et `ls` cherche à leur place des noms qui n'existent
pas. Avec `rm`, ces noms fantômes pourraient correspondre à de vrais fichiers. `find` écrit
un nom par ligne, et `xargs` découpe par défaut sur tout blanc : un nom qui contient un espace
ou un retour à la ligne ne survit pas au voyage. Avec `-print0`, `find` termine chaque nom par
un octet nul, et `xargs -0` découpe sur cet octet seulement. Comme le noyau interdit l'octet
nul dans un chemin, aucun nom ne peut tromper ce découpage.

Le nom `-v.log` pose un autre problème. Tapé dans le répertoire, `ls *.log` devient
`ls -v.log normal.log …`, et `ls` lit `-v.log` comme une suite d'options : il répond
« invalid option -- '.' ». Les noms produits par `find logs` commencent par `logs/`, ce qui
les protège. Avec un motif du shell, écris `./*.log` ou place `--` avant les noms.

```diagram
type: blocks
caption: Le shell tente un seul execve avec cent mille noms, que le noyau refuse ; xargs et find -exec + découpent la liste en lots qui tiennent dans la limite.
nodes:
  - {id: glob, label: "ls *.log", sub: "le shell développe", at: [1, 1]}
  - {id: one, label: "un seul execve", sub: "100 000 noms", at: [2, 1]}
  - {id: e2big, label: "E2BIG", sub: "Argument list too long, 126", at: [3, 1], style: muted}
  - {id: find, label: "find -print0", sub: "noms séparés par \\0", at: [1, 2]}
  - {id: xargs, label: "xargs -0", sub: "lots de 128 Kio au plus", at: [2, 2], style: accent}
  - {id: lots, label: "51 execve", sub: "1 985 noms au plus par lot", at: [3, 2]}
edges:
  - glob -> one
  - one -> e2big
  - find -> xargs: tube
  - xargs -> lots
```

L'erreur « Argument list too long » n'est pas une limite du shell. Quand bash lance `ls`
avec cent mille noms, il appelle `execve`, et le noyau refuse avec l'erreur E2BIG si les
arguments et l'environnement réunis dépassent la limite. Sur Linux, cette limite vaut le
quart de la limite de pile du processus : `ulimit -s` affiche 8192 Kio dans la VM, d'où
2 097 152 octets pour `getconf ARG_MAX`. Une chaîne seule ne peut pas dépasser 32 pages,
soit 128 Kio. Bash rapporte l'échec avec le code 126.

`xargs` et `find -exec … +` contournent la limite en lançant plusieurs fois la commande,
chaque fois avec autant de noms qu'un lot en contient. GNU `xargs` plafonne par défaut un lot
à 128 Kio, même si le noyau en accepterait davantage. `-exec commande {} \;`, avec un
point-virgule, lance au contraire un processus par fichier : correct, mais cent mille
`fork` et `execve` coûtent cher.

Un dernier piège : sans entrée, GNU `xargs` lance quand même la commande une fois, sans
argument. `find … | xargs rm -f` sur une recherche vide est inoffensif, mais
`xargs chmod 600` réclamerait un opérande. L'option `-r` empêche ce lancement à vide.

## Vérifie-le toi-même

Travaille dans un répertoire à toi, par exemple `/srv/lr11`. Crée d'abord les quatre
fichiers piégés.

```bash
mkdir logs && touch logs/normal.log 'logs/rapport final.log' logs/-v.log $'logs/saut\nligne.log'
```

- `mkdir logs &&` : crée le répertoire, puis lance `touch` seulement si la création a réussi.
- `touch` : crée chaque fichier vide nommé en argument.
- `$'…\n…'` : forme de bash qui transforme `\n` en vrai retour à la ligne dans le nom.

Prédis les quatre lignes de la forme sûre, puis lance-la.

```bash
find logs -name '*.log' -print0 | xargs -0 ls -l
```

- `-name '*.log'` : ne garde que les noms qui finissent par `.log` ; les guillemets
  empêchent le shell de développer le motif lui-même.
- `-print0` : écrit chaque nom suivi d'un octet nul au lieu d'un retour à la ligne.
- `xargs -0` : découpe son entrée sur l'octet nul seulement.
- `ls -l` : format long, une ligne par fichier.

```console
-rw-rw-r-- 1 admin admin 0 Dec  4 09:32  logs/-v.log
-rw-rw-r-- 1 admin admin 0 Dec  4 09:32  logs/normal.log
-rw-rw-r-- 1 admin admin 0 Dec  4 09:32 'logs/rapport final.log'
-rw-rw-r-- 1 admin admin 0 Dec  4 09:32 'logs/saut'$'\n''ligne.log'
```

Les quatre fichiers sont là. Quand sa sortie est un terminal, GNU `ls` écrit les noms
ambigus entre apostrophes, et le retour à la ligne sous la forme `$'\n'`, qu'on peut
recopier dans le shell ; redirigée vers un fichier ou un tube, la même commande écrit le nom
brut, sur deux lignes. Crée maintenant cent mille fichiers au nom long dans un répertoire
`big`, après `mkdir big && cd big`.

```bash
seq -f "fichier-avec-un-nom-assez-long-pour-remplir-la-liste-%06g.log" 1 100000 | xargs touch
ls *.log > /dev/null
echo $?
```

- `seq -f "…%06g.log" 1 100000` : écrit cent mille noms numérotés sur six chiffres.
- `xargs touch` : crée les fichiers par lots ; les noms ne contiennent aucun blanc.
- `> /dev/null` : jette la sortie de `ls`, seul le code compte.

```console
bash: /usr/bin/ls: Argument list too long
126
```

Compte les lots que fabrique `find -exec … +`.

```bash
find . -name '*.log' -exec sh -c 'echo "$# fichiers"' sh {} + | sort | uniq -c
```

- `-exec … {} +` : ajoute autant de noms que possible à la place de `{}`, lot par lot.
- `sh -c '…' sh` : le second `sh` devient `$0`, et les noms reçus sont `$1`, `$2`… ; `$#`
  les compte.
- `sort | uniq -c` : regroupe les lignes identiques et compte chaque groupe.

```console
     50 1985 fichiers
      1 750 fichiers
```

Cinquante et un lancements suffisent pour cent mille fichiers, soit 50 × 1 985 + 750 :
chaque nom compte 65 caractères et son octet nul, et 1 985 noms font 131 010 octets, juste
sous les 131 072 du tampon. `find … -print0 | xargs -0` produit les mêmes lots. Reviens au
répertoire parent avec `cd ..`, puis supprime `big` et `logs` avec `rm -rf`.

## Idée reçue

« Pour éviter Argument list too long, il suffit d'augmenter une limite du shell. » La limite
est celle de l'appel système `execve`. On peut la relever en augmentant `ulimit -s`, puisque
le noyau en prend le quart, jusqu'à un plafond de 6 Mio, mais la vraie solution est de ne pas tout passer d'un coup :
`find -exec … +`, `xargs`, ou une boucle `for` sur le motif, qui ne lance aucun `execve`
pour la liste elle-même.

## Relances probables

- **Comment paralléliser le traitement ?** `xargs -0 -P 4 -n 100` lance jusqu'à quatre
  commandes en même temps, chacune avec cent noms au plus.
- **Pourquoi `for f in *.log` ne déclenche-t-il pas l'erreur ?** La boucle est interne au
  shell : la liste reste dans sa mémoire et aucun `execve` ne la reçoit. Seul le lancement
  d'un programme est limité. Les guillemets autour de `"$f"` restent nécessaires, voir
  [[sh-guillemets-expansion]].
- **Et pour supprimer ?** `find … -delete` supprime sans lancer aucun processus.

## Sources

- #link https://man7.org/linux/man-pages/man1/find.1.html#UNUSUAL_FILENAMES — find(1), « Unusual filenames » et actions `-print0`, `-exec command {} +` et `-exec command ;` : regroupement des noms à la manière de xargs, ou un lancement par fichier.
- #link https://man7.org/linux/man-pages/man1/xargs.1.html — xargs(1) : `-0` découpe sur l'octet nul ; `-s` plafonné par défaut à 128 Kio ; `-r` évite le lancement sans entrée, qui sinon a lieu une fois ; `-P` et `-n`.
- #link https://man7.org/linux/man-pages/man2/execve.2.html#DESCRIPTION — execve(2), « Limits on size of arguments and environment » : limite au quart de RLIMIT_STACK, plafonnée aux trois quarts de 8 Mio, 32 pages par chaîne, erreur E2BIG.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS — bash(1), « EXIT STATUS » : 126 quand la commande est trouvée mais ne peut pas être exécutée.
