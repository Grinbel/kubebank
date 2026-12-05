---
id: nsup-principe
titre: "Que peut apprendre un modèle sans étiquettes, et que ne peut-il pas savoir ?"
niveau: 1
tags: [clustering, fondamentaux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'un algorithme non supervisé rend vraiment : des groupes, des
zones denses, des points isolés, mais jamais leur nom ni leur importance. Dire « le clustering a
trouvé les bots » inquiète, parce que c'est l'humain qui l'a conclu en regardant les groupes.

## Réponse en 30 secondes

Un modèle supervisé apprend à reproduire une étiquette, par exemple bot ou humain. Un modèle non
supervisé ne reçoit que les colonnes : il apprend la forme des données, c'est-à-dire où les
sessions se regroupent, où elles sont rares, lesquelles sont isolées. Ce qu'il rend est un numéro
de groupe par session, et ce numéro est arbitraire : relancé avec une autre graine, k-means donne
presque les mêmes groupes sous d'autres numéros. Il ne sait donc ni ce qu'est un groupe, ni s'il compte
pour le métier. C'est un humain qui lit les groupes, les nomme et décide ce qu'on en fait.

## Comprendre

Prends les 3000 sessions de la semaine 2 du jeu Bot Hunter, décrites par cinq mesures : vitesse
de clic, intervalle moyen entre deux requêtes, écart-type de ces intervalles, linéarité de la
souris et nombre de requêtes. On les confie à k-means, un algorithme qui range les sessions en k
groupes de sessions proches, avec k = 5. La colonne `est_bot`, l'étiquette posée par la
modération, ne lui est jamais montrée.

Le script du labo lance trois fois le même calcul, avec trois graines différentes. Une graine est
le nombre qui fixe le tirage au hasard du point de départ ; la changer, c'est relancer avec un
autre départ. À chaque fois, un groupe a une linéarité médiane de 0,99, celle des utilisateurs qui
touchent l'écran au doigt et dont le pointeur saute en ligne droite. Ce groupe porte le numéro 0
avec la graine 0, le numéro 3 avec la graine 1 et le numéro 1 avec la graine 2. La médiane est la
valeur qui coupe le groupe en deux moitiés égales.

Ce simple fait dit l'essentiel. Le numéro n'a aucun sens : il ne sert qu'à dire « ces sessions
vont ensemble ». Le sens, « utilisateurs mobiles », vient de toi, parce que tu as regardé la
linéarité du groupe et que tu connais ta plateforme. L'algorithme n'a pas cette connaissance.

```diagram
type: blocks
caption: L'algorithme va des colonnes jusqu'aux numéros de groupe ; le nom et la décision viennent d'un humain.
nodes:
  - {id: col, label: cinq mesures, sub: "sans est_bot", at: [1, 1], style: ext}
  - {id: algo, label: k-means ou DBSCAN, sub: "distance entre sessions", at: [2, 1], style: accent}
  - {id: num, label: numéros de groupe, sub: "0, 1, 2… ou −1 = bruit", at: [3, 1]}
  - {id: hum, label: analyste, sub: "lit médianes et exemples", at: [3, 2], style: ext}
  - {id: nom, label: nom et décision, sub: "« bots », « mobiles »", at: [2, 2], style: muted}
edges:
  - col -> algo
  - algo -> num
  - num -> hum: interprète
  - hum -> nom
```

Ce qu'un modèle non supervisé sait trouver tient en trois familles. Des groupes de sessions qui
se ressemblent, comme ceux de k-means. Des zones denses séparées par du vide, comme celles de
DBSCAN, qui marque du numéro −1 les sessions qui n'appartiennent à aucune zone dense. Des points
isolés, que cherchent les détecteurs d'anomalies. Dans les trois cas, la réponse est une
description géométrique, fondée sur une distance entre sessions.

Ce qu'il ne sait pas tient aussi en trois points. Il ne connaît pas le nom de ce qu'il trouve. Il
ne sait pas si un groupe compte : le groupe des mobiles est réel mais inoffensif, alors qu'un
groupe de 45 sessions presque identiques, dans l'épisode [[m2b-non-supervise]], était un nouveau
bot. Enfin, il ne sait pas quelles colonnes ont un sens : il traite une colonne en millisecondes
comme n'importe quelle autre, ce qui oblige à préparer les données avant lui, voir
[[nsup-echelle-distance]].

C'est pour cela qu'en production, le non supervisé sert d'éclaireur. Il propose des groupes ou
des sessions suspectes, un humain les examine, et seule cette décision humaine devient une
étiquette, voir [[nsup-labellisation]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank, là où se trouve le dossier `content`. Avant
de le lancer, prédis si le groupe à linéarité 0,99 gardera le même numéro d'une graine à l'autre.

```python
# Ce que rend un clustering : un numéro par session, et ce numéro change avec le tirage.
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.metrics import adjusted_rand_score
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])

rangements = []
for graine in (0, 1, 2):
    groupe = KMeans(n_clusters=5, n_init=10, random_state=graine).fit_predict(Z)
    rangements.append(groupe)
    print(f"graine {graine} : groupes des 8 premières sessions {groupe[:8]}")
    print("  linéarité médiane par groupe :",
          s2.groupby(groupe)["linearite_souris"].median().round(2).to_dict())
print("indice de Rand ajusté, graine 0 contre 1 et contre 2 :",
      [round(adjusted_rand_score(rangements[0], r), 3) for r in rangements[1:]])
```

```bash
lab/mlops/py.sh nsup-principe.py
```

```console
graine 0 : groupes des 8 premières sessions [2 0 3 4 0 0 1 1]
  linéarité médiane par groupe : {0: 0.99, 1: 0.44, 2: 0.64, 3: 0.66, 4: 0.63}
graine 1 : groupes des 8 premières sessions [2 3 0 4 3 3 1 1]
  linéarité médiane par groupe : {0: 0.66, 1: 0.44, 2: 0.65, 3: 0.99, 4: 0.63}
graine 2 : groupes des 8 premières sessions [3 1 4 2 1 1 0 0]
  linéarité médiane par groupe : {0: 0.44, 1: 0.99, 2: 0.63, 3: 0.65, 4: 0.65}
indice de Rand ajusté, graine 0 contre 1 et contre 2 : [0.993, 0.986]
```

Les huit premières sessions se rangent de la même façon : les sessions 2, 5 et 6 vont toujours
ensemble, les deux dernières aussi. Les numéros changent, les groupes presque pas : l'indice de
Rand ajusté, qui compare qui va avec qui sans regarder les numéros, vaut 1 pour deux rangements
identiques, et il vaut ici 0,993 et 0,986, parce que quelques sessions à la frontière de deux
groupes changent de côté. `StandardScaler` centre et réduit
chaque colonne avant le calcul, pour qu'aucune ne pèse plus qu'une autre à cause de son unité.

## Idée reçue

« Le clustering a classé les sessions en bots et en humains. » Il n'a rien classé : il a rangé
les sessions par ressemblance, sans connaître ces deux mots. Dans la semaine 2, le groupe que
l'on lit comme « mobiles » contient aussi 115 des 120 bots ralentis, parce qu'ils ont la même
vitesse et la même linéarité ; le nom donné au groupe était faux pour une partie de ses membres.

## Relances probables

- **Si le numéro est arbitraire, comment comparer deux clusterings ?** On compare qui va avec
  qui, pas les numéros : deux rangements sont identiques si les mêmes paires de sessions sont
  ensemble. scikit-learn fournit pour cela des mesures qui ignorent les numéros, comme l'indice
  de Rand ajusté.
- **Le non supervisé peut-il remplacer l'étiquetage ?** Non. Il réduit le travail en désignant
  ce qui mérite un examen, mais l'étiquette reste une décision humaine, voir
  [[nsup-labellisation]].
- **Quels algorithmes existent ?** Ceux qui cherchent des groupes ronds, comme k-means, ceux
  qui cherchent des zones denses, comme DBSCAN, et les détecteurs d'anomalies, voir
  [[nsup-kmeans-ou-dbscan]] et [[nsup-anomalie]].

## Sources

- #link https://scikit-learn.org/stable/modules/clustering.html — scikit-learn, guide « Clustering » : le clustering de données non étiquetées, et les labels entiers rendus dans l'attribut labels_.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.KMeans.html — scikit-learn, KMeans : random_state fixe le tirage des centres de départ, labels_ donne le numéro de groupe de chaque observation.
- #link https://scikit-learn.org/stable/modules/clustering.html#rand-index — scikit-learn, guide « Clustering », section « Rand index » : une mesure de ressemblance entre deux rangements qui ignore les permutations de numéros.
