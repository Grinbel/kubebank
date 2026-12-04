---
id: mem-virtuelle
titre: "Qu'est-ce que la mémoire virtuelle, et pourquoi chaque processus croit-il avoir toute la mémoire ?"
niveau: 1
tags: [memoire, mmu, table-des-pages, maps]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une adresse vue par un programme n'est pas une adresse de la
RAM, et que tu peux dire qui fait la traduction et à quoi elle sert : isolation, partage,
allocation paresseuse. Répondre « c'est le swap » est la confusion qui inquiète, parce que
tout le reste du chapitre repose sur cette distinction.

## Réponse en 30 secondes

Chaque processus travaille avec des adresses virtuelles, dans un espace d'adressage qui lui
est propre. À chaque accès, le processeur traduit l'adresse virtuelle en adresse physique
grâce à la table des pages du processus, que le noyau tient à jour, par pages de 4 Kio sur
x86-64. Deux processus peuvent donc utiliser la même adresse sans se voir, ce qui les isole,
et le noyau peut faire pointer leurs pages vers le même cadre physique pour partager une
bibliothèque. Une adresse ne coûte de la RAM que lorsqu'une page physique lui est attachée,
souvent au premier accès. Le fichier `/proc/PID/maps` liste les régions de cet espace.

## Comprendre

Dans la VM de labo, un petit programme Python réserve un tampon, note son adresse, puis
appelle `fork()`, qui crée un processus enfant copie du parent. L'enfant écrit « enfant »
dans le tampon ; le parent attend sa fin puis relit le sien.

```console
enfant 1688 0x7fd07e03c620 b'enfant'
parent 1687 0x7fd07e03c620 b'parent'
```

Les deux processus affichent la même adresse, 0x7fd07e03c620, et pourtant deux contenus
différents. Cette adresse est virtuelle : elle n'a de sens que dans l'espace d'adressage du
processus qui l'utilise. Sur x86-64 avec quatre niveaux de tables, cet espace va de zéro à
environ 128 Tio pour la partie utilisateur, et la documentation du noyau le décrit comme
« différent pour chaque mm », c'est-à-dire pour chaque processus.

La traduction est faite par la MMU, la memory management unit, un circuit du processeur. Le
noyau découpe la mémoire physique en cadres, des pages physiques de 4 Kio, et décrit pour
chaque processus quelle page virtuelle correspond à quel cadre. Cette description est la
table des pages, organisée en plusieurs niveaux : les bits de poids fort de l'adresse
choisissent une entrée à chaque niveau, et les douze bits de poids faible donnent la position
dans la page. Comme parcourir ces niveaux coûte plusieurs accès mémoire, le processeur garde
les traductions récentes dans un cache, le TLB, translation lookaside buffer.

```diagram
type: blocks
caption: La même adresse virtuelle mène à deux cadres physiques distincts, parce que chaque processus a sa table des pages ; la bibliothèque, elle, est partagée.
nodes:
  - {id: p1, label: parent 1687, sub: "0x7fd07e03c620", at: [1, 1], style: ext}
  - {id: p2, label: enfant 1688, sub: "0x7fd07e03c620", at: [1, 3], style: ext}
  - {id: t1, label: table des pages, sub: "du parent", at: [2, 1]}
  - {id: t2, label: table des pages, sub: "de l'enfant", at: [2, 3], style: accent}
  - {id: f1, label: cadre physique, sub: "contient parent", at: [3, 1]}
  - {id: f2, label: cadre physique, sub: "contient enfant", at: [3, 3]}
  - {id: libc, label: libc.so.6, sub: "cache de pages, partagé", at: [3, 2], style: store}
  - {id: disque, label: fichier sur disque, sub: "relu si la page est jetée", at: [4, 2], style: muted}
edges:
  - p1 -> t1: MMU
  - p2 -> t2: MMU
  - t1 -> f1
  - t2 -> f2
  - t1 -> libc
  - t2 -> libc
  - libc --> disque
```

Cette indirection rend trois services. Elle isole, puisqu'un processus ne peut atteindre que
les cadres que sa table désigne. Elle partage, puisque le noyau fait pointer les tables de
cent processus vers les mêmes cadres de `libc.so.6`, chargés une seule fois dans le cache de
pages. Elle permet enfin la paresse : une région peut exister dans l'espace d'adressage sans
aucun cadre derrière, le cadre n'étant attaché qu'au premier accès. Après `fork()`, parent et
enfant partagent d'ailleurs leurs cadres en lecture seule, et le noyau ne copie une page que
lorsque l'un d'eux y écrit, ce que montre [[mem-defaut-page]].

Le swap est une autre affaire. Il sert seulement de lieu de rangement pour des pages anonymes
que le noyau retire de la RAM. La mémoire virtuelle existe sans swap, comme dans cette VM qui
n'en a pas.

## Vérifie-le toi-même

Crée le programme de l'expérience, puis lance-le. Prédis d'abord : l'adresse affichée
sera-t-elle la même dans les deux lignes ?

```bash
cat > /srv/lr05/virt.py <<'EOF'
import ctypes, os
buf = ctypes.create_string_buffer(b"parent", 16)
adr = hex(ctypes.addressof(buf))
pid = os.fork()
if pid == 0:
    buf.value = b"enfant"
    print("enfant", os.getpid(), adr, buf.value, flush=True)
    os._exit(0)
os.wait()
print("parent", os.getpid(), adr, buf.value, flush=True)
EOF
python3 /srv/lr05/virt.py
```

- `cat > fichier <<'EOF'` : écrit dans le fichier le texte placé entre les deux `EOF`.
- `ctypes.addressof(buf)` : donne l'adresse virtuelle du tampon dans le processus.
- `flush=True` : vide la sortie tout de suite, sinon l'enfant, qui quitte par `os._exit`,
  perdrait sa ligne.

La sortie est celle de la section précédente. Regarde ensuite la taille d'une page.

```bash
getconf PAGESIZE
```

- `getconf PAGESIZE` : affiche la taille d'une page mémoire, en octets.

```console
4096
```

Liste maintenant les régions de l'espace d'adressage d'un processus, ici `cat` lui-même.

```bash
cat /proc/self/maps
```

- `/proc/self` : désigne le processus qui lit le fichier, donc `cat`.

```console
562f36078000-562f3607a000 r--p 00000000 fe:01 611                        /usr/bin/cat
562f3607a000-562f36080000 r-xp 00002000 fe:01 611                        /usr/bin/cat
[…]
562f3b141000-562f3b162000 rw-p 00000000 00:00 0                          [heap]
[…]
7f02464bf000-7f02464e7000 r--p 00000000 fe:01 5188                       /usr/lib/x86_64-linux-gnu/libc.so.6
7f02464e7000-7f024664a000 r-xp 00028000 fe:01 5188                       /usr/lib/x86_64-linux-gnu/libc.so.6
[…]
7ffd27bd0000-7ffd27bf1000 rw-p 00000000 00:00 0                          [stack]
```

Chaque ligne est une région : début et fin, droits, `p` pour privée ou `s` pour partagée,
puis le fichier projeté. Le code du programme est en `r-xp`, le tas en `[heap]`, la pile en
`[stack]`. Une région sans fichier, avec l'inode 0, est de la mémoire anonyme. Lance deux
fois la même lecture pour voir où tombent le tas et la pile.

```bash
grep -E 'heap|stack' /proc/self/maps; grep -E 'heap|stack' /proc/self/maps
```

- `grep -E 'heap|stack'` : garde les lignes qui contiennent `heap` ou `stack`.

```console
55f3173ab000-55f3173ed000 rw-p 00000000 00:00 0                          [heap]
7ffc4f809000-7ffc4f82a000 rw-p 00000000 00:00 0                          [stack]
55c0209fa000-55c020a3c000 rw-p 00000000 00:00 0                          [heap]
7ffc96fa8000-7ffc96fc9000 rw-p 00000000 00:00 0                          [stack]
```

Les adresses changent d'un lancement à l'autre : c'est la randomisation de l'espace
d'adressage, `kernel.randomize_va_space`, qui vaut 2 sur la VM et place tas et pile au
hasard pour gêner les exploits.

## Idée reçue

« La mémoire virtuelle, c'est le swap. » Le swap n'est qu'un endroit où ranger des pages
anonymes chassées de la RAM. La mémoire virtuelle est la traduction d'adresses elle-même,
active sur toute machine dotée d'une MMU, avec ou sans swap. La VM de labo n'a aucun swap, et
chacun de ses processus a pourtant son propre espace d'adressage.

## Relances probables

- **Pourquoi la somme des tailles virtuelles dépasse-t-elle la RAM ?** Une région réservée
  ne consomme rien tant qu'aucune page n'y est attachée. La taille virtuelle compte les
  régions, la taille résidente compte les cadres réellement utilisés, voir [[mem-vsz-rss-pss]].
- **Que se passe-t-il quand on touche une page sans cadre ?** Le processeur lève un défaut
  de page, et le noyau attache un cadre ou envoie SIGSEGV si l'adresse n'appartient à
  aucune région, voir [[mem-defaut-page]].
- **À quoi sert le TLB ?** C'est le cache des traductions récentes. Les pages énormes de
  2 Mio couvrent plus de mémoire par entrée, donc moins de défauts de TLB, voir
  [[mem-huge-pages]].

## Sources

- #link https://docs.kernel.org/admin-guide/mm/concepts.html#virtual-memory-primer — Concepts overview, « Virtual Memory Primer » : traduction de chaque adresse virtuelle, cadres de pages, tables hiérarchiques indexées par les bits de l'adresse, décalage dans la page.
- #link https://docs.kernel.org/admin-guide/mm/concepts.html#huge-pages — Concepts overview, « Huge Pages » : le TLB, cache des traductions, et les pages de 2 Mio et 1 Gio sur x86.
- #link https://docs.kernel.org/arch/x86/x86_64/mm.html#complete-virtual-memory-map-with-4-level-page-tables — Memory Management, carte à quatre niveaux : environ 128 Tio d'espace utilisateur, « different per mm ».
- #link https://man7.org/linux/man-pages/man5/proc_pid_maps.5.html#DESCRIPTION — proc_pid_maps(5) : format d'une ligne de `/proc/PID/maps`, droits, `p` et `s`, inode 0 pour une région anonyme, `[heap]` et `[stack]`.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#NOTES — fork(2), section NOTES : fork() est implémenté avec des pages en copie sur écriture ; la description précise que parent et enfant ont des espaces mémoire séparés.
- #link https://docs.kernel.org/admin-guide/sysctl/kernel.html#randomize-va-space — Documentation for /proc/sys/kernel/, `randomize_va_space` : la valeur 2 randomise aussi le tas, en plus de la pile et des bibliothèques.
