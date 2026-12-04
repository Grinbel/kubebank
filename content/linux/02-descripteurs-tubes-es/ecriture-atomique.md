---
id: fd-ecriture-atomique
titre: "Deux processus écrivent dans le même journal : les lignes se mélangent-elles ?"
niveau: 4
tags: [o-append, pipe-buf, atomicite, rename]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais exactement ce que le noyau garantit, et à quelle échelle :
un appel `write()`, pas une ligne. Il attend `O_APPEND` pour un fichier, la limite
`PIPE_BUF` de 4 096 octets pour un tube, l'écriture partielle ailleurs, et `rename` pour
remplacer un fichier d'un coup. Répondre « oui, il faut un verrou » ou « non, Linux
s'en occupe » sans condition inquiète.

## Réponse en 30 secondes

Le noyau raisonne par appel `write()`, pas par ligne. Dans un fichier ouvert avec
`O_APPEND`, comme avec `>>`, le déplacement en fin de fichier et l'écriture forment une
seule étape atomique : deux processus qui écrivent chacun une ligne entière par appel ne
s'écrasent pas et ne se coupent pas, sur un système de fichiers local. Si un programme
écrit sa ligne en plusieurs appels, un autre peut s'intercaler au milieu. Dans un tube,
une écriture de 4 096 octets au plus, `PIPE_BUF`, est atomique ; au-delà, elle peut être
découpée et mélangée. Pour remplacer un fichier entier, on écrit un fichier temporaire
puis on le renomme : `rename` est atomique.

## Comprendre

Dans la VM de labo, un petit programme `ecrit.py` écrit des lignes faites d'une seule
lettre, et `verif.py` compte les lignes qui contiennent deux lettres différentes, donc
mélangées. Lance deux écrivains en même temps vers le même fichier ouvert par `>>`, avec
20 000 lignes de 100 octets chacun, d'abord en un `write()` par ligne, puis en deux.

```console
40000 lignes, 0 mélangées
40000 lignes, 19406 mélangées
```

Avec un appel par ligne, aucune ligne n'est perdue ni coupée. Avec deux appels par ligne,
près de la moitié des lignes contiennent les deux lettres : l'autre écrivain s'est glissé
entre la première et la seconde moitié. Le fichier était pourtant ouvert en `O_APPEND`
dans les deux cas.

L'explication est dans `open(2)`. Avec `O_APPEND`, avant chaque `write()`, la position est
placée en fin de fichier, et ce déplacement plus l'écriture forment une seule étape
atomique. Aucune écriture n'en écrase une autre, parce qu'aucun écrivain ne peut écrire à
une position devenue périmée. Mais la garantie porte sur un appel. Une ligne écrite en
deux appels fait deux étapes indépendantes, et rien n'empêche un autre processus de
placer la sienne entre les deux. C'est exactement ce que fait Python lancé avec `-u`, qui
écrit `print("ligne", i)` en quatre appels.

Les tubes ont leur propre règle, plus étroite. `pipe(7)` garantit qu'une écriture de
`PIPE_BUF` octets au plus, 4 096 sur Linux, arrive d'un seul tenant. Au-delà, le noyau peut
découper l'écriture et la mélanger avec celles d'autres processus, en particulier quand le
tube est plein et que l'écrivain doit attendre de la place. Pour le voir, deux écrivains
envoient 5 000 lignes chacun dans un tube lu lentement, par blocs de 512 octets, avec
`dd`.

```console
10000 lignes, 0 mélangées
10000 lignes, 2588 mélangées
```

La première ligne correspond à des lignes de 4 096 octets, la seconde à des lignes de
8 192 octets. Sous la limite, aucun mélange ; au-dessus, plus d'une ligne sur quatre est
abîmée. Avec un lecteur rapide comme `cat`, le même essai à 8 192 octets n'a produit
aucun mélange : le défaut dépend du remplissage du tube, donc de la charge, ce qui le rend
rare en test et fréquent en production.

Hors de ces deux cas, l'écriture peut même être partielle. `write(2)` peut écrire moins
d'octets que demandé, par exemple sur une socket ou si un signal l'interrompt, et renvoie
le nombre réellement écrit : un programme correct boucle jusqu'à tout écrire.

Pour remplacer un fichier entier, la bonne méthode est différente : écrire le nouveau
contenu dans un fichier temporaire du même répertoire, puis le renommer sur l'ancien.
`rename(2)` remplace la cible de façon atomique : un lecteur voit soit l'ancien contenu,
soit le nouveau, jamais un fichier à moitié écrit ni un fichier absent.

## Vérifie-le toi-même

Crée les deux programmes, puis prédis le nombre de lignes mélangées dans chacun des
quatre essais.

```bash
cd /srv/lr02
cat > ecrit.py <<'EOF'
import os, sys
# usage : ecrit.py LETTRE TAILLE NOMBRE [morceaux]
lettre, taille, nombre = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
ligne = (lettre * (taille - 1) + "\n").encode()
morceaux = len(sys.argv) > 4
for _ in range(nombre):
    if morceaux:                       # une ligne en deux write()
        os.write(1, ligne[:taille // 2]); os.write(1, ligne[taille // 2:])
    else:                              # une ligne en un seul write()
        os.write(1, ligne)
EOF
cat > verif.py <<'EOF'
import sys
total = mauvaises = 0
for l in open(sys.argv[1], "rb"):
    total += 1
    if len(set(l.rstrip(b"\n"))) != 1:   # une ligne saine ne contient qu'une lettre
        mauvaises += 1
print(f"{total} lignes, {mauvaises} mélangées")
EOF
```

- `cat > fichier <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.

```bash
python3 ecrit.py A 100 20000 >> j1 & python3 ecrit.py B 100 20000 >> j1 & wait
python3 verif.py j1
python3 ecrit.py A 100 20000 m >> j2 & python3 ecrit.py B 100 20000 m >> j2 & wait
python3 verif.py j2
```

- `>> j1` : chaque écrivain ouvre `j1` en mode ajout, avec `O_APPEND`.
- `&` : lance l'écrivain en arrière-plan, pour que les deux tournent ensemble.
- `wait` : attend la fin des processus d'arrière-plan.
- `m` : quatrième argument qui fait écrire chaque ligne en deux appels.

```console
40000 lignes, 0 mélangées
40000 lignes, 19406 mélangées
```

Passe aux tubes.

```bash
{ python3 ecrit.py A 4096 5000 & python3 ecrit.py B 4096 5000 & wait; } | dd bs=512 status=none > t1
python3 verif.py t1
{ python3 ecrit.py A 8192 5000 & python3 ecrit.py B 8192 5000 & wait; } | dd bs=512 status=none > t2
python3 verif.py t2
```

- `{ …; } | dd` : les deux écrivains partagent la même extrémité d'écriture du tube.
- `dd bs=512` : lit le tube par blocs de 512 octets, ce qui le laisse souvent plein.
- `status=none` : supprime le bilan que `dd` affiche à la fin.

```console
10000 lignes, 0 mélangées
10000 lignes, 2588 mélangées
```

Le nombre exact de lignes mélangées
change à chaque essai ; il reste nul à 4 096 octets.

## Idée reçue

« Un fichier ouvert en `O_APPEND` garantit des lignes intactes. » Il garantit des appels
`write()` intacts. Une bibliothèque qui écrit une ligne en plusieurs appels, ou un message
plus long que son tampon, produit des lignes coupées même en mode ajout.

## Relances probables

- **Pourquoi les journaux d'un service systemd ne se mélangent-ils pas ?** Ils ne vont pas
  dans un fichier partagé : journald reçoit chaque message sur une socket et l'écrit
  lui-même, ce que montre [[fd-epoll]].
- **Et deux processus qui modifient le même fichier au milieu ?** `O_APPEND` ne sert plus ;
  il faut un verrou, par exemple `flock` ou les verrous de `fcntl`.
- **Pourquoi la position partagée après `fork` ne suffit-elle pas ?** Elle évite
  l'écrasement entre parent et enfant, mais pas entre processus indépendants, voir
  [[fd-heritage-fork]].

## Ce qui distingue une réponse senior

Un senior précise le périmètre de chaque garantie. `open(2)` prévient qu'`O_APPEND` peut
corrompre un fichier sur NFS, où le client doit simuler l'ajout et ne peut éviter la
course. `PIPE_BUF` ne vaut que pour les tubes et les FIFO, pas pour les sockets ni les
fichiers. Pour qu'un remplacement par `rename` survive à une coupure de courant, il
appelle `fsync` sur le fichier temporaire avant de le renommer : `fsync(2)` force
l'écriture de ses données sur le disque, alors que `rename(2)` ne parle que du nom. Enfin, il préfère qu'un seul processus écrive
le journal, comme journald, plutôt que de compter sur ces garanties fines.

## Sources

- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_APPEND` : positionnement en fin de fichier et écriture en une seule étape atomique ; risque de corruption sur NFS.
- #link https://man7.org/linux/man-pages/man7/pipe.7.html — pipe(7), « PIPE_BUF » : écriture atomique jusqu'à 4 096 octets sur Linux ; au-delà, les données peuvent être mêlées à celles d'autres processus.
- #link https://man7.org/linux/man-pages/man2/write.2.html#RETURN_VALUE — write(2), RETURN VALUE : une écriture partielle est possible, par exemple quand un `write()` bloqué sur une socket ou un tube est interrompu par un signal ; l'appelant refait un `write()` pour le reste.
- #link https://man7.org/linux/man-pages/man2/fsync.2.html#DESCRIPTION — fsync(2) : transfère les données modifiées du fichier vers le périphérique de stockage.
- #link https://man7.org/linux/man-pages/man2/rename.2.html#DESCRIPTION — rename(2) : une cible existante est remplacée atomiquement, sans instant où elle manque.
- #link https://man7.org/linux/man-pages/man2/fcntl_locking.2.html#DESCRIPTION — fcntl_locking(2) : verrous d'enregistrement pour coordonner des écritures concurrentes dans un fichier.
