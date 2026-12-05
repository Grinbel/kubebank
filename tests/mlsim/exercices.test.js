'use strict';
/* Le contrat que tools/check_labo.mjs impose aux modules (départ en échec localisé, solution
 * qui réussit, erreurs typiques avec leur code et leur « ou », indices sans valeur de la
 * solution), rejoué sur les exemples ; puis verifierModule et les scènes. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ML, core, MESURES } = require('./helpers.js');
const exemples = require('./exemples.js');

const pub = core.publier(exemples);
const evaluer = (i, rep) => ML.exercise.evaluate(pub.exercices[i], rep, { moduleId: exemples.id, core });
function secrets(ex) {
  const out = new Set();
  const f = core.feuilles(ex.solution);
  Object.keys(f).forEach((k) => { const v = core.canon(f[k]); if (v && !['oui', 'non', 'true', 'false'].includes(v) && !/^\d$/.test(v)) out.add(v); });
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') Object.values(o).forEach(walk);
    else if (o !== null && o !== undefined) String(o).split(/[\s,;=]+/).forEach((t) => { if (/^\d{2,}$/.test(t)) out.add(t); });
  };
  if (ex.solution && ex.solution.modifications) walk(ex.solution.modifications);
  return out;
}

test('le module d\'exemple passe verifierModule', () => {
  assert.deepEqual(ML.exercise.verifierModule(exemples), []);
  assert.deepEqual(ML.exercise.types.slice().sort(), ['calcul', 'clustering', 'deploiement', 'ordre', 'protocole', 'reglage', 'seuil', 'selection-features', 'surveillance'].sort());
  assert.deepEqual([...new Set(exemples.exercices.map((e) => e.type))].sort(), ML.exercise.types.slice().sort(), 'un exemple par type');
});

exemples.exercices.forEach((ex, i) => {
  test('contrat check_labo : ' + ex.id + ' [' + ex.type + ']', () => {
    assert.equal(pub.exercices[i].solution, undefined, 'la solution n\'est pas publiée');
    const v0 = evaluer(i, null);
    assert.equal(v0.ok, false, 'le départ échoue');
    assert.ok(v0.diagnostic && v0.diagnostic.code && Object.keys(v0.diagnostic.ou).length > 1, 'diagnostic localisé au départ');
    const vs = evaluer(i, ex.solution);
    assert.equal(vs.ok, true, 'la solution réussit : ' + JSON.stringify(vs.objectifs.map((o) => [o.id, o.ok, o.constat])));
    assert.deepEqual((vs.lint || []).filter((l) => l.gravite === 'erreur'), []);
    const s = secrets(ex), indices = [].concat(v0.diagnostic.indices);
    (ex.erreurs_typiques || []).forEach((err) => {
      const v = evaluer(i, err.reponse);
      assert.equal(v.ok, false, err.nom);
      assert.equal(v.diagnostic.code, err.code, err.nom + ' : ' + v.diagnostic.constat);
      Object.entries(err.ou || {}).forEach(([k, val]) => assert.equal(String(v.diagnostic.ou[k]), String(val), err.nom + ' ou.' + k));
      indices.push(...v.diagnostic.indices);
    });
    indices.forEach((t) => s.forEach((val) => assert.ok(!core.canon(t).includes(val), 'indice qui contient « ' + val + ' » : ' + t)));
  });
});

test('verifierModule signale les fautes d\'auteur', () => {
  const m = (ex) => ML.exercise.verifierModule({ id: 'm', exercices: [Object.assign({ id: 'e', titre: 't', consigne: 'c' }, ex)] });
  assert.match(m({ type: 'magie' })[0], /type d'exercice inconnu/);
  assert.match(m({ type: 'seuil', objectifs: [{ type: 'deviner' }], depart: {} }).join(), /objectif « deviner » inconnu/);
  assert.match(m({ type: 'reglage', depart: {} }).join(), /aucun objectif/);
  assert.match(m({ type: 'calcul', champs: [{ id: 'a', question: 'metrique', entree: { matrice: { vp: 1, fp: 1, fn: 0, vn: 2 }, nom: 'precision' } }], solution: { a: '0,9' } }).join(), /ne correspond pas au calcul/);
  assert.match(m({ type: 'calcul', champs: [{ id: 'a', question: 'astrologie' }] }).join(), /question inconnue/);
  assert.match(m({ type: 'ordre', elements: ['a', 'b'], solution: ['a', 'b'] }).join(), /déjà affichés dans l'ordre/);
  assert.match(m({ type: 'ordre', elements: ['a', 'b'], solution: ['a', 'c'] }).join(), /ne reprend pas exactement/);
  assert.match(m({ type: 'deploiement', objectifs: [{ type: 'charge-sans-avertissement' }], depart: { entrainement: { 'scikit-learn': '1.9.1' }, service: { 'scikit-learn': '0.24', numpy: '1', python: '3' } }, solution: { modifications: {} } }).join(), /non relevée dans le labo/);
  assert.match(m({ type: 'reglage', objectifs: [{ type: 'vc-min', valeur: 0.5 }], depart: { colonnes: ['est_bot'] } }).join(), /état de départ/);
});

test('modifications : chemins autorisés avec jokers, fusion par index de liste', () => {
  const ex = { depart: { regles: [{ colonne: 'a', seuil: 1 }, { colonne: 'b', seuil: 2 }] }, modifiable: ['regles.*.seuil'] };
  const c = ML.exercise.configuration(ex, { modifications: { regles: { 1: { seuil: 5 } } } });
  assert.deepEqual(c.interdits, []);
  assert.deepEqual(c.config.regles, [{ colonne: 'a', seuil: 1 }, { colonne: 'b', seuil: 5 }]);
  assert.deepEqual(ML.exercise.configuration(ex, { modifications: { regles: { 0: { colonne: 'z' } } } }).interdits, ['regles.0.colonne']);
});

const SPECS = {
  histogramme: { type: 'histogramme', donnees: ['semaine1', 'semaine2'], x: 'clics_par_min', semaine: [1, 2], couleur: 'est_bot', cote: 'droite', curseurs: [{ param: 'seuil', valeur: 40 }] },
  'nuage-2d': { type: 'nuage-2d', donnees: ['semaine1', 'semaine2'], x: 'intervalle_moyen_ms', y: 'intervalle_ecart_type_ms', log: ['x', 'y'], semaine: [1, 2], couleur: 'profil' },
  'frontiere-2d': { type: 'frontiere-2d', donnees: 'semaine1', x: 'clics_par_min', y: 'linearite_souris', normalisation: 'standard', modele: { type: 'logistique' } },
  'clusters-2d': { type: 'clusters-2d', donnees: 'semaine2', x: 'clics_par_min', y: 'linearite_souris', normalisation: 'standard', modele: { type: 'dbscan', eps: 0.15, min_samples: 10, colonnes: MESURES } },
  'matrice-seuil': { type: 'matrice-seuil', donnees: ['semaine1', 'semaine2'], modele: { type: 'arbre', max_depth: 4, entraine_sur: 1, colonnes: MESURES }, semaine: [1, 2], curseurs: [{ param: 'seuil', valeur: 0.5 }] },
  courbe: { type: 'courbe', mesure: 'validation', donnees: 'semaine1', modele: { type: 'arbre', colonnes: MESURES }, balayage: { param: 'max_depth', valeurs: [1, 3, null] } },
  derive: { type: 'derive', donnees: ['semaine1', 'semaine2'], x: 'linearite_souris', reference: 1, curseurs: [{ param: 'tranches', valeur: 10 }] },
  'vue-3d': { type: 'vue-3d', donnees: 'semaine2', x: 'intervalle_moyen_ms', y: 'intervalle_ecart_type_ms', z: 'linearite_souris', normalisation: 'standard', couleur: ['aucune', 'profil'] },
  barres: { type: 'barres', donnees: 'semaine1', modeles: [{ type: 'foret', n_estimators: 20, libelle: 'forêt', colonnes: MESURES }], importance: 'impurete' }
};

test('chaque type de scène du contrat se calcule', () => {
  assert.deepEqual(Object.keys(SPECS).sort(), ML.scene.types.slice().sort());
  Object.entries(SPECS).forEach(([type, spec]) => {
    const r = ML.scene.calculer(spec);
    assert.ok(r && typeof r === 'object', type);
  });
});

test('scènes : chiffres du registre (règle > 40, logistique 0.833, 45 furtifs, PSI 0.237)', () => {
  const h = ML.scene.calculer(SPECS.histogramme);
  assert.deepEqual([h.bilan.vp, h.bilan.fp, h.bilan.fn], [106, 48, 15]);
  const f = ML.scene.calculer(SPECS['frontiere-2d']);
  assert.ok(Math.abs(f.panneaux[0].scores.test.f1 - 0.833) < 0.0005);
  const c = ML.scene.calculer(SPECS['clusters-2d']);
  assert.deepEqual(c.composition['0'], { bot_furtif: 45 });
  const d = ML.scene.calculer(SPECS.derive);
  assert.ok(Math.abs(d.psi - 0.237) < 0.0005);
});

test('scènes : l\'état (curseur, semaine) change le calcul ; même état, même résultat', () => {
  const s = SPECS.histogramme;
  const e = ML.scene.etatInitial(s);
  const a = ML.scene.calculer(s, null, e);
  const b = ML.scene.calculer(s, null, Object.assign({}, e, { curseurs: { seuil: 60 } }));
  assert.notDeepEqual(a.bilan, b.bilan);
  assert.deepEqual(ML.scene.calculer(s, null, e).bilan, a.bilan);
});
