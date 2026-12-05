---
id: usine-surveiller
titre: "Que surveilles-tu sur un modèle en production quand les vraies étiquettes arrivent en retard ?"
niveau: 3
tags: [surveillance, alerte, derive]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut que tu ranges les signaux selon le moment où ils arrivent : ceux que le service calcule
seul, tout de suite, et ceux qui attendent les vraies réponses. Il attend la limite des premiers,
qui peuvent rester muets pendant que le modèle rate, et des alertes écrites avant de regarder. La
réponse qui inquiète surveille la latence et les erreurs HTTP, et s'arrête là.

## Réponse en 30 secondes

Je surveille deux familles de signaux. Les signaux immédiats se calculent sans étiquette : erreurs
et latence du service, répartition des entrées par un PSI, part de sessions classées bot. Les
signaux retardés attendent les étiquettes de la modération : rappel, précision, et écart entre part
classée et part réellement bot. Sur Bot Hunter, le modèle déployé garde une part classée bot entre
3,7 et 5,0 % chaque jour de la semaine 2, comme en semaine 1, alors que son rappel tombe entre 56 et
77 %. Seul le signal retardé voit la panne, donc l'arrivée des étiquettes fait partie du système.

## Comprendre

Le service de Bot Hunter reçoit des sessions et répond « bot » ou « humain ». Les vraies réponses
arrivent plus tard : l'équipe de modération examine les signalements, confirme ou infirme, et ses
étiquettes reviennent quelques jours après. Entre-temps, le service ne sait pas s'il a raison. Il
ne peut calculer que ce qui ne demande pas d'étiquette.

Le labo compare deux forêts entraînées sur la semaine 1. Le modèle A lit les cinq mesures brutes
d'une session ; le modèle B, celui de l'épisode [[m5-usine]], y ajoute `regularite`, le rapport
entre l'écart-type et la moyenne des intervalles entre requêtes. En semaine 1, tous deux classent
4,0 % des sessions parmi les bots. En semaine 2, le modèle A tombe entre 0,2 % et 1,2 % par jour :
sa sortie s'effondre, et un service qui suit cette part le voit dès le premier jour. Le modèle B
reste entre 3,7 % et 5,0 % : rien ne bouge. Les étiquettes révèlent ensuite que le rappel de B, la
part des vrais bots qu'il attrape, oscille entre 56,2 % et 76,9 % selon les jours, à cause de bots
furtifs qui imitent des humains.

La dérive de la sortie du modèle, c'est-à-dire de la part de décisions « bot », est donc un bon
signal immédiat quand elle bouge, mais son silence ne prouve rien. Le modèle B continue de bien
traiter ce qu'il connaît, et ses erreurs nouvelles se noient dans le volume. Les signaux d'entrée
ne valent pas mieux ici : le PSI de la linéarité de la souris crie, mais pour des humains sur écran
tactile que le modèle traite bien, comme le montre [[usine-derive-donnees-ou-concept]].

```diagram
type: sequence
caption: Le service ne voit que ses propres décisions ; la panne n'apparaît qu'au retour des étiquettes.
actors: [sessions, service, tableau de bord, modération]
steps:
  - sessions -> service: semaine 2, jour 1
  - service -> tableau de bord: part classée bot 4,2 %
  - note tableau de bord: dans l'intervalle, aucune alerte
  - == quelques jours plus tard ==
  - modération -> tableau de bord: étiquettes du jour 1
  - tableau de bord => tableau de bord: rappel 70,8 % < 80 %, alerte
```

Sculley et ses coauteurs proposent un signal qui relie les deux familles, le biais de prédiction :
dans un système qui marche, la répartition des réponses prédites devrait être égale à celle des
réponses observées. Sur Bot Hunter, c'est l'écart entre la part classée bot et la part étiquetée
bot, 4,2 % contre 6,0 % le premier jour. Les règles de Google ajoutent deux principes : connaître
de combien la performance baisse quand le modèle vieillit d'un jour, d'une semaine ou d'un
trimestre, et se méfier des échecs silencieux, plus fréquents en machine learning qu'ailleurs.

Chaque signal reçoit enfin une alerte, une règle écrite avant la mise en service, avec un seuil et
une personne prévenue. Écrite avant, parce qu'un seuil choisi après avoir vu les données finit par
dire ce qu'on voulait voir. Dans le labo, l'alerte sur la part classée bot, hors de 2 % à 6 %, ne
sonne jamais en semaine 2 ; celle sur le rappel du jour, sous 80 %, sonne les sept jours.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-surveiller.py`. Prédis lequel des
deux modèles trahit sa panne dans la colonne immédiate.

```python
# Ce que le service voit le jour même (part classée bot) et ce qui arrive plus tard (rappel).
import pandas as pd
from sklearn.ensemble import RandomForestClassifier

BRUTES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
          "linearite_souris", "nb_requetes"]
def charge(semaine):
    d = pd.read_csv(f"content/mlops/donnees/semaine{semaine}.csv")
    d["regularite"] = (d.intervalle_ecart_type_ms / d.intervalle_moyen_ms).round(3)
    return d
s1, s2 = charge(1), charge(2)
for nom, cols in (("A", BRUTES), ("B", BRUTES + ["regularite"])):   # B = A + regularite
    m = RandomForestClassifier(200, min_samples_leaf=3, random_state=0).fit(s1[cols], s1.est_bot)
    s1[nom], s2[nom] = m.predict(s1[cols]), m.predict(s2[cols])

print("            classée bot, tout de suite    rappel, quand les étiquettes arrivent")
print("            modèle A   modèle B           modèle A   modèle B")
print(f"semaine 1    {s1.A.mean():6.1%}     {s1.B.mean():6.1%}")
for jour, d in s2.groupby(s2.debut.str[:10]):
    bots = d[d.est_bot == 1]
    print(f"{jour}   {d.A.mean():6.1%}     {d.B.mean():6.1%}"
          f"             {bots.A.mean():6.1%}     {bots.B.mean():6.1%}")
```

```bash
lab/mlops/py.sh usine-surveiller.py
```

```console
            classée bot, tout de suite    rappel, quand les étiquettes arrivent
            modèle A   modèle B           modèle A   modèle B
semaine 1      4.0%       4.0%
2026-11-09     0.5%       4.2%               4.2%      70.8%
2026-11-10     1.0%       4.9%              11.1%      74.1%
2026-11-11     0.2%       3.7%               3.7%      59.3%
2026-11-12     1.2%       4.2%              23.8%      76.2%
2026-11-13     1.2%       4.3%              12.5%      75.0%
2026-11-14     0.5%       5.0%               3.8%      76.9%
2026-11-15     0.2%       3.9%               0.0%      56.2%
```

Le modèle A se trahit tout de suite et rate presque tous les bots. Le modèle B reste calme dans la
colonne immédiate et rate pourtant près d'un bot sur trois, ce que seule la colonne retardée
montre.

## Idée reçue

« Si la part de prédictions positives est stable, le modèle va bien. » Le modèle B garde une part
classée bot stable toute la semaine 2 et rate pourtant les 45 bots furtifs. Une part stable dit
seulement que le modèle se comporte comme avant sur l'ensemble du trafic, pas qu'il voit les cas
nouveaux.

## Relances probables

- **Comment réduire le délai des étiquettes ?** En demandant à la modération un petit échantillon
  quotidien étiqueté vite, plutôt que tout le trafic en retard. Le rappel calculé sur cet échantillon
  est plus bruité, mais il arrive à temps.
- **Que fait l'alerte qui sonne pour rien, celle des tactiles ?** Elle ouvre une enquête, pas un
  réentraînement ; on recale ensuite sa référence. Le plan de l'épisode [[m5-usine]] l'écrit ainsi.
- **Et les signaux d'infrastructure ?** Latence, erreurs et redémarrages restent indispensables, et
  Kubernetes les traite avec ses sondes, voir [[pod-probes]]. Ils disent que le service répond, pas
  qu'il répond juste.

## Sources

- #link https://papers.nips.cc/paper_files/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html — Sculley et al., « Hidden Technical Debt in Machine Learning Systems », NIPS 2015, section 7, « Monitoring and Testing » : le biais de prédiction, répartition des réponses prédites égale à celle des réponses observées dans un système qui marche, utile pour alerter quand le monde change.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_8_know_the_freshness_requirements_of_your_system — Google, « Rules of Machine Learning », règle 8 : savoir de combien la performance baisse avec un modèle vieux d'un jour, d'une semaine, d'un trimestre.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_10_watch_for_silent_failures — Google, « Rules of Machine Learning », règle 10 : les échecs silencieux, plus fréquents dans les systèmes de machine learning que dans les autres.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.metrics.recall_score.html — scikit-learn, `recall_score` : le rappel, part des vrais positifs parmi les positifs réels, la mesure qui attend les étiquettes.
