---
id: nsup-kmeans-ou-dbscan
titre: "k-means ou DBSCAN : lequel choisir, et quand ?"
niveau: 3
tags: [clustering, choix]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une décision argumentée par la forme des groupes, la présence de bruit, la
connaissance du nombre de groupes et l'usage en production. Il attend aussi la limite de DBSCAN
quand les densités diffèrent, et une alternative. Répondre « DBSCAN, parce qu'il est plus récent
» ou « k-means, parce qu'il est plus simple » ne dit rien du problème.

## Réponse en 30 secondes

k-means découpe tout l'espace en k régions autour de centres : il convient quand on veut une
partition complète en un nombre de segments choisi, avec des groupes à peu près ronds, et il sait
classer une nouvelle observation. DBSCAN cherche des zones denses de forme quelconque, laisse le
reste en bruit et ne demande pas de k : il convient pour isoler un amas serré ou écarter les
points perdus. Sur Bot Hunter, k-means noie les 45 bots furtifs dans 1273 sessions, DBSCAN les
isole exactement. Mais un seul `eps` ne sert qu'une densité ; quand elles diffèrent, HDBSCAN,
qui explore toutes les densités, s'y adapte mieux.

## Comprendre

Le labo lance quatre réglages sur la même donnée, les 3000 sessions de la semaine 2 du jeu Bot
Hunter, avec cinq mesures centrées-réduites. Il suit à chaque fois le groupe où tombent les 45
bots furtifs, ces sessions presque identiques qui rejouent une session humaine.

k-means avec k = 5 range toutes les sessions, aucune en bruit, et met les furtifs dans un groupe de
1273 sessions. k-means cherche à faire baisser l'inertie, la somme des distances au carré entre
chaque point et son centre. Un petit amas serré au milieu d'un grand nuage ajoute très peu
d'inertie ; lui donner son propre centre en fait gagner moins que de couper une grande région
dispersée. k-means ne voit donc pas les petits groupes denses, quel que soit k, voir
[[nsup-choisir-k]].

DBSCAN avec `eps=0.15` et `min_samples=10` trouve un seul groupe, celui des 45 furtifs, et met les
2955 autres sessions en bruit. Il définit un groupe comme une zone où chaque point a assez de
voisins proches, voir [[nsup-dbscan]]. C'est la bonne définition pour des copies d'une même
session. Mais ce réglage ne décrit rien d'autre : utilisateurs à la souris, au doigt, gros
cliqueurs, tout est bruit.

Avec la valeur par défaut `eps=0.5`, et toujours dix voisines exigées, DBSCAN trouve trois groupes
et 857 sessions en bruit, mais les furtifs disparaissent dans un groupe de 1183. C'est sa limite :
un seul rayon pour tout l'espace. Les furtifs sont serrés à quelques centièmes, les humains à
quelques dixièmes. Un rayon qui isole les premiers met les seconds en bruit ; un rayon qui
regroupe les seconds avale les premiers.

```diagram
type: blocks
caption: Sur la semaine 2, seul un algorithme de densité isole les 45 furtifs ; HDBSCAN les approche sans rayon unique, avec 8 humains en plus.
nodes:
  - {id: z, label: 3000 sessions, sub: "5 mesures centrées-réduites", at: [1, 2], style: ext}
  - {id: km, label: "k-means, k = 5", sub: "furtifs dans 1273", at: [2, 1], style: muted}
  - {id: db, label: "DBSCAN, eps 0,15", sub: "45 seuls, 2955 en bruit", at: [2, 2]}
  - {id: hd, label: HDBSCAN, sub: "6 groupes, furtifs dans 53", at: [2, 3], style: accent}
  - {id: use1, label: segmenter tout, sub: "predict disponible", at: [3, 1]}
  - {id: use2, label: isoler un amas, sub: "pas de predict", at: [3, 2]}
edges:
  - z -> km
  - z -> db
  - z -> hd
  - km -> use1
  - db -> use2
```

HDBSCAN, présent dans scikit-learn, lève cette limite. Il construit la hiérarchie des groupes pour
toutes les densités à la fois, puis garde les groupes les plus stables, avec un seul réglage
principal, `min_cluster_size`, la taille minimale d'un groupe. Avec 10, le labo obtient 6 groupes
et 1832 sessions en bruit, et les furtifs forment un groupe de 53 sessions : les 45 furtifs et 8
humains du profil bureau. Il décrit davantage le trafic que DBSCAN à `eps=0.15`, au prix d'un
groupe des furtifs un peu moins pur.

Reste l'usage en production. k-means a une méthode `predict` : une nouvelle session rejoint le
centre le plus proche, en un calcul instantané. Ni `DBSCAN` ni `HDBSCAN` n'en ont : pour juger le
trafic de demain, il faut relancer le calcul sur une nouvelle fenêtre de données ou rattacher
soi-même chaque session au point cœur le plus proche. Le tableau comparatif de la documentation
le dit d'un mot : k-means est inductif, DBSCAN transductif, c'est-à-dire conçu pour décrire les
données qu'on lui donne et non pour juger des données nouvelles. DBSCAN et HDBSCAN servent donc
surtout à l'analyse et à la découverte, k-means aussi à la segmentation en continu.

La décision se résume ainsi. Tu veux une partition complète en un nombre de segments connu, à
appliquer chaque jour : k-means. Tu cherches un amas serré, des formes allongées, ou tu veux
écarter des points perdus : DBSCAN, réglé par la distance au k-ième voisin. Les densités varient
d'une région à l'autre : HDBSCAN.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis lequel des quatre réglages met les
furtifs dans le plus petit groupe.

```python
# Trois algorithmes sur les mêmes cinq mesures : qui isole les 45 furtifs, et à quel prix ?
import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN, HDBSCAN, KMeans
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])
furtif = (s2["profil"] == "bot_furtif").to_numpy()

algos = {"k-means, k=5": KMeans(n_clusters=5, n_init=10, random_state=0),
         "DBSCAN, eps=0.15": DBSCAN(eps=0.15, min_samples=10),
         "DBSCAN, eps=0.5": DBSCAN(eps=0.5, min_samples=10),
         "HDBSCAN, 10 min.": HDBSCAN(min_cluster_size=10, copy=True)}
for nom, algo in algos.items():
    lab = algo.fit_predict(Z)
    g = pd.Series(lab[furtif]).mode()[0]
    print(f"{nom:17s} {lab.max() + 1} groupes, {np.sum(lab == -1):4d} en bruit, "
          f"furtifs dans un groupe de {np.sum(lab == g):4d}, predict : {hasattr(algo, 'predict')}")
    if np.sum(lab == g) < 100:                             # composition des petits groupes
        print("   ", s2.loc[lab == g, "profil"].value_counts().to_dict())
```

```bash
lab/mlops/py.sh nsup-kmeans-ou-dbscan.py
```

```console
k-means, k=5      5 groupes,    0 en bruit, furtifs dans un groupe de 1273, predict : True
DBSCAN, eps=0.15  1 groupes, 2955 en bruit, furtifs dans un groupe de   45, predict : False
    {'bot_furtif': 45}
DBSCAN, eps=0.5   3 groupes,  857 en bruit, furtifs dans un groupe de 1183, predict : False
HDBSCAN, 10 min.  6 groupes, 1832 en bruit, furtifs dans un groupe de   53, predict : False
    {'bot_furtif': 45, 'bureau': 8}
```

`copy=True` fait taire un `FutureWarning` de scikit-learn 1.9.1 : la valeur par défaut de ce
paramètre passera de `False` à `True` en 1.10. La composition des petits groupes vient de la
colonne `profil`, la vérité du générateur, qui ne sert qu'à juger, jamais à calculer.

## Idée reçue

« DBSCAN est meilleur que k-means, puisqu'il trouve les furtifs. » Il les trouve parce qu'on lui a
donné une densité qui leur convient, et à ce réglage il ne dit rien du reste du trafic. Les deux
algorithmes répondent à des questions différentes : partager tout l'espace, ou trouver les zones
denses.

## Relances probables

- **Lequel passe le mieux à grande échelle ?** La documentation donne pour k-means un coût
  moyen proportionnel au nombre de points, à k et au nombre de tours. DBSCAN doit trouver les
  voisins de chaque point dans un rayon, et sa documentation prévient que, dans certains cas,
  il construit la matrice complète des distances, dont la taille croît avec le carré du nombre
  de points.
- **Comment juger un clustering sans vérité ?** Avec des indicateurs internes comme la
  silhouette, et surtout en lisant les groupes, voir [[nsup-principe]].
- **Et pour des groupes de formes allongées ?** k-means les coupe en morceaux ronds ; DBSCAN et
  HDBSCAN suivent la forme tant que la densité se maintient.

## Sources

- #link https://scikit-learn.org/stable/modules/clustering.html#overview-of-clustering-methods — scikit-learn, guide « Clustering », tableau « Overview of clustering methods » : k-means « general-purpose, even cluster size, flat geometry, not too many clusters, inductive », DBSCAN « non-flat geometry, uneven cluster sizes, outlier removal, transductive », et la note sous le tableau : les méthodes transductives « are not designed to be applied to new, unseen data ».
- #link https://scikit-learn.org/stable/modules/clustering.html#dbscan — scikit-learn, guide « Clustering », section « DBSCAN », « Memory consumption for large sample sizes » : l'implémentation peut construire une matrice complète des distances, de n² nombres, quand les arbres de voisinage ne servent pas.
- #link https://scikit-learn.org/stable/modules/clustering.html#hdbscan — scikit-learn, guide « Clustering », section « HDBSCAN » : DBSCAN suppose une densité homogène, HDBSCAN explore toutes les densités et garde les groupes les plus stables.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.HDBSCAN.html — scikit-learn, HDBSCAN : min_cluster_size vaut 5 par défaut, groupes plus petits laissés en bruit, étiquette −1 ; pas de méthode predict.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.KMeans.html — scikit-learn, KMeans : la méthode predict rattache chaque nouvelle observation au centre le plus proche ; notes, coût moyen en O(k n T), n le nombre d'observations et T le nombre de tours.
