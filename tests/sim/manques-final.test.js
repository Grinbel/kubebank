'use strict';
/* Manques du moteur relevés par l'interface et les modules (.cache/sysbank/manques-moteur.md),
 * corrigés au contrôle final du domaine Réseau. Chaque attendu vient du noyau Linux (code
 * cité, ou scénario rejoué dans tools/oracle_netns.py, préfixe s23 à s26), de BIND
 * (named-checkzone 9.18) ou de la documentation du fournisseur cloud. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux, node, hintsAreClean } = require('./helpers.js');

const clone = (x) => JSON.parse(JSON.stringify(x));
const G = NetSim.goals;

test('manque 1 : la question binaire accepte une adresse avec préfixe', () => {
  const q = { question: 'binaire', entree: { adresse: '10.1.0.10/24' } };
  assert.deepEqual(G.calc(q, '00001010.00000001.00000000.00001010'), { ok: true });
  assert.equal(G.calc(q, '00001010.00000001.00000000.00001011').ok, false);
});

test('M13.2 et M13.3 : chevauchement et catégorie lisent l\'IPv6', () => {
  assert.equal(G.calc({ question: 'chevauchement', entree: { a: '2001:db8:abcd::/48', b: '2001:db8:abcd:3::/64' } }, 'oui').ok, true);
  assert.equal(G.calc({ question: 'chevauchement', entree: { a: '2001:db8:abcd:10::/60', b: '2001:db8:abcd:1a::/64' } }, 'oui').ok, true);
  assert.equal(G.calc({ question: 'chevauchement', entree: { a: '2001:db8:abcd:10::/60', b: '2001:db8:abcd:20::/64' } }, 'non').ok, true);
  assert.equal(G.calc({ question: 'chevauchement', entree: { a: '10.0.0.0/8', b: '2001:db8::/32' } }, 'non').ok, true);
  assert.equal(G.calc({ question: 'categorie', entree: { adresse: 'fe80::1' } }, 'lien-local').ok, true);
  assert.equal(G.calc({ question: 'categorie', entree: { adresse: 'fd12:3456::1' } }, 'unique-locale').ok, true);
  assert.equal(G.calc({ question: 'categorie', entree: { adresse: '10.1.2.3' } }, 'privee').ok, NetSim.ip.classify('10.1.2.3').categorie === 'privee');
});

test('espaces : un nombre groupé à la française se lit sans ses espaces', () => {
  const q = { question: 'nb_hotes', entree: { adresse: '10.0.0.0/8' } };
  assert.equal(G.calc(q, '16 777 214').ok, true);
  assert.equal(G.calc(q, '16 777 214').ok, true);
  assert.equal(G.calc(q, '16 77 7214').ok, false);
  assert.equal(NetSim.sansGroupes('10 20'), '10 20');
});

test('M12 n°8 : le type d\'interface se déduit du nom (gre1, wg0, tunl0)', () => {
  const t = NetSim.topology.normalize({ nodes: [{ id: 'r', interfaces: ['eth0', 'gre1', 'wg0', 'tunl0', 'ipip2', 'eth0.10', { name: 'x', peers: [] }] }] }).topology;
  const k = Object.fromEntries(t.nodes[0].interfaces.filter((i) => i.name !== 'lo').map((i) => [i.name, i.kind]));
  assert.deepEqual(k, { eth0: 'eth', gre1: 'gre', wg0: 'wireguard', tunl0: 'ipip', ipip2: 'ipip', 'eth0.10': 'vlan', x: 'wireguard' });
});

/* Triangle sw1, sw2, sw3 en trunks VLAN 10 sans VLAN natif ; h1 sur sw1, h2 sur sw2. */
function triangle(mut) {
  const sw = (id, a, b) => ({ id, type: 'switch', ports: [{ name: 'p1', vlan: 10 }, { name: a, mode: 'trunk', vlans: [10], native: null }, { name: b, mode: 'trunk', vlans: [10], native: null }] });
  const t = {
    nodes: [
      sw('sw1', 'vers-sw2', 'vers-sw3'), sw('sw2', 'vers-sw1', 'vers-sw3'), sw('sw3', 'vers-sw1', 'vers-sw2'),
      { id: 'h1', interfaces: [{ name: 'eth0', addresses: ['10.1.0.11/24'] }] },
      { id: 'h2', interfaces: [{ name: 'eth0', addresses: ['10.1.0.12/24'] }] },
    ],
    links: [
      { a: 'sw1:vers-sw2', b: 'sw2:vers-sw1' }, { a: 'sw2:vers-sw3', b: 'sw3:vers-sw2' }, { a: 'sw3:vers-sw1', b: 'sw1:vers-sw3' },
      { a: 'h1:eth0', b: 'sw1:p1' }, { a: 'h2:eth0', b: 'sw2:p1' },
    ],
  };
  if (mut) mut(t);
  return t;
}

test('manque 8 : un VLAN retiré d\'un seul bout coupe le cycle (filtrage d\'entrée avant la boucle)', () => {
  assert.equal(NetSim.build(triangle()).ping('h1', '10.1.0.12').diagnostic.code, 'BOUCLE_L2');
  const t = triangle((x) => { x.nodes[0].ports[2].vlans = []; });
  const r = NetSim.build(t).ping('h1', '10.1.0.12');
  assert.equal(r.ok, true, JSON.stringify(r.diagnostic));
  assert.ok(NetSim.lint(t).some((d) => d.code === 'CONFIG_VLAN'));
  assert.equal(G.check(NetSim.build(t), { type: 'lint' }).ok, true);
  const strict = G.check(NetSim.build(t), { type: 'lint', codes: ['CONFIG_VLAN'] });
  assert.equal(strict.ok, false);
  assert.equal(strict.diagnostic.code, 'OBJ_LINT');
});

function serveur(bind, proto) {
  return deuxReseaux({ mutate: (t) => { node(t, 'h2').services = [{ proto: proto || 'tcp', port: 80, bind }]; } });
}

test('M07 relecture 1 : un service lié à :: reçoit l\'IPv4 (bindv6only = 0)', () => {
  for (const b of ['::', '[::]', ' 0.0.0.0 ']) assert.equal(NetSim.build(serveur(b)).tcp('h1', '10.0.2.10', 80).ok, true, b);
  assert.equal(NetSim.build(serveur('::', 'udp')).udp('h1', '10.0.2.10', 80).ok, true);
});

test('M07 relecture 2 : bind sur une adresse non locale échoue (EADDRNOTAVAIL), le service n\'écoute pas', () => {
  for (const b of ['10.0.2.1', '10.0.1.10', '0.0.0.0/0', '10.0.2.10/24']) {
    const t = serveur(b);
    const r = NetSim.build(t).tcp('h1', '10.0.2.10', 80);
    assert.equal(r.ok, false, b);
    assert.equal(r.errno, 'ECONNREFUSED', b);
    assert.equal(r.diagnostic.code, 'PORT_FERME', b);
    assert.equal(r.diagnostic.champ, 'services[0].bind', b);
    const l = NetSim.lint(t).filter((d) => d.champ === 'services[0].bind');
    assert.equal(l.length, 1, b);
    assert.ok(hintsAreClean(r.diagnostic));
  }
  // Une adresse précise et locale : restreinte, comme avant.
  const r = NetSim.build(serveur('127.0.0.1')).tcp('h1', '10.0.2.10', 80);
  assert.equal(r.diagnostic.code, 'ECOUTE_RESTREINTE');
});

/* Site à site WireGuard (MTU 1420), b1 jette les ICMP « fragmentation needed ». */
function siteASite(r1fw, r2fw) {
  const wg = (addr, key, peerKey, ep, allowed) => ({ name: 'wg0', addresses: [addr], privateKey: key, listenPort: 51820, peers: [{ publicKey: peerKey, endpoint: ep, allowedIPs: allowed }] });
  return {
    nodes: [
      { id: 'a1', interfaces: [{ name: 'eth0', addresses: ['10.1.0.10/24'] }], routes: ['default via 10.1.0.1'] },
      { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.1.0.1/24'] }, { name: 'eth1', addresses: ['203.0.113.1/24'] }, wg('10.99.0.1/24', 'k1', 'k2', '203.0.113.2:51820', ['10.99.0.2/32', '10.2.0.0/24'])], routes: ['10.2.0.0/24 dev wg0'], firewall: r1fw || [] },
      { id: 'r2', type: 'router', interfaces: [{ name: 'eth0', addresses: ['203.0.113.2/24'] }, { name: 'eth1', addresses: ['10.2.0.1/24'] }, wg('10.99.0.2/24', 'k2', 'k1', '203.0.113.1:51820', ['10.99.0.1/32', '10.1.0.0/24'])], routes: ['10.1.0.0/24 dev wg0'], firewall: r2fw || [] },
      { id: 'b1', interfaces: [{ name: 'eth0', addresses: ['10.2.0.10/24'] }], routes: ['default via 10.2.0.1'], services: [{ type: 'http', port: 80 }], firewall: ['-A INPUT -p icmp --icmp-type fragmentation-needed -j DROP'] },
    ],
    links: [{ a: 'a1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'r2:eth0' }, { a: 'r2:eth1', b: 'b1:eth0' }],
  };
}
const CLAMP = (chain) => ['-t mangle -A ' + chain + ' -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu'];

test('M12 n°9 : --clamp-mss-to-pmtu prend aussi la MTU de la route vers la source', () => {
  const sans = NetSim.build(siteASite()).tcp('a1', '10.2.0.10', 80, { reception: true });
  assert.equal(sans.diagnostic.code, 'MTU_TROU_NOIR');
  for (const t of [siteASite(CLAMP('FORWARD')), siteASite(null, CLAMP('FORWARD'))]) {
    const r = NetSim.build(t).tcp('a1', '10.2.0.10', 80, { reception: true });
    assert.equal(r.ok, true, JSON.stringify(r.diagnostic));
  }
});

test('M12 n°10 : --clamp-mss-to-pmtu refusé dans INPUT et PREROUTING, --set-mss accepté', () => {
  for (const ch of ['INPUT', 'PREROUTING']) {
    const rs = NetSim.netfilter.parse(CLAMP(ch));
    assert.equal(rs.errors.length, 1, ch);
    assert.match(rs.errors[0].message, /RULE_APPEND failed \(Invalid argument\): rule in chain/);
  }
  for (const ch of ['FORWARD', 'OUTPUT', 'POSTROUTING']) assert.equal(NetSim.netfilter.parse(CLAMP(ch)).errors.length, 0, ch);
  assert.equal(NetSim.netfilter.parse(['-t mangle -A PREROUTING -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360']).errors.length, 0);
  // Le diagnostic du trafic signale la règle refusée sur le trajet.
  const net = NetSim.build(siteASite(CLAMP('PREROUTING')));
  const g = G.check(net, { type: 'tcp', de: 'a1', vers: 'b1', port: 80, options: { reception: true } });
  assert.equal(g.ok, false);
  assert.match(g.diagnostic.constat, /Sur r1, au moins une règle de pare-feu a été refusée/);
});

test('M12 n°11 : un pair WireGuard avec la clé de l\'interface est ignoré', () => {
  const t = siteASite();
  t.nodes[1].interfaces[2].peers.unshift({ publicKey: 'k1', allowedIPs: ['10.50.0.0/24'] });
  const net = NetSim.build(t);
  assert.equal(net.ping('a1', '10.2.0.10').ok, true);
  const l = NetSim.lint(t).filter((d) => d.code === 'CONFIG_WG');
  assert.equal(l.length, 1);
  assert.equal(l[0].champ, 'peers[0].publicKey');
});

test('labo 11-12 et 04-06 : une route refusée qui aurait servi devient le diagnostic principal', () => {
  const t = deuxReseaux({ mutate: (x) => { node(x, 'h1').routes = [{ to: 'default', via: '10.0.1.1' }, { to: '10.0.2.0/24', via: '10.0.3.1' }]; node(x, 'r1').interfaces[1].addresses = ['10.0.2.1/24']; node(x, 'h1').routes[0] = { to: '10.9.0.0/16', via: '10.0.1.1' }; } });
  const g = G.check(NetSim.build(t), { type: 'ping', de: 'h1', vers: 'h2' });
  assert.equal(g.ok, false);
  assert.equal(g.diagnostic.code, 'PASSERELLE_HORS_SOUS_RESEAU');
  assert.equal(g.diagnostic.noeud, 'h1');
  assert.equal(g.diagnostic.champ, 'routes[1]');
  // Une route refusée moins précise que la route suivie ne change rien.
  const t2 = deuxReseaux({ mutate: (x) => { node(x, 'h1').routes.push({ to: '10.0.0.0/8', via: '10.7.7.7' }); node(x, 'r1').interfaces[1].addresses = ['10.0.2.1/24']; node(x, 'h2').services = []; } });
  assert.equal(G.check(NetSim.build(t2), { type: 'ping', de: 'h1', vers: 'h2' }).ok, true);
});

test('relecture 07-08 n°4 : « devrait être bloqué » désigne la règle ou la politique qui accepte', () => {
  const t = deuxReseaux({ mutate: (x) => { node(x, 'r1').firewall = ['-P FORWARD DROP', '-A FORWARD -m conntrack --ctstate NEW,ESTABLISHED -j ACCEPT']; node(x, 'h2').services = [{ proto: 'tcp', port: 22 }]; } });
  const g = G.check(NetSim.build(t), { type: 'tcp', de: 'h1', vers: 'h2', port: 22, attendu: false });
  assert.equal(g.diagnostic.code, 'OBJ_DEVRAIT_ETRE_BLOQUE');
  assert.equal(g.diagnostic.noeud, 'r1');
  assert.equal(g.diagnostic.champ, 'règle 1');
  assert.equal(g.diagnostic.chaine, 'FORWARD');
  const t2 = deuxReseaux({ mutate: (x) => { node(x, 'r1').firewall = ['-P FORWARD ACCEPT', '-A FORWARD -p udp -j DROP']; node(x, 'h2').services = [{ proto: 'tcp', port: 22 }]; } });
  const g2 = G.check(NetSim.build(t2), { type: 'tcp', de: 'h1', vers: 'h2', port: 22, attendu: false });
  assert.equal(g2.diagnostic.noeud, 'r1');
  assert.equal(g2.diagnostic.champ, 'politique');
});

test('objectifs : route directe (via: null), préfixe, nombre de routes, forme des règles', () => {
  const t = deuxReseaux({ mutate: (x) => { node(x, 'h1').interfaces[0].addresses = ['10.0.1.10/25']; } });
  const net = NetSim.build(t);
  assert.equal(G.check(net, { type: 'route', noeud: 'h1', destination: '10.0.1.20', via: null }).ok, true);
  assert.equal(G.check(net, { type: 'route', noeud: 'h1', destination: '10.0.1.200', via: null }).ok, false);
  assert.equal(G.check(net, { type: 'route', noeud: 'h1', destination: '10.0.1.20', prefixe: 25 }).ok, true);
  assert.equal(G.check(net, { type: 'route', noeud: 'h1', destination: '10.0.1.20', prefixe: 24 }).ok, false);
  const t2 = deuxReseaux({ mutate: (x) => { node(x, 'h1').routes = ['default via 10.0.1.1', '10.0.2.0/25 via 10.0.1.1', '10.0.2.128/25 via 10.0.1.1']; } });
  const c = G.check(NetSim.build(t2), { type: 'route_compte', noeud: 'h1', max: 2 });
  assert.equal(c.ok, false);
  assert.equal(c.diagnostic.code, 'OBJ_ROUTES_EN_TROP');
  assert.ok(hintsAreClean(c.diagnostic));
  assert.equal(G.check(NetSim.build(t2), { type: 'route_compte', noeud: 'h1', max: 3 }).ok, true);
  const t3 = deuxReseaux({ mutate: (x) => { node(x, 'r1').firewall = ['-P FORWARD DROP', '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT']; } });
  const n3 = NetSim.build(t3);
  assert.equal(G.check(n3, { type: 'regle', noeud: 'r1', chaine: 'FORWARD', motif: '--ctstate|--state' }).ok, true);
  const no = G.check(n3, { type: 'regle', noeud: 'r1', motif: 'conntrack|state', present: false });
  assert.equal(no.ok, false);
  assert.equal(no.diagnostic.code, 'OBJ_FORME_REGLE');
  assert.equal(no.diagnostic.champ, 'firewall ligne 2');
});

test('labo 09-10 n°8 : une zone avec un CNAME à côté d\'autres données n\'est pas chargée (SERVFAIL)', () => {
  const zone = ['$ORIGIN lab.test.', '$TTL 300', '@ IN SOA ns admin 1 3600 600 86400 300', '@ IN NS ns', 'ns IN A 10.0.2.10', '@ IN CNAME www', 'www IN A 10.0.2.10'].join('\n');
  const t = deuxReseaux({ mutate: (x) => { node(x, 'h2').services = [{ type: 'dns', zones: [zone] }]; } });
  const net = NetSim.build(t);
  const r = net.dig('h1', 'www.lab.test', 'A', { server: '10.0.2.10' });
  assert.equal(r.statut, 'SERVFAIL');
  const g = G.check(net, { type: 'dns', de: 'h1', nom: 'www.lab.test', serveur: '10.0.2.10', attendu: '10.0.2.10' });
  assert.equal(g.ok, false);
  assert.equal(g.diagnostic.noeud, 'h2');
});

test('labo 10 : un NS dans la zone sans adresse est signalé au lint (avertissement, comme named-checkzone)', () => {
  const zone = ['$ORIGIN lab.test.', '$TTL 300', '@ IN SOA ns admin 1 3600 600 86400 300', '@ IN NS ns', 'ns IN A 10.0.2.10', 'dev IN NS ns.dev.lab.test', 'www IN A 10.0.2.10'].join('\n');
  const t = deuxReseaux({ mutate: (x) => { node(x, 'h2').services = [{ type: 'dns', zones: [zone] }]; } });
  const l = NetSim.lint(t).filter((d) => d.code === 'CONFIG_DNS');
  assert.equal(l.length, 1);
  assert.equal(l[0].gravite, 'avertissement');
  assert.match(l[0].constat, /ns\.dev\.lab\.test\.lab\.test\./);
});

function vpcNat(ip) {
  return {
    vpcs: [{ id: 'vpc-1', cidr: '10.0.0.0/16' }], igws: [{ id: 'igw-1', vpc: 'vpc-1' }],
    subnets: [{ id: 'sn-pub', vpc: 'vpc-1', cidr: '10.0.1.0/24', routeTable: 'rt-pub' }, { id: 'sn-priv', vpc: 'vpc-1', cidr: '10.0.2.0/24', routeTable: 'rt-priv' }],
    routeTables: [{ id: 'rt-pub', routes: [{ destination: '0.0.0.0/0', target: 'igw-1' }] }, { id: 'rt-priv', routes: [{ destination: '0.0.0.0/0', target: 'nat-1' }] }],
    securityGroups: [{ id: 'sg', inbound: [], outbound: [{ proto: 'all', ports: '', destination: '0.0.0.0/0' }] }],
    instances: [{ id: 'app', subnet: 'sn-priv', ip: '10.0.2.10', securityGroups: ['sg'] }],
    natGateways: [{ id: 'nat-1', subnet: 'sn-pub', ip, publicIp: '54.0.0.99' }],
  };
}

test('labo 13 : l\'adresse d\'une passerelle NAT suit les règles d\'une instance', () => {
  assert.equal(NetSim.cloud.evaluate(vpcNat('10.0.1.5'), { from: 'app', to: 'internet', proto: 'tcp', port: 443 }).ok, true);
  for (const [ip, code] of [['10.0.2.5', 'CONFIG_CLOUD'], ['10.0.1.2', 'CLOUD_ADRESSE_RESERVEE'], ['10.0.1.255', 'CLOUD_ADRESSE_RESERVEE']]) {
    const r = NetSim.cloud.evaluate(vpcNat(ip), { from: 'app', to: 'internet', proto: 'tcp', port: 443 });
    assert.equal(r.diagnostic.code, code, ip);
    assert.equal(r.diagnostic.noeud, 'nat-1', ip);
    assert.ok(NetSim.cloud.lint(vpcNat(ip)).some((d) => d.code === code && d.noeud === 'nat-1'), ip);
  }
});

test('labo 13 : « devrait être bloqué » en cloud désigne l\'ACL définie qui laisse passer', () => {
  const m = vpcNat('10.0.1.5');
  m.instances.push({ id: 'web', subnet: 'sn-pub', ip: '10.0.1.10', publicIp: '54.0.0.10', securityGroups: ['sg'] });
  m.subnets[0].nacl = 'acl-pub';
  m.nacls = [{ id: 'acl-pub', inbound: [{ rule: 100, proto: 'all', ports: '', cidr: '0.0.0.0/0', action: 'allow' }], outbound: [{ rule: 100, proto: 'all', ports: '', cidr: '0.0.0.0/0', action: 'allow' }] }];
  const g = G.check(null, { type: 'cloud', modele: m, flux: { from: 'web', to: 'internet', proto: 'tcp', port: 25 }, attendu: false });
  assert.equal(g.diagnostic.code, 'OBJ_DEVRAIT_ETRE_BLOQUE');
  assert.equal(g.diagnostic.noeud, 'sn-pub');
  assert.equal(g.diagnostic.champ, 'règle 100 (allow)');
  delete m.subnets[0].nacl;
  const g2 = G.check(null, { type: 'cloud', modele: clone(m), flux: { from: 'web', to: 'internet', proto: 'tcp', port: 25 }, attendu: false });
  assert.equal(g2.diagnostic.noeud, 'web');
});

test('manque 10 (modules 09-10) : deux questions trace-champ sur la même opération lisent le même port source', () => {
  const { core } = require('../../theme/sim/ui.js');
  const t = deuxReseaux({ mutate: (x) => { x.nodes[2].services = [{ type: 'http', port: 80 }]; } });
  const op = { op: 'tcp', de: 'h1', vers: 'h2', port: 80 };
  const q = (id) => ({ id, libelle: id, question: 'trace-champ', entree: { operation: op, lien: 'l2', sens: 'aller', couche: 'TCP', champ: 'sport' } });
  const seul = core.evaluer('m', { type: 'calcul', topologie: t, champs: [q('a')] }, { reponses: { a: '32768' } });
  assert.equal(seul.champs.a.ok, true, 'le premier port éphémère du moteur vaut 32768');
  const v = core.evaluer('m', { type: 'calcul', topologie: t, champs: [q('a'), q('b')] }, { reponses: { a: '32768', b: '32768' } });
  assert.equal(v.champs.a.ok, true);
  assert.equal(v.champs.b.ok, true, 'la seconde question ne doit pas voir 32769');
});
