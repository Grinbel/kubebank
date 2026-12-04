'use strict';
/* Couche 4 : poignée de main TCP, RST, UDP et ICMP port unreachable, adresse d'écoute. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux, node, build, hintsAreClean } = require('./helpers.js');

function avecServices(services, fw) {
  return deuxReseaux({
    mutate(t) {
      node(t, 'h2').services = services;
      if (fw) node(t, 'h2').firewall = fw;
    },
  });
}

test('TCP : SYN, SYN-ACK, ACK ; le serveur voit l\'adresse du client', () => {
  const net = build(avecServices([{ name: 'web', proto: 'tcp', port: 80 }]));
  const r = net.tcp('h1', 'h2', 80);
  assert.equal(r.ok, true);
  assert.equal(r.etat, 'connecte');
  assert.equal(r.source_vue, '10.0.1.10');
  assert.equal(r.serveur.noeud, 'h2');
  const flags = r.evenements.filter((e) => e.type === 'envoi' || e.type === 'connexion').map((e) => e.texte);
  assert.ok(flags.some((t) => /SYN/.test(t)));
  const syn = r.evenements.find((e) => e.type === 'envoi').paquet.find((c) => c.proto === 'TCP');
  assert.equal(syn.champs.drapeaux, 'SYN');
  assert.equal(syn.champs.mss, 1460);
  assert.ok(syn.champs.sport >= 32768 && syn.champs.sport <= 60999);
  assert.deepEqual(NetSim.render.nc(r), ['Connection to 10.0.2.10 80 port [tcp/http] succeeded!']);
});

test('TCP vers un port fermé : RST, Connection refused', () => {
  const net = build(avecServices([]));
  const r = net.tcp('h1', 'h2', 22);
  assert.equal(r.ok, false);
  assert.equal(r.errno, 'ECONNREFUSED');
  assert.equal(r.diagnostic.code, 'PORT_FERME');
  assert.equal(r.diagnostic.noeud, 'h2');
  assert.deepEqual(NetSim.render.nc(r), ['nc: connect to 10.0.2.10 port 22 (tcp) failed: Connection refused']);
  assert.ok(hintsAreClean(r.diagnostic));
});

test('écoute sur 127.0.0.1 : refusée de l\'extérieur, acceptée en local', () => {
  const net = build(avecServices([{ name: 'db', proto: 'tcp', port: 5432, bind: '127.0.0.1' }]));
  const r = net.tcp('h1', 'h2', 5432);
  assert.equal(r.errno, 'ECONNREFUSED');
  assert.equal(r.diagnostic.code, 'ECOUTE_RESTREINTE');
  const l = net.tcp('h2', '127.0.0.1', 5432);
  assert.equal(l.ok, true);
  assert.equal(l.source_vue, '127.0.0.1');
  /* Écoute sur 0.0.0.0 : toutes les adresses locales. */
  const net2 = build(avecServices([{ name: 'db', proto: 'tcp', port: 5432, bind: '0.0.0.0' }]));
  assert.equal(net2.tcp('h1', 'h2', 5432).ok, true);
  assert.equal(net2.tcp('h2', '127.0.0.1', 5432).ok, true);
});

test('UDP : port fermé, ICMP port unreachable ; port ouvert, datagramme livré', () => {
  const net = build(avecServices([{ name: 'syslog', proto: 'udp', port: 514 }]));
  const r = net.udp('h1', 'h2', 515);
  assert.equal(r.etat, 'refuse');
  assert.equal(r.errno, 'ECONNREFUSED');
  assert.equal(r.icmp.code, 3);
  assert.equal(r.diagnostic.code, 'PORT_FERME');
  const ok = net.udp('h1', 'h2', 514);
  assert.equal(ok.livre, true);
  assert.equal(ok.ok, true);
  assert.equal(ok.source_vue, '10.0.1.10');
});

test('DROP en entrée : délai dépassé ; REJECT : erreur immédiate selon --reject-with', () => {
  const drop = build(avecServices([{ port: 80 }], ['-A INPUT -p tcp --dport 80 -j DROP']));
  let r = drop.tcp('h1', 'h2', 80);
  assert.equal(r.errno, 'ETIMEDOUT');
  assert.equal(r.diagnostic.code, 'PARE_FEU_DROP');
  assert.equal(r.diagnostic.chaine, 'INPUT');
  assert.equal(r.diagnostic.noeud, 'h2');
  assert.deepEqual(NetSim.render.nc(r), ['nc: connect to 10.0.2.10 port 80 (tcp) timed out: Operation now in progress']);
  const cases = [
    ['', 'ECONNREFUSED'],
    [' --reject-with tcp-reset', 'ECONNREFUSED'],
    [' --reject-with icmp-host-prohibited', 'EHOSTUNREACH'],
    [' --reject-with icmp-admin-prohibited', 'EHOSTUNREACH'],
    [' --reject-with icmp-net-unreachable', 'ENETUNREACH'],
  ];
  for (const [opt, errno] of cases) {
    const net = build(avecServices([{ port: 80 }], ['-A INPUT -p tcp --dport 80 -j REJECT' + opt]));
    r = net.tcp('h1', 'h2', 80);
    assert.equal(r.errno, errno, opt);
    assert.equal(r.diagnostic.code, 'PARE_FEU_REJECT', opt);
  }
});

test('SYN sans réponse de retour : le diagnostic est au retour', () => {
  const net = build(deuxReseaux({ mutate(t) { node(t, 'h2').services = [{ port: 80 }]; node(t, 'h2').routes = []; } }));
  const r = net.tcp('h1', 'h2', 80);
  assert.equal(r.errno, 'ETIMEDOUT');
  assert.equal(r.diagnostic.code, 'PAS_DE_ROUTE_RETOUR');
});

test('ICMP en SYN_SENT : erreur fatale (net unreachable)', () => {
  const net = build(deuxReseaux());
  const r = net.tcp('h1', '192.0.2.1', 443);
  assert.equal(r.errno, 'ENETUNREACH');
  assert.deepEqual(NetSim.render.nc(r), ['nc: connect to 192.0.2.1 port 443 (tcp) failed: Network is unreachable']);
});
