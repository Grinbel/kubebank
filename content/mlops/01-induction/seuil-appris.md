---
id: ind-seuil-appris
titre: "Comment une machine « apprend »-elle un seuil ?"
niveau: 2
tags: [apprentissage, arbre, seuil]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut entendre un mécanisme, pas le mot « apprendre ». Il attend que tu décrives la
recherche du seuil comme une boucle qui essaie et compte, et que tu fasses le lien avec un
arbre de décision. La réponse qui inquiète parle d'intelligence ou de neurones pour un
problème qui tient en vingt lignes de Python.

## Réponse en 30 secondes

Apprendre un seuil, c'est essayer toutes les coupures possibles et garder la meilleure. On
trie les valeurs vues de la colonne, on essaie chacune comme frontière, on compte pour chaque
essai les bots ratés et les humains bloqués, et on garde le seuil qui se trompe le moins. On
répète pour chaque colonne et on garde la meilleure colonne. C'est exactement ce que fait un
arbre de décision d'un seul étage, qu'on appelle aussi une souche. Sur la semaine 1 de Bot
Hunter, ma boucle choisit `clics_par_min > 46.9` avec 39 erreurs, et
`DecisionTreeClassifier(max_depth=1)` choisit la même colonne, avec un seuil de 47,0 et les
mêmes 39 erreurs.

## Comprendre

Prends la colonne `clics_par_min` de la semaine 1 de Bot Hunter : 3 000 sessions, mais
seulement 461 vitesses distinctes, parce que la vitesse est arrondie au dixième. Une règle
« bot si vitesse > seuil » ne peut changer de décision qu'entre deux valeurs voisines de
cette liste : entre 46,9 et 47,1, toutes les règles classent les sessions de la même
façon. Il suffit donc d'essayer chaque valeur vue, pas une infinité de nombres.

Pour chaque essai, on compte les erreurs, c'est-à-dire les sessions où la règle et
l'étiquette de la modération ne sont pas d'accord : un bot que la règle laisse passer, ou
un humain qu'elle bloque. On garde le seuil qui en fait le moins. Ce critère, compter les
erreurs, est un choix : il donne le même poids aux deux erreurs, alors que bloquer un client
coûte peut-être plus cher que laisser passer un bot.

```diagram
type: sequence
caption: "Apprendre un seuil, c'est une boucle : essayer, compter, garder le meilleur."
actors: [boucle, exemples, meilleur]
steps:
  - boucle -> exemples: essaie « vitesse > 5 »
  - exemples --> boucle: 1 959 erreurs
  - boucle -> exemples: essaie « vitesse > 20 »
  - exemples --> boucle: 318 erreurs
  - boucle -> exemples: essaie « vitesse > 46,9 »
  - exemples --> boucle: 39 erreurs
  - boucle => meilleur: retient 46,9, le moins fautif
  - == après les 461 essais ==
  - meilleur --> boucle: seuil 46,9, 39 erreurs
```

La boucle de la section suivante trouve 46,9 et 39 erreurs, contre 63 pour le seuil de 40
choisi à l'œil sur l'histogramme. Personne n'a écrit de connaissance sur les bots dans ce
code : la valeur sort entièrement des exemples. C'est ce que veut dire « la machine apprend »
dans sa forme la plus simple.

La bibliothèque scikit-learn fait la même chose avec un arbre de décision limité à un
étage, `DecisionTreeClassifier(max_depth=1)`. Un arbre de décision est une suite de
questions de la forme « colonne <= seuil ? » ; avec un seul étage, il pose une seule
question et range les sessions en deux feuilles. Sur la vitesse, il choisit 47,0, le milieu
entre 46,9 et 47,1, parce que scikit-learn place le seuil à mi-chemin entre deux valeurs
voisines. Le partage des sessions est identique, d'où les mêmes 39 erreurs.

L'arbre ne compte pourtant pas les erreurs. Son critère par défaut s'appelle l'impureté de
Gini : la probabilité de se tromper si l'on tirait au hasard une étiquette selon les
proportions de la feuille. Une feuille qui ne contient que des humains a une impureté nulle.
L'arbre choisit la coupure qui rend ses deux feuilles les plus pures possible, en moyenne
pondérée par leur taille. Sur ces données, les deux critères tombent sur la même coupure ;
ce n'est pas garanti en général.

Le dernier pas est le choix de la colonne. On répète la recherche sur chaque colonne et on
garde la meilleure. Quand on donne à l'arbre les cinq colonnes de comportement, il retient
de lui-même la vitesse de clic, comme la boucle de l'épisode [[m1-eveil]]. Un arbre plus
profond ne fait que recommencer cette recherche dans chaque feuille : c'est tout le
mécanisme des arbres de décision.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_seuil.py`. Avant de le lancer, prédis si
l'arbre choisira exactement 46,9.

```python
# Une boucle qui cherche le seuil, puis scikit-learn qui fait la même chose avec un arbre d'un étage.
from sklearn.tree import DecisionTreeClassifier, export_text

from commun import charge

df = charge(1)
y = df["est_bot"]


def erreurs(valeurs, seuil):
    """Sessions où « bot si valeur > seuil » contredit l'étiquette."""
    return sum((v > seuil) != (e == 1) for v, e in zip(valeurs, y))


vitesses = df["clics_par_min"]
candidats = sorted(set(vitesses))
meilleur = min(candidats, key=lambda s: erreurs(vitesses, s))
print(f"{len(candidats)} seuils candidats essayés")
print(f"boucle : bot si clics_par_min > {meilleur}, {erreurs(vitesses, meilleur)} erreurs")

arbre = DecisionTreeClassifier(max_depth=1, random_state=0)
arbre.fit(df[["clics_par_min"]], y)
s = arbre.tree_.threshold[0]
print(f"arbre  : bot si clics_par_min > {s:.2f}, {erreurs(vitesses, s)} erreurs")
print()

colonnes = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
            "linearite_souris", "nb_requetes"]
arbre5 = DecisionTreeClassifier(max_depth=1, random_state=0).fit(df[colonnes], y)
print(export_text(arbre5, feature_names=colonnes))
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_seuil.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
461 seuils candidats essayés
boucle : bot si clics_par_min > 46.9, 39 erreurs
arbre  : bot si clics_par_min > 47.00, 39 erreurs

|--- clics_par_min <= 47.00
|   |--- class: 0
|--- clics_par_min >  47.00
|   |--- class: 1
```

`export_text` affiche l'arbre sous forme de texte : une question, deux feuilles, et la
classe prédite dans chacune. La recherche ne s'est faite que dans un sens, « > seuil » ; la
boucle de l'épisode essaie aussi « <= seuil », utile pour une colonne où les bots ont des
valeurs basses.

## Idée reçue

« Un arbre de décision, c'est un modèle complexe qu'on ne peut pas réécrire soi-même. » Un
arbre d'un étage est la boucle de ce script, à un critère près, et un arbre profond la
répète dans chaque branche. Ce qui rend les arbres dangereux n'est pas leur complexité de
calcul, c'est leur capacité à apprendre par cœur quand on ne limite pas leur profondeur,
voir [[ind-generaliser]].

## Relances probables

- **Pourquoi ne pas tester tous les nombres réels ?** Parce que la décision ne change
  qu'entre deux valeurs vues : 461 essais couvrent tous les cas sur cette colonne.
- **Le seuil appris est-il le bon pour la semaine suivante ?** Rien ne le garantit. Appris
  sur une semaine où tous les bots étaient rapides, il n'en attrape que 12 sur 181 la
  semaine suivante, voir [[ind-adversaire]].
- **Que fait un arbre plus profond ?** Il recommence la recherche dans chaque feuille, avec
  une nouvelle question, jusqu'à la profondeur permise. L'épisode [[m2a-supervise]] le
  montre sur deux colonnes.

## Sources

- #link https://scikit-learn.org/stable/modules/tree.html#mathematical-formulation — scikit-learn, guide « Decision Trees », section « Mathematical formulation » : chaque nœud essaie des découpages candidats (feature, seuil) et garde celui qui minimise l'impureté des deux enfants.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.DecisionTreeClassifier.html — scikit-learn, `DecisionTreeClassifier` : `criterion` vaut `"gini"` par défaut, `max_depth` limite la profondeur, `tree_` expose les seuils.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.export_text.html — scikit-learn, `export_text` : affiche les règles d'un arbre de décision sous forme de texte.
