---
id: fs-inodes-epuises
titre: "« No space left on device » alors que df montre de la place : pourquoi ?"
niveau: 2
tags: [inode, df, enospc, ext4]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais la seconde ressource d'un système de fichiers, les inodes,
et le réflexe `df -i`. Il attend aussi la cause typique, des millions de petits fichiers,
et la différence entre ext4 et XFS. Chercher pendant une heure un gros fichier avec `du`
alors que `df -h` affiche 1 % d'occupation inquiète.

## Réponse en 30 secondes

Chaque fichier consomme un inode en plus de ses blocs, et un système de fichiers peut
manquer de l'un sans manquer de l'autre. L'erreur est la même dans les deux cas,
`ENOSPC`, « No space left on device ». `df -i` montre l'occupation des inodes ; à 100 %,
plus aucun fichier ne peut être créé, même vide. En ext4, le nombre d'inodes est fixé à la
création par un rapport d'un inode pour 16 Kio par défaut, et ne se change plus ensuite.
XFS n'a pas de nombre figé : il peut consacrer aux inodes jusqu'à un pourcentage de
l'espace. La cause habituelle est une application qui crée des millions de petits
fichiers : sessions, cache, file d'attente de courriels.

## Comprendre

Crée un ext4 de 64 Mo avec seulement 128 inodes, puis remplis-le de fichiers vides. Au
départ, `df -i` compte déjà 12 inodes utilisés, dont la racine et `lost+found`.

```console
Filesystem     Inodes IUsed IFree IUse% Mounted on
/dev/loop1        128    12   116   10% /srv/lr03/petit
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop1       59M   46K   55M   1% /srv/lr03/petit
```

La création du 117e fichier échoue, alors que 55 Mo restent libres.

```console
touch: cannot touch 'petit/f117': No space left on device
```

```diagram
type: blocks
caption: Deux réserves indépendantes ; la création d'un fichier échoue dès que la table des inodes est pleine, même si les blocs abondent.
nodes:
  - {id: touch, label: "touch petit/f117", sub: "openat(O_CREAT)", at: [1, 1], style: ext}
  - {id: fs, label: "ext4 petit.img", sub: "créé avec -N 128", at: [2, 1], style: accent}
  - {id: ino, label: "table des inodes", sub: "128 / 128 : pleine", at: [1, 2]}
  - {id: blk, label: "blocs de données", sub: "55 Mo libres", at: [3, 2], style: store}
edges:
  - touch -> fs: un inode, puis des blocs
  - fs -> ino: ENOSPC
  - fs -- blk: inutilisés
```

Le mécanisme vient de la structure d'ext4. À la création, `mke2fs` découpe le volume en
groupes de blocs et y réserve des tables d'inodes de taille fixe. Leur nombre se déduit du
rapport `inode_ratio` de `/etc/mke2fs.conf`, 16384 octets par inode sur Debian, ou de
l'option `-N` qui l'impose. Un volume de moins de 512 Mo reçoit le profil `small` du même
fichier, avec un inode pour 4096 octets. La racine de la VM, environ 10 Go, a ainsi 647168 inodes. La
page de `mke2fs` prévient que ce rapport ne peut plus être changé après la création.
Seul un agrandissement du volume ajoute des inodes, dans la même proportion.

Le noyau ne distingue pas les deux pénuries dans le code d'erreur : la création d'un
fichier comme l'écriture de données renvoient `ENOSPC`. Le diagnostic se fait donc en lançant `df -h` et `df -i`
côte à côte. Une fois le système de fichiers plein d'inodes, il faut supprimer des
fichiers ; on cherche les répertoires qui en contiennent le plus, par exemple avec
`du --inodes`.

Sur la racine de la VM, `sudo du --inodes -x /var | sort -n | tail -3` affiche
`/var/lib/dpkg` avec 1921 inodes, juste avant `/var/lib` et `/var`, environ 2500, parce
que `du` ajoute chaque sous-répertoire au total de ses parents : la base des paquets
compte un fichier de liste par paquet installé. En production, ce même classement
désigne en une commande le cache ou la file de sessions qui a tout consommé.

XFS se comporte autrement. Il ne réserve pas de table fixe et crée ses inodes dans
l'espace libre, jusqu'au plafond `maxpct`, 25 % de l'espace pour un volume de moins de
1 To. `df -i` affiche alors ce plafond comme total, et il bouge avec l'espace libre. Le
risque de pénurie d'inodes y est bien plus faible, ce qui en fait un bon choix pour les
volumes de petits fichiers. Le choix entre ext4 et XFS relève du domaine Stockage.

## Vérifie-le toi-même

Prédis le nombre de fichiers que tu pourras créer avant l'erreur.

```bash
cd /srv/lr03 && sudo truncate -s 64M petit.img && sudo mkfs.ext4 -q -N 128 petit.img
sudo mkdir petit && sudo mount -o loop petit.img petit && df -i petit && df -h petit
```

- `truncate -s 64M` : crée un fichier image creux de 64 Mo.
- `mkfs.ext4 -q` : crée un ext4 sans afficher de détail ; `-N 128` impose 128 inodes.
- `mount -o loop` : monte le fichier image à travers un périphérique loop.
- `df -i` : occupation des inodes ; `df -h` : occupation des blocs, en unités lisibles.

```bash
sudo bash -c 'for i in $(seq 1 200); do touch petit/f$i || break; done'
df -i petit && df -h petit
```

- `seq 1 200` : produit les nombres de 1 à 200.
- `touch petit/f$i || break` : crée un fichier vide et sort de la boucle au premier échec.

```console
touch: cannot touch 'petit/f117': No space left on device
Filesystem     Inodes IUsed IFree IUse% Mounted on
/dev/loop1        128   128     0  100% /srv/lr03/petit
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop1       59M   48K   55M   1% /srv/lr03/petit
```

Cent seize fichiers, les 116 inodes libres du départ. Compare avec un XFS de 300 Mo,
avant et après mille fichiers.

```bash
cd /srv/lr03; sudo truncate -s 300M x.img; sudo mkfs.xfs -q x.img; sudo mkdir x; sudo mount -o loop x.img x; df -i x; sudo bash -c "for i in \$(seq 1 1000); do touch x/f\$i; done"; df -i x
```

- `mkfs.xfs -q` : crée un XFS sans afficher son résumé.
- `\$` : protège le `$` pour qu'il soit développé par le `bash -c` lancé en root.

```console
Filesystem     Inodes IUsed  IFree IUse% Mounted on
/dev/loop2     153600     3 153597    1% /srv/lr03/x
Filesystem     Inodes IUsed  IFree IUse% Mounted on
/dev/loop2     153600  1003 152597    1% /srv/lr03/x
```

## Idée reçue

« Un fichier vide ne prend pas de place. » Il ne prend aucun bloc de données, mais il
prend un inode, de 256 octets sur ext4, et une entrée dans son répertoire. Un million de
fichiers vides peuvent remplir un système de fichiers dont `df -h` affiche 1 %.

## Relances probables

- **Peut-on ajouter des inodes à un ext4 existant ?** Pas en changeant le rapport : il
  faut agrandir le volume, ce qui ajoute des groupes et leurs inodes, ou recréer le système
  de fichiers avec `-i` ou `-N`.
- **Comment trouver le répertoire qui contient trop de fichiers ?** `du --inodes -x /var
  | sort -n | tail` compte les inodes par répertoire sans changer de système de fichiers.
- **Et si `df -i` est normal mais que l'écriture échoue encore ?** Regarde les blocs
  réservés et les fichiers supprimés mais ouverts, voir [[fs-df-du]].

## Sources

- #link https://man7.org/linux/man-pages/man8/mke2fs.8.html#OPTIONS — mke2fs(8), options `-i`, `-N` et `-T` : profil `small` entre 3 et 512 Mo, un inode par tranche de `bytes-per-inode` octets, rapport impossible à changer après création, agrandissement qui garde ce rapport, nombre imposé par `-N`.
- #link https://man7.org/linux/man-pages/man5/mke2fs.conf.5.html#DESCRIPTION — mke2fs.conf(5) : le paramètre `inode_ratio`, 16384 dans l'exemple `[defaults]` comme dans le fichier de la VM.
- #link https://man7.org/linux/man-pages/man8/mkfs.xfs.8.html#OPTIONS — mkfs.xfs(8), option `maxpct` : part maximale de l'espace allouable aux inodes, 25 % sous 1 To.
- #link https://man7.org/linux/man-pages/man1/df.1.html#OPTIONS — df(1), option `-i` : affiche les inodes au lieu des blocs.
- #link https://man7.org/linux/man-pages/man1/du.1.html#DESCRIPTION — du(1), option `--inodes` : compte les inodes au lieu de l'espace.
- #link https://man7.org/linux/man-pages/man2/open.2.html#ERRORS — open(2), « ERRORS » : `ENOSPC` quand le périphérique n'a plus de place pour le nouveau fichier.
