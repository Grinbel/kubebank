---
id: blk-ordonnanceur
titre: "Ordonnanceur d'E/S : none, mq-deadline ou bfq, et pourquoi none sur un disque NVMe ?"
niveau: 3
tags: [ordonnanceur, blk-mq, nvme, sysfs]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où se règle l'ordonnanceur d'E/S, ce que fait chacun, et surtout
pourquoi le noyau n'en met souvent aucun. La réponse attendue passe par blk-mq, les files
multiples, et le fait qu'un disque rapide et parallèle trie mieux que le noyau. Recommander
de « mettre deadline partout » comme sur les anciens disques mécaniques est la réponse qui
inquiète.

## Réponse en 30 secondes

L'ordonnanceur d'E/S réordonne et regroupe les requêtes d'un disque avant de les envoyer au
pilote. Il se lit et se change dans `/sys/block/<disque>/queue/scheduler`, le choix actif
étant entre crochets. `none` les passe sans tri, `mq-deadline` donne une échéance à chaque
requête pour qu'aucune lecture n'attende trop, `bfq` partage la bande passante entre
processus, au prix de plus de calcul. Depuis blk-mq, la couche bloc à files multiples, le
noyau choisit `mq-deadline` seulement pour un disque à une seule file matérielle, et `none`
dès qu'il y en a plusieurs, comme sur NVMe : le disque traite en parallèle et trie mieux
que le noyau.

## Comprendre

Sur la VM de labo, le disque virtio n'a pas d'ordonnanceur, et c'est le seul choix proposé.

```console
[none] 
```

La raison se lit dans `/sys/block/vda/mq` : deux répertoires, `0` et `1`, soit deux files
matérielles, une par processeur virtuel. blk-mq, pour multi-queue block layer, est la couche
bloc du noyau depuis que les SSD ont déplacé le goulot. Chaque processeur dépose ses requêtes
dans sa propre file logicielle, sans verrou partagé, et ces files se vident dans les files
matérielles que le pilote expose. Un ordonnanceur ne trie qu'à l'intérieur d'une file : il
ne peut pas fusionner des requêtes venues de files différentes.

```diagram
type: blocks
caption: blk-mq donne une file logicielle par processeur ; l'ordonnanceur, quand il existe, s'intercale avant les files matérielles du pilote.
nodes:
  - {id: c0, label: file logicielle, sub: "CPU 0", at: [1, 1]}
  - {id: c1, label: file logicielle, sub: "CPU 1", at: [1, 2]}
  - {id: sch, label: ordonnanceur, sub: "none ici", at: [2, 1], style: accent}
  - {id: h0, label: file matérielle 0, sub: "mq/0", at: [3, 1]}
  - {id: h1, label: file matérielle 1, sub: "mq/1", at: [3, 2]}
  - {id: d, label: disque virtio, sub: "vda", at: [4, 1], style: store}
edges:
  - c0 -> sch
  - c1 -> sch
  - sch -> h0
  - sch -> h1
  - h0 -> d
  - h1 -> d
```

Le noyau 6.12 choisit l'ordonnanceur par défaut avec une règle courte, écrite dans son code :
`mq-deadline` pour un périphérique à une seule file matérielle, `none` s'il en a plusieurs
ou si `mq-deadline` n'est pas disponible. Le noyau cloud de Debian compile les trois
ordonnanceurs en modules, `mq-deadline`, `kyber` et `bfq`, et aucun n'est chargé au
démarrage. Même le lecteur de CD virtuel, qui n'a qu'une file, reste donc à `none`.

Pourquoi ne rien trier sur un disque NVMe ? Les ordonnanceurs classiques ont été conçus pour
le disque mécanique, où déplacer la tête coûte des millisecondes : trier par secteur
rapportait gros. Un SSD NVMe n'a pas de tête, accepte des dizaines de requêtes à la fois et
les réordonne lui-même. Trier dans le noyau ajoute alors du temps processeur et des verrous
sans rien gagner. Un volume cloud est dans le même cas : le vrai disque est loin, derrière
le réseau du fournisseur.

Les deux autres choix gardent un usage. `mq-deadline` attribue à chaque requête une
échéance, 500 ms pour une lecture et 5 000 ms pour une écriture dans la VM, et sert d'abord
les requêtes en retard ; il évite qu'un flot d'écritures affame les lectures sur un disque
lent. `bfq` répartit la bande passante entre processus et cgroups, utile sur un poste de
travail ou un disque partagé ; sa documentation mesure 1,9 µs de traitement par requête
contre 0,7 µs pour `mq-deadline`, ce qui plafonne les IOPS sur un disque très rapide.

## Vérifie-le toi-même

Commence par lire l'état, ce qui se fait sans risque dans la VM de référence.

```bash
cat /sys/block/vda/queue/scheduler
ls /sys/block/vda/mq
lsmod | grep -E "deadline|bfq" || echo "(aucun module)"
```

- `queue/scheduler` : les ordonnanceurs disponibles, l'actif entre crochets.
- `mq` : un sous-répertoire par file matérielle.
- `lsmod` : liste les modules chargés ; `grep -E "deadline|bfq"` garde ceux des
  ordonnanceurs ; `|| echo` affiche un message si rien ne correspond.

```console
[none] 
0
1
(aucun module)
```

Passe ensuite dans ton clone jetable, parce que charger un module touche tout le noyau.
Prédis ce que fera l'écriture d'un nom d'ordonnanceur absent de la liste.

```bash
echo mq-deadline | sudo tee /sys/block/vda/queue/scheduler
cat /sys/block/vda/queue/scheduler
lsmod | grep -E "deadline|bfq"
cat /sys/block/vda/queue/iosched/read_expire /sys/block/vda/queue/iosched/write_expire
```

- `echo mq-deadline | sudo tee …` : écrit le nom dans le fichier en root ; `tee` recopie ce
  qu'il écrit à l'écran.
- `iosched/read_expire`, `iosched/write_expire` : les échéances de `mq-deadline`, en
  millisecondes.

```console
mq-deadline
none [mq-deadline] 
mq_deadline            36864  1
500
5000
```

Le noyau a chargé le module tout seul : écrire un nom dans ce fichier tente de charger
l'ordonnanceur correspondant. Essaie `bfq`, puis remets `none`.

```bash
echo bfq | sudo tee /sys/block/vda/queue/scheduler
cat /sys/block/vda/queue/scheduler
echo none | sudo tee /sys/block/vda/queue/scheduler
cat /sys/block/vda/queue/scheduler
```

- `bfq` : charge et active l'ordonnanceur BFQ.
- `none` : retire l'ordonnanceur ; les modules chargés restent proposés.

```console
bfq
none mq-deadline [bfq] 
none
[none] mq-deadline bfq 
```

Le réglage ne survit pas au
redémarrage ; pour le rendre durable, on écrit une règle udev qui l'applique à chaque
apparition du disque.

## Idée reçue

« `none` veut dire que les requêtes partent dans le désordre et que les performances sont
mauvaises. » `none` laisse quand même la couche bloc fusionner les requêtes de secteurs
voisins dans la file logicielle ; il renonce seulement au tri. Sur un périphérique qui réordonne lui-même, c'est le
choix le plus rapide, et le noyau le prend par défaut.

## Relances probables

- **Le drapeau `rotational` vaut 1 sur la VM : le disque est-il mécanique ?** Non, le
  disque est un fichier sur l'hôte ; ce drapeau est une déclaration du pilote, pas une
  mesure, comme le note [[blk-peripheriques]].
- **Quand choisirais-tu `bfq` ?** Pour protéger la réactivité d'un poste ou séparer des
  cgroups sur un disque lent à une file ; sur un serveur NVMe à fort débit, son coût
  processeur dépasse le gain.
- **L'ordonnanceur explique-t-il un disque lent en production ?** Rarement. La file
  d'attente et la latence se lisent d'abord dans `iostat`, la démarche de [[blk-disque-lent]].

## Sources

- #link https://docs.kernel.org/block/blk-mq.html#introduction — blk-mq : files multiples par processeur créées pour les SSD et NVMe, sans verrou unique.
- #link https://docs.kernel.org/block/blk-mq.html#io-schedulers — blk-mq, IO Schedulers : ordonnanceurs choisis par sysfs, tri seulement à l'intérieur d'une même file, `none` sans réordonnancement.
- #link https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/block/elevator.c?h=v6.12 — code du noyau 6.12, `elevator_get_default()` : `mq-deadline` pour une seule file matérielle, `none` sinon ou si `mq-deadline` est absent ; `request_module()` à l'écriture dans `scheduler`.
- #link https://docs.kernel.org/admin-guide/abi-stable.html#abi-sys-block-disk-queue-scheduler — ABI stable, `/sys/block/<disk>/queue/scheduler` : l'actif entre crochets, et l'écriture d'un nom tente de charger le module.
- #link https://docs.kernel.org/block/switching-sched.html#switching-scheduler — Switching Scheduler : choix entre `mq-deadline`, `none`, `bfq` et `kyber` à chaud, réglages dans `queue/iosched`.
- #link https://docs.kernel.org/block/deadline-iosched.html#deadline-io-scheduler-tunables — Deadline IO scheduler tunables : `read_expire` et `write_expire` en millisecondes, échéance donnée à chaque requête.
- #link https://docs.kernel.org/block/blk-mq.html#software-staging-queues — blk-mq, Software staging queues : les requêtes de secteurs voisins y sont fusionnées.
- #link https://docs.kernel.org/block/bfq-iosched.html — BFQ : répartition de la bande passante entre processus et groupes ; 1,9 µs de traitement par requête contre 0,7 µs pour mq-deadline.
- #link https://www.freedesktop.org/software/systemd/man/257/udev.html — udev(7), clé `ATTR{key}` : une règle peut écrire un attribut sysfs, donc l'ordonnanceur, à l'apparition du disque.
