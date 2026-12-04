---
id: mem-fuite-ou-cache
titre: "La mémoire d'un service monte sans fin : fuite, cache applicatif ou allocateur ?"
niveau: 4
tags: [memoire, fuite, cgroup, malloc]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury te donne un graphe qui monte et regarde ta méthode. Il attend que tu sépares d'abord
la mémoire anonyme du cache de fichiers, avec `memory.stat` du cgroup et `smaps_rollup` du
processus, puis que tu distingues une vraie fuite d'un cache applicatif, d'un allocateur qui
ne rend pas la mémoire ou d'un ramasse-miettes paresseux. Conclure « fuite » sur la seule
foi d'un `memory.current` qui grimpe est la réponse qui inquiète.

## Réponse en 30 secondes

Je commence par séparer anonyme et fichier dans le `memory.stat` du cgroup du service. Si
c'est `file` qui monte, c'est le cache de pages des fichiers lus : le noyau le reprendra à
la limite, ce n'est pas une fuite. Si c'est `anon`, la mémoire est tenue par le processus.
Reste à savoir pourquoi : une vraie fuite, des objets gardés par erreur, monte sans palier
même après retour au calme. Un cache applicatif plafonne. L'allocateur, glibc avec ses
arènes, ou le ramasse-miettes d'un langage peuvent garder de la mémoire libérée sans la
rendre au noyau. Je mesure après une période calme, et je force si besoin une récupération
avec `memory.reclaim` pour voir ce qui part.

## Comprendre

Dans la VM de labo, deux services systemd transitoires tournent avec une limite de 400 Mio
chacun. `lr05-fuite` garde en mémoire un tampon de 5 Mio de plus toutes les demi-secondes ;
`lr05-cache` lit 800 Mio de fichiers et ne garde rien. Après 20 secondes, `systemctl status`
les montre presque pareils.

```console
● lr05-fuite.service - [systemd-run] /usr/bin/python3 /srv/lr05/fuite.py
     Memory: 153.2M (max: 400M, swap max: 0B, available: 246.7M, peak: 153.5M)
● lr05-cache.service - [systemd-run] /usr/bin/python3 /srv/lr05/litfichiers.py
     Memory: 399.9M (max: 400M, swap max: 0B, available: 76K, peak: 400M)
```

Le service qui ne garde rien paraît le pire : 399,9 Mio, 76 Kio disponibles avant la
limite. Le `memory.stat` de chaque cgroup remet les choses à l'endroit.

```console
== lr05-fuite
160706560
anon 160288768
file 0
inactive_file 0
active_file 4096
== lr05-cache
419352576
anon 8097792
file 409206784
inactive_file 409206784
active_file 4096
```

`lr05-fuite` est presque tout en `anon`, 153 Mio, de la mémoire que seul le processus peut
rendre. `lr05-cache` a 8 Mio d'anonyme et 390 Mio de `file`, tout en liste inactive : le cache
des fichiers lus, que le noyau jette chaque fois que la limite est touchée. Le RSS des
processus confirme : celui de `lr05-cache` ne fait que 13 916 kB, car le cache de pages lu
avec `read()` n'apparaît dans aucun RSS.

```diagram
type: blocks
caption: Même allure de graphe, deux causes ; le cache se jette à la demande, l'anonyme ne part qu'avec le processus.
nodes:
  - {id: f, label: lr05-fuite, sub: "memory.current 153 Mio", at: [1, 1], style: accent}
  - {id: fa, label: anon 153 Mio, sub: "tampons gardés", at: [1, 2]}
  - {id: fr, label: memory.reclaim, sub: "ne rend pas la main", at: [1, 3], style: muted}
  - {id: c, label: lr05-cache, sub: "memory.current 400 Mio", at: [3, 1]}
  - {id: cf, label: file 390 Mio, sub: "cache, inactive_file", at: [3, 2]}
  - {id: cr, label: memory.reclaim, sub: "file tombe à 88 Mio", at: [3, 3]}
edges:
  - f -> fa
  - fa --> fr: rien à jeter
  - c -> cf
  - cf -> cr: jeté
```

Pour le prouver, on demande au noyau de récupérer 300 Mio dans chaque cgroup, en écrivant
dans `memory.reclaim`. Pour `lr05-cache`, l'écriture rend la main avec succès, et `file`
tombe de 390 à 88 Mio. Pour `lr05-fuite`, sans swap, il n'y a rien à jeter : l'écriture n'a
pas rendu la main en deux minutes et a dû être interrompue, et `anon` n'a pas bougé. La
documentation annonce une erreur EAGAIN quand la récupération est incomplète ; sur cette VM,
elle ne revient pas, ce qui est en soi un signal.

Une hausse d'`anon` n'est pas toujours une fuite. Un cache applicatif, un pool de connexions
ou un tampon d'agrégation montent puis plafonnent ; la courbe se lit sur des heures, pas des
minutes. L'allocateur peut aussi garder ce que le programme a libéré : glibc ne rend le haut
du tas au noyau qu'au-delà de `M_TRIM_THRESHOLD`, 128 Kio par défaut, et crée des arènes
supplémentaires pour les programmes multithreadés, chacune gardant ses blocs libres.
`malloc_trim()` force la restitution. Un langage à ramasse-miettes, enfin, garde souvent un
tas plus grand que ses objets vivants. Le bon moment pour mesurer est donc après un retour
au calme : si `anon` redescend, ce n'était pas une fuite.

## Vérifie-le toi-même

Crée les deux programmes : l'un garde ses tampons, l'autre lit des fichiers sans rien
garder.

```bash
cat > /srv/lr05/fuite.py <<'EOF'
import time
garde = []
for i in range(30):
    b = bytearray(5 * 1024 * 1024)
    for j in range(0, len(b), 4096):
        b[j] = 1
    garde.append(b)
    time.sleep(0.5)
time.sleep(600)
EOF
cat > /srv/lr05/litfichiers.py <<'EOF'
import time
for nom in ["/srv/lr05/gros", "/srv/lr05/partage"]:
    with open(nom, "rb") as f:
        while f.read(5 * 1024 * 1024):
            time.sleep(0.05)
time.sleep(600)
EOF
```

- `garde.append(b)` : garde une référence au tampon, qui ne sera donc jamais libéré.
- `f.read(5 * 1024 * 1024)` : lit 5 Mio et les jette aussitôt ; seul le cache de pages reste.

Lance les deux services après avoir retiré les fichiers du cache, avec `oublie.py` de
[[mem-defaut-page]]. Prédis lequel affichera la plus grosse mémoire.

```bash
cd /srv/lr05; python3 oublie.py gros; python3 oublie.py partage; sudo systemd-run --unit lr05-fuite -p MemoryMax=400M -p MemorySwapMax=0 python3 /srv/lr05/fuite.py; sudo systemd-run --unit lr05-cache -p MemoryMax=400M -p MemorySwapMax=0 python3 /srv/lr05/litfichiers.py; sleep 20; for u in lr05-fuite lr05-cache; do echo "== $u"; d=/sys/fs/cgroup/system.slice/$u.service; cat $d/memory.current; grep -E "^(anon|file|active_file|inactive_file) " $d/memory.stat; done; systemctl status lr05-fuite lr05-cache --no-pager | grep -E "●|Memory"
```

- `systemd-run --unit lr05-fuite` : lance le programme comme service transitoire, dans son
  propre cgroup.
- `-p MemoryMax=400M -p MemorySwapMax=0` : limite du cgroup, sans swap.
- `grep -E` : expressions étendues, pour l'alternative entre les champs.
- `--no-pager` : sans pager.

```console
Running as unit: lr05-fuite.service; invocation ID: 6f545620de9a4b05a5e15c9bd9274c2b
Running as unit: lr05-cache.service; invocation ID: 7523636d4fd34e7e92bb4cd3dcd0fb5c
[…]
```

La suite est celle de « Comprendre ». Lis ensuite le bilan des processus eux-mêmes, puis
demande 300 Mio de récupération à chaque cgroup.

```bash
for u in lr05-fuite lr05-cache; do p=$(systemctl show -p MainPID --value $u); echo "== $u $p"; sudo grep -E "^(Rss|Anonymous|Pss_File):" /proc/$p/smaps_rollup; done; for u in lr05-fuite lr05-cache; do d=/sys/fs/cgroup/system.slice/$u.service; echo "== $u"; echo 300M | sudo tee $d/memory.reclaim >/dev/null; echo "reclaim rc=$?"; cat $d/memory.current; grep -E "^(anon|file) " $d/memory.stat; done
```

- `systemctl show -p MainPID --value` : le PID principal du service, seul.
- `sudo tee …/memory.reclaim` : écrit la quantité à récupérer dans le fichier du cgroup,
  qui appartient à root.

```console
== lr05-fuite 11717
Rss:              163372 kB
Pss_File:           1312 kB
Anonymous:        157136 kB
== lr05-cache 11721
Rss:               13916 kB
Pss_File:           1303 kB
Anonymous:          7908 kB
== lr05-fuite
reclaim rc=143
Terminated
161308672
anon 160903168
file 0
== lr05-cache
reclaim rc=0
102682624
anon 8097792
file 92536832
```

Pour `lr05-fuite`, `tee` tournait encore après deux minutes ; il a été tué par SIGTERM depuis
un autre terminal, d'où le code 143. Arrête les services à la fin.

```bash
sudo systemctl stop lr05-fuite lr05-cache; sudo systemctl reset-failed "lr05-*"
```

- `reset-failed` : efface l'état d'échec des unités désignées.

## Idée reçue

« La mémoire du conteneur monte, il y a une fuite. » Dans l'exemple, le service le plus
haut, collé à sa limite, ne garde pas un seul octet : c'est le cache de ses lectures. Avant
de chercher une fuite, on lit `anon` et `file` ; et même une hausse d'`anon` peut venir d'un
cache applicatif ou d'un allocateur, ce qui se tranche après un retour au calme.

## Relances probables

- **Comment trouver ce qui fuit dans le code ?** Une fois l'anonyme mis en cause, on passe aux
  outils du langage : profileur de tas, compteurs d'objets. Côté système, comparer deux
  `smaps` à quelques minutes d'écart montre quelle région grandit, le tas ou une projection
  anonyme.
- **Pourquoi limiter le nombre d'arènes de glibc ?** Chaque arène garde ses propres blocs
  libres ; beaucoup de threads créent beaucoup d'arènes. `MALLOC_ARENA_MAX` borne leur nombre,
  au prix de plus de contention entre threads.
- **Que se passe-t-il quand la fuite atteint la limite ?** L'OOM du cgroup tue le processus,
  et systemd marque l'unité `oom-kill`, voir [[mem-oom-cgroup]] et [[mem-incident-oom]].

## Ce qui distingue une réponse senior

Un senior ne regarde jamais un seul chiffre. Il lit `anon` et `file` dans `memory.stat`,
puis la tendance d'`anon` sur une période calme, et il sait que le RSS d'un processus ignore
le cache de pages lu par `read()`, alors que le cgroup le facture. Il connaît les trois
coupables non fuyards : cache applicatif, allocateur, ramasse-miettes, et il a un test pour
chacun : plafond, `malloc_trim()` ou `MALLOC_ARENA_MAX`, cycle de collecte forcé. Il évite
aussi les remèdes qui masquent : relever la limite d'un service qui fuit ne fait que retarder
l'OOM, et un redémarrage régulier se documente comme une dette, pas comme une solution.

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.stat` (`anon`, `file`, listes actives et inactives) et `memory.reclaim` (récupération déclenchée dans le cgroup, EAGAIN annoncé si elle est incomplète).
- #link https://docs.kernel.org/filesystems/proc.html#process-specific-subdirectories — The /proc Filesystem, `smaps_rollup` : `Rss`, `Anonymous`, `Pss_File` d'un processus.
- #link https://man7.org/linux/man-pages/man3/mallopt.3.html#DESCRIPTION — mallopt(3) : `M_ARENA_MAX` et les arènes de glibc, `M_TRIM_THRESHOLD` à 128 Kio par défaut, variable `MALLOC_ARENA_MAX`.
- #link https://man7.org/linux/man-pages/man3/malloc_trim.3.html#DESCRIPTION — malloc_trim(3) : rend au système la mémoire libre du tas.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html#MemoryMax=bytes — systemd.resource-control(5), `MemoryMax=` : limite du cgroup de l'unité.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#anonymous-memory — Concepts overview, « Anonymous Memory » : sans fichier derrière, elle ne peut être reprise que par le swap.
