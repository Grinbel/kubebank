'use strict';
/* Modules d'exemple du Labo ML : un exercice par type, calqués sur le programme du labo
 * (.cache/sysbank/mlops-labo-programme.md §4). Ils servent aux tests du moteur (départ en
 * échec localisé, solution qui réussit, erreurs typiques avec leur code) ; les seuils
 * d'objectif sont ceux que le moteur atteint ici, pas des valeurs publiées. */

const MESURES = ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes'];

module.exports = {
  id: 'exemples-ml',
  titre: 'Exemples du moteur ML',
  exercices: [
    {
      id: 'seuil-oeil', titre: 'Le seuil à l\'œil', type: 'seuil', consigne: 'Règle la vitesse.',
      donnees: { jeu: 'botgen' },
      depart: { regles: [{ colonne: 'clics_par_min', sens: '<=', seuil: 40 }] },
      modifiable: ['regles.0.sens', 'regles.0.seuil'],
      objectifs: [{ type: 'attrape-min', jeu: 'semaine:1', part: 0.85 }, { type: 'bloque-max', jeu: 'semaine:1', part: 0.02 }],
      solution: { modifications: { regles: { 0: { sens: '>', seuil: 40 } } } },
      erreurs_typiques: [
        { nom: 'sens inversé', reponse: { modifications: { regles: { 0: { seuil: 60 } } } }, code: 'ML_SEUIL_SENS' },
        { nom: 'seuil trop bas', reponse: { modifications: { regles: { 0: { sens: '>', seuil: 10 } } } }, code: 'ML_SEUIL_COMPROMIS', ou: { cote: 'trop-bas' } },
        { nom: 'seuil trop haut', reponse: { modifications: { regles: { 0: { sens: '>', seuil: 90 } } } }, code: 'ML_SEUIL_COMPROMIS', ou: { cote: 'trop-haut' } }
      ]
    },
    {
      id: 'seuil-semaine2', titre: 'Lundi, les bots ralentissent', type: 'seuil', consigne: 'Tiens en semaine 2.',
      donnees: { jeu: 'botgen' },
      depart: { regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }] },
      modifiable: ['regles.0.colonne', 'regles.0.sens', 'regles.0.seuil'],
      objectifs: [{ type: 'attrape-min', jeu: 'semaine:2', part: 0.6 }, { type: 'bloque-max', jeu: 'semaine:2', part: 0.01 }],
      solution: { modifications: { regles: { 0: { colonne: 'regularite', sens: '<=', seuil: 0.368 } } } },
      erreurs_typiques: [{ nom: 'vitesse', reponse: null, code: 'ML_COLONNE_FRAGILE' }]
    },
    {
      id: 'seuil-ou-choisi', titre: 'Où as-tu choisi ton seuil ?', type: 'seuil', consigne: 'Règle sur la moitié de réglage.',
      donnees: { jeu: 'botgen' },
      jeux: { reglage: { semaines: [1], moitie: { numero: 1, graine: 0 } }, jugement: { semaines: [1], moitie: { numero: 2, graine: 0 } } },
      depart: { regles: [{ colonne: 'clics_par_min', sens: '>', seuil: 40 }], reglage_sur: 'jugement' },
      modifiable: ['regles.0.seuil', 'reglage_sur'],
      objectifs: [{ type: 'choisi-sur', jeu: 'reglage' }, { type: 'attrape-min', jeu: 'jugement', part: 0.8 }],
      solution: { modifications: { reglage_sur: 'reglage' } },
      erreurs_typiques: [{ nom: 'réglé sur le jugement', reponse: { modifications: { regles: { 0: { seuil: 35 } } } }, code: 'ML_SEUIL_CHOISI_SUR_TEST' }]
    },
    {
      id: 'calcul-matrice', titre: 'Précision, rappel, F1', type: 'calcul', consigne: 'Calcule.',
      champs: [
        { id: 'precision', question: 'metrique', entree: { matrice: { vp: 15, fp: 16, fn: 166, vn: 2803 }, nom: 'precision' } },
        { id: 'rappel', question: 'metrique', entree: { matrice: { vp: 15, fp: 16, fn: 166, vn: 2803 }, nom: 'rappel' } },
        { id: 'f1', question: 'metrique', entree: { matrice: { vp: 15, fp: 16, fn: 166, vn: 2803 }, nom: 'f1' } },
        { id: 'rates', question: 'case-matrice', entree: { matrice: { vp: 15, fp: 16, fn: 166, vn: 2803 }, case: 'fn' } }
      ],
      solution: { precision: '0,484', rappel: '0,083', f1: '0,142', rates: '166' },
      erreurs_typiques: [
        { nom: 'échange', reponse: { precision: '0,083', rappel: '0,083', f1: '0,142', rates: '166' }, code: 'ML_PRECISION_RAPPEL_ECHANGE' },
        { nom: 'moyenne', reponse: { precision: '0,484', rappel: '0,083', f1: '0,283', rates: '166' }, code: 'ML_MOYENNE_SIMPLE' },
        { nom: 'inversée', reponse: { precision: '0,484', rappel: '0,083', f1: '0,142', rates: '16' }, code: 'ML_CONFUSION_INVERSEE' }
      ]
    },
    {
      id: 'ordre-pipeline', titre: 'Pipeline dans l\'ordre', type: 'ordre', consigne: 'Ordonne.',
      elements: [{ id: 'modele' }, { id: 'echelle' }, { id: 'selection' }, { id: 'encodage' }],
      solution: ['selection', 'encodage', 'echelle', 'modele'],
      erreurs_typiques: [{ nom: 'modèle d\'abord', reponse: ['modele', 'selection', 'encodage', 'echelle'], code: 'ML_ORDRE_FAUX' }]
    },
    {
      id: 'selection-trop-beau', titre: 'Trop beau', type: 'selection-features', consigne: 'Choisis les colonnes.',
      donnees: { jeu: 'botgen', semaines: [1], test_cache: null },
      depart: { colonnes: ['session_id'].concat(MESURES), modele: { type: 'arbre', max_depth: 4 } },
      modifiable: ['colonnes'],
      objectifs: [{ type: 'sans-fuite' }, { type: 'score-min', metrique: 'f1', valeur: 0.9, jeu: 'vc' }],
      solution: { modifications: { colonnes: MESURES } },
      erreurs_typiques: [{ nom: 'garde l\'identifiant', reponse: null, code: 'ML_FUITE_IDENTIFIANT', ou: { groupe: 'ajoutees' } }]
    },
    {
      id: 'reglage-par-coeur', titre: 'Par cœur', type: 'reglage', consigne: 'Limite l\'arbre.',
      donnees: { jeu: 'botgen', semaines: [1], test_cache: null },
      depart: { colonnes: MESURES, modele: { type: 'arbre', max_depth: null } },
      modifiable: ['modele.max_depth', 'modele.min_samples_leaf'],
      objectifs: [{ type: 'ecart-max', metrique: 'f1', valeur: 0.05 }, { type: 'vc-min', metrique: 'f1', valeur: 0.9 }],
      solution: { modifications: { modele: { max_depth: 4 } } },
      erreurs_typiques: [
        { nom: 'sans limite', reponse: null, code: 'ML_SURAPPRENTISSAGE', ou: { sens: 'trop-libre' } },
        { nom: 'trop court', reponse: { modifications: { modele: { max_depth: 1 } } }, code: 'ML_SOUSAPPRENTISSAGE', ou: { sens: 'trop-contraint' } }
      ]
    },
    {
      id: 'protocole-plis', titre: 'Cinq plis', type: 'protocole', consigne: 'Répare le découpage.',
      donnees: { jeu: 'botgen', semaines: [1], echantillon: { taille: 100, graine: 0 } },
      depart: { protocole: { decoupage: 'hasard', k: 10, graine: 3 } },
      modifiable: ['protocole.decoupage', 'protocole.k', 'protocole.graine'],
      objectifs: [{ type: 'sans-contamination' }, { type: 'plis-avec-bots' }],
      solution: { modifications: { protocole: { decoupage: 'stratifie', k: 4 } } },
      erreurs_typiques: [{ nom: 'au hasard', reponse: null, code: 'ML_SANS_STRATIFICATION' }]
    },
    {
      id: 'clustering-densite', titre: 'Régler la densité', type: 'clustering', consigne: 'Isole les furtifs.',
      donnees: { jeu: 'botgen', semaines: [2] },
      depart: { clustering: { algo: 'dbscan', eps: 2, min_samples: 10, mise_echelle: 'standard', colonnes: MESURES } },
      modifiable: ['clustering.eps', 'clustering.min_samples'],
      objectifs: [{ type: 'isole-profil', profil: 'bot_furtif', purete_min: 0.9, couverture_min: 0.9 }],
      solution: { modifications: { clustering: { eps: 0.15 } } },
      erreurs_typiques: [
        { nom: 'tout fusionne', reponse: null, code: 'ML_EPS_DENSITE', ou: { sens: 'trop-libre' } },
        { nom: 'tout est bruit', reponse: { modifications: { clustering: { eps: 0.01 } } }, code: 'ML_EPS_DENSITE', ou: { sens: 'trop-contraint' } }
      ]
    },
    {
      id: 'surveillance-loup', titre: 'L\'alerte qui crie au loup', type: 'surveillance', consigne: 'Règle l\'alerte.',
      donnees: { jeu: 'botgen', reference: [2, 5] },
      depart: { colonnes: MESURES.concat(['regularite']), modele: { type: 'foret', n_estimators: 30, min_samples_leaf: 3 }, regles_alerte: [{ signal: 'linearite_souris', statistique: 'psi', seuil: 0.02 }] },
      modifiable: ['regles_alerte'],
      objectifs: [{ type: 'silence-en', jours: [6, 8] }, { type: 'alerte-en', jours: [9, 15] }],
      solution: { modifications: { regles_alerte: [{ signal: 'linearite_souris', statistique: 'psi', seuil: 0.15 }] } },
      erreurs_typiques: [{ nom: 'trop sensible', reponse: null, code: 'ML_SEUIL_ALERTE', ou: { sens: 'trop-bas' } }]
    },
    {
      id: 'deploiement-versions', titre: 'Ça marche sur mon PC', type: 'deploiement', consigne: 'Aligne le service.',
      depart: {
        entrainement: { python: '3.12.16', 'scikit-learn': '1.9.1', numpy: '2.5.5', graine: 0 },
        service: { python: '3.12.16', 'scikit-learn': '1.6.1', numpy: '2.5.5', image: 'python:3.12-slim', schema: true },
        artefact: 'pipeline', preparation: ['standard'], artefact_precedent: true
      },
      modifiable: ['service.scikit-learn'],
      objectifs: [{ type: 'charge-sans-avertissement' }],
      solution: { modifications: { service: { 'scikit-learn': '1.9.1' } } },
      erreurs_typiques: [{ nom: 'versions', reponse: null, code: 'ML_VERSIONS_DIFFERENTES' }]
    }
  ]
};
