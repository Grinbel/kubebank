'use strict';
/* Fonctions exposées pour l'interface et plis du protocole temporel. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ML, MESURES, evaluer } = require('./helpers.js');

test('internes.probasSeuil : le modèle du mode probabilité, les probabilités du jeu nommé', () => {
  const ex = { id: 'p', type: 'seuil', donnees: { jeu: 'botgen' },
    jeux: { entrainement: { semaines: [1], moitie: { numero: 1, graine: 0 } }, validation: { semaines: [1], moitie: { numero: 2, graine: 0 } } },
    depart: { seuil_probabilite: 0.5, colonnes: MESURES, modele: { type: 'foret', n_estimators: 20, min_samples_leaf: 3 } } };
  const cfg = ex.depart, r = ML.exercise.internes.probasSeuil(ex, cfg, 'validation');
  const J = ML.exercise.internes.jeuxSeuil(ex, ML.donnees.jeu('botgen'));
  assert.deepEqual(r.rangs, J('validation'));
  /* Mêmes probabilités qu'un entraînement direct (random_state 0). */
  const t = ML.donnees.jeu('botgen'), y = ML.donnees.colonne(t, 'est_bot'), tr = J('entrainement');
  const m = ML.modeles.entrainer(Object.assign({ random_state: 0 }, cfg.modele), ML.prep.construire(t, tr, MESURES).X, tr.map((i) => y[i]));
  assert.deepEqual(r.probas, m.predireProba(ML.prep.construire(t, r.rangs, MESURES).X));
  assert.deepEqual(r.etiquettes, r.rangs.map((i) => y[i]));
  /* Et le verdict de l'exercice s'appuie sur ces probabilités, au seuil strict. */
  const s = ML.metriques.scores(r.etiquettes, r.probas.map((q) => (q > 0.5 ? 1 : 0)));
  const v = evaluer(Object.assign({ objectifs: [{ id: 'b', type: 'attrape-min', jeu: 'validation', part: 0 }] }, ex), null);
  assert.equal(v.objectifs[0].constat.startsWith(s.bots_attrapes + ' bots attrapés'), true);
  /* Spec par défaut : forêt de 100 arbres, min_samples_leaf 3. */
  const d = ML.exercise.internes.probasSeuil({ id: 'q', donnees: { jeu: 'botgen' }, jeux: ex.jeux }, {}, 'validation');
  const md = ML.modeles.entrainer({ type: 'foret', n_estimators: 100, min_samples_leaf: 3, random_state: 0 }, ML.prep.construire(t, tr, MESURES).X, tr.map((i) => y[i]));
  assert.deepEqual(d.probas, md.predireProba(ML.prep.construire(t, d.rangs, MESURES).X));
});

test('surveillance : mesures.jours porte sonnent, un booléen par règle d\'alerte', () => {
  const ex = { id: 'surv', type: 'surveillance', donnees: { jeu: 'botgen' },
    depart: { colonnes: MESURES.concat(['regularite']), modele: { type: 'foret', n_estimators: 30, min_samples_leaf: 3 },
      regles_alerte: [{ signal: 'linearite_souris', statistique: 'psi', seuil: 0.02 }, { signal: 'clics_par_min', statistique: 'psi', seuil: 10 }] },
    objectifs: [{ type: 'silence-en', jours: [6, 8] }] };
  const v = evaluer(ex, null);
  assert.ok(v.mesures.jours.length > 0);
  v.mesures.jours.forEach((j) => {
    assert.equal(j.sonnent.length, 2);
    j.sonnent.forEach((b, i) => assert.equal(b, j.signaux[i] !== null && j.signaux[i] !== undefined && j.signaux[i] > ex.depart.regles_alerte[i].seuil));
    assert.equal(j.alerte, j.sonnent.some(Boolean));
    assert.equal(j.sonnent[1], false);
  });
});

test('protocole temporel : les plis affichés sont des blocs contigus dans l\'ordre de debut', () => {
  const ex = { id: 'temps', type: 'protocole', donnees: { jeu: 'botgen', semaines: [1] }, depart: { protocole: { decoupage: 'temporel', k: 5 } },
    objectifs: [{ type: 'plis-avec-bots' }] };
  const v = evaluer(ex, null), t = ML.donnees.jeu('botgen');
  const rangs = ML.pipeline.selection(t, { semaines: [1] }), deb = ML.donnees.colonne(t, 'debut'), y = ML.donnees.colonne(t, 'est_bot');
  const ord = ML.util.argsortStable(rangs.map((r) => deb[r]));
  const attendu = [0, 0, 0, 0, 0];
  ord.forEach((i, pos) => { attendu[Math.floor(pos / (rangs.length / 5))] += y[rangs[i]]; });
  assert.deepEqual(v.mesures.bots_par_pli, attendu);
  /* Différent du découpage au hasard. */
  const h = evaluer(Object.assign({}, ex, { depart: { protocole: { decoupage: 'hasard', k: 5 } } }), null);
  assert.notDeepEqual(v.mesures.bots_par_pli, h.mesures.bots_par_pli);
});
