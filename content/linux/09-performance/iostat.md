---
id: perf-iostat
titre: "Dans `iostat -x`, quelles colonnes crois-tu, et pourquoi pas %util ?"
niveau: 2
tags: [iostat, disque, latence, sysstat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu juges un disque sur sa latence et sa file d'attente plutôt que
sur un pourcentage. Il attend `r_await`, `w_await` et `aqu-sz`, et que tu saches pourquoi
`%util` à 100 % ne prouve pas qu'un SSD, un NVMe ou un volume cloud est à bout. Conclure
« %util à 100, le disque est saturé, il faut un plus gros disque » sans regarder la
latence inquiète.

## Réponse en 30 secondes

Je lance `iostat -xz 1` et je lis d'abord le débit demandé, `r/s`, `w/s` et les kilo-octets
par seconde, puis la latence vue par le système, `r_await` et `w_await` en millisecondes,
file d'attente comprise, et enfin `aqu-sz`, le nombre moyen de requêtes en cours. Une
latence qui monte avec une file qui s'allonge, c'est un disque saturé. `%util` mesure
seulement la part du temps où au moins une requête était en cours. Pour un disque qui ne
sert qu'une requête à la fois, 100 % veut dire plein ; pour un SSD, un NVMe ou un disque
virtuel qui en servent plusieurs en parallèle, il peut encore absorber beaucoup plus.

## Comprendre

Dans un clone du labo, un seul `dd` écrit des blocs de 4 Kio en contournant le cache,
puis quatre `dd` font la même chose en parallèle. Voici une seconde de chaque relevé, en
ne gardant que les colonnes d'écriture.

```console
Device […]     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz […]  aqu-sz  %util
vda    […] 19797.00  79188.00     0.00   0.00    0.04     4.00 […]    0.84  76.40
```

```console
Device […]     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz […]  aqu-sz  %util
vda    […] 82968.00 331868.00     0.00   0.00    0.04     4.00 […]    2.97  72.80
```

Avec quatre écrivains, le disque sert quatre fois plus de requêtes, à latence égale, et
`%util` n'a pas bougé. Le chiffre ne pouvait donc pas dire, au premier relevé, qu'il
restait de la marge. La raison tient à sa définition : le noyau compte le temps pendant
lequel la file du périphérique n'est pas vide, sans savoir combien de requêtes le
périphérique traite en même temps. Le disque virtio de la VM, adossé au stockage et au
cache de l'hôte, en traite plusieurs à la fois, comme un SSD ou un volume cloud.

```diagram
type: blocks
caption: await mesure le temps d'une requête file comprise, aqu-sz le nombre de requêtes en vol ; %util dit seulement que la file n'a pas été vide.
nodes:
  - {id: app, label: "4 × dd", sub: "écritures 4 Kio directes", at: [1, 1], style: ext}
  - {id: q, label: couche bloc, sub: "aqu-sz 2,97", at: [2, 1], style: accent}
  - {id: dev, label: disque virtio vda, sub: "plusieurs requêtes à la fois", at: [3, 1]}
  - {id: host, label: stockage de l'hôte, sub: "fichier qcow2, cache", at: [4, 1], style: store}
  - {id: aw, label: "w_await 0,04 ms", sub: "attente + service", at: [2, 2], style: muted}
  - {id: ut, label: "%util 72,8", sub: "temps où la file n'est pas vide", at: [3, 2], style: muted}
edges:
  - app -> q: 82 968 w/s
  - q -> dev
  - dev -> host
  - q -- aw
  - dev -- ut
```

Les colonnes utiles se tiennent entre elles. `aqu-sz` vaut à peu près le nombre de
requêtes par seconde multiplié par leur durée, c'est la loi de Little : 82 968 fois
0,04 ms donne 3,3, proche des 2,97 mesurés. Quand un disque sature vraiment, `w/s` cesse
de croître alors que `aqu-sz` et `w_await` grimpent ensemble, parce que chaque requête de
plus attend dans la file au lieu d'être servie. C'est la signature à chercher.

`wareq-sz`, la taille moyenne d'une requête, explique le débit : 4 Kio par requête ici,
donc beaucoup d'opérations pour peu de méga-octets. Un volume cloud plafonne souvent en
opérations par seconde, les IOPS, et en débit séparément ; des petites requêtes atteignent
le premier plafond bien avant le second. `rrqm/s` et `wrqm/s` comptent les requêtes
voisines fusionnées par le noyau avant l'envoi.

L'option `-z` masque les périphériques sans activité, et la première série de chiffres,
comme pour vmstat, est une moyenne depuis le démarrage qu'il faut ignorer. Pour savoir
quel processus écrit, `iostat` ne suffit pas : `pidstat -d`, décrit dans [[perf-pidstat]],
répond par processus.

## Vérifie-le toi-même

Lance un seul écrivain direct dans un clone, puis observe le disque. Prédis `aqu-sz`
avec une seule tâche qui attend chaque écriture.

```bash
sudo systemd-run --unit lr09-dd1 dd if=/dev/zero of=/srv/lr09/f1 bs=4k count=1000000 oflag=direct
```

- `systemd-run --unit lr09-dd1` : lance `dd` dans une unité transitoire nommée.
- `bs=4k count=1000000` : un million de blocs de 4 Kio.
- `oflag=direct` : contourne le cache de pages, chaque bloc part au disque avant le suivant.

```bash
iostat -xz 1 3 vda
```

- `-xz` : `-x` donne les statistiques étendues, avec latences, taille de requête et file d'attente ;
  `-z` masque les périphériques restés inactifs pendant l'intervalle.
- `1 3` : un rapport par seconde, trois rapports.
- `vda` : limite l'affichage à ce disque.

```console
avg-cpu:  %user   %nice %system %iowait  %steal   %idle
           0.52    0.00    9.38   38.02    0.00   52.08

Device            r/s     rkB/s   rrqm/s  %rrqm r_await rareq-sz     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz […]  aqu-sz  %util
vda              0.00      0.00     0.00   0.00    0.00     0.00 19797.00  79188.00     0.00   0.00    0.04     4.00 […]    0.84  76.40
```

`aqu-sz` reste sous 1 parce que `dd` attend la fin de chaque écriture avant d'envoyer la
suivante. Relance avec quatre `dd` en parallèle, `lr09-dd1` à `lr09-dd4`, et compare :
`w/s` quadruple, `%util` ne bouge pas. Arrête les unités avec `sudo systemctl stop
lr09-dd1` et les suivantes, puis efface `/srv/lr09/f*`.

## Idée reçue

« `%util` à 100 %, le disque est saturé. » La page de manuel d'iostat le dit elle-même :
ce chiffre ne traduit la saturation que pour un périphérique qui sert ses requêtes une
par une. Un SSD, un NVMe, une grappe RAID ou un volume réseau en servent plusieurs à la
fois, et `%util` atteint 100 % bien avant leur limite. La saturation se lit à la latence
et à la file qui montent ensemble.

## Relances probables

- **Où est passée la colonne `svctm` ?** Sysstat l'a retirée en version 12.1.2, fin 2018, après avoir
  averti dans ses pages de manuel qu'elle n'était plus fiable : le temps de service ne
  se déduit pas des compteurs du noyau quand le disque traite plusieurs requêtes à la
  fois. Garde `await` et `aqu-sz`.
- **Quelle latence est normale ?** Elle dépend du support, du disque local au volume
  réseau. Compare-la à la latence habituelle de la même machine, relevée par `sar -d`
  quand tout allait bien, plutôt qu'à un seuil universel.
- **D'où iostat tire-t-il ses chiffres ?** De `/proc/diskstats`, des compteurs cumulés
  par disque, dont il fait la différence entre deux lectures. Le compteur du temps
  d'activité, qui donne `%util`, augmente tant qu'au moins une requête est en cours.

## Sources

- #link https://man7.org/linux/man-pages/man1/iostat.1.html#REPORTS — iostat(1) : définitions de r/s, w/s, wkB/s, r_await, w_await (file comprise), wareq-sz, aqu-sz, et de %util, qui ne reflète pas les limites d'un périphérique servant des requêtes en parallèle.
- #link https://docs.kernel.org/admin-guide/iostats.html — I/O statistics fields : les compteurs de /proc/diskstats ; le champ 10, temps passé à faire des E/S, augmente tant que le nombre d'E/S en cours n'est pas nul.
- #link https://github.com/sysstat/sysstat/blob/master/CHANGES — sysstat, CHANGES : « iostat/sar: Remove service time (svctm) metric », après les versions qui l'avaient déclarée non fiable.
