---
id: nsup-benchmark
titre: "Comment comparer honnêtement une détection supervisée et une non supervisée sur des bots nouveaux ?"
niveau: 4
tags: [benchmark, entretien]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend un protocole : un même jeu d'évaluation que personne n'a vu, les mêmes mesures pour
toutes les méthodes, et le coût de la revue humaine compté comme une mesure. Il vérifie que tu
repères le biais classique, juger une méthode sur des exemples tirés de sa propre découverte.
Conclure « le non supervisé gagne » sur un seul chiffre est la réponse qui inquiète.

## Réponse en 30 secondes

On coupe dans le temps : on découvre et on étiquette sur les premiers jours, on juge toutes les
méthodes sur les jours suivants, qui n'ont servi ni à apprendre ni à régler. On compte pour chacune les bots de
chaque famille nouvelle attrapés, les humains signalés à tort et le nombre de sessions à
examiner. Sur Bot Hunter, découvrir du lundi au mercredi et juger du jeudi au dimanche donne une
image nette : la forêt de la semaine 1 rate tout le nouveau, la forêt réentraînée et DBSCAN
attrapent les furtifs, un détecteur de nouveauté attrape 51 bots lents sur 70. Aucune ne fait
tout : elles se complètent.

## Comprendre

L'épisode [[m2b-non-supervise]] compare déjà la forêt et DBSCAN, mais son banc d'essai a une
faiblesse qu'il signale lui-même. Les 23 furtifs « juges » ont été tirés du groupe trouvé par
DBSCAN, donc DBSCAN les contient forcément : son 23 sur 23 est acquis par construction. Une
méthode ne peut pas être jugée sur des exemples choisis par elle.

Le protocole honnête coupe dans le temps, comme la production. Les 3000 sessions de la semaine 2
du jeu Bot Hunter sont séparées en deux fenêtres. Du lundi 9 au mercredi 11 novembre, 1296
sessions servent à découvrir et à étiqueter. Du jeudi 12 au dimanche 15, 1704 sessions servent à
juger : 23 bots furtifs, ces copies d'une session humaine, 70 bots lents, des scripts ralentis, et
1602 humains. Aucune méthode ne s'entraîne ni ne se règle sur elles.

Ce dernier point se vérifie, parce qu'un réglage peut fuir autant qu'une étiquette. Le rayon de
DBSCAN, `eps=0.15`, vient de l'épisode, qui l'a lu sur la semaine entière, jours de jugement
compris. Refait sur lundi-mercredi seul, le même calcul, la distance de chaque session à sa
dixième voisine, donne 22 distances d'au plus 0,079 puis un saut à 0,238 : le rayon 0,15 se
choisit sans rien regarder de la seconde fenêtre.

```diagram
type: blocks
caption: On découvre, on étiquette et on règle sur la première fenêtre ; on juge toutes les méthodes sur la seconde, qui n'a servi ni à apprendre ni à régler.
nodes:
  - {id: s1, label: semaine 1, sub: "étiquetée, 3000 sessions", at: [1, 1], style: store}
  - {id: lm, label: lundi-mercredi, sub: "1296 sessions", at: [1, 2], style: ext}
  - {id: db, label: DBSCAN puis revue, sub: "22 furtifs étiquetés", at: [2, 2]}
  - {id: m, label: quatre méthodes, sub: "forêts, DBSCAN, LOF", at: [2, 1], style: accent}
  - {id: jd, label: jeudi-dimanche, sub: "1704 sessions, rien de réglé", at: [3, 1], style: ext}
edges:
  - s1 -> m
  - lm -> db
  - db -> m
  - m -> jd: même jugement pour toutes
```

Sur la première fenêtre, DBSCAN, réglé pour trouver les zones très denses, isole un groupe de 22
sessions ; la revue les confirme, ce sont des furtifs. Quatre méthodes sont ensuite jugées sur la
seconde fenêtre. La forêt de la semaine 1 n'attrape aucun furtif ni aucun bot lent. La même forêt,
réentraînée avec les 22 furtifs étiquetés, attrape 22 furtifs sur 23 sans signaler d'humain.
DBSCAN, relancé sur la seconde fenêtre, isole les 23 furtifs ; cette fois, ce chiffre est jugé
contre la vérité sur des sessions qu'il n'a pas choisies. Enfin, un détecteur de nouveauté, LOF
appris sur la semaine 1, attrape 51 bots lents sur 70, et signale 34 humains.

La dernière colonne du tableau compte les sessions signalées, c'est-à-dire la charge de la revue
humaine : 13 pour la forêt d'origine, 31 pour la forêt réentraînée, 23 pour DBSCAN, 85 pour la
nouveauté. C'est une mesure à part entière. Une méthode qui attrape un bot de plus au prix de
cinquante sessions de plus à examiner n'est pas forcément meilleure ; cela dépend de ce que coûte
une heure de modération face à un bot qui passe.

Les mesures, elles, sont les mêmes pour tous : la part de chaque famille nouvelle attrapée, ce
qu'on appelle le rappel, et le nombre d'humains signalés à tort. On les donne par famille, parce
qu'un total mélangerait 23 furtifs et 70 bots lents et cacherait qu'une méthode rate une famille
entière. Ce tableau ne désigne pas un gagnant. Il dit que la forêt réentraînée et DBSCAN couvrent
les furtifs, que la nouveauté couvre la majorité des bots lents, et qu'aucune ne couvre tout. En
production, on garde donc plusieurs signaux, et chaque découverte non supervisée finit par
nourrir le modèle supervisé, voir [[nsup-labellisation]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank. Prédis quelle méthode attrapera des bots lents,
et combien d'humains elle signalera.

```python
# Banc d'essai honnête : découvrir du lundi au mercredi, juger du jeudi au dimanche.
import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN
from sklearn.ensemble import RandomForestClassifier
from sklearn.neighbors import LocalOutlierFactor, NearestNeighbors
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
CINQ = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
jour = s2["debut"].str[:10]
lun_mer, jeu_dim = s2[jour <= "2026-11-11"], s2[jour >= "2026-11-12"]

def foret(app):
    f = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0)
    return f.fit(app[CINQ], app["est_bot"])

def dense(df):
    Z = StandardScaler().fit_transform(df[CINQ])
    return DBSCAN(eps=0.15, min_samples=10).fit_predict(Z) != -1  # tout groupe dense, pas le bruit

Zlm = StandardScaler().fit_transform(lun_mer[CINQ])  # régler eps sur lun-mer seul
d10 = np.sort(NearestNeighbors(n_neighbors=10).fit(Zlm).kneighbors(Zlm)[0][:, 9])
print("lun-mer, distance au 10e voisin, 21e à 24e plus petites :", d10[20:24].round(3))
trouves = lun_mer[dense(lun_mer)]           # groupe dense de lun-mer, examiné puis étiqueté bot
print(f"lun-mer : groupe dense de {len(trouves)} sessions, profils {trouves['profil'].unique().tolist()}")
ref = StandardScaler().fit(s1[CINQ])
lof = LocalOutlierFactor(novelty=True).fit(ref.transform(s1[CINQ]))
methodes = {
    "forêt semaine 1": foret(s1).predict(jeu_dim[CINQ]) == 1,
    "forêt + furtifs lun-mer": foret(pd.concat([s1, trouves.assign(est_bot=1)])).predict(jeu_dim[CINQ]) == 1,
    "DBSCAN relancé jeu-dim": dense(jeu_dim),
    "LOF nouveauté / sem. 1": lof.predict(ref.transform(jeu_dim[CINQ])) == -1}

p = jeu_dim["profil"]
humain = ~p.str.startswith("bot_")
print(f"{'jugé sur jeu-dim':24s} {'furtifs':>8s} {'lents':>7s} {'humains':>9s} {'signalées':>10s}")
for nom, v in methodes.items():
    print(f"{nom:24s} {v[p == 'bot_furtif'].sum():4d}/{(p == 'bot_furtif').sum()}"
          f" {v[p == 'bot_lent'].sum():3d}/{(p == 'bot_lent').sum()}"
          f" {v[humain].sum():4d}/{humain.sum()} {v.sum():8d}")
```

```bash
lab/mlops/py.sh nsup-benchmark.py
```

```console
lun-mer, distance au 10e voisin, 21e à 24e plus petites : [0.058 0.079 0.238 0.249]
lun-mer : groupe dense de 22 sessions, profils ['bot_furtif']
jugé sur jeu-dim          furtifs   lents   humains  signalées
forêt semaine 1             0/23   0/70    4/1602       13
forêt + furtifs lun-mer    22/23   0/70    0/1602       31
DBSCAN relancé jeu-dim     23/23   0/70    0/1602       23
LOF nouveauté / sem. 1      0/23  51/70   34/1602       85
```

La colonne `profil`, la vérité du générateur, tient le rôle de la revue des 22 sessions et sert
à compter ; aucune méthode ne la voit. Les sessions signalées par les forêts comprennent les 9 bots
rapides de la fenêtre, déjà connus en semaine 1. La fonction `dense` garde toute session qui
n'est pas du bruit, étiqueté −1 par DBSCAN ; tester `== 0` donnerait ici la même sortie, parce que
chaque fenêtre ne contient qu'un groupe, mais raterait un deuxième groupe dense le jour où il
apparaît.

## Idée reçue

« DBSCAN fait 23 sur 23, le non supervisé est donc meilleur. » Ce chiffre ne vaut que parce qu'il
est mesuré sur une fenêtre indépendante, et il ne concerne qu'une famille : DBSCAN n'attrape aucun
des 70 bots lents. Il exige aussi une revue humaine à chaque relance, puisque son groupe n'a pas
de nom.

## Relances probables

- **Pourquoi couper dans le temps plutôt qu'au hasard ?** Parce que la production juge toujours
  le futur avec le passé ; une coupe au hasard mettrait des sessions du même jour et du même
  bot des deux côtés, ce qui peut flatter le score.
- **Comment comparer des méthodes qui signalent des nombres de sessions différents ?** On fixe un
  budget de revue, par exemple 50 sessions par jour, et on compare les bots attrapés à budget
  égal, ou on trace le rappel en fonction du nombre de sessions signalées.
- **Que faire des 19 bots lents que rien n'attrape ?** Chercher la mesure qui les trahit : leur
  rythme trop régulier, que la préparation des données transforme en colonne.

## Ce qui distingue une réponse senior

Le senior nomme le biais de sélection avant le chiffre : un score calculé sur des exemples choisis
par la méthode jugée ne mesure rien, et le banc d'essai de l'épisode le reconnaît pour DBSCAN. Il
ajoute le coût humain comme une colonne, pas comme une note de bas de page. Il sait enfin que les
méthodes n'ont pas le même cycle de vie : la forêt réentraînée juge chaque session en direct, alors
que DBSCAN et la nouveauté produisent des files de revue hebdomadaires qui alimentent le prochain
réentraînement.

## Sources

- #link https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-of-time-series-data — scikit-learn, guide « Cross-validation », section « Cross validation of time series data » : une coupe au hasard laisse des observations voisines dans le temps des deux côtés et fausse l'estimation, d'où l'évaluation sur des observations « futures », que fait TimeSeriesSplit.
- #link https://scikit-learn.org/stable/modules/outlier_detection.html#novelty-detection-with-local-outlier-factor — scikit-learn, guide « Novelty and Outlier Detection », « Novelty detection with Local Outlier Factor » : apprendre sur une référence, juger seulement des données nouvelles.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.cluster.DBSCAN.html — scikit-learn, DBSCAN : groupes de zones denses et bruit étiqueté −1 ; la classe n'offre que fit et fit_predict, pas de predict pour juger une observation nouvelle.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls », section « Data leakage » : une information qui ne serait pas disponible au moment de prédire donne des estimations trop optimistes.
