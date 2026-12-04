---
id: blk-ecriture-differee
titre: "Écrire est rapide, puis tout se fige : que fait l'écriture différée ?"
niveau: 3
tags: [writeback, pages-sales, fsync, sysctl]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais qu'un `write()` réussi n'a encore rien écrit sur le disque. Il
attend le chemin complet : pages sales dans le cache, threads de writeback, seuils
`dirty_background_ratio` et `dirty_ratio`, et `fsync` qui attend que tout soit parti. Le
candidat qui juge un disque sur le débit affiché par `dd` sans `conv=fsync` montre qu'il n'a
jamais vu ce mécanisme.

## Réponse en 30 secondes

Quand un programme écrit dans un fichier, le noyau copie les données dans le cache de pages
et rend la main : ces pages sont dites sales, modifiées en mémoire mais pas sur le disque.
Des threads du noyau les écrivent plus tard, quand elles ont plus de 30 secondes ou quand les
pages sales dépassent `dirty_background_ratio`, 10 % de la mémoire disponible. Si elles
atteignent `dirty_ratio`, 20 %, c'est le programme qui écrit qui est bloqué jusqu'à ce que le
disque rattrape. `fsync` attend que les pages d'un fichier soient vraiment écrites. Voilà
pourquoi l'écriture paraît instantanée, puis se fige d'un coup.

## Comprendre

Dans la VM de labo, on écrit 100 Mio dans un service limité à 10 Mo/s d'écriture sur
`/dev/vda`, pour simuler un disque lent. `dd` annonce 2,0 Go/s et finit en 52 millisecondes.
Juste après, `/proc/meminfo` compte 103 300 Kio de pages sales, `Dirty`, et rien en cours
d'écriture, `Writeback`. Puis `sync` sur ce fichier prend 10,5 secondes : le temps qu'il faut
pour écrire 100 Mio à 10 Mo/s. Le débit annoncé par `dd` était celui de la mémoire.

```diagram
type: blocks
caption: write() s'arrête au cache de pages ; le writeback vide les pages sales vers le disque plus tard, et fsync attend la fin de ce trajet.
nodes:
  - {id: app, label: programme, sub: "write(), fsync()", at: [1, 1], style: ext}
  - {id: cache, label: cache de pages, sub: "pages sales : Dirty", at: [2, 1], style: accent}
  - {id: wb, label: threads de writeback, sub: "en cours : Writeback", at: [3, 1]}
  - {id: disk, label: disque vda, sub: "10 Mo/s ici", at: [4, 1], style: store}
  - {id: bg, label: dirty_background_ratio, sub: "10 % : réveille le writeback", at: [2, 2], style: muted}
  - {id: hard, label: dirty_ratio, sub: "20 % : bloque l'écrivain", at: [1, 2], style: muted}
edges:
  - app => cache: copie, retour immédiat
  - cache -> wb: après 30 s ou seuil
  - wb -> disk: requêtes
  - bg --> cache
  - hard --> app
```

Une page sale est une page du cache modifiée en mémoire et pas encore recopiée sur le disque.
Le noyau en garde exprès, pour trois raisons : rendre la main tout de suite au programme,
regrouper beaucoup de petites écritures en grosses requêtes, et ne jamais écrire du tout un
fichier temporaire supprimé avant l'échéance. Le prix est que les données vivent un moment
en mémoire seulement : une coupure de courant les perd, ce que `fsync` sert à empêcher.

Quatre réglages pilotent la vidange. `dirty_writeback_centisecs`, 500 dans la VM, réveille les
threads de writeback toutes les 5 secondes. `dirty_expire_centisecs`, 3000, déclare vieille une
page sale depuis plus de 30 secondes, et le réveil suivant l'écrit. `dirty_background_ratio`,
10, fait démarrer l'écriture en arrière-plan dès que les pages sales dépassent 10 % de la
mémoire disponible. `dirty_ratio`, 20, est la limite dure : au-delà, chaque programme qui écrit
est freiné et participe lui-même à la vidange. Ces pourcentages portent sur la mémoire libre
et récupérable, pas sur la RAM totale ; le noyau publie les seuils calculés dans
`/proc/vmstat`, soit 168 Mio et 336 Mio dans la VM.

On comprend alors le symptôme de l'entretien. Un programme qui écrit vite remplit le cache à
la vitesse de la mémoire. Tant qu'il reste sous `dirty_ratio`, tout va bien. Quand il
l'atteint, il se met à attendre le disque, et toute écriture tamponnée de la machine sur ce
périphérique ralentit avec lui. Un `fsync` lancé à ce moment, par une base de données par
exemple, attend aussi derrière la file. La machine semble figée alors que le disque travaille
à plein. La journalisation du système de fichiers et ce que `fsync` garantit exactement sur
le disque relèvent du domaine Stockage.

## Vérifie-le toi-même

Lis d'abord les réglages et les seuils calculés.

```bash
sudo sysctl vm.dirty_background_ratio vm.dirty_ratio vm.dirty_expire_centisecs vm.dirty_writeback_centisecs
grep -E "^nr_dirty(_background)?_threshold" /proc/vmstat
```

- `sysctl` suivi de noms : affiche la valeur de chaque réglage, sans la modifier.
- `grep -E` : expression étendue ; `(_background)?` rend ce morceau facultatif, pour
  attraper les deux seuils.

```console
vm.dirty_background_ratio = 10
vm.dirty_ratio = 20
vm.dirty_expire_centisecs = 3000
vm.dirty_writeback_centisecs = 500
nr_dirty_threshold 86033
nr_dirty_background_threshold 42964
```

Les seuils sont en pages de 4 Kio : 86 033 pages font 336 Mio, 42 964 en font 168. Prédis
maintenant combien de temps prendra `sync` après une écriture de 100 Mio limitée à 10 Mo/s.

```bash
sudo systemd-run --unit lr10-differe -p "IOWriteBandwidthMax=/dev/vda 10M" --wait --pipe bash -c '
dd if=/dev/zero of=/srv/lr10/differe bs=1M count=100 2>&1 | tail -1
grep -E "^(Dirty|Writeback):" /proc/meminfo
time sync -f /srv/lr10/differe &
sleep 4; echo "--- pendant sync"; grep -E "^(Dirty|Writeback):" /proc/meminfo
wait
grep -E "^(Dirty|Writeback):" /proc/meminfo'
```

- `systemd-run --unit lr10-differe` : lance le script dans un service transitoire, donc dans
  son propre cgroup.
- `-p "IOWriteBandwidthMax=/dev/vda 10M"` : limite l'écriture du cgroup sur ce disque à
  10 Mo/s, comme un disque lent.
- `--wait` : attend la fin du service ; `--pipe` : relie sa sortie au terminal.
- `bash -c '…'` : exécute le script placé entre apostrophes.
- `dd bs=1M count=100` : écrit 100 blocs de 1 Mio, sans `conv=fsync`, donc dans le cache.
- `sync -f` : vide le système de fichiers qui porte ce fichier ; `time` mesure l'attente ;
  `&` le lance en arrière-plan pour regarder pendant ce temps.
- `wait` : attend la fin de `sync`.

```console
Running as unit: lr10-differe.service; invocation ID: 37fd11e603254fd09e4ba71259fe4e1f
104857600 bytes (105 MB, 100 MiB) copied, 0.0522447 s, 2.0 GB/s
Dirty:            103300 kB
Writeback:             0 kB
--- pendant sync
Dirty:               636 kB
Writeback:         69632 kB

real	0m10.470s
user	0m0.004s
sys	0m0.000s
Dirty:               744 kB
Writeback:            64 kB
[…]
```

Pendant `sync`, les pages ont quitté `Dirty` pour `Writeback` : elles sont soumises au disque
et attendent leur tour derrière la limite. `sync` rend la main après 10,5 secondes, quand la
dernière est écrite. Range le fichier.

```bash
sudo rm -f /srv/lr10/differe
```

- `rm -f` : supprime sans erreur si le fichier n'existe plus.

## Idée reçue

« `dd` a écrit à 2 Go/s, ce disque est rapide. » Sans `conv=fsync` ni `oflag=direct`, `dd`
mesure la copie dans le cache de pages. Pour mesurer un disque, il faut au minimum
`conv=fsync`, qui compte le temps de vidange, ou `oflag=direct`, qui contourne le cache.

## Relances probables

- **Pourquoi réduire `dirty_ratio` sur un serveur à beaucoup de mémoire ?** Parce qu'en
  pourcentage, 20 % de 256 Gio laissent des dizaines de gigaoctets s'accumuler, puis une
  vidange de plusieurs minutes. `dirty_bytes` et `dirty_background_bytes` fixent un plafond en
  octets ; écrire l'un met à zéro son équivalent en pourcentage.
- **Qui paie l'écriture quand un thread du noyau la fait ?** La comptabilité d'E/S la
  rattache au processus qui a sali les pages, ce que montre [[blk-qui-ecrit]].
- **Comment la vidange se voit-elle quand le disque sature ?** Par une file d'attente qui
  s'allonge dans `iostat` et une pression d'E/S qui monte, la démarche de [[blk-disque-lent]].

## Sources

- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#dirty-background-ratio — sysctl vm, `dirty_background_ratio` : seuil, en pourcentage de la mémoire libre et récupérable, où les threads de writeback démarrent.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#dirty-ratio — sysctl vm, `dirty_ratio` : seuil où le processus qui écrit fait lui-même la vidange.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#dirty-expire-centisecs — sysctl vm, `dirty_expire_centisecs` : âge, en centièmes de seconde, au-delà duquel une page sale est écrite au réveil suivant.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#dirty-writeback-centisecs — sysctl vm, `dirty_writeback_centisecs` : intervalle de réveil des threads de writeback.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#dirty-bytes — sysctl vm, `dirty_bytes` : équivalent en octets de `dirty_ratio`, un seul des deux actif à la fois.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#writeback — cgroup v2, section Writeback : les écritures du cache sont rattachées au cgroup qui a sali les pages, sur ext4 notamment, ce qui permet de les limiter par `io.max`.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#IOReadBandwidthMax=device%20bytes — systemd.resource-control(5), `IOWriteBandwidthMax=` : plafond d'écriture par périphérique, en octets par seconde avec suffixes en base 1000, appliqué par `io.max`.
- #link https://docs.kernel.org/filesystems/proc.html#proc-pid-io-display-the-io-accounting-fields — /proc/<pid>/io, `cancelled_write_bytes` : un fichier écrit puis supprimé avant la vidange ne provoque aucune écriture sur le disque.
- #link https://man7.org/linux/man-pages/man2/fsync.2.html#DESCRIPTION — fsync(2) : transfère au périphérique toutes les données modifiées du fichier et bloque jusqu'à ce que le périphérique confirme.
- #link https://man7.org/linux/man-pages/man1/sync.1.html#DESCRIPTION — sync(1), option `-f` : synchronise le système de fichiers qui contient le fichier.
