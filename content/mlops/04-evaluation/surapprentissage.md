---
id: eval-surapprentissage
titre: "Comment reconnaît-on qu'un modèle a appris par cœur ?"
niveau: 2
tags: [surapprentissage, validation-croisee]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut un symptôme mesurable, pas une définition. La réponse qui inquiète dit « quand le
score de test baisse », sans comparer au score d'apprentissage, ou croit qu'un score
d'apprentissage parfait est une bonne nouvelle.

## Réponse en 30 secondes

Le surapprentissage, overfitting en anglais, c'est un modèle qui recopie le bruit de ses
exemples en plus de la tendance. Son symptôme est un écart : un score excellent sur les
données apprises et nettement plus bas sur des données non vues. Sur Bot Hunter, un arbre sans
limite fait un F1 de 1,000 à l'apprentissage et 0,916 en validation croisée ; limité à quatre
niveaux, il fait 0,962 et 0,927. L'arbre libre a aussi neuf feuilles d'une seule session, et
six d'entre elles enferment chacune une étiquette fausse de la modération. Je mesure donc
l'écart en validation croisée, et je regarde la structure du modèle.

## Comprendre

Prends un arbre de décision sans aucune limite de profondeur, appris sur 2 100 sessions de la
semaine 1. Un arbre pose des questions successives sur les colonnes, du type « vitesse de clic
au-delà de 47,4 ? », et range chaque session dans une feuille, une case finale qui décide.
Sans limite, il pose des questions jusqu'à ce que chaque feuille ne contienne plus qu'une
seule classe, donc il finit par avoir raison sur toutes les sessions qu'il a vues.

Le F1 est un score de 0 à 1 qui monte quand le modèle attrape plus de bots et bloque moins
d'humains. La validation croisée coupe l'apprentissage en cinq parts, apprend sur quatre et
juge la cinquième, cinq fois, pour obtenir un score sur des sessions que chaque modèle n'a pas
vues. L'arbre libre fait 1,000 sur les parts apprises et 0,916 sur les parts jugées : l'écart
de 0,084 est la mesure chiffrée de son apprentissage par cœur. Limité à quatre niveaux, il
fait 0,962 et 0,927, soit un écart de 0,035.

Le deuxième symptôme se lit dans le modèle lui-même. L'arbre libre a 22 feuilles, dont neuf ne
contiennent qu'une seule session. Une feuille d'une session est une règle taillée pour un cas
unique, qui ne peut rien dire d'un autre cas. Le jeu Bot Hunter permet d'aller plus loin,
parce que son générateur connaît le vrai profil de chaque session : six sessions de
l'apprentissage portent une étiquette fausse, et chacune est seule dans sa feuille. L'arbre a
creusé une case exprès pour chaque erreur de la modération et y a recopié l'étiquette.

Sur un plan à deux colonnes, la même chose se voit : la frontière entre « bot » et « humain »
se découpe en petits rectangles autour de points isolés, comme des confettis. L'épisode
[[m3-performance]] montre cette frontière et la fait bouger avec la profondeur.

Une précaution de lecture. L'écart compte plus que le score d'apprentissage seul : un modèle
simple peut avoir 0,962 à l'apprentissage sans surapprendre. Et l'écart se mesure sur des
données jamais apprises, jamais sur le test qu'on garde pour la fin, sinon on finit par régler
le modèle pour ce test.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_surapp.py`, à côté de `commun.py`. Avant de
le lancer, prédis le nombre de feuilles d'une seule session dans chacun des deux arbres.

```python
# Deux symptômes du par-cœur : l'écart apprentissage/validation et les feuilles d'une session.
import numpy as np
from sklearn.model_selection import StratifiedKFold, cross_validate, train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)

for nom, arbre in (("sans limite ", DecisionTreeClassifier(random_state=0)),
                   ("profondeur 4", DecisionTreeClassifier(max_depth=4, random_state=0))):
    r = cross_validate(arbre, X_app, y_app, cv=plis, scoring="f1", return_train_score=True)
    arbre.fit(X_app, y_app)
    t = arbre.tree_
    feuilles = t.children_left == -1                       # un nœud sans enfant est une feuille
    taille = t.n_node_samples[feuilles]
    print(f"{nom}  F1 apprentissage {r['train_score'].mean():.3f}   "
          f"validation {r['test_score'].mean():.3f}   écart {r['train_score'].mean() - r['test_score'].mean():.3f}")
    print(f"              {feuilles.sum()} feuilles, dont {(taille == 1).sum()} d'une seule session ; "
          f"tailles : {sorted(taille.tolist())}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_surapp.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
sans limite   F1 apprentissage 1.000   validation 0.916   écart 0.084
              22 feuilles, dont 9 d'une seule session ; tailles : [1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 8, 9, 10, 10, 14, 16, 62, 68, 78, 464, 1348]
profondeur 4  F1 apprentissage 0.962   validation 0.927   écart 0.035
              10 feuilles, dont 1 d'une seule session ; tailles : [1, 2, 3, 8, 10, 10, 14, 68, 82, 1902]
```

`return_train_score=True` demande à `cross_validate` le score sur les plis appris en plus du
score sur le pli jugé. L'attribut `tree_` expose la structure de l'arbre : `children_left`
vaut -1 pour une feuille, et `n_node_samples` donne le nombre de sessions d'apprentissage de
chaque nœud.

## Idée reçue

« Un score parfait à l'apprentissage prouve que le modèle a tout compris. » Il prouve
seulement qu'il a tout retenu, y compris les six étiquettes fausses. Le score qui juge un
modèle est celui qu'il obtient sur des sessions qu'il n'a jamais vues.

## Relances probables

- **Et le défaut inverse ?** Un modèle trop contraint est médiocre partout, avec un écart
  faible, voir [[eval-sous-apprentissage]].
- **Comment corrige-t-on ?** En contraignant le modèle, par la profondeur, la taille minimale
  des feuilles ou le paramètre `C` d'une régression logistique, voir [[eval-regularisation]].
- **Plus de données aideraient-elles ?** Souvent : sur une courbe d'apprentissage, la
  validation de l'arbre libre monte quand le nombre de sessions apprises augmente. Mais
  collecter et étiqueter coûte des semaines, alors que contraindre le modèle coûte une ligne.

## Sources

- #link https://scikit-learn.org/stable/modules/learning_curve.html#validation-curve — scikit-learn, guide « Validation curves » : un score d'apprentissage élevé et un score de validation bas signalent le surapprentissage.
- #link https://scikit-learn.org/stable/modules/tree.html#tips-on-practical-use — scikit-learn, guide « Decision Trees », section « Tips on practical use » : les arbres surapprennent facilement sur beaucoup de colonnes, `min_samples_leaf` évite les feuilles d'un seul exemple.
- #link https://scikit-learn.org/stable/auto_examples/tree/plot_unveil_tree_structure.html — scikit-learn, exemple « Understanding the decision tree structure » : `children_left`, `n_node_samples` et le repérage des feuilles dans l'attribut `tree_`.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.cross_validate.html — scikit-learn, référence de `cross_validate` : `return_train_score` ajoute les scores sur les plis d'apprentissage.
