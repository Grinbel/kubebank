---
titre: "Ordonnancement et performance : load average, USE, outils"
resume: >-
  Comment dire, chiffres à l'appui, si une machine lente manque de CPU, de mémoire, de
  disque ou attend autre chose, et quel outil répond à quelle question.
objectifs:
  - "lire le load average, l'en-tête de `top`, `vmstat`, `iostat` et `pidstat` sans contresens : par CPU, par tâche, par disque ;"
  - appliquer la méthode USE et la liste des premières minutes à une machine qu'on ne connaît pas ;
  - distinguer temps de calcul, attente d'entrée-sortie, attente du CPU et temps volé par l'hyperviseur ;
  - choisir entre strace, perf et bpftrace selon la question posée et le surcoût acceptable en production.
---

Une question de performance est la plus révélatrice d'un entretien d'exploitation, parce
qu'elle ne se récite pas. Le jury te montre une charge de 8, un `top` ou un `iostat`, et
regarde si tu en tires une hypothèse vérifiable ou si tu redémarres le service. Ce chapitre
apprend à lire chaque chiffre pour ce qu'il compte vraiment, puis à enchaîner les outils
dans un ordre qui élimine les causes une à une.

Trois idées portent le chapitre. La première : un temps se décompose. Une tâche lente est
soit sur un CPU, soit en attente d'un CPU, soit bloquée sur une entrée-sortie, soit
endormie en attendant un autre programme, et chaque outil ne voit qu'une partie de ce
découpage. La deuxième : une ressource se juge sur trois axes, son utilisation, sa
saturation et ses erreurs, ce que formalise la méthode USE. La troisième : un outil
d'observation coûte quelque chose, de presque rien pour un compteur de `/proc` à beaucoup
pour strace, et ce coût décide de ce qu'on peut lancer en production.

Toutes les mesures ont été relevées dans la VM de labo Debian 13 à deux vCPU, ou dans un de
ses clones jetables quand il fallait geler un disque ou toucher un réglage global. Les
outils sont ceux de Debian : procps pour `top` et `vmstat`, sysstat pour `iostat`,
`pidstat`, `mpstat` et `sar`, linux-perf et bpftrace pour l'observation fine.
