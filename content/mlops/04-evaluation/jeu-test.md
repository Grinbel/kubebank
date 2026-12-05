---
id: eval-jeu-test
titre: "Pourquoi garder un jeu de test qu'on ne regarde qu'une seule fois ?"
niveau: 3
tags: [evaluation, methode, validation-croisee]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu sais pourquoi un score devient optimiste dès qu'il a servi à choisir quoi
que ce soit. La réponse qui inquiète règle les hyperparamètres « sur le test », ou annonce comme
performance attendue le meilleur score d'une recherche en grille.

## Réponse en 30 secondes

Tout score qui a servi à choisir, un réglage, un seuil, un algorithme, devient optimiste, parce
qu'on a retenu l'option qui avait de la chance sur ces données-là. Je règle donc en validation
croisée sur le jeu d'apprentissage, et je garde un jeu de test que je regarde une fois, à la
fin, pour mesurer sans choisir. Sur Bot Hunter, le meilleur des 56 réglages annonce un F1 de
0,927 ; une validation croisée imbriquée, qui refait la recherche dans chaque pli, donne 0,903.
Cawley et Talbot ont montré que ce surapprentissage du critère de choix a des effets souvent du
même ordre que l'écart entre deux algorithmes.

## Comprendre

Prends 56 réglages d'un arbre de décision : sept profondeurs, quatre tailles minimales de
feuille, avec ou sans poids de classe. `GridSearchCV` les essaie tous en validation croisée sur
les 2 100 sessions d'apprentissage et garde le meilleur. Une validation croisée coupe ces
sessions en cinq plis, apprend sur quatre et juge le cinquième, cinq fois. Les F1 de validation
vont de 0,682 pour le pire réglage à 0,927 pour le meilleur.

Ce 0,927 n'est pas la performance qu'on peut attendre du réglage retenu. Chaque score de
validation contient une part de hasard, liée aux sessions tombées dans chaque pli. En prenant le
maximum de 56 scores bruités, on retient le réglage le plus doué et aussi le plus chanceux sur
ce découpage. Le score du gagnant mélange donc les deux. Cawley et Talbot, en 2010, ont décrit
ce phénomène : optimiser un critère de sélection comme la validation croisée peut surapprendre
ce critère, et l'effet est souvent du même ordre que les écarts de performance entre
algorithmes. Il en résulte un biais dans l'évaluation si l'on rapporte ce score.

```diagram
type: blocks
caption: "Le score qui a servi à choisir reste dans la boîte de réglage ; seul le test, regardé une fois, mesure le modèle figé."
nodes:
  - {id: app, label: apprentissage, sub: "2 100 sessions", at: [1, 1], style: store}
  - {id: gs, label: validation croisée, sub: "56 réglages, garde le meilleur", at: [2, 1]}
  - {id: fig, label: modèle figé, sub: "profondeur 4, seuil 0,5", at: [3, 1]}
  - {id: test, label: test, sub: "900 sessions, vues une fois", at: [3, 2], style: accent}
edges:
  - app -> gs
  - gs -> fig: choisit
  - fig -> test: mesure sans choisir
```

D'où la séparation en trois rôles. Le jeu d'apprentissage sert à entraîner. La validation, ici
croisée, sert à régler. Le test sert à juger un modèle déjà figé, une seule fois. La
documentation de scikit-learn le dit en une ligne : un jeu de test doit rester à part pour
l'évaluation finale. Si tu regardes le test, ajustes, puis le regardes encore, il devient un jeu
de validation de plus, et tu n'as plus de mesure neutre.

La validation croisée imbriquée est l'autre façon d'estimer honnêtement la procédure entière.
Une boucle externe coupe l'apprentissage en cinq plis ; dans chacun, la recherche en grille
complète tourne sur les quatre autres plis, puis le réglage gagnant est jugé sur le pli externe,
qu'elle n'a jamais vu. Sur Bot Hunter, elle donne 0,903, sous le 0,927 annoncé par la recherche.
Le test, regardé une fois, donne 0,921. Avec 36 bots, ce dernier chiffre est lui-même bruité :
un bot raté de plus le ferait tomber à 0,907.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_test.py`, à côté de `commun.py`. Il tourne
une dizaine de secondes. Avant de le lancer, prédis si la validation imbriquée sera au-dessus ou
en dessous du meilleur score de la recherche.

```python
# Le score du meilleur réglage, une estimation imbriquée, puis un seul regard sur le test.
from sklearn.metrics import f1_score
from sklearn.model_selection import (GridSearchCV, StratifiedKFold, cross_val_score,
                                     train_test_split)
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)

grille = {"max_depth": [2, 3, 4, 5, 6, 8, None], "min_samples_leaf": [1, 5, 10, 20],
          "class_weight": [None, "balanced"]}
interne = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
recherche = GridSearchCV(DecisionTreeClassifier(random_state=0), grille, cv=interne, scoring="f1")
recherche.fit(X_app, y_app)
scores = recherche.cv_results_["mean_test_score"]
print(f"{len(scores)} réglages essayés ; F1 de validation du pire {scores.min():.3f}, "
      f"médian {sorted(scores)[len(scores) // 2]:.3f}, du meilleur {scores.max():.3f}")
print(f"réglage retenu : {recherche.best_params_}")

externe = StratifiedKFold(n_splits=5, shuffle=True, random_state=1)
imbrique = cross_val_score(recherche, X_app, y_app, cv=externe, scoring="f1")
print(f"validation croisée imbriquée (la recherche refaite dans chaque pli) : "
      f"{imbrique.mean():.3f}, plis {imbrique.round(3).tolist()}")

print(f"test, regardé une fois : F1 {f1_score(y_test, recherche.predict(X_test)):.3f}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_test.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
56 réglages essayés ; F1 de validation du pire 0.682, médian 0.844, du meilleur 0.927
réglage retenu : {'class_weight': None, 'max_depth': 4, 'min_samples_leaf': 1}
validation croisée imbriquée (la recherche refaite dans chaque pli) : 0.903, plis [0.938, 0.867, 0.938, 0.889, 0.882]
test, regardé une fois : F1 0.921
```

Passer `recherche`, un `GridSearchCV`, à `cross_val_score` suffit à imbriquer : à chaque pli
externe, la recherche entière se refait sur les seules sessions de ce pli d'apprentissage. La
boucle interne et la boucle externe ont chacune leur découpage, fixé par son `random_state`
pour que les chiffres se rejouent. `recherche.predict` utilise le meilleur réglage, réentraîné sur tout
l'apprentissage, au seuil de 0,5.

## Idée reçue

« Le meilleur score de ma recherche en grille est la performance de mon modèle. » C'est le
maximum de 56 mesures bruitées, donc une estimation tirée vers le haut. La performance
attendue se mesure sur des données que la recherche n'a jamais vues.

## Relances probables

- **Pourquoi pas un simple jeu de validation à côté du test ?** C'est possible quand les
  données abondent. Avec 85 bots dans l'apprentissage, un jeu de validation fixe en
  contiendrait une vingtaine, et la validation croisée utilise mieux ces rares exemples, voir
  [[eval-validation-croisee]].
- **Le test de la semaine 1 suffit-il à promettre la semaine 2 ?** Non. Il est tiré de la même
  semaine que l'apprentissage, donc il ne voit pas les nouveaux bots ; l'épisode
  [[m3-performance]] mesure un rappel de 97 % au test et de 8 % la semaine suivante.
- **Et le seuil de décision ?** C'est un choix comme un autre : il se règle en validation
  croisée, et le test ne sert qu'à le mesurer, voir [[eval-seuil]].

## Sources

- #link https://jmlr.org/papers/v11/cawley10a.html — Cawley et Talbot, « On Over-fitting in Model Selection and Subsequent Selection Bias in Performance Evaluation », JMLR 11, 2010 : optimiser un critère de sélection peut surapprendre ce critère, avec un effet souvent du même ordre que les écarts entre algorithmes, d'où un biais de sélection dans l'évaluation.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-evaluating-estimator-performance — scikit-learn, guide « Cross-validation » : régler les paramètres en regardant le jeu de test y fait fuir de l'information, et un jeu de test doit rester à part pour l'évaluation finale.
- #link https://scikit-learn.org/stable/modules/grid_search.html#model-selection-development-and-evaluation — scikit-learn, guide « Tuning the hyper-parameters of an estimator » : évaluer le modèle retenu sur des données que la recherche de réglages n'a pas vues.
- #link https://scikit-learn.org/stable/auto_examples/model_selection/plot_nested_cross_validation_iris.html — scikit-learn, exemple « Nested versus non-nested cross-validation » : la validation croisée non imbriquée utilisée pour choisir les réglages donne une estimation optimiste, que l'imbrication corrige.
