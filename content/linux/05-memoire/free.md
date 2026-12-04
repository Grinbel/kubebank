---
id: mem-free
titre: "Lis `free -h` : la machine manque-t-elle de mémoire ?"
niveau: 1
tags: [memoire, free, meminfo, cache]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury te montre une sortie de `free` où la colonne `free` est petite et regarde si tu
paniques. Il attend que tu lises `available`, que tu saches que le cache de pages se
récupère, et que tu connaisses le sens exact de `used` dans les versions récentes de
procps. Conseiller de vider les caches pour « libérer de la mémoire » est la réponse qui
inquiète.

## Réponse en 30 secondes

Non, pas forcément. La colonne qui répond à la question est `available` : c'est
l'estimation, faite par le noyau, de la mémoire qu'un nouveau programme peut obtenir sans
swapper. La colonne `free` ne compte que la mémoire que personne n'utilise, et Linux la
remplit volontairement de cache de fichiers, parce qu'une RAM vide ne sert à rien. Ce cache,
`buff/cache`, se jette dès qu'une application a besoin de place, puisque le disque en garde
une copie. Avec procps-ng 4, `used` vaut `total` moins `available`. Une machine manque de
mémoire quand `available` devient faible et que la pression monte, pas quand `free` baisse.

## Comprendre

Dans la VM de labo, un fichier de 600 Mio vient d'être écrit en contournant le cache. Voici
`free -h` avant de le lire.

```console
               total        used        free      shared  buff/cache   available
Mem:           1.9Gi       233Mi       1.5Gi       648Ki       300Mi       1.7Gi
Swap:             0B          0B          0B
```

On lit le fichier une fois avec `cat`, sans rien garder, puis on relance `free -h`.

```console
               total        used        free      shared  buff/cache   available
Mem:           1.9Gi       255Mi       892Mi       656Ki       988Mi       1.7Gi
Swap:             0B          0B          0B
```

La colonne `free` a perdu près de 690 Mio, et `buff/cache` les a gagnés : le noyau a gardé
une copie du fichier dans le cache de pages, la mémoire où il conserve les blocs lus ou
écrits pour éviter de retourner au disque. La colonne `available`, elle, n'a pas bougé,
parce que ces pages sont propres et que le noyau peut les jeter à tout moment pour servir
une allocation.

```diagram
type: blocks
caption: « free » ne compte que la mémoire inutilisée ; « available » ajoute le cache que le noyau peut jeter, moins une réserve.
nodes:
  - {id: used, label: used, sub: "255 Mi : total − available", at: [1, 1]}
  - {id: cache, label: buff/cache, sub: "988 Mi, surtout jetable", at: [2, 1], style: store}
  - {id: free, label: free, sub: "892 Mi, inutilisée", at: [3, 1]}
  - {id: avail, label: available, sub: "1,7 Gi : estimation du noyau", at: [2, 2], w: 2, style: accent}
  - {id: shm, label: shared, sub: "tmpfs, compté dans cache", at: [1, 2], style: muted}
edges:
  - cache -> avail: part récupérable
  - free -> avail
  - cache -- shm
```

Chaque colonne vient de `/proc/meminfo`, et la page de manuel de `free` dit laquelle.
`total` est `MemTotal`, `free` est `MemFree`, `buff/cache` additionne `Buffers`, `Cached`
et `SReclaimable`, le cache d'objets du noyau qu'il peut libérer. `available` est
`MemAvailable`, calculé par le noyau à partir de la mémoire libre, des listes de pages de
fichiers et des réserves de chaque zone, en sachant qu'une partie du cache reste
nécessaire au système. Enfin, `used` a changé de sens avec procps-ng 4 : la page de
manuel de la version 4.0.4 de la VM le définit comme `total` moins `available`, alors que
la version 3.3.17 de Debian 11 calculait `total` moins `free`, `buffers` et `cache`. C'est
pourquoi il a si peu bougé ici.

Deux pièges restent. Le premier est la colonne `shared` : elle mesure `Shmem`, la mémoire
des tmpfs et de la mémoire partagée, qui est comptée dans `Cached` mais ne se jette pas sans
swap, voir [[mem-tmpfs-shmem]]. Un gros `buff/cache` peut donc cacher une part non
récupérable. Le second est le cgroup : un conteneur voit sa propre limite, et son cache lui
est facturé, ce que montre [[mem-cache-cgroup]].

## Vérifie-le toi-même

Crée un fichier de 600 Mio sans passer par le cache, puis relève l'état de départ.

```bash
dd if=/dev/urandom of=/srv/lr05/gros bs=1M count=600 oflag=direct status=none
free -h
grep -E "^(MemTotal|MemFree|MemAvailable|Cached|Buffers|Shmem|SReclaimable|Active\(file\)|Inactive\(file\)|AnonPages):" /proc/meminfo
```

- `if=/dev/urandom` : la source, des octets aléatoires ; `of=` : le fichier écrit.
- `bs=1M count=600` : 600 blocs de 1 Mio.
- `oflag=direct` : écrit en contournant le cache de pages, pour partir d'un cache vide de ce fichier.
- `status=none` : supprime les statistiques de `dd`.
- `free -h` : affiche les tailles en unités lisibles, Ki, Mi, Gi.
- `grep -E` : expressions étendues, pour l'alternative `|` et les groupes.

```console
MemTotal:        2021548 kB
MemFree:         1616724 kB
MemAvailable:    1781756 kB
Buffers:           12892 kB
Cached:           274108 kB
Active(file):      85256 kB
Inactive(file):   201172 kB
AnonPages:         40760 kB
Shmem:               648 kB
SReclaimable:      20680 kB
```

La sortie de `free -h` est la première de la section « Comprendre ». Prédis ce que fera la
lecture du fichier sur `MemFree`, `Cached` et `MemAvailable`.

```bash
cat /srv/lr05/gros > /dev/null
free -h
grep -E "^(MemFree|MemAvailable|Cached):" /proc/meminfo
```

- `> /dev/null` : jette les données lues ; seule la lecture compte.

```console
MemFree:          913744 kB
MemAvailable:    1760132 kB
Cached:           918388 kB
```

`MemFree` perd 702 980 kB, `Cached` en gagne 644 280 et `MemAvailable` ne perd que
21 624 kB : le cache rempli est presque entièrement récupérable. Supprime le fichier à la fin, ce qui libère
aussi son cache.

```bash
rm /srv/lr05/gros
```

- `rm` : supprime le fichier ; ses pages en cache disparaissent avec lui.

## Idée reçue

« Il faut vider les caches avec `echo 3 > /proc/sys/vm/drop_caches` pour récupérer de la
mémoire. » Le noyau jette déjà ce cache dès qu'une allocation en a besoin. Le vider de force
ne rend aucune mémoire qu'un programme n'aurait pas obtenue, et oblige à relire depuis le
disque tout ce qui servait. La documentation du noyau réserve ce réglage aux tests et au
débogage.

## Relances probables

- **Que veut dire un `available` faible avec beaucoup de `buff/cache` ?** Une part du cache
  ne se jette pas : tmpfs et mémoire partagée, ou pages sales pas encore écrites. Regarde
  `Shmem` et `Dirty` dans `/proc/meminfo`, puis [[mem-tmpfs-shmem]].
- **Pourquoi `used` diffère-t-il d'une machine à l'autre pour le même état ?** La
  version 3.3.17 de procps, celle de Debian 11, calculait `total − free − buffers − cache`.
  Depuis procps-ng 4, déjà en 4.0.2 dans Debian 12, `used` vaut `total − available`.
  Compare toujours la version avec `free --version`.
- **Quand faut-il s'inquiéter ?** Quand `available` baisse durablement et que les processus
  attendent la mémoire. PSI le mesure directement, voir [[mem-psi]].

## Sources

- #link https://man7.org/linux/man-pages/man1/free.1.html#DESCRIPTION — free(1) : sens de chaque colonne, `used` calculé comme `total − available`, `shared` égal à `Shmem`, `cache` égal à `Cached` plus `SReclaimable`, `available` égal à `MemAvailable`.
- #link https://manpages.debian.org/bullseye/procps/free.1.en.html — free(1) de Debian 11, procps 3.3.17 : `used` calculé comme `total − free − buffers − cache`.
- #link https://packages.debian.org/bookworm/procps — Paquet procps de Debian 12 : version 4.0.2.
- #link https://docs.kernel.org/filesystems/proc.html#meminfo — The /proc Filesystem, `meminfo` : `MemAvailable` calculé à partir de `MemFree`, `SReclaimable`, des listes LRU de fichiers et des réserves ; `Cached` inclut tmpfs et shmem.
- #link https://man7.org/linux/man-pages/man5/proc_meminfo.5.html#DESCRIPTION — proc_meminfo(5) : `MemAvailable`, estimation de la mémoire disponible pour de nouvelles applications sans swapper ; `Cached`, le cache de pages.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#page-cache — Concepts overview, « Page cache » : toute lecture ou écriture de fichier passe par le cache de pages.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#drop-caches — Documentation for /proc/sys/vm/, `drop_caches` : le noyau récupère ces caches tout seul quand la mémoire manque ; l'usage hors test ou débogage est déconseillé, car il coûte des entrées-sorties pour tout recréer.
