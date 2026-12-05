---
id: nsup-categorie-nouvelle
titre: "Pourquoi un modèle supervisé rate-t-il une catégorie qu'il n'a jamais vue ?"
niveau: 3
tags: [supervise, nouveaute]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un classifieur n'a pas de case « je ne connais pas » : il range tout
dans les classes apprises, et sa probabilité ne mesure pas sa familiarité avec l'exemple. Il
attend la conséquence en production, un échec silencieux, et la parade. Croire qu'une probabilité
basse signalera la nouveauté est la réponse qui inquiète.

## Réponse en 30 secondes

Un classifieur partage tout l'espace des mesures entre les classes qu'il a apprises. Une session
d'un type nouveau tombe forcément d'un côté de la frontière, celui des exemples connus qui lui
ressemblent le plus. Si une nouvelle famille de bots ressemble plus aux humains qu'aux anciens
bots, elle passe pour humaine, sans erreur ni alerte. Sur Bot Hunter, la forêt de la semaine 1
donne aux 45 bots furtifs une probabilité de bot médiane de 0, au plus 0,026 : elle est sûre
d'elle, et elle a tort. Pour voir le nouveau, il faut un outil qui compare le trafic à la
référence, pas aux classes.

## Comprendre

La forêt aléatoire de l'épisode précédent a appris sur la semaine 1 du jeu Bot Hunter, avec
quatre mesures : vitesse de clic, intervalle moyen entre requêtes, écart-type de ces intervalles
et linéarité de la souris. Une forêt aléatoire réunit de nombreux arbres de décision ; sa
probabilité de bot est la moyenne de celles de ses arbres, chacun donnant la part de bots dans la
feuille où tombe la session. En semaine 1, les bots étaient
tous des scripts rapides, le profil `bot_rapide`. La semaine 2 apporte deux familles inconnues :
120 bots ralentis, `bot_lent`, et 45 bots furtifs qui rejouent une session humaine enregistrée,
`bot_furtif`.

Le labo demande à cette forêt sa probabilité de bot pour chaque session de la semaine 2. Les bots
rapides, qu'elle connaît, reçoivent une médiane de 0,924. Les furtifs, une médiane de 0,000 et au
plus 0,026, moins que certains humains au doigt, qui montent à 0,638. Les bots lents, une médiane
de 0,006 et au plus 0,160. L'épisode [[m2b-non-supervise]] en tire le compte final : 0 bot lent et
0 furtif classés bot.

La cause tient à ce que fait un classifieur. Il n'apprend pas « ce qu'est un humain » et « ce
qu'est un bot » ; il apprend une frontière qui sépare les exemples qu'on lui a montrés. Cette
frontière partage tout l'espace, y compris les régions où il n'a jamais vu personne. `classes_`
vaut `[0 1]` : chaque session reçoit l'un des deux, il n'existe pas de troisième réponse.

```diagram
type: blocks
caption: La forêt partage tout l'espace entre ses deux classes ; une famille inconnue tombe du côté qui lui ressemble, ici le côté humain.
nodes:
  - {id: s1, label: semaine 1, sub: "humains et bots rapides", at: [1, 1], style: ext}
  - {id: f, label: forêt, sub: "classes_ = [0 1]", at: [2, 1], style: accent}
  - {id: h, label: côté humain, sub: "bureau, tactile…", at: [3, 1]}
  - {id: b, label: côté bot, sub: "rapides : P médiane 0,924", at: [3, 2]}
  - {id: new, label: furtifs et bots lents, sub: "jamais vus", at: [1, 2], style: ext}
edges:
  - s1 -> f: apprend
  - new -> f
  - f -> h: "furtifs : P médiane 0"
  - f --> b
```

Une nouvelle famille passe donc du côté de la frontière où sont les exemples connus qui lui
ressemblent le plus. Les furtifs copient une session humaine : chacune de leurs mesures est une
mesure d'humain. Les bots lents cliquent à la vitesse d'un humain au doigt. Pour la forêt, les
deux familles ressemblent bien plus aux humains qu'aux scripts rapides de la semaine 1, et elle le
dit avec assurance.

La probabilité n'aide pas, et c'est le point le plus contre-intuitif. Elle mesure de quel côté de
la frontière apprise tombe la session, pas si la session ressemble à quoi que ce soit de connu.
Le labo l'éprouve avec une session absurde : quinze minutes entre deux requêtes, plus de vingt
fois l'intervalle le plus long de la semaine 1. La forêt lui donne 0,006, presque une certitude
d'humain, parce que ses arbres prolongent leurs dernières coupes au-delà des données. Une
probabilité basse veut dire « plutôt humain d'après mes deux classes », jamais « je reconnais
ceci ».

L'échec est donc silencieux : pas d'exception, pas de chute du taux de réponse, et une part de
sessions classées bot qui baisse, 0,9 % en semaine 2 contre 4,0 % de bots en semaine 1, que l'on
peut prendre pour une bonne nouvelle. Deux parades existent. Comparer le trafic à la semaine de
référence avec un détecteur de nouveauté, qui signale ce qui ne ressemble pas aux données
d'apprentissage, voir [[nsup-anomalie]]. Et chercher, sans étiquette, des groupes qui
n'existaient pas, voir [[nsup-dbscan]]. Les deux finissent par une revue humaine et de nouvelles
étiquettes, voir [[nsup-labellisation]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis la probabilité de bot médiane des
furtifs avant de le lancer.

```python
# Ce que la forêt de la semaine 1 pense des bots qu'elle n'a jamais vus.
import pandas as pd
from sklearn.ensemble import RandomForestClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
          "linearite_souris"]

foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0)
foret.fit(s1[QUATRE], s1["est_bot"])
print("classes connues :", foret.classes_, " profils vus en semaine 1 :",
      sorted(s1["profil"].unique()))
s2["p_bot"] = foret.predict_proba(s2[QUATRE])[:, 1]     # probabilité de la classe 1, bot
print(s2.groupby("profil")["p_bot"].agg(["median", "max"]).round(3).to_string())
absurde = pd.DataFrame([[1, 900000, 900000, 0.5]], columns=QUATRE)   # 15 min entre deux requêtes
print("session absurde :", foret.predict_proba(absurde)[:, 1].round(3),
      " intervalle maximal vu en semaine 1 :", s1["intervalle_moyen_ms"].max())
```

```bash
lab/mlops/py.sh nsup-categorie.py
```

```console
classes connues : [0 1]  profils vus en semaine 1 : ['bot_rapide', 'bureau', 'gros_cliqueur', 'tactile']
               median    max
profil                      
bot_furtif      0.000  0.026
bot_lent        0.006  0.160
bot_rapide      0.924  1.000
bureau          0.000  0.089
gros_cliqueur   0.003  0.702
tactile         0.000  0.638
session absurde : [0.006]  intervalle maximal vu en semaine 1 : 37235
```

La colonne `profil` est la vérité du générateur de données ; la forêt ne l'a jamais vue, elle ne
sert qu'à lire le résultat. Aucun bot lent ni furtif ne dépasse 0,5, le seuil par défaut de
`predict`.

## Idée reçue

« Un modèle hésitera devant un cas jamais vu, et sa probabilité le trahira. » Les furtifs
reçoivent une probabilité médiane de 0, la même que les humains du profil bureau. Un classifieur
n'hésite que près de sa frontière, et une nouveauté peut tomber très loin d'elle, en plein dans
une classe connue.

## Relances probables

- **Ajouter une classe « inconnu » au modèle suffirait-il ?** Il faudrait des exemples de
  l'inconnu pour l'apprendre, ce qui est contradictoire ; on surveille plutôt l'écart à la
  référence avec un détecteur de nouveauté.
- **Comment s'en apercevoir en production ?** En suivant la part de sessions classées bot et les
  distributions des mesures, et en faisant étiqueter un échantillon chaque semaine pour mesurer
  le rappel, même en retard.
- **Réentraîner chaque semaine règle-t-il le problème ?** Seulement si les nouvelles étiquettes
  contiennent la nouvelle famille ; la modération doit d'abord l'avoir repérée, souvent grâce au
  non supervisé.

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, RandomForestClassifier : classes_ liste les classes apprises, predict_proba donne la moyenne des probabilités des arbres, predict la classe de plus forte probabilité.
- #link https://scikit-learn.org/stable/modules/outlier_detection.html — scikit-learn, guide « Novelty and Outlier Detection » : décider si une observation nouvelle appartient à la même distribution que les données d'apprentissage, distinct de la classification.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_10_watch_for_silent_failures — Google, « Rules of Machine Learning », règle 10 « Watch for silent failures » : un système de ML continue de fonctionner pendant que sa qualité décroît peu à peu, et suivre les statistiques des données, avec une inspection manuelle de temps en temps, réduit ces échecs.
