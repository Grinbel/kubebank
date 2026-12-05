---
id: nsup-anomalie
titre: "Qu'est-ce qu'une anomalie, et pourquoi un groupe trop dense peut-il en être une ?"
niveau: 3
tags: [anomalie, detection]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu ne réduis pas une anomalie au point isolé. Il attend trois formes, le point
isolé, le groupe anormalement homogène et la nouveauté par rapport à une référence, avec le
détecteur qui convient à chacune. Il veut aussi la distinction de scikit-learn entre détection de
valeurs aberrantes et détection de nouveauté. Brancher `IsolationForest` « pour trouver les bots »
sans dire quelle anomalie on cherche est la réponse qui inquiète.

## Réponse en 30 secondes

Une anomalie est ce qui ne ressemble pas au reste, mais « le reste » peut vouloir dire trois
choses. Un point isolé, loin des autres : `IsolationForest` ou `LocalOutlierFactor` le trouvent.
Un groupe trop homogène, des sessions trop semblables pour être humaines : c'est l'inverse d'un
point isolé, un algorithme de densité comme DBSCAN le voit. Une nouveauté, ce qui ne ressemble pas
à la période de référence : on apprend sur la référence et on juge le trafic nouveau. Sur Bot
Hunter, chaque forme attrape une famille de bots différente, et aucune ne les attrape toutes.

## Comprendre

La semaine 2 du jeu Bot Hunter contient trois familles de bots : 15 scripts rapides, déjà connus
en semaine 1 ; 120 scripts ralentis, nouveaux ; 45 bots furtifs, nouveaux, qui rejouent tous la
même session humaine. Le labo leur oppose trois détecteurs, avec cinq mesures centrées-réduites,
c'est-à-dire ramenées à une moyenne de 0 et à un écart-type de 1.

Les deux premiers cherchent des points isolés dans la semaine 2 elle-même. `IsolationForest` coupe
le nuage au hasard, colonne par colonne, et juge anormale une session qu'il suffit de peu de coupes
pour isoler. `LocalOutlierFactor`, ou LOF, compare la densité autour de chaque session à celle de
ses 20 plus proches voisines : une session dans un creux, entourée de voisines plus serrées
qu'elle, est anormale. Les deux signalent les bots rapides, rares et loin du reste : 15 sur 15
pour le premier, 13 pour le second. Ni l'un ni l'autre ne voit les furtifs ; LOF en signale un
seul sur 45, et `IsolationForest` signale en plus 404 humains.

La raison est la forme de l'anomalie. Un furtif est entouré de 44 jumeaux : c'est la session la
plus difficile à isoler et la plus dense de la semaine. L'épisode [[m2b-non-supervise]] le
mesure : leur rang médian pour `IsolationForest` est 2851 sur 3000, parmi les plus normales.
L'anomalie des furtifs est un excès de ressemblance. DBSCAN, réglé sur une densité très forte, le
voit et isole exactement les 45, voir [[nsup-dbscan]].

```diagram
type: blocks
caption: Trois formes d'anomalie, trois détecteurs ; chacun attrape une famille de bots de la semaine 2 et rate les autres.
nodes:
  - {id: iso, label: point isolé, sub: "IsolationForest, LOF", at: [1, 1]}
  - {id: den, label: groupe trop dense, sub: "DBSCAN, eps 0,15", at: [1, 2]}
  - {id: nov, label: nouveauté, sub: "LOF novelty, réf. semaine 1", at: [1, 3], style: accent}
  - {id: r, label: bots rapides, sub: "15 sur 15 (IsolationForest)", at: [2, 1]}
  - {id: f, label: bots furtifs, sub: "45 sur 45", at: [2, 2]}
  - {id: l, label: bots lents, sub: "91 sur 120", at: [2, 3]}
edges:
  - iso -> r
  - den -> f
  - nov -> l
```

La troisième forme demande un changement de point de vue. scikit-learn distingue deux tâches. La
détection de valeurs aberrantes, outlier detection, cherche les points écartés dans un jeu qui en
contient. La détection de nouveauté, novelty detection, apprend sur un jeu de référence supposé
propre, puis juge des observations nouvelles. Avec `LocalOutlierFactor(novelty=True)` appris sur la
semaine 1 et appliqué à la semaine 2, la question devient : cette session ressemble-t-elle à ce
qu'on voyait la semaine dernière ?

La réponse attrape 91 des 120 bots lents, qu'aucun autre outil du chapitre ne voyait. Lents comme
des humains mais réguliers comme des machines, ils occupent une région vide en semaine 1. Les bots
rapides ne sont pas signalés, puisqu'il y en avait en semaine 1 ; les furtifs non plus, car chacune
de leurs mesures ressemble à un humain de la semaine 1. Le prix : 58 humains signalés, surtout des
utilisateurs au doigt, plus nombreux en semaine 2 depuis le lancement d'une application mobile.
Une nouveauté n'est pas forcément une menace ; c'est une session à examiner.

D'où la question à poser avant de choisir un détecteur : l'anomalie que je cherche est-elle un
point perdu, une foule de copies, ou un comportement absent de la référence ? Pour la troisième, le
détecteur doit apprendre sur une période sûre, et on ne lui fait juger que des données qu'il n'a
pas vues : la documentation de scikit-learn le précise pour LOF en mode nouveauté.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis quelle colonne attrapera le plus de
bots lents.

```python
# Points isolés ou nouveauté : trois détecteurs d'anomalies face aux bots de la semaine 2.
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.neighbors import LocalOutlierFactor
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]

Z2 = StandardScaler().fit_transform(s2[CINQ])               # la semaine 2 seule
s2["iso_s2"] = IsolationForest(random_state=0).fit_predict(Z2) == -1
s2["lof_s2"] = LocalOutlierFactor().fit_predict(Z2) == -1
ref = StandardScaler().fit(s1[CINQ])                         # la semaine 1 comme référence
lof = LocalOutlierFactor(novelty=True).fit(ref.transform(s1[CINQ]))
s2["lof_nouveau"] = lof.predict(ref.transform(s2[CINQ])) == -1
print(s2.groupby("profil")[["iso_s2", "lof_s2", "lof_nouveau"]].sum().to_string())
print("total signalé :", s2[["iso_s2", "lof_s2", "lof_nouveau"]].sum().to_dict())
```

```bash
lab/mlops/py.sh nsup-anomalie.py
```

```console
               iso_s2  lof_s2  lof_nouveau
profil                                    
bot_furtif          0       1            0
bot_lent            6       1           91
bot_rapide         15      13            0
bureau            133      49           11
gros_cliqueur     132       6            2
tactile           139      14           45
total signalé : {'iso_s2': 425, 'lof_s2': 84, 'lof_nouveau': 149}
```

Les deux détecteurs renvoient −1 pour une session jugée anormale. Pour la nouveauté, la mise à
l'échelle est apprise sur la semaine 1 seule, comme le détecteur : la semaine 2 est jugée avec la
règle de la référence. La colonne `profil`, la vérité du générateur, ne sert qu'à compter.

## Idée reçue

« Les bots sont des anomalies, un détecteur d'anomalies les trouvera. » Sur la semaine 2,
`IsolationForest` signale 425 sessions, dont 404 humains, et aucun furtif. Un détecteur trouve la
forme d'anomalie pour laquelle il est construit ; des bots qui imitent la foule, ou qui se
ressemblent entre eux, n'ont pas cette forme.

## Relances probables

- **Comment régler la part de sessions signalées ?** Par `contamination`, la part attendue
  d'anomalies, qui vaut `'auto'` par défaut ; la régler revient à choisir combien de sessions la
  revue humaine peut absorber.
- **Pourquoi apprendre la mise à l'échelle sur la référence ?** Pour juger la semaine 2 avec la
  règle de la semaine 1 ; recalculée sur la semaine 2, elle effacerait une partie de l'écart
  qu'on cherche à voir.
- **La nouveauté remplace-t-elle la surveillance des distributions ?** Elle la complète : la
  surveillance dit qu'une colonne a bougé, la nouveauté désigne les sessions qui ont bougé, prêtes
  pour la revue, voir [[nsup-labellisation]].

## Ce qui distingue une réponse senior

Le senior parle de coût de revue et de stabilité. Les 149 sessions signalées en nouveauté
contiennent 91 bots : c'est une file de revue réaliste, pas un détecteur à brancher en blocage.
Le résultat bouge aussi avec les réglages : le même script avec 10, 20 puis 50 voisines attrape
108, 91 puis 60 bots lents, pour 54, 58 puis 75 humains signalés. Un senior mesure cette
sensibilité avant de promettre un chiffre, et garde une semaine de référence propre et datée.

## Sources

- #link https://scikit-learn.org/stable/modules/outlier_detection.html — scikit-learn, guide « Novelty and Outlier Detection » : outlier detection sur des données qui contiennent des valeurs aberrantes, novelty detection sur des données nouvelles jugées contre un apprentissage supposé propre.
- #link https://scikit-learn.org/stable/modules/outlier_detection.html#novelty-detection-with-local-outlier-factor — scikit-learn, même guide, « Novelty detection with Local Outlier Factor » : novelty=True, predict, decision_function et score_samples réservés aux données nouvelles, jamais au jeu d'apprentissage.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.neighbors.LocalOutlierFactor.html — scikit-learn, LocalOutlierFactor : n_neighbors vaut 20, contamination 'auto', densité locale comparée à celle des voisines, −1 pour une anomalie.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.IsolationForest.html — scikit-learn, IsolationForest : isolement par coupes aléatoires, predict renvoie −1 pour une observation jugée anormale, contamination 'auto'.
