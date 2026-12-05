---
id: ind-vocabulaire
titre: "Qu'appelle-t-on exemple, feature et étiquette ?"
niveau: 1
tags: [fondamentaux, vocabulaire, scikit-learn]
verifie: labo
---

## Ce que l'intervieweur cherche

Il vérifie que tu poses les mots sur une vraie table avant de parler d'algorithmes, et que
tu sais ce que scikit-learn attend en entrée. La réponse qui inquiète confond la colonne à
prédire avec les autres, ou laisse dans `X` une colonne que le modèle n'aura jamais en
production.

## Réponse en 30 secondes

Un exemple est une ligne de la table : un cas concret, ici une session de la plateforme.
Une feature, ou variable, est une colonne qui décrit l'exemple et que le modèle a le droit de
regarder, comme la vitesse de clic. L'étiquette est la colonne à prédire, la réponse connue
pour les exemples passés, ici `est_bot`. Dans scikit-learn, les features forment une matrice
`X`, une ligne par exemple et une colonne par feature, et les étiquettes un vecteur `y` de
même longueur. Sur la semaine 1 de Bot Hunter, `X` a la forme 3 000 sur 5, et `y` compte
2 879 zéros et 121 uns.

## Comprendre

Ouvre la table de la semaine 1 de Bot Hunter : 3 000 sessions d'une plateforme en ligne,
une par ligne. Chaque ligne est un exemple, le mot du machine learning pour un cas dont on
veut apprendre quelque chose. Le glossaire de Google le définit comme les valeurs d'une
ligne de features, avec ou sans étiquette.

Les colonnes ne jouent pas toutes le même rôle. `clics_par_min`, `intervalle_moyen_ms`,
`intervalle_ecart_type_ms`, `linearite_souris` et `nb_requetes` décrivent le comportement de
la session : ce sont les features. Le glossaire de scikit-learn appelle feature une colonne
de la matrice de données, aussi nommée attribut ou variable. Une feature est une entrée du
modèle, donc elle doit exister au moment où la session arrive, avant toute enquête.

La colonne `est_bot` est l'étiquette : 1 pour un bot, 0 pour un humain, posée par l'équipe
de modération après examen. C'est la réponse que le modèle doit apprendre à retrouver sans
la voir. On la sort de la table avant l'apprentissage, parce qu'un modèle qui la recevrait
en entrée n'aurait qu'à la recopier.

```diagram
type: blocks
caption: "Une même table se coupe en deux : les colonnes que le modèle regarde, X, et celle qu'il doit retrouver, y."
nodes:
  - {id: table, label: table Bot Hunter, sub: "3 000 lignes = exemples", at: [1, 1], style: store}
  - {id: x, label: "X : features", sub: "3 000 × 5", at: [2, 1]}
  - {id: y, label: "y : étiquette", sub: "est_bot, 3 000 valeurs", at: [2, 2], style: accent}
  - {id: hors, label: hors du modèle, sub: "session_id, profil", at: [1, 2], style: muted}
  - {id: fit, label: "modele.fit(X, y)", at: [3, 1]}
edges:
  - table -> x
  - table -> y
  - table -- hors
  - x -> fit
  - y -> fit
```

Reste les colonnes qui ne sont ni l'une ni l'autre. `session_id` est un numéro de session :
il ne décrit aucun comportement, et l'épisode [[m4-donnees]] montre qu'il trahit l'étiquette
dans ce jeu. `profil` est la vérité du générateur de données, qui n'existe pas dans la vraie
vie : elle sert à comprendre après coup, jamais à décider. La table contient aussi `semaine`,
`debut`, `heure` et `pays`, laissées hors de `X` ici pour s'en tenir aux mesures de
comportement. Choisir les colonnes de `X` est donc une décision, pas une formalité.

Dans le code, scikit-learn suit une convention que tu verras partout. `X`, en majuscule
parce que c'est une matrice, contient une ligne par exemple et une colonne par feature ;
`y`, en minuscule parce que c'est un vecteur, contient une étiquette par exemple, dans le
même ordre. Le glossaire de la bibliothèque appelle la ligne un échantillon, *sample*, et
la colonne à prédire la cible, *target*. Tout modèle s'entraîne ensuite par le même appel,
`modele.fit(X, y)`, et prédit par `modele.predict(X)`, sans `y` cette fois.

Le compte de `y` donne déjà une information capitale : 121 bots sur 3 000 exemples, soit
4 %. Un modèle qui répondrait toujours « humain » aurait raison 96 fois sur 100, sans avoir
rien appris. Retiens ce chiffre : le chapitre sur l'évaluation part de là, et l'épisode
[[m3-performance]] en fait son choc.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_vocabulaire.py`. Avant de le lancer,
prédis la forme de `X` et celle de `y`.

```python
# Le vocabulaire sur la table Bot Hunter : exemples (lignes), features (colonnes), étiquette.
from commun import charge

df = charge(1)
features = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
            "linearite_souris", "nb_requetes"]
X = df[features]          # les features : ce que le modèle a le droit de regarder
y = df["est_bot"]         # l'étiquette : la réponse à retrouver
print(X.head(5).to_string())
print()
print(y.head(5).to_string())
print()
print("forme de X :", X.shape)
print("forme de y :", y.shape)
print("valeurs de y :", y.value_counts().to_dict())
```

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_vocabulaire.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
   clics_par_min  intervalle_moyen_ms  intervalle_ecart_type_ms  linearite_souris  nb_requetes
0            5.9                 6394                      6617             0.141            9
1            4.7                 4165                      4620             0.330           23
2            2.6                 4699                      6754             0.979           20
3           16.5                 7983                      6396             0.665           14
4           12.4                 3703                      3721             0.617           30

0    0
1    0
2    0
3    0
4    0

forme de X : (3000, 5)
forme de y : (3000,)
valeurs de y : {0: 2879, 1: 121}
```

La forme `(3000, 5)` se lit « 3 000 lignes, 5 colonnes ». Celle de `y`, `(3000,)`, n'a
qu'une dimension : une valeur par exemple. Les cinq premières sessions sont toutes humaines,
ce qui est normal quand les bots ne font que 4 % de la semaine.

## Idée reçue

« Plus on met de colonnes dans `X`, mieux le modèle apprend. » Une colonne qui ne sera pas
disponible en production, ou qui porte l'étiquette déguisée, donne un score superbe à
l'entraînement et un modèle inutile ensuite. Sur Bot Hunter, ajouter `session_id` suffit à
obtenir un score parfait qui s'écroule la semaine suivante, comme le montre [[m4-donnees]].

## Relances probables

- **Et quand on n'a pas d'étiquette ?** On ne peut plus prédire une réponse qu'on n'a jamais
  vue, mais on peut chercher des groupes dans `X` seul : c'est l'apprentissage non supervisé,
  voir [[ind-supervise-non-supervise]].
- **L'étiquette est-elle forcément juste ?** Non. La modération de Bot Hunter s'est trompée
  sur une dizaine de sessions par semaine, et le modèle apprend ces erreurs avec le reste,
  voir [[ind-donnees-verite]].
- **Pourquoi décrire les colonnes par leur distribution ?** Parce qu'une moyenne cache la
  forme des valeurs, et c'est la forme qui dit si une colonne sépare les classes, voir
  [[ind-distribution]].

## Sources

- #link https://developers.google.com/machine-learning/glossary#example — Google, glossaire du machine learning, « example » : les valeurs d'une ligne de features, avec éventuellement une étiquette.
- #link https://developers.google.com/machine-learning/glossary#label — Google, glossaire du machine learning, « label » : la partie « réponse » d'un exemple en apprentissage supervisé.
- #link https://scikit-learn.org/stable/glossary.html#term-feature — scikit-learn, glossaire, « feature » : dans une matrice de données, les features sont les colonnes, ailleurs appelées attributs, prédicteurs ou variables indépendantes.
- #link https://scikit-learn.org/stable/glossary.html#term-X — scikit-learn, glossaire, « X » : les données observées à l'entraînement et à la prédiction, en majuscule parce que c'est d'ordinaire une matrice.
- #link https://scikit-learn.org/stable/glossary.html#term-y — scikit-learn, glossaire, « y » : la variable observée à l'entraînement mais indisponible à la prédiction, d'ordinaire la cible.
- #link https://scikit-learn.org/stable/glossary.html#term-sample — scikit-learn, glossaire, « sample » : un échantillon est un vecteur de features, une ligne de `X`.
- #link https://scikit-learn.org/stable/glossary.html#term-target — scikit-learn, glossaire, « target » : la variable à prédire, passée comme `y` à `fit`, aussi appelée label.
- #link https://pandas.pydata.org/docs/reference/api/pandas.DataFrame.shape.html — pandas, « DataFrame.shape » : un tuple qui donne le nombre de lignes puis de colonnes.
