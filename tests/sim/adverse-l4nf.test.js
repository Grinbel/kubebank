'use strict';
/* Vérification adverse, netfilter, conntrack et couche 4 : ordre DNAT avant routage et SNAT
 * après, INPUT ou FORWARD après DNAT, REJECT (tcp-reset, port, net-prohibited, proto) et
 * DROP silencieux, NAT consulté au premier paquet seulement, retransmissions de SYN, suivi
 * UDP et TCP, port source occupé. Attendus mesurés sur de vrais namespaces (Linux 6.8.0,
 * iptables 1.8.10 nf_tables, conntrack-tools, netcat-openbsd) ou tirés du code du noyau
 * cité. Un test rouge signale un défaut (rapport .cache/sysbank/verif-moteur.md). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux } = require('./helpers.js');

const R = NetSim.render;
const clone = (x) => JSON.parse(JSON.stringify(x));

const chaine3 = (firewall, services) => ({
  nodes: [
    { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['172.16.1.10/24'] }], routes: ['default via 172.16.1.1'] },
    { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['172.16.1.1/24'] }, { name: 'eth1', addresses: ['172.16.2.1/24'] }], firewall: firewall },
    { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['172.16.2.20/24'] }], routes: ['default via 172.16.2.1'], services: services },
  ],
  links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'h2:eth0' }],
});

/* T05b du banc : DNAT vers un serveur interne (FORWARD) et vers le pare-feu lui-même (INPUT). */
const T05b = {
  nodes: [
    { id: 'cli', interfaces: [{ name: 'eth0', addresses: ['203.0.113.50/24'] }], routes: ['default via 203.0.113.1'] },
    { id: 'fw', type: 'firewall', interfaces: [{ name: 'eth0', addresses: ['203.0.113.1/24'] }, { name: 'eth1', addresses: ['10.0.0.1/24'] }], firewall: [
      '-t nat -A PREROUTING -i eth0 -p tcp --dport 80 -j DNAT --to-destination 10.0.0.10:8080',
      '-t nat -A PREROUTING -i eth0 -p tcp --dport 22 -j DNAT --to-destination 10.0.0.1:2222',
      '-P FORWARD DROP',
      '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
      '-A FORWARD -p tcp --dport 8080 -j ACCEPT',
      '-P INPUT DROP',
      '-A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
      '-A INPUT -p tcp --dport 2222 -j ACCEPT',
    ], services: [{ port: 2222 }] },
    { id: 'srv', interfaces: [{ name: 'eth0', addresses: ['10.0.0.10/24'] }], routes: ['default via 10.0.0.1'], services: [{ port: 8080 }] },
  ],
  links: [{ a: 'cli:eth0', b: 'fw:eth0' }, { a: 'fw:eth1', b: 'srv:eth0' }],
};

test('adverse nf : DNAT avant routage — FORWARD voit le port traduit, un DNAT vers soi passe par INPUT', () => {
  const net = NetSim.build(clone(T05b));
  assert.equal(net.tcp('cli', '203.0.113.1', 80).ok, true);
  assert.equal(net.tcp('cli', '203.0.113.1', 22).ok, true);
  const c = net.counters('fw');
  // Réel (T05b-03) : « [1:60] -A FORWARD … --dport 8080 » et « [1:60] -A INPUT … --dport 2222 ».
  assert.equal(c['filter/FORWARD'].regles[1], 1);
  assert.equal(c['filter/INPUT'].regles[1], 1);
});

test('adverse nf : REJECT et DROP — messages de nc et de ping identiques au réel', () => {
  // T06 du banc, sans les deux règles que iptables refuse (voir D7).
  const net = NetSim.build(chaine3([
    '-A FORWARD -p tcp --dport 81 -j REJECT --reject-with tcp-reset',
    '-A FORWARD -p tcp --dport 82 -j REJECT',
    '-A FORWARD -p tcp --dport 83 -j REJECT --reject-with icmp-net-prohibited',
    '-A FORWARD -p tcp --dport 84 -j REJECT --reject-with icmp-proto-unreachable',
    '-A FORWARD -p tcp --dport 85 -j DROP',
    '-A FORWARD -p icmp -j REJECT',
  ], [{ port: 81 }, { port: 82 }, { port: 83 }, { port: 84 }, { port: 85 }]));
  const nc = (p, o) => R.nc(net.tcp('h1', '172.16.2.20', p, o))[0];
  assert.equal(nc(81), 'nc: connect to 172.16.2.20 port 81 (tcp) failed: Connection refused');
  assert.equal(nc(82), 'nc: connect to 172.16.2.20 port 82 (tcp) failed: Connection refused');
  assert.equal(nc(83), 'nc: connect to 172.16.2.20 port 83 (tcp) failed: Network is unreachable');
  assert.equal(nc(84), 'nc: connect to 172.16.2.20 port 84 (tcp) failed: Protocol not available');
  assert.equal(nc(85, { timeout: 3 }), 'nc: connect to 172.16.2.20 port 85 (tcp) timed out: Operation now in progress');
  assert.ok(R.ping(net.ping('h1', '172.16.2.20')).includes('From 172.16.1.1 icmp_seq=1 Destination Port Unreachable'));
});

test('adverse nf D7 : règles que iptables refuse (tcp-reset sans -p tcp, port de DNAT hors plage) refusées aussi par le moteur', () => {
  // Réel (T06) : « iptables: RULE_APPEND failed (Invalid argument) » pour
  // « -A FORWARD -p udp --dport 86 -j REJECT --reject-with tcp-reset » et pour
  // « -A FORWARD -j REJECT --reject-with tcp-reset » ; le noyau journalise « REJECT target:
  // TCP_RESET invalid for non-tcp » (reject_tg_check, net/ipv4/netfilter/ipt_REJECT.c).
  // Même famille : « --to-destination 1.2.3.4:99999 » → « iptables v1.8.10 (nf_tables): Port
  // `99999' not valid » (code de sortie 2), mesuré dans un namespace jetable.
  for (const line of ['-A FORWARD -p udp --dport 86 -j REJECT --reject-with tcp-reset', '-A FORWARD -j REJECT --reject-with tcp-reset',
    '-t nat -A PREROUTING -p tcp -j DNAT --to-destination 1.2.3.4:99999']) {
    const rs = NetSim.netfilter.parse([line]);
    assert.ok(rs.errors.length > 0, line);
  }
});

test('adverse nf D8 : retransmissions de SYN linéaires (tcp_syn_linear_timeouts = 4) : 3 SYN en 3 s, 5 en 5 s', () => {
  // Réel (T06-07) : « [3:180] -A FORWARD -p tcp --dport 85 -j DROP » après nc -w 3 ;
  // captures : SYN à 0 ; 1,0 ; 2,0 s (et 5 SYN avec -w 5). Le noyau 6.8 retransmet les quatre
  // premiers SYN à intervalle fixe (sysctl net.ipv4.tcp_syn_linear_timeouts = 4).
  for (const [timeout, syn] of [[3, 3], [5, 5]]) {
    const net = NetSim.build(chaine3(['-A FORWARD -p tcp --dport 85 -j DROP'], [{ port: 85 }]));
    net.tcp('h1', '172.16.2.20', 85, { timeout: timeout });
    assert.equal(net.counters('r1')['filter/FORWARD'].regles[0], syn, 'timeout ' + timeout);
  }
});

/* T07b du banc : MASQUERADE, ESTABLISHED en tête, et un DNAT « ! --syn » qui ne s'applique jamais. */
const T07b = chaine3([
  '-t nat -A POSTROUTING -o eth1 -j MASQUERADE',
  '-t nat -A PREROUTING -i eth1 -p tcp ! --syn -j DNAT --to-destination 172.16.1.10',
  '-P FORWARD DROP',
  '-A FORWARD -i eth0 -o eth1 -j ACCEPT',
  '-I FORWARD 1 -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
], [{ port: 443 }, { port: 53, proto: 'udp', type: 'echo' }]);
T07b.nodes[2].routes = [];

test('adverse nf : la table nat ne voit que le premier paquet de chaque connexion ; SNAT après routage', () => {
  const net = NetSim.build(clone(T07b));
  const t = net.tcp('h1', '172.16.2.20', 443);
  assert.equal(t.ok, true);
  assert.equal(t.source_vue, '172.16.2.1');
  assert.equal(net.udp('h1', '172.16.2.20', 53).ok, true);
  const c = net.counters('r1');
  // Réel (T07b-03) : « [2:89] -A POSTROUTING -o eth1 -j MASQUERADE » (une par connexion) et
  // « [0:0] » pour le DNAT « ! --syn » : le retour d'une connexion suivie ne traverse plus nat.
  assert.equal(c['nat/POSTROUTING'].regles[0], 2);
  assert.ok(!c['nat/PREROUTING'] || !c['nat/PREROUTING'].regles[0], JSON.stringify(c));
});

test('adverse nf D11 : UDP, un seul échange : entrée non ASSURED, délai de 30 s', () => {
  // Réel (T07b-04) : « udp 17 29 src=… » sans [ASSURED]. nf_conntrack_udp_packet ne passe
  // au délai « stream » (120 s) et à ASSURED qu'après deux secondes d'activité (stream_ts).
  const net = NetSim.build(clone(T07b));
  net.udp('h1', '172.16.2.20', 53);
  const e = net.conntrack('r1').find((x) => x.proto === 'udp');
  assert.ok(e, JSON.stringify(net.conntrack('r1')));
  assert.notEqual(e.etat, 'ASSURED');
  assert.ok(e.expire_dans <= 30, 'expire_dans = ' + e.expire_dans);
});

test('adverse nf D12 : après nc -z, l\'entrée TCP est en TIME_WAIT (120 s), pas ESTABLISHED (5 jours)', () => {
  // Réel (T05b-04, T07b-04) : « tcp 6 119 TIME_WAIT … [ASSURED] » : nc -z ferme aussitôt,
  // la poignée de fermeture FIN/ACK traverse le routeur.
  const net = NetSim.build(clone(T07b));
  net.tcp('h1', '172.16.2.20', 443);
  const e = net.conntrack('r1').find((x) => x.proto === 'tcp');
  assert.ok(e, JSON.stringify(net.conntrack('r1')));
  assert.equal(e.etat, 'TIME_WAIT');
  assert.ok(e.expire_dans <= 120, 'expire_dans = ' + e.expire_dans);
});

test('adverse nf : sans règle ESTABLISHED, la réponse est jetée par la politique et la connexion expire', () => {
  // T07a du banc : FORWARD DROP, seul eth0 → eth1 accepté.
  const net = NetSim.build(chaine3(['-t nat -A POSTROUTING -o eth1 -j MASQUERADE', '-P FORWARD DROP', '-A FORWARD -i eth0 -o eth1 -j ACCEPT'], [{ port: 443 }]));
  const r = net.tcp('h1', '172.16.2.20', 443, { timeout: 3 });
  assert.deepEqual(R.nc(r), ['nc: connect to 172.16.2.20 port 443 (tcp) timed out: Operation now in progress']);
  assert.equal(r.diagnostic.noeud, 'r1');
});

test('adverse nf : filtrage sans état — un port source 80 usurpé traverse « --sport 80 -j ACCEPT »', () => {
  // T10-02 du banc : nc -p 80 vers un port quelconque passe la règle de retour sans état.
  // Corrigé lors de la suite donnée au rapport : la version d'origine lançait nc -p 80 depuis
  // h2, qui a lui-même un service sur 80, ce que le noyau refuse au bind (D10, T10-03). Le
  // banc lance la sonde depuis h1, qui n'écoute sur rien ; h2 n'écoute pas sur 1234.
  const net = NetSim.build(chaine3(['-A FORWARD -p tcp --dport 80 -j ACCEPT', '-A FORWARD -p tcp --sport 80 -j ACCEPT', '-A FORWARD -p tcp -j DROP'], [{ port: 80 }]));
  assert.equal(net.tcp('h1', '172.16.2.20', 1234, { sport: 80 }).errno, 'ECONNREFUSED');
});

test('adverse nf D10 : un port source déjà tenu par un service à l\'écoute est refusé au bind', () => {
  // Réel (T10-03) : « nc: bind failed: Address already in use » (h2 écoute sur 80, nc -p 80).
  const net = NetSim.build(chaine3([], [{ port: 80 }]));
  assert.deepEqual(R.nc(net.tcp('h2', '172.16.1.10', 1234, { sport: 80 })), ['nc: bind failed: Address already in use']);
});

test('adverse nf : DNAT en OUTPUT vers une autre machine ou vers la boucle locale, REDIRECT puis INPUT (T11)', () => {
  const t = chaine3(['-t nat -A PREROUTING -i eth0 -p tcp --dport 8080 -j REDIRECT --to-ports 9090', '-P INPUT DROP', '-A INPUT -p tcp --dport 8080 -j ACCEPT'], [{ port: 80 }]);
  t.nodes[0].firewall = [
    '-t nat -A OUTPUT -p tcp -d 172.16.2.99 --dport 80 -j DNAT --to-destination 172.16.2.20:80',
    '-t nat -A OUTPUT -p tcp -d 172.16.2.98 --dport 80 -j DNAT --to-destination 127.0.0.1:8000',
  ];
  t.nodes[0].services = [{ port: 8000 }];
  t.nodes[1].services = [{ port: 9090 }];
  const net = NetSim.build(t);
  assert.equal(net.tcp('h1', '172.16.2.99', 80).ok, true);
  assert.equal(net.tcp('h1', '172.16.2.98', 80).ok, true);
  // Réel (T11-03) : INPUT voit le port 9090 après REDIRECT, la règle « --dport 8080 » ne
  // correspond pas, la politique DROP s'applique : délai dépassé.
  assert.deepEqual(R.nc(net.tcp('h1', '172.16.1.1', 8080)), ['nc: connect to 172.16.1.1 port 8080 (tcp) timed out: Operation now in progress']);
});

test('adverse nf D16 : DNAT en OUTPUT d\'une adresse locale vers une autre machine : le noyau re-route', () => {
  // Réel (T15-01) : « Connection to 172.16.1.10 8888 port [tcp/*] succeeded! ».
  // nf_nat_ipv4_local_fn appelle ip_route_me_harder quand la destination a changé : le paquet
  // quitte la route locale (dev lo) et sort par eth0 vers 172.16.2.20.
  const t = chaine3([], [{ port: 80 }]);
  t.nodes[0].firewall = ['-t nat -A OUTPUT -p tcp -d 172.16.1.10 --dport 8888 -j DNAT --to-destination 172.16.2.20:80'];
  const net = NetSim.build(t);
  const r = net.tcp('h1', '172.16.1.10', 8888);
  assert.equal(r.ok, true, R.nc(r).join(' ') + ' / ' + (r.diagnostic && r.diagnostic.constat));
});
