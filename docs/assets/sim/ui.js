/* sysbank — interface du simulateur réseau (laboratoire).
 *
 * Deux parties dans ce fichier :
 *   1. le NOYAU (sans DOM) : lit un exercice de content/reseau/labo/NN-<id>.yml, applique les
 *      modifications de l'apprenant, interroge le moteur (theme/sim/engine.js, seule source
 *      de vérité) et rend un verdict localisé. Il est exporté sous Node pour tools/check_labo.mjs ;
 *   2. l'INTERFACE (DOM) : carte des modules, topologie SVG, éditeur, animation du paquet,
 *      pile des couches, frise, indices gradués. Elle ne démarre que dans un navigateur.
 *
 * Le format des modules est décrit dans theme/sim/MODULES.md.
 */
(function (root, factory) {
  'use strict';
  var engine = root && root.NetSim;
  if (!engine && typeof require === 'function') engine = require('./engine.js');
  var api = factory(engine, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SysbankLabo = api;
  if (typeof document !== 'undefined' && api.boot) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.boot);
    else api.boot();
  }
})(typeof self !== 'undefined' ? self : this, function (NetSim, root) {
  'use strict';

  /* =========================================================================
   * 1. NOYAU
   * ========================================================================= */

  var core = {};

  /* Types d'exercices reconnus. */
  core.TYPES = ['calcul', 'vlsm', 'ordre', 'topologie', 'cloud', 'panne'];

  /* Questions de calcul vérifiées par NetSim.goals.calc (ENGINE.md §10.3). */
  core.CALC_MOTEUR = ['reseau', 'broadcast', 'premiere', 'derniere', 'masque', 'wildcard',
    'nb_hotes', 'binaire', 'prefixe', 'categorie', 'appartenance', 'chevauchement', 'ipv6'];
  /* Questions dont la vérité est calculée avec les utilitaires du moteur (NetSim.ip) ou
   * relevée dans une simulation (routeGet, ping, trace d'événements). */
  core.CALC_DERIVE = ['octet-binaire', 'octet-decimal', 'route-get', 'ttl-recu', 'trace-champ'];
  /* Question dont la vérité n'est pas calculable : comparée à une empreinte de la solution. */
  core.CALC_LIBRE = ['libre'];

  /* Clés retirées des données publiées (build.py, public_labo) : jamais envoyées au navigateur. */
  core.CLES_SECRETES = ['solution', 'erreurs_typiques', 'preuve_moteur'];

  /* Les catégories que NetSim.ip.classify sait rendre, avec un libellé pour les listes. */
  core.CATEGORIES = [
    { valeur: 'privee', libelle: 'privée (RFC 1918)' },
    { valeur: 'publique', libelle: 'publique (unicast global)' },
    { valeur: 'bouclage', libelle: 'boucle locale (loopback)' },
    { valeur: 'lien-local', libelle: 'lien local (autoconfiguration)' },
    { valeur: 'partagee-cgnat', libelle: 'espace partagé des opérateurs (CGNAT)' },
    { valeur: 'documentation', libelle: 'documentation (TEST-NET)' },
    { valeur: 'multicast', libelle: 'multidiffusion (multicast)' },
    { valeur: 'non-specifiee', libelle: 'non spécifiée' },
    { valeur: 'diffusion-limitee', libelle: 'diffusion limitée' },
    { valeur: 'reservee', libelle: 'réservée (usage futur)' }
  ];

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function asArray(x) { return x === undefined || x === null ? [] : (Array.isArray(x) ? x : [x]); }
  core.clone = clone;

  /* ---- Empreintes : même calcul que build.py (FNV-1a 32 bits sur l'UTF-8). ---- */
  function utf8(s) {
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        var d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function fnv1a(s) {
    var h = 0x811c9dc5, b = utf8(s);
    for (var i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  /* Forme canonique d'une réponse : texte sans espaces autour, en minuscules ; un nombre
   * groupé à la française (« 16 777 216 », espace normale, insécable ou fine) perd ses
   * espaces. Identique à labo_canon de build.py. */
  var GROUPES = /^\d{1,3}([ \u00a0\u202f\u2009]\d{3})+$/;
  core.canon = function (v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    var t = String(v).trim().toLowerCase();
    return GROUPES.test(t) ? t.replace(/[ \u00a0\u202f\u2009]/g, '') : t;
  };
  core.empreinte = function (moduleId, exId, cle, valeur) {
    return fnv1a(moduleId + '/' + exId + '/' + cle + '=' + core.canon(valeur));
  };
  /* Feuilles scalaires d'une solution, hors du sous-arbre « modifications » (évalué par le
   * moteur). Clés jointes par des points : « 0 », « reseau », « diagnostic.noeud ». */
  core.feuilles = function (sol, prefixe, out) {
    out = out || {};
    if (Array.isArray(sol)) sol.forEach(function (v, i) { core.feuilles(v, (prefixe ? prefixe + '.' : '') + i, out); });
    else if (isObj(sol)) Object.keys(sol).forEach(function (k) {
      if (k === 'modifications') return;
      core.feuilles(sol[k], (prefixe ? prefixe + '.' : '') + k, out);
    });
    else if (prefixe !== undefined && prefixe !== '') out[prefixe] = sol;
    return out;
  };
  core.empreintes = function (moduleId, ex) {
    var f = core.feuilles(ex.solution), out = {};
    Object.keys(f).forEach(function (k) { out[k] = core.empreinte(moduleId, ex.id, k, f[k]); });
    return out;
  };
  /* Version publiée d'un module, identique à public_labo de build.py. */
  core.publier = function (mod) {
    var m = clone(mod);
    (m.exercices || []).forEach(function (ex, i) {
      var src = mod.exercices[i];
      if (src && src.solution !== undefined) ex.empreintes = core.empreintes(mod.id, src);
      core.CLES_SECRETES.forEach(function (k) { delete ex[k]; });
    });
    return m;
  };

  /* ---- Chemins : « interfaces.eth0.addresses », « peers.0.allowedIPs ». Dans une liste,
   * un segment désigne l'élément dont name ou id vaut ce segment, sinon un indice. Une clé
   * qui contient des points s'écrit entre crochets : « services.0.tls.sni[www.exemple.fr] ». ---- */
  function segments(chemin) {
    var out = [], re = /\[([^\]]*)\]|[^.\[\]]+/g, m;
    while ((m = re.exec(String(chemin)))) out.push(m[1] !== undefined ? m[1] : m[0]);
    return out;
  }
  core.segments = segments;
  function segIndex(arr, seg) {
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i];
      if (typeof e === 'string' && e === seg) return i;
      if (isObj(e) && (e.name === seg || e.id === seg)) return i;
    }
    return /^\d+$/.test(seg) ? Number(seg) : -1;
  }
  core.lire = function (obj, chemin) {
    var cur = obj, segs = segments(chemin);
    for (var i = 0; i < segs.length; i++) {
      if (cur === undefined || cur === null) return undefined;
      if (Array.isArray(cur)) { var k = segIndex(cur, segs[i]); cur = k < 0 ? undefined : cur[k]; }
      else if (typeof cur === 'string') return undefined;
      else cur = cur[segs[i]];
    }
    return cur;
  };
  core.ecrire = function (obj, chemin, valeur) {
    var segs = segments(chemin), cur = obj;
    for (var i = 0; i < segs.length; i++) {
      var last = i === segs.length - 1, seg = segs[i];
      if (Array.isArray(cur)) {
        var k = segIndex(cur, seg);
        if (k < 0) { k = cur.length; cur.push(/^\d+$/.test(seg) ? {} : { name: seg }); }
        if (last) { cur[k] = valeur; return obj; }
        if (typeof cur[k] === 'string') cur[k] = { name: cur[k] };
        if (cur[k] === undefined || cur[k] === null) cur[k] = /^\d+$/.test(segs[i + 1]) ? [] : {};
        cur = cur[k];
      } else {
        if (last) { cur[seg] = valeur; return obj; }
        if (cur[seg] === undefined || cur[seg] === null) cur[seg] = /^\d+$/.test(segs[i + 1]) ? [] : {};
        cur = cur[seg];
      }
    }
    return obj;
  };

  var CLOUD_COLLECTIONS = ['vpcs', 'igws', 'subnets', 'routeTables', 'nacls', 'securityGroups', 'instances', 'natGateways', 'peerings', 'endpoints'];
  /* L'objet visé par une modification : un nœud de la topologie, ou une ressource du modèle cloud. */
  function cible(ex, base, id) {
    if (ex.type === 'cloud') {
      for (var c = 0; c < CLOUD_COLLECTIONS.length; c++) {
        var col = base[CLOUD_COLLECTIONS[c]] || [];
        for (var i = 0; i < col.length; i++) if (col[i].id === id) return col[i];
      }
      return null;
    }
    var nodes = (base && base.nodes) || [];
    for (var j = 0; j < nodes.length; j++) if (nodes[j].id === id) return nodes[j];
    return null;
  }
  core.cible = cible;
  /* Le document de départ d'un exercice à configurer. */
  core.base = function (ex) { return ex.type === 'cloud' ? ex.modele : ex.topologie; };
  /* Une saisie d'une ligne perd ses espaces de tête et de fin, comme un argument de
   * commande séparé par le shell (« udp », pas « udp ») ; un texte de plusieurs lignes
   * (zone DNS) est gardé tel quel. */
  function rogner(v) {
    if (typeof v === 'string') return v.indexOf('\n') >= 0 ? v : v.trim();
    if (Array.isArray(v)) return v.map(rogner);
    if (isObj(v)) { var o = {}; Object.keys(v).forEach(function (k) { o[k] = rogner(v[k]); }); return o; }
    return v;
  }
  core.rogner = rogner;
  /* Applique des modifications { cible: { chemin: valeur } } sur une copie. */
  core.appliquer = function (ex, modifs) {
    var doc = clone(core.base(ex)) || {};
    Object.keys(modifs || {}).forEach(function (id) {
      var o = cible(ex, doc, id);
      if (!o) return;
      Object.keys(modifs[id]).forEach(function (ch) { core.ecrire(o, ch, rogner(clone(modifs[id][ch]))); });
    });
    return doc;
  };

  /* Descripteurs des champs modifiables : [{ cible, chemin, libelle, type, colonnes, choix }]. */
  var LIBELLES = {
    routes: 'Table de routage', firewall: 'Règles iptables (dans l\'ordre)', ipForward: 'Routage activé (ip_forward)',
    'dns.nameservers': 'Serveurs DNS (resolv.conf)', 'dns.search': 'Domaines de recherche', services: 'Services',
    inbound: 'Règles entrantes', outbound: 'Règles sortantes', rpFilter: 'rp_filter'
  };
  function devinerType(chemin, v) {
    if (Array.isArray(v)) return v.length && isObj(v[0]) ? 'table' : (/firewall$/.test(chemin) ? 'regles' : 'liste');
    if (typeof v === 'boolean') return 'booleen';
    if (typeof v === 'number') return 'nombre';
    if (typeof v === 'string') return v.indexOf('\n') >= 0 ? 'zone' : 'texte';
    if (/(^|\.)(routes|addresses|nameservers|search|allowedIPs|vlans|chain)$/.test(chemin)) return 'liste';
    if (/firewall$/.test(chemin)) return 'regles';
    if (/ipForward$/.test(chemin)) return 'booleen';
    if (/(inbound|outbound)$/.test(chemin)) return 'table';
    return 'texte';
  }
  core.champsModifiables = function (ex) {
    var base = core.base(ex) || {}, out = [];
    asArray(ex.modifiable).forEach(function (m) {
      var id = m.noeud || m.objet;
      var o = cible(ex, base, id);
      asArray(m.champs).forEach(function (c) {
        var d = typeof c === 'string' ? { chemin: c } : clone(c);
        d.cible = id;
        var v = o ? core.lire(o, d.chemin) : undefined;
        d.type = d.type || devinerType(d.chemin, v);
        if (!d.libelle) {
          var mi = /^interfaces\.([^.]+)\.addresses$/.exec(d.chemin);
          var mp = /^interfaces\.([^.]+)\.peers\.([^.]+)\.allowedIPs$/.exec(d.chemin);
          d.libelle = LIBELLES[d.chemin] || (mi ? 'Adresses de ' + mi[1] : mp ? 'AllowedIPs du pair ' + mp[2] + ' (' + mp[1] + ')' : d.chemin);
        }
        out.push(d);
      });
    });
    return out;
  };
  core.valeurChamp = function (ex, etat, d) {
    var m = etat.modifications && etat.modifications[d.cible];
    if (m && Object.prototype.hasOwnProperty.call(m, d.chemin)) return clone(m[d.chemin]);
    var o = cible(ex, core.base(ex) || {}, d.cible);
    var v = o ? core.lire(o, d.chemin) : undefined;
    // Valeurs par défaut du moteur (ENGINE.md §3.1) : ip_forward actif sur un routeur ou un pare-feu.
    if (v === undefined && d.chemin === 'ipForward' && o) v = o.type === 'router' || o.type === 'firewall';
    if (v === undefined && d.chemin === 'rpFilter') v = 0;
    if (v === undefined) v = d.type === 'liste' || d.type === 'regles' || d.type === 'table' ? [] : d.type === 'booleen' ? false : '';
    return clone(v);
  };

  /* ---- Diagnostics propres à l'interface, quand le catalogue du moteur n'a pas de code
   * adapté (ordre, réponse libre, prédiction, champ vide). Même forme que NetSim.diag. ---- */
  var LOCAUX = {
    REPONSE_VIDE: { titre: 'Champ à remplir', categorie: 'saisie' },
    ORDRE_FAUX: { titre: 'Élément mal placé', categorie: 'ordre' },
    REPONSE_FAUSSE: { titre: 'Réponse fausse', categorie: 'réponse' },
    PREDICTION_FAUSSE: { titre: 'Prédiction fausse', categorie: 'prédiction' },
    DIAGNOSTIC_FAUX: { titre: 'Diagnostic à revoir', categorie: 'diagnostic' }
  };
  core.LOCAUX = LOCAUX;
  function diagLocal(code, loc, constat, indices) {
    var c = LOCAUX[code] || { titre: code, categorie: 'exercice' };
    loc = loc || {};
    return { code: code, titre: c.titre, categorie: c.categorie, couche: loc.couche || null, noeud: loc.noeud || null,
      interface: loc.interface || null, champ: loc.champ || null, chaine: null, table: null, sens: loc.sens || null,
      etape: null, constat: constat, indices: indices || [], local: true };
  }
  function diagMoteurOuLocal(code, loc, constat, defaut) {
    if (code && NetSim.diag.catalogue[code]) return NetSim.diag.make(code, loc, constat);
    return diagLocal(code && LOCAUX[code] ? code : defaut, loc, constat);
  }

  /* ---- Calculs ---- */
  function bits8(n) { return NetSim.ip.toBinary(n + '.0.0.0').bits.slice(0, 8); }
  function octetsDe(a) { var p = String(a).split('.'); return p.length === 4 ? p : null; }
  function octetsFaux(donne, vrai) {
    var a = octetsDe(donne), b = octetsDe(vrai), out = [];
    if (!a || !b) return out;
    for (var i = 0; i < 4; i++) if (Number(a[i]) !== Number(b[i])) out.push(i + 1);
    return out;
  }
  function bitsFaux(a, b) { var out = []; for (var i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) out.push(i); return out; }
  function sansPrefixe(a) { return String(a || '').split('/')[0]; }

  /* Valeur juste d'une question, calculée par le moteur (jamais affichée par l'interface :
   * elle sert à désigner l'octet ou le bit faux). */
  function verite(q, ent, net) {
    var ip = NetSim.ip;
    switch (q) {
      case 'reseau': return ip.parseCidr(ent.adresse, {}).network;
      case 'broadcast': return ip.parseCidr(ent.adresse, {}).broadcast;
      case 'premiere': return ip.hostRange(ent.adresse).first;
      case 'derniere': return ip.hostRange(ent.adresse).last;
      case 'masque': return ip.parseCidr(ent.adresse, {}).mask;
      case 'wildcard': return ip.wildcard(ip.parseCidr(ent.adresse, {}).prefix);
      case 'binaire': return ip.toBinary(sansPrefixe(ent.adresse)).bits;
      case 'octet-binaire': return bits8(Number(ent.valeur));
      case 'octet-decimal': return String(Number(ip.fromBinary(String(ent.bits) + '000000000000000000000000').split('.')[0]));
      case 'route-get': {
        var r = net.routeGet(ent.noeud, ent.destination, ent.options || {});
        if (r.erreur) return 'erreur';
        var att = ent.attribut || 'dev';
        return r[att] === null || r[att] === undefined ? '' : String(r[att]);
      }
      case 'ttl-recu': {
        var p = net.ping(ent.de, ent.vers, ent.options || {});
        var rep = (p.reponses || []).filter(function (x) { return x.statut === 'reponse'; })[0];
        return rep ? String(rep.ttl) : 'aucune';
      }
      case 'trace-champ': return traceChamp(net, ent);
      default: return null;
    }
  }
  /* Lit un champ du paquet émis sur un lien, dans la trace d'une opération du moteur. */
  function traceChamp(net, ent) {
    var res = core.operer(net, ent.operation);
    var evs = (res && res.evenements) || [];
    var n = 0;
    for (var i = 0; i < evs.length; i++) {
      var e = evs[i];
      if (e.type !== 'emission' || !e.paquet) continue;
      if (ent.lien && e.lien !== ent.lien) continue;
      if (ent.de && e.noeud !== ent.de) continue;
      if (ent.sens && e.sens !== ent.sens) continue;
      if (ent.protocole_ip) {
        var ipl = e.paquet.filter(function (l) { return l.proto === 'IPv4' && l.profondeur === 0; })[0];
        if (!ipl) continue;
      }
      if (ent.occurrence && ++n < ent.occurrence) continue;
      var couche = e.paquet.filter(function (l) { return l.proto === ent.couche && (ent.profondeur || 0) === l.profondeur; })[0];
      if (!couche) continue;
      var v = couche.champs[ent.champ];
      return v === null || v === undefined ? '' : String(v);
    }
    return 'absent';
  }

  /* Évalue un champ d'un exercice de calcul. ctx : { moduleId, ex, net }. */
  core.evaluerChamp = function (ctx, champ, valeur) {
    var ex = ctx.ex, q = champ.question || 'libre', ent = champ.entree || {};
    var loc = { champ: champ.id };
    var v = valeur === undefined || valeur === null ? '' : String(valeur).trim();
    var res = { id: champ.id, ok: false, vide: false, diagnostic: null, octets: [], bits: [], sous_type: null };
    if (v === '' || (champ.saisie === 'choix' && v === '')) {
      res.vide = true;
      res.diagnostic = diagLocal('REPONSE_VIDE', loc, 'Le champ « ' + (champ.libelle || champ.id) + ' » est vide.', [
        'Remplis ce champ avant de vérifier.', 'Chaque champ attend sa propre réponse.', 'Relis la consigne de ce champ.']);
      return res;
    }
    if (core.CALC_MOTEUR.indexOf(q) >= 0) {
      var r = NetSim.goals.calc({ question: q, entree: ent }, v);
      res.ok = !!r.ok;
      if (!res.ok) {
        res.diagnostic = r.diagnostic ? clone(r.diagnostic) : diagLocal('REPONSE_FAUSSE', loc, 'Réponse fausse.');
        res.diagnostic.champ = champ.id;
        if (r.diagnostic && r.diagnostic.code !== 'CALC_SYNTAXE') localiserCalcul(res, q, ent, v);
      }
      return res;
    }
    if (core.CALC_DERIVE.indexOf(q) >= 0) {
      var vrai = verite(q, ent, ctx.net);
      if (q === 'octet-binaire') {
        var b = v.replace(/[\s.]/g, '');
        if (!/^[01]{8}$/.test(b)) { res.diagnostic = NetSim.diag.make('CALC_SYNTAXE', loc, 'Il faut huit bits, des 0 et des 1.'); return res; }
        res.ok = b === vrai;
        if (!res.ok) { res.bits = bitsFaux(b, vrai); res.diagnostic = NetSim.diag.make('CALC_BINAIRE', loc, res.bits.length + ' bit' + (res.bits.length > 1 ? 's' : '') + ' sur huit ne correspond' + (res.bits.length > 1 ? 'ent' : '') + ' pas à la valeur décimale.'); }
        return res;
      }
      if (q === 'octet-decimal') {
        if (!/^\d{1,3}$/.test(v) || Number(v) > 255) { res.diagnostic = NetSim.diag.make('CALC_SYNTAXE', loc, 'Il faut un nombre entier de 0 à 255.'); return res; }
        res.ok = String(Number(v)) === vrai;
        if (!res.ok) { res.bits = bitsFaux(bits8(Number(v)), bits8(Number(vrai))); res.diagnostic = NetSim.diag.make('CALC_BINAIRE', loc, 'Ta valeur ne fait pas la somme des poids des bits à 1.'); }
        return res;
      }
      res.ok = core.canon(v) === core.canon(vrai);
      if (!res.ok) res.diagnostic = diagMoteurOuLocal(champ.code, { champ: champ.id, noeud: ent.noeud || ent.de || null }, 'Ta prédiction ne correspond pas à ce que fait le réseau.', 'PREDICTION_FAUSSE');
      return res;
    }
    // libre : comparaison à l'empreinte de la solution
    var emp = (ex.empreintes || {})[champ.cle || champ.id];
    var attendue = ex.solution ? core.feuilles(ex.solution)[champ.cle || champ.id] : undefined;
    if (emp) res.ok = core.empreinte(ctx.moduleId, ex.id, champ.cle || champ.id, v) === emp;
    else if (attendue !== undefined) res.ok = core.canon(v) === core.canon(attendue);
    if (!res.ok) res.diagnostic = diagMoteurOuLocal(champ.code, loc, 'La réponse donnée pour « ' + (champ.libelle || champ.id) + ' » ne convient pas.', 'REPONSE_FAUSSE');
    return res;
  };
  function localiserCalcul(res, q, ent, v) {
    var ip = NetSim.ip, vrai = verite(q, ent);
    if (['reseau', 'broadcast', 'premiere', 'derniere', 'masque', 'wildcard'].indexOf(q) >= 0) {
      res.octets = octetsFaux(v, vrai);
      var c = ip.parseCidr(ent.adresse, {});
      if ((q === 'premiere' && v === c.network) || (q === 'derniere' && v === c.broadcast)) {
        res.sous_type = 'adresse-reseau-ou-diffusion';
        res.diagnostic.constat = q === 'premiere' ? 'Tu as donné l\'adresse de réseau : elle ne s\'attribue pas à un hôte.' : 'Tu as donné l\'adresse de diffusion : elle ne s\'attribue pas à un hôte.';
      } else if ((q === 'reseau' || q === 'premiere') && v === c.ip && c.ip !== c.network) {
        res.sous_type = 'calcul-bits';
        res.diagnostic.constat = 'Tu as recopié l\'adresse de départ : ses bits d\'hôte ne sont pas tous à zéro.';
      } else if (q === 'masque' || q === 'wildcard') {
        var m = ip.maskToPrefix(q === 'masque' ? v : invMasque(v));
        res.sous_type = 'masque-incoherent';
        if (!m.ok) res.diagnostic.constat = 'Les bits à 1 de ton ' + (q === 'masque' ? 'masque' : 'masque inverse inversé') + ' ne sont pas contigus en tête.';
        else res.diagnostic.constat = 'Ton masque compte ' + m.prefix + ' bits à 1 : ce n\'est pas la longueur de préfixe demandée.';
      } else if (res.octets.length) {
        res.diagnostic.constat = (res.octets.length === 1 ? 'L\'octet ' + res.octets[0] + ' est faux' : 'Les octets ' + res.octets.join(', ') + ' sont faux') + ' ; les autres sont justes.';
      }
    } else if (q === 'binaire') {
      var b = v.replace(/[\s.]/g, '');
      res.bits = bitsFaux(b, vrai);
      var oc = {};
      res.bits.forEach(function (i) { oc[Math.floor(i / 8) + 1] = 1; });
      res.octets = Object.keys(oc).map(Number);
      res.diagnostic.constat = (res.octets.length === 1 ? 'L\'octet ' + res.octets[0] + ' est mal converti' : 'Les octets ' + res.octets.join(', ') + ' sont mal convertis') + ' ; les autres sont justes.';
    } else if ((q === 'appartenance' || q === 'chevauchement') && ip.version(String(q === 'appartenance' ? ent.reseau : ent.a)) === 4 && ip.version(String(q === 'appartenance' ? ent.adresse : ent.b)) === 4) {
      var A = q === 'appartenance' ? ent.reseau : ent.a, B = q === 'appartenance' ? ent.adresse : ent.b;
      var pa = ip.parseCidr(A, {}), pb = ip.parseCidr(String(B).indexOf('/') >= 0 ? B : B + '/32', {});
      var p = Math.min(pa.prefix, pb.prefix);
      var ba = ip.toBinary(pa.ip).bits, bb = ip.toBinary(pb.ip).bits;
      res.bits = bitsFaux(ba.slice(0, p), bb.slice(0, p));
      res.prefixe_compare = p;
    } else if (q === 'prefixe') {
      res.sous_type = 'masque-incoherent';
    } else if (q === 'nb_hotes') {
      res.sous_type = 'calcul-bits';
    }
  }
  function invMasque(w) { var o = octetsDe(w); return o ? o.map(function (x) { return 255 - Number(x); }).join('.') : w; }

  /* ---- Opérations du moteur, communes aux envois animés, aux outils et aux questions de trace. ---- */
  core.operer = function (net, op) {
    op = op || {};
    var o = op.options || {};
    switch (op.op) {
      case 'ping': return net.ping(op.de, op.vers, o);
      case 'traceroute': return net.traceroute(op.de, op.vers, o);
      case 'tcp': return net.tcp(op.de, op.vers, op.port, o);
      case 'udp': return net.udp(op.de, op.vers, op.port, o);
      case 'http': return net.http(op.de, op.url, o);
      case 'dig': return net.dig(op.de, op.nom, op.rtype || 'A', o);
      case 'resolve': return net.resolve(op.de, op.nom, o);
      case 'send': return net.send(op.de, op.paquet || {});
      case 'health': return net.health(op.noeud);
      default: return null;
    }
  };
  /* Sortie de terminal d'un outil (NetSim.render) pour les scénarios de panne. */
  core.outil = function (net, op) {
    var r, lignes;
    switch (op.op) {
      case 'ping': r = net.ping(op.de, op.vers, op.options || {}); lignes = NetSim.render.ping(r); break;
      case 'traceroute': r = net.traceroute(op.de, op.vers, op.options || {}); lignes = NetSim.render.traceroute(r); break;
      case 'tcp': r = net.tcp(op.de, op.vers, op.port, op.options || {}); lignes = NetSim.render.nc(r); break;
      case 'route': r = net.routeGet(op.noeud, op.destination, op.options || {}); lignes = NetSim.render.route(r); break;
      case 'dig': r = net.dig(op.de, op.nom, op.rtype || 'A', op.options || {}); lignes = NetSim.render.dig(r); break;
      case 'getent': r = net.resolve(op.de, op.nom, op.options || {}); lignes = NetSim.render.getent(r); break;
      case 'curl': r = net.http(op.de, op.url, op.options || {}); lignes = NetSim.render.curl(r); break;
      case 'routes': r = net.routes(op.noeud); lignes = r.routes.map(function (x) { return x.texte; }); break;
      case 'conntrack': r = net.conntrack(op.noeud); lignes = r.length ? r.map(function (c) { return [c.proto, c.etat, c.origine, c.retour].map(function (x) { return typeof x === 'object' ? JSON.stringify(x) : x; }).join('  '); }) : ['(table vide)']; break;
      case 'compteurs': r = net.counters(op.noeud); lignes = Object.keys(r).map(function (k) { return k + ' : règles [' + r[k].regles.join(', ') + '], politique ' + r[k].politique; }); break;
      case 'arp': r = net.arpTable(op.noeud); lignes = r.length ? r.map(function (a) { return a.ip + ' dev ' + a.interface + ' lladdr ' + a.mac + ' ' + a.etat; }) : ['(table vide)']; break;
      default: return { lignes: ['outil inconnu : ' + op.op], resultat: null };
    }
    return { lignes: lignes || [], resultat: r };
  };

  /* ---- Lint en direct : diagnostics du moteur ramenés aux champs modifiables. ---- */
  /* Renvoie { cible, chemin, item } pour un diagnostic { noeud, champ, interface, chaine, table }. */
  core.localiserChamp = function (ex, doc, d) {
    if (!d) return null;
    var id = d.noeud;
    var node = id ? cible(ex, doc, id) : null;
    var ch = d.champ || '';
    var m;
    if ((m = /^(interfaces\.[^.\[]+\.addresses)(?:\[(\d+)\])?$/.exec(ch))) return { cible: id, chemin: m[1], item: m[2] === undefined ? null : Number(m[2]) };
    if ((m = /^routes(?:\[(\d+)\])?$/.exec(ch))) return { cible: id, chemin: 'routes', item: m[1] === undefined ? null : Number(m[1]) };
    if ((m = /^firewall ligne (\d+)$/.exec(ch))) return { cible: id, chemin: 'firewall', item: Number(m[1]) - 1 };
    if ((m = /^règle (\d+)$/.exec(ch)) && node && node.firewall) {
      var p = NetSim.netfilter.parse(node.firewall);
      var t = p.tables[d.table || 'filter'];
      var chain = t && t.chains[d.chaine];
      var rule = chain && chain.rules[Number(m[1]) - 1];
      return { cible: id, chemin: 'firewall', item: rule ? rule.ligne - 1 : null };
    }
    if (/^politique/.test(ch) || d.code === 'PARE_FEU_POLITIQUE') return { cible: id, chemin: 'firewall', item: null, politique: d.chaine || true };
    if (/^services/.test(ch)) return { cible: id, chemin: 'services', item: null };
    if (/^ipForward|ip_forward/.test(ch) || d.code === 'IP_FORWARD_DESACTIVE' || d.code === 'CONFIG_ROUTEUR_SANS_FORWARD') return { cible: id, chemin: 'ipForward', item: null };
    if (/^dns/.test(ch)) return { cible: id, chemin: ch.replace(/\[\d+\]$/, ''), item: null };
    if (ch) return { cible: id, chemin: ch.replace(/\[(\d+)\]/g, '.$1'), item: null };
    if (d.interface && node && node.type === 'switch') return { cible: id, chemin: 'ports.' + d.interface + '.vlans', item: null };
    if (d.interface && node) return { cible: id, chemin: 'interfaces.' + d.interface + '.addresses', item: null };
    return id ? { cible: id, chemin: null, item: null } : null;
  };
  /* Associe une localisation à un champ modifiable (même cible, chemin égal ou parent). */
  core.champPour = function (champs, loc) {
    if (!loc || !loc.chemin) return null;
    for (var i = 0; i < champs.length; i++) {
      var c = champs[i];
      if (c.cible !== loc.cible) continue;
      if (c.chemin === loc.chemin || loc.chemin.indexOf(c.chemin + '.') === 0 || c.chemin.indexOf(loc.chemin + '.') === 0) return c;
    }
    return null;
  };
  core.lint = function (ex, etat) {
    var doc = core.appliquer(ex, etat.modifications);
    var liste;
    try { liste = ex.type === 'cloud' ? NetSim.cloud.lint(doc) : NetSim.lint(doc); } catch (e) { liste = [{ gravite: 'erreur', code: 'CONFIG_LIEN_INVALIDE', constat: String(e.message || e) }]; }
    var champs = core.champsModifiables(ex);
    return asArray(liste).map(function (d) {
      var loc = core.localiserChamp(ex, doc, d);
      var c = core.champPour(champs, loc);
      return { diagnostic: d, loc: loc, champ: c ? c.cible + ':' + c.chemin : null };
    });
  };

  /* ---- État de l'apprenant ---- */
  core.etatInitial = function (ex) {
    var e = { reponses: {}, modifications: {}, ordre: null, diagnostic: {} };
    if (ex.type === 'calcul') asArray(ex.champs).forEach(function (c) {
      if (c.depart !== undefined) e.reponses[c.id] = String(c.depart);
      else if (c.saisie === 'bits8') e.reponses[c.id] = '00000000';
      else if (c.saisie === 'bits32') e.reponses[c.id] = '00000000.00000000.00000000.00000000';
    });
    if (ex.type === 'ordre') e.ordre = (ex.depart || asArray(ex.elements).map(function (x) { return x.id; })).slice();
    return e;
  };
  /* L'état qui correspond à la solution de référence (pour check_labo, jamais côté navigateur). */
  core.etatDepuisSolution = function (ex, sol) {
    var e = core.etatInitial(ex);
    if (sol === undefined) return e;
    if (ex.type === 'calcul' || ex.type === 'vlsm') Object.keys(sol).forEach(function (k) { e.reponses[k] = sol[k]; });
    else if (ex.type === 'ordre') e.ordre = sol.slice();
    else {
      e.modifications = clone(sol.modifications || {});
      if (sol.diagnostic) e.diagnostic = clone(sol.diagnostic);
    }
    return e;
  };
  /* Superpose une erreur typique à la solution. */
  core.etatErreurTypique = function (ex, sol, err) {
    if (ex.type === 'calcul' || ex.type === 'vlsm') {
      var s = clone(sol); Object.keys(err.reponse || {}).forEach(function (k) { s[k] = err.reponse[k]; });
      return core.etatDepuisSolution(ex, s);
    }
    if (ex.type === 'ordre') return core.etatDepuisSolution(ex, err.reponse);
    var s2 = clone(sol) || {};
    s2.modifications = s2.modifications || {};
    Object.keys(err.modifications || {}).forEach(function (id) {
      s2.modifications[id] = s2.modifications[id] || {};
      Object.keys(err.modifications[id]).forEach(function (ch) { s2.modifications[id][ch] = clone(err.modifications[id][ch]); });
    });
    if (err.diagnostic) s2.diagnostic = clone(err.diagnostic);
    return core.etatDepuisSolution(ex, s2);
  };

  /* ---- Évaluation d'un exercice ----
   * Verdict : { ok, principal: diagnostic | null, champs: { id: résultat }, objectifs: [...],
   *             positions: [indices faux] (ordre), lint: [...], etape: 'diagnostic'|'correction' }
   */
  core.evaluer = function (moduleId, ex, etat) {
    etat = etat || core.etatInitial(ex);
    var v = { ok: false, principal: null, champs: {}, objectifs: [], positions: [], lint: [], vlsm: null };
    var ctx = { moduleId: moduleId, ex: ex, net: null };
    if (ex.type === 'calcul') {
      if (ex.topologie) ctx.net = NetSim.build(ex.topologie, { date: ex.date });
      var ok = true;
      asArray(ex.champs).forEach(function (c) {
        /* Chaque question rejoue son opération sur un réseau neuf : sinon le port source
         * éphémère, les caches ARP et le suivi de connexion changeraient d'un champ à l'autre. */
        if (ex.topologie && ctx.utilise) ctx.net = NetSim.build(ex.topologie, { date: ex.date });
        ctx.utilise = !!ex.topologie;
        var r = core.evaluerChamp(ctx, c, etat.reponses[c.id]);
        v.champs[c.id] = r;
        if (!r.ok) { ok = false; if (!v.principal) v.principal = r.diagnostic; }
      });
      v.ok = ok;
      return v;
    }
    if (ex.type === 'vlsm') {
      var props = {};
      asArray(ex.champs).forEach(function (c) { if (etat.reponses[c.id] !== undefined && String(etat.reponses[c.id]).trim() !== '') props[c.id] = String(etat.reponses[c.id]).trim(); });
      var res = NetSim.exercise.evaluate({ objectifs: [{ id: 'vlsm', type: 'vlsm', base: ex.base, besoins: ex.besoins, options: ex.options }] }, { reponses: { vlsm: props } });
      var o = res.objectifs[0];
      v.ok = o.ok;
      v.vlsm = o.erreurs || [];
      asArray(ex.champs).forEach(function (c) { v.champs[c.id] = { id: c.id, ok: true, diagnostic: null }; });
      (o.erreurs || []).forEach(function (er) {
        var ids = String(er.champ || '').split(/\s*[,/]\s*|\s+et\s+/);
        ids.forEach(function (id) {
          if (v.champs[id] && v.champs[id].ok) v.champs[id] = { id: id, ok: false, diagnostic: NetSim.diag.make(er.code, { champ: id }, er.message || ('Le sous-réseau « ' + id + ' » ne convient pas.')) };
        });
      });
      v.principal = o.diagnostic || null;
      return v;
    }
    if (ex.type === 'ordre') {
      var ord = etat.ordre || [];
      var emp = ex.empreintes || {}, sol = ex.solution;
      for (var i = 0; i < ord.length; i++) {
        var juste = emp[String(i)] ? core.empreinte(moduleId, ex.id, String(i), ord[i]) === emp[String(i)] : (sol ? sol[i] === ord[i] : false);
        if (!juste) v.positions.push(i);
      }
      v.ok = v.positions.length === 0 && ord.length > 0;
      if (!v.ok) {
        var el = ord[v.positions[0]];
        var lib = (asArray(ex.elements).filter(function (x) { return x.id === el; })[0] || {}).libelle || el;
        v.principal = diagMoteurOuLocal(ex.code, { champ: el }, v.positions.length + ' élément' + (v.positions.length > 1 ? 's sont mal placés' : ' est mal placé') + ' ; le premier en partant du haut est « ' + lib + ' ».', 'ORDRE_FAUX');
        v.principal.champ = el;
      }
      return v;
    }
    // topologie, panne, cloud
    var doc = core.appliquer(ex, etat.modifications);
    v.lint = core.lint(ex, etat);
    if (ex.type === 'panne') {
      var d = etat.diagnostic || {};
      var empd = ex.empreintes || {};
      var dOk = function (k) {
        if (empd['diagnostic.' + k]) return core.empreinte(moduleId, ex.id, 'diagnostic.' + k, d[k]) === empd['diagnostic.' + k];
        return ex.solution && ex.solution.diagnostic ? core.canon(ex.solution.diagnostic[k]) === core.canon(d[k]) : false;
      };
      v.diagnostic = { pose: !!(d.noeud && d.cause), noeud: d.noeud ? dOk('noeud') : null, cause: d.cause ? dOk('cause') : null };
    }
    if (ex.type === 'cloud') {
      asArray(ex.objectifs).forEach(function (g) {
        var g2 = clone(g); g2.modele = doc;
        var r = NetSim.goals.check(null, g2);
        r.libelle = g.libelle; r.id = g.id;
        v.objectifs.push(r);
      });
    } else {
      var res2 = NetSim.exercise.evaluate({ topologie: doc, date: ex.date, objectifs: asArray(ex.objectifs).map(function (g) { var x = clone(g); delete x.libelle; return x; }) }, {});
      res2.objectifs.forEach(function (r, i) { r.libelle = asArray(ex.objectifs)[i].libelle; v.objectifs.push(r); });
    }
    v.ok = v.objectifs.length > 0 && v.objectifs.every(function (o) { return o.ok; });
    var premier = v.objectifs.filter(function (o) { return !o.ok; })[0];
    v.principal = premier ? (premier.diagnostic || diagLocal('REPONSE_FAUSSE', {}, premier.constat || 'Objectif non atteint.')) : null;
    if (premier) v.principal_objectif = premier.id;
    if (ex.type === 'panne') {
      var dg = v.diagnostic;
      if (!(dg.pose && dg.noeud && dg.cause)) {
        v.ok = false;
        var lieu = premier && premier.diagnostic ? premier.diagnostic.noeud : null;
        v.principal_diagnostic = diagLocal('DIAGNOSTIC_FAUX', { noeud: null }, !dg.pose ? 'Pose ton diagnostic : le nœud en cause et la cause.' : (dg.noeud ? 'Le nœud est le bon, la cause non.' : 'Ce n\'est pas ce nœud qui est en cause.'), []);
        v.lieu_cache = lieu;
      }
    }
    if (v.principal) {
      var lc = core.localiserChamp(ex, doc, v.principal);
      var cc = core.champPour(core.champsModifiables(ex), lc);
      v.principal_champ = cc ? cc.cible + ':' + cc.chemin : null;
      v.principal_loc = lc;
    }
    return v;
  };

  /* Les trois indices à montrer pour le diagnostic principal : ceux du module s'il en donne
   * pour ce code (au niveau du champ, puis de l'exercice), sinon ceux du moteur. */
  var ROUTE_REFUS = ['PASSERELLE_HORS_SOUS_RESEAU', 'CONFIG_PREFIXE_BITS_HOTE', 'CONFIG_ADRESSE_INVALIDE'];
  core.indices = function (ex, verdict) {
    var d = verdict && (verdict.principal_diagnostic || verdict.principal);
    if (!d) return [];
    var champ = asArray(ex.champs).filter(function (c) { return c.id === d.champ; })[0];
    var st = champ && verdict.champs && verdict.champs[champ.id] ? verdict.champs[champ.id].sous_type : null;
    var sources = [champ && champ.indices, ex.indices];
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      if (!s) continue;
      if (Array.isArray(s)) return s.slice(0, 3);
      if (st && s[st]) return s[st].slice(0, 3);
      if (s[d.code]) return s[d.code].slice(0, 3);
      /* Une route refusée par le noyau a plusieurs codes selon le refus ; les indices
       * ROUTE_REFUSEE d'un module valent pour tous. */
      if (ROUTE_REFUS.indexOf(d.code) >= 0 && /^routes/.test(d.champ || '') && s.ROUTE_REFUSEE) return s.ROUTE_REFUSEE.slice(0, 3);
      if (s['*']) return s['*'].slice(0, 3);
    }
    return asArray(d.indices).slice(0, 3);
  };

  /* ---- Contrôle de forme d'un module (utilisé par check_labo et affiché par l'interface). ---- */
  core.verifierModule = function (mod) {
    var err = [];
    function e(where, msg) { err.push((where ? where + ' : ' : '') + msg); }
    if (!isObj(mod)) { e('', 'le module doit être un dictionnaire'); return err; }
    ['id', 'titre', 'exercices'].forEach(function (k) { if (!mod[k]) e('', 'champ « ' + k + ' » manquant'); });
    if (mod.id && !/^[a-z0-9-]+$/.test(mod.id)) e('', 'id de module mal formé : ' + mod.id);
    var ids = {};
    asArray(mod.exercices).forEach(function (ex, n) {
      var w = 'exercice ' + (n + 1) + (ex && ex.id ? ' (' + ex.id + ')' : '');
      if (!isObj(ex)) { e(w, 'un exercice est un dictionnaire'); return; }
      ['id', 'titre', 'type', 'consigne'].forEach(function (k) { if (!ex[k]) e(w, 'champ « ' + k + ' » manquant'); });
      if (ex.id && !/^[a-z0-9-]+$/.test(ex.id)) e(w, 'id mal formé');
      if (ex.id && ids[ex.id]) e(w, 'id en double'); ids[ex.id] = 1;
      if (core.TYPES.indexOf(ex.type) < 0) e(w, 'type inconnu : ' + ex.type + ' (attendu : ' + core.TYPES.join(', ') + ')');
      if (ex.indices !== undefined) verifierIndices(ex.indices, w, e);
      if (ex.type === 'calcul') {
        if (!asArray(ex.champs).length) e(w, '« champs » vide');
        var cids = {};
        asArray(ex.champs).forEach(function (c) {
          var wc = w + ', champ ' + (c.id || '?');
          if (!c.id) e(wc, 'id manquant');
          if (cids[c.id]) e(wc, 'id en double'); cids[c.id] = 1;
          var q = c.question || 'libre';
          if (core.CALC_MOTEUR.indexOf(q) < 0 && core.CALC_DERIVE.indexOf(q) < 0 && q !== 'libre') e(wc, 'question inconnue : ' + q);
          if (['route-get', 'ttl-recu', 'trace-champ'].indexOf(q) >= 0 && !ex.topologie) e(wc, 'la question ' + q + ' exige une « topologie » dans l\'exercice');
          if (['choix'].indexOf(c.saisie) >= 0 && !asArray(c.choix).length && q !== 'categorie') e(wc, 'saisie « choix » sans liste « choix »');
          if ((q === 'libre' || core.CALC_DERIVE.slice(2).indexOf(q) >= 0) && !c.indices && !(ex.indices && (ex.indices['*'] || Array.isArray(ex.indices)))) e(wc, 'une question ' + q + ' exige ses propres « indices » (le moteur n\'en a pas pour elle)');
          if (c.indices !== undefined) verifierIndices(c.indices, wc, e);
          if (c.code && !NetSim.diag.catalogue[c.code] && !LOCAUX[c.code]) e(wc, 'code de diagnostic inconnu : ' + c.code);
        });
      }
      if (ex.type === 'vlsm') { if (!ex.base) e(w, '« base » manquante'); if (!ex.besoins) e(w, '« besoins » manquants'); if (!asArray(ex.champs).length) e(w, '« champs » vide (un par besoin)'); }
      if (ex.type === 'ordre') {
        if (asArray(ex.elements).length < 2) e(w, 'au moins deux « elements »');
        if (!ex.indices) e(w, 'un exercice d\'ordre exige ses « indices »');
        if (ex.code && !NetSim.diag.catalogue[ex.code] && !LOCAUX[ex.code]) e(w, 'code inconnu : ' + ex.code);
      }
      if (ex.type === 'topologie' || ex.type === 'panne') {
        if (!isObj(ex.topologie)) e(w, '« topologie » manquante');
        else {
          var n = NetSim.topology.normalize(ex.topologie);
          n.errors.forEach(function (x) { e(w, 'topologie : ' + (x.noeud ? x.noeud + ' ' : '') + x.message); });
          asArray(ex.topologie.nodes).forEach(function (nd) { if (typeof nd.x !== 'number' || typeof nd.y !== 'number') e(w, 'nœud ' + nd.id + ' sans position x, y'); });
        }
        if (!asArray(ex.objectifs).length) e(w, '« objectifs » vide');
      }
      if (ex.type === 'cloud') { if (!isObj(ex.modele)) e(w, '« modele » manquant'); if (!asArray(ex.objectifs).length) e(w, '« objectifs » vide'); }
      if (ex.type === 'panne') {
        if (!isObj(ex.diagnostic) || !asArray(ex.diagnostic.causes).length) e(w, '« diagnostic.causes » manquant');
        if (!ex.indices) e(w, 'un scénario de panne exige ses « indices »');
      }
      if (['topologie', 'panne', 'cloud'].indexOf(ex.type) >= 0) {
        var base = core.base(ex) || {};
        asArray(ex.modifiable).forEach(function (m) {
          var id = m.noeud || m.objet;
          if (!cible(ex, base, id)) e(w, 'modifiable : cible inconnue ' + id);
        });
        var gids = {};
        asArray(ex.objectifs).forEach(function (g) { if (!g.id) e(w, 'objectif sans id'); if (gids[g.id]) e(w, 'objectif en double : ' + g.id); gids[g.id] = 1; if (!g.libelle) e(w, 'objectif ' + g.id + ' sans « libelle »'); });
      }
    });
    return err;
  };
  function verifierIndices(ind, w, e) {
    var lists = Array.isArray(ind) ? [ind] : (isObj(ind) ? Object.keys(ind).map(function (k) { return ind[k]; }) : null);
    if (!lists) { e(w, '« indices » doit être une liste de trois phrases ou un dictionnaire code → liste'); return; }
    lists.forEach(function (l) { if (!Array.isArray(l) || l.length !== 3 || l.some(function (s) { return typeof s !== 'string' || !s.trim(); })) e(w, 'chaque jeu d\'indices compte exactement trois phrases'); });
  }

  var api = { core: core, NetSim: NetSim };

  /* =========================================================================
   * 2. INTERFACE (navigateur seulement)
   * ========================================================================= */

  var STORE_KEY = 'sysbank:labo:v1';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function h(tag, attrs) {
    var n = document.createElement(tag);
    setAttrs(n, attrs);
    for (var i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  }
  function sv(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    setAttrs(n, attrs);
    for (var i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  }
  function setAttrs(n, attrs) {
    if (!attrs) return;
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.setAttribute('class', v);
      else if (k.slice(0, 2) === 'on' && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    });
  }
  function append(n, c) {
    if (c === undefined || c === null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(n, x); }); return; }
    n.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); return n; }
  function paragraphs(text) {
    return String(text || '').split(/\n\s*\n/).filter(function (p) { return p.trim(); }).map(function (p) { return h('p', null, inline(p.trim())); });
  }
  /* Texte avec `code` et **gras**, sans HTML. */
  function inline(t) {
    var out = [], re = /(`[^`]+`|\*\*[^*]+\*\*)/g, last = 0, m;
    while ((m = re.exec(t))) {
      if (m.index > last) out.push(t.slice(last, m.index));
      out.push(m[0][0] === '`' ? h('code', null, m[0].slice(1, -1)) : h('strong', null, m[0].slice(2, -2)));
      last = m.index + m[0].length;
    }
    if (last < t.length) out.push(t.slice(last));
    return out;
  }
  function plural(n, s, p) { return n + ' ' + (n > 1 ? (p || s + 's') : s); }

  /* ---- Progression (localStorage) ---- */
  var store = { v: 1, exos: {} };
  function loadStore() {
    try { var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (s && s.v === 1 && s.exos) store = s; } catch (e) { /* stockage indisponible */ }
  }
  function saveStore() { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* plein ou interdit */ } }
  function exState(key) { return store.exos[key] || (store.exos[key] = { fait: false, essais: 0, indices: 0, etat: null }); }

  var DATA = [], ROOT = null;

  function boot() {
    ROOT = document.getElementById('labo-root');
    var dataEl = document.getElementById('labo-data');
    if (!ROOT || !dataEl) return;
    if (!NetSim) { ROOT.textContent = 'Le moteur du simulateur ne s\'est pas chargé.'; return; }
    try { DATA = JSON.parse(dataEl.textContent || '[]'); } catch (e) { DATA = []; }
    DATA.sort(function (a, b) { return (a.numero || 0) - (b.numero || 0); });
    loadStore();
    ROOT.classList.add('lb');
    window.addEventListener('hashchange', route);
    route();
  }
  api.boot = boot;

  function parseHash() {
    var m = /^#\/m\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?/.exec(location.hash || '');
    return m ? { mod: m[1], ex: m[2] || null } : null;
  }
  var current = null;
  function route() {
    if (current && current.player) current.player.stop();
    current = null;
    var r = parseHash();
    var mod = r && DATA.filter(function (m) { return m.id === r.mod; })[0];
    if (!mod) { renderMap(); return; }
    var ex = r.ex && mod.exercices.filter(function (e) { return e.id === r.ex; })[0];
    if (!ex) {
      ex = mod.exercices.filter(function (e) { return !exState(mod.id + '/' + e.id).fait; })[0] || mod.exercices[0];
      history.replaceState(null, '', '#/m/' + mod.id + '/' + ex.id);
    }
    renderExercise(mod, ex);
  }

  /* ---- Carte des modules ---- */
  var TYPE_LIB = { calcul: 'calcul', vlsm: 'découpage', ordre: 'ordre', topologie: 'topologie', cloud: 'cloud', panne: 'panne' };
  function renderMap() {
    clear(ROOT);
    document.title = document.title.replace(/^[^·]*· /, '');
    var total = 0, faits = 0;
    DATA.forEach(function (m) { m.exercices.forEach(function (e) { total++; if (exState(m.id + '/' + e.id).fait) faits++; }); });
    if (!DATA.length) { ROOT.appendChild(h('p', { class: 'lb-empty' }, 'Aucun module n\'est encore publié.')); return; }
    ROOT.appendChild(h('div', { class: 'lb-prog' },
      h('div', { class: 'lb-prog-txt' }, h('strong', null, faits + ' / ' + total), ' exercices réussis'),
      h('div', { class: 'lb-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(faits), 'aria-label': 'Progression dans le laboratoire' },
        h('span', { style: 'width:' + (total ? Math.round(100 * faits / total) : 0) + '%' }))));
    var grid = h('ol', { class: 'lb-map' });
    DATA.forEach(function (m) {
      var n = m.exercices.length, f = 0, started = false;
      var dots = h('span', { class: 'lb-dots', 'aria-hidden': 'true' });
      m.exercices.forEach(function (e) {
        var s = exState(m.id + '/' + e.id);
        if (s.fait) f++;
        if (s.essais) started = true;
        dots.appendChild(h('i', { class: s.fait ? 'ok' : s.essais ? 'wip' : '' }));
      });
      var types = {};
      m.exercices.forEach(function (e) { types[TYPE_LIB[e.type] || e.type] = 1; });
      grid.appendChild(h('li', { class: 'lb-card' + (f === n ? ' done' : '') },
        h('a', { href: '#/m/' + m.id, 'aria-label': 'Module ' + (m.numero || '') + ' : ' + m.titre + ', ' + f + ' exercices réussis sur ' + n },
          h('span', { class: 'lb-num' }, String(m.numero || '').padStart(2, '0')),
          h('span', { class: 'lb-card-t' }, m.titre),
          m.resume ? h('span', { class: 'lb-card-r' }, m.resume) : null,
          h('span', { class: 'lb-card-f' }, dots, h('span', null, f + '/' + n), h('span', { class: 'lb-tags' }, Object.keys(types).join(' · '))),
          h('span', { class: 'lb-go' }, f === n ? 'Revoir' : started ? 'Reprendre' : 'Commencer'))));
    });
    ROOT.appendChild(grid);
  }

  /* ---- Exercice ---- */
  function renderExercise(mod, ex) {
    clear(ROOT);
    var key = mod.id + '/' + ex.id;
    var st = exState(key);
    var ctx = { mod: mod, ex: ex, key: key, st: st, etat: st.etat ? core.clone(st.etat) : core.etatInitial(ex), verdict: null, hintCode: null, els: {} };
    if (ex.type === 'ordre' && (!ctx.etat.ordre || ctx.etat.ordre.length !== (ex.elements || []).length)) ctx.etat.ordre = core.etatInitial(ex).ordre;
    current = ctx;
    var idx = mod.exercices.indexOf(ex);

    var steps = h('ol', { class: 'lb-steps', 'aria-label': 'Exercices du module' });
    mod.exercices.forEach(function (e, i) {
      var s = exState(mod.id + '/' + e.id);
      steps.appendChild(h('li', null, h('a', { href: '#/m/' + mod.id + '/' + e.id, class: (s.fait ? 'ok' : s.essais ? 'wip' : '') + (e === ex ? ' cur' : ''), 'aria-current': e === ex ? 'step' : null, title: e.titre },
        h('span', { class: 'n' }, String(i + 1)), h('span', { class: 't' }, e.titre))));
    });
    ROOT.appendChild(h('nav', { class: 'lb-crumbs', 'aria-label': 'Fil d\'Ariane' },
      h('a', { href: '#' }, '← Carte des modules'), h('span', null, 'Module ' + (mod.numero || '') + ' · ' + mod.titre)));
    ROOT.appendChild(steps);

    var art = h('article', { class: 'lb-ex lb-t-' + ex.type, 'aria-labelledby': 'lb-ex-titre' });
    art.appendChild(h('header', { class: 'lb-ex-h' },
      h('p', { class: 'eyebrow' }, 'Exercice ' + (idx + 1) + ' sur ' + mod.exercices.length + ' · ' + (TYPE_LIB[ex.type] || ex.type) + (ex.oracle ? ' · rejoué en netns' : '')),
      h('h2', { id: 'lb-ex-titre' }, ex.titre, st.fait ? h('span', { class: 'lb-badge ok' }, 'réussi') : null)));
    if (ex.concept) art.appendChild(h('details', { class: 'lb-concept', open: !st.essais },
      h('summary', null, 'Le concept'), h('div', { class: 'lb-concept-b' }, paragraphs(ex.concept))));
    art.appendChild(h('div', { class: 'lb-consigne' }, h('span', { class: 'lb-k' }, 'Consigne'), h('p', null, inline(ex.consigne))));
    var work = h('div', { class: 'lb-work' });
    art.appendChild(work);
    ctx.els.work = work;

    var btnCheck = h('button', { type: 'button', class: 'lb-btn primary', onclick: function () { verifier(ctx); } },
      ex.type === 'topologie' || ex.type === 'panne' || ex.type === 'cloud' ? '▶ Tester' : 'Vérifier');
    var btnHint = h('button', { type: 'button', class: 'lb-btn', disabled: true, onclick: function () { indiceSuivant(ctx); } }, 'Indice');
    var btnReset = h('button', { type: 'button', class: 'lb-btn ghost', onclick: function () {
      if (!confirm('Revenir à l\'état de départ de cet exercice ?')) return;
      st.etat = null; saveStore(); renderExercise(mod, ex);
    } }, 'Repartir de zéro');
    ctx.els.btnHint = btnHint;
    var actions = h('div', { class: 'lb-actions' }, btnCheck, btnHint, btnReset);
    art.appendChild(actions);
    var verdict = h('section', { class: 'lb-verdict', 'aria-live': 'polite', 'aria-label': 'Résultat' });
    art.appendChild(verdict);
    ctx.els.verdict = verdict;

    var prev = mod.exercices[idx - 1], next = mod.exercices[idx + 1];
    art.appendChild(h('nav', { class: 'lb-pn', 'aria-label': 'Exercice précédent ou suivant' },
      prev ? h('a', { href: '#/m/' + mod.id + '/' + prev.id }, '← ' + prev.titre) : h('span'),
      next ? h('a', { href: '#/m/' + mod.id + '/' + next.id }, next.titre + ' →') : h('a', { href: '#' }, 'Carte des modules →')));
    ROOT.appendChild(art);

    if (ex.type === 'calcul') workCalcul(ctx);
    else if (ex.type === 'vlsm') workVlsm(ctx);
    else if (ex.type === 'ordre') workOrdre(ctx);
    else if (ex.type === 'cloud') workCloud(ctx);
    else workTopo(ctx);
    var t = document.getElementById('lb-ex-titre');
    if (t && parseHash() && document.activeElement === document.body) t.setAttribute('tabindex', '-1');
  }

  function persist(ctx) { ctx.st.etat = core.clone(ctx.etat); saveStore(); }

  function verifier(ctx) {
    var v = core.evaluer(ctx.mod.id, ctx.ex, ctx.etat);
    ctx.verdict = v;
    ctx.st.essais++;
    if (v.ok && !ctx.st.fait) ctx.st.fait = true;
    persist(ctx);
    var code = v.principal_diagnostic ? v.principal_diagnostic.code + ':' + v.principal_diagnostic.constat : v.principal ? v.principal.code + ':' + (v.principal.champ || v.principal.noeud || '') : null;
    if (code !== ctx.hintCode) { ctx.hintCode = code; ctx.hints = 0; }
    if (ctx.onVerdict) ctx.onVerdict(v);
    renderVerdict(ctx);
  }
  function indiceSuivant(ctx) {
    var list = core.indices(ctx.ex, ctx.verdict);
    if (ctx.hints < list.length) { ctx.hints++; ctx.st.indices++; saveStore(); }
    renderVerdict(ctx);
    if (ctx.onHint) ctx.onHint(ctx.hints);
    var last = ctx.els.verdict.querySelector('.lb-hints li:last-child');
    if (last) last.focus();
  }

  var COUCHE_LIB = { 1: '1 (lien)', 2: '2 (liaison)', 3: '3 (réseau)', 4: '4 (transport)', 7: '7 (application)', tunnel: 'tunnel' };
  function renderVerdict(ctx) {
    var v = ctx.verdict, box = clear(ctx.els.verdict), ex = ctx.ex;
    if (!v) return;
    ctx.els.btnHint.disabled = v.ok;
    if (v.ok) {
      box.className = 'lb-verdict ok';
      box.appendChild(h('p', { class: 'lb-v-t' }, h('span', { class: 'lb-ico', 'aria-hidden': 'true' }, '✓'), ex.type === 'calcul' || ex.type === 'vlsm' || ex.type === 'ordre' ? 'Tout est juste.' : 'Objectifs atteints.'));
      if (v.objectifs.length) box.appendChild(objectifsList(ctx, v));
      ctx.els.btnHint.textContent = 'Indice';
      return;
    }
    var d = v.principal_diagnostic || v.principal;
    box.className = 'lb-verdict bad';
    var where = [];
    if (d && !(ex.type === 'panne' && v.principal_diagnostic)) {
      if (d.noeud) where.push(['nœud', d.noeud]);
      if (d.interface) where.push(['interface', d.interface]);
      if (d.champ && ex.type !== 'calcul' && ex.type !== 'ordre') where.push(['champ', d.champ]);
      if (d.champ && ex.type === 'calcul') { var c = (ex.champs || []).filter(function (x) { return x.id === d.champ; })[0]; where.push(['champ', c ? c.libelle : d.champ]); }
      if (d.chaine) where.push(['chaîne', (d.table ? d.table + '/' : '') + d.chaine]);
      if (d.sens) where.push(['sens', d.sens]);
      if (d.couche) where.push(['couche', COUCHE_LIB[d.couche] || d.couche]);
      if (d.etape) where.push(['étape', '#' + d.etape]);
    }
    if (ex.type === 'panne' && v.principal_diagnostic) {
      box.appendChild(h('p', { class: 'lb-v-t' }, h('span', { class: 'lb-ico', 'aria-hidden': 'true' }, '✗'), 'Le service ne fonctionne pas encore.'));
      box.appendChild(h('p', { class: 'lb-v-c' }, v.principal_diagnostic.constat));
    } else if (d) {
      box.appendChild(h('p', { class: 'lb-v-t' }, h('span', { class: 'lb-ico', 'aria-hidden': 'true' }, '✗'),
        h('span', { class: 'lb-v-type' }, 'Type d\'erreur : ', h('strong', null, d.titre)), d.categorie ? h('span', { class: 'lb-chip' }, d.categorie) : null));
      if (d.constat) box.appendChild(h('p', { class: 'lb-v-c' }, d.constat));
      if (where.length) box.appendChild(h('p', { class: 'lb-v-w' }, h('span', { class: 'lb-k' }, 'Où'), where.map(function (w) { return h('span', { class: 'lb-chip bad' }, h('small', null, w[0]), ' ', w[1]); })));
    }
    if (ex.type === 'calcul') {
      var faux = Object.keys(v.champs).filter(function (k) { return !v.champs[k].ok; }).length;
      if (faux > 1) box.appendChild(h('p', { class: 'lb-v-n' }, plural(faux, 'champ') + ' à revoir, marqués en rouge. Les indices portent sur le premier.'));
    }
    if (v.objectifs.length) box.appendChild(objectifsList(ctx, v));
    var list = core.indices(ex, v);
    var shown = Math.min(ctx.hints || 0, list.length);
    if (shown) {
      var ol = h('ol', { class: 'lb-hints', 'aria-label': 'Indices révélés' });
      for (var i = 0; i < shown; i++) ol.appendChild(h('li', { tabindex: '-1' }, h('span', { class: 'lb-k' }, 'Indice ' + (i + 1)), ' ', list[i]));
      box.appendChild(ol);
    }
    ctx.els.btnHint.disabled = shown >= list.length;
    ctx.els.btnHint.textContent = list.length ? (shown >= list.length ? 'Plus d\'indice' : 'Indice ' + (shown + 1) + ' sur ' + list.length) : 'Indice';
  }
  function objectifsList(ctx, v) {
    var ul = h('ul', { class: 'lb-goals', 'aria-label': 'Objectifs' });
    v.objectifs.forEach(function (o) {
      ul.appendChild(h('li', { class: o.ok ? 'ok' : 'bad' },
        h('span', { class: 'lb-ico', 'aria-hidden': 'true' }, o.ok ? '✓' : '✗'),
        h('span', { class: 'sr' }, o.ok ? 'atteint : ' : 'non atteint : '),
        h('span', { class: 'lb-g-t' }, o.libelle || o.id),
        ctx.replay && (o.evenements || (o.resultat && o.resultat.etapes)) ? h('button', { type: 'button', class: 'lb-mini', onclick: function () { ctx.replay(o); }, 'aria-label': 'Rejouer le trajet de l\'objectif : ' + (o.libelle || o.id) }, 'rejouer') : null));
    });
    return ul;
  }

  /* ---- Grilles de bits ---- */
  var POIDS = [128, 64, 32, 16, 8, 4, 2, 1];
  function bitsDe(adresse) { var b = NetSim.ip.toBinary(String(adresse).split('/')[0]); return b ? b.bits : null; }
  function bitGrid(o) {
    // o : { bits, prefixe, editable, nOctets, onToggle(i), label, bad: [indices], badOctets: [1..4], diff: [i] }
    var n = o.nOctets || 4;
    var wrap = h('div', { class: 'lb-bits' + (o.editable ? ' edit' : ''), role: o.editable ? 'group' : 'img', 'aria-label': o.label || 'bits' });
    var bad = {}, diff = {};
    (o.bad || []).forEach(function (i) { bad[i] = 1; });
    (o.diff || []).forEach(function (i) { diff[i] = 1; });
    var cells = [];
    for (var k = 0; k < n; k++) {
      var oct = h('div', { class: 'lb-oct' + ((o.badOctets || []).indexOf(k + 1) >= 0 ? ' bad' : '') });
      var val = 0;
      for (var j = 0; j < 8; j++) if (o.bits[k * 8 + j] === '1') val += POIDS[j];
      oct.appendChild(h('div', { class: 'lb-oct-h' }, h('span', null, n > 1 ? 'octet ' + (k + 1) : 'octet'), h('b', null, o.decimal === false ? '?' : String(val))));
      var row = h('div', { class: 'lb-oct-b' });
      for (var j2 = 0; j2 < 8; j2++) {
        var i = k * 8 + j2, b = o.bits[i] === '1';
        var cls = 'lb-bit' + (b ? ' one' : '') + (o.prefixe !== undefined && o.prefixe !== null ? (i < o.prefixe ? ' net' : ' host') : '') + (i === o.prefixe ? ' cut' : '') + (bad[i] ? ' bad' : '') + (diff[i] ? ' diff' : '');
        var cell = o.editable
          ? h('button', { type: 'button', class: cls, 'aria-pressed': b ? 'true' : 'false', 'data-i': String(i), 'aria-label': 'octet ' + (k + 1) + ', bit de poids ' + POIDS[j2] + (bad[i] ? ', faux' : ''), text: b ? '1' : '0' })
          : h('span', { class: cls, text: b ? '1' : '0' });
        cells.push(cell);
        row.appendChild(h('div', { class: 'lb-bitc' }, cell, h('small', { 'aria-hidden': 'true' }, String(POIDS[j2]))));
      }
      oct.appendChild(row);
      wrap.appendChild(oct);
    }
    if (o.editable) {
      wrap.addEventListener('click', function (e) {
        var t = e.target.closest('.lb-bit');
        if (t) o.onToggle(Number(t.getAttribute('data-i')));
      });
      wrap.addEventListener('keydown', function (e) {
        var t = e.target.closest('.lb-bit');
        if (!t) return;
        var i = Number(t.getAttribute('data-i')), j = null;
        if (e.key === 'ArrowRight') j = Math.min(cells.length - 1, i + 1);
        if (e.key === 'ArrowLeft') j = Math.max(0, i - 1);
        if (j !== null) { e.preventDefault(); cells[j].focus(); }
      });
    }
    if (o.prefixe !== undefined && o.prefixe !== null) {
      wrap.appendChild(h('div', { class: 'lb-bits-leg', 'aria-hidden': 'true' }, h('span', { class: 'net' }, 'partie réseau (' + o.prefixe + ' bits)'), h('span', { class: 'host' }, 'partie hôte (' + (8 * n - o.prefixe) + ' bits)')));
    }
    return wrap;
  }
  function dottedFromBits(b) { var o = []; for (var k = 0; k < 4; k++) o.push(parseInt(b.slice(k * 8, k * 8 + 8), 2)); return o.join('.'); }

  /* ---- Exercice de calcul ---- */
  function workCalcul(ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var vis = h('div', { class: 'lb-visuel' });
    var hintDiffs = [];
    var figureDe = function (vz, into) {
      if (vz.octet !== undefined) {
        into.appendChild(h('figure', { class: 'lb-fig' }, bitGrid({ bits: bitsDe(vz.octet + '.0.0.0').slice(0, 8), nOctets: 1, decimal: vz.decimal === true, label: vz.libelle || 'octet' }), h('figcaption', null, vz.libelle || ('octet ' + vz.octet))));
      } else if (vz.bits !== undefined) {
        into.appendChild(h('figure', { class: 'lb-fig' }, bitGrid({ bits: String(vz.bits), nOctets: String(vz.bits).length / 8, decimal: vz.decimal === true, label: vz.libelle || 'bits' }), vz.libelle ? h('figcaption', null, vz.libelle) : null));
      } else if (vz.paire) {
        var fig = h('figure', { class: 'lb-fig lb-paire', 'data-paire': vz.paire.join(' ') });
        vz.paire.forEach(function (c) {
          var p = NetSim.ip.parseCidr(c, {});
          fig.appendChild(h('div', { class: 'lb-paire-l' }, h('code', null, c), bitGrid({ bits: bitsDe(c), prefixe: p.prefix, label: c })));
        });
        if (vz.libelle) fig.appendChild(h('figcaption', null, vz.libelle));
        hintDiffs.push(fig);
        into.appendChild(fig);
      } else if (vz.adresse) {
        var fg = h('figure', { class: 'lb-fig lb-fig-et' }, h('div', { class: 'lb-row-l' }, h('span', null, 'adresse'), bitGrid({ bits: bitsDe(vz.adresse), prefixe: vz.prefixe, label: vz.libelle || vz.adresse })));
        if (vz.prefixe !== undefined && vz.masque !== false) fg.appendChild(h('div', { class: 'lb-row-l' }, h('span', null, 'masque /' + vz.prefixe), bitGrid({ bits: bitsDe(NetSim.ip.prefixToMask(vz.prefixe)), prefixe: vz.prefixe, decimal: false, label: 'masque /' + vz.prefixe })));
        fg.appendChild(h('figcaption', null, vz.libelle || vz.adresse));
        into.appendChild(fg);
      }
    };
    (ex.visuel || []).forEach(function (vz) { figureDe(vz, vis); });
    if (vis.childNodes.length) work.appendChild(vis);

    var form = h('div', { class: 'lb-fields' });
    var rows = {};
    (ex.champs || []).forEach(function (c) {
      var id = 'lb-f-' + ex.id + '-' + c.id;
      var row = h('div', { class: 'lb-field' + (c.saisie === 'bits32' || c.visuel ? ' wide' : ''), 'data-champ': c.id });
      var lab = h('label', { for: id, class: 'lb-field-l' }, inline(c.libelle || c.id));
      var msg = h('p', { class: 'lb-field-m', id: id + '-m', 'aria-live': 'polite' });
      var ctrl, grid = null;
      var val = ctx.etat.reponses[c.id] !== undefined ? String(ctx.etat.reponses[c.id]) : '';
      var set = function (v) { ctx.etat.reponses[c.id] = v; persist(ctx); row.classList.remove('bad', 'ok'); msg.textContent = ''; };
      if (c.saisie === 'bits8' || c.saisie === 'bits32') {
        var nb = c.saisie === 'bits8' ? 8 : 32;
        var holder = h('div', { class: 'lb-gridhold', id: id });
        var draw = function (bad, badOct) {
          var bits = (ctx.etat.reponses[c.id] || '').replace(/[^01]/g, '');
          while (bits.length < nb) bits += '0';
          clear(holder).appendChild(bitGrid({ bits: bits, nOctets: nb / 8, editable: true, label: c.libelle, bad: bad, badOctets: badOct, onToggle: function (i) {
            var b = bits.split(''); b[i] = b[i] === '1' ? '0' : '1';
            var s = b.join('');
            set(nb === 32 ? s.match(/.{8}/g).join('.') : s);
            draw();
            var cell = holder.querySelector('[data-i="' + i + '"]'); if (cell) cell.focus();
          } }));
        };
        draw();
        ctrl = holder;
        rows[c.id] = { row: row, msg: msg, draw: draw };
      } else if (c.saisie === 'choix' || c.question === 'categorie' || c.saisie === 'ouinon' || c.question === 'appartenance' || c.question === 'chevauchement') {
        var opts = c.choix || (c.question === 'categorie' ? core.CATEGORIES : [{ valeur: 'oui', libelle: 'oui' }, { valeur: 'non', libelle: 'non' }]);
        if (c.saisie === 'ouinon' || ((c.question === 'appartenance' || c.question === 'chevauchement') && !c.choix)) {
          ctrl = h('div', { class: 'lb-seg', role: 'radiogroup', id: id, 'aria-labelledby': id + '-l' });
          opts.forEach(function (o) {
            var b = h('button', { type: 'button', role: 'radio', 'aria-checked': val === o.valeur ? 'true' : 'false', class: val === o.valeur ? 'on' : '', text: o.libelle });
            b.addEventListener('click', function () {
              Array.prototype.forEach.call(ctrl.children, function (x) { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); });
              b.classList.add('on'); b.setAttribute('aria-checked', 'true'); set(o.valeur);
            });
            ctrl.appendChild(b);
          });
          lab.setAttribute('id', id + '-l');
        } else {
          ctrl = h('select', { id: id, 'aria-describedby': id + '-m' }, h('option', { value: '' }, '— choisir —'), opts.map(function (o) { return h('option', { value: o.valeur, selected: val === o.valeur }, o.libelle); }));
          ctrl.addEventListener('change', function () { set(ctrl.value); });
        }
        rows[c.id] = { row: row, msg: msg };
      } else {
        var input = h('input', { id: id, type: 'text', inputmode: c.saisie === 'nombre' || c.question === 'nb_hotes' || c.question === 'prefixe' || c.question === 'octet-decimal' ? 'numeric' : 'decimal', autocomplete: 'off', spellcheck: 'false', value: val, placeholder: c.aide || (c.question === 'nb_hotes' || c.question === 'octet-decimal' || c.saisie === 'nombre' ? 'nombre' : c.question === 'prefixe' ? '/n' : 'a.b.c.d'), 'aria-describedby': id + '-m', class: 'lb-in' });
        ctrl = h('div', { class: 'lb-inhold' }, input);
        if (c.saisie === 'adresse') {
          grid = h('div', { class: 'lb-gridhold' });
          var drawG = function (bad, badOct) {
            var v = input.value.trim(), b = NetSim.ip.isIPv4(v) ? bitsDe(v) : '00000000000000000000000000000000';
            clear(grid).appendChild(bitGrid({ bits: b, editable: true, label: 'bits de ' + (c.libelle || c.id), bad: bad, badOctets: badOct, onToggle: function (i) {
              var a = b.split(''); a[i] = a[i] === '1' ? '0' : '1';
              input.value = dottedFromBits(a.join('')); set(input.value); drawG();
              var cell = grid.querySelector('[data-i="' + i + '"]'); if (cell) cell.focus();
            } }));
          };
          drawG();
          input.addEventListener('input', function () { set(input.value); drawG(); });
          ctrl.appendChild(grid);
          rows[c.id] = { row: row, msg: msg, draw: drawG, input: input };
        } else {
          input.addEventListener('input', function () { set(input.value); });
          rows[c.id] = { row: row, msg: msg, input: input };
        }
        input.addEventListener('keydown', function (e) { if (e.key === 'Enter') verifier(ctx); });
      }
      row.appendChild(lab);
      var fc = h('div', { class: 'lb-field-c' }, ctrl, msg);
      if (c.visuel) { var cv = h('div', { class: 'lb-visuel in-field' }); asArray(c.visuel).forEach(function (vz) { figureDe(vz, cv); }); fc.insertBefore(cv, ctrl); }
      row.appendChild(fc);
      form.appendChild(row);
    });
    work.appendChild(form);
    ctx.onVerdict = function (v) {
      Object.keys(rows).forEach(function (k) {
        var r = v.champs[k], R = rows[k];
        if (!r) return;
        R.row.classList.toggle('bad', !r.ok && !r.vide);
        R.row.classList.toggle('vide', !!r.vide);
        R.row.classList.toggle('ok', r.ok);
        if (R.input) R.input.setAttribute('aria-invalid', r.ok ? 'false' : 'true');
        clear(R.msg);
        if (r.ok) R.msg.appendChild(h('span', { class: 'okt' }, '✓ juste'));
        else if (r.diagnostic) {
          R.msg.appendChild(h('span', { class: 'badt' }, r.vide ? '○ ' : '✗ ', r.diagnostic.titre));
          if (r.octets && r.octets.length && !(r.diagnostic.constat || '').match(/octet/)) R.msg.appendChild(h('span', null, ' · octet' + (r.octets.length > 1 ? 's ' : ' ') + r.octets.join(', ')));
          if (r.diagnostic.constat && !r.vide) R.msg.appendChild(h('span', { class: 'lb-field-k' }, ' — ' + r.diagnostic.constat));
        }
        if (R.draw) R.draw(null, r.ok ? null : r.octets);
      });
      ctx.applyBits = function (level) {
        // Au deuxième indice, les bits faux du champ principal sont surlignés (jamais corrigés).
        var d = v.principal; if (!d) return;
        var r = v.champs[d.champ], R = rows[d.champ];
        if (R && R.draw && r && r.bits && level >= 2) R.draw(r.bits, r.octets);
        if (level >= 3) hintDiffs.forEach(function (fig) { markPairDiff(fig, ex, v); });
      };
      if (ctx.hints) ctx.applyBits(ctx.hints);
    };
    ctx.onHint = function (n) { if (ctx.applyBits) ctx.applyBits(n); };
  }
  function markPairDiff(fig, ex, v) {
    // Troisième indice d'une comparaison : les bits qui diffèrent dans la partie réseau.
    var pair = (fig.getAttribute('data-paire') || '').split(' ');
    var champ = (ex.champs || []).filter(function (c) { return c.id === v.principal.champ; })[0];
    if (!champ || !champ.entree) return;
    var e = champ.entree, cmp = champ.question === 'appartenance' ? [e.reseau, e.adresse] : [e.a, e.b];
    if (pair[0].split('/')[0] !== String(cmp[0]).split('/')[0]) return;
    var r = v.champs[champ.id];
    if (!r || !r.bits) return;
    var grids = fig.querySelectorAll('.lb-bits');
    Array.prototype.forEach.call(grids, function (g) {
      var bits = g.querySelectorAll('.lb-bit');
      // On encadre la zone à comparer (la partie réseau la plus courte), sans colorer les bits
      // qui diffèrent : ce serait donner le verdict.
      for (var i = 0; i < (r.prefixe_compare || 0); i++) if (bits[i]) bits[i].classList.add('cmp');
    });
    fig.classList.add('hinted');
  }

  /* ---- VLSM ---- */
  function workVlsm(ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var base = NetSim.ip.parseCidr(ex.base, {});
    var ruler = h('div', { class: 'lb-ruler' });
    var form = h('div', { class: 'lb-fields' });
    var rows = {};
    var besoins = Array.isArray(ex.besoins) ? ex.besoins : Object.keys(ex.besoins || {}).map(function (k) { return { nom: k, hotes: ex.besoins[k] }; });
    var drawRuler = function () {
      var W = 1000, H = 64;
      var s = sv('svg', { viewBox: '0 0 ' + W + ' ' + (H + 26), class: 'lb-ruler-svg', role: 'img', 'aria-label': 'Occupation du bloc ' + ex.base });
      s.appendChild(sv('rect', { x: 0, y: 8, width: W, height: H, rx: 6, class: 'lb-r-base' }));
      // Un sous-réseau qui en chevauche un autre descend d'une voie : les deux restent lisibles.
      var items = [], lanes = [];
      (ex.champs || []).forEach(function (c, i) {
        var v = String(ctx.etat.reponses[c.id] || '').trim();
        var p = NetSim.ip.parseCidr(v, {});
        if (!p.ok) return;
        var over = items.some(function (q) { return p.networkN < q.p.networkN + q.p.size && q.p.networkN < p.networkN + p.size; });
        var lane = 0;
        while ((lanes[lane] || []).some(function (q) { return p.networkN < q.networkN + q.size && q.networkN < p.networkN + p.size; })) lane++;
        (lanes[lane] = lanes[lane] || []).push(p);
        items.push({ c: c, i: i, v: v, p: p, lane: lane, over: over });
      });
      var nL = Math.max(1, lanes.length), LH = (H - (nL - 1) * 3) / nL;
      items.forEach(function (it) {
        var p = it.p, c = it.c;
        var x = (p.networkN - base.networkN) / base.size * W, w = p.size / base.size * W;
        var out = p.networkN < base.networkN || p.networkN + p.size > base.networkN + base.size;
        var over = it.over || items.some(function (q) { return q !== it && p.networkN < q.p.networkN + q.p.size && q.p.networkN < p.networkN + p.size; });
        var cls = 'lb-r-sn c' + (it.i % 6) + (out ? ' out' : '') + (over ? ' over' : '');
        var xx = Math.max(0, Math.min(W - 4, x)), ww = Math.max(4, Math.min(w, W - xx));
        var y = 8 + it.lane * (LH + 3);
        s.appendChild(sv('rect', { x: xx, y: y, width: ww, height: LH, class: cls }, sv('title', null, (c.libelle || c.id) + ' : ' + it.v)));
        if (ww > 9 * String(c.id).length + 10) s.appendChild(sv('text', { x: xx + ww / 2, y: y + LH / 2 + 5, 'text-anchor': 'middle', class: 'lb-r-t' }, c.id));
      });
      s.appendChild(sv('text', { x: 0, y: H + 24, class: 'lb-r-a' }, base.network));
      s.appendChild(sv('text', { x: W, y: H + 24, 'text-anchor': 'end', class: 'lb-r-a' }, base.broadcast));
      clear(ruler).appendChild(s);
    };
    (ex.champs || []).forEach(function (c) {
      var id = 'lb-f-' + ex.id + '-' + c.id;
      var bz = besoins.filter(function (b) { return b.nom === c.id; })[0];
      var input = h('input', { id: id, type: 'text', class: 'lb-in', autocomplete: 'off', spellcheck: 'false', placeholder: 'a.b.c.d/n', value: ctx.etat.reponses[c.id] || '', 'aria-describedby': id + '-m' });
      var msg = h('p', { class: 'lb-field-m', id: id + '-m', 'aria-live': 'polite' });
      var row = h('div', { class: 'lb-field' }, h('label', { for: id, class: 'lb-field-l' }, c.libelle || c.id, bz ? h('small', null, ' · ' + bz.hotes + ' hôtes') : null), h('div', { class: 'lb-field-c' }, h('div', { class: 'lb-inhold' }, input), msg));
      input.addEventListener('input', function () { ctx.etat.reponses[c.id] = input.value; persist(ctx); row.classList.remove('bad', 'ok'); msg.textContent = ''; drawRuler(); });
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') verifier(ctx); });
      rows[c.id] = { row: row, msg: msg, input: input };
      form.appendChild(row);
    });
    work.appendChild(h('figure', { class: 'lb-fig lb-ruler-fig' }, ruler, h('figcaption', null, 'Le bloc ' + ex.base + ' de gauche à droite : chaque sous-réseau proposé y prend sa place.')));
    work.appendChild(form);
    drawRuler();
    ctx.onVerdict = function (v) {
      Object.keys(rows).forEach(function (k) {
        var r = v.champs[k], R = rows[k];
        R.row.classList.toggle('bad', !!r && !r.ok);
        R.row.classList.toggle('ok', !!r && r.ok && v.ok);
        clear(R.msg);
        if (r && !r.ok && r.diagnostic) R.msg.appendChild(h('span', { class: 'badt' }, '✗ ' + r.diagnostic.titre));
      });
    };
  }

  /* ---- Ordre ---- */
  function workOrdre(ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var byId = {};
    (ex.elements || []).forEach(function (e) { byId[e.id] = e; });
    var live = h('p', { class: 'sr', 'aria-live': 'assertive' });
    var list = h('ol', { class: 'lb-order', 'aria-label': 'Éléments à ordonner. Saisis un élément avec Espace, déplace-le avec les flèches, relâche avec Espace.' });
    var pile = ex.rendu === 'pile' ? h('div', { class: 'lb-pile', 'aria-hidden': 'true' }) : null;
    var bad = {};
    var grabbed = null;
    function move(from, to) {
      if (to < 0 || to >= ctx.etat.ordre.length || from === to) return;
      var o = ctx.etat.ordre, x = o.splice(from, 1)[0];
      o.splice(to, 0, x);
      bad = {};
      persist(ctx);
      draw();
      live.textContent = (byId[x].libelle || x) + ' : position ' + (to + 1) + ' sur ' + o.length + '.';
      var li = list.children[to]; if (li) li.focus();
    }
    function draw() {
      clear(list);
      ctx.etat.ordre.forEach(function (id, i) {
        var e = byId[id] || { id: id, libelle: id };
        var li = h('li', { class: 'lb-oi' + (bad[i] ? ' bad' : '') + (grabbed === i ? ' grab' : ''), tabindex: '0', 'data-i': String(i), 'aria-roledescription': 'élément déplaçable', 'aria-label': (i + 1) + '. ' + e.libelle + (e.detail ? ', ' + e.detail : '') + (bad[i] ? ', mal placé' : '') + (grabbed === i ? ', saisi' : '') },
          h('span', { class: 'lb-grip', 'aria-hidden': 'true' }, '⠿'),
          h('span', { class: 'lb-oi-n', 'aria-hidden': 'true' }, String(i + 1)),
          h('span', { class: 'lb-oi-t' }, h('b', null, e.libelle), e.detail ? h('small', null, e.detail) : null),
          bad[i] ? h('span', { class: 'lb-oi-x', 'aria-hidden': 'true' }, 'mal placé') : null,
          h('span', { class: 'lb-oi-b' },
            h('button', { type: 'button', class: 'lb-mini', tabindex: '-1', 'aria-label': 'Monter ' + e.libelle, disabled: i === 0, onclick: function (ev) { ev.stopPropagation(); move(i, i - 1); } }, '↑'),
            h('button', { type: 'button', class: 'lb-mini', tabindex: '-1', 'aria-label': 'Descendre ' + e.libelle, disabled: i === ctx.etat.ordre.length - 1, onclick: function (ev) { ev.stopPropagation(); move(i, i + 1); } }, '↓')));
        li.addEventListener('keydown', function (ev) {
          if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); grabbed = grabbed === i ? null : i; draw(); list.children[i].focus(); live.textContent = grabbed === null ? e.libelle + ' relâché.' : e.libelle + ' saisi. Flèches pour déplacer.'; }
          else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
            ev.preventDefault();
            var to = i + (ev.key === 'ArrowUp' ? -1 : 1);
            if (grabbed === i || ev.altKey) { grabbed = grabbed === i ? to : grabbed; move(i, to); }
            else if (list.children[to]) list.children[to].focus();
          } else if (ev.key === 'Escape' && grabbed !== null) { grabbed = null; draw(); list.children[i].focus(); }
        });
        li.querySelector('.lb-grip').addEventListener('pointerdown', function (ev) { startDrag(ev, li, i); });
        list.appendChild(li);
      });
      if (pile) drawPile();
    }
    function drawPile() {
      clear(pile);
      var holder = pile;
      ctx.etat.ordre.forEach(function (id, i) {
        var e = byId[id];
        var box = h('div', { class: 'lb-pile-b d' + Math.min(i, 5) + (bad[i] ? ' bad' : '') }, h('span', { class: 'lb-pile-t' }, e.libelle));
        holder.appendChild(box);
        holder = box;
      });
    }
    function startDrag(ev, li, i) {
      ev.preventDefault();
      var rects = Array.prototype.map.call(list.children, function (c) { return c.getBoundingClientRect(); });
      var y0 = ev.clientY, cur = i;
      li.classList.add('drag');
      li.setPointerCapture && li.setPointerCapture(ev.pointerId);
      function mv(e) {
        var dy = e.clientY - y0;
        li.style.transform = 'translateY(' + dy + 'px)';
        var mid = rects[i].top + rects[i].height / 2 + dy, to = i;
        for (var k = 0; k < rects.length; k++) if (mid > rects[k].top && mid < rects[k].bottom) to = k;
        cur = to;
        Array.prototype.forEach.call(list.children, function (c, k) { c.classList.toggle('drop', k === to && k !== i); });
      }
      function up() {
        li.removeEventListener('pointermove', mv); li.removeEventListener('pointerup', up); li.removeEventListener('pointercancel', up);
        li.style.transform = '';
        li.classList.remove('drag');
        if (cur !== i) move(i, cur); else draw();
      }
      li.addEventListener('pointermove', mv); li.addEventListener('pointerup', up); li.addEventListener('pointercancel', up);
    }
    var wrap = h('div', { class: 'lb-order-w' + (pile ? ' with-pile' : '') }, h('div', null, h('p', { class: 'lb-order-top' }, ex.haut || 'en haut : le premier'), list, h('p', { class: 'lb-order-top' }, ex.bas || 'en bas : le dernier')), pile ? h('figure', { class: 'lb-fig' }, pile, h('figcaption', null, 'L\'encapsulation telle que tu l\'as rangée : chaque couche contient la suivante.')) : null, live);
    work.appendChild(wrap);
    draw();
    ctx.onVerdict = function (v) { bad = {}; v.positions.forEach(function (i) { bad[i] = 1; }); draw(); };
  }

  /* ---- Icônes des nœuds (24 × 24, trait) ---- */
  var ICONES = {
    hote: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20h8"/>',
    serveur: '<rect x="4" y="3" width="16" height="5" rx="1"/><rect x="4" y="10" width="16" height="5" rx="1"/><rect x="4" y="17" width="16" height="4" rx="1"/><path d="M7 5.5h.01M7 12.5h.01M7 19h.01"/>',
    routeur: '<circle cx="12" cy="12" r="9"/><path d="M12 5v5M10 7l2-2 2 2M12 19v-5M10 17l2 2 2-2M5 12h5M7 10l-2 2 2 2M19 12h-5M17 10l2 2-2 2"/>',
    commutateur: '<rect x="2" y="7" width="20" height="10" rx="2"/><path d="M6 10.5h11M15 8.8l2 1.7-2 1.7M18 13.5H7M9 11.8l-2 1.7 2 1.7"/>',
    'pare-feu': '<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M3 9.7h18M3 14.3h18M9 5v4.7M15 5v4.7M6 9.7v4.6M12 9.7v4.6M18 9.7v4.6M9 14.3V19M15 14.3V19"/>',
    dns: '<rect x="3" y="4" width="18" height="16" rx="2"/><text x="12" y="15" text-anchor="middle" font-size="7" font-weight="700" stroke="none" fill="currentColor" font-family="ui-monospace,monospace">DNS</text>',
    web: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M4.5 7.5h15M4.5 16.5h15"/>',
    repartiteur: '<circle cx="7" cy="12" r="2.2"/><path d="M2 12h2.8M9.2 12H21M9 10.6 14.5 6H21M9 13.4l5.5 4.6H21M18.5 4l2.5 2-2.5 2M18.5 10l2.5 2-2.5 2M18.5 16l2.5 2-2.5 2"/>',
    nat: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M6 9.5h9M13 7.7l2 1.8-2 1.8M18 14.5H9M11 12.7l-2 1.8 2 1.8"/>',
    internet: '<path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.7 4.7 0 0 0 7 18.5z"/>',
    vpn: '<path d="M12 3l7 3v5c0 4.6-3 8.2-7 10-4-1.8-7-5.4-7-10V6z"/><rect x="9" y="11" width="6" height="5" rx="1"/><path d="M10.2 11V9.6a1.8 1.8 0 0 1 3.6 0V11"/>',
    vpc: '<rect x="2.5" y="4" width="19" height="16" rx="3" stroke-dasharray="3 2"/><path d="M9 15.5h6.5a2.4 2.4 0 0 0 .3-4.77A3.6 3.6 0 0 0 9.1 10a2.8 2.8 0 0 0-.1 5.5z"/>',
    instance: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
    igw: '<path d="M4 20V9l8-5 8 5v11"/><path d="M9 20v-6h6v6M12 4v5"/>'
  };
  var TYPE_ICONE = { host: 'hote', server: 'serveur', router: 'routeur', firewall: 'pare-feu', switch: 'commutateur' };
  var ICONE_CAT = { hote: 'end', serveur: 'end', dns: 'end', web: 'end', instance: 'end', routeur: 'net', commutateur: 'net', nat: 'net', repartiteur: 'net', igw: 'net', 'pare-feu': 'sec', vpn: 'sec', internet: 'ext', vpc: 'ext' };
  var ICONE_LIB = { hote: 'hôte', serveur: 'serveur', routeur: 'routeur', commutateur: 'commutateur', 'pare-feu': 'pare-feu', dns: 'serveur DNS', web: 'serveur web', repartiteur: 'répartiteur', nat: 'passerelle NAT', internet: 'Internet', vpn: 'extrémité VPN', vpc: 'VPC', instance: 'instance', igw: 'passerelle Internet' };
  function iconeDe(n) { return ICONES[n.icone] ? n.icone : (TYPE_ICONE[n.type] || 'hote'); }
  function iconSvg(name, size) {
    var g = sv('svg', { viewBox: '0 0 24 24', width: size, height: size, x: -size / 2, y: -size / 2, class: 'lb-icon', 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    g.innerHTML = ICONES[name] || ICONES.hote;
    return g;
  }

  /* ---- Topologie : dessin ---- */
  function linkId(l, i) { return l.id || 'l' + (i + 1); }
  function nodeAddrs(n, ifn) {
    var i = (n.interfaces || []).filter(function (x) { return (typeof x === 'string' ? x : x.name) === ifn; })[0];
    return i && typeof i === 'object' ? (i.addresses || []) : [];
  }
  function drawTopo(ctx, doc) {
    var nodes = doc.nodes || [], links = doc.links || [];
    var xs = nodes.map(function (n) { return n.x || 0; }), ys = nodes.map(function (n) { return n.y || 0; });
    var minX = Math.min.apply(null, xs) - 90, maxX = Math.max.apply(null, xs) + 90, minY = Math.min.apply(null, ys) - 70, maxY = Math.max.apply(null, ys) + 78;
    var W = maxX - minX, H = maxY - minY;
    var svg = sv('svg', { viewBox: minX + ' ' + minY + ' ' + W + ' ' + H, class: 'lb-svg', role: 'group', 'aria-label': 'Topologie : ' + nodes.length + ' nœuds, ' + links.length + ' liens. Clique un nœud pour voir sa configuration.' });
    svg.style.minWidth = Math.round(W * 0.8) + 'px'; // sur téléphone, la carte défile plutôt que de rapetisser
    var gL = sv('g', { class: 'lb-links' }), gI = sv('g', { class: 'lb-ifs' }), gN = sv('g', { class: 'lb-nodes' }), gP = sv('g', { class: 'lb-pk' });
    svg.appendChild(gL); svg.appendChild(gI); svg.appendChild(gN); svg.appendChild(gP);
    var refs = { svg: svg, nodes: {}, links: {}, ifs: {}, pos: {}, gP: gP, linkByIf: {} };
    nodes.forEach(function (n) { refs.pos[n.id] = { x: n.x || 0, y: n.y || 0 }; });
    var editables = {};
    core.champsModifiables(ctx.ex).forEach(function (c) { editables[c.cible] = 1; });
    links.forEach(function (l, i) {
      var a = String(l.a).split(':'), b = String(l.b).split(':'), id = linkId(l, i);
      var pa = refs.pos[a[0]], pb = refs.pos[b[0]];
      if (!pa || !pb) return;
      var line = sv('line', { x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y, class: 'lb-link', 'data-id': id });
      gL.appendChild(line);
      refs.links[id] = { el: line, a: a[0], b: b[0], ia: a[1], ib: b[1] };
      refs.linkByIf[l.a] = id; refs.linkByIf[l.b] = id;
      [[a, pa, pb, true], [b, pb, pa, false]].forEach(function (t) {
        // Étiquette d'interface près de son nœud ; sur un lien horizontal, celle d'un bout
        // va sous le trait et celle de l'autre au-dessus, pour ne jamais se chevaucher.
        var nd = nodes.filter(function (n) { return n.id === t[0][0]; })[0];
        var dx = t[2].x - t[1].x, dy = t[2].y - t[1].y, len = Math.sqrt(dx * dx + dy * dy) || 1;
        var addrs = nd ? nodeAddrs(nd, t[0][1]) : [];
        var lines = 1 + addrs.length, LH = 13;
        var x, y, anchor;
        if (Math.abs(dx) >= Math.abs(dy)) {
          anchor = dx > 0 ? 'start' : 'end';
          x = t[1].x + dx / len * 33;
          y = t[1].y + dy / len * 33 + (t[3] ? 17 : -9 - (lines - 1) * LH);
        } else {
          anchor = 'start';
          x = t[1].x + 9;
          y = dy > 0 ? t[1].y + 62 : t[1].y - 36 - (lines - 1) * LH;
        }
        var g = sv('g', { class: 'lb-if', transform: 'translate(' + x.toFixed(1) + ',' + y.toFixed(1) + ')' });
        var tx = sv('text', { class: 'lb-if-t', 'text-anchor': anchor });
        tx.appendChild(sv('tspan', { x: 0, dy: '0', class: 'lb-if-n' }, t[0][1]));
        addrs.forEach(function (ad) { tx.appendChild(sv('tspan', { x: 0, dy: LH, class: 'lb-if-a' }, ad)); });
        g.appendChild(tx);
        gI.appendChild(g);
        refs.ifs[t[0][0] + ':' + t[0][1]] = g;
      });
    });
    nodes.forEach(function (n) {
      var ic = iconeDe(n), cat = ICONE_CAT[ic] || 'end';
      var g = sv('g', { class: 'lb-node c-' + cat + (editables[n.id] ? ' editable' : ''), transform: 'translate(' + (n.x || 0) + ',' + (n.y || 0) + ')', tabindex: '0', role: 'button', 'data-id': n.id,
        'aria-label': (n.label || n.id) + ', ' + (ICONE_LIB[ic] || ic) + (editables[n.id] ? ', modifiable' : '') });
      g.appendChild(sv('circle', { r: 31, class: 'lb-halo' }));
      g.appendChild(sv('circle', { r: 25, class: 'lb-disc' }));
      g.appendChild(iconSvg(ic, 28));
      g.appendChild(sv('text', { y: 44, 'text-anchor': 'middle', class: 'lb-node-t' }, n.label || n.id));
      if (editables[n.id]) {
        var pen = sv('g', { class: 'lb-pen', transform: 'translate(19,-19)' });
        pen.appendChild(sv('circle', { r: 8 }));
        pen.appendChild(sv('path', { d: 'M-3 3l1-3 4-4 2 2-4 4z', fill: 'none' }));
        g.appendChild(pen);
      }
      g.appendChild(sv('g', { class: 'lb-warn', transform: 'translate(-19,-19)' }, sv('circle', { r: 8 }), sv('text', { y: 4, 'text-anchor': 'middle' }, '!')));
      g.addEventListener('click', function () { ctx.selectNode(n.id); });
      g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ctx.selectNode(n.id); } });
      gN.appendChild(g);
      refs.nodes[n.id] = g;
    });
    return refs;
  }

  /* ---- Pile de couches d'un paquet ---- */
  var PROTO_COUCHE = { Ethernet: 2, 'Ethernet 802.1Q': 2, ARP: 2, IPv4: 3, ICMP: 3, TCP: 4, UDP: 4, GRE: 'tunnel', WireGuard: 'tunnel', ESP: 'tunnel', DNS: 7, HTTP: 7, TLS: 7, 'Données': 7 };
  var CHAMP_LIB = { src: 'source', dst: 'destination', ttl: 'TTL', protocole: 'protocole', longueur: 'longueur', df: 'DF', sport: 'port source', dport: 'port destination', flags: 'drapeaux', type: 'type', code: 'code', libelle: 'message', operation: 'opération', ip_emetteur: 'IP émetteur', ip_cible: 'IP cible', mac_emetteur: 'MAC émetteur', mac_cible: 'MAC cible', vlan: 'VLAN', seq: 'n° séq.', id: 'id' };
  function fmtVal(v) {
    if (v === true) return 'oui'; if (v === false) return 'non';
    if (Array.isArray(v)) return v.join(', ');
    if (v && typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }
  function renderPacket(box, ev, prev, fault) {
    clear(box);
    if (!ev || !ev.paquet || !ev.paquet.length) {
      box.appendChild(h('p', { class: 'lb-pk-none' }, ev ? 'Cette étape ne porte pas de paquet : ' + (ev.texte || '') : 'Lance un envoi pour voir le paquet, couche par couche, à chaque saut.'));
      return;
    }
    var prevMap = {};
    if (prev && prev.paquet) prev.paquet.forEach(function (l) { prevMap[l.proto + '#' + l.profondeur] = l.champs || {}; });
    box.appendChild(h('p', { class: 'lb-pk-where' }, h('b', null, 'Étape ' + ev.seq), ' · ', ev.noeud + (ev.interface ? ':' + ev.interface : ''), ev.sens ? h('span', { class: 'lb-chip s-' + ev.sens }, ev.sens) : null));
    var holder = box, depth = -1, marked = false;
    ev.paquet.forEach(function (l) {
      var c = PROTO_COUCHE[l.proto] || l.couche;
      var isFault = !marked && fault && fault.couche !== null && fault.couche !== undefined && String(fault.couche) === String(c);
      if (isFault) marked = true;
      var pm = prevMap[l.proto + '#' + l.profondeur];
      var fields = h('dl', { class: 'lb-pk-f' });
      Object.keys(l.champs || {}).forEach(function (k) {
        var v = l.champs[k];
        if (v === null || v === undefined || v === '') return;
        var chg = pm && pm[k] !== undefined && pm[k] !== null && fmtVal(pm[k]) !== fmtVal(v);
        fields.appendChild(h('div', { class: chg ? 'chg' : '' }, h('dt', null, CHAMP_LIB[k] || k), h('dd', null, fmtVal(v), chg ? h('s', { title: 'valeur précédente' }, fmtVal(pm[k])) : null)));
      });
      var layer = h('div', { class: 'lb-pk-l k-' + String(c) + (l.profondeur > 0 && l.profondeur !== depth ? ' inner' : '') + (isFault ? ' fault' : ''), 'aria-label': l.proto + (isFault ? ', couche en faute' : '') },
        h('div', { class: 'lb-pk-h' }, h('b', null, l.proto), h('small', null, typeof c === 'number' ? 'couche ' + c : c), l.profondeur ? h('small', { class: 'enc' }, 'encapsulé ×' + l.profondeur) : null, isFault ? h('span', { class: 'lb-chip bad' }, 'couche en faute') : null),
        fields);
      holder.appendChild(layer);
      holder = layer;
      depth = l.profondeur;
    });
  }

  /* ---- Lecteur : anime une liste d'événements sur la topologie ---- */
  var TYPE_COURT = { envoi: 'envoi', route: 'route', 'arp-requete': 'ARP ?', 'arp-reponse': 'ARP !', 'arp-appris': 'ARP appris', 'arp-echec': 'ARP échec', emission: '→', reception: 'reçu', commutation: 'commuté', inondation: 'inondé', transmission: 'relayé', livraison: 'livré', local: 'local', jete: 'jeté', rejete: 'rejeté', 'icmp-emis': 'ICMP', 'erreur-locale': 'erreur', nat: 'NAT', 'nat-regle': 'NAT', nf: 'pare-feu', 'nf-log': 'LOG', encapsulation: 'encapsulé', decapsulation: 'décapsulé', ipsec: 'IPsec', 'wg-poignee': 'WG', 'wg-echec': 'WG échec', connexion: 'connexion', refus: 'refus', resolution: 'résolution', 'dns-requete': 'DNS ?', 'dns-reponse': 'DNS !', 'dns-etape': 'DNS', 'dns-cache': 'cache', http: 'HTTP', tls: 'TLS', proxy: 'proxy', repartition: 'répartition', sante: 'santé', fragmentation: 'fragmenté', pmtu: 'PMTU', 'trou-noir': 'trou noir', ignore: 'ignoré', 'filtre-l2': 'filtré', arret: 'arrêt' };
  function isArpEv(e) { return /^arp/.test(e.type) || (e.paquet && e.paquet.some(function (l) { return l.proto === 'ARP'; })); }

  function Player(ctx) {
    var p = { evs: [], all: [], i: -1, timer: null, playing: false, diag: null, hideArp: false, speed: 1, raf: null };
    var refs = function () { return ctx.refs; };
    p.load = function (evs, diag, titre) {
      p.stop();
      p.all = evs || [];
      p.diag = diag || null;
      p.titre = titre || '';
      p.filter();
      p.i = -1;
      p.drawFrise();
      resetMarks(ctx);
      ctx.els.cap.textContent = p.titre ? p.titre + ' : ' + p.evs.length + ' étapes.' : '';
      renderPacket(ctx.els.pk, null);
    };
    p.filter = function () { p.evs = p.hideArp ? p.all.filter(function (e) { return !isArpEv(e) || (p.diag && e.seq === p.diag.etape); }) : p.all.slice(); };
    p.drawFrise = function () {
      var f = clear(ctx.els.frise);
      p.evs.forEach(function (e, k) {
        var isD = p.diag && p.diag.etape === e.seq;
        var lab = e.type === 'emission' && e.vers ? e.noeud + ' → ' + e.vers.noeud : e.noeud + ' · ' + (TYPE_COURT[e.type] || e.type);
        f.appendChild(h('li', null, h('button', { type: 'button', class: 'lb-fr' + (e.sens ? ' s-' + e.sens : '') + (isD ? ' bad' : '') + (isArpEv(e) ? ' arp' : '') + (e.decision === 'DROP' || e.type === 'jete' || e.type === 'rejete' ? ' drop' : ''), 'data-k': String(k), title: e.texte, 'aria-label': 'Étape ' + e.seq + ' : ' + e.texte, onclick: function () { p.pause(); p.go(k, false); } },
          h('span', { class: 'n' }, String(e.seq)), h('span', { class: 't' }, lab))));
      });
      ctx.els.count.textContent = p.evs.length ? '0 / ' + p.evs.length : '';
    };
    p.go = function (k, animate, done) {
      if (k < 0 || k >= p.evs.length) return;
      var e = p.evs[k], prevEv = null;
      for (var j = k - 1; j >= 0; j--) if (p.evs[j].paquet) { prevEv = p.evs[j]; break; }
      p.i = k;
      var R = refs();
      Object.keys(R.nodes).forEach(function (id) { R.nodes[id].classList.remove('cur'); });
      for (var m = 0; m <= k; m++) { var em = p.evs[m]; if (R.nodes[em.noeud]) R.nodes[em.noeud].classList.add('seen'); if (em.type === 'emission' && em.lien && R.links[em.lien]) R.links[em.lien].el.classList.add('seen'); }
      if (R.nodes[e.noeud]) R.nodes[e.noeud].classList.add('cur');
      Array.prototype.forEach.call(ctx.els.frise.querySelectorAll('.lb-fr'), function (b, n) { b.classList.toggle('cur', n === k); b.classList.toggle('past', n < k); });
      var btn = ctx.els.frise.querySelector('[data-k="' + k + '"]');
      if (btn) { var fr = ctx.els.frise; var left = btn.parentNode.offsetLeft - fr.clientWidth / 2 + btn.clientWidth / 2; if (fr.scrollTo) fr.scrollTo({ left: left, behavior: animate && !reduceMotion ? 'smooth' : 'auto' }); else fr.scrollLeft = left; }
      ctx.els.cap.textContent = e.texte || '';
      ctx.els.count.textContent = (k + 1) + ' / ' + p.evs.length;
      var isD = p.diag && p.diag.etape === e.seq;
      renderPacket(ctx.els.pk, e.paquet ? e : (prevEv ? Object.assign({}, prevEv, { seq: e.seq, noeud: e.noeud, interface: e.interface, sens: e.sens, texte: e.texte }) : e), prevEv, isD ? p.diag : null);
      if (ctx.showPacketTab) ctx.showPacketTab();
      if (e.type === 'emission' && e.vers && R.pos[e.noeud] && R.pos[e.vers.noeud]) flyPacket(e, animate, done);
      else { placePacket(e.noeud, e); if (done) p.timer = setTimeout(done, animate ? 380 / p.speed : 0); }
      if (k === p.evs.length - 1) finish();
    };
    function packetEl() {
      var R = refs();
      if (!R.pk) {
        R.pk = sv('g', { class: 'lb-packet' }, sv('circle', { r: 8 }), sv('circle', { r: 13, class: 'ring' }));
        R.gP.appendChild(R.pk);
      }
      return R.pk;
    }
    function placePacket(id, e) {
      var R = refs(), pos = R.pos[id];
      if (!pos) return;
      var pk = packetEl();
      pk.setAttribute('transform', 'translate(' + pos.x + ',' + (pos.y - 34) + ')');
      pk.setAttribute('class', 'lb-packet at ' + (e && e.sens ? 's-' + e.sens : '') + (e && isArpEv(e) ? ' arp' : '') + (e && (e.type === 'jete' || e.type === 'rejete' || e.decision === 'DROP') ? ' drop' : ''));
    }
    function flyPacket(e, animate, done) {
      var R = refs(), a = R.pos[e.noeud], b = R.pos[e.vers.noeud], pk = packetEl();
      pk.setAttribute('class', 'lb-packet ' + (e.sens ? 's-' + e.sens : '') + (isArpEv(e) ? ' arp' : ''));
      var dur = animate && !reduceMotion ? 620 / p.speed : 0, t0 = null;
      if (R.links[e.lien]) { R.links[e.lien].el.classList.add('active'); }
      function frame(ts) {
        if (t0 === null) t0 = ts;
        var t = dur ? Math.min(1, (ts - t0) / dur) : 1;
        var u = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        pk.setAttribute('transform', 'translate(' + (a.x + (b.x - a.x) * u).toFixed(1) + ',' + (a.y + (b.y - a.y) * u).toFixed(1) + ')');
        if (t < 1) p.raf = requestAnimationFrame(frame);
        else {
          if (R.links[e.lien]) R.links[e.lien].el.classList.remove('active');
          if (done) p.timer = setTimeout(done, 80 / p.speed);
        }
      }
      if (dur) p.raf = requestAnimationFrame(frame); else frame(0);
    }
    function finish() {
      p.pause();
      if (!p.diag) return;
      markFault(ctx, p.diag);
      // À la fin, la pile montre le paquet à l'étape du diagnostic, couche fautive marquée.
      var kd = -1;
      p.evs.forEach(function (e, n) { if (e.seq === p.diag.etape) kd = n; });
      if (kd >= 0 && kd !== p.evs.length - 1 && !p.finishing) {
        p.finishing = true;
        clearTimeout(p.timer);
        p.go(kd, false);
        p.finishing = false;
        ctx.els.cap.textContent = 'Le trajet casse à l\'étape ' + p.diag.etape + ' : ' + (p.diag.constat || p.evs[kd].texte || '');
      }
    }
    p.play = function () {
      if (!p.evs.length) return;
      if (p.i >= p.evs.length - 1) { p.i = -1; resetMarks(ctx); }
      p.playing = true;
      ctx.els.play.textContent = '❚❚'; ctx.els.play.setAttribute('aria-label', 'Pause');
      var step = function () { if (!p.playing) return; if (p.i + 1 >= p.evs.length) { p.pause(); return; } p.go(p.i + 1, true, step); };
      step();
    };
    p.pause = function () {
      p.playing = false;
      clearTimeout(p.timer); if (p.raf) cancelAnimationFrame(p.raf);
      if (ctx.els.play) { ctx.els.play.textContent = '▶'; ctx.els.play.setAttribute('aria-label', 'Lire l\'animation'); }
    };
    p.stop = function () { p.pause(); };
    p.end = function () { p.pause(); if (p.evs.length) p.go(p.evs.length - 1, false); };
    return p;
  }

  function resetMarks(ctx) {
    var R = ctx.refs;
    if (!R) return;
    Array.prototype.forEach.call(R.svg.querySelectorAll('.seen,.cur,.bad,.dim,.active'), function (n) { n.classList.remove('seen', 'cur', 'bad', 'dim', 'active'); });
    if (R.pk) R.pk.setAttribute('class', 'lb-packet hidden');
    Array.prototype.forEach.call(ctx.els.side.querySelectorAll('.fault'), function (n) { n.classList.remove('fault'); });
  }
  /* Colore en rouge l'endroit exact du diagnostic : nœud, interface, lien, champ, règle. */
  function markFault(ctx, d) {
    var R = ctx.refs;
    if (!R || !d) return;
    if (d.noeud && R.nodes[d.noeud]) R.nodes[d.noeud].classList.add('bad');
    if (d.noeud && d.interface && R.ifs[d.noeud + ':' + d.interface]) {
      R.ifs[d.noeud + ':' + d.interface].classList.add('bad');
      var lid = R.linkByIf[d.noeud + ':' + d.interface];
      if (lid && (d.categorie === 'liaison' || d.couche === 1 || d.couche === 2)) R.links[lid].el.classList.add('bad');
    }
    Object.keys(R.nodes).forEach(function (id) { if (!R.nodes[id].classList.contains('seen') && !R.nodes[id].classList.contains('bad')) R.nodes[id].classList.add('dim'); });
    if (d.noeud && ctx.selectNode && ctx.selected !== d.noeud && ctx.focusFault) ctx.selectNode(d.noeud, true);
    if (ctx.markField) ctx.markField();
  }

  /* ---- Éditeur des champs modifiables ---- */
  function editorFor(ctx, champs) {
    var wrap = h('div', { class: 'lb-ed' });
    champs.forEach(function (d) {
      var k = d.cible + ':' + d.chemin;
      var fid = 'lb-ed-' + k.replace(/[^a-z0-9]/gi, '-');
      var box = h('div', { class: 'lb-ed-f', 'data-k': k });
      var msg = h('p', { class: 'lb-ed-m', id: fid + '-m', 'aria-live': 'polite' });
      var val = core.valeurChamp(ctx.ex, ctx.etat, d);
      var commit = function (v) {
        ctx.etat.modifications[d.cible] = ctx.etat.modifications[d.cible] || {};
        ctx.etat.modifications[d.cible][d.chemin] = v;
        persist(ctx);
        ctx.lintSoon();
      };
      box.appendChild(h('div', { class: 'lb-ed-l', id: fid + '-l' }, d.libelle, h('code', null, d.chemin)));
      if (d.type === 'liste' || d.type === 'regles') {
        var ul = h('ol', { class: 'lb-list' + (d.type === 'regles' ? ' rules' : ''), 'aria-labelledby': fid + '-l' });
        var drawList = function () {
          clear(ul);
          val.forEach(function (item, i) {
            var inp = h('input', { type: 'text', class: 'lb-in mono', value: item, spellcheck: 'false', autocomplete: 'off', 'aria-label': d.libelle + ', ligne ' + (i + 1), 'aria-describedby': fid + '-m', 'data-item': String(i) });
            inp.addEventListener('input', function () { val[i] = inp.value; commit(val.slice()); });
            ul.appendChild(h('li', { 'data-item': String(i) },
              d.type === 'regles' ? h('span', { class: 'lb-ln', 'aria-hidden': 'true' }, String(i + 1)) : null,
              inp,
              d.type === 'regles' ? [h('button', { type: 'button', class: 'lb-mini', disabled: i === 0, 'aria-label': 'Monter la ligne ' + (i + 1), onclick: function () { var x = val.splice(i, 1)[0]; val.splice(i - 1, 0, x); commit(val.slice()); drawList(); ul.querySelectorAll('input')[i - 1].focus(); } }, '↑'),
                h('button', { type: 'button', class: 'lb-mini', disabled: i === val.length - 1, 'aria-label': 'Descendre la ligne ' + (i + 1), onclick: function () { var x = val.splice(i, 1)[0]; val.splice(i + 1, 0, x); commit(val.slice()); drawList(); ul.querySelectorAll('input')[i + 1].focus(); } }, '↓')] : null,
              h('button', { type: 'button', class: 'lb-mini del', 'aria-label': 'Supprimer la ligne ' + (i + 1), onclick: function () { val.splice(i, 1); commit(val.slice()); drawList(); } }, '×')));
          });
          ctx.lintSoon();
        };
        drawList();
        box.appendChild(ul);
        box.appendChild(h('button', { type: 'button', class: 'lb-mini add', onclick: function () { val.push(''); commit(val.slice()); drawList(); var ins = ul.querySelectorAll('input'); ins[ins.length - 1].focus(); } }, '+ ajouter une ligne'));
      } else if (d.type === 'booleen') {
        var cb = h('input', { type: 'checkbox', id: fid, checked: !!val, 'aria-describedby': fid + '-m' });
        cb.addEventListener('change', function () { commit(cb.checked); });
        box.appendChild(h('label', { class: 'lb-switch', for: fid }, cb, h('span', null, cb.checked ? 'activé' : 'désactivé')));
        cb.addEventListener('change', function () { cb.nextSibling.textContent = cb.checked ? 'activé' : 'désactivé'; });
      } else if (d.type === 'zone') {
        var ta = h('textarea', { id: fid, class: 'lb-in mono', rows: String(Math.min(16, Math.max(5, String(val).split('\n').length + 1))), spellcheck: 'false', 'aria-labelledby': fid + '-l', 'aria-describedby': fid + '-m' });
        ta.value = val;
        ta.addEventListener('input', function () { commit(ta.value); });
        box.appendChild(ta);
      } else if (d.type === 'table') {
        var cols = d.colonnes || Object.keys(val[0] || {});
        /* Largeur de chaque colonne d'après ce qu'elle contient : un bloc CIDR prend la place
         * de deux numéros, et la colonne du bouton de suppression reste étroite. */
        var LARG = { cidr: 'minmax(7.2rem, 2.2fr)', ports: 'minmax(4.2rem, 1.2fr)', port: 'minmax(3.4rem, 1fr)', rule: 'minmax(3rem, .8fr)', proto: 'minmax(3.2rem, .9fr)', action: 'minmax(3.8rem, 1fr)' };
        var gabarit = cols.map(function (c) { return LARG[c] || 'minmax(4.5rem, 1fr)'; }).join(' ') + ' 1.9rem';
        var tb = h('div', { class: 'lb-table', role: 'table', 'aria-labelledby': fid + '-l' });
        var drawT = function () {
          clear(tb);
          tb.appendChild(h('div', { class: 'lb-tr head', role: 'row', style: 'grid-template-columns:' + gabarit }, cols.map(function (c) { return h('span', { role: 'columnheader' }, c); }), h('span')));
          val.forEach(function (row, i) {
            tb.appendChild(h('div', { class: 'lb-tr', role: 'row', 'data-item': String(i), style: 'grid-template-columns:' + gabarit }, cols.map(function (c) {
              var inp = h('input', { type: 'text', class: 'lb-in mono', value: row[c] === undefined ? '' : String(row[c]), 'aria-label': c + ', ligne ' + (i + 1), spellcheck: 'false' });
              inp.addEventListener('input', function () { var v = inp.value; row[c] = /^\d+$/.test(v) && (c === 'rule' || c === 'port') ? Number(v) : v; commit(core.clone(val)); });
              return h('span', { role: 'cell', 'data-col': c }, inp);
            }), h('button', { type: 'button', class: 'lb-mini del', 'aria-label': 'Supprimer la ligne ' + (i + 1), onclick: function () { val.splice(i, 1); commit(core.clone(val)); drawT(); } }, '×')));
          });
        };
        drawT();
        box.appendChild(tb);
        box.appendChild(h('button', { type: 'button', class: 'lb-mini add', onclick: function () { var r = {}; cols.forEach(function (c) { r[c] = ''; }); val.push(r); commit(core.clone(val)); drawT(); } }, '+ ajouter une ligne'));
      } else {
        var inp2 = h('input', { type: 'text', id: fid, class: 'lb-in mono', value: val === undefined ? '' : String(val), spellcheck: 'false', autocomplete: 'off', 'aria-labelledby': fid + '-l', 'aria-describedby': fid + '-m', inputmode: d.type === 'nombre' ? 'numeric' : null });
        inp2.addEventListener('input', function () { var t = inp2.value.trim(); commit(d.type === 'nombre' && /^\d+$/.test(t) ? Number(t) : inp2.value); });
        box.appendChild(inp2);
      }
      box.appendChild(msg);
      wrap.appendChild(box);
    });
    return wrap;
  }
  function applyLint(ctx) {
    var marks = core.lint(ctx.ex, ctx.etat);
    ctx.lastLint = marks;
    var side = ctx.els.side;
    Array.prototype.forEach.call(side.querySelectorAll('.lb-ed-f'), function (f) {
      f.classList.remove('lint', 'warn');
      Array.prototype.forEach.call(f.querySelectorAll('[data-item]'), function (x) { x.classList.remove('lint', 'warn'); });
      Array.prototype.forEach.call(f.querySelectorAll('input,textarea'), function (x) { x.removeAttribute('aria-invalid'); });
      var m = f.querySelector('.lb-ed-m'); if (m) m.textContent = '';
    });
    var perNode = {};
    marks.forEach(function (mk) {
      var d = mk.diagnostic;
      if (d.noeud && d.gravite === 'erreur') perNode[d.noeud] = 1;
      if (!mk.champ) return;
      var f = side.querySelector('.lb-ed-f[data-k="' + cssEsc(mk.champ) + '"]');
      if (!f) return;
      var cls = d.gravite === 'erreur' ? 'lint' : 'warn';
      f.classList.add(cls);
      var item = mk.loc && mk.loc.item !== null && mk.loc.item !== undefined ? f.querySelector('li[data-item="' + mk.loc.item + '"], .lb-tr[data-item="' + mk.loc.item + '"]') : null;
      if (item) { item.classList.add(cls); var ii = item.querySelector('input'); if (ii) ii.setAttribute('aria-invalid', 'true'); }
      else Array.prototype.forEach.call(f.querySelectorAll('input,textarea'), function (x) { if (cls === 'lint') x.setAttribute('aria-invalid', 'true'); });
      var msg = f.querySelector('.lb-ed-m');
      if (msg) msg.appendChild(h('span', { class: cls }, (cls === 'lint' ? '✗ ' : '⚠ ') + d.titre + (d.constat ? ' — ' + d.constat : '')));
    });
    if (ctx.refs) Object.keys(ctx.refs.nodes).forEach(function (id) { ctx.refs.nodes[id].classList.toggle('linted', !!perNode[id]); });
    if (ctx.markField) ctx.markField();
  }
  function cssEsc(s) { return String(s).replace(/(["\\])/g, '\\$1'); }

  /* ---- Exercice de topologie (et scénario de panne) ---- */
  function workTopo(ctx) {
    var ex = ctx.ex, work = ctx.els.work, panne = ex.type === 'panne';
    var champs = core.champsModifiables(ex);
    var map = h('div', { class: 'lb-map-w' });
    var side = h('aside', { class: 'lb-side', 'aria-label': 'Panneau latéral' });
    var tabs = h('div', { class: 'lb-tabs', role: 'tablist' });
    var tNode = h('button', { type: 'button', role: 'tab', 'aria-selected': 'true', id: 'lb-tab-n', 'aria-controls': 'lb-pan-n' }, 'Nœud');
    var tPk = h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', id: 'lb-tab-p', 'aria-controls': 'lb-pan-p' }, 'Paquet');
    tabs.appendChild(tNode); tabs.appendChild(tPk);
    var panN = h('div', { class: 'lb-pan', id: 'lb-pan-n', role: 'tabpanel', 'aria-labelledby': 'lb-tab-n' });
    var panP = h('div', { class: 'lb-pan', id: 'lb-pan-p', role: 'tabpanel', 'aria-labelledby': 'lb-tab-p', hidden: true });
    var pk = h('div', { class: 'lb-pk' });
    panP.appendChild(pk);
    side.appendChild(tabs); side.appendChild(panN); side.appendChild(panP);
    function tab(which) {
      var isN = which === 'n';
      tNode.setAttribute('aria-selected', String(isN)); tPk.setAttribute('aria-selected', String(!isN));
      panN.hidden = !isN; panP.hidden = isN;
    }
    tNode.addEventListener('click', function () { tab('n'); });
    tPk.addEventListener('click', function () { tab('p'); });
    tabs.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { var n = tNode.getAttribute('aria-selected') === 'true'; tab(n ? 'p' : 'n'); (n ? tPk : tNode).focus(); } });
    ctx.showPacketTab = function () { tab('p'); };
    var topoRow = h('div', { class: 'lb-topo' }, map, side);
    work.appendChild(topoRow);

    var cap = h('p', { class: 'lb-cap', 'aria-live': 'polite' });
    var play = h('button', { type: 'button', class: 'lb-btn icon', 'aria-label': 'Lire l\'animation' }, '▶');
    var prevB = h('button', { type: 'button', class: 'lb-btn icon', 'aria-label': 'Étape précédente' }, '⏮');
    var nextB = h('button', { type: 'button', class: 'lb-btn icon', 'aria-label': 'Étape suivante' }, '⏭');
    var endB = h('button', { type: 'button', class: 'lb-btn ghost small' }, 'Aller au bout');
    var count = h('span', { class: 'lb-count' });
    var speed = h('select', { 'aria-label': 'Vitesse de l\'animation', class: 'lb-speed' }, h('option', { value: '0.5' }, '×0,5'), h('option', { value: '1', selected: true }, '×1'), h('option', { value: '2' }, '×2'), h('option', { value: '4' }, '×4'));
    var arp = h('input', { type: 'checkbox', id: 'lb-arp-' + ex.id });
    var envoisSel = null;
    var frise = h('ol', { class: 'lb-frise', 'aria-label': 'Étapes du trajet (cliquables)' });
    var player = h('div', { class: 'lb-player' },
      h('div', { class: 'lb-ctrl' }, prevB, play, nextB, count, endB, speed, h('label', { class: 'lb-chk', for: 'lb-arp-' + ex.id }, arp, ' masquer ARP')),
      cap, frise);
    var envois = (ex.envois || []).concat((ex.objectifs || []).filter(function (g) { return ['ping', 'tcp', 'udp', 'http', 'dig', 'chemin'].indexOf(g.type) >= 0 && !panne; }).map(function (g) {
      return { libelle: g.libelle, op: g.type === 'chemin' ? 'traceroute' : g.type === 'dns' ? 'resolve' : g.type, de: g.de, vers: g.vers, port: g.port, url: g.url, options: g.options, objectif: g.id };
    }));
    if (envois.length && !panne) {
      envoisSel = h('select', { class: 'lb-envoi', 'aria-label': 'Paquet à envoyer' }, envois.map(function (e, i) { return h('option', { value: String(i) }, e.libelle); }));
      var sendB = h('button', { type: 'button', class: 'lb-btn' }, 'Envoyer');
      sendB.addEventListener('click', function () { envoyer(envois[Number(envoisSel.value)]); });
      player.insertBefore(h('div', { class: 'lb-send' }, h('span', { class: 'lb-k' }, 'Envoyer un paquet'), envoisSel, sendB), player.firstChild);
    }
    cap.textContent = panne ? 'Commence par les outils du terminal : ils montrent ce que voit chaque machine.' : 'Clique sur « Tester » ou « Envoyer » : le paquet parcourt la topologie saut par saut, et la pile de ses couches s\'affiche dans l\'onglet Paquet.';
    work.appendChild(player);
    ctx.els.cap = cap; ctx.els.frise = frise; ctx.els.count = count; ctx.els.play = play; ctx.els.pk = pk; ctx.els.side = side;
    var P = Player(ctx);
    ctx.player = P;
    play.addEventListener('click', function () { if (P.playing) P.pause(); else P.play(); });
    prevB.addEventListener('click', function () { P.pause(); P.go(Math.max(0, P.i - 1), false); });
    nextB.addEventListener('click', function () { P.pause(); P.go(Math.min(P.evs.length - 1, P.i + 1), false); });
    endB.addEventListener('click', function () { P.end(); });
    speed.addEventListener('change', function () { P.speed = Number(speed.value); });
    arp.addEventListener('change', function () { P.hideArp = arp.checked; var d = P.diag, t = P.titre; P.load(P.all, d, t); });

    var tools = null, termOut = null, usages = 0;
    if (panne) {
      tools = buildTools(ctx);
      work.appendChild(tools);
    }

    function redraw() {
      var doc = core.appliquer(ex, ctx.etat.modifications);
      clear(map);
      ctx.refs = drawTopo(ctx, doc);
      map.appendChild(ctx.refs.svg);
      map.appendChild(legend(doc));
      if (ctx.selected) highlightSel();
    }
    function legend(doc) {
      var seen = {};
      (doc.nodes || []).forEach(function (n) { seen[iconeDe(n)] = 1; });
      return h('ul', { class: 'lb-legend', 'aria-label': 'Légende' }, Object.keys(seen).map(function (k) {
        var s = sv('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
        s.innerHTML = ICONES[k];
        return h('li', { class: 'c-' + (ICONE_CAT[k] || 'end') }, s, ICONE_LIB[k] || k);
      }), champs.length ? h('li', { class: 'pen' }, h('i', { 'aria-hidden': 'true' }), 'modifiable') : null);
    }
    function highlightSel() {
      Object.keys(ctx.refs.nodes).forEach(function (id) { ctx.refs.nodes[id].classList.toggle('sel', id === ctx.selected); });
    }
    ctx.selectNode = function (id, quiet) {
      ctx.selected = id;
      highlightSel();
      var doc = core.appliquer(ex, ctx.etat.modifications);
      var n = core.cible(ex, doc, id);
      clear(panN);
      if (!n) return;
      var mine = champs.filter(function (c) { return c.cible === id; });
      var ic = iconeDe(n);
      panN.appendChild(h('div', { class: 'lb-pan-h' }, h('span', { class: 'lb-pan-i c-' + (ICONE_CAT[ic] || 'end') }, (function () { var s = sv('svg', { viewBox: '0 0 24 24', width: 22, height: 22, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }); s.innerHTML = ICONES[ic]; return s; })()),
        h('div', null, h('b', null, n.label || n.id), h('small', null, ICONE_LIB[ic] || ic)),
        h('span', { class: 'lb-chip' + (mine.length ? ' edit' : '') }, mine.length ? 'modifiable' : 'lecture seule')));
      if (mine.length) panN.appendChild(editorFor(ctx, mine));
      panN.appendChild(readOnly(ex, doc, n, mine));
      if (!quiet) tab('n');
      applyLint(ctx);
    };
    ctx.lintSoon = (function () { var t = null; return function () { clearTimeout(t); t = setTimeout(function () { redrawLabels(); applyLint(ctx); }, 140); }; })();
    function redrawLabels() {
      // Les adresses des interfaces suivent l'édition.
      var doc = core.appliquer(ex, ctx.etat.modifications), keep = ctx.refs;
      redraw();
      void keep; void doc;
      if (ctx.verdict && ctx.player) { /* l'ancienne trace ne correspond plus à la configuration */ ctx.player.load([], null, ''); ctx.els.cap.textContent = 'Configuration modifiée : relance « Tester ».'; }
    }
    ctx.markField = function () {
      var v = ctx.verdict;
      Array.prototype.forEach.call(side.querySelectorAll('.lb-ed-f.fault, .fault'), function (x) { x.classList.remove('fault'); });
      if (!v || v.ok || (panne && v.principal_diagnostic)) return;
      if (!v.principal_champ) return;
      var f = side.querySelector('.lb-ed-f[data-k="' + cssEsc(v.principal_champ) + '"]');
      if (!f) return;
      f.classList.add('fault');
      var it = v.principal_loc && v.principal_loc.item !== null && v.principal_loc.item !== undefined ? f.querySelector('[data-item="' + v.principal_loc.item + '"]') : null;
      if (it) it.classList.add('fault');
    };
    function envoyer(op) {
      var doc = core.appliquer(ex, ctx.etat.modifications);
      var net = NetSim.build(doc, { date: ex.date });
      var r = core.operer(net, op);
      if (!r) return;
      ctx.focusFault = true;
      P.load(r.evenements || [], r.ok ? null : r.diagnostic, op.libelle);
      P.play();
    }
    ctx.replay = function (o) {
      ctx.focusFault = true;
      P.load(o.evenements || [], o.ok ? null : o.diagnostic, o.libelle);
      P.play();
    };
    ctx.onVerdict = function (v) {
      resetMarks(ctx);
      if (panne && v.principal_diagnostic) {
        // Tant que le diagnostic n'est pas posé juste, on ne montre pas le point de panne.
        P.load([], null, '');
        cap.textContent = 'Le point de panne reste caché tant que ton diagnostic n\'est pas juste : utilise les outils.';
        return;
      }
      var target = v.objectifs.filter(function (o) { return !o.ok; })[0] || v.objectifs[v.objectifs.length - 1];
      ctx.focusFault = true;
      if (target && target.evenements) { P.load(target.evenements, target.ok ? null : target.diagnostic, target.libelle); P.play(); }
      else if (target && !target.ok) { markFault(ctx, target.diagnostic); }
      applyLint(ctx);
    };
    redraw();
    var first = champs[0] ? champs[0].cible : (ex.topologie.nodes[0] || {}).id;
    ctx.selectNode(first, true);
    renderPacket(pk, null);
    applyLint(ctx);
  }
  function readOnly(ex, doc, n, mine) {
    var edited = {};
    mine.forEach(function (c) { edited[c.chemin.split('.')[0]] = 1; });
    var box = h('div', { class: 'lb-ro' });
    if (n.type === 'switch') {
      box.appendChild(h('h4', null, 'Ports'));
      box.appendChild(h('ul', { class: 'lb-ro-l' }, (n.ports || []).map(function (p) { return h('li', null, h('code', null, typeof p === 'string' ? p + ' · accès VLAN 1' : p.name + ' · ' + (p.mode || 'access') + (p.mode === 'trunk' ? ' VLAN ' + (p.vlans || 'tous') + ', natif ' + (p.native === undefined ? 1 : p.native) : ' VLAN ' + (p.vlan || 1)))); })));
      return box;
    }
    var ifs = (n.interfaces || []).map(function (i) { return typeof i === 'string' ? { name: i } : i; });
    if (ifs.length) {
      box.appendChild(h('h4', null, 'Interfaces'));
      box.appendChild(h('ul', { class: 'lb-ro-l' }, ifs.map(function (i) { return h('li', null, h('code', null, i.name), ' ', (i.addresses || []).join(', ') || '—', i.mtu ? h('small', null, ' mtu ' + i.mtu) : null, i.up === false ? h('small', null, ' (désactivée)') : null); })));
    }
    try {
      var net = NetSim.build(doc, { date: ex.date });
      var rt = net.routes(n.id);
      box.appendChild(h('h4', null, 'Table de routage (ip route)'));
      box.appendChild(h('pre', { class: 'lb-term' }, rt.routes.map(function (r) { return r.texte; }).join('\n') || '(vide)'));
      if (rt.erreurs && rt.erreurs.length) box.appendChild(h('ul', { class: 'lb-ro-err' }, rt.erreurs.map(function (e) { return h('li', null, e.champ + ' : ' + e.message); })));
    } catch (e) { /* topologie invalide : le lint le dit */ }
    if (n.firewall && !edited.firewall) {
      box.appendChild(h('h4', null, 'Règles iptables'));
      box.appendChild(h('pre', { class: 'lb-term' }, (Array.isArray(n.firewall) ? n.firewall.join('\n') : n.firewall)));
    }
    if (n.services && n.services.length && !edited.services) {
      box.appendChild(h('h4', null, 'Services à l\'écoute'));
      box.appendChild(h('ul', { class: 'lb-ro-l' }, n.services.map(function (s) { return h('li', null, h('code', null, (s.type || 'generic') + ' ' + (s.proto || (s.type === 'dns' ? 'udp+tcp' : 'tcp')) + ' ' + (s.bind || '0.0.0.0') + ':' + (s.port || (s.type === 'dns' ? 53 : s.tls || s.type === 'https' ? 443 : 80)))); })));
    }
    if (n.dns && !edited.dns) {
      box.appendChild(h('h4', null, 'resolv.conf'));
      box.appendChild(h('pre', { class: 'lb-term' }, (n.dns.nameservers || []).map(function (s) { return 'nameserver ' + s; }).concat(n.dns.search ? ['search ' + n.dns.search.join(' ')] : []).join('\n') || '(vide)'));
    }
    var fwd = n.ipForward !== undefined ? n.ipForward : (n.type === 'router' || n.type === 'firewall');
    if (!edited.ipForward) box.appendChild(h('p', { class: 'lb-ro-p' }, 'ip_forward : ', h('code', null, fwd ? '1' : '0')));
    return box;
  }

  /* ---- Outils et diagnostic d'un scénario de panne ---- */
  function buildTools(ctx) {
    var ex = ctx.ex, nodes = (ex.topologie.nodes || []).filter(function (n) { return n.type !== 'switch'; }).map(function (n) { return n.id; });
    var list = ex.outils || ['ping', 'traceroute', 'route', 'routes'];
    var DEF = {
      ping: { cmd: function (a) { return 'ping -c 1 ' + a.vers; }, params: ['de', 'vers'] },
      traceroute: { cmd: function (a) { return 'traceroute -n -q 1 ' + a.vers; }, params: ['de', 'vers'] },
      tcp: { cmd: function (a) { return 'nc -zv -w 3 ' + a.vers + ' ' + a.port; }, params: ['de', 'vers', 'port'] },
      route: { cmd: function (a) { return 'ip route get ' + a.destination; }, params: ['noeud', 'destination'] },
      routes: { cmd: function () { return 'ip route show'; }, params: ['noeud'] },
      dig: { cmd: function (a) { return 'dig ' + a.nom; }, params: ['de', 'nom'] },
      getent: { cmd: function (a) { return 'getent ahostsv4 ' + a.nom; }, params: ['de', 'nom'] },
      curl: { cmd: function (a) { return 'curl -i ' + a.url; }, params: ['de', 'url'] },
      conntrack: { cmd: function () { return 'conntrack -L'; }, params: ['noeud'] },
      compteurs: { cmd: function () { return 'iptables -L -v -n'; }, params: ['noeud'] },
      arp: { cmd: function () { return 'ip neigh show'; }, params: ['noeud'] }
    };
    var sel = h('select', { 'aria-label': 'Outil' }, list.map(function (t) { return h('option', { value: t }, t); }));
    var params = h('span', { class: 'lb-tp' });
    var out = h('pre', { class: 'lb-term lb-term-out', 'aria-live': 'polite', tabindex: '0' }, '# Lance un outil : chaque usage est compté, comme le temps passé en production.');
    var used = h('span', { class: 'lb-count' }, '0 usage');
    var n = 0;
    var inputs = {};
    function drawParams() {
      clear(params); inputs = {};
      (DEF[sel.value] || { params: [] }).params.forEach(function (p) {
        var el;
        if (p === 'de' || p === 'noeud') el = h('select', { 'aria-label': p === 'de' ? 'depuis' : 'sur' }, nodes.map(function (x) { return h('option', { value: x }, x); }));
        else el = h('input', { type: 'text', class: 'lb-in mono', 'aria-label': p, placeholder: p === 'vers' || p === 'destination' ? 'adresse ou nœud' : p, spellcheck: 'false', size: p === 'port' ? 5 : 14 });
        inputs[p] = el;
        params.appendChild(h('label', null, h('small', null, p === 'de' ? 'depuis' : p === 'noeud' ? 'sur' : p), el));
      });
    }
    sel.addEventListener('change', drawParams);
    drawParams();
    var run = h('button', { type: 'button', class: 'lb-btn' }, 'Lancer');
    run.addEventListener('click', function () {
      var a = { op: sel.value };
      Object.keys(inputs).forEach(function (k) { a[k] = inputs[k].value.trim(); });
      if (a.port) a.port = Number(a.port);
      if (a.vers && !NetSim.ip.isIPv4(a.vers) && nodes.indexOf(a.vers) < 0) { out.textContent += '\n# cible inconnue : ' + a.vers; return; }
      var doc = core.appliquer(ex, ctx.etat.modifications);
      var net = NetSim.build(doc, { date: ex.date });
      var r = core.outil(net, a);
      n++; used.textContent = plural(n, 'usage');
      out.textContent += '\n\n' + (a.de || a.noeud) + '$ ' + DEF[a.op].cmd(a) + '\n' + r.lignes.join('\n');
      out.scrollTop = out.scrollHeight;
    });
    var dn = h('select', { 'aria-label': 'Nœud en cause' }, h('option', { value: '' }, '— nœud —'), (ex.diagnostic.noeuds || nodes).map(function (x) { return h('option', { value: x, selected: ctx.etat.diagnostic.noeud === x }, x); }));
    var dc = h('select', { 'aria-label': 'Cause' }, h('option', { value: '' }, '— cause —'), (ex.diagnostic.causes || []).map(function (c) { return h('option', { value: c.id, selected: ctx.etat.diagnostic.cause === c.id }, c.libelle); }));
    var dmsg = h('p', { class: 'lb-diag-m', 'aria-live': 'polite' });
    var pose = h('button', { type: 'button', class: 'lb-btn' }, 'Poser le diagnostic');
    pose.addEventListener('click', function () {
      ctx.etat.diagnostic = { noeud: dn.value, cause: dc.value };
      persist(ctx);
      var v = core.evaluer(ctx.mod.id, ex, ctx.etat);
      var d = v.diagnostic || {};
      dmsg.className = 'lb-diag-m ' + (d.noeud && d.cause ? 'ok' : 'bad');
      dmsg.textContent = !d.pose ? 'Choisis un nœud et une cause.' : d.noeud && d.cause ? '✓ Diagnostic juste. Corrige maintenant la configuration, puis « Tester ».' : d.noeud ? '✗ Le nœud est le bon ; la cause, non. Relis ce que montrent les outils sur ce nœud.' : '✗ Ce n\'est pas ce nœud. Suis le trajet du paquet avec les outils et cherche où il s\'arrête.';
    });
    return h('section', { class: 'lb-tools', 'aria-label': 'Outils de diagnostic' },
      h('div', { class: 'lb-tools-h' }, h('span', { class: 'lb-k' }, 'Terminal'), sel, params, run, used),
      out,
      h('div', { class: 'lb-diag' }, h('span', { class: 'lb-k' }, 'Ton diagnostic'), dn, dc, pose, dmsg));
  }

  /* ---- Exercice cloud ---- */
  function cloudLayout(m) {
    // Internet en haut ; le VPC en cadre ; sous-réseaux en colonnes ; instances et NAT dedans.
    var nodes = [], frames = [], links = [];
    var vpcs = m.vpcs || [], subs = m.subnets || [];
    var x0 = 40, y0 = 150, colW = 210;
    nodes.push({ id: 'internet', label: 'Internet', icone: 'internet', x: 40 + Math.max(1, subs.length) * colW / 2, y: y0 - 200 });
    vpcs.forEach(function (v, vi) {
      var mine = subs.filter(function (s) { return s.vpc === v.id; });
      var w = Math.max(1, mine.length) * colW, x = x0 + vi * (w + 40);
      var maxRows = 1;
      mine.forEach(function (s, si) {
        var inst = (m.instances || []).filter(function (i) { return i.subnet === s.id; }).concat((m.natGateways || []).filter(function (g) { return g.subnet === s.id; }).map(function (g) { return Object.assign({ nat: true }, g); }));
        maxRows = Math.max(maxRows, inst.length);
        var sx = x + si * colW + 10;
        frames.push({ id: s.id, kind: 'subnet', x: sx, y: y0 + 34, w: colW - 20, h: 0, label: s.id + ' · ' + s.cidr, sub: (s.routeTable ? 'table ' + s.routeTable : '') + (s.nacl ? ' · ACL ' + s.nacl : '') });
        inst.forEach(function (i, ii) {
          nodes.push({ id: i.id, label: i.id, sub: i.ip + (i.publicIp ? ' · ' + i.publicIp : ''), icone: i.nat ? 'nat' : 'instance', x: sx + (colW - 20) / 2, y: y0 + 100 + ii * 110 });
        });
      });
      var hgt = 110 + maxRows * 110;
      frames.forEach(function (f) { if (f.kind === 'subnet' && f.h === 0) f.h = hgt - 50; });
      frames.unshift({ id: v.id, kind: 'vpc', x: x, y: y0, w: w, h: hgt, label: v.id + ' · ' + v.cidr });
      (m.igws || []).filter(function (g) { return g.vpc === v.id; }).forEach(function (g) {
        /* La passerelle se dessine juste au-dessus du cadre du VPC, reliée à son bord : posée
         * sur le bord, son nom chevauchait le titre du VPC et celui du premier sous-réseau. */
        nodes.push({ id: g.id, label: g.id, icone: 'igw', x: x + w / 2, y: y0 - 64 });
        links.push({ a: 'internet', b: g.id });
        links.push({ x1: x + w / 2, y1: y0 - 33, x2: x + w / 2, y2: y0 });
      });
    });
    return { nodes: nodes, frames: frames, links: links };
  }
  function workCloud(ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var champs = core.champsModifiables(ex);
    var map = h('div', { class: 'lb-map-w' });
    var side = h('aside', { class: 'lb-side', 'aria-label': 'Ressources modifiables' });
    var panN = h('div', { class: 'lb-pan' });
    side.appendChild(panN);
    work.appendChild(h('div', { class: 'lb-topo cloud' }, map, side));
    var cap = h('p', { class: 'lb-cap', 'aria-live': 'polite' });
    var frise = h('ol', { class: 'lb-frise', 'aria-label': 'Étapes de l\'évaluation (cliquables)' });
    work.appendChild(h('div', { class: 'lb-player' }, cap, frise));
    ctx.els.side = side;
    var refs = null;
    function redraw() {
      var m = core.appliquer(ex, ctx.etat.modifications);
      var L = cloudLayout(m);
      var xs = [], ys = [];
      L.nodes.forEach(function (n) { xs.push(n.x); ys.push(n.y); });
      L.frames.forEach(function (f) { xs.push(f.x, f.x + f.w); ys.push(f.y, f.y + f.h); });
      var minX = Math.min.apply(null, xs) - 30, maxX = Math.max.apply(null, xs) + 30, minY = Math.min.apply(null, ys) - 40, maxY = Math.max.apply(null, ys) + 50;
      var svg = sv('svg', { viewBox: minX + ' ' + minY + ' ' + (maxX - minX) + ' ' + (maxY - minY), class: 'lb-svg', role: 'group', 'aria-label': 'Schéma du VPC' });
      svg.style.minWidth = Math.round((maxX - minX) * 0.8) + 'px';
      refs = { svg: svg, nodes: {}, frames: {} };
      L.frames.forEach(function (f) {
        var g = sv('g', { class: 'lb-frame ' + f.kind, 'data-id': f.id, tabindex: '0', role: 'button', 'aria-label': f.label });
        g.appendChild(sv('rect', { x: f.x, y: f.y, width: f.w, height: f.h, rx: 10 }));
        g.appendChild(sv('text', { x: f.x + 10, y: f.y + 20, class: 'lb-frame-t' }, f.label));
        if (f.sub) g.appendChild(sv('text', { x: f.x + 10, y: f.y + 36, class: 'lb-frame-s' }, f.sub));
        g.addEventListener('click', function () { select(f.id); });
        g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(f.id); } });
        svg.appendChild(g);
        refs.frames[f.id] = g;
      });
      L.links.forEach(function (l) {
        if (l.x1 !== undefined) { svg.appendChild(sv('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, class: 'lb-link' })); return; }
        var a = L.nodes.filter(function (n) { return n.id === l.a; })[0], b = L.nodes.filter(function (n) { return n.id === l.b; })[0];
        if (a && b) svg.appendChild(sv('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'lb-link' }));
      });
      L.nodes.forEach(function (n) {
        var cat = ICONE_CAT[n.icone] || 'end';
        var g = sv('g', { class: 'lb-node c-' + cat, transform: 'translate(' + n.x + ',' + n.y + ')', tabindex: '0', role: 'button', 'data-id': n.id, 'aria-label': n.label + ', ' + (ICONE_LIB[n.icone] || '') });
        g.appendChild(sv('circle', { r: 31, class: 'lb-halo' }));
        g.appendChild(sv('circle', { r: 25, class: 'lb-disc' }));
        g.appendChild(iconSvg(n.icone, 28));
        g.appendChild(sv('text', { y: 44, 'text-anchor': 'middle', class: 'lb-node-t' }, n.label));
        if (n.sub) g.appendChild(sv('text', { y: 58, 'text-anchor': 'middle', class: 'lb-node-s' }, n.sub));
        g.addEventListener('click', function () { select(n.id); });
        g.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(n.id); } });
        svg.appendChild(g);
        refs.nodes[n.id] = g;
      });
      clear(map).appendChild(svg);
    }
    function related(m, id) {
      var out = [id];
      (m.subnets || []).forEach(function (s) { if (s.id === id) { if (s.routeTable) out.push(s.routeTable); if (s.nacl) out.push(s.nacl); } });
      (m.instances || []).forEach(function (i) { if (i.id === id) (i.securityGroups || []).forEach(function (g) { out.push(g); }); });
      return out;
    }
    function select(id) {
      var m = core.appliquer(ex, ctx.etat.modifications);
      var rel = related(m, id);
      var mine = champs.filter(function (c) { return rel.indexOf(c.cible) >= 0; });
      clear(panN);
      panN.appendChild(h('div', { class: 'lb-pan-h' }, h('div', null, h('b', null, id), h('small', null, mine.length ? 'ressources modifiables liées' : 'rien à modifier ici'))));
      var all = champs.map(function (c) { return c.cible; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
      panN.appendChild(h('p', { class: 'lb-ro-p' }, 'Modifiable dans cet exercice : ', all.map(function (x) { return h('button', { type: 'button', class: 'lb-mini', onclick: function () { selectObj(x); } }, x); })));
      if (mine.length) panN.appendChild(editorFor(ctx, mine));
      applyLint(ctx);
    }
    function selectObj(id) {
      clear(panN);
      panN.appendChild(h('div', { class: 'lb-pan-h' }, h('div', null, h('b', null, id))));
      panN.appendChild(editorFor(ctx, champs.filter(function (c) { return c.cible === id; })));
      applyLint(ctx);
    }
    ctx.lintSoon = (function () { var t = null; return function () { clearTimeout(t); t = setTimeout(function () { redraw(); applyLint(ctx); }, 160); }; })();
    ctx.replay = function (o) { showSteps(o); };
    function showSteps(o) {
      var et = (o.resultat && o.resultat.etapes) || [];
      clear(frise);
      Object.keys(refs.nodes).forEach(function (k) { refs.nodes[k].classList.remove('bad', 'seen'); });
      Object.keys(refs.frames).forEach(function (k) { refs.frames[k].classList.remove('bad', 'seen'); });
      cap.textContent = o.libelle + (o.ok ? ' : le flux passe.' : ' : le flux est arrêté.');
      et.forEach(function (s, i) {
        var bad = /refus|deny|bloqu|drop|absent|aucun/i.test(String(s.decision || ''));
        frise.appendChild(h('li', null, h('button', { type: 'button', class: 'lb-fr' + (bad ? ' bad' : '') + (s.sens ? ' s-' + s.sens : ''), title: s.detail, onclick: function () { cap.textContent = (s.composant || '') + ' ' + (s.id || '') + ' : ' + (s.detail || s.decision || ''); } },
          h('span', { class: 'n' }, String(i + 1)), h('span', { class: 't' }, (s.composant || '') + ' ' + (s.id || '') + ' · ' + (s.decision || '')))));
        var el = refs.nodes[s.id] || refs.frames[s.id];
        if (!el) { var m = core.appliquer(ex, ctx.etat.modifications); (m.subnets || []).forEach(function (sn) { if (sn.routeTable === s.id || sn.nacl === s.id) el = refs.frames[sn.id]; }); (m.instances || []).forEach(function (ins) { if ((ins.securityGroups || []).indexOf(s.id) >= 0) el = refs.nodes[ins.id]; }); }
        if (el) el.classList.add(bad ? 'bad' : 'seen');
      });
      if (!o.ok && o.diagnostic) {
        var d = o.diagnostic, el2 = refs.nodes[d.noeud] || refs.frames[d.noeud];
        if (el2) el2.classList.add('bad');
      }
    }
    ctx.onVerdict = function (v) {
      var t = v.objectifs.filter(function (o) { return !o.ok; })[0] || v.objectifs[0];
      if (t) showSteps(t);
      applyLint(ctx);
    };
    ctx.markField = function () {
      var v = ctx.verdict;
      Array.prototype.forEach.call(side.querySelectorAll('.fault'), function (x) { x.classList.remove('fault'); });
      if (!v || v.ok || !v.principal_champ) return;
      var f = side.querySelector('.lb-ed-f[data-k="' + cssEsc(v.principal_champ) + '"]');
      if (f) f.classList.add('fault');
    };
    redraw();
    select(champs[0] ? champs[0].cible : 'internet');
  }

  return api;
});
