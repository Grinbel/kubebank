---
id: usine-decalage-entrainement-service
titre: "Qu'est-ce que le décalage entre entraînement et service ?"
niveau: 2
tags: [production, pipeline, preparation]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut entendre que le même modèle peut recevoir en production des données préparées autrement
qu'à l'entraînement, et que cette panne est souvent silencieuse. Il attend le remède : une seule
préparation, embarquée avec le modèle, et des colonnes désignées par leur nom. La réponse qui
inquiète recopie la préparation à la main dans le service.

## Réponse en 30 secondes

Le décalage entraînement-service, training-serving skew, est un écart entre la performance du
modèle à l'entraînement et en service. La première cause que listent les règles de Google est une
préparation des données différente entre les deux chemins de code. Sur Bot Hunter, un service qui oublie une colonne
provoque une erreur franche ; un service qui envoie les six colonnes dans l'ordre inverse ne
provoque aucune erreur, et classe 2 sessions bot au lieu de 129. Le remède est un seul code de
préparation, rangé dans le modèle par un `Pipeline`, et des colonnes nommées que scikit-learn
vérifie.

## Comprendre

Le modèle de Bot Hunter lit six colonnes dans un ordre précis : cinq mesures de la session, puis
`regularite`, une colonne construite qui divise l'écart-type des intervalles entre requêtes par
leur moyenne. À l'entraînement, ce calcul vit dans le script du data scientist. En production, le
service qui appelle le modèle est souvent écrit par une autre personne, dans un autre dépôt, et la
même préparation y est réécrite à la main. Deux copies d'un même calcul finissent par diverger.

Le labo simule deux divergences ordinaires. Si le service oublie `regularite`, il envoie cinq
colonnes, et scikit-learn refuse : `X has 5 features, but RandomForestClassifier is expecting 6
features`. C'est une bonne panne, parce qu'elle se voit. Si le service envoie les six colonnes dans
l'ordre inverse, rien ne proteste. Un tableau numpy n'a pas de noms de colonnes, seulement des
positions ; la forêt compare donc la linéarité de la souris aux seuils appris pour l'intervalle
moyen, et répond. Elle classe 2 sessions bot sur la semaine 2, au lieu de 129, sans une ligne
d'avertissement.

Les règles du machine learning publiées par Google définissent ce décalage comme un écart entre la
performance à l'entraînement et en service. Elles lui donnent trois causes : une préparation
différente dans les deux chaînes de code, des données qui changent entre l'entraînement et le
service, et une boucle de rétroaction entre le modèle et ce qu'il observe. La deuxième cause est la
dérive, traitée dans [[usine-derive-donnees-ou-concept]]. Ici, c'est la première.

```diagram
type: blocks
caption: "Deux copies de la préparation divergent en silence : la forêt reçoit six nombres et répond, quel que soit leur ordre."
nodes:
  - {id: brut, label: session brute, sub: "5 mesures", at: [1, 2], style: ext}
  - {id: prep1, label: préparation d'entraînement, sub: "script du data scientist", at: [2, 1]}
  - {id: prep2, label: préparation du service, sub: "réécrite à la main", at: [2, 3], style: muted}
  - {id: modele, label: forêt, sub: "6 colonnes, un ordre", at: [3, 2], style: accent}
edges:
  - brut -> prep1
  - brut -> prep2
  - prep1 -> modele: ordre appris
  - prep2 -> modele: ordre inversé, aucune erreur
```

Le remède a deux parties. La première supprime la seconde copie : on range la préparation dans le
modèle lui-même. Un `Pipeline` de scikit-learn enchaîne une ou plusieurs transformations et un
estimateur en un seul objet, et `FunctionTransformer` fait d'une fonction Python, ici le calcul de
`regularite`, une étape de ce pipeline. Le service n'envoie plus que les cinq mesures brutes, et le
fichier sérialisé fait le reste. La règle 32 de Google dit la même chose : réutiliser le code entre
la chaîne d'entraînement et celle du service chaque fois que c'est possible.

La seconde partie donne des noms aux colonnes. Un modèle scikit-learn entraîné sur un DataFrame
pandas retient leurs noms dans `feature_names_in_`. Au moment de prédire, il compare les noms reçus
aux noms appris, et refuse un DataFrame aux colonnes dans un autre ordre : `Feature names must be in
the same order as they were in fit`. La panne silencieuse devient bruyante. Il reste un écart que
ni l'un ni l'autre ne voit, une valeur calculée autrement mais sous le bon nom ; Google conseille
pour lui d'enregistrer les features, les colonnes que le modèle lit, vues en service et de les comparer à celles de l'entraînement.

## Vérifie-le toi-même

Enregistre ce script à la racine du dépôt sysbank sous `usine-decalage.py`. Prédis ce que fait
chaque modèle quand les colonnes arrivent à l'envers.

```python
# Le service prépare les données autrement que l'entraînement : bruit ou silence ?
import pandas as pd
from sklearn.ensemble import RandomForestClassifier

VARS = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
        "linearite_souris", "nb_requetes", "regularite"]
def charge(semaine):
    d = pd.read_csv(f"content/mlops/donnees/semaine{semaine}.csv")
    d["regularite"] = (d.intervalle_ecart_type_ms / d.intervalle_moyen_ms).round(3)
    return d
s1, s2 = charge(1), charge(2)

nu = RandomForestClassifier(200, min_samples_leaf=3, random_state=0)
nu.fit(s1[VARS].to_numpy(), s1.est_bot)             # entraîné sur un tableau sans noms
bon = nu.predict(s2[VARS].to_numpy())
inverse = nu.predict(s2[VARS[::-1]].to_numpy())     # le service range les colonnes à l'envers
print(f"tableau sans noms : {bon.sum()} classées bot, puis {inverse.sum()} à l'envers, sans erreur")

nomme = RandomForestClassifier(200, min_samples_leaf=3, random_state=0)
nomme.fit(s1[VARS], s1.est_bot)                     # entraîné sur un DataFrame aux colonnes nommées
print("noms retenus     :", list(nomme.feature_names_in_))
try:
    nomme.predict(s2[VARS[::-1]])
except ValueError as e:
    print("à l'envers       : ValueError,", str(e).splitlines()[1])
```

```bash
lab/mlops/py.sh usine-decalage.py
```

```console
tableau sans noms : 129 classées bot, puis 2 à l'envers, sans erreur
noms retenus     : ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes', 'regularite']
à l'envers       : ValueError, Feature names must be in the same order as they were in fit.
```

Les deux forêts sont identiques à l'entraînement ; seule la façon de leur passer les colonnes
change. Le correctif complet, avec `FunctionTransformer` et un module de préparation partagé par
l'entraînement et l'API, est le livrable de l'épisode [[m5-usine]].

## Idée reçue

« Si le service se trompait de préparation, le modèle lèverait une erreur. » Il n'en lève que si le
nombre de colonnes change, ou si les colonnes portent des noms qu'il peut comparer. Avec un tableau
numpy du bon nombre de colonnes, il répond toujours : le labo passe de 129 à 2 sessions classées
bot sans aucun message.

## Relances probables

- **Le schéma d'entrée de l'API ne suffit-il pas ?** Il refuse une requête incomplète ou absurde à
  la porte. Il ne voit pas une préparation fausse derrière la porte, puisque chaque valeur, prise
  seule, reste valide.
- **Comment détecter un décalage qui a déjà eu lieu ?** En enregistrant les features calculées en
  service pour une partie des requêtes, et en les comparant à celles que la chaîne d'entraînement
  calcule pour les mêmes sessions. C'est la règle 29 de Google.
- **Un tableau numpy passé à un modèle entraîné sur un DataFrame ?** scikit-learn prédit, avec un
  avertissement, `X does not have valid feature names`. Le contrôle des noms ne protège donc que si
  le service envoie lui aussi un DataFrame.

## Sources

- #link https://developers.google.com/machine-learning/guides/rules-of-ml#training-serving_skew — Google, « Rules of Machine Learning », section « Training-Serving Skew » : écart entre performance à l'entraînement et en service, causé par une préparation différente, un changement des données ou une boucle de rétroaction.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_32_re-use_code_between_your_training_pipeline_and_your_serving_pipeline_whenever_possible — Google, « Rules of Machine Learning », règle 32 : réutiliser le code entre la chaîne d'entraînement et celle du service chaque fois que c'est possible.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#rule_29_the_best_way_to_make_sure_that_you_train_like_you_serve_is_to_save_the_set_of_features_used_at_serving_time_and_then_pipe_those_features_to_a_log_to_use_them_at_training_time — Google, « Rules of Machine Learning », règle 29 : enregistrer les features vues en service pour vérifier leur cohérence avec l'entraînement.
- #link https://scikit-learn.org/stable/common_pitfalls.html#inconsistent-preprocessing — scikit-learn, « Common pitfalls », section « Inconsistent preprocessing » : appliquer aux données nouvelles la même transformation qu'à l'apprentissage, de préférence dans un Pipeline.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.FunctionTransformer.html — scikit-learn, `FunctionTransformer` : faire d'une fonction Python quelconque une étape d'un pipeline.
