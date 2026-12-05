---
id: sup-foret
titre: "Pourquoi une forêt aléatoire fait-elle mieux qu'un arbre seul ?"
niveau: 2
tags: [foret, ensemble]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les deux sources de hasard, le tirage des exemples et le tirage des colonnes,
et surtout la raison pour laquelle elles aident : des arbres différents font des erreurs
différentes, que la moyenne efface. Il vérifie aussi que tu connais le prix. Répondre
« parce qu'il y a plus d'arbres » sans parler du hasard inquiète.

## Réponse en 30 secondes

Un arbre seul colle à ses exemples, si bien qu'un autre échantillon donne un autre arbre et
d'autres erreurs. La forêt aléatoire construit des centaines d'arbres volontairement
différents : chacun apprend sur un tirage avec remise des sessions, et ne regarde à chaque
nœud qu'une partie des colonnes tirée au hasard. Puis elle fait la moyenne de leurs
réponses. Les erreurs qui ne se répètent pas d'un arbre à l'autre s'effacent. Sur le
détecteur, 200 arbres presque identiques ne font pas mieux qu'un seul, 0,896 contre 0,887 de F1 ;
avec les deux tirages, la forêt monte à 0,945. Le prix : plus de calcul et une décision
qu'on ne lit plus.

## Comprendre

Un arbre de décision sans limite apprend chaque recoin de ses exemples, y compris les
étiquettes fausses. Sur la semaine 1 du détecteur de bots, il obtient en moyenne 0,887 de
F1 en validation croisée, c'est-à-dire sur cinq découpages où il est chaque fois noté sur un
paquet qu'il n'a pas vu. Le F1 est une note de 0 à 1 qui monte quand on attrape plus de bots
et qu'on bloque moins d'humains.

Une première idée serait de faire voter 200 arbres. Mais 200 arbres construits sur les mêmes
sessions avec les mêmes colonnes sont presque le même arbre. Sur les 900 sessions du test,
le labo ne compte que quatre façons de répondre parmi les 200, et le F1 reste à 0,896. Les
petites différences viennent du départage entre coupures qui purifient exactement autant,
que scikit-learn tranche au hasard ; ce n'est pas une meilleure méthode. Une moyenne de
quasi-copies n'apporte presque rien.

La forêt aléatoire, décrite par Leo Breiman en 2001, injecte donc du hasard à deux endroits.
D'abord, chaque arbre apprend sur un **tirage avec remise** des sessions, aussi appelé
bootstrap : on tire 3000 fois une session au hasard parmi les 3000, si bien que certaines
sortent plusieurs fois et d'autres jamais. Un tel tirage ne contient qu'environ 63 % de
sessions distinctes ; le labo en compte 1916, soit 63,9 %. Avec ce seul tirage, les 200
arbres deviennent vraiment différents, avec 187 façons de répondre sur le test, et le F1
monte à 0,935.

Ensuite, à chaque nœud, l'arbre ne choisit sa coupure que parmi une partie des colonnes tirée
au hasard. scikit-learn en prend par défaut la racine carrée du nombre de colonnes,
`max_features="sqrt"`, soit deux sur quatre ici. Une colonne dominante, comme la vitesse de
clic, ne peut plus imposer la même première question à tous les arbres. Les arbres se
ressemblent encore moins, avec 198 façons de répondre, et la forêt atteint 0,945.

```diagram
type: blocks
caption: Chaque arbre voit un tirage différent des sessions et des colonnes ; la moyenne de leurs probabilités efface les erreurs qui ne se répètent pas.
nodes:
  - {id: s, label: sessions d'apprentissage, sub: "3000", at: [1, 2], style: store}
  - {id: a1, label: arbre 1, sub: "tirage 1, colonnes au hasard", at: [2, 1]}
  - {id: a2, label: arbre 2, sub: "tirage 2, colonnes au hasard", at: [2, 2]}
  - {id: a3, label: "… arbre 200", sub: "tirage 200", at: [2, 3]}
  - {id: m, label: moyenne, sub: "des probabilités", at: [3, 2], style: accent}
  - {id: p, label: décision, sub: "bot si moyenne > 0,5", at: [4, 2]}
edges:
  - s -> a1
  - s -> a2
  - s -> a3
  - a1 -> m
  - a2 -> m
  - a3 -> m
  - m -> p
```

Pourquoi la moyenne aide-t-elle ? Chaque arbre se trompe sur certaines sessions. Si les
arbres se trompaient tous sur les mêmes, la moyenne garderait ces erreurs. S'ils se trompent
sur des sessions différentes, une erreur isolée est noyée par les autres arbres, qui ont
raison. Le hasard sert à rendre les erreurs des arbres aussi indépendantes que possible.
La documentation de scikit-learn le dit en termes de variance, la sensibilité du modèle à
l'échantillon d'apprentissage : la forêt la réduit, parfois au prix d'une légère hausse du
biais, l'erreur systématique que le modèle commet quel que soit l'échantillon.

Un détail compte pour l'oral. La publication de Breiman fait voter les arbres, alors que
scikit-learn fait la moyenne de leurs probabilités. Chaque arbre donne la part de bots de la
feuille où tombe la session, et la forêt fait la moyenne de ces parts.

Le prix est double. Le calcul est multiplié par le nombre d'arbres, à l'entraînement comme à
la prédiction, même si les arbres se construisent en parallèle. Et la décision devient la
moyenne de 200 parcours différents, qu'aucune personne ne relit : l'épisode
[[m2a-supervise]] montre ce que cela coûte quand un utilisateur bloqué demande pourquoi.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/foret.py`. Prédis le F1 de 200 arbres construits sans
aucun hasard, comparé à celui d'un arbre seul.

```python
import json

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.tree import DecisionTreeClassifier

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X, y = s1[QUATRE], s1["est_bot"]
X_app, X_test, y_app, y_test = train_test_split(X, y, test_size=0.3, stratify=y, random_state=42)

tirage = np.random.default_rng(0).integers(0, len(X), len(X))
print(f"tirage avec remise de {len(X)} sessions : {len(np.unique(tirage))} distinctes "
      f"({len(np.unique(tirage)) / len(X):.1%}) ; jamais tirée, en théorie : {(1 - 1 / len(X)) ** len(X):.1%}\n")

cv = StratifiedKFold(5, shuffle=True, random_state=0)
candidats = {
    "un arbre": DecisionTreeClassifier(random_state=0),
    "200 arbres sans hasard": RandomForestClassifier(n_estimators=200, bootstrap=False, max_features=None, random_state=0),
    "200 arbres, tirage des sessions": RandomForestClassifier(n_estimators=200, max_features=None, random_state=0),
    "200 arbres, tirage + colonnes": RandomForestClassifier(n_estimators=200, random_state=0),
}
for nom, m in candidats.items():
    f1 = cross_val_score(m, X, y, cv=cv, scoring="f1")
    m.fit(X_app, y_app)                   # puis : combien de façons de répondre sur le test ?
    arbres = getattr(m, "estimators_", None)
    n = len({a.predict(X_test.to_numpy()).tobytes() for a in arbres}) if arbres else 1
    print(f"{nom:32s} F1 moyen {f1.mean():.3f}   réponses différentes sur le test : {n}")
```

```bash
lab/mlops/py.sh mes-scripts/foret.py
```

```console
tirage avec remise de 3000 sessions : 1916 distinctes (63.9%) ; jamais tirée, en théorie : 36.8%

un arbre                         F1 moyen 0.887   réponses différentes sur le test : 1
200 arbres sans hasard           F1 moyen 0.896   réponses différentes sur le test : 4
200 arbres, tirage des sessions  F1 moyen 0.935   réponses différentes sur le test : 187
200 arbres, tirage + colonnes    F1 moyen 0.945   réponses différentes sur le test : 198
```

`bootstrap=False` coupe le tirage des sessions et `max_features=None` donne toutes les
colonnes à chaque nœud. Le F1 se mesure en validation croisée ; le décompte des façons de
répondre se fait sur le jeu de test, parce qu'un arbre sans limite reproduit toutes ses
sessions d'apprentissage et que, sur elles, tous les arbres paraîtraient identiques. Sans les
deux sources de hasard, il ne reste que quatre façons de répondre. La probabilité qu'une session ne sorte jamais d'un tirage de 3000 vaut
(1 − 1/3000) à la puissance 3000, soit 36,8 % ; le tirage du labo en laisse 36,1 % de côté.

## Idée reçue

« Plus il y a d'arbres, meilleure est la forêt, sans limite. » Ajouter des arbres stabilise
le résultat, mais le score cesse vite de monter. Dans l'épisode [[m2a-supervise]], une forêt
de 25 arbres fait même un peu mieux que 200 sur deux colonnes, et l'écart entre trois tirages
du hasard tombe de 0,128 pour un arbre à 0,005 pour 200. Au-delà de quelques dizaines
d'arbres, on paie du calcul pour de la stabilité, pas pour un meilleur score.

## Relances probables

- **À quoi servent les sessions jamais tirées par un arbre ?** Ce sont ses sessions hors du
  sac, dites out-of-bag. Avec `oob_score=True`, scikit-learn note chaque session avec les
  seuls arbres qui ne l'ont pas apprise, ce qui donne une estimation de la note sans jeu de
  test séparé.
- **Faut-il limiter la profondeur des arbres d'une forêt ?** Par défaut, `max_depth=None` :
  chaque arbre pousse sans limite, et c'est la moyenne qui corrige le surapprentissage. Une
  taille minimale de feuille, comme `min_samples_leaf=3`, lisse encore les probabilités.
- **Comment savoir ce que la forêt regarde ?** Par l'importance des colonnes, en préférant la
  permutation à l'impureté, voir [[sup-importance]].

## Sources

- #link https://scikit-learn.org/stable/modules/ensemble.html#random-forests-and-other-randomized-tree-ensembles — scikit-learn, guide « Ensembles », forêts aléatoires : chaque arbre sur un tirage avec remise, un sous-ensemble aléatoire de colonnes à chaque coupure, moyenne des probabilités au lieu du vote de Breiman (2001), et réduction de la variance, parfois au prix d'une légère hausse du biais.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, `RandomForestClassifier` : `n_estimators=100`, `max_features="sqrt"`, `bootstrap=True`, `max_depth=None` par défaut ; `oob_score` pour la note hors du sac.
- #link https://scikit-learn.org/stable/modules/tree.html#decision-trees — scikit-learn, guide « Decision Trees » : un arbre est instable, une petite variation des données peut produire un arbre complètement différent, ce que l'ensemble atténue.
