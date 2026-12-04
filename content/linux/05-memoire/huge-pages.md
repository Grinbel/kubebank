---
id: mem-huge-pages
titre: "Pages énormes et THP : quand les activer, quand les couper ?"
niveau: 4
tags: [memoire, thp, hugetlbfs, tlb]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que gagnent les pages de 2 Mio, moins de défauts de page et
moins de défauts de TLB, et ce qu'elles coûtent : mémoire gaspillée, compaction et pics de
latence. Il attend la différence entre hugetlbfs, réservé à l'avance, et THP, automatique,
et les trois modes de THP. Répondre « on active toujours, c'est plus rapide » ou « on coupe
toujours » sans condition est la réponse qui inquiète.

## Réponse en 30 secondes

Sur x86-64, une page normale fait 4 Kio ; une page énorme en fait 2 Mio et ne prend qu'une
entrée dans le TLB, le cache des traductions d'adresses, et qu'un défaut de page. Linux en
offre deux formes. hugetlbfs réserve un nombre fixe de pages énormes, que seuls les
programmes qui le demandent utilisent, et qui sont perdues pour le reste du système. THP,
transparent huge pages, les donne automatiquement à la mémoire anonyme, selon le mode :
`always`, `madvise` pour les seules zones qui le demandent, ou `never`. Le gain est réel pour
les gros tas parcourus en tous sens. Le coût est un gaspillage sur les zones peu remplies et
des pauses de compaction : `madvise` est le compromis prudent.

## Comprendre

Dans un clone de la VM de labo, Debian 13 livre THP en mode `always`, avec la défragmentation
réservée aux zones `madvise`. Un script Python projette 200 Mio anonymes et écrit dans chaque
page de 4 Kio ; on compte les défauts de page avec `perf stat`, puis on relit `smaps_rollup`.

```console
Anonymous:        207616 kB
AnonHugePages:    204800 kB
               944      page-faults
       0.029768962 seconds time elapsed
```

On repasse THP en mode `madvise`, sans toucher au script, et on recommence.

```console
Anonymous:        207624 kB
AnonHugePages:         0 kB
             52032      page-faults
       0.106163590 seconds time elapsed
```

En mode `always`, les 200 Mio sont couverts de pages de 2 Mio, `AnonHugePages` 204 800 kB,
et il suffit de 944 défauts de page, dont une centaine pour la zone elle-même : un par page
de 2 Mio. En mode `madvise`, le script n'ayant rien demandé, il reçoit des pages de 4 Kio et
paie environ 51 000 défauts de plus ; il met 106 ms au lieu de 30. Le gain vient des défauts de page
évités, et, pour un programme qui revient sans cesse sur ses données, des défauts de TLB
évités, puisque chaque entrée couvre 512 fois plus de mémoire.

```diagram
type: blocks
caption: THP couvre 2 Mio par entrée de table et par défaut de page ; hugetlbfs réserve ces pages à l'avance, au détriment du reste.
nodes:
  - {id: app, label: 200 Mio anonymes, sub: "écrits page par page", at: [1, 1], style: ext}
  - {id: thp, label: THP always, sub: "100 pages de 2 Mio", at: [2, 1], style: accent}
  - {id: f1, label: 944 défauts, sub: "30 ms", at: [3, 1]}
  - {id: std, label: THP madvise, sub: "51 200 pages de 4 Kio", at: [2, 2]}
  - {id: f2, label: 52 032 défauts, sub: "106 ms", at: [3, 2]}
  - {id: tlb, label: hugetlbfs, sub: "50 pages réservées, 100 Mio", at: [2, 3], style: muted}
  - {id: perdu, label: available − 97 Mio, sub: "même inutilisées", at: [3, 3]}
edges:
  - app -> thp
  - app -> std
  - thp -> f1
  - std -> f2
  - tlb -> perdu
```

Le prix de THP a deux formes, que la documentation du noyau décrit. La première est le
gaspillage : une zone dont on ne touche qu'un octet peut recevoir 2 Mio au lieu de 4 Kio.
D'où la recommandation, pour les systèmes où chaque octet compte, de n'activer THP que dans
les zones `madvise`. La seconde est la latence : en mode `defrag` à `always`, un programme qui
demande une page énorme attend la récupération et la compaction de la mémoire, ce qui peut
figer une requête. Le réglage par défaut de Debian, `defrag` à `madvise`, limite ce risque aux
programmes qui l'ont demandé ; les autres, faute de page énorme libre, repartent sur des
pages normales, ce que compte `thp_fault_fallback` dans `/proc/vmstat`. Il valait 593 dans un
clone qui venait de subir plusieurs OOM, donc une mémoire fragmentée, et 0 dans un clone neuf.

hugetlbfs est l'autre approche. Réserver 50 pages énormes fait baisser `available` de 97 Mio
aussitôt, même si aucun programme ne s'en sert : ces pages sont retirées de la mémoire
ordinaire et ne servent qu'aux programmes qui projettent un fichier hugetlbfs ou demandent
`MAP_HUGETLB`. C'est le choix des charges qui veulent une garantie, sans compaction au moment
de l'allocation, au prix d'une mémoire figée.

## Vérifie-le toi-même

Le mode THP et la réserve hugetlbfs sont globaux : fais-le dans une machine jetable. Crée le
script.

```bash
cat > /tmp/thp.py <<'EOF'
import mmap
taille = 200 * 2**20
m = mmap.mmap(-1, taille, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
for i in range(0, taille, 4096):
    m[i] = 1
for ligne in open("/proc/self/smaps_rollup"):
    if ligne.startswith(("Anonymous:", "AnonHugePages:")):
        print(ligne.strip())
EOF
```

- `mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS` : une zone anonyme privée, que THP peut couvrir.

Lis les réglages, puis prédis le nombre de défauts de page dans chaque mode.

```bash
cat /sys/kernel/mm/transparent_hugepage/enabled /sys/kernel/mm/transparent_hugepage/defrag; grep -i huge /proc/meminfo; sudo perf stat -e page-faults python3 /tmp/thp.py 2>&1 | grep -E "Anon|page-faults|elapsed"; echo madvise | sudo tee /sys/kernel/mm/transparent_hugepage/enabled; sudo perf stat -e page-faults python3 /tmp/thp.py 2>&1 | grep -E "Anon|page-faults|elapsed"; echo always | sudo tee /sys/kernel/mm/transparent_hugepage/enabled; grep -E "thp_fault_alloc|thp_fault_fallback |thp_collapse_alloc " /proc/vmstat
```

- `grep -i` : sans distinction de casse ; `grep -E` : expressions étendues, pour `|`.
- `perf stat -e page-faults` : compte les défauts de page de la commande.
- `sudo tee …/enabled` : écrit le mode THP, `always`, `madvise` ou `never`.

```console
[always] madvise never
always defer defer+madvise [madvise] never
AnonHugePages:         0 kB
ShmemHugePages:        0 kB
FileHugePages:         0 kB
HugePages_Total:       0
HugePages_Free:        0
HugePages_Rsvd:        0
HugePages_Surp:        0
Hugepagesize:       2048 kB
Hugetlb:               0 kB
[…]
thp_fault_alloc 854
thp_fault_fallback 593
thp_collapse_alloc 5
```

Le mode actif est entre crochets. Les mesures des deux modes sont celles de « Comprendre ».
Les compteurs `thp_*` cumulent depuis le démarrage : leurs valeurs dépendent de ce que la
machine a déjà fait.
Réserve ensuite des pages hugetlbfs et regarde ce qu'elles coûtent.

```bash
free -m | head -2; sudo sysctl vm.nr_hugepages=50; grep -E "^(HugePages_Total|HugePages_Free|Hugetlb|MemAvailable):" /proc/meminfo; free -m | head -2; sudo sysctl vm.nr_hugepages=0; free -m | head -2
```

- `sysctl vm.nr_hugepages=50` : réserve 50 pages énormes de 2 Mio dans le pool hugetlbfs.
- `free -m | head -2` : l'en-tête et la ligne de la RAM, en Mio.

```console
               total        used        free      shared  buff/cache   available
Mem:             967         224         778           0          69         743
vm.nr_hugepages = 50
MemAvailable:     662160 kB
HugePages_Total:      50
HugePages_Free:       50
Hugetlb:          102400 kB
               total        used        free      shared  buff/cache   available
Mem:             967         321         681           0          69         646
vm.nr_hugepages = 0
               total        used        free      shared  buff/cache   available
Mem:             967         233         769           0          69         734
```

Les 50 pages restent libres, `HugePages_Free` à 50, mais `available` a perdu 97 Mio ; il les
retrouve dès que la réserve est rendue.

## Idée reçue

« THP accélère tout, il faut le laisser en `always`. » Il accélère les programmes qui
remplissent de grandes zones et y reviennent souvent. Pour un programme qui réserve large et
touche peu, il gaspille de la mémoire, et avec la défragmentation en `always`, il peut
ajouter des pauses imprévisibles à l'allocation. Le bon réglage se décide charge par charge,
et `madvise` laisse chaque programme choisir.

## Relances probables

- **Comment un programme demande-t-il des pages énormes en mode `madvise` ?** Avec
  `madvise(addr, len, MADV_HUGEPAGE)` sur sa zone ; le noyau tente alors de la couvrir, et
  `khugepaged` peut fusionner plus tard des pages normales.
- **Comment voir qui utilise THP ?** `AnonHugePages` dans `/proc/meminfo` pour la machine,
  et dans `smaps_rollup` pour un processus.
- **Pourquoi la réserve hugetlbfs se fait-elle souvent au démarrage ?** Il faut 2 Mio de
  mémoire physique contiguë par page ; plus la machine tourne, plus la mémoire est
  fragmentée, et la réserve peut échouer en partie.

## Ce qui distingue une réponse senior

Un senior mesure avant de trancher : défauts de page, `AnonHugePages`, `thp_fault_fallback`
et latence de queue, avec THP en `always` puis en `madvise`. Il sépare les deux réglages,
`enabled` et `defrag`, parce que c'est souvent la défragmentation synchrone, pas THP lui-même,
qui crée les pics. Il sait que le mode `never` n'interdit pas tout, puisqu'un appel
`MADV_COLLAPSE` peut encore produire des pages énormes, et que hugetlbfs fige de la mémoire :
réserver 50 pages, c'est perdre 100 Mio pour tous les autres. Il fixe le choix dans la
configuration de démarrage, pas à la main sur une machine.

## Sources

- #link https://docs.kernel.org/admin-guide/mm/concepts.html#huge-pages — Concepts overview, « Huge Pages » : le TLB, les pages de 2 Mio et 1 Gio sur x86, hugetlbfs et THP.
- #link https://docs.kernel.org/admin-guide/mm/transhuge.html#global-thp-controls — Transparent Hugepage Support, contrôles globaux : modes `always`, `madvise`, `never` ; `defrag` `always`, `defer`, `defer+madvise`, `madvise` (défaut) et `never` ; `MADV_COLLAPSE` possible même en `never`.
- #link https://docs.kernel.org/admin-guide/mm/transhuge.html#objective — Transparent Hugepage Support, « Objective » : moins de défauts de page et de TLB, risque d'allouer 2 Mio pour un octet touché, recommandation de `madvise` pour les systèmes à mémoire comptée, rôle de `khugepaged`.
- #link https://docs.kernel.org/admin-guide/mm/transhuge.html#monitoring-usage — Transparent Hugepage Support, « Monitoring usage » : `AnonHugePages`, `thp_fault_alloc`, `thp_fault_fallback`.
- #link https://docs.kernel.org/admin-guide/mm/hugetlbpage.html — HugeTLB Pages : `vm.nr_hugepages`, `HugePages_Total`, `HugePages_Free`, `Hugetlb`, réserve plus fiable au démarrage à cause de la fragmentation.
- #link https://man7.org/linux/man-pages/man2/madvise.2.html#DESCRIPTION — madvise(2), `MADV_HUGEPAGE` : demande des pages énormes pour la zone.
