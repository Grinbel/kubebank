'use strict';
/* Catalogue des diagnostics : trois indices gradués par code, aucun ne révèle une
 * valeur de solution ; tout code émis par le moteur existe dans le catalogue. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { NetSim } = require('./helpers.js');

const SRC = fs.readFileSync(path.join(__dirname, '../../theme/sim/engine.js'), 'utf8');

test('chaque code a un titre, une couche, une catégorie et trois indices', () => {
  const cat = NetSim.diag.catalogue;
  assert.ok(Object.keys(cat).length >= 130);
  for (const [code, e] of Object.entries(cat)) {
    assert.equal(e.code, code);
    assert.equal(typeof e.titre, 'string');
    assert.equal(e.indices.length, 3, code);
    for (const h of e.indices) assert.ok(h.length > 15, code);
  }
});

test('aucun indice ne contient de valeur : adresse, préfixe, nombre, port', () => {
  for (const [code, e] of Object.entries(NetSim.diag.catalogue)) {
    for (const h of NetSim.diag.hints(code, { noeud: 'X', interface: 'eth9', champ: 'champ', chaine: 'C', table: 't', sens: 'aller', nom: 'n', zone: 'z', pair: 'p' })) {
      assert.doesNotMatch(h, /\d+\.\d+\.\d+\.\d+/, code);
      assert.doesNotMatch(h, /\/\d+/, code);
      assert.doesNotMatch(h, /\b\d+\b/, code + ' : ' + h);
      assert.doesNotMatch(h, /[0-9a-f]{1,4}:[0-9a-f:]+/i, code);
      assert.doesNotMatch(h, /\{[a-z]+\}/, code + ' : espace réservé non rempli');
    }
  }
});

test('indices : le troisième est le plus précis, sans placeholder vide', () => {
  const h = NetSim.diag.hints('PAS_DE_ROUTE', { noeud: 'r1', champ: 'routes' });
  assert.equal(h.length, 3);
  assert.ok(h[2].length >= h[0].length);
  const d = NetSim.diag.make('PARE_FEU_DROP', { noeud: 'fw', chaine: 'FORWARD', table: 'filter', etape: 3 }, 'constat');
  assert.deepEqual(Object.keys(d).sort(), ['categorie', 'chaine', 'champ', 'code', 'constat', 'couche', 'etape', 'indices', 'interface', 'noeud', 'sens', 'table', 'titre'].sort());
  assert.throws(() => NetSim.diag.make('CODE_INEXISTANT', {}));
});

test('tout code utilisé par le moteur existe dans le catalogue', () => {
  const used = new Set();
  for (const m of SRC.matchAll(/diag\.make\('([A-Z0-9_]+)'/g)) used.add(m[1]);
  for (const m of SRC.matchAll(/(?<![a-z])(?:code|dcode): '([A-Z][A-Z0-9_]{3,})'/g)) used.add(m[1]);
  const missing = Array.from(used).filter((c) => !NetSim.diag.catalogue[c] && !/^(IP_|CIDR_|PREFIXE_|BITS_|MASQUE_|NF_|IP6_)/.test(c));
  assert.deepEqual(missing, []);
});

test('les diagnostics produits par une simulation portent étape et localisation', () => {
  const t = {
    nodes: [
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['10.0.0.1/24'] }] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['10.0.0.2/24'] }], firewall: ['-P INPUT DROP'] },
    ],
    links: [{ a: 'a:eth0', b: 'b:eth0' }],
  };
  const r = NetSim.build(t).ping('a', 'b');
  const d = r.diagnostic;
  assert.equal(d.code, 'PARE_FEU_POLITIQUE');
  assert.equal(d.noeud, 'b');
  assert.equal(d.chaine, 'INPUT');
  assert.equal(d.table, 'filter');
  assert.equal(typeof d.etape, 'number');
  assert.equal(r.evenements[d.etape - 1].diag, d);
});
