'use strict';
/* Couche application : HTTP, proxy inverse, répartiteurs L4/L7 avec sondes de santé,
 * TLS (SAN, chaîne, dates contre la date simulée, SNI, nom différent). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { NetSim, build, hintsAreClean } = require('./helpers.js');

const CERTS = [
  { id: 'root', subject: 'CN=Racine Labo', ca: true, notBefore: '2020-01-01T00:00:00Z', notAfter: '2040-01-01T00:00:00Z' },
  { id: 'inter', subject: 'CN=Intermediaire Labo', issuer: 'root', ca: true, notBefore: '2021-01-01T00:00:00Z', notAfter: '2031-01-01T00:00:00Z' },
  { id: 'www', subject: 'CN=www.example.com', issuer: 'inter', san: ['www.example.com', 'example.com'], notBefore: '2026-01-01T00:00:00Z', notAfter: '2026-12-31T00:00:00Z' },
  { id: 'joker', subject: 'CN=*.example.com', issuer: 'inter', san: ['*.example.com'], notBefore: '2026-01-01T00:00:00Z', notAfter: '2026-12-31T00:00:00Z' },
  { id: 'vieux', subject: 'CN=www.example.com', issuer: 'inter', san: ['www.example.com'], notBefore: '2024-01-01T00:00:00Z', notAfter: '2025-01-01T00:00:00Z' },
  { id: 'futur', subject: 'CN=www.example.com', issuer: 'inter', san: ['www.example.com'], notBefore: '2027-01-01T00:00:00Z', notAfter: '2028-01-01T00:00:00Z' },
  { id: 'auto', subject: 'CN=www.example.com', san: ['www.example.com'], notBefore: '2026-01-01T00:00:00Z', notAfter: '2027-01-01T00:00:00Z' },
  { id: 'cn-seul', subject: 'CN=www.example.com', issuer: 'inter', notBefore: '2026-01-01T00:00:00Z', notAfter: '2027-01-01T00:00:00Z' },
  { id: 'ip', subject: 'CN=serveur', issuer: 'inter', san: ['IP:10.0.2.10'], notBefore: '2026-01-01T00:00:00Z', notAfter: '2027-01-01T00:00:00Z' },
  { id: 'feuille-signe', subject: 'CN=sous', issuer: 'www', san: ['sous.example.com'], notBefore: '2026-01-01T00:00:00Z', notAfter: '2027-01-01T00:00:00Z' },
  { id: 'autre-racine', subject: 'CN=Autre', ca: true, notBefore: '2020-01-01T00:00:00Z', notAfter: '2040-01-01T00:00:00Z' },
  { id: 'chez-autre', subject: 'CN=www.example.com', issuer: 'autre-racine', san: ['www.example.com'], notBefore: '2026-01-01T00:00:00Z', notAfter: '2027-01-01T00:00:00Z' },
];

const verify = (leaf, chain, host, extra) => NetSim.tls.verify(Object.assign({ certificates: CERTS, leaf, chain, trust: ['root'], host, date: '2026-06-01T12:00:00Z' }, extra || {}));

test('vérification TLS : chaîne, dates, émetteurs, comme OpenSSL', () => {
  let v = verify('www', ['inter'], 'www.example.com');
  assert.equal(v.ok, true);
  assert.deepEqual(v.chaine, ['www', 'inter', 'root']);
  v = verify('www', [], 'www.example.com');
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl]), [['TLS_CHAINE_INCOMPLETE', 20]]);
  assert.equal(NetSim.tls.curlMessage(v.erreurs[0]), 'curl: (60) SSL certificate problem: unable to get local issuer certificate');
  v = verify('vieux', ['inter'], 'www.example.com');
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl]), [['TLS_EXPIRE', 10]]);
  v = verify('futur', ['inter'], 'www.example.com');
  assert.deepEqual(v.erreurs.map((e) => e.openssl), [9]);
  v = verify('auto', [], 'www.example.com');
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl]), [['TLS_AUTO_SIGNE', 18]]);
  v = verify('chez-autre', ['autre-racine'], 'www.example.com');
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl]), [['TLS_AC_INCONNUE', 19]]);
  v = verify('chez-autre', [], 'www.example.com');
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl]), [['TLS_AC_INCONNUE', 20]]);
  v = verify('feuille-signe', ['www', 'inter'], 'sous.example.com');
  /* X509_V_ERR_INVALID_CA vaut 79 depuis OpenSSL 3.0 (oracle s18). */
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl]), [['TLS_EMETTEUR_NON_AC', 79]]);
  /* Racine expirée à une autre date simulée. */
  v = verify('www', ['inter'], 'www.example.com', { date: '2031-06-01T00:00:00Z' });
  assert.ok(v.erreurs.some((e) => e.code === 'TLS_EXPIRE' && e.certificat === 'inter'));
});

test('ancre de confiance : openssl verify exige une racine auto-signée, curl accepte la chaîne partielle', () => {
  /* build_chain et check_trust (OpenSSL 3) : sans X509_V_FLAG_PARTIAL_CHAIN, un
   * intermédiaire du magasin n'ancre pas la chaîne (erreur 2 à sa profondeur, oracle s18) ;
   * dès qu'un certificat vient du magasin, ceux envoyés par le serveur ne servent plus. */
  let v = verify('www', [], 'www.example.com', { trust: ['inter'] });
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl, e.profondeur]), [['TLS_ANCRE_NON_RACINE', 2, 1]]);
  assert.equal(NetSim.tls.curlMessage(v.erreurs[0]), 'curl: (60) SSL certificate problem: unable to get issuer certificate');
  assert.equal(verify('www', ['inter', 'root'], 'www.example.com', { trust: ['inter'] }).erreurs[0].openssl, 2);
  v = verify('www', [], 'www.example.com', { trust: ['inter'], partialChain: true });
  assert.equal(v.ok, true);
  assert.deepEqual(v.chaine, ['www', 'inter']);
  /* Feuille épinglée : 20 sans chaîne partielle, acceptée avec. */
  v = verify('www', [], 'www.example.com', { trust: ['www'] });
  assert.deepEqual(v.erreurs.map((e) => [e.code, e.openssl, e.profondeur]), [['TLS_CHAINE_INCOMPLETE', 20, 0]]);
  assert.equal(verify('www', [], 'www.example.com', { trust: ['www'], partialChain: true }).ok, true);
});

test('noms : SAN, joker sur une seule étiquette, IP, CN seulement sans SAN', () => {
  assert.equal(verify('joker', ['inter'], 'api.example.com').ok, true);
  assert.equal(verify('joker', ['inter'], 'a.b.example.com').erreurs[0].code, 'TLS_NOM_DIFFERENT');
  assert.equal(verify('joker', ['inter'], 'example.com').erreurs[0].code, 'TLS_NOM_DIFFERENT');
  assert.equal(NetSim.tls.curlMessage(verify('www', ['inter'], 'mail.example.com').erreurs[0]), 'curl: (60) SSL: no alternative certificate subject name matches target host name \'mail.example.com\'');
  assert.equal(verify('ip', ['inter'], '10.0.2.10').ok, true);
  assert.equal(verify('www', ['inter'], '10.0.2.10').erreurs[0].code, 'TLS_NOM_DIFFERENT');
  assert.equal(verify('cn-seul', ['inter'], 'www.example.com').ok, true);
  assert.equal(NetSim.tls.nameMatches('*.com', 'example.com'), false);
});

function webLab(over) {
  const t = {
    pki: { certificates: CERTS },
    nodes: [
      { id: 'client', interfaces: [{ name: 'eth0', addresses: ['10.0.1.10/24'] }], routes: [{ to: 'default', via: '10.0.1.1' }], trust: ['root'] },
      { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.0.1.1/24'] }, { name: 'eth1', addresses: ['10.0.2.1/24'] }] },
      { id: 'sw', type: 'switch', ports: [{ name: 'up' }, { name: 'p1' }, { name: 'p2' }, { name: 'p3' }] },
      { id: 'web1', interfaces: [{ name: 'eth0', addresses: ['10.0.2.11/24'] }], routes: [{ to: 'default', via: '10.0.2.1' }],
        services: [{ type: 'http', port: 8080, routes: [{ path: '/', body: 'web1' }, { path: '/health', body: 'ok' }] }] },
      { id: 'web2', interfaces: [{ name: 'eth0', addresses: ['10.0.2.12/24'] }], routes: [{ to: 'default', via: '10.0.2.1' }],
        services: [{ type: 'http', port: 8080, routes: [{ path: '/', body: 'web2' }, { path: '/health', body: 'ok' }] }] },
      { id: 'lb', interfaces: [{ name: 'eth0', addresses: ['10.0.2.10/24'] }], routes: [{ to: 'default', via: '10.0.2.1' }],
        services: [
          { type: 'proxy', port: 80, backends: ['web1:8080', 'web2:8080'], healthCheck: { path: '/health' } },
          { type: 'proxy', port: 443, tls: { cert: 'www', chain: ['inter'], sni: { 'api.example.com': 'joker' } }, backends: ['web1:8080', 'web2:8080'], healthCheck: { path: '/health' } },
          { type: 'http', port: 8443, tls: { cert: 'vieux', chain: ['inter'] }, routes: [{ path: '/', body: 'vieux' }] },
        ] },
    ],
    links: [
      { a: 'client:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'sw:up' },
      { a: 'web1:eth0', b: 'sw:p1' }, { a: 'web2:eth0', b: 'sw:p2' }, { a: 'lb:eth0', b: 'sw:p3' },
    ],
  };
  if (over) over(t);
  return t;
}

test('HTTP : serveur direct, 404, tourniquet derrière le proxy, source vue par le serveur', () => {
  const net = build(webLab());
  let r = net.http('client', 'http://10.0.2.11:8080/');
  assert.equal(r.statut, 200);
  assert.equal(r.corps, 'web1');
  assert.deepEqual(NetSim.render.curl(r), ['HTTP/1.1 200 OK', '', 'web1']);
  r = net.http('client', 'http://10.0.2.11:8080/../nulle');
  assert.equal(r.statut, 200);
  const net2 = build(webLab((t) => { t.nodes[3].services[0].routes = [{ path: '/health', body: 'ok' }]; }));
  r = net2.http('client', 'http://10.0.2.11:8080/index.html');
  assert.equal(r.statut, 404);
  assert.equal(r.diagnostic.code, 'HTTP_404');
  const a = net.http('client', 'http://10.0.2.10/');
  const b = net.http('client', 'http://10.0.2.10/');
  assert.deepEqual([a.corps, b.corps].sort(), ['web1', 'web2']);
  assert.equal(a.amont.source_vue, '10.0.2.10');
  assert.equal(a.amont.x_forwarded_for, '10.0.1.10');
  assert.deepEqual(a.chemin, ['client', 'lb', a.corps]);
});

test('sondes de santé : serveur hors service évité, tous hors service = 503', () => {
  const net = build(webLab((t) => { t.nodes[4].services = []; }));
  const h = net.health('lb');
  assert.deepEqual(h.sondes.filter((s) => s.service.includes('80')).map((s) => s.ok).slice(0, 2), [true, false]);
  for (let k = 0; k < 3; k++) assert.equal(net.http('client', 'http://10.0.2.10/').corps, 'web1');
  const down = build(webLab((t) => { t.nodes[3].services = []; t.nodes[4].services = []; }));
  const r = down.http('client', 'http://10.0.2.10/');
  assert.equal(r.statut, 503);
  assert.equal(r.diagnostic.code, 'HTTP_503');
  assert.ok(hintsAreClean(r.diagnostic));
});

test('502 quand le serveur ne parle pas HTTP, 504 quand la réponse se perd', () => {
  const t = webLab((t) => {
    t.nodes[5].services[0] = { type: 'proxy', port: 80, backends: ['web1:9000'], healthCheck: { type: 'tcp' } };
    t.nodes[3].services.push({ name: 'binaire', port: 9000 });
  });
  const r = build(t).http('client', 'http://10.0.2.10/');
  assert.equal(r.statut, 502);
  assert.equal(r.diagnostic.code, 'HTTP_502');
  /* Trou noir de MTU entre le proxy et web3 : r3 ne peut pas signaler la MTU réduite
   * (ICMP sortant jeté). La sonde TCP passe, la grosse réponse non. */
  const t2 = webLab((t) => {
    t.nodes[5].services[0] = { type: 'proxy', port: 80, backends: ['10.0.3.11:8080'], healthCheck: { type: 'tcp' } };
    t.nodes.push({ id: 'r2', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.0.2.2/24'] }, { name: 'eth1', addresses: ['10.0.4.1/30'], mtu: 1400 }],
      routes: [{ to: '10.0.3.0/24', via: '10.0.4.2' }] });
    t.nodes.push({ id: 'r3', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.0.4.2/30'], mtu: 1400 }, { name: 'eth1', addresses: ['10.0.3.1/24'] }],
      routes: [{ to: 'default', via: '10.0.4.1' }], firewall: ['-A OUTPUT -p icmp -j DROP'] });
    t.nodes.push({ id: 'web3', interfaces: [{ name: 'eth0', addresses: ['10.0.3.11/24'] }], routes: [{ to: 'default', via: '10.0.3.1' }],
      services: [{ type: 'http', port: 8080, routes: [{ path: '/', body: 'x'.repeat(4000) }] }] });
    t.nodes[2].ports.push({ name: 'p4' });
    t.links.push({ a: 'r2:eth0', b: 'sw:p4' }, { a: 'r2:eth1', b: 'r3:eth0' }, { a: 'r3:eth1', b: 'web3:eth0' });
    t.nodes[5].routes.push({ to: '10.0.3.0/24', via: '10.0.2.2' });
  });
  const net2 = build(t2);
  const r2 = net2.http('client', 'http://10.0.2.10/');
  assert.equal(r2.statut, 504);
  assert.equal(r2.diagnostic.code, 'HTTP_504');
  assert.match(r2.diagnostic.constat, /MTU|trop grand/);
});

test('HTTPS : chaîne valide, SNI, certificat expiré, -k, accès par adresse IP', () => {
  const net = build(webLab());
  let r = net.http('client', 'https://www.example.com/', { resolve: { 'www.example.com': '10.0.2.10' } });
  assert.equal(r.statut, 200);
  assert.deepEqual(r.tls.chaine, ['www', 'inter', 'root']);
  r = net.http('client', 'https://api.example.com/', { resolve: { 'api.example.com': '10.0.2.10' } });
  assert.equal(r.tls.certificat, 'joker');
  r = net.http('client', 'https://10.0.2.10/');
  assert.equal(r.tls.choix, 'défaut');
  assert.equal(r.tls.ok, false);
  assert.equal(r.diagnostic.code, 'TLS_NOM_DIFFERENT');
  assert.deepEqual(NetSim.render.curl(r), ['curl: (60) SSL: no alternative certificate subject name matches target host name \'10.0.2.10\'']);
  r = net.http('client', 'https://www.example.com:8443/', { resolve: { 'www.example.com': '10.0.2.10' } });
  assert.equal(r.diagnostic.code, 'TLS_EXPIRE');
  assert.equal(r.erreur.message, 'curl: (60) SSL certificate problem: certificate has expired');
  r = net.http('client', 'https://www.example.com:8443/', { resolve: { 'www.example.com': '10.0.2.10' }, insecure: true });
  assert.equal(r.statut, 200);
  /* Client sans la racine dans son magasin. */
  const net2 = build(webLab((t) => { t.nodes[0].trust = []; }));
  r = net2.http('client', 'https://www.example.com/', { resolve: { 'www.example.com': '10.0.2.10' } });
  assert.equal(r.diagnostic.code, 'TLS_AC_INCONNUE');
});

test('erreurs de schéma, connexion refusée, nom introuvable', () => {
  const net = build(webLab());
  let r = net.http('client', 'https://10.0.2.11:8080/');
  assert.equal(r.diagnostic.code, 'TLS_SANS_TLS');
  assert.equal(r.erreur.code, 35);
  r = net.http('client', 'http://10.0.2.10:8443/');
  assert.equal(r.statut, 400);
  r = net.http('client', 'http://10.0.2.11:81/');
  assert.equal(r.erreur.code, 7);
  assert.equal(r.diagnostic.code, 'PORT_FERME');
  r = net.http('client', 'http://inconnu.example/');
  assert.equal(r.erreur.message, 'curl: (6) Could not resolve host: inconnu.example');
  assert.equal(r.diagnostic.code, 'DNS_PAS_DE_SERVEUR');
});

test('répartiteur de couche 4 : TLS de bout en bout, certificat du serveur', () => {
  const t = webLab((t) => {
    t.nodes[3].services.push({ type: 'http', port: 443, tls: { cert: 'www', chain: ['inter'] }, routes: [{ path: '/', body: 'tls-web1' }] });
    t.nodes[5].services.push({ type: 'lb', port: 4443, backends: ['web1:443'] });
  });
  const r = build(t).http('client', 'https://www.example.com:4443/', { resolve: { 'www.example.com': '10.0.2.10' } });
  assert.equal(r.statut, 200);
  assert.equal(r.corps, 'tls-web1');
  assert.equal(r.serveur.via, 'lb');
  assert.equal(r.serveur.source_vue, '10.0.2.10');
});
