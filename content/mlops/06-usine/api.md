---
id: usine-api
titre: "Comment sert-on un modèle derrière une API ?"
niveau: 1
tags: [api, fastapi, docker]
verifie: labo
---

## Ce que l'intervieweur cherche

Il veut entendre les trois gestes de base : charger le modèle une seule fois au démarrage,
refuser une entrée mal formée avant qu'elle n'atteigne le modèle, et offrir une route de santé
que l'orchestrateur peut interroger. La réponse qui inquiète recharge le fichier à chaque requête,
ou envoie au modèle tout ce qui arrive sans le vérifier.

## Réponse en 30 secondes

On écrit un petit service HTTP, par exemple avec FastAPI, qui charge l'artefact du modèle une
seule fois au démarrage et le garde en mémoire. Sur Bot Hunter, charger le fichier coûte environ
95 millisecondes, une prédiction environ 6 : le recharger à chaque requête rendrait chaque réponse
environ dix-sept fois plus lente. La route `/predire` valide la requête contre un schéma d'entrée, avec types
et bornes, et répond 422 si un champ manque ou sort des bornes. La route `/sante` dit si le
service est debout. Le tout tourne dans un conteneur construit sur l'image même de l'entraînement.

## Comprendre

Prends l'API du labo, `lab/mlops/api/app.py`. Elle sert la forêt aléatoire de 200 arbres
entraînée sur la semaine 1 du jeu Bot Hunter, enregistrée dans un fichier par `joblib`. Ce
fichier s'appelle un artefact : le produit fini de l'entraînement, celui qu'on livre. Une API,
pour application programming interface, est ici une porte d'entrée HTTP avec un format de
question et un format de réponse : le site envoie les mesures d'une session, le service répond
par une probabilité de bot.

Le premier geste est de charger l'artefact une fois. Le fichier contient 200 arbres à
reconstruire en mémoire, et le labo mesure ce que cela coûte : environ 95 millisecondes pour le
chargement, contre 6 pour une prédiction. Un service qui recharge le modèle à chaque requête passe
donc l'essentiel de son temps à relire le même fichier. L'API du labo le charge en tête du module,
au démarrage d'uvicorn, le serveur HTTP qui fait tourner l'application. La documentation de
FastAPI propose une variante plus propre, la fonction `lifespan`, qui charge le modèle au démarrage de
l'application, juste avant qu'elle commence à recevoir des requêtes, et non pendant l'import du
module : un simple test automatique qui importe le module n'attend alors plus le chargement.

Le deuxième geste est de valider l'entrée. La classe `Session` de l'API est un schéma pydantic :
cinq champs, leur type, et des bornes comme `Field(ge=0, le=1)`, « supérieur ou égal à 0,
inférieur ou égal à 1 », pour la linéarité de la souris. FastAPI vérifie chaque requête contre ce
schéma avant d'appeler la fonction. Une linéarité de 1,7, impossible, est refusée avec le code
422 et le nom du champ fautif ; un champ manquant aussi. Le modèle, lui, ne verra jamais ces
valeurs : une forêt répondrait à 1,7 sans broncher, puisqu'elle ne fait que comparer des nombres
à des seuils.

Le troisième geste est d'exposer l'état du service. La route `/sante` répond 200 avec les
versions de Python et de scikit-learn et le nom du modèle chargé. C'est elle qu'interroge une
sonde de Kubernetes pour savoir si le conteneur doit recevoir du trafic ou être redémarré ; le
domaine Kubernetes détaille ces sondes dans [[pod-probes]]. Une route `/metriques` compte en plus
les requêtes et la part de sessions classées bot, ce qui prépare la surveillance.

```diagram
type: blocks
caption: Le modèle est chargé une fois au démarrage ; chaque requête passe par le schéma avant d'atteindre la forêt.
nodes:
  - {id: site, label: site web, sub: "POST /predire", at: [1, 1], style: ext}
  - {id: schema, label: schéma pydantic, sub: "types et bornes", at: [2, 1]}
  - {id: foret, label: forêt en mémoire, sub: "chargée au démarrage", at: [3, 1], style: accent}
  - {id: refus, label: réponse 422, sub: "champ fautif nommé", at: [2, 2], style: muted}
  - {id: fichier, label: artefact joblib, sub: "lu une seule fois", at: [3, 2], style: store}
  - {id: sonde, label: sonde Kubernetes, sub: "GET /sante", at: [4, 1], style: ext}
groups:
  - {label: "conteneur de l'API", from: [2, 1], to: [3, 2]}
edges:
  - site -> schema: JSON
  - schema -> foret: valide
  - schema -> refus: invalide
  - fichier -> foret: démarrage
  - sonde -> foret: 200 ?
```

Le conteneur, enfin, est construit sur la même image que l'entraînement, épinglée par son
empreinte. C'est la condition pour que le fichier se recharge sans surprise, parce qu'un artefact
scikit-learn ne se recharge de façon garantie qu'avec exactement les versions qui l'ont écrit.

## Vérifie-le toi-même

Lance d'abord `lab/mlops/py.sh lab/mlops/scenarios/07-serialise.py` si le dossier
`lab/mlops/modeles/` est vide : il écrit l'artefact. Enregistre ensuite ce script à la racine du
dépôt sysbank sous `usine-charger-une-fois.py`. Prédis combien de prédictions tiennent dans le
temps d'un seul chargement.

```python
# Pourquoi l'API charge le modèle une seule fois, au démarrage : ce que coûte chaque geste.
import time
import joblib, numpy as np

fichier = "lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib"     # écrit par 07-serialise.py
t = time.perf_counter()
for _ in range(10):
    modele = joblib.load(fichier)
chargement = (time.perf_counter() - t) / 10

session = np.array([[8.1, 9024, 1047, 0.843, 75, 0.116]])          # un bot ralenti
t = time.perf_counter()
for _ in range(100):
    proba = modele.predict_proba(session)[0, 1]
prediction = (time.perf_counter() - t) / 100
print(f"charger le fichier : {1000 * chargement:6.1f} ms")
print(f"une prédiction     : {1000 * prediction:6.1f} ms  (probabilité bot {proba:.4f})")
```

```bash
lab/mlops/py.sh usine-charger-une-fois.py
```

```console
charger le fichier :   94.3 ms
une prédiction     :    5.7 ms  (probabilité bot 0.5735)
```

Les durées changent d'une machine et d'un lancement à l'autre ; le rapport, autour de seize, reste.
Lance maintenant l'API dans un conteneur, interrogée depuis un second conteneur sur un réseau
Docker privé.

```bash
lab/mlops/scenarios/09-api.sh
```

```console
GET /sante
----------
  200 {'statut': 'ok', 'python': '3.12.16', 'sklearn': '1.9.1', 'modele': 'bot-hunter-sklearn-1.9.1.joblib', 'seuil': 0.5, 'variables': ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes', 'regularite']}
[…]
POST /predire avec une entrée absurde (linéarité 1,7)
-----------------------------------------------------
  422 Input should be less than or equal to 1 (champ linearite_souris)

POST /predire sans le champ nb_requetes
---------------------------------------
  422 Field required (champ nb_requetes)

Rejouer toute la semaine 2 à travers l'API
------------------------------------------
  3000 requêtes en 20.8 s (6.9 ms par requête)
  bots attrapés : 125 sur 181 ; sessions classées bot : 129
[…]
```

Les deux entrées mal formées n'atteignent pas le modèle. Les 3000 sessions rejouées donnent
129 sessions classées bot, exactement comme le script d'entraînement.

## Idée reçue

« Le schéma d'entrée protège le modèle de toutes les erreurs. » Il protège la porte : il refuse
un champ manquant, un mauvais type ou une valeur hors bornes. Il ne voit pas une préparation
fausse derrière la porte, par exemple des colonnes rangées dans un autre ordre que
l'entraînement, ni une entrée valide mais d'un genre nouveau, comme un bot qui imite un humain.

## Relances probables

- **Pourquoi ne pas lancer un script Python à chaque visite ?** Parce que chaque lancement
  relirait l'artefact, soit environ 95 millisecondes de plus par requête dans le labo. Un service
  qui garde le modèle en mémoire répond en quelques millisecondes.
- **Que doit répondre `/sante` ?** Au minimum que le processus répond ; utilement, quel modèle et
  quelles versions sont chargés. Une sonde Kubernetes s'en sert pour retirer du trafic un
  conteneur qui ne répond plus, voir [[pod-probes]].
- **Et si les versions du serveur diffèrent de celles du modèle ?** L'API du labo lit la fiche du
  modèle au démarrage et refuse de démarrer, plutôt que de servir des prédictions non garanties.
  C'est le sujet de [[usine-marche-sur-mon-pc]].

## Sources

- #link https://fastapi.tiangolo.com/advanced/events/#use-case — FastAPI, « Lifespan Events », section « Use Case » : des modèles de machine learning partagés entre les requêtes, chargés une fois avant de servir plutôt qu'à chaque requête, et l'inconvénient d'un chargement en tête de module pour les tests.
- #link https://fastapi.tiangolo.com/tutorial/body-fields/ — FastAPI, « Body - Fields » : déclarer des contraintes de validation sur les champs d'un modèle pydantic avec `Field`.
- #link https://fastapi.tiangolo.com/deployment/docker/ — FastAPI, « FastAPI in Containers - Docker » : servir une application FastAPI dans une image Docker.
- #link https://scikit-learn.org/stable/model_persistence.html#replicating-the-training-environment-in-production — scikit-learn, « Model persistence », section « Replicating the training environment in production » : utiliser les mêmes dépendances et les mêmes versions à l'entraînement et en production.
