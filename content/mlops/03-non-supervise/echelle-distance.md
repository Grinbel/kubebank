---
id: nsup-echelle-distance
titre: "Pourquoi faut-il mettre les colonnes à l'échelle avant un clustering ?"
niveau: 2
tags: [distance, echelle]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre le mécanisme : la distance additionne des écarts au carré, donc la colonne
aux plus grands nombres décide seule. Il attend le remède, centrer-réduire, et la façon de le
faire sans fuite en production. Répondre « pour que l'algorithme converge mieux » montre qu'on a
appris la règle sans sa cause.

## Réponse en 30 secondes

k-means et DBSCAN rangent les points selon la distance euclidienne : pour chaque colonne, l'écart
entre deux points au carré, puis la somme et la racine. Une colonne qui varie de quelques milliers
de millisecondes écrase une colonne qui varie entre 0 et 1, et les groupes ne suivent plus que
l'unité choisie. Sur Bot Hunter, le même intervalle exprimé en millisecondes ou en minutes donne
deux rangements complètement différents. Centrer-réduire chaque colonne, c'est-à-dire retirer sa
moyenne et diviser par son écart-type, rend le résultat indépendant de l'unité.

## Comprendre

Prends deux colonnes de la semaine 2 du jeu Bot Hunter : l'intervalle moyen entre deux requêtes
et la linéarité de la souris, qui vaut 1 pour un trajet en ligne droite. Leur écart-type, la
mesure de combien les valeurs s'éloignent en général de leur moyenne, vaut 3686 pour l'intervalle
en millisecondes et 0,274 pour la linéarité. Un écart typique entre deux sessions se compte donc
en milliers d'un côté, en dixièmes de l'autre.

La distance euclidienne entre deux sessions additionne le carré de l'écart sur chaque colonne,
puis en prend la racine. Un écart de 3000 millisecondes pèse 9 millions une fois au carré ; un
écart de 0,3 en linéarité pèse 0,09. La linéarité ne compte plus. L'épisode [[m2b-non-supervise]]
l'a chiffré sur cinq colonnes : entre un bot furtif et un humain, les deux colonnes en
millisecondes font 100 % de la distance au carré.

Le labo pousse l'expérience un cran plus loin, avec k-means à k = 3. En millisecondes, les trois
groupes sont trois tranches d'intervalle, de 170 à 5284, de 5291 à 10688 et de 10729 à 31057
millisecondes, et chacun garde toutes les linéarités de 0,09 à 1. Le script divise alors la même
colonne par 60000 pour l'exprimer en minutes. Son écart-type tombe à 0,061, sous celui de la
linéarité, et k-means change d'avis : les trois groupes deviennent trois tranches de linéarité,
de 0,09 à 0,46, de 0,46 à 0,78 et de 0,76 à 1, chacune avec presque tous les intervalles.

Rien n'a changé dans les sessions. Seule l'unité d'une colonne a bougé, et le rangement a basculé
d'une colonne à l'autre. Un résultat qui dépend d'un choix d'unité arbitraire ne décrit pas les
données ; il décrit ce choix.

```diagram
type: blocks
caption: Le même intervalle, en millisecondes ou en minutes, fait basculer k-means d'une colonne à l'autre ; centrées-réduites, les deux unités donnent les mêmes groupes.
nodes:
  - {id: ms, label: intervalle en ms, sub: "écart-type 3686", at: [1, 1], style: ext}
  - {id: min, label: intervalle en minutes, sub: "écart-type 0,061", at: [1, 2], style: ext}
  - {id: g1, label: tranches d'intervalle, sub: "linéarité ignorée", at: [3, 1], style: muted}
  - {id: g2, label: tranches de linéarité, sub: "intervalle ignoré", at: [3, 2], style: muted}
  - {id: sc, label: StandardScaler, sub: "écart-type 1 partout", at: [2, 3], style: accent}
  - {id: g3, label: mêmes 3 groupes, sub: "425, 1104, 1471", at: [3, 3]}
edges:
  - ms -> g1: brut
  - min -> g2: brut
  - min -> sc
  - sc -> g3
```

Centrer-réduire, ce que fait `StandardScaler`, remplace chaque valeur par son écart à la moyenne
de la colonne, divisé par l'écart-type de la colonne. Chaque colonne devient sans unité, centrée
sur 0, d'écart-type 1. Diviser l'intervalle par 60000 divise aussi sa moyenne et son écart-type
par 60000, si bien que la valeur centrée-réduite ne change pas. Le labo le confirme : en
millisecondes comme en minutes, k-means trouve les trois mêmes groupes, de 425, 1104 et 1471
sessions.

Deux précautions viennent avec. D'abord, la moyenne et l'écart-type sont appris sur les données
d'apprentissage, puis appliqués tels quels aux données nouvelles ; en production, on range le
`StandardScaler` dans le même `Pipeline` que le modèle, l'objet scikit-learn qui enchaîne la
préparation et le modèle et apprend les deux ensemble, pour ne jamais les recalculer sur le
trafic du jour par erreur. Ensuite, centrer-réduire donne à chaque colonne le même poids ; si une
colonne compte plus pour le métier, c'est une décision à prendre consciemment, pas un hasard
d'unité.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis quelle colonne découpera les groupes en
minutes, avant et après la mise à l'échelle.

```python
# La même donnée en millisecondes ou en minutes : k-means ne fait plus les mêmes groupes.
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
s2["intervalle_moyen_min"] = s2["intervalle_moyen_ms"] / 60000      # même mesure, autre unité

for unite in ("intervalle_moyen_ms", "intervalle_moyen_min"):
    X = s2[[unite, "linearite_souris"]]
    print(f"--- {unite} : écarts-types {X.std().round(3).to_list()}")
    for nom, M in (("brut", X), ("centré-réduit", StandardScaler().fit_transform(X))):
        s2["g"] = KMeans(n_clusters=3, n_init=10, random_state=0).fit_predict(M)
        t = s2.groupby("g").agg(sessions=("g", "size"),
                                interv_ms=("intervalle_moyen_ms", lambda v: f"{v.min()}-{v.max()}"),
                                linearite=("linearite_souris", lambda v: f"{v.min()}-{v.max()}"))
        print(f"{nom:14s}", " | ".join(f"{r.sessions} : {r.interv_ms} ms, lin {r.linearite}"
                                       for r in t.sort_values("sessions").itertuples()))
```

```bash
lab/mlops/py.sh nsup-echelle.py
```

```console
--- intervalle_moyen_ms : écarts-types [3685.806, 0.274]
brut           274 : 10729-31057 ms, lin 0.092-1.0 | 1212 : 5291-10688 ms, lin 0.097-1.0 | 1514 : 170-5284 ms, lin 0.094-1.0
centré-réduit  425 : 8091-31057 ms, lin 0.092-1.0 | 1104 : 170-10299 ms, lin 0.688-1.0 | 1471 : 246-9978 ms, lin 0.094-0.743
--- intervalle_moyen_min : écarts-types [0.061, 0.274]
brut           853 : 334-23068 ms, lin 0.092-0.461 | 920 : 246-23856 ms, lin 0.459-0.775 | 1227 : 170-31057 ms, lin 0.764-1.0
centré-réduit  425 : 8091-31057 ms, lin 0.092-1.0 | 1104 : 170-10299 ms, lin 0.688-1.0 | 1471 : 246-9978 ms, lin 0.094-0.743
```

Chaque groupe est décrit par sa taille et les bornes de ses deux colonnes, toujours affichées en
millisecondes pour comparer. Les deux lignes « centré-réduit » sont identiques au caractère près.

## Idée reçue

« La mise à l'échelle sert à accélérer l'algorithme. » Pour un clustering, elle change le
résultat lui-même : sans elle, les groupes suivent l'unité de la plus grande colonne. Le labo
l'a montré : en millisecondes, des tranches d'intervalle ; en minutes, des tranches de
linéarité ; centrées-réduites, les mêmes groupes dans les deux unités.

## Relances probables

- **`StandardScaler` ou `MinMaxScaler` ?** `MinMaxScaler` ramène chaque colonne entre 0 et 1 à
  partir de son minimum et de son maximum, donc une seule valeur extrême comprime toutes les autres. La moyenne et
  l'écart-type souffrent aussi des valeurs extrêmes ; quand il y en a beaucoup, la documentation
  conseille `RobustScaler`, fondé sur des estimations plus robustes du centre et de l'étendue.
- **Tous les modèles ont-ils besoin d'une mise à l'échelle ?** Ceux qui mesurent des distances,
  oui : k-means, DBSCAN, les k plus proches voisins. Un arbre de décision coupe une colonne à la
  fois sur un seuil, et un changement d'unité déplace le seuil sans changer les coupes.
- **Où apprendre la moyenne et l'écart-type ?** Sur les seules données d'apprentissage, dans un
  `Pipeline`, puis on les applique telles quelles aux données nouvelles.

## Sources

- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, guide « Preprocessing data », section « Standardization » : retirer la moyenne de chaque colonne et diviser par son écart-type ; une colonne de variance bien plus grande domine les estimateurs qui en dépendent ; MinMaxScaler comme autre échelle.
- #link https://scikit-learn.org/stable/modules/clustering.html#k-means — scikit-learn, guide « Clustering », section « K-means » : l'inertie, somme des distances euclidiennes au carré à son centre.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#scaling-data-with-outliers — scikit-learn, guide « Preprocessing data », section « Scaling data with outliers » : avec beaucoup de valeurs extrêmes, la moyenne et la variance fonctionnent mal, RobustScaler les remplace.
- #link https://scikit-learn.org/stable/common_pitfalls.html#inconsistent-preprocessing — scikit-learn, « Common pitfalls », section « Inconsistent preprocessing » : appliquer aux données nouvelles la transformation apprise sur l'apprentissage, de préférence dans un Pipeline.
