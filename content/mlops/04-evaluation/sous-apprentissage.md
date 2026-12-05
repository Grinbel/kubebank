---
id: eval-sous-apprentissage
titre: "Et à quoi ressemble un modèle qui n'a pas assez appris ?"
niveau: 2
tags: [sousapprentissage, courbe]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut voir si tu sais distinguer les deux défauts sur un même graphique, et si tu sais que
leurs remèdes sont opposés. La réponse qui inquiète propose plus de données pour un modèle qui
n'apprend même pas ses propres exemples.

## Réponse en 30 secondes

Le sous-apprentissage, underfitting en anglais, c'est un modèle trop contraint, ou privé des
bonnes colonnes, pour saisir la tendance. Il est médiocre partout, à l'apprentissage comme en
validation, avec un écart faible entre les deux. Sur Bot Hunter, un arbre d'une seule question
fait un F1 de 0,840 à l'apprentissage et 0,831 en validation, quand un arbre de profondeur 4
atteint 0,927 en validation. La courbe de validation montre les deux régimes côte à côte. Le
remède est de donner plus de liberté au modèle ou de meilleures colonnes, pas plus de données
du même genre.

## Comprendre

Prends un arbre de décision limité à une seule question, appris sur 2 100 sessions de la
semaine 1. Il choisit la meilleure coupure possible sur une seule colonne : « vitesse de clic
au plus 47,4 clics par minute ? ». Les bots rapides vont d'un côté, presque tous les humains de
l'autre, mais un bot qui clique moins vite que la coupure, ou un gros cliqueur humain qui la
dépasse, tombe du mauvais côté, et une seule question ne peut pas les rattraper.

Mesure son F1, un score de 0 à 1 qui monte quand on attrape plus de bots et qu'on bloque moins
d'humains, en validation croisée à cinq plis : 0,840 sur les sessions apprises, 0,831 sur les
sessions jugées. Les deux sont bas et presque égaux. C'est la signature du sous-apprentissage :
le modèle ne réussit même pas sur ses propres exemples, donc il n'a rien à recopier, et l'écart
reste faible.

La courbe de validation, `validation_curve` dans scikit-learn, répète cette mesure pour
plusieurs valeurs d'un réglage, ici la profondeur maximale de l'arbre. Un tel réglage, fixé
avant l'apprentissage, s'appelle un hyperparamètre. En lisant la courbe de gauche à droite, tu
traverses trois zones. À gauche, les deux scores montent ensemble : c'est le sous-apprentissage
qui se résorbe. Vers la profondeur 4, la validation culmine à 0,927. À droite, l'apprentissage
continue vers 1,000 pendant que la validation recule autour de 0,91 : c'est le
surapprentissage. La documentation de scikit-learn résume la lecture ainsi : deux scores bas
signalent le sous-apprentissage, un score d'apprentissage haut et un score de validation bas le
surapprentissage.

La courbe d'apprentissage, `learning_curve`, pose une autre question : ce modèle ferait-il
mieux avec plus de sessions ? Pour l'arbre d'une question, les deux scores se rejoignent vers
0,83 et 0,84 quand on passe à 1 680 sessions apprises par pli. À cette taille, le score
d'apprentissage plafonne à 0,84, au même niveau que la validation, donc ajouter des sessions du
même genre ne le fera guère monter : le plafond vient de la forme du modèle. Les petites tailles
sont bruitées, avec 0,936 puis 0,817 à l'apprentissage, parce que 168 sessions ne contiennent
que quelques bots.

Les causes du sous-apprentissage sont donc deux. Le modèle peut être trop contraint, comme ici,
et on relâche la contrainte. Ou les colonnes ne contiennent pas l'information, et aucun réglage
ne la crée : l'épisode [[m4-donnees]] construit une colonne de régularité qui manquait.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_sous.py`, à côté de `commun.py`. Avant de
le lancer, prédis la profondeur où la validation sera la plus haute.

```python
# Un arbre d'une seule question : la courbe de validation, puis l'effet de plus de données.
from sklearn.model_selection import (StratifiedKFold, learning_curve, train_test_split,
                                     validation_curve)
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
arbre = DecisionTreeClassifier(random_state=0)

print("F1 moyen sur 5 plis selon la profondeur maximale")
profondeurs = [1, 2, 4, 8, None]
app, val = validation_curve(arbre, X_app, y_app, param_name="max_depth",
                            param_range=profondeurs, cv=plis, scoring="f1")
for d, a, v in zip(profondeurs, app.mean(axis=1), val.mean(axis=1)):
    print(f"  profondeur {str(d or 'sans limite'):11s}  apprentissage {a:.3f}   validation {v:.3f}")

print("Profondeur 1, F1 selon le nombre de sessions apprises")
tailles, app, val = learning_curve(arbre.set_params(max_depth=1), X_app, y_app, cv=plis,
                                   scoring="f1", train_sizes=[0.1, 0.25, 0.5, 1.0])
for t, a, v in zip(tailles, app.mean(axis=1), val.mean(axis=1)):
    print(f"  {t:5d} sessions   apprentissage {a:.3f}   validation {v:.3f}")

une = DecisionTreeClassifier(max_depth=1, random_state=0).fit(X_app, y_app)
print(f"La seule question : {NUMERIQUES[une.tree_.feature[0]]} <= {une.tree_.threshold[0]:.3f} ?")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_sous.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
F1 moyen sur 5 plis selon la profondeur maximale
  profondeur 1            apprentissage 0.840   validation 0.831
  profondeur 2            apprentissage 0.902   validation 0.882
  profondeur 4            apprentissage 0.962   validation 0.927
  profondeur 8            apprentissage 0.994   validation 0.909
  profondeur sans limite  apprentissage 1.000   validation 0.916
Profondeur 1, F1 selon le nombre de sessions apprises
    168 sessions   apprentissage 0.936   validation 0.709
    420 sessions   apprentissage 0.929   validation 0.828
    840 sessions   apprentissage 0.817   validation 0.756
   1680 sessions   apprentissage 0.840   validation 0.831
La seule question : clics_par_min <= 47.400 ?
```

Les écarts de quelques centièmes entre profondeurs voisines, comme 0,909 et 0,916, sont du
même ordre que la dispersion d'un pli à l'autre : ce qui compte est la forme de la courbe, un
pic vers la profondeur 4 entre deux pentes. `train_sizes` donne les parts du jeu
d'apprentissage de chaque pli, ici de 10 % à 100 % des 1 680 sessions.

## Idée reçue

« Un modèle médiocre a besoin de plus de données. » Pas s'il sous-apprend : son score
d'apprentissage est déjà bas, donc il n'exploite pas les sessions qu'il a. Plus de données
aident un modèle qui surapprend, pas un modèle trop pauvre.

## Relances probables

- **Comment distingues-tu les deux défauts d'un coup d'œil ?** Par le score d'apprentissage :
  bas, c'est du sous-apprentissage ; haut avec une validation nettement plus basse, c'est du
  surapprentissage, voir [[eval-surapprentissage]].
- **Comment choisis-tu la bonne profondeur ?** En essayant plusieurs valeurs en validation
  croisée sur l'apprentissage seul, puis en gardant le test pour la fin, voir
  [[eval-regularisation]] et [[eval-jeu-test]].
- **Une régression logistique peut-elle sous-apprendre ?** Oui, si sa régularisation est trop
  forte : sur les cinq colonnes centrées-réduites de Bot Hunter, avec `C=0.001`, son F1 de validation tombe à 0,022, voir [[eval-regularisation]].

## Sources

- #link https://scikit-learn.org/stable/modules/learning_curve.html#validation-curve — scikit-learn, guide « Validation curves », section « Validation curve » : deux scores bas signalent le sous-apprentissage, un score d'apprentissage haut et un score de validation bas le surapprentissage.
- #link https://scikit-learn.org/stable/modules/learning_curve.html#learning-curve — scikit-learn, même guide, section « Learning curve » : la courbe d'apprentissage montre si l'on gagne à ajouter des exemples ; quand les deux scores convergent vers une valeur trop basse, plus de données n'aideront guère.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.validation_curve.html — scikit-learn, référence de `validation_curve` : scores d'apprentissage et de validation pour chaque valeur d'un paramètre.
