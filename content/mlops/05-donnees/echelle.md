---
id: data-echelle
titre: "Pourquoi l'échelle des colonnes change-t-elle le résultat d'une régression logistique ?"
niveau: 2
tags: [echelle, logistique]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu connais le mécanisme, pas seulement la recette « toujours
normaliser ». Il attend deux raisons distinctes : la recherche des coefficients devient lente
et peut s'arrêter avant la fin, et la régularisation pénalise les colonnes selon leur unité.
Dire que l'échelle ne compte pas parce que « le modèle ajuste ses coefficients » inquiète.

## Réponse en 30 secondes

Pour deux raisons. La première est le solveur : il cherche les coefficients pas à pas en
suivant la pente de l'erreur, et des colonnes d'échelles très différentes transforment ce
chemin en ravin étroit. Sur mes données brutes, il lui faut 90 pas et il atteint parfois sa
limite de 100 sans converger ; centrées-réduites, 15 pas suffisent. La seconde est la
régularisation : le paramètre C limite la taille des coefficients sans connaître les unités,
donc il traite inégalement une colonne en millisecondes et une colonne entre 0 et 1. Résultat
sur le détecteur de bots : un F1 de 0,876 brut contre 0,902 une fois les colonnes
centrées-réduites.

## Comprendre

La régression logistique donne à chaque colonne un coefficient, un poids qui dit combien elle
pousse vers « bot ». Elle multiplie chaque valeur par son poids, fait la somme, puis
transforme cette somme en probabilité entre 0 et 1. Dans la semaine 1 de Bot Hunter, la
linéarité de la souris va de 0,085 à 1, l'intervalle moyen entre deux requêtes de 178 à 37 235 millisecondes.
Pour peser autant dans la somme, le poids de l'intervalle doit être des milliers de fois plus
petit que celui de la linéarité.

Le script plus bas le montre. Sur les colonnes brutes, le coefficient de l'intervalle moyen
vaut 0,00025, celui de la linéarité 2,085. L'écart-type mesure de combien les valeurs
s'écartent de la moyenne, en moyenne. `StandardScaler` centre et réduit chaque colonne : il
retire la moyenne, puis divise par l'écart-type, et toutes les colonnes ont alors la même
dispersion. Les coefficients deviennent comparables : 1,316 pour la vitesse de clic, 1,153
pour la linéarité, et le signe de l'intervalle moyen change même, de +0,00025 à −0,025.

La première raison est la recherche des coefficients. La logistique ne les calcule pas d'un
coup : son solveur par défaut, `lbfgs`, part d'une valeur de départ et avance pas à pas vers
l'erreur la plus faible, en suivant la pente. Quand une colonne se compte en milliers et une
autre en dixièmes, la surface d'erreur devient un ravin long et étroit. Un pas qui convient à
une direction est trop grand ou trop petit pour l'autre, donc le solveur zigzague. Sur les
données brutes, il lui faut 90 pas pour toute la semaine 1, et sur l'un des six ajustements il
atteint la limite par défaut de 100 pas, `max_iter=100`, sans être arrivé : c'est
l'avertissement `ConvergenceWarning`. Centrées-réduites, 15 pas suffisent.

La seconde raison est la régularisation. Par défaut, la logistique de scikit-learn ajoute à
son erreur une pénalité sur la somme des carrés des coefficients, réglée par C : plus C est
petit, plus elle est forte. Cette pénalité ne sait pas dans quelle unité chaque colonne est
exprimée. Un coefficient minuscule, celui de l'intervalle en millisecondes, ne coûte presque
rien ; un coefficient de 2, celui de la linéarité, coûte beaucoup. Le modèle est donc poussé à
réduire la linéarité plutôt que l'intervalle, pour une raison d'unité et non de sens. La
documentation de scikit-learn cite ces régularisations parmi les éléments qui supposent des
colonnes centrées et de variances comparables.

L'effet sur le score est réel mais modeste, 0,876 contre 0,902. Les modèles qui mesurent des
distances y sont bien plus sensibles : sur trois colonnes, un kNN, qui classe une session
d'après ses cinq voisines les plus proches, passe de 0,706 à 0,934, parce que l'intervalle
moyen pèse 99,9 % de la distance brute. L'épisode [[m4-donnees]] le montre en détail.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_echelle.py`. Avant de le lancer,
prédis lequel des deux ajustements demande le plus de pas au solveur.

```python
# data_echelle.py : la même régression logistique, sur colonnes brutes puis centrées-réduites.
import warnings

import pandas as pd
from sklearn.exceptions import ConvergenceWarning
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
cinq = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
X, y = s1[cinq], s1["est_bot"]
plis = StratifiedKFold(5, shuffle=True, random_state=0)

for nom, modele in (("brute", LogisticRegression()),
                    ("centrée-réduite", make_pipeline(StandardScaler(), LogisticRegression()))):
    with warnings.catch_warnings(record=True) as alertes:
        warnings.simplefilter("always", ConvergenceWarning)
        f1 = cross_val_score(modele, X, y, cv=plis, scoring="f1").mean()
        modele.fit(X, y)
    logit = modele[-1] if nom != "brute" else modele
    n = sum(issubclass(a.category, ConvergenceWarning) for a in alertes)
    print(f"{nom:16s} F1 {f1:.3f}  pas du solveur {logit.n_iter_[0]:3d}  avertissements {n}")
    for c, w in zip(cinq, logit.coef_[0]):
        print(f"    coefficient {c:26s} {w:+.5f}")
```

```bash
lab/mlops/py.sh data_echelle.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
brute            F1 0.876  pas du solveur  90  avertissements 1
    coefficient clics_par_min              +0.10262
    coefficient intervalle_moyen_ms        +0.00025
    coefficient intervalle_ecart_type_ms   -0.00028
    coefficient linearite_souris           +2.08500
    coefficient nb_requetes                +0.01408
centrée-réduite  F1 0.902  pas du solveur  15  avertissements 0
    coefficient clics_par_min              +1.31616
    coefficient intervalle_moyen_ms        -0.02467
    coefficient intervalle_ecart_type_ms   -0.50250
    coefficient linearite_souris           +1.15323
    coefficient nb_requetes                +0.76339
```

Les six ajustements sont les cinq de la validation croisée et celui sur toute la semaine 1.
Les coefficients bruts ne se comparent pas entre eux, parce que chacun est exprimé dans
l'unité de sa colonne ; centrés-réduits, ils se lisent comme l'effet d'un écart-type de plus.

## Idée reçue

« Augmenter `max_iter` règle le problème. » Cela fait taire l'avertissement, mais ne change
rien à la pénalité, qui reste inégale entre les colonnes. Et le solveur continue de zigzaguer
dans le ravin, seulement plus longtemps. Centrer-réduire traite les deux causes à la fois.

## Relances probables

- **Les arbres ont-ils le même problème ?** Non, une question « colonne au-dessus de ce
  seuil ? » ne dépend pas de l'unité, voir [[data-arbres-echelle]].
- **Quel scaler choisir ?** `StandardScaler` dans la plupart des cas ; une valeur extrême fait
  préférer `RobustScaler`, voir [[data-standard-ou-minmax]].
- **Où mettre le scaler ?** Dans un `Pipeline`, pour que la moyenne et l'écart-type soient
  appris sur l'apprentissage seul, voir [[data-pipeline]].

## Sources

- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, « Preprocessing data », section « Standardization » : StandardScaler retire la moyenne et divise par l'écart-type ; une colonne de variance bien plus grande peut dominer, et les régularisations des modèles linéaires supposent des colonnes centrées de variances comparables.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, LogisticRegression : solveur `lbfgs`, `max_iter=100`, `C=1.0` et `l1_ratio=0.0` par défaut, ce qui donne une pénalité L2 sur les carrés des coefficients ; C est l'inverse de la force de régularisation ; `penalty` est déprécié depuis 1.8. Valeurs relevées aussi par `get_params()` dans le labo.
