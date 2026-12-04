'use strict';
/* Vérification adverse, TLS : joker « *.exemple.fr » limité à une étiquette, joker trop large,
 * joker partiel, CN ignoré quand un SAN existe, SAN d'adresse IP, certificat expiré ou pas
 * encore valide. Attendus mesurés avec openssl s_server et curl 8.5.0 (OpenSSL 3.0.13) dans de
 * vrais namespaces (topologie T14 du banc .cache/sysbank/verif-moteur-netns.py, sondes T14-01 à
 * T14-11, toutes identiques au moteur) et règles de
 * hostmatch() de curl (lib/vtls/hostcheck.c : joker seulement en étiquette de tête entière,
 * au moins deux points dans le motif, jamais pour une adresse IP). Les messages attendus sont
 * ceux de curl 8.5 ; curl 8.15 (Fedora 43, VM work) écrit « target hostname '…' » et « target
 * ipv4 address '…' » (défaut D17 du rapport). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim } = require('./helpers.js');

const R = NetSim.render;
const CA = { id: 'ca', subject: 'CN=Labo CA', ca: true, notBefore: '2026-01-01T00:00:00Z', notAfter: '2036-01-01T00:00:00Z' };
const leaf = (id, extra) => Object.assign({ id: id, subject: 'CN=www.exemple.fr', issuer: 'ca', notBefore: '2025-01-01T00:00:00Z', notAfter: '2030-01-01T00:00:00Z' }, extra);
const CERTS = [
  CA,
  leaf('leafW', { san: ['DNS:*.exemple.fr'] }),
  leaf('leafCN', {}),
  leaf('leafExp', { san: ['DNS:www.exemple.fr'], notBefore: '2024-01-01T00:00:00Z', notAfter: '2025-01-01T00:00:00Z' }),
  leaf('leafFut', { san: ['DNS:www.exemple.fr'], notBefore: '2027-01-01T00:00:00Z', notAfter: '2028-01-01T00:00:00Z' }),
  leaf('leafTLD', { san: ['DNS:*.fr'] }),
  leaf('leafPart', { san: ['DNS:w*.exemple.fr'] }),
  leaf('leafAutre', { san: ['DNS:autre.fr'] }),
  leaf('leafIP', { san: ['IP:10.60.0.10'] }),
];
const PORTS = { leafW: 4431, leafCN: 4432, leafExp: 4433, leafFut: 4434, leafTLD: 4435, leafPart: 4436, leafAutre: 4437, leafIP: 4438 };

function T14() {
  return {
    date: '2026-12-04T00:00:00Z',
    pki: { certificates: CERTS },
    nodes: [
      { id: 'cli', interfaces: [{ name: 'eth0', addresses: ['10.60.0.20/24'] }], trust: ['ca'] },
      { id: 'srv', interfaces: [{ name: 'eth0', addresses: ['10.60.0.10/24'] }],
        services: Object.keys(PORTS).map((c) => ({ type: 'https', port: PORTS[c], tls: { cert: c }, body: 'ok' })) },
    ],
    links: [{ a: 'cli:eth0', b: 'srv:eth0' }],
  };
}

function curl(net, host, cert) {
  const url = 'https://' + host + ':' + PORTS[cert] + '/';
  const opts = /^\d/.test(host) ? {} : { resolve: { [host]: '10.60.0.10' } };
  const lines = R.curl(net.http('cli', url, opts));
  return /^HTTP\/1\.1 200/.test(lines[0]) ? 'OK' : lines[0];
}
const NOMATCH = (h) => 'curl: (60) SSL: no alternative certificate subject name matches target host name \'' + h + '\'';

test('adverse tls : joker *.exemple.fr — une seule étiquette, ni le domaine nu ni une adresse IP (réel T14)', () => {
  const net = NetSim.build(T14(), { date: '2026-12-04T00:00:00Z' });
  assert.equal(curl(net, 'www.exemple.fr', 'leafW'), 'OK');
  assert.equal(curl(net, 'a.b.exemple.fr', 'leafW'), NOMATCH('a.b.exemple.fr'));
  assert.equal(curl(net, 'exemple.fr', 'leafW'), NOMATCH('exemple.fr'));
  assert.equal(curl(net, '10.60.0.10', 'leafW'), NOMATCH('10.60.0.10'));
});

test('adverse tls : sans SAN curl compare le CN ; avec un SAN, le CN n\'est plus consulté', () => {
  const net = NetSim.build(T14(), { date: '2026-12-04T00:00:00Z' });
  assert.equal(curl(net, 'www.exemple.fr', 'leafCN'), 'OK');
  assert.equal(curl(net, 'www.exemple.fr', 'leafAutre'), NOMATCH('www.exemple.fr'));
});

test('adverse tls : joker trop large (*.fr) ou partiel (w*.exemple.fr) comparé littéralement', () => {
  const net = NetSim.build(T14(), { date: '2026-12-04T00:00:00Z' });
  assert.equal(curl(net, 'a.fr', 'leafTLD'), NOMATCH('a.fr'));
  assert.equal(curl(net, 'www.exemple.fr', 'leafPart'), NOMATCH('www.exemple.fr'));
});

test('adverse tls : SAN d\'adresse IP pour une URL en adresse IP', () => {
  const net = NetSim.build(T14(), { date: '2026-12-04T00:00:00Z' });
  assert.equal(curl(net, '10.60.0.10', 'leafIP'), 'OK');
});

test('adverse tls : certificat expiré et pas encore valide, à la date simulée (réel T14, erreurs X509 10 et 9)', () => {
  const net = NetSim.build(T14(), { date: '2026-12-04T00:00:00Z' });
  assert.equal(curl(net, 'www.exemple.fr', 'leafExp'), 'curl: (60) SSL certificate problem: certificate has expired');
  assert.equal(curl(net, 'www.exemple.fr', 'leafFut'), 'curl: (60) SSL certificate problem: certificate is not yet valid');
  const v = NetSim.tls.verify({ certificates: CERTS, leaf: 'leafExp', trust: ['ca'], host: 'www.exemple.fr', date: '2026-12-04T00:00:00Z' });
  assert.equal(v.ok, false);
  assert.equal(v.erreurs[0].openssl, 10);
  const w = NetSim.tls.verify({ certificates: CERTS, leaf: 'leafFut', trust: ['ca'], host: 'www.exemple.fr', date: '2026-12-04T00:00:00Z' });
  assert.equal(w.erreurs[0].openssl, 9);
});
