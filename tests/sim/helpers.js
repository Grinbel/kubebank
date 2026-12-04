'use strict';
/* Petites fabriques de topologies partagées par les tests du moteur. */
const NetSim = require('../../theme/sim/engine.js');

/* h1 — r1 — h2 : deux sous-réseaux reliés par un routeur. */
function deuxReseaux(over) {
  over = over || {};
  const t = {
    nodes: [
      { id: 'h1', type: 'host', interfaces: [{ name: 'eth0', addresses: ['10.0.1.10/24'] }], routes: [{ to: 'default', via: '10.0.1.1' }] },
      { id: 'r1', type: 'router', interfaces: [{ name: 'eth0', addresses: ['10.0.1.1/24'] }, { name: 'eth1', addresses: ['10.0.2.1/24'] }] },
      { id: 'h2', type: 'host', interfaces: [{ name: 'eth0', addresses: ['10.0.2.10/24'] }], routes: [{ to: 'default', via: '10.0.2.1' }] },
    ],
    links: [{ id: 'l1', a: 'h1:eth0', b: 'r1:eth0' }, { id: 'l2', a: 'r1:eth1', b: 'h2:eth0' }],
  };
  if (over.mutate) over.mutate(t);
  return t;
}

function node(t, id) {
  return t.nodes.find((n) => n.id === id);
}

function build(t, opts) {
  return NetSim.build(t, opts);
}

/* Aucun texte d'indice ne doit contenir de chiffre (adresse, masque, port). */
function hintsAreClean(d) {
  if (!d) return true;
  return d.indices.every((h) => !/\d+\.\d+\.\d+\.\d+/.test(h) && !/\/\d{1,2}\b/.test(h));
}

module.exports = { NetSim, deuxReseaux, node, build, hintsAreClean };
