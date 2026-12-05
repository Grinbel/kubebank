"""Module 5 : recharger un modèle sérialisé dans l'environnement courant.

  lab/mlops/py.sh [--ancien] lab/mlops/scenarios/08-charge.py lab/mlops/modeles/<fichier>.joblib

Affiche les versions, chaque avertissement émis au chargement, l'erreur s'il y en a une, puis
compare les probabilités obtenues avec celles de l'environnement qui a sérialisé le modèle.
"""
import json
import platform
import sys
import traceback
import warnings

import joblib
import numpy as np
import sklearn

from commun import ajoute_regularite, charge, titre

fichier = sys.argv[1]
ref = json.load(open(fichier.replace(".joblib", ".reference.json"), encoding="utf-8"))

titre("Environnement qui charge")
print(f"  Python {platform.python_version()}, scikit-learn {sklearn.__version__}, numpy {np.__version__}")
print(f"  modèle sérialisé avec scikit-learn {ref['sklearn']}")

titre("Chargement")
with warnings.catch_warnings(record=True) as w:
    warnings.simplefilter("always")
    try:
        modele = joblib.load(fichier)
    except Exception as e:
        print(f"  ÉCHEC : {type(e).__name__}: {e}")
        print("  dernières lignes de la pile :")
        for l in traceback.format_exc().strip().splitlines()[-6:]:
            print("    " + l)
        sys.exit(1)
    vus = {}
    for x in w:
        cle = (x.category.__name__, str(x.message))
        vus[cle] = vus.get(cle, 0) + 1
    for (cat, msg), n in vus.items():
        print(f"  avertissement {cat} (émis {n} fois) :")
        for l in msg.splitlines():
            print("    " + l)
    if not w:
        print("  aucun avertissement")

titre("Prédiction sur la semaine 2")
s2 = ajoute_regularite(charge(2))
try:
    with warnings.catch_warnings(record=True) as w:
        warnings.simplefilter("always")
        proba = modele.predict_proba(s2[ref["variables"]].to_numpy())[:, 1]
    for x in w:
        print(f"  avertissement {x.category.__name__} : {str(x.message).splitlines()[0]}")
except Exception as e:
    print(f"  ÉCHEC : {type(e).__name__}: {e}")
    sys.exit(1)
attendu = np.array(ref["proba_semaine2"])
ecart = np.abs(np.round(proba, 6) - attendu)
print(f"  sessions classées bot : {int((proba > 0.5).sum())} (référence : {int((attendu > 0.5).sum())})")
print(f"  écart maximal de probabilité avec la référence : {ecart.max():.6f}")
print(f"  décisions différentes : {int(((proba > 0.5) != (attendu > 0.5)).sum())} sur {len(proba)}")
