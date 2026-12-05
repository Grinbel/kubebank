---
id: m5-usine
module: 5
titre: "L'usine : ça marchait sur mon PC, puis les bots ont changé"
resume: "Ton détecteur part dans une API en conteneur : il avertit, puis casse, parce que le serveur n'est pas ta machine ; réparé, il se met à rater des bots sans la moindre erreur, et seule une surveillance écrite d'avance le voit."
objectifs:
  - "Servir un modèle par une API FastAPI dans un conteneur, avec exactement la préparation de l'entraînement."
  - "Rendre un entraînement et un déploiement reproductibles : versions, image, graine, artefact et sa fiche."
  - "Distinguer dérive des données et dérive de concept, et les mesurer avec le PSI, le test de Kolmogorov-Smirnov, la sortie du modèle et le rappel retardé."
  - "Écrire un plan surveillance, alerte, réentraînement, promotion, avec un retour arrière possible."
prerequis: [m4-donnees]
livrable: "Une API de détection monitorée avec un plan de mise à jour."
questions_critiques: [6]
---

## L'expérience

À la fin de l'épisode 4, [[m4-donnees]], tu as un modèle dont tu peux être fier. C'est une forêt aléatoire de 200 arbres, entraînée sur la semaine 1, qui lit les cinq mesures brutes d'une session plus la colonne construite `regularite`, l'écart-type des intervalles divisé par leur moyenne. Sur la semaine 2, elle rattrape les bots ralentis que tous les modèles précédents laissaient passer. Il reste à la sortir de ton terminal : un modèle qui ne tourne que dans un script ne bloque aucun bot. Le mettre en production, c'est le faire répondre à d'autres programmes, à toute heure, sur une autre machine que la tienne. C'est le sujet du MLOps, contraction de machine learning et operations : tout ce qui fait vivre un modèle après l'entraînement.

La première étape est de transformer le modèle en fichier. Un modèle scikit-learn est un objet Python en mémoire, avec ses 200 arbres et leurs seuils ; quand le script s'arrête, il disparaît. La **sérialisation** l'écrit sur disque sous forme d'octets, pour qu'un autre programme le recharge plus tard tel quel. La bibliothèque `joblib`, installée avec scikit-learn, le fait en une ligne avec `joblib.dump`. Le fichier obtenu s'appelle un artefact : c'est le produit fini de l'entraînement, celui qu'on livre. Ce que contient ce fichier, et le risque qu'il fait courir à qui le charge, sont détaillés dans [[usine-serialisation]].

Le script ci-dessous entraîne la forêt de l'épisode 4, l'enregistre, puis écrit à côté une fiche en JSON. Cette fiche note les versions de Python, scikit-learn et numpy qui ont produit le modèle, la liste des colonnes dans leur ordre, et les probabilités obtenues sur la semaine 2. Tu verras plus bas pourquoi cette fiche compte autant que le modèle. Range-le sous `lab/mlops/scenarios/m5_serialise.py`, à côté de `commun.py`, et lance-le avec `lab/mlops/py.sh` comme les scripts des épisodes précédents.

```python
# Entraîne le modèle de l'épisode 4 et l'enregistre dans un fichier, avec sa fiche.
import hashlib, json, platform
import joblib, numpy as np, sklearn
from sklearn.ensemble import RandomForestClassifier
from commun import NUMERIQUES, ajoute_regularite, charge

VARS = NUMERIQUES + ["regularite"]          # 5 mesures + la colonne construite
s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
modele = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=1)
modele.fit(s1[VARS].to_numpy(), s1.est_bot.to_numpy())

base = f"lab/mlops/modeles/bot-hunter-sklearn-{sklearn.__version__}"
joblib.dump(modele, base + ".joblib")       # le modèle devient un fichier
proba = modele.predict_proba(s2[VARS].to_numpy())[:, 1]
fiche = {"sklearn": sklearn.__version__, "numpy": np.__version__,
         "python": platform.python_version(), "variables": VARS,
         "proba_semaine2": [round(float(p), 6) for p in proba]}
with open(base + ".reference.json", "w", encoding="utf-8") as f:
    json.dump(fiche, f)                     # la fiche voyage avec le modèle

print(f"Python {fiche['python']}, scikit-learn {fiche['sklearn']}, numpy {fiche['numpy']}")
with open(base + ".joblib", "rb") as f:
    contenu = f.read()
print(f"fichier : {base}.joblib ({len(contenu)} octets)")
print(f"sha256  : {hashlib.sha256(contenu).hexdigest()}")
print(f"semaine 2 : {int((proba >= 0.5).sum())} sessions classées bot sur {len(proba)}")
```

```console
Python 3.12.16, scikit-learn 1.9.1, numpy 2.5.5
fichier : lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib (709801 octets)
sha256  : 84f0f552e2e47398c4534decab825be46874a87a7c430a8b8dee706ccb34df0e
semaine 2 : 129 sessions classées bot sur 3000
```

La ligne `sha256` est l'empreinte du fichier : une suite de 64 caractères calculée à partir de chacun de ses octets, qui change entièrement si un seul octet change. Lance le script une deuxième fois : l'empreinte est la même, au caractère près. Ce n'est pas un hasard, c'est le résultat de trois choix déjà faits, la graine fixe `random_state=0`, les mêmes données et les mêmes versions. Retiens ce chiffre de 129 sessions classées bot sur la semaine 2 : il servira d'étalon dans tout l'épisode.

Il faut maintenant que d'autres programmes puissent interroger le modèle. Le site qui reçoit une connexion ne va pas lancer un script Python à chaque visite. Il envoie une requête HTTP à un service qui garde le modèle chargé en mémoire et répond en quelques millisecondes. Ce service s'appelle une API de prédiction, pour application programming interface : une porte d'entrée documentée, avec un format de question et un format de réponse. Le labo en fournit une, `lab/mlops/api/app.py`, écrite avec FastAPI, un cadre Python qui transforme des fonctions en routes HTTP.

Voici le cœur de `app.py`. La classe `Session` décrit le **schéma d'entrée** : les cinq champs qu'une requête doit contenir, leur type, et des bornes. La route `/predire` calcule `regularite` comme à l'entraînement, range les six valeurs dans l'ordre et demande la probabilité au modèle.

```python
class Session(BaseModel):
    """Les mesures d'une session. Les bornes refusent une entrée absurde (réponse 422)."""
    clics_par_min: float = Field(ge=0, le=1000)
    intervalle_moyen_ms: float = Field(gt=0)
    intervalle_ecart_type_ms: float = Field(ge=0)
    linearite_souris: float = Field(ge=0, le=1)
    nb_requetes: int = Field(ge=1)


@app.post("/predire")
def predire(s: Session):
    # La feature construite du module 4, calculée ici comme à l'entraînement.
    regularite = round(s.intervalle_ecart_type_ms / s.intervalle_moyen_ms, 3)
    x = np.array([[s.clics_par_min, s.intervalle_moyen_ms, s.intervalle_ecart_type_ms,
                   s.linearite_souris, s.nb_requetes, regularite]])
    proba = float(modele.predict_proba(x)[0, 1])
    bot = proba >= SEUIL
    compteurs["requetes"] += 1
    compteurs["bots"] += int(bot)
    for nom, v in zip(VARIABLES, x[0]):
        compteurs["sommes"][nom] += float(v)
    return {"proba_bot": round(proba, 4), "est_bot": bot, "regularite": regularite}
```

`Field(ge=0, le=1)` veut dire « supérieur ou égal à 0, inférieur ou égal à 1 ». FastAPI s'appuie sur la bibliothèque pydantic pour vérifier chaque requête contre ce schéma avant même d'appeler ta fonction. Le fichier contient aussi deux autres routes : `/sante`, qui dit si le service est debout et avec quelles versions, et `/metriques`, qui compte les requêtes et les sessions classées bot depuis le démarrage. La question [[usine-api]] reprend ce service route par route.

L'API tourne dans un conteneur Docker, la même image que celle de tous tes scripts. Le scénario `lab/mlops/scenarios/09-api.sh` crée un réseau Docker privé, démarre l'API, puis l'interroge depuis un second conteneur branché sur ce réseau. Voici la commande qui démarre l'API. Le script lance la même, avec le chemin de la racine du dépôt à la place de `$PWD`, et ajoute au nom du conteneur et du réseau un suffixe propre à chaque lancement, pour que deux lancements simultanés ne se gênent pas.

```bash
docker run -d --rm --name sysbank-mlops-api --hostname api --network sysbank-mlops-net \
  --label sysbank-mlops=1 -u "$(id -u):$(id -g)" -v "$PWD:/labo:ro" -w /labo \
  sysbank-mlops:2026-12-05 uvicorn --app-dir lab/mlops/api app:app --host 0.0.0.0 --port 8000
```

- `-d` : lance le conteneur en arrière-plan et rend la main tout de suite.
- `--rm` : supprime le conteneur dès qu'il s'arrête, pour ne rien laisser derrière.
- `--name sysbank-mlops-api` : donne un nom au conteneur ; sur le réseau du labo, ce nom sert d'adresse au client.
- `--hostname api` : le nom de machine vu de l'intérieur, neutre dans les journaux.
- `--network sysbank-mlops-net` : branche le conteneur sur le réseau privé du labo, et sur lui seul.
- `--label sysbank-mlops=1` : une étiquette qui permet à `down.sh` de retrouver tout ce que le labo a créé.
- `-u "$(id -u):$(id -g)"` : fait tourner le processus avec ton numéro d'utilisateur et de groupe, que donnent `id -u` et `id -g`.
- `-v "$PWD:/labo:ro"` : monte le dossier courant, la racine du dépôt, sous `/labo` dans le conteneur ; `:ro` le rend accessible en lecture seule.
- `-w /labo` : le dossier de travail du processus dans le conteneur.
- `--app-dir lab/mlops/api` : dit à uvicorn, le serveur HTTP qui fait tourner l'application FastAPI, où trouver le module `app`.
- `--host 0.0.0.0` : écoute sur toutes les interfaces du conteneur, pour que le second conteneur puisse le joindre.
- `--port 8000` : le port TCP sur lequel l'API répond.

Avant de lancer le scénario entier, prédis une chose : en rejouant les 3000 sessions de la semaine 2 à travers l'API, obtiendras-tu les mêmes 129 sessions classées bot que le script ?

```bash
lab/mlops/scenarios/09-api.sh
```

```console
GET /sante
----------
  200 {'statut': 'ok', 'python': '3.12.16', 'sklearn': '1.9.1', 'modele': 'bot-hunter-sklearn-1.9.1.joblib', 'seuil': 0.5, 'variables': ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes', 'regularite']}

POST /predire : une session humaine et un bot ralenti de la semaine 2
---------------------------------------------------------------------
  bureau    {'clics_par_min': 6.5, 'intervalle_moyen_ms': 3344, 'intervalle_ecart_type_ms': 2770, 'linearite_souris': 0.393, 'nb_requetes': 20}
            -> 200 {'proba_bot': 0.0, 'est_bot': False, 'regularite': 0.828}
  bot_lent  {'clics_par_min': 8.1, 'intervalle_moyen_ms': 9024, 'intervalle_ecart_type_ms': 1047, 'linearite_souris': 0.843, 'nb_requetes': 75}
            -> 200 {'proba_bot': 0.5735, 'est_bot': True, 'regularite': 0.116}

POST /predire avec une entrée absurde (linéarité 1,7)
-----------------------------------------------------
  422 Input should be less than or equal to 1 (champ linearite_souris)

POST /predire sans le champ nb_requetes
---------------------------------------
  422 Field required (champ nb_requetes)

Rejouer toute la semaine 2 à travers l'API
------------------------------------------
  3000 requêtes en 21.6 s (7.2 ms par requête)
  bots attrapés : 125 sur 181 ; sessions classées bot : 129
[…]
```

Tout est au vert. L'API répond 200, le code HTTP du succès, sur `/sante`. Le bot ralenti, qui clique à une vitesse humaine, est démasqué par sa régularité de métronome : 0,116, quand l'humain de bureau est à 0,828. Une linéarité de 1,7, impossible puisque la mesure va de 0 à 1, est refusée par un code 422, celui qu'utilise FastAPI pour une requête mal formée, avec le nom du champ fautif ; un champ manquant aussi. Et les 3000 sessions rejouées donnent exactement 129 sessions classées bot, comme le script. La durée, elle, change à chaque lancement et dépend de la machine : ce n'est pas un chiffre de référence.

La scène montre le plan qui rend ce succès possible, la régularité contre la linéarité de la souris en semaine 2. Le bouton entoure les bots ralentis.

```scene
type: nuage-2d
id: m5-regularite-linearite
donnees: semaine2
x: regularite
y: linearite_souris
semaine: 2
couleur: est_bot
surligne: {filtre: {profil: bot_lent}, libelle: "bots ralentis", bouton: true}
caption: "Les bots ralentis se rangent à gauche, loin des humains de bureau : dans le labo, leur régularité médiane vaut 0,17 contre 0,99, et le modèle déployé classe bot 114 des 120 bots ralentis. Quelques points de bots restent pourtant au milieu des humains, vers 0,94 ; garde-les en tête."
description: "Nuage de points de la semaine 2, régularité des intervalles en abscisse et linéarité de la souris en ordonnée, humains et bots en deux couleurs ; un bouton entoure les sessions des bots ralentis."
```

Ton modèle est devenu un service. C'est le moment où, dans un vrai projet, on annonce la mise en production.

## Le choc

Le choc arrive en deux temps, comme dans le document de départ du parcours : « ça marche sur mon PC, mais ça crashe sur le serveur », puis « le modèle devient nul car les bots ont changé de stratégie ».

### Premier temps : le serveur n'est pas ton PC

Le serveur de production n'est pas ta machine. Il a été installé il y a quelque temps, par quelqu'un d'autre, et ses bibliothèques n'ont pas les mêmes versions que les tiennes. Le labo simule trois serveurs de ce genre avec trois images Docker. L'image `proche` est un serveur un peu en retard : même Python, même numpy, mais scikit-learn 1.6.1 au lieu de 1.9.1. L'image `ancien` est un serveur resté en 2023 : Python 3.11, numpy 1.24, scikit-learn 1.2.2. L'image `ancien-np126` est la même où quelqu'un a mis numpy à jour en 1.26.

Le script suivant fait ce que ferait le serveur : il recharge l'artefact avec `joblib.load`, compte les avertissements, puis recalcule les probabilités de la semaine 2 et les compare à celles de la fiche. Range-le sous `lab/mlops/scenarios/m5_charge.py`.

```python
# Recharge sur « le serveur » le modèle enregistré sur « le PC », et compare.
import collections, json, platform, warnings
import joblib, numpy as np, sklearn
from commun import ajoute_regularite, charge

fichier = "lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib"
fiche = json.load(open(fichier.replace(".joblib", ".reference.json")))
print(f"serveur : Python {platform.python_version()}, scikit-learn {sklearn.__version__}, "
      f"numpy {np.__version__} ; modèle fait avec scikit-learn {fiche['sklearn']}")

with warnings.catch_warnings(record=True) as w:
    warnings.simplefilter("always")         # compter chaque avertissement
    try:
        modele = joblib.load(fichier)
    except Exception as e:
        raise SystemExit(f"ÉCHEC au chargement : {type(e).__name__}: {str(e).splitlines()[0]}")
vus = collections.Counter(x.category.__name__ for x in w)
for categorie, n in vus.items():
    print(f"{categorie} émis {n} fois, par exemple :")
    print(f"  {w[0].message}".split(" For more info")[0])

s2 = ajoute_regularite(charge(2))
proba = modele.predict_proba(s2[fiche["variables"]].to_numpy())[:, 1]
ref = np.array(fiche["proba_semaine2"])
print(f"classées bot : {int((proba >= 0.5).sum())} (sur le PC : {int((ref >= 0.5).sum())}) ; "
      f"décisions différentes : {int(((proba >= 0.5) != (ref >= 0.5)).sum())} sur {len(ref)}")
```

Commence par le serveur un peu en retard. Avant de lancer, prédis ce qui va se passer quand scikit-learn 1.6.1 ouvre un modèle écrit par scikit-learn 1.9.1 : une erreur, un avertissement, ou rien du tout ? Et si ça charge, combien de décisions changent sur 3000 ?

```bash
lab/mlops/py.sh --image proche lab/mlops/scenarios/m5_charge.py
```

- `--image proche` : lance le script dans l'image du serveur un peu en retard, au lieu de l'image de travail.

```console
serveur : Python 3.12.16, scikit-learn 1.6.1, numpy 2.5.5 ; modèle fait avec scikit-learn 1.9.1
InconsistentVersionWarning émis 202 fois, par exemple :
  Trying to unpickle estimator DecisionTreeClassifier from version 1.9.1 when using version 1.6.1. This might lead to breaking code or invalid results. Use at your own risk.
classées bot : 129 (sur le PC : 129) ; décisions différentes : 0 sur 3000
```

Le modèle se charge, avec 202 avertissements, à peu près un par arbre de la forêt. Le message est explicite : ce chargement « pourrait casser le code ou donner des résultats invalides », à tes risques. Et pourtant les 3000 décisions sont identiques. C'est le piège le plus sournois de l'épisode, parce qu'il ne fait rien de visible. Sur un vrai serveur, ces avertissements finissent dans un journal que personne ne lit, et l'équipe conclut que tout va bien. Ça a marché par chance, sur ce modèle et ces deux versions ; rien ne garantit que la prochaine mise à jour se passera aussi bien.

Passe au serveur resté en 2023. Même question : avertissement ou erreur ?

```bash
lab/mlops/py.sh --image ancien lab/mlops/scenarios/m5_charge.py
```

- `--image ancien` : l'image du serveur de 2023, Python 3.11, numpy 1.24.4, scikit-learn 1.2.2.

```console
serveur : Python 3.11.18, scikit-learn 1.2.2, numpy 1.24.4 ; modèle fait avec scikit-learn 1.9.1
ÉCHEC au chargement : ModuleNotFoundError: No module named 'numpy._core'
```

Cette fois, c'est la panne franche. Remarque ce que dit le message : le problème n'est pas scikit-learn, c'est numpy, une bibliothèque que tu n'as jamais choisie explicitement et qui est arrivée avec scikit-learn. L'administrateur du serveur fait alors ce que tout le monde ferait, il met numpy à jour en 1.26 et relance.

```bash
lab/mlops/py.sh --image ancien-np126 lab/mlops/scenarios/m5_charge.py
```

- `--image ancien-np126` : le même serveur de 2023, avec numpy monté en 1.26.4.

```console
serveur : Python 3.11.18, scikit-learn 1.2.2, numpy 1.26.4 ; modèle fait avec scikit-learn 1.9.1
ÉCHEC au chargement : ValueError: node array from the pickle has an incompatible dtype:
```

Une panne en cache une autre. La première réparation a fait passer le chargement un cran plus loin, jusque dans les arbres, et c'est maintenant le format interne d'un nœud d'arbre qui ne correspond plus. Tu sais déjà corriger un modèle qui se trompe ; tu ne sais pas encore expliquer pourquoi un fichier qui marche chez toi refuse de s'ouvrir ailleurs.

Il y a une troisième façon de rater le passage en production, et celle-là ne demande aucun écart de versions. Le service qui appelle le modèle est souvent écrit par une autre personne, dans un autre dépôt. Imagine deux erreurs ordinaires dans ce code : il oublie de calculer `regularite`, ou il range les six colonnes dans un autre ordre que l'entraînement. Prédis le résultat de chacune avant de lancer le script.

```python
# Deux erreurs du service qui appelle le modèle, sans aucun écart de versions.
import joblib
from commun import NUMERIQUES, ajoute_regularite, charge

modele = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
s2 = ajoute_regularite(charge(2))
VARS = NUMERIQUES + ["regularite"]          # l'ordre de l'entraînement

# 1. Le service a oublié de calculer regularite : 5 colonnes au lieu de 6.
try:
    modele.predict(s2[NUMERIQUES].to_numpy())
except ValueError as e:
    print(f"1. ValueError: {e}")

# 2. Le service envoie les 6 colonnes, mais dans l'ordre inverse.
bon = modele.predict(s2[VARS].to_numpy())
inverse = modele.predict(s2[VARS[::-1]].to_numpy())
print(f"2. aucune erreur ; classées bot : {bon.sum()} dans le bon ordre, "
      f"{inverse.sum()} dans le désordre ; décisions changées : {(bon != inverse).sum()}")
```

```console
1. ValueError: X has 5 features, but RandomForestClassifier is expecting 6 features as input.
2. aucune erreur ; classées bot : 129 dans le bon ordre, 2 dans le désordre ; décisions changées : 131
```

La première erreur est bruyante, et c'est une bonne nouvelle : scikit-learn compte les colonnes et refuse net. La seconde est silencieuse. Le modèle reçoit six nombres, il ne sait pas lesquels sont lesquels, et il répond. Il classe 2 sessions bot au lieu de 129, sans une ligne d'avertissement. Une panne silencieuse est pire qu'un plantage, parce que personne ne la cherche.

### Second temps : tout est vert, et pourtant

Suppose que tout cela soit réglé : le serveur a les bonnes versions, le service envoie les bonnes colonnes. L'API sert la semaine 2 jour après jour. Les codes HTTP sont à 200, la latence est stable, le journal ne contient aucune erreur. L'indicateur le plus direct que le service peut calculer seul, sans attendre personne, est la part de sessions qu'il classe bot. Elle était de 4,0 % en semaine 1.

Les vraies réponses, elles, arrivent plus tard. L'équipe de modération examine les signalements, confirme ou infirme, et ses étiquettes reviennent quelques jours après. C'est seulement là qu'on peut calculer le rappel, la part des vrais bots que le modèle a attrapés. Prédis deux nombres avant de lire la suite : la part classée bot que voit le service en semaine 2, et le rappel que révèleront les étiquettes.

La scène montre ce que voit ton tableau de bord en production, jour par jour : la dérive de la linéarité de la souris, que tu apprendras à mesurer plus bas, et la part de sessions classées bot. Le bouton révèle ce que les étiquettes ont dit ensuite.

```scene
type: courbe
id: m5-tableau-de-bord
mesure: chronique
donnees: [semaine1, semaine2]
x: linearite_souris
series: [psi, part_bot]
modele: {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, regularite]}
curseurs:
  - {param: seuil_alerte, libelle: "seuil d'alerte du PSI", min: 0, max: 0.5, pas: 0.01, valeur: 0.25}
revele:
  bouton: "Ce que la modération a confirmé"
  texte: "Relevé dans le labo : 125 bots attrapés sur 181, un rappel de 69,1 % sur la semaine, entre 56,2 % et 76,9 % selon les jours. Les 45 bots furtifs sont tous passés."
caption: "La part classée bot reste entre 3,7 % et 5,0 % chaque jour, comme en semaine 1 : rien ne signale les bots qui passent. Prédis le rappel avant d'appuyer."
description: "Deux séries jour par jour sur la semaine 2 : l'indice de stabilité de la linéarité de la souris et la part de sessions classées bot par la forêt de l'épisode 4, avec une ligne horizontale réglable pour le seuil d'alerte ; un bouton révèle le rappel mesuré ensuite."
```

Voici le script qui produit les deux points de vue, celui du service puis celui des étiquettes.

```python
# La semaine 2 en production : ce que le service voit, puis ce que la modération révèle.
import joblib
from sklearn.metrics import f1_score, recall_score
from commun import NUMERIQUES, ajoute_regularite, charge, pct

modele = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
VARS = NUMERIQUES + ["regularite"]
s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
p1, p2 = modele.predict(s1[VARS].to_numpy()), modele.predict(s2[VARS].to_numpy())

print("Ce que le service voit tout seul : la part de sessions classées bot")
print(f"  semaine 1 {pct(p1.mean())}   semaine 2 {pct(p2.mean())}")

print("Ce que les étiquettes de la modération disent, quelques jours plus tard")
print(f"  part de bots  semaine 1 {pct(s1.est_bot.mean())}   semaine 2 {pct(s2.est_bot.mean())}")
print(f"  semaine 2 : {int(p2[s2.est_bot == 1].sum())} bots attrapés sur {s2.est_bot.sum()}, "
      f"rappel {pct(recall_score(s2.est_bot, p2))}, F1 {f1_score(s2.est_bot, p2):.3f}")
for jour, d in s2.groupby(s2.debut.str[:10]):
    p = modele.predict(d[VARS].to_numpy())
    print(f"  {jour}  {d.est_bot.sum():3d} bots   rappel {pct(recall_score(d.est_bot, p))}")

print("Semaine 2, par profil (vérité du générateur, que la production ignore)")
for profil in ("bureau", "gros_cliqueur", "tactile", "bot_rapide", "bot_lent", "bot_furtif"):
    d = s2[s2.profil == profil]
    print(f"  {profil:13s} {int(p2[d.index].sum()):3d} classées bot sur {len(d)}")
```

```console
Ce que le service voit tout seul : la part de sessions classées bot
  semaine 1   4.0 %   semaine 2   4.3 %
Ce que les étiquettes de la modération disent, quelques jours plus tard
  part de bots  semaine 1   4.0 %   semaine 2   6.0 %
  semaine 2 : 125 bots attrapés sur 181, rappel  69.1 %, F1 0.806
  2026-11-09   24 bots   rappel  70.8 %
  2026-11-10   27 bots   rappel  74.1 %
  2026-11-11   27 bots   rappel  59.3 %
  2026-11-12   21 bots   rappel  76.2 %
  2026-11-13   24 bots   rappel  75.0 %
  2026-11-14   26 bots   rappel  76.9 %
  2026-11-15   32 bots   rappel  56.2 %
Semaine 2, par profil (vérité du générateur, que la production ignore)
  bureau          0 classées bot sur 1530
  gros_cliqueur   0 classées bot sur 240
  tactile         0 classées bot sur 1050
  bot_rapide     15 classées bot sur 15
  bot_lent      114 classées bot sur 120
  bot_furtif      0 classées bot sur 45
```

Le service voit 4,3 % de sessions classées bot, presque comme en semaine 1. Il n'a aucune raison de s'inquiéter. Les étiquettes disent pourtant que les bots sont passés de 4,0 % à 6,0 % du trafic, et que le modèle n'en attrape que 69,1 %, avec des jours à 56 %. Le modèle n'est pas « nul » au sens où il s'effondrerait : il attrape les bots rapides et les bots ralentis. Il ne bloque aucun humain, d'aucun profil. Il a un trou précis, les bots furtifs, ces sessions qui rejouent une session humaine enregistrée et que l'épisode 2B, [[m2b-non-supervise]], a découvertes par le clustering. Aucun des 45 n'est classé bot.

Le choc tient en une phrase : aucune erreur, aucun code HTTP rouge, aucun indicateur immédiat ne dit que près d'un bot sur trois passe. Tu as maintenant trois questions. Pourquoi un fichier de modèle dépend-il de versions que tu n'as pas choisies ? Pourquoi le service peut-il calculer autre chose que l'entraînement sans s'en rendre compte ? Et comment savoir, sans attendre les étiquettes, que le monde a changé sous ton modèle ?

## La théorie

### Un modèle, c'est du code, des données, des versions et une graine

Commence par la première question : que contient vraiment le fichier `.joblib` ? `joblib` s'appuie sur pickle, le format de sérialisation de Python. La documentation de Python est précise sur un point qui explique tout : les fonctions et les classes sont enregistrées par leur nom complet, pas par leur code. Le fichier dit « pour reconstruire cet objet, importe telle classe de tel module », et c'est le Python qui charge qui va chercher ce module chez lui. Le script suivant cherche ces noms de modules dans les octets du fichier, puis regarde ce qui existe dans l'environnement qui le lance.

```python
# Que contient le fichier du modèle ? Des noms de modules Python à importer au chargement.
import re
import numpy as np, sklearn
from sklearn.tree._tree import NODE_DTYPE

contenu = open("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib", "rb").read()
noms = sorted(set(re.findall(rb"(?:sklearn|numpy|joblib)\.[\w.]+", contenu)))
print("modules nommés dans le fichier :", ", ".join(n.decode() for n in noms))

print(f"ce Python : numpy {np.__version__}, scikit-learn {sklearn.__version__}")
for module in ("numpy.core", "numpy._core"):
    try:
        __import__(module)
        print(f"  import {module} : oui")
    except ImportError:
        print(f"  import {module} : non")
print("  champs d'un nœud d'arbre :", ", ".join(NODE_DTYPE.names))
```

Lancé trois fois, dans l'image de travail puis dans `ancien` et `ancien-np126` avec l'option `--image`, il donne ceci ; la ligne des modules, identique dans les trois cas, n'est recopiée qu'une fois.

```console
modules nommés dans le fichier : joblib.numpy_pickle, numpy._core.multiarray, sklearn.ensemble._forest, sklearn.tree._classes, sklearn.tree._tree
ce Python : numpy 2.5.5, scikit-learn 1.9.1
  import numpy.core : oui
  import numpy._core : oui
  champs d'un nœud d'arbre : left_child, right_child, feature, threshold, impurity, n_node_samples, weighted_n_node_samples, missing_go_to_left
[…]
ce Python : numpy 1.24.4, scikit-learn 1.2.2
  import numpy.core : oui
  import numpy._core : non
  champs d'un nœud d'arbre : left_child, right_child, feature, threshold, impurity, n_node_samples, weighted_n_node_samples
[…]
ce Python : numpy 1.26.4, scikit-learn 1.2.2
  import numpy.core : oui
  import numpy._core : oui
  champs d'un nœud d'arbre : left_child, right_child, feature, threshold, impurity, n_node_samples, weighted_n_node_samples
```

Les deux pannes du choc s'expliquent ligne à ligne. Le fichier demande `numpy._core.multiarray`. Avec numpy 2.0, le module interne `numpy.core` a été renommé `numpy._core`, et le guide de migration de numpy précise que numpy 2 et 1.26 savent relire les fichiers l'un de l'autre, mais pas les versions 1.25 et plus anciennes. Numpy 1.24 ne connaît pas ce nom, d'où le `ModuleNotFoundError`. Numpy 1.26 le connaît, alors le chargement avance jusqu'aux arbres. Là, scikit-learn 1.9.1 a écrit des nœuds à huit champs, dont `missing_go_to_left`, ajouté quand les arbres ont appris à gérer les valeurs manquantes en version 1.3 ; scikit-learn 1.2.2 en attend sept, et refuse le tableau. La question [[usine-marche-sur-mon-pc]] refait ce diagnostic serveur par serveur.

La documentation de scikit-learn le dit sans détour : il n'existe aucune façon supportée de charger un modèle entraîné avec une autre version de scikit-learn. Si cela marche parfois, comme avec l'image `proche`, c'est « entièrement non supporté et déconseillé ». L'avertissement `InconsistentVersionWarning` est la seule trace que laisse ce pari. La même page recommande d'utiliser exactement les mêmes dépendances et les mêmes versions à l'entraînement et en production, dépendances indirectes comprises.

La conclusion porte un nom, la **reproductibilité** : la capacité de refaire le même modèle et de le faire tourner à l'identique ailleurs. Un modèle n'est pas seulement un fichier. C'est le code qui l'a produit, les données d'entraînement, les versions exactes de chaque bibliothèque, et la graine qui fixe ses tirages aléatoires. Si l'un des quatre change, tu as un autre modèle, ou un modèle qui ne s'ouvre plus. Le labo épingle les quatre. Le fichier `lab/mlops/requirements.txt` fixe chaque paquet à sa version exacte, y compris ceux que tu n'as pas demandés. La liste complète de ce qu'il faut figer est dans [[usine-reproductibilite]].

```text
numpy==2.5.5
pandas==3.1.2
scikit-learn==1.9.1
scipy==1.18.1
joblib==1.6.0
fastapi==0.165.1
uvicorn==0.55.0
httpx==0.29.0
# dépendances transitives
[…]
pydantic==2.14.4
starlette==1.10.0
threadpoolctl==3.8.0
```

Reste le système et Python lui-même. Une image Docker les fige, à condition de la désigner sans ambiguïté. Une étiquette comme `python:3.12-slim` est mobile : la documentation de Docker rappelle que l'éditeur peut la faire pointer vers une nouvelle image à tout moment. L'empreinte de l'image, son digest, ne bouge jamais. C'est pourquoi le `Dockerfile` du labo écrit les deux dès ses premières instructions.

```text
ARG PYTHON_IMAGE=python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
FROM ${PYTHON_IMAGE}
```

La même documentation note le prix de ce choix : une base épinglée ne reçoit plus seule ses correctifs de sécurité, il faut la mettre à jour exprès. C'est un échange assumé, la stabilité contre la maintenance.

Il reste un point que le choc n'a pas montré mais que la sérialisation implique. Si le fichier peut demander d'importer un module, il peut demander d'appeler n'importe quelle fonction. Le script suivant fabrique un objet dont la recette de reconstruction est « appelle `print` avec ce texte ».

```python
# Charger un pickle, c'est exécuter ce que le fichier demande.
import pickle

class Cadeau:
    def __reduce__(self):
        # « pour me reconstruire, appelle print avec ce texte »
        return (print, ("ce texte est affiché par le chargement du fichier",))

octets = pickle.dumps(Cadeau())
print(f"{len(octets)} octets écrits ; on les recharge :")
objet = pickle.loads(octets)
print(f"objet obtenu : {objet!r}")
```

```console
90 octets écrits ; on les recharge :
ce texte est affiché par le chargement du fichier
objet obtenu : None
```

Le simple fait de charger les 90 octets a exécuté `print`. À la place de `print`, un fichier malveillant peut appeler n'importe quelle commande du système. La documentation de Python l'écrit en tête de la page de pickle, « The pickle module is not secure », et celle de joblib répète l'avertissement pour `joblib.load`. Un artefact de modèle se traite donc comme un exécutable : on ne charge que ceux qu'on a produits, et on vérifie leur empreinte.

### Le décalage entraînement-service

La deuxième question porte sur les colonnes dans le désordre. Le phénomène a un nom, le **décalage entraînement-service** (training-serving skew), et les règles du machine learning publiées par Google le définissent comme un écart entre la performance à l'entraînement et la performance en service. Sa première cause listée est exactement la tienne : une différence entre la façon de préparer les données dans la chaîne d'entraînement et dans celle du service.

Le mécanisme est simple. À l'entraînement, ta préparation vivait dans `commun.py` : charger, calculer `regularite`, ranger les colonnes. Dans `app.py`, la même préparation a été réécrite à la main, ligne par ligne. Deux copies d'un même calcul finissent toujours par diverger, et un tableau numpy n'a pas de noms de colonnes pour te protéger : seule leur position compte. Le schéma d'entrée de FastAPI protège la porte, il refuse une requête incomplète ou absurde ; il ne peut rien contre une préparation fausse derrière la porte. Les autres causes de ce décalage sont dans [[usine-decalage-entrainement-service]].

### Dérive des données et dérive de concept

La troisième question est la plus importante : qu'est-ce qui a changé entre la semaine 1 et la semaine 2 ? Le mot général est **dérive** (drift) : la réalité que le modèle voit en production s'écarte de celle qu'il a apprise. La revue de Lu et ses coauteurs appelle dérive de concept tout changement du couple formé par les entrées et les réponses, et lui distingue trois sources.

La première est la **dérive des données** : la répartition des entrées change, mais la bonne réponse pour une session donnée reste la même. La revue rappelle qu'on l'appelle aussi dérive virtuelle, parce qu'elle ne déplace pas la frontière entre humains et bots. La seconde est la **dérive effective**, que l'usage courant appelle dérive de concept : à mesures égales, la bonne réponse n'est plus la même. Elle déplace la frontière, et elle fait baisser la performance. La première n'est pas toujours une panne ; la seconde l'est toujours. La troisième source est le mélange des deux, que la revue dit fréquent dans les applications réelles, et ta semaine 2 en est un exemple. La question [[usine-derive-donnees-ou-concept]] démêle les deux sur Bot Hunter.

Pour savoir laquelle tu as, il faut mesurer. Commence par une idée simple : découpe une colonne en tranches dans la semaine de référence, et compare la part des sessions qui tombe dans chaque tranche, avant et après. Les tranches sont les déciles : les neuf valeurs qui coupent la semaine 1 en dix paquets de même effectif, 10 % des sessions chacun. Si rien n'a bougé, la semaine 2 met aussi environ 10 % de ses sessions dans chaque tranche.

L'**indice de stabilité de population**, PSI pour population stability index, résume cette comparaison en un nombre. Pour chaque tranche, tu prends la part après, notée a, la part avant, notée r, et tu calcules (a − r) × ln(a / r). Le ln est le logarithme naturel : il vaut 0 quand a et r sont égales, et grandit en valeur absolue à mesure qu'elles s'écartent. Comme (a − r) et ln(a / r) ont toujours le même signe, chaque tranche apporte un terme positif ou nul. Le PSI est la somme de ces termes sur les dix tranches. En mots : 0 si chaque tranche garde sa part, et d'autant plus grand que des sessions ont changé de tranche. Une part nulle rendrait le logarithme infini, d'où la règle du labo qui la remplace par 0,0001.

Le **test de Kolmogorov-Smirnov**, ou test KS, regarde la même question autrement. Pour chaque valeur possible de la colonne, il calcule la part des sessions inférieures ou égales à cette valeur, avant et après : ce sont deux courbes cumulées, qui montent de 0 à 1. La statistique KS est le plus grand écart vertical entre les deux courbes. La fonction `ks_2samp` de SciPy la calcule, avec une valeur p. La valeur p répond à une question précise : si les deux semaines venaient de la même répartition, quelle serait la probabilité d'observer un écart au moins aussi grand par le seul hasard ? Une valeur p minuscule dit « le hasard seul l'explique mal », elle ne dit pas « c'est grave ».

Le script suivant calcule les deux mesures sur chaque colonne, d'abord sur toutes les sessions, puis sur les seules sessions étiquetées bot.

```python
# Qu'est-ce qui a bougé entre la semaine 1 et la semaine 2 ? PSI et test KS par colonne.
import numpy as np
from scipy.stats import ks_2samp
from commun import NUMERIQUES, ajoute_regularite, charge, pct

def psi(reference, actuel, n=10):
    """Indice de stabilité : n tranches de même effectif dans la référence."""
    bornes = np.quantile(reference, np.linspace(0, 1, n + 1))
    bornes[0], bornes[-1] = -np.inf, np.inf
    r = np.histogram(reference, bornes)[0] / len(reference)   # part par tranche, avant
    a = np.histogram(actuel, bornes)[0] / len(actuel)         # part par tranche, après
    r, a = np.clip(r, 1e-4, None), np.clip(a, 1e-4, None)     # jamais de part nulle
    return float(np.sum((a - r) * np.log(a / r)))

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
print("toutes les sessions       PSI    KS stat   KS p-valeur")
for c in NUMERIQUES + ["regularite"]:
    k = ks_2samp(s1[c], s2[c])
    print(f"  {c:24s} {psi(s1[c], s2[c]):5.3f}   {k.statistic:7.3f}   {k.pvalue:10.1e}")

print("sessions étiquetées bot seulement")
b1, b2 = s1[s1.est_bot == 1], s2[s2.est_bot == 1]
for c in ("clics_par_min", "linearite_souris", "regularite"):
    print(f"  {c:24s} {psi(b1[c], b2[c]):5.3f}   {ks_2samp(b1[c], b2[c]).statistic:7.3f}"
          f"   médiane {b1[c].median():6.2f} puis {b2[c].median():6.2f}")

print("part de chaque profil d'humain")
for prof in ("bureau", "gros_cliqueur", "tactile"):
    print(f"  {prof:14s} {pct((s1.profil == prof).mean())}  puis {pct((s2.profil == prof).mean())}")
```

```console
toutes les sessions       PSI    KS stat   KS p-valeur
  clics_par_min            0.011     0.033      8.1e-02
  intervalle_moyen_ms      0.034     0.076      5.9e-08
  intervalle_ecart_type_ms 0.044     0.064      8.1e-06
  linearite_souris         0.237     0.214      1.5e-60
  nb_requetes              0.041     0.067      3.2e-06
  regularite               0.015     0.043      7.8e-03
sessions étiquetées bot seulement
  clics_par_min            4.226     0.873   médiane  61.10 puis   9.30
  linearite_souris         0.271     0.232   médiane   0.91 puis   0.89
  regularite               0.337     0.240   médiane   0.19 puis   0.21
part de chaque profil d'humain
  bureau          72.0 %  puis  51.0 %
  gros_cliqueur   10.0 %  puis   8.0 %
  tactile         14.0 %  puis  35.0 %
```

Sur toutes les sessions, une seule colonne bouge nettement : la linéarité de la souris, PSI 0,237. La dernière ligne dit pourquoi. Une application mobile a fait passer les humains sur écran tactile de 14 % à 35 % du trafic, et un doigt sur un écran trace des lignes presque droites. C'est une dérive des données, et elle est inoffensive : le modèle déployé ne classe aucun des 1050 tactiles de la semaine 2 parmi les bots, comme l'a montré le choc.

```scene
type: derive
id: m5-derive-linearite
donnees: [semaine1, semaine2]
x: linearite_souris
reference: 1
filtres:
  - {libelle: "toutes les sessions", filtre: {}}
  - {libelle: "humains", filtre: {est_bot: false}}
  - {libelle: "bots", filtre: {est_bot: true}}
curseurs:
  - {param: tranches, libelle: "nombre de tranches du PSI", min: 4, max: 20, pas: 1, valeur: 10}
caption: "Sur toutes les sessions, le PSI de la linéarité vaut 0,237 avec dix tranches : la dernière tranche, au-dessus de 0,984, gonfle. Restreins aux humains, puis aux bots, pour voir d'où vient la bosse."
description: "Deux histogrammes superposés de la linéarité de la souris, semaine 1 et semaine 2, avec le PSI, la statistique de Kolmogorov-Smirnov et sa valeur p ; un choix restreint aux humains ou aux bots, un curseur règle le nombre de tranches."
```

La vitesse de clic raconte l'inverse. Sur toutes les sessions, son PSI vaut 0,011 : rien n'a bougé. Restreint aux bots, il vaut 4,226, et la médiane est passée de 61 à 9 clics par minute. Les bots ont radicalement changé de comportement, mais ils ne sont que 4 à 6 % du trafic : leur changement se noie dans la masse des humains. Surveiller les entrées globales alerte donc sur la mauvaise dérive, celle des humains, et rate la bonne.

```scene
type: derive
id: m5-derive-vitesse
donnees: [semaine1, semaine2]
x: clics_par_min
reference: 1
filtres:
  - {libelle: "toutes les sessions", filtre: {}}
  - {libelle: "bots", filtre: {est_bot: true}}
curseurs:
  - {param: tranches, libelle: "nombre de tranches du PSI", min: 4, max: 20, pas: 1, valeur: 10}
caption: "Sur toutes les sessions, les deux semaines se superposent (PSI 0,011) ; sur les seuls bots, elles ne se recouvrent presque plus (PSI 4,226)."
description: "Deux histogrammes superposés de la vitesse de clic, semaine 1 et semaine 2, avec le PSI et la statistique de Kolmogorov-Smirnov ; un choix restreint aux sessions étiquetées bot."
```

Regarde aussi la colonne des valeurs p. L'intervalle moyen a une valeur p de 5,9 × 10⁻⁸, qui paraît alarmante, pour un PSI de 0,034 et une statistique KS de 0,076 : nulle part ses deux courbes cumulées ne s'écartent de plus de 7,6 points. La valeur p ne mesure pas la taille de l'écart ; à écart égal, elle est d'autant plus petite que les sessions sont nombreuses. Avec 3000 sessions de chaque côté, le test KS déclare donc réel un écart modeste. La valeur p dit qu'une différence existe, pas qu'elle compte : c'est pourquoi on ne règle jamais une alerte sur une valeur p seule. La question [[usine-ks]] montre pourquoi un écart de cette taille, déclaré réel sur 3000 sessions, passe pour du hasard sur 100.

Le scénario `06-derive.py` du labo imprime, à côté du PSI, une lecture en trois paliers : moins de 0,1 stable, de 0,1 à 0,25 modérée, au-delà forte. Ces seuils sont une règle empirique venue du crédit : une revue de 2023 l'attribue à un manuel de score de crédit de 1994, sans fondement statistique, et cite des auteurs qui préfèrent des seuils dépendant du nombre de sessions et de tranches (détail dans [[usine-psi]]). Traite-les comme un point de départ réglable, pas comme une loi.

Reste le trou du choc, les furtifs. Leur problème n'est pas une dérive des données : la semaine 2 en contient 45, trop peu pour bouger une distribution. Le script suivant compare leurs mesures à celles des humains et des bots ralentis, puis regarde la probabilité que leur donne le modèle.

```python
# Les bots furtifs ont des mesures d'humains : à mesures égales, la bonne réponse a changé.
import joblib, numpy as np
from commun import NUMERIQUES, ajoute_regularite, charge

modele = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
VARS = NUMERIQUES + ["regularite"]
s2 = ajoute_regularite(charge(2))
groupes = {"humains (bureau)": s2[s2.profil == "bureau"],
           "bots lents": s2[s2.profil == "bot_lent"],
           "bots furtifs": s2[s2.profil == "bot_furtif"]}

print(f"{'médianes, semaine 2':20s}" + "".join(f"{c[:12]:>13s}" for c in VARS))
for nom, d in groupes.items():
    print(f"{nom:20s}" + "".join(f"{d[c].median():13.2f}" for c in VARS))

print("probabilité « bot » donnée par le modèle déployé")
for nom, d in groupes.items():
    p = modele.predict_proba(d[VARS].to_numpy())[:, 1]
    print(f"  {nom:18s} médiane {np.median(p):.3f}   maximum {p.max():.3f}")
```

```console
médianes, semaine 2  clics_par_mi intervalle_m intervalle_e linearite_so  nb_requetes   regularite
humains (bureau)             6.10      5271.00      5312.00         0.45        23.00         0.99
bots lents                   7.50      5535.50       998.00         0.91        32.50         0.17
bots furtifs                 9.40      6109.00      5729.00         0.47        41.00         0.94
probabilité « bot » donnée par le modèle déployé
  humains (bureau)   médiane 0.000   maximum 0.065
  bots lents         médiane 0.576   maximum 0.639
  bots furtifs       médiane 0.002   maximum 0.018
```

Un bot furtif a une vitesse, une linéarité et une régularité d'humain de bureau. Pour des mesures que le modèle a vues des centaines de fois chez des humains, la bonne réponse est désormais « bot ». C'est la dérive de concept au sens strict, et aucune colonne mesurée ne la trahit. La conséquence est brutale : la probabilité maximale donnée à un furtif est 0,018, plus basse que celle de certains humains, 0,065. Baisser le seuil de décision, ce curseur que tu as appris à régler dans l'épisode 3, [[m3-performance]], ne peut pas les rattraper sans bloquer des humains d'abord. Le script suivant le vérifie.

```python
# Baisser le seuil de décision rattrape-t-il les furtifs ? Modèle déployé, semaine 2.
import joblib
from commun import NUMERIQUES, ajoute_regularite, charge, pct
modele = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
VARS = NUMERIQUES + ["regularite"]
s2 = ajoute_regularite(charge(2))
proba = modele.predict_proba(s2[VARS].to_numpy())[:, 1]
y, furtif = s2.est_bot.to_numpy(), (s2.profil == "bot_furtif").to_numpy()
for seuil in (0.5, 0.3, 0.1, 0.05, 0.02):
    p = proba >= seuil
    print(f"seuil {seuil:4.2f}  rappel {pct(p[y == 1].mean())}  humains bloqués {p[y == 0].sum():3d}"
          f"  furtifs {p[furtif].sum()} sur {furtif.sum()}")
```

```console
seuil 0.50  rappel  69.1 %  humains bloqués   4  furtifs 0 sur 45
seuil 0.30  rappel  70.2 %  humains bloqués   5  furtifs 0 sur 45
seuil 0.10  rappel  70.2 %  humains bloqués  27  furtifs 0 sur 45
seuil 0.05  rappel  70.2 %  humains bloqués  49  furtifs 0 sur 45
seuil 0.02  rappel  70.2 %  humains bloqués 130  furtifs 0 sur 45
```

Entre 0,5 et 0,02, le rappel ne gagne qu'un point et les sessions étiquetées humaines bloquées passent de 4 à 130, sans un seul furtif. La scène suivante te laisse promener le curseur toi-même.

```scene
type: matrice-seuil
id: m5-seuil-furtifs
donnees: [semaine1, semaine2]
modele: {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, regularite]}
semaine: [2, 1]
curseurs:
  - {param: seuil, libelle: "seuil de décision sur la probabilité de bot", min: 0, max: 1, pas: 0.01, valeur: 0.5}
caption: "Relevé dans le labo avec scikit-learn sur la semaine 2 : au seuil 0,5, rappel 69,1 % et 4 sessions étiquetées humaines bloquées ; à 0,1, rappel 70,2 % et 27 ; à 0,02, rappel toujours 70,2 % et 130 bloquées, sans un seul furtif attrapé. Le seuil ne répare pas une dérive de concept."
description: "Matrice de confusion deux sur deux de la forêt de l'épisode 4 sur la semaine 2, avec l'exactitude, la précision, le rappel et le F1 en dessous ; un curseur règle le seuil de décision, un bouton passe à la semaine 1."
```

### Ce qu'on peut surveiller, et quand

Tu peux maintenant ranger les signaux selon le moment où ils arrivent. Certains sont disponibles tout de suite, sans aucune étiquette : la répartition des entrées, mesurée par le PSI ou le KS, la part de sessions classées bot, la latence et les erreurs du service. La part classée bot est la **dérive de la sortie du modèle** : si les décisions changent de répartition, quelque chose a changé en amont. D'autres signaux arrivent en retard, quand les étiquettes de la modération reviennent : le rappel, la précision, la part réelle de bots. La question [[usine-surveiller]] range ces signaux sur une seule semaine, colonne immédiate contre colonne retardée.

Dans le choc, les signaux immédiats sont restés calmes ou ont crié pour la mauvaise raison, parce que le modèle continue de bien traiter ce qu'il connaît. La dérive de concept ne se voit vraiment qu'avec des étiquettes fraîches. Les règles de Google en font deux principes : savoir de combien la performance baisse quand le modèle vieillit d'un jour, d'une semaine, d'un trimestre, et se méfier des échecs silencieux, plus fréquents en machine learning que dans le reste du logiciel.

La **surveillance** est donc un ensemble de mesures calculées en continu, chacune avec son délai. Une **alerte** est une règle écrite d'avance sur l'une de ces mesures, avec un seuil, qui prévient quelqu'un quand elle se déclenche. Écrite d'avance, parce qu'un seuil choisi après avoir vu les données finit toujours par confirmer ce qu'on voulait voir. Le **réentraînement** refait le modèle sur une fenêtre de données récente et étiquetée. Enfin, la **promotion** remplace le modèle en service par le nouveau, après une comparaison sur des jours qu'aucun des deux n'a vus, et le **retour arrière** remet l'ancien si le nouveau déçoit : cela suppose d'avoir gardé l'ancien artefact, sa fiche et son image.

Sculley et ses coauteurs ont décrit, dans un article de 2015 sur la dette technique du machine learning, pourquoi ces gestes ne sont pas un luxe : un système de machine learning dépend des données et du monde extérieur, qui changent sans prévenir. La question [[usine-dette-technique]] fait l'inventaire de cette dette sur Bot Hunter. Des outils les industrialisent, comme les registres de modèles ou les orchestrateurs de chaînes d'entraînement ; ils ne sont pas le sujet de ce parcours. Le déploiement sur Kubernetes et ses sondes de santé, qui redémarrent un service dont `/sante` ne répond plus, sont traités dans le domaine Kubernetes de sysbank, par exemple dans [[pod-probes]].

## La correction

### Réparer le passage du PC au serveur

La correction du premier temps tient en trois gestes, un par panne. Le premier geste supprime l'écart de versions à la source : une seule image, épinglée par son empreinte, sert du PC au serveur. Le modèle n'est jamais chargé ailleurs que dans l'image qui l'a produit, et les images `proche` et `ancien` n'ont plus de raison d'exister.

Le deuxième geste rend l'écart impossible à ignorer s'il revient quand même. L'API du labo lit la fiche du modèle au démarrage, compare chaque version à celle du serveur, et refuse de démarrer si une seule diffère. Le scénario `lab/mlops/scenarios/11-api-versions.sh` la lance dans l'image `proche`, d'abord avec ce contrôle, puis sans.

```bash
lab/mlops/scenarios/11-api-versions.sh
```

```console
Image proche (scikit-learn 1.6.1), modèle 1.9.1, contrôle actif
------------------------------------------------------------------------------
RuntimeError: versions incompatibles, l'API refuse de servir ce modèle : sklearn : modèle 1.9.1, serveur 1.6.1
code de sortie d'uvicorn : 1 (0 = démarré, autre = refus)

Même image, contrôle désactivé (VERIFIER_VERSIONS=0), 10 secondes
-----------------------------------------------------------------
  1 INFO:     Application startup complete.
  1 INFO:     Started server process [7]
  1 INFO:     Uvicorn running on http://127.0.0.1:8000 (Press CTRL+C to quit)
  1 INFO:     Waiting for application startup.
  1 /usr/local/lib/python3.12/site-packages/sklearn/base.py:380: InconsistentVersionWarning: Trying to unpickle estimator DecisionTreeClassifier from version 1.
  1 /usr/local/lib/python3.12/site-packages/sklearn/base.py:380: InconsistentVersionWarning: Trying to unpickle estimator RandomForestClassifier from version 1.
```

Avec le contrôle, le serveur s'arrête au démarrage avec le code de sortie 1, et le message nomme la version fautive. Sans lui, il démarre et sert, et la seule trace du problème est un avertissement perdu dans le journal. Un service qui refuse de démarrer se voit dans la minute ; un service qui sert des prédictions non garanties peut tourner des mois.

Le troisième geste supprime la deuxième copie de la préparation. Au lieu de réécrire le calcul de `regularite` dans le service, on le met dans le modèle. Le `Pipeline` de l'épisode 4 enchaîne une transformation et un estimateur en un seul objet ; `FunctionTransformer` transforme n'importe quelle fonction Python en étape de ce pipeline. C'est déjà ce que faisait le livrable de l'épisode 4 avec `ajoute_regularite`, et que le script de l'expérience avait laissé de côté en entraînant la forêt sur un simple tableau. La fonction `prepare` choisit les cinq mesures par leur nom, puis calcule `regularite`. Le modèle est entraîné sur un DataFrame pandas, dont chaque colonne porte un nom.

```python
# Correction du décalage : la préparation voyage DANS le modèle, et les colonnes ont des noms.
import joblib
from sklearn.ensemble import RandomForestClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import FunctionTransformer
from commun import NUMERIQUES, ajoute_regularite, charge

def prepare(df):
    """La préparation de l'entraînement : les 5 mesures, choisies par leur nom, + regularite."""
    return ajoute_regularite(df[NUMERIQUES])

modele = make_pipeline(
    FunctionTransformer(prepare),
    RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=1))
s1, s2 = charge(1), charge(2)                 # données brutes, sans regularite
modele.fit(s1[NUMERIQUES], s1.est_bot)        # un DataFrame : chaque colonne a un nom

ancien = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
p_ancien = ancien.predict(ajoute_regularite(s2)[NUMERIQUES + ["regularite"]].to_numpy())
p = modele.predict(s2[NUMERIQUES])
print(f"bon ordre          : {p.sum()} classées bot ; écarts avec l'artefact déployé : "
      f"{(p != p_ancien).sum()}")
print(f"ordre inverse      : {modele.predict(s2[NUMERIQUES[::-1]]).sum()} classées bot")
for essai, x in (("une colonne manque", s2[NUMERIQUES[:4]]),
                 ("tableau sans noms", s2[NUMERIQUES].to_numpy())):
    try:
        modele.predict(x)
    except Exception as e:
        print(f"{essai:18s} : refusé, {type(e).__name__}: {str(e)[:40]}")
```

```console
bon ordre          : 129 classées bot ; écarts avec l'artefact déployé : 0
ordre inverse      : 129 classées bot
une colonne manque : refusé, KeyError: "['nb_requetes'] not in index"
tableau sans noms  : refusé, IndexError: only integers, slices (`:`), ellipsis (`
```

Le pipeline donne exactement les décisions de l'artefact déployé, 0 écart sur 3000. La différence est dans les erreurs. Les colonnes dans l'ordre inverse donnent toujours 129 sessions classées bot, parce que `prepare` les choisit par leur nom. Une colonne manquante et un tableau sans noms sont refusés au lieu de produire des réponses fausses. La panne silencieuse est devenue une panne bruyante, et le service n'a plus rien à recalculer.

Un détail compte pour la suite. Le fichier du pipeline ne contient pas le code de `prepare`, seulement son nom et celui de son module, comme tu l'as vu dans la théorie. Le module qui la définit doit donc voyager avec l'artefact, dans la même image. C'est ce que fait le livrable : un seul fichier `preparation.py`, importé par l'entraînement et par le service.

### Réparer l'aveuglement : surveiller, alerter, réentraîner

Pour le second temps, il faut d'abord écrire les règles d'alerte, avant de regarder les données. Le scénario `lab/mlops/scenarios/12-surveillance.py` en fixe quatre dans son en-tête. A1 et A2 sont immédiates : A1 se déclenche si le PSI d'une colonne d'entrée dépasse 0,25 par rapport à la semaine 1, A2 si la part de sessions classées bot sort de l'intervalle de 2 % à 6 %, autour des 4,0 % de la semaine 1. A3 et A4 attendent les étiquettes : A3 se déclenche si la part classée bot s'écarte de plus d'un point de la part étiquetée, A4 si le rappel du jour passe sous 80 %. Il recharge l'artefact déployé et rejoue la semaine 2 jour par jour.

```bash
lab/mlops/py.sh lab/mlops/scenarios/12-surveillance.py
```

```console
Référence (semaine 1, modèle déployé)
-------------------------------------
  part classée bot :   4.0 % ; part étiquetée :   4.0 %

Semaine 2, jour par jour
------------------------
  jour        PSI max (variable)             classée bot  étiquetée   rappel   alertes
  2026-11-09  0.313 (linearite_souris)            4.2 %       6.0 %    70.8 %   A1 A3 A4
  2026-11-10  0.243 (linearite_souris)            4.9 %       6.6 %    74.1 %   A3 A4
  2026-11-11  0.242 (linearite_souris)            3.7 %       5.6 %    59.3 %   A3 A4
  2026-11-12  0.185 (linearite_souris)            4.2 %       5.2 %    76.2 %   A4
  2026-11-13  0.301 (linearite_souris)            4.3 %       5.8 %    75.0 %   A1 A3 A4
  2026-11-14  0.267 (linearite_souris)            5.0 %       6.2 %    76.9 %   A1 A3 A4
  2026-11-15  0.229 (linearite_souris)            3.9 %       6.9 %    56.2 %   A3 A4

Bilan des 7 jours
-----------------
  A1 : 3 jour(s) sur 7
  A2 : 0 jour(s) sur 7
  A3 : 6 jour(s) sur 7
  A4 : 7 jour(s) sur 7
```

Le bilan confirme la théorie. A2, la seule alerte immédiate sur la sortie du modèle, ne se déclenche jamais. A1 se déclenche trois jours sur sept, toujours sur la linéarité, c'est-à-dire sur les tactiles : une alerte pour rien. Les deux alertes à étiquettes, elles, se déclenchent presque tous les jours. Le premier jour où des étiquettes reviennent, A4 dit déjà que le rappel est à 70,8 %. La leçon pratique : une surveillance sans étiquettes fraîches est aveugle à la dérive de concept, alors l'arrivée régulière des étiquettes de la modération fait partie du système, au même titre que l'API.

La scène reprend le tableau de bord du choc, cette fois avec le rappel. Déplace le seuil d'alerte du PSI et regarde ce qu'il attrape.

```scene
type: courbe
id: m5-chronique-complete
mesure: chronique
donnees: [semaine1, semaine2]
x: linearite_souris
series: [psi, part_bot, rappel]
modele: {type: foret, n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, colonnes: [clics_par_min, intervalle_moyen_ms, intervalle_ecart_type_ms, linearite_souris, nb_requetes, regularite]}
curseurs:
  - {param: seuil_alerte, libelle: "seuil d'alerte du PSI", min: 0, max: 0.5, pas: 0.01, valeur: 0.25}
caption: "Le PSI de la linéarité franchit 0,25 trois jours sur sept, pour une dérive d'humains ; la part classée bot ne bouge pas ; seul le rappel, connu en retard, reste sous 80 % les sept jours (de 56,2 % à 76,9 % dans le labo)."
description: "Trois séries jour par jour sur la semaine 2 : le PSI de la linéarité de la souris, la part de sessions classées bot et le rappel connu en retard, avec une ligne horizontale réglable pour le seuil d'alerte."
```

L'alerte A4 a sonné : il faut réentraîner. Le 12 novembre au matin, les étiquettes des 9, 10 et 11 novembre sont arrivées. Le nouveau modèle, le candidat, s'entraîne sur la semaine 1 et ces trois jours. On le compare au modèle en place sur les quatre jours suivants, du 12 au 15 novembre, qu'aucun des deux n'a vus. La règle de promotion est écrite dans le script avant de lancer la comparaison : un meilleur F1, et pas plus d'humains bloqués que le modèle en place.

```python
# Réentraîner avec les jours étiquetés, comparer au modèle en place, décider la promotion.
import joblib, pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score, recall_score
from commun import NUMERIQUES, ajoute_regularite, charge, pct

VARS = NUMERIQUES + ["regularite"]
s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
jour = s2.debut.str[:10]
etiquetes = s2[jour <= "2026-11-11"]          # 9, 10, 11 novembre : étiquettes reçues
juges = s2[jour >= "2026-11-12"]              # 12 au 15 : jamais vus par aucun des deux

en_place = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
candidat = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=1)
app = pd.concat([s1, etiquetes])
candidat.fit(app[VARS].to_numpy(), app.est_bot.to_numpy())

y, furtif = juges.est_bot, (juges.profil == "bot_furtif").to_numpy()
res = {}
for nom, m in (("en place", en_place), ("candidat", candidat)):
    p = m.predict(juges[VARS].to_numpy())
    humains = p[(y == 0).to_numpy()]
    bloques = humains.mean()                  # part des humains classés bot
    res[nom] = f1_score(y, p), bloques
    print(f"{nom:9s} rappel {pct(recall_score(y, p))}   F1 {res[nom][0]:.3f}   "
          f"humains bloqués {humains.sum()} ({pct(bloques).strip()})   furtifs {p[furtif].sum()} sur {furtif.sum()}")

# Règle écrite avant de lancer la comparaison : meilleur F1,
# et pas plus d'humains bloqués que le modèle en place.
promu = res["candidat"][0] > res["en place"][0] and res["candidat"][1] <= res["en place"][1]
print("décision :", "promouvoir le candidat, garder l'ancien artefact" if promu
      else "garder le modèle en place")
```

```console
en place  rappel  69.9 %   F1 0.814   humains bloqués 2 (0.1 %)   furtifs 0 sur 23
candidat  rappel  93.2 %   F1 0.950   humains bloqués 3 (0.2 %)   furtifs 23 sur 23
décision : garder le modèle en place
```

La règle refuse le candidat. Il attrape pourtant les 23 furtifs des quatre derniers jours, et le rappel passe de 69,9 % à 93,2 %. Trois jours d'étiquettes ont suffi, parce que les furtifs rejouent tous la même session : vingt-deux exemples étiquetés de la même famille apprennent au modèle ce que les mesures ne disaient pas. Le refus tient à une seule session : le candidat bloque 3 sessions étiquetées humaines, contre 2. Ici comme dans l'épisode 3, « humain » veut dire « étiqueté humain par la modération », qui rate quelques bots.

La tentation est de réécrire la règle pour qu'elle dise oui. Le budget de l'épisode 3, au plus 1 % d'humains bloqués, accepterait le candidat, qui en bloque 0,2 %. C'est ce que faisait une première version de ce script : elle remplaçait la règle stricte par ce budget après avoir vu le refus, et l'appelait encore « règle fixée avant de regarder ». C'est exactement le seuil choisi après coup que la théorie condamne, même quand le budget existait déjà ailleurs : on finit toujours par trouver la règle qui donne la réponse voulue.

La leçon a deux moitiés. La règle stricte était mal écrite : une comparaison au chiffre près, sur deux ou trois sessions, mesure le bruit plus que le modèle, et une règle de promotion doit exprimer un budget fixé avant toute comparaison. Mais une règle mal écrite ne se corrige pas en silence pour la décision en cours. La personne responsable du détecteur signe une dérogation écrite, avec ces chiffres et ses raisons, et le budget de 1 % ne devient la règle qu'à partir de la comparaison suivante, dans le plan de mise à jour. La question [[usine-reentrainer]] reprend ce processus en entier, du déclencheur au retour arrière.

Avec cette dérogation, la promotion remplace le modèle en service, et l'ancien artefact reste à côté, avec sa fiche et son image : s'il faut revenir en arrière, c'est un changement de nom de fichier, pas un nouvel entraînement. Les deux gestes de cette correction se refont dans le Labo ML : le module L08, [[reproductibilite-et-service]], fait épingler une image, figer une graine et embarquer la préparation dans l'artefact, et le module L09, [[derive-alertes-reentrainement]], fait calculer un PSI, régler une alerte qui ne crie pas au loup et choisir la bonne fenêtre de réentraînement.

## Le livrable

Le livrable est un dossier `m5_usine/`, rangé à la racine du dépôt pour être visible dans le conteneur sous `/labo/m5_usine`. Il contient la préparation partagée, le script d'entraînement, l'API, un essai de l'API et la surveillance, plus le plan de mise à jour. Il tourne dans l'image de travail du labo, celle que décrivent `lab/mlops/Dockerfile` et `lab/mlops/requirements.txt` ; en production, la même image sert le service.

La préparation vit dans un seul module, importé des deux côtés. C'est la réponse directe au décalage entraînement-service.

```python
"""La préparation partagée par l'entraînement et le service : un seul code, importé des deux côtés."""
import json
import pandas as pd

MESURES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
           "linearite_souris", "nb_requetes"]
DONNEES = "/labo/content/mlops/donnees"


def charge(semaine):
    brut = json.load(open(f"{DONNEES}/semaine{semaine}.json", encoding="utf-8"))
    return pd.DataFrame(brut["lignes"], columns=brut["colonnes"])


def prepare(df):
    """Les 5 mesures, choisies par leur nom, puis regularite (épisode 4)."""
    df = df[MESURES].copy()
    df["regularite"] = (df.intervalle_ecart_type_ms / df.intervalle_moyen_ms).round(3)
    return df
```

`entrainer.py` entraîne le pipeline sur la semaine 1, ou sur la semaine 1 plus les jours de la semaine 2 déjà étiquetés si tu lui donnes une date. Il écrit l'artefact et sa fiche : versions, colonnes, fenêtre d'entraînement, nombre de sessions et empreinte du fichier.

```python
"""Entraîne le pipeline, l'enregistre avec sa fiche (versions, empreinte, fenêtre)."""
import hashlib, json, platform, sys
import joblib, numpy as np, pandas as pd, sklearn
from sklearn.ensemble import RandomForestClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import FunctionTransformer
from preparation import MESURES, charge, prepare

jusqu_au = sys.argv[1] if len(sys.argv) > 1 else None   # ex. 2026-11-11
app = charge(1)
if jusqu_au:                                  # ajoute les jours de semaine 2 déjà étiquetés
    s2 = charge(2)
    app = pd.concat([app, s2[s2.debut.str[:10] <= jusqu_au]])

modele = make_pipeline(FunctionTransformer(prepare),
                       RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=1))
modele.fit(app[MESURES], app.est_bot)

nom = f"modeles/bot-hunter-{jusqu_au or 'semaine1'}"
joblib.dump(modele, nom + ".joblib")
empreinte = hashlib.sha256(open(nom + ".joblib", "rb").read()).hexdigest()
fiche = {"python": platform.python_version(), "sklearn": sklearn.__version__,
         "numpy": np.__version__, "pandas": pd.__version__, "variables": MESURES,
         "entraine_jusqu_au": jusqu_au or "2026-11-08", "sessions": len(app),
         "sha256": empreinte}
json.dump(fiche, open(nom + ".json", "w", encoding="utf-8"), indent=1)
print(f"{nom}.joblib  {len(app)} sessions  sha256 {empreinte[:16]}…")
print(f"versions : Python {fiche['python']}, scikit-learn {fiche['sklearn']}, "
      f"numpy {fiche['numpy']}, pandas {fiche['pandas']}")
```

`app.py` refuse de servir un modèle dont les versions ou l'empreinte ne correspondent pas à sa fiche, puis confie la préparation au pipeline en lui passant un DataFrame aux colonnes nommées.

```python
"""API Bot Hunter : refuse de servir un modèle fait ailleurs, prépare comme à l'entraînement."""
import hashlib, json, os, platform
import joblib, numpy as np, pandas as pd, sklearn
from fastapi import FastAPI
from pydantic import BaseModel, Field

MODELE = os.environ.get("MODELE", "modeles/bot-hunter-semaine1")
fiche = json.load(open(MODELE + ".json", encoding="utf-8"))
ici = {"python": platform.python_version(), "sklearn": sklearn.__version__,
       "numpy": np.__version__, "pandas": pd.__version__}
ecarts = [f"{k} : modèle {fiche[k]}, serveur {v}" for k, v in ici.items() if fiche[k] != v]
if hashlib.sha256(open(MODELE + ".joblib", "rb").read()).hexdigest() != fiche["sha256"]:
    ecarts.append("empreinte du fichier différente de la fiche")
if ecarts:
    raise RuntimeError("refus de servir : " + " ; ".join(ecarts))
modele = joblib.load(MODELE + ".joblib")     # le pipeline : prepare() puis la forêt
app = FastAPI(title="Bot Hunter")
compte = {"requetes": 0, "bots": 0}


class Session(BaseModel):                    # entrée absurde ou incomplète : réponse 422
    clics_par_min: float = Field(ge=0, le=1000)
    intervalle_moyen_ms: float = Field(gt=0)
    intervalle_ecart_type_ms: float = Field(ge=0)
    linearite_souris: float = Field(ge=0, le=1)
    nb_requetes: int = Field(ge=1)


@app.get("/sante")
def sante():
    return {"statut": "ok", **ici, "modele": os.path.basename(MODELE),
            "entraine_jusqu_au": fiche["entraine_jusqu_au"]}


@app.post("/predire")
def predire(s: Session):
    proba = float(modele.predict_proba(pd.DataFrame([s.model_dump()]))[0, 1])
    compte["requetes"] += 1
    compte["bots"] += proba >= 0.5
    return {"proba_bot": round(proba, 4), "est_bot": proba >= 0.5}


@app.get("/metriques")
def metriques():
    n = compte["requetes"]
    return {"requetes": n, "part_bots": round(compte["bots"] / n, 4) if n else None}
```

`essai_api.py` appelle l'API sans réseau, avec le client de test de FastAPI, qui fait passer les requêtes dans le même processus.

```python
"""Essaie l'API sans réseau : le client de test de FastAPI l'appelle dans le même processus."""
import warnings
warnings.filterwarnings("ignore", message="Using `httpx`")   # avis sur l'outil de test
from fastapi.testclient import TestClient
from app import app
from preparation import MESURES, charge

client = TestClient(app)
print("GET /sante ->", client.get("/sante").json())
s2 = charge(2)
bot_lent = s2[s2.profil == "bot_lent"].iloc[0][MESURES].to_dict()
print("bot lent   ->", client.post("/predire", json=bot_lent).json())
incomplet = {k: v for k, v in bot_lent.items() if k != "nb_requetes"}
print("incomplet  ->", client.post("/predire", json=incomplet).status_code)
decisions = [client.post("/predire", json=l).json()["est_bot"]
             for l in s2[MESURES].to_dict(orient="records")]
print(f"semaine 2  -> {sum(decisions)} classées bot ; /metriques", client.get("/metriques").json())
```

`surveiller.py` rejoue les quatre règles d'alerte sur l'artefact qu'on lui donne, avec la préparation partagée.

```python
"""Surveillance quotidienne : signaux immédiats (sans étiquette) et retardés (avec)."""
import sys
import joblib, numpy as np
from sklearn.metrics import recall_score
from preparation import MESURES, charge, prepare

def psi(ref, act, n=10):
    b = np.quantile(ref, np.linspace(0, 1, n + 1))
    b[0], b[-1] = -np.inf, np.inf
    r = np.clip(np.histogram(ref, b)[0] / len(ref), 1e-4, None)
    a = np.clip(np.histogram(act, b)[0] / len(act), 1e-4, None)
    return float(np.sum((a - r) * np.log(a / r)))

# Règles écrites avant la mise en service (A1, A2 : immédiates ; A3, A4 : en retard).
REGLES = {"A1": "PSI d'une entrée > 0,25", "A2": "part classée bot hors de [2 % ; 6 %]",
          "A3": "écart à la part étiquetée > 1 point", "A4": "rappel du jour < 80 %"}
modele = joblib.load(sys.argv[1])
s1, s2 = charge(1), charge(2)
ref = prepare(s1)
print("jour        PSI max  classée  étiquetée  rappel  alertes")
compte = dict.fromkeys(REGLES, 0)
for jour, d in s2.groupby(s2.debut.str[:10]):
    p = modele.predict(d[MESURES])
    x = prepare(d)
    psi_max = max(psi(ref[c], x[c]) for c in x.columns)
    part, etiq = p.mean(), d.est_bot.mean()
    rappel = recall_score(d.est_bot, p)
    alertes = [a for a, vrai in (("A1", psi_max > 0.25), ("A2", not 0.02 <= part <= 0.06),
                                 ("A3", abs(part - etiq) > 0.01), ("A4", rappel < 0.80)) if vrai]
    for a in alertes:
        compte[a] += 1
    print(f"{jour}  {psi_max:6.3f}  {100 * part:5.1f} %  {100 * etiq:7.1f} %  "
          f"{100 * rappel:5.1f} %  {' '.join(alertes) or '-'}")
for a, n in compte.items():
    print(f"{a} ({REGLES[a]}) : {n} jour(s) sur 7")
```

Crée le dossier `m5_usine/modeles/`, puis lance la chaîne entière dans un conteneur du labo : les deux entraînements, l'essai de l'API et la surveillance du modèle de la semaine 1.

```bash
lab/mlops/x.sh -- sh -c 'cd m5_usine && python entrainer.py && python entrainer.py 2026-11-11 && python essai_api.py && python surveiller.py modeles/bot-hunter-semaine1.joblib'
```

- `--` : sépare les options de `x.sh` de la commande lancée dans le conteneur.
- `-c` : demande à `sh` d'exécuter la chaîne de commandes qui suit, ici quatre scripts enchaînés par `&&`, qui arrête tout au premier échec.

```console
modeles/bot-hunter-semaine1.joblib  3000 sessions  sha256 b70552476e015f81…
versions : Python 3.12.16, scikit-learn 1.9.1, numpy 2.5.5, pandas 3.1.2
modeles/bot-hunter-2026-11-11.joblib  4296 sessions  sha256 c32f9d75bff26687…
versions : Python 3.12.16, scikit-learn 1.9.1, numpy 2.5.5, pandas 3.1.2
GET /sante -> {'statut': 'ok', 'python': '3.12.16', 'sklearn': '1.9.1', 'numpy': '2.5.5', 'pandas': '3.1.2', 'modele': 'bot-hunter-semaine1', 'entraine_jusqu_au': '2026-11-08'}
bot lent   -> {'proba_bot': 0.5735, 'est_bot': True}
incomplet  -> 422
semaine 2  -> 129 classées bot ; /metriques {'requetes': 3001, 'part_bots': 0.0433}
jour        PSI max  classée  étiquetée  rappel  alertes
2026-11-09   0.313    4.2 %      6.0 %   70.8 %  A1 A3 A4
2026-11-10   0.243    4.9 %      6.6 %   74.1 %  A3 A4
2026-11-11   0.242    3.7 %      5.6 %   59.3 %  A3 A4
2026-11-12   0.185    4.2 %      5.2 %   76.2 %  A4
2026-11-13   0.301    4.3 %      5.8 %   75.0 %  A1 A3 A4
2026-11-14   0.267    5.0 %      6.2 %   76.9 %  A1 A3 A4
2026-11-15   0.229    3.9 %      6.9 %   56.2 %  A3 A4
A1 (PSI d'une entrée > 0,25) : 3 jour(s) sur 7
A2 (part classée bot hors de [2 % ; 6 %]) : 0 jour(s) sur 7
A3 (écart à la part étiquetée > 1 point) : 6 jour(s) sur 7
A4 (rappel du jour < 80 %) : 7 jour(s) sur 7
```

Le livrable retrouve tous les chiffres de l'épisode : 129 sessions classées bot à travers l'API, le bot ralenti à 0,5735, le 422 sur une requête incomplète et le même bilan d'alertes que le scénario 12. Lancé dans l'image `proche`, le simple `import app` s'arrête sur `RuntimeError: refus de servir : sklearn : modèle 1.9.1, serveur 1.6.1`.

Lance enfin la surveillance sur le modèle réentraîné. Les jours du 9 au 11 font partie de son entraînement, ne regarde donc que du 12 au 15.

```bash
lab/mlops/x.sh -- sh -c 'cd m5_usine && python surveiller.py modeles/bot-hunter-2026-11-11.joblib'
```

```console
jour        PSI max  classée  étiquetée  rappel  alertes
[…]
2026-11-12   0.185    5.2 %      5.2 %   95.2 %  -
2026-11-13   0.301    5.6 %      5.8 %   91.7 %  A1
2026-11-14   0.267    6.0 %      6.2 %   92.3 %  A1
2026-11-15   0.229    6.4 %      6.9 %   93.8 %  A2
[…]
```

Le rappel reste au-dessus de 91 %, et A3 et A4 se taisent. Mais A2 se déclenche le 15 novembre, parce que le bon modèle classe maintenant 6,4 % des sessions parmi les bots, au-delà de l'intervalle de 2 % à 6 % calé sur l'ancien. Et A1 continue de crier pour les tactiles, parce que sa référence est toujours la semaine 1. Les seuils d'alerte font partie du modèle : quand on en promeut un nouveau, on recale ses références sur sa fenêtre d'entraînement.

Le plan de mise à jour, `m5_usine/PLAN.md`, écrit noir sur blanc qui fait quoi, sur quel signal.

```text
Plan de mise à jour du détecteur Bot Hunter

1. Ce qui est déployé : une image épinglée par empreinte, un artefact
   modeles/bot-hunter-<fin de fenêtre>.joblib et sa fiche (versions, colonnes,
   fenêtre, sha256). L'API refuse de démarrer si la fiche ne correspond pas.
2. Ce qu'on surveille, chaque jour (surveiller.py) :
   - sans étiquette : PSI de chaque entrée (A1 > 0,25) et part classée bot
     (A2 hors de l'intervalle calé sur la fenêtre d'entraînement) ;
   - avec les étiquettes de la modération, dès qu'elles arrivent : écart entre
     part classée et part étiquetée (A3 > 1 point), rappel du jour (A4 < 80 %).
3. Qui décide : A1 et A2 ouvrent une enquête, pas un réentraînement. A3 ou A4
   deux jours de suite déclenchent un réentraînement.
4. Réentraînement : entrainer.py sur la semaine de référence plus les jours
   étiquetés depuis, avec la même graine et la même image.
5. Promotion : comparaison sur des jours étiquetés qu'aucun des deux modèles
   n'a vus. On promeut si le F1 est meilleur et si au plus 1 % des humains
   sont bloqués. On recale alors les références de A1 et A2. Une dérogation
   à cette règle est écrite et signée, avec ses raisons ; un changement de
   règle ne vaut que pour la comparaison suivante.
6. Retour arrière : l'artefact précédent, sa fiche et son image restent en
   place. Revenir en arrière, c'est relancer l'API avec MODELE=<ancien>.
7. Ce que ce plan ne voit pas : un nouveau type de bot sans étiquettes. Le
   clustering de l'épisode 2B tourne chaque semaine sur les sessions classées
   humaines pour proposer de nouveaux cas à la modération.
```

## Ce que tu sais maintenant demander

La question 6 de la matrice se pose maintenant avec des mots précis : comment saurai-je, dans trois mois, que mon détecteur de bots est devenu obsolète ? Tu sais qu'il faut répondre par un signal, un seuil et une personne. Le signal immédiat, part classée bot ou PSI des entrées, est utile mais trompeur : il peut rester muet quand les bots changent, et crier quand ce sont les humains qui changent. Le signal fiable est le rappel calculé sur des étiquettes fraîches, et la question devient alors : à quelle vitesse les étiquettes de la modération reviennent-elles, et combien de bots passent pendant ce délai ?

Tu sais aussi demander, avant toute mise en production : mon service applique-t-il exactement la préparation de l'entraînement, avec les mêmes versions, et que se passe-t-il s'il ne le fait pas, une erreur ou un silence ? Un modèle qui refuse de démarrer est une bonne nouvelle ; un modèle qui répond avec des colonnes dans le désordre est la pire. La question [[usine-pret-pour-la-prod]] range ces demandes dans une grille de tests publiée, et l'applique à ton livrable.

Ce dernier épisode ferme le parcours, et les six questions de la matrice ont chacune leur épisode. La première, sur la répartition des classes et le mensonge de l'exactitude, vient de l'épisode 3, où « toujours humain » faisait presque aussi bien qu'un arbre à 99 %. La deuxième, sur la fuite de données, vient de l'épisode 4 et de son identifiant de session trop parfait. La troisième, sur la tendance contre le par cœur, s'est mesurée dans l'épisode 3 avec l'arbre sans limite. La quatrième, simplicité contre puissance, est le duel de l'épisode 2A, [[m2a-supervise]]. La cinquième, sur le non-supervisé qui voit ce que le supervisé ignore, est l'épisode 2B, et ce sont précisément ses bots furtifs qui ont percé ici. La sixième, dont l'épisode 1, [[m1-eveil]], posait le germe avec la médiane des bots passée de 61,1 à 9,3, est celle de cet épisode.

## Sources

- #link https://scikit-learn.org/stable/model_persistence.html#security-maintainability-limitations — scikit-learn, « Model persistence », section « Security & Maintainability Limitations » : aucune façon supportée de charger un modèle entraîné avec une autre version de scikit-learn, même si cela marche parfois ; utiliser les mêmes dépendances et versions à l'entraînement et en production.
- #link https://scikit-learn.org/stable/model_persistence.html#inconsistentversionwarning — scikit-learn, « Model persistence », section « InconsistentVersionWarning » : l'avertissement levé quand un estimateur est chargé avec une version différente de celle qui l'a enregistré.
- #link https://docs.python.org/3/library/pickle.html#what-can-be-pickled-and-unpickled — Python, module pickle, section « What can be pickled and unpickled? » : fonctions et classes enregistrées par leur nom complet, pas par leur code ; le module doit être importable au chargement. La même page avertit en tête que « The pickle module is not secure » et qu'un pickle peut exécuter du code arbitraire.
- #link https://joblib.readthedocs.io/en/stable/generated/joblib.load.html — joblib, `joblib.load` : repose sur pickle, peut donc exécuter du code Python arbitraire, à ne jamais utiliser sur un fichier de source non sûre.
- #link https://numpy.org/doc/stable/numpy_2_0_migration_guide.html#numpy-core-namespace — NumPy, guide de migration vers 2.0, section « numpy.core namespace » : `np.core` devient privé et renommé `np._core` ; la section « Note about pickled files » précise que numpy 2.0 et 1.26 relisent les fichiers l'un de l'autre, pas les versions 1.25 et antérieures.
- #link https://scikit-learn.org/stable/whats_new/v1.3.html#version-1-3-0 — scikit-learn, notes de version 1.3.0, section sklearn.tree : les arbres de décision gèrent les valeurs manquantes, l'origine du champ de nœud absent en 1.2.2.
- #link https://docs.docker.com/build/building/best-practices/ — Docker, « Building best practices », section « Pin base image versions » : les étiquettes sont mobiles, l'épinglage par digest garantit la même image, au prix de mises à jour de sécurité à faire soi-même.
- #link https://docs.docker.com/reference/cli/docker/container/run/ — Docker, référence de `docker run` : rôle des options `-d`, `--rm`, `--name`, `--hostname`, `--network`, `--label`, `-u`, `-v` et `-w`.
- #link https://fastapi.tiangolo.com/deployment/docker/ — FastAPI, « FastAPI in Containers - Docker » : servir une application FastAPI dans une image Docker.
- #link https://fastapi.tiangolo.com/tutorial/handling-errors/#override-request-validation-exceptions — FastAPI, « Handling Errors » : une requête aux données invalides lève `RequestValidationError`, traitée par un gestionnaire par défaut ; l'exemple de la page, qui le remplace, garde le code 422.
- #link https://fastapi.tiangolo.com/tutorial/body-fields/ — FastAPI, « Body - Fields » : déclarer des contraintes de validation sur les champs d'un modèle pydantic avec `Field`.
- #link https://scikit-learn.org/stable/modules/generated/sklearn.preprocessing.FunctionTransformer.html — scikit-learn, `FunctionTransformer` : transformer une fonction Python quelconque en étape d'un pipeline.
- #link https://developers.google.com/machine-learning/guides/rules-of-ml#training-serving_skew — Google, « Rules of Machine Learning », section « Training-Serving Skew » : définition de l'écart entre performance à l'entraînement et en service, dont la première cause est une préparation différente des données ; règles 8 (fraîcheur), 10 (échecs silencieux) et 37 (mesurer cet écart).
- #link https://arxiv.org/abs/2004.05785 — Lu, Liu, Dong, Gu, Gama, Zhang, « Learning under Concept Drift: A Review », IEEE TKDE (DOI 10.1109/TKDE.2018.2876857), section 2.1 : la dérive de concept y est tout changement de la répartition conjointe des entrées et de la réponse ; source I, la répartition des entrées change seule, appelée dérive virtuelle, sans déplacer la frontière de décision ; source II, la réponse change à entrées égales (« actual drift »), la frontière bouge et la performance baisse ; source III, les deux à la fois, fréquente en pratique.
- #link https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.ks_2samp.html — SciPy, `ks_2samp` : test de Kolmogorov-Smirnov à deux échantillons ; en bilatéral, la statistique est le plus grand écart absolu entre les deux fonctions de répartition empiriques.
- #link https://papers.nips.cc/paper_files/paper/2015/hash/86df7dcfd896fcaf2674f757a2463eba-Abstract.html — Sculley et al., « Hidden Technical Debt in Machine Learning Systems », NIPS 2015 : les coûts de maintenance propres aux systèmes de machine learning, dont les dépendances aux données et les changements du monde extérieur.
