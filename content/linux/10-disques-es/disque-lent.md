---
id: blk-disque-lent
titre: "Les écritures prennent des secondes par moments : quelle est ta démarche, du disque au processus ?"
niveau: 5
tags: [iostat, psi, latence, cloud]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une démarche ordonnée, pas une liste d'outils : constater la latence, la
situer dans la pile, nommer la ressource qui sature et le processus qui la consomme. Il
attend que tu saches lire `await`, `aqu-sz` et `%util` dans `iostat`, que tu connaisses la
pression d'E/S, et que tu penses aux plafonds du volume cloud. Le candidat qui conclut « le
disque est à 90 % de `%util`, il faut un disque plus rapide » sans regarder la file ni le
plafond du volume inquiète.

## Réponse en 30 secondes

Je vérifie d'abord que l'attente est bien sur les E/S : des processus en état D, et la
pression d'E/S dans `/proc/pressure/io`, qui mesure le temps perdu à attendre le stockage.
Puis `iostat -x` sur le disque : `w_await` donne la latence moyenne vue depuis Linux, file
comprise, et `aqu-sz` la longueur de la file. Une latence de secondes avec une longue file
signifie que le périphérique ne suit pas ; sur un volume cloud, c'est souvent son plafond
d'IOPS ou de débit, ou des crédits épuisés. Si la pression est forte mais `iostat` calme,
l'attente est au-dessus du disque, par exemple un plafond de cgroup ou l'écriture différée.
Enfin `iotop` ou `pidstat -d` nomment le processus.

## Comprendre

Deux pannes jouées dans la VM de labo donnent le même symptôme à l'application et des
mesures opposées. Dans les deux cas, `dd` écrit 200 Mio avec `conv=fsync` et reste en état
`D`, sommeil ininterruptible : il attend une E/S et ne fait rien d'autre.

Dans la première, le disque virtuel d'un clone est plafonné à 5 Mo/s côté hyperviseur, comme
un volume cloud à son plafond de débit. `iostat` montre `w_await` à 9 898 ms, presque dix
secondes par écriture, `aqu-sz` à 43,55 requêtes en file et `%util` à 90 %.
`/sys/block/vda/inflight` compte 158 écritures confiées au pilote. La pression d'E/S monte à
65 %. Tout désigne le périphérique, et `dd` finit à 5,0 Mo/s.

Dans la seconde, sur la référence, le plafond de 5 Mo/s est posé sur le cgroup du service
avec `IOWriteBandwidthMax=`. `iostat` montre alors un disque presque au repos : `w_await` à
0,47 ms, `%util` à 0,24 %. Pourtant la pression du cgroup atteint 56 %, et 155 Mio attendent
dans `Writeback`. Les requêtes sont retenues dans la couche bloc avant d'atteindre la file du
disque, là où `iostat` ne regarde pas.

```diagram
type: blocks
caption: La pression d'E/S voit toute attente ; iostat ne voit que la file du disque et au-delà, d'où deux pannes qui se ressemblent.
nodes:
  - {id: app, label: processus en D, sub: "write, fsync", at: [1, 1], style: ext}
  - {id: pc, label: cache de pages, sub: "Dirty, Writeback", at: [2, 1]}
  - {id: cg, label: plafond du cgroup, sub: "io.max", at: [3, 1]}
  - {id: q, label: file du disque, sub: "aqu-sz, w_await", at: [3, 2], style: accent}
  - {id: vol, label: volume cloud, sub: "plafond IOPS, débit", at: [4, 2], style: store}
  - {id: psi, label: pression d'E/S, sub: "/proc/pressure/io", at: [1, 2], style: muted}
edges:
  - app -> pc
  - pc -> cg: writeback
  - cg -> q
  - q -> vol
  - psi --> app: mesure l'attente
```

Lis `iostat -x` dans cet ordre. `w_await` est le temps moyen d'une écriture entre son entrée
dans la file du périphérique et sa fin, attente en file comprise : c'est la latence que Linux
subit. `aqu-sz` est le nombre moyen de requêtes en cours ou en attente : une file longue avec
une latence haute indique un périphérique saturé. `%util` est la part du temps où au moins
une requête était en cours ; la documentation d'`iostat` précise qu'il ne reflète pas la
limite d'un périphérique qui sert en parallèle, comme un SSD ou un volume cloud. 90 % n'y
veut pas dire « presque plein ».

La pression d'E/S, PSI pour pressure stall information, complète `iostat`. La ligne `some`
donne la part du temps où au moins une tâche attendait le stockage, la ligne `full` celle où
toutes les tâches actives attendaient en même temps. Elle existe pour la machine et pour
chaque cgroup, `io.pressure`, ce qui désigne le service qui souffre. Elle mesure l'attente,
quelle qu'en soit la cause.

Sur un volume cloud, le plafond est contractuel. Un volume gp3 d'AWS fournit 3 000 IOPS et
125 Mio/s de base, sans rafale, sauf si l'on en achète davantage. Un volume gp2 accumule des
crédits d'E/S au repos et les dépense pour monter à 3 000 IOPS ; à crédits épuisés, il
retombe à sa performance de base, ce qui produit exactement ces latences « par moments ».
Si une tâche reste en état D plus de 120 secondes, valeur de `hung_task_timeout_secs` dans la
VM, le noyau écrit un avertissement de tâche bloquée dans son journal.

## Vérifie-le toi-même

Premier cas, dans ton clone : plafonne l'écriture du disque côté hyperviseur.

```bash
virsh -c qemu:///system blkdeviotune sb-linux-lr10 vda --write-bytes-sec 5000000 --live
```

- `virsh -c qemu:///system` : se connecte à l'instance libvirt du système.
- `blkdeviotune sb-linux-lr10 vda` : règle la limite d'E/S de ce disque, appliquée par
  l'hyperviseur.
- `--write-bytes-sec 5000000` : 5 000 000 octets par seconde en écriture.
- `--live` : sur la VM en marche, sans changer sa définition permanente.

Dans la VM, lance l'écriture en arrière-plan et prédis `w_await` avant de mesurer.

```bash
dd if=/dev/zero of=/srv/lr10/lent bs=1M count=200 conv=fsync 2> /srv/lr10/dd.err &
iostat -dxy vda 5 1
ps -o pid,stat,cmd -C dd
cat /sys/block/vda/inflight
cat /proc/pressure/io
grep -E "^(Dirty|Writeback):" /proc/meminfo
```

- `conv=fsync` : appelle `fsync` à la fin, donc attend que tout soit écrit ; `2>` envoie le
  bilan de `dd` dans un fichier ; `&` le lance en arrière-plan.
- `iostat -dxy` : `-d` pour les statistiques des périphériques seulement, `-x` pour les
  colonnes détaillées, `-y` qui saute le premier rapport, qui couvre la période depuis le démarrage ; `vda 5 1` :
  ce disque, un relevé de cinq secondes.
- `ps -o pid,stat,cmd -C dd` : PID, état et commande des processus nommés `dd`.
- `inflight` : requêtes de lecture et d'écriture confiées au pilote.
- `/proc/pressure/io` : la pression d'E/S de toute la machine.
- `grep -E "^(Dirty|Writeback):"` : expression étendue, garde ces deux lignes de `/proc/meminfo`.

```console
[…]
Device            r/s     rkB/s   rrqm/s  %rrqm r_await rareq-sz     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz     d/s     dkB/s   drqm/s  %drqm d_await dareq-sz     f/s f_await  aqu-sz  %util
vda              0.00      0.00     0.00   0.00    0.00     0.00    4.40   4966.40     0.00   0.00 9898.36  1128.73    0.00      0.00     0.00   0.00    0.00     0.00    0.00    0.00   43.55  90.08

    PID STAT CMD
   1109 D    dd if=/dev/zero of=/srv/lr10/lent bs=1M count=200 conv=fsync
       0      158
some avg10=65.53 avg60=16.55 avg300=3.67 total=12546886
full avg10=65.23 avg60=16.49 avg300=3.66 total=12432858
Dirty:             28188 kB
Writeback:        127240 kB
```

Le disque écrit 4 966 Kio/s, son plafond, et chaque écriture attend près de dix secondes en
file. `dd` finit en 42 secondes : « 209715200 bytes (210 MB, 200 MiB) copied, 42.1265 s,
5.0 MB/s ». Retire le plafond.

```bash
virsh -c qemu:///system blkdeviotune sb-linux-lr10 vda --write-bytes-sec 0 --live
```

- `--write-bytes-sec 0` : la valeur 0 supprime la limite.

Second cas, dans la référence : le même plafond, posé sur le cgroup d'un service.

```bash
sudo systemd-run --unit lr10-lent -p "IOWriteBandwidthMax=/dev/vda 5M" dd if=/dev/zero of=/srv/lr10/lent bs=1M count=200 conv=fsync
iostat -dx vda 5 2
cat /sys/fs/cgroup/system.slice/lr10-lent.service/io.pressure
grep -E "^(Dirty|Writeback):" /proc/meminfo
```

- `systemd-run --unit lr10-lent` : lance `dd` dans un service transitoire nommé, donc dans son propre cgroup.
- `-p "IOWriteBandwidthMax=/dev/vda 5M"` : plafond d'écriture du cgroup du service, appliqué
  dans la couche bloc de la VM.
- `iostat -dx vda 5 2` : deux relevés de cinq secondes ; le premier couvre la période depuis
  le démarrage, seul le second compte.
- `io.pressure` : la pression d'E/S du seul cgroup du service.

```console
[…]
Device            r/s     rkB/s   rrqm/s  %rrqm r_await rareq-sz     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz     d/s     dkB/s   drqm/s  %drqm d_await dareq-sz     f/s f_await  aqu-sz  %util
vda              0.00      0.00     0.00   0.00    0.00     0.00   66.40   5336.00     0.60   0.90    0.47    80.36    0.00      0.00     0.00   0.00    0.00     0.00    0.00    0.00    0.03   0.24

some avg10=56.38 avg60=13.93 avg300=3.07 total=10205896
full avg10=56.38 avg60=13.93 avg300=3.07 total=10205896
Dirty:               800 kB
Writeback:        155648 kB
```

Le débit est le même, mais le disque répond en 0,47 ms : l'attente est dans le plafond du
cgroup, et seule la pression la montre. Arrête le service.

```bash
sudo systemctl stop lr10-lent
sudo rm -f /srv/lr10/lent
```

- `systemctl stop` : arrête le service s'il tourne encore.
- `rm -f` : supprime le fichier écrit.

## Idée reçue

« `%util` à 100 %, le disque est saturé. » Pour un périphérique qui sert une requête à la
fois, oui. Pour un SSD, un NVMe ou un volume cloud, qui en servent des dizaines en parallèle,
`%util` dit seulement qu'il y avait toujours au moins une requête en cours. La saturation se
lit dans `aqu-sz`, `await` et la pression d'E/S.

## Relances probables

- **Comment trouver le processus responsable ?** Avec `iotop -o`, `pidstat -d` ou `io.stat`
  par cgroup, et sans se fier au nom vu par le traçage du bloc, voir [[blk-qui-ecrit]].
- **Pourquoi la latence apparaît-elle par vagues ?** Parce que l'écriture différée accumule
  des pages sales puis les vide d'un coup, voir [[blk-ecriture-differee]] ; sur gp2, s'y
  ajoute l'épuisement des crédits.
- **L'ordonnanceur d'E/S peut-il en être la cause ?** Rarement sur un volume cloud, réglé à
  `none` ; [[blk-ordonnanceur]] explique quand il compte.

## Ce qui distingue une réponse senior

Un senior compare la latence vue de Linux aux métriques du fournisseur avant d'accuser le
disque : un `w_await` de plusieurs secondes avec un débit égal au plafond du volume se règle
en changeant de type ou en achetant des IOPS, pas en optimisant l'application. Il sait aussi
qu'un plafond peut se trouver dans la VM, dans un cgroup posé par systemd ou par Kubernetes,
et qu'il ne laisse alors aucune trace dans `iostat`. Il regarde donc `io.pressure` service
par service, puis `io.max`. Il garde enfin en tête qu'une file pleine fait attendre tout le
monde : un `fsync` de base de données derrière une sauvegarde qui écrit en masse prend des
secondes sans que la base y soit pour rien.

## Sources

- #link https://man7.org/linux/man-pages/man1/iostat.1.html#REPORTS — iostat(1) : `w_await` en millisecondes, temps en file compris ; `aqu-sz` longueur moyenne de la file ; `%util` qui ne reflète pas la limite d'un périphérique servant en parallèle.
- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI : `/proc/pressure/io`, lignes `some` et `full`, moyennes sur 10, 60 et 300 secondes.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#io-interface-files — cgroup v2 : `io.max` et `io.pressure` par cgroup.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#IOReadBandwidthMax=device%20bytes — systemd.resource-control(5), `IOWriteBandwidthMax=` : plafond non conservatif, appliqué par `io.max`, suffixes en base 1000.
- #link https://docs.kernel.org/admin-guide/abi-stable.html#abi-sys-block-disk-inflight — ABI stable, `/sys/block/<disk>/inflight` : requêtes de lecture et d'écriture en cours dans le pilote.
- #link https://manpages.debian.org/trixie/libvirt-clients/virsh.1.en.html#blkdeviotune — virsh(1), `blkdeviotune` : limites d'E/S d'un disque appliquées par l'hyperviseur, 0 pour les retirer.
- #link https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html#gp3-performance — AWS EBS gp3 : 3 000 IOPS et 125 Mio/s de base, sans rafale.
- #link https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html#gp2-performance — AWS EBS gp2 : rafale jusqu'à 3 000 IOPS financée par des crédits d'E/S.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#hung-task-timeout-secs — sysctl kernel, `hung_task_timeout_secs` : avertissement pour une tâche en état D non ordonnancée au-delà de ce délai.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#PROCESS_STATE_CODES — ps(1) : l'état D, sommeil ininterruptible, généralement une E/S.
