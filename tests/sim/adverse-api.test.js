'use strict';
/* Vérification adverse de theme/sim/ENGINE.md : chaque fonction documentée est appelée et
 * la forme de son résultat comparée à la documentation (sections 1 à 12). Un test rouge
 * signale un écart entre la documentation et le moteur. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux } = require('./helpers.js');

const has = (obj, keys, ctx) => { for (const k of keys) assert.ok(obj && k in obj, ctx + ' : champ « ' + k + ' » absent'); };

test('adverse api §1-2, §12 : version et points d\'entrée documentés', () => {
  // 1.1.0 depuis les corrections qui ont suivi ce rapport (1.0.0 au moment de la vérification).
  assert.equal(NetSim.version, '1.1.0');
  for (const k of ['build', 'Net', 'lint', 'goals', 'exercise', 'cloud', 'ip', 'netfilter', 'dns', 'tls', 'tunnels', 'render', 'diag', 'icmpLabel', 'topology']) assert.ok(NetSim[k], k);
  for (const k of ['parse4', 'isIPv4', 'toInt', 'format4', 'parseCidr', 'prefixToMask', 'maskToPrefix', 'wildcard', 'network', 'broadcast', 'hostRange', 'contains', 'containsNet', 'overlaps',
    'toBinary', 'fromBinary', 'classify', 'isPrivate', 'capacity', 'prefixForHosts', 'subnets', 'vlsm', 'checkVlsm', 'aggregate', 'summarize', 'parse6', 'format6', 'expand6', 'parseCidr6',
    'contains6', 'overlaps6', 'classify6', 'version']) assert.equal(typeof NetSim.ip[k], 'function', 'ip.' + k);
  for (const k of ['parse', 'toIptablesSave', 'ruleText']) assert.equal(typeof NetSim.netfilter[k], 'function', 'netfilter.' + k);
  for (const k of ['parseZone', 'authAnswer', 'name', 'isSubdomain', 'reverseName', 'rdataText', 'rrText', 'compileZone']) assert.equal(typeof NetSim.dns[k], 'function', 'dns.' + k);
  for (const k of ['ping', 'traceroute', 'route', 'nc', 'dig', 'getent', 'curl']) assert.equal(typeof NetSim.render[k], 'function', 'render.' + k);
  assert.deepEqual(NetSim.tunnels.surcout, { gre: 24, ipip: 20, wireguard_ipv4: 60, wireguard_ipv6: 80 });
  assert.deepEqual(NetSim.tunnels.mtuParDefaut, { gre: 1476, ipip: 1480, wireguard: 1420 });
  has(NetSim.tunnels.esp(100, { ivLen: 16, blockSize: 16, icvLen: 16 }), ['total', 'bourrage'], 'tunnels.esp');
  assert.deepEqual(Object.keys(NetSim.netfilter.tables).sort(), ['filter', 'mangle', 'nat', 'raw']);
  assert.ok(NetSim.netfilter.hookOrder.PREROUTING.indexOf('nat') > NetSim.netfilter.hookOrder.PREROUTING.indexOf('conntrack'));
  // 138 codes depuis la suite donnée au rapport : SOURCE_NON_LOCALE (D9),
  // DIFFUSION_SANS_OPTION (D4) et PORT_SOURCE_OCCUPE (D10) ont été ajoutés ; 140 depuis
  // les objectifs route_compte (OBJ_ROUTES_EN_TROP) et regle (OBJ_FORME_REGLE).
  assert.equal(Object.keys(NetSim.diag.catalogue).length, 140);
  assert.deepEqual(NetSim.cloud.ephemere, { linux: [32768, 60999], windows: [49152, 65535], internet: [1024, 65535], natgw: [1024, 65535] });
  assert.equal(NetSim.icmpLabel(3, 4, 1300), 'Frag needed and DF set (mtu = 1300)');
});

test('adverse api §4-5 : membres du réseau et champs des résultats d\'opération', () => {
  const net = NetSim.build(deuxReseaux(), { now: 0, date: '2026-06-01T00:00:00Z' });
  assert.ok(new NetSim.Net(deuxReseaux()).ping);
  for (const k of ['advance', 'reset', 'addressOf', 'routes', 'arpTable', 'macTable', 'conntrack', 'pmtuCache', 'counters', 'wgPeers', 'ping', 'traceroute', 'tcp', 'udp', 'send', 'routeGet',
    'dig', 'resolve', 'dnsCache', 'updateRecord', 'http', 'health']) assert.equal(typeof net[k], 'function', 'net.' + k);
  has(net, ['topology', 'now', 'date'], 'net');
  assert.equal(net.addressOf('r1:eth1'), '10.0.2.1');
  const p = net.ping('h1', 'h2');
  has(p, ['type', 'ok', 'diagnostic', 'evenements', 'diagnostics', 'duree_ms', 'de', 'vers', 'source', 'taille', 'envoyes', 'recus', 'reponses', 'demarrage'], 'ping');
  // errno n'existe que lorsque ping ne démarre pas (champ conditionnel, non signalé par la doc).
  const t0 = deuxReseaux(); t0.nodes[0].routes = [];
  const p0 = NetSim.build(t0).ping('h1', '10.0.2.10');
  assert.equal(p0.errno, 'ENETUNREACH');
  assert.equal(p0.demarrage, 'ping: connect: Network is unreachable');
  has(p.evenements[0], ['seq', 't', 'noeud', 'type', 'couche', 'sens', 'texte'], 'événement');
  has(net.traceroute('h1', 'h2'), ['proto', 'sauts', 'atteint'], 'traceroute');
  // Champs toujours présents ; icmp, serveur, source_vue, envoi et reception dépendent de l'issue
  // ou des options (ENGINE.md §5.3 liste leur union).
  has(net.tcp('h1', 'h2', 81), ['port', 'etat', 'errno'], 'tcp');
  has(net.udp('h1', 'h2', 53), ['etat'], 'udp');
  has(net.routeGet('h1', '10.0.2.10'), ['noeud', 'destination', 'from', 'route_type', 'dev', 'via', 'src', 'pmtu', 'route', 'champ'], 'routeGet');
  has(net.send('h1', { dst: '10.0.2.10', proto: 'icmp' }), ['de', 'vers', 'recus', 'ok'], 'send');
  has(net.routes('h1'), ['routes', 'erreurs'], 'routes');
  has(net.routes('h1').routes[0], ['to', 'via', 'dev', 'metric', 'type', 'proto', 'src', 'champ', 'texte'], 'routes[0]');
  has(net.health('h1'), ['noeud', 'sondes', 'evenements'], 'health');
  assert.equal(net.advance(10), net.now);
});

test('adverse api §6-7, §10-11 : DNS, HTTP, TLS, objectifs, exercice, cloud', () => {
  const zone = '$ORIGIN exemple.fr.\n$TTL 3600\n@ IN SOA ns1 hm 1 7200 900 1209600 300\n@ IN NS ns1\nns1 IN A 10.0.0.53\nweb IN A 10.0.0.80\n';
  const net = NetSim.build({ nodes: [
    { id: 'cli', interfaces: [{ name: 'eth0', addresses: ['10.0.0.10/24'] }], dns: { nameservers: ['10.0.0.53'] } },
    { id: 'ns1', interfaces: [{ name: 'eth0', addresses: ['10.0.0.53/24'] }], services: [{ type: 'dns', zones: [zone] }] },
    { id: 'web', interfaces: [{ name: 'eth0', addresses: ['10.0.0.80/24'] }], services: [{ type: 'http', port: 80, body: 'ok' }] },
    { id: 'sw', type: 'switch', ports: ['p1', 'p2', 'p3'] },
  ], links: [{ a: 'cli:eth0', b: 'sw:p1' }, { a: 'ns1:eth0', b: 'sw:p2' }, { a: 'web:eth0', b: 'sw:p3' }] });
  has(net.dig('cli', 'web.exemple.fr', 'A'), ['question', 'serveur', 'statut', 'drapeaux', 'reponse', 'autorite', 'additionnel', 'etapes', 'id', 'taille', 'depuis'], 'dig');
  const r = net.resolve('cli', 'web.exemple.fr');
  has(r, ['nom', 'mode', 'adresses', 'canon', 'alias', 'source', 'nom_interroge', 'essais', 'serveur'], 'resolve');
  // statut n'existe qu'en cas d'échec (champ conditionnel, non signalé par la doc).
  assert.equal(net.resolve('cli', 'nope.exemple.fr').statut, 'NXDOMAIN');
  assert.equal(r.mode, 'ahostsv4', 'ENGINE.md §6.2 : mode par défaut');
  // amont n'existe qu'après un proxy L7, resolution qu'après une résolution de nom.
  has(net.http('cli', 'http://web.exemple.fr/'), ['url', 'statut', 'corps', 'chemin', 'tls', 'erreur', 'serveur', 'adresse', 'port'], 'http');
  const v = NetSim.tls.verify({ certificates: [{ id: 'ca', subject: 'CN=CA', ca: true, notBefore: '2020-01-01T00:00:00Z', notAfter: '2040-01-01T00:00:00Z' }], leaf: 'ca', trust: ['ca'], host: 'x', date: '2026-01-01T00:00:00Z' });
  has(v, ['ok', 'erreurs', 'chaine', 'ancre', 'nom'], 'tls.verify');
  const g = NetSim.goals.check(net, { id: 'g', type: 'ping', de: 'cli', vers: 'web' });
  has(g, ['id', 'type', 'ok', 'constat', 'diagnostic', 'resultat'], 'goals.check');
  has(NetSim.exercise.evaluate({ objectifs: [{ id: 'c', type: 'calcul', question: 'masque', entree: { adresse: '10.0.0.0/8' } }] }, { reponses: { c: '255.0.0.0' } }), ['ok', 'score', 'total', 'objectifs', 'lint'], 'exercise.evaluate');
  has(NetSim.cloud.evaluate({ vpcs: [], subnets: [], instances: [] }, { from: 'a', to: 'b', proto: 'tcp', port: 1 }), ['ok', 'etapes', 'diagnostic'], 'cloud.evaluate');
  has(NetSim.diag.make('PAS_DE_ROUTE', { noeud: 'x' }, 'c'), ['code', 'titre', 'categorie', 'couche', 'noeud', 'interface', 'champ', 'chaine', 'table', 'sens', 'etape', 'constat', 'indices'], 'diag.make');
});

test('adverse api A1 : net.arpTable(id).etat vaut REACHABLE, STALE ou FAILED (ENGINE.md §4)', () => {
  // Le moteur renvoie STALE pour une entrée apprise d'une requête ARP reçue, comme le noyau
  // (arp_process → neigh_event_ns) : c'est la documentation qui était incomplète. Suite
  // donnée : ENGINE.md §4 cite désormais les trois états, et ce test les admet tous les trois.
  const net = NetSim.build(deuxReseaux());
  net.ping('h1', 'h2');
  const etats = net.arpTable('r1').map((e) => e.etat);
  for (const e of etats) assert.ok(['REACHABLE', 'STALE', 'FAILED'].includes(e), e);
  assert.ok(etats.includes('STALE'), 'r1 a appris h1 de sa requête ARP : ' + etats.join(', '));
});

test('adverse api A2 : net.counters — regles[i] existe pour chaque règle de la chaîne (ENGINE.md §4)', () => {
  const t = deuxReseaux();
  t.nodes[1].firewall = ['-A FORWARD -p udp -j ACCEPT', '-A FORWARD -p tcp --dport 9 -j ACCEPT'];
  const net = NetSim.build(t);
  net.ping('h1', 'h2');
  assert.deepEqual(net.counters('r1')['filter/FORWARD'], { regles: [0, 0], politique: 2 });
});
