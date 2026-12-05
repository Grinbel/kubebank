---
id: data-feature-engineering
titre: "Qu'est-ce qu'une bonne feature construite ?"
niveau: 3
tags: [features]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre qu'une colonne construite est une hypothèse sur le phénomène, écrite en
code, et qu'elle se juge par son apport mesuré, pas par son élégance. Il attend un exemple
concret, un test qui montre que l'idée a marché, et la mention des idées qui n'ont rien
donné. Empiler des colonnes calculées en espérant que le modèle trie seul inquiète.

## Réponse en 30 secondes

Une bonne colonne construite traduit une hypothèse sur ce qui distingue les cas : ici, un
script envoie ses requêtes comme un métronome, quelle que soit sa vitesse. Je l'ai écrite comme
l'écart-type des intervalles divisé par leur moyenne, une régularité sans unité. Sur la semaine
suivante, avec des bots ralentis que le modèle n'avait jamais vus, cette seule colonne fait
passer le F1 de mon arbre de 0,146 à 0,812. J'ai aussi essayé les clics par requête et une
heure circulaire : aucune n'apporte rien, 0,147 et 0,144. Une colonne construite se mesure
donc sur des données qui ressemblent à la production, et se retire si elle n'apporte rien.

## Comprendre

Le feature engineering, la construction de variables, consiste à calculer de nouvelles
colonnes à partir des colonnes brutes, pour exprimer une chose que le modèle aurait du mal à
trouver seul. Dans Bot Hunter, la semaine 1 ne contient que des bots rapides ; la semaine 2
apporte 120 bots lents, un script ralenti à une vitesse humaine. Un arbre de profondeur 3
entraîné sur les cinq mesures brutes de la semaine 1 n'en attrape aucun, et son F1 sur la
semaine 2 tombe à 0,146.

L'hypothèse part d'une observation : un script régulier envoie ses requêtes à intervalles
presque constants, qu'il soit rapide ou lent. Son écart-type, la mesure de combien les
intervalles s'écartent de leur moyenne, est donc petit par rapport à cette moyenne. Un humain
est irrégulier, et son écart-type est du même ordre que sa moyenne. La colonne `regularite`
divise l'un par l'autre ; les statisticiens appellent ce rapport le coefficient de variation.
Il n'a pas d'unité, donc il ne change pas quand le bot ralentit : c'est exactement ce qui
manquait.

Le résultat est net. Avec `regularite`, le même arbre fait 0,812 sur la semaine 2 et attrape
97,5 % des bots lents. Sa première question devient « `regularite` ≤ 0,37 ? », avant toutes
les mesures brutes. Un arbre ne sait pas diviser une colonne par une autre : il ne pose que des
questions à seuil sur une colonne à la fois. Il ne pouvait donc pas trouver ce rapport seul,
et la colonne construite lui donne une question qu'il ne pouvait pas poser.

Le script essaie aussi deux idées qui n'ont rien donné. Les clics par requête, le rapport de
la vitesse de clic au nombre de requêtes, font 0,147. L'heure circulaire transforme l'heure de
0 à 23 en deux colonnes, un sinus et un cosinus, pour que 23 h et 0 h deviennent voisines comme
sur un cadran : 0,144. Ces transformations sont correctes, mais elles n'expriment pas ce qui
distingue un bot lent d'un humain, donc elles n'apportent rien. L'heure brute donne 0,147.

Trois critères font une bonne colonne construite. Elle exprime une hypothèse sur le
phénomène, qu'on sait dire en une phrase. Elle se calcule de la même façon à l'apprentissage
et en production, à partir de données disponibles au moment de prédire, sinon c'est une fuite,
voir [[data-fuite]]. Et elle décrit ce que l'adversaire ne change pas facilement : un bot
choisit son pays et son heure, il garde son rythme d'horloge même ralenti.

La mesure de l'apport se fait là où la colonne doit servir. En validation croisée sur la
semaine 1, où tous les bots sont rapides, la régularité fait passer le même arbre de 0,903 à
0,933 dans le labo : trois centièmes, de quoi la juger anecdotique. Sur la semaine 2, des
données plus récentes et différentes, elle en apporte soixante-sept, de 0,146 à 0,812. L'épisode [[m4-donnees]] montre aussi ce qu'elle ne répare pas : les bots
furtifs, qui rejouent une vraie session humaine, ont une régularité humaine.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_features.py`. Avant de le lancer,
prédis laquelle des quatre colonnes ajoutées fait bouger le F1 de la semaine 2.

```python
# data_features.py : trois colonnes construites, jugées sur la semaine 2.
import numpy as np
import pandas as pd
from sklearn.metrics import f1_score
from sklearn.tree import DecisionTreeClassifier


def construit(df):
    df = df.copy()
    df["regularite"] = (df["intervalle_ecart_type_ms"] / df["intervalle_moyen_ms"]).round(3)
    df["clics_par_requete"] = df["clics_par_min"] / df["nb_requetes"]
    df["heure_sin"] = np.sin(2 * np.pi * df["heure"] / 24)  # 23 h et 0 h deviennent voisines
    df["heure_cos"] = np.cos(2 * np.pi * df["heure"] / 24)
    return df


s1 = construit(pd.read_csv("content/mlops/donnees/semaine1.csv"))
s2 = construit(pd.read_csv("content/mlops/donnees/semaine2.csv"))
cinq = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
lents = s2["profil"] == "bot_lent"

for extra in ([], ["regularite"], ["clics_par_requete"], ["heure"], ["heure_sin", "heure_cos"]):
    arbre = DecisionTreeClassifier(max_depth=3, random_state=0)
    p = arbre.fit(s1[cinq + extra], s1["est_bot"]).predict(s2[cinq + extra])
    print(f"5 mesures {'+ ' + ' + '.join(extra) if extra else '':24s} semaine 2 : "
          f"F1 {f1_score(s2['est_bot'], p):.3f}   bots lents attrapés {100 * p[lents].mean():5.1f} %")

h = s1[["heure", "heure_sin", "heure_cos"]].drop_duplicates().set_index("heure").loc[[23, 0, 12]]
print(h.round(3))
```

```bash
lab/mlops/py.sh data_features.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
5 mesures                          semaine 2 : F1 0.146   bots lents attrapés   0.0 %
5 mesures + regularite             semaine 2 : F1 0.812   bots lents attrapés  97.5 %
5 mesures + clics_par_requete      semaine 2 : F1 0.147   bots lents attrapés   0.0 %
5 mesures + heure                  semaine 2 : F1 0.147   bots lents attrapés   0.0 %
5 mesures + heure_sin + heure_cos  semaine 2 : F1 0.144   bots lents attrapés   0.0 %
       heure_sin  heure_cos
heure                      
23        -0.259      0.966
0          0.000      1.000
12         0.000     -1.000
```

Le petit tableau final montre l'heure circulaire : 23 h et 0 h ont des cosinus presque égaux,
0,966 et 1,000, alors que 12 h est à l'opposé, à −1,000.

## Idée reçue

« Plus on ajoute de colonnes construites, plus le modèle a de chances de trouver la bonne. »
Une colonne qui n'apporte rien n'est pas neutre : elle change les questions que posent les
arbres, et elle coûte à maintenir en production. Le ML Test Score de Google range d'ailleurs
parmi ses tests sur les données « toutes les features sont utiles » et « aucune ne coûte
trop ».

## Relances probables

- **Comment mesures-tu l'apport d'une colonne ?** En comparant le modèle avec et sans elle,
  sur des données qui ressemblent à la production, et en regardant les cas qu'elle doit
  attraper, ici les bots lents.
- **Où calcules-tu la colonne ?** Dans le `Pipeline`, avec un `FunctionTransformer`, pour
  qu'elle soit calculée par le même code à l'apprentissage et en production, voir
  [[data-pipeline]].
- **Faut-il mettre `regularite` à l'échelle ?** Pas pour un arbre. Pour un kNN, oui, mais elle
  n'y suffit pas : avec les six colonnes centrées-réduites, les voisins d'un bot lent sont des
  humains, parce que les seuls bots de la semaine 1 sont des bots rapides, très loin en vitesse
  de clic, voir [[data-echelle]].

## Sources

- #link https://research.google/pubs/the-ml-test-score-a-rubric-for-ml-production-readiness-and-technical-debt-reduction/ — Breck, Cai, Nielsen, Salib et Sculley, « The ML Test Score: A Rubric for ML Production Readiness and Technical Debt Reduction », IEEE Big Data 2017 : tests Data 2 « All features are beneficial » et Data 3 « No feature's cost is too much ».
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.FunctionTransformer.html — scikit-learn, FunctionTransformer : fait d'une fonction Python une étape de transformation dans un Pipeline.
- #link https://scikit-learn.org/stable/modules/tree.html#mathematical-formulation — scikit-learn, « Decision Trees », section « Mathematical formulation » : chaque nœud partage les données par un seuil sur une seule colonne.
