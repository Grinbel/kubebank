"""Outils partagés des scénarios du labo MLOps : chargement du jeu Bot Hunter, colonnes.

Les scénarios se lancent depuis la racine du dépôt, montée sous /labo :
  lab/mlops/py.sh lab/mlops/scenarios/01-regle-if-else.py
"""

import json
import os
import warnings

import pandas as pd

DONNEES = os.path.join("content", "mlops", "donnees")

# Les quatre mesures comportementales de base (celles du module 2).
COMPORTEMENT = ["clics_par_min", "intervalle_moyen_ms", "intervalle_ecart_type_ms",
                "linearite_souris"]
# Toutes les mesures numériques brutes (module 3).
NUMERIQUES = COMPORTEMENT + ["nb_requetes"]


def charge(semaine):
    """Charge semaine1 ou semaine2 en DataFrame pandas (une ligne par session)."""
    with open(os.path.join(DONNEES, f"semaine{semaine}.json"), encoding="utf-8") as f:
        brut = json.load(f)
    return pd.DataFrame(brut["lignes"], columns=brut["colonnes"])


def titre(texte):
    print()
    print(texte)
    print("-" * len(texte))


def pct(x):
    return f"{100 * x:5.1f} %"


warnings.filterwarnings("ignore", category=FutureWarning)


def ajoute_regularite(df):
    """Feature construite du module 4 : coefficient de variation des intervalles.

    écart-type / moyenne des temps entre requêtes, sans unité : 0,2 = rythme d'horloge,
    1 = rythme humain irrégulier. Ne dépend pas de la vitesse, contrairement à l'écart-type brut.
    """
    df = df.copy()
    df["regularite"] = (df["intervalle_ecart_type_ms"] / df["intervalle_moyen_ms"]).round(3)
    return df


def matrice(y, p):
    """Matrice de confusion lisible : vrais/faux positifs et négatifs, bot = positif."""
    from sklearn.metrics import confusion_matrix
    (vn, fp), (fn, vp) = confusion_matrix(y, p, labels=[0, 1])
    print(f"                 prédit humain  prédit bot")
    print(f"  vrai humain    {vn:13d}  {fp:10d}")
    print(f"  vrai bot       {fn:13d}  {vp:10d}")


def scores(nom, y, p, largeur=34):
    from sklearn.metrics import accuracy_score, f1_score, precision_score, recall_score
    print(f"  {nom:{largeur}s} exactitude {pct(accuracy_score(y, p))}   précision "
          f"{pct(precision_score(y, p, zero_division=0))}   rappel {pct(recall_score(y, p))}   "
          f"F1 {f1_score(y, p):.3f}")


def par_profil(d, p):
    """Part des sessions de chaque profil classées « bot »."""
    s = pd.Series(p, index=d.index).groupby(d["profil"]).mean()
    for prof, v in s.items():
        print(f"  {prof:14s} {pct(v)} classées bot  ({(d['profil'] == prof).sum()} sessions)")
