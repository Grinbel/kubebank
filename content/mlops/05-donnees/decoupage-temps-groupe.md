---
id: data-decoupage-temps-groupe
titre: "Quand faut-il découper par le temps ou par groupe plutôt qu'au hasard ?"
niveau: 3
tags: [decoupage, fuite]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un découpage au hasard suppose des lignes indépendantes et une
production qui ressemble au passé. Il attend les deux cas où c'est faux, le temps et les
groupes, avec les outils correspondants, `TimeSeriesSplit` et `GroupKFold`. Répondre que la
validation croisée stratifiée suffit toujours inquiète.

## Réponse en 30 secondes

Je découpe par le temps dès que le modèle prédira le futur à partir du passé, ce qui est le cas
de presque tout modèle en production. Le découpage au hasard mélange des sessions de lundi et de
dimanche des deux côtés, et cache donc tout changement dans le temps. Sur mon détecteur de bots,
les deux semaines découpées au hasard donnent un F1 de 0,935 ; découpées dans l'ordre du temps,
le pli qui commence la semaine 2 tombe à 0,113. Je découpe par groupe quand plusieurs lignes
viennent du même utilisateur ou de la même machine, pour juger le modèle sur des groupes qu'il
n'a jamais vus : c'est `GroupKFold`.

## Comprendre

La validation croisée classique découpe le jeu en parts tirées au hasard, apprend sur toutes
sauf une, et juge sur celle-ci. La documentation de scikit-learn rappelle ce qu'elle suppose :
des lignes indépendantes et tirées de la même distribution. Autrement dit, chaque ligne ne dit
rien des autres, et la production ressemble à une part tirée au hasard dans le passé.

Dans Bot Hunter, ni l'un ni l'autre n'est vrai. Le script met les deux semaines bout à bout,
6 000 sessions triées par heure de début, et compare deux découpages avec la même forêt
aléatoire. Au hasard, le F1 moyen vaut 0,935, et les cinq plis vont de 0,895 à 0,950 : rien
n'alerte. Dans l'ordre du temps, avec `TimeSeriesSplit`, chaque pli apprend sur tout ce qui
précède et juge sur la tranche suivante. Le pli 3 apprend sur la semaine 1 entière et juge sur
le début de la semaine 2 : F1 0,113. Le découpage au hasard avait mis des bots lents de la
semaine 2 dans chaque part d'apprentissage, donc il apprenait ce que la production ne lui
aurait jamais montré à l'avance.

```diagram
type: blocks
caption: Dans l'ordre du temps, le pli 3 apprend sur la semaine 1 et juge les premiers jours de la semaine 2 ; c'est lui qui révèle le changement.
nodes:
  - {id: p1, label: pli 1, sub: "apprend 1000, F1 0,921", at: [1, 1], style: muted}
  - {id: p2, label: pli 2, sub: "apprend 2000, F1 0,976", at: [2, 1], style: muted}
  - {id: p3, label: pli 3, sub: "juge le 9-11 nov., F1 0,113", at: [3, 1], style: accent}
  - {id: p4, label: pli 4, sub: "apprend 4000, F1 0,902", at: [4, 1], style: muted}
  - {id: s1, label: semaine 1, sub: "2-8 nov., bots rapides", at: [2, 2], style: store}
  - {id: s2, label: semaine 2, sub: "9-15 nov., bots lents", at: [3, 2], style: store}
edges:
  - p1 -> p2
  - p2 -> p3
  - p3 -> p4
  - s1 -> s2
```

La même comparaison avec la colonne `session_id`, le numéro de session, est encore plus
parlante. Au hasard, elle fait monter le F1 à 0,950 ; dans le temps, les deux premiers plis
font 1,000 et le pli 3 tombe à 0,000. Le numéro portait l'étiquette en semaine 1 seulement,
voir [[data-identifiant]], et seul le découpage temporel le montre.

`TimeSeriesSplit` découpe dans l'ordre : chaque jeu d'apprentissage contient le précédent, et
le test vient toujours après. Les données doivent être triées par temps avant de les lui
passer, car il découpe selon l'ordre des lignes, en paquets du même nombre de lignes : ici
1 000 sessions, et non des journées entières. Sa documentation prévient que les plis ne se
comparent bien que si les observations sont régulièrement espacées dans le temps. Le parcours de ce site fait la version la plus
simple du même découpage : apprendre sur la semaine 1, juger sur la semaine 2.

Le second cas est celui des groupes. Quand un même utilisateur a cent sessions, un découpage au
hasard en met dans l'apprentissage et dans le test. Un modèle assez souple apprend alors à
reconnaître cet utilisateur, pas le comportement, et le score de validation mesure une
reconnaissance qui n'existera pas pour un nouvel utilisateur. `GroupKFold` reçoit une colonne
de groupes et garantit, selon la documentation, que le même groupe n'est jamais à la fois dans
l'apprentissage et dans le test. Bot Hunter n'a pas de colonne utilisateur, donc ce cas ne se
mesure pas ici ; il se reconnaît au moment de collecter, en se demandant ce qui revient d'une
ligne à l'autre.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sous le nom `data_decoupage.py`. Avant de le lancer,
prédis le F1 du pli 3 dans l'ordre du temps, avec puis sans le numéro de session. Le script
prend une dizaine de secondes.

```python
# data_decoupage.py : les deux semaines bout à bout, découpées au hasard puis dans l'ordre du temps.
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, TimeSeriesSplit, cross_val_score

d = pd.concat([pd.read_csv(f"content/mlops/donnees/semaine{i}.csv") for i in (1, 2)])
d = d.sort_values("debut").reset_index(drop=True)  # dans l'ordre d'arrivée des sessions
cinq = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)

for nom, plis in (("au hasard", StratifiedKFold(5, shuffle=True, random_state=0)),
                  ("dans le temps", TimeSeriesSplit(5))):
    for colonnes in (cinq, cinq + ["session_id"]):
        f1 = cross_val_score(foret, d[colonnes], d["est_bot"], cv=plis, scoring="f1")
        print(f"{nom:14s} {len(colonnes)} colonnes  F1 moyen {f1.mean():.3f}   "
              f"plis : {' '.join(f'{v:.3f}' for v in f1)}")

for i, (app, test) in enumerate(TimeSeriesSplit(5).split(d), 1):
    print(f"pli {i} : apprend sur {len(app):4d} sessions jusqu'au {d.debut[app[-1]][:10]}, "
          f"teste {len(test)} sessions du {d.debut[test[0]][:10]} au {d.debut[test[-1]][:10]}")
```

```bash
lab/mlops/py.sh data_decoupage.py
```

- `py.sh` : lance le script avec Python dans le conteneur jetable du labo, le dépôt monté sous `/labo`.

```console
au hasard      5 colonnes  F1 moyen 0.935   plis : 0.940 0.950 0.950 0.895 0.939
au hasard      6 colonnes  F1 moyen 0.950   plis : 0.948 0.967 0.958 0.922 0.957
dans le temps  5 colonnes  F1 moyen 0.767   plis : 0.921 0.976 0.113 0.902 0.923
dans le temps  6 colonnes  F1 moyen 0.760   plis : 1.000 1.000 0.000 0.893 0.908
pli 1 : apprend sur 1000 sessions jusqu'au 2026-11-04, teste 1000 sessions du 2026-11-04 au 2026-11-06
pli 2 : apprend sur 2000 sessions jusqu'au 2026-11-06, teste 1000 sessions du 2026-11-06 au 2026-11-08
pli 3 : apprend sur 3000 sessions jusqu'au 2026-11-08, teste 1000 sessions du 2026-11-09 au 2026-11-11
pli 4 : apprend sur 4000 sessions jusqu'au 2026-11-11, teste 1000 sessions du 2026-11-11 au 2026-11-13
pli 5 : apprend sur 5000 sessions jusqu'au 2026-11-13, teste 1000 sessions du 2026-11-13 au 2026-11-15
```

Les plis 4 et 5 remontent à 0,902 et 0,923, parce que leur apprentissage contient déjà des
jours de la semaine 2 et donc des bots lents. C'est l'effet d'un réentraînement, le sujet de
l'épisode [[m5-usine]].

## Idée reçue

« La validation croisée stratifiée est toujours la plus honnête. » La stratification garde la
même part de bots dans chaque pli, ce qui est utile, mais elle tire toujours les plis au hasard.
Sur des données qui changent dans le temps, elle reste optimiste : 0,935 ici, contre 0,113 sur
le premier pli qui regarde vraiment vers l'avenir.

## Relances probables

- **Pourquoi ne pas prendre seulement le dernier pli temporel ?** Un seul découpage dépend
  beaucoup de la période choisie. Plusieurs plis temporels montrent si le score varie d'une
  période à l'autre, ce qui est déjà une information sur la stabilité du modèle.
- **Comment combiner temps et groupes ?** On découpe d'abord par le temps, puis on retire du
  test les groupes déjà vus à l'apprentissage, ou on accepte de les garder si la production les
  reverra aussi.
- **Que faire quand le pli temporel s'effondre ?** Chercher ce qui a changé, puis réparer par
  une colonne qui décrit le comportement, voir [[data-feature-engineering]], ou par un
  réentraînement régulier.

## Sources

- #link https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-of-time-series-data — scikit-learn, « Cross-validation », section sur les séries temporelles : KFold et ShuffleSplit supposent des lignes indépendantes et identiquement distribuées, ce qui donne de mauvaises estimations sur des données temporelles ; il faut juger sur des observations futures.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#time-series-split — scikit-learn, même page, « Time Series Split » : chaque jeu d'apprentissage contient les précédents, et le test vient après.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#group-k-fold — scikit-learn, même page, « Group k-fold » : le même groupe n'est jamais représenté à la fois dans l'apprentissage et dans le test.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.TimeSeriesSplit.html — scikit-learn, TimeSeriesSplit : découpe des données ordonnées dans le temps, pour ne jamais apprendre sur le futur et juger sur le passé ; des métriques comparables d'un pli à l'autre demandent des observations régulièrement espacées.
