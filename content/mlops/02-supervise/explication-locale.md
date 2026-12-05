---
id: sup-explication-locale
titre: "Comment expliquer une décision individuelle d'un modèle complexe ?"
niveau: 4
tags: [interpretabilite, entretien]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend trois choses : savoir ce qu'une forêt ne donne pas, connaître les méthodes
d'explication locale, valeurs de Shapley et LIME, avec leur principe, et surtout leurs
limites. Il teste ta maturité : présenter une explication après coup comme la raison exacte
du modèle, ou ignorer qu'un modèle lisible peut éviter le problème, inquiète.

## Réponse en 30 secondes

Une forêt ne donne qu'un score et des importances globales, pas la raison d'une décision.
Les valeurs de Shapley répartissent l'écart entre la prédiction d'une session et une
prédiction moyenne entre les colonnes, en essayant toutes les combinaisons de colonnes.
LIME ajuste un petit modèle linéaire autour de la session. Sur le détecteur, pour un humain
bloqué à 0,552, le calcul exact attribue +0,321 à l'écart-type des intervalles. Mais le
résultat dépend des sessions de référence choisies, le calcul exact explose avec le nombre de
colonnes, et une explication fabriquée après coup n'est pas la raison du modèle. Pour une
décision qui touche une personne, un modèle lisible donne une explication exacte.

## Comprendre

Pars d'une plainte réelle de l'épisode [[m2a-supervise]]. La session 4813635, un humain qui
clique vite, est bloquée par une forêt de 200 arbres entraînée sur quatre mesures : vitesse
de clic, intervalle moyen entre requêtes, écart-type de ces intervalles et linéarité de la
souris. La forêt lui donne une probabilité d'être un bot de 0,552. Une **explication locale**
répond à « pourquoi cette session-là ? », alors qu'une importance globale répond à « quelles
colonnes comptent en général ? ». La forêt ne fournit que la seconde.

La première méthode vient de la théorie des jeux. Les **valeurs de Shapley** partagent un
gain entre des joueurs selon leur contribution moyenne. Ici, le gain est l'écart entre la
probabilité de la session et une probabilité de référence, et les joueurs sont les colonnes.
Pour savoir ce qu'une colonne apporte, on compare la prédiction avec et sans elle, pour
chaque groupe possible des autres colonnes, puis on fait une moyenne pondérée. Une colonne
« absente » prend la valeur de sessions de référence, appelées le fond.

Avec quatre colonnes, il y a 2⁴ = 16 groupes, et le calcul exact reste faisable. Le script le
fait avec un fond de 100 sessions d'apprentissage : la probabilité moyenne du fond vaut
0,067, et la session est à 0,552. Les valeurs de Shapley répartissent l'écart : +0,321 pour
l'écart-type des intervalles, +0,121 pour la vitesse, +0,062 pour la linéarité, −0,020 pour
l'intervalle moyen. Leur somme, ajoutée au départ, retombe exactement sur 0,552. Lundberg et
Lee appellent cette propriété la précision locale, local accuracy : c'est la première des
trois qui définissent leur méthode **SHAP**, pour SHapley Additive exPlanations, publiée en
2017.

Cette explication est instructive : pour la forêt, c'est le rythme régulier des requêtes qui
a surtout fait basculer la session, alors que la logistique, pour la même personne, attribue
le plus gros poids à la vitesse. Deux modèles, deux raisons.

Les limites apparaissent dès qu'on change un réglage. Avec un autre tirage de 100 sessions,
la vitesse passe de +0,121 à +0,127 ; avec un fond de 100 humains, à +0,147, et le départ
tombe à 0,002. La réponse dépend de la question « par rapport à quoi ? ». Le calcul exact
coûte 16 groupes fois 100 sessions, soit 1600 prédictions ; avec 20 colonnes, il en faudrait
2²⁰ fois 100, plus de cent millions. Les outils réels approchent donc ces valeurs, par
exemple avec Kernel SHAP, proposé dans le même article, qui n'évalue qu'un échantillon des
groupes.

Enfin, remplacer une colonne par celle d'une autre session suppose les colonnes
indépendantes. Les deux intervalles du détecteur sont corrélés à 0,883 : le mélange fabrique
des sessions qui n'existent pas, rythme lent mais très régulier, et le modèle est interrogé
hors de ses données. L'article de SHAP définit la prédiction « sans » une colonne comme une
moyenne conditionnelle, prise sur les sessions qui partagent les valeurs des colonnes présentes.
Le script en calcule la version simplifiée : les colonnes absentes prennent les valeurs du fond,
quelles que soient les colonnes présentes. L'article présente cette indépendance comme une
hypothèse de simplification.

**LIME**, pour Local Interpretable Model-agnostic Explanations, proposé par Ribeiro, Singh et
Guestrin en 2016, procède autrement. Il génère des
variantes de la session, demande au modèle sa réponse, et ajuste un modèle simple, par exemple
linéaire, qui imite le modèle complexe dans ce voisinage. Ses auteurs précisent que cette
fidélité est locale, pas globale. Cynthia Rudin en tire la conclusion de fond en 2019 : une
explication après coup ne peut pas être parfaitement fidèle au modèle, sinon elle serait le
modèle. Pour bloquer un compte, elle recommande un modèle interprétable dès le départ.

## Vérifie-le toi-même

Enregistre le script dans `mes-scripts/shapley.py`. Prédis la colonne qui recevra la plus
grande part, puis si les trois fonds donneront les mêmes valeurs.

```python
import json
from itertools import combinations
from math import factorial

import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import train_test_split

with open("content/mlops/donnees/semaine1.json", encoding="utf-8") as f:
    brut = json.load(f)
s1 = pd.DataFrame(brut["lignes"], columns=brut["colonnes"])
QUATRE = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms", "linearite_souris"]
X_app, X_test, y_app, y_test = train_test_split(
    s1[QUATRE], s1["est_bot"], test_size=0.3, stratify=s1["est_bot"], random_state=42)
foret = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0).fit(X_app, y_app)
x = X_test[s1.loc[X_test.index, "session_id"] == 4813635].iloc[0]
n = len(QUATRE)

def valeur(coalition, fond):
    """P(bot) moyenne quand les colonnes de la coalition prennent la valeur de x
    et les autres celle de chaque session du fond."""
    melange = fond.copy()
    for c in coalition:
        melange[c] = x[c]
    return foret.predict_proba(melange)[:, 1].mean()

def shapley(fond):
    v = {S: valeur(S, fond) for k in range(n + 1) for S in combinations(QUATRE, k)}
    phi = {}
    for c in QUATRE:
        autres = [d for d in QUATRE if d != c]
        phi[c] = sum(factorial(k) * factorial(n - k - 1) / factorial(n)
                     * (v[tuple(d for d in QUATRE if d in S or d == c)] - v[S])
                     for k in range(n) for S in combinations(autres, k))
    return v[()], phi

print(f"session 4813635 : P(bot) selon la forêt = {foret.predict_proba(x.to_frame().T)[0, 1]:.3f}")
fonds = {
    "100 sessions au hasard (graine 0)": X_app.sample(100, random_state=0),
    "100 sessions au hasard (graine 1)": X_app.sample(100, random_state=1),
    "100 humains étiquetés": X_app[y_app == 0].sample(100, random_state=0),
}
for nom, fond in fonds.items():
    depart, phi = shapley(fond)
    print(f"\nfond : {nom}, P(bot) moyenne du fond {depart:.3f}")
    for c, p in phi.items():
        print(f"  {c:26s} {p:+.3f}")
    print(f"  départ + somme = {depart + sum(phi.values()):.3f}")
```

```bash
lab/mlops/py.sh mes-scripts/shapley.py
```

```console
session 4813635 : P(bot) selon la forêt = 0.552

fond : 100 sessions au hasard (graine 0), P(bot) moyenne du fond 0.067
  clics_par_min              +0.121
  intervalle_moyen_ms        -0.020
  intervalle_ecart_type_ms   +0.321
  linearite_souris           +0.062
  départ + somme = 0.552

fond : 100 sessions au hasard (graine 1), P(bot) moyenne du fond 0.042
  clics_par_min              +0.127
  intervalle_moyen_ms        -0.014
  intervalle_ecart_type_ms   +0.338
  linearite_souris           +0.059
  départ + somme = 0.552

fond : 100 humains étiquetés, P(bot) moyenne du fond 0.002
  clics_par_min              +0.147
  intervalle_moyen_ms        -0.006
  intervalle_ecart_type_ms   +0.346
  linearite_souris           +0.063
  départ + somme = 0.552
```

La fonction `shapley` applique la formule de Shapley : pour chaque colonne, la moyenne
pondérée de ce qu'elle ajoute à chacun des groupes formés par les trois autres. Le classement
des colonnes tient pour les trois fonds, mais les valeurs bougent, et le point de départ
passe de 0,067 pour le premier fond à 0,002 pour le fond d'humains.

## Idée reçue

« SHAP donne la vraie raison de la décision. » SHAP donne une répartition d'un écart entre
colonnes, par rapport à un fond que tu as choisi, sous une hypothèse d'indépendance que les
données violent souvent. Sur le détecteur, changer de fond déplace la part de la vitesse de
+0,121 à +0,147. C'est un outil d'enquête utile pour l'équipe qui maintient le modèle ; ce
n'est pas une justification à opposer à une personne bloquée.

## Relances probables

- **SHAP et l'importance par permutation, quelle différence ?** La permutation est globale :
  elle mesure la perte de score sur tout un jeu de test. Shapley est local : il explique une
  prédiction, par rapport à un fond. Les deux répondent à des questions différentes, voir
  [[sup-importance]].
- **Pourquoi ne pas expliquer la forêt par un arbre unique qui l'imite ?** C'est un modèle de
  substitution : il est lisible, mais il ne reproduit la forêt qu'en partie, et rien ne
  garantit qu'il soit fidèle sur la session qu'on doit expliquer. C'est l'objection de Rudin.
- **Que répondre au support pour la session 4813635 ?** Avec la forêt, une tendance : son
  rythme de requêtes très régulier l'a rapprochée des bots. Avec la logistique, une addition
  exacte, colonne par colonne, que le support peut relire, voir [[sup-logistique]].

## Ce qui distingue une réponse senior

Un senior relie la méthode au destinataire. Pour l'équipe qui débogue le modèle, SHAP sur un
échantillon de décisions sert à repérer une colonne suspecte, une fuite ou un biais. Pour la
personne bloquée, il préfère un modèle lisible ou une règle de recours humain, parce qu'une
explication qui change avec le fond ne se défend pas. Il chiffre le coût : sur le détecteur,
la forêt gagne 0,063 de F1 sur la logistique, et un arbre de profondeur 3 en récupère près de
la moitié en restant lisible, voir [[sup-interpretabilite]]. Enfin, il fixe et documente le
fond, la version du modèle et la méthode, pour qu'une explication donnée aujourd'hui se
rejoue demain.

## Sources

- #link https://arxiv.org/abs/1705.07874 — Scott Lundberg et Su-In Lee, « A Unified Approach to Interpreting Model Predictions » (NIPS 2017) : SHAP attribue à chaque colonne une importance pour une prédiction donnée, à partir des valeurs de Shapley, seule solution additive vérifiant trois propriétés, dont la précision locale (la somme des parts plus la valeur de départ redonne la prédiction) ; calcul exact difficile, approché par Kernel SHAP ; indépendance des colonnes présentée comme hypothèse facultative qui simplifie le calcul.
- #link https://arxiv.org/abs/1602.04938 — Marco Tulio Ribeiro, Sameer Singh et Carlos Guestrin, « "Why Should I Trust You?": Explaining the Predictions of Any Classifier » (KDD 2016) : LIME explique la prédiction de n'importe quel classifieur en apprenant un modèle interprétable localement autour d'elle ; fidélité locale, pas globale.
- #link https://arxiv.org/abs/1811.10154 — Cynthia Rudin, « Stop Explaining Black Box Machine Learning Models for High Stakes Decisions and Use Interpretable Models Instead » (2019) : une explication après coup ne peut pas être parfaitement fidèle au modèle ; pour les décisions à fort enjeu, préférer un modèle interprétable.
- #link https://scikit-learn.org/stable/modules/permutation_importance.html — scikit-learn, guide « Permutation feature importance » : la baisse de score quand on mélange une colonne, mesurée sur tout un jeu de données, donc une importance globale.
