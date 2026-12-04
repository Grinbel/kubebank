---
titre: "Routage : tables, passerelles, routage dynamique"
resume: >-
  Comment chaque machine choisit, seule et paquet par paquet, la prochaine étape d'un
  paquet, et comment des milliers de routeurs se mettent d'accord sans se concerter.
objectifs:
  - lire une table de routage Linux ligne par ligne et prédire le chemin d'un paquet avec `ip route get` ;
  - appliquer la règle du plus long préfixe, puis la métrique, à deux routes qui se recouvrent ;
  - "diagnostiquer un ping qui part sans revenir : route retour, boucle, filtrage de chemin inverse ;"
  - expliquer ce qui fait d'une machine Linux un routeur, et ce que changent `ip rule` et ECMP ;
  - situer OSPF et BGP, dire comment BGP choisit une route et ce qui protège d'un détournement.
---

Le routage est la question où un jury distingue vite celui qui a déjà dépanné un réseau
de celui qui a seulement configuré des sous-réseaux dans une console cloud. Les questions
partent d'une sortie de `ip route` ou d'un ping qui échoue, et elles testent une seule
chose : sais-tu dire, pour un paquet donné, ce que décide chaque machine sur son chemin ?

Trois idées portent tout le chapitre. La première est que chaque routeur décide seul, à
partir de sa propre table et de la seule adresse de destination : aucun ne connaît le
chemin complet. La deuxième en découle : l'aller et le retour sont deux décisions
indépendantes, prises par des machines différentes, et un retour manquant ressemble à
s'y méprendre à un aller perdu. La troisième est que la sélection d'une route suit un
ordre strict : la règle de politique, puis le plus long préfixe, puis la métrique.

Toutes les manipulations se font dans le laboratoire réseau, des namespaces réseau Linux
qui forment deux réseaux locaux reliés par deux routeurs. Les dernières questions passent
au routage dynamique, OSPF à l'intérieur d'un réseau et BGP entre réseaux, où la preuve
vient des RFC.
