'use strict';
/* Couche 3 : routage, ICMP, TTL, MTU. Les comportements attendus viennent du noyau
 * Linux (net/ipv4/route.c, ip_forward.c, icmp.c), vérifiés dans des espaces de noms
 * réseau (voir tools/oracle_netns.py et verification/oracle-reseau.json). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux, node, build, hintsAreClean } = require('./helpers.js');

test('ping à travers un routeur : réponse avec TTL 63, caches ARP comme le noyau', () => {
  const net = build(deuxReseaux());
  const r = net.ping('h1', 'h2');
  assert.equal(r.ok, true);
  assert.equal(r.reponses[0].ttl, 63);
  assert.equal(r.reponses[0].depuis, '10.0.2.10');
  assert.deepEqual(NetSim.render.ping(r).slice(0, 2), [
    'PING 10.0.2.10 (10.0.2.10) 56(84) bytes of data.',
    '64 bytes from 10.0.2.10: icmp_seq=1 ttl=63',
  ]);
  /* h1 ne connaît que sa passerelle ; le routeur connaît les deux hôtes. */
  assert.deepEqual(net.arpTable('h1').map((e) => e.ip), ['10.0.1.1']);
  assert.deepEqual(net.arpTable('r1').map((e) => e.ip).sort(), ['10.0.1.10', '10.0.2.10']);
  const types = r.evenements.map((e) => e.type);
  assert.ok(types.indexOf('arp-requete') < types.indexOf('transmission'));
  assert.equal(r.diagnostic, null);
});

test('route get : choix de la route, de la passerelle et de la source', () => {
  const net = build(deuxReseaux());
  const g = net.routeGet('h1', '10.0.2.10');
  assert.equal(g.via, '10.0.1.1');
  assert.equal(g.dev, 'eth0');
  assert.equal(g.src, '10.0.1.10');
  /* Sortie d'iproute2 6.1 relevée dans un namespace (oracle s01) : ligne de route, puis
   * ligne « cache » de la route clonée ; « uid » n'est pas reproduit. */
  assert.deepEqual(NetSim.render.route(g), ['10.0.2.10 via 10.0.1.1 dev eth0 src 10.0.1.10', '    cache']);
  const l = net.routeGet('h1', '10.0.1.10');
  assert.equal(l.route_type, 'local');
  assert.deepEqual(NetSim.render.route(l), ['local 10.0.1.10 dev lo src 10.0.1.10', '    cache <local>']);
  /* Source imposée : « from » remplace « src » (rt_fill_info n'envoie RTA_PREFSRC que
   * si elle diffère). */
  assert.deepEqual(NetSim.render.route(net.routeGet('h1', '10.0.2.10', { from: '10.0.1.10' })), ['10.0.2.10 from 10.0.1.10 via 10.0.1.1 dev eth0', '    cache']);
});

/* h1 a deux pattes vers r1 ; sa route vers 10.0.2.0/24 sort par eth0 avec la source de
 * eth1 : le retour vers 10.0.3.10 repasse par r1:eth2 (chemin asymétrique). */
function rpTopo(rp) {
  return {
    nodes: [
      { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['10.0.1.10/24'] }, { name: 'eth1', addresses: ['10.0.3.10/24'] }],
        routes: [{ to: '10.0.2.0/24', via: '10.0.1.1', dev: 'eth0', src: '10.0.3.10' }] },
      { id: 'r1', type: 'router', rpFilter: rp, interfaces: [
        { name: 'eth0', addresses: ['10.0.1.1/24'] }, { name: 'eth1', addresses: ['10.0.2.1/24'] }, { name: 'eth2', addresses: ['10.0.3.1/24'] }] },
      { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['10.0.2.10/24'] }], routes: [{ to: 'default', via: '10.0.2.1' }] },
    ],
    links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'h1:eth1', b: 'r1:eth2' }, { a: 'r1:eth1', b: 'h2:eth0' }],
  };
}

test('route get iif : sortie d\'iproute2, sources martiennes, rp_filter strict et lâche', () => {
  const net = build(deuxReseaux());
  /* Route d'entrée : pas de « src », « iif » sur la ligne cache (print_route). */
  assert.deepEqual(NetSim.render.route(net.routeGet('r1', '10.0.2.10', { from: '10.0.1.10', iif: 'eth0' })), ['10.0.2.10 from 10.0.1.10 dev eth1', '    cache iif eth0']);
  assert.deepEqual(NetSim.render.route(net.routeGet('r1', '10.0.1.1', { from: '10.0.1.10', iif: 'eth0' })), ['local 10.0.1.1 from 10.0.1.10 dev lo', '    cache <local> iif eth0']);
  /* Sans « from », la source 0.0.0.0 est martienne ; une source locale aussi. */
  assert.equal(net.routeGet('r1', '10.0.2.10', { iif: 'eth0' }).message, 'RTNETLINK answers: Invalid argument');
  assert.equal(net.routeGet('r1', '10.0.2.10', { from: '10.0.2.1', iif: 'eth0' }).message, 'RTNETLINK answers: Invalid argument');
  const strict = build(rpTopo(1)).routeGet('r1', '10.0.2.10', { from: '10.0.3.10', iif: 'eth0' });
  assert.equal(strict.message, 'RTNETLINK answers: Invalid cross-device link');
  assert.equal(strict.diagnostic.code, 'RP_FILTER');
  assert.ok(hintsAreClean(strict.diagnostic));
  assert.deepEqual(NetSim.render.route(build(rpTopo(2)).routeGet('r1', '10.0.2.10', { from: '10.0.3.10', iif: 'eth0' })), ['10.0.2.10 from 10.0.3.10 dev eth1', '    cache iif eth0']);
});

test('rp_filter strict et ARP : la requête d\'une source asymétrique reste sans réponse', () => {
  /* arp_process route la requête comme un paquet de l'émetteur (ip_route_input_noref) :
   * rp_filter la refuse, r1 ne répond pas et h1 signale l'échec ARP depuis la source
   * qu'il a utilisée (oracle s07a). */
  const net = build(rpTopo(1));
  const r = net.ping('h1', '10.0.2.10');
  assert.deepEqual(NetSim.render.ping(r), [
    'PING 10.0.2.10 (10.0.2.10) 56(84) bytes of data.',
    'From 10.0.3.10 icmp_seq=1 Destination Host Unreachable',
    '',
    '--- 10.0.2.10 ping statistics ---',
    '1 packets transmitted, 0 received, +1 errors, 100% packet loss',
  ]);
  assert.equal(r.diagnostic.code, 'RP_FILTER');
  assert.equal(r.diagnostic.noeud, 'r1');
  assert.ok(!net.arpTable('r1').some((e) => e.ip === '10.0.3.10'));
  assert.equal(build(rpTopo(2)).ping('h1', '10.0.2.10').ok, true);
  /* ping -I : l'en-tête annonce la source. */
  assert.equal(NetSim.render.ping(build(deuxReseaux()).ping('h1', '10.0.2.10', { src: '10.0.1.10' }))[0], 'PING 10.0.2.10 (10.0.2.10) from 10.0.1.10 : 56(84) bytes of data.');
});

test('préfixe le plus long, puis métrique la plus basse', () => {
  const t = deuxReseaux({
    mutate(t) {
      const h1 = node(t, 'h1');
      h1.interfaces.push({ name: 'eth1', addresses: ['10.9.0.2/24'] });
      h1.routes = [
        { to: 'default', via: '10.0.1.1' },
        { to: '10.0.2.0/24', via: '10.9.0.1', metric: 100 },
        { to: '10.0.2.0/24', via: '10.0.1.1', metric: 50 },
        { to: '10.0.2.128/25', via: '10.9.0.1' },
      ];
    },
  });
  const net = build(t);
  assert.equal(net.routeGet('h1', '10.0.2.10').via, '10.0.1.1');
  assert.equal(net.routeGet('h1', '10.0.2.200').via, '10.9.0.1');
  assert.equal(net.routeGet('h1', '192.0.2.1').via, '10.0.1.1');
});

test('routes refusées avec le message du noyau', () => {
  const t = deuxReseaux({
    mutate(t) {
      node(t, 'h1').routes = [
        { to: 'default', via: '10.0.9.1' },
        { to: '10.0.2.5/24', via: '10.0.1.1' },
        { to: '10.0.3.0/24', via: '10.0.1.10' },
      ];
    },
  });
  const net = build(t);
  const rr = net.routes('h1');
  assert.deepEqual(rr.erreurs.map((e) => [e.champ, e.code, e.message]), [
    ['routes[0]', 'PASSERELLE_HORS_SOUS_RESEAU', 'Error: Nexthop has invalid gateway.'],
    ['routes[1]', 'CONFIG_PREFIXE_BITS_HOTE', 'Error: Invalid prefix for given prefix length.'],
  ]);
  /* Passerelle = sa propre adresse : acceptée, la destination devient « sur le lien ». */
  const r = net.ping('h1', '10.0.3.7');
  assert.equal(r.ok, false);
  assert.equal(r.reponses[0].statut, 'erreur-icmp');
  assert.equal(r.reponses[0].depuis, '10.0.1.10');
  assert.equal(r.reponses[0].icmp.libelle, 'Destination Host Unreachable');
  assert.equal(r.diagnostic.code, 'ARP_SANS_REPONSE');
});

test('pas de route chez l\'émetteur : ping s\'arrête avant d\'envoyer', () => {
  const t = deuxReseaux({ mutate(t) { node(t, 'h1').routes = []; } });
  const net = build(t);
  const r = net.ping('h1', 'h2');
  assert.equal(r.envoyes, 0);
  assert.deepEqual(NetSim.render.ping(r), ['ping: connect: Network is unreachable']);
  assert.equal(r.diagnostic.code, 'PAS_DE_ROUTE');
  assert.equal(r.diagnostic.noeud, 'h1');
  assert.ok(hintsAreClean(r.diagnostic));
  assert.equal(net.routeGet('h1', '10.0.2.10').message, 'RTNETLINK answers: Network is unreachable');
});

test('routeur sans route : Destination Net Unreachable et !N dans traceroute', () => {
  const t = deuxReseaux();
  t.nodes.push({ id: 'x', type: 'host', interfaces: [] });
  const net = build(t);
  const r = net.ping('h1', '192.0.2.1');
  assert.equal(r.reponses[0].depuis, '10.0.1.1');
  assert.equal(r.reponses[0].icmp.libelle, 'Destination Net Unreachable');
  assert.equal(NetSim.render.ping(r)[1], 'From 10.0.1.1 icmp_seq=1 Destination Net Unreachable');
  assert.equal(r.diagnostic.code, 'PAS_DE_ROUTE');
  assert.equal(r.diagnostic.noeud, 'r1');
  const tr = net.traceroute('h1', '192.0.2.1');
  assert.deepEqual(NetSim.render.traceroute(tr).slice(1), [' 1  10.0.1.1 !N']);
});

test('types de route unreachable, prohibit et blackhole sur le routeur', () => {
  const mk = (type) => build(deuxReseaux({ mutate(t) { node(t, 'r1').routes = [{ to: '192.0.2.0/24', type }]; } }));
  let net = mk('unreachable');
  let r = net.ping('h1', '192.0.2.1');
  assert.equal(r.reponses[0].icmp.libelle, 'Destination Host Unreachable');
  assert.equal(r.diagnostic.code, 'ROUTE_INJOIGNABLE');
  assert.deepEqual(NetSim.render.traceroute(net.traceroute('h1', '192.0.2.1')).slice(1), [' 1  10.0.1.1 !H']);
  net = mk('prohibit');
  r = net.ping('h1', '192.0.2.1');
  assert.equal(r.reponses[0].icmp.libelle, 'Packet filtered');
  assert.equal(r.diagnostic.code, 'ROUTE_INTERDITE');
  assert.deepEqual(NetSim.render.traceroute(net.traceroute('h1', '192.0.2.1')).slice(1), [' 1  10.0.1.1 !X']);
  net = mk('blackhole');
  r = net.ping('h1', '192.0.2.1');
  assert.equal(r.reponses[0].statut, 'delai');
  assert.equal(r.diagnostic.code, 'ROUTE_TROU_NOIR');
  /* Sur le routeur lui-même : erreurs locales du noyau. */
  for (const [type, line] of [
    ['unreachable', 'ping: connect: No route to host'],
    ['prohibit', 'ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules'],
    ['blackhole', 'ping: connect: Invalid argument'],
  ]) {
    assert.deepEqual(NetSim.render.ping(mk(type).ping('r1', '192.0.2.1')), [line]);
  }
});

test('ip_forward à 0 : le routeur jette en silence, traceroute ne voit que des étoiles', () => {
  const net = build(deuxReseaux({ mutate(t) { node(t, 'r1').ipForward = false; } }));
  const r = net.ping('h1', 'h2');
  assert.equal(r.reponses[0].statut, 'delai');
  assert.equal(r.diagnostic.code, 'IP_FORWARD_DESACTIVE');
  assert.equal(r.diagnostic.noeud, 'r1');
  assert.equal(r.diagnostic.champ, 'ipForward');
  const tr = net.traceroute('h1', 'h2', { maxHops: 3 });
  assert.deepEqual(NetSim.render.traceroute(tr).slice(1), [' 1  *', ' 2  *', ' 3  *']);
  /* Modèle d'hôte faible : l'adresse de l'autre côté du routeur répond quand même. */
  assert.equal(net.ping('h1', '10.0.2.1').ok, true);
});

test('hôte absent sur le lien : échec ARP après 3 s, message depuis sa propre adresse', () => {
  const net = build(deuxReseaux());
  const r = net.ping('h1', '10.0.1.77');
  assert.equal(NetSim.render.ping(r)[1], 'From 10.0.1.10 icmp_seq=1 Destination Host Unreachable');
  assert.equal(r.duree_ms, 3000);
  assert.equal(r.diagnostic.code, 'ARP_SANS_REPONSE');
  /* Au-delà d'un routeur, c'est le routeur qui signale l'échec. */
  const r2 = net.ping('h1', '10.0.2.77');
  assert.equal(NetSim.render.ping(r2)[1], 'From 10.0.1.1 icmp_seq=1 Destination Host Unreachable');
});

test('boucle de routage : time exceeded, diagnostic de boucle', () => {
  const t = deuxReseaux({
    mutate(t) {
      node(t, 'r1').routes = [{ to: '192.0.2.0/24', via: '10.0.2.10' }];
      Object.assign(node(t, 'h2'), { type: 'router' });
      node(t, 'h2').routes = [{ to: 'default', via: '10.0.2.1' }];
    },
  });
  const net = build(t);
  const r = net.ping('h1', '192.0.2.1');
  assert.equal(r.reponses[0].icmp.libelle, 'Time to live exceeded');
  assert.equal(r.diagnostic.code, 'BOUCLE_ROUTAGE');
  /* Au troisième saut, r1 reçoit la sonde par eth1 mais répond avec l'adresse de la
   * route vers l'émetteur (icmp_errors_use_inbound_ifaddr = 0) : 10.0.1.1. */
  const tr = net.traceroute('h1', '192.0.2.1', { maxHops: 4 });
  assert.deepEqual(tr.sauts.map((h) => h.adresse), ['10.0.1.1', '10.0.2.10', '10.0.1.1', '10.0.2.10']);
});

test('retour impossible : le diagnostic désigne l\'hôte qui n\'a pas de route retour', () => {
  const net = build(deuxReseaux({ mutate(t) { node(t, 'h2').routes = []; } }));
  const r = net.ping('h1', 'h2');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'PAS_DE_ROUTE_RETOUR');
  assert.equal(r.diagnostic.noeud, 'h2');
  assert.equal(r.diagnostic.sens, 'retour');
});

test('masques différents sur un même lien', () => {
  const t = {
    nodes: [
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['192.168.1.10/24'] }] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['192.168.1.200/25'] }] },
    ],
    links: [{ a: 'a:eth0', b: 'b:eth0' }],
  };
  const r = build(t).ping('a', 'b');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'MASQUES_DIFFERENTS');
  assert.equal(r.diagnostic.noeud, 'b');
});

test('MTU du chemin : DF, fragmentation needed, cache de 600 s, -M do / want / dont', () => {
  const mk = () => build(deuxReseaux({
    mutate(t) {
      node(t, 'r1').interfaces[1].mtu = 1400;
      node(t, 'h2').interfaces[0].mtu = 1400;
    },
  }));
  let net = mk();
  let r = net.ping('h1', 'h2', { size: 1472, pmtudisc: 'do', count: 2 });
  assert.deepEqual(NetSim.render.ping(r).slice(1, 3), [
    'From 10.0.1.1 icmp_seq=1 Frag needed and DF set (mtu = 1400)',
    'ping: local error: message too long, mtu=1400',
  ]);
  assert.equal(r.diagnostic.code, 'FRAGMENTATION_REQUISE');
  /* L'erreur locale lue dans la file d'erreurs compte comme une erreur pour iputils. */
  assert.equal(NetSim.render.ping(r).slice(-1)[0], '2 packets transmitted, 0 received, +2 errors, 100% packet loss');
  assert.deepEqual(net.pmtuCache('h1').map((e) => [e.destination, e.mtu]), [['10.0.2.10', 1400]]);
  assert.match(NetSim.render.route(net.routeGet('h1', '10.0.2.10'))[1], /^ {4}cache expires \d+sec mtu 1400$/);
  assert.ok(net.pmtuCache('h1')[0].expire_dans <= 600);
  net.advance(601);
  assert.deepEqual(net.pmtuCache('h1'), []);
  net = mk();
  r = net.ping('h1', 'h2', { size: 1472, count: 2 });
  assert.equal(r.reponses[0].statut, 'erreur-icmp');
  assert.equal(r.reponses[1].statut, 'reponse');
  assert.ok(r.evenements.some((e) => e.type === 'fragmentation' && e.noeud === 'h1'));
  net = mk();
  r = net.ping('h1', 'h2', { size: 1472, pmtudisc: 'dont' });
  assert.equal(r.ok, true);
  assert.ok(r.evenements.some((e) => e.type === 'fragmentation' && e.noeud === 'r1'));
});

test('trame trop grande pour le récepteur : jetée au-delà de MTU + 4', () => {
  const net = build(deuxReseaux({ mutate(t) { node(t, 'h2').interfaces[0].mtu = 1400; } }));
  assert.equal(net.ping('h1', 'h2', { size: 1376 }).ok, true);
  const r = net.ping('h1', 'h2', { size: 1472, pmtudisc: 'dont' });
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'TRAME_TROP_GRANDE');
  assert.equal(r.diagnostic.noeud, 'h2');
});

test('rp_filter strict : un chemin asymétrique est jeté à l\'arrivée', () => {
  const t = {
    nodes: [
      { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['10.0.1.10/24'] }], routes: [{ to: 'default', via: '10.0.1.1' }] },
      { id: 'r1', type: 'router', rpFilter: 1, interfaces: [
        { name: 'eth0', addresses: ['10.0.1.1/24'] }, { name: 'eth1', addresses: ['10.0.2.1/24'] }, { name: 'eth2', addresses: ['10.0.3.1/24'] }] },
      { id: 'r2', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.0.3.2/24'] }, { name: 'eth1', addresses: ['10.0.4.1/24'] }],
        routes: [{ to: '10.0.1.0/24', via: '10.0.3.1' }] },
      { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['10.0.2.10/24'] }, { name: 'eth1', addresses: ['10.0.4.10/24'] }],
        routes: [{ to: '10.0.1.0/24', via: '10.0.4.1' }] },
    ],
    links: [{ a: 'h1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'h2:eth0' }, { a: 'r1:eth2', b: 'r2:eth0' }, { a: 'r2:eth1', b: 'h2:eth1' }],
  };
  const r = build(t).ping('h1', '10.0.2.10');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'RP_FILTER');
  assert.equal(r.diagnostic.noeud, 'r1');
  node(t, 'r1').rpFilter = 2;
  assert.equal(build(t).ping('h1', '10.0.2.10').ok, true);
});

test('ping en diffusion ignoré, source martienne jetée', () => {
  const net = build(deuxReseaux());
  /* Sans -b, ping refuse la destination de diffusion (EACCES, rien ne part) ; avec -b
   * (option broadcast), la requête part et les hôtes l'ignorent
   * (icmp_echo_ignore_broadcasts = 1). Vérification adverse, défaut D4. */
  const r0 = net.ping('h1', '10.0.1.255');
  assert.equal(r0.ok, false);
  assert.equal(r0.demarrage, 'ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules');
  assert.equal(r0.diagnostic.code, 'DIFFUSION_SANS_OPTION');
  const r = net.ping('h1', '10.0.1.255', { broadcast: true });
  assert.equal(r.ok, false);
  assert.ok(r.evenements.some((e) => e.type === 'ignore' && /diffusion/.test(e.texte)));
});
