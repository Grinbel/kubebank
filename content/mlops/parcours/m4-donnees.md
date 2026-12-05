---
id: m4-donnees
module: 4
titre: "Le carburant : le F1 parfait qui trichait, et la colonne qui a tout changé"
resume: "En ajoutant le numéro de session, ta forêt atteint un F1 de 1,000 et n'attrape plus aucun bot la semaine suivante ; puis des échelles mal assorties sabotent les modèles à distance, et une seule colonne construite fait passer le F1 de la semaine 2 de 0,146 à 0,812."
objectifs:
  - "Reconnaître une fuite de données, et la chercher dès qu'un score est trop beau."
  - "Expliquer pourquoi l'échelle des colonnes change le résultat d'un modèle à distance, et normaliser correctement."
  - "Construire un Pipeline qui n'apprend ses transformations que sur le jeu d'apprentissage."
  - "Créer une variable utile à partir des données brutes, et mesurer son apport là où il compte."
prerequis: [m3-performance]
livrable: "Un pipeline de préparation de données robuste : colonnes autorisées, test de fuite avant l'apprentissage, colonne construite, mise à l'échelle et modèle dans un seul objet."
questions_critiques: [2]
---

## L'expérience

À la fin de l'épisode précédent, M3 ([[m3-performance]]), ton rapport honnête disait deux choses. Sur des données semblables à la semaine 1, ton modèle est bon ; sur la semaine 2, il rate presque tous les bots. Le réflexe de tout programmeur est alors de donner plus d'informations au modèle. Le fichier contient des colonnes que tu n'as pas encore utilisées : l'heure de début de la session, le pays de l'adresse IP, et le numéro de session lui-même.

Tu reprends la forêt aléatoire de M2A ([[m2a-supervise]]), 200 arbres avec au moins trois sessions par feuille, et tu la juges comme M3 te l'a appris : le F1 moyen d'une validation croisée stratifiée à cinq plis, sur la semaine 1. Tu ajoutes les colonnes une à une, en partant des quatre mesures de comportement. Le pays est un texte, pas un nombre ; le script le transforme en une colonne par pays, une étape que la théorie expliquera plus bas.

Enregistre chaque script de l'épisode à la racine du dépôt, à côté du dossier `lab`, puis lance-le dans le conteneur du labo. Le chemin des données, `content/mlops/donnees/`, est relatif à cette racine, montée sous `/labo` dans le conteneur.

```bash
lab/mlops/py.sh m4_colonnes.py
```

```python
# m4_colonnes.py : on ajoute des colonnes une à une et on mesure le F1 en validation croisée.
import pandas as pd
from sklearn.compose import make_column_transformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
plis = StratifiedKFold(5, shuffle=True, random_state=0)
mesures = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]

essais = [("4 mesures", mesures),
          ("+ nb_requetes", mesures + ["nb_requetes"]),
          ("+ heure", mesures + ["nb_requetes", "heure"]),
          ("+ heure + pays", mesures + ["nb_requetes", "heure", "pays"]),
          ("+ heure + pays + session_id", mesures + ["nb_requetes", "heure", "pays", "session_id"])]

for nom, colonnes in essais:
    foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
    if "pays" in colonnes:  # une colonne par pays, expliqué plus bas
        pays = make_column_transformer((OneHotEncoder(handle_unknown="ignore"), ["pays"]),
                                       remainder="passthrough")
        foret = make_pipeline(pays, foret)
    f1 = cross_val_score(foret, s1[colonnes], s1["est_bot"], cv=plis, scoring="f1")
    print(f"{nom:28s} F1 {f1.mean():.3f}   plis : {' '.join(f'{v:.3f}' for v in f1)}")

# Sur quoi la forêt s'appuie-t-elle, sans l'identifiant ? (importance par impureté, vue en M2A)
colonnes = mesures + ["nb_requetes", "heure"]
foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
foret.fit(s1[colonnes], s1["est_bot"])
for imp, nom in sorted(zip(foret.feature_importances_, colonnes), reverse=True):
    print(f"  importance {nom:26s} {imp:.2f}")
```

```console
4 mesures                    F1 0.946   plis : 0.894 0.980 0.979 0.936 0.941
+ nb_requetes                F1 0.950   plis : 0.894 0.980 0.979 0.957 0.941
+ heure                      F1 0.950   plis : 0.894 0.980 0.979 0.957 0.941
+ heure + pays               F1 0.950   plis : 0.894 0.980 0.979 0.957 0.941
+ heure + pays + session_id  F1 1.000   plis : 1.000 1.000 1.000 1.000 1.000
  importance clics_par_min              0.32
  importance intervalle_ecart_type_ms   0.27
  importance nb_requetes                0.21
  importance linearite_souris           0.11
  importance intervalle_moyen_ms        0.09
  importance heure                      0.01
```

Lis les plis un par un. Le nombre de requêtes fait monter un seul pli, de 0,936 à 0,957. L'heure et le pays ne changent rien, pas même à la troisième décimale : la forêt donne à l'heure une importance de 0,01, autant dire aucune. M3 t'a montré pourquoi la semaine 1 plafonne vers 0,95 : la modération s'est trompée sur onze sessions, et aucun modèle honnête ne devine une erreur d'étiquette.

Puis tu ajoutes `session_id`, et les cinq plis passent à 1,000. Plus aucune erreur, ni bot raté ni humain bloqué, sur aucun des cinq découpages. Après trois épisodes passés à grappiller des centièmes, tu tiens enfin le détecteur parfait, et il t'a suffi d'une colonne qui était déjà dans le fichier.

```scene
type: barres
id: m4-importances-sans-id
donnees: semaine1
modele: {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, libelle: "forêt, sans session_id", colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, heure]}
importance: impurete
caption: "Avant l'identifiant, la forêt s'appuie sur des comportements : la vitesse de clic et l'écart-type des intervalles en tête, l'heure presque à zéro. Le labo, qui apprend sur toute la semaine 1, donne 0,32, 0,27, 0,21 au nombre de requêtes et 0,11 à la linéarité ; la scène, qui apprend sur 70 % de la semaine, affiche 0,319, 0,283, 0,192 et 0,102, dans le même ordre. Garde cet ordre en tête pour la suite."
description: "Diagramme en barres de l'importance par impureté de six colonnes pour une forêt entraînée sur la semaine 1, barres triées de la plus forte à la plus faible."
```

## Le choc

Un score parfait sur un problème réel devrait te mettre mal à l'aise, mais pour l'instant tu as surtout envie de le déployer. Avant de lancer quoi que ce soit, écris deux réponses sur un papier. D'abord : à quoi la forêt se sert-elle de `session_id`, un simple compteur, pour ne plus jamais se tromper ? Ensuite : la semaine 2 compte 181 bots ; combien la forêt avec `session_id` en attrapera-t-elle ?

La scène place chaque session de la semaine 1 selon son numéro, en abscisse, et sa vitesse de clic, en ordonnée. Les points sont gris : tu ne sais pas encore qui est bot. Fais ta prédiction, puis colore.

```scene
type: nuage-2d
id: m4-session-id
donnees: [semaine1, semaine2]
x: session_id
y: clics_par_min
semaine: [1, 2]
couleur: aucune
revele:
  bouton: "Colorer par étiquette"
  couleur: est_bot
  texte: "En semaine 1, tous les bots ont un numéro au-dessus de 4 870 000 et tous les humains un numéro sous 4 820 000 : une coupure verticale suffit. En semaine 2, les numéros des bots se mêlent à ceux des humains, entre 4 830 004 et 4 839 041."
caption: "Prédis d'abord, colore ensuite : en semaine 1, une seule coupure verticale sépare tout ; passe en semaine 2 et regarde ce qu'il reste de cette coupure."
description: "Nuage de points, numéro de session en abscisse et vitesse de clic en ordonnée, d'abord sans couleur ; un bouton colore les points selon l'étiquette, un autre fait passer de la semaine 1 à la semaine 2."
```

Le script vérifie ce que la scène suggère, en deux temps. D'abord, un arbre de décision limité à un seul nœud, c'est-à-dire une seule question, sur la seule colonne `session_id`. Ensuite, la forêt entraînée avec `session_id` sur la semaine 1, envoyée telle quelle sur la semaine 2.

```python
# m4_trop_beau.py : quelle colonne fait tout, et que devient le modèle la semaine suivante ?
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import confusion_matrix, f1_score
from sklearn.tree import DecisionTreeClassifier

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
colonnes = ["session_id", "clics_par_min", "intervalle_moyen_ms",
            "intervalle_ecart_type_ms", "linearite_souris", "nb_requetes"]

# 1. Un arbre d'un seul nœud, sur la seule colonne session_id.
noeud = DecisionTreeClassifier(max_depth=1, random_state=0)
noeud.fit(s1[["session_id"]], s1["est_bot"])
seuil = noeud.tree_.threshold[0]
p = noeud.predict(s1[["session_id"]])
print(f"règle apprise : bot si session_id > {seuil:.1f}")
print(f"semaine 1, cette seule règle : F1 {f1_score(s1['est_bot'], p):.3f}")
for nom, groupe in s1.groupby("est_bot"):
    print(f"  session_id, étiquette {nom} : {groupe.session_id.min()} à {groupe.session_id.max()}")

# 2. La forêt avec session_id : importances, puis la semaine 2.
foret = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
foret.fit(s1[colonnes], s1["est_bot"])
for imp, nom in sorted(zip(foret.feature_importances_, colonnes), reverse=True):
    print(f"  importance {nom:26s} {imp:.2f}")
p2 = foret.predict(s2[colonnes])
(vn, fp), (fn, vp) = confusion_matrix(s2["est_bot"], p2)
print(f"semaine 2 : {vp} bots attrapés sur {vp + fn}, {fp} humains bloqués, "
      f"F1 {f1_score(s2['est_bot'], p2):.3f}")
print(f"session_id de la semaine 2 : {s2.session_id.min()} à {s2.session_id.max()}")
```

```console
règle apprise : bot si session_id > 4844530.0
semaine 1, cette seule règle : F1 1.000
  session_id, étiquette 0 : 4810002 à 4819025
  session_id, étiquette 1 : 4870035 à 4874866
  importance session_id                 0.41
  importance clics_par_min              0.27
  importance intervalle_ecart_type_ms   0.15
  importance nb_requetes                0.09
  importance linearite_souris           0.05
  importance intervalle_moyen_ms        0.03
semaine 2 : 0 bots attrapés sur 181, 0 humains bloqués, F1 0.000
session_id de la semaine 2 : 4830004 à 4839041
```

Une seule question, « le numéro dépasse-t-il 4 844 530 ? », fait un F1 de 1,000 sur la semaine 1. Les sessions étiquetées humaines vont de 4 810 002 à 4 819 025, les sessions étiquetées bot de 4 870 035 à 4 874 866 : deux blocs qui ne se touchent pas. Le seuil appris tombe au milieu du vide qui les sépare.

En production, la même forêt n'attrape **aucun des 181 bots**. Elle ne bloque pas non plus d'humain : elle répond « humain » à tout le monde, ce que M3 appelait le modèle naïf. La raison tient dans la dernière ligne. Les numéros de la semaine 2 vont de 4 830 004 à 4 839 041, tous sous le seuil appris, donc tous du côté « humain ».

Le schéma de données du jeu (`content/mlops/donnees/schema.json`) raconte l'histoire. En semaine 1, les sessions que la modération a confirmées comme bots ont été réimportées depuis son outil, qui leur a donné des numéros d'un bloc à part. Le numéro ne décrit donc pas un comportement : il porte la trace de l'étiquette elle-même, erreurs de la modération comprises. En semaine 2, le flux de production numérote les sessions dans l'ordre d'arrivée, sans rien savoir de l'étiquette. Pourquoi un identifiant ne doit presque jamais servir de variable, même sans histoire de réimport, c'est l'objet de [[data-identifiant]].

```scene
type: barres
id: m4-importances-avec-id
donnees: semaine1
modeles:
  - {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, libelle: "avec session_id", colonnes: [session_id, clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
  - {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, libelle: "sans session_id", colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, heure]}
importance: impurete
caption: "Une colonne qui ne décrit aucun comportement passe en tête des importances : dans le labo, sur toute la semaine 1, session_id prend 0,41, devant la vitesse de clic à 0,27 ; la scène, qui apprend sur 70 % de la semaine, affiche 0,401 pour session_id et 0,265 pour la vitesse de clic."
description: "Deux diagrammes en barres côte à côte, l'importance par impureté de chaque colonne pour la forêt avec puis sans le numéro de session, barres triées de la plus forte à la plus faible."
```

Le premier choc t'a appris à te méfier d'un score trop beau. Le second vient d'un modèle que tu ne connais pas encore, et que M2B ([[m2b-non-supervise]]) a préparé sans le nommer. Les k plus proches voisins, kNN pour *k-nearest neighbors*, classent une session en regardant les k sessions d'apprentissage les plus proches d'elle, au sens de la distance euclidienne de M2B, et en prenant la classe majoritaire parmi elles.

Tu le lances avec k = 5 sur trois colonnes : la vitesse de clic, la linéarité de la souris et l'intervalle moyen entre deux requêtes. Une fois sur les valeurs brutes, une fois sur les valeurs centrées-réduites, la mise à l'échelle que M2A a placée devant la régression logistique. Prédis avant de lancer : est-ce que mettre les colonnes à la même échelle peut changer le score de plus de quelques centièmes ?

```python
# m4_echelle.py : les k plus proches voisins, avec et sans mise à l'échelle.
import pandas as pd
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
plis = StratifiedKFold(5, shuffle=True, random_state=0)
trois = ["clics_par_min", "linearite_souris", "intervalle_moyen_ms"]

for c in trois:
    print(f"{c:20s} de {s1[c].min():g} à {s1[c].max():g}")

essais = [trois, ["clics_par_min", "intervalle_moyen_ms"], ["linearite_souris", "intervalle_moyen_ms"]]
for colonnes in essais:
    brut = KNeighborsClassifier(5)
    echelle = make_pipeline(StandardScaler(), KNeighborsClassifier(5))
    f_brut = cross_val_score(brut, s1[colonnes], s1["est_bot"], cv=plis, scoring="f1").mean()
    f_ech = cross_val_score(echelle, s1[colonnes], s1["est_bot"], cv=plis, scoring="f1").mean()
    print(f"kNN sur {' + '.join(colonnes)}")
    print(f"    brut F1 {f_brut:.3f}   centré-réduit F1 {f_ech:.3f}")

# D'où vient la distance ? Écart au carré entre la 1re session et chacune des autres,
# part de chaque colonne dans la somme, moyennée sur les 2999 paires.
def parts(X):
    d2 = (X - X.iloc[0]) ** 2
    return d2.iloc[1:].div(d2.iloc[1:].sum(axis=1), axis=0).mean()

X = s1[trois]
Z = (X - X.mean()) / X.std(ddof=0)  # ce que fait StandardScaler
for c, b, z in zip(trois, parts(X), parts(Z)):
    print(f"part de {c:20s} dans la distance : brute {100 * b:5.1f} %   centrée-réduite {100 * z:5.1f} %")
```

```console
clics_par_min        de 0.2 à 135.9
linearite_souris     de 0.085 à 1
intervalle_moyen_ms  de 178 à 37235
kNN sur clics_par_min + linearite_souris + intervalle_moyen_ms
    brut F1 0.706   centré-réduit F1 0.934
kNN sur clics_par_min + intervalle_moyen_ms
    brut F1 0.706   centré-réduit F1 0.792
kNN sur linearite_souris + intervalle_moyen_ms
    brut F1 0.200   centré-réduit F1 0.847
part de clics_par_min        dans la distance : brute   0.1 %   centrée-réduite   8.8 %
part de linearite_souris     dans la distance : brute   0.0 %   centrée-réduite  68.7 %
part de intervalle_moyen_ms  dans la distance : brute  99.9 %   centrée-réduite  22.6 %
```

Sur les trois colonnes, le kNN fait 0,706 sur les valeurs brutes et 0,934 une fois les colonnes centrées-réduites : vingt-trois centièmes d'écart pour une seule ligne de préparation. Regarde ensuite la deuxième ligne. Sans la linéarité, le kNN brut fait exactement 0,706, comme avec elle : sur les valeurs brutes, la linéarité ne sert à rien.

La troisième ligne le confirme de façon brutale. La linéarité et l'intervalle moyen, en brut, donnent un F1 de 0,200 ; les mêmes colonnes centrées-réduites, 0,847. Le bas de la sortie dit pourquoi : dans la distance brute, l'intervalle moyen pèse 99,9 %, la linéarité 0,0 %. Ton modèle croit regarder trois colonnes, il n'en voit qu'une.

```scene
type: frontiere-2d
id: m4-knn-echelle
donnees: semaine1
x: linearite_souris
y: intervalle_moyen_ms
couleur: est_bot
normalisation: [aucune, standard]
modele: {type: knn, k: 5, entraine_sur: 1, libelle: "kNN", colonnes: [linearite_souris, intervalle_moyen_ms]}
curseurs:
  - {param: k, libelle: "nombre de voisins k", min: 1, max: 51, pas: 2, valeur: 5}
revele:
  bouton: "Ce que la mise à l'échelle change"
  texte: "En validation croisée sur toute la semaine 1, dans le labo, ce kNN à k = 5 fait F1 0,200 sur les valeurs brutes et 0,847 sur les valeurs centrées-réduites. La scène, qui apprend sur 70 % de la semaine et juge sur les 30 % restants, affiche 0,138 et 0,810 : un autre découpage, le même écart."
caption: "Sans mise à l'échelle, les frontières sont des bandes horizontales : le modèle ne regarde que l'intervalle moyen et ignore la linéarité. Bascule la mise à l'échelle et regarde la frontière se tourner vers l'autre axe."
description: "Plan linéarité de la souris en abscisse contre intervalle moyen entre requêtes en ordonnée, fond coloré selon la classe prédite par un kNN, points des sessions par étiquette ; un bouton active la mise à l'échelle, un curseur règle le nombre de voisins."
```

## La théorie

Deux échecs, deux questions. Pourquoi une colonne a-t-elle pu donner la perfection sur la semaine 1 et zéro sur la semaine 2 ? Et pourquoi un changement d'unité, qui ne change aucune information, fait-il passer un modèle de 0,200 à 0,847 ? La théorie de cet épisode ne contient que ce qu'il faut pour répondre aux deux.

### La fuite de données

La documentation de scikit-learn définit la fuite de données, *data leakage*, ainsi : une information qui ne serait pas disponible au moment de prédire est utilisée pour construire le modèle. Le résultat, dit-elle, est une estimation trop optimiste en validation croisée, puis un modèle moins bon en production. Tu viens de vivre les deux moitiés de la phrase : 1,000 en validation croisée, 0 bot attrapé en production.

Kaufman, Rosset et Perlich, qui ont étudié la question en 2011, décrivent la fuite comme l'introduction dans le modèle d'une information sur la cible qu'il ne devrait pas légitimement avoir. Leur exemple le plus proche du tien vient d'un concours de détection du cancer, la KDD Cup 2008. L'identifiant du patient y prédisait le diagnostic. L'explication avancée par les analystes qu'ils citent : les données venaient de plusieurs sources, chacune numérotée par un bloc de numéros consécutifs, et certaines avaient recruté leurs patientes en connaissant déjà leur diagnostic. C'est ton `session_id`, dix-huit ans plus tôt.

La fuite prend deux formes. La **fuite de cible** est une colonne qui dérive de l'étiquette ou de sa fabrication : ici, le numéro attribué par l'outil de modération après qu'elle a tranché. La contamination entre apprentissage et test est plus discrète : une information du jeu de validation passe dans l'apprentissage, par une transformation calculée sur tout le jeu, par des doublons, ou par la même personne présente des deux côtés. Tu verras la seconde forme dans la partie sur le Pipeline ; [[data-fuite]] reprend les deux formes en une réponse courte.

Pourquoi la validation croisée ne t'a-t-elle pas protégé ? Parce qu'elle découpe la semaine 1 au hasard, et que la fuite existe partout dans la semaine 1. Chaque pli de validation contient des bots numérotés au-dessus de 4 870 000, et chaque pli d'apprentissage aussi. La validation croisée mesure fidèlement la capacité du modèle à lire une information qu'il n'aura plus en production.

### Le réflexe « trop beau pour être vrai »

Un score proche de 100 % sur un problème réel est d'abord une alerte, avant d'être une victoire. Dans ce jeu, les erreurs de la modération plafonnent tout F1 honnête vers 0,95 ; un modèle qui fait mieux que la vérité terrain reproduit forcément les erreurs de l'étiquette, donc il la lit quelque part. Le réflexe tient en deux gestes, que tu as faits dans le choc.

Le premier geste cherche la colonne qui fait tout : l'importance des variables, vue en M2A, puis un arbre d'un seul nœud sur chaque colonne suspecte. Si une seule question sur une seule colonne donne un F1 de 1,000, cette colonne contient la réponse. Le second geste pose, pour chaque colonne, la question que la définition impose : « la connaîtrai-je au moment de prédire, et avec ce sens-là ? ». Le numéro de session existe en production, mais il n'a plus le même sens. La question [[data-trop-beau]] donne l'ordre des vérifications devant un score parfait.

### Pourquoi l'échelle pèse

Le kNN mesure la distance euclidienne de M2B : la racine carrée de la somme des écarts au carré, colonne par colonne. Entre deux sessions, l'écart d'intervalle moyen se compte en milliers de millisecondes, l'écart de linéarité en dixièmes. Au carré, le premier vaut des millions, le second des centièmes : la somme est l'intervalle, à 99,9 %. La documentation de scikit-learn le dit en termes généraux : une colonne dont la variance a des ordres de grandeur de plus que les autres peut dominer et empêcher le modèle d'apprendre des autres.

Les arbres et les forêts n'y sont pas sensibles. Un nœud pose une question « la colonne est-elle au-dessus de ce seuil ? », et changer l'unité de la colonne ne fait que déplacer le seuil : les mêmes sessions partent du même côté ; [[data-arbres-echelle]] le vérifie sur l'arbre de M3. Les modèles à distance, kNN et k-means de M2B, y sont très sensibles. La régression logistique de M2A est entre les deux, pour deux raisons que le script suivant rend visibles.

```python
# m4_logistique.py : la régression logistique sur des colonnes brutes, puis centrées-réduites.
import warnings

import pandas as pd
from sklearn.exceptions import ConvergenceWarning
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
plis = StratifiedKFold(5, shuffle=True, random_state=0)
cinq = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]
reglages = LogisticRegression().get_params()
print(f"par défaut : solver={reglages['solver']}  max_iter={reglages['max_iter']}  C={reglages['C']}")

for nom, modele in (("brute", LogisticRegression()),
                    ("centrée-réduite", make_pipeline(StandardScaler(), LogisticRegression()))):
    with warnings.catch_warnings(record=True) as alertes:
        warnings.simplefilter("always", ConvergenceWarning)
        f1 = cross_val_score(modele, s1[cinq], s1["est_bot"], cv=plis, scoring="f1")
        modele.fit(s1[cinq], s1["est_bot"])  # une fois de plus, sur toute la semaine 1
    n = sum(issubclass(a.category, ConvergenceWarning) for a in alertes)
    iterations = modele[-1].n_iter_[0] if nom != "brute" else modele.n_iter_[0]
    print(f"{nom:16s} F1 {f1.mean():.3f}   ConvergenceWarning : {n} sur 6 ajustements   "
          f"itérations sur la semaine 1 : {iterations}")
    if n:
        print("    " + str(next(a.message for a in alertes)).splitlines()[0])
```

```console
par défaut : solver=lbfgs  max_iter=100  C=1.0
brute            F1 0.876   ConvergenceWarning : 1 sur 6 ajustements   itérations sur la semaine 1 : 90
    lbfgs failed to converge after 100 iteration(s) (status=1):
centrée-réduite  F1 0.902   ConvergenceWarning : 0 sur 6 ajustements   itérations sur la semaine 1 : 15
```

La première raison est la recherche des coefficients. La logistique ne les calcule pas d'un coup : son solveur par défaut, `lbfgs`, part d'une valeur de départ et avance pas à pas en suivant la pente de l'erreur, comme une bille qui descend vers le fond d'une vallée. C'est l'idée de la descente de gradient, le gradient étant la direction de la plus forte pente. Quand une colonne se compte en milliers et une autre en dixièmes, la vallée devient un ravin long et étroit, et chaque pas qui convient à une direction est trop grand ou trop petit pour l'autre.

La sortie montre ce ravin. Sur les colonnes brutes, le solveur a besoin de 90 pas sur toute la semaine 1, et sur l'un des six ajustements il atteint la limite de 100 pas sans être arrivé : c'est l'avertissement `ConvergenceWarning`. Centrées-réduites, les mêmes colonnes ne demandent que 15 pas. Le F1 suit, de 0,876 à 0,902, un effet réel mais bien plus faible que sur le kNN.

La seconde raison est la régularisation de M3. Le paramètre C limite la taille des coefficients, sans savoir dans quelle unité chaque colonne est exprimée. Le coefficient d'une colonne en millisecondes est naturellement minuscule, celui d'une colonne entre 0 et 1 naturellement grand : la même pénalité les traite donc de façon inégale. La documentation de scikit-learn cite précisément les régularisations des modèles linéaires parmi les éléments qui supposent des colonnes centrées et de variances comparables. La question [[data-echelle]] montre ce que la mise à l'échelle fait aux coefficients eux-mêmes.

### StandardScaler et MinMaxScaler

Mettre à l'échelle, c'est appliquer à chaque colonne une même transformation simple qui rend les colonnes comparables. `StandardScaler` centre et réduit : il retire à chaque valeur la moyenne de la colonne, puis divise par son écart-type. En mots, une valeur devient « à combien d'écarts-types de la moyenne je me trouve » ; la colonne a ensuite une moyenne de 0 et un écart-type de 1.

`MinMaxScaler` ramène chaque colonne entre 0 et 1 : il retire le minimum, puis divise par l'écart entre le maximum et le minimum. En mots, une valeur devient « où je me situe entre la plus petite et la plus grande ». Les deux ont l'air équivalents, jusqu'au jour où une valeur extrême arrive. Le script les applique à l'intervalle moyen, puis ajoute une seule session absurde : un onglet resté ouvert, dix minutes entre deux requêtes.

```python
# m4_scalers.py : ce que font StandardScaler et MinMaxScaler, et ce qu'une valeur extrême leur fait.
import numpy as np
import pandas as pd
from sklearn.preprocessing import MinMaxScaler, StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
x = s1[["intervalle_moyen_ms"]].to_numpy(dtype=float)
print(f"brut : moyenne {x.mean():.0f} ms, écart-type {x.std():.0f} ms, "
      f"médiane {np.median(x):.0f}, de {x.min():.0f} à {x.max():.0f}")

def resume(nom, scaler, donnees):
    z = scaler.fit_transform(donnees)[:3000]  # on ne regarde que les 3000 vraies sessions
    print(f"  {nom:15s} médiane {np.median(z):6.3f}   de {z.min():6.3f} à {z.max():6.3f}   "
          f"moitié centrale dans un intervalle de largeur "
          f"{np.percentile(z, 75) - np.percentile(z, 25):.3f}")

print("les 3000 sessions de la semaine 1")
resume("StandardScaler", StandardScaler(), x)
resume("MinMaxScaler", MinMaxScaler(), x)

aberrante = np.vstack([x, [[600_000.0]]])  # un onglet resté ouvert : 10 minutes entre deux requêtes
print("les mêmes, plus une session à 600000 ms")
resume("StandardScaler", StandardScaler(), aberrante)
resume("MinMaxScaler", MinMaxScaler(), aberrante)
```

```console
brut : moyenne 5388 ms, écart-type 3782 ms, médiane 4748, de 178 à 37235
les 3000 sessions de la semaine 1
  StandardScaler  médiane -0.169   de -1.378 à  8.420   moitié centrale dans un intervalle de largeur 1.117
  MinMaxScaler    médiane  0.123   de  0.000 à  1.000   moitié centrale dans un intervalle de largeur 0.114
les mêmes, plus une session à 600000 ms
  StandardScaler  médiane -0.073   de -0.471 à  2.754   moitié centrale dans un intervalle de largeur 0.367
  MinMaxScaler    médiane  0.008   de  0.000 à  0.062   moitié centrale dans un intervalle de largeur 0.007
```

La moitié centrale des sessions, celle qui va du quart le plus bas au quart le plus haut, tient sur une largeur de 0,114 après `MinMaxScaler`. Une seule session aberrante sur 3001 la fait tomber à 0,007, seize fois moins : toutes les vraies sessions sont écrasées contre 0, et la colonne ne distingue plus personne. `StandardScaler` souffre aussi, de 1,117 à 0,367, mais ne perd qu'un facteur trois là où `MinMaxScaler` perd un facteur seize. La documentation de scikit-learn propose `RobustScaler` quand les données contiennent beaucoup de valeurs extrêmes ; dans ce parcours, centrer-réduire suffit. Le choix entre les deux, selon le modèle et les données, est l'objet de [[data-standard-ou-minmax]].

```scene
type: histogramme
id: m4-scalers
donnees: semaine1
x: intervalle_moyen_ms
normalisation: [aucune, standard, minmax]
extreme: {valeur: 600000, bouton: "Ajouter une session à 600 000 ms"}
caption: "Ajoute la session aberrante en mode MinMax : toute la bosse s'écrase contre 0, la moitié centrale passe d'une largeur de 0,114 à 0,007 dans le labo. Centrer-réduire résiste mieux, sans être immunisé."
description: "Histogramme de l'intervalle moyen entre requêtes sur la semaine 1, en valeurs brutes, centrées-réduites ou ramenées entre 0 et 1 selon un bouton ; un second bouton ajoute une session extrême à 600 000 millisecondes."
```

### Le Pipeline : n'apprendre que sur l'apprentissage

Un scaler apprend quelque chose : la moyenne et l'écart-type de chaque colonne, ou son minimum et son maximum. Comme un modèle, il a une méthode `fit` qui apprend et une méthode `transform` qui applique. La documentation de scikit-learn pose la règle sans détour : ces statistiques doivent être apprises sur le jeu d'apprentissage seulement, jamais sur le jeu de test, sinon une information du test influence le modèle. C'est la contamination, la seconde forme de fuite.

Le piège classique consiste à centrer-réduire tout le fichier au début, puis à lancer la validation croisée sur le résultat. Dans chaque pli, le scaler a alors vu les sessions qui serviront à juger. Le `Pipeline` règle le problème par construction : il enchaîne transformations et modèle en un seul objet, et chaque appel à `fit` ajuste toute la chaîne sur les seules données d'apprentissage du pli ; [[data-pipeline]] détaille cette garantie. Le script mesure ce que la faute coûte ici.

```python
# m4_contamination.py : le scaler ajusté avant le découpage, contre le Pipeline.
import pandas as pd
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
plis = StratifiedKFold(5, shuffle=True, random_state=0)
trois = ["clics_par_min", "linearite_souris", "intervalle_moyen_ms"]
y = s1["est_bot"]

# Faute de méthode : moyenne et écart-type calculés sur les 3000 sessions,
# donc aussi sur celles qui serviront à juger dans chaque pli.
X_tout = StandardScaler().fit_transform(s1[trois])
avant = cross_val_score(KNeighborsClassifier(5), X_tout, y, cv=plis, scoring="f1")

# Bonne méthode : le scaler fait partie du modèle, il est ajusté dans chaque pli
# sur les 2400 sessions d'apprentissage seulement.
pipe = make_pipeline(StandardScaler(), KNeighborsClassifier(5))
dedans = cross_val_score(pipe, s1[trois], y, cv=plis, scoring="f1")

print(f"scaler ajusté avant le découpage   F1 {avant.mean():.4f}")
print(f"scaler dans le Pipeline            F1 {dedans.mean():.4f}")

# Pourquoi si peu d'écart : la moyenne apprise sur 2400 ou 3000 sessions.
for i, (app, _) in enumerate(plis.split(s1, y), 1):
    m = s1[trois].iloc[app].mean()
    print(f"pli {i} : moyenne d'intervalle_moyen_ms apprise {m['intervalle_moyen_ms']:.0f} ms"
          f" (sur les 3000 : {s1['intervalle_moyen_ms'].mean():.0f})")
```

```console
scaler ajusté avant le découpage   F1 0.9338
scaler dans le Pipeline            F1 0.9338
pli 1 : moyenne d'intervalle_moyen_ms apprise 5357 ms (sur les 3000 : 5388)
pli 2 : moyenne d'intervalle_moyen_ms apprise 5413 ms (sur les 3000 : 5388)
pli 3 : moyenne d'intervalle_moyen_ms apprise 5366 ms (sur les 3000 : 5388)
pli 4 : moyenne d'intervalle_moyen_ms apprise 5379 ms (sur les 3000 : 5388)
pli 5 : moyenne d'intervalle_moyen_ms apprise 5427 ms (sur les 3000 : 5388)
```

Les deux F1 sont identiques au dix-millième. Avec 3000 sessions, la moyenne apprise sans le pli de validation ne s'écarte que de quelques dizaines de millisecondes de celle des 3000 : le scaler contaminé et le scaler propre font presque la même transformation. Ici, la faute ne coûte rien de mesurable, et c'est exactement pour cela qu'on ne la détecte jamais au score. On l'évite par construction, parce qu'elle coûte dès que l'étape apprise est plus gourmande que deux statistiques par colonne.

La documentation de scikit-learn en donne un exemple, que le script suivant rejoue dans le labo. Les étiquettes sont tirées à pile ou face, donc aucun modèle honnête ne peut dépasser une exactitude d'environ 0,5. L'étape apprise est une sélection de variables, qui garde les 25 colonnes les plus liées à l'étiquette parmi 10 000 colonnes de bruit.

```python
# m4_selection.py : la même faute, sur une étape plus gourmande (exemple de la documentation).
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_selection import SelectKBest
from sklearn.metrics import accuracy_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline

rng = np.random.RandomState(42)
X = rng.standard_normal((200, 10000))  # 200 lignes, 10 000 colonnes de bruit pur
y = rng.choice(2, 200)                 # étiquettes tirées à pile ou face

# Faute : on garde les 25 colonnes les plus liées à y, calculées sur TOUTES les lignes.
X_sel = SelectKBest(k=25).fit_transform(X, y)
Xa, Xt, ya, yt = train_test_split(X_sel, y, random_state=42)
gbc = HistGradientBoostingClassifier(random_state=1).fit(Xa, ya)
print(f"sélection avant le découpage   exactitude {accuracy_score(yt, gbc.predict(Xt)):.2f}")

# Bonne méthode : la sélection fait partie du Pipeline, ajustée sur l'apprentissage seul.
Xa, Xt, ya, yt = train_test_split(X, y, random_state=42)
pipe = make_pipeline(SelectKBest(k=25), HistGradientBoostingClassifier(random_state=1))
print(f"sélection dans le Pipeline     exactitude {accuracy_score(yt, pipe.fit(Xa, ya).predict(Xt)):.2f}")
```

```console
sélection avant le découpage   exactitude 0.76
sélection dans le Pipeline     exactitude 0.50
```

Sur du bruit pur, la faute fabrique 0,76 d'exactitude ; le Pipeline rend le 0,50 attendu. La sélection a choisi, sur toutes les lignes, les colonnes qui par hasard collaient le mieux aux étiquettes du test : le modèle avait la réponse avant de commencer. Petit jeu, étape gourmande : c'est là que la contamination coûte. Sur Bot Hunter elle ne coûte rien, et tu écris quand même le Pipeline, parce que le jour où elle coûtera, aucun score ne te préviendra.

### L'encodage one-hot

Un modèle de scikit-learn ne mange que des nombres, et `pays` contient des codes comme `FR` ou `SN`. Remplacer chaque pays par un entier, 0 pour la Belgique et 5 pour la France, inventerait un ordre : le modèle croirait que la France est « plus grande » que la Belgique, et qu'un pays numéroté 3 est entre les deux. La documentation de scikit-learn le dit ainsi : les estimateurs interpréteraient les catégories comme ordonnées, ce qui n'est souvent pas souhaité.

L'encodage one-hot crée à la place une colonne par pays, qui vaut 1 pour ce pays et 0 pour tous les autres. Reste le cas que la production finira par t'envoyer : un pays absent de l'apprentissage.

```python
# m4_onehot.py : une colonne par pays, et un pays jamais vu.
import pandas as pd
from sklearn.preprocessing import OneHotEncoder

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
print(f"handle_unknown par défaut : {OneHotEncoder().get_params()['handle_unknown']}")

enc = OneHotEncoder(handle_unknown="ignore", sparse_output=False)
enc.fit(s1[["pays"]])
print("colonnes créées :", " ".join(enc.get_feature_names_out()))

demandes = pd.DataFrame({"pays": ["FR", "SN", "JP"]})  # JP n'existe pas dans la semaine 1
for pays, ligne in zip(demandes["pays"], enc.transform(demandes)):
    print(f"  {pays} -> {ligne.astype(int)}")

strict = OneHotEncoder().fit(s1[["pays"]])
try:
    strict.transform(demandes)
except ValueError as e:
    print(f"réglage par défaut : ValueError: {e}")
```

```console
handle_unknown par défaut : error
colonnes créées : pays_BE pays_CA pays_CH pays_DE pays_DZ pays_FR pays_IE pays_MA pays_NL pays_SG pays_SN pays_TN pays_US
  FR -> [0 0 0 0 0 1 0 0 0 0 0 0 0]
  SN -> [0 0 0 0 0 0 0 0 0 0 1 0 0]
  JP -> [0 0 0 0 0 0 0 0 0 0 0 0 0]
réglage par défaut : ValueError: Found unknown categories ['JP'] in column 0 during transform
```

Treize pays, treize colonnes. Avec `handle_unknown="ignore"`, le Japon, jamais vu, devient une ligne de zéros, et le modèle décide sur les autres colonnes. Avec le réglage par défaut, `error`, la même demande lève une `ValueError` : en production, c'est une requête refusée parce qu'un utilisateur s'est connecté depuis un pays nouveau. Ce que l'encodeur apprend, la liste des pays, est lui aussi une statistique : il appartient donc au Pipeline, comme le scaler. La question [[data-categorielles]] compare le one-hot aux autres façons de donner le pays à un modèle.

### Construire une colonne

L'arbre de M3 ratait les bots lents de la semaine 2 parce que rien, dans les colonnes brutes, ne les distinguait des humains au doigt : vitesse humaine, lignes droites comme sur un écran tactile. M1 ([[m1-eveil]]) avait pourtant dessiné une piste, une droite penchée dans le plan de l'intervalle moyen et de son écart-type. Le feature engineering, la construction de variables, consiste à transformer cette intuition en colonne ; [[data-feature-engineering]] dit à quoi se reconnaît une bonne colonne construite.

Un script régulier envoie ses requêtes comme un métronome : l'écart-type de ses intervalles est petit par rapport à leur moyenne, qu'il soit rapide ou lent. Un humain est irrégulier, et son écart-type est du même ordre que sa moyenne. La colonne `regularite` divise donc l'écart-type par la moyenne ; les statisticiens appellent ce rapport le coefficient de variation. Il n'a pas d'unité : la régularité d'un métronome ne dépend pas de sa vitesse.

```python
# m4_regularite.py : une colonne construite, la régularité du rythme des requêtes.
import pandas as pd


def ajoute_regularite(df):
    """Écart-type / moyenne des temps entre requêtes, sans unité :
    autour de 0,2 = rythme d'horloge, autour de 1 = rythme humain irrégulier."""
    df = df.copy()
    df["regularite"] = (df["intervalle_ecart_type_ms"] / df["intervalle_moyen_ms"]).round(3)
    return df


s1 = ajoute_regularite(pd.read_csv("content/mlops/donnees/semaine1.csv"))
s2 = ajoute_regularite(pd.read_csv("content/mlops/donnees/semaine2.csv"))

print("médianes par profil   écart-type (ms)      regularite")
print("                      sem. 1   sem. 2     sem. 1   sem. 2")
for profil in ["bureau", "gros_cliqueur", "tactile", "bot_rapide", "bot_lent", "bot_furtif"]:
    v = []
    for d in (s1, s2):
        g = d[d["profil"] == profil]
        v.append((g["intervalle_ecart_type_ms"].median(), g["regularite"].median()))
    print(f"{profil:20s} {v[0][0]:7.0f}  {v[1][0]:7.0f}    {v[0][1]:7.2f}  {v[1][1]:7.2f}")
```

```console
médianes par profil   écart-type (ms)      regularite
                      sem. 1   sem. 2     sem. 1   sem. 2
bureau                  5261     5312       1.01     0.99
gros_cliqueur            544      544       0.73     0.75
tactile                 6578     6702       1.12     1.11
bot_rapide               172      138       0.18     0.18
bot_lent                 nan      998        nan     0.17
bot_furtif               nan     5729        nan     0.94
```

La colonne `profil` est la vérité du générateur : elle ne sert jamais de variable, seulement à comprendre. Les `nan` signalent un profil absent de la semaine 1. Regarde l'écart-type brut des bots lents, 998 ms : il tombe entre celui des gros cliqueurs, 544, et celui des humains de bureau, 5261. Aucun seuil sur cette colonne ne les isole, et la semaine 1, qui ne contenait aucun bot lent, n'a montré au modèle que les 172 ms des bots rapides.

Divisé par la moyenne, tout change. Bots rapides et bots lents ont la même régularité, 0,18 et 0,17, alors que les médianes des humains vont de 0,73 à 1,12 en semaine 1 et de 0,75 à 1,11 en semaine 2. La colonne décrit ce qu'est un bot scripté, pas sa vitesse : le script ralenti de la semaine 2 a changé de vitesse, pas de nature. Les bots furtifs, eux, restent à 0,94, au milieu des humains, parce qu'ils rejouent une vraie session humaine ; c'est le travail du non-supervisé de M2B.

```scene
type: histogramme
id: m4-regularite
donnees: [semaine1, semaine2]
x: regularite
semaine: [1, 2]
couleur: profil
cote: gauche
curseurs:
  - {param: seuil, libelle: "seuil de régularité, bot en dessous", min: 0, max: 2.5, pas: 0.01, valeur: 0.37}
caption: "En semaine 2, bots rapides et bots lents tombent dans la même bosse vers 0,18, loin des humains, dont `m4_regularite.py` relève des médianes de 0,75 à 1,11 ; les furtifs, de médiane 0,94 dans le labo, restent mêlés aux humains. Déplace le seuil et compte qui passe."
description: "Histogramme de la régularité du rythme des requêtes, une couleur par profil, avec une ligne verticale pour le seuil sous lequel la règle crie au bot ; un bouton fait passer de la semaine 1 à la semaine 2."
```

### Découper selon la réalité

Reste la leçon la plus générale du choc. La validation croisée au hasard suppose que les sessions sont indépendantes, et que la production ressemble à un pli tiré au hasard dans le passé. Ni l'un ni l'autre n'est vrai ici. La fuite par `session_id` n'est apparue qu'au moment de juger le modèle sur des données plus récentes que celles de l'apprentissage, la semaine 2.

scikit-learn fournit deux découpages pour coller à la réalité. `TimeSeriesSplit` découpe dans l'ordre du temps : chaque pli d'apprentissage précède son pli de test, parce qu'on prédit toujours le futur avec le passé. `GroupKFold` garde ensemble les lignes d'un même groupe, un patient, un utilisateur, une machine : la documentation explique qu'on veut savoir si le modèle généralise à des groupes jamais vus, et non s'il reconnaît un groupe déjà croisé. Le parcours garde son découpage simple, apprendre sur la semaine 1 et juger sur la semaine 2, qui est un découpage temporel. La question [[data-decoupage-temps-groupe]] rejoue les deux découpages sur Bot Hunter.

Ce que cette théorie laisse de côté pour l'instant : la surveillance d'un modèle en production, qui est le sujet de M5 ([[m5-usine]]) ; la sélection automatique de variables, hors parcours ; les valeurs manquantes, que ce jeu n'a pas.

## La correction

La réparation tient en trois gestes : retirer ce qui fuit, choisir les colonnes pour une raison écrite, construire celle qui manque. Le premier geste est une ligne de code ; les deux autres demandent de répondre, colonne par colonne, à la question du réflexe « trop beau ».

| Colonne | Connue au moment de prédire ? | Décrit un comportement que le bot ne change pas facilement ? | Décision |
|---|---|---|---|
| `session_id` | oui, mais avec un autre sens qu'en semaine 1 | non : c'est un compteur qui portait l'étiquette | retirée, fuite de cible |
| `debut`, `semaine` | oui | non : un instant précis ne se reproduit pas, et la semaine est constante dans l'apprentissage | retirées |
| `heure` | oui | non : un script choisit son heure | à mesurer |
| `pays` | oui | non : un proxy résidentiel choisit le pays | à mesurer |
| les cinq mesures | oui, calculées sur la session | oui, en partie | gardées |
| `regularite` | oui, calculée à partir de deux mesures | oui : un rythme d'horloge se voit quelle que soit la vitesse | construite |
| `profil`, `est_bot` | non : c'est la vérité et l'étiquette | sans objet | jamais des variables |

Tu as vu dans l'expérience que l'heure et le pays n'apportaient rien sur la semaine 1. La question devient : coûtent-elles quelque chose sur la semaine 2, une fois la colonne construite ajoutée ? Le script compare la forêt sur les cinq mesures et `regularite`, avec et sans ces deux colonnes, et compte d'où viennent les bots étiquetés de chaque semaine. Il ajoute un témoin, `bruit` : une fausse heure tirée au hasard, qui ne contient aucune information. Pour chaque version, il donne aussi la probabilité d'être un bot que la forêt accorde en moyenne aux bots lents.

```python
# m4_adversaire.py : heure et pays n'apportaient rien en semaine 1 ; et en semaine 2 ?
import numpy as np
import pandas as pd
from sklearn.compose import make_column_transformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder

s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
rng = np.random.default_rng(0)
for d in (s1, s2):
    d["regularite"] = (d["intervalle_ecart_type_ms"] / d["intervalle_moyen_ms"]).round(3)
    d["bruit"] = rng.integers(0, 24, len(d))  # témoin : une fausse heure tirée au hasard
six = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
       "linearite_souris", "nb_requetes", "regularite"]
plis = StratifiedKFold(5, shuffle=True, random_state=0)
lents = s2["profil"] == "bot_lent"

for extra in ([], ["bruit"], ["heure"], ["heure", "pays"], ["pays"]):
    colonnes = six + extra
    modele = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
    if "pays" in extra:
        pays = make_column_transformer((OneHotEncoder(handle_unknown="ignore"), ["pays"]),
                                       remainder="passthrough")
        modele = make_pipeline(pays, modele)
    vc = cross_val_score(modele, s1[colonnes], s1["est_bot"], cv=plis, scoring="f1").mean()
    p = modele.fit(s1[colonnes], s1["est_bot"]).predict(s2[colonnes])
    proba = modele.predict_proba(s2[colonnes])[lents, 1].mean()
    print(f"6 colonnes {'+ ' + ' + '.join(extra) if extra else '':16s} VC {vc:.3f}   "
          f"semaine 2 F1 {f1_score(s2['est_bot'], p):.3f}   bots lents attrapés "
          f"{100 * p[lents].mean():5.1f} %, probabilité moyenne {proba:.3f}")

nuage = ["NL", "SG", "IE"]  # des pays d'hébergeurs, où ne se connecte aucun humain du jeu
for d, nom in ((s1, "semaine 1"), (s2, "semaine 2")):
    bots = d[d["est_bot"] == 1]
    humains = d[d["profil"].isin(["bureau", "gros_cliqueur", "tactile"])]
    print(f"{nom} : {100 * bots['pays'].isin(nuage).mean():4.1f} % des bots étiquetés viennent "
          f"de NL, SG ou IE, contre {humains['pays'].isin(nuage).sum()} humain")
faux = s2[lents].assign(pays="NL")  # les mêmes bots lents, avec une adresse aux Pays-Bas
print(f"forêt + pays, bots lents attrapés s'ils venaient de NL : "
      f"{100 * modele.predict(faux[colonnes]).mean():.1f} %")
```

```console
6 colonnes                  VC 0.942   semaine 2 F1 0.806   bots lents attrapés  95.0 %, probabilité moyenne 0.563
6 colonnes + bruit          VC 0.945   semaine 2 F1 0.567   bots lents attrapés  48.3 %, probabilité moyenne 0.489
6 colonnes + heure          VC 0.945   semaine 2 F1 0.748   bots lents attrapés  81.7 %, probabilité moyenne 0.497
6 colonnes + heure + pays   VC 0.945   semaine 2 F1 0.801   bots lents attrapés  92.5 %, probabilité moyenne 0.527
6 colonnes + pays           VC 0.945   semaine 2 F1 0.647   bots lents attrapés  63.3 %, probabilité moyenne 0.494
semaine 1 : 39.7 % des bots étiquetés viennent de NL, SG ou IE, contre 0 humain
semaine 2 :  3.3 % des bots étiquetés viennent de NL, SG ou IE, contre 0 humain
forêt + pays, bots lents attrapés s'ils venaient de NL : 95.8 %
```

En validation croisée sur la semaine 1, les cinq versions se valent, de 0,942 à 0,945. Sur la semaine 2, aucune version avec l'heure ou le pays ne fait mieux que la version sans, et le pays seul fait chuter le F1 de 0,806 à 0,647. Mais regarde la ligne du témoin : une colonne de pur hasard fait encore pire, 0,567. La chute ne prouve donc pas, à elle seule, que l'heure ou le pays trompent la forêt.

La dernière colonne dit pourquoi n'importe quelle colonne en plus coûte si cher. Sans elle, la forêt accorde aux bots lents une probabilité moyenne de 0,563, à peine au-dessus du seuil de 0,5 : ces bots qu'elle n'a jamais vus en semaine 1, elle les attrape de justesse. Une colonne de plus change les questions que posent les arbres, et une partie des bots lents repasse sous le seuil. Une colonne qui n'apporte rien n'est jamais neutre.

Le pays ajoute un défaut que le témoin n'a pas. En semaine 1, 39,7 % des bots étiquetés venaient de trois pays d'hébergeurs où ne se connecte aucun humain du jeu, et la forêt s'en sert : donne aux mêmes bots lents une adresse aux Pays-Bas, et elle en attrape 95,8 % au lieu de 63,3 %. En semaine 2, le script ralenti passe par des proxys résidentiels, et cette part tombe à 3,3 %. Une colonne que l'adversaire choisit à sa guise est une colonne qu'il changera ; tu retires donc l'heure et le pays du modèle.

Reste le troisième geste, juger la colonne construite là où elle doit servir, sur la semaine 2. Le script prend un arbre de profondeur 3, un niveau de moins que celui que M3 a retenu, pour qu'il se lise d'un coup d'œil, et la forêt, avec les cinq mesures brutes puis avec `regularite` en plus, et regarde quelle question l'arbre pose en premier.

```python
# m4_gain.py : la colonne construite, jugée là où elle compte, sur la semaine 2.
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score, precision_score, recall_score
from sklearn.tree import DecisionTreeClassifier, export_text


def ajoute_regularite(df):
    df = df.copy()
    df["regularite"] = (df["intervalle_ecart_type_ms"] / df["intervalle_moyen_ms"]).round(3)
    return df


s1 = ajoute_regularite(pd.read_csv("content/mlops/donnees/semaine1.csv"))
s2 = ajoute_regularite(pd.read_csv("content/mlops/donnees/semaine2.csv"))
cinq = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes"]

for colonnes in (cinq, cinq + ["regularite"]):
    for nom, modele in (("arbre profondeur 3", DecisionTreeClassifier(max_depth=3, random_state=0)),
                        ("forêt", RandomForestClassifier(200, min_samples_leaf=3,
                                                         random_state=0, n_jobs=-1))):
        p = modele.fit(s1[colonnes], s1["est_bot"]).predict(s2[colonnes])
        y = s2["est_bot"]
        print(f"{nom:18s} {len(colonnes)} colonnes  précision {precision_score(y, p):.3f}  "
              f"rappel {recall_score(y, p):.3f}  F1 {f1_score(y, p):.3f}")

# L'arbre de profondeur 3 avec regularite : qui attrape-t-il, et où coupe-t-il d'abord ?
arbre = DecisionTreeClassifier(max_depth=3, random_state=0)
arbre.fit(s1[cinq + ["regularite"]], s1["est_bot"])
classe = pd.Series(arbre.predict(s2[cinq + ["regularite"]]), index=s2.index)
print("\narbre avec regularite, semaine 2, part de chaque profil classée bot :")
for profil, part in classe.groupby(s2["profil"]).mean().items():
    print(f"  {profil:14s} {100 * part:5.1f} %")
print(export_text(arbre, feature_names=cinq + ["regularite"]))
```

```console
arbre profondeur 3 5 colonnes  précision 0.625  rappel 0.083  F1 0.146
forêt              5 colonnes  précision 0.700  rappel 0.077  F1 0.139
arbre profondeur 3 6 colonnes  précision 0.962  rappel 0.702  F1 0.812
forêt              6 colonnes  précision 0.969  rappel 0.691  F1 0.806

arbre avec regularite, semaine 2, part de chaque profil classée bot :
  bot_furtif       0.0 %
  bot_lent        97.5 %
  bot_rapide     100.0 %
  bureau           0.0 %
  gros_cliqueur    0.0 %
  tactile          0.0 %
|--- regularite <= 0.37
|   |--- linearite_souris <= 0.59
|   |   |--- class: 0
|   |--- linearite_souris >  0.59
|   |   |--- linearite_souris <= 0.92
|   |   |   |--- class: 1
|   |   |--- linearite_souris >  0.92
|   |   |   |--- class: 1
|--- regularite >  0.37
|   |--- clics_par_min <= 65.85
|   |   |--- clics_par_min <= 48.80
|   |   |   |--- class: 0
|   |   |--- clics_par_min >  48.80
|   |   |   |--- class: 0
|   |--- clics_par_min >  65.85
|   |   |--- nb_requetes <= 112.50
|   |   |   |--- class: 0
|   |   |--- nb_requetes >  112.50
|   |   |   |--- class: 1
```

Une colonne, et le F1 de la semaine 2 passe de 0,146 à 0,812 pour l'arbre, de 0,139 à 0,806 pour la forêt. Le rappel bondit de 8,3 % à 70,2 %, et la précision monte avec lui, à 96,2 %. Les bots lents, que tout l'épisode précédent ratait, sont attrapés à 97,5 %, sans un seul humain classé bot dans aucun des trois profils humains.

La première question de l'arbre est « `regularite` ≤ 0,37 ? », la colonne que tu as construite, avant toutes les mesures brutes. L'arbre de profondeur 3 reste lisible d'un coup d'œil, et il dit en langage clair ce qu'il a appris. Un rythme d'horloge avec une linéarité au-dessus de 0,59, c'est un bot ; un rythme irrégulier n'est un bot que s'il dépasse 65,85 clics par minute et 112,5 requêtes, le portrait du bot rapide de la semaine 1.

Ce que la correction ne répare pas, les chiffres le disent aussi : les 45 bots furtifs restent à 0 %. Leur régularité est humaine, puisqu'ils rejouent une session humaine enregistrée, et aucune colonne calculée sur une seule session ne les trahira. M2B les trouve par leur densité ; M5 fermera la boucle en surveillant le modèle et en le réentraînant.

Les modules L06 et L07 du Labo ML, [[fuites-de-donnees]] et [[echelles-et-features]], te font refaire ces gestes sur un simulateur : cocher les colonnes sans fuite, replacer le `fit` du scaler, puis construire toi-même la colonne qui tient sur la semaine 2.

## Le livrable

Le livrable rassemble l'épisode en un script. Il commence par un test de fuite, qui s'exécute avant tout apprentissage et refuse d'aller plus loin si une colonne est suspecte. Le test refuse deux sortes de colonnes : celle qui prend une valeur différente pour chaque session, comme un identifiant, et celle dont un arbre d'un seul nœud tire, en validation croisée, un F1 supérieur à 0,98, le premier geste du réflexe. La question [[data-test-de-fuite]] pousse ce test plus loin et dit ses limites.

Ensuite, un seul objet, construit avec `make_pipeline`, enchaîne la colonne construite, la mise à l'échelle et le modèle. `FunctionTransformer` fait de la fonction `ajoute_regularite` une étape du Pipeline : la colonne sera calculée de la même façon à l'apprentissage, en validation et en production. `make_column_transformer` dit quelles colonnes reçoivent `StandardScaler`.

```python
# m4_pipeline.py : test de fuite, puis préparation et modèle en un seul objet.
import sys

import pandas as pd
from sklearn.compose import make_column_transformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score, recall_score
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import FunctionTransformer, StandardScaler
from sklearn.tree import DecisionTreeClassifier

# Connues au moment de prédire, et qui décrivent un comportement (voir le tableau de l'épisode).
AUTORISEES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
              "linearite_souris", "nb_requetes"] + sys.argv[1:]  # argument : pour l'essai
s1 = pd.read_csv("content/mlops/donnees/semaine1.csv")
s2 = pd.read_csv("content/mlops/donnees/semaine2.csv")
plis = StratifiedKFold(5, shuffle=True, random_state=0)

suspectes = []  # le test de fuite, avant tout apprentissage
for c in AUTORISEES:
    if s1[c].nunique() == len(s1):
        suspectes.append(f"{c} : une valeur différente pour chaque session")
    noeud = DecisionTreeClassifier(max_depth=1, random_state=0)
    f1 = cross_val_score(noeud, s1[[c]], s1["est_bot"], cv=plis, scoring="f1").mean()
    if f1 > 0.98:
        suspectes.append(f"{c} : un arbre d'un seul nœud fait F1 {f1:.3f}")
if suspectes:
    sys.exit("fuite probable, apprentissage refusé :\n  " + "\n  ".join(suspectes))
print(f"test de fuite passé sur {len(AUTORISEES)} colonnes")


def ajoute_regularite(X):
    X = X.copy()
    X["regularite"] = (X["intervalle_ecart_type_ms"] / X["intervalle_moyen_ms"]).round(3)
    return X


for nom, modele in (("forêt", RandomForestClassifier(200, min_samples_leaf=3, random_state=0)),
                    ("kNN, k = 5", KNeighborsClassifier(5))):
    pipe = make_pipeline(FunctionTransformer(ajoute_regularite),
                         make_column_transformer((StandardScaler(), AUTORISEES + ["regularite"])),
                         modele)
    f1_vc = cross_val_score(pipe, s1[AUTORISEES], s1["est_bot"], cv=plis, scoring="f1")
    p = pipe.fit(s1[AUTORISEES], s1["est_bot"]).predict(s2[AUTORISEES])
    print(f"{nom:11s} F1 en validation croisée {f1_vc.mean():.3f}   semaine 2 : "
          f"rappel {recall_score(s2['est_bot'], p):.3f}  F1 {f1_score(s2['est_bot'], p):.3f}")

# Qui sont les cinq voisins d'un bot lent pour le kNN ? (pipe est le dernier, le kNN)
lents = s2[s2["profil"] == "bot_lent"]
_, idx = pipe[-1].kneighbors(pipe[:-1].transform(lents[AUTORISEES]))
voisins = s1["profil"].iloc[idx.ravel()].value_counts()
print(f"voisins des {len(lents)} bots lents : "
      + ", ".join(f"{n} {p}" for p, n in voisins.items()) + f" (sur {idx.size})")
```

```console
test de fuite passé sur 5 colonnes
forêt       F1 en validation croisée 0.942   semaine 2 : rappel 0.685  F1 0.803
kNN, k = 5  F1 en validation croisée 0.950   semaine 2 : rappel 0.083  F1 0.152
voisins des 120 bots lents : 425 tactile, 98 bureau, 77 gros_cliqueur (sur 600)
```

Pour vérifier que le test mord, passe `session_id` en argument : le script ajoute la colonne à la liste autorisée, comme un collègue pressé le ferait.

```bash
lab/mlops/py.sh m4_pipeline.py session_id
```

```console
fuite probable, apprentissage refusé :
  session_id : une valeur différente pour chaque session
  session_id : un arbre d'un seul nœud fait F1 1.000
```

Le script s'arrête avec un code de sortie 1, avant d'avoir entraîné quoi que ce soit : en intégration continue, la fuite casse la construction au lieu de finir en production. Les deux critères le signalent, chacun pour sa raison.

Trois lignes de la première sortie méritent un mot. La forêt fait 0,803 et non 0,806 comme dans la correction : le scaler, inutile pour elle, déplace d'un rien les seuils possibles, et une seule session change de côté. Le kNN, lui, fait mieux que la forêt en validation croisée, 0,950, et s'effondre sur la semaine 2, 0,152. Centrées-réduites, les six colonnes pèsent autant les unes que les autres dans sa distance, et `regularite` n'est que l'une d'elles. Or les seuls bots que le kNN a vus en semaine 1 sont des bots rapides, très loin des bots lents en vitesse de clic et en nombre de requêtes. La dernière ligne compte les cinq sessions les plus proches de chaque bot lent : sur ces 600 voisins, 425 sont des humains au doigt, les autres des humains de bureau ou des gros cliqueurs, et aucun n'a un profil de bot. La régularité seule ne compense pas cet écart. L'arbre, lui, choisit sa colonne. Le choix du modèle se juge donc sur des données qui ressemblent à la production, pas sur la validation croisée seule.

## Ce que tu sais maintenant demander

Devant un score proche de 100 %, tu ne te félicites plus : tu demandes « quelle colonne fait tout, et la connaîtrai-je au moment de prédire avec ce sens-là ? ». Pour Bot Hunter, un arbre d'un seul nœud sur `session_id` a répondu en une ligne, et la semaine 2 a donné le verdict : 0 bot sur 181.

Devant un pipeline de préparation, tu demandes « mes transformations ont-elles vu le jeu de test ? ». Sur 3000 sessions et un scaler, la réponse ne change pas le score ; sur 200 lignes et une sélection de variables, elle fabrique 0,76 d'exactitude sur du hasard. Tu écris le Pipeline dans les deux cas.

Devant une colonne candidate, tu demandes enfin « décrit-elle ce que l'adversaire ne peut pas changer facilement ? ». Le pays et l'heure, un bot les choisit ; son rythme d'horloge, il le garde même ralenti. La colonne construite fait passer la semaine 2 de 0,146 à 0,812 ; le pays et l'heure n'y ajoutent rien.

## Sources

- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage — scikit-learn, « Common pitfalls and recommended practices », section « Data leakage » : définition de la fuite (information indisponible au moment de prédire), estimations trop optimistes en validation croisée, statistiques de prétraitement apprises sur l'apprentissage seul, Pipeline recommandé.
- #link https://scikit-learn.org/stable/common_pitfalls.html#data-leakage-during-pre-processing — scikit-learn, même page, « Data leakage during pre-processing » : l'exemple de la sélection de 25 colonnes sur 10 000 colonnes aléatoires, 0,76 d'exactitude avec la faute, rejoué dans le labo par `m4_selection.py`.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#standardization-or-mean-removal-and-variance-scaling — scikit-learn, « Preprocessing data », section « Standardization » : StandardScaler retire la moyenne et divise par l'écart-type ; une colonne de variance bien plus grande peut dominer, les régularisations des modèles linéaires supposent des variances comparables.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#scaling-features-to-a-range — scikit-learn, même page, « Scaling features to a range » : MinMaxScaler ramène chaque colonne entre un minimum et un maximum, souvent 0 et 1.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#scaling-data-with-outliers — scikit-learn, même page, « Scaling data with outliers » : avec beaucoup de valeurs extrêmes, centrer-réduire marche mal et RobustScaler est proposé à la place.
- #link https://scikit-learn.org/stable/modules/preprocessing.html#encoding-categorical-features — scikit-learn, même page, « Encoding categorical features » : un codage par entiers ferait interpréter les catégories comme ordonnées ; l'encodage one-hot crée une colonne binaire par catégorie.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.OneHotEncoder.html — scikit-learn, OneHotEncoder : `handle_unknown` vaut `error` par défaut ; avec `ignore`, une catégorie inconnue donne une ligne de zéros.
- #link https://scikit-learn.org/stable/modules/compose.html#pipeline — scikit-learn, « Pipelines and composite estimators », section « Pipeline » : enchaîner transformations et modèle, un seul fit, et la sécurité d'empêcher les statistiques du test de fuir dans le modèle en validation croisée.
- #link https://scikit-learn.org/stable/modules/compose.html#column-transformer — scikit-learn, même page, « ColumnTransformer for heterogeneous data » : une préparation différente par groupe de colonnes, à l'intérieur du Pipeline.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.FunctionTransformer.html — scikit-learn, FunctionTransformer : fait d'une fonction Python une étape de transformation, ici `ajoute_regularite`.
- #link https://scikit-learn.org/stable/modules/neighbors.html#classification — scikit-learn, « Nearest Neighbors », section « Nearest Neighbors Classification » : la classe d'un point est celle qui a le plus de représentants parmi ses plus proches voisins.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.neighbors.KNeighborsClassifier.html — scikit-learn, KNeighborsClassifier : `n_neighbors=5` et distance de Minkowski avec `p=2`, c'est-à-dire euclidienne, par défaut (valeurs relevées aussi par `get_params()` dans le labo).
- #link https://scikit-learn.org/stable/modules/generated/sklearn.linear_model.LogisticRegression.html — scikit-learn, LogisticRegression : solveur `lbfgs`, `max_iter=100` et `C=1.0` par défaut, ce que `m4_logistique.py` relève dans le labo.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#cross-validation-iterators-for-grouped-data — scikit-learn, « Cross-validation », section sur les données groupées : les plis de validation doivent contenir des groupes absents de l'apprentissage, pour mesurer la généralisation à des groupes jamais vus (GroupKFold).
- #link https://scikit-learn.org/stable/modules/cross_validation.html#time-series-split — scikit-learn, même page, « Time Series Split » : chaque pli d'apprentissage précède son pli de test, parce qu'il faut juger sur des observations futures.
- #link https://doi.org/10.1145/2020408.2020496 — Kaufman, Rosset et Perlich, « Leakage in data mining: formulation, detection, and avoidance », KDD 2011, pages 556 à 563 (métadonnées Crossref ; texte lu sur une copie ouverte de la version de conférence) : la fuite comme information sur la cible qui ne devrait pas être disponible, et l'identifiant de patient prédictif de la KDD Cup 2008, avec l'hypothèse de sources numérotées par blocs dont certaines connaissaient le diagnostic.
