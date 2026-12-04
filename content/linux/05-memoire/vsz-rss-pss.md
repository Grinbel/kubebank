---
id: mem-vsz-rss-pss
titre: "VSZ, RSS, PSS : quelle mémoire ce processus utilise-t-il vraiment ?"
niveau: 2
tags: [memoire, rss, pss, smaps]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais pourquoi la somme des RSS dépasse souvent la mémoire de la
machine, et quel chiffre donner quand on te demande ce que coûte un service. Il attend la
différence entre virtuel et résident, le double comptage des pages partagées, et PSS
comme réponse. Additionner les RSS de tous les workers d'un serveur pour dimensionner une
machine est l'erreur qui inquiète.

## Réponse en 30 secondes

VSZ, la taille virtuelle, compte toutes les régions de l'espace d'adressage, même celles
qu'aucune page physique ne soutient : elle ne dit presque rien de la consommation. RSS, la
taille résidente, compte les pages du processus présentes en RAM, mais une page partagée
entre dix processus apparaît en entier dans chacun des dix RSS. PSS, la taille
proportionnelle, divise chaque page partagée par le nombre de processus qui la projettent,
ce qui donne une somme juste. Pour la facture d'un service, je lis `smaps_rollup`, qui sépare
aussi l'anonyme, ce que seul le swap peut reprendre, du fichier, que le noyau peut relire.

## Comprendre

Dans la VM de labo, deux processus Python identiques projettent le même fichier de 200 Mio
en lecture et en lisent chaque page, puis remplissent chacun un tampon privé de 50 Mio.
Voici ce qu'affiche `ps`.

```console
    PID    VSZ   RSS COMMAND
   3236 270568 264644 python3
   3238 270568 264616 python3
```

Chacun semble occuper 258 Mio résidents, soit 517 Mio à eux deux. Pourtant le fichier
projeté n'est qu'une seule fois en RAM, dans le cache de pages : les deux tables des pages
pointent vers les mêmes cadres. Le fichier `/proc/PID/smaps_rollup`, qui additionne les
compteurs de toutes les régions du processus, le montre.

```console
== 3236
Rss:              264644 kB
Pss:              157721 kB
Pss_Anon:          54040 kB
Pss_File:         103681 kB
Shared_Clean:     210604 kB
Shared_Dirty:          0 kB
Private_Clean:         0 kB
Private_Dirty:     54040 kB
Anonymous:         54040 kB
```

`Shared_Clean` vaut 210 604 kB : ce sont les pages vues par plus d'un processus, surtout le
fichier, plus l'interpréteur Python et ses bibliothèques. `Private_Dirty` vaut 54 040 kB :
le tampon et le tas de Python, écrits par ce seul processus. PSS, proportional set size,
divise chaque page partagée par le nombre de processus qui la projettent. Le calcul
s'écrit 210 604 / 2 + 54 040, soit environ 159 000 kB, proche des 157 721 kB affichés ;
l'écart vient de bibliothèques partagées par plus de deux processus. La somme des deux PSS,
308 Mio, est la vraie consommation du couple.

```diagram
type: blocks
caption: Le fichier projeté n'existe qu'une fois en RAM ; RSS le compte en entier dans chaque processus, PSS le divise par deux.
nodes:
  - {id: p1, label: python3 3236, sub: "RSS 258 Mio, PSS 154 Mio", at: [1, 1], style: ext}
  - {id: p2, label: python3 3238, sub: "RSS 258 Mio, PSS 154 Mio", at: [1, 3], style: ext}
  - {id: a1, label: anonyme privé, sub: "53 Mio, à lui seul", at: [2, 1]}
  - {id: a2, label: anonyme privé, sub: "53 Mio, à lui seul", at: [2, 3]}
  - {id: f, label: pages partagées, sub: "206 Mio, une seule copie", at: [3, 2], style: accent}
edges:
  - p1 -> a1
  - p2 -> a2
  - p1 -> f: compté 1/2 dans PSS
  - p2 -> f: compté 1/2 dans PSS
```

La colonne VSZ, 270 568 kB, n'a ici rien d'alarmant, mais elle peut l'être ailleurs : un
programme Java ou Go réserve souvent des gigaoctets d'adresses qu'il ne touche jamais, ce
qui ne coûte rien, voir [[mem-overcommit]]. Seul ce qui est résident consomme des cadres.

La seconde lecture utile de `smaps_rollup` est la séparation entre `Pss_Anon` et
`Pss_File`. Les pages de fichier sont propres ici, donc jetables : sous pression, le noyau
les retire et les relira du disque. Les pages anonymes n'ont aucune copie ailleurs ; sans
swap, elles restent en RAM jusqu'à la fin du processus. Quand la mémoire d'un service monte,
c'est l'anonyme qui inquiète, voir [[mem-fuite-ou-cache]].

## Vérifie-le toi-même

Crée le fichier partagé et le programme qui le lit.

```bash
dd if=/dev/urandom of=/srv/lr05/partage bs=1M count=200 status=none
cat > /srv/lr05/lecteur.py <<'EOF'
import mmap, sys, time
f = open(sys.argv[1], "rb")
m = mmap.mmap(f.fileno(), 0, prot=mmap.PROT_READ)
total = 0
for i in range(0, len(m), 4096):
    total += m[i]
anon = bytearray(50 * 1024 * 1024)
for i in range(0, len(anon), 4096):
    anon[i] = 1
time.sleep(600)
EOF
```

- `bs=1M count=200` : 200 blocs de 1 Mio ; `status=none` : sans statistiques.
- `mmap.mmap(…, 0, prot=mmap.PROT_READ)` : projette tout le fichier en lecture seule.
- `bytearray(50 * 1024 * 1024)` : un tampon anonyme de 50 Mio, écrit page par page.

Lance deux lecteurs, puis compare leurs RSS. Prédis la somme des deux colonnes RSS, et la
somme des deux PSS.

```bash
sync; (python3 /srv/lr05/lecteur.py /srv/lr05/partage >/dev/null 2>&1 &); (python3 /srv/lr05/lecteur.py /srv/lr05/partage >/dev/null 2>&1 &); sleep 4
ps -o pid,vsz,rss,comm -C python3
```

- `sync` : écrit sur disque les pages sales du fichier tout juste créé, pour qu'elles
  apparaissent propres dans `smaps`.
- `( … &)` : lance le processus en arrière-plan dans un sous-shell, détaché du shell courant.
- `-o pid,vsz,rss,comm` : choisit les colonnes ; VSZ et RSS sont en Kio.
- `-C python3` : ne garde que les processus dont la commande est `python3`.

La sortie est celle de « Comprendre ». Lis ensuite le bilan de chacun.

```bash
for p in $(pgrep -f "^python3 /srv/lr05/lecteur"); do echo "== $p"; grep -E "^(Rss|Pss|Pss_Anon|Pss_File|Shared_Clean|Shared_Dirty|Private_Clean|Private_Dirty|Anonymous):" /proc/$p/smaps_rollup; done
```

- `pgrep -f` : cherche le motif dans la ligne de commande complète, pas seulement le nom.
- `grep -E` : expressions étendues, pour l'alternative `|` entre les noms de champs.
- `"^python3 /srv/lr05/lecteur"` : ancre le motif au début, pour ne pas attraper le shell
  qui contient ce texte dans sa propre commande.

```console
== 3238
Rss:              264616 kB
Pss:              157723 kB
Pss_Anon:          54036 kB
Pss_File:         103687 kB
Shared_Clean:     210580 kB
Shared_Dirty:          0 kB
Private_Clean:         0 kB
Private_Dirty:     54036 kB
Anonymous:         54036 kB
```

Le premier essai, lancé sans `sync`, montrait 106 496 kB en `Shared_Dirty` : les pages du
fichier tout juste écrit n'étaient pas encore sur disque, et `smaps` reprend l'état sale de
la page du cache. Arrête les lecteurs à la fin.

```bash
pkill -f "^python3 /srv/lr05/lecteur"
```

- `pkill -f` : envoie SIGTERM aux processus dont la ligne de commande correspond au motif.

## Idée reçue

« La somme des RSS donne la mémoire occupée par l'application. » Elle compte chaque page
partagée autant de fois qu'il y a de processus : bibliothèques, fichiers projetés, pages
héritées d'un `fork` et pas encore copiées. Pour un serveur à préfork de trente workers, la
somme des RSS peut dépasser plusieurs fois la RAM réelle. La somme des PSS, elle, retombe
sur le bon total.

## Relances probables

- **Quel chiffre l'OOM killer regarde-t-il ?** Le RSS, plus le swap et les tables des
  pages du processus, pas le PSS, voir [[mem-oom-killer]].
- **Et un conteneur ?** Le cgroup ne compte pas des RSS mais les pages qui lui sont
  facturées, cache de fichiers compris, voir [[mem-cache-cgroup]].
- **Pourquoi `smaps_rollup` plutôt que `smaps` ?** Il donne les mêmes champs additionnés
  sur toutes les régions, en une lecture moins coûteuse que de parcourir chaque région.

## Sources

- #link https://docs.kernel.org/filesystems/proc.html#process-specific-subdirectories — The /proc Filesystem, `smaps` et `smaps_rollup` : définition de PSS (une page partagée par deux processus compte pour moitié), pages partagées et privées, propres et sales, `Pss_Anon`, `Pss_File`, `Pss_Shmem`.
- #link https://man7.org/linux/man-pages/man5/proc_pid_smaps.5.html#DESCRIPTION — proc_pid_smaps(5) : les compteurs `Rss`, `Pss`, `Shared_Clean`, `Private_Dirty` de chaque région.
- #link https://man7.org/linux/man-pages/man1/ps.1.html#STANDARD_FORMAT_SPECIFIERS — ps(1), `vsz` et `rss` : taille virtuelle et taille résidente, en Kio.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#anonymous-memory — Concepts overview, « Anonymous Memory » : mémoire sans fichier derrière, renvoyée au swap si le noyau la reprend.
