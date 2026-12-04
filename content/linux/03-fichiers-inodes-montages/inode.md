---
id: fs-inode
titre: "Qu'est-ce qu'un inode, et où est rangé le nom d'un fichier ?"
niveau: 1
tags: [inode, stat, repertoire]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares trois choses : le nom, les métadonnées et les données. Toute
la suite en dépend, des liens durs à l'espace disque qui ne revient pas. Dire que l'inode
« contient le fichier avec son nom » montre que le modèle manque.

## Réponse en 30 secondes

Un inode est la fiche d'un fichier dans le système de fichiers, repérée par un numéro
unique dans ce système de fichiers. Il porte le type, les droits, le propriétaire, la
taille, les dates, le nombre de liens et l'emplacement des blocs de données. Il ne porte
pas le nom. Le nom vit dans le répertoire parent, qui n'est qu'une table de couples nom et
numéro d'inode. `ls -i` montre ces numéros, et `stat` affiche tout le contenu de l'inode.
C'est pour cela qu'un `mv` dans le même système de fichiers est instantané : il réécrit
une entrée de répertoire sans toucher aux données.

## Comprendre

Voici ce que `stat` lit pour `/etc/hostname` dans la VM de labo.

```console
  File: /etc/hostname
  Size: 5         	Blocks: 8          IO Block: 4096   regular file
Device: 254,1	Inode: 5051        Links: 1
Access: (0644/-rw-r--r--)  Uid: (    0/    root)   Gid: (    0/    root)
Access: 2026-12-04 08:35:56.240000000 +0000
Modify: 2026-12-04 08:35:52.980000000 +0000
Change: 2026-12-04 08:35:52.980000000 +0000
 Birth: 2026-11-30 04:56:02.154336509 +0000
```

Chaque ligne vient de l'inode 5051. `Size: 5` compte les octets de `labo` suivi d'un saut
de ligne. `Blocks: 8` compte des unités de 512 octets, donc un bloc de 4 Kio alloué pour
5 octets utiles. `Device: 254,1` désigne le périphérique qui porte le système de
fichiers, ici `/dev/vda1` : un numéro d'inode n'a de sens qu'avec lui. `Links: 1` dit
qu'un seul nom pointe vers cet inode. Les quatre dates ont chacune leur règle : `Modify`
change quand le contenu change, `Change` quand l'inode lui-même change, droits ou nombre
de liens compris, et `Birth` est fixée à la création.

Le nom `hostname` n'apparaît nulle part dans l'inode. Il se trouve dans le répertoire
`/etc`, lui-même un inode, dont les données sont une liste d'entrées. Chaque entrée
associe un nom à un numéro d'inode, et c'est tout.

```diagram
type: blocks
caption: Le nom vit dans le répertoire ; l'inode porte tout le reste et pointe vers les blocs.
nodes:
  - {id: dir, label: "répertoire /etc", sub: "inode 121", at: [1, 1]}
  - {id: ent, label: "entrée « hostname »", sub: "→ inode 5051", at: [1, 2]}
  - {id: ino, label: "inode 5051", sub: "0644 root, 5 o, 1 lien", at: [2, 2], style: accent}
  - {id: blk, label: "bloc de données", sub: "« labo\\n »", at: [3, 2], style: store}
edges:
  - dir -- ent: contient
  - ent -> ino: numéro
  - ino -> blk: adresse
```

Ouvrir `/etc/hostname` revient donc à lire le répertoire racine pour trouver `etc`, à lire
le répertoire `etc` pour trouver `hostname`, puis à charger l'inode 5051. Le noyau garde
ces correspondances en mémoire dans le cache des entrées de répertoire, la dcache, pour ne
pas relire le disque à chaque ouverture.

Le répertoire racine est lui aussi un inode, et sur ext4 il porte toujours le numéro 2 :
`ls -ai /etc` affiche `2 ..`, l'entrée qui mène au parent de `/etc`, donc à `/`. C'est
cet inode connu d'avance qu'ext4 charge au montage pour fabriquer la racine du système de
fichiers. Ensuite, une résolution de chemin absolu part du répertoire racine du processus,
déjà en mémoire, et non d'un numéro d'inode relu sur le disque.

Cette séparation explique plusieurs comportements quotidiens. Renommer un fichier modifie
le répertoire, pas l'inode des données, ce qui rend `mv` instantané même sur 50 Go. Deux
noms peuvent viser le même inode : ce sont les liens durs. Et un système de fichiers peut
manquer d'inodes alors qu'il lui reste des blocs, parce que les deux se comptent à part.

Le numéro d'inode est unique seulement dans un système de fichiers. C'est la raison pour
laquelle un lien dur ne franchit jamais un point de montage : l'entrée de répertoire ne
stocke qu'un numéro, pas le périphérique.

## Vérifie-le toi-même

Crée un fichier, regarde son numéro, puis renomme-le. Prédis : le numéro change-t-il ?

```bash
mkdir /srv/lr03/ino && cd /srv/lr03/ino && echo "port=8080" > app.conf && ls -ai
```

- `mkdir /srv/lr03/ino` : crée un répertoire de travail, ici sous le préfixe du labo.
- `ls -ai` : `-a` affiche aussi les entrées cachées, dont `.` et `..` ; `-i` affiche le
  numéro d'inode devant chaque nom.

```console
262324 .
131146 ..
262325 app.conf
```

```bash
mv app.conf service.conf && ls -ai && stat service.conf
```

- `mv` : renomme dans le même système de fichiers, donc réécrit une entrée de répertoire.
- `ls -ai` : le même affichage qu'au-dessus, pour comparer les numéros.
- `stat` : affiche les métadonnées lues dans l'inode.

```console
262324 .
131146 ..
262325 service.conf
  File: service.conf
  Size: 10        	Blocks: 8          IO Block: 4096   regular file
Device: 254,1	Inode: 262325      Links: 1
Access: (0664/-rw-rw-r--)  Uid: ( 1000/   admin)   Gid: ( 1001/   admin)
Access: 2026-12-04 08:45:06.492701252 +0000
Modify: 2026-12-04 08:45:06.492701252 +0000
Change: 2026-12-04 08:45:06.684693390 +0000
 Birth: 2026-12-04 08:45:06.492701252 +0000
```

Le numéro 262325 n'a pas bougé : seul le nom dans le répertoire a changé. `Modify` est
resté à l'heure de l'écriture, mais `Change` a avancé de 0,2 seconde, au moment du `mv`,
parce qu'ext4 met à jour la date de changement d'état de l'inode renommé. Les entrées `.`
et `..` sont elles aussi des couples nom et inode : `.` désigne le répertoire lui-même.

## Idée reçue

« Linux ne garde pas la date de création d'un fichier. » L'ancien appel `stat(2)` ne la
renvoyait pas, mais ext4 la stocke, et `statx(2)` la lit : c'est la ligne `Birth` de
`stat`. La page inode(7) précise que tous les systèmes de fichiers ne la fournissent pas.
Elle ne change plus après la création, contrairement à `Change`.

## Relances probables

- **Pourquoi `Access` n'avance-t-il pas à chaque lecture ?** La racine est montée avec
  `relatime` : la date d'accès n'est réécrite que si elle est plus ancienne que la date de
  modification ou de changement, ou vieille de plus d'un jour, pour éviter une écriture par lecture.
- **Que se passe-t-il pour l'inode quand on crée un deuxième nom ?** Son compteur de liens
  passe à 2 et rien d'autre ne change ; c'est l'objet de [[fs-liens]].
- **Que contient vraiment un répertoire ?** Des entrées nom et numéro d'inode. Le droit
  d'écriture sur un répertoire permet d'en ajouter ou d'en retirer, ce qui explique les
  règles de suppression de [[fs-suppression]].

## Sources

- #link https://man7.org/linux/man-pages/man7/inode.7.html#DESCRIPTION — inode(7) : contenu de l'inode (périphérique, numéro, type et mode, liens, propriétaire, taille, blocs en unités de 512 octets, atime, btime, mtime, ctime), numéro unique seulement dans un système de fichiers, ce qui interdit les liens durs entre systèmes de fichiers.
- #link https://man7.org/linux/man-pages/man2/stat.2.html#DESCRIPTION — stat(2) : la structure renvoyée par `stat`, sans date de création.
- #link https://man7.org/linux/man-pages/man8/mount.8.html#FILESYSTEM-INDEPENDENT_MOUNT_OPTIONS — mount(8), option `relatime` : atime mis à jour seulement s'il est antérieur à mtime ou ctime, ou vieux de plus d'un jour ; comportement par défaut depuis Linux 2.6.30.
- #link https://docs.kernel.org/filesystems/vfs.html#directory-entry-cache-dcache — Overview of the Linux Virtual File System, « Directory Entry Cache (dcache) » : le noyau garde en mémoire la correspondance entre noms et inodes pour résoudre les chemins vite.
- #link https://man7.org/linux/man-pages/man7/path_resolution.7.html#DESCRIPTION — path_resolution(7), « Step 1 » : un chemin absolu se résout à partir du répertoire racine du processus appelant, hérité du parent ou changé par chroot(2).
- #link https://docs.kernel.org/filesystems/ext4/special_inodes.html#special-inodes — ext4, « Special inodes » : l'inode 2 est le répertoire racine, les premiers numéros sont réservés.
