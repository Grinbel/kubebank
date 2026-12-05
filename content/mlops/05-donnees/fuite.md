---
id: data-fuite
titre: "Qu'est-ce qu'une fuite de données ?"
niveau: 1
tags: [fuite, donnees]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une définition qui tient en une phrase et un exemple vécu, pas une liste de
précautions. Il attend les deux formes de fuite, la colonne qui contient la réponse et la
contamination entre apprentissage et test. Répondre « c'est quand le modèle surapprend »
inquiète : c'est confondre la fuite avec le surapprentissage.

## Réponse en 30 secondes

Une fuite de données, c'est une information que le modèle utilise pendant l'apprentissage
alors qu'il ne l'aura pas au moment de prédire, ou pas avec le même sens. Elle produit un score
trop beau en validation, puis un modèle mauvais en production. Dans mon détecteur de bots, le
numéro de session donnait un F1 de 1,000 en validation croisée, parce que les bots confirmés
avaient été renumérotés par l'outil de modération. La semaine suivante, le même modèle n'a
attrapé aucun des 181 bots. Il existe une seconde forme, plus discrète : une information du
jeu de test passe dans l'apprentissage, par exemple par une normalisation calculée sur tout le
fichier.

## Comprendre

Le jeu Bot Hunter décrit des sessions de navigation : vitesse de clic, rythme des requêtes,
trajectoire de la souris, et une étiquette posée par l'équipe de modération, 1 pour un bot et
0 pour un humain. Il contient aussi `session_id`, le numéro de chaque session. Un arbre de
décision limité à une seule question, « le numéro dépasse-t-il 4 844 530 ? », obtient un F1 de
1,000 en validation croisée sur la semaine 1. Le F1 est une note entre 0 et 1 qui combine les
bots attrapés et les fausses alertes ; 1,000 veut dire aucune erreur. La validation croisée
découpe le jeu en cinq parts, apprend sur quatre et juge sur la cinquième, cinq fois de suite.

La même règle, envoyée sur la semaine 2, classe bot zéro session sur 3 000. La cause est dans
la fabrication de la colonne : en semaine 1, les sessions confirmées comme bots ont été
réimportées depuis l'outil de modération, qui leur a donné des numéros d'un bloc à part. En
semaine 2, le flux de production numérote les sessions dans l'ordre d'arrivée, sans rien savoir
de l'étiquette. Le numéro portait donc l'étiquette elle-même pendant l'apprentissage, et plus
rien ensuite.

```diagram
type: blocks
caption: En semaine 1, le numéro de session est fabriqué après l'étiquette ; en production, il ne sait plus rien d'elle.
nodes:
  - {id: mod, label: modération, sub: "tranche : bot", at: [1, 1], style: ext}
  - {id: imp, label: réimport, sub: "bloc 4 870 000 et plus", at: [2, 1], style: accent}
  - {id: s1, label: semaine 1, sub: "F1 1,000 en validation", at: [3, 1], style: store}
  - {id: flux, label: flux de production, sub: "numéro = ordre d'arrivée", at: [2, 2], style: muted}
  - {id: s2, label: semaine 2, sub: "0 bot attrapé sur 181", at: [3, 2], style: store}
edges:
  - mod -> imp: l'étiquette d'abord
  - imp -> s1: session_id
  - flux -> s2: session_id
```

La documentation de scikit-learn définit la fuite ainsi : une information qui ne serait pas
disponible au moment de prédire est utilisée pour construire le modèle. Elle en donne aussi la
conséquence : une estimation trop optimiste en validation, puis un modèle moins bon en
production. Les deux moitiés de la phrase se lisent dans les chiffres de Bot Hunter.

La fuite prend deux formes. La fuite de cible, *target leakage*, est une colonne qui dérive de
l'étiquette ou de la façon dont elle a été posée : c'est le cas du numéro de session. La
contamination entre apprentissage et test est une information du jeu de validation qui passe
dans l'apprentissage. Elle arrive par une transformation calculée sur tout le fichier avant le
découpage, par des lignes en double présentes des deux côtés, ou par la même personne présente
dans les deux jeux.

Ne confonds pas fuite et surapprentissage. Un modèle qui surapprend a mémorisé le bruit de son
jeu d'apprentissage, et la validation croisée le voit, parce que son score chute sur la part
qu'il n'a pas vue. Une fuite trompe la validation croisée elle-même : chaque part de la
semaine 1 contient la même trace, donc le score reste parfait sur chacune. Seules des données
fabriquées autrement, comme la semaine 2, la révèlent.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt, à côté du dossier `lab`, sous le nom
`data_fuite.py`. Avant de le lancer, écris combien de bots de la semaine 2 la règle attrapera.

```python
# data_fuite.py : une colonne qui fait tout en semaine 1, et rien en semaine 2.
import pandas as pd
from sklearn.metrics import f1_score
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.tree import DecisionTreeClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
plis = StratifiedKFold(5, shuffle=True, random_state=0)
noeud = DecisionTreeClassifier(max_depth=1, random_state=0)  # une seule question

vc = cross_val_score(noeud, s1[["session_id"]], s1["est_bot"], cv=plis, scoring="f1")
print(f"validation croisée sur la semaine 1 : F1 {vc.mean():.3f}")
p2 = noeud.fit(s1[["session_id"]], s1["est_bot"]).predict(s2[["session_id"]])
print(f"règle : bot si session_id > {noeud.tree_.threshold[0]:.0f}")
print(f"semaine 2 : {p2.sum()} sessions classées bot, sur {s2['est_bot'].sum()} bots ; "
      f"F1 {f1_score(s2['est_bot'], p2):.3f}")
```

```bash
lab/mlops/py.sh data_fuite.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
validation croisée sur la semaine 1 : F1 1.000
règle : bot si session_id > 4844530
semaine 2 : 0 sessions classées bot, sur 181 bots ; F1 0.000
```

Le seuil appris tombe dans le vide qui sépare les numéros des humains de ceux des bots en
semaine 1. En semaine 2, tous les numéros sont sous ce seuil, donc toutes les sessions sont
classées humaines : le modèle répond comme s'il n'avait rien appris.

## Idée reçue

« La validation croisée me protège des fuites. » Elle protège du surapprentissage, pas de la
fuite. Elle découpe au hasard un jeu où la trace existe partout, donc elle mesure fidèlement la
capacité du modèle à lire une information qu'il n'aura plus en production. Ici, cinq plis sur
cinq donnent 1,000.

## Relances probables

- **Comment repères-tu une fuite avant la production ?** Un score proche de la perfection sur
  un problème réel est une alerte. On cherche la colonne qui fait tout, puis on demande pour
  chacune si on la connaîtra au moment de prédire, voir [[data-trop-beau]].
- **Une fuite peut-elle venir de la préparation, sans colonne suspecte ?** Oui : un scaler ou
  une sélection de variables ajustés sur tout le fichier voient le jeu de test. Le `Pipeline`
  l'empêche par construction, voir [[data-pipeline]].
- **Le numéro de session est-il toujours une fuite ?** Il n'est une fuite de cible que parce
  qu'il a été fabriqué après l'étiquette. Ailleurs, un identifiant reste une mauvaise variable
  pour une autre raison, voir [[data-identifiant]].

## Sources

- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls and recommended practices », section « Data leakage » : la fuite est l'usage, pour construire le modèle, d'une information indisponible au moment de prédire ; estimations trop optimistes, modèle moins bon en production.
- #link https://doi.org/10.1145/2020408.2020496 — Kaufman, Rosset et Perlich, « Leakage in data mining: formulation, detection, and avoidance », KDD 2011 : la fuite comme introduction d'une information sur la cible que le modèle ne devrait pas légitimement avoir.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#k-fold — scikit-learn, « Cross-validation », section « K-fold » : le jeu est découpé en k parts, chaque part sert une fois de jeu de test.
