"""Module 2B : le non-supervisé trouve ce que le supervisé ignore (semaine 2).

Le modèle supervisé est la forêt du module 2A, entraînée sur la semaine 1 (4 mesures). On lui
donne la semaine 2. En parallèle, DBSCAN regarde la semaine 2 sans aucune étiquette.
"""
import numpy as np
import pandas as pd
from sklearn.cluster import DBSCAN, KMeans
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler

from commun import COMPORTEMENT, NUMERIQUES, charge, par_profil, pct, titre

s1, s2 = charge(1), charge(2)

titre("Supervisé : forêt entraînée sur la semaine 1, appliquée à la semaine 2")
rf = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0, n_jobs=-1)
rf.fit(s1[COMPORTEMENT], s1.est_bot)
p_sup = rf.predict(s2[COMPORTEMENT])
print(f"  sessions classées bot : {p_sup.sum()} sur {len(s2)}")
par_profil(s2, p_sup)

titre("Non supervisé : DBSCAN sur la semaine 2, sans étiquette")
print(f"  variables : {', '.join(NUMERIQUES)}, centrées réduites (StandardScaler)")
Z = StandardScaler().fit_transform(s2[NUMERIQUES])
db = DBSCAN(eps=0.15, min_samples=10).fit(Z)
lab = db.labels_
print("  réglages : eps = 0.15 (rayon du voisinage), min_samples = 10 (voisins pour être « dense »)")
for c in sorted(set(lab)):
    nom = "bruit (points isolés)" if c == -1 else f"groupe {c}"
    print(f"  {nom:22s} {np.sum(lab == c):5d} sessions")

titre("Le groupe dense : à quoi ressemble-t-il ?")
g = s2[lab == 0]
autres = s2[lab != 0]
print("  variable                  groupe : moyenne  écart-type  |  reste : moyenne  écart-type")
for c in NUMERIQUES:
    print(f"  {c:24s} {g[c].mean():17.2f} {g[c].std():11.2f}  |  {autres[c].mean():15.2f} {autres[c].std():11.2f}")
print(f"  heures de connexion du groupe : {sorted(g.heure.unique().tolist())}")
print(f"  pays du groupe : {g.pays.value_counts().to_dict()}")
print(f"  le supervisé en classe bot : {int(p_sup[lab == 0].sum())} sur {len(g)}")

titre("Vérité (révélée après l'enquête) : composition des groupes DBSCAN")
print(pd.crosstab(pd.Series(lab, name="groupe"), s2.profil).to_string())

titre("k-means sur les mêmes données : le groupe ressort-il ?")
for k in (3, 5, 8):
    km = KMeans(n_clusters=k, n_init=10, random_state=0).fit_predict(Z)
    tab = pd.crosstab(km, s2.profil)
    c = tab["bot_furtif"].idxmax()
    print(f"  k = {k} : les 45 furtifs tombent dans un groupe de {tab.loc[c].sum()} sessions "
          f"({tab.loc[c, 'bot_furtif']} furtifs)")

titre("Benchmark : détecter les bots de la semaine 2 jamais vus en semaine 1")
print("  méthode                               bots lents  bots furtifs  fausses alertes (humains)")
hum = ~s2.profil.str.startswith("bot_")
for nom, p in (("supervisé (forêt semaine 1)", p_sup == 1), ("non supervisé (groupe DBSCAN)", lab == 0)):
    print(f"  {nom:36s} {pct(p[s2.profil == 'bot_lent'].mean())}     {pct(p[s2.profil == 'bot_furtif'].mean())}"
          f"      {int(p[hum].sum())}")

titre("Boucle de labellisation : étiqueter le groupe DBSCAN, réentraîner, juger sur des furtifs neufs")
# Les 45 sessions du groupe sont coupées en deux (ordre d'arrivée) : la première moitié est
# étiquetée « bot » et ajoutée à l'entraînement, la seconde sert de juge (jamais vue).
idx = np.flatnonzero(lab == 0)
etiq, juge = idx[: len(idx) // 2], idx[len(idx) // 2:]
ajout = s2.iloc[etiq].assign(est_bot=1)
app = pd.concat([s1, ajout])
for nom, cols in (("4 mesures comportementales", COMPORTEMENT), ("5 mesures (avec nb_requetes)", NUMERIQUES)):
    rf2 = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0, n_jobs=-1)
    rf2.fit(app[cols], app.est_bot)
    p_juge = rf2.predict(s2.iloc[juge][cols])
    p_tout = rf2.predict(s2[cols])
    print(f"  {nom} : {len(etiq)} furtifs étiquetés ajoutés à la semaine 1 ; "
          f"furtifs neufs attrapés : {int(p_juge.sum())} sur {len(juge)} ; "
          f"humains de la semaine 2 classés bot : {int(p_tout[hum.values].sum())}")
