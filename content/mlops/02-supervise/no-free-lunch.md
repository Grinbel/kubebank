---
id: sup-no-free-lunch
titre: "Que dit le théorème No Free Lunch, et que ne dit-il pas ?"
niveau: 3
tags: [theorie, choix-modele]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais l'énoncé exact, avec ses deux conditions : une moyenne sur
tous les problèmes possibles, et une erreur mesurée hors des exemples d'apprentissage. Il
attend surtout que tu n'en tires pas la conclusion fausse. Dire « le théorème prouve que tous
les algorithmes se valent, donc peu importe lequel on prend » inquiète.

## Réponse en 30 secondes

Le théorème No Free Lunch, démontré par David Wolpert en 1996, dit ceci : si l'on fait la
moyenne sur tous les problèmes d'apprentissage possibles, tous également probables, aucun
algorithme ne fait mieux qu'un autre sur les cas absents de ses exemples. Sans hypothèse sur
le monde, les exemples vus ne disent rien des cas jamais vus. Il ne dit pas que tous les
algorithmes se valent sur un problème réel : le monde réel n'est pas une moyenne uniforme de
tous les mondes. Il dit que l'avantage d'un algorithme vient d'une hypothèse qui convient au
problème. La conséquence pratique : comparer les modèles sur ses propres données, en sachant
que c'est déjà un pari.

## Comprendre

Le plus simple est de vérifier le théorème sur un monde assez petit pour être énuméré.
Imagine des entrées de trois bits, soit huit points possibles, de 000 à 111. Un problème
d'apprentissage est une **fonction cible** : la règle inconnue qui donne l'étiquette, 0 ou 1,
de chacun des huit points. Il en existe 2⁸ = 256. On montre à l'algorithme les étiquettes de
cinq points, et on le note sur les trois autres, qu'il n'a jamais vus : c'est l'**erreur
hors apprentissage**, celle sur laquelle porte le théorème.

Le script du labo oppose trois algorithmes. La majorité prédit l'étiquette la plus fréquente
parmi les cinq points vus. Le plus proche voisin recopie l'étiquette du point vu qui diffère
du moins de bits. L'anti-majorité, absurde à dessein, prédit l'étiquette la moins fréquente.
En moyenne sur les 256 fonctions cibles, les trois font exactement 0,500 d'erreur. Le plus
proche voisin bat l'anti-majorité dans 92 mondes et perd dans 92.

```diagram
type: blocks
caption: Une fois les cinq étiquettes vues, huit mondes restent possibles et diffèrent seulement sur les trois points jamais vus ; en moyenne sur ces huit, toute prédiction fait une erreur sur deux.
nodes:
  - {id: vus, label: 5 points vus, sub: "étiquettes connues", at: [1, 1], style: store}
  - {id: algo, label: algorithme, sub: "majorité, voisin, anti-majorité", at: [2, 1]}
  - {id: pred, label: prédiction, sub: "sur les 3 points jamais vus", at: [3, 1]}
  - {id: mondes, label: 8 mondes possibles, sub: "2³ étiquetages des 3 points", at: [2, 2], style: ext}
  - {id: err, label: erreur moyenne, sub: "0,500 pour tout algorithme", at: [3, 2], style: accent}
edges:
  - vus -> algo
  - algo -> pred
  - vus -> mondes: compatibles
  - pred -> err
  - mondes -> err
```

Le mécanisme tient dans le schéma. Quelles que soient les cinq étiquettes vues, huit fonctions
cibles leur correspondent : le labo le vérifie quand elles valent toutes 0. Ces huit mondes
étiquettent les trois points jamais vus de toutes les façons possibles. Si on les tient pour
également probables, chaque point inconnu vaut 1 dans la moitié des mondes et 0 dans l'autre
moitié, et aucune prédiction ne peut faire mieux qu'une erreur sur deux. L'erreur se compte
ici juste ou faux, point par point ; Wolpert précise que les théorèmes demandent une perte de
ce genre, et que d'autres pertes ouvrent des exceptions.

Ce que le théorème ne dit pas apparaît dès qu'on restreint les mondes. Dans le monde A, où
l'étiquette recopie le deuxième ou le troisième bit, ou son contraire, le plus proche voisin
ne se trompe jamais et l'anti-majorité se trompe une fois sur trois. Dans le monde B, où elle
recopie le premier bit, c'est l'anti-majorité qui ne se trompe jamais. Sur un problème donné,
les algorithmes ne se valent pas du tout ; c'est **qui gagne** qui dépend du monde réel.

Wolpert rappelle en 2020 la conséquence la plus dérangeante. Choisir parmi des algorithmes celui
qui a la meilleure note en validation croisée est lui-même un algorithme. Choisir celui qui
a la pire note aussi. En moyenne sur tous les problèmes, les deux font aussi bien l'un que
l'autre. Préférer la validation croisée repose donc sur une hypothèse sur le monde, que Wolpert
juge difficile à écrire mathématiquement mais que personne, note-t-il, ne conteste en
pratique. C'est aussi la raison d'être d'un jeu de test caché.

Pour le détecteur de bots, la leçon est concrète. La forêt bat la logistique sur la semaine 1,
et c'est un fait mesuré, pas une propriété de la forêt. L'épisode [[m2a-supervise]] montre des
sessions plus rapides que toutes celles de la semaine 1 : la logistique les classe bots à 1,0,
la forêt classe humaines celles dont la souris hésite. Qui a raison dépend de ce que sont
vraiment ces sessions, et seules de nouvelles étiquettes peuvent trancher.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/no_free_lunch.py` ; il n'utilise que la bibliothèque
standard de Python. Prédis l'erreur moyenne de l'anti-majorité sur les 256 mondes.

```python
from itertools import product

POINTS = list(product((0, 1), repeat=3))   # 8 entrées possibles de 3 bits
VUS, JAMAIS_VUS = POINTS[:5], POINTS[5:]   # 5 points d'apprentissage, 3 hors apprentissage

def majorite(appris, x):
    return int(2 * sum(appris.values()) > len(appris))

def anti_majorite(appris, x):
    return 1 - majorite(appris, x)

def plus_proche_voisin(appris, x):
    distance = lambda p: sum(a != b for a, b in zip(p, x))
    return appris[min(appris, key=distance)]

ALGOS = {"majorité": majorite, "anti-majorité": anti_majorite, "plus proche voisin": plus_proche_voisin}

def erreur_hors_apprentissage(algo, f):
    appris = {p: f[p] for p in VUS}
    return sum(algo(appris, x) != f[x] for x in JAMAIS_VUS) / len(JAMAIS_VUS)

def bilan(titre, mondes):
    print(f"{titre} : {len(mondes)} fonctions cibles")
    for nom, algo in ALGOS.items():
        e = sum(erreur_hors_apprentissage(algo, f) for f in mondes) / len(mondes)
        print(f"  {nom:20s} erreur moyenne hors apprentissage {e:.3f}")

tous = [dict(zip(POINTS, etiquettes)) for etiquettes in product((0, 1), repeat=8)]
memes_vus = [f for f in tous if all(f[p] == 0 for p in VUS)]
print(f"mondes où les 5 points vus sont tous étiquetés 0 : {len(memes_vus)}, "
      f"qui diffèrent seulement sur les 3 points jamais vus")
bilan("Tous les mondes possibles", tous)
a, b = ALGOS["plus proche voisin"], ALGOS["anti-majorité"]
gagne = sum(erreur_hors_apprentissage(a, f) < erreur_hors_apprentissage(b, f) for f in tous)
perd = sum(erreur_hors_apprentissage(a, f) > erreur_hors_apprentissage(b, f) for f in tous)
print(f"  plus proche voisin contre anti-majorité : gagne dans {gagne} mondes, perd dans {perd}\n")

def recopie(bits):
    """Les mondes où l'étiquette recopie l'un des bits donnés, ou son contraire."""
    return [{p: p[i] ^ inverse for p in POINTS} for i in bits for inverse in (0, 1)]

bilan("Monde A : l'étiquette recopie le 2e ou le 3e bit, ou son contraire", recopie([1, 2]))
bilan("Monde B : l'étiquette recopie le 1er bit, ou son contraire", recopie([0]))
```

```bash
lab/mlops/py.sh mes-scripts/no_free_lunch.py
```

```console
mondes où les 5 points vus sont tous étiquetés 0 : 8, qui diffèrent seulement sur les 3 points jamais vus
Tous les mondes possibles : 256 fonctions cibles
  majorité             erreur moyenne hors apprentissage 0.500
  anti-majorité        erreur moyenne hors apprentissage 0.500
  plus proche voisin   erreur moyenne hors apprentissage 0.500
  plus proche voisin contre anti-majorité : gagne dans 92 mondes, perd dans 92

Monde A : l'étiquette recopie le 2e ou le 3e bit, ou son contraire : 4 fonctions cibles
  majorité             erreur moyenne hors apprentissage 0.667
  anti-majorité        erreur moyenne hors apprentissage 0.333
  plus proche voisin   erreur moyenne hors apprentissage 0.000
Monde B : l'étiquette recopie le 1er bit, ou son contraire : 2 fonctions cibles
  majorité             erreur moyenne hors apprentissage 1.000
  anti-majorité        erreur moyenne hors apprentissage 0.000
  plus proche voisin   erreur moyenne hors apprentissage 1.000
```

Les points vus sont 000, 001, 010, 011 et 100 ; les trois jamais vus, 101, 110 et 111,
commencent tous par 1. Dans le monde B, quatre des cinq points vus portent l'étiquette
opposée à celle des points inconnus : la majorité se trompe partout, et le plus proche
voisin, qui prend le premier point vu en cas d'égalité de distance, aussi. Le gagnant d'un
monde est le perdant de l'autre.

## Idée reçue

« Le No Free Lunch prouve qu'aucun modèle n'est meilleur qu'un autre. » Il le prouve seulement
en moyenne sur tous les problèmes imaginables, tous également probables, et pour l'erreur
hors des exemples. Le monde réel n'est pas tiré au hasard parmi tous les mondes possibles.
Sur la semaine 1 du détecteur, la forêt bat la logistique sur les
cinq découpages de la validation croisée, où chaque modèle est noté cinq fois sur un paquet
qu'il n'a pas appris. Le théorème rappelle seulement que cet avantage vient
d'une hypothèse qui convient à ces données, et qu'il faudra le remesurer quand elles
changeront.

## Relances probables

- **Pourquoi l'erreur hors apprentissage et pas l'erreur sur tous les points ?** Parce qu'un
  algorithme qui recopie ses exemples gagnerait gratuitement sur les points déjà vus. Wolpert
  retire ces points pour ne mesurer que la généralisation, la seule chose qui compte en
  production.
- **Alors pourquoi la validation croisée marche-t-elle en pratique ?** Parce qu'on fait une
  hypothèse précise sur le monde : les données à venir ressemblent à celles qu'on a. Wolpert
  insiste : un monde simplement non uniforme ne suffit pas, il faut que ses problèmes
  conviennent aux algorithmes comparés. Quand les bots changent de comportement, l'hypothèse
  tombe et la validation croisée sur l'ancienne semaine se trompe : dans [[m3-performance]],
  l'arbre retenu fait un F1 de 0,927 en validation croisée sur la semaine 1 et de 0,146 sur la
  semaine 2.
- **Quelle conséquence pour le choix d'un modèle ?** Aucun modèle ne se choisit par réputation.
  On en compare plusieurs sur ses données, sur les mêmes plis, et on garde des données
  récentes pour vérifier que le classement tient, voir [[sup-interpretabilite]].

## Sources

- #link https://arxiv.org/abs/2007.10928 — David H. Wolpert, « What is important about the No Free Lunch theorems? » (2020) : sous une distribution uniforme des problèmes, tous les algorithmes d'induction ont la même performance ; en apprentissage supervisé, elle se mesure sur les points absents du jeu d'apprentissage ; l'anti-validation croisée fait aussi bien que la validation croisée sans hypothèse sur le lien entre les problèmes et les algorithmes ; sans hypothèse formalisée, on ne peut même pas justifier la validation croisée, mais personne ne conteste l'hypothèse qu'elle suppose, qui justifie aussi les jeux de test cachés ; une distribution non uniforme ne suffit pas à elle seule ; d'autres pertes que celles des théorèmes ouvrent des exceptions ; les premiers théorèmes sont publiés dans Neural Computation en 1996.
