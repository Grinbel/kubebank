---
id: ind-distribution
titre: "Pourquoi décrire une colonne par sa distribution plutôt que par sa moyenne ?"
niveau: 1
tags: [statistiques, distribution, moyenne]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut voir si tu regardes tes données avant de les donner à un modèle, et si tu sais qu'un
seul nombre ne résume pas une colonne. La réponse qui inquiète compare deux moyennes et en
tire une règle, sans avoir jamais tracé un histogramme.

## Réponse en 30 secondes

La moyenne dit autour de quelle valeur une colonne se situe, mais pas comment ses valeurs
se répartissent, et une poignée de valeurs extrêmes suffit à la tirer. La distribution, que
dessine un histogramme, montre où les valeurs s'entassent et jusqu'où elles s'étalent. Pour
un détecteur, c'est elle qui compte : deux classes se séparent si leurs distributions ne se
chevauchent pas, quelles que soient leurs moyennes. En semaine 2 de Bot Hunter, les bots ont
une vitesse de clic moyenne plus haute que les humains, 13,7 contre 10,3, alors que 62 %
d'entre eux cliquent entre 5 et 10 fois par minute, en plein dans la masse des humains.

## Comprendre

Pars de la vitesse de clic, en clics par minute, sur les deux semaines de Bot Hunter. Le
script de la section suivante calcule trois résumés pour chaque classe, puis la part de
chaque classe dans six tranches de vitesse. Trois mots d'abord, posés avec le code qui les
calcule.

La moyenne est la somme des valeurs divisée par leur nombre, `sum(v) / len(v)`. La médiane
est la valeur du milieu une fois la liste triée : autant de sessions au-dessous qu'au-dessus.
L'écart-type mesure l'étalement : on prend l'écart de chaque valeur à la moyenne, on l'élève
au carré pour que les écarts négatifs ne compensent pas les positifs, on fait la moyenne de
ces carrés, puis on prend la racine carrée pour revenir à l'unité de départ. Le module
`statistics` de Python les calcule avec `mean`, `median` et `pstdev`.

En semaine 1, les trois résumés racontent la même histoire. Les humains ont une médiane de
6,8, les bots de 61,1, et le tableau par tranches le confirme : 55,4 % des bots dépassent 60
clics par minute contre 0,2 % des humains. Un seuil vers 40 laisse l'essentiel des humains
d'un côté et l'essentiel des bots de l'autre.

En semaine 2, la moyenne des bots vaut 13,7 et celle des humains 10,3. Lue seule, elle dit
« les bots cliquent un peu plus vite », et pousserait à garder un seuil au-dessus des
humains. Le tableau par tranches dit autre chose. 61,9 % des bots tombent entre 5 et 10
clics par minute, la tranche la plus peuplée chez les humains, et seuls 5,5 % dépassent 60.
La moyenne des bots est haute parce que ces quelques scripts rapides la tirent vers eux,
exactement comme une valeur extrême tire la moyenne d'une petite liste.

```diagram
type: blocks
caption: "La moyenne des bots de la semaine 2 tombe dans le vide entre deux groupes : une masse lente et une poignée de scripts rapides."
nodes:
  - {id: lents, label: bots entre 5 et 10, sub: "61,9 % des bots", at: [1, 1], style: accent}
  - {id: moy, label: moyenne des bots, sub: "13,7 clics/min", at: [2, 1], style: muted}
  - {id: rapides, label: bots au-delà de 60, sub: "5,5 % des bots", at: [3, 1]}
  - {id: hum, label: humains entre 5 et 10, sub: "38,0 % des humains", at: [1, 2], style: ext}
edges:
  - lents -> moy: tire vers le bas
  - rapides -> moy: tire vers le haut
  - lents -- hum: même tranche
```

L'écart-type, lu seul, ne le signale pas non plus. Celui des bots baisse même, de 21,6 à
17,9. Ce qui alerte, c'est sa taille comparée à la moyenne : en semaine 1, il vaut un tiers
de la moyenne des bots, en semaine 2 il la dépasse, 17,9 pour une moyenne de 13,7. Un
étalement plus grand que la valeur typique trahit souvent un mélange de deux comportements.
Une distribution peut avoir deux bosses, et aucun nombre unique ne la résume : il faut la
regarder.

La médiane résiste mieux. Celle des bots tombe de 61,1 à 9,3, à deux clics de celle des
humains, 7,0 : elle dit d'emblée que le bot typique clique maintenant comme un humain. La
documentation de Python la présente comme une mesure robuste, moins sensible aux valeurs
aberrantes que la moyenne, et c'est pour cela que les scripts du labo résument souvent une
colonne par sa médiane.

Une dernière remarque montre que ces mots ne sont pas abstraits. La colonne
`intervalle_ecart_type_ms` de Bot Hunter est elle-même un écart-type, calculé sur les temps
entre requêtes de chaque session : presque nul pour un script réglé comme une horloge,
grand pour un humain qui lit puis enchaîne. L'épisode [[m1-eveil]] montre que ce
rythme trahit les bots ralentis, là où la vitesse ne voit plus rien.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_distribution.py`. Avant de le lancer,
prédis si la moyenne des bots de la semaine 2 sera au-dessus ou au-dessous de celle des
humains.

```python
# Résumer une colonne par sa moyenne, puis regarder sa distribution par tranches.
from statistics import mean, median, pstdev

from commun import charge

TRANCHES = [0, 5, 10, 20, 40, 60, 1000]   # bornes en clics par minute

for semaine in (1, 2):
    sessions = charge(semaine).to_dict("records")
    print(f"semaine {semaine}")
    for etiquette, nom in ((0, "humains"), (1, "bots")):
        v = [s["clics_par_min"] for s in sessions if s["est_bot"] == etiquette]
        print(f"  {nom:8s} moyenne {mean(v):5.1f}  médiane {median(v):5.1f}  écart-type {pstdev(v):5.1f}")
    print("  tranche     humains   bots")
    for bas, haut in zip(TRANCHES, TRANCHES[1:]):
        parts = []
        for etiquette in (0, 1):
            v = [s["clics_par_min"] for s in sessions if s["est_bot"] == etiquette]
            parts.append(100 * sum(bas <= x < haut for x in v) / len(v))
        print(f"  {bas:>3d} à {haut if haut < 1000 else '+':<4}  {parts[0]:5.1f} %  {parts[1]:5.1f} %")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_distribution.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
semaine 1
  humains  moyenne   9.8  médiane   6.8  écart-type   8.8
  bots     moyenne  63.1  médiane  61.1  écart-type  21.6
  tranche     humains   bots
    0 à 5      31.1 %    0.0 %
    5 à 10     39.0 %    2.5 %
   10 à 20     18.9 %    2.5 %
   20 à 40      9.3 %    7.4 %
   40 à 60      1.5 %   32.2 %
   60 à +       0.2 %   55.4 %
semaine 2
  humains  moyenne  10.3  médiane   7.0  écart-type   9.7
  bots     moyenne  13.7  médiane   9.3  écart-type  17.9
  tranche     humains   bots
    0 à 5      29.8 %   11.6 %
    5 à 10     38.0 %   61.9 %
   10 à 20     20.4 %   17.1 %
   20 à 40      9.9 %    1.7 %
   40 à 60      1.5 %    2.2 %
   60 à +       0.3 %    5.5 %
```

Chaque colonne de pourcentages somme à 100 % : elle décrit la répartition d'une classe, pas
le nombre de sessions. C'est ce qui permet de comparer 121 bots à 2 879 humains sur la même
échelle.

## Idée reçue

« Si les moyennes de deux classes sont différentes, une feature les sépare. » En semaine 2,
les moyennes diffèrent de plus de trois clics par minute, et pourtant aucun seuil sur la
vitesse ne sépare les bots des humains : le meilleur, appris sur les sessions de la semaine
2 elles-mêmes, « bot au-delà de 82,4 clics par minute », n'attrape que 5 bots sur 181. Ce qui sépare, c'est le recouvrement des distributions, pas l'écart des
moyennes.

## Relances probables

- **Quel outil pour voir une distribution ?** L'histogramme : il range les valeurs par
  tranches et dessine une barre par tranche. Avec pandas, `df["clics_par_min"].hist()` le
  trace ; dans le labo, un tableau de parts comme celui-ci suffit.
- **Pourquoi la médiane plutôt que la moyenne ?** Parce qu'elle ne bouge pas quand une
  poignée de valeurs extrêmes change, ce qui la rend fiable pour comparer deux semaines.
- **Et quand une distribution change d'une semaine à l'autre ?** C'est une dérive, et la
  surveiller est le travail de la production, voir [[ind-adversaire]] et l'épisode
  [[m5-usine]].

## Sources

- #link https://docs.python.org/3/library/statistics.html#statistics.mean — Python, module statistics, « mean » : la moyenne arithmétique, somme des valeurs divisée par leur nombre.
- #link https://docs.python.org/3/library/statistics.html#statistics.median — Python, module statistics, « median » : la valeur du milieu, mesure robuste moins sensible aux valeurs aberrantes que la moyenne.
- #link https://docs.python.org/3/library/statistics.html#statistics.pstdev — Python, module statistics, « pstdev » : l'écart-type de population, racine carrée de la variance de population.
- #link https://pandas.pydata.org/docs/reference/api/pandas.Series.hist.html — pandas, « Series.hist » : trace l'histogramme d'une colonne.
