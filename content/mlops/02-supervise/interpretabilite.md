---
id: sup-interpretabilite
titre: "Performance ou interprétabilité : comment trancher ?"
niveau: 3
tags: [interpretabilite, decision]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury ne cherche pas un gagnant mais une méthode : mesurer l'écart réel entre les modèles,
puis demander qui doit comprendre la décision. Il attend des chiffres, une personne concrète
et une position argumentée. Répondre « on prend toujours le modèle le plus performant » ou
« toujours le plus simple », sans regarder l'usage, inquiète.

## Réponse en 30 secondes

Je tranche en deux temps. D'abord je mesure l'écart, par validation croisée et pli par pli :
sur le détecteur de bots, la forêt fait 0,946 de F1 contre 0,883 pour la logistique, et elle
gagne sur les cinq plis, de 0,021 à 0,134. L'écart est réel. Ensuite je demande qui lit la
décision. Si le modèle bloque seul un compte, la personne bloquée a droit à une raison, et
seule la logistique en donne une, colonne par colonne. Si le modèle signale des sessions à
des modérateurs qui décident, la forêt s'impose. Et je regarde l'entre-deux : un arbre de
profondeur 3, lisible, fait 0,911.

## Comprendre

L'**interprétabilité** est la capacité d'une personne à comprendre pourquoi un modèle décide
ce qu'il décide. Elle a deux étages : l'explication globale, quelles colonnes comptent en
général, et l'explication locale, pourquoi cette session-là. Le compromis vient de ce que les
modèles les plus souples, comme une forêt de 200 arbres, sont aussi ceux dont la décision ne
se résume pas en une phrase.

Le premier temps est de mesurer l'écart honnêtement. Sur les quatre mesures de comportement
de la semaine 1, la validation croisée découpe le jeu en cinq paquets, appelés plis, et note
chaque modèle cinq fois sur un pli qu'il n'a pas appris. La forêt obtient 0,946 de F1 en
moyenne, la logistique 0,883. Le F1 combine deux notes : le **rappel**, la part des bots
attrapés, et la précision, la part des alertes qui visent de vrais bots. La forêt gagne sur
les deux, 0,942 contre 0,851 de rappel et 0,951 contre 0,919 de précision.

Une moyenne peut cacher un écart dû à un seul pli chanceux. Le script donne donc l'écart pli
par pli : +0,049, +0,021, +0,134, +0,067 et +0,043. La forêt gagne les cinq fois, avec un
écart qui va de 0,021 à 0,134. Sur ces données, l'avantage de la forêt n'est pas un accident
de découpage. Sur l'ensemble du test de l'épisode [[m2a-supervise]], cela fait trois bots de
plus attrapés sur 36.

Le second temps est de demander qui doit comprendre la décision, et la réponse change le
choix. Prends la session 4813635, un humain qui clique vite, bloqué par la forêt à quatre
mesures. Tout ce que la forêt peut lui dire est une probabilité de 0,55 et le vote de 109
arbres sur 200. La logistique, qui ne le bloque pas, détaille son score : un point de départ
de −7,263, puis ce que chaque colonne ajoute, jusqu'à −0,998. Sur les cinq sessions
étiquetées humaines que bloque la forêt, quatre sont en réalité des bots mal étiquetés : la
forêt avait raison, mais elle ne peut le prouver à personne.

Trois lecteurs possibles se dessinent. L'utilisateur bloqué demande « pourquoi moi ? » et
attend une raison qu'il peut contester. Le support doit pouvoir répondre sans deviner.
Un auditeur peut exiger qu'une décision qui touche une personne soit justifiable. Pour ces
trois lecteurs, une explication locale exacte vaut plus que 0,063 de F1. Si le modèle ne fait que signaler des sessions à une équipe de modération qui relit et
décide, c'est un humain qui porte la justification, et la forêt peut gagner.

Cynthia Rudin a défendu en 2019 une position forte : pour une décision à fort enjeu, il vaut
mieux un modèle interprétable dès le départ qu'une explication fabriquée après coup pour
une boîte noire. Elle ajoute que, sur des données structurées en colonnes qui ont un sens, il
n'y a souvent pas d'écart significatif entre modèles complexes et modèles simples. Sur le
détecteur, l'écart existe, mais il se réduit : un arbre de profondeur 3, huit feuilles au
plus, lisible sur une page, fait 0,911. Avant de choisir entre les deux extrêmes, on cherche
le modèle lisible le plus performant.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/interpretabilite.py`. Prédis sur combien des cinq plis
la forêt bat la logistique, et où se place l'arbre de profondeur 3.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_validate
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import DecisionTreeClassifier

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X, y = s1[QUATRE], s1["est_bot"]
cv = StratifiedKFold(5, shuffle=True, random_state=0)
modeles = {
    "logistique": make_pipeline(StandardScaler(), LogisticRegression()),
    "arbre de profondeur 3": DecisionTreeClassifier(max_depth=3, random_state=0),
    "forêt 200 arbres": RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0),
}
f1 = {}
print("F1 sur chacun des 5 découpages, puis la moyenne")
for nom, m in modeles.items():
    r = cross_validate(m, X, y, cv=cv, scoring=["f1", "recall", "precision"])
    f1[nom] = r["test_f1"]
    print(f"  {nom:22s} {'  '.join(f'{v:.3f}' for v in r['test_f1'])}   moyenne {r['test_f1'].mean():.3f}"
          f"   rappel {r['test_recall'].mean():.3f}, précision {r['test_precision'].mean():.3f}")
ecart = f1["forêt 200 arbres"] - f1["logistique"]
print(f"\nforêt moins logistique, découpage par découpage : {'  '.join(f'{v:+.3f}' for v in ecart)}")
print(f"la forêt gagne sur {(ecart > 0).sum()} découpages sur 5 ; écart de {ecart.min():+.3f} à {ecart.max():+.3f}")
```

```bash
lab/mlops/py.sh mes-scripts/interpretabilite.py
```

```console
F1 sur chacun des 5 découpages, puis la moyenne
  logistique             0.844  0.958  0.844  0.870  0.898   moyenne 0.883   rappel 0.851, précision 0.919
  arbre de profondeur 3  0.826  0.936  0.913  0.958  0.923   moyenne 0.911   rappel 0.900, précision 0.924
  forêt 200 arbres       0.894  0.980  0.979  0.936  0.941   moyenne 0.946   rappel 0.942, précision 0.951

forêt moins logistique, découpage par découpage : +0.049  +0.021  +0.134  +0.067  +0.043
la forêt gagne sur 5 découpages sur 5 ; écart de +0.021 à +0.134
```

Les trois modèles sont notés sur les mêmes cinq plis, fixés par `StratifiedKFold` et sa
graine, ce qui rend la comparaison pli par pli légitime. L'arbre de profondeur 3 bat la
logistique sur trois plis et perd sur deux ; il gagne surtout en rappel, 0,900 contre 0,851.

## Idée reçue

« Les méthodes d'explication rendent n'importe quel modèle interprétable. » Une explication
fabriquée après coup pour une forêt est une approximation de ce que la forêt calcule, pas sa
raison. Rudin le dit sans détour : une telle explication ne peut pas être parfaitement
fidèle au calcul du modèle, sinon elle serait le modèle. La décomposition de la logistique,
elle, est le calcul exact du modèle, voir [[sup-explication-locale]].

## Relances probables

- **Comment savoir si un écart de F1 est significatif ?** On regarde l'écart pli par pli sur
  les mêmes plis, et on répète la validation croisée avec d'autres graines. Si l'écart change
  de signe d'un pli à l'autre, on ne peut pas conclure ; ici, il reste positif sur les cinq.
- **Que vaut une forêt si on l'explique globalement ?** L'importance par permutation dit
  quelles colonnes elle utilise, ce qui rassure sur ce qu'elle regarde, mais pas pourquoi
  elle a bloqué une session donnée, voir [[sup-importance]].
- **Le choix peut-il changer avec le temps ?** Oui : si les bots changent, comme en semaine 2,
  la performance des deux modèles bouge, et la comparaison se refait sur les nouvelles
  données, voir [[sup-no-free-lunch]].

## Sources

- #link https://arxiv.org/abs/1811.10154 — Cynthia Rudin, « Stop Explaining Black Box Machine Learning Models for High Stakes Decisions and Use Interpretable Models Instead » (2019) : pour les décisions à fort enjeu, préférer un modèle interprétable à l'explication d'une boîte noire ; sur des données structurées aux colonnes signifiantes, souvent pas d'écart significatif entre modèles complexes et simples ; une explication après coup n'est pas fidèle au calcul du modèle.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.cross_validate.html — scikit-learn, `cross_validate` : plusieurs mesures en une passe et la note de chaque pli dans `test_<mesure>`.
- #link https://scikit-learn.org/stable/modules/model_evaluation.html — scikit-learn, guide « Metrics and scoring » : définitions du rappel, de la précision et du F1 pour une classification binaire.
- #link https://scikit-learn.org/stable/modules/tree.html#decision-trees — scikit-learn, guide « Decision Trees » : un arbre est un modèle « boîte blanche », dont la décision s'explique par une logique booléenne.
