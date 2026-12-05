---
id: eval-validation-croisee
titre: "Comment fonctionne la validation croisée, et pourquoi la stratifier ?"
niveau: 3
tags: [validation-croisee, stratification, evaluation]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut le mécanisme des k plis, la raison de la stratification quand une classe est rare, et
une idée de ce que le résultat vaut. La réponse qui inquiète annonce une moyenne au millième
sans sa dispersion, ou prend l'écart-type d'un seul découpage pour l'incertitude du score.

## Réponse en 30 secondes

La validation croisée coupe le jeu d'apprentissage en k parts, les plis. On apprend sur k − 1
plis, on juge le dernier, et on recommence k fois en changeant de pli jugé ; on rapporte la
moyenne des k scores et leur dispersion. Chaque session est jugée une fois par un modèle qui
ne l'a pas apprise. Stratifier garde la même part de bots dans chaque pli : sur Bot Hunter,
17 bots par pli au lieu de 10 à 23. Elle coûte k entraînements. Et un seul découpage ne dit
pas l'incertitude : le mien donnait 0,927 avec un écart-type de 0,015, mais sur dix découpages
stratifiés, les scores des plis vont de 0,710 à 0,971.

## Comprendre

Prends les 2 100 sessions d'apprentissage de la semaine 1, dont 85 bots, et un arbre de
décision de profondeur 4. Pour le juger sans toucher au test, on coupe ces sessions en cinq
plis de 420. L'arbre apprend sur quatre plis et rend un score sur le cinquième, puis on
recommence en jugeant un autre pli, cinq fois en tout. Le score est ici le F1, un nombre de 0 à
1 qui monte quand on attrape plus de bots et qu'on bloque moins d'humains.

```diagram
type: blocks
caption: "En validation croisée à cinq plis, chaque pli est jugé une fois par un modèle appris sur les quatre autres."
nodes:
  - {id: app, label: apprentissage, sub: "2 100 sessions, 85 bots", at: [1, 2], style: store}
  - {id: t1, label: "tour 1", sub: "apprend 2-5, juge 1", at: [2, 1]}
  - {id: t2, label: "tours 2 à 4", sub: "même geste, autre pli jugé", at: [2, 2]}
  - {id: t5, label: "tour 5", sub: "apprend 1-4, juge 5", at: [2, 3]}
  - {id: moy, label: cinq scores, sub: "moyenne et écart-type", at: [3, 2], style: accent}
edges:
  - app -> t1
  - app -> t2
  - app -> t5
  - t1 -> moy
  - t2 -> moy
  - t5 -> moy
```

Avec 4 % de bots, un découpage naïf fabrique des plis inégaux. `KFold` sans mélange coupe les
sessions dans l'ordre du fichier, et ses plis jugés contiennent de 10 à 23 bots : les cinq
juges ne passent pas le même examen, et le F1 d'un pli va de 0,778 à 0,966. `StratifiedKFold`
garde dans chaque pli à peu près la même part de chaque classe que dans l'ensemble, ici 17
bots par pli. Pour un classifieur, scikit-learn le choisit d'ailleurs tout seul quand on écrit
`cv=5`, mais sans mélanger les sessions.

L'écart-type mesure la dispersion des scores : en gros, la distance typique entre un score et
leur moyenne. Les plis stratifiés donnent 0,927 avec un écart-type de 0,015, bien plus resserré
que les 0,066 de `KFold`. La documentation de scikit-learn 1.9.1 met en garde contre cette
lecture : la stratification a été introduite pour des raisons pratiques, éviter un pli sans
aucun bot, et elle peut réduire artificiellement la dispersion entre plis, qui ne reflète plus
l'incertitude réelle. Le script mesure ce qu'il en est ici en répétant la validation croisée
sur dix découpages différents. Stratifiés, ils donnent une moyenne de 0,905, et l'écart-type
d'un découpage va de 0,015 à 0,092. Non stratifiés, la moyenne est de 0,902 et l'écart-type
moyen de 0,046, contre 0,042. Sur Bot Hunter, la stratification resserre donc à peine les
scores : le 0,927 et le 0,015 du premier découpage étaient surtout un tirage favorable, et
seule la répétition le montre.

La validation croisée a un coût : k entraînements au lieu d'un, et k fois plus si l'on répète
les découpages ou si l'on essaie plusieurs réglages. Elle a aussi une limite : elle suppose que
les sessions sont interchangeables. Quand les données ont un ordre dans le temps, ou plusieurs
sessions par utilisateur, il faut des découpages qui respectent cet ordre ou ces groupes, comme
`TimeSeriesSplit` ou `GroupKFold`.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_vc.py`, à côté de `commun.py`. Avant de le
lancer, prédis lequel des trois découpages aura les scores les plus resserrés, et si cela le
rend plus fiable.

```python
# Cinq plis : les bots de chaque pli, les cinq scores, et ce que fait cv=5 sans rien préciser.
from sklearn.model_selection import (KFold, RepeatedKFold, RepeatedStratifiedKFold,
                                     StratifiedKFold, check_cv, cross_val_score,
                                     train_test_split)
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
arbre = DecisionTreeClassifier(max_depth=4, random_state=0)

for nom, plis in (("KFold sans mélange", KFold(n_splits=5)),
                  ("KFold avec mélange", KFold(n_splits=5, shuffle=True, random_state=0)),
                  ("StratifiedKFold avec mélange", StratifiedKFold(n_splits=5, shuffle=True,
                                                                  random_state=0))):
    bots = [int(y_app.iloc[jugés].sum()) for _, jugés in plis.split(X_app, y_app)]
    f1 = cross_val_score(arbre, X_app, y_app, cv=plis, scoring="f1")
    print(f"{nom} : bots par pli jugé {bots}")
    print(f"  F1 par pli {f1.round(3).tolist()}   moyenne {f1.mean():.3f}   écart-type {f1.std():.3f}")

for nom, repete in (("stratifiés", RepeatedStratifiedKFold(n_splits=5, n_repeats=10, random_state=0)),
                    ("non stratifiés", RepeatedKFold(n_splits=5, n_repeats=10, random_state=0))):
    f1 = cross_val_score(arbre, X_app, y_app, cv=repete, scoring="f1").reshape(10, 5)
    print(f"10 découpages {nom} : moyenne {f1.mean():.3f}, plis de {f1.min():.3f} à {f1.max():.3f}, "
          f"écart-type d'un découpage {f1.std(axis=1).min():.3f} à {f1.std(axis=1).max():.3f} "
          f"(en moyenne {f1.std(axis=1).mean():.3f})")
print("cv=5 pour un classifieur :", check_cv(5, y_app, classifier=True))
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_vc.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
KFold sans mélange : bots par pli jugé [15, 22, 10, 23, 15]
  F1 par pli [0.966, 0.857, 0.778, 0.909, 0.933]   moyenne 0.889   écart-type 0.066
KFold avec mélange : bots par pli jugé [23, 13, 16, 17, 16]
  F1 par pli [0.857, 0.923, 0.97, 0.914, 0.786]   moyenne 0.890   écart-type 0.063
StratifiedKFold avec mélange : bots par pli jugé [17, 17, 17, 17, 17]
  F1 par pli [0.909, 0.938, 0.938, 0.941, 0.909]   moyenne 0.927   écart-type 0.015
10 découpages stratifiés : moyenne 0.905, plis de 0.710 à 0.971, écart-type d'un découpage 0.015 à 0.092 (en moyenne 0.042)
10 découpages non stratifiés : moyenne 0.902, plis de 0.769 à 1.000, écart-type d'un découpage 0.018 à 0.063 (en moyenne 0.046)
cv=5 pour un classifieur : StratifiedKFold(n_splits=5, random_state=None, shuffle=False)
```

`shuffle=True` mélange les sessions avant de les couper, et `random_state` fixe ce mélange pour
que les chiffres se rejouent. `RepeatedStratifiedKFold` refait la validation croisée dix fois
avec dix mélanges différents, et `RepeatedKFold` fait de même sans stratifier ;
`reshape(10, 5)` range les 50 scores en dix lignes, une par découpage, pour calculer l'écart-type
de chacun. `check_cv` montre le découpage que scikit-learn choisit quand on
lui passe seulement un nombre : stratifié, sans mélange.

## Idée reçue

« Un écart-type faible entre plis prouve que le score est fiable. » Cinq scores ne suffisent
pas à mesurer leur propre dispersion, et chaque pli ne contient que 17 bots. Sur Bot Hunter, le
premier découpage stratifié donne un écart-type de 0,015, un autre de 0,092, et dix découpages
donnent des scores de 0,710 à 0,971 pour le même arbre.

## Relances probables

- **Pourquoi ne pas garder un seul jeu de validation ?** Parce qu'avec 85 bots, un jeu de
  validation unique en contiendrait une vingtaine, et son score dépendrait du hasard du
  découpage ; la validation croisée utilise chaque session une fois et moyenne le bruit.
- **La validation croisée remplace-t-elle le jeu de test ?** Non : elle sert à régler, et le
  réglage retenu la rend optimiste. Le test reste à part pour la mesure finale, voir
  [[eval-jeu-test]].
- **Combien de plis choisir ?** Cinq ou dix sont les valeurs courantes. Plus de plis donnent
  des modèles appris sur plus de sessions, mais coûtent plus d'entraînements et laissent moins
  de bots dans chaque pli jugé.

## Sources

- #link https://scikit-learn.org/stable/modules/cross_validation.html#k-fold — scikit-learn, guide « Cross-validation » : un jeu de test reste à part pour l'évaluation finale ; k − 1 plis pour apprendre, un pour juger, la moyenne des k scores ; méthode coûteuse en calcul.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-iterators-with-stratification-based-on-class-labels — scikit-learn, même guide, section « Cross-validation iterators with stratification based on class labels » : la stratification évite des plis sans classe rare, et peut réduire artificiellement la dispersion entre plis, qui ne reflète plus l'incertitude.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#computing-cross-validated-metrics — scikit-learn, même guide, section « Computing cross-validated metrics » : avec `cv` entier, `cross_val_score` utilise `StratifiedKFold` pour un classifieur.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#a-note-on-shuffling — scikit-learn, même guide, section « A note on shuffling » : aucun mélange par défaut quand `cv` est un entier.
