---
id: ind-supervise-non-supervise
titre: "Supervisé ou non supervisé : quelle différence, et à quoi sert chacun ?"
niveau: 2
tags: [fondamentaux, supervise, clustering]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut une distinction nette, fondée sur la présence d'étiquettes, puis un usage concret de
chaque famille. Il apprécie que tu saches les combiner. La réponse qui inquiète présente le
non supervisé comme un supervisé « sans effort », capable de prédire bot ou humain sans
qu'on lui ait jamais dit ce qu'est un bot.

## Réponse en 30 secondes

L'apprentissage supervisé part d'exemples étiquetés : il apprend à retrouver une réponse
connue, ici bot ou humain, et ne sait reconnaître que ce que ses étiquettes lui ont montré.
L'apprentissage non supervisé ne reçoit que les mesures, sans réponse : il cherche une
structure, par exemple des groupes de sessions qui se ressemblent, mais il ne sait pas ce
que ces groupes veulent dire. Sur la semaine 2 de Bot Hunter, une forêt entraînée sur la
semaine 1 classe bot zéro des 45 bots furtifs, une catégorie qu'elle n'a jamais vue.
DBSCAN, sans aucune étiquette, isole un groupe de 45 sessions, et ce sont exactement eux.
Les deux se combinent : le non supervisé repère, un humain enquête, le supervisé apprend.

## Comprendre

Prends la semaine 2 de Bot Hunter, avec 45 bots d'un genre nouveau : des bots furtifs qui
rejouent une session humaine enregistrée, avec un pour cent de bruit. Chaque mesure d'un
furtif est humaine, mais les 45 sessions sont presque identiques entre elles.

Le premier modèle est supervisé. Supervisé veut dire que chaque exemple d'apprentissage
porte son étiquette, la réponse attendue, et que le modèle apprend la fonction qui va des
mesures à cette réponse. Ici, une forêt aléatoire, qui fait la moyenne des avis de cent
arbres de décision, apprend sur la semaine 1 avec la colonne `est_bot`. La semaine 1 ne contient aucun furtif,
donc la forêt n'a jamais vu à quoi ils ressemblent : elle les classe tous humains, parce
que leurs mesures tombent au milieu de celles des humains. Un modèle supervisé ne crée pas
de catégorie ; il range chaque session dans une de celles que ses étiquettes connaissent.

Le second est non supervisé. Il ne reçoit que les mesures, aucune étiquette, et cherche une
structure dans leur forme. DBSCAN, un algorithme de regroupement par densité, déclare
« groupe » toute région où les points sont serrés : chaque point doit avoir au moins un
certain nombre de voisins dans un rayon donné. Les points isolés sont rangés dans le bruit,
noté -1. Comme les mesures sont d'échelles très différentes, de 0 à 1 pour la linéarité et
jusqu'à des dizaines de milliers de millisecondes pour l'intervalle, on les met d'abord à
la même échelle avec `StandardScaler`.

```diagram
type: blocks
caption: "Le supervisé range dans les catégories qu'il connaît ; le non supervisé trouve un groupe sans savoir ce qu'il est."
nodes:
  - {id: s1, label: semaine 1 étiquetée, sub: "aucun bot furtif", at: [1, 1], style: store}
  - {id: foret, label: forêt (supervisé), sub: "0 furtif sur 45", at: [2, 1]}
  - {id: s2, label: semaine 2 sans étiquette, sub: "mesures seules", at: [1, 2], style: store}
  - {id: db, label: DBSCAN (non supervisé), sub: "un groupe de 45", at: [2, 2], style: accent}
  - {id: humain, label: enquête humaine, sub: "étiquette le groupe", at: [3, 2], style: ext}
edges:
  - s1 -> foret: fit avec est_bot
  - s2 -> db: fit sans étiquette
  - db -> humain: groupe suspect
  - humain -> foret: nouvelles étiquettes
```

Sur la semaine 2, DBSCAN met 2 955 sessions dans le bruit et forme un seul groupe de 45
sessions. Le script révèle après coup leur profil, la vérité du générateur : ce sont les 45
furtifs, sans un seul humain. DBSCAN ne sait pas que ce sont des bots. Il dit seulement que
45 sessions se ressemblent beaucoup trop, ce qui est un signal, pas un verdict.

Le guide de scikit-learn sépare d'ailleurs les deux familles en deux chapitres, avec les
modèles supervisés d'un côté, la classification et la régression, et les modèles non
supervisés de l'autre, dont le regroupement, appelé *clustering*, et la détection
d'anomalies. En pratique, les deux se combinent : le non supervisé repère une structure
nouvelle, un humain enquête et étiquette, et le supervisé apprend la nouvelle catégorie.
L'épisode [[m2b-non-supervise]] déroule cette boucle sur les furtifs.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_deux.py`. Avant de le lancer, prédis
combien de furtifs la forêt classera bot, et combien de groupes DBSCAN trouvera.

```python
# La même semaine 2 vue par un modèle supervisé (avec étiquettes) et par un non supervisé (sans).
from collections import Counter

from sklearn.cluster import DBSCAN
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler

from commun import NUMERIQUES, charge

s1, s2 = charge(1), charge(2)

# Supervisé : apprend sur la semaine 1, avec la colonne est_bot, puis prédit la semaine 2.
foret = RandomForestClassifier(random_state=0).fit(s1[NUMERIQUES], s1["est_bot"])
p = foret.predict(s2[NUMERIQUES])
print(f"forêt : {int(p.sum())} sessions classées bot ; bots furtifs parmi elles : "
      f"{int(p[s2['profil'] == 'bot_furtif'].sum())} sur 45")

# Non supervisé : ne reçoit que les mesures, aucune étiquette, et cherche des groupes denses.
Z = StandardScaler().fit_transform(s2[NUMERIQUES])
groupes = DBSCAN(eps=0.15, min_samples=10).fit_predict(Z)
print("DBSCAN : taille de chaque groupe (-1 = bruit) :",
      {int(g): n for g, n in sorted(Counter(groupes).items())})
for g in sorted(set(groupes) - {-1}):
    print(f"  groupe {g}, profils (révélés après coup) :",
          s2.loc[groupes == g, "profil"].value_counts().to_dict())
```

`eps=0.15` est le rayon du voisinage, en unités d'écart-type après mise à l'échelle, et
`min_samples=10` le nombre de voisins qu'il faut pour qu'une région compte comme dense.

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_deux.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
forêt : 19 sessions classées bot ; bots furtifs parmi elles : 0 sur 45
DBSCAN : taille de chaque groupe (-1 = bruit) : {-1: 2955, 0: 45}
  groupe 0, profils (révélés après coup) : {'bot_furtif': 45}
```

La forêt ne classe bot que 19 sessions sur 3 000, alors que la semaine en compte 181
étiquetées bot. DBSCAN, lui, ne dit rien des bots rapides ni des bots lents : il ne voit que
le groupe anormalement serré.

## Idée reçue

« Le non supervisé détecte les bots tout seul. » DBSCAN a trouvé un groupe dense, pas des
bots. Relancé avec ses réglages par défaut, `eps=0.5` et `min_samples=5`, le même script
trouve neuf groupes, dont un de 1 278 sessions où les 45 furtifs sont noyés parmi 1 229
humains au bureau. Il
faut un humain pour choisir les réglages, décider qu'un groupe est suspect, puis des
étiquettes pour l'apprendre.

## Relances probables

- **Quand choisir l'un ou l'autre ?** Le supervisé quand on a des étiquettes fiables et une
  question précise ; le non supervisé quand on n'en a pas, ou pour surveiller ce que le
  supervisé ne sait pas voir.
- **Pourquoi mettre les colonnes à l'échelle avant DBSCAN ?** Parce qu'il mesure des
  distances : sans mise à l'échelle, l'intervalle en millisecondes écrase toutes les autres
  colonnes. L'épisode [[m4-donnees]] le chiffre.
- **Le supervisé peut-il apprendre les furtifs ensuite ?** Oui, une fois le groupe étiqueté :
  c'est la boucle de labellisation de l'épisode [[m2b-non-supervise]].

## Sources

- #link https://scikit-learn.org/stable/supervised_learning.html — scikit-learn, guide « Supervised learning » : modèles linéaires, arbres, ensembles, plus proches voisins, pour la classification et la régression.
- #link https://scikit-learn.org/stable/unsupervised_learning.html — scikit-learn, guide « Unsupervised learning » : regroupement (clustering), réduction de dimension, détection de nouveautés et d'anomalies.
- #link https://scikit-learn.org/stable/modules/clustering.html#dbscan — scikit-learn, guide « Clustering », section « DBSCAN » : les groupes sont des régions de forte densité ; `eps` et `min_samples` définissent la densité, les points hors groupe sont du bruit, étiquetés -1.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, `RandomForestClassifier` : `n_estimators` vaut 100 par défaut ; la forêt combine les prédictions de ses arbres.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.StandardScaler.html — scikit-learn, `StandardScaler` : centre chaque colonne et la divise par son écart-type.
