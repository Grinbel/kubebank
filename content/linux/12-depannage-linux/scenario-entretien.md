---
id: diag-scenario-entretien
titre: "Depuis ce matin, l'API répond en 30 secondes, mais sur une seule VM : comment mènes-tu l'enquête ?"
niveau: 5
tags: [scenario, latence, methode, entretien]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury observe une démarche, pas une réponse : préciser le symptôme, exploiter l'indice
« une seule VM », ordonner les tests du moins coûteux au plus probant, et dire à chaque étape
ce qui ferait changer de piste. Le chiffre de 30 secondes est lui-même un indice qu'il attend
que tu relèves. Le candidat qui énumère des outils sans hypothèse, ou qui retire la VM du
répartiteur sans rien collecter, inquiète.

## Réponse en 30 secondes

Une seule VM touchée, c'est une bonne nouvelle : ni le code commun ni la base partagée ne
sont seuls en cause, et j'ai une VM saine pour comparer. Je précise d'abord : toutes les
requêtes ou certaines, 30 secondes pile ou variable, depuis quelle heure exacte. Une durée
fixe et ronde évoque un délai d'attente, souvent DNS ou une connexion qui expire. Je retire
ensuite la VM du répartiteur pour protéger les clients, sans l'éteindre. Puis je regarde ce
qui a changé ce matin, le journal du noyau, la pression CPU, mémoire et disque, le temps
volé, les limites du cgroup du service, et la résolution DNS, en comparant chaque fois avec
la VM saine.

## Comprendre

Le scénario pose deux indices, et la qualité de la réponse tient à leur exploitation. Le
premier est « une seule VM ». Le code, la configuration commune et les dépendances partagées
sont identiques partout : ce qui diffère est local, comme la machine elle-même, son
hyperviseur, son disque, un changement qui ne l'a touchée qu'elle, ou sa vue du réseau. Une
VM saine du même groupe devient l'oracle : chaque mesure se compare à la sienne.

Le second indice est « 30 secondes ». Une lenteur de ressource donne des durées variables,
qui s'allongent avec la charge. Une durée constante et ronde ressemble à un délai d'attente
qui expire, puis à une seconde tentative qui réussit. Le résolveur de la glibc attend par
défaut cinq secondes par serveur et par tentative ; un premier serveur DNS injoignable dans
`/etc/resolv.conf` ajoute donc des secondes fixes à chaque nouvelle résolution. Mesurer la
distribution des durées, avec `curl -w` ou les journaux d'accès, tranche vite.

```diagram
type: blocks
caption: On compare la VM lente à une VM saine, du test le moins coûteux au plus probant ; chaque branche a sa signature.
nodes:
  - {id: sym, label: "30 s, une seule VM", sub: "durée fixe ou variable ?", at: [1, 1], style: accent}
  - {id: fixe, label: durée fixe, sub: "délai d'attente : DNS, connexion", at: [2, 1]}
  - {id: dns, label: "resolv.conf, dig", sub: "comparé à la VM saine", at: [3, 1]}
  - {id: var, label: durée variable, sub: "ressource saturée", at: [2, 2]}
  - {id: use, label: "PSI, vmstat, iostat", sub: "CPU, mémoire, disque, st", at: [3, 2]}
  - {id: cg, label: "cgroup du service", sub: "throttling, memory.high", at: [3, 3]}
  - {id: chg, label: ce qui a changé ce matin, sub: "paquets, config, hôte", at: [1, 2], style: muted}
edges:
  - sym -> fixe
  - fixe -> dns
  - sym -> var
  - var -> use
  - var -> cg
  - sym -> chg
```

L'ordre des tests suit leur coût. D'abord ce qui est déjà écrit : `uptime`, le journal du
noyau pour un OOM, des erreurs d'entrées-sorties ou un segfault, les services qui redémarrent,
et la liste des changements de la nuit. Ensuite les ressources, avec la méthode USE et PSI :
`/proc/pressure/cpu`, `memory` et `io` disent en une lecture si des tâches attendent. Sur une
VM cloud, la colonne `st` de `vmstat` mesure le temps volé par l'hyperviseur, et un volume
réseau lent se voit dans `iostat -x`.

Vient ensuite le cgroup du service lui-même. Une limite CPU trop basse provoque un
étranglement, visible dans `cpu.stat` avec `nr_throttled` ; une limite `memory.high` freine les
allocations sans tuer. Ces deux limites peuvent n'exister que sur cette VM, si sa
configuration a dérivé. Enfin le réseau vu de cette VM : la résolution DNS, la route, les
connexions sortantes vers la base, qu'on mesure avec `ss` et `curl -w`.

À chaque étape, la question est la même : la VM lente diffère-t-elle de la VM saine sur ce
point ? Une seule différence suffit à orienter la suite. La mitigation, retirer la VM du
répartiteur, se fait tôt et garde la machine intacte pour l'enquête, à l'inverse d'un
redémarrage qui efface les preuves.

## Relances probables

- **Comment prouves-tu que c'est le DNS ?** En chronométrant une résolution sur la VM lente
  et sur la VM saine, avec `dig` contre chaque serveur de `/etc/resolv.conf`. Le
  fonctionnement du résolveur est dans [[dns-resolv-conf]], et la mesure de chaque étape
  d'une requête dans [[dep-latence]].
- **Et si c'est le temps volé ?** Une colonne `st` élevée dit que l'hyperviseur ne donne pas
  le CPU demandé : on ne corrige rien dans la VM, on la déplace ou on change de type
  d'instance, voir [[perf-steal]].
- **Et si le service est étranglé par sa limite CPU ?** `cpu.stat` montre `nr_throttled` et
  `throttled_usec` qui montent ; le même mécanisme vu par Kubernetes est dans
  [[res-throttling-oom]].
- **Et si la charge est haute mais le CPU au repos ?** Ce sont des tâches en état D, qui
  attendent le stockage, voir [[diag-charge-sans-cpu]].

## Ce qui distingue une réponse senior

Un senior commence par l'impact et la mitigation, puis annonce un plan avec ses critères
d'arrêt : « si la pression CPU est nulle, j'abandonne la piste ressource ». Il relève le
chiffre rond, connaît les délais par défaut qui y mènent, et demande la distribution des
latences plutôt qu'une moyenne. Il pense aux causes hors de la VM qui ne touchent qu'elle :
hôte physique surchargé, volume dégradé, zone de disponibilité différente. Il conclut en
remplaçant la VM si la cause est l'hôte, mais seulement après avoir collecté ce qui permettra
la post-mortem, voir [[diag-post-mortem]].

## Sources

- #link https://man7.org/linux/man-pages/man5/resolv.conf.5.html#DESCRIPTION — resolv.conf(5), options `timeout` (5 secondes par défaut) et `attempts` : délai d'attente du résolveur par serveur et par tentative.
- #link https://www.brendangregg.com/usemethod.html — Brendan Gregg, The USE Method : utilisation, saturation et erreurs pour chaque ressource.
- #link https://docs.kernel.org/accounting/psi.html#pressure-interface — PSI, Pressure Interface : part du temps où des tâches attendent le CPU, la mémoire ou les entrées-sorties.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu-interface-files — Control Group v2, fichiers de l'interface CPU : `cpu.stat` avec `nr_throttled` et `throttled_usec`.
- #link https://docs.kernel.org/admin-guide/cgroup-v2.html#memory-interface-files — Control Group v2, `memory.high` : limite qui freine fortement les allocations sans déclencher l'OOM killer.
- #link https://man7.org/linux/man-pages/man8/vmstat.8.html#FIELD_DESCRIPTION_FOR_VM_MODE — vmstat(8), colonne `st` : temps volé à une machine virtuelle.
