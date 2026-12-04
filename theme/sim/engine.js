/*!
 * sysbank — moteur du simulateur réseau (NetSim).
 *
 * Seule source de vérité du comportement réseau du site. JavaScript pur, sans DOM :
 * il tourne dans un navigateur (window.NetSim) et sous node (module.exports), ce qui
 * permet de le tester avec `node --test tests/sim/`. L'API est décrite dans
 * theme/sim/ENGINE.md ; tout ce qui n'y est pas documenté est interne.
 *
 * Le modèle suit le noyau Linux (pile IPv4, netfilter, conntrack, WireGuard, xfrm) et
 * les RFC citées dans ENGINE.md. Chaque simplification y est listée. Les comportements
 * vérifiables sont rejoués dans de vrais namespaces réseau par tools/oracle_netns.py.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.NetSim = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
'use strict';

const NetSim = { version: '1.1.0' };

/* ======================================================================
 * 1. Utilitaires
 * ====================================================================== */

function clone(x) {
  return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
}

function isObj(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function asArray(x) {
  if (x === undefined || x === null) return [];
  return Array.isArray(x) ? x : [x];
}

/* Hachage FNV-1a 32 bits : sert à fabriquer des adresses MAC déterministes. */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, '0');
}

/* MAC administrée localement (bit 0x02 du premier octet), stable pour un couple
 * nœud/interface : deux lancements du même exercice donnent les mêmes adresses. */
function autoMac(nodeId, ifName) {
  const h = fnv1a(nodeId + '/' + ifName);
  const h2 = fnv1a(ifName + '#' + nodeId);
  return ['02', hex2(h2 >>> 8), hex2(h >>> 24), hex2(h >>> 16), hex2(h >>> 8), hex2(h)].join(':');
}

function normMac(m) {
  if (typeof m !== 'string') return null;
  const s = m.trim().toLowerCase().replace(/-/g, ':');
  return /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(s) ? s : null;
}

const MAC_BCAST = 'ff:ff:ff:ff:ff:ff';

function isMulticastMac(m) {
  return (parseInt(m.slice(0, 2), 16) & 1) === 1;
}

/* ======================================================================
 * 2. Adresses : IPv4, IPv6, CIDR, découpage
 * ====================================================================== */

const ip = {};
NetSim.ip = ip;

function err(code, message, extra) {
  return Object.assign({ ok: false, code: code, message: message }, extra || {});
}

/* Analyse stricte d'une adresse IPv4 en notation décimale pointée.
 * Les zéros non significatifs sont refusés : inet_aton(3) lit « 010 » en octal
 * (010.0.0.1 désigne 8.0.0.1), une source d'erreur classique. */
ip.parse4 = function (s) {
  if (typeof s !== 'string') return err('IP_SYNTAXE', 'adresse absente ou non textuelle');
  const t = s.trim();
  const parts = t.split('.');
  if (parts.length !== 4) {
    return err('IP_SYNTAXE', 'une adresse IPv4 compte quatre octets séparés par des points', { position: 0 });
  }
  let n = 0;
  for (let i = 0; i < 4; i++) {
    const p = parts[i];
    if (!/^[0-9]{1,3}$/.test(p)) {
      return err('IP_SYNTAXE', 'l\'octet ' + (i + 1) + ' n\'est pas un nombre décimal', { octet: i + 1 });
    }
    if (p.length > 1 && p[0] === '0') {
      return err('IP_ZERO_INITIAL', 'l\'octet ' + (i + 1) + ' commence par un zéro, ce qui est ambigu (octal pour inet_aton)', { octet: i + 1 });
    }
    const v = Number(p);
    if (v > 255) {
      return err('IP_OCTET_HORS_PLAGE', 'l\'octet ' + (i + 1) + ' dépasse 255', { octet: i + 1 });
    }
    n = (n * 256) + v;
  }
  return { ok: true, n: n >>> 0, str: ip.format4(n >>> 0) };
};

ip.isIPv4 = function (s) {
  return ip.parse4(s).ok;
};

ip.toInt = function (s) {
  if (typeof s === 'number') return s >>> 0;
  const r = ip.parse4(s);
  return r.ok ? r.n : null;
};

ip.format4 = function (n) {
  n = n >>> 0;
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
};

function maskN(prefix) {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

ip.prefixToMask = function (prefix) {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  return ip.format4(maskN(prefix));
};

ip.wildcard = function (prefix) {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  return ip.format4((~maskN(prefix)) >>> 0);
};

/* Masque en notation pointée vers longueur de préfixe. Un masque valide est une suite
 * de 1 puis une suite de 0 ; 255.0.255.0 est refusé (RFC 4632 §3.1, masques contigus). */
ip.maskToPrefix = function (mask) {
  const r = ip.parse4(mask);
  if (!r.ok) return r;
  const n = r.n;
  const inv = (~n) >>> 0;
  if (((inv + 1) & inv) !== 0) {
    return err('MASQUE_NON_CONTIGU', 'les bits à 1 du masque ne sont pas tous contigus à gauche');
  }
  let p = 0;
  for (let i = 31; i >= 0; i--) {
    if ((n >>> i) & 1) p++; else break;
  }
  return { ok: true, prefix: p };
};

/* Analyse « a.b.c.d/nn » ou « a.b.c.d/255.255.255.0 ». Sans préfixe, l'option
 * defaultPrefix (32 par défaut) s'applique ; opts.strict refuse les bits d'hôte. */
ip.parseCidr = function (s, opts) {
  opts = opts || {};
  if (typeof s !== 'string') return err('CIDR_SYNTAXE', 'préfixe absent');
  const t = s.trim();
  const slash = t.indexOf('/');
  const addrPart = slash >= 0 ? t.slice(0, slash) : t;
  const a = ip.parse4(addrPart);
  if (!a.ok) return a;
  let prefix;
  if (slash < 0) {
    if (opts.requirePrefix) return err('CIDR_SANS_PREFIXE', 'la longueur de préfixe manque (/nn)');
    prefix = opts.defaultPrefix === undefined ? 32 : opts.defaultPrefix;
  } else {
    const p = t.slice(slash + 1);
    if (/^[0-9]{1,2}$/.test(p)) {
      prefix = Number(p);
      if (prefix > 32) return err('PREFIXE_HORS_PLAGE', 'la longueur de préfixe IPv4 va de 0 à 32');
    } else if (p.indexOf('.') >= 0) {
      const m = ip.maskToPrefix(p);
      if (!m.ok) return m;
      prefix = m.prefix;
    } else {
      return err('CIDR_SYNTAXE', 'la longueur de préfixe n\'est pas un nombre');
    }
  }
  const mN = maskN(prefix);
  const netN = (a.n & mN) >>> 0;
  if (opts.strict && netN !== a.n) {
    return err('BITS_HOTE', 'l\'adresse a des bits d\'hôte à 1 pour cette longueur de préfixe', { prefix: prefix });
  }
  const bcN = (netN | (~mN >>> 0)) >>> 0;
  return {
    ok: true,
    ip: a.str,
    n: a.n,
    prefix: prefix,
    mask: ip.format4(mN),
    maskN: mN,
    network: ip.format4(netN),
    networkN: netN,
    broadcast: prefix >= 31 ? null : ip.format4(bcN),
    broadcastN: prefix >= 31 ? null : bcN,
    lastN: bcN,
    size: Math.pow(2, 32 - prefix),
    cidr: ip.format4(netN) + '/' + prefix,
  };
};

ip.network = function (cidr) {
  const c = ip.parseCidr(cidr);
  return c.ok ? c.network : null;
};

/* Adresse de diffusion dirigée. RFC 3021 : un /31 n'en a pas ; un /32 non plus. */
ip.broadcast = function (cidr) {
  const c = ip.parseCidr(cidr);
  return c.ok ? c.broadcast : null;
};

/* Plage d'hôtes utilisables. /31 : les deux adresses (RFC 3021) ; /32 : l'adresse seule. */
ip.hostRange = function (cidr) {
  const c = ip.parseCidr(cidr);
  if (!c.ok) return c;
  if (c.prefix === 32) {
    return { ok: true, first: c.network, last: c.network, count: 1, note: 'un /32 désigne une seule adresse (route d\'hôte, boucle locale)' };
  }
  if (c.prefix === 31) {
    return { ok: true, first: c.network, last: ip.format4(c.lastN), count: 2, note: 'RFC 3021 : sur un lien point à point en /31, les deux adresses sont des hôtes' };
  }
  return {
    ok: true,
    first: ip.format4(c.networkN + 1),
    last: ip.format4(c.lastN - 1),
    count: c.size - 2,
    note: 'la première adresse désigne le réseau et la dernière la diffusion',
  };
};

ip.contains = function (cidr, addr) {
  const c = ip.parseCidr(cidr);
  const a = ip.toInt(addr);
  if (!c.ok || a === null) return false;
  return ((a & c.maskN) >>> 0) === c.networkN;
};

ip.containsNet = function (outer, inner) {
  const o = ip.parseCidr(outer);
  const i = ip.parseCidr(inner);
  if (!o.ok || !i.ok) return false;
  return i.prefix >= o.prefix && ((i.networkN & o.maskN) >>> 0) === o.networkN;
};

ip.overlaps = function (a, b) {
  const x = ip.parseCidr(a);
  const y = ip.parseCidr(b);
  if (!x.ok || !y.ok) return false;
  const p = Math.min(x.prefix, y.prefix);
  const m = maskN(p);
  return ((x.networkN & m) >>> 0) === ((y.networkN & m) >>> 0);
};

/* Représentation binaire, avec le découpage réseau / hôte pour l'affichage. */
ip.toBinary = function (addr, prefix) {
  const n = ip.toInt(addr);
  if (n === null) return null;
  const bits = n.toString(2).padStart(32, '0');
  const dotted = [bits.slice(0, 8), bits.slice(8, 16), bits.slice(16, 24), bits.slice(24)].join('.');
  const out = { bits: bits, dotted: dotted };
  if (Number.isInteger(prefix)) {
    out.prefix = prefix;
    out.network = bits.slice(0, prefix);
    out.host = bits.slice(prefix);
  }
  return out;
};

ip.fromBinary = function (bits) {
  const b = String(bits).replace(/[.\s]/g, '');
  if (!/^[01]{32}$/.test(b)) return null;
  return ip.format4(parseInt(b, 2) >>> 0);
};

/* Registre des adresses à usage spécial (RFC 6890 et suivantes), du plus précis au
 * plus large. « routable » : routée sur l'Internet public. */
const SPECIAL4 = [
  ['0.0.0.0/32', 'non-specifiee', 'adresse non spécifiée (« cette machine »)', 'RFC 1122 §3.2.1.3', false],
  ['255.255.255.255/32', 'diffusion-limitee', 'diffusion limitée au lien', 'RFC 919, RFC 8190', false],
  ['0.0.0.0/8', 'ce-reseau', '« ce réseau », jamais une destination', 'RFC 791, RFC 1122', false],
  ['10.0.0.0/8', 'privee', 'adresse privée', 'RFC 1918', false],
  ['100.64.0.0/10', 'partagee-cgnat', 'espace partagé des opérateurs (CGNAT)', 'RFC 6598', false],
  ['127.0.0.0/8', 'bouclage', 'boucle locale (loopback)', 'RFC 1122 §3.2.1.3', false],
  ['169.254.0.0/16', 'lien-local', 'adresse de lien local (autoconfiguration)', 'RFC 3927', false],
  ['172.16.0.0/12', 'privee', 'adresse privée', 'RFC 1918', false],
  ['192.0.0.0/24', 'ietf', 'affectations de protocoles de l\'IETF', 'RFC 6890', false],
  ['192.0.2.0/24', 'documentation', 'documentation (TEST-NET-1)', 'RFC 5737', false],
  ['192.168.0.0/16', 'privee', 'adresse privée', 'RFC 1918', false],
  ['198.18.0.0/15', 'banc-essai', 'tests de performance', 'RFC 2544', false],
  ['198.51.100.0/24', 'documentation', 'documentation (TEST-NET-2)', 'RFC 5737', false],
  ['203.0.113.0/24', 'documentation', 'documentation (TEST-NET-3)', 'RFC 5737', false],
  ['224.0.0.0/4', 'multicast', 'multidiffusion (multicast)', 'RFC 5771', false],
  ['240.0.0.0/4', 'reservee', 'réservée pour un usage futur', 'RFC 1112 §4', false],
];

ip.classify = function (addr) {
  const n = ip.toInt(addr);
  if (n === null) return null;
  for (const [cidr, cat, libelle, rfc, routable] of SPECIAL4) {
    if (ip.contains(cidr, ip.format4(n))) {
      return { categorie: cat, libelle: libelle, rfc: rfc, bloc: cidr, routable: routable };
    }
  }
  return { categorie: 'publique', libelle: 'adresse publique (unicast global)', rfc: 'RFC 791', bloc: null, routable: true };
};

ip.isPrivate = function (addr) {
  const c = ip.classify(addr);
  return !!c && c.categorie === 'privee';
};

/* Hôtes utilisables d'un sous-réseau découpé : 2^(32-p) - 2 (l'adresse de réseau et
 * celle de diffusion sont retirées). Un /31 n'en a pas, sauf en point à point avec
 * rfc3021 (deux) ; un /32 désigne une seule adresse, pas un sous-réseau d'hôtes. La
 * suite est ainsi croissante quand le préfixe raccourcit. */
function capacity(prefix, rfc3021) {
  if (prefix === 32) return 0;
  if (prefix === 31) return rfc3021 ? 2 : 0;
  return Math.pow(2, 32 - prefix) - 2;
}
ip.capacity = function (prefix, opts) {
  return capacity(prefix, !!(opts && opts.rfc3021));
};

/* Plus petit préfixe (plus grande longueur) qui loge n hôtes. */
ip.prefixForHosts = function (n, opts) {
  const rfc3021 = !!(opts && opts.rfc3021);
  for (let p = 32; p >= 0; p--) {
    if (capacity(p, rfc3021) >= n) return p;
  }
  return null;
};

/* Découpage d'un bloc en sous-réseaux de longueur newPrefix. */
ip.subnets = function (cidr, newPrefix, limit) {
  const c = ip.parseCidr(cidr);
  if (!c.ok) return c;
  if (newPrefix < c.prefix || newPrefix > 32) return err('PREFIXE_HORS_PLAGE', 'le nouveau préfixe doit être plus long que celui du bloc');
  const count = Math.pow(2, newPrefix - c.prefix);
  const max = limit || 4096;
  const size = Math.pow(2, 32 - newPrefix);
  const out = [];
  for (let i = 0; i < Math.min(count, max); i++) {
    out.push(ip.format4((c.networkN + i * size) >>> 0) + '/' + newPrefix);
  }
  return { ok: true, count: count, subnets: out, truncated: count > max };
};

/* VLSM : alloue les besoins du plus grand au plus petit, chaque bloc aligné sur sa
 * taille, à partir du début du bloc de base. */
ip.vlsm = function (base, besoins, opts) {
  opts = opts || {};
  const b = ip.parseCidr(base, { strict: true });
  if (!b.ok) return b;
  /* Besoins : liste [{ nom, hotes }] ou objet { nom: hôtes } (même forme que checkVlsm). */
  const src = (besoins && !Array.isArray(besoins) && typeof besoins === 'object') ? Object.keys(besoins).map(function (k) { return { nom: k, hotes: besoins[k] }; }) : asArray(besoins);
  const list = src.map(function (x, i) {
    return { nom: x.nom || x.name || ('S' + (i + 1)), hotes: Number(x.hotes !== undefined ? x.hotes : x.hosts), ordre: i };
  });
  for (const x of list) {
    if (!Number.isInteger(x.hotes) || x.hotes < 1) return err('VLSM_BESOIN_INVALIDE', 'le besoin « ' + x.nom + ' » doit être un entier positif');
  }
  list.sort(function (x, y) { return (y.hotes - x.hotes) || (x.ordre - y.ordre); });
  let cursor = b.networkN;
  const end = b.lastN;
  const allocations = [];
  for (const x of list) {
    const p = ip.prefixForHosts(x.hotes, opts);
    if (p === null || p < b.prefix) return err('VLSM_ESPACE_INSUFFISANT', 'le bloc est trop petit pour « ' + x.nom + ' »', { nom: x.nom });
    const size = Math.pow(2, 32 - p);
    const start = Math.ceil(cursor / size) * size;
    if (start + size - 1 > end) return err('VLSM_ESPACE_INSUFFISANT', 'il ne reste pas assez d\'adresses pour « ' + x.nom + ' »', { nom: x.nom });
    const cidr = ip.format4(start >>> 0) + '/' + p;
    const r = ip.hostRange(cidr);
    allocations.push({
      nom: x.nom, hotes: x.hotes, cidr: cidr, prefix: p, masque: ip.prefixToMask(p),
      reseau: ip.format4(start >>> 0), broadcast: ip.broadcast(cidr),
      premiere: r.first, derniere: r.last, capacite: capacity(p, !!opts.rfc3021),
    });
    cursor = start + size;
  }
  return { ok: true, allocations: allocations, utilise: cursor - b.networkN, total: b.size };
};

/* Agrégation (RFC 4632) : réduit une liste de préfixes à la liste minimale qui couvre
 * exactement les mêmes adresses. */
ip.aggregate = function (list) {
  const nets = [];
  for (const s of asArray(list)) {
    const c = ip.parseCidr(s);
    if (!c.ok) return c;
    nets.push([c.networkN, c.lastN]);
  }
  nets.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
  const merged = [];
  for (const r of nets) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  const out = [];
  for (const [s0, e] of merged) {
    let s = s0;
    while (s <= e) {
      let p = 32;
      while (p > 0) {
        const np = p - 1;
        const size = Math.pow(2, 32 - np);
        if (s % size !== 0 || s + size - 1 > e) break;
        p = np;
      }
      out.push(ip.format4(s >>> 0) + '/' + p);
      s += Math.pow(2, 32 - p);
    }
  }
  return { ok: true, prefixes: out };
};

/* Plus petit préfixe unique qui couvre toute la liste (route résumée). exact dit si
 * le résumé ne couvre aucune adresse en plus. */
ip.summarize = function (list) {
  let lo = null;
  let hi = null;
  for (const s of asArray(list)) {
    const c = ip.parseCidr(s);
    if (!c.ok) return c;
    lo = lo === null ? c.networkN : Math.min(lo, c.networkN);
    hi = hi === null ? c.lastN : Math.max(hi, c.lastN);
  }
  if (lo === null) return err('LISTE_VIDE', 'aucun préfixe');
  let p = 32;
  while (p > 0 && ((lo & maskN(p)) >>> 0) !== ((hi & maskN(p)) >>> 0)) p--;
  const net = (lo & maskN(p)) >>> 0;
  const agg = ip.aggregate(list);
  const exact = agg.ok && agg.prefixes.length === 1 && agg.prefixes[0] === ip.format4(net) + '/' + p;
  return { ok: true, cidr: ip.format4(net) + '/' + p, exact: exact };
};

/* Vérifie un plan VLSM proposé par l'apprenant. Les erreurs disent où (quel besoin)
 * et quel type de défaut, jamais le bon préfixe. */
ip.checkVlsm = function (base, besoins, proposition, opts) {
  opts = opts || {};
  const b = ip.parseCidr(base, { strict: true });
  const erreurs = [];
  const parsed = [];
  const liste = (besoins && !Array.isArray(besoins) && typeof besoins === 'object') ? Object.keys(besoins).map(function (k) { return { nom: k, hotes: besoins[k] }; }) : asArray(besoins);
  for (const x of liste) {
    const nom = x.nom || x.name;
    const hotes = Number(x.hotes !== undefined ? x.hotes : x.hosts);
    const val = proposition ? proposition[nom] : undefined;
    if (val === undefined || val === null || val === '') {
      erreurs.push({ code: 'VLSM_MANQUANT', champ: nom });
      continue;
    }
    const c = ip.parseCidr(String(val), { requirePrefix: true });
    if (!c.ok) {
      erreurs.push({ code: 'VLSM_SYNTAXE', champ: nom, detail: c.code });
      continue;
    }
    if (c.n !== c.networkN) {
      erreurs.push({ code: 'VLSM_BITS_HOTE', champ: nom });
      continue;
    }
    if (b.ok && !ip.containsNet(b.cidr, c.cidr)) erreurs.push({ code: 'VLSM_HORS_BLOC', champ: nom });
    if (capacity(c.prefix, !!opts.rfc3021) < hotes) erreurs.push({ code: 'VLSM_TROP_PETIT', champ: nom });
    else if (opts.optimal && c.prefix < ip.prefixForHosts(hotes, opts)) erreurs.push({ code: 'VLSM_GASPILLAGE', champ: nom });
    parsed.push({ nom: nom, c: c });
  }
  for (let i = 0; i < parsed.length; i++) {
    for (let j = i + 1; j < parsed.length; j++) {
      if (ip.overlaps(parsed[i].c.cidr, parsed[j].c.cidr)) {
        erreurs.push({ code: 'VLSM_CHEVAUCHEMENT', champ: parsed[i].nom, avec: parsed[j].nom });
      }
    }
  }
  return { ok: erreurs.length === 0, erreurs: erreurs };
};

/* ---------- IPv6 (calcul d'adresses seulement : le moteur ne route pas l'IPv6) ---------- */

ip.parse6 = function (s) {
  if (typeof s !== 'string') return err('IP6_SYNTAXE', 'adresse absente');
  let t = s.trim();
  let zone = null;
  const pct = t.indexOf('%');
  if (pct >= 0) {
    zone = t.slice(pct + 1);
    t = t.slice(0, pct);
  }
  if (t.length === 0) return err('IP6_SYNTAXE', 'adresse vide');
  if (!/^[0-9a-fA-F:.]+$/.test(t)) return err('IP6_SYNTAXE', 'caractère interdit dans une adresse IPv6');
  const dbl = t.split('::');
  if (dbl.length > 2) return err('IP6_DOUBLE_COMPRESSION', '« :: » ne peut apparaître qu\'une fois (RFC 4291 §2.2)');
  function groups(part) {
    if (part === '') return [];
    return part.split(':');
  }
  let head = groups(dbl[0]);
  let tail = dbl.length === 2 ? groups(dbl[1]) : [];
  const all = head.concat(tail);
  /* Une adresse IPv4 finale (::ffff:192.0.2.1) occupe deux groupes. */
  function expandV4(list) {
    if (list.length === 0) return list;
    const last = list[list.length - 1];
    if (last.indexOf('.') >= 0) {
      const v4 = ip.parse4(last);
      if (!v4.ok) return null;
      return list.slice(0, -1).concat([((v4.n >>> 16) & 0xffff).toString(16), (v4.n & 0xffff).toString(16)]);
    }
    return list;
  }
  if (dbl.length === 2) {
    tail = expandV4(tail);
    if (tail === null) return err('IP6_SYNTAXE', 'adresse IPv4 intégrée invalide');
    if (tail.length === 0 && head.length && head[head.length - 1].indexOf('.') >= 0) return err('IP6_SYNTAXE', 'adresse IPv4 intégrée mal placée');
  } else {
    head = expandV4(head);
    if (head === null) return err('IP6_SYNTAXE', 'adresse IPv4 intégrée invalide');
  }
  for (const g of head.concat(tail)) {
    if (g.indexOf('.') >= 0) return err('IP6_SYNTAXE', 'adresse IPv4 intégrée mal placée');
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return err('IP6_GROUPE', 'un groupe compte de un à quatre chiffres hexadécimaux');
  }
  let words;
  if (dbl.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return err('IP6_TROP_DE_GROUPES', 'trop de groupes pour une compression « :: »');
    words = head.concat(new Array(missing).fill('0'), tail);
  } else {
    if (head.length !== 8) return err('IP6_NB_GROUPES', 'une adresse IPv6 sans « :: » compte huit groupes');
    words = head;
  }
  if (all.length === 0 && dbl.length !== 2) return err('IP6_SYNTAXE', 'adresse vide');
  let v = 0n;
  for (const w of words) v = (v << 16n) | BigInt(parseInt(w, 16));
  return { ok: true, value: v, zone: zone, str: ip.format6(v) };
};

function v6words(v) {
  const out = [];
  for (let i = 7; i >= 0; i--) out.push(Number((v >> BigInt(i * 16)) & 0xffffn));
  return out;
}

/* Forme canonique RFC 5952 : minuscules, zéros de tête supprimés (§4.1), la plus
 * longue suite d'au moins deux groupes nuls remplacée par « :: », la première en cas
 * d'égalité (§4.2), et notation mixte pour une adresse IPv4 mappée (§5). */
ip.format6 = function (x) {
  let v = x;
  if (typeof x === 'string') {
    const p = ip.parse6(x);
    if (!p.ok) return null;
    v = p.value;
  }
  const w = v6words(v);
  if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) {
    return '::ffff:' + ip.format4(((w[6] << 16) | w[7]) >>> 0);
  }
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (w[i] === 0) {
      let j = i;
      while (j < 8 && w[j] === 0) j++;
      if (j - i > bestLen) { bestLen = j - i; bestStart = i; }
      i = j;
    } else {
      i++;
    }
  }
  const hexs = w.map(function (n) { return n.toString(16); });
  if (bestLen < 2) return hexs.join(':');
  const left = hexs.slice(0, bestStart).join(':');
  const right = hexs.slice(bestStart + bestLen).join(':');
  return left + '::' + right;
};

ip.expand6 = function (s) {
  const p = ip.parse6(s);
  if (!p.ok) return null;
  return v6words(p.value).map(function (n) { return n.toString(16).padStart(4, '0'); }).join(':');
};

function mask6(prefix) {
  if (prefix === 0) return 0n;
  return ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - prefix)) - 1n);
}

ip.parseCidr6 = function (s, opts) {
  opts = opts || {};
  if (typeof s !== 'string') return err('CIDR6_SYNTAXE', 'préfixe absent');
  const t = s.trim();
  const slash = t.indexOf('/');
  const a = ip.parse6(slash >= 0 ? t.slice(0, slash) : t);
  if (!a.ok) return a;
  let prefix = 128;
  if (slash >= 0) {
    const p = t.slice(slash + 1);
    if (!/^[0-9]{1,3}$/.test(p) || Number(p) > 128) return err('PREFIXE6_HORS_PLAGE', 'la longueur de préfixe IPv6 va de 0 à 128');
    prefix = Number(p);
  }
  const m = mask6(prefix);
  const net = a.value & m;
  if (opts.strict && net !== a.value) return err('BITS_HOTE', 'l\'adresse a des bits d\'interface à 1 pour cette longueur de préfixe');
  const last = net | (((1n << 128n) - 1n) ^ m);
  return {
    ok: true, ip: ip.format6(a.value), value: a.value, prefix: prefix,
    network: ip.format6(net), networkValue: net, last: ip.format6(last), lastValue: last,
    cidr: ip.format6(net) + '/' + prefix,
  };
};

ip.contains6 = function (cidr, addr) {
  const c = ip.parseCidr6(cidr);
  const a = ip.parse6(addr);
  if (!c.ok || !a.ok) return false;
  return (a.value & mask6(c.prefix)) === c.networkValue;
};

ip.overlaps6 = function (a, b) {
  const x = ip.parseCidr6(a);
  const y = ip.parseCidr6(b);
  if (!x.ok || !y.ok) return false;
  const m = mask6(Math.min(x.prefix, y.prefix));
  return (x.networkValue & m) === (y.networkValue & m);
};

const SPECIAL6 = [
  ['::/128', 'non-specifiee', 'adresse non spécifiée', 'RFC 4291 §2.5.2'],
  ['::1/128', 'bouclage', 'boucle locale', 'RFC 4291 §2.5.3'],
  ['::ffff:0:0/96', 'ipv4-mappee', 'adresse IPv4 mappée', 'RFC 4291 §2.5.5.2'],
  ['64:ff9b::/96', 'nat64', 'préfixe bien connu NAT64', 'RFC 6052'],
  ['2001:db8::/32', 'documentation', 'documentation', 'RFC 3849'],
  ['fe80::/10', 'lien-local', 'adresse de lien local', 'RFC 4291 §2.5.6'],
  ['fc00::/7', 'unique-locale', 'adresse unique locale (ULA)', 'RFC 4193'],
  ['ff00::/8', 'multicast', 'multidiffusion', 'RFC 4291 §2.7'],
  ['2000::/3', 'globale', 'unicast global', 'RFC 4291 §2.5.4'],
];

ip.classify6 = function (addr) {
  const a = ip.parse6(addr);
  if (!a.ok) return null;
  for (const [cidr, cat, libelle, rfc] of SPECIAL6) {
    if (ip.contains6(cidr, addr)) return { categorie: cat, libelle: libelle, rfc: rfc, bloc: cidr };
  }
  return { categorie: 'reservee', libelle: 'hors des blocs attribués', rfc: 'RFC 4291', bloc: null };
};

ip.version = function (s) {
  if (typeof s !== 'string') return 0;
  const t = s.split('/')[0];
  if (ip.parse4(t).ok) return 4;
  if (ip.parse6(t).ok) return 6;
  return 0;
};

/* ======================================================================
 * 3. Diagnostic : catalogue des erreurs et indices gradués
 *
 * Chaque code dit QUEL TYPE d'erreur ; l'objet diagnostic dit OÙ (nœud, interface,
 * couche, champ, étape du trajet). Les trois indices vont du vague au précis et ne
 * contiennent jamais de valeur (adresse, masque, port) : seulement des lieux, que les
 * marqueurs {noeud}, {interface}, {champ}, {chaine}, {table}, {sens}, {nom}, {pair}
 * remplacent par des noms tirés de la topologie de l'apprenant.
 * ====================================================================== */

const diag = {};
NetSim.diag = diag;

/* [code, couche OSI ou null, catégorie, titre, indice 1, indice 2, indice 3] */
const CATALOGUE_ROWS = [
  /* ---- Couches 1 et 2 ---- */
  ['LIEN_ABSENT', 1, 'liaison', 'Interface reliée à rien',
    'Le paquet n\'a jamais quitté {noeud}.',
    'Regarde ce qui relie l\'interface {interface} au reste du réseau.',
    'L\'interface {interface} de {noeud} n\'est branchée sur aucun lien : relie-la, ou fais sortir le trafic par une interface reliée.'],
  ['INTERFACE_DESACTIVEE', 1, 'liaison', 'Interface désactivée',
    'Une interface du trajet ne transmet rien.',
    'Vérifie l\'état administratif des interfaces de {noeud}.',
    'L\'interface {interface} de {noeud} est désactivée : tant qu\'elle l\'est, ses adresses et ses routes connectées n\'existent pas.'],
  ['VLAN_DIFFERENT', 2, 'liaison', 'Les deux extrémités ne sont pas dans le même VLAN',
    'La trame s\'arrête dans le commutateur sans atteindre sa cible.',
    'Compare le VLAN des ports d\'accès de {noeud} des deux côtés du trajet.',
    'Sur {noeud}, le port {interface} n\'appartient pas au même VLAN que la destination : un VLAN est un domaine de diffusion séparé, la trame n\'en sort pas sans routeur.'],
  ['VLAN_NON_TRANSPORTE', 2, 'liaison', 'VLAN absent de la liste autorisée d\'un trunk',
    'La trame se perd entre deux commutateurs.',
    'Regarde quels VLAN le lien trunk accepte sur {noeud}.',
    'Le port trunk {interface} de {noeud} ne transporte pas le VLAN de cette trame : ajoute ce VLAN à sa liste autorisée.'],
  ['VLAN_NATIF_DIFFERENT', 2, 'liaison', 'VLAN natif différent aux deux bouts d\'un trunk',
    'Les trames non étiquetées changent de VLAN en traversant un lien.',
    'Compare le VLAN natif des deux extrémités du trunk relié à {noeud}.',
    'Le port {interface} de {noeud} et le port d\'en face n\'ont pas le même VLAN natif : une trame sans étiquette passe d\'un VLAN à l\'autre.'],
  ['VLAN_INCONNU', 2, 'liaison', 'Trame étiquetée sans sous-interface correspondante',
    'Une machine reçoit une trame qu\'elle ne sait pas à quelle interface remettre.',
    'Regarde si {noeud} possède une sous-interface pour chaque VLAN qui arrive sur {interface}.',
    '{noeud} reçoit sur {interface} une trame étiquetée pour un VLAN qu\'aucune de ses sous-interfaces ne porte : crée la sous-interface ou mets le port du commutateur en accès.'],
  ['BOUCLE_L2', 2, 'liaison', 'Boucle de commutation (tempête de diffusion)',
    'Une même trame revient sur un commutateur qu\'elle a déjà traversé.',
    'Cherche un cycle dans les liens entre commutateurs autour de {noeud}.',
    'Les liens entre commutateurs forment une boucle passant par {noeud} : sans protocole d\'arbre recouvrant, une diffusion y tourne sans fin. Retire un lien du cycle.'],
  ['TRAME_TROP_GRANDE', 2, 'liaison', 'MTU différente aux deux bouts d\'un lien',
    'Les petits paquets passent mais les gros disparaissent.',
    'Compare la MTU des deux interfaces du lien qui arrive sur {noeud}.',
    'L\'interface {interface} de {noeud} a une MTU plus petite que celle d\'en face : les trames plus grandes qu\'elle sont jetées en silence. Aligne la MTU des deux extrémités.'],
  ['ARP_SANS_REPONSE', 2, 'liaison', 'Personne ne répond à la requête ARP',
    'Le paquet n\'a pas trouvé l\'adresse matérielle de son prochain saut.',
    'Regarde quelle adresse {noeud} cherche à joindre directement sur {interface}, et qui la porte vraiment.',
    '{noeud} demande en ARP l\'adresse MAC du prochain saut sur {interface} et personne ne répond : soit aucune machine de ce lien ne porte cette adresse, soit elle est dans un autre VLAN, soit son masque la place ailleurs.'],
  ['IP_DUPLIQUEE', 2, 'liaison', 'Deux machines portent la même adresse',
    'Deux réponses ARP différentes arrivent pour une même adresse.',
    'Liste les adresses portées par les machines du domaine de diffusion de {noeud}.',
    'L\'adresse configurée sur {interface} de {noeud} est aussi portée par une autre machine du même lien : le trafic part vers l\'une ou l\'autre selon la dernière réponse ARP.'],

  /* ---- Couche 3 ---- */
  ['PAS_DE_ROUTE', 3, 'routage', 'Aucune route vers la destination',
    'Un équipement ne sait pas où envoyer le paquet.',
    'Lis la table de routage de {noeud} et cherche la route qui couvrirait la destination.',
    '{noeud} n\'a ni route spécifique ni route par défaut qui couvre cette destination : ajoute une route, ou une route par défaut vers un routeur qui la connaît.'],
  ['PAS_DE_ROUTE_RETOUR', 3, 'routage', 'Pas de chemin pour la réponse',
    'L\'aller arrive, mais la réponse ne repart pas.',
    'Mets-toi à la place de {noeud} : par où renvoie-t-il un paquet vers l\'émetteur ?',
    '{noeud} reçoit bien le paquet mais n\'a aucune route vers l\'adresse source pour répondre : le chemin retour se configure aussi, sur chaque équipement du retour.'],
  ['ROUTE_REFUSEE', 3, 'routage', 'Route refusée par le noyau',
    'Une route de la configuration n\'a pas été installée.',
    'Relis les routes statiques de {noeud} et le champ {champ}.',
    'Le noyau de {noeud} refuse la route {champ} : sa passerelle doit être joignable directement par une route connectée, et la destination ne doit pas avoir de bits d\'hôte.'],
  ['PASSERELLE_HORS_SOUS_RESEAU', 3, 'routage', 'Passerelle hors du sous-réseau',
    'La passerelle indiquée n\'est pas sur un réseau directement relié.',
    'Compare l\'adresse de la passerelle de {noeud} avec les sous-réseaux de ses interfaces.',
    'La passerelle de la route {champ} de {noeud} n\'appartient à aucun sous-réseau de ses interfaces : une passerelle se joint en ARP, elle doit être sur le même lien et dans le même sous-réseau.'],
  ['IP_FORWARD_DESACTIVE', 3, 'routage', 'Le routage est désactivé',
    'Le paquet arrive sur un équipement qui ne le fait pas suivre.',
    'Regarde si {noeud} est autorisé à transmettre des paquets d\'une interface à l\'autre.',
    '{noeud} reçoit un paquet qui ne lui est pas destiné et ip_forward vaut zéro : il le jette sans aucun message. Active la transmission sur ce nœud.'],
  ['TTL_EXPIRE', 3, 'routage', 'Durée de vie (TTL) épuisée',
    'Le paquet a été jeté avant d\'arriver parce que son compteur de sauts est tombé à zéro.',
    'Compte les sauts entre l\'émetteur et {noeud}, et compare avec le TTL de départ.',
    'Le TTL du paquet est épuisé en arrivant sur {noeud}, qui renvoie un message « time exceeded » : soit le TTL initial est trop petit, soit le chemin tourne en rond.'],
  ['BOUCLE_ROUTAGE', 3, 'routage', 'Boucle de routage',
    'Le paquet repasse plusieurs fois par les mêmes routeurs.',
    'Suis la route utilisée par chaque routeur autour de {noeud} : où chacun renvoie-t-il le paquet ?',
    'La route de {noeud} renvoie le paquet vers un routeur qui le lui renvoie : corrige la route de l\'un des deux pour qu\'elle pointe vers l\'avant.'],
  ['ROUTE_INJOIGNABLE', 3, 'routage', 'Route de type unreachable',
    'Une route refuse explicitement cette destination.',
    'Cherche dans la table de {noeud} une route qui ne mène nulle part.',
    'La destination tombe sur une route de type unreachable dans {noeud}, qui renvoie « host unreachable ».'],
  ['ROUTE_INTERDITE', 3, 'routage', 'Route de type prohibit',
    'Une route interdit administrativement cette destination.',
    'Cherche dans la table de {noeud} une route qui interdit le trafic.',
    'La destination tombe sur une route de type prohibit dans {noeud}, qui renvoie « packet filtered ».'],
  ['ROUTE_TROU_NOIR', 3, 'routage', 'Route de type blackhole',
    'Le paquet disparaît sans aucun message.',
    'Cherche dans la table de {noeud} une route qui avale le trafic.',
    'La destination tombe sur une route de type blackhole dans {noeud} : le paquet est jeté sans message d\'erreur.'],
  ['RP_FILTER', 3, 'routage', 'Filtrage par chemin inverse (rp_filter)',
    'Un routeur jette le paquet à cause de son adresse source.',
    'Demande-toi par quelle interface {noeud} renverrait un paquet vers cette source.',
    '{noeud} applique rp_filter : le paquet arrive par {interface} alors que la route vers sa source part par une autre interface, ou n\'existe pas. Le routage est asymétrique.'],
  ['SOURCE_MARTIENNE', 3, 'routage', 'Adresse source impossible',
    'Un paquet arrive avec une adresse source que le récepteur porte lui-même.',
    'Regarde si une adresse de {noeud} est aussi configurée ailleurs.',
    '{noeud} reçoit sur {interface} un paquet dont la source est l\'une de ses propres adresses : il le jette comme martien. Cherche une adresse dupliquée.'],
  ['SOURCE_NON_LOCALE', 3, 'adressage', 'Adresse source absente de la machine',
    'L\'outil refuse de partir : l\'adresse source demandée n\'existe pas sur la machine.',
    'Compare l\'adresse source demandée avec les adresses des interfaces de {noeud}.',
    'Une socket ne peut se lier qu\'à une adresse portée par {noeud} : bind() échoue avant tout envoi, rien ne part. Choisis une adresse configurée sur l\'une de ses interfaces, ou ajoute-la.'],
  ['FRAGMENTATION_REQUISE', 3, 'mtu', 'Paquet trop gros avec DF',
    'Un paquet est plus grand que ce que le lien suivant accepte.',
    'Compare la taille du paquet avec la MTU des liens du trajet après {noeud}.',
    '{noeud} doit envoyer le paquet sur un lien de MTU plus petite, le bit DF interdit de le fragmenter : il renvoie « fragmentation needed » avec la MTU du lien. Réduis la taille ou laisse la découverte de MTU faire son travail.'],
  ['MTU_TROU_NOIR', 3, 'mtu', 'Trou noir de MTU',
    'La connexion s\'établit mais les gros transferts restent bloqués.',
    'Cherche ce qui empêche le message ICMP « fragmentation needed » émis par {noeud} de revenir à l\'émetteur.',
    'Les gros segments sont trop grands pour un lien après {noeud} et le message ICMP qui l\'annonce est filtré en chemin : laisse passer l\'ICMP type destination-unreachable, ou réduis le MSS (TCPMSS).'],
  ['MESSAGE_TROP_LONG', 3, 'mtu', 'Message trop long pour l\'émetteur',
    'L\'émetteur refuse d\'envoyer un paquet trop gros.',
    'Compare la taille demandée avec la MTU connue vers cette destination sur {noeud}.',
    '{noeud} connaît une MTU de chemin plus petite que le paquet et l\'option DF interdit de fragmenter : l\'erreur est locale, aucun paquet ne part.'],
  ['MASQUES_DIFFERENTS', 3, 'adressage', 'Deux machines du même lien ne sont pas dans le même sous-réseau',
    'Deux machines reliées au même lien ne se voient pas comme voisines.',
    'Compare l\'adresse et le masque de {interface} sur {noeud} avec ceux des autres machines du lien.',
    'Le masque de {interface} sur {noeud} place ses voisins dans un autre sous-réseau : il passe par une passerelle ou abandonne au lieu de les joindre directement.'],
  ['DIFFUSION_SANS_OPTION', 3, 'adressage', 'Ping d\'une adresse de diffusion refusé',
    'ping refuse d\'envoyer : la destination est une adresse de diffusion.',
    'Regarde quel genre d\'adresse est la destination pour {noeud} : une machine, ou tout un sous-réseau ?',
    'Pour {noeud}, la destination est l\'adresse de diffusion d\'un sous-réseau relié ou la diffusion limitée : le noyau refuse l\'envoi sans l\'option de diffusion de la socket, que ping n\'active qu\'avec -b. Vise l\'adresse d\'une machine, ou demande explicitement la diffusion.'],

  /* ---- Couche 4 ---- */
  ['PORT_FERME', 4, 'transport', 'Aucun service n\'écoute sur ce port',
    'La machine de destination répond, mais pas le service.',
    'Regarde quels services écoutent sur {noeud} et sur quel port.',
    'Aucun processus de {noeud} n\'écoute sur le port visé : le noyau répond par un RST en TCP, par « port unreachable » en UDP.'],
  ['ECOUTE_RESTREINTE', 4, 'transport', 'Service lié à une autre adresse',
    'Le service existe mais n\'accepte pas les connexions qui arrivent par ce chemin.',
    'Regarde sur quelle adresse le service de {noeud} est lié.',
    'Le service de {noeud} écoute seulement sur une adresse précise (par exemple la boucle locale) : une connexion vers une autre adresse de la machine ne le trouve pas. Lie-le à toutes les adresses ou à la bonne.'],
  ['PORT_SOURCE_OCCUPE', 4, 'transport', 'Port source déjà pris par un service',
    'L\'outil refuse de partir : le port source demandé est déjà utilisé sur la machine.',
    'Regarde quels services écoutent sur {noeud} et compare avec le port source demandé.',
    'Un service de {noeud} écoute déjà sur ce port : le noyau refuse de lier une autre socket au même port, même avec SO_REUSEADDR. Choisis un autre port source, ou laisse le noyau en tirer un.'],
  ['TCP_REPONSE_INATTENDUE', 4, 'transport', 'Réponse d\'une adresse inattendue',
    'Une réponse revient, mais pas de l\'adresse à laquelle le client a parlé.',
    'Compare l\'adresse que le client a visée et celle d\'où vient la réponse reçue par {noeud}.',
    'Le client {noeud} reçoit la réponse d\'une autre adresse que celle qu\'il a contactée : la réponse contourne l\'équipement qui a traduit l\'adresse à l\'aller, qui n\'a donc pas pu la retraduire.'],
  ['DELAI_DEPASSE', 4, 'transport', 'Pas de réponse dans le délai',
    'Rien ne revient, sans message d\'erreur.',
    'Suis le trajet pas à pas et repère le dernier équipement qui voit passer le paquet.',
    'Le paquet ou sa réponse disparaît après {noeud} sans message : un filtrage silencieux, un équipement qui ne route pas ou une réponse qui part ailleurs.'],

  /* ---- Netfilter ---- */
  ['PARE_FEU_DROP', 3, 'filtrage', 'Jeté par une règle DROP',
    'Un pare-feu jette le paquet sans prévenir.',
    'Lis la chaîne {chaine} de la table {table} sur {noeud} dans l\'ordre : la première règle qui correspond décide.',
    'La {champ} de la chaîne {chaine} sur {noeud} correspond à ce paquet et le jette : modifie-la, ou place avant elle une règle plus précise qui accepte ce trafic.'],
  ['PARE_FEU_REJECT', 3, 'filtrage', 'Refusé par une règle REJECT',
    'Un pare-feu refuse le paquet et le dit à l\'émetteur.',
    'Lis la chaîne {chaine} de la table {table} sur {noeud} dans l\'ordre.',
    'La {champ} de la chaîne {chaine} sur {noeud} rejette ce paquet et renvoie une erreur : c\'est un refus explicite, pas une panne.'],
  ['PARE_FEU_POLITIQUE', 3, 'filtrage', 'Jeté par la politique par défaut',
    'Aucune règle n\'accepte ce paquet, et la chaîne jette par défaut.',
    'Parcours la chaîne {chaine} de {noeud} : quelle règle aurait dû accepter ce trafic ?',
    'Aucune règle de la chaîne {chaine} (table {table}) de {noeud} ne correspond : la politique par défaut DROP s\'applique. Ajoute une règle qui accepte ce trafic, dans le bon sens.'],
  ['CONNTRACK_INVALIDE', 3, 'filtrage', 'Paquet hors connexion connue (INVALID)',
    'Le pare-feu à états ne reconnaît pas ce paquet comme appartenant à une connexion.',
    'Demande-toi si {noeud} a vu passer le début de cette connexion.',
    '{noeud} voit une réponse dont il n\'a jamais vu la demande : le suivi de connexion la classe INVALID. Le trafic aller et retour doit traverser le même pare-feu.'],
  ['NAT_ABSENT', 3, 'nat', 'Adresse privée envoyée sur un réseau public',
    'La réponse ne revient pas parce que l\'adresse source n\'est pas joignable de l\'extérieur.',
    'Regarde quelle adresse source porte le paquet quand il quitte le réseau privé par {noeud}.',
    'Le paquet sort par {noeud} avec une adresse privée : personne au-delà ne sait y répondre. Il faut traduire la source (SNAT ou MASQUERADE) en sortie.'],
  ['NAT_BOUCLAGE_MARTIEN', 3, 'nat', 'Redirection vers la boucle locale depuis le réseau',
    'Une traduction de destination envoie le paquet vers une adresse de boucle locale.',
    'Regarde la cible de la règle de traduction de {noeud}.',
    'Sur {noeud}, une règle DNAT envoie vers la boucle locale un paquet venu du réseau : le noyau le jette comme martien. Vise une adresse de l\'interface ou utilise REDIRECT.'],

  /* ---- Tunnels ---- */
  ['WG_PAS_DE_PAIR', 3, 'tunnel', 'Aucun pair WireGuard pour cette destination',
    'Le tunnel ne sait pas à quel pair confier ce paquet.',
    'Compare la destination avec les AllowedIPs des pairs de {interface} sur {noeud}.',
    'Aucun pair de {interface} sur {noeud} n\'a cette destination dans ses AllowedIPs : WireGuard route par clé, ajoute le préfixe aux AllowedIPs du bon pair.'],
  ['WG_SOURCE_NON_AUTORISEE', 3, 'tunnel', 'Source refusée par WireGuard à l\'arrivée',
    'Le paquet traverse le tunnel puis disparaît à l\'arrivée.',
    'Compare la source du paquet interne avec les AllowedIPs du pair émetteur, côté {noeud}.',
    '{noeud} déchiffre le paquet mais sa source n\'est pas dans les AllowedIPs du pair qui l\'envoie : WireGuard le jette. Les AllowedIPs servent aussi de filtre d\'entrée.'],
  ['WG_PAIR_INCONNU', 3, 'tunnel', 'Clé publique inconnue du pair',
    'La poignée de main WireGuard n\'aboutit pas.',
    'Vérifie que {noeud} connaît la clé publique de celui qui l\'appelle.',
    '{noeud} reçoit une initiation de poignée de main d\'une clé qu\'aucun de ses pairs ne porte : il l\'ignore sans répondre. Déclare la clé publique de l\'autre côté.'],
  ['WG_SANS_ENDPOINT', 3, 'tunnel', 'Pair sans adresse de contact',
    'Le tunnel ne sait pas où envoyer les paquets chiffrés.',
    'Regarde si le pair {pair} de {noeud} a une adresse de contact (Endpoint).',
    'Le pair {pair} de {noeud} n\'a pas d\'Endpoint et ne l\'a jamais contacté : un des deux côtés doit connaître l\'adresse de l\'autre pour lancer la poignée de main.'],
  ['WG_POIGNEE_SANS_REPONSE', 3, 'tunnel', 'Poignée de main sans réponse',
    'Les paquets chiffrés partent mais rien ne revient.',
    'Suis le paquet UDP de la poignée de main de {noeud} jusqu\'au pair.',
    'La poignée de main de {noeud} n\'obtient pas de réponse : le paquet UDP est perdu en route (pare-feu, route, mauvais port d\'écoute) ou le pair ne connaît pas sa clé.'],
  ['TUNNEL_SANS_INTERFACE', 3, 'tunnel', 'Paquet encapsulé sans tunnel correspondant',
    'Un paquet encapsulé arrive sur une machine qui ne sait pas le décapsuler.',
    'Compare les extrémités du tunnel sur {noeud} avec celles du paquet reçu.',
    '{noeud} reçoit un paquet encapsulé dont la source et la destination ne correspondent à aucun de ses tunnels : vérifie les adresses locale et distante des deux côtés.'],
  ['TUNNEL_MTU', 3, 'tunnel', 'Paquet trop gros pour le tunnel',
    'L\'encapsulation rend le paquet trop gros.',
    'Compare la MTU du tunnel {interface} de {noeud} avec celle du lien qui le porte, surcoût compris.',
    'Le paquet encapsulé par {interface} sur {noeud} dépasse la MTU du lien physique : la MTU du tunnel doit être celle du lien moins le surcoût de l\'encapsulation.'],
  ['IPSEC_SANS_SA', 3, 'tunnel', 'Politique IPsec sans association de sécurité',
    'Le trafic doit être chiffré mais aucune clé n\'existe pour le faire.',
    'Compare les politiques et les associations de sécurité de {noeud}.',
    'Une politique sortante de {noeud} exige ESP vers ce pair, mais aucune SA ne correspond à son modèle (extrémités, protocole, mode) : le paquet est jeté.'],
  ['IPSEC_SANS_POLITIQUE', 3, 'tunnel', 'Paquet déchiffré sans politique d\'entrée',
    'Le paquet est déchiffré puis jeté.',
    'Regarde les politiques de direction entrante et de transit de {noeud}.',
    '{noeud} déchiffre le paquet mais aucune politique « in » (pour lui) ou « fwd » (pour le transit) ne l\'accepte : en mode tunnel, le noyau exige une politique pour le trafic déchiffré.'],
  ['IPSEC_EN_CLAIR_REFUSE', 3, 'tunnel', 'Trafic en clair là où IPsec est exigé',
    'Le paquet arrive en clair alors que le récepteur attend du chiffré.',
    'Regarde pourquoi ce paquet n\'a pas été chiffré au départ, avant {noeud}.',
    '{noeud} exige ESP pour ce trafic mais le reçoit en clair : à l\'émission, le paquet ne correspondait pas au sélecteur de la politique (souvent parce que sa source a été traduite avant).'],

  /* ---- DNS ---- */
  ['DNS_PAS_DE_SERVEUR', 7, 'dns', 'Aucun serveur DNS configuré',
    'La machine ne sait pas à qui poser la question.',
    'Regarde la configuration du résolveur de {noeud}.',
    '{noeud} n\'a aucun serveur de noms dans sa configuration : sans fichier hosts qui connaît le nom, la résolution échoue tout de suite.'],
  ['DNS_SERVEUR_INJOIGNABLE', 7, 'dns', 'Serveur DNS injoignable',
    'La question DNS part mais aucune réponse ne revient.',
    'Suis le paquet UDP de la requête DNS de {noeud} jusqu\'au serveur.',
    'La requête DNS de {noeud} n\'obtient pas de réponse : le serveur est injoignable, ne sert pas ce port, ou un pare-feu bloque l\'UDP de ce service.'],
  ['DNS_NXDOMAIN', 7, 'dns', 'Le nom n\'existe pas (NXDOMAIN)',
    'Le serveur faisant autorité répond que ce nom n\'existe pas.',
    'Regarde la zone {zone} et cherche le nom {nom}.',
    'La zone {zone} ne contient aucun enregistrement pour {nom}, ni descendant : ajoute l\'enregistrement, ou vérifie l\'orthographe et le domaine de recherche.'],
  ['DNS_NODATA', 7, 'dns', 'Le nom existe mais pas ce type d\'enregistrement',
    'Le nom existe, mais pas avec le type demandé.',
    'Regarde quels types d\'enregistrements la zone {zone} porte pour {nom}.',
    'La zone {zone} connaît {nom} mais n\'a pas d\'enregistrement du type demandé : NOERROR sans réponse n\'est pas NXDOMAIN.'],
  ['DNS_SERVFAIL', 7, 'dns', 'Échec du serveur récursif (SERVFAIL)',
    'Le résolveur récursif n\'arrive pas au bout de la résolution.',
    'Suis les étapes de la résolution à partir de la racine et repère celle qui échoue.',
    'Le résolveur {noeud} n\'obtient pas de réponse exploitable des serveurs de la chaîne de délégation : serveur injoignable, délégation boiteuse ou colle manquante.'],
  ['DNS_REFUSE', 7, 'dns', 'Requête refusée (REFUSED)',
    'Le serveur interrogé refuse de répondre.',
    'Regarde si {noeud} fait autorité pour ce nom ou accepte la récursion pour ce client.',
    '{noeud} ne fait pas autorité pour ce nom et n\'offre pas la récursion à ce client : interroge le bon serveur, ou autorise ce client.'],
  ['DNS_DELEGATION_BOITEUSE', 7, 'dns', 'Délégation boiteuse',
    'Un serveur désigné pour une zone ne fait pas autorité pour elle.',
    'Compare les serveurs NS de la délégation de {zone} avec ce que ces serveurs servent vraiment.',
    'La zone parente délègue {zone} à un serveur qui ne la sert pas : corrige les NS de la délégation, ou charge la zone sur ce serveur.'],
  ['DNS_COLLE_MANQUANTE', 7, 'dns', 'Enregistrement de colle manquant',
    'Le résolveur ne trouve pas l\'adresse du serveur de la zone.',
    'Regarde si le nom du serveur NS de {zone} est à l\'intérieur de {zone} elle-même.',
    'Le serveur de {zone} porte un nom situé dans {zone} : la zone parente doit fournir son adresse (colle), sinon personne ne peut le contacter.'],
  ['DNS_BOUCLE_CNAME', 7, 'dns', 'Chaîne CNAME qui boucle ou trop longue',
    'La résolution suit des alias sans jamais arriver à une adresse.',
    'Suis les CNAME à partir de {nom}.',
    'Les alias à partir de {nom} reviennent sur eux-mêmes ou s\'enchaînent sans fin : un CNAME doit finir sur un nom qui porte l\'enregistrement voulu.'],
  ['DNS_MAUVAISE_REPONSE', 7, 'dns', 'La résolution ne donne pas l\'adresse attendue',
    'Le nom se résout, mais pas vers la bonne cible.',
    'Regarde d\'où vient la réponse : fichier hosts, cache ou zone {zone}.',
    'La réponse obtenue pour {nom} vient d\'une source qui ne porte pas la bonne valeur : corrige l\'enregistrement, l\'entrée hosts ou attends l\'expiration du cache.'],
  ['DNS_HOSTS_PRIORITAIRE', 7, 'dns', 'Le fichier hosts court-circuite le DNS',
    'La machine répond seule, sans interroger le DNS.',
    'Regarde le fichier hosts de {noeud} et l\'ordre des sources de nsswitch.',
    'Une entrée du fichier hosts de {noeud} correspond à {nom} et nsswitch consulte « files » avant « dns » : le DNS n\'est jamais interrogé.'],
  ['DNS_RECHERCHE', 7, 'dns', 'Domaine de recherche ajouté au nom',
    'Le résolveur a interrogé un autre nom que celui que tu as tapé.',
    'Regarde les domaines de recherche et l\'option ndots de {noeud}.',
    'Le nom tapé compte moins de points que ndots : le résolveur de {noeud} essaie d\'abord chaque domaine de recherche. Termine le nom par un point pour l\'interroger tel quel.'],
  ['DNS_CACHE_PERIME', 7, 'dns', 'Réponse ancienne servie par un cache',
    'La réponse ne reflète pas la dernière modification de la zone.',
    'Regarde le TTL de l\'enregistrement en cache sur {noeud}.',
    'Le résolveur {noeud} sert l\'ancienne valeur depuis son cache tant que son TTL n\'a pas expiré : attends, ou vide le cache.'],

  /* ---- Applicatif et TLS ---- */
  ['HTTP_404', 7, 'http', 'Ressource ou site inconnu (404)',
    'Le serveur répond, mais ne connaît pas ce qui est demandé.',
    'Regarde les sites virtuels et les chemins servis par {noeud}.',
    '{noeud} ne sert ni ce nom d\'hôte ni ce chemin : l\'en-tête Host choisit le site virtuel, vérifie qu\'il correspond.'],
  ['HTTP_502', 7, 'http', 'Mauvaise passerelle (502)',
    'Le proxy n\'a pas obtenu de réponse correcte du serveur derrière lui.',
    'Suis la connexion que le proxy {noeud} ouvre vers son serveur d\'arrière-plan.',
    'Le proxy {noeud} n\'arrive pas à se connecter au serveur d\'arrière-plan choisi (refus ou erreur) : vérifie l\'adresse, le port et l\'écoute de ce serveur.'],
  ['HTTP_503', 7, 'http', 'Service indisponible (503)',
    'Le répartiteur n\'a aucun serveur en bon état à qui transmettre.',
    'Regarde le résultat des sondes de santé de {noeud}.',
    'Toutes les sondes de santé de {noeud} échouent : chaque serveur d\'arrière-plan est marqué hors service. Corrige la sonde (port, chemin) ou les serveurs.'],
  ['HTTP_504', 7, 'http', 'Délai de passerelle dépassé (504)',
    'Le proxy a attendu une réponse qui n\'est jamais venue.',
    'Suis la connexion du proxy {noeud} vers le serveur d\'arrière-plan.',
    'La connexion du proxy {noeud} vers le serveur d\'arrière-plan reste sans réponse : un filtrage silencieux ou une route manquante entre eux.'],
  ['HTTP_STATUT', 7, 'http', 'Code de statut HTTP inattendu',
    'La requête aboutit mais pas avec le résultat voulu.',
    'Regarde quel serveur a produit la réponse et pourquoi.',
    'La réponse vient de {noeud} avec un statut différent de celui attendu : vérifie le site virtuel, le chemin et le serveur d\'arrière-plan choisis.'],
  ['SONDE_SANTE', 7, 'http', 'Sonde de santé en échec',
    'Le répartiteur considère un serveur comme hors service.',
    'Rejoue la sonde de santé de {noeud} vers ce serveur.',
    'La sonde de {noeud} vers ce serveur échoue (connexion ou statut) : le répartiteur ne lui envoie plus de trafic.'],
  ['TLS_EXPIRE', 7, 'tls', 'Certificat expiré',
    'Le client refuse le certificat présenté.',
    'Compare les dates de validité des certificats de la chaîne avec la date du jour simulée.',
    'Un certificat de la chaîne servie par {noeud} est expiré à la date simulée : renouvelle-le.'],
  ['TLS_PAS_ENCORE_VALIDE', 7, 'tls', 'Certificat pas encore valide',
    'Le client refuse un certificat dont la période n\'a pas commencé.',
    'Compare la date de début de validité avec la date simulée.',
    'Un certificat de la chaîne servie par {noeud} n\'est pas encore valide à la date simulée : vérifie sa date de début ou l\'horloge.'],
  ['TLS_NOM_DIFFERENT', 7, 'tls', 'Le certificat ne couvre pas ce nom',
    'Le certificat est valide, mais pas pour le nom demandé.',
    'Compare le nom demandé par le client avec les noms alternatifs (SAN) du certificat servi par {noeud}.',
    'Aucun nom alternatif du certificat servi par {noeud} ne correspond au nom demandé : un joker ne couvre qu\'un seul niveau, et le CN n\'est plus consulté quand des SAN existent.'],
  ['TLS_AC_INCONNUE', 7, 'tls', 'Autorité de certification non reconnue',
    'Le client ne fait pas confiance à l\'émetteur du certificat.',
    'Remonte la chaîne jusqu\'à sa racine et compare avec le magasin de confiance du client {noeud}.',
    'La chaîne servie remonte à une racine absente du magasin de confiance de {noeud} : ajoute cette autorité au magasin, ou fais signer le certificat par une autorité reconnue.'],
  ['TLS_CHAINE_INCOMPLETE', 7, 'tls', 'Chaîne de certificats incomplète',
    'Le client ne peut pas relier le certificat à une autorité qu\'il connaît.',
    'Regarde quels certificats intermédiaires {noeud} envoie avec le sien.',
    '{noeud} n\'envoie pas le certificat intermédiaire qui relie le sien à la racine : le client ne peut pas construire la chaîne. Ajoute l\'intermédiaire au fichier servi.'],
  ['TLS_ANCRE_NON_RACINE', 7, 'tls', 'Ancre de confiance qui n\'est pas une racine',
    'La chaîne s\'arrête sur un certificat de confiance qui n\'est pas auto-signé.',
    'Regarde quel certificat du magasin de confiance termine la chaîne, et qui l\'a émis.',
    'Sans l\'option de chaîne partielle, OpenSSL veut remonter jusqu\'à un certificat auto-signé de confiance : place la racine dans le magasin, ou active la confiance partielle (curl le fait par défaut).'],
  ['TLS_AUTO_SIGNE', 7, 'tls', 'Certificat auto-signé',
    'Le certificat s\'est signé lui-même.',
    'Regarde l\'émetteur du certificat servi par {noeud}.',
    'Le certificat servi par {noeud} est son propre émetteur et n\'est pas dans le magasin de confiance du client : utilise un certificat signé par une autorité reconnue.'],
  ['TLS_PAS_DE_CERTIFICAT', 7, 'tls', 'Aucun certificat pour ce service',
    'Le serveur ne sait pas quel certificat présenter.',
    'Regarde la configuration TLS du service de {noeud}.',
    'Le service de {noeud} n\'a aucun certificat pour ce nom, ni de certificat par défaut : la poignée de main échoue.'],
  ['TLS_EMETTEUR_NON_AC', 7, 'tls', 'Émetteur qui n\'est pas une autorité',
    'Un certificat de la chaîne a été signé par un certificat qui n\'a pas le droit de signer.',
    'Regarde le rôle (autorité ou non) de chaque émetteur de la chaîne servie par {noeud}.',
    'Un certificat intermédiaire de la chaîne servie par {noeud} n\'est pas marqué comme autorité (extension basicConstraints sans le drapeau d\'autorité) : seul un certificat d\'autorité peut en signer d\'autres.'],
  ['TLS_SANS_TLS', 7, 'tls', 'Le service ne parle pas TLS',
    'Le client parle TLS à un service qui répond en clair, ou l\'inverse.',
    'Regarde si le service de {noeud} sur ce port est configuré en TLS.',
    'Le schéma de l\'URL et la configuration du service de {noeud} ne concordent pas : l\'un parle TLS, l\'autre non.'],

  /* ---- Cloud (VPC) ---- */
  ['SG_ENTRANT', 4, 'cloud', 'Refusé par un groupe de sécurité (entrée)',
    'L\'instance de destination ne laisse pas entrer ce trafic.',
    'Lis les règles entrantes des groupes de sécurité attachés à {noeud}.',
    'Aucune règle entrante des groupes de sécurité de {noeud} n\'autorise ce protocole, ce port et cette source : un groupe de sécurité n\'a que des autorisations, ajoute celle qui manque.'],
  ['SG_SORTANT', 4, 'cloud', 'Refusé par un groupe de sécurité (sortie)',
    'L\'instance émettrice ne laisse pas sortir ce trafic.',
    'Lis les règles sortantes des groupes de sécurité attachés à {noeud}.',
    'Aucune règle sortante des groupes de sécurité de {noeud} n\'autorise ce trafic : un groupe neuf autorise toute sortie, quelqu\'un a restreint celui-ci.'],
  ['ACL_ENTRANTE', 4, 'cloud', 'Refusé par une ACL réseau (entrée du sous-réseau)',
    'Le trafic est arrêté à la frontière du sous-réseau.',
    'Lis les règles entrantes de l\'ACL du sous-réseau {noeud} par numéro croissant.',
    'Dans l\'ACL du sous-réseau {noeud}, la première règle entrante qui correspond est {champ} et elle refuse : les règles se lisent par numéro croissant, la première qui correspond décide.'],
  ['ACL_SORTANTE', 4, 'cloud', 'Refusé par une ACL réseau (sortie du sous-réseau)',
    'Le trafic ne peut pas quitter son sous-réseau.',
    'Lis les règles sortantes de l\'ACL du sous-réseau {noeud} par numéro croissant.',
    'Dans l\'ACL du sous-réseau {noeud}, la première règle sortante qui correspond est {champ} et elle refuse ce trafic.'],
  ['ACL_RETOUR', 4, 'cloud', 'Réponse refusée par une ACL sans état',
    'La requête passe, la réponse est arrêtée.',
    'Regarde les ports de destination de la réponse et les règles de l\'ACL du sous-réseau {noeud} dans ce sens.',
    'Une ACL réseau est sans état : la réponse vise un port éphémère du client, qu\'une règle de l\'ACL du sous-réseau {noeud} doit autoriser explicitement dans le sens {sens}.'],
  ['RT_PAS_DE_ROUTE', 3, 'cloud', 'Pas de route dans la table du sous-réseau',
    'Le sous-réseau ne sait pas où envoyer ce trafic.',
    'Lis la table de routage associée au sous-réseau {noeud}.',
    'La table de routage du sous-réseau {noeud} n\'a pas de route pour cette destination : seule la route locale du VPC existe par défaut.'],
  ['RT_TROU_NOIR', 3, 'cloud', 'Route vers une cible supprimée',
    'La route existe mais sa cible a disparu.',
    'Regarde l\'état des routes de la table du sous-réseau {noeud}.',
    'La route utilisée dans la table du sous-réseau {noeud} vise une cible qui n\'existe plus : elle est en état blackhole.'],
  ['IGW_SANS_IP_PUBLIQUE', 3, 'cloud', 'Instance sans adresse publique derrière la passerelle Internet',
    'Le trafic atteint la passerelle Internet mais ne sort pas.',
    'Regarde si {noeud} possède une adresse publique.',
    'La passerelle Internet ne traduit que les instances qui ont une adresse publique ou élastique : {noeud} n\'en a pas. Donne-lui une adresse publique ou passe par une passerelle NAT.'],
  ['IGW_ABSENTE', 3, 'cloud', 'Passerelle Internet absente ou non attachée',
    'La route vers Internet vise une passerelle qui n\'est pas là.',
    'Vérifie la passerelle Internet attachée au VPC de {noeud}.',
    'La route de {noeud} vise une passerelle Internet absente ou attachée à un autre VPC.'],
  ['NATGW_SANS_SORTIE', 3, 'cloud', 'Passerelle NAT sans route vers Internet',
    'La passerelle NAT reçoit le trafic mais ne sait pas le sortir.',
    'Lis la table de routage du sous-réseau où vit la passerelle NAT {noeud}.',
    'La passerelle NAT {noeud} vit dans un sous-réseau dont la table n\'envoie pas Internet vers une passerelle Internet : elle doit être dans un sous-réseau public.'],
  ['NATGW_ENTRANT', 3, 'cloud', 'Connexion entrante vers une passerelle NAT',
    'On essaie d\'ouvrir une connexion depuis Internet à travers une passerelle NAT.',
    'Demande-toi dans quel sens une passerelle NAT laisse ouvrir des connexions.',
    'Une passerelle NAT ne laisse passer que les connexions ouvertes depuis l\'intérieur : pour exposer un service, utilise une adresse publique ou un répartiteur de charge.'],
  ['RETOUR_ASYMETRIQUE', 3, 'cloud', 'La réponse ne repart pas par le même chemin',
    'La réponse emprunte un autre chemin que la requête.',
    'Lis la table de routage du sous-réseau {noeud} pour la route vers le client.',
    'La table du sous-réseau {noeud} renvoie la réponse vers une autre sortie que celle d\'où vient la requête : la traduction d\'adresse ne peut pas se défaire et la réponse est perdue.'],
  ['CLOUD_SERVICE_FERME', 4, 'cloud', 'Rien n\'écoute sur l\'instance',
    'L\'instance reçoit le trafic mais aucun service ne répond.',
    'Regarde les services qui écoutent sur {noeud}.',
    'Aucun service de {noeud} n\'écoute sur ce protocole et ce port.'],
  ['CLOUD_ADRESSE_RESERVEE', 3, 'cloud', 'Adresse réservée par le fournisseur',
    'Une adresse utilisée est réservée par le fournisseur dans le sous-réseau.',
    'Regarde quelles adresses le fournisseur garde dans chaque sous-réseau.',
    'Le fournisseur réserve les quatre premières adresses et la dernière de chaque sous-réseau : l\'adresse de {noeud} tombe sur l\'une d\'elles.'],

  /* ---- Objectifs ---- */
  ['OBJ_DEVRAIT_ETRE_BLOQUE', null, 'objectif', 'Ce trafic devrait être bloqué',
    'Ce trafic passe alors que l\'objectif demande qu\'il soit arrêté.',
    'Repère le long du trajet l\'équipement le mieux placé pour filtrer ce trafic.',
    'Le trafic traverse sans obstacle jusqu\'à {noeud} : ajoute un filtrage sur le trajet, au plus près de la source ou de la destination selon la consigne.'],
  ['OBJ_SOURCE_INATTENDUE', null, 'objectif', 'La destination voit une autre adresse source',
    'Le serveur ne voit pas l\'adresse source demandée.',
    'Regarde où, sur le trajet, l\'adresse source est traduite ou ne l\'est pas.',
    'La traduction de source sur le trajet vers {noeud} ne produit pas l\'adresse attendue : vérifie la règle de traduction, son interface de sortie et sa cible.'],
  ['OBJ_CHEMIN', null, 'objectif', 'Le trafic ne suit pas le chemin demandé',
    'Le paquet arrive, mais par un autre chemin que celui demandé.',
    'Compare le trajet suivi avec le chemin demandé et repère le premier écart.',
    'À partir de {noeud}, le paquet prend une autre route que celle demandée : modifie la route utilisée par ce nœud.'],
  ['OBJ_ROUTES_EN_TROP', 3, 'objectif', 'Table de routage plus longue que demandé',
    'Le trafic passe peut-être, mais la table de {noeud} ne respecte pas la consigne.',
    'Compte les routes statiques de {noeud} et relis ce que demande la consigne.',
    'La table de {noeud} n\'a pas le nombre de routes que demande la consigne : plusieurs routes peuvent souvent se résumer en une seule, plus courte, qui couvre exactement les mêmes réseaux.'],
  ['OBJ_FORME_REGLE', 3, 'objectif', 'Règle de pare-feu d\'une forme non demandée',
    'Le trafic se comporte peut-être comme attendu, mais les règles de {noeud} ne suivent pas la consigne.',
    'Relis la consigne : elle impose ou interdit une manière d\'écrire les règles de {noeud}.',
    'Les règles de {noeud} n\'ont pas la forme demandée : la consigne impose ou exclut une correspondance précise (par exemple le suivi de connexion). Compare chaque règle à cette exigence.'],
  ['OBJ_LINT', null, 'objectif', 'La configuration contient encore des erreurs',
    'La configuration contient des incohérences.',
    'Lis la liste des erreurs de configuration et commence par la première.',
    'La configuration de {noeud} contient une erreur signalée sur {champ}.'],

  /* ---- Calculs d'adresses ---- */
  ['CALC_SYNTAXE', null, 'calcul', 'Réponse mal formée',
    'La réponse ne se lit pas comme une adresse ou un nombre.',
    'Relis le format demandé pour le champ {champ}.',
    'Le champ {champ} doit contenir une valeur au format demandé : quatre octets pointés pour une adresse, un nombre pour une longueur ou un compte.'],
  ['CALC_RESEAU', null, 'calcul', 'Adresse de réseau fausse',
    'L\'adresse de réseau ne correspond pas au préfixe.',
    'Écris l\'adresse en binaire et repère la frontière entre partie réseau et partie hôte.',
    'L\'adresse de réseau s\'obtient en gardant les bits de la partie réseau et en mettant tous les bits d\'hôte à zéro (un ET logique avec le masque).'],
  ['CALC_BROADCAST', null, 'calcul', 'Adresse de diffusion fausse',
    'L\'adresse de diffusion ne correspond pas au préfixe.',
    'Repère combien de bits d\'hôte laisse le préfixe.',
    'L\'adresse de diffusion garde la partie réseau et met tous les bits d\'hôte à un : c\'est la dernière adresse du bloc.'],
  ['CALC_PREMIERE', null, 'calcul', 'Première adresse utilisable fausse',
    'La première adresse d\'hôte n\'est pas la bonne.',
    'Pars de l\'adresse de réseau du bloc.',
    'La première adresse utilisable suit l\'adresse de réseau, sauf sur un lien point à point à deux adresses et pour une route d\'hôte unique, où il n\'y a pas d\'adresse de réseau réservée.'],
  ['CALC_DERNIERE', null, 'calcul', 'Dernière adresse utilisable fausse',
    'La dernière adresse d\'hôte n\'est pas la bonne.',
    'Pars de l\'adresse de diffusion du bloc.',
    'La dernière adresse utilisable précède l\'adresse de diffusion, sauf sur un lien point à point à deux adresses et pour une route d\'hôte unique.'],
  ['CALC_MASQUE', null, 'calcul', 'Masque faux',
    'Le masque ne correspond pas à la longueur de préfixe.',
    'Écris autant de bits à un que la longueur de préfixe, puis complète par des zéros.',
    'Le masque se lit octet par octet : chaque groupe de huit bits à un vaut le maximum d\'un octet, le dernier octet partiel additionne les poids des bits à un.'],
  ['CALC_PREFIXE', null, 'calcul', 'Longueur de préfixe fausse',
    'La longueur de préfixe ne correspond pas au masque ou au besoin.',
    'Compte les bits à un du masque, ou les bits d\'hôte nécessaires.',
    'La longueur de préfixe est le nombre de bits à un du masque ; pour loger un nombre d\'hôtes, il faut assez de bits d\'hôte pour eux plus le réseau et la diffusion.'],
  ['CALC_NB_HOTES', null, 'calcul', 'Nombre d\'hôtes faux',
    'Le nombre d\'adresses utilisables est faux.',
    'Compte les bits d\'hôte et calcule la taille du bloc.',
    'Le nombre d\'hôtes vaut deux puissance le nombre de bits d\'hôte, moins les adresses de réseau et de diffusion (sauf sur un lien point à point à deux adresses et pour une route d\'hôte unique).'],
  ['CALC_WILDCARD', null, 'calcul', 'Masque inverse faux',
    'Le masque inverse n\'est pas le bon.',
    'Pars du masque et inverse chaque bit.',
    'Le masque inverse (wildcard) a des zéros pour la partie réseau et des uns pour la partie hôte.'],
  ['CALC_BINAIRE', null, 'calcul', 'Conversion binaire fausse',
    'La conversion en binaire contient une erreur.',
    'Convertis chaque octet séparément, sur huit bits.',
    'Chaque octet s\'écrit sur huit bits, poids de gauche à droite : cent vingt-huit, soixante-quatre, trente-deux, seize, huit, quatre, deux, un.'],
  ['CALC_CATEGORIE', null, 'calcul', 'Catégorie d\'adresse fausse',
    'Cette adresse n\'appartient pas à la catégorie choisie.',
    'Compare l\'adresse avec les blocs réservés : privés, boucle locale, lien local, partagé, multidiffusion.',
    'Repère le bloc spécial qui contient cette adresse en comparant ses premiers bits avec ceux de chaque bloc réservé.'],
  ['CALC_APPARTENANCE', null, 'calcul', 'Appartenance au réseau mal évaluée',
    'La réponse sur l\'appartenance de l\'adresse au réseau est fausse.',
    'Applique le masque du réseau à l\'adresse testée.',
    'Une adresse appartient au réseau si, une fois masquée par le préfixe du réseau, elle donne l\'adresse du réseau.'],
  ['CALC_CHEVAUCHEMENT', null, 'calcul', 'Chevauchement mal évalué',
    'La réponse sur le chevauchement des deux blocs est fausse.',
    'Compare les deux blocs sur la longueur du plus court des deux préfixes.',
    'Deux blocs se chevauchent quand l\'un contient l\'adresse de réseau de l\'autre.'],
  ['CALC_IPV6', null, 'calcul', 'Forme IPv6 fausse',
    'La forme de l\'adresse IPv6 n\'est pas la forme canonique.',
    'Supprime les zéros de tête de chaque groupe, puis cherche la plus longue suite de groupes nuls.',
    'La forme canonique écrit les chiffres en minuscules, sans zéros de tête, et remplace par « :: » la plus longue suite d\'au moins deux groupes nuls, la première en cas d\'égalité.'],
  ['VLSM_MANQUANT', null, 'calcul', 'Sous-réseau manquant',
    'Un besoin n\'a pas reçu de sous-réseau.',
    'Reprends la liste des besoins et vérifie que chacun a sa réponse, dont {champ}.',
    'Le besoin {champ} n\'a pas de sous-réseau : alloue-le à son tour, du plus grand besoin au plus petit.'],
  ['VLSM_SYNTAXE', null, 'calcul', 'Sous-réseau mal écrit',
    'Le sous-réseau proposé ne se lit pas.',
    'Relis le format du champ {champ}.',
    'Le champ {champ} doit s\'écrire adresse de réseau, barre oblique, longueur de préfixe.'],
  ['VLSM_BITS_HOTE', null, 'calcul', 'Sous-réseau mal aligné',
    'Le sous-réseau proposé ne commence pas sur une frontière de bloc.',
    'Écris en binaire l\'adresse proposée pour {champ} et regarde ses bits d\'hôte.',
    'L\'adresse proposée pour {champ} a des bits d\'hôte à un : un sous-réseau commence à un multiple de sa taille.'],
  ['VLSM_HORS_BLOC', null, 'calcul', 'Sous-réseau hors du bloc de départ',
    'Le sous-réseau proposé sort du bloc à découper.',
    'Compare le sous-réseau de {champ} avec le bloc de départ.',
    'Le sous-réseau de {champ} n\'est pas inclus dans le bloc à découper.'],
  ['VLSM_TROP_PETIT', null, 'calcul', 'Sous-réseau trop petit',
    'Le sous-réseau proposé ne loge pas tous ses hôtes.',
    'Calcule la capacité du sous-réseau de {champ}.',
    'Le sous-réseau de {champ} a moins d\'adresses utilisables que d\'hôtes demandés : allonge sa partie hôte.'],
  ['VLSM_CHEVAUCHEMENT', null, 'calcul', 'Deux sous-réseaux se chevauchent',
    'Deux sous-réseaux proposés partagent des adresses.',
    'Compare les bornes du sous-réseau de {champ} avec celles des autres.',
    'Le sous-réseau de {champ} recouvre en partie un autre sous-réseau proposé : décale l\'un des deux.'],
  ['VLSM_GASPILLAGE', null, 'calcul', 'Sous-réseau plus grand que nécessaire',
    'Le sous-réseau proposé gaspille des adresses.',
    'Calcule le plus petit bloc qui loge le besoin de {champ}.',
    'Le sous-réseau de {champ} est plus grand que nécessaire : un bloc plus petit loge déjà tous ses hôtes.'],

  /* ---- Configuration (lint) ---- */
  ['CONFIG_ADRESSE_INVALIDE', 3, 'configuration', 'Adresse invalide',
    'Une adresse de la configuration ne se lit pas.',
    'Relis le champ {champ} de {noeud}.',
    'Le champ {champ} de {noeud} ne contient pas une adresse valide avec sa longueur de préfixe.'],
  ['CONFIG_MASQUE_INVALIDE', 3, 'configuration', 'Masque invalide',
    'Un masque de la configuration n\'est pas valide.',
    'Écris en binaire le masque du champ {champ} de {noeud}.',
    'Le masque du champ {champ} de {noeud} n\'a pas tous ses bits à un contigus à gauche.'],
  ['CONFIG_IP_DUPLIQUEE', 3, 'configuration', 'Adresse configurée deux fois',
    'Une même adresse est portée par deux interfaces.',
    'Compare les adresses de {noeud} avec celles des autres machines.',
    'L\'adresse de {interface} sur {noeud} est aussi configurée sur une autre interface du réseau.'],
  ['CONFIG_MAC_DUPLIQUEE', 2, 'configuration', 'Adresse MAC dupliquée',
    'Deux interfaces portent la même adresse matérielle.',
    'Compare les adresses MAC des interfaces du domaine de diffusion de {noeud}.',
    'L\'adresse MAC de {interface} sur {noeud} est aussi portée par une autre interface du même domaine de diffusion.'],
  ['CONFIG_ADRESSE_RESEAU', 3, 'configuration', 'Adresse de réseau donnée à un hôte',
    'Une interface porte une adresse qui désigne un réseau.',
    'Calcule l\'adresse de réseau du sous-réseau de {interface} sur {noeud}.',
    'L\'adresse de {interface} sur {noeud} est l\'adresse de réseau de son sous-réseau : choisis une adresse de la plage d\'hôtes.'],
  ['CONFIG_ADRESSE_DIFFUSION', 3, 'configuration', 'Adresse de diffusion donnée à un hôte',
    'Une interface porte l\'adresse de diffusion de son sous-réseau.',
    'Calcule l\'adresse de diffusion du sous-réseau de {interface} sur {noeud}.',
    'L\'adresse de {interface} sur {noeud} est l\'adresse de diffusion de son sous-réseau : choisis une adresse de la plage d\'hôtes.'],
  ['CONFIG_SOUS_RESEAUX_CHEVAUCHANTS', 3, 'configuration', 'Sous-réseaux qui se chevauchent sur un même équipement',
    'Deux interfaces d\'un même équipement couvrent des adresses communes.',
    'Compare les sous-réseaux des interfaces de {noeud}.',
    'Les sous-réseaux de deux interfaces de {noeud} se chevauchent : le routage vers les adresses communes devient ambigu.'],
  ['CONFIG_PREFIXE_BITS_HOTE', 3, 'configuration', 'Destination de route avec des bits d\'hôte',
    'Une route vise une adresse qui n\'est pas une adresse de réseau.',
    'Relis la destination de la route {champ} de {noeud}.',
    'La destination de la route {champ} de {noeud} a des bits d\'hôte à un pour sa longueur : le noyau refuse la route.'],
  ['CONFIG_PASSERELLE_LOCALE', 3, 'configuration', 'Passerelle égale à une adresse locale',
    'Une route désigne comme passerelle une adresse de la machine elle-même.',
    'Relis la passerelle de la route {champ} de {noeud}.',
    'La passerelle de la route {champ} est une adresse de {noeud} lui-même : le noyau traite alors la destination comme directement joignable sur le lien.'],
  ['CONFIG_ROUTEUR_SANS_FORWARD', 3, 'configuration', 'Routeur qui ne transmet pas',
    'Un équipement placé comme routeur ne transmet pas les paquets.',
    'Regarde le réglage de transmission de {noeud}.',
    '{noeud} a plusieurs interfaces et sert de passerelle, mais ip_forward vaut zéro.'],
  ['CONFIG_INTERFACE_NON_RELIEE', 1, 'configuration', 'Interface sans lien',
    'Une interface configurée n\'est reliée à rien.',
    'Regarde les liens de {noeud}.',
    'L\'interface {interface} de {noeud} a une adresse mais aucun lien.'],
  ['CONFIG_LIEN_INVALIDE', 1, 'configuration', 'Lien mal décrit',
    'Un lien de la topologie désigne une extrémité qui n\'existe pas.',
    'Relis le lien {champ}.',
    'Le lien {champ} vise un nœud ou une interface inconnus, ou une interface déjà reliée.'],
  ['CONFIG_MTU_DIFFERENTE', 2, 'configuration', 'MTU différentes sur un même lien',
    'Les deux extrémités d\'un lien n\'ont pas la même MTU.',
    'Compare la MTU de {interface} sur {noeud} avec celle d\'en face.',
    'Les deux extrémités du lien de {interface} sur {noeud} n\'ont pas la même MTU : les gros paquets seront jetés dans un sens.'],
  ['CONFIG_REGLE', 3, 'configuration', 'Règle de pare-feu invalide',
    'Une règle de pare-feu est refusée.',
    'Relis la ligne {champ} des règles de {noeud}.',
    'La ligne {champ} des règles de {noeud} est refusée : option inconnue, option sans protocole, ou cible interdite dans cette table ou cette chaîne.'],
  ['CONFIG_REGLE_MASQUEE', 3, 'configuration', 'Règle jamais atteinte',
    'Une règle ne peut jamais s\'appliquer.',
    'Regarde les règles qui la précèdent dans la chaîne {chaine} de {noeud}.',
    'Une règle plus générale placée avant {champ} dans la chaîne {chaine} de {noeud} capture déjà tout ce trafic.'],
  ['CONFIG_WG', 3, 'configuration', 'Configuration WireGuard incohérente',
    'La configuration du tunnel WireGuard contient une incohérence.',
    'Relis les pairs de {interface} sur {noeud}.',
    'Sur {interface} de {noeud}, {champ} est incohérent : un préfixe des AllowedIPs ne peut appartenir qu\'à un seul pair, et une clé ne peut pas être son propre pair.'],
  ['CONFIG_DNS', 7, 'configuration', 'Zone DNS incohérente',
    'Une zone DNS contient un enregistrement interdit par les RFC.',
    'Relis la zone {zone}, autour du nom {nom}.',
    'Dans la zone {zone}, le nom {nom} porte une combinaison interdite : un CNAME ne coexiste avec aucun autre type, et une cible de NS ou de MX ne doit pas être un alias.'],
  ['CONFIG_VLAN', 2, 'configuration', 'VLAN incohérents sur un lien',
    'Les deux extrémités d\'un lien ne transportent pas les mêmes VLAN.',
    'Compare le mode et les VLAN des deux ports du lien de {noeud}.',
    'Le port {interface} de {noeud} et le port d\'en face n\'ont pas le même mode ou les mêmes VLAN.'],
  ['CONFIG_CLOUD', 3, 'configuration', 'Ressource cloud incohérente',
    'Une ressource du VPC est mal placée.',
    'Relis la ressource {noeud}.',
    'La ressource {noeud} sort du bloc de son VPC ou de son sous-réseau, ou en chevauche une autre ({champ}).'],
  ['CONFIG_TLS', 7, 'configuration', 'Certificat incohérent',
    'Un certificat de la configuration pose problème.',
    'Relis le certificat {champ}.',
    'Le certificat {champ} est expiré, sans nom alternatif ou signé par une autorité inconnue.'],
  ['SIM_LIMITE', null, 'simulation', 'Simulation interrompue',
    'La simulation a dépassé sa limite d\'événements.',
    'Cherche un phénomène qui se répète sans fin autour de {noeud}.',
    'Le moteur a arrêté la simulation près de {noeud} : une boucle ou une tempête produit des paquets sans fin.'],
];

const CATALOGUE = {};
for (const row of CATALOGUE_ROWS) {
  CATALOGUE[row[0]] = { code: row[0], couche: row[1], categorie: row[2], titre: row[3], indices: [row[4], row[5], row[6]] };
}
diag.catalogue = CATALOGUE;

function fillHint(tpl, loc) {
  return tpl.replace(/\{(\w+)\}/g, function (_, k) {
    const v = loc[k];
    if (v === undefined || v === null || v === '') {
      const defaults = {
        noeud: 'cet équipement', interface: 'cette interface', champ: 'ce champ', chaine: 'cette chaîne',
        table: 'cette table', sens: 'ce sens', nom: 'ce nom', zone: 'cette zone', pair: 'ce pair',
      };
      return defaults[k] || k;
    }
    return String(v);
  });
}

diag.hints = function (code, loc) {
  const c = CATALOGUE[code];
  if (!c) return [];
  return c.indices.map(function (h) { return fillHint(h, loc || {}); });
};

/* Fabrique un diagnostic. loc : {noeud, interface, champ, chaine, table, sens, nom, zone,
 * pair, couche, etape} ; constat : phrase factuelle sur ce qui s'est passé (elle peut
 * citer des valeurs de la configuration de l'apprenant, jamais la valeur attendue). */
diag.make = function (code, loc, constat) {
  const c = CATALOGUE[code];
  loc = loc || {};
  if (!c) throw new Error('code de diagnostic inconnu : ' + code);
  return {
    code: code,
    titre: c.titre,
    categorie: c.categorie,
    couche: loc.couche !== undefined ? loc.couche : c.couche,
    noeud: loc.noeud || null,
    interface: loc.interface || null,
    champ: loc.champ || null,
    chaine: loc.chaine || null,
    table: loc.table || null,
    sens: loc.sens || null,
    etape: loc.etape || null,
    constat: constat || c.titre,
    indices: diag.hints(code, loc),
  };
};

/* ======================================================================
 * 4. Topologie : normalisation et validation de la forme
 * ====================================================================== */

const topology = {};
NetSim.topology = topology;

const L3_TYPES = ['host', 'server', 'router', 'firewall'];
const NODE_TYPES = L3_TYPES.concat(['switch']);
const DEFAULT_MTU = { eth: 1500, lo: 65536, gre: 1476, ipip: 1480, wireguard: 1420, vlan: 1500 };

function ifaceKind(i) {
  if (i.kind) return i.kind;
  if (i.type) return i.type;
  if (i.name === 'lo') return 'lo';
  if (/^[\w-]+\.\d+$/.test(i.name)) return 'vlan';
  /* Noms usuels des tunnels sous Linux (gre0 et tunl0 sont les interfaces de repli des
   * modules ip_gre et ipip) ; une interface qui porte une clé ou des pairs est WireGuard. */
  if (i.privateKey !== undefined || i.peers !== undefined || /^wg\d*$/.test(i.name)) return 'wireguard';
  if (/^gre\d*$/.test(i.name)) return 'gre';
  if (/^(ipip|tunl)\d*$/.test(i.name)) return 'ipip';
  return 'eth';
}

function parseEndpoint(s) {
  if (isObj(s)) return { node: s.node, iface: s.iface || s.interface };
  if (typeof s !== 'string') return null;
  const k = s.indexOf(':');
  if (k < 0) return null;
  return { node: s.slice(0, k), iface: s.slice(k + 1) };
}

/* Renvoie une copie complétée par les valeurs par défaut, plus la liste des erreurs de
 * forme. La topologie d'origine n'est jamais modifiée. */
topology.normalize = function (topo) {
  const t = clone(topo || {});
  const errors = [];
  t.nodes = asArray(t.nodes);
  t.links = asArray(t.links);
  const seen = new Set();
  t.nodes.forEach(function (n, idx) {
    if (!n.id || typeof n.id !== 'string') {
      errors.push({ code: 'CONFIG_LIEN_INVALIDE', champ: 'nodes[' + idx + ']', message: 'nœud sans identifiant' });
      n.id = 'n' + idx;
    }
    if (seen.has(n.id)) errors.push({ code: 'CONFIG_LIEN_INVALIDE', noeud: n.id, champ: 'id', message: 'identifiant de nœud en double' });
    seen.add(n.id);
    n.type = n.type || 'host';
    if (NODE_TYPES.indexOf(n.type) < 0) {
      errors.push({ code: 'CONFIG_LIEN_INVALIDE', noeud: n.id, champ: 'type', message: 'type de nœud inconnu : ' + n.type });
      n.type = 'host';
    }
    n.label = n.label || n.id;
    n.x = Number.isFinite(n.x) ? n.x : 0;
    n.y = Number.isFinite(n.y) ? n.y : 0;
    if (n.type === 'switch') {
      n.ports = asArray(n.ports || n.interfaces).map(function (p) {
        const q = typeof p === 'string' ? { name: p } : p;
        q.mode = q.mode || 'access';
        if (q.mode === 'access') q.vlan = q.vlan === undefined ? 1 : Number(q.vlan);
        if (q.mode === 'trunk') {
          q.vlans = q.vlans === undefined || q.vlans === 'all' ? 'all' : asArray(q.vlans).map(Number);
          q.native = q.native === undefined ? 1 : (q.native === null ? null : Number(q.native));
        }
        q.mtu = q.mtu || 1500;
        return q;
      });
      delete n.interfaces;
      n.ageing = n.ageing === undefined ? 300 : n.ageing;
      return;
    }
    n.interfaces = asArray(n.interfaces).map(function (i) {
      const q = typeof i === 'string' ? { name: i } : i;
      q.kind = ifaceKind(q);
      q.addresses = asArray(q.addresses || q.address);
      delete q.address;
      q.mtu = q.mtu || DEFAULT_MTU[q.kind] || 1500;
      q.up = q.up !== false;
      if (q.kind === 'vlan') {
        const m = /^(.*)\.(\d+)$/.exec(q.name);
        q.parent = q.parent || (m ? m[1] : null);
        q.vlan = q.vlan !== undefined ? Number(q.vlan) : (m ? Number(m[2]) : null);
      }
      if (q.kind !== 'lo' && q.kind !== 'gre' && q.kind !== 'ipip' && q.kind !== 'wireguard') {
        q.mac = normMac(q.mac) || autoMac(n.id, q.kind === 'vlan' ? q.parent : q.name);
      }
      return q;
    });
    if (!n.interfaces.some(function (i) { return i.name === 'lo'; })) {
      n.interfaces.unshift({ name: 'lo', kind: 'lo', addresses: ['127.0.0.1/8'], mtu: 65536, up: true });
    }
    n.routes = asArray(n.routes).map(function (r) {
      const q = typeof r === 'string' ? parseRouteString(r) : Object.assign({}, r);
      if (q.to === 'default' || q.to === undefined) q.to = '0.0.0.0/0';
      q.type = q.type || 'unicast';
      q.metric = q.metric === undefined ? 0 : Number(q.metric);
      return q;
    });
    n.ipForward = n.ipForward === undefined ? (n.type === 'router' || n.type === 'firewall') : !!n.ipForward;
    n.rpFilter = n.rpFilter === undefined ? 0 : Number(n.rpFilter);
    n.services = asArray(n.services);
    const d = n.dns || {};
    n.dns = {
      nameservers: asArray(d.nameservers),
      search: asArray(d.search),
      ndots: d.ndots === undefined ? 1 : Number(d.ndots),
      timeout: d.timeout === undefined ? 5 : Number(d.timeout),
      attempts: d.attempts === undefined ? 2 : Number(d.attempts),
      hosts: typeof d.hosts === 'string' ? d.hosts.split('\n') : asArray(d.hosts),
      nsswitch: d.nsswitch ? asArray(d.nsswitch) : ['files', 'dns'],
    };
    n.trust = asArray(n.trust);
  });
  const used = new Set();
  t.links.forEach(function (l, idx) {
    l.id = l.id || ('l' + (idx + 1));
    const a = parseEndpoint(l.a);
    const b = parseEndpoint(l.b);
    if (!a || !b) {
      errors.push({ code: 'CONFIG_LIEN_INVALIDE', champ: l.id, message: 'extrémité de lien mal écrite (attendu « nœud:interface »)' });
      l._invalid = true;
      return;
    }
    for (const e of [a, b]) {
      const n = t.nodes.find(function (x) { return x.id === e.node; });
      const list = n ? (n.type === 'switch' ? n.ports : n.interfaces) : null;
      if (!n || !list.some(function (i) { return i.name === e.iface; })) {
        errors.push({ code: 'CONFIG_LIEN_INVALIDE', champ: l.id, message: 'le lien vise ' + e.node + ':' + e.iface + ', qui n\'existe pas' });
        l._invalid = true;
      } else if (used.has(e.node + ':' + e.iface)) {
        errors.push({ code: 'CONFIG_LIEN_INVALIDE', champ: l.id, message: e.node + ':' + e.iface + ' est déjà reliée par un autre lien' });
        l._invalid = true;
      }
      used.add(e.node + ':' + e.iface);
    }
    l.a = a.node + ':' + a.iface;
    l.b = b.node + ':' + b.iface;
  });
  t.pki = t.pki || { certificates: [] };
  t.pki.certificates = asArray(t.pki.certificates);
  t.date = t.date || '2026-06-01T12:00:00Z';
  return { topology: t, errors: errors };
};

/* « 10.0.0.0/24 via 10.0.1.1 dev eth0 metric 100 src 10.0.1.10 », comme ip route. */
function parseRouteString(s) {
  const tok = s.trim().split(/\s+/);
  const r = {};
  let i = 0;
  if (['unreachable', 'prohibit', 'blackhole'].indexOf(tok[0]) >= 0) {
    r.type = tok[0];
    i = 1;
  }
  r.to = tok[i++];
  while (i < tok.length) {
    const k = tok[i++];
    const v = tok[i++];
    if (k === 'via') r.via = v;
    else if (k === 'dev') r.dev = v;
    else if (k === 'metric') r.metric = Number(v);
    else if (k === 'src') r.src = v;
    else if (k === 'onlink') { r.onlink = true; i--; }
  }
  return r;
}
topology.parseRoute = parseRouteString;

/* ======================================================================
 * 5. Netfilter : analyse des règles (syntaxe iptables / iptables-save)
 * ====================================================================== */

const netfilter = {};
NetSim.netfilter = netfilter;

const NF_TABLES = {
  raw: ['PREROUTING', 'OUTPUT'],
  mangle: ['PREROUTING', 'INPUT', 'FORWARD', 'OUTPUT', 'POSTROUTING'],
  nat: ['PREROUTING', 'INPUT', 'OUTPUT', 'POSTROUTING'],
  filter: ['INPUT', 'FORWARD', 'OUTPUT'],
};
netfilter.tables = NF_TABLES;

/* Ordre exact de traversée par crochet, d'après les priorités du noyau
 * (NF_IP_PRI_RAW -300, CONNTRACK -200, MANGLE -150, NAT_DST -100, FILTER 0,
 * NAT_SRC 100, CONNTRACK_CONFIRM INT_MAX). La table security (priorité 50) n'est pas
 * modélisée. */
const HOOK_ORDER = {
  PREROUTING: ['raw', 'conntrack', 'mangle', 'nat'],
  INPUT: ['mangle', 'filter', 'nat', 'confirm'],
  FORWARD: ['mangle', 'filter'],
  OUTPUT: ['raw', 'conntrack', 'mangle', 'nat', 'filter'],
  POSTROUTING: ['mangle', 'nat', 'confirm'],
};
netfilter.hookOrder = HOOK_ORDER;

const ICMP_TYPES = {
  'any': [null, null],
  'echo-reply': [0, null], 'pong': [0, null],
  'destination-unreachable': [3, null],
  'network-unreachable': [3, 0], 'host-unreachable': [3, 1], 'protocol-unreachable': [3, 2],
  'port-unreachable': [3, 3], 'fragmentation-needed': [3, 4], 'source-route-failed': [3, 5],
  'network-prohibited': [3, 9], 'host-prohibited': [3, 10], 'communication-prohibited': [3, 13],
  'source-quench': [4, null], 'redirect': [5, null],
  'echo-request': [8, null], 'ping': [8, null],
  'time-exceeded': [11, null], 'ttl-zero-during-transit': [11, 0], 'ttl-exceeded': [11, 0],
  'parameter-problem': [12, null], 'timestamp-request': [13, null], 'timestamp-reply': [14, null],
};

const REJECT_WITH = {
  'icmp-net-unreachable': [3, 0], 'icmp-host-unreachable': [3, 1], 'icmp-port-unreachable': [3, 3],
  'icmp-proto-unreachable': [3, 2], 'icmp-net-prohibited': [3, 9], 'icmp-host-prohibited': [3, 10],
  'icmp-admin-prohibited': [3, 13], 'tcp-reset': ['tcp-reset', null],
};

const TARGET_RULES = {
  ACCEPT: { tables: null }, DROP: { tables: ['filter', 'mangle', 'raw'] }, RETURN: { tables: null },
  LOG: { tables: null },
  REJECT: { tables: ['filter'], chains: ['INPUT', 'FORWARD', 'OUTPUT'] },
  DNAT: { tables: ['nat'], chains: ['PREROUTING', 'OUTPUT'] },
  REDIRECT: { tables: ['nat'], chains: ['PREROUTING', 'OUTPUT'] },
  SNAT: { tables: ['nat'], chains: ['POSTROUTING', 'INPUT'] },
  MASQUERADE: { tables: ['nat'], chains: ['POSTROUTING'] },
  TCPMSS: { tables: ['mangle', 'filter'] },
  NOTRACK: { tables: ['raw'] }, CT: { tables: ['raw'] },
};

function tokenize(line) {
  const out = [];
  let cur = '';
  let q = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === q) { q = null; } else { cur += ch; }
      continue;
    }
    if (ch === '"' || ch === '\'') { q = ch; has = true; continue; }
    if (/\s/.test(ch)) {
      if (cur.length || has) { out.push(cur); cur = ''; has = false; }
      continue;
    }
    cur += ch;
  }
  if (cur.length || has) out.push(cur);
  return out;
}

function parsePortSpec(s) {
  /* « 22 », « 1024:65535 », « :1023 », « 80,443,8000:8100 » (multiport). */
  const ranges = [];
  for (const part of String(s).split(',')) {
    const m = /^(\d*)(?::(\d*))?$/.exec(part.trim());
    if (!m) return null;
    if (m[2] === undefined) {
      if (m[1] === '') return null;
      const v = Number(m[1]);
      if (v > 65535) return null;
      ranges.push([v, v]);
    } else {
      const a = m[1] === '' ? 0 : Number(m[1]);
      const b = m[2] === '' ? 65535 : Number(m[2]);
      if (a > 65535 || b > 65535) return null;
      ranges.push([Math.min(a, b), Math.max(a, b)]);
    }
  }
  return ranges;
}

function parseAddrSpec(s) {
  const c = ip.parseCidr(s);
  if (!c.ok) return null;
  return { net: c.networkN, mask: c.maskN, prefix: c.prefix, text: s };
}

const TCP_FLAG_NAMES = ['SYN', 'ACK', 'FIN', 'RST', 'URG', 'PSH'];
function parseFlagList(s) {
  if (s === 'ALL') return TCP_FLAG_NAMES.slice();
  if (s === 'NONE') return [];
  const out = s.split(',').map(function (x) { return x.trim().toUpperCase(); });
  for (const f of out) if (TCP_FLAG_NAMES.indexOf(f) < 0) return null;
  return out;
}

/* Analyse la partie « spécification » d'une règle (tout ce qui suit -A CHAÎNE).
 * Renvoie {rule} ou {error}. */
function parseRuleSpec(tokens, table, chain, isBuiltin) {
  const r = { matches: {}, target: null };
  let neg = false;
  const loaded = new Set();
  let i = 0;
  function need() {
    if (i >= tokens.length) throw { code: 'NF_ARGUMENT_MANQUANT', message: 'l\'option ' + tokens[i - 1] + ' attend une valeur' };
    return tokens[i++];
  }
  function flagNeg() {
    const v = neg;
    neg = false;
    return v;
  }
  try {
    while (i < tokens.length) {
      const t = tokens[i++];
      if (t === '!') { neg = true; continue; }
      switch (t) {
        case '-p': case '--protocol': {
          const v = need().toLowerCase();
          const map = { '1': 'icmp', '6': 'tcp', '17': 'udp', '47': 'gre', '50': 'esp', '4': 'ipip', 'all': 'all', '0': 'all' };
          const p = map[v] || v;
          if (['tcp', 'udp', 'icmp', 'all', 'gre', 'esp', 'ipip'].indexOf(p) < 0) throw { code: 'NF_PROTOCOLE', message: 'protocole inconnu : ' + v };
          r.matches.proto = { not: flagNeg(), value: p };
          if (p === 'tcp' || p === 'udp' || p === 'icmp') loaded.add(p);
          break;
        }
        case '-s': case '--source': case '--src': {
          const v = need();
          const a = parseAddrSpec(v);
          if (!a) throw { code: 'NF_ADRESSE', message: 'adresse source invalide : ' + v };
          r.matches.src = Object.assign({ not: flagNeg() }, a);
          break;
        }
        case '-d': case '--destination': case '--dst': {
          const v = need();
          const a = parseAddrSpec(v);
          if (!a) throw { code: 'NF_ADRESSE', message: 'adresse destination invalide : ' + v };
          r.matches.dst = Object.assign({ not: flagNeg() }, a);
          break;
        }
        case '-i': case '--in-interface': {
          const v = need();
          if (isBuiltin && (chain === 'OUTPUT' || chain === 'POSTROUTING')) throw { code: 'NF_INTERFACE', message: 'l\'option -i est interdite dans la chaîne ' + chain + ' (aucune interface d\'entrée)' };
          r.matches.in = { not: flagNeg(), name: v.replace(/\+$/, ''), wildcard: /\+$/.test(v), text: v };
          break;
        }
        case '-o': case '--out-interface': {
          const v = need();
          if (isBuiltin && (chain === 'INPUT' || chain === 'PREROUTING')) throw { code: 'NF_INTERFACE', message: 'l\'option -o est interdite dans la chaîne ' + chain + ' (pas encore d\'interface de sortie)' };
          r.matches.out = { not: flagNeg(), name: v.replace(/\+$/, ''), wildcard: /\+$/.test(v), text: v };
          break;
        }
        case '-m': case '--match': {
          const v = need().toLowerCase();
          if (['conntrack', 'state', 'multiport', 'comment', 'tcp', 'udp', 'icmp', 'policy', 'limit'].indexOf(v) < 0) {
            throw { code: 'NF_MODULE', message: 'module de correspondance non pris en charge : ' + v };
          }
          if ((v === 'tcp' || v === 'udp' || v === 'multiport') && !(r.matches.proto && (r.matches.proto.value === 'tcp' || r.matches.proto.value === 'udp'))) {
            throw { code: 'NF_SANS_PROTOCOLE', message: 'le module ' + v + ' exige -p tcp ou -p udp avant lui' };
          }
          if (v === 'icmp' && !(r.matches.proto && r.matches.proto.value === 'icmp')) {
            throw { code: 'NF_SANS_PROTOCOLE', message: 'le module icmp exige -p icmp avant lui' };
          }
          loaded.add(v);
          break;
        }
        case '--sport': case '--source-port': case '--dport': case '--destination-port': {
          if (!(loaded.has('tcp') || loaded.has('udp'))) throw { code: 'NF_SANS_PROTOCOLE', message: 'option inconnue « ' + t + ' » : elle exige -p tcp ou -p udp' };
          const v = need();
          const pr = parsePortSpec(v);
          if (!pr || pr.length !== 1) throw { code: 'NF_PORT', message: 'port invalide : ' + v };
          r.matches[(t === '--sport' || t === '--source-port') ? 'sport' : 'dport'] = { not: flagNeg(), ranges: pr, text: v };
          break;
        }
        case '--dports': case '--sports': case '--ports': case '--destination-ports': case '--source-ports': {
          if (!loaded.has('multiport')) throw { code: 'NF_SANS_PROTOCOLE', message: 'option inconnue « ' + t + ' » : elle exige -m multiport' };
          const v = need();
          const pr = parsePortSpec(v);
          if (!pr) throw { code: 'NF_PORT', message: 'liste de ports invalide : ' + v };
          const key = (t === '--dports' || t === '--destination-ports') ? 'dport' : (t === '--ports' ? 'anyport' : 'sport');
          r.matches[key] = { not: flagNeg(), ranges: pr, text: v };
          break;
        }
        case '--ctstate': case '--state': {
          if (!(loaded.has('conntrack') || loaded.has('state'))) throw { code: 'NF_SANS_MODULE', message: 'option inconnue « ' + t + ' » : elle exige -m conntrack (ou -m state)' };
          const v = need();
          const st = v.split(',').map(function (x) { return x.trim().toUpperCase(); });
          for (const s of st) {
            if (['NEW', 'ESTABLISHED', 'RELATED', 'INVALID', 'UNTRACKED', 'SNAT', 'DNAT'].indexOf(s) < 0) throw { code: 'NF_ETAT', message: 'état inconnu : ' + s };
          }
          r.matches.ctstate = { not: flagNeg(), states: st, text: v };
          break;
        }
        case '--icmp-type': {
          if (!loaded.has('icmp')) throw { code: 'NF_SANS_PROTOCOLE', message: 'option inconnue « --icmp-type » : elle exige -p icmp' };
          const v = need();
          let ty = null;
          if (ICMP_TYPES[v.toLowerCase()]) ty = ICMP_TYPES[v.toLowerCase()];
          else {
            const m = /^(\d+)(?:\/(\d+))?$/.exec(v);
            if (m) ty = [Number(m[1]), m[2] === undefined ? null : Number(m[2])];
          }
          if (!ty) throw { code: 'NF_ICMP', message: 'type ICMP inconnu : ' + v };
          r.matches.icmp = { not: flagNeg(), type: ty[0], code: ty[1], text: v };
          break;
        }
        case '--syn': {
          if (!loaded.has('tcp')) throw { code: 'NF_SANS_PROTOCOLE', message: 'option inconnue « --syn » : elle exige -p tcp' };
          r.matches.tcpflags = { not: flagNeg(), mask: ['SYN', 'RST', 'ACK', 'FIN'], comp: ['SYN'], text: '--syn' };
          break;
        }
        case '--tcp-flags': {
          if (!loaded.has('tcp')) throw { code: 'NF_SANS_PROTOCOLE', message: 'option inconnue « --tcp-flags » : elle exige -p tcp' };
          const m1 = parseFlagList(need());
          const m2 = parseFlagList(need());
          if (!m1 || !m2) throw { code: 'NF_DRAPEAUX', message: 'drapeaux TCP invalides' };
          r.matches.tcpflags = { not: flagNeg(), mask: m1, comp: m2, text: '--tcp-flags ' + m1.join(',') + ' ' + (m2.length ? m2.join(',') : 'NONE') };
          break;
        }
        case '--comment': {
          if (!loaded.has('comment')) throw { code: 'NF_SANS_MODULE', message: 'option inconnue « --comment » : elle exige -m comment' };
          r.comment = need();
          break;
        }
        case '--dir': {
          if (!loaded.has('policy')) throw { code: 'NF_SANS_MODULE', message: 'option « --dir » : elle exige -m policy' };
          const v = need();
          if (v !== 'in' && v !== 'out') throw { code: 'NF_POLICY', message: '--dir attend in ou out' };
          r.matches.policyDir = v;
          break;
        }
        case '--pol': {
          if (!loaded.has('policy')) throw { code: 'NF_SANS_MODULE', message: 'option « --pol » : elle exige -m policy' };
          const v = need();
          if (v !== 'ipsec' && v !== 'none') throw { code: 'NF_POLICY', message: '--pol attend ipsec ou none' };
          r.matches.policy = { not: flagNeg(), value: v };
          break;
        }
        case '--limit': case '--limit-burst': {
          need();
          r.note = 'limit non simulé : la règle correspond toujours';
          break;
        }
        case '-j': case '--jump': case '-g': case '--goto': {
          const v = need();
          r.target = { name: v, goto: (t === '-g' || t === '--goto') };
          break;
        }
        case '--reject-with': {
          const v = need();
          const k = v === 'tcp-rst' ? 'tcp-reset' : v;
          if (!REJECT_WITH[k]) throw { code: 'NF_REJECT', message: 'type de rejet inconnu : ' + v };
          r.rejectWith = k;
          break;
        }
        case '--to-source': case '--to-destination': case '--to': {
          const v = need();
          const m = /^(\d+\.\d+\.\d+\.\d+)(?:-(\d+\.\d+\.\d+\.\d+))?(?::(\d+)(?:-(\d+))?)?$/.exec(v);
          if (!m || !ip.isIPv4(m[1]) || (m[2] && !ip.isIPv4(m[2]))) throw { code: 'NF_NAT', message: 'adresse de traduction invalide : ' + v };
          /* libxt_DNAT et libxt_SNAT : un port vaut de 1 à 65535 (« Port `99999' not valid »). */
          for (const pv of [m[3], m[4]]) if (pv !== undefined && (Number(pv) < 1 || Number(pv) > 65535)) throw { code: 'NF_PORT', message: 'Port `' + pv + '\' not valid' };
          if (m[4] !== undefined && Number(m[4]) < Number(m[3])) throw { code: 'NF_PORT', message: 'Port range `' + m[3] + '-' + m[4] + '\' not valid' };
          r.natTo = { ip: m[1], ipEnd: m[2] || null, port: m[3] ? Number(m[3]) : null, portEnd: m[4] ? Number(m[4]) : null, text: v };
          break;
        }
        case '--to-ports': case '--to-port': {
          const v = need();
          const m = /^(\d+)(?:-(\d+))?$/.exec(v);
          if (!m) throw { code: 'NF_PORT', message: 'port de redirection invalide : ' + v };
          for (const pv of [m[1], m[2]]) if (pv !== undefined && (Number(pv) < 1 || Number(pv) > 65535)) throw { code: 'NF_PORT', message: 'Port `' + pv + '\' not valid' };
          r.toPorts = Number(m[1]);
          break;
        }
        case '--log-prefix': r.logPrefix = need(); break;
        case '--log-level': need(); break;
        case '--set-mss': {
          const v = need();
          if (!/^\d+$/.test(v)) throw { code: 'NF_MSS', message: 'MSS invalide : ' + v };
          r.setMss = Number(v);
          break;
        }
        case '--clamp-mss-to-pmtu': r.clampMss = true; break;
        case '--notrack': r.notrack = true; break;
        case '--random': case '--persistent': case '--random-fully': r.note = 'option ' + t + ' sans effet dans le simulateur'; break;
        default:
          throw { code: 'NF_OPTION_INCONNUE', message: 'option inconnue : ' + t };
      }
    }
  } catch (e) {
    if (e && e.code) return { error: e };
    throw e;
  }
  return { rule: r };
}

function newRuleset() {
  const tables = {};
  for (const t of Object.keys(NF_TABLES)) {
    tables[t] = { chains: {} };
    for (const c of NF_TABLES[t]) tables[t].chains[c] = { builtin: true, policy: 'ACCEPT', rules: [] };
  }
  return { tables: tables, errors: [] };
}

/* Analyse un jeu de règles. Formes acceptées :
 *  - texte iptables-save (*filter, :INPUT DROP [0:0], -A ..., COMMIT) ;
 *  - lignes de commandes (« iptables -t nat -A POSTROUTING ... », « -P FORWARD DROP ») ;
 *  - objet {filter: {INPUT: {policy: 'DROP', rules: ['-p tcp --dport 22 -j ACCEPT']}}}. */
netfilter.parse = function (input) {
  const rs = newRuleset();
  if (input === undefined || input === null) return rs;
  let lines = [];
  if (typeof input === 'string') {
    lines = input.split(/\r?\n/).map(function (l, k) { return { text: l, ligne: k + 1 }; });
  } else if (Array.isArray(input)) {
    lines = input.map(function (l, k) { return { text: String(l), ligne: k + 1 }; });
  } else if (isObj(input)) {
    let k = 0;
    for (const t of Object.keys(input)) {
      for (const c of Object.keys(input[t] || {})) {
        const spec = input[t][c];
        if (spec && spec.policy) lines.push({ text: '-t ' + t + ' -P ' + c + ' ' + spec.policy, ligne: ++k, table: t, chaine: c });
        for (const r of asArray(spec && spec.rules)) {
          if (!(NF_TABLES[t] && NF_TABLES[t].indexOf(c) >= 0)) lines.push({ text: '-t ' + t + ' -N ' + c, ligne: k, synth: true });
          lines.push({ text: '-t ' + t + ' -A ' + c + ' ' + r, ligne: ++k, table: t, chaine: c });
        }
      }
    }
  }
  let table = 'filter';
  let inSave = false;
  const pendingJumps = [];
  for (const L of lines) {
    let s = L.text.replace(/#.*$/, '').trim();
    if (!s) continue;
    if (s[0] === '*') {
      table = s.slice(1).trim();
      inSave = true;
      if (!NF_TABLES[table]) { rs.errors.push({ ligne: L.ligne, code: 'NF_TABLE', message: 'table inconnue : ' + table }); table = 'filter'; }
      continue;
    }
    if (s === 'COMMIT') { inSave = false; continue; }
    if (s[0] === ':') {
      const m = /^:(\S+)\s+(\S+)/.exec(s);
      if (!m) { rs.errors.push({ ligne: L.ligne, code: 'NF_SYNTAXE', message: 'déclaration de chaîne mal formée' }); continue; }
      const chains = rs.tables[table].chains;
      if (m[2] === '-') {
        if (!chains[m[1]]) chains[m[1]] = { builtin: false, policy: null, rules: [] };
      } else {
        if (!chains[m[1]] || !chains[m[1]].builtin) { rs.errors.push({ ligne: L.ligne, code: 'NF_CHAINE', message: 'politique pour une chaîne non prédéfinie : ' + m[1] }); continue; }
        if (m[2] !== 'ACCEPT' && m[2] !== 'DROP') { rs.errors.push({ ligne: L.ligne, code: 'NF_POLITIQUE', message: 'une politique vaut ACCEPT ou DROP' }); continue; }
        chains[m[1]].policy = m[2];
      }
      continue;
    }
    let tok = tokenize(s);
    if (tok[0] === 'iptables' || tok[0] === 'sudo') tok = tok.slice(tok[0] === 'sudo' ? 2 : 1);
    let tbl = inSave ? table : 'filter';
    if (tok[0] === '-t' || tok[0] === '--table') {
      tbl = tok[1];
      tok = tok.slice(2);
      if (!NF_TABLES[tbl]) { rs.errors.push({ ligne: L.ligne, code: 'NF_TABLE', message: 'table inconnue : ' + tbl }); continue; }
    }
    const cmd = tok[0];
    const chains = rs.tables[tbl].chains;
    if (cmd === '-N' || cmd === '--new-chain') {
      if (!chains[tok[1]]) chains[tok[1]] = { builtin: false, policy: null, rules: [] };
      continue;
    }
    if (cmd === '-P' || cmd === '--policy') {
      const c = chains[tok[1]];
      if (!c || !c.builtin) { rs.errors.push({ ligne: L.ligne, code: 'NF_CHAINE', message: 'politique pour une chaîne non prédéfinie : ' + tok[1] }); continue; }
      if (tok[2] !== 'ACCEPT' && tok[2] !== 'DROP') { rs.errors.push({ ligne: L.ligne, code: 'NF_POLITIQUE', message: 'une politique vaut ACCEPT ou DROP' }); continue; }
      if (tbl === 'nat' && tok[2] === 'DROP') { rs.errors.push({ ligne: L.ligne, code: 'NF_POLITIQUE', message: 'la table nat ne filtre pas : sa politique reste ACCEPT' }); continue; }
      c.policy = tok[2];
      continue;
    }
    if (cmd === '-F' || cmd === '--flush') {
      if (tok[1]) { if (chains[tok[1]]) chains[tok[1]].rules = []; } else { for (const c of Object.keys(chains)) chains[c].rules = []; }
      continue;
    }
    if (cmd !== '-A' && cmd !== '--append' && cmd !== '-I' && cmd !== '--insert') {
      rs.errors.push({ ligne: L.ligne, code: 'NF_COMMANDE', message: 'commande non prise en charge : ' + (cmd || '(vide)') });
      continue;
    }
    const chainName = tok[1];
    if (!chainName) { rs.errors.push({ ligne: L.ligne, code: 'NF_CHAINE', message: 'nom de chaîne manquant' }); continue; }
    if (!chains[chainName]) {
      rs.errors.push({ ligne: L.ligne, code: 'NF_CHAINE', message: 'la chaîne ' + chainName + ' n\'existe pas dans la table ' + tbl });
      continue;
    }
    let rest = tok.slice(2);
    let pos = null;
    if ((cmd === '-I' || cmd === '--insert') && /^\d+$/.test(rest[0] || '')) {
      pos = Number(rest[0]);
      rest = rest.slice(1);
    }
    const parsed = parseRuleSpec(rest, tbl, chainName, chains[chainName].builtin);
    if (parsed.error) {
      rs.errors.push({ ligne: L.ligne, code: parsed.error.code, message: parsed.error.message, table: tbl, chaine: chainName });
      continue;
    }
    const rule = parsed.rule;
    rule.spec = rest.map(function (x) { return /\s/.test(x) || x === '' ? '"' + x + '"' : x; }).join(' ');
    rule.ligne = L.ligne;
    rule.table = tbl;
    rule.chain = chainName;
    if (rule.target) {
      const tn = rule.target.name;
      const tr = TARGET_RULES[tn];
      if (tr) {
        if (tr.tables && tr.tables.indexOf(tbl) < 0) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_CIBLE_TABLE', message: 'la cible ' + tn + ' est interdite dans la table ' + tbl + (tn === 'DROP' && tbl === 'nat' ? ' (la table nat ne filtre pas)' : ''), table: tbl, chaine: chainName });
          continue;
        }
        if (tr.chains && chains[chainName].builtin && tr.chains.indexOf(chainName) < 0) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_CIBLE_CHAINE', message: 'la cible ' + tn + ' n\'est valide que dans ' + tr.chains.join(', '), table: tbl, chaine: chainName });
          continue;
        }
        if ((tn === 'SNAT' || tn === 'DNAT') && !rule.natTo) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_NAT', message: 'la cible ' + tn + ' exige ' + (tn === 'SNAT' ? '--to-source' : '--to-destination'), table: tbl, chaine: chainName });
          continue;
        }
        /* reject_tg_check (net/ipv4/netfilter/ipt_REJECT.c) : « TCP_RESET invalid for
         * non-tcp » ; iptables 1.8.10 rend alors « RULE_APPEND failed (Invalid argument) ». */
        if (tn === 'REJECT' && rule.rejectWith === 'tcp-reset' && !(rule.matches.proto && rule.matches.proto.value === 'tcp' && !rule.matches.proto.not)) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_REJECT', message: 'RULE_APPEND failed (Invalid argument): rule in chain ' + chainName + ' (REJECT --reject-with tcp-reset exige -p tcp : le noyau refuse « TCP_RESET invalid for non-tcp »)', table: tbl, chaine: chainName });
          continue;
        }
        if (tn === 'TCPMSS' && !(rule.setMss || rule.clampMss)) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_MSS', message: 'TCPMSS exige --set-mss ou --clamp-mss-to-pmtu', table: tbl, chaine: chainName });
          continue;
        }
        if (tn === 'TCPMSS' && !(rule.matches.tcpflags && rule.matches.tcpflags.mask.indexOf('SYN') >= 0 && rule.matches.tcpflags.comp.indexOf('SYN') >= 0)) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_MSS', message: 'TCPMSS ne s\'applique qu\'aux SYN : ajoute -p tcp --tcp-flags SYN,RST SYN', table: tbl, chaine: chainName });
          continue;
        }
        /* tcpmss_tg4_check (net/netfilter/xt_TCPMSS.c) : « path-MTU clamping only supported
         * in FORWARD, OUTPUT and POSTROUTING hooks » ; iptables-nft 1.8.10 rend
         * « RULE_APPEND failed (Invalid argument) ». --set-mss n'a pas cette limite. */
        if (tn === 'TCPMSS' && rule.clampMss && chains[chainName].builtin && ['FORWARD', 'OUTPUT', 'POSTROUTING'].indexOf(chainName) < 0) {
          rs.errors.push({ ligne: L.ligne, code: 'NF_MSS', message: 'RULE_APPEND failed (Invalid argument): rule in chain ' + chainName + ' (--clamp-mss-to-pmtu n\'est permis que dans FORWARD, OUTPUT et POSTROUTING)', table: tbl, chaine: chainName });
          continue;
        }
      } else {
        pendingJumps.push({ rule: rule, table: tbl, ligne: L.ligne });
      }
    }
    const list = chains[chainName].rules;
    if (pos !== null) list.splice(Math.max(0, Math.min(list.length, pos - 1)), 0, rule);
    else list.push(rule);
  }
  for (const pj of pendingJumps) {
    if (!rs.tables[pj.table].chains[pj.rule.target.name] || rs.tables[pj.table].chains[pj.rule.target.name].builtin) {
      rs.errors.push({ ligne: pj.ligne, code: 'NF_CIBLE_INCONNUE', message: 'cible ou chaîne inconnue : ' + pj.rule.target.name, table: pj.table, chaine: pj.rule.chain });
      const list = rs.tables[pj.table].chains[pj.rule.chain].rules;
      list.splice(list.indexOf(pj.rule), 1);
    }
  }
  return rs;
};

/* Réécrit un jeu de règles au format iptables-save (accepté par iptables-restore). */
netfilter.toIptablesSave = function (rs) {
  const out = [];
  for (const t of ['raw', 'mangle', 'nat', 'filter']) {
    const chains = rs.tables[t].chains;
    const names = Object.keys(chains);
    const used = names.some(function (c) { return chains[c].rules.length || (chains[c].builtin && chains[c].policy !== 'ACCEPT') || !chains[c].builtin; });
    if (!used) continue;
    out.push('*' + t);
    for (const c of names) out.push(':' + c + ' ' + (chains[c].builtin ? chains[c].policy : '-') + ' [0:0]');
    for (const c of names) for (const r of chains[c].rules) out.push('-A ' + c + ' ' + r.spec);
    out.push('COMMIT');
  }
  return out.join('\n') + (out.length ? '\n' : '');
};

netfilter.ruleText = function (r) {
  return '-A ' + r.chain + ' ' + r.spec;
};

/* ======================================================================
 * 6. Réseau compilé : interfaces, adresses, routes (règles du noyau)
 * ====================================================================== */

const PROTO_NUM = { icmp: 1, tcp: 6, udp: 17, gre: 47, esp: 50, ipip: 4 };
const ERRNO_MSG = {
  ENETUNREACH: 'Network is unreachable', EHOSTUNREACH: 'No route to host', EACCES: 'Permission denied',
  EINVAL: 'Invalid argument', EPERM: 'Operation not permitted', EMSGSIZE: 'Message too long',
  ECONNREFUSED: 'Connection refused', ETIMEDOUT: 'Connection timed out', ENOKEY: 'Required key not available',
  EDESTADDRREQ: 'Destination address required', EAGAIN: 'Resource temporarily unavailable',
  ENOPROTOOPT: 'Protocol not available', ENOBUFS: 'No buffer space available',
  ENONET: 'Machine is not on the network', EHOSTDOWN: 'Host is down', EOPNOTSUPP: 'Operation not supported',
  EXDEV: 'Invalid cross-device link', ENODEV: 'No such device',
  EADDRNOTAVAIL: 'Cannot assign requested address', EADDRINUSE: 'Address already in use',
};
/* Erreurs d'émission locales qu'un connect() TCP ignore (tcp_connect ne garde que
 * ECONNREFUSED) : le SYN sera réémis, seul un ICMP reçu ou le délai concluent. */
const TX_ERRNOS = ['EPERM', 'ENOKEY', 'EDESTADDRREQ', 'ENOBUFS', 'EAGAIN'];
/* Conversion d'une erreur ICMP « destination unreachable » en errno côté socket
 * (table icmp_err_convert du noyau, net/ipv4/icmp.c). */
const ICMP_UNREACH_ERRNO = {
  0: 'ENETUNREACH', 1: 'EHOSTUNREACH', 2: 'ENOPROTOOPT', 3: 'ECONNREFUSED', 4: 'EMSGSIZE',
  5: 'EOPNOTSUPP', 6: 'ENETUNREACH', 7: 'EHOSTDOWN', 8: 'ENONET', 9: 'ENETUNREACH', 10: 'EHOSTUNREACH',
  11: 'ENETUNREACH', 12: 'EHOSTUNREACH', 13: 'EHOSTUNREACH', 14: 'EHOSTUNREACH', 15: 'EHOSTUNREACH',
};
/* Libellés imprimés par ping (iputils, fonction pr_icmph). */
function icmpLabel(type, code, mtu) {
  if (type === 0) return 'Echo Reply';
  if (type === 8) return 'Echo Request';
  if (type === 11) return code === 0 ? 'Time to live exceeded' : 'Frag reassembly time exceeded';
  if (type === 3) {
    const m = {
      0: 'Destination Net Unreachable', 1: 'Destination Host Unreachable', 2: 'Destination Protocol Unreachable',
      3: 'Destination Port Unreachable', 5: 'Source Route Failed', 9: 'Destination Net Prohibited',
      10: 'Destination Host Prohibited', 13: 'Packet filtered',
    };
    if (code === 4) return 'Frag needed and DF set (mtu = ' + mtu + ')';
    return m[code] || ('Dest Unreachable, Bad Code: ' + code);
  }
  return 'ICMP type ' + type + ' code ' + code;
}
/* Annotations de traceroute (traceroute 2.x) pour une erreur « unreachable ». */
function tracerouteAnnot(type, code, mtu) {
  if (type !== 3) return null;
  if (code === 0 || code === 6 || code === 8 || code === 11) return '!N';
  if (code === 1 || code === 7 || code === 12) return '!H';
  if (code === 9 || code === 10 || code === 13) return '!X';
  if (code === 2) return '!P';
  if (code === 4) return '!F-' + mtu;
  if (code === 5) return '!S';
  if (code === 3) return '';
  if (code === 14) return '!V';
  if (code === 15) return '!C';
  return '!<' + code + '>';
}
NetSim.icmpLabel = icmpLabel;

function isIcmpError(type) {
  return type === 3 || type === 4 || type === 5 || type === 11 || type === 12;
}

/* Adresse d'écoute « toutes les adresses » : 0.0.0.0, « * », ou :: (avec
 * net.ipv6.bindv6only = 0, valeur par défaut, une socket liée à :: reçoit aussi l'IPv4
 * sous forme d'adresses mappées ::ffff:a.b.c.d ; ipv6(7), IPV6_V6ONLY). */
function bindAny(b) {
  return b === '0.0.0.0' || b === '*' || b === '::';
}

function normalizeServices(n) {
  const out = [];
  asArray(n.services).forEach(function (s0, index) {
    const s = Object.assign({}, s0);
    s.index = index;
    s.type = s.type || 'generic';
    if (s.type === 'lb') { s.type = 'proxy'; s.mode = s.mode || 'l4'; }
    if (s.type === 'http' || s.type === 'https' || s.type === 'proxy') s.proto = 'tcp';
    if (s.type === 'proxy') s.mode = s.mode || 'l7';
    if (s.type === 'https') { s.type = 'http'; s.tls = s.tls || {}; }
    if (s.type === 'dns') s.proto = s.proto || 'udp';
    s.proto = (s.proto || 'tcp').toLowerCase();
    if (s.port === undefined) s.port = s.type === 'dns' ? 53 : ((s.type === 'http' || s.type === 'proxy') ? (s.tls ? 443 : 80) : null);
    s.port = Number(s.port);
    s.bind = String(s.bind === undefined || s.bind === null || s.bind === '' ? '0.0.0.0' : s.bind).trim().replace(/^\[(.*)\]$/, '$1');
    s.label = s.name || s.label || (s.type + ' ' + s.proto + '/' + s.port);
    out.push(s);
    /* Un serveur DNS écoute aussi en TCP sur son port. */
    if (s.type === 'dns' && s.proto === 'udp') out.push(Object.assign({}, s, { proto: 'tcp', _twin: true }));
  });
  return out;
}

/* bind() d'un service sur une adresse précise : elle doit être une adresse de la machine
 * (sinon EADDRNOTAVAIL, bind(2) et ip(7), sauf ip_nonlocal_bind = 1) et se lire comme une
 * adresse (sinon le programme ne démarre pas). Un service dont le bind échoue n'écoute
 * pas. Une adresse IPv6 précise est acceptée mais ne reçoit jamais d'IPv4. */
function checkBinds(N) {
  for (const s of N.services) {
    const b = s.bind;
    if (bindAny(b)) continue;
    if (ip.parse4(b).ok) {
      if (!isLocal(N, b)) { s.failed = 'EADDRNOTAVAIL'; s.failMsg = b + ' n\'est pas une adresse de ' + N.id + ' : bind() échoue (EADDRNOTAVAIL), le service ne démarre pas'; }
      continue;
    }
    if (ip.parse6(b).ok) continue;
    s.failed = 'EINVAL';
    s.failMsg = '« ' + b + ' » n\'est pas une adresse d\'écoute (une adresse seule, sans préfixe) : le service ne démarre pas';
  }
}

function compileTopology(input) {
  const norm = topology.normalize(input);
  const t = norm.topology;
  const net = { topo: t, normErrors: norm.errors, nodes: new Map(), links: new Map(), configErrors: [] };
  for (const n of t.nodes) {
    if (n.type === 'switch') {
      const sw = { id: n.id, type: 'switch', l3: false, cfg: n, label: n.label, ports: new Map(), ageing: n.ageing };
      for (const p of n.ports) {
        sw.ports.set(p.name, {
          name: p.name, mode: p.mode, vlan: p.vlan, vlans: (p.vlans === 'all' || p.vlans === undefined) ? null : new Set(p.vlans),
          native: p.native === undefined ? null : p.native, mtu: p.mtu, link: null,
        });
      }
      net.nodes.set(n.id, sw);
      continue;
    }
    const N = {
      id: n.id, type: n.type, l3: true, cfg: n, label: n.label, ifaces: new Map(), routes: [], routeErrors: [],
      ipForward: n.ipForward, rpFilter: n.rpFilter, services: normalizeServices(n), nf: null, dns: n.dns,
      trust: n.trust, ipsec: n.ipsec ? compileIpsec(n.ipsec) : null,
    };
    for (const i of n.interfaces) {
      const I = { name: i.name, kind: i.kind, mac: i.mac || null, mtu: i.mtu, up: i.up, addrs: [], link: null, cfg: i, node: N.id };
      i.addresses.forEach(function (a, k) {
        const c = ip.parseCidr(String(a), { requirePrefix: true });
        if (!c.ok) {
          net.configErrors.push({
            code: c.code === 'MASQUE_NON_CONTIGU' ? 'CONFIG_MASQUE_INVALIDE' : 'CONFIG_ADRESSE_INVALIDE',
            noeud: N.id, interface: I.name, champ: 'interfaces.' + I.name + '.addresses[' + k + ']', message: c.message,
          });
          return;
        }
        const primary = !I.addrs.some(function (x) { return x.netN === c.networkN && x.prefix === c.prefix; });
        I.addrs.push({ ip: c.ip, n: c.n, prefix: c.prefix, maskN: c.maskN, netN: c.networkN, bcastN: c.broadcastN, cidr: c.cidr, primary: primary });
      });
      if (I.kind === 'gre' || I.kind === 'ipip') {
        I.tunnel = { local: i.local || null, remote: i.remote || null, ttl: i.ttl === undefined ? 0 : Number(i.ttl) };
      }
      if (I.kind === 'wireguard') {
        I.wg = {
          key: i.privateKey || i.key || null,
          listenPort: i.listenPort === undefined ? null : Number(i.listenPort),
          peers: asArray(i.peers).map(function (p, k) {
            let ep = null;
            if (p.endpoint) {
              const m = /^(.+):(\d+)$/.exec(String(p.endpoint));
              ep = m ? { ip: m[1], port: Number(m[2]) } : null;
            }
            return {
              index: k, publicKey: p.publicKey, endpoint: ep, label: p.name || p.publicKey,
              allowedIPs: asArray(p.allowedIPs).map(function (a) { return ip.parseCidr(String(a)); }).filter(function (c) { return c.ok; }),
              keepalive: p.persistentKeepalive || 0,
            };
          }),
        };
        /* Le noyau ignore sans erreur un pair dont la clé publique est celle de
         * l'interface (wg_peer_create n'est pas appelé, drivers/net/wireguard/netlink.c). */
        I.wg.ignored = I.wg.peers.filter(function (p) { return p.publicKey === I.wg.key; });
        I.wg.peers = I.wg.peers.filter(function (p) { return p.publicKey !== I.wg.key; });
      }
      if (I.kind === 'vlan') {
        I.parent = i.parent;
        I.vlan = i.vlan;
      }
      N.ifaces.set(I.name, I);
    }
    if (n.firewall !== undefined && n.firewall !== null) N.nf = netfilter.parse(n.firewall);
    checkBinds(N);
    net.nodes.set(N.id, N);
  }
  for (const l of t.links) {
    if (l._invalid) continue;
    const a = parseEndpoint(l.a);
    const b = parseEndpoint(l.b);
    const A = net.nodes.get(a.node);
    const B = net.nodes.get(b.node);
    const ia = A.l3 ? A.ifaces.get(a.iface) : A.ports.get(a.iface);
    const ib = B.l3 ? B.ifaces.get(b.iface) : B.ports.get(b.iface);
    ia.link = { id: l.id, peer: { node: b.node, iface: b.iface } };
    ib.link = { id: l.id, peer: { node: a.node, iface: a.iface } };
    net.links.set(l.id, { id: l.id, a: a, b: b });
  }
  for (const N of net.nodes.values()) if (N.l3) buildRoutes(N);
  return net;
}

function compileIpsec(cfg) {
  const pols = asArray(cfg.policies).map(function (p, k) {
    return {
      index: k, dir: p.dir, src: ip.parseCidr(String(p.src || '0.0.0.0/0')), dst: ip.parseCidr(String(p.dst || '0.0.0.0/0')),
      proto: (p.proto || 'any').toLowerCase(), priority: p.priority === undefined ? 0 : Number(p.priority),
      action: p.action || 'allow', tmpl: p.tmpl ? Object.assign({ proto: 'esp', mode: 'tunnel' }, p.tmpl) : null,
    };
  });
  const states = asArray(cfg.states).map(function (s, k) {
    const aead = s.aead || s.algo || 'rfc4106(gcm(aes))';
    const cbc = /cbc/.test(aead);
    return {
      index: k, src: s.src, dst: s.dst, proto: (s.proto || 'esp').toLowerCase(), spi: String(s.spi).toLowerCase(), mode: s.mode || 'tunnel',
      aead: aead, ivLen: s.ivLen || (cbc ? 16 : 8), blockSize: s.blockSize || (cbc ? 16 : 4), icvLen: s.icvLen || 16,
    };
  });
  return { policies: pols, states: states };
}

function ifaceUsable(N, I) {
  if (!I || !I.up) return false;
  if (I.kind === 'vlan') {
    const P = N.ifaces.get(I.parent);
    return !!(P && P.up);
  }
  return true;
}

function localIfaceOf(N, n) {
  for (const I of N.ifaces.values()) {
    if (!ifaceUsable(N, I)) continue;
    for (const a of I.addrs) if (a.n === n) return I;
  }
  return null;
}

function isLoopbackNet(n) {
  return (n >>> 24) === 127;
}

function isLocal(N, addr) {
  const n = typeof addr === 'number' ? addr : ip.toInt(addr);
  if (n === null) return false;
  if (isLoopbackNet(n)) return true;
  return !!localIfaceOf(N, n);
}

/* Adresse de diffusion vue par ce nœud : diffusion limitée (255.255.255.255, « * »), ou
 * diffusion dirigée d'un sous-réseau relié. Comme fib_add_ifaddr (Linux 6.8 et 6.17,
 * mesuré : « ip route show table local »), seule l'adresse prefix | ~mask reçoit une
 * route broadcast ; l'adresse de réseau est une adresse unicast ordinaire. */
function broadcastIface(N, n) {
  if (n === 0xffffffff) return '*';
  for (const I of N.ifaces.values()) {
    if (!ifaceUsable(N, I) || I.kind === 'lo') continue;
    for (const a of I.addrs) {
      if (a.prefix >= 31) continue;
      if (n === a.bcastN) return I.name;
    }
  }
  return null;
}

function bestMatch(routes, n) {
  let best = null;
  for (const r of routes) {
    if (((n & r.maskN) >>> 0) !== r.netN) continue;
    if (!best || r.prefix > best.prefix || (r.prefix === best.prefix && (r.metric < best.metric || (r.metric === best.metric && r.order < best.order)))) best = r;
  }
  return best;
}

/* Construit la table principale comme le noyau : routes connectées (proto kernel) pour
 * chaque adresse primaire d'une interface active (pas de route pour un /32), puis
 * routes statiques dans l'ordre, refusées avec le message du noyau quand elles sont
 * invalides (vérifié sur Linux 6.8, voir verification/oracle-reseau.json). */
function buildRoutes(N) {
  const routes = [];
  let order = 0;
  for (const I of N.ifaces.values()) {
    if (!ifaceUsable(N, I) || I.kind === 'lo') continue;
    for (const a of I.addrs) {
      if (!a.primary || a.prefix === 32) continue;
      routes.push({
        to: a.cidr, netN: a.netN, maskN: a.maskN, prefix: a.prefix, dev: I.name, via: null, viaN: null,
        metric: 0, type: 'unicast', scope: 'link', proto: 'kernel', src: a.ip, order: order++, index: null, champ: null,
      });
    }
  }
  N.routeErrors = [];
  N.cfg.routes.forEach(function (r, k) {
    const champ = 'routes[' + k + ']';
    function fail(code, message, raison) {
      N.routeErrors.push({ index: k, champ: champ, code: code, message: message, route: r, raison: raison || null });
    }
    const c = ip.parseCidr(String(r.to), { strict: true });
    if (!c.ok) {
      if (c.code === 'BITS_HOTE') fail('CONFIG_PREFIXE_BITS_HOTE', 'Error: Invalid prefix for given prefix length.');
      else fail('CONFIG_ADRESSE_INVALIDE', 'destination invalide : ' + r.to);
      return;
    }
    const metric = Number(r.metric) || 0;
    if (routes.some(function (x) { return x.netN === c.networkN && x.prefix === c.prefix && x.metric === metric; })) {
      fail('ROUTE_REFUSEE', 'RTNETLINK answers: File exists', 'doublon');
      return;
    }
    const base = { to: c.cidr, netN: c.networkN, maskN: c.maskN, prefix: c.prefix, metric: metric, proto: 'static', order: order++, index: k, champ: champ };
    if (r.type && r.type !== 'unicast') {
      if (['unreachable', 'prohibit', 'blackhole'].indexOf(r.type) < 0) { fail('ROUTE_REFUSEE', 'type de route inconnu : ' + r.type, 'incomplete'); return; }
      routes.push(Object.assign(base, { type: r.type, dev: null, via: null, viaN: null, scope: 'global', src: null }));
      return;
    }
    let dev = null;
    if (r.dev) {
      dev = N.ifaces.get(r.dev);
      if (!dev) { fail('ROUTE_REFUSEE', 'Cannot find device "' + r.dev + '"', 'interface'); return; }
      if (!ifaceUsable(N, dev)) { fail('ROUTE_REFUSEE', 'Error: Nexthop device is not up.', 'interface'); return; }
    }
    let src = null;
    if (r.src) {
      const s = ip.toInt(String(r.src));
      if (s === null || !localIfaceOf(N, s)) { fail('ROUTE_REFUSEE', 'Error: Invalid prefsrc address.', 'prefsrc'); return; }
      src = ip.format4(s);
    }
    if (r.via) {
      const g = ip.toInt(String(r.via));
      if (g === null) { fail('CONFIG_ADRESSE_INVALIDE', 'passerelle invalide : ' + r.via); return; }
      /* Le noyau cherche la passerelle d'abord dans la table locale : une adresse de la
       * machine est acceptée (portée host) et la destination devient alors joignable
       * directement sur le lien (rt_uses_gateway = 0). Sinon il faut une route de portée
       * lien (connectée, ou « dev » sans passerelle) qui couvre la passerelle. */
      const lif = localIfaceOf(N, g);
      /* onlink : fib_check_nh_v4_gw exige que la passerelle soit unicast sur l'interface
       * (inet_addr_type_dev_table) ; une adresse locale ou de diffusion est refusée. */
      if (r.onlink && dev && (lif || broadcastIface(N, g))) { fail('ROUTE_REFUSEE', 'Error: Nexthop has invalid gateway.', lif ? 'passerelle-locale-onlink' : 'passerelle-diffusion'); return; }
      if (lif && (!dev || dev === lif)) {
        routes.push(Object.assign(base, { type: 'unicast', dev: lif.name, via: ip.format4(g), viaN: g, scope: 'global', gwLocal: true, src: src }));
        return;
      }
      /* La route vers la passerelle doit être RTN_UNICAST ou RTN_LOCAL : l'adresse de
       * diffusion d'un sous-réseau relié (RTN_BROADCAST dans la table local) est refusée,
       * l'adresse de réseau est acceptée (mesuré sur Linux 6.8). */
      if (broadcastIface(N, g)) { fail('ROUTE_REFUSEE', 'Error: Nexthop has invalid gateway.', 'passerelle-diffusion'); return; }
      const linkRoute = bestMatch(routes.filter(function (x) { return x.scope === 'link' && x.type === 'unicast' && (!dev || x.dev === dev.name); }), g);
      if (linkRoute) {
        routes.push(Object.assign(base, { type: 'unicast', dev: linkRoute.dev, via: ip.format4(g), viaN: g, scope: 'global', src: src, onlink: !!(r.onlink && dev) }));
        return;
      }
      if (r.onlink && dev) {
        routes.push(Object.assign(base, { type: 'unicast', dev: dev.name, via: ip.format4(g), viaN: g, scope: 'global', onlink: true, src: src }));
        return;
      }
      fail('PASSERELLE_HORS_SOUS_RESEAU', 'Error: Nexthop has invalid gateway.');
      return;
    }
    if (!dev) { fail('ROUTE_REFUSEE', 'une route sans passerelle doit nommer son interface (dev)', 'incomplete'); return; }
    routes.push(Object.assign(base, { type: 'unicast', dev: dev.name, via: null, viaN: null, scope: 'link', src: src }));
  });
  N.routes = routes;
}

/* Sélection de l'adresse source (inet_select_addr) : l'adresse primaire de
 * l'interface de sortie dans le sous-réseau du prochain saut, sinon sa première
 * adresse primaire, sinon la première adresse globale d'une autre interface. */
function selectSrc(N, devName, nhN) {
  const I = N.ifaces.get(devName);
  if (I) {
    let first = null;
    for (const a of I.addrs) {
      if (!a.primary || isLoopbackNet(a.n)) continue;
      if (first === null) first = a;
      if (nhN !== null && nhN !== undefined && ((nhN & a.maskN) >>> 0) === a.netN) return a.ip;
    }
    if (first) return first.ip;
  }
  for (const J of N.ifaces.values()) {
    if (!ifaceUsable(N, J)) continue;
    for (const a of J.addrs) if (a.primary && !isLoopbackNet(a.n)) return a.ip;
  }
  return null;
}

/* Décision de routage pour une destination (table principale). */
function fibLookup(N, dstN) {
  const usable = N.routes.filter(function (r) {
    return !r.dev || ifaceUsable(N, N.ifaces.get(r.dev));
  });
  return bestMatch(usable, dstN);
}

/* Équivalent de « ip route get » côté émission. */
function routeOutput(N, dst, opts) {
  opts = opts || {};
  const dstN = typeof dst === 'number' ? dst : ip.toInt(dst);
  if (dstN === null) return { error: 'EINVAL' };
  if (isLoopbackNet(dstN) || localIfaceOf(N, dstN)) {
    return { type: 'local', dev: 'lo', src: isLoopbackNet(dstN) ? (opts.src || '127.0.0.1') : (opts.src || ip.format4(dstN)), gateway: null, nhN: dstN };
  }
  const bif = broadcastIface(N, dstN);
  if (bif && bif !== '*') {
    return { type: 'broadcast', dev: bif, src: opts.src || selectSrc(N, bif, dstN), gateway: null, nhN: dstN };
  }
  const r = fibLookup(N, dstN);
  if (!r) return { error: 'ENETUNREACH' };
  if (r.type === 'unreachable') return { error: 'EHOSTUNREACH', route: r };
  if (r.type === 'prohibit') return { error: 'EACCES', route: r };
  if (r.type === 'blackhole') return { error: 'EINVAL', route: r };
  /* Diffusion limitée : la route trouvée (souvent la route par défaut) ne donne que
   * l'interface ; __mkroute_output en fait une route broadcast, sans passerelle. Sans
   * route du tout, le noyau répond ENETUNREACH (mesuré sur Linux 6.8). */
  if (bif === '*') return { type: 'broadcast', route: r, dev: r.dev, src: opts.src || r.src || selectSrc(N, r.dev, null), gateway: null, nhN: dstN };
  const usesGw = !!(r.via && !r.gwLocal);
  const nhN = usesGw ? r.viaN : dstN;
  const src = opts.src || r.src || selectSrc(N, r.dev, nhN);
  return { type: 'unicast', route: r, dev: r.dev, gateway: usesGw ? r.via : null, nhN: nhN, src: src };
}

/* Une route écrite comme « ip route show » (iproute2 6.1, mesuré sur Linux 6.8) : route
 * d'hôte sans « /32 », « scope link » pour une route de lien, « src » puis « metric »,
 * « onlink » en dernier. */
function routeDesc(r) {
  if (!r) return null;
  const dest = r.to === '0.0.0.0/0' ? 'default' : (r.prefix === 32 ? r.to.replace(/\/32$/, '') : r.to);
  const parts = [r.type && r.type !== 'unicast' ? r.type + ' ' + dest : dest];
  if (r.via) parts.push('via ' + r.via);
  if (r.dev) parts.push('dev ' + r.dev);
  if (r.proto === 'kernel') parts.push('proto kernel scope link src ' + r.src);
  else {
    if (r.scope === 'link' && r.type === 'unicast') parts.push('scope link');
    if (r.src) parts.push('src ' + r.src);
  }
  if (r.metric) parts.push('metric ' + r.metric);
  if (r.onlink) parts.push('onlink');
  return parts.join(' ');
}

/* Ordre d'affichage du noyau (fib_table_dump) : par adresse de réseau croissante, puis
 * préfixe le plus long d'abord, puis métrique croissante. */
function kernelRouteOrder(a, b) {
  return (a.netN - b.netN) || (b.prefix - a.prefix) || (a.metric - b.metric) || (a.order - b.order);
}

/* ======================================================================
 * 7. Simulation : couches 2 à 4, netfilter, conntrack, NAT, tunnels
 * ====================================================================== */

const TCP_SYN_LEN = 60;      /* 20 IP + 40 TCP (MSS, SACK_PERM, TS, NOP, WS) */
const TCP_ACK_LEN = 52;      /* 20 IP + 32 TCP (horodatage) */
const TCP_RST_LEN = 40;
const ARP_TIMEOUT_MS = 3000; /* mcast_solicit = 3 requêtes à 1 s d'intervalle */
const WG_REKEY_TIMEOUT_MS = 5000;
const PMTU_EXPIRES = 600;    /* net.ipv4.route.mtu_expires */
const MIN_PMTU = 552;        /* net.ipv4.route.min_pmtu */
const EPHEMERAL_LO = 32768;  /* net.ipv4.ip_local_port_range */
const EPHEMERAL_HI = 60999;
const CT_TIMEOUTS = { tcp_syn: 120, tcp_est: 432000, tcp_fin: 120, tcp_close_wait: 60, tcp_last_ack: 30, tcp_time_wait: 120, tcp_close: 10, udp: 30, udp_stream: 120, icmp: 30, generic: 600 };
const UDP_STREAM_DELAY = 2;  /* nf_conntrack_udp_packet : délai long et ASSURED après 2 s d'activité */

class Run {
  constructor(net, opts) {
    this.net = net;
    this.opts = opts || {};
    this.events = [];
    this.queue = [];
    this.clock = 0;
    this.steps = 0;
    this.limit = this.opts.limit || 60000;
    this.sockets = [];
    this.pendingArp = new Map();
    this.pendingWg = new Map();
    this.inbox = [];
    this.accepted = [];
    this.aborted = null;
    this.uid = 0;
    this.diags = [];
    this.timers = [];
  }

  ev(e) {
    e.seq = this.events.length + 1;
    e.t = this.clock;
    if (e.diag) {
      e.diag.etape = e.seq;
      this.diags.push(e.diag);
    }
    this.events.push(e);
    return e;
  }

  push(fn) {
    this.queue.push(fn);
  }

  drain() {
    for (;;) {
      while (this.queue.length) {
        if (++this.steps > this.limit) {
          if (!this.aborted) {
            this.aborted = true;
            this.ev({ noeud: null, type: 'arret', couche: null, texte: 'Simulation arrêtée : trop d\'événements.', diag: diag.make('SIM_LIMITE', {}) });
          }
          this.queue.length = 0;
          return;
        }
        const job = this.queue.shift();
        job();
      }
      if (!this.quiet()) return;
    }
  }

  /* Programme une action après un délai (ms d'horloge simulée). */
  setTimer(ms, fn) {
    const t = { at: this.clock + ms, fn: fn, cancelled: false };
    this.timers.push(t);
    return t;
  }

  /* Quand plus rien ne circule, l'horloge saute à la prochaine échéance : échec d'une
   * résolution ARP (3 s), poignée de main WireGuard sans réponse (5 s), minuteries
   * (délais DNS, sondes de santé). Renvoie vrai s'il faut continuer. */
  quiet() {
    const cands = [];
    for (const p of this.pendingArp.values()) cands.push({ at: p.at, kind: 'arp', p: p });
    for (const p of this.pendingWg.values()) cands.push({ at: p.at, kind: 'wg', p: p });
    for (const t of this.timers) if (!t.cancelled) cands.push({ at: t.at, kind: 'timer', t: t });
    if (!cands.length) return false;
    cands.sort(function (a, b) { return a.at - b.at; });
    const at = cands[0].at;
    this.clock = Math.max(this.clock, at);
    for (const c of cands) {
      if (c.at > at) break;
      if (c.kind === 'arp') {
        this.pendingArp.delete(c.p.key);
        arpFailure(this, c.p);
      } else if (c.kind === 'wg') {
        this.pendingWg.delete(c.p.key);
        wgHandshakeTimeout(this, c.p);
      } else {
        c.t.cancelled = true;
        this.timers.splice(this.timers.indexOf(c.t), 1);
        c.t.fn();
      }
    }
    return true;
  }
}

function newUid(run) {
  return ++run.uid;
}

function nodeOf(run, id) {
  return run.net.c.nodes.get(id);
}

function nowS(run) {
  return run.net.now + run.clock / 1000;
}

/* ---------- Paquets et instantanés ---------- */

function mkPkt(o) {
  const p = Object.assign({ ttl: 64, df: false, id: 0, len: 20 }, o);
  p.meta = Object.assign({ sens: 'aller' }, o.meta || {});
  return p;
}

function cpPkt(p) {
  const meta = p.meta;
  const inner = p.inner;
  const q = JSON.parse(JSON.stringify(Object.assign({}, p, { meta: undefined, inner: undefined })));
  q.meta = Object.assign({}, meta);
  delete q.meta.ct;
  if (inner) q.inner = cpPkt(inner);
  return q;
}

function nextIpId(run, N) {
  const st = run.net.state;
  st.ipid[N.id] = ((st.ipid[N.id] || (fnv1a(N.id) & 0x7fff)) + 1) & 0xffff;
  return st.ipid[N.id];
}

function ephemeralPort(run, N) {
  const st = run.net.state;
  let p = st.ports[N.id] || EPHEMERAL_LO;
  st.ports[N.id] = p >= EPHEMERAL_HI ? EPHEMERAL_LO : p + 1;
  return p;
}

const PROTO_LABEL = { icmp: 'ICMP (1)', tcp: 'TCP (6)', udp: 'UDP (17)', gre: 'GRE (47)', esp: 'ESP (50)', ipip: 'IPIP (4)' };

function tcpFlagsLabel(f) {
  const map = { S: 'SYN', A: 'ACK', R: 'RST', F: 'FIN', P: 'PSH' };
  return f.split('').map(function (c) { return map[c] || c; }).join(',');
}

function snapIp(layers, p, depth) {
  /* Tant que la route n'est pas choisie, l'en-tête n'est pas construit : source,
   * identifiant et DF sont encore inconnus (null). */
  const built = !!p.src;
  const c = { src: p.src, dst: p.dst, ttl: p.ttl, protocole: PROTO_LABEL[p.proto] || p.proto, longueur: p.len, id: built ? p.id : null, df: built ? !!p.df : null };
  if (p.frag) c.fragments = p.frag.sizes.length + ' fragments (' + p.frag.sizes.join(', ') + ' octets)';
  layers.push({ couche: 3, proto: 'IPv4', profondeur: depth, champs: c });
  if (p.proto === 'icmp') {
    const ic = { type: p.icmp.type, code: p.icmp.code, libelle: icmpLabel(p.icmp.type, p.icmp.code, p.icmp.mtu) };
    if (p.icmp.id !== undefined) ic.id = p.icmp.id;
    if (p.icmp.seq !== undefined) ic.seq = p.icmp.seq;
    if (p.icmp.mtu) ic.mtu = p.icmp.mtu;
    if (p.icmp.orig) ic.paquet_cite = p.icmp.orig.src + ' > ' + p.icmp.orig.dst + ' ' + p.icmp.orig.proto + (p.icmp.orig.dport !== undefined ? ' port ' + p.icmp.orig.dport : '');
    layers.push({ couche: 3, proto: 'ICMP', profondeur: depth, champs: ic });
  } else if (p.proto === 'tcp') {
    const tc = { sport: p.tcp.sport, dport: p.tcp.dport, drapeaux: tcpFlagsLabel(p.tcp.flags) };
    if (p.tcp.mss) tc.mss = p.tcp.mss;
    if (p.tcp.bytes) tc.donnees = p.tcp.bytes;
    layers.push({ couche: 4, proto: 'TCP', profondeur: depth, champs: tc });
  } else if (p.proto === 'udp') {
    layers.push({ couche: 4, proto: 'UDP', profondeur: depth, champs: { sport: p.udp.sport, dport: p.udp.dport, longueur: p.len - 20 } });
  } else if (p.proto === 'gre') {
    layers.push({ couche: 'tunnel', proto: 'GRE', profondeur: depth, champs: { protocole: '0x0800 (IPv4)', entete: '4 octets' } });
  } else if (p.proto === 'esp') {
    layers.push({ couche: 'tunnel', proto: 'ESP', profondeur: depth, champs: { spi: p.esp.spi, sequence: p.esp.seq, iv: p.esp.ivLen + ' octets', bourrage: p.esp.pad + ' octets', icv: p.esp.icvLen + ' octets', chiffre: true } });
  }
  if (p.app) {
    const a = p.app;
    if (a.kind === 'wg') {
      const ch = { type: a.type === 'data' ? 'données (4)' : (a.type === 'initiation' ? 'initiation (1)' : 'réponse (2)') };
      if (a.type === 'data') { ch.compteur = a.counter; ch.bourrage = a.pad + ' octets'; ch.etiquette = '16 octets'; ch.chiffre = true; }
      else ch.cle = a.sender;
      layers.push({ couche: 'tunnel', proto: 'WireGuard', profondeur: depth, champs: ch });
    } else if (a.kind === 'dns') {
      layers.push({ couche: 7, proto: 'DNS', profondeur: depth, champs: dnsSummary(a.msg) });
    } else if (a.kind === 'tls' || a.kind === 'http' || a.kind === 'data') {
      layers.push({ couche: 7, proto: a.kind === 'tls' ? 'TLS' : (a.kind === 'http' ? 'HTTP' : 'Données'), profondeur: depth, champs: a.champs || {} });
    }
  }
  if (p.inner) snapIp(layers, p.inner, depth + 1);
}

function snapshot(p, frame) {
  const layers = [];
  if (frame) {
    const e = { src: frame.src, dst: frame.dst, type: frame.type === 'arp' ? '0x0806 (ARP)' : '0x0800 (IPv4)' };
    if (frame.vlan !== null && frame.vlan !== undefined) e.vlan = frame.vlan;
    layers.push({ couche: 2, proto: frame.vlan !== null && frame.vlan !== undefined ? 'Ethernet 802.1Q' : 'Ethernet', profondeur: 0, champs: e });
    if (frame.arp) {
      const a = frame.arp;
      layers.push({ couche: 2, proto: 'ARP', profondeur: 0, champs: { operation: a.op === 'request' ? 'requête (1)' : 'réponse (2)', mac_emetteur: a.sha, ip_emetteur: a.spa, mac_cible: a.tha, ip_cible: a.tpa } });
      return layers;
    }
  }
  if (p) snapIp(layers, p, 0);
  return layers;
}

function origHeader(p) {
  const o = { src: p.src, dst: p.dst, proto: p.proto, ttl: p.ttl, len: p.len, id: p.id };
  if (p.tcp) { o.sport = p.tcp.sport; o.dport = p.tcp.dport; o.flags = p.tcp.flags; }
  if (p.udp) { o.sport = p.udp.sport; o.dport = p.udp.dport; }
  if (p.icmp) { o.icmpType = p.icmp.type; o.icmpId = p.icmp.id; o.icmpSeq = p.icmp.seq; }
  if (p.esp) o.spi = p.esp.spi;
  if (p.meta && p.meta.uid) o.uid = p.meta.uid;
  return o;
}

function l4ports(p) {
  if (p.tcp) return [p.tcp.sport, p.tcp.dport];
  if (p.udp) return [p.udp.sport, p.udp.dport];
  return [null, null];
}

/* ---------- Netfilter : parcours des chaînes ---------- */

function ruleMatches(r, p, ctx) {
  const m = r.matches;
  if (m.proto) {
    if (m.proto.value === 'all') { if (m.proto.not) return false; } else if ((p.proto === m.proto.value) === m.proto.not) return false;
  }
  if (m.src && ((((ip.toInt(p.src) & m.src.mask) >>> 0) === m.src.net) === m.src.not)) return false;
  if (m.dst && ((((ip.toInt(p.dst) & m.dst.mask) >>> 0) === m.dst.net) === m.dst.not)) return false;
  if (m.in) {
    const name = ctx.inIf || '';
    const v = m.in.wildcard ? name.indexOf(m.in.name) === 0 : name === m.in.name;
    if (v === m.in.not) return false;
  }
  if (m.out) {
    const name = ctx.outIf || '';
    const v = m.out.wildcard ? name.indexOf(m.out.name) === 0 : name === m.out.name;
    if (v === m.out.not) return false;
  }
  const ports = l4ports(p);
  function inR(spec, v) {
    if (v === null) return null;
    return spec.ranges.some(function (rg) { return v >= rg[0] && v <= rg[1]; });
  }
  if (m.sport) { const v = inR(m.sport, ports[0]); if (v === null || v === m.sport.not) return false; }
  if (m.dport) { const v = inR(m.dport, ports[1]); if (v === null || v === m.dport.not) return false; }
  if (m.anyport) {
    if (ports[0] === null) return false;
    const v = inR(m.anyport, ports[0]) || inR(m.anyport, ports[1]);
    if (v === m.anyport.not) return false;
  }
  if (m.ctstate) {
    const ct = p.meta.ct;
    const st = ct ? ct.state : 'INVALID';
    const e = ct && ct.entry;
    const v = m.ctstate.states.some(function (s) {
      return s === st || (s === 'SNAT' && e && e.snat) || (s === 'DNAT' && e && e.dnat);
    });
    if (v === m.ctstate.not) return false;
  }
  if (m.icmp) {
    if (p.proto !== 'icmp') return false;
    let v = true;
    if (m.icmp.type !== null && p.icmp.type !== m.icmp.type) v = false;
    if (v && m.icmp.code !== null && p.icmp.code !== m.icmp.code) v = false;
    if (v === m.icmp.not) return false;
  }
  if (m.tcpflags) {
    if (p.proto !== 'tcp') return false;
    const set = new Set(tcpFlagsLabel(p.tcp.flags).split(','));
    const v = m.tcpflags.mask.every(function (f) { return set.has(f) === (m.tcpflags.comp.indexOf(f) >= 0); });
    if (v === m.tcpflags.not) return false;
  }
  if (m.policy) {
    let isIpsec = false;
    if (m.policyDir === 'in') isIpsec = !!(p.meta.secpath);
    else isIpsec = !!ctx.ipsecOut;
    const v = (m.policy.value === 'ipsec') === isIpsec;
    if (v === m.policy.not) return false;
  }
  return true;
}

function counters(run, N, table, chain) {
  const st = run.net.state.counters;
  st[N.id] = st[N.id] || {};
  const k = table + '/' + chain;
  st[N.id][k] = st[N.id][k] || { regles: [], politique: 0 };
  return st[N.id][k];
}

/* Parcourt une chaîne (et les chaînes utilisateur appelées) ; renvoie le verdict. */
function traverse(run, N, table, chainName, p, ctx) {
  const chains = N.nf.tables[table].chains;
  let chain = chains[chainName];
  let label = chainName;
  let i = 0;
  const stack = [];
  const trail = [];
  for (;;) {
    while (i < chain.rules.length) {
      const r = chain.rules[i];
      i++;
      if (!ruleMatches(r, p, ctx)) continue;
      const cnt = counters(run, N, table, label);
      cnt.regles[i - 1] = (cnt.regles[i - 1] || 0) + 1;
      const where = { table: table, chaine: label, index: i, texte: netfilter.ruleText(r), ligne: r.ligne };
      const tn = r.target ? r.target.name : null;
      if (!tn) continue;
      trail.push(where);
      if (tn === 'ACCEPT') return { verdict: 'ACCEPT', rule: r, where: where, trail: trail };
      if (tn === 'DROP') return { verdict: 'DROP', rule: r, where: where, trail: trail };
      if (tn === 'REJECT') return { verdict: 'REJECT', rule: r, where: where, rejectWith: r.rejectWith || 'icmp-port-unreachable', trail: trail };
      if (tn === 'LOG') {
        run.ev({ noeud: N.id, type: 'nf-log', couche: 3, texte: N.id + ' journalise le paquet (règle ' + i + ' de ' + label + ', table ' + table + (r.logPrefix ? ', préfixe « ' + r.logPrefix + ' »' : '') + ').', regle: where, paquet: snapshot(p) });
        continue;
      }
      if (tn === 'RETURN') {
        if (!stack.length) break;
        const fr = stack.pop();
        chain = fr.chain; label = fr.label; i = fr.i;
        continue;
      }
      if (tn === 'TCPMSS') {
        if (p.proto === 'tcp' && p.tcp.mss) {
          const before = p.tcp.mss;
          if (r.setMss) p.tcp.mss = Math.min(p.tcp.mss, r.setMss);
          /* Depuis Linux 2.6.25, --clamp-mss-to-pmtu prend le minimum de la MTU vers la
           * destination et de la MTU de la route vers la source (tcpmss_reverse_mtu). */
          if (r.clampMss && ctx.outMtu) {
            let m = ctx.outMtu;
            const sN = ip.toInt(p.src);
            if (sN !== null && !isLocal(N, sN)) {
              const back = fibLookup(N, sN);
              const BI = back && back.dev ? N.ifaces.get(back.dev) : null;
              if (BI) m = Math.min(m, BI.mtu);
            }
            p.tcp.mss = Math.min(p.tcp.mss, m - 40);
          }
          if (p.tcp.mss !== before) run.ev({ noeud: N.id, type: 'nf-mangle', couche: 4, texte: N.id + ' réduit le MSS annoncé de ' + before + ' à ' + p.tcp.mss + ' (TCPMSS, ' + label + ').', regle: where, paquet: snapshot(p) });
        }
        continue;
      }
      if (tn === 'NOTRACK' || tn === 'CT') {
        p.meta.untracked = true;
        continue;
      }
      if (tn === 'DNAT' || tn === 'SNAT' || tn === 'MASQUERADE' || tn === 'REDIRECT') {
        return { verdict: 'NAT', rule: r, where: where, trail: trail };
      }
      const target = chains[tn];
      if (!target) continue;
      if (!r.target.goto) stack.push({ chain: chain, label: label, i: i });
      chain = target; label = tn; i = 0;
    }
    if (stack.length) {
      const fr = stack.pop();
      chain = fr.chain; label = fr.label; i = fr.i;
      continue;
    }
    const base = chains[chainName];
    const pol = base.policy || 'ACCEPT';
    counters(run, N, table, chainName).politique += 1;
    return { verdict: pol, policy: true, where: { table: table, chaine: chainName, index: null, texte: 'politique ' + pol }, trail: trail };
  }
}

/* ---------- Conntrack ---------- */

function ctTupleOf(p) {
  if (p.proto === 'tcp' || p.proto === 'udp') {
    const pr = l4ports(p);
    return { p: p.proto, s: p.src, d: p.dst, sp: pr[0], dp: pr[1], it: null };
  }
  if (p.proto === 'icmp') return { p: 'icmp', s: p.src, d: p.dst, sp: p.icmp.id, dp: p.icmp.id, it: p.icmp.type };
  return { p: p.proto, s: p.src, d: p.dst, sp: 0, dp: 0, it: null };
}

function ctTupleOfOrig(o) {
  if (o.proto === 'tcp' || o.proto === 'udp') return { p: o.proto, s: o.src, d: o.dst, sp: o.sport, dp: o.dport, it: null };
  if (o.proto === 'icmp') return { p: 'icmp', s: o.src, d: o.dst, sp: o.icmpId, dp: o.icmpId, it: o.icmpType };
  return { p: o.proto, s: o.src, d: o.dst, sp: 0, dp: 0, it: null };
}

const ICMP_REPLY_TYPE = { 8: 0, 0: 8, 13: 14, 14: 13 };

function ctInvert(t) {
  return { p: t.p, s: t.d, d: t.s, sp: t.dp, dp: t.sp, it: t.it === null ? null : ICMP_REPLY_TYPE[t.it] };
}

function ctEq(a, b) {
  return a.p === b.p && a.s === b.s && a.d === b.d && a.sp === b.sp && a.dp === b.dp && (a.it === null || b.it === null || a.it === b.it);
}

function ctTable(run, N) {
  const st = run.net.state.ct;
  st[N.id] = (st[N.id] || []).filter(function (e) { return e.expires > nowS(run); });
  return st[N.id];
}

function ctTimeout(e) {
  if (e.orig.p === 'tcp') {
    if (e.tcp === 'SYN_SENT' || e.tcp === 'SYN_RECV') return CT_TIMEOUTS.tcp_syn;
    if (e.tcp === 'CLOSE') return CT_TIMEOUTS.tcp_close;
    if (e.tcp === 'FIN_WAIT') return CT_TIMEOUTS.tcp_fin;
    if (e.tcp === 'CLOSE_WAIT') return CT_TIMEOUTS.tcp_close_wait;
    if (e.tcp === 'LAST_ACK') return CT_TIMEOUTS.tcp_last_ack;
    if (e.tcp === 'TIME_WAIT') return CT_TIMEOUTS.tcp_time_wait;
    return CT_TIMEOUTS.tcp_est;
  }
  /* nf_conntrack_udp_packet : tant que le flux n'a pas duré deux secondes, chaque paquet
   * remet le délai court (30 s) ; ensuite délai long (120 s) et ASSURED. */
  if (e.orig.p === 'udp') return e.assured ? CT_TIMEOUTS.udp_stream : CT_TIMEOUTS.udp;
  if (e.orig.p === 'icmp') return CT_TIMEOUTS.icmp;
  return CT_TIMEOUTS.generic;
}

/* Fermeture d'une connexion suivie (table tcp_conntracks de nf_conntrack_proto_tcp.c,
 * identique dans les deux sens pour FIN et ACK) : ESTABLISHED → FIN_WAIT au premier FIN,
 * FIN_WAIT ou CLOSE_WAIT → LAST_ACK au second, LAST_ACK → TIME_WAIT au dernier ACK. */
const CT_TCP_FIN = { ESTABLISHED: 'FIN_WAIT', FIN_WAIT: 'LAST_ACK', CLOSE_WAIT: 'LAST_ACK', LAST_ACK: 'LAST_ACK', TIME_WAIT: 'TIME_WAIT' };
const CT_TCP_ACK = { FIN_WAIT: 'CLOSE_WAIT', CLOSE_WAIT: 'CLOSE_WAIT', LAST_ACK: 'TIME_WAIT', TIME_WAIT: 'TIME_WAIT' };
function ctTcpClose(e, f) {
  if (f.indexOf('F') >= 0) { if (CT_TCP_FIN[e.tcp]) e.tcp = CT_TCP_FIN[e.tcp]; return true; }
  if (f.indexOf('A') >= 0 && f.indexOf('S') < 0 && CT_TCP_ACK[e.tcp]) { e.tcp = CT_TCP_ACK[e.tcp]; return true; }
  return false;
}

function ctIn(run, N, p) {
  if (p.meta.untracked) { p.meta.ct = { state: 'UNTRACKED' }; return; }
  const table = ctTable(run, N);
  if (p.proto === 'icmp' && isIcmpError(p.icmp.type)) {
    const inv = ctInvert(ctTupleOfOrig(p.icmp.orig));
    for (const e of table) {
      if (ctEq(inv, e.reply)) { p.meta.ct = { entry: e, dir: 'reply', state: 'RELATED' }; return; }
      if (ctEq(inv, e.orig)) { p.meta.ct = { entry: e, dir: 'orig', state: 'RELATED' }; return; }
    }
    p.meta.ct = { state: 'INVALID', raison: 'erreur ICMP sans connexion connue' };
    return;
  }
  const t = ctTupleOf(p);
  for (const e of table) {
    if (ctEq(t, e.orig)) {
      if (t.p === 'tcp') {
        const f = p.tcp.flags;
        if (f.indexOf('R') >= 0) e.tcp = 'CLOSE';
        else if (e.tcp === 'SYN_RECV' && f.indexOf('A') >= 0 && f.indexOf('S') < 0 && f.indexOf('F') < 0) { e.tcp = 'ESTABLISHED'; e.assured = true; }
        else if (e.tcp === 'CLOSE' && f === 'S') { e.tcp = 'SYN_SENT'; e.seenReply = false; }
        else ctTcpClose(e, f);
      }
      if (t.p === 'udp' && e.seenReply && nowS(run) > e.created + UDP_STREAM_DELAY) e.assured = true;
      e.expires = nowS(run) + ctTimeout(e);
      p.meta.ct = { entry: e, dir: 'orig', state: e.seenReply ? 'ESTABLISHED' : 'NEW' };
      return;
    }
    if (ctEq(t, e.reply)) {
      if (t.p === 'tcp') {
        const f = p.tcp.flags;
        if (e.tcp === 'SYN_SENT' && !(f === 'SA' || f.indexOf('R') >= 0)) {
          p.meta.ct = { state: 'INVALID', raison: 'réponse TCP sans SYN-ACK pendant l\'ouverture' };
          return;
        }
        if (f.indexOf('R') >= 0) e.tcp = 'CLOSE';
        else if (e.tcp === 'SYN_SENT' && f === 'SA') e.tcp = 'SYN_RECV';
        else ctTcpClose(e, f);
      }
      /* IPS_SEEN_REPLY n'est posé qu'après le traitement du paquet (nf_conntrack_in) :
       * la première réponse UDP garde le délai court. */
      if (t.p === 'udp' && e.seenReply && nowS(run) > e.created + UDP_STREAM_DELAY) e.assured = true;
      e.seenReply = true;
      e.expires = nowS(run) + ctTimeout(e);
      p.meta.ct = { entry: e, dir: 'reply', state: 'ESTABLISHED' };
      return;
    }
  }
  /* Nouvelle connexion. TCP : un SYN ouvre ; un ACK seul est « ramassé » en cours de
   * route (nf_conntrack_tcp_loose = 1) et vaut NEW ; SYN-ACK, RST ou FIN sans entrée
   * sont INVALID. ICMP : seules les requêtes ouvrent une entrée. */
  let tcpState = null;
  if (t.p === 'tcp') {
    const f = p.tcp.flags;
    if (f === 'S') tcpState = 'SYN_SENT';
    else if (f.indexOf('A') >= 0 && f.indexOf('S') < 0 && f.indexOf('R') < 0 && f.indexOf('F') < 0) tcpState = 'ESTABLISHED';
    else { p.meta.ct = { state: 'INVALID', raison: 'segment TCP ' + tcpFlagsLabel(f) + ' sans connexion connue' }; return; }
  }
  if (t.p === 'icmp' && !(t.it === 8 || t.it === 13)) {
    p.meta.ct = { state: 'INVALID', raison: 'réponse ICMP sans requête connue' };
    return;
  }
  const e = {
    id: ++run.net.state.ctSeq, orig: t, reply: ctInvert(t), seenReply: false, snat: false, dnat: false,
    natDone: { src: false, dst: false }, tcp: tcpState, created: nowS(run), node: N.id,
  };
  e.expires = nowS(run) + ctTimeout(e);
  p.meta.ct = { entry: e, dir: 'orig', state: 'NEW', unconfirmed: true };
}

function ctConfirm(run, N, p) {
  const ct = p.meta.ct;
  if (ct && ct.unconfirmed) {
    ct.unconfirmed = false;
    ctTable(run, N).push(ct.entry);
  }
}

function setPort(p, which, v) {
  if (v === null || v === undefined) return;
  if (p.tcp) p.tcp[which] = v;
  else if (p.udp) p.udp[which] = v;
}

function setOrigPort(o, which, v) {
  if (v === null || v === undefined) return;
  if (o.proto === 'tcp' || o.proto === 'udp') o[which] = v;
}

/* Applique la traduction d'une connexion à un paquet (nf_nat_packet et, pour une
 * erreur ICMP liée, nf_nat_icmp_reply_translation). */
function natApply(run, N, p, manip) {
  const ct = p.meta.ct;
  if (!ct || !ct.entry) return;
  const e = ct.entry;
  let bitSrc = manip === 'src';
  if (ct.dir === 'reply') bitSrc = !bitSrc;
  if (!(bitSrc ? e.snat : e.dnat)) return;
  const other = ct.dir === 'orig' ? e.reply : e.orig;
  const target = ctInvert(other);
  const before = p.src + ' > ' + p.dst;
  if (ct.state === 'RELATED' && p.proto === 'icmp' && p.icmp.orig) {
    const o = p.icmp.orig;
    if (manip === 'dst') { o.src = other.s; setOrigPort(o, 'sport', other.sp); } else { o.dst = other.d; setOrigPort(o, 'dport', other.dp); }
    if (manip === 'dst') p.dst = target.d; else p.src = target.s;
  } else if (manip === 'dst') {
    p.dst = target.d;
    if (target.p === 'tcp' || target.p === 'udp') setPort(p, 'dport', target.dp);
  } else {
    p.src = target.s;
    if (target.p === 'tcp' || target.p === 'udp') setPort(p, 'sport', target.sp);
  }
  const after = p.src + ' > ' + p.dst;
  if (before !== after || ct.state === 'RELATED') {
    run.ev({
      noeud: N.id, type: 'nat', couche: 3, sens: p.meta.sens,
      texte: N.id + ' traduit ' + (manip === 'dst' ? 'la destination' : 'la source') + ' grâce au suivi de connexion : ' + before + ' devient ' + after + (ct.state === 'RELATED' ? ' (erreur ICMP liée, en-tête cité traduit aussi)' : '') + '.',
      paquet: snapshot(p),
    });
  }
}

/* Fixe la liaison NAT au premier paquet (règle de la table nat). */
function natBind(run, N, p, res, hook, ctx) {
  const e = p.meta.ct.entry;
  const r = res.rule;
  const tn = r.target.name;
  if (tn === 'DNAT' || tn === 'REDIRECT') {
    let ndst;
    let nport = null;
    if (tn === 'DNAT') {
      ndst = r.natTo.ip;
      nport = r.natTo.port;
    } else {
      ndst = hook === 'OUTPUT' ? '127.0.0.1' : (function () {
        const I = N.ifaces.get(ctx.inIf);
        const a = I && I.addrs.find(function (x) { return x.primary; });
        return a ? a.ip : null;
      })();
      nport = r.toPorts || null;
      if (!ndst) return { drop: true };
    }
    e.reply.s = ndst;
    if (nport !== null && (e.orig.p === 'tcp' || e.orig.p === 'udp')) e.reply.sp = nport;
    e.dnat = true;
    run.ev({ noeud: N.id, type: 'nat-regle', couche: 3, sens: p.meta.sens, texte: N.id + ' : la règle ' + res.where.index + ' de nat/' + res.where.chaine + ' (' + tn + ') fixe la nouvelle destination ' + ndst + (nport ? ':' + nport : '') + ' pour toute la connexion.', regle: res.where, paquet: snapshot(p) });
    return {};
  }
  let nsrc;
  let nport = null;
  if (tn === 'SNAT') {
    nsrc = r.natTo.ip;
    nport = r.natTo.port;
  } else {
    const rt = ctx.route;
    nsrc = selectSrc(N, ctx.outIf, rt ? rt.nhN : null);
    if (!nsrc) return { drop: true, raison: 'MASQUERADE : l\'interface de sortie n\'a pas d\'adresse' };
  }
  e.reply.d = nsrc;
  if (e.orig.p === 'tcp' || e.orig.p === 'udp') {
    let port = nport !== null ? nport : e.orig.sp;
    const table = ctTable(run, N);
    const clash = function (pp) {
      return table.some(function (x) { return x !== e && x.reply.p === e.reply.p && x.reply.s === e.reply.s && x.reply.d === nsrc && x.reply.sp === e.reply.sp && x.reply.dp === pp; });
    };
    let guard = 0;
    while (clash(port) && guard++ < 70000) port = port >= 65535 ? 1024 : port + 1;
    e.reply.dp = port;
  }
  e.snat = true;
  run.ev({ noeud: N.id, type: 'nat-regle', couche: 3, sens: p.meta.sens, texte: N.id + ' : la règle ' + res.where.index + ' de nat/' + res.where.chaine + ' (' + tn + ') fixe la nouvelle source ' + nsrc + (e.orig.p === 'tcp' || e.orig.p === 'udp' ? ':' + e.reply.dp : '') + ' pour toute la connexion.', regle: res.where, paquet: snapshot(p) });
  return {};
}

/* ---------- Crochets netfilter ---------- */

function nfVerdictEvent(run, N, hook, p, res, ctx) {
  const w = res.where;
  const sens = p.meta.sens;
  if (res.verdict === 'DROP') {
    const code = res.policy ? 'PARE_FEU_POLITIQUE' : 'PARE_FEU_DROP';
    const d = diag.make(code, { noeud: N.id, interface: ctx.inIf || ctx.outIf, chaine: w.chaine, table: w.table, champ: res.policy ? 'politique' : 'règle ' + w.index, sens: sens, couche: (p.tcp || p.udp) ? 4 : 3 },
      N.id + ' jette le paquet ' + (res.policy ? 'par la politique DROP de ' + w.table + '/' + w.chaine : 'par la règle ' + w.index + ' de ' + w.table + '/' + w.chaine + ' : ' + w.texte) + '.');
    if (p.meta.ct && p.meta.ct.state === 'INVALID' && !res.policy && res.rule && res.rule.matches.ctstate && res.rule.matches.ctstate.states.indexOf('INVALID') >= 0) {
      Object.assign(d, diag.make('CONNTRACK_INVALIDE', { noeud: N.id, interface: ctx.inIf, chaine: w.chaine, table: w.table, champ: 'règle ' + w.index, sens: sens }, N.id + ' jette un paquet INVALID : ' + p.meta.ct.raison + '.'));
    } else if (p.meta.ct && p.meta.ct.state === 'INVALID' && res.policy) {
      d.constat += ' Le suivi de connexion le classait INVALID (' + p.meta.ct.raison + ').';
    }
    run.ev({ noeud: N.id, interface: ctx.inIf || ctx.outIf, type: 'jete', couche: 3, sens: sens, decision: 'DROP', texte: d.constat, regle: w, paquet: snapshot(p), diag: d });
  }
}

function nfHook(run, N, hook, p, ctx) {
  if (!N.nf) return { verdict: 'ACCEPT' };
  for (const step of HOOK_ORDER[hook]) {
    if (step === 'conntrack') { ctIn(run, N, p); continue; }
    if (step === 'confirm') { ctConfirm(run, N, p); continue; }
    if (step === 'nat') {
      const ct = p.meta.ct;
      if (!ct || !ct.entry || ct.state === 'INVALID' || ct.state === 'UNTRACKED') continue;
      const manip = (hook === 'PREROUTING' || hook === 'OUTPUT') ? 'dst' : 'src';
      if (ct.state === 'NEW' && ct.dir === 'orig' && !ct.entry.natDone[manip]) {
        ct.entry.natDone[manip] = true;
        const chain = N.nf.tables.nat.chains[hook];
        if (chain && chain.rules.length) {
          const res = traverse(run, N, 'nat', hook, p, ctx);
          if (res.verdict === 'NAT') {
            const b = natBind(run, N, p, res, hook, ctx);
            if (b.drop) {
              run.ev({ noeud: N.id, type: 'jete', couche: 3, decision: 'DROP', sens: p.meta.sens, texte: N.id + ' ne peut pas traduire : ' + (b.raison || 'pas d\'adresse') + '.', paquet: snapshot(p) });
              return { verdict: 'DROP', silent: true };
            }
          }
        }
      }
      natApply(run, N, p, manip);
      continue;
    }
    const tbl = N.nf.tables[step];
    const chain = tbl && tbl.chains[hook];
    if (!chain) continue;
    if (!chain.rules.length && (chain.policy || 'ACCEPT') === 'ACCEPT') continue;
    const res = traverse(run, N, step, hook, p, ctx);
    if (res.verdict === 'ACCEPT') {
      if (step === 'filter' && (res.rule || chain.policy === 'ACCEPT')) {
        run.ev({ noeud: N.id, interface: ctx.inIf || ctx.outIf, type: 'nf', couche: 3, sens: p.meta.sens, decision: 'ACCEPT', texte: N.id + ' accepte le paquet dans ' + step + '/' + hook + (res.rule ? ' (règle ' + res.where.index + ' : ' + res.where.texte + ')' : ' (politique ACCEPT)') + (p.meta.ct ? ', état ' + p.meta.ct.state : '') + '.', regle: res.where, paquet: snapshot(p) });
      }
      continue;
    }
    if (res.verdict === 'DROP') {
      nfVerdictEvent(run, N, hook, p, res, ctx);
      return res;
    }
    if (res.verdict === 'REJECT') return res;
  }
  return { verdict: 'ACCEPT' };
}

/* Exécute un REJECT : erreur ICMP ou RST, selon --reject-with. */
function doReject(run, N, p, res, ctx) {
  const w = res.where;
  const how = res.rejectWith;
  const d = diag.make('PARE_FEU_REJECT', { noeud: N.id, interface: ctx.inIf || ctx.outIf, chaine: w.chaine, table: w.table, champ: 'règle ' + w.index, sens: p.meta.sens, couche: (p.tcp || p.udp) ? 4 : 3 },
    N.id + ' rejette le paquet par la règle ' + w.index + ' de ' + w.table + '/' + w.chaine + ' (' + how + ') : ' + w.texte + '.');
  run.ev({ noeud: N.id, interface: ctx.inIf || ctx.outIf, type: 'rejete', couche: 3, sens: p.meta.sens, decision: 'REJECT', texte: d.constat, regle: w, paquet: snapshot(p), diag: d });
  if (how === 'tcp-reset') {
    if (p.proto !== 'tcp' || p.tcp.flags.indexOf('R') >= 0) return;
    const rst = mkPkt({
      src: p.dst, dst: p.src, proto: 'tcp', len: TCP_RST_LEN, ttl: 64, df: true,
      tcp: { sport: p.tcp.dport, dport: p.tcp.sport, flags: p.tcp.flags.indexOf('A') >= 0 ? 'R' : 'RA' },
      meta: { sens: p.meta.sens === 'aller' ? 'retour' : 'aller', kernel: true, origin: N.id, fixedSrc: true },
    });
    rst.id = nextIpId(run, N);
    ipOutput(run, N, rst, { kernel: true, fixedSrc: true });
    return;
  }
  const tc = REJECT_WITH[how];
  icmpError(run, N, p, tc[0], tc[1], {});
}

/* ---------- Émission d'erreurs ICMP (RFC 792, RFC 1122 §3.2.2, RFC 1812 §4.3.2) ---------- */

function icmpError(run, N, orig, type, code, extra) {
  extra = extra || {};
  if (orig.proto === 'icmp' && isIcmpError(orig.icmp.type)) return null;
  const dn = ip.toInt(orig.dst);
  const sn = ip.toInt(orig.src);
  if (dn === null || sn === null || sn === 0) return null;
  if (broadcastIface(N, dn) || (dn >>> 28) === 14) return null;
  if (broadcastIface(N, sn) || (sn >>> 28) === 14 || sn === 0xffffffff) return null;
  if (orig.fragIndex && orig.fragIndex > 0) return null;
  const e = mkPkt({
    src: isLocal(N, dn) && !isLoopbackNet(dn) ? orig.dst : null,
    dst: orig.src, proto: 'icmp', ttl: 64, df: false,
    icmp: { type: type, code: code, mtu: extra.mtu || undefined, orig: origHeader(orig) },
    len: Math.min(576, 28 + orig.len),
    meta: { sens: orig.meta && orig.meta.sens === 'retour' ? 'aller' : 'retour', kernel: true, origin: N.id, errorFor: orig.meta && orig.meta.uid },
  });
  e.id = nextIpId(run, N);
  run.ev({
    noeud: N.id, type: 'icmp-emis', couche: 3, sens: e.meta.sens,
    texte: N.id + ' émet un message ICMP « ' + icmpLabel(type, code, extra.mtu) + ' » vers ' + orig.src + '.',
    paquet: snapshot(e),
  });
  ipOutput(run, N, e, { kernel: true });
  return e;
}

/* ---------- Émission locale ---------- */

function localError(run, N, p, sock, errno, d) {
  run.ev({ noeud: N.id, type: 'erreur-locale', couche: 3, sens: p.meta.sens, decision: 'erreur', texte: N.id + ' ne peut pas envoyer le paquet : ' + errno + ' (« ' + (ERRNO_MSG[errno] || errno) + ' »).', paquet: snapshot(p), diag: d || null });
  if (sock && sock.onLocalError) sock.onLocalError(errno, p);
}

function pmtuOf(run, N, dst, dev) {
  const st = run.net.state.pmtu;
  const ent = st[N.id] && st[N.id][dst];
  const I = N.ifaces.get(dev);
  const devMtu = I ? effectiveMtu(run, N, I) : 1500;
  if (ent && ent.expires > nowS(run)) return Math.min(devMtu, ent.mtu);
  return devMtu;
}

function effectiveMtu(run, N, I) {
  if ((I.kind === 'gre' || I.kind === 'ipip') && I.tunnel && I.tunnel.remote) {
    const st = run.net.state.pmtu;
    const ent = st[N.id] && st[N.id][I.tunnel.remote];
    if (ent && ent.expires > nowS(run)) return Math.min(I.mtu, ent.mtu - (I.kind === 'gre' ? 24 : 20));
  }
  return I.mtu;
}

function fragmentSizes(len, mtu) {
  const maxData = Math.floor((mtu - 20) / 8) * 8;
  const payload = len - 20;
  const sizes = [];
  let rest = payload;
  while (rest > 0) {
    const d = Math.min(maxData, rest);
    sizes.push(20 + d);
    rest -= d;
  }
  return sizes;
}

function fragmentPkt(run, N, p, mtu, devName) {
  const before = p.frag ? p.frag.sizes : [p.len];
  const out = [];
  for (const s of before) {
    if (s <= mtu) out.push(s);
    else for (const x of fragmentSizes(s, mtu)) out.push(x);
  }
  if (out.length === before.length) return;
  p.frag = { sizes: out };
  run.ev({ noeud: N.id, interface: devName, type: 'fragmentation', couche: 3, sens: p.meta.sens, texte: N.id + ' fragmente le paquet de ' + p.len + ' octets en ' + out.length + ' fragments (' + out.join(', ') + ' octets) pour la MTU ' + mtu + ' de ' + devName + '.', paquet: snapshot(p) });
}

/* Envoi d'un paquet produit par le nœud lui-même (socket ou noyau). */
function ipOutput(run, N, p, opts) {
  opts = opts || {};
  if (!p.meta.uid) p.meta.uid = newUid(run);
  if (!p.meta.origin) p.meta.origin = N.id;
  if (!p.id) p.id = nextIpId(run, N);
  const sock = opts.sock || null;
  let rt = routeOutput(N, p.dst, { src: p.src || null });
  if (rt.error) {
    const map = { ENETUNREACH: 'PAS_DE_ROUTE', EHOSTUNREACH: 'ROUTE_INJOIGNABLE', EACCES: 'ROUTE_INTERDITE', EINVAL: 'ROUTE_TROU_NOIR' };
    const code = p.meta.sens === 'retour' && map[rt.error] === 'PAS_DE_ROUTE' ? 'PAS_DE_ROUTE_RETOUR' : map[rt.error];
    const mm = rt.error === 'ENETUNREACH' ? maskMismatch(run, N, p.dst) : null;
    const d = mm ? diag.make('MASQUES_DIFFERENTS', { noeud: N.id, interface: mm.iface, sens: p.meta.sens, couche: 3 }, N.id + ' n\'a pas de route vers ' + p.dst + ' : ' + mm.constat + '.')
      : diag.make(code, { noeud: N.id, champ: rt.route ? rt.route.champ : 'routes', sens: p.meta.sens, couche: 3 },
        N.id + ' n\'a pas de route utilisable vers ' + p.dst + (rt.route ? ' (route ' + routeDesc(rt.route) + ')' : '') + '.');
    localError(run, N, p, sock, rt.error, d);
    return;
  }
  if (!p.src) p.src = rt.src;
  /* Le bit DF est posé quand l'en-tête est construit (__ip_make_skb), avant le crochet
   * OUTPUT : on le montre dès le choix de la route. Il est recalculé plus bas, après une
   * éventuelle traduction OUTPUT. */
  if (rt.type !== 'local' && !opts.noMtuCheck && N.ifaces.get(rt.dev)) {
    const mode0 = opts.pmtudisc || p.meta.pmtudisc || (p.meta.kernel ? 'dont' : 'want');
    if (mode0 === 'do' || mode0 === 'probe') p.df = true;
    else if (mode0 === 'want' && !p.meta.kernel) {
      const esp0 = ipsecInnerMtu(run, N, p);
      const mtu0 = esp0 !== null ? Math.min(esp0, pmtuOf(run, N, p.dst, rt.dev)) : pmtuOf(run, N, p.dst, rt.dev);
      p.df = p.len <= mtu0;
    }
  }
  if (rt.type === 'local') {
    run.ev({ noeud: N.id, interface: 'lo', type: 'route', couche: 3, sens: p.meta.sens, texte: N.id + ' : ' + p.dst + ' est une adresse locale, le paquet passe par l\'interface lo.', route: { type: 'local', dev: 'lo' }, paquet: snapshot(p) });
    const dstLocal = p.dst;
    const out = nfHook(run, N, 'OUTPUT', p, { outIf: 'lo' });
    if (out.verdict === 'DROP') { if (sock && sock.onLocalError) sock.onLocalError('EPERM', p); return; }
    if (out.verdict === 'REJECT') { doReject(run, N, p, out, { outIf: 'lo' }); if (sock && sock.onLocalError) sock.onLocalError('EPERM', p); return; }
    /* Une traduction OUTPUT vers une adresse qui n'est plus locale fait re-router le
     * paquet (nf_nat_ipv4_local_fn → ip_route_me_harder) : il quitte lo et sort par la
     * route de la nouvelle destination. */
    const rtN = p.dst !== dstLocal ? routeOutput(N, p.dst, { src: null }) : null;
    if (!rtN || rtN.type === 'local') {
      const post = nfHook(run, N, 'POSTROUTING', p, { outIf: 'lo' });
      if (post.verdict !== 'ACCEPT') return;
      run.push(function () { ipReceive(run, N, 'lo', p); });
      return;
    }
    if (rtN.error) {
      localError(run, N, p, sock, rtN.error, diag.make('PAS_DE_ROUTE', { noeud: N.id, sens: p.meta.sens }, N.id + ' n\'a pas de route vers la destination traduite ' + p.dst + '.'));
      return;
    }
    rt = rtN;
    /* La source déjà choisie (celle de la socket) est gardée : ip_route_me_harder ne
     * change que la route. */
    run.ev({ noeud: N.id, interface: rt.dev, type: 'route', couche: 3, sens: p.meta.sens, texte: N.id + ' : après traduction, ' + p.dst + ' n\'est plus locale ; nouvelle route ' + routeDesc(rt.route || {}) + ', sortie ' + rt.dev + ', la source ' + p.src + ' est gardée.', route: { to: rt.route ? rt.route.to : null, via: rt.gateway, dev: rt.dev, src: p.src, metric: rt.route ? rt.route.metric : 0, champ: rt.route ? rt.route.champ : null }, paquet: snapshot(p) });
    finishOutput(run, N, p, rt, { local: true, sock: sock });
    return;
  }
  run.ev({
    noeud: N.id, interface: rt.dev, type: 'route', couche: 3, sens: p.meta.sens,
    texte: N.id + ' choisit la route ' + routeDesc(rt.route || {}) + ' pour ' + p.dst + (rt.gateway ? ' : prochain saut ' + rt.gateway : ' : destination directement sur le lien') + ', sortie ' + rt.dev + ', source ' + p.src + '.',
    route: { to: rt.route ? rt.route.to : null, via: rt.gateway, dev: rt.dev, src: p.src, metric: rt.route ? rt.route.metric : 0, champ: rt.route ? rt.route.champ : null },
    paquet: snapshot(p),
  });
  const I0 = N.ifaces.get(rt.dev);
  const dstBefore = p.dst;
  const out = nfHook(run, N, 'OUTPUT', p, { outIf: rt.dev, route: rt, outMtu: I0 ? I0.mtu : 1500 });
  if (out.verdict === 'DROP') {
    if (sock && sock.onLocalError) sock.onLocalError('EPERM', p);
    return;
  }
  if (out.verdict === 'REJECT') {
    /* REJECT répond (ICMP ou RST vers la socket locale) puis jette : nf_hook renvoie
     * EPERM à l'appel système, comme pour DROP. */
    doReject(run, N, p, out, { outIf: rt.dev });
    if (sock && sock.onLocalError) sock.onLocalError('EPERM', p);
    return;
  }
  if (p.dst !== dstBefore) {
    const rt2 = routeOutput(N, p.dst, { src: p.src });
    if (rt2.error) {
      localError(run, N, p, sock, rt2.error, diag.make('PAS_DE_ROUTE', { noeud: N.id, sens: p.meta.sens }, N.id + ' n\'a pas de route vers la destination traduite ' + p.dst + '.'));
      return;
    }
    if (rt2.type === 'local') {
      const post = nfHook(run, N, 'POSTROUTING', p, { outIf: 'lo' });
      if (post.verdict !== 'ACCEPT') return;
      run.push(function () { ipReceive(run, N, 'lo', p); });
      return;
    }
    rt = rt2;
  }
  /* Taille et DF pour un paquet local : la socket connaît la MTU du chemin. */
  const I = N.ifaces.get(rt.dev);
  if (I && !opts.noMtuCheck) {
    const espMtu = ipsecInnerMtu(run, N, p);
    const mtu = espMtu !== null ? Math.min(espMtu, pmtuOf(run, N, p.dst, rt.dev)) : pmtuOf(run, N, p.dst, rt.dev);
    const mode = opts.pmtudisc || p.meta.pmtudisc || (p.meta.kernel ? 'dont' : 'want');
    if (p.len > mtu) {
      if (mode === 'do') {
        localError(run, N, p, sock, 'EMSGSIZE', diag.make('MESSAGE_TROP_LONG', { noeud: N.id, interface: rt.dev, sens: p.meta.sens }, N.id + ' refuse d\'envoyer ' + p.len + ' octets avec DF : la MTU connue vers ' + p.dst + ' est ' + mtu + '.'));
        if (sock && sock.onMtuError) sock.onMtuError(mtu);
        return;
      }
      if (mode === 'probe' && p.len > I.mtu) {
        localError(run, N, p, sock, 'EMSGSIZE', null);
        return;
      }
      if (mode !== 'probe') {
        p.df = false;
        fragmentPkt(run, N, p, mtu, rt.dev);
      }
    } else if (mode === 'do' || mode === 'probe' || (mode === 'want' && !p.meta.kernel)) {
      p.df = true;
    }
  }
  finishOutput(run, N, p, rt, { local: true, sock: sock });
}

function ipsecOutPolicy(N, p) {
  if (!N.ipsec) return null;
  const pols = N.ipsec.policies.filter(function (x) { return x.dir === 'out'; }).sort(function (a, b) { return a.priority - b.priority || a.index - b.index; });
  for (const pol of pols) {
    if (polMatches(pol, p)) return pol;
  }
  return null;
}

function polMatches(pol, p) {
  if (!pol.src.ok || !pol.dst.ok) return false;
  if (!ip.contains(pol.src.cidr, p.src) || !ip.contains(pol.dst.cidr, p.dst)) return false;
  if (pol.proto !== 'any' && pol.proto !== p.proto) return false;
  return true;
}

function finishOutput(run, N, p, rt, ctx) {
  let pol = ipsecOutPolicy(N, p);
  if (pol && pol.action === 'block') {
    run.ev({ noeud: N.id, type: 'jete', couche: 3, sens: p.meta.sens, texte: N.id + ' jette le paquet : une politique IPsec sortante (bloc) le couvre.', paquet: snapshot(p) });
    return;
  }
  const I = N.ifaces.get(rt.dev);
  const before = p.src + '>' + p.dst;
  const post = nfHook(run, N, 'POSTROUTING', p, { inIf: ctx.inIf, outIf: rt.dev, route: rt, ipsecOut: !!(pol && pol.tmpl), outMtu: I ? I.mtu : 1500 });
  if (post.verdict !== 'ACCEPT') {
    if (post.verdict === 'REJECT') doReject(run, N, p, post, { outIf: rt.dev });
    return;
  }
  /* Une traduction en POSTROUTING relance la recherche de politique IPsec
   * (nf_xfrm_me_harder) : une source masquée ne correspond plus au sélecteur. */
  if (N.ipsec && before !== p.src + '>' + p.dst) {
    const again = ipsecOutPolicy(N, p);
    if ((again && again.tmpl) !== (pol && pol.tmpl)) {
      run.ev({ noeud: N.id, type: 'ipsec', couche: 'tunnel', sens: p.meta.sens, texte: N.id + ' : après traduction (' + before.replace('>', ' > ') + ' devient ' + p.src + ' > ' + p.dst + '), ' + (again && again.tmpl ? 'une politique IPsec s\'applique.' : 'aucune politique IPsec ne correspond plus : le paquet part en clair.') });
    }
    pol = again;
  }
  if (pol && pol.tmpl) {
    espOutput(run, N, p, pol, ctx);
    return;
  }
  if (!I) return;
  if (I.kind === 'gre' || I.kind === 'ipip') { greOutput(run, N, I, p); return; }
  if (I.kind === 'wireguard') { wgOutput(run, N, I, p, ctx); return; }
  if (p.len > I.mtu && !p.df) fragmentPkt(run, N, p, I.mtu, I.name);
  if (rt.type === 'broadcast') {
    sendFrame(run, N, I.name, { src: null, dst: MAC_BCAST, type: 'ipv4', ip: p });
    return;
  }
  neighOutput(run, N, I.name, p, rt.nhN, ctx);
}

/* ---------- Voisinage (ARP, RFC 826) ---------- */

function arpCache(run, N, ifName) {
  const st = run.net.state.arp;
  st[N.id] = st[N.id] || {};
  st[N.id][ifName] = st[N.id][ifName] || {};
  return st[N.id][ifName];
}

function physOf(N, I) {
  if (I.kind === 'vlan') return { phys: N.ifaces.get(I.parent), tag: I.vlan };
  return { phys: I, tag: null };
}

function neighOutput(run, N, ifName, p, nhN, ctx) {
  const I = N.ifaces.get(ifName);
  const nh = ip.format4(nhN);
  const cache = arpCache(run, N, ifName);
  const ent = cache[nh];
  if (ent && ent.state !== 'FAILED') {
    /* Voisin connu : la trame part pendant l'appel système, qui voit le code de retour
     * du pilote (txSock). Une trame mise en attente d'ARP part plus tard, sans retour. */
    sendFrame(run, N, ifName, { src: null, dst: ent.mac, type: 'ipv4', ip: p, txSock: ctx && ctx.sock ? ctx.sock : null });
    return;
  }
  const key = N.id + '|' + ifName + '|' + nh;
  let pend = run.pendingArp.get(key);
  if (!pend) {
    pend = { node: N.id, iface: ifName, nh: nh, pkts: [], key: key, at: run.clock + ARP_TIMEOUT_MS };
    run.pendingArp.set(key, pend);
    pend.pkts.push({ p: p, ctx: ctx });
    /* Adresse source de la requête (arp_announce = 0) : la source du paquet si elle
     * est locale, sinon une adresse de l'interface. */
    const spa = (p.src && localIfaceOf(N, ip.toInt(p.src))) ? p.src : selectSrc(N, ifName, nhN);
    const { phys } = physOf(N, I);
    const frame = { src: phys.mac, dst: MAC_BCAST, type: 'arp', arp: { op: 'request', sha: phys.mac, spa: spa, tha: '00:00:00:00:00:00', tpa: nh } };
    run.ev({ noeud: N.id, interface: ifName, type: 'arp-requete', couche: 2, sens: p.meta.sens, texte: N.id + ' ne connaît pas l\'adresse MAC de ' + nh + ' : requête ARP en diffusion « qui a ' + nh + ' ? Répondre à ' + spa + ' ».', paquet: snapshot(null, frame) });
    sendFrame(run, N, ifName, frame);
  } else {
    pend.pkts.push({ p: p, ctx: ctx });
  }
}

/* Où une adresse est-elle configurée dans la topologie ? */
function ownerOf(run, addr) {
  for (const M of run.net.c.nodes.values()) {
    if (!M.l3) continue;
    for (const J of M.ifaces.values()) {
      if (J.kind === 'lo') continue;
      for (const a of J.addrs) if (a.ip === addr) return { node: M, iface: J, addr: a };
    }
  }
  return null;
}

/* Chemin physique (liens et commutateurs, sans tenir compte des VLAN) entre deux
 * interfaces physiques. Renvoie la liste des sauts { node, port } ou null. */
function l2Path(run, fromNode, fromIf, toNode, toIf) {
  const nodes = run.net.c.nodes;
  const start = fromNode + '|' + fromIf;
  const goal = toNode + '|' + toIf;
  const prev = new Map([[start, null]]);
  const queue = [{ node: fromNode, port: fromIf }];
  while (queue.length) {
    const cur = queue.shift();
    const M = nodes.get(cur.node);
    const P = M.l3 ? M.ifaces.get(cur.port) : M.ports.get(cur.port);
    const outs = [];
    if (cur.node + '|' + cur.port === start || !M.l3) {
      if (cur.node + '|' + cur.port === start || cur.out) {
        if (P && P.link) outs.push({ node: P.link.peer.node, port: P.link.peer.iface, viaLink: true });
      }
    }
    if (!M.l3 && !cur.out) {
      for (const Q of M.ports.values()) if (Q.name !== cur.port) outs.push({ node: M.id, port: Q.name, out: true });
    }
    for (const nx of outs) {
      const k = nx.node + '|' + nx.port + (nx.out ? '|o' : '');
      if (prev.has(k)) continue;
      prev.set(k, cur);
      if (nx.node + '|' + nx.port === goal && !nx.out) {
        const path = [nx];
        let c = cur;
        while (c) { path.unshift(c); c = prev.get(c.node + '|' + c.port + (c.out ? '|o' : '')); }
        return path;
      }
      if (!nodes.get(nx.node).l3 || nx.out) queue.push(nx);
    }
  }
  return null;
}

/* Suit le chemin physique avec l'étiquette VLAN de la trame et renvoie le premier
 * endroit où elle serait jetée ou mal classée. */
function l2Explain(run, N, ifName, owner) {
  const I = N.ifaces.get(ifName);
  const pp = physOf(N, I);
  const op = physOf(owner.node, owner.iface);
  if (!pp.phys || !op.phys) return null;
  if (!owner.iface.up || (op.phys && !op.phys.up)) {
    return { code: 'INTERFACE_DESACTIVEE', noeud: owner.node.id, interface: (op.phys || owner.iface).name, constat: 'l\'interface ' + owner.node.id + ':' + owner.iface.name + ' qui porte cette adresse est désactivée' };
  }
  const path = l2Path(run, N.id, pp.phys.name, owner.node.id, op.phys.name);
  if (!path) return null;
  let tag = pp.tag;
  let vlan = null;
  let lastOut = null;
  for (let k = 1; k < path.length; k++) {
    const h = path[k];
    const M = run.net.c.nodes.get(h.node);
    if (M.l3) break;
    const P = M.ports.get(h.port);
    if (!h.out) {
      if (P.mode === 'access') {
        if (tag !== null && tag !== P.vlan) return { code: 'VLAN_DIFFERENT', noeud: M.id, interface: P.name, constat: 'la trame étiquetée arrive sur le port d\'accès ' + M.id + ':' + P.name + ', qui appartient à un autre VLAN' };
        vlan = P.vlan;
      } else if (tag === null) {
        if (P.native === null) return { code: 'VLAN_NATIF_DIFFERENT', noeud: M.id, interface: P.name, constat: 'la trame arrive sans étiquette sur le trunk ' + M.id + ':' + P.name + ', qui n\'a pas de VLAN natif' };
        if (lastOut && lastOut.mode === 'trunk' && lastOut.native !== P.native) {
          return { code: 'VLAN_NATIF_DIFFERENT', noeud: M.id, interface: P.name, constat: 'les deux extrémités du trunk ' + lastOut.where + ' – ' + M.id + ':' + P.name + ' n\'ont pas le même VLAN natif : la trame non étiquetée change de VLAN en traversant le lien' };
        }
        vlan = P.native;
      } else {
        if (!portCarries(P, tag)) return { code: 'VLAN_NON_TRANSPORTE', noeud: M.id, interface: P.name, constat: 'le trunk ' + M.id + ':' + P.name + ' n\'accepte pas le VLAN de la trame' };
        vlan = tag;
      }
    } else {
      if (!portCarries(P, vlan)) {
        return P.mode === 'access'
          ? { code: 'VLAN_DIFFERENT', noeud: M.id, interface: P.name, constat: 'le port ' + M.id + ':' + P.name + ' vers ' + (P.link ? P.link.peer.node : '?') + ' appartient à un autre VLAN que celui de la requête' }
          : { code: 'VLAN_NON_TRANSPORTE', noeud: M.id, interface: P.name, constat: 'le trunk ' + M.id + ':' + P.name + ' ne transporte pas le VLAN de la requête' };
      }
      tag = P.mode === 'access' ? null : (P.native === vlan ? null : vlan);
      lastOut = { mode: P.mode, native: P.native, where: M.id + ':' + P.name };
    }
  }
  if (tag !== op.tag) {
    if (tag !== null) {
      const sub = Array.from(owner.node.ifaces.values()).find(function (J) { return J.kind === 'vlan' && J.parent === op.phys.name && J.vlan === tag; });
      if (!sub) return { code: 'VLAN_INCONNU', noeud: owner.node.id, interface: op.phys.name, constat: 'la trame arrive étiquetée sur ' + owner.node.id + ':' + op.phys.name + ', qui n\'a pas de sous-interface pour ce VLAN' };
    }
  }
  return null;
}

/* Deux voisins du même lien avec des masques différents : l'un croit l'autre sur le
 * lien, l'autre non. Renvoie un constat ou null. */
function maskMismatch(run, N, addr) {
  const own = ownerOf(run, addr);
  if (!own || own.node.id === N.id) return null;
  for (const I of N.ifaces.values()) {
    if (I.kind === 'lo') continue;
    for (const b of I.addrs) {
      if (b.prefix === own.addr.prefix) continue;
      const near = ((own.addr.n & b.maskN) >>> 0) === b.netN || ((b.n & own.addr.maskN) >>> 0) === own.addr.netN;
      if (!near) continue;
      const pa = physOf(N, I).phys;
      const pb = physOf(own.node, own.iface).phys;
      if (pa && pb && l2Path(run, N.id, pa.name, own.node.id, pb.name)) {
        return { iface: I.name, constat: N.id + ':' + I.name + ' et ' + own.node.id + ':' + own.iface.name + ' sont sur le même lien mais n\'utilisent pas le même masque : l\'un voit l\'autre dans son sous-réseau, l\'inverse est faux' };
      }
    }
  }
  return null;
}

function arpFailure(run, pend) {
  const N = nodeOf(run, pend.node);
  const cache = arpCache(run, N, pend.iface);
  cache[pend.nh] = { mac: null, state: 'FAILED', at: nowS(run) };
  /* Qui porte cette adresse ? Sert au constat (visible), jamais aux indices. */
  const owner = ownerOf(run, pend.nh);
  const sens = pend.pkts[0].p.meta.sens;
  let d = null;
  if (owner) {
    const why = l2Explain(run, N, pend.iface, owner);
    if (why) {
      d = diag.make(why.code, { noeud: why.noeud, interface: why.interface, sens: sens, couche: 2 },
        'La requête ARP de ' + N.id + ' pour ' + pend.nh + ' n\'atteint pas ' + owner.node.id + ' : ' + why.constat + '.');
    } else {
      const pa = physOf(N, N.ifaces.get(pend.iface)).phys;
      const pb = physOf(owner.node, owner.iface).phys;
      if (!pa || !pb || !l2Path(run, N.id, pa.name, owner.node.id, pb.name)) {
        const mm = maskMismatch(run, N, pend.nh);
        d = mm ? diag.make('MASQUES_DIFFERENTS', { noeud: N.id, interface: pend.iface, sens: sens, couche: 3 }, mm.constat + '.')
          : diag.make('ARP_SANS_REPONSE', { noeud: N.id, interface: pend.iface, sens: sens, couche: 2 },
            'Aucune réponse ARP pour ' + pend.nh + ' sur ' + N.id + ':' + pend.iface + ' : cette adresse est configurée sur ' + owner.node.id + ':' + owner.iface.name + ', qui n\'est pas relié au même segment. ' + N.id + ' croit pourtant la destination sur son lien.');
      }
    }
  }
  if (!d) {
    d = diag.make('ARP_SANS_REPONSE', { noeud: N.id, interface: pend.iface, sens: sens, couche: 2 },
      'Aucune réponse ARP pour ' + pend.nh + ' sur ' + N.id + ':' + pend.iface + (owner ? ' (cette adresse est configurée sur ' + owner.node.id + ':' + owner.iface.name + ')' : ' : aucune machine de la topologie ne porte cette adresse') + '.');
  }
  run.ev({ noeud: N.id, interface: pend.iface, type: 'arp-echec', couche: 2, sens: sens, decision: 'echec', texte: N.id + ' abandonne la résolution ARP de ' + pend.nh + ' après trois requêtes sans réponse (3 s).', diag: d });
  for (const item of pend.pkts) {
    /* Le noyau signale l'échec par un ICMP « host unreachable » vers la source, qu'elle
     * soit locale (ping affiche alors sa propre adresse) ou distante. */
    icmpError(run, N, item.p, 3, 1, {});
  }
}

/* ---------- Couche 2 : émission, commutation, réception ---------- */

function sendFrame(run, N, ifName, frame) {
  const I = N.ifaces.get(ifName);
  const pp = physOf(N, I);
  const phys = pp.phys;
  if (!phys) return;
  frame = Object.assign({}, frame);
  frame.src = frame.src || phys.mac;
  frame.vlan = pp.tag;
  frame.uid = frame.uid || newUid(run);
  frame.origin = frame.origin || frame.uid;
  frame.path = frame.path || [];
  const p = frame.ip || null;
  if (!phys.up) {
    run.ev({ noeud: N.id, interface: phys.name, type: 'jete', couche: 1, sens: p ? p.meta.sens : null, texte: 'L\'interface ' + phys.name + ' de ' + N.id + ' est désactivée : rien ne sort.', diag: diag.make('INTERFACE_DESACTIVEE', { noeud: N.id, interface: phys.name }) });
    return;
  }
  if (!phys.link) {
    run.ev({ noeud: N.id, interface: phys.name, type: 'jete', couche: 1, sens: p ? p.meta.sens : null, texte: 'L\'interface ' + phys.name + ' de ' + N.id + ' n\'est reliée à aucun lien.', paquet: snapshot(p, frame), diag: diag.make('LIEN_ABSENT', { noeud: N.id, interface: phys.name, sens: p ? p.meta.sens : null }) });
    return;
  }
  const peer = phys.link.peer;
  const fr = Object.assign({}, frame, { ip: p ? cpPkt(p) : null });
  delete fr.txSock;
  if (p) fr.ip.meta.uid = p.meta.uid;
  /* veth_xmit vérifie la trame contre la MTU de l'interface d'en face
   * (is_skb_forwardable) : trop grande, elle est jetée et l'émetteur reçoit
   * NET_XMIT_DROP, que sendmsg traduit en ENOBUFS. */
  if (p && frame.txSock && frame.txSock.onTxDrop && tooBigForRx(fr, peerRxMtu(run, peer))) frame.txSock.onTxDrop('ENOBUFS');
  run.ev({
    noeud: N.id, interface: phys.name, type: 'emission', couche: 2, sens: p ? p.meta.sens : null,
    texte: N.id + ' émet la trame sur ' + phys.name + (pp.tag !== null ? ' (étiquette VLAN ' + pp.tag + ')' : '') + ' vers ' + peer.node + ':' + peer.iface + '.',
    lien: phys.link.id, vers: { noeud: peer.node, interface: peer.iface }, paquet: snapshot(p, fr),
  });
  run.push(function () { frameArrive(run, peer.node, peer.iface, fr); });
}

function peerRxMtu(run, peer) {
  const M = nodeOf(run, peer.node);
  if (!M) return Infinity;
  if (!M.l3) { const P = M.ports.get(peer.iface); return P ? P.mtu : Infinity; }
  const J = M.ifaces.get(peer.iface);
  return J ? J.mtu : Infinity;
}

function frameArrive(run, nodeId, ifName, frame) {
  const M = nodeOf(run, nodeId);
  if (!M.l3) switchFrame(run, M, ifName, frame);
  else hostFrame(run, M, ifName, frame);
}

function frameL3Sizes(frame) {
  if (!frame.ip) return [28];
  return frame.ip.frag ? frame.ip.frag.sizes : [frame.ip.len];
}

/* Un récepteur Linux accepte une trame dont la charge dépasse sa MTU d'au plus
 * 4 octets (place d'une étiquette VLAN, is_skb_forwardable) ; au-delà il la jette. */
function tooBigForRx(frame, mtu) {
  return frameL3Sizes(frame).some(function (s) { return s > mtu + 4; });
}

function portCarries(P, vlan) {
  if (P.mode === 'access') return P.vlan === vlan;
  if (P.native === vlan) return true;
  return P.vlans === null ? true : P.vlans.has(vlan);
}

function switchFrame(run, SW, portName, frame) {
  const P = SW.ports.get(portName);
  const p = frame.ip;
  const sens = p ? p.meta.sens : null;
  if (tooBigForRx(frame, P.mtu)) {
    run.ev({ noeud: SW.id, interface: portName, type: 'jete', couche: 2, sens: sens, texte: SW.id + ' jette la trame sur ' + portName + ' : elle dépasse la MTU ' + P.mtu + ' du port.', paquet: snapshot(p, frame), diag: diag.make('TRAME_TROP_GRANDE', { noeud: SW.id, interface: portName, sens: sens }) });
    return;
  }
  let vlan;
  if (P.mode === 'access') {
    if (frame.vlan !== null && frame.vlan !== undefined && frame.vlan !== P.vlan) {
      run.ev({ noeud: SW.id, interface: portName, type: 'jete', couche: 2, sens: sens, texte: SW.id + ' jette sur le port d\'accès ' + portName + ' une trame étiquetée pour le VLAN ' + frame.vlan + ', qui n\'est pas le sien.', paquet: snapshot(p, frame), diag: diag.make('VLAN_DIFFERENT', { noeud: SW.id, interface: portName, sens: sens }) });
      return;
    }
    vlan = P.vlan;
  } else {
    if (frame.vlan === null || frame.vlan === undefined) {
      if (P.native === null) {
        run.ev({ noeud: SW.id, interface: portName, type: 'jete', couche: 2, sens: sens, texte: SW.id + ' jette une trame non étiquetée sur le trunk ' + portName + ', qui n\'a pas de VLAN natif.', diag: diag.make('VLAN_NATIF_DIFFERENT', { noeud: SW.id, interface: portName, sens: sens }) });
        return;
      }
      vlan = P.native;
    } else {
      vlan = frame.vlan;
      if (!portCarries(P, vlan)) {
        run.ev({ noeud: SW.id, interface: portName, type: 'jete', couche: 2, sens: sens, texte: SW.id + ' jette sur le trunk ' + portName + ' une trame du VLAN ' + vlan + ', absent de sa liste autorisée.', paquet: snapshot(p, frame), diag: diag.make('VLAN_NON_TRANSPORTE', { noeud: SW.id, interface: portName, sens: sens }) });
        return;
      }
    }
  }
  /* La boucle se constate après le filtrage d'entrée : un pont à vlan_filtering 1 (et la
   * liste autorisée d'un trunk) jette d'abord une trame d'un VLAN que le port d'arrivée ne
   * porte pas ; un VLAN retiré d'un seul bout d'un lien coupe donc déjà le cycle. */
  if (frame.path.indexOf(SW.id) >= 0) {
    run.ev({ noeud: SW.id, interface: portName, type: 'jete', couche: 2, sens: sens, texte: 'La trame revient sur ' + SW.id + ' par ' + portName + ' : les commutateurs forment une boucle. Sans arbre recouvrant, la diffusion tournerait sans fin et saturerait le réseau ; la simulation s\'arrête.', diag: diag.make('BOUCLE_L2', { noeud: SW.id, interface: portName, sens: sens }) });
    run.queue.length = 0;
    run.pendingArp.clear();
    run.pendingWg.clear();
    run.aborted = 'boucle-l2';
    return;
  }
  const fdb = macTable(run, SW);
  const now = nowS(run);
  fdb[vlan + '|' + frame.src] = { port: portName, at: now, vlan: vlan, mac: frame.src };
  const dst = fdb[vlan + '|' + frame.dst];
  const bcast = frame.dst === MAC_BCAST || isMulticastMac(frame.dst);
  let outs;
  let flood = false;
  if (!bcast && dst && now - dst.at <= SW.ageing) {
    if (dst.port === portName) {
      run.ev({ noeud: SW.id, interface: portName, type: 'filtre-l2', couche: 2, sens: sens, texte: SW.id + ' connaît ' + frame.dst + ' derrière le port d\'arrivée ' + portName + ' : il ne renvoie pas la trame.' });
      return;
    }
    outs = [dst.port];
  } else {
    flood = true;
    outs = Array.from(SW.ports.values()).filter(function (Q) { return Q.name !== portName && portCarries(Q, vlan); }).map(function (Q) { return Q.name; });
  }
  run.ev({
    noeud: SW.id, interface: portName, type: flood ? 'inondation' : 'commutation', couche: 2, sens: sens,
    texte: SW.id + ' apprend ' + frame.src + ' derrière ' + portName + ' (VLAN ' + vlan + ') ; ' + (flood ? (bcast ? 'trame de diffusion' : 'destination inconnue') + ' : il l\'inonde sur ' + (outs.length ? outs.join(', ') : 'aucun autre port') : 'il commute vers ' + outs[0]) + '.',
    paquet: snapshot(p, frame), table_mac: { vlan: vlan, mac: frame.src, port: portName },
  });
  for (const qn of outs) {
    const Q = SW.ports.get(qn);
    if (!Q.link) continue;
    const tag = Q.mode === 'access' ? null : (Q.native === vlan ? null : vlan);
    const fr = Object.assign({}, frame, { vlan: tag, path: frame.path.concat([SW.id]) });
    if (fr.ip) { fr.ip = cpPkt(frame.ip); fr.ip.meta.uid = frame.ip.meta.uid; }
    const peer = Q.link.peer;
    run.ev({ noeud: SW.id, interface: qn, type: 'emission', couche: 2, sens: sens, texte: SW.id + ' émet la trame sur ' + qn + (tag !== null ? ' (étiquette VLAN ' + tag + ')' : '') + ' vers ' + peer.node + ':' + peer.iface + '.', lien: Q.link.id, vers: { noeud: peer.node, interface: peer.iface }, paquet: snapshot(fr.ip, fr) });
    run.push(function () { frameArrive(run, peer.node, peer.iface, fr); });
  }
}

function macTable(run, SW) {
  const st = run.net.state.fdb;
  st[SW.id] = st[SW.id] || {};
  return st[SW.id];
}

function hostFrame(run, N, ifName, frame) {
  let I = N.ifaces.get(ifName);
  const p = frame.ip;
  const sens = p ? p.meta.sens : null;
  if (!I.up) return;
  if (tooBigForRx(frame, I.mtu)) {
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 2, sens: sens, texte: N.id + ' jette la trame reçue sur ' + ifName + ' : elle dépasse sa MTU ' + I.mtu + '.', paquet: snapshot(p, frame), diag: diag.make('TRAME_TROP_GRANDE', { noeud: N.id, interface: ifName, sens: sens }) });
    return;
  }
  if (frame.vlan !== null && frame.vlan !== undefined) {
    const sub = Array.from(N.ifaces.values()).find(function (J) { return J.kind === 'vlan' && J.parent === ifName && J.vlan === frame.vlan; });
    if (!sub || !sub.up) {
      run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 2, sens: sens, texte: N.id + ' reçoit sur ' + ifName + ' une trame du VLAN ' + frame.vlan + ' sans sous-interface pour ce VLAN : il la jette.', paquet: snapshot(p, frame), diag: diag.make('VLAN_INCONNU', { noeud: N.id, interface: ifName, sens: sens }) });
      return;
    }
    I = sub;
  }
  const myMac = physOf(N, I).phys.mac;
  if (frame.dst !== myMac && frame.dst !== MAC_BCAST && !isMulticastMac(frame.dst)) {
    run.ev({ noeud: N.id, interface: I.name, type: 'ignore', couche: 2, sens: sens, texte: N.id + ' ignore la trame : l\'adresse MAC de destination ' + frame.dst + ' n\'est pas la sienne.' });
    return;
  }
  if (frame.type === 'arp') { arpReceive(run, N, I, frame); return; }
  run.ev({ noeud: N.id, interface: I.name, type: 'reception', couche: 2, sens: sens, texte: N.id + ' reçoit la trame sur ' + I.name + ' et la passe à la couche réseau.', paquet: snapshot(p, frame) });
  ipReceive(run, N, I.name, p);
}

function arpReceive(run, N, I, frame) {
  const a = frame.arp;
  const cache = arpCache(run, N, I.name);
  const now = nowS(run);
  if (a.op === 'request') {
    const tn = ip.toInt(a.tpa);
    /* arp_ignore = 0 : le nœud répond pour toute adresse locale, quelle que soit
     * l'interface qui la porte (modèle d'hôte faible). */
    if (tn !== null && !isLoopbackNet(tn) && localIfaceOf(N, tn)) {
      /* Avant de répondre, le noyau route la requête comme un paquet de l'émetteur vers
       * la cible (arp_process → ip_route_input_noref) : une source que rp_filter refuse,
       * ou qui est l'une de nos adresses, ne reçoit aucune réponse et n'entre pas dans
       * le cache. */
      const v = a.spa && a.spa !== '0.0.0.0' ? srcValidate(N, I.name, a.spa, false) : null;
      if (v) {
        if (cache[a.spa] && cache[a.spa].state !== 'FAILED') cache[a.spa] = { mac: a.sha, state: cache[a.spa].state, at: now };
        const d = v.errno === 'EXDEV'
          ? diag.make('RP_FILTER', { noeud: N.id, interface: I.name, couche: 2 }, N.id + ' ne répond pas à la requête ARP « qui a ' + a.tpa + ' ? » envoyée depuis ' + a.spa + ' sur ' + I.name + ' : ' + rpWhy(N, v) + '.')
          : diag.make('SOURCE_MARTIENNE', { noeud: N.id, interface: I.name, couche: 2 }, N.id + ' ne répond pas à la requête ARP reçue sur ' + I.name + ' : l\'adresse de l\'émetteur, ' + a.spa + ', est l\'une des siennes.');
        run.ev({ noeud: N.id, interface: I.name, type: 'ignore', couche: 2, decision: 'DROP', texte: d.constat, diag: d });
        return;
      }
      cache[a.spa] = { mac: a.sha, state: 'STALE', at: now };
      const myMac = physOf(N, I).phys.mac;
      const reply = { src: myMac, dst: a.sha, type: 'arp', arp: { op: 'reply', sha: myMac, spa: a.tpa, tha: a.sha, tpa: a.spa } };
      run.ev({ noeud: N.id, interface: I.name, type: 'arp-reponse', couche: 2, texte: N.id + ' porte ' + a.tpa + ' : il note ' + a.spa + ' = ' + a.sha + ' et répond « ' + a.tpa + ' est à ' + myMac + ' ».', paquet: snapshot(null, reply) });
      sendFrame(run, N, I.name, reply);
    } else {
      if (cache[a.spa] && cache[a.spa].state !== 'FAILED') cache[a.spa] = { mac: a.sha, state: cache[a.spa].state, at: now };
      run.ev({ noeud: N.id, interface: I.name, type: 'ignore', couche: 2, texte: N.id + ' reçoit la requête ARP pour ' + a.tpa + ', qu\'il ne porte pas : il ne répond pas.' });
    }
    return;
  }
  /* Réponse : elle complète l'entrée en attente ; une deuxième réponse dans la seconde
   * ne remplace pas la première (locktime). */
  const key = N.id + '|' + I.name + '|' + a.spa;
  const pend = run.pendingArp.get(key);
  const prev = cache[a.spa];
  if (prev && prev.state === 'REACHABLE' && prev.mac !== a.sha && now - prev.at < 1) {
    run.ev({ noeud: N.id, interface: I.name, type: 'arp-conflit', couche: 2, texte: N.id + ' reçoit une deuxième réponse ARP pour ' + a.spa + ' depuis ' + a.sha + ' : deux machines portent cette adresse.', diag: diag.make('IP_DUPLIQUEE', { noeud: N.id, interface: I.name }) });
    return;
  }
  cache[a.spa] = { mac: a.sha, state: 'REACHABLE', at: now };
  run.ev({ noeud: N.id, interface: I.name, type: 'arp-appris', couche: 2, texte: N.id + ' apprend que ' + a.spa + ' est à ' + a.sha + '.', cache_arp: { ip: a.spa, mac: a.sha } });
  if (pend) {
    run.pendingArp.delete(key);
    for (const item of pend.pkts) sendFrame(run, N, I.name, { src: null, dst: a.sha, type: 'ipv4', ip: item.p });
  }
}

/* ---------- Couche 3 : réception, routage, transmission ---------- */

/* Validation de la source à l'entrée, comme fib_validate_source (net/ipv4/fib_frontend.c) :
 * une source qui est l'une de nos adresses est martienne (EINVAL) ; avec rp_filter, il
 * faut une route unicast vers la source (sinon EXDEV) et, en mode strict (1), que cette
 * route reparte par l'interface d'arrivée (sinon EXDEV). Le mode lâche (2) accepte une
 * route par n'importe quelle interface. Un paquet déchiffré par IPsec (secpath) échappe
 * à rp_filter. */
function srcValidate(N, ifName, src, secpath) {
  const sn = ip.toInt(src);
  if (sn === null) return { errno: 'EINVAL', raison: 'source-invalide', route: null };
  if (ifName !== 'lo' && localIfaceOf(N, sn)) return { errno: 'EINVAL', raison: 'source-locale', route: null };
  if (!N.rpFilter || secpath || ifName === 'lo') return null;
  const r = fibLookup(N, sn);
  if (!r || r.type !== 'unicast') return { errno: 'EXDEV', raison: 'pas-de-route', route: r || null };
  if (N.rpFilter === 1 && r.dev !== ifName) return { errno: 'EXDEV', raison: 'autre-interface', route: r };
  return null;
}

function rpWhy(N, v) {
  const r = v.route;
  const why = !r ? 'il n\'a aucune route vers cette source' : (r.type !== 'unicast' ? 'sa seule route vers cette source est de type ' + r.type : 'sa route vers cette source part par ' + r.dev);
  return why + ' (rp_filter = ' + N.rpFilter + ')';
}

function rpCheck(run, N, ifName, p) {
  if (!N.rpFilter || ifName === 'lo' || p.meta.secpath) return true;
  const v = srcValidate(N, ifName, p.src, false);
  if (!v || v.errno !== 'EXDEV') return true;
  const d = diag.make('RP_FILTER', { noeud: N.id, interface: ifName, sens: p.meta.sens }, N.id + ' jette le paquet venu de ' + p.src + ' par ' + ifName + ' : ' + rpWhy(N, v) + '.');
  run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
  return false;
}

function ipReceive(run, N, ifName, p) {
  p.meta.ct = null;
  const sn = ip.toInt(p.src);
  if (ifName !== 'lo' && sn !== null && localIfaceOf(N, sn) && !p.meta.decap) {
    const d = diag.make('SOURCE_MARTIENNE', { noeud: N.id, interface: ifName, sens: p.meta.sens }, N.id + ' reçoit sur ' + ifName + ' un paquet dont la source ' + p.src + ' est l\'une de ses adresses : il le jette.');
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
    return;
  }
  const dst0 = p.dst;
  const pre = nfHook(run, N, 'PREROUTING', p, { inIf: ifName });
  if (pre.verdict !== 'ACCEPT') return;
  const dn = ip.toInt(p.dst);
  if (isLoopbackNet(dn) && ifName !== 'lo') {
    const natted = dst0 !== p.dst;
    const d = diag.make(natted ? 'NAT_BOUCLAGE_MARTIEN' : 'SOURCE_MARTIENNE', { noeud: N.id, interface: ifName, sens: p.meta.sens }, N.id + ' jette un paquet venu de ' + ifName + ' à destination de la boucle locale ' + p.dst + ' (destination martienne).');
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
    return;
  }
  const bif = broadcastIface(N, dn);
  const local = ifName === 'lo' || !!localIfaceOf(N, dn) || !!bif;
  if (local) {
    if (!rpCheck(run, N, ifName, p)) return;
    if (dst0 !== p.dst) run.ev({ noeud: N.id, type: 'route', couche: 3, sens: p.meta.sens, texte: N.id + ' : après traduction, ' + p.dst + ' est une adresse locale.', paquet: snapshot(p) });
    const inp = nfHook(run, N, 'INPUT', p, { inIf: ifName });
    if (inp.verdict === 'REJECT') { doReject(run, N, p, inp, { inIf: ifName }); return; }
    if (inp.verdict !== 'ACCEPT') return;
    if (!ipsecInCheck(run, N, p, 'in', ifName)) return;
    p.meta.broadcast = !!bif;
    deliverLocal(run, N, ifName, p);
    return;
  }
  if (!N.ipForward) {
    const d = diag.make('IP_FORWARD_DESACTIVE', { noeud: N.id, interface: ifName, champ: 'ipForward', sens: p.meta.sens }, N.id + ' reçoit sur ' + ifName + ' un paquet pour ' + p.dst + ', qui n\'est pas à lui, et ip_forward vaut 0 : il le jette sans message.');
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, decision: 'DROP', texte: d.constat, paquet: snapshot(p), diag: d });
    return;
  }
  const r = fibLookup(N, dn);
  if (!r || r.type !== 'unicast') {
    const kind = !r ? 'none' : r.type;
    const code = { none: 'PAS_DE_ROUTE', unreachable: 'ROUTE_INJOIGNABLE', prohibit: 'ROUTE_INTERDITE', blackhole: 'ROUTE_TROU_NOIR' }[kind];
    let dcode = code;
    if (code === 'PAS_DE_ROUTE') {
      if (p.meta.sens === 'retour') dcode = 'PAS_DE_ROUTE_RETOUR';
      const cls = ip.classify(p.dst);
      const routerPrivate = Array.from(N.ifaces.values()).some(function (J) { return J.kind !== 'lo' && J.addrs.some(function (a) { return ip.isPrivate(a.ip) || ip.classify(a.ip).categorie === 'partagee-cgnat'; }); });
      if (cls && (cls.categorie === 'privee' || cls.categorie === 'partagee-cgnat') && !routerPrivate) dcode = 'NAT_ABSENT';
    }
    const d = diag.make(dcode, { noeud: N.id, interface: ifName, champ: r ? r.champ : 'routes', sens: p.meta.sens }, N.id + (r ? ' applique la route ' + routeDesc(r) : ' n\'a aucune route vers ' + p.dst) + (kind === 'blackhole' ? ' : le paquet disparaît sans message.' : ' : il renvoie une erreur ICMP à ' + p.src + '.'));
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, decision: 'DROP', texte: d.constat, route: r ? { to: r.to, type: r.type, champ: r.champ } : null, paquet: snapshot(p), diag: d });
    if (kind !== 'blackhole') icmpError(run, N, p, 3, { none: 0, unreachable: 1, prohibit: 13 }[kind], {});
    return;
  }
  if (!rpCheck(run, N, ifName, p)) return;
  const usesGw = !!(r.via && !r.gwLocal);
  const rt = { type: 'unicast', route: r, dev: r.dev, gateway: usesGw ? r.via : null, nhN: usesGw ? r.viaN : dn };
  ipForward(run, N, ifName, p, rt);
}

function ipForward(run, N, inIf, p, rt) {
  if (!ipsecInCheck(run, N, p, 'fwd', inIf)) return;
  if (p.ttl <= 1) {
    const seen = run.ttlSeen || (run.ttlSeen = {});
    const loop = p.meta.hops && p.meta.hops.filter(function (h) { return h === N.id; }).length > 1;
    const d = diag.make(loop ? 'BOUCLE_ROUTAGE' : 'TTL_EXPIRE', { noeud: N.id, interface: inIf, sens: p.meta.sens, champ: rt.route.champ }, N.id + ' reçoit le paquet avec un TTL de ' + p.ttl + ' : il le jette et renvoie « time exceeded » à ' + p.src + (loop ? ' ; le paquet est déjà passé plusieurs fois par ' + N.id + ', le chemin boucle' : '') + '.');
    seen[N.id] = true;
    run.ev({ noeud: N.id, interface: inIf, type: 'jete', couche: 3, sens: p.meta.sens, decision: 'DROP', texte: d.constat, paquet: snapshot(p), diag: d });
    icmpError(run, N, p, 11, 0, {});
    return;
  }
  const O = N.ifaces.get(rt.dev);
  const espMtu = ipsecInnerMtu(run, N, p);
  const mtu = espMtu !== null ? espMtu : effectiveMtu(run, N, O);
  if (p.df && Math.max.apply(null, p.frag ? p.frag.sizes : [p.len]) > mtu) {
    const d = diag.make('FRAGMENTATION_REQUISE', { noeud: N.id, interface: rt.dev, sens: p.meta.sens, couche: 3 }, N.id + ' doit envoyer ' + p.len + ' octets sur ' + rt.dev + ' (MTU ' + mtu + ') et le bit DF est levé : il renvoie « fragmentation needed » avec la MTU ' + mtu + '.');
    run.ev({ noeud: N.id, interface: rt.dev, type: 'jete', couche: 3, sens: p.meta.sens, decision: 'DROP', texte: d.constat, paquet: snapshot(p), diag: d });
    icmpError(run, N, p, 3, 4, { mtu: mtu });
    return;
  }
  p.ttl -= 1;
  p.meta.hops = (p.meta.hops || []).concat([N.id]);
  run.ev({
    noeud: N.id, interface: inIf, type: 'transmission', couche: 3, sens: p.meta.sens,
    texte: N.id + ' fait suivre le paquet pour ' + p.dst + ' : route ' + routeDesc(rt.route) + ', sortie ' + rt.dev + (rt.gateway ? ' vers ' + rt.gateway : '') + ', TTL ramené à ' + p.ttl + '.' + (rt.dev === inIf ? ' Il ressort par l\'interface d\'arrivée (le noyau enverrait aussi une redirection ICMP).' : ''),
    route: { to: rt.route.to, via: rt.gateway, dev: rt.dev, metric: rt.route.metric, champ: rt.route.champ }, paquet: snapshot(p),
  });
  const fwd = nfHook(run, N, 'FORWARD', p, { inIf: inIf, outIf: rt.dev, route: rt, outMtu: mtu });
  if (fwd.verdict === 'REJECT') { doReject(run, N, p, fwd, { inIf: inIf, outIf: rt.dev }); return; }
  if (fwd.verdict !== 'ACCEPT') return;
  finishOutput(run, N, p, rt, { inIf: inIf, forwarded: true });
}

function ipsecInCheck(run, N, p, dir, ifName) {
  if (!N.ipsec) return true;
  const pols = N.ipsec.policies.filter(function (x) { return x.dir === dir; }).sort(function (a, b) { return a.priority - b.priority || a.index - b.index; });
  const pol = pols.find(function (x) { return polMatches(x, p); }) || null;
  const sp = p.meta.secpath || null;
  if (!pol) {
    if (sp) {
      const d = diag.make('IPSEC_SANS_POLITIQUE', { noeud: N.id, interface: ifName, champ: 'ipsec.policies', sens: p.meta.sens }, N.id + ' jette le paquet déchiffré ' + p.src + ' > ' + p.dst + ' : aucune politique « ' + dir + ' » ne le couvre.');
      run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
      return false;
    }
    return true;
  }
  if (pol.action === 'block') {
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: N.id + ' jette le paquet : la politique IPsec « ' + dir + ' » le bloque.', paquet: snapshot(p) });
    return false;
  }
  if (pol.tmpl) {
    if (!sp || sp.src !== pol.tmpl.src || sp.dst !== pol.tmpl.dst) {
      const d = diag.make('IPSEC_EN_CLAIR_REFUSE', { noeud: N.id, interface: ifName, champ: 'ipsec.policies[' + pol.index + ']', sens: p.meta.sens }, N.id + ' jette ' + p.src + ' > ' + p.dst + ' : sa politique « ' + dir + ' » exige ESP' + (sp ? ' avec d\'autres extrémités' : ' et le paquet est arrivé en clair') + '.');
      run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
      return false;
    }
  }
  return true;
}

/* ---------- Livraison locale : ICMP, TCP, UDP, tunnels ---------- */

function deliverLocal(run, N, ifName, p) {
  if (run.rawCapture && run.rawCapture.node === N.id && p.meta.origin !== N.id) run.rawCapture.pkts.push(cpPkt(p));
  if (p.frag) {
    run.ev({ noeud: N.id, interface: ifName, type: 'reassemblage', couche: 3, sens: p.meta.sens, texte: N.id + ' réassemble les ' + p.frag.sizes.length + ' fragments en un paquet de ' + p.len + ' octets.', paquet: snapshot(p) });
    p.frag = null;
  }
  if (p.proto === 'icmp') return icmpReceive(run, N, ifName, p);
  if (p.proto === 'tcp') return tcpReceive(run, N, ifName, p);
  if (p.proto === 'udp') return udpReceive(run, N, ifName, p);
  if (p.proto === 'gre' || p.proto === 'ipip') return tunnelReceive(run, N, ifName, p);
  if (p.proto === 'esp') return espReceive(run, N, ifName, p);
  icmpError(run, N, p, 3, 2, {});
}

function findSocketForError(run, N, o) {
  for (const s of run.sockets) {
    if (s.node !== N.id || s.closed) continue;
    if (s.proto !== o.proto) continue;
    if (s.proto === 'icmp' && o.icmpId === s.id) return s;
    if ((s.proto === 'tcp' || s.proto === 'udp') && o.sport === s.lport && (s.raddr === null || (o.dst === s.raddr && o.dport === s.rport))) return s;
  }
  return null;
}

function icmpReceive(run, N, ifName, p) {
  const ic = p.icmp;
  if (ic.type === 8) {
    if (p.meta.broadcast) {
      run.ev({ noeud: N.id, interface: ifName, type: 'ignore', couche: 3, texte: N.id + ' ignore une requête echo envoyée en diffusion (icmp_echo_ignore_broadcasts = 1).' });
      return;
    }
    run.ev({ noeud: N.id, interface: ifName, type: 'livraison', couche: 3, sens: p.meta.sens, texte: N.id + ' reçoit la requête echo de ' + p.src + ' et répond.', paquet: snapshot(p) });
    const rep = mkPkt({ src: p.dst, dst: p.src, proto: 'icmp', len: p.len, ttl: 64, df: false, icmp: { type: 0, code: 0, id: ic.id, seq: ic.seq }, meta: { sens: 'retour', kernel: true, origin: N.id } });
    ipOutput(run, N, rep, { kernel: true });
    return;
  }
  if (ic.type === 0) {
    const s = run.sockets.find(function (x) { return x.node === N.id && x.proto === 'icmp' && x.id === ic.id && !x.closed; });
    run.ev({ noeud: N.id, interface: ifName, type: 'livraison', couche: 3, sens: p.meta.sens, texte: N.id + ' reçoit la réponse echo de ' + p.src + ' (TTL ' + p.ttl + ').', paquet: snapshot(p) });
    if (s && s.onPacket) s.onPacket(p);
    return;
  }
  if (isIcmpError(ic.type)) {
    const o = ic.orig;
    if (ic.type === 3 && ic.code === 4 && ic.mtu) {
      const st = run.net.state.pmtu;
      st[N.id] = st[N.id] || {};
      const m = Math.max(MIN_PMTU, ic.mtu);
      st[N.id][o.dst] = { mtu: m, expires: nowS(run) + PMTU_EXPIRES };
      run.ev({ noeud: N.id, type: 'pmtu', couche: 3, sens: p.meta.sens, texte: N.id + ' retient une MTU de chemin de ' + m + ' vers ' + o.dst + ' pendant ' + PMTU_EXPIRES + ' s.' });
    }
    const s = findSocketForError(run, N, o);
    run.ev({ noeud: N.id, interface: ifName, type: 'livraison', couche: 3, sens: p.meta.sens, texte: N.id + ' reçoit de ' + p.src + ' le message ICMP « ' + icmpLabel(ic.type, ic.code, ic.mtu) + ' » à propos de son paquet vers ' + o.dst + '.', paquet: snapshot(p) });
    if (s && s.onError) s.onError(p);
    else if (o.proto === 'gre' || o.proto === 'ipip' || o.proto === 'udp') tunnelIcmp(run, N, p);
    return;
  }
}

function tunnelIcmp() {
  /* GRE et IPIP en TTL hérité ignorent « time exceeded » (ipgre_err) ; WireGuard ignore
   * les erreurs ICMP sur sa socket UDP. La MTU de chemin est déjà mémorisée plus haut. */
}

function listenerFor(N, proto, port, dst) {
  let other = null;
  let failed = null;
  for (const s of N.services) {
    if (s.proto !== proto || s.port !== port) continue;
    if (s.failed) { failed = failed || s; continue; }
    if (bindAny(s.bind) || s.bind === dst) return { svc: s };
    other = s;
  }
  return { svc: null, other: other, failed: other ? null : failed };
}

/* Diagnostic d'un port sans écoute : service lié ailleurs, service qui n'a pas pu
 * démarrer (bind refusé), ou aucun service. */
function closedPortDiag(N, ifName, p, L, port, proto) {
  const loc = { noeud: N.id, interface: ifName, champ: 'services', sens: p.meta.sens, couche: 4 };
  const tail = proto === 'tcp' ? ', le noyau répond par un RST.' : ', il renvoie « port unreachable ».';
  const what = proto === 'tcp' ? ' reçoit un SYN pour le port ' : ' reçoit un datagramme UDP pour le port ';
  if (L.other) return diag.make('ECOUTE_RESTREINTE', loc, N.id + what + port + (proto === 'tcp' ? ' : un service écoute sur ce port mais seulement sur ' + L.other.bind + ', pas sur ' + p.dst : ' : le service n\'écoute que sur ' + L.other.bind) + tail);
  if (L.failed) return diag.make('PORT_FERME', Object.assign(loc, { champ: 'services[' + L.failed.index + '].bind' }), N.id + what + port + ' : le service « ' + L.failed.label + ' » n\'écoute pas, car ' + L.failed.failMsg + tail);
  return diag.make('PORT_FERME', loc, N.id + what + port + ' : aucun service n\'écoute' + tail);
}

function tcpReceive(run, N, ifName, p) {
  const t = p.tcp;
  /* Socket cliente de cette opération ? */
  const cli = run.sockets.find(function (s) { return s.node === N.id && s.proto === 'tcp' && s.lport === t.dport && !s.closed && s.role === 'client'; });
  if (cli) {
    if (p.src === cli.raddr && t.sport === cli.rport) {
      cli.onPacket(p);
      return;
    }
    if (t.flags === 'SA') {
      const d = diag.make('TCP_REPONSE_INATTENDUE', { noeud: N.id, interface: ifName, sens: 'retour', couche: 4 }, N.id + ' attend une réponse de ' + cli.raddr + ':' + cli.rport + ' et reçoit un SYN-ACK de ' + p.src + ':' + t.sport + ' : aucune socket ne correspond, il répond par un RST.');
      run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 4, sens: 'retour', texte: d.constat, paquet: snapshot(p), diag: d });
      cli.wrongReply = true;
    }
  }
  const srv = run.sockets.find(function (s) { return s.node === N.id && s.proto === 'tcp' && s.role === 'server' && s.lport === t.dport && s.laddr === p.dst && s.raddr === p.src && s.rport === t.sport && !s.closed; });
  if (srv) {
    if (t.flags.indexOf('R') >= 0) { srv.closed = true; return; }
    srv.onPacket(p);
    return;
  }
  if (t.flags.indexOf('R') >= 0) return;
  if (t.flags === 'S') {
    const L = listenerFor(N, 'tcp', t.dport, p.dst);
    if (L.svc) {
      const mss = synMss(run, N, p.src);
      run.ev({ noeud: N.id, interface: ifName, type: 'livraison', couche: 4, sens: p.meta.sens, texte: N.id + ' : le service « ' + L.svc.label + ' » écoute sur ' + L.svc.bind + ':' + t.dport + ', le noyau répond SYN-ACK.', paquet: snapshot(p) });
      const conn = { node: N.id, proto: 'tcp', role: 'server', lport: t.dport, laddr: p.dst, raddr: p.src, rport: t.sport, svc: L.svc, state: 'SYN_RECV', peerMss: t.mss || 536, mss: mss, closed: false, synUid: p.meta.uid };
      const sendSa = function () {
        const sa = mkPkt({ src: conn.laddr, dst: conn.raddr, proto: 'tcp', len: TCP_SYN_LEN, ttl: 64, df: true, tcp: { sport: conn.lport, dport: conn.rport, flags: 'SA', mss: mss }, meta: { sens: 'retour', origin: N.id } });
        ipOutput(run, N, sa, { kernel: false });
      };
      conn.onPacket = function (q) {
        const qf = q.tcp.flags;
        /* SYN réémis par le client alors que la demi-connexion attend son ACK :
         * tcp_check_req renvoie le SYN-ACK (inet_rtx_syn_ack). */
        if (qf === 'S' && conn.state === 'SYN_RECV') {
          run.ev({ noeud: N.id, interface: ifName, type: 'livraison', couche: 4, sens: q.meta.sens, texte: N.id + ' reçoit de nouveau le SYN de ' + conn.raddr + ':' + conn.rport + ' sans avoir vu l\'ACK : il réémet son SYN-ACK.', paquet: snapshot(q) });
          sendSa();
          return;
        }
        /* Fermeture : le service ferme dès qu'il lit la fin du flux, le noyau joint son FIN
         * à l'ACK du FIN reçu (un seul segment FIN-ACK), puis attend le dernier ACK. */
        if (qf.indexOf('F') >= 0 && conn.state === 'ESTABLISHED') {
          conn.state = 'LAST_ACK';
          run.ev({ noeud: N.id, type: 'envoi', couche: 4, sens: 'retour', texte: N.id + ' reçoit le FIN de ' + conn.raddr + ':' + conn.rport + ' ; le service ferme à son tour : FIN-ACK.', paquet: snapshot(q) });
          const fa = mkPkt({ src: conn.laddr, dst: conn.raddr, proto: 'tcp', len: TCP_ACK_LEN, ttl: 64, df: true, tcp: { sport: conn.lport, dport: conn.rport, flags: 'FA' }, meta: { sens: 'retour', origin: N.id } });
          ipOutput(run, N, fa, { kernel: false });
          return;
        }
        if (conn.state === 'LAST_ACK' && qf.indexOf('A') >= 0 && qf.indexOf('F') < 0) {
          conn.state = 'CLOSED';
          conn.closed = true;
          return;
        }
        if (qf.indexOf('A') >= 0 && conn.state === 'SYN_RECV') {
          conn.state = 'ESTABLISHED';
          run.accepted.push({ noeud: N.id, service: L.svc.label, svc: L.svc, local: conn.laddr + ':' + conn.lport, pair: conn.raddr + ':' + conn.rport, conn: conn });
          run.ev({ noeud: N.id, type: 'connexion', couche: 4, sens: q.meta.sens, texte: N.id + ' : connexion établie avec ' + conn.raddr + ':' + conn.rport + ' (c\'est l\'adresse que le serveur voit).' });
        }
        if (q.tcp.bytes && conn.onData) conn.onData(q);
      };
      run.sockets.push(conn);
      sendSa();
      return;
    }
    const d = closedPortDiag(N, ifName, p, L, t.dport, 'tcp');
    run.ev({ noeud: N.id, interface: ifName, type: 'refus', couche: 4, sens: p.meta.sens, decision: 'RST', texte: d.constat, paquet: snapshot(p), diag: d });
    const rst = mkPkt({ src: p.dst, dst: p.src, proto: 'tcp', len: TCP_RST_LEN, ttl: 64, df: true, tcp: { sport: t.dport, dport: t.sport, flags: 'RA' }, meta: { sens: 'retour', kernel: true, origin: N.id } });
    ipOutput(run, N, rst, { kernel: true });
    return;
  }
  run.ev({ noeud: N.id, interface: ifName, type: 'refus', couche: 4, sens: p.meta.sens, texte: N.id + ' reçoit un segment ' + tcpFlagsLabel(t.flags) + ' hors de toute connexion : il répond par un RST.', paquet: snapshot(p) });
  const rst = mkPkt({ src: p.dst, dst: p.src, proto: 'tcp', len: TCP_RST_LEN, ttl: 64, df: true, tcp: { sport: t.dport, dport: t.sport, flags: 'R' }, meta: { sens: p.meta.sens === 'aller' ? 'retour' : 'aller', kernel: true, origin: N.id } });
  ipOutput(run, N, rst, { kernel: true });
}

function synMss(run, N, dst) {
  const rt = routeOutput(N, dst);
  if (rt.error || rt.type === 'local') return 65495;
  const I = N.ifaces.get(rt.dev);
  return (I ? effectiveMtu(run, N, I) : 1500) - 40;
}

function udpReceive(run, N, ifName, p) {
  const u = p.udp;
  const cli = run.sockets.find(function (s) { return s.node === N.id && s.proto === 'udp' && s.lport === u.dport && !s.closed; });
  if (cli) {
    if (cli.expectFrom && p.src !== cli.expectFrom) {
      const d = diag.make('TCP_REPONSE_INATTENDUE', { noeud: N.id, interface: ifName, sens: 'retour', couche: 4 }, N.id + ' attend une réponse de ' + cli.expectFrom + ' et la reçoit de ' + p.src + ' : il l\'ignore.');
      run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 4, sens: 'retour', texte: d.constat, paquet: snapshot(p), diag: d });
      return;
    }
    cli.onPacket(p);
    return;
  }
  for (const I of N.ifaces.values()) {
    if (I.kind === 'wireguard' && I.up && I.wg && I.wg.listenPort === u.dport) {
      wgReceive(run, N, I, p);
      return;
    }
  }
  const L = listenerFor(N, 'udp', u.dport, p.dst);
  if (L.svc) {
    const s = L.svc;
    run.ev({ noeud: N.id, interface: ifName, type: 'livraison', couche: 4, sens: p.meta.sens, texte: N.id + ' remet le datagramme au service « ' + s.label + ' » (' + s.bind + ':' + u.dport + ').', paquet: snapshot(p) });
    run.inbox.push({ node: N.id, svc: s, pkt: p });
    if (s.type === 'dns') { dnsServe(run, N, s, p); return; }
    if (s.app === 'echo' || s.type === 'echo') {
      const rep = mkPkt({ src: p.dst, dst: p.src, proto: 'udp', len: p.len, ttl: 64, udp: { sport: u.dport, dport: u.sport }, meta: { sens: 'retour', origin: N.id } });
      ipOutput(run, N, rep, {});
    }
    return;
  }
  if (p.meta.broadcast) return;
  const d = closedPortDiag(N, ifName, p, L, u.dport, 'udp');
  run.ev({ noeud: N.id, interface: ifName, type: 'refus', couche: 4, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
  icmpError(run, N, p, 3, 3, {});
}

/* ---------- Tunnels GRE et IPIP ---------- */

function pathMtuTo(run, N, dst) {
  const rt = routeOutput(N, dst);
  if (rt.error || rt.type === 'local') return 65535;
  return pmtuOf(run, N, dst, rt.dev);
}

/* Contrôle de taille avant encapsulation : si le paquet intérieur, surcoût compris,
 * dépasse la MTU du chemin vers l'autre extrémité, il est refusé (DF) par un ICMP
 * « fragmentation needed » qui annonce la MTU utile, ou fragmenté (sans DF). */
function tunnelSizeCheck(run, N, I, inner, innerMtu, label) {
  if (inner.len <= innerMtu) return true;
  if (inner.df) {
    const d = diag.make('TUNNEL_MTU', { noeud: N.id, interface: I ? I.name : null, sens: inner.meta.sens }, N.id + ' : le paquet de ' + inner.len + ' octets ne tient pas dans ' + label + ' (au plus ' + innerMtu + ' octets intérieurs sur ce chemin) et DF est levé.');
    run.ev({ noeud: N.id, interface: I ? I.name : null, type: 'jete', couche: 'tunnel', sens: inner.meta.sens, texte: d.constat, paquet: snapshot(inner), diag: d });
    icmpError(run, N, inner, 3, 4, { mtu: innerMtu });
    return false;
  }
  fragmentPkt(run, N, inner, innerMtu, I ? I.name : label);
  return true;
}

function greOutput(run, N, I, inner) {
  const over = I.kind === 'gre' ? 24 : 20;
  if (!I.tunnel.remote) return;
  const innerMtu = pathMtuTo(run, N, I.tunnel.remote) - over;
  if (!tunnelSizeCheck(run, N, I, inner, innerMtu, 'le tunnel ' + I.name)) return;
  const outer = mkPkt({
    src: I.tunnel.local, dst: I.tunnel.remote, proto: I.kind === 'gre' ? 'gre' : 'ipip',
    ttl: I.tunnel.ttl || inner.ttl, df: true, len: inner.len + over, inner: inner,
    meta: { sens: inner.meta.sens, origin: N.id, encap: I.name, kernel: true },
  });
  run.ev({ noeud: N.id, interface: I.name, type: 'encapsulation', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' encapsule le paquet dans ' + (I.kind === 'gre' ? 'GRE' : 'IPIP') + ' (' + over + ' octets de plus) : extérieur ' + (I.tunnel.local || '(source choisie par la route)') + ' > ' + I.tunnel.remote + ', TTL ' + (I.tunnel.ttl ? 'fixe ' + I.tunnel.ttl : 'hérité ' + inner.ttl) + ', DF levé.', paquet: snapshot(outer) });
  ipOutput(run, N, outer, { kernel: true, noMtuCheck: true });
}

function tunnelReceive(run, N, ifName, p) {
  const kind = p.proto;
  const T = Array.from(N.ifaces.values()).find(function (I) {
    return I.kind === kind && I.up && I.tunnel && I.tunnel.remote === p.src && (!I.tunnel.local || I.tunnel.local === p.dst);
  });
  if (!T) {
    const any = Array.from(N.ifaces.values()).some(function (I) { return I.kind === kind; });
    const d = diag.make('TUNNEL_SANS_INTERFACE', { noeud: N.id, interface: ifName, sens: p.meta.sens }, N.id + ' reçoit un paquet ' + kind.toUpperCase() + ' de ' + p.src + ' qu\'aucun de ses tunnels n\'attend.');
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 3, sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
    icmpError(run, N, p, 3, any ? 3 : 2, {});
    return;
  }
  const inner = p.inner;
  inner.meta = Object.assign({}, inner.meta, { decap: true, uid: inner.meta.uid || newUid(run) });
  run.ev({ noeud: N.id, interface: T.name, type: 'decapsulation', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' décapsule le paquet ' + kind.toUpperCase() + ' : le paquet intérieur ' + inner.src + ' > ' + inner.dst + ' arrive sur ' + T.name + '.', paquet: snapshot(inner) });
  ipReceive(run, N, T.name, inner);
}

/* ---------- WireGuard ---------- */

function wgState(run, N, I, peer) {
  const st = run.net.state.wg;
  const k = N.id + '/' + I.name + '/' + peer.publicKey;
  if (!st[k]) st[k] = { endpoint: peer.endpoint ? { ip: peer.endpoint.ip, port: peer.endpoint.port } : null, session: null, counter: 0 };
  return st[k];
}

function wgPeerForAddr(I, addr) {
  let best = null;
  let bestLen = -1;
  for (const pe of I.wg.peers) {
    for (const c of pe.allowedIPs) {
      if (ip.contains(c.cidr, addr) && c.prefix > bestLen) { best = pe; bestLen = c.prefix; }
    }
  }
  return best;
}

/* Taille sur le fil d'un paquet de données WireGuard : IP extérieur (20 ou 40) + UDP 8
 * + en-tête 16 (type, index, compteur) + paquet intérieur bourré à un multiple de 16
 * sans dépasser la MTU de l'interface + étiquette Poly1305 16. */
function wgWireLen(innerLen, mtu, underlay) {
  const padded = Math.min(mtu, Math.ceil(innerLen / 16) * 16);
  return { total: (underlay === 6 ? 40 : 20) + 8 + 16 + Math.max(padded, innerLen) + 16, pad: Math.max(0, padded - innerLen) };
}

NetSim.tunnels = {
  surcout: { gre: 24, ipip: 20, wireguard_ipv4: 60, wireguard_ipv6: 80 },
  mtuParDefaut: { gre: 1476, ipip: 1480, wireguard: 1420 },
  /* Taille sur le fil d'un paquet intérieur dans WireGuard (bourrage compris). */
  wireguard: function (innerLen, mtu, underlay) { return wgWireLen(innerLen, mtu || 1420, underlay === 6 ? 6 : 4); },
  /* Taille d'un paquet ESP en mode tunnel (AES-GCM : IV 8, bloc 4, ICV 16 par défaut). */
  esp: function (innerLen, o) {
    o = o || {};
    const iv = o.ivLen === undefined ? 8 : o.ivLen;
    const blk = o.blockSize === undefined ? 4 : o.blockSize;
    const icv = o.icvLen === undefined ? 16 : o.icvLen;
    const pad = (blk - ((innerLen + 2) % blk)) % blk;
    return { total: 20 + 8 + iv + innerLen + pad + 2 + icv, bourrage: pad };
  },
};

function wgOutput(run, N, I, inner, ctx) {
  const peer = wgPeerForAddr(I, inner.dst);
  const local = inner.meta.origin === N.id;
  if (!peer) {
    const d = diag.make('WG_PAS_DE_PAIR', { noeud: N.id, interface: I.name, champ: 'peers[].allowedIPs', sens: inner.meta.sens }, N.id + ' route ' + inner.dst + ' vers ' + I.name + ' mais aucun pair n\'a cette adresse dans ses AllowedIPs : le paquet est jeté.');
    run.ev({ noeud: N.id, interface: I.name, type: 'jete', couche: 'tunnel', sens: inner.meta.sens, texte: d.constat, paquet: snapshot(inner), diag: d });
    if (local && ctx.sock && ctx.sock.onLocalError) ctx.sock.onLocalError('ENOKEY', inner);
    icmpError(run, N, inner, 3, 1, {});
    return;
  }
  const st = wgState(run, N, I, peer);
  if (!st.endpoint) {
    const d = diag.make('WG_SANS_ENDPOINT', { noeud: N.id, interface: I.name, pair: peer.label, champ: 'peers[' + peer.index + '].endpoint', sens: inner.meta.sens }, N.id + ' doit envoyer à ' + peer.label + ' mais ne connaît aucune adresse de contact pour ce pair.');
    run.ev({ noeud: N.id, interface: I.name, type: 'jete', couche: 'tunnel', sens: inner.meta.sens, texte: d.constat, paquet: snapshot(inner), diag: d });
    if (local && ctx.sock && ctx.sock.onLocalError) ctx.sock.onLocalError('EDESTADDRREQ', inner);
    icmpError(run, N, inner, 3, 1, {});
    return;
  }
  if (!st.session || nowS(run) - st.session.at > 180) {
    const key = N.id + '/' + I.name + '/' + peer.publicKey;
    let pend = run.pendingWg.get(key);
    if (!pend) {
      pend = { node: N.id, iface: I.name, peer: peer.publicKey, pkts: [], key: key, at: run.clock + WG_REKEY_TIMEOUT_MS };
      run.pendingWg.set(key, pend);
      pend.pkts.push(inner);
      const init = mkPkt({
        src: null, dst: st.endpoint.ip, proto: 'udp', len: 20 + 8 + 148, ttl: 64, df: false,
        udp: { sport: I.wg.listenPort || 51820, dport: st.endpoint.port },
        app: { kind: 'wg', type: 'initiation', sender: I.wg.key, to: peer.publicKey },
        meta: { sens: inner.meta.sens, origin: N.id, kernel: true },
      });
      run.ev({ noeud: N.id, interface: I.name, type: 'wg-poignee', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' n\'a pas de session avec le pair ' + peer.label + ' : il met le paquet en attente et envoie une initiation de poignée de main (148 octets UDP) à ' + st.endpoint.ip + ':' + st.endpoint.port + '.', paquet: snapshot(init) });
      ipOutput(run, N, init, { kernel: true });
    } else {
      pend.pkts.push(inner);
    }
    return;
  }
  wgSendData(run, N, I, peer, st, inner);
}

function wgSendData(run, N, I, peer, st, inner) {
  const w = wgWireLen(inner.len, I.mtu, 4);
  st.counter += 1;
  const outer = mkPkt({
    src: st.localAddr || null, dst: st.endpoint.ip, proto: 'udp', len: w.total, ttl: 64, df: false,
    udp: { sport: I.wg.listenPort || 51820, dport: st.endpoint.port },
    app: { kind: 'wg', type: 'data', sender: I.wg.key, counter: st.counter - 1, pad: w.pad },
    inner: inner, meta: { sens: inner.meta.sens, origin: N.id, kernel: true, encap: I.name },
  });
  run.ev({ noeud: N.id, interface: I.name, type: 'encapsulation', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' chiffre le paquet pour le pair ' + peer.label + ' (AllowedIPs) : ' + inner.len + ' octets intérieurs, ' + w.pad + ' octets de bourrage, ' + w.total + ' octets sur le fil (UDP vers ' + st.endpoint.ip + ':' + st.endpoint.port + ').', paquet: snapshot(outer) });
  ipOutput(run, N, outer, { kernel: true });
}

function wgReceive(run, N, I, p) {
  const a = p.app;
  if (!a || a.kind !== 'wg') return;
  if (a.type === 'initiation') {
    const peer = I.wg.peers.find(function (x) { return x.publicKey === a.sender; });
    if (!peer || a.to !== I.wg.key) {
      const d = diag.make('WG_PAIR_INCONNU', { noeud: N.id, interface: I.name, champ: 'peers', sens: p.meta.sens }, N.id + ' reçoit une initiation de poignée de main signée par la clé « ' + a.sender + ' »' + (a.to !== I.wg.key ? ', adressée à la clé « ' + a.to + ' » qui n\'est pas la sienne' : ', qu\'aucun de ses pairs ne porte') + ' : il l\'ignore sans répondre.');
      run.ev({ noeud: N.id, interface: I.name, type: 'jete', couche: 'tunnel', sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
      return;
    }
    const st = wgState(run, N, I, peer);
    st.endpoint = { ip: p.src, port: p.udp.sport };
    st.localAddr = p.dst;
    st.session = { at: nowS(run) };
    run.ev({ noeud: N.id, interface: I.name, type: 'wg-poignee', couche: 'tunnel', sens: p.meta.sens, texte: N.id + ' reconnaît la clé de ' + peer.label + ', note son adresse de contact ' + p.src + ':' + p.udp.sport + ' et répond (92 octets UDP).', paquet: snapshot(p) });
    const resp = mkPkt({
      src: p.dst, dst: p.src, proto: 'udp', len: 20 + 8 + 92, ttl: 64, df: false,
      udp: { sport: p.udp.dport, dport: p.udp.sport }, app: { kind: 'wg', type: 'response', sender: I.wg.key, to: a.sender },
      meta: { sens: p.meta.sens === 'aller' ? 'retour' : 'aller', origin: N.id, kernel: true },
    });
    ipOutput(run, N, resp, { kernel: true });
    return;
  }
  if (a.type === 'response') {
    const peer = I.wg.peers.find(function (x) { return x.publicKey === a.sender; });
    if (!peer || a.to !== I.wg.key) return;
    const st = wgState(run, N, I, peer);
    st.endpoint = { ip: p.src, port: p.udp.sport };
    st.localAddr = p.dst;
    st.session = { at: nowS(run) };
    const key = N.id + '/' + I.name + '/' + peer.publicKey;
    const pend = run.pendingWg.get(key);
    run.pendingWg.delete(key);
    run.ev({ noeud: N.id, interface: I.name, type: 'wg-poignee', couche: 'tunnel', sens: p.meta.sens, texte: N.id + ' reçoit la réponse de ' + peer.label + ' : la session est établie, les paquets en attente partent.', paquet: snapshot(p) });
    if (pend) for (const inner of pend.pkts) wgSendData(run, N, I, peer, st, inner);
    return;
  }
  if (a.type === 'data') {
    const peer = I.wg.peers.find(function (x) { return x.publicKey === a.sender; });
    const st = peer ? wgState(run, N, I, peer) : null;
    if (!peer || !st.session) {
      run.ev({ noeud: N.id, interface: I.name, type: 'jete', couche: 'tunnel', sens: p.meta.sens, texte: N.id + ' reçoit des données WireGuard sans session correspondante : il les jette.', paquet: snapshot(p) });
      return;
    }
    st.endpoint = { ip: p.src, port: p.udp.sport };
    st.localAddr = p.dst;
    const inner = p.inner;
    const owner = wgPeerForAddr(I, inner.src);
    if (owner !== peer) {
      const d = diag.make('WG_SOURCE_NON_AUTORISEE', { noeud: N.id, interface: I.name, pair: peer.label, champ: 'peers[' + peer.index + '].allowedIPs', sens: inner.meta.sens }, N.id + ' déchiffre un paquet de ' + inner.src + ' venu de ' + peer.label + ', mais cette source n\'est pas dans les AllowedIPs de ce pair : il le jette.');
      run.ev({ noeud: N.id, interface: I.name, type: 'jete', couche: 'tunnel', sens: inner.meta.sens, texte: d.constat, paquet: snapshot(inner), diag: d });
      return;
    }
    inner.meta = Object.assign({}, inner.meta, { decap: true, uid: inner.meta.uid || newUid(run) });
    run.ev({ noeud: N.id, interface: I.name, type: 'decapsulation', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' déchiffre le paquet de ' + peer.label + ' : ' + inner.src + ' > ' + inner.dst + ' arrive sur ' + I.name + '.', paquet: snapshot(inner) });
    ipReceive(run, N, I.name, inner);
  }
}

function wgHandshakeTimeout(run, pend) {
  const N = nodeOf(run, pend.node);
  const I = N.ifaces.get(pend.iface);
  const peer = I.wg.peers.find(function (x) { return x.publicKey === pend.peer; });
  const d = diag.make('WG_POIGNEE_SANS_REPONSE', { noeud: N.id, interface: I.name, pair: peer ? peer.label : pend.peer, sens: pend.pkts[0].meta.sens }, N.id + ' n\'a reçu aucune réponse à sa poignée de main vers ' + (peer ? peer.label : pend.peer) + ' : les paquets en attente sont perdus.');
  run.ev({ noeud: N.id, interface: I.name, type: 'wg-echec', couche: 'tunnel', sens: d.sens, texte: d.constat, diag: d });
}

/* ---------- IPsec ESP en mode tunnel ---------- */

function espOutput(run, N, inner, pol, ctx) {
  const t = pol.tmpl;
  const sa = N.ipsec.states.find(function (s) { return s.src === t.src && s.dst === t.dst && s.proto === (t.proto || 'esp') && s.mode === (t.mode || 'tunnel'); });
  if (!sa) {
    const d = diag.make('IPSEC_SANS_SA', { noeud: N.id, champ: 'ipsec.states', sens: inner.meta.sens }, N.id + ' doit chiffrer ' + inner.src + ' > ' + inner.dst + ' vers ' + t.dst + ' (politique ' + pol.index + ') mais aucune SA ne correspond : le paquet est jeté.');
    run.ev({ noeud: N.id, type: 'jete', couche: 'tunnel', sens: inner.meta.sens, texte: d.constat, paquet: snapshot(inner), diag: d });
    if (ctx && ctx.sock && ctx.sock.onLocalError) ctx.sock.onLocalError('EAGAIN', inner);
    return;
  }
  if (!tunnelSizeCheck(run, N, null, inner, espInnerMtuFor(sa, pathMtuTo(run, N, t.dst)), 'ESP vers ' + t.dst)) return;
  const pad = (sa.blockSize - ((inner.len + 2) % sa.blockSize)) % sa.blockSize;
  const st = run.net.state.esp;
  st[sa.spi] = (st[sa.spi] || 0) + 1;
  const outer = mkPkt({
    src: t.src, dst: t.dst, proto: 'esp', ttl: 64, df: !!inner.df,
    len: 20 + 8 + sa.ivLen + inner.len + pad + 2 + sa.icvLen,
    esp: { spi: sa.spi, seq: st[sa.spi], ivLen: sa.ivLen, pad: pad, icvLen: sa.icvLen },
    inner: inner, meta: { sens: inner.meta.sens, origin: N.id, kernel: true },
  });
  run.ev({ noeud: N.id, type: 'encapsulation', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' chiffre ' + inner.src + ' > ' + inner.dst + ' en ESP mode tunnel (SPI ' + sa.spi + ') : extérieur ' + t.src + ' > ' + t.dst + ', ' + outer.len + ' octets.', paquet: snapshot(outer) });
  ipOutput(run, N, outer, { kernel: true, noMtuCheck: true });
}

/* MTU utile d'une SA ESP en mode tunnel (esp4_get_mtu) : en-tête 20 + 8 + IV et ICV
 * retirés, arrondi au bloc aligné sur 4, moins les deux octets de queue. */
function espInnerMtuFor(sa, pathMtu) {
  const blk = Math.ceil(sa.blockSize / 4) * 4;
  return ((pathMtu - (20 + 8 + sa.ivLen) - sa.icvLen) & ~(blk - 1)) - 2;
}

function ipsecInnerMtu(run, N, p) {
  const pol = ipsecOutPolicy(N, p);
  if (!pol || !pol.tmpl) return null;
  const sa = N.ipsec.states.find(function (s) { return s.src === pol.tmpl.src && s.dst === pol.tmpl.dst; });
  if (!sa) return null;
  return espInnerMtuFor(sa, pathMtuTo(run, N, pol.tmpl.dst));
}

function espReceive(run, N, ifName, p) {
  const sa = N.ipsec && N.ipsec.states.find(function (s) { return s.dst === p.dst && s.spi === p.esp.spi; });
  if (!sa) {
    const d = diag.make('IPSEC_SANS_SA', { noeud: N.id, interface: ifName, champ: 'ipsec.states', sens: p.meta.sens }, N.id + ' reçoit un paquet ESP (SPI ' + p.esp.spi + ') sans SA entrante correspondante : il le jette.');
    run.ev({ noeud: N.id, interface: ifName, type: 'jete', couche: 'tunnel', sens: p.meta.sens, texte: d.constat, paquet: snapshot(p), diag: d });
    return;
  }
  const inner = p.inner;
  inner.meta = Object.assign({}, inner.meta, { decap: true, secpath: { src: sa.src, dst: sa.dst, spi: sa.spi }, uid: inner.meta.uid || newUid(run) });
  run.ev({ noeud: N.id, interface: ifName, type: 'decapsulation', couche: 'tunnel', sens: inner.meta.sens, texte: N.id + ' déchiffre le paquet ESP (SPI ' + sa.spi + ') : ' + inner.src + ' > ' + inner.dst + ' repasse dans la pile IP par ' + ifName + ', où une capture le voit en clair.', paquet: snapshot(inner) });
  run.push(function () { ipReceive(run, N, ifName, inner); });
}

/* ======================================================================
 * 8. Réseau simulé : objet Net et opérations (ping, traceroute, TCP, UDP)
 * ====================================================================== */

function freshState() {
  return { arp: {}, fdb: {}, ct: {}, pmtu: {}, wg: {}, ports: {}, ipid: {}, counters: {}, esp: {}, dns: {}, ctSeq: 0, pingId: 0 };
}

class Net {
  constructor(topo, opts) {
    opts = opts || {};
    this.c = compileTopology(topo);
    this.topology = this.c.topo;
    this.now = Number(opts.now) || 0;
    this.date = opts.date || this.c.topo.date;
    this.state = freshState();
  }

  /* Fait avancer l'horloge simulée (secondes) : caches ARP, DNS, PMTU et conntrack
   * vieillissent. */
  advance(seconds) {
    this.now += Number(seconds) || 0;
    return this.now;
  }

  reset() {
    this.state = freshState();
  }

  node(id) {
    return this.c.nodes.get(id) || null;
  }

  l3(id) {
    const N = this.c.nodes.get(id);
    if (!N) throw new Error('nœud inconnu : ' + id);
    if (!N.l3) throw new Error(id + ' est un commutateur : il n\'émet pas de paquets IP');
    return N;
  }

  /* Adresse d'une cible : une adresse IPv4, « nœud », ou « nœud:interface ». */
  addressOf(target) {
    if (typeof target !== 'string') return null;
    if (ip.isIPv4(target)) return target;
    const k = target.indexOf(':');
    const nid = k >= 0 ? target.slice(0, k) : target;
    const ifn = k >= 0 ? target.slice(k + 1) : null;
    const N = this.c.nodes.get(nid);
    if (!N || !N.l3) return null;
    for (const I of N.ifaces.values()) {
      if (I.kind === 'lo' || (ifn && I.name !== ifn)) continue;
      const a = I.addrs.find(function (x) { return x.primary; });
      if (a) return a.ip;
    }
    return null;
  }

  ping(from, to, opts) { return opPing(this, from, to, opts || {}); }
  traceroute(from, to, opts) { return opTraceroute(this, from, to, opts || {}); }
  tcp(from, to, port, opts) { return opTcp(this, from, to, port, opts || {}); }
  udp(from, to, port, opts) { return opUdp(this, from, to, port, opts || {}); }
  routeGet(node, dst, opts) { return opRouteGet(this, node, dst, opts || {}); }

  routes(id) {
    const N = this.l3(id);
    return {
      routes: N.routes.slice().sort(kernelRouteOrder).map(function (r) { return { to: r.to, via: r.via, dev: r.dev, metric: r.metric, type: r.type, proto: r.proto, src: r.src, champ: r.champ, texte: routeDesc(r) }; }),
      erreurs: N.routeErrors.map(function (e) { return { champ: e.champ, code: e.code, message: e.message }; }),
    };
  }

  arpTable(id) {
    const st = this.state.arp[id] || {};
    const out = [];
    for (const ifn of Object.keys(st)) for (const a of Object.keys(st[ifn])) out.push({ interface: ifn, ip: a, mac: st[ifn][a].mac, etat: st[ifn][a].state });
    return out;
  }

  macTable(id) {
    const SW = this.c.nodes.get(id);
    const st = this.state.fdb[id] || {};
    const now = this.now;
    return Object.values(st).filter(function (e) { return !SW || now - e.at <= SW.ageing; }).map(function (e) { return { vlan: e.vlan, mac: e.mac, port: e.port, age: now - e.at }; });
  }

  conntrack(id) {
    const now = this.now;
    return (this.state.ct[id] || []).filter(function (e) { return e.expires > now; }).map(function (e) {
      return {
        proto: e.orig.p, etat: e.tcp || (e.assured ? 'ASSURED' : (e.seenReply ? 'SEEN_REPLY' : 'UNREPLIED')), assure: !!e.assured,
        origine: e.orig.s + (e.orig.sp ? ':' + e.orig.sp : '') + ' > ' + e.orig.d + (e.orig.dp ? ':' + e.orig.dp : ''),
        retour: e.reply.s + (e.reply.sp ? ':' + e.reply.sp : '') + ' > ' + e.reply.d + (e.reply.dp ? ':' + e.reply.dp : ''),
        snat: e.snat, dnat: e.dnat, expire_dans: Math.round(e.expires - now),
      };
    });
  }

  pmtuCache(id) {
    const st = this.state.pmtu[id] || {};
    const now = this.now;
    return Object.keys(st).filter(function (d) { return st[d].expires > now; }).map(function (d) { return { destination: d, mtu: st[d].mtu, expire_dans: Math.round(st[d].expires - now) }; });
  }

  /* Comme « iptables -L -v » : toutes les chaînes des tables configurées, un compteur par
   * règle (zéro si elle n'a rien vu) et celui de la politique (null pour une chaîne
   * utilisateur, qui n'en a pas). Une chaîne vide de politique ACCEPT n'est pas
   * parcourue (iptables-nft ne crée une chaîne de base qu'à sa première règle). */
  counters(id) {
    const st = clone(this.state.counters[id] || {});
    const N = this.c.nodes.get(id);
    if (!N || !N.nf) return st;
    const out = {};
    for (const t of Object.keys(N.nf.tables)) {
      const chains = N.nf.tables[t].chains;
      const used = Object.keys(chains).some(function (c) { return chains[c].rules.length || (chains[c].policy && chains[c].policy !== 'ACCEPT'); });
      if (!used && !Object.keys(st).some(function (k) { return k.indexOf(t + '/') === 0; })) continue;
      for (const c of Object.keys(chains)) {
        const e = st[t + '/' + c] || { regles: [], politique: 0 };
        const regles = [];
        for (let i = 0; i < Math.max(chains[c].rules.length, e.regles.length); i++) regles.push(e.regles[i] || 0);
        out[t + '/' + c] = { regles: regles, politique: chains[c].builtin ? (e.politique || 0) : null };
      }
    }
    for (const k of Object.keys(st)) if (!out[k]) out[k] = st[k];
    return out;
  }

  wgPeers(id, ifName) {
    const out = [];
    for (const k of Object.keys(this.state.wg)) {
      const [n, i, key] = k.split('/');
      if (n !== id || (ifName && i !== ifName)) continue;
      const s = this.state.wg[k];
      out.push({ interface: i, cle: key, endpoint: s.endpoint ? s.endpoint.ip + ':' + s.endpoint.port : null, session: !!s.session });
    }
    return out;
  }
}
NetSim.Net = Net;
NetSim.build = function (topo, opts) { return new Net(topo, opts); };

function resolveDst(net, to) {
  const a = net.addressOf(to);
  if (a) return a;
  return null;
}

function opResult(run, base) {
  base.evenements = run.events;
  base.diagnostics = run.diags.slice();
  base.duree_ms = run.clock;
  run.net.now += run.clock / 1000;
  return base;
}

/* Le diagnostic retenu pour une opération : le premier défaut rencontré, en ignorant
 * ceux qu'une opération réussie ou une sonde de traceroute produisent normalement. */
function pickDiag(diags, ignore) {
  ignore = ignore || [];
  for (const d of diags) if (ignore.indexOf(d.code) < 0) return d;
  return null;
}

/* bind() d'une socket cliente avant tout envoi (inet_bind) : l'adresse source demandée
 * doit appartenir à la machine (EADDRNOTAVAIL, ip_nonlocal_bind = 0), et un port source
 * TCP ne peut pas être celui d'un service à l'écoute sur une adresse qui recouvre la
 * sienne (EADDRINUSE, même avec SO_REUSEADDR, que netcat pose). Mesuré sur Linux 6.8
 * avec iputils 20240117 et netcat-openbsd 1.226. */
function bindCheck(run, N, opts, proto) {
  if (opts.src) {
    const sn = ip.toInt(String(opts.src));
    if (sn === null || !isLocal(N, sn)) {
      const d = diag.make('SOURCE_NON_LOCALE', { noeud: N.id, sens: 'aller', couche: 3 }, N.id + ' n\'a pas l\'adresse ' + opts.src + ' sur ses interfaces : bind() échoue (EADDRNOTAVAIL) et rien ne part.');
      run.ev({ noeud: N.id, type: 'erreur-locale', couche: 3, sens: 'aller', decision: 'erreur', texte: d.constat, diag: d });
      return { errno: 'EADDRNOTAVAIL', diagnostic: d };
    }
  }
  if (proto === 'tcp' && opts.sport) {
    const sp = Number(opts.sport);
    const busy = N.services.find(function (x) {
      return x.proto === 'tcp' && !x.failed && Number(x.port) === sp && (!opts.src || bindAny(x.bind) || x.bind === String(opts.src));
    });
    if (busy) {
      const d = diag.make('PORT_SOURCE_OCCUPE', { noeud: N.id, champ: 'services', sens: 'aller', couche: 4 }, N.id + ' a déjà le service « ' + busy.label + ' » à l\'écoute sur le port ' + sp + ' : bind() échoue (EADDRINUSE) et rien ne part.');
      run.ev({ noeud: N.id, type: 'erreur-locale', couche: 4, sens: 'aller', decision: 'erreur', texte: d.constat, diag: d });
      return { errno: 'EADDRINUSE', diagnostic: d };
    }
  }
  return null;
}

function opPing(net, from, to, opts) {
  const run = new Run(net, opts);
  const N = net.l3(from);
  const dst = resolveDst(net, to);
  const count = opts.count || 1;
  const size = opts.size === undefined ? 56 : opts.size;
  const ttl = opts.ttl || 64;
  const mode = opts.pmtudisc || 'want';
  const res = { type: 'ping', de: from, vers: dst || to, source: opts.src || null, taille: size, envoyes: 0, recus: 0, reponses: [], demarrage: null };
  if (!dst) {
    res.demarrage = 'ping: ' + to + ': Name or service not known';
    res.ok = false;
    return opResult(run, res);
  }
  /* ping -I adresse : bind() d'abord ; une adresse absente arrête ping. */
  const b0 = bindCheck(run, N, opts, 'icmp');
  if (b0) {
    res.demarrage = 'ping: bind: ' + ERRNO_MSG[b0.errno];
    res.errno = b0.errno;
    res.ok = false;
    res.diagnostic = b0.diagnostic;
    return opResult(run, res);
  }
  /* ping fait un connect() d'essai : sans route, il s'arrête avant d'envoyer. */
  const rt0 = routeOutput(N, dst, { src: opts.src || null });
  if (rt0.error) {
    const map = { ENETUNREACH: 'PAS_DE_ROUTE', EHOSTUNREACH: 'ROUTE_INJOIGNABLE', EACCES: 'ROUTE_INTERDITE', EINVAL: 'ROUTE_TROU_NOIR' };
    const d = diag.make(map[rt0.error], { noeud: N.id, champ: rt0.route ? rt0.route.champ : 'routes', sens: 'aller' }, N.id + ' n\'a pas de route utilisable vers ' + dst + (rt0.route ? ' (route ' + routeDesc(rt0.route) + ')' : '') + ' : ping s\'arrête avant d\'envoyer.');
    run.ev({ noeud: N.id, type: 'erreur-locale', couche: 3, sens: 'aller', texte: d.constat, diag: d });
    res.demarrage = rt0.error === 'EACCES' ? 'ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules' : 'ping: connect: ' + ERRNO_MSG[rt0.error];
    res.errno = rt0.error;
    res.ok = false;
    res.diagnostic = d;
    return opResult(run, res);
  }
  /* Destination de diffusion sans -b : connect() échoue avec EACCES faute de
   * SO_BROADCAST (ip_route_connect), iputils affiche son message et n'envoie rien. */
  if (rt0.type === 'broadcast' && !opts.broadcast) {
    const d = diag.make('DIFFUSION_SANS_OPTION', { noeud: N.id, interface: rt0.dev, sens: 'aller', couche: 3 }, 'Pour ' + N.id + ', ' + dst + ' est une adresse de diffusion (sortie ' + rt0.dev + ') : sans l\'option -b, la socket n\'a pas le droit de diffuser et ping s\'arrête avant d\'envoyer.');
    run.ev({ noeud: N.id, type: 'erreur-locale', couche: 3, sens: 'aller', decision: 'erreur', texte: d.constat, diag: d });
    res.demarrage = 'ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules';
    res.errno = 'EACCES';
    res.ok = false;
    res.diagnostic = d;
    return opResult(run, res);
  }
  net.state.pingId = (net.state.pingId + 1) & 0xffff;
  const id = 0x1000 + net.state.pingId;
  for (let seq = 1; seq <= count; seq++) {
    const sock = { node: N.id, proto: 'icmp', id: id, role: 'client', closed: false, res: null };
    sock.onPacket = function (p) { if (p.icmp.seq === seq && !sock.res) sock.res = { seq: seq, statut: 'reponse', depuis: p.src, ttl: p.ttl, octets: p.len - 20 }; };
    sock.onError = function (p) {
      const prev = sock.res;
      /* Un ICMP produit par le nœud lui-même pendant l'envoi (pas de pair WireGuard, règle
       * REJECT en sortie) est lu par ping juste après l'échec de sendmsg : il affiche les
       * deux lignes. */
      const sameSend = prev && prev.statut === 'erreur-locale' && prev.errno !== 'EMSGSIZE' && !!localIfaceOf(N, ip.toInt(p.src));
      if (prev && !sameSend) return;
      sock.res = { seq: seq, statut: 'erreur-icmp', depuis: p.src, icmp: { type: p.icmp.type, code: p.icmp.code, mtu: p.icmp.mtu, libelle: icmpLabel(p.icmp.type, p.icmp.code, p.icmp.mtu) } };
      if (sameSend) sock.res.sendmsg = prev.errno;
    };
    sock.onLocalError = function (errno) { if (!sock.res) sock.res = { seq: seq, statut: 'erreur-locale', errno: errno, message: ERRNO_MSG[errno] || errno }; };
    /* Trame jetée par l'interface veth d'en face pendant l'envoi : sendmsg échoue avec
     * ENOBUFS (ping réessaie jusqu'à son délai, puis affiche l'erreur). */
    sock.onTxDrop = sock.onLocalError;
    sock.onMtuError = function (mtu) { sock.mtu = mtu; };
    run.sockets.push(sock);
    const p = mkPkt({ src: opts.src || null, dst: dst, proto: 'icmp', ttl: ttl, len: 28 + size, icmp: { type: 8, code: 0, id: id, seq: seq }, meta: { sens: 'aller', origin: N.id } });
    res.envoyes++;
    run.ev({ noeud: N.id, type: 'envoi', couche: 3, sens: 'aller', texte: N.id + ' envoie une requête echo n° ' + seq + ' vers ' + dst + ' (' + (28 + size) + ' octets IP, TTL ' + ttl + ').', paquet: snapshot(p) });
    ipOutput(run, N, p, { sock: sock, pmtudisc: mode });
    run.drain();
    sock.closed = true;
    const r = sock.res || { seq: seq, statut: 'delai' };
    if (r.statut === 'erreur-locale' && r.errno === 'EMSGSIZE') r.mtu = sock.mtu || pmtuOf(run, N, dst, rt0.dev);
    if (r.statut === 'reponse') res.recus++;
    res.reponses.push(r);
    if (run.aborted) break;
  }
  res.ok = res.recus > 0;
  res.diagnostic = res.ok ? null : pickDiag(run.diags);
  if (!res.ok && !res.diagnostic) res.diagnostic = diag.make('DELAI_DEPASSE', { noeud: lastNodeSeen(run) || N.id, sens: 'aller' }, 'Aucune réponse ne revient et aucun équipement ne signale d\'erreur.');
  return opResult(run, res);
}

function lastNodeSeen(run) {
  for (let i = run.events.length - 1; i >= 0; i--) if (run.events[i].noeud) return run.events[i].noeud;
  return null;
}

function opTraceroute(net, from, to, opts) {
  const run = new Run(net, opts);
  const N = net.l3(from);
  const dst = resolveDst(net, to);
  const proto = opts.proto || 'udp';
  const max = opts.maxHops || 30;
  const res = { type: 'traceroute', de: from, vers: dst || to, proto: proto, max_sauts: max, sauts: [], atteint: false, demarrage: null };
  if (!dst) { res.demarrage = to + ': Name or service not known'; res.ok = false; return opResult(run, res); }
  const rt0 = routeOutput(N, dst);
  if (rt0.error) {
    res.demarrage = 'connect: ' + ERRNO_MSG[rt0.error];
    res.ok = false;
    res.diagnostic = diag.make('PAS_DE_ROUTE', { noeud: N.id, champ: 'routes', sens: 'aller' }, N.id + ' n\'a pas de route vers ' + dst + '.');
    run.ev({ noeud: N.id, type: 'erreur-locale', couche: 3, texte: res.demarrage, diag: res.diagnostic });
    return opResult(run, res);
  }
  let port = opts.port || (proto === 'tcp' ? 80 : 33434);
  const lport = ephemeralPort(run, N);
  net.state.pingId = (net.state.pingId + 1) & 0xffff;
  const icmpId = 0x2000 + net.state.pingId;
  let lastDiags = [];
  for (let ttl = opts.firstTtl || 1; ttl <= max; ttl++) {
    const mark = run.diags.length;
    const hop = { ttl: ttl, adresse: null, annotation: null, atteint: false };
    const sock = { node: N.id, role: 'client', closed: false, proto: proto === 'icmp' ? 'icmp' : proto, id: icmpId, lport: lport, raddr: dst, rport: port };
    sock.onError = function (p) {
      if (hop.adresse) return;
      hop.adresse = p.src;
      if (p.icmp.type === 11) return;
      const a = tracerouteAnnot(p.icmp.type, p.icmp.code, p.icmp.mtu);
      if (p.icmp.type === 3 && p.icmp.code === 3) hop.atteint = true;
      else hop.annotation = a;
    };
    sock.onPacket = function (p) {
      if (hop.adresse) return;
      hop.adresse = p.src;
      hop.atteint = true;
    };
    sock.onLocalError = function (errno) { hop.erreur = errno; };
    run.sockets.push(sock);
    let p;
    if (proto === 'icmp') p = mkPkt({ dst: dst, proto: 'icmp', ttl: ttl, len: 60, icmp: { type: 8, code: 0, id: icmpId, seq: ttl }, meta: { sens: 'aller' } });
    else if (proto === 'tcp') p = mkPkt({ dst: dst, proto: 'tcp', ttl: ttl, len: 60, df: true, tcp: { sport: lport, dport: port, flags: 'S', mss: synMss(run, N, dst) }, meta: { sens: 'aller' } });
    else p = mkPkt({ dst: dst, proto: 'udp', ttl: ttl, len: 60, udp: { sport: lport, dport: port }, meta: { sens: 'aller' } });
    run.ev({ noeud: N.id, type: 'envoi', couche: 3, sens: 'aller', texte: N.id + ' envoie la sonde ' + proto.toUpperCase() + ' avec un TTL de ' + ttl + (proto === 'udp' ? ' vers le port ' + port : '') + '.', paquet: snapshot(p) });
    ipOutput(run, N, p, { sock: sock, pmtudisc: 'dont' });
    run.drain();
    sock.closed = true;
    if (proto === 'udp') { port++; sock.rport = port; }
    res.sauts.push(hop);
    lastDiags = run.diags.slice(mark);
    if (run.aborted) break;
    if (hop.atteint || (hop.annotation !== null && hop.annotation !== '')) break;
  }
  const last = res.sauts[res.sauts.length - 1];
  res.atteint = !!(last && last.atteint && last.adresse === dst);
  res.ok = res.atteint;
  res.diagnostic = res.ok ? null : (pickDiag(lastDiags, ['TTL_EXPIRE']) || pickDiag(run.diags, ['TTL_EXPIRE']));
  return opResult(run, res);
}

/* Un segment de taille maximale dans un sens, avec découverte de la MTU du chemin :
 * le segment part avec DF ; si un ICMP « fragmentation needed » revient, la taille
 * baisse et le segment repart ; s'il ne revient rien, c'est un trou noir. */
function tcpTransfer(run, S, from, to, peerMss, sink, label, wantLen) {
  let size = Math.min(pmtuOf(run, S, from.raddr, (routeOutput(S, from.raddr).dev || 'lo')), peerMss + 40, wantLen || 65535);
  for (let attempt = 0; attempt < 5; attempt++) {
    const mark = run.diags.length;
    sink.got = false;
    const seg = mkPkt({ src: from.laddr, dst: from.raddr, proto: 'tcp', len: size, ttl: 64, df: true, tcp: { sport: from.lport, dport: from.rport, flags: 'PA', bytes: size - 52 }, app: { kind: 'data', champs: { contenu: label } }, meta: { sens: from.sens, origin: S.id } });
    run.ev({ noeud: S.id, type: 'envoi', couche: 4, sens: from.sens, texte: S.id + ' envoie un segment de ' + size + ' octets IP (' + label + '), DF levé.', paquet: snapshot(seg) });
    ipOutput(run, S, seg, { sock: from, pmtudisc: 'want' });
    run.drain();
    if (sink.got) return { ok: true, taille: size };
    const newPmtu = pmtuOf(run, S, from.raddr, routeOutput(S, from.raddr).dev || 'lo');
    if (newPmtu < size) { size = newPmtu; continue; }
    const ds = run.diags.slice(mark);
    const frag = ds.find(function (d) { return d.code === 'FRAGMENTATION_REQUISE' || d.code === 'TUNNEL_MTU'; });
    let d = ds[0] || null;
    if (frag) {
      const after = ds.find(function (x) { return x !== frag && x.etape > frag.etape; });
      d = diag.make('MTU_TROU_NOIR', { noeud: frag.noeud, interface: frag.interface, sens: from.sens }, 'Le segment de ' + size + ' octets est trop grand pour un lien après ' + frag.noeud + ' et le message ICMP qui le signale n\'atteint pas ' + S.id + (after ? ' (' + after.constat + ')' : '') + ' : la connexion reste bloquée.');
      run.ev({ noeud: S.id, type: 'trou-noir', couche: 3, sens: from.sens, texte: d.constat, diag: d });
    }
    return { ok: false, taille: size, diagnostic: d };
  }
  return { ok: false, taille: size };
}

function opTcp(net, from, to, port, opts) {
  const run = opts._run || new Run(net, opts);
  const N = net.l3(from);
  const dst = resolveDst(net, to);
  const res = { type: 'tcp', de: from, vers: dst || to, port: Number(port), etat: null, errno: null };
  if (!dst) { res.etat = 'erreur'; res.errno = 'EAI_NONAME'; res.ok = false; return opts._run ? res : opResult(run, res); }
  const b0 = bindCheck(run, N, opts, 'tcp');
  if (b0) { res.etat = 'erreur'; res.errno = b0.errno; res.ok = false; res.diagnostic = b0.diagnostic; return opts._run ? res : opResult(run, res); }
  const lport = opts.sport || ephemeralPort(run, N);
  const sock = { node: N.id, proto: 'tcp', role: 'client', lport: lport, raddr: dst, rport: Number(port), state: 'SYN_SENT', closed: false, sens: 'aller' };
  sock.onPacket = function (p) {
    const f = p.tcp.flags;
    if (sock.state === 'SYN_SENT' && f === 'SA') {
      sock.state = 'ESTABLISHED';
      sock.peerMss = p.tcp.mss || 536;
      const ack = mkPkt({ src: sock.laddr, dst: dst, proto: 'tcp', len: TCP_ACK_LEN, ttl: 64, df: true, tcp: { sport: lport, dport: sock.rport, flags: 'A' }, meta: { sens: 'aller', origin: N.id } });
      run.ev({ noeud: N.id, type: 'connexion', couche: 4, sens: 'retour', texte: N.id + ' reçoit SYN-ACK de ' + p.src + ':' + p.tcp.sport + ' et termine la poignée de main par un ACK.', paquet: snapshot(p) });
      ipOutput(run, N, ack, { sock: sock });
      return;
    }
    if (f.indexOf('R') >= 0) {
      if (sock.state === 'SYN_SENT') { sock.state = 'CLOSED'; sock.errno = 'ECONNREFUSED'; }
      return;
    }
    if (sock.state === 'FIN_WAIT1' && f.indexOf('F') >= 0) {
      sock.state = 'TIME_WAIT';
      run.ev({ noeud: N.id, type: 'envoi', couche: 4, sens: 'aller', texte: N.id + ' reçoit le FIN-ACK de ' + p.src + ':' + p.tcp.sport + ' et répond par le dernier ACK : sa socket passe en TIME_WAIT.', paquet: snapshot(p) });
      const last = mkPkt({ src: sock.laddr, dst: dst, proto: 'tcp', len: TCP_ACK_LEN, ttl: 64, df: true, tcp: { sport: lport, dport: sock.rport, flags: 'A' }, meta: { sens: 'aller', origin: N.id } });
      ipOutput(run, N, last, { sock: sock });
      return;
    }
    if (p.tcp.bytes && sock.onData) sock.onData(p);
  };
  sock.onError = function (p) {
    if (sock.state !== 'SYN_SENT') return;
    if (p.icmp.type === 3 && p.icmp.code === 4) return;
    sock.state = 'CLOSED';
    sock.errno = p.icmp.type === 3 ? (ICMP_UNREACH_ERRNO[p.icmp.code] || 'EHOSTUNREACH') : 'EHOSTUNREACH';
    sock.icmp = { type: p.icmp.type, code: p.icmp.code, depuis: p.src };
  };
  sock.onLocalError = function (errno) {
    if (TX_ERRNOS.indexOf(errno) >= 0) return;
    if (sock.state === 'SYN_SENT') { sock.state = 'CLOSED'; sock.errno = errno; }
  };
  run.sockets.push(sock);
  const rt = routeOutput(N, dst, { src: opts.src || null });
  if (rt.error) {
    const map = { ENETUNREACH: 'PAS_DE_ROUTE', EHOSTUNREACH: 'ROUTE_INJOIGNABLE', EACCES: 'ROUTE_INTERDITE', EINVAL: 'ROUTE_TROU_NOIR' };
    const d = diag.make(map[rt.error], { noeud: N.id, champ: rt.route ? rt.route.champ : 'routes', sens: 'aller' }, N.id + ' n\'a pas de route utilisable vers ' + dst + '.');
    run.ev({ noeud: N.id, type: 'erreur-locale', couche: 3, sens: 'aller', texte: d.constat, diag: d });
    res.etat = 'erreur'; res.errno = rt.error; res.ok = false; res.diagnostic = d;
    return opts._run ? res : opResult(run, res);
  }
  sock.laddr = opts.src || rt.src;
  const syn = mkPkt({ src: sock.laddr, dst: dst, proto: 'tcp', len: TCP_SYN_LEN, ttl: 64, df: true, tcp: { sport: lport, dport: sock.rport, flags: 'S', mss: synMss(run, N, dst) }, meta: { sens: 'aller', origin: N.id } });
  syn.meta.uid = newUid(run);
  sock.synUid = syn.meta.uid;
  run.ev({ noeud: N.id, type: 'envoi', couche: 4, sens: 'aller', texte: N.id + ' ouvre une connexion TCP vers ' + dst + ':' + port + ' depuis le port ' + lport + ' : il envoie SYN.', paquet: snapshot(syn) });
  const mark = run.diags.length;
  const t0 = run.clock;
  const timeoutMs = (opts.timeout || 3) * 1000;
  ipOutput(run, N, syn, { sock: sock });
  run.drain();
  /* Sans réponse, le SYN est réémis (tcp_retransmit_timer) : depuis Linux 6.5, les
   * tcp_syn_linear_timeouts = 4 premières réémissions gardent le RTO initial de 1 s, les
   * suivantes le doublent, soit 1, 2, 3, 4, 5 puis 7 s après le premier, tant que
   * connect() attend (opts.timeout, 3 s par défaut ; tcp_syn_retries = 6 au plus).
   * Mesuré sur Linux 6.8 et 6.17 : nc -w 3 envoie 3 SYN, nc -w 5 en envoie 5. */
  for (let k = 1, at = 1000, rto = 1000; k <= 6 && at < timeoutMs; k++, rto = k > 5 ? rto * 2 : rto, at += rto) {
    if (sock.state !== 'SYN_SENT' || sock.errno || run.aborted || run.clock - t0 >= timeoutMs) break;
    if (run.clock < t0 + at) run.clock = t0 + at;
    const again = mkPkt({ src: sock.laddr, dst: dst, proto: 'tcp', len: TCP_SYN_LEN, ttl: 64, df: true, tcp: { sport: lport, dport: sock.rport, flags: 'S', mss: synMss(run, N, dst) }, meta: { sens: 'aller', origin: N.id } });
    again.meta.uid = newUid(run);
    sock.synUid = again.meta.uid;
    run.ev({ noeud: N.id, type: 'envoi', couche: 4, sens: 'aller', texte: N.id + ' n\'a reçu ni SYN-ACK ni erreur : il réémet le SYN (essai ' + (k + 1) + ', ' + (at / 1000) + ' s après le premier).', paquet: snapshot(again) });
    ipOutput(run, N, again, { sock: sock });
    run.drain();
  }
  if (sock.state === 'ESTABLISHED') {
    const srv = run.accepted.find(function (a) { return a.conn && a.conn.synUid === sock.synUid; }) || null;
    res.etat = 'connecte';
    res.serveur = srv ? { noeud: srv.noeud, service: srv.service, pair_vu: srv.pair, local: srv.local } : null;
    res.source_vue = srv ? srv.pair.split(':')[0] : null;
    res._conn = srv ? srv.conn : null;
    res._sock = sock;
    res.ok = true;
    if (srv && (opts.envoi || opts.reception)) {
      const S = net.l3(srv.noeud);
      const conn = srv.conn;
      if (opts.envoi) {
        const sink = { got: false };
        conn.onData = function () { sink.got = true; };
        const tr = tcpTransfer(run, N, sock, conn, sock.peerMss || 536, sink, opts.envoiLabel || 'données du client');
        res.envoi = { ok: tr.ok, taille: tr.taille };
        if (!tr.ok) { res.ok = false; res.etat = 'bloque'; res.diagnostic = tr.diagnostic || pickDiag(run.diags.slice(mark)); }
      }
      if (res.ok && opts.reception) {
        const sink = { got: false };
        sock.onData = function () { sink.got = true; };
        const srvSock = { laddr: conn.laddr, lport: conn.lport, raddr: conn.raddr, rport: conn.rport, sens: 'retour' };
        const tr = tcpTransfer(run, S, srvSock, sock, conn.peerMss, sink, opts.receptionLabel || 'réponse du serveur');
        res.reception = { ok: tr.ok, taille: tr.taille };
        if (!tr.ok) { res.ok = false; res.etat = 'bloque'; res.diagnostic = tr.diagnostic || pickDiag(run.diags.slice(mark)); }
      }
    }
  } else {
    res.etat = sock.errno ? 'erreur' : 'delai';
    res.errno = sock.errno || 'ETIMEDOUT';
    if (sock.icmp) res.icmp = sock.icmp;
    res.ok = false;
    res.diagnostic = pickDiag(run.diags.slice(mark));
    if (!res.diagnostic && sock.wrongReply) res.diagnostic = pickDiag(run.diags);
    if (!res.diagnostic) res.diagnostic = diag.make('DELAI_DEPASSE', { noeud: lastNodeSeen(run) || N.id, sens: 'aller' }, 'Le SYN ne reçoit aucune réponse et aucun équipement ne signale d\'erreur.');
    if (!sock.errno && run.clock < t0 + timeoutMs) run.clock = t0 + timeoutMs;
  }
  if (res.ok) res.diagnostic = null;
  /* Fermeture, comme nc -z et toute application qui ferme sa socket : FIN-ACK du client,
   * FIN-ACK du serveur (son FIN porte l'ACK du premier), dernier ACK du client. Les
   * pare-feu suivis passent en TIME_WAIT (120 s). « garder: true » laisse la connexion
   * ouverte (ESTABLISHED), comme une application qui la garde. Une opération composée
   * (HTTP, sonde) la garde aussi pour la suite. */
  if (res.ok && !opts._run && !opts.garder) {
    sock.state = 'FIN_WAIT1';
    const fin = mkPkt({ src: sock.laddr, dst: dst, proto: 'tcp', len: TCP_ACK_LEN, ttl: 64, df: true, tcp: { sport: lport, dport: sock.rport, flags: 'FA' }, meta: { sens: 'aller', origin: N.id } });
    run.ev({ noeud: N.id, type: 'envoi', couche: 4, sens: 'aller', texte: N.id + ' ferme la connexion : il envoie FIN-ACK à ' + dst + ':' + port + '.', paquet: snapshot(fin) });
    ipOutput(run, N, fin, { sock: sock });
    run.drain();
  }
  /* Une opération composée (HTTP, sonde) garde la connexion ouverte pour la suite. */
  if (!opts._run || !res.ok) sock.closed = true;
  return opts._run ? res : opResult(run, res);
}

function opUdp(net, from, to, port, opts) {
  const run = opts._run || new Run(net, opts);
  const N = net.l3(from);
  const dst = resolveDst(net, to);
  const res = { type: 'udp', de: from, vers: dst || to, port: Number(port), etat: null };
  if (!dst) { res.etat = 'erreur'; res.ok = false; return opts._run ? res : opResult(run, res); }
  const b0 = bindCheck(run, N, opts, 'udp');
  if (b0) { res.etat = 'erreur'; res.errno = b0.errno; res.ok = false; res.diagnostic = b0.diagnostic; return opts._run ? res : opResult(run, res); }
  const lport = opts.sport || ephemeralPort(run, N);
  const sock = { node: N.id, proto: 'udp', role: 'client', lport: lport, raddr: dst, rport: Number(port), closed: false };
  sock.onPacket = function (p) { if (!sock.res) sock.res = { etat: 'reponse', depuis: p.src + ':' + p.udp.sport }; };
  sock.onError = function (p) {
    if (sock.res) return;
    const code = p.icmp.code;
    sock.res = { etat: p.icmp.type === 3 && code === 3 ? 'refuse' : 'injoignable', errno: p.icmp.type === 3 ? ICMP_UNREACH_ERRNO[code] : 'EHOSTUNREACH', icmp: { type: p.icmp.type, code: code, depuis: p.src } };
  };
  sock.onLocalError = function (errno) { if (!sock.res) sock.res = { etat: 'erreur', errno: errno }; };
  run.sockets.push(sock);
  const payload = opts.taille === undefined ? 32 : opts.taille;
  const p = mkPkt({ src: opts.src || null, dst: dst, proto: 'udp', len: 28 + payload, ttl: 64, udp: { sport: lport, dport: Number(port) }, meta: { sens: 'aller', origin: N.id } });
  run.ev({ noeud: N.id, type: 'envoi', couche: 4, sens: 'aller', texte: N.id + ' envoie un datagramme UDP vers ' + dst + ':' + port + ' depuis le port ' + lport + '.', paquet: snapshot(p) });
  const mark = run.diags.length;
  const inboxMark = run.inbox.length;
  ipOutput(run, N, p, { sock: sock });
  run.drain();
  sock.closed = true;
  const r = sock.res || { etat: 'delai' };
  Object.assign(res, r);
  const del = run.inbox.slice(inboxMark).find(function (x) { return x.svc.port === Number(port); });
  res.livre = !!del;
  if (del) { res.serveur = { noeud: del.node, service: del.svc.label }; res.source_vue = del.pkt.src; }
  res.ok = r.etat === 'reponse' || res.livre;
  res.diagnostic = res.ok ? null : pickDiag(run.diags.slice(mark));
  if (!res.ok && !res.diagnostic) res.diagnostic = diag.make('DELAI_DEPASSE', { noeud: lastNodeSeen(run) || N.id, sens: 'aller' }, 'Le datagramme ne reçoit aucune réponse et aucun équipement ne signale d\'erreur.');
  if (r.etat === 'delai') run.clock += 1000;
  return opts._run ? res : opResult(run, res);
}

/* « ip route get » : décision de sortie, ou de transit avec iif. */
/* « ip route get » : décision de sortie, ou d'entrée avec iif (ip_route_input_slow :
 * sources martiennes, route, ip_forward, puis fib_validate_source et rp_filter). */
function opRouteGet(net, nodeId, dst, opts) {
  const N = net.l3(nodeId);
  const out = { type: 'route', noeud: nodeId, destination: dst, from: opts.from || null };
  const fail = function (e, extra) { return Object.assign(out, { erreur: e, message: 'RTNETLINK answers: ' + ERRNO_MSG[e] }, extra || {}); };
  const dn = ip.toInt(dst);
  if (dn === null) return Object.assign(out, { erreur: 'EINVAL', message: 'Error: any valid prefix is expected rather than "' + dst + '".' });
  if (opts.iif) {
    out.iif = opts.iif;
    if (!N.ifaces.has(opts.iif)) return Object.assign(out, { erreur: 'ENODEV', message: 'Cannot find device "' + opts.iif + '"' });
    const sn = opts.from ? ip.toInt(opts.from) : 0;
    /* Sans « from », la source vaut 0.0.0.0 : martienne, sauf vers la diffusion limitée. */
    if (sn === null || (sn >>> 28) === 14 || sn === 0xffffffff) return fail('EINVAL');
    if ((sn >>> 24) === 0 || (dn >>> 24) === 0 || isLoopbackNet(dn) || isLoopbackNet(sn)) return fail('EINVAL');
    const validate = function () {
      const v = srcValidate(N, opts.iif, opts.from, false);
      if (!v) return null;
      const d = v.errno === 'EXDEV'
        ? diag.make('RP_FILTER', { noeud: N.id, interface: opts.iif }, N.id + ' refuserait un paquet de ' + opts.from + ' arrivé par ' + opts.iif + ' : ' + rpWhy(N, v) + '.')
        : diag.make('SOURCE_MARTIENNE', { noeud: N.id, interface: opts.iif }, N.id + ' refuserait un paquet arrivé par ' + opts.iif + ' avec sa propre adresse ' + opts.from + ' pour source.');
      return fail(v.errno, { diagnostic: d });
    };
    if (isLocal(N, dn)) return validate() || Object.assign(out, { route_type: 'local', dev: 'lo' });
    /* Diffusion limitée, ou diffusion dirigée d'un sous-réseau relié (RTN_BROADCAST de la
     * table local) : ip_route_input_slow la livre localement (brd_input), sans regarder
     * ip_forward ; bc_forwarding vaut 0, un routeur ne la relaie pas. */
    if (broadcastIface(N, dn)) return validate() || Object.assign(out, { route_type: 'broadcast', dev: 'lo' });
    if (!N.ipForward) return fail('EHOSTUNREACH', { diagnostic: diag.make('IP_FORWARD_DESACTIVE', { noeud: N.id, interface: opts.iif, champ: 'ipForward' }, N.id + ' ne relaie pas : ip_forward vaut 0.') });
    const r = fibLookup(N, dn);
    if (!r) return fail('ENETUNREACH');
    if (r.type !== 'unicast') return fail({ unreachable: 'EHOSTUNREACH', prohibit: 'EACCES', blackhole: 'EINVAL' }[r.type], { route: routeDesc(r) });
    return validate() || Object.assign(out, { route_type: 'unicast', dev: r.dev, via: r.via && !r.gwLocal ? r.via : null, route: routeDesc(r), champ: r.champ });
  }
  const rt = routeOutput(N, dst, { src: opts.from || null });
  if (rt.error) return fail(rt.error, { route: rt.route ? routeDesc(rt.route) : null });
  /* Exception PMTU en cache pour cette destination (« cache expires …sec mtu … »). */
  const st = net.state.pmtu[N.id] && net.state.pmtu[N.id][dst];
  const pmtu = st && st.expires > net.now ? { mtu: st.mtu, expires: Math.max(0, Math.floor(st.expires - net.now - 1e-9)) } : null;
  return Object.assign(out, { route_type: rt.type, dev: rt.type === 'local' ? 'lo' : rt.dev, via: rt.gateway || null, src: rt.src, pmtu: rt.type === 'broadcast' ? null : pmtu, route: rt.route ? routeDesc(rt.route) : null, champ: rt.route ? rt.route.champ : null });
}

/* ---------- Sorties de terminal ---------- */

const render = {};
NetSim.render = render;

const PORT_NAMES = { 22: 'ssh', 25: 'smtp', 53: 'domain', 80: 'http', 443: 'https', 3306: 'mysql', 5432: 'postgresql', 6379: 'redis', 8080: 'http-alt' };

render.ping = function (r) {
  const out = [];
  if (r.demarrage) return [r.demarrage];
  out.push('PING ' + r.vers + ' (' + r.vers + ') ' + (r.source ? 'from ' + r.source + ' : ' : '') + r.taille + '(' + (r.taille + 28) + ') bytes of data.');
  /* iputils (20240117) compte comme erreurs les ICMP reçus et les erreurs locales lues
   * dans la file d'erreurs (EMSGSIZE). Un échec de sendmsg n'est affiché que si un ICMP
   * l'accompagne ou après les nouveaux essais d'ENOBUFS : seul (EPERM d'une règle OUTPUT
   * qui jette, par exemple), il ne laisse aucune ligne. */
  let errs = 0;
  for (const x of r.reponses) {
    if (x.statut === 'reponse') out.push(x.octets + ' bytes from ' + x.depuis + ': icmp_seq=' + x.seq + ' ttl=' + x.ttl);
    else if (x.statut === 'erreur-icmp') {
      errs++;
      out.push('From ' + x.depuis + ' icmp_seq=' + x.seq + ' ' + x.icmp.libelle);
      if (x.sendmsg) out.push('ping: sendmsg: ' + (ERRNO_MSG[x.sendmsg] || x.sendmsg));
    } else if (x.statut === 'erreur-locale') {
      if (x.errno === 'EMSGSIZE') { errs++; out.push('ping: local error: message too long, mtu=' + x.mtu); }
      else if (x.errno === 'ENOBUFS') out.push('ping: sendmsg: ' + ERRNO_MSG.ENOBUFS);
    }
  }
  out.push('');
  out.push('--- ' + r.vers + ' ping statistics ---');
  out.push(r.envoyes + ' packets transmitted, ' + r.recus + ' received' + (errs ? ', +' + errs + ' errors' : '') + ', ' + Math.round(100 * (r.envoyes - r.recus) / Math.max(1, r.envoyes)) + '% packet loss');
  return out;
};

render.traceroute = function (r) {
  if (r.demarrage) return [r.demarrage];
  const out = ['traceroute to ' + r.vers + ' (' + r.vers + '), ' + (r.max_sauts || 30) + ' hops max, 60 byte packets'];
  for (const h of r.sauts) {
    out.push((h.ttl < 10 ? ' ' : '') + h.ttl + '  ' + (h.adresse ? h.adresse + (h.annotation ? ' ' + h.annotation : '') : '*'));
  }
  return out;
};

/* Sortie d'iproute2 (print_route) : « from » si la source est imposée, « src » (adresse
 * préférée) seulement en sortie et si elle diffère de « from », puis la ligne « cache »
 * de la route clonée (drapeaux, exception PMTU, iif). Le « uid » n'est pas affiché, ni
 * « table local », qu'iproute2 n'ajoute que si des règles « ip rule » personnalisées
 * séparent la table locale de la table principale. */
render.route = function (r) {
  if (r.erreur) return [r.message];
  const local = r.route_type === 'local';
  const brd = r.route_type === 'broadcast';
  let l1 = (local ? 'local ' : (brd ? 'broadcast ' : '')) + r.destination;
  if (r.from) l1 += ' from ' + r.from;
  if (r.via) l1 += ' via ' + r.via;
  l1 += ' dev ' + (local ? 'lo' : r.dev);
  if (!r.iif && r.src && r.src !== r.from) l1 += ' src ' + r.src;
  let l2 = '    cache';
  if (local) l2 += ' <local>';
  if (brd) l2 += ' <local,brd>';
  if (r.pmtu) l2 += ' expires ' + r.pmtu.expires + 'sec mtu ' + r.pmtu.mtu;
  if (r.iif) l2 += ' iif ' + r.iif;
  return [l1, l2];
};

render.nc = function (r) {
  const name = PORT_NAMES[r.port] || '*';
  if (r.errno === 'EADDRNOTAVAIL' || r.errno === 'EADDRINUSE') return ['nc: bind failed: ' + ERRNO_MSG[r.errno]];
  if (r.type === 'udp') {
    if (r.etat === 'refuse') return ['nc: ' + r.vers + ' ' + r.port + ' (udp) : Connection refused'];
    return ['Connection to ' + r.vers + ' ' + r.port + ' port [udp/' + name + '] succeeded!'];
  }
  if (r.etat === 'connecte' || r.etat === 'bloque') return ['Connection to ' + r.vers + ' ' + r.port + ' port [tcp/' + name + '] succeeded!'];
  if (r.errno === 'ETIMEDOUT') return ['nc: connect to ' + r.vers + ' port ' + r.port + ' (tcp) timed out: Operation now in progress'];
  return ['nc: connect to ' + r.vers + ' port ' + r.port + ' (tcp) failed: ' + (ERRNO_MSG[r.errno] || r.errno)];
};

/* ======================================================================
 * 9. DNS : zones, serveur faisant autorité, résolveur récursif, client glibc
 *    RFC 1034 §4.3.2 (algorithme du serveur), §5.3.3 (résolveur), RFC 2308
 *    (cache négatif), RFC 4592 (jokers), RFC 8020 (nœuds vides), glibc
 *    resolv/res_query.c (ndots, search).
 * ====================================================================== */

const dns = {};
NetSim.dns = dns;

const DNS_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'PTR', 'SOA', 'TXT', 'SRV', 'ANY'];
const DNS_RECURSE_TIMEOUT_MS = 2000;
const DNS_MAX_CNAME = 8;
const DNS_MAX_STEPS = 40;

function dnsName(name, origin) {
  const n = String(name === undefined || name === null ? '@' : name).trim().toLowerCase();
  const o = origin ? dnsName(origin) : '.';
  if (n === '@' || n === '') return o;
  if (n.endsWith('.')) return n;
  return o === '.' ? n + '.' : n + '.' + o;
}
dns.name = dnsName;

function isSubdomain(name, zone) {
  if (zone === '.') return true;
  return name === zone || name.endsWith('.' + zone);
}
dns.isSubdomain = isSubdomain;

function parentName(name) {
  if (name === '.') return null;
  const rest = name.slice(name.indexOf('.') + 1);
  return rest === '' ? '.' : rest;
}

/* Nom inverse d'une adresse : in-addr.arpa (RFC 1035 §3.5) ou ip6.arpa (RFC 3596). */
dns.reverseName = function (addr) {
  if (ip.isIPv4(addr)) return addr.split('.').reverse().join('.') + '.in-addr.arpa.';
  const p6 = ip.parse6(addr);
  if (!p6.ok) return null;
  return p6.value.toString(16).padStart(32, '0').split('').reverse().join('.') + '.ip6.arpa.';
};

function parseTtl(tok) {
  if (typeof tok !== 'string') return null;
  if (/^\d+$/.test(tok)) return Number(tok);
  if (!/^(\d+[smhdw])+$/i.test(tok)) return null;
  const mult = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
  return tok.match(/\d+[smhdw]/gi).reduce(function (acc, x) { return acc + Number(x.slice(0, -1)) * mult[x.slice(-1).toLowerCase()]; }, 0);
}

/* Découpe une ligne de fichier de zone (guillemets, parenthèses, commentaires « ; »). */
function zoneTokens(line) {
  const out = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === ';') break;
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '(' || c === ')') { out.push(c); i++; continue; }
    if (c === '"') {
      let j = i + 1;
      let v = '';
      while (j < line.length && line[j] !== '"') {
        if (line[j] === '\\' && j + 1 < line.length) { v += line[j + 1]; j += 2; continue; }
        v += line[j];
        j++;
      }
      out.push({ q: v });
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < line.length && ' \t\r;()"'.indexOf(line[j]) < 0) j++;
    out.push(line.slice(i, j));
    i = j;
  }
  return out;
}

function parseRdata(type, toks, origin) {
  const t = toks.map(function (x) { return typeof x === 'object' ? x.q : String(x); });
  const need = function (n) { if (t.length < n) throw new Error('données incomplètes pour un enregistrement ' + type); };
  switch (type) {
    case 'A':
      need(1);
      if (!ip.isIPv4(t[0])) throw new Error('adresse IPv4 invalide : ' + t[0]);
      return t[0];
    case 'AAAA':
      need(1);
      if (!ip.parse6(t[0]).ok) throw new Error('adresse IPv6 invalide : ' + t[0]);
      return ip.format6(t[0]);
    case 'CNAME': case 'NS': case 'PTR':
      need(1);
      return dnsName(t[0], origin);
    case 'MX':
      need(2);
      if (!/^\d+$/.test(t[0])) throw new Error('préférence MX invalide : ' + t[0]);
      return { preference: Number(t[0]), exchange: dnsName(t[1], origin) };
    case 'TXT':
      need(1);
      return t.join('');
    case 'SOA': {
      need(7);
      const nums = t.slice(2, 7).map(parseTtl);
      if (nums.some(function (x) { return x === null; })) throw new Error('champs numériques du SOA invalides');
      return { mname: dnsName(t[0], origin), rname: dnsName(t[1], origin), serial: nums[0], refresh: nums[1], retry: nums[2], expire: nums[3], minimum: nums[4] };
    }
    case 'SRV':
      need(4);
      return { priority: Number(t[0]), weight: Number(t[1]), port: Number(t[2]), target: dnsName(t[3], origin) };
    default:
      throw new Error('type d\'enregistrement non pris en charge : ' + type);
  }
}

/* Analyse un fichier de zone au format maître (RFC 1035 §5) : $ORIGIN, $TTL, « @ »,
 * noms relatifs, nom omis (= nom précédent), TTL et classe facultatifs, parenthèses. */
dns.parseZone = function (text, origin, opts) {
  opts = opts || {};
  let org = dnsName(origin || '.');
  let ttl = opts.ttl === undefined ? 3600 : Number(opts.ttl);
  const records = [];
  const errors = [];
  const lines = String(text).split('\n');
  let last = null;
  let buf = null;
  let bufLine = 0;
  let blankOwner = false;
  for (let k = 0; k < lines.length; k++) {
    const raw = lines[k];
    let toks = zoneTokens(raw);
    if (buf) {
      buf = buf.concat(toks);
      if (toks.indexOf(')') < 0) continue;
      toks = buf;
      buf = null;
    } else {
      if (!toks.length) continue;
      bufLine = k + 1;
      blankOwner = /^[ \t]/.test(raw);
      const opens = toks.filter(function (x) { return x === '('; }).length;
      const closes = toks.filter(function (x) { return x === ')'; }).length;
      if (opens > closes) { buf = toks; continue; }
    }
    const ligne = bufLine;
    toks = toks.filter(function (x) { return x !== '(' && x !== ')'; });
    try {
      const first = typeof toks[0] === 'string' ? toks[0].toUpperCase() : '';
      if (first === '$ORIGIN') { org = dnsName(toks[1]); continue; }
      if (first === '$TTL') {
        const v = parseTtl(toks[1]);
        if (v === null) throw new Error('$TTL invalide');
        ttl = v;
        continue;
      }
      let i = 0;
      let owner;
      if (blankOwner) {
        if (!last) throw new Error('ligne sans nom alors qu\'aucun nom ne précède');
        owner = last;
      } else {
        owner = dnsName(toks[0], org);
        i = 1;
      }
      let rttl = null;
      for (let g = 0; g < 2; g++) {
        const x = toks[i];
        if (typeof x !== 'string') break;
        const up = x.toUpperCase();
        if (rttl === null && DNS_TYPES.indexOf(up) < 0 && parseTtl(x) !== null) { rttl = parseTtl(x); i++; continue; }
        if (up === 'IN') { i++; continue; }
        if (up === 'CH' || up === 'HS') throw new Error('seule la classe IN est simulée');
      }
      const type = typeof toks[i] === 'string' ? toks[i].toUpperCase() : '';
      if (!type || DNS_TYPES.indexOf(type) < 0 || type === 'ANY') throw new Error('type d\'enregistrement inconnu : ' + (typeof toks[i] === 'string' ? toks[i] : '(vide)'));
      const data = parseRdata(type, toks.slice(i + 1), org);
      records.push({ name: owner, ttl: rttl === null ? ttl : rttl, class: 'IN', type: type, data: data, ligne: ligne });
      last = owner;
    } catch (e) {
      errors.push({ ligne: ligne, message: e.message });
    }
  }
  if (buf) errors.push({ ligne: bufLine, message: 'parenthèse ouverte jamais refermée' });
  return { origin: org, records: records, errors: errors };
};

function objToTokens(type, v) {
  if (type === 'MX') return [String(v.preference), v.exchange];
  if (type === 'SOA') return [v.mname, v.rname, String(v.serial), String(v.refresh), String(v.retry), String(v.expire), String(v.minimum)];
  if (type === 'SRV') return [String(v.priority), String(v.weight), String(v.port), v.target];
  return [String(v)];
}

function indexZone(z) {
  z.byName = new Map();
  z.names = new Set([z.origin]);
  z.cuts = new Set();
  z.soa = null;
  for (const r of z.records) {
    if (!isSubdomain(r.name, z.origin)) continue;
    if (!z.byName.has(r.name)) z.byName.set(r.name, []);
    z.byName.get(r.name).push(r);
    for (let n = r.name; n && n !== z.origin; n = parentName(n)) z.names.add(n);
    if (r.type === 'NS' && r.name !== z.origin) z.cuts.add(r.name);
    if (r.type === 'SOA' && r.name === z.origin) z.soa = r;
  }
  /* Erreur qui empêche BIND de charger la zone (named-checkzone : « CNAME and other
   * data », puis « not loaded due to errors ») : le serveur répond SERVFAIL. */
  z.fatal = null;
  for (const [name, rrs] of z.byName) {
    if (rrs.some(function (r) { return r.type === 'CNAME'; }) && rrs.some(function (r) { return r.type !== 'CNAME'; })) {
      const ln = rrs.filter(function (r) { return r.type === 'CNAME'; })[0].ligne;
      z.fatal = { nom: name, ligne: ln || null, message: name + ' : CNAME and other data' };
      break;
    }
  }
  return z;
}

/* Zone : texte au format maître, ou objet { origin, ttl, records: [...] } où chaque
 * enregistrement est une ligne de zone ou un objet { name, type, value, ttl }. */
function compileZone(z) {
  let parsed;
  if (typeof z === 'string') parsed = dns.parseZone(z);
  else if (z.text || z.file) parsed = dns.parseZone(z.text || z.file, z.origin, { ttl: z.ttl });
  else {
    const org = dnsName(z.origin || '.');
    const recs = [];
    const errs = [];
    asArray(z.records).forEach(function (r, k) {
      if (typeof r === 'string') {
        const pz = dns.parseZone(r, org, { ttl: z.ttl });
        pz.records.forEach(function (x) { x.ligne = k + 1; recs.push(x); });
        pz.errors.forEach(function (e) { errs.push({ ligne: k + 1, message: e.message }); });
        return;
      }
      try {
        const type = String(r.type || '').toUpperCase();
        if (DNS_TYPES.indexOf(type) < 0 || type === 'ANY') throw new Error('type d\'enregistrement inconnu : ' + r.type);
        const val = r.data !== undefined ? r.data : r.value;
        const toks = (val !== null && typeof val === 'object') ? objToTokens(type, val) : zoneTokens(String(val));
        recs.push({ name: dnsName(r.name, org), ttl: r.ttl === undefined ? (z.ttl === undefined ? 3600 : Number(z.ttl)) : Number(r.ttl), class: 'IN', type: type, data: parseRdata(type, toks, org), ligne: k + 1 });
      } catch (e) {
        errs.push({ ligne: k + 1, message: e.message });
      }
    });
    parsed = { origin: org, records: recs, errors: errs };
  }
  return indexZone(parsed);
}
dns.compileZone = compileZone;

function rdataText(r) {
  const d = r.data;
  switch (r.type) {
    case 'MX': return d.preference + ' ' + d.exchange;
    case 'SOA': return d.mname + ' ' + d.rname + ' ' + d.serial + ' ' + d.refresh + ' ' + d.retry + ' ' + d.expire + ' ' + d.minimum;
    case 'SRV': return d.priority + ' ' + d.weight + ' ' + d.port + ' ' + d.target;
    case 'TXT': return '"' + d + '"';
    default: return String(d);
  }
}
dns.rdataText = rdataText;

function rrText(r) {
  return r.name + '\t' + r.ttl + '\tIN\t' + r.type + '\t' + rdataText(r);
}
dns.rrText = rrText;

function rrset(z, name, type) {
  return (z.byName.get(name) || []).filter(function (r) { return type === 'ANY' || r.type === type; });
}

/* SOA d'une réponse négative : TTL = min(TTL du SOA, champ minimum) (RFC 2308 §5). */
function negSoa(z) {
  if (!z.soa) return [];
  return [Object.assign({}, z.soa, { ttl: Math.min(z.soa.ttl, z.soa.data.minimum) })];
}

function additionalFor(z, rrs) {
  const out = [];
  for (const r of rrs) {
    const target = r.type === 'NS' ? r.data : (r.type === 'MX' ? r.data.exchange : (r.type === 'SRV' ? r.data.target : null));
    if (!target || !isSubdomain(target, z.origin)) continue;
    for (const a of rrset(z, target, 'A').concat(rrset(z, target, 'AAAA'))) if (out.indexOf(a) < 0) out.push(a);
  }
  return out;
}

/* Réponse d'un serveur qui fait autorité sur la zone z (RFC 1034 §4.3.2). */
function authAnswer(z, qname, qtype, depth) {
  depth = depth || 0;
  const res = { aa: true, rcode: 'NOERROR', answer: [], authority: [], additional: [], kind: 'answer', zone: z.origin };
  const chain = [];
  for (let n = qname; n && n !== z.origin; n = parentName(n)) chain.unshift(n);
  for (const n of chain) {
    if (z.cuts.has(n)) {
      const ns = rrset(z, n, 'NS');
      res.aa = false;
      res.kind = 'referral';
      res.cut = n;
      res.authority = ns.slice();
      res.additional = additionalFor(z, ns);
      return res;
    }
  }
  let here = z.byName.get(qname);
  let synth = false;
  if (!here || !here.length) {
    if (!z.names.has(qname)) {
      let ce = parentName(qname);
      while (ce && !z.names.has(ce)) ce = parentName(ce);
      const wild = ce === '.' ? '*.' : '*.' + ce;
      const w = z.byName.get(wild);
      if (w && w.length) {
        here = w.map(function (r) { return Object.assign({}, r, { name: qname }); });
        synth = true;
      } else {
        res.kind = 'nxdomain';
        res.rcode = 'NXDOMAIN';
        res.authority = negSoa(z);
        return res;
      }
    } else {
      res.kind = 'nodata';
      res.authority = negSoa(z);
      return res;
    }
  }
  const cname = here.filter(function (r) { return r.type === 'CNAME'; });
  if (cname.length && qtype !== 'CNAME' && qtype !== 'ANY') {
    res.answer.push(cname[0]);
    const target = cname[0].data;
    if (isSubdomain(target, z.origin) && depth < DNS_MAX_CNAME && target !== qname) {
      const sub = authAnswer(z, target, qtype, depth + 1);
      res.answer = res.answer.concat(sub.answer);
      res.rcode = sub.rcode;
      if (sub.kind !== 'answer') {
        res.kind = sub.kind;
        res.authority = sub.authority;
        res.additional = sub.additional;
        if (sub.kind === 'referral') res.cut = sub.cut;
      }
    } else if (depth >= DNS_MAX_CNAME || target === qname) {
      res.kind = 'boucle';
    }
    return res;
  }
  const rs = here.filter(function (r) { return qtype === 'ANY' || r.type === qtype; });
  if (rs.length) {
    res.answer = rs;
    res.additional = additionalFor(z, rs);
    res.wildcard = synth;
    return res;
  }
  res.kind = 'nodata';
  res.authority = negSoa(z);
  return res;
}
dns.authAnswer = function (zone, qname, qtype) {
  const z = zone.byName ? zone : compileZone(zone);
  return authAnswer(z, dnsName(qname), String(qtype || 'A').toUpperCase());
};

function nameWire(n) {
  return n === '.' ? 1 : n.length + 1;
}

/* Taille approximative du message sur le fil : sans compression des noms ni EDNS. */
function dnsWireLen(m) {
  let len = 12 + nameWire(m.question.name) + 4;
  for (const r of [].concat(m.answer || [], m.authority || [], m.additional || [])) {
    let rd;
    switch (r.type) {
      case 'A': rd = 4; break;
      case 'AAAA': rd = 16; break;
      case 'MX': rd = 2 + nameWire(r.data.exchange); break;
      case 'SOA': rd = nameWire(r.data.mname) + nameWire(r.data.rname) + 20; break;
      case 'SRV': rd = 6 + nameWire(r.data.target); break;
      case 'TXT': rd = r.data.length + Math.max(1, Math.ceil(r.data.length / 255)); break;
      default: rd = nameWire(String(r.data));
    }
    len += nameWire(r.name) + 10 + rd;
  }
  return len;
}

function dnsFlags(m) {
  return ['qr', 'aa', 'tc', 'rd', 'ra'].filter(function (f) { return m[f]; }).join(' ');
}

function dnsSummary(m) {
  const c = { id: m.id, sens: m.qr ? 'réponse' : 'requête', question: m.question.name + ' ' + m.question.type, drapeaux: dnsFlags(m) };
  if (m.qr) {
    c.statut = m.rcode;
    c.reponses = m.answer.length;
    c.autorite = m.authority.length;
    c.additionnel = m.additional.length;
    if (m.answer.length) c.premiere_reponse = rrText(m.answer[0]);
    else if (m.authority.length) c.premiere_autorite = rrText(m.authority[0]);
  }
  return c;
}

function svcZones(svc) {
  if (!svc._z) svc._z = asArray(svc.zones).map(compileZone);
  return svc._z;
}

function findZone(zones, qname) {
  let best = null;
  for (const z of zones) if (isSubdomain(qname, z.origin) && (!best || z.origin.length > best.origin.length)) best = z;
  return best;
}

function dnsCache(run, N) {
  const st = run.net.state.dns;
  st[N.id] = st[N.id] || {};
  return st[N.id];
}

function cachePut(run, N, name, type, rrs, neg) {
  const ttl = neg ? neg.ttl : Math.min.apply(null, rrs.map(function (r) { return r.ttl; }));
  if (!(ttl > 0)) return;
  dnsCache(run, N)[name + '|' + type] = { rrs: rrs.map(function (r) { return Object.assign({}, r); }), neg: neg || null, expires: nowS(run) + ttl, stored: nowS(run), ttl: ttl };
}

function cacheGet(run, N, name, type) {
  const c = dnsCache(run, N);
  const k = name + '|' + type;
  const e = c[k];
  if (!e) return null;
  const left = Math.floor(e.expires - nowS(run));
  if (left <= 0) { delete c[k]; return null; }
  return {
    rrs: e.rrs.map(function (r) { return Object.assign({}, r, { ttl: left }); }),
    neg: e.neg ? Object.assign({}, e.neg, { soa: Object.assign({}, e.neg.soa, { ttl: left }) }) : null,
    left: left, stored: e.stored,
  };
}

function cacheRrsets(run, N, rrs, bailiwick) {
  const groups = {};
  for (const r of rrs) {
    if (bailiwick && !isSubdomain(r.name, bailiwick)) continue;
    const k = r.name + '|' + r.type;
    (groups[k] = groups[k] || []).push(r);
  }
  for (const k of Object.keys(groups)) {
    const g = groups[k];
    cachePut(run, N, g[0].name, g[0].type, g);
  }
}

/* Envoie une requête DNS en UDP sur le réseau simulé et rappelle cb(réponse) ou
 * cb(null, { delai | icmp | errno }) au bout du délai. */
function dnsQuery(run, N, dstIp, port, question, rd, timeoutMs, cb) {
  const st = run.net.state;
  st.dnsId = ((st.dnsId || 0x1a2b) + 7919) & 0xffff;
  const id = st.dnsId;
  const msg = { id: id, qr: false, opcode: 'QUERY', rd: !!rd, question: question, answer: [], authority: [], additional: [] };
  const lport = ephemeralPort(run, N);
  let done = false;
  const sock = { node: N.id, proto: 'udp', role: 'client', lport: lport, raddr: dstIp, rport: port, expectFrom: dstIp, closed: false };
  const finish = function (resp, err) {
    if (done) return;
    done = true;
    sock.closed = true;
    timer.cancelled = true;
    cb(resp, err);
  };
  sock.onPacket = function (p) {
    if (p.app && p.app.kind === 'dns' && p.app.msg.qr && p.app.msg.id === id) finish({ msg: p.app.msg, from: p.src });
  };
  sock.onError = function (p) { finish(null, { icmp: { type: p.icmp.type, code: p.icmp.code, depuis: p.src } }); };
  sock.onLocalError = function (errno) { finish(null, { errno: errno }); };
  run.sockets.push(sock);
  const timer = run.setTimer(timeoutMs, function () { finish(null, { delai: true }); });
  const p = mkPkt({ src: null, dst: dstIp, proto: 'udp', len: 28 + dnsWireLen(msg), ttl: 64, udp: { sport: lport, dport: port }, app: { kind: 'dns', msg: msg }, meta: { sens: 'aller', origin: N.id } });
  run.ev({ noeud: N.id, type: 'dns-requete', couche: 7, sens: 'aller', texte: N.id + ' demande « ' + question.name + ' ' + question.type + ' » à ' + dstIp + ' (UDP ' + port + (rd ? ', récursion demandée' : ', sans récursion') + ').', paquet: snapshot(p) });
  ipOutput(run, N, p, { sock: sock });
}

function describeAuth(a) {
  if (a.kind === 'referral') return 'renvoi vers les serveurs de ' + a.cut + ' (' + a.authority.map(function (r) { return r.data; }).join(', ') + ')';
  if (a.kind === 'nxdomain') return 'le nom n\'existe pas (NXDOMAIN)';
  if (a.kind === 'nodata') return 'le nom existe mais sans enregistrement de ce type (NODATA)';
  return a.answer.map(rdataText).join(', ');
}

function dnsServe(run, N, svc, p) {
  const q = p.app && p.app.msg;
  if (!q || q.qr) return;
  const send = function (m0) {
    const m = Object.assign({ id: q.id, qr: true, opcode: 'QUERY', aa: false, tc: false, rd: q.rd, ra: false, rcode: 'NOERROR', question: q.question, answer: [], authority: [], additional: [] }, m0);
    const rep = mkPkt({ src: p.dst, dst: p.src, proto: 'udp', len: 28 + dnsWireLen(m), ttl: 64, udp: { sport: p.udp.dport, dport: p.udp.sport }, app: { kind: 'dns', msg: m }, meta: { sens: 'retour', origin: N.id } });
    run.ev({ noeud: N.id, type: 'dns-reponse', couche: 7, sens: 'retour', texte: N.id + ' répond ' + m.rcode + (m.answer.length ? ' avec ' + m.answer.length + ' enregistrement(s)' : '') + (m.aa ? ' (fait autorité)' : '') + ' à ' + p.src + '.', paquet: snapshot(rep) });
    ipOutput(run, N, rep, {});
  };
  const qn = q.question.name;
  const qt = q.question.type;
  const z = findZone(svcZones(svc), qn);
  if (z && z.fatal) {
    const d = diag.make('DNS_SERVFAIL', { noeud: N.id, champ: 'services[' + svc.index + '].zones', couche: 7 }, N.id + ' n\'a pas pu charger la zone ' + z.origin + ' (' + z.fatal.message + (z.fatal.ligne ? ', ligne ' + z.fatal.ligne : '') + ') : il répond SERVFAIL pour tout nom de cette zone.');
    run.ev({ noeud: N.id, type: 'dns-autorite', couche: 7, texte: d.constat, diag: d });
    send({ rcode: 'SERVFAIL', ra: !!svc.recursion });
    return;
  }
  if (z) {
    const a = authAnswer(z, qn, qt);
    run.ev({ noeud: N.id, type: 'dns-autorite', couche: 7, texte: N.id + ' fait autorité sur la zone ' + z.origin + ' : ' + describeAuth(a) + '.' });
    /* BIND 9.18, minimal-responses no-auth-recursive (valeur par défaut) : une réponse
     * positive à une requête sans récursion (RD = 0) porte les NS de la zone en autorité
     * et leur colle en additionnel ; une requête récursive (RD = 1) ne les reçoit pas. */
    let authority = a.authority;
    let additional = a.additional;
    if (!q.rd && a.kind === 'answer' && a.answer.length) {
      const apexNs = rrset(z, z.origin, 'NS');
      const dup = a.answer.some(function (r) { return r.type === 'NS' && r.name === z.origin; });
      if (apexNs.length && !dup) {
        authority = authority.concat(apexNs);
        additional = additional.slice();
        for (const g of additionalFor(z, apexNs)) if (additional.indexOf(g) < 0) additional.push(g);
      }
    }
    send({ aa: a.aa, ra: !!svc.recursion, rcode: a.rcode, answer: a.answer, authority: authority, additional: additional });
    return;
  }
  const recursive = !!(svc.recursion || (svc.forwarders && svc.forwarders.length));
  if (!recursive) {
    /* Requête itérative (sans récursion, venue d'un résolveur) : c'est le résolveur qui
     * diagnostique la délégation boiteuse. Requête récursive : le client a interrogé le
     * mauvais serveur. */
    const d = q.rd ? diag.make('DNS_REFUSE', { noeud: N.id, champ: 'services', couche: 7 }, N.id + ' ne fait pas autorité sur ' + qn + ' et n\'offre pas la récursion : il répond REFUSED.') : null;
    run.ev({ noeud: N.id, type: 'dns-refus', couche: 7, texte: N.id + ' ne fait pas autorité sur ' + qn + ' et n\'offre pas la récursion : il répond REFUSED.', diag: d });
    send({ rcode: 'REFUSED' });
    return;
  }
  if (svc.allowRecursion && !asArray(svc.allowRecursion).some(function (c) { return ip.contains(c, p.src); })) {
    const d = diag.make('DNS_REFUSE', { noeud: N.id, champ: 'services', couche: 7 }, N.id + ' n\'accepte la récursion que pour ' + asArray(svc.allowRecursion).join(', ') + ' : il refuse la requête de ' + p.src + '.');
    run.ev({ noeud: N.id, type: 'dns-refus', couche: 7, texte: d.constat, diag: d });
    send({ rcode: 'REFUSED', ra: true });
    return;
  }
  if (!q.rd) {
    const c = cacheGet(run, N, qn, qt);
    run.ev({ noeud: N.id, type: 'dns-cache', couche: 7, texte: N.id + ' reçoit une requête sans récursion : il ne répond que depuis son cache (' + (c ? 'trouvé' : 'rien') + ').' });
    send({ ra: true, rcode: c ? 'NOERROR' : 'SERVFAIL', answer: c && !c.neg ? c.rrs : [], authority: c && c.neg ? [c.neg.soa] : [] });
    return;
  }
  recurse(run, N, svc, qn, qt, { depth: 0, prefix: [], cnames: [qn] }, function (r) {
    const extra = [];
    for (const x of r.answer) {
      const target = x.type === 'NS' ? x.data : (x.type === 'MX' ? x.data.exchange : (x.type === 'SRV' ? x.data.target : null));
      if (!target) continue;
      const a = cacheGet(run, N, target, 'A');
      if (a && !a.neg) extra.push.apply(extra, a.rrs);
    }
    send({ ra: true, rcode: r.rcode, answer: r.answer, authority: r.authority || [], additional: extra });
  });
}

function rootHints(run, svc) {
  if (svc.roots) {
    return asArray(svc.roots).map(function (x) { return typeof x === 'string' ? { name: x, ip: x } : { name: dnsName(x.name), ip: x.ip }; });
  }
  /* Indices racine implicites : les serveurs de la topologie qui servent la zone « . ». */
  const out = [];
  for (const M of run.net.c.nodes.values()) {
    if (!M.l3) continue;
    for (const s of M.services) {
      if (s.type !== 'dns' || s._twin) continue;
      if (svcZones(s).some(function (z) { return z.origin === '.'; })) {
        const a = run.net.addressOf(M.id);
        if (a) out.push({ name: M.id, ip: a });
      }
    }
  }
  return out;
}

function nsAddresses(run, N, nsRrs) {
  const out = [];
  for (const r of nsRrs) {
    const a = cacheGet(run, N, r.data, 'A');
    if (a && !a.neg) for (const x of a.rrs) out.push({ name: r.data, ip: x.data });
  }
  return out;
}

function dnsStep(run, N, ctx, step, d) {
  run.dnsSteps = run.dnsSteps || [];
  run.dnsSteps.push(step);
  run.ev({ noeud: N.id, type: 'dns-etape', couche: 7, texte: N.id + ' (résolveur) : ' + step.serveur + ' (' + step.ip + ') pour « ' + step.question + ' » : ' + step.resultat + '.', etape_dns: step, diag: d || null });
}

/* Résolution itérative depuis la délégation connue la plus proche (RFC 1034 §5.3.3). */
function recurse(run, N, svc, qname, qtype, ctx, cb) {
  ctx.count = (ctx.count || 0) + 1;
  if (ctx.count > DNS_MAX_STEPS) return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'trop d\'étapes' });
  const nx = cacheGet(run, N, qname, '*');
  if (nx) {
    run.ev({ noeud: N.id, type: 'dns-cache', couche: 7, texte: N.id + ' trouve dans son cache que ' + qname + ' n\'existe pas (encore ' + nx.left + ' s).' });
    return cb({ rcode: 'NXDOMAIN', answer: ctx.prefix, authority: [nx.neg.soa], cache: true });
  }
  const hit = cacheGet(run, N, qname, qtype);
  if (hit) {
    run.ev({ noeud: N.id, type: 'dns-cache', couche: 7, texte: N.id + ' répond depuis son cache pour ' + qname + ' ' + qtype + ' (TTL restant ' + hit.left + ' s).' });
    if (hit.neg) return cb({ rcode: 'NOERROR', answer: ctx.prefix, authority: [hit.neg.soa], cache: true });
    return cb({ rcode: 'NOERROR', answer: ctx.prefix.concat(hit.rrs), cache: true });
  }
  if (qtype !== 'CNAME') {
    const ch = cacheGet(run, N, qname, 'CNAME');
    if (ch && !ch.neg) return followCname(run, N, svc, ch.rrs[0], qtype, ctx, cb);
  }
  if (svc.forwarders && asArray(svc.forwarders).length) return forwardTo(run, N, svc, qname, qtype, asArray(svc.forwarders), 0, ctx, cb);
  let zone = null;
  let servers = null;
  for (let n = qname; n; n = parentName(n)) {
    const ns = cacheGet(run, N, n, 'NS');
    if (ns && !ns.neg) {
      const addrs = nsAddresses(run, N, ns.rrs);
      if (addrs.length) { zone = n; servers = addrs; break; }
    }
  }
  if (!servers) { zone = '.'; servers = rootHints(run, svc); }
  if (!servers.length) {
    run.ev({ noeud: N.id, type: 'dns-etape', couche: 7, texte: N.id + ' ne connaît aucun serveur racine : la récursion est impossible.' });
    return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'aucun serveur racine' });
  }
  askServers(run, N, svc, qname, qtype, zone, servers, 0, ctx, cb);
}

function followCname(run, N, svc, crr, qtype, ctx, cb) {
  const target = crr.data;
  ctx.prefix = ctx.prefix.concat([crr]);
  if (ctx.cnames.indexOf(target) >= 0 || ctx.cnames.length > DNS_MAX_CNAME) {
    const d = diag.make('DNS_BOUCLE_CNAME', { noeud: N.id, nom: ctx.cnames[0], couche: 7 }, 'Les alias à partir de ' + ctx.cnames[0] + ' forment une boucle ou une chaîne trop longue : ' + ctx.cnames.concat([target]).join(' → ') + '.');
    run.ev({ noeud: N.id, type: 'dns-etape', couche: 7, texte: d.constat, diag: d });
    return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'boucle CNAME' });
  }
  ctx.cnames.push(target);
  return recurse(run, N, svc, target, qtype, ctx, cb);
}

function forwardTo(run, N, svc, qname, qtype, fwd, idx, ctx, cb) {
  if (idx >= fwd.length) return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'aucun redirecteur n\'a répondu' });
  const step = { serveur: fwd[idx], ip: fwd[idx], zone: null, question: qname + ' ' + qtype, resultat: null };
  dnsQuery(run, N, fwd[idx], 53, { name: qname, type: qtype }, true, DNS_RECURSE_TIMEOUT_MS, function (resp) {
    if (!resp || resp.msg.rcode === 'SERVFAIL' || resp.msg.rcode === 'REFUSED') {
      step.resultat = resp ? resp.msg.rcode : 'pas de réponse';
      dnsStep(run, N, ctx, step);
      return forwardTo(run, N, svc, qname, qtype, fwd, idx + 1, ctx, cb);
    }
    const m = resp.msg;
    step.resultat = m.rcode + (m.answer.length ? ' : ' + m.answer.map(rdataText).join(', ') : '');
    dnsStep(run, N, ctx, step);
    cacheRrsets(run, N, m.answer);
    if (m.rcode === 'NXDOMAIN' && m.authority[0]) cachePut(run, N, qname, '*', [], { ttl: m.authority[0].ttl, soa: m.authority[0], rcode: 'NXDOMAIN' });
    else if (!m.answer.length && m.authority[0] && m.authority[0].type === 'SOA') cachePut(run, N, qname, qtype, [], { ttl: m.authority[0].ttl, soa: m.authority[0], rcode: 'NOERROR' });
    cb({ rcode: m.rcode, answer: ctx.prefix.concat(m.answer), authority: m.authority });
  });
}

function askServers(run, N, svc, qname, qtype, zone, servers, idx, ctx, cb) {
  if (idx >= servers.length) {
    return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'aucun serveur de la zone ' + zone + ' n\'a répondu utilement' });
  }
  const srv = servers[idx];
  const step = { serveur: srv.name, ip: srv.ip, zone: zone, question: qname + ' ' + qtype, resultat: null };
  dnsQuery(run, N, srv.ip, 53, { name: qname, type: qtype }, false, DNS_RECURSE_TIMEOUT_MS, function (resp, err) {
    if (!resp) {
      step.resultat = err && err.icmp ? 'erreur ICMP « ' + icmpLabel(err.icmp.type, err.icmp.code) + ' »' : 'pas de réponse';
      const d = diag.make('DNS_SERVEUR_INJOIGNABLE', { noeud: N.id, zone: zone, couche: 7 }, 'Le résolveur ' + N.id + ' n\'obtient pas de réponse de ' + srv.name + ' (' + srv.ip + '), serveur de ' + zone + '.');
      dnsStep(run, N, ctx, step, d);
      return askServers(run, N, svc, qname, qtype, zone, servers, idx + 1, ctx, cb);
    }
    const m = resp.msg;
    if (m.rcode === 'REFUSED' || m.rcode === 'SERVFAIL' || m.rcode === 'NOTIMP') {
      step.resultat = m.rcode;
      const d = m.rcode === 'REFUSED' ? diag.make('DNS_DELEGATION_BOITEUSE', { noeud: srv.name, zone: zone === '.' ? qname : zone, couche: 7 }, srv.name + ' (' + srv.ip + ') est désigné pour ' + zone + ' mais refuse de répondre pour ' + qname + ' : il ne sert pas cette zone.') : null;
      dnsStep(run, N, ctx, step, d);
      return askServers(run, N, svc, qname, qtype, zone, servers, idx + 1, ctx, cb);
    }
    if (m.aa || m.answer.length) {
      if (m.rcode === 'NXDOMAIN') {
        step.resultat = 'NXDOMAIN';
        dnsStep(run, N, ctx, step);
        let last = qname;
        for (const r of m.answer) if (r.type === 'CNAME') { cachePut(run, N, r.name, 'CNAME', [r]); last = r.data; }
        if (m.authority[0]) cachePut(run, N, last, '*', [], { ttl: m.authority[0].ttl, soa: m.authority[0], rcode: 'NXDOMAIN' });
        return cb({ rcode: 'NXDOMAIN', answer: ctx.prefix.concat(m.answer), authority: m.authority });
      }
      let cur = qname;
      const collected = [];
      for (let guard = 0; guard <= DNS_MAX_CNAME; guard++) {
        const data = m.answer.filter(function (r) { return r.name === cur && (r.type === qtype || qtype === 'ANY'); });
        if (data.length) {
          collected.push.apply(collected, data);
          cachePut(run, N, cur, qtype, data);
          step.resultat = 'réponse : ' + data.map(rdataText).join(', ');
          dnsStep(run, N, ctx, step);
          cacheRrsets(run, N, m.additional, zone);
          return cb({ rcode: 'NOERROR', answer: ctx.prefix.concat(collected), authority: [] });
        }
        const cn = m.answer.find(function (r) { return r.name === cur && r.type === 'CNAME'; });
        if (!cn || qtype === 'CNAME') break;
        cachePut(run, N, cur, 'CNAME', [cn]);
        collected.push(cn);
        cur = cn.data;
        if (ctx.cnames.indexOf(cur) >= 0) break;
        ctx.cnames.push(cur);
      }
      if (cur !== qname) {
        step.resultat = 'alias vers ' + cur;
        dnsStep(run, N, ctx, step);
        ctx.prefix = ctx.prefix.concat(collected);
        /* La réponse est finale (NODATA au bout de l'alias) seulement si la zone qui a
         * répondu contient la cible : son SOA est alors en autorité. Le serveur interrogé
         * peut porter plusieurs zones (la racine et celle de l'alias, par exemple) :
         * la zone supposée interrogée (« . ») ne dit pas laquelle a répondu. Sinon,
         * le résolveur repart de la cible (RFC 1034 §5.3.3). */
        if (m.aa && m.authority.some(function (r) { return r.type === 'SOA' && isSubdomain(cur, r.name); }) && !m.authority.some(function (r) { return r.type === 'NS'; })) {
          if (m.authority[0] && m.authority[0].type === 'SOA') cachePut(run, N, cur, qtype, [], { ttl: m.authority[0].ttl, soa: m.authority[0], rcode: 'NOERROR' });
          return cb({ rcode: 'NOERROR', answer: ctx.prefix, authority: m.authority });
        }
        return recurse(run, N, svc, cur, qtype, ctx, cb);
      }
      step.resultat = 'NODATA (le nom existe, pas ce type)';
      dnsStep(run, N, ctx, step);
      if (m.authority[0] && m.authority[0].type === 'SOA') cachePut(run, N, qname, qtype, [], { ttl: m.authority[0].ttl, soa: m.authority[0], rcode: 'NOERROR' });
      return cb({ rcode: 'NOERROR', answer: ctx.prefix, authority: m.authority });
    }
    const ns = m.authority.filter(function (r) { return r.type === 'NS'; });
    const cut = ns.length ? ns[0].name : null;
    if (cut && isSubdomain(qname, cut) && cut !== zone && isSubdomain(cut, zone)) {
      cachePut(run, N, cut, 'NS', ns);
      cacheRrsets(run, N, m.additional.filter(function (r) { return r.type === 'A' || r.type === 'AAAA'; }), zone);
      step.resultat = 'renvoi vers ' + cut + ' (' + ns.map(function (r) { return r.data; }).join(', ') + ')';
      dnsStep(run, N, ctx, step);
      const next = nsAddresses(run, N, ns);
      if (next.length) return askServers(run, N, svc, qname, qtype, cut, next, 0, ctx, cb);
      const outside = ns.filter(function (r) { return !isSubdomain(r.data, cut); });
      if (!outside.length) {
        const d = diag.make('DNS_COLLE_MANQUANTE', { noeud: N.id, zone: cut, couche: 7 }, 'Les serveurs de ' + cut + ' (' + ns.map(function (r) { return r.data; }).join(', ') + ') portent des noms situés dans ' + cut + ' et le renvoi ne donne pas leur adresse : le résolveur ne peut pas les contacter.');
        run.ev({ noeud: N.id, type: 'dns-etape', couche: 7, texte: d.constat, diag: d });
        return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'colle manquante' });
      }
      if ((ctx.depth || 0) >= 3) return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'trop de résolutions imbriquées' });
      const target = outside[0].data;
      run.ev({ noeud: N.id, type: 'dns-etape', couche: 7, texte: N.id + ' doit d\'abord trouver l\'adresse du serveur ' + target + '.' });
      return recurse(run, N, svc, target, 'A', { depth: (ctx.depth || 0) + 1, prefix: [], cnames: [target], count: ctx.count }, function (r2) {
        const nx = nsAddresses(run, N, ns);
        if (!nx.length) return cb({ rcode: 'SERVFAIL', answer: ctx.prefix, raison: 'adresse du serveur introuvable' });
        askServers(run, N, svc, qname, qtype, cut, nx, 0, ctx, cb);
      });
    }
    step.resultat = 'réponse sans autorité ni renvoi utile (délégation boiteuse)';
    const d = diag.make('DNS_DELEGATION_BOITEUSE', { noeud: srv.name, zone: zone, couche: 7 }, srv.name + ' (' + srv.ip + ') est désigné pour ' + zone + ' mais ne répond pas avec autorité.');
    dnsStep(run, N, ctx, step, d);
    return askServers(run, N, svc, qname, qtype, zone, servers, idx + 1, ctx, cb);
  });
}

/* ---------- Client : fichier hosts, nsswitch, algorithme de recherche de glibc ---------- */

function hostsEntries(N) {
  const out = [];
  for (const h of asArray(N.dns.hosts)) {
    if (typeof h === 'string') {
      const t = h.replace(/#.*/, '').trim().split(/\s+/).filter(Boolean);
      if (t.length >= 2) out.push({ ip: t[0], names: t.slice(1).map(function (x) { return x.toLowerCase(); }) });
    } else if (h && h.ip) {
      out.push({ ip: h.ip, names: asArray(h.names || h.name).map(function (x) { return String(x).toLowerCase(); }) });
    }
  }
  return out;
}

function filesLookup(N, name, qtype) {
  const n = name.toLowerCase();
  const addrs = [];
  let canon = null;
  let aliases = [];
  /* nss_files : le premier nom de la première ligne trouvée est le nom canonique, les
   * autres noms de cette ligne sont ses alias (getent hosts les affiche). */
  for (const e of hostsEntries(N)) {
    const fam6 = !ip.isIPv4(e.ip);
    if ((qtype === 'A') === fam6) continue;
    if (e.names.indexOf(n) >= 0) {
      if (canon === null) { canon = e.names[0]; aliases = e.names.slice(1); }
      if (addrs.indexOf(e.ip) < 0) addrs.push(e.ip);
    }
  }
  return addrs.length ? { adresses: addrs, canon: canon, alias: aliases } : null;
}

/* Interroge les serveurs de resolv.conf dans l'ordre, « attempts » tours, « timeout »
 * secondes par essai. SERVFAIL ou REFUSED : serveur suivant. */
function stubQuery(run, N, name, qtype, cb) {
  const servers = N.dns.nameservers;
  let idx = 0;
  let attempt = 0;
  let answered = null;
  const essais = [];
  const next = function () {
    if (idx >= servers.length) { idx = 0; attempt++; }
    if (attempt >= Math.max(1, N.dns.attempts)) return cb({ statut: answered ? 'SERVFAIL' : 'DELAI', essais: essais, rcode: answered });
    const srv = servers[idx++];
    dnsQuery(run, N, srv, 53, { name: name, type: qtype }, true, N.dns.timeout * 1000, function (resp, err) {
      if (!resp) {
        essais.push({ serveur: srv, resultat: err && err.icmp ? 'erreur ICMP' : 'pas de réponse' });
        return next();
      }
      const m = resp.msg;
      if (m.rcode === 'SERVFAIL' || m.rcode === 'REFUSED' || m.rcode === 'NOTIMP') {
        essais.push({ serveur: srv, resultat: m.rcode });
        answered = m.rcode;
        return next();
      }
      essais.push({ serveur: srv, resultat: m.rcode });
      cb({ statut: m.rcode === 'NXDOMAIN' ? 'NXDOMAIN' : (m.answer.some(function (r) { return r.type === qtype; }) ? 'OK' : 'NODATA'), msg: m, serveur: srv, essais: essais });
    });
  };
  next();
}

/* res_nsearch (glibc) : le nom tel quel d'abord s'il compte au moins ndots points ou
 * finit par un point ; sinon chaque domaine de recherche, puis le nom tel quel. NXDOMAIN,
 * NODATA et SERVFAIL font passer au candidat suivant ; un délai arrête la liste. */
function stubSearch(run, N, name, qtype, cb) {
  if (!N.dns.nameservers.length) return cb({ statut: 'AUCUN_SERVEUR', candidats: [] });
  const trailing = name.endsWith('.');
  const base = trailing ? name.slice(0, -1) : name;
  const dots = (base.match(/\./g) || []).length;
  const asIs = dnsName(base + '.');
  const list = [];
  let triedAsIs = false;
  if (dots >= N.dns.ndots || trailing) { list.push({ nom: asIs, asis: true }); triedAsIs = true; }
  if (!trailing) {
    for (const s of N.dns.search) {
      const d = String(s).replace(/^\.+/, '');
      list.push({ nom: d === '' ? asIs : dnsName(base + '.' + dnsName(d)), asis: d === '' });
    }
  }
  const candidats = [];
  let k = 0;
  let stopped = false;
  const finalAsIs = function () {
    if (triedAsIs || trailing) return cb({ statut: last ? last.statut : 'NXDOMAIN', candidats: candidats });
    triedAsIs = true;
    stubQuery(run, N, asIs, qtype, function (r) {
      candidats.push({ nom: asIs, statut: r.statut, serveur: r.serveur || null });
      if (r.statut === 'OK') return cb(Object.assign({ candidats: candidats, nom: asIs }, r));
      cb({ statut: r.statut, candidats: candidats, msg: r.msg });
    });
  };
  let last = null;
  const step = function () {
    if (k >= list.length || stopped) return finalAsIs();
    const c = list[k++];
    if (c.asis && triedAsIs && k > 1) return step();
    stubQuery(run, N, c.nom, qtype, function (r) {
      candidats.push({ nom: c.nom, statut: r.statut, serveur: r.serveur || null });
      last = r;
      if (r.statut === 'OK') return cb(Object.assign({ candidats: candidats, nom: c.nom }, r));
      if (trailing) return cb({ statut: r.statut, candidats: candidats, msg: r.msg });
      if (r.statut === 'DELAI') stopped = true;
      step();
    });
  };
  step();
}

/* Résolution d'un nom comme getaddrinfo (getent ahostsv4 : A seulement) ou comme
 * getent hosts (d'abord AAAA, puis A), en suivant l'ordre de nsswitch. */
function resolveHost(run, N, name, opts, cb) {
  const fams = opts.mode === 'hosts' ? ['AAAA', 'A'] : ['A'];
  if (ip.isIPv4(name)) return cb({ ok: true, adresses: [name], source: 'litteral', essais: [] });
  const essais = [];
  let fi = 0;
  let si = 0;
  let lastDns = null;
  const next = function () {
    if (si >= N.dns.nsswitch.length) { si = 0; fi++; }
    if (fi >= fams.length) return cb({ ok: false, adresses: [], essais: essais, statut: lastDns ? lastDns.statut : 'NOTFOUND', dns: lastDns });
    const fam = fams[fi];
    const src = N.dns.nsswitch[si++];
    if (src === 'files') {
      const f = filesLookup(N, name, fam);
      essais.push({ source: 'files', type: fam, resultat: f ? f.adresses.join(', ') : 'absent' });
      run.ev({ noeud: N.id, type: 'resolution', couche: 7, texte: N.id + ' cherche ' + name + ' (' + fam + ') dans son fichier hosts : ' + (f ? 'trouvé, ' + f.adresses.join(', ') : 'absent') + '.' });
      if (f) return cb({ ok: true, adresses: f.adresses, canon: f.canon, alias: f.alias, source: 'files', type: fam, essais: essais });
      return next();
    }
    if (src === 'dns') {
      return stubSearch(run, N, name, fam, function (r) {
        lastDns = r;
        essais.push({ source: 'dns', type: fam, resultat: r.statut, candidats: r.candidats });
        if (r.statut === 'OK') {
          const recs = r.msg.answer.filter(function (x) { return x.type === fam; });
          return cb({ ok: true, adresses: recs.map(function (x) { return x.data; }), canon: recs[0].name.replace(/\.$/, ''), nom_interroge: r.nom, source: 'dns', type: fam, essais: essais, serveur: r.serveur, alias: r.msg.answer.filter(function (x) { return x.type === 'CNAME'; }).map(function (x) { return x.name.replace(/\.$/, ''); }) });
        }
        next();
      });
    }
    next();
  };
  next();
}

function dnsFailureDiag(run, N, res, nameForDiag, mark) {
  const own = pickDiag(run.diags.slice(mark), ['TTL_EXPIRE']);
  if (res === 'DELAI') return own || diag.make('DNS_SERVEUR_INJOIGNABLE', { noeud: N.id, couche: 7 }, 'Aucun serveur DNS de ' + N.id + ' ne répond.');
  if (res === 'SERVFAIL') return own || diag.make('DNS_SERVFAIL', { noeud: N.id, couche: 7 }, 'Le serveur DNS répond SERVFAIL pour ' + nameForDiag + '.');
  if (res === 'REFUSED') return own || diag.make('DNS_REFUSE', { noeud: N.id, couche: 7 }, 'Le serveur DNS refuse la requête pour ' + nameForDiag + '.');
  return null;
}

function opResolve(net, from, name, opts) {
  const run = new Run(net, opts);
  const N = net.l3(from);
  let out = null;
  const mark = run.diags.length;
  resolveHost(run, N, String(name), opts, function (r) { out = r; });
  run.drain();
  out = out || { ok: false, adresses: [], essais: [], statut: 'DELAI' };
  const res = Object.assign({ type: 'resolution', de: from, nom: name, mode: opts.mode || 'ahostsv4' }, out);
  res.diagnostic = res.ok ? null : resolutionDiag(run, N, String(name), res, mark);
  return opResult(run, res);
}

/* Diagnostic d'une résolution de nom en échec (getent, curl). */
function resolutionDiag(run, N, name, res, mark) {
  if (!N.dns.nameservers.length && N.dns.nsswitch.indexOf('dns') >= 0) {
    return diag.make('DNS_PAS_DE_SERVEUR', { noeud: N.id, champ: 'dns.nameservers', couche: 7 }, N.id + ' n\'a aucun serveur de noms et son fichier hosts ne connaît pas ' + name + '.');
  }
  const d = dnsFailureDiag(run, N, res.statut, name, mark);
  if (d) return d;
  if (res.dns && res.dns.candidats && res.dns.candidats.length) {
    const tried = res.dns.candidats.map(function (c) { return c.nom + ' (' + c.statut + ')'; }).join(', ');
    /* DNS_RECHERCHE seulement si le nom tapé n'a pas été essayé tel quel en premier
     * (moins de points que ndots, pas de point final) : c'est alors la liste de
     * recherche qui a choisi les noms interrogés. Sinon le nom lui-même n'existe pas,
     * ou n'a pas ce type : le statut de l'essai tel quel décide. */
    const base = name.replace(/\.$/, '');
    const asIs = dnsName(base + '.');
    const first = res.dns.candidats[0];
    const asIsTry = res.dns.candidats.find(function (c) { return c.nom === asIs; });
    const viaSearch = res.dns.candidats.length > 1 && first.nom !== asIs;
    const code = viaSearch ? 'DNS_RECHERCHE' : ((asIsTry ? asIsTry.statut : res.statut) === 'NODATA' ? 'DNS_NODATA' : 'DNS_NXDOMAIN');
    return diag.make(code, { noeud: N.id, nom: name, champ: code === 'DNS_RECHERCHE' ? 'dns.search' : null, couche: 7 }, N.id + ' a essayé : ' + tried + '.');
  }
  return diag.make('DNS_NXDOMAIN', { noeud: N.id, nom: name, couche: 7 }, N.id + ' ne trouve pas ' + name + '.');
}

function opDig(net, from, name, qtype, opts) {
  const run = new Run(net, opts);
  const N = net.l3(from);
  let qt = String(qtype || 'A').toUpperCase();
  let qname;
  if (opts.reverse || (qt === 'PTR' && (ip.isIPv4(String(name)) || ip.parse6(String(name)).ok))) { qname = dns.reverseName(String(name)); qt = 'PTR'; } else qname = dnsName(name);
  const server = opts.server ? (net.addressOf(opts.server) || opts.server) : N.dns.nameservers[0];
  const res = { type: 'dig', de: from, question: { nom: qname, type: qt }, serveur: server || null, statut: null, drapeaux: '', reponse: [], autorite: [], additionnel: [], etapes: [] };
  if (!server) {
    res.statut = 'AUCUN_SERVEUR';
    res.ok = false;
    res.diagnostic = diag.make('DNS_PAS_DE_SERVEUR', { noeud: N.id, champ: 'dns.nameservers', couche: 7 }, N.id + ' n\'a aucun serveur de noms configuré et aucun n\'est indiqué à dig.');
    return opResult(run, res);
  }
  const mark = run.diags.length;
  if (opts.trace) return opResult(run, digTrace(run, N, qname, qt, server, res, mark));
  let got = null;
  let err = null;
  dnsQuery(run, N, server, opts.port || 53, { name: qname, type: qt }, !opts.norecurse, (opts.timeout || 5) * 1000, function (r, e) { got = r; err = e; });
  run.drain();
  res.etapes = run.dnsSteps || [];
  if (!got) {
    res.statut = err && err.icmp ? 'REFUSE_ICMP' : (err && err.errno ? 'ERREUR_LOCALE' : 'DELAI');
    if (err && err.errno) res.errno = err.errno;
    res.ok = false;
    res.diagnostic = dnsFailureDiag(run, N, 'DELAI', qname, mark);
    return opResult(run, res);
  }
  const m = got.msg;
  Object.assign(res, { statut: m.rcode, drapeaux: dnsFlags(m), reponse: m.answer, autorite: m.authority, additionnel: m.additional, id: m.id, taille: dnsWireLen(m), depuis: got.from });
  res.ok = m.rcode === 'NOERROR' || m.rcode === 'NXDOMAIN';
  res.diagnostic = res.ok ? null : dnsFailureDiag(run, N, m.rcode, qname, mark);
  return opResult(run, res);
}

/* dig +trace : le client interroge lui-même chaque niveau, sans récursion. */
function digTrace(run, N, qname, qt, server, res, mark) {
  let roots = null;
  dnsQuery(run, N, server, 53, { name: '.', type: 'NS' }, true, 5000, function (r) { roots = r; });
  run.drain();
  if (!roots || !roots.msg.answer.length) {
    res.statut = 'DELAI';
    res.ok = false;
    res.diagnostic = dnsFailureDiag(run, N, 'DELAI', '.', mark);
    return res;
  }
  let servers = roots.msg.answer.filter(function (r) { return r.type === 'NS'; }).map(function (r) {
    const a = roots.msg.additional.find(function (x) { return x.name === r.data && x.type === 'A'; });
    return { name: r.data, ip: a ? a.data : null };
  }).filter(function (s) { return s.ip; });
  res.etapes.push({ serveur: server, zone: '.', question: '. NS', resultat: 'serveurs racine : ' + servers.map(function (s) { return s.name; }).join(', ') });
  let zone = '.';
  for (let guard = 0; guard < 16 && servers.length; guard++) {
    let resp = null;
    let used = null;
    for (const s of servers) {
      let r = null;
      dnsQuery(run, N, s.ip, 53, { name: qname, type: qt }, false, 5000, function (x) { r = x; });
      run.drain();
      if (r && r.msg.rcode !== 'REFUSED' && r.msg.rcode !== 'SERVFAIL') { resp = r; used = s; break; }
      res.etapes.push({ serveur: s.name, ip: s.ip, zone: zone, question: qname + ' ' + qt, resultat: r ? r.msg.rcode : 'pas de réponse' });
    }
    if (!resp) {
      res.statut = 'SERVFAIL';
      res.ok = false;
      res.diagnostic = pickDiag(run.diags.slice(mark)) || diag.make('DNS_SERVFAIL', { noeud: N.id, couche: 7 }, 'Aucun serveur de ' + zone + ' ne répond à ' + N.id + '.');
      return res;
    }
    const m = resp.msg;
    const ns = m.authority.filter(function (r) { return r.type === 'NS'; });
    if (!m.aa && !m.answer.length && ns.length && ns[0].name !== zone && isSubdomain(qname, ns[0].name)) {
      res.etapes.push({ serveur: used.name, ip: used.ip, zone: zone, question: qname + ' ' + qt, resultat: 'renvoi vers ' + ns[0].name, enregistrements: ns.concat(m.additional) });
      zone = ns[0].name;
      servers = ns.map(function (r) {
        const a = m.additional.find(function (x) { return x.name === r.data && x.type === 'A'; });
        return { name: r.data, ip: a ? a.data : null };
      }).filter(function (s) { return s.ip; });
      if (!servers.length) {
        res.statut = 'SERVFAIL';
        res.ok = false;
        res.diagnostic = diag.make('DNS_COLLE_MANQUANTE', { noeud: N.id, zone: zone, couche: 7 }, 'Le renvoi vers ' + zone + ' ne donne aucune adresse de serveur.');
        return res;
      }
      continue;
    }
    res.etapes.push({ serveur: used.name, ip: used.ip, zone: zone, question: qname + ' ' + qt, resultat: m.rcode + (m.answer.length ? ' : ' + m.answer.map(rdataText).join(', ') : ''), enregistrements: m.answer.concat(m.authority) });
    Object.assign(res, { statut: m.rcode, drapeaux: dnsFlags(m), reponse: m.answer, autorite: m.authority, additionnel: m.additional, depuis: resp.from });
    res.ok = true;
    res.diagnostic = null;
    return res;
  }
  res.statut = 'SERVFAIL';
  res.ok = false;
  res.diagnostic = pickDiag(run.diags.slice(mark));
  return res;
}

Net.prototype.dig = function (from, name, type, opts) { return opDig(this, from, name, type, opts || {}); };
Net.prototype.resolve = function (from, name, opts) { return opResolve(this, from, name, opts || {}); };

Net.prototype.dnsCache = function (id) {
  const st = this.state.dns[id] || {};
  const now = this.now;
  const out = [];
  for (const k of Object.keys(st)) {
    const e = st[k];
    if (e.expires <= now) continue;
    const parts = k.split('|');
    out.push({ nom: parts[0], type: parts[1] === '*' ? 'NXDOMAIN' : parts[1], negatif: !!e.neg, valeurs: e.rrs.map(rdataText), ttl_restant: Math.floor(e.expires - now) });
  }
  return out;
};

/* Remplace un ensemble d'enregistrements dans une zone servie par un nœud (pour
 * montrer le cache : l'ancienne valeur reste servie jusqu'à l'expiration du TTL). */
Net.prototype.updateRecord = function (nodeId, origin, rec) {
  const N = this.l3(nodeId);
  const org = dnsName(origin);
  for (const s of N.services) {
    if (s.type !== 'dns' || s._twin) continue;
    const z = svcZones(s).find(function (x) { return x.origin === org; });
    if (!z) continue;
    const name = dnsName(rec.name, org);
    const type = String(rec.type).toUpperCase();
    z.records = z.records.filter(function (r) { return !(r.name === name && r.type === type); });
    for (const v of asArray(rec.values || rec.value)) {
      z.records.push({ name: name, ttl: rec.ttl === undefined ? 3600 : Number(rec.ttl), class: 'IN', type: type, data: parseRdata(type, typeof v === 'object' ? objToTokens(type, v) : zoneTokens(String(v)), org) });
    }
    indexZone(z);
    return true;
  }
  return false;
};

render.dig = function (r) {
  const q = r.question;
  const out = ['; <<>> DiG <<>> ' + (r.serveur ? '@' + r.serveur + ' ' : '') + q.nom + ' ' + q.type];
  if (r.statut === 'AUCUN_SERVEUR') return out.concat([';; no servers could be reached']);
  if (r.statut === 'DELAI' || r.statut === 'REFUSE_ICMP' || r.statut === 'ERREUR_LOCALE') {
    return [';; communications error to ' + r.serveur + '#53: ' + (r.statut === 'REFUSE_ICMP' ? 'connection refused' : 'timed out')].concat(out, [';; no servers could be reached']);
  }
  if (r.etapes && r.etapes.length && r.reponse && r.type === 'dig' && r.trace) out.push('');
  out.push(';; ->>HEADER<<- opcode: QUERY, status: ' + r.statut + ', id: ' + (r.id || 0));
  out.push(';; flags: ' + r.drapeaux + '; QUERY: 1, ANSWER: ' + r.reponse.length + ', AUTHORITY: ' + r.autorite.length + ', ADDITIONAL: ' + r.additionnel.length);
  out.push('', ';; QUESTION SECTION:', ';' + q.nom + '\t\tIN\t' + q.type);
  const sec = function (title, rrs) {
    if (!rrs.length) return;
    out.push('', ';; ' + title + ' SECTION:');
    for (const x of rrs) out.push(rrText(x));
  };
  sec('ANSWER', r.reponse);
  sec('AUTHORITY', r.autorite);
  sec('ADDITIONAL', r.additionnel);
  out.push('', ';; SERVER: ' + (r.depuis || r.serveur) + '#53(' + (r.depuis || r.serveur) + ') (UDP)');
  return out;
};

render.getent = function (r) {
  if (!r.ok) return [];
  /* getent hosts (print_hosts) : une ligne par adresse de h_addr_list, chacune avec le
   * nom canonique et les alias. */
  if (r.mode === 'hosts') return r.adresses.map(function (a) { return a.padEnd(15) + ' ' + (r.canon || r.nom) + (r.alias && r.alias.length ? ' ' + r.alias.join(' ') : ''); });
  const out = [];
  r.adresses.forEach(function (a, k) {
    out.push(a.padEnd(15) + ' STREAM ' + (k === 0 ? (r.canon || r.nom) : ''));
    out.push(a.padEnd(15) + ' DGRAM  ');
    out.push(a.padEnd(15) + ' RAW    ');
  });
  return out;
};

/* ======================================================================
 * 10. TLS (chaîne, dates, noms, SNI) et HTTP (serveurs, proxys, répartiteurs)
 * ====================================================================== */

const tls = {};
NetSim.tls = tls;

/* Messages d'OpenSSL (X509_verify_cert_error_string) repris par curl. */
const OPENSSL_ERR = {
  9: 'certificate is not yet valid',
  10: 'certificate has expired',
  18: 'self-signed certificate',
  19: 'self-signed certificate in certificate chain',
  20: 'unable to get local issuer certificate',
  2: 'unable to get issuer certificate',
  /* 79 depuis OpenSSL 3.0 (24 en 1.1.1, devenu X509_V_ERR_NO_ISSUER_PUBLIC_KEY). */
  79: 'invalid CA certificate',
};

function cnOf(subject) {
  if (!subject) return null;
  const m = /(?:^|[,/]\s*)CN\s*=\s*([^,/]+)/i.exec(String(subject));
  return m ? m[1].trim() : (String(subject).indexOf('=') < 0 ? String(subject).trim() : null);
}

/* Joker : seulement l'étiquette la plus à gauche, une seule étiquette couverte, et au
 * moins deux étiquettes après lui (règle de curl, RFC 6125 §6.4.3). */
function wildMatch(pattern, host) {
  const p = String(pattern).toLowerCase().replace(/\.$/, '');
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (p === h) return true;
  if (!p.startsWith('*.')) return false;
  const rest = p.slice(2);
  if (rest.split('.').length < 2) return false;
  const k = h.indexOf('.');
  return k > 0 && h.slice(k + 1) === rest;
}
tls.nameMatches = wildMatch;

/* Vérification du nom comme curl (ossl_verifyhost) : s'il existe au moins un nom
 * alternatif (DNS ou IP), seuls les SAN du bon type comptent ; sinon le CN. */
function hostMatch(cert, host) {
  const isIp = ip.isIPv4(host) || ip.parse6(host).ok;
  const sans = asArray(cert.san).map(String);
  const ipSans = sans.filter(function (s) { return /^IP:/i.test(s); }).map(function (s) { return s.slice(3).trim(); });
  const dnsSans = sans.filter(function (s) { return !/^IP:/i.test(s); }).map(function (s) { return s.replace(/^DNS:/i, '').trim(); });
  if (sans.length) {
    const ok = isIp ? ipSans.some(function (a) { return a === host || (ip.parse6(a).ok && ip.parse6(host).ok && ip.format6(a) === ip.format6(host)); }) : dnsSans.some(function (p) { return wildMatch(p, host); });
    return { ok: ok, via: 'SAN', noms: sans };
  }
  const cn = cnOf(cert.subject);
  return { ok: !!cn && (isIp ? cn === host : wildMatch(cn, host)), via: 'CN', noms: cn ? ['CN=' + cn] : [] };
}

function certMap(certs) {
  const m = new Map();
  for (const c of asArray(certs)) m.set(c.id, c);
  return m;
}

function dateMs(d) {
  const t = Date.parse(d);
  return isNaN(t) ? null : t;
}

/* Vérifie une chaîne présentée par un serveur, dans l'ordre d'OpenSSL : construction
 * de la chaîne (magasin de confiance d'abord), rôle d'autorité des émetteurs, dates de
 * la racine vers la feuille ; puis le nom, contrôlé par curl après la poignée de main.
 * o = { certificates, leaf, chain, trust, host, date } */
tls.verify = function (o) {
  const idx = o.certificates instanceof Map ? o.certificates : certMap(o.certificates);
  const now = dateMs(o.date || '2026-06-01T12:00:00Z');
  const errs = [];
  const leaf = idx.get(o.leaf);
  if (!leaf) return { ok: false, erreurs: [{ code: 'TLS_PAS_DE_CERTIFICAT', openssl: null, message: 'aucun certificat', certificat: o.leaf || null, profondeur: 0 }], chaine: [] };
  const trust = asArray(o.trust);
  const sent = asArray(o.chain).map(function (id) { return idx.get(id); }).filter(Boolean);
  /* Construction de la chaîne comme build_chain (OpenSSL 3) : l'émetteur est cherché
   * d'abord dans le magasin, puis parmi les certificats envoyés ; dès qu'un certificat
   * vient du magasin, la suite ne se cherche plus que dans le magasin. Sans confiance
   * partielle (défaut d'openssl verify), la chaîne doit finir sur un certificat
   * auto-signé du magasin ; avec (curl l'active), tout certificat du magasin l'ancre. */
  const partial = !!o.partialChain;
  const path = [leaf];
  const fromStore = [false];
  let anchored = false;
  let storeOnly = false;
  let cur = leaf;
  for (let guard = 0; guard < 10; guard++) {
    const k = path.length - 1;
    const issuerId = cur.issuer || cur.id;
    const selfSigned = issuerId === cur.id;
    if (fromStore[k] && (selfSigned || partial)) { anchored = true; break; }
    if (selfSigned) {
      /* Un auto-signé présent tel quel dans le magasin est remplacé par sa copie de
       * confiance : la chaîne est ancrée. */
      if (trust.indexOf(cur.id) >= 0) { fromStore[k] = true; anchored = true; break; }
      const n = path.length === 1 ? 18 : 19;
      errs.push({ code: n === 18 ? 'TLS_AUTO_SIGNE' : 'TLS_AC_INCONNUE', openssl: n, message: OPENSSL_ERR[n], certificat: cur.id, profondeur: k });
      break;
    }
    let issuer = trust.indexOf(issuerId) >= 0 ? idx.get(issuerId) || null : null;
    const stored = !!issuer;
    if (!issuer && !storeOnly) issuer = sent.find(function (c) { return c.id === issuerId; }) || null;
    if (!issuer) {
      if (fromStore.indexOf(true) >= 0) {
        errs.push({ code: 'TLS_ANCRE_NON_RACINE', openssl: 2, message: OPENSSL_ERR[2], certificat: cur.id, profondeur: k, manquant: issuerId });
      } else {
        const known = idx.get(issuerId);
        const intermediate = known && (known.issuer || known.id) !== known.id;
        errs.push({ code: intermediate || !known ? 'TLS_CHAINE_INCOMPLETE' : 'TLS_AC_INCONNUE', openssl: 20, message: OPENSSL_ERR[20], certificat: cur.id, profondeur: k, manquant: issuerId });
      }
      break;
    }
    path.push(issuer);
    fromStore.push(stored);
    if (stored) storeOnly = true;
    cur = issuer;
  }
  /* Dernier recours de la confiance partielle : la feuille elle-même est dans le magasin. */
  if (!anchored && partial && trust.indexOf(leaf.id) >= 0 && fromStore.indexOf(true) < 0) {
    errs.length = 0;
    path.length = 1;
    fromStore.length = 1;
    fromStore[0] = true;
    anchored = true;
  }
  for (let k = 1; k < path.length; k++) {
    if (!path[k].ca) errs.push({ code: 'TLS_EMETTEUR_NON_AC', openssl: 79, message: OPENSSL_ERR[79], certificat: path[k].id, profondeur: k });
  }
  for (let k = path.length - 1; k >= 0; k--) {
    const c = path[k];
    const nb = dateMs(c.notBefore);
    const na = dateMs(c.notAfter);
    if (nb !== null && now < nb) errs.push({ code: 'TLS_PAS_ENCORE_VALIDE', openssl: 9, message: OPENSSL_ERR[9], certificat: c.id, profondeur: k });
    if (na !== null && now > na) errs.push({ code: 'TLS_EXPIRE', openssl: 10, message: OPENSSL_ERR[10], certificat: c.id, profondeur: k });
  }
  let nom = null;
  if (o.host) {
    nom = hostMatch(leaf, o.host);
    if (!nom.ok) errs.push({ code: 'TLS_NOM_DIFFERENT', openssl: null, message: nom.via === 'SAN' ? 'no alternative certificate subject name matches target host name \'' + o.host + '\'' : 'certificate subject name \'' + (cnOf(leaf.subject) || '') + '\' does not match target host name \'' + o.host + '\'', certificat: leaf.id, profondeur: 0 });
  }
  return { ok: errs.length === 0, erreurs: errs, chaine: path.map(function (c) { return c.id; }), ancre: anchored ? path[path.length - 1].id : null, nom: nom };
};

/* Message de curl pour la première erreur (code de sortie 60). */
tls.curlMessage = function (e) {
  if (e.openssl) return 'curl: (60) SSL certificate problem: ' + e.message;
  if (e.code === 'TLS_NOM_DIFFERENT') return 'curl: (60) SSL: ' + e.message;
  return 'curl: (35) ' + e.message;
};

/* Certificat choisi par le serveur : d'après le SNI (exact, puis joker), sinon celui
 * par défaut. Un client qui se connecte par adresse IP n'envoie pas de SNI (RFC 6066). */
function selectCert(cfg, sni) {
  if (!cfg) return null;
  const map = cfg.sni || {};
  if (sni) {
    if (map[sni]) return { cert: map[sni], via: 'SNI ' + sni };
    for (const k of Object.keys(map)) if (map[k] && wildMatch(k, sni)) return { cert: map[k], via: 'SNI ' + k };
  }
  return cfg.cert || cfg.certificate ? { cert: cfg.cert || cfg.certificate, via: 'défaut' } : null;
}

const HTTP_REASON = { 200: 'OK', 201: 'Created', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

function parseUrl(u) {
  const m = /^(https?):\/\/(\[[^\]]+\]|[^/:]+)(?::(\d+))?(\/[^\s]*)?$/i.exec(String(u).trim());
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  return { scheme: scheme, host: m[2].replace(/^\[|\]$/g, ''), port: m[3] ? Number(m[3]) : (scheme === 'https' ? 443 : 80), path: m[4] || '/' };
}
NetSim.parseUrl = parseUrl;

function parseBackend(net, b) {
  const s = typeof b === 'string' ? b : (b.address || b.addr || ((b.host || b.node) + ':' + b.port));
  const k = s.lastIndexOf(':');
  const host = k > 0 ? s.slice(0, k) : s;
  const port = k > 0 ? Number(s.slice(k + 1)) : 80;
  const addr = ip.isIPv4(host) ? host : net.addressOf(host);
  return { label: (b && b.name) || s, ip: addr, port: port, host: host };
}

function routeFor(routes, host, path) {
  let best = null;
  for (const r of asArray(routes)) {
    const p = r.path || '/';
    if (r.host && !asArray(r.host).some(function (h) { return wildMatch(h, host); })) continue;
    if (path === p || path.indexOf(p.endsWith('/') ? p : p + '/') === 0 || p === '/') {
      if (!best || p.length > (best.path || '/').length) best = r;
    }
  }
  return best;
}

/* Envoie des données sur une connexion TCP établie, dans un sens, avec la découverte
 * de la MTU du chemin (voir tcpTransfer). */
function sendOnConn(run, net, c, dir, wantLen, label) {
  const cli = c._sock;
  const conn = c._conn;
  const N = net.l3(cli.node);
  const S = net.l3(conn.node);
  const sink = { got: false };
  if (dir === 'requete') {
    conn.onData = function () { sink.got = true; };
    return tcpTransfer(run, N, cli, conn, cli.peerMss || 536, sink, label, wantLen);
  }
  cli.onData = function () { sink.got = true; };
  const srvSock = { laddr: conn.laddr, lport: conn.lport, raddr: conn.raddr, rport: conn.rport, sens: 'retour', node: conn.node };
  return tcpTransfer(run, S, srvSock, cli, conn.peerMss || 536, sink, label, wantLen);
}

function curlConnectError(host, port, c) {
  const e = c.errno;
  if (e === 'ETIMEDOUT') return { code: 28, message: 'curl: (28) Failed to connect to ' + host + ' port ' + port + ' after ' + (c.attente_ms || 0) + ' ms: Timeout was reached' };
  if (e === 'ECONNREFUSED') return { code: 7, message: 'curl: (7) Failed to connect to ' + host + ' port ' + port + ' after 0 ms: Couldn\'t connect to server' };
  return { code: 7, message: 'curl: (7) Failed to connect to ' + host + ' port ' + port + ' after 0 ms: ' + (ERRNO_MSG[e] || e) };
}

function svcLabel(S, svc) {
  return S.id + ' (' + (svc ? svc.label : '?') + ')';
}

/* Une requête HTTP(S) d'un nœud vers ip:port, à travers le réseau simulé. */
function httpExchange(run, net, fromId, dstIp, port, req, opts, depth) {
  const res = { ok: false, statut: null, corps: null, chemin: [fromId], tls: null, erreur: null, diagnostic: null };
  if (depth > 4) { res.erreur = { code: 47, message: 'curl: (47) Maximum (4) redirects followed' }; return res; }
  const mark = run.diags.length;
  const c = opTcp(net, fromId, dstIp, port, { _run: run, timeout: opts.connectTimeout || 3 });
  if (!c.ok) {
    c.attente_ms = c.errno === 'ETIMEDOUT' ? (opts.connectTimeout || 3) * 1000 : 0;
    res.erreur = curlConnectError(req.hostLabel || dstIp, port, c);
    res.etape = 'tcp';
    res.errno = c.errno;
    res.diagnostic = c.diagnostic;
    return res;
  }
  const S = net.l3(c.serveur.noeud);
  const svc = c._conn.svc;
  res.chemin.push(S.id);
  res.serveur = { noeud: S.id, service: svc.label, source_vue: c.source_vue };
  /* Proxy de couche 4 : il relaie les octets, TLS compris, vers un serveur choisi. */
  if (svc.type === 'proxy' && (svc.mode === 'l4' || svc.mode === 'tcp')) {
    const be = pickBackend(run, net, S, svc);
    if (!be) {
      const d = diag.make('HTTP_503', { noeud: S.id, champ: 'services', couche: 4 }, 'Le répartiteur de couche 4 ' + S.id + ' n\'a aucun serveur en bon état : il ferme la connexion.');
      run.ev({ noeud: S.id, type: 'http', couche: 4, texte: d.constat, diag: d });
      res.erreur = { code: 52, message: 'curl: (52) Empty reply from server' };
      res.diagnostic = d;
      return res;
    }
    run.ev({ noeud: S.id, type: 'proxy', couche: 4, texte: S.id + ' relaie la connexion telle quelle (couche 4) vers ' + be.label + ' : le serveur voit l\'adresse de ' + S.id + ' comme source' + (req.scheme === 'https' ? ', et c\'est lui qui présente le certificat' : '') + '.' });
    const inner = httpExchange(run, net, S.id, be.ip, be.port, req, opts, depth + 1);
    inner.chemin = [fromId].concat(inner.chemin);
    if (!inner.ok && inner.etape === 'tcp') {
      res.erreur = { code: 52, message: 'curl: (52) Empty reply from server' };
      res.diagnostic = diag.make('HTTP_502', { noeud: S.id, couche: 4 }, S.id + ' n\'arrive pas à joindre ' + be.label + ' : ' + (inner.diagnostic ? inner.diagnostic.constat : inner.erreur.message));
      return res;
    }
    inner.serveur = Object.assign({}, inner.serveur, { via: S.id });
    return inner;
  }
  /* Poignée de main TLS. */
  if (req.scheme === 'https') {
    if (!svc.tls) {
      const d = diag.make('TLS_SANS_TLS', { noeud: S.id, champ: 'services', couche: 7 }, 'Le client parle TLS au service ' + svcLabel(S, svc) + ', qui ne répond pas en TLS.');
      run.ev({ noeud: S.id, type: 'tls', couche: 7, texte: d.constat, diag: d });
      res.erreur = { code: 35, message: 'curl: (35) OpenSSL: error:0A00010B:SSL routines::wrong version number' };
      res.diagnostic = d;
      return res;
    }
    const sni = (ip.isIPv4(req.host) || ip.parse6(req.host).ok) ? null : req.host;
    const sel = selectCert(svc.tls, sni);
    sendOnConn(run, net, c, 'requete', 52 + 517, 'ClientHello' + (sni ? ' (SNI ' + sni + ')' : ' (sans SNI)'));
    if (!sel) {
      const d = diag.make('TLS_PAS_DE_CERTIFICAT', { noeud: S.id, champ: 'services', couche: 7 }, 'Le service ' + svcLabel(S, svc) + ' n\'a aucun certificat à présenter' + (sni ? ' pour ' + sni : '') + '.');
      run.ev({ noeud: S.id, type: 'tls', couche: 7, texte: d.constat, diag: d });
      res.erreur = { code: 35, message: 'curl: (35) OpenSSL: error:0A000410:SSL routines::sslv3 alert handshake failure' };
      res.diagnostic = d;
      return res;
    }
    const hello = sendOnConn(run, net, c, 'reponse', 52 + 3000, 'ServerHello et certificats');
    if (!hello.ok) {
      res.erreur = { code: 28, message: 'curl: (28) SSL connection timeout' };
      res.etape = 'tls';
      res.diagnostic = hello.diagnostic || pickDiag(run.diags.slice(mark));
      return res;
    }
    const client = opts.tlsClient || { trust: net.l3(fromId).trust, host: req.host };
    const v = tls.verify({ certificates: net.topology.pki.certificates, leaf: sel.cert, chain: svc.tls.chain, trust: client.trust, host: client.host, date: net.date, partialChain: true });
    res.tls = { certificat: sel.cert, choix: sel.via, chaine: v.chaine, ancre: v.ancre, erreurs: v.erreurs, ok: v.ok };
    run.ev({ noeud: client.node || fromId, type: 'tls', couche: 7, texte: (client.node || fromId) + ' reçoit le certificat « ' + sel.cert + ' » (' + sel.via + ') : ' + (v.ok ? 'chaîne ' + v.chaine.join(' → ') + ' valide et nom couvert.' : v.erreurs.map(function (e) { return e.message + ' (' + e.certificat + ')'; }).join(' ; ') + '.') });
    if (!v.ok && !opts.insecure) {
      const e = v.erreurs[0];
      const d = diag.make(e.code, { noeud: S.id, champ: 'pki.certificates', couche: 7 }, 'Le certificat présenté par ' + svcLabel(S, svc) + ' est refusé : ' + e.message + ' (certificat « ' + e.certificat + ' », profondeur ' + e.profondeur + ').');
      run.ev({ noeud: fromId, type: 'tls', couche: 7, texte: d.constat, diag: d });
      res.erreur = { code: e.openssl || e.code === 'TLS_NOM_DIFFERENT' ? 60 : 35, message: tls.curlMessage(e) };
      res.diagnostic = d;
      return res;
    }
  }
  /* Requête HTTP. */
  const reqLen = 52 + 80 + req.host.length + req.path.length;
  const sent = sendOnConn(run, net, c, 'requete', reqLen, req.method + ' ' + req.path + ' (Host: ' + req.host + ')');
  if (!sent.ok) {
    res.erreur = { code: 28, message: 'curl: (28) Operation timed out' };
    res.diagnostic = sent.diagnostic || pickDiag(run.diags.slice(mark));
    return res;
  }
  if (req.scheme === 'http' && svc.tls && !svc.plain) {
    res.statut = 400;
    res.corps = 'The plain HTTP request was sent to HTTPS port';
    res.diagnostic = diag.make('TLS_SANS_TLS', { noeud: S.id, champ: 'services', couche: 7 }, 'Le client parle HTTP en clair au service TLS ' + svcLabel(S, svc) + '.');
    run.ev({ noeud: S.id, type: 'http', couche: 7, texte: S.id + ' reçoit une requête en clair sur un port TLS : il répond 400.', diag: res.diagnostic });
  } else if (svc.type === 'http') {
    serveStatic(run, net, S, svc, req, res);
  } else if (svc.type === 'proxy') {
    proxyL7(run, net, S, svc, c, req, opts, depth, res);
  } else {
    res.erreur = { code: 52, message: 'curl: (52) Empty reply from server' };
    res.diagnostic = diag.make('HTTP_STATUT', { noeud: S.id, champ: 'services', couche: 7 }, 'Le service ' + svcLabel(S, svc) + ' accepte la connexion mais ne parle pas HTTP.');
    run.ev({ noeud: S.id, type: 'http', couche: 7, texte: res.diagnostic.constat, diag: res.diagnostic });
    return res;
  }
  if (res.erreur) return res;
  const back = sendOnConn(run, net, c, 'reponse', 52 + 150 + String(res.corps || '').length, 'HTTP ' + res.statut + ' ' + (HTTP_REASON[res.statut] || ''));
  if (!back.ok) {
    res.statut = null;
    res.erreur = { code: 28, message: 'curl: (28) Operation timed out' };
    res.diagnostic = back.diagnostic || pickDiag(run.diags.slice(mark));
    return res;
  }
  res.ok = res.statut !== null && res.statut < 400;
  return res;
}

function serveStatic(run, net, S, svc, req, res) {
  let routes = svc.routes;
  if (svc.vhosts) {
    const vh = asArray(svc.vhosts).find(function (v) { return asArray(v.names || v.name).some(function (n) { return wildMatch(n, req.host); }); }) || asArray(svc.vhosts)[0];
    routes = vh ? vh.routes : [];
  }
  const r = routes ? routeFor(routes, req.host, req.path) : { path: '/', status: 200, body: svc.body || svc.label };
  if (!r) {
    res.statut = 404;
    res.corps = 'Not Found';
    res.diagnostic = diag.make('HTTP_404', { noeud: S.id, champ: 'services', couche: 7 }, S.id + ' ne sert pas ' + req.path + ' pour le site ' + req.host + '.');
  } else {
    res.statut = r.status || 200;
    res.corps = r.body !== undefined ? r.body : svc.label;
    if (r.redirect) res.location = r.redirect;
  }
  run.ev({ noeud: S.id, type: 'http', couche: 7, texte: S.id + ' sert ' + req.method + ' ' + req.path + ' (Host: ' + req.host + ') : ' + res.statut + ' ' + (HTTP_REASON[res.statut] || '') + '.', diag: res.diagnostic || null });
}

function healthState(net, S, svc) {
  const st = net.state;
  st.health = st.health || {};
  const k = S.id + ':' + svc.port;
  st.health[k] = st.health[k] || {};
  return st.health[k];
}

/* Sonde de santé d'un serveur d'arrière-plan : connexion TCP, ou requête HTTP dont le
 * statut doit valoir celui attendu (200 par défaut). Une sonde suffit (pas de compteurs
 * rise/fall). */
function probeBackend(run, net, S, svc, be) {
  const hc = svc.healthCheck || svc.health || { type: 'tcp' };
  const mark = run.diags.length;
  let ok;
  let why;
  if (hc.type === 'http' || hc.path) {
    const r = httpExchange(run, net, S.id, be.ip, be.port, { scheme: hc.tls ? 'https' : 'http', host: hc.host || be.ip, path: hc.path || '/', method: 'GET', hostLabel: be.ip }, { insecure: true, connectTimeout: hc.timeout || 2 }, 3);
    ok = !!(r.statut && r.statut === (hc.expect || 200));
    why = ok ? 'statut ' + r.statut : (r.statut ? 'statut ' + r.statut + ' au lieu de ' + (hc.expect || 200) : (r.erreur ? r.erreur.message : 'pas de réponse'));
  } else {
    const c = opTcp(net, S.id, be.ip, be.port, { _run: run, timeout: hc.timeout || 2 });
    ok = c.ok;
    why = ok ? 'connexion TCP établie' : 'connexion TCP impossible (' + c.errno + ')';
  }
  const cause = ok ? null : pickDiag(run.diags.slice(mark));
  const d = ok ? null : diag.make('SONDE_SANTE', { noeud: S.id, champ: 'services', couche: 7 }, 'La sonde de ' + S.id + ' vers ' + be.label + ' échoue : ' + why + (cause ? ' — ' + cause.constat : '') + '.');
  run.ev({ noeud: S.id, type: 'sante', couche: 7, decision: ok ? 'ok' : 'echec', texte: 'Sonde de santé de ' + S.id + ' vers ' + be.label + ' : ' + (ok ? 'en service (' + why + ')' : 'hors service (' + why + ')') + '.', diag: d });
  healthState(net, S, svc)[be.label] = { ok: ok, raison: why, at: net.now };
  return { ok: ok, raison: why, diagnostic: d, cause: cause };
}

function backendsOf(net, svc, route) {
  return asArray((route && route.backends) || svc.backends || svc.upstreams).map(function (b) { return parseBackend(net, b); });
}

function pickBackend(run, net, S, svc, route) {
  const list = backendsOf(net, svc, route);
  const healthy = [];
  for (const be of list) {
    if (!be.ip) continue;
    if (probeBackend(run, net, S, svc, be).ok) healthy.push(be);
  }
  if (!healthy.length) return null;
  const st = net.state;
  st.lb = st.lb || {};
  const k = S.id + ':' + svc.port + ':' + (route ? route.path || '/' : '');
  const i = st.lb[k] || 0;
  st.lb[k] = i + 1;
  const be = healthy[i % healthy.length];
  run.ev({ noeud: S.id, type: 'repartition', couche: 7, texte: S.id + ' choisit ' + be.label + ' (tourniquet parmi ' + healthy.length + ' serveur(s) en service sur ' + list.length + ').' });
  return be;
}

/* Proxy inverse de couche 7 : il termine la connexion (et TLS), choisit une route
 * d'après Host et le chemin, puis ouvre sa propre connexion vers le serveur choisi. */
function proxyL7(run, net, S, svc, c, req, opts, depth, res) {
  const route = svc.routes ? routeFor(svc.routes, req.host, req.path) : null;
  if (svc.routes && !route) {
    res.statut = 404;
    res.corps = 'Not Found';
    res.diagnostic = diag.make('HTTP_404', { noeud: S.id, champ: 'services', couche: 7 }, 'Aucune route du proxy ' + S.id + ' ne correspond à ' + req.host + req.path + '.');
    run.ev({ noeud: S.id, type: 'http', couche: 7, texte: res.diagnostic.constat, diag: res.diagnostic });
    return;
  }
  const be = pickBackend(run, net, S, svc, route);
  if (!be) {
    res.statut = 503;
    res.corps = 'Service Unavailable';
    const probes = run.diags.filter(function (d) { return d.code === 'SONDE_SANTE' && d.noeud === S.id; });
    res.diagnostic = diag.make('HTTP_503', { noeud: S.id, champ: 'services', couche: 7 }, 'Aucun serveur d\'arrière-plan de ' + S.id + ' n\'est en service' + (probes.length ? ' : ' + probes.map(function (d) { return d.constat; }).join(' ') : '.'));
    run.ev({ noeud: S.id, type: 'http', couche: 7, texte: S.id + ' n\'a aucun serveur en service : il répond 503.', diag: res.diagnostic });
    return;
  }
  const xff = c.source_vue;
  run.ev({ noeud: S.id, type: 'proxy', couche: 7, texte: S.id + ' transmet ' + req.method + ' ' + req.path + ' à ' + be.label + ' avec l\'en-tête X-Forwarded-For: ' + xff + ' (le serveur verra ' + S.id + ' comme source TCP).' });
  const inner = httpExchange(run, net, S.id, be.ip, be.port, { scheme: svc.backendTls ? 'https' : 'http', host: req.host, path: req.path, method: req.method, hostLabel: be.ip }, { insecure: !!svc.backendInsecure, connectTimeout: svc.timeout || 3 }, depth + 1);
  res.chemin = res.chemin.concat(inner.chemin.slice(1));
  res.amont = { serveur: be.label, statut: inner.statut, source_vue: inner.serveur ? inner.serveur.source_vue : null, x_forwarded_for: xff };
  if (inner.statut === null || inner.statut === undefined) {
    const timeout = inner.errno === 'ETIMEDOUT' || (inner.erreur && inner.erreur.code === 28);
    res.statut = timeout ? 504 : 502;
    res.corps = HTTP_REASON[res.statut];
    res.diagnostic = diag.make(timeout ? 'HTTP_504' : 'HTTP_502', { noeud: S.id, champ: 'services', couche: 7 }, 'Le proxy ' + S.id + ' n\'obtient pas de réponse de ' + be.label + ' : ' + (inner.diagnostic ? inner.diagnostic.constat : (inner.erreur ? inner.erreur.message : 'erreur')) );
    run.ev({ noeud: S.id, type: 'http', couche: 7, texte: S.id + ' répond ' + res.statut + ' au client.', diag: res.diagnostic });
    return;
  }
  res.statut = inner.statut;
  res.corps = inner.corps;
  if (inner.diagnostic && !res.diagnostic) res.diagnostic = inner.diagnostic;
}

function opHttp(net, from, url, opts) {
  const run = new Run(net, opts);
  const N = net.l3(from);
  const u = parseUrl(url);
  const res = { type: 'http', de: from, url: url, ok: false, statut: null };
  if (!u) {
    res.erreur = { code: 3, message: 'curl: (3) URL rejected: Malformed input to a URL function' };
    return opResult(run, res);
  }
  let addr = null;
  const isLiteral = ip.isIPv4(u.host);
  if (isLiteral) addr = u.host;
  else if (opts.resolve && opts.resolve[u.host]) addr = opts.resolve[u.host];
  else {
    let r = null;
    const mark = run.diags.length;
    resolveHost(run, N, u.host, {}, function (x) { r = x; });
    run.drain();
    if (!r || !r.ok) {
      res.erreur = { code: 6, message: 'curl: (6) Could not resolve host: ' + u.host };
      res.diagnostic = resolutionDiag(run, N, u.host, r || { statut: 'DELAI' }, mark);
      res.resolution = r;
      return opResult(run, res);
    }
    addr = r.adresses[0];
    res.resolution = { adresse: addr, source: r.source };
  }
  const req = { scheme: u.scheme, host: u.host, path: u.path, method: opts.method || 'GET', hostLabel: u.host };
  const x = httpExchange(run, net, from, addr, u.port, req, Object.assign({}, opts, { tlsClient: { trust: N.trust, host: u.host, node: from } }), 0);
  Object.assign(res, x, { type: 'http', de: from, url: url, adresse: addr, port: u.port });
  if (!res.diagnostic && res.statut >= 400) res.diagnostic = diag.make('HTTP_STATUT', { noeud: res.serveur ? res.serveur.noeud : from, couche: 7 }, 'La réponse a le statut ' + res.statut + '.');
  return opResult(run, res);
}

Net.prototype.http = function (from, url, opts) { return opHttp(this, from, url, opts || {}); };

/* État des sondes de santé d'un proxy (les sondes sont rejouées maintenant). */
Net.prototype.health = function (nodeId) {
  const run = new Run(this, {});
  const S = this.l3(nodeId);
  const out = [];
  for (const svc of S.services) {
    if (svc.type !== 'proxy') continue;
    const routes = svc.routes ? asArray(svc.routes) : [null];
    for (const r of routes) {
      for (const be of backendsOf(this, svc, r)) {
        const p = be.ip ? probeBackend(run, this, S, svc, be) : { ok: false, raison: 'adresse inconnue', diagnostic: null };
        out.push({ service: svc.label, route: r ? r.path || '/' : null, serveur: be.label, ok: p.ok, raison: p.raison, diagnostic: p.diagnostic });
      }
    }
  }
  run.drain();
  return { noeud: nodeId, sondes: out, evenements: run.events };
};

render.curl = function (r) {
  if (r.erreur && (r.statut === null || r.statut === undefined)) return [r.erreur.message];
  const out = ['HTTP/1.1 ' + r.statut + ' ' + (HTTP_REASON[r.statut] || '')];
  if (r.location) out.push('Location: ' + r.location);
  out.push('');
  if (r.corps !== null && r.corps !== undefined) out.push(String(r.corps));
  return out;
};

/* ======================================================================
 * 11. Paquets forgés (comme hping3 ou scapy)
 * ====================================================================== */

/* Envoie un paquet construit à la main et rapporte ce qui revient à l'émetteur. Le
 * noyau des machines traversées réagit normalement (RST, ICMP...). */
function opSend(net, from, spec, opts) {
  const run = new Run(net, opts);
  const N = net.l3(from);
  const dst = resolveDst(net, spec.dst || spec.vers);
  const proto = (spec.proto || 'tcp').toLowerCase();
  const res = { type: 'envoi', de: from, vers: dst, recus: [] };
  if (!dst) { res.ok = false; return opResult(run, res); }
  const o = { src: spec.src || null, dst: dst, proto: proto, ttl: spec.ttl || 64, df: !!spec.df, meta: { sens: 'aller', origin: N.id, forge: true } };
  if (proto === 'tcp') {
    o.tcp = { sport: spec.sport || ephemeralPort(run, N), dport: spec.dport || 80, flags: spec.flags || 'S' };
    if (o.tcp.flags.indexOf('S') >= 0) o.tcp.mss = spec.mss || synMss(run, N, dst);
    o.len = spec.size || (o.tcp.flags.indexOf('S') >= 0 ? TCP_SYN_LEN : TCP_RST_LEN);
  } else if (proto === 'udp') {
    o.udp = { sport: spec.sport || ephemeralPort(run, N), dport: spec.dport || 9 };
    o.len = spec.size || 28 + 32;
  } else {
    o.icmp = { type: spec.icmpType === undefined ? 8 : spec.icmpType, code: spec.icmpCode || 0, id: spec.id || 0x3000, seq: spec.seq || 1 };
    o.len = spec.size || 84;
  }
  const p = mkPkt(o);
  run.rawCapture = { node: N.id, pkts: [] };
  run.ev({ noeud: N.id, type: 'envoi', couche: 3, sens: 'aller', texte: N.id + ' envoie un paquet forgé vers ' + dst + '.', paquet: snapshot(p) });
  ipOutput(run, N, p, { pmtudisc: spec.df ? 'do' : 'dont' });
  run.drain();
  res.recus = run.rawCapture.pkts.map(function (q) { return { src: q.src, proto: q.proto, resume: q.tcp ? 'TCP ' + tcpFlagsLabel(q.tcp.flags) : (q.icmp ? icmpLabel(q.icmp.type, q.icmp.code, q.icmp.mtu) : q.proto.toUpperCase()), paquet: snapshot(q) }; });
  res.ok = res.recus.length > 0;
  res.diagnostic = pickDiag(run.diags);
  return opResult(run, res);
}
Net.prototype.send = function (from, spec, opts) { return opSend(this, from, spec || {}, opts || {}); };

/* ======================================================================
 * 12. Cloud (modèle AWS VPC) : groupes de sécurité, ACL réseau, tables de
 *     routage, passerelle Internet, passerelle NAT. Évaluation d'un flux.
 * ====================================================================== */

const cloud = {};
NetSim.cloud = cloud;

const EPHEMERE = { linux: [32768, 60999], windows: [49152, 65535], internet: [1024, 65535], natgw: [1024, 65535] };
cloud.ephemere = EPHEMERE;

function portRange(spec) {
  if (spec === undefined || spec === null || spec === 'all' || spec === '-1' || spec === '*') return [0, 65535];
  const s = String(spec);
  const m = /^(\d+)(?:-(\d+))?$/.exec(s);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || m[1])];
}

function protoMatch(ruleProto, proto) {
  const r = String(ruleProto === undefined ? '-1' : ruleProto).toLowerCase();
  return r === '-1' || r === 'all' || r === proto || (r === '6' && proto === 'tcp') || (r === '17' && proto === 'udp') || (r === '1' && proto === 'icmp');
}

function ruleCovers(r, proto, port) {
  if (!protoMatch(r.proto || r.protocol, proto)) return false;
  if (proto === 'icmp') return true;
  const pr = portRange(r.ports || r.port);
  return !!pr && port >= pr[0] && port <= pr[1];
}

function cloudIndex(m) {
  const by = function (arr) { const x = new Map(); for (const e of asArray(arr)) x.set(e.id, e); return x; };
  return {
    vpcs: by(m.vpcs), subnets: by(m.subnets), rts: by(m.routeTables), nacls: by(m.nacls), sgs: by(m.securityGroups),
    inst: by(m.instances), nat: by(m.natGateways), igws: by(m.igws || m.internetGateways),
  };
}

function findInstance(ix, ref) {
  if (ix.inst.has(ref)) return ix.inst.get(ref);
  for (const i of ix.inst.values()) if (i.ip === ref || i.publicIp === ref) return i;
  return null;
}

/* ACL réseau : règles par numéro croissant, la première qui correspond décide ; la
 * règle « * » finale refuse. Sans ACL associée : ACL par défaut, tout autorisé. */
function naclDecide(acl, dir, proto, addr, port) {
  if (!acl) return { allow: true, regle: 'ACL par défaut (tout autorisé)' };
  const rules = asArray(dir === 'in' ? acl.inbound : acl.outbound).slice().sort(function (a, b) { return a.rule - b.rule; });
  for (const r of rules) {
    if (!ip.contains(r.cidr || '0.0.0.0/0', addr)) continue;
    if (!ruleCovers(r, proto, port)) continue;
    return { allow: String(r.action).toLowerCase() === 'allow', regle: 'règle ' + r.rule + ' (' + (r.action || '') + ')' };
  }
  return { allow: false, regle: 'règle * (refus final)' };
}

/* Couverture d'une plage de ports par une ACL : 'tout', 'partiel' ou 'rien'. */
function naclRange(acl, dir, proto, addr, range) {
  if (proto === 'icmp') { const d = naclDecide(acl, dir, proto, addr, 0); return { couverture: d.allow ? 'tout' : 'rien', regle: d.regle }; }
  const pts = new Set([range[0], range[1] + 1]);
  const rules = acl ? asArray(dir === 'in' ? acl.inbound : acl.outbound) : [];
  for (const r of rules) {
    const pr = portRange(r.ports || r.port);
    if (!pr) continue;
    if (pr[0] > range[0] && pr[0] <= range[1]) pts.add(pr[0]);
    if (pr[1] + 1 > range[0] && pr[1] + 1 <= range[1]) pts.add(pr[1] + 1);
  }
  const b = Array.from(pts).sort(function (x, y) { return x - y; });
  let yes = 0;
  let no = 0;
  let firstNo = null;
  for (let k = 0; k + 1 < b.length; k++) {
    const d = naclDecide(acl, dir, proto, addr, b[k]);
    const n = b[k + 1] - b[k];
    if (d.allow) yes += n; else { no += n; if (!firstNo) firstNo = { port: b[k], regle: d.regle }; }
  }
  return { couverture: no === 0 ? 'tout' : (yes === 0 ? 'rien' : 'partiel'), premier_refus: firstNo };
}

function sgAllows(ix, inst, dir, proto, port, peer) {
  const sgs = asArray(inst.securityGroups).map(function (id) { return ix.sgs.get(id); }).filter(Boolean);
  for (const sg of sgs) {
    const rules = dir === 'in' ? sg.inbound : sg.outbound;
    if (dir === 'out' && rules === undefined) return { allow: true, regle: sg.id + ' (sortie par défaut : tout)' };
    for (const r of asArray(rules)) {
      if (!ruleCovers(r, proto, port)) continue;
      const who = r.source || r.destination || r.cidr || '0.0.0.0/0';
      if (/^sg-/.test(who)) {
        if (peer.inst && asArray(peer.inst.securityGroups).indexOf(who) >= 0) return { allow: true, regle: sg.id + ' (' + who + ')' };
        continue;
      }
      if (ip.contains(who, peer.ip)) return { allow: true, regle: sg.id + ' (' + who + ')' };
    }
  }
  return { allow: false, regle: sgs.length ? sgs.map(function (s) { return s.id; }).join(', ') : 'aucun groupe' };
}

function rtLookup(ix, rt, vpc, dst) {
  const routes = [{ destination: vpc.cidr, target: 'local' }].concat(asArray(rt && rt.routes));
  let best = null;
  for (const r of routes) {
    const c = ip.parseCidr(String(r.destination));
    if (!c.ok || !ip.contains(c.cidr, dst)) continue;
    if (!best || c.prefix > best.prefix || (c.prefix === best.prefix && r.target === 'local')) best = { prefix: c.prefix, route: r };
  }
  return best ? best.route : null;
}

function reservedIn(subnet, addr) {
  const c = ip.parseCidr(subnet.cidr);
  const n = ip.toInt(addr);
  if (!c.ok || n === null) return false;
  return n - c.networkN < 4 || n === c.broadcastN;
}

/* Évalue un flux { from, to, proto, port } : « internet », un identifiant d'instance
 * ou une adresse. Les groupes de sécurité ont un état, les ACL réseau non. */
cloud.evaluate = function (model, flow) {
  const ix = cloudIndex(model);
  const proto = (flow.proto || 'tcp').toLowerCase();
  const port = proto === 'icmp' ? 0 : Number(flow.port);
  const steps = [];
  const out = { ok: false, etapes: steps, diagnostic: null };
  const fail = function (code, loc, constat) {
    out.diagnostic = diag.make(code, Object.assign({ couche: 4 }, loc), constat);
    steps.push({ composant: loc.composant || 'cloud', id: loc.noeud, sens: loc.sens || 'aller', decision: 'refus', detail: constat });
    return out;
  };
  const pass = function (composant, id, sens, detail, extra) { steps.push(Object.assign({ composant: composant, id: id, sens: sens, decision: 'autorise', detail: detail }, extra || {})); };
  const ext = function (ref) {
    if (ref === 'internet') return true;
    if (findInstance(ix, ref) || !ip.isIPv4(String(ref))) return false;
    if (Array.from(ix.nat.values()).some(function (g) { return g.publicIp === ref; })) return false;
    return !Array.from(ix.vpcs.values()).some(function (v) { return ip.contains(v.cidr, ref); });
  };
  const srcExt = ext(flow.from);
  const dstExt = ext(flow.to);
  const extIp = function (ref) { return ref === 'internet' ? '203.0.113.50' : ref; };
  const S = srcExt ? null : findInstance(ix, flow.from);
  let D = dstExt ? null : findInstance(ix, flow.to);
  if (!srcExt && !S) return fail('CONFIG_CLOUD', { noeud: String(flow.from), champ: 'from' }, 'Source inconnue : ' + flow.from + '.');
  if (!dstExt && !D) {
    const ng = Array.from(ix.nat.values()).find(function (g) { return g.publicIp === flow.to || g.id === flow.to; });
    if (ng && srcExt) return fail('NATGW_ENTRANT', { noeud: ng.id, composant: 'natgw' }, 'Une connexion venue d\'Internet vise la passerelle NAT ' + ng.id + ' : elle n\'accepte pas de connexion entrante.');
    return fail('CONFIG_CLOUD', { noeud: String(flow.to), champ: 'to' }, 'Destination inconnue : ' + flow.to + '.');
  }
  for (const i of [S, D]) {
    if (!i) continue;
    const sn = ix.subnets.get(i.subnet);
    if (sn && reservedIn(sn, i.ip)) return fail('CLOUD_ADRESSE_RESERVEE', { noeud: i.id, composant: 'instance' }, 'L\'adresse ' + i.ip + ' de ' + i.id + ' est réservée par le fournisseur dans ' + sn.cidr + '.');
  }
  const clientRange = srcExt ? EPHEMERE.internet : EPHEMERE[S.os || 'linux'] || EPHEMERE.linux;
  /* Sortie de la source. */
  if (S) {
    const peer = D ? { ip: D.ip, inst: D } : { ip: extIp(flow.to), inst: null };
    const sg = sgAllows(ix, S, 'out', proto, port, peer);
    if (!sg.allow) return fail('SG_SORTANT', { noeud: S.id, composant: 'sg' }, 'Les groupes de sécurité de ' + S.id + ' (' + sg.regle + ') n\'autorisent pas la sortie vers ' + peer.ip + ' en ' + proto + (port ? '/' + port : '') + '.');
    pass('sg', S.id, 'aller', 'sortie autorisée par ' + sg.regle);
  }
  if (S && D) {
    const sS = ix.subnets.get(S.subnet);
    const sD = ix.subnets.get(D.subnet);
    const vpc = ix.vpcs.get(sS.vpc);
    if (sS.vpc !== sD.vpc) return fail('RT_PAS_DE_ROUTE', { noeud: sS.id, composant: 'route' }, 'Les deux instances sont dans des VPC différents sans appairage simulé.');
    const r = rtLookup(ix, ix.rts.get(sS.routeTable), vpc, D.ip);
    pass('route', sS.routeTable || 'table principale', 'aller', 'route ' + (r ? r.destination + ' → ' + r.target : 'aucune'));
    if (sS.id !== sD.id) {
      const a = naclDecide(ix.nacls.get(sS.nacl), 'out', proto, D.ip, port);
      if (!a.allow) return fail('ACL_SORTANTE', { noeud: sS.id, composant: 'nacl', champ: a.regle }, 'L\'ACL de ' + sS.id + ' refuse la sortie vers ' + D.ip + ' (' + a.regle + ').');
      pass('nacl', sS.nacl || 'défaut', 'aller', 'sortie de ' + sS.id + ' : ' + a.regle, { noeud: sS.id, regle: a.regle, defini: ix.nacls.has(sS.nacl) });
      const b = naclDecide(ix.nacls.get(sD.nacl), 'in', proto, S.ip, port);
      if (!b.allow) return fail('ACL_ENTRANTE', { noeud: sD.id, composant: 'nacl', champ: b.regle }, 'L\'ACL de ' + sD.id + ' refuse l\'entrée depuis ' + S.ip + ' (' + b.regle + ').');
      pass('nacl', sD.nacl || 'défaut', 'aller', 'entrée dans ' + sD.id + ' : ' + b.regle, { noeud: sD.id, regle: b.regle, defini: ix.nacls.has(sD.nacl) });
    }
    const sg = sgAllows(ix, D, 'in', proto, port, { ip: S.ip, inst: S });
    if (!sg.allow) return fail('SG_ENTRANT', { noeud: D.id, composant: 'sg' }, 'Aucune règle entrante des groupes de ' + D.id + ' (' + sg.regle + ') n\'autorise ' + proto + (port ? '/' + port : '') + ' depuis ' + S.ip + '.');
    pass('sg', D.id, 'aller', 'entrée autorisée par ' + sg.regle);
    if (!serviceOpen(D, proto, port)) return fail('CLOUD_SERVICE_FERME', { noeud: D.id, composant: 'instance' }, 'Rien n\'écoute sur ' + D.id + ' en ' + proto + '/' + port + '.');
    if (sS.id !== sD.id) {
      const c = naclRange(ix.nacls.get(sD.nacl), 'out', proto, S.ip, clientRange);
      if (c.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: sD.id, composant: 'nacl', sens: 'sortant', champ: c.premier_refus ? c.premier_refus.regle : '' }, 'La réponse de ' + D.id + ' vers les ports éphémères ' + clientRange.join('-') + ' de ' + S.id + ' est ' + (c.couverture === 'rien' ? 'refusée' : 'refusée pour une partie des ports (échecs intermittents)') + ' par l\'ACL de ' + sD.id + ' en sortie.');
      const d = naclRange(ix.nacls.get(sS.nacl), 'in', proto, D.ip, clientRange);
      if (d.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: sS.id, composant: 'nacl', sens: 'entrant', champ: d.premier_refus ? d.premier_refus.regle : '' }, 'La réponse vers les ports éphémères ' + clientRange.join('-') + ' de ' + S.id + ' est ' + (d.couverture === 'rien' ? 'refusée' : 'refusée pour une partie des ports') + ' par l\'ACL de ' + sS.id + ' en entrée.');
      pass('nacl', 'retour', 'retour', 'réponse autorisée par les deux ACL');
    }
    pass('sg', D.id, 'retour', 'réponse autorisée : un groupe de sécurité a un état');
    out.ok = true;
    return out;
  }
  if (S && dstExt) return toInternet(ix, S, proto, port, extIp(flow.to), clientRange, out, fail, pass);
  if (srcExt && D) return fromInternet(ix, D, proto, port, extIp(flow.from), String(flow.to), out, fail, pass);
  return fail('CONFIG_CLOUD', { noeud: 'flux' }, 'Flux entre deux points extérieurs au VPC : rien à évaluer.');
};

function serviceOpen(inst, proto, port) {
  if (proto === 'icmp') return true;
  return asArray(inst.services).some(function (s) { return (s.proto || 'tcp') === proto && Number(s.port) === port; });
}

function toInternet(ix, S, proto, port, dstIp, clientRange, out, fail, pass) {
  const sn = ix.subnets.get(S.subnet);
  const vpc = ix.vpcs.get(sn.vpc);
  const a = naclDecide(ix.nacls.get(sn.nacl), 'out', proto, dstIp, port);
  if (!a.allow) return fail('ACL_SORTANTE', { noeud: sn.id, composant: 'nacl', champ: a.regle }, 'L\'ACL de ' + sn.id + ' refuse la sortie vers ' + dstIp + ' (' + a.regle + ').');
  pass('nacl', sn.nacl || 'défaut', 'aller', 'sortie de ' + sn.id + ' : ' + a.regle, { noeud: sn.id, regle: a.regle, defini: ix.nacls.has(sn.nacl) });
  const r = rtLookup(ix, ix.rts.get(sn.routeTable), vpc, dstIp);
  if (!r || r.target === 'local') return fail('RT_PAS_DE_ROUTE', { noeud: sn.id, composant: 'route' }, 'La table de ' + sn.id + ' n\'a pas de route vers ' + dstIp + '.');
  pass('route', sn.routeTable, 'aller', 'route ' + r.destination + ' → ' + r.target);
  if (/^igw-/.test(r.target)) {
    const g = ix.igws.get(r.target);
    if (!g || (g.vpc && g.vpc !== vpc.id)) return fail(g ? 'IGW_ABSENTE' : 'RT_TROU_NOIR', { noeud: S.id, composant: 'igw' }, 'La route vise ' + r.target + ', qui ' + (g ? 'est attachée à un autre VPC' : 'n\'existe pas') + '.');
    if (!S.publicIp) return fail('IGW_SANS_IP_PUBLIQUE', { noeud: S.id, composant: 'igw' }, S.id + ' n\'a pas d\'adresse publique : la passerelle Internet ne traduit pas son trafic.');
    pass('igw', g.id, 'aller', 'traduction 1:1 ' + S.ip + ' ↔ ' + S.publicIp);
    const c = naclRange(ix.nacls.get(sn.nacl), 'in', proto, dstIp, clientRange);
    if (c.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: sn.id, composant: 'nacl', sens: 'entrant', champ: c.premier_refus ? c.premier_refus.regle : '' }, 'La réponse d\'Internet vers les ports éphémères ' + clientRange.join('-') + ' de ' + S.id + ' est ' + (c.couverture === 'rien' ? 'refusée' : 'refusée pour une partie des ports') + ' par l\'ACL de ' + sn.id + '.');
    pass('nacl', sn.nacl || 'défaut', 'retour', 'réponse autorisée');
    out.ok = true;
    out.source_vue = S.publicIp;
    return out;
  }
  if (/^nat-/.test(r.target)) {
    const g = ix.nat.get(r.target);
    if (!g) return fail('RT_TROU_NOIR', { noeud: sn.id, composant: 'route' }, 'La route vise ' + r.target + ', qui n\'existe pas (blackhole).');
    const gs = ix.subnets.get(g.subnet);
    if (!gs) return fail('CONFIG_CLOUD', { noeud: g.id, champ: 'subnet', composant: 'natgw' }, 'La passerelle NAT ' + g.id + ' vise un sous-réseau inconnu : elle n\'existe pas.');
    /* Le fournisseur refuse de créer la passerelle avec une adresse hors du bloc ou réservée. */
    if (g.ip !== undefined && g.ip !== null && g.ip !== '') {
      if (!ip.isIPv4(String(g.ip)) || !ip.contains(gs.cidr, String(g.ip))) return fail('CONFIG_CLOUD', { noeud: g.id, champ: 'ip', composant: 'natgw' }, 'L\'adresse ' + g.ip + ' de la passerelle NAT ' + g.id + ' sort de ' + gs.cidr + ' : la passerelle n\'a pas pu être créée.');
      if (reservedIn(gs, String(g.ip))) return fail('CLOUD_ADRESSE_RESERVEE', { noeud: g.id, champ: 'ip', composant: 'natgw' }, 'L\'adresse ' + g.ip + ' de la passerelle NAT ' + g.id + ' est réservée dans ' + gs.cidr + ' : la passerelle n\'a pas pu être créée.');
    }
    if (gs.id !== sn.id) {
      const b = naclDecide(ix.nacls.get(gs.nacl), 'in', proto, S.ip, port);
      if (!b.allow) return fail('ACL_ENTRANTE', { noeud: gs.id, composant: 'nacl', champ: b.regle }, 'L\'ACL du sous-réseau de la passerelle NAT (' + gs.id + ') refuse l\'entrée depuis ' + S.ip + ' (' + b.regle + ').');
    }
    const c0 = naclDecide(ix.nacls.get(gs.nacl), 'out', proto, dstIp, port);
    if (!c0.allow) return fail('ACL_SORTANTE', { noeud: gs.id, composant: 'nacl', champ: c0.regle }, 'L\'ACL de ' + gs.id + ' refuse la sortie de la passerelle NAT vers ' + dstIp + ' (' + c0.regle + ').');
    const r2 = rtLookup(ix, ix.rts.get(gs.routeTable), vpc, dstIp);
    if (!r2 || !/^igw-/.test(r2.target) || !ix.igws.get(r2.target)) return fail('NATGW_SANS_SORTIE', { noeud: g.id, composant: 'natgw' }, 'La table du sous-réseau ' + gs.id + ' de la passerelle NAT n\'envoie pas ' + dstIp + ' vers une passerelle Internet (route : ' + (r2 ? r2.target : 'aucune') + ').');
    pass('natgw', g.id, 'aller', 'traduction ' + S.ip + ' → ' + g.publicIp + ', sortie par ' + r2.target);
    const c1 = naclRange(ix.nacls.get(gs.nacl), 'in', proto, dstIp, EPHEMERE.natgw);
    if (c1.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: gs.id, composant: 'nacl', sens: 'entrant', champ: c1.premier_refus ? c1.premier_refus.regle : '' }, 'La réponse d\'Internet vers la passerelle NAT (ports 1024-65535) est ' + (c1.couverture === 'rien' ? 'refusée' : 'refusée pour une partie des ports') + ' par l\'ACL de ' + gs.id + '.');
    if (gs.id !== sn.id) {
      const c2 = naclRange(ix.nacls.get(gs.nacl), 'out', proto, S.ip, clientRange);
      if (c2.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: gs.id, composant: 'nacl', sens: 'sortant', champ: '' }, 'La réponse relayée par la passerelle NAT vers ' + S.id + ' est refusée par l\'ACL de ' + gs.id + ' en sortie.');
      const c3 = naclRange(ix.nacls.get(sn.nacl), 'in', proto, g.ip, clientRange);
      if (c3.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: sn.id, composant: 'nacl', sens: 'entrant', champ: '' }, 'La réponse vers les ports éphémères de ' + S.id + ' est refusée par l\'ACL de ' + sn.id + ' en entrée.');
    }
    pass('nacl', 'retour', 'retour', 'réponse autorisée');
    out.ok = true;
    out.source_vue = g.publicIp;
    return out;
  }
  return fail('RT_TROU_NOIR', { noeud: sn.id, composant: 'route' }, 'La route vise ' + r.target + ', cible non simulée ou supprimée.');
}

function fromInternet(ix, D, proto, port, srcIp, ref, out, fail, pass) {
  const sn = ix.subnets.get(D.subnet);
  const vpc = ix.vpcs.get(sn.vpc);
  if (ref !== D.publicIp && ref !== D.id) return fail('IGW_SANS_IP_PUBLIQUE', { noeud: D.id, composant: 'igw' }, 'Depuis Internet, seule une adresse publique est joignable ; ' + D.id + ' n\'est visé que par son adresse privée.');
  if (!D.publicIp) return fail('IGW_SANS_IP_PUBLIQUE', { noeud: D.id, composant: 'igw' }, D.id + ' n\'a pas d\'adresse publique : il est injoignable depuis Internet.');
  const g = Array.from(ix.igws.values()).find(function (x) { return !x.vpc || x.vpc === vpc.id; });
  if (!g) return fail('IGW_ABSENTE', { noeud: D.id, composant: 'igw' }, 'Le VPC ' + vpc.id + ' n\'a pas de passerelle Internet attachée.');
  pass('igw', g.id, 'aller', 'traduction ' + D.publicIp + ' → ' + D.ip);
  const a = naclDecide(ix.nacls.get(sn.nacl), 'in', proto, srcIp, port);
  if (!a.allow) return fail('ACL_ENTRANTE', { noeud: sn.id, composant: 'nacl', champ: a.regle }, 'L\'ACL de ' + sn.id + ' refuse l\'entrée depuis ' + srcIp + ' (' + a.regle + ').');
  pass('nacl', sn.nacl || 'défaut', 'aller', 'entrée : ' + a.regle, { noeud: sn.id, regle: a.regle, defini: ix.nacls.has(sn.nacl) });
  const sg = sgAllows(ix, D, 'in', proto, port, { ip: srcIp, inst: null });
  if (!sg.allow) return fail('SG_ENTRANT', { noeud: D.id, composant: 'sg' }, 'Aucune règle entrante des groupes de ' + D.id + ' (' + sg.regle + ') n\'autorise ' + proto + (port ? '/' + port : '') + ' depuis ' + srcIp + '.');
  pass('sg', D.id, 'aller', 'entrée autorisée par ' + sg.regle);
  if (!serviceOpen(D, proto, port)) return fail('CLOUD_SERVICE_FERME', { noeud: D.id, composant: 'instance' }, 'Rien n\'écoute sur ' + D.id + ' en ' + proto + '/' + port + '.');
  const r = rtLookup(ix, ix.rts.get(sn.routeTable), vpc, srcIp);
  if (!r || r.target === 'local') return fail('RT_PAS_DE_ROUTE', { noeud: sn.id, composant: 'route', sens: 'retour' }, 'La réponse de ' + D.id + ' vers ' + srcIp + ' ne trouve pas de route dans la table de ' + sn.id + '.');
  if (r.target !== g.id) return fail('RETOUR_ASYMETRIQUE', { noeud: sn.id, composant: 'route', sens: 'retour' }, 'La réponse de ' + D.id + ' partirait par ' + r.target + ' au lieu de ' + g.id + ' : elle ne peut pas être dé-traduite.');
  const c = naclRange(ix.nacls.get(sn.nacl), 'out', proto, srcIp, EPHEMERE.internet);
  if (c.couverture !== 'tout') return fail('ACL_RETOUR', { noeud: sn.id, composant: 'nacl', sens: 'sortant', champ: c.premier_refus ? c.premier_refus.regle : '' }, 'La réponse vers les ports éphémères du client (1024-65535) est ' + (c.couverture === 'rien' ? 'refusée' : 'refusée pour une partie des ports (échecs intermittents selon le client)') + ' par l\'ACL de ' + sn.id + ' en sortie.');
  pass('nacl', sn.nacl || 'défaut', 'retour', 'réponse autorisée');
  out.ok = true;
  return out;
}

/* Cohérence d'un modèle cloud : blocs, chevauchements, adresses réservées. */
cloud.lint = function (model) {
  const ix = cloudIndex(model);
  const out = [];
  const push = function (code, loc, constat) { out.push(Object.assign(diag.make(code, loc, constat), { gravite: 'erreur' })); };
  const subs = Array.from(ix.subnets.values());
  for (const s of subs) {
    const v = ix.vpcs.get(s.vpc);
    if (!v) { push('CONFIG_CLOUD', { noeud: s.id, champ: 'vpc' }, s.id + ' vise un VPC inconnu.'); continue; }
    if (!ip.containsNet(v.cidr, s.cidr)) push('CONFIG_CLOUD', { noeud: s.id, champ: 'cidr' }, s.cidr + ' sort du bloc ' + v.cidr + ' du VPC.');
    for (const o of subs) if (o !== s && o.vpc === s.vpc && o.id > s.id && ip.overlaps(o.cidr, s.cidr)) push('CONFIG_CLOUD', { noeud: s.id, champ: o.id }, s.id + ' et ' + o.id + ' se chevauchent.');
  }
  for (const i of ix.inst.values()) {
    const s = ix.subnets.get(i.subnet);
    if (!s) { push('CONFIG_CLOUD', { noeud: i.id, champ: 'subnet' }, i.id + ' vise un sous-réseau inconnu.'); continue; }
    if (!ip.contains(s.cidr, i.ip)) push('CONFIG_CLOUD', { noeud: i.id, champ: 'ip' }, 'L\'adresse ' + i.ip + ' de ' + i.id + ' sort de ' + s.cidr + '.');
    else if (reservedIn(s, i.ip)) push('CLOUD_ADRESSE_RESERVEE', { noeud: i.id, champ: 'ip' }, 'L\'adresse ' + i.ip + ' est réservée dans ' + s.cidr + '.');
  }
  /* Une passerelle NAT a, comme une instance, une interface réseau dans son sous-réseau :
   * son adresse privée suit les mêmes règles (dans le bloc, hors des cinq réservées). */
  for (const g of ix.nat.values()) {
    const s = ix.subnets.get(g.subnet);
    if (!s) { push('CONFIG_CLOUD', { noeud: g.id, champ: 'subnet' }, g.id + ' vise un sous-réseau inconnu.'); continue; }
    if (g.ip === undefined || g.ip === null || g.ip === '') continue;
    if (!ip.isIPv4(String(g.ip)) || !ip.contains(s.cidr, String(g.ip))) push('CONFIG_CLOUD', { noeud: g.id, champ: 'ip' }, 'L\'adresse ' + g.ip + ' de ' + g.id + ' sort de ' + s.cidr + '.');
    else if (reservedIn(s, String(g.ip))) push('CLOUD_ADRESSE_RESERVEE', { noeud: g.id, champ: 'ip' }, 'L\'adresse ' + g.ip + ' de ' + g.id + ' est réservée dans ' + s.cidr + '.');
  }
  return out;
};

/* ======================================================================
 * 13. Lint localisé : incohérences repérées sans rien envoyer
 * ====================================================================== */

/* Troisième indice d'une route refusée, selon le refus du noyau (le gabarit du
 * catalogue reste celui du cas le plus courant). Aucune valeur, seulement le mécanisme. */
const ROUTE_REFUSEE_RAISON = {
  doublon: 'Le noyau de {noeud} a déjà une route identique à {champ} (même destination, même métrique) : une route connectée ou une autre route statique. Supprime le doublon, ou donne-lui une autre métrique.',
  interface: 'La route {champ} de {noeud} nomme une interface (dev) qui n\'existe pas ou qui est désactivée : vérifie le nom de l\'interface et son état.',
  prefsrc: 'L\'adresse source préférée (src) de la route {champ} n\'est portée par aucune interface de {noeud} : le noyau n\'accepte comme src qu\'une adresse locale.',
  'passerelle-diffusion': 'La passerelle de la route {champ} de {noeud} est l\'adresse de diffusion de son sous-réseau : une passerelle est l\'adresse d\'une machine, joignable en ARP.',
  'passerelle-locale-onlink': 'La route {champ} de {noeud} est marquée onlink et sa passerelle est une adresse de {noeud} lui-même : avec onlink, la passerelle doit être une autre machine du lien.',
  incomplete: 'La route {champ} de {noeud} est incomplète ou de type inconnu : une route sans passerelle nomme son interface, et son type est unicast, unreachable, prohibit ou blackhole.',
};

function lintPush(out, gravite, code, loc, constat) {
  const d = diag.make(code, loc, constat);
  d.gravite = gravite;
  out.push(d);
}

function lintFirewall(out, N) {
  if (!N.nf) return;
  for (const e of N.nf.errors) lintPush(out, 'erreur', 'CONFIG_REGLE', { noeud: N.id, champ: 'firewall ligne ' + e.ligne }, 'Ligne ' + e.ligne + ' des règles de ' + N.id + ' refusée : ' + e.message);
  for (const t of Object.keys(N.nf.tables)) {
    const chains = N.nf.tables[t].chains;
    for (const c of Object.keys(chains)) {
      const rules = chains[c].rules;
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        const term = r.target && ['ACCEPT', 'DROP', 'REJECT'].indexOf(r.target.name) >= 0;
        if (!term) continue;
        for (let j = i + 1; j < rules.length; j++) {
          const q = rules[j];
          const same = JSON.stringify(q.matches) === JSON.stringify(r.matches);
          const all = Object.keys(r.matches).length === 0;
          if (same || all) {
            lintPush(out, 'avertissement', 'CONFIG_REGLE_MASQUEE', { noeud: N.id, chaine: c, table: t, champ: 'règle ' + (j + 1) }, 'Dans ' + t + '/' + c + ' de ' + N.id + ', la règle ' + (j + 1) + ' (' + netfilter.ruleText(q) + ') n\'est jamais atteinte : la règle ' + (i + 1) + ' (' + netfilter.ruleText(r) + ') capture déjà ce trafic.');
          }
        }
      }
    }
  }
}

function lintDnsZones(out, N) {
  N.services.forEach(function (s, k) {
    if (s.type !== 'dns' || s._twin) return;
    svcZones(s).forEach(function (z) {
      const loc = function (nom) { return { noeud: N.id, zone: z.origin, nom: nom, champ: 'services[' + k + '].zones' }; };
      for (const e of z.errors) lintPush(out, 'erreur', 'CONFIG_DNS', loc(null), 'Zone ' + z.origin + ', ligne ' + e.ligne + ' : ' + e.message + '.');
      if (!z.soa) lintPush(out, 'erreur', 'CONFIG_DNS', loc(z.origin), 'La zone ' + z.origin + ' n\'a pas d\'enregistrement SOA à son sommet.');
      for (const [name, rrs] of z.byName) {
        const types = rrs.map(function (r) { return r.type; });
        if (types.indexOf('CNAME') >= 0 && types.length > 1) lintPush(out, 'erreur', 'CONFIG_DNS', loc(name), 'Dans ' + z.origin + ', ' + name + ' porte un CNAME et d\'autres enregistrements (' + types.join(', ') + ') : interdit (RFC 1034 §3.6.2).');
        for (const r of rrs) {
          const target = r.type === 'NS' ? r.data : (r.type === 'MX' ? r.data.exchange : null);
          if (target && rrset(z, target, 'CNAME').length) lintPush(out, 'erreur', 'CONFIG_DNS', loc(name), 'Dans ' + z.origin + ', la cible ' + target + ' du ' + r.type + ' de ' + name + ' est un alias (RFC 2181 §10.3).');
          if (!isSubdomain(r.name, z.origin)) lintPush(out, 'erreur', 'CONFIG_DNS', loc(r.name), r.name + ' est hors de la zone ' + z.origin + '.');
        }
      }
      /* named-checkzone : « NS 'x' has no address records (A or AAAA) » pour un serveur de
       * noms dont le nom est dans la zone, hors délégation, sans adresse (souvent un nom
       * écrit sans point final, complété par l'origine). La zone se charge quand même. */
      for (const [name, rrs] of z.byName) {
        for (const ns of rrs) {
          if (ns.type !== 'NS' || !isSubdomain(ns.data, z.origin)) continue;
          if (Array.from(z.cuts).some(function (c) { return isSubdomain(ns.data, c); })) continue;
          if (!rrset(z, ns.data, 'A').length && !rrset(z, ns.data, 'AAAA').length) lintPush(out, 'avertissement', 'CONFIG_DNS', loc(name), 'Dans ' + z.origin + ', le serveur de noms ' + ns.data + ' du NS de ' + name + ' n\'a aucune adresse (A ou AAAA)' + (ns.ligne ? ', ligne ' + ns.ligne : '') + '.');
        }
      }
      for (const cut of z.cuts) {
        for (const ns of rrset(z, cut, 'NS')) {
          if (isSubdomain(ns.data, cut) && !rrset(z, ns.data, 'A').length && !rrset(z, ns.data, 'AAAA').length) {
            lintPush(out, 'erreur', 'DNS_COLLE_MANQUANTE', { noeud: N.id, zone: cut, champ: 'services[' + k + '].zones' }, 'La délégation de ' + cut + ' vers ' + ns.data + ' n\'a pas d\'adresse de colle dans ' + z.origin + '.');
          }
        }
      }
    });
  });
}

/* Analyse statique d'une topologie : chaque constat porte un nœud, une interface ou un
 * champ, une gravité (« erreur » ou « avertissement ») et ses trois indices. */
NetSim.lint = function (topoOrNet) {
  const net = topoOrNet instanceof Net ? topoOrNet : new Net(topoOrNet);
  const c = net.c;
  const out = [];
  for (const e of c.normErrors) lintPush(out, 'erreur', e.code, { noeud: e.noeud || null, interface: e.interface || null, champ: e.champ || null }, e.message);
  for (const e of c.configErrors) lintPush(out, 'erreur', e.code, { noeud: e.noeud, interface: e.interface, champ: e.champ }, e.message);
  const seenIp = new Map();
  const seenMac = new Map();
  const gateways = new Set();
  for (const N of c.nodes.values()) if (N.l3) for (const r of N.routes) if (r.via) gateways.add(r.via);
  for (const N of c.nodes.values()) {
    if (!N.l3) continue;
    for (const e of N.routeErrors) {
      lintPush(out, 'erreur', e.code, { noeud: N.id, champ: e.champ }, 'Route ' + e.champ + ' de ' + N.id + ' refusée par le noyau : ' + e.message);
      const tpl = e.code === 'ROUTE_REFUSEE' && e.raison ? ROUTE_REFUSEE_RAISON[e.raison] : null;
      if (tpl) out[out.length - 1].indices[2] = fillHint(tpl, { noeud: N.id, champ: e.champ });
    }
    for (const r of N.routes) if (r.gwLocal) lintPush(out, 'avertissement', 'CONFIG_PASSERELLE_LOCALE', { noeud: N.id, champ: r.champ }, 'La passerelle ' + r.via + ' de la route ' + r.champ + ' est une adresse de ' + N.id + '.');
    const nets = [];
    for (const I of N.ifaces.values()) {
      if (I.kind === 'lo') continue;
      for (const a of I.addrs) {
        const loc = { noeud: N.id, interface: I.name, champ: 'interfaces.' + I.name + '.addresses' };
        if (a.prefix <= 30 && a.n === a.netN) lintPush(out, 'erreur', 'CONFIG_ADRESSE_RESEAU', loc, a.cidr + ' est l\'adresse de réseau de son sous-réseau.');
        if (a.prefix <= 30 && a.n === a.bcastN) lintPush(out, 'erreur', 'CONFIG_ADRESSE_DIFFUSION', loc, a.cidr + ' est l\'adresse de diffusion de son sous-réseau.');
        if (seenIp.has(a.ip)) lintPush(out, 'erreur', 'CONFIG_IP_DUPLIQUEE', loc, a.ip + ' est configurée sur ' + N.id + ':' + I.name + ' et sur ' + seenIp.get(a.ip) + '.');
        else seenIp.set(a.ip, N.id + ':' + I.name);
        nets.push({ I: I, a: a });
      }
      if (I.mac && I.kind !== 'vlan') {
        if (seenMac.has(I.mac)) lintPush(out, 'erreur', 'CONFIG_MAC_DUPLIQUEE', { noeud: N.id, interface: I.name }, 'La MAC ' + I.mac + ' est aussi portée par ' + seenMac.get(I.mac) + '.');
        else seenMac.set(I.mac, N.id + ':' + I.name);
      }
      const phys = I.kind === 'vlan' ? N.ifaces.get(I.parent) : I;
      if ((I.kind === 'eth' || I.kind === 'vlan') && I.addrs.length && phys && !phys.link) lintPush(out, 'avertissement', 'CONFIG_INTERFACE_NON_RELIEE', { noeud: N.id, interface: I.name }, N.id + ':' + I.name + ' a une adresse mais aucun lien.');
      if (I.kind === 'eth' && I.link) {
        const P = c.nodes.get(I.link.peer.node);
        const Q = P.l3 ? P.ifaces.get(I.link.peer.iface) : P.ports.get(I.link.peer.iface);
        if (Q && Q.mtu !== I.mtu && (N.id < P.id || !P.l3)) lintPush(out, 'avertissement', 'CONFIG_MTU_DIFFERENTE', { noeud: N.id, interface: I.name }, 'MTU ' + I.mtu + ' sur ' + N.id + ':' + I.name + ', ' + Q.mtu + ' en face (' + P.id + ':' + Q.name + ').');
      }
      if (I.wg) {
        const own = I.wg.key;
        void own;
        I.wg.ignored.forEach(function (p) {
          lintPush(out, 'erreur', 'CONFIG_WG', { noeud: N.id, interface: I.name, champ: 'peers[' + p.index + '].publicKey' }, 'Le pair ' + p.index + ' de ' + I.name + ' porte la clé de l\'interface elle-même : le noyau l\'ignore.');
        });
        I.wg.peers.forEach(function (p, k) {
          I.wg.peers.forEach(function (q, j) {
            if (j <= k) return;
            for (const a of p.allowedIPs) for (const b of q.allowedIPs) {
              if (a.cidr === b.cidr) lintPush(out, 'erreur', 'CONFIG_WG', { noeud: N.id, interface: I.name, champ: 'peers[' + q.index + '].allowedIPs' }, a.cidr + ' figure dans les AllowedIPs de deux pairs : le dernier configuré l\'emporte.');
            }
          });
        });
      }
    }
    for (let i = 0; i < nets.length; i++) for (let j = i + 1; j < nets.length; j++) {
      if (nets[i].I === nets[j].I) continue;
      if (ip.overlaps(nets[i].a.cidr, nets[j].a.cidr)) lintPush(out, 'erreur', 'CONFIG_SOUS_RESEAUX_CHEVAUCHANTS', { noeud: N.id, interface: nets[j].I.name }, nets[i].a.cidr + ' (' + nets[i].I.name + ') et ' + nets[j].a.cidr + ' (' + nets[j].I.name + ') se chevauchent sur ' + N.id + '.');
    }
    const used = Array.from(N.ifaces.values()).some(function (I) { return I.addrs.some(function (a) { return gateways.has(a.ip); }); });
    if (!N.ipForward && used && (N.type === 'router' || N.type === 'firewall' || nets.length >= 2)) lintPush(out, 'avertissement', 'CONFIG_ROUTEUR_SANS_FORWARD', { noeud: N.id, champ: 'ipForward' }, N.id + ' sert de passerelle mais ne transmet pas (ip_forward = 0).');
    lintFirewall(out, N);
    if (N.ipsec) {
      N.ipsec.policies.forEach(function (p) {
        if (p.dir === 'out' && p.tmpl && !N.ipsec.states.some(function (st) { return st.src === p.tmpl.src && st.dst === p.tmpl.dst; })) {
          lintPush(out, 'avertissement', 'IPSEC_SANS_SA', { noeud: N.id, champ: 'ipsec.policies[' + p.index + ']' }, 'La politique sortante ' + p.index + ' de ' + N.id + ' n\'a pas de SA ' + p.tmpl.src + ' → ' + p.tmpl.dst + '.');
        }
      });
    }
    lintDnsZones(out, N);
    N.services.forEach(function (s) {
      if (s._twin || !s.failed) return;
      lintPush(out, 'erreur', 'CONFIG_ADRESSE_INVALIDE', { noeud: N.id, champ: 'services[' + s.index + '].bind' }, 'Le service « ' + s.label + ' » : ' + s.failMsg + '.');
    });
  }
  for (const SW of c.nodes.values()) {
    if (SW.l3) continue;
    for (const P of SW.ports.values()) {
      if (!P.link) continue;
      const O = c.nodes.get(P.link.peer.node);
      if (O.l3 || SW.id > O.id) continue;
      const Q = O.ports.get(P.link.peer.iface);
      const sameSet = function (a, b) { return (a === null && b === null) || (a && b && a.size === b.size && Array.from(a).every(function (x) { return b.has(x); })); };
      let bad = null;
      if (P.mode !== Q.mode) bad = 'un port d\'accès face à un trunk';
      else if (P.mode === 'access' && P.vlan !== Q.vlan) bad = 'VLAN ' + P.vlan + ' d\'un côté, ' + Q.vlan + ' de l\'autre';
      else if (P.mode === 'trunk' && P.native !== Q.native) bad = 'VLAN natifs différents';
      else if (P.mode === 'trunk' && !sameSet(P.vlans, Q.vlans)) bad = 'listes de VLAN autorisés différentes';
      if (bad) lintPush(out, 'avertissement', 'CONFIG_VLAN', { noeud: SW.id, interface: P.name }, SW.id + ':' + P.name + ' et ' + O.id + ':' + Q.name + ' : ' + bad + '.');
    }
  }
  const certs = asArray(net.topology.pki && net.topology.pki.certificates);
  const idx = certMap(certs);
  const now = dateMs(net.date);
  for (const ce of certs) {
    if (dateMs(ce.notAfter) !== null && now > dateMs(ce.notAfter)) lintPush(out, 'avertissement', 'CONFIG_TLS', { champ: ce.id }, 'Le certificat ' + ce.id + ' est expiré à la date simulée.');
    if (ce.issuer && ce.issuer !== ce.id && !idx.has(ce.issuer)) lintPush(out, 'erreur', 'CONFIG_TLS', { champ: ce.id }, 'Le certificat ' + ce.id + ' cite un émetteur inconnu : ' + ce.issuer + '.');
    if (!ce.ca && !asArray(ce.san).length) lintPush(out, 'avertissement', 'CONFIG_TLS', { champ: ce.id }, 'Le certificat ' + ce.id + ' n\'a aucun nom alternatif (SAN).');
  }
  return out;
};

/* ======================================================================
 * 14. Objectifs d'exercice et évaluation complète
 * ====================================================================== */

const goals = {};
NetSim.goals = goals;

function goalFail(g, diagnostic, constat, resultat) {
  return { id: g.id || null, type: g.type, ok: false, constat: constat || (diagnostic ? diagnostic.constat : 'objectif non atteint'), diagnostic: diagnostic || null, resultat: resultat || null };
}

function goalOk(g, constat, resultat) {
  return { id: g.id || null, type: g.type, ok: true, constat: constat, diagnostic: null, resultat: resultat || null };
}

/* Dernier nœud atteint par le trafic à l'aller, pour placer « devrait être bloqué » :
 * la réponse revenue à la source (livraison au retour) ne compte pas. */
function lastReached(r) {
  for (let i = r.evenements.length - 1; i >= 0; i--) {
    const e = r.evenements[i];
    if ((e.type === 'livraison' || e.type === 'connexion') && e.sens === 'aller' && e.noeud !== r.de) return e.noeud;
  }
  for (let i = r.evenements.length - 1; i >= 0; i--) {
    const e = r.evenements[i];
    if (e.type === 'livraison' || e.type === 'connexion') return e.noeud;
  }
  return r.de;
}

/* Nœuds traversés par l'opération, dans l'ordre, avec le sens du premier passage. */
function nodesSeen(r) {
  const out = [];
  const seen = new Set();
  for (const e of r.evenements || []) {
    if (!e.noeud || seen.has(e.noeud + '|' + e.sens)) continue;
    seen.add(e.noeud + '|' + e.sens);
    out.push({ noeud: e.noeud, sens: e.sens });
  }
  return out;
}

/* Un échec de trafic dont la vraie cause est une route que le noyau a refusée : un nœud
 * du trajet porte une route refusée qui couvrait la destination (à l'aller) ou la source
 * (au retour). Le paquet a pris une autre route et meurt plus loin ; le diagnostic désigne
 * la route refusée, là où l'apprenant doit corriger. Une règle de pare-feu refusée sur le
 * trajet est signalée dans le constat. */
function refineFailure(net, g, r, d) {
  if (!net || !r || !d) return d;
  const dst = net.addressOf(g.vers);
  const src = net.addressOf(g.de);
  const extra = [];
  for (const h of nodesSeen(r)) {
    const N = net.c.nodes.get(h.noeud);
    if (!N || !N.l3) continue;
    const addr = h.sens === 'retour' ? src : dst;
    for (const e of N.routeErrors) {
      const to = e.route && e.route.to !== undefined ? String(e.route.to) : null;
      const c = to ? ip.parseCidr(to) : null;
      if (!addr || !c || !c.ok || !ip.contains(c.cidr, addr)) continue;
      /* Seulement si, acceptée, elle aurait gagné : plus précise que la route suivie. */
      const used = fibLookup(N, ip.toInt(addr));
      if (used && used.prefix >= c.prefix) continue;
      const nd = diag.make(e.code, { noeud: N.id, champ: e.champ, couche: 3, sens: h.sens || null },
        'Route ' + e.champ + ' de ' + N.id + ' refusée par le noyau (' + e.message + ') : sans elle, le paquet prend une autre route. Symptôme : ' + (d.constat || d.titre) + '');
      const tpl = e.code === 'ROUTE_REFUSEE' && e.raison ? ROUTE_REFUSEE_RAISON[e.raison] : null;
      if (tpl) nd.indices[2] = fillHint(tpl, { noeud: N.id, champ: e.champ });
      return nd;
    }
    if (N.nf && N.nf.errors.length && extra.indexOf(N.id) < 0) extra.push(N.id);
  }
  if (!extra.length) return d;
  const out = Object.assign({}, d);
  out.constat = (d.constat || '') + ' Sur ' + extra.join(', ') + ', au moins une règle de pare-feu a été refusée par le noyau et n\'est pas chargée.';
  return out;
}

/* Où placer « devrait être bloqué » : sur le filtre qui a laissé passer le premier paquet
 * de l'aller (la règle ACCEPT, ou la politique ACCEPT de la chaîne), sinon sur le dernier
 * nœud atteint. */
function shouldBlockDiag(r, what) {
  for (const e of r.evenements || []) {
    if (e.type === 'nf' && e.decision === 'ACCEPT' && e.sens === 'aller' && e.regle) {
      const w = e.regle;
      const champ = w.index === null || w.index === undefined ? 'politique' : 'règle ' + w.index;
      return diag.make('OBJ_DEVRAIT_ETRE_BLOQUE', { noeud: e.noeud, interface: e.interface || null, chaine: w.chaine, table: w.table, champ: champ, couche: 3 },
        what + ' passe alors qu\'il devrait être bloqué : sur ' + e.noeud + ', ' + (champ === 'politique' ? 'la politique ACCEPT de ' + w.table + '/' + w.chaine : 'la règle ' + w.index + ' de ' + w.table + '/' + w.chaine + ' (' + w.texte + ')') + ' le laisse passer.');
    }
  }
  const node = lastReached(r);
  return diag.make('OBJ_DEVRAIT_ETRE_BLOQUE', { noeud: node, couche: 3 }, what + ' passe jusqu\'à ' + node + ' alors qu\'il devrait être bloqué.');
}

function expectReach(g, r, okWord, what, net) {
  const want = g.attendu === undefined ? true : (g.attendu === true || g.attendu === okWord || g.attendu === 'succes' || g.attendu === 'joignable');
  if (want && r.ok) return goalOk(g, what + ' : réussi.', r);
  if (want) return goalFail(g, refineFailure(net, g, r, r.diagnostic), null, r);
  if (!r.ok) return goalOk(g, what + ' : bloqué, comme demandé.', r);
  return goalFail(g, shouldBlockDiag(r, what), null, r);
}

/* Vérifie un objectif sur un réseau construit. */
goals.check = function (net, g) {
  switch (g.type) {
    case 'ping': {
      const r = net.ping(g.de, g.vers, g.options || {});
      return expectReach(g, r, 'joignable', 'ping de ' + g.de + ' vers ' + g.vers, net);
    }
    case 'tcp': case 'udp': {
      const r = g.type === 'tcp' ? net.tcp(g.de, g.vers, g.port, g.options || {}) : net.udp(g.de, g.vers, g.port, g.options || {});
      const what = g.type.toUpperCase() + ' de ' + g.de + ' vers ' + g.vers + ':' + g.port;
      if (g.attendu === 'refuse') {
        if (r.errno === 'ECONNREFUSED' || r.etat === 'refuse') return goalOk(g, what + ' : refusé, comme demandé.', r);
        return goalFail(g, r.ok ? shouldBlockDiag(r, what) : r.diagnostic, null, r);
      }
      const res = expectReach(g, r, 'ouvert', what, net);
      if (res.ok && g.source && r.ok && r.source_vue !== g.source) {
        return goalFail(g, diag.make('OBJ_SOURCE_INATTENDUE', { noeud: r.serveur ? r.serveur.noeud : g.vers }, (r.serveur ? r.serveur.noeud : g.vers) + ' voit la source ' + r.source_vue + ' au lieu de celle demandée.'), null, r);
      }
      return res;
    }
    case 'source': {
      const r = (g.proto || 'tcp') === 'udp' ? net.udp(g.de, g.vers, g.port) : net.tcp(g.de, g.vers, g.port);
      if (!r.ok) return goalFail(g, r.diagnostic, null, r);
      if (r.source_vue === g.source) return goalOk(g, 'Le serveur voit bien la source attendue.', r);
      return goalFail(g, diag.make('OBJ_SOURCE_INATTENDUE', { noeud: r.serveur ? r.serveur.noeud : g.vers }, 'Le serveur voit ' + r.source_vue + ' comme source.'), null, r);
    }
    case 'chemin': {
      const r = net.traceroute(g.de, g.vers, g.options || {});
      if (!r.atteint) return goalFail(g, r.diagnostic, null, r);
      const hops = r.sauts.map(function (h) { return h.adresse; });
      const want = asArray(g.passe_par).map(function (x) { return net.addressOf(x) ? null : x; });
      void want;
      const nodesOnPath = [];
      for (const h of hops) {
        const o = h ? (function () { for (const M of net.c.nodes.values()) if (M.l3) for (const I of M.ifaces.values()) for (const a of I.addrs) if (a.ip === h) return M.id; return null; })() : null;
        nodesOnPath.push(o);
      }
      const need = asArray(g.passe_par);
      let k = 0;
      for (const n of nodesOnPath) if (k < need.length && n === need[k]) k++;
      if (k === need.length) return goalOk(g, 'Le trafic passe par ' + need.join(', ') + '.', r);
      const prev = k === 0 ? g.de : need[k - 1];
      return goalFail(g, diag.make('OBJ_CHEMIN', { noeud: prev }, 'Le trajet suivi (' + nodesOnPath.map(function (x) { return x || '*'; }).join(' → ') + ') ne passe pas par ' + need[k] + ' après ' + prev + '.'), null, r);
    }
    case 'route': {
      const r = net.routeGet(g.noeud, g.destination, g.options || {});
      if (r.erreur) return goalFail(g, diag.make('PAS_DE_ROUTE', { noeud: g.noeud, champ: 'routes' }, r.message), null, r);
      /* via: null exige une route directe (destination sur le lien, sans passerelle). */
      const directWanted = Object.prototype.hasOwnProperty.call(g, 'via') && g.via === null;
      if ((g.via && r.via !== g.via) || (directWanted && r.via) || (g.dev && r.dev !== g.dev)) return goalFail(g, diag.make('OBJ_CHEMIN', { noeud: g.noeud, champ: r.champ || 'routes' }, g.noeud + ' envoie ' + g.destination + ' via ' + (r.via || 'le lien direct') + ' sur ' + r.dev + '.'), null, r);
      /* prefixe : longueur de préfixe de la route choisie (route résumée exacte). */
      if (g.prefixe !== undefined && g.prefixe !== null) {
        const N = net.l3(g.noeud);
        const used = fibLookup(N, ip.toInt(g.destination));
        if (!used || used.prefix !== Number(g.prefixe)) return goalFail(g, diag.make('OBJ_CHEMIN', { noeud: g.noeud, champ: (used && used.champ) || 'routes' }, 'La route que ' + g.noeud + ' choisit pour ' + g.destination + ' n\'a pas la longueur de préfixe demandée.'), null, r);
      }
      return goalOk(g, 'Route conforme.', r);
    }
    case 'route_compte': {
      /* Nombre de routes statiques acceptées par le noyau sur un nœud (max, min). */
      const N = net.l3(g.noeud);
      const n = N.routes.filter(function (x) { return x.proto === 'static'; }).length;
      if (g.max !== undefined && n > Number(g.max)) return goalFail(g, diag.make('OBJ_ROUTES_EN_TROP', { noeud: g.noeud, champ: 'routes' }, g.noeud + ' a ' + n + ' routes statiques, plus que ce que demande la consigne.'), null, n);
      if (g.min !== undefined && n < Number(g.min)) return goalFail(g, diag.make('OBJ_ROUTES_EN_TROP', { noeud: g.noeud, champ: 'routes' }, g.noeud + ' a ' + n + ' routes statiques, moins que ce que demande la consigne.'), null, n);
      return goalOk(g, g.noeud + ' a ' + n + ' route(s) statique(s).', n);
    }
    case 'regle': {
      /* Forme des règles d'un nœud : une règle (de la chaîne donnée) dont le texte
       * iptables-save correspond au motif doit exister (present: true, défaut) ou non. */
      const N = net.l3(g.noeud);
      const want = g.present === undefined ? true : !!g.present;
      const re = new RegExp(g.motif);
      const hits = [];
      if (N.nf) {
        for (const tn of Object.keys(N.nf.tables)) {
          if (g.table && tn !== g.table) continue;
          const chains = N.nf.tables[tn].chains;
          for (const cn of Object.keys(chains)) {
            if (g.chaine && cn !== g.chaine) continue;
            chains[cn].rules.forEach(function (rl) { if (re.test(netfilter.ruleText(rl))) hits.push({ table: tn, chaine: cn, ligne: rl.ligne }); });
          }
        }
      }
      if (want && hits.length) return goalOk(g, 'Les règles ont la forme demandée.', hits);
      if (!want && !hits.length) return goalOk(g, 'Aucune règle de la forme interdite.', hits);
      const h0 = hits[0];
      return goalFail(g, diag.make('OBJ_FORME_REGLE', { noeud: g.noeud, champ: h0 ? 'firewall ligne ' + h0.ligne : 'firewall', chaine: h0 ? h0.chaine : (g.chaine || null), table: h0 ? h0.table : (g.table || null) },
        want ? 'Aucune règle de ' + g.noeud + (g.chaine ? ' (chaîne ' + g.chaine + ')' : '') + ' n\'a la forme que demande la consigne.' : 'La ligne ' + h0.ligne + ' des règles de ' + g.noeud + ' a une forme que la consigne exclut.'), null, hits);
    }
    case 'dns': {
      const useDig = !!(g.serveur || (g.rtype && g.rtype !== 'A') || g.outil === 'dig');
      const r = useDig ? net.dig(g.de, g.nom, g.rtype || 'A', { server: g.serveur }) : net.resolve(g.de, g.nom, g.options || {});
      const got = useDig ? r.reponse.filter(function (x) { return x.type === (g.rtype || 'A'); }).map(rdataText) : r.adresses;
      const status = useDig ? (r.statut === 'NOERROR' && !got.length ? 'NODATA' : r.statut) : (r.ok ? 'NOERROR' : (r.dns ? r.dns.statut : 'ECHEC'));
      if (g.attendu === 'NXDOMAIN' || g.attendu === 'NODATA') {
        if (status === g.attendu) return goalOk(g, 'Réponse ' + status + ' comme attendu.', r);
        return goalFail(g, r.diagnostic || diag.make('DNS_MAUVAISE_REPONSE', { noeud: g.de, nom: g.nom }, 'Statut obtenu : ' + status + '.'), null, r);
      }
      const want = asArray(g.attendu);
      if (!r.ok && !got.length) return goalFail(g, r.diagnostic || diag.make(status === 'NXDOMAIN' ? 'DNS_NXDOMAIN' : 'DNS_NODATA', { noeud: g.de, nom: g.nom }, 'Aucune réponse pour ' + g.nom + ' (' + status + ').'), null, r);
      if (want.every(function (w) { return got.indexOf(w) >= 0; }) && got.length === want.length) return goalOk(g, g.nom + ' se résout comme attendu.', r);
      let code = 'DNS_MAUVAISE_REPONSE';
      if (!useDig && r.source === 'files') code = 'DNS_HOSTS_PRIORITAIRE';
      else if (!useDig && r.nom_interroge && r.nom_interroge !== dnsName(g.nom)) code = 'DNS_RECHERCHE';
      else if (useDig && r.reponse.length && r.evenements.some(function (e) { return e.type === 'dns-cache'; })) code = 'DNS_CACHE_PERIME';
      if (code === 'DNS_CACHE_PERIME') return goalFail(g, diag.make(code, { noeud: r.serveur ? (function () { for (const M of net.c.nodes.values()) if (M.l3 && net.addressOf(M.id) === r.serveur) return M.id; return g.de; })() : g.de, nom: g.nom }, 'La réponse ' + got.join(', ') + ' vient du cache du résolveur.'), null, r);
      return goalFail(g, diag.make(code, { noeud: g.de, nom: g.nom }, g.nom + ' donne ' + got.join(', ') + (r.source ? ' (source : ' + r.source + ')' : '') + '.'), null, r);
    }
    case 'http': {
      const r = net.http(g.de, g.url, g.options || {});
      const want = g.statut === undefined ? 200 : g.statut;
      if (r.statut === want && (g.corps === undefined || r.corps === g.corps)) return goalOk(g, 'Réponse ' + r.statut + ' conforme.', r);
      if (r.statut === null || r.statut === undefined) return goalFail(g, r.diagnostic, r.erreur ? r.erreur.message : null, r);
      return goalFail(g, r.diagnostic && r.statut >= 400 ? r.diagnostic : diag.make('HTTP_STATUT', { noeud: r.serveur ? r.serveur.noeud : g.de }, 'Statut ' + r.statut + (g.corps !== undefined ? ', contenu « ' + String(r.corps).slice(0, 40) + ' »' : '') + '.'), null, r);
    }
    case 'cloud': {
      const r = cloud.evaluate(g.modele, g.flux);
      const want = g.attendu === undefined ? true : !!g.attendu;
      if (r.ok === want) return goalOk(g, want ? 'Le flux passe.' : 'Le flux est bloqué, comme demandé.', r);
      if (want) return goalFail(g, r.diagnostic, null, r);
      /* « Devrait être bloqué » : sur l'ACL réseau définie qui l'a laissé passer, sinon sur
       * les groupes de sécurité de l'instance de destination (ou de la source, vers
       * l'extérieur), sinon sur la destination. */
      const nacl = r.etapes.filter(function (e) { return e.composant === 'nacl' && e.sens === 'aller' && e.defini; }).pop();
      const sg = r.etapes.filter(function (e) { return e.composant === 'sg' && e.sens === 'aller'; }).pop();
      const where = nacl ? { noeud: nacl.noeud, champ: nacl.regle, composant: 'nacl' } : (sg ? { noeud: sg.id, composant: 'sg' } : { noeud: String(g.flux.to) });
      return goalFail(g, diag.make('OBJ_DEVRAIT_ETRE_BLOQUE', where, 'Le flux passe alors qu\'il devrait être bloqué' + (nacl ? ' : l\'ACL de ' + nacl.noeud + ' le laisse passer (' + nacl.regle + ').' : (sg ? ' : les groupes de sécurité de ' + sg.id + ' l\'autorisent (' + sg.detail + ').' : '.'))), null, r);
    }
    case 'lint': {
      /* codes : liste de codes à refuser, quelle que soit leur gravité (par exemple un
       * avertissement CONFIG_VLAN) ; sans elle, seules les erreurs comptent. */
      const codes = g.codes ? asArray(g.codes) : null;
      const l = NetSim.lint(net).filter(function (d) { return codes ? (d.gravite === 'erreur' || codes.indexOf(d.code) >= 0) : d.gravite === 'erreur'; });
      if (!l.length) return goalOk(g, 'Aucune erreur de configuration.', l);
      return goalFail(g, diag.make('OBJ_LINT', { noeud: l[0].noeud, interface: l[0].interface, champ: l[0].champ }, l.length + ' erreur(s) : ' + l[0].constat), null, l);
    }
    default:
      return goalFail(g, null, 'type d\'objectif inconnu : ' + g.type);
  }
};

/* Un nombre écrit avec des espaces de groupement à la française (« 16 777 216 », espace
 * normale, insécable ou fine) se lit sans ses espaces ; tout autre texte est rendu tel quel. */
function sansGroupes(a) {
  const t = String(a).trim();
  return /^\d{1,3}([ \u00a0\u202f\u2009]\d{3})+$/.test(t) ? t.replace(/[ \u00a0\u202f\u2009]/g, '') : t;
}
NetSim.sansGroupes = sansGroupes;

/* Calculs d'adressage : la réponse de l'apprenant est comparée au calcul du moteur.
 * Le diagnostic nomme le champ faux, jamais la bonne valeur. */
goals.calc = function (q, answer) {
  const ent = q.entree || {};
  const champ = q.question;
  const syntax = function () { return diag.make('CALC_SYNTAXE', { champ: champ }, 'La réponse ne se lit pas comme une valeur de ce type.'); };
  const wrong = function (code) { return diag.make(code, { champ: champ }, 'La valeur donnée pour « ' + champ + ' » est fausse.'); };
  const a = String(answer === undefined || answer === null ? '' : answer).trim();
  let good;
  switch (champ) {
    case 'reseau': { const c = ip.parseCidr(ent.adresse, {}); good = c.network; if (!ip.isIPv4(a)) return { ok: false, diagnostic: syntax() }; return a === good ? { ok: true } : { ok: false, diagnostic: wrong('CALC_RESEAU') }; }
    case 'broadcast': { const c = ip.parseCidr(ent.adresse, {}); good = c.broadcast; if (good === null) return { ok: a === '' || a === '-', diagnostic: a === '' || a === '-' ? null : wrong('CALC_BROADCAST') }; if (!ip.isIPv4(a)) return { ok: false, diagnostic: syntax() }; return a === good ? { ok: true } : { ok: false, diagnostic: wrong('CALC_BROADCAST') }; }
    case 'premiere': case 'derniere': { const h = ip.hostRange(ent.adresse); good = champ === 'premiere' ? h.first : h.last; if (!ip.isIPv4(a)) return { ok: false, diagnostic: syntax() }; return a === good ? { ok: true } : { ok: false, diagnostic: wrong(champ === 'premiere' ? 'CALC_PREMIERE' : 'CALC_DERNIERE') }; }
    case 'masque': { const c = ip.parseCidr(ent.adresse, {}); if (!ip.isIPv4(a)) return { ok: false, diagnostic: syntax() }; return a === c.mask ? { ok: true } : { ok: false, diagnostic: wrong('CALC_MASQUE') }; }
    case 'prefixe': { const m = ip.maskToPrefix(ent.masque); const v = Number(a.replace(/^\//, '')); if (!/^\/?\d+$/.test(a)) return { ok: false, diagnostic: syntax() }; return m.ok && v === m.prefix ? { ok: true } : { ok: false, diagnostic: wrong('CALC_PREFIXE') }; }
    case 'nb_hotes': { const h = ip.hostRange(ent.adresse); const nb = sansGroupes(a); if (!/^\d+$/.test(nb)) return { ok: false, diagnostic: syntax() }; return Number(nb) === h.count ? { ok: true } : { ok: false, diagnostic: wrong('CALC_NB_HOTES') }; }
    case 'wildcard': { const c = ip.parseCidr(ent.adresse, {}); if (!ip.isIPv4(a)) return { ok: false, diagnostic: syntax() }; return a === ip.wildcard(c.prefix) ? { ok: true } : { ok: false, diagnostic: wrong('CALC_WILDCARD') }; }
    case 'binaire': { const b = ip.toBinary(String(ent.adresse || '').split('/')[0]); if (!b) return { ok: false, diagnostic: null }; const norm = a.replace(/[\s.]/g, ''); if (!/^[01]{32}$/.test(norm)) return { ok: false, diagnostic: syntax() }; return norm === b.bits ? { ok: true } : { ok: false, diagnostic: wrong('CALC_BINAIRE') }; }
    case 'categorie': { const cl = ip.version(String(ent.adresse || '')) === 6 ? ip.classify6(String(ent.adresse).split('/')[0]) : ip.classify(ent.adresse); if (!cl) return { ok: false, diagnostic: null }; return a === cl.categorie ? { ok: true } : { ok: false, diagnostic: wrong('CALC_CATEGORIE') }; }
    case 'appartenance': { const v = ip.contains(ent.reseau, ent.adresse); const ans = /^(oui|vrai|true)$/i.test(a); if (!/^(oui|non|vrai|faux|true|false)$/i.test(a)) return { ok: false, diagnostic: syntax() }; return ans === v ? { ok: true } : { ok: false, diagnostic: wrong('CALC_APPARTENANCE') }; }
    case 'chevauchement': { const fa = ip.version(String(ent.a || '')), fb = ip.version(String(ent.b || '')); const v = fa !== fb ? false : (fa === 6 ? ip.overlaps6(ent.a, ent.b) : ip.overlaps(ent.a, ent.b)); const ans = /^(oui|vrai|true)$/i.test(a); if (!/^(oui|non|vrai|faux|true|false)$/i.test(a)) return { ok: false, diagnostic: syntax() }; return ans === v ? { ok: true } : { ok: false, diagnostic: wrong('CALC_CHEVAUCHEMENT') }; }
    case 'ipv6': { if (!ip.parse6(a).ok) return { ok: false, diagnostic: syntax() }; return a === ip.format6(ent.adresse) ? { ok: true } : { ok: false, diagnostic: wrong('CALC_IPV6') }; }
    default: return { ok: false, diagnostic: null };
  }
};

/* Évalue un exercice complet : la topologie de l'apprenant (ou celle de départ),
 * le lint, puis chaque objectif dans l'ordre sur le même réseau. */
NetSim.exercise = {
  evaluate: function (ex, answer) {
    answer = answer || {};
    const topo = answer.topologie || answer.topology || ex.topologie || ex.topology || null;
    const res = { ok: true, score: 0, total: 0, objectifs: [], lint: [] };
    let net = null;
    if (topo) {
      net = new Net(topo, { date: ex.date });
      res.lint = NetSim.lint(net);
    }
    for (const g of asArray(ex.objectifs || ex.goals)) {
      let r;
      if (g.type === 'calcul') {
        const c = goals.calc(g, (answer.reponses || {})[g.id]);
        r = { id: g.id, type: g.type, ok: c.ok, constat: c.ok ? 'Bonne réponse.' : (c.diagnostic ? c.diagnostic.constat : 'Réponse fausse.'), diagnostic: c.diagnostic || null };
      } else if (g.type === 'vlsm') {
        const v = ip.checkVlsm(g.base, g.besoins, (answer.reponses || {})[g.id] || {}, g.options || {});
        const first = v.erreurs[0];
        r = { id: g.id, type: g.type, ok: v.ok, constat: v.ok ? 'Découpage correct.' : first.code + ' sur ' + first.champ, diagnostic: first ? diag.make(first.code, { champ: first.champ }, 'Le sous-réseau « ' + first.champ + ' » ne convient pas.') : null, erreurs: v.erreurs };
      } else if (!net) {
        r = goalFail(g, null, 'aucune topologie');
      } else {
        r = goals.check(net, g);
        if (r.resultat && r.resultat.evenements) r.evenements = r.resultat.evenements;
      }
      res.objectifs.push(r);
      res.total++;
      if (r.ok) res.score++;
      else res.ok = false;
    }
    return res;
  },
};

// fin des sections

// @@SUITE@@

return NetSim;
}));
