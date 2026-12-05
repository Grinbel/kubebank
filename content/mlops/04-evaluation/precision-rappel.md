---
id: eval-precision-rappel
titre: "Précision et rappel : quelle différence, et laquelle compte pour Bot Hunter ?"
niveau: 2
tags: [metriques, precision, rappel]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut les deux définitions en une phrase chacune, puis ton arbitrage : laquelle sacrifier, et
pourquoi. La réponse qui inquiète récite les formules sans dire ce que coûte chaque erreur,
ou affirme qu'on peut monter les deux à la fois en touchant un seul réglage.

## Réponse en 30 secondes

La précision répond à « quand je bloque, ai-je raison ? » : les bots attrapés divisés par
toutes les sessions bloquées. Le rappel répond à « parmi les bots, combien en ai-je attrapé ? » :
les bots attrapés divisés par tous les bots. Pour un même modèle, baisser le seuil de décision
monte le rappel et fait chuter la précision. Sur Bot Hunter, passer le seuil de 0,5 à 0,003
fait gagner quatre bots sur 85, et coûte 484 humains bloqués de plus. Le choix dépend donc du
coût d'un humain bloqué face à celui d'un bot raté, et ce coût se décide avec le métier avant
de regarder les chiffres.

## Comprendre

Prends un arbre de décision limité à quatre niveaux, jugé par validation croisée sur les 2 100
sessions d'apprentissage de la semaine 1, dont 85 bots. La validation croisée, ici, donne pour
chaque session la probabilité de bot calculée par un arbre qui ne l'a pas apprise. Une
probabilité est un nombre de 0 à 1 que le modèle attache à chaque session, et le seuil de
décision est la valeur au-delà de laquelle il répond « bot ».

Au seuil habituel de 0,5, l'arbre bloque 79 sessions, dont 76 bots. Sa précision vaut 76
divisé par 79, soit 0,962 : quand il bloque, il a presque toujours raison. Son rappel vaut 76
divisé par 85, soit 0,894 : il laisse passer 9 bots sur 85. Les deux mesures regardent la même
case, les bots attrapés, mais la divisent par deux totaux différents.

```diagram
type: blocks
caption: "Les deux mesures partagent leur numérateur, les bots attrapés ; la précision divise par les sessions bloquées, le rappel par les bots."
nodes:
  - {id: bloq, label: sessions bloquées, sub: "79 au seuil 0,5", at: [1, 1]}
  - {id: vp, label: bots attrapés, sub: "76", at: [2, 1], style: accent}
  - {id: bots, label: tous les bots, sub: "85", at: [3, 1]}
  - {id: prec, label: précision, sub: "76 / 79 = 0,962", at: [1, 2]}
  - {id: rap, label: rappel, sub: "76 / 85 = 0,894", at: [3, 2]}
edges:
  - vp -> bloq
  - vp -> bots
  - bloq -> prec
  - bots -> rap
```

Baisse le seuil à 0,003. L'arbre bloque désormais toute session dont la probabilité dépasse
0,003, et il en bloque 567. Il attrape 80 bots au lieu de 76, donc le rappel monte à 0,941.
Mais les 487 autres sessions bloquées sont des humains, donc la précision tombe à 0,141 : sur
sept sessions bloquées, six sont des personnes. C'est la bascule propre à tout classifieur qui
rend une probabilité. Le seuil fait glisser des sessions de la colonne « humain » vers la
colonne « bot », et chaque session qui glisse est soit un bot de plus, soit un humain de plus.

Laquelle compte pour Bot Hunter ? Un humain bloqué est un client qui ne peut plus se
connecter, appelle le support et peut partir. Un bot raté envoie du spam ou fausse des
statistiques, jusqu'à ce qu'un autre contrôle l'arrête. Aucune formule ne tranche entre les
deux : c'est une décision métier. L'épisode [[m3-performance]] l'écrit sous forme de règle
avant de regarder les chiffres : le rappel le plus haut possible, avec au plus 1 % d'humains
bloqués. Une telle règle protège la précision par un plafond et laisse le rappel monter
jusqu'à ce plafond.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/eval_pr.py`, à côté de `commun.py`. Avant de
le lancer, prédis le sens dans lequel bougent la précision et le rappel quand le seuil passe
de 0,5 à 0,003.

```python
# Précision et rappel du même arbre à deux seuils, sur des probabilités « hors pli ».
from sklearn.metrics import precision_score, recall_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict, train_test_split
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge

s1 = charge(1)
X_app, X_test, y_app, y_test = train_test_split(
    s1[NUMERIQUES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
arbre = DecisionTreeClassifier(max_depth=4, random_state=0)
# Pour chaque session, la probabilité de bot donnée par l'arbre qui ne l'a pas apprise.
proba = cross_val_predict(arbre, X_app, y_app, cv=plis, method="predict_proba")[:, 1]

print(f"{len(y_app)} sessions dont {y_app.sum()} bots")
for seuil in (0.5, 0.003):
    p = (proba > seuil).astype(int)          # bloquer si la probabilité dépasse le seuil
    print(f"seuil {seuil}: {p.sum():4d} sessions bloquées, dont {((p == 1) & (y_app == 1)).sum()} bots   "
          f"précision {precision_score(y_app, p):.3f}   rappel {recall_score(y_app, p):.3f}")
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/eval_pr.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
2100 sessions dont 85 bots
seuil 0.5:   79 sessions bloquées, dont 76 bots   précision 0.962   rappel 0.894
seuil 0.003:  567 sessions bloquées, dont 80 bots   précision 0.141   rappel 0.941
```

`cross_val_predict` découpe l'apprentissage en cinq plis et rend, pour chaque session, la
prédiction de l'arbre entraîné sur les quatre autres plis. Avec `method="predict_proba"`, il
rend les probabilités, et la colonne 1 est celle de la classe bot. Sa documentation prévient qu'un score
calculé sur ces prédictions regroupées ne mesure pas forcément la généralisation : ici, elles
servent à comparer deux seuils, pas à annoncer une performance.

## Idée reçue

« Un bon modèle a une précision et un rappel élevés, il suffit de le régler. » Pour un modèle
donné, le seuil ne fait qu'échanger l'un contre l'autre. Monter les deux à la fois demande un
meilleur modèle, de meilleures colonnes ou de meilleures étiquettes, pas un autre réglage du
seuil.

## Relances probables

- **Comment résumer les deux en un seul nombre ?** Par le F1, leur moyenne harmonique, qui
  s'effondre dès que l'une des deux s'effondre, voir [[eval-f1]].
- **Comment choisis-tu le seuil en pratique ?** Sur des probabilités que le modèle n'a pas
  apprises, avec une règle écrite d'avance, jamais sur le test, voir [[eval-seuil]].
- **Et si un bot raté coûte beaucoup plus qu'un humain bloqué ?** On privilégie le rappel,
  par exemple avec le F2, qui pèse le rappel deux fois plus que la précision, ou avec une règle
  qui fixe un rappel minimal et maximise la précision ensuite.

## Sources

- #link https://scikit-learn.org/stable/modules/model_evaluation.html#precision-recall-and-f-measures — scikit-learn, guide « Metrics and scoring », section « Precision, recall and F-measures » : la précision est la capacité à ne pas déclarer positif un exemple négatif, le rappel celle de trouver tous les positifs, et la courbe précision-rappel se calcule en faisant varier le seuil de décision.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.cross_val_predict.html — scikit-learn, référence de `cross_val_predict` : chaque exemple reçoit la prédiction d'un modèle entraîné sans son pli, et `method="predict_proba"` rend les probabilités.
- #link https://developers.google.com/machine-learning/crash-course/classification/accuracy-precision-recall — Google, Machine Learning Crash Course, « Accuracy, recall, precision » : précision et rappel tirent souvent en sens inverse quand on déplace le seuil.
