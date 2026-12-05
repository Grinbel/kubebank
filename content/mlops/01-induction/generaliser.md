---
id: ind-generaliser
titre: "Que veut dire généraliser, et pourquoi le score sur les données d'entraînement ne prouve rien ?"
niveau: 2
tags: [generalisation, surapprentissage, test]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu sais où se mesure la valeur d'un modèle. La réponse attendue sépare le
score sur les exemples vus du score sur des exemples neufs, et explique pourquoi le premier
peut atteindre 100 % sans rien prouver. La réponse qui inquiète annonce un score sans dire
sur quelles données il a été mesuré.

## Réponse en 30 secondes

Généraliser, c'est réussir sur des exemples que le modèle n'a pas vus pendant
l'apprentissage. Le score sur les exemples d'entraînement ne le prouve pas, parce qu'un
modèle assez souple peut les apprendre par cœur, erreurs d'étiquette comprises. Sur Bot
Hunter, un arbre de décision sans limite de profondeur fait 100 % d'exactitude sur ses
2 100 sessions d'apprentissage, 99,2 % sur 900 sessions mises de côté, et 94,1 % la semaine
suivante, à peine plus que le « modèle » qui répond toujours humain. C'est pour cela qu'on
garde toujours un jeu de test que le modèle ne voit jamais, et qu'on se méfie même de lui
quand le monde change.

## Comprendre

Prends les 3 000 sessions de la semaine 1 de Bot Hunter et coupe-les en deux, au hasard :
2 100 pour apprendre, 900 pour juger. Le découpage est stratifié, c'est-à-dire qu'il garde
la même part de bots, 4 %, dans les deux morceaux. On entraîne ensuite un arbre de décision
sans limite de profondeur : il pose des questions « colonne <= seuil ? » jusqu'à ce que
chaque feuille ne contienne plus qu'une seule classe.

Sur ses propres exemples, l'arbre obtient 100 % d'exactitude, c'est-à-dire la part des
sessions bien classées. Ce chiffre ne dit rien de sa valeur, parce qu'un arbre sans limite
peut toujours ajouter une question pour isoler une session gênante. Le script le prouve :
la modération s'est trompée sur six sessions de l'échantillon d'apprentissage, et l'arbre
reproduit les six erreurs. Il a appris les réponses, y compris les fausses.

```diagram
type: blocks
caption: "Le même arbre, trois mesures : plus les sessions sont loin de celles qu'il a vues, plus le score baisse."
nodes:
  - {id: app, label: apprentissage, sub: "2 100 sessions, 100,0 %", at: [1, 1], style: store}
  - {id: arbre, label: arbre sans limite, sub: "profondeur 9, 22 feuilles", at: [2, 1], style: accent}
  - {id: test, label: test mis de côté, sub: "900 sessions, 99,2 %", at: [3, 1]}
  - {id: s2, label: semaine suivante, sub: "3 000 sessions, 94,1 %", at: [3, 2]}
  - {id: zero, label: « toujours humain », sub: "semaine suivante, 94,0 %", at: [2, 2], style: muted}
edges:
  - app -> arbre: fit
  - arbre -> test: predict
  - arbre -> s2: predict
  - zero -- s2: à comparer
```

Le score sur les 900 sessions mises de côté est la première vraie mesure de
généralisation : 99,2 % d'exactitude, 35 bots attrapés sur 36. Le glossaire de Google
définit la généralisation comme la capacité d'un modèle à prédire correctement sur des
données nouvelles, jamais vues. Ces 900 sessions sont nouvelles pour l'arbre, mais elles
viennent de la même semaine, des mêmes bots et de la même modération que celles qu'il a
apprises.

La semaine suivante est un test plus dur. Les bots ont ralenti, et l'arbre n'en attrape
que 15 sur 181. Son exactitude tombe à 94,1 %, alors qu'un « modèle » qui répond toujours
humain ferait 94,0 %, simplement parce que 94 % des sessions sont humaines. Le chiffre de
99,2 % mesurait la généralisation à des sessions de la même semaine, pas au monde de lundi.

Retiens donc deux règles de méthode. La première : un score ne vaut que s'il est mesuré sur
des exemples que le modèle n'a pas servi à fabriquer, ce que scikit-learn outille avec
`train_test_split` et, plus solidement, avec la validation croisée. La seconde : le jeu de
test doit ressembler à ce que le modèle verra en production. Quand les données suivent le
temps, on teste sur une période postérieure à l'apprentissage, comme la semaine 2 ici.
L'épisode [[m3-performance]] fait vivre ce choc en entier ; ici, il sert à poser le mot.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_generaliser.py`. Avant de le lancer,
prédis les trois exactitudes : apprentissage, test et semaine 2.

```python
# Un arbre sans limite : son score sur ses propres exemples, sur des exemples mis de côté, puis lundi.
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1, s2 = charge(1), charge(2)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)

arbre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)   # aucune limite de profondeur
print(f"profondeur {arbre.get_depth()}, {arbre.get_n_leaves()} feuilles")


def bilan(nom, X, y):
    p = arbre.predict(X)
    bots = int(y.sum())
    attrapes = int(((p == 1) & (y == 1)).sum())
    print(f"{nom:32s} exactitude {100 * (p == y).mean():5.1f} %   bots attrapés {attrapes:3d} sur {bots}")


bilan("apprentissage (2100 sessions)", X_app, y_app)
bilan("test mis de côté (900 sessions)", X_test, y_test)
bilan("semaine 2 (3000 sessions)", s2[NUMERIQUES], s2["est_bot"])
print(f"{'« toujours humain », semaine 2':32s} exactitude {100 * (s2['est_bot'] == 0).mean():5.1f} %")

# Les sessions où la modération s'est trompée (vérité du générateur) et que l'arbre a vues.
fausses = s1["est_bot"] != s1["profil"].str.startswith("bot_").astype(int)
vues = [i for i in X_app.index if fausses[i]]
recite = int((arbre.predict(s1.loc[vues, NUMERIQUES]) == s1.loc[vues, "est_bot"]).sum())
print(f"erreurs d'étiquette vues à l'apprentissage : {len(vues)}, recopiées par l'arbre : {recite}")
```

`NUMERIQUES`, défini dans `commun.py`, désigne les cinq colonnes de mesure : vitesse de
clic, intervalle moyen, écart-type des intervalles, linéarité de la souris et nombre de
requêtes.

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_generaliser.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
profondeur 9, 22 feuilles
apprentissage (2100 sessions)    exactitude 100.0 %   bots attrapés  85 sur 85
test mis de côté (900 sessions)  exactitude  99.2 %   bots attrapés  35 sur 36
semaine 2 (3000 sessions)        exactitude  94.1 %   bots attrapés  15 sur 181
« toujours humain », semaine 2   exactitude  94.0 %
erreurs d'étiquette vues à l'apprentissage : 6, recopiées par l'arbre : 6
```

Les 85 « bots » de l'apprentissage sont les sessions étiquetées bot, erreurs de la
modération comprises : l'arbre les retrouve toutes, y compris celles qui sont en réalité
humaines.

## Idée reçue

« 99 % sur le jeu de test, le modèle est prêt. » Le jeu de test de ce script venait de la
même semaine que l'apprentissage : il mesurait la capacité à reconnaître les bots de cette
semaine-là. Dès que les bots ont changé, le même arbre a fait à peine mieux que la réponse
constante « humain ».

## Relances probables

- **Comment savoir qu'un modèle a appris par cœur ?** L'écart entre le score
  d'apprentissage et le score de validation le trahit : 100 % contre 99,2 % ici, et l'écart
  se creuse avec la profondeur. L'épisode [[m3-performance]] trace la courbe complète.
- **Pourquoi l'exactitude est-elle un mauvais juge ici ?** Parce que 94 % des sessions sont
  humaines : répondre toujours « humain » fait déjà 94 %. Il faut compter les bots attrapés,
  comme le fait le script.
- **Que faire quand le monde change ?** Mesurer en continu sur les nouvelles données
  étiquetées et réentraîner, voir [[ind-adversaire]] et l'épisode [[m5-usine]].

## Sources

- #link https://developers.google.com/machine-learning/glossary#generalization — Google, glossaire du machine learning, « generalization » : la capacité d'un modèle à faire des prédictions correctes sur des données nouvelles, jamais vues.
- #link https://scikit-learn.org/stable/modules/cross_validation.html — scikit-learn, guide « Cross-validation » : apprendre et tester sur les mêmes données est une erreur méthodologique, un modèle qui répète les étiquettes vues aurait un score parfait sans rien prédire d'utile ; d'où un jeu de test mis de côté.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.train_test_split.html — scikit-learn, `train_test_split` : coupe les données en apprentissage et test ; `stratify` garde les proportions des classes.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html — scikit-learn, `TimeSeriesSplit` : pour des données ordonnées dans le temps, les plis de test suivent toujours ceux d'apprentissage.
