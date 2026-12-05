---
id: usine-derive-donnees-ou-concept
titre: "Dérive des données ou dérive de concept : quelle différence ?"
niveau: 2
tags: [derive, production]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut entendre la distinction entre « les entrées changent » et « le lien entre les entrées et la
bonne réponse change », avec la conséquence pratique : la première n'est pas toujours une panne, la
seconde en est une, et elle ne se voit pas dans les entrées. La réponse qui inquiète traite toute
dérive comme un signal de réentraînement.

## Réponse en 30 secondes

La dérive, c'est l'écart entre le monde que le modèle a appris et celui qu'il voit en production.
Dans la dérive des données, la répartition des entrées change, mais la bonne réponse pour une
session donnée reste la même. Dans la dérive de concept, au sens courant, à mesures égales, la bonne
réponse a changé. Sur Bot Hunter, les humains sur écran tactile passent de 14 % à 35 % du trafic :
dérive des données, sans effet, aucun n'est bloqué. Les 45 bots furtifs ont des mesures d'humain :
dérive de concept, aucun n'est attrapé.

## Comprendre

Compare la semaine 1 et la semaine 2 du jeu Bot Hunter, vues par la forêt aléatoire entraînée sur
la semaine 1. Deux choses ont changé. Une application mobile a fait passer les humains sur écran
tactile de 14 % à 35 % des sessions, et un doigt sur un écran trace des lignes presque droites :
la linéarité de la souris des tactiles vaut 0,99 en médiane, contre 0,45 pour les humains de bureau.
Par ailleurs, 45 bots furtifs sont apparus, qui rejouent une session humaine enregistrée : leur
linéarité médiane vaut 0,47, comme les humains de bureau.

Le modèle ne classe aucun des 1050 tactiles parmi les bots. Leurs entrées ont beaucoup bougé, mais
la bonne réponse pour une session tactile reste « humain », et le modèle la donne. Il ne classe
non plus aucun des 45 furtifs parmi les bots, et c'est une panne : pour des mesures qu'il a vues des
centaines de fois chez des humains, la bonne réponse est désormais « bot ». Le rappel, la part des
vrais bots que le modèle attrape, tombe à 69,1 % sur la semaine.

```diagram
type: blocks
caption: La dérive des données déplace les sessions sans changer la bonne réponse ; la dérive de concept change la bonne réponse pour des sessions que le modèle croit connaître.
nodes:
  - {id: monde, label: semaine 1 → semaine 2, sub: "ce qui change", at: [2, 1], style: ext}
  - {id: px, label: dérive des données, sub: "les entrées changent", at: [1, 2]}
  - {id: pyx, label: dérive de concept, sub: "la bonne réponse change", at: [3, 2], style: accent}
  - {id: tact, label: tactiles 14 % → 35 %, sub: "0 bloqué sur 1050", at: [1, 3], style: muted}
  - {id: furt, label: 45 bots furtifs, sub: "0 attrapé sur 45", at: [3, 3], style: muted}
edges:
  - monde -> px
  - monde -> pyx
  - px -> tact: inoffensive ici
  - pyx -> furt: panne silencieuse
```

La revue de Lu et ses coauteurs, publiée en 2018 dans IEEE TKDE, pose le vocabulaire avec des
probabilités. Une probabilité est ici la part des sessions qui ont une propriété. P(X) désigne la
répartition des entrées, P(y|X) la probabilité de chaque réponse sachant les entrées, et la revue
appelle dérive de concept tout changement de leur couple, P(X, y). Elle lui distingue trois sources.
Quand P(X) change seule, c'est la dérive virtuelle, qui ne déplace pas la frontière de décision :
c'est ce que l'usage courant appelle dérive des données, le cas des tactiles. Quand P(y|X) change,
c'est la dérive effective, qui déplace la frontière et fait baisser la performance : le cas des
furtifs. La troisième source est le mélange des deux, que la revue dit fréquent dans les applications
réelles, et la semaine 2 en est un exemple.

La conséquence pour la surveillance est directe. Une dérive des données se mesure sans étiquette,
puisqu'elle ne regarde que les entrées : le PSI de la linéarité vaut 0,237 entre les deux semaines,
le plus fort de toutes les colonnes, pour une dérive inoffensive. Une dérive de concept ne laisse
aucune trace dans les entrées quand les nouveaux cas ressemblent aux anciens ; seules les vraies
étiquettes, qui arrivent en retard, la révèlent. Mesurer les entrées ne suffit donc pas, et une
alerte sur les entrées ne justifie pas à elle seule un réentraînement.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-deux-derives.py`. Prédis, pour les
tactiles puis pour les furtifs, combien de sessions le modèle classe bot.

```python
# Deux changements entre les semaines : lequel fait rater des bots au modèle ?
import pandas as pd
from sklearn.ensemble import RandomForestClassifier

VARS = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes", "regularite"]
def charge(semaine):
    d = pd.read_csv(f"content/mlops/donnees/semaine{semaine}.csv")
    d["regularite"] = (d.intervalle_ecart_type_ms / d.intervalle_moyen_ms).round(3)
    return d
s1, s2 = charge(1), charge(2)
foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=0).fit(s1[VARS], s1.est_bot)
s2["predit"] = foret.predict(s2[VARS])

print("profil         part s1  part s2   linéarité médiane s2   classées bot en s2")
for profil in ("bureau", "tactile", "bot_lent", "bot_furtif"):
    d = s2[s2.profil == profil]
    print(f"{profil:13s} {100 * (s1.profil == profil).mean():6.1f} % {100 * len(d) / len(s2):6.1f} %"
          f"   {d.linearite_souris.median():20.2f}   {d.predit.sum():5d} sur {len(d)}")
bots = s2[s2.est_bot == 1]
print(f"rappel semaine 2 : {bots.predit.mean():.1%} ({bots.predit.sum()} bots attrapés sur {len(bots)})")
```

```bash
lab/mlops/py.sh usine-deux-derives.py
```

```console
profil         part s1  part s2   linéarité médiane s2   classées bot en s2
bureau          72.0 %   51.0 %                   0.45       0 sur 1530
tactile         14.0 %   35.0 %                   0.99       0 sur 1050
bot_lent         0.0 %    4.0 %                   0.91     114 sur 120
bot_furtif       0.0 %    1.5 %                   0.47       0 sur 45
rappel semaine 2 : 69.1% (125 bots attrapés sur 181)
```

La colonne `profil` est la vérité du générateur du jeu, que la production ne connaît pas. Les bots
ralentis, absents de la semaine 1, sont attrapés à 114 sur 120 : leur rythme d'horloge les place
dans une région où le modèle dit déjà « bot ». Les furtifs, eux, tombent au milieu des humains.

## Idée reçue

« Si les distributions d'entrée n'ont pas bougé, le modèle va bien. » Les 45 furtifs pèsent 1,5 %
du trafic et ont des mesures d'humain : ils ne déplacent aucune distribution, et le modèle les rate
tous. À l'inverse, la plus forte dérive des entrées, celle des tactiles, ne coûte rien.

## Relances probables

- **Comment sais-tu laquelle des deux tu as ?** Sans étiquettes, tu ne vois que la dérive des
  entrées. Avec des étiquettes fraîches, tu compares le rappel et la précision par tranche ou par
  jour : une performance qui baisse signe une dérive de concept. Voir [[usine-surveiller]].
- **Une dérive des données peut-elle quand même nuire ?** Oui, si les entrées partent vers une
  région que le modèle n'a jamais vue, où sa frontière est mal placée. Ici, les tactiles tombent
  dans une région bien apprise, d'où l'absence d'effet.
- **Comment répare-t-on une dérive de concept ?** Avec de nouvelles étiquettes et un réentraînement :
  trois jours de semaine 2 étiquetés suffisent au labo pour attraper les furtifs. Voir
  [[usine-reentrainer]].

## Sources

- #link https://arxiv.org/abs/2004.05785 — Lu, Liu, Dong, Gu, Gama, Zhang, « Learning under Concept Drift: A Review », IEEE TKDE (DOI 10.1109/TKDE.2018.2876857), section 2.1 : la dérive de concept est tout changement de la répartition conjointe P(X, y) ; source I, P(X) change seule, dérive virtuelle, sans effet sur la frontière de décision ; source II, P(y|X) change (« actual drift »), la frontière bouge et la performance baisse ; source III, les deux à la fois, fréquente en pratique.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#training-serving_skew — Google, « Rules of Machine Learning », section « Training-Serving Skew » : un changement des données entre l'entraînement et le service est une cause de l'écart de performance.
