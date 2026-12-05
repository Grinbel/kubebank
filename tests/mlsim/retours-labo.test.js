'use strict';
/* Retours des vérificateurs du Labo ML (L03, L04, L05) : chaque test fige une règle de
 * diagnostic décrite dans ENGINE.md §4. */
const test = require('node:test');
const assert = require('node:assert/strict');
const ML = require('../../theme/sim/ml/engine.js');
const { evaluer, MESURES } = require('./helpers.js');

/* Copie de L05 par-coeur : arbre, F1 d'écart au plus 0,05 et de validation au moins 0,91. */
const PAR_COEUR = (modifiable) => ({
  id: 'pc', titre: 't', type: 'reglage', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
  depart: { colonnes: MESURES, modele: { type: 'arbre', max_depth: null, min_samples_leaf: 1 } }, modifiable,
  objectifs: [{ id: 'ecart', type: 'ecart-max', metrique: 'f1', valeur: 0.05 }, { id: 'vc', type: 'vc-min', metrique: 'f1', valeur: 0.91 }],
  solution: { modifications: { modele: { max_depth: 3 } } }
});

test('reglage : un apprentissage sous l\'objectif est un sous-apprentissage, même si l\'écart dépasse le plafond', () => {
  /* min_samples_leaf 10 : F1 d'apprentissage 0,899 < 0,91 + 0,02, écart 0,055 > 0,05. */
  const v = evaluer(PAR_COEUR(['modele.max_depth', 'modele.min_samples_leaf']), { modifications: { modele: { min_samples_leaf: 10 } } });
  assert.equal(v.diagnostic.type, 'sousapprentissage');
  assert.deepEqual([v.diagnostic.ou.nom, v.diagnostic.ou.sens], ['min_samples_leaf', 'trop-contraint']);
});

test('reglage : le diagnostic de capacité ne désigne qu\'un réglage modifiable', () => {
  const rep = { modifications: { modele: { max_depth: 8 } } };
  /* max_depth fixé et sur-appris : min_samples_leaf s'il est modifiable… */
  assert.equal(evaluer(PAR_COEUR(['modele.max_depth', 'modele.min_samples_leaf']), rep).diagnostic.ou.nom, 'min_samples_leaf');
  /* …sinon max_depth, le seul que l'exercice laisse bouger. */
  const v = evaluer(PAR_COEUR(['modele.max_depth']), rep);
  assert.equal(v.diagnostic.type, 'surapprentissage');
  assert.equal(v.diagnostic.ou.nom, 'max_depth');
  /* Aucun réglage de capacité modifiable : pas de diagnostic d'hyperparamètre. */
  const ex = PAR_COEUR(['seuil']);
  assert.notEqual(evaluer(ex, null).diagnostic.ou.genre, 'hyperparametre');
});

/* Copie de L04 prix-d-un-humain-bloque : trois jeux nommés, avec leurs libellés. */
const L04 = {
  id: 'l04', titre: 't', type: 'seuil', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
  jeux: {
    entrainement: { semaines: [1], jours: [2, 5], libelle: 'jours 2 à 5 (appris par la forêt)' },
    reglage: { semaines: [1], jours: [6, 8], moitie: { numero: 1, graine: 0 }, libelle: 'moitié de réglage (jours 6 à 8)' },
    jugement: { semaines: [1], jours: [6, 8], moitie: { numero: 2, graine: 0 }, libelle: 'moitié de jugement (jours 6 à 8)' }
  },
  depart: { reglage_sur: 'reglage', seuil_probabilite: 0.02, modele: { type: 'foret', n_estimators: 100, min_samples_leaf: 3 } },
  modifiable: ['seuil_probabilite', 'reglage_sur'],
  objectifs: [{ id: 'protocole', type: 'choisi-sur', jeu: 'reglage' }, { id: 'bloque', type: 'bloque-max', jeu: 'jugement', part: 0.01 }],
  solution: { modifications: { seuil_probabilite: 0.5 } }
};

test('seuil : seuil-choisi-sur-test nomme le jeu effectivement regardé', () => {
  for (const j of ['entrainement', 'jugement']) {
    const v = evaluer(L04, { modifications: { reglage_sur: j } });
    assert.equal(v.diagnostic.type, 'seuil-choisi-sur-test');
    assert.deepEqual([v.diagnostic.ou.etape, v.diagnostic.ou.jeu], ['reglage', j]);
  }
});

test('seuil : le constat de choisi-sur affiche le libellé du jeu, pas son identifiant', () => {
  const ok = evaluer(L04, null).objectifs.find((o) => o.id === 'protocole');
  assert.equal(ok.constat, 'seuil réglé en regardant « moitié de réglage (jours 6 à 8) »');
  const ko = evaluer(L04, { modifications: { reglage_sur: 'entrainement' } }).objectifs.find((o) => o.id === 'protocole');
  assert.match(ko.constat, /« jours 2 à 5 \(appris par la forêt\) »/);
});

/* Copie de L03 etiqueter-sans-se-tromper, avec un objectif etiquette-pure. */
const L03 = {
  id: 'l03', titre: 't', type: 'clustering', consigne: 'c', donnees: { jeu: 'botgen', semaines: [2] },
  depart: { clustering: { algo: 'dbscan', eps: 0.15, min_samples: 5, mise_echelle: 'standard', colonnes: MESURES }, etiquetage: { cluster: 1, examinees: 10 } },
  modifiable: ['etiquetage'],
  objectifs: [{ id: 'pur', type: 'etiquette-pure', part_max: 0.05 }],
  solution: { modifications: { etiquetage: { cluster: 0, examinees: 10 } } }
};

test('clustering : etiquette-pure contrôle la part d\'humains du groupe étiqueté et localise le groupe', () => {
  const v = evaluer(L03, null);
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'cluster-impur');
  assert.deepEqual(v.diagnostic.ou, { genre: 'cluster', id: 1 });
  assert.match(v.objectifs[0].constat, /100 % d'humains/);
  assert.equal(v.objectifs[0]._pire, undefined);
  assert.equal(evaluer(L03, { modifications: { etiquetage: { cluster: 0, examinees: 10 } } }).ok, true);
  /* Plusieurs groupes étiquetés : le moins pur est désigné. */
  const w = evaluer(L03, { modifications: { etiquetage: { cluster: [0, 2], examinees: 10 } } });
  assert.deepEqual(w.diagnostic.ou, { genre: 'cluster', id: 2 });
});

test('indices par défaut : sans-mise-echelle et calcul-metrique ne supposent pas le type d\'exercice', () => {
  for (const code of ['sans-mise-echelle', 'calcul-metrique']) {
    const ind = ML.diag.catalogue[code][1];
    assert.equal(ind.length, 3);
    for (const p of ind) {
      assert.doesNotMatch(p, /groupe|cluster|matrice|case/i, code + ' : ' + p);
      assert.match(p, /[.?]$/);
    }
  }
});

/* Retours de vlab-23 (L02, L03). */
test('reglage : jamais « trop-libre » vers une valeur que la palette ne permet pas ; sous-appris → trop-contraint', () => {
  /* Copie de L02 un-arbre-cent-arbres : forêt 100 arbres, profondeur 2, feuille 5 → F1
   * 0,907 / 0,875 : l'apprentissage est sous 0,91 + 0,02, c'est un sous-apprentissage. */
  const L02 = {
    id: 'l02', titre: 't', type: 'reglage', consigne: 'c', donnees: { jeu: 'botgen', semaines: [1] },
    depart: { colonnes: ['clics_par_min', 'linearite_souris'], modele: { type: 'foret', n_estimators: 1, max_depth: null, min_samples_leaf: 1 } },
    modifiable: ['modele.n_estimators', 'modele.max_depth', 'modele.min_samples_leaf'],
    palette: { modeles: ['foret'], hyper: { n_estimators: [1, 5, 25, 100], max_depth: [null, 2, 3, 4, 6, 8], min_samples_leaf: [1, 3, 5, 10] } },
    objectifs: [{ id: 'vc', type: 'vc-min', metrique: 'f1', valeur: 0.91 }, { id: 'e', type: 'ecart-max', metrique: 'f1', valeur: 0.03 }],
    solution: { modifications: {} }
  };
  const v = evaluer(L02, { modifications: { modele: { n_estimators: 100, max_depth: 2, min_samples_leaf: 5 } } });
  assert.equal(v.diagnostic.type, 'sousapprentissage');
  assert.equal(v.diagnostic.ou.sens, 'trop-contraint');
  /* Arbre sur-appris à max_depth 8, feuille verrouillée, palette sans profondeur plus
   * petite : max_depth n'est pas désigné « trop-libre ». */
  const ex = PAR_COEUR(['modele.max_depth']);
  ex.palette = { modeles: ['arbre'], hyper: { max_depth: [8, null] } };
  const w = evaluer(ex, { modifications: { modele: { max_depth: 8 } } });
  assert.notEqual(w.diagnostic.ou.genre, 'hyperparametre');
});

const DENSITE = {
  id: 'dens', titre: 't', type: 'clustering', consigne: 'c', donnees: { jeu: 'botgen', semaines: [2] },
  depart: { clustering: { algo: 'dbscan', eps: 0.5, min_samples: 5, mise_echelle: 'standard', colonnes: MESURES } },
  modifiable: ['clustering.eps', 'clustering.min_samples'],
  objectifs: [{ id: 'isole', type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }],
  solution: { modifications: { clustering: { eps: 0.15 } } }
};

test('clustering : eps-densite désigne min_samples quand aucun eps ne réussit à ce min_samples', () => {
  const v = evaluer(DENSITE, { modifications: { clustering: { eps: 0.5, min_samples: 200 } } });
  assert.equal(v.diagnostic.type, 'eps-densite');
  assert.deepEqual([v.diagnostic.ou.nom, v.diagnostic.ou.sens], ['min_samples', 'trop-contraint']);
  assert.match(v.diagnostic.indices[1], /min_samples/);
  /* À min_samples 46, eps 0,25 isole encore les furtifs : eps est le bon levier. */
  const w = evaluer(DENSITE, { modifications: { clustering: { eps: 0.15, min_samples: 46 } } });
  assert.deepEqual([w.diagnostic.ou.nom, w.diagnostic.ou.sens], ['eps', 'trop-contraint']);
});

test('clustering : un réglage verrouillé n\'est pas proposé ; le levier remonte à la mise à l\'échelle', () => {
  const K = {
    id: 'km', titre: 't', type: 'clustering', consigne: 'c', donnees: { jeu: 'botgen', semaines: [2] },
    depart: { clustering: { algo: 'kmeans', k: 5, eps: 0.15, min_samples: 10, mise_echelle: 'standard', colonnes: MESURES } },
    modifiable: ['clustering.algo', 'clustering.k', 'clustering.mise_echelle'],
    objectifs: [{ id: 'isole', type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }],
    solution: { modifications: { clustering: { algo: 'dbscan' } } }
  };
  const v = evaluer(K, { modifications: { clustering: { algo: 'dbscan', mise_echelle: 'minmax' } } });
  assert.notEqual(v.diagnostic.ou.nom, 'eps');
  assert.equal(v.diagnostic.type, 'scaler-fragile');
  assert.deepEqual(v.diagnostic.ou, { genre: 'pipeline', phase: 'preparation' });
});

test('clustering : examinees est plafonné à la taille du groupe étiqueté', () => {
  const ex = JSON.parse(JSON.stringify(L03));
  ex.objectifs = [{ id: 'verifie', type: 'verifie-avant-etiquette', n: 10 }];
  /* Le groupe 1 compte 5 sessions : 500 examinées deviennent 5, et examiner tout le groupe
   * vaut un examen complet ; 3 sur 5 ne suffisent pas. */
  const v = evaluer(ex, { modifications: { etiquetage: { cluster: 1, examinees: 500 } } });
  assert.match(v.objectifs[0].constat, /^5 sessions examinées/);
  assert.equal(v.objectifs[0].ok, true);
  assert.equal(evaluer(ex, { modifications: { etiquetage: { cluster: 1, examinees: 3 } } }).objectifs[0].ok, false);
});

/* Retours de lab-89 (L08, L09). */
const PROMO = (regle, depart) => ({
  id: 'pr', titre: 't', type: 'surveillance', consigne: 'c', donnees: { jeu: 'botgen', reference: [2, 5] },
  depart: Object.assign({ regles_alerte: [], reentrainement: { fenetre: [{ semaines: [1] }, { jours: [9, 11] }] }, promotion: { decision: 'promouvoir', comparaison: true, sur: 'neuves' }, conserve_precedent: true }, depart || {}),
  modifiable: ['promotion'], objectifs: [{ id: 'c', type: 'compare-avant-promotion', regle, jours: [12, 15] }],
  solution: { modifications: {} }
});

test('surveillance : la décision de promotion est jugée contre la règle écrite d\'avance', () => {
  /* Jours 12 à 15 : candidat F1 0,950 et 3 humains bloqués, modèle en place 0,814 et 2
   * (chiffres de L09 regle-ecrite-d-avance). La règle stricte dit « garder ». */
  const v = evaluer(PROMO({ type: 'stricte' }), null);
  assert.equal(v.diagnostic.type, 'promotion-contre-regle');
  assert.deepEqual(v.diagnostic.ou, { genre: 'protocole', etape: 'evaluation-finale', champ: 'decision' });
  assert.match(v.diagnostic.constat, /0,950 et bloque 3 .*0,814 et 2/);
  assert.equal(evaluer(PROMO({ type: 'stricte' }), { modifications: { promotion: { decision: 'garder' } } }).ok, true);
  /* Dérogation signée : la promotion contre la règle est acceptée. */
  assert.equal(evaluer(PROMO({ type: 'stricte' }), { modifications: { promotion: { derogation: true } } }).ok, true);
  /* Budget de 1 % d'humains bloqués : la règle dit « promouvoir », garder échoue. */
  const b = evaluer(PROMO({ type: 'budget', part_max: 0.01 }), { modifications: { promotion: { decision: 'garder' } } });
  assert.equal(b.diagnostic.type, 'promotion-contre-regle');
  assert.equal(evaluer(PROMO({ type: 'budget', part_max: 0.01 }), null).ok, true);
});

test('deploiement : sans schéma, le constat ne décrit pas une issue non relevée au labo', () => {
  const V = { python: '3.12.16', 'scikit-learn': '1.9.1', numpy: '2.5.5' };
  const ex = { id: 'dep', titre: 't', type: 'deploiement', consigne: 'c', modifiable: ['*'],
    depart: { entrainement: Object.assign({ graine: 0 }, V), service: Object.assign({ image: 'python@sha256:0123456789abcdef', schema: false }, V), artefact: 'pipeline', preparation: ['standard'], artefact_precedent: true },
    objectifs: [{ id: 'refuse', type: 'refuse-mal-forme' }], solution: { modifications: {} } };
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'schema-absent');
  /* Relevé du labo (vlab-89) : 500 Internal Server Error, KeyError: 'nb_requetes'. */
  assert.equal(v.diagnostic.constat, 'Sans schéma, la requête incomplète fait planter le service (500 Internal Server Error, KeyError: \'nb_requetes\' dans le journal) au lieu d\'être refusée.');
  assert.equal(v.objectifs[0].constat, 'requête incomplète : 500 Internal Server Error au lieu d\'un refus');
});

/* Retours de vlab-89 (L08, L09). */
const SURV = (regles, modifiable, objectifs) => ({
  id: 'sv', titre: 't', type: 'surveillance', consigne: 'c', donnees: { jeu: 'botgen', reference: [2, 5] },
  depart: { colonnes: MESURES, regles_alerte: regles }, modifiable,
  objectifs: objectifs || [{ id: 'silence', type: 'silence-en', jours: [6, 8] }, { id: 'alerte', type: 'alerte-en', jours: [9, 9] }],
  solution: { modifications: {} }
});

test('deploiement : la ligne « sessions classées bot » de la table n\'est recopiée que pour l\'artefact relevé', () => {
  const V = { python: '3.12.16', 'scikit-learn': '1.9.1', numpy: '2.5.5' };
  const dep = (extra) => ({ id: 'dep', titre: 't', type: 'deploiement', consigne: 'c', modifiable: ['*'],
    depart: Object.assign({ entrainement: Object.assign({ graine: 0 }, V), service: Object.assign({ image: 'python@sha256:0123456789abcdef', schema: true }, V), artefact: 'pipeline', artefact_precedent: true }, extra),
    objectifs: [{ id: 'm', type: 'memes-predictions' }], solution: { modifications: {} } });
  assert.ok(evaluer(dep({}), null).journal.some((l) => /^sessions classées bot/.test(l)));
  const logi = evaluer(dep({ preparation: ['standard'], modele: { type: 'logistique' }, artefact: 'modele' }), null);
  assert.ok(!logi.journal.some((l) => /^sessions classées bot/.test(l)));
  assert.match(logi.objectifs[0].constat, /sur 300/);
});

test('surveillance : une fenêtre qui dilue le bon signal désigne la fenêtre, pas une règle à ajouter', () => {
  /* part-bot au 9 novembre : 0,216 sur 3 jours, 0,878 sur un jour ; témoins ≤ 0,293. */
  const v = evaluer(SURV([{ signal: 'rappel-retarde', seuil: 0.1, fenetre: 1 }, { signal: 'part-bot', seuil: 0.5, fenetre: 3 }], ['regles_alerte']), null);
  assert.equal(v.diagnostic.type, 'alerte-muette');
  assert.deepEqual(v.diagnostic.ou, { genre: 'regle-alerte', rang: 1, champ: 'fenetre' });
  assert.match(v.diagnostic.indices[1], /fenêtre/);
  /* Seule la règle du rappel : il faut ajouter une règle (liste modifiable). */
  assert.equal(evaluer(SURV([{ signal: 'rappel-retarde', seuil: 0.1, fenetre: 1 }], ['regles_alerte']), null).diagnostic.ou.rang, 1);
});

test('surveillance : alerte-muette ne désigne qu\'un rang existant et un champ modifiable', () => {
  /* Copie de L09 alerte-qui-crie-au-loup : on ne peut pas ajouter de règle. */
  const mod = ['regles_alerte.0.signal', 'regles_alerte.0.statistique', 'regles_alerte.0.seuil'];
  const obj = [{ id: 'silence', type: 'silence-en', jours: [6, 8] }, { id: 'alerte', type: 'alerte-en', jours: [9, 15] }];
  /* Modèle M4 (colonnes par défaut, avec regularite) : la part classée bot ne bouge pas. */
  const ex = SURV([{ signal: 'part-bot', seuil: 0.5, fenetre: 1 }], mod, obj);
  delete ex.depart.colonnes;
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'alerte-muette');
  assert.deepEqual([v.diagnostic.ou.rang, v.diagnostic.ou.champ], [0, 'colonne']);
});

test('surveillance : sonner sur un jour témoin est un seuil trop bas, pas un faux positif', () => {
  const mod = ['regles_alerte.0.signal', 'regles_alerte.0.statistique', 'regles_alerte.0.seuil'];
  const obj = [{ id: 'silence', type: 'silence-en', jours: [6, 8] }, { id: 'alerte', type: 'alerte-en', jours: [9, 15] }];
  const ex = SURV([{ signal: 'part-bot', seuil: 0.02, fenetre: 1 }], mod, obj);
  delete ex.depart.colonnes;
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'seuil-alerte');
  assert.deepEqual([v.diagnostic.ou.rang, v.diagnostic.ou.champ, v.diagnostic.ou.sens], [0, 'seuil', 'trop-bas']);
});

test('surveillance : une comparaison sur l\'entraînement a son propre constat', () => {
  const ex = { id: 'pr', titre: 't', type: 'surveillance', consigne: 'c', donnees: { jeu: 'botgen', reference: [2, 5] },
    depart: { regles_alerte: [], promotion: { decision: 'promouvoir', comparaison: true, sur: 'entrainement' }, conserve_precedent: true },
    modifiable: ['promotion'], objectifs: [{ id: 'c', type: 'compare-avant-promotion' }], solution: { modifications: {} } };
  const v = evaluer(ex, null);
  assert.equal(v.diagnostic.type, 'promotion-sans-comparaison');
  assert.equal(v.diagnostic.constat, 'La comparaison porte sur des données que le nouveau modèle a apprises.');
});

test('surveillance : avec une règle de promotion, « garder » sans comparaison échoue', () => {
  const v = evaluer(PROMO({ type: 'stricte' }, { promotion: { decision: 'promouvoir', comparaison: false, sur: 'entrainement' } }), { modifications: { promotion: { decision: 'garder' } } });
  assert.equal(v.ok, false);
  assert.equal(v.diagnostic.type, 'promotion-sans-comparaison');
  assert.equal(v.diagnostic.constat, 'La décision a été prise sans comparer les deux modèles.');
  assert.equal(evaluer(PROMO({ type: 'stricte' }, { promotion: { decision: 'promouvoir', comparaison: false, sur: 'entrainement' } }), { modifications: { promotion: { decision: 'garder', comparaison: true, sur: 'neuves' } } }).ok, true);
});

test('constats : les nombres décimaux s\'écrivent avec une virgule', () => {
  const v = evaluer(PAR_COEUR(['modele.max_depth', 'modele.min_samples_leaf']), { modifications: { modele: { max_depth: 8 } } });
  for (const t of [v.diagnostic.constat].concat(v.objectifs.map((o) => o.constat))) assert.doesNotMatch(t, /\d\.\d/, t);
  assert.match(v.objectifs.find((o) => o.id === 'vc').constat, /0,\d{3}$/);
});
