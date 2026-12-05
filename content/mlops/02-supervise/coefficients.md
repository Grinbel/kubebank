---
id: sup-coefficients
titre: "Comment lire les coefficients d'une régression logistique, et quel piège faut-il éviter ?"
niveau: 2
tags: [logistique, interpretabilite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire un coefficient, signe et taille, et surtout que tu connais
ses deux pièges : l'unité de la colonne et les colonnes corrélées. Classer les colonnes par
la taille de coefficients bruts, ou conclure qu'une colonne pousse vers humain parce que son
coefficient est négatif dans un modèle chargé de colonnes redondantes, inquiète.

## Réponse en 30 secondes

Le signe d'un coefficient dit dans quel sens la colonne pousse le score, vers bot s'il est
positif. Sa taille dit de combien le score bouge quand la colonne augmente d'une unité. Le
premier piège est donc l'unité : passer un intervalle de millisecondes en secondes multiplie
son coefficient par mille environ. On ne compare des coefficients qu'après avoir centré-réduit les
colonnes. Le second piège, ce sont les colonnes corrélées : deux colonnes qui disent presque
la même chose se partagent le poids, et le frein de régularisation peut même changer le
signe. Sur le détecteur, l'intervalle moyen vaut −0,317 avec le frein et +1,054 sans.

## Comprendre

Entraîne la logistique sur les quatre mesures de comportement de la semaine 1 : vitesse de
clic, intervalle moyen entre requêtes en millisecondes, écart-type de ces intervalles, et
linéarité de la souris, entre 0 et 1. Sans mise à l'échelle, la linéarité reçoit 3,1157 et
l'intervalle moyen 0,0004. Faut-il en conclure que la linéarité compte des milliers de fois plus ?

Non, parce qu'un coefficient se lit « par unité ». Une linéarité qui monte d'une unité passe
de 0 à 1, toute son étendue. Un intervalle qui monte d'une unité gagne une milliseconde,
une variation infime. Exprime le même intervalle en secondes, et son coefficient brut passe
à +0,4180, près de mille fois plus. Le modèle n'a presque pas changé d'avis, seule l'unité a
changé ; le petit écart avec mille vient du frein de régularisation, décrit plus bas, qui ne
pèse pas pareil selon l'unité. La taille d'un
coefficient brut mélange donc l'importance de la colonne et le choix de son unité.

Le remède est de **centrer-réduire** chaque colonne avant l'entraînement, c'est-à-dire de
la remplacer par son écart à la moyenne compté en écarts-types. L'écart-type mesure la
dispersion typique d'une colonne autour de sa moyenne. Chaque coefficient se lit alors
« pour un écart-type de plus », une variation comparable d'une colonne à l'autre. Sur le
labo, la vitesse reçoit 1,603, la linéarité 1,636, l'écart-type des intervalles −1,122 et
l'intervalle moyen −0,317. Les deux premières poussent vers bot, les deux autres vers
humain.

Le second piège est plus sournois. Deux colonnes sont **corrélées** quand elles montent et
descendent ensemble ; la corrélation, notée de −1 à 1, mesure cette ressemblance, 1 voulant
dire que l'une se déduit exactement de l'autre par une multiplication et un décalage. Ajoute au modèle un jumeau bruité de la
vitesse, corrélé à 0,999. Le poids de la vitesse, 1,603, se partage entre les deux : 0,788
pour l'original et 0,841 pour le jumeau. Lire un seul de ces coefficients ferait croire que
la vitesse compte deux fois moins.

La régularisation change aussi la lecture. Ce frein, réglé par `C`, pénalise les grands
coefficients ; face à deux colonnes redondantes, il répartit le poids entre elles, ce qui
rend les coefficients plus stables mais plus petits. Les deux intervalles du détecteur sont
corrélés à 0,883. Sans frein, avec `C=np.inf`, l'intervalle moyen reçoit +1,054 et
l'écart-type −2,976 : les deux se compensent. Avec le frein par défaut, `C=1`, l'intervalle
moyen tombe à −0,317. Le signe s'est inversé sans que les données changent.

Un coefficient se lit donc toujours « toutes les autres colonnes égales par ailleurs ».
Quand deux colonnes ne bougent jamais séparément dans les données, cette phrase décrit une
situation qui n'existe pas, et le coefficient isolé n'a plus de sens. On lit alors le
groupe de colonnes ensemble, ou on en retire une.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/coefficients.py`. Prédis ce que devient le coefficient
de l'intervalle moyen quand on le passe en secondes, puis quand on retire le frein.

```python
import json

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
y = s1["est_bot"]

def coefs(X, centrer=True, C=1.0):
    logit = LogisticRegression(C=C, max_iter=10000)
    m = make_pipeline(StandardScaler(), logit) if centrer else logit
    m.fit(X, y)
    return pd.Series(logit.coef_[0], index=X.columns)

print("1. Mêmes colonnes, sans puis avec mise à l'échelle")
print(pd.DataFrame({"brut": coefs(s1[QUATRE], False),
                    "centre_reduit": coefs(s1[QUATRE])}).round(4).to_string())

X = s1[QUATRE].copy()
X["intervalle_moyen_ms"] /= 1000
print(f"\n2. intervalle_moyen en secondes, brut : {coefs(X, False)['intervalle_moyen_ms']:+.4f}")

X = s1[QUATRE].copy()
X["clics_jumeau"] = X["clics_par_min"] + np.random.default_rng(0).normal(0, 0.5, len(X))
print(f"\n3. Avec un jumeau bruité de la vitesse (corrélation "
      f"{X['clics_par_min'].corr(X['clics_jumeau']):.3f}), centré-réduit")
print(coefs(X).round(3).to_string())

r = s1["intervalle_moyen_ms"].corr(s1["intervalle_ecart_type_ms"])
print(f"\n4. Sans frein (C=np.inf), centré-réduit ; corrélation des deux intervalles {r:.3f}")
print(pd.DataFrame({"C=1": coefs(s1[QUATRE]), "C=inf": coefs(s1[QUATRE], C=np.inf)}).round(3).to_string())
```

```bash
lab/mlops/py.sh mes-scripts/coefficients.py
```

```console
1. Mêmes colonnes, sans puis avec mise à l'échelle
                            brut  centre_reduit
clics_par_min             0.1209         1.6032
intervalle_moyen_ms       0.0004        -0.3168
intervalle_ecart_type_ms -0.0007        -1.1215
linearite_souris          3.1157         1.6357

2. intervalle_moyen en secondes, brut : +0.4180

3. Avec un jumeau bruité de la vitesse (corrélation 0.999), centré-réduit
clics_par_min               0.788
intervalle_moyen_ms        -0.313
intervalle_ecart_type_ms   -1.088
linearite_souris            1.607
clics_jumeau                0.841

4. Sans frein (C=np.inf), centré-réduit ; corrélation des deux intervalles 0.883
                            C=1  C=inf
clics_par_min             1.603  1.571
intervalle_moyen_ms      -0.317  1.054
intervalle_ecart_type_ms -1.122 -2.976
linearite_souris          1.636  1.745
```

Le bloc 1 montre déjà une surprise : l'intervalle moyen est positif en brut, +0,0004, et
négatif après mise à l'échelle, −0,3168. Le frein ne pèse pas pareil sur des colonnes
d'échelles différentes, donc les deux modèles ne sont pas le même modèle à une unité près.
Le bloc 4 en donne la cause : sans frein, l'intervalle moyen est positif, et c'est la
corrélation avec l'écart-type qui rend son signe instable.

## Idée reçue

« Un coefficient négatif prouve que la colonne fait baisser le risque. » Il prouve seulement
que, dans ce modèle, avec ces autres colonnes et ce frein, augmenter la colonne seule fait
baisser le score. Sur le détecteur, l'intervalle moyen change de signe selon `C`. Avant de
raconter une histoire sur une colonne, on vérifie ses corrélations et on la retire pour voir
si le score du modèle bouge vraiment.

## Relances probables

- **Comment repérer des colonnes corrélées ?** La méthode `corr` de pandas donne la matrice
  des corrélations deux à deux. Quand elle est forte, comme 0,883 entre les deux intervalles
  du détecteur, on lit les coefficients du groupe ensemble ou on garde une seule colonne.
- **La mise à l'échelle change-t-elle les prédictions ?** Sans frein, presque pas : seuls les
  coefficients changent d'unité. Avec le frein, oui, puisque la pénalité porte sur des
  coefficients qui n'ont plus la même taille, comme le montre le bloc 1.
- **Existe-t-il une mesure d'importance qui ne dépend pas de l'unité ?** L'importance par
  permutation mesure la perte de score quand on mélange une colonne, quelle que soit son
  unité, voir [[sup-importance]].

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, `LogisticRegression` : `C` est l'inverse de la force de régularisation, `C=np.inf` donne une régression logistique sans pénalité ; `penalty` est déprécié depuis 1.8.
- #link https://scikit-learn.org/stable/auto_examples/inspection/plot_linear_model_coefficient_interpretation.html — scikit-learn, exemple « Common pitfalls in the interpretation of coefficients of linear models » : on ne compare pas des coefficients de colonnes aux unités différentes ; les coefficients de deux colonnes corrélées varient fortement, et la régularisation partage le poids entre elles.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, guide « Preprocessing data », « Standardization » : `StandardScaler` centre chaque colonne et la divise par son écart-type ; les termes de régularisation des modèles linéaires supposent des colonnes centrées et de variance comparable.
- #link https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.corr.html — pandas, `DataFrame.corr` : corrélation deux à deux des colonnes, par défaut celle de Pearson.
