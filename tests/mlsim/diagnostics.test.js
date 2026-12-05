'use strict';
/* Un test par code du catalogue de diagnostics : une réponse qui le déclenche, et les règles
 * communes (où non vide, trois indices, aucune valeur attendue dans les indices). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ML, MESURES, evaluer } = require('./helpers.js');

const VERSIONS = { python: '3.12.16', 'scikit-learn': '1.9.1', numpy: '2.5.5' };
const SHA = 'python@sha256:0123456789abcdef';
function deploiement(objectifs, depart, extra) {
  return Object.assign({
    id: 'dep', type: 'deploiement', objectifs, modifiable: ['*'],
    depart: Object.assign({ entrainement: Object.assign({ graine: 0 }, VERSIONS), service: Object.assign({ image: SHA, schema: true }, VERSIONS), artefact: 'pipeline', preparation: ['standard'], artefact_precedent: true }, depart || {})
  }, extra || {});
}
function protocole(objectifs, p, donnees) {
  return { id: 'pro', type: 'protocole', objectifs, modifiable: ['*'], donnees: Object.assign({ jeu: 'botgen', semaines: [1] }, donnees || {}), depart: { protocole: p } };
}
function reglage(objectifs, depart, extra) {
  return Object.assign({ id: 'reg', type: 'reglage', objectifs, modifiable: ['*'], donnees: { jeu: 'botgen', semaines: [1], test_cache: null }, depart: Object.assign({ colonnes: MESURES }, depart) }, extra || {});
}
function selection(objectifs, depart, extra) {
  return Object.assign({ id: 'sel', type: 'selection-features', objectifs, modifiable: ['*'], donnees: { jeu: 'botgen', semaines: [1], test_cache: null }, depart: Object.assign({ modele: { type: 'arbre', max_depth: 4 } }, depart) }, extra || {});
}
function clustering(objectifs, c, extra) {
  return { id: 'clu', type: 'clustering', objectifs, modifiable: ['*'], donnees: { jeu: 'botgen', semaines: [2] }, depart: Object.assign({ clustering: Object.assign({ mise_echelle: 'standard', colonnes: MESURES }, c) }, extra || {}) };
}
const SURV = { colonnes: MESURES.concat(['regularite']), modele: { type: 'foret', n_estimators: 30, min_samples_leaf: 3 } };
function surveillance(objectifs, depart) {
  return { id: 'sur', type: 'surveillance', objectifs, modifiable: ['*'], donnees: { jeu: 'botgen', reference: [2, 5] }, depart: Object.assign({}, SURV, depart) };
}
const MAT = { vp: 15, fp: 16, fn: 166, vn: 2803 };
function calcul(champs) { return { id: 'cal', type: 'calcul', champs }; }

/* code → [exercice, réponse, jeux, contrôle facultatif du « ou »] */
const CAS = {
  ML_SEUIL_SENS: () => [{ id: 's', type: 'seuil', donnees: { jeu: 'botgen' }, modifiable: ['*'], depart: { regles: [{ colonne: 'clics_par_min', sens: '<=', seuil: 40 }] }, objectifs: [{ type: 'attrape-min', jeu: 'semaine:1', part: 0.85 }] }, null],
  ML_SEUIL_COMPROMIS: () => [{ id: 's', type: 'seuil', donnees: { jeu: 'botgen' }, modifiable: ['*'], depart: { regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 10 }] }, objectifs: [{ type: 'bloque-max', jeu: 'semaine:1', part: 0.02 }] }, null, null, { cote: 'trop-bas' }],
  ML_CONNECTEUR_INADAPTE: () => [{ id: 's', type: 'seuil', donnees: { jeu: 'botgen' }, modifiable: ['*'], depart: { connecteur: 'ou', regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 37.5 }, { colonne: 'linearite_souris', sens: '>', seuil: 0.8 }] }, objectifs: [{ type: 'erreurs-max', jeu: 'semaine:1', n: 30 }] }, null, null, { champ: 'connecteur' }],
  ML_COLONNE_FRAGILE: () => [{ id: 's', type: 'seuil', donnees: { jeu: 'botgen' }, modifiable: ['*'], depart: { regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }] }, objectifs: [{ type: 'attrape-min', jeu: 'semaine:2', part: 0.6 }] }, null],
  ML_SEUIL_CHOISI_SUR_TEST: () => [{ id: 's', type: 'seuil', donnees: { jeu: 'botgen' }, modifiable: ['*'], depart: { regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }], reglage_sur: 'test' }, objectifs: [{ type: 'choisi-sur', jeu: 'reglage' }] }, null],
  ML_EVALUE_SUR_ENTRAINEMENT: () => [protocole([{ type: 'sans-contamination' }], { evaluation_sur: 'entrainement' }), null],
  ML_TEST_REUTILISE: () => [protocole([{ type: 'sans-contamination' }], { reglage_sur: 'test' }), null],
  ML_SANS_STRATIFICATION: () => [protocole([{ type: 'plis-avec-bots' }], { decoupage: 'hasard', k: 10, graine: 3 }, { echantillon: { taille: 100, graine: 0 } }), null],
  ML_DECOUPAGE_HASARD_TEMPS: () => [protocole([{ type: 'fidele-au-deploiement', deploiement: 'futur' }], { decoupage: 'stratifie' }), null],
  ML_GROUPE_DES_DEUX_COTES: () => [protocole([{ type: 'fidele-au-deploiement', deploiement: 'nouveaux-utilisateurs' }], { decoupage: 'stratifie' }), null],
  ML_TEST_REEQUILIBRE: () => [protocole([{ type: 'sans-contamination' }], { reequilibrage: 'test' }), null],
  ML_ACCURACY_DESEQUILIBRE: () => [calcul([{ id: 'r', question: 'metrique', entree: { matrice: MAT, nom: 'rappel-naif' } }]), { r: String((MAT.vn + MAT.fp) / 3000) }],
  ML_CONFUSION_INVERSEE: () => [calcul([{ id: 'c', question: 'case-matrice', entree: { matrice: MAT, case: 'fn' } }]), { c: '16' }],
  ML_PRECISION_RAPPEL_ECHANGE: () => [calcul([{ id: 'p', question: 'metrique', entree: { matrice: MAT, nom: 'precision' } }]), { p: '0,083' }],
  ML_MOYENNE_SIMPLE: () => [calcul([{ id: 'f', question: 'metrique', entree: { matrice: MAT, nom: 'f1' } }]), { f: '0,283' }],
  ML_METRIQUE_INADAPTEE: () => [Object.assign(calcul([{ id: 'courbe', question: 'libre', type_erreur: 'metrique-inadaptee' }]), { solution: { courbe: 'pr' } }), { courbe: 'roc' }],
  ML_CALCUL_METRIQUE: () => [calcul([{ id: 'p', question: 'metrique', entree: { matrice: MAT, nom: 'precision' } }]), { p: '0,9' }],
  ML_SURAPPRENTISSAGE: () => [reglage([{ type: 'ecart-max', valeur: 0.05 }], { modele: { type: 'arbre', max_depth: null } }), null, null, { sens: 'trop-libre' }],
  ML_SOUSAPPRENTISSAGE: () => [reglage([{ type: 'vc-min', valeur: 0.9 }], { modele: { type: 'arbre', max_depth: 1 } }), null, null, { sens: 'trop-contraint' }],
  ML_SENS_DE_C: () => [reglage([{ type: 'vc-min', valeur: 0.85 }], { preparation: ['standard'], modele: { type: 'logistique', C: 1 } }), { modifications: { modele: { C: 0.0001 } } }, null, { nom: 'C' }],
  ML_FORME_DE_FRONTIERE: () => [reglage([{ type: 'frontiere-forme', forme: 'marches' }], { preparation: ['standard'], modele: { type: 'logistique', C: 1 } }), null],
  ML_FUITE_CIBLE: () => [selection([{ type: 'sans-fuite' }], { colonnes: MESURES }, { indisponibles: ['nb_requetes'] }), null],
  ML_FUITE_IDENTIFIANT: () => [selection([{ type: 'sans-fuite' }], { colonnes: ['session_id'].concat(MESURES) }), null, null, { groupe: 'ajoutees' }],
  ML_FUITE_PRETRAITEMENT: () => [protocole([{ type: 'sans-contamination' }], { fit_preparation: 'tout' }), null],
  ML_ECHELLE: () => [reglage([{ type: 'vc-min', valeur: 0.999 }], { modele: { type: 'knn', k: 5 } }), null],
  ML_SCALER_FRAGILE: () => [reglage([{ type: 'vc-min', valeur: 0.999 }], { preparation: ['minmax'], modele: { type: 'knn', k: 5 } }, { seuils_diagnostic: { minmax_iqr: 0.05 } }), null],
  ML_ENCODAGE_ORDINAL: () => [selection([{ type: 'score-min', metrique: 'f1', valeur: 0.5, jeu: 'vc' }], { colonnes: MESURES, transformations: [{ type: 'entier', colonne: 'pays' }], preparation: ['standard'], modele: { type: 'logistique', C: 1 } }), null],
  ML_CATEGORIE_INCONNUE: () => [deploiement([{ type: 'memes-predictions' }], { colonnes: MESURES, transformations: [{ type: 'one-hot', colonne: 'pays' }], encodeur: { inconnues: 'erreur' } }, { requetes: [{ rang: 0 }, { rang: 1, pays: 'ZZ', inconnue: true }] }), null],
  ML_SANS_MISE_ECHELLE: () => [clustering([{ type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }], { algo: 'kmeans', k: 3, mise_echelle: 'aucune' }), null],
  ML_EPS_DENSITE: () => [clustering([{ type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }], { algo: 'dbscan', eps: 2, min_samples: 10 }), null, null, { sens: 'trop-libre' }],
  ML_K_INADAPTE: () => [clustering([{ type: 'isole-profil', profil: 'bot_rapide', purete_min: 0.75, couverture_min: 0.75 }], { algo: 'kmeans', k: 3 }), null, null, { nom: 'k' }],
  ML_ALGO_INADAPTE: () => [clustering([{ type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }], { algo: 'kmeans', k: 3 }), null],
  ML_CLUSTER_IMPUR: () => [clustering([{ type: 'verifie-avant-etiquette', n: 20 }], { algo: 'kmeans', k: 3 }, { etiquetage: { cluster: 0, examinees: 0 } }), null],
  ML_MESURE_SUR_ETIQUETES: () => [clustering([{ type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }], { algo: 'dbscan', eps: 0.15, min_samples: 10 }, { mesure_sur: 'etiquetees', etiquetage: { cluster: 'FURTIF', examinees: 50 } }), null],
  ML_VERSIONS_DIFFERENTES: () => [deploiement([{ type: 'charge-sans-avertissement' }], { service: Object.assign({ image: SHA, schema: true }, VERSIONS, { 'scikit-learn': '1.6.1' }) }), null, null, { champ: 'versions' }],
  ML_BASE_NON_EPINGLEE: () => [deploiement([{ type: 'reconstructible' }], { service: Object.assign({ image: 'python:3.12-slim', schema: true }, VERSIONS) }), null],
  ML_GRAINE_ABSENTE: () => [deploiement([{ type: 'reconstructible' }], { entrainement: Object.assign({ graine: null }, VERSIONS) }), null],
  ML_PIPELINE_INCOMPLET: () => [deploiement([{ type: 'memes-predictions' }], { artefact: 'modele' }), null],
  ML_SCHEMA_ABSENT: () => [deploiement([{ type: 'refuse-mal-forme' }], { service: Object.assign({ image: SHA, schema: false }, VERSIONS) }), null],
  ML_ALERTE_FAUX_POSITIF: () => [surveillance([{ type: 'silence-en', jours: [9, 15] }], { regles_alerte: [{ signal: 'linearite_souris', statistique: 'psi', seuil: 0.1 }] }), null],
  ML_ALERTE_MUETTE: () => [surveillance([{ type: 'alerte-en', jours: [9, 15] }], { regles_alerte: [] }), null],
  ML_SEUIL_ALERTE: () => [surveillance([{ type: 'silence-en', jours: [6, 8] }, { type: 'alerte-en', jours: [9, 15] }], { regles_alerte: [{ signal: 'linearite_souris', statistique: 'psi', seuil: 0.02 }] }), null, null, { sens: 'trop-bas' }],
  ML_FENETRE_REENTRAINEMENT: () => [surveillance([{ type: 'rappel-retrouve', jours: [12, 14], valeur: 0.9 }], { reentrainement: { fenetre: { semaines: [1] } } }), null],
  ML_PROMOTION_CONTRE_REGLE: () => [surveillance([{ type: 'compare-avant-promotion', regle: { type: 'stricte' }, jours: [12, 15] }], { reentrainement: { fenetre: [{ semaines: [1] }, { jours: [9, 11] }] }, promotion: { decision: 'promouvoir', comparaison: true, sur: 'neuves' } }), null],
  ML_PROMOTION_SANS_COMPARAISON: () => [surveillance([{ type: 'compare-avant-promotion' }], { promotion: { decision: 'promouvoir' } }), null],
  ML_SANS_RETOUR_ARRIERE: () => [deploiement([{ type: 'retour-possible' }], { artefact_precedent: false }), null],
  ML_CHAMP_VIDE: () => [calcul([{ id: 'p', question: 'metrique', entree: { matrice: MAT, nom: 'precision' } }]), null],
  ML_ORDRE_FAUX: () => [{ id: 'o', type: 'ordre', elements: [{ id: 'b' }, { id: 'a' }, { id: 'c' }], solution: ['a', 'b', 'c'] }, ['b', 'a', 'c'], null, { rangs: [0, 1] }],
  ML_MODIF_INTERDITE: () => [Object.assign(reglage([{ type: 'vc-min', valeur: 0.5 }], { modele: { type: 'arbre', max_depth: 3 } }), { modifiable: ['modele.max_depth'] }), { modifications: { colonnes: ['clics_par_min'] } }],
  ML_OBJECTIF_NON_ATTEINT: () => [selection([{ type: 'score-min', metrique: 'f1', valeur: 0.999, jeu: 'vc' }], { colonnes: ['clics_par_min'] }), null],
  ML_TROP_DE_COLONNES: () => [selection([{ type: 'colonnes-max', n: 3 }], { colonnes: MESURES }), null],
  ML_NON_EXPLICABLE: () => [reglage([{ type: 'explicable' }], { modele: { type: 'foret', n_estimators: 10 } }), null]
};

/* La seule valeur variable : l'identifiant du groupe des furtifs, lu dans les mesures. */
function preparer(code, ex, rep) {
  if (code === 'ML_MESURE_SUR_ETIQUETES') {
    const sans = JSON.parse(JSON.stringify(ex)); delete sans.depart.mesure_sur; delete sans.depart.etiquetage;
    const v = evaluer(sans, null);
    const g = v.mesures.groupes.filter((x) => x.taille < 100)[0];
    ex.depart.etiquetage.cluster = g.id;
  }
  return [ex, rep];
}

test('le catalogue couvre tous les types du programme et les codes de structure', () => {
  const codes = Object.keys(ML.diag.codes);
  assert.equal(codes.length, 52);
  assert.deepEqual(codes.slice().sort(), Object.keys(CAS).sort(), 'un cas de test par code');
  ML.diag.liste().forEach((d) => {
    assert.equal(d.indices.length, 3, d.code);
    d.indices.forEach((s) => assert.ok(s.length > 10 && /[.?]$/.test(s), d.code + ' : ' + s));
    const e = ML.diag.catalogue[d.type];
    if (e[2]) assert.equal(e[2].length, 3, d.code + ' variante');
  });
});

Object.keys(CAS).forEach((code) => {
  test('diagnostic ' + code, () => {
    let [ex, rep, jeux, ou] = CAS[code]();
    [ex, rep] = preparer(code, ex, rep);
    const v = evaluer(ex, rep, jeux);
    assert.equal(v.ok, false, 'la réponse doit échouer');
    assert.ok(v.diagnostic, 'diagnostic présent : ' + JSON.stringify(v.objectifs));
    assert.equal(v.diagnostic.code, code, v.diagnostic.constat);
    assert.ok(v.diagnostic.ou && v.diagnostic.ou.genre, 'où non vide');
    assert.ok(Object.keys(v.diagnostic.ou).length >= 2, 'où désigne un endroit');
    assert.equal(v.diagnostic.indices.length, 3);
    Object.keys(ou || {}).forEach((k) => assert.deepEqual(v.diagnostic.ou[k], ou[k], 'ou.' + k));
    /* Aucun indice ne contient un nombre de deux chiffres ou plus. */
    v.diagnostic.indices.forEach((s) => assert.ok(!/\d{2,}/.test(s), s));
  });
});

test('les indices propres à un exercice remplacent ceux du catalogue', () => {
  const [ex] = CAS.ML_SEUIL_SENS();
  ex.indices = { ML_SEUIL_SENS: ['Un.', 'Deux.', 'Trois.'] };
  assert.deepEqual(evaluer(ex, null).diagnostic.indices, ['Un.', 'Deux.', 'Trois.']);
});

test('un emplacement attendu reste un cran au-dessus (colonne → groupe, ligne → bloc)', () => {
  const fid = evaluer(...CAS.ML_FUITE_IDENTIFIANT().slice(0, 2)).diagnostic.ou;
  assert.equal(fid.colonne, undefined); assert.equal(fid.nom, undefined);
  const ver = evaluer(...CAS.ML_VERSIONS_DIFFERENTES().slice(0, 2)).diagnostic.ou;
  assert.equal(ver.champ, 'versions');
  const ordre = evaluer(...CAS.ML_ORDRE_FAUX().slice(0, 2)).diagnostic.ou;
  assert.equal(ordre.attendu, undefined);
});
