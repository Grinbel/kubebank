'use strict';
/* Diagnostics des exercices « reglage » et « protocole » : sens de C, seuil ou capacité,
 * métrique de l'objectif manqué, fautes de protocole, catégorie inconnue sans plantage. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluer, MESURES } = require('./helpers.js');

const L52 = (objs) => ({
  id: 'sens-c', titre: 't', type: 'reglage', consigne: 'c',
  donnees: { jeu: 'botgen', semaines: [1], jours: [2, 5] },
  depart: { colonnes: MESURES, transformations: [{ type: 'one-hot', colonne: 'heure' }], preparation: ['standard'], modele: { type: 'logistique', C: 10000 } },
  modifiable: ['modele.C'], objectifs: objs, solution: { modifications: { modele: { C: 3 } } }
});
const OBJ52 = [{ id: 'e', type: 'ecart-max', metrique: 'f1', valeur: 0.05 }, { id: 'v', type: 'vc-min', metrique: 'f1', valeur: 0.8 }];
const C = (c) => ({ modifications: { modele: { C: c } } });

test('reglage, sens de C : mauvais sens depuis un sur-apprentissage, sous-apprentissage si C descend trop', () => {
  assert.equal(evaluer(L52(OBJ52), null).diagnostic.type, 'surapprentissage');
  /* C monte depuis C = 10000 (sur-apprentissage) : mauvais sens. */
  assert.equal(evaluer(L52(OBJ52), C(1e5)).diagnostic.type, 'sens-de-c');
  /* C descend, dans le bon sens, trop loin : le diagnostic est le sous-apprentissage. */
  const v = evaluer(L52(OBJ52), C(0.001));
  assert.equal(v.diagnostic.type, 'sousapprentissage');
  assert.equal(v.diagnostic.ou.nom, 'C');
  assert.equal(v.diagnostic.ou.sens, 'trop-contraint');
});

const L56 = (modifiable) => ({
  id: 'seuil-ou-capacite', titre: 't', type: 'reglage', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
  depart: { colonnes: MESURES, modele: { type: 'foret', n_estimators: 200, min_samples_leaf: 3 } }, modifiable,
  objectifs: [{ id: 'p', type: 'vc-min', metrique: 'precision', valeur: 0.85 }, { id: 'r', type: 'vc-min', metrique: 'rappel', valeur: 0.95 }],
  solution: { modifications: {} }
});

/* Copie de L05 ponderer-ou-deplacer-le-seuil : forêt 50 arbres, rappel 0,93 et précision 0,90
 * en validation croisée. Sur les probabilités hors pli, les seuils de 0,21 à 0,36 tiennent les
 * deux objectifs ; avec class_weight balanced, aucun seuil ne les tient. */
const L05 = (modifiable) => ({
  id: 'l05', titre: 't', type: 'reglage', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
  depart: { colonnes: MESURES, modele: { type: 'foret', n_estimators: 50, min_samples_leaf: 3, class_weight: null }, seuil: 0.5 },
  modifiable,
  objectifs: [{ id: 'r', type: 'vc-min', metrique: 'rappel', valeur: 0.93 }, { id: 'p', type: 'vc-min', metrique: 'precision', valeur: 0.9 }],
  solution: { modifications: { seuil: 0.3 } }
});
const MOD05 = ['modele.class_weight', 'seuil'];

test('reglage : seuil à peine baissé (0,4) → seuil-compromis trop-haut, sur les probabilités hors pli', () => {
  for (const s of [0.4, 0.45, 0.5]) {
    const v = evaluer(L05(MOD05), { modifications: { seuil: s } });
    assert.equal(v.diagnostic.type, 'seuil-compromis', 'seuil ' + s);
    assert.deepEqual([v.diagnostic.ou.curseur, v.diagnostic.ou.cote], ['seuil', 'trop-haut'], 'seuil ' + s);
  }
  assert.equal(evaluer(L05(MOD05), { modifications: { seuil: 0.3 } }).ok, true);
});

test('reglage : 0,15 et 0,2 donnent le même diagnostic, trop-bas', () => {
  for (const s of [0.15, 0.2]) {
    const v = evaluer(L05(MOD05), { modifications: { seuil: s } });
    assert.equal(v.diagnostic.type, 'seuil-compromis', 'seuil ' + s);
    assert.equal(v.diagnostic.ou.cote, 'trop-bas', 'seuil ' + s);
  }
});

test('reglage : avec class_weight balanced, aucun seuil ne tient les objectifs → pas de seuil-compromis', () => {
  for (const s of [0.1, 0.2, 0.3, 0.4, 0.5]) {
    const v = evaluer(L05(MOD05), { modifications: { modele: { class_weight: 'balanced' }, seuil: s } });
    assert.equal(v.ok, false);
    assert.notEqual(v.diagnostic.type, 'seuil-compromis', 'seuil ' + s);
  }
  /* Seuil non réglable : jamais de seuil-compromis. */
  assert.notEqual(evaluer(L05(['modele.class_weight']), null).diagnostic.type, 'seuil-compromis');
});

test('reglage : objectif-non-atteint nomme la métrique de l\'objectif manqué', () => {
  /* Au seuil 0,2 : précision tenue, rappel de validation 0,941 < 0,95, apprentissage 0,979. */
  const v = evaluer(L56(['seuil']), { modifications: { seuil: 0.2 } });
  assert.equal(v.diagnostic.type, 'objectif-non-atteint');
  assert.equal(v.diagnostic.ou.nom, 'rappel');
});

test('reglage : une catégorie inconnue dans le test rend un diagnostic, pas une exception', () => {
  const ex = { id: 'cat', titre: 't', type: 'reglage', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1], echantillon: { taille: 400, graine: 0 } },
    depart: { colonnes: MESURES, transformations: [{ type: 'one-hot', colonne: 'heure' }], modele: { type: 'arbre', max_depth: 3 } },
    modifiable: ['modele.max_depth'], objectifs: [{ id: 'v', type: 'vc-min', metrique: 'f1', valeur: 0.5 }], solution: { modifications: {} } };
  const v = evaluer(ex, null);
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'categorie-inconnue');
  assert.equal(v.diagnostic.ou.genre, 'pipeline');
  assert.equal(v.diagnostic.ou.colonne, 'heure');
  /* handle_unknown="ignore" : la transformation le demande, l'exécution passe. */
  const ex2 = JSON.parse(JSON.stringify(ex)); ex2.depart.transformations[0].inconnues = 'ignorer';
  const v2 = evaluer(ex2, null);
  assert.ok(v2.mesures && v2.mesures.vc.f1.validation >= 0);
});

const L54 = (objectifs) => ({
  id: 'test-deux-fois', titre: 't', type: 'protocole', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
  depart: { protocole: { reglage_sur: 'test', evaluation_sur: 'test' } }, modifiable: ['protocole.reglage_sur', 'protocole.evaluation_sur'],
  objectifs, solution: { modifications: { protocole: { reglage_sur: 'validation', evaluation_sur: 'test' } } }
});
const P = (r, e) => ({ modifications: { protocole: { reglage_sur: r, evaluation_sur: e } } });

test('protocole : régler sur l\'entraînement et finir sur la validation du réglage sont des fautes', () => {
  const ex = L54([{ id: 's', type: 'sans-contamination' }]);
  assert.equal(evaluer(ex, null).diagnostic.type, 'test-reutilise');
  let v = evaluer(ex, P('entrainement', 'test'));
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'evalue-sur-entrainement');
  assert.deepEqual([v.diagnostic.ou.genre, v.diagnostic.ou.etape, v.diagnostic.ou.jeu], ['protocole', 'reglage', 'entrainement']);
  v = evaluer(ex, P('validation', 'validation'));
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'test-reutilise');
  assert.deepEqual([v.diagnostic.ou.etape, v.diagnostic.ou.jeu], ['evaluation-finale', 'validation']);
  assert.equal(evaluer(ex, P('validation', 'test')).ok, true);
  /* Sans objectif sans-contamination, la faute fait quand même échouer l'exercice. */
  const ex2 = L54([{ id: 'b', type: 'plis-avec-bots' }]);
  v = evaluer(ex2, P('entrainement', 'test'));
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'evalue-sur-entrainement');
});

test('reglage : un test caché consulté deux fois fait échouer l\'exercice', () => {
  const ex = { id: 'rendre', titre: 't', type: 'reglage', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
    depart: { colonnes: MESURES, modele: { type: 'arbre', max_depth: null } }, modifiable: ['modele.max_depth', 'rendu', 'consultations_test'],
    objectifs: [{ id: 'vc', type: 'vc-min', metrique: 'f1', valeur: 0.9 }, { id: 'test', type: 'test-min', metrique: 'f1', valeur: 0.9 }],
    solution: { modifications: { modele: { max_depth: 4 }, rendu: true, consultations_test: 1 } } };
  assert.equal(evaluer(ex, ex.solution).ok, true);
  const v = evaluer(ex, { modifications: { modele: { max_depth: 4 }, rendu: true, consultations_test: 2 } });
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'test-reutilise');
});
