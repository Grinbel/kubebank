'use strict';
/* Rejoue verification/oracle-reseau.json sans root ni namespace : chaque sonde que
 * l'oracle a trouvée identique au vrai noyau doit le rester. Une divergence acceptée
 * doit porter une note et garder la prédiction enregistrée. Une régression du moteur se
 * voit donc ici, dans `node --test tests/sim/`.
 *
 * Régénérer le fichier (root, namespaces réseau) :
 *   sudo env "PATH=$PATH" python3 tools/oracle_netns.py
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./oracle-harness.js');

const FILE = path.join(__dirname, '../../verification/oracle-reseau.json');
const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));

test('oracle : au moins quinze topologies, aucun scénario en erreur, aucun namespace restant', () => {
  assert.ok(data.scenarios.length >= 15, data.scenarios.length + ' scénarios');
  assert.deepEqual(data.resume.scenarios_en_erreur, []);
  assert.deepEqual(data.resume.namespaces_restants, []);
  const compared = data.scenarios.flatMap((sc) => sc.sondes).filter((s) => s.type !== 'avance' && s.type !== 'retirer-service');
  assert.equal(compared.length, data.resume.sondes);
});

for (const sc of data.scenarios) {
  test('oracle ' + sc.id + ' : ' + sc.titre, () => {
    const preds = harness.predict({ topologie: sc.topologie, date: sc.date, sondes: sc.sondes });
    assert.equal(preds.length, sc.sondes.length);
    sc.sondes.forEach((s, i) => {
      if (s.type === 'avance' || s.type === 'retirer-service') return;
      const where = sc.id + '/' + s.id;
      if (s.verdict === 'identique') {
        assert.equal(preds[i].prediction, s.reel, where + ' : le moteur ne reproduit plus la sortie réelle');
      } else {
        assert.ok(s.note, where + ' : divergence sans note explicative');
        assert.equal(preds[i].prediction, s.prediction, where + ' : la prédiction a changé depuis la note');
      }
    });
  });
}
