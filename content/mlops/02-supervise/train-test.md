---
id: sup-train-test
titre: "Pourquoi découpe-t-on les données en entraînement et test ?"
niveau: 1
tags: [evaluation, decoupage]
verifie: labo
---

## Ce que l'intervieweur cherche

La question vérifie que tu sais d'où vient une note de modèle et pourquoi elle ne vaut rien
quand elle est mesurée sur les exemples appris. Le jury attend aussi la proportion usuelle et
le rôle de la graine. Annoncer un score sans dire sur quelles données il a été mesuré est la
réponse qui inquiète.

## Réponse en 30 secondes

Un modèle supervisé apprend à partir d'exemples étiquetés, et il peut les apprendre par cœur.
Le noter sur ces mêmes exemples revient à corriger une copie avec le corrigé sous les yeux.
On coupe donc les données en deux : le jeu d'apprentissage, par exemple 70 % des sessions,
sert à entraîner, et le jeu de test, mis de côté, sert seulement à noter à la fin. Sur le détecteur
de bots, un arbre sans limite obtient 1,000 de F1 sur ses exemples et 0,909 sur le test. La
fonction `train_test_split` fait ce découpage au hasard ; son paramètre `random_state` fixe
le tirage pour que le résultat se rejoue à l'identique.

## Comprendre

Prends les 3000 sessions de la semaine 1 du détecteur de bots. Chaque session est une ligne
de mesures, comme la vitesse de clic ou la régularité du rythme, et porte une **étiquette**,
1 pour bot et 0 pour humain, posée par l'équipe de modération. Apprendre, pour un modèle
supervisé, veut dire chercher une règle qui reproduit ces étiquettes à partir des mesures.

Le piège est qu'une règle assez souple reproduit toutes les étiquettes sans rien avoir
compris. Un arbre de décision sans limite de profondeur, une suite de `if` imbriqués que la
machine construit elle-même, peut créer une branche pour chaque session difficile. Sur le
labo, il obtient un F1 de 1,000 sur les sessions qu'il a apprises. Le F1 est une note de 0 à
1 qui monte quand on attrape plus de bots et qu'on bloque moins d'humains ; 1 veut dire
aucune erreur. Sur 900 sessions qu'il n'a jamais vues, le même arbre tombe à 0,909.

Ce second chiffre est le seul qui intéresse, parce qu'en production le modèle ne verra que
des sessions neuves. Le premier mesure la mémoire du modèle, pas sa capacité à prédire. Une
forêt aléatoire, qui fait la moyenne de 200 arbres, montre un écart plus petit, 0,964 contre
0,921 : elle colle moins à ses exemples, donc elle généralise un peu mieux.

```diagram
type: blocks
caption: Le jeu de test est mis de côté avant l'entraînement et ne sert qu'une fois, pour noter le modèle sur des sessions qu'il n'a pas vues.
nodes:
  - {id: s1, label: semaine 1, sub: "3000 sessions étiquetées", at: [1, 1], style: store}
  - {id: app, label: apprentissage, sub: "70 % : 2100 sessions", at: [2, 1]}
  - {id: test, label: test, sub: "30 % : 900 sessions", at: [2, 2], style: store}
  - {id: fit, label: "modèle.fit", sub: "voit mesures et étiquettes", at: [3, 1]}
  - {id: note, label: note finale, sub: "F1 sur le test", at: [3, 2], style: accent}
edges:
  - s1 -> app: tirage
  - s1 -> test: tirage
  - app -> fit
  - fit -> note: prédit
  - test -> note
```

La proportion arbitre entre deux besoins. Plus le jeu d'apprentissage est grand, mieux le
modèle apprend ; plus le jeu de test est grand, plus sa note est fiable. Sans `test_size`,
`train_test_split` garde 25 % pour le test. Ici, avec 30 %, le
test contient 900 sessions mais seulement 36 bots, et chaque bot raté pèse lourd dans la note.

Le tirage est aléatoire, et la note en dépend. Le même arbre, découpé avec cinq graines
différentes, obtient 0,895, 0,914, 0,914, 0,895 puis 0,730 sur le test. Une **graine** est le
nombre qui initialise le générateur de hasard : `random_state=42` redonne toujours les mêmes
paquets, ce qui rend le résultat reproductible. Elle ne rend pas la note juste. Pour cela, on
répète le découpage plusieurs fois et on fait la moyenne, ce que fait la validation croisée
présentée dans [[m3-performance]].

Une dernière règle découle du principe. Le test ne sert qu'une fois, à la fin. Si tu
retouches le modèle jusqu'à ce que sa note de test monte, le test est devenu un second jeu
d'apprentissage, et sa note redevient flatteuse.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/train_test.py`, à la racine du dépôt. Avant de le
lancer, prédis les deux F1 de l'arbre sans limite, puis l'écart entre les graines.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X, y = s1[QUATRE], s1["est_bot"]

X_app, X_test, y_app, y_test = train_test_split(X, y, test_size=0.3, stratify=y, random_state=42)
modeles = {
    "arbre sans limite": DecisionTreeClassifier(random_state=0),
    "forêt de 200 arbres": RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0),
}
print(f"{'modèle':20s} F1 apprentissage  F1 test")
for nom, m in modeles.items():
    m.fit(X_app, y_app)
    print(f"{nom:20s} {f1_score(y_app, m.predict(X_app)):16.3f}  {f1_score(y_test, m.predict(X_test)):.3f}")

print("\nF1 test de l'arbre sans limite selon la graine du découpage :")
notes = []
for graine in range(5):
    a, t, ya, yt = train_test_split(X, y, test_size=0.3, stratify=y, random_state=graine)
    notes.append(f1_score(yt, DecisionTreeClassifier(random_state=0).fit(a, ya).predict(t)))
print("  " + "  ".join(f"{n:.3f}" for n in notes))
a, t, _, _ = train_test_split(X, y, random_state=0)
print(f"\nsans test_size : apprentissage {len(a)}, test {len(t)}")
```

```bash
lab/mlops/py.sh mes-scripts/train_test.py
```

```console
modèle               F1 apprentissage  F1 test
arbre sans limite               1.000  0.909
forêt de 200 arbres             0.964  0.921

F1 test de l'arbre sans limite selon la graine du découpage :
  0.895  0.914  0.914  0.895  0.730

sans test_size : apprentissage 2250, test 750
```

L'arbre ne fait aucune erreur sur ses 2100 sessions d'apprentissage, et sa note de test
varie de 0,730 à 0,914 selon le tirage. Ces deux faits disent la même chose : une note
mesurée une seule fois, ou sur les exemples appris, ne décrit pas le modèle. La dernière
ligne confirme la valeur par défaut, 750 sessions sur 3000, soit 25 %.

## Idée reçue

« Un score de 100 % sur mes données prouve que le modèle est excellent. » C'est l'inverse
qu'il faut soupçonner. Les étiquettes de Bot Hunter contiennent des erreurs de modération,
et un modèle qui les reproduit toutes a forcément appris ces erreurs par cœur. Un score
parfait sur l'apprentissage annonce un écart avec le test, pas une qualité.

## Relances probables

- **Pourquoi un troisième jeu, dit de validation ?** Pour régler le modèle, par exemple la
  profondeur de l'arbre, il faut comparer plusieurs réglages. Si on les compare sur le test,
  on choisit celui que le test favorise par chance ; on les compare donc sur une validation
  et on garde le test pour la note finale, voir [[m3-performance]].
- **Que fait `stratify=y` dans le script ?** Il garde la même part de bots des deux côtés du
  découpage. Avec 4 % de bots, un tirage purement aléatoire peut en mettre trop peu dans le
  test, voir [[sup-stratifier]].
- **Peut-on découper au hasard des données qui suivent le temps ?** Non quand le modèle doit
  prédire le futur : il faut entraîner sur le passé et tester sur la suite. Bot Hunter le
  fait en gardant la semaine 2 pour la production, voir [[m1-eveil]].

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.train_test_split.html — scikit-learn, `train_test_split` : `test_size` vaut 0,25 quand ni `test_size` ni `train_size` ne sont donnés ; `random_state` fixe le mélange ; `stratify` découpe en gardant les proportions des classes.
- #link https://scikit-learn.org/stable/modules/cross_validation.html — scikit-learn, guide « Cross-validation » : apprendre et tester sur les mêmes données est une erreur méthodologique ; on garde un jeu de test à part, et la validation croisée répète le découpage.
- #link https://scikit-learn.org/stable/modules/tree.html#decision-trees — scikit-learn, guide « Decision Trees », liste des défauts : un arbre peut devenir trop complexe et mal généraliser, le surapprentissage ; limiter la profondeur ou fixer un nombre minimal d'exemples par feuille l'évite.
