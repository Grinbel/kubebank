'use strict';
/* Vérification adverse, calculs d'adressage : /31 (RFC 3021) et /32, zéros en tête
 * (inet_pton), masques non contigus, catégories d'adresses (RFC 1918, 6598, 3927, 5737,
 * 2544, 5771/1112, 1122), forme canonique IPv6 (RFC 5952), VLSM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim } = require('./helpers.js');

const ip = NetSim.ip;

test('adverse ip : /31 = deux hôtes sans réseau ni diffusion (RFC 3021) ; /32 = une adresse', () => {
  assert.equal(ip.hostRange('10.0.0.1/31').count, 2);
  assert.equal(ip.hostRange('10.0.0.1/31').first, '10.0.0.0');
  assert.equal(ip.broadcast('10.0.0.1/31'), null);
  assert.equal(ip.hostRange('10.0.0.5/32').count, 1);
  assert.equal(ip.parseCidr('192.168.1.77/26').network, '192.168.1.64');
  assert.equal(ip.parseCidr('192.168.1.77/26').broadcast, '192.168.1.127');
});

test('adverse ip : « 010.1.1.1 » refusée (inet_pton), masque non contigu refusé', () => {
  assert.equal(ip.isIPv4('010.1.1.1'), false);
  assert.equal(ip.maskToPrefix('255.0.255.0').ok, false);
  assert.equal(ip.maskToPrefix('255.255.255.252').prefix, 30);
});

test('adverse ip : catégories des blocs spéciaux', () => {
  const cat = (a) => ip.classify(a).categorie;
  assert.equal(cat('100.64.1.1'), 'partagee-cgnat');
  assert.equal(cat('169.254.1.1'), 'lien-local');
  for (const a of ['192.0.2.1', '198.51.100.1', '203.0.113.1']) assert.equal(cat(a), 'documentation', a);
  assert.equal(cat('224.0.0.1'), 'multicast');
  assert.equal(cat('240.0.0.1'), 'reservee');
  assert.equal(cat('0.0.0.0'), 'non-specifiee');
  assert.equal(ip.isPrivate('172.31.255.255'), true);
  assert.equal(ip.isPrivate('172.32.0.1'), false);
});

test('adverse ip : IPv6 canonique (RFC 5952) — plus longue suite de zéros, la première à égalité, jamais un seul champ', () => {
  assert.equal(ip.format6('2001:0db8:0000:0000:0001:0000:0000:0001'), '2001:db8::1:0:0:1');
  assert.equal(ip.format6('2001:db8:0:0:0:0:2:1'), '2001:db8::2:1');
  assert.equal(ip.format6('2001:db8:0:1:1:1:1:1'), '2001:db8:0:1:1:1:1:1');
  assert.equal(ip.format6('2001:DB8::1'), '2001:db8::1');
});

test('adverse ip : VLSM — découpage du plus grand besoin au plus petit, sans chevauchement', () => {
  const v = ip.vlsm('10.0.0.0/24', [{ nom: 'a', hotes: 50 }, { nom: 'b', hotes: 20 }, { nom: 'c', hotes: 2 }]);
  assert.equal(v.ok, true);
  assert.deepEqual(v.allocations.map((x) => x.cidr), ['10.0.0.0/26', '10.0.0.64/27', '10.0.0.96/30']);
  assert.equal(ip.checkVlsm('10.0.0.0/24', { a: 50 }, { a: '10.0.0.0/27' }).erreurs[0].code, 'VLSM_TROP_PETIT');
  assert.equal(ip.checkVlsm('10.0.0.0/24', { a: 2 }, { a: '10.0.0.0/31' }).erreurs[0].code, 'VLSM_TROP_PETIT', 'sans RFC 3021, un /31 n\'a pas d\'hôte');
});

test('adverse ip V1 : un besoin d\'un hôte se loge dans un /30 ; un /32 n\'est pas un sous-réseau d\'hôtes', () => {
  // Règle classique du découpage : hôtes utilisables = 2^(32-p) - 2 (réseau et diffusion
  // retirés) ; p = 30 pour 1 ou 2 hôtes. Le moteur donne capacity(32) = 1 > capacity(31) = 0.
  assert.equal(ip.prefixForHosts(1), 30);
  assert.equal(ip.checkVlsm('10.0.0.0/24', { a: 1 }, { a: '10.0.0.0/30' }, { optimal: true }).ok, true);
  const r = ip.checkVlsm('10.0.0.0/24', { a: 1 }, { a: '10.0.0.4/32' }, { optimal: true });
  assert.equal(r.ok, false);
  assert.equal(r.erreurs[0].code, 'VLSM_TROP_PETIT');
});

test('adverse ip V2 : ip.vlsm accepte la forme { nom: hôtes } que checkVlsm et les exercices emploient', () => {
  // ENGINE.md §10.4 : « besoins: { nom: nbHôtes } » ; ip.checkVlsm accepte cette forme,
  // ip.vlsm répond « le besoin « S1 » doit être un entier positif ».
  const v = ip.vlsm('10.0.0.0/24', { a: 50, b: 20 });
  assert.equal(v.ok, true, JSON.stringify(v));
});
