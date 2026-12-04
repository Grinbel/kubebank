'use strict';
/* Netfilter : analyse des règles (syntaxe d'iptables), ordre des chaînes, premier
 * appariement, politiques, suivi de connexion, REJECT, SNAT, MASQUERADE, DNAT. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, build, hintsAreClean } = require('./helpers.js');

const nf = NetSim.netfilter;

test('analyse : format iptables-save, commandes, objet', () => {
  const rs = nf.parse([
    '*filter',
    ':INPUT DROP [0:0]',
    ':FORWARD ACCEPT [0:0]',
    ':OUTPUT ACCEPT [0:0]',
    ':WEB - [0:0]',
    '-A INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
    '-A INPUT -p tcp -m multiport --dports 80,443 -j WEB',
    '-A WEB -s 10.0.0.0/8 -j ACCEPT',
    'COMMIT',
    '*nat',
    ':PREROUTING ACCEPT [0:0]',
    ':POSTROUTING ACCEPT [0:0]',
    '-A POSTROUTING -o eth1 -j MASQUERADE',
    'COMMIT',
  ].join('\n'));
  assert.deepEqual(rs.errors, []);
  assert.equal(rs.tables.filter.chains.INPUT.policy, 'DROP');
  assert.equal(rs.tables.filter.chains.INPUT.rules.length, 2);
  assert.equal(rs.tables.filter.chains.WEB.builtin, false);
  assert.equal(rs.tables.nat.chains.POSTROUTING.rules[0].target.name, 'MASQUERADE');
  const cmds = nf.parse(['iptables -P INPUT DROP', 'iptables -A INPUT -p tcp --dport 22 -j ACCEPT', 'iptables -I INPUT 1 -i lo -j ACCEPT']);
  assert.deepEqual(cmds.tables.filter.chains.INPUT.rules.map((r) => r.target.name), ['ACCEPT', 'ACCEPT']);
  assert.equal(cmds.tables.filter.chains.INPUT.rules[0].matches.in.name, 'lo');
  const obj = nf.parse({ filter: { FORWARD: { policy: 'DROP', rules: ['-p icmp -j ACCEPT'] } } });
  assert.equal(obj.tables.filter.chains.FORWARD.policy, 'DROP');
  assert.equal(obj.tables.filter.chains.FORWARD.rules[0].matches.proto.value, 'icmp');
  const back = nf.toIptablesSave(rs);
  assert.match(back, /:INPUT DROP/);
  assert.match(back, /-A POSTROUTING -o eth1 -j MASQUERADE/);
});

test('analyse : erreurs localisées comme iptables', () => {
  const codes = (lines) => nf.parse(lines).errors.map((e) => e.code);
  const bad = [
    ['-t nat -A PREROUTING -j DROP'],
    ['-A INPUT -p tcp -j REJECT --reject-with icmp-bidon'],
    ['-A OUTPUT -i eth0 -j ACCEPT'],
    ['-A INPUT --dport 22 -j ACCEPT'],
    ['-t nat -A POSTROUTING -j DNAT --to-destination 10.0.0.1'],
    ['-A INPUT -j NULLEPART'],
    ['-t nat -P PREROUTING DROP'],
    ['-t nat -A PREROUTING -p tcp -j DNAT'],
  ];
  for (const b of bad) {
    const c = codes(b);
    assert.ok(c.length >= 1, b[0]);
    const e = nf.parse(b).errors[0];
    assert.equal(e.ligne, 1, b[0]);
  }
});

/* client — fw — serveur, le pare-feu porte les règles. */
function triangle(fw, more) {
  const t = {
    nodes: [
      { id: 'client', interfaces: [{ name: 'eth0', addresses: ['192.168.1.10/24'] }], routes: [{ to: 'default', via: '192.168.1.1' }] },
      { id: 'fw', type: 'firewall', interfaces: [{ name: 'eth0', addresses: ['192.168.1.1/24'] }, { name: 'eth1', addresses: ['203.0.113.1/24'] }], firewall: fw },
      { id: 'srv', interfaces: [{ name: 'eth0', addresses: ['203.0.113.80/24'] }], routes: [{ to: 'default', via: '203.0.113.1' }],
        services: [{ name: 'web', proto: 'tcp', port: 80 }, { name: 'dns', proto: 'udp', port: 5353, type: 'echo' }] },
    ],
    links: [{ a: 'client:eth0', b: 'fw:eth0' }, { a: 'fw:eth1', b: 'srv:eth0' }],
  };
  if (more) more(t);
  return t;
}

test('pare-feu à états : politique DROP, ESTABLISHED,RELATED, premier appariement', () => {
  const fw = [
    '-P FORWARD DROP',
    '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
    '-A FORWARD -i eth0 -o eth1 -p tcp --dport 80 -m conntrack --ctstate NEW -j ACCEPT',
    '-A FORWARD -i eth0 -o eth1 -p tcp --dport 80 -j DROP',
  ];
  const net = build(triangle(fw));
  const r = net.tcp('client', 'srv', 80);
  assert.equal(r.ok, true);
  const ct = net.conntrack('fw');
  assert.equal(ct.length, 1);
  assert.equal(ct[0].proto, 'tcp');
  /* nc -z ferme aussitôt : FIN-ACK, FIN-ACK, ACK, et l'entrée passe en TIME_WAIT
   * (vérification adverse, D12, mesuré sur Linux 6.8 : « tcp 6 119 TIME_WAIT »). */
  assert.equal(ct[0].etat, 'TIME_WAIT');
  assert.ok(ct[0].expire_dans <= 120);
  /* Compteurs : la règle NEW n'a vu que le SYN, la règle ESTABLISHED le reste : SYN-ACK,
   * ACK, deux FIN-ACK et le dernier ACK (réel : [5:268]). */
  const c = net.counters('fw')['filter/FORWARD'];
  assert.equal(c.regles[1], 1);
  assert.equal(c.regles[0], 5);
  /* Une connexion gardée ouverte reste ESTABLISHED. */
  const net2 = build(triangle(fw));
  assert.equal(net2.tcp('client', 'srv', 80, { garder: true }).ok, true);
  assert.equal(net2.conntrack('fw')[0].etat, 'ESTABLISHED');
  /* Le serveur ne peut pas ouvrir de connexion vers le client : politique DROP. */
  const back = net.tcp('srv', 'client', 22);
  assert.equal(back.errno, 'ETIMEDOUT');
  assert.equal(back.diagnostic.code, 'PARE_FEU_POLITIQUE');
  assert.equal(back.diagnostic.chaine, 'FORWARD');
  assert.ok(hintsAreClean(back.diagnostic));
});

test('INVALID : un SYN-ACK sans connexion est jeté ; un ACK isolé est NEW (ramassage en mode loose)', () => {
  /* nf_conntrack_proto_tcp.c : depuis l'état NONE, un SYN-ACK mène à sIV (paquet INVALID,
   * aucune entrée créée) ; un ACK seul mène à sES avec nf_conntrack_tcp_loose = 1, mais le
   * premier paquet d'une entrée non confirmée est vu NEW par -m conntrack. */
  const fw = ['-A FORWARD -m conntrack --ctstate INVALID -j DROP', '-A FORWARD -p tcp ! --syn -m conntrack --ctstate NEW -j DROP'];
  const t = triangle(fw);
  let r = build(t).send('srv', { dst: 'client', proto: 'tcp', flags: 'SA', sport: 80, dport: 40000 });
  assert.deepEqual(r.recus, []);
  assert.equal(r.diagnostic.code, 'CONNTRACK_INVALIDE');
  assert.equal(r.diagnostic.noeud, 'fw');
  assert.equal(r.diagnostic.chaine, 'FORWARD');
  assert.ok(hintsAreClean(r.diagnostic));
  r = build(t).send('srv', { dst: 'client', proto: 'tcp', flags: 'A', sport: 80, dport: 40000 });
  assert.deepEqual(r.recus, []);
  assert.equal(r.diagnostic.noeud, 'fw');
  assert.equal(r.diagnostic.chaine, 'FORWARD');
  assert.equal(r.diagnostic.champ, 'règle 2');
  /* Sans la seconde règle, l'ACK passe et le client, qui n'a pas de connexion, répond RST. */
  r = build(triangle([fw[0]])).send('srv', { dst: 'client', proto: 'tcp', flags: 'A', sport: 80, dport: 40000 });
  assert.deepEqual(r.recus.map((x) => x.resume), ['TCP RST']);
  /* Une vraie connexion ne rencontre ni l'une ni l'autre règle. */
  assert.equal(build(t).tcp('client', 'srv', 80).ok, true);
});

test('REJECT dans FORWARD : l\'erreur ICMP part du pare-feu', () => {
  const net = build(triangle(['-A FORWARD -p udp -j REJECT --reject-with icmp-port-unreachable']));
  const r = net.udp('client', 'srv', 5353);
  assert.equal(r.etat, 'refuse');
  assert.equal(r.icmp.depuis, '192.168.1.1');
  assert.equal(r.diagnostic.code, 'PARE_FEU_REJECT');
  assert.equal(r.diagnostic.noeud, 'fw');
});

test('MASQUERADE : le serveur voit l\'adresse publique, le retour est dé-traduit', () => {
  const net = build(triangle(['-t nat -A POSTROUTING -o eth1 -j MASQUERADE']));
  const r = net.tcp('client', 'srv', 80);
  assert.equal(r.ok, true);
  assert.equal(r.source_vue, '203.0.113.1');
  const ct = net.conntrack('fw')[0];
  assert.equal(ct.snat, true);
  assert.match(ct.retour, /^203\.0\.113\.80:80 > 203\.0\.113\.1:/);
  const p = net.ping('client', 'srv');
  assert.equal(p.ok, true);
  assert.equal(p.reponses[0].depuis, '203.0.113.80');
  /* La table nat ne voit que le premier paquet de chaque connexion. */
  const c = net.counters('fw')['nat/POSTROUTING'];
  assert.equal(c.regles[0], 2);
});

test('SNAT vers une adresse fixe, DNAT avec changement de port', () => {
  const t = triangle([
    '-t nat -A POSTROUTING -o eth1 -j SNAT --to-source 203.0.113.9',
    '-t nat -A PREROUTING -i eth1 -p tcp --dport 8080 -j DNAT --to-destination 192.168.1.10:80',
  ], (t) => {
    t.nodes[1].interfaces[1].addresses.push('203.0.113.9/24');
    t.nodes[0].services = [{ name: 'interne', proto: 'tcp', port: 80 }];
  });
  const net = build(t);
  assert.equal(net.tcp('client', 'srv', 80).source_vue, '203.0.113.9');
  const r = net.tcp('srv', '203.0.113.1', 8080);
  assert.equal(r.ok, true);
  assert.equal(r.serveur.noeud, 'client');
  assert.equal(r.serveur.local, '192.168.1.10:80');
  assert.equal(r.source_vue, '203.0.113.80');
});

test('DNAT en épingle : sans SNAT, réponse directe et RST ; avec SNAT, ça marche', () => {
  const lanSrv = (fw) => ({
    nodes: [
      { id: 'pc', interfaces: [{ name: 'eth0', addresses: ['192.168.1.20/24'] }], routes: [{ to: 'default', via: '192.168.1.1' }] },
      { id: 'web', interfaces: [{ name: 'eth0', addresses: ['192.168.1.80/24'] }], routes: [{ to: 'default', via: '192.168.1.1' }], services: [{ port: 80 }] },
      { id: 'sw', type: 'switch', ports: [{ name: 'p1' }, { name: 'p2' }, { name: 'p3' }] },
      { id: 'fw', type: 'firewall', interfaces: [{ name: 'eth0', addresses: ['192.168.1.1/24'] }, { name: 'eth1', addresses: ['203.0.113.1/24'] }], firewall: fw },
    ],
    links: [{ a: 'pc:eth0', b: 'sw:p1' }, { a: 'web:eth0', b: 'sw:p2' }, { a: 'fw:eth0', b: 'sw:p3' }],
  });
  const dnat = '-t nat -A PREROUTING -d 203.0.113.1 -p tcp --dport 80 -j DNAT --to-destination 192.168.1.80';
  let r = build(lanSrv([dnat])).tcp('pc', '203.0.113.1', 80);
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'TCP_REPONSE_INATTENDUE');
  assert.equal(r.diagnostic.noeud, 'pc');
  r = build(lanSrv([dnat, '-t nat -A POSTROUTING -s 192.168.1.0/24 -d 192.168.1.80 -p tcp --dport 80 -j MASQUERADE'])).tcp('pc', '203.0.113.1', 80);
  assert.equal(r.ok, true);
  assert.equal(r.source_vue, '192.168.1.1');
});

test('DNAT vers 127.0.0.1 depuis l\'extérieur : destination martienne', () => {
  const t = triangle(['-t nat -A PREROUTING -i eth0 -p tcp --dport 80 -j DNAT --to-destination 127.0.0.1:8080'],
    (t) => { t.nodes[1].services = [{ port: 8080, bind: '127.0.0.1' }]; });
  const r = build(t).tcp('client', '192.168.1.1', 80);
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'NAT_BOUCLAGE_MARTIEN');
});

test('REDIRECT local et OUTPUT DNAT', () => {
  const t = triangle(['-t nat -A PREROUTING -i eth0 -p tcp --dport 80 -j REDIRECT --to-ports 3128'],
    (t) => { t.nodes[1].services = [{ name: 'proxy', port: 3128 }]; });
  const r = build(t).tcp('client', 'srv', 80);
  assert.equal(r.ok, true);
  assert.equal(r.serveur.noeud, 'fw');
  assert.equal(r.serveur.local, '192.168.1.1:3128');
  /* OUTPUT DNAT sur le client : la destination est réécrite avant la sortie, le paquet
   * est re-routé (ip_route_me_harder) et la réponse est dé-traduite pour la socket. */
  const t2 = triangle([]);
  t2.nodes[0].firewall = ['-t nat -A OUTPUT -p tcp -d 198.51.100.7 --dport 8080 -j DNAT --to-destination 203.0.113.80:80'];
  const r2 = build(t2).tcp('client', '198.51.100.7', 8080);
  assert.equal(r2.ok, true);
  assert.equal(r2.serveur.noeud, 'srv');
  assert.equal(r2.serveur.local, '203.0.113.80:80');
  assert.equal(r2.source_vue, '192.168.1.10');
});

test('ordre des crochets : PREROUTING nat avant le routage, FORWARD voit l\'adresse traduite', () => {
  const t = triangle([
    '-P FORWARD DROP',
    '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
    '-A FORWARD -d 192.168.1.10 -p tcp --dport 80 -j ACCEPT',
    '-t nat -A PREROUTING -i eth1 -p tcp --dport 80 -j DNAT --to-destination 192.168.1.10',
  ], (t) => { t.nodes[0].services = [{ port: 80 }]; });
  const r = build(t).tcp('srv', '203.0.113.1', 80);
  assert.equal(r.ok, true);
  const order = r.evenements.filter((e) => e.noeud === 'fw' && ['nat-regle', 'transmission', 'nf'].includes(e.type)).map((e) => e.type);
  assert.deepEqual(order.slice(0, 3), ['nat-regle', 'transmission', 'nf']);
});

test('chaîne utilisateur, RETURN et -g', () => {
  const regles = [
    '-N A', '-N B',
    '-A FORWARD -j A',
    '-A FORWARD -p tcp -j DROP',
    '-A A -p tcp --dport 80 -j RETURN',
    '-A A -p tcp -g B',
    '-A B -j ACCEPT',
  ];
  assert.deepEqual(nf.parse(regles).errors, []);
  const t = triangle(regles);
  t.nodes[2].services.push({ port: 22 });
  const net = build(t);
  /* 22 : A ne retourne pas, -g B saute dans B qui accepte (pas de retour dans FORWARD). */
  assert.equal(net.tcp('client', 'srv', 22).ok, true);
  /* 80 : RETURN ramène dans FORWARD après « -j A », où la règle suivante jette. */
  const r = net.tcp('client', 'srv', 80);
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'PARE_FEU_DROP');
  assert.equal(r.diagnostic.chaine, 'FORWARD');
});

test('règles OUTPUT : ping muet sur DROP, ICMP puis EPERM sur REJECT, SYN réémis', () => {
  /* Relevé dans des namespaces (oracle s21, noyau 6.8, iputils 20240117) : nf_hook rend
   * EPERM à sendmsg ; ping ne l'affiche que si un ICMP l'accompagne ; tcp_connect ignore
   * l'erreur et réémet le SYN après 1 s ; UDP la remonte telle quelle. */
  const t = {
    nodes: [
      { id: 'sw', type: 'switch', ports: ['p1', 'p2', 'p3'] },
      { id: 'a', interfaces: [{ name: 'eth0', addresses: ['10.0.0.1/24'] }], firewall: [
        '-A OUTPUT -p icmp --icmp-type echo-request -d 10.0.0.2 -j DROP',
        '-A OUTPUT -p icmp --icmp-type echo-request -d 10.0.0.3 -j REJECT',
        '-A OUTPUT -p tcp --dport 81 -j DROP',
        '-A OUTPUT -p tcp --dport 82 -j REJECT',
        '-A OUTPUT -p udp --dport 9999 -j DROP',
      ] },
      { id: 'b', interfaces: [{ name: 'eth0', addresses: ['10.0.0.2/24'] }], services: [{ proto: 'tcp', port: 81 }, { proto: 'tcp', port: 82 }] },
      { id: 'c', interfaces: [{ name: 'eth0', addresses: ['10.0.0.3/24'] }] },
    ],
    links: [{ a: 'a:eth0', b: 'sw:p1' }, { a: 'b:eth0', b: 'sw:p2' }, { a: 'c:eth0', b: 'sw:p3' }],
  };
  const net = build(t);
  assert.deepEqual(NetSim.render.ping(net.ping('a', '10.0.0.2')).slice(1), ['', '--- 10.0.0.2 ping statistics ---', '1 packets transmitted, 0 received, 100% packet loss']);
  assert.deepEqual(NetSim.render.ping(net.ping('a', '10.0.0.3')).slice(1, 3), ['From 10.0.0.1 icmp_seq=1 Destination Port Unreachable', 'ping: sendmsg: Operation not permitted']);
  const d = net.tcp('a', '10.0.0.2', 81, { timeout: 2 });
  assert.equal(d.etat, 'delai');
  assert.equal(d.evenements.filter((e) => e.type === 'envoi' && e.couche === 4).length, 2);
  assert.equal(net.tcp('a', '10.0.0.2', 82).errno, 'ECONNREFUSED');
  assert.equal(net.udp('a', '10.0.0.2', 9999).errno, 'EPERM');
  assert.deepEqual(net.counters('a')['filter/OUTPUT'].regles, [1, 1, 2, 1, 1]);
});

test('TCPMSS : le MSS du SYN est réduit à la MTU de sortie moins 40', () => {
  const t = triangle(['-t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu'],
    (t) => { t.nodes[1].interfaces[1].mtu = 1400; t.nodes[2].interfaces[0].mtu = 1400; });
  const r = build(t).tcp('client', 'srv', 80);
  assert.equal(r.ok, true);
  assert.ok(r.evenements.some((e) => e.type === 'nf-mangle' && /1460 à 1360/.test(e.texte)));
});
