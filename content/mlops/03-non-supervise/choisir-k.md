---
id: nsup-choisir-k
titre: "Comment choisit-on le nombre de groupes de k-means ?"
niveau: 2
tags: [kmeans, choix]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu ne choisis pas k en minimisant l'inertie, qui baisse toujours. Il attend
la méthode du coude et le coefficient de silhouette comme aides, et surtout l'aveu qu'aucun
indicateur ne sait ce que tu cherches. Annoncer « la silhouette donne le bon k » sans regarder ce
que contiennent les groupes inquiète.

## Réponse en 30 secondes

L'inertie, la somme des distances au carré entre chaque point et son centre, baisse toujours
quand k monte : on ne peut pas la minimiser, sinon on finirait avec un groupe par point. On
regarde donc où elle cesse de baisser fort, c'est la méthode du coude, et on calcule le
coefficient de silhouette, qui mesure si chaque point est plus proche de son groupe que du groupe
voisin. Sur la semaine 2 de Bot Hunter, le coude tombe vers k = 4 ou 5 et la silhouette
culmine à k = 5. Mais à k = 5, les 45 bots furtifs sont noyés dans 1273 sessions. Les indicateurs proposent ; le besoin métier tranche.

## Comprendre

Le labo lance k-means sur les 3000 sessions de la semaine 2, avec les cinq mesures
centrées-réduites, pour k de 2 à 8, et relève trois chiffres à chaque fois. L'inertie descend sans
jamais remonter, de 11627 à k = 2 jusqu'à 4796 à k = 8. C'est mécanique : un centre de plus ne
peut que rapprocher certains points d'un centre. Un critère qui s'améliore toujours ne sait pas
s'arrêter.

La méthode du coude regarde plutôt le gain à chaque pas. De 2 à 3 groupes, l'inertie perd 2415 ;
de 3 à 4, 1943 ; de 4 à 5, encore 789 ; puis 621, 538 et 525. Le gain s'effondre après k = 4 ou
5 : les groupes suivants découpent des régions déjà serrées. Ce coude se lit à l'œil, et sur
beaucoup de données réelles il n'est pas net.

Le coefficient de silhouette est un second avis. Pour chaque session, on calcule `a`, sa distance
moyenne aux autres membres de son groupe, et `b`, sa distance moyenne aux membres du groupe voisin
le plus proche. Le coefficient vaut `(b − a)` divisé par le plus grand des deux. En mots : proche
de 1 si la session est bien plus près des siens que des voisins, proche de 0 si elle est à la
frontière, négative si elle serait mieux dans le groupe voisin. La moyenne sur toutes les sessions
note le rangement. Ici, elle culmine à 0,324 pour k = 5, devant 0,315 pour k = 4.

Un 0,324 est modeste. La documentation de scikit-learn précise que les valeurs proches de 0
signalent des groupes qui se chevauchent. Le trafic de la semaine 2 n'est pas fait de cinq îlots
séparés, mais de populations qui se touchent ; k-means y trace des frontières, sans y trouver de
vide.

Le dernier chiffre est celui qui compte pour un détecteur de bots. Le script suit le groupe où
tombent les 45 bots furtifs, ces sessions presque identiques qui rejouent une session humaine. À
k = 5, le « meilleur » k selon la silhouette, ils partagent leur groupe avec 1228 autres
sessions. À aucun k de 2 à 8 ils n'ont un groupe à eux. Un bon score de rangement global ne dit
rien d'un petit groupe que tu voudrais voir.

D'où la règle pratique. On choisit k d'abord selon l'usage : cinq segments que l'équipe produit
saura nommer, dix pour une revue manuelle, ou un nombre imposé par le métier. Le coude et la
silhouette servent à vérifier que ce choix n'est pas absurde. Et si l'objectif est de trouver un
petit groupe dense, aucun k ne t'aidera : c'est le travail d'un algorithme de densité comme
DBSCAN, qui ne demande pas de k du tout, voir [[nsup-kmeans-ou-dbscan]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis le k qui maximise la silhouette, puis
la taille du groupe des furtifs à ce k.

```python
# Choisir k : inertie, silhouette, et ce que devient le groupe des furtifs.
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.metrics import silhouette_score
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])
furtif = (s2["profil"] == "bot_furtif").to_numpy()

for k in range(2, 9):
    km = KMeans(n_clusters=k, n_init=10, random_state=0).fit(Z)
    g = pd.Series(km.labels_[furtif]).mode()[0]           # le groupe qui contient les furtifs
    print(f"k = {k}   inertie {km.inertia_:8.1f}   silhouette {silhouette_score(Z, km.labels_):.3f}"
          f"   groupe des furtifs : {(km.labels_ == g).sum():4d} sessions")
```

```bash
lab/mlops/py.sh nsup-choisir-k.py
```

```console
k = 2   inertie  11627.1   silhouette 0.258   groupe des furtifs : 2110 sessions
k = 3   inertie   9211.9   silhouette 0.303   groupe des furtifs : 1981 sessions
k = 4   inertie   7269.1   silhouette 0.315   groupe des furtifs : 1302 sessions
k = 5   inertie   6479.8   silhouette 0.324   groupe des furtifs : 1273 sessions
k = 6   inertie   5859.0   silhouette 0.290   groupe des furtifs :  965 sessions
k = 7   inertie   5320.7   silhouette 0.296   groupe des furtifs :  948 sessions
k = 8   inertie   4795.6   silhouette 0.287   groupe des furtifs :  981 sessions
```

La colonne `profil` est la vérité du générateur de données : elle ne sert qu'à juger, jamais à
calculer les groupes. Le groupe des furtifs est celui où tombe la majorité d'entre eux ; ici, ils
y sont tous les 45.

## Idée reçue

« Il suffit de prendre le k où l'inertie est la plus basse. » Elle est toujours la plus basse au
plus grand k essayé : 4796 à k = 8, et l'épisode [[m2b-non-supervise]] la mesure à 1086 pour
k = 100. Minimiser l'inertie revient à choisir le plus de groupes possible.

## Relances probables

- **La silhouette convient-elle à tous les algorithmes ?** Elle favorise les groupes ronds et
  bien séparés ; la documentation note qu'elle est en général plus haute pour des groupes
  convexes que pour des groupes fondés sur la densité, comme ceux de DBSCAN.
- **Combien coûte la silhouette ?** Elle compare chaque point à tous les autres, donc son coût
  grandit avec le carré du nombre de points ; sur des millions de sessions, on la calcule sur un
  échantillon, ce que fait le paramètre `sample_size` de `silhouette_score`.
- **Et si le métier impose k ?** On le prend, puis on lit les groupes : une médiane par colonne
  suffit souvent à vérifier qu'ils ont un sens, voir [[nsup-principe]].

## Sources

- #link https://scikit-learn.org/stable/modules/clustering.html#silhouette-coefficient — scikit-learn, guide « Clustering », section « Silhouette Coefficient » : a et b, la formule (b − a) / max(a, b), un score plus haut pour des groupes denses et séparés, et en général plus haut pour des groupes convexes que pour des groupes de densité.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.metrics.silhouette_score.html — scikit-learn, silhouette_score : meilleure valeur 1, pire −1, valeurs proches de 0 pour des groupes qui se chevauchent, valeurs négatives pour un point mal affecté.
- #link https://scikit-learn.org/stable/modules/clustering.html#k-means — scikit-learn, guide « Clustering », section « K-means » : l'inertie que k-means minimise, et ses limites.
