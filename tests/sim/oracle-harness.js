'use strict';
/* Côté moteur de l'oracle réseau.
 *
 * tools/oracle_netns.py construit chaque scénario dans de vrais namespaces et lance les
 * vraies commandes ; ce module fait la même chose dans le moteur et met les deux
 * résultats sous une même forme canonique, pour qu'ils se comparent ligne à ligne.
 * oracle.test.js le réutilise pour rejouer verification/oracle-reseau.json sans root.
 *
 * Lancé directement (`node tests/sim/oracle-harness.js`), il lit une requête JSON sur
 * l'entrée standard : { action: 'preparer', topologie } ou { action: 'predire', scenario }.
 */
const NetSim = require('../../theme/sim/engine.js');

/* Normalisation commune : liste de [motif, remplacement] appliquée ligne par ligne avec
 * les drapeaux g et m. Les motifs n'utilisent que la syntaxe commune à Python et à JS. */
function applyNorm(text, norm) {
  let t = String(text === undefined || text === null ? '' : text).replace(/\r/g, '');
  for (const [pat, rep] of norm || []) t = t.replace(new RegExp(pat, 'gm'), rep);
  return t.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');
}

/* Sous-ensemble de la topologie normalisée utile à la construction réelle. */
function prepare(topologie) {
  const norm = NetSim.topology.normalize(topologie).topology;
  const iptables = {};
  const routes = {};
  for (const n of norm.nodes) {
    if (n.type === 'switch') continue;
    if (n.firewall !== undefined && n.firewall !== null) {
      const rs = NetSim.netfilter.parse(n.firewall);
      iptables[n.id] = { texte: NetSim.netfilter.toIptablesSave(rs), erreurs: rs.errors };
    }
    routes[n.id] = n.routes.map((r, k) => {
      const parts = [];
      if (r.type && r.type !== 'unicast') parts.push(r.type);
      parts.push(r.to);
      if (r.via) parts.push('via', r.via);
      if (r.dev) parts.push('dev', r.dev);
      if (r.metric) parts.push('metric', String(r.metric));
      if (r.src) parts.push('src', r.src);
      if (r.onlink) parts.push('onlink');
      return { champ: 'routes[' + k + ']', spec: parts.join(' ') };
    });
  }
  return { topologie: norm, iptables, routes };
}

/* ---------- Formes canoniques, côté moteur ---------- */

function lignes(arr) { return (arr || []).join('\n'); }

function fmtTcp(r) {
  if (r.etat === 'connecte' || r.etat === 'bloque') return 'etat=connecte source_vue=' + r.source_vue;
  if (r.etat === 'erreur') return 'etat=erreur errno=' + r.errno;
  return 'etat=delai';
}

function fmtUdp(r) {
  if (r.etat === 'reponse') return 'etat=reponse';
  if (r.etat === 'refuse') return 'etat=refuse';
  if (r.etat === 'injoignable' || r.etat === 'erreur') return 'etat=erreur errno=' + r.errno;
  return 'etat=delai';
}

function fmtArp(list, iface) {
  return list.filter((e) => !iface || e.interface === iface)
    .map((e) => e.interface + ' ' + e.ip + ' ' + (e.etat === 'FAILED' ? 'FAILED' : e.mac))
    .sort().join('\n');
}

function fmtFdb(list) {
  return list.map((e) => e.port + ' ' + e.mac + ' vlan ' + e.vlan).sort().join('\n');
}

function ctTuple(s) { return String(s).replace(/\s+/g, ''); }

function fmtConntrack(list) {
  return list.map((e) => e.proto + ' ' + ctTuple(e.origine) + ' | ' + ctTuple(e.retour)).sort().join('\n');
}

/* Compteurs demandés : 'table/CHAINE#n' (règle n) ou 'table/CHAINE#pol' (politique). */
function fmtCounters(c, wanted) {
  return wanted.map((w) => {
    const [tc, idx] = w.split('#');
    const e = c[tc] || { regles: [], politique: 0 };
    const v = idx === 'pol' ? (e.politique || 0) : (e.regles[Number(idx) - 1] || 0);
    return w + '=' + v;
  }).join('\n');
}

/* Paquets IP vus sur une interface, comme tcpdump : trames émises par elle ou vers elle,
 * et paquets intérieurs qui y réapparaissent après décapsulation (ESP en mode tunnel : sur
 * l'interface d'arrivée ; GRE, IPIP, WireGuard : sur l'interface du tunnel). */
function fmtCapture(r, node, iface) {
  const out = [];
  for (const e of r.evenements) {
    if ((e.type !== 'emission' && e.type !== 'decapsulation') || !e.paquet) continue;
    const here = (e.noeud === node && e.interface === iface) || (e.type === 'emission' && e.vers && e.vers.noeud === node && e.vers.interface === iface);
    if (!here) continue;
    const ipl = e.paquet.find((l) => l.proto === 'IPv4');
    if (!ipl) continue;
    const c = ipl.champs;
    const proto = String(c.protocole).replace(/^.*\((\d+)\)$/, '$1');
    out.push(c.src + '>' + c.dst + ' ttl=' + c.ttl + ' df=' + (c.df ? 1 : 0) + ' proto=' + proto + ' longueur=' + c.longueur);
  }
  return out.join('\n');
}

function fmtDig(r, opts) {
  const ttl = !opts || opts.ttl !== false;
  if (r.statut === 'DELAI') return 'statut=DELAI';
  const out = ['statut=' + r.statut + ' drapeaux=' + r.drapeaux];
  const sec = (name, list) => {
    for (const rr of list || []) out.push(name + ' ' + rr.name.toLowerCase() + ' ' + (ttl ? rr.ttl : '-') + ' ' + rr.type + ' ' + NetSim.dns.rdataText(rr).toLowerCase());
  };
  sec('REPONSE', r.reponse);
  sec('AUTORITE', r.autorite);
  sec('ADDITIONNEL', r.additionnel);
  return out.join('\n');
}

function fmtHttp(r) {
  if (r.statut === null || r.statut === undefined) return 'erreur=' + (r.erreur ? r.erreur.message : '?');
  let corps = r.corps === null || r.corps === undefined ? '' : String(r.corps);
  if (r.amont && r.amont.x_forwarded_for) corps += ' xff=' + r.amont.x_forwarded_for;
  return 'statut=' + r.statut + (r.corpsCompare === false ? '' : ' corps=' + corps);
}

function fmtTls(v) {
  if (v.ok) return 'OK';
  const e = v.erreurs.find((x) => x.openssl) || v.erreurs[0];
  return 'erreur=' + e.openssl + ' profondeur=' + e.profondeur;
}

function fmtRoutes(net, node) {
  return net.routes(node).routes.map((r) => r.texte.replace(/\s+/g, ' ').trim()).sort().join('\n');
}

function fmtRouteErrors(net, node) {
  return net.routes(node).erreurs.map((e) => e.champ + ': ' + e.message).join('\n');
}

/* Exécute les sondes d'un scénario, dans l'ordre, sur un seul réseau (l'état persiste). */
function predict(sc) {
  const net = NetSim.build(sc.topologie, { date: sc.date });
  const out = [];
  for (const s of sc.sondes) {
    let txt = '';
    const a = s.args || [];
    switch (s.type) {
      case 'avance': net.advance(s.secondes); break;
      case 'retirer-service': {
        const N = net.l3(s.noeud);
        N.services = N.services.filter((x) => Number(x.port) !== Number(s.port));
        break;
      }
      case 'ping': txt = lignes(NetSim.render.ping(net.ping(...a))); break;
      case 'traceroute': txt = lignes(NetSim.render.traceroute(net.traceroute(...a))); break;
      case 'route-get': txt = lignes(NetSim.render.route(net.routeGet(...a))); break;
      case 'nc': txt = lignes(NetSim.render.nc(net.tcp(...a))); break;
      case 'tcp': txt = fmtTcp(net.tcp(...a)); break;
      case 'udp': txt = fmtUdp(net.udp(...a)); break;
      case 'arp': txt = fmtArp(net.arpTable(s.noeud), s.interface); break;
      case 'fdb': txt = fmtFdb(net.macTable(s.noeud)); break;
      case 'conntrack': txt = fmtConntrack(net.conntrack(s.noeud)); break;
      case 'compteurs': txt = fmtCounters(net.counters(s.noeud), s.chaines); break;
      case 'pmtu': {
        const e = net.pmtuCache(s.noeud).find((x) => x.destination === s.destination);
        txt = 'pmtu ' + s.destination + '=' + (e ? e.mtu : '-');
        break;
      }
      case 'capture': {
        const inner = s.sonde;
        const r = inner.type === 'tcp' ? net.tcp(...inner.args) : net.ping(...inner.args);
        txt = fmtCapture(r, s.noeud, s.interface);
        break;
      }
      case 'routes': txt = fmtRoutes(net, s.noeud); break;
      case 'route-erreurs': txt = fmtRouteErrors(net, s.noeud); break;
      case 'dig': txt = fmtDig(net.dig(...a), s); break;
      case 'getent': txt = lignes(NetSim.render.getent(net.resolve(...a))); break;
      case 'http': {
        const r = net.http(...a);
        if (s.corps === false) r.corpsCompare = false;
        txt = fmtHttp(r);
        break;
      }
      case 'tls': txt = fmtTls(NetSim.tls.verify(Object.assign({ certificates: net.topology.pki.certificates, date: s.date || sc.date }, s.verif))); break;
      default: throw new Error('sonde inconnue : ' + s.type);
    }
    out.push({ id: s.id, prediction: applyNorm(txt, s.norm) });
  }
  return out;
}

module.exports = { applyNorm, prepare, predict };

if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { buf += d; });
  process.stdin.on('end', () => {
    const req = JSON.parse(buf);
    let res;
    if (req.action === 'preparer') res = prepare(req.topologie);
    else if (req.action === 'predire') res = predict(req.scenario);
    else throw new Error('action inconnue');
    process.stdout.write(JSON.stringify(res));
  });
}
