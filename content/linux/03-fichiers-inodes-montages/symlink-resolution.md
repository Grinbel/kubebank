---
id: fs-symlink-resolution
titre: "Comment le noyau résout-il un chemin, et d'où vient « Too many levels of symbolic links » ?"
niveau: 3
tags: [chemin, lien-symbolique, namei, eloop]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais suivre un chemin comme le noyau : un composant à la fois,
avec un contrôle de droits à chaque répertoire et une substitution à chaque lien. Il
attend la règle du lien relatif et la limite qui produit `ELOOP`. Croire qu'un lien
relatif se lit depuis le répertoire courant inquiète, parce que c'est la source de la
moitié des liens cassés.

## Réponse en 30 secondes

Le noyau découpe le chemin sur les barres obliques et part de la racine du processus, ou
de son répertoire courant si le chemin est relatif. Pour chaque composant, il vérifie le
droit de traversée du répertoire en cours, cherche le nom, et passe à l'inode trouvé. Si
c'est un lien symbolique, il lit son contenu et reprend la résolution ; un contenu
relatif part du répertoire qui contient le lien, pas du répertoire courant. Pour éviter
les boucles, Linux suit au plus 40 liens sur tout le chemin, puis échoue avec `ELOOP`,
« Too many levels of symbolic links ». `namei -l` montre chaque étape, et `realpath` le
résultat final.

## Comprendre

Le chemin `/srv/lr03/res/etc/app/app.ini` passe par deux liens : `etc/app`, qui contient
`../app/courant/conf`, et `app/courant`, qui contient `v2`. `namei -l` déroule ce que fait
le noyau, ligne par ligne.

```console
f: /srv/lr03/res/etc/app/app.ini
drwxr-xr-x root  root  /
drwxr-xr-x root  root  srv
drwxr-xr-x admin admin lr03
drwxrwxr-x admin admin res
drwxrwxr-x admin admin etc
lrwxrwxrwx admin admin app -> ../app/courant/conf
drwxrwxr-x admin admin   ..
drwxrwxr-x admin admin   app
lrwxrwxrwx admin admin   courant -> v2
drwxrwxr-x admin admin     v2
drwxrwxr-x admin admin   conf
-rw-rw-r-- admin admin app.ini
```

Chaque ligne est un composant, avec le propriétaire et les droits qui comptent à ce
moment-là. Arrivé à `app`, le noyau trouve un lien : il lit `../app/courant/conf` et
l'interprète depuis `res/etc`, le répertoire du lien. Le `..` remonte donc à `res`, puis
`app`, puis un second lien, `courant`, remplacé par `v2` depuis `res/app`. La résolution
reprend ensuite avec `conf` et finit sur `app.ini`. `realpath` donne le résultat en une
ligne : `/srv/lr03/res/app/v2/conf/app.ini`.

```diagram
type: sequence
caption: Chaque lien rencontré relance la résolution depuis le répertoire qui le contient ; le compteur de liens suivis monte à 2.
actors: [cat, noyau, "res/etc", "res/app"]
steps:
  - "cat -> noyau: open(/srv/lr03/res/etc/app/app.ini)"
  - "noyau -> noyau: /, srv, lr03, res, etc : droit x"
  - noyau -> res/etc: cherche « app »
  - "res/etc --> noyau: lien → ../app/courant/conf"
  - "note noyau: liens suivis 1 ; repart de res/etc"
  - "noyau -> res/app: .. puis app, cherche « courant »"
  - res/app --> noyau: lien → v2
  - "note noyau: liens suivis 2 ; repart de res/app"
  - "noyau => noyau: v2, conf, app.ini : inode trouvé"
  - noyau --> cat: descripteur 3
```

Le contrôle des droits se fait à chaque répertoire traversé, avec le bit `x`, le droit de
recherche. Il suffit qu'un seul répertoire du chemin le refuse pour obtenir `EACCES`, même
si le fichier final est lisible par tous. C'est pour cela que `namei -l` est l'outil de
diagnostic d'un « Permission denied » incompréhensible : il montre la ligne fautive.

La limite de liens protège contre les boucles. `a` pointe vers `b` et `b` vers `a` : sans
garde-fou, la résolution ne finirait jamais. Linux compte les liens suivis pendant toute la
résolution d'un chemin, et échoue au-delà de 40. Avant Linux 4.2, une seconde limite
bornait aussi l'imbrication des liens à 8 niveaux ; la refonte du code de résolution l'a
supprimée, et le plafond de 40 est la seule limite qui reste. Une chaîne de 40 liens se lit encore ; la 41e échoue, et le
code d'erreur `ELOOP` est le même que pour une vraie boucle.

Les points de montage s'intègrent à la même marche. Quand un composant est un point de
montage, la résolution continue sur la racine du système de fichiers monté, et un `..`
depuis cette racine en ressort vers le répertoire parent du point de montage. Seule la
racine fait exception : `/..` désigne `/` lui-même, si bien qu'aucun chemin ne permet de
remonter au-dessus de la racine du processus.

## Vérifie-le toi-même

Crée une boucle de deux liens, puis prédis le code d'erreur.

```bash
cd /srv/lr03 && ln -s a res/b && ln -s b res/a
strace -e trace=openat cat res/a 2>&1 | grep res/a
```

- `ln -s a res/b` : crée le lien symbolique `res/b` dont le contenu est `a`.
- `strace -e trace=openat` : n'affiche que les appels `openat`.
- `2>&1` : envoie la sortie d'erreur de `strace` dans le tube, pour que `grep` la filtre.

```console
openat(AT_FDCWD, "res/a", O_RDONLY)     = -1 ELOOP (Too many levels of symbolic links)
cat: res/a: Too many levels of symbolic links
```

Vérifie maintenant la limite exacte avec une chaîne de liens `l41 → l40 → … → l1 → l0`.

```bash
cd /srv/lr03 && mkdir -p chaine && cd chaine && echo fin > l0
for i in $(seq 1 41); do ln -s l$((i-1)) l$i; done
cat l40; cat l41
```

- `mkdir -p` : crée le répertoire sans erreur s'il existe déjà.
- `$((i-1))` : calcul arithmétique du shell, le numéro du maillon précédent.
- `ln -s l$((i-1)) l$i` : chaque lien pointe vers le précédent.

```console
fin
cat: l41: Too many levels of symbolic links
```

Quarante liens se suivent, le quarante et unième dépasse la limite.

## Idée reçue

« Un lien symbolique relatif se résout depuis le répertoire où je me trouve. » Le contenu
d'un lien relatif se lit toujours depuis le répertoire qui contient le lien. C'est ce qui
permet de déplacer un arbre entier sans casser ses liens internes, et c'est aussi ce qui
casse un lien créé par `ln -s fichier /ailleurs/lien` depuis le mauvais répertoire : le
lien contient `fichier`, cherché dans `/ailleurs`.

## Relances probables

- **Comment une application peut-elle refuser de suivre des liens ?** `open` avec
  `O_NOFOLLOW` refuse un lien sur le dernier composant, et `openat2` avec
  `RESOLVE_NO_SYMLINKS` les refuse sur tout le chemin.
- **Que fait `..` après un lien vers un répertoire ?** Le noyau remonte depuis le
  répertoire réel atteint. Dans `res/etc/app`, `ls ..` affiche `conf`, le contenu de
  `v2`, alors que `cd ..` puis `pwd` donnent `/srv/lr03/res/etc` : le `cd` de bash
  travaille sur le chemin tapé.
- **Pourquoi le kubelet bascule-t-il un lien plutôt que de réécrire les fichiers d'un
  ConfigMap ?** Le remplacement d'un lien par `rename` est atomique, ce que détaille
  [[cfg-propagation-kubelet]] et, côté Linux, [[fs-remplacement-atomique]].

## Sources

- #link https://man7.org/linux/man-pages/man7/path_resolution.7.html#DESCRIPTION — path_resolution(7) : résolution composant par composant, droit de recherche sur chaque répertoire, lien relatif interprété depuis le répertoire du lien, 40 liens au plus pour tout le chemin, seule limite restante depuis Linux 4.2, `ELOOP` au-delà, traversée des points de montage, `/..` égal à `/`, `RESOLVE_NO_SYMLINKS` d'`openat2`.
- #link https://man7.org/linux/man-pages/man1/namei.1.html#DESCRIPTION — namei(1) : suit un chemin jusqu'à son terme en affichant chaque composant et chaque lien ; `-l` ajoute propriétaires et droits.
- #link https://man7.org/linux/man-pages/man1/realpath.1.html#DESCRIPTION — realpath(1) : affiche le chemin absolu résolu, sans lien ni `.` ni `..`.
- #link https://man7.org/linux/man-pages/man2/open.2.html#DESCRIPTION — open(2), `O_NOFOLLOW` : échec si le dernier composant du chemin est un lien symbolique.
