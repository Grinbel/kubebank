---
id: data-test-de-fuite
titre: "Comment automatiser la détection de fuites et de dérive de schéma avant chaque entraînement ?"
niveau: 4
tags: [tests, ci, entretien]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury, souvent une équipe plateforme, veut savoir si tu traites les données comme du code :
des tests écrits, lancés à chaque entraînement, qui cassent la construction. Il attend des
contrôles concrets, schéma, plages de valeurs, identifiant, colonne qui prédit seule, et leur
place dans la chaîne d'intégration continue. Répondre « je regarde les données avant
d'entraîner » décrit un geste manuel, oublié dès la deuxième semaine.

## Réponse en 30 secondes

J'écris un script de tests sur les données, lancé dans l'intégration continue avant tout
entraînement, qui sort avec un code d'erreur si un contrôle échoue. Il vérifie le schéma :
colonnes présentes, types, plages plausibles. Il refuse toute colonne qui prend une valeur
différente par ligne, signe d'un identifiant, et toute colonne dont un arbre d'une seule
question tire un F1 presque parfait, signe qu'elle contient la réponse. Sur mon détecteur de
bots, ajouter le numéro de session casse le test sur ces deux critères, et un intervalle passé
des millisecondes aux secondes le casse sur le schéma. C'est la rubrique « Data » du ML Test
Score de Google.

## Comprendre

Un test de code vérifie qu'une fonction rend la bonne réponse. Un modèle de machine learning,
lui, n'a pas de bonne réponse écrite à l'avance : son comportement vient des données. Breck et
ses coauteurs, chez Google, ont vérifié leurs conseils en interrogeant les responsables de 36
systèmes réels en production, et en tirent une conséquence : il faut tester les données comme on teste le code. Leur grille, le ML Test
Score, consacre une section de sept tests aux features et aux données.

Le premier, Data 1, demande que les attentes sur chaque colonne soient écrites dans un schéma,
pour être vérifiées automatiquement ; leur exemple est qu'un adulte mesure sûrement entre un et
dix pieds. Dans Bot Hunter, le schéma dit que la linéarité de la souris est un réel entre 0 et
1, et que l'intervalle moyen est un entier de millisecondes entre 1 et une heure. Si un
producteur de données passe l'intervalle en secondes, le type devient réel et les valeurs
tombent sous 1 : le test échoue avant l'entraînement, au lieu d'un modèle qui se dégrade sans
bruit en production.

Le deuxième, Data 2, demande que chaque feature soit utile, et suggère de l'éprouver en
entraînant des modèles sur une ou deux features à la fois. Retourné, ce même geste devient un
détecteur de fuite : si un arbre d'une seule question, sur une seule colonne, obtient en
validation croisée un F1 au-dessus de 0,98, la colonne contient la réponse. Le test y ajoute la
colonne qui prend une valeur différente pour chaque ligne, presque toujours un identifiant,
voir [[data-identifiant]].

```diagram
type: blocks
caption: Le test des données tourne avant l'entraînement ; un échec arrête la chaîne avant qu'un modèle ne soit produit.
nodes:
  - {id: commit, label: commit, sub: "code ou liste de colonnes", at: [1, 1], style: ext}
  - {id: test, label: test_donnees.py, sub: "schéma, identifiant, un nœud", at: [2, 1], style: accent}
  - {id: train, label: entraînement, sub: "Pipeline + modèle", at: [3, 1]}
  - {id: art, label: artefact, sub: "modèle versionné", at: [4, 1], style: store}
  - {id: stop, label: construction cassée, sub: "code de sortie 1", at: [2, 2], style: muted}
edges:
  - commit -> test
  - test -> train: code 0
  - train -> art
  - test -> stop: code 1
```

Le script de la section suivante fait ces trois contrôles, liste tous les échecs, puis sort
avec le code 1 s'il y en a au moins un, ce qui suffit à arrêter n'importe quelle chaîne d'intégration continue. Sur la
liste de colonnes autorisées, il passe, sur la semaine 1 comme sur la semaine 2. Quand un
collègue ajoute `session_id`, il échoue deux fois : une valeur par ligne, et un F1 de 1,000
pour un seul nœud. Le test vient du livrable de l'épisode [[m4-donnees]], complété par le
schéma.

Ce test a des limites qu'il faut connaître. Le seuil de 0,98 est choisi pour ce jeu, où les
erreurs d'étiquette plafonnent les F1 honnêtes vers 0,95 ; sur un problème réellement facile,
une vraie colonne peut le dépasser, et le test demandera une exception écrite. Une fuite qui se
partage entre plusieurs colonnes, ou qui ne vaut que pour une partie des lignes, passe sous le
seuil. Et aucun test ne remplace la question posée à chaque colonne : la connaîtrai-je au
moment de prédire, avec ce sens-là ?

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `test_donnees.py`. Il prend le fichier à
contrôler, puis, en option, des colonnes à ajouter à la liste autorisée.

```python
# test_donnees.py : contrôles sur les données, lancés avant tout entraînement.
import sys

import pandas as pd
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.tree import DecisionTreeClassifier

SCHEMA = {  # colonne : (type attendu, minimum, maximum)
    "clics_par_min": ("float64", 0, 1000), "intervalle_moyen_ms": ("int64", 1, 3_600_000),
    "intervalle_ecart_type_ms": ("int64", 0, 3_600_000), "linearite_souris": ("float64", 0, 1),
    "nb_requetes": ("int64", 1, 100_000)}
fichier, variables = sys.argv[1], list(SCHEMA) + sys.argv[2:]
d = pd.read_csv(fichier)
echecs = []

for c in variables:  # 1. schéma : présence, type, plage de valeurs
    if c not in d:
        echecs.append(f"{c} : colonne absente")
    elif c in SCHEMA and (str(d[c].dtype) != SCHEMA[c][0] or not d[c].between(*SCHEMA[c][1:]).all()):
        echecs.append(f"{c} : type {d[c].dtype} ou valeurs hors de [{SCHEMA[c][1]}, {SCHEMA[c][2]}]")
plis = StratifiedKFold(5, shuffle=True, random_state=0)
for c in (c for c in variables if c in d):
    if d[c].nunique() == len(d):  # 2. une valeur par ligne : un identifiant
        echecs.append(f"{c} : une valeur différente pour chaque ligne")
    f1 = cross_val_score(DecisionTreeClassifier(max_depth=1), d[[c]], d["est_bot"],
                         cv=plis, scoring="f1").mean()
    if f1 > 0.98:  # 3. une seule question suffit : la colonne contient la réponse
        echecs.append(f"{c} : un arbre d'un seul nœud fait F1 {f1:.3f}")

print(f"{fichier} : {len(variables)} variables, {len(echecs)} échec(s)")
for e in echecs:
    print(f"  ÉCHEC {e}")
sys.exit(1 if echecs else 0)
```

Lance-le d'abord sur la liste autorisée.

```bash
lab/mlops/py.sh test_donnees.py content/mlops/donnees/semaine1.csv
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
content/mlops/donnees/semaine1.csv : 5 variables, 0 échec(s)
```

Prédis les échecs, puis ajoute `session_id`, comme le ferait un collègue pressé.

```bash
lab/mlops/py.sh test_donnees.py content/mlops/donnees/semaine1.csv session_id
```

- `session_id` : deuxième argument du script, ajouté à la liste des colonnes autorisées.

```console
content/mlops/donnees/semaine1.csv : 6 variables, 2 échec(s)
  ÉCHEC session_id : une valeur différente pour chaque ligne
  ÉCHEC session_id : un arbre d'un seul nœud fait F1 1.000
```

Le code de sortie vaut 1 dans ce cas, 0 dans le premier : une chaîne d'intégration continue
n'a besoin de rien d'autre pour s'arrêter. Dans le labo, la semaine 2 passe aussi, et une copie
dont l'intervalle moyen est divisé par 1 000 échoue sur le schéma de `intervalle_moyen_ms`.

## Idée reçue

« Le modèle est validé, donc les données le sont. » La validation croisée juge le modèle sur
les données qu'on lui donne ; elle ne dit rien d'une colonne qui a changé d'unité, ni d'un
identifiant qui porte l'étiquette. Avec `session_id`, elle donne même 1,000 : c'est la
validation qui a besoin d'un test en amont.

## Relances probables

- **Où le test tourne-t-il ?** Dans l'intégration continue, à chaque modification du code ou de
  la liste des colonnes, et dans la chaîne d'entraînement planifiée, sur chaque nouveau lot de
  données, avant l'appel à `fit`.
- **Et en production, après l'entraînement ?** Le même schéma sert à surveiller les données
  servies ; c'est le test Monitor 2 du ML Test Score, et le sujet de l'épisode [[m5-usine]].
- **Faut-il un outil dédié ?** Pas pour commencer : quelques lignes de pandas suffisent à
  coder un schéma. Un outil devient utile quand le nombre de colonnes et de sources rend le
  schéma long à maintenir à la main.

## Ce qui distingue une réponse senior

Un senior sait comment le ML Test Score se compte : un demi-point par test exécuté à la main et
documenté, un point entier s'il tourne automatiquement et régulièrement, et une note finale
égale au minimum des quatre sections, données, modèle, infrastructure et surveillance. Les
auteurs choisissent le minimum pour qu'aucune section ne puisse être négligée, donc des tests
sur les données sans surveillance laissent la note à zéro. Il cite aussi les limites du test de
fuite, seuil arbitraire et fuite partagée entre colonnes, et propose de garder la liste des
colonnes autorisées dans le dépôt, relue comme du code, avec la raison de chaque colonne
écrite à côté.

## Sources

- #link https://research.google/pubs/the-ml-test-score-a-rubric-for-ml-production-readiness-and-technical-debt-reduction/ — Breck, Cai, Nielsen, Salib et Sculley, « The ML Test Score: A Rubric for ML Production Readiness and Technical Debt Reduction », IEEE Big Data 2017 : 28 tests, vérifiés par des entretiens avec les responsables de 36 systèmes réels ; Data 1, attentes sur les features écrites dans un schéma ; Data 2, chaque feature utile, éprouvée par des modèles à une ou deux features ; Monitor 2, invariants des données vérifiés en production ; un demi-point par test manuel, un point par test automatisé, note finale au minimum des quatre sections.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls », section « Data leakage » : une information indisponible au moment de prédire donne des estimations trop optimistes.
- #link https://pandas.pydata.org/docs/reference/api/pandas.Series.between.html — pandas, `Series.between` : vrai pour chaque valeur comprise entre deux bornes, incluses par défaut.
