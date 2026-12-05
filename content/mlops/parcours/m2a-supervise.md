---
id: m2a-supervise
module: 2A
titre: "Le duel : la droite qui s'explique contre la forêt qui gagne"
resume: "Sur les mêmes sessions, une régression logistique et une forêt aléatoire : la forêt attrape plus de bots, mais quand un utilisateur bloqué demande pourquoi, elle n'a pas de réponse."
objectifs:
  - "Découper un jeu en apprentissage et test, et dire pourquoi on ne juge jamais un modèle sur les exemples qu'il a appris."
  - "Entraîner une régression logistique et une forêt aléatoire avec scikit-learn, et lire leurs frontières de décision dans un plan à deux colonnes."
  - "Expliquer une décision de la régression logistique colonne par colonne, à partir de ses coefficients."
  - "Mesurer ce qui compte pour un modèle quelconque avec l'importance par permutation."
  - "Énoncer en mots le compromis entre performance et interprétabilité, et le théorème No Free Lunch."
prerequis: [m1-eveil]
livrable: "Une fiche de choix de modèle imprimée par un script : les deux modèles, leurs scores, les colonnes qui comptent, la décision et sa raison."
questions_critiques: [4]
---

## L'expérience

Le premier épisode, [[m1-eveil]], s'est arrêté sur une promesse. Une règle à une seule colonne, même tirée des exemples par une boucle, ne voit qu'une direction à la fois, alors que les bots se distinguent par une combinaison de mesures. Il faut donc un programme qui combine plusieurs colonnes à la fois, et qui choisisse lui-même comment les combiner à partir des sessions étiquetées de la semaine 1.

scikit-learn, la bibliothèque Python d'apprentissage automatique installée dans le conteneur de labo, en propose des dizaines. Tu vas en opposer deux, choisis parce qu'ils sont aux deux bouts du spectre. La **régression logistique** est un modèle simple : il additionne les colonnes avec un poids pour chacune et compare le total à zéro. La forêt aléatoire est un modèle complexe : elle fait voter deux cents arbres de `if` imbriqués, construits chacun sur un tirage différent des exemples. Les deux sections suivantes diront ce qu'il y a dedans ; pour l'instant, tu les lances.

Tu pars de deux colonnes seulement, `clics_par_min` et `linearite_souris`, parce qu'un plan à deux axes se dessine et qu'un modèle à deux colonnes se regarde. La linéarité de la souris vaut 1 quand le pointeur va en ligne droite, comme le fait un script, et descend vers 0 quand la main hésite.

Avant d'entraîner quoi que ce soit, tu coupes la semaine 1 en deux paquets. Le **jeu d'apprentissage**, 70 % des sessions, est celui que le modèle voit avec leurs étiquettes. Le **jeu de test**, les 30 % restants, est mis de côté et ne sert qu'à le juger à la fin. La raison tient en une image : juger un modèle sur les sessions qu'il a apprises revient à corriger soi-même sa copie avec le corrigé sous les yeux. C'est exactement la limite que tu as vue dans le premier épisode, où la règle était choisie et jugée sur la même semaine. La question [[sup-train-test]] reprend ce découpage, sa proportion et le rôle de la graine.

Le découpage est tiré au hasard, mais **stratifié** : la fonction garde la même part de bots dans les deux paquets, 4 % de chaque côté, pour que le test ne tombe pas par malchance sur trois bots seulement ; [[sup-stratifier]] chiffre ce que la stratification évite. Le paramètre `random_state=42` fixe le tirage, pour que tu obtiennes les mêmes paquets que le labo à chaque lancement. Enregistre le script suivant dans un dossier `mes-scripts/` à la racine du dépôt.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
y = s1["est_bot"]
DEUX = ["clics_par_min", "linearite_souris"]
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]

for colonnes in (DEUX, QUATRE):
    X = s1[colonnes]
    X_app, X_test, y_app, y_test = train_test_split(
        X, y, test_size=0.3, stratify=y, random_state=42)
    print(f"{len(colonnes)} colonnes : apprentissage {len(X_app)}, test {len(X_test)} "
          f"dont {y_test.sum()} bots")
    modeles = {
        "logistique": make_pipeline(StandardScaler(), LogisticRegression()),
        "forêt": RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0),
    }
    for nom, modele in modeles.items():
        p = modele.fit(X_app, y_app).predict(X_test)
        attrapes = ((p == 1) & (y_test == 1)).sum()
        bloques = ((p == 1) & (y_test == 0)).sum()
        print(f"  {nom:10s} bots attrapés {attrapes}/{y_test.sum()}, humains bloqués {bloques}, "
              f"exactitude {(p == y_test).mean():.1%}")
    cv = StratifiedKFold(5, shuffle=True, random_state=0)
    for nom, modele in modeles.items():
        f1 = cross_val_score(modele, X, y, cv=cv, scoring="f1")
        print(f"  {nom:10s} F1 moyen sur 5 découpages : {f1.mean():.3f}")
```

```bash
lab/mlops/py.sh mes-scripts/duel.py
```

```console
2 colonnes : apprentissage 2100, test 900 dont 36 bots
  logistique bots attrapés 30/36, humains bloqués 6, exactitude 98.7%
  forêt      bots attrapés 34/36, humains bloqués 4, exactitude 99.3%
  logistique F1 moyen sur 5 découpages : 0.844
  forêt      F1 moyen sur 5 découpages : 0.923
4 colonnes : apprentissage 2100, test 900 dont 36 bots
  logistique bots attrapés 32/36, humains bloqués 5, exactitude 99.0%
  forêt      bots attrapés 35/36, humains bloqués 5, exactitude 99.3%
  logistique F1 moyen sur 5 découpages : 0.883
  forêt      F1 moyen sur 5 découpages : 0.946
```

Lis d'abord le bloc à deux colonnes. Sur les 36 bots du jeu de test, la logistique en attrape 30 et bloque 6 humains ; la forêt en attrape 34 et bloque 4 humains. Le modèle complexe fait mieux dans les deux sens, sur des sessions qu'aucun des deux n'avait vues.

La ligne « exactitude » est la part de bonnes réponses, appelée accuracy dans la documentation : 98,7 % contre 99,3 %. L'écart paraît minuscule alors qu'il représente quatre bots de plus attrapés sur 36. Garde ce malaise pour l'épisode [[m3-performance]], qui montrera pourquoi ce chiffre flatteur cache presque tout quand les bots ne sont que 4 % des sessions.

Les lignes « F1 moyen sur 5 découpages » répondent à une autre inquiétude : un seul découpage peut avoir eu de la chance. La fonction `cross_val_score` coupe la semaine 1 en cinq paquets, entraîne cinq fois le modèle en gardant chaque fois un paquet différent pour le test, et donne la moyenne des cinq notes. Ce procédé s'appelle la validation croisée ; le même épisode le détaille. La note, le F1, est un score de 0 à 1 qui monte quand on attrape plus de bots et qu'on bloque moins d'humains, 1 voulant dire aucune erreur. Cet épisode en donne aussi la formule ; ici, tu lis seulement que la forêt fait 0,923 et la logistique 0,844.

Avec les quatre mesures de comportement, les deux modèles progressent et l'écart demeure : 0,946 pour la forêt, 0,883 pour la logistique. Sur le test, la forêt attrape 35 bots sur 36, et les deux bloquent 5 humains. Chaque colonne ajoutée est un axe de plus : un modèle à quatre colonnes travaille dans un espace à quatre dimensions, que personne ne sait dessiner. C'est pour cela que les scènes de l'épisode restent sur deux colonnes, alors que les modèles candidats à la production en utilisent quatre.

La scène suivante entraîne les deux modèles sur les mêmes 70 % de la semaine 1 que le script, et colore le plan selon ce que chacun prédit. Une **frontière de décision** est la ligne qui sépare, dans ce plan, la zone où le modèle répond « bot » de celle où il répond « humain ».

```scene
type: frontiere-2d
id: m2a-duel-frontieres
donnees: semaine1
x: clics_par_min
y: linearite_souris
couleur: est_bot
normalisation: standard
modeles:
  - {type: logistique, libelle: "régression logistique", colonnes: [clics_par_min, linearite_souris], entraine_sur: 1}
  - {type: foret, n_estimators: 200, min_samples_leaf: 3, libelle: "forêt aléatoire, 200 arbres", colonnes: [clics_par_min, linearite_souris], entraine_sur: 1}
caption: "À gauche, la logistique coupe le plan d'une seule droite ; à droite, la forêt découpe des zones en escalier qui épousent le coin occupé par les bots rapides. Les colonnes sont centrées-réduites, comme dans le labo, où la logistique passe par StandardScaler. La scène juge sur le même jeu de test que le script, 30 bots sur 36 contre 34, d'où un F1 de 0,833 contre 0,919 sur ces 900 sessions ; le 0,844 contre 0,923 de la sortie est la moyenne des cinq découpages de la validation croisée."
description: "Deux panneaux côte à côte, vitesse de clic en abscisse et linéarité de la souris en ordonnée, semaine 1 ; le fond de chaque panneau est coloré selon la classe prédite par le modèle, régression logistique à gauche et forêt aléatoire à droite, et les points des sessions sont colorés selon leur étiquette."
```

Regarde le coin en haut à droite, où vivent les bots rapides : vite, et en ligne presque droite. Au-dessus et à gauche, les humains sur écran tactile ont une linéarité proche de 1, mais cliquent lentement ; plus bas, les gros cliqueurs cliquent vite, mais avec une main qui hésite. La droite de la logistique coupe forcément un peu des deux ; les zones de la forêt contournent le coin. C'est le résultat gratifiant de l'épisode : sans écrire une seule règle, tu as obtenu un détecteur qui attrape 34 bots sur 36 sur des sessions neuves.

## Le choc

La forêt part en production. Le lendemain, un message arrive au support : « Mon compte a été bloqué comme robot. Je suis un humain. Pourquoi moi ? » La session en cause porte le numéro 4813635, et elle fait partie du jeu de test de la semaine 1.

Pour comprendre la situation, il faut savoir d'où viennent les étiquettes. La colonne `est_bot` vient de l'équipe de modération, qui se trompe parfois. Le générateur du jeu Bot Hunter connaît, lui, la vérité de chaque session, rangée dans la colonne `profil` : en production, tu n'aurais jamais cette colonne, et elle ne sert jamais de variable. Ici, elle permet de vérifier qui a raison.

Sur le jeu de test à quatre mesures, la forêt bloque cinq sessions que la modération avait étiquetées humaines. Avant de lancer le script, fais deux prédictions. Sur ces cinq plaintes possibles, combien viennent de vrais humains ? Et pour la session 4813635, que pourras-tu répondre à la personne avec la forêt, puis avec la logistique ?

```scene
type: frontiere-2d
id: m2a-pourquoi-moi
donnees: semaine1
x: clics_par_min
y: linearite_souris
couleur: est_bot
normalisation: standard
modeles:
  - {type: logistique, libelle: "régression logistique", colonnes: [clics_par_min, linearite_souris], entraine_sur: 1}
  - {type: foret, n_estimators: 200, min_samples_leaf: 3, libelle: "forêt aléatoire, 200 arbres", colonnes: [clics_par_min, linearite_souris], entraine_sur: 1}
surligne: {filtre: {session_id: 4813635}, libelle: "la session 4813635", bouton: false}
revele:
  bouton: "Qui la forêt a-t-elle bloqué ?"
  couleur: profil
  texte: "Au labo, sur les 5 sessions étiquetées humaines que la forêt à quatre mesures bloque, 4 sont des bot_rapide que la modération avait ratés. Le seul vrai humain est la session 4813635, un gros_cliqueur : la forêt lui donne une probabilité de bot de 0,55, la logistique de 0,27."
caption: "La session 4813635, entourée, se trouve près du coin des bots rapides, là où les deux frontières hésitent. Le plan ne montre que deux des quatre mesures : ces frontières sont celles des modèles à deux colonnes, pas celle de la forêt à quatre mesures qui a bloqué la session. Prédis d'abord combien des cinq sessions bloquées sont de vrais humains, puis appuie sur le bouton pour colorer les sessions par leur vrai profil."
description: "Les deux frontières de décision du duel, logistique et forêt, dans le plan vitesse de clic et linéarité de la souris de la semaine 1, avec la session 4813635 entourée ; un bouton colore ensuite les points selon le profil réel donné par le générateur."
```

```python
import json

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X_app, X_test, y_app, y_test = train_test_split(
    s1[QUATRE], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
logistique = make_pipeline(StandardScaler(), LogisticRegression()).fit(X_app, y_app)
foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0).fit(X_app, y_app)

bloques = X_test.index[(foret.predict(X_test) == 1) & (y_test == 0)]
print(f"humains (selon l'étiquette) bloqués par la forêt : {len(bloques)}")
print(s1.loc[bloques, ["session_id", "profil"]].to_string(index=False))

x = X_test[s1.loc[X_test.index, "session_id"] == 4813635]
print("\nsession 4813635 :", x.to_string(index=False, header=False), "(colonnes dans l'ordre de QUATRE)")
votes = sum(int(arbre.predict(x.to_numpy())[0]) for arbre in foret.estimators_)
print(f"forêt      : P(bot) = {foret.predict_proba(x)[0, 1]:.2f}, {votes} arbres sur 200 votent bot")

centre, modele = logistique[0], logistique[1]
z = centre.transform(x)[0]
print(f"logistique : P(bot) = {logistique.predict_proba(x)[0, 1]:.2f}")
print(f"  {'départ (b)':26s} {modele.intercept_[0]:+.3f}")
for col, zi, wi in zip(QUATRE, z, modele.coef_[0]):
    print(f"  {col:26s} {zi:+.2f} écarts-types x poids {wi:+.3f} = {zi * wi:+.3f}")
score = modele.intercept_[0] + (z * modele.coef_[0]).sum()
print(f"  score {score:+.3f}, sigmoïde 1 / (1 + e^(-score)) = {1 / (1 + np.exp(-score)):.2f}")
```

```console
humains (selon l'étiquette) bloqués par la forêt : 5
 session_id        profil
    4817697    bot_rapide
    4810042    bot_rapide
    4813635 gros_cliqueur
    4814869    bot_rapide
    4814885    bot_rapide

session 4813635 : 37.3 384 196 0.843 (colonnes dans l'ordre de QUATRE)
forêt      : P(bot) = 0.55, 109 arbres sur 200 votent bot
logistique : P(bot) = 0.27
  départ (b)                 -7.263
  clics_par_min              +1.79 écarts-types x poids +1.653 = +2.958
  intervalle_moyen_ms        -1.32 écarts-types x poids -0.309 = +0.408
  intervalle_ecart_type_ms   -1.17 écarts-types x poids -0.932 = +1.092
  linearite_souris           +1.19 écarts-types x poids +1.523 = +1.806
  score -0.998, sigmoïde 1 / (1 + e^(-score)) = 0.27
```

Le premier tableau défait une idée reçue : sur les cinq sessions étiquetées humaines que la forêt bloque, quatre sont des bots rapides que la modération avait laissés passer. La forêt avait raison contre l'étiquette. Le seul vrai humain bloqué est la session 4813635, un gros cliqueur qui fait 37,3 clics par minute avec une trajectoire assez droite, à 0,843.

Pour cette personne, voici tout ce que la forêt peut dire : elle lui donne une probabilité d'être un bot de 0,55, et 109 arbres sur 200 ont voté bot. C'est un score, pas une raison, et il se tient à 0,05 du seuil de 0,5 : quelques arbres de moins, et la personne n'était pas bloquée. Aucun des 200 arbres ne raisonne comme les autres, et la réponse « une petite majorité de mes arbres pense que tu es un robot » ne se défend devant personne, ni devant l'utilisateur ni devant toi.

La logistique, elle, ne bloque pas cette session : elle lui donne 0,27. Surtout, elle peut dire pourquoi, ligne par ligne. Elle part d'un score de −7,263, ajoute +2,958 parce que la vitesse est à 1,79 écart-type au-dessus de la moyenne, +1,806 pour la trajectoire droite, +1,092 pour des intervalles réguliers et +0,408 pour des intervalles courts, et finit à −0,998. Le total reste sous zéro, donc la réponse est « humain ». Tu peux répondre au support quelle colonne a pesé combien.

Le script suivant met côte à côte, sur les deux colonnes du plan, ce que chaque modèle donne à lire quand on ouvre le capot.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.tree import export_text

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
DEUX = ["clics_par_min", "linearite_souris"]
X, y = s1[DEUX], s1["est_bot"]

logistique = make_pipeline(StandardScaler(), LogisticRegression()).fit(X, y)
b, (w1, w2) = logistique[1].intercept_[0], logistique[1].coef_[0]
print("logistique : tout le modèle tient en trois nombres")
print(f"  score = {b:+.3f} {w1:+.3f} x vitesse_cr {w2:+.3f} x linéarité_cr ; bot si score > 0")

foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0).fit(X, y)
arbres = foret.estimators_
print(f"\nforêt : {len(arbres)} arbres, {sum(a.tree_.node_count for a in arbres)} nœuds au total")
print(f"  profondeur : de {min(a.get_depth() for a in arbres)} à {max(a.get_depth() for a in arbres)}"
      f" niveaux de if selon l'arbre")
print("  le premier arbre, ses trois premiers niveaux :")
print(export_text(arbres[0], feature_names=DEUX, max_depth=2, decimals=3))
```

```console
logistique : tout le modèle tient en trois nombres
  score = -6.583 +1.958 x vitesse_cr +1.223 x linéarité_cr ; bot si score > 0

forêt : 200 arbres, 9514 nœuds au total
  profondeur : de 5 à 12 niveaux de if selon l'arbre
  le premier arbre, ses trois premiers niveaux :
|--- clics_par_min <= 45.150
|   |--- linearite_souris <= 0.897
|   |   |--- clics_par_min <= 33.650
|   |   |   |--- truncated branch of depth 5
|   |   |--- clics_par_min >  33.650
|   |   |   |--- truncated branch of depth 2
|   |--- linearite_souris >  0.897
|   |   |--- clics_par_min <= 36.000
|   |   |   |--- class: 0.0
|   |   |--- clics_par_min >  36.000
|   |   |   |--- truncated branch of depth 3
|--- clics_par_min >  45.150
|   |--- clics_par_min <= 71.400
|   |   |--- linearite_souris <= 0.812
|   |   |   |--- class: 0.0
|   |   |--- linearite_souris >  0.812
|   |   |   |--- truncated branch of depth 6
|   |--- clics_par_min >  71.400
|   |   |--- class: 1.0
```

Toute la logistique à deux colonnes tient en une ligne de trois nombres : un point de départ de −6,583, un poids de +1,958 pour la vitesse, un poids de +1,223 pour la linéarité. Ce script apprend sur toute la semaine 1 ; la scène du duel, qui apprend sur les 70 % du découpage, affiche des poids voisins, −6,517, +1,975 et +1,201. La forêt, elle, contient 200 arbres de 5 à 12 niveaux de profondeur, soit 9514 nœuds de décision au total. Le premier arbre, coupé à trois niveaux, se lit encore ; c'est l'ensemble qui ne se lit plus, et c'est l'ensemble qui décide.

Voilà le choc. Le modèle le plus performant est aussi celui qui ne sait pas justifier une seule de ses décisions. Il a raison quatre fois sur cinq contre l'étiquette, mais tu ne sais pas laquelle des cinq plaintes est fondée sans aller chercher une vérité que la production ne te donne pas.

## La théorie

Le choc pose quatre questions. Pourquoi la logistique peut-elle détailler sa décision ? Pourquoi la forêt ne le peut-elle pas ? Pourquoi la forêt gagne-t-elle quand même ? Et faut-il en conclure qu'elle est meilleure ? Chaque paragraphe qui suit répond à l'une d'elles, et à rien d'autre.

### Ce que calcule la régression logistique

La régression logistique commence par une étape que tu as lancée sans la voir : `StandardScaler`, qui centre et réduit chaque colonne. **Centrer-réduire** veut dire remplacer chaque valeur par son écart à la moyenne de la colonne, compté en écarts-types. Une vitesse « +1,79 » est donc une vitesse supérieure à la moyenne de 1,79 écart-type. Cela met les colonnes sur la même échelle, ce qui rend les poids comparables entre eux ; l'épisode [[m4-donnees]] expliquera pourquoi certains modèles en ont absolument besoin.

Le modèle calcule ensuite un score, qui est une somme pondérée. En mots : le score vaut un point de départ, plus le poids de la vitesse multiplié par la vitesse centrée-réduite, plus le poids de la linéarité multiplié par la linéarité centrée-réduite, et ainsi de suite pour chaque colonne. En symboles, score = b + w₁ × x₁ + w₂ × x₂ + …, où b est le point de départ, appelé ordonnée à l'origine, chaque wᵢ un poids et chaque xᵢ une colonne centrée-réduite. Les poids s'appellent les **coefficients** du modèle : c'est ce que l'entraînement cherche.

Le score peut valoir n'importe quel nombre. Pour en faire une probabilité, le modèle le passe dans la sigmoïde, une courbe en forme de S qui ramène tout nombre entre 0 et 1. Sa formule est p = 1 / (1 + e^(−score)), où e vaut environ 2,718. En mots : un score très négatif donne une probabilité proche de 0, un score nul donne exactement 0,5, un score très positif donne une probabilité proche de 1. La dernière ligne du script « pourquoi moi » fait ce calcul à la main : un score de −0,998 donne 0,27.

Le modèle répond « bot » quand la probabilité dépasse 0,5, c'est-à-dire quand le score dépasse zéro. Dans le plan à deux colonnes, l'ensemble des points où le score vaut exactement zéro forme une droite : c'est la frontière de la scène, et elle ne peut pas être autre chose qu'une droite. Le modèle est simple au sens strict : il ne sait dessiner qu'une coupure rectiligne. La question [[sup-logistique]] reprend cette mécanique, de la somme pondérée au seuil.

Un coefficient se lit directement. Son signe dit dans quel sens la colonne pousse : positif vers bot, négatif vers humain. Sa taille, sur des colonnes centrées-réduites, dit de combien le score bouge quand la colonne monte d'un écart-type. Dans le modèle à deux colonnes, la vitesse pèse +1,958 et la linéarité +1,223 : les deux poussent vers bot, la vitesse plus fort. C'est pour cela que la logistique peut répondre au support : sa décision est une addition que tout le monde peut refaire. Cette lecture a deux pièges, l'unité des colonnes et les colonnes corrélées, que [[sup-coefficients]] détaille.

L'entraînement choisit b et les poids qui donnent les meilleures probabilités sur le jeu d'apprentissage. scikit-learn ajoute par défaut un frein qui empêche les poids de grandir sans limite, réglé par le paramètre `C`, qui vaut 1.0 dans `LogisticRegression().get_params()`. L'épisode [[m3-performance]] explique ce frein, la régularisation. Le paramètre `penalty`, qu'on voit dans beaucoup d'exemples en ligne, est déprécié depuis scikit-learn 1.8 : la documentation de la version 1.9.1 demande d'utiliser `C` et `l1_ratio` à la place.

### Ce que calcule la forêt aléatoire

Un arbre de décision est une suite de `if` imbriqués, comme ceux de ta règle du premier épisode, sauf que la machine choisit elle-même la colonne et le seuil de chaque test. À chaque nœud, l'algorithme essaie des coupures et garde celle qui sépare le mieux les bots des humains parmi les sessions arrivées là. La sortie de `export_text` le montre : le premier arbre teste d'abord `clics_par_min <= 45.150`, puis la linéarité, puis de nouveau la vitesse. Au bout d'une branche, une feuille donne la part de bots parmi les sessions d'apprentissage qui y sont tombées. La question [[sup-arbre]] dit sur quel critère l'arbre juge qu'une coupure sépare bien.

Un arbre seul est lisible, la documentation de scikit-learn le range parmi les modèles « boîte blanche ». Mais il est aussi nerveux : il suit chaque recoin du jeu d'apprentissage, si bien qu'un autre tirage des exemples donne un autre arbre. Une **forêt aléatoire** exploite ce défaut. Chaque arbre est construit sur un tirage avec remise des sessions d'apprentissage, où une même session peut sortir plusieurs fois et une autre jamais, et à chaque nœud il ne regarde qu'un sous-ensemble des colonnes tiré au hasard. Les arbres sont donc tous différents, et leurs erreurs aussi.

La forêt combine ensuite les arbres. La documentation de scikit-learn précise un détail qui compte ici : son implémentation fait la moyenne des probabilités des arbres, au lieu de compter des votes comme dans la publication d'origine de Breiman. C'est pour cela que la session 4813635 reçoit 0,55 alors que 109 arbres sur 200, soit 54,5 %, votent bot : chaque arbre donne la part de bots de sa feuille, et la forêt fait la moyenne de ces parts.

Pourquoi combiner tant d'arbres ? Le script suivant mesure le F1 moyen de forêts de 1, 5, 25 et 200 arbres, pour trois tirages du hasard différents.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, cross_val_score

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
X, y = s1[["clics_par_min", "linearite_souris"]], s1["est_bot"]
cv = StratifiedKFold(5, shuffle=True, random_state=0)

print("F1 moyen sur 5 découpages, pour trois tirages du hasard (random_state 0, 1, 2)")
for n in (1, 5, 25, 200):
    f1 = []
    for graine in (0, 1, 2):
        foret = RandomForestClassifier(n_estimators=n, min_samples_leaf=3, random_state=graine)
        f1.append(cross_val_score(foret, X, y, cv=cv, scoring="f1").mean())
    print(f"  {n:3d} arbre(s) : " + "  ".join(f"{v:.3f}" for v in f1)
          + f"   écart entre tirages {max(f1) - min(f1):.3f}")
```

```console
F1 moyen sur 5 découpages, pour trois tirages du hasard (random_state 0, 1, 2)
    1 arbre(s) : 0.888  0.903  0.775   écart entre tirages 0.128
    5 arbre(s) : 0.917  0.915  0.899   écart entre tirages 0.019
   25 arbre(s) : 0.937  0.927  0.928   écart entre tirages 0.009
  200 arbre(s) : 0.923  0.923  0.918   écart entre tirages 0.005
```

Un arbre seul donne 0,888, 0,903 ou 0,775 selon le tirage : sa qualité dépend de la chance. Avec 200 arbres, les trois tirages donnent 0,923, 0,923 et 0,918, et l'écart tombe de 0,128 à 0,005. La moyenne ne rend pas chaque arbre meilleur, elle rend le résultat stable. Note aussi que 25 arbres font ici un peu mieux que 200 : au-delà de quelques dizaines d'arbres, le score cesse de monter et ne fait plus que se stabiliser. La question [[sup-foret]] explique pourquoi des arbres différents font des erreurs que la moyenne efface.

```scene
type: frontiere-2d
id: m2a-foret-arbres
donnees: semaine1
x: clics_par_min
y: linearite_souris
couleur: est_bot
modele: {type: foret, n_estimators: 1, max_depth: null, min_samples_leaf: 3, colonnes: [clics_par_min, linearite_souris], entraine_sur: 1}
curseurs:
  - {param: n_estimators, libelle: "nombre d'arbres", valeurs: [1, 5, 25, 200], valeur: 1}
  - {param: max_depth, libelle: "profondeur maximale", valeurs: [2, 4, 8, null], valeur: null}
caption: "Un arbre seul dessine des rectangles bruités ; en montant à 200 arbres, la frontière se lisse. La scène montre un seul tirage : au labo, avec trois tirages différents, l'écart de F1 passe de 0,128 pour un arbre à 0,005 pour 200."
description: "Plan vitesse de clic contre linéarité de la souris, semaine 1, fond coloré selon la classe prédite par la forêt et points colorés selon l'étiquette ; un curseur règle le nombre d'arbres, de 1 à 200, un autre la profondeur maximale de chaque arbre."
```

Tu as maintenant la réponse à la deuxième question du choc. La décision de la forêt est une moyenne de 200 parcours dans 200 arbres différents, soit 9514 nœuds. Chaque parcours se lit, mais la moyenne n'a pas de raison unique à donner : c'est précisément ce qui la rend stable.

### Pourquoi la forêt gagne ici

La forêt gagne parce que la forme des données lui convient mieux. Le script suivant isole les sessions du test sur lesquelles les deux modèles à deux colonnes se contredisent.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
DEUX = ["clics_par_min", "linearite_souris"]
X_app, X_test, y_app, y_test = train_test_split(
    s1[DEUX], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
logistique = make_pipeline(StandardScaler(), LogisticRegression()).fit(X_app, y_app)
foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0).fit(X_app, y_app)

t = s1.loc[X_test.index, ["session_id"] + DEUX + ["est_bot", "profil"]]
pl, pf = logistique.predict_proba(X_test)[:, 1], foret.predict_proba(X_test)[:, 1]
desaccord = (pl >= 0.5) != (pf >= 0.5)
t["P_logistique"], t["P_foret"] = pl.round(2), pf.round(2)
print(f"sessions du test où les deux modèles se contredisent : {desaccord.sum()}")
print(t[desaccord].to_string(index=False))
print("\nla session 4813635 dans ce plan à deux colonnes :")
print(t[t["session_id"] == 4813635].to_string(index=False))
```

```console
sessions du test où les deux modèles se contredisent : 6
 session_id  clics_par_min  linearite_souris  est_bot        profil  P_logistique  P_foret
    4873021           38.9             0.960        1    bot_rapide          0.32     0.73
    4874849           47.5             0.851        1    bot_rapide          0.48     0.75
    4870261           47.2             0.824        1    bot_rapide          0.43     0.57
    4810590           60.3             0.733        0 gros_cliqueur          0.75     0.19
    4871624           37.7             0.962        1    bot_rapide          0.29     0.53
    4816936           44.9             0.983        0       tactile          0.55     0.29

la session 4813635 dans ce plan à deux colonnes :
 session_id  clics_par_min  linearite_souris  est_bot        profil  P_logistique  P_foret
    4813635           37.3             0.843        0 gros_cliqueur          0.17     0.46
```

Les six désaccords sont tous au bord du coin des bots rapides. Quatre bots rapides parmi les moins rapides, entre 37,7 et 47,5 clics par minute et très droits, sont manqués par la logistique et attrapés par la forêt. Un gros cliqueur à 60,3 clics par minute et un humain tactile très droit à 44,9 sont bloqués par la logistique et laissés passer par la forêt. Les six fois, c'est la forêt qui a raison, parce qu'une droite ne peut pas contourner un coin.

La forme qu'un modèle sait dessiner est une hypothèse qu'il fait sur les données avant même de les voir ; [[sup-frontiere]] apprend à lire cette forme, et à repérer une frontière trop découpée. La logistique suppose que chaque colonne pousse toujours dans le même sens, d'autant plus fort qu'elle s'écarte de la moyenne. La forêt suppose seulement que des sessions voisines se ressemblent ; là où elle n'a pas eu d'exemples, elle se contente de prolonger les zones qu'elle a apprises au bord. Sur la semaine 1, l'hypothèse de la logistique est fausse dans le coin des bots rapides, et c'est tout l'écart entre les deux scores.

La dernière ligne montre que, sur ces deux colonnes seulement, aucun des deux modèles ne bloque la session 4813635 : 0,17 et 0,46. C'est en ajoutant les deux colonnes d'intervalles que la forêt est passée à 0,55. Le modèle le plus riche a vu un motif de plus, et ce motif l'a fait se tromper sur cette personne.

### Expliquer globalement, expliquer localement

L'**interprétabilité** est la capacité d'un humain à comprendre pourquoi un modèle décide ce qu'il décide. Elle a deux étages. L'explication globale répond à « quelles colonnes comptent pour ce modèle, en général ? ». L'explication locale répond à « pourquoi cette session-là ? ». Le support a besoin de la seconde ; l'équipe qui maintient le détecteur a surtout besoin de la première.

La logistique donne les deux. Ses coefficients sont l'explication globale, et le détail de son score pour une session est l'explication locale. La forêt ne donne qu'une explication globale, l'importance des variables : scikit-learn mesure, pour chaque colonne, combien ses coupures ont purifié les nœuds de tous les arbres, une mesure appelée importance par impureté. La correction verra ses limites, et une mesure plus fiable.

Il existe des méthodes qui fabriquent après coup une explication locale pour un modèle opaque ; elles sont hors de ce parcours, et la question [[sup-explication-locale]] en présente deux, avec leurs limites. Cynthia Rudin a défendu en 2019 la position inverse : pour une décision à fort enjeu, mieux vaut un modèle interprétable dès le départ qu'une explication ajoutée à une boîte noire. Bloquer un compte est une décision de ce genre, à une échelle modeste.

### Aucun algorithme n'est le meilleur partout

Faut-il retenir que la forêt est meilleure que la logistique ? Le théorème **No Free Lunch**, « pas de repas gratuit », démontré par David Wolpert en 1996, répond non. Il juge un modèle sur les cas qui ne figuraient pas dans ses exemples d'apprentissage. En mots : si l'on fait la moyenne sur tous les problèmes d'apprentissage possibles, tous également probables, aucun algorithme ne fait mieux qu'un autre sur ces cas jamais vus. Sans hypothèse sur le monde, les exemples vus ne disent rien des cas jamais vus : c'est l'hypothèse que le modèle porte en lui qui répond, et un algorithme ne gagne que si cette hypothèse convient au problème qu'il rencontre.

Ce n'est pas qu'une curiosité de mathématicien. Le script suivant présente aux deux modèles trois sessions fabriquées, qui ne sont pas dans le jeu, plus rapides que tout ce que la semaine 1 contenait. Aucun exemple ne dit ce qu'elles sont : chaque modèle ne peut répondre qu'avec son hypothèse.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
DEUX = ["clics_par_min", "linearite_souris"]
X, y = s1[DEUX], s1["est_bot"]
logistique = make_pipeline(StandardScaler(), LogisticRegression()).fit(X, y)
foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0).fit(X, y)
print(f"vitesse la plus haute vue en semaine 1 : {X['clics_par_min'].max()} clics par minute")

# Trois sessions fabriquées, plus rapides que tout ce que les modèles ont vu.
neuves = pd.DataFrame([[150, 0.30], [150, 0.60], [150, 0.95]], columns=DEUX)
neuves["P_logistique"] = logistique.predict_proba(neuves[DEUX])[:, 1].round(2)
neuves["P_foret"] = foret.predict_proba(neuves[DEUX])[:, 1].round(2)
print(neuves.to_string(index=False))

# Qui, en semaine 1, est rapide avec une trajectoire hésitante ?
hesitantes = s1[(s1["clics_par_min"] > 45) & (s1["linearite_souris"] < 0.8)]
print("\nsemaine 1, plus de 45 clics par minute et linéarité sous 0,8 :")
print(hesitantes.groupby(["profil", "est_bot"])["clics_par_min"]
      .agg(sessions="size", vitesse_max="max").to_string())
```

```console
vitesse la plus haute vue en semaine 1 : 135.9 clics par minute
 clics_par_min  linearite_souris  P_logistique  P_foret
           150              0.30           1.0     0.20
           150              0.60           1.0     0.18
           150              0.95           1.0     0.90

semaine 1, plus de 45 clics par minute et linéarité sous 0,8 :
                       sessions  vitesse_max
profil        est_bot                       
gros_cliqueur 0              17         70.7
```

À 150 clics par minute, la logistique répond « bot » avec une probabilité de 1,0 dans les trois cas. Sa somme pondérée continue tout droit : plus vite veut toujours dire plus bot. La forêt, elle, répond « humain » dès que la trajectoire n'est pas droite, 0,20 et 0,18. Un arbre ne sait que recopier les feuilles qu'il a apprises : au-delà de 135,9, la vitesse la plus haute jamais vue, la session tombe dans les mêmes feuilles que les sessions rapides connues qui ont la même trajectoire. Or, dans la semaine 1, toutes les sessions rapides à la trajectoire hésitante étaient des gros cliqueurs humains : le dernier tableau en compte 17 au-dessus de 45 clics par minute avec une linéarité sous 0,8, toutes étiquetées humaines, et aucune au-delà de 70,7 clics par minute. Aucun bot rapide n'hésitait. La forêt prolonge cette règle jusqu'à 150.

Qui a raison ? Ni la semaine 1 ni le théorème ne le disent. Si ces sessions sont des scripts qui ajoutent du bruit à leur souris, la logistique a raison, et un tel script passerait la forêt. Si ce sont des humains d'un genre que la semaine 1 ne contenait pas, c'est la forêt qui a raison. C'est ce que dit le No Free Lunch : hors des exemples, chaque hypothèse gagne dans un des mondes possibles et perd dans l'autre, et seules de nouvelles données étiquetées peuvent trancher. La question [[sup-no-free-lunch]] donne l'énoncé exact et la conclusion fausse qu'on en tire souvent.

Sur les sessions de la semaine 1, la forêt gagne ; sur ces trois-là, le gagnant dépend de ce qu'elles sont vraiment. La supériorité de la forêt est un fait mesuré sur ces données, pas une propriété de l'algorithme. Elle se remesure à chaque nouveau jeu, et l'épisode [[m2b-non-supervise]] te montrera des bots que les deux modèles ignorent.

## La correction

La correction ne rend pas la forêt bavarde. Elle fait deux choses : mesurer, pour les deux modèles, ce qui compte vraiment, avec un outil qui marche pour n'importe quel modèle ; puis décider, selon le besoin de Bot Hunter, ce que vaut l'écart de performance.

L'outil s'appelle l'**importance par permutation**. L'idée tient en une phrase : si tu mélanges au hasard les valeurs d'une colonne dans le jeu de test, et que le modèle s'effondre, c'est que cette colonne comptait. La fonction `permutation_importance` mélange chaque colonne 30 fois et mesure la perte moyenne de F1. Elle ne regarde pas l'intérieur du modèle, seulement ses réponses : elle traite la logistique et la forêt de la même façon.

```python
import json

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X_app, X_test, y_app, y_test = train_test_split(
    s1[QUATRE], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
logistique = make_pipeline(StandardScaler(), LogisticRegression()).fit(X_app, y_app)
foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0).fit(X_app, y_app)

t = pd.DataFrame(index=QUATRE)
t["coef_logistique"] = logistique[1].coef_[0].round(3)
t["impurete_foret"] = foret.feature_importances_.round(3)
for nom, modele in (("logistique", logistique), ("foret", foret)):
    r = permutation_importance(modele, X_test, y_test, scoring="f1", n_repeats=30, random_state=0)
    t[f"permut_{nom}"] = r.importances_mean.round(3)
print("permut_* : F1 perdu sur le test quand on mélange la colonne (moyenne de 30 mélanges)")
print(t.sort_values("permut_foret", ascending=False).to_string())
```

```console
permut_* : F1 perdu sur le test quand on mélange la colonne (moyenne de 30 mélanges)
                          coef_logistique  impurete_foret  permut_logistique  permut_foret
clics_par_min                       1.653           0.477              0.824         0.330
linearite_souris                    1.523           0.124              0.265         0.235
intervalle_ecart_type_ms           -0.932           0.311              0.101         0.119
intervalle_moyen_ms                -0.309           0.088              0.034         0.012
```

Les deux colonnes de permutation donnent le même ordre pour les deux modèles : la vitesse d'abord, puis la linéarité, l'écart-type des intervalles et l'intervalle moyen. Mélanger la vitesse fait perdre 0,824 de F1 à la logistique et 0,330 à la forêt, qui s'appuie davantage sur les autres colonnes. Sur ce que le modèle utilise, la forêt n'a donc rien de mystérieux : elle regarde les mêmes signaux que la logistique.

L'importance par impureté de la forêt raconte une autre histoire : elle place l'écart-type des intervalles, à 0,311, loin devant la linéarité, à 0,124. La documentation de scikit-learn explique pourquoi cette mesure trompe. Elle se calcule pendant l'apprentissage, donc elle peut récompenser une colonne qui n'aide pas à prédire des sessions neuves, et elle favorise les colonnes qui prennent beaucoup de valeurs différentes. La permutation, calculée sur le test, n'a pas ces défauts : c'est elle qu'il faut citer. La question [[sup-importance]] reprend les deux mesures et le piège des colonnes à beaucoup de valeurs.

La colonne des coefficients ajoute ce que ni l'une ni l'autre importance ne dit : le sens. La vitesse et la linéarité poussent vers bot, avec +1,653 et +1,523. L'écart-type et l'intervalle moyen poussent vers humain, avec −0,932 et −0,309 : un rythme lent et irrégulier fait humain, un rythme court et régulier fait bot.

```scene
type: barres
id: m2a-importances
donnees: semaine1
modeles:
  - {type: logistique, libelle: "régression logistique", colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris]}
  - {type: foret, n_estimators: 200, min_samples_leaf: 3, libelle: "forêt aléatoire", colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris]}
importance: [coefficients, impurete, permutation]
caption: "Par permutation, les deux modèles mettent les mêmes colonnes en tête, la vitesse puis la linéarité ; l'impureté de la forêt surévalue l'écart-type des intervalles ; seuls les coefficients de la logistique, calculés sur colonnes centrées-réduites, disent dans quel sens chaque colonne pousse. La scène apprend sur les mêmes 70 % que le script ; ses coefficients, +1,65, +1,51, −0,95 et −0,29, diffèrent des siens au centième parce que scikit-learn arrête son calcul à sa tolérance par défaut, alors que le moteur le pousse jusqu'au bout."
description: "Diagrammes en barres des quatre mesures de comportement, triées de la plus forte à la plus faible : coefficients de la régression logistique sur colonnes centrées-réduites, avec leur signe, importance par impureté de la forêt, et importance par permutation des deux modèles sur le jeu de test."
```

Reste la décision, et elle dépend de ce que Bot Hunter fait d'une alerte. Si le détecteur bloque les comptes lui-même, chaque blocage doit pouvoir se justifier, et la personne bloquée a droit à une réponse : la logistique s'impose, et l'écart de F1 de 0,063 est le prix payé pour pouvoir répondre. Si le détecteur se contente de signaler des sessions à l'équipe de modération, qui relit et décide, un humain porte la justification : la forêt s'impose, puisqu'elle signale plus de bots pour autant de fausses alertes. La question [[sup-interpretabilite]] fait de ce choix une méthode : mesurer l'écart réel, puis demander qui doit comprendre la décision.

Remarque que, sur les quatre mesures, les deux modèles bloquent chacun 5 sessions étiquetées humaines au test. La logistique ne bloque donc pas moins de monde, elle bloque autrement : elle laisse passer trois bots de plus, mais pour chacun de ses blocages, elle sait écrire l'addition qui l'a décidé.

Écris maintenant tes deux phrases pour Bot Hunter, une par cas, avec les chiffres de ta sortie. Ce choix n'a pas de bonne réponse unique, et c'est le sens de la question 4 de la matrice. Le module L02 du Labo ML, [[duel-supervise]], te fait refaire ce geste : tu choisis le modèle et ses réglages, et le moteur te signale quand un modèle simple suffit ou quand il manque une forme de frontière.

## Le livrable

Le livrable est un script qui rassemble l'épisode et imprime une fiche de choix. Il prend en argument le besoin, `justifier` ou `signaler`, entraîne les deux modèles sur les quatre mesures, et écrit les scores, les colonnes en tête par permutation, le sens de chaque colonne et la décision.

```python
"""Fiche de choix de modèle pour Bot Hunter : python m2a_duel.py justifier|signaler"""
import json
import sys

import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

BESOIN = sys.argv[1] if len(sys.argv) > 1 else "justifier"
with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
COLS = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X, y = s1[COLS], s1["est_bot"]
X_app, X_test, y_app, y_test = train_test_split(X, y, test_size=0.3, stratify=y, random_state=42)
modeles = {
    "logistique": make_pipeline(StandardScaler(), LogisticRegression()),
    "forêt": RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0),
}
cv = StratifiedKFold(5, shuffle=True, random_state=0)

print(f"FICHE DE CHOIX — Bot Hunter, semaine 1, {len(COLS)} colonnes, besoin : {BESOIN}")
f1 = {}
for nom, m in modeles.items():
    f1[nom] = cross_val_score(m, X, y, cv=cv, scoring="f1").mean()
    p = m.fit(X_app, y_app).predict(X_test)
    r = permutation_importance(m, X_test, y_test, scoring="f1", n_repeats=30, random_state=0)
    tete = [COLS[i] for i in r.importances_mean.argsort()[::-1][:2]]
    print(f"- {nom:10s} F1 (5 découpages) {f1[nom]:.3f} ; test : bots attrapés "
          f"{((p == 1) & (y_test == 1)).sum()}/{y_test.sum()}, humains bloqués "
          f"{((p == 1) & (y_test == 0)).sum()} ; colonnes en tête : {', '.join(tete)}")
sens = modeles["logistique"][1].coef_[0]
print("- sens (logistique) : " + ", ".join(
    f"{c} {'plus grand = plus bot' if w > 0 else 'plus grand = plus humain'}" for c, w in zip(COLS, sens)))
choix = "logistique" if BESOIN == "justifier" else "forêt"
print(f"DÉCISION : {choix} (écart de F1 entre forêt et logistique : {f1['forêt'] - f1['logistique']:.3f})")
print("RAISON : " + ("chaque blocage doit pouvoir s'expliquer colonne par colonne."
                     if choix == "logistique" else
                     "le modèle signale, un humain relit et décide ; on maximise ce qui est signalé."))
```

```bash
lab/mlops/py.sh mes-scripts/m2a_duel.py justifier
```

```console
FICHE DE CHOIX — Bot Hunter, semaine 1, 4 colonnes, besoin : justifier
- logistique F1 (5 découpages) 0.883 ; test : bots attrapés 32/36, humains bloqués 5 ; colonnes en tête : clics_par_min, linearite_souris
- forêt      F1 (5 découpages) 0.946 ; test : bots attrapés 35/36, humains bloqués 5 ; colonnes en tête : clics_par_min, linearite_souris
- sens (logistique) : clics_par_min plus grand = plus bot, intervalle_moyen_ms plus grand = plus humain, intervalle_ecart_type_ms plus grand = plus humain, linearite_souris plus grand = plus bot
DÉCISION : logistique (écart de F1 entre forêt et logistique : 0.063)
RAISON : chaque blocage doit pouvoir s'expliquer colonne par colonne.
```

Avec l'argument `signaler`, seules la première ligne et les deux dernières changent :

```console
FICHE DE CHOIX — Bot Hunter, semaine 1, 4 colonnes, besoin : signaler
[…]
DÉCISION : forêt (écart de F1 entre forêt et logistique : 0.063)
RAISON : le modèle signale, un humain relit et décide ; on maximise ce qui est signalé.
```

La fiche dit tout ce qu'un collègue doit savoir pour contester le choix : les deux scores, le coût de la décision en F1, ce que chaque modèle regarde, et la raison. Le jour où le besoin change, tu relances le script avec l'autre argument au lieu de réécrire le raisonnement.

## Ce que tu sais maintenant demander

La question 4 de la matrice, « simplicité et interprétabilité, ou puissance brute ? », devient pour le détecteur de bots une question de métier avant d'être une question d'algorithme. Qui lira la décision du modèle : une personne bloquée qui demande pourquoi, ou un modérateur qui relit une liste de signalements ? Dans le premier cas, il te faut une explication locale, et la logistique la donne en une addition.

La seconde forme de la question est chiffrée. L'écart entre le modèle simple et le modèle complexe, mesuré sur des sessions jamais vues et par validation croisée, vaut-il ce que tu perds en explication ? Ici, 0,063 de F1 et trois bots de plus sur 36 au test. Et l'importance par permutation te dit si le modèle complexe regarde au moins les mêmes signaux que le simple.

Enfin, le No Free Lunch te laisse une habitude : un modèle qui gagne sur la semaine 1 n'a gagné que sur la semaine 1. Avant de le croire meilleur, demande-toi sur quelles sessions il n'a jamais été jugé, comme ces sessions plus rapides que toutes les autres.

## Sources

- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.train_test_split.html — scikit-learn, `train_test_split` : découpage aléatoire en apprentissage et test, et paramètre `stratify` qui garde la proportion des classes.
- #link https://scikit-learn.org/stable/modules/linear_model.html#logistic-regression — scikit-learn, guide « Linear Models », section « Logistic regression » : probabilités modélisées par une fonction logistique, régularisation appliquée par défaut.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, `LogisticRegression` : `C=1.0` par défaut, inverse de la force de régularisation ; `penalty` déprécié en 1.8, retiré en 1.10, remplacé par `C` et `l1_ratio`.
- #link https://scikit-learn.org/stable/modules/tree.html#decision-trees — scikit-learn, guide « Decision Trees » : des règles if-then-else apprises des données, un modèle « boîte blanche » simple à comprendre et à visualiser.
- #link https://scikit-learn.org/stable/modules/ensemble.html#random-forests-and-other-randomized-tree-ensembles — scikit-learn, guide « Ensembles », section des forêts aléatoires : chaque arbre sur un tirage avec remise, un sous-ensemble aléatoire de colonnes à chaque nœud, et moyenne des probabilités au lieu du vote de la publication de Breiman (2001).
- #link https://scikit-learn.org/stable/modules/generated/sklearn.ensemble.RandomForestClassifier.html — scikit-learn, `RandomForestClassifier` : `n_estimators=100` et `max_features="sqrt"` par défaut, `bootstrap=True`.
- #link https://scikit-learn.org/stable/modules/permutation_importance.html — scikit-learn, guide « Permutation feature importance » : la perte de score quand on mélange une colonne ; l'importance par impureté, calculée sur l'apprentissage, est biaisée vers les colonnes à nombreuses valeurs, ce que la permutation évite.
- #link https://arxiv.org/abs/1811.10154 — Cynthia Rudin, « Stop Explaining Black Box Machine Learning Models for High Stakes Decisions and Use Interpretable Models Instead » (2019) : pour les décisions à fort enjeu, préférer un modèle interprétable à l'explication d'une boîte noire.
- #link https://arxiv.org/abs/2007.10928 — David H. Wolpert, « What is important about the No Free Lunch theorems? » (2020) : sous une distribution uniforme des problèmes d'apprentissage, tous les algorithmes d'induction ont la même performance ; en apprentissage supervisé, cette performance se mesure sur les points absents du jeu d'apprentissage (erreur « off-training-set »).
