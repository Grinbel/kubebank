'use strict';
/* Vérification adverse, modèle AWS VPC : groupes de sécurité avec état, ACL réseau sans état
 * (ordre des règles, ports éphémères du client au retour), passerelle NAT, passerelle
 * Internet, adresses réservées. Source : guide utilisateur Amazon VPC (« Security groups »,
 * « Network ACLs », « Ephemeral ports », « NAT gateways », « Subnet CIDR blocks ») :
 * un groupe de sécurité laisse passer la réponse quelles que soient ses règles, une ACL
 * évalue la réponse comme un nouveau paquet, une passerelle NAT utilise les ports
 * 1024-65535, les quatre premières adresses et la dernière d'un sous-réseau sont réservées. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim } = require('./helpers.js');

function modele(modif) {
  const m = {
    vpcs: [{ id: 'vpc-1', cidr: '10.0.0.0/16' }], igws: [{ id: 'igw-1', vpc: 'vpc-1' }],
    subnets: [{ id: 'sn-pub', vpc: 'vpc-1', cidr: '10.0.1.0/24', routeTable: 'rt-pub', nacl: 'acl-pub' },
      { id: 'sn-priv', vpc: 'vpc-1', cidr: '10.0.2.0/24', routeTable: 'rt-priv', nacl: 'acl-priv' }],
    routeTables: [{ id: 'rt-pub', routes: [{ destination: '0.0.0.0/0', target: 'igw-1' }] }, { id: 'rt-priv', routes: [{ destination: '0.0.0.0/0', target: 'nat-1' }] }],
    nacls: [
      { id: 'acl-pub',
        inbound: [{ rule: 100, proto: 'tcp', ports: '443', cidr: '0.0.0.0/0', action: 'allow' }, { rule: 110, proto: 'tcp', ports: '1024-65535', cidr: '0.0.0.0/0', action: 'allow' }],
        outbound: [{ rule: 100, proto: 'tcp', ports: '1024-65535', cidr: '0.0.0.0/0', action: 'allow' }, { rule: 110, proto: 'tcp', ports: '443', cidr: '0.0.0.0/0', action: 'allow' }] },
      { id: 'acl-priv', inbound: [{ rule: 100, proto: '-1', cidr: '0.0.0.0/0', action: 'allow' }], outbound: [{ rule: 100, proto: '-1', cidr: '0.0.0.0/0', action: 'allow' }] },
    ],
    securityGroups: [{ id: 'sg-web', inbound: [{ proto: 'tcp', ports: '443', source: '0.0.0.0/0' }], outbound: [] },
      { id: 'sg-app', inbound: [{ proto: 'tcp', ports: '8080', source: 'sg-web' }] }],
    instances: [
      { id: 'web', subnet: 'sn-pub', ip: '10.0.1.10', publicIp: '54.0.0.10', securityGroups: ['sg-web'], services: [{ proto: 'tcp', port: 443 }], os: 'linux' },
      { id: 'app', subnet: 'sn-priv', ip: '10.0.2.20', securityGroups: ['sg-app'], services: [{ proto: 'tcp', port: 8080 }], os: 'linux' },
      { id: 'web2', subnet: 'sn-pub', ip: '10.0.1.11', securityGroups: ['sg-app'], services: [{ proto: 'tcp', port: 8080 }], os: 'linux' },
    ],
    natGateways: [{ id: 'nat-1', subnet: 'sn-pub', ip: '10.0.1.5', publicIp: '54.0.0.99' }],
  };
  if (modif) modif(m);
  return m;
}
const ev = (m, flux) => NetSim.cloud.evaluate(m, Object.assign({ proto: 'tcp' }, flux));
const code = (r) => (r.diagnostic ? r.diagnostic.code : null);

test('adverse cloud : groupe de sécurité avec état — la réponse passe même sans règle sortante', () => {
  assert.equal(ev(modele(), { from: 'internet', to: '54.0.0.10', port: 443 }).ok, true);
  assert.equal(code(ev(modele(), { from: 'web', to: 'app', port: 8080 })), 'SG_SORTANT', 'outbound: [] ne laisse rien sortir');
  assert.equal(ev(modele((m) => { m.securityGroups[0].outbound = undefined; }), { from: 'web', to: 'app', port: 8080 }).ok, true, 'source = groupe sg-web');
});

test('adverse cloud : ACL sans état — la réponse doit couvrir les ports éphémères du client, en entier', () => {
  const r1 = ev(modele((m) => { m.nacls[0].outbound = [{ rule: 100, proto: 'tcp', ports: '443', cidr: '0.0.0.0/0', action: 'allow' }]; }), { from: 'internet', to: '54.0.0.10', port: 443 });
  assert.equal(code(r1), 'ACL_RETOUR');
  const r2 = ev(modele((m) => { m.nacls[0].outbound = [{ rule: 100, proto: 'tcp', ports: '32768-60999', cidr: '0.0.0.0/0', action: 'allow' }]; }), { from: 'internet', to: '54.0.0.10', port: 443 });
  assert.equal(code(r2), 'ACL_RETOUR', 'un client Internet utilise 1024-65535 : couverture partielle');
  assert.match(r2.diagnostic.constat, /partie des ports/);
});

test('adverse cloud : ports éphémères selon le système du client (Linux 32768-60999, Windows 49152-65535)', () => {
  const sortie = (m) => { m.securityGroups[0].outbound = undefined; };
  const win = ev(modele((m) => { sortie(m); m.instances[0].os = 'windows'; m.nacls[0].inbound = [{ rule: 100, proto: 'tcp', ports: '32768-65535', cidr: '0.0.0.0/0', action: 'allow' }]; }), { from: 'web', to: '93.184.216.34', port: 443 });
  assert.equal(win.ok, true);
  const lin = ev(modele((m) => { sortie(m); m.nacls[0].inbound = [{ rule: 100, proto: 'tcp', ports: '49152-65535', cidr: '0.0.0.0/0', action: 'allow' }]; }), { from: 'web', to: '93.184.216.34', port: 443 });
  assert.equal(code(lin), 'ACL_RETOUR');
});

test('adverse cloud : ACL — la première règle par numéro croissant décide ; pas d\'ACL entre deux instances du même sous-réseau', () => {
  const deny = { rule: 90, proto: 'tcp', ports: '443', cidr: '203.0.113.0/24', action: 'deny' };
  assert.equal(code(ev(modele((m) => { m.nacls[0].inbound.push(deny); }), { from: '203.0.113.7', to: '54.0.0.10', port: 443 })), 'ACL_ENTRANTE');
  assert.equal(ev(modele((m) => { m.nacls[0].inbound.push(Object.assign({}, deny, { rule: 200 })); }), { from: '203.0.113.7', to: '54.0.0.10', port: 443 }).ok, true);
  assert.equal(ev(modele((m) => { m.nacls[0].inbound = []; m.nacls[0].outbound = []; m.securityGroups[0].outbound = undefined; }), { from: 'web', to: 'web2', port: 8080 }).ok, true);
});

test('adverse cloud : passerelle NAT (retour sur 1024-65535, aucune connexion entrante), IP publique obligatoire, adresses réservées', () => {
  assert.equal(ev(modele(), { from: 'app', to: '93.184.216.34', port: 443 }).ok, true);
  assert.equal(ev(modele(), { from: 'app', to: '93.184.216.34', port: 443 }).source_vue, '54.0.0.99');
  assert.equal(code(ev(modele((m) => { m.nacls[0].inbound = [{ rule: 100, proto: 'tcp', ports: '443', cidr: '0.0.0.0/0', action: 'allow' }]; }), { from: 'app', to: '93.184.216.34', port: 443 })), 'ACL_RETOUR');
  assert.equal(code(ev(modele(), { from: 'internet', to: '54.0.0.99', port: 22 })), 'NATGW_ENTRANT');
  assert.equal(code(ev(modele(), { from: 'internet', to: '10.0.1.10', port: 443 })), 'IGW_SANS_IP_PUBLIQUE');
  assert.equal(code(ev(modele((m) => { m.instances[0].ip = '10.0.1.3'; }), { from: 'internet', to: '54.0.0.10', port: 443 })), 'CLOUD_ADRESSE_RESERVEE');
  assert.equal(code(ev(modele((m) => { m.instances[0].ip = '10.0.1.255'; }), { from: 'internet', to: '54.0.0.10', port: 443 })), 'CLOUD_ADRESSE_RESERVEE');
});
