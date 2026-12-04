---
id: sh-texte
titre: "Avec grep, awk, sort et uniq, comment sors-tu le top 10 d'un journal ?"
niveau: 2
tags: [awk, grep, sort, journalctl]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais transformer des milliers de lignes en une réponse chiffrée en
une minute, sans tableur. Il attend la chaîne `awk | sort | uniq -c | sort -rn | head`, la
raison du premier `sort`, et un mot sur la fragilité du découpage par colonnes. Un senior
sait aussi demander au journal des champs structurés plutôt que de découper du texte.

## Réponse en 30 secondes

J'extrais le champ qui m'intéresse avec `awk '{print $5}'`, puis je trie avec `sort` pour
que les valeurs identiques se suivent, parce que `uniq -c` ne compte que les lignes
adjacentes. Je trie ensuite les compteurs par ordre numérique décroissant avec `sort -rn`, et
`head` garde les dix premiers. Pour filtrer avant, `grep -E` accepte des expressions
régulières étendues et `-o` n'affiche que la partie qui correspond. Le découpage par colonnes
casse dès qu'une ligne a un format différent ; avec journald, je demande donc le champ voulu
directement, avec `journalctl -o cat --output-fields=`, ou en JSON avec `-o json`.

## Comprendre

Dans la VM, la question est : quels programmes écrivent le plus dans le journal depuis le
démarrage ? Une ligne ordinaire de `journalctl` a la même forme : date sur trois champs, nom
d'hôte, puis identifiant du programme suivi de son PID.

```console
$ journalctl -b --no-pager | tail -n 2
Dec 04 09:09:21 labo systemd-logind[733]: New session 765 of user admin.
Dec 04 09:09:21 labo systemd[1]: Started session-765.scope - Session 765 of User admin.
```

Le cinquième champ séparé par des blancs est donc l'identifiant, avec son PID et un
deux-points. Le premier réflexe, `awk '{print $5}' | uniq -c`, donne un résultat faux.

```console
$ journalctl -b --no-pager | awk '{print $5}' | uniq -c | head -4
    602 kernel:
      1 your
     81 kernel:
      8 systemd[1]:
```

`kernel` apparaît deux fois, parce que `uniq` ne fusionne que des lignes identiques qui se
suivent ; il faut trier avant de compter. La ligne `your` révèle l'autre faiblesse : un
message du noyau sur deux lignes produit une ligne de suite, dont le cinquième mot n'a rien à
voir avec un identifiant.

```diagram
type: blocks
caption: Chaque étage fait une seule transformation ; le premier sort rend les valeurs identiques adjacentes, condition pour que uniq -c les compte.
nodes:
  - {id: j, label: journalctl -b, sub: "une ligne par message", at: [1, 1], style: ext}
  - {id: a, label: awk, sub: "5e champ, sans [PID]:", at: [2, 1]}
  - {id: s1, label: sort, sub: "regroupe les doublons", at: [3, 1], style: accent}
  - {id: u, label: uniq -c, sub: "compte chaque groupe", at: [4, 1]}
  - {id: s2, label: sort -rn, sub: "compteurs décroissants", at: [4, 2]}
  - {id: h, label: head, sub: "dix premières lignes", at: [3, 2]}
edges:
  - j -> a
  - a -> s1
  - s1 -> u
  - u -> s2
  - s2 -> h
```

La version correcte nettoie le champ, trie, compte, retrie et coupe. Sur Debian, `awk` est
`mawk`, qui suit le langage awk standard. Il découpe chaque
ligne en champs sur les blancs et les nomme `$1`, `$2`… ; `sub()` remplace dans un champ le
texte qui correspond à une expression régulière. Le second `sort` doit être numérique, sinon
« 88 » passerait devant « 3720 » dans un tri alphabétique inverse.

Journald stocke pourtant chaque message avec des champs nommés : `SYSLOG_IDENTIFIER`,
`_PID`, `PRIORITY`, `_SYSTEMD_UNIT`. Demander directement le champ évite tout découpage :
`journalctl -o cat --output-fields=SYSLOG_IDENTIFIER` n'écrit que sa valeur, une par
message. Les lignes de suite disparaissent, parce que le message multiligne reste un seul
enregistrement. `-o json` sort chaque enregistrement en objet JSON, qu'on lit avec `jq`
quand il est installé ; il ne l'est pas sur la VM, où `python3 -m json.tool` permet de
regarder un enregistrement.

Pour filtrer, `grep -E` accepte les expressions régulières étendues : `+` pour « une fois ou
plus », `|` pour l'alternative, les groupes entre parenthèses, sans barres obliques inverses.
`-o` n'affiche que la partie de la ligne qui correspond, ce qui découpe sans `awk`.

## Vérifie-le toi-même

Prédis les premières lignes du classement avant de lancer la chaîne complète.

```bash
journalctl -b --no-pager | awk '{ sub(/\[[0-9]+\]:$|:$/, "", $5); print $5 }' | sort | uniq -c | sort -rn | head
```

- `journalctl -b` : les messages du démarrage en cours ; `--no-pager` écrit tout sans
  passer par `less`.
- `sub(/\[[0-9]+\]:$|:$/, "", $5)` : retire du cinquième champ un `[PID]:` ou un `:` final.
- `uniq -c` : préfixe chaque groupe de lignes identiques par son nombre.
- `sort -rn` : tri numérique (`-n`) en ordre inverse (`-r`).
- `head` : garde les dix premières lignes.

```console
   3720 sshd-session
   3033 sudo
   2955 kernel
   2895 systemd
   2275 systemd-logind
    224 stress-ng
    208 sh
     88 cloud-init
     20 (systemd)
     18 purge-releases
```

Les connexions SSH et `sudo` dominent : chaque commande lancée dans la VM par le labo ouvre
une session SSH et passe souvent par `sudo`. Refais le classement en demandant le champ au
journal.

```bash
journalctl -b -o cat --output-fields=SYSLOG_IDENTIFIER --no-pager | sort | uniq -c | sort -rn | head
```

- `-o cat` : n'écrit que les valeurs, sans date ni hôte.
- `--output-fields=SYSLOG_IDENTIFIER` : choisit le champ écrit pour chaque message.

```console
   3720 sshd-session
   3033 sudo
   2955 kernel
   2895 systemd
   2275 systemd-logind
[…]
```

Même classement ici, sans dépendre de la position d'un mot. Enfin, compte les connexions
acceptées par compte.

```bash
journalctl -b -t sshd-session --no-pager | grep -oE 'Accepted [a-z]+ for [a-z0-9_-]+' | sort | uniq -c | sort -rn
```

- `-t sshd-session` : seulement les messages de cet identifiant.
- `grep -oE` : `-E` pour les expressions étendues, `-o` pour n'afficher que la partie
  trouvée.

```console
    702 Accepted publickey for admin
     40 Accepted publickey for lr11-ops
      3 Accepted publickey for lr12-carol
```

## Idée reçue

« `uniq` supprime les doublons d'un fichier. » `uniq` ne compare chaque ligne qu'à la
précédente : sur une entrée non triée, il laisse passer tous les doublons qui ne se touchent
pas. `sort -u`, ou `sort | uniq`, donne les valeurs distinctes ; `sort | uniq -c` les compte.

## Relances probables

- **Comment avoir le top des adresses IP qui échouent en SSH ?** Même chaîne, avec un
  `grep -E` sur les messages d'échec et un `awk` qui sort le champ de l'adresse, ou mieux, un
  champ structuré quand le journal en fournit un.
- **Pourquoi le tube ne perd-il pas l'échec de `journalctl` ?** Il le perd : le code du
  pipeline est celui de `head`. `PIPESTATUS` et `pipefail` sont détaillés dans
  [[sh-pipeline-statuts]].
- **Et sur des fichiers aux noms bizarres ?** On les fournit à `grep` par `find -print0` et
  `xargs -0`, voir [[sh-find-xargs]].

## Sources

- #link https://www.freedesktop.org/software/systemd/man/257/journalctl.html — journalctl(1), version 257 : `-b`, `-t`, `--no-pager`, formats `-o cat` et `-o json`, et `--output-fields=` qui choisit les champs écrits.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.journal-fields.html — systemd.journal-fields(7), version 257 : champs `SYSLOG_IDENTIFIER`, `PRIORITY`, `_PID`, `_SYSTEMD_UNIT` d'un enregistrement.
- #link https://man7.org/linux/man-pages/man1/uniq.1.html — uniq(1) : seules les lignes adjacentes identiques sont fusionnées, d'où le tri préalable ; `-c` compte.
- #link https://man7.org/linux/man-pages/man1/sort.1.html — sort(1) : `-n` tri numérique, `-r` ordre inverse, `-u` valeurs distinctes.
- #link https://man7.org/linux/man-pages/man1/grep.1.html#REGULAR_EXPRESSIONS — grep(1), « REGULAR EXPRESSIONS » : en mode `-E`, `+`, `|` et les parenthèses sont des opérateurs sans barre oblique inverse.
- #link https://manpages.debian.org/trixie/mawk/mawk.1.en.html#8._Built-in_functions — mawk(1), Debian 13, l'`awk` par défaut de la VM : champs `$1`… `$NF` découpés sur les blancs ; `sub(r,s,t)` remplace au plus une correspondance de `r` dans `t`.
