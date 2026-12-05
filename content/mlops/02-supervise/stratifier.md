---
id: sup-stratifier
titre: "Qu'est-ce qu'un découpage stratifié, et pourquoi en a-t-on besoin ici ?"
niveau: 1
tags: [decoupage, desequilibre]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un découpage au hasard peut fausser la note quand une classe
est rare. Il attend le mot stratifié, ce qu'il garantit, et un ordre de grandeur. Ignorer
que le jeu de test peut contenir deux fois plus ou deux fois moins de bots que la réalité
est la réponse qui inquiète.

## Réponse en 30 secondes

Un découpage stratifié garde la même proportion de chaque classe dans le jeu d'apprentissage
et dans le jeu de test. Le détecteur de bots n'a que 4 % de bots : 121 sessions sur 3000.
Avec un test de 300 sessions tiré au hasard, le nombre de bots varie de 6 à 17 selon la
graine, alors que la proportion réelle en donne 12. Le score du modèle dépend alors de la
chance du tirage autant que du modèle. Avec `stratify=y`, `train_test_split` met exactement
12 bots dans le test à chaque fois. Pour la validation croisée, `StratifiedKFold` fait la
même chose pli par pli.

## Comprendre

Pars du chiffre qui rend le problème aigu. Dans la semaine 1 de Bot Hunter, 121 sessions sur
3000 sont étiquetées bots, soit 4,0 %. Cette part de chaque classe s'appelle la
**distribution des classes**, et quand une classe est rare, on parle de classes
déséquilibrées. Un jeu de test de 300 sessions devrait donc contenir environ 12 bots.

Un tirage au hasard ne garantit pas ce nombre. Sur le labo, vingt tirages de 300 sessions,
avec les graines 0 à 19, donnent entre 6 et 17 bots. C'est le même phénomène qu'à pile ou
face : dix lancers donnent rarement cinq piles exactement, et l'écart relatif est d'autant
plus grand que l'événement est rare et l'échantillon petit.

Cet écart se répercute sur la note. Avec 6 bots dans le test, chaque bot raté fait perdre
un sixième du rappel, la part des bots attrapés ; avec 17 bots, moins d'un seizième. Deux
modèles identiques peuvent donc recevoir des notes très différentes, et un modèle médiocre
peut sembler bon parce que son test est tombé sur les bots les plus faciles. Comparer deux
modèles sur des tests aussi différents ne mesure plus les modèles.

Le découpage **stratifié** répond à ce problème. La fonction découpe séparément chaque
classe : elle tire 10 % des bots et 10 % des humains, puis les réunit. Le test reçoit
alors 12 bots sur 300 pour toutes les graines, et l'apprentissage garde ses 109 bots. Le
hasard choisit encore quelles sessions partent au test, mais plus combien de bots.

Stratifier ne fabrique aucun bot. Avec seulement 12 bots dans le test, la note reste fragile
: un bot raté de plus coûte encore un douzième du rappel. La stratification retire une
source de bruit, celle de la proportion, mais ne remplace pas un test plus grand ni la
répétition du découpage. C'est pourquoi l'épisode [[m2a-supervise]] garde 30 % des sessions
pour le test, soit 36 bots, et compare les modèles par validation croisée.

La validation croisée découpe le jeu en plusieurs paquets, appelés plis, et entraîne autant
de fois le modèle en gardant chaque fois un pli différent pour la note. `StratifiedKFold`
stratifie chaque pli. Il est même le choix par défaut : quand on passe `cv=5` à
`cross_val_score` avec un classifieur et des étiquettes binaires, scikit-learn utilise
`StratifiedKFold`, sans mélanger les lignes.

Un dernier cas demande prudence. Si les données suivent le temps, comme la semaine 1 puis la
semaine 2 du détecteur, la proportion de bots peut changer d'une période à l'autre. Une
stratification sur l'ensemble masquerait ce changement ; on découpe alors dans l'ordre du
temps, et on regarde la proportion de chaque période.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/stratifier.py`. Prédis l'écart entre le plus petit et
le plus grand nombre de bots sur vingt tirages au hasard de 300 sessions.

```python
import json

import pandas as pd
from sklearn.model_selection import train_test_split

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
y = s1["est_bot"]
print(f"semaine 1 : {len(y)} sessions, {y.sum()} bots, soit {y.mean():.1%}")

for strat in (None, y):
    nom = "stratifié" if strat is not None else "au hasard"
    bots = []
    for graine in range(20):
        _, y_test = train_test_split(y, test_size=0.1, stratify=strat, random_state=graine)
        bots.append(int(y_test.sum()))
    print(f"{nom:10s} bots dans un test de 300 sessions, 20 graines : de {min(bots)} à {max(bots)}")
    print("           " + " ".join(str(b) for b in bots))
```

```bash
lab/mlops/py.sh mes-scripts/stratifier.py
```

```console
semaine 1 : 3000 sessions, 121 bots, soit 4.0%
au hasard  bots dans un test de 300 sessions, 20 graines : de 6 à 17
           17 17 6 16 13 9 12 9 11 13 10 10 13 12 12 8 15 13 11 10
stratifié  bots dans un test de 300 sessions, 20 graines : de 12 à 12
           12 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12 12
```

Au hasard, le test reçoit de 6 à 17 bots, presque un facteur trois. Stratifié, il en reçoit
12 à chaque graine, la proportion de 4 % appliquée à 300 sessions. Les sessions choisies
changent d'une graine à l'autre ; seul leur nombre est fixé.

## Idée reçue

« Stratifier corrige le déséquilibre des classes. » Non : la stratification copie le
déséquilibre à l'identique dans chaque partie, elle ne le change pas. Le modèle apprend
toujours avec 4 % de bots, et l'exactitude reste trompeuse, puisqu'un modèle qui répond
toujours « humain » a raison 96 fois sur 100. Corriger le déséquilibre relève d'autres
outils, comme le poids des classes ou le choix du seuil, voir [[m3-performance]].

## Relances probables

- **Faut-il stratifier un problème de régression ?** Il n'y a pas de classes à préserver ;
  `train_test_split` refuse une cible continue avec `stratify`, parce qu'il prend chaque
  valeur pour une classe d'un seul exemple, sauf à découper d'abord la cible en tranches. En pratique, on vérifie que la distribution de la cible est comparable des
  deux côtés.
- **Que faire si une classe compte moins d'exemples que de plis ?** `StratifiedKFold` ne
  peut pas en mettre dans chaque pli et l'avertit. Il faut réduire le nombre de plis ou
  rassembler plus d'exemples de cette classe.
- **La stratification suffit-elle à comparer deux modèles ?** Non, la note varie encore avec
  les sessions tirées. On compare sur les mêmes plis, en regardant la note de chaque pli et
  pas seulement la moyenne, voir [[sup-interpretabilite]].

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.train_test_split.html — scikit-learn, `train_test_split` : avec `stratify`, les données sont découpées de façon stratifiée, en utilisant ce tableau comme étiquettes des classes.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#stratified-k-fold — scikit-learn, guide « Cross-validation », « Stratified k-fold » : chaque pli contient approximativement le même pourcentage de chaque classe que le jeu complet.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.cross_val_score.html — scikit-learn, `cross_val_score` : avec `cv` entier ou absent, un classifieur et des étiquettes binaires ou multiclasses, `StratifiedKFold` est utilisé, sans mélange.
