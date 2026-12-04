---
id: fd-heritage-fork
titre: "Après un fork, que partagent le parent et l'enfant côté fichiers ?"
niveau: 2
tags: [fork, descripteur, offset, o-append]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que `fork()` copie la table des descripteurs mais pas les
descriptions de fichiers ouvertes, et que tu en tires la conséquence : une position
commune. Il attend aussi le cas inverse, deux `open()` séparés qui s'écrasent, et le rôle
d'`O_APPEND` pour un journal écrit par plusieurs processus. Répondre « l'enfant a sa
propre copie du fichier » inquiète.

## Réponse en 30 secondes

Après `fork()`, l'enfant reçoit une copie de la table des descripteurs du parent. Chaque
descripteur copié vise la même description de fichier ouverte que celui du parent, donc
ils partagent la position courante et les drapeaux d'état. Si l'enfant écrit sept octets,
la position du parent avance aussi de sept. C'est pour cela que la sortie d'un script et
celle de ses commandes s'enchaînent dans le même fichier sans s'écraser. À l'inverse, deux
processus qui ouvrent chacun le fichier ont deux descriptions et deux positions : ils
écrivent au même endroit et s'écrasent, sauf avec `O_APPEND`, qui place chaque écriture
en fin de fichier.

## Comprendre

Dans un shell de la VM de labo, ouvre un fichier sur le descripteur 3, puis écris
depuis un sous-shell, qui est un processus enfant créé par `fork()`. Regarde la position
vue par l'enfant, puis par le parent.

```console
$ exec 3>/srv/lr02/f
$ grep pos /proc/$$/fdinfo/3
pos:	0
$ ( echo enfant >&3; echo "enfant $BASHPID"; grep pos /proc/$BASHPID/fdinfo/3 )
enfant 13830
pos:	7
$ grep pos /proc/$$/fdinfo/3
pos:	7
$ echo parent >&3
$ cat /srv/lr02/f
enfant
parent
```

L'enfant 13830 a écrit `enfant` et un saut de ligne, sept octets. Le parent n'a rien
écrit, et pourtant sa position est passée à 7. Sa propre écriture se place donc après
celle de l'enfant, et le fichier contient les deux lignes dans l'ordre.

```diagram
type: blocks
caption: Après fork, les deux descripteurs 3 visent la même description ; une écriture de l'un fait avancer la position de l'autre.
nodes:
  - {id: p3, label: "parent, fd 3", sub: "bash", at: [1, 1]}
  - {id: e3, label: "enfant, fd 3", sub: "PID 13830", at: [1, 2]}
  - {id: d, label: "description", sub: "pos 7, O_WRONLY", at: [2, 1], style: accent}
  - {id: i, label: "inode", sub: "/srv/lr02/f", at: [3, 1], style: store}
groups:
  - {label: "tables des deux processus", from: [1, 1], to: [1, 2]}
edges:
  - p3 -> d
  - e3 -> d: copie faite par fork
  - d -> i
```

La raison est dans la structure à trois étages. `fork()` duplique ce qui appartient au
processus, dont sa table des descripteurs. Les descriptions de fichiers ouvertes, elles,
appartiennent au noyau et ne sont pas dupliquées : le noyau ajoute simplement une
référence de plus. Comme la position vit dans la description, elle est commune, et chaque
`write()` la fait avancer pour les deux processus.

Le cas inverse se montre avec un petit programme Python qui crée un fichier vide, puis
fait écrire trois lignes au parent et trois à l'enfant. Dans le cas `partage`, le fichier
est ouvert avant `fork()`. Dans le cas `separe`, chaque processus l'ouvre après, sans
`O_APPEND`. Dans le cas `separe-append`, chacun l'ouvre après, avec `O_APPEND`. Le
programme et sa sortie sont dans la section suivante.

Avec la description partagée, les six lignes sont là. Avec deux ouvertures séparées, il
n'en reste que trois : chaque processus avait sa position, partie de 0, et les lignes de
même longueur ont été écrites aux mêmes endroits, le dernier écrivain gagnant. Avec
`O_APPEND`, le noyau place la position en fin de fichier avant chaque écriture, en une
seule étape atomique, et aucune ligne ne se perd, même si leur ordre dépend de
l'ordonnanceur.

C'est la règle à retenir pour un journal écrit par plusieurs processus : ouvre-le en
`O_APPEND`, ce que fait `>>` en shell. Le partage de position après `fork()` explique
aussi pourquoi `cmd > log` dans un script garde dans l'ordre les sorties de toutes les
commandes : elles héritent toutes de la même description.

## Vérifie-le toi-même

Copie le programme dans la VM. Avant de le lancer, prédis combien de lignes resteront dans
chacun des trois cas.

```bash
cat > /srv/lr02/fork.py <<'EOF'
import os, sys
mode = sys.argv[1]           # partage | separe | separe-append
f = "/srv/lr02/fork.log"
flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
os.close(os.open(f, flags, 0o644))          # fichier vide au départ
if mode == "partage":
    fd = os.open(f, os.O_WRONLY)
pid = os.fork()
if mode != "partage":
    extra = os.O_APPEND if mode == "separe-append" else 0
    fd = os.open(f, os.O_WRONLY | extra)
qui = "enfant" if pid == 0 else "parent"
for i in range(3):
    os.write(fd, f"{qui} {i}\n".encode())
if pid == 0:
    os._exit(0)
os.wait()
print(open(f).read(), end="")
EOF
```

- `cat > /srv/lr02/fork.py <<'EOF'` : écrit dans le fichier le texte placé entre les deux
  `EOF`, sans que le shell y remplace quoi que ce soit, grâce aux apostrophes.

```bash
cd /srv/lr02
for m in partage separe separe-append; do echo "== $m"; python3 fork.py $m; done
```

- `for m in …; do …; done` : lance le programme une fois par mode.
- `python3 fork.py $m` : exécute le programme avec le mode en argument.

```console
== partage
parent 0
parent 1
parent 2
enfant 0
enfant 1
enfant 2
== separe
enfant 0
enfant 1
enfant 2
== separe-append
enfant 0
parent 0
parent 1
parent 2
enfant 1
enfant 2
```

L'ordre des lignes du cas
`separe-append` peut changer d'un essai à l'autre ; leur nombre, jamais.

## Idée reçue

« Après un fork, l'enfant a ses propres fichiers, indépendants de ceux du parent. » Il a
sa propre table, mais elle vise les mêmes descriptions. Fermer un descripteur dans
l'enfant ne ferme rien chez le parent, alors que lire ou écrire déplace la position pour
les deux.

## Relances probables

- **Si l'enfant ferme son descripteur, le fichier est-il fermé ?** Non. Le noyau compte
  les références à la description et ne la libère qu'à la dernière fermeture, dans
  n'importe quel processus. C'est le même compte qui retarde la fin de fichier d'un tube,
  voir [[fd-eof-bloque]].
- **Et après `execve` ?** Les descripteurs restent ouverts dans le nouveau programme, sauf
  ceux marqués « fermer à l'exec », voir [[fd-cloexec]].
- **`O_APPEND` suffit-il pour que les lignes ne se mélangent pas ?** Il garantit qu'aucune
  écriture n'en écrase une autre ; une ligne écrite en plusieurs `write()` peut encore
  être coupée, voir [[fd-ecriture-atomique]].

## Sources

- #link https://man7.org/linux/man-pages/man2/fork.2.html#DESCRIPTION — fork(2) : l'enfant hérite de copies des descripteurs du parent, qui visent les mêmes descriptions de fichiers ouvertes et partagent position et drapeaux d'état.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_APPEND` : avant chaque écriture, la position est placée en fin de fichier, en une seule étape atomique.
- #link https://man7.org/linux/man-pages/man2/open.2.html#NOTES — open(2), NOTES : chaque `open()` crée une nouvelle description, donc une position indépendante.
- #link https://man7.org/linux/man-pages/man2/close.2.html#DESCRIPTION — close(2) : la description n'est libérée qu'à la fermeture du dernier descripteur qui la vise.
