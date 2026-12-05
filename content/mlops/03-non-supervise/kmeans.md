---
id: nsup-kmeans
titre: "Comment fonctionne k-means ?"
niveau: 2
tags: [kmeans, clustering]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend la boucle en deux gestes, affecter puis recalculer, ce qu'elle fait baisser et
quand elle s'arrête. Il vérifie surtout que tu sais que le résultat dépend du point de départ, et
que tu connais la parade. Un candidat qui croit que k-means trouve « les vrais groupes » en un
seul lancement inquiète.

## Réponse en 30 secondes

k-means place k centres dans le nuage, puis répète deux gestes : chaque observation rejoint le
centre le plus proche, puis chaque centre se déplace à la moyenne de ses membres. Chaque tour fait
baisser l'inertie, la somme des distances au carré entre chaque point et son centre. Il s'arrête
quand plus aucun point ne change de groupe, quand les centres ne bougent presque plus, ou au bout
de 300 tours. Il s'arrête dans le premier creux trouvé, donc le départ compte : sur Bot Hunter, un
seul départ donne une inertie de 6736, dix départs en gardent un à 6480. Il suppose enfin des
groupes ronds et d'étalement voisin.

## Comprendre

Le labo lance k-means avec k = 5 sur les 3000 sessions de la semaine 2 du jeu Bot Hunter,
décrites par cinq mesures centrées-réduites. Centrer-réduire une colonne, c'est remplacer chaque
valeur par son écart à la moyenne de la colonne, divisé par l'écart-type de la colonne ;
l'écart-type mesure combien les valeurs s'éloignent en général de leur moyenne. Avec
`verbose=1`, scikit-learn affiche l'inertie à chaque tour.

L'inertie est la somme, sur toutes les sessions, de la distance au carré entre la session et le
centre de son groupe. La distance est la distance euclidienne, la longueur de la ligne droite entre
deux points. Une inertie faible veut dire des groupes serrés autour de leurs centres. Dans la
trace, elle part de 8816,6 au tour 0, tombe à 6943,6 au tour 1, puis ne gagne plus que quelques
unités par tour jusqu'à 6736,3.

La boucle, connue sous le nom d'algorithme de Lloyd, ne peut que faire baisser l'inertie. Affecter
chaque session au centre le plus proche ne peut pas augmenter sa distance au carré. Placer chaque centre
à la moyenne de ses membres est la position qui minimise la somme des distances au carré à ces
membres. Comme aucun geste ne la fait remonter, la boucle finit par se stabiliser.

```diagram
type: sequence
caption: La boucle de Lloyd alterne deux gestes jusqu'à ce qu'aucune session ne change de groupe.
actors: [k-means, sessions, centres]
steps:
  - k-means -> centres: k-means++ place 5 centres éloignés
  - k-means -> sessions: chacune rejoint le centre le plus proche
  - k-means -> centres: chacun va à la moyenne de ses membres
  - note k-means: inertie 8816,6 puis 6943,6…
  - == et on recommence ==
  - k-means => k-means: aucun changement au tour 21, arrêt
```

L'arrêt a trois causes possibles. Dans le code de scikit-learn, la boucle vérifie d'abord si les
groupes sont restés identiques d'un tour à l'autre : c'est la « convergence stricte » qu'affiche la
trace au tour 21. Sinon, elle compare le déplacement total des centres à `tol`, `1e-4` par défaut,
une tolérance rapportée à la variance des données. En dernier recours, elle s'arrête à
`max_iter=300` tours.

Le point de départ compte, parce que la boucle s'arrête dans le premier creux qu'elle trouve, pas
forcément le plus profond. Le labo le montre : un seul départ avec la graine 0 ou 1 s'arrête à une
inertie de 6736,3, avec la graine 2 ou 3 à 6480,5. Deux parades existent. La méthode k-means++,
utilisée par défaut, choisit des centres de départ éloignés les uns des autres. Et `n_init` relance
l'algorithme plusieurs fois et garde le résultat d'inertie la plus basse : avec dix départs, 6479,8.
Attention au défaut de scikit-learn 1.9.1 : `n_init='auto'` veut dire un seul départ avec
k-means++, d'où l'habitude de l'écrire explicitement.

Reste ce que k-means suppose. En minimisant l'inertie, il favorise des groupes ronds et de taille
d'étalement comparable. Un petit groupe très dense au cœur d'un grand nuage n'est pas son affaire :
dans l'épisode [[m2b-non-supervise]], les 45 bots furtifs, presque identiques, restent noyés dans
un groupe de 1273 sessions à k = 5. Ce n'est pas un défaut de réglage, c'est ce que l'inertie
récompense, voir [[nsup-kmeans-ou-dbscan]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis d'abord : quatre départs uniques avec
quatre graines donneront-ils la même inertie ?

```python
# k-means pas à pas : la trace de l'algorithme, puis l'effet du point de départ.
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
Z = StandardScaler().fit_transform(s2[CINQ])

p = KMeans().get_params()
print({c: p[c] for c in ("n_clusters", "init", "n_init", "max_iter", "tol")})
KMeans(n_clusters=5, n_init=1, random_state=0, verbose=1).fit(Z)   # un seul départ, tracé
for graine in range(4):
    km = KMeans(n_clusters=5, n_init=1, random_state=graine).fit(Z)
    print(f"un départ, graine {graine} : inertie {km.inertia_:.1f} en {km.n_iter_} tours")
km = KMeans(n_clusters=5, n_init=10, random_state=0).fit(Z)
print(f"dix départs, on garde le meilleur : inertie {km.inertia_:.1f}")
```

```bash
lab/mlops/py.sh nsup-kmeans.py
```

```console
{'n_clusters': 8, 'init': 'k-means++', 'n_init': 'auto', 'max_iter': 300, 'tol': 0.0001}
Initialization complete
Iteration 0, inertia 8816.60153284845.
Iteration 1, inertia 6943.635508709953.
Iteration 2, inertia 6788.488757213876.
Iteration 3, inertia 6763.385948419655.
[…]
Iteration 20, inertia 6736.400735896319.
Iteration 21, inertia 6736.297425791279.
Converged at iteration 21: strict convergence.
un départ, graine 0 : inertie 6736.3 en 22 tours
un départ, graine 1 : inertie 6736.3 en 24 tours
un départ, graine 2 : inertie 6480.5 en 10 tours
un départ, graine 3 : inertie 6480.5 en 12 tours
dix départs, on garde le meilleur : inertie 6479.8
```

La première ligne donne les valeurs par défaut : huit groupes, k-means++, un départ, 300 tours au
plus. Les graines 0 et 1 tombent dans le même creux, moins bon de 256 unités que celui des
graines 2 et 3. `n_iter_` compte les tours à partir de 1, la trace à partir de 0, d'où 22 tours
pour une convergence annoncée au tour 21. Les derniers chiffres de la trace peuvent changer d'un
lancement à l'autre, vers le seizième chiffre : scikit-learn calcule l'inertie en parallèle sur
plusieurs fils d'exécution, et l'ordre des additions change l'arrondi.

## Idée reçue

« k-means trouve les groupes naturels des données. » Il trouve un minimum local de l'inertie pour
le k que tu lui as donné. Avec un autre départ, il peut en trouver un autre, et avec un autre k,
d'autres groupes encore ; aucun n'est « le » bon sans un critère extérieur, voir
[[nsup-choisir-k]].

## Relances probables

- **Comment classer une nouvelle session après l'apprentissage ?** `predict` la rattache au
  centre le plus proche, sans recalculer les centres. C'est un avantage pratique de k-means sur
  DBSCAN, qui n'a pas de méthode `predict`.
- **Pourquoi centrer-réduire avant k-means ?** Parce que l'inertie additionne des écarts au carré
  : une colonne en millisecondes écraserait une colonne entre 0 et 1, voir
  [[nsup-echelle-distance]].
- **Que fait `init='random'` ?** Il tire les centres de départ parmi les observations, sans
  chercher à les éloigner ; avec `n_init='auto'`, scikit-learn fait alors dix départs au lieu
  d'un.

## Sources

- #link https://scikit-learn.org/stable/modules/clustering.html#k-means — scikit-learn, guide « Clustering », section « K-means » : minimisation de l'inertie, algorithme de Lloyd en deux étapes répétées, dépendance à l'initialisation, k-means++ et groupes supposés convexes et isotropes.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.KMeans.html — scikit-learn, KMeans : n_clusters vaut 8, max_iter 300, tol 1e-4, tolérance relative sur le déplacement des centres ; n_init='auto' fait un seul départ avec k-means++ et dix avec init='random'.
- #link https://github.com/scikit-learn/scikit-learn/blob/1.9.1/sklearn/cluster/_kmeans.py — code de KMeans en 1.9.1 : la convergence stricte quand les groupes ne changent plus, puis le test du déplacement des centres contre une tolérance égale à tol fois la variance moyenne des colonnes.
