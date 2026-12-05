---
id: eval-matrice-confusion
titre: "Que contient une matrice de confusion, et comment la lit-on ?"
niveau: 1
tags: [metriques, confusion]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut t'entendre nommer les quatre cases avec le vocabulaire du problème, et savoir dans
quel sens scikit-learn range les lignes et les colonnes. La réponse qui inquiète confond faux
positif et faux négatif, ou lit le tableau à l'envers.

## Réponse en 30 secondes

C'est un tableau de quatre cases qui croise la vérité et la prédiction. Pour un détecteur de
bots, le bot est la classe positive : les vrais positifs sont les bots attrapés, les faux
négatifs les bots ratés, les faux positifs les humains bloqués et les vrais négatifs les
humains laissés passer. Dans scikit-learn, `confusion_matrix` met la vérité en lignes et la
prédiction en colonnes, dans l'ordre 0 puis 1. Toutes les métriques courantes en dérivent :
exactitude, précision, rappel, F1. Sur la semaine 2, la case des bots ratés contient 166
sessions sur 181 bots, alors que l'exactitude affiche 94,1 %.

## Comprendre

Prends un arbre de décision limité à quatre niveaux de questions, appris sur 70 % de la
semaine 1. Sur la semaine 2, `confusion_matrix` rend un tableau de deux lignes et deux
colonnes : `[[2809 10] [166 15]]`. Ces quatre nombres disent tout ce que le modèle a fait sur
les 3 000 sessions, et l'exactitude n'en est qu'un résumé qui en écrase la plus grande partie.

Le vocabulaire tient en deux mots. La classe que l'on cherche est dite positive, ici le bot,
et l'autre négative. « Vrai » ou « faux » dit si le modèle a eu raison, « positif »
ou « négatif » dit ce qu'il a répondu. Un faux positif est donc une réponse « bot » fausse,
c'est-à-dire un humain bloqué, et un faux négatif une réponse « humain » fausse, un bot raté.

```diagram
type: blocks
caption: "Dans scikit-learn, la vérité est en lignes et la prédiction en colonnes ; ici l'arbre de profondeur 4 sur la semaine 2."
nodes:
  - {id: vn, label: vrais négatifs, sub: "2809 humains laissés", at: [1, 1]}
  - {id: fp, label: faux positifs, sub: "10 humains bloqués", at: [2, 1]}
  - {id: fn, label: faux négatifs, sub: "166 bots ratés", at: [1, 2], style: accent}
  - {id: vp, label: vrais positifs, sub: "15 bots attrapés", at: [2, 2]}
groups:
  - {label: "ligne 0 : vrais humains", from: [1, 1], to: [2, 1]}
  - {label: "ligne 1 : vrais bots", from: [1, 2], to: [2, 2]}
```

La documentation de scikit-learn précise que la case de la ligne i et de la colonne j compte
les exemples de classe vraie i prédits j, et prévient que d'autres références, comme
Wikipédia, prennent la convention inverse. Avant de lire un tableau, demande donc où est la
vérité. La méthode `ravel()` aplatit le tableau dans l'ordre vrais négatifs, faux positifs,
faux négatifs, vrais positifs, ce qui permet de nommer les quatre cases en une ligne.

Chaque métrique est une division entre cases. L'exactitude additionne les deux cases justes et
divise par le total : 2809 plus 15, sur 3 000, soit 94,1 %. La précision divise les bots
attrapés par toutes les sessions bloquées : 15 sur 25, soit 0,600. Le rappel divise les bots
attrapés par tous les bots : 15 sur 181, soit 0,083. La case de 2809 humains fait à elle seule
l'exactitude, alors que la case des 166 bots ratés est celle qui compte pour Bot Hunter.

Une dernière prudence : la matrice compte contre l'étiquette, pas contre la vérité. Sur le
test de la semaine 1, l'arbre bloque cinq sessions étiquetées humain ; le générateur du jeu,
qui connaît le vrai profil, dit que quatre d'entre elles sont des bots que la modération a
oubliés. Le modèle avait raison, et la matrice le compte comme une faute.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_matrice.py`, à côté de `commun.py`.
Avant de le lancer, prédis dans quelle case de la semaine 2 tombera le plus grand nombre.

```python
# La matrice de confusion brute de scikit-learn, puis ses quatre cases nommées.
from sklearn.metrics import confusion_matrix
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1, s2 = charge(1), charge(2)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
arbre = DecisionTreeClassifier(max_depth=4, random_state=0).fit(X_app, y_app)

for nom, X, y in (("test semaine 1", X_test, y_test), ("semaine 2", s2[NUMERIQUES], s2["est_bot"])):
    m = confusion_matrix(y, arbre.predict(X))
    print(f"{nom}, tableau brut (lignes = vérité 0 puis 1, colonnes = prédiction 0 puis 1) :")
    print(m)
    vn, fp, fn, vp = m.ravel()
    print(f"  humains laissés {vn}, humains bloqués {fp}, bots ratés {fn}, bots attrapés {vp}")
    print(f"  exactitude (vn+vp)/total = {(vn + vp) / m.sum():.3f}   "
          f"précision vp/(vp+fp) = {vp / (vp + fp):.3f}   rappel vp/(vp+fn) = {vp / (vp + fn):.3f}")

bloques = (arbre.predict(X_test) == 1) & (y_test == 0)
print("profil réel des « humains bloqués » du test :",
      s1.loc[X_test.index[bloques], "profil"].value_counts().to_dict())
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_matrice.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
test semaine 1, tableau brut (lignes = vérité 0 puis 1, colonnes = prédiction 0 puis 1) :
[[859   5]
 [  1  35]]
  humains laissés 859, humains bloqués 5, bots ratés 1, bots attrapés 35
  exactitude (vn+vp)/total = 0.993   précision vp/(vp+fp) = 0.875   rappel vp/(vp+fn) = 0.972
semaine 2, tableau brut (lignes = vérité 0 puis 1, colonnes = prédiction 0 puis 1) :
[[2809   10]
 [ 166   15]]
  humains laissés 2809, humains bloqués 10, bots ratés 166, bots attrapés 15
  exactitude (vn+vp)/total = 0.941   précision vp/(vp+fp) = 0.600   rappel vp/(vp+fn) = 0.083
profil réel des « humains bloqués » du test : {'bot_rapide': 4, 'gros_cliqueur': 1}
```

Le même arbre passe d'un rappel de 0,972 sur le test à 0,083 sur la semaine 2, pendant que
l'exactitude ne perd que cinq points. La colonne `profil` vient du générateur du jeu : elle
n'entre jamais dans un modèle et sert seulement à retrouver les étiquettes fausses.

## Idée reçue

« Un faux positif, c'est un bot qui passe. » C'est l'inverse : positif désigne la réponse du
modèle, donc un faux positif est une session que le modèle a déclarée bot à tort, un humain
bloqué. Le bot qui passe est un faux négatif.

## Relances probables

- **Comment passe-t-on de la matrice à la précision et au rappel ?** La précision regarde la
  colonne « prédit bot », le rappel la ligne « vrai bot » ; laquelle compter dépend du coût de
  chaque erreur, voir [[eval-precision-rappel]].
- **Et avec plus de deux classes ?** Le tableau a une ligne et une colonne par classe, et la
  diagonale porte les bonnes réponses. Les métriques se calculent classe par classe, puis se
  moyennent.
- **La matrice dépend-elle d'un réglage ?** Oui, du seuil de probabilité au-delà duquel le
  modèle répond « bot ». Le déplacer fait passer des sessions d'une colonne à l'autre, voir
  [[eval-seuil]].

## Sources

- #link https://scikit-learn.org/stable/modules/model_evaluation.html#confusion-matrix — scikit-learn, guide « Metrics and scoring », section « Confusion matrix » : la case (i, j) compte les observations de classe vraie i prédites j, la convention inverse existe ailleurs, et `ravel()` donne vrais négatifs, faux positifs, faux négatifs, vrais positifs en binaire.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.metrics.confusion_matrix.html — scikit-learn, référence de `confusion_matrix` : lignes pour les vraies classes, colonnes pour les classes prédites, dans l'ordre trié des étiquettes par défaut.
- #link https://developers.google.com/machine-learning/crash-course/classification/thresholding — Google, Machine Learning Crash Course, « Thresholds and the confusion matrix » : les quatre cases vrais et faux positifs et négatifs, et leur dépendance au seuil.
