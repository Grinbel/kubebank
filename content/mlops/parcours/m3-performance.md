---
id: m3-performance
module: 3
titre: "Le miroir aux alouettes : 99 % d'exactitude, 15 bots sur 181"
resume: "Un arbre de décision sans limite affiche 99,2 % d'exactitude sur le test, puis 94,1 % la semaine suivante en n'attrapant que 15 bots sur 181, quand un modèle qui répond toujours « humain » fait 94,0 %."
objectifs:
  - "Voir pourquoi l'exactitude ment quand une classe est rare, et la remplacer par la matrice de confusion, la précision, le rappel et le F1."
  - "Régler le seuil de décision selon une règle écrite d'avance, sur des données que le modèle n'a pas apprises."
  - "Reconnaître le surapprentissage et le sous-apprentissage sur une courbe de validation et une courbe d'apprentissage."
  - "Régulariser un arbre par validation croisée stratifiée, garder le test pour un seul regard, et dire ce que la régularisation ne répare pas."
prerequis: [m2a-supervise]
livrable: "Un rapport de performance honnête et un modèle régularisé : m3_rapport.py, qui choisit le réglage et le seuil par validation croisée, mesure le test une fois et décompose la semaine 2 par profil."
questions_critiques: [1, 3]
---

## L'expérience

Dans l'épisode du duel, [[m2a-supervise]], tu as découpé la semaine 1 en un jeu d'apprentissage et un jeu de test, puis comparé une régression logistique et une forêt aléatoire. Cette fois, tu veux le meilleur score possible, et tu donnes toute liberté à un seul arbre de décision. Il reçoit les quatre mesures de comportement de M2A, plus le nombre de requêtes de la session (`nb_requetes`), soit cinq colonnes, et n'a aucune limite de profondeur : il peut poser autant de questions qu'il lui faut.

Les scripts de cet épisode vivent dans un dossier `m3/`, à la racine du dépôt, et se lancent dans le conteneur de labo. Le premier, `base.py`, ne fait rien de visible. Il charge les deux semaines, nomme les cinq colonnes et refait le découpage de M2A : 70 % des sessions pour apprendre, 30 % mises de côté pour juger. Tous les scripts suivants l'importent, ce qui t'évite de retaper ces lignes à chaque fois.

```python
"""Base commune des scripts du module 3 : données, colonnes, découpage 70/30."""
import json

import pandas as pd
from sklearn.model_selection import train_test_split


def charge(semaine):
    with open(f"content/mlops/donnees/semaine{semaine}.json", encoding="utf-8") as f:
        brut = json.load(f)
    return pd.DataFrame(brut["lignes"], columns=brut["colonnes"])


COLONNES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
            "linearite_souris", "nb_requetes"]
s1, s2 = charge(1), charge(2)

# 70 % pour apprendre, 30 % mis de côté ; même part de bots des deux côtés.
X_app, X_test, y_app, y_test = train_test_split(
    s1[COLONNES], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
```

`stratify` garde la même part de bots dans les deux morceaux, comme tu l'as vu en M2A, et `random_state=42` fixe le tirage pour que tes chiffres soient les miens. Le second script, `experience.py`, entraîne l'arbre et le juge deux fois, sur ce qu'il a appris puis sur le test.

```python
from sklearn.tree import DecisionTreeClassifier

from base import X_app, X_test, y_app, y_test

print(f"apprentissage : {len(X_app)} sessions dont {y_app.sum()} bots")
print(f"test          : {len(X_test)} sessions dont {y_test.sum()} bots")

arbre = DecisionTreeClassifier(random_state=0)   # aucune limite de profondeur
arbre.fit(X_app, y_app)

print(f"profondeur : {arbre.get_depth()}, feuilles : {arbre.get_n_leaves()}")
print(f"exactitude sur l'apprentissage : {arbre.score(X_app, y_app):.1%}")
print(f"exactitude sur le test         : {arbre.score(X_test, y_test):.1%}")
```

```bash
lab/mlops/py.sh m3/experience.py
```

```console
apprentissage : 2100 sessions dont 85 bots
test          : 900 sessions dont 36 bots
profondeur : 9, feuilles : 22
exactitude sur l'apprentissage : 100.0%
exactitude sur le test         : 99.2%
```

L'arbre a posé ses questions sur neuf niveaux et rangé les sessions dans 22 feuilles, les cases finales où il décide. Sur les 2100 sessions qu'il a apprises, il ne se trompe jamais. Sur les 900 qu'il n'a jamais vues, il a raison 99,2 fois sur 100. L'exactitude, accuracy en anglais, est la part de bonnes réponses, et tu as appris en M2A qu'elle ne compte que si elle est mesurée sur le test.

Un arbre à cinq colonnes ne se dessine pas sur un écran plat. La scène suivante entraîne donc un autre arbre, sans limite lui aussi et sur le même découpage, mais avec deux colonnes seulement, la vitesse de clic et la linéarité de la souris, pour que tu voies ses cases. Privé de trois colonnes, il fait un peu moins bien sur le test, 99,0 % au lieu de 99,2 % dans le labo. Bouge le curseur de profondeur et regarde comment il découpe le plan.

```scene
type: frontiere-2d
id: m3-arbre-libre
donnees: semaine1
x: clics_par_min
y: linearite_souris
couleur: est_bot
modele: {type: arbre, max_depth: null, entraine_sur: 1, colonnes: [clics_par_min, linearite_souris], libelle: "arbre de décision"}
curseurs:
  - {param: max_depth, libelle: "profondeur maximale de l'arbre", valeurs: [1, 2, 3, 4, 6, 8, 12, null], valeur: null}
caption: "Sans limite, l'arbre à deux colonnes appris sur les 2100 sessions d'apprentissage de la semaine 1 classe juste 100 % des sessions qu'il a vues : regarde les petits rectangles taillés autour de points isolés. À la profondeur 4, il en classe juste 99,7 % ; à la profondeur 1, une seule question en classe déjà 98,7 %. Dans le labo, l'arbre sans limite descend à 10 niveaux et 32 feuilles, celui de profondeur 4 garde 11 feuilles."
description: "Plan vitesse de clic contre linéarité de la souris pour la semaine 1, fond coloré selon la classe que prédit l'arbre de décision, points colorés par étiquette ; un curseur règle la profondeur maximale de 1 à sans limite."
```

Tu tiens un modèle à 99 %. C'est le chiffre que tu as envie d'écrire en haut de ton rapport, et c'est le chiffre que ce module va démonter.

## Le choc

Retour au lundi 9 novembre, premier jour de la semaine 2 : cette fois, c'est ton arbre qui passe en production, sans changer une ligne. La semaine 2 compte 3000 sessions, dont 181 étiquetées bot par la modération. Avant de lancer le script, note deux nombres sur un papier : l'exactitude que tu attends sur la semaine 2, et le nombre de bots que l'arbre attrapera sur les 181.

```scene
type: matrice-seuil
id: m3-choc-semaine2
donnees: [semaine1, semaine2]
semaine: 2
modele: {type: arbre, max_depth: null, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes], libelle: "arbre sans limite"}
revele:
  bouton: "Voir les bots attrapés"
  texte: "Entraîné sur toute la semaine 1, l'arbre sans limite attrape 13 bots sur 181 en semaine 2 et bloque 7 humains, pour 94,2 % d'exactitude (relevé dans le labo)."
caption: "N'appuie qu'après avoir noté ta prédiction : la case des bots ratés dit combien de bots passent à travers un modèle à 99 %."
description: "Matrice de confusion deux sur deux de l'arbre sans limite sur la semaine 2, avec l'exactitude, la précision, le rappel et le F1 en dessous ; la réponse reste voilée jusqu'à l'appui sur le bouton."
```

Le script `choc.py` reprend l'arbre de l'expérience et le fait juger la semaine 2.

```python
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, s2, y_app

arbre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)
prediction = arbre.predict(s2[COLONNES])
vrai = s2["est_bot"]

print(f"semaine 2 : {len(s2)} sessions dont {vrai.sum()} bots")
print(f"exactitude sur la semaine 2 : {(prediction == vrai).mean():.1%}")
print()
print(f"bots attrapés         : {((prediction == 1) & (vrai == 1)).sum()} sur {vrai.sum()}")
print(f"humains bloqués       : {((prediction == 1) & (vrai == 0)).sum()} sur {(vrai == 0).sum()}")
```

```console
semaine 2 : 3000 sessions dont 181 bots
exactitude sur la semaine 2 : 94.1%

bots attrapés         : 15 sur 181
humains bloqués       : 11 sur 2819
```

L'exactitude n'a perdu que cinq points, de 99,2 % à 94,1 %, ce qui ressemble à une petite baisse. Pendant ce temps, l'arbre a laissé passer 166 bots sur 181 : il en attrape un sur douze. Si tu n'avais regardé que l'exactitude, tu aurais conclu que tout allait à peu près bien.

La scène plus haut affichait 13 bots attrapés et 7 humains bloqués, pas 15 et 11. Son arbre a appris sur toute la semaine 1, alors que le script reprend celui de l'expérience, appris sur 70 % des sessions. Les deux protocoles racontent le même effondrement.

Deuxième prédiction, plus courte. Imagine un « modèle » qui ne regarde rien et répond toujours « humain », quelle que soit la session. Note l'exactitude que tu lui donnes sur le test de la semaine 1, puis sur la semaine 2. scikit-learn fournit ce modèle tout fait, `DummyClassifier`, que sa documentation présente comme un contrôle de bon sens.

```python
from sklearn.dummy import DummyClassifier
from sklearn.metrics import accuracy_score, recall_score

from base import COLONNES, X_app, X_test, s2, y_app, y_test

# Un « modèle » qui ne regarde rien : il répond toujours la classe la plus fréquente.
naif = DummyClassifier(strategy="most_frequent").fit(X_app, y_app)

for nom, X, y in (("test semaine 1", X_test, y_test),
                  ("semaine 2", s2[COLONNES], s2["est_bot"])):
    p = naif.predict(X)
    print(f"toujours humain, {nom:15s} exactitude {accuracy_score(y, p):.1%}   "
          f"bots attrapés {recall_score(y, p):.0%}")
```

```console
toujours humain, test semaine 1  exactitude 96.0%   bots attrapés 0%
toujours humain, semaine 2       exactitude 94.0%   bots attrapés 0%
```

Un script qui n'attrape aucun bot fait 94,0 % sur la semaine 2. Ton arbre à 99 % fait 94,1 %, un dixième de point de mieux. Sur le test de la semaine 1, l'écart était plus visible, 99,2 % contre 96,0 %, mais il partait déjà d'un plancher de 96 % que l'on obtient sans rien apprendre.

Troisième coup. La colonne `est_bot` est l'étiquette posée par la modération, et la modération se trompe parfois. Le générateur du jeu, lui, connaît la vérité : la colonne `profil` dit si la session vient d'un humain (`bureau`, `gros_cliqueur`, `tactile`) ou d'un bot (`bot_rapide`, `bot_lent`, `bot_furtif`). Cette colonne n'entre jamais dans un modèle, puisqu'en vrai personne ne la connaît ; ici, elle sert seulement à retrouver les étiquettes fausses et à regarder ce que l'arbre en a fait.

```python
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, s1, y_app

# Le générateur connaît la vérité (colonne profil) ; la modération a posé l'étiquette.
vrai_bot = s1["profil"].str.startswith("bot_").astype(int)
erreurs = s1[s1["est_bot"] != vrai_bot]
erreurs_app = erreurs[erreurs.index.isin(X_app.index)]
print(f"étiquettes fausses en semaine 1 : {len(erreurs)}, "
      f"dont {len(erreurs_app)} dans l'apprentissage")

arbre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)
reponse = arbre.predict(erreurs_app[COLONNES])
for (_, ligne), r in zip(erreurs_app.iterrows(), reponse):
    print(f"  {ligne['profil']:14s} étiquette {ligne['est_bot']}   l'arbre répond {r}")
```

```console
étiquettes fausses en semaine 1 : 11, dont 6 dans l'apprentissage
  gros_cliqueur  étiquette 1   l'arbre répond 1
  bot_rapide     étiquette 0   l'arbre répond 0
  gros_cliqueur  étiquette 1   l'arbre répond 1
  bureau         étiquette 1   l'arbre répond 1
  bureau         étiquette 1   l'arbre répond 1
  bureau         étiquette 1   l'arbre répond 1
```

Cinq humains signalés à tort et un bot oublié par la modération se trouvent dans l'apprentissage, et l'arbre répète les six erreurs. Il n'a pas trouvé ce qui distingue un bot d'un humain dans ces six cas : il a creusé une case exprès pour chacun et y a recopié l'étiquette. C'est ce que veut dire apprendre par cœur.

Le choc te laisse trois questions. Comment un score de 94 % peut-il cacher 166 bots ratés, et que faut-il mesurer à la place ? Peut-on rattraper des bots en rendant le modèle moins exigeant pour crier au bot ? Et que dit l'apprentissage par cœur de ces 99 %, est-ce lui qui fait échouer la semaine 2 ?

## La théorie

### Le déséquilibre et le modèle naïf

La première sortie du script de l'expérience contenait déjà la réponse : 85 bots sur 2100 sessions d'apprentissage, 36 sur 900 au test, soit 4 % de bots. Quand une classe est aussi rare, on parle de classes déséquilibrées, et l'exactitude se comporte mal. Elle compte toutes les bonnes réponses de la même façon, or les humains sont environ 24 fois plus nombreux que les bots. Répondre « humain » partout garantit donc 96 % de bonnes réponses sur la semaine 1, et 94 % sur la semaine 2 où les bots montent à 6 %.

Le réflexe qui en découle tient en une phrase : un score se compare toujours à celui du modèle naïf de référence, le modèle qui ne regarde rien. Un modèle à 99 % sur un jeu où le naïf fait 96 % n'a gagné que trois points, et un modèle à 94,1 % là où le naïf fait 94,0 % n'a rien gagné de visible. Le cours d'apprentissage automatique de Google donne le cas extrême : sur un jeu à 1 % de positifs, un modèle qui répond toujours négatif fait 99 % d'exactitude et ne sert à rien. La question [[eval-accuracy-ment]] reprend ce réflexe sous la forme où on te le demandera en entretien.

### La matrice de confusion

Pour voir ce que l'exactitude écrase, on range les réponses du modèle dans un tableau de quatre cases, la matrice de confusion. Une ligne par vérité, une colonne par prédiction, et chaque case compte les sessions qui y tombent. Le vocabulaire vient de la médecine : la classe que l'on cherche, ici le bot, est dite positive, et l'autre négative.

| | prédit humain | prédit bot |
|---|---|---|
| vrai humain | vrai négatif : humain laissé passer | faux positif : humain bloqué |
| vrai bot | faux négatif : bot raté | vrai positif : bot attrapé |

La matrice est la vérité complète du modèle sur un jeu ; toutes les métriques qui suivent en sont des résumés. Dans scikit-learn, `confusion_matrix` met la vérité en lignes et la prédiction en colonnes, et sa documentation prévient que d'autres références prennent la convention inverse. Le script `metriques.py` la calcule pour l'arbre sans limite sur la semaine 2.

```python
from sklearn.metrics import confusion_matrix, f1_score, precision_score, recall_score
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, s2, y_app

arbre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)
y, p = s2["est_bot"], arbre.predict(s2[COLONNES])

# Lignes = la vérité (0 humain, 1 bot), colonnes = la prédiction.
(vn, fp), (fn, vp) = confusion_matrix(y, p)
print(f"vrais négatifs  (humains laissés passer) : {vn}")
print(f"faux positifs   (humains bloqués)        : {fp}")
print(f"faux négatifs   (bots ratés)             : {fn}")
print(f"vrais positifs  (bots attrapés)          : {vp}")

precision = vp / (vp + fp)
rappel = vp / (vp + fn)
f1 = 2 * precision * rappel / (precision + rappel)
print(f"à la main    précision {precision:.3f}   rappel {rappel:.3f}   F1 {f1:.3f}")
print(f"scikit-learn précision {precision_score(y, p):.3f}   "
      f"rappel {recall_score(y, p):.3f}   F1 {f1_score(y, p):.3f}")
print(f"moyenne simple de la précision et du rappel : {(precision + rappel) / 2:.3f}")
```

```console
vrais négatifs  (humains laissés passer) : 2808
faux positifs   (humains bloqués)        : 11
faux négatifs   (bots ratés)             : 166
vrais positifs  (bots attrapés)          : 15
à la main    précision 0.577   rappel 0.083   F1 0.145
scikit-learn précision 0.577   rappel 0.083   F1 0.145
moyenne simple de la précision et du rappel : 0.330
```

L'exactitude de 94,1 % est la somme des deux cases justes, 2808 plus 15, divisée par 3000. La case des vrais négatifs pèse 2808 sessions à elle seule, et c'est elle qui fait le score. La case des bots ratés, 166, n'y change presque rien, alors que c'est la seule qui t'intéresse. La question [[eval-matrice-confusion]] fait le même exercice sur l'arbre de profondeur 4 que la correction va retenir.

### Précision, rappel et F1

La précision répond à la question « quand je bloque, ai-je raison ? ». C'est le nombre de bots attrapés divisé par le nombre de sessions bloquées : vrais positifs divisés par la somme des vrais positifs et des faux positifs. Ici, 15 divisé par 26, soit 0,577 : sur les 26 sessions bloquées, un peu plus de la moitié sont des bots.

Le rappel répond à la question « parmi les bots, combien en ai-je attrapé ? ». C'est le nombre de bots attrapés divisé par le nombre de bots présents : vrais positifs divisés par la somme des vrais positifs et des faux négatifs. Ici, 15 divisé par 181, soit 0,083. Le rappel est la métrique que la semaine 2 effondre, et l'exactitude ne la voyait pas. Laquelle des deux sacrifier quand on ne peut pas monter les deux est une décision métier, que la question [[eval-precision-rappel]] développe.

Le F1 résume les deux en un seul nombre de 0 à 1. En mots, c'est deux fois le produit de la précision et du rappel, divisé par leur somme ; les mathématiciens appellent cela leur moyenne harmonique. Elle a une propriété précieuse : dès que l'un des deux s'effondre, le F1 s'effondre avec lui. La moyenne simple de 0,577 et 0,083 vaudrait 0,330 et ferait croire à un modèle médiocre ; le F1 vaut 0,145 et dit qu'il est mauvais. C'est le score de 0 à 1 que tu as croisé en M2A, celui qui monte quand on attrape plus de bots et qu'on bloque moins d'humains. La question [[eval-f1]] explique pourquoi on a choisi cette moyenne-là plutôt que la moyenne simple.

Le modèle naïf montre le cas limite. Son rappel vaut 0, puisqu'il n'attrape aucun bot. Sa précision n'est pas définie, puisqu'il ne bloque personne et qu'il faudrait diviser 0 par 0 ; scikit-learn rend alors 0 et affiche un avertissement `UndefinedMetricWarning`, réglable par le paramètre `zero_division`. Son F1 vaut 0. Les trois métriques disent tout de suite ce que l'exactitude de 94 % cachait.

### Le seuil de décision

Ta deuxième question demandait si l'on pouvait rendre le modèle moins exigeant. Un classifieur de scikit-learn ne donne pas seulement une réponse, il donne aussi une probabilité, un nombre de 0 à 1 que `predict_proba` renvoie. Pour un arbre, la documentation la définit ainsi : la part des sessions d'apprentissage de la feuille qui étaient des bots. `predict` répond ensuite « bot » quand cette probabilité dépasse strictement 0,5 : à 0,5 pile, il répond « humain » (vérifié dans le conteneur). Ce seuil se règle, et tous les scripts qui suivent gardent la même convention : bloquer quand la probabilité dépasse strictement le seuil.

Baisser le seuil fait bloquer des sessions moins sûres : on attrape plus de bots, donc le rappel monte, mais on bloque aussi plus d'humains, donc la précision baisse. Monter le seuil fait l'inverse. La courbe précision-rappel trace la précision en fonction du rappel pour tous les seuils possibles à la fois. Tu croiseras aussi la courbe ROC, qui trace la part des bots attrapés contre la part des humains bloqués. Quand la classe positive est rare, Saito et Rehmsmeier ont montré en 2015 que la courbe précision-rappel renseigne mieux que la courbe ROC. Sur Bot Hunter, l'intuition est simple : une part d'humains bloqués qui paraît petite représente beaucoup de personnes quand les humains font 96 % du trafic. La question [[eval-pr-ou-roc]] compare les deux courbes sur Bot Hunter.

Pour ton arbre sans limite, le script `seuil_libre.py` compte les probabilités qu'il donne sur la semaine 2.

```python
import numpy as np
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, s2, y_app

arbre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)
proba = arbre.predict_proba(s2[COLONNES])[:, 1]   # colonne 1 : probabilité « bot »

valeurs, combien = np.unique(proba, return_counts=True)
for v, n in zip(valeurs, combien):
    print(f"probabilité de bot {v:.2f} : {n} sessions")
```

```console
probabilité de bot 0.00 : 2974 sessions
probabilité de bot 1.00 : 26 sessions
```

Il n'y a que deux valeurs, 0 et 1. Un arbre sans limite pousse ses questions jusqu'à ce que chaque feuille ne contienne qu'une seule classe, ce que la documentation de `max_depth` annonce pour la valeur par défaut `None` : des feuilles pures, ou de moins de deux sessions. Chaque feuille est donc pure, et sa probabilité vaut 0 ou 1. Aucun seuil placé entre les deux ne change une seule décision : ce modèle n'a pas de réglage de prudence, parce qu'il est sûr de tout.

### Surapprentissage et sous-apprentissage

Cette certitude absolue est le symptôme de ce que le troisième coup t'a montré. Un modèle trop libre apprend la tendance, mais aussi le bruit des exemples qu'il voit : ici, les six étiquettes fausses, qu'il a isolées chacune dans sa case. C'est le **surapprentissage**, overfitting en anglais : le modèle colle si bien à ses exemples qu'il s'en sert moins bien ailleurs. Son signe est un score parfait sur l'apprentissage et un score nettement plus bas sur des données qu'il n'a pas vues ; la question [[eval-surapprentissage]] en fait un symptôme mesurable.

Le défaut inverse existe aussi. Un modèle trop contraint, comme un arbre limité à une seule question, rate une partie de la tendance elle-même, et il est médiocre partout, à l'apprentissage comme ailleurs. C'est le sous-apprentissage, underfitting, dont la question [[eval-sous-apprentissage]] montre que le remède est l'opposé de celui du surapprentissage. Entre les deux, il existe un réglage où le modèle apprend la forme générale sans recopier les accidents, et toute la suite consiste à le trouver sans tricher.

### La validation croisée k-fold stratifiée

Pour mesurer le surapprentissage, il faut comparer le score d'apprentissage à un score sur des sessions non apprises. Le test semble tout indiqué, mais si tu t'en sers pour régler le modèle, il cesse d'être un regard neuf : ton réglage aura été choisi pour lui plaire. La documentation de scikit-learn le dit à sa façon : un jeu de test doit toujours être gardé pour l'évaluation finale.

La validation croisée résout ce problème avec le seul jeu d'apprentissage. On le coupe en k parts égales appelées plis, ici cinq. On entraîne le modèle sur quatre plis et on le juge sur le cinquième, puis on recommence en changeant de pli jugé, cinq fois en tout. Chaque session est jugée exactement une fois par un modèle qui ne l'a pas apprise, et l'on obtient cinq scores dont on prend la moyenne. C'est le « F1 moyen sur 5 découpages » que tu as lu dans [[m2a-supervise]].

Avec 4 % de bots, un découpage naïf peut fabriquer des plis très inégaux. `StratifiedKFold`, la version stratifiée, garde dans chaque pli à peu près la même part de chaque classe que dans l'ensemble. Le script `validation_croisee.py` compte les bots de chaque pli jugé avec et sans stratification, puis lance la validation croisée de l'arbre sans limite.

```python
from sklearn.model_selection import KFold, StratifiedKFold, cross_validate
from sklearn.tree import DecisionTreeClassifier

from base import X_app, y_app

for nom, plis in (("KFold, sans mélange    ", KFold(n_splits=5)),
                  ("StratifiedKFold, mélangé", StratifiedKFold(n_splits=5, shuffle=True,
                                                               random_state=0))):
    bots = [int(y_app.iloc[jugés].sum()) for _, jugés in plis.split(X_app, y_app)]
    print(f"{nom} bots par pli jugé : {bots}")

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
r = cross_validate(DecisionTreeClassifier(random_state=0), X_app, y_app, cv=plis,
                   scoring="f1", return_train_score=True)
print()
print("arbre sans limite, F1 pli par pli")
for i, (a, v) in enumerate(zip(r["train_score"], r["test_score"]), 1):
    print(f"  pli {i}   apprentissage {a:.3f}   validation {v:.3f}")
print(f"  moyenne apprentissage {r['train_score'].mean():.3f}   "
      f"validation {r['test_score'].mean():.3f}")
```

```console
KFold, sans mélange     bots par pli jugé : [15, 22, 10, 23, 15]
StratifiedKFold, mélangé bots par pli jugé : [17, 17, 17, 17, 17]

arbre sans limite, F1 pli par pli
  pli 1   apprentissage 1.000   validation 0.941
  pli 2   apprentissage 1.000   validation 0.909
  pli 3   apprentissage 1.000   validation 0.938
  pli 4   apprentissage 1.000   validation 0.909
  pli 5   apprentissage 1.000   validation 0.882
  moyenne apprentissage 1.000   validation 0.916
```

Sans stratification, un pli contient 10 bots et un autre 23 : les cinq juges ne passent pas le même examen. Stratifié, chaque pli en contient 17. Le score est le F1 et non l'exactitude, pour la raison que tu viens de voir. L'arbre sans limite fait 1,000 sur chaque pli appris et 0,916 en moyenne sur les plis jugés : l'écart de 0,084 est la mesure chiffrée de son apprentissage par cœur. Remarque aussi la dispersion, de 0,882 à 0,941 d'un pli à l'autre, parce qu'avec 17 bots par pli une seule session déplace le F1 de plusieurs centièmes.

### La courbe de validation

Une courbe de validation répète cette mesure pour plusieurs valeurs d'un réglage, ici la profondeur maximale de l'arbre, et trace côte à côte le F1 d'apprentissage et le F1 de validation. Un réglage du modèle fixé avant l'entraînement, comme `max_depth`, s'appelle un hyperparamètre, pour le distinguer de ce que le modèle apprend lui-même, les questions de l'arbre. Le script `courbes.py` trace aussi la courbe d'apprentissage, présentée juste après.

```python
from sklearn.model_selection import StratifiedKFold, learning_curve, validation_curve
from sklearn.tree import DecisionTreeClassifier

from base import X_app, y_app

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
arbre = DecisionTreeClassifier(random_state=0)

print("Courbe de validation : F1 selon la profondeur maximale")
profondeurs = [1, 2, 3, 4, 5, 6, 8, None]
app, val = validation_curve(arbre, X_app, y_app, param_name="max_depth",
                            param_range=profondeurs, cv=plis, scoring="f1")
for d, a, v in zip(profondeurs, app.mean(axis=1), val.mean(axis=1)):
    print(f"  profondeur {str(d or 'sans limite'):11s}  apprentissage {a:.3f}   validation {v:.3f}")

print("Courbe d'apprentissage de l'arbre sans limite : F1 selon le nombre de sessions")
tailles, app, val = learning_curve(arbre, X_app, y_app, cv=plis, scoring="f1",
                                   train_sizes=[0.1, 0.25, 0.5, 0.75, 1.0])
for t, a, v in zip(tailles, app.mean(axis=1), val.mean(axis=1)):
    print(f"  {t:5d} sessions   apprentissage {a:.3f}   validation {v:.3f}")
```

```console
Courbe de validation : F1 selon la profondeur maximale
  profondeur 1            apprentissage 0.840   validation 0.831
  profondeur 2            apprentissage 0.902   validation 0.882
  profondeur 3            apprentissage 0.959   validation 0.920
  profondeur 4            apprentissage 0.962   validation 0.927
  profondeur 5            apprentissage 0.976   validation 0.915
  profondeur 6            apprentissage 0.980   validation 0.909
  profondeur 8            apprentissage 0.994   validation 0.909
  profondeur sans limite  apprentissage 1.000   validation 0.916
Courbe d'apprentissage de l'arbre sans limite : F1 selon le nombre de sessions
    168 sessions   apprentissage 1.000   validation 0.668
    420 sessions   apprentissage 1.000   validation 0.777
    840 sessions   apprentissage 1.000   validation 0.816
   1260 sessions   apprentissage 1.000   validation 0.862
   1680 sessions   apprentissage 1.000   validation 0.916
```

Lis la courbe de validation de haut en bas. À la profondeur 1, les deux scores sont bas et proches, 0,840 et 0,831 : c'est le sous-apprentissage, le modèle est médiocre partout. Jusqu'à la profondeur 4, les deux montent ensemble, et la validation culmine à 0,927. Au-delà, l'apprentissage continue de grimper jusqu'à 1,000 tandis que la validation recule autour de 0,91 : chaque niveau de plus sert à recopier des cas particuliers. La documentation de scikit-learn résume la lecture en deux phrases : deux scores bas signalent le sous-apprentissage, un score d'apprentissage haut et un score de validation bas signalent le surapprentissage.

Garde un œil critique sur les petits écarts. La validation passe de 0,927 à 0,909 puis remonte à 0,916, des différences du même ordre que la dispersion entre plis que tu viens de voir. Ce que la courbe montre de façon sûre, c'est la forme : un pic vers trois ou quatre niveaux, et un fossé qui s'ouvre ensuite entre les deux courbes.

La scène suivante refait cette courbe sur les 3000 sessions de la semaine 1, et non sur les 2100 de l'apprentissage. Ses plis ne contiennent donc pas les mêmes sessions, et ses chiffres diffèrent de quelques centièmes : le pic vaut 0,917 au lieu de 0,927, la profondeur 1 donne 0,818 au lieu de 0,831 en validation. La forme, elle, est la même.

```scene
type: courbe
id: m3-validation
mesure: validation
donnees: semaine1
modele: {type: arbre, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
balayage: {param: max_depth, valeurs: [1, 2, 3, 4, 6, 8, 12, null]}
lie_a: m3-arbre-libre
curseurs:
  - {param: position, libelle: "profondeur maximale de l'arbre", valeurs: [1, 2, 3, 4, 6, 8, 12, null], valeur: 4}
caption: "Sur toute la semaine 1 en cinq plis, la validation culmine à 0,917 à la profondeur 4, puis retombe à 0,881 sans limite pendant que l'apprentissage monte à 1,000 ; à la profondeur 1, les deux restent bas (0,840 et 0,818). Le curseur fait bouger la frontière de l'expérience à la même profondeur (relevés dans le labo)."
description: "Deux courbes du F1, apprentissage et validation croisée à cinq plis, selon la profondeur maximale de l'arbre de 1 à sans limite ; un curseur place un point sur l'axe, affiche les deux valeurs et règle la frontière de la scène de l'expérience."
```

### La courbe d'apprentissage

La courbe d'apprentissage mesure ce que l'on gagnerait avec plus de données. Elle garde le modèle fixe, ici l'arbre sans limite, et fait varier le nombre de sessions apprises dans chaque pli. Dans la sortie précédente, l'apprentissage reste à 1,000 quelle que soit la taille, puisque l'arbre recopie toujours tout. La validation, elle, passe de 0,668 avec 168 sessions à 0,916 avec 1680.

Plus d'exemples réduisent donc l'écart. La courbe ne dit pas pourquoi, mais un compte aide à le deviner : avec 168 sessions, chaque arbre n'apprend qu'à partir de 5 à 9 bots selon le pli, contre 68 avec 1680 (compté dans le labo). Collecter des données est un remède, mais il coûte des semaines de trafic et de modération. Le remède immédiat consiste à contraindre le modèle.

La scène suivante refait elle aussi la courbe sur toute la semaine 1 : chaque pli y apprend jusqu'à 2400 sessions au lieu de 1680, et la validation passe de 0,686 à 0,881. Les plis ne sont pas les mêmes que ceux du script, d'où des chiffres un peu différents ; la remontée de la validation, elle, se lit pareil.

```scene
type: courbe
id: m3-apprentissage
mesure: apprentissage
donnees: semaine1
modele: {type: arbre, max_depth: null, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes]}
tailles: [0.1, 0.25, 0.5, 0.75, 1.0]
caption: "Sur toute la semaine 1, l'arbre sans limite reste à 1,000 en apprentissage, et sa validation passe de 0,686 avec 240 sessions à 0,881 avec 2400 ; le léger creux à 1800 sessions (0,826) rappelle qu'un F1 calculé sur peu de bots est bruité (relevés dans le labo)."
description: "Deux courbes du F1 de l'arbre sans limite, apprentissage et validation croisée à cinq plis, selon le nombre de sessions apprises, de un dixième à la totalité du jeu d'apprentissage de chaque pli."
```

### La régularisation

Régulariser un modèle, c'est le contraindre pour qu'il ne puisse pas recopier ses exemples. Pour un arbre, deux hyperparamètres suffisent ici. `max_depth` limite le nombre de questions successives. `min_samples_leaf` impose un nombre minimal de sessions par feuille, ce qui interdit les cases taillées pour une seule session ; la documentation de scikit-learn conseille d'essayer 5 pour commencer.

Un troisième levier, `class_weight`, agit sur le déséquilibre plutôt que sur la taille. Il donne un poids à chaque classe quand l'arbre choisit ses questions, et la valeur `"balanced"` règle ces poids à l'inverse de la fréquence de chaque classe : le nombre de sessions divisé par deux fois le nombre de sessions de la classe. Un bot compte alors autant qu'environ 24 humains, et l'arbre ne peut plus se contenter de bien classer la majorité. Ces trois hyperparamètres ont pour valeurs par défaut `None`, `1` et `None`, relevées par `get_params()` dans le conteneur : aucune contrainte. Pondérer n'est pas le seul levier contre le déséquilibre ; la question [[eval-reequilibrer]] le compare au rééchantillonnage et au déplacement du seuil.

Les autres modèles ont leur propre bouton. Pour la régression logistique de [[m2a-supervise]], c'est le paramètre `C`, qui vaut 1,0 par défaut. Il agit à l'envers de ce que son nom suggère : la documentation le décrit comme l'inverse de la force de régularisation, donc un `C` petit contraint fort et un `C` grand laisse le modèle libre. La question [[eval-regularisation]] met les deux boutons côte à côte.

Reste à choisir les valeurs, et c'est là que le test se protège. On essaie chaque combinaison en validation croisée sur l'apprentissage seul, on garde la meilleure, et l'on ne regarde le test qu'une fois, à la fin. Cawley et Talbot ont montré en 2010 qu'un réglage choisi en optimisant un critère comme la validation croisée peut surapprendre ce critère lui-même, et que la perte qui en résulte est souvent du même ordre que l'écart entre deux algorithmes. Le score de validation du réglage retenu est donc optimiste, et seul le test resté intact mesure honnêtement. La question [[eval-jeu-test]] chiffre cet optimisme sur Bot Hunter.

### Ce que la théorie n'explique pas encore

Le surapprentissage explique deux faits du choc : le 1,000 contre 0,916, et les six étiquettes fausses recopiées. Il n'explique pas forcément le troisième, les 166 bots ratés de la semaine 2. Un arbre qui recopie six erreurs de la semaine 1 n'a aucune raison évidente de rater 166 bots d'une autre semaine. La correction va le vérifier au lieu de le supposer.

## La correction

### Choisir le réglage par validation croisée

Le script `correction.py` essaie 56 réglages de l'arbre, chacun en validation croisée stratifiée à cinq plis sur l'apprentissage seulement. `GridSearchCV` fait la boucle pour toi : il essaie toutes les combinaisons de la grille, classe les réglages par F1 moyen de validation, puis réentraîne le meilleur sur tout l'apprentissage, ce que son paramètre `refit` fait par défaut.

```python
import numpy as np
import pandas as pd
from sklearn.model_selection import GridSearchCV, StratifiedKFold
from sklearn.tree import DecisionTreeClassifier
from sklearn.utils.class_weight import compute_class_weight

from base import X_app, y_app

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
grille = {"max_depth": [2, 3, 4, 5, 6, 8, None],
          "min_samples_leaf": [1, 5, 10, 20],
          "class_weight": [None, "balanced"]}
recherche = GridSearchCV(DecisionTreeClassifier(random_state=0), grille,
                         cv=plis, scoring="f1", return_train_score=True)
recherche.fit(X_app, y_app)    # 56 réglages x 5 plis, sur l'apprentissage seulement

r = pd.DataFrame(recherche.cv_results_).sort_values("rank_test_score")
r["profondeur"] = r["param_max_depth"].fillna("sans limite")
r["poids"] = r["param_class_weight"].fillna("aucun")
r = r.rename(columns={"param_min_samples_leaf": "feuille min", "mean_train_score": "F1 app",
                      "mean_test_score": "F1 val", "std_test_score": "écart plis",
                      "rank_test_score": "rang"})
vue = ["rang", "profondeur", "feuille min", "poids", "F1 app", "F1 val", "écart plis"]
print(r[vue].head(4).round(3).to_string(index=False))
print(r[r["poids"] == "balanced"][vue].head(1).round(3).to_string(index=False, header=False))
print(f"retenu : {recherche.best_params_}")
poids = compute_class_weight("balanced", classes=np.array([0, 1]), y=y_app)
print(f"poids « balanced » : humain {poids[0]:.3f}, bot {poids[1]:.3f}")
```

```console
 rang  profondeur  feuille min poids  F1 app  F1 val  écart plis
    1           4            1 aucun   0.962   0.927       0.015
    2           3            1 aucun   0.959   0.920       0.016
    3 sans limite            1 aucun   1.000   0.916       0.022
    4           4            5 aucun   0.947   0.915       0.030
13 8 1 balanced 0.999 0.899 0.047
retenu : {'class_weight': None, 'max_depth': 4, 'min_samples_leaf': 1}
poids « balanced » : humain 0.521, bot 12.353
```

La recherche retient la profondeur 4, sans poids de classe, avec un F1 de validation de 0,927. La colonne « écart plis » est l'écart-type des cinq scores, la mesure de leur dispersion que tu connais depuis [[m1-eveil]]. Ce 0,015 est un tirage favorable. Refaite sur dix découpages différents, la validation croisée de l'arbre de profondeur 4 donne en moyenne 0,905, et ses cinquante scores de pli vont de 0,710 à 0,971, avec un écart-type de 0,049 (relancé dans le labo). La question [[eval-validation-croisee]] montre que la stratification n'y est presque pour rien : c'est le hasard du découpage. L'arbre sans limite arrive troisième à 0,916 : le gain de 0,011 est bien plus petit que cette dispersion, et tu ne dois pas le vendre comme une victoire. Sur les dix découpages, la profondeur 4 garde l'avantage neuf fois, de 0,006 à 0,036, et le perd d'un millième la dixième. Ce qui change nettement, c'est l'écart entre apprentissage et validation, qui passe de 0,084 à 0,035.

`class_weight="balanced"` donne bien un poids de 12,353 à chaque bot et de 0,521 à chaque humain, soit le rapport d'environ 24 annoncé. Sur ces données, il ne gagne rien : son meilleur réglage n'arrive qu'au treizième rang, à 0,899. C'est un levier à essayer, pas une recette, et la validation croisée tranche à ta place.

### Vérifier que le modèle ne recopie plus

Le script `memoire.py` reprend le troisième coup du choc avec les deux arbres.

```python
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, s1, y_app

vrai_bot = s1["profil"].str.startswith("bot_").astype(int)
erreurs = s1[(s1["est_bot"] != vrai_bot) & s1.index.isin(X_app.index)]

for nom, arbre in (("sans limite ", DecisionTreeClassifier(random_state=0)),
                   ("profondeur 4", DecisionTreeClassifier(max_depth=4, random_state=0))):
    arbre.fit(X_app, y_app)
    repete = (arbre.predict(erreurs[COLONNES]) == erreurs["est_bot"]).sum()
    print(f"{nom}  feuilles {arbre.get_n_leaves():2d}   exactitude sur l'apprentissage "
          f"{arbre.score(X_app, y_app):.1%}   étiquettes fausses répétées {repete} sur {len(erreurs)}")
```

```console
sans limite   feuilles 22   exactitude sur l'apprentissage 100.0%   étiquettes fausses répétées 6 sur 6
profondeur 4  feuilles 10   exactitude sur l'apprentissage 99.7%   étiquettes fausses répétées 0 sur 6
```

L'arbre régularisé n'a plus que 10 feuilles et ne répète aucune des six étiquettes fausses. Son exactitude d'apprentissage de 99,7 % correspond à 6 sessions sur 2100 où il contredit l'étiquette, et ce sont précisément les six erreurs de la modération. Il a « raté » exactement les cas où la modération avait tort : c'est le surapprentissage réparé, mesuré session par session.

### Choisir le seuil selon une règle écrite d'avance

L'arbre de profondeur 4 a des feuilles mélangées, donc des probabilités intermédiaires, et son seuil devient un vrai réglage. Écris la règle avant de regarder les chiffres, sinon tu choisiras celle qui t'arrange. Celle de Bot Hunter : le rappel le plus haut possible avec au plus 1 % d'humains bloqués, et à rappel égal, le moins d'humains bloqués. La règle s'applique à des probabilités que le modèle n'a pas apprises : `cross_val_predict` donne pour chaque session celle de l'arbre entraîné sans son pli. Sa documentation prévient que passer ces prédictions regroupées à une métrique n'est pas forcément une façon valide de mesurer la généralisation, et que le résultat peut différer de celui de `cross_val_score`. La table qui suit sert donc à placer le seuil, pas à annoncer une performance : ce sera le rôle du test. La question [[eval-seuil]] reprend cette séparation entre la probabilité et la décision.

```python
import numpy as np
from sklearn.model_selection import StratifiedKFold, cross_val_predict
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, s2, y_app

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
arbre = DecisionTreeClassifier(max_depth=4, random_state=0)

def tableau(nom, y, proba):
    y = np.asarray(y)
    print(f"{nom}\n  seuil    rappel   humains bloqués   précision")
    for s in sorted(set(proba.round(4)) | {0.5}):
        bloque = proba > s                     # bloquer si la probabilité dépasse le seuil
        if not bloque.any():
            continue
        vp, fp = (bloque & (y == 1)).sum(), (bloque & (y == 0)).sum()
        print(f"  {s:.4f}   {vp / (y == 1).sum():6.1%}   {fp:5d} ({fp / (y == 0).sum():4.1%})"
              f"    {vp / (vp + fp):6.1%}")

# Probabilités « hors pli » : chaque session est jugée par l'arbre qui ne l'a pas apprise.
tableau("Validation croisée sur l'apprentissage",
        y_app, cross_val_predict(arbre, X_app, y_app, cv=plis, method="predict_proba")[:, 1])

arbre.fit(X_app, y_app)
tableau("Semaine 2", s2["est_bot"], arbre.predict_proba(s2[COLONNES])[:, 1])
```

```console
Validation croisée sur l'apprentissage
  seuil    rappel   humains bloqués   précision
  0.0000    98.8%    1990 (98.8%)      4.1%
  0.0007    96.5%    1235 (61.3%)      6.2%
  0.0025    96.5%     883 (43.8%)      8.5%
  0.0031    94.1%     487 (24.2%)     14.1%
  0.0097    90.6%      44 (2.2%)     63.6%
  0.0149    90.6%      44 (2.2%)     63.6%
  0.0189    90.6%      19 (0.9%)     80.2%
  0.0282    90.6%       7 (0.3%)     91.7%
  0.1667    90.6%       3 (0.1%)     96.2%
  0.5000    89.4%       3 (0.1%)     96.2%
Semaine 2
  seuil    rappel   humains bloqués   précision
  0.0000   100.0%    2785 (98.8%)      6.1%
  0.0011     8.8%     120 (4.3%)     11.8%
  0.0244     8.3%      10 (0.4%)     60.0%
  0.5000     8.3%      10 (0.4%)     60.0%
```

Lis la première table du bas vers le haut, en baissant le seuil. Jusqu'à 0,0189, le rappel reste à 90,6 % pendant que les humains bloqués passent de 3 à 19. En dessous, quelques points de rappel coûtent des centaines d'humains : 94,1 % de rappel pour 487 humains bloqués. C'est le compromis de la courbe précision-rappel, chiffré. La règle exclut tout ce qui dépasse 1 % d'humains bloqués, garde le rappel maximal de 90,6 %, puis le moins d'humains bloqués : le seuil retenu est 0,1667. Il bat de peu le seuil par défaut de 0,5, qui perd un bot de plus pour le même nombre d'humains.

La seconde table répond à ta question du choc pour la semaine 2, et la réponse est non. Tant que le seuil reste au moins égal à 0,0011, le rappel ne dépasse pas 8,8 %. En dessous, l'arbre bloque d'un coup 98,8 % des humains. Les bots que l'arbre rate ont reçu la même petite probabilité que l'immense majorité des humains : aucun réglage de prudence ne les sépare.

Les deux scènes suivantes partagent leur curseur de seuil. Elles montrent l'arbre de profondeur 4 que le moteur entraîne sur toute la semaine 1, donc des chiffres légèrement différents de ceux du script, qui n'apprend que sur 70 %. Le plafond du rappel tant que l'on ne bloque pas presque tout le monde y vaut 8,3 % au lieu de 8,8 %, et la conclusion ne change pas.

```scene
type: courbe
id: m3-pr-semaine2
mesure: pr
donnees: [semaine1, semaine2]
semaine: 2
modele: {type: arbre, max_depth: 4, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes], libelle: "arbre de profondeur 4"}
curseurs:
  - {param: seuil, libelle: "seuil de décision sur la probabilité de bot", min: 0, max: 1, pas: 0.001, valeur: 0.5}
caption: "Sur la semaine 2, la courbe n'a que quelques marches : au-dessus de 0,02, le rappel plafonne à 7,7 % ; pour le faire monter à 99,4 %, il faut bloquer aussi les sessions de probabilité 0,0011, que l'arbre donne à 2832 sessions, et la précision tombe à 6,1 % : c'est bloquer presque tout le monde (relevés dans le labo)."
description: "Courbe précision-rappel de l'arbre de profondeur 4 entraîné sur la semaine 1 et jugé sur la semaine 2, avec le point du seuil courant ; un curseur règle le seuil, partagé avec la matrice de confusion qui suit."
```

```scene
type: matrice-seuil
id: m3-matrice-semaine2
donnees: [semaine1, semaine2]
semaine: 2
lie_a: m3-pr-semaine2
modele: {type: arbre, max_depth: 4, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes], libelle: "arbre de profondeur 4"}
curseurs:
  - {param: seuil, libelle: "seuil de décision sur la probabilité de bot", min: 0, max: 1, pas: 0.001, valeur: 0.5}
caption: "Au seuil de 0,5, quatre cases qui se lisent : 14 bots attrapés, 167 ratés, 5 humains bloqués, et une exactitude de 94,3 % qui ne dit rien de la case des bots ratés. Baisse le seuil : cette case ne se vide qu'en remplissant celle des humains bloqués (relevés dans le labo)."
description: "Matrice de confusion deux sur deux de l'arbre de profondeur 4 sur la semaine 2, avec l'exactitude, la précision, le rappel et le F1 en dessous ; le curseur de seuil est partagé avec la courbe précision-rappel."
```

### Le seul regard sur le test, puis la semaine 2

Le réglage et le seuil sont fixés, et tu n'y toucheras plus. Le script `rendu.py` regarde enfin le test, une fois, puis la semaine 2 profil par profil. L'arbre sans limite y figure pour mémoire, au même seuil, puisque ses probabilités valent 0 ou 1.

```python
from sklearn.metrics import confusion_matrix, f1_score
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, X_test, s1, s2, y_app, y_test

SEUIL = 0.1667                     # fixé sur la validation croisée, avant ce script
arbre = DecisionTreeClassifier(max_depth=4, random_state=0).fit(X_app, y_app)
libre = DecisionTreeClassifier(random_state=0).fit(X_app, y_app)   # pour mémoire

for nom, m, X, y in (("sans limite, test", libre, X_test, y_test),
                     ("retenu, test", arbre, X_test, y_test),
                     ("retenu, semaine 2", arbre, s2[COLONNES], s2["est_bot"])):
    p = (m.predict_proba(X)[:, 1] > SEUIL).astype(int)
    (vn, fp), (fn, vp) = confusion_matrix(y, p)
    print(f"{nom:18s} bots attrapés {vp:3d} sur {vp + fn:3d} (rappel {vp / (vp + fn):.1%})   "
          f"humains bloqués {fp:2d}   précision {vp / (vp + fp):.1%}   F1 {f1_score(y, p):.3f}")

p1 = arbre.predict_proba(X_test)[:, 1] > SEUIL
bloques = s1.loc[X_test.index[p1 & (y_test == 0).to_numpy()], "profil"]
print(f"retenu, test : profil réel des {len(bloques)} « humains bloqués » : {bloques.value_counts().to_dict()}")
p2 = arbre.predict_proba(s2[COLONNES])[:, 1] > SEUIL
print("semaine 2, part des sessions classées bot par profil :")
for profil, part in s2.assign(bot=p2).groupby("profil")["bot"].mean().items():
    print(f"  {profil:14s} {part:6.1%}")
```

```console
sans limite, test  bots attrapés  35 sur  36 (rappel 97.2%)   humains bloqués  6   précision 85.4%   F1 0.909
retenu, test       bots attrapés  35 sur  36 (rappel 97.2%)   humains bloqués  6   précision 85.4%   F1 0.909
retenu, semaine 2  bots attrapés  15 sur 181 (rappel 8.3%)   humains bloqués 10   précision 60.0%   F1 0.146
retenu, test : profil réel des 6 « humains bloqués » : {'bot_rapide': 4, 'tactile': 1, 'gros_cliqueur': 1}
semaine 2, part des sessions classées bot par profil :
  bot_furtif       0.0%
  bot_lent         0.0%
  bot_rapide     100.0%
  bureau           0.0%
  gros_cliqueur    1.7%
  tactile          0.6%
```

Sur le test, les deux arbres donnent les mêmes chiffres : 35 bots sur 36 et 6 humains bloqués. Un test de 900 sessions et 36 bots ne peut pas départager deux modèles dont la validation croisée ne diffère que de 0,011. Il y a mieux : sur les six « humains » bloqués, quatre sont des `bot_rapide` que la modération avait oubliés. Le modèle avait raison contre l'étiquette, et le score le compte comme une faute. Tout F1 mesuré contre ces étiquettes a donc un plafond, qui ne tient pas au modèle.

La régularisation ne t'a pas acheté un meilleur score de test ; elle t'a acheté un modèle honnête. Il ne recopie plus les erreurs, son réglage sort de la validation croisée, son seuil d'une règle écrite avant de voir les chiffres, et le test n'a servi à choisir quoi que ce soit. C'est exactement ce qu'il faut pour lire la dernière partie de la sortie sans se raconter d'histoire.

La semaine 2 n'a pas bougé : 15 bots sur 181, un rappel de 8,3 %, comme l'arbre sans limite du choc. La ligne par profil dit qui passe. Les `bot_rapide`, ceux que la semaine 1 contenait, sont attrapés à 100 %. Les `bot_lent` et les `bot_furtif` passent tous, et la composition du jeu, écrite dans `content/mlops/donnees/schema.json`, dit pourquoi : la semaine 1 ne contenait aucune session de ces deux profils. Aucun réglage ne fait apprendre à un modèle un comportement qu'on ne lui a jamais montré.

La conclusion de ton rapport s'écrit donc ainsi : régulariser a rendu le modèle honnête sur des données semblables à celles de l'apprentissage, et la semaine 2 n'est pas semblable. Le surapprentissage expliquait le 1,000 et les six étiquettes recopiées, pas les 166 bots ratés. Ces bots-là demandent autre chose qu'un réglage : une colonne qui décrit le rythme d'horloge des scripts ralentis, que construit [[m4-donnees]] ; une méthode qui repère sans étiquette les sessions trop semblables entre elles, celle que tu as vue dans [[m2b-non-supervise]] ; et un modèle surveillé puis réentraîné quand les bots changent, le sujet de [[m5-usine]].

Dans le Labo ML, le module L04, [[metriques-et-seuil]], te fait lire la matrice, calculer précision, rappel et F1 et placer le seuil selon un coût ; le module L05, [[surapprentissage-et-validation]], te fait régulariser un arbre, construire une validation croisée stratifiée et rendre un modèle en ne regardant le test qu'une fois.

## Le livrable

Le livrable du module est `m3/m3_rapport.py`. Il refait tout le chemin de la correction sans valeur écrite à la main : il choisit le réglage par validation croisée, applique la règle de seuil aux probabilités hors pli, regarde le test une fois, mesure la semaine 2 profil par profil, puis sauvegarde le modèle retenu avec joblib à côté du script. Le rapport met le modèle naïf à côté du modèle sur le test, et donne pour chaque jeu sa taille et sa part de bots, parce qu'un score sans ces deux repères ne se lit pas.

```python
"""Module 3, livrable : rapport de performance honnête et modèle régularisé."""
import os

import joblib
import numpy as np
from sklearn.dummy import DummyClassifier
from sklearn.metrics import confusion_matrix, f1_score, precision_score, recall_score
from sklearn.model_selection import GridSearchCV, StratifiedKFold, cross_val_predict
from sklearn.tree import DecisionTreeClassifier

from base import COLONNES, X_app, X_test, s2, y_app, y_test

def ligne(nom, y, p):
    (vn, fp), (fn, vp) = confusion_matrix(y, p, labels=[0, 1])
    print(f"  {nom:22s} {len(y):5d} sessions, {vp + fn:3d} bots ({(vp + fn) / len(y):.1%})   "
          f"attrapés {vp:3d}  ratés {fn:3d}  humains bloqués {fp:3d}   précision "
          f"{precision_score(y, p, zero_division=0):.3f}  rappel {recall_score(y, p):.3f}  "
          f"F1 {f1_score(y, p):.3f}")

plis = StratifiedKFold(n_splits=5, shuffle=True, random_state=0)
grille = {"max_depth": [2, 3, 4, 5, 6, 8, None], "min_samples_leaf": [1, 5, 10, 20],
          "class_weight": [None, "balanced"]}
choix = GridSearchCV(DecisionTreeClassifier(random_state=0), grille, cv=plis, scoring="f1")
choix.fit(X_app, y_app)
i = choix.best_index_
plis_f1 = [choix.cv_results_[f"split{k}_test_score"][i] for k in range(5)]
print("1. Réglage choisi par validation croisée stratifiée à 5 plis, sur l'apprentissage seul")
print(f"  {choix.best_params_}")
print(f"  F1 de validation {np.mean(plis_f1):.3f}, plis : {' '.join(f'{v:.3f}' for v in plis_f1)}")

# Seuil : règle écrite d'avance, appliquée aux probabilités hors pli de l'apprentissage.
proba = cross_val_predict(choix.best_estimator_, X_app, y_app, cv=plis,
                          method="predict_proba")[:, 1]
y = y_app.to_numpy()
candidats = [(((proba > s) & (y == 1)).sum(), -((proba > s) & (y == 0)).sum(), s)
             for s in sorted(set(proba) | {0.5})
             if ((proba > s) & (y == 0)).sum() <= 0.01 * (y == 0).sum()]
seuil = max(candidats)[2]
print("2. Seuil : le rappel le plus haut avec au plus 1 % d'humains bloqués, puis le moins")
print(f"  d'humains bloqués à rappel égal ; seuil retenu {seuil:.4f}")

modele = choix.best_estimator_            # réentraîné sur tout l'apprentissage (refit)
decide = lambda X: (modele.predict_proba(X)[:, 1] > seuil).astype(int)
naif = DummyClassifier(strategy="most_frequent").fit(X_app, y_app)
print("3. Mesures")
ligne("toujours humain, test", y_test, naif.predict(X_test))
ligne("modèle, test (1 fois)", y_test, decide(X_test))
ligne("modèle, semaine 2", s2["est_bot"], decide(s2[COLONNES]))
print("4. Semaine 2 par profil (part des sessions classées bot)")
for profil, part in s2.assign(p=decide(s2[COLONNES])).groupby("profil")["p"].mean().items():
    print(f"  {profil:14s} {part:6.1%}")

chemin = os.path.join(os.path.dirname(__file__), "modele_m3.joblib")
joblib.dump(modele, chemin)
print(f"5. Modèle sauvegardé : {os.path.basename(chemin)}")
```

```bash
lab/mlops/py.sh m3/m3_rapport.py
```

```console
1. Réglage choisi par validation croisée stratifiée à 5 plis, sur l'apprentissage seul
  {'class_weight': None, 'max_depth': 4, 'min_samples_leaf': 1}
  F1 de validation 0.927, plis : 0.909 0.938 0.938 0.941 0.909
2. Seuil : le rappel le plus haut avec au plus 1 % d'humains bloqués, puis le moins
  d'humains bloqués à rappel égal ; seuil retenu 0.1667
3. Mesures
  toujours humain, test    900 sessions,  36 bots (4.0%)   attrapés   0  ratés  36  humains bloqués   0   précision 0.000  rappel 0.000  F1 0.000
  modèle, test (1 fois)    900 sessions,  36 bots (4.0%)   attrapés  35  ratés   1  humains bloqués   6   précision 0.854  rappel 0.972  F1 0.909
  modèle, semaine 2       3000 sessions, 181 bots (6.0%)   attrapés  15  ratés 166  humains bloqués  10   précision 0.600  rappel 0.083  F1 0.146
4. Semaine 2 par profil (part des sessions classées bot)
  bot_furtif       0.0%
  bot_lent         0.0%
  bot_rapide     100.0%
  bureau           0.0%
  gros_cliqueur    1.7%
  tactile          0.6%
5. Modèle sauvegardé : modele_m3.joblib
```

Le rapport tient en cinq blocs que tu peux recopier tels quels dans une revue. Le premier dit comment le modèle a été choisi et avec quelle dispersion. Le deuxième donne la règle du seuil avant sa valeur. Le troisième place le modèle à côté du naïf sur le test, puis le mesure sur la semaine 2. Le quatrième dit qui passe. Le dernier sauvegarde le modèle dans un fichier, le geste par lequel [[m5-usine]] commencera avant d'apprendre à servir et à surveiller un modèle.

## Ce que tu sais maintenant demander

Devant un détecteur de bots qu'on te présente avec un score, tu sais maintenant poser trois questions, et tu sais où chercher la réponse.

- **Quelle est la part de bots dans les données, et que ferait le modèle naïf ?** Un 99 % ne se lit qu'à côté du 96 % de « toujours humain ». Demande la matrice de confusion, le rappel et la précision, et méfie-toi de toute exactitude présentée seule sur une classe rare.
- **L'écart entre apprentissage et validation dit-il que le modèle a mémorisé ?** Un score d'apprentissage parfait et une validation nettement plus basse signalent le surapprentissage. Demande la validation croisée stratifiée, sa dispersion entre plis, et si le test a servi à choisir quoi que ce soit.
- **Le jeu de test ressemble-t-il à ce que le modèle verra demain ?** Ton test était tiré de la semaine 1, et il a promis 97 % de rappel à un modèle qui en a fait 8 % la semaine suivante. Un rapport honnête mesure aussi sur des données plus récentes, profil par profil quand c'est possible.

## Sources

- #link https://scikit-learn.org/stable/modules/model_evaluation.html#precision-recall-and-f-measures — scikit-learn, guide « Metrics and scoring », section « Precision, recall and F-measures » : définitions de la précision et du rappel, F1 comme moyenne harmonique, courbe précision-rappel obtenue en faisant varier le seuil de décision.
- #link https://scikit-learn.org/stable/modules/model_evaluation.html#confusion-matrix — scikit-learn, même guide, section « Confusion matrix » : chaque ligne correspond à la vraie classe, et d'autres références prennent la convention inverse.
- #link https://scikit-learn.org/stable/modules/model_evaluation.html#dummy-estimators — scikit-learn, même guide, section « Dummy estimators » : comparer son modèle à des règles simples est un contrôle de bon sens, et la stratégie `most_frequent` prédit toujours la classe la plus fréquente de l'apprentissage.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#k-fold — scikit-learn, guide « Cross-validation » : un jeu de test doit rester à part pour l'évaluation finale ; principe de la validation croisée à k plis.
- #link https://scikit-learn.org/stable/modules/cross_validation.html#stratified-k-fold — scikit-learn, même guide, section « Stratified K-fold » : chaque pli garde à peu près la même part de chaque classe que l'ensemble, comparé à KFold sur des classes déséquilibrées.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.model_selection.cross_val_predict.html — scikit-learn, référence de `cross_val_predict` : chaque session reçoit la prédiction du modèle entraîné sans son pli, et passer ces prédictions à une métrique n'est pas forcément une mesure valide de la généralisation (docstring relue dans le conteneur, version 1.9.1).
- #link https://scikit-learn.org/stable/modules/learning_curve.html#validation-curve — scikit-learn, guide « Validation curves » : deux scores bas signalent le sous-apprentissage, un score d'apprentissage haut et un score de validation bas le surapprentissage ; la courbe d'apprentissage fait varier le nombre d'exemples.
- #link https://scikit-learn.org/stable/modules/grid_search.html#model-selection-development-and-evaluation — scikit-learn, guide « Tuning the hyper-parameters of an estimator » : évaluer le modèle retenu sur des échantillons que la recherche de réglages n'a pas vus, d'où le découpage en jeu de développement et jeu d'évaluation.
- #link https://scikit-learn.org/stable/modules/tree.html#tips-on-practical-use — scikit-learn, guide « Decision Trees », section « Tips on practical use » : les arbres surapprennent facilement ; `max_depth` limite la taille, `min_samples_leaf` évite les feuilles d'une seule session, avec 5 comme valeur de départ.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.tree.DecisionTreeClassifier.html — scikit-learn, référence de `DecisionTreeClassifier` : `max_depth=None` développe les nœuds jusqu'à des feuilles pures, `class_weight="balanced"` pondère à l'inverse de la fréquence des classes, et `predict_proba` rend la part de la classe dans la feuille.
- #link https://scikit-learn.org/stable/modules/linear_model.html#logistic-regression — scikit-learn, guide « Linear Models », section « Logistic regression » : la régression logistique est régularisée par défaut, et `C` est l'inverse de la force de régularisation.
- #link https://developers.google.com/machine-learning/crash-course/classification/accuracy-precision-recall — Google, Machine Learning Crash Course, « Accuracy, recall, precision » : sur un jeu à 1 % de positifs, un modèle qui prédit toujours négatif fait 99 % d'exactitude sans servir à rien ; le F1 est préférable sur des classes déséquilibrées.
- #link https://doi.org/10.1371/journal.pone.0118432 — Saito et Rehmsmeier, « The Precision-Recall Plot Is More Informative than the ROC Plot When Evaluating Binary Classifiers on Imbalanced Datasets », PLOS ONE 10(3), 2015 : sur des classes déséquilibrées, la courbe ROC peut tromper et la courbe précision-rappel renseigne mieux.
- #link https://jmlr.org/papers/v11/cawley10a.html — Cawley et Talbot, « On Over-fitting in Model Selection and Subsequent Selection Bias in Performance Evaluation », JMLR 11, 2010 : choisir un réglage par validation croisée peut surapprendre ce critère, d'une ampleur comparable à l'écart entre algorithmes, et biaiser l'évaluation.
