---
id: data-standard-ou-minmax
titre: "StandardScaler ou MinMaxScaler : lequel, et quand ?"
niveau: 2
tags: [echelle, preprocessing]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend la définition des deux transformations en mots, puis le critère qui les
départage : leur réaction à une valeur extrême. Citer `RobustScaler` pour les données qui en
contiennent beaucoup montre que tu as dépassé la recette. Répondre que les deux « font la même
chose » ou qu'on choisit au hasard inquiète.

## Réponse en 30 secondes

`StandardScaler` centre et réduit : chaque valeur devient son écart à la moyenne, compté en
écarts-types. `MinMaxScaler` ramène chaque colonne entre 0 et 1, du minimum au maximum. Les deux
se valent sur des données propres, mais une seule valeur extrême suffit à écraser
`MinMaxScaler`, puisque le maximum fixe toute l'échelle. Sur mon détecteur de bots, une session
aberrante parmi 3 001 a divisé par 16 l'étendue utile de la colonne avec `MinMaxScaler`, par 3
avec `StandardScaler`. Je prends `StandardScaler` par défaut, `MinMaxScaler` quand le modèle
exige des valeurs bornées, et `RobustScaler` quand les valeurs extrêmes sont nombreuses.

## Comprendre

Mettre à l'échelle, c'est appliquer à chaque colonne une transformation simple qui rend les
colonnes comparables entre elles, sans changer l'ordre des valeurs. Trois scalers de
scikit-learn le font de trois façons. `StandardScaler` retire la moyenne de la colonne, puis
divise par son écart-type, la mesure de combien les valeurs s'écartent de la moyenne. Une
valeur devient « à combien d'écarts-types de la moyenne je me trouve ». `MinMaxScaler` retire
le minimum, puis divise par l'écart entre le maximum et le minimum. Une valeur devient « où je
me situe entre la plus petite et la plus grande ». `RobustScaler` retire la médiane, la valeur
du milieu quand on trie la colonne, puis divise par l'écart interquartile, la largeur occupée
par la moitié centrale des valeurs.

Le script prend l'intervalle moyen entre deux requêtes, de 178 à 37 235 millisecondes sur les
3 000 sessions de la semaine 1. Il mesure, après chaque transformation, la largeur occupée par
la moitié centrale des sessions : c'est là que se trouvent presque tous les humains et presque
tous les bots, donc c'est l'étendue qui sert à les distinguer. Puis il ajoute une seule session
absurde, un onglet resté ouvert avec dix minutes entre deux requêtes, soit 600 000 ms.

Avec `MinMaxScaler`, la moitié centrale passe d'une largeur de 0,114 à 0,007, seize fois
moins. La session aberrante est devenue le maximum, donc elle vaut 1, et les 3 000 vraies
sessions sont écrasées contre 0. Avec `StandardScaler`, la largeur passe de 1,117 à 0,367 :
une perte d'un facteur trois, parce que la valeur extrême gonfle l'écart-type, qui la reçoit
au carré. Avec `RobustScaler`, la largeur reste à 1,000, et ce n'est pas un hasard : il divise
par l'écart interquartile lui-même, et une seule valeur extrême ne déplace presque pas les
quartiles.

Le choix suit donc la forme des données et le modèle. Sur des colonnes sans valeur extrême,
les trois se valent pour un kNN ou une régression logistique. La documentation de scikit-learn
dit que, quand les données contiennent beaucoup de valeurs extrêmes, centrer-réduire marche mal
et que `RobustScaler` le remplace directement. `MinMaxScaler` garde un usage : un modèle ou un
algorithme qui exige des valeurs dans un intervalle fixe. En production, retiens que le scaler
apprend ses statistiques une fois, sur l'apprentissage : une valeur extrême qui arrive plus tard
ne déforme pas l'échelle, elle sort seulement de l'intervalle appris.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_scalers.py`. Avant de le lancer,
classe les trois scalers du plus fragile au plus solide face à la session à 600 000 ms.

```python
# data_scalers.py : trois façons de mettre à l'échelle, et une seule valeur extrême.
import numpy as np
import pandas as pd
from sklearn.preprocessing import MinMaxScaler, RobustScaler, StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
x = s1[["intervalle_moyen_ms"]].to_numpy(dtype=float)
avec = np.vstack([x, [[600_000.0]]])  # un onglet resté ouvert : 10 minutes entre deux requêtes

def largeur(scaler, donnees):
    z = scaler.fit_transform(donnees)[:3000]  # on ne regarde que les 3000 vraies sessions
    return np.percentile(z, 75) - np.percentile(z, 25)

print("largeur de la moitié centrale des 3000 sessions, après mise à l'échelle")
for nom, scaler in (("StandardScaler", StandardScaler()), ("MinMaxScaler", MinMaxScaler()),
                    ("RobustScaler", RobustScaler())):
    sans, plus = largeur(scaler, x), largeur(scaler, avec)
    print(f"  {nom:15s} sans {sans:.3f}   avec la valeur extrême {plus:.3f}   "
          f"divisée par {sans / plus:.1f}")
```

```bash
lab/mlops/py.sh data_scalers.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
largeur de la moitié centrale des 3000 sessions, après mise à l'échelle
  StandardScaler  sans 1.117   avec la valeur extrême 0.367   divisée par 3.0
  MinMaxScaler    sans 0.114   avec la valeur extrême 0.007   divisée par 16.2
  RobustScaler    sans 1.000   avec la valeur extrême 1.000   divisée par 1.0
```

Les largeurs ne se comparent pas d'un scaler à l'autre, puisque chacun a sa propre unité ; ce
qui se compare, c'est la perte de chacun quand la valeur extrême arrive, le facteur de la
dernière colonne.

## Idée reçue

« `MinMaxScaler` est plus sûr parce qu'il garantit des valeurs entre 0 et 1. » Il ne le
garantit que sur les données d'apprentissage, et c'est précisément ce qui le rend fragile : une
seule valeur extrême dans l'apprentissage fixe le maximum et écrase toutes les autres.

## Relances probables

- **Faut-il retirer les valeurs extrêmes avant ?** Seulement si ce sont des erreurs de mesure.
  Une session de dix minutes peut être réelle ; mieux vaut un scaler qui la supporte, ou une
  transformation logarithmique de la colonne.
- **Un arbre a-t-il besoin d'un scaler ?** Non, une coupure « au-dessus de ce seuil » ne
  dépend pas de l'unité, voir [[data-arbres-echelle]].
- **Où ajuste-t-on le scaler ?** Sur l'apprentissage seul, dans un `Pipeline`, voir
  [[data-pipeline]].

## Sources

- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, « Preprocessing data », section « Standardization » : StandardScaler retire la moyenne et divise par l'écart-type.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#scaling-features-to-a-range — scikit-learn, même page, « Scaling features to a range » : MinMaxScaler ramène chaque colonne entre un minimum et un maximum, souvent 0 et 1.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#scaling-data-with-outliers — scikit-learn, même page, « Scaling data with outliers » : avec beaucoup de valeurs extrêmes, centrer-réduire marche mal, et RobustScaler le remplace directement.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.RobustScaler.html — scikit-learn, RobustScaler : retire la médiane et divise par l'écart interquartile, entre le premier et le troisième quartile, par défaut.
