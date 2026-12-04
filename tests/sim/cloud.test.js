'use strict';
/* Cloud (modèle AWS VPC) : groupes de sécurité à état, ACL réseau sans état et ports
 * éphémères, tables de routage, passerelle Internet, passerelle NAT. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, hintsAreClean } = require('./helpers.js');

function vpc(over) {
  const m = {
    vpcs: [{ id: 'vpc-1', cidr: '10.0.0.0/16' }],
    igws: [{ id: 'igw-1', vpc: 'vpc-1' }],
    subnets: [
      { id: 'sn-pub', vpc: 'vpc-1', cidr: '10.0.1.0/24', routeTable: 'rt-pub', nacl: 'acl-pub' },
      { id: 'sn-priv', vpc: 'vpc-1', cidr: '10.0.2.0/24', routeTable: 'rt-priv', nacl: 'acl-priv' },
    ],
    routeTables: [
      { id: 'rt-pub', routes: [{ destination: '0.0.0.0/0', target: 'igw-1' }] },
      { id: 'rt-priv', routes: [{ destination: '0.0.0.0/0', target: 'nat-1' }] },
    ],
    nacls: [
      { id: 'acl-pub', inbound: [{ rule: 100, proto: '-1', cidr: '0.0.0.0/0', action: 'allow' }], outbound: [{ rule: 100, proto: '-1', cidr: '0.0.0.0/0', action: 'allow' }] },
      { id: 'acl-priv', inbound: [{ rule: 100, proto: '-1', cidr: '0.0.0.0/0', action: 'allow' }], outbound: [{ rule: 100, proto: '-1', cidr: '0.0.0.0/0', action: 'allow' }] },
    ],
    securityGroups: [
      { id: 'sg-web', inbound: [{ proto: 'tcp', ports: '443', source: '0.0.0.0/0' }] },
      { id: 'sg-db', inbound: [{ proto: 'tcp', ports: '5432', source: 'sg-web' }] },
    ],
    instances: [
      { id: 'web', subnet: 'sn-pub', ip: '10.0.1.10', publicIp: '54.0.0.10', securityGroups: ['sg-web'], services: [{ proto: 'tcp', port: 443 }] },
      { id: 'db', subnet: 'sn-priv', ip: '10.0.2.20', securityGroups: ['sg-db'], services: [{ proto: 'tcp', port: 5432 }] },
    ],
    natGateways: [{ id: 'nat-1', subnet: 'sn-pub', ip: '10.0.1.5', publicIp: '54.0.0.99' }],
  };
  if (over) over(m);
  return m;
}

test('Internet vers le serveur web, web vers la base par référence de groupe', () => {
  const m = vpc();
  let r = NetSim.cloud.evaluate(m, { from: 'internet', to: '54.0.0.10', proto: 'tcp', port: 443 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.etapes.map((e) => e.composant), ['igw', 'nacl', 'sg', 'nacl']);
  r = NetSim.cloud.evaluate(m, { from: 'web', to: 'db', proto: 'tcp', port: 5432 });
  assert.equal(r.ok, true);
  r = NetSim.cloud.evaluate(m, { from: 'internet', to: '54.0.0.10', proto: 'tcp', port: 22 });
  assert.equal(r.diagnostic.code, 'SG_ENTRANT');
  assert.equal(r.diagnostic.noeud, 'web');
  assert.ok(hintsAreClean(r.diagnostic));
});

test('ACL sans état : la réponse vers les ports éphémères doit être autorisée', () => {
  const m = vpc((m) => {
    m.nacls[1].outbound = [{ rule: 100, proto: 'tcp', ports: '5432', cidr: '10.0.0.0/16', action: 'allow' }];
  });
  let r = NetSim.cloud.evaluate(m, { from: 'web', to: 'db', proto: 'tcp', port: 5432 });
  assert.equal(r.ok, false);
  assert.equal(r.diagnostic.code, 'ACL_RETOUR');
  assert.equal(r.diagnostic.noeud, 'sn-priv');
  m.nacls[1].outbound.push({ rule: 110, proto: 'tcp', ports: '32768-60999', cidr: '10.0.0.0/16', action: 'allow' });
  assert.equal(NetSim.cloud.evaluate(m, { from: 'web', to: 'db', proto: 'tcp', port: 5432 }).ok, true);
  /* Plage partielle vers Internet : échecs intermittents selon le client. */
  const m2 = vpc((m) => { m.nacls[0].outbound = [{ rule: 100, proto: 'tcp', ports: '32768-65535', cidr: '0.0.0.0/0', action: 'allow' }]; });
  r = NetSim.cloud.evaluate(m2, { from: 'internet', to: '54.0.0.10', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'ACL_RETOUR');
  assert.match(r.diagnostic.constat, /partie des ports/);
});

test('ACL : la première règle par numéro décide', () => {
  const m = vpc((m) => {
    m.nacls[0].inbound = [
      { rule: 200, proto: 'tcp', ports: '443', cidr: '0.0.0.0/0', action: 'allow' },
      { rule: 100, proto: 'tcp', ports: '443', cidr: '203.0.113.0/24', action: 'deny' },
    ];
  });
  const r = NetSim.cloud.evaluate(m, { from: '203.0.113.7', to: '54.0.0.10', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'ACL_ENTRANTE');
  assert.equal(r.diagnostic.champ, 'règle 100 (deny)');
  assert.equal(NetSim.cloud.evaluate(m, { from: '198.51.100.7', to: '54.0.0.10', proto: 'tcp', port: 443 }).ok, true);
});

test('sortie Internet : passerelle NAT, adresse publique, routes', () => {
  let r = NetSim.cloud.evaluate(vpc(), { from: 'db', to: 'internet', proto: 'tcp', port: 443 });
  assert.equal(r.ok, true);
  assert.equal(r.source_vue, '54.0.0.99');
  r = NetSim.cloud.evaluate(vpc((m) => { m.instances[1].subnet = 'sn-pub'; m.instances[1].ip = '10.0.1.20'; }), { from: 'db', to: 'internet', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'IGW_SANS_IP_PUBLIQUE');
  r = NetSim.cloud.evaluate(vpc((m) => { m.natGateways[0].subnet = 'sn-priv'; m.natGateways[0].ip = '10.0.2.5'; }), { from: 'db', to: 'internet', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'NATGW_SANS_SORTIE');
  r = NetSim.cloud.evaluate(vpc((m) => { m.routeTables[1].routes = []; }), { from: 'db', to: 'internet', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'RT_PAS_DE_ROUTE');
  r = NetSim.cloud.evaluate(vpc((m) => { m.natGateways = []; }), { from: 'db', to: 'internet', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'RT_TROU_NOIR');
  r = NetSim.cloud.evaluate(vpc(), { from: 'internet', to: '54.0.0.99', proto: 'tcp', port: 22 });
  assert.equal(r.diagnostic.code, 'NATGW_ENTRANT');
});

test('retour asymétrique, service fermé, adresses réservées, lint', () => {
  let r = NetSim.cloud.evaluate(vpc((m) => { m.instances[0].subnet = 'sn-priv'; m.instances[0].ip = '10.0.2.10'; }), { from: 'internet', to: '54.0.0.10', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'RETOUR_ASYMETRIQUE');
  r = NetSim.cloud.evaluate(vpc((m) => { m.instances[0].services = []; }), { from: 'internet', to: '54.0.0.10', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'CLOUD_SERVICE_FERME');
  const bad = vpc((m) => { m.instances[0].ip = '10.0.1.3'; m.subnets.push({ id: 'sn-x', vpc: 'vpc-1', cidr: '10.1.0.0/24' }); });
  r = NetSim.cloud.evaluate(bad, { from: 'internet', to: '54.0.0.10', proto: 'tcp', port: 443 });
  assert.equal(r.diagnostic.code, 'CLOUD_ADRESSE_RESERVEE');
  const l = NetSim.cloud.lint(bad).map((d) => d.code + ':' + d.noeud);
  assert.deepEqual(l.sort(), ['CLOUD_ADRESSE_RESERVEE:web', 'CONFIG_CLOUD:sn-x']);
  assert.deepEqual(NetSim.cloud.ephemere.linux, [32768, 60999]);
});
