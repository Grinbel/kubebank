---
id: mem-cache-cgroup
titre: "Pourquoi un conteneur qui lit beaucoup de fichiers paraît-il proche de sa limite ?"
niveau: 3
tags: [memoire, cgroup, cache, kubelet]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que le cache de pages est facturé au cgroup qui l'a créé, donc
qu'un `memory.current` collé à la limite n'annonce pas forcément un OOM. Il attend la
lecture de `memory.stat`, la distinction entre `anon` et `file`, et le working set que
regarde le kubelet. Relever la limite d'un conteneur parce que son usage affiché est à
99 % est la réaction qui inquiète.

## Réponse en 30 secondes

Le noyau facture chaque page au cgroup qui l'a fait entrer en mémoire, et cela vaut aussi
pour le cache de fichiers. Un conteneur qui lit un gros volume voit donc son
`memory.current` monter jusqu'à sa limite. Mais ce cache est propre et récupérable : à la
limite, le noyau le jette dans ce cgroup au lieu de tuer un processus. `memory.stat` montre
la part `anon`, qui ne se récupère pas sans swap, et la part `file`, dont `inactive_file`
part en premier. Le kubelet calcule le working set comme l'usage moins `inactive_file`,
précisément pour ne pas compter ce cache comme une consommation.

## Comprendre

Dans la VM de labo, on lance `cat` dans un scope systemd plafonné à 200 Mio, sans swap, pour
lire 800 Mio de fichiers qu'on vient de retirer du cache. Juste après, le shell du scope lit
les compteurs de son cgroup.

```console
209715200
209539072
209715200
anon 462848
file 206831616
[…]
inactive_file 206831616
active_file 0
low 0
high 0
max 2415
oom 0
[…]
```

Les trois premières lignes sont `memory.max`, `memory.current` et `memory.peak` : l'usage
est à 172 Kio de la limite, et le pic l'a touchée. Pourtant `oom` vaut 0. `memory.stat`
explique pourquoi : sur 200 Mio facturés, 197 Mio sont du cache de fichiers, `file`, tout
entier sur la liste inactive, et seulement 452 Kio sont de la mémoire anonyme. Le compteur
`max` de `memory.events` dit que la limite a été touchée 2 415 fois ; à chaque fois, le noyau
a récupéré des pages de cache du cgroup, et la lecture a continué.

```diagram
type: blocks
caption: Le cache de fichiers remplit la limite du cgroup, mais il est jeté sur place ; seule la part anonyme compte vraiment.
nodes:
  - {id: cat, label: cat, sub: "lit 800 Mio", at: [1, 1], style: ext}
  - {id: cg, label: lr05-cache.scope, sub: "memory.max 200 Mio", at: [2, 1], style: accent}
  - {id: file, label: file, sub: "197 Mio, inactive_file", at: [3, 1]}
  - {id: anon, label: anon, sub: "452 Kio", at: [2, 2]}
  - {id: rec, label: récupération locale, sub: "max 2415, oom 0", at: [3, 2]}
  - {id: ws, label: working set kubelet, sub: "current − inactive_file", at: [1, 2], style: muted}
edges:
  - cat -> cg: chaque page lue est facturée
  - cg -> file
  - cg -> anon
  - file -> rec: jeté
  - cg --> ws
```

La règle de facturation vient de la documentation des cgroups v2 : une zone mémoire est
facturée au cgroup qui l'a instanciée, et le reste jusqu'à sa libération. Une page de cache
lue par le conteneur lui appartient donc, même si un autre processus la relit plus tard. La
même documentation range dans `file` le cache des systèmes de fichiers, tmpfs et mémoire
partagée compris.

Ce détail change la lecture des tableaux de bord. Un graphe de `memory.current`, ou de
l'usage brut d'un conteneur, colle à la limite dès qu'un service lit des journaux, des
fichiers statiques ou une base sur disque. Le chiffre utile est ce qui ne se récupère pas :
`anon`, plus la part de `file` qui ne peut pas être jetée, comme le tmpfs, voir
[[mem-tmpfs-shmem]]. Le kubelet suit cette logique : son working set retire `inactive_file`
de l'usage, ce qui donne ici moins de 3 Mio. Sa documentation signale une limite : le cache
relu souvent passe sur la liste active, et `active_file` reste compté, ce qui peut faire
croire à une pression mémoire sur un nœud qui fait beaucoup d'entrées-sorties, voir
[[res-eviction]].

## Vérifie-le toi-même

Les fichiers `/srv/lr05/gros`, 600 Mio, et `/srv/lr05/partage`, 200 Mio, viennent de
[[mem-free]] et [[mem-vsz-rss-pss]], et `oublie.py` de [[mem-defaut-page]]. Retire-les du
cache, pour que leur lecture soit facturée au nouveau cgroup.

```bash
cd /srv/lr05; python3 oublie.py gros; python3 oublie.py partage
```

- `oublie.py` : appelle `posix_fadvise(POSIX_FADV_DONTNEED)` sur le fichier, qui retire ses
  pages propres du cache.

Prédis `memory.current` et la valeur de `oom` après la lecture, puis lance-la dans un scope
plafonné à 200 Mio.

```bash
sudo systemd-run --scope --unit lr05-cache -p MemoryMax=200M -p MemorySwapMax=0 --expand-environment=no bash -c "cat /srv/lr05/gros /srv/lr05/partage > /dev/null; d=/sys/fs/cgroup/system.slice/lr05-cache.scope; cat \$d/memory.max \$d/memory.current \$d/memory.peak; grep -E \"^(anon|file|active_file|inactive_file|active_anon|inactive_anon) \" \$d/memory.stat; cat \$d/memory.events"
```

- `systemd-run --scope --unit lr05-cache` : lance la commande au premier plan, dans un
  scope nommé qui a son propre cgroup.
- `-p MemoryMax=200M` : écrit `memory.max` ; `-p MemorySwapMax=0` : interdit le swap.
- `--expand-environment=no` : laisse `\$d` intact pour le shell du scope.
- `bash -c` : exécute la chaîne de commandes dans un shell, à l'intérieur du scope.
- `grep -E` : expressions étendues, pour l'alternative entre les champs.

```console
Running as unit: lr05-cache.scope; invocation ID: ba9a3b98f70047768f108656648a442a
209715200
209539072
209715200
anon 462848
file 206831616
inactive_anon 0
active_anon 380928
inactive_file 206831616
active_file 0
low 0
high 0
max 2415
oom 0
oom_kill 0
oom_group_kill 0
```

`grep` affiche les champs dans l'ordre du fichier ; `active_anon` et `inactive_anon` donnent
la répartition de la petite part anonyme.

## Idée reçue

« Le conteneur est à 99 % de sa limite, il va se faire tuer. » Si ces 99 % sont du cache de
fichiers, le noyau le jette sur place à chaque contact avec la limite, comme les 2 415 fois
de l'exemple, sans tuer personne. Ce qui annonce un OOM, c'est une part `anon` qui approche
la limite, ou un compteur `oom` qui bouge.

## Relances probables

- **Comment rendre ce cache au système sans redémarrer le service ?** Écrire une taille
  dans `memory.reclaim` du cgroup déclenche une récupération ciblée ; dans la VM, 300 Mio
  demandés à un service de lecture ont fait tomber `file` de 390 Mio à 88 Mio, voir
  [[mem-fuite-ou-cache]].
- **Le cache d'un conteneur peut-il gêner les autres ?** Pas au-delà de sa limite : à
  `memory.max`, le noyau récupère d'abord dans ce cgroup. Sans limite, le cache grandit
  librement et n'est repris que sous la pression de toute la machine.
- **Une page lue par deux conteneurs est-elle facturée deux fois ?** Non : elle est
  facturée une fois, au cgroup qui l'a chargée le premier, et la documentation ne garantit
  pas lequel ce sera quand plusieurs y accèdent.

## Sources

- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-ownership — Control Group v2, « Memory Ownership » : une zone est facturée au cgroup qui l'a instanciée jusqu'à sa libération ; attribution indéterminée entre plusieurs cgroups ; `POSIX_FADV_DONTNEED` pour rendre la propriété.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.current`, `memory.peak`, `memory.stat` (`anon`, `file` y compris tmpfs, listes actives et inactives) et `memory.events` (`max`, `oom`) ; `memory.reclaim`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#eviction-signals — Node-pressure Eviction, « Eviction signals » : `memory.available` calculé à partir du working set, qui exclut `inactive_file`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/#active-file-memory-is-not-considered-as-available-memory — Node-pressure Eviction, problème connu : `active_file` est traité comme non récupérable par le kubelet.
- #link https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html#MemoryMax=bytes — systemd.resource-control(5), `MemoryMax=` : écrit `memory.max`.
