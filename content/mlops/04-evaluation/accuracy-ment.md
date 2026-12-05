---
id: eval-accuracy-ment
titre: "Pourquoi 99 % d'accuracy peut-il être un échec ?"
niveau: 1
tags: [accuracy, desequilibre, metriques]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu demandes la part de chaque classe avant de te réjouir d'un score. La
réponse qui inquiète prend 99 % pour une preuve de qualité, sans le comparer à ce que ferait
un programme qui ne regarde rien.

## Réponse en 30 secondes

L'accuracy, l'exactitude en français, compte la part de bonnes réponses, et elle donne le
même poids à chaque session. Quand les bots ne font que 4 % du trafic, répondre « humain »
partout donne déjà 96 % sans attraper un seul bot. Un score ne se lit donc qu'à côté de
celui de ce modèle naïf. Sur Bot Hunter, un arbre fait 99,2 % sur le test contre 96,0 %
pour le naïf ; la semaine suivante, il fait 94,1 % contre 94,0 %, en n'attrapant que 15 bots
sur 181. Je demande toujours la part de bots, le score du naïf et la matrice de confusion.

## Comprendre

Prends le test de la semaine 1 : 900 sessions mises de côté, dont 36 bots, soit 4 %.
L'exactitude, accuracy en anglais, est le nombre de bonnes réponses divisé par le nombre de
sessions. Un humain classé humain et un bot classé bot comptent chacun pour une bonne
réponse, et rien ne distingue les deux. Comme il y a 864 humains pour 36 bots, les humains
font presque tout le score.

Le modèle naïf, ou modèle de référence, est le plus bête possible : il répond toujours la
classe la plus fréquente, ici « humain », sans lire une seule colonne. scikit-learn le fournit
sous le nom `DummyClassifier`, et sa documentation le présente comme un contrôle de bon sens.
Sur ce test, il a raison 864 fois sur 900, soit 96,0 %, et il n'attrape aucun bot. Le plancher
du score n'est donc pas 0 % ni 50 %, mais 96 %.

```diagram
type: blocks
caption: "Sur le test, le naïf a raison pour les 864 humains et tort pour les 36 bots, soit 96 % sans rien apprendre."
nodes:
  - {id: test, label: test semaine 1, sub: "900 sessions", at: [1, 1], style: store}
  - {id: naif, label: toujours humain, sub: "ne lit aucune colonne", at: [2, 1], style: accent}
  - {id: hum, label: 864 humains, sub: "classés humain : justes", at: [3, 1]}
  - {id: bot, label: 36 bots, sub: "classés humain : ratés", at: [3, 2], style: muted}
edges:
  - test -> naif
  - naif -> hum
  - naif -> bot
```

Un arbre de décision appris sur les 70 % restants fait 99,2 % sur ce test. Comparé au naïf,
il gagne 3,2 points, et ce gain correspond à 35 bots attrapés sur 36 : sur ce test, l'arbre
est bon. La semaine 2 montre le piège. Les bots y font 6 % du trafic, le naïf monte à
94,0 %, et l'arbre fait 94,1 % en n'attrapant que 15 bots sur 181. Un tableau de bord qui
n'affiche que l'exactitude montre alors une baisse de cinq points, alors que le modèle a
perdu presque toute son utilité.

La règle qui en découle tient en une phrase : un score se compare toujours à celui du
modèle naïf sur le même jeu. Ensuite, on regarde des mesures qui isolent la classe rare,
comme le rappel, la part des bots attrapés, que la matrice de confusion permet de calculer,
voir [[eval-matrice-confusion]]. L'exactitude équilibrée, `balanced_accuracy_score`, en est
une autre : c'est la moyenne des taux de bonnes réponses de chaque classe, si bien que le
naïf y tombe à 50 % quelle que soit la part de bots.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_accuracy.py`, à côté de `commun.py`.
Avant de le lancer, prédis l'exactitude du naïf sur la semaine 2, où les bots font 6 %.

```python
# Exactitude d'un arbre et d'un « modèle » qui répond toujours humain, sur deux jeux.
from sklearn.dummy import DummyClassifier
from sklearn.metrics import accuracy_score, balanced_accuracy_score
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1, s2 = charge(1), charge(2)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)

arbre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)
naif = DummyClassifier(strategy="most_frequent").fit(X_app, y_app)

for nom, X, y in (("test semaine 1", X_test, y_test), ("semaine 2", s2[NUMERIQUES], s2["est_bot"])):
    print(f"{nom} : {len(y)} sessions, {y.mean():.1%} de bots")
    for m_nom, m in (("toujours humain", naif), ("arbre", arbre)):
        p = m.predict(X)
        print(f"  {m_nom:16s} exactitude {accuracy_score(y, p):.1%}   "
              f"équilibrée {balanced_accuracy_score(y, p):.1%}   "
              f"bots attrapés {int(((p == 1) & (y == 1)).sum()):3d} sur {int(y.sum())}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_accuracy.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
test semaine 1 : 900 sessions, 4.0% de bots
  toujours humain  exactitude 96.0%   équilibrée 50.0%   bots attrapés   0 sur 36
  arbre            exactitude 99.2%   équilibrée 98.3%   bots attrapés  35 sur 36
semaine 2 : 3000 sessions, 6.0% de bots
  toujours humain  exactitude 94.0%   équilibrée 50.0%   bots attrapés   0 sur 181
  arbre            exactitude 94.1%   équilibrée 53.9%   bots attrapés  15 sur 181
```

Le découpage `stratify` garde 4 % de bots dans l'apprentissage et dans le test, et
`random_state=42` fixe le tirage pour que tes chiffres soient ceux-ci. En semaine 2,
l'exactitude de l'arbre ne se distingue plus de celle du naïf, alors que l'exactitude
équilibrée, à 53,9 %, dit tout de suite qu'il est à peine meilleur que le hasard.

## Idée reçue

« Au-dessus de 95 %, un modèle est bon. » Aucun seuil absolu n'existe, parce que le plancher
dépend de la part de la classe majoritaire. Le cours d'apprentissage automatique de Google
donne le cas extrême : sur un jeu à 1 % de positifs, un modèle qui répond toujours négatif
fait 99 % d'exactitude et ne sert à rien.

## Relances probables

- **Que demandes-tu à la place de l'exactitude ?** La matrice de confusion, qui sépare les
  bots attrapés, les bots ratés et les humains bloqués, puis le rappel et la précision qui en
  découlent, voir [[eval-matrice-confusion]] et [[eval-precision-rappel]].
- **Pourquoi l'arbre s'effondre-t-il en semaine 2 ?** Deux familles de bots y sont nouvelles
  et absentes de la semaine 1, donc aucun réglage ne pouvait les lui apprendre. L'épisode
  [[m3-performance]] le montre profil par profil.
- **L'exactitude est-elle parfois la bonne mesure ?** Oui, quand les classes ont des
  effectifs proches et que les deux erreurs coûtent autant. Ce n'est pas le cas d'un
  détecteur de bots, où la classe utile est rare.

## Sources

- #link https://scikit-learn.org/stable/modules/model_evaluation.html#dummy-estimators — scikit-learn, guide « Metrics and scoring », section « Dummy estimators » : comparer son modèle à des règles simples est un contrôle de bon sens, et la stratégie `most_frequent` prédit toujours la classe la plus fréquente.
- #link https://scikit-learn.org/stable/modules/model_evaluation.html#balanced-accuracy-score — scikit-learn, même guide, section « Balanced accuracy score » : moyenne du rappel de chaque classe, conçue pour les jeux déséquilibrés.
- #link https://developers.google.com/machine-learning/crash-course/classification/accuracy-precision-recall — Google, Machine Learning Crash Course, « Accuracy, recall, precision » : sur un jeu à 1 % de positifs, un modèle qui prédit toujours négatif fait 99 % d'exactitude sans servir à rien.
