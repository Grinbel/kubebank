'use strict';
/* Fabriques partagées par les tests du moteur ML. */
const ML = require('../../theme/sim/ml/engine.js');
const core = require('../../theme/sim/core.js');

const MESURES = ML.donnees.MESURES;

/* Publie un exercice seul comme build.py (empreintes, sans solution) et l'évalue. */
function evaluer(ex, reponse, jeux) {
  const mod = { id: 'test-ml', exercices: [ex] };
  const pex = core.publier(mod).exercices[0];
  return ML.exercise.evaluate(pex, reponse === undefined ? null : reponse, { moduleId: mod.id, core, jeux });
}
/* Une table en colonnes construite à partir d'une semaine, avec des colonnes remplacées. */
function semaineModifiee(n, remplace) {
  const t = ML.donnees.jeu('semaine' + n);
  const colonnes = {};
  t.colonnes.forEach((c, j) => { colonnes[c] = t.lignes.map((l) => l[j]); });
  Object.keys(remplace || {}).forEach((c) => { colonnes[c] = remplace[c](colonnes[c], colonnes); });
  return { format: 'colonnes', n: t.lignes.length, colonnes };
}

module.exports = { ML, core, MESURES, evaluer, semaineModifiee };
