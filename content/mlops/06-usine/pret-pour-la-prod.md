---
id: usine-pret-pour-la-prod
titre: "Comment juges-tu qu'un système de ML est prêt pour la production ?"
niveau: 4
tags: [production, tests, entretien]
verifie: docs
---

## Ce que l'intervieweur cherche

Il veut une grille, pas une impression : des tests sur les données, sur le modèle, sur
l'infrastructure et sur la surveillance, et la conscience que le maillon le plus faible décide. Il
attend que tu appliques la grille à un vrai système, avec ce qui manque. La réponse qui inquiète
s'arrête à « le score de validation est bon ».

## Réponse en 30 secondes

Je m'appuie sur le ML Test Score de Breck et ses coauteurs, publié par Google en 2017 : 28 tests,
sept dans chacune de quatre familles, données, modèle, infrastructure et surveillance. Chaque test
vaut un demi-point s'il est fait à la main et documenté, un point s'il est automatisé et répété.
Le score final est le minimum des quatre familles, parce qu'un système excellent sur le modèle et
aveugle en production n'est pas prêt. Sur Bot Hunter, le livrable couvre la reproductibilité, le
retour arrière, le schéma d'entrée et la surveillance du rappel, mais tout se lance à la main.

## Comprendre

Le livrable de l'épisode [[m5-usine]] est une API Bot Hunter avec sa préparation partagée, un
script d'entraînement qui écrit une fiche de versions, un script de surveillance à quatre alertes
et un plan de mise à jour. Est-il prêt pour la production ? L'article de Breck, Cai, Nielsen,
Salib et Sculley, « The ML Test Score », présenté à IEEE Big Data en 2017, donne une grille pour
répondre. Elle vient de l'expérience de Google et laisse de côté les bonnes pratiques générales du
logiciel, comme les tests unitaires ordinaires, qui restent nécessaires.

La grille compte 28 tests, écrits comme des affirmations à vérifier, répartis en quatre familles de
sept. Les tests de données vérifient par exemple que les attentes sur chaque feature, c'est-à-dire
chaque colonne d'entrée, sont écrites dans un schéma, et que le code qui calcule les features est
testé. Les tests de modèle vérifient notamment que l'effet du vieillissement du modèle est connu et
qu'un modèle plus simple ne fait pas mieux. Les tests d'infrastructure demandent un entraînement
reproductible, une qualité validée avant de servir, un déploiement progressif et un retour arrière
rapide. Les tests de surveillance demandent que les invariants des données tiennent en service, que
l'entraînement et le service calculent les mêmes features, que le modèle ne soit pas trop vieux et
que la qualité des prédictions servies ne régresse pas.

```diagram
type: blocks
caption: Quatre familles de sept tests ; le score final est celui de la famille la plus faible.
nodes:
  - {id: d, label: données, sub: "7 tests, ex. schéma", at: [1, 1]}
  - {id: m, label: modèle, sub: "7 tests, ex. vieillissement", at: [2, 1]}
  - {id: i, label: infrastructure, sub: "7 tests, ex. retour arrière", at: [3, 1]}
  - {id: s, label: surveillance, sub: "7 tests, ex. décalage", at: [4, 1]}
  - {id: min, label: score = minimum, sub: "des quatre sommes", at: [1, 2], w: 4, style: accent}
edges:
  - d -> min
  - m -> min
  - i -> min
  - s -> min
```

La notation dit ce qu'on attend de chaque test. Un demi-point quand le test est exécuté à la main,
avec un résultat documenté et diffusé ; un point entier quand un système le lance automatiquement et
régulièrement. On additionne par famille, puis le score final est le minimum des quatre sommes. Les
auteurs choisissent le minimum parce que les quatre familles comptent toutes : on ne compense pas une
surveillance absente par un modèle brillant. Leur tableau d'interprétation lit 0 comme un projet de
recherche plus qu'un système en production, et plus de 5 comme un niveau exceptionnel.

Appliquée au livrable de Bot Hunter, la grille donne une lecture honnête. Le schéma pydantic de
l'API écrit les attentes sur les entrées. L'entraînement est reproductible : même graine, même
image, même empreinte. Le retour arrière est prêt, puisque l'ancien artefact, sa fiche et son image
restent en place. Le décalage entraînement-service est traité par une préparation unique, et la
surveillance suit le PSI des entrées et le rappel quand les étiquettes arrivent. Mais tout se lance
à la main, donc chacun de ces tests vaut au mieux un demi-point. Plusieurs tests manquent :
aucun déploiement progressif, aucune notification quand une dépendance change, aucune vérification
que la qualité est suffisante sur des tranches importantes, comme les humains sur écran tactile pris
à part.

## Idée reçue

« Un bon score de validation croisée prouve que le système est prêt. » Ce score ne touche qu'à une des
quatre familles de la grille, celle du modèle. Il ne dit rien du chargement dans l'image de
production, du retour arrière, ni de la surveillance, et le score final de la grille est le
minimum des quatre familles.

## Relances probables

- **Par quoi commencer sur un système qui n'a rien ?** Par les tests dont l'absence coûte le plus
  en production : charger le modèle dans l'image de service, pouvoir revenir en arrière, et suivre la
  qualité servie. Le minimum des quatre familles pousse justement à ne pas en laisser une à zéro.
- **Comment passer du demi-point au point ?** En automatisant : l'entraînement et la vérification
  d'empreinte dans une chaîne d'intégration, la surveillance comme tâche planifiée, par exemple un
  CronJob Kubernetes, voir [[wl-cronjob]].
- **Le déploiement progressif, concrètement ?** Le nouveau modèle reçoit d'abord une petite part du
  trafic, à côté de l'ancien, avant de tout prendre. Le domaine Kubernetes le réalise dans
  [[wl-strategies-deploiement]].

## Ce qui distingue une réponse senior

Un senior applique la grille à son propre système et annonce un score faible sans gêne, avec la
famille qui le plombe et le prochain test à automatiser. Il sait que les auteurs ont évalué
36 équipes de Google avec la grille, et que, dans leur enquête auprès de plusieurs dizaines
d'équipes, aucun des tests n'était appliqué par plus de 80 % d'entre elles : la grille sert à prioriser, pas à se rassurer. Il relie enfin les tests à la
dette technique de [[usine-dette-technique]] : chaque test manquant est une dette que la production
finira par réclamer.

## Sources

- #link https://research.google/pubs/the-ml-test-score-a-rubric-for-ml-production-readiness-and-technical-debt-reduction/ — Breck, Cai, Nielsen, Salib, Sculley, « The ML Test Score: A Rubric for ML Production Readiness and Technical Debt Reduction », IEEE Big Data 2017 : 28 tests en quatre familles de sept (données, modèle, infrastructure, surveillance) ; un demi-point par test fait à la main et documenté, un point s'il est automatisé ; score final égal au minimum des sommes des quatre familles ; tableau d'interprétation de 0 à plus de 5 ; 36 systèmes examinés, aucun test appliqué par plus de 80 % des équipes.
- #link https://papers.nips.cc/paper_files/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html — Sculley et al., « Hidden Technical Debt in Machine Learning Systems », NIPS 2015 : la dette propre aux systèmes de machine learning, que la grille du ML Test Score aide à mesurer et à réduire.
