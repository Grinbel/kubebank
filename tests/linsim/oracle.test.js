'use strict';
/* Rejoue verification/oracle-linux.json sans VM : chaque sonde que l'oracle a trouvée
 * identique au vrai système (clone de la VM de labo, Debian 13, noyau 6.12, systemd 257)
 * doit le rester. Une divergence acceptée devrait porter une note et garder la prédiction
 * enregistrée ; l'objectif est qu'il n'y en ait aucune. Une régression du moteur se voit donc
 * ici, dans `node --test tests/linsim/`.
 *
 * Régénérer le fichier (la référence sb-linux démarrée ; crée puis supprime le clone lorc) :
 *   python3 tools/oracle_linux.py
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const harness = require('./oracle-harness.js');

const FILE = path.join(__dirname, '../../verification/oracle-linux.json');
const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));

const FAMILLES = ['fichiers', 'identites', 'namespaces', 'shell', 'processus', 'signaux', 'descripteurs', 'systemd', 'memoire', 'cgroups', 'performance'];

test('oracle Linux : au moins trente scénarios, toutes les familles, aucun en erreur, rien laissé dans le clone', () => {
  assert.ok(data.scenarios.length >= 30, data.scenarios.length + ' scénarios');
  assert.deepEqual(data.resume.scenarios_en_erreur, []);
  assert.deepEqual(data.resume.restes, []);
  for (const f of FAMILLES) assert.ok(data.scenarios.some((s) => s.famille === f), 'famille absente : ' + f);
  const sondes = data.scenarios.flatMap((sc) => sc.sondes);
  assert.equal(sondes.length, data.resume.sondes);
  assert.equal(sondes.filter((s) => s.verdict === 'identique').length, data.resume.identiques);
});

for (const sc of data.scenarios) {
  test('oracle ' + sc.id + ' : ' + sc.titre, () => {
    const preds = harness.predict(sc.moteur);
    assert.equal(preds.length, sc.sondes.length);
    sc.sondes.forEach((s, i) => {
      const where = sc.id + '/' + s.id;
      assert.equal(preds[i].id, s.id, where + ' : sondes dans un autre ordre');
      if (s.verdict === 'identique') {
        assert.equal(preds[i].prediction, s.reel, where + ' : le moteur ne reproduit plus ce que la VM a montré');
      } else {
        assert.ok(s.note, where + ' : divergence sans note explicative');
        assert.equal(preds[i].prediction, s.prediction, where + ' : la prédiction a changé depuis la note');
      }
    });
  });
}
