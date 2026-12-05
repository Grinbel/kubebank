---
id: usine-ks
titre: "Que mesure le test de Kolmogorov-Smirnov, et pourquoi sa valeur p trompe-t-elle sur de gros volumes ?"
niveau: 3
tags: [derive, ks, statistiques]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut que tu distingues la statistique du test, qui mesure la taille d'un écart, de la valeur p,
qui dit seulement si le hasard seul l'explique mal. Il attend le piège de production : avec des
milliers de sessions, la valeur p devient minuscule pour un écart modeste. La réponse qui inquiète
règle une alerte sur « p < 0,05 ».

## Réponse en 30 secondes

Le test de Kolmogorov-Smirnov compare deux échantillons d'une même colonne. Pour chaque valeur, il
calcule la part des sessions inférieures ou égales à elle, avant et après ; la statistique KS est le
plus grand écart entre ces deux courbes. La valeur p est la probabilité d'observer un écart au moins
aussi grand si les deux périodes venaient de la même répartition. À écart égal, elle baisse quand
les sessions sont plus nombreuses. Sur Bot Hunter, l'intervalle moyen a un écart de 0,076 : avec 3000 sessions
de chaque côté, p vaut 5,9 × 10⁻⁸ ; avec 100, un écart de 0,110 donne p = 0,58.

## Comprendre

Prends l'intervalle moyen entre deux requêtes, en millisecondes, dans les deux semaines du jeu Bot
Hunter. Sa médiane, la valeur qui coupe les sessions en deux moitiés, passe de 4748 à 5247 ms. Le
test KS regarde toute la répartition, pas seulement la médiane. Pour chaque valeur possible, il
calcule la part des sessions qui lui sont inférieures ou égales : c'est la fonction de répartition
empirique, une courbe qui monte de 0 à 1. Il trace cette courbe pour chaque semaine, et la
statistique KS est le plus grand écart vertical entre les deux. Ici, elle vaut 0,076 : nulle part
les deux courbes ne s'écartent de plus de 7,6 points de pourcentage.

La fonction `ks_2samp` de SciPy donne aussi une valeur p. Elle répond à une question précise : si les
deux semaines venaient de la même répartition, quelle serait la probabilité d'observer un écart au
moins aussi grand par le seul hasard des tirages ? Une petite valeur p dit que le hasard seul
explique mal l'écart. Elle ne dit pas que ce n'est pas le hasard, et elle ne dit rien de la taille de
l'écart ni de son importance pour le modèle.

Le piège vient du nombre de sessions. Un écart de 0,076 sur 100 sessions arrive souvent par le seul
hasard des tirages, même quand les deux semaines suivent la même répartition ; sur 3000 sessions, il
devient très rare dans ce cas, parce qu'un grand échantillon dessine une courbe plus précise. À écart égal, la valeur p baisse donc quand
les sessions sont plus nombreuses. Le labo tire des échantillons de plus en plus grands dans chaque
semaine. À 100 sessions, l'écart observé vaut 0,110 et p = 0,58 : rien de concluant. À 3000, il vaut
0,076 et p = 5,9 × 10⁻⁸ : un écart plus petit, déclaré réel. Un service qui voit des millions de
requêtes trouvera ainsi des valeurs p minuscules sur presque toutes ses colonnes.

```diagram
type: blocks
caption: La statistique mesure l'écart ; la valeur p dépend aussi du nombre de sessions, et s'effondre quand il grandit.
nodes:
  - {id: s100, label: 100 sessions, sub: "KS 0,110", at: [1, 1]}
  - {id: s3000, label: 3000 sessions, sub: "KS 0,076", at: [1, 2]}
  - {id: p100, label: "p = 0,58", sub: "rien de concluant", at: [2, 1], style: muted}
  - {id: p3000, label: "p = 5,9 × 10⁻⁸", sub: "écart déclaré réel", at: [2, 2], style: accent}
  - {id: q, label: "et pour le modèle ?", sub: "aucune réponse", at: [3, 2], style: ext}
edges:
  - s100 -> p100
  - s3000 -> p3000
  - p3000 -> q
```

En production, on regarde donc la statistique et l'effet, pas la valeur p seule. La statistique dit
combien la répartition a bougé ; l'effet sur le modèle se lit dans la part de sessions qu'il classe
bot et, quand les étiquettes arrivent, dans son rappel. Une alerte se règle sur un écart jugé
important à l'avance, par exemple une statistique KS ou un PSI au-dessus d'un seuil, et se vérifie
contre un contrôle : deux moitiés tirées au hasard de la semaine 1 donnent un écart de 0,029 et p =
0,54, ce qu'on attend quand rien n'a changé.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-ks.py`. Prédis comment évoluent la
statistique et la valeur p quand le nombre de sessions passe de 100 à 3000.

```python
# Même écart, plus de sessions : la statistique KS reste, la valeur p s'effondre.
import numpy as np, pandas as pd
from scipy.stats import ks_2samp

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv").intervalle_moyen_ms
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv").intervalle_moyen_ms
print(f"médianes : semaine 1 {s1.median():.0f} ms, semaine 2 {s2.median():.0f} ms")
hasard = np.random.default_rng(0)
for n in (100, 300, 1000, 3000):                     # n sessions tirées dans chaque semaine
    a = hasard.choice(s1, n, replace=False)
    b = hasard.choice(s2, n, replace=False)
    k = ks_2samp(a, b)
    print(f"n = {n:4d}   statistique KS {k.statistic:.3f}   valeur p {k.pvalue:.1e}")
melange = hasard.permutation(s1.to_numpy())          # contrôle : deux moitiés de la semaine 1
k = ks_2samp(melange[:1500], melange[1500:])
print(f"contrôle, deux moitiés de la semaine 1 : statistique {k.statistic:.3f}   valeur p {k.pvalue:.1e}")
```

```bash
lab/mlops/py.sh usine-ks.py
```

```console
médianes : semaine 1 4748 ms, semaine 2 5247 ms
n =  100   statistique KS 0.110   valeur p 5.8e-01
n =  300   statistique KS 0.107   valeur p 6.6e-02
n = 1000   statistique KS 0.064   valeur p 3.3e-02
n = 3000   statistique KS 0.076   valeur p 5.9e-08
contrôle, deux moitiés de la semaine 1 : statistique 0.029   valeur p 5.4e-01
```

La statistique varie un peu d'un échantillon à l'autre, parce que les petits échantillons sont
bruités ; la valeur p, elle, chute de sept ordres de grandeur. À n = 3000, tout le jeu est pris, et
on retrouve le 0,076 de l'épisode [[m5-usine]]. Le contrôle donne ce qu'on attend quand rien n'a
changé : une statistique de 0,029 et p = 0,54.

## Idée reçue

« Une valeur p minuscule prouve une dérive grave. » Elle dit que le hasard seul explique mal l'écart,
rien de plus. Sur 3000 sessions, l'intervalle moyen a p = 5,9 × 10⁻⁸ pour un écart de 7,6 points au
plus entre les courbes, et la valeur p ne dit rien de l'effet de ce changement sur le modèle.

## Relances probables

- **Pourquoi ne pas utiliser le KS seul pour surveiller ?** Parce qu'il répond « différent ou pas »,
  et qu'en production presque tout devient différent avec assez de volume. On suit plutôt la
  statistique, ou le PSI de [[usine-psi]], avec un seuil fixé à l'avance.
- **Que dit la statistique que le PSI ne dit pas ?** Elle travaille sur la courbe cumulée, sans
  tranches à choisir, et donne un écart maximal lisible en points de pourcentage. Le PSI, lui,
  additionne tous les petits écarts tranche par tranche.
- **Comment éviter une alerte par jour sur des dizaines de colonnes ?** En alertant sur l'effet
  plutôt que sur le test : part classée bot, rappel quand les étiquettes arrivent. Voir
  [[usine-surveiller]].

## Sources

- #link https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.ks_2samp.html — SciPy, `ks_2samp` : test de Kolmogorov-Smirnov à deux échantillons ; en bilatéral, la statistique est le plus grand écart absolu entre les deux fonctions de répartition empiriques, et la valeur p se lit sous l'hypothèse que les deux échantillons viennent de la même répartition.
- #link https://numpy.org/doc/stable/reference/random/generated/numpy.random.Generator.choice.html — NumPy, `Generator.choice` : tirer un échantillon sans remise avec `replace=False`, à partir d'un générateur de graine fixe.
