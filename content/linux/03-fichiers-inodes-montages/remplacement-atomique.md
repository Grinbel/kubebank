---
id: fs-remplacement-atomique
titre: "Comment remplacer un fichier de configuration sans qu'un lecteur voie un fichier à moitié écrit ?"
niveau: 4
tags: [rename, fsync, atomicite, sed]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut la recette complète et la raison de chaque étape : écrire à côté, `fsync`,
puis `rename` dans le même système de fichiers. Il attend aussi les effets de bord, comme
le lecteur qui garde l'ancien contenu ou le lien dur qui se détache. Proposer d'ouvrir le
fichier en écriture et de le réécrire en place montre qu'on n'a jamais vu un service lire
une configuration vide.

## Réponse en 30 secondes

Je n'écris jamais dans le fichier en place, parce qu'un lecteur pourrait le lire tronqué
ou à moitié rempli. J'écris le nouveau contenu dans un fichier temporaire du même
répertoire, je le force sur le disque avec `fsync`, puis je le renomme par-dessus
l'ancien. `rename` est atomique : à tout instant, le nom désigne soit l'ancien inode, soit
le nouveau, jamais un état intermédiaire. Il doit rester dans le même système de
fichiers, sinon `mv` copie puis supprime, et l'atomicité disparaît. Un processus qui avait
déjà ouvert l'ancien fichier continue de lire l'ancien inode. `sed -i` suit ce schéma, sans
`fsync`, et casse les liens durs.

## Comprendre

Prends `app.conf`, doté d'un second nom `sauvegarde.conf` par un lien dur, et un lecteur
qui l'a ouvert sur son descripteur 3. Lance `sed -i` pour changer une valeur.

```console
total 8
262309 -rw-rw-r-- 2 admin admin 12 Dec  4 08:41 app.conf
262309 -rw-rw-r-- 2 admin admin 12 Dec  4 08:41 sauvegarde.conf
total 8
262310 -rw-rw-r-- 1 admin admin 13 Dec  4 08:41 app.conf
262309 -rw-rw-r-- 1 admin admin 12 Dec  4 08:41 sauvegarde.conf
```

Après `sed -i`, `app.conf` porte un nouvel inode, 262310. L'ancien, 262309, n'a plus
qu'un nom, `sauvegarde.conf`, qui a gardé l'ancien contenu : le lien dur s'est détaché.
Le lecteur, lui, lit toujours `mode=ancien` sur son descripteur, parce qu'un descripteur
désigne un inode, pas un nom. `strace` montre la méthode de `sed` : il crée un fichier
temporaire `./sedVxjfnb` avec `O_EXCL`, y écrit, puis appelle `rename` vers `app.conf`.

```diagram
type: sequence
caption: Le nom bascule d'un inode à l'autre en une seule opération ; un lecteur voit l'ancien contenu ou le nouveau, jamais un mélange.
actors: [écrivain, "répertoire", lecteur]
steps:
  - lecteur -> répertoire: open(app.conf) → inode 262309
  - écrivain -> répertoire: "open(.app.conf.tmp, O_EXCL)"
  - écrivain -> écrivain: write, puis fsync
  - écrivain => répertoire: rename(.app.conf.tmp, app.conf)
  - note répertoire: app.conf → nouvel inode
  - lecteur -> lecteur: lit encore l'ancien inode
  - lecteur -> répertoire: nouvel open → nouveau contenu
```

L'atomicité vient du fait que `rename` ne touche qu'une entrée de répertoire. La page
rename(2) le garantit : si la destination existe, elle est remplacée de façon atomique,
sans instant où un autre processus la trouverait absente. L'écriture en place n'offre rien
de tel. `open` avec `O_TRUNC` vide le fichier, puis les `write` le remplissent par
morceaux, et un lecteur qui arrive entre les deux lit un fichier vide ou coupé.

Le fichier temporaire doit être dans le même système de fichiers, en pratique le même
répertoire, parce que `rename` échoue avec `EXDEV` entre deux montages. `mv` cache cet
échec : il se rabat sur une copie suivie d'une suppression, et la destination existe
pendant la copie, à moitié écrite.

L'atomicité n'est pas la durabilité. Après un `rename` sans `fsync`, une coupure de
courant peut laisser le nouveau nom sur un fichier dont les données ne sont jamais
arrivées sur le disque : c'est le problème du fichier de longueur nulle. ext4 détecte ce
motif grâce à l'option `auto_da_alloc`, active par défaut, et force l'écriture des données
avant le `rename` au commit suivant. C'est une protection d'ext4, pas une garantie
générale. La recette sûre reste `fsync` du fichier avant `rename`, puis `fsync` du
répertoire pour rendre le nouveau nom durable.

## Vérifie-le toi-même

Prépare le fichier, son lien dur et un lecteur ouvert, puis remplace avec `sed -i`.
Prédis le contenu des trois lectures finales.

```bash
cd /srv/lr03 && mkdir -p atom && cd atom
printf 'mode=ancien\n' > app.conf
ln app.conf sauvegarde.conf
ls -li
exec 3< app.conf
sed -i 's/ancien/nouveau/' app.conf
ls -li
cat app.conf sauvegarde.conf
cat <&3
```

- `mkdir -p` : crée le répertoire sans erreur s'il existe déjà.
- `ln app.conf sauvegarde.conf` : crée un second nom pour le même inode.
- `ls -li` : `-l` format long, `-i` numéro d'inode en tête.
- `exec 3< app.conf` : ouvre le fichier sur le descripteur 3 du shell, comme un service qui
  l'aurait ouvert.
- `sed -i` : modifie le fichier « en place », en réalité par un fichier temporaire.
- `cat <&3` : lit par le descripteur ouvert avant le remplacement.

```console
total 8
262309 -rw-rw-r-- 2 admin admin 12 Dec  4 08:41 app.conf
262309 -rw-rw-r-- 2 admin admin 12 Dec  4 08:41 sauvegarde.conf
total 8
262310 -rw-rw-r-- 1 admin admin 13 Dec  4 08:41 app.conf
262309 -rw-rw-r-- 1 admin admin 12 Dec  4 08:41 sauvegarde.conf
mode=nouveau
mode=ancien
mode=ancien
```

Regarde maintenant ce que fait `sed`, puis la recette complète avec `sync` et `mv`.

```bash
strace -f -e trace=openat,rename,renameat,renameat2,fsync,fdatasync sed -i 's/nouveau/v3/' app.conf 2>&1 | grep -v -E '/lib|/usr|/etc|/proc'
```

- `strace -f` : suit aussi les processus fils.
- `-e trace=…` : n'affiche que l'ouverture, le renommage et la synchronisation.
- `grep -v -E '/lib|/usr|/etc|/proc'` : retire les ouvertures de bibliothèques et de
  fichiers système.

```console
openat(AT_FDCWD, "app.conf", O_RDONLY)  = 3
openat(AT_FDCWD, "./sedVxjfnb", O_RDWR|O_CREAT|O_EXCL, 0600) = 4
rename("./sedVxjfnb", "app.conf")       = 0
+++ exited with 0 +++
```

Aucun `fsync` : `sed -i` est atomique mais pas durable.

```bash
printf 'mode=v4\n' > .app.conf.tmp
strace -e trace=fsync,fdatasync,openat sync .app.conf.tmp 2>&1 | grep -E 'fsync|app'
strace -e trace=rename,renameat,renameat2 mv .app.conf.tmp app.conf 2>&1 | grep -v exited
```

- `sync .app.conf.tmp` : avec un nom de fichier, `sync` appelle `fsync` sur ce fichier.
- `mv` : dans le même système de fichiers, un simple renommage.

```console
openat(AT_FDCWD, ".app.conf.tmp", O_RDONLY|O_NONBLOCK) = 3
fsync(3)                                = 0
renameat2(AT_FDCWD, ".app.conf.tmp", AT_FDCWD, "app.conf", RENAME_NOREPLACE) = -1 EEXIST (File exists)
renameat(AT_FDCWD, ".app.conf.tmp", AT_FDCWD, "app.conf") = 0
```

`mv` essaie d'abord sans écraser, puis renomme par-dessus. Depuis un tmpfs, le même `mv`
change de nature.

```bash
printf 'x\n' > /tmp/lr03-ailleurs.conf
strace -e trace=rename,renameat,renameat2,unlinkat,openat mv /tmp/lr03-ailleurs.conf ./ailleurs.conf 2>&1 | grep -E 'rename|unlink|ailleurs'
```

- `/tmp/lr03-ailleurs.conf` : un fichier sur le tmpfs de `/tmp`, donc sur un autre système
  de fichiers que la destination.

```console
renameat2(AT_FDCWD, "/tmp/lr03-ailleurs.conf", AT_FDCWD, "./ailleurs.conf", RENAME_NOREPLACE) = -1 EXDEV (Invalid cross-device link)
openat(AT_FDCWD, "./ailleurs.conf", O_RDONLY|O_PATH|O_DIRECTORY) = -1 ENOENT (No such file or directory)
unlinkat(AT_FDCWD, "./ailleurs.conf", 0) = -1 ENOENT (No such file or directory)
openat(AT_FDCWD, "/tmp/lr03-ailleurs.conf", O_RDONLY|O_NOFOLLOW) = 3
openat(AT_FDCWD, "./ailleurs.conf", O_WRONLY|O_CREAT|O_EXCL, 0600) = 4
unlinkat(AT_FDCWD, "/tmp/lr03-ailleurs.conf", 0) = 0
```

Le renommage échoue en `EXDEV`, et `mv` crée la destination, la remplit, puis supprime la
source : pendant la copie, `ailleurs.conf` existe à moitié écrit.

## Idée reçue

« `sed -i` modifie le fichier en place. » Il crée un nouveau fichier et le renomme. Le
numéro d'inode change, les liens durs se détachent, et un fichier monté seul dans un
conteneur, par un bind sur le fichier lui-même, continue de montrer l'ancien inode.
Kubernetes connaît le même effet avec un fichier monté par `subPath`, voir
[[cfg-limites-pannes]].

## Relances probables

- **Comment un programme recharge-t-il sa configuration après un tel remplacement ?** Il
  doit rouvrir le fichier par son nom, par exemple sur `SIGHUP` ; s'il garde son
  descripteur, il lit l'ancien inode pour toujours. La surveillance par inotify a le même
  piège, voir [[fs-inotify]].
- **Comment le kubelet met-il à jour un ConfigMap monté ?** Il écrit un nouveau
  répertoire puis bascule un lien symbolique par `rename`, ce que détaille
  [[cfg-propagation-kubelet]].
- **Et pour remplacer un répertoire entier ?** `rename` ne remplace un répertoire que s'il
  est vide ; on passe donc par un lien symbolique qu'on renomme, comme le kubelet.

## Ce qui distingue une réponse senior

Le senior sépare atomicité et durabilité, et cite les deux `fsync`, du fichier puis du
répertoire. Il sait que `mv` entre deux systèmes de fichiers n'est plus un renommage, et
que le fichier temporaire se crée donc à côté de la cible, pas dans `/tmp`, devenu un
tmpfs sur Debian 13. Il garde les droits et le propriétaire du fichier d'origine sur le
temporaire avant le `rename`, puisque le nouvel inode porte les droits de sa création. Il
cite enfin `auto_da_alloc` comme la raison pour laquelle des programmes sans `fsync`
survivent sur ext4, et pourquoi ils perdent des données ailleurs.

## Sources

- #link https://man7.org/linux/man-pages/man2/rename.2.html#DESCRIPTION — rename(2) : une destination existante est remplacée de façon atomique, sans instant où elle manque ; `EXDEV` entre deux points de montage ; un répertoire ne remplace qu'un répertoire vide.
- #link https://man7.org/linux/man-pages/man2/fsync.2.html#DESCRIPTION — fsync(2) : écrit les données du fichier sur le support ; l'entrée du répertoire demande un `fsync` du répertoire.
- #link https://docs.kernel.org/admin-guide/ext4.html#options — ext4 General Information, option `auto_da_alloc` : ext4 détecte le remplacement par `rename` sans `fsync` et force les données sur disque avant le commit du renommage, pour éviter le fichier de longueur nulle.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_TRUNC` vide le fichier à l'ouverture, `O_EXCL` avec `O_CREAT` échoue si le fichier existe.
