---
id: usine-psi
titre: "Comment calcule-t-on un indice de stabilité de population, et que valent ses seuils ?"
niveau: 3
tags: [derive, psi, surveillance]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut que tu saches refaire le calcul à la main : des tranches fixées sur la référence, la part
des sessions dans chaque tranche avant et après, une somme de termes positifs. Il attend aussi deux
réserves : le résultat dépend du découpage, et les seuils 0,1 et 0,25 sont une convention, pas une
loi. La réponse qui inquiète récite les seuils comme un fait établi.

## Réponse en 30 secondes

Le PSI, population stability index, compare la répartition d'une colonne entre une période de
référence et la période actuelle. On coupe la référence en dix tranches de même effectif, on note la
part des sessions dans chaque tranche avant et après, et chaque tranche apporte (après − avant) ×
ln(après / avant), un terme toujours positif ou nul. Le PSI est leur somme : 0 si rien n'a bougé.
Sur Bot Hunter, la linéarité de la souris vaut 0,237, dont près des deux tiers viennent de la dernière tranche. Avec
cinq tranches, elle vaut 0,211, avec vingt, 0,260 : le seuil usuel de 0,25 dépend du découpage.

## Comprendre

Prends la linéarité de la souris, une mesure de 0 à 1 qui vaut 1 pour un trajet du pointeur en ligne
droite, dans les deux semaines du jeu Bot Hunter. On découpe d'abord la semaine 1, la référence, en
déciles : les neuf valeurs qui la coupent en dix paquets de même effectif, 10 % des sessions chacun.
Le premier paquet va jusqu'à 0,290, le dernier commence à 0,984. On compte ensuite la part des
sessions de la semaine 2 qui tombe dans chacune de ces dix tranches. Si rien n'avait bougé, on
trouverait environ 10 % partout.

Ce n'est pas le cas. La dernière tranche, au-dessus de 0,984, passe de 10,2 % à 26,1 % des
sessions, parce que les humains sur écran tactile, qui tracent des lignes presque droites, sont
passés de 14 % à 35 % du trafic. Pour chaque tranche, on note a la part après et r la part avant,
et on calcule (a − r) × ln(a / r). Le ln est le logarithme naturel : il vaut 0 quand a = r, il est
positif quand a dépasse r et négatif sinon. Comme (a − r) a toujours le même signe que ln(a / r),
leur produit est positif ou nul. Le PSI est la somme des dix termes.

Sur la linéarité, la dernière tranche apporte à elle seule 0,150 des 0,237 du total. Une tranche
gonflée suffit à faire monter l'indice. Le calcul a un piège : une tranche vide donnerait ln(0),
infini. Le labo remplace donc toute part nulle par 0,0001, une convention qu'il faut noter, parce
qu'une autre valeur changerait le résultat dès qu'une tranche se vide.

Le découpage compte aussi. Avec 5, 10 et 20 tranches, le PSI de la linéarité vaut 0,211, 0,237 et
0,260. Plus de tranches détaillent mieux la forme, et chaque petit écart de part ajoute son terme.
Le chiffre n'a donc de sens qu'avec sa recette : nombre de tranches, référence qui fixe leurs bornes,
traitement des parts nulles.

Reste la lecture. Une convention venue du crédit lit moins de 0,1 comme stable, de 0,1 à 0,25
comme un petit changement, au-delà comme un changement fort ; le scénario `06-derive.py` du labo
imprime cette lecture. Une revue de 2023 sur les tests de stabilité l'attribue au livre de Lewis sur
le score de crédit, paru en 1994, et rappelle que ces seuils ne reposent sur aucun taux d'erreur :
des valeurs critiques calculées dépendraient de l'effectif et du nombre de tranches. Ils servent
donc de point de départ, à régler sur ton propre historique : la linéarité franchit 0,25 avec vingt
tranches et non avec dix. Le PSI dit enfin que quelque chose a bougé, pas que c'est grave : cette dérive vient des
humains tactiles, que le modèle ne bloque pas, comme le montre [[usine-derive-donnees-ou-concept]].

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-psi.py`. Prédis quelle tranche
apporte le plus gros terme, puis si le PSI monte ou descend avec le nombre de tranches.

```python
# Le PSI pas à pas, puis sa dépendance au nombre de tranches.
import numpy as np, pandas as pd

def termes(reference, actuel, n):
    bornes = np.quantile(reference, np.linspace(0, 1, n + 1))   # n tranches de même effectif
    bornes[0], bornes[-1] = -np.inf, np.inf
    r = np.histogram(reference, bornes)[0] / len(reference)     # part avant, par tranche
    a = np.histogram(actuel, bornes)[0] / len(actuel)           # part après
    r, a = np.clip(r, 1e-4, None), np.clip(a, 1e-4, None)       # jamais de part nulle
    return bornes, r, a, (a - r) * np.log(a / r)

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
bornes, r, a, t = termes(s1.linearite_souris, s2.linearite_souris, 10)
print("linearite_souris, déciles de la semaine 1")
for i in (0, 4, 8, 9):
    print(f"  tranche {i + 1:2d} [{bornes[i]:6.3f} ; {bornes[i + 1]:6.3f}[  avant {r[i]:.3f}"
          f"  après {a[i]:.3f}  terme {t[i]:.4f}")
print(f"  PSI = somme des 10 termes = {t.sum():.3f}")
for col in ("linearite_souris", "intervalle_moyen_ms"):
    print(f"{col:20s}", "  ".join(f"{n} tranches {termes(s1[col], s2[col], n)[3].sum():.3f}"
                                  for n in (5, 10, 20)))
```

```bash
lab/mlops/py.sh usine-psi.py
```

```console
linearite_souris, déciles de la semaine 1
  tranche  1 [  -inf ;  0.290[  avant 0.100  après 0.074  terme 0.0080
  tranche  5 [ 0.457 ;  0.512[  avant 0.102  après 0.090  terme 0.0015
  tranche  9 [ 0.787 ;  0.984[  avant 0.099  après 0.145  terme 0.0178
  tranche 10 [ 0.984 ;    inf[  avant 0.102  après 0.261  terme 0.1502
  PSI = somme des 10 termes = 0.237
linearite_souris     5 tranches 0.211  10 tranches 0.237  20 tranches 0.260
intervalle_moyen_ms  5 tranches 0.030  10 tranches 0.034  20 tranches 0.043
```

Les bornes extrêmes sont mises à l'infini pour que toute valeur de la semaine 2 tombe dans une
tranche, même hors de l'étendue de la semaine 1. La notation `[a ; b[` dit qu'une valeur égale à
la borne de droite passe dans la tranche suivante, comme le fait `np.histogram`.

## Idée reçue

« Un PSI au-dessus de 0,25 veut dire qu'il faut réentraîner. » Le seuil est une règle empirique
sans fondement statistique, et le chiffre dépend du découpage : la même linéarité est à 0,237 ou à
0,260 selon qu'on prend dix ou vingt tranches. Surtout, sur Bot Hunter, la colonne qui dérive le
plus est celle d'une population que le modèle traite bien.

## Relances probables

- **Pourquoi des tranches de même effectif plutôt que de même largeur ?** Avec des tranches de même
  largeur, certaines seraient presque vides dans la référence, et leur part minuscule ferait
  exploser le logarithme. Les déciles donnent à chaque tranche 10 % de la référence.
- **Le PSI d'une colonne globale suffit-il à voir les bots changer ?** Non : sur toutes les
  sessions, la vitesse de clic a un PSI de 0,011, mais de 4,226 sur les seules sessions de bots,
  qui ne sont que 4 à 6 % du trafic. L'épisode [[m5-usine]] le montre en détail.
- **Et le test de Kolmogorov-Smirnov ?** Il compare les mêmes deux répartitions par leur plus grand
  écart cumulé, avec une valeur p qui trompe sur de gros volumes ; voir [[usine-ks]].

## Sources

- #link https://arxiv.org/abs/2303.01227 — du Pisanie, Budde, Allison, Visagie, « A critical review of existing and new population stability testing procedures in credit risk scoring », arXiv, 2023, section 3 : la lecture du PSI en trois zones, moins de 0,1, de 0,1 à 0,25, au-delà, vient de Lewis (« An Introduction to Credit Scoring », 1994) ; Yurdakul et Naranjo lui préfèrent des valeurs critiques qui dépendent de l'effectif et du nombre de tranches.
- #link https://numpy.org/doc/stable/reference/generated/numpy.histogram.html — NumPy, `numpy.histogram` : toutes les classes sont semi-ouvertes à droite, sauf la dernière ; le compte par classe utilisé pour les parts.
- #link https://numpy.org/doc/stable/reference/generated/numpy.quantile.html — NumPy, `numpy.quantile` : les quantiles qui fixent les bornes des tranches de même effectif dans la référence.
- #link https://numpy.org/doc/stable/reference/generated/numpy.log.html — NumPy, `numpy.log` : le logarithme naturel, réciproque de l'exponentielle, utilisé dans chaque terme du PSI.
