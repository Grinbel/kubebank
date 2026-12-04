---
id: mem-overcommit
titre: "Pourquoi malloc réussit-il alors que la mémoire manque ?"
niveau: 3
tags: [memoire, overcommit, sysctl, commitlimit]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies le surengagement à la mémoire virtuelle, et que tu connais
les trois modes de `vm.overcommit_memory` avec leur conséquence : un échec immédiat et
propre, ou un OOM plus tard et brutal. Il attend `CommitLimit` et `Committed_AS`. Croire
que `malloc` renvoie NULL dès que la RAM est pleine est l'idée qui inquiète.

## Réponse en 30 secondes

Une allocation ne fait que réserver des adresses virtuelles ; la RAM n'est consommée qu'à
la première écriture dans chaque page. Linux peut donc promettre plus qu'il n'a : c'est le
surengagement, overcommit. Le réglage `vm.overcommit_memory` choisit la politique. À 0, la
valeur par défaut, le noyau refuse seulement une demande plus grande que la RAM et le swap
réunis. À 1, il accepte tout. À 2, il tient un compte, `Committed_AS`, et refuse toute
réservation qui dépasserait `CommitLimit`, le swap plus 50 % de la RAM par défaut. En mode
0 ou 1, la pénurie se découvre à l'écriture et se règle par l'OOM killer ; en mode 2,
`malloc` échoue tout de suite.

## Comprendre

Dans un clone de la VM de labo, 967 Mio de RAM et un swap de 512 Mio, un script Python
tente de réserver quatre zones anonymes sans les toucher, de 600 Mio à 100 000 Mio, sous
chacun des trois modes.

```console
== vm.overcommit_memory=0
CommitLimit:     1019728 kB
Committed_AS:     111976 kB
    600 Mio : réservé
   1200 Mio : réservé
   3000 Mio : refusé (Cannot allocate memory)
 100000 Mio : refusé (Cannot allocate memory)
== vm.overcommit_memory=1
[…]
    600 Mio : réservé
   1200 Mio : réservé
   3000 Mio : réservé
 100000 Mio : réservé
== vm.overcommit_memory=2
[…]
    600 Mio : réservé
   1200 Mio : refusé (Cannot allocate memory)
   3000 Mio : refusé (Cannot allocate memory)
 100000 Mio : refusé (Cannot allocate memory)
```

En mode 0, l'heuristique accepte 1 200 Mio, plus que la RAM, mais refuse 3 000 Mio. Le code
du noyau 6.12 fait un seul test : la demande dépasse-t-elle la RAM plus le swap, ici
environ 1 480 Mio ? En mode 1, même 100 Gio passent : aucune vérification. En mode 2, le
noyau compare la somme des réservations, `Committed_AS`, à `CommitLimit`. Celle-ci vaut le
swap, 524 284 kB, plus `overcommit_ratio`, 50 %, de la RAM, 495 444 kB : exactement les
1 019 728 kB affichés. Une demande de 1 200 Mio dépasse la limite et échoue avec ENOMEM.

```diagram
type: blocks
caption: Le surengagement déplace la pénurie dans le temps ; le mode 2 la fait échouer à la réservation, les modes 0 et 1 la laissent éclater à l'écriture.
nodes:
  - {id: app, label: mmap de 3000 Mio, sub: "rien n'est encore touché", at: [1, 1], style: ext}
  - {id: test, label: vm.overcommit_memory, sub: "contrôle à la réservation", at: [2, 1], style: accent}
  - {id: refus, label: ENOMEM immédiat, sub: "mode 2, au-delà de CommitLimit", at: [3, 1]}
  - {id: ok, label: réservation acceptée, sub: "mode 1, ou mode 0 raisonnable", at: [2, 2]}
  - {id: touch, label: écriture des pages, sub: "défauts de page, cadres attachés", at: [2, 3]}
  - {id: oom, label: OOM killer, sub: "SIGKILL, bien plus tard", at: [3, 3]}
edges:
  - app -> test
  - test -> refus: refuse
  - test -> ok: accepte
  - ok -> touch
  - touch => oom: RAM épuisée
```

Le surengagement existe parce que la mémoire virtuelle le rend gratuit. Un `fork` d'un
processus de 2 Gio réserve à nouveau 2 Gio en copie sur écriture, alors que l'enfant appelle
souvent `exec` aussitôt. Beaucoup de programmes réservent une grande zone pour la remplir
peu à peu, ou jamais. Les compter comme de la RAM consommée ferait échouer ces programmes
sans raison.

Le prix vient à l'écriture. Dans le même clone, swap désactivé et mode 1, un processus
réserve 3 000 Mio, réussit, puis touche ses pages une à une. Au-delà de 800 Mio, la RAM est
épuisée et l'OOM killer le tue.

```console
3000 Mio réservés
0 Mio touchés
[…]
800 Mio touchés
bash: line 1:  1127 Killed                  python3 /tmp/touche.py 3000
code de sortie : 137
```

Le mode 2 est donc le choix des systèmes qui préfèrent une erreur d'allocation, que le
programme peut traiter, à une mort par SIGKILL. Il demande de dimensionner
`overcommit_ratio` ou du swap, sinon les programmes qui réservent large échouent alors que
la RAM est presque vide, comme la demande de 1 200 Mio ci-dessus.

## Vérifie-le toi-même

Ce réglage est global : fais-le dans une machine jetable. Crée le script de réservation.

```bash
cat > /tmp/reserve.py <<'EOF'
import mmap, sys
for arg in sys.argv[1:]:
    taille = int(arg) * 2**20
    try:
        m = mmap.mmap(-1, taille, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
        print(f"{arg:>7} Mio : réservé")
        m.close()
    except OSError as e:
        print(f"{arg:>7} Mio : refusé ({e.strerror})")
EOF
```

- `mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS` : une zone anonyme privée et inscriptible, que le
  noyau compte dans `Committed_AS`.

Prédis, pour chaque mode, quelles tailles passeront, puis lance la boucle.

```bash
for mode in 0 1 2; do sudo sysctl -q vm.overcommit_memory=$mode; echo "== vm.overcommit_memory=$mode"; grep -E "^(CommitLimit|Committed_AS):" /proc/meminfo; python3 /tmp/reserve.py 600 1200 3000 100000; done; sudo sysctl vm.overcommit_memory=0; sudo sysctl vm.overcommit_ratio
```

- `sysctl -q vm.overcommit_memory=$mode` : change le mode, sans afficher la nouvelle valeur.
- `grep -E` : expressions étendues, pour l'alternative entre les deux champs.
- `sysctl vm.overcommit_ratio` : affiche le pourcentage de RAM compté dans `CommitLimit`.

La boucle donne la sortie de « Comprendre », suivie de ces lignes.

```console
vm.overcommit_memory = 0
vm.overcommit_ratio = 50
```

Chaque refus laisse une trace dans le journal du noyau.

```bash
sudo journalctl -k -b --no-pager -o short-iso | grep vm_enough | tail -3
```

- `-k` : messages du noyau ; `-b` : du démarrage en cours.
- `--no-pager` : sans pager ; `-o short-iso` : horodatage au format ISO.
- `tail -3` : les trois dernières lignes.

```console
2026-12-04T09:01:45+00:00 labo kernel: __vm_enough_memory: pid: 1078, comm: python3, bytes: 1258291200 not enough memory for the allocation
2026-12-04T09:01:45+00:00 labo kernel: __vm_enough_memory: pid: 1078, comm: python3, bytes: 3145728000 not enough memory for the allocation
2026-12-04T09:01:45+00:00 labo kernel: __vm_enough_memory: pid: 1078, comm: python3, bytes: 104857600000 not enough memory for the allocation
```

Passe enfin à l'OOM différé, avec un script qui touche ses pages et dit où il en est.

```bash
cat > /tmp/touche.py <<'EOF'
import mmap, sys
taille = int(sys.argv[1]) * 2**20
m = mmap.mmap(-1, taille, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
print(f"{sys.argv[1]} Mio réservés", flush=True)
for i in range(0, taille, 4096):
    m[i] = 1
    if i % (100 * 2**20) == 0:
        print(f"{i // 2**20} Mio touchés", flush=True)
print("fini", flush=True)
EOF
sudo swapoff /swapfile; sudo sysctl vm.overcommit_memory=1; python3 /tmp/touche.py 3000; echo "code de sortie : $?"; sudo sysctl vm.overcommit_memory=0
```

- `swapoff` : désactive le swap, pour que la pénurie arrive vite.
- `$?` : le code de retour ; 137 vaut 128 plus 9, le numéro de SIGKILL.

La sortie est la seconde de « Comprendre ».

## Idée reçue

« Avec `vm.overcommit_memory=2`, il n'y a plus jamais d'OOM. » Le mode 2 rend les
réservations honnêtes, mais `CommitLimit` peut dépasser la RAM si le ratio est élevé ou le
swap grand, et le noyau peut alors manquer de pages réelles. Surtout, un
cgroup a sa propre limite : un conteneur qui atteint son `memory.max` déclenche un OOM local
quel que soit le mode, voir [[mem-oom-cgroup]].

## Relances probables

- **Pourquoi un `fork` peut-il échouer en mode 2 ?** Le noyau compte les projections privées
  inscriptibles une fois par processus, et il vérifie le compte au `fork`. Un processus de
  2 Gio qui se duplique réserve donc 2 Gio de plus, même si la copie sur écriture n'en
  coûtera presque rien.
- **Que regarder pour savoir si une machine surengage beaucoup ?** Le rapport entre
  `Committed_AS` et la RAM plus le swap, dans `/proc/meminfo`. Au-delà de 1, une partie des
  promesses ne pourra pas être tenue si tout le monde écrit.
- **Le mode 0 protège-t-il d'un programme qui réserve en petits morceaux ?** Non :
  l'heuristique ne juge qu'une demande à la fois, et mille réservations de 1 Gio passent une
  par une, voir [[mem-oom-killer]] pour la suite.

## Sources

- #link https://docs.kernel.org/mm/overcommit-accounting.html#how-it-works — Overcommit Accounting, « How It Works » et « Status » : une projection privée inscriptible coûte sa taille par instance, et le compte est vérifié au fork.
- #link https://docs.kernel.org/mm/overcommit-accounting.html#overcommit-accounting — Overcommit Accounting : les trois modes, 0 heuristique par défaut, 1 toujours, 2 jamais au-delà du swap plus un pourcentage de RAM, 50 % par défaut ; `CommitLimit` et `Committed_AS` dans `/proc/meminfo`.
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#overcommit-memory — Documentation for /proc/sys/vm/, `overcommit_memory` : valeur par défaut 0 ; les programmes qui réservent beaucoup « au cas où ».
- #link https://docs.kernel.org/admin-guide/sysctl/vm.html#overcommit-ratio — Documentation for /proc/sys/vm/, `overcommit_ratio` : pourcentage de RAM ajouté au swap en mode 2.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/tree/mm/util.c?h=linux-6.12.y — Code du noyau 6.12, mm/util.c, `__vm_enough_memory` : en mode 0, refus d'une demande supérieure à la RAM plus le swap ; en mode 2, comparaison à la limite ; message « not enough memory for the allocation ».
- #link https://man7.org/linux/man-pages/man5/proc_meminfo.5.html#DESCRIPTION — proc_meminfo(5) : `CommitLimit` et `Committed_AS`.
- #link https://man7.org/linux/man-pages/man2/fork.2.html#NOTES — fork(2), NOTES : copie sur écriture.
