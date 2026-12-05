'use strict';
/* Harnais de l'oracle ML (tools/oracle_ml.py) : décrit les calculs à rejouer avec
 * scikit-learn et SciPy, et ce que le moteur en dit.
 *
 * Un calcul est neutre : un genre (scaler, split, plis, metriques, regles, modele, vc,
 * kmeans, dbscan, ks, psi, calcul) et ses paramètres, avec les lignes désignées par leur rang
 * dans « botgen » (semaine 1 aux rangs 0 à 2999, semaine 2 aux rangs 3000 à 5999). Le
 * conteneur rejoue chaque calcul de son côté, sans le moteur ; tools/oracle_ml.py compare.
 *
 * Les cas viennent de trois sources : les briques (une par algorithme), les chiffres du
 * registre qu'affichent les scènes, et les exercices (tests/mlsim/exemples.js, plus les
 * modules content/mlops/labo/*.yml passés par oracle_ml.py) : pour chaque état d'un exercice
 * (départ, solution, erreurs typiques), les calculs qui fondent son verdict, avec l'issue de
 * chaque objectif selon le moteur ; l'oracle recalcule l'issue avec ses propres chiffres.
 *
 *   node tests/mlsim/oracle-harness.js [modules.json] > cas.json
 */
const ML = require('../../theme/sim/ml/engine.js');
const core = require('../../theme/sim/core.js');

const R = ML.util.range;
const BOT = ML.donnees.jeu('botgen');
const Y = ML.donnees.colonne(BOT, 'est_bot');
const PROFIL = ML.donnees.colonne(BOT, 'profil');
const MESURES = ML.donnees.MESURES;
const S1 = R(3000), S2 = R(3000).map((i) => i + 3000);
const rangsDe = (f) => ML.donnees.filtrer(BOT, f || {});
const sousY = (rangs) => rangs.map((r) => Y[r]);

/* ---- Calculs du moteur, un par genre ------------------------------------------------- */
function X(rangs, colonnes, transformations, encodeurs) { return ML.prep.construire(BOT, rangs, colonnes, transformations, encodeurs); }
function specModele(m) { return Object.assign({ random_state: 0 }, m); }
function resumeModele(m, Xj) {
  const out = { proba: m.predireProba(Xj), predictions: ML.modeles.predire(m, Xj) };
  if (m.type === 'arbre') Object.assign(out, { profondeur: m.profondeur, feuilles: m.feuilles, noeuds: m.noeuds.length !== undefined ? m.noeuds.length : m.noeuds, importances: m.importances });
  if (m.type === 'foret') Object.assign(out, { importances: m.importances });
  if (m.type === 'logistique') Object.assign(out, { coefficients: m.coefficients, intercept: m.intercept, decision: Xj.map((r) => m.decision(r)) });
  return out;
}
const MOTEUR = {
  scaler(c) {
    const B = X(c.rangs, c.colonnes).X, p = ML.prep.ajuster([c.type], B);
    const q = p.params[0];
    return c.type === 'standard' ? { moyenne: q.moyenne, echelle: q.echelle, premieres: p.X.slice(0, 5) } : { min: q.min, etendue: q.etendue, premieres: p.X.slice(0, 5) };
  },
  split(c) {
    const tt = ML.decoupe.trainTest(c.rangs.length, c.stratifie === false ? null : sousY(c.rangs), { part_test: c.part, graine: c.graine });
    return { entrainement: tt.entrainement, test: tt.test };
  },
  plis(c) {
    const y = sousY(c.rangs);
    if (c.ordre === 'debut') {
      const deb = ML.donnees.colonne(BOT, 'debut'), ord = ML.util.argsortStable(c.rangs.map((r) => deb[r]));
      const f0 = ML.decoupe.plisKFold(ord.length, c.k, { melange: false }), f = new Array(ord.length);
      ord.forEach((i, pos) => { f[i] = f0[pos]; });
      const bots = new Array(c.k).fill(0); f.forEach((p, i) => { bots[p] += y[i]; });
      return { plis: f, bots_par_pli: bots };
    }
    const f = c.stratifie === false ? ML.decoupe.plisKFold(y.length, c.k, { melange: true, graine: c.graine }) : ML.decoupe.plisStratifies(y, c.k, { melange: true, graine: c.graine });
    const bots = new Array(c.k).fill(0); f.forEach((p, i) => { bots[p] += y[i]; });
    return { plis: f, bots_par_pli: bots };
  },
  metriques(c) {
    const y = sousY(c.rangs), v = ML.donnees.colonne(BOT, c.score);
    const s = c.rangs.map((r) => v[r]);
    const p = ML.metriques.scores(y, c.rangs.map((r) => ({ '>': v[r] > c.seuil, '<=': v[r] <= c.seuil })[c.sens] ? 1 : 0));
    return { vp: p.vp, fp: p.fp, fn: p.fn, vn: p.vn, accuracy: p.accuracy, precision: p.precision, rappel: p.rappel, f1: p.f1, auc: ML.metriques.aucRoc(y, s), ap: ML.metriques.precisionMoyenne(y, s) };
  },
  regles(c) {
    const p = ML.metriques.scores(sousY(c.rangs), (function () {
      const fns = c.regles.map((r) => { const v = ML.donnees.colonne(BOT, r.colonne); return (i) => ({ '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b })[r.sens](v[i], r.seuil); });
      return c.rangs.map((i) => (fns.length ? (c.connecteur === 'ou' ? fns.some((f) => f(i)) : fns.every((f) => f(i))) : false) ? 1 : 0);
    })());
    return { vp: p.vp, fp: p.fp, fn: p.fn, vn: p.vn };
  },
  modele(c) {
    const Bt = X(c.entrainement, c.colonnes, c.transformations), Bj = X(c.juge, c.colonnes, c.transformations, Bt.encodeurs);
    let Xt = Bt.X, Xj = Bj.X;
    if (c.preparation && c.preparation.length) { const p = ML.prep.ajuster(c.preparation, Xt); Xt = p.X; Xj = ML.prep.appliquer(p.params, Xj); }
    const m = ML.modeles.entrainer(specModele(c.modele), Xt, sousY(c.entrainement));
    return resumeModele(m, Xj);
  },
  vc(c) {
    const B = X(c.rangs, c.colonnes, c.transformations), y = sousY(c.rangs);
    const f = c.stratifie === false ? ML.decoupe.plisKFold(y.length, c.k, { melange: true, graine: c.graine }) : ML.decoupe.plisStratifies(y, c.k, { melange: true, graine: c.graine });
    const r = ML.evaluation.validationCroisee(specModele(c.modele), B.X, y, ML.decoupe.couples(f, c.k), { metriques: ['f1', 'accuracy', 'precision', 'rappel'], preparation: c.preparation, fit: c.fit_preparation, seuil: c.seuil });
    const out = {};
    ['f1', 'accuracy', 'precision', 'rappel'].forEach((k) => { out[k] = r[k].plis; out[k + '_entrainement'] = r.plis.map((p) => p.entrainement[k === 'rappel' ? 'rappel' : k]); });
    return out;
  },
  kmeans(c) {
    const Z = matriceClustering(c), init = c.init.map((i) => Z[i]);
    const r = ML.clustering.kmeans(Z, { k: init.length, init });
    return { labels: r.labels, centres: r.centres, inertie: r.inertie, iterations: r.iterations };
  },
  dbscan(c) { return { labels: ML.clustering.dbscan(matriceClustering(c), { eps: c.eps, min_samples: c.min_samples }).labels }; },
  ks(c) {
    const v = ML.donnees.colonne(BOT, c.colonne), k = ML.derive.ks(c.a.map((r) => v[r]), c.b.map((r) => v[r]));
    return { statistique: k.statistique, p: k.p };
  },
  psi(c) { const v = ML.donnees.colonne(BOT, c.colonne); return { psi: ML.derive.psi(c.a.map((r) => v[r]), c.b.map((r) => v[r]), c.tranches || 10) }; },
  calcul(c) { return { valeur: ML.calc.attendu(c.champ).valeur }; },
  fuites(c) { return { fuites: ML.exercise.internes.analyseFuites(BOT, c.rangs, { colonnes: c.colonnes, transformations: c.transformations }, { colonnes_base: c.base, indisponibles: c.indisponibles, seuils_diagnostic: { fuite_f1: c.fuite_f1 } }).map((f) => [f.type, f.colonne, f.groupe]) }; },
  colonne(c) { return { valeurs: ML.donnees.colonne(BOT, c.colonne) }; },
  /* Seuil de décision : bot si proba > seuil (strict), à chaque seuil demandé. */
  seuil(c) {
    const Bt = X(c.entrainement, c.colonnes), Bj = X(c.juge, c.colonnes);
    const m = ML.modeles.entrainer(specModele(c.modele), Bt.X, sousY(c.entrainement));
    const pr = m.predireProba(Bj.X), yj = sousY(c.juge), out = { egal_au_seuil: pr.filter((q) => c.seuils.includes(q)).length };
    c.seuils.forEach((s) => { const sc = ML.metriques.scores(yj, ML.modeles.predire(m, Bj.X, s)); out['s' + s] = [sc.vp, sc.fp, sc.fn, sc.vn]; });
    out.defaut = ML.modeles.predire(m, Bj.X);
    return out;
  },
  courbes(c) {
    const Bt = X(c.entrainement, c.colonnes), Bj = X(c.juge, c.colonnes);
    const m = ML.modeles.entrainer(specModele(c.modele), Bt.X, sousY(c.entrainement));
    const pr = m.predireProba(Bj.X), yj = sousY(c.juge);
    const p = ML.metriques.courbePR(yj, pr), r = ML.metriques.roc(yj, pr);
    return { pr_precision: p.precision, pr_rappel: p.rappel, pr_seuils: p.seuils, roc_fpr: r.fpr, roc_tpr: r.tpr, roc_seuils: r.seuils.slice(1), ap: ML.metriques.precisionMoyenne(yj, pr), auc: ML.metriques.aucRoc(yj, pr) };
  },
  /* Courbes de la scène « courbe » (validation_curve, learning_curve), par le moteur de scène. */
  'scene-courbe'(c) {
    const r = ML.scene.calculer(c.spec);
    return { entrainement: r.points.map((p) => p.entrainement), validation: r.points.map((p) => p.validation), tailles: r.points.map((p) => p.taille === undefined ? null : p.taille) };
  }
};
function matriceClustering(c) {
  const B = X(c.rangs, c.colonnes).X;
  return c.normalisation && c.normalisation !== 'aucune' ? ML.prep.ajuster([c.normalisation], B).X : B;
}
function calculer(c) { return MOTEUR[c.genre](c); }

/* ---- Briques et registre --------------------------------------------------------------- */
function briques() {
  const deux = ['clics_par_min', 'linearite_souris'], trois = ['clics_par_min', 'linearite_souris', 'intervalle_moyen_ms'];
  const tt = ML.decoupe.trainTest(3000, sousY(S1), { part_test: 0.3, graine: 42 });
  const tr = tt.entrainement.map((i) => S1[i]), te = tt.test.map((i) => S1[i]);
  const FORET = { type: 'foret', n_estimators: 200, min_samples_leaf: 3 };
  const toutes = ['pays'].concat(MESURES, ['heure']), oh = [{ type: 'one-hot', colonne: 'pays', inconnues: 'ignorer' }];
  const s2bots = S2.filter((r) => Y[r] === 1), s2hum = S2.filter((r) => Y[r] === 0);
  const cas = [
    ['colonnes-construites', 'donnees', 'regularite (arrondie à 3 décimales) et jour, recalculés comme le labo', [{ genre: 'colonne', colonne: 'regularite', id: 'regularite' }, { genre: 'colonne', colonne: 'jour', id: 'jour' }]],
    ['scaler-standard', 'scaler', 'StandardScaler sur les 5 mesures (semaine 1)', [{ genre: 'scaler', rangs: S1, colonnes: MESURES, type: 'standard' }]],
    ['scaler-minmax', 'scaler', 'MinMaxScaler sur les 5 mesures (semaine 2)', [{ genre: 'scaler', rangs: S2, colonnes: MESURES, type: 'minmax' }]],
    ['split-strat', 'decoupage', 'train_test_split stratifié 70/30, graine 42 (semaine 1)', [{ genre: 'split', rangs: S1, part: 0.3, graine: 42 }]],
    ['split-moitie', 'decoupage', 'train_test_split stratifié 50/50, graine 0 (semaine 1)', [{ genre: 'split', rangs: S1, part: 0.5, graine: 0 }]],
    ['split-hasard', 'decoupage', 'train_test_split sans stratification 70/30, graine 7 (semaine 2)', [{ genre: 'split', rangs: S2, part: 0.3, graine: 7, stratifie: false }]],
    ['plis-strat', 'decoupage', 'StratifiedKFold(5, shuffle, 0) (semaine 1)', [{ genre: 'plis', rangs: S1, k: 5, graine: 0 }]],
    ['plis-kfold', 'decoupage', 'KFold(10, shuffle, 3) sur 100 sessions', [{ genre: 'plis', rangs: S1.slice(0, 100), k: 10, graine: 3, stratifie: false }]],
    ['metriques-regle', 'metriques', 'confusion, précision, rappel, F1, AUC ROC, précision moyenne de clics_par_min > 40 (semaine 1)', [{ genre: 'metriques', rangs: S1, score: 'clics_par_min', sens: '>', seuil: 40 }]],
    ['metriques-regle-s2', 'metriques', 'mêmes métriques en semaine 2, regularite <= 0.368', [{ genre: 'metriques', rangs: S2, score: 'regularite', sens: '<=', seuil: 0.368 }]],
    ['arbre-libre', 'arbre', 'arbre sans limite, 70/30 (R-M3, one-hot pays en tête)', [{ genre: 'modele', entrainement: tr, juge: te, colonnes: toutes, transformations: oh, modele: { type: 'arbre' } }]],
    ['arbre-s1-s2', 'arbre', 'arbre profondeur 3, 5 mesures + regularite, s1 → s2 (R-M4)', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: MESURES.concat(['regularite']), modele: { type: 'arbre', max_depth: 3 } }]],
    ['arbre-feuilles', 'arbre', 'arbre min_samples_leaf 5, class_weight balanced, s1 → s2', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: MESURES, modele: { type: 'arbre', min_samples_leaf: 5, class_weight: 'balanced' } }]],
    ['foret-deux', 'foret', 'forêt 200 arbres sur 2 variables, 70/30 (R-M2A)', [{ genre: 'modele', entrainement: tr, juge: te, colonnes: deux, modele: FORET }]],
    ['foret-s1-s2', 'foret', 'forêt 200 arbres, 5 mesures, s1 → s2', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: MESURES, modele: FORET }]],
    ['foret-equilibree', 'foret', 'forêt 50 arbres class_weight balanced, profondeur 6', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: MESURES, modele: { type: 'foret', n_estimators: 50, max_depth: 6, class_weight: 'balanced' } }]],
    ['logistique-deux', 'logistique', 'logistique normalisée sur 2 variables, 70/30 (R-M2A)', [{ genre: 'modele', entrainement: tr, juge: te, colonnes: deux, preparation: ['standard'], modele: { type: 'logistique' } }]],
    ['logistique-c', 'logistique', 'logistique C = 0,01, 5 mesures normalisées, s1 → s2', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: MESURES, preparation: ['standard'], modele: { type: 'logistique', C: 0.01 } }]],
    ['logistique-onehot', 'logistique', 'logistique avec pays en one-hot et MinMax, s1 → s2', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: toutes, transformations: oh, preparation: ['minmax'], modele: { type: 'logistique', C: 1 } }]],
    ['knn-brut', 'knn', 'kNN k = 5 sans normalisation, s1 → s2', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: trois, modele: { type: 'knn', k: 5 } }]],
    ['knn-norm', 'knn', 'kNN k = 5 avec StandardScaler, s1 → s2', [{ genre: 'modele', entrainement: S1, juge: S2, colonnes: trois, preparation: ['standard'], modele: { type: 'knn', k: 5 } }]],
    ['vc-foret', 'validation', 'cross_val_score forêt 200 arbres, 5 mesures (R-M4 0.950)', [{ genre: 'vc', rangs: S1, colonnes: MESURES, modele: FORET, k: 5, graine: 0 }]],
    ['vc-logistique', 'validation', 'cross_val_score logistique normalisée par pli, 2 variables (R-M2A 0.844)', [{ genre: 'vc', rangs: S1, colonnes: deux, preparation: ['standard'], fit_preparation: 'pli', modele: { type: 'logistique' }, k: 5, graine: 0 }]],
    ['vc-knn-fuite', 'validation', 'kNN, scaler ajusté sur tout s1 avant les plis (R-M4 0.9338)', [{ genre: 'vc', rangs: S1, colonnes: trois, preparation: ['standard'], fit_preparation: 'tout', modele: { type: 'knn', k: 5 }, k: 5, graine: 0 }]],
    ['vc-courbe', 'validation', 'courbe de validation de l\'arbre, profondeurs 1, 3, 6 et sans limite', [1, 3, 6, null].map((d) => ({ genre: 'vc', rangs: S1, colonnes: MESURES, modele: { type: 'arbre', max_depth: d }, k: 5, graine: 0, id: 'profondeur-' + d }))],
    ['kmeans-init', 'clustering', 'k-means, centres de départ fournis (k = 3, 5, 8), semaine 2 normalisée', [3, 5, 8].map((k) => ({ genre: 'kmeans', rangs: S2, colonnes: MESURES, normalisation: 'standard', init: R(k).map((i) => i * 97), id: 'k' + k }))],
    ['dbscan-furtifs', 'clustering', 'DBSCAN eps 0,15, min_samples 10 (R-M2B)', [{ genre: 'dbscan', rangs: S2, colonnes: MESURES, normalisation: 'standard', eps: 0.15, min_samples: 10 }]],
    ['dbscan-large', 'clustering', 'DBSCAN eps 0,5, min_samples 5, sans normalisation sur 2 colonnes', [{ genre: 'dbscan', rangs: S2, colonnes: ['linearite_souris', 'regularite'], normalisation: 'aucune', eps: 0.05, min_samples: 5 }]],
    ['ks-linearite', 'derive', 'ks_2samp linearite_souris s1 / s2 (R-M5, n1 = n2)', [{ genre: 'ks', a: S1, b: S2, colonne: 'linearite_souris' }]],
    ['ks-inegal', 'derive', 'ks_2samp regularite bots / humains de la semaine 2 (n1 ≠ n2)', [{ genre: 'ks', a: s2bots, b: s2hum, colonne: 'regularite' }]],
    ['ks-petit', 'derive', 'ks_2samp clics_par_min sur 40 et 25 sessions', [{ genre: 'ks', a: S1.slice(0, 40), b: S2.slice(0, 25), colonne: 'clics_par_min' }]],
    ['seuil-strict', 'metriques', 'arbre profondeur 4, 70/30 (scène m3-matrice en semaine 1) : une session du test tombe dans une feuille à 0,5 pile ; bot si proba > seuil, comme predict', [{ genre: 'seuil', entrainement: tr, juge: te, colonnes: MESURES, modele: { type: 'arbre', max_depth: 4 }, seuils: [0.5, 0.25, 0.75, 0.9] }]],
    ['seuil-strict-s2', 'metriques', 'arbre profondeur 4, s1 → s2, seuils 0,5 / 0,25 / 0,75 / 0,9', [{ genre: 'seuil', entrainement: S1, juge: S2, colonnes: MESURES, modele: { type: 'arbre', max_depth: 4 }, seuils: [0.5, 0.25, 0.75, 0.9] }]],
    ['seuil-strict-foret', 'metriques', 'forêt 50 arbres, s1 → s2, seuils 0,3 / 0,5 / 0,7', [{ genre: 'seuil', entrainement: S1, juge: S2, colonnes: MESURES, modele: { type: 'foret', n_estimators: 50, min_samples_leaf: 3 }, seuils: [0.3, 0.5, 0.7] }]],
    ['courbes-arbre', 'metriques', 'precision_recall_curve, roc_curve, AP et AUC d\'un arbre profondeur 4, s1 → s2', [{ genre: 'courbes', entrainement: S1, juge: S2, colonnes: MESURES, modele: { type: 'arbre', max_depth: 4 } }]],
    ['courbes-foret', 'metriques', 'mêmes courbes, forêt 100 arbres, 70/30', [{ genre: 'courbes', entrainement: tr, juge: te, colonnes: MESURES, modele: { type: 'foret', n_estimators: 100, min_samples_leaf: 3 } }]],
    ['scene-validation', 'validation', 'scène courbe validation (M3) : validation_curve de l\'arbre, StratifiedKFold(5, shuffle, 0), F1', [{ genre: 'scene-courbe', rangs: S1, colonnes: MESURES, modele: { type: 'arbre', random_state: 0 }, mesure: 'validation', param: 'max_depth', valeurs: [1, 2, 3, 4, 6, 8, 12, null], spec: { type: 'courbe', mesure: 'validation', donnees: 'semaine1', modele: { type: 'arbre', colonnes: MESURES }, balayage: { param: 'max_depth', valeurs: [1, 2, 3, 4, 6, 8, 12, null] } } }]],
    ['scene-apprentissage', 'validation', 'scène courbe apprentissage : learning_curve de l\'arbre profondeur 4, tailles en parts', [{ genre: 'scene-courbe', rangs: S1, colonnes: MESURES, modele: { type: 'arbre', max_depth: 4, random_state: 0 }, mesure: 'apprentissage', tailles: [0.05, 0.1, 0.3, 0.6, 1], spec: { type: 'courbe', mesure: 'apprentissage', donnees: 'semaine1', modele: { type: 'arbre', max_depth: 4, colonnes: MESURES }, tailles: [0.05, 0.1, 0.3, 0.6, 1] } }]],
    ['psi-colonnes', 'derive', 'PSI s1 / s2 des cinq mesures et de regularite (scénario 06)', MESURES.concat(['regularite']).map((c) => ({ genre: 'psi', a: S1, b: S2, colonne: c, id: c }))],
    ['psi-jours', 'derive', 'PSI quotidien de linearite_souris contre la semaine 1 (scénario 06)', R(7).map((j) => ({ genre: 'psi', a: S1, b: rangsDe({ jours: [9 + j, 9 + j] }), colonne: 'linearite_souris', id: 'jour-' + (9 + j) }))]
  ];
  return cas.map(([id, famille, titre, calculs]) => ({ id, famille, titre, calculs: calculs.map((c, i) => Object.assign({ id: c.id || 'c' + i }, c)) }));
}

/* ---- Exercices ------------------------------------------------------------------------- */
function etats(ex) {
  const out = [['depart', null]];
  if (ex.solution !== undefined) out.push(['solution', ex.solution]);
  (ex.erreurs_typiques || []).forEach((e, k) => out.push(['erreur-' + (k + 1), e.reponse]));
  return out;
}
/* Calculs et objectifs rejouables d'un état ; null si le type n'a rien à rejouer. */
function rejouable(ex, cfg, verdict) {
  const issue = (o) => { const v = verdict.objectifs.find((x) => x.id === (o.id || o.type)); return v ? v.ok : null; };
  const calculs = [], objectifs = [];
  if (ex.type === 'seuil') {
    const t = ML.donnees.jeu((ex.donnees && ex.donnees.jeu) || 'botgen');
    const J = ML.exercise.internes.jeuxSeuil(ex, t);
    if (cfg.seuil_probabilite !== undefined) {
      /* Seuil sur la probabilité : le modèle de l'exercice (appris sur le jeu d'entraînement),
       * la matrice au seuil sur chaque jeu jugé, bot si proba > seuil (strict). */
      const s = cfg.seuil_probabilite, base = { genre: 'seuil', entrainement: J(ex.jeu_entrainement || 'entrainement'), colonnes: cfg.colonnes || MESURES,
        modele: Object.assign({ random_state: 0 }, cfg.modele || { type: 'foret', n_estimators: 100, min_samples_leaf: 3 }), seuils: [s] };
      (ex.objectifs || []).forEach((o) => {
        if (!o.jeu || o.type === 'choisi-sur') return;
        const id = 'proba-' + o.jeu.replace(/[^a-z0-9]/gi, '');
        if (!calculs.some((c) => c.id === id)) calculs.push(Object.assign({ id, juge: J(o.jeu) }, base));
        objectifs.push({ id: o.id || o.type, type: o.type, params: o, calcul: id, cle: 's' + s, moteur: issue(o) });
      });
      return calculs.length ? { calculs, objectifs } : null;
    }
    (ex.objectifs || []).forEach((o) => {
      if (!o.jeu || o.type === 'choisi-sur') return;
      const id = 'jeu-' + o.jeu.replace(/[^a-z0-9]/gi, '');
      if (!calculs.some((c) => c.id === id)) calculs.push({ id, genre: 'regles', rangs: J(o.jeu), regles: cfg.regles || [], connecteur: cfg.connecteur });
      objectifs.push({ id: o.id || o.type, type: o.type, params: o, calcul: id, moteur: issue(o) });
    });
  } else if (ex.type === 'selection-features' || ex.type === 'reglage') {
    const k = ((ex.objectifs || []).find((o) => o.k) || {}).k || 5;
    const c = ML.exercise.internes.configExecution(ex, cfg, k);
    const t = ML.donnees.jeu(c.donnees.jeu);
    if (t !== BOT && c.donnees.jeu !== 'botgen') return null;
    const tout = ML.pipeline.selection(BOT, c.donnees);
    const dec = c.test ? ML.pipeline.decouper(BOT, tout, c.test) : { entrainement: tout, test: [] };
    const seuil = c.seuil === undefined || c.seuil === null ? undefined : c.seuil;
    calculs.push({ id: 'vc', genre: 'vc', rangs: dec.entrainement, colonnes: c.colonnes, transformations: c.transformations, preparation: c.preparation, fit_preparation: c.fit_preparation, modele: c.modele, k: c.validation.k, graine: c.validation.graine, seuil });
    (ex.objectifs || []).forEach((o) => {
      if (['vc-min', 'ecart-max'].includes(o.type) || (o.type === 'score-min' && o.jeu !== 'test_cache')) objectifs.push({ id: o.id || o.type, type: o.type, params: o, calcul: 'vc', moteur: issue(o) });
      /* tient-sur : le modèle appris sur l'entraînement, jugé sur une autre semaine. */
      if (o.type === 'tient-sur') {
        const id = 'semaine-' + o.semaine, juge = ML.pipeline.selection(BOT, { jeu: 'botgen', semaines: [o.semaine] });
        if (!calculs.some((x) => x.id === id)) calculs.push({ id, genre: 'modele', entrainement: dec.entrainement, juge, colonnes: c.colonnes, transformations: c.transformations, preparation: c.preparation, modele: c.modele });
        objectifs.push({ id: o.id || o.type, type: 'tient-sur', params: Object.assign({}, o, { seuil, etiquettes: sousY(juge) }), calcul: id, moteur: issue(o) });
      }
      /* colonnes-max : décompte des colonnes retenues (colonnes et colonnes des transformations). */
      if (o.type === 'colonnes-max') objectifs.push({ id: o.id || o.type, type: 'colonnes-max', params: Object.assign({}, o, { colonnes: cfg.colonnes || [], transformations: cfg.transformations || [] }), moteur: issue(o) });
      /* sans-fuite : identifiant, colonne indisponible, ou coupure unique au F1 ≥ seuil. */
      if (o.type === 'sans-fuite') {
        if (!calculs.some((x) => x.id === 'fuites')) calculs.push({ id: 'fuites', genre: 'fuites', rangs: dec.entrainement, colonnes: cfg.colonnes || [], transformations: cfg.transformations || [],
          base: ex.colonnes_base || MESURES.concat(['regularite', 'heure', 'pays']), indisponibles: ex.indisponibles || [], fuite_f1: ML.exercise.internes.seuilsDe(ex).fuite_f1 });
        objectifs.push({ id: o.id || o.type, type: 'sans-fuite', params: {}, calcul: 'fuites', moteur: issue(o) });
      }
      /* test-min, une fois rendu : le modèle appris sur tout l'entraînement, jugé sur le test
       * caché, au seuil de l'exercice (préparation ajustée sur l'entraînement). */
      if ((o.type === 'test-min' || (o.type === 'score-min' && o.jeu === 'test_cache')) && (o.type !== 'test-min' || (cfg.rendu && (cfg.consultations_test || 0) <= 1)) && dec.test.length && c.fit_preparation !== 'tout') {
        if (!calculs.some((x) => x.id === 'test')) calculs.push({ id: 'test', genre: 'modele', entrainement: dec.entrainement, juge: dec.test, colonnes: c.colonnes, transformations: c.transformations, preparation: c.preparation, modele: c.modele });
        objectifs.push({ id: o.id || o.type, type: o.type === 'test-min' ? 'test-min' : 'score-test', params: Object.assign({}, o, { seuil, etiquettes: sousY(dec.test) }), calcul: 'test', moteur: issue(o) });
      }
    });
  } else if (ex.type === 'clustering') {
    const D = ML.exercise.internes.donneesClustering(ex, cfg, {});
    const rangs = D.rangs, c = D.c;
    const base = { rangs, colonnes: c.colonnes, normalisation: D.norm === true ? 'standard' : (D.norm || 'aucune') };
    if (c.algo === 'dbscan') calculs.push(Object.assign({ id: 'groupes', genre: 'dbscan', eps: c.eps, min_samples: c.min_samples }, base));
    else {
      /* Les centres de départ du k-means++ du moteur sont fournis à scikit-learn : le Lloyd
       * qui suit doit donner les mêmes groupes (ENGINE.md, k-means++). */
      const Z = matriceClustering(base);
      const init = ML.clustering.kmeans(Z, { k: c.k, graine: c.graine || 0 }).etapes[0].centres;
      calculs.push(Object.assign({ id: 'groupes', genre: 'kmeans', init_centres: init, init: [] }, base));
    }
    calculs[0].profils = rangs.map((r) => PROFIL[r]);
    (ex.objectifs || []).forEach((o) => { if (o.type === 'isole-profil' || o.type === 'bruit-max') objectifs.push({ id: o.id || o.type, type: o.type, params: o, calcul: 'groupes', moteur: issue(o) }); });
    /* etiquette-pure : groupes étiquetés et drapeau « humain » (ni est_bot, ni profil bot_*),
     * rejoués sur les groupes de scikit-learn. */
    const et = cfg.etiquetage;
    (ex.objectifs || []).forEach((o) => {
      if (o.type !== 'etiquette-pure' || !et || et.cluster === undefined || et.cluster === null) return;
      objectifs.push({ id: o.id || o.type, type: o.type, params: Object.assign({}, o, { groupes: [].concat(et.cluster), humains: rangs.map((r) => Y[r] !== 1 && !/^bot_/.test(PROFIL[r])) }), calcul: 'groupes', moteur: issue(o) });
    });
  } else if (ex.type === 'protocole') {
    const p = Object.assign({ decoupage: 'stratifie', k: 5, graine: 0 }, cfg.protocole || {});
    const d0 = ex.donnees || {};
    const rangs = ML.pipeline.selection(BOT, { semaines: d0.semaines || [1], jours: d0.jours, echantillon: d0.echantillon });
    calculs.push({ id: 'plis', genre: 'plis', rangs, k: p.k, graine: p.graine, stratifie: p.decoupage === 'stratifie', ordre: p.decoupage === 'temporel' ? 'debut' : undefined });
    (ex.objectifs || []).forEach((o) => { if (o.type === 'plis-avec-bots') objectifs.push({ id: o.id || o.type, type: o.type, params: o, calcul: 'plis', moteur: issue(o) }); });
  } else if (ex.type === 'surveillance') {
    /* Les règles d'alerte sur une colonne (PSI ou KS, fenêtre d'un jour) : un calcul par jour
     * de production et par règle ; l'oracle refait la décision « sonne » avec son chiffre. */
    const regles = cfg.regles_alerte || [];
    if (!regles.every((r) => ['psi', 'ks', undefined].includes(r.statistique) && !['part-bot', 'rappel-retarde'].includes(r.signal) && (r.fenetre || 1) === 1)) return null;
    const d0 = ex.donnees || {}, ref = d0.reference || [2, 5];
    const refRangs = rangsDe({ jours: ref });
    const jours = [...new Set(ML.donnees.colonne(BOT, 'jour'))].sort((a, b) => a - b).filter((j) => j > ref[1]);
    regles.forEach((r, i) => jours.forEach((j) => calculs.push({ id: 'r' + i + '-j' + j, genre: r.statistique === 'ks' ? 'ks' : 'psi', a: refRangs, b: rangsDe({ jours: [j, j] }), colonne: r.signal, tranches: r.tranches || 10 })));
    (ex.objectifs || []).forEach((o) => {
      if (o.type !== 'alerte-en' && o.type !== 'silence-en') return;
      const js = o.jours.length === 2 && o.jours[0] <= o.jours[1] ? jours.filter((j) => j >= o.jours[0] && j <= o.jours[1]) : jours.filter((j) => o.jours.includes(j));
      objectifs.push({ id: o.id || o.type, type: o.type, params: { jours: js, regles: regles.map((r, i) => ({ seuil: r.seuil, statistique: r.statistique === 'ks' ? 'statistique' : 'psi', calculs: js.map((j) => 'r' + i + '-j' + j) })) }, moteur: issue(o) });
    });
  } else if (ex.type === 'calcul') {
    (ex.champs || []).forEach((ch) => {
      if (ch.question === 'prediction') { predictionRejouable(ch, cfg, calculs, objectifs, issue); return; }
      if (!ch.question || ch.question === 'libre') return;
      calculs.push({ id: ch.id, genre: 'calcul', champ: ch });
      objectifs.push({ id: ch.id, type: 'champ', params: { reponse: cfg ? cfg[ch.id] : null, tolerance: ch.tolerance !== undefined ? ch.tolerance : ML.calc.tolerances[ch.question] || 0 }, calcul: ch.id, moteur: issue({ id: ch.id }) });
    });
  } else return null;
  if (!calculs.length) return null;
  return { calculs, objectifs };
}
/* Question prediction : la configuration du champ, exécutée par le moteur (pipeline.executer),
 * est rejouée : règles (matrice) ou modèle (prédictions) sur les sessions que vise le chemin. */
function predictionRejouable(ch, cfg, calculs, objectifs, issue) {
  const e = ch.entree || {}, c = e.configuration || {};
  if (!c.donnees || (c.donnees.jeu || 'botgen') !== 'botgen' || !e.chemin) return;
  const dec = ML.pipeline.decouper(BOT, ML.pipeline.selection(BOT, c.donnees), c.test);
  const parts = e.chemin.split('.');
  let juge, cle;
  if (parts[0] === 'autres') { const ev = (c.evaluer_sur || []).find((x) => x.nom === parts[1]); if (!ev) return; juge = ML.pipeline.selection(BOT, ev); cle = parts[2]; }
  else if (parts[0] === 'entrainement' || parts[0] === 'test') { juge = dec[parts[0]]; cle = parts[1]; }
  else return;
  const m = c.modele || { type: 'arbre' }, id = 'prediction-' + ch.id;
  if (m.type === 'regles') calculs.push({ id, genre: 'regles', rangs: juge, regles: m.regles || [], connecteur: m.connecteur });
  else calculs.push({ id, genre: 'modele', entrainement: dec.entrainement, juge, colonnes: c.colonnes || MESURES, transformations: c.transformations, preparation: c.preparation, modele: specModele(m) });
  objectifs.push({ id: ch.id, type: 'prediction', params: { cle, choix: e.choix || null, reponse: cfg ? cfg[ch.id] : null, tolerance: ch.tolerance || 0, seuil: c.seuil === undefined ? null : c.seuil, etiquettes: m.type === 'regles' ? null : sousY(juge) }, calcul: id, moteur: issue({ id: ch.id }) });
}
function exercices(modules) {
  const out = [];
  modules.forEach((mod) => {
    const pub = core.publier(mod);
    mod.exercices.forEach((ex, i) => {
      etats(ex).forEach(([etat, rep]) => {
        const v = ML.exercise.evaluate(pub.exercices[i], rep, { moduleId: mod.id, core });
        const cfg = ex.type === 'calcul' ? rep : ML.exercise.configuration(ex, rep).config;
        const r = rejouable(ex, cfg, v);
        const id = 'ex/' + mod.id + '/' + ex.id + '/' + etat;
        if (!r) { out.push({ id, famille: 'exercice', type: ex.type, titre: ex.titre + ' (' + etat + ')', rejouable: false, calculs: [], objectifs: [] }); return; }
        out.push({ id, famille: 'exercice', type: ex.type, titre: ex.titre + ' (' + etat + ')', rejouable: true, calculs: r.calculs.map((c) => Object.assign({}, c)), objectifs: r.objectifs, verdict_moteur: v.ok, code_moteur: v.diagnostic ? v.diagnostic.code : null });
      });
    });
  });
  return out;
}

function cas(modules) {
  const tous = briques().concat(exercices([require('./exemples.js'), require('./exemples-oracle.js')].concat(modules || [])));
  tous.forEach((c) => { c.moteur = {}; c.calculs.forEach((k) => { c.moteur[k.id] = calculer(k); }); });
  return tous;
}

/* Le genre kmeans d'un exercice fournit ses centres de départ (init_centres) ; les briques
 * désignent des lignes (init). */
const kmeansMoteur = MOTEUR.kmeans;
MOTEUR.kmeans = function (c) {
  if (!c.init_centres) return kmeansMoteur(c);
  const r = ML.clustering.kmeans(matriceClustering(c), { k: c.init_centres.length, init: c.init_centres });
  return { labels: r.labels, centres: r.centres, inertie: r.inertie, iterations: r.iterations };
};

module.exports = { cas, calculer, briques, exercices };

if (require.main === module) {
  const fs = require('node:fs');
  const modules = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : [];
  process.stdout.write(JSON.stringify({ moteur: 'MLSim ' + ML.version, cas: cas(modules), compatibilite: ML.exercise.compatibilite }));
}
