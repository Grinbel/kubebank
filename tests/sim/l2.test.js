'use strict';
/* Couche 2 : commutateurs, table MAC, inondation, vieillissement, VLAN, ARP. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, build, hintsAreClean } = require('./helpers.js');

function lan(over) {
  const t = {
    nodes: [
      { id: 'sw1', type: 'switch', ports: [{ name: 'p1' }, { name: 'p2' }, { name: 'p3' }] },
      { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['192.168.10.1/24'] }] },
      { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['192.168.10.2/24'] }] },
      { id: 'h3', interfaces: [{ name: 'eth0', addresses: ['192.168.10.3/24'] }] },
    ],
    links: [{ a: 'h1:eth0', b: 'sw1:p1' }, { a: 'h2:eth0', b: 'sw1:p2' }, { a: 'h3:eth0', b: 'sw1:p3' }],
  };
  if (over) over(t);
  return t;
}

test('commutateur : apprentissage, inondation de la diffusion, réponse commutée', () => {
  const net = build(lan());
  const r = net.ping('h1', 'h2');
  assert.equal(r.ok, true);
  const flood = r.evenements.find((e) => e.noeud === 'sw1' && e.type === 'inondation');
  assert.match(flood.texte, /p2, p3/);
  /* h3 reçoit la requête ARP et ne répond pas. */
  assert.ok(r.evenements.some((e) => e.noeud === 'h3' && e.type === 'ignore'));
  const sw = r.evenements.filter((e) => e.noeud === 'sw1' && e.type === 'commutation');
  assert.ok(sw.length >= 2);
  const table = net.macTable('sw1').map((e) => e.port).sort();
  assert.deepEqual(table, ['p1', 'p2']);
  /* Vieillissement : 300 s par défaut. */
  net.advance(301);
  assert.deepEqual(net.macTable('sw1'), []);
});

test('VLAN d\'accès différents : même sous-réseau mais pas de réponse ARP', () => {
  const t = lan((t) => { t.nodes[0].ports = [{ name: 'p1', vlan: 10 }, { name: 'p2', vlan: 20 }, { name: 'p3', vlan: 10 }]; });
  const net = build(t);
  const r = net.ping('h1', 'h2');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'VLAN_DIFFERENT');
  assert.equal(r.diagnostic.noeud, 'sw1');
  assert.equal(r.diagnostic.interface, 'p2');
  assert.ok(hintsAreClean(r.diagnostic));
  assert.equal(net.ping('h1', 'h3').ok, true);
});

function deuxCommutateurs(trunkVlans, native) {
  return {
    nodes: [
      { id: 'sw1', type: 'switch', ports: [{ name: 'p1', vlan: 10 }, { name: 'p2', vlan: 20 }, { name: 't1', mode: 'trunk', vlans: trunkVlans, native }] },
      { id: 'sw2', type: 'switch', ports: [{ name: 'p1', vlan: 10 }, { name: 'p2', vlan: 20 }, { name: 't1', mode: 'trunk', vlans: [10, 20], native: 1 }] },
      { id: 'a10', interfaces: [{ name: 'eth0', addresses: ['10.10.0.1/24'] }] },
      { id: 'b10', interfaces: [{ name: 'eth0', addresses: ['10.10.0.2/24'] }] },
      { id: 'a20', interfaces: [{ name: 'eth0', addresses: ['10.20.0.1/24'] }] },
      { id: 'b20', interfaces: [{ name: 'eth0', addresses: ['10.20.0.2/24'] }] },
    ],
    links: [
      { a: 'a10:eth0', b: 'sw1:p1' }, { a: 'a20:eth0', b: 'sw1:p2' },
      { a: 'b10:eth0', b: 'sw2:p1' }, { a: 'b20:eth0', b: 'sw2:p2' },
      { a: 'sw1:t1', b: 'sw2:t1' },
    ],
  };
}

test('trunk 802.1Q : étiquette sur le trunk, VLAN absent de la liste autorisée', () => {
  let net = build(deuxCommutateurs([10, 20], 1));
  const r = net.ping('a10', 'b10');
  assert.equal(r.ok, true);
  const tagged = r.evenements.find((e) => e.noeud === 'sw1' && e.type === 'emission' && e.interface === 't1');
  assert.match(tagged.texte, /VLAN 10/);
  assert.equal(net.ping('a20', 'b20').ok, true);
  net = build(deuxCommutateurs([10], 1));
  const r2 = net.ping('a20', 'b20');
  assert.equal(r2.ok, false);
  assert.equal(r2.diagnostic.code, 'VLAN_NON_TRANSPORTE');
  assert.equal(r2.diagnostic.noeud, 'sw1');
  assert.equal(r2.diagnostic.interface, 't1');
});

test('VLAN natif : trames non étiquetées sur le trunk, natifs différents aux deux bouts', () => {
  const t = deuxCommutateurs([20], 10);
  t.nodes[1].ports[2].native = 10;
  const r = build(t).ping('a10', 'b10');
  assert.equal(r.ok, true);
  const e = r.evenements.find((x) => x.noeud === 'sw1' && x.type === 'emission' && x.interface === 't1');
  assert.doesNotMatch(e.texte, /étiquette/);
  /* Natif 10 d'un côté, 1 de l'autre : la trame non étiquetée change de VLAN. */
  const r2 = build(deuxCommutateurs([20], 10)).ping('a10', 'b10');
  assert.equal(r2.ok, false);
  assert.equal(r2.diagnostic.code, 'VLAN_NATIF_DIFFERENT');
  assert.equal(r2.diagnostic.noeud, 'sw2');
});

test('routeur sur un bâton : sous-interfaces VLAN sur un trunk', () => {
  const t = {
    nodes: [
      { id: 'sw', type: 'switch', ports: [{ name: 'p1', vlan: 10 }, { name: 'p2', vlan: 20 }, { name: 'up', mode: 'trunk', vlans: [10, 20] }] },
      { id: 'r', type: 'router', interfaces: [{ name: 'eth0' }, { name: 'eth0.10', addresses: ['10.10.0.254/24'] }, { name: 'eth0.20', addresses: ['10.20.0.254/24'] }] },
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['10.10.0.1/24'] }], routes: [{ to: 'default', via: '10.10.0.254' }] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['10.20.0.1/24'] }], routes: [{ to: 'default', via: '10.20.0.254' }] },
    ],
    links: [{ a: 'a:eth0', b: 'sw:p1' }, { a: 'b:eth0', b: 'sw:p2' }, { a: 'r:eth0', b: 'sw:up' }],
  };
  const r = build(t).ping('a', 'b');
  assert.equal(r.ok, true);
  assert.equal(r.reponses[0].ttl, 63);
  /* Sans la sous-interface du VLAN 20, la trame étiquetée est jetée par le routeur. */
  t.nodes[1].interfaces.pop();
  t.nodes[1].interfaces.push({ name: 'eth0.30', addresses: ['10.20.0.254/24'] });
  const r2 = build(t).ping('b', '10.20.0.254');
  assert.equal(r2.ok, false);
  assert.equal(r2.diagnostic.code, 'VLAN_INCONNU');
  assert.equal(r2.diagnostic.noeud, 'r');
});

test('boucle de commutateurs sans arbre recouvrant : arrêt et diagnostic', () => {
  const t = {
    nodes: [
      { id: 's1', type: 'switch', ports: [{ name: 'a' }, { name: 'b' }, { name: 'h' }] },
      { id: 's2', type: 'switch', ports: [{ name: 'a' }, { name: 'b' }] },
      { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['10.0.0.1/24'] }] },
    ],
    links: [{ a: 's1:a', b: 's2:a' }, { a: 's1:b', b: 's2:b' }, { a: 'h1:eth0', b: 's1:h' }],
  };
  const r = build(t).ping('h1', '10.0.0.2');
  assert.equal(r.ok, false);
  assert.ok(r.diagnostics.some((d) => d.code === 'BOUCLE_L2'));
});

test('adresse IP en double : deuxième réponse ARP signalée', () => {
  const t = lan((t) => { t.nodes[3].interfaces[0].addresses = ['192.168.10.2/24']; });
  const r = build(t).ping('h1', '192.168.10.2');
  assert.ok(r.diagnostics.some((d) => d.code === 'IP_DUPLIQUEE'));
});

test('interface débranchée ou désactivée', () => {
  const t = lan((t) => { t.links.pop(); });
  let r = build(t).ping('h3', '192.168.10.1');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'LIEN_ABSENT');
  const t2 = lan((t) => { t.nodes[2].interfaces[0].up = false; });
  r = build(t2).ping('h1', '192.168.10.2');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'INTERFACE_DESACTIVEE');
  assert.equal(r.diagnostic.noeud, 'h2');
});

test('veth : trame trop grande pour la MTU d\'en face, ENOBUFS pour ping si le voisin est résolu', () => {
  /* veth_xmit vérifie la trame contre l'interface d'en face (is_skb_forwardable) et
   * renvoie NET_XMIT_DROP, que sendmsg traduit en ENOBUFS (oracle s12). */
  const t = {
    nodes: [
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['10.0.0.1/24'] }] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['10.0.0.2/24'], mtu: 1400 }] },
    ],
    links: [{ a: 'a:eth0', b: 'b:eth0' }],
  };
  /* Voisin pas encore résolu : la trame part après la réponse ARP, sans code de retour. */
  assert.equal(build(t).ping('a', '10.0.0.2', { size: 1377, pmtudisc: 'do' }).reponses[0].statut, 'delai');
  const net = build(t);
  assert.equal(net.ping('a', '10.0.0.2', { size: 1376, pmtudisc: 'do' }).reponses[0].octets, 1384);
  let r = net.ping('a', '10.0.0.2', { size: 1377, pmtudisc: 'do' });
  assert.deepEqual(NetSim.render.ping(r).slice(1), ['ping: sendmsg: No buffer space available', '', '--- 10.0.0.2 ping statistics ---', '1 packets transmitted, 0 received, 100% packet loss']);
  assert.equal(r.diagnostic.code, 'TRAME_TROP_GRANDE');
  r = net.ping('b', '10.0.0.1', { size: 1472, pmtudisc: 'do' });
  assert.deepEqual(NetSim.render.ping(r).slice(1), ['ping: local error: message too long, mtu=1400', '', '--- 10.0.0.1 ping statistics ---', '1 packets transmitted, 0 received, +1 errors, 100% packet loss']);
});

test('instantanés : trame Ethernet, ARP et en-têtes IP lisibles', () => {
  const r = build(lan()).ping('h1', 'h2');
  const arp = r.evenements.find((e) => e.type === 'arp-requete');
  assert.deepEqual(arp.paquet.map((c) => c.proto), ['Ethernet', 'ARP']);
  assert.equal(arp.paquet[0].champs.dst, 'ff:ff:ff:ff:ff:ff');
  const em = r.evenements.filter((e) => e.type === 'emission' && e.noeud === 'h1').pop();
  assert.deepEqual(em.paquet.map((c) => c.proto), ['Ethernet', 'IPv4', 'ICMP']);
  assert.equal(em.paquet[1].champs.ttl, 64);
  assert.equal(em.paquet[2].champs.type, 8);
  assert.ok(r.evenements.every((e, i) => e.seq === i + 1));
  assert.equal(typeof NetSim.version, 'string');
});
