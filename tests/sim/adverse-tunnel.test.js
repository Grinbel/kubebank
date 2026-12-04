'use strict';
/* Vérification adverse, WireGuard : les AllowedIPs filtrent aussi à l'arrivée (source non
 * autorisée jetée sans message), et en sortie une destination sans pair donne ENOKEY
 * (« Required key not available »). Attendus mesurés sur de vrais namespaces avec le module
 * wireguard de Linux 6.8 et wg (wireguard-tools), topologie T09 du banc
 * .cache/sysbank/verif-moteur-netns.py. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim } = require('./helpers.js');

const R = NetSim.render;

function T09() {
  return {
    nodes: [
      { id: 'la', interfaces: [{ name: 'eth0', addresses: ['192.168.50.10/24'] }], routes: ['default via 192.168.50.1'] },
      { id: 'A', type: 'router', interfaces: [{ name: 'eth0', addresses: ['192.168.50.1/24'] }, { name: 'eth1', addresses: ['100.64.0.1/24'] },
        { name: 'wg0', kind: 'wireguard', addresses: ['10.99.0.1/24'], privateKey: 'cleA', listenPort: 51820, peers: [{ publicKey: 'cleB', endpoint: '100.64.0.2:51820', allowedIPs: ['10.99.0.0/24', '172.20.0.0/24'] }] }],
        routes: ['172.20.0.0/24 dev wg0'] },
      { id: 'B', type: 'router', interfaces: [{ name: 'eth0', addresses: ['100.64.0.2/24'] }, { name: 'eth1', addresses: ['172.20.0.1/24'] },
        { name: 'wg0', kind: 'wireguard', addresses: ['10.99.0.2/24'], privateKey: 'cleB', listenPort: 51820, peers: [{ publicKey: 'cleA', endpoint: '100.64.0.1:51820', allowedIPs: ['10.99.0.1/32'] }] }],
        routes: ['192.168.50.0/24 dev wg0'] },
      { id: 'lb', interfaces: [{ name: 'eth0', addresses: ['172.20.0.20/24'] }], routes: ['default via 172.20.0.1'] },
    ],
    links: [{ a: 'la:eth0', b: 'A:eth0' }, { a: 'A:eth1', b: 'B:eth0' }, { a: 'B:eth1', b: 'lb:eth0' }],
  };
}
const silent = (lines) => lines.some((l) => /1 packets transmitted, 0 received, 100% packet loss/.test(l)) && !lines.some((l) => /errors|From /.test(l));

test('adverse tunnel : le tunnel fonctionne entre les adresses autorisées des deux côtés', () => {
  const net = NetSim.build(T09());
  assert.equal(net.ping('A', '10.99.0.2').ok, true);
  const lb = R.ping(net.ping('lb', '10.99.0.1'));
  assert.ok(lb.some((l) => /^64 bytes from 10\.99\.0\.1: icmp_seq=1 ttl=63/.test(l)), lb.join('\n'));
});

test('adverse tunnel : source hors des AllowedIPs du pair = jetée à l\'arrivée, sans message, diagnostic sur B', () => {
  const net = NetSim.build(T09());
  for (const dst of ['10.99.0.2', '172.20.0.20']) {
    const r = net.ping('la', dst);
    assert.ok(silent(R.ping(r)), dst + '\n' + R.ping(r).join('\n'));
    assert.equal(r.diagnostic.noeud, 'B', dst + ' : ' + r.diagnostic.code);
  }
});

test('adverse tunnel : destination sans pair = ENOKEY (« Required key not available »)', () => {
  const net = NetSim.build(T09());
  const lines = R.ping(net.ping('B', '192.168.50.10'));
  assert.ok(lines.includes('From 10.99.0.2 icmp_seq=1 Destination Host Unreachable'), lines.join('\n'));
  assert.ok(lines.includes('ping: sendmsg: Required key not available'), lines.join('\n'));
});
