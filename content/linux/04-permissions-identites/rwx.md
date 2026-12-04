---
id: perm-rwx
titre: "Lis -rwxr-x--- et drwxrwsr-t : qui peut faire quoi ?"
niveau: 1
tags: [permissions, chmod, mode, octal]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu lis un mode sans hésiter, en lettres et en octal, et que tu
connais la règle que le noyau applique : une seule classe, la première qui correspond.
Dire qu'un membre du groupe « a au moins les droits des autres » est l'erreur qui
inquiète, parce qu'elle montre qu'on additionne des classes que le noyau ne combine jamais.

## Réponse en 30 secondes

Après le caractère de type viennent trois triplets rwx : le propriétaire, le groupe, puis
tous les autres. `-rwxr-x---` vaut 750 : le propriétaire lit, écrit et exécute, le groupe
lit et exécute, les autres n'ont rien. `drwxrwsr-t` est un répertoire en 3775 : le `s` dit
que le bit setgid est posé, le `t` que le sticky bit est posé. Le noyau choisit une seule
classe : propriétaire si l'UID effectif est celui du fichier, sinon groupe si l'un de mes
groupes est celui du fichier, sinon autres. Il ne regarde jamais la classe suivante, donc
un groupe à `---` est refusé même si les autres ont `r`.

## Comprendre

Dans la VM, le fichier `/srv/lr04/note` appartient à root et au groupe `dev`, en mode 604.
alice est membre de `dev`, bob ne l'est pas. Prédis qui peut le lire.

```console
-rw----r-- 1 root dev 7 Dec  4 08:39 /srv/lr04/note
cat: /srv/lr04/note: Permission denied
secret
```

La première ligne d'erreur est celle d'alice, la seconde ligne est la lecture réussie de
bob. alice est refusée parce que son groupe `dev` correspond au groupe du fichier : le
noyau prend le triplet du groupe, `---`, et s'arrête là. bob ne correspond ni au
propriétaire ni au groupe, donc il tombe dans les autres, qui ont `r`. La page
`path_resolution(7)` décrit exactement cet ordre, et elle précise que le contrôle utilise
le fsuid, l'identifiant de système de fichiers, qui vaut l'UID effectif sauf appel exprès
à `setfsuid(2)`.

```diagram
type: blocks
caption: Chaque colonne est une classe, chaque triplet une somme de r 4, w 2 et x 1 ; le chiffre de tête porte setuid 4, setgid 2 et sticky 1.
nodes:
  - {id: sp, label: "spéciaux", sub: "suid 4, sgid 2, sticky 1", at: [1, 1], style: muted}
  - {id: u, label: "propriétaire (u)", sub: "r 4, w 2, x 1", at: [2, 1]}
  - {id: g, label: "groupe (g)", sub: "r 4, w 2, x 1", at: [3, 1]}
  - {id: o, label: "autres (o)", sub: "r 4, w 2, x 1", at: [4, 1]}
  - {id: a0, label: "0", sub: "aucun", at: [1, 2], style: muted}
  - {id: a1, label: "rwx", sub: "4+2+1 = 7", at: [2, 2], style: accent}
  - {id: a2, label: "r-x", sub: "4+1 = 5", at: [3, 2]}
  - {id: a3, label: "---", sub: "0", at: [4, 2]}
  - {id: b0, label: "3", sub: "s du groupe, t", at: [1, 3], style: muted}
  - {id: b1, label: "rwx", sub: "7", at: [2, 3]}
  - {id: b2, label: "rws", sub: "7 + setgid", at: [3, 3]}
  - {id: b3, label: "r-t", sub: "5 + sticky", at: [4, 3]}
groups:
  - {label: "fichier, mode 0750", from: [1, 2], to: [4, 2]}
  - {label: "répertoire, mode 3775", from: [1, 3], to: [4, 3]}
edges:
  - sp -- u
  - u -- g
  - g -- o
```

Chaque triplet se lit comme une somme : r vaut 4, w vaut 2 et x vaut 1. `rwx` fait 7,
`r-x` fait 5 et `---` fait 0, ce qui donne 750 pour `-rwxr-x---`. Un quatrième chiffre,
placé devant, porte les bits spéciaux : setuid 4, setgid 2, sticky 1. Dans `drwxrwsr-t`,
le `s` occupe la place du x du groupe et le `t` celle du x des autres. Une minuscule veut
dire que le bit spécial et le x sont posés tous les deux ; une majuscule, `S` ou `T`,
signale le bit spécial sans le x. Le répertoire vaut donc 2 + 1 = 3 devant 775.

```diagram
type: sequence
caption: Le noyau choisit une seule classe et n'essaie jamais la suivante ; les capabilities de root ne viennent qu'après un refus.
actors: [processus, noyau, inode]
steps:
  - processus -> noyau: open("note", O_RDONLY)
  - noyau -> inode: lit uid, gid et mode
  - note noyau: fsuid == uid ? triplet du propriétaire
  - note noyau: sinon gid parmi mes groupes ? triplet du groupe
  - note noyau: sinon triplet des autres
  - noyau => noyau: le triplet retenu contient r ?
  - note noyau: refusé, CAP_DAC_OVERRIDE peut passer outre
  - noyau --> processus: descripteur ou EACCES
```

root ne suit pas la même règle. Il possède la capability `CAP_DAC_OVERRIDE`, un morceau
des privilèges de root qui lève les contrôles de lecture et d'écriture. Sur un fichier en
000, `sudo cat` lit donc le contenu. L'exécution est l'exception : `CAP_DAC_OVERRIDE`
n'accorde le droit d'exécuter que si au moins un des trois bits x est posé, quelle que
soit la classe. C'est un garde-fou contre l'exécution accidentelle d'un fichier de données. Retiens
donc deux règles distinctes : pour un compte ordinaire, une seule classe décide ; pour root,
les capabilities passent outre la lecture et l'écriture, mais pas l'absence totale de x.

## Vérifie-le toi-même

Crée le fichier dans la VM, puis prédis le résultat des deux lectures.

```bash
sudo mkdir -p /srv/lr04
echo secret | sudo tee /srv/lr04/note >/dev/null
sudo chown root:dev /srv/lr04/note
sudo chmod 604 /srv/lr04/note
```

- `mkdir -p` : crée le répertoire, sans erreur s'il existe déjà.
- `sudo tee /srv/lr04/note` : écrit l'entrée standard dans le fichier, avec les droits de root.
- `>/dev/null` : jette la copie que `tee` renvoie sur sa sortie standard.
- `chown root:dev` : donne le fichier à root et au groupe `dev`.
- `chmod 604` : propriétaire `rw-`, groupe `---`, autres `r--`.

```bash
ls -l /srv/lr04/note
sudo -u alice cat /srv/lr04/note
sudo -u bob cat /srv/lr04/note
```

- `ls -l` : format long, avec le mode en lettres, le propriétaire et le groupe.
- `sudo -u alice` : lance la commande sous l'identité d'alice.

```console
-rw----r-- 1 root dev 7 Dec  4 08:39 /srv/lr04/note
cat: /srv/lr04/note: Permission denied
secret
```

Passe à l'exécution par root. Crée un petit script de deux lignes, puis prédis si root
peut l'exécuter en mode 000, puis en mode 001.

```bash
printf '#!/bin/sh\necho ok\n' | sudo tee /srv/lr04/outil >/dev/null
sudo chmod 000 /srv/lr04/outil
sudo bash -c /srv/lr04/outil
sudo chmod 001 /srv/lr04/outil
sudo bash -c /srv/lr04/outil
```

- `printf '#!/bin/sh\necho ok\n'` : produit les deux lignes du script, `\n` marquant la fin de ligne.
- `chmod 000` : retire tous les bits ; `chmod 001` : pose seulement le x des autres.
- `bash -c /srv/lr04/outil` : demande à un shell de root d'exécuter le fichier, ce qui
  montre l'erreur du noyau plutôt que le message de `sudo`.

```console
bash: line 1: /srv/lr04/outil: Permission denied
ok
```

En 000, root est refusé, faute de tout bit x. En 001, un seul x suffit à root, même
celui des autres, et la lecture du script par l'interpréteur passe grâce à
`CAP_DAC_OVERRIDE`. Fabrique enfin le répertoire `drwxrwsr-t` de la question et relis
son mode en octal.

```bash
sudo mkdir /srv/lr04/partage
sudo chown root:dev /srv/lr04/partage
sudo chmod 3775 /srv/lr04/partage
stat -c '%a %A %U %G' /srv/lr04/partage
```

- `chmod 3775` : setgid (2) et sticky (1) devant 775.
- `stat -c` : affiche les champs demandés par le format ; `%a` le mode en octal, `%A` en
  lettres, `%U` et `%G` le propriétaire et le groupe.

```console
3775 drwxrwsr-t root dev
```

Pose enfin les mêmes bits spéciaux sur des fichiers sans bit x, et prédis les lettres.

```bash
cd /srv/lr04 && sudo touch s1 && sudo chmod 2644 s1 && sudo touch s2 && sudo chmod 1644 s2 && ls -l s1 s2
```

- `chmod 2644` : setgid sur un fichier dont le groupe n'a pas x ; `chmod 1644` : sticky
  sur un fichier dont les autres n'ont pas x.

```console
-rw-r-Sr-- 1 root root 0 Dec  4 08:44 s1
-rw-r--r-T 1 root root 0 Dec  4 08:44 s2
```

La majuscule signale le bit spécial posé sans le x sous-jacent. Supprime ensuite
`/srv/lr04` avec `sudo rm -r`.

## Idée reçue

« Les droits du groupe s'ajoutent à ceux des autres. » Le noyau ne combine jamais deux
classes. Il prend la première qui correspond, donc un mode comme 604 ou 705 retire
volontairement des droits au groupe qu'il laisse au reste du monde. On s'en sert pour
exclure une population précise, par exemple des comptes invités réunis dans un groupe.

## Relances probables

- **Et sur un répertoire, que veut dire x ?** Le droit de le traverser, distinct de celui
  de lister ses noms ; voir [[perm-repertoires]].
- **À quoi servent le s et le t de `drwxrwsr-t` ?** Le setgid fait hériter le groupe du
  répertoire, le sticky empêche de supprimer les fichiers des autres ; voir
  [[perm-bits-speciaux]].
- **Pourquoi mes fichiers naissent-ils en 644 ?** Le programme demande 666 et l'umask
  retire des bits ; voir [[perm-umask]].

## Sources

- #link https://man7.org/linux/man-pages/man7/path_resolution.7.html#DESCRIPTION — path_resolution(7), « Permissions » et « Bypassing permission checks » : un seul triplet est utilisé, propriétaire, sinon groupe, sinon autres ; le fsuid remplace l'UID effectif ; CAP_DAC_OVERRIDE n'accorde l'exécution que si un bit x est posé.
- #link https://man7.org/linux/man-pages/man7/inode.7.html#DESCRIPTION — inode(7), « The file type and mode » : valeurs octales S_ISUID 04000, S_ISGID 02000, S_ISVTX 01000 et des neuf bits rwx.
- #link https://man7.org/linux/man-pages/man1/chmod.1.html#DESCRIPTION — chmod(1), « Description » : le mode numérique, chiffres octaux dont le premier porte setuid 4, setgid 2 et sticky 1, puis les droits du propriétaire, du groupe et des autres.
