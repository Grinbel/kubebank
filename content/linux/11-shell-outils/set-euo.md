---
id: sh-set-euo
titre: "set -euo pipefail : que protège chaque option, et où te trahit-elle ?"
niveau: 2
tags: [bash, set-e, pipefail, script]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu ne prends pas `set -e` pour une garantie. Il attend le rôle de chacune
des trois options, puis les cas où `-e` est ignoré : dans un `if`, autour de `&&` et `||`,
dans une fonction appelée en condition. Un candidat qui dit « avec `set -e`, le script
s'arrête à la première erreur » sans réserve n'a jamais débogué un script qui a continué.

## Réponse en 30 secondes

`set -e` arrête le script quand une commande échoue, `set -u` le fait échouer sur une
variable jamais définie, et `pipefail` donne à un pipeline le code du dernier étage en
échec au lieu du seul dernier étage. C'est une bonne base, mais `-e` a des trous
documentés. Il est ignoré dans le test d'un `if` ou d'un `while`, à gauche d'un `&&` ou d'un
`||`, et dans toute fonction appelée dans un de ces contextes, corps compris. Il ne voit pas
non plus l'échec d'une substitution dans `local v=$(…)`. Pour les étapes critiques, je teste
donc le code explicitement.

## Comprendre

Voici un script de la VM sous `set -e`. Sa fonction `verifie` contient un `false`, qui devrait
tout arrêter.

```bash
#!/bin/bash
set -e
verifie() {
  false
  echo "  suite de verifie après false"
}
if verifie; then echo "if : verifie a réussi"; fi
false && echo "non"
echo "après false && … : on continue"
false || true
verifie || echo "jamais"
echo "fin du script, code de verifie ignoré"
```

Lance-le avec `./e2.sh; echo "code $?"` :

```console
  suite de verifie après false
if : verifie a réussi
après false && … : on continue
  suite de verifie après false
fin du script, code de verifie ignoré
code 0
```

Le script va au bout et renvoie 0. Le `false` de la fonction n'a rien arrêté, parce que la
fonction est appelée comme test d'un `if`. Le manuel le dit : dans un contexte où `-e` est
ignoré, aucune commande du corps de la fonction n'est concernée, même si `-e` est actif. Pire,
la fonction renvoie le code de son `echo` final, 0, et le `if` croit qu'elle a réussi.

```diagram
type: blocks
caption: Le même false sous set -e arrête le script sur une ligne seule et passe inaperçu dans les quatre autres contextes.
nodes:
  - {id: seul, label: "false", sub: "ligne seule, ou v=$(false)", at: [1, 1]}
  - {id: cond, label: "if verifie; then", sub: "false dans verifie", at: [1, 2]}
  - {id: et, label: "false && echo non", at: [1, 3]}
  - {id: ou, label: "verifie || echo …", sub: "false dans verifie", at: [1, 4]}
  - {id: loc, label: "local v=$(false)", at: [1, 5]}
  - {id: r1, label: "arrêt du script", sub: "code 1", at: [2, 1], style: accent}
  - {id: r2, label: "continue", sub: "le if voit un succès", at: [2, 2], style: muted}
  - {id: r3, label: "continue", sub: "le echo est sauté", at: [2, 3], style: muted}
  - {id: r4, label: "continue", sub: "verifie va jusqu'au bout", at: [2, 4], style: muted}
  - {id: r5, label: "continue", sub: "code de local : 0", at: [2, 5], style: muted}
edges:
  - seul -> r1
  - cond -> r2
  - et -> r3
  - ou -> r4
  - loc -> r5
```

Ces exceptions ont une raison. Un `if`, un `&&` ou un `||` existent pour réagir à un échec :
arrêter le script à cet endroit rendrait ces constructions inutilisables. Le shell suspend
donc `-e` pour toute la commande testée. Le piège de `local` est différent : dans
`local v=$(false)`, le code retenu est celui du builtin `local`, qui a réussi à créer la
variable. Une simple affectation `v=$(false)` garde au contraire le code de la
substitution, et le script s'arrête.

`set -u` protège d'une faute de frappe ou d'une variable oubliée. Sans lui,
`rm -rf "/srv/lr11/q5/$CIBLE"` avec `CIBLE` indéfinie devient `rm -rf "/srv/lr11/q5/"` et
efface tout le répertoire.
Avec lui, bash écrit « CIBLE: unbound variable » et s'arrête avant le `rm`. Pour une variable
réellement facultative, `${CIBLE:-défaut}` fournit une valeur de repli et passe sans erreur.

`pipefail` comble un autre trou. Le code d'un pipeline est par défaut celui du dernier
étage : dans `grep motif /fichier/absent | sort`, `sort` réussit sur une entrée vide et le
pipeline vaut 0. Avec `pipefail`, il prend le code du dernier étage en échec, ici le 2 de
`grep`, et `-e` peut enfin réagir.

Ces trois options réduisent les dégâts, elles ne remplacent pas un test explicite. Une
étape dont l'échec doit tout arrêter s'écrit `commande || { echo "échec" >&2; exit 1; }`, et
une fonction de contrôle ne s'appelle pas en condition si son corps doit s'interrompre.

## Vérifie-le toi-même

Prédis le code de sortie de chaque script avant de le lancer. Le premier montre `-e` sur
un `grep` qui ne trouve rien, ce qui est un code 1 normal.

```bash
printf '#!/bin/bash\nset -e\necho "début"\ngrep -q zzzz /etc/passwd\necho "jamais affiché"\n' > e1.sh
chmod +x e1.sh; ./e1.sh; echo "code $?"
```

- `grep -q` : n'affiche rien, ne renvoie que le code ; 1 quand aucune ligne ne correspond.
- `chmod +x` : rend le script exécutable.

```console
début
code 1
```

Le deuxième oppose `local` à une affectation simple, dans `e3.sh` :

```bash
#!/bin/bash
set -e
f() { local v=$(false); echo "local masque l'échec"; }
f
g() { v=$(false); echo "jamais"; }
g
echo "jamais non plus"
```

```console
local masque l'échec
code 1
```

Le troisième, `u1.sh`, montre `-u` et une valeur de repli :

```bash
#!/bin/bash
set -u
echo "cible : ${CIBLE:-défaut}"
rm -rf "/srv/lr11/q5/$CIBLE"
echo "jamais"
```

- `${CIBLE:-défaut}` : vaut `défaut` si `CIBLE` est vide ou indéfinie, sans erreur.
- `rm -rf` : supprime récursivement et sans confirmation.

```console
cible : défaut
./u1.sh: line 4: CIBLE: unbound variable
code 1
```

Le dernier, `p1.sh`, lance le même pipeline sans puis avec `pipefail` :

```bash
#!/bin/bash
set -e
grep motif /fichier/absent | sort
echo "sans pipefail : code du pipeline 0, on continue"
set -o pipefail
grep motif /fichier/absent | sort
echo "jamais"
```

- `set -o pipefail` : active l'option pour la suite du script.

```console
grep: /fichier/absent: No such file or directory
sans pipefail : code du pipeline 0, on continue
grep: /fichier/absent: No such file or directory
code 2
```

## Idée reçue

« `set -e`, c'est l'équivalent d'une exception : toute erreur remonte et arrête tout. » Une
exception se propage quel que soit le contexte d'appel ; `-e` dépend du contexte, et un
simple `if` autour d'un appel de fonction le désactive pour tout le code appelé. Le
comportement est voulu et documenté dans le manuel de bash.

## Relances probables

- **Comment connaître le code de chaque étage d'un pipeline, et pas seulement du pire ?**
  Avec le tableau `PIPESTATUS`, détaillé dans [[sh-pipeline-statuts]].
- **Comment faire le ménage quand `-e` arrête le script ?** Avec `trap … EXIT`, qui
  s'exécute aussi sur une sortie provoquée par `-e`, voir [[sh-trap]].
- **Pourquoi `grep` arrête-t-il un script alors qu'il n'y a pas d'erreur ?** Parce que 1
  veut dire « rien trouvé », un échec pour le shell ; les conventions sont dans
  [[sh-code-retour]]. On écrit `grep … || true` quand l'absence est normale.

## Sources

- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS » : `-e` ignoré après `while` et `until`, dans le test d'un `if`, dans une liste `&&` ou `||` sauf la dernière commande, et dans tout le corps d'une fonction appelée dans ce contexte ; `-u` ; `pipefail`.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_GRAMMAR — bash(1), « SHELL GRAMMAR », Pipelines : le code d'un pipeline est celui de la dernière commande, sauf avec `pipefail`.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#SHELL_BUILTIN_COMMANDS — bash(1), « SHELL BUILTIN COMMANDS », `local` : le code de retour est 0 sauf si `local` est utilisé hors d'une fonction ou avec un nom invalide.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXPANSION — bash(1), « EXPANSION » : `${parameter:-word}` substitue `word` si le paramètre est vide ou indéfini.
