---
id: fd-tampons
titre: "Pourquoi cmd | grep affiche-t-il ses lignes par paquets ?"
niveau: 3
tags: [tampon, stdio, stdbuf, tube]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu distingues le tampon du noyau, celui du tube, du tampon de la
bibliothèque d'entrées-sorties, qui vit dans le processus. Il attend la règle : par ligne
vers un terminal, par bloc vers un tube ou un fichier, et les remèdes `stdbuf -oL`,
`grep --line-buffered` et `python3 -u`. Accuser le tube, ou dire que « grep est lent »,
inquiète.

## Réponse en 30 secondes

Le paquet ne vient pas du tube mais du programme qui écrit. La bibliothèque standard,
stdio en C et son équivalent en Python, accumule la sortie dans un tampon en mémoire du
processus et n'appelle `write()` que de temps en temps. Si la sortie standard est un
terminal, elle vide le tampon à chaque fin de ligne. Si c'est un tube ou un fichier, elle
attend que le tampon soit plein ou que le programme se termine. Donc un programme qui
affiche une ligne par seconde dans `| grep` semble muet, puis tout arrive d'un coup. Je
force le mode ligne avec `python3 -u`, `grep --line-buffered`, ou `stdbuf -oL` pour un
programme C.

## Comprendre

Dans la VM de labo, un petit programme Python affiche `ligne 0`, `ligne 1` et `ligne 2`,
une par seconde. Envoie sa sortie dans une fonction shell `horo` qui préfixe chaque ligne
reçue par l'heure de réception.

```console
$ python3 boucle.py | horo
08:59:43 ligne 0
08:59:43 ligne 1
08:59:43 ligne 2
$ python3 -u boucle.py | horo
08:59:43 ligne 0
08:59:44 ligne 1
08:59:45 ligne 2
```

Sans option, les trois lignes arrivent à la même seconde, à la fin du programme. Avec
`-u`, elles arrivent une par seconde. `strace` montre la cause : sans option, le programme
fait un seul appel `write(1, "ligne 0\nligne 1\nligne 2\n", 24)` en sortant. Les lignes
attendaient dans la mémoire du processus, pas dans le tube.

```diagram
type: blocks
caption: Les lignes attendent dans le tampon de la bibliothèque, à l'intérieur du processus ; le tube ne reçoit rien avant l'appel write().
nodes:
  - {id: pr, label: "print()", sub: "ligne 0, 1, 2", at: [1, 1]}
  - {id: buf, label: "tampon stdio", sub: "vidé plein ou à la sortie", at: [2, 1], style: accent}
  - {id: tube, label: "tube", sub: "tampon du noyau", at: [3, 1]}
  - {id: lec, label: "lecteur", sub: "horo, grep", at: [4, 1], style: ext}
groups:
  - {label: "processus python", from: [1, 1], to: [2, 1]}
edges:
  - pr -> buf: copie en mémoire
  - buf => tube: un write() de 24 octets
  - tube -> lec: read()
```

La règle vient de la bibliothèque standard du C, décrite dans `setvbuf(3)`. Un flux peut
être sans tampon, avec tampon par ligne, ou avec tampon par bloc. Par défaut, tout est par
bloc, sauf un flux relié à un terminal, qui passe par ligne ; la sortie d'erreur n'a pas de
tampon. Le programme ne choisit donc pas : la bibliothèque regarde si le descripteur 1
est un terminal, et décide. Python 3 suit la même logique pour sa sortie standard. Lancé
dans un terminal de la VM, le même programme fait trois `write()` de huit octets, un par
ligne ; `-u` force le mode sans tampon dans tous les cas.

Ce choix a une raison : un appel système coûte cher. Écrire un fichier de journal ligne à
ligne avec un `write()` par ligne serait bien plus lent que d'en écrire quelques kilooctets
d'un coup. Vers un terminal, un humain attend chaque ligne ; vers un tube, la machine
préfère le débit.

Le piège se multiplie dans un pipeline. Chaque programme intermédiaire a son propre
tampon. `python3 -u boucle.py | grep ligne | horo` regroupe encore les lignes, cette fois
dans `grep`, dont la sortie est un tube. `grep --line-buffered` corrige ce maillon. Pour
un outil C sans option équivalente, comme `tr`, `stdbuf -oL` change le mode de son flux
de sortie au démarrage. `stdbuf` ne fonctionne qu'avec un programme qui utilise stdio
sans régler lui-même ses tampons : `cat` ou `dd`, qui écrivent directement avec
`write()`, ne sont pas concernés.

Le mode sans tampon a un coût caché. Avec `-u`, `strace` montre quatre appels `write()`
par ligne : `"ligne"`, `" "`, le chiffre, puis `"\n"`. Une ligne écrite en plusieurs
morceaux peut être coupée par un autre écrivain du même tube, ce que traite
[[fd-ecriture-atomique]].

## Vérifie-le toi-même

Crée le programme et la fonction `horo`, puis prédis à quelle heure arrive chaque ligne
dans les quatre pipelines.

```bash
cat > /srv/lr02/boucle.py <<'EOF'
import time
for i in range(3):
    print("ligne", i)
    time.sleep(1)
EOF
cd /srv/lr02
horo() { while read -r l; do echo "$(date +%T) $l"; done; }
```

- `cat > fichier <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.
- `horo() { …; }` : définit une fonction shell qui lit chaque ligne et la préfixe par
  l'heure.
- `read -r` : lit une ligne sans interpréter les barres obliques inverses.
- `date +%T` : affiche l'heure sous la forme heures:minutes:secondes.

```bash
python3 -u boucle.py | grep ligne | horo
python3 -u boucle.py | grep --line-buffered ligne | horo
```

- `python3 -u` : sortie standard sans tampon.
- `grep --line-buffered` : vide le tampon de sortie de `grep` à chaque ligne.

```console
08:59:49 ligne 0
08:59:49 ligne 1
08:59:49 ligne 2
08:59:49 ligne 0
08:59:50 ligne 1
08:59:51 ligne 2
```

```bash
python3 -u boucle.py | tr a-z A-Z | horo
python3 -u boucle.py | stdbuf -oL tr a-z A-Z | horo
```

- `tr a-z A-Z` : passe les lettres en majuscules.
- `stdbuf -oL` : lance la commande avec sa sortie standard en tampon par ligne ; `-o`
  vise la sortie, `L` le mode ligne.

```console
08:59:55 LIGNE 0
08:59:55 LIGNE 1
08:59:55 LIGNE 2
08:59:55 LIGNE 0
08:59:56 LIGNE 1
08:59:57 LIGNE 2
```

Compte enfin les appels système dans le cas groupé.

```bash
strace -e trace=write -o /srv/lr02/w python3 boucle.py | cat > /dev/null
grep ligne /srv/lr02/w
```

- `strace -e trace=write` : ne trace que `write` ; `-o /srv/lr02/w` : écrit la trace dans
  ce fichier.

```console
write(1, "ligne 0\nligne 1\nligne 2\n", 24) = 24
```

## Idée reçue

« Le tube retient les données. » Un tube transmet ce qu'on y écrit dès l'appel
`write()`, et le lecteur bloqué le reçoit aussitôt. Ce qui retient les lignes, c'est le
tampon de la bibliothèque dans le processus écrivain, qui n'a pas encore appelé
`write()`.

## Relances probables

- **Pourquoi les messages d'erreur, eux, arrivent-ils tout de suite ?** La sortie
  d'erreur n'a pas de tampon par défaut, d'après `setvbuf(3)`. C'est aussi pourquoi
  erreurs et sortie normale peuvent paraître désordonnées dans un même fichier.
- **Que se passe-t-il si le programme est tué par SIGKILL ?** Le contenu du tampon est
  perdu, puisqu'il n'a jamais été passé au noyau. Un programme qui se termine normalement
  le vide à la sortie. Dans la VM, `timeout -s KILL 1.5 python3 boucle.py | cat`
  n'affiche rien, alors que deux lignes avaient déjà été produites.
- **Comment un tube transmet-il ensuite les données ?** Par son propre tampon dans le
  noyau, de 64 Kio par défaut, voir [[fd-tubes]].

## Sources

- #link https://man7.org/linux/man-pages/man3/setvbuf.3.html#DESCRIPTION — setvbuf(3) : trois modes de tampon ; par défaut tout est par bloc, sauf un flux relié à un terminal, par ligne ; la sortie d'erreur est sans tampon.
- #link https://man7.org/linux/man-pages/man1/stdbuf.1.html#DESCRIPTION — stdbuf(1) : `-o L` met la sortie standard en tampon par ligne ; sans effet si la commande règle ses tampons elle-même ou n'utilise pas stdio, comme `cat` et `dd`.
- #link https://man7.org/linux/man-pages/man1/grep.1.html#OPTIONS — grep(1), `--line-buffered` : tampon par ligne en sortie, au prix d'une perte de performance.
- #link https://man7.org/linux/man-pages/man3/stdio.3.html#DESCRIPTION — stdio(3) : les flux de la bibliothèque standard et leur association à un descripteur.
- #link https://man7.org/linux/man-pages/man3/exit.3.html#DESCRIPTION — exit(3) : à la sortie normale, tous les flux stdio ouverts sont vidés et fermés.
