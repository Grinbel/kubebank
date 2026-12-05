'use strict';
/* Chiffres du registre du labo (mlops-donnees.md), recalculés par le moteur sur les mêmes
 * données et les mêmes protocoles. Les tolérances sont celles d'ENGINE.md. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ML, MESURES } = require('./helpers.js');

const R = ML.util.range;
const s1 = ML.donnees.jeu('semaine1'), s2 = ML.donnees.jeu('semaine2');
const y1 = ML.donnees.colonne(s1, 'est_bot'), y2 = ML.donnees.colonne(s2, 'est_bot');
const COMP = ML.donnees.COMPORTEMENT;
const FORET = { type: 'foret', n_estimators: 200, min_samples_leaf: 3, random_state: 0 };
const run = (c) => ML.pipeline.executer(Object.assign({ donnees: { jeu: 'semaine1' } }, c));
const proche = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, msg + ' : ' + a + ' au lieu de ' + b);

test('R-M1 : la règle clics_par_min > 40', () => {
  const r1 = ML.metriques.scores(y1, ML.donnees.colonne(s1, 'clics_par_min').map((v) => (v > 40 ? 1 : 0)));
  assert.deepEqual([r1.vp, r1.fp, r1.fn], [106, 48, 15]);
  const r2 = ML.metriques.scores(y2, ML.donnees.colonne(s2, 'clics_par_min').map((v) => (v > 40 ? 1 : 0)));
  assert.deepEqual([r2.vp, r2.bots], [14, 181]);
});

test('R-M2A : duel logistique / forêt sur deux variables', () => {
  const deux = ['clics_par_min', 'linearite_souris'];
  /* Le scénario mesure le test sur le découpage 70/30, et la validation croisée sur tout s1. */
  const LR = { colonnes: deux, preparation: ['standard'], modele: { type: 'logistique' } };
  const lr = run(Object.assign({ test: { part: 0.3, graine: 42 } }, LR));
  assert.deepEqual([lr.test.vp, lr.test.fp, lr.test.fn, lr.test.vn], [30, 6, 6, 858]);
  proche(run(Object.assign({ validation: { k: 5 } }, LR)).vc.f1.validation, 0.844, 0.0005, 'logistique vc');
  const rf = run({ colonnes: deux, modele: FORET, test: { part: 0.3, graine: 42 } });
  assert.deepEqual([rf.test.vp, rf.test.fp, rf.test.fn, rf.test.vn], [34, 4, 2, 860]);
  proche(run({ colonnes: deux, modele: FORET, validation: { k: 5 } }).vc.f1.validation, 0.923, 0.0005, 'forêt vc');
});

test('R-M2B : DBSCAN isole exactement les 45 furtifs ; k-means les noie', () => {
  const X = ML.prep.ajuster(['standard'], ML.prep.construire(s2, R(3000), MESURES).X).X;
  const prof = ML.donnees.colonne(s2, 'profil');
  const l = ML.clustering.dbscan(X, { eps: 0.15, min_samples: 10 }).labels;
  const membres = l.map((v, i) => (v === 0 ? i : -1)).filter((i) => i >= 0);
  assert.equal(membres.length, 45);
  assert.ok(membres.every((i) => prof[i] === 'bot_furtif'));
  /* k-means++ : graines du moteur, pas celles de scikit-learn (ENGINE.md) ; taille à ±0,2 %. */
  [[3, 1981], [5, 1273], [8, 981]].forEach(([k, n]) => {
    const lk = ML.clustering.kmeans(X, { k, graine: 0 }).labels;
    const g = lk[membres[0]];
    assert.ok(membres.every((i) => lk[i] === g), 'furtifs ensemble pour k=' + k);
    proche(lk.filter((v) => v === g).length, n, 0.002 * 3000, 'groupe des furtifs k=' + k);
  });
});

test('R-M3 : arbre sans limite, 70/30', () => {
  /* make_column_transformer met les colonnes du one-hot d'abord, le reste ensuite : l'ordre
   * des colonnes change le tirage des variables candidates de l'arbre. */
  const r = run({ colonnes: ['pays'].concat(MESURES, ['heure']), transformations: [{ type: 'one-hot', colonne: 'pays' }], modele: { type: 'arbre', random_state: 0 }, test: { part: 0.3, graine: 42 } });
  assert.equal(r.entrainement.accuracy, 1);
  assert.equal(r.modele.profondeur, 9);
  assert.equal(r.modele.feuilles, 22);
  proche(r.test.accuracy, 0.992, 0.0005, 'exactitude test');
});

test('R-M4 : colonnes, fuite, normalisation', () => {
  const cv = (cols, modele, extra) => run(Object.assign({ colonnes: cols, modele, validation: { k: 5 } }, extra || {})).vc;
  proche(cv(COMP, FORET).f1.validation, 0.946, 0.0005, '4 mesures');
  proche(cv(MESURES, FORET).f1.validation, 0.950, 0.0005, '5 mesures');
  assert.equal(cv(MESURES.concat(['session_id']), FORET).f1.validation, 1);
  const trois = ['clics_par_min', 'linearite_souris', 'intervalle_moyen_ms'];
  const brut = cv(trois, { type: 'knn', k: 5 }), norm = cv(trois, { type: 'knn', k: 5 }, { preparation: ['standard'] });
  proche(brut.f1.validation, 0.706, 0.0005, 'kNN brut'); proche(brut.rappel.validation, 0.618, 0.0005, 'kNN brut rappel');
  proche(norm.f1.validation, 0.934, 0.0005, 'kNN normalisé'); proche(norm.rappel.validation, 0.934, 0.0005, 'kNN normalisé rappel');
  const fuite = cv(trois, { type: 'knn', k: 5 }, { preparation: ['standard'], fit_preparation: 'tout' });
  proche(fuite.f1.validation, 0.9338, 0.00005, 'scaler avant découpage');
  proche(cv(MESURES, { type: 'logistique' }, { preparation: ['standard'] }).f1.validation, 0.902, 0.0005, 'logistique normalisée');
});

test('R-M4 : regularite, entraîné semaine 1, jugé semaine 2', () => {
  const juge = (cols) => {
    const m = ML.modeles.entrainer({ type: 'arbre', max_depth: 3, random_state: 0 }, ML.prep.construire(s1, R(3000), cols).X, y1);
    return ML.metriques.scores(y2, ML.modeles.predire(m, ML.prep.construire(s2, R(3000), cols).X));
  };
  proche(juge(MESURES).f1, 0.146, 0.0005, 'brut');
  proche(juge(MESURES.concat(['regularite'])).f1, 0.812, 0.0005, 'regularite');
});

test('R-M5 : dérive de linearite_souris', () => {
  const a = ML.donnees.colonne(s1, 'linearite_souris'), b = ML.donnees.colonne(s2, 'linearite_souris');
  proche(ML.derive.psi(a, b, 10), 0.237, 0.0005, 'PSI');
  const k = ML.derive.ks(a, b);
  proche(k.statistique, 0.214, 1e-12, 'KS D');
  assert.equal(k.p.toPrecision(3), '1.51e-60');
});
