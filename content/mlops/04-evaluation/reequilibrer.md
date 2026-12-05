---
id: eval-reequilibrer
titre: "Classes déséquilibrées : faut-il pondérer, rééchantillonner ou déplacer le seuil ?"
niveau: 4
tags: [desequilibre, seuil, entretien]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut voir si tu connais les trois leviers, où chacun agit, et surtout si tu les compares par
une mesure honnête plutôt que par réflexe. La réponse qui inquiète applique SMOTE ou
`class_weight="balanced"` par principe, ou rééchantillonne le jeu de test.

## Réponse en 30 secondes

Trois leviers existent. Pondérer, avec `class_weight`, fait compter chaque bot davantage
pendant l'apprentissage. Rééchantillonner recopie des bots ou retire des humains dans le jeu
d'apprentissage. Déplacer le seuil ne touche pas au modèle, seulement à la décision. Je les
compare en validation croisée, sur les mêmes plis et la même métrique, et je ne touche jamais au
jeu de test. Sur Bot Hunter, un arbre de profondeur 4 garde le même rappel de 0,894 avec
`class_weight="balanced"`, mais bloque 18 humains au lieu de 3 ; déplacer le seuil gagne un bot
sans bloquer un humain de plus. Aucun levier n'est une recette.

## Comprendre

Avec 85 bots pour 2 015 humains dans l'apprentissage, un modèle qui minimise ses erreurs peut
se contenter de bien classer la majorité. Les trois leviers corrigent cela à trois endroits
différents de la chaîne, et c'est ce qui permet de les comparer.

```diagram
type: blocks
caption: "Chaque levier agit à un endroit différent ; le jeu de test, lui, reste tel quel pour mesurer."
nodes:
  - {id: don, label: données d'apprentissage, sub: "rééchantillonner", at: [1, 1], style: store}
  - {id: fit, label: apprentissage, sub: "class_weight", at: [2, 1]}
  - {id: proba, label: probabilité, sub: "predict_proba", at: [3, 1]}
  - {id: dec, label: décision, sub: "déplacer le seuil", at: [3, 2], style: accent}
  - {id: test, label: jeu de test, sub: "jamais modifié", at: [1, 2], style: muted}
edges:
  - don -> fit
  - fit -> proba
  - proba -> dec
  - test --> dec: mesure à la fin
```

Le premier levier est la pondération. `class_weight="balanced"` donne à chaque classe un poids
inverse de sa fréquence : le nombre de sessions divisé par deux fois le nombre de sessions de la
classe. Un bot pèse alors 12,35 et un humain 0,52, si bien que l'arbre choisit ses questions
comme s'il y avait autant de bots que d'humains. En validation croisée, son rappel reste à
0,894, mais il bloque 18 humains au lieu de 3, et son F1 tombe de 0,927 à 0,849. Sur ces
données, la pondération pousse l'arbre à tailler des cases plus larges autour des bots, sans en
attraper davantage.

Le deuxième levier est le rééchantillonnage : recopier des bots, sur-échantillonnage, ou retirer
des humains, sous-échantillonnage, voire fabriquer des bots synthétiques, comme SMOTE,
Synthetic Minority Over-sampling Technique. scikit-learn ne le fait pas lui-même ; la bibliothèque imbalanced-learn le propose,
et elle n'est pas installée dans le conteneur du labo. Pour un arbre, recopier les bots a un
effet proche de la pondération, puisque les deux augmentent leur poids dans le calcul des
questions. Le rééchantillonnage ne se fait que sur la partie apprise de chaque pli, jamais
avant de couper.

Le troisième levier est le seuil. Le modèle reste le même, on change seulement la probabilité
au-delà de laquelle il bloque. Au seuil de 0,1667, choisi par une règle écrite d'avance, l'arbre
attrape un bot de plus, avec toujours 3 humains bloqués. C'est le levier le moins coûteux,
puisqu'il ne demande aucun réentraînement, et il se règle sur la même validation croisée. Mais
ce F1 de 0,933 est mesuré sur les probabilités qui ont servi à choisir le seuil, donc il est
optimiste : seul le test, regardé une fois, tranchera.

Reste l'interdit : rééchantillonner le jeu de test. Le script recopie chaque bot du test 24 fois
pour équilibrer les classes. Le modèle et ses décisions n'ont pas changé, et pourtant la
précision passe de 0,875 à 0,994, parce que les mêmes cinq humains bloqués se noient parmi 864
copies de bots. Le test doit garder la part de bots du monde réel, sinon il mesure un monde qui
n'existe pas.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_reequil.py`, à côté de `commun.py`. Avant
de le lancer, prédis lequel des trois remèdes bloquera le plus d'humains.

```python
# Trois remèdes au déséquilibre, mesurés sur les mêmes probabilités hors pli.
import numpy as np
import pandas as pd
from sklearn.metrics import f1_score, precision_score, recall_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict, train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)


def bilan(nom, y, p):
    print(f"  {nom:30s} rappel {recall_score(y, p):.3f}   humains bloqués "
          f"{int(((p == 1) & (y == 0)).sum()):3d}   précision {precision_score(y, p):.3f}   "
          f"F1 {f1_score(y, p):.3f}")


print(f"Validation croisée sur l'apprentissage ({len(y_app)} sessions, {y_app.sum()} bots)")
for nom, poids, seuil in (("rien, seuil 0,5", None, 0.5),
                          ("class_weight balanced, 0,5", "balanced", 0.5),
                          ("rien, seuil 0,1667", None, 0.1667)):
    arbre = DecisionTreeClassifier(max_depth=4, class_weight=poids, random_state=0)
    proba = cross_val_predict(arbre, X_app, y_app, cv=plis, method="predict_proba")[:, 1]
    bilan(nom, y_app, (proba > seuil).astype(int))

arbre = DecisionTreeClassifier(max_depth=4, random_state=0).fit(X_app, y_app)
p = pd.Series(arbre.predict(X_test), index=X_test.index)
print("Test semaine 1, au seuil 0,5")
bilan("tel qu'il est", y_test, p)
bots = y_test[y_test == 1].index
gonfle = np.concatenate([y_test.index] + [bots] * 23)   # chaque bot recopié 23 fois de plus
bilan("bots du test recopiés x24", y_test.loc[gonfle], p.loc[gonfle])
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_reequil.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
Validation croisée sur l'apprentissage (2100 sessions, 85 bots)
  rien, seuil 0,5                rappel 0.894   humains bloqués   3   précision 0.962   F1 0.927
  class_weight balanced, 0,5     rappel 0.894   humains bloqués  18   précision 0.809   F1 0.849
  rien, seuil 0,1667             rappel 0.906   humains bloqués   3   précision 0.963   F1 0.933
Test semaine 1, au seuil 0,5
  tel qu'il est                  rappel 0.972   humains bloqués   5   précision 0.875   F1 0.921
  bots du test recopiés x24      rappel 0.972   humains bloqués   5   précision 0.994   F1 0.983
```

Les trois lignes du haut utilisent les mêmes plis, donc la comparaison est loyale. Leurs
scores sont calculés sur les probabilités hors pli regroupées, ce qui suffit pour comparer,
mais la documentation de `cross_val_predict` prévient qu'ils ne mesurent pas forcément la
généralisation. Les deux du
bas montrent un seul modèle mesuré deux fois : seul le jeu a changé.

## Idée reçue

« Sur des classes déséquilibrées, il faut toujours rééquilibrer. » Ici, en validation croisée,
la pondération dégrade l'arbre, et le seuil fait aussi bien ou un peu mieux pour un coût nul. Le déséquilibre est d'abord un problème de
mesure : avec la bonne métrique et le bon seuil, un modèle non pondéré suffit souvent.

## Relances probables

- **Pourquoi la pondération n'aide-t-elle pas ici ?** Parce que les bots de la semaine 1 sont
  déjà bien séparés : l'arbre non pondéré en attrape 89 %, et les poids ne servent qu'à élargir
  ses cases vers les humains voisins. Sur des classes plus mêlées, le résultat peut s'inverser.
- **Le seuil et la pondération se combinent-ils ?** Oui : un modèle pondéré a des probabilités
  décalées vers le haut, et son seuil doit se régler à part. On compare alors chaque couple en
  validation croisée, voir [[eval-seuil]].
- **Où placer le rééchantillonnage dans un pipeline ?** Dans le pipeline lui-même, appliqué aux
  seules sessions apprises de chaque pli. Le faire avant de couper recopierait des bots dans les
  plis jugés, une fuite de données.

## Ce qui distingue une réponse senior

Un senior part du coût des erreurs et de la métrique avant de toucher au modèle, et mesure
chaque levier sur les mêmes plis. Il sait que pondérer ou rééchantillonner déforme les
probabilités : sur Bot Hunter, la probabilité moyenne hors pli de l'arbre pondéré vaut 0,063,
alors que la vraie part de bots est 0,040, et celle de l'arbre non pondéré 0,040. C'est gênant
si un autre système lit ces nombres comme des probabilités. Enfin, il rappelle que ces chiffres viennent de 85 bots : l'écart
de 0,006 entre le seuil déplacé et le seuil par défaut tient à un seul bot. Le test le
confirme : l'épisode [[m3-performance]] y mesure un F1 de 0,909 au seuil de 0,1667, contre
0,921 au seuil de 0,5, parce qu'une session étiquetée humain tombe pile sur une probabilité de
0,5. Aucun des deux seuils ne bat l'autre de façon sûre.

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.DecisionTreeClassifier.html — scikit-learn, référence de `DecisionTreeClassifier` : `class_weight="balanced"` pondère chaque classe par n_samples / (n_classes × effectif de la classe).
- #link https://scikit-learn.org/stable/modules/classification_threshold.html — scikit-learn, guide « Tuning the decision threshold for class prediction » : la règle de 0,5 de `predict` n'est pas idéale dans la plupart des cas, et le seuil se règle après l'apprentissage par validation croisée.
- #link https://github.com/scikit-learn-contrib/imbalanced-learn — imbalanced-learn, dépôt du projet : bibliothèque de techniques de rééchantillonnage pour classes déséquilibrées, compatible avec scikit-learn.
- #link https://github.com/scikit-learn-contrib/imbalanced-learn/blob/master/imblearn/over_sampling/_smote/base.py — imbalanced-learn, code de la classe `SMOTE` : implémentation de la Synthetic Minority Over-sampling Technique.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.cross_val_predict.html — scikit-learn, référence de `cross_val_predict` : chaque session reçoit la prédiction d'un modèle appris sans son pli, et un score calculé sur ces prédictions regroupées n'est pas forcément une mesure valide de la généralisation.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, guide « Common pitfalls and recommended practices », section « Data leakage » : toute transformation apprise sur les données doit l'être sur la seule partie d'apprentissage, d'où l'usage d'un pipeline.
