"""Module 5 : deux pannes de service qui ne viennent pas des versions.

1. Le service appelant envoie 5 mesures, le modèle en attend 6 (il manque regularite).
2. Même chose avec un DataFrame dont une colonne porte un autre nom.
Le modèle est celui de 07-serialise.py (scikit-learn 1.9.1).
"""
import warnings

import joblib
import numpy as np
from sklearn.ensemble import RandomForestClassifier

from commun import NUMERIQUES, ajoute_regularite, charge, titre

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
modele = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")

titre("1. Le service envoie 5 mesures au lieu de 6 (tableau numpy)")
x = s2[NUMERIQUES].to_numpy()[:1]
print(f"  forme reçue : {x.shape} ; le modèle attend n_features_in_ = {modele.n_features_in_}")
try:
    modele.predict(x)
except Exception as e:
    print(f"  {type(e).__name__}: {e}")

titre("2. Modèle entraîné sur un DataFrame, colonne renommée côté service")
VARS = NUMERIQUES + ["regularite"]
m = RandomForestClassifier(50, random_state=0, n_jobs=1).fit(s1[VARS], s1.est_bot)
mauvais = s2[VARS].rename(columns={"regularite": "regularity"}).head(1)
try:
    m.predict(mauvais)
except Exception as e:
    print(f"  {type(e).__name__}:")
    for l in str(e).splitlines():
        print("    " + l)

titre("3. Colonnes dans le désordre, même noms")
desordre = s2[VARS[::-1]].head(1)
try:
    print(f"  prédiction : {m.predict(desordre)}")
except Exception as e:
    print(f"  {type(e).__name__}:")
    for l in str(e).splitlines():
        print("    " + l)

titre("4. Colonnes dans le désordre, tableau numpy (aucun nom pour protéger)")
with warnings.catch_warnings(record=True) as w:
    warnings.simplefilter("always")
    p_bon = modele.predict(s2[VARS].to_numpy())
    p_mel = modele.predict(s2[VARS[::-1]].to_numpy())
print(f"  aucune erreur levée ; décisions différentes : {int((p_bon != p_mel).sum())} sur {len(s2)} ; "
      f"sessions classées bot : {int(p_bon.sum())} (bon ordre) contre {int(p_mel.sum())} (désordre)")
