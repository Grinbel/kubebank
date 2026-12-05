"""Module 4, le carburant : colonnes en plus, fuite, normalisation, feature construite."""
import warnings

import numpy as np
from sklearn.cluster import KMeans
from sklearn.compose import make_column_transformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.exceptions import ConvergenceWarning
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold, cross_val_score, cross_validate
from sklearn.neighbors import KNeighborsClassifier
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.tree import DecisionTreeClassifier

from commun import (COMPORTEMENT, NUMERIQUES, ajoute_regularite, charge, matrice, par_profil,
                    pct, scores, titre)
import pandas as pd

s1, s2 = ajoute_regularite(charge(1)), ajoute_regularite(charge(2))
cv = StratifiedKFold(5, shuffle=True, random_state=0)


def foret(cat=()):
    rf = RandomForestClassifier(200, min_samples_leaf=3, random_state=0, n_jobs=-1)
    if not cat:
        return rf
    enc = make_column_transformer((OneHotEncoder(handle_unknown="ignore"), list(cat)),
                                  remainder="passthrough")
    return make_pipeline(enc, rf)


def f1cv(modele, cols, d=s1):
    return cross_val_score(modele, d[cols], d.est_bot, cv=cv, scoring="f1")


titre("L'expérience : ajouter des colonnes (forêt, F1 en validation croisée à 5 plis, semaine 1)")
essais = [("4 mesures comportementales", COMPORTEMENT, ()),
          ("+ nb_requetes", NUMERIQUES, ()),
          ("+ heure", NUMERIQUES + ["heure"], ()),
          ("+ heure + pays", NUMERIQUES + ["heure", "pays"], ("pays",)),
          ("+ heure + pays + session_id", NUMERIQUES + ["heure", "pays", "session_id"], ("pays",))]
for nom, cols, cat in essais:
    f = f1cv(foret(cat), cols)
    print(f"  {nom:32s} F1 {f.mean():.3f}  (plis : {' '.join(f'{v:.3f}' for v in f)})")

titre("Trop beau : un arbre d'un seul nœud sur session_id")
a = DecisionTreeClassifier(max_depth=1, random_state=0).fit(s1[["session_id"]], s1.est_bot)
seuil = a.tree_.threshold[0]
print(f"  règle apprise : bot si session_id > {seuil:.1f}")
p = (s1.session_id > seuil).astype(int)
scores("session_id seul, semaine 1", s1.est_bot, p)
print(f"  session_id des humains : {s1[s1.est_bot == 0].session_id.min()} à {s1[s1.est_bot == 0].session_id.max()}")
print(f"  session_id des bots    : {s1[s1.est_bot == 1].session_id.min()} à {s1[s1.est_bot == 1].session_id.max()}")
cols = NUMERIQUES + ["heure", "pays", "session_id"]
m = foret(("pays",)).fit(s1[cols], s1.est_bot)
imp = m[-1].feature_importances_
noms = m[0].get_feature_names_out()
top = sorted(zip(imp, noms), reverse=True)[:3]
print("  forêt avec session_id, variables les plus importantes : "
      + ", ".join(f"{n.split('__')[-1]} {v:.2f}" for v, n in top))
p2 = m.predict(s2[cols])
titre("La même forêt (avec session_id) en production, semaine 2")
matrice(s2.est_bot, p2)
scores("forêt avec session_id, semaine 2", s2.est_bot, p2)
print(f"  session_id de la semaine 2 : {s2.session_id.min()} à {s2.session_id.max()} "
      f"(aucun au-dessus du seuil appris)")

titre("Normalisation : k plus proches voisins (k = 5), F1 en validation croisée, semaine 1")
trois = ["clics_par_min", "linearite_souris", "intervalle_moyen_ms"]
print(f"  variables : {', '.join(trois)}")
print("  étendue brute : " + ", ".join(f"{c} {s1[c].min():g} à {s1[c].max():g}" for c in trois))
for nom, mod in (("sans normalisation", KNeighborsClassifier(5)),
                 ("avec StandardScaler", make_pipeline(StandardScaler(), KNeighborsClassifier(5)))):
    r = cross_validate(mod, s1[trois], s1.est_bot, cv=cv, scoring=["recall", "f1"])
    print(f"  kNN {nom:22s} rappel {pct(r['test_recall'].mean())}   F1 {r['test_f1'].mean():.3f}")
x = s1[trois].iloc[[0]]
d = (s1[trois] - x.values[0]).abs()
print("  part de chaque variable dans la distance (au carré) entre la 1re session et les autres :")
d2 = (d ** 2)
part = d2.div(d2.sum(axis=1), axis=0).mean()
z = (s1[trois] - s1[trois].mean()) / s1[trois].std(ddof=0)
dz2 = (z - z.iloc[0]) ** 2
partz = dz2.div(dz2.sum(axis=1), axis=0).mean()
for c in trois:
    print(f"    {c:22s} brut {pct(part[c])}   normalisé {pct(partz[c])}")

titre("Normalisation : régression logistique (5 mesures), validation croisée, semaine 1")
for nom, mod in (("sans normalisation", LogisticRegression()),
                 ("avec StandardScaler", make_pipeline(StandardScaler(), LogisticRegression()))):
    with warnings.catch_warnings(record=True) as w:
        warnings.simplefilter("always", ConvergenceWarning)
        r = cross_validate(mod, s1[NUMERIQUES], s1.est_bot, cv=cv, scoring=["recall", "f1"])
    n = sum(issubclass(x.category, ConvergenceWarning) for x in w)
    print(f"  {nom:22s} rappel {pct(r['test_recall'].mean())}   F1 {r['test_f1'].mean():.3f}   "
          f"avertissements ConvergenceWarning : {n} sur 5 plis")

titre("Normalisation au mauvais moment : StandardScaler ajusté sur tout s1 avant la validation croisée")
print("  (le scaler voit les plis de validation : une petite fuite) contre Pipeline (ajusté dans chaque pli)")
for nom, mod, cols in (("kNN, 3 variables", KNeighborsClassifier(5), trois),
                       ("logistique, 5 mesures", LogisticRegression(), NUMERIQUES)):
    Xfuite = StandardScaler().fit_transform(s1[cols])
    f_fuite = cross_val_score(mod, Xfuite, s1.est_bot, cv=cv, scoring="f1")
    f_pipe = cross_val_score(make_pipeline(StandardScaler(), mod), s1[cols], s1.est_bot, cv=cv, scoring="f1")
    print(f"  {nom:22s} scaler avant découpage F1 {f_fuite.mean():.4f}   Pipeline F1 {f_pipe.mean():.4f}   "
          f"écart {f_fuite.mean() - f_pipe.mean():+.4f}")

titre("Normalisation : k-means (k = 4) sur les mêmes 3 variables, semaine 1")
for nom, X in (("sans normalisation", s1[trois].values),
               ("avec StandardScaler", StandardScaler().fit_transform(s1[trois]))):
    lab = KMeans(4, n_init=10, random_state=0).fit_predict(X)
    t = pd.crosstab(lab, s1.profil)
    c = t["bot_rapide"].idxmax()
    print(f"  {nom:22s} groupe qui contient le plus de bots : {t.loc[c].sum()} sessions dont "
          f"{t.loc[c, 'bot_rapide']} bots rapides sur 120")

titre("Feature construite : regularite = intervalle_ecart_type_ms / intervalle_moyen_ms")
print("  médiane par profil       semaine 1   semaine 2")
for prof in ["bureau", "gros_cliqueur", "tactile", "bot_rapide", "bot_lent", "bot_furtif"]:
    v = [d[d.profil == prof].regularite.median() if (d.profil == prof).any() else float("nan")
         for d in (s1, s2)]
    print(f"  {prof:22s} {v[0]:9.2f}   {v[1]:9.2f}")

titre("Le gain : modèles entraînés sur la semaine 1, jugés sur la semaine 2")
for nom, cols in (("5 mesures brutes", NUMERIQUES), ("5 mesures + regularite", NUMERIQUES + ["regularite"])):
    for mnom, mod in (("arbre profondeur 3", DecisionTreeClassifier(max_depth=3, random_state=0)),
                      ("forêt", foret())):
        p = mod.fit(s1[cols], s1.est_bot).predict(s2[cols])
        scores(f"{mnom}, {nom}", s2.est_bot, p, largeur=42)
mod = DecisionTreeClassifier(max_depth=3, random_state=0).fit(s1[NUMERIQUES + ["regularite"]], s1.est_bot)
print("\n  arbre profondeur 3 avec regularite, semaine 2, par profil :")
par_profil(s2, mod.predict(s2[NUMERIQUES + ["regularite"]]))
from sklearn.tree import export_text
print("\n  l'arbre appris :")
print("\n".join("    " + l for l in export_text(mod, feature_names=NUMERIQUES + ["regularite"]).splitlines()))
