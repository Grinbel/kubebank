'use strict';
/* Lint localisé, objectifs, évaluation d'exercice, paquets forgés, positions x/y. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, deuxReseaux, node, build } = require('./helpers.js');

test('lint : adresses, doublons, chevauchements, routes, MTU, règles, zones', () => {
  const t = deuxReseaux({
    mutate(t) {
      node(t, 'h1').interfaces.push({ name: 'eth1', addresses: ['10.0.1.0/25'] });
      node(t, 'h2').interfaces[0].addresses = ['10.0.2.255/24'];
      node(t, 'h2').interfaces[0].mtu = 9000;
      node(t, 'h2').routes.push({ to: '10.9.0.0/16', via: '10.7.7.7' });
      node(t, 'r1').ipForward = false;
      node(t, 'r1').firewall = ['-A FORWARD -j ACCEPT', '-A FORWARD -p tcp --dport 22 -j DROP', '-A INPUT --dport 80 -j ACCEPT'];
      node(t, 'r1').services = [{ type: 'dns', zones: ['$ORIGIN z.\n@ IN SOA ns h 1 1 1 1 1\n@ IN NS ns\nns IN A 10.0.1.1\nwww IN CNAME web\nwww IN A 10.0.1.5\nsub IN NS ns.sub\n'] }];
    },
  });
  const l = NetSim.lint(t);
  const codes = l.map((d) => d.code);
  for (const c of ['CONFIG_ADRESSE_RESEAU', 'CONFIG_SOUS_RESEAUX_CHEVAUCHANTS', 'CONFIG_ADRESSE_DIFFUSION', 'CONFIG_MTU_DIFFERENTE',
    'PASSERELLE_HORS_SOUS_RESEAU', 'CONFIG_ROUTEUR_SANS_FORWARD', 'CONFIG_REGLE_MASQUEE', 'CONFIG_REGLE', 'CONFIG_DNS', 'DNS_COLLE_MANQUANTE', 'CONFIG_INTERFACE_NON_RELIEE']) {
    assert.ok(codes.includes(c), c);
  }
  const masq = l.find((d) => d.code === 'CONFIG_REGLE_MASQUEE');
  assert.equal(masq.noeud, 'r1');
  assert.equal(masq.champ, 'règle 2');
  assert.ok(l.every((d) => d.gravite === 'erreur' || d.gravite === 'avertissement'));
  assert.deepEqual(NetSim.lint(deuxReseaux()).filter((d) => d.gravite === 'erreur'), []);
});

test('objectifs : joignable, bloqué, source vue, chemin, route', () => {
  const t = deuxReseaux({ mutate(t) { node(t, 'h2').services = [{ port: 80 }]; } });
  const net = build(t);
  assert.equal(NetSim.goals.check(net, { type: 'ping', de: 'h1', vers: 'h2' }).ok, true);
  const b = NetSim.goals.check(net, { type: 'tcp', de: 'h1', vers: 'h2', port: 80, attendu: false });
  assert.equal(b.ok, false);
  assert.equal(b.diagnostic.code, 'OBJ_DEVRAIT_ETRE_BLOQUE');
  assert.equal(b.diagnostic.noeud, 'h2');
  const s = NetSim.goals.check(net, { type: 'source', de: 'h1', vers: 'h2', port: 80, source: '10.0.2.1' });
  assert.equal(s.diagnostic.code, 'OBJ_SOURCE_INATTENDUE');
  assert.equal(NetSim.goals.check(net, { type: 'chemin', de: 'h1', vers: 'h2', passe_par: ['r1'] }).ok, true);
  assert.equal(NetSim.goals.check(net, { type: 'route', noeud: 'h1', destination: '10.0.2.10', via: '10.0.1.1' }).ok, true);
  assert.equal(NetSim.goals.check(net, { type: 'tcp', de: 'h1', vers: 'h2', port: 81, attendu: 'refuse' }).ok, true);
});

test('calculs : le diagnostic nomme le champ, jamais la valeur', () => {
  const ok = NetSim.goals.calc({ question: 'reseau', entree: { adresse: '192.168.10.77/26' } }, '192.168.10.64');
  assert.equal(ok.ok, true);
  const ko = NetSim.goals.calc({ question: 'broadcast', entree: { adresse: '192.168.10.77/26' } }, '192.168.10.255');
  assert.equal(ko.diagnostic.code, 'CALC_BROADCAST');
  assert.doesNotMatch(JSON.stringify(ko.diagnostic), /192\.168\.10\.127/);
  assert.equal(NetSim.goals.calc({ question: 'nb_hotes', entree: { adresse: '10.0.0.0/31' } }, '2').ok, true);
  assert.equal(NetSim.goals.calc({ question: 'premiere', entree: { adresse: '10.0.0.8/32' } }, '10.0.0.8').ok, true);
  assert.equal(NetSim.goals.calc({ question: 'masque', entree: { adresse: '10.0.0.0/20' } }, 'abc').diagnostic.code, 'CALC_SYNTAXE');
  assert.equal(NetSim.goals.calc({ question: 'ipv6', entree: { adresse: '2001:0db8:0000:0000:0000:0000:0000:0001' } }, '2001:db8::1').ok, true);
  assert.equal(NetSim.goals.calc({ question: 'chevauchement', entree: { a: '10.0.0.0/23', b: '10.0.1.0/24' } }, 'oui').ok, true);
});

test('évaluation d\'exercice : lint, objectifs dans l\'ordre, score, indices gradués', () => {
  const ex = {
    topologie: deuxReseaux({ mutate(t) { node(t, 'h2').routes = []; } }),
    objectifs: [
      { id: 'o1', type: 'ping', de: 'h1', vers: 'h2' },
      { id: 'o2', type: 'calcul', question: 'masque', entree: { adresse: '10.0.2.10/24' } },
      { id: 'o3', type: 'vlsm', base: '10.0.0.0/24', besoins: { A: 50, B: 20 } },
    ],
  };
  const bad = NetSim.exercise.evaluate(ex, { reponses: { o2: '255.255.255.0', o3: { A: '10.0.0.0/26', B: '10.0.0.64/28' } } });
  assert.equal(bad.ok, false);
  assert.equal(bad.score, 1);
  assert.equal(bad.objectifs[0].diagnostic.code, 'PAS_DE_ROUTE_RETOUR');
  assert.equal(bad.objectifs[0].diagnostic.indices.length, 3);
  assert.equal(bad.objectifs[2].diagnostic.code, 'VLSM_TROP_PETIT');
  const fixed = JSON.parse(JSON.stringify(ex.topologie));
  fixed.nodes.find((n) => n.id === 'h2').routes = [{ to: 'default', via: '10.0.2.1' }];
  const good = NetSim.exercise.evaluate(ex, { topologie: fixed, reponses: { o2: '255.255.255.0', o3: { A: '10.0.0.0/26', B: '10.0.0.64/27' } } });
  assert.equal(good.ok, true);
  assert.equal(good.score, 3);
});

test('paquet forgé : SYN-ACK sans connexion, INVALID jeté par le pare-feu', () => {
  const t = deuxReseaux();
  let r = build(t).send('h2', { dst: 'h1', proto: 'tcp', flags: 'SA', sport: 80, dport: 40000 });
  assert.deepEqual(r.recus.map((x) => x.resume), ['TCP RST']);
  node(t, 'r1').firewall = ['-A FORWARD -m conntrack --ctstate INVALID -j DROP'];
  r = build(t).send('h2', { dst: 'h1', proto: 'tcp', flags: 'SA', sport: 80, dport: 40000 });
  assert.deepEqual(r.recus, []);
  assert.equal(r.diagnostic.code, 'CONNTRACK_INVALIDE');
  assert.equal(r.diagnostic.noeud, 'r1');
  r = build(deuxReseaux()).send('h1', { dst: 'h2', proto: 'udp', dport: 9999, ttl: 1 });
  assert.deepEqual(r.recus.map((x) => x.resume), ['Time to live exceeded']);
});

test('topologie JSON : positions x/y conservées, valeurs par défaut', () => {
  const t = deuxReseaux({ mutate(t) { node(t, 'h1').x = 120; node(t, 'h1').y = 40; } });
  const norm = NetSim.topology.normalize(t).topology;
  const h1 = norm.nodes.find((n) => n.id === 'h1');
  assert.equal(h1.x, 120);
  assert.equal(h1.y, 40);
  assert.equal(typeof norm.nodes.find((n) => n.id === 'h2').x, 'number');
  assert.equal(h1.interfaces.find((i) => i.name === 'lo').addresses[0], '127.0.0.1/8');
  assert.equal(norm.nodes.find((n) => n.id === 'r1').ipForward, true);
  assert.equal(JSON.parse(JSON.stringify(norm)).nodes.length, 3);
});
