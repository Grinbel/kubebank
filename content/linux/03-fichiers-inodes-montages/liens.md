---
id: fs-liens
titre: "Lien dur ou lien symbolique : quelle différence ?"
niveau: 2
tags: [lien-dur, lien-symbolique, inode, ln]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre que le lien dur est un second nom du même inode, et le lien
symbolique un petit fichier qui contient un chemin. Il attend les conséquences : ce qui
survit à la suppression de l'original, et ce qui est interdit. Dire qu'un lien dur est
« une copie » ou « un raccourci » inquiète.

## Réponse en 30 secondes

Un lien dur est une deuxième entrée de répertoire qui pointe vers le même inode : les
deux noms sont parfaitement égaux, et le compteur de liens de l'inode passe à deux.
Supprimer l'un laisse l'autre intact, et les données restent. Un lien symbolique est un
fichier à part, avec son propre inode, dont le contenu est un chemin ; le noyau suit ce
chemin à chaque ouverture. Si la cible disparaît, le lien reste mais pointe dans le vide.
Un lien dur ne peut pas viser un répertoire, ni franchir un système de fichiers. Un lien
symbolique peut viser n'importe quoi, même un chemin qui n'existe pas.

## Comprendre

Crée un fichier `original`, un lien dur `dur` et un lien symbolique `symb`, puis regarde
les numéros d'inode.

```console
total 8
262147 -rw-rw-r-- 2 admin admin 8 Dec  4 08:39 dur
262147 -rw-rw-r-- 2 admin admin 8 Dec  4 08:39 original
262148 lrwxrwxrwx 1 admin admin 8 Dec  4 08:39 symb -> original
```

`dur` et `original` affichent le même inode, 262147, et un compteur de liens à 2 dans la
troisième colonne. Ce ne sont pas un fichier et sa copie : c'est un seul fichier avec
deux noms, et rien ne permet de dire lequel est « le vrai ». `symb` a son propre inode,
262148, le type `l`, et une taille de 8 octets : la longueur du texte `original`, le
chemin qu'il contient.

```diagram
type: blocks
caption: Deux entrées visent l'inode 262147 ; le lien symbolique a son propre inode, qui contient seulement un chemin.
nodes:
  - {id: n1, label: "« original »", sub: "entrée", at: [1, 1]}
  - {id: n2, label: "« dur »", sub: "entrée", at: [1, 2]}
  - {id: n3, label: "« symb »", sub: "entrée", at: [1, 3]}
  - {id: i1, label: "inode 262147", sub: "2 liens, 8 octets", at: [2, 1], style: accent}
  - {id: d1, label: données, sub: "« bonjour »", at: [3, 1], style: store}
  - {id: i2, label: "inode 262148", sub: "type lien, 1 lien", at: [2, 3]}
  - {id: d2, label: "contenu : un chemin", sub: "« original », relu à l’ouverture", at: [3, 3], style: store}
edges:
  - n1 -> i1
  - n2 -> i1
  - n3 -> i2
  - i1 -> d1
  - i2 -> d2
```

Supprime maintenant `original`. Le compteur de l'inode 262147 descend à 1 et `dur` lit
toujours `bonjour`. `symb`, lui, contient toujours le texte `original`, mais ce nom n'existe
plus dans le répertoire : `cat symb` échoue avec « No such file or directory ». Le lien
symbolique est cassé, parce qu'il ne désigne pas un inode mais un chemin, résolu au moment
de l'ouverture.

Les deux interdits du lien dur découlent du modèle. Une entrée de répertoire ne contient
qu'un numéro d'inode, et ce numéro n'est unique que dans un système de fichiers : un lien
vers `/tmp`, un tmpfs, est refusé avec `EXDEV`, « Invalid cross-device link ». Un lien dur
vers un répertoire est refusé avec `EPERM`, parce qu'il permettrait des boucles dans
l'arbre, qui égareraient tous les programmes qui le parcourent. Les seuls liens
supplémentaires vers un répertoire sont ceux que le système de fichiers crée lui-même : `.`
et le `..` de chaque sous-répertoire. `/etc` affiche ainsi 74 liens : son nom dans `/`,
son `.`, et les `..` de ses 72 sous-répertoires.

Les droits affichés d'un lien symbolique, `lrwxrwxrwx`, ne servent à rien. Sous Linux,
ils valent toujours 0777 et ne sont jamais consultés : ce qui compte, ce sont les droits
de la cible au bout du chemin, et ceux des répertoires traversés pour l'atteindre. Changer
les droits « du lien » avec `chmod` change en réalité ceux de sa cible.

Le lien symbolique sert donc à ce que le lien dur ne sait pas faire : viser un répertoire,
franchir un montage, pointer vers une version courante qu'on fera basculer plus tard.

## Vérifie-le toi-même

Dans le répertoire de l'exemple, essaie les deux liens interdits. Prédis les deux codes
d'erreur avant de lancer.

```bash
strace -e trace=linkat ln dur /tmp/x
```

- `strace` : affiche les appels système d'un programme.
- `-e trace=linkat` : ne montre que l'appel `linkat`, celui qui crée un lien dur.
- `ln dur /tmp/x` : sans option, `ln` crée un lien dur.

```console
linkat(AT_FDCWD, "dur", AT_FDCWD, "/tmp/x", 0) = -1 EXDEV (Invalid cross-device link)
ln: failed to create hard link '/tmp/x' => 'dur': Invalid cross-device link
+++ exited with 1 +++
```

```bash
sudo strace -e trace=linkat ln -d /etc etc-dur
```

- `ln -d` : demande à `ln` de tenter un lien dur vers un répertoire, réservé à root ;
  sans cette option, `ln` appelle quand même `linkat`, reçoit le même `EPERM` et le
  traduit par son propre message, « hard link not allowed for directory ».

```console
linkat(AT_FDCWD, "/etc", AT_FDCWD, "etc-dur", 0) = -1 EPERM (Operation not permitted)
ln: failed to create hard link 'etc-dur' => '/etc': Operation not permitted
+++ exited with 1 +++
```

Même root se heurte au refus du noyau. Lis enfin le contenu brut du lien symbolique.

```bash
stat -c "%s %N" symb
```

- `stat -c` : affiche seulement les champs demandés ; `%s` la taille, `%N` le nom avec la
  cible du lien.

```console
8 'symb' -> 'original'
```

## Idée reçue

« Un lien dur et un montage bind du même système de fichiers, c'est le même périphérique,
donc le lien passe. » La page link(2) dit l'inverse : le lien ne fonctionne pas entre deux
points de montage, même s'il s'agit du même système de fichiers. Dans le labo, `ln
mnt/a.txt vue/b.txt` échoue avec « Invalid cross-device link » alors que `stat` donne le
même numéro de périphérique, 1792, aux deux répertoires.

## Relances probables

- **Comment trouver tous les noms d'un même fichier ?** `find / -xdev -inum 262147`
  cherche les entrées qui portent ce numéro d'inode dans le même système de fichiers, ici
  `/srv/lr03/liens/dur` après la suppression d'`original` ; `-xdev` empêche de descendre dans les autres montages, où le numéro n'a pas le même sens.
- **Un lien symbolique relatif est-il relatif au répertoire courant ?** Non, au
  répertoire qui contient le lien ; le détail de la résolution est dans
  [[fs-symlink-resolution]].
- **Quand l'espace d'un fichier à deux noms revient-il ?** Quand le dernier nom est
  supprimé et que plus aucun processus ne le tient ouvert, comme le montre
  [[fs-suppression]].

## Sources

- #link https://man7.org/linux/man-pages/man2/link.2.html#ERRORS — link(2), « ERRORS » : `EPERM` si l'ancien chemin est un répertoire, `EXDEV` si les deux chemins ne sont pas sur le même système de fichiers monté, même quand un système de fichiers est monté à deux endroits.
- #link https://man7.org/linux/man-pages/man7/symlink.7.html#DESCRIPTION — symlink(7) : pas de lien dur vers un répertoire, pour éviter des boucles qui dérouteraient les programmes ; un lien symbolique est un fichier qui contient un chemin, interprété à la résolution ; il peut viser un objet qui n'existe pas ; ses droits valent toujours 0777 et ne sont pas utilisés.
- #link https://man7.org/linux/man-pages/man7/inode.7.html#DESCRIPTION — inode(7) : le compteur de liens durs, et l'unicité du numéro d'inode limitée à un système de fichiers.
