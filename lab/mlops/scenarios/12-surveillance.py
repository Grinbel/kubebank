"""Module 5 : surveillance jour par jour de la semaine 2, alertes selon des règles écrites
d'avance.

Le modèle surveillé est l'artefact déployé (lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib,
forêt sur les 5 mesures + regularite, écrit par 07-serialise.py), rechargé tel quel.
Règles, fixées avant de regarder la semaine 2 :
  A1 (sans étiquette, immédiate) : PSI d'une variable d'entrée > 0,25 contre la semaine 1
  A2 (sans étiquette, immédiate) : part de sessions classées bot hors de [2 % ; 6 %]
        (la semaine 1 en donne 4,0 %)
  A3 (avec étiquettes, en retard) : |part classée bot - part étiquetée bot| > 1 point
  A4 (avec étiquettes, en retard) : rappel du jour < 80 %
"""
import joblib
import numpy as np
from sklearn.metrics import recall_score

from commun import NUMERIQUES, ajoute_regularite, charge, pct, titre

VARS = NUMERIQUES + ["regularite"]
s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
modele = joblib.load("lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib")


def psi(reference, actuel, n=10):
    bornes = np.quantile(reference, np.linspace(0, 1, n + 1))
    bornes[0], bornes[-1] = -np.inf, np.inf
    r = np.clip(np.histogram(reference, bornes)[0] / len(reference), 1e-4, None)
    a = np.clip(np.histogram(actuel, bornes)[0] / len(actuel), 1e-4, None)
    return float(np.sum((a - r) * np.log(a / r)))


ref = modele.predict(s1[VARS].to_numpy()).mean()
titre("Référence (semaine 1, modèle déployé)")
print(f"  part classée bot : {pct(ref)} ; part étiquetée : {pct(s1.est_bot.mean())}")

titre("Semaine 2, jour par jour")
print("  jour        PSI max (variable)             classée bot  étiquetée   rappel   alertes")
s2 = s2.assign(jour=s2.debut.str[:10])
total = {"A1": 0, "A2": 0, "A3": 0, "A4": 0}
for j, d in s2.groupby("jour"):
    p = modele.predict(d[VARS].to_numpy())
    psis = {c: psi(s1[c], d[c]) for c in VARS}
    cmax = max(psis, key=psis.get)
    part, etiq = p.mean(), d.est_bot.mean()
    rap = recall_score(d.est_bot, p, zero_division=0)
    alertes = []
    if psis[cmax] > 0.25:
        alertes.append("A1")
    if not 0.02 <= part <= 0.06:
        alertes.append("A2")
    if abs(part - etiq) > 0.01:
        alertes.append("A3")
    if rap < 0.80:
        alertes.append("A4")
    for a in alertes:
        total[a] += 1
    print(f"  {j}  {psis[cmax]:5.3f} {'(' + cmax + ')':26s}  {pct(part)}     {pct(etiq)}   {pct(rap)}   "
          f"{' '.join(alertes) or '-'}")
titre("Bilan des 7 jours")
for a, n in total.items():
    print(f"  {a} : {n} jour(s) sur 7")
