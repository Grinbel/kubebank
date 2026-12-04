'use strict';
/* Vérification adverse, DNS : CNAME vers NXDOMAIN (même zone et autre zone), NODATA, TTL
 * négatif (RFC 2308), décompte des TTL en cache, renvoi sans autorité, sections d'une
 * réponse d'autorité (BIND 9.18), hosts avant DNS, ndots et domaines de recherche (glibc),
 * getent hosts. Attendus mesurés sur de vrais namespaces avec BIND 9.18 (named), glibc 2.39
 * et dig 9.18 (« dig +nocookie +noedns »), topologie T13 du banc
 * .cache/sysbank/verif-moteur-netns.py. Un test rouge signale un défaut (rapport
 * .cache/sysbank/verif-moteur.md). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim } = require('./helpers.js');

const R = NetSim.render;

const RACINE = '$ORIGIN .\n$TTL 86400\n@ IN SOA a.root.test. hostmaster.root.test. 1 7200 900 1209600 3600\n@ IN NS a.root.test.\na.root.test. IN A 10.53.0.53\n'
  + 'exemple.fr. IN NS ns1.exemple.fr.\nns1.exemple.fr. IN A 10.53.0.53\nautre.test. IN NS ns.autre.test.\nns.autre.test. IN A 10.53.0.54\n';
const EXEMPLE = '$ORIGIN exemple.fr.\n$TTL 3600\n@   IN SOA ns1 hostmaster 2026120401 7200 900 1209600 300\n@   IN NS ns1\nns1 IN A 10.53.0.53\n'
  + 'www IN CNAME absent\nmail IN CNAME txtonly\ntxtonly IN TXT "rien"\nweb IN A 10.53.0.80\nrr IN A 10.53.0.81\nrr IN A 10.53.0.82\na.b IN A 10.53.0.83\n'
  + 'ext IN CNAME cible.autre.test.\ncourt 60 IN A 10.53.0.84\nsub IN NS ns.autre.test.\n';
const AUTRE = '$ORIGIN autre.test.\n$TTL 600\n@ IN SOA ns hostmaster 1 7200 900 1209600 60\n@ IN NS ns\nns IN A 10.53.0.54\nweb IN A 10.53.0.90\n';
const SUB = '$ORIGIN sub.exemple.fr.\n$TTL 600\n@ IN SOA ns.autre.test. hostmaster.autre.test. 1 7200 900 1209600 120\n@ IN NS ns.autre.test.\nx IN A 10.53.0.91\n';

/* auth1 sert la racine et exemple.fr, auth2 sert autre.test et sub.exemple.fr, rec est un
 * résolveur récursif dont l'indice de racine est auth1. */
function T13() {
  return {
    nodes: [
      { id: 'auth1', interfaces: [{ name: 'eth0', addresses: ['10.53.0.53/24'] }], services: [{ type: 'dns', zones: [RACINE, EXEMPLE] }] },
      { id: 'auth2', interfaces: [{ name: 'eth0', addresses: ['10.53.0.54/24'] }], services: [{ type: 'dns', zones: [AUTRE, SUB] }] },
      { id: 'rec', interfaces: [{ name: 'eth0', addresses: ['10.53.0.99/24'] }], services: [{ type: 'dns', recursion: true, roots: [{ name: 'a.root.test', ip: '10.53.0.53' }] }] },
      { id: 'cli1', interfaces: [{ name: 'eth0', addresses: ['10.53.0.10/24'] }], dns: { nameservers: ['10.53.0.99'], search: ['exemple.fr'], ndots: 1, hosts: ['10.9.9.9 web.exemple.fr web'], nsswitch: ['files', 'dns'] } },
      { id: 'cli2', interfaces: [{ name: 'eth0', addresses: ['10.53.0.11/24'] }], dns: { nameservers: ['10.53.0.99'], search: ['autre.test', 'exemple.fr'], ndots: 2, hosts: ['10.9.9.9 web.exemple.fr web'], nsswitch: ['dns', 'files'] } },
      { id: 'sw', type: 'switch', ports: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] },
    ],
    links: [{ a: 'auth1:eth0', b: 'sw:p1' }, { a: 'auth2:eth0', b: 'sw:p2' }, { a: 'rec:eth0', b: 'sw:p3' }, { a: 'cli1:eth0', b: 'sw:p4' }, { a: 'cli2:eth0', b: 'sw:p5' }],
  };
}

/* Même résumé que le banc : statut, drapeaux et nombres d'enregistrements, puis les RR. */
function digNorm(lines) {
  const out = [];
  for (const l of lines) {
    let m = /status: (\w+)/.exec(l);
    if (m) out.push('status ' + m[1]);
    m = /^;; flags: ([a-z ]*); QUERY: \d+, ANSWER: (\d+), AUTHORITY: (\d+), ADDITIONAL: (\d+)/.exec(l);
    if (m) out.push('flags ' + m[1].trim() + ' A' + m[2] + ' N' + m[3] + ' X' + m[4]);
    if (l && !l.startsWith(';')) out.push(l.trim().split(/\s+/).join(' '));
  }
  return out;
}
const SOA_EX = (ttl) => 'exemple.fr. ' + ttl + ' IN SOA ns1.exemple.fr. hostmaster.exemple.fr. 2026120401 7200 900 1209600 300';
const dig = (net, nom, opts) => digNorm(R.dig(net.dig('cli1', nom, 'A', Object.assign({ server: '10.53.0.99' }, opts || {}))));
const getent = (net, de, nom, opts) => R.getent(net.resolve(de, nom, opts || {})).map((l) => l.trim().split(/\s+/).join(' '));

test('adverse dns : CNAME vers un nom absent de la même zone = NXDOMAIN avec le CNAME (RFC 6604)', () => {
  const net = NetSim.build(T13());
  assert.deepEqual(dig(net, 'www.exemple.fr'), ['status NXDOMAIN', 'flags qr rd ra A1 N1 X0', 'www.exemple.fr. 3600 IN CNAME absent.exemple.fr.', SOA_EX(300)]);
});

test('adverse dns D13 : CNAME vers une autre zone où la cible n\'existe pas = NXDOMAIN (racine et zone sur le même serveur)', () => {
  // Réel (T13-02, named 9.18 récursif).
  const net = NetSim.build(T13());
  assert.deepEqual(dig(net, 'ext.exemple.fr'), ['status NXDOMAIN', 'flags qr rd ra A1 N1 X0', 'ext.exemple.fr. 3600 IN CNAME cible.autre.test.',
    'autre.test. 60 IN SOA ns.autre.test. hostmaster.autre.test. 1 7200 900 1209600 60']);
});

test('adverse dns : CNAME vers un nom sans A = NODATA ; NXDOMAIN avec TTL négatif = min(TTL du SOA, minimum)', () => {
  const net = NetSim.build(T13());
  assert.deepEqual(dig(net, 'mail.exemple.fr'), ['status NOERROR', 'flags qr rd ra A1 N1 X0', 'mail.exemple.fr. 3600 IN CNAME txtonly.exemple.fr.', SOA_EX(300)]);
  assert.deepEqual(dig(net, 'nope.exemple.fr'), ['status NXDOMAIN', 'flags qr rd ra A0 N1 X0', SOA_EX(300)]);
});

test('adverse dns : le cache du résolveur décompte les TTL positifs et négatifs', () => {
  const net = NetSim.build(T13());
  assert.deepEqual(dig(net, 'court.exemple.fr'), ['status NOERROR', 'flags qr rd ra A1 N0 X0', 'court.exemple.fr. 60 IN A 10.53.0.84']);
  dig(net, 'nope.exemple.fr');
  net.advance(5);
  assert.deepEqual(dig(net, 'court.exemple.fr'), ['status NOERROR', 'flags qr rd ra A1 N0 X0', 'court.exemple.fr. 55 IN A 10.53.0.84']);
  assert.deepEqual(dig(net, 'nope.exemple.fr'), ['status NXDOMAIN', 'flags qr rd ra A0 N1 X0', SOA_EX(295)]);
});

test('adverse dns : délégation vers un serveur hors zone (sans colle nécessaire) et renvoi sans AA', () => {
  const net = NetSim.build(T13());
  assert.deepEqual(dig(net, 'x.sub.exemple.fr'), ['status NOERROR', 'flags qr rd ra A1 N0 X0', 'x.sub.exemple.fr. 600 IN A 10.53.0.91']);
  assert.deepEqual(dig(net, 'x.sub.exemple.fr', { server: '10.53.0.53', norecurse: true }), ['status NOERROR', 'flags qr A0 N1 X0', 'sub.exemple.fr. 3600 IN NS ns.autre.test.']);
});

test('adverse dns D14 : réponse d\'autorité sans récursion : NS en autorité et colle en additionnel (minimal-responses no-auth-recursive)', () => {
  // Réel (T13-11) : BIND 9.18 par défaut ne retire AUTHORITY et ADDITIONAL que des réponses
  // récursives ; « dig +norec » reçoit donc NS et colle.
  const net = NetSim.build(T13());
  assert.deepEqual(dig(net, 'web.exemple.fr', { server: '10.53.0.53', norecurse: true }), ['status NOERROR', 'flags qr aa A1 N1 X1',
    'web.exemple.fr. 3600 IN A 10.53.0.80', 'exemple.fr. 3600 IN NS ns1.exemple.fr.', 'ns1.exemple.fr. 3600 IN A 10.53.0.53']);
});

test('adverse dns : nsswitch, hosts, ndots et domaines de recherche comme glibc (getent ahosts)', () => {
  const net = NetSim.build(T13());
  const trio = (ip, nom) => [ip + ' STREAM ' + nom, ip + ' DGRAM', ip + ' RAW'];
  assert.deepEqual(getent(net, 'cli1', 'web'), trio('10.9.9.9', 'web.exemple.fr'), 'files avant dns');
  assert.deepEqual(getent(net, 'cli2', 'web.exemple.fr'), trio('10.53.0.80', 'web.exemple.fr'), 'dns avant files');
  assert.deepEqual(getent(net, 'cli2', 'a.b'), trio('10.53.0.83', 'a.b.exemple.fr'), 'ndots:2, un point : recherche d\'abord');
  assert.deepEqual(getent(net, 'cli2', 'web'), trio('10.53.0.90', 'web.autre.test'), 'premier domaine de recherche');
  assert.deepEqual(getent(net, 'cli1', 'txtonly'), [], 'NODATA puis nom seul : échec');
  assert.deepEqual(getent(net, 'cli1', 'www'), [], 'CNAME vers NXDOMAIN via la recherche');
  assert.deepEqual(getent(net, 'cli1', 'web.exemple.fr.'), trio('10.53.0.80', 'web.exemple.fr'), 'point final : hosts ne connaît pas « web.exemple.fr. »');
});

test('adverse dns D15 : getent hosts affiche une ligne par adresse', () => {
  // Réel (T13-16) : « 10.53.0.81 rr.exemple.fr » puis « 10.53.0.82 rr.exemple.fr »
  // (print_hosts de getent parcourt h_addr_list).
  const net = NetSim.build(T13());
  assert.deepEqual(getent(net, 'cli1', 'rr', { mode: 'hosts' }), ['10.53.0.81 rr.exemple.fr', '10.53.0.82 rr.exemple.fr']);
});
