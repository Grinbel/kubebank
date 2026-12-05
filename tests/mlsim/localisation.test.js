'use strict';
/* Où un diagnostic d'exercice pointe : la règle à bouger dans un « et » ou un « ou » de règles,
 * et le genre d'un champ dont le type d'erreur n'est pas de genre champ. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluer } = require('./helpers.js');

function exSeuil(connecteur, regles, objectifs) {
  return {
    id: 'loc-' + connecteur, titre: 't', type: 'seuil', consigne: 'c', donnees: { jeu: 'botgen' },
    depart: { regles, connecteur }, modifiable: ['regles.0.seuil', 'regles.1.seuil'], objectifs,
    solution: { modifications: {} }
  };
}

test('seuil « et » : le diagnostic désigne le goulot, pas la règle inutile', () => {
  /* Règle 0 trop stricte (attrape peu), règle 1 inutile (attrape tout le monde). */
  const ex = exSeuil('et', [{ colonne: 'clics_par_min', sens: '>', seuil: 80 }, { colonne: 'linearite_souris', sens: '>=', seuil: 0 }],
    [{ type: 'attrape-min', jeu: 'semaine:1', part: 0.85 }]);
  const v = evaluer(ex, null);
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'seuil-compromis');
  assert.equal(v.diagnostic.ou.curseur, 'regle:0');
  assert.equal(v.diagnostic.ou.cote, 'trop-haut');
});

test('seuil « ou » : le diagnostic désigne la règle qui bloque le plus d\'humains', () => {
  /* Règle 0 juste, règle 1 trop lâche (bloque beaucoup d'humains). */
  const ex = exSeuil('ou', [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }, { colonne: 'intervalle_moyen_ms', sens: '<', seuil: 3000 }],
    [{ type: 'bloque-max', jeu: 'semaine:1', part: 0.05 }]);
  const v = evaluer(ex, null);
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'seuil-compromis');
  assert.equal(v.diagnostic.ou.curseur, 'regle:1');
  assert.equal(v.diagnostic.ou.cote, 'trop-haut');
});

test('seuil « et », humains bloqués : resserrer la règle qui bloque le plus d\'humains', () => {
  /* Règle 1 inutile (bloque tout le monde) : c'est elle qui ne filtre rien. */
  const ex = exSeuil('et', [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }, { colonne: 'linearite_souris', sens: '>', seuil: 0 }],
    [{ type: 'bloque-max', jeu: 'semaine:1', part: 0.005 }]);
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'seuil-compromis');
  assert.deepEqual([v.diagnostic.ou.curseur, v.diagnostic.ou.cote], ['regle:1', 'trop-bas']);
});

test('seuil « ou », bots manqués : desserrer la règle qui attrape le moins de bots', () => {
  /* Règle 1 n'attrape personne : c'est elle qui n'apporte rien à l'union. */
  const ex = exSeuil('ou', [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }, { colonne: 'linearite_souris', sens: '>', seuil: 1.5 }],
    [{ type: 'attrape-min', jeu: 'semaine:1', part: 0.95 }]);
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'seuil-compromis');
  assert.deepEqual([v.diagnostic.ou.curseur, v.diagnostic.ou.cote], ['regle:1', 'trop-haut']);
});

test('seuil-sens seulement si l\'autre sens sépare mieux : un seuil trop haut n\'est pas un sens faux', () => {
  /* L01, deux règles en ET, linearite_souris > 0,95 : seule, elle attrape 14 % des bots et bloque
   * 14,6 % des humains, mais vers le haut elle sépare bien mieux que vers le bas. */
  const ex = exSeuil('et', [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }, { colonne: 'linearite_souris', sens: '>', seuil: 0.95 }],
    [{ type: 'erreurs-max', jeu: 'semaine:1', n: 30 }]);
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'seuil-compromis');
  assert.deepEqual([v.diagnostic.ou.curseur, v.diagnostic.ou.cote], ['regle:1', 'trop-haut']);
  /* Le vrai sens faux reste reconnu. */
  const ex2 = exSeuil('et', [{ colonne: 'clics_par_min', sens: '<=', seuil: 40 }], [{ type: 'attrape-min', jeu: 'semaine:1', part: 0.85 }]);
  assert.equal(evaluer(ex2, null).diagnostic.type, 'seuil-sens');
});

test('connecteur : OU au lieu de ET, quand aucune position des curseurs ne tient l\'objectif', () => {
  const ex = exSeuil('ou', [{ colonne: 'clics_par_min', sens: '>', seuil: 37.5 }, { colonne: 'linearite_souris', sens: '>', seuil: 0.8 }],
    [{ type: 'erreurs-max', jeu: 'semaine:1', n: 30 }]);
  ex.modifiable.push('connecteur');
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.code, 'ML_CONNECTEUR_INADAPTE');
  assert.deepEqual(v.diagnostic.ou, { genre: 'seuil', champ: 'connecteur' });
  assert.equal(evaluer(ex, { modifications: { connecteur: 'et' } }).ok, true);
  /* Connecteur non modifiable : pas de diagnostic du connecteur. */
  ex.modifiable = ['regles.0.seuil', 'regles.1.seuil'];
  assert.notEqual(evaluer(ex, null).diagnostic.code, 'ML_CONNECTEUR_INADAPTE');
});

test('champ dont l\'erreur est de genre colonne : ou.genre suit le catalogue', () => {
  const ex = {
    id: 'loc-champ', titre: 't', type: 'calcul', consigne: 'c',
    champs: [
      { id: 's2', libelle: 'x', question: 'prediction', saisie: 'choix', type_erreur: 'colonne-fragile',
        entree: { configuration: { donnees: { jeu: 'botgen', semaines: [2] }, modele: { type: 'regles', regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }] }, test: null },
          chemin: 'entrainement.bots_attrapes', choix: [{ id: 'q1', min: 0, max: 45 }, { id: 'q4', min: 136, max: 181 }] } },
      { id: 'libre', libelle: 'y', question: 'libre', type_erreur: 'colonne-fragile', ou: { groupe: 'retenues' } },
      { id: 'tx', libelle: 'z', question: 'metrique', entree: { matrice: { vp: 15, fp: 16, fn: 166, vn: 2803 }, nom: 'precision' } }
    ],
    solution: { s2: 'q1', libre: 'oui', tx: '0,484' }
  };
  let v = evaluer(ex, { s2: 'q4', libre: 'oui', tx: '0,484' });
  assert.deepEqual(v.diagnostic.ou, { genre: 'colonne', id: 's2' });
  v = evaluer(ex, { s2: 'q1', libre: 'non', tx: '0,484' });
  assert.deepEqual(v.diagnostic.ou, { genre: 'colonne', id: 'libre', groupe: 'retenues' });
  /* Un type de genre champ garde le genre champ. */
  v = evaluer(ex, { s2: 'q1', libre: 'oui', tx: '0,9' });
  assert.deepEqual(v.diagnostic.ou, { genre: 'champ', id: 'tx' });
});
