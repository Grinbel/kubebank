'use strict';
/* Briques du moteur : hasard NumPy, découpages, métriques, modèles, dérive, préparation. Les
 * valeurs de référence viennent de NumPy, scikit-learn et SciPy (documentation et sorties
 * relevées dans le conteneur du labo). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ML, MESURES } = require('./helpers.js');

const R = ML.util.range;

test('RandomState reproduit NumPy (graine, randint, permutation)', () => {
  assert.equal(ML.alea.RandomState(0).random_sample(), 0.5488135039273248);
  assert.deepEqual(ML.alea.RandomState(42).randint(0, 10, 5), [6, 3, 7, 4, 6]);
  assert.deepEqual(ML.alea.RandomState(0).permutation(10), [2, 8, 4, 9, 1, 6, 7, 3, 0, 5]);
});

test('train_test_split sans stratification (range(10), test 0.3, graine 42)', () => {
  const tt = ML.decoupe.trainTest(10, null, { part_test: 0.3, graine: 42 });
  assert.deepEqual(tt.test, [8, 1, 5]);
  assert.deepEqual(tt.entrainement, [0, 7, 2, 9, 4, 3, 6]);
});

test('StratifiedKFold : chaque pli garde la part de bots', () => {
  const t = ML.donnees.jeu('semaine1'), y = ML.donnees.colonne(t, 'est_bot');
  const plis = ML.decoupe.plisStratifies(y, 5, { melange: true, graine: 0 });
  const bots = [0, 0, 0, 0, 0];
  plis.forEach((f, i) => { bots[f] += y[i]; });
  assert.ok(Math.max(...bots) - Math.min(...bots) <= 1, JSON.stringify(bots));
});

test('métriques : confusion dans le sens de scikit-learn, ROC, PR', () => {
  const s = ML.metriques.scores([0, 0, 1, 1, 1], [0, 1, 1, 0, 1]);
  assert.deepEqual(s.matrice, [[1, 1], [1, 2]]);
  assert.equal(s.precision, 2 / 3); assert.equal(s.rappel, 2 / 3);
  assert.equal(ML.metriques.aucRoc([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8]), 0.75);
  assert.ok(Math.abs(ML.metriques.precisionMoyenne([0, 0, 1, 1], [0.1, 0.4, 0.35, 0.8]) - 0.8333333333) < 1e-9);
  /* Précision indéfinie : 0, comme zero_division=0 (avec avertissement côté scikit-learn). */
  assert.equal(ML.metriques.scores([0, 1], [0, 0]).precision, 0);
});

test('préparation : StandardScaler (ddof 0), MinMax, ajusté sur l\'entraînement seul', () => {
  const p = ML.prep.ajuster(['standard'], [[1], [3]]);
  assert.deepEqual(p.X, [[-1], [1]]);
  assert.deepEqual(ML.prep.appliquer(p.params, [[5]]), [[3]]);
  assert.deepEqual(ML.prep.ajuster(['minmax'], [[2], [4], [6]]).X, [[0], [0.5], [1]]);
});

test('préparation : one-hot à sa place, catégorie inconnue', () => {
  const t = ML.donnees.jeu('semaine1');
  const B = ML.prep.construire(t, [0, 1, 2], ['pays', 'clics_par_min'], [{ type: 'one-hot', colonne: 'pays' }]);
  assert.equal(B.noms[B.noms.length - 1], 'clics_par_min');
  assert.ok(B.noms[0].startsWith('pays_'));
  const t2 = { colonnes: t.colonnes, index: t.index, lignes: [t.lignes[0].slice()] };
  t2.lignes[0][t.index.pays] = 'ZZ';
  assert.throws(() => ML.prep.construire(t2, [0], ['clics_par_min'], [{ type: 'one-hot', colonne: 'pays' }], B.encodeurs), (e) => e.code === 'categorie-inconnue');
  const ign = ML.prep.construire(t2, [0], ['clics_par_min'], [{ type: 'one-hot', colonne: 'pays', inconnues: 'ignorer' }], B.encodeurs);
  assert.equal(ign.X[0].slice(1).reduce((a, b) => a + b, 0), 0);
});

test('regularite et jour sont des colonnes construites', () => {
  const t = ML.donnees.jeu('semaine1');
  const reg = ML.donnees.colonne(t, 'regularite'), et = ML.donnees.colonne(t, 'intervalle_ecart_type_ms'), mo = ML.donnees.colonne(t, 'intervalle_moyen_ms');
  assert.equal(reg[0], Math.round(et[0] / mo[0] * 1000) / 1000);
  const j = ML.donnees.colonne(ML.donnees.jeu('botgen'), 'jour');
  /* jour = jour du mois de `debut` (comme debut.str[:10] du scénario 06) : 14 jours. */
  assert.equal(Math.min(...j), 2); assert.equal(Math.max(...j), 15); assert.equal(new Set(j).size, 14);
});

test('arbre : déterministe, profondeur bornée, importances normalisées', () => {
  const t = ML.donnees.jeu('semaine1'), y = ML.donnees.colonne(t, 'est_bot');
  const X = ML.prep.construire(t, R(3000), MESURES).X;
  const a = ML.modeles.entrainer({ type: 'arbre', max_depth: 3, random_state: 0 }, X, y);
  const b = ML.modeles.entrainer({ type: 'arbre', max_depth: 3, random_state: 0 }, X, y);
  assert.equal(a.profondeur, 3);
  assert.deepEqual(a.predireProba(X), b.predireProba(X));
  assert.ok(Math.abs(a.importances.reduce((s, v) => s + v, 0) - 1) < 1e-12);
});

test('forêt : même graine, mêmes probabilités ; graines différentes, forêts différentes', () => {
  const t = ML.donnees.jeu('semaine1'), y = ML.donnees.colonne(t, 'est_bot');
  const X = ML.prep.construire(t, R(3000), MESURES).X;
  const f = (g) => ML.modeles.entrainer({ type: 'foret', n_estimators: 10, random_state: g }, X, y).predireProba(X);
  assert.deepEqual(f(0), f(0));
  assert.notDeepEqual(f(0), f(1));
});

test('logistique : la régularisation C rétrécit les coefficients', () => {
  const t = ML.donnees.jeu('semaine1'), y = ML.donnees.colonne(t, 'est_bot');
  const X = ML.prep.ajuster(['standard'], ML.prep.construire(t, R(3000), MESURES).X).X;
  const n = (C) => ML.modeles.entrainer({ type: 'logistique', C }, X, y).coefficients.reduce((s, v) => s + v * v, 0);
  assert.ok(n(0.01) < n(1) && n(1) < n(100));
});

test('kNN : vote des k plus proches, distance euclidienne', () => {
  const m = ML.modeles.entrainer({ type: 'knn', k: 3 }, [[0], [1], [2], [10], [11]], [0, 0, 0, 1, 1]);
  assert.deepEqual(ML.modeles.predire(m, [[0.5], [10.5]]), [0, 1]);
});

test('k-means avec centres donnés, DBSCAN : bruit à -1', () => {
  const X = [[0, 0], [0, 1], [10, 10], [10, 11], [50, 50]];
  const km = ML.clustering.kmeans(X.slice(0, 4), { k: 2, init: [[0, 0], [10, 10]] });
  assert.deepEqual(km.labels, [0, 0, 1, 1]);
  assert.deepEqual(km.centres, [[0, 0.5], [10, 10.5]]);
  const db = ML.clustering.dbscan(X, { eps: 1.5, min_samples: 2 });
  assert.deepEqual(db.labels, [0, 0, 1, 1, -1]);
});

test('PSI et KS sur des cas simples', () => {
  assert.equal(ML.derive.psi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5), 0);
  const k = ML.derive.ks([1, 2, 3, 4], [5, 6, 7, 8]);
  assert.equal(k.statistique, 1);
  assert.ok(Math.abs(k.p - 0.028571428571428577) < 1e-12, String(k.p));
});

test('pipeline : validation croisée sur l\'entraînement, test caché à part', () => {
  const r = ML.pipeline.executer({ donnees: { jeu: 'semaine1' }, colonnes: MESURES, modele: { type: 'arbre', max_depth: 3, random_state: 0 }, test: { part: 0.3, graine: 42 }, validation: { k: 5 } });
  assert.equal(r.rangs.entrainement.length, 2100);
  assert.equal(r.rangs.test.length, 900);
  assert.equal(r.vc.f1.plis ? r.vc.f1.plis.length : r.vc.plis.length, 5);
  assert.ok(r.test.f1 > 0.5);
});

test('lint : configuration incohérente repérée sans calcul', () => {
  const codes = (c) => ML.lint(c).map((l) => l.code);
  assert.deepEqual(ML.lint({ colonnes: MESURES, modele: { type: 'arbre', max_depth: 3 } }), []);
  assert.ok(codes({ colonnes: ['est_bot'] }).includes('ML_LINT_VERITE'));
  assert.ok(codes({ colonnes: ['inexistante'] }).includes('ML_LINT_COLONNE'));
  assert.ok(codes({ modele: { type: 'svm' } }).includes('ML_LINT_MODELE'));
  assert.ok(codes({ modele: { type: 'logistique', C: 0 } }).includes('ML_LINT_HYPER'));
  assert.ok(codes({ regles: [{ colonne: 'clics_par_min', sens: '~', seuil: 1 }] }).includes('ML_LINT_REGLE'));
  assert.ok(codes({ seuil: 2 }).includes('ML_LINT_SEUIL'));
  assert.ok(codes({ preparation: ['robust'] }).includes('ML_LINT_PREPARATION'));
  assert.ok(codes({ transformations: [{ type: 'log', colonne: 'clics_par_min' }] }).includes('ML_LINT_TRANSFORMATION'));
  assert.ok(codes({ clustering: { algo: 'hdbscan' } }).includes('ML_LINT_MODELE'));
  assert.ok(codes({ regles_alerte: [{ signal: 'part-bot' }] }).includes('ML_LINT_ALERTE'));
  assert.ok(codes({ modele: { type: 'foret', n_estimators: 1000 } }).includes('ML_LINT_TAILLE'));
  assert.ok(codes(42).includes('ML_LINT_FORME'));
});

test('calcul : nombres saisis à la française, pourcentages, « indéfinie »', () => {
  const L = ML.calc.lireNombre;
  assert.equal(L('0,484'), 0.484); assert.equal(L('48,4 %'), 0.484); assert.equal(L('indéfinie'), 'indefinie'); assert.equal(L(''), null);
});

test('seuil : bot si proba > seuil (strict), comme predict de scikit-learn', () => {
  /* Une feuille à 0,5 pile : x = 0 est une fois humain, une fois bot. */
  const m = ML.modeles.entrainer({ type: 'arbre', random_state: 0 }, [[0], [0], [1]], [0, 1, 1]);
  assert.deepEqual(m.predireProba([[0]]), [0.5]);
  assert.deepEqual(ML.modeles.predire(m, [[0], [1]]), [0, 1]);
  assert.deepEqual(ML.modeles.predire(m, [[0], [1]], 0.5), [0, 1]);
  assert.deepEqual(ML.modeles.predire(m, [[0], [1]], 0.4), [1, 1]);
  assert.equal(ML.modeles.classer(0.5, 0.5), 0);
  assert.deepEqual(ML.metriques.balayageSeuil([0, 1], [0.5, 0.9], [0.5]).map((r) => [r.vp, r.fp]), [[1, 0]]);
  /* Scène m3-matrice en semaine 1 (70/30) : la session à 0,5 compte comme humaine. */
  const spec = { type: 'matrice-seuil', donnees: 'semaine1', modele: { type: 'arbre', max_depth: 4, entraine_sur: 1, colonnes: MESURES }, curseurs: [{ param: 'seuil', valeur: 0.5 }] };
  const r = ML.scene.calculer(spec);
  assert.deepEqual(r.matrice, [[859, 5], [1, 35]]);
});

test('revele avec un texte : les chiffres sont voilés jusqu\'à l\'appui', () => {
  const spec = { type: 'matrice-seuil', donnees: ['semaine1', 'semaine2'], semaine: 2, modele: { type: 'arbre', max_depth: null, entraine_sur: 1, colonnes: MESURES }, revele: { bouton: 'Qui passe ?', texte: 'x' } };
  const avant = ML.scene.calculer(spec);
  assert.equal(avant.matrice, null); assert.equal(avant.scores, null);
  assert.ok(avant.voile.includes('matrice'));
  const apres = ML.scene.calculer(spec, null, { revele: true });
  assert.deepEqual(apres.matrice, [[2812, 7], [168, 13]]);
  assert.equal(apres.voile, undefined);
});

test('revele sur une chronique : seules les clés tirées des étiquettes sont voilées', () => {
  const spec = { type: 'courbe', mesure: 'chronique', donnees: ['semaine1', 'semaine2'], x: 'linearite_souris', series: ['psi', 'part_bot', 'rappel'],
    modele: { type: 'foret', n_estimators: 200, min_samples_leaf: 3, entraine_sur: 1, colonnes: MESURES.concat(['regularite']) },
    curseurs: [{ param: 'seuil_alerte', valeur: 0.25 }], revele: { bouton: 'b', texte: 'x' } };
  const avant = ML.scene.calculer(spec), apres = ML.scene.calculer(spec, null, { revele: true });
  assert.deepEqual(avant.voile.sort(), ['jours.bots', 'jours.rappel']);
  assert.equal(avant.jours.length, 7);
  avant.jours.forEach((j, i) => {
    assert.equal(j.bots, null); assert.equal(j.rappel, null);
    assert.equal(j.psi, apres.jours[i].psi); assert.equal(j.part_bot, apres.jours[i].part_bot); assert.equal(j.sessions, apres.jours[i].sessions);
    assert.equal(typeof j.psi, 'number'); assert.equal(typeof j.part_bot, 'number');
  });
  assert.deepEqual(avant.alertes, apres.alertes);
  assert.equal(avant.alertes.length, 3);
  assert.ok(apres.jours.every((j) => typeof j.rappel === 'number' && typeof j.bots === 'number'));
  /* Sans série rappel, aucune clé rappel n'apparaît, même à null. */
  const sansRappel = ML.scene.calculer(Object.assign({}, spec, { series: ['psi', 'part_bot'] }));
  assert.ok(sansRappel.jours.every((j) => !('rappel' in j)));
  assert.deepEqual(sansRappel.voile, ['jours.bots']);
});

test('données au format colonnaire réduit : regularite et jour se reconstruisent', () => {
  const t = ML.donnees.jeu('semaine1');
  const garder = ['semaine', 'est_bot', 'profil', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'debut'];
  const json = { format: 'colonnes', source: 'semaine1', n: t.lignes.length, colonnes: {} };
  garder.forEach((c) => { json.colonnes[c] = t.lignes.map((l) => l[t.index[c]]); });
  const tc = ML.donnees.table(json);
  assert.deepEqual(ML.donnees.colonne(tc, 'regularite'), ML.donnees.colonne(t, 'regularite'));
  assert.deepEqual(ML.donnees.colonne(tc, 'jour'), ML.donnees.colonne(t, 'jour'));
  /* Une scène qui lit regularite tourne sur ce jeu passé par la page. */
  const r = ML.scene.calculer({ type: 'histogramme', donnees: 'semaine1', x: 'regularite' }, { semaine1: json });
  assert.equal(r.n, 3000);
});
