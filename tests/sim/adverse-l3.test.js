'use strict';
/* Vérification adverse, couche 3 : adresse de réseau, diffusions, /31 et /32, métriques et
 * préfixes égaux, passerelles refusées, ARP hors sous-réseau, TTL, MTU et DF, adresse source.
 * Chaque attendu vient d'une sortie mesurée sur de vrais namespaces (Linux 6.8.0, iputils
 * 20240117, iproute2 6.1, netcat-openbsd 1.226, banc .cache/sysbank/verif-moteur-netns.py)
 * ou du code du noyau cité. Un test rouge signale un défaut du moteur (rapport
 * .cache/sysbank/verif-moteur.md, numéro D… dans le nom du test). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux } = require('./helpers.js');

const R = NetSim.render;
const clone = (x) => JSON.parse(JSON.stringify(x));

/* T01 du banc : h1 172.16.1.10/24 — r1 172.16.1.1/24 et 172.16.2.1/24 — h2 172.16.2.20/24. */
const T01 = {
  nodes: [
    { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['172.16.1.10/24'] }], routes: ['default via 172.16.1.1'] },
    { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['172.16.1.1/24'] }, { name: 'eth1', addresses: ['172.16.2.1/24'] }] },
    { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['172.16.2.20/24'] }], routes: ['default via 172.16.2.1'] },
  ],
  links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'h2:eth0' }],
};

test('adverse l3 : la route vers l\'adresse de réseau locale est unicast (table local de Linux 6.8 et 6.17)', () => {
  const net = NetSim.build(clone(T01));
  assert.deepEqual(R.route(net.routeGet('h1', '172.16.1.0')), ['172.16.1.0 dev eth0 src 172.16.1.10', '    cache']);
});

test('adverse l3 D1 : ping de l\'adresse de réseau locale = ARP sans réponse, « Destination Host Unreachable » venu de h1', () => {
  // Réel (T01-09) : « From 172.16.1.10 icmp_seq=1 Destination Host Unreachable », +1 errors.
  // Sur Linux 6.8 (banc) comme sur 6.17 (VM work), « ip route show table local » ne porte
  // qu'une route broadcast, celle de 172.16.1.255 : l'adresse de réseau est unicast
  // (fib_add_ifaddr n'ajoute en broadcast que prefix | ~mask).
  const net = NetSim.build(clone(T01));
  const r = net.ping('h1', '172.16.1.0');
  const lines = R.ping(r);
  assert.equal(r.ok, false);
  assert.ok(lines.includes('From 172.16.1.10 icmp_seq=1 Destination Host Unreachable'), lines.join('\n'));
  assert.ok(lines.some((l) => /\+1 errors/.test(l)), lines.join('\n'));
  assert.equal(r.diagnostic.code, 'ARP_SANS_REPONSE');
  assert.equal(r.diagnostic.noeud, 'h1');
});

test('adverse l3 D1 : ping de l\'adresse de réseau distante = « Destination Host Unreachable » venu du routeur', () => {
  // Réel (T01-06) : « From 172.16.1.1 icmp_seq=1 Destination Host Unreachable ».
  const net = NetSim.build(clone(T01));
  const lines = R.ping(net.ping('h1', '172.16.2.0'));
  assert.ok(lines.includes('From 172.16.1.1 icmp_seq=1 Destination Host Unreachable'), lines.join('\n'));
});

test('adverse l3 D2 : ip route get d\'une diffusion dirigée locale affiche « broadcast » et cache <local,brd>', () => {
  // Réel (T01-02).
  const net = NetSim.build(clone(T01));
  assert.deepEqual(R.route(net.routeGet('h1', '172.16.1.255')), ['broadcast 172.16.1.255 dev eth0 src 172.16.1.10', '    cache <local,brd>']);
});

test('adverse l3 D2 : sur le routeur, une diffusion dirigée vers un autre réseau est locale (dev lo), pas transmise', () => {
  // Réel (T01-05) : bc_forwarding = 0, ip_route_input_slow la livre localement.
  const net = NetSim.build(clone(T01));
  assert.deepEqual(R.route(net.routeGet('r1', '172.16.2.255', { from: '172.16.1.10', iif: 'eth0' })),
    ['broadcast 172.16.2.255 from 172.16.1.10 dev lo', '    cache <local,brd> iif eth0']);
});

test('adverse l3 D3 : 255.255.255.255 ne part jamais vers la passerelle', () => {
  // Réel (T01-03) : la diffusion limitée sort sur le lien, sans « via ».
  const net = NetSim.build(clone(T01));
  assert.deepEqual(R.route(net.routeGet('h1', '255.255.255.255')), ['broadcast 255.255.255.255 dev eth0 src 172.16.1.10', '    cache <local,brd>']);
});

test('adverse l3 D4 : ping d\'une diffusion sans -b est refusé par ping lui-même', () => {
  // Réel (T01-08, T01-10) : connect() sur une destination broadcast sans SO_BROADCAST donne
  // EACCES, iputils affiche ce message et n'envoie rien.
  const msg = 'ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules';
  for (const dst of ['172.16.1.255', '255.255.255.255']) {
    const net = NetSim.build(clone(T01));
    const r = net.ping('h1', dst);
    assert.equal(r.ok, false);
    assert.deepEqual(R.ping(r), [msg], dst);
  }
});

test('adverse l3 : diffusion dirigée vers un réseau distant, ignorée sans erreur (icmp_echo_ignore_broadcasts)', () => {
  // Réel (T01-04) : 1 paquet émis, 0 reçu, aucune erreur.
  const net = NetSim.build(clone(T01));
  const lines = R.ping(net.ping('h1', '172.16.2.255'));
  assert.ok(lines.some((l) => /1 packets transmitted, 0 received, 100% packet loss/.test(l)), lines.join('\n'));
  assert.ok(!lines.some((l) => /errors|From /.test(l)), lines.join('\n'));
});

/* T02 du banc : hôte en /32 joint par une route de lien, liaison /31 entre deux routeurs. */
const T02 = {
  nodes: [
    { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['198.51.100.7/32'] }], routes: [{ to: '192.0.2.1/32', dev: 'eth0' }, { to: 'default', via: '192.0.2.1' }] },
    { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['192.0.2.1/24'] }, { name: 'eth1', addresses: ['10.255.0.0/31'] }], routes: [{ to: '198.51.100.7/32', dev: 'eth0' }, { to: '10.20.0.0/24', via: '10.255.0.1' }] },
    { id: 'r2', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.255.0.1/31'] }, { name: 'eth1', addresses: ['10.20.0.1/24'] }], routes: [{ to: 'default', via: '10.255.0.0' }] },
    { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['10.20.0.20/24'] }], routes: ['default via 10.20.0.1'], services: [{ port: 80 }] },
  ],
  links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'r2:eth0' }, { a: 'r2:eth1', b: 'h2:eth0' }],
};

test('adverse l3 : /32 avec route de lien et /31 (RFC 3021) : le trafic passe, .0 du /31 est un hôte', () => {
  const net = NetSim.build(clone(T02));
  assert.equal(net.ping('h1', '10.20.0.20').ok, true);
  assert.equal(net.tcp('h1', '10.20.0.20', 80).ok, true);
  assert.equal(net.ping('r2', '10.255.0.0').ok, true);
  assert.deepEqual(R.route(net.routeGet('h1', '10.20.0.20')), ['10.20.0.20 via 192.0.2.1 dev eth0 src 198.51.100.7', '    cache']);
});

test('adverse l3 D5 : net.routes().texte reprend ip route show (route d\'hôte sans /32, scope link, ordre du noyau)', () => {
  // Réel (T02-01) : « default via 192.0.2.1 dev eth0 » puis « 192.0.2.1 dev eth0 scope link ».
  const net = NetSim.build(clone(T02));
  assert.deepEqual(net.routes('h1').routes.map((x) => x.texte), ['default via 192.0.2.1 dev eth0', '192.0.2.1 dev eth0 scope link']);
});

/* T03 du banc : passerelles récursives, onlink, métriques, préfixes égaux. */
const T03 = {
  nodes: [
    { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['172.16.1.10/24'] }], routes: [
      'default via 172.16.1.1',
      { to: '10.9.0.0/16', via: '10.8.0.1' },
      { to: '10.8.0.0/16', via: '172.16.1.1' },
      { to: '10.9.0.0/16', via: '10.8.0.1' },
      { to: '10.7.0.0/16', via: '10.8.0.1', dev: 'eth0', onlink: true },
      { to: '10.6.0.0/16', via: '172.16.1.1', metric: 100 },
      { to: '10.6.0.0/16', via: '172.16.1.254', metric: 50 },
      { to: '10.6.0.0/16', via: '172.16.1.253', metric: 50 },
      { to: '10.6.1.0/24', via: '172.16.1.1', metric: 1000 },
      { to: '10.5.0.0/16', via: '172.16.1.255' },
      { to: '10.4.0.0/16', via: '172.16.1.0' },
      { to: '172.16.1.0/24', via: '172.16.1.1' },
      { to: '172.16.1.0/24', via: '172.16.1.1', metric: 10 },
      { to: '10.3.0.0/16', via: '172.16.1.10' },
    ] },
    { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['172.16.1.1/24'] }, { name: 'eth1', addresses: ['172.16.2.1/24'] }] },
    { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['172.16.2.20/24'] }], routes: ['default via 172.16.2.1'] },
  ],
  links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'h2:eth0' }],
};

test('adverse l3 : plus long préfixe d\'abord, puis plus petite métrique ; passerelle récursive refusée, onlink accepté', () => {
  const net = NetSim.build(clone(T03));
  const rg = (d) => net.routeGet('h1', d);
  assert.equal(rg('10.6.1.5').via, '172.16.1.1', 'le /24 de métrique 1000 bat le /16 de métrique 50');
  assert.equal(rg('10.6.2.5').via, '172.16.1.254', 'à préfixe égal, la métrique 50 bat la métrique 100');
  assert.equal(rg('10.7.0.5').via, '10.8.0.1', 'onlink accepte une passerelle hors sous-réseau');
  const errs = net.routes('h1').erreurs;
  const byField = (f) => errs.find((e) => e.champ === f);
  // « ip route add 10.9.0.0/16 via 10.8.0.1 » : la passerelle n'est joignable que par une
  // autre passerelle (fib_check_nh_v4_gw exige une route de portée lien).
  assert.ok(byField('routes[1]') && /Nexthop has invalid gateway/.test(byField('routes[1]').message), JSON.stringify(errs));
  // Deuxième route identique (même préfixe, même métrique) : « File exists ».
  assert.ok(byField('routes[7]') && /File exists/.test(byField('routes[7]').message), JSON.stringify(errs));
  // Le noyau accepte une passerelle égale à sa propre adresse ou à l'adresse de réseau.
  assert.equal(byField('routes[13]'), undefined);
  assert.equal(byField('routes[10]'), undefined);
});

test('adverse l3 D6 : une passerelle égale à l\'adresse de diffusion du lien est refusée', () => {
  // Réel (T03-01) : « ip route add 10.5.0.0/16 via 172.16.1.255 » → « Error: Nexthop has
  // invalid gateway. » (fib_check_nh_v4_gw : la route vers la passerelle doit être
  // RTN_UNICAST ou RTN_LOCAL, or 172.16.1.255 est RTN_BROADCAST).
  const net = NetSim.build(clone(T03));
  const e = net.routes('h1').erreurs.find((x) => x.champ === 'routes[9]');
  assert.ok(e && /Nexthop has invalid gateway/.test(e.message), JSON.stringify(net.routes('h1').erreurs));
});

test('adverse l3 : ARP vers une adresse hors sous-réseau avec une route de lien ; masques différents sur un lien', () => {
  // T04 du banc, identique au réel.
  const t = {
    nodes: [
      { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['10.1.0.10/16'] }], routes: [] },
      { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['10.1.5.20/24'] }], routes: [], services: [{ port: 22 }] },
      { id: 'h3', interfaces: [{ name: 'eth0', addresses: ['192.168.7.10/24'] }], routes: [{ to: '192.168.8.0/24', dev: 'eth0' }] },
      { id: 'h4', interfaces: [{ name: 'eth0', addresses: ['192.168.8.20/24'] }], routes: [{ to: '192.168.7.0/24', dev: 'eth0' }] },
    ],
    links: [{ a: 'h1:eth0', b: 'h2:eth0' }, { a: 'h3:eth0', b: 'h4:eth0' }],
  };
  const net = NetSim.build(t);
  const p1 = R.ping(net.ping('h1', '10.1.5.20'));
  assert.ok(p1.some((l) => /1 packets transmitted, 0 received, 100% packet loss/.test(l)) && !p1.some((l) => /From /.test(l)), p1.join('\n'));
  assert.deepEqual(R.ping(net.ping('h2', '10.1.0.10')), ['ping: connect: Network is unreachable']);
  assert.deepEqual(R.nc(net.tcp('h1', '10.1.5.20', 22)), ['nc: connect to 10.1.5.20 port 22 (tcp) timed out: Operation now in progress']);
  assert.equal(net.ping('h3', '192.168.8.20').ok, true);
});

/* T08 du banc : trois routeurs, MTU 1300 entre r2 et r3. */
const T08 = {
  nodes: [
    { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['10.10.1.10/24'] }], routes: ['default via 10.10.1.1'] },
    { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.10.1.1/24'] }, { name: 'eth1', addresses: ['10.10.12.1/24'] }], routes: ['default via 10.10.12.2'] },
    { id: 'r2', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.10.12.2/24'] }, { name: 'eth1', addresses: ['10.10.23.2/24'], mtu: 1300 }], routes: ['10.10.1.0/24 via 10.10.12.1', 'default via 10.10.23.3'] },
    { id: 'r3', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.10.23.3/24'], mtu: 1300 }, { name: 'eth1', addresses: ['10.10.3.1/24'] }], routes: ['default via 10.10.23.2'] },
    { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['10.10.3.20/24'] }], routes: ['default via 10.10.3.1'] },
  ],
  links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'r2:eth0' }, { a: 'r2:eth1', b: 'r3:eth0' }, { a: 'r3:eth1', b: 'h2:eth0' }],
};

test('adverse l3 : TTL épuisé, source de l\'erreur = interface du routeur vers l\'émetteur ; TTL 1 vers le routeur lui-même répond', () => {
  const net = NetSim.build(clone(T08));
  assert.ok(R.ping(net.ping('h1', '10.10.3.20', { ttl: 1 })).includes('From 10.10.1.1 icmp_seq=1 Time to live exceeded'));
  assert.ok(R.ping(net.ping('h1', '10.10.3.20', { ttl: 2 })).includes('From 10.10.12.2 icmp_seq=1 Time to live exceeded'));
  // La destination 10.10.12.2 est sur r2 : r1 la transmet, TTL épuisé chez r1.
  assert.ok(R.ping(net.ping('h1', '10.10.12.2', { ttl: 1 })).includes('From 10.10.1.1 icmp_seq=1 Time to live exceeded'));
  // 10.10.12.1 appartient à r1 : livré localement, pas transmis (ip_forward n'est pas appelé).
  assert.equal(net.ping('h1', '10.10.12.1', { ttl: 1 }).ok, true);
});

test('adverse l3 : DF et MTU : frag needed du routeur, cache PMTU, erreur locale, fragmentation sans DF', () => {
  const net = NetSim.build(clone(T08));
  assert.ok(R.ping(net.ping('h1', '10.10.3.20', { size: 1300, pmtudisc: 'do' })).includes('From 10.10.12.2 icmp_seq=1 Frag needed and DF set (mtu = 1300)'));
  const rg = R.route(net.routeGet('h1', '10.10.3.20'));
  assert.equal(rg[0], '10.10.3.20 via 10.10.1.1 dev eth0 src 10.10.1.10');
  assert.match(rg[1], /^ {4}cache expires \d+sec mtu 1300$/);
  assert.ok(R.ping(net.ping('h1', '10.10.3.20', { size: 1300, pmtudisc: 'do' })).includes('ping: local error: message too long, mtu=1300'));
  assert.ok(R.ping(net.ping('h1', '10.10.3.20', { size: 1272, pmtudisc: 'do' })).some((l) => /^1280 bytes from 10\.10\.3\.20: icmp_seq=1 ttl=61/.test(l)));
  assert.ok(R.ping(net.ping('h1', '10.10.3.20', { size: 2000 })).some((l) => /^2008 bytes from 10\.10\.3\.20: icmp_seq=1 ttl=61/.test(l)));
});

test('adverse l3 D9 : une adresse source absente de la machine est refusée au bind (ping -I, nc -s)', () => {
  // Réel (T12-02, T12-03) : bind() renvoie EADDRNOTAVAIL, rien ne part.
  const net = NetSim.build(deuxReseaux());
  const p = net.ping('h1', '10.0.2.10', { src: '10.0.1.99' });
  assert.equal(p.ok, false);
  assert.deepEqual(R.ping(p), ['ping: bind: Cannot assign requested address']);
  const t = net.tcp('h1', '10.0.2.10', 80, { src: '10.0.1.99' });
  assert.deepEqual(R.nc(t), ['nc: bind failed: Cannot assign requested address']);
});
