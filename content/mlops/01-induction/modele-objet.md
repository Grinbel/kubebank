---
id: ind-modele-objet
titre: "Concrètement, que contient un modèle une fois entraîné ?"
niveau: 3
tags: [modele, scikit-learn, serialisation]
verifie: labo
---

## Ce que l'intervieweur cherche

Pour un poste MLOps, il veut savoir si tu sais ce que tu déploies. Un modèle entraîné est
un objet Python qui contient du code et des paramètres tirés des données, et parfois les
données elles-mêmes. La réponse qui inquiète parle du modèle comme d'un fichier opaque,
sans savoir ce qui change entre avant et après l'entraînement ni pourquoi sa taille varie
d'un algorithme à l'autre.

## Réponse en 30 secondes

Un modèle entraîné, c'est le code de l'algorithme plus des paramètres appris pendant `fit`.
Dans scikit-learn, ces paramètres sont des attributs dont le nom finit par un tiret bas,
comme `coef_` ou `tree_`. Selon l'algorithme, ils pèsent très peu ou beaucoup : sur Bot
Hunter, un arbre d'un étage garde une colonne et un seuil, 47,0, une régression logistique
trois nombres, et le classifieur des cinq plus proches voisins garde les 3 000 sessions
d'apprentissage, parce qu'il compare chaque nouvelle session à toutes les anciennes. Une
fois sérialisé, le premier pèse 1 499 octets, le dernier 105 407. Déployer un modèle, c'est
donc aussi déployer ce qu'il a retenu des données.

## Comprendre

Prends trois modèles de scikit-learn et entraîne-les sur la semaine 1 de Bot Hunter, avec
deux colonnes : la vitesse de clic et la linéarité de la souris, qui vaut 1 quand le
pointeur va en ligne droite. Le script mesure la taille de chaque objet avant et après
`fit`, en le transformant en octets avec `pickle`, le module Python qui sérialise un objet,
c'est-à-dire le convertit en suite d'octets qu'on peut écrire dans un fichier.

Avant `fit`, un modèle ne contient que ses hyperparamètres : les réglages choisis par le
développeur, comme la profondeur maximale d'un arbre. Pendant `fit`, l'algorithme calcule
des paramètres à partir des données et les range dans l'objet. scikit-learn suit une
convention stricte : tout attribut appris porte un nom qui finit par un tiret bas. Le
script liste ces attributs, et on y trouve `classes_`, les étiquettes vues, et
`n_features_in_`, le nombre de colonnes attendu.

Le contenu appris dépend de l'algorithme. L'arbre d'un étage garde `tree_`, sa structure :
la colonne 0, la vitesse, le seuil 47,0, et pour chacune des deux feuilles la part de bots
qu'elle contenait à l'apprentissage, qui décide de la classe prédite. Toute la connaissance
tirée de 3 000 sessions tient dans ces quelques nombres. La régression logistique garde `coef_`, un poids par colonne,
et `intercept_`, une constante : elle calcule une somme pondérée des mesures et la
transforme en probabilité d'être un bot. Là encore, trois nombres suffisent.

```diagram
type: blocks
caption: "Après fit, l'arbre et la logistique gardent quelques nombres ; les plus proches voisins gardent toute la table."
nodes:
  - {id: data, label: semaine 1, sub: "3 000 sessions × 2 colonnes", at: [1, 2], style: store}
  - {id: arbre, label: arbre d'un étage, sub: "seuil 47,0 ; 1 499 octets", at: [2, 1]}
  - {id: logi, label: régression logistique, sub: "3 nombres ; 842 octets", at: [2, 2]}
  - {id: knn, label: 5 plus proches voisins, sub: "3 000 sessions ; 105 407 octets", at: [2, 3], style: accent}
edges:
  - data -> arbre: fit
  - data -> logi: fit
  - data -> knn: fit
```

Le classifieur des plus proches voisins fait l'inverse. Pour classer une session, il cherche
les cinq sessions d'apprentissage les plus proches et vote. Il ne calcule donc presque rien
pendant `fit` : il range la table entière dans l'objet, et `n_samples_fit_` vaut 3 000. Le
guide de scikit-learn appelle ces méthodes non généralisantes, parce qu'elles se contentent
de se souvenir de leurs données d'apprentissage. L'objet passe de 241 octets à 105 407.

Ce détail a trois conséquences pour qui met un modèle en production. La première est la
taille et le coût : un modèle qui garde ses données grossit avec elles, et chaque prédiction
cherche ses voisins parmi toutes les sessions gardées, une recherche qui s'alourdit avec
elles. La deuxième est la confidentialité :
sérialiser un tel modèle, c'est copier les données d'apprentissage là où il est déployé. La
troisième est la compatibilité : le fichier contient des objets Python d'une version précise
de scikit-learn, et la documentation ne garantit pas son chargement par une autre version.
L'épisode [[m5-usine]] montre cette panne sur un serveur resté en 2023.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_objet.py`. Avant de le lancer, prédis
lequel des trois modèles sera le plus lourd après `fit`.

```python
# Ce que contient un modèle entraîné : des nombres tirés des données, et parfois les données elles-mêmes.
import pickle

from sklearn.linear_model import LogisticRegression
from sklearn.neighbors import KNeighborsClassifier
from sklearn.tree import DecisionTreeClassifier

from commun import charge

s1 = charge(1)
X, y = s1[["clics_par_min", "linearite_souris"]], s1["est_bot"]

modeles = {
    "arbre à un étage": DecisionTreeClassifier(max_depth=1, random_state=0),
    "régression logistique": LogisticRegression(),
    "5 plus proches voisins": KNeighborsClassifier(),
}
for nom, m in modeles.items():
    avant = len(pickle.dumps(m))
    m.fit(X, y)
    appris = [a for a in vars(m) if a.endswith("_") and not a.startswith("_")]
    print(f"{nom} : {avant} octets avant fit, {len(pickle.dumps(m))} après ; appris : {appris}")

arbre, logistique, knn = modeles.values()
print()
print("arbre : colonne", arbre.tree_.feature[0], "seuil", arbre.tree_.threshold[0])
print("logistique : coef_", logistique.coef_.round(3), "intercept_", logistique.intercept_.round(3))
print("voisins : sessions gardées", knn.n_samples_fit_)
session = X.iloc[[0]]
print("session 0 :", session.to_dict("records")[0],
      "-> arbre", arbre.predict(session)[0], "logistique", logistique.predict(session)[0],
      "voisins", knn.predict(session)[0])
```

`vars(m)` renvoie le dictionnaire des attributs de l'objet ; le filtre garde ceux qui
finissent par un tiret bas sans commencer par un. `KNeighborsClassifier()` prend cinq voisins
par défaut, et `LogisticRegression()` son réglage par défaut, `C=1.0`.

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_objet.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
arbre à un étage : 366 octets avant fit, 1499 après ; appris : ['feature_names_in_', 'n_features_in_', 'n_outputs_', 'classes_', 'n_classes_', 'max_features_', 'tree_']
régression logistique : 319 octets avant fit, 842 après ; appris : ['feature_names_in_', 'n_features_in_', 'classes_', 'n_iter_', 'coef_', 'intercept_']
5 plus proches voisins : 241 octets avant fit, 105407 après ; appris : ['feature_names_in_', 'n_features_in_', 'outputs_2d_', 'classes_', 'effective_metric_params_', 'effective_metric_', 'n_samples_fit_']

arbre : colonne 0 seuil 47.0
logistique : coef_ [[0.143 2.778]] intercept_ [-9.428]
voisins : sessions gardées 3000
session 0 : {'clics_par_min': 5.9, 'linearite_souris': 0.141} -> arbre 0 logistique 0 voisins 0
```

Les trois modèles classent la première session humaine, ce qui ne dit rien de leur qualité.
La liste des voisins ne montre pas la table : scikit-learn la range dans un attribut privé,
qui commence par un tiret bas, mais la taille sérialisée la trahit. Les octets exacts
dépendent des versions de Python et de scikit-learn.

## Idée reçue

« Un modèle entraîné ne contient plus les données, seulement ce qu'il en a appris. » C'est
vrai pour l'arbre et la logistique de ce script, faux pour les plus proches voisins, qui
gardent les 3 000 sessions entières. Avant de publier un modèle, demande-toi ce qu'il a
retenu, comme tu le ferais pour une base de données.

## Relances probables

- **Comment sauvegarde-t-on un modèle en pratique ?** Avec `pickle` ou `joblib`, qui
  écrivent l'objet Python entier. La documentation de Python rappelle que charger un pickle
  peut exécuter du code : on ne charge que des fichiers de confiance.
- **Un modèle sauvé avec une version de scikit-learn se recharge-t-il avec une autre ?**
  Rien ne le garantit : la documentation de scikit-learn demande la même version, et
  l'épisode [[m5-usine]] montre deux pannes réelles quand on l'oublie.
- **Que veut dire `n_features_in_` en production ?** Le modèle attend exactement ce nombre de
  colonnes : lui en envoyer une de moins lève une erreur. Un DataFrame aux colonnes dans le
  désordre est refusé aussi, grâce aux noms gardés dans `feature_names_in_`. Mais un tableau
  numpy sans noms, dans le désordre, passe sans erreur et donne des réponses fausses, ce que
  montre [[m5-usine]].

## Sources

- #link https://scikit-learn.org/stable/glossary.html#term-attributes — scikit-learn, glossaire, « attributes » : tout attribut public fixé par `fit` commence par une lettre et finit par un seul tiret bas.
- #link https://scikit-learn.org/stable/glossary.html#term-fitted — scikit-learn, glossaire, « fitted » : l'état d'un estimateur après `fit` ; avant, il n'a aucun attribut de ce genre.
- #link https://scikit-learn.org/stable/modules/neighbors.html — scikit-learn, guide « Nearest Neighbors » : ces méthodes sont dites non généralisantes, car elles se souviennent simplement de toutes leurs données d'apprentissage.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.neighbors.KNeighborsClassifier.html — scikit-learn, `KNeighborsClassifier` : `n_neighbors` vaut 5 par défaut ; l'attribut `n_samples_fit_` donne le nombre d'exemples gardés.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, `LogisticRegression` : `C` vaut 1.0 par défaut ; les attributs appris sont `coef_` et `intercept_`.
- #link https://scikit-learn.org/stable/model_persistence.html — scikit-learn, « Model persistence » : aucune méthode ne permet de charger un modèle entraîné avec une autre version de scikit-learn, et le chargement d'un pickle ou d'un fichier joblib peut exécuter du code arbitraire.
- #link https://docs.python.org/3/library/pickle.html — Python, module pickle : le module n'est pas sûr, on ne désérialise que des données de confiance.
