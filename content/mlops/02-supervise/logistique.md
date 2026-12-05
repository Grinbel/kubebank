---
id: sup-logistique
titre: "Comment une régression logistique prend-elle sa décision ?"
niveau: 2
tags: [logistique, classification]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre la mécanique, pas une définition : somme pondérée, sigmoïde,
probabilité, seuil. Il vérifie aussi que tu sais que ce modèle, malgré son nom, sert à
classer, et que sa frontière est une droite. Dire « c'est une régression, donc elle prédit
un nombre » est la réponse qui inquiète.

## Réponse en 30 secondes

La régression logistique calcule un score, qui est une somme pondérée des colonnes plus un
point de départ. Elle passe ce score dans la sigmoïde, une courbe en S qui le ramène entre 0
et 1, et lit le résultat comme la probabilité d'être un bot. Au-dessus de 0,5, c'est-à-dire
pour un score positif, elle répond « bot ». Malgré son nom, c'est donc un classifieur. Sur
deux colonnes du détecteur, tout le modèle tient en trois nombres, et je peux refaire sa
décision à la main : pour la session 4870059, le score vaut +3,264 et la probabilité 0,963,
exactement ce que renvoie `predict_proba`.

## Comprendre

Prends le modèle entraîné sur les 3000 sessions de la semaine 1 avec deux colonnes : la
vitesse de clic, `clics_par_min`, et la linéarité de la souris, `linearite_souris`, qui
vaut 1 quand le pointeur va en ligne droite. Après entraînement, le modèle se résume à trois
nombres : un point de départ b = −6,583, un poids de +1,958 pour la vitesse et un poids de
+1,223 pour la linéarité.

```diagram
type: blocks
caption: La décision est une addition passée dans une courbe en S, puis comparée à 0,5 ; un score positif veut dire bot.
nodes:
  - {id: x, label: colonnes, sub: "vitesse 70,3 ; linéarité 0,916", at: [1, 1], style: ext}
  - {id: cr, label: centrer-réduire, sub: "+4,094 et +1,497", at: [2, 1]}
  - {id: somme, label: somme pondérée, sub: "−6,583 + 1,958 × 4,094 + 1,223 × 1,497", at: [3, 1], w: 2}
  - {id: sig, label: sigmoïde, sub: "score +3,264 → 0,963", at: [4, 2], style: accent}
  - {id: seuil, label: "seuil 0,5", sub: "0,963 > 0,5 : bot", at: [3, 2]}
edges:
  - x -> cr
  - cr -> somme
  - somme -> sig
  - sig -> seuil
```

Première étape, le pipeline du script, qui enchaîne `StandardScaler` puis
`LogisticRegression`, **centre et réduit** chaque colonne : il remplace chaque valeur
par son écart à la moyenne de la colonne, compté en écarts-types. L'écart-type mesure la
dispersion d'une colonne, l'écart typique entre une valeur et la moyenne. Ici, la vitesse
moyenne vaut 11,915 clics par minute avec un écart-type de 14,261. La session 4870059, à
70,3 clics par minute, se trouve donc à +4,094 écarts-types de la moyenne.

Deuxième étape, le **score**, une somme pondérée. En mots : le point de départ, plus le
poids de la vitesse multiplié par la vitesse centrée-réduite, plus le poids de la linéarité
multiplié par la linéarité centrée-réduite. Pour la session 4870059, cela donne −6,583 plus
1,958 fois 4,094 plus 1,223 fois 1,497, soit +3,264. Le score peut valoir n'importe quel
nombre, positif ou négatif.

Troisième étape, la **sigmoïde** transforme ce score en probabilité. Sa formule est
p = 1 / (1 + e^(−score)), où e vaut environ 2,718. En mots : un score très négatif donne
presque 0, un score nul donne exactement 0,5, un score très positif donne presque 1. Le
score de +3,264 donne 0,963. Le modèle répond « bot » quand la probabilité dépasse 0,5, donc
quand le score est positif.

Le nom trompe parce qu'il vient des statistiques : le modèle fait bien une régression,
mais sur la probabilité, qu'il estime par la courbe logistique. scikit-learn le range parmi
les modèles linéaires de classification, et sa méthode `predict` renvoie une classe, 0 ou 1.

La conséquence géométrique est forte. Dans le plan vitesse contre linéarité, les points où
le score vaut exactement zéro forment une droite, puisque le score est une somme pondérée.
Cette droite est la frontière du modèle : d'un côté bot, de l'autre humain. La logistique ne
sait dessiner que cela. Elle rate donc les bots rapides les moins rapides, comme la session
4873021, un vrai bot à 38,9 clics par minute qui reçoit 0,306.

Reste l'entraînement. Il choisit b et les poids qui donnent les meilleures probabilités sur
les sessions d'apprentissage, avec un frein qui empêche les poids de grandir sans limite.
Ce frein, la régularisation, se règle par `C`, qui vaut 1.0 par défaut ; l'épisode
[[m3-performance]] l'explique. Le paramètre `penalty`, encore présent dans beaucoup
d'exemples, est déprécié depuis scikit-learn 1.8 au profit de `C` et `l1_ratio`.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/logistique.py`. Pour la session 4813635, à 37,3 clics
par minute et une linéarité de 0,843, prédis le signe du score avant de lancer.

```python
import json
import math

import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
DEUX = ["clics_par_min", "linearite_souris"]
modele = make_pipeline(StandardScaler(), LogisticRegression()).fit(s1[DEUX], s1["est_bot"])
centre, logit = modele[0], modele[1]
b, (w1, w2) = logit.intercept_[0], logit.coef_[0]
print(f"b = {b:+.3f}, w_vitesse = {w1:+.3f}, w_linearite = {w2:+.3f}")
print(f"moyennes {centre.mean_.round(3)}, écarts-types {centre.scale_.round(3)}")

for sid in (4813635, 4873021, 4870059):
    x = s1.loc[s1["session_id"] == sid, DEUX]
    z1, z2 = centre.transform(x)[0]
    score = b + w1 * z1 + w2 * z2
    p_main = 1 / (1 + math.exp(-score))
    p_sk = modele.predict_proba(x)[0, 1]
    print(f"\nsession {sid} : vitesse {x.iloc[0, 0]}, linéarité {x.iloc[0, 1]}")
    print(f"  centrées-réduites : {z1:+.3f} et {z2:+.3f}")
    print(f"  score = {b:+.3f} {w1:+.3f} x {z1:+.3f} {w2:+.3f} x {z2:+.3f} = {score:+.3f}")
    print(f"  à la main : {p_main:.4f} ; predict_proba : {p_sk:.4f} ; predict : {modele.predict(x)[0]}")
```

```bash
lab/mlops/py.sh mes-scripts/logistique.py
```

```console
b = -6.583, w_vitesse = +1.958, w_linearite = +1.223
moyennes [11.915  0.56 ], écarts-types [14.261  0.238]

session 4813635 : vitesse 37.3, linéarité 0.843
  centrées-réduites : +1.780 et +1.190
  score = -6.583 +1.958 x +1.780 +1.223 x +1.190 = -1.642
  à la main : 0.1621 ; predict_proba : 0.1621 ; predict : 0

session 4873021 : vitesse 38.9, linéarité 0.96
  centrées-réduites : +1.892 et +1.682
  score = -6.583 +1.958 x +1.892 +1.223 x +1.682 = -0.821
  à la main : 0.3056 ; predict_proba : 0.3056 ; predict : 0

session 4870059 : vitesse 70.3, linéarité 0.916
  centrées-réduites : +4.094 et +1.497
  score = -6.583 +1.958 x +4.094 +1.223 x +1.497 = +3.264
  à la main : 0.9632 ; predict_proba : 0.9632 ; predict : 1
```

Le calcul à la main et `predict_proba` donnent les mêmes quatre décimales pour les trois
sessions : le modèle ne fait rien d'autre que cette addition et cette courbe. La session
4813635, un humain qui clique vite, garde un score négatif, −1,642, donc « humain ». La
session 4873021 est un bot que le modèle rate, avec un score de −0,821. La session 4870059,
un bot rapide, passe largement au-dessus de zéro.

## Idée reçue

« La probabilité que donne le modèle est la vraie probabilité d'être un bot. » Ce n'est
qu'une estimation, et elle dépend du frein de régularisation, de la proportion de bots dans
l'apprentissage et de la forme droite imposée par le modèle. Une probabilité de 0,30 ne veut
pas dire que 30 % des sessions de ce genre sont des bots tant qu'on ne l'a pas vérifié sur
des sessions neuves ; ce contrôle s'appelle l'étalonnage.

## Relances probables

- **Pourquoi un seuil de 0,5 ?** C'est celui de `predict`, qui répond la classe la plus
  probable. Rien n'oblige à le garder : avec 4 % de bots, baisser le seuil attrape plus de
  bots au prix de plus de fausses alertes, et ce réglage se décide sur un jeu de
  validation, voir [[m3-performance]].
- **Que lit-on dans un coefficient ?** Son signe dit dans quel sens la colonne pousse et sa
  taille de combien le score bouge pour un écart-type de plus, à condition que les colonnes
  soient centrées-réduites, voir [[sup-coefficients]].
- **Que faire si les classes ne sont pas séparables par une droite ?** Ajouter des colonnes
  calculées, comme un produit de deux colonnes, ou changer de modèle, par exemple pour une
  forêt, voir [[sup-frontiere]].

## Sources

- #link https://scikit-learn.org/stable/modules/linear_model.html#logistic-regression — scikit-learn, guide « Linear Models », « Logistic regression » : modèle linéaire de classification malgré son nom, probabilités données par la fonction logistique, régularisation appliquée par défaut.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, `LogisticRegression` : `C=1.0` par défaut, inverse de la force de régularisation ; `penalty` déprécié en 1.8, retiré en 1.10, remplacé par `C` et `l1_ratio` ; attributs `coef_` et `intercept_`.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, guide « Preprocessing data », « Standardization » : `StandardScaler` retire la moyenne et divise par l'écart-type de chaque colonne.
- #link https://scikit-learn.org/stable/modules/calibration.html — scikit-learn, guide « Probability calibration » : la probabilité prédite par un classifieur n'est pas toujours la fréquence observée ; on la contrôle par une courbe d'étalonnage.
