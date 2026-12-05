'use strict';
/* Point d'entrée pour `node --test tests/mlsim/` : sous node 22, un dossier passé en
 * argument est chargé comme un module, donc via ce fichier (comme tests/sim/ et tests/linsim/). Il
 * charge chaque fichier *.test.js du dossier ; `node --test tests/mlsim/*.test.js` reste
 * équivalent. */
const fs = require('node:fs');
const path = require('node:path');

for (const f of fs.readdirSync(__dirname).sort()) {
  if (f.endsWith('.test.js')) require(path.join(__dirname, f));
}
