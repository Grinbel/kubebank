---
id: usine-reentrainer
titre: "Quand et comment réentraîner un modèle, et comment revenir en arrière ?"
niveau: 3
tags: [reentrainement, cycle-de-vie, promotion]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut un processus, pas un réflexe : un déclencheur, une fenêtre de données, une comparaison
hors ligne sur des jours qu'aucun modèle n'a vus, une règle de promotion écrite d'avance, et un
retour arrière prêt. La réponse qui inquiète remplace le modèle dès que le nouveau « a l'air
meilleur », ou change la règle quand elle dit non.

## Réponse en 30 secondes

On réentraîne sur un déclencheur, une alerte sur le rappel ou un calendrier fixe, avec une fenêtre
de données récentes et étiquetées. On compare le candidat au modèle en place sur des jours
qu'aucun des deux n'a vus, et on applique une règle de promotion écrite avant la comparaison. Sur
Bot Hunter, le candidat attrape les 23 bots furtifs des quatre derniers jours, mais bloque 3
humains contre 2 : la règle stricte le refuse. On ne la réécrit pas après coup ; on signe une
dérogation. L'ancien artefact reste en place pour revenir en arrière.

## Comprendre

Le modèle de l'épisode [[m5-usine]], une forêt aléatoire entraînée sur la semaine 1 du jeu Bot
Hunter, rate les bots furtifs de la semaine 2. L'alerte sur le rappel du jour, sous 80 %, sonne
dès que les premières étiquettes de la modération reviennent. Le 12 novembre au matin, les
étiquettes des 9, 10 et 11 sont arrivées. Le candidat, c'est-à-dire le modèle réentraîné, apprend
sur la semaine 1 plus ces trois jours : c'est sa fenêtre de données.

On le compare ensuite au modèle en place sur les quatre jours suivants, du 12 au 15, qu'aucun des
deux n'a vus pendant son entraînement. C'est la seule comparaison honnête : juger le candidat sur
des jours qu'il a appris mesurerait sa mémoire. Le candidat fait passer le rappel de 69,9 % à
93,2 %, et le F1, la moyenne harmonique de la précision et du rappel, de 0,814 à 0,950. Il attrape
les 23 furtifs ; trois jours d'étiquettes ont suffi, parce que les furtifs rejouent tous la même
session humaine.

La règle de promotion avait été écrite dans le script avant de lancer la comparaison : un F1
strictement meilleur, et pas plus d'humains bloqués que le modèle en place. Le candidat bloque 3
sessions étiquetées humaines sur 1601, le modèle en place 2. La règle refuse, pour une seule
session. La tentation est de la réécrire : un budget d'au plus 1 % d'humains bloqués accepterait le
candidat, qui en bloque 0,2 %. Choisir ce budget maintenant, après avoir vu le refus, c'est choisir
la règle qui donne la réponse voulue, la faute même que la règle écrite d'avance devait empêcher.

```diagram
type: blocks
caption: Le candidat passe par une comparaison sur des jours neufs et une règle écrite avant ; l'ancien artefact reste prêt pour le retour arrière.
nodes:
  - {id: alerte, label: alerte du rappel, sub: "sous 80 % sur un jour", at: [1, 1], style: ext}
  - {id: fenetre, label: réentraînement, sub: "semaine 1 + 9 au 11", at: [2, 1]}
  - {id: juges, label: comparaison, sub: "12 au 15, jamais vus", at: [3, 1]}
  - {id: regle, label: règle écrite avant, sub: "refus : 3 bloqués contre 2", at: [3, 2], style: accent}
  - {id: derog, label: dérogation signée, sub: "chiffres et raisons", at: [2, 2]}
  - {id: prod, label: candidat promu, sub: "références d'alerte recalées", at: [2, 3]}
  - {id: ancien, label: ancien artefact, sub: "fiche et image gardées", at: [1, 3], style: store}
edges:
  - alerte -> fenetre
  - fenetre -> juges
  - juges -> regle
  - regle -> derog
  - derog -> prod
  - prod <-> ancien: retour arrière
```

La sortie correcte a deux temps. D'abord, la règle stricte était mal écrite : une comparaison au
chiffre près sur deux ou trois sessions mesure le bruit plus que le modèle. Ensuite, une règle mal
écrite ne se corrige pas en silence pour la décision en cours. La personne responsable signe une
dérogation écrite, avec les chiffres et ses raisons, et la nouvelle règle, un budget fixé d'avance,
ne vaut qu'à partir de la comparaison suivante. La décision reste traçable, et la règle reste une
règle.

La promotion remplace alors le modèle servi, et l'ancien artefact reste à côté avec sa fiche de
versions et son image. Revenir en arrière consiste à relancer l'API sur l'ancien fichier, sans
réentraîner. Un dernier geste suit chaque promotion : recaler les références des alertes. Dans le
labo, le candidat classe 6,4 % des sessions du 15 novembre parmi les bots, hors de l'intervalle de
2 % à 6 % calé sur l'ancien modèle, et cette alerte sonne pour rien tant qu'on ne la recale pas.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-promotion.py`. La règle est écrite
en tête, avant toute mesure. Prédis la décision.

```python
# Réentraîner sur les jours étiquetés, comparer sur des jours neufs, appliquer la règle écrite.
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score, recall_score

VARS = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes", "regularite"]
def charge(semaine):
    d = pd.read_csv(f"content/mlops/donnees/semaine{semaine}.csv")
    d["regularite"] = (d.intervalle_ecart_type_ms / d.intervalle_moyen_ms).round(3)
    return d
def foret(donnees):
    return RandomForestClassifier(200, min_samples_leaf=3, random_state=0).fit(donnees[VARS], donnees.est_bot)

# Règle de promotion, écrite AVANT de lancer la comparaison :
# F1 strictement meilleur, et pas plus d'humains bloqués que le modèle en place.
s1, s2 = charge(1), charge(2)
jour = s2.debut.str[:10]
etiquetes, juges = s2[jour <= "2026-11-11"], s2[jour >= "2026-11-12"]
modeles = {"en place": foret(s1), "candidat": foret(pd.concat([s1, etiquetes]))}

res = {}
for nom, m in modeles.items():
    p = m.predict(juges[VARS])
    bloques = int(p[juges.est_bot == 0].sum())
    res[nom] = (f1_score(juges.est_bot, p), bloques)
    print(f"{nom}  rappel {recall_score(juges.est_bot, p):.1%}  F1 {res[nom][0]:.3f}  "
          f"humains bloqués {bloques} sur {(juges.est_bot == 0).sum()}")
promu = res["candidat"][0] > res["en place"][0] and res["candidat"][1] <= res["en place"][1]
print("décision :", "promouvoir le candidat" if promu else "garder le modèle en place")
```

```bash
lab/mlops/py.sh usine-promotion.py
```

```console
en place  rappel 69.9%  F1 0.814  humains bloqués 2 sur 1601
candidat  rappel 93.2%  F1 0.950  humains bloqués 3 sur 1601
décision : garder le modèle en place
```

Ici, « humain » veut dire « étiqueté humain par la modération », qui rate quelques bots : une
raison de plus pour ne pas juger au chiffre près sur deux ou trois sessions.

## Idée reçue

« Si la règle refuse un modèle visiblement meilleur, il suffit de corriger la règle. » La corriger
maintenant, c'est choisir après coup la règle qui dit oui, et toute règle finit alors par confirmer
ce qu'on voulait. La correction passe par une dérogation écrite pour cette décision, et la nouvelle
règle ne vaut que pour la suivante.

## Relances probables

- **Calendrier fixe ou alerte ?** Les deux se combinent : un calendrier garantit que le modèle ne
  vieillit jamais au-delà d'un âge connu, une alerte rattrape une panne entre deux échéances. Le
  rythme se fixe en mesurant de combien la performance baisse en un jour, une semaine, un mois.
- **Quelle fenêtre de données garder ?** Assez récente pour contenir les nouveaux cas, assez large
  pour garder les anciens : ici la semaine 1 entière, plus les jours étiquetés depuis.
- **Comment déployer le candidat sans risque ?** Progressivement, sur une petite part du trafic,
  avant de basculer tout le service. Kubernetes le permet avec ses objets natifs, voir
  [[wl-strategies-deploiement]] ; le retour arrière d'un Deployment est dans [[wl-rollback]].

## Ce qui distingue une réponse senior

Un senior dit que la règle de promotion est un budget, écrit avant toute comparaison, qui tolère le
bruit : « F1 meilleur et au plus 1 % d'humains bloqués », pas « pas un humain de plus ». Il sait que
la dérogation existe pour la règle mal écrite, et qu'elle se signe, se date et s'archive. Il ajoute
que les seuils d'alerte appartiennent au modèle : à chaque promotion, il recale leurs références,
sans quoi l'alerte sur la part classée bot sonne pour rien, comme le 15 novembre dans le labo.

## Sources

- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_8_know_the_freshness_requirements_of_your_system — Google, « Rules of Machine Learning », règle 8 : connaître de combien la performance baisse quand le modèle vieillit, pour fixer les priorités de la surveillance et du réentraînement.
- #link https://research.google/pubs/the-ml-test-score-a-rubric-for-ml-production-readiness-and-technical-debt-reduction/ — Breck et al., « The ML Test Score », IEEE Big Data 2017 : tests Infra 4 (qualité validée avant de servir), Infra 6 (déploiement progressif) et Infra 7 (retour rapide et sûr à la version servie précédente, procédure à pratiquer).
- #link https://scikit-learn.org/stable/modules/generated/sklearn.metrics.f1_score.html — scikit-learn, `f1_score` : le F1, moyenne harmonique de la précision et du rappel.
