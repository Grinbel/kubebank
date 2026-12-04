---
titre: Dépannage réseau en production
resume: >-
  Une méthode, une poignée de commandes et des mesures qui ne mentent pas : localiser une
  panne réseau couche par couche, puis la prouver.
objectifs:
  - dérouler une méthode de diagnostic du bas vers le haut, une hypothèse à la fois ;
  - lire les sorties de `ip`, `ss`, `tcpdump`, `mtr` et `curl -w` sans contresens ;
  - rendre observable une panne intermittente ou une lenteur, et dire qui mange le temps ;
  - trouver l'endroit où le noyau jette un paquet, y compris sur un routage asymétrique ;
  - raconter un incident réseau et sa post-mortem de façon structurée.
---

Le dépannage est la partie de l'entretien où le jury entend le plus vite la différence entre
quelqu'un qui a lu et quelqu'un qui a cherché une panne à trois heures du matin. La question
paraît ouverte, « le réseau ne marche pas, que fais-tu ? », mais elle teste une chose
précise : sais-tu transformer un symptôme flou en une suite de tests qui éliminent chacun
une partie du chemin ?

Trois idées structurent le chapitre. La première est l'ordre : on part de la couche la plus
basse qui pourrait expliquer le symptôme, on remonte, et on ne change qu'une chose à la fois.
La deuxième est la preuve : un ping réussi, un `mtr` à 50 % de perte ou un débit de
94 Gbit/s ne disent pas ce qu'on croit tant qu'on ne sait pas ce qu'ils mesurent. La
troisième est l'observation au bon endroit : une capture sur le routeur, un compteur du
noyau ou une ligne de `curl -w` montre où le paquet disparaît ou attend.

Chaque panne de ce chapitre a été posée puis résolue dans le laboratoire réseau du site,
avec ses vraies sorties. Les questions de niveau 5 assemblent tout : un incident raconté
comme une post-mortem, puis le scénario d'entretien classique d'un cluster qui ne joint plus
sa base de données dans un autre réseau privé.
