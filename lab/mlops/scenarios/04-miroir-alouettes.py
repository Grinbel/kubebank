"""Module 3, le miroir aux alouettes : 99 % d'exactitude, puis la semaine suivante."""
import numpy as np
from sklearn.compose import make_column_transformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import (GridSearchCV, StratifiedKFold, cross_validate,
                                     learning_curve, train_test_split, validation_curve)
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder
from sklearn.tree import DecisionTreeClassifier

from commun import NUMERIQUES, charge, matrice, par_profil, pct, scores, titre

s1, s2 = charge(1), charge(2)
TOUTES = NUMERIQUES + ["heure", "pays"]


def arbre(**reglages):
    """Arbre de décision sur toutes les colonnes (pays encodé en une colonne par pays)."""
    enc = make_column_transformer((OneHotEncoder(handle_unknown="ignore"), ["pays"]),
                                  remainder="passthrough")
    return make_pipeline(enc, DecisionTreeClassifier(random_state=0, **reglages))


titre("L'expérience : un arbre de décision sans limite, semaine 1, découpage 70/30")
X_tr, X_te, y_tr, y_te = train_test_split(s1[TOUTES], s1.est_bot, test_size=0.3,
                                          stratify=s1.est_bot, random_state=42)
complexe = arbre().fit(X_tr, y_tr)
print(f"  profondeur atteinte : {complexe[-1].get_depth()}, feuilles : {complexe[-1].get_n_leaves()}")
print(f"  exactitude sur l'apprentissage : {pct(complexe.score(X_tr, y_tr))}")
print(f"  exactitude sur le test         : {pct(complexe.score(X_te, y_te))}")

titre("Le choc : la semaine suivante (semaine 2)")
p2 = complexe.predict(s2[TOUTES])
print(f"  exactitude sur la semaine 2    : {pct((p2 == s2.est_bot).mean())}")
matrice(s2.est_bot, p2)
scores("arbre complexe, semaine 2", s2.est_bot, p2)

titre("Le mensonge de l'exactitude : un « modèle » qui répond toujours humain")
for nom, d in (("test semaine 1", X_te.assign(est_bot=y_te)), ("semaine 2", s2)):
    zero = np.zeros(len(d), dtype=int)
    scores(f"toujours humain, {nom}", d.est_bot, zero)

titre("Apprentissage par cœur : les erreurs d'étiquetage de la semaine 1")
fausses = s1.est_bot != s1.profil.str.startswith("bot_").astype(int)
idx_tr = X_tr.index[fausses.loc[X_tr.index]]
print(f"  la modération s'est trompée sur {fausses.sum()} sessions de la semaine 1, "
      f"dont {len(idx_tr)} dans l'apprentissage")
print(f"  l'arbre complexe reproduit l'erreur sur {int((complexe.predict(s1.loc[idx_tr, TOUTES]) == s1.loc[idx_tr, 'est_bot']).sum())} "
      f"d'entre elles : il les a apprises par cœur")

titre("Validation croisée à 5 plis sur la semaine 1 (mêmes réglages)")
cv = StratifiedKFold(5, shuffle=True, random_state=0)
r = cross_validate(arbre(), s1[TOUTES], s1.est_bot, cv=cv,
                   scoring=["accuracy", "precision", "recall", "f1"], return_train_score=True)
for k in ("accuracy", "precision", "recall", "f1"):
    print(f"  {k:10s} apprentissage {r['train_' + k].mean():.3f}   validation {r['test_' + k].mean():.3f} "
          f"(plis : {' '.join(f'{v:.2f}' for v in r['test_' + k])})")

titre("Courbe de validation : F1 selon la profondeur maximale de l'arbre (5 plis)")
prof = [1, 2, 3, 4, 5, 6, 8, 10, 15, None]
tr, va = validation_curve(arbre(), s1[TOUTES], s1.est_bot,
                          param_name="decisiontreeclassifier__max_depth",
                          param_range=prof, cv=cv, scoring="f1")
print("  profondeur   F1 apprentissage   F1 validation")
for p, a, b in zip(prof, tr.mean(1), va.mean(1)):
    print(f"  {str(p) if p else 'sans limite':11s}  {a:16.3f}   {b:13.3f}")

titre("Courbe d'apprentissage de l'arbre sans limite : F1 selon la taille du jeu (5 plis)")
tailles, tr, va = learning_curve(arbre(), s1[TOUTES], s1.est_bot, cv=cv, scoring="f1",
                                 train_sizes=[0.1, 0.25, 0.5, 0.75, 1.0])
for t, a, b in zip(tailles, tr.mean(1), va.mean(1)):
    print(f"  {t:5d} sessions   apprentissage {a:.3f}   validation {b:.3f}")

titre("La correction : régularisation choisie par validation croisée")
grille = GridSearchCV(arbre(class_weight="balanced"), cv=cv, scoring="f1",
                      param_grid={"decisiontreeclassifier__max_depth": [2, 3, 4, 5, 6],
                                  "decisiontreeclassifier__min_samples_leaf": [1, 5, 10, 20]})
grille.fit(s1[TOUTES], s1.est_bot)
best = {k.split("__")[1]: v for k, v in grille.best_params_.items()}
print(f"  meilleurs réglages : {best}, class_weight = balanced")
print(f"  F1 en validation croisée : {grille.best_score_:.3f} "
      f"(arbre sans limite : {r['test_f1'].mean():.3f})")
regul = grille.best_estimator_
p_reg = regul.predict(s2[TOUTES])
titre("Le modèle régularisé sur la semaine 2")
matrice(s2.est_bot, p_reg)
scores("arbre régularisé, semaine 2", s2.est_bot, p_reg)
par_profil(s2, p_reg)

titre("Et une forêt (200 arbres) pour comparaison, semaine 1 en validation croisée puis semaine 2")
foret = make_pipeline(make_column_transformer((OneHotEncoder(handle_unknown="ignore"), ["pays"]),
                                              remainder="passthrough"),
                      RandomForestClassifier(200, min_samples_leaf=3, class_weight="balanced",
                                             random_state=0, n_jobs=-1))
f = cross_validate(foret, s1[TOUTES], s1.est_bot, cv=cv, scoring="f1")["test_score"]
print(f"  F1 validation croisée semaine 1 : {f.mean():.3f}")
p_f = foret.fit(s1[TOUTES], s1.est_bot).predict(s2[TOUTES])
scores("forêt, semaine 2", s2.est_bot, p_f)

# --- Le seuil, choisi sur la validation croisée selon une règle écrite d'avance -------------
from sklearn.base import clone
from sklearn.model_selection import cross_val_predict

titre("Seuil de décision de l'arbre régularisé, choisi sur la validation croisée (5 plis)")
print("  règle écrite d'avance : le rappel le plus haut possible avec au plus 1 % des humains bloqués")
proba_cv = cross_val_predict(clone(regul), s1[TOUTES], s1.est_bot, cv=cv, method="predict_proba")[:, 1]
y = s1.est_bot.to_numpy()
print("  seuil    rappel   humains bloqués   précision")
candidats = []
for t in sorted(set(np.round(proba_cv, 4)) | {0.5}):
    p = proba_cv >= t
    rap = (p & (y == 1)).sum() / (y == 1).sum()
    fpr = (p & (y == 0)).sum() / (y == 0).sum()
    prec = (p & (y == 1)).sum() / max(p.sum(), 1)
    candidats.append((t, rap, fpr, prec, int((p & (y == 0)).sum())))
for t, rap, fpr, prec, nfp in candidats:
    if t > 0:
        print(f"  {t:6.4f}  {pct(rap)}   {nfp:4d} ({pct(fpr).strip()})   {pct(prec)}")
ok = [c for c in candidats if c[2] <= 0.01]
t_star, rap, fpr, prec, nfp = max(ok, key=lambda c: (c[1], c[0]))
print(f"  seuil retenu : {t_star:.4f} (rappel {pct(rap).strip()}, {nfp} humains bloqués = "
      f"{pct(fpr).strip()}, précision {pct(prec).strip()} en validation croisée)")
p2 = (regul.predict_proba(s2[TOUTES])[:, 1] >= t_star).astype(int)
print(f"  appliqué à la semaine 2 :")
scores(f"arbre régularisé, seuil {t_star:.4f}", s2.est_bot, p2)
