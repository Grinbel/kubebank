---
id: fs-cache-pages
titre: "Pourquoi la deuxième lecture d'un fichier est-elle instantanée ?"
niveau: 3
tags: [page-cache, fincore, free, drop-caches]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le cache de pages, la mémoire où le noyau garde le contenu
des fichiers déjà lus ou écrits. Il attend que tu saches le mesurer, le vider sans
casser une machine de production, et lire la colonne `buff/cache` de `free` sans paniquer.
Dire que Linux « mange toute la RAM » parce que `free` est bas inquiète.

## Réponse en 30 secondes

Toute lecture de fichier passe par le cache de pages : le noyau copie les blocs du disque
dans des pages de mémoire, et les lectures suivantes sont servies depuis la RAM, sans
entrée-sortie. Les écritures aussi atterrissent d'abord dans ce cache, marquées sales, et
partent sur le disque plus tard. Cette mémoire apparaît dans `buff/cache` de `free` et
reste disponible : le noyau la reprend dès qu'un programme en a besoin. `fincore` montre
quelle part d'un fichier est en cache. Pour mesurer à froid, on vide le cache d'un seul
fichier avec `dd iflag=nocache`, et `drop_caches` reste réservé aux tests sur une machine
jetable.

## Comprendre

Dans le clone jetable du labo, crée un fichier de 200 Mio, vide tout le cache, puis lis le
fichier deux fois en regardant `fincore`.

```console
RES PAGES  SIZE FILE
 0B     0  200M gros.bin

real	0m0.057s
[…]
  RES PAGES  SIZE FILE
 200M 51200  200M gros.bin

real	0m0.015s
```

Avant la première lecture, aucune page du fichier n'est en mémoire. Après, les 51200
pages de 4 Kio, soit 200 Mio, y sont toutes. La seconde lecture prend 15 ms au lieu de 57 :
elle n'a plus rien demandé au disque, le noyau a recopié les pages déjà présentes. L'écart
reste modeste ici parce que le disque de la VM est lui-même un fichier sur l'hôte, servi
par le cache de l'hôte. Sur un vrai disque ou un volume cloud, la première lecture se
compte en secondes.

```diagram
type: blocks
caption: read() cherche d'abord dans le cache de pages ; seul un défaut de cache descend jusqu'au disque, et les écritures repartent plus tard.
nodes:
  - {id: app, label: "cat gros.bin", sub: "read()", at: [1, 1], style: ext}
  - {id: cache, label: "cache de pages", sub: "RAM, compté dans buff/cache", at: [2, 1], style: accent}
  - {id: fs, label: ext4, sub: "trouve les blocs", at: [2, 2]}
  - {id: disk, label: "/dev/vda", sub: "disque", at: [3, 2], style: store}
edges:
  - app -> cache: page présente, copie
  - cache -> fs: page absente
  - fs -> disk: lecture du bloc
  - cache --> disk: pages sales, écrites plus tard
```

Le cache vit dans la mémoire libre. `free -m` le montre : `buff/cache` passe de 56 à 250
Mio après la lecture, et `available` ne baisse presque pas, de 780 à 752 Mio, parce que ces
pages propres peuvent être reprises à tout moment. Le noyau les récupère automatiquement
quand la mémoire manque ailleurs. Une machine dont `free` est bas
mais `available` haut se porte bien.

Le tmpfs vit dans ce même cache. Ses pages ne correspondent à aucun disque, donc le
noyau ne peut pas les jeter : il ne peut que les envoyer en swap. `free` les compte dans
la colonne `shared`, qui reprend le champ `Shmem` de `/proc/meminfo`. Un `/tmp` en tmpfs
rempli de gros fichiers occupe donc de la mémoire que `buff/cache` laisse croire
récupérable.

Les écritures suivent le chemin inverse. Un `write` copie les données dans le cache et
rend la main ; les pages sont dites sales jusqu'à ce que le noyau les écrive en tâche de
fond, ou qu'un `fsync` l'exige. C'est l'écriture différée, détaillée dans
[[blk-ecriture-differee]]. C'est aussi pourquoi `sync` précède toujours un vidage du
cache : `drop_caches` ne jette que des pages propres.

Vider tout le cache, `echo 3 > /proc/sys/vm/drop_caches`, est une action globale : chaque
service de la machine relit ensuite ses fichiers depuis le disque. La documentation du
noyau le réserve aux tests et au débogage. Pour mesurer un seul fichier à froid, `dd
if=fichier iflag=nocache count=0` demande au noyau d'oublier les pages de ce seul fichier.

## Vérifie-le toi-même

Dans un clone, en root. Prédis la colonne `RES` de chaque `fincore`.

```bash
cd /srv/lr03 && dd if=/dev/urandom of=gros.bin bs=1M count=200 status=none && sync
echo 3 > /proc/sys/vm/drop_caches
free -m; fincore gros.bin; time cat gros.bin > /dev/null; fincore gros.bin; time cat gros.bin > /dev/null; free -m
```

- `dd if=/dev/urandom of=gros.bin bs=1M count=200 status=none` : écrit 200 Mio aléatoires,
  sans bilan.
- `sync` : écrit sur le disque toutes les pages sales.
- `echo 3 > /proc/sys/vm/drop_caches` : libère le cache de pages, les dentries et les
  inodes non utilisés, pour toute la machine.
- `free -m` : mémoire en Mio ; `fincore` : pages du fichier présentes en mémoire.
- `time` : durée de la commande.

```console
               total        used        free      shared  buff/cache   available
Mem:             967         187         821           0          56         780
Swap:              0           0           0
RES PAGES  SIZE FILE
 0B     0  200M gros.bin

real	0m0.057s
user	0m0.000s
sys	0m0.052s
  RES PAGES  SIZE FILE
 200M 51200  200M gros.bin

real	0m0.015s
user	0m0.000s
sys	0m0.015s
               total        used        free      shared  buff/cache   available
Mem:             967         215         630           0         250         752
Swap:              0           0           0
```

Vide maintenant le cache de ce seul fichier, sans toucher au reste.

```bash
dd if=gros.bin iflag=nocache count=0 status=none; fincore gros.bin
```

- `iflag=nocache` : demande d'oublier le cache du fichier lu ; avec `count=0`, aucune
  donnée n'est lue et la demande porte sur tout le fichier.

```console
RES PAGES  SIZE FILE
 0B     0  200M gros.bin
```

`fincore` vient du paquet `util-linux-extra` sur Debian 13, installé dans le clone pour
cette mesure.

## Idée reçue

« `free` n'affiche plus que 100 Mo libres, il faut vider le cache. » La mémoire du cache
est disponible, ce que dit la colonne `available`. La vider n'apporte rien et coûte des
lectures disque à tous les services. Le vrai signal de manque de mémoire est
`available` qui baisse, puis la pression mémoire, traitée dans [[mem-free]].

## Relances probables

- **Le cache est-il partagé entre processus ?** Oui, il appartient au noyau et sert tous
  les processus qui lisent le même fichier ; un conteneur qui lit une couche d'image déjà
  en cache en profite aussi.
- **Comment lire un fichier sans polluer le cache ?** `O_DIRECT` contourne le cache, et
  `posix_fadvise` avec `POSIX_FADV_DONTNEED` demande d'oublier des pages, ce que fait
  `iflag=nocache`.
- **Pourquoi un `fsync` peut-il être lent ?** Il attend que toutes les pages sales du
  fichier soient écrites sur le support ; c'est le sujet de [[blk-ecriture-differee]].

## Sources

- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#drop-caches — Documentation for /proc/sys/vm, `drop_caches` : 1 libère le cache de pages, 2 les dentries et inodes, 3 les deux ; seuls les objets propres sont libérés, d'où `sync` avant ; objets repris automatiquement quand la mémoire manque ; usage déconseillé hors test et débogage.
- #link https://man7.org/linux/man-pages/man1/fincore.1.html#DESCRIPTION — fincore(1) : nombre de pages d'un fichier résidant en mémoire.
- #link https://man7.org/linux/man-pages/man1/free.1.html#DESCRIPTION — free(1) : colonnes `buff/cache` et `available`, estimation de la mémoire disponible sans swap pour de nouveaux programmes.
- #link https://man7.org/linux/man-pages/man2/posix_fadvise.2.html#DESCRIPTION — posix_fadvise(2), `POSIX_FADV_DONTNEED` : les pages du fichier ne seront plus utilisées et peuvent être libérées.
- #link https://man7.org/linux/man-pages/man1/dd.1.html#DESCRIPTION — dd(1), indicateur `nocache` : demande d'abandonner le cache ; l'effet de `count=0` sur tout le fichier est relevé dans le labo avec `fincore`.
