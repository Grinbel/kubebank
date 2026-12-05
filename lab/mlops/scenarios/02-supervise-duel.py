"""Module 2A : régression logistique contre forêt aléatoire, semaine 1.

Deux variables d'abord (vitesse de clic, linéarité de la souris) pour voir la frontière en 2D,
puis les quatre mesures comportementales.
"""
import numpy as np
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from commun import COMPORTEMENT, charge, matrice, scores, titre

s1 = charge(1)
DEUX = ["clics_par_min", "linearite_souris"]


def modeles():
    return {
        "régression logistique": make_pipeline(StandardScaler(), LogisticRegression()),
        "forêt aléatoire": RandomForestClassifier(n_estimators=200, min_samples_leaf=3,
                                                  random_state=0, n_jobs=-1),
    }


for cols in (DEUX, COMPORTEMENT):
    X_tr, X_te, y_tr, y_te = train_test_split(s1[cols], s1.est_bot, test_size=0.3,
                                              stratify=s1.est_bot, random_state=42)
    titre(f"Variables : {', '.join(cols)}  (apprentissage {len(X_tr)}, test {len(X_te)})")
    for nom, m in modeles().items():
        p = m.fit(X_tr, y_tr).predict(X_te)
        print(f"\n  {nom}")
        matrice(y_te, p)
        scores(nom, y_te, p)
    cv = StratifiedKFold(5, shuffle=True, random_state=0)
    print("\n  validation croisée à 5 plis, F1 moyen (écart-type) :")
    for nom, m in modeles().items():
        f = cross_val_score(m, s1[cols], s1.est_bot, cv=cv, scoring="f1")
        print(f"    {nom:24s} {f.mean():.3f} ({f.std():.3f})")

titre("Pourquoi ? Ce que chaque modèle permet de lire (2 variables, tout s1)")
lr = make_pipeline(StandardScaler(), LogisticRegression()).fit(s1[DEUX], s1.est_bot)
sc, reg = lr[0], lr[1]
print("  régression logistique : score = b + w1 * vitesse_centrée_réduite + w2 * linéarité_centrée_réduite")
print(f"    b = {reg.intercept_[0]:+.3f}   w1 (vitesse) = {reg.coef_[0][0]:+.3f}   "
      f"w2 (linéarité) = {reg.coef_[0][1]:+.3f}")
print("    une seule droite : bot si le score dépasse 0")
rf = RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=0,
                            n_jobs=-1).fit(s1[DEUX], s1.est_bot)
noeuds = sum(e.tree_.node_count for e in rf.estimators_)
print(f"  forêt aléatoire : 200 arbres, {noeuds} nœuds de décision au total")
print(f"    importance des variables : vitesse {rf.feature_importances_[0]:.2f}, "
      f"linéarité {rf.feature_importances_[1]:.2f}")

titre("Sessions du test (2 variables) où les deux modèles ne sont pas d'accord")
X_tr, X_te, y_tr, y_te = train_test_split(s1[DEUX], s1.est_bot, test_size=0.3,
                                          stratify=s1.est_bot, random_state=42)
m = modeles()
lr2, rf2 = m["régression logistique"].fit(X_tr, y_tr), m["forêt aléatoire"].fit(X_tr, y_tr)
pl, pf = lr2.predict_proba(X_te)[:, 1], rf2.predict_proba(X_te)[:, 1]
desaccord = (pl > 0.5) != (pf > 0.5)
print("  session_id  vitesse  linéarité  étiquette  profil         P(bot) logistique  P(bot) forêt")
for i in np.flatnonzero(desaccord):
    ligne = s1.loc[X_te.index[i]]
    print(f"  {ligne.session_id:10d}  {ligne.clics_par_min:7.1f}  {ligne.linearite_souris:9.3f}  "
          f"{ligne.est_bot:9d}  {ligne.profil:13s}  {pl[i]:17.2f}  {pf[i]:12.2f}")

# --- Le choc « Pourquoi moi ? » : un humain bloqué par la forêt (4 mesures, test) ------------
from sklearn.inspection import permutation_importance

X_tr, X_te, y_tr, y_te = train_test_split(s1[COMPORTEMENT], s1.est_bot, test_size=0.3,
                                          stratify=s1.est_bot, random_state=42)
m4 = modeles()
lr4, rf4 = m4["régression logistique"].fit(X_tr, y_tr), m4["forêt aléatoire"].fit(X_tr, y_tr)
p_rf = rf4.predict(X_te)
bloques = X_te.index[(p_rf == 1) & (y_te.values == 0)]
titre(f"« Pourquoi moi ? » : les {len(bloques)} sessions étiquetées humaines bloquées par la forêt (4 mesures, test)")
print("  session_id  profil         " + "  ".join(f"{c[:14]:>14s}" for c in COMPORTEMENT) + "   P forêt  P logist.")
for i in bloques:
    l = s1.loc[i]
    x = X_te.loc[[i]]
    print(f"  {l.session_id:10d}  {l.profil:13s}  " + "  ".join(f"{l[c]:14g}" for c in COMPORTEMENT)
          + f"   {rf4.predict_proba(x)[0, 1]:7.2f}  {lr4.predict_proba(x)[0, 1]:9.2f}")
vrais_humains = [i for i in bloques if not s1.loc[i, "profil"].startswith("bot_")]
print(f"  dont vrais humains selon le générateur : {len(vrais_humains)} ; les autres sont des bots que "
      f"la modération avait ratés (étiquette fausse) : la forêt avait raison")
# La session retenue pour l'épisode : un vrai humain bloqué (le plus nettement, s'il y en a plusieurs).
proba = rf4.predict_proba(X_te.loc[vrais_humains])[:, 1]
choisie = vrais_humains[int(np.argmax(proba))]
l, x = s1.loc[choisie], X_te.loc[[choisie]]
titre(f"La session retenue : {l.session_id} (profil {l.profil}, étiquette humain)")
votes = sum(int(a.predict(x.to_numpy())[0]) for a in rf4.estimators_)
print(f"  forêt : P(bot) = {rf4.predict_proba(x)[0, 1]:.2f} ; {votes} arbres sur 200 votent bot "
      f"(P est la moyenne des proportions de bots dans les feuilles atteintes, pas un vote brut)")
sc4, reg4 = lr4[0], lr4[1]
z = sc4.transform(x)[0]
print(f"  logistique : P(bot) = {lr4.predict_proba(x)[0, 1]:.2f} ; score = b + somme des contributions")
print(f"    b = {reg4.intercept_[0]:+.3f}")
for c, zi, wi in zip(COMPORTEMENT, z, reg4.coef_[0]):
    print(f"    {c:26s} valeur {l[c]:9g}  centrée-réduite {zi:+7.2f}  x poids {wi:+7.3f}  = {zi * wi:+7.3f}")
print(f"    score total = {lr4.decision_function(x)[0]:+.3f} (bot si > 0)")

titre("Importance par permutation sur le test (F1 perdu quand on mélange une colonne, 30 tirages)")
for cols in (DEUX, COMPORTEMENT):
    X_tr, X_te, y_tr, y_te = train_test_split(s1[cols], s1.est_bot, test_size=0.3,
                                              stratify=s1.est_bot, random_state=42)
    print(f"  variables : {', '.join(cols)}")
    for nom, m in modeles().items():
        m.fit(X_tr, y_tr)
        r = permutation_importance(m, X_te, y_te, scoring="f1", n_repeats=30, random_state=0, n_jobs=1)
        ordre = np.argsort(-r.importances_mean)
        print(f"    {nom:22s} " + " ; ".join(f"{cols[k]} {r.importances_mean[k]:.3f} (± {r.importances_std[k]:.3f})"
                                             for k in ordre))
