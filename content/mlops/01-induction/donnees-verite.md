---
id: ind-donnees-verite
titre: "En quoi les données sont-elles la source de vérité, et quand mentent-elles ?"
niveau: 3
tags: [donnees, etiquettes, qualite]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut savoir si tu sais que le modèle hérite de tout ce que contiennent les données,
erreurs comprises, et si tu sais nommer les façons dont elles trompent. La réponse attendue
cite au moins les étiquettes fausses, l'échantillon qui ne couvre pas tous les cas et le
monde qui change. La réponse qui inquiète cherche toujours l'erreur dans l'algorithme et
jamais dans la table.

## Réponse en 30 secondes

Un modèle supervisé n'a pas d'autre accès au monde que ses exemples étiquetés : ce qu'ils
disent, il l'apprend, et ce qu'ils taisent, il l'ignore. Les données mentent de trois façons.
Les étiquettes peuvent être fausses : sur Bot Hunter, la modération se trompe sur onze
sessions par semaine, et un arbre sans limite les apprend toutes. L'échantillon peut ne pas
couvrir un cas : la semaine 1 ne contient aucun bot lent ni furtif, et une forêt entraînée
dessus n'en attrape aucun. Et le monde change après la collecte. D'où une règle pratique :
quand un modèle se trompe, je regarde d'abord les données, puis le modèle.

## Comprendre

Prends les 3 000 sessions de la semaine 1 de Bot Hunter. Chaque session porte une
étiquette, `est_bot`, posée par une équipe de modération. Ce jeu étant synthétique, on
connaît aussi la vérité, la colonne `profil` du générateur, qu'aucune plateforme réelle ne
possède. La comparaison des deux montre que la modération a étiqueté bot six humains et
humain cinq bots. Ces onze erreurs sont dans les exemples, et rien ne les distingue des
autres pour le modèle.

Le premier mensonge est donc l'étiquette fausse. Un modèle supervisé apprend la fonction
qui va des mesures à l'étiquette, pas au monde. S'il est assez souple, comme un arbre de
décision sans limite de profondeur, il ajoute des questions jusqu'à reproduire chaque
étiquette, y compris les fausses : la question [[ind-generaliser]] montre un arbre qui
recopie les six erreurs de son échantillon d'apprentissage. Les erreurs faussent aussi la
mesure. Le script montre qu'une règle sur la régularité du rythme bloque, en semaine 2,
cinq sessions étiquetées humaines : ce sont cinq bots lents que la modération avait ratés.
Compté contre l'étiquette, le modèle est puni pour avoir eu raison.

```diagram
type: blocks
caption: "Le modèle ne voit le monde qu'à travers les étiquettes ; tout ce qui les déforme passe dans le modèle."
nodes:
  - {id: monde, label: le monde, sub: "bots et humains réels", at: [1, 1], style: ext}
  - {id: modo, label: modération, sub: "11 erreurs par semaine", at: [2, 1]}
  - {id: table, label: exemples étiquetés, sub: "semaine 1, sans furtif", at: [3, 1], style: store}
  - {id: modele, label: modèle, sub: "apprend la table", at: [3, 2], style: accent}
  - {id: lundi, label: semaine suivante, sub: "bots lents, furtifs", at: [1, 2], style: ext}
edges:
  - monde -> modo: observe
  - modo -> table: étiquette
  - table -> modele: fit
  - lundi -> modele: predict
```

Le deuxième mensonge est l'échantillon qui ne couvre pas tous les cas. La semaine 1 ne
contient que des bots rapides. Entraîne sur elle une forêt aléatoire, qui fait la moyenne
des avis de cent arbres de décision : en semaine 2, elle attrape les quinze bots rapides,
mais aucun des 120 bots lents ni des 45 bots furtifs. Ce n'est pas un défaut de la forêt : aucun exemple ne
lui a montré qu'un bot pouvait cliquer lentement. Les données ne mentent pas par ce
qu'elles disent, mais par ce qu'elles ne contiennent pas.

Le troisième mensonge vient du temps. Une table est une photographie : les bots de la
semaine 2 ont changé de comportement après la collecte, et les sessions d'humains sur écran
tactile sont passées de 420 à 1 050. Même des étiquettes parfaites sur la semaine 1 décriraient un monde qui
n'existe plus. L'épisode [[m5-usine]] apprend à le détecter.

Ces trois mensonges ont une conséquence de méthode. Quand un modèle déçoit, la première
enquête porte sur les données : qui a posé les étiquettes, avec quel taux d'erreur, sur
quelle période, avec quels cas absents. Changer d'algorithme ne corrige aucune de ces trois
causes. Le guide « Rules of Machine Learning » de Google va dans ce sens : ses premières
règles demandent d'attendre d'avoir des données, de mesurer avant de modéliser, puis de
soigner l'infrastructure de la première chaîne avant de sophistiquer le modèle.

## Vérifie-le toi-même

Enregistre ce script sous `lab/mlops/scenarios/ind_verite.py`. Avant de le lancer, prédis
combien des 45 bots furtifs la forêt de la semaine 1 classera bot.

```python
# L'étiquette contre la vérité du générateur : où la modération se trompe, et ce que le modèle en fait.
from sklearn.ensemble import RandomForestClassifier

from commun import COMPORTEMENT, ajoute_regularite, charge

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
for numero, df in ((1, s1), (2, s2)):
    vrai_bot = df["profil"].str.startswith("bot_")
    print(f"semaine {numero} : {int((~vrai_bot & (df['est_bot'] == 1)).sum())} humains étiquetés bot, "
          f"{int((vrai_bot & (df['est_bot'] == 0)).sum())} bots étiquetés humains")

# La règle sur la régularité, apprise sur la semaine 1 : qui sont ses « humains bloqués » ?
signale = s2["regularite"] <= 0.368
bloques = s2[signale & (s2["est_bot"] == 0)]
print(f"règle regularite <= 0.368, semaine 2 : {len(bloques)} « humains bloqués », profils :",
      bloques["profil"].value_counts().to_dict())

# Une forêt apprise sur la semaine 1, où aucun bot furtif n'existe.
foret = RandomForestClassifier(random_state=0).fit(s1[COMPORTEMENT], s1["est_bot"])
p = foret.predict(s2[COMPORTEMENT])
for profil in ("bot_rapide", "bot_lent", "bot_furtif"):
    lot = s2["profil"] == profil
    print(f"forêt de la semaine 1, {profil:10s} : {int(p[lot].sum()):3d} classées bot sur {int(lot.sum())}")
```

`COMPORTEMENT`, défini dans `commun.py`, désigne les quatre mesures de comportement : vitesse
de clic, intervalle moyen, écart-type des intervalles et linéarité de la souris.
`regularite` est l'écart-type des intervalles divisé par leur moyenne, la feature construite
de [[ind-adversaire]].

```bash
lab/mlops/py.sh lab/mlops/scenarios/ind_verite.py
```

- `py.sh` : lance le script dans un conteneur jetable du labo ; le chemin est relatif à la racine du dépôt.

```console
semaine 1 : 6 humains étiquetés bot, 5 bots étiquetés humains
semaine 2 : 6 humains étiquetés bot, 5 bots étiquetés humains
règle regularite <= 0.368, semaine 2 : 5 « humains bloqués », profils : {'bot_lent': 5}
forêt de la semaine 1, bot_rapide :  15 classées bot sur 15
forêt de la semaine 1, bot_lent   :   0 classées bot sur 120
forêt de la semaine 1, bot_furtif :   0 classées bot sur 45
```

Onze erreurs sur 3 000 sessions, c'est moins de 0,4 %. Mais ramenées aux 121 bots de la
semaine 1, les cinq bots étiquetés humains représentent 4 % des bots : assez pour plafonner
tout score honnête.

## Idée reçue

« Avec assez de données, les erreurs d'étiquette s'annulent. » Plus de données étiquetées
par la même modération apporte plus d'erreurs, dans la même proportion. Le générateur de
Bot Hunter tire ses erreurs au hasard, et elles ne sont pourtant pas symétriques : 4 % des
bots rapides ou lents sont étiquetés humains, contre 0,2 % des humains étiquetés bot. Un modèle souple les
apprend une à une, quelle que soit la taille du jeu, et la mesure les compte contre lui.

## Relances probables

- **Comment trouver les étiquettes fausses sans connaître la vérité ?** En regardant les
  désaccords : les sessions que le modèle classe avec assurance contre leur étiquette. Sur
  Bot Hunter, quatre des cinq « humains » bloqués par une forêt sont des bots mal étiquetés,
  comme le montre l'épisode [[m2a-supervise]].
- **Comment savoir qu'un cas manque dans l'échantillon ?** Un modèle supervisé ne peut pas
  le dire. Un modèle sans étiquette qui cherche des groupes inhabituels le peut, voir
  [[ind-supervise-non-supervise]].
- **Que faire des erreurs d'étiquette trouvées ?** Les corriger dans la source, puis
  réentraîner et remesurer, en gardant la trace de la version des étiquettes utilisée.

## Sources

- #link https://developers.google.com/machine-learning/glossary#label — Google, glossaire du machine learning, « label » : en apprentissage supervisé, l'étiquette est la partie « réponse » ou « résultat » d'un exemple.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml — Google, « Rules of Machine Learning » : règle 1, ne pas utiliser le machine learning avant d'avoir des données ; règle 2, concevoir les métriques d'abord ; phase I, soigner l'infrastructure de la première chaîne et garder un premier modèle simple.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, `RandomForestClassifier` : une forêt combine les prédictions de plusieurs arbres de décision, 100 par défaut.
