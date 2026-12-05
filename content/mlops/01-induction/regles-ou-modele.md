---
id: ind-regles-ou-modele
titre: "Quelle différence entre écrire des règles et entraîner un modèle ?"
niveau: 1
tags: [fondamentaux, regles, induction]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu vois d'où vient la connaissance dans chacun des deux cas : de la tête
du développeur, ou des exemples. La réponse qui inquiète présente le modèle comme une boîte
magique qui « comprend », ou au contraire comme un simple `if` sans voir ce qui change quand
les données changent.

## Réponse en 30 secondes

Quand j'écris une règle, c'est moi qui fournis la connaissance : je regarde les données,
j'en tire « au-delà de 40 clics par minute, c'est un bot », et je la fige dans le code.
Quand j'entraîne un modèle, je fournis seulement la forme de la règle et une façon de
compter ses erreurs ; un algorithme tire la valeur du seuil d'exemples étiquetés. Le modèle
est donc une fonction dont les paramètres viennent des données. Sur Bot Hunter, les deux
s'effondrent la semaine suivante, parce que les bots ralentissent. La différence, c'est que
le modèle se réentraîne en une commande sur les nouveaux exemples, alors que la règle attend
que quelqu'un la réécrive.

## Comprendre

Prends le détecteur de bots du cas Bot Hunter. La semaine 1 contient 3 000 sessions, dont
121 étiquetées bot par la modération. Tu regardes l'histogramme de la vitesse de clic, tu
vois les bots autour de 60 clics par minute et les humains autour de 7, et tu écris
`if session["clics_par_min"] > 40`. Cette démarche s'appelle déductive : la règle part de ta
connaissance, et le programme exécute ce que tu sais.

La démarche inverse est dite inductive. Tu ne choisis plus 40 ; tu écris un programme qui
essaie chaque seuil possible sur les exemples étiquetés et garde celui qui se trompe le
moins. Une étiquette est la réponse connue d'un exemple, ici bot ou humain. Le résultat de
cet apprentissage s'appelle un modèle : une fonction qui prend une session et rend une
décision, dont les paramètres, ici un seul seuil, ont été tirés des données. La bibliothèque
scikit-learn appelle cette étape `fit`, ajuster, et la décision `predict`, prédire.

```diagram
type: blocks
caption: "Dans la règle, le seuil sort de la tête du développeur ; dans le modèle, il sort des exemples étiquetés."
nodes:
  - {id: dev, label: développeur, sub: "regarde l'histogramme", at: [1, 1], style: ext}
  - {id: regle, label: règle écrite, sub: "clics > 40", at: [2, 1]}
  - {id: ex, label: exemples étiquetés, sub: "3 000 sessions, 121 bots", at: [1, 2], style: store}
  - {id: algo, label: "algorithme (fit)", sub: "essaie chaque seuil", at: [2, 2]}
  - {id: modele, label: modèle, sub: "clics > 47,0", at: [3, 2], style: accent}
edges:
  - dev -> regle: choisit 40
  - ex -> algo
  - algo -> modele: garde le moins fautif
```

Le script de la section suivante compare les deux. La règle à 40 attrape 106 bots sur 121
en semaine 1 et bloque 48 humains. Le modèle, un arbre de décision d'un seul étage, choisit
47,0 et fait moins d'erreurs : 101 bots attrapés, 19 humains bloqués. Il fait mieux que toi
sur les données que tu avais sous les yeux, sans qu'aucune connaissance sur les bots ait été
écrite dans son code.

La semaine 2 rappelle que l'induction n'est pas une garantie. Les bots ont ralenti, et la
règle n'attrape plus que 14 bots sur 181 ; le modèle, entraîné sur une semaine où tous les
bots étaient rapides, en attrape 12. Un modèle n'apprend que ce que ses exemples montrent,
donc il échoue comme la règle quand le monde change. L'avantage de l'induction est ailleurs :
le jour où la modération étiquette de nouveaux exemples, il suffit de relancer `fit`, alors
que la règle attend qu'un humain remarque la panne, comprenne pourquoi et réécrive la
constante.

Garde aussi en tête ce que l'induction ne change pas. Le développeur choisit toujours la
forme de la règle, les colonnes qu'elle regarde et la façon de compter les erreurs. Si la
forme est trop pauvre, aucun apprentissage ne la sauve, et l'épisode [[m1-eveil]] montre
qu'une règle à une seule colonne brute ne peut pas voir les bots ralentis.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_regles.py`, à côté de `commun.py`.
Avant de le lancer, prédis le seuil que le modèle va choisir : plus haut ou plus bas que 40 ?

```python
# La même décision écrite de deux façons : une règle à la main, puis une règle tirée des exemples.
from sklearn.tree import DecisionTreeClassifier

from commun import charge

s1, s2 = charge(1), charge(2)


def bilan(nom, df, dit_bot):
    bots = df["est_bot"] == 1
    print(f"  {nom:10s} {int((dit_bot & bots).sum()):3d} bots attrapés sur {int(bots.sum())}, "
          f"{int((dit_bot & ~bots).sum()):2d} humains bloqués")


print("règle écrite à la main : bot si clics_par_min > 40")
for nom, df in (("semaine 1", s1), ("semaine 2", s2)):
    bilan(nom, df, df["clics_par_min"] > 40)

modele = DecisionTreeClassifier(max_depth=1, random_state=0)
modele.fit(s1[["clics_par_min"]], s1["est_bot"])          # le seuil vient des exemples
print(f"modèle appris sur la semaine 1 : bot si clics_par_min > {modele.tree_.threshold[0]}")
for nom, df in (("semaine 1", s1), ("semaine 2", s2)):
    bilan(nom, df, modele.predict(df[["clics_par_min"]]) == 1)
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_regles.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
règle écrite à la main : bot si clics_par_min > 40
  semaine 1  106 bots attrapés sur 121, 48 humains bloqués
  semaine 2   14 bots attrapés sur 181, 48 humains bloqués
modèle appris sur la semaine 1 : bot si clics_par_min > 47.0
  semaine 1  101 bots attrapés sur 121, 19 humains bloqués
  semaine 2   12 bots attrapés sur 181, 23 humains bloqués
```

Le modèle place le seuil plus haut que toi : il accepte de rater cinq bots de plus pour
bloquer 29 humains de moins, parce qu'il donne le même poids à chaque session, bot ou
humain. En semaine 2, les deux échouent de la même façon.

## Idée reçue

« Un modèle de machine learning comprend les données mieux qu'un humain. » Le modèle de ce
script ne sait rien des bots : il a essayé les coupures entre les 461 vitesses distinctes
de la semaine 1 et gardé celle qui séparait le mieux les deux classes.
Il ne peut pas deviner un comportement absent de ses exemples, et c'est pour cela qu'il
échoue en semaine 2 exactement comme la règle.

## Relances probables

- **Alors pourquoi ne pas garder la règle, puisque les deux échouent ?** Parce que le modèle
  se met à jour en relançant l'apprentissage sur les nouveaux exemples, sans réécrire de code.
  Le guide « Rules of Machine Learning » de Google conseille de commencer par une règle
  simple, puis de passer au modèle quand la règle se complique, voir [[ind-quand-pas-ml]].
- **Comment la machine choisit-elle le seuil ?** Elle essaie chaque valeur vue comme coupure
  et garde celle qui sépare le mieux les deux classes, voir [[ind-seuil-appris]].
- **Le score de la semaine 1 suffit-il à juger le modèle ?** Non : il a été choisi sur ces
  mêmes sessions, donc ce score flatte. Seule la semaine 2 mesure sa capacité à généraliser,
  voir [[ind-generaliser]].

## Sources

- #link https://scikit-learn.org/stable/glossary.html#term-inductive — scikit-learn, glossaire, « inductive » : l'apprentissage inductif construit à partir des données un modèle qu'on applique ensuite à de nouveaux cas.
- #link https://scikit-learn.org/stable/glossary.html#term-fit — scikit-learn, glossaire, « fit » : la méthode qui ajuste un estimateur sur des données.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.DecisionTreeClassifier.html — scikit-learn, `DecisionTreeClassifier` : `max_depth` limite la profondeur de l'arbre, et l'attribut `tree_` expose les seuils appris.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_3_choose_machine_learning_over_a_complex_heuristic — Google, « Rules of Machine Learning », règle 3 : préférer un modèle appris à une heuristique complexe, plus facile à mettre à jour et à maintenir.
