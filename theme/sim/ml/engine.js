/* sysbank — moteur du simulateur ML (domaine MLOps) : MLSim.
 *
 * Moteur pur, sans DOM, déterministe : la seule source de vérité des scènes du parcours et
 * des exercices du Labo ML. Il reproduit les calculs de scikit-learn 1.9.1 (et de NumPy 2.5,
 * SciPy 1.18) sur le jeu Bot Hunter ; l'API, les sources et chaque écart sont décrits dans
 * theme/sim/ml/ENGINE.md, et tools/oracle_ml.py confronte le moteur à scikit-learn.
 *
 * Navigateur : expose window.MLSim (aucune autre déclaration globale). Node : require().
 * Parties : A socle et hasard, B données, C préparation, D modèles, E découpages et
 * évaluation, F métriques, G dérive et projection, H pipeline, I scènes, J diagnostics,
 * K exercices et lint.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MLSim = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ML = { version: '1.0.0', reference: { 'scikit-learn': '1.9.1', numpy: '2.5.5', scipy: '1.18.1' } };

  /* =====================================================================================
   * A. Socle : petits outils numériques et générateurs de hasard compatibles NumPy
   * ===================================================================================== */

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function range(n) { var a = new Array(n); for (var i = 0; i < n; i++) a[i] = i; return a; }
  function sum(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }
  function mean(a) { return a.length ? sum(a) / a.length : NaN; }
  /* Écart-type de population (ddof = 0), comme numpy.std et StandardScaler. */
  function std(a) {
    var m = mean(a), s = 0;
    for (var i = 0; i < a.length; i++) { var d = a[i] - m; s += d * d; }
    return Math.sqrt(s / a.length);
  }
  function median(a) { return quantile(a, 0.5); }
  /* Quantile à interpolation linéaire (numpy.quantile, method="linear"). */
  function quantile(a, q) {
    var s = Float64Array.from(a).sort();
    return quantileTrie(s, q);
  }
  function quantileTrie(s, q) {
    var n = s.length;
    if (!n) return NaN;
    var pos = (n - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return s[lo];
    var g = pos - lo;
    /* numpy._lerp : a + (b - a) * g, et b - (b - a) * (1 - g) quand g >= 0,5. */
    var d = s[hi] - s[lo];
    return g >= 0.5 ? s[hi] - d * (1 - g) : s[lo] + d * g;
  }
  /* Arrondi de numpy.round (demi au pair, sur x * 10^n). */
  function arrondi(x, n) {
    var f = Math.pow(10, n || 0), y = x * f, r = Math.round(y);
    if (Math.abs(y % 1) === 0.5) r = 2 * Math.round(y / 2);
    return r / f;
  }
  function argsortStable(v) {
    var idx = range(v.length);
    idx.sort(function (a, b) { return v[a] < v[b] ? -1 : v[a] > v[b] ? 1 : a - b; });
    return idx;
  }
  function uniqueTrie(v) {
    var s = Array.from(v).sort(function (a, b) { return a < b ? -1 : a > b ? 1 : 0; }), out = [];
    for (var i = 0; i < s.length; i++) if (i === 0 || s[i] !== s[i - 1]) out.push(s[i]);
    return out;
  }
  function bincount(v, n) {
    var c = new Array(n).fill(0);
    for (var i = 0; i < v.length; i++) c[v[i]]++;
    return c;
  }
  function erreur(msg) { var e = new Error(msg); e.ml = true; return e; }

  /* ---- MT19937 et RandomState « legacy » de NumPy ---------------------------------------
   * Reproduit numpy.random.RandomState(graine) : init_genrand, génération 32 bits, tirage
   * borné par masque et rejet (legacy), permutation par Fisher-Yates à rebours, random_sample
   * en 53 bits. C'est ce générateur que scikit-learn utilise pour train_test_split,
   * StratifiedKFold, les graines des arbres d'une forêt et le bootstrap. */
  function RandomState(graine) {
    var mt = new Uint32Array(624), idx = 624;
    mt[0] = graine >>> 0;
    for (var i = 1; i < 624; i++) {
      var p = mt[i - 1] ^ (mt[i - 1] >>> 30);
      /* 1812433253 * p + i, modulo 2^32, sans perdre de bits. */
      mt[i] = ((((p & 0xffff0000) >>> 16) * 1812433253) << 16) + (p & 0x0000ffff) * 1812433253 + i;
    }
    function genere() {
      var y, k;
      for (k = 0; k < 624; k++) {
        y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
      }
      idx = 0;
    }
    function u32() {
      if (idx >= 624) genere();
      var y = mt[idx++];
      y ^= (y >>> 11);
      y ^= (y << 7) & 0x9d2c5680;
      y ^= (y << 15) & 0xefc60000;
      y ^= (y >>> 18);
      return y >>> 0;
    }
    /* Entier uniforme dans [0, max] (random_interval / buffered_bounded_masked_uint32). */
    function intervalle(max) {
      if (max === 0) return 0;
      var mask = max;
      mask |= mask >>> 1; mask |= mask >>> 2; mask |= mask >>> 4; mask |= mask >>> 8; mask |= mask >>> 16;
      mask >>>= 0;
      var v;
      while ((v = (u32() & mask) >>> 0) > max) { /* rejet */ }
      return v;
    }
    var rs = {
      u32: u32,
      intervalle: intervalle,
      /* randint(low, high) ou randint(low, high, size) : [low, high[. */
      randint: function (low, high, size) {
        if (high === undefined) { high = low; low = 0; }
        var rng = high - 1 - low;
        if (size === undefined) return low + intervalle(rng);
        var out = new Array(size);
        for (var i = 0; i < size; i++) out[i] = low + intervalle(rng);
        return out;
      },
      shuffle: function (a) {
        for (var i = a.length - 1; i > 0; i--) {
          var j = intervalle(i), t = a[i]; a[i] = a[j]; a[j] = t;
        }
        return a;
      },
      permutation: function (n) {
        var a = typeof n === 'number' ? range(n) : Array.from(n);
        return rs.shuffle(a);
      },
      random_sample: function () {
        var a = u32() >>> 5, b = u32() >>> 6;
        return (a * 67108864.0 + b) / 9007199254740992.0;
      },
      /* choice(n, size, replace=True, p) : cumul normalisé puis searchsorted à droite. */
      choiceP: function (n, size, p) {
        var cdf = new Float64Array(n), s = 0;
        for (var i = 0; i < n; i++) { s += p[i]; cdf[i] = s; }
        var last = cdf[n - 1];
        for (i = 0; i < n; i++) cdf[i] /= last;
        var out = new Array(size);
        for (var k = 0; k < size; k++) {
          var u = rs.random_sample(), lo = 0, hi = n;
          while (lo < hi) { var mid = (lo + hi) >> 1; if (cdf[mid] <= u) lo = mid + 1; else hi = mid; }
          out[k] = lo;
        }
        return out;
      }
    };
    return rs;
  }
  /* Générateur interne des arbres de scikit-learn (sklearn/utils/_random.pxd, our_rand_r). */
  var RAND_R_MAX = 2147483647;
  function randR(etat) {
    var s = etat.s >>> 0;
    if (s === 0) s = 1;
    s = (s ^ (s << 13)) >>> 0;
    s = (s ^ (s >>> 17)) >>> 0;
    s = (s ^ (s << 5)) >>> 0;
    etat.s = s;
    return s % (RAND_R_MAX + 1);
  }
  function randInt(low, high, etat) { return low + randR(etat) % (high - low); }

  ML.alea = { RandomState: RandomState, randR: randR };
  ML.util = { mean: mean, std: std, median: median, quantile: quantile, arrondi: arrondi, argsortStable: argsortStable, range: range };

  /* =====================================================================================
   * B. Données : le jeu Bot Hunter
   * ===================================================================================== */

  var MESURES = ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes'];
  var COMPORTEMENT = MESURES.slice(0, 4);
  var CONSTRUITES = ['regularite', 'jour'];
  var JEUX = {};

  /* Une table : { colonnes: [noms], lignes: [[…]], index: {nom: rang} }. Accepte le format
   * des fichiers ({colonnes: [noms], lignes}), le format colonnaire embarqué dans les pages
   * ({format: "colonnes", n, colonnes: {nom: [valeurs]}}) et une liste d'objets. */
  function table(json) {
    if (json && json.index && Array.isArray(json.lignes)) return json;
    if (json && json.format === 'colonnes' && isObj(json.colonnes)) {
      var noms = Object.keys(json.colonnes), n = json.n !== undefined ? json.n : (noms.length ? json.colonnes[noms[0]].length : 0);
      var lignes = new Array(n);
      for (var r = 0; r < n; r++) lignes[r] = noms.map(function (c) { return json.colonnes[c][r]; });
      json = { colonnes: noms, lignes: lignes };
    } else if (Array.isArray(json) && json.length && isObj(json[0])) {
      var ks = Object.keys(json[0]);
      json = { colonnes: ks, lignes: json.map(function (o) { return ks.map(function (k) { return o[k]; }); }) };
    }
    if (!json || !Array.isArray(json.colonnes) || !Array.isArray(json.lignes)) throw erreur('jeu de données mal formé (colonnes, lignes attendues)');
    var t = { colonnes: json.colonnes.slice(), lignes: json.lignes, index: {} };
    t.colonnes.forEach(function (c, i) { t.index[c] = i; });
    return t;
  }
  function valeursColonne(t, nom) {
    if (nom === 'regularite' && t.index.regularite === undefined) {
      var a = t.index.intervalle_ecart_type_ms, b = t.index.intervalle_moyen_ms;
      if (a === undefined || b === undefined) throw erreur('colonne construite « regularite » : le jeu doit contenir intervalle_ecart_type_ms et intervalle_moyen_ms (les citer dans modele.colonnes ou dans un filtre de la scène pour que la page les embarque)');
      return t.lignes.map(function (l) { return arrondi(l[a] / l[b], 3); });
    }
    if (nom === 'jour' && t.index.jour === undefined) {
      var d = t.index.debut;
      if (d === undefined) throw erreur('colonne construite « jour » : le jeu doit contenir debut');
      return t.lignes.map(function (l) { return parseInt(String(l[d]).slice(8, 10), 10); });
    }
    var i = t.index[nom];
    if (i === undefined) throw erreur('colonne inconnue : ' + nom);
    return t.lignes.map(function (l) { return l[i]; });
  }
  function sousTable(t, rangs) {
    return { colonnes: t.colonnes, index: t.index, lignes: rangs.map(function (r) { return t.lignes[r]; }) };
  }
  function concatTables(ts) {
    var t0 = ts[0];
    var out = { colonnes: t0.colonnes, index: t0.index, lignes: [] };
    ts.forEach(function (t) {
      if (t.colonnes.join() !== t0.colonnes.join()) throw erreur('jeux de colonnes différentes');
      out.lignes = out.lignes.concat(t.lignes);
    });
    return out;
  }
  /* Rangs des lignes qui passent le filtre : { semaines, jours, profils, est_bot, <colonne>: valeur | [valeurs] }. */
  function filtrer(t, f) {
    if (!f) return range(t.lignes.length);
    var tests = [];
    Object.keys(f).forEach(function (k) {
      var v = f[k];
      if (v === undefined || v === null) return;
      var col = k === 'semaines' ? 'semaine' : k === 'jours' ? 'jour' : k === 'profils' ? 'profil' : k;
      var vals = valeursColonne(t, col);
      var ok;
      if (k === 'jours' && Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && f.jours_liste !== true) {
        ok = function (x) { return x >= v[0] && x <= v[1]; };
      } else if (Array.isArray(v)) ok = function (x) { return v.some(function (u) { return egal(x, u); }); };
      else ok = function (x) { return egal(x, v); };
      if (k === 'jours_liste') return;
      tests.push(function (r) { return ok(vals[r]); });
    });
    return range(t.lignes.length).filter(function (r) { return tests.every(function (fn) { return fn(r); }); });
  }

  /* Égalité d'un filtre : un booléen se compare par valeur de vérité (est_bot: true ↔ 1). */
  function egal(x, v) {
    if (typeof v === 'boolean') return Boolean(x) === v;
    if (typeof x === 'number' && typeof v === 'string' && v.trim() !== '' && !isNaN(+v)) return x === +v;
    return x === v;
  }
  function enregistrer(nom, json) { JEUX[String(nom).replace(/\.json$/, '')] = table(json); return JEUX[nom]; }
  /* Sous Node seulement : relit content/mlops/donnees/<nom>.json (check_labo, tests, oracle). */
  function chargerNode(nom) {
    try {
      if (typeof require !== 'function' || typeof __dirname !== 'string') return null;
      var fs = require('fs'), path = require('path');
      var f = path.join(__dirname, '..', '..', '..', 'content', 'mlops', 'donnees', nom + '.json');
      if (!fs.existsSync(f)) return null;
      return enregistrer(nom, JSON.parse(fs.readFileSync(f, 'utf8')));
    } catch (e) { return null; }
  }
  function jeu(nom, jeux) {
    nom = String(nom).replace(/\.json$/, '');
    if (jeux && jeux[nom]) return jeux[nom].index ? jeux[nom] : table(jeux[nom]);
    if (nom === 'botgen' || nom === 'semaines') return concatTables([jeu('semaine1', jeux), jeu('semaine2', jeux)]);
    if (JEUX[nom]) return JEUX[nom];
    var t = chargerNode(nom);
    if (!t) throw erreur('jeu de données absent : ' + nom + ' (MLSim.donnees.enregistrer)');
    return t;
  }

  /* Sous-échantillon fixé : { taille, graine, stratifie }. Stratifié comme train_test_split
   * (train_size = taille, stratify = est_bot) ; sinon une permutation de RandomState(graine).
   * Les rangs rendus sont triés, pour garder l'ordre d'arrivée. */
  function echantillon(t, rangs, spec) {
    if (!spec || !spec.taille || spec.taille >= rangs.length) return rangs;
    var y = rangs.map(function (r) { return t.lignes[r][t.index.est_bot]; });
    var tt = trainTest(rangs.length, spec.stratifie === false ? null : y,
      { taille_entrainement: spec.taille, graine: spec.graine || 0 });
    return tt.entrainement.map(function (i) { return rangs[i]; }).sort(function (a, b) { return a - b; });
  }

  ML.donnees = {
    MESURES: MESURES, COMPORTEMENT: COMPORTEMENT, CONSTRUITES: CONSTRUITES,
    table: table, enregistrer: enregistrer, jeu: jeu, colonne: valeursColonne, filtrer: filtrer,
    sousTable: sousTable, concat: concatTables, echantillon: echantillon,
    regularite: function (t) { return valeursColonne(t, 'regularite'); },
    jour: function (t) { return valeursColonne(t, 'jour'); }
  };

  /* =====================================================================================
   * C. Préparation : colonnes construites, encodage, mise à l'échelle
   * ===================================================================================== */

  /* Construit la matrice des variables. colonnes : noms bruts ou construits ; transformations :
   * [{type: ratio, a, b, nom?}, {type: cyclique, colonne}, {type: one-hot, colonne,
   *   categories?, inconnues: ignorer|erreur}, {type: entier, colonne, categories?}].
   * Rend { X: [[…]], noms: [...], encodeurs: [...] } ; les encodeurs appris (catégories) sont
   * réutilisables sur d'autres lignes avec appliquerEncodeurs. */
  /* Les colonnes produites suivent l'ordre de `colonnes` ; une colonne transformée (one-hot,
   * entier, cyclique) qui y figure reçoit son bloc à sa place, comme un ColumnTransformer
   * dont on liste les blocs dans cet ordre. Les transformations absentes de `colonnes` (et
   * les ratios) s'ajoutent à la fin, dans l'ordre de la liste. L'ordre compte : il fixe le
   * tirage des variables candidates d'un arbre. */
  function construire(t, rangs, colonnes, transformations, encodeurs) {
    colonnes = colonnes || [];
    transformations = transformations || [];
    var cols = [], noms = [], enc = encodeurs ? encodeurs.slice() : [];
    var lignes = rangs.map(function (r) { return t.lignes[r]; });
    var tt = { colonnes: t.colonnes, index: t.index, lignes: lignes };
    var transfoDe = {}, place = {};
    transformations.forEach(function (tr, k) { if (tr.colonne && tr.type !== 'ratio') transfoDe[tr.colonne] = k; });
    function bloc(tr, k) {
      var bc = [], bn = [];
      if (tr.type === 'ratio') {
        var a = valeursColonne(tt, tr.a), b = valeursColonne(tt, tr.b);
        bc.push(a.map(function (x, i) { return b[i] === 0 ? 0 : arrondi(x / b[i], tr.decimales === undefined ? 3 : tr.decimales); }));
        bn.push(tr.nom || ('ratio(' + tr.a + ',' + tr.b + ')'));
      } else if (tr.type === 'cyclique') {
        var h = valeursColonne(tt, tr.colonne), per = tr.periode || 24;
        bc.push(h.map(function (x) { return Math.sin(2 * Math.PI * x / per); })); bn.push(tr.colonne + '_sin');
        bc.push(h.map(function (x) { return Math.cos(2 * Math.PI * x / per); })); bn.push(tr.colonne + '_cos');
      } else if (tr.type === 'one-hot') {
        var v = valeursColonne(tt, tr.colonne);
        var cats = (enc[k] && enc[k].categories) || tr.categories || uniqueTrie(v);
        enc[k] = { type: 'one-hot', colonne: tr.colonne, categories: cats };
        var inconnues = v.filter(function (x) { return cats.indexOf(x) < 0; });
        if (inconnues.length && tr.inconnues !== 'ignorer') {
          var e = erreur('Found unknown categories [' + uniqueTrie(inconnues).map(function (x) { return "'" + x + "'"; }).join(', ') + '] in column 0 during transform');
          e.code = 'categorie-inconnue'; e.colonne = tr.colonne; throw e;
        }
        cats.forEach(function (cat) { bc.push(v.map(function (x) { return x === cat ? 1 : 0; })); bn.push(tr.colonne + '_' + cat); });
      } else if (tr.type === 'entier') {
        var w = valeursColonne(tt, tr.colonne);
        var cs = (enc[k] && enc[k].categories) || tr.categories || uniqueTrie(w);
        enc[k] = { type: 'entier', colonne: tr.colonne, categories: cs };
        bc.push(w.map(function (x) { var i = cs.indexOf(x); return i < 0 ? -1 : i; })); bn.push(tr.colonne);
      } else throw erreur('transformation inconnue : ' + tr.type);
      place[k] = true;
      cols.push.apply(cols, bc); noms.push.apply(noms, bn);
    }
    colonnes.forEach(function (c) {
      if (transfoDe[c] !== undefined) { if (!place[transfoDe[c]]) bloc(transformations[transfoDe[c]], transfoDe[c]); return; }
      var v = valeursColonne(tt, c);
      if (typeof v[0] === 'string') throw erreur('colonne texte « ' + c + ' » : encodage nécessaire (one-hot ou entier)');
      cols.push(v); noms.push(c);
    });
    transformations.forEach(function (tr, k) { if (!place[k]) bloc(tr, k); });
    var n = lignes.length, X = new Array(n);
    for (var i = 0; i < n; i++) { var row = new Array(cols.length); for (var j = 0; j < cols.length; j++) row[j] = cols[j][i]; X[i] = row; }
    return { X: X, noms: noms, encodeurs: enc };
  }

  /* StandardScaler : moyenne et écart-type de population par colonne (ddof = 0) ; un
   * écart-type nul devient 1 (comme _handle_zeros_in_scale). */
  var standard = {
    fit: function (X) {
      var d = X[0] ? X[0].length : 0, n = X.length, mu = new Array(d).fill(0), sd = new Array(d).fill(0);
      for (var j = 0; j < d; j++) {
        var s = 0; for (var i = 0; i < n; i++) s += X[i][j];
        var m = s / n, v = 0;
        for (i = 0; i < n; i++) { var e = X[i][j] - m; v += e * e; }
        mu[j] = m; sd[j] = Math.sqrt(v / n);
      }
      return { type: 'standard', moyenne: mu, ecart_type: sd, echelle: sd.map(function (x) { return x < 10 * 2.220446049250313e-16 * 1 ? 1 : x; }) };
    },
    transform: function (p, X) { return X.map(function (r) { return r.map(function (x, j) { return (x - p.moyenne[j]) / p.echelle[j]; }); }); }
  };
  /* MinMaxScaler : (x - min) / (max - min) ; étendue nulle → 1. */
  var minmax = {
    fit: function (X) {
      var d = X[0] ? X[0].length : 0, lo = new Array(d).fill(Infinity), hi = new Array(d).fill(-Infinity);
      X.forEach(function (r) { r.forEach(function (x, j) { if (x < lo[j]) lo[j] = x; if (x > hi[j]) hi[j] = x; }); });
      return { type: 'minmax', min: lo, max: hi, etendue: lo.map(function (l, j) { var e = hi[j] - l; return e === 0 ? 1 : e; }) };
    },
    transform: function (p, X) { return X.map(function (r) { return r.map(function (x, j) { return (x - p.min[j]) / p.etendue[j]; }); }); }
  };
  var SCALERS = { standard: standard, minmax: minmax };
  function ajusterPreparation(etapes, X) {
    var params = [], Z = X;
    (etapes || []).forEach(function (e) {
      var t = typeof e === 'string' ? e : e.type;
      if (!t || t === 'aucune') { params.push(null); return; }
      if (!SCALERS[t]) throw erreur('préparation inconnue : ' + t);
      var p = SCALERS[t].fit(Z); params.push(p); Z = SCALERS[t].transform(p, Z);
    });
    return { params: params, X: Z };
  }
  function appliquerPreparation(params, X) {
    var Z = X;
    (params || []).forEach(function (p) { if (p) Z = SCALERS[p.type].transform(p, Z); });
    return Z;
  }

  ML.prep = { construire: construire, standard: standard, minmax: minmax, ajuster: ajusterPreparation, appliquer: appliquerPreparation };

  /* =====================================================================================
   * D. Modèles
   * ===================================================================================== */

  /* Poids d'échantillon de class_weight : « balanced » = n / (2 · effectif de la classe). */
  function poidsClasses(y, cw) {
    if (!cw) return null;
    var n = y.length, c1 = 0;
    for (var i = 0; i < n; i++) c1 += y[i];
    var w;
    if (cw === 'balanced') w = [n / (2 * (n - c1)), n / (2 * c1)];
    else if (isObj(cw)) w = [cw[0] !== undefined ? cw[0] : cw['0'] || 1, cw[1] !== undefined ? cw[1] : cw['1'] || 1];
    else throw erreur('class_weight inconnu : ' + cw);
    return y.map(function (v) { return w[v]; });
  }

  /* ---- D1. Règles {colonne, sens, seuil} ----------------------------------------------- */
  var SENS = {
    '>': function (x, s) { return x > s; }, '>=': function (x, s) { return x >= s; },
    '<': function (x, s) { return x < s; }, '<=': function (x, s) { return x <= s; }
  };
  /* Applique des règles à une table : connecteur et | ou. Rend un tableau de 0/1. */
  function appliquerRegles(t, rangs, regles, connecteur) {
    var tests = regles.map(function (r) {
      if (!SENS[r.sens]) throw erreur('sens de règle inconnu : ' + r.sens);
      var v = valeursColonne(t, r.colonne);
      return function (i) { return SENS[r.sens](v[i], r.seuil); };
    });
    var ou = connecteur === 'ou';
    return rangs.map(function (i) {
      if (!tests.length) return 0;
      var b = ou ? tests.some(function (f) { return f(i); }) : tests.every(function (f) { return f(i); });
      return b ? 1 : 0;
    });
  }
  /* Meilleure règle à une colonne (scénario 01 du labo, apprend_seuil) : essaie chaque valeur
   * distincte comme seuil, dans les deux sens (> puis <=), garde la première qui fait le moins
   * d'erreurs. */
  function apprendSeuil(x, y) {
    var u = uniqueTrie(x), best = null;
    var idx = argsortStable(x), n = x.length, totalBots = sum(y);
    /* Balayage : pour chaque seuil s, bots et humains <= s. */
    var p = 0, botsBas = 0, humBas = 0;
    for (var k = 0; k < u.length; k++) {
      var s = u[k];
      while (p < n && x[idx[p]] <= s) { if (y[idx[p]]) botsBas++; else humBas++; p++; }
      var humHaut = (n - totalBots) - humBas, botsHaut = totalBots - botsBas;
      var errSup = humHaut + botsBas;      /* règle « > s » */
      var errInf = humBas + botsHaut;      /* règle « <= s » */
      if (best === null || errSup < best.erreurs) best = { erreurs: errSup, seuil: s, sens: '>' };
      if (errInf < best.erreurs) best = { erreurs: errInf, seuil: s, sens: '<=' };
    }
    return best;
  }

  /* ---- D2. Régression logistique ------------------------------------------------------
   * Même problème que LogisticRegression(C, pénalité L2, intercept non pénalisé) :
   *   min  C · Σ sᵢ · logloss(yᵢ, wᵀxᵢ + b) + ½ ‖w‖²
   * résolu par la méthode de Newton avec recherche linéaire, jusqu'à un gradient de norme
   * < 1e-10 : on obtient l'optimum exact, que lbfgs approche à sa tolérance près. */
  function sigmoide(z) { return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)); }
  function log1pexp(z) { return z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)); }
  function resoudre(A, b) {
    var n = b.length, M = A.map(function (r, i) { return r.slice().concat([b[i]]); });
    for (var c = 0; c < n; c++) {
      var piv = c;
      for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      var t = M[c]; M[c] = M[piv]; M[piv] = t;
      if (Math.abs(M[c][c]) < 1e-300) throw erreur('système singulier');
      for (r = c + 1; r < n; r++) {
        var f = M[r][c] / M[c][c];
        if (f !== 0) for (var k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    var x = new Array(n);
    for (var i = n - 1; i >= 0; i--) {
      var s = M[i][n];
      for (var j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }
  function entrainerLogistique(X, y, p) {
    p = p || {};
    var C = p.C === undefined ? 1 : p.C, n = X.length, d = X[0].length;
    var sw = poidsClasses(y, p.class_weight) || new Array(n).fill(1);
    var w = new Array(d + 1).fill(0);  /* w[d] = intercept */
    function objectif(w) {
      var f = 0;
      for (var i = 0; i < n; i++) {
        var z = w[d]; for (var j = 0; j < d; j++) z += w[j] * X[i][j];
        f += sw[i] * (log1pexp(z) - y[i] * z);
      }
      var r = 0; for (j = 0; j < d; j++) r += w[j] * w[j];
      return C * f + 0.5 * r;
    }
    var iter = 0, gnorm = Infinity, fcur = objectif(w);
    for (iter = 0; iter < 100; iter++) {
      var g = new Array(d + 1).fill(0), H = [];
      for (var a = 0; a <= d; a++) H.push(new Array(d + 1).fill(0));
      for (var i = 0; i < n; i++) {
        var xi = X[i], z = w[d];
        for (var j = 0; j < d; j++) z += w[j] * xi[j];
        var pr = sigmoide(z), r = C * sw[i] * (pr - y[i]), s = C * sw[i] * pr * (1 - pr);
        for (j = 0; j < d; j++) {
          g[j] += r * xi[j];
          var sx = s * xi[j];
          for (var k = 0; k <= j; k++) H[j][k] += sx * xi[k];
          H[d][j] += sx;
        }
        g[d] += r; H[d][d] += s;
      }
      for (j = 0; j < d; j++) { g[j] += w[j]; H[j][j] += 1; }
      for (j = 0; j <= d; j++) for (k = j + 1; k <= d; k++) H[j][k] = H[k][j];
      gnorm = Math.sqrt(g.reduce(function (s2, v) { return s2 + v * v; }, 0));
      if (gnorm < 1e-10 * Math.max(1, C * n)) break;
      var step = resoudre(H, g), tpas = 1, wn, fn;
      /* Décrément de Newton (invariant d'échelle) : écart estimé à l'optimum. */
      var decr = 0; for (j = 0; j <= d; j++) decr += g[j] * step[j];
      if (decr / 2 <= 1e-13 * Math.max(1, Math.abs(fcur))) break;
      for (var ls = 0; ls < 60; ls++) {
        wn = w.map(function (v, q) { return v - tpas * step[q]; });
        fn = objectif(wn);
        if (fn <= fcur) break;
        tpas /= 2;
      }
      if (ls === 60) break;   /* plus aucune descente possible : optimum atteint à la précision machine */
      w = wn; fcur = fn;
    }
    return {
      type: 'logistique', coefficients: w.slice(0, d), intercept: w[d], iterations: iter, gradient: gnorm,
      predireProba: function (Xn) {
        return Xn.map(function (r) { var z = w[d]; for (var j = 0; j < d; j++) z += w[j] * r[j]; return sigmoide(z); });
      },
      decision: function (Xn) {
        return Xn.map(function (r) { var z = w[d]; for (var j = 0; j < d; j++) z += w[j] * r[j]; return z; });
      }
    };
  }

  /* ---- D3. Arbre de décision CART (Gini), fidèle à sklearn/tree/_splitter.pyx ----------
   * Variables converties en float32 comme scikit-learn ; recherche du meilleur seuil sur
   * chaque variable tirée, dans l'ordre du générateur interne (our_rand_r) initialisé par
   * RandomState(random_state).randint(0, RAND_R_MAX) ; seuil au milieu de deux valeurs
   * (somme des moitiés) ; construction en profondeur d'abord (pile : droite puis gauche) ;
   * feuille quand la profondeur est atteinte, le nœud pur (impureté <= epsilon) ou trop petit.
   * La feuille garde la part pondérée de chaque classe (tree_.value). */
  var EPS = 2.220446049250313e-16, FEATURE_THRESHOLD = Math.fround(1e-7);
  /* Colonnes float32 et rangs denses : calculés une fois par forêt, partagés par ses arbres. */
  function preparerArbre(X) {
    var n = X.length, d = X[0].length, Xf = new Array(d), rangs = new Array(d);
    for (var j = 0; j < d; j++) {
      var col = new Float32Array(n);
      for (var i = 0; i < n; i++) col[i] = X[i][j];
      Xf[j] = col;
      var ord = Array.from(range(n)).sort(function (a, b) { return col[a] - col[b] || a - b; });
      var rk = new Uint32Array(n), cur = 0;
      for (var q = 0; q < n; q++) { if (q > 0 && col[ord[q]] !== col[ord[q - 1]]) cur++; rk[ord[q]] = cur; }
      rangs[j] = rk;
    }
    return { Xf: Xf, rangs: rangs };
  }
  function entrainerArbre(X, y, p, sw, pre) {
    p = p || {};
    var n = X.length, d = X[0].length;
    var maxDepth = p.max_depth === undefined || p.max_depth === null ? Infinity : p.max_depth;
    var msl = p.min_samples_leaf || 1, mss = p.min_samples_split || 2;
    var maxFeat = d;
    if (p.max_features === 'sqrt') maxFeat = Math.max(1, Math.floor(Math.sqrt(d)));
    else if (p.max_features === 'log2') maxFeat = Math.max(1, Math.floor(Math.log2(d)));
    else if (typeof p.max_features === 'number') maxFeat = p.max_features < 1 ? Math.max(1, Math.floor(p.max_features * d)) : p.max_features;
    var cw = poidsClasses(y, p.class_weight);
    var w = new Float64Array(n);
    for (var i = 0; i < n; i++) w[i] = (sw ? sw[i] : 1) * (cw ? cw[i] : 1);
    /* Colonnes en float32. */
    /* Rang dense de chaque valeur float32 par variable : trier un nœud revient à trier des
     * entiers rang · n + indice (tri numérique natif, stable par indice). */
    pre = pre || preparerArbre(X);
    var Xf = pre.Xf, rangs = pre.rangs, j;
    var cles = n * n < 4294967296 ? new Uint32Array(n) : new Float64Array(n);
    var rs = RandomState(p.random_state === undefined || p.random_state === null ? 0 : p.random_state);
    var etat = { s: rs.randint(0, RAND_R_MAX) };
    var samples = [];
    for (i = 0; i < n; i++) if (w[i] !== 0) samples.push(i);
    samples = Int32Array.from(samples);
    var features = Int32Array.from(range(d)), constantes = new Int32Array(d);
    var nodes = [];   /* {gauche, droite, variable, seuil, valeur:[p0,p1], n, wn, impurete} */
    var fv = new Float32Array(samples.length);
    var importances = new Float64Array(d), wTotal = 0;
    for (i = 0; i < samples.length; i++) wTotal += w[samples[i]];

    function sommes(start, end) {
      var s0 = 0, s1 = 0;
      for (var q = start; q < end; q++) { var k = samples[q]; if (y[k]) s1 += w[k]; else s0 += w[k]; }
      return [s0, s1];
    }
    function gini(s0, s1, wn) { return 1.0 - (s0 * s0 + s1 * s1) / (wn * wn); }
    /* Trie samples[start:end] selon la variable f (tri stable), remplit fv. */
    function trier(f, start, end) {
      var col = Xf[f], rk = rangs[f], m = end - start, k = cles.subarray(0, m);
      for (var q = 0; q < m; q++) { var sidx = samples[start + q]; k[q] = rk[sidx] * n + sidx; }
      k.sort();
      for (q = 0; q < m; q++) { var s2 = k[q] % n; samples[start + q] = s2; fv[start + q] = col[s2]; }
    }
    function split(start, end, impurete, nConst, tot) {
      var best = { pos: end, variable: -1, seuil: 0, prox: -Infinity };
      var fi = d, nVisited = 0, nFound = 0, nDrawn = 0, nKnown = nConst, nTotal = nConst;
      var wnode = tot[0] + tot[1];
      while (fi > nTotal && (nVisited < maxFeat || nVisited <= nFound + nDrawn)) {
        nVisited++;
        var fj = randInt(nDrawn, fi - nFound, etat), t;
        if (fj < nKnown) { t = features[nDrawn]; features[nDrawn] = features[fj]; features[fj] = t; nDrawn++; continue; }
        fj += nFound;
        var f = features[fj];
        trier(f, start, end);
        if (fv[end - 1] <= Math.fround(fv[start] + FEATURE_THRESHOLD)) {
          t = features[fj]; features[fj] = features[nTotal]; features[nTotal] = t;
          nFound++; nTotal++; continue;
        }
        fi--;
        t = features[fi]; features[fi] = features[fj]; features[fj] = t;
        /* Évalue chaque position (criterion.update : à gauche si plus court, sinon par la droite). */
        var l0 = 0, l1 = 0, wl = 0, pos = start, pq = start;
        while (pq < end) {
          pq++;
          while (pq < end && fv[pq] <= Math.fround(fv[pq - 1] + FEATURE_THRESHOLD)) pq++;
          if (pq === end) continue;
          var nl = pq - start, nr = end - pq;
          if (nl < msl || nr < msl) continue;
          if ((pq - pos) <= (end - pq)) {
            for (var q = pos; q < pq; q++) { var k = samples[q]; if (y[k]) l1 += w[k]; else l0 += w[k]; wl += w[k]; }
          } else {
            l0 = tot[0]; l1 = tot[1]; wl = wnode;
            for (q = end - 1; q >= pq; q--) { k = samples[q]; if (y[k]) l1 -= w[k]; else l0 -= w[k]; wl -= w[k]; }
          }
          pos = pq;
          var wr = wnode - wl, r0 = tot[0] - l0, r1 = tot[1] - l1;
          var gl = 1.0 - (l0 * l0 + l1 * l1) / (wl * wl), gr = 1.0 - (r0 * r0 + r1 * r1) / (wr * wr);
          var prox = -wr * gr - wl * gl;
          if (prox > best.prox) {
            best = { pos: pq, variable: f, seuil: fv[pq - 1] / 2.0 + fv[pq] / 2.0, prox: prox };
          }
        }
      }
      if (best.pos < end) {
        /* partition_samples_final : <= seuil à gauche. */
        var colb = Xf[best.variable], a = start, e = end;
        while (a < e) {
          if (colb[samples[a]] <= best.seuil) a++;
          else { e--; var tmp = samples[a]; samples[a] = samples[e]; samples[e] = tmp; }
        }
        var sl = sommes(start, best.pos), sr = sommes(best.pos, end);
        best.impG = gini(sl[0], sl[1], sl[0] + sl[1]);
        best.impD = gini(sr[0], sr[1], sr[0] + sr[1]);
        best.totG = sl; best.totD = sr;
      }
      for (var c = 0; c < nKnown; c++) features[c] = constantes[c];
      for (c = 0; c < nFound; c++) constantes[nKnown + c] = features[nKnown + c];
      best.nConst = nTotal;
      return best;
    }

    var pile = [{ start: 0, end: samples.length, depth: 0, parent: -1, gauche: false, impurete: Infinity, nConst: 0 }];
    var first = true, profondeurMax = 0;
    while (pile.length) {
      var rec = pile.pop();
      var start = rec.start, end = rec.end, nNode = end - start;
      var tot = sommes(start, end), wn = tot[0] + tot[1];
      var feuille = rec.depth >= maxDepth || nNode < mss || nNode < 2 * msl;
      var imp = rec.impurete;
      if (first) { imp = gini(tot[0], tot[1], wn); first = false; }
      feuille = feuille || imp <= EPS;
      var sp = null;
      if (!feuille) { sp = split(start, end, imp, rec.nConst, tot); feuille = sp.pos >= end; }
      var id = nodes.length;
      var node = { gauche: -1, droite: -1, variable: -1, seuil: -2, valeur: [tot[0] / wn, tot[1] / wn], n: nNode, wn: wn, impurete: imp, profondeur: rec.depth };
      nodes.push(node);
      if (rec.parent >= 0) { if (rec.gauche) nodes[rec.parent].gauche = id; else nodes[rec.parent].droite = id; }
      if (!feuille) {
        node.variable = sp.variable; node.seuil = sp.seuil;
        var wl2 = sp.totG[0] + sp.totG[1], wr2 = sp.totD[0] + sp.totD[1];
        importances[sp.variable] += wn * imp - wl2 * sp.impG - wr2 * sp.impD;
        pile.push({ start: sp.pos, end: end, depth: rec.depth + 1, parent: id, gauche: false, impurete: sp.impD, nConst: sp.nConst });
        pile.push({ start: start, end: sp.pos, depth: rec.depth + 1, parent: id, gauche: true, impurete: sp.impG, nConst: sp.nConst });
      }
      if (rec.depth > profondeurMax) profondeurMax = rec.depth;
    }
    var totImp = 0;
    for (j = 0; j < d; j++) { importances[j] /= wTotal; totImp += importances[j]; }
    var impNorm = Array.from(importances).map(function (v) { return totImp > 0 ? v / totImp : 0; });
    function feuilleDe(r) {
      var k = 0;
      while (nodes[k].gauche >= 0) k = Math.fround(r[nodes[k].variable]) <= nodes[k].seuil ? nodes[k].gauche : nodes[k].droite;
      return k;
    }
    return {
      type: 'arbre', noeuds: nodes, profondeur: profondeurMax,
      feuilles: nodes.filter(function (q) { return q.gauche < 0; }).length,
      importances: impNorm,
      predireProba: function (Xn) { return Xn.map(function (r) { return nodes[feuilleDe(r)].valeur[1]; }); },
      predireProbas: function (Xn) { return Xn.map(function (r) { return nodes[feuilleDe(r)].valeur; }); },
      /* argmax de tree_.value : égalité → classe 0. */
      predireClasse: function (Xn) { return Xn.map(function (r) { var v = nodes[feuilleDe(r)].valeur; return v[1] > v[0] ? 1 : 0; }); },
      feuilleDe: feuilleDe
    };
  }

  /* ---- D4. Forêt aléatoire (RandomForestClassifier) -----------------------------------
   * Graines des arbres : RandomState(random_state).randint(2^31 - 1), une par arbre, dans
   * l'ordre ; bootstrap : RandomState(graine).randint(0, n, n) sans pondération, ou
   * choice(n, n, p = poids normalisés) quand class_weight donne des poids (scikit-learn ≥ 1.8) ;
   * chaque arbre reçoit le nombre de tirages comme poids ; max_features = "sqrt" par défaut ;
   * probabilité = moyenne des probabilités des arbres. */
  function entrainerForet(X, y, p) {
    p = p || {};
    var nArbres = p.n_estimators === undefined ? 100 : p.n_estimators, n = X.length, d = X[0].length;
    var rs = RandomState(p.random_state === undefined || p.random_state === null ? 0 : p.random_state);
    var cw = poidsClasses(y, p.class_weight === 'balanced_subsample' ? null : p.class_weight);
    var arbres = [], pre = preparerArbre(X);
    var bootstrap = p.bootstrap !== false;
    var pt = { max_depth: p.max_depth, min_samples_leaf: p.min_samples_leaf, min_samples_split: p.min_samples_split, max_features: p.max_features === undefined ? 'sqrt' : p.max_features };
    for (var t = 0; t < nArbres; t++) {
      var graine = rs.randint(0, 2147483647);
      var sw;
      if (bootstrap) {
        var r2 = RandomState(graine), idx;
        if (cw) { var tot = sum(cw); idx = r2.choiceP(n, n, cw.map(function (v) { return v / tot; })); }
        else idx = r2.randint(0, n, n);
        sw = bincount(idx, n);
        if (p.class_weight === 'balanced_subsample') {
          var yb = idx.map(function (k) { return y[k]; }), nb = yb.length, c1 = sum(yb);
          var wcls = [nb / (2 * (nb - c1)), nb / (2 * c1)];
          sw = sw.map(function (v, k) { return v * wcls[y[k]]; });
        }
      } else sw = cw || null;
      pt.random_state = graine;
      arbres.push(entrainerArbre(X, y, pt, sw, pre));
    }
    var imps = new Array(d).fill(0), nImp = 0;
    arbres.forEach(function (a) { if (a.noeuds.length > 1) { nImp++; a.importances.forEach(function (v, j) { imps[j] += v; }); } });
    var s = sum(imps);
    return {
      type: 'foret', arbres: arbres,
      noeudsDecision: arbres.reduce(function (s2, a) { return s2 + a.noeuds.length - a.feuilles; }, 0),
      importances: imps.map(function (v) { return s > 0 ? v / s : 0; }),
      predireProba: function (Xn) {
        var out = new Float64Array(Xn.length);
        arbres.forEach(function (a) { var pr = a.predireProba(Xn); for (var i = 0; i < pr.length; i++) out[i] += pr[i]; });
        return Array.from(out, function (v) { return v / arbres.length; });
      }
    };
  }

  /* ---- D5. k plus proches voisins (KNeighborsClassifier, poids uniformes) -------------- */
  function entrainerKnn(X, y, p) {
    var k = (p && (p.k || p.n_neighbors)) || 5;
    return {
      type: 'knn', k: k,
      predireProba: function (Xn) {
        return Xn.map(function (r) {
          var best = [];  /* [distance², rang] triés */
          for (var i = 0; i < X.length; i++) {
            var dd = 0, xi = X[i];
            for (var j = 0; j < r.length; j++) { var e = r[j] - xi[j]; dd += e * e; }
            if (best.length < k || dd < best[best.length - 1][0] || (dd === best[best.length - 1][0] && i < best[best.length - 1][1])) {
              var pos = best.length;
              while (pos > 0 && (best[pos - 1][0] > dd || (best[pos - 1][0] === dd && best[pos - 1][1] > i))) pos--;
              best.splice(pos, 0, [dd, i]);
              if (best.length > k) best.pop();
            }
          }
          var b = 0; best.forEach(function (q) { b += y[q[1]]; });
          return b / best.length;
        });
      }
    };
  }

  /* Fabrique commune : spec = {type: logistique|arbre|foret|knn, …hyperparamètres}. */
  var MODELES = { logistique: entrainerLogistique, arbre: function (X, y, p) { return entrainerArbre(X, y, p); }, foret: entrainerForet, knn: entrainerKnn };
  var ALIAS_MODELES = { logistic: 'logistique', regression_logistique: 'logistique', tree: 'arbre', forest: 'foret', random_forest: 'foret', kppv: 'knn' };
  function entrainer(spec, X, y) {
    var t = ALIAS_MODELES[spec.type] || spec.type;
    if (!MODELES[t]) throw erreur('modèle inconnu : ' + spec.type);
    if (!X.length) throw erreur('aucune session pour entraîner');
    var m = MODELES[t](X, y, spec);
    m.spec = spec;
    return m;
  }
  /* Prédiction de classe au seuil s : « bot » si P(bot) > s pour un seuil réglé, et au seuil
   * 0,5 la règle de predict de scikit-learn (argmax, égalité → humain ; logistique :
   * decision_function > 0). */
  /* Convention du seuil, partout dans le moteur : bot si la probabilité dépasse STRICTEMENT
   * le seuil. C'est celle de predict de scikit-learn (argmax des probabilités : à 0,5 pile,
   * un arbre répond la classe 0) et celle des épisodes. */
  function classer(q, seuil) { return q > seuil ? 1 : 0; }
  function predire(m, X, seuil) {
    if (seuil === undefined || seuil === null || seuil === 0.5) {
      if (m.type === 'logistique') return m.decision(X).map(function (z) { return z > 0 ? 1 : 0; });
      return m.predireProba(X).map(function (q) { return q > 0.5 ? 1 : 0; });
    }
    return m.predireProba(X).map(function (q) { return classer(q, seuil); });
  }

  /* ---- D6. k-means (Lloyd, comme sklearn/cluster/_kmeans.py) --------------------------
   * init : centres fournis (n_init = 1), sinon k-means++ à graine (tirages du moteur, pas
   * ceux de scikit-learn : voir ENGINE.md). Arrêt : étiquettes inchangées (convergence
   * stricte), ou déplacement total des centres² <= tol · moyenne des variances ; sans
   * convergence stricte, une dernière affectation aligne les étiquettes sur les centres. */
  function plusProche(x, centres) {
    var best = 0, bd = Infinity;
    for (var c = 0; c < centres.length; c++) {
      var dd = 0, cc = centres[c];
      for (var j = 0; j < x.length; j++) { var e = x[j] - cc[j]; dd += e * e; }
      if (dd < bd) { bd = dd; best = c; }
    }
    return [best, bd];
  }
  function kmeansPP(X, k, graine) {
    var rs = RandomState(graine || 0), n = X.length, centres = [X[rs.randint(0, n)].slice()];
    var d2 = X.map(function (x) { return plusProche(x, centres)[1]; });
    while (centres.length < k) {
      var tot = sum(d2), u = rs.random_sample() * tot, acc = 0, choix = n - 1;
      for (var i = 0; i < n; i++) { acc += d2[i]; if (acc >= u) { choix = i; break; } }
      centres.push(X[choix].slice());
      d2 = d2.map(function (v, q) { return Math.min(v, plusProche(X[q], [centres[centres.length - 1]])[1]); });
    }
    return centres;
  }
  function kmeans(X, p) {
    p = p || {};
    var n = X.length, d = X[0].length, k = p.k || p.n_clusters || (p.init && p.init.length) || 8;
    var maxIter = p.max_iter || 300, tolRel = p.tol === undefined ? 1e-4 : p.tol;
    var vars = 0;
    for (var j = 0; j < d; j++) { var col = X.map(function (r) { return r[j]; }), m = mean(col); vars += col.reduce(function (s, v) { return s + (v - m) * (v - m); }, 0) / n; }
    var tol = tolRel === 0 ? 0 : (vars / d) * tolRel;
    var centres = p.init ? p.init.map(function (c) { return c.slice(); }) : kmeansPP(X, k, p.graine !== undefined ? p.graine : p.random_state);
    var labels = new Array(n).fill(-1), etapes = [{ centres: clone(centres), labels: null }];
    var strict = false, it;
    for (it = 0; it < maxIter; it++) {
      var nouv = X.map(function (x) { return plusProche(x, centres)[0]; });
      var somme = [], cnt = new Array(k).fill(0);
      for (var c = 0; c < k; c++) somme.push(new Array(d).fill(0));
      nouv.forEach(function (l, i) { cnt[l]++; for (var q = 0; q < d; q++) somme[l][q] += X[i][q]; });
      var nc = somme.map(function (s, c2) {
        if (cnt[c2] === 0) {
          /* Groupe vide : relogé sur le point le plus éloigné de son centre (comme
           * _relocate_empty_clusters_dense, au premier point en cas d'égalité). */
          var far = 0, fd = -1;
          X.forEach(function (x, i) { var dd = plusProche(x, [centres[nouv[i]]])[1]; if (dd > fd) { fd = dd; far = i; } });
          return X[far].slice();
        }
        return s.map(function (v) { return v / cnt[c2]; });
      });
      var shift = 0;
      nc.forEach(function (cc, c2) { var dd = 0; for (var q = 0; q < d; q++) { var e = cc[q] - centres[c2][q]; dd += e * e; } shift += dd; });
      centres = nc;
      var memes = nouv.every(function (l, i) { return l === labels[i]; });
      labels = nouv;
      etapes.push({ centres: clone(centres), labels: labels.slice() });
      if (memes) { strict = true; break; }
      if (shift <= tol) break;
    }
    if (!strict) labels = X.map(function (x) { return plusProche(x, centres)[0]; });
    var inertie = 0;
    X.forEach(function (x, i) { inertie += plusProche(x, [centres[labels[i]]])[1]; });
    return { labels: labels, centres: centres, inertie: inertie, iterations: Math.min(it + 1, maxIter), etapes: etapes };
  }

  /* ---- D7. DBSCAN (sklearn/cluster/_dbscan_inner.pyx) ---------------------------------
   * Voisinage : distance euclidienne <= eps, le point compris ; cœur si au moins
   * min_samples voisins ; parcours dans l'ordre des rangs avec une pile. -1 = bruit. */
  function dbscan(X, p) {
    var eps = p.eps === undefined ? 0.5 : p.eps, ms = p.min_samples === undefined ? 5 : p.min_samples;
    var n = X.length, d = X[0].length, e2 = eps * eps;
    var voisins = new Array(n);
    /* Grille de cases de côté eps sur les deux premières dimensions pour aller vite. */
    var cle = function (x) { return Math.floor(x[0] / eps) + ',' + (d > 1 ? Math.floor(x[1] / eps) : 0); };
    var cases = {};
    X.forEach(function (x, i) { var c = cle(x); (cases[c] = cases[c] || []).push(i); });
    for (var i = 0; i < n; i++) {
      var x = X[i], cx = Math.floor(x[0] / eps), cy = d > 1 ? Math.floor(x[1] / eps) : 0, v = [];
      for (var a = -1; a <= 1; a++) for (var b = (d > 1 ? -1 : 0); b <= (d > 1 ? 1 : 0); b++) {
        var l = cases[(cx + a) + ',' + (cy + b)];
        if (!l) continue;
        for (var q = 0; q < l.length; q++) {
          var jj = l[q], xj = X[jj], dd = 0;
          for (var r = 0; r < d; r++) { var e = x[r] - xj[r]; dd += e * e; }
          if (dd <= e2) v.push(jj);
        }
      }
      v.sort(function (u, w) { return u - w; });
      voisins[i] = v;
    }
    var coeur = voisins.map(function (v) { return v.length >= ms; });
    var labels = new Array(n).fill(-1), num = 0, pile = [];
    for (i = 0; i < n; i++) {
      if (labels[i] !== -1 || !coeur[i]) continue;
      var k = i;
      while (true) {
        if (labels[k] === -1) {
          labels[k] = num;
          if (coeur[k]) voisins[k].forEach(function (vv) { if (labels[vv] === -1) pile.push(vv); });
        }
        if (!pile.length) break;
        k = pile.pop();
      }
      num++;
    }
    return { labels: labels, coeurs: coeur, nGroupes: num, bruit: labels.filter(function (l) { return l === -1; }).length };
  }

  ML.modeles = {
    entrainer: entrainer, predire: predire, classer: classer, logistique: entrainerLogistique, arbre: entrainerArbre,
    foret: entrainerForet, knn: entrainerKnn, regles: appliquerRegles, apprendSeuil: apprendSeuil,
    poidsClasses: poidsClasses, sigmoide: sigmoide
  };
  ML.clustering = { kmeans: kmeans, dbscan: dbscan, kmeansPP: kmeansPP };

  /* =====================================================================================
   * E. Découpages et évaluation
   * ===================================================================================== */

  /* _approximate_mode de scikit-learn (répartition entière la plus proche des proportions). */
  function approximateMode(counts, nDraws, rs) {
    var tot = sum(counts), cont = counts.map(function (c) { return c / tot * nDraws; });
    var fl = cont.map(Math.floor), need = Math.round(nDraws - sum(fl));
    if (need > 0) {
      var rem = cont.map(function (c, i) { return c - fl[i]; });
      var vals = uniqueTrie(rem).reverse();
      for (var v = 0; v < vals.length; v++) {
        var inds = []; rem.forEach(function (r, i) { if (r === vals[v]) inds.push(i); });
        var add = Math.min(inds.length, need);
        var perm = rs.permutation(inds.length).slice(0, add).map(function (q) { return inds[q]; });
        perm.forEach(function (q) { fl[q] += 1; });
        need -= add;
        if (need === 0) break;
      }
    }
    return fl;
  }
  /* train_test_split(test_size | train_size, stratify, random_state) : mêmes indices que
   * scikit-learn (ShuffleSplit ou StratifiedShuffleSplit, RandomState(graine)). */
  function trainTest(n, y, opt) {
    opt = opt || {};
    var nTest, nTrain;
    if (opt.taille_entrainement !== undefined) {
      nTrain = opt.taille_entrainement < 1 ? Math.floor(opt.taille_entrainement * n) : opt.taille_entrainement;
      nTest = n - nTrain;
    } else {
      var pt = opt.part_test === undefined ? 0.25 : opt.part_test;
      nTest = pt < 1 ? Math.ceil(pt * n) : pt; nTrain = n - nTest;
    }
    var rs = RandomState(opt.graine === undefined ? 0 : opt.graine);
    if (!y) {
      var perm = rs.permutation(n);
      return { entrainement: perm.slice(nTest, nTest + nTrain), test: perm.slice(0, nTest) };
    }
    var classes = uniqueTrie(y), inv = y.map(function (v) { return classes.indexOf(v); });
    var counts = bincount(inv, classes.length);
    var ordre = argsortStable(inv), parClasse = [], pos = 0;
    counts.forEach(function (c) { parClasse.push(ordre.slice(pos, pos + c)); pos += c; });
    var ni = approximateMode(counts, nTrain, rs);
    var rest = counts.map(function (c, i) { return c - ni[i]; });
    var ti = approximateMode(rest, nTest, rs);
    var train = [], test = [];
    for (var i = 0; i < classes.length; i++) {
      var p = rs.permutation(counts[i]), idx = p.map(function (q) { return parClasse[i][q]; });
      train = train.concat(idx.slice(0, ni[i]));
      test = test.concat(idx.slice(ni[i], ni[i] + ti[i]));
    }
    return { entrainement: rs.permutation(train), test: rs.permutation(test) };
  }
  /* StratifiedKFold(k, shuffle, random_state)._make_test_folds : numéro de pli de chaque rang. */
  function plisStratifies(y, k, opt) {
    opt = opt || {};
    var n = y.length;
    var rs = opt.melange ? RandomState(opt.graine === undefined ? 0 : opt.graine) : null;
    /* Classes numérotées dans l'ordre de première apparition. */
    var vus = [], enc = y.map(function (v) { var i = vus.indexOf(v); if (i < 0) { vus.push(v); i = vus.length - 1; } return i; });
    var nc = vus.length;
    /* Recode selon l'ordre trié des classes, puis selon l'ordre d'apparition (y_encoded). */
    var tri = vus.slice().sort(function (a, b) { return a < b ? -1 : a > b ? 1 : 0; });
    var premier = tri.map(function (c) { return y.indexOf(c); });
    var rangApp = premier.map(function (pidx) { return premier.filter(function (q) { return q < pidx; }).length; });
    var yenc = y.map(function (v) { return rangApp[tri.indexOf(v)]; });
    void enc;
    var yOrder = yenc.slice().sort(function (a, b) { return a - b; });
    var alloc = [];
    for (var i = 0; i < k; i++) {
      var c = new Array(nc).fill(0);
      for (var j = i; j < n; j += k) c[yOrder[j]]++;
      alloc.push(c);
    }
    var plis = new Array(n);
    for (var cl = 0; cl < nc; cl++) {
      var f = [];
      for (i = 0; i < k; i++) for (var r = 0; r < alloc[i][cl]; r++) f.push(i);
      if (rs) rs.shuffle(f);
      var q = 0;
      for (j = 0; j < n; j++) if (yenc[j] === cl) plis[j] = f[q++];
    }
    return plis;
  }
  function plisKFold(n, k, opt) {
    opt = opt || {};
    var idx = range(n);
    if (opt.melange) RandomState(opt.graine === undefined ? 0 : opt.graine).shuffle(idx);
    var plis = new Array(n), pos = 0;
    for (var f = 0; f < k; f++) {
      var taille = Math.floor(n / k) + (f < n % k ? 1 : 0);
      for (var q = 0; q < taille; q++) plis[idx[pos++]] = f;
    }
    return plis;
  }
  /* Liste des couples {entrainement, validation} (rangs croissants) depuis un numéro de pli. */
  function couplesDePlis(plis, k) {
    var out = [];
    for (var f = 0; f < k; f++) {
      var tr = [], va = [];
      plis.forEach(function (p, i) { if (p === f) va.push(i); else tr.push(i); });
      out.push({ entrainement: tr, validation: va });
    }
    return out;
  }
  /* Découpage temporel : les sessions les plus anciennes en entraînement (dates ISO). */
  function decoupeTemporelle(dates, partTest) {
    var ordre = argsortStable(dates), n = dates.length, nTest = Math.ceil((partTest === undefined ? 0.3 : partTest) * n);
    return { entrainement: ordre.slice(0, n - nTest), test: ordre.slice(n - nTest) };
  }
  /* Découpage par groupe : des groupes entiers d'un côté ou de l'autre (GroupShuffleSplit). */
  function decoupeGroupes(groupes, partTest, graine) {
    var g = uniqueTrie(groupes), rs = RandomState(graine || 0), perm = rs.permutation(g.length);
    var nTest = Math.ceil((partTest === undefined ? 0.3 : partTest) * g.length);
    var testG = {};
    perm.slice(0, nTest).forEach(function (q) { testG[g[q]] = true; });
    var tr = [], te = [];
    groupes.forEach(function (v, i) { (testG[v] ? te : tr).push(i); });
    return { entrainement: tr, test: te };
  }

  ML.decoupe = {
    trainTest: trainTest, plisStratifies: plisStratifies, plisKFold: plisKFold, couples: couplesDePlis,
    temporel: decoupeTemporelle, groupes: decoupeGroupes, approximateMode: approximateMode
  };

  /* =====================================================================================
   * F. Métriques (bot = classe positive 1 ; convention scikit-learn : lignes = vérité)
   * ===================================================================================== */

  function confusion(y, p) {
    var vn = 0, fp = 0, fn = 0, vp = 0;
    for (var i = 0; i < y.length; i++) {
      if (y[i]) { if (p[i]) vp++; else fn++; } else { if (p[i]) fp++; else vn++; }
    }
    return { vn: vn, fp: fp, fn: fn, vp: vp, matrice: [[vn, fp], [fn, vp]] };
  }
  /* zero_division : valeur rendue quand le dénominateur est nul (scikit-learn : « warn » rend
   * 0 avec un avertissement UndefinedMetricWarning ; ici null signale « indéfinie »). */
  function scores(y, p, zeroDivision) {
    var c = confusion(y, p), n = y.length, zd = zeroDivision === undefined ? 0 : zeroDivision;
    var prec = c.vp + c.fp ? c.vp / (c.vp + c.fp) : zd;
    var rap = c.vp + c.fn ? c.vp / (c.vp + c.fn) : zd;
    var f1d = 2 * c.vp + c.fp + c.fn;
    var f1 = f1d ? 2 * c.vp / f1d : zd;
    return {
      accuracy: n ? (c.vp + c.vn) / n : NaN, precision: prec, rappel: rap, f1: f1,
      vp: c.vp, fp: c.fp, fn: c.fn, vn: c.vn, matrice: c.matrice,
      bots_attrapes: c.vp, bots: c.vp + c.fn, humains_bloques: c.fp, humains: c.fp + c.vn,
      part_attrapes: c.vp + c.fn ? c.vp / (c.vp + c.fn) : 0, part_bloques: c.fp + c.vn ? c.fp / (c.fp + c.vn) : 0,
      erreurs: c.fp + c.fn
    };
  }
  var NOMS_METRIQUES = { accuracy: 'accuracy', exactitude: 'accuracy', precision: 'precision', rappel: 'rappel', recall: 'rappel', f1: 'f1' };
  function metrique(nom, y, p) {
    var k = NOMS_METRIQUES[nom];
    if (!k) throw erreur('métrique inconnue : ' + nom);
    return scores(y, p)[k];
  }
  /* roc_curve (drop_intermediate=True) et roc_auc_score (trapèzes). */
  function seuilsDistincts(y, s, w) {
    var idx = range(s.length).sort(function (a, b) { return s[b] - s[a] || a - b; });
    var tps = [], fps = [], th = [], tp = 0, fp = 0;
    for (var q = 0; q < idx.length; q++) {
      var i = idx[q], wi = w ? w[i] : 1;
      if (y[i]) tp += wi; else fp += wi;
      if (q === idx.length - 1 || s[idx[q + 1]] !== s[i]) { tps.push(tp); fps.push(fp); th.push(s[i]); }
    }
    return { tps: tps, fps: fps, seuils: th };
  }
  function roc(y, s) {
    var c = seuilsDistincts(y, s), fps = c.fps, tps = c.tps, th = c.seuils;
    /* drop_intermediate : garde les points où la pente change. */
    if (fps.length > 2) {
      var keep = [0];
      for (var i = 1; i < fps.length - 1; i++) {
        var d2f = (fps[i + 1] - fps[i]) - (fps[i] - fps[i - 1]), d2t = (tps[i + 1] - tps[i]) - (tps[i] - tps[i - 1]);
        if (d2f !== 0 || d2t !== 0) keep.push(i);
      }
      keep.push(fps.length - 1);
      fps = keep.map(function (k) { return fps[k]; }); tps = keep.map(function (k) { return tps[k]; }); th = keep.map(function (k) { return th[k]; });
    }
    fps = [0].concat(fps); tps = [0].concat(tps); th = [Infinity].concat(th);
    var P = tps[tps.length - 1], N = fps[fps.length - 1];
    return { fpr: fps.map(function (v) { return N ? v / N : NaN; }), tpr: tps.map(function (v) { return P ? v / P : NaN; }), seuils: th };
  }
  function trapezes(x, yv) {
    var a = 0;
    for (var i = 1; i < x.length; i++) a += (x[i] - x[i - 1]) * (yv[i] + yv[i - 1]) / 2;
    return a;
  }
  function aucRoc(y, s) {
    var c = seuilsDistincts(y, s), P = c.tps[c.tps.length - 1], N = c.fps[c.fps.length - 1];
    return trapezes([0].concat(c.fps.map(function (v) { return v / N; })), [0].concat(c.tps.map(function (v) { return v / P; })));
  }
  /* precision_recall_curve (rappel décroissant, dernier point (1, 0)) et average_precision_score. */
  function courbePR(y, s) {
    var c = seuilsDistincts(y, s), P = c.tps[c.tps.length - 1];
    var prec = c.tps.map(function (tp, i) { var d = tp + c.fps[i]; return d ? tp / d : 0; });
    var rap = c.tps.map(function (tp) { return P ? tp / P : NaN; });
    /* Arrête au premier seuil qui atteint le rappel total, puis inverse. */
    var last = rap.length - 1;
    for (var i = 0; i < rap.length; i++) if (c.tps[i] === P) { last = i; break; }
    prec = prec.slice(0, last + 1).reverse().concat([1]);
    rap = rap.slice(0, last + 1).reverse().concat([0]);
    return { precision: prec, rappel: rap, seuils: c.seuils.slice(0, last + 1).reverse() };
  }
  function precisionMoyenne(y, s) {
    var c = courbePR(y, s), ap = 0;
    for (var i = 0; i < c.rappel.length - 1; i++) ap += (c.rappel[i] - c.rappel[i + 1]) * c.precision[i];
    return -(-ap);
  }
  /* Matrice et métriques à chaque seuil de probabilité (scène matrice-seuil). */
  function balayageSeuil(y, proba, seuils) {
    return seuils.map(function (s) { var r = scores(y, proba.map(function (q) { return classer(q, s); })); r.seuil = s; return r; });
  }

  ML.metriques = {
    confusion: confusion, scores: scores, metrique: metrique, roc: roc, aucRoc: aucRoc, courbePR: courbePR,
    precisionMoyenne: precisionMoyenne, balayageSeuil: balayageSeuil,
    naif: function (y) { return scores(y, y.map(function () { return 0; })); }
  };

  /* ---- Validation croisée, courbes, importances ------------------------------------- */
  /* Entraîne et juge sur chaque couple ; prep : étapes de préparation ajustées dans le pli
   * (fit: 'pli', défaut) ou sur toutes les lignes avant le découpage (fit: 'tout'). */
  function validationCroisee(spec, X, y, couples, opt) {
    opt = opt || {};
    var noms = opt.metriques || ['f1'];
    var prepTout = opt.fit === 'tout' ? ajusterPreparation(opt.preparation, X) : null;
    var plis = couples.map(function (c) {
      var Xtr = c.entrainement.map(function (i) { return X[i]; }), ytr = c.entrainement.map(function (i) { return y[i]; });
      var Xva = c.validation.map(function (i) { return X[i]; }), yva = c.validation.map(function (i) { return y[i]; });
      if (prepTout) { Xtr = appliquerPreparation(prepTout.params, Xtr); Xva = appliquerPreparation(prepTout.params, Xva); }
      else if (opt.preparation && opt.preparation.length) {
        var pp = ajusterPreparation(opt.preparation, Xtr); Xtr = pp.X; Xva = appliquerPreparation(pp.params, Xva);
      }
      var m = entrainer(spec, Xtr, ytr);
      var pva = predire(m, Xva, opt.seuil), out = { validation: scores(yva, pva) };
      if (opt.probas) { out.probas = m.predireProba(Xva); out.y = yva; }
      if (opt.entrainement !== false) out.entrainement = scores(ytr, predire(m, Xtr, opt.seuil));
      return out;
    });
    var res = { plis: plis };
    noms.forEach(function (nm) {
      var k = NOMS_METRIQUES[nm];
      var v = plis.map(function (p) { return p.validation[k]; });
      res[nm] = { validation: mean(v), ecart_type: std(v), plis: v };
      if (opt.entrainement !== false) res[nm].entrainement = mean(plis.map(function (p) { return p.entrainement[k]; }));
    });
    return res;
  }
  function courbeValidation(spec, X, y, couples, param, valeurs, opt) {
    return valeurs.map(function (v) {
      var s = clone(spec); s[param] = v;
      var r = validationCroisee(s, X, y, couples, Object.assign({}, opt, { metriques: [opt && opt.metrique || 'f1'] }));
      var k = opt && opt.metrique || 'f1';
      return { valeur: v, entrainement: r[k].entrainement, validation: r[k].validation, ecart_type: r[k].ecart_type };
    });
  }
  /* learning_curve : pour chaque taille, les premières sessions de chaque pli d'entraînement. */
  function courbeApprentissage(spec, X, y, couples, tailles, opt) {
    var k = opt && opt.metrique || 'f1';
    return tailles.map(function (t) {
      var cs = couples.map(function (c) { return { entrainement: c.entrainement.slice(0, t), validation: c.validation }; });
      var r = validationCroisee(spec, X, y, cs, Object.assign({}, opt, { metriques: [k] }));
      return { taille: t, entrainement: r[k].entrainement, validation: r[k].validation };
    });
  }
  /* permutation_importance : baisse moyenne du score quand une colonne est mélangée
   * (graine du moteur ; les mélanges ne sont pas ceux de scikit-learn). */
  function importancePermutation(m, X, y, opt) {
    opt = opt || {};
    var rs = RandomState(opt.graine || 0), rep = opt.repetitions || 5, nom = opt.metrique || 'f1';
    var base = metrique(nom, y, predire(m, X, opt.seuil)), d = X[0].length, out = [];
    for (var j = 0; j < d; j++) {
      var baisses = [];
      for (var r = 0; r < rep; r++) {
        var perm = rs.permutation(X.length);
        var Xp = X.map(function (row, i) { var c = row.slice(); c[j] = X[perm[i]][j]; return c; });
        baisses.push(base - metrique(nom, y, predire(m, Xp, opt.seuil)));
      }
      out.push({ moyenne: mean(baisses), ecart_type: std(baisses) });
    }
    return out;
  }

  ML.evaluation = {
    validationCroisee: validationCroisee, courbeValidation: courbeValidation,
    courbeApprentissage: courbeApprentissage, importancePermutation: importancePermutation
  };

  /* =====================================================================================
   * G. Dérive (PSI, Kolmogorov-Smirnov) et projection 3D
   * ===================================================================================== */

  /* PSI, convention du scénario 06 du labo (mlops-donnees.md §4.7) : n tranches de même
   * effectif dans la référence (numpy.quantile linéaire), bornes extrêmes à l'infini, tranches
   * [b_i, b_i+1[ comme numpy.histogram, parts bornées à 0,0001 par le bas,
   * PSI = Σ (a − r) · ln(a / r). */
  function psiDetail(ref, act, n) {
    n = n || 10;
    var s = Float64Array.from(ref).sort();
    var bornes = [];
    for (var i = 0; i <= n; i++) bornes.push(quantileTrie(s, i / n));
    bornes[0] = -Infinity; bornes[n] = Infinity;
    /* numpy.linspace(0, 1, n + 1) : i * (1 / n) n'est pas toujours i / n ; on reprend
     * linspace (start + i * step, dernier point exact). */
    var step = 1 / n;
    for (i = 1; i < n; i++) bornes[i] = quantileTrie(s, i * step);
    function parts(v) {
      var c = new Array(n).fill(0);
      for (var q = 0; q < v.length; q++) {
        var x = v[q], lo = 0, hi = n;   /* dernier bord <= x */
        while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (bornes[mid] <= x) lo = mid; else hi = mid - 1; }
        c[Math.min(lo, n - 1)]++;
      }
      return c.map(function (k) { return k / v.length; });
    }
    var r = parts(ref), a = parts(act), psi = 0;
    var rc = r.map(function (x) { return Math.max(x, 1e-4); }), ac = a.map(function (x) { return Math.max(x, 1e-4); });
    for (i = 0; i < n; i++) psi += (ac[i] - rc[i]) * Math.log(ac[i] / rc[i]);
    return { psi: psi, bornes: bornes, reference: r, courant: a };
  }
  function psi(ref, act, n) { return psiDetail(ref, act, n).psi; }
  /* PSI à partir de parts déjà calculées (exercice calcul « psi »), même borne 0,0001. */
  function psiParts(r, a) {
    var s = 0;
    for (var i = 0; i < r.length; i++) { var rr = Math.max(r[i], 1e-4), aa = Math.max(a[i], 1e-4); s += (aa - rr) * Math.log(aa / rr); }
    return s;
  }
  /* KS à deux échantillons, bilatéral (scipy.stats.ks_2samp, method="auto" : exact si
   * max(n1, n2) <= 10 000). */
  function gcd(a, b) { while (b) { var t = a % b; a = b; b = t; } return a; }
  function probHorsCarre(n, h) {
    var P = 0.0, k = Math.floor(n / h);
    while (k >= 0) {
      var p1 = 1.0;
      for (var j = 0; j < h; j++) p1 = (n - k * h - j) * p1 / (n + k * h + j + 1);
      P = p1 * (1.0 - P);
      k -= 1;
    }
    return 2 * P;
  }
  function probExterieure(m, n, g, h) {
    if (m < n) { var t = m; m = n; n = t; }
    var mg = m / g, ng = n / g;
    var minj = 0, maxj = Math.min(Math.ceil(h / mg), n + 1), curlen = maxj - minj;
    var lenA = Math.min(2 * maxj + 2, n + 1);
    /* Colonne initiale : 0 dans la fenêtre, 1 au-dehors ; A suit la part des chemins déjà
     * sortis de la bande |x/m - y/n| < h/lcm (scipy, _stats_pythran.py). */
    var A = new Float64Array(lenA).fill(1);
    for (var z = minj; z < maxj; z++) A[z] = 0;
    for (var i = 1; i <= m; i++) {
      var lastminj = minj, lastlen = curlen;
      minj = Math.max(Math.floor((ng * i - h) / mg) + 1, 0);
      minj = Math.min(minj, n);
      maxj = Math.min(Math.ceil((ng * i + h) / mg), n + 1);
      if (maxj <= minj) return 1.0;
      var val = minj === 0 ? 0.0 : 1.0;
      for (var jj = 0; jj < maxj - minj; jj++) {
        var j = jj + minj;
        val = (A[jj + minj - lastminj] * i + val * j) / (i + j);
        A[jj] = val;
      }
      curlen = maxj - minj;
      if (lastlen > curlen) for (var q = maxj - minj; q < maxj - minj + (lastlen - curlen); q++) A[q] = 1;
    }
    return A[maxj - minj - 1];
  }
  function ks(a, b) {
    var x = Float64Array.from(a).sort(), z = Float64Array.from(b).sort(), n1 = x.length, n2 = z.length;
    var i = 0, j = 0, dmax = 0, dmin = 0;
    while (i < n1 || j < n2) {
      var v = Math.min(i < n1 ? x[i] : Infinity, j < n2 ? z[j] : Infinity);
      while (i < n1 && x[i] <= v) i++;
      while (j < n2 && z[j] <= v) j++;
      var diff = i / n1 - j / n2;
      if (diff > dmax) dmax = diff;
      if (-diff > dmin) dmin = -diff;
    }
    var d = Math.max(dmax, dmin), methode = Math.max(n1, n2) <= 10000 ? 'exact' : 'asymp', p;
    var g = gcd(n1, n2), lcm = (n1 / g) * n2, h = Math.round(d * lcm);
    if (methode === 'exact') {
      d = h / lcm;   /* scipy rend la statistique ramenée sur la grille 1/ppcm */
      if (h === 0) p = 1.0;
      else p = n1 === n2 ? probHorsCarre(n1, h) : probExterieure(n1, n2, g, h);
      if (!(p >= 0 && p <= 1) || !isFinite(p)) methode = 'asymp';
    }
    if (methode === 'asymp') {
      /* Formule asymptotique de Kolmogorov (scipy utilise kstwo.sf(d, round(en))) : écart documenté. */
      var en = n1 * n2 / (n1 + n2), lam = (Math.sqrt(en) + 0.12 + 0.11 / Math.sqrt(en)) * d, s = 0;
      for (var k = 1; k < 100; k++) s += 2 * Math.pow(-1, k - 1) * Math.exp(-2 * k * k * lam * lam);
      p = s;
    }
    return { statistique: d, p: Math.min(1, Math.max(0, p)), methode: methode };
  }
  /* Projection 3D : rotation (azimut autour de l'axe vertical, puis élévation) et perspective. */
  function projeter(points, vue) {
    vue = vue || {};
    var az = (vue.azimut === undefined ? 30 : vue.azimut) * Math.PI / 180, el = (vue.elevation === undefined ? 20 : vue.elevation) * Math.PI / 180;
    var dist = vue.distance || 4, ca = Math.cos(az), sa = Math.sin(az), ce = Math.cos(el), se = Math.sin(el);
    return points.map(function (p) {
      var x = p[0], y = p[1], z = p[2];
      var x1 = ca * x - sa * y, y1 = sa * x + ca * y;           /* azimut */
      var y2 = ce * y1 - se * z, z2 = se * y1 + ce * z;         /* élévation */
      var f = dist / (dist + y2);
      return { x: x1 * f, y: z2 * f, profondeur: y2 };
    });
  }

  ML.derive = { psi: psi, psiDetail: psiDetail, psiParts: psiParts, ks: ks };
  ML.vue3d = { projeter: projeter };

  /* =====================================================================================
   * H. Pipeline : exécuter une configuration complète (exercices, oracle)
   * ===================================================================================== */

  /* Sélection des lignes d'une configuration : { jeu, semaines, jours, filtre, echantillon }. */
  function selection(t, d) {
    d = d || {};
    var f = Object.assign({}, d.filtre || {});
    if (d.semaines) f.semaines = d.semaines;
    if (d.jours) f.jours = d.jours;
    var rangs = filtrer(t, f);
    return echantillon(t, rangs, d.echantillon);
  }
  function semaineFiltre(t, rangs, test) {
    var r2 = filtrer(t, test.semaine !== undefined ? { semaines: [].concat(test.semaine) } : { jours: test.jours });
    var dedans = {};
    r2.forEach(function (r) { dedans[r] = true; });
    return dedans;
  }
  /* Découpe apprentissage / test d'une configuration. test : {part, graine, stratifie} |
   * {semaine} | {jours} | null. Rend des rangs de la table. */
  function decouper(t, rangs, test) {
    if (!test) return { entrainement: rangs.slice(), test: [] };
    if (test.semaine !== undefined || test.jours) {
      var dedans = semaineFiltre(t, rangs, test);
      var tr = rangs.filter(function (r) { return !dedans[r]; });
      var te = test.semaine !== undefined ? filtrer(t, { semaines: [].concat(test.semaine) }) : rangs.filter(function (r) { return dedans[r]; });
      return { entrainement: tr, test: te };
    }
    var y = rangs.map(function (r) { return t.lignes[r][t.index.est_bot]; });
    var s = trainTest(rangs.length, test.stratifie === false ? null : y, { part_test: test.part === undefined ? 0.3 : test.part, graine: test.graine === undefined ? 42 : test.graine });
    return { entrainement: s.entrainement.map(function (i) { return rangs[i]; }), test: s.test.map(function (i) { return rangs[i]; }) };
  }
  function couplesValidation(y, v) {
    var k = v.k || 5, plis;
    if (v.decoupage === 'hasard' || v.stratifie === false) plis = plisKFold(y.length, k, { melange: v.melange !== false, graine: v.graine === undefined ? 0 : v.graine });
    else plis = plisStratifies(y, k, { melange: v.melange !== false, graine: v.graine === undefined ? 0 : v.graine });
    return { plis: plis, couples: couplesDePlis(plis, k) };
  }
  function resumeModele(m, noms) {
    var r = { type: m.type };
    if (m.type === 'logistique') { r.intercept = m.intercept; r.coefficients = m.coefficients; r.iterations = m.iterations; }
    if (m.type === 'arbre') { r.profondeur = m.profondeur; r.feuilles = m.feuilles; r.importances = m.importances; }
    if (m.type === 'foret') { r.noeuds = m.noeudsDecision; r.importances = m.importances; }
    r.colonnes = noms;
    return r;
  }
  /* Exécute une configuration supervisée et rend tous les chiffres (voir ENGINE.md §8). */
  function executer(config, jeux) {
    var c = config || {};
    var d = c.donnees || {};
    var t = jeu(d.jeu || 'botgen', jeux);
    var rangs = selection(t, d);
    var dec = decouper(t, rangs, c.test);
    var yAll = valeursColonne(t, 'est_bot');
    var ytr = dec.entrainement.map(function (r) { return yAll[r]; }), yte = dec.test.map(function (r) { return yAll[r]; });
    var res = { n: { entrainement: dec.entrainement.length, test: dec.test.length, bots_entrainement: sum(ytr), bots_test: sum(yte) }, rangs: dec };
    var mspec = c.modele || { type: 'arbre' };
    var noms = c.metriques || ['f1', 'accuracy', 'precision', 'rappel'];
    if (mspec.type === 'regles') {
      res.entrainement = scores(ytr, appliquerRegles(t, dec.entrainement, mspec.regles || [], mspec.connecteur));
      if (dec.test.length) res.test = scores(yte, appliquerRegles(t, dec.test, mspec.regles || [], mspec.connecteur));
      res.autres = {};
      (c.evaluer_sur || []).forEach(function (e) {
        var rr = selection(t, e), ye = rr.map(function (r) { return yAll[r]; });
        res.autres[e.nom] = scores(ye, appliquerRegles(t, rr, mspec.regles || [], mspec.connecteur));
      });
      return res;
    }
    var Btr = construire(t, dec.entrainement, c.colonnes || MESURES, c.transformations);
    res.noms = Btr.noms;
    var fitMode = c.fit_preparation || 'pli';
    var prepTout = null;
    if (c.preparation && c.preparation.length && fitMode === 'tout') {
      var Ball = construire(t, dec.entrainement.concat(dec.test), c.colonnes || MESURES, c.transformations, Btr.encodeurs);
      prepTout = ajusterPreparation(c.preparation, Ball.X).params;
    }
    var prepTrain = c.preparation && c.preparation.length ? (prepTout || ajusterPreparation(c.preparation, Btr.X).params) : null;
    if (c.validation) {
      var cv = couplesValidation(ytr, c.validation);
      res.plis = cv.plis;
      var fitCv = fitMode === 'pli' ? 'pli' : 'tout';
      var Xcv = Btr.X;
      if (prepTrain && fitCv === 'tout') Xcv = appliquerPreparation(prepTrain, Btr.X);
      res.vc = validationCroisee(mspec, Xcv, ytr, cv.couples, {
        metriques: noms, preparation: fitCv === 'pli' ? c.preparation : null, seuil: c.seuil, probas: true
      });
      res.bots_par_pli = cv.couples.map(function (cp) { return sum(cp.validation.map(function (i) { return ytr[i]; })); });
    }
    var Xtr = prepTrain ? appliquerPreparation(prepTrain, Btr.X) : Btr.X;
    var m = entrainer(mspec, Xtr, ytr);
    res.modele = resumeModele(m, Btr.noms);
    res.entrainement = scores(ytr, predire(m, Xtr, c.seuil));
    function juger(rr) {
      var B = construire(t, rr, c.colonnes || MESURES, c.transformations, Btr.encodeurs);
      var X = prepTrain ? appliquerPreparation(prepTrain, B.X) : B.X;
      var yy = rr.map(function (r) { return yAll[r]; });
      var pr = m.predireProba(X), pred = predire(m, X, c.seuil);
      var s = scores(yy, pred);
      s.proba = pr; s.predictions = pred;
      return s;
    }
    if (dec.test.length) {
      var st = juger(dec.test);
      res.proba_test = st.proba; res.predictions_test = st.predictions;
      delete st.proba; delete st.predictions;
      res.test = st;
    }
    res.autres = {};
    (c.evaluer_sur || []).forEach(function (e) {
      var s2 = juger(selection(t, e));
      if (!e.garder_predictions) { delete s2.proba; delete s2.predictions; }
      res.autres[e.nom] = s2;
    });
    res._modele = m; res._prep = prepTrain; res._encodeurs = Btr.encodeurs;
    return res;
  }

  ML.pipeline = { executer: executer, selection: selection, decouper: decouper };

  /* =====================================================================================
   * I. Scènes : ce que scene.js dessine (contrat de CONTRIBUTING.md, « Une scène »)
   * ===================================================================================== */

  var SCENE_ALIAS = { nuage: 'nuage-2d', frontiere: 'frontiere-2d', clusters: 'clusters-2d', courbes: 'courbe', confusion: 'matrice-seuil', nuage3d: 'vue-3d', regle: 'histogramme' };
  var PREMIERE = function (v) { return Array.isArray(v) ? v[0] : v; };
  /* État de départ d'une scène : première valeur de chaque bascule, valeur de chaque curseur. */
  function etatInitial(spec) {
    var e = { curseurs: {} };
    if (spec.semaine !== undefined) e.semaine = PREMIERE(spec.semaine);
    if (spec.couleur !== undefined) e.couleur = PREMIERE(spec.couleur);
    if (spec.normalisation !== undefined) e.normalisation = PREMIERE(spec.normalisation);
    if (spec.filtres) e.filtre = 0;
    (spec.curseurs || []).forEach(function (c) { e.curseurs[c.param] = c.valeur; });
    e.revele = false; e.surligne = !(spec.surligne && spec.surligne.bouton); e.extreme = false;
    e.etape = null; e.azimut = 30; e.elevation = 20;
    return e;
  }
  function jeuxScene(spec, jeux) {
    var noms = [].concat(spec.donnees || []);
    var ts = noms.map(function (n) { return jeu(n, jeux); });
    if (ts.length <= 1) return ts[0];
    /* Union des colonnes communes, dans l'ordre du premier jeu. */
    var cols = ts[0].colonnes.filter(function (c) { return ts.every(function (t) { return t.index[c] !== undefined; }); });
    var out = { colonnes: cols, index: {}, lignes: [] };
    cols.forEach(function (c, i) { out.index[c] = i; });
    ts.forEach(function (t) { var ix = cols.map(function (c) { return t.index[c]; }); t.lignes.forEach(function (l) { out.lignes.push(ix.map(function (i) { return l[i]; })); }); });
    return out;
  }
  function filtreEtat(spec, etat) {
    var f = Object.assign({}, spec.filtre || {});
    if (spec.filtres && spec.filtres.length) {
      var k = etat.filtre === undefined ? 0 : etat.filtre;
      var choix = typeof k === 'number' ? spec.filtres[k] : null;
      Object.assign(f, choix ? choix.filtre || {} : (isObj(k) ? k : {}));
    }
    return f;
  }
  function lignesScene(t, spec, etat, sansSemaine) {
    var f = filtreEtat(spec, etat);
    if (!sansSemaine && etat.semaine !== undefined && etat.semaine !== null && t.index.semaine !== undefined) f.semaine = etat.semaine;
    return filtrer(t, f);
  }
  function groupesDe(t, rangs, couleur) {
    if (!couleur || couleur === 'aucune') return { cles: rangs.map(function () { return 0; }), groupes: [{ cle: 'toutes', n: rangs.length }] };
    var v = valeursColonne(t, couleur), vus = [], cles = rangs.map(function (r) {
      var x = v[r], i = vus.indexOf(x); if (i < 0) { vus.push(x); i = vus.length - 1; } return i;
    });
    /* Ordre stable : humains puis bots pour est_bot ; profils dans l'ordre du schéma. */
    var ordre = couleur === 'profil' ? ['bureau', 'gros_cliqueur', 'tactile', 'bot_rapide', 'bot_lent', 'bot_furtif'] : null;
    var tri = vus.slice().sort(function (a, b) {
      if (ordre) return (ordre.indexOf(a) + 100 * (ordre.indexOf(a) < 0)) - (ordre.indexOf(b) + 100 * (ordre.indexOf(b) < 0));
      return a < b ? -1 : a > b ? 1 : 0;
    });
    var remap = vus.map(function (x) { return tri.indexOf(x); });
    cles = cles.map(function (i) { return remap[i]; });
    var n = new Array(tri.length).fill(0); cles.forEach(function (k) { n[k]++; });
    return { cles: cles, groupes: tri.map(function (x, i) { return { cle: x, n: n[i] }; }) };
  }
  function bornes(v, log) {
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < v.length; i++) { var x = v[i]; if (log && x <= 0) continue; if (x < lo) lo = x; if (x > hi) hi = x; }
    if (lo === Infinity) { lo = 0; hi = 1; }
    if (lo === hi) { hi = lo + 1; }
    return [lo, hi];
  }
  function normaliserColonnes(cols, mode, rangsFit) {
    if (!mode || mode === 'aucune') return { cols: cols, params: null };
    var X = (rangsFit || range(cols[0].length)).map(function (i) { return cols.map(function (c) { return c[i]; }); });
    var p = SCALERS[mode].fit(X);
    var out = cols.map(function (c, j) {
      return c.map(function (x) { return mode === 'standard' ? (x - p.moyenne[j]) / p.echelle[j] : (x - p.min[j]) / p.etendue[j]; });
    });
    return { cols: out, params: p };
  }
  function surlignes(t, rangs, spec, etat) {
    var s = etat.revele && spec.revele && spec.revele.surligne ? { filtre: spec.revele.surligne } : (etat.surligne && spec.surligne ? spec.surligne : null);
    if (!s || !s.filtre) return null;
    var ok = {};
    filtrer(t, s.filtre).forEach(function (r) { ok[r] = true; });
    return { libelle: s.libelle || null, indices: rangs.map(function (r, i) { return ok[r] ? i : -1; }).filter(function (i) { return i >= 0; }) };
  }
  function couleurEtat(spec, etat) {
    if (etat.revele && spec.revele && spec.revele.couleur) return spec.revele.couleur;
    return etat.couleur !== undefined ? etat.couleur : (PREMIERE(spec.couleur) || 'est_bot');
  }

  /* ---- histogramme ---- */
  function sceneHistogramme(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux), x = spec.x;
    var tous = filtrer(t, filtreEtat(spec, etat)), rangs = lignesScene(t, spec, etat);
    var v = valeursColonne(t, x), y = valeursColonne(t, 'est_bot');
    var vals = rangs.map(function (r) { return v[r]; }), ys = rangs.map(function (r) { return y[r]; });
    var log = (spec.log || []).indexOf('x') >= 0;
    var extreme = etat.extreme && spec.extreme ? spec.extreme.valeur : null;
    var norm = etat.normalisation || 'aucune', params = null;
    var valsAff = vals.slice(), tousAff = tous.map(function (r) { return v[r]; });
    if (extreme !== null) { valsAff.push(extreme); tousAff.push(extreme); }
    if (norm !== 'aucune') {
      var nn = normaliserColonnes([valsAff], norm); params = nn.params; valsAff = nn.cols[0];
      tousAff = normaliserColonnes([tousAff], norm, null).cols[0];
    }
    var b = bornes(norm !== 'aucune' ? valsAff : tousAff, log), nb = spec.tranches || 40;
    var lo = log ? Math.log10(b[0]) : b[0], hi = log ? Math.log10(b[1]) : b[1], larg = (hi - lo) / nb;
    var g = groupesDe(t, rangs, couleurEtat(spec, etat));
    var comptes = g.groupes.map(function () { return new Array(nb).fill(0); });
    valsAff.forEach(function (val, i) {
      if (i >= rangs.length) return;  /* le point extrême se compte à part */
      var u = log ? Math.log10(Math.max(val, b[0])) : val, k = Math.min(nb - 1, Math.max(0, Math.floor((u - lo) / larg)));
      comptes[g.cles[i]][k]++;
    });
    var bords = []; for (var k = 0; k <= nb; k++) { var e = lo + k * larg; bords.push(log ? Math.pow(10, e) : e); }
    var seuil = etat.curseurs && etat.curseurs.seuil !== undefined ? etat.curseurs.seuil : null;
    var cote = spec.cote || 'droite', bilan = null;
    if (seuil !== null) {
      var pred = vals.map(function (val) { return cote === 'droite' ? (val > seuil ? 1 : 0) : (val <= seuil ? 1 : 0); });
      bilan = scores(ys, pred);
    }
    return {
      type: 'histogramme', x: x, log: log, bords: bords, groupes: g.groupes, comptes: comptes,
      seuil: seuil, cote: cote, bilan: bilan, n: rangs.length, semaine: etat.semaine,
      normalisation: norm, parametres: params, extreme: extreme !== null ? { valeur: extreme, affiche: valsAff[valsAff.length - 1] } : null,
      resume: { moyenne: mean(vals), mediane: median(vals), ecart_type: std(vals), min: b[0], max: b[1] }
    };
  }

  /* ---- nuage-2d ---- */
  function sceneNuage(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux), rangs = lignesScene(t, spec, etat);
    var vx = valeursColonne(t, spec.x), vy = valeursColonne(t, spec.y);
    var cols = [rangs.map(function (r) { return vx[r]; }), rangs.map(function (r) { return vy[r]; })];
    var norm = etat.normalisation || 'aucune';
    var nn = normaliserColonnes(cols, norm);
    var g = groupesDe(t, rangs, couleurEtat(spec, etat));
    var tous = filtrer(t, filtreEtat(spec, etat));
    var bx = norm === 'aucune' ? bornes(tous.map(function (r) { return vx[r]; }), (spec.log || []).indexOf('x') >= 0) : bornes(nn.cols[0]);
    var by = norm === 'aucune' ? bornes(tous.map(function (r) { return vy[r]; }), (spec.log || []).indexOf('y') >= 0) : bornes(nn.cols[1]);
    return {
      type: 'nuage-2d', x: spec.x, y: spec.y, log: spec.log || [], points: { x: nn.cols[0], y: nn.cols[1], groupe: g.cles, rang: rangs },
      groupes: g.groupes, axes: { x: bx, y: by }, normalisation: norm, surligne: surlignes(t, rangs, spec, etat), n: rangs.length
    };
  }

  /* Modèle d'une scène : spec.modele, curseurs d'hyperparamètres, apprentissage et jugement.
   * entraine_sur = semaine affichée (ou absent) : découpage 70/30 stratifié, graine 42
   * (protocole du labo) ; sinon apprentissage sur toute la semaine entraine_sur et jugement
   * sur la semaine affichée. */
  var HYPER = ['C', 'max_depth', 'n_estimators', 'k', 'min_samples_leaf', 'class_weight'];
  function modeleScene(spec, mspec, t, etat) {
    var m = clone(mspec);
    HYPER.forEach(function (h) { if (etat.curseurs && etat.curseurs[h] !== undefined) m[h] = etat.curseurs[h]; });
    if (m.type === 'foret' && m.random_state === undefined) m.random_state = 0;
    if (m.type === 'arbre' && m.random_state === undefined) m.random_state = 0;
    var cols = m.colonnes || [spec.x, spec.y];
    var y = valeursColonne(t, 'est_bot');
    var affichee = lignesScene(t, spec, etat);
    var tr, te;
    var semAff = etat.semaine, semTr = m.entraine_sur;
    if (semAff === undefined || semAff === null) semAff = semTr;
    if (semTr !== undefined && semTr !== null && semTr !== semAff) {
      var f = filtreEtat(spec, etat); f.semaine = semTr;
      tr = filtrer(t, f); te = affichee;
    } else {
      var src = semTr !== undefined && semTr !== null ? (function () { var f2 = filtreEtat(spec, etat); f2.semaine = semTr; return filtrer(t, f2); })() : affichee;
      var dd = decouper(t, src, { part: 0.3, graine: 42 });
      tr = dd.entrainement; te = dd.test;
    }
    var Btr = construire(t, tr, cols), Bte = construire(t, te, cols);
    var norm = etat.normalisation || m.normalisation || 'aucune';
    var prep = norm !== 'aucune' ? ajusterPreparation([norm], Btr.X).params : null;
    var Xtr = prep ? appliquerPreparation(prep, Btr.X) : Btr.X, Xte = prep ? appliquerPreparation(prep, Bte.X) : Bte.X;
    var ytr = tr.map(function (r) { return y[r]; }), yte = te.map(function (r) { return y[r]; });
    var mod = entrainer(m, Xtr, ytr);
    var seuil = etat.curseurs && etat.curseurs.seuil !== undefined ? etat.curseurs.seuil : null;
    return {
      spec: m, modele: mod, prep: prep, colonnes: cols, entrainement: tr, test: te, ytr: ytr, yte: yte, Xtr: Xtr, Xte: Xte,
      seuil: seuil,
      scores: { apprentissage: scores(ytr, predire(mod, Xtr, seuil)), test: te.length ? scores(yte, predire(mod, Xte, seuil)) : null }
    };
  }
  function grilleProba(ms, bx, by, log, nx, ny) {
    var pts = [], gx = [], gy = [];
    var lx = log.indexOf('x') >= 0, ly = log.indexOf('y') >= 0;
    var x0 = lx ? Math.log10(bx[0]) : bx[0], x1 = lx ? Math.log10(bx[1]) : bx[1], y0 = ly ? Math.log10(by[0]) : by[0], y1 = ly ? Math.log10(by[1]) : by[1];
    for (var i = 0; i < nx; i++) { var u = x0 + (i + 0.5) * (x1 - x0) / nx; gx.push(lx ? Math.pow(10, u) : u); }
    for (var j = 0; j < ny; j++) { var w = y0 + (j + 0.5) * (y1 - y0) / ny; gy.push(ly ? Math.pow(10, w) : w); }
    for (j = 0; j < ny; j++) for (i = 0; i < nx; i++) pts.push([gx[i], gy[j]]);
    var X = ms.prep ? appliquerPreparation(ms.prep, pts) : pts;
    var pr = ms.modele.predireProba(X);
    var cl = ms.seuil !== null ? pr.map(function (q) { return classer(q, ms.seuil); }) : predire(ms.modele, X);
    return { nx: nx, ny: ny, x: gx, y: gy, proba: pr, classe: cl };
  }
  /* ---- frontiere-2d ---- */
  function sceneFrontiere(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux);
    var specs = spec.modeles || [spec.modele];
    var base = sceneNuage(spec, jeux, Object.assign({}, etat, { normalisation: 'aucune' }));
    var panneaux = specs.map(function (mspec) {
      var ms = modeleScene(spec, mspec, t, etat);
      return {
        libelle: mspec.libelle || mspec.type, modele: ms.spec,
        grille: grilleProba(ms, base.axes.x, base.axes.y, spec.log || [], spec.grille || 80, spec.grille_y || 60),
        scores: ms.scores, n: { apprentissage: ms.entrainement.length, test: ms.test.length },
        parametres: ms.modele.type === 'logistique' ? { intercept: ms.modele.intercept, coefficients: ms.modele.coefficients } : null
      };
    });
    base.type = 'frontiere-2d'; base.panneaux = panneaux; base.normalisation = etat.normalisation || 'aucune';
    return base;
  }
  /* ---- clusters-2d ---- */
  function sceneClusters(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux), rangs = lignesScene(t, spec, etat);
    var m = clone(spec.modele || { type: 'kmeans', k: 3 });
    ['k', 'eps', 'min_samples'].forEach(function (h) { if (etat.curseurs && etat.curseurs[h] !== undefined) m[h] = etat.curseurs[h]; });
    var cols = m.colonnes || [spec.x, spec.y];
    var brut = cols.map(function (c) { var v = valeursColonne(t, c); return rangs.map(function (r) { return v[r]; }); });
    var norm = etat.normalisation || 'aucune';
    var nn = normaliserColonnes(brut, norm);
    var X = rangs.map(function (r, i) { return nn.cols.map(function (c) { return c[i]; }); });
    var res, out = { type: 'clusters-2d', x: spec.x, y: spec.y, modele: m, normalisation: norm };
    var ix = cols.indexOf(spec.x), iy = cols.indexOf(spec.y);
    var versAffichage = function (c) {
      /* Centre en coordonnées affichées (brutes) : on défait la normalisation. */
      return [ix, iy].map(function (j) {
        if (j < 0) return null;
        if (!nn.params) return c[j];
        return norm === 'standard' ? c[j] * nn.params.echelle[j] + nn.params.moyenne[j] : c[j] * nn.params.etendue[j] + nn.params.min[j];
      });
    };
    if (m.type === 'dbscan') {
      res = dbscan(X, m);
      out.labels = res.labels; out.bruit = res.bruit; out.nGroupes = res.nGroupes;
    } else {
      var init = m.init;
      if (init === 'premiers') init = X.slice(0, m.k).map(function (r) { return r.slice(); });
      else if (init === 'k-means++' || init === undefined) init = null;
      res = kmeans(X, { k: m.k || 3, init: init, graine: m.graine || 0 });
      out.labels = res.labels; out.inertie = res.inertie; out.iterations = res.iterations; out.nGroupes = m.k || 3;
      out.centres = res.centres.map(versAffichage);
      if (spec.pas_a_pas) out.etapes = res.etapes.map(function (e) { return { centres: e.centres.map(versAffichage), labels: e.labels }; });
    }
    /* Composition des groupes (vérité du générateur), pour la révélation. */
    var prof = t.index.profil !== undefined ? valeursColonne(t, 'profil') : null;
    var compo = {};
    out.labels.forEach(function (l, i) { var p = prof ? prof[rangs[i]] : 'n/a'; compo[l] = compo[l] || {}; compo[l][p] = (compo[l][p] || 0) + 1; });
    out.composition = compo;
    var vx = valeursColonne(t, spec.x), vy = valeursColonne(t, spec.y);
    out.points = { x: rangs.map(function (r) { return vx[r]; }), y: rangs.map(function (r) { return vy[r]; }), rang: rangs };
    out.axes = { x: bornes(out.points.x, (spec.log || []).indexOf('x') >= 0), y: bornes(out.points.y, (spec.log || []).indexOf('y') >= 0) };
    out.surligne = surlignes(t, rangs, spec, etat);
    return out;
  }
  /* ---- matrice-seuil ---- */
  function sceneMatrice(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux);
    var e2 = Object.assign({}, etat, { curseurs: Object.assign({}, etat.curseurs) });
    var seuil = e2.curseurs.seuil === undefined ? 0.5 : e2.curseurs.seuil;
    delete e2.curseurs.seuil;
    var ms = modeleScene(spec, spec.modele, t, e2);
    var pr = ms.modele.predireProba(ms.Xte);
    var pred = pr.map(function (q) { return classer(q, seuil); });
    var sc = scores(ms.yte, pred), c = courbePR(ms.yte, pr);
    return {
      type: 'matrice-seuil', seuil: seuil, scores: sc, matrice: sc.matrice, naif: scores(ms.yte, ms.yte.map(function () { return 0; })),
      courbe_pr: c, precision_moyenne: precisionMoyenne(ms.yte, pr), n: ms.test.length, semaine: etat.semaine,
      point_pr: { rappel: sc.rappel, precision: sc.precision }
    };
  }
  /* ---- courbe ---- */
  function sceneCourbe(spec, jeux, etat) {
    var mesure = spec.mesure, out = { type: 'courbe', mesure: mesure };
    var t = spec.donnees ? jeuxScene(spec, jeux) : null;
    if (mesure === 'validation' || mesure === 'apprentissage') {
      var m = clone(spec.modele); if ((m.type === 'arbre' || m.type === 'foret') && m.random_state === undefined) m.random_state = 0;
      var f = filtreEtat(spec, etat);
      if (m.entraine_sur !== undefined) f.semaine = m.entraine_sur; else if (etat.semaine !== undefined) f.semaine = etat.semaine;
      var rangs = filtrer(t, f), y = valeursColonne(t, 'est_bot');
      var B = construire(t, rangs, m.colonnes || (spec.x && spec.y ? [spec.x, spec.y] : MESURES)), yy = rangs.map(function (r) { return y[r]; });
      var cv = couplesValidation(yy, { k: 5, graine: 0 });
      var prep = spec.normalisation && PREMIERE(spec.normalisation) !== 'aucune' ? [PREMIERE(spec.normalisation)] : null;
      if (mesure === 'validation') {
        var b = spec.balayage;
        out.param = b.param; out.points = courbeValidation(m, B.X, yy, cv.couples, b.param, b.valeurs, { preparation: prep, metrique: spec.metrique || 'f1' });
      } else {
        var nmax = cv.couples[0].entrainement.length;
        /* learning_curve : tailles = parts du plus grand jeu d'apprentissage d'un pli (celui du
         * premier pli), tronquées à l'entier, bornées à [1, n], sans doublon ; chaque pli
         * apprend sur ses n premières sessions (ordre d'origine, shuffle=False). */
        var parts = spec.tailles || [0.1, 0.325, 0.55, 0.775, 1];
        var abs = parts.map(function (p) { return Math.max(1, Math.min(nmax, Math.floor(p * nmax))); });
        var tailles = uniqueTrie(abs);
        out.points = courbeApprentissage(m, B.X, yy, cv.couples, tailles, { preparation: prep, metrique: spec.metrique || 'f1' });
        out.points.forEach(function (pt) { pt.parts = parts.filter(function (q, i) { return abs[i] === pt.taille; }); pt.part = pt.parts[0]; });
      }
      var pos = etat.curseurs && etat.curseurs.position;
      if (pos !== undefined) out.courant = out.points.filter(function (p) { return p.valeur !== undefined ? p.valeur === pos : (p.parts.indexOf(pos) >= 0 || p.taille === pos); })[0] || null;
      return out;
    }
    if (mesure === 'pr' || mesure === 'roc') {
      var ms = modeleScene(spec, spec.modele, t, etat);
      var pr = ms.modele.predireProba(ms.Xte);
      if (mesure === 'pr') { out.courbe = courbePR(ms.yte, pr); out.precision_moyenne = precisionMoyenne(ms.yte, pr); }
      else { out.courbe = roc(ms.yte, pr); out.auc = aucRoc(ms.yte, pr); }
      var s = etat.curseurs && etat.curseurs.seuil;
      if (s !== undefined) out.courant = scores(ms.yte, pr.map(function (q) { return classer(q, s); }));
      return out;
    }
    if (mesure === 'chronique') {
      out.jours = chronique(spec, jeux, etat);
      var sa = etat.curseurs && etat.curseurs.seuil_alerte;
      if (sa !== undefined) out.alertes = out.jours.filter(function (j) { return j.psi !== undefined && j.psi > sa; }).map(function (j) { return j.jour; });
      out.retard_rappel = spec.retard === undefined ? 3 : spec.retard;
      return out;
    }
    throw erreur('mesure de courbe inconnue : ' + mesure);
  }
  /* Chronique jour par jour (scénario 06) : PSI de x contre la semaine de référence (semaine 1
   * entière par défaut), part classée bot et rappel du modèle entraîné sur entraine_sur. */
  function chronique(spec, jeux, etat) {
    var series = spec.series || ['psi'];
    var tPage = jeuxScene(spec, jeux);
    var refSem = spec.reference || 1;
    var aSemaine = tPage.index.semaine !== undefined;
    var semPage = aSemaine ? valeursColonne(tPage, 'semaine') : null;
    /* Une semaine se prend dans les jeux de la page quand elle y est, sinon dans le jeu
     * semaine<N> (enregistré, ou lu sur le disque sous node). */
    function semaine(n) {
      if (aSemaine) {
        var rr = range(tPage.lignes.length).filter(function (r) { return semPage[r] === n; });
        if (rr.length) return { t: tPage, rangs: rr };
      }
      var tt = jeu('semaine' + n, jeux);
      return { t: tt, rangs: range(tt.lignes.length) };
    }
    var R0 = spec.x ? semaine(refSem) : null;
    var ref = R0 ? (function () { var v = valeursColonne(R0.t, spec.x); return R0.rangs.map(function (r) { return v[r]; }); })() : null;
    var jours = valeursColonne(tPage, 'jour'), y = valeursColonne(tPage, 'est_bot');
    /* Les jours suivis sont ceux des semaines autres que la référence. */
    var uneSeule = !aSemaine || uniqueTrie(semPage).length === 1;
    var rangs = filtrer(tPage, filtreEtat(spec, etat)).filter(function (r) { return uneSeule || semPage[r] !== refSem; });
    var parJour = {};
    rangs.forEach(function (r) { (parJour[jours[r]] = parJour[jours[r]] || []).push(r); });
    var m = null, cols = null;
    if (spec.modele && (series.indexOf('part_bot') >= 0 || series.indexOf('rappel') >= 0)) {
      var ms = clone(spec.modele); if (ms.random_state === undefined) ms.random_state = 0;
      var Tr = semaine(ms.entraine_sur || 1);
      cols = ms.colonnes || MESURES;
      var B = construire(Tr.t, Tr.rangs, cols);
      var ytrAll = valeursColonne(Tr.t, 'est_bot');
      m = entrainer(ms, B.X, Tr.rangs.map(function (r) { return ytrAll[r]; }));
    }
    var vx = spec.x ? valeursColonne(tPage, spec.x) : null;
    return Object.keys(parJour).map(Number).sort(function (a, b) { return a - b; }).map(function (j) {
      var rr = parJour[j], o = { jour: j, date: String(tPage.lignes[rr[0]][tPage.index.debut]).slice(0, 10), sessions: rr.length, bots: sum(rr.map(function (r) { return y[r]; })) };
      if (series.indexOf('psi') >= 0 && ref) o.psi = psi(ref, rr.map(function (r) { return vx[r]; }), spec.tranches || 10);
      if (m) {
        var X = construire(tPage, rr, cols).X, p = predire(m, X), yy = rr.map(function (r) { return y[r]; });
        var sc = scores(yy, p);
        if (series.indexOf('part_bot') >= 0) o.part_bot = sum(p) / p.length;
        if (series.indexOf('rappel') >= 0) o.rappel = sc.rappel;
      }
      return o;
    });
  }
  /* ---- derive ---- */
  function sceneDerive(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux), f = filtreEtat(spec, etat);
    var refSem = spec.reference || 1;
    var sems = uniqueTrie(valeursColonne(t, 'semaine'));
    var autre = sems.filter(function (s) { return s !== refSem; })[0];
    if (autre === undefined) autre = refSem;
    var v = valeursColonne(t, spec.x);
    var fr = Object.assign({}, f, { semaine: refSem }), fa = Object.assign({}, f, { semaine: autre });
    var a = filtrer(t, fr).map(function (r) { return v[r]; }), b = filtrer(t, fa).map(function (r) { return v[r]; });
    var nt = (etat.curseurs && etat.curseurs.tranches) || spec.tranches || 10;
    var det = psiDetail(a, b, nt), k = ks(a, b);
    var bb = bornes(a.concat(b)), nb = 40, larg = (bb[1] - bb[0]) / nb;
    function histo(vals) {
      var c = new Array(nb).fill(0);
      vals.forEach(function (x) { c[Math.min(nb - 1, Math.max(0, Math.floor((x - bb[0]) / larg)))]++; });
      return c.map(function (q) { return q / vals.length; });
    }
    var bords = []; for (var i = 0; i <= nb; i++) bords.push(bb[0] + i * larg);
    return {
      type: 'derive', x: spec.x, reference: refSem, courante: autre, n: { reference: a.length, courante: b.length },
      bords: bords, histogrammes: { reference: histo(a), courante: histo(b) },
      tranches: { bornes: det.bornes, reference: det.reference, courante: det.courant },
      psi: det.psi, ks: k, medianes: { reference: median(a), courante: median(b) }
    };
  }
  /* ---- vue-3d ---- */
  function sceneVue3d(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux), rangs = lignesScene(t, spec, etat);
    var cols = [spec.x, spec.y, spec.z].map(function (c) { var v = valeursColonne(t, c); return rangs.map(function (r) { return v[r]; }); });
    var norm = etat.normalisation || 'aucune';
    var nn = normaliserColonnes(cols, norm);
    /* Chaque axe ramené dans [-1, 1] pour le dessin (sans changer les distances relatives
     * quand la normalisation est « standard » : même facteur pour les trois axes). */
    var bs = nn.cols.map(function (c) { return bornes(c); });
    var memeEchelle = norm === 'standard';
    var demi = memeEchelle ? Math.max.apply(null, bs.map(function (b) { return (b[1] - b[0]) / 2; })) : null;
    var pts = rangs.map(function (r, i) {
      return nn.cols.map(function (c, j) { var b = bs[j], mil = (b[0] + b[1]) / 2, h = memeEchelle ? demi : (b[1] - b[0]) / 2; return (c[i] - mil) / h; });
    });
    var g = groupesDe(t, rangs, couleurEtat(spec, etat));
    return {
      type: 'vue-3d', axes: [spec.x, spec.y, spec.z], points: pts, groupe: g.cles, groupes: g.groupes, rang: rangs,
      projection: projeter(pts, { azimut: etat.azimut, elevation: etat.elevation }), normalisation: norm,
      surligne: surlignes(t, rangs, spec, etat)
    };
  }
  /* ---- barres ---- */
  function sceneBarres(spec, jeux, etat) {
    var t = jeuxScene(spec, jeux);
    var specs = spec.modeles || [spec.modele];
    var types = [].concat(spec.importance);
    var panneaux = [];
    specs.forEach(function (mspec) {
      var ms = modeleScene(spec, mspec, t, Object.assign({}, etat, { normalisation: etat.normalisation || PREMIERE(spec.normalisation) || (mspec.type === 'logistique' ? 'standard' : 'aucune') }));
      types.forEach(function (imp) {
        var vals;
        if (imp === 'coefficients') { if (ms.modele.type !== 'logistique') return; vals = ms.modele.coefficients; }
        else if (imp === 'impurete') { if (!ms.modele.importances) return; vals = ms.modele.importances; }
        else if (imp === 'permutation') vals = importancePermutation(ms.modele, ms.Xte, ms.yte, { graine: 0, repetitions: 5 }).map(function (o) { return o.moyenne; });
        var barres = ms.colonnes.map(function (c, j) { return { colonne: c, valeur: vals[j] }; });
        barres.sort(function (a, b) { return Math.abs(b.valeur) - Math.abs(a.valeur); });
        panneaux.push({ libelle: mspec.libelle || mspec.type, importance: imp, barres: barres });
      });
    });
    return { type: 'barres', panneaux: panneaux };
  }

  var SCENES = {
    'histogramme': sceneHistogramme, 'nuage-2d': sceneNuage, 'frontiere-2d': sceneFrontiere,
    'clusters-2d': sceneClusters, 'matrice-seuil': sceneMatrice, 'courbe': sceneCourbe,
    'derive': sceneDerive, 'vue-3d': sceneVue3d, 'barres': sceneBarres
  };
  /* revele : tant que le lecteur n'a pas appuyé, les chiffres qui donnent la réponse ne sont
   * pas rendus (null) et `voile` dit à scene.js quelles clés il doit couvrir. Avec un
   * `texte` (une réponse chiffrée relevée dans le labo), tout ce qui la donnerait est voilé ;
   * avec seulement `couleur` ou `surligne`, rien n'est voilé : la couleur et l'entourage
   * suivent déjà etat.revele. Après l'appui, le résultat est complet. */
  var VOILE = {
    'histogramme': ['bilan'],
    'frontiere-2d': ['panneaux.scores'],
    'clusters-2d': ['composition'],
    'matrice-seuil': ['scores', 'matrice', 'naif', 'courbe_pr', 'precision_moyenne', 'point_pr'],
    /* Chronique : seules les clés tirées des étiquettes (est_bot) se voilent dans chaque
     * jour ; PSI, part classée bot, sessions et alertes (sur le PSI) restent lisibles. */
    'courbe': ['points', 'courant', 'courbe', 'precision_moyenne', 'auc', 'jours.bots', 'jours.rappel'],
    'derive': ['psi', 'ks', 'tranches', 'medianes'],
    'barres': ['panneaux.barres']
  };
  function voiler(type, spec, etat, res) {
    if (!spec.revele || !spec.revele.texte || etat.revele || !VOILE[type]) return res;
    var out = Object.assign({}, res), cles = [];
    VOILE[type].forEach(function (c) {
      var p = c.split('.');
      if (p.length === 1) { if (out[c] !== undefined) { out[c] = null; cles.push(c); } return; }
      if (Array.isArray(out[p[0]]) && out[p[0]].some(function (x) { return x && x[p[1]] !== undefined; })) {
        out[p[0]] = out[p[0]].map(function (x) { var y = Object.assign({}, x); if (y[p[1]] !== undefined) y[p[1]] = null; return y; });
        cles.push(c);
      }
    });
    out.voile = cles;
    return out;
  }
  var memo = [], MEMO_MAX = 24;
  /* calculer(spec, jeux, etat) : jeux = {nom: JSON du jeu} (facultatif sous Node), etat =
   * etatInitial(spec) modifié par les contrôles. Résultat mémorisé (24 derniers calculs). */
  function calculerScene(spec, jeux, etat) {
    var type = SCENE_ALIAS[spec.type] || spec.type;
    if (!SCENES[type]) throw erreur('type de scène inconnu : ' + spec.type);
    var e = Object.assign(etatInitial(spec), etat || {});
    e.curseurs = Object.assign(etatInitial(spec).curseurs, (etat && etat.curseurs) || {});
    var cle = JSON.stringify([spec, e]);
    for (var i = 0; i < memo.length; i++) if (memo[i].cle === cle && memo[i].jeux === jeux) return memo[i].res;
    var res = voiler(type, spec, e, SCENES[type](Object.assign({}, spec, { type: type }), jeux, e));
    memo.unshift({ cle: cle, jeux: jeux, res: res });
    if (memo.length > MEMO_MAX) memo.pop();
    return res;
  }

  ML.scene = {
    types: Object.keys(SCENES), alias: SCENE_ALIAS, etatInitial: etatInitial, calculer: calculerScene,
    histogramme: sceneHistogramme, nuage2d: sceneNuage, frontiere2d: sceneFrontiere, clusters2d: sceneClusters,
    matriceSeuil: sceneMatrice, courbe: sceneCourbe, derive: sceneDerive, vue3d: sceneVue3d, barres: sceneBarres,
    chronique: chronique
  };

  /* =====================================================================================
   * J. Diagnostics : catalogue (programme du Labo ML §2), où / quel type / trois indices
   * ===================================================================================== */

  /* Chaque entrée : type du programme, genre du « ou », trois indices gradués (l'endroit, la
   * notion, une question). Aucun indice ne contient une valeur attendue. Les variantes
   * (« trop » / « pas assez ») sont choisies par le constat. */
  var CATALOGUE = {
    'seuil-sens': ['seuil', ['Ta règle bloque surtout l\'autre groupe.', 'Une règle a un seuil et un sens : au-dessus ou en dessous.', 'De quel côté du seuil se trouve la bosse des bots dans l\'histogramme ?']],
    'seuil-compromis': ['seuil', ['Le curseur est du côté où tu bloques trop.', 'Déplacer un seuil échange des bots ratés contre des humains bloqués.', 'Quelle contrainte est violée, et dans quel sens faut-il déplacer le curseur pour la respecter sans casser l\'autre ?'],
      ['Le curseur est du côté où tu laisses trop passer.', 'Déplacer un seuil échange des bots ratés contre des humains bloqués.', 'Quelle contrainte est violée, et dans quel sens faut-il déplacer le curseur pour la respecter sans casser l\'autre ?']],
    'connecteur-inadapte': ['seuil', ['Aucune position des curseurs ne tient l\'objectif avec ce connecteur.', 'Avec ET, une session doit remplir toutes les règles pour être bloquée ; avec OU, une seule suffit.', 'Ta seconde règle doit-elle retirer des sessions de la zone bot de la première, ou en ajouter ?']],
    'colonne-fragile': ['colonne', ['La règle marchait en semaine 1 ; regarde ce qui a changé en semaine 2.', 'Une colonne que l\'adversaire peut modifier facilement ne fait pas une règle durable.', 'Parmi les colonnes, laquelle sépare encore les deux groupes quand les bots ralentissent ?']],
    'seuil-choisi-sur-test': ['protocole', ['Le problème n\'est pas la valeur du seuil, c\'est où tu l\'as choisi.', 'Régler sur le jeu de jugement rend le score final optimiste.', 'Sur quelles données ce seuil devrait-il être choisi pour que le test reste neuf ?']],
    'evalue-sur-entrainement': ['protocole', ['Le score est mesuré au mauvais endroit.', 'Juger sur ce qu\'on a appris revient à corriger sa propre copie.', 'Quelles sessions le modèle n\'a-t-il jamais vues ?']],
    'test-reutilise': ['protocole', ['Le jeu de test a servi deux fois.', 'Chaque choix fait en regardant un jeu le contamine.', 'Avec quoi peux-tu comparer tes réglages sans toucher au test ?']],
    'sans-stratification': ['protocole', ['Regarde la part de bots dans chaque partie.', 'Avec une classe rare, un découpage au hasard peut la répartir très inégalement.', 'Comment garantir que chaque partie a la même proportion de bots ?']],
    'decoupage-hasard-temps': ['protocole', ['Le découpage ne ressemble pas à la situation réelle.', 'En production, on prédit l\'avenir avec le passé.', 'Quelles sessions seraient connues au moment où le modèle doit servir ?']],
    'groupe-des-deux-cotes': ['protocole', ['Certaines sessions du test ont des sœurs dans l\'entraînement.', 'Le modèle peut reconnaître la personne au lieu du comportement.', 'Quelle colonne regroupe les sessions qui ne doivent pas être séparées ?']],
    'test-reequilibre': ['protocole', ['Le jeu de jugement n\'a plus la proportion réelle.', 'On peut pondérer l\'entraînement, jamais la réalité qu\'on mesure.', 'Quelle proportion de bots le modèle verra-t-il en production ?']],
    'accuracy-desequilibre': ['metrique', ['Compare ce score à celui d\'un modèle qui répond toujours humain.', 'Quand une classe est rare, l\'accuracy récompense la classe majoritaire.', 'Quelle métrique compte les bots attrapés parmi les bots ?']],
    'confusion-inversee': ['cellule', ['Cette case n\'est pas celle que tu crois.', 'Dans scikit-learn, les lignes sont la vérité, les colonnes la prédiction.', 'Où se trouvent les humains que le modèle a pris pour des bots ?']],
    'precision-rappel-echange': ['champ', ['Le dénominateur de ce calcul n\'est pas le bon.', 'La précision part des sessions bloquées, le rappel part des vrais bots.', 'Pour ce champ, divises-tu par ce que le modèle a dit, ou par ce qui était vrai ?']],
    'moyenne-simple': ['champ', ['Ce n\'est pas la bonne moyenne.', 'Le F1 doit s\'effondrer si l\'une des deux valeurs s\'effondre.', 'Quelle moyenne donne presque 0 quand l\'un des deux nombres est presque 0 ?']],
    'metrique-inadaptee': ['metrique', ['Cette mesure reste flatteuse pour un modèle médiocre ici.', 'Le taux de faux positifs est écrasé par la masse d\'humains.', 'Quelle courbe ne fait intervenir que les sessions bloquées et les vrais bots ?']],
    'calcul-metrique': ['champ', ['Le résultat ne correspond pas au calcul demandé.', 'Écris la formule en mots, puis remplace chaque terme par sa valeur.', 'Quel terme de la formule as-tu oublié ou compté deux fois ?']],
    'surapprentissage': ['hyperparametre', ['Le modèle est bien meilleur sur ce qu\'il a appris qu\'ailleurs.', 'Un modèle trop libre apprend aussi le bruit.', 'Quel réglage limite ce que ce modèle peut mémoriser ?']],
    'sousapprentissage': ['hyperparametre', ['Le modèle est médiocre même sur ce qu\'il a appris.', 'Un modèle trop contraint ne peut pas suivre la tendance.', 'Quel réglage lui rendrait de la liberté ?']],
    'sens-de-c': ['hyperparametre', ['Le réglage a bougé dans le mauvais sens.', 'Dans scikit-learn, C est l\'inverse de la force de régularisation.', 'Pour contraindre davantage, C doit-il monter ou descendre ?']],
    'forme-de-frontiere': ['hyperparametre', ['Ce modèle ne sait pas tracer cette forme.', 'Une régression logistique trace une droite ; un arbre trace des marches.', 'La séparation demandée est-elle une droite ?']],
    'fuite-cible': ['colonne', ['Ton score est trop beau ; une de tes colonnes porte la réponse.', 'Une colonne qui n\'existe pas encore au moment de prédire, ou qui dérive de l\'étiquette, fait tricher le modèle.', 'Pour chaque colonne ajoutée : la connaîtras-tu au moment de décider ?']],
    'fuite-identifiant': ['colonne', ['Une colonne retenue ne décrit aucun comportement.', 'Un identifiant ne se généralise pas ; s\'il prédit, c\'est par accident de collecte.', 'Laquelle de tes colonnes changerait si on renumérotait les sessions ?']],
    'fuite-pretraitement': ['protocole', ['La fuite n\'est pas dans une colonne, elle est dans la préparation.', 'Une moyenne ou un écart-type calculé sur le test lui fait connaître le test.', 'Sur quelles sessions la préparation doit-elle apprendre ses paramètres ?']],
    'echelle': ['pipeline', ['Une colonne pèse beaucoup plus que les autres.', 'Une colonne en milliers écrase une colonne entre 0 et 1 dans une distance ou une somme pénalisée.', 'Que faudrait-il faire aux colonnes pour qu\'elles pèsent pareil ?']],
    'scaler-fragile': ['pipeline', ['Après cette étape, presque toutes les valeurs sont collées.', 'Un seul point extrême fixe toute l\'échelle d\'un MinMax.', 'Quelle mise à l\'échelle dépend moins des valeurs extrêmes ?']],
    'encodage-ordinal': ['colonne', ['Le modèle croit qu\'un pays est plus grand qu\'un autre.', 'Un code entier invente un ordre qui n\'existe pas.', 'Comment représenter une catégorie sans ordre ?']],
    'categorie-inconnue': ['pipeline', ['La production a apporté une valeur jamais vue.', 'Un encodeur doit savoir quoi faire d\'une catégorie inconnue.', 'Quel réglage de l\'encodeur décide du sort d\'une valeur nouvelle ?']],
    'sans-mise-echelle': ['pipeline', ['Une colonne aux grands nombres pèse plus que les autres.', 'Une distance additionne des écarts mesurés dans des unités différentes.', 'Que faut-il faire aux colonnes avant de mesurer des distances ?']],
    'eps-densite': ['hyperparametre', ['Regarde la part de points en gris.', '`eps` fixe la taille du voisinage qui définit un groupe dense.', 'Le voisinage doit-il grandir ou rétrécir pour séparer le groupe serré du reste ?'],
      ['Regarde le nombre de groupes.', '`eps` fixe la taille du voisinage qui définit un groupe dense.', 'Le voisinage doit-il grandir ou rétrécir pour séparer le groupe serré du reste ?'],
      ['Regarde la part de points en gris.', '`min_samples` fixe combien de voisins il faut pour qu\'un point soit au cœur d\'un groupe.', 'Le groupe que tu cherches compte-t-il assez de sessions pour cette exigence ?']],
    'k-inadapte': ['hyperparametre', ['Le groupe que tu cherches partage son centre avec d\'autres points.', 'k-means fait exactement k groupes, qu\'ils existent ou non.', 'Combien de groupes vois-tu dans la vue 3D ?'],
      ['Le groupe que tu cherches est coupé en morceaux.', 'k-means fait exactement k groupes, qu\'ils existent ou non.', 'Combien de groupes vois-tu dans la vue 3D ?']],
    'algo-inadapte': ['hyperparametre', ['Quel que soit k, le petit groupe reste avalé.', 'k-means cherche des groupes ronds de taille comparable autour d\'un centre.', 'Quelle autre façon de définir un groupe ne dépend ni d\'un centre ni d\'un nombre de groupes ?']],
    'cluster-impur': ['cluster', ['Ce groupe mélange deux populations.', 'Étiqueter un groupe entier suppose qu\'il est pur.', 'Qu\'as-tu vérifié dans ce groupe avant de l\'étiqueter ?']],
    'mesure-sur-etiquetes': ['protocole', ['Tu mesures sur les sessions que tu as toi-même étiquetées.', 'Une mesure honnête se fait sur des exemples qui n\'ont servi à rien.', 'Lesquels des bots furtifs n\'ont pas encore été vus par le modèle ?']],
    'versions-differentes': ['artefact', ['Le serveur n\'a pas le même environnement que l\'entraînement.', 'Un modèle sérialisé n\'est garanti qu\'avec la version qui l\'a produit.', 'Quelle ligne du manifeste n\'est pas la même des deux côtés ?']],
    'base-non-epinglee': ['artefact', ['Deux constructions de cette image peuvent différer.', 'Une étiquette peut pointer vers une autre image demain.', 'Comment désigner une image de façon immuable ?']],
    'graine-absente': ['artefact', ['Deux entraînements identiques donnent deux modèles différents.', 'Les tirages au hasard doivent être fixés pour être rejoués.', 'Quel paramètre fixe le hasard dans ce modèle et ce découpage ?']],
    'pipeline-incomplet': ['artefact', ['Les prédictions du service diffèrent de celles de l\'entraînement pour les mêmes sessions.', 'Le service doit faire exactement la préparation de l\'entraînement.', 'Qu\'est-ce qui a été sérialisé : le modèle seul, ou tout le chemin ?']],
    'schema-absent': ['artefact', ['Le service a répondu à une requête qui n\'aurait pas dû passer.', 'Sans schéma d\'entrée, une colonne manquante ou mal typée devient une prédiction fausse.', 'Où vérifier la forme d\'une requête avant de prédire ?']],
    'alerte-faux-positif': ['regle-alerte', ['Ton alerte sonne une semaine où le modèle va bien.', 'Une colonne peut dériver sans que le modèle en souffre.', 'Quel signal dit vraiment que le modèle se trompe plus ?']],
    'alerte-muette': ['regle-alerte', ['La semaine où les bots ont changé, rien n\'a sonné.', 'La dérive de concept ne se voit pas toujours sur les entrées.', 'Quel signal immédiat bouge quand le modèle laisse passer plus de bots ?'],
      ['Le bon signal est là, mais il arrive dilué.', 'Une fenêtre de plusieurs jours mélange le jour du changement avec des jours normaux.', 'Sur combien de jours faut-il regarder pour voir le changement dès qu\'il arrive ?']],
    'seuil-alerte': ['regle-alerte', ['Ce seuil sonne trop souvent.', 'Un seuil d\'alerte se règle sur ce qui est normal d\'une semaine à l\'autre.', 'Quelle variation as-tu observée entre deux semaines sans changement des bots ?'],
      ['Ce seuil ne sonne jamais.', 'Un seuil d\'alerte se règle sur ce qui est normal d\'une semaine à l\'autre.', 'Quelle variation as-tu observée entre deux semaines sans changement des bots ?']],
    'fenetre-reentrainement': ['protocole', ['Le nouveau modèle n\'a pas vu ce qu\'il devait apprendre.', 'La fenêtre de réentraînement doit contenir le comportement nouveau, et pas le jeu de comparaison.', 'Quels jours contiennent les nouveaux bots, et lesquels gardes-tu pour juger ?'],
      ['Le nouveau modèle a vu ce qui sert à le juger.', 'La fenêtre de réentraînement doit contenir le comportement nouveau, et pas le jeu de comparaison.', 'Quels jours contiennent les nouveaux bots, et lesquels gardes-tu pour juger ?']],
    'promotion-contre-regle': ['protocole', ['La décision ne suit pas la règle écrite avant la comparaison.', 'Une règle de promotion s\'applique condition par condition, telle qu\'elle est écrite, même quand son résultat déplaît.', 'Le candidat tient-il chacune des conditions de la règle sur les jours de jugement ?']],
    'promotion-sans-comparaison': ['protocole', ['Tu as remplacé le modèle sans savoir s\'il est meilleur.', 'Une promotion se décide sur une comparaison, sur des données que ni l\'un ni l\'autre n\'a vues.', 'Sur quelles sessions comparer l\'ancien et le nouveau ?']],
    'sans-retour-arriere': ['artefact', ['Si le nouveau modèle déçoit, tu ne peux pas revenir.', 'On garde l\'artefact précédent et ses versions.', 'Que faut-il conserver pour redéployer l\'ancien modèle à l\'identique ?']],
    /* Codes de structure (hors catalogue du programme, mêmes règles). */
    'champ-vide': ['champ', ['Ce champ n\'est pas encore rempli.', 'Chaque champ se vérifie à part : remplis-les tous.', 'Quelle grandeur ce champ demande-t-il, et dans quelle unité ?']],
    'ordre-faux': ['position', ['Ces éléments ne sont pas à leur place.', 'Chaque étape a besoin du résultat de celle qui la précède.', 'Laquelle de ces étapes a besoin d\'un résultat qui n\'existe pas encore à sa place ?']],
    'modif-interdite': ['champ', ['Cet exercice ne te demande pas de toucher à ce réglage.', 'Un exercice isole un seul geste ; le reste est fixé exprès.', 'Quels réglages la consigne te laisse-t-elle modifier ?']],
    'objectif-non-atteint': ['metrique', ['L\'objectif n\'est pas encore atteint.', 'Relis ce que l\'objectif mesure et sur quelles données.', 'Quel réglage, parmi ceux que tu peux changer, agit sur cette mesure ?']],
    'trop-de-colonnes': ['colonne', ['Tu gardes plus de colonnes que l\'objectif n\'en permet.', 'Un modèle parcimonieux s\'explique et se surveille mieux.', 'Quelle colonne n\'apporte rien que les autres n\'apportent déjà ?']],
    'non-explicable': ['hyperparametre', ['Ce modèle ne se justifie pas en une phrase.', 'Expliquer un blocage demande un modèle qu\'on peut lire.', 'Quel modèle peux-tu lire de bout en bout ?']]
  };
  function codeDe(type) { return 'ML_' + type.toUpperCase().replace(/-/g, '_'); }
  var CODES = {};
  Object.keys(CATALOGUE).forEach(function (t) { CODES[codeDe(t)] = t; });
  /* make(type, ou, constat, opt) : opt.variante (1 = deuxième jeu d'indices), opt.indices
   * (indices propres à l'exercice, par code ou par type). */
  function diagnostic(type, ou, constat, opt) {
    opt = opt || {};
    var e = CATALOGUE[type];
    if (!e) throw erreur('type de diagnostic inconnu : ' + type);
    var ind = e[1 + (opt.variante || 0)] || e[1];
    var code = codeDe(type);
    var propre = opt.indices && (Array.isArray(opt.indices) ? null : (opt.indices[code] || opt.indices[type]));
    return { code: code, type: type, ou: Object.assign({ genre: e[0] }, ou || {}), constat: constat || '', indices: (propre || ind).slice() };
  }
  ML.diag = {
    catalogue: CATALOGUE, codes: CODES, code: codeDe, make: diagnostic,
    liste: function () { return Object.keys(CATALOGUE).map(function (t) { return { type: t, code: codeDe(t), genre: CATALOGUE[t][0], indices: CATALOGUE[t][1] }; }); }
  };

  /* =====================================================================================
   * K. Exercices, calculs, lint
   * ===================================================================================== */

  /* ---- Fusion des modifications et contrôle de « modifiable » ---------------------- */
  function fusion(base, patch) {
    if (patch === undefined) return clone(base);
    if (Array.isArray(base) && isObj(patch) && Object.keys(patch).every(function (k) { return /^\d+$/.test(k); })) {
      var a = clone(base);
      Object.keys(patch).forEach(function (k) { a[+k] = isObj(a[+k]) && isObj(patch[k]) ? fusion(a[+k], patch[k]) : clone(patch[k]); });
      return a;
    }
    if (!isObj(base) || !isObj(patch)) return clone(patch);
    var out = clone(base);
    Object.keys(patch).forEach(function (k) { out[k] = k in out ? fusion(out[k], patch[k]) : clone(patch[k]); });
    return out;
  }
  function chemins(patch, prefixe, out) {
    out = out || [];
    if (isObj(patch)) Object.keys(patch).forEach(function (k) { chemins(patch[k], (prefixe ? prefixe + '.' : '') + k, out); });
    else out.push(prefixe);
    return out;
  }
  function autorise(chemin, motifs) {
    return (motifs || []).some(function (m) {
      var a = chemin.split('.'), b = String(m).split('.');
      if (b.length > a.length) return false;
      for (var i = 0; i < b.length; i++) if (b[i] !== '*' && b[i] !== a[i]) return false;
      return true;
    });
  }
  function configuration(ex, reponse) {
    var mods = reponse && (reponse.modifications !== undefined ? reponse.modifications : null);
    var cfg = fusion(ex.depart || {}, mods || undefined);
    var interdits = mods ? chemins(mods).filter(function (c) { return !autorise(c, ex.modifiable); }) : [];
    return { config: cfg, interdits: interdits };
  }

  /* ---- Nombres saisis : virgule décimale, pourcentage, « indéfinie » ---------------- */
  function lireNombre(v) {
    if (typeof v === 'number') return v;
    if (v === null || v === undefined) return null;
    var s = String(v).trim().toLowerCase().replace(/[   ]/g, '');
    if (s === '') return null;
    if (/^ind[ée]finie?$/.test(s) || s === 'nan') return 'indefinie';
    var pct = /%$/.test(s);
    s = s.replace('%', '').replace(',', '.');
    var x = Number(s);
    if (!isFinite(x)) return NaN;
    return pct ? x / 100 : x;
  }
  var TOLERANCES = { metrique: 0.005, sigmoide: 0.005, 'somme-ponderee': 0.01, distance: 0.01, standardiser: 0.01, minmax: 0.01, psi: 0.005, ks: 1e-9, 'case-matrice': 0, prediction: 0 };
  function matriceDe(entree) {
    if (entree.matrice) {
      var m = entree.matrice;
      if (Array.isArray(m)) return { vn: m[0][0], fp: m[0][1], fn: m[1][0], vp: m[1][1] };
      return { vp: m.vp, fp: m.fp, fn: m.fn, vn: m.vn };
    }
    return confusion(entree.verite, entree.predictions);
  }
  function sommePonderee(e, sauf) {
    var s = e.intercept || 0;
    Object.keys(e.coefficients).forEach(function (c) { if (c !== sauf) s += e.coefficients[c] * e.session[c]; });
    return s;
  }
  function distanceDe(e, brut) {
    var s = 0;
    Object.keys(e.a).forEach(function (c) {
      var x = e.a[c], y = e.b[c];
      if (e.standardise && !brut) { x = (x - e.moyennes[c]) / e.ecarts_types[c]; y = (y - e.moyennes[c]) / e.ecarts_types[c]; }
      s += (x - y) * (x - y);
    });
    return Math.sqrt(s);
  }
  function valeurChemin(o, chemin) {
    return String(chemin).split('.').reduce(function (a, k) { return a === undefined || a === null ? undefined : a[k]; }, o);
  }
  /* Valeur attendue d'un champ calculé, et variantes fautives reconnues (sous-type d'erreur). */
  function attendu(champ, jeux) {
    var e = champ.entree || {}, q = champ.question, out = { valeur: null, fautes: [] };
    if (q === 'metrique') {
      var m = matriceDe(e), n = m.vp + m.fp + m.fn + m.vn;
      var prec = m.vp + m.fp ? m.vp / (m.vp + m.fp) : 'indefinie', rap = m.vp + m.fn ? m.vp / (m.vp + m.fn) : 'indefinie';
      var nom = e.nom;
      if (nom === 'accuracy') { out.valeur = (m.vp + m.vn) / n; out.fautes.push(['calcul-metrique', m.vp / n], ['calcul-metrique', m.vn / n]); }
      else if (nom === 'precision') { out.valeur = prec; out.fautes.push(['precision-rappel-echange', rap], ['calcul-metrique', m.vp / (m.vp + m.fp + m.fn)]); }
      else if (nom === 'rappel') { out.valeur = rap; out.fautes.push(['precision-rappel-echange', prec], ['calcul-metrique', m.vp / (m.vp + m.fp + m.fn)]); }
      else if (nom === 'f1') {
        out.valeur = typeof prec === 'number' && typeof rap === 'number' && prec + rap > 0 ? 2 * prec * rap / (prec + rap) : 0;
        if (typeof prec === 'number' && typeof rap === 'number') out.fautes.push(['moyenne-simple', (prec + rap) / 2]);
        out.fautes.push(['calcul-metrique', m.vp / (m.vp + m.fp + m.fn)]);
      } else if (nom === 'accuracy-naif') { out.valeur = (m.vn + m.fp) / n; out.fautes.push(['accuracy-desequilibre', (m.vp + m.fn) / n]); }
      else if (nom === 'rappel-naif') { out.valeur = 0; out.fautes.push(['accuracy-desequilibre', (m.vn + m.fp) / n]); }
      else if (nom === 'precision-naif') { out.valeur = 'indefinie'; out.fautes.push(['accuracy-desequilibre', 0], ['accuracy-desequilibre', (m.vn + m.fp) / n]); }
      else throw erreur('métrique de calcul inconnue : ' + nom);
    } else if (q === 'case-matrice') {
      var mm = matriceDe(e), inv = { vp: 'vp', vn: 'vn', fp: 'fn', fn: 'fp' };
      out.valeur = mm[e.case];
      if (inv[e.case] !== e.case) out.fautes.push(['confusion-inversee', mm[inv[e.case]], { matrice: e.nom_matrice || 'confusion', ligne: inv[e.case] === 'fp' ? 'humain' : 'bot', colonne: inv[e.case] === 'fp' ? 'bot' : 'humain' }]);
    } else if (q === 'somme-ponderee' || q === 'sigmoide') {
      var s = sommePonderee(e);
      out.valeur = q === 'sigmoide' ? sigmoide(s) : s;
      Object.keys(e.coefficients).forEach(function (c) {
        var s2 = sommePonderee(e, c);
        out.fautes.push(['calcul-metrique', q === 'sigmoide' ? sigmoide(s2) : s2, { genre: 'colonne', nom: c }]);
      });
      if (q === 'somme-ponderee' && e.intercept) out.fautes.push(['calcul-metrique', s - e.intercept, { genre: 'champ', id: champ.id }]);
    } else if (q === 'distance') {
      out.valeur = distanceDe(e);
      if (e.standardise) out.fautes.push(['sans-mise-echelle', distanceDe(e, true), { genre: 'pipeline', phase: 'preparation' }]);
    } else if (q === 'standardiser') { out.valeur = (e.valeur - e.moyenne) / e.ecart_type; out.fautes.push(['calcul-metrique', e.valeur - e.moyenne]); }
    else if (q === 'minmax') { out.valeur = (e.valeur - e.min) / (e.max - e.min); out.fautes.push(['calcul-metrique', (e.valeur - e.min)]); }
    else if (q === 'psi') out.valeur = psiParts(e.parts_reference, e.parts_courantes);
    else if (q === 'ks') out.valeur = ks(e.a, e.b).statistique;
    else if (q === 'prediction') {
      var r = executer(e.configuration, jeux), v = valeurChemin(r, e.chemin);
      if (e.choix) { var c2 = e.choix.filter(function (o) { return v >= o.min && v <= o.max; })[0]; out.valeur = c2 ? c2.id : null; out.mesure = v; }
      else out.valeur = v;
    } else throw erreur('question de calcul inconnue : ' + q);
    return out;
  }
  function egalNombre(a, b, tol) {
    if (a === 'indefinie' || b === 'indefinie') return a === b;
    if (typeof a !== 'number' || typeof b !== 'number' || isNaN(a)) return false;
    return Math.abs(a - b) <= tol + 1e-12;
  }
  /* Où d'un champ en erreur : le genre est celui du type d'erreur au catalogue (colonne pour
   * colonne-fragile…), jamais « champ » imposé ; `id` garde le champ, pour que l'interface le
   * retrouve ; `champ.ou` (facultatif) ajoute les clés propres au genre (p. ex. groupe). */
  function ouChamp(champ, type) {
    return Object.assign({ genre: CATALOGUE[type][0], id: champ.id }, champ.ou || {});
  }
  /* Vérifie un champ ; rend {ok, vide, diagnostic}. */
  function verifierChamp(champ, valeur, ctx) {
    var vide = valeur === undefined || valeur === null || String(valeur).trim() === '';
    if (vide) return { ok: false, vide: true, diagnostic: diagnostic('champ-vide', { id: champ.id }, 'Le champ « ' + (champ.libelle || champ.id) + ' » est vide.', ctx.opt) };
    var q = champ.question;
    if (q && q !== 'libre') {
      var a = attendu(champ, ctx.jeux), tol = champ.tolerance !== undefined ? champ.tolerance : (TOLERANCES[q] || 0);
      var ok;
      if (typeof a.valeur === 'number' || a.valeur === 'indefinie') { var x = lireNombre(valeur); ok = egalNombre(x, a.valeur, tol); }
      else ok = core.canon(valeur) === core.canon(a.valeur);
      if (ok) return { ok: true };
      var x2 = lireNombre(valeur);
      for (var i = 0; i < a.fautes.length; i++) {
        var f = a.fautes[i];
        if (egalNombre(x2, f[1], Math.max(tol, 1e-9))) {
          var ou = f[2] || ouChamp(champ, f[0]);
          return { ok: false, diagnostic: diagnostic(f[0], ou, 'Le champ « ' + (champ.libelle || champ.id) + ' » ne donne pas la bonne valeur.', ctx.opt) };
        }
      }
      var type = champ.type_erreur || 'calcul-metrique';
      return { ok: false, diagnostic: diagnostic(type, ouChamp(champ, type), 'Le champ « ' + (champ.libelle || champ.id) + ' » ne donne pas la bonne valeur.', ctx.opt) };
    }
    /* Champ libre (choix, oui/non) : comparé à l'empreinte de la solution. */
    var emp = ctx.ex.empreintes && ctx.ex.empreintes[champ.id];
    if (emp && ctx.core && ctx.core.empreinte(ctx.moduleId, ctx.ex.id, champ.id, valeur) === emp) return { ok: true };
    var t2 = champ.type_erreur || 'calcul-metrique';
    return { ok: false, diagnostic: diagnostic(t2, ouChamp(champ, t2), 'Le champ « ' + (champ.libelle || champ.id) + ' » n\'a pas la bonne réponse.', ctx.opt) };
  }
  var core = {
    canon: function (v) {
      if (v === undefined || v === null) return '';
      if (typeof v === 'boolean') return v ? 'true' : 'false';
      return String(v).trim().toLowerCase();
    }
  };

  /* ---- Objectifs communs ----------------------------------------------------------- */
  function objectif(o, ok, constat, diag) { return { id: o.id || o.type, type: o.type, ok: ok, constat: constat, diagnostic: ok ? null : diag || null }; }
  function verdict(objs, extra) {
    var r = Object.assign({ ok: objs.length > 0 && objs.every(function (o) { return o.ok; }), objectifs: objs, lint: [] }, extra || {});
    var o = objs.filter(function (x) { return !x.ok; })[0];
    if (!r.diagnostic && o) r.diagnostic = o.diagnostic;
    return r;
  }
  function seuilsDe(ex) { return Object.assign({ fuite_f1: 0.98, ratio_echelle: 50, minmax_iqr: 0.02, sous_marge: 0.02, k_max: 8, ecart_stratification: 0.5 }, ex.seuils_diagnostic || {}); }
  function pct(x) { return (Math.round(x * 1000) / 10).toString().replace('.', ',') + ' %'; }

  /* ---- Type « seuil » --------------------------------------------------------------- */
  function jeuxSeuil(ex, t) {
    var defs = Object.assign({ 'semaine:1': { semaines: [1] }, 'semaine:2': { semaines: [2] }, semaine1: { semaines: [1] }, semaine2: { semaines: [2] } }, ex.jeux || {});
    var cache = {};
    return function (nom) {
      if (cache[nom]) return cache[nom];
      var d = defs[nom];
      if (!d) throw erreur('jeu inconnu dans l\'exercice : ' + nom);
      var rangs = filtrer(t, { semaines: d.semaines, jours: d.jours });
      if (d.moitie) {
        var y = rangs.map(function (r) { return t.lignes[r][t.index.est_bot]; });
        var tt = trainTest(rangs.length, y, { part_test: 0.5, graine: d.moitie.graine || 0 });
        rangs = (d.moitie.numero === 2 ? tt.test : tt.entrainement).map(function (i) { return rangs[i]; }).sort(function (a, b) { return a - b; });
      }
      cache[nom] = rangs;
      return rangs;
    };
  }
  /* Mode probabilité d'un exercice seuil : le modèle appris sur le jeu d'entraînement de
   * l'exercice (`jeu_entrainement`, défaut « entrainement »), colonnes `cfg.colonnes` (défaut
   * les cinq mesures), spec `cfg.modele` (défaut forêt de 100 arbres, min_samples_leaf 3),
   * random_state 0. Mémorisé par exercice, colonnes et modèle (le seuil n'y entre pas). */
  var memoProbas = [];
  function modeleSeuil(ex, cfg, jeux) {
    var cols = cfg.colonnes || MESURES, spec = Object.assign({ random_state: 0 }, cfg.modele || { type: 'foret', n_estimators: 100, min_samples_leaf: 3 });
    var cle = JSON.stringify([ex.id, ex.donnees, ex.jeux, ex.jeu_entrainement, cols, spec]);
    for (var i = 0; i < memoProbas.length; i++) if (memoProbas[i].cle === cle && memoProbas[i].jeux === jeux) return memoProbas[i];
    var t = jeu((ex.donnees && ex.donnees.jeu) || 'botgen', jeux), J = jeuxSeuil(ex, t), y = valeursColonne(t, 'est_bot');
    var tr = J(ex.jeu_entrainement || 'entrainement');
    var m = entrainer(spec, construire(t, tr, cols).X, tr.map(function (r) { return y[r]; }));
    var e = { cle: cle, jeux: jeux, t: t, J: J, m: m, cols: cols, par: {} };
    memoProbas.unshift(e); if (memoProbas.length > 8) memoProbas.pop();
    return e;
  }
  function probasRangs(ex, cfg, rangs, jeux) {
    var e = modeleSeuil(ex, cfg, jeux), k = rangs.length + ':' + rangs[0] + ':' + rangs[rangs.length - 1] + ':' + rangs.join(',').length;
    if (!e.par[k]) e.par[k] = e.m.predireProba(construire(e.t, rangs, e.cols).X);
    return e.par[k];
  }
  /* Exposé (internes.probasSeuil) : probabilités de bot sur un jeu nommé de l'exercice. */
  function probasSeuil(ex, cfg, nomJeu, jeux) {
    var e = modeleSeuil(ex, cfg || {}, jeux), rangs = e.J(nomJeu), y = valeursColonne(e.t, 'est_bot');
    return { rangs: rangs, probas: probasRangs(ex, cfg || {}, rangs, jeux), etiquettes: rangs.map(function (r) { return y[r]; }) };
  }
  /* Meilleure séparation (part de bots attrapés − part d'humains bloqués) d'une règle sur x,
   * vers le haut (x > s) et vers le bas (x <= s), sur tous les seuils. */
  function separationsMax(x, y) {
    var u = uniqueTrie(x), idx = argsortStable(x), n = x.length, nb = sum(y), nh = n - nb;
    var p = 0, bb = 0, hb = 0, haut = -Infinity, bas = -Infinity;
    for (var k = -1; k < u.length; k++) {
      if (k >= 0) while (p < n && x[idx[p]] <= u[k]) { if (y[idx[p]]) bb++; else hb++; p++; }
      var jHaut = (nb ? (nb - bb) / nb : 0) - (nh ? (nh - hb) / nh : 0);
      if (jHaut > haut) haut = jHaut;
      if (-jHaut > bas) bas = -jHaut;
    }
    return { haut: haut, bas: bas };
  }
  /* Une position des deux curseurs (grille de 61 quantiles de chaque colonne), sens gardés,
   * qui tient tous les objectifs chiffrés avec ce connecteur. Ne dépend pas des seuils
   * actuels : mémorisé par exercice, colonnes, sens et connecteur. */
  var memoAtteignable = {};
  function atteignableRegles(t, J, y, ex, regles, co) {
    var cleM = JSON.stringify([ex.id, ex.objectifs, ex.jeux, regles.map(function (rg) { return [rg.colonne, rg.sens]; }), co, t.lignes.length]);
    if (memoAtteignable[cleM] !== undefined) return memoAtteignable[cleM];
    return (memoAtteignable[cleM] = atteignableCalcul(t, J, y, ex, regles, co));
  }
  function atteignableCalcul(t, J, y, ex, regles, co) {
    var objs = (ex.objectifs || []).filter(function (o) { return o.jeu && o.type !== 'choisi-sur'; });
    if (!objs.length) return false;
    var rrs = {}; objs.forEach(function (o) { rrs[o.jeu] = rrs[o.jeu] || J(o.jeu); });
    var tous = uniqueTrie([].concat.apply([], Object.keys(rrs).map(function (k) { return rrs[k]; })));
    var pos = {}; tous.forEach(function (r, i) { pos[r] = i; });
    /* Par objectif : positions de ses sessions et étiquettes. */
    var parObj = objs.map(function (o) {
      var rr = rrs[o.jeu], ix = new Int32Array(rr.length), yy = new Uint8Array(rr.length), nb = 0;
      rr.forEach(function (r, k) { ix[k] = pos[r]; yy[k] = y[r]; nb += y[r]; });
      return { o: o, ix: ix, yy: yy, nb: nb, nh: rr.length - nb };
    });
    var masques = regles.map(function (rg) {
      var v = valeursColonne(t, rg.colonne), f = SENS[rg.sens];
      var xs = tous.map(function (r) { return v[r]; }).sort(function (p, q) { return p - q; });
      var g = []; for (var q = 0; q <= 60; q++) g.push(xs[Math.min(xs.length - 1, Math.floor(q / 60 * (xs.length - 1)))]);
      return uniqueTrie(g).map(function (sv) { var m = new Uint8Array(tous.length); tous.forEach(function (r, i) { m[i] = f(v[r], sv) ? 1 : 0; }); return m; });
    });
    var ou = co === 'ou';
    for (var a = 0; a < masques[0].length; a++) for (var b = 0; b < masques[1].length; b++) {
      var A = masques[0][a], B = masques[1][b], tout = true;
      for (var k = 0; k < parObj.length && tout; k++) {
        var P = parObj[k], vp = 0, fp = 0;
        for (var i = 0; i < P.ix.length; i++) {
          var j = P.ix[i], pr = ou ? (A[j] | B[j]) : (A[j] & B[j]);
          if (pr) { if (P.yy[i]) vp++; else fp++; }
        }
        var fn = P.nb - vp, o = P.o, prec = vp + fp ? vp / (vp + fp) : 0, rap = P.nb ? vp / P.nb : 0;
        switch (o.type) {
          case 'attrape-min': tout = rap >= o.part; break;
          case 'bloque-max': tout = (P.nh ? fp / P.nh : 0) <= o.part; break;
          case 'erreurs-max': tout = fp + fn <= o.n; break;
          case 'precision-min': tout = prec >= o.valeur; break;
          case 'rappel-min': tout = rap >= o.valeur; break;
          case 'f1-min': tout = (2 * vp + fp + fn ? 2 * vp / (2 * vp + fp + fn) : 0) >= o.valeur; break;
        }
      }
      if (tout) return true;
    }
    return false;
  }
  function evaluerSeuil(ex, cfg, ctx) {
    var t = jeu((ex.donnees && ex.donnees.jeu) || 'botgen', ctx.jeux), J = jeuxSeuil(ex, t), y = valeursColonne(t, 'est_bot');
    function predictions(c, rangs) {
      if (c.seuil_probabilite !== undefined) return probasRangs(ex, c, rangs, ctx.jeux).map(function (q) { return classer(q, c.seuil_probabilite); });
      return appliquerRegles(t, rangs, c.regles || [], c.connecteur);
    }
    /* Libellé d'un jeu nommé (ex.jeux[nom].libelle), sinon son identifiant. */
    function libelleJeu(nom) { var j = ex.jeux && ex.jeux[nom]; return (j && j.libelle) || nom; }
    function bilan(c, nom) { var rr = J(nom); return scores(rr.map(function (r) { return y[r]; }), predictions(c, rr)); }
    function testeObjectif(o, c) {
      var s = o.type === 'choisi-sur' ? null : bilan(c, o.jeu);
      switch (o.type) {
        case 'attrape-min': return [s.part_attrapes >= o.part, s.bots_attrapes + ' bots attrapés sur ' + s.bots + ' (' + pct(s.part_attrapes) + ')', 'attrape'];
        case 'bloque-max': return [s.part_bloques <= o.part, s.humains_bloques + ' humains bloqués sur ' + s.humains + ' (' + pct(s.part_bloques) + ')', 'bloque'];
        case 'erreurs-max': return [s.erreurs <= o.n, s.erreurs + ' erreurs (' + s.fn + ' bots ratés, ' + s.fp + ' humains bloqués)', 'erreurs'];
        case 'precision-min': return [s.precision >= o.valeur, 'précision ' + s.precision.toFixed(3).replace(".", ","), 'bloque'];
        case 'rappel-min': return [s.rappel >= o.valeur, 'rappel ' + s.rappel.toFixed(3).replace(".", ","), 'attrape'];
        case 'f1-min': return [s.f1 >= o.valeur, 'F1 ' + s.f1.toFixed(3).replace(".", ","), 'erreurs'];
        case 'choisi-sur': return [c.reglage_sur === o.jeu, c.reglage_sur ? 'seuil réglé en regardant « ' + libelleJeu(c.reglage_sur) + ' »' : 'jeu de réglage non indiqué', 'protocole'];
        default: throw erreur('objectif inconnu pour un exercice seuil : ' + o.type);
      }
    }
    var objs = (ex.objectifs || []).map(function (o) { var r = testeObjectif(o, cfg); var x = objectif(o, r[0], r[1]); x.nature = r[2]; return x; });
    var regles = cfg.seuil_probabilite !== undefined ? [{ proba: true }] : (cfg.regles || []);
    var curseur = function (i) { return cfg.seuil_probabilite !== undefined ? 'seuil_probabilite' : 'regle:' + i; };
    var echecs = objs.filter(function (o) { return !o.ok; });
    if (echecs.length) {
      var d = null, opt = ctx.opt;
      var choisi = echecs.filter(function (o) { return o.type === 'choisi-sur'; })[0];
      var jeuPrincipal = (ex.objectifs.filter(function (o) { return o.jeu; })[0] || {}).jeu || 'semaine:1';
      /* ou.jeu nomme le jeu effectivement regardé pour régler (reglage_sur), pas celui attendu. */
      if (choisi) {
        var juge = ex.objectifs.some(function (o) { return o.jeu === cfg.reglage_sur && o.type !== 'choisi-sur'; }) || cfg.reglage_sur === 'test';
        d = diagnostic('seuil-choisi-sur-test', { etape: 'reglage', jeu: cfg.reglage_sur || 'non-indique' },
          cfg.reglage_sur ? 'Le seuil a été réglé en regardant « ' + libelleJeu(cfg.reglage_sur) + ' »' + (juge ? ', le jeu qui sert à juger.' : ', qui n\'est pas le jeu prévu pour régler.') : 'Le jeu de réglage n\'est pas indiqué.', opt);
      }
      /* Sens : la règle, seule, attrape une plus petite part de bots que d'humains, ET le
       * meilleur seuil dans son sens sépare moins bien que le meilleur seuil dans le sens
       * opposé (séparation = part de bots attrapés − part d'humains bloqués). Un seuil
       * simplement trop haut ou trop bas dans le bon sens n'est donc pas un problème de sens. */
      if (!d && cfg.seuil_probabilite === undefined) regles.forEach(function (rg, i) {
        if (d) return;
        var rr = J(jeuPrincipal), yy0 = rr.map(function (r) { return y[r]; }), s1 = scores(yy0, appliquerRegles(t, rr, [rg]));
        if (s1.part_attrapes >= s1.part_bloques) return;
        var v0 = valeursColonne(t, rg.colonne), sep = separationsMax(rr.map(function (r) { return v0[r]; }), yy0);
        var monte = rg.sens === '>' || rg.sens === '>=';
        if ((monte ? sep.haut : sep.bas) < (monte ? sep.bas : sep.haut))
          d = diagnostic('seuil-sens', { curseur: curseur(i), champ: 'sens' }, 'La règle ' + (i + 1) + ' bloque ' + pct(s1.part_bloques) + ' des humains et attrape ' + pct(s1.part_attrapes) + ' des bots.', opt);
      });
      /* Connecteur : aucune position des curseurs ne tient les objectifs avec le connecteur
       * choisi, alors que l'autre connecteur le permet (deux règles, connecteur modifiable). */
      if (!d && cfg.seuil_probabilite === undefined && regles.length === 2 && autorise('connecteur', ex.modifiable)) {
        var co = cfg.connecteur === 'ou' ? 'ou' : 'et', autreCo = co === 'ou' ? 'et' : 'ou';
        if (!atteignableRegles(t, J, y, ex, regles, co) && atteignableRegles(t, J, y, ex, regles, autreCo))
          d = diagnostic('connecteur-inadapte', { champ: 'connecteur' }, 'Avec ' + co.toUpperCase() + ', aucune position des curseurs ne tient les objectifs.', opt);
      }
      /* Colonne fragile : l'objectif échoue en semaine 2 alors qu'il tient en semaine 1. */
      if (!d) echecs.forEach(function (o) {
        if (d || !o.type || !/semaine:?2/.test(String((ex.objectifs.filter(function (q) { return (q.id || q.type) === o.id; })[0] || {}).jeu))) return;
        var src = ex.objectifs.filter(function (q) { return (q.id || q.type) === o.id; })[0];
        var autre = Object.assign({}, src, { jeu: 'semaine:1' });
        if (testeObjectif(autre, cfg)[0]) d = diagnostic('colonne-fragile', { groupe: 'retenues' }, 'La règle tient en semaine 1 et échoue en semaine 2.', opt);
      });
      if (!d) {
        var o1 = echecs[0], src1 = ex.objectifs.filter(function (q) { return (q.id || q.type) === o1.id; })[0];
        var nature = o1.nature, rr1 = J(src1.jeu), yy = rr1.map(function (r) { return y[r]; });
        /* Nature d'un objectif d'erreurs : l'erreur dominante (bots ratés ou humains bloqués). */
        if (nature === 'erreurs') {
          if (regles[0] && regles[0].proba) {
            var sc = bilan(cfg, src1.jeu);
            nature = sc.fn >= sc.fp ? 'attrape' : 'bloque';
          } else {
            var sAct = scores(yy, appliquerRegles(t, rr1, regles, cfg.connecteur));
            var meilleur = regles.length === 1 ? (function () { var v = valeursColonne(t, regles[0].colonne); return apprendSeuil(rr1.map(function (r) { return v[r]; }), yy); })() : null;
            if (meilleur && meilleur.erreurs > src1.n) {
              d = diagnostic('seuil-compromis', { genre: 'colonne', groupe: 'retenues' }, 'Aucun seuil sur cette colonne ne descend sous l\'objectif d\'erreurs ; ta règle en fait ' + sAct.erreurs + '.', opt);
            } else nature = sAct.fn >= sAct.fp ? 'attrape' : 'bloque';
          }
        }
        /* Quelle règle bouger, et dans quel sens. */
        var rang = 0;
        if (!d && regles.length > 1) {
          var parts = regles.map(function (rg) { return scores(yy, appliquerRegles(t, rr1, [rg])); });
          /* Table (ENGINE.md §4) : trop peu de bots → desserrer la règle qui attrape la plus
           * petite part (avec ET c'est le goulot ; avec OU c'est celle qui apporte le moins) ;
           * trop d'humains → resserrer la règle qui bloque la plus grande part (avec OU c'est la
           * coupable ; avec ET c'est celle qui filtre le moins). */
          var crit = nature === 'attrape' ? function (s) { return s.part_attrapes; } : function (s) { return -s.part_bloques; };
          var best = Infinity; parts.forEach(function (s, i) { var v = crit(s); if (v < best) { best = v; rang = i; } });
        }
        var rg0 = regles[rang] || {}, montant = rg0.proba || rg0.sens === '>' || rg0.sens === '>=';
        if (!d && (nature === 'attrape' || nature === 'bloque')) {
          var cote = nature === 'attrape' ? (montant ? 'trop-haut' : 'trop-bas') : (montant ? 'trop-bas' : 'trop-haut');
          d = diagnostic('seuil-compromis', { curseur: curseur(rang), cote: cote }, o1.constat + '.', Object.assign({}, opt, { variante: nature === 'attrape' ? 1 : 0 }));
        }
      }
      if (d) echecs[0].diagnostic = d;
      echecs.forEach(function (o) { if (!o.diagnostic) o.diagnostic = d; });
    }
    var mesures = {};
    Object.keys(ex.jeux || {}).concat(['semaine:1', 'semaine:2']).forEach(function (nom) {
      if (ex.jeu_cache && ex.jeu_cache === nom) return;
      try { var s = bilan(cfg, nom); mesures[nom] = { bots_attrapes: s.bots_attrapes, bots: s.bots, humains_bloques: s.humains_bloques, humains: s.humains, erreurs: s.erreurs, precision: s.precision, rappel: s.rappel, f1: s.f1 }; } catch (e) { /* jeu non défini */ }
    });
    return verdict(objs, { mesures: mesures });
  }

  /* ---- Fuites : identifiant, cible ------------------------------------------------ */
  function colonnesRetenues(cfg) {
    var cs = (cfg.colonnes || []).slice();
    (cfg.transformations || []).forEach(function (tr) { [tr.colonne, tr.a, tr.b].forEach(function (c) { if (c && cs.indexOf(c) < 0) cs.push(c); }); });
    return cs;
  }
  function analyseFuites(t, rangs, cfg, ex) {
    var S = seuilsDe(ex), out = [];
    var y = rangs.map(function (r) { return t.lignes[r][t.index.est_bot]; });
    var base = ex.colonnes_base || MESURES.concat(['regularite', 'heure', 'pays']);
    var indispo = ex.indisponibles || [];
    colonnesRetenues(cfg).forEach(function (c) {
      var v;
      try { var a = valeursColonne(t, c); v = rangs.map(function (r) { return a[r]; }); } catch (e) { return; }
      var groupe = base.indexOf(c) >= 0 ? 'retenues' : 'ajoutees';
      if (typeof v[0] === 'number' && v.every(function (x) { return Number.isInteger(x); }) && new Set(v).size === v.length && v.length > 20) {
        out.push({ type: 'fuite-identifiant', colonne: c, groupe: groupe }); return;
      }
      if (indispo.indexOf(c) >= 0) { out.push({ type: 'fuite-cible', colonne: c, groupe: groupe }); return; }
      if (typeof v[0] === 'number') {
        var r = apprendSeuil(v, y), s = scores(y, v.map(function (x) { return (r.sens === '>' ? x > r.seuil : x <= r.seuil) ? 1 : 0; }));
        if (s.f1 >= S.fuite_f1) out.push({ type: 'fuite-cible', colonne: c, groupe: groupe, f1: s.f1 });
      }
    });
    return out;
  }
  /* Rapport des écarts-types extrêmes entre colonnes (sensibilité à l'échelle). */
  function rapportEchelle(X) {
    if (!X.length) return 1;
    var sd = standard.fit(X).ecart_type.filter(function (v) { return v > 0; });
    return sd.length ? Math.max.apply(null, sd) / Math.min.apply(null, sd) : 1;
  }
  var SENSIBLES = { logistique: true, knn: true, kmeans: true, dbscan: true };

  /* ---- Types « selection-features » et « reglage » : exécution commune ------------ */
  function configExecution(ex, cfg, k) {
    var d = ex.donnees || {};
    return {
      donnees: { jeu: d.jeu || 'botgen', semaines: d.semaines || [1], jours: d.jours, echantillon: d.echantillon },
      colonnes: cfg.colonnes || d.colonnes_visibles || MESURES, transformations: cfg.transformations,
      preparation: cfg.preparation, fit_preparation: cfg.fit_preparation || 'pli',
      modele: Object.assign({ random_state: ex.graine || 0 }, cfg.modele || {}), seuil: cfg.seuil,
      test: d.test_cache === undefined ? { part: 0.3, graine: 42 } : (d.test_cache ? { part: d.test_cache.part, graine: d.test_cache.graine, stratifie: d.test_cache.stratifie, semaine: d.test_cache.semaine, jours: d.test_cache.jours } : null),
      validation: { k: k || 5, graine: 0 },
      metriques: ['f1', 'accuracy', 'precision', 'rappel']
    };
  }
  function executerExercice(ex, cfg, ctx, k, extra) {
    var c = configExecution(ex, cfg, k);
    if (extra) Object.assign(c, extra);
    try { return { res: executer(c, ctx.jeux), config: c }; }
    catch (e) { if (e.code === 'categorie-inconnue') return { erreur: e, config: c }; throw e; }
  }
  function mesuresPubliques(r, rendu) {
    var m = { vc: {}, entrainement: r.entrainement, n: r.n };
    Object.keys(r.vc || {}).forEach(function (k) { if (k !== 'plis') m.vc[k] = { validation: r.vc[k].validation, ecart_type: r.vc[k].ecart_type, entrainement: r.vc[k].entrainement }; });
    if (rendu && r.test) m.test = r.test;
    if (r.autres) m.autres = r.autres;
    return m;
  }

  function evaluerSelection(ex, cfg, ctx) {
    var opt = ctx.opt, S = seuilsDe(ex);
    var objsSrc = ex.objectifs || [];
    var kvc = (objsSrc.filter(function (o) { return o.k; })[0] || {}).k || 5;
    var tient = objsSrc.filter(function (o) { return o.type === 'tient-sur'; });
    var extra = tient.length ? { evaluer_sur: tient.map(function (o) { return { nom: 'semaine:' + o.semaine, jeu: (ex.donnees && ex.donnees.jeu) || 'botgen', semaines: [o.semaine] }; }) } : null;
    var run = executerExercice(ex, cfg, ctx, kvc, extra);
    if (run.erreur) {
      var dd = diagnostic('categorie-inconnue', { rang: 0, colonne: run.erreur.colonne }, run.erreur.message, opt);
      return verdict(objsSrc.map(function (o) { return objectif(o, false, 'le pipeline échoue', dd); }), { diagnostic: dd });
    }
    var r = run.res, t = jeu(run.config.donnees.jeu, ctx.jeux);
    var fuites = analyseFuites(t, r.rangs.entrainement, cfg, ex);
    var objs = objsSrc.map(function (o) {
      switch (o.type) {
        case 'score-min': {
          var v = o.jeu === 'test_cache' ? (r.test || {})[NOMS_METRIQUES[o.metrique]] : r.vc[o.metrique === 'rappel' ? 'rappel' : o.metrique].validation;
          return objectif(o, v >= o.valeur, o.metrique + ' ' + (o.jeu === 'test_cache' ? 'sur le test caché' : 'en validation croisée') + ' : ' + v.toFixed(3).replace(".", ","));
        }
        case 'sans-fuite': return objectif(o, fuites.length === 0, fuites.length ? 'une colonne retenue fuit' : 'aucune fuite détectée');
        case 'colonnes-max': { var nc = colonnesRetenues(cfg).length; return objectif(o, nc <= o.n, nc + ' colonnes retenues'); }
        case 'tient-sur': { var s = r.autres['semaine:' + o.semaine]; var v2 = s[NOMS_METRIQUES[o.metrique]]; return objectif(o, v2 >= o.valeur, o.metrique + ' en semaine ' + o.semaine + ' : ' + v2.toFixed(3).replace(".", ",")); }
        default: throw erreur('objectif inconnu pour selection-features : ' + o.type);
      }
    });
    var d = null;
    if (fuites.length) {
      var f = fuites[0];
      d = diagnostic(f.type, { groupe: f.groupe }, f.type === 'fuite-identifiant' ? 'Une colonne retenue a une valeur différente pour chaque session.' : 'Une colonne retenue sépare presque parfaitement les deux classes, ou n\'existe pas au moment de décider.', opt);
    }
    var mspec = cfg.modele || {};
    if (!d && SENSIBLES[mspec.type] && (cfg.transformations || []).some(function (tr) { return tr.type === 'entier'; }))
      d = diagnostic('encodage-ordinal', { groupe: 'categorielles' }, 'Une colonne catégorielle est donnée au modèle comme un nombre.', opt);
    if (d && d.type === 'encodage-ordinal') objs.push({ id: 'encodage', type: 'encodage', ok: false, constat: 'une catégorie est codée par un entier', diagnostic: d });
    var echecs = objs.filter(function (o) { return !o.ok; });
    if (!d && echecs.length) {
      var o1 = echecs[0];
      if (o1.type === 'tient-sur') d = diagnostic('colonne-fragile', { groupe: 'retenues' }, o1.constat + ' ; les colonnes retenues ne séparent plus les bots de cette semaine.', opt);
      else if (o1.type === 'colonnes-max') d = diagnostic('trop-de-colonnes', { groupe: 'retenues' }, o1.constat + '.', opt);
      else d = diagnostic('objectif-non-atteint', { genre: 'metrique', nom: (objsSrc.filter(function (q) { return (q.id || q.type) === o1.id; })[0] || {}).metrique || 'f1' }, o1.constat + '.', opt);
    }
    objs.forEach(function (o) { if (!o.ok) o.diagnostic = d; });
    void S;
    return verdict(objs, { diagnostic: echecs.length || fuites.length ? d : undefined, mesures: mesuresPubliques(r, cfg.rendu), fuites: fuites.map(function (f) { return { type: f.type, groupe: f.groupe }; }) });
  }

  var DEFAUTS_CAPACITE = { max_depth: null, min_samples_leaf: 1, C: 1, k: 5 };
  var CAPACITE = { arbre: ['max_depth', 'min_samples_leaf'], foret: ['max_depth', 'min_samples_leaf'], logistique: ['C'], knn: ['k'] };
  var METRIQUES_SEUIL = { f1: true, rappel: true, precision: true, accuracy: true };
  /* Sur- ou sous-apprentissage constaté sur une exécution : écart au-delà d'ecart-max ; ou un
   * vc-min manqué alors que l'apprentissage reste lui aussi sous l'objectif (+ marge). */
  function problemeCapacite(r, objsSrc, S, met) {
    var ecartO = objsSrc.filter(function (o) { return o.type === 'ecart-max'; })[0];
    var vcSous = objsSrc.filter(function (o) { return o.type === 'vc-min' && r.vc[met(o)].validation < o.valeur && r.vc[met(o)].entrainement < o.valeur + S.sous_marge; })[0];
    /* Un apprentissage lui-même sous l'objectif est un sous-apprentissage, même si l'écart
     * dépasse le plafond : le sur-apprentissage n'est retenu que s'il n'y a pas de sous. */
    var sur = !vcSous && (ecartO ? r.vc[met(ecartO)].entrainement - r.vc[met(ecartO)].validation > ecartO.valeur : false);
    return { sur: sur, sous: !!vcSous, objectif: vcSous || null };
  }
  /* Un seuil où le modèle, jugé sur ses sessions d'apprentissage, atteint tous les objectifs
   * vc-min (métriques dépendant du seuil) ; le plus proche du seuil actuel. null sinon. */
  function seuilAtteignable(r, config, ctx, objsSrc, met) {
    /* Les probabilités hors pli de la validation croisée de l'exercice (mêmes plis, même
     * graine) : ce sont celles qui jugent les objectifs vc-min (moyenne des plis). */
    var vcs = objsSrc.filter(function (o) { return o.type === 'vc-min'; });
    if (!vcs.length || !vcs.every(function (o) { return METRIQUES_SEUIL[met(o)]; })) return null;
    var plis = (r.vc && r.vc.plis) || [];
    if (!plis.length || !plis.every(function (p) { return p.probas; })) return null;
    var s0 = config.seuil === undefined || config.seuil === null ? 0.5 : config.seuil;
    var u = uniqueTrie([].concat.apply([], plis.map(function (p) { return p.probas; })));
    var cands = [u[0] - 1e-9].concat(u.map(function (q, i) { return i + 1 < u.length ? (q + u[i + 1]) / 2 : q; }));
    var best = null;
    cands.forEach(function (c) {
      var ok = vcs.every(function (o) {
        var k = NOMS_METRIQUES[met(o)];
        return mean(plis.map(function (p) { return scores(p.y, p.probas.map(function (q) { return classer(q, c); }))[k]; })) >= o.valeur;
      });
      if (ok && (best === null || Math.abs(c - s0) < Math.abs(best - s0))) best = c;
    });
    if (best === null) return null;
    return { seuil: best, cote: best < s0 ? 'trop-haut' : 'trop-bas' };
  }

  function evaluerReglage(ex, cfg, ctx) {
    var opt = ctx.opt, S = seuilsDe(ex), objsSrc = ex.objectifs || [];
    var kvc = (objsSrc.filter(function (o) { return o.k; })[0] || {}).k || 5;
    var run = executerExercice(ex, cfg, ctx, kvc);
    if (run.erreur) {
      /* Une catégorie du test (ou d'une session jugée) absente de l'entraînement : erreur de
       * scikit-learn (OneHotEncoder, handle_unknown="error"). `inconnues: ignorer` sur la
       * transformation applique handle_unknown="ignore". */
      var de = diagnostic('categorie-inconnue', { rang: 0, colonne: run.erreur.colonne }, run.erreur.message, opt);
      return verdict(objsSrc.map(function (o) { return objectif(o, false, 'le pipeline échoue', de); }), { diagnostic: de });
    }
    var r = run.res, m = cfg.modele || {};
    var met = function (o) { return o.metrique || 'f1'; };
    var objs = objsSrc.map(function (o) {
      switch (o.type) {
        case 'vc-min': { var v = r.vc[met(o)].validation; return objectif(o, v >= o.valeur, met(o) + ' en validation croisée : ' + v.toFixed(3).replace(".", ",")); }
        case 'ecart-max': { var e = r.vc[met(o)].entrainement - r.vc[met(o)].validation; return objectif(o, e <= o.valeur, 'écart entre apprentissage et validation : ' + e.toFixed(3).replace(".", ",")); }
        case 'test-min': {
          if (!cfg.rendu) return objectif(o, false, 'pas encore rendu : le test caché n\'a pas été consulté');
          /* Un test consulté plus d'une fois a servi à choisir : son score n'est plus une mesure. */
          if ((cfg.consultations_test || 0) > 1) return objectif(o, false, 'test caché consulté ' + cfg.consultations_test + ' fois');
          var v3 = r.test[NOMS_METRIQUES[met(o)]]; return objectif(o, v3 >= o.valeur, met(o) + ' sur le test caché : ' + v3.toFixed(3).replace(".", ","));
        }
        case 'explicable': {
          var ok = m.type === 'logistique' || (m.type === 'arbre' && (o.profondeur_max === undefined || (m.max_depth !== null && m.max_depth !== undefined && m.max_depth <= o.profondeur_max)));
          return objectif(o, ok, ok ? 'modèle lisible' : 'modèle trop gros pour être lu');
        }
        case 'frontiere-forme': { var ok2 = o.forme === 'lineaire' ? m.type === 'logistique' : m.type !== 'logistique'; return objectif(o, ok2, ok2 ? 'le modèle peut tracer cette forme' : 'le modèle ne peut pas tracer cette forme'); }
        default: throw erreur('objectif inconnu pour reglage : ' + o.type);
      }
    });
    if ((cfg.consultations_test || 0) > 1 && !objs.some(function (o) { return o.type === 'test-min'; }))
      objs.push({ id: 'consultations', type: 'consultations', ok: false, constat: 'test caché consulté ' + cfg.consultations_test + ' fois', diagnostic: null });
    var echecs = objs.filter(function (o) { return !o.ok; }), d = null;
    if (echecs.length || (cfg.consultations_test || 0) > 1) {
      var t = jeu(run.config.donnees.jeu, ctx.jeux);
      var B = construire(t, r.rangs.entrainement, run.config.colonnes, run.config.transformations);
      var prep = (cfg.preparation || []).map(function (p) { return typeof p === 'string' ? p : p.type; }).filter(function (p) { return p && p !== 'aucune'; });
      if ((cfg.consultations_test || 0) > 1) d = diagnostic('test-reutilise', { etape: 'reglage', jeu: 'test' }, 'Le test caché a été consulté ' + cfg.consultations_test + ' fois.', opt);
      if (!d && SENSIBLES[m.type] && !prep.length && rapportEchelle(B.X) > S.ratio_echelle)
        d = diagnostic('echelle', { phase: 'preparation' }, 'Les colonnes ont des écarts-types qui vont du simple au ' + Math.round(rapportEchelle(B.X)) + ' sans mise à l\'échelle.', opt);
      if (!d && prep.indexOf('minmax') >= 0) {
        var Z = ajusterPreparation(cfg.preparation, B.X).X;
        for (var j = 0; j < Z[0].length && !d; j++) {
          var col = Z.map(function (rr) { return rr[j]; });
          var iqr = quantile(col, 0.75) - quantile(col, 0.25);
          if (iqr < S.minmax_iqr) d = diagnostic('scaler-fragile', { rang: prep.indexOf('minmax') }, 'Après le MinMax, la moitié centrale d\'une colonne tient dans moins de ' + pct(S.minmax_iqr) + ' de l\'intervalle.', opt);
        }
      }
      if (!d && echecs.some(function (o) { return o.type === 'frontiere-forme'; }))
        d = diagnostic('forme-de-frontiere', { modele: m.type, nom: 'modele' }, 'Le modèle choisi ne trace qu\'une droite.', opt);
      if (!d && cfg.scoring === 'accuracy')
        d = diagnostic('accuracy-desequilibre', { nom: 'accuracy' }, 'Le réglage est choisi sur l\'accuracy, qu\'un modèle « toujours humain » atteint presque.', opt);
      if (!d && echecs.some(function (o) { return o.type === 'explicable'; }))
        d = diagnostic('non-explicable', { nom: 'modele' }, 'Le modèle retenu ne s\'explique pas en une phrase.', opt);
      var ecartO = objsSrc.filter(function (o) { return o.type === 'ecart-max'; })[0];
      var mt = ecartO ? met(ecartO) : 'f1';
      var ecart = r.vc[mt].entrainement - r.vc[mt].validation;
      var pb = problemeCapacite(r, objsSrc, S, met);
      var sur = pb.sur, sous = pb.sous, vcSous = pb.objectif;
      /* Réglage de capacité désigné : seulement un réglage que l'exercice laisse modifier.
       * Arbre ou forêt sur-appris avec max_depth fixé : min_samples_leaf d'abord. Aucun
       * réglage de capacité modifiable : pas de diagnostic de capacité. */
      /* …et dont la palette, si l'exercice en a une, offre une valeur dans le sens voulu :
       * plus contrainte pour un sur-apprentissage, moins contrainte pour un sous-apprentissage. */
      var palH = (ex.palette && ex.palette.hyper) || {};
      var dansLeSens = function (n) {
        var vals = palH[n];
        if (!Array.isArray(vals) || !(sur || sous)) return true;
        var num = function (v) { return v === null || v === undefined ? Infinity : +v; };
        var cur = num(m[n] !== undefined ? m[n] : DEFAUTS_CAPACITE[n]);
        var plusContraint = function (v) { return (n === 'min_samples_leaf' || n === 'k') ? num(v) > cur : num(v) < cur; };
        return vals.some(function (v) { return num(v) !== cur && (sur ? plusContraint(v) : !plusContraint(v)); });
      };
      var caps = (CAPACITE[m.type] || []).filter(function (n) { return autorise('modele.' + n, ex.modifiable) && dansLeSens(n); });
      var profondeurFixee = m.max_depth !== null && m.max_depth !== undefined;
      /* Arbre ou forêt : sur-appris avec max_depth fixé, ou sous-appris sans max_depth (seul
       * min_samples_leaf contraint alors), c'est min_samples_leaf qui est désigné. */
      if ((m.type === 'arbre' || m.type === 'foret') && caps.indexOf('min_samples_leaf') >= 0 && ((sur && profondeurFixee) || (sous && !profondeurFixee))) caps = ['min_samples_leaf'];
      var cap = caps[0] || null;
      if (!cap) { sur = false; sous = false; }
      /* sens-de-c : seulement si C a bougé dans le mauvais sens par rapport au problème du
       * départ (C monte depuis un sur-apprentissage, ou descend depuis un sous-apprentissage).
       * Descendre trop loin depuis un sur-apprentissage donne un sous-apprentissage. */
      if (!d && m.type === 'logistique' && ex.depart && ex.depart.modele && ex.depart.modele.C !== undefined && m.C !== undefined && m.C !== ex.depart.modele.C) {
        var c0 = ex.depart.modele.C, run0 = executerExercice(ex, configuration(ex, null).config, ctx, kvc);
        var pb0 = run0.erreur ? { sur: false, sous: false } : problemeCapacite(run0.res, objsSrc, S, met);
        var faux = (m.C > c0 && (pb0.sur || (sur && !pb0.sous))) || (m.C < c0 && (pb0.sous || (sous && !pb0.sur)));
        if (faux && (sur || sous)) d = diagnostic('sens-de-c', { modele: 'logistique', nom: 'C' }, 'C a bougé dans le sens qui aggrave le problème du départ.', opt);
      }
      if (!d && sur) d = diagnostic('surapprentissage', { modele: m.type, nom: cap, sens: 'trop-libre' }, 'Écart de ' + ecart.toFixed(3).replace(".", ",") + ' entre apprentissage et validation.', opt);
      /* Seuil de décision : seuil modifiable, un objectif vc-min manqué, et un seuil existe où
       * les probabilités hors pli de la validation croisée tiennent tous les vc-min : c'est le
       * seuil qui est mal placé (ENGINE.md §4). */
      var vcManque = objsSrc.filter(function (o) { return o.type === 'vc-min' && r.vc[met(o)].validation < o.valeur; })[0];
      if (!d && vcManque && autorise('seuil', ex.modifiable)) {
        var ds = seuilAtteignable(r, run.config, ctx, objsSrc, met);
        if (ds) d = diagnostic('seuil-compromis', { curseur: 'seuil', cote: ds.cote }, 'En validation croisée, un seuil ' + (ds.cote === 'trop-haut' ? 'plus bas' : 'plus haut') + ' tient les objectifs.', Object.assign({}, opt, { variante: ds.cote === 'trop-haut' ? 1 : 0 }));
      }
      if (!d && sous) d = diagnostic('sousapprentissage', { modele: m.type, nom: cap, sens: 'trop-contraint' }, 'Le score reste bas même sur les sessions apprises.', opt);
      if (!d && echecs.length) {
        var o1 = echecs[0], src1 = objsSrc.filter(function (q) { return (q.id || q.type) === o1.id; })[0] || {};
        d = o1.type === 'test-min' && !cfg.rendu ? diagnostic('objectif-non-atteint', { genre: 'protocole', etape: 'evaluation-finale' }, 'Il reste à rendre : le test caché ne se consulte qu\'une fois.', opt)
          : diagnostic('objectif-non-atteint', { nom: met(src1) }, o1.constat + '.', opt);
      }
    }
    objs.forEach(function (o) { if (!o.ok) o.diagnostic = d; });
    return verdict(objs, { diagnostic: d || undefined, mesures: mesuresPubliques(r, cfg.rendu) });
  }

  /* ---- Type « protocole » ----------------------------------------------------------- */
  /* Plis affichés du protocole : stratifiés ou au hasard (mélangés, graine) ; « temporel » :
   * k blocs contigus dans l'ordre de `debut` (KFold sans mélange sur les sessions triées),
   * comme le découpage temporel du calcul (passé d'un côté, avenir de l'autre). */
  function plisProtocole(t, rangs, y, p) {
    if (p.decoupage === 'temporel') {
      var ord = argsortStable(rangs.map(function (r) { return t.lignes[r][t.index.debut]; }));
      var f0 = plisKFold(ord.length, p.k, { melange: false }), out = new Array(ord.length);
      ord.forEach(function (i, pos) { out[i] = f0[pos]; });
      return out;
    }
    return p.decoupage === 'stratifie' ? plisStratifies(y, p.k, { melange: true, graine: p.graine }) : plisKFold(y.length, p.k, { melange: true, graine: p.graine });
  }
  function evaluerProtocole(ex, cfg, ctx) {
    var opt = ctx.opt, S = seuilsDe(ex), p = Object.assign({ decoupage: 'stratifie', k: 5, graine: 0, fit_preparation: 'pli', reglage_sur: 'validation', evaluation_sur: 'test', consultations_test: 1, reequilibrage: 'aucun' }, cfg.protocole || {});
    var d0 = ex.donnees || {}, t = jeu(d0.jeu || 'botgen', ctx.jeux);
    var rangs = selection(t, { semaines: d0.semaines || [1], jours: d0.jours, echantillon: d0.echantillon });
    var y = rangs.map(function (r) { return t.lignes[r][t.index.est_bot]; });
    var cv = plisProtocole(t, rangs, y, p);
    var botsPli = new Array(p.k).fill(0), nPli = new Array(p.k).fill(0);
    cv.forEach(function (f, i) { botsPli[f] += y[i]; nPli[f]++; });
    var partsPli = botsPli.map(function (b, i) { return b / nPli[i]; }), partGlob = sum(y) / y.length;
    var fleches = [
      { etape: 'pretraitement', apprend_sur: p.fit_preparation === 'tout' ? 'tout' : p.fit_preparation === 'entrainement' ? 'entrainement' : 'pli' },
      { etape: 'reglage', juge_sur: p.reglage_sur },
      { etape: 'evaluation-finale', juge_sur: p.evaluation_sur }
    ];
    /* Régler sur les sessions apprises, ou annoncer le score final sur la validation qui a
     * servi au réglage : fautes du catalogue (programme §2.2). */
    var regleSurApprises = p.reglage_sur === 'entrainement';
    var finaleSurValidation = p.evaluation_sur === 'validation' && p.reglage_sur === 'validation';
    var contamine = regleSurApprises || finaleSurValidation || p.fit_preparation === 'tout' || (p.fit_preparation === 'entrainement' && p.k > 1 && cfg.preparation && cfg.preparation.length > 0 && p.validation !== false) || p.reglage_sur === 'test' || p.evaluation_sur === 'entrainement' || p.consultations_test > 1 || p.reequilibrage === 'test' || p.reequilibrage === 'tout';
    var objs = (ex.objectifs || []).map(function (o) {
      switch (o.type) {
        case 'sans-contamination': return objectif(o, !contamine, contamine ? 'une donnée de jugement a servi à apprendre ou à choisir' : 'aucune contamination');
        case 'plis-avec-bots': { var vide = botsPli.filter(function (b) { return b === 0; }).length; return objectif(o, vide === 0, vide ? vide + ' pli(s) sans aucun bot' : 'chaque pli contient des bots'); }
        case 'fidele-au-deploiement': { var ok = o.deploiement === 'futur' ? p.decoupage === 'temporel' : p.decoupage === 'groupe'; return objectif(o, ok, ok ? 'le découpage imite le déploiement' : 'le découpage ne ressemble pas au déploiement'); }
        case 'estimation-honnete': {
          var ann = annonceProtocole(ex, cfg, p, t, rangs, ctx), ecart = Math.abs(ann.annonce - ann.reel);
          return objectif(o, ecart <= o.tolerance, 'score annoncé ' + ann.annonce.toFixed(3).replace(".", ",") + ', score réel ' + ann.reel.toFixed(3).replace(".", ","));
        }
        default: throw erreur('objectif inconnu pour protocole : ' + o.type);
      }
    });
    if ((regleSurApprises || finaleSurValidation) && !objs.some(function (o) { return o.type === 'sans-contamination'; }))
      objs.push({ id: 'protocole', type: 'protocole', ok: false, constat: regleSurApprises ? 'le réglage est jugé sur les sessions apprises' : 'le score final est mesuré sur la validation du réglage', diagnostic: null });
    var echecs = objs.filter(function (o) { return !o.ok; }), d = null;
    if (echecs.length) {
      if (p.evaluation_sur === 'entrainement') d = diagnostic('evalue-sur-entrainement', { etape: 'evaluation-finale', jeu: 'entrainement' }, 'Le score annoncé est mesuré sur les sessions apprises.', opt);
      else if (regleSurApprises) d = diagnostic('evalue-sur-entrainement', { etape: 'reglage', jeu: 'entrainement' }, 'Le réglage est choisi en jugeant sur les sessions apprises.', opt);
      else if (finaleSurValidation) d = diagnostic('test-reutilise', { etape: 'evaluation-finale', jeu: 'validation' }, 'Le score final est mesuré sur la validation qui a servi à choisir le réglage.', opt);
      else if (p.reglage_sur === 'test' || p.consultations_test > 1) d = diagnostic('test-reutilise', { etape: 'reglage', jeu: 'test' }, 'Le test a servi à choisir un réglage.', opt);
      else if (p.fit_preparation === 'tout' || (p.fit_preparation === 'entrainement' && contamine)) d = diagnostic('fuite-pretraitement', { etape: 'pretraitement' }, 'La préparation apprend ses paramètres sur des sessions qui servent ensuite à juger.', opt);
      else if (p.reequilibrage === 'test' || p.reequilibrage === 'tout') d = diagnostic('test-reequilibre', { etape: 'evaluation-finale' }, 'Le jeu de jugement a été rééquilibré.', opt);
      else if (p.decoupage !== 'stratifie' && (botsPli.some(function (b) { return b === 0; }) || Math.max.apply(null, partsPli.map(function (q) { return Math.abs(q - partGlob) / partGlob; })) > S.ecart_stratification))
        d = diagnostic('sans-stratification', { etape: 'stratification' }, 'La part de bots varie de ' + pct(Math.min.apply(null, partsPli)) + ' à ' + pct(Math.max.apply(null, partsPli)) + ' selon le pli.', opt);
      else {
        var fid = (ex.objectifs || []).filter(function (o) { return o.type === 'fidele-au-deploiement'; })[0];
        if (fid && fid.deploiement === 'futur' && p.decoupage !== 'temporel') d = diagnostic('decoupage-hasard-temps', { etape: 'decoupage' }, 'Le découpage mélange le passé et l\'avenir.', opt);
        else if (fid && fid.deploiement === 'nouveaux-utilisateurs' && p.decoupage !== 'groupe') d = diagnostic('groupe-des-deux-cotes', { etape: 'decoupage' }, 'Des sessions d\'un même groupe sont des deux côtés.', opt);
        else d = diagnostic('objectif-non-atteint', { genre: 'protocole', etape: 'evaluation-finale' }, echecs[0].constat + '.', opt);
      }
    }
    objs.forEach(function (o) { if (!o.ok) o.diagnostic = d; });
    return verdict(objs, { diagnostic: d || undefined, fleches: fleches, mesures: { bots_par_pli: botsPli, sessions_par_pli: nPli } });
  }
  /* Score annoncé par le protocole (son jeu d'évaluation) et score réel (données futures). */
  function annonceProtocole(ex, cfg, p, t, rangs, ctx) {
    var cols = cfg.colonnes || MESURES, mspec = Object.assign({ random_state: 0 }, cfg.modele || { type: 'arbre', max_depth: 4 });
    var yAll = valeursColonne(t, 'est_bot'), dec;
    if (p.decoupage === 'temporel') { var dts = rangs.map(function (r) { return t.lignes[r][t.index.debut]; }); var dt = decoupeTemporelle(dts, 0.3); dec = { entrainement: dt.entrainement.map(function (i) { return rangs[i]; }), test: dt.test.map(function (i) { return rangs[i]; }) }; }
    else dec = decouper(t, rangs, { part: 0.3, graine: p.graine || 42, stratifie: p.decoupage === 'stratifie' });
    var B = construire(t, dec.entrainement, cols), m = entrainer(mspec, B.X, dec.entrainement.map(function (r) { return yAll[r]; }));
    var jugeRangs = p.evaluation_sur === 'entrainement' ? dec.entrainement : dec.test;
    var met = (ex.objectifs.filter(function (o) { return o.metrique; })[0] || {}).metrique || 'f1';
    var annonce = metrique(met, jugeRangs.map(function (r) { return yAll[r]; }), predire(m, construire(t, jugeRangs, cols).X));
    var fut = selection(t, ex.donnees.futur || { semaines: [2] });
    var reel = metrique(met, fut.map(function (r) { return yAll[r]; }), predire(m, construire(t, fut, cols).X));
    return { annonce: annonce, reel: reel };
  }

  /* ---- Type « clustering » ---------------------------------------------------------- */
  function isole(labels, cible) {
    var parGroupe = {}, nCible = 0;
    labels.forEach(function (l, i) { if (l < 0) return; parGroupe[l] = parGroupe[l] || [0, 0]; parGroupe[l][0]++; if (cible[i]) parGroupe[l][1]++; });
    cible.forEach(function (c) { if (c) nCible++; });
    var best = { id: null, couverture: 0, purete: 0, taille: 0 };
    Object.keys(parGroupe).forEach(function (k) {
      var g = parGroupe[k], cov = nCible ? g[1] / nCible : 0;
      if (cov > best.couverture || (cov === best.couverture && g[1] / g[0] > best.purete)) best = { id: +k, couverture: cov, purete: g[1] / g[0], taille: g[0] };
    });
    return best;
  }
  function donneesClustering(ex, cfg, ctx) {
    var d0 = ex.donnees || {}, t = jeu(d0.jeu || 'botgen', ctx.jeux);
    var rangs = selection(t, { semaines: d0.semaines || [2], jours: d0.jours, echantillon: d0.echantillon });
    var c = Object.assign({ algo: 'kmeans', k: 3, eps: 0.5, min_samples: 5, mise_echelle: 'standard', colonnes: MESURES }, cfg.clustering || {});
    var B = construire(t, rangs, c.colonnes);
    var norm = c.mise_echelle === true ? 'standard' : (c.mise_echelle || 'aucune');
    var X = norm !== 'aucune' && norm !== false ? ajusterPreparation([norm], B.X).X : B.X;
    return { t: t, rangs: rangs, c: c, X: X, brut: B.X, norm: norm };
  }
  /* Grilles d'essai des diagnostics de DBSCAN, quand l'exercice n'a pas de palette. */
  var GRILLE_EPS = [0.02, 0.03, 0.05, 0.07, 0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.7, 1, 1.5];
  var GRILLE_MIN_SAMPLES = [2, 3, 5, 10, 20, 30, 45];
  function lancerClustering(c, X) {
    return c.algo === 'dbscan' ? dbscan(X, c).labels : kmeans(X, { k: c.k, init: c.init, graine: c.graine || 0 }).labels;
  }
  function evaluerClustering(ex, cfg, ctx) {
    var opt = ctx.opt, S = seuilsDe(ex), D = donneesClustering(ex, cfg, ctx), c = D.c;
    var labels = lancerClustering(c, D.X);
    var prof = valeursColonne(D.t, 'profil'), y = valeursColonne(D.t, 'est_bot');
    var et = cfg.etiquetage || null;
    var tailles = {};
    labels.forEach(function (l) { tailles[l] = (tailles[l] || 0) + 1; });
    /* On ne peut pas examiner plus de sessions que le ou les groupes étiquetés n'en comptent. */
    if (et && et.cluster !== undefined && et.cluster !== null && et.examinees) {
      var dispo = [].concat(et.cluster).reduce(function (a, g) { return a + (tailles[g] || 0); }, 0);
      if (et.examinees > dispo) et = Object.assign({}, et, { examinees: dispo });
    }
    var objs = (ex.objectifs || []).map(function (o) {
      switch (o.type) {
        case 'isole-profil': {
          var b = isole(labels, D.rangs.map(function (r) { return prof[r] === o.profil; }));
          var ok = b.couverture >= o.couverture_min && b.purete >= o.purete_min;
          return Object.assign(objectif(o, ok, ok ? 'un groupe isole le profil cherché' : 'aucun groupe n\'isole le profil cherché'), { _b: b });
        }
        case 'bruit-max': { var nb = labels.filter(function (l) { return l === -1; }).length / labels.length; return objectif(o, nb <= o.part, pct(nb) + ' des points en bruit'); }
        case 'verifie-avant-etiquette': {
          /* Examiner tout un groupe plus petit que n vaut un examen complet. */
          var n = et ? et.examinees || 0 : 0, dispoV = et && et.cluster !== undefined && et.cluster !== null ? [].concat(et.cluster).reduce(function (a, g) { return a + (tailles[g] || 0); }, 0) : 0;
          return objectif(o, !!et && dispoV > 0 && n >= Math.min(o.n, dispoV), et ? n + ' sessions examinées avant l\'étiquetage' : 'aucun groupe étiqueté');
        }
        case 'detecte-nouveaux': {
          var dn = detecteNouveaux(ex, cfg, D, labels, o, ctx);
          return Object.assign(objectif(o, dn.rappel >= o.rappel_min, dn.constat), { _dn: dn });
        }
        case 'etiquette-pure': {
          /* Part d'humains (ni est_bot, ni profil bot_*) dans chaque groupe étiqueté bot ; le
           * pire groupe décide. */
          var gs = et && et.cluster !== undefined && et.cluster !== null ? [].concat(et.cluster) : [];
          if (!gs.length) return objectif(o, false, 'aucun groupe étiqueté');
          var pire = null;
          gs.forEach(function (g) {
            var mb = D.rangs.filter(function (r, i) { return labels[i] === g; });
            var h = mb.length ? mb.filter(function (r) { return y[r] !== 1 && !/^bot_/.test(prof[r]); }).length / mb.length : 0;
            if (!pire || h > pire.part) pire = { id: g, part: h, taille: mb.length };
          });
          return Object.assign(objectif(o, pire.part <= o.part_max, pire.taille ? 'le groupe étiqueté le moins pur compte ' + pct(pire.part) + ' d\'humains' : 'le groupe étiqueté est vide'), { _pire: pire });
        }
        default: throw erreur('objectif inconnu pour clustering : ' + o.type);
      }
    });
    var echecs = objs.filter(function (o) { return !o.ok; }), d = null;
    if (echecs.length || (cfg.mesure_sur === 'etiquetees')) {
      if ((!D.norm || D.norm === 'aucune') && rapportEchelle(D.brut) > S.ratio_echelle)
        d = diagnostic('sans-mise-echelle', { phase: 'preparation' }, 'Les colonnes gardent leurs unités : la plus étalée décide de toutes les distances.', opt);
      /* Réglages des groupes (ENGINE.md §4) : un diagnostic ne désigne qu'un réglage
       * modifiable, et seulement s'il existe une valeur de ce réglage qui tient les objectifs
       * de groupes (isole-profil, bruit-max), les autres réglages restant tels quels. Sinon le
       * levier remonte : la mise à l'échelle, puis l'algorithme. */
      var iso = objs.filter(function (o) { return o.type === 'isole-profil' && !o.ok; })[0];
      var bruitKo = objs.some(function (o) { return o.type === 'bruit-max' && !o.ok; });
      var regl = function (n) { return autorise('clustering.' + n, ex.modifiable); };
      if (!d && (iso || bruitKo)) {
        var srcIso = ex.objectifs.filter(function (o) { return o.type === 'isole-profil'; })[0];
        var srcBruit = ex.objectifs.filter(function (o) { return o.type === 'bruit-max'; })[0];
        var tient = function (over) {
          var D2 = donneesClustering(ex, Object.assign({}, cfg, { clustering: Object.assign({}, cfg.clustering || {}, over) }), ctx);
          var l2 = lancerClustering(D2.c, D2.X);
          if (srcBruit && l2.filter(function (l) { return l === -1; }).length / l2.length > srcBruit.part) return false;
          if (!srcIso) return true;
          var b3 = isole(l2, D2.rangs.map(function (r) { return prof[r] === srcIso.profil; }));
          return b3.couverture >= srcIso.couverture_min && b3.purete >= srcIso.purete_min;
        };
        var hyper = (ex.palette && ex.palette.hyper) || {};
        var grilleEps = hyper.eps || GRILLE_EPS, grilleMs = hyper.min_samples || GRILLE_MIN_SAMPLES;
        if (c.algo === 'kmeans' && iso && srcIso && regl('k')) {
          var cible = D.rangs.map(function (r) { return prof[r] === srcIso.profil; }), trouve = false;
          for (var k = 2; k <= S.k_max && !trouve; k++) {
            var b2 = isole(kmeans(D.X, { k: k, graine: c.graine || 0 }).labels, cible);
            if (b2.couverture >= srcIso.couverture_min && b2.purete >= srcIso.purete_min) trouve = true;
          }
          var b = iso._b;
          if (trouve) d = diagnostic('k-inadapte', { modele: 'kmeans', nom: 'k', sens: b.couverture >= srcIso.couverture_min ? 'trop-contraint' : 'trop-libre' }, 'Le groupe le plus riche en profil cherché compte ' + b.taille + ' sessions.', Object.assign({}, opt, { variante: b.couverture >= srcIso.couverture_min ? 0 : 1 }));
          else if (regl('algo')) d = diagnostic('algo-inadapte', { modele: 'kmeans', nom: 'modele' }, 'Pour chaque k essayé, le groupe le plus riche en profil cherché reste mélangé.', opt);
        }
        if (c.algo === 'dbscan') {
          var bruit = labels.filter(function (l) { return l === -1; }).length / labels.length;
          if (regl('eps') && grilleEps.some(function (e) { return tient({ eps: e }); })) {
            var bb = iso ? iso._b : null, contraint = !bb || bb.couverture < srcIso.couverture_min;
            d = diagnostic('eps-densite', { modele: 'dbscan', nom: 'eps', sens: contraint ? 'trop-contraint' : 'trop-libre' }, contraint ? pct(bruit) + ' des points sont du bruit.' : 'Le groupe trouvé compte ' + bb.taille + ' sessions.', Object.assign({}, opt, { variante: contraint ? 0 : 1 }));
          } else if (regl('min_samples')) {
            var epsEssai = regl('eps') ? grilleEps : [c.eps];
            var msOk = grilleMs.filter(function (m) { return epsEssai.some(function (e) { return tient({ eps: e, min_samples: m }); }); });
            if (msOk.length) d = diagnostic('eps-densite', { modele: 'dbscan', nom: 'min_samples', sens: c.min_samples > Math.max.apply(null, msOk) ? 'trop-contraint' : 'trop-libre' }, pct(bruit) + ' des points sont du bruit ; il faut ' + c.min_samples + ' voisins pour former un groupe.', Object.assign({}, opt, { variante: 2 }));
          }
        }
        if (!d && regl('mise_echelle')) {
          var autre = ['standard', 'minmax', 'aucune'].filter(function (n) { return n !== D.norm && tient({ mise_echelle: n }); })[0];
          if (autre) d = D.norm === 'aucune' ? diagnostic('sans-mise-echelle', { phase: 'preparation' }, 'Les colonnes gardent leurs unités : la plus étalée décide de toutes les distances.', opt)
            : D.norm === 'minmax' ? diagnostic('scaler-fragile', { phase: 'preparation' }, 'Après le MinMax, quelques sessions extrêmes fixent l\'échelle et les autres se tassent.', opt)
            : diagnostic('echelle', { phase: 'preparation' }, 'Avec cette mise à l\'échelle, les groupes ne séparent pas le profil cherché.', opt);
        }
        if (!d && regl('algo') && c.algo === 'kmeans' && tient({ algo: 'dbscan' }))
          d = diagnostic('algo-inadapte', { modele: 'kmeans', nom: 'modele' }, 'Avec k-means, le groupe le plus riche en profil cherché reste mélangé.', opt);
      }
      var impur = objs.filter(function (o) { return o.type === 'etiquette-pure' && !o.ok && o._pire; })[0];
      if (!d && impur) d = diagnostic('cluster-impur', { id: impur._pire.id }, 'Le groupe étiqueté contient ' + pct(impur._pire.part) + ' d\'humains.', opt);
      if (!d && et && et.cluster !== undefined && et.cluster !== null && !Array.isArray(et.cluster)) {
        var membres = labels.map(function (l, i) { return l === et.cluster ? i : -1; }).filter(function (i) { return i >= 0; });
        var pur = membres.length ? membres.filter(function (i) { return y[D.rangs[i]] === 1 || /^bot_/.test(prof[D.rangs[i]]); }).length / membres.length : 0;
        var verif = ex.objectifs.filter(function (o) { return o.type === 'verifie-avant-etiquette'; })[0];
        var puretemin = (ex.objectifs.filter(function (o) { return o.purete_min !== undefined; })[0] || {}).purete_min || 0.9;
        if (pur < puretemin || (verif && (et.examinees || 0) < Math.min(verif.n, membres.length)))
          d = diagnostic('cluster-impur', { id: et.cluster }, pur < puretemin ? 'Le groupe étiqueté contient ' + pct(1 - pur) + ' d\'humains.' : 'Le groupe a été étiqueté sans examen suffisant.', opt);
      }
      if (!d && cfg.mesure_sur === 'etiquetees') d = diagnostic('mesure-sur-etiquetes', { etape: 'evaluation-finale' }, 'La détection est mesurée sur les sessions étiquetées.', opt);
      if (!d && echecs.length) d = diagnostic('objectif-non-atteint', { genre: 'cluster', id: null }, echecs[0].constat + '.', opt);
    }
    objs.forEach(function (o) { if (!o.ok) o.diagnostic = d; delete o._b; delete o._dn; delete o._pire; });
    var bruitN = labels.filter(function (l) { return l === -1; }).length;
    var ok = objs.length > 0 && objs.every(function (o) { return o.ok; }) && !(cfg.mesure_sur === 'etiquetees');
    var v = verdict(objs, { diagnostic: d || undefined, mesures: { groupes: Object.keys(tailles).filter(function (k) { return k !== '-1'; }).map(function (k) { return { id: +k, taille: tailles[k] }; }), bruit: bruitN } });
    v.ok = ok && !d;
    return v;
  }
  /* Boucle de labellisation (scénario 03) : les premières sessions du groupe étiqueté (moitié
   * inférieure, ordre d'arrivée) rejoignent la semaine 1 comme bots ; le modèle réentraîné est
   * jugé sur les sessions du profil non étiquetées (ou sur les étiquetées si mesure_sur). */
  function detecteNouveaux(ex, cfg, D, labels, o, ctx) {
    var et = cfg.etiquetage;
    if (!et || et.cluster === undefined || et.cluster === null) return { rappel: 0, constat: 'aucun groupe étiqueté' };
    var prof = valeursColonne(D.t, 'profil');
    var membres = labels.map(function (l, i) { return l === et.cluster ? D.rangs[i] : -1; }).filter(function (r) { return r >= 0; });
    var nEt = et.n_etiquetees !== undefined ? et.n_etiquetees : Math.floor(membres.length / 2);
    var etiq = membres.slice(0, nEt);
    var tE = jeu('semaine1', ctx.jeux), cols = cfg.colonnes_modele || MESURES;
    var B1 = construire(tE, range(tE.lignes.length), cols), B2 = construire(D.t, etiq, cols);
    var X = B1.X.concat(B2.X), y = valeursColonne(tE, 'est_bot').concat(etiq.map(function () { return 1; }));
    var m = entrainer(Object.assign({ type: 'foret', n_estimators: 200, min_samples_leaf: 3, random_state: 0 }, cfg.modele || {}), X, y);
    var dejaVu = {}; etiq.forEach(function (r) { dejaVu[r] = true; });
    var juge = cfg.mesure_sur === 'etiquetees' ? etiq : D.rangs.filter(function (r) { return prof[r] === o.profil && !dejaVu[r]; });
    if (!juge.length) return { rappel: 0, constat: 'aucune session à juger' };
    var p = predire(m, construire(D.t, juge, cols).X), att = sum(p);
    return { rappel: att / juge.length, attrapes: att, juges: juge.length, constat: att + ' sessions du profil attrapées sur ' + juge.length };
  }

  /* ---- Type « surveillance » -------------------------------------------------------- */
  function evaluerSurveillance(ex, cfg, ctx) {
    var opt = ctx.opt, d0 = ex.donnees || {};
    var t = jeu(d0.jeu || 'botgen', ctx.jeux);
    var refJ = d0.reference || [2, 5], jours = valeursColonne(t, 'jour'), y = valeursColonne(t, 'est_bot');
    var cols = cfg.colonnes || MESURES.concat(['regularite']);
    var mspec = Object.assign({ type: 'foret', n_estimators: 200, min_samples_leaf: 3, random_state: 0 }, cfg.modele || {});
    var s1 = filtrer(t, { semaines: [1] });
    var cle = JSON.stringify([d0.jeu, cols, mspec]);
    var cacheS = ctx._cacheSurv || (ctx._cacheSurv = {});
    var m = cacheS[cle] || (cacheS[cle] = entrainer(mspec, construire(t, s1, cols).X, s1.map(function (r) { return y[r]; })));
    var refRangs = filtrer(t, { jours: refJ });
    var lesJours = uniqueTrie(jours).filter(function (j) { return j > refJ[1]; });
    var parJour = {};
    range(t.lignes.length).forEach(function (r) { (parJour[jours[r]] = parJour[jours[r]] || []).push(r); });
    var predRef = predire(m, construire(t, refRangs, cols).X), partRef = sum(predRef) / predRef.length;
    var rappelRef = scores(refRangs.map(function (r) { return y[r]; }), predRef).rappel;
    var retard = d0.retard_etiquettes === undefined ? 3 : d0.retard_etiquettes;
    var info = {};
    lesJours.forEach(function (j) {
      var rr = parJour[j], p = predire(m, construire(t, rr, cols).X), s = scores(rr.map(function (r) { return y[r]; }), p);
      info[j] = { jour: j, sessions: rr.length, part_bot: sum(p) / p.length, rappel: s.rappel };
    });
    function signal(rg, j) {
      var rr = parJour[j], fen = rg.fenetre || 1;
      if (fen > 1) { rr = []; for (var q = j - fen + 1; q <= j; q++) if (parJour[q] && q > refJ[1]) rr = rr.concat(parJour[q]); }
      if (rg.signal === 'part-bot') { var pb = sum(predire(m, construire(t, rr, cols).X)) / rr.length; return Math.abs(pb - partRef) / partRef; }
      if (rg.signal === 'rappel-retarde') { var jj = j - retard; if (!info[jj]) return null; return rappelRef - info[jj].rappel; }
      var v = valeursColonne(t, rg.signal), a = refRangs.map(function (r) { return v[r]; }), b = rr.map(function (r) { return v[r]; });
      if (rg.statistique === 'ks') return ks(a, b).statistique;
      if (rg.statistique === 'variation') { var ma = median(a); return Math.abs(median(b) - ma) / Math.abs(ma || 1); }
      return psi(a, b, rg.tranches || 10);
    }
    var regles = cfg.regles_alerte || [];
    var tableau = regles.map(function (rg) { var o = {}; lesJours.forEach(function (j) { o[j] = signal(rg, j); }); return o; });
    function sonne(i, j) { var v = tableau[i][j]; return v !== null && v !== undefined && v > regles[i].seuil; }
    function dansJours(j, js) { return js.length === 2 && js[0] <= js[1] && !(js.length > 2) ? j >= js[0] && j <= js[1] : js.indexOf(j) >= 0; }
    function joursDe(js) { return lesJours.filter(function (j) { return dansJours(j, js); }); }
    var retrain = null;
    var objs = (ex.objectifs || []).map(function (o) {
      switch (o.type) {
        case 'alerte-en': { var js = joursDe(o.jours), ok = js.some(function (j) { return regles.some(function (rg, i) { return sonne(i, j); }); }); return objectif(o, ok, ok ? 'une alerte sonne sur ces jours' : 'aucune alerte sur ces jours'); }
        case 'silence-en': { var js2 = joursDe(o.jours), bruit = js2.filter(function (j) { return regles.some(function (rg, i) { return sonne(i, j); }); }); return objectif(o, bruit.length === 0, bruit.length ? 'alerte sur ' + bruit.length + ' jour(s) témoin(s)' : 'silence sur les jours témoins'); }
        case 'rappel-retrouve': {
          retrain = retrain || reentrainer(ex, cfg, t, cols, mspec, ctx);
          var rr = filtrer(t, { jours: o.jours }), ok3 = false, txt = 'pas de réentraînement';
          if (retrain.modele) { var s = scores(rr.map(function (r) { return y[r]; }), predire(retrain.modele, construire(t, rr, cols).X)); ok3 = s.rappel >= o.valeur && !retrain.chevauche; txt = 'rappel après réentraînement : ' + pct(s.rappel); }
          return Object.assign(objectif(o, ok3, txt), { _r: retrain });
        }
        case 'compare-avant-promotion': {
          var pr = cfg.promotion || {};
          /* Avec une règle écrite, toute décision (garder compris) exige la comparaison faite
           * par le script : le moteur ne la fait pas à sa place. */
          var comparee = pr.comparaison === true && pr.sur !== 'entrainement';
          var ok4 = comparee || (pr.decision !== 'promouvoir' && !o.regle);
          if (!ok4 || !o.regle) return objectif(o, ok4, ok4 ? 'promotion décidée sur une comparaison' : (pr.decision === 'promouvoir' ? 'promotion sans comparaison' : 'décision prise sans comparaison'));
          /* Règle écrite d'avance (ENGINE.md §4) : la décision doit suivre la règle, appliquée
           * aux deux modèles jugés sur les jours de jugement ; une dérogation signée autorise
           * la promotion contre la règle. */
          retrain = retrain || reentrainer(ex, cfg, t, cols, mspec, ctx);
          var cmp = comparerPromotion(o, retrain, t, cols, m, y);
          if (!cmp) return Object.assign(objectif(o, false, 'aucun candidat à comparer'), { _cmp: null });
          var attendu = cmp.promouvoir ? 'promouvoir' : 'garder';
          var ok5 = pr.decision === attendu || (pr.decision === 'promouvoir' && pr.derogation === true);
          return Object.assign(objectif(o, ok5, 'la règle dit « ' + attendu + ' », décision : « ' + (pr.decision || 'aucune') + ' »'), { _cmp: cmp });
        }
        case 'retour-possible': return objectif(o, cfg.conserve_precedent === true, cfg.conserve_precedent ? 'artefact précédent conservé' : 'artefact précédent supprimé');
        default: throw erreur('objectif inconnu pour surveillance : ' + o.type);
      }
    });
    var echecs = objs.filter(function (o) { return !o.ok; }), d = null;
    if (echecs.length) {
      var o1 = echecs[0], src = ex.objectifs.filter(function (q) { return (q.id || q.type) === o1.id; })[0];
      var alerteO = ex.objectifs.filter(function (q) { return q.type === 'alerte-en'; })[0], silenceO = ex.objectifs.filter(function (q) { return q.type === 'silence-en'; })[0];
      var temoins = silenceO ? joursDe(silenceO.jours) : [], cibles = alerteO ? joursDe(alerteO.jours) : [];
      /* Règles d'alerte (ENGINE.md §4) : un diagnostic ne désigne qu'une règle existante et
       * un champ modifiable (sauf l'ajout d'une règle, si la liste est modifiable). */
      var champOk = function (i, ch) { return autorise('regles_alerte.' + i + '.' + ch, ex.modifiable); };
      var semaine1 = {};
      filtrer(t, { semaines: [1] }).forEach(function (r) { semaine1[jours[r]] = true; });
      /* Une variante de la règle i tient-elle les objectifs d'alerte et de silence ? */
      var tientRegle = function (i, rg2) {
        var son = function (k, j) { if (k !== i) return sonne(k, j); var v = signal(rg2, j); return v !== null && v !== undefined && v > rg2.seuil; };
        var r1 = !temoins.some(function (j) { return regles.some(function (rg, k) { return son(k, j); }); });
        var r2 = !cibles.length || cibles.some(function (j) { return regles.some(function (rg, k) { return son(k, j); }); });
        return r1 && r2;
      };
      var seuilsCandidats = function (i) {
        /* Un seuil ne se règle que sur un signal mesuré chaque jour témoin : sans cela, rien ne
         * dit ce qui est normal (p. ex. le rappel retardé, sans étiquettes ces jours-là). */
        if (temoins.some(function (j) { return tableau[i][j] === null || tableau[i][j] === undefined; })) return [];
        var v = uniqueTrie(temoins.concat(cibles).map(function (j) { return tableau[i][j]; }).filter(function (x) { return x !== null && x !== undefined; }));
        return v.map(function (x, k) { return k + 1 < v.length ? (x + v[k + 1]) / 2 : x * 0.99; });
      };
      if (o1.type === 'silence-en') {
        var i0 = regles.findIndex(function (rg, i) { return temoins.some(function (j) { return sonne(i, j); }); });
        /* Sonner un jour de la semaine 1 (rien n'a changé) : du bruit, seuil trop bas. Sonner
         * seulement sur une dérive de semaine 2 qui n'abîme pas le modèle : faux positif. */
        var bruitT = temoins.some(function (j) { return semaine1[j] && sonne(i0, j); });
        if (bruitT && champOk(i0, 'seuil')) d = diagnostic('seuil-alerte', { rang: i0, champ: 'seuil', sens: 'trop-bas' }, 'La règle ' + (i0 + 1) + ' sonne sur des jours où rien n\'a changé.', opt);
        else if (champOk(i0, 'signal')) d = diagnostic('alerte-faux-positif', { rang: i0, champ: 'colonne' }, 'La règle ' + (i0 + 1) + ' réagit à une dérive qui n\'abîme pas le modèle.', opt);
        else if (champOk(i0, 'seuil')) d = diagnostic('seuil-alerte', { rang: i0, champ: 'seuil', sens: 'trop-bas' }, 'La règle ' + (i0 + 1) + ' sonne sur des jours où le modèle va bien.', opt);
      } else if (o1.type === 'alerte-en') {
        var trouveS = regles.findIndex(function (rg, i) { return champOk(i, 'seuil') && seuilsCandidats(i).some(function (sv) { return tientRegle(i, Object.assign({}, rg, { seuil: sv })); }); });
        var trouveF = trouveS >= 0 ? -1 : regles.findIndex(function (rg, i) { return champOk(i, 'fenetre') && [1, 2, 3, 5, 7].some(function (f) { return f !== (rg.fenetre || 1) && tientRegle(i, Object.assign({}, rg, { fenetre: f })); }); });
        var iSig = regles.findIndex(function (rg, i) { return champOk(i, 'signal'); });
        if (trouveS >= 0) d = diagnostic('seuil-alerte', { rang: trouveS, champ: 'seuil', sens: 'trop-haut' }, 'La règle ' + (trouveS + 1) + ' ne sonne pas les jours où le modèle laisse passer plus de bots.', Object.assign({}, opt, { variante: 1 }));
        else if (trouveF >= 0) d = diagnostic('alerte-muette', { rang: trouveF, champ: 'fenetre' }, 'La règle ' + (trouveF + 1) + ' moyenne son signal sur ' + (regles[trouveF].fenetre || 1) + ' jours : le jour du changement est mélangé aux jours d\'avant.', Object.assign({}, opt, { variante: 1 }));
        else if (autorise('regles_alerte.' + regles.length, ex.modifiable)) d = diagnostic('alerte-muette', { rang: regles.length, champ: 'colonne' }, 'Aucune règle ne sonne les jours où le modèle laisse passer plus de bots.', opt);
        else if (iSig >= 0) d = diagnostic('alerte-muette', { rang: iSig, champ: 'colonne' }, 'Le signal de la règle ' + (iSig + 1) + ' ne bouge pas les jours où le modèle laisse passer plus de bots.', opt);
      } else if (o1.type === 'rappel-retrouve') {
        var rt = retrain || {};
        d = rt.chevauche ? diagnostic('fenetre-reentrainement', { etape: 'decoupage', jeu: 'semaine:2' }, 'La fenêtre de réentraînement contient des jours de jugement.', Object.assign({}, opt, { variante: 1 }))
          : diagnostic('fenetre-reentrainement', { etape: 'decoupage', jeu: 'semaine:2' }, rt.modele ? 'Le modèle réentraîné n\'a pas vu le nouveau comportement.' : 'Aucun réentraînement.', opt);
        void src;
      } else if (o1.type === 'compare-avant-promotion' && o1._cmp) {
        var cp = o1._cmp;
        d = diagnostic('promotion-contre-regle', { etape: 'evaluation-finale', champ: 'decision' }, 'Sur les jours de jugement, le candidat a un F1 de ' + cp.candidat.f1.toFixed(3).replace(".", ",") + ' et bloque ' + cp.candidat.fp + ' sessions humaines ; le modèle en place, ' + cp.en_place.f1.toFixed(3).replace(".", ",") + ' et ' + cp.en_place.fp + '.', opt);
      } else if (o1.type === 'compare-avant-promotion' && !((cfg.promotion || {}).comparaison === true && (cfg.promotion || {}).sur !== 'entrainement')) d = diagnostic('promotion-sans-comparaison', { etape: 'evaluation-finale' }, (cfg.promotion || {}).comparaison === true ? 'La comparaison porte sur des données que le nouveau modèle a apprises.' : (cfg.promotion || {}).decision === 'promouvoir' ? 'Le nouveau modèle a été promu sans comparaison.' : 'La décision a été prise sans comparer les deux modèles.', opt);
      else if (o1.type === 'compare-avant-promotion') d = diagnostic('fenetre-reentrainement', { etape: 'decoupage', jeu: 'semaine:2' }, 'Aucun réentraînement : il n\'y a pas de candidat à comparer.', opt);
      else if (o1.type === 'retour-possible') d = diagnostic('sans-retour-arriere', { champ: 'version' }, 'L\'artefact précédent n\'est pas conservé.', opt);
    }
    objs.forEach(function (o) { if (!o.ok) o.diagnostic = d; delete o._r; delete o._cmp; });
    return verdict(objs, {
      diagnostic: d || undefined,
      mesures: { reference: { part_bot: partRef, rappel: rappelRef }, jours: lesJours.map(function (j) { var o = Object.assign({}, info[j]); o.signaux = regles.map(function (rg, i) { return tableau[i][j]; }); o.sonnent = regles.map(function (rg, i) { return sonne(i, j); }); o.alerte = o.sonnent.some(Boolean); return o; }) }
    });
  }
  /* Comparaison de promotion : modèle en place et candidat réentraîné jugés sur o.jours.
   * Règle stricte : meilleur F1 et pas plus de sessions humaines bloquées. Règle budget :
   * meilleur F1 et part d'humains bloqués ≤ part_max. */
  function comparerPromotion(o, retrain, t, cols, m, y) {
    if (!retrain || !retrain.modele || retrain.chevauche) return null;
    var rr = filtrer(t, { jours: o.jours || [12, 15] }), yy = rr.map(function (r) { return y[r]; }), X = construire(t, rr, cols).X;
    var bilan = function (mod) { var s = scores(yy, predire(mod, X)); return { f1: s.f1, fp: s.fp, part_bloques: s.part_bloques }; };
    var a = bilan(m), b = bilan(retrain.modele);
    var regle = o.regle || {}, mieux = b.f1 > a.f1;
    var promouvoir = regle.type === 'budget' ? mieux && b.part_bloques <= regle.part_max : mieux && b.fp <= a.fp;
    return { en_place: a, candidat: b, promouvoir: promouvoir };
  }
  function reentrainer(ex, cfg, t, cols, mspec, ctx) {
    var re = cfg.reentrainement;
    if (!re || !re.fenetre) return { modele: null };
    var fen = [].concat(re.fenetre);
    var rangs = [];
    fen.forEach(function (f) { rangs = rangs.concat(filtrer(t, { semaines: f.semaines, jours: f.jours })); });
    rangs = uniqueTrie(rangs);
    var juge = (ex.objectifs || []).filter(function (o) { return o.type === 'rappel-retrouve'; })[0];
    var jj = juge ? filtrer(t, { jours: juge.jours }) : [];
    var setJ = {}; jj.forEach(function (r) { setJ[r] = true; });
    var chevauche = rangs.some(function (r) { return setJ[r]; });
    var y = valeursColonne(t, 'est_bot');
    var m = entrainer(mspec, construire(t, rangs, cols).X, rangs.map(function (r) { return y[r]; }));
    return { modele: m, chevauche: chevauche, n: rangs.length };
  }

  /* ---- Type « deploiement » --------------------------------------------------------- */
  /* Table relevée dans le labo (mlops-donnees.md §4.9, scénarios 07 et 08) : modèle sérialisé
   * avec la version d'entraînement, chargé dans l'environnement de service. */
  var COMPATIBILITE = [
    { entrainement: '1.9.1', service: { 'scikit-learn': '1.9.1', numpy: '2.5.5', python: '3.12.16' }, issue: 'ok', avertissements: 0, predictions: 'identiques', journal: ['sessions classées bot : 129 (référence : 129)'] },
    { entrainement: '1.9.1', service: { 'scikit-learn': '1.6.1', numpy: '2.5.5', python: '3.12.16' }, issue: 'avertissement', avertissements: 202, predictions: 'identiques',
      journal: ['avertissement InconsistentVersionWarning (émis 201 fois) :', '  Trying to unpickle estimator DecisionTreeClassifier from version 1.9.1 when using version 1.6.1. This might lead to breaking code or invalid results. Use at your own risk.', 'avertissement InconsistentVersionWarning (émis 1 fois) :', '  Trying to unpickle estimator RandomForestClassifier from version 1.9.1 when using version 1.6.1. This might lead to breaking code or invalid results. Use at your own risk.', 'sessions classées bot : 129 (référence : 129)', 'décisions différentes : 0 sur 3000'] },
    { entrainement: '1.9.1', service: { 'scikit-learn': '1.2.2', numpy: '1.24.4', python: '3.11.18' }, issue: 'erreur', avertissements: 0, predictions: 'aucune', journal: ['ÉCHEC : ModuleNotFoundError: No module named \'numpy._core\''] },
    { entrainement: '1.9.1', service: { 'scikit-learn': '1.2.2', numpy: '1.26.4', python: '3.11.18' }, issue: 'erreur', avertissements: 0, predictions: 'aucune', journal: ['ÉCHEC : ValueError: node array from the pickle has an incompatible dtype:'] },
    { entrainement: '1.6.1', service: { 'scikit-learn': '1.9.1', numpy: '2.5.5', python: '3.12.16' }, issue: 'avertissement', avertissements: 202, predictions: 'identiques',
      journal: ['avertissement InconsistentVersionWarning (émis 201 fois) :', '  Trying to unpickle estimator DecisionTreeClassifier from version 1.6.1 when using version 1.9.1. This might lead to breaking code or invalid results. Use at your own risk.', 'avertissement InconsistentVersionWarning (émis 1 fois) :', '  Trying to unpickle estimator RandomForestClassifier from version 1.6.1 when using version 1.9.1. This might lead to breaking code or invalid results. Use at your own risk.', 'sessions classées bot : 129 (référence : 129)'] },
    { entrainement: '1.6.1', service: { 'scikit-learn': '1.6.1', numpy: '2.5.5', python: '3.12.16' }, issue: 'ok', avertissements: 0, predictions: 'identiques', journal: ['sessions classées bot : 129 (référence : 129)'] }
  ];
  function chargement(table, ent, serv) {
    var e = (table || COMPATIBILITE).filter(function (x) {
      return x.entrainement === ent['scikit-learn'] && x.service['scikit-learn'] === serv['scikit-learn'] && x.service.numpy === serv.numpy && x.service.python === serv.python;
    })[0];
    return e || null;
  }
  /* Relevé du labo (service sans schéma, `predire(s: dict)`, requête sans nb_requetes) :
   * HTTP 500 et KeyError dans le journal, aucune prédiction. */
  function schemaConstat(ex) {
    var o = (ex.objectifs || []).filter(function (q) { return q.type === 'refuse-mal-forme'; })[0] || {};
    var champ = (String(o.requete || '').match(/sans le champ (\w+)/) || [])[1] || 'nb_requetes';
    return 'Sans schéma, la requête incomplète fait planter le service (500 Internal Server Error, KeyError: \'' + champ + '\' dans le journal) au lieu d\'être refusée.';
  }
  function evaluerDeploiement(ex, cfg, ctx) {
    var opt = ctx.opt;
    var ent = cfg.entrainement || {}, serv = cfg.service || {};
    var charge = chargement(ex.table, ent, serv);
    if (!charge) throw erreur('combinaison de versions non relevée dans le labo : entraînement ' + ent['scikit-learn'] + ', service ' + JSON.stringify(serv));
    var preds = predictionsService(ex, cfg, ctx, charge);
    var objs = (ex.objectifs || []).map(function (o) {
      switch (o.type) {
        case 'charge-sans-avertissement': return objectif(o, charge.issue === 'ok', charge.issue === 'ok' ? 'chargement sans avertissement' : (charge.issue === 'erreur' ? 'le chargement échoue' : charge.avertissements + ' avertissements au chargement'));
        case 'memes-predictions': return objectif(o, preds.differences === 0 && !preds.erreurs, preds.erreurs ? preds.erreurs + ' requête(s) en erreur' : preds.differences + ' prédiction(s) différente(s) sur ' + preds.n);
        case 'refuse-mal-forme': return objectif(o, serv.schema === true, serv.schema === true ? 'requête refusée (422)' : 'requête incomplète : 500 Internal Server Error au lieu d\'un refus');
        case 'reconstructible': { var ok = /@sha256:[0-9a-f]{6,}/.test(String(serv.image || '')) && ent.graine !== null && ent.graine !== undefined; return objectif(o, ok, ok ? 'image épinglée et graine fixée' : 'reconstruction non garantie'); }
        case 'retour-possible': return objectif(o, cfg.artefact_precedent === true, cfg.artefact_precedent ? 'artefact précédent conservé' : 'artefact précédent supprimé');
        default: throw erreur('objectif inconnu pour deploiement : ' + o.type);
      }
    });
    var echecs = objs.filter(function (o) { return !o.ok; }), d = null;
    if (echecs.length) {
      var diff = ['python', 'scikit-learn', 'numpy'].filter(function (k) { return ent[k] !== undefined && serv[k] !== undefined && ent[k] !== serv[k]; });
      var types = echecs.map(function (o) { return o.type; });
      if (diff.length && (types.indexOf('charge-sans-avertissement') >= 0 || (types.indexOf('memes-predictions') >= 0 && charge.issue === 'erreur'))) d = diagnostic('versions-differentes', { champ: 'versions' }, charge.issue === 'erreur' ? 'Le chargement du modèle échoue sur le service.' : 'Le chargement du modèle produit ' + charge.avertissements + ' avertissements sur le service.', opt);
      else if (types.indexOf('reconstructible') >= 0 && !/@sha256:/.test(String(serv.image || ''))) d = diagnostic('base-non-epinglee', { champ: 'image' }, 'L\'image de base est désignée par une étiquette.', opt);
      else if ((types.indexOf('reconstructible') >= 0 || types.indexOf('memes-predictions') >= 0) && (ent.graine === null || ent.graine === undefined) && preds.graine) d = diagnostic('graine-absente', { champ: 'graine' }, 'Deux entraînements donnent ' + preds.graine + ' prédiction(s) différente(s).', opt);
      else if (types.indexOf('reconstructible') >= 0 && (ent.graine === null || ent.graine === undefined)) d = diagnostic('graine-absente', { champ: 'graine' }, 'La graine n\'est pas fixée.', opt);
      else if (types.indexOf('memes-predictions') >= 0 && preds.erreurs) d = diagnostic('categorie-inconnue', { rang: 0 }, 'Une requête porte une catégorie absente de l\'entraînement.', opt);
      else if (types.indexOf('memes-predictions') >= 0 && cfg.artefact !== 'pipeline') d = diagnostic('pipeline-incomplet', { champ: 'pipeline' }, preds.differences + ' prédiction(s) du service diffèrent de l\'entraînement.', opt);
      else if (types.indexOf('refuse-mal-forme') >= 0) d = diagnostic('schema-absent', { champ: 'schema' }, schemaConstat(ex), opt);
      else if (types.indexOf('retour-possible') >= 0) d = diagnostic('sans-retour-arriere', { champ: 'version' }, 'L\'artefact précédent n\'est pas conservé.', opt);
      else d = diagnostic('objectif-non-atteint', { genre: 'artefact', champ: 'pipeline' }, echecs[0].constat + '.', opt);
    }
    objs.forEach(function (o) { if (!o.ok) o.diagnostic = d; });
    /* La ligne « sessions classées bot » de la table vient de l'artefact relevé au labo (la
     * forêt, graine fixée, sans préparation) : elle n'est recopiée que pour cet artefact. */
    var releve = (!cfg.modele || cfg.modele.type === 'foret') && !(cfg.preparation && cfg.preparation.length) && ent.graine !== null && ent.graine !== undefined;
    var journal = charge.journal.filter(function (l) { return releve || !/^sessions classées bot/.test(l); });
    return verdict(objs, { diagnostic: d || undefined, journal: journal, chargement: { issue: charge.issue, avertissements: charge.avertissements }, mesures: preds });
  }
  /* Prédictions du service sur les requêtes de l'exercice : modèle logistique entraîné sur la
   * semaine 1 (colonnes et préparation de cfg), comparé à l'entraînement. */
  function predictionsService(ex, cfg, ctx, charge) {
    var t = jeu('semaine1', ctx.jeux), t2 = jeu('semaine2', ctx.jeux);
    var cols = cfg.colonnes || MESURES, trans = cfg.transformations || [];
    var y = valeursColonne(t, 'est_bot');
    var B = construire(t, range(t.lignes.length), cols, trans), prep = cfg.preparation && cfg.preparation.length ? ajusterPreparation(cfg.preparation, B.X).params : null;
    var spec = Object.assign({ type: 'logistique', C: 1, random_state: 0 }, cfg.modele || {});
    var m = entrainer(spec, prep ? appliquerPreparation(prep, B.X) : B.X, y);
    var reqs = ex.requetes || range(300).map(function (i) { return { rang: i * 10 }; });
    var n = 0, diff = 0, err = 0;
    reqs.forEach(function (q) {
      var ligne = t2.lignes[q.rang].slice();
      Object.keys(q).forEach(function (k) { if (k !== 'rang' && t2.index[k] !== undefined) ligne[t2.index[k]] = q[k]; });
      var tt = { colonnes: t2.colonnes, index: t2.index, lignes: [ligne] };
      var Xr;
      try { Xr = construire(tt, [0], cols, trans.map(function (tr) { return tr.type === 'one-hot' ? Object.assign({}, tr, { inconnues: (cfg.encodeur && cfg.encodeur.inconnues) || tr.inconnues || 'erreur' }) : tr; }), B.encodeurs).X; }
      catch (e) { if (e.code === 'categorie-inconnue') { err++; return; } throw e; }
      if (q.inconnue) { n++; return; }   /* la requête inconnue doit seulement ne pas échouer */
      n++;
      if (charge.issue === 'erreur') { err++; return; }
      var ref = predire(m, prep ? appliquerPreparation(prep, Xr) : Xr)[0];
      var svc = cfg.artefact === 'pipeline' || !prep ? ref : predire(m, Xr)[0];
      if (svc !== ref) diff++;
    });
    var out = { n: n, differences: diff, erreurs: err };
    var ent = cfg.entrainement || {};
    if (ent.graine === null || ent.graine === undefined) {
      /* Deux entraînements sans graine : deux tirages différents (graines 1 et 2 du moteur). */
      var f1 = entrainer({ type: 'foret', n_estimators: 20, random_state: 1 }, B.X, y), f2 = entrainer({ type: 'foret', n_estimators: 20, random_state: 2 }, B.X, y);
      var X2 = construire(t2, range(t2.lignes.length), cols, trans, B.encodeurs).X;
      var p1 = predire(f1, X2), p2 = predire(f2, X2);
      out.graine = p1.filter(function (v, i) { return v !== p2[i]; }).length;
    }
    return out;
  }

  /* ---- Type « ordre » ----------------------------------------------------------------- */
  function evaluerOrdre(ex, reponse, ctx) {
    var ids = Array.isArray(reponse) ? reponse : (reponse && reponse.ordre) || (ex.elements || []).map(function (e) { return e.id || e; });
    var faux = [];
    var groupes = ex.groupes_libres || [];
    ids.forEach(function (id, i) {
      var emp = ex.empreintes && ex.empreintes[String(i)];
      if (!emp) return;
      var ok = ctx.core && ctx.core.empreinte(ctx.moduleId, ex.id, String(i), id) === emp;
      if (!ok && groupes.length) ok = groupes.some(function (g) { return g.indexOf(id) >= 0 && g.some(function (autre) { return ctx.core.empreinte(ctx.moduleId, ex.id, String(i), autre) === emp; }); });
      if (!ok) faux.push(i);
    });
    var o = { id: 'ordre', type: 'ordre', ok: faux.length === 0, constat: faux.length ? faux.length + ' élément(s) mal placé(s)' : 'ordre juste' };
    if (faux.length) o.diagnostic = diagnostic('ordre-faux', { rangs: faux }, o.constat + '.', ctx.opt);
    o.positions = faux;
    return verdict([o]);
  }

  /* ---- Type « calcul » ---------------------------------------------------------------- */
  function evaluerCalcul(ex, reponse, ctx) {
    var objs = (ex.champs || []).map(function (c) {
      var r = verifierChamp(c, reponse ? reponse[c.id] : undefined, ctx);
      return { id: c.id, type: 'champ', ok: r.ok, vide: !!r.vide, constat: r.ok ? 'juste' : (r.vide ? 'vide' : 'faux'), diagnostic: r.ok ? null : r.diagnostic };
    });
    var v = verdict(objs);
    var faux = objs.filter(function (o) { return !o.ok && !o.vide; })[0], vide = objs.filter(function (o) { return o.vide; })[0];
    v.diagnostic = faux ? faux.diagnostic : (vide ? vide.diagnostic : undefined);
    return v;
  }

  var TYPES = {
    calcul: { evaluer: evaluerCalcul, brut: true },
    ordre: { evaluer: evaluerOrdre, brut: true },
    seuil: { evaluer: evaluerSeuil },
    'selection-features': { evaluer: evaluerSelection },
    reglage: { evaluer: evaluerReglage },
    protocole: { evaluer: evaluerProtocole },
    clustering: { evaluer: evaluerClustering },
    surveillance: { evaluer: evaluerSurveillance },
    deploiement: { evaluer: evaluerDeploiement }
  };
  var OBJECTIFS = {
    seuil: ['attrape-min', 'bloque-max', 'erreurs-max', 'precision-min', 'rappel-min', 'f1-min', 'choisi-sur'],
    'selection-features': ['score-min', 'sans-fuite', 'colonnes-max', 'tient-sur'],
    reglage: ['vc-min', 'ecart-max', 'test-min', 'explicable', 'frontiere-forme'],
    protocole: ['sans-contamination', 'fidele-au-deploiement', 'estimation-honnete', 'plis-avec-bots'],
    clustering: ['isole-profil', 'bruit-max', 'verifie-avant-etiquette', 'detecte-nouveaux', 'etiquette-pure'],
    surveillance: ['alerte-en', 'silence-en', 'rappel-retrouve', 'compare-avant-promotion', 'retour-possible'],
    deploiement: ['charge-sans-avertissement', 'memes-predictions', 'refuse-mal-forme', 'reconstructible', 'retour-possible']
  };
  var QUESTIONS = ['metrique', 'case-matrice', 'sigmoide', 'somme-ponderee', 'distance', 'standardiser', 'minmax', 'psi', 'ks', 'prediction', 'libre'];

  /* evaluate(exercice publié, réponse | null, { moduleId, core, jeux }) → verdict. */
  function evaluate(ex, reponse, ctx) {
    ctx = ctx || {};
    var T = TYPES[ex.type];
    if (!T) throw erreur('type d\'exercice inconnu : ' + ex.type);
    var c = { ex: ex, moduleId: ctx.moduleId, core: ctx.core, jeux: ctx.jeux, opt: { indices: isObj(ex.indices) ? ex.indices : null } };
    if (T.brut) {
      var vb = T.evaluer(ex, reponse, c);
      vb.lint = [];
      return vb;
    }
    var cf = configuration(ex, reponse);
    if (cf.interdits.length) {
      var d = diagnostic('modif-interdite', { id: cf.interdits[0] }, 'Le réglage « ' + cf.interdits[0] + ' » n\'est pas modifiable dans cet exercice.', c.opt);
      return { ok: false, objectifs: [{ id: 'modifiable', type: 'modifiable', ok: false, constat: 'modification interdite', diagnostic: d }], lint: [], diagnostic: d };
    }
    var lints = lint(cf.config, { exercice: ex, jeux: ctx.jeux });
    var bloquant = lints.filter(function (l) { return l.gravite === 'erreur'; })[0];
    if (bloquant) {
      var d2 = diagnostic('objectif-non-atteint', bloquant.ou || { genre: 'champ', id: bloquant.champ || 'configuration' }, bloquant.constat, c.opt);
      return { ok: false, objectifs: [{ id: 'lint', type: 'lint', ok: false, constat: bloquant.constat, diagnostic: d2 }], lint: lints, diagnostic: d2 };
    }
    var v = T.evaluer(ex, cf.config, c);
    v.lint = lints;
    /* Les champs de prédiction (champs) s'ajoutent aux objectifs de tout type. */
    if (ex.champs && ex.type !== 'calcul') {
      ex.champs.forEach(function (ch) {
        var r = verifierChamp(ch, reponse ? (reponse[ch.id] !== undefined ? reponse[ch.id] : (reponse.champs || {})[ch.id]) : undefined, c);
        v.objectifs.push({ id: ch.id, type: 'champ', ok: r.ok, constat: r.ok ? 'juste' : 'faux', diagnostic: r.ok ? null : r.diagnostic });
      });
      v.ok = v.objectifs.every(function (o) { return o.ok; });
      if (!v.diagnostic) { var f = v.objectifs.filter(function (o) { return !o.ok; })[0]; if (f) v.diagnostic = f.diagnostic; }
    }
    return v;
  }

  /* ---- Lint : incohérences repérées sans rien exécuter -------------------------------- */
  function lint(cfg, opt) {
    opt = opt || {};
    var out = [], ex = opt.exercice || {};
    var add = function (code, gravite, constat, ou) { out.push({ code: code, gravite: gravite, constat: constat, ou: ou }); };
    if (!isObj(cfg)) { add('ML_LINT_FORME', 'erreur', 'la configuration doit être un dictionnaire'); return out; }
    var t = null;
    try { t = jeu((ex.donnees && ex.donnees.jeu) || (cfg.donnees && cfg.donnees.jeu) || 'botgen', opt.jeux); } catch (e) { t = null; }
    var connues = t ? t.colonnes.concat(CONSTRUITES) : null;
    (cfg.colonnes || []).forEach(function (c) {
      if (c === 'profil' || c === 'est_bot') add('ML_LINT_VERITE', 'erreur', 'la colonne « ' + c + ' » est la vérité ou l\'étiquette : elle ne peut pas servir de variable', { genre: 'colonne', groupe: 'retenues' });
      else if (connues && connues.indexOf(c) < 0) add('ML_LINT_COLONNE', 'erreur', 'colonne inconnue : ' + c, { genre: 'colonne', groupe: 'retenues' });
    });
    (cfg.transformations || []).forEach(function (tr) {
      [tr.colonne, tr.a, tr.b].forEach(function (c) { if (c && connues && connues.indexOf(c) < 0) add('ML_LINT_COLONNE', 'erreur', 'colonne inconnue dans une transformation : ' + c, { genre: 'colonne', groupe: 'retenues' }); });
      if (['ratio', 'cyclique', 'one-hot', 'entier'].indexOf(tr.type) < 0) add('ML_LINT_TRANSFORMATION', 'erreur', 'transformation inconnue : ' + tr.type, { genre: 'pipeline', phase: 'preparation' });
    });
    (cfg.preparation || []).forEach(function (p, i) { var ty = typeof p === 'string' ? p : p.type; if (['standard', 'minmax', 'aucune'].indexOf(ty) < 0) add('ML_LINT_PREPARATION', 'erreur', 'étape de préparation inconnue : ' + ty, { genre: 'pipeline', rang: i }); });
    var m = cfg.modele;
    if (m) {
      if (['logistique', 'arbre', 'foret', 'knn', 'regles'].indexOf(m.type) < 0) add('ML_LINT_MODELE', 'erreur', 'modèle inconnu : ' + m.type, { genre: 'hyperparametre', nom: 'modele' });
      if (m.C !== undefined && !(m.C > 0)) add('ML_LINT_HYPER', 'erreur', 'C doit être strictement positif', { genre: 'hyperparametre', nom: 'C' });
      if (m.max_depth !== undefined && m.max_depth !== null && !(m.max_depth >= 1)) add('ML_LINT_HYPER', 'erreur', 'max_depth doit valoir au moins 1, ou null', { genre: 'hyperparametre', nom: 'max_depth' });
      if (m.min_samples_leaf !== undefined && !(m.min_samples_leaf >= 1)) add('ML_LINT_HYPER', 'erreur', 'min_samples_leaf doit valoir au moins 1', { genre: 'hyperparametre', nom: 'min_samples_leaf' });
      if (m.n_estimators !== undefined && !(m.n_estimators >= 1)) add('ML_LINT_HYPER', 'erreur', 'n_estimators doit valoir au moins 1', { genre: 'hyperparametre', nom: 'n_estimators' });
      if (m.k !== undefined && !(m.k >= 1)) add('ML_LINT_HYPER', 'erreur', 'k doit valoir au moins 1', { genre: 'hyperparametre', nom: 'k' });
      if (m.class_weight !== undefined && m.class_weight !== null && m.class_weight !== 'balanced' && m.class_weight !== 'balanced_subsample' && !isObj(m.class_weight)) add('ML_LINT_HYPER', 'erreur', 'class_weight inconnu', { genre: 'hyperparametre', nom: 'class_weight' });
      if (m.n_estimators > 500) add('ML_LINT_TAILLE', 'avertissement', 'plus de 500 arbres : le calcul sera lent dans le navigateur', { genre: 'hyperparametre', nom: 'n_estimators' });
    }
    (cfg.regles || []).forEach(function (r, i) {
      if (!SENS[r.sens]) add('ML_LINT_REGLE', 'erreur', 'sens de règle inconnu : ' + r.sens, { genre: 'seuil', curseur: 'regle:' + i });
      if (connues && connues.indexOf(r.colonne) < 0) add('ML_LINT_COLONNE', 'erreur', 'colonne inconnue dans la règle ' + (i + 1), { genre: 'seuil', curseur: 'regle:' + i });
      if (typeof r.seuil !== 'number' || !isFinite(r.seuil)) add('ML_LINT_REGLE', 'erreur', 'seuil non numérique dans la règle ' + (i + 1), { genre: 'seuil', curseur: 'regle:' + i });
    });
    if (cfg.seuil !== undefined && cfg.seuil !== null && !(cfg.seuil >= 0 && cfg.seuil <= 1)) add('ML_LINT_SEUIL', 'erreur', 'le seuil de probabilité doit être entre 0 et 1', { genre: 'seuil', curseur: 'seuil_probabilite' });
    if (cfg.seuil_probabilite !== undefined && !(cfg.seuil_probabilite >= 0 && cfg.seuil_probabilite <= 1)) add('ML_LINT_SEUIL', 'erreur', 'le seuil de probabilité doit être entre 0 et 1', { genre: 'seuil', curseur: 'seuil_probabilite' });
    var c = cfg.clustering;
    if (c) {
      if (['kmeans', 'dbscan'].indexOf(c.algo) < 0) add('ML_LINT_MODELE', 'erreur', 'algorithme de clustering inconnu : ' + c.algo, { genre: 'hyperparametre', nom: 'modele' });
      if (c.eps !== undefined && !(c.eps > 0)) add('ML_LINT_HYPER', 'erreur', 'eps doit être strictement positif', { genre: 'hyperparametre', nom: 'eps' });
      if (c.min_samples !== undefined && !(c.min_samples >= 1)) add('ML_LINT_HYPER', 'erreur', 'min_samples doit valoir au moins 1', { genre: 'hyperparametre', nom: 'min_samples' });
      if (c.k !== undefined && !(c.k >= 1 && c.k <= 50)) add('ML_LINT_HYPER', 'erreur', 'k doit être entre 1 et 50', { genre: 'hyperparametre', nom: 'k' });
    }
    (cfg.regles_alerte || []).forEach(function (r, i) {
      if (!(typeof r.seuil === 'number')) add('ML_LINT_ALERTE', 'erreur', 'seuil manquant dans la règle d\'alerte ' + (i + 1), { genre: 'regle-alerte', rang: i, champ: 'seuil' });
      if (['part-bot', 'rappel-retarde'].indexOf(r.signal) < 0 && connues && connues.indexOf(r.signal) < 0) add('ML_LINT_ALERTE', 'erreur', 'signal inconnu dans la règle d\'alerte ' + (i + 1), { genre: 'regle-alerte', rang: i, champ: 'colonne' });
      if (r.statistique && ['psi', 'ks', 'variation'].indexOf(r.statistique) < 0) add('ML_LINT_ALERTE', 'erreur', 'statistique inconnue dans la règle d\'alerte ' + (i + 1), { genre: 'regle-alerte', rang: i, champ: 'statistique' });
    });
    return out;
  }

  /* ---- Contrôle d'auteur : verifierModule ------------------------------------------- */
  function verifierModule(mod) {
    var err = [];
    (mod.exercices || []).forEach(function (ex) {
      var w = (ex.id || '?') + ' : ';
      if (!TYPES[ex.type]) { err.push(w + 'type d\'exercice inconnu « ' + ex.type + ' »'); return; }
      (ex.objectifs || []).forEach(function (o) {
        if (OBJECTIFS[ex.type] && OBJECTIFS[ex.type].indexOf(o.type) < 0) err.push(w + 'objectif « ' + o.type + ' » inconnu pour le type ' + ex.type);
      });
      if (!TYPES[ex.type].brut && !(ex.objectifs || []).length) err.push(w + 'aucun objectif');
      var ids = {};
      (ex.champs || []).forEach(function (c) {
        if (!c.id) err.push(w + 'champ sans id');
        else if (ids[c.id]) err.push(w + 'champ en double : ' + c.id);
        ids[c.id] = true;
        if (c.question && QUESTIONS.indexOf(c.question) < 0) err.push(w + 'question inconnue : ' + c.question);
        if (c.question && c.question !== 'libre') { try { attendu(c); } catch (e) { err.push(w + 'champ ' + c.id + ' : ' + e.message); } }
        if (c.question && c.question !== 'libre' && ex.solution && ex.solution[c.id] !== undefined) {
          try { var a = attendu(c), x = lireNombre(ex.solution[c.id]); if (typeof a.valeur === 'number' && !egalNombre(x, a.valeur, c.tolerance !== undefined ? c.tolerance : (TOLERANCES[c.question] || 0))) err.push(w + 'la solution du champ ' + c.id + ' ne correspond pas au calcul du moteur'); } catch (e2) { /* déjà signalé */ }
        }
      });
      if (ex.type === 'calcul' && !(ex.champs || []).length) err.push(w + 'exercice calcul sans champ');
      if (ex.type === 'ordre') {
        var els = (ex.elements || []).map(function (e) { return e.id || e; }), sol = ex.solution || [];
        if (els.slice().sort().join() !== sol.slice().sort().join()) err.push(w + 'la solution ne reprend pas exactement les éléments');
        if (els.join() === sol.join()) err.push(w + 'les éléments sont déjà affichés dans l\'ordre');
      }
      if (ex.type === 'deploiement' && ex.solution && ex.solution.modifications) {
        var cfg = fusion(ex.depart || {}, ex.solution.modifications);
        if (!chargement(ex.table, cfg.entrainement || {}, cfg.service || {})) err.push(w + 'combinaison de versions de la solution non relevée dans le labo');
      }
      if (ex.depart && !TYPES[ex.type].brut) lint(ex.depart, { exercice: ex }).filter(function (l) { return l.gravite === 'erreur'; }).forEach(function (l) { err.push(w + 'état de départ : ' + l.constat); });
    });
    return err;
  }

  ML.calc = { attendu: attendu, verifier: verifierChamp, lireNombre: lireNombre, tolerances: TOLERANCES };
  ML.exercise = {
    evaluate: evaluate, types: Object.keys(TYPES), objectifs: OBJECTIFS, questions: QUESTIONS,
    verifierModule: verifierModule, configuration: configuration, fusion: fusion, compatibilite: COMPATIBILITE,
    /* Pour l'oracle : les jeux nommés d'un exercice seuil, les données d'un exercice de
     * clustering, la configuration d'exécution d'un exercice de sélection ou de réglage. */
    internes: { jeuxSeuil: jeuxSeuil, donneesClustering: donneesClustering, configExecution: configExecution, analyseFuites: analyseFuites, colonnesRetenues: colonnesRetenues, seuilsDe: seuilsDe, probasSeuil: probasSeuil }
  };
  ML.lint = lint;

  return ML;
});
