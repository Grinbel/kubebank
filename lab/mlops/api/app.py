"""API de détection Bot Hunter (module 5) : sert le modèle sérialisé par 07-serialise.py.

Lancement dans le conteneur du labo (depuis la racine du dépôt, montée sous /labo) :
  uvicorn --app-dir lab/mlops/api app:app --host 0.0.0.0 --port 8000

  Au démarrage : refuse de servir si les versions diffèrent de celles du modèle (fiche
  <modèle>.reference.json) ; VERIFIER_VERSIONS=0 désactive ce contrôle.

  GET  /sante      état, versions, modèle chargé
  POST /predire    une session -> probabilité « bot » et décision
  GET  /metriques  compteurs depuis le démarrage, pour la surveillance (part de bots,
                   moyenne de chaque mesure : ce qu'on compare à la semaine d'entraînement)
"""
import json
import os
import platform

import joblib
import numpy as np
import sklearn
from fastapi import FastAPI
from pydantic import BaseModel, Field

MODELE = os.environ.get("MODELE", "lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")
SEUIL = float(os.environ.get("SEUIL", "0.5"))
VARIABLES = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
             "linearite_souris", "nb_requetes", "regularite"]

# Contrôle des versions au démarrage : l'artefact est accompagné de sa fiche
# (<modèle>.reference.json, écrite par 07-serialise.py) qui note les versions qui l'ont produit.
# Si l'environnement diffère, l'API refuse de démarrer plutôt que de servir des prédictions
# dont personne ne garantit la justesse. VERIFIER_VERSIONS=0 désactive le contrôle.
if os.environ.get("VERIFIER_VERSIONS", "1") == "1":
    with open(MODELE.replace(".joblib", ".reference.json"), encoding="utf-8") as f:
        fiche = json.load(f)
    ici = {"python": platform.python_version(), "sklearn": sklearn.__version__,
           "numpy": np.__version__}
    ecarts = [f"{k} : modèle {fiche[k]}, serveur {ici[k]}" for k in ici if k in fiche and fiche[k] != ici[k]]
    if ecarts:
        raise RuntimeError("versions incompatibles, l'API refuse de servir ce modèle : "
                           + " ; ".join(ecarts))

modele = joblib.load(MODELE)
app = FastAPI(title="Bot Hunter", version="1.0")
compteurs = {"requetes": 0, "bots": 0, "sommes": {v: 0.0 for v in VARIABLES}}


class Session(BaseModel):
    """Les mesures d'une session. Les bornes refusent une entrée absurde (réponse 422)."""
    clics_par_min: float = Field(ge=0, le=1000)
    intervalle_moyen_ms: float = Field(gt=0)
    intervalle_ecart_type_ms: float = Field(ge=0)
    linearite_souris: float = Field(ge=0, le=1)
    nb_requetes: int = Field(ge=1)


@app.get("/sante")
def sante():
    return {"statut": "ok", "python": platform.python_version(), "sklearn": sklearn.__version__,
            "modele": os.path.basename(MODELE), "seuil": SEUIL, "variables": VARIABLES}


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


@app.get("/metriques")
def metriques():
    n = compteurs["requetes"]
    return {"requetes": n,
            "part_bots": round(compteurs["bots"] / n, 4) if n else None,
            "moyennes": {k: round(v / n, 3) for k, v in compteurs["sommes"].items()} if n else None}
