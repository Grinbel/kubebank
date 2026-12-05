---
id: data-trop-beau
titre: "Ton modèle fait 100 % : que vérifies-tu en premier ?"
niveau: 2
tags: [fuite, diagnostic]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste un réflexe : devant un score parfait, se méfier avant de se réjouir. Il attend
une méthode courte et dans l'ordre, la colonne qui fait tout, la question « la connaîtrai-je
au moment de prédire ? », les doublons et le découpage. Proposer de déployer, ou de chercher
d'abord un modèle encore plus puissant, est la réponse qui alerte.

## Réponse en 30 secondes

Je considère d'abord le score comme une alerte. Je cherche la colonne qui fait tout : une
importance par permutation, puis un arbre d'une seule question sur chaque colonne suspecte. Si
une seule question sur une seule colonne suffit, cette colonne contient la réponse. Pour chaque
colonne, je demande ensuite si je la connaîtrai au moment de prédire, avec le même sens. Je
vérifie enfin les lignes en double et la façon dont j'ai découpé les données. Dans mon
détecteur de bots, le numéro de session faisait F1 1,000 à lui seul ; il portait l'étiquette.

## Comprendre

Sur un problème réel, la perfection est suspecte pour une raison simple : les étiquettes
elles-mêmes contiennent des erreurs. Dans Bot Hunter, la modération s'est trompée sur onze
sessions de la semaine 1, et les F1 honnêtes plafonnent vers 0,95. Un modèle qui fait mieux que
la vérité terrain reproduit forcément les erreurs de l'étiquette, donc il la lit quelque part.

Le premier geste cherche cette colonne. L'importance par permutation mesure ce que le modèle
perd quand on mélange au hasard les valeurs d'une colonne, ce qui casse son lien avec
l'étiquette sans changer sa distribution. On la calcule sur des données que le modèle n'a pas
vues. Dans le script plus bas, mélanger `session_id` fait perdre 0,967 de F1 à la forêt
aléatoire, et mélanger n'importe quelle autre colonne ne lui fait rien perdre : la forêt ne
regarde plus que le numéro. La documentation de scikit-learn préfère cette mesure à
l'importance par impureté des arbres, qui peut donner du poids à des colonnes sans valeur sur
des données nouvelles et favorise les colonnes aux nombreuses valeurs distinctes.

Le deuxième outil est encore plus brutal : un arbre de décision limité à une seule question,
entraîné sur une seule colonne. Sur `session_id`, il fait F1 1,000 ; sur la meilleure vraie
mesure, la vitesse de clic, 0,818. Un 0,000 veut dire qu'aucune coupure unique ne laisse d'un
côté plus de bots que d'humains : les deux côtés sont alors classés humains. Quand une seule question sur une seule colonne égale le meilleur modèle,
la colonne ne décrit pas le phénomène, elle le contient.

```diagram
type: blocks
caption: Les contrôles dans l'ordre, des deux outils chiffrés à la question du sens puis aux doublons ; le premier qui échoue désigne la colonne ou le découpage à revoir.
nodes:
  - {id: score, label: "F1 1,000", sub: "trop beau", at: [1, 1], style: ext}
  - {id: perm, label: permutation, sub: "session_id : 0,967", at: [2, 1], style: accent}
  - {id: noeud, label: un seul nœud, sub: "session_id : 1,000", at: [3, 1]}
  - {id: sens, label: "connue en production ?", sub: "avec ce sens-là", at: [3, 2]}
  - {id: dbl, label: doublons, sub: "0 ligne en double", at: [2, 2], style: muted}
edges:
  - score -> perm
  - perm -> noeud
  - noeud -> sens
  - sens -> dbl
```

Le deuxième geste ne se calcule pas, il se pose : pour chaque colonne, la connaîtrai-je au
moment de prédire, et avec ce sens-là ? Le numéro de session existe en production, mais il ne
signifie plus la même chose, voir [[data-identifiant]]. Une date de résiliation pour prédire la
résiliation, un montant remboursé pour prédire une fraude échouent à cette question.

Restent deux contaminations. Des lignes en double, réparties des deux côtés d'un découpage,
laissent le modèle juger des sessions qu'il a déjà vues ; ici, aucune ligne n'est identique sur
les mesures. Un découpage au hasard, enfin, mélange le passé et le futur, alors que la
production juge toujours sur des données plus récentes, voir [[data-decoupage-temps-groupe]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_trop_beau.py`. Avant de le lancer,
prédis l'importance par permutation de la vitesse de clic, la meilleure vraie mesure.

```python
# data_trop_beau.py : quelle colonne fait tout ? trois contrôles rapides.
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.tree import DecisionTreeClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
colonnes = ["session_id", "clics_par_min", "intervalle_moyen_ms",
            "intervalle_ecart_type_ms", "linearite_souris", "nb_requetes", "heure"]
X, y = s1[colonnes], s1["est_bot"]
plis = StratifiedKFold(5, shuffle=True, random_state=0)

# 1. Importance par permutation, mesurée sur une partie que la forêt n'a pas vue.
Xa, Xt, ya, yt = train_test_split(X, y, stratify=y, random_state=0)
foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=0).fit(Xa, ya)
r = permutation_importance(foret, Xt, yt, scoring="f1", n_repeats=10, random_state=0)
print("F1 perdu quand on mélange la colonne :")
for imp, nom in sorted(zip(r.importances_mean, colonnes), reverse=True):
    print(f"  {nom:26s} {imp:.3f}")

# 2. Une seule question sur une seule colonne : jusqu'où va-t-on ?
print("arbre d'un seul nœud, F1 en validation croisée :")
for c in colonnes:
    f1 = cross_val_score(DecisionTreeClassifier(max_depth=1), s1[[c]], y, cv=plis, scoring="f1")
    print(f"  {c:26s} {f1.mean():.3f}")

# 3. Des lignes en double, qui pourraient tomber des deux côtés d'un découpage ?
mesures = colonnes[1:]
print(f"lignes identiques sur les mesures : {s1.duplicated(subset=mesures).sum()}")
```

```bash
lab/mlops/py.sh data_trop_beau.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
F1 perdu quand on mélange la colonne :
  session_id                 0.967
  nb_requetes                0.000
  linearite_souris           0.000
  intervalle_moyen_ms        0.000
  intervalle_ecart_type_ms   0.000
  heure                      0.000
  clics_par_min              0.000
arbre d'un seul nœud, F1 en validation croisée :
  session_id                 1.000
  clics_par_min              0.818
  intervalle_moyen_ms        0.000
  intervalle_ecart_type_ms   0.764
  linearite_souris           0.000
  nb_requetes                0.679
  heure                      0.000
lignes identiques sur les mesures : 0
```

Le zéro de la vitesse de clic ne veut pas dire qu'elle est inutile : la forêt a trouvé mieux
qu'elle, le numéro, et ne s'en sert plus. Retire `session_id` de la liste et relance : dans le
labo, mélanger la vitesse de clic coûte alors 0,293 de F1, et l'heure reste à 0,000.

## Idée reçue

« Un score parfait prouve que les données sont faciles. » Sur un problème où les étiquettes
contiennent des erreurs, la perfection prouve au contraire que le modèle reproduit ces
erreurs, donc qu'il a accès à l'étiquette par un chemin détourné.

## Relances probables

- **Pourquoi la permutation plutôt que `feature_importances_` ?** L'importance par impureté se
  calcule sur l'apprentissage et favorise les colonnes aux valeurs nombreuses, comme un
  identifiant. La permutation se mesure sur des données non vues, ce qui la rend fiable pour
  repérer ce qui sert vraiment.
- **Et si deux colonnes sont corrélées ?** La documentation prévient que mélanger l'une laisse
  le modèle se servir de l'autre, donc les deux paraissent peu importantes. On regroupe alors
  les colonnes liées et on en garde une par groupe.
- **Peut-on automatiser ces contrôles ?** Oui, l'arbre d'un seul nœud et le test de l'identifiant
  tournent avant chaque entraînement et cassent la construction, voir [[data-test-de-fuite]].

## Sources

- #link https://scikit-learn.org/stable/modules/permutation_importance.html#relation-to-impurity-based-importance-in-trees — scikit-learn, « Permutation feature importance », section sur l'importance par impureté : elle peut valoriser des colonnes sans valeur sur des données nouvelles et favorise les colonnes à forte cardinalité ; la permutation se calcule sur des données non vues.
- #link https://scikit-learn.org/stable/modules/permutation_importance.html#misleading-values-on-strongly-correlated-features — scikit-learn, même page : avec deux colonnes corrélées, mélanger l'une laisse l'autre disponible et fait baisser l'importance des deux.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls », section « Data leakage » : une information indisponible au moment de prédire donne des estimations trop optimistes.
