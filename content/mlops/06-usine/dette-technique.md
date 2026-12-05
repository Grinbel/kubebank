---
id: usine-dette-technique
titre: "Qu'est-ce que la dette technique propre aux systèmes de ML ?"
niveau: 4
tags: [architecture, dette, entretien]
verifie: docs
---

## Ce que l'intervieweur cherche

Il veut savoir si tu vois le modèle comme une petite pièce d'un grand système, et si tu connais les
coûts de maintenance que le machine learning ajoute au logiciel ordinaire : enchevêtrement des
entrées, dépendances aux données, boucles de rétroaction, code de colle, seuils figés dans un monde
qui bouge. Il attend des exemples tirés d'un vrai projet, pas une liste récitée.

## Réponse en 30 secondes

La dette technique, c'est le coût futur des raccourcis pris aujourd'hui. Sculley et ses coauteurs
montrent en 2015 qu'un système de machine learning a toute la dette du logiciel classique, plus une
dette propre, au niveau du système plutôt que du code. Le modèle n'y est qu'une petite boîte
entourée de collecte, de préparation, de service et de surveillance. Ses entrées sont enchevêtrées :
changer quoi que ce soit change tout. Il dépend de données produites par d'autres, qui changent
sans prévenir, et il peut influencer ses propres données futures. Sur Bot Hunter, une préparation
copiée deux fois et des seuils d'alerte calés sur l'ancien modèle en sont deux exemples.

## Comprendre

Commence par ce que le parcours a construit pour Bot Hunter. Le modèle lui-même tient en une ligne,
une forêt aléatoire de 200 arbres. Autour de lui, il a fallu un script de préparation, une API, un
schéma d'entrée, une fiche de versions, une image épinglée, quatre règles d'alerte, un script de
surveillance, une procédure de réentraînement et un plan de retour arrière. La figure 1 de l'article
de Sculley et ses coauteurs, présenté à NIPS 2015, dit la même chose : seule une petite fraction
d'un système de machine learning réel est du code de machine learning, et l'infrastructure autour
est vaste et complexe.

La dette se loge dans cette infrastructure, et l'article en décrit plusieurs formes. La première est
l'**enchevêtrement**. Un modèle mélange ses entrées, si bien que changer la répartition d'une seule
colonne peut changer le poids de toutes les autres. Les auteurs l'appellent le principe CACE,
Changing Anything Changes Everything, et l'étendent aux hyperparamètres, au choix des données et à
presque tout réglage. Selon ce principe, ajouter `regularite` à Bot Hunter ne revient pas à ajouter
une colonne : la forêt peut répartir autrement ses coupures entre les cinq autres.

La deuxième forme vient des dépendances aux données, plus coûteuses que les dépendances au code
parce qu'aucun compilateur ne les liste. L'article appelle instable un signal d'entrée dont le
comportement change au fil du temps, parce qu'il sort d'un autre modèle mis à jour ou qu'une autre
équipe le produit et peut le modifier à tout moment. Si la linéarité de la souris de Bot Hunter
était calculée par l'équipe du site, un simple correctif de son calcul changerait les entrées du
modèle sans que personne ne touche au modèle. L'article décrit aussi les boucles de rétroaction : un modèle
qui influence ses propres données d'entraînement futures. Si la modération n'examinait que les
sessions que le détecteur signale, ses étiquettes reflèteraient les choix du détecteur, et les bots
qu'il rate ne seraient jamais étiquetés.

```diagram
type: blocks
caption: Le modèle n'est qu'une boîte de la chaîne ; la dette se loge dans tout ce qui l'entoure, jusqu'aux étiquettes qu'il influence.
nodes:
  - {id: collecte, label: collecte, sub: "signaux d'autres équipes", at: [1, 1], style: ext}
  - {id: prep, label: préparation, sub: "copiée deux fois ?", at: [2, 1]}
  - {id: modele, label: modèle, sub: "200 arbres", at: [3, 1], style: accent}
  - {id: service, label: service, sub: "API, versions", at: [4, 1]}
  - {id: alertes, label: seuils d'alerte, sub: "calés sur l'ancien modèle", at: [4, 2]}
  - {id: etiquettes, label: étiquettes, sub: "modération", at: [2, 2], style: store}
edges:
  - collecte -> prep
  - prep -> modele
  - modele -> service
  - service -> alertes
  - service --> etiquettes: boucle de rétroaction
  - etiquettes -> prep
```

La troisième forme regroupe des anti-patrons de système. Le code de colle est la masse de code
écrite pour faire entrer et sortir les données d'un paquet générique ; l'article estime qu'un système
mûr peut finir avec au plus 5 % de code de machine learning et au moins 95 % de colle. La jungle de
chaînes de préparation en est un cas particulier, et la préparation de Bot Hunter, réécrite à la
main dans le service, en est un exemple : elle a produit le décalage de
[[usine-decalage-entrainement-service]].

La dernière forme vient du monde extérieur, rarement stable. Dans le labo, l'arrivée d'une
application mobile fait passer les humains sur écran tactile de 14 % à 35 % du trafic et déplace
la linéarité de la souris, sans que personne ne touche au code. Un seuil fixé à la main devient faux
quand le modèle change : dans le labo, l'alerte sur la part classée bot, calée sur l'ancien modèle,
sonne pour rien après la promotion du nouveau. L'article conseille une surveillance en continu,
dont le biais de prédiction, l'écart entre la répartition des réponses prédites et celle des
réponses observées. Il nomme enfin d'autres dettes : la configuration, la reproductibilité, la
gestion de nombreux modèles, et une dette culturelle quand on ne valorise que les gains d'exactitude.

## Idée reçue

« La dette technique d'un projet de ML, c'est du code de notebook mal rangé. » Le code compte, mais
l'article situe la dette propre au machine learning au niveau du système : des données qui changent
sans prévenir, des entrées enchevêtrées, des boucles entre le modèle et le monde. Un code
impeccable n'empêche pas la linéarité de la souris de dériver quand le public change d'appareil.

## Relances probables

- **Comment rembourser cette dette ?** En supprimant les copies de préparation, en épinglant les
  versions, en recalant les seuils à chaque promotion, et en supprimant les entrées qui n'apportent
  rien, que l'article appelle dépendances sous-utilisées. On la mesure avec une grille comme le ML
  Test Score, voir [[usine-pret-pour-la-prod]].
- **Une boucle de rétroaction se voit-elle ?** Rarement de façon directe. L'article distingue les
  boucles directes, où le modèle choisit ses futures données, et les boucles cachées, où deux
  systèmes s'influencent à travers le monde. On les limite en gardant une part de données que le
  modèle n'influence pas.
- **Pourquoi la reproductibilité est-elle une dette ?** Parce que les algorithmes aléatoires, le
  parallélisme et le monde extérieur la rendent difficile ; voir [[usine-reproductibilite]].

## Ce qui distingue une réponse senior

Un senior ne récite pas la liste : il montre deux ou trois formes de dette sur son propre système,
avec leur coût. Sur Bot Hunter, il citerait la linéarité qui dérive avec l'application
mobile, la préparation copiée qui a donné 2 sessions classées bot au lieu de 129, et les seuils
d'alerte calés sur l'ancien modèle. Il ajoute que la dette est un choix assumé quand on la prend
pour livrer vite, à condition de la noter et de prévoir son remboursement, et que la dette cachée
est dangereuse parce qu'elle s'accumule en silence.

## Sources

- #link https://papers.nips.cc/paper_files/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html — Sculley et al., « Hidden Technical Debt in Machine Learning Systems », NIPS 2015 : dette au niveau du système ; figure 1, petite fraction de code de ML ; principe CACE ; dépendances aux données instables (signal dont le comportement change, produit par un autre modèle ou une autre équipe) et sous-utilisées ; boucles de rétroaction directes et cachées ; code de colle, au plus 5 % de ML pour au moins 95 % de colle dans un système mûr ; jungles de chaînes ; seuils fixes dans un monde qui change ; biais de prédiction ; dettes de configuration, de reproductibilité et culturelle.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_32_re-use_code_between_your_training_pipeline_and_your_serving_pipeline_whenever_possible — Google, « Rules of Machine Learning », règle 32 : réutiliser le code entre la chaîne d'entraînement et celle du service, le remède à la préparation copiée.
