---
id: sup-frontiere
titre: "Qu'est-ce qu'une frontière de décision, et que dit sa forme ?"
niveau: 2
tags: [frontiere, visualisation]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais relier un modèle à la forme de ce qu'il sait séparer : une
droite pour la logistique, des marches d'escalier pour les arbres. Il attend surtout que tu
saches lire un signe d'alerte, la frontière trop découpée. Voir une frontière très tortueuse
comme la preuve d'un modèle fin, alors qu'elle épouse le bruit, inquiète.

## Réponse en 30 secondes

La frontière de décision est la ligne où le modèle change d'avis, entre la zone où il répond
« bot » et celle où il répond « humain ». Le type de forme vient du modèle, son tracé exact vient des données : la
logistique ne sait tracer qu'une droite, un arbre ne trace que des rectangles alignés sur
les axes, une forêt une moyenne de rectangles qui ressemble à un escalier lissé. Une
frontière trop découpée signale l'apprentissage du bruit. Sur le détecteur, l'arbre sans
limite creuse une poche « humain » de trois clics par minute de large au milieu de la zone
des bots, autour d'une seule session : un bot que la modération avait étiqueté humain.

## Comprendre

Garde deux colonnes du détecteur de bots, la vitesse de clic et la linéarité de la souris,
qui vaut 1 quand le pointeur va en ligne droite. Chaque session devient un point d'un plan.
Un modèle entraîné attribue une réponse à chaque point du plan, même là où aucune session
n'existe. La **frontière de décision** est la ligne qui sépare les points où il répond
« bot » de ceux où il répond « humain ».

On la regarde de deux façons. La première est le dessin : la scène ci-dessous colore le
plan selon la réponse d'un arbre de décision. La seconde, sans dessin, consiste à demander
au modèle sa réponse le long d'une ligne du plan. Le script du labo fixe la linéarité et fait
varier la vitesse de 20 à 80 clics par minute, une réponse par clic : un B pour bot, un point
pour humain.

La **logistique** répond par une seule bascule sur chaque ligne, et la vitesse de bascule
glisse régulièrement : 50 clics par minute à une linéarité de 0,84, 49 à 0,86, 46 à 0,94.
C'est la trace d'une droite penchée. Le modèle calcule une somme pondérée des colonnes, et
les points où elle vaut zéro forment forcément une droite.

L'**arbre sans limite** dessine autre chose. Sa bascule saute de 36 clics par minute à 0,84 à
48 à 0,86, puis revient à 36 à 0,94 : un arbre coupe le plan par des questions « colonne ≤
seuil », donc en rectangles alignés sur les axes. Surtout, à 0,94, il répond « humain » entre
70 et 72 clics par minute, au milieu de la zone des bots. Sur toute la grille, il produit
trois zones bot et trois zones humain séparées, contre une de chaque pour la logistique.

Le script cherche la cause de cette poche. Dans ce coin, une seule session est étiquetée
humaine : la 4817697, à 71,2 clics par minute et une linéarité de 0,925. Son vrai profil,
connu du générateur du jeu, est `bot_rapide` : la modération s'est trompée. L'arbre, qui
découpe jusqu'à ce que chaque feuille soit pure, lui a taillé un rectangle sur mesure. La
frontière découpée est le dessin du surapprentissage : le modèle a appris une erreur
d'étiquette comme si c'était une règle.

```scene
type: frontiere-2d
id: sup-frontiere-arbre
donnees: semaine1
x: clics_par_min
y: linearite_souris
couleur: est_bot
modele: {type: arbre, max_depth: null, min_samples_leaf: 1, colonnes: [clics_par_min, linearite_souris], entraine_sur: 1}
curseurs:
  - {param: max_depth, libelle: "profondeur maximale de l'arbre", valeurs: [2, 4, 8, null], valeur: null}
surligne: {filtre: {session_id: 4817697}, libelle: "la session 4817697, un bot étiqueté humain", bouton: true}
caption: "Sans limite de profondeur, l'arbre découpe des rectangles autour de sessions isolées ; à une profondeur de 2, il ne garde que les grandes zones. Au labo, l'arbre sans limite produit trois zones bot séparées, et l'une de ses poches humaines entoure la session 4817697, un bot mal étiqueté."
description: "Plan vitesse de clic contre linéarité de la souris, semaine 1, fond coloré selon la classe prédite par un arbre de décision et points colorés selon l'étiquette ; un curseur règle la profondeur maximale, un bouton entoure la session 4817697."
```

La **forêt** de 200 arbres se place entre les deux. Elle garde des marches, puisqu'elle fait
la moyenne d'arbres, et quelques irrégularités : à 0,84, elle répond « bot » à 38 et 39
clics par minute, puis « humain » de 40 à 42. Mais la moyenne efface les poches qui
n'existent que dans quelques arbres, et la grille ne compte qu'une zone de chaque.

La forme suit donc l'hypothèse que le modèle fait sur les données. La droite suppose que
chaque colonne pousse toujours dans le même sens ; elle ne peut pas contourner le coin
occupé par les bots rapides. L'arbre suppose seulement que des points voisins se
ressemblent, et le prend au pied de la lettre jusqu'à la session isolée. Une bonne frontière
suit la structure des données sans suivre chaque point.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/frontiere.py`. Prédis combien de fois chaque modèle
change d'avis sur la ligne de linéarité 0,94.

```python
import json

import numpy as np
import pandas as pd
from scipy import ndimage
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
DEUX = ["clics_par_min", "linearite_souris"]
X, y = s1[DEUX], s1["est_bot"]
modeles = {
    "logistique": make_pipeline(StandardScaler(), LogisticRegression()),
    "forêt 200 arbres": RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0),
    "arbre sans limite": DecisionTreeClassifier(random_state=0),
}
for m in modeles.values():
    m.fit(X, y)

# 1. Trois lignes du plan : la vitesse varie, la linéarité est fixée.
vitesses = np.arange(20, 80.5, 1.0)
for lin in (0.84, 0.86, 0.94):
    ligne = pd.DataFrame({"clics_par_min": vitesses, "linearite_souris": lin})
    print(f"linéarité {lin}, vitesse de 20 à 80 par pas de 1 (B = bot, . = humain)")
    for nom, m in modeles.items():
        print(f"  {nom:18s} {''.join('B' if v else '.' for v in m.predict(ligne))}")

# 2. Tout le plan : combien de zones « bot » séparées ?
V, L = np.meshgrid(np.arange(0, 140, 0.5), np.arange(0.2, 1.0, 0.005))
grille = pd.DataFrame({"clics_par_min": V.ravel(), "linearite_souris": L.ravel()})
print("\nzones séparées sur une grille de 280 x 160 points :")
for nom, m in modeles.items():
    p = m.predict(grille).reshape(V.shape)
    print(f"  {nom:18s} bot {ndimage.label(p)[1]}, humain {ndimage.label(1 - p)[1]}")

# 3. Les sessions étiquetées humaines dans le coin du trou de l'arbre (66 à 76 clics/min).
trou = s1[s1["clics_par_min"].between(66, 76) & (s1["linearite_souris"] > 0.8) & (s1["est_bot"] == 0)]
print("\n" + trou[["session_id"] + DEUX + ["est_bot", "profil"]].to_string(index=False))
```

```bash
lab/mlops/py.sh mes-scripts/frontiere.py
```

```console
linéarité 0.84, vitesse de 20 à 80 par pas de 1 (B = bot, . = humain)
  logistique         ..............................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
  forêt 200 arbres   ..................BB...BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
  arbre sans limite  ................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
linéarité 0.86, vitesse de 20 à 80 par pas de 1 (B = bot, . = humain)
  logistique         .............................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
  forêt 200 arbres   ..................BBBB.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
  arbre sans limite  ............................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
linéarité 0.94, vitesse de 20 à 80 par pas de 1 (B = bot, . = humain)
  logistique         ..........................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
  forêt 200 arbres   ................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
  arbre sans limite  ................BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB...BBBBBBBB

zones séparées sur une grille de 280 x 160 points :
  logistique         bot 1, humain 1
  forêt 200 arbres   bot 1, humain 1
  arbre sans limite  bot 3, humain 3

 session_id  clics_par_min  linearite_souris  est_bot     profil
    4817697           71.2             0.925        0 bot_rapide
```

Chaque caractère est une vitesse, de 20 à 80 : le premier B de la logistique à 0,84 est le
trente et unième caractère, donc 50 clics par minute. Sur la ligne 0,94, l'arbre répond
trois points au milieu des B, de 70 à 72 clics par minute, la poche de la session 4817697.
La fonction `ndimage.label` de SciPy compte les zones d'un seul tenant sur la grille.

## Idée reçue

« Une frontière qui contourne chaque point est la marque d'un modèle précis. » Elle est la
marque d'un modèle qui a appris ses exemples, erreurs comprises. Sur le détecteur, la poche
la plus visible de l'arbre sans limite entoure un bot mal étiqueté : la frontière y répond
« humain » pour toutes les sessions neuves qui tomberont dans ce rectangle. Une frontière se
juge sur des sessions qu'elle n'a pas vues, pas à l'œil.

## Relances probables

- **Comment dessiner la frontière d'un modèle à quatre colonnes ?** On ne peut pas la voir
  entière : on fixe deux colonnes et on fait varier les deux autres, ou on trace la réponse
  le long d'une ligne, comme ici. scikit-learn propose `DecisionBoundaryDisplay` pour le cas
  de deux colonnes.
- **Comment rendre la frontière de l'arbre moins découpée ?** En limitant sa profondeur ou en
  imposant un nombre minimal de sessions par feuille, réglés par validation croisée, voir
  [[sup-arbre]] et [[m3-performance]].
- **Une logistique peut-elle tracer une courbe ?** Pas sur les colonnes brutes. En lui
  ajoutant des colonnes calculées, comme le carré de la vitesse ou le produit des deux
  colonnes, sa frontière reste une droite dans l'espace élargi mais devient courbe dans le
  plan d'origine, voir [[sup-logistique]].

## Sources

- #link https://scikit-learn.org/stable/modules/linear_model.html#logistic-regression — scikit-learn, guide « Linear Models », « Logistic regression » : malgré son nom, un modèle linéaire de classification : son score est une somme pondérée des colonnes.
- #link https://scikit-learn.org/stable/modules/tree.html#decision-trees — scikit-learn, guide « Decision Trees » : les prédictions d'un arbre sont constantes par morceaux, et un arbre trop complexe surapprend.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.inspection.DecisionBoundaryDisplay.html — scikit-learn, `DecisionBoundaryDisplay` : visualisation de la frontière de décision d'un modèle entraîné sur deux colonnes.
- #link https://docs.scipy.org/doc/scipy/reference/generated/scipy.ndimage.label.html — SciPy, `ndimage.label` : étiquette les zones d'un seul tenant d'un tableau et renvoie leur nombre.
