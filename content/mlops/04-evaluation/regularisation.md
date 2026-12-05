---
id: eval-regularisation
titre: "Que veut dire régulariser un modèle, pour un arbre et pour une régression logistique ?"
niveau: 3
tags: [regularisation, surapprentissage, hyperparametres]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut le principe en une phrase, puis le bouton concret de deux familles de modèles, avec
son sens. La réponse qui inquiète croit qu'un `C` plus grand régularise davantage, ou présente
la régularisation comme un gain de score garanti.

## Réponse en 30 secondes

Régulariser, c'est contraindre un modèle pour qu'il ne puisse pas recopier ses exemples, en
échange d'une meilleure tenue sur des données nouvelles. Pour un arbre de décision, on limite
la profondeur avec `max_depth` ou on impose une taille minimale de feuille avec
`min_samples_leaf`. Pour la régression logistique de scikit-learn, le bouton est `C`, l'inverse
de la force de régularisation : un petit `C` contraint fort. Le dosage se choisit en validation
croisée. Sur Bot Hunter, `min_samples_leaf=5` réduit l'écart entre apprentissage et validation
de l'arbre de 0,084 à 0,032, et un `C` de 0,001 étouffe la régression jusqu'à un F1 de 0,022.

## Comprendre

Un modèle trop libre apprend la tendance et aussi le bruit, par exemple les étiquettes fausses
de la modération : c'est le surapprentissage. Régulariser, c'est lui retirer une partie de
cette liberté. Le modèle se trompe alors un peu plus sur ses propres exemples, mais il garde la
forme générale et se trompe moins ailleurs. Le dosage est un hyperparamètre, un réglage fixé
avant l'apprentissage, qu'on choisit en comparant des scores de validation croisée.

Pour un arbre, deux boutons suffisent souvent. `max_depth` limite le nombre de questions
successives. `min_samples_leaf` interdit les feuilles de moins de n sessions, donc les cases
taillées pour un cas unique ; la documentation de scikit-learn conseille d'essayer 5 pour
commencer. Sur Bot Hunter, l'arbre sans contrainte fait un F1 de 1,000 à l'apprentissage et
0,916 en validation. Avec `min_samples_leaf=5`, il fait 0,947 et 0,915 : la validation ne bouge
presque pas, mais l'écart tombe de 0,084 à 0,032, donc le modèle ne recopie plus. Avec 100
sessions minimum par feuille, il ne peut plus isoler les petits groupes de bots, et les deux
scores tombent vers 0,75 : c'est trop.

La régression logistique calcule une somme pondérée des colonnes et la transforme en
probabilité. Régulariser, pour elle, c'est pénaliser les grands poids, ce qui l'empêche de
s'appuyer très fort sur une colonne. Dans scikit-learn, la force de cette pénalité est réglée
par `C`, que la documentation définit comme l'inverse de la force de régularisation. Un petit
`C` contraint fort : à 0,001, le modèle n'ose presque plus rien dire et son F1 de validation
tombe à 0,022. Un grand `C` libère le modèle.

Ce cas montre aussi qu'on ne régularise pas à l'aveugle. Avec cinq colonnes et une forme
simple, la régression logistique ne surapprend pas ici : son écart reste d'environ 0,01, et le
`C` par défaut de 1,0 fait déjà presque aussi bien que 100. La régularisation corrige un
surapprentissage mesuré ; sans lui, elle ne peut que dégrader le modèle.

Un détail d'outil, relevé dans scikit-learn 1.9.1 : le paramètre `penalty` de
`LogisticRegression` vaut désormais `'deprecated'`. Le type de pénalité passe par `l1_ratio`,
qui vaut 0,0 par défaut, c'est-à-dire la pénalité L2 sur le carré des poids. Passer `penalty`
déclenche un `FutureWarning` qui annonce son retrait en 1.10.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_regul.py`, à côté de `commun.py`. Avant de
le lancer, prédis le sens de l'effet de `C` : la régression est-elle plus contrainte à 0,001 ou
à 100 ?

```python
# Régulariser : C pour la régression logistique, min_samples_leaf pour l'arbre.
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_validate, train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)


def f1(modele):
    r = cross_validate(modele, X_app, y_app, cv=plis, scoring="f1", return_train_score=True)
    return f"apprentissage {r['train_score'].mean():.3f}   validation {r['test_score'].mean():.3f}"


reglages = LogisticRegression().get_params()
print("LogisticRegression par défaut :",
      {k: reglages[k] for k in ("C", "l1_ratio", "penalty", "solver")})
for C in (0.001, 0.01, 0.1, 1.0, 100.0):
    print(f"  C = {C:<7} {f1(make_pipeline(StandardScaler(), LogisticRegression(C=C)))}")
print("Arbre sans limite de profondeur, selon min_samples_leaf")
for feuille in (1, 5, 20, 100):
    print(f"  min_samples_leaf = {feuille:<4} "
          f"{f1(DecisionTreeClassifier(min_samples_leaf=feuille, random_state=0))}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_regul.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
LogisticRegression par défaut : {'C': 1.0, 'l1_ratio': 0.0, 'penalty': 'deprecated', 'solver': 'lbfgs'}
  C = 0.001   apprentissage 0.012   validation 0.022
  C = 0.01    apprentissage 0.799   validation 0.792
  C = 0.1     apprentissage 0.889   validation 0.897
  C = 1.0     apprentissage 0.915   validation 0.906
  C = 100.0   apprentissage 0.920   validation 0.911
Arbre sans limite de profondeur, selon min_samples_leaf
  min_samples_leaf = 1    apprentissage 1.000   validation 0.916
  min_samples_leaf = 5    apprentissage 0.947   validation 0.915
  min_samples_leaf = 20   apprentissage 0.828   validation 0.807
  min_samples_leaf = 100  apprentissage 0.750   validation 0.758
```

`make_pipeline(StandardScaler(), …)` centre et réduit chaque colonne avant la régression,
c'est-à-dire qu'il lui retire sa moyenne et la divise par son écart-type, la mesure de sa
dispersion. Sans cela, la même pénalité frapperait différemment une colonne en millisecondes et
une colonne entre 0 et 1. Le pipeline refait ce calcul dans chaque pli, sur les seules sessions
apprises.

## Idée reçue

« Plus on régularise, mieux le modèle généralise. » La régularisation échange de la liberté
contre de la stabilité, et au-delà d'un dosage le modèle ne voit plus la tendance : à
`C=0.001` ou à 100 sessions par feuille, il sous-apprend.

## Relances probables

- **Comment choisis-tu `max_depth` et `min_samples_leaf` ensemble ?** Avec une recherche en
  grille, `GridSearchCV`, en validation croisée sur l'apprentissage seul ; le score du meilleur
  réglage est alors optimiste, voir [[eval-jeu-test]].
- **Quelle différence entre pénalité L1 et L2 ?** La L2 rétrécit tous les poids, la L1 peut en
  annuler certains, ce qui revient à écarter des colonnes. Dans scikit-learn 1.9.1, on choisit
  entre les deux avec `l1_ratio`, entre 0 et 1, avec un solveur qui l'accepte comme `saga` : le
  solveur par défaut, `lbfgs`, refuse toute valeur au-dessus de 0.
- **`class_weight` est-il une régularisation ?** Non : il change le poids des classes, pas la
  liberté du modèle, et il vise le déséquilibre, voir [[eval-reequilibrer]].

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, référence de `LogisticRegression` : `C` est l'inverse de la force de régularisation, de plus petites valeurs régularisent plus fort ; `penalty` est déprécié depuis 1.8 au profit de `l1_ratio` et `C`.
- #link https://scikit-learn.org/stable/modules/linear_model.html#logistic-regression — scikit-learn, guide « Linear Models », section « Logistic regression » : la régression logistique est régularisée par défaut.
- #link https://scikit-learn.org/stable/modules/tree.html#tips-on-practical-use — scikit-learn, guide « Decision Trees », section « Tips on practical use » : `max_depth` et `min_samples_leaf` contrôlent la taille de l'arbre, avec 5 comme valeur de départ pour `min_samples_leaf`.
