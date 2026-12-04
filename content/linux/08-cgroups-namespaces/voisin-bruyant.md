---
id: iso-voisin-bruyant
titre: "Un conteneur ralentit tous les autres sur le nœud : qu'est-ce qui n'est pas isolé, et comment le prouves-tu ?"
niveau: 5
tags: [cgroups, psi, performance, isolation]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais distinguer les ressources que les cgroups partagent
équitablement de celles qu'ils laissent en libre accès, et que tu sais le prouver par des
mesures plutôt que par une intuition. Il attend la pression PSI par cgroup, un débit ou une
latence mesurés avant et après, et la liste des ressources communes. Répondre « il suffit
de mettre des limits » est la réponse qui inquiète.

## Réponse en 30 secondes

Je commence par mesurer, pas par supposer. Le CPU est bien partagé : entre cgroups de même
poids, l'ordonnanceur donne à chacun sa part, et un voisin qui sature les cœurs ne prend pas
la part d'un service qui a la sienne. Le disque, lui, n'est réparti que si l'on a posé
`io.max` ou activé une répartition par poids, iocost ou BFQ ; sans cela, le plus gros
consommateur prend la bande passante. Viennent ensuite ce qu'aucun contrôleur de cgroup ne
couvre : le cache du processeur, la bande passante mémoire et les inodes d'un système de
fichiers partagé. La preuve tient en trois mesures : la pression dans
`cpu.pressure` et `io.pressure` du cgroup victime, son débit ou sa latence réels, et
`/proc/pressure` pour la machine entière.

## Comprendre

Dans la VM de labo, deux expériences opposent un service « victime » à un voisin
bruyant, chacun dans sa propre unité systemd. Côté CPU, la victime fait tourner un calcul
sur un cœur, puis le voisin en lance quatre sur les deux cœurs de la VM. La victime passe
de 9950 à 9689 millisecondes de CPU par tranche de dix secondes : elle ne perd presque
rien. Côté disque, la victime écrit en E/S directes et passe de 3392 à 1864 Mio écrits en
dix secondes dès que le voisin écrit à son tour, soit 45 % de débit en moins.

```diagram
type: blocks
caption: Le CPU est réparti par cgroup selon cpu.weight ; sans io.max ni iocost, le disque va au plus gros demandeur et la victime perd 45 % de débit.
nodes:
  - {id: vic, label: lr08-victime, sub: "1 calcul, 1 écrivain", at: [1, 2], style: accent}
  - {id: bru, label: lr08-bruyant, sub: "4 calculs, 4 écrivains", at: [3, 2]}
  - {id: cpu, label: ordonnanceur, sub: "cpu.weight 100 contre 100", at: [2, 1]}
  - {id: disk, label: /dev/vda, sub: "ordonnanceur d'E/S none", at: [2, 3], style: store}
  - {id: rcpu, label: CPU de la victime, sub: "9950 puis 9689 ms", at: [4, 1]}
  - {id: rdisk, label: débit de la victime, sub: "3392 puis 1864 Mio", at: [4, 3], style: muted}
edges:
  - vic -> cpu
  - bru -> cpu
  - vic -> disk
  - bru => disk: prend la bande
  - cpu -> rcpu: part préservée
  - disk -> rdisk: part perdue
```

La différence vient de la façon dont chaque ressource est répartie. Le contrôleur `cpu`
est toujours actif sous `system.slice`, et chaque unité a un `cpu.weight` de 100 : à poids
égal, deux cgroups qui veulent tout le CPU reçoivent chacun la moitié de la machine, soit
un cœur ici. La victime n'en demande qu'un, donc elle le garde, même face à quatre
processus voisins. Le disque n'a pas d'équivalent actif : la VM n'a pas d'ordonnanceur BFQ,
`io.cost.qos` est vide, donc `io.weight` ne joue pas, et sans `io.max` rien n'arbitre entre
cgroups dans la couche bloc. Celui qui envoie quatre fois plus de requêtes obtient
l'essentiel de la bande passante.

PSI, pour Pressure Stall Information, mesure le temps pendant lequel des tâches attendent
une ressource. La ligne `some` donne la part du temps où au moins une tâche du groupe est
bloquée, `full` celle où toutes les tâches non inactives le sont en même temps. Chaque cgroup a ses fichiers `cpu.pressure`,
`memory.pressure` et `io.pressure`. La pression se lit en variation et à côté d'un
indicateur métier : un écrivain qui ne fait que des E/S directes attend le disque une
grande partie du temps même seul, et son `io.pressure` vaut déjà 55 % avant l'arrivée du
voisin. Le chiffre qui tranche ici est le débit.

Restent les ressources qu'aucun contrôleur de cgroup ne couvre. Le cache de dernier niveau
du processeur et la bande passante mémoire se partagent entre tous les cœurs ; leur
répartition passe par un autre mécanisme, resctrl, qui s'appuie sur des fonctions
matérielles comme Intel RDT. Les inodes d'un système de fichiers partagé s'épuisent pour
tout le monde, et les PID du nœud aussi quand un conteneur n'a pas de `pids.max`.

## Vérifie-le toi-même

Écris le script de la partie CPU : il mesure le temps CPU consommé par la victime pendant
dix secondes, seule puis avec le voisin.

```bash
sudo mkdir -p /srv/lr08
sudo tee /srv/lr08/voisin.sh >/dev/null <<'EOF'
#!/bin/bash
set -eu
V=/sys/fs/cgroup/system.slice/lr08-victime.service
mesure() {
  a=$(grep usage_usec "$V/cpu.stat" | cut -d" " -f2)
  sleep 10
  b=$(grep usage_usec "$V/cpu.stat" | cut -d" " -f2)
  echo "$1 : $(( (b - a) / 1000 )) ms de CPU en 10 s"
  cat "$V/cpu.pressure"
}
systemd-run --quiet --unit lr08-victime stress-ng --cpu 1 --timeout 90s
sleep 2
mesure "seule"
systemd-run --quiet --unit lr08-bruyant stress-ng --cpu 4 --timeout 40s
sleep 2
mesure "avec le voisin"
EOF
```

- `usage_usec` : le temps CPU consommé par le cgroup, en microsecondes.
- `cut -d" " -f2` : garde le deuxième champ, séparé par une espace.
- `--quiet` : supprime le message « Running as unit ».
- `--unit` : donne un nom fixe à chaque unité transitoire.
- `stress-ng --cpu 1` : un processus de calcul ; `--cpu 4` en lance quatre.

Prédis combien de temps CPU la victime perdra face à quatre calculs voisins, puis lance le
script et lis la pression de toute la machine.

```bash
sudo bash /srv/lr08/voisin.sh; cat /proc/pressure/cpu
```

```console
seule : 9950 ms de CPU en 10 s
some avg10=0.18 avg60=0.03 avg300=0.00 total=49237
full avg10=0.18 avg60=0.03 avg300=0.00 total=49237
avec le voisin : 9689 ms de CPU en 10 s
some avg10=1.35 avg60=0.30 avg300=0.06 total=370625
full avg10=1.35 avg60=0.30 avg300=0.06 total=370625
some avg10=40.52 avg60=33.35 avg300=13.42 total=166175013
full avg10=0.00 avg60=0.00 avg300=0.00 total=0
```

La machine est sous pression CPU à 40 %, mais la victime n'y prend presque aucune part :
le partage par poids la protège. La ligne `full` de la machine vaut zéro par construction
pour le CPU. Passe au disque, avec `io.stat` à la place de `cpu.stat`.

```bash
sudo tee /srv/lr08/voisin-io.sh >/dev/null <<'EOF'
#!/bin/bash
set -eu
mkdir -p /srv/lr08/tmp
V=/sys/fs/cgroup/system.slice/lr08-victime.service
mesure() {
  a=$(awk '/^254:0/ {sub("wbytes=", "", $3); print $3}' "$V/io.stat")
  sleep 10
  b=$(awk '/^254:0/ {sub("wbytes=", "", $3); print $3}' "$V/io.stat")
  echo "$1 : $(( (b - a) / 1048576 )) Mio écrits en 10 s"
  cat "$V/io.pressure"
}
systemd-run --quiet --unit lr08-victime -p IOAccounting=yes -p WorkingDirectory=/srv/lr08/tmp \
  stress-ng --hdd 1 --hdd-opts direct --hdd-bytes 64M --timeout 60s
sleep 5
mesure "seule"
systemd-run --quiet --unit lr08-bruyant -p IOAccounting=yes -p WorkingDirectory=/srv/lr08/tmp \
  stress-ng --hdd 4 --hdd-opts direct --hdd-bytes 64M --timeout 30s
sleep 5
mesure "avec le voisin"
EOF
```

- `io.stat` : les compteurs d'E/S du cgroup par périphérique ; `wbytes=` donne les octets écrits sur `254:0`, le disque `vda`.
- `awk '/^254:0/ {…}'` : sur la ligne du disque, retire `wbytes=` du troisième champ et l'affiche.
- `-p IOAccounting=yes` : active le contrôleur `io` pour l'unité, ce qui crée `io.stat` ; sans cela le fichier n'existe pas.
- `-p WorkingDirectory=/srv/lr08/tmp` : les fichiers de travail de `stress-ng` vont dans ce répertoire.
- `stress-ng --hdd 1` : un écrivain qui écrit des fichiers en boucle ; `--hdd 4` en lance quatre.
- `--hdd-opts direct` : écritures en `O_DIRECT`, qui contournent le cache de pages.
- `--hdd-bytes 64M` : 64 Mo par fichier de travail.

Arrête d'abord les unités de la partie CPU, dont les noms sont réutilisés, puis prédis la
baisse de débit de la victime.

```bash
sudo systemctl stop lr08-victime lr08-bruyant; sudo systemctl reset-failed 'lr08-*'
sudo bash /srv/lr08/voisin-io.sh; cat /proc/pressure/io
```

- `systemctl reset-failed 'lr08-*'` : efface l'état d'échec des unités dont le nom commence par `lr08-`.

```console
seule : 3392 Mio écrits en 10 s
some avg10=55.59 avg60=15.14 avg300=3.41 total=11027882
full avg10=55.59 avg60=15.14 avg300=3.41 total=11027882
avec le voisin : 1864 Mio écrits en 10 s
some avg10=58.53 avg60=23.86 avg300=5.91 total=19508186
full avg10=58.53 avg60=23.86 avg300=5.91 total=19508186
some avg10=74.63 avg60=30.74 avg300=9.13 total=200987601
full avg10=0.56 avg60=5.64 avg300=3.02 total=142688859
```

La victime perd 45 % de débit. Sa pression bouge peu, parce qu'elle attendait déjà le
disque seule ; celle de la machine, en dernier, monte à 74,63 %. Arrête tout avec
`sudo systemctl stop lr08-victime lr08-bruyant` et efface `/srv/lr08/tmp`.

## Idée reçue

« Si chaque conteneur a des limits CPU et mémoire, ils ne peuvent plus se gêner. »
L'expérience montre l'inverse sur le disque : sans `io.max` ni répartition par poids des
E/S, un voisin a pris 45 % du débit de la victime. Et les limits ne couvrent ni le cache du
processeur, ni la bande passante mémoire.

## Relances probables

- **Comment protéger la victime côté disque ?** Par `io.max` sur le voisin, ou par une
  répartition par poids si l'ordonnanceur ou iocost le permettent ; voir [[iso-io-max]].
- **Pourquoi le voisin n'a-t-il pas volé de CPU ?** Parce que les deux cgroups ont le même
  `cpu.weight` et que la victime ne demande pas plus que sa part ; voir [[iso-cpu-max]].
- **Comment Kubernetes classe-t-il les Pods quand le nœud manque de ressources ?** Par
  classes de QoS et éviction ; voir [[res-qos]] et [[res-eviction]].
- **Un conteneur peut-il épuiser les PID du nœud ?** Oui sans `pids.max`, ce qui empêche
  tout le monde de créer un processus ; voir [[iso-pids-max]].

## Ce qui distingue une réponse senior

Un senior raisonne par ressource et par mécanisme de partage, puis mesure avant d'agir :
il sait que le CPU est le contrôleur le mieux réparti et que le disque est souvent le
parent pauvre. Il lit la pression en variation, jamais comme un seuil absolu, et la
recoupe avec un indicateur métier comme la latence p99. Il sait que certaines ressources
ne se protègent pas par cgroup du tout, cache du processeur et bande passante mémoire, et
qu'on les traite par resctrl quand le matériel le permet, ou par l'affectation à des
nœuds séparés pour les charges sensibles.

## Sources

- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI, « Pressure interface » : lignes `some` et `full`, moyennes sur 10, 60 et 300 secondes, `total` en microsecondes, et `full` du CPU à zéro au niveau du système.
- #link https://docs.kernel.org/accounting/psi.html#cgroup2-interface — PSI, « Cgroup2 interface » : chaque cgroup a ses fichiers `cpu.pressure`, `memory.pressure` et `io.pressure`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#weights — Control Group v2, « Weights » : répartition au prorata des poids entre enfants actifs.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#io — « IO » : répartition par poids seulement avec iocost ou BFQ, limites absolues par blk-throttle.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#io-interface-files — « IO Interface Files » : `io.stat` et ses champs `rbytes`, `wbytes`, `rios`, `wios`.
- #link https://docs.kernel.org/filesystems/resctrl.html#user-interface-for-resource-control-feature-resctrl — resctrl : allocation du cache et de la bande passante mémoire par des fonctions matérielles comme Intel RDT, hors des cgroups.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html#IOAccounting= — systemd.resource-control(5), version 257, `IOAccounting=` : active la comptabilité des E/S pour l'unité.
