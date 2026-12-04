'use strict';
/* Adresses : IPv4, CIDR, masques, plages, adresses spéciales, VLSM, agrégation, IPv6.
 * Références : RFC 791, 950, 1918, 3021, 4632, 5737, 5952, 6598, 6890, 4291. */
const test = require('node:test');
const assert = require('node:assert/strict');
const NetSim = require('../../theme/sim/engine.js');
const ip = NetSim.ip;

test('parse4 accepte la notation pointée et refuse les formes ambiguës', () => {
  assert.equal(ip.parse4('192.168.1.10').n, 0xc0a8010a);
  assert.equal(ip.parse4('0.0.0.0').n, 0);
  assert.equal(ip.parse4('255.255.255.255').n, 0xffffffff);
  assert.equal(ip.parse4('256.1.1.1').code, 'IP_OCTET_HORS_PLAGE');
  assert.equal(ip.parse4('10.1.1').code, 'IP_SYNTAXE');
  assert.equal(ip.parse4('10.1.1.1.1').code, 'IP_SYNTAXE');
  assert.equal(ip.parse4('10.a.1.1').code, 'IP_SYNTAXE');
  /* inet_aton lirait 010 en octal : le moteur refuse plutôt que de deviner. */
  assert.equal(ip.parse4('010.0.0.1').code, 'IP_ZERO_INITIAL');
  assert.equal(ip.format4(0x0a000001), '10.0.0.1');
});

test('masque et préfixe se convertissent dans les deux sens, masques contigus seulement', () => {
  assert.equal(ip.prefixToMask(24), '255.255.255.0');
  assert.equal(ip.prefixToMask(0), '0.0.0.0');
  assert.equal(ip.prefixToMask(32), '255.255.255.255');
  assert.equal(ip.prefixToMask(27), '255.255.255.224');
  assert.equal(ip.prefixToMask(33), null);
  assert.equal(ip.maskToPrefix('255.255.255.240').prefix, 28);
  assert.equal(ip.maskToPrefix('255.255.248.0').prefix, 21);
  assert.equal(ip.maskToPrefix('0.0.0.0').prefix, 0);
  assert.equal(ip.maskToPrefix('255.0.255.0').code, 'MASQUE_NON_CONTIGU');
  assert.equal(ip.maskToPrefix('255.255.255.1').code, 'MASQUE_NON_CONTIGU');
  assert.equal(ip.wildcard(24), '0.0.0.255');
});

test('parseCidr calcule réseau, diffusion et taille', () => {
  const c = ip.parseCidr('192.168.10.77/26');
  assert.equal(c.network, '192.168.10.64');
  assert.equal(c.broadcast, '192.168.10.127');
  assert.equal(c.mask, '255.255.255.192');
  assert.equal(c.size, 64);
  const m = ip.parseCidr('10.1.2.3/255.255.0.0');
  assert.equal(m.prefix, 16);
  assert.equal(m.network, '10.1.0.0');
  assert.equal(ip.parseCidr('10.0.0.0/33').code, 'PREFIXE_HORS_PLAGE');
  assert.equal(ip.parseCidr('10.0.0.5/24', { strict: true }).code, 'BITS_HOTE');
  assert.equal(ip.parseCidr('10.0.0.0/24', { strict: true }).ok, true);
  assert.equal(ip.parseCidr('10.0.0.1', { requirePrefix: true }).code, 'CIDR_SANS_PREFIXE');
  assert.equal(ip.parseCidr('10.0.0.1').prefix, 32);
});

test('plage d\'hôtes : cas général, /31 (RFC 3021) et /32', () => {
  assert.deepEqual(
    (({ first, last, count }) => ({ first, last, count }))(ip.hostRange('172.16.5.130/25')),
    { first: '172.16.5.129', last: '172.16.5.254', count: 126 },
  );
  const p31 = ip.hostRange('10.0.0.0/31');
  assert.equal(p31.first, '10.0.0.0');
  assert.equal(p31.last, '10.0.0.1');
  assert.equal(p31.count, 2);
  assert.equal(ip.broadcast('10.0.0.0/31'), null);
  const p32 = ip.hostRange('10.9.9.9/32');
  assert.equal(p32.first, '10.9.9.9');
  assert.equal(p32.count, 1);
  assert.equal(ip.broadcast('10.9.9.9/32'), null);
  assert.equal(ip.hostRange('10.0.0.0/30').count, 2);
  assert.equal(ip.hostRange('0.0.0.0/0').count, 4294967294);
});

test('appartenance, inclusion et chevauchement', () => {
  assert.equal(ip.contains('10.0.0.0/8', '10.255.1.1'), true);
  assert.equal(ip.contains('10.0.0.0/8', '11.0.0.1'), false);
  assert.equal(ip.contains('0.0.0.0/0', '8.8.8.8'), true);
  assert.equal(ip.containsNet('10.0.0.0/16', '10.0.4.0/24'), true);
  assert.equal(ip.containsNet('10.0.4.0/24', '10.0.0.0/16'), false);
  assert.equal(ip.overlaps('10.0.0.0/16', '10.0.4.0/24'), true);
  assert.equal(ip.overlaps('10.0.0.0/25', '10.0.0.128/25'), false);
  assert.equal(ip.overlaps('192.168.1.0/24', '192.168.1.128/26'), true);
});

test('représentation binaire avec partie réseau et partie hôte', () => {
  const b = ip.toBinary('10.1.2.3', 20);
  assert.equal(b.dotted, '00001010.00000001.00000010.00000011');
  assert.equal(b.network, '00001010000000010000');
  assert.equal(b.host, '001000000011');
  assert.equal(ip.fromBinary('11000000.10101000.00000001.00000001'), '192.168.1.1');
});

test('adresses spéciales : RFC 1918, 6598, bouclage, lien local, multicast, documentation', () => {
  assert.equal(ip.classify('10.20.30.40').categorie, 'privee');
  assert.equal(ip.classify('172.16.0.1').categorie, 'privee');
  assert.equal(ip.classify('172.31.255.255').categorie, 'privee');
  assert.equal(ip.classify('172.32.0.1').categorie, 'publique');
  assert.equal(ip.classify('192.168.0.1').rfc, 'RFC 1918');
  assert.equal(ip.classify('100.64.0.1').categorie, 'partagee-cgnat');
  assert.equal(ip.classify('100.127.255.255').categorie, 'partagee-cgnat');
  assert.equal(ip.classify('100.128.0.1').categorie, 'publique');
  assert.equal(ip.classify('127.0.0.53').categorie, 'bouclage');
  assert.equal(ip.classify('169.254.169.254').categorie, 'lien-local');
  assert.equal(ip.classify('224.0.0.251').categorie, 'multicast');
  assert.equal(ip.classify('239.255.255.250').categorie, 'multicast');
  assert.equal(ip.classify('203.0.113.9').categorie, 'documentation');
  assert.equal(ip.classify('255.255.255.255').categorie, 'diffusion-limitee');
  assert.equal(ip.classify('0.0.0.0').categorie, 'non-specifiee');
  assert.equal(ip.classify('8.8.8.8').routable, true);
  assert.equal(ip.classify('10.0.0.1').routable, false);
});

test('VLSM : du plus grand besoin au plus petit, blocs alignés', () => {
  const r = ip.vlsm('192.168.1.0/24', [
    { nom: 'B', hotes: 25 }, { nom: 'A', hotes: 100 }, { nom: 'C', hotes: 2 }, { nom: 'D', hotes: 50 },
  ]);
  assert.equal(r.ok, true);
  const byName = Object.fromEntries(r.allocations.map((a) => [a.nom, a.cidr]));
  assert.deepEqual(byName, {
    A: '192.168.1.0/25', D: '192.168.1.128/26', B: '192.168.1.192/27', C: '192.168.1.224/30',
  });
  const p2p = ip.vlsm('10.0.0.0/30', [{ nom: 'lien', hotes: 2 }], { rfc3021: true });
  assert.equal(p2p.allocations[0].cidr, '10.0.0.0/31');
  assert.equal(ip.vlsm('10.0.0.0/28', [{ nom: 'X', hotes: 20 }]).code, 'VLSM_ESPACE_INSUFFISANT');
  assert.equal(ip.prefixForHosts(126), 25);
  assert.equal(ip.prefixForHosts(127), 24);
  assert.equal(ip.prefixForHosts(2), 30);
});

test('vérification d\'un plan VLSM : erreurs localisées, sans la bonne valeur', () => {
  const besoins = [{ nom: 'A', hotes: 100 }, { nom: 'B', hotes: 50 }];
  const ok = ip.checkVlsm('10.0.0.0/24', besoins, { A: '10.0.0.0/25', B: '10.0.0.128/26' });
  assert.equal(ok.ok, true);
  const bad = ip.checkVlsm('10.0.0.0/24', besoins, { A: '10.0.0.0/26', B: '10.0.0.48/27' });
  const codes = bad.erreurs.map((e) => e.code + ':' + e.champ).sort();
  assert.deepEqual(codes, ['VLSM_BITS_HOTE:B', 'VLSM_TROP_PETIT:A']);
  const ov = ip.checkVlsm('10.0.0.0/24', besoins, { A: '10.0.0.0/25', B: '10.0.0.64/26' });
  assert.equal(ov.erreurs[0].code, 'VLSM_CHEVAUCHEMENT');
  const out = ip.checkVlsm('10.0.0.0/24', besoins, { A: '10.0.1.0/25', B: '10.0.0.128/26' });
  assert.equal(out.erreurs[0].code, 'VLSM_HORS_BLOC');
  for (const e of bad.erreurs.concat(ov.erreurs, out.erreurs)) {
    assert.equal(JSON.stringify(e).match(/\d+\.\d+\.\d+\.\d+/), null, 'une erreur VLSM ne cite aucune adresse');
  }
});

test('agrégation et résumé de routes (RFC 4632)', () => {
  assert.deepEqual(ip.aggregate(['10.0.0.0/24', '10.0.1.0/24']).prefixes, ['10.0.0.0/23']);
  assert.deepEqual(ip.aggregate(['10.0.1.0/24', '10.0.2.0/24']).prefixes, ['10.0.1.0/24', '10.0.2.0/24']);
  assert.deepEqual(ip.aggregate(['10.0.0.0/25', '10.0.0.128/25', '10.0.1.0/24']).prefixes, ['10.0.0.0/23']);
  const s = ip.summarize(['172.16.4.0/24', '172.16.5.0/24', '172.16.6.0/24', '172.16.7.0/24']);
  assert.equal(s.cidr, '172.16.4.0/22');
  assert.equal(s.exact, true);
  const s2 = ip.summarize(['172.16.4.0/24', '172.16.7.0/24']);
  assert.equal(s2.cidr, '172.16.4.0/22');
  assert.equal(s2.exact, false);
  assert.equal(ip.subnets('10.0.0.0/24', 26).subnets[3], '10.0.0.192/26');
});

test('IPv6 : analyse et forme canonique RFC 5952', () => {
  assert.equal(ip.format6('2001:db8:0:0:1:0:0:1'), '2001:db8::1:0:0:1');
  assert.equal(ip.format6('2001:0db8:0000:0000:0000:0000:0002:0001'), '2001:db8::2:1');
  assert.equal(ip.format6('2001:db8:0:1:1:1:1:1'), '2001:db8:0:1:1:1:1:1');
  assert.equal(ip.format6('2001:DB8::1'), '2001:db8::1');
  assert.equal(ip.format6('0:0:0:0:0:0:0:1'), '::1');
  assert.equal(ip.format6('0:0:0:0:0:0:0:0'), '::');
  assert.equal(ip.format6('fe80:0:0:0:0:0:0:0'), 'fe80::');
  assert.equal(ip.format6('2001:db8:0:0:0:1:0:0'), '2001:db8::1:0:0');
  assert.equal(ip.format6('::ffff:192.0.2.1'), '::ffff:192.0.2.1');
  assert.equal(ip.format6('::ffff:c000:201'), '::ffff:192.0.2.1');
  assert.equal(ip.expand6('2001:db8::1'), '2001:0db8:0000:0000:0000:0000:0000:0001');
  assert.equal(ip.parse6('2001:db8::1::2').code, 'IP6_DOUBLE_COMPRESSION');
  assert.equal(ip.parse6('2001:db8:12345::1').code, 'IP6_GROUPE');
  assert.equal(ip.parse6('1:2:3:4:5:6:7').code, 'IP6_NB_GROUPES');
  assert.equal(ip.parse6('1:2:3:4:5:6:7:8:9').code, 'IP6_NB_GROUPES');
  assert.equal(ip.parse6('fe80::1%eth0').zone, 'eth0');
});

test('IPv6 : préfixes, appartenance et blocs spéciaux', () => {
  const c = ip.parseCidr6('2001:db8:abcd:12::1/64');
  assert.equal(c.network, '2001:db8:abcd:12::');
  assert.equal(c.last, '2001:db8:abcd:12:ffff:ffff:ffff:ffff');
  assert.equal(ip.contains6('2001:db8::/32', '2001:db8:ffff::1'), true);
  assert.equal(ip.contains6('2001:db8::/32', '2001:db9::1'), false);
  assert.equal(ip.overlaps6('fd00::/8', 'fd12:3456::/48'), true);
  assert.equal(ip.classify6('fe80::1').categorie, 'lien-local');
  assert.equal(ip.classify6('fd12:3456::1').categorie, 'unique-locale');
  assert.equal(ip.classify6('::1').categorie, 'bouclage');
  assert.equal(ip.classify6('ff02::1').categorie, 'multicast');
  assert.equal(ip.classify6('2a01:cb00::1').categorie, 'globale');
  assert.equal(ip.version('10.0.0.1/8'), 4);
  assert.equal(ip.version('2001:db8::/32'), 6);
  assert.equal(ip.version('nimporte'), 0);
});
