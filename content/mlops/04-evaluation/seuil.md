---
id: eval-seuil
titre: "Pourquoi et comment régler le seuil de décision d'un classifieur ?"
niveau: 2
tags: [seuil, precision, rappel]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu sépares les deux étapes d'un classifieur, la probabilité puis la
décision, et si tu sais où choisir le seuil sans tricher. La réponse qui inquiète règle le
seuil en regardant le score du jeu de test, ou ignore que 0,5 n'est qu'une valeur par défaut.

## Réponse en 30 secondes

Un classifieur de scikit-learn rend d'abord une probabilité, puis `predict` répond « bot »
quand elle dépasse strictement 0,5. Ce 0,5 n'a rien d'optimal : il suppose que les deux
erreurs coûtent autant. Baisser le seuil monte le rappel et baisse la précision. Je choisis
donc le seuil sur des probabilités que le modèle n'a pas apprises, celles de la validation
croisée, avec une règle écrite avant de voir les chiffres, par exemple le rappel maximal avec
au plus 1 % d'humains bloqués. scikit-learn propose `TunedThresholdClassifierCV` pour
automatiser la recherche, et le test ne sert qu'à mesurer le résultat final.

## Comprendre

Prends un arbre de décision de profondeur 4, appris sur 70 % de la semaine 1. Sur les 900
sessions du test, ses probabilités de bot ne prennent que six valeurs : 0, 0,0011, 0,0244,
0,5, 0,6667 et 1. Une probabilité, ici, est la part de bots parmi les sessions
d'apprentissage tombées dans la même feuille de l'arbre. Le modèle ne décide encore rien.

La décision vient ensuite. `predict` répond « bot » quand la probabilité dépasse strictement
0,5, et le script le vérifie session par session. La nuance compte : une session du test
tombe dans une feuille à exactement 0,5, et `predict` la laisse passer. La classe
`FixedThresholdClassifier`, qui fixe un seuil à la main, compare au contraire avec « supérieur
ou égal » dans le code de scikit-learn 1.9.1, comme `TunedThresholdClassifierCV` : réglée à 0,5,
elle bloque 41 sessions au lieu de 40. Note la convention de tes outils avant de comparer des chiffres.

```diagram
type: blocks
caption: "Le modèle rend une probabilité ; la décision est une comparaison séparée, dont le seuil se règle sans réentraîner."
nodes:
  - {id: s, label: session, sub: "5 mesures", at: [1, 1], style: ext}
  - {id: m, label: arbre appris, sub: "predict_proba", at: [2, 1]}
  - {id: q, label: probabilité de bot, sub: "par ex. 0,0244", at: [3, 1]}
  - {id: d, label: décision, sub: "bot si proba > seuil", at: [3, 2], style: accent}
  - {id: r, label: règle écrite d'avance, sub: "rappel max, humains ≤ 1 %", at: [2, 2], style: muted}
edges:
  - s -> m
  - m -> q
  - q -> d
  - r -> d: fixe le seuil
```

Pourquoi bouger le seuil ? Parce que 0,5 suppose qu'un humain bloqué et un bot raté coûtent
la même chose, ce que personne n'a décidé. Le baisser fait bloquer des sessions moins sûres :
plus de bots attrapés, donc plus de rappel, mais plus d'humains bloqués, donc moins de
précision. Le seuil ne change pas le modèle, seulement l'endroit où l'on coupe.

Où le choisir ? Pas sur le test, sinon le test cesse d'être un regard neuf, voir
[[eval-jeu-test]]. On le choisit sur des probabilités hors pli : la validation croisée donne
pour chaque session d'apprentissage la probabilité d'un arbre qui ne l'a pas apprise. On y
applique une règle écrite d'avance, sans quoi on finit par choisir celle qui flatte le
résultat. L'épisode [[m3-performance]] applique ainsi « le rappel le plus haut avec au plus
1 % d'humains bloqués » et retient 0,1667.

`TunedThresholdClassifierCV` fait cette recherche en une ligne : il essaie 100 seuils en
validation croisée et garde celui qui maximise un score. Par défaut, ce score est
l'exactitude équilibrée ; avec `scoring="f1"`, il retient ici 0,1717, pour un F1 de
validation de 0,933. Ce F1 a servi à choisir le seuil, il est donc optimiste : seul un jeu
resté à l'écart dira ce que vaut le seuil retenu.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_seuil.py`, à côté de `commun.py`. Avant de
le lancer, prédis si `predict` et `FixedThresholdClassifier` réglé à 0,5 bloquent le même
nombre de sessions.

```python
# Le seuil de predict, celui de FixedThresholdClassifier, et un seuil réglé par validation croisée.
import numpy as np
from sklearn.model_selection import (FixedThresholdClassifier, StratifiedKFold,
                                     TunedThresholdClassifierCV, train_test_split)
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
arbre = DecisionTreeClassifier(max_depth=4, random_state=0).fit(X_app, y_app)
proba = arbre.predict_proba(X_test)[:, 1]

print("probabilités distinctes sur le test :", np.unique(proba.round(4)))
print("predict identique à proba > 0.5  :", (arbre.predict(X_test) == (proba > 0.5)).all())
print("sessions du test à proba = 0.5   :", int((proba == 0.5).sum()))
fixe = FixedThresholdClassifier(arbre, threshold=0.5).fit(X_app, y_app)
print("bloquées par predict             :", int(arbre.predict(X_test).sum()))
print("bloquées par FixedThreshold(0.5) :", int(fixe.predict(X_test).sum()))

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
regle = TunedThresholdClassifierCV(arbre, scoring="f1", cv=plis).fit(X_app, y_app)
print(f"seuil qui maximise le F1 en validation croisée : {regle.best_threshold_:.4f}, "
      f"F1 {regle.best_score_:.3f}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_seuil.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
probabilités distinctes sur le test : [0.     0.0011 0.0244 0.5    0.6667 1.    ]
predict identique à proba > 0.5  : True
sessions du test à proba = 0.5   : 1
bloquées par predict             : 40
bloquées par FixedThreshold(0.5) : 41
seuil qui maximise le F1 en validation croisée : 0.1717, F1 0.933
```

La session à 0,5 pile fait toute la différence entre 40 et 41. Le seuil de 0,1717 retenu par
`TunedThresholdClassifierCV` tombe entre deux probabilités que l'arbre produit, 0,0244 et
0,5, comme le 0,1667 de l'épisode : sur ces données, les deux prennent les mêmes décisions.

## Idée reçue

« Le seuil se règle en regardant la courbe précision-rappel du jeu de test. » Choisir le
seuil sur le test revient à apprendre sur le test : le score affiché ensuite est celui du
seuil le plus favorable à ces 900 sessions précises, pas celui qu'on aura demain.

## Relances probables

- **Pourquoi un arbre a-t-il si peu de probabilités distinctes ?** Parce que chaque feuille
  donne une seule probabilité, la part de bots parmi ses sessions d'apprentissage ; un arbre
  sans limite n'a que des feuilles pures, donc des probabilités 0 ou 1, et aucun seuil ne
  change ses décisions.
- **Le seuil corrige-t-il un modèle qui rate une famille de bots ?** Non. Si les bots ratés
  reçoivent la même probabilité que les humains, aucun seuil ne les sépare : l'épisode
  [[m3-performance]] le montre sur la semaine 2.
- **Faut-il plutôt rééquilibrer les classes ?** C'est une autre option, à comparer au seuil
  en validation croisée, voir [[eval-reequilibrer]].

## Sources

- #link https://scikit-learn.org/stable/modules/classification_threshold.html — scikit-learn, guide « Tuning the decision threshold for class prediction » : `predict` coupe par défaut à 0,5 sur `predict_proba`, `TunedThresholdClassifierCV` règle le seuil par validation croisée pour maximiser une métrique, et `FixedThresholdClassifier` fixe un seuil à la main.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TunedThresholdClassifierCV.html — scikit-learn, référence de `TunedThresholdClassifierCV` : `scoring="balanced_accuracy"` et `thresholds=100` par défaut, attributs `best_threshold_` et `best_score_`.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.DecisionTreeClassifier.html — scikit-learn, référence de `DecisionTreeClassifier` : la probabilité prédite est la part de la classe parmi les exemples d'apprentissage de la feuille.
