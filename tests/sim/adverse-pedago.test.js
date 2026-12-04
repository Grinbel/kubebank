'use strict';
/* Vérification adverse de la règle pédagogique (ENGINE.md §9) : un échec se localise
 * (nœud, code du catalogue), un indice ne donne jamais la valeur à écrire, un constat
 * d'objectif ou de calcul ne cite jamais la valeur attendue, et le diagnostic désigne la
 * vraie cause. Un test rouge signale un défaut (rapport .cache/sysbank/verif-moteur.md). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux } = require('./helpers.js');

const CAT = NetSim.diag.catalogue;
const IPV4 = /\b\d{1,3}(\.\d{1,3}){3}\b/;

/* Un indice peut nommer un emplacement (nœud, interface, « règle 2 », « routes[1] »),
 * jamais une valeur : on retire les emplacements du diagnostic avant de chercher un chiffre. */
function valeurDans(h, d) {
  let s = h;
  for (const k of ['noeud', 'interface', 'champ', 'chaine', 'table']) if (d && d[k]) s = s.split(String(d[k])).join('<' + k + '>');
  s = s.replace(/règle \d+( \([a-z]+\))?/g, 'règle N').replace(/\[\d+\]/g, '[N]').replace(/IPv[46]/g, 'IPvN');
  return IPV4.test(s) || /\/\d{1,2}\b/.test(s) || /\d/.test(s);
}

test('adverse pédago : les 140 gabarits d\'indices ne contiennent aucun chiffre', () => {
  // 138 codes depuis la suite donnée au rapport (trois codes ajoutés pour D4, D9 et D10),
  // puis OBJ_ROUTES_EN_TROP et OBJ_FORME_REGLE.
  assert.equal(Object.keys(CAT).length, 140);
  for (const [code, c] of Object.entries(CAT)) {
    assert.equal(c.indices.length, 3, code);
    for (const h of c.indices) assert.ok(!valeurDans(h), code + ' : ' + h);
  }
});

function scenarios() {
  const out = [];
  let t = deuxReseaux();
  let net = NetSim.build(t);
  out.push(['ARP sans réponse', net.ping('h1', '10.0.1.99')]);
  out.push(['pas de route', net.ping('h2', '192.168.9.9')]);
  out.push(['port fermé', net.tcp('h1', '10.0.2.10', 81)]);
  out.push(['TTL épuisé', net.ping('h1', '10.0.2.10', { ttl: 1 })]);
  t = deuxReseaux(); t.nodes[2].routes = []; net = NetSim.build(t);
  out.push(['pas de route retour', net.ping('h1', '10.0.2.10')]);
  t = deuxReseaux(); t.nodes[1].firewall = ['-A FORWARD -p icmp -j DROP', '-A FORWARD -p tcp --dport 22 -j REJECT', '-P FORWARD DROP']; net = NetSim.build(t);
  out.push(['règle DROP', net.ping('h1', '10.0.2.10')]);
  out.push(['règle REJECT', net.tcp('h1', '10.0.2.10', 22)]);
  out.push(['politique DROP', net.tcp('h1', '10.0.2.10', 80)]);
  t = deuxReseaux(); t.nodes[1].interfaces[1].mtu = 1300; net = NetSim.build(t);
  out.push(['DF et MTU', net.ping('h1', '10.0.2.10', { size: 1400, pmtudisc: 'do' })]);
  return out;
}

test('adverse pédago : chaque échec porte un code du catalogue, un nœud et trois indices sans valeur', () => {
  for (const [nom, r] of scenarios()) {
    assert.equal(r.ok, false, nom);
    const d = r.diagnostic;
    assert.ok(d && CAT[d.code], nom + ' : ' + (d && d.code));
    assert.ok(d.noeud, nom + ' : ' + d.code + ' sans nœud');
    assert.equal(d.indices.length, 3, nom);
    for (const h of d.indices) assert.ok(!valeurDans(h, d), nom + ' ' + d.code + ' : ' + h);
  }
});

test('adverse pédago : un calcul faux ne révèle pas la bonne valeur', () => {
  const Q = [
    ['reseau', { adresse: '192.168.1.77/26' }, '192.168.1.0', '192.168.1.64'],
    ['broadcast', { adresse: '192.168.1.77/26' }, '192.168.1.255', '192.168.1.127'],
    ['premiere', { adresse: '192.168.1.77/26' }, '192.168.1.1', '192.168.1.65'],
    ['derniere', { adresse: '192.168.1.77/26' }, '192.168.1.254', '192.168.1.126'],
    ['masque', { adresse: '192.168.1.77/26' }, '255.255.255.0', '255.255.255.192'],
    ['wildcard', { adresse: '192.168.1.77/26' }, '0.0.0.255', '0.0.0.63'],
    ['nb_hotes', { adresse: '192.168.1.77/26' }, '64', '62'],
    ['prefixe', { masque: '255.255.255.192' }, '24', '26'],
    ['ipv6', { adresse: '2001:0db8:0000:0000:0000:0000:0000:0001' }, '2001:db8:0::1', '2001:db8::1'],
  ];
  for (const [question, entree, faux, juste] of Q) {
    assert.equal(NetSim.goals.calc({ question, entree }, juste).ok, true, question + ' : la bonne réponse est acceptée');
    const r = NetSim.goals.calc({ question, entree }, faux);
    assert.equal(r.ok, false, question);
    const texte = [r.diagnostic.constat].concat(r.diagnostic.indices).join(' ');
    assert.ok(!texte.includes(juste), question + ' : ' + texte);
  }
});

test('adverse pédago : un constat d\'objectif ne cite pas la valeur attendue (source NAT, route, DNS, corps HTTP)', () => {
  const t = deuxReseaux();
  t.nodes[1].firewall = ['-t nat -A POSTROUTING -o eth1 -j MASQUERADE'];
  t.nodes[2].services = [{ port: 80 }, { type: 'http', port: 8080, body: 'ok' }];
  const net = NetSim.build(t);
  const g1 = NetSim.goals.check(net, { id: 'g1', type: 'source', de: 'h1', vers: 'h2', port: 80, source: '203.0.113.9' });
  assert.equal(g1.ok, false);
  assert.ok(!g1.constat.includes('203.0.113.9') && !g1.diagnostic.indices.join(' ').includes('203.0.113.9'), g1.constat);
  const g2 = NetSim.goals.check(net, { id: 'g2', type: 'route', noeud: 'h1', destination: '10.0.2.10', via: '10.0.1.254', dev: 'eth0' });
  assert.equal(g2.ok, false);
  assert.ok(!g2.constat.includes('10.0.1.254'), g2.constat);
  const g3 = NetSim.goals.check(net, { id: 'g3', type: 'http', de: 'h1', url: 'http://10.0.2.10:8080/', statut: 200, corps: 'bonjour' });
  assert.equal(g3.ok, false);
  assert.ok(!g3.constat.includes('bonjour'), g3.constat);
});

test('adverse pédago P1 : « devrait être bloqué » pour un ping se place sur la destination atteinte, pas sur la source', () => {
  // ENGINE.md §10.2 : OBJ_DEVRAIT_ETRE_BLOQUE « localisé sur le dernier nœud atteint ». Pour
  // un ping, le dernier événement « livraison » est la réponse revenue à h1 : le moteur
  // désigne la source (« ping de h1 vers h2 passe jusqu'à h1 »).
  const net = NetSim.build(deuxReseaux());
  const g = NetSim.goals.check(net, { id: 'p', type: 'ping', de: 'h1', vers: 'h2', attendu: false });
  assert.equal(g.ok, false);
  assert.equal(g.diagnostic.code, 'OBJ_DEVRAIT_ETRE_BLOQUE');
  assert.equal(g.diagnostic.noeud, 'h2', g.constat);
});

test('adverse pédago P2 : un nom inexistant qui a assez de points donne DNS_NXDOMAIN, pas DNS_RECHERCHE', () => {
  // glibc (res_nsearch) : « inexistant.exemple.fr » a 2 points ≥ ndots 1, il est essayé tel
  // quel d'abord ; les deux essais donnent NXDOMAIN parce que le nom n'existe pas. Le moteur
  // répond DNS_RECHERCHE, dont l'indice 3 dit « Le nom tapé compte moins de points que
  // ndots », ce qui est faux ici.
  const zone = '$ORIGIN exemple.fr.\n$TTL 3600\n@ IN SOA ns1 hm 1 7200 900 1209600 300\n@ IN NS ns1\nns1 IN A 10.0.0.53\nweb IN A 10.0.0.80\n';
  const net = NetSim.build({ nodes: [
    { id: 'cli', interfaces: [{ name: 'eth0', addresses: ['10.0.0.10/24'] }], dns: { nameservers: ['10.0.0.53'], search: ['exemple.fr'] } },
    { id: 'ns1', interfaces: [{ name: 'eth0', addresses: ['10.0.0.53/24'] }], services: [{ type: 'dns', zones: [zone] }] },
  ], links: [{ a: 'cli:eth0', b: 'ns1:eth0' }] });
  const r = net.resolve('cli', 'inexistant.exemple.fr');
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'DNS_NXDOMAIN', r.diagnostic.indices[2]);
});

test('adverse pédago P3 : l\'indice d\'une route refusée correspond au refus réel', () => {
  // « File exists », « Cannot find device », « Invalid prefsrc address » : l'indice 3 de
  // ROUTE_REFUSEE parle toujours de passerelle joignable et de bits d'hôte.
  const t = deuxReseaux();
  t.nodes[0].routes.push({ to: '10.0.1.0/24', dev: 'eth0' }, { to: '10.9.0.0/16', via: '10.0.1.1', dev: 'eth9' }, { to: '10.8.0.0/16', via: '10.0.1.1', src: '10.0.1.99' });
  const ds = NetSim.lint(t).filter((d) => d.code === 'ROUTE_REFUSEE');
  assert.equal(ds.length, 3);
  for (const d of ds) assert.ok(!/passerelle doit être joignable/.test(d.indices[2]), d.constat + ' → ' + d.indices[2]);
});

test('adverse pédago P4 : l\'indice d\'une règle de pare-feu ne dit pas « La règle règle 1 »', () => {
  const t = deuxReseaux();
  t.nodes[1].firewall = ['-A FORWARD -p icmp -j DROP'];
  const d = NetSim.build(t).ping('h1', 'h2').diagnostic;
  assert.equal(d.code, 'PARE_FEU_DROP');
  assert.ok(!/règle règle/.test(d.indices.join(' ')), d.indices[2]);
});
