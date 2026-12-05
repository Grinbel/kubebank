---
id: ind-quand-pas-ml
titre: "Quand ne faut-il pas utiliser le machine learning ?"
niveau: 1
tags: [fondamentaux, decision, heuristique]
verifie: docs
---

## Ce que l'intervieweur cherche

Il veut voir si tu sais dire non. Un ingénieur qui propose un modèle pour chaque problème
coûte cher en infrastructure, en surveillance et en dette. Il attend des critères concrets
et la recommandation de commencer sans modèle. La réponse qui inquiète justifie le machine
learning par la mode, sans parler de données ni de point de comparaison.

## Réponse en 30 secondes

Je n'utilise pas le machine learning dans trois cas. Quand une règle simple suffit et reste
stable, parce qu'elle se lit, se teste et ne demande aucune donnée. Quand je n'ai pas de
données étiquetées, ni moyen d'en obtenir, parce qu'un modèle supervisé apprend des
exemples et de rien d'autre. Et quand je ne peux pas encore mesurer le résultat. Le guide
« Rules of Machine Learning » de Google le dit dès sa première règle : n'aie pas peur de
lancer un produit sans machine learning. Je commence donc par une règle simple et des
métriques, et je passe au modèle quand la règle devient trop compliquée à maintenir. Elle
devient alors le point de comparaison que le modèle doit battre.

## Comprendre

Prends le cas Bot Hunter : une plateforme qui veut bloquer les bots. La première semaine,
une règle de quatre lignes, « bot si plus de 40 clics par minute », attrape 106 des 121 bots
étiquetés par la modération et bloque 48 humains sur 2 879. L'épisode [[m1-eveil]] relève ces
chiffres dans le labo. À ce stade, un modèle n'apporterait presque rien, et coûterait une
chaîne d'entraînement, un stockage de modèles, une surveillance et une équipe qui sache les
faire tourner.

Le guide « Rules of Machine Learning », écrit par Martin Zinkevich chez Google, part de ce
constat. Sa règle 1 dit de ne pas avoir peur de lancer un produit sans machine learning,
parce que le machine learning exige des données. Elle ajoute que si l'on attend du machine
learning un gain de 100 %, une heuristique en donnera déjà la moitié. Une heuristique, au
sens du glossaire de Google, est une solution simple et rapide à mettre en place : un seuil,
une liste, un tri. La règle conclut que si le machine learning n'est pas absolument
nécessaire, il ne faut pas l'utiliser avant d'avoir des données.

```diagram
type: sequence
caption: "Le guide de Google : une heuristique et des métriques d'abord, un modèle quand l'heuristique devient ingérable."
actors: [équipe, heuristique, métriques, modèle]
steps:
  - équipe -> heuristique: règle simple, lancée tout de suite
  - équipe -> métriques: mesure tout ce qui peut l'être
  - == des données s'accumulent ==
  - heuristique --> équipe: devient compliquée à maintenir
  - équipe => modèle: passe au machine learning
  - modèle --> équipe: doit battre l'heuristique
```

Trois critères en découlent. Le premier : une règle simple suffit et reste stable. Si le
phénomène ne change pas, une règle lisible bat un modèle, parce qu'elle se teste et
s'explique ligne à ligne. Le deuxième : il n'y a pas de données, ou pas d'étiquettes. Un
modèle supervisé n'apprend que de ses exemples étiquetés, donc sans eux il n'a rien à
apprendre ; reprendre un modèle conçu pour un autre problème fait, selon le guide,
probablement moins bien qu'une heuristique. Le troisième : on ne sait pas encore mesurer le
résultat. La règle 2 du guide demande de concevoir et d'instrumenter les métriques avant de
formaliser ce que fera le système d'apprentissage.

La situation inverse existe, et c'est elle que Bot Hunter vit la semaine suivante. Les bots
ralentissent, la règle n'attrape plus que 14 bots sur 181, et chaque correction à la main
ajoute une condition. La règle 3 du guide dit de choisir alors le machine learning plutôt
qu'une heuristique complexe : une heuristique simple suffit pour lancer, une heuristique
complexe devient impossible à maintenir, et un modèle appris se met à jour plus facilement.

L'heuristique ne disparaît pas pour autant. Elle devient la référence, ce que le glossaire
de Google appelle une *baseline* : le modèle de comparaison qui fixe la performance minimale
qu'un nouveau modèle doit atteindre pour être utile. Un modèle qui ne bat pas la règle de
quatre lignes, mesuré sur des données qu'il n'a pas vues, ne mérite pas sa complexité.

## Idée reçue

« Un modèle fait toujours mieux qu'une règle écrite à la main. » Le guide de Google affirme
l'inverse pour le démarrage : la plupart des problèmes qu'on rencontre sont des problèmes
d'ingénierie, et la plupart des gains viennent de bonnes features, pas d'algorithmes
sophistiqués. Sur Bot Hunter, la règle apprise par une boucle sur la vitesse de clic ne fait
pas mieux que la règle écrite à la main la semaine suivante : 12 bots attrapés sur 181,
contre 14.

## Relances probables

- **Comment sais-tu que la règle ne suffit plus ?** Quand elle accumule les exceptions ou
  quand ses métriques se dégradent. C'est pourquoi les métriques passent avant le modèle :
  sans elles, la dégradation reste invisible, voir [[ind-adversaire]].
- **Et si la décision doit pouvoir s'expliquer à la personne bloquée ?** Une règle s'explique
  d'elle-même. Si un modèle s'impose, la règle 14 du guide conseille de commencer par un
  modèle interprétable, comme une régression logistique, plus facile à déboguer.
- **Quelle différence entre une règle et un modèle, au fond ?** D'où vient la connaissance :
  de ta tête ou des exemples, voir [[ind-regles-ou-modele]].

## Sources

- #link https://developers.google.com/machine-learning/guides/rules-of-ml#before_machine_learning — Google, « Rules of Machine Learning », section « Before Machine Learning », règle 1 : le machine learning exige des données ; une heuristique donne déjà la moitié du gain ; si le machine learning n'est pas absolument nécessaire, ne pas l'utiliser avant d'avoir des données.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_2_first_design_and_implement_metrics — Google, « Rules of Machine Learning », règle 2 : concevoir et instrumenter les métriques avant de formaliser ce que fera le système.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_3_choose_machine_learning_over_a_complex_heuristic — Google, « Rules of Machine Learning », règle 3 : une heuristique simple suffit pour lancer, une heuristique complexe devient impossible à maintenir ; le modèle appris est plus facile à mettre à jour.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#overview — Google, « Rules of Machine Learning », « Overview » : la plupart des problèmes sont des problèmes d'ingénierie, et la plupart des gains viennent de bonnes features plutôt que d'algorithmes.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_14_starting_with_an_interpretable_model_makes_debugging_easier — Google, « Rules of Machine Learning », règle 14 : commencer par un modèle interprétable, comme une régression logistique, facilite le débogage.
- #link https://developers.google.com/machine-learning/glossary#heuristic — Google, glossaire du machine learning, « heuristic » : une solution simple et rapide à mettre en place.
- #link https://developers.google.com/machine-learning/glossary#baseline — Google, glossaire du machine learning, « baseline » : le modèle de référence qui fixe la performance minimale qu'un nouveau modèle doit atteindre pour être utile.
