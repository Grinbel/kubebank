---
id: eval-pr-ou-roc
titre: "Courbe précision-rappel ou courbe ROC quand les bots sont rares ?"
niveau: 3
tags: [courbes, desequilibre, metriques]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu sais ce que chaque courbe met sur ses axes, et pourquoi l'une flatte un
modèle quand la classe positive est rare. La réponse qui inquiète présente une AUC ROC de 0,98
comme la preuve d'un excellent détecteur, sans regarder combien d'humains il bloque.

## Réponse en 30 secondes

La courbe ROC trace la part des bots attrapés contre la part des humains bloqués, pour tous
les seuils. Comme les humains sont 24 fois plus nombreux, une petite part d'humains bloqués
représente beaucoup de personnes, et la ROC ne le montre pas. La courbe précision-rappel
remplace la part d'humains bloqués par la précision, qui compare les humains bloqués aux bots
attrapés. Sur le
test de Bot Hunter, le même arbre a une AUC ROC de 0,983 et une précision moyenne de 0,849.
Saito et Rehmsmeier ont montré en 2015 que la précision-rappel renseigne mieux sur des classes
déséquilibrées. Je regarde les deux, mais je décide sur la précision-rappel.

## Comprendre

Les deux courbes décrivent le même modèle à tous les seuils de décision à la fois. Le seuil
est la probabilité de bot au-delà de laquelle le modèle bloque une session. La courbe ROC,
receiver operating characteristic, met en ordonnée le taux de vrais positifs, c'est-à-dire le
rappel, la part des bots attrapés. En abscisse, elle met le taux de faux positifs, la part des
humains bloqués parmi tous les humains. L'AUC, area under the curve, est l'aire sous la
courbe : 1 pour un modèle parfait, 0,5 pour un modèle qui tire au hasard.

Prends un arbre de décision de profondeur 4 et le test de la semaine 1 : 900 sessions, dont 36
bots et 864 humains. Au seuil de 0,02, il attrape 97,2 % des bots et bloque 5,1 % des humains.
Sur une courbe ROC, ce point est presque dans le coin idéal. Mais 5,1 % des humains, ce sont 44
personnes, face à 35 bots attrapés : moins d'une session bloquée sur deux est un bot. La ROC
divise les humains bloqués par le nombre total d'humains, un dénominateur énorme qui écrase le
problème.

La courbe précision-rappel garde le rappel, cette fois en abscisse, et met la précision en
ordonnée : les
bots attrapés divisés par toutes les sessions bloquées. Au même seuil, la précision vaut
44,3 %, et le problème saute aux yeux. Son aire se résume par la précision moyenne,
`average_precision_score`, une moyenne des précisions pondérée par les gains de rappel d'un
seuil au suivant. Pour l'arbre, elle vaut 0,849, contre 0,983 pour l'AUC ROC.

Les deux aires n'ont pas non plus le même point de départ. Pour un modèle qui tire au hasard,
l'AUC ROC vaut 0,5 quelle que soit la part de bots. La précision d'un tel modèle vaut la part
de bots, et Saito et Rehmsmeier rappellent que la ligne de base de la précision-rappel est donc
la part de positifs : 0,040 sur ce test. La semaine 2 le montre. L'arbre y fait une AUC ROC de
0,530, à peine au-dessus de 0,5, et une précision moyenne de 0,106 pour une base de 0,060. Les
deux disent qu'il a échoué, mais seule la précision-rappel se lit directement en sessions :
au seuil de 0,02, 120 humains bloqués pour 16 bots attrapés.

La ROC n'est pas inutile pour autant. Elle compare des modèles indépendamment de la part de
bots, ce qui sert quand cette part change d'une semaine à l'autre. Mais quand la classe utile
est rare et qu'un humain bloqué coûte cher, la précision-rappel est celle qui montre ce coût.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_courbes.py`, à côté de `commun.py`. Avant de
le lancer, prédis laquelle des deux aires sera la plus haute sur le test.

```python
# Aire sous la courbe ROC, précision moyenne, et un point des deux courbes lu en sessions.
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1, s2 = charge(1), charge(2)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
arbre = DecisionTreeClassifier(max_depth=4, random_state=0).fit(X_app, y_app)

for nom, X, y in (("test semaine 1", X_test, y_test), ("semaine 2", s2[NUMERIQUES], s2["est_bot"])):
    proba = arbre.predict_proba(X)[:, 1]
    print(f"{nom} : {len(y)} sessions, part de bots {y.mean():.3f}")
    print(f"  AUC ROC {roc_auc_score(y, proba):.3f}   "
          f"précision moyenne {average_precision_score(y, proba):.3f}")
    bloque = proba > 0.02                          # bloquer si la probabilité dépasse 0,02
    vp, fp = (bloque & (y == 1)).sum(), (bloque & (y == 0)).sum()
    print(f"  seuil 0,02 : {vp / (y == 1).sum():.1%} des bots, {fp / (y == 0).sum():.1%} des humains "
          f"({fp} personnes), précision {vp / (vp + fp):.1%}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_courbes.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
test semaine 1 : 900 sessions, part de bots 0.040
  AUC ROC 0.983   précision moyenne 0.849
  seuil 0,02 : 97.2% des bots, 5.1% des humains (44 personnes), précision 44.3%
semaine 2 : 3000 sessions, part de bots 0.060
  AUC ROC 0.530   précision moyenne 0.106
  seuil 0,02 : 8.8% des bots, 4.3% des humains (120 personnes), précision 11.8%
```

Les deux fonctions prennent les probabilités et non les décisions : elles balaient elles-mêmes
tous les seuils. Les 16 bots attrapés de la semaine 2 se déduisent du rappel de 8,8 % sur 181
bots.

## Idée reçue

« Une AUC ROC de 0,98, c'est un détecteur presque parfait. » Sur ce test, elle cache un point
de fonctionnement où plus d'une session bloquée sur deux est un humain. L'AUC ROC résume un
classement, pas le coût des erreurs quand la classe utile est rare.

## Relances probables

- **Qu'est-ce que la précision moyenne exactement ?** La somme des précisions à chaque seuil,
  pondérées par l'augmentation du rappel depuis le seuil précédent ; scikit-learn la préfère à
  une aire calculée par interpolation linéaire, qui peut être trop optimiste.
- **Une AUC peut-elle choisir le seuil ?** Non, elle résume tous les seuils ; le seuil se
  choisit ensuite selon une règle métier, voir [[eval-seuil]].
- **Pourquoi l'AUC ROC s'effondre-t-elle en semaine 2 ?** Parce que les nouveaux bots
  reçoivent la même probabilité que la plupart des humains, donc le modèle ne sait plus les
  classer avant eux ; l'épisode [[m3-performance]] le montre profil par profil.

## Sources

- #link https://doi.org/10.1371/journal.pone.0118432 — Saito et Rehmsmeier, « The Precision-Recall Plot Is More Informative than the ROC Plot When Evaluating Binary Classifiers on Imbalanced Datasets », PLOS ONE 10(3), 2015 : sur des classes déséquilibrées, la courbe ROC peut tromper et reste inchangée quand la part de positifs change, la précision-rappel renseigne mieux, et sa ligne de base est la part de positifs.
- #link https://scikit-learn.org/stable/modules/model_evaluation.html#receiver-operating-characteristic-roc — scikit-learn, guide « Metrics and scoring », section « Receiver operating characteristic (ROC) » : taux de vrais positifs contre taux de faux positifs pour tous les seuils, et aire sous la courbe.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.metrics.average_precision_score.html — scikit-learn, référence de `average_precision_score` : moyenne des précisions pondérée par l'augmentation du rappel, différente d'une aire par interpolation linéaire, qui peut être trop optimiste.
