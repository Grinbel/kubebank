---
id: usine-reproductibilite
titre: "Que faut-il figer pour pouvoir refaire un entraînement à l'identique ?"
niveau: 2
tags: [reproductibilite, docker, versions]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut une liste complète et une raison pour chaque élément : le code, les données, les versions
de toutes les dépendances, l'image du système et la graine du hasard. La réponse qui inquiète
s'arrête à « je mets le modèle dans Git », ou épingle scikit-learn en oubliant numpy, Python et
l'image de base.

## Réponse en 30 secondes

Un modèle est le résultat de quatre ingrédients : le code d'entraînement, les données, les
versions exactes de chaque bibliothèque et la graine qui fixe ses tirages au hasard. Si l'un
change, on obtient un autre modèle. Sur Bot Hunter, deux entraînements de la même forêt avec
`random_state=0` donnent le même fichier au sha256 près ; sans graine, deux lancements donnent deux
fichiers et deux nombres de sessions classées bot différents. On fige donc le code dans Git, une
version immuable des données, un fichier de dépendances avec toutes les versions exactes, et une
image Docker désignée par son empreinte.

## Comprendre

Entraîne deux fois de suite la forêt aléatoire de Bot Hunter, 200 arbres sur la semaine 1, avec
`random_state=0`, puis calcule l'empreinte sha256 du fichier écrit par `joblib`. Une empreinte est
une suite de caractères calculée à partir de chaque octet, qui change entièrement si un seul octet
change. Les deux entraînements donnent la même, `d4ee45375af0` en tête, et classent les mêmes 20
sessions de la semaine 2 parmi les bots. Sans graine, avec `random_state=None`, qui est la valeur
par défaut de `RandomForestClassifier`, le premier lancement du labo a classé 14 sessions bot et le
second 20, avec deux fichiers différents.

La cause est le hasard voulu de l'algorithme. Une forêt aléatoire tire, pour chaque arbre, un
échantillon des sessions avec remise, et pour chaque coupure, un sous-ensemble des colonnes à
essayer. La graine, `random_state`, est le nombre de départ du générateur de ces tirages : la même
graine donne la même suite de tirages, donc les mêmes arbres. Sans elle, chaque lancement tire
autrement.

```diagram
type: blocks
caption: Quatre ingrédients font le modèle ; l'image épinglée enveloppe les versions et le système.
nodes:
  - {id: code, label: code, sub: "Git, un commit", at: [1, 1]}
  - {id: donnees, label: données, sub: "version immuable", at: [1, 2], style: store}
  - {id: graine, label: graine, sub: "random_state=0", at: [1, 3]}
  - {id: modele, label: même modèle, sub: "même sha256", at: [2, 2], style: accent}
  - {id: versions, label: versions exactes, sub: "27 paquets ==", at: [3, 1]}
  - {id: image, label: image de base, sub: "python@sha256:5b5f…", at: [3, 2]}
groups:
  - {label: "image Docker", from: [3, 1], to: [3, 2]}
edges:
  - code -> modele
  - donnees -> modele
  - graine -> modele
  - versions -> modele
  - image -> modele
```

La graine ne suffit pas. Les mêmes tirages appliqués par une autre version de scikit-learn ou de
numpy peuvent donner d'autres arbres, ou un fichier que le serveur ne sait plus relire, comme le
montre [[usine-marche-sur-mon-pc]]. Le labo épingle donc chaque paquet à sa version exacte dans
`lab/mlops/requirements.txt`, 27 lignes avec `==`, dépendances indirectes comprises. La
documentation de scikit-learn le recommande : les mêmes dépendances et les mêmes versions à
l'entraînement et en production, avec un outil qui épingle aussi les dépendances transitives.

Reste le système et Python lui-même. Une étiquette d'image comme `python:3.12-slim` est mobile :
la documentation de Docker rappelle que l'éditeur peut la faire pointer vers une autre image à
tout moment. L'empreinte de l'image, son digest, ne bouge jamais, et le `Dockerfile` du labo écrit
les deux dans son `ARG PYTHON_IMAGE`. Le prix est connu : une base épinglée ne reçoit plus seule
ses correctifs de sécurité, on la met à jour exprès, en reconstruisant et en revérifiant.

Les données, enfin, se figent par une copie immuable ou une référence à un instantané, avec son
empreinte. Dans le labo, `lab/mlops/botgen.py` régénère le jeu Bot Hunter avec une graine fixe,
octet pour octet. scikit-learn conseille de garder à côté du modèle une référence aux données, le
code qui l'a produit, les versions et le score de validation croisée, pour vérifier qu'un modèle
refait retombe dans la même plage.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-repro.py`. Prédis quelles lignes
auront la même empreinte.

```python
# Deux entraînements de suite donnent-ils le même modèle ? Avec et sans graine fixe.
import hashlib, io
import joblib, pandas as pd
from sklearn.ensemble import RandomForestClassifier

VARS = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")

def empreintes(graine):
    foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=graine)
    foret.fit(s1[VARS], s1.est_bot)
    tampon = io.BytesIO()
    joblib.dump(foret, tampon)                     # le fichier, écrit en mémoire
    proba = foret.predict_proba(s2[VARS])[:, 1]
    return (hashlib.sha256(tampon.getvalue()).hexdigest()[:12],
            hashlib.sha256(proba.tobytes()).hexdigest()[:12], int((proba >= 0.5).sum()))

for graine in (0, 0, None, None):
    fichier, proba, bots = empreintes(graine)
    print(f"random_state={str(graine):4s}  fichier {fichier}  probabilités {proba}  classées bot {bots}")
```

```bash
lab/mlops/py.sh usine-repro.py
```

```console
random_state=0     fichier d4ee45375af0  probabilités c50e63021a37  classées bot 20
random_state=0     fichier d4ee45375af0  probabilités c50e63021a37  classées bot 20
random_state=None  fichier fb4e9a2e3069  probabilités ce25eeb35234  classées bot 14
random_state=None  fichier 17b55610524c  probabilités b6696a977eb1  classées bot 20
```

Relance-le : les deux premières lignes ne bougent pas, les deux dernières changent à chaque
lancement. Ce modèle n'a pas la colonne `regularite`, d'où 20 sessions classées bot au lieu des
129 du modèle déployé. Regarde ensuite ce que le labo épingle, lu dans le conteneur.

```bash
lab/mlops/x.sh -- grep -E "^(PYTHON_IMAGE|SKLEARN_VERSION|NUMPY_VERSION)=" lab/mlops/versions.env
```

- `--` : sépare les options de `x.sh` de la commande lancée dans le conteneur.
- `-E` : active les expressions régulières étendues de `grep`, pour l'alternative entre parenthèses.

```console
PYTHON_IMAGE=python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
NUMPY_VERSION=2.5.5
SKLEARN_VERSION=1.9.1
```

## Idée reçue

« Avec une graine fixe, l'entraînement est reproductible. » La graine fixe les tirages, pas le
code qui les applique. Une autre version de scikit-learn ou de numpy, une autre image de base ou
des données régénérées autrement donnent un autre modèle avec la même graine. La reproductibilité
demande les quatre ingrédients ensemble.

## Relances probables

- **Faut-il versionner le fichier du modèle dans Git ?** On versionne ce qui permet de le refaire,
  code et références des données, et on range l'artefact dans un stockage ou un registre, avec sa
  fiche et son empreinte. Le fichier reste utile pour le retour arrière sans réentraînement.
- **Pourquoi pas seulement `pip freeze` ?** C'est un bon départ : il liste toutes les versions
  installées. Il ne fige ni Python ni les bibliothèques du système, que seule l'image épinglée
  fixe.
- **Comment Kubernetes retrouve-t-il la même image ?** En la désignant par son digest plutôt que
  par une étiquette mobile ; le domaine Kubernetes le détaille dans [[pod-image-pull]].

## Sources

- #link https://scikit-learn.org/stable/model_persistence.html#replicating-the-training-environment-in-production — scikit-learn, « Model persistence », section « Replicating the training environment in production » : mêmes dépendances et mêmes versions à l'entraînement et en production, dépendances transitives épinglées par un outil de gestion de paquets.
- #link https://scikit-learn.org/stable/model_persistence.html#security-maintainability-limitations — scikit-learn, « Model persistence », section « Security & Maintainability Limitations » : garder avec le modèle une référence aux données, le code source, les versions et le score de validation croisée.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, `RandomForestClassifier` : `random_state` contrôle le tirage avec remise des échantillons et celui des colonnes essayées à chaque coupure ; valeur par défaut `None`.
- #link https://docs.docker.com/build/building/best-practices/ — Docker, « Building best practices », section « Pin base image versions » : les étiquettes sont mobiles, l'épinglage par digest garantit la même image, au prix de mises à jour de sécurité à faire soi-même.
