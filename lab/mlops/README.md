# Laboratoire MLOps de sysbank

Un conteneur Docker figé, qui sert d'oracle au domaine MLOps : chaque chiffre publié dans le
parcours (exactitude, rappel, F1, frontières, groupes, dérive, comportement d'un modèle
rechargé, réponses de l'API) sort d'un script de `scenarios/` lancé dans ce conteneur et
recopié tel quel. Rien ne s'installe sur l'hôte à part Docker. Le jeu de données « Bot Hunter »
est synthétique et généré de façon déterministe par `botgen.py`.

## Versions relevées (2026-12-05)

Image de travail `sysbank-mlops:2026-12-05`, celle de tous les scénarios :

| Élément | Version | Relevé par |
|---|---|---|
| Image de base | `python:3.12-slim@sha256:5b5fe805…015016` | `docker image inspect` |
| Python | 3.12.16 | `python --version` dans le conteneur |
| numpy | 2.5.5 | `pip index versions` (PyPI) puis installation |
| pandas | 3.1.2 | idem |
| scikit-learn | 1.9.1 | idem |
| scipy | 1.18.1 | idem |
| joblib | 1.6.0 | idem |
| fastapi | 0.165.1 | idem |
| uvicorn | 0.55.0 | idem |
| httpx | 0.29.0 | idem |

Toutes les dépendances transitives sont épinglées aussi (`requirements.txt`, relevé par
`pip freeze` après installation). Les valeurs exactes, empreintes comprises, sont dans
`versions.env`.

Trois images de plus servent au seul choc du module 5 (« ça marche sur mon PC, ça casse sur
le serveur ») :

| Image | Python | numpy | scikit-learn | Fichier |
|---|---|---|---|---|
| `sysbank-mlops-proche` | 3.12.16 | 2.5.5 | 1.6.1 | `requirements-proche.txt` |
| `sysbank-mlops-ancien` | 3.11.18 | 1.24.4 | 1.2.2 | `requirements-ancien.txt` |
| `sysbank-mlops-ancien-np126` | 3.11.18 | 1.26.4 | 1.2.2 | `requirements-ancien-np126.txt` |

## Règles

- **Tout se lance dans un conteneur jetable** (`--rm`), jamais sur l'hôte. Le dépôt est monté
  sous `/labo` (dossier courant), le nom d'hôte est `labo`, le conteneur tourne avec ton UID :
  les fichiers écrits t'appartiennent et aucune sortie ne montre un chemin, un nom ou une
  adresse de l'hôte.
- **Pas de réseau par défaut** (`--network none`). `--reseau` branche le conteneur sur le
  réseau Docker du labo `sysbank-mlops-net`, seulement pour faire parler l'API et son client.
- **Lancements parallèles sûrs** : `09-api.sh` nomme son API, son client et son réseau avec un
  suffixe propre au lancement (`SB_INSTANCE`, sinon le numéro de processus) et ne supprime que
  ce qu'il a créé ; les autres scripts ne créent que des conteneurs anonymes `--rm`.
- Tout ce que le labo crée porte le préfixe `sysbank-mlops` et l'étiquette
  `sysbank-mlops=1` (images, conteneurs, réseau) : `down.sh` s'en sert pour tout retrouver.
- **Un chiffre publié = une ligne de sortie d'un scénario.** Changer une version, la graine ou
  une loi de `botgen.py` oblige à relancer `scenarios/tout.sh` et à revérifier tout ce qui
  cite ces chiffres (`.cache/sysbank/mlops-donnees.md`).

## Les scripts

| Script | Effet |
|---|---|
| `./up.sh` | construit les quatre images ; relançable (cache de `docker build`) |
| `./up.sh --travail` | construit seulement l'image de travail |
| `./x.sh [--image NOM] [--reseau] [--nom NOM] -- commande…` | lance une commande dans un conteneur jetable ; `NOM` d'image : `travail` (défaut), `proche`, `ancien`, `ancien-np126` |
| `./py.sh [options] script.py [arguments…]` | raccourci pour `x.sh -- python script.py` (chemin relatif à la racine du dépôt) |
| `./down.sh` | supprime les conteneurs, les réseaux et les quatre images du labo ; garde données et scripts. Jamais lancé par un agent de rédaction |
| `botgen.py` | régénère `content/mlops/donnees/` (même graine, mêmes octets) |
| `scenarios/NN-*.py` | un scénario par choc, sortie lisible et recopiable |
| `scenarios/09-api.sh` | démarre l'API dans un conteneur, la fait interroger par un second, puis nettoie |
| `scenarios/tout.sh [DOSSIER]` | rejoue tout (données, scénarios, chargements croisés, API) et range les sorties |

`commun.sh` charge `versions.env` et définit les chemins ; il ne se lance pas seul.
`scenarios/commun.py` charge les données et formate les sorties. `api/app.py` est l'API
FastAPI du module 5. Les modèles sérialisés vont dans `modeles/` (ignoré par git).

## Rejouer

Depuis la racine du dépôt :

```bash
lab/mlops/up.sh                                   # images (quelques minutes la première fois)
lab/mlops/py.sh lab/mlops/botgen.py               # données
lab/mlops/py.sh lab/mlops/scenarios/01-regle-if-else.py
lab/mlops/scenarios/tout.sh /tmp/sorties-mlops     # tout d'un coup (une minute environ)
```

Le choc du module 5 à la main :

```bash
lab/mlops/py.sh lab/mlops/scenarios/07-serialise.py          # sérialise avec 1.9.1
lab/mlops/py.sh --image ancien \
  lab/mlops/scenarios/08-charge.py lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib
```

## Le jeu de données

`content/mlops/donnees/` : `semaine1.json` et `semaine2.json` (3000 sessions chacun, même
contenu en CSV), `plan2d.json` (nuages 2D prêts pour les scènes), `schema.json` (nom, unité et
sens de chaque colonne, profils, composition). La conception, les choix et les chiffres de
chaque choc sont dans `.cache/sysbank/mlops-donnees.md`.
