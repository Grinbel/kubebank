'use strict';
/* Exercices rejoués par l'oracle seulement (oracle-harness.js) : ils couvrent le seuil sur la
 * probabilité (exercice seuil) et le seuil de décision d'un exercice reglage, validation
 * croisée et test caché rendu, et la pureté d'un groupe étiqueté (clustering). Ce ne sont pas des exercices publiés. */
const MESURES = ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes'];
const FORET = { type: 'foret', n_estimators: 30, min_samples_leaf: 3 };

module.exports = {
  id: 'oracle-seuils',
  exercices: [
    {
      id: 'seuil-proba', titre: 'Le prix d\'un humain bloqué', type: 'seuil', consigne: 'Règle le seuil.',
      donnees: { jeu: 'botgen' },
      jeux: { entrainement: { semaines: [1], moitie: { numero: 1, graine: 0 } }, validation: { semaines: [1], moitie: { numero: 2, graine: 0 } } },
      depart: { seuil_probabilite: 0.9, colonnes: MESURES, modele: FORET },
      modifiable: ['seuil_probabilite'],
      objectifs: [{ id: 'r', type: 'rappel-min', jeu: 'validation', valeur: 0.85 }, { id: 'b', type: 'bloque-max', jeu: 'validation', part: 0.01 }],
      solution: { modifications: { seuil_probabilite: 0.4 } },
      erreurs_typiques: [
        { nom: 'trop bas', reponse: { modifications: { seuil_probabilite: 0.02 } } },
        { nom: 'au bord', reponse: { modifications: { seuil_probabilite: 0.5 } } }
      ]
    },
    {
      id: 'reglage-seuil-rendu', titre: 'Pondérer ou déplacer le seuil', type: 'reglage', consigne: 'Déplace le seuil, puis rends.',
      donnees: { jeu: 'botgen', semaines: [1] },
      depart: { colonnes: MESURES, modele: FORET, rendu: true },
      modifiable: ['seuil', 'modele.class_weight'],
      objectifs: [{ id: 'r', type: 'vc-min', metrique: 'rappel', valeur: 0.93 }, { id: 'p', type: 'vc-min', metrique: 'precision', valeur: 0.85 }, { id: 't', type: 'test-min', metrique: 'f1', valeur: 0.85 }],
      solution: { modifications: { seuil: 0.3 } },
      erreurs_typiques: [
        { nom: 'seuil très bas', reponse: { modifications: { seuil: 0.05 } } },
        { nom: 'pondération', reponse: { modifications: { modele: { class_weight: 'balanced' } } } }
      ]
    },
    {
      id: 'etiquette-pure', titre: 'Étiqueter un groupe pur', type: 'clustering', consigne: 'Étiquette un groupe.',
      donnees: { jeu: 'botgen', semaines: [2] },
      depart: { clustering: { algo: 'dbscan', eps: 0.15, min_samples: 5, mise_echelle: 'standard', colonnes: MESURES }, etiquetage: { cluster: 1, examinees: 10 } },
      modifiable: ['etiquetage'],
      objectifs: [{ id: 'pur', type: 'etiquette-pure', part_max: 0.05 }],
      solution: { modifications: { etiquetage: { cluster: 0, examinees: 10 } } },
      erreurs_typiques: [
        { nom: 'deux groupes', reponse: { modifications: { etiquetage: { cluster: [0, 2], examinees: 10 } } } }
      ]
    }
  ]
};
