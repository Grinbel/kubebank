---
id: sup-importance
titre: "Comment savoir quelles features comptent pour une forêt ?"
niveau: 3
tags: [interpretabilite, foret]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les deux mesures, l'importance par impureté que donne la forêt
et l'importance par permutation, et surtout pourquoi la première trompe. Il attend la notion
de colonne à beaucoup de valeurs et la différence entre jeu d'apprentissage et jeu de test.
Citer `feature_importances_` comme une vérité inquiète.

## Réponse en 30 secondes

Une feature est une colonne d'entrée du modèle. La forêt fournit une importance par
impureté : pour chaque colonne, combien ses coupures ont purifié les nœuds des arbres. Elle
est calculée sur l'apprentissage, et elle favorise les colonnes qui prennent beaucoup de
valeurs. L'importance par permutation, elle, mélange une colonne dans le jeu de test et
mesure la perte de score : si le modèle s'effondre, la colonne comptait. Sur le détecteur,
une colonne de bruit pur reçoit 0,024 d'impureté et 0,000 par permutation sur le test. Je
cite donc la permutation, mesurée sur des sessions que le modèle n'a pas vues.

## Comprendre

Pour tester les deux mesures, on leur tend un piège. Aux quatre mesures de comportement du
détecteur, le script ajoute deux colonnes sans aucun sens : `bruit_continu`, un nombre au
hasard entre 0 et 1, différent pour chacune des 3000 sessions, et `bruit_binaire`, un 0 ou
un 1 au hasard. Une bonne mesure d'importance doit leur donner zéro. On entraîne ensuite une
forêt de 200 arbres aux réglages par défaut sur 70 % des sessions.

L'**importance par impureté**, `feature_importances_`, se lit directement dans la forêt.
À chaque nœud, une coupure fait baisser l'impureté de Gini, la mesure du mélange entre bots
et humains. La forêt additionne ces baisses colonne par colonne, sur tous les nœuds de tous
les arbres, puis ramène le total à 1. Le labo donne 0,024 au bruit continu et 0,003 au bruit
binaire : le bruit a de l'importance.

La cause est double, et la documentation de scikit-learn la nomme. D'abord, la mesure est
calculée pendant l'apprentissage. Un arbre profond finit par couper sur le bruit pour isoler
quelques sessions, et cette coupure purifie bien un nœud d'apprentissage, même si elle
n'aide en rien à prédire des sessions neuves. Ensuite, une colonne qui prend 3000 valeurs
offre des milliers de seuils possibles, et l'un d'eux tombe toujours bien par hasard ; une
colonne binaire n'en offre qu'un. D'où huit fois plus d'importance pour le bruit continu.

L'**importance par permutation** procède autrement. On note d'abord le modèle sur le jeu de
test, ici par le F1. Puis on mélange au hasard les valeurs d'une seule colonne, ce qui casse
son lien avec l'étiquette sans changer sa distribution, et on note de nouveau. La perte de
score est l'importance de la colonne ; on répète le mélange, ici 30 fois, et on fait la
moyenne.

```diagram
type: blocks
caption: La permutation casse le lien entre une colonne et l'étiquette ; la perte de score sur des sessions neuves mesure ce que le modèle en tirait.
nodes:
  - {id: test, label: jeu de test, sub: "900 sessions", at: [1, 1], style: store}
  - {id: base, label: note de départ, sub: "F1 du modèle", at: [2, 1]}
  - {id: mel, label: mélange une colonne, sub: "30 fois, au hasard", at: [1, 2]}
  - {id: note, label: nouvelle note, sub: "F1 après mélange", at: [2, 2]}
  - {id: imp, label: importance, sub: "perte moyenne de F1", at: [3, 2], style: accent}
edges:
  - test -> base
  - test -> mel
  - mel -> note
  - base -> imp
  - note -> imp
```

Sur le test, les deux bruits valent 0,000 : les mélanger ne change rien, puisque le modèle
n'en tirait rien d'utile pour des sessions neuves. Sur le jeu d'apprentissage, en revanche,
le bruit continu vaut encore 0,024 par permutation : la forêt s'en sert pour reconnaître
des sessions qu'elle a apprises par cœur. Pour savoir ce qui aide à prédire des sessions
neuves, la permutation se calcule donc sur des données que le modèle n'a pas vues ; la
documentation note qu'une colonne importante sur l'apprentissage mais pas sur le test signale
un surapprentissage.

Le classement des vraies colonnes change aussi. L'impureté place la vitesse et l'écart-type
des intervalles en tête, à 0,330 et 0,329, et la linéarité de la souris loin derrière, à
0,165. La permutation sur le test met la linéarité nettement en tête, à 0,591 de F1 perdu.
Pour décider quelle mesure de comportement surveiller ou améliorer, c'est ce second
classement qui compte.

La permutation a un dernier avantage : elle ne regarde que les réponses du modèle. Elle
s'applique donc aussi à une logistique, et permet de comparer ce que deux modèles regardent,
comme le fait l'épisode [[m2a-supervise]].

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/importance.py`. Prédis l'importance du bruit continu
selon chacune des trois colonnes du tableau.

```python
import json

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.model_selection import train_test_split

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X = s1[QUATRE].copy()
hasard = np.random.default_rng(0)
X["bruit_continu"] = hasard.random(len(X))           # 3000 valeurs différentes, aucun sens
X["bruit_binaire"] = hasard.integers(0, 2, len(X))   # 2 valeurs, aucun sens
X_app, X_test, y_app, y_test = train_test_split(
    X, s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)

foret = RandomForestClassifier(n_estimators=200, random_state=0).fit(X_app, y_app)
t = pd.DataFrame(index=X.columns)
t["impurete"] = foret.feature_importances_
for nom, (Xp, yp) in {"permut_app": (X_app, y_app), "permut_test": (X_test, y_test)}.items():
    r = permutation_importance(foret, Xp, yp, scoring="f1", n_repeats=30, random_state=0)
    t[nom] = r.importances_mean
print(t.round(3).sort_values("impurete", ascending=False).to_string())
```

```bash
lab/mlops/py.sh mes-scripts/importance.py
```

```console
                          impurete  permut_app  permut_test
clics_par_min                0.330       0.186        0.179
intervalle_ecart_type_ms     0.329       0.140        0.153
linearite_souris             0.165       0.634        0.591
intervalle_moyen_ms          0.149       0.033        0.011
bruit_continu                0.024       0.024        0.000
bruit_binaire                0.003       0.003        0.000
```

La colonne `impurete` donne une part du total, qui fait 1 ; les deux colonnes `permut_`
donnent une perte de F1, de 0 à 1. On compare donc les classements d'une colonne à l'autre,
pas les valeurs. `n_repeats=30` répète chaque mélange 30 fois, au lieu de 5 par défaut,
pour une moyenne plus stable.

## Idée reçue

« `feature_importances_` dit ce qui compte pour le modèle. » Elle dit ce qui a servi à couper
pendant l'apprentissage, et elle donne de l'importance à une colonne de hasard. La
documentation de scikit-learn l'avertit : cette mesure peut tromper pour les colonnes qui
prennent beaucoup de valeurs, et peut récompenser des colonnes qui n'aident pas à prédire
des données neuves quand le modèle surapprend.

## Relances probables

- **Que se passe-t-il avec deux colonnes corrélées ?** Quand on mélange l'une, le modèle
  retrouve l'information dans l'autre, et les deux paraissent moins importantes qu'elles ne
  le sont. Les deux intervalles du détecteur sont corrélés à 0,883 : leurs importances par
  permutation sont à lire ensemble.
- **Une colonne importante est-elle une cause ?** Non. L'importance dit ce que le modèle
  utilise, pas ce qui fait d'une session un bot. Une colonne qui trahit l'étiquette par
  accident peut compter énormément, comme l'identifiant de session de l'épisode
  [[m4-donnees]], qui rend la forêt parfaite sans rien dire du comportement d'un bot.
- **Une importance mesurée sur un mauvais modèle a-t-elle un sens ?** Peu : la documentation
  recommande de vérifier d'abord la note du modèle sur des données neuves, car une colonne
  jugée inutile par un mauvais modèle peut compter pour un bon.

## Sources

- #link https://scikit-learn.org/stable/modules/permutation_importance.html#relation-to-impurity-based-importance-in-trees — scikit-learn, guide « Permutation feature importance » : l'impureté peut donner de l'importance à des colonnes non prédictives quand le modèle surapprend, et favorise les colonnes à nombreuses valeurs ; la permutation, calculable sur des données neuves, évite le premier problème et n'a pas le second biais ; une colonne importante sur l'apprentissage mais pas sur un jeu mis de côté signale un surapprentissage.
- #link https://scikit-learn.org/stable/modules/permutation_importance.html#misleading-values-on-strongly-correlated-features — scikit-learn, même guide, « Misleading values on strongly correlated features » : avec deux colonnes corrélées, mélanger l'une laisse l'information dans l'autre, et les deux paraissent moins importantes.
- #link https://scikit-learn.org/stable/auto_examples/inspection/plot_permutation_importance.html — scikit-learn, exemple « Permutation Importance vs Random Forest Feature Importance (MDI) » : deux colonnes aléatoires ajoutées reçoivent une importance par impureté non nulle, plus forte pour la colonne numérique à nombreuses valeurs, calculée sur des statistiques d'apprentissage ; calculée sur l'apprentissage, la permutation classe elle aussi ces colonnes aléatoires plus haut que sur le test.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.inspection.permutation_importance.html — scikit-learn, `permutation_importance` : différence entre la note de départ et la note après mélange d'une colonne, `n_repeats=5` par défaut.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, `RandomForestClassifier`, attribut `feature_importances_` : importance par impureté, avec l'avertissement sur les colonnes à nombreuses valeurs.
