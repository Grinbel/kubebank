'use strict';
/* DNS : zones, délégation et colle, récursion pas à pas, cache et TTL, NXDOMAIN et
 * NODATA, CNAME, hosts et nsswitch, search et ndots, requêtes en UDP 53 simulé. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, build, hintsAreClean } = require('./helpers.js');

const ROOT = [
  '$ORIGIN .',
  '$TTL 86400',
  '@ IN SOA a.root-servers.net. nstld.example. 1 1800 900 604800 86400',
  '@ IN NS a.root-servers.net.',
  'a.root-servers.net. IN A 10.53.0.1',
  'com. IN NS ns.com.',
  'ns.com. IN A 10.53.0.2',
].join('\n');

const COM = [
  '$ORIGIN com.',
  '$TTL 172800',
  '@ IN SOA ns.com. admin.com. 1 1800 900 604800 900',
  '@ IN NS ns.com.',
  'ns IN A 10.53.0.2',
  'example IN NS ns1.example.com.',
  'ns1.example IN A 10.53.0.3',
  'sansglue IN NS ns.sansglue.com.',
  'boiteux IN NS ns1.example.com.',
].join('\n');

const EXAMPLE = [
  '$ORIGIN example.com.',
  '$TTL 300',
  '@ IN SOA ns1 hostmaster (',
  '    2026060101 ; serial',
  '    3600 900 1209600 60 )',
  '@ IN NS ns1',
  'ns1 IN A 10.53.0.3',
  'www IN A 192.0.2.10',
  'web IN CNAME www',
  'mail IN MX 10 mx1',
  'mx1 IN A 192.0.2.25',
  'txt IN TXT "v=spf1 -all"',
  'a.b.c IN A 192.0.2.99',
  '* IN A 192.0.2.200',
].join('\n');

function hierarchy(over) {
  const host = (id, ipaddr, services, extra) => Object.assign({
    id, interfaces: [{ name: 'eth0', addresses: [ipaddr + '/24'] }], services: services || [],
  }, extra || {});
  const t = {
    nodes: [
      { id: 'sw', type: 'switch', ports: [{ name: 'p1' }, { name: 'p2' }, { name: 'p3' }, { name: 'p4' }, { name: 'p5' }] },
      host('root', '10.53.0.1', [{ type: 'dns', zones: [ROOT] }]),
      host('tld', '10.53.0.2', [{ type: 'dns', zones: [COM] }]),
      host('auth', '10.53.0.3', [{ type: 'dns', zones: [EXAMPLE] }]),
      host('resolver', '10.53.0.53', [{ type: 'dns', recursion: true, roots: [{ name: 'a.root-servers.net', ip: '10.53.0.1' }] }]),
      host('pc', '10.53.0.100', [], { dns: { nameservers: ['10.53.0.53'], search: ['example.com'] } }),
    ],
    links: [
      { a: 'root:eth0', b: 'sw:p1' }, { a: 'tld:eth0', b: 'sw:p2' }, { a: 'auth:eth0', b: 'sw:p3' },
      { a: 'resolver:eth0', b: 'sw:p4' }, { a: 'pc:eth0', b: 'sw:p5' },
    ],
  };
  if (over) over(t);
  return t;
}

test('fichier de zone : $ORIGIN, $TTL, @, parenthèses, noms relatifs', () => {
  const z = NetSim.dns.parseZone(EXAMPLE);
  assert.deepEqual(z.errors, []);
  assert.equal(z.origin, 'example.com.');
  const soa = z.records.find((r) => r.type === 'SOA');
  assert.equal(soa.data.mname, 'ns1.example.com.');
  assert.equal(soa.data.minimum, 60);
  assert.equal(soa.ttl, 300);
  assert.equal(z.records.find((r) => r.type === 'MX').data.exchange, 'mx1.example.com.');
  assert.equal(z.records.find((r) => r.type === 'TXT').data, 'v=spf1 -all');
  const bad = NetSim.dns.parseZone('$ORIGIN x.\nwww IN A 300.1.1.1\nfoo IN BIDULE 1');
  assert.deepEqual(bad.errors.map((e) => e.ligne), [2, 3]);
});

test('serveur faisant autorité : réponse, renvoi avec colle, NXDOMAIN, NODATA, nœud vide, joker', () => {
  const ex = NetSim.dns.compileZone(EXAMPLE);
  let a = NetSim.dns.authAnswer(ex, 'www.example.com', 'A');
  assert.equal(a.aa, true);
  assert.deepEqual(a.answer.map((r) => r.data), ['192.0.2.10']);
  a = NetSim.dns.authAnswer(ex, 'www.example.com', 'AAAA');
  assert.equal(a.kind, 'nodata');
  assert.equal(a.rcode, 'NOERROR');
  assert.equal(a.authority[0].type, 'SOA');
  assert.equal(a.authority[0].ttl, 60);
  a = NetSim.dns.authAnswer(ex, 'b.c.example.com', 'A');
  assert.equal(a.kind, 'nodata');
  a = NetSim.dns.authAnswer(ex, 'nimporte.example.com', 'A');
  assert.deepEqual(a.answer.map((r) => [r.name, r.data]), [['nimporte.example.com.', '192.0.2.200']]);
  const com = NetSim.dns.compileZone(COM);
  a = NetSim.dns.authAnswer(com, 'www.example.com', 'A');
  assert.equal(a.kind, 'referral');
  assert.equal(a.aa, false);
  assert.deepEqual(a.authority.map((r) => r.data), ['ns1.example.com.']);
  assert.deepEqual(a.additional.map((r) => r.data), ['10.53.0.3']);
  a = NetSim.dns.authAnswer(com, 'absent.com', 'A');
  assert.equal(a.rcode, 'NXDOMAIN');
  a = NetSim.dns.authAnswer(ex, 'web.example.com', 'A');
  assert.deepEqual(a.answer.map((r) => r.type), ['CNAME', 'A']);
});

test('récursion pas à pas : racine, TLD, zone, puis cache avec TTL décroissant', () => {
  const net = build(hierarchy());
  const r = net.dig('pc', 'www.example.com', 'A');
  assert.equal(r.statut, 'NOERROR');
  assert.equal(r.drapeaux, 'qr rd ra');
  assert.deepEqual(r.reponse.map((x) => x.data), ['192.0.2.10']);
  assert.deepEqual(r.etapes.map((e) => e.serveur), ['a.root-servers.net.', 'ns.com.', 'ns1.example.com.']);
  assert.match(r.etapes[0].resultat, /renvoi vers com\./);
  assert.match(r.etapes[1].resultat, /renvoi vers example\.com\./);
  assert.ok(r.evenements.some((e) => e.type === 'dns-requete' && e.paquet.some((c) => c.proto === 'UDP' && c.champs.dport === 53)));
  const lines = NetSim.render.dig(r);
  assert.ok(lines.includes('www.example.com.\t300\tIN\tA\t192.0.2.10'));
  net.advance(100);
  const r2 = net.dig('pc', 'www.example.com', 'A');
  assert.equal(r2.etapes.length, 0);
  assert.equal(r2.reponse[0].ttl, 200);
  assert.ok(net.dnsCache('resolver').some((e) => e.nom === 'www.example.com.' && e.type === 'A'));
  net.advance(201);
  const r3 = net.dig('pc', 'www.example.com', 'A');
  /* La réponse d'autorité à la requête itérative (RD = 0) portait aussi l'adresse de ns1
   * avec le TTL de la zone (300 s, BIND minimal-responses no-auth-recursive) : cette
   * donnée d'autorité a remplacé la colle du renvoi et a expiré avec l'enregistrement.
   * Le résolveur repart donc du serveur de com., encore en cache. */
  assert.deepEqual(r3.etapes.map((e) => e.serveur), ['ns.com.', 'ns1.example.com.']);
});

test('NXDOMAIN et NODATA ; cache négatif de la durée du SOA', () => {
  const net = build(hierarchy());
  const nx = net.dig('pc', 'absent.example.com', 'A');
  assert.equal(nx.statut, 'NOERROR');
  const nx2 = net.dig('pc', 'absent.sub.example.org', 'A');
  assert.equal(nx2.statut, 'NXDOMAIN');
  const nd = net.dig('pc', 'www.example.com', 'MX');
  assert.equal(nd.statut, 'NOERROR');
  assert.equal(nd.reponse.length, 0);
  assert.equal(nd.autorite[0].type, 'SOA');
  const neg = net.dnsCache('resolver').find((e) => e.nom === 'www.example.com.' && e.type === 'MX');
  assert.ok(neg.negatif);
  assert.ok(neg.ttl_restant <= 60);
});

test('CNAME suivi par le résolveur ; MX et TXT', () => {
  const net = build(hierarchy());
  const r = net.dig('pc', 'web.example.com', 'A');
  assert.deepEqual(r.reponse.map((x) => x.type + ' ' + NetSim.dns.rdataText(x)), ['CNAME www.example.com.', 'A 192.0.2.10']);
  const mx = net.dig('pc', 'mail.example.com', 'MX');
  assert.equal(NetSim.dns.rdataText(mx.reponse[0]), '10 mx1.example.com.');
});

test('getent : hosts avant DNS, ndots et domaines de recherche', () => {
  const net = build(hierarchy((t) => {
    const pc = t.nodes.find((n) => n.id === 'pc');
    pc.dns.hosts = ['192.0.2.77 www.example.com intranet'];
  }));
  const h = net.resolve('pc', 'www.example.com');
  assert.equal(h.source, 'files');
  assert.deepEqual(h.adresses, ['192.0.2.77']);
  const s = net.resolve('pc', 'mx1');
  assert.equal(s.source, 'dns');
  assert.equal(s.nom_interroge, 'mx1.example.com.');
  assert.deepEqual(s.adresses, ['192.0.2.25']);
  assert.deepEqual(NetSim.render.getent(s), ['192.0.2.25      STREAM mx1.example.com', '192.0.2.25      DGRAM  ', '192.0.2.25      RAW    ']);
  /* Un nom avec un point est d'abord essayé tel quel (ndots = 1). */
  const d = net.resolve('pc', 'a.b');
  assert.deepEqual(d.essais[1].candidats.map((c) => c.nom), ['a.b.', 'a.b.example.com.']);
  /* nsswitch « dns files » : le DNS passe avant le fichier hosts. */
  const net2 = build(hierarchy((t) => {
    const pc = t.nodes.find((n) => n.id === 'pc');
    pc.dns.hosts = ['192.0.2.77 www.example.com'];
    pc.dns.nsswitch = ['dns', 'files'];
  }));
  assert.deepEqual(net2.resolve('pc', 'www.example.com').adresses, ['192.0.2.10']);
});

test('pare-feu qui bloque UDP 53 : délai, diagnostic au bon endroit', () => {
  const net = build(hierarchy((t) => {
    t.nodes.find((n) => n.id === 'resolver').firewall = ['-A INPUT -p udp --dport 53 -j DROP'];
  }));
  const r = net.dig('pc', 'www.example.com');
  assert.equal(r.statut, 'DELAI');
  assert.equal(r.diagnostic.code, 'PARE_FEU_DROP');
  assert.equal(r.diagnostic.noeud, 'resolver');
  assert.deepEqual(NetSim.render.dig(r).slice(-1), [';; no servers could be reached']);
  const g = net.resolve('pc', 'www.example.com');
  assert.equal(g.ok, false);
  assert.equal(g.diagnostic.code, 'PARE_FEU_DROP');
});

test('REFUSED, colle manquante, délégation boiteuse, pas de serveur', () => {
  const net = build(hierarchy());
  const r = net.dig('pc', 'www.example.com', 'A', { server: '10.53.0.3' });
  assert.equal(r.statut, 'NOERROR');
  assert.equal(r.drapeaux, 'qr aa rd');
  const ref = net.dig('pc', 'www.google.com', 'A', { server: '10.53.0.3' });
  assert.equal(ref.statut, 'REFUSED');
  assert.equal(ref.diagnostic.code, 'DNS_REFUSE');
  assert.ok(hintsAreClean(ref.diagnostic));
  const sg = net.dig('pc', 'www.sansglue.com');
  assert.equal(sg.statut, 'SERVFAIL');
  assert.equal(sg.diagnostic.code, 'DNS_COLLE_MANQUANTE');
  const lame = net.dig('pc', 'www.boiteux.com');
  assert.equal(lame.statut, 'SERVFAIL');
  assert.equal(lame.diagnostic.code, 'DNS_DELEGATION_BOITEUSE');
  const net2 = build(hierarchy((t) => { t.nodes.find((n) => n.id === 'pc').dns = {}; }));
  assert.equal(net2.dig('pc', 'www.example.com').diagnostic.code, 'DNS_PAS_DE_SERVEUR');
  assert.equal(net2.resolve('pc', 'www.example.com').diagnostic.code, 'DNS_PAS_DE_SERVEUR');
});

test('dig +trace : le client parcourt lui-même la délégation', () => {
  const net = build(hierarchy());
  const r = net.dig('pc', 'www.example.com', 'A', { trace: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.etapes.map((e) => e.zone), ['.', '.', 'com.', 'example.com.']);
  assert.deepEqual(r.reponse.map((x) => x.data), ['192.0.2.10']);
});

test('PTR et noms inverses', () => {
  assert.equal(NetSim.dns.reverseName('192.0.2.10'), '10.2.0.192.in-addr.arpa.');
  assert.equal(NetSim.dns.reverseName('2001:db8::1'), '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa.');
  const rev = { origin: '2.0.192.in-addr.arpa', records: ['@ 300 IN SOA ns1.example.com. h.example.com. 1 1 1 1 60', '@ IN NS ns1.example.com.', '10 IN PTR www.example.com.'] };
  const z = NetSim.dns.compileZone(rev);
  assert.deepEqual(z.errors, []);
  const a = NetSim.dns.authAnswer(z, '10.2.0.192.in-addr.arpa.', 'PTR');
  assert.equal(a.answer[0].data, 'www.example.com.');
});

test('cache périmé : la nouvelle valeur n\'apparaît qu\'après le TTL', () => {
  const net = build(hierarchy());
  assert.equal(net.dig('pc', 'www.example.com').reponse[0].data, '192.0.2.10');
  net.updateRecord('auth', 'example.com', { name: 'www', type: 'A', value: '192.0.2.11', ttl: 300 });
  assert.equal(net.dig('pc', 'www.example.com').reponse[0].data, '192.0.2.10');
  assert.equal(net.dig('pc', 'www.example.com', 'A', { server: '10.53.0.3' }).reponse[0].data, '192.0.2.11');
  net.advance(301);
  assert.equal(net.dig('pc', 'www.example.com').reponse[0].data, '192.0.2.11');
});
