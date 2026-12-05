---
id: nsup-dbscan
titre: "Comment fonctionne DBSCAN, et que veut dire « bruit » ?"
niveau: 2
tags: [dbscan, densite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les deux réglages, `eps` et `min_samples`, les trois sortes de points, cœur,
bordure et bruit, et le fait qu'on ne donne pas de nombre de groupes. Il vérifie que tu sais ce
que donnent les réglages extrêmes. Confondre le bruit avec une erreur de l'algorithme, ou croire
que `min_samples` ne compte que les voisins, sont les deux pièges courants.

## Réponse en 30 secondes

DBSCAN définit un groupe comme une zone dense. Un point est un point cœur s'il a au moins
`min_samples` points, lui compris, à moins de `eps`. Les points cœurs proches de proche en proche
forment un groupe, de n'importe quelle forme ; un point non cœur mais voisin d'un cœur s'y
rattache, c'est un point de bordure. Tout le reste est du bruit, étiqueté −1 : des points qui ne
sont dans aucune zone assez dense. On ne donne pas de nombre de groupes, on donne une densité. Par
défaut, `eps=0.5` et `min_samples=5` ; un `eps` trop petit met tout en bruit, trop grand fond
tout en un groupe.

## Comprendre

Commence par quatre points sur une ligne, aux positions 0, 1, 2 et 10, avec `eps=1.5`. Le point
1 a deux voisins à moins de 1,5, les points 0 et 2. Le point 0 n'a que le point 1, le point 2
aussi, et le point 10 n'a personne. Avec `min_samples=3`, le labo rend `[0 0 0 -1]` : un groupe
de trois et un bruit. Avec `min_samples=4`, il rend `[-1 -1 -1 -1]`, tout en bruit.

```diagram
type: blocks
caption: Avec eps = 1,5 et min_samples = 3, le point 1 est cœur parce qu'il se compte lui-même ; 0 et 2 s'y rattachent en bordure, 10 reste du bruit.
nodes:
  - {id: a, label: point 0, sub: "bordure", at: [1, 1]}
  - {id: b, label: point 1, sub: "cœur : 3 points, lui compris", at: [2, 1], style: accent}
  - {id: c, label: point 2, sub: "bordure", at: [3, 1]}
  - {id: d, label: point 10, sub: "bruit, étiquette −1", at: [4, 1], style: muted}
edges:
  - a -- b: 1
  - b -- c: 1
```

Ce petit cas tranche une question que beaucoup se posent : `min_samples` compte-t-il le point
lui-même ? Le point 1 n'a que deux voisins, et il est pourtant cœur avec `min_samples=3`. Il se
compte donc lui-même, ce que dit la documentation de l'API : « This includes the point itself ».
Les points 0 et 2 ne sont pas cœurs, mais ils sont à moins de `eps` d'un cœur : ce sont des points
de bordure, rattachés au groupe. Le point 10 n'est ni l'un ni l'autre, c'est du bruit.

Le bruit n'est pas une erreur. C'est la réponse « ce point n'appartient à aucune zone assez dense
», que DBSCAN a le droit de donner, contrairement à k-means qui range chaque point dans un groupe.
Deux points cœurs à moins de `eps` l'un de l'autre sont dans le même groupe, et ainsi de suite de
proche en proche. Un groupe peut donc s'étirer en croissant ou en serpent, tant que la densité se
maintient.

Passe maintenant aux 3000 sessions de la semaine 2 du jeu Bot Hunter, avec cinq mesures
centrées-réduites, c'est-à-dire ramenées à une moyenne de 0 et à un écart-type de 1. Avec
`eps=0.15` et `min_samples=10`, DBSCAN trouve un seul groupe de 45 points cœurs, et 2955 sessions
de bruit. Ce sont les 45 bots furtifs, presque identiques, que l'épisode [[m2b-non-supervise]]
découvre ainsi. Le labo confirme encore la règle du point compté : avec `min_samples=45`, le
groupe existe toujours, car chaque furtif voit les 44 autres plus lui-même ; avec 46, il
disparaît.

Les réglages extrêmes montrent ce que chacun contrôle. À `eps=0.01`, aucune session n'a dix
voisines dans un rayon aussi petit : 3000 sessions en bruit, aucun groupe. À `eps=2.0`, presque
tout se touche : un seul groupe de 2973 sessions, 27 en bruit. Aux valeurs par défaut, `eps=0.5`
et `min_samples=5`, le labo trouve 9 groupes, dont un de 1278 sessions, et 604 en bruit. Monter
`min_samples` exige des zones plus denses ; monter `eps` agrandit le voisinage et fusionne les
groupes.

Le réglage d'`eps` n'est pas un tirage au hasard. On calcule pour chaque point la distance à son
k-ième voisin, avec k égal à `min_samples`, et on cherche le saut dans ces distances triées.
L'épisode le fait : les 45 plus petites distances valent au plus 0,065, la 46e saute à 0,201, et
tout `eps` entre les deux isole exactement les furtifs.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis le résultat du jouet avec
`min_samples=3`, puis le nombre de groupes à `min_samples=46`.

```python
# DBSCAN : réglages par défaut, points cœurs, bruit, et le rôle exact de min_samples.
import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.preprocessing import StandardScaler

p = DBSCAN().get_params()
print({c: p[c] for c in ("eps", "min_samples", "metric")})

jouet = np.array([[0.0], [1.0], [2.0], [10.0]])         # trois points serrés, un isolé
for m in (3, 4):
    print(f"jouet, eps=1.5, min_samples={m} :", DBSCAN(eps=1.5, min_samples=m).fit_predict(jouet))

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])
for eps, m in ((0.01, 10), (0.15, 10), (0.15, 45), (0.15, 46), (0.5, 5), (2.0, 10)):
    db = DBSCAN(eps=eps, min_samples=m).fit(Z)
    lab = db.labels_
    print(f"eps={eps:<4} min_samples={m:<2} : {lab.max() + 1} groupe(s), "
          f"{len(db.core_sample_indices_):4d} cœurs, {np.sum(lab == -1):4d} en bruit, "
          f"plus grand groupe {np.bincount(lab[lab >= 0]).max() if lab.max() >= 0 else 0}")
```

```bash
lab/mlops/py.sh nsup-dbscan.py
```

```console
{'eps': 0.5, 'min_samples': 5, 'metric': 'euclidean'}
jouet, eps=1.5, min_samples=3 : [ 0  0  0 -1]
jouet, eps=1.5, min_samples=4 : [-1 -1 -1 -1]
eps=0.01 min_samples=10 : 0 groupe(s),    0 cœurs, 3000 en bruit, plus grand groupe 0
eps=0.15 min_samples=10 : 1 groupe(s),   45 cœurs, 2955 en bruit, plus grand groupe 45
eps=0.15 min_samples=45 : 1 groupe(s),   45 cœurs, 2955 en bruit, plus grand groupe 45
eps=0.15 min_samples=46 : 0 groupe(s),    0 cœurs, 3000 en bruit, plus grand groupe 0
eps=0.5  min_samples=5  : 9 groupe(s), 2145 cœurs,  604 en bruit, plus grand groupe 1278
eps=2.0  min_samples=10 : 1 groupe(s), 2951 cœurs,   27 en bruit, plus grand groupe 2973
```

`core_sample_indices_` donne les positions des points cœurs. À `eps=0.15`, le groupe compte
autant de sessions que de cœurs : aucun point de bordure, tant les furtifs sont serrés.

## Idée reçue

« Le bruit, ce sont les points que DBSCAN n'a pas su classer. » Le bruit est une réponse : ces
points ne sont dans aucune zone de la densité demandée. Sur Bot Hunter à `eps=0.15`, 2955 sessions
sont du bruit parce que tu as demandé une densité que seuls les furtifs atteignent ; ce sont des
sessions ordinaires, pas des anomalies, voir [[nsup-anomalie]].

## Relances probables

- **Peut-on classer une nouvelle session avec DBSCAN ?** La classe `DBSCAN` n'a pas de méthode
  `predict`, seulement `fit` et `fit_predict` : il faut relancer le calcul ou rattacher soi-même
  la session au point cœur le plus proche, voir [[nsup-kmeans-ou-dbscan]].
- **Un point de bordure peut-il hésiter entre deux groupes ?** Oui, s'il est à moins de `eps`
  de cœurs de deux groupes ; scikit-learn le rattache selon l'ordre de parcours des données, donc
  ce rattachement peut changer si l'on mélange les lignes.
- **Que faire si les groupes ont des densités différentes ?** Un seul `eps` ne convient pas à
  tous ; HDBSCAN, aussi dans scikit-learn, explore toutes les densités à la fois.

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.DBSCAN.html — scikit-learn, DBSCAN : eps vaut 0,5 et min_samples 5 par défaut, min_samples « includes the point itself », le bruit reçoit −1, core_sample_indices_ ; la classe n'offre que fit et fit_predict.
- #link https://scikit-learn.org/stable/modules/clustering.html#dbscan — scikit-learn, guide « Clustering », section « DBSCAN » : points cœurs, points de bordure, bruit, groupes de forme quelconque, et rattachement d'un point de bordure dépendant de l'ordre des données.
- #link https://scikit-learn.org/stable/modules/clustering.html#hdbscan — scikit-learn, guide « Clustering », section « HDBSCAN » : une extension de DBSCAN qui ne suppose plus une densité unique.
