---
id: perf-capacite
titre: "Comment dimensionnes-tu les machines d'un service, des mesures jusqu'à un chiffre ?"
niveau: 5
tags: [capacite, file-attente, percentiles, test-de-charge]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais passer d'observations à une décision chiffrée et défendable.
Il attend la pointe plutôt que la moyenne, une marge justifiée, le fait que la latence
explose avant 100 % d'utilisation, les percentiles, la redondance et un test de charge
pour mesurer le point de rupture. Répondre « on prend la moyenne CPU et on vise 80 % »
inquiète.

## Réponse en 30 secondes

Je pars du point de rupture mesuré, pas d'une estimation : un test de charge sur une
instance me donne le débit au-delà duquel la latence au 99e percentile sort de l'objectif.
Je prends ensuite la pointe de trafic prévue, pas la moyenne, en comptant la croissance
naturelle et les événements comme un lancement. Je divise la pointe par le débit d'une
instance, puis j'ajoute la redondance : de quoi perdre une ou deux instances, ou une
zone, sans sortir de l'objectif. Je garde une marge parce que les files d'attente font
grimper la latence bien avant 100 % d'utilisation. Enfin je refais le test à chaque
changement important.

## Comprendre

L'exemple du livre de Google sur l'ingénierie de fiabilité, le SRE book, pose la méthode
en une ligne. Chaque grappe casse à 5 000 requêtes par seconde, la charge se répartit
également et la pointe atteint 19 000 requêtes par seconde. Il faut donc quatre grappes
pour la pointe, arrondi de 3,8, et six pour tenir en « N + 2 » : la pointe reste servie
même si deux grappes sont perdues. Le même livre justifie ce « + 2 » sur un autre
exemple : une instance indisponible pendant une mise à jour, et une panne de machine
pendant cette mise à jour.

```diagram
type: blocks
caption: Du point de rupture mesuré au nombre d'instances ; la marge et la redondance s'ajoutent au calcul de la pointe, elles ne le remplacent pas.
nodes:
  - {id: slo, label: objectif de latence, sub: "99e percentile", at: [1, 1], style: muted}
  - {id: test, label: test de charge, sub: "rupture : 5 000 req/s", at: [2, 1], style: ext}
  - {id: n, label: "pointe / rupture", sub: "3,8, soit N = 4", at: [3, 1]}
  - {id: red, label: redondance, sub: "N + 2 = 6", at: [4, 1], style: accent}
  - {id: peak, label: pointe prévue, sub: "19 000 req/s", at: [3, 2], style: ext}
  - {id: rev, label: nouveau test, sub: "à chaque changement", at: [4, 2]}
edges:
  - slo -> test
  - test -> n
  - peak -> n
  - n -> red
  - red -> rev
```

Le point de rupture se définit par la latence, pas par l'utilisation. Une machine sature
bien avant que ses compteurs atteignent 100 %, parce qu'une requête qui arrive pendant
qu'une autre est servie attend dans une file. Plus l'utilisation monte, plus cette
attente s'allonge, et elle croît de plus en plus vite. Le SRE book le chiffre : avec une
file de dix fois le nombre de threads et 100 ms de traitement, une requête qui trouve la
file pleine met 1,1 seconde, dont l'essentiel en attente. Brendan Gregg note que les
délais de file deviennent fréquents au-delà de 70 % d'utilisation pour une ressource
qu'on ne peut pas interrompre, comme un disque.

La relation qui relie ces grandeurs est la loi de Little : le nombre moyen de requêtes en
cours égale le débit multiplié par la durée moyenne d'une requête. Elle se vérifie sur
les compteurs du disque du labo, dans [[perf-iostat]] : 82 968 écritures par seconde de
0,04 ms donnent 3,3 requêtes en vol, pour 2,97 mesurées par `aqu-sz`. Elle sert dans les
deux sens : un service à 2 000 requêtes par seconde et 50 ms de durée moyenne a 100
requêtes en cours, donc besoin d'au moins 100 threads ou connexions disponibles.

La moyenne trompe partout. Un service à 200 requêtes par seconde une seconde sur deux a
la même moyenne qu'un service à 100 constantes, et deux fois sa pointe instantanée. Une
requête typique servie en 50 ms peut cohabiter avec 5 % de requêtes vingt fois plus
lentes, que la moyenne dilue. C'est
pourquoi l'objectif porte sur un percentile, le 99e par exemple, et le test de charge
mesure ce percentile à chaque palier de débit.

La pointe elle-même se prévoit. Le SRE book distingue la croissance organique, qui suit
l'adoption du produit, et la croissance inorganique, qui vient d'un lancement ou d'une
campagne. La prévision doit couvrir au moins le délai d'obtention des machines, et des
tests de charge réguliers relient la capacité brute, machines et disques, à la capacité
du service en requêtes par seconde.

## Idée reçue

« On dimensionne pour 80 % de CPU moyen, ça laisse 20 % de marge. » La moyenne écrase les
pointes, et l'utilisation ne dit pas où la latence décroche : pour une ressource qu'on ne peut
pas interrompre, les délais de file deviennent fréquents dès 70 % ; pour un service bridé par un quota de
cgroup, la latence monte alors que le CPU de la machine est presque libre, comme dans
[[perf-attente-cpu]]. La marge se fixe à partir du point de rupture mesuré en latence,
puis on ajoute la redondance.

## Relances probables

- **L'autoscaling ne rend-il pas le dimensionnement inutile ?** Non. L'autoscaling réagit
  après coup, le temps que de nouvelles instances démarrent, et il a besoin d'un seuil,
  qui vient du même point de rupture. Le SRE book rappelle que la
  croissance à la demande n'empêche pas d'avoir à planifier la capacité.
- **Pourquoi N + 2 plutôt que N + 1 ?** Parce qu'une instance est indisponible pendant
  chaque mise à jour, et qu'une machine peut tomber en panne pendant ce temps ; avec
  N + 1, la pointe ne serait plus servie. Le SRE book accepte N + 1 dans une petite
  région, en échange d'un risque de latence plus haute.
- **Quelle ressource mesures-tu pendant le test de charge ?** Toutes, avec la méthode USE
  de [[perf-use]] : la première qui sature fixe le point de rupture, et ce n'est pas
  toujours le CPU.

## Ce qui distingue une réponse senior

Un senior parle de latence au percentile et de point de rupture mesuré, pas de
pourcentage d'utilisation. Il sait que la latence croît de façon non linéaire avec la
charge, et que le danger est la zone où une petite hausse du trafic double les temps de
réponse puis déclenche des relances clientes qui aggravent la surcharge, la défaillance
en cascade décrite par le SRE book. Il prévoit la perte d'une zone entière, pas seulement
d'une instance. Il refait le test de charge après chaque changement d'architecture ou de
type d'instance, et il garde un délestage : rejeter tôt les requêtes en trop plutôt que
les laisser s'entasser dans une file qui fait tout échouer.

## Sources

- #link https://sre.google/sre-book/addressing-cascading-failures/#perform-capacity-planning — SRE book, « Addressing Cascading Failures », capacity planning : point de rupture de 5 000 requêtes par seconde par grappe, pointe de 19 000, environ six grappes pour tenir en N + 2 ; la planification reste nécessaire même avec une croissance à la demande.
- #link https://sre.google/sre-book/addressing-cascading-failures/#xref_cascading-failure_queue-management — SRE book, « Queue Management » : une file pleine de dix fois le nombre de threads, à 100 ms de traitement, porte une requête à 1,1 seconde ; rejeter tôt plutôt que laisser la file grossir.
- #link https://sre.google/sre-book/production-environment/#xref_production-environment_shakespeare — SRE book, « The Production Environment at Google » : 35 tâches pour la pointe, 37 en N + 2, une tâche en mise à jour et une panne pendant la mise à jour ; N + 1 accepté dans une petite région.
- #link https://sre.google/sre-book/service-level-objectives/#aggregation-1Ls9hQin — SRE book, « Service Level Objectives », agrégation : la moyenne cache les pointes et la queue de distribution ; préférer les percentiles.
- #link https://sre.google/sre-book/introduction/#demand-forecasting-and-capacity-planning-1LseuQiN — SRE book, « Introduction », demand forecasting : croissance organique et inorganique, prévision au-delà du délai d'obtention, tests de charge réguliers.
- #link https://www.brendangregg.com/usemethod.html — The USE Method : au-delà de 70 % d'utilisation, une moyenne peut cacher des pointes à 100 % et les délais de file deviennent fréquents pour une ressource non interruptible.
- #link https://www.brendangregg.com/methodology.html — Performance Analysis Methodology : le processus de planification de capacité, instrumenter, surveiller, caractériser la charge, prédire, choisir.
