---
id: fs-df-du
titre: "df dit 100 %, du dit 40 % : où est passé l'espace ?"
niveau: 2
tags: [df, du, lsof, espace-disque]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est une panne de production classique, et le jury veut une démarche. Il attend les trois
causes dans l'ordre de fréquence : un fichier supprimé mais encore ouvert, des données
cachées sous un point de montage, et les blocs réservés d'ext4. Proposer de redémarrer la
machine sans savoir pourquoi, ou de supprimer d'autres fichiers au hasard, inquiète.

## Réponse en 30 secondes

`df` demande au système de fichiers combien de blocs sont occupés, alors que `du` parcourt
l'arbre et additionne les fichiers qu'il trouve par leur nom. Tout ce qui occupe des blocs
sans être joignable par un nom crée l'écart. Le cas le plus courant est un journal supprimé
qu'un processus garde ouvert : `lsof +L1` le montre, et on récupère l'espace en
redémarrant le service ou en tronquant le fichier par `/proc/PID/fd`. Deuxième cas, des
fichiers écrits dans un répertoire avant qu'on y monte autre chose : ils sont cachés, et un
montage bind les révèle. Enfin, ext4 réserve 5 % des blocs à root par défaut.

## Comprendre

Sur un ext4 de 128 Mo créé dans un fichier image, un service écrit un journal de 60 Mo,
puis quelqu'un le supprime pendant que le service tourne encore.

```console
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0      115M   61M   46M  57% /srv/lr03/mnt
13K	mnt
```

`df` voit 61 Mo occupés, `du` en trouve 13 Kio. Les 60 Mo n'ont pas disparu : l'inode du
journal n'a plus de nom, donc `du` ne le rencontre pas, mais le processus garde un
descripteur ouvert dessus, donc le noyau ne libère pas ses blocs. `lsof +L1` liste
justement les fichiers ouverts dont le compteur de liens est inférieur à 1 : il donne le
processus, son PID, le numéro du descripteur et la taille.

```diagram
type: blocks
caption: du suit les noms depuis le point de montage ; df compte les blocs. Ce qui n'a pas de nom joignable échappe à du.
nodes:
  - {id: du, label: du, sub: "parcourt les noms", at: [1, 1], style: ext}
  - {id: mnt, label: "/srv/lr03/mnt", sub: "ext4, loop0", at: [2, 1], style: accent}
  - {id: df, label: df, sub: "compte les blocs", at: [3, 1], style: ext}
  - {id: del, label: "gros.log (deleted)", sub: "60 Mo, tenu par sleep", at: [1, 2]}
  - {id: cache, label: "cache/ancien.bin", sub: "40 Mo sous le montage", at: [2, 2]}
  - {id: tmpfs, label: "tmpfs sur cache/", sub: "vide, vu par du", at: [2, 3], style: muted}
  - {id: res, label: "blocs réservés", sub: "5 % pour root", at: [3, 2], style: store}
edges:
  - du -> mnt
  - df -> mnt
  - mnt --> del: aucun nom
  - mnt --> cache: masqué
  - tmpfs -> cache: le recouvre
  - mnt -- res
```

Deux remèdes existent. Le propre est de redémarrer ou de recharger le service, pour qu'il
ferme le descripteur et rouvre un nouveau fichier. Le remède d'urgence est de tronquer le fichier à travers
`/proc/PID/fd/N` : l'inode passe à zéro octet et ses blocs reviennent immédiatement, sans
arrêter le processus. Supprimer d'autres fichiers ne sert à rien.

La deuxième cause est plus sournoise. Si une application écrit dans `/srv/data` avant que
le disque de données y soit monté, ses fichiers restent sur la racine, sous le point de
montage. Une fois le disque monté, plus aucun chemin n'y mène : `du` ne les voit pas, `df`
de la racine les compte. Les notes de publication de Debian 13 décrivent le même effet pour
les anciens fichiers de `/tmp` quand le tmpfs est monté par-dessus. Un montage bind du
système de fichiers parent, qui n'emporte pas les sous-montages, donne un second chemin vers
le répertoire et révèle ce qu'il contient.

Enfin, le total de `df` n'est pas la somme de `Used` et `Avail`. Sur le même volume vide,
`df` affiche 115 Mo de taille et 106 Mo disponibles. L'essentiel de l'écart vient de
`mke2fs`, qui réserve par défaut 5 % des blocs au super-utilisateur, pour que root puisse
encore intervenir sur un disque plein : ici 6553 blocs de 1 Kio sur 131072. Le reste, 2621
blocs, soit 2 %, est une petite réserve qu'ext4 garde pour lui afin d'éviter un `ENOSPC`
inattendu. Sur un gros volume de données, `tune2fs -m` réduit la réserve de root.

## Vérifie-le toi-même

Prépare le volume et le processus qui tient le journal. Prédis ce que montrera `df` après
le `rm`.

```bash
cd /srv/lr03 && sudo truncate -s 128M disque.img && sudo mkfs.ext4 -q disque.img
sudo mkdir mnt && sudo mount -o loop disque.img mnt
sudo dd if=/dev/zero of=mnt/gros.log bs=1M count=60 status=none
sudo systemd-run --unit lr03-garde bash -c 'exec 3</srv/lr03/mnt/gros.log; sleep 3600'
sudo rm mnt/gros.log && df -h mnt && sudo du -sh mnt
```

- `truncate -s 128M` : crée un fichier image de 128 Mo, creux, sans écrire de données.
- `mkfs.ext4 -q` : y crée un ext4, sans afficher le détail.
- `mount -o loop` : monte le fichier image à travers un périphérique loop.
- `dd if=/dev/zero of=… bs=1M count=60 status=none` : écrit 60 blocs de 1 Mio de zéros,
  sans afficher le bilan.
- `systemd-run --unit lr03-garde` : lance la commande dans un service transitoire nommé ;
  `exec 3<` ouvre le journal sur le descripteur 3, puis `sleep` le garde ouvert.
- `df -h` : espace du système de fichiers en unités lisibles ; `du -sh` : total des
  fichiers trouvés sous le répertoire.

```console
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0      115M   61M   46M  57% /srv/lr03/mnt
13K	mnt
```

```bash
sudo lsof -a +L1 /srv/lr03/mnt
```

- `+L1` : ne liste que les fichiers ouverts dont le nombre de liens est inférieur à 1.
- `/srv/lr03/mnt` : le système de fichiers visé.
- `-a` : combine les deux critères par un ET ; sans lui, `lsof` les combine par un OU
  et ajoute les fichiers supprimés de toute la machine.

```console
COMMAND   PID USER FD   TYPE DEVICE SIZE/OFF NLINK NODE NAME
sleep   13971 root 3r   REG    7,0 62914560     0   13 /srv/lr03/mnt/gros.log (deleted)
```

Le descripteur `3r` de `sleep`, PID 13971, tient 62914560 octets. Tronque-le par `/proc`.

```bash
sudo bash -c ': > /proc/13971/fd/3' && df -h mnt
```

- `: > fichier` : ouvre le fichier en écriture avec troncature, sans rien écrire.
- `bash -c` : nécessaire pour que la redirection soit faite par root et non par ton shell.

```console
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0      115M   46K  106M   1% /srv/lr03/mnt
```

Passe au fichier caché. Écris 40 Mo dans `mnt/cache`, monte un tmpfs par-dessus, compare,
puis ouvre un second chemin par un montage bind.

```bash
sudo systemctl stop lr03-garde && sudo mkdir mnt/cache
sudo dd if=/dev/zero of=mnt/cache/ancien.bin bs=1M count=40 status=none
sudo mount -t tmpfs -o size=16M tmpfs mnt/cache && df -h mnt && sudo du -sh mnt
sudo mkdir vue && sudo mount --bind mnt vue && sudo du -sh vue/cache
```

- `mount -t tmpfs -o size=16M` : monte un tmpfs de 16 Mio au plus sur `mnt/cache`.
- `mount --bind mnt vue` : rend le même système de fichiers visible aussi sous `vue`,
  sans les montages posés dessous.

```console
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0      115M   41M   66M  38% /srv/lr03/mnt
13K	mnt
41M	vue/cache
```

`du` voit le tmpfs vide sous `mnt/cache`, mais `vue/cache` montre les 41 Mo masqués.

## Idée reçue

« J'ai supprimé le fichier de 20 Go, l'espace va revenir. » Il revient seulement si
personne ne le tient ouvert. Avec un serveur web ou une base qui écrit dedans, l'espace
reste pris jusqu'au redémarrage du processus, et le disque continue de se remplir dans un
fichier que plus personne ne voit.

## Relances probables

- **Pourquoi tronquer plutôt que supprimer un journal actif ?** Tronquer garde l'inode et
  le nom : le processus continue d'écrire au même endroit et l'espace revient tout de
  suite. Supprimer laisse le processus écrire dans un fichier sans nom.
- **Et si `df -h` montre de la place mais que l'écriture échoue ?** Ce sont peut-être les
  inodes qui manquent, voir [[fs-inodes-epuises]].
- **Comment trouver tous les processus qui tiennent un fichier ?** `lsof` sur le chemin
  ou `fuser`, détaillés dans [[fd-qui-tient]].
- **Comment savoir si un répertoire est un point de montage ?** `findmnt` sur ce chemin
  répond, ou `findmnt -R` sur le parent montre tout l'arbre, comme dans
  [[fs-montage]].

## Sources

- #link https://man7.org/linux/man-pages/man2/unlink.2.html#DESCRIPTION — unlink(2) : un fichier sans nom reste en existence tant qu'un descripteur l'ouvre.
- #link https://man7.org/linux/man-pages/man8/lsof.8.html#OPTIONS — lsof(8), option `+L` : `+L1` sélectionne les fichiers ouverts dont le nombre de liens est inférieur à 1, c'est-à-dire supprimés.
- #link https://man7.org/linux/man-pages/man8/mke2fs.8.html#OPTIONS — mke2fs(8), option `-m` : pourcentage de blocs réservés au super-utilisateur, 5 % par défaut.
- #link https://docs.kernel.org/admin-guide/ext4.html#sys-entries — ext4, « /sys entries », `reserved_clusters` : réserve propre à ext4, 2 % des clusters ou 4096 au plus, pour éviter un ENOSPC inattendu.
- #link https://man7.org/linux/man-pages/man8/tune2fs.8.html#OPTIONS — tune2fs(8), option `-m` : change ce pourcentage sur un système de fichiers existant.
- #link https://www.debian.org/releases/trixie/release-notes/issues.en.html#the-temporary-files-directory-tmp-is-now-stored-in-a-tmpfs — Notes de publication de Debian 13, § 5.1.6 : les fichiers restés dans `/tmp` sont cachés par le tmpfs monté par-dessus et se retrouvent par un montage bind de `/`.
