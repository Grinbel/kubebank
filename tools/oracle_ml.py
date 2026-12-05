#!/usr/bin/env python3
"""Oracle ML de sysbank : le moteur du Labo ML face à scikit-learn et SciPy.

Le moteur (theme/sim/ml/engine.js) tourne sous node sur l'hôte : le harnais
tests/mlsim/oracle-harness.js décrit chaque calcul de façon neutre (genre, paramètres, lignes
désignées par leur rang dans « botgen ») et note ce que le moteur en dit. Le conteneur du
labo (lab/mlops/x.sh : scikit-learn 1.9.1, NumPy 2.5.5, SciPy 1.18.1, réseau coupé, --rm)
rejoue chaque calcul avec les vraies bibliothèques, sans le moteur. L'hôte compare, avec la
tolérance propre à chaque sonde (ENGINE.md, « Tolérances de l'oracle »), et recalcule l'issue
de chaque objectif d'exercice avec les chiffres de scikit-learn : elle doit être celle du
moteur.

Trois sources de cas : les briques (un cas par algorithme), les chiffres du registre
qu'affichent les scènes, et les exercices (tests/mlsim/exemples.js et, s'ils existent, les
modules content/mlops/labo/*.yml). Un exercice de type ordre ou deploiement n'a rien à
rejouer (le déploiement repose sur la table relevée par les scénarios 07 et 08) ; il est
compté comme « non rejouable ».

Le résultat va dans verification/oracle-mlops.json ; tests/mlsim/oracle.test.js le relit
sans conteneur, recalcule les valeurs du moteur et vérifie qu'elles n'ont pas bougé.

Usage, depuis la racine du dépôt (Docker et l'image du labo présents) :

    python3 tools/oracle_ml.py [--travail DOSSIER]

Chaque lancement écrit ses fichiers intermédiaires (modules.json, cas.json, reel.json) dans
son propre dossier : par défaut un dossier neuf .cache/oracle-ml/run-XXXXXXXX, créé par
tempfile.mkdtemp et effacé à la fin ; avec --travail, le dossier donné (gardé, il doit être
dans le dépôt, car le conteneur ne voit que lui). Deux lancements simultanés ne partagent
donc aucun fichier intermédiaire ; le résultat final est écrit dans un fichier temporaire
puis renommé (os.replace), si bien que le dernier lancement terminé l'emporte sans fichier
coupé.

Mode interne, lancé par le précédent dans le conteneur :

    python3 tools/oracle_ml.py --dans-conteneur CAS.json REEL.json
"""
import datetime
import glob
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HARNESS = os.path.join('tests', 'mlsim', 'oracle-harness.js')
TRAVAIL = os.path.join('.cache', 'oracle-ml')
OUT = os.path.join('verification', 'oracle-mlops.json')
NODE = os.environ.get('NODE') or 'node'

# Tolérances par genre de calcul et par sonde (ENGINE.md les justifie une à une). Une sonde
# absente de la table se compare à l'identique.
TOL_EXACT = 0.0
TOLERANCES = {
    'scaler': {'*': 1e-12},
    'metriques': {'auc': 1e-12, 'ap': 1e-12, '*': 1e-15},
    'modele': {'proba': 1e-12, 'importances': 1e-12},
    # Régression logistique : le moteur rend l'optimum exact, scikit-learn (lbfgs, tol 1e-10)
    # s'arrête à quelques 1e-7 de lui sur les coefficients ; les probabilités suivent.
    'modele-logistique': {'coefficients': 1e-4, 'intercept': 1e-4, 'proba': 1e-6},
    'vc': {'*': 1e-12},
    'kmeans': {'inertie': 1e-9, 'centres': 1e-9},
    'ks': {'statistique': 1e-12, 'p': 'rel:1e-9'},
    'psi': {'psi': 1e-12},
    'calcul': {'valeur': 1e-12},
    'courbes': {'*': 1e-12},
    'scene-courbe': {'entrainement': 1e-12, 'validation': 1e-12},
}
# Sondes du moteur que l'oracle ne compare pas (information seulement).
IGNOREES = {'modele': {'decision'}}
FRONTIERE = 1e-3   # logistique : prédictions comparées hors de |décision| < FRONTIERE


# --------------------------------------------------------------------------------------------
# Côté conteneur : rejouer les calculs avec scikit-learn et SciPy
# --------------------------------------------------------------------------------------------
def rejouer(fichier_cas, fichier_reel):
    import numpy as np
    import pandas as pd
    import scipy
    import sklearn
    from scipy.stats import ks_2samp
    from sklearn.cluster import DBSCAN, KMeans
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import (accuracy_score, average_precision_score, confusion_matrix,
                                 f1_score, precision_score, recall_score, roc_auc_score)
    from sklearn.model_selection import KFold, StratifiedKFold, train_test_split
    from sklearn.neighbors import KNeighborsClassifier
    from sklearn.preprocessing import MinMaxScaler, StandardScaler
    from sklearn.tree import DecisionTreeClassifier

    def charge(n):
        with open(os.path.join('content', 'mlops', 'donnees', f'semaine{n}.json'), encoding='utf-8') as f:
            brut = json.load(f)
        return pd.DataFrame(brut['lignes'], columns=brut['colonnes'])

    sys.path.insert(0, os.path.join('lab', 'mlops', 'scenarios'))
    from commun import ajoute_regularite   # la formule et l'arrondi du labo, tels quels
    bot = ajoute_regularite(pd.concat([charge(1), charge(2)], ignore_index=True))
    bot['jour'] = bot['debut'].str[8:10].astype(int)
    y_tout = bot['est_bot'].to_numpy().astype(int)

    def construire(rangs, colonnes, transformations, encodeurs=None):
        """Même ordre que le moteur : chaque colonne transformée reçoit son bloc à sa place."""
        transformations = transformations or []
        d = bot.iloc[rangs]
        par_col = {t['colonne']: k for k, t in enumerate(transformations) if t.get('colonne') and t['type'] != 'ratio'}
        enc = dict(encodeurs or {})
        blocs, faits = [], set()

        def bloc(t, k):
            if t['type'] == 'one-hot':
                v = d[t['colonne']].to_numpy()
                cats = enc.get(k) or sorted(set(v))
                enc[k] = cats
                inconnues = sorted(set(v) - set(cats))
                if inconnues and t.get('inconnues') != 'ignorer':
                    raise ValueError('catégorie inconnue')
                for c in cats:
                    blocs.append((v == c).astype(float))
            elif t['type'] == 'entier':
                v = d[t['colonne']].to_numpy()
                cats = enc.get(k) or sorted(set(v))
                enc[k] = cats
                idx = {c: i for i, c in enumerate(cats)}
                blocs.append(np.array([idx.get(x, -1) for x in v], dtype=float))
            elif t['type'] == 'cyclique':
                h = d[t['colonne']].to_numpy().astype(float)
                per = t.get('periode', 24)
                blocs.append(np.sin(2 * np.pi * h / per))
                blocs.append(np.cos(2 * np.pi * h / per))
            elif t['type'] == 'ratio':
                a, b = d[t['a']].to_numpy().astype(float), d[t['b']].to_numpy().astype(float)
                blocs.append(np.where(b == 0, 0, np.round(a / np.where(b == 0, 1, b), t.get('decimales', 3))))
            else:
                raise ValueError('transformation inconnue ' + t['type'])
            faits.add(k)

        for c in colonnes:
            if c in par_col:
                if par_col[c] not in faits:
                    bloc(transformations[par_col[c]], par_col[c])
                continue
            blocs.append(d[c].to_numpy().astype(float))
        for k, t in enumerate(transformations):
            if k not in faits:
                bloc(t, k)
        return np.column_stack(blocs), enc

    def preparer(prep, Xt, autres=()):
        etapes = [p if isinstance(p, str) else p.get('type') for p in (prep or [])]
        for e in etapes:
            if e in (None, 'aucune'):
                continue
            s = {'standard': StandardScaler, 'minmax': MinMaxScaler}[e]().fit(Xt)
            Xt = s.transform(Xt)
            autres = tuple(s.transform(a) for a in autres)
        return Xt, autres

    def estimateur(m):
        t = m['type']
        rs = m.get('random_state', 0)
        if t == 'arbre':
            return DecisionTreeClassifier(max_depth=m.get('max_depth'), min_samples_leaf=m.get('min_samples_leaf') or 1,
                                          min_samples_split=m.get('min_samples_split') or 2,
                                          class_weight=m.get('class_weight'), random_state=rs)
        if t == 'foret':
            return RandomForestClassifier(n_estimators=m.get('n_estimators', 100), max_depth=m.get('max_depth'),
                                          min_samples_leaf=m.get('min_samples_leaf') or 1,
                                          max_features=m.get('max_features', 'sqrt'),
                                          class_weight=m.get('class_weight'), random_state=rs, n_jobs=1)
        if t == 'logistique':
            # Optimum serré : le moteur rend l'optimum exact (ENGINE.md, régression logistique).
            return LogisticRegression(C=m.get('C', 1.0), class_weight=m.get('class_weight'), tol=1e-10, max_iter=100000)
        if t == 'knn':
            return KNeighborsClassifier(n_neighbors=m.get('k') or m.get('n_neighbors') or 5)
        raise ValueError('modèle inconnu ' + t)

    def scores(y, p):
        return {
            'f1': float(f1_score(y, p, zero_division=0)), 'accuracy': float(accuracy_score(y, p)),
            'precision': float(precision_score(y, p, zero_division=0)), 'rappel': float(recall_score(y, p, zero_division=0)),
        }

    def matrice_clustering(c):
        X, _ = construire(c['rangs'], c['colonnes'], [])
        if c.get('normalisation') and c['normalisation'] != 'aucune':
            X, _ = preparer([c['normalisation']], X)
        return X

    def plis(y, k, graine, stratifie):
        cv = StratifiedKFold(k, shuffle=True, random_state=graine) if stratifie else KFold(k, shuffle=True, random_state=graine)
        f = np.zeros(len(y), dtype=int)
        for i, (_, te) in enumerate(cv.split(np.zeros(len(y)), y)):
            f[te] = i
        return f, cv

    def lire_nombre(v):
        return v

    def calcul_attendu(ch):
        e, q = ch.get('entree') or {}, ch['question']
        if q in ('metrique', 'case-matrice'):
            if 'matrice' in e:
                m = e['matrice']
                if isinstance(m, list):
                    (vn, fp), (fn, vp) = m
                else:
                    vp, fp, fn, vn = m['vp'], m['fp'], m['fn'], m['vn']
            else:
                (vn, fp), (fn, vp) = confusion_matrix(e['verite'], e['predictions'], labels=[0, 1]).tolist()
            if q == 'case-matrice':
                return {'vp': vp, 'fp': fp, 'fn': fn, 'vn': vn}[e['case']]
            y = [1] * (vp + fn) + [0] * (fp + vn)
            p = [1] * vp + [0] * fn + [1] * fp + [0] * vn
            nom = e['nom']
            if nom == 'accuracy':
                return float(accuracy_score(y, p))
            if nom in ('precision', 'rappel', 'f1'):
                if nom == 'precision' and vp + fp == 0:
                    return 'indefinie'
                if nom == 'rappel' and vp + fn == 0:
                    return 'indefinie'
                return float({'precision': precision_score, 'rappel': recall_score, 'f1': f1_score}[nom](y, p, zero_division=0))
            naif = [0] * len(y)
            if nom == 'accuracy-naif':
                return float(accuracy_score(y, naif))
            if nom == 'rappel-naif':
                return float(recall_score(y, naif, zero_division=0))
            if nom == 'precision-naif':
                return 'indefinie'
        if q in ('somme-ponderee', 'sigmoide'):
            s = (e.get('intercept') or 0) + sum(e['coefficients'][c] * e['session'][c] for c in e['coefficients'])
            return float(scipy.special.expit(s)) if q == 'sigmoide' else float(s)
        if q == 'distance':
            a = np.array([e['a'][c] for c in e['a']], dtype=float)
            b = np.array([e['b'][c] for c in e['a']], dtype=float)
            if e.get('standardise'):
                mu = np.array([e['moyennes'][c] for c in e['a']])
                sd = np.array([e['ecarts_types'][c] for c in e['a']])
                a, b = (a - mu) / sd, (b - mu) / sd
            return float(np.sqrt(np.sum((a - b) ** 2)))
        if q == 'standardiser':
            return (e['valeur'] - e['moyenne']) / e['ecart_type']
        if q == 'minmax':
            return (e['valeur'] - e['min']) / (e['max'] - e['min'])
        if q == 'psi':
            r = np.clip(np.array(e['parts_reference'], dtype=float), 1e-4, None)
            a = np.clip(np.array(e['parts_courantes'], dtype=float), 1e-4, None)
            return float(np.sum((a - r) * np.log(a / r)))
        if q == 'ks':
            return float(ks_2samp(e['a'], e['b']).statistic)
        raise ValueError('question ' + q)

    def psi_scenario(reference, actuel, n=10):
        # Copie de lab/mlops/scenarios/06-derive.py, psi().
        bornes = np.quantile(reference, np.linspace(0, 1, n + 1))
        bornes[0], bornes[-1] = -np.inf, np.inf
        r = np.histogram(reference, bornes)[0] / len(reference)
        a = np.histogram(actuel, bornes)[0] / len(actuel)
        r, a = np.clip(r, 1e-4, None), np.clip(a, 1e-4, None)
        return float(np.sum((a - r) * np.log(a / r)))

    def format_js(x):
        # Même écriture qu'un nombre JavaScript converti en chaîne (0.5, 0.25, 1).
        return str(int(x)) if float(x).is_integer() else repr(float(x))

    def un(c):
        g = c['genre']
        if g == 'fuites':
            # Même règle que l'analyse de fuites du moteur (ENGINE.md §4) : identifiant entier
            # distinct par session, colonne indisponible, ou meilleure coupure unique (moins
            # d'erreurs, premier seuil, « > » avant « <= ») dont le F1 atteint le seuil.
            ret = list(c['colonnes'])
            for t in c['transformations']:
                for k in ('colonne', 'a', 'b'):
                    if t.get(k) and t[k] not in ret:
                        ret.append(t[k])
            rg = c['rangs']
            y = y_tout[rg]
            out = []
            for col in ret:
                if col not in bot.columns:
                    continue
                v = bot[col].iloc[rg].to_numpy()
                groupe = 'retenues' if col in c['base'] else 'ajoutees'
                num = all(isinstance(x, (int, float, np.integer, np.floating)) and not isinstance(x, bool) for x in v[:1])
                if num and all(float(x).is_integer() for x in v) and len(set(v.tolist())) == len(v) and len(v) > 20:
                    out.append(['fuite-identifiant', col, groupe])
                    continue
                if col in c['indisponibles']:
                    out.append(['fuite-cible', col, groupe])
                    continue
                if num:
                    x = v.astype(float)
                    ordre = np.argsort(x, kind='stable')
                    xs, ys = x[ordre], y[ordre]
                    nb, n = int(y.sum()), len(y)
                    best = None
                    p_, bb, hb = 0, 0, 0
                    for sv in np.unique(x):
                        while p_ < n and xs[p_] <= sv:
                            if ys[p_]:
                                bb += 1
                            else:
                                hb += 1
                            p_ += 1
                        err_sup = (n - nb - hb) + bb
                        err_inf = hb + (nb - bb)
                        if best is None or err_sup < best[0]:
                            best = (err_sup, sv, '>')
                        if err_inf < best[0]:
                            best = (err_inf, sv, '<=')
                    pred = (x > best[1]) if best[2] == '>' else (x <= best[1])
                    if f1_score(y, pred.astype(int), zero_division=0) >= c['fuite_f1']:
                        out.append(['fuite-cible', col, groupe])
            return {'fuites': out}
        if g == 'colonne':
            v = bot[c['colonne']].to_numpy()
            return {'valeurs': [x.item() if hasattr(x, 'item') else x for x in v]}
        if g == 'scaler':
            X, _ = construire(c['rangs'], c['colonnes'], [])
            if c['type'] == 'standard':
                s = StandardScaler().fit(X)
                return {'moyenne': s.mean_.tolist(), 'echelle': s.scale_.tolist(), 'premieres': s.transform(X)[:5].tolist()}
            s = MinMaxScaler().fit(X)
            return {'min': s.data_min_.tolist(), 'etendue': s.data_range_.tolist(), 'premieres': s.transform(X)[:5].tolist()}
        if g == 'split':
            idx = np.arange(len(c['rangs']))
            y = y_tout[c['rangs']]
            tr, te = train_test_split(idx, test_size=c['part'], random_state=c['graine'],
                                      stratify=None if c.get('stratifie') is False else y)
            return {'entrainement': tr.tolist(), 'test': te.tolist()}
        if g == 'plis':
            y = y_tout[c['rangs']]
            if c.get('ordre') == 'debut':
                # Protocole temporel : KFold sans mélange sur les sessions triées par début.
                ordre = np.argsort(bot['debut'].to_numpy()[c['rangs']], kind='stable')
                f = np.zeros(len(y), dtype=int)
                for i, (_, te) in enumerate(KFold(c['k'], shuffle=False).split(ordre)):
                    f[ordre[te]] = i
            else:
                f, _ = plis(y, c['k'], c['graine'], c.get('stratifie') is not False)
            return {'plis': f.tolist(), 'bots_par_pli': [int(y[f == i].sum()) for i in range(c['k'])]}
        if g == 'metriques':
            y = y_tout[c['rangs']]
            s = bot[c['score']].to_numpy()[c['rangs']]
            p = (s > c['seuil']) if c['sens'] == '>' else (s <= c['seuil'])
            p = p.astype(int)
            (vn, fp), (fn, vp) = confusion_matrix(y, p, labels=[0, 1]).tolist()
            out = {'vp': vp, 'fp': fp, 'fn': fn, 'vn': vn}
            out.update(scores(y, p))
            out['auc'] = float(roc_auc_score(y, s))
            out['ap'] = float(average_precision_score(y, s))
            return out
        if g == 'regles':
            d = bot.iloc[c['rangs']]
            ops = {'>': np.greater, '>=': np.greater_equal, '<': np.less, '<=': np.less_equal}
            tests = [ops[r['sens']](d[r['colonne']].to_numpy(), r['seuil']) for r in c['regles']]
            if not tests:
                p = np.zeros(len(d), dtype=int)
            elif c.get('connecteur') == 'ou':
                p = np.logical_or.reduce(tests).astype(int)
            else:
                p = np.logical_and.reduce(tests).astype(int)
            (vn, fp), (fn, vp) = confusion_matrix(y_tout[c['rangs']], p, labels=[0, 1]).tolist()
            return {'vp': vp, 'fp': fp, 'fn': fn, 'vn': vn}
        if g == 'modele':
            Xt, enc = construire(c['entrainement'], c['colonnes'], c.get('transformations'))
            Xj, _ = construire(c['juge'], c['colonnes'], c.get('transformations'), enc)
            Xt, (Xj,) = preparer(c.get('preparation'), Xt, (Xj,))
            m = estimateur(c['modele']).fit(Xt, y_tout[c['entrainement']])
            out = {'proba': m.predict_proba(Xj)[:, 1].tolist(), 'predictions': m.predict(Xj).tolist()}
            t = c['modele']['type']
            if t == 'arbre':
                out.update({'profondeur': int(m.get_depth()), 'feuilles': int(m.get_n_leaves()), 'noeuds': int(m.tree_.node_count),
                            'importances': m.feature_importances_.tolist()})
            if t == 'foret':
                out['importances'] = m.feature_importances_.tolist()
            if t == 'logistique':
                out.update({'coefficients': m.coef_[0].tolist(), 'intercept': float(m.intercept_[0]),
                            'decision': m.decision_function(Xj).tolist()})
            return out
        if g == 'vc':
            X, _ = construire(c['rangs'], c['colonnes'], c.get('transformations'))
            y = y_tout[c['rangs']]
            _, cv = plis(y, c['k'], c['graine'], c.get('stratifie') is not False)
            tout = c.get('fit_preparation') == 'tout'
            Xall = preparer(c.get('preparation'), X)[0] if tout else X
            out = {k: [] for k in ('f1', 'accuracy', 'precision', 'rappel', 'f1_entrainement', 'accuracy_entrainement', 'precision_entrainement', 'rappel_entrainement')}
            for tr, te in cv.split(X, y):
                if tout:
                    Xtr, Xte = Xall[tr], Xall[te]
                else:
                    Xtr, (Xte,) = preparer(c.get('preparation'), X[tr], (X[te],))
                m = estimateur(c['modele']).fit(Xtr, y[tr])
                s = c.get('seuil')
                # Seuil de décision de l'exercice : bot si proba > seuil (strict), sinon predict.
                pred = (lambda Z: m.predict(Z)) if s is None else (lambda Z: (m.predict_proba(Z)[:, 1] > s).astype(int))
                sv, st = scores(y[te], pred(Xte)), scores(y[tr], pred(Xtr))
                for k in ('f1', 'accuracy', 'precision', 'rappel'):
                    out[k].append(sv[k])
                    out[k + '_entrainement'].append(st[k])
            return out
        if g == 'kmeans':
            X = matrice_clustering(c)
            init = np.array(c['init_centres']) if c.get('init_centres') else X[c['init']]
            km = KMeans(n_clusters=len(init), init=init, n_init=1, algorithm='lloyd').fit(X)
            return {'labels': km.labels_.tolist(), 'centres': km.cluster_centers_.tolist(), 'inertie': float(km.inertia_), 'iterations': int(km.n_iter_)}
        if g == 'dbscan':
            return {'labels': DBSCAN(eps=c['eps'], min_samples=c['min_samples']).fit(matrice_clustering(c)).labels_.tolist()}
        if g == 'ks':
            v = bot[c['colonne']].to_numpy()
            k = ks_2samp(v[c['a']], v[c['b']])
            return {'statistique': float(k.statistic), 'p': float(k.pvalue)}
        if g == 'psi':
            v = bot[c['colonne']].to_numpy()
            return {'psi': psi_scenario(v[c['a']], v[c['b']], c.get('tranches') or 10)}
        if g == 'calcul':
            return {'valeur': calcul_attendu(c['champ'])}
        if g in ('seuil', 'courbes'):
            Xt, _ = construire(c['entrainement'], c['colonnes'], [])
            Xj, _ = construire(c['juge'], c['colonnes'], [])
            m = estimateur(c['modele']).fit(Xt, y_tout[c['entrainement']])
            pr, yj = m.predict_proba(Xj)[:, 1], y_tout[c['juge']]
            if g == 'seuil':
                out = {'egal_au_seuil': int(sum(int(np.isin(q, c['seuils'])) for q in pr)), 'defaut': m.predict(Xj).tolist()}
                for s in c['seuils']:
                    (vn, fp), (fn, vp) = confusion_matrix(yj, (pr > s).astype(int), labels=[0, 1]).tolist()
                    out['s' + format_js(s)] = [vp, fp, fn, vn]
                # La convention stricte est celle de predict : vérifié ici, au seuil 0,5.
                if not np.array_equal(m.predict(Xj), (pr > 0.5).astype(int)):
                    raise ValueError('predict ne suit pas proba > 0,5')
                return out
            from sklearn.metrics import precision_recall_curve, roc_curve
            p, r, t = precision_recall_curve(yj, pr)
            fpr, tpr, tr = roc_curve(yj, pr)
            return {'pr_precision': p.tolist(), 'pr_rappel': r.tolist(), 'pr_seuils': t.tolist(), 'roc_fpr': fpr.tolist(),
                    'roc_tpr': tpr.tolist(), 'roc_seuils': tr[1:].tolist(), 'ap': float(average_precision_score(yj, pr)),
                    'auc': float(roc_auc_score(yj, pr))}
        if g == 'scene-courbe':
            from sklearn.model_selection import learning_curve, validation_curve
            X, _ = construire(c['rangs'], c['colonnes'], [])
            y = y_tout[c['rangs']]
            cv = StratifiedKFold(5, shuffle=True, random_state=0)
            if c['mesure'] == 'validation':
                tr_s, va_s = validation_curve(estimateur(c['modele']), X, y, param_name=c['param'], param_range=c['valeurs'], cv=cv, scoring='f1')
                return {'entrainement': tr_s.mean(axis=1).tolist(), 'validation': va_s.mean(axis=1).tolist(), 'tailles': [None] * len(c['valeurs'])}
            n, tr_s, va_s = learning_curve(estimateur(c['modele']), X, y, train_sizes=c['tailles'], cv=cv, scoring='f1', shuffle=False)
            return {'entrainement': tr_s.mean(axis=1).tolist(), 'validation': va_s.mean(axis=1).tolist(), 'tailles': n.tolist()}
        raise ValueError('genre inconnu ' + g)

    with open(fichier_cas, encoding='utf-8') as f:
        donnees = json.load(f)
    reel, erreurs = {}, {}
    for cas in donnees['cas']:
        reel[cas['id']] = {}
        for c in cas['calculs']:
            try:
                reel[cas['id']][c['id']] = un(c)
            except Exception as e:  # noqa: BLE001 — chaque erreur est rapportée, pas avalée
                erreurs[cas['id'] + '/' + c['id']] = f'{type(e).__name__}: {e}'
    env = {'python': sys.version.split()[0], 'scikit-learn': sklearn.__version__, 'numpy': np.__version__,
           'scipy': scipy.__version__, 'pandas': pd.__version__}
    with open(fichier_reel, 'w', encoding='utf-8') as f:
        json.dump({'environnement': env, 'reel': reel, 'erreurs': erreurs}, f)


# --------------------------------------------------------------------------------------------
# Côté hôte : comparer, recalculer les objectifs, écrire le résumé
# --------------------------------------------------------------------------------------------
def ecart(a, b):
    """Plus grand écart absolu entre deux valeurs de même forme ; None si la forme diffère."""
    if isinstance(a, bool) or isinstance(b, bool):
        return 0.0 if a == b else math.inf
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        if math.isnan(a) and math.isnan(b):
            return 0.0
        return abs(a - b)
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return None
        m = 0.0
        for x, y in zip(a, b):
            e = ecart(x, y)
            if e is None:
                return None
            m = max(m, e)
        return m
    return 0.0 if a == b else math.inf


def comparer(genre, cle, moteur, reel, calcul):
    if genre == 'modele' and calcul['modele']['type'] == 'logistique' and cle in TOLERANCES['modele-logistique']:
        genre = 'modele-logistique'
    tol = TOLERANCES.get(genre, {}).get(cle, TOLERANCES.get(genre, {}).get('*', TOL_EXACT))
    if genre == 'modele' and cle == 'predictions' and calcul['modele']['type'] == 'logistique':
        dec = reel_decisions = calcul.get('_decision')
        ecarts = [i for i, (a, b) in enumerate(zip(moteur, reel)) if a != b and abs(dec[i]) >= FRONTIERE]
        pres = sum(1 for d in reel_decisions if abs(d) < FRONTIERE)
        return {'sonde': cle, 'verdict': 'identique' if not ecarts and len(moteur) == len(reel) else 'divergent',
                'tolerance': f'identiques hors |décision| < {FRONTIERE}', 'pres_frontiere': pres,
                'ecart': len(ecarts)}
    if isinstance(tol, str) and tol.startswith('rel:'):
        r = float(tol[4:])
        e = abs(moteur - reel) / max(abs(reel), 1e-300)
        return {'sonde': cle, 'verdict': 'identique' if e <= r else 'divergent', 'tolerance': tol, 'ecart': e}
    e = ecart(moteur, reel)
    ok = e is not None and e <= tol
    return {'sonde': cle, 'verdict': 'identique' if ok else 'divergent', 'tolerance': tol, 'ecart': e if e is not None else 'forme différente'}


def aplatir(v):
    if isinstance(v, list):
        out = []
        for x in v:
            out.extend(aplatir(x))
        return out
    return [v]


def resume_valeur(v):
    """Résumé compact d'une valeur de scikit-learn, que tests/mlsim/oracle.test.js compare au
    moteur sans conteneur : la valeur elle-même pour un scalaire ; pour une liste, sa longueur
    et, si elle est entière, deux sommes exactes (simple et pondérée par le rang) ; sinon la
    somme et la somme des carrés."""
    if not isinstance(v, list):
        return {'valeur': v}
    a = aplatir(v)
    if any(x is None or isinstance(x, str) for x in a):
        return {'valeur': v}
    if all(isinstance(x, (int, bool)) and not isinstance(x, float) for x in a):
        return {'n': len(a), 'entiers': True, 'somme': sum(int(x) for x in a), 'ponderee': sum((i + 1) * (int(x) + 2) for i, x in enumerate(a))}
    return {'n': len(a), 'entiers': False, 'somme': sum(a), 'carres': sum(x * x for x in a)}


def lire_nombre(v):
    if isinstance(v, (int, float)):
        return float(v)
    if v is None:
        return None
    s = str(v).strip().lower().replace(' ', '').replace(' ', '').replace(' ', '')
    if s == '':
        return None
    if s in ('indéfinie', 'indefinie', 'indéfini', 'indefini', 'nan'):
        return 'indefinie'
    pct = s.endswith('%')
    s = s.replace('%', '').replace(',', '.')
    try:
        x = float(s)
    except ValueError:
        return math.nan
    return x / 100 if pct else x


def issue_objectif(o, r):
    """Issue d'un objectif d'exercice recalculée avec les chiffres de l'oracle."""
    t, p = o['type'], o['params']
    if t == 'colonnes-max':
        ret = list(p['colonnes'])
        for tr in p['transformations']:
            for k in ('colonne', 'a', 'b'):
                if tr.get(k) and tr[k] not in ret:
                    ret.append(tr[k])
        return len(ret) <= p['n']
    if t == 'sans-fuite':
        return len(r[o['calcul']]['fuites']) == 0
    if t == 'prediction':
        m = r[o['calcul']]
        if 'vp' in m:
            vp, fp, fn, vn = m['vp'], m['fp'], m['fn'], m['vn']
        else:
            y = p['etiquettes']
            s = p.get('seuil')
            pred = m['predictions'] if s is None else [1 if q > s else 0 for q in m['proba']]
            vp = sum(1 for a, b in zip(y, pred) if a == 1 and b == 1)
            fp = sum(1 for a, b in zip(y, pred) if a == 0 and b == 1)
            fn = sum(1 for a, b in zip(y, pred) if a == 1 and b == 0)
            vn = len(y) - vp - fp - fn
        prec = vp / (vp + fp) if vp + fp else 0.0
        rap = vp / (vp + fn) if vp + fn else 0.0
        n = vp + fp + fn + vn
        val = {'bots_attrapes': vp, 'vp': vp, 'humains_bloques': fp, 'fp': fp, 'fn': fn, 'vn': vn, 'bots': vp + fn, 'humains': fp + vn,
               'erreurs': fp + fn, 'part_attrapes': rap, 'part_bloques': fp / (fp + vn) if fp + vn else 0.0, 'precision': prec, 'rappel': rap,
               'f1': 2 * vp / (2 * vp + fp + fn) if 2 * vp + fp + fn else 0.0, 'accuracy': (vp + vn) / n if n else float('nan')}[p['cle']]
        if p.get('choix'):
            choisi = next((ch['id'] for ch in p['choix'] if ch['min'] <= val <= ch['max']), None)
            return choisi is not None and str(p['reponse']).strip().lower() == str(choisi).lower()
        x = lire_nombre(p['reponse'])
        return x is not None and not (isinstance(x, float) and math.isnan(x)) and abs(x - val) <= p['tolerance'] + 1e-12
    if t in ('test-min', 'score-test', 'tient-sur'):
        m = r[o['calcul']]
        y = p['etiquettes']   # étiquettes des sessions jugées (données, pas un calcul)
        s = p.get('seuil')
        pred = m['predictions'] if s is None else [1 if q > s else 0 for q in m['proba']]
        vp = sum(1 for a, b in zip(y, pred) if a == 1 and b == 1)
        fp = sum(1 for a, b in zip(y, pred) if a == 0 and b == 1)
        fn = sum(1 for a, b in zip(y, pred) if a == 1 and b == 0)
        vn = len(y) - vp - fp - fn
        prec = vp / (vp + fp) if vp + fp else 0.0
        rap = vp / (vp + fn) if vp + fn else 0.0
        val = {'f1': 2 * prec * rap / (prec + rap) if prec + rap else 0.0, 'precision': prec, 'rappel': rap, 'recall': rap,
               'accuracy': (vp + vn) / len(y), 'exactitude': (vp + vn) / len(y)}[p.get('metrique', 'f1')]
        return val >= p['valeur']
    if t in ('attrape-min', 'bloque-max', 'erreurs-max', 'precision-min', 'rappel-min', 'f1-min'):
        m = r[o['calcul']]
        if 'cle' in o:
            m = dict(zip(('vp', 'fp', 'fn', 'vn'), m[o['cle']]))
        vp, fp, fn, vn = m['vp'], m['fp'], m['fn'], m['vn']
        if t == 'attrape-min':
            return vp / (vp + fn) >= p['part'] if vp + fn else False
        if t == 'bloque-max':
            return fp / (fp + vn) <= p['part'] if fp + vn else True
        if t == 'erreurs-max':
            return fp + fn <= p['n']
        prec = vp / (vp + fp) if vp + fp else 0.0
        rap = vp / (vp + fn) if vp + fn else 0.0
        if t == 'precision-min':
            return prec >= p['valeur']
        if t == 'rappel-min':
            return rap >= p['valeur']
        return (2 * prec * rap / (prec + rap) if prec + rap else 0.0) >= p['valeur']
    if t in ('vc-min', 'score-min', 'ecart-max'):
        m = r[o['calcul']]
        k = {'rappel': 'rappel', 'recall': 'rappel', 'precision': 'precision', 'accuracy': 'accuracy', 'exactitude': 'accuracy'}.get(p.get('metrique', 'f1'), 'f1')
        val = sum(m[k]) / len(m[k])
        if t == 'ecart-max':
            return sum(m[k + '_entrainement']) / len(m[k]) - val <= p['valeur']
        return val >= p['valeur']
    if t in ('isole-profil', 'bruit-max'):
        m = r[o['calcul']]
        labels, profils = m['labels'], o['_profils']
        if t == 'bruit-max':
            return sum(1 for l in labels if l == -1) / len(labels) <= p['part']
        cible = [x == p['profil'] for x in profils]
        n = sum(cible)
        groupes = {}
        for l, c in zip(labels, cible):
            if l < 0:
                continue
            g = groupes.setdefault(l, [0, 0])
            g[0] += 1
            g[1] += c
        best = (0.0, 0.0)
        for l in sorted(groupes):
            g = groupes[l]
            cov = g[1] / n if n else 0.0
            pur = g[1] / g[0]
            if cov > best[0] or (cov == best[0] and pur > best[1]):
                best = (cov, pur)
        return best[0] >= p['couverture_min'] and best[1] >= p['purete_min']
    if t == 'etiquette-pure':
        labels, hum = r[o['calcul']]['labels'], p['humains']
        pire = 0.0
        for g in p['groupes']:
            mb = [h for l, h in zip(labels, hum) if l == g]
            pire = max(pire, sum(mb) / len(mb) if mb else 0.0)
        return pire <= p['part_max']
    if t == 'plis-avec-bots':
        return all(b > 0 for b in r[o['calcul']]['bots_par_pli'])
    if t == 'champ':
        att = r[o['calcul']]['valeur']
        x = lire_nombre(p['reponse'])
        if x is None:
            return False
        if att == 'indefinie' or x == 'indefinie':
            return att == x
        if isinstance(x, float) and math.isnan(x):
            return False
        return abs(x - att) <= p['tolerance'] + 1e-12
    if t in ('alerte-en', 'silence-en'):
        sonne = any(r[c][rg['statistique']] > rg['seuil'] for rg in p['regles'] for c in rg['calculs'])
        return sonne if t == 'alerte-en' else not sonne
    raise ValueError('objectif ' + t)


def modules_yaml():
    fichiers = sorted(glob.glob(os.path.join(ROOT, 'content', 'mlops', 'labo', '*.yml')))
    if not fichiers:
        return []
    import yaml
    out = []
    for f in fichiers:
        with open(f, encoding='utf-8') as fh:
            m = yaml.safe_load(fh)
        if isinstance(m, dict) and m.get('exercices'):
            m['_fichier'] = os.path.relpath(f, ROOT)
            out.append(m)
    return out


IMAGES_SERVICE = {('1.9.1', '2.5.5'): 'travail', ('1.6.1', '2.5.5'): 'proche', ('1.2.2', '1.24.4'): 'ancien', ('1.2.2', '1.26.4'): 'ancien-np126'}


def verifier_compatibilite(table):
    """Table de déploiement du moteur contre le labo : chaque ligne relancée avec
    scenarios/08-charge.py dans l'image qui a ses versions (programme §6)."""
    import re
    out, n_div = [], 0
    for ligne in table:
        sv = ligne['service']
        img = IMAGES_SERVICE.get((sv['scikit-learn'], sv['numpy']))
        modele = os.path.join('lab', 'mlops', 'modeles', f"bot-hunter-sklearn-{ligne['entrainement']}.joblib")
        entree = {'entrainement': ligne['entrainement'], 'service': sv, 'image': img, 'ecarts': []}
        if img is None or not os.path.exists(modele):
            entree['ecarts'].append('aucune image ou aucun modèle pour cette ligne')
        else:
            p = subprocess.run([os.path.join('lab', 'mlops', 'x.sh'), '--image', img, '--', 'python3',
                                'lab/mlops/scenarios/08-charge.py', modele], capture_output=True, text=True)
            txt = p.stdout
            v = re.search(r'Python (\S+), scikit-learn (\S+), numpy (\S+)', txt)
            if not v or (v.group(1), v.group(2), v.group(3)) != (sv['python'], sv['scikit-learn'], sv['numpy']):
                entree['ecarts'].append('versions : ' + (v.group(0) if v else 'non lues'))
            echec = re.search(r'^\s*(ÉCHEC : .*)$', txt, re.M)
            avert = sum(int(n) for n in re.findall(r'\(émis (\d+) fois\)', txt))
            issue = 'erreur' if echec else ('avertissement' if avert else 'ok')
            if issue != ligne['issue']:
                entree['ecarts'].append(f"issue {issue} au lieu de {ligne['issue']}")
            if avert != ligne['avertissements']:
                entree['ecarts'].append(f"{avert} avertissements au lieu de {ligne['avertissements']}")
            if echec and not echec.group(1).startswith(ligne['journal'][0].rstrip(':').rstrip()):
                entree['ecarts'].append('message : ' + echec.group(1))
            classes = re.search(r'sessions classées bot : \d+ \(référence : \d+\)', txt)
            attendu = next((l for l in ligne['journal'] if l.startswith('sessions classées bot')), None)
            if attendu and (not classes or classes.group(0) != attendu):
                entree['ecarts'].append('classées : ' + (classes.group(0) if classes else 'non lues'))
            diff = re.search(r'décisions différentes : (\d+)', txt)
            if ligne['predictions'] == 'identiques' and diff and int(diff.group(1)) != 0:
                entree['ecarts'].append('décisions différentes : ' + diff.group(1))
        entree['verdict'] = 'identique' if not entree['ecarts'] else 'divergent'
        n_div += bool(entree['ecarts'])
        out.append(entree)
    return out, n_div


def principal(travail=None):
    os.chdir(ROOT)
    if travail:
        os.makedirs(travail, exist_ok=True)
        return executer(os.path.relpath(os.path.abspath(travail), ROOT))
    os.makedirs(TRAVAIL, exist_ok=True)
    dossier = os.path.relpath(tempfile.mkdtemp(prefix='run-', dir=TRAVAIL), ROOT)
    try:
        return executer(dossier)
    finally:
        shutil.rmtree(dossier, ignore_errors=True)


def executer(TRAVAIL):
    modules = modules_yaml()
    f_mod = os.path.join(TRAVAIL, 'modules.json')
    with open(f_mod, 'w', encoding='utf-8') as f:
        json.dump(modules, f)
    f_cas, f_reel = os.path.join(TRAVAIL, 'cas.json'), os.path.join(TRAVAIL, 'reel.json')
    with open(f_cas, 'w', encoding='utf-8') as f:
        subprocess.run([NODE, HARNESS, f_mod], stdout=f, check=True)
    subprocess.run([os.path.join('lab', 'mlops', 'x.sh'), '--', 'python3', 'tools/oracle_ml.py', '--dans-conteneur', f_cas, f_reel], check=True)
    with open(f_cas, encoding='utf-8') as f:
        cas = json.load(f)
    with open(f_reel, encoding='utf-8') as f:
        reel = json.load(f)

    sortie, n_sondes, n_div, n_obj, n_obj_div, en_erreur, non_rejouables = [], 0, 0, 0, 0, [], []
    for c in cas['cas']:
        r = reel['reel'].get(c['id'], {})
        entree = {'id': c['id'], 'famille': c['famille'], 'titre': c['titre'], 'calculs': [], 'objectifs': []}
        if c['famille'] == 'exercice':
            entree.update({'type': c['type'], 'rejouable': c['rejouable']})
            if not c['rejouable']:
                non_rejouables.append(c['id'])
        for k in c['calculs']:
            cle = c['id'] + '/' + k['id']
            if cle in reel['erreurs']:
                en_erreur.append({'calcul': cle, 'erreur': reel['erreurs'][cle]})
                continue
            if k['genre'] == 'modele' and k['modele']['type'] == 'logistique':
                k['_decision'] = r[k['id']]['decision']
            sondes = []
            for cle_s, val in c['moteur'][k['id']].items():
                if cle_s in IGNOREES.get(k['genre'], set()):
                    continue
                s = comparer(k['genre'], cle_s, val, r[k['id']].get(cle_s), k)
                s['reel'] = resume_valeur(r[k['id']].get(cle_s))
                sondes.append(s)
                n_sondes += 1
                n_div += s['verdict'] != 'identique'
            entree['calculs'].append({'id': k['id'], 'genre': k['genre'], 'sondes': sondes})
        profils = {k['id']: k.get('profils') for k in c['calculs']}
        for o in c.get('objectifs', []):
            o = dict(o)
            o['_profils'] = profils.get(o.get('calcul'))
            try:
                issue = issue_objectif(o, r)
            except Exception as e:  # noqa: BLE001
                en_erreur.append({'objectif': c['id'] + '/' + o['id'], 'erreur': f'{type(e).__name__}: {e}'})
                continue
            n_obj += 1
            n_obj_div += issue != o['moteur']
            entree['objectifs'].append({'id': o['id'], 'type': o['type'], 'moteur': o['moteur'], 'oracle': issue,
                                        'verdict': 'identique' if issue == o['moteur'] else 'divergent'})
        sortie.append(entree)

    compat, n_compat_div = verifier_compatibilite(cas.get('compatibilite') or [])
    resume = {
        'compatibilite': len(compat), 'compatibilite_divergentes': n_compat_div,
        'cas': len(cas['cas']), 'calculs': sum(len(c['calculs']) for c in cas['cas']), 'sondes': n_sondes,
        'divergences': n_div, 'objectifs': n_obj, 'objectifs_divergents': n_obj_div,
        'exercices_non_rejouables': non_rejouables, 'en_erreur': en_erreur,
        'modules': [m['_fichier'] for m in modules] + ['tests/mlsim/exemples.js'],
    }
    res = {
        'genere_le': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        'moteur': cas['moteur'], 'environnement': reel['environnement'],
        'tolerances': {g: {k: v for k, v in t.items()} for g, t in TOLERANCES.items()},
        'frontiere_logistique': FRONTIERE, 'resume': resume, 'cas': sortie, 'compatibilite': compat,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    tmp = os.path.join(TRAVAIL, 'oracle-mlops.json.part')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
        f.write('\n')
    os.replace(tmp, OUT)
    print(f"oracle ML : {resume['cas']} cas, {resume['calculs']} calculs, {n_sondes} sondes, {n_div} divergence(s) ; "
          f"{n_obj} objectifs recalculés, {n_obj_div} divergent(s) ; {len(non_rejouables)} état(s) d'exercice non rejouable(s) ; "
          f"{len(en_erreur)} en erreur ; table de déploiement : {len(compat)} lignes relancées, {n_compat_div} divergente(s) → {OUT}")
    for e in compat:
        if e['ecarts']:
            print(f"  DÉPLOIEMENT {e['entrainement']} → {e['service']} : {'; '.join(e['ecarts'])}")
    for c in sortie:
        for k in c['calculs']:
            for s in k['sondes']:
                if s['verdict'] != 'identique':
                    print(f"  DIVERGENCE {c['id']}/{k['id']}/{s['sonde']} : écart {s['ecart']} (tolérance {s['tolerance']})")
        for o in c['objectifs']:
            if o['verdict'] != 'identique':
                print(f"  OBJECTIF {c['id']}/{o['id']} : moteur {o['moteur']}, oracle {o['oracle']}")
    for e in en_erreur:
        print('  ERREUR', e)
    return 0 if n_div == 0 and n_obj_div == 0 and not en_erreur and n_compat_div == 0 else 1


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--dans-conteneur':
        rejouer(sys.argv[2], sys.argv[3])
    elif len(sys.argv) == 3 and sys.argv[1] == '--travail':
        sys.exit(principal(sys.argv[2]))
    else:
        sys.exit(principal())
