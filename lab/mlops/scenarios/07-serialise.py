"""Module 5 : entraîner le modèle de production et le sérialiser avec joblib.

Écrit lab/mlops/modeles/bot-hunter-sklearn-<version>.joblib et, à côté, les prédictions de
référence sur la semaine 2 (pour vérifier qu'un autre environnement redonne les mêmes).
"""
import hashlib
import json
import os
import platform

import joblib
import numpy as np
import sklearn
from sklearn.ensemble import RandomForestClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import FunctionTransformer

from commun import NUMERIQUES, ajoute_regularite, charge, titre

DOSSIER = os.path.join("lab", "mlops", "modeles")
VARS = NUMERIQUES + ["regularite"]

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
modele = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=1)
modele.fit(s1[VARS].to_numpy(), s1.est_bot.to_numpy())

os.makedirs(DOSSIER, exist_ok=True)
base = os.path.join(DOSSIER, f"bot-hunter-sklearn-{sklearn.__version__}")
joblib.dump(modele, base + ".joblib")
proba = modele.predict_proba(s2[VARS].to_numpy())[:, 1]
with open(base + ".reference.json", "w", encoding="utf-8") as f:
    json.dump({"sklearn": sklearn.__version__, "numpy": np.__version__,
               "python": platform.python_version(), "variables": VARS,
               "proba_semaine2": [round(float(p), 6) for p in proba]}, f)

titre("Modèle sérialisé")
print(f"  Python {platform.python_version()}, scikit-learn {sklearn.__version__}, "
      f"numpy {np.__version__}, joblib {joblib.__version__}")
print(f"  fichier : {base}.joblib ({os.path.getsize(base + '.joblib')} octets)")
with open(base + ".joblib", "rb") as f:
    print(f"  sha256 : {hashlib.sha256(f.read()).hexdigest()}")
print(f"  sessions de la semaine 2 classées bot : {int((proba >= 0.5).sum())} sur {len(proba)}")
