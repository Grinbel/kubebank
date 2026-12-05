---
id: data-categorielles
titre: "Comment donne-t-on une colonne comme le pays à un modèle ?"
niveau: 3
tags: [encodage, features]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend l'encodage one-hot et la raison pour laquelle un simple code entier est un
piège. Il teste ensuite la production : que se passe-t-il quand un pays jamais vu arrive, et
que faire d'une colonne aux centaines de valeurs ? Ignorer la question du pays inconnu, ou
répondre qu'on « mettra à jour l'encodeur », montre qu'on n'a jamais servi un modèle.

## Réponse en 30 secondes

Un modèle ne prend que des nombres. Remplacer chaque pays par un entier inventerait un ordre :
la France à 5 serait « entre » la Belgique à 0 et les États-Unis à 12. L'encodage one-hot crée
plutôt une colonne par pays, à 1 pour ce pays et 0 ailleurs. Sur mon détecteur de bots, une
régression logistique qui ne voit que le pays attrape 37 % des bots en one-hot, et aucun avec le
code entier. En production, je règle `handle_unknown`, parce que par défaut un pays inconnu
lève une erreur. Pour les pays rares, je les regroupe, en vérifiant que le regroupement ne
mélange pas des pays aux comportements opposés.

## Comprendre

Le jeu Bot Hunter a une colonne `pays`, le pays de l'adresse IP, sous forme de code à deux
lettres : `FR`, `BE`, `NL`. Une colonne de ce genre, qui prend un petit nombre de valeurs sans
ordre naturel, s'appelle une colonne catégorielle. scikit-learn ne mange que des nombres, il faut
donc l'encoder.

Le premier réflexe est un code entier, ce que fait `OrdinalEncoder` : les treize pays de la
semaine 1, triés par ordre alphabétique, reçoivent les codes 0 à 12. Ce code invente un ordre
et des distances. La documentation de scikit-learn le dit : les modèles interpréteraient les
catégories comme ordonnées, ce qui n'est souvent pas souhaité. Dans Bot Hunter, 48 des 121 bots
étiquetés de la semaine 1 viennent de trois pays d'hébergeurs, l'Irlande, les Pays-Bas et
Singapour, codés 6, 8 et 9. Entre eux se trouvent le Maroc, 7, et après eux le Sénégal, 10. Une
régression logistique, qui ne peut dire que « plus le code est grand, plus c'est un bot », ou
l'inverse, ne peut pas isoler ces trois codes : sur le pays seul, son rappel, la part des bots
attrapés, vaut 0.

```diagram
type: blocks
caption: Le code entier range les pays sur une ligne ; le one-hot donne à chaque pays sa propre colonne, sans ordre.
nodes:
  - {id: pays, label: "pays = NL", at: [1, 1], style: ext}
  - {id: ord, label: code entier, sub: "NL = 8, entre MA = 7 et SG = 9", at: [2, 1]}
  - {id: oh, label: one-hot, sub: "pays_NL = 1, les 12 autres à 0", at: [2, 2], style: accent}
  - {id: r0, label: logistique, sub: "rappel 0,000", at: [3, 1], style: muted}
  - {id: r1, label: logistique, sub: "rappel 0,372", at: [3, 2]}
edges:
  - pays -> ord
  - pays -> oh
  - ord -> r0
  - oh -> r1
```

L'encodage one-hot, ce que fait `OneHotEncoder`, crée une colonne par pays : 13 colonnes, dont
une seule vaut 1 pour chaque session. Chaque pays reçoit son propre coefficient, et la même
logistique attrape 37,2 % des bots. Ce ne sont pas des bots reconnus à leur comportement : ce
sont ceux qui passaient par un hébergeur. L'épisode [[m4-donnees]] montre pourquoi ce signal ne
tient pas en semaine 2, où les bots passent par des proxys résidentiels.

La production pose deux questions. La première est le pays inconnu. Ici, aucun pays de la
semaine 2 n'est absent de la semaine 1, mais le jour viendra. Par défaut, `handle_unknown`
vaut `error`, et `transform` lève une `ValueError` : la requête d'un utilisateur connecté depuis
le Japon serait refusée. Avec `ignore`, le pays inconnu devient une ligne de zéros, et le modèle
décide sur les autres colonnes.

La seconde est le nombre de catégories. Avec des centaines de pays ou de villes, le one-hot crée
des centaines de colonnes presque toujours à 0, et les catégories rares n'ont pas assez de
lignes pour qu'un coefficient fiable s'apprenne. `min_frequency` regroupe les catégories trop
rares dans une seule colonne. Le script le règle à 50 sessions, et le résultat est un piège : il
fusionne exactement l'Irlande, les Pays-Bas et Singapour, les trois pays d'hébergeurs, et avec
`handle_unknown="infrequent_if_exist"`, il envoie aussi le Japon inconnu dans ce groupe. Un pays
jamais vu serait traité comme un pays de bots. Un regroupement se vérifie donc toujours sur ce
qu'il mélange.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_categorielles.py`. Avant de le
lancer, prédis quels pays `min_frequency=50` va regrouper.

```python
# data_categorielles.py : le pays, en code entier ou en une colonne par pays.
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder, OrdinalEncoder

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
print("sessions par pays, semaine 1 :", s1["pays"].value_counts().to_dict())
print("pays de la semaine 2 absents de la semaine 1 :",
      sorted(set(s2["pays"]) - set(s1["pays"])) or "aucun")

bots = s1[s1["est_bot"] == 1]
print(f"bots étiquetés venant de NL, SG ou IE : {bots['pays'].isin(['NL', 'SG', 'IE']).sum()} sur {len(bots)}")

ordinal = OrdinalEncoder().fit(s1[["pays"]])
print("code entier :", dict(zip(ordinal.categories_[0], range(13))))

# Une régression logistique qui ne voit que le pays, codé de deux façons.
plis = StratifiedKFold(5, shuffle=True, random_state=0)
for nom, enc in (("code entier", OrdinalEncoder()),
                 ("one-hot", OneHotEncoder(handle_unknown="ignore"))):
    r = cross_val_score(make_pipeline(enc, LogisticRegression()), s1[["pays"]], s1["est_bot"],
                        cv=plis, scoring="recall").mean()
    print(f"logistique sur le pays seul, {nom:11s} : rappel {r:.3f}")

# Regrouper les pays rares : lesquels disparaissent, et où va un pays inconnu ?
rares = OneHotEncoder(min_frequency=50, handle_unknown="infrequent_if_exist",
                      sparse_output=False).fit(s1[["pays"]])
print("min_frequency=50 :", " ".join(rares.get_feature_names_out()))
print("  JP ->", rares.transform(pd.DataFrame({"pays": ["JP"]}))[0].astype(int))
```

```bash
lab/mlops/py.sh data_categorielles.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
sessions par pays, semaine 1 : {'FR': 1403, 'BE': 259, 'CA': 239, 'DZ': 193, 'CH': 185, 'MA': 183, 'US': 148, 'TN': 119, 'SN': 112, 'DE': 107, 'NL': 30, 'SG': 12, 'IE': 10}
pays de la semaine 2 absents de la semaine 1 : aucun
bots étiquetés venant de NL, SG ou IE : 48 sur 121
code entier : {'BE': 0, 'CA': 1, 'CH': 2, 'DE': 3, 'DZ': 4, 'FR': 5, 'IE': 6, 'MA': 7, 'NL': 8, 'SG': 9, 'SN': 10, 'TN': 11, 'US': 12}
logistique sur le pays seul, code entier : rappel 0.000
logistique sur le pays seul, one-hot     : rappel 0.372
min_frequency=50 : pays_BE pays_CA pays_CH pays_DE pays_DZ pays_FR pays_MA pays_SN pays_TN pays_US pays_infrequent_sklearn
  JP -> [0 0 0 0 0 0 0 0 0 0 1]
```

La colonne `pays_infrequent_sklearn` est celle que l'encodeur crée pour les catégories
regroupées ; c'est elle qui vaut 1 pour le Japon.

## Idée reçue

« Un code entier suffit, le modèle comprendra que ce sont des catégories. » Un modèle ne voit
que des nombres, et 8 est plus grand que 7. Une forêt peut parfois s'en sortir en multipliant
les coupures, mais une régression logistique ou un kNN prendront l'ordre et les écarts au pied
de la lettre.

## Relances probables

- **Où place-t-on l'encodeur ?** Dans le `Pipeline`, avec un `ColumnTransformer`, parce que la
  liste des catégories est apprise et doit venir de l'apprentissage seul, voir [[data-pipeline]].
- **Quand un code entier est-il acceptable ?** Quand la catégorie a un vrai ordre, comme
  petit, moyen, grand, et qu'on fixe cet ordre soi-même avec le paramètre `categories`.
- **Le pays doit-il entrer dans le détecteur de bots ?** Pas ici : l'adversaire le choisit, et
  son signal disparaît la semaine suivante, voir [[data-feature-engineering]].

## Sources

- #link https://scikit-learn.org/stable/modules/preprocessing.html#encoding-categorical-features — scikit-learn, « Preprocessing data », section « Encoding categorical features » : un codage par entiers ferait interpréter les catégories comme ordonnées, ce qui n'est souvent pas souhaité ; l'encodage one-hot crée une colonne binaire par catégorie.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#infrequent-categories — scikit-learn, même page, « Infrequent categories » : `min_frequency` et `max_categories` regroupent les catégories rares dans une seule colonne.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.OneHotEncoder.html — scikit-learn, OneHotEncoder : `handle_unknown` vaut `error` par défaut ; `ignore` donne une ligne de zéros ; `infrequent_if_exist` envoie une catégorie inconnue dans la colonne des catégories rares.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.OrdinalEncoder.html — scikit-learn, OrdinalEncoder : un entier par catégorie ; avec `categories='auto'`, par défaut, les catégories sont tirées des données d'apprentissage, et une liste passée à `categories` fixe les catégories attendues et leur ordre.
