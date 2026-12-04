---
id: mem-tmpfs-shmem
titre: "Un tmpfs ou /dev/shm qui se remplit : où part la mémoire ?"
niveau: 3
tags: [memoire, tmpfs, shmem, cgroup]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un fichier dans un tmpfs est de la mémoire, comptée dans le
cache mais impossible à jeter sans swap, et facturée au cgroup qui l'a écrit. Il attend
`Shmem`, la colonne `shared` de `free`, et le piège d'un `buff/cache` qui ne se récupère
pas. Chercher la mémoire perdue dans les processus alors qu'elle dort dans `/dev/shm` est
le scénario qui inquiète.

## Réponse en 30 secondes

Un tmpfs est un système de fichiers dont les fichiers vivent dans le cache de pages, sans
disque derrière. Ce qu'on y écrit apparaît dans `Shmem` de `/proc/meminfo`, dans la colonne
`shared` de `free`, et aussi dans `buff/cache`, ce qui trompe : contrairement au cache d'un
disque, ces pages ne peuvent pas être jetées, seulement envoyées au swap s'il existe. Elles
restent jusqu'à la suppression du fichier ou au démontage, même si aucun processus ne les
utilise. Côté cgroup, elles sont facturées à celui qui les a écrites, comme `shmem` dans
`memory.stat` : un conteneur qui remplit son `/dev/shm` peut donc se faire tuer.

## Comprendre

Dans la VM de labo, on monte un tmpfs de 300 Mio sous `/srv/lr05/tmp`, puis on y écrit
200 Mio avec `dd`, depuis un scope systemd. Voici `free -m` avant, puis après l'écriture.

```console
               total        used        free      shared  buff/cache   available
Mem:            1974         301         977           0         862        1673
Swap:              0           0           0
```

```console
               total        used        free      shared  buff/cache   available
Mem:            1974         510         768         200        1063        1464
Swap:              0           0           0
MemAvailable:    1499196 kB
Shmem:            205444 kB
```

Les 200 Mio sont partout à la fois. `shared` passe de 0 à 200 et `Shmem` à 205 444 kB.
`buff/cache` gagne aussi 200 Mio, parce que les pages d'un tmpfs sont comptées dans
`Cached`. Mais `available` perd 209 Mio : le noyau sait que ce cache-là ne se jette pas.
Avec procps-ng 4, `used` étant `total` moins `available`, il augmente d'autant. Comparé à la
lecture d'un fichier sur disque, voir [[mem-free]], c'est le signe distinctif : `buff/cache`
monte et `available` descend.

```diagram
type: blocks
caption: Un fichier en tmpfs est une page Shmem en RAM, facturée au cgroup de l'écrivain ; sans swap, rien ne peut l'en faire sortir.
nodes:
  - {id: dd, label: dd, sub: "écrit 200 Mio", at: [1, 1], style: ext}
  - {id: tmpfs, label: tmpfs lr05tmp, sub: "size=300M, aucun disque", at: [2, 1], style: accent}
  - {id: ram, label: pages Shmem, sub: "205 444 kB en RAM", at: [3, 1]}
  - {id: cg, label: lr05-shm.scope, sub: "shmem 200 Mio facturés", at: [2, 2]}
  - {id: swap, label: swap, sub: "seule sortie possible", at: [3, 2], style: muted}
edges:
  - dd -> tmpfs
  - tmpfs -> ram
  - tmpfs -> cg: facturé à l'écrivain
  - ram --> swap: s'il existe
```

Le shell du scope a lu son `memory.stat` juste après l'écriture : `file` et `shmem` valent
tous deux 209 715 200 octets. La documentation des cgroups v2 range en effet le tmpfs dans
`file`, et isole sa part dans `shmem`, le cache « adossé au swap ». La facture reste au
cgroup de l'écrivain tant que les pages existent, même après la fin de `dd`.

C'est ce qui rend le tmpfs dangereux dans un conteneur. Un scope plafonné à 50 Mio essaie
d'écrire 80 Mio dans le même tmpfs.

```console
bash: line 1: 11440 Killed                  sudo systemd-run --scope --unit lr05-shm2 -p MemoryMax=50M -p MemorySwapMax=0 dd if=/dev/zero of=/srv/lr05/tmp/blob2 bs=1M count=80 status=none
-rw-r--r-- 1 root root 209715200 Dec  4 08:48 blob
-rw-r--r-- 1 root root  51056640 Dec  4 08:49 blob2
```

Le noyau ne peut pas jeter les pages déjà écrites, donc il tue `dd` par l'OOM du cgroup.
Pire, le fichier partiel de 48 Mio reste là : les pages survivent au processus qui les a
créées. Dans un conteneur qui continue de vivre, elles occupent toujours sa limite, et la
prochaine écriture ne trouve plus de place. Seul le démontage, ou la suppression des
fichiers, rend la mémoire.

## Vérifie-le toi-même

Monte un tmpfs sous ton répertoire de travail et relève l'état de départ.

```bash
mkdir -p /srv/lr05/tmp; sudo mount -t tmpfs -o size=300M lr05tmp /srv/lr05/tmp; df -h /srv/lr05/tmp; free -m; grep -E "^(Shmem|MemAvailable):" /proc/meminfo
```

- `mount -t tmpfs` : monte un système de fichiers de type tmpfs ; `lr05tmp` est son nom de
  source, libre.
- `-o size=300M` : taille maximale du tmpfs ; la mémoire n'est prise qu'à l'écriture.
- `df -h` : place utilisée et libre, en unités lisibles ; `free -m` : tailles en Mio.
- `grep -E` : expressions étendues, pour l'alternative entre les deux champs.

```console
Filesystem      Size  Used Avail Use% Mounted on
lr05tmp         300M     0  300M   0% /srv/lr05/tmp
[…]
MemAvailable:    1713236 kB
Shmem:               652 kB
```

Le `free -m` est le premier de « Comprendre ». Prédis ce que `shared`, `buff/cache` et
`available` feront, puis écris 200 Mio depuis un scope.

```bash
sudo systemd-run --scope --unit lr05-shm -p MemoryMax=300M -p MemorySwapMax=0 --expand-environment=no bash -c "dd if=/dev/zero of=/srv/lr05/tmp/blob bs=1M count=200 status=none; grep -E \"^(anon|file|shmem) \" /sys/fs/cgroup/system.slice/lr05-shm.scope/memory.stat"; free -m; grep -E "^(Shmem|MemAvailable):" /proc/meminfo; df -h /srv/lr05/tmp
```

- `systemd-run --scope --unit lr05-shm` : exécute dans un scope nommé, avec son cgroup.
- `-p MemoryMax=300M -p MemorySwapMax=0` : plafond du cgroup, sans swap.
- `--expand-environment=no` : ne touche pas au texte de la commande.
- `bash -c` : exécute la chaîne de commandes dans un shell, à l'intérieur du scope.
- `dd if=/dev/zero bs=1M count=200` : écrit 200 blocs de 1 Mio de zéros ;
  `status=none` : sans statistiques.

```console
Running as unit: lr05-shm.scope; invocation ID: 9156ddbb14444b5bbb9d3c41d2689e0d
anon 163840
file 209715200
shmem 209715200
[…]
Filesystem      Size  Used Avail Use% Mounted on
lr05tmp         300M  200M  100M  67% /srv/lr05/tmp
```

Recommence avec un scope plafonné à 50 Mio, puis regarde ce qui reste.

```bash
sudo systemd-run --scope --unit lr05-shm2 -p MemoryMax=50M -p MemorySwapMax=0 dd if=/dev/zero of=/srv/lr05/tmp/blob2 bs=1M count=80 status=none; echo rc=$?; ls -l /srv/lr05/tmp; sudo journalctl -k --since "-20s" --no-pager -o short-iso | grep -E "oom-kill:|Killed process"
```

- `echo rc=$?` : affiche le code de retour ; 137 signale un SIGKILL.
- `ls -l` : liste les fichiers avec leur taille en octets.
- `journalctl -k --since "-20s"` : les messages du noyau des 20 dernières secondes ;
  `--no-pager` : sans pager ; `-o short-iso` : horodatage ISO.

```console
rc=137
[…]
2026-12-04T08:49:11+00:00 labo kernel: Memory cgroup out of memory: Killed process 11442 (dd) total-vm:4076kB, anon-rss:1024kB, file-rss:1768kB, shmem-rss:0kB, UID:0 pgtables:48kB oom_score_adj:0
```

Démonte enfin le tmpfs et vérifie que la mémoire revient.

```bash
sudo umount /srv/lr05/tmp; free -m
```

- `umount` : démonte le tmpfs, ce qui détruit ses fichiers et libère leurs pages.

```console
               total        used        free      shared  buff/cache   available
Mem:            1974         275        1002           0         863        1698
Swap:              0           0           0
```

## Idée reçue

« `buff/cache` est récupérable, donc la mémoire est là si on en a besoin. » Le tmpfs, la
mémoire partagée System V ou POSIX et les projections partagées anonymes sont comptés dans
`Cached` mais ne se jettent pas. Sur une machine dont `/dev/shm` ou `/run` grossit,
`buff/cache` reste élevé pendant que `available` fond : c'est `Shmem` qu'il faut lire.

## Relances probables

- **Comment trouver ce qui occupe un tmpfs ?** `df -h -t tmpfs` liste les tmpfs montés et
  leur remplissage, puis `du` dans le plus plein ; un fichier supprimé mais encore ouvert
  garde ses pages jusqu'à la fermeture.
- **Pourquoi limiter la taille d'un tmpfs ?** Sans `size=`, un tmpfs peut grandir jusqu'à
  la moitié de la RAM par défaut, et ses pages ne se récupèrent pas ; la limite protège le
  reste du système.
- **Et dans Kubernetes ?** Un volume `emptyDir` avec `medium: Memory` est un tmpfs : ce
  qu'on y écrit compte dans la limite mémoire du conteneur qui l'a écrit, voir
  [[res-eviction]].

## Sources

- #link https://man7.org/linux/man-pages/man5/tmpfs.5.html#DESCRIPTION — tmpfs(5) : fichiers en mémoire, pages pouvant aller au swap, option `size` et taille par défaut de la moitié de la RAM.
- #link https://man7.org/linux/man-pages/man5/proc_meminfo.5.html#DESCRIPTION — proc_meminfo(5), `Shmem` : mémoire des tmpfs, de la mémoire partagée System V et POSIX et des projections partagées anonymes.
- #link https://docs.kernel.org/filesystems/proc.html#meminfo — The /proc Filesystem, `meminfo` : `Cached` inclut tmpfs et shmem.
- #link https://man7.org/linux/man-pages/man1/free.1.html#DESCRIPTION — free(1) : `shared` égal à `Shmem`, `used` égal à `total − available`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.stat` : `file` inclut tmpfs et mémoire partagée, `shmem` isole le cache adossé au swap.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-ownership — Control Group v2, « Memory Ownership » : la page reste facturée au cgroup qui l'a créée jusqu'à sa libération.
- #link https://kubernetes.io/docs/reference/storage/volume-types/#emptydir — Volume Types, `emptyDir` : avec `medium: Memory`, Kubernetes monte un tmpfs, et les fichiers écrits comptent dans la limite mémoire du conteneur qui les a écrits.
- #link https://man7.org/linux/man-pages/man2/unlink.2.html#DESCRIPTION — unlink(2) : un fichier supprimé mais encore ouvert existe jusqu'à la fermeture du dernier descripteur.
