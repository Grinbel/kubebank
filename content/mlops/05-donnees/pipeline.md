---
id: data-pipeline
titre: "Pourquoi ajuster le prétraitement sur l'entraînement seulement, et comment le garantir ?"
niveau: 3
tags: [pipeline, fuite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu vois le prétraitement comme un apprentissage, qui peut lui aussi
tricher. Il attend le mécanisme de la contamination, la réponse outillée, `Pipeline`, et surtout
la nuance : sur beaucoup de jeux, la faute ne change presque rien au score, et c'est
précisément pour cela qu'on l'évite par construction. Dire « j'ai vérifié, l'écart est nul,
donc ce n'est pas grave » inquiète.

## Réponse en 30 secondes

Un scaler, un encodeur ou une sélection de variables apprennent quelque chose des données :
une moyenne, une liste de catégories, les meilleures colonnes. Si on les ajuste sur tout le
fichier avant le découpage, ils ont vu le jeu de test, et le score de validation devient
optimiste. Un `Pipeline` enchaîne préparation et modèle en un seul objet, et chaque appel à
`fit` ajuste toute la chaîne sur les seules données d'apprentissage. Sur mon détecteur de bots,
la faute avec un scaler ne coûte rien, 0,9338 dans les deux cas ; sur du bruit pur avec une
sélection de variables, elle fabrique 0,86 d'exactitude là où le hasard donne 0,50.

## Comprendre

Un scaler a, comme un modèle, une méthode `fit` qui apprend et une méthode `transform` qui
applique. `StandardScaler.fit` retient la moyenne et l'écart-type de chaque colonne ;
`transform` retire cette moyenne et divise par cet écart-type. La documentation de scikit-learn
pose la règle : ces statistiques doivent venir du jeu d'apprentissage seulement, sinon une
information du test influence le modèle. C'est la contamination, la seconde forme de fuite de
données, voir [[data-fuite]].

Le piège classique tient en une ligne : centrer-réduire tout le fichier au début, puis lancer
la validation croisée sur le résultat. La validation croisée découpe le jeu en cinq parts,
apprend sur quatre et juge sur la cinquième, cinq fois. Avec le scaler ajusté avant, chaque
part de validation a contribué à la moyenne qui sert à transformer l'apprentissage.

```diagram
type: sequence
caption: Dans chaque pli, le Pipeline ajuste le scaler sur l'apprentissage, puis se contente de l'appliquer à la validation.
actors: [cross_val_score, Pipeline, StandardScaler, kNN]
steps:
  - cross_val_score => Pipeline: fit(2400 sessions d'apprentissage)
  - Pipeline -> StandardScaler: fit_transform(apprentissage)
  - Pipeline -> kNN: fit(apprentissage transformé)
  - cross_val_score -> Pipeline: predict(600 sessions de validation)
  - Pipeline -> StandardScaler: transform seulement
  - Pipeline -> kNN: predict
  - note StandardScaler: n'a jamais vu la validation
```

Le script mesure ce que coûte la faute dans deux cas. Sur Bot Hunter, avec un scaler et un kNN,
qui classe une session d'après ses cinq voisines les plus proches, les deux F1 sont identiques
au dix-millième : 0,9338. Avec 3 000 sessions, la moyenne apprise sans la part de validation ne
s'écarte que de quelques dizaines de millisecondes de celle des 3 000. Le scaler contaminé et
le scaler propre font presque la même transformation.

Le second cas reprend un exemple de la documentation de scikit-learn, qui le montre sur un seul
découpage ; le script le rejoue en validation croisée. Le jeu compte 200 lignes, 10 000
colonnes de bruit pur et des étiquettes tirées à pile ou face. Aucun modèle honnête ne peut y
dépasser une exactitude d'environ 0,5, l'exactitude étant la part de réponses justes. L'étape apprise est une sélection de variables, `SelectKBest`, qui garde les
25 colonnes les plus liées à l'étiquette. Faite sur toutes les lignes avant le découpage, elle
choisit les colonnes qui, par hasard, collent le mieux aux étiquettes de validation aussi : la
régression logistique qui suit atteint 0,86. Dans le `Pipeline`, elle rend le 0,50 attendu.

La différence entre les deux cas tient à la quantité d'information que l'étape retient. Deux
statistiques par colonne sur 3 000 lignes ne disent presque rien de 600 lignes de validation ;
un choix parmi 10 000 colonnes sur 200 lignes dit tout. Le danger est donc que la faute est
invisible là où elle ne coûte rien, et qu'on garde l'habitude jusqu'au jour où elle coûte.
Le `Pipeline` règle la question par construction : il n'expose qu'un `fit` et un `predict`, et
la validation croisée, la recherche d'hyperparamètres et la production appellent toujours la
chaîne entière. En production, un seul objet sérialisé contient la préparation et le modèle,
ce qui évite aussi de rejouer à la main une préparation différente de celle de l'apprentissage.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_pipeline.py`. Avant de le lancer,
prédis lequel des deux cas montre un écart, et de combien.

```python
# data_pipeline.py : la préparation ajustée avant le découpage, contre le Pipeline.
import numpy as np
import pandas as pd
from sklearn.feature_selection import SelectKBest
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

plis = StratifiedKFold(5, shuffle=True, random_state=0)

# 1. Bot Hunter : un scaler, 3000 sessions.
s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
X, y = s1[["clics_par_min", "linearite_souris", "intervalle_moyen_ms"]], s1["est_bot"]
faute = cross_val_score(KNeighborsClassifier(5), StandardScaler().fit_transform(X), y,
                        cv=plis, scoring="f1").mean()
propre = cross_val_score(make_pipeline(StandardScaler(), KNeighborsClassifier(5)), X, y,
                         cv=plis, scoring="f1").mean()
print(f"Bot Hunter, scaler   avant le découpage F1 {faute:.4f}   dans le Pipeline F1 {propre:.4f}")

# 2. Du bruit pur : 200 lignes, 10 000 colonnes, étiquettes à pile ou face.
rng = np.random.RandomState(42)
B, b = rng.standard_normal((200, 10000)), rng.choice(2, 200)
faute = cross_val_score(LogisticRegression(), SelectKBest(k=25).fit_transform(B, b), b,
                        cv=plis, scoring="accuracy").mean()
propre = cross_val_score(make_pipeline(SelectKBest(k=25), LogisticRegression()), B, b,
                         cv=plis, scoring="accuracy").mean()
print(f"bruit pur, sélection avant le découpage exactitude {faute:.2f}   dans le Pipeline {propre:.2f}")
```

```bash
lab/mlops/py.sh data_pipeline.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
Bot Hunter, scaler   avant le découpage F1 0.9338   dans le Pipeline F1 0.9338
bruit pur, sélection avant le découpage exactitude 0.86   dans le Pipeline 0.50
```

La documentation fait le même essai avec un seul découpage et un autre modèle, et obtient 0,76
au lieu de 0,5. Le chiffre exact dépend du modèle et du découpage ; l'écart, lui, se reproduit
à chaque fois.

## Idée reçue

« J'ai comparé les deux versions et l'écart est nul, donc je peux garder mon script. » L'écart
est nul pour ce jeu et cette étape. Le jour où tu ajoutes une sélection de variables, un
encodeur appris sur une colonne rare ou une imputation, la même structure de code fuit, et
aucun score ne te prévient.

## Relances probables

- **Comment appliquer une préparation différente selon les colonnes ?** Avec un
  `ColumnTransformer`, placé dans le `Pipeline` : un scaler pour les mesures, un encodeur pour
  le pays, voir [[data-categorielles]].
- **Et une colonne calculée par ma propre fonction ?** `FunctionTransformer` en fait une étape
  du `Pipeline`, calculée de la même façon à l'apprentissage et en production ; l'épisode
  [[m4-donnees]] s'en sert pour la colonne de régularité.
- **Le `Pipeline` protège-t-il de toutes les fuites ?** Non : il protège de la contamination
  par la préparation. Une colonne qui porte l'étiquette, comme un identifiant renuméroté, passe
  à travers, voir [[data-test-de-fuite]].

## Sources

- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage-during-pre-processing — scikit-learn, « Common pitfalls », section « Data leakage during pre-processing » : les statistiques de prétraitement s'apprennent sur l'apprentissage seul ; l'exemple de la sélection de 25 colonnes parmi 10 000 colonnes de bruit, 0,76 d'exactitude avec la faute.
- #link https://scikit-learn.org/stable/modules/compose.html#pipeline — scikit-learn, « Pipelines and composite estimators », section « Pipeline » : un seul `fit` pour toute la chaîne, et la sécurité d'empêcher les statistiques du test de fuir dans le modèle en validation croisée.
- #link https://scikit-learn.org/stable/modules/compose.html#column-transformer — scikit-learn, même page, « ColumnTransformer for heterogeneous data » : une préparation différente par groupe de colonnes, à l'intérieur du Pipeline.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.feature_selection.SelectKBest.html — scikit-learn, SelectKBest : garde les k colonnes au meilleur score, appris par `fit`.
