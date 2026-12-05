---
id: data-arbres-echelle
titre: "Pourquoi les arbres et les forêts n'ont-ils pas besoin de mise à l'échelle ?"
niveau: 2
tags: [arbre, echelle]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies le besoin de mise à l'échelle au fonctionnement du modèle, et
non à une habitude. Il attend l'argument du seuil : une question « colonne au-dessus de tant ? »
garde les mêmes réponses quelle que soit l'unité. Une réponse senior sait aussi où l'argument
s'arrête. Mettre un scaler devant une forêt « par sécurité », en croyant que cela l'améliore,
montre qu'on n'a pas compris.

## Réponse en 30 secondes

Un arbre de décision ne calcule ni distance ni somme pondérée : il pose des questions de la
forme « cette colonne dépasse-t-elle ce seuil ? ». Changer l'unité de la colonne ne fait que
déplacer le seuil, et les mêmes sessions partent du même côté. C'est vrai pour toute
transformation qui garde l'ordre des valeurs, comme centrer-réduire ou prendre le logarithme.
Sur mon détecteur de bots, l'arbre et la forêt donnent exactement les mêmes 3 000 prédictions
avec ou sans centrage-réduction. Avec un logarithme, l'arbre change deux prédictions, parce
que le seuil est placé au milieu de deux valeurs, et que ce milieu bouge.

## Comprendre

Un arbre de décision apprend une suite de questions. À chaque nœud, il essaie toutes les
colonnes et, pour chacune, tous les seuils qui séparent deux valeurs voisines de
l'apprentissage. Il garde la question qui sépare le mieux bots et humains. Sur Bot Hunter, la
première question de l'arbre de profondeur 4 est « `clics_par_min` ≤ 47,00 ? ».

Centre-réduis toutes les colonnes et relance. La première question devient « `clics_par_min`
≤ 2,4602 ? ». Le seuil a l'air différent, mais ramené en clics par minute il vaut toujours
47,00. Centrer-réduire est une transformation croissante : elle soustrait une constante puis
divise par une constante positive, donc une session plus rapide qu'une autre le reste. Les
mêmes sessions tombent du même côté de chaque question, et l'arbre est le même arbre écrit dans
d'autres unités. Le script le confirme : sur les 3 000 sessions de la semaine 2, zéro
prédiction ne change, pour l'arbre comme pour la forêt de 200 arbres.

L'argument ne dépend que de l'ordre des valeurs, donc il vaut pour toute transformation
croissante, même non linéaire, comme le logarithme. Le script essaie : la forêt garde ses
3 000 prédictions, l'arbre en change deux. La raison est un détail de construction : le seuil
est placé au milieu de deux valeurs voisines de l'apprentissage. La première question le
montre, puisque 47,00 est le milieu de 46,9 et 47,1, les deux vitesses de la semaine 1 qui
l'encadrent. Après un logarithme, le milieu se calcule entre les logarithmes, et il ne retombe
pas au même endroit une fois ramené en unités d'origine.

Dans un nœud profond, l'arbre brut coupe ainsi à 36,0 requêtes, l'arbre au logarithme à
l'équivalent de 31,7 requêtes. Dans ce nœud, aucune session d'apprentissage ne se trouve entre
les deux, donc l'apprentissage ne voit aucune différence. Les deux sessions de la semaine 2
qui changent de côté ont 35 et 36 requêtes : elles tombent précisément dans ce trou.

À l'inverse, les modèles qui mesurent des distances ou font des sommes pondérées sont très
sensibles à l'échelle. Un kNN, qui classe une session d'après ses voisines les plus proches,
voit sa distance dominée par la colonne aux plus grands nombres. Une régression logistique
souffre d'un solveur lent et d'une pénalité inégale entre colonnes, voir [[data-echelle]].

Mettre un scaler devant une forêt reste sans danger, et c'est parfois utile : un même
`Pipeline` peut alors comparer une forêt et un kNN avec la même préparation. Il ne faut
seulement pas en attendre un gain.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_arbres_echelle.py`. Avant de le
lancer, prédis le nombre de prédictions qui changent avec le logarithme : zéro, ou quelques-unes ?

```python
# data_arbres_echelle.py : un arbre sur colonnes brutes, centrées-réduites, puis passées au log.
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import FunctionTransformer, StandardScaler
from sklearn.tree import DecisionTreeClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
cinq = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
transfos = {"centrée-réduite": StandardScaler(), "logarithme": FunctionTransformer(np.log)}

for nom, fabrique in (("arbre profondeur 4", lambda: DecisionTreeClassifier(max_depth=4, random_state=0)),
                      ("forêt de 200 arbres", lambda: RandomForestClassifier(200, min_samples_leaf=3,
                                                                             random_state=0))):
    brut = fabrique().fit(s1[cinq], s1["est_bot"]).predict(s2[cinq])
    for t, transfo in transfos.items():
        a, b = transfo.fit_transform(s1[cinq]), transfo.transform(s2[cinq])
        p = fabrique().fit(a, s1["est_bot"]).predict(b)
        print(f"{nom:20s} {t:16s} prédictions différentes sur la semaine 2 : "
              f"{(p != brut).sum()} sur {len(s2)}")

arbre = DecisionTreeClassifier(max_depth=4, random_state=0).fit(s1[cinq], s1["est_bot"])
z = StandardScaler().fit(s1[cinq])
j, seuil = arbre.tree_.feature[0], arbre.tree_.threshold[0]
arbre_z = DecisionTreeClassifier(max_depth=4, random_state=0).fit(z.transform(s1[cinq]), s1["est_bot"])
print(f"première question, brute : {cinq[j]} <= {seuil:.2f}")
print(f"première question, centrée-réduite : {cinq[arbre_z.tree_.feature[0]]} <= "
      f"{arbre_z.tree_.threshold[0]:.4f}, soit {arbre_z.tree_.threshold[0] * z.scale_[j] + z.mean_[j]:.2f} "
      f"en clics par minute")
```

```bash
lab/mlops/py.sh data_arbres_echelle.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
arbre profondeur 4   centrée-réduite  prédictions différentes sur la semaine 2 : 0 sur 3000
arbre profondeur 4   logarithme       prédictions différentes sur la semaine 2 : 2 sur 3000
forêt de 200 arbres  centrée-réduite  prédictions différentes sur la semaine 2 : 0 sur 3000
forêt de 200 arbres  logarithme       prédictions différentes sur la semaine 2 : 0 sur 3000
première question, brute : clics_par_min <= 47.00
première question, centrée-réduite : clics_par_min <= 2.4602, soit 47.00 en clics par minute
```

La dernière ligne fait le calcul inverse du scaler : le seuil 2,4602, multiplié par
l'écart-type de la colonne puis augmenté de sa moyenne, redonne 47,00 clics par minute.

## Idée reçue

« Normaliser ne peut jamais faire de mal, alors autant normaliser devant une forêt. » Ce n'est
pas nuisible à la forêt, mais ce n'est pas gratuit non plus : c'est une étape de plus à
sérialiser et à maintenir, qui ne lui apporte rien. Et l'habitude d'ajuster ce scaler sur tout
le fichier, sans effet sur une forêt puisque la transformation reste croissante, devient une
vraie contamination le jour où un kNN remplace la forêt, voir [[data-pipeline]].

## Relances probables

- **Une forêt est-elle alors insensible à toute transformation ?** Seulement aux
  transformations croissantes. Une colonne construite, comme un rapport entre deux colonnes,
  change les questions possibles et peut tout changer, voir [[data-feature-engineering]].
- **Le gradient boosting suit-il la même règle ?** Oui pour ses arbres, qui posent les mêmes
  questions à seuil. `HistGradientBoostingClassifier` range en plus les valeurs en tranches avant
  de chercher les seuils. Les bornes des tranches viennent des valeurs triées, prises au milieu
  de deux valeurs voisines ou aux centiles : l'ordre décide, au même détail de milieu près.
- **Qu'est-ce qui reste sensible à l'échelle dans un arbre ?** Rien dans les seuils ; mais
  l'importance par impureté favorise les colonnes aux nombreuses valeurs distinctes, quelle
  que soit leur unité, voir [[data-trop-beau]].

## Sources

- #link https://scikit-learn.org/stable/modules/tree.html#mathematical-formulation — scikit-learn, « Decision Trees », section « Mathematical formulation » : chaque nœud choisit une colonne et un seuil qui partagent les données en deux, d'après un critère d'impureté.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, « Preprocessing data », section « Standardization » : la mise à l'échelle sert les modèles qui supposent des colonnes de variances comparables.
- #link https://scikit-learn.org/stable/modules/ensemble.html#histogram-based-gradient-boosting — scikit-learn, « Ensembles », section « Histogram-Based Gradient Boosting » : les valeurs sont rangées en tranches entières avant la recherche des seuils.
