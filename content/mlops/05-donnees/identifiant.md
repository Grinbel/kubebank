---
id: data-identifiant
titre: "Pourquoi un identifiant ne doit-il presque jamais être une feature ?"
niveau: 2
tags: [fuite, features]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares ce qui décrit le phénomène de ce qui décrit la collecte. Il
attend l'argument central : un identifiant ne mesure aucun comportement, donc s'il prédit
quelque chose, c'est par un artefact de la façon dont les données ont été produites. Garder un
identifiant « parce qu'il améliore le score » est la réponse qui inquiète.

## Réponse en 30 secondes

Un identifiant ne décrit pas ce que fait la session, il décrit comment on l'a enregistrée.
S'il prédit l'étiquette, c'est par un artefact de collecte : une renumérotation, un ordre
d'import, un lot traité à part. Cet artefact change dès que la collecte change, donc le modèle
ne se généralise pas. Dans mon détecteur de bots, le numéro de session faisait F1 1,000 en
semaine 1, parce que les bots confirmés avaient été réimportés avec un bloc de numéros à part ;
en semaine 2, numérotées dans l'ordre d'arrivée, la même colonne ne donnait presque plus rien,
sauf une trace de l'heure.

## Comprendre

Une feature, ou variable, est une colonne que le modèle reçoit en entrée pour décider. Un
identifiant est une colonne dont chaque valeur désigne une seule ligne : numéro de session,
de client, de commande. Dans Bot Hunter, les deux semaines ont 3 000 sessions et 3 000 valeurs
de `session_id` chacune.

En semaine 1, les sessions étiquetées humaines portent des numéros de 4 810 002 à 4 819 025,
les sessions étiquetées bots de 4 870 035 à 4 874 866. Les bots confirmés ont été réimportés
depuis l'outil de modération, qui leur a donné un bloc à part. Un arbre d'une seule question
sur ce numéro fait F1 1,000. C'est une fuite de cible : le numéro a été fabriqué après
l'étiquette, voir [[data-fuite]].

En semaine 2, le flux de production numérote les sessions dans l'ordre d'arrivée. Les
numéros des bots, de 4 830 019 à 4 839 028, se mêlent à ceux des humains. L'arbre d'une
question tombe à 0,000. Un arbre sans limite de profondeur, qui peut découper la colonne en
autant de tranches qu'il veut, fait 0,181, et c'est là que la leçon devient plus fine.

Le script mesure la corrélation entre le numéro et l'instant de début de la session. Une
corrélation est un nombre entre −1 et 1 qui dit à quel point deux colonnes montent ensemble ;
1 veut dire qu'elles montent parfaitement ensemble. En semaine 2, elle vaut 0,999 : le numéro
est une horloge. L'arbre sans limite a donc appris des moments de la semaine. Il attrape 23 des
45 bots furtifs, qui passent tous la nuit, entre 2 h et 5 h, et bloque au passage 140 humains. Ce
résultat ne dit rien du comportement des bots ; il dit à quelle heure ils sont passés cette
semaine-là.

Un identifiant peut ainsi prédire de trois façons, et aucune ne survit à un changement de
collecte. Il porte l'étiquette, quand on numérote après avoir tranché. Il porte le temps, quand
on numérote dans l'ordre d'arrivée et que le phénomène a un horaire. Il porte la source, quand
chaque partenaire ou chaque outil reçoit son bloc. Kaufman, Rosset et Perlich citent un cas
réel du troisième genre, au concours KDD Cup 2008 de détection du cancer : l'identifiant du
patient prédisait le diagnostic. L'explication avancée par les analystes qu'ils citent est que
les données venaient de plusieurs sources numérotées par blocs, dont certaines connaissaient
déjà le diagnostic de leurs patientes.

Le « presque » du titre couvre un cas : quand l'identifiant désigne un groupe qui reviendra en
production, un client fidèle par exemple, un modèle peut apprendre ce client. On ne le donne
pas pour autant en colonne brute ; on décrit plutôt son historique par des mesures, et on
découpe par groupe pour juger, voir [[data-decoupage-temps-groupe]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_identifiant.py`. Avant de le
lancer, prédis le F1 de l'arbre sans limite en semaine 2 : zéro, ou un peu plus ?

```python
# data_identifiant.py : le même identifiant, deux façons de numéroter.
import pandas as pd
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.metrics import f1_score
from sklearn.tree import DecisionTreeClassifier

plis = StratifiedKFold(5, shuffle=True, random_state=0)
for nom in ("semaine1", "semaine2"):
    d = pd.read_csv(f"content/mlops/donnees/{nom}.csv")
    print(f"{nom} : {len(d)} sessions, {d['session_id'].nunique()} valeurs de session_id")
    for etiquette, g in d.groupby("est_bot"):
        print(f"    étiquette {etiquette} : de {g.session_id.min()} à {g.session_id.max()}")
    for prof in (1, None):  # un seul nœud, puis un arbre sans limite
        arbre = DecisionTreeClassifier(max_depth=prof, random_state=0)
        p = cross_val_predict(arbre, d[["session_id"]], d["est_bot"], cv=plis)
        print(f"    arbre de profondeur {prof or 'illimitée'} sur session_id seul : "
              f"F1 {f1_score(d['est_bot'], p):.3f}")
    debut = pd.to_datetime(d["debut"]).astype("int64")
    print(f"    corrélation entre session_id et l'heure de début : {d['session_id'].corr(debut):.3f}")

# Ce que l'arbre sans limite attrape en semaine 2 (validation croisée), par profil.
print(pd.crosstab(d["profil"], p, colnames=["classé bot"]))
```

```bash
lab/mlops/py.sh data_identifiant.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
semaine1 : 3000 sessions, 3000 valeurs de session_id
    étiquette 0 : de 4810002 à 4819025
    étiquette 1 : de 4870035 à 4874866
    arbre de profondeur 1 sur session_id seul : F1 1.000
    arbre de profondeur illimitée sur session_id seul : F1 1.000
    corrélation entre session_id et l'heure de début : 0.213
semaine2 : 3000 sessions, 3000 valeurs de session_id
    étiquette 0 : de 4830004 à 4839041
    étiquette 1 : de 4830019 à 4839028
    arbre de profondeur 1 sur session_id seul : F1 0.000
    arbre de profondeur illimitée sur session_id seul : F1 0.181
    corrélation entre session_id et l'heure de début : 0.999
classé bot        0   1
profil                 
bot_furtif       22  23
bot_lent        112   8
bot_rapide       14   1
bureau         1450  80
gros_cliqueur   229  11
tactile        1001  49
```

En semaine 1, la corrélation avec l'heure de début n'est que de 0,213, parce que la
réimportation a cassé l'ordre d'arrivée. En semaine 2, elle vaut 0,999, et le tableau final
montre ce que l'arbre en a tiré : la moitié des furtifs, au prix de 140 humains bloqués.

## Idée reçue

« Un identifiant est du bruit, le modèle l'ignorera tout seul. » Un modèle n'ignore rien de
ce qui l'aide à réduire son erreur sur l'apprentissage. Si l'identifiant est corrélé à
l'étiquette par un accident de collecte, le modèle s'en sert, et souvent avant toute autre
colonne.

## Relances probables

- **Comment détecter un identifiant automatiquement ?** Une colonne qui prend une valeur
  différente pour chaque ligne en est presque toujours un. Le test se lance avant
  l'entraînement et refuse la colonne, voir [[data-test-de-fuite]].
- **Et l'heure, qui ressort quand même en semaine 2 ?** C'est une vraie information, mais un
  script choisit son heure. Une colonne que l'adversaire contrôle se juge sur des données qui
  ressemblent à la production, ce que fait l'épisode [[m4-donnees]].
- **Faut-il alors supprimer la colonne du fichier ?** Non : on la garde pour retrouver une
  session, relier une prédiction à un journal ou vérifier une erreur. Elle reste une métadonnée,
  hors de la liste des colonnes données au modèle.

## Sources

- #link https://doi.org/10.1145/2020408.2020496 — Kaufman, Rosset et Perlich, « Leakage in data mining: formulation, detection, and avoidance », KDD 2011, pages 556 à 563 : l'identifiant de patient prédictif à la KDD Cup 2008, et l'hypothèse, avancée par les analystes cités, de sources numérotées par blocs dont certaines connaissaient le diagnostic.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls », section « Data leakage » : une information indisponible au moment de prédire, ou absente en production, donne des estimations trop optimistes.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#group-k-fold — scikit-learn, « Cross-validation », section « Group k-fold » : le même groupe n'apparaît jamais à la fois dans l'apprentissage et dans le test.
