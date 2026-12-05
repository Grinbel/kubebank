"""Module 5 : mesurer la dérive entre la semaine 1 et la semaine 2 (PSI et test KS)."""
import numpy as np
from scipy.stats import ks_2samp
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import f1_score, recall_score

from commun import NUMERIQUES, ajoute_regularite, charge, pct, scores, titre

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
VARS = NUMERIQUES + ["regularite"]


def psi(reference, actuel, n=10):
    """Population Stability Index sur n tranches de même effectif dans la référence.

    PSI = somme sur les tranches de (a - r) * ln(a / r), r et a = part des sessions de la
    tranche dans la référence et dans l'actuel. Une part nulle est remplacée par 0,0001.
    """
    bornes = np.quantile(reference, np.linspace(0, 1, n + 1))
    bornes[0], bornes[-1] = -np.inf, np.inf
    r = np.histogram(reference, bornes)[0] / len(reference)
    a = np.histogram(actuel, bornes)[0] / len(actuel)
    r, a = np.clip(r, 1e-4, None), np.clip(a, 1e-4, None)
    return float(np.sum((a - r) * np.log(a / r)))


def verdict(v):
    return "stable" if v < 0.1 else ("modérée" if v < 0.25 else "forte")


titre("Dérive des variables, semaine 1 (référence) contre semaine 2, toutes sessions")
print("  variable                    PSI    lecture    KS stat   KS p-valeur")
for c in VARS:
    k = ks_2samp(s1[c], s2[c])
    v = psi(s1[c], s2[c])
    print(f"  {c:26s} {v:5.3f}   {verdict(v):8s}   {k.statistic:7.3f}   {k.pvalue:10.2e}")
print("  seuils usuels du PSI : < 0,1 stable, 0,1 à 0,25 modérée, > 0,25 forte")

titre("Le détail pour linearite_souris : part des sessions par tranche (déciles de la semaine 1)")
b = np.quantile(s1.linearite_souris, np.linspace(0, 1, 11))
b[0], b[-1] = -np.inf, np.inf
r = np.histogram(s1.linearite_souris, b)[0] / len(s1)
a = np.histogram(s2.linearite_souris, b)[0] / len(s2)
for i in range(10):
    lo = "-inf" if i == 0 else f"{b[i]:.3f}"
    hi = "+inf" if i == 9 else f"{b[i + 1]:.3f}"
    print(f"  [{lo:>6s} ; {hi:>6s}[   semaine 1 {pct(r[i])}   semaine 2 {pct(a[i])}")

titre("Dérive restreinte aux sessions étiquetées bot")
for c in ("clics_par_min", "intervalle_moyen_ms", "linearite_souris", "regularite"):
    x1, x2 = s1[s1.est_bot == 1][c], s2[s2.est_bot == 1][c]
    k = ks_2samp(x1, x2)
    print(f"  {c:22s} médiane s1 {x1.median():9.2f}   s2 {x2.median():9.2f}   PSI {psi(x1, x2):6.3f}   "
          f"KS {k.statistic:.3f} (p = {k.pvalue:.1e})")

titre("Dérive de la sortie du modèle (forêt sur les 5 mesures brutes, entraînée sur la semaine 1)")
rf = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
rf.fit(s1[NUMERIQUES], s1.est_bot)
for nom, d in (("semaine 1", s1), ("semaine 2", s2)):
    p = rf.predict(d[NUMERIQUES])
    print(f"  {nom} : {pct(p.mean())} de sessions classées bot (étiquettes : {pct(d.est_bot.mean())})")
p_s1 = rf.predict_proba(s1[NUMERIQUES])[:, 1]
p_s2 = rf.predict_proba(s2[NUMERIQUES])[:, 1]
k = ks_2samp(p_s1, p_s2)
print(f"  KS sur la probabilité « bot » : stat {k.statistic:.3f}, p = {k.pvalue:.1e}")

titre("Suivi jour par jour en production (semaine 2) : alerte et réentraînement")
s2j = s2.assign(jour=s2.debut.str[:10])
print("  jour         sessions  bots  PSI linéarité  rappel modèle s1")
for j, d in s2j.groupby("jour"):
    p = rf.predict(d[NUMERIQUES])
    print(f"  {j}  {len(d):8d}  {d.est_bot.sum():4d}  {psi(s1.linearite_souris, d.linearite_souris):13.3f}  "
          f"{pct(recall_score(d.est_bot, p, zero_division=0))}")

titre("Réentraînement : semaine 1 + trois premiers jours de la semaine 2, jugé sur les 4 suivants")
jours = sorted(s2j.jour.unique())
deb, fin = s2j[s2j.jour.isin(jours[:3])], s2j[s2j.jour.isin(jours[3:])]
import pandas as pd
for nom, app in (("modèle semaine 1 seule", s1), ("réentraîné s1 + 3 jours de s2", pd.concat([s1, deb]))):
    m = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
    p = m.fit(app[NUMERIQUES], app.est_bot).predict(fin[NUMERIQUES])
    scores(nom, fin.est_bot, p, largeur=32)

titre("La même chronique pour le modèle déployé en M5 (forêt sur les 5 mesures + regularite)")
VARS6 = NUMERIQUES + ["regularite"]
rf6 = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
rf6.fit(s1[VARS6], s1.est_bot)
for nom, d in (("semaine 1", s1), ("semaine 2", s2)):
    p = rf6.predict(d[VARS6])
    print(f"  {nom} : {pct(p.mean())} de sessions classées bot (étiquettes : {pct(d.est_bot.mean())})")
p6 = rf6.predict(s2[VARS6])
scores("modèle M4, semaine 2 entière", s2.est_bot, p6, largeur=32)
print("  jour         sessions  bots  rappel modèle M4")
for j, d in s2j.groupby("jour"):
    p = rf6.predict(d[VARS6])
    print(f"  {j}  {len(d):8d}  {d.est_bot.sum():4d}  {pct(recall_score(d.est_bot, p, zero_division=0))}")
print("  réentraînement : semaine 1 + 3 premiers jours de s2, jugé sur les 4 suivants")
for nom, app in (("modèle M4 semaine 1 seule", s1), ("modèle M4 réentraîné", pd.concat([s1, deb]))):
    m = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
    p = m.fit(app[VARS6], app.est_bot).predict(fin[VARS6])
    scores(nom, fin.est_bot, p, largeur=32)
    pf = p[(fin.profil == "bot_furtif").values]
    print(f"    furtifs attrapés : {int(pf.sum())} sur {len(pf)}")
