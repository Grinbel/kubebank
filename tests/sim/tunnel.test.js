'use strict';
/* Tunnels : GRE et IPIP, WireGuard (AllowedIPs dans les deux sens, endpoint, surcoût,
 * MTU), IPsec ESP en mode tunnel avec sélecteurs de politique, instantanés imbriqués. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, build, hintsAreClean } = require('./helpers.js');

/* a — rA ==(WAN 198.51.100.0/24)== rB — b, avec un tunnel décrit par « tun ». */
function deuxSites(tun) {
  const t = {
    nodes: [
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['10.1.0.10/24'] }], routes: [{ to: 'default', via: '10.1.0.1' }] },
      { id: 'rA', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.1.0.1/24'] }, { name: 'wan', addresses: ['198.51.100.1/24'] }] },
      { id: 'rB', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.2.0.1/24'] }, { name: 'wan', addresses: ['198.51.100.2/24'] }] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['10.2.0.10/24'] }], routes: [{ to: 'default', via: '10.2.0.1' }] },
    ],
    links: [{ a: 'a:eth0', b: 'rA:eth0' }, { a: 'rA:wan', b: 'rB:wan' }, { a: 'rB:eth0', b: 'b:eth0' }],
  };
  tun(t, t.nodes[1], t.nodes[2]);
  return t;
}

function gre(kind) {
  return (t, A, B) => {
    A.interfaces.push({ name: 'tun0', kind, local: '198.51.100.1', remote: '198.51.100.2', addresses: ['172.16.0.1/30'] });
    B.interfaces.push({ name: 'tun0', kind, local: '198.51.100.2', remote: '198.51.100.1', addresses: ['172.16.0.2/30'] });
    A.routes = [{ to: '10.2.0.0/24', via: '172.16.0.2' }];
    B.routes = [{ to: '10.1.0.0/24', via: '172.16.0.1' }];
  };
}

test('GRE : encapsulation, TTL hérité, DF, MTU 1476, instantané imbriqué', () => {
  const net = build(deuxSites(gre('gre')));
  const r = net.ping('a', 'b');
  assert.equal(r.ok, true);
  assert.equal(r.reponses[0].ttl, 62);
  const enc = r.evenements.find((e) => e.type === 'encapsulation' && e.noeud === 'rA');
  assert.deepEqual(enc.paquet.map((c) => c.proto), ['IPv4', 'GRE', 'IPv4', 'ICMP']);
  assert.equal(enc.paquet[0].champs.src, '198.51.100.1');
  assert.equal(enc.paquet[0].champs.longueur, 84 + 24);
  assert.equal(enc.paquet[0].champs.ttl, 63);
  assert.equal(enc.paquet[0].champs.df, true);
  assert.equal(enc.paquet[2].profondeur, 1);
  const big = net.ping('a', 'b', { size: 1472, pmtudisc: 'do' });
  assert.equal(NetSim.render.ping(big)[1], 'From 10.1.0.1 icmp_seq=1 Frag needed and DF set (mtu = 1476)');
  assert.equal(net.ping('a', 'b', { size: 1448, pmtudisc: 'do' }).ok, true);
  /* Sans tunnel chez rB, le paquet GRE est refusé. */
  const t = deuxSites(gre('gre'));
  t.nodes[2].interfaces.pop();
  t.nodes[2].routes = [];
  const r2 = build(t).ping('a', 'b');
  assert.equal(r2.diagnostic.code, 'TUNNEL_SANS_INTERFACE');
  assert.equal(r2.diagnostic.noeud, 'rB');
});

test('IPIP : 20 octets de surcoût, MTU 1480', () => {
  const net = build(deuxSites(gre('ipip')));
  const r = net.ping('a', 'b');
  assert.equal(r.ok, true);
  const enc = r.evenements.find((e) => e.type === 'encapsulation');
  assert.equal(enc.paquet[0].champs.longueur, 84 + 20);
  assert.equal(enc.paquet[0].champs.protocole, 'IPIP (4)');
  assert.equal(NetSim.render.ping(net.ping('a', 'b', { size: 1472, pmtudisc: 'do' }))[1], 'From 10.1.0.1 icmp_seq=1 Frag needed and DF set (mtu = 1480)');
});

function wg(opts) {
  opts = opts || {};
  return (t, A, B) => {
    A.interfaces.push({ name: 'wg0', kind: 'wireguard', addresses: ['10.200.0.1/24'], privateKey: 'cleA', listenPort: 51820,
      peers: [{ publicKey: opts.keyB || 'cleB', endpoint: opts.noEndpointA ? undefined : '198.51.100.2:51820', allowedIPs: opts.allowedA || ['10.200.0.2/32', '10.2.0.0/24'] }] });
    B.interfaces.push({ name: 'wg0', kind: 'wireguard', addresses: ['10.200.0.2/24'], privateKey: 'cleB', listenPort: 51820,
      peers: [{ publicKey: 'cleA', endpoint: opts.endpointB ? '198.51.100.1:51820' : undefined, allowedIPs: opts.allowedB || ['10.200.0.1/32', '10.1.0.0/24'] }] });
    A.routes = [{ to: '10.2.0.0/24', dev: 'wg0' }];
    B.routes = [{ to: '10.1.0.0/24', dev: 'wg0' }];
  };
}

test('WireGuard : poignée de main 148/92, données chiffrées, bourrage à 16, surcoût 60', () => {
  const net = build(deuxSites(wg()));
  const r = net.ping('a', 'b');
  assert.equal(r.ok, true);
  const hs = r.evenements.filter((e) => e.type === 'wg-poignee');
  assert.ok(hs.length >= 3);
  const init = hs[0].paquet;
  assert.equal(init.find((c) => c.proto === 'IPv4').champs.longueur, 20 + 8 + 148);
  const data = r.evenements.find((e) => e.type === 'encapsulation' && e.noeud === 'rA');
  /* 84 octets intérieurs, bourrés à 96 : 20 + 8 + 16 + 96 + 16 = 156. */
  assert.equal(data.paquet[0].champs.longueur, 156);
  assert.deepEqual(data.paquet.map((c) => c.proto), ['IPv4', 'UDP', 'WireGuard', 'IPv4', 'ICMP']);
  assert.equal(data.paquet[2].champs.bourrage, '12 octets');
  /* rB a appris l'adresse de contact de rA sans l'avoir configurée. */
  assert.equal(net.wgPeers('rB', 'wg0')[0].endpoint, '198.51.100.1:51820');
  assert.deepEqual(NetSim.tunnels.wireguard(1420, 1420, 4).total, 1480);
  assert.deepEqual(NetSim.tunnels.wireguard(1420, 1420, 6).total, 1500);
  assert.equal(NetSim.tunnels.surcout.wireguard_ipv4, 60);
  assert.equal(NetSim.tunnels.surcout.wireguard_ipv6, 80);
});

test('WireGuard : AllowedIPs en sortie (pas de pair) et en entrée (source refusée)', () => {
  let r = build(deuxSites(wg({ allowedA: ['10.200.0.2/32'] }))).ping('a', 'b');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'WG_PAS_DE_PAIR');
  assert.equal(r.diagnostic.noeud, 'rA');
  assert.ok(hintsAreClean(r.diagnostic));
  r = build(deuxSites(wg({ allowedB: ['10.200.0.1/32'] }))).ping('a', 'b');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'WG_SOURCE_NON_AUTORISEE');
  assert.equal(r.diagnostic.noeud, 'rB');
});

test('WireGuard sur l\'hôte : sans pair, ICMP local puis échec de sendmsg ; source hors AllowedIPs', () => {
  /* wg_xmit renvoie -ENOKEY et icmp_ndo_send produit un « host unreachable » local que
   * ping lit juste après l'échec de sendmsg (oracle s14). */
  const t = {
    nodes: [
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['192.0.2.1/24'] },
        { name: 'wg0', kind: 'wireguard', addresses: ['10.10.0.1/24', '10.10.0.5/24'], privateKey: 'cle-a', listenPort: 51820,
          peers: [{ publicKey: 'cle-b', endpoint: '192.0.2.2:51820', allowedIPs: ['10.10.0.2/32'] }] }] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['192.0.2.2/24'] },
        { name: 'wg0', kind: 'wireguard', addresses: ['10.10.0.2/24'], privateKey: 'cle-b', listenPort: 51820,
          peers: [{ publicKey: 'cle-a', allowedIPs: ['10.10.0.1/32'] }] }] },
    ],
    links: [{ a: 'a:eth0', b: 'b:eth0' }],
  };
  const net = build(t);
  assert.deepEqual(NetSim.render.ping(net.ping('a', '10.10.0.9')), [
    'PING 10.10.0.9 (10.10.0.9) 56(84) bytes of data.',
    'From 10.10.0.1 icmp_seq=1 Destination Host Unreachable',
    'ping: sendmsg: Required key not available',
    '',
    '--- 10.10.0.9 ping statistics ---',
    '1 packets transmitted, 0 received, +1 errors, 100% packet loss',
  ]);
  const r = net.ping('a', '10.10.0.2', { src: '10.10.0.5' });
  assert.equal(NetSim.render.ping(r)[0], 'PING 10.10.0.2 (10.10.0.2) from 10.10.0.5 : 56(84) bytes of data.');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'WG_SOURCE_NON_AUTORISEE');
});

test('WireGuard : endpoint, clé inconnue, poignée de main sans réponse', () => {
  let r = build(deuxSites(wg({ noEndpointA: true }))).ping('a', 'b');
  assert.equal(r.diagnostic.code, 'WG_SANS_ENDPOINT');
  r = build(deuxSites(wg({ noEndpointA: true, endpointB: true }))).ping('b', 'a');
  assert.equal(r.ok, true);
  r = build(deuxSites(wg({ keyB: 'cleX' }))).ping('a', 'b');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'WG_PAIR_INCONNU');
  assert.ok(r.diagnostics.some((d) => d.code === 'WG_POIGNEE_SANS_REPONSE'));
});

function esp(opts) {
  opts = opts || {};
  return (t, A, B) => {
    A.routes = [{ to: 'default', via: '198.51.100.2' }];
    B.routes = [{ to: 'default', via: '198.51.100.1' }];
    const pols = (l, r, ls, rs) => [
      { dir: 'out', src: ls, dst: rs, tmpl: { src: l, dst: r } },
      { dir: 'fwd', src: rs, dst: ls, tmpl: { src: r, dst: l } },
      { dir: 'in', src: rs, dst: ls, tmpl: { src: r, dst: l } },
    ];
    const states = [{ src: '198.51.100.1', dst: '198.51.100.2', spi: '0x100' }, { src: '198.51.100.2', dst: '198.51.100.1', spi: '0x200' }];
    A.ipsec = { policies: pols('198.51.100.1', '198.51.100.2', '10.1.0.0/24', '10.2.0.0/24'), states: opts.noSaA ? [] : states };
    B.ipsec = { policies: pols('198.51.100.2', '198.51.100.1', '10.2.0.0/24', '10.1.0.0/24').filter((p) => !(opts.noFwdB && p.dir === 'fwd')), states };
    if (opts.masq) A.firewall = opts.masq;
  };
}

test('IPsec ESP mode tunnel : SPI, taille, sélecteurs', () => {
  const net = build(deuxSites(esp()));
  const r = net.ping('a', 'b');
  assert.equal(r.ok, true);
  const enc = r.evenements.find((e) => e.type === 'encapsulation' && e.noeud === 'rA');
  assert.deepEqual(enc.paquet.map((c) => c.proto), ['IPv4', 'ESP', 'IPv4', 'ICMP']);
  assert.equal(enc.paquet[1].champs.spi, '0x100');
  assert.equal(enc.paquet[0].champs.longueur, NetSim.tunnels.esp(84).total);
  assert.equal(NetSim.tunnels.esp(84).total, 140);
  assert.equal(build(deuxSites(esp({ noSaA: true }))).ping('a', 'b').diagnostic.code, 'IPSEC_SANS_SA');
  assert.equal(build(deuxSites(esp({ noFwdB: true }))).ping('a', 'b').diagnostic.code, 'IPSEC_SANS_POLITIQUE');
});

test('IPsec et MASQUERADE : sans exemption le trafic part en clair et le retour est refusé', () => {
  const masq = ['-t nat -A POSTROUTING -o wan -j MASQUERADE'];
  const r = build(deuxSites(esp({ masq }))).ping('a', 'b');
  assert.equal(r.ok, false);
  assert.ok(r.evenements.some((e) => e.type === 'ipsec' && /en clair/.test(e.texte)));
  assert.equal(r.diagnostic.code, 'IPSEC_EN_CLAIR_REFUSE');
  const ok = build(deuxSites(esp({ masq: ['-t nat -A POSTROUTING -o wan -m policy --dir out --pol ipsec -j ACCEPT', '-t nat -A POSTROUTING -o wan -j MASQUERADE'] }))).ping('a', 'b');
  assert.equal(ok.ok, true);
});
