---
id: sup-arbre
titre: "Comment un arbre de décision choisit-il ses questions ?"
niveau: 2
tags: [arbre, cart]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un arbre choisit seul ses coupures, et sur quel critère : la
pureté des groupes obtenus. Il attend le mot Gini expliqué en mots, et la façon dont on
arrête la croissance. Décrire l'arbre comme « des if écrits par un expert » ou ne pas savoir
pourquoi il surapprend inquiète.

## Réponse en 30 secondes

Un arbre de décision est une suite de `if` imbriqués que l'algorithme construit lui-même. À
chaque nœud, il essaie toutes les colonnes et tous les seuils, et garde la coupure qui rend
les deux groupes les plus purs, c'est-à-dire les moins mélangés entre bots et humains.
scikit-learn mesure ce mélange par l'impureté de Gini : la probabilité que deux sessions
tirées au hasard dans le groupe n'aient pas la même étiquette. Sur le détecteur, la première
coupure retenue est `clics_par_min <= 47`, qui fait tomber le Gini moyen de 0,0774 à 0,0239.
L'arbre recommence dans chaque groupe, jusqu'à une profondeur maximale ou une taille
minimale de feuille.

## Comprendre

Entraîne un arbre limité à deux niveaux sur les quatre mesures de la semaine 1 : vitesse de
clic, intervalle moyen, écart-type des intervalles et linéarité de la souris. Au départ, la
racine contient les 3000 sessions, dont 121 bots. L'algorithme cherche une question de la
forme « colonne ≤ seuil » qui coupe ce groupe en deux.

Pour comparer les coupures possibles, il lui faut une mesure du mélange. L'**impureté de
Gini** vaut, pour un groupe où la part de bots est p, 1 − p² − (1 − p)². En mots : si tu
tires deux sessions au hasard dans le groupe, avec remise, c'est la probabilité qu'elles
n'aient pas la même étiquette. Un groupe pur, tout bot ou tout humain, vaut 0 ; un groupe
moitié-moitié vaut 0,5, le pire cas pour deux classes. La racine, à 4 % de bots, vaut 0,0774.

L'algorithme essaie chaque colonne et chaque seuil, placé à mi-chemin entre deux valeurs
voisines observées. Pour chaque essai, il calcule le Gini des deux groupes obtenus, puis
leur moyenne pondérée par leur taille. La coupure retenue est celle qui fait le plus baisser
cette moyenne. Ici, `clics_par_min <= 47` envoie 2880 sessions à gauche, presque toutes
humaines, Gini 0,0138, et 120 à droite, Gini 0,2665. La moyenne pondérée tombe à 0,0239, une
baisse de 0,0535.

```diagram
type: blocks
caption: Chaque nœud pose la question qui purifie le plus ses deux groupes ; les nombres sont humains puis bots parmi les sessions arrivées dans la feuille.
nodes:
  - {id: r, label: "clics_par_min <= 47", sub: "3000 sessions, Gini 0,0774", at: [2, 1], w: 2, style: accent}
  - {id: g, label: "écart-type <= 236,5 ms", sub: "2880 sessions, Gini 0,0138", at: [1, 2], w: 2}
  - {id: d, label: "linéarité <= 0,78", sub: "120 sessions, Gini 0,2665", at: [3, 2], w: 2}
  - {id: f1, label: humain, sub: "20 / 14", at: [1, 3]}
  - {id: f2, label: humain, sub: "2840 / 6", at: [2, 3]}
  - {id: f3, label: humain, sub: "13 / 0", at: [3, 3]}
  - {id: f4, label: bot, sub: "6 / 101", at: [4, 3]}
edges:
  - r -> g: oui
  - r -> d: non
  - g -> f1: oui
  - g -> f2: non
  - d -> f3: oui
  - d -> f4: non
```

L'arbre recommence ensuite dans chaque groupe, indépendamment. À gauche, il isole les
sessions au rythme très régulier ; à droite, il sépare les cliqueurs rapides à la souris
hésitante des trajectoires droites. Chaque feuille répond la classe majoritaire de ses
sessions d'apprentissage, et sa part de bots devient la probabilité donnée par
`predict_proba`.

Cette méthode est **gloutonne** : elle choisit la meilleure coupure à chaque étape sans
revenir en arrière. Elle ne garantit donc pas le meilleur arbre possible, mais elle reste
rapide. La documentation de scikit-learn rattache son algorithme à CART, pour Classification
And Regression Trees.

Sans limite, l'arbre continue tant qu'une feuille contient des étiquettes mélangées, et il
finit par créer une branche pour une seule session, parfois mal étiquetée. C'est le
surapprentissage. Par défaut, scikit-learn ne fixe ni profondeur, `max_depth=None`, ni
taille de feuille au-delà d'une session, `min_samples_leaf=1`. On fixe donc l'un ou l'autre,
et on règle cette valeur par validation croisée, voir [[m3-performance]].

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/arbre.py`. Prédis la première colonne testée par
l'arbre, puis le Gini de la racine, sachant qu'elle contient 4 % de bots.

```python
import json

import pandas as pd
from sklearn.tree import DecisionTreeClassifier, export_text

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X, y = s1[QUATRE], s1["est_bot"]

arbre = DecisionTreeClassifier(max_depth=2, random_state=0).fit(X, y)
print(export_text(arbre, feature_names=QUATRE, show_weights=True))

def gini(groupe):
    p = groupe.mean()                     # part de bots dans le groupe
    return 1 - p**2 - (1 - p)**2

col, seuil = QUATRE[arbre.tree_.feature[0]], arbre.tree_.threshold[0]
gauche, droite = y[X[col] <= seuil], y[X[col] > seuil]
apres = (len(gauche) * gini(gauche) + len(droite) * gini(droite)) / len(y)
print(f"racine : Gini {gini(y):.4f} ({y.sum()} bots sur {len(y)})")
print(f"coupure {col} <= {seuil:.2f} : Gini {gini(gauche):.4f} à gauche ({len(gauche)} sessions), "
      f"{gini(droite):.4f} à droite ({len(droite)})")
print(f"Gini moyen pondéré après la coupure : {apres:.4f}, baisse {gini(y) - apres:.4f}")
t = arbre.tree_
noeuds = [0, t.children_left[0], t.children_right[0]]
print("scikit-learn, racine puis gauche puis droite :", t.impurity[noeuds].round(4))
```

```bash
lab/mlops/py.sh mes-scripts/arbre.py
```

```console
|--- clics_par_min <= 47.00
|   |--- intervalle_ecart_type_ms <= 236.50
|   |   |--- weights: [20.00, 14.00] class: 0
|   |--- intervalle_ecart_type_ms >  236.50
|   |   |--- weights: [2840.00, 6.00] class: 0
|--- clics_par_min >  47.00
|   |--- linearite_souris <= 0.78
|   |   |--- weights: [13.00, 0.00] class: 0
|   |--- linearite_souris >  0.78
|   |   |--- weights: [6.00, 101.00] class: 1

racine : Gini 0.0774 (121 bots sur 3000)
coupure clics_par_min <= 47.00 : Gini 0.0138 à gauche (2880 sessions), 0.2665 à droite (120)
Gini moyen pondéré après la coupure : 0.0239, baisse 0.0535
scikit-learn, racine puis gauche puis droite : [0.0774 0.0138 0.2665]
```

Le calcul à la main retrouve les trois valeurs que scikit-learn a stockées dans l'arbre. La
ligne `weights` donne le nombre d'humains puis de bots dans chaque feuille. La première
feuille, 20 humains et 14 bots, montre la limite d'un arbre à deux niveaux : 14 bots
rapides, sous les 47 clics par minute mais au rythme régulier, y sont classés humains, parce
que les humains y restent majoritaires.

## Idée reçue

« L'arbre teste d'abord la colonne la plus importante. » La première coupure est seulement
celle qui purifie le plus la racine, à cette étape. Une colonne utile seulement en
combinaison avec une autre peut n'apparaître que plus bas, et deux colonnes presque
équivalentes peuvent échanger leur place pour un échantillon légèrement différent : la
documentation de scikit-learn signale qu'une petite variation des données peut produire un
arbre complètement différent.

## Relances probables

- **Gini ou entropie ?** Le paramètre `criterion` accepte aussi `"entropy"` et
  `"log_loss"`, qui mesurent le mélange par l'entropie de Shannon au lieu de Gini. Le
  choix se tranche comme tout réglage, en comparant les deux par validation croisée.
- **Faut-il centrer-réduire les colonnes pour un arbre ?** Non : une coupure « colonne ≤
  seuil » ne dépend que de l'ordre des valeurs, pas de leur échelle.
- **Pourquoi un arbre seul est-il instable ?** Parce qu'une coupure choisie en haut décide de
  tout ce qui suit ; changer quelques sessions peut changer cette coupure et tout le reste.
  La forêt aléatoire exploite cette instabilité, voir [[sup-foret]].

## Sources

- #link https://scikit-learn.org/stable/modules/tree.html#tree-mathematical-formulation — scikit-learn, guide « Decision Trees », « Mathematical formulation » : la coupure retenue minimise l'impureté des deux groupes pondérée par leur taille, trouvée par une recherche gloutonne sur toutes les colonnes et tous les seuils.
- #link https://scikit-learn.org/stable/modules/tree.html#classification-criteria — scikit-learn, guide « Decision Trees », « Classification criteria » : l'impureté de Gini, somme des p × (1 − p) sur les classes, et l'entropie de Shannon.
- #link https://scikit-learn.org/stable/modules/tree.html#tree-algorithms-id3-c4-5-c5-0-and-cart — scikit-learn, guide « Decision Trees », « Tree algorithms » : scikit-learn utilise une version optimisée de CART.
- #link https://scikit-learn.org/stable/modules/tree.html#decision-trees — scikit-learn, guide « Decision Trees », liste des défauts : surapprentissage d'un arbre trop complexe, instabilité, un arbre construit par un algorithme glouton qui ne garantit pas l'arbre optimal.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.DecisionTreeClassifier.html — scikit-learn, `DecisionTreeClassifier` : `criterion="gini"`, `max_depth=None`, `min_samples_leaf=1` par défaut.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.export_text.html — scikit-learn, `export_text` : affiche les règles d'un arbre, avec `show_weights` pour le nombre d'exemples de chaque classe par feuille.
