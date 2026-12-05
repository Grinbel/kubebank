/* sysbank — rendu des scènes du domaine MLOps (contrat : CONTRIBUTING.md, « Une scène »).
 *
 * Le moteur (engine.js, window.MLSim) calcule tout : MLSim.scene.calculer(spec, jeux, etat)
 * rend ce qu'il faut dessiner. Ce fichier ne fait que dessiner (canvas 2D, ou HTML pour la
 * matrice et les barres) et gérer l'interaction : curseurs, bascules, révélation, liens entre
 * scènes, rotation de la vue 3D. Aucune bibliothèque, script classique (pas de module), pour
 * marcher aussi dans la page unique dist/sysbank.html ouverte en file://.
 *
 * Règle de la révélation (`revele`) : tant que le lecteur n'a pas appuyé, aucun chiffre tiré
 * des étiquettes ou des profils n'est affiché (comptes, scores, matrice, composition), ni la
 * couleur, la légende ou l'info-bulle qui trahirait la réponse.
 */
(function () {
  'use strict';
  var D = document;
  var ML = window.MLSim;

  /* ------------------------------------------------------------------ libellés, nombres */
  var COLONNES = {
    clics_par_min: 'clics par minute', intervalle_moyen_ms: 'intervalle moyen entre requêtes (ms)',
    intervalle_ecart_type_ms: 'écart-type des intervalles (ms)', linearite_souris: 'linéarité de la souris',
    nb_requetes: 'nombre de requêtes', regularite: 'régularité (écart-type / moyenne des intervalles)',
    session_id: 'numéro de session', heure: 'heure', jour: 'jour'
  };
  var PROFILS = {
    bureau: 'humain · bureau', gros_cliqueur: 'humain · gros cliqueur', tactile: 'humain · tactile',
    bot_rapide: 'bot rapide', bot_lent: 'bot lent', bot_furtif: 'bot furtif'
  };
  var ORDRE_PROFILS = ['bureau', 'gros_cliqueur', 'tactile', 'bot_rapide', 'bot_lent', 'bot_furtif'];
  var FORMES = ['rond', 'triangle', 'carre', 'losange', 'triangle-bas', 'croix', 'plus', 'etoile'];
  var NORMS = { aucune: 'valeurs brutes', standard: 'centrées-réduites', minmax: 'ramenées entre 0 et 1' };
  var COULEURS_LIB = { aucune: 'sans couleur', est_bot: 'étiquette', profil: 'profil' };
  var IMPORTANCES = {
    coefficients: 'coefficients (colonnes centrées-réduites)', impurete: 'importance par impureté',
    permutation: 'importance par permutation (baisse du F1 sur le test)'
  };
  var MODELES = { logistique: 'régression logistique', arbre: 'arbre de décision', foret: 'forêt aléatoire', knn: 'kNN' };

  function nomCol(c) { return COLONNES[c] || String(c).replace(/_/g, ' '); }
  var NF = {};
  /* Arrondi au pair le plus proche, comme les sorties du labo (Python) : 0,5625 → 56,2 %. */
  function ap(v, d) { return ML && ML.util && ML.util.arrondi ? ML.util.arrondi(v, d) : v; }
  function nf(v, d) {
    if (v === null || v === undefined || (typeof v === 'number' && !isFinite(v))) return '—';
    d = d === undefined ? 2 : d;
    var k = 'n' + d;
    if (!NF[k]) NF[k] = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: 0 });
    return NF[k].format(ap(v, d));
  }
  function nfx(v, d) { /* nombre de décimales fixe */
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var k = 'x' + d;
    if (!NF[k]) NF[k] = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d });
    return NF[k].format(ap(v, d));
  }
  function pct(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var k = 'p' + (d === undefined ? 1 : d);
    if (!NF[k]) NF[k] = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: d === undefined ? 1 : d, minimumFractionDigits: 0 });
    return NF[k].format(ap(v, (d === undefined ? 1 : d) + 2));
  }
  function pctx(v, d) { /* pourcentage à décimales fixes */
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var k = 'q' + d;
    if (!NF[k]) NF[k] = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: d, minimumFractionDigits: d });
    return NF[k].format(ap(v, d + 2));
  }
  function pval(p) {
    if (!isFinite(p)) return '—';
    if (p >= 0.001) return nfx(p, 3);
    if (p < 1e-300) return '< 10⁻³⁰⁰';
    var e = Math.floor(Math.log10(p)), m = p / Math.pow(10, e);
    var sup = String(e).replace(/-/g, '⁻').replace(/\d/g, function (c) { return '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c]; });
    return nf(m, 1) + ' × 10' + sup;
  }
  function valCurseur(v) { return v === null ? 'sans limite' : nf(v, 3); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function el(tag, attrs, html) {
    var e = D.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') e.className = attrs[k];
      else if (k === 'text') e.textContent = attrs[k];
      else if (attrs[k] !== null && attrs[k] !== undefined && attrs[k] !== false) e.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    });
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  /* ------------------------------------------------------------------ données de la page */
  var JEUX = null, JEUX_ERR = {};
  function jeux() {
    if (JEUX) return JEUX;
    JEUX = {};
    D.querySelectorAll('script.ml-data').forEach(function (s) {
      var nom = s.getAttribute('data-nom');
      try {
        var j = JSON.parse(s.textContent);
        try { JEUX[nom] = ML.donnees.table(j); } catch (e) { JEUX[nom] = j; }
      } catch (e) { JEUX_ERR[nom] = e.message; }
    });
    return JEUX;
  }
  function nomsJeux(spec) { return [].concat(spec.donnees || []).map(function (n) { return String(n).replace(/\.json$/, ''); }); }
  /* Valeur d'une colonne pour un rang de la table de la scène (jeux concaténés dans l'ordre,
   * comme le fait le moteur). */
  function lecteurColonne(spec, col) {
    var noms = nomsJeux(spec), J = jeux(), parts = [], off = 0;
    noms.forEach(function (n) {
      var t = J[n], v = null;
      try { v = ML.donnees.colonne(t, col); } catch (e) { v = null; }
      parts.push({ debut: off, v: v, n: t && t.lignes ? t.lignes.length : 0 });
      off += parts[parts.length - 1].n;
    });
    return function (r) {
      for (var i = parts.length - 1; i >= 0; i--) if (r >= parts[i].debut) return parts[i].v ? parts[i].v[r - parts[i].debut] : undefined;
      return undefined;
    };
  }

  /* ------------------------------------------------------------------ couleurs du thème */
  function lireTheme(root) {
    var cs = getComputedStyle(root), g = function (n) { return cs.getPropertyValue(n).trim(); };
    var t = {
      ink: g('--msc-ink'), ink2: g('--msc-ink2'), line: g('--msc-line'), grid: g('--msc-grid'), surface: g('--msc-surface'),
      neutre: g('--msc-neutre'), hum: g('--msc-hum'), bot: g('--msc-bot'), warn: g('--msc-warn'), acc: g('--msc-acc'),
      font: cs.fontFamily || 'sans-serif', p: {}, c: []
    };
    ORDRE_PROFILS.forEach(function (p) { t.p[p] = g('--msc-' + p.replace('_', '-')); });
    for (var i = 1; i <= 8; i++) t.c.push(g('--msc-c' + i));
    return t;
  }
  /* Identité d'un groupe : libellé, couleur, forme, motif (histogrammes). */
  function identite(T, couleur, cle, i) {
    if (couleur === 'est_bot') {
      var b = cle === 1 || cle === true || cle === '1';
      return { lib: b ? 'bots (étiquette)' : 'humains (étiquette)', col: b ? T.bot : T.hum, forme: b ? 'triangle' : 'rond', motif: b ? 1 : 0 };
    }
    if (couleur === 'profil') {
      var k = ORDRE_PROFILS.indexOf(cle);
      var formes = ['rond', 'carre', 'losange', 'triangle', 'triangle-bas', 'croix'];
      return { lib: PROFILS[cle] || String(cle), col: T.p[cle] || T.neutre, forme: formes[k < 0 ? 0 : k], motif: k < 0 ? 0 : k };
    }
    if (couleur === 'cluster') {
      if (cle === -1) return { lib: 'bruit', col: T.neutre, forme: 'point', motif: 0 };
      return { lib: 'groupe ' + cle, col: T.c[cle % 8], forme: FORMES[cle % 8], motif: cle % 6 };  /* numérotés à partir de 0, comme scikit-learn */
    }
    return { lib: 'sessions', col: T.neutre, forme: 'rond', motif: 0 };
  }
  function rgb(col) {
    var h = col && col[0] === '#' ? (col.length === 4 ? col.replace(/#(.)(.)(.)/, '#$1$1$2$2$3$3') : col) : '#808080';
    var n = parseInt(h.slice(1, 7), 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }
  function alpha(col, a) {
    if (!col) return 'rgba(128,128,128,' + a + ')';
    if (col[0] === '#') {
      var h = col.length === 4 ? col.replace(/#(.)(.)(.)/, '#$1$1$2$2$3$3') : col;
      var n = parseInt(h.slice(1, 7), 16);
      return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
    }
    return col;
  }

  /* ------------------------------------------------------------------ primitives de dessin */
  function preparerCanvas(cv, w, h) {
    var r = window.devicePixelRatio || 1;
    cv.width = Math.round(w * r); cv.height = Math.round(h * r);
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    var ctx = cv.getContext('2d');
    ctx.setTransform(r, 0, 0, r, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return ctx;
  }
  function marque(ctx, forme, x, y, r) {
    ctx.beginPath();
    switch (forme) {
      case 'triangle': ctx.moveTo(x, y - r * 1.2); ctx.lineTo(x + r * 1.1, y + r * 0.8); ctx.lineTo(x - r * 1.1, y + r * 0.8); ctx.closePath(); break;
      case 'triangle-bas': ctx.moveTo(x, y + r * 1.2); ctx.lineTo(x + r * 1.1, y - r * 0.8); ctx.lineTo(x - r * 1.1, y - r * 0.8); ctx.closePath(); break;
      case 'carre': ctx.rect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8); break;
      case 'losange': ctx.moveTo(x, y - r * 1.25); ctx.lineTo(x + r * 1.25, y); ctx.lineTo(x, y + r * 1.25); ctx.lineTo(x - r * 1.25, y); ctx.closePath(); break;
      case 'croix': case 'plus': case 'etoile': {
        var a = r * 1.15, w = r * 0.45, rot = forme === 'croix' ? Math.PI / 4 : 0;
        var pts = [[-w, -a], [w, -a], [w, -w], [a, -w], [a, w], [w, w], [w, a], [-w, a], [-w, w], [-a, w], [-a, -w], [-w, -w]];
        pts.forEach(function (p, i) {
          var px = p[0] * Math.cos(rot) - p[1] * Math.sin(rot), py = p[0] * Math.sin(rot) + p[1] * Math.cos(rot);
          if (i) ctx.lineTo(x + px, y + py); else ctx.moveTo(x + px, y + py);
        });
        ctx.closePath(); break;
      }
      case 'point': ctx.arc(x, y, r * 0.6, 0, 6.2832); break;
      default: ctx.arc(x, y, r, 0, 6.2832);
    }
  }
  var MOTIFS = {};
  function motif(ctx, T, col, k) {
    var cle = col + k;
    if (MOTIFS[cle]) return MOTIFS[cle];
    if (k === 0) return col;
    var s = 8, c = D.createElement('canvas'); c.width = s; c.height = s;
    var g = c.getContext('2d');
    g.fillStyle = alpha(col, 0.35); g.fillRect(0, 0, s, s);
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.6;
    g.beginPath();
    if (k === 1) { g.moveTo(0, s); g.lineTo(s, 0); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(s - 2, s + 2); g.lineTo(s + 2, s - 2); g.stroke(); }
    else if (k === 2) { g.arc(s / 2, s / 2, 1.6, 0, 6.3); g.fill(); }
    else if (k === 3) { g.moveTo(0, 0); g.lineTo(s, s); g.moveTo(-2, s - 2); g.lineTo(2, s + 2); g.moveTo(s - 2, -2); g.lineTo(s + 2, 2); g.stroke(); }
    else if (k === 4) { g.moveTo(0, s / 2); g.lineTo(s, s / 2); g.moveTo(s / 2, 0); g.lineTo(s / 2, s); g.stroke(); }
    else { g.moveTo(0, s / 2); g.lineTo(s, s / 2); g.stroke(); }
    MOTIFS[cle] = ctx.createPattern(c, 'repeat');
    return MOTIFS[cle];
  }
  /* Échelles : linéaire, logarithmique (base 10) ou racine carrée (comptes). */
  function echelle(dom, plage, type) {
    var f = type === 'log' ? function (v) { return Math.log10(Math.max(v, 1e-12)); } : type === 'sqrt' ? function (v) { return Math.sqrt(Math.max(v, 0)); } : function (v) { return v; };
    var a = f(dom[0]), b = f(dom[1]);
    if (a === b) b = a + 1;
    var s = function (v) { return plage[0] + (f(v) - a) / (b - a) * (plage[1] - plage[0]); };
    s.dom = dom; s.type = type; s.plage = plage;
    s.inv = function (p) {
      var u = a + (p - plage[0]) / (plage[1] - plage[0]) * (b - a);
      return type === 'log' ? Math.pow(10, u) : type === 'sqrt' ? u * u : u;
    };
    return s;
  }
  function graduations(dom, type, n) {
    var lo = dom[0], hi = dom[1], out = [];
    if (type === 'log') {
      var e0 = Math.floor(Math.log10(lo)), e1 = Math.ceil(Math.log10(hi)), mults = e1 - e0 <= 2 ? [1, 2, 5] : [1];
      for (var e = e0; e <= e1; e++) mults.forEach(function (m) { var v = m * Math.pow(10, e); if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v); });
      return out;
    }
    if (type === 'sqrt') {
      var c = [0, 1, 5, 10, 25, 50, 100, 200, 300, 500, 1000, 1500, 2000, 3000, 5000, 10000];
      var ok = c.filter(function (v) { return v <= hi; });
      var keep = [], last = -1;
      ok.forEach(function (v) { var p = Math.sqrt(v) / Math.sqrt(hi); if (p - last > 0.11 || v === 0) { keep.push(v); last = p; } });
      return keep;
    }
    var span = hi - lo, pas = Math.pow(10, Math.floor(Math.log10(span / (n || 5))));
    var err = span / (n || 5) / pas;
    if (err >= 7.5) pas *= 10; else if (err >= 3.5) pas *= 5; else if (err >= 1.5) pas *= 2;
    for (var v = Math.ceil(lo / pas) * pas; v <= hi + pas * 1e-9; v += pas) out.push(Math.abs(v) < pas * 1e-9 ? 0 : v);
    return out;
  }
  function texte(ctx, T, s, x, y, o) {
    o = o || {};
    ctx.font = (o.gras ? '600 ' : '') + (o.taille || 11.5) + 'px ' + T.font;
    ctx.fillStyle = o.couleur || T.ink2;
    ctx.textAlign = o.align || 'left';
    ctx.textBaseline = o.base || 'alphabetic';
    if (o.fond) {
      var w = ctx.measureText(s).width, h = (o.taille || 11.5) + 4;
      var x0 = o.align === 'center' ? x - w / 2 : o.align === 'right' ? x - w : x;
      var y0 = o.base === 'top' ? y : o.base === 'middle' ? y - h / 2 : y - h + 3;
      ctx.save(); ctx.fillStyle = alpha(o.fond, 0.88); ctx.fillRect(x0 - 3, y0, w + 6, h); ctx.restore();
      ctx.fillStyle = o.couleur || T.ink2;
    }
    ctx.fillText(s, x, y);
  }
  /* Axes et grille d'un repère. sx, sy : échelles ; z : {l, r, t, b} zone de tracé. */
  function axes(ctx, T, z, sx, sy, o) {
    o = o || {};
    ctx.save();
    ctx.lineWidth = 1;
    var tx = o.ticksX || graduations(sx.dom, sx.type, Math.max(2, Math.floor((z.r - z.l) / 80)));
    var ty = o.ticksY || graduations(sy.dom, sy.type, Math.max(2, Math.floor((z.b - z.t) / 50)));
    ctx.strokeStyle = T.grid;
    ty.forEach(function (v) { var y = Math.round(sy(v)) + 0.5; ctx.beginPath(); ctx.moveTo(z.l, y); ctx.lineTo(z.r, y); ctx.stroke(); });
    if (o.grilleX !== false) tx.forEach(function (v) { var x = Math.round(sx(v)) + 0.5; ctx.beginPath(); ctx.moveTo(x, z.t); ctx.lineTo(x, z.b); ctx.stroke(); });
    ctx.strokeStyle = T.line;
    ctx.beginPath(); ctx.moveTo(z.l + 0.5, z.t); ctx.lineTo(z.l + 0.5, z.b + 0.5); ctx.lineTo(z.r, z.b + 0.5); ctx.stroke();
    var fx = o.fmtX || function (v) { return nf(v, 3); }, fy = o.fmtY || function (v) { return nf(v, 3); };
    var dernier = -1e9;
    tx.forEach(function (v) {
      var x = sx(v), s = fx(v);
      ctx.font = '11px ' + T.font;
      var w = ctx.measureText(s).width;
      if (x - w / 2 < dernier + 6) return;
      texte(ctx, T, s, x, z.b + 15, { align: 'center', taille: 11 });
      dernier = x + w / 2;
    });
    ty.forEach(function (v) { texte(ctx, T, fy(v), z.l - 5, sy(v), { align: 'right', base: 'middle', taille: 11 }); });
    if (o.titreX) texte(ctx, T, o.titreX, (z.l + z.r) / 2, z.b + 32, { align: 'center', couleur: T.ink, taille: 11.5 });
    if (o.titreY) texte(ctx, T, o.titreY, z.l + 2, z.t - 6, { align: 'left', couleur: T.ink, taille: 11.5 });
    ctx.restore();
  }
  function fmtAxe(dom, type) {
    var span = Math.abs(dom[1] - dom[0]);
    return function (v) {
      if (type === 'log' || Math.abs(v) >= 1000) return nf(v, 0);
      return nf(v, span < 0.05 ? 4 : span < 1 ? 3 : span < 20 ? 2 : 1);
    };
  }
  function titreAxe(col, log, norm) {
    var s = nomCol(col);
    if (norm && norm !== 'aucune') s += ', ' + NORMS[norm];
    if (log) s += ' — échelle log';
    return s;
  }

  /* ------------------------------------------------------------------ registre des scènes */
  var SCENES = [], PAR_ID = {};
  function masque(S) { return !!(S.spec.revele && !S.etat.revele); }

  function initFigure(fig) {
    var stage = fig.querySelector('[data-scene-stage]');
    if (!stage) return;
    var spec;
    try { spec = JSON.parse(fig.getAttribute('data-scene')); }
    catch (e) { echec({ fig: fig, stage: stage, spec: {} }, 'la description de la scène est illisible'); return; }
    var S = { fig: fig, stage: stage, spec: spec, type: (ML.scene.alias && ML.scene.alias[spec.type]) || spec.type, id: spec.id || null, res: null, dernierMs: 0, visible: false, sale: true };
    try { S.etat = ML.scene.etatInitial(spec); }
    catch (e) { echec(S, e.message); return; }
    S.etat.etape = null;
    S.vue = { azimut: 30, elevation: 20 };
    var manquants = nomsJeux(spec).filter(function (n) { return !jeux()[n]; });
    if (manquants.length) {
      echec(S, 'données absentes de la page : ' + manquants.join(', ') + (manquants.some(function (n) { return JEUX_ERR[n]; }) ? ' (JSON illisible)' : ''));
      return;
    }
    construireUI(S);
    SCENES.push(S);
    if (S.id) PAR_ID[S.id] = S;
  }

  function echec(S, raison) {
    S.mort = true;
    var desc = S.spec && S.spec.description ? S.spec.description : '';
    S.stage.classList.remove('msc-pret');
    S.stage.innerHTML = '';
    var box = el('div', { class: 'msc-echec' });
    box.appendChild(el('p', { class: 'msc-echec-t', text: 'Cette scène n\'a pas pu se dessiner.' }));
    box.appendChild(el('p', { class: 'msc-echec-r', text: 'Raison : ' + raison + '.' }));
    if (desc) box.appendChild(el('p', { class: 'msc-echec-d', text: 'Ce qu\'elle montre : ' + desc }));
    S.stage.appendChild(box);
  }

  /* ------------------------------------------------------------------ interface */
  function groupeBoutons(S, titre, valeurs, libelles, actuel, surChoix) {
    var g = el('div', { class: 'msc-seg', role: 'group', 'aria-label': titre });
    g.appendChild(el('span', { class: 'msc-lab', text: titre }));
    var bs = el('div', { class: 'msc-seg-b' });
    valeurs.forEach(function (v, i) {
      var b = el('button', { type: 'button', class: 'msc-btn', 'aria-pressed': String(v === actuel) }, esc(libelles[i]));
      b.addEventListener('click', function () {
        bs.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        surChoix(v);
      });
      bs.appendChild(b);
    });
    g.appendChild(bs);
    return g;
  }
  function bascule(S, texteOff, texteOn, actif, surChange, cls) {
    var b = el('button', { type: 'button', class: 'msc-btn ' + (cls || ''), 'aria-pressed': String(!!actif) }, esc(actif ? texteOn : texteOff));
    b.addEventListener('click', function () {
      var on = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', String(on));
      b.textContent = on ? texteOn : texteOff;
      surChange(on);
    });
    return b;
  }
  function curseur(S, c) {
    var box = el('div', { class: 'msc-cur' });
    var id = 'msc-' + (S.id || ('s' + SCENES.length)) + '-' + c.param;
    var lab = el('label', { for: id, class: 'msc-lab' });
    lab.appendChild(D.createTextNode(c.libelle + ' : '));
    var out = el('output', { class: 'msc-val', for: id });
    lab.appendChild(out);
    var fixes = Array.isArray(c.valeurs);
    var inp = el('input', { type: 'range', id: id });
    if (fixes) { inp.min = 0; inp.max = c.valeurs.length - 1; inp.step = 1; }
    else { inp.min = c.min; inp.max = c.max; inp.step = c.pas; }
    var lire = function () { return fixes ? c.valeurs[+inp.value] : +(+inp.value).toFixed(10); };
    var poser = function (v) {
      if (fixes) { var i = c.valeurs.indexOf(v); if (i < 0) return false; inp.value = i; }
      else { if (typeof v !== 'number') return false; inp.value = Math.min(c.max, Math.max(c.min, v)); }
      maj(); return true;
    };
    var maj = function () { var v = lire(); out.textContent = valCurseur(v); inp.setAttribute('aria-valuetext', valCurseur(v)); };
    poser(S.etat.curseurs[c.param]);
    inp.addEventListener('input', function () {
      maj();
      S.etat.curseurs[c.param] = lire();
      if (S.type === 'clusters-2d') S.etat.etape = S.spec.pas_a_pas ? 0 : null;
      propager(S, c.param, lire());
      planifier(S, true);
    });
    box.appendChild(lab); box.appendChild(inp);
    if (fixes) {
      var reg = el('div', { class: 'msc-cran', 'aria-hidden': 'true' });
      c.valeurs.forEach(function (v) { reg.appendChild(el('span', { text: v === null ? '∞' : nf(v, 3) })); });
      box.appendChild(reg);
    }
    S.curseurs[c.param] = { def: c, poser: poser, lire: lire };
    return box;
  }
  /* lie_a : le curseur d'une scène pilote celui de l'autre (même param, sinon le seul curseur). */
  function propager(S, param, v) {
    SCENES.forEach(function (B) {
      if (B === S || B.mort) return;
      var lie = (S.spec.lie_a && S.spec.lie_a === B.id) || (B.spec.lie_a && B.spec.lie_a === S.id);
      if (!lie) return;
      var cle = B.curseurs[param] ? param : (Object.keys(B.curseurs).length === 1 ? Object.keys(B.curseurs)[0] : null);
      if (!cle || !B.curseurs[cle].poser(v)) return;
      B.etat.curseurs[cle] = B.curseurs[cle].lire();
      planifier(B, true);
    });
  }

  function construireUI(S) {
    var spec = S.spec, et = S.etat;
    S.curseurs = {};
    S.stage.innerHTML = '';
    S.stage.classList.add('msc-pret');
    var root = el('div', { class: 'msc msc-' + S.type });
    S.root = root;
    S.legende = el('ul', { class: 'msc-leg', 'aria-label': 'Légende' });
    S.plot = el('div', { class: 'msc-plot' });
    S.occupe = el('div', { class: 'msc-occupe', hidden: true, 'aria-hidden': 'true' }, '<span></span>calcul…');
    S.bulle = el('div', { class: 'msc-bulle', hidden: true, 'aria-hidden': 'true' });
    S.ctrl = el('div', { class: 'msc-ctrl' });
    S.resume = el('p', { class: 'msc-res', 'aria-live': 'polite' });
    S.revTexte = el('p', { class: 'msc-rev', hidden: true });
    S.detail = el('details', { class: 'msc-det', hidden: true });
    S.detail.appendChild(el('summary', { text: 'Les chiffres en tableau' }));
    S.detailCorps = el('div', { class: 'msc-det-c' });
    S.detail.appendChild(S.detailCorps);
    root.appendChild(S.legende);
    root.appendChild(S.plot);
    root.appendChild(S.ctrl);
    root.appendChild(S.resume);
    root.appendChild(S.revTexte);
    root.appendChild(S.detail);
    S.plot.appendChild(S.occupe);
    S.plot.appendChild(S.bulle);
    S.stage.appendChild(root);

    /* Commandes, dans l'ordre : bascules, curseurs, boutons. */
    if (Array.isArray(spec.semaine) && spec.semaine.length > 1)
      S.ctrl.appendChild(groupeBoutons(S, 'Semaine', spec.semaine, spec.semaine.map(function (s) { return 'semaine ' + s; }), et.semaine, function (v) { et.semaine = v; planifier(S); }));
    if (Array.isArray(spec.couleur) && spec.couleur.length > 1)
      S.ctrl.appendChild(groupeBoutons(S, 'Couleur', spec.couleur, spec.couleur.map(function (c) { return COULEURS_LIB[c] || c; }), et.couleur, function (v) { et.couleur = v; planifier(S); }));
    if (Array.isArray(spec.normalisation) && spec.normalisation.length > 1)
      S.ctrl.appendChild(groupeBoutons(S, 'Mise à l\'échelle', spec.normalisation, spec.normalisation.map(function (n) { return NORMS[n] || n; }), et.normalisation, function (v) { et.normalisation = v; if (S.type === 'clusters-2d' && spec.pas_a_pas) et.etape = 0; planifier(S); }));
    if (Array.isArray(spec.filtres) && spec.filtres.length > 1)
      S.ctrl.appendChild(groupeBoutons(S, 'Sessions', spec.filtres.map(function (f, i) { return i; }), spec.filtres.map(function (f) { return f.libelle; }), 0, function (v) { et.filtre = v; planifier(S); }));
    (spec.curseurs || []).forEach(function (c) { S.ctrl.appendChild(curseur(S, c)); });
    var boutons = el('div', { class: 'msc-btns' });
    if (spec.surligne && spec.surligne.bouton) {
      var lib = spec.surligne.libelle || 'les sessions désignées';
      boutons.appendChild(bascule(S, 'Entourer : ' + lib, 'Ne plus entourer : ' + lib, et.surligne, function (on) { et.surligne = on; planifier(S); }));
    }
    if (spec.extreme) {
      boutons.appendChild(bascule(S, spec.extreme.bouton, 'Retirer la session ajoutée', false, function (on) { et.extreme = on; planifier(S); }));
    }
    if (spec.pas_a_pas && S.type === 'clusters-2d') {
      et.etape = 0;
      S.btnPas = el('button', { type: 'button', class: 'msc-btn' }, 'Itération suivante');
      S.btnFin = el('button', { type: 'button', class: 'msc-btn' }, 'Aller à la fin');
      S.btnZero = el('button', { type: 'button', class: 'msc-btn ghost' }, 'Recommencer');
      S.btnPas.addEventListener('click', function () { et.etape = (et.etape || 0) + 1; dessiner(S); });
      S.btnFin.addEventListener('click', function () { et.etape = null; dessiner(S); });
      S.btnZero.addEventListener('click', function () { et.etape = 0; dessiner(S); });
      boutons.appendChild(S.btnPas); boutons.appendChild(S.btnFin); boutons.appendChild(S.btnZero);
    }
    if (S.type === 'vue-3d') {
      var rb = el('button', { type: 'button', class: 'msc-btn ghost' }, 'Remettre la vue');
      rb.addEventListener('click', function () { S.vue = { azimut: 30, elevation: 20 }; dessiner(S); });
      boutons.appendChild(rb);
    }
    if (spec.revele) {
      var rv = bascule(S, spec.revele.bouton, 'Cacher la réponse', false, function (on) {
        et.revele = on;
        planifier(S);
      }, 'primary');
      rv.classList.add('msc-revele');
      boutons.appendChild(rv);
    }
    if (boutons.children.length) S.ctrl.appendChild(boutons);
    if (!S.ctrl.children.length) S.ctrl.hidden = true;

    if (S.type !== 'matrice-seuil' && S.type !== 'barres') {
      S.canvas = el('canvas', { role: 'img', 'aria-label': spec.description || '' });
      S.plot.insertBefore(S.canvas, S.occupe);
      if (S.type === 'frontiere-2d' && (spec.modeles || []).length > 1) {
        S.canvas2 = el('canvas', { role: 'img', 'aria-label': spec.description || '' });
        S.plot.insertBefore(S.canvas2, S.occupe);
        S.plot.classList.add('msc-deux');
      }
      brancherSouris(S);
    } else {
      S.html = el('div', { class: 'msc-html', role: 'group', 'aria-label': spec.description || '' });
      S.plot.insertBefore(S.html, S.occupe);
    }
    if (S.type === 'vue-3d') brancher3D(S);
    if (window.ResizeObserver) {
      var larg = 0;
      new ResizeObserver(function () {
        var w = S.plot.clientWidth;
        if (w && Math.abs(w - larg) > 1) { larg = w; if (S.res) requestAnimationFrame(function () { dessiner(S); }); else if (S.visible) planifier(S); }
      }).observe(S.plot);
    }
  }

  /* ------------------------------------------------------------------ calcul planifié */
  var file = [], enCours = false;
  function planifier(S, curseurBouge) {
    if (S.mort) return;
    S.sale = true;
    if (!S.visible) return;
    clearTimeout(S.minuteur);
    var lourd = S.dernierMs > 45;
    if (curseurBouge && lourd) {
      S.occupe.hidden = false;
      S.minuteur = setTimeout(function () { enfiler(S); }, 160);
    } else enfiler(S);
  }
  function enfiler(S) {
    if (file.indexOf(S) < 0) file.push(S);
    if (!enCours) suivant();
  }
  function suivant() {
    var S = file.shift();
    if (!S) { enCours = false; return; }
    enCours = true;
    /* Toujours une image avant le calcul : « calcul… » est posé tout de suite et n'apparaît
     * qu'après 120 ms (animation CSS, jouée même pendant que le calcul bloque la page). */
    var lourd = true;
    if (lourd) {
      S.occupe.hidden = false;
      /* Deux images pour que « calcul… » s'affiche avant le calcul, qui bloque. */
      requestAnimationFrame(function () { setTimeout(function () { executer(S); }, 0); });
    } else executer(S);
  }
  function executer(S) {
    if (S.sale && !S.mort) {
      var t0 = performance.now();
      try {
        S.res = ML.scene.calculer(S.spec, jeux(), etatMoteur(S));
        S.sale = false;
        S.dernierMs = performance.now() - t0;
        dessiner(S);
      } catch (e) {
        echec(S, (e && e.message) || String(e));
      }
    }
    if (S.occupe) S.occupe.hidden = true;
    setTimeout(suivant, 0);
  }
  function etatMoteur(S) {
    var e = {};
    Object.keys(S.etat).forEach(function (k) { if (k !== 'etape' && k !== 'azimut' && k !== 'elevation') e[k] = S.etat[k]; });
    e.curseurs = Object.assign({}, S.etat.curseurs);
    return e;
  }

  /* ------------------------------------------------------------------ dessin : aiguillage */
  function dessiner(S) {
    if (S.mort || !S.res) return;
    var w = S.plot.clientWidth;
    if (!w) return;
    var T = lireTheme(S.root);
    S.T = T;
    S.cibles = null;
    try {
      ({
        'histogramme': dHisto, 'nuage-2d': dNuage, 'frontiere-2d': dFrontiere, 'clusters-2d': dClusters,
        'matrice-seuil': dMatrice, 'courbe': dCourbe, 'derive': dDerive, 'vue-3d': dVue3d, 'barres': dBarres
      })[S.type](S, S.res, T, w);
    } catch (e) {
      echec(S, 'erreur de dessin : ' + ((e && e.message) || String(e)));
      return;
    }
    var M = masque(S);
    S.root.classList.toggle('msc-masque', M);
    if (S.spec.revele && S.spec.revele.texte) {
      S.revTexte.hidden = M;
      S.revTexte.textContent = M ? '' : S.spec.revele.texte;
    }
  }
  function hauteur(S, defaut, w) {
    var h = S.spec.hauteur || defaut;
    if (w < 520) h = Math.min(h, Math.max(220, Math.round(w * 0.85)));
    return h;
  }
  function legende(S, items, note) {
    S.legende.innerHTML = '';
    items.forEach(function (it) {
      var li = el('li');
      var sw = el('canvas', { class: 'msc-sw', 'aria-hidden': 'true' });
      var ctx = preparerCanvas(sw, 16, 14);
      if (it.zone) { ctx.fillStyle = alpha(it.col, 0.35); ctx.fillRect(1, 1, 14, 12); ctx.strokeStyle = it.col; ctx.strokeRect(1.5, 1.5, 13, 11); }
      else if (it.barre) { ctx.fillStyle = motif(ctx, S.T, it.col, it.motif); ctx.fillRect(1, 1, 14, 12); }
      else if (it.ligne) { ctx.strokeStyle = it.col; ctx.lineWidth = 2; ctx.setLineDash(it.tirets || []); ctx.beginPath(); ctx.moveTo(1, 7); ctx.lineTo(15, 7); ctx.stroke(); ctx.setLineDash([]); if (it.forme) { ctx.fillStyle = it.col; marque(ctx, it.forme, 8, 7, 3.2); ctx.fill(); } }
      else if (it.anneau) { ctx.strokeStyle = S.T.ink; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(8, 7, 5, 0, 6.3); ctx.stroke(); }
      else { ctx.fillStyle = it.col; marque(ctx, it.forme || 'rond', 8, 7, 4); ctx.fill(); }
      li.appendChild(sw);
      li.appendChild(D.createTextNode(it.lib + (it.n !== undefined && it.n !== null ? ' (' + nf(it.n, 0) + ')' : '')));
      S.legende.appendChild(li);
    });
    if (note) S.legende.appendChild(el('li', { class: 'msc-leg-note', text: note }));
    S.legende.hidden = !S.legende.children.length;
  }
  function resume(S, txt) { if (S.resume.textContent !== txt) S.resume.textContent = txt; }
  function detail(S, html) {
    S.detail.hidden = !html;
    if (html && S.detailCorps.innerHTML !== html) S.detailCorps.innerHTML = html;
  }
  function tableau(entetes, lignes) {
    return '<table><thead><tr>' + entetes.map(function (h) { return '<th scope="col">' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      lignes.map(function (l) { return '<tr>' + l.map(function (c, i) { return i ? '<td>' + esc(c) + '</td>' : '<th scope="row">' + esc(c) + '</th>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>';
  }
  function couleurAffichee(S) {
    if (S.etat.revele && S.spec.revele && S.spec.revele.couleur) return S.spec.revele.couleur;
    var c = S.etat.couleur !== undefined ? S.etat.couleur : (Array.isArray(S.spec.couleur) ? S.spec.couleur[0] : S.spec.couleur);
    return c === undefined ? 'est_bot' : c;
  }
  function maj(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function libFiltre(f) {
    if (!f) return 'sessions désignées';
    if (f.profil) return [].concat(f.profil).map(function (p) { return PROFILS[p] || p; }).join(', ');
    if (f.est_bot !== undefined) return f.est_bot ? 'bots (étiquette)' : 'humains (étiquette)';
    return Object.keys(f).map(function (k) { return k + ' = ' + f[k]; }).join(', ');
  }
  function libSurligne(S, r) {
    if (r.surligne && r.surligne.libelle) return r.surligne.libelle;
    if (S.etat.revele && S.spec.revele && S.spec.revele.surligne) return libFiltre(S.spec.revele.surligne);
    return S.spec.surligne && S.spec.surligne.libelle || 'sessions désignées';
  }
  function semaineTxt(S) { return S.etat.semaine !== undefined && S.etat.semaine !== null ? 'Semaine ' + S.etat.semaine + ' · ' : ''; }
  function phraseMasque(S) { return 'Les chiffres qui donneraient la réponse apparaissent avec le bouton « ' + S.spec.revele.bouton + ' ».'; }

  /* ------------------------------------------------------------------ histogramme */
  function dHisto(S, r, T, w) {
    var h = hauteur(S, 300, w), M = masque(S);
    var ctx = preparerCanvas(S.canvas, w, h);
    var z = { l: 50, r: w - 12, t: 22, b: h - 40 };
    var nb = r.bords.length - 1;
    var tot = new Array(nb).fill(0);
    r.comptes.forEach(function (c) { c.forEach(function (v, k) { tot[k] += v; }); });
    var max = Math.max.apply(null, tot.concat([1]));
    var dom = [r.bords[0], r.bords[nb]];
    if (r.extreme) { var ex = r.extreme.affiche; dom = [Math.min(dom[0], ex), Math.max(dom[1], ex)]; }
    var sx = echelle(dom, [z.l, z.r], r.log ? 'log' : 'lin');
    var sy = echelle([0, max * 1.05], [z.b, z.t], 'sqrt');
    var norm = r.normalisation;
    axes(ctx, T, z, sx, sy, { grilleX: false, fmtX: fmtAxe(dom, r.log ? 'log' : 'lin'), fmtY: function (v) { return nf(v, 0); },
      titreX: titreAxe(r.x, r.log, norm), titreY: 'sessions par tranche (échelle racine carrée)' });
    var coul = couleurAffichee(S);
    var ids = r.groupes.map(function (g, i) { return identite(T, coul, g.cle, i); });
    var base = new Array(nb).fill(0);
    S.cibles = [];
    for (var k = 0; k < nb; k++) {
      var x0 = sx(r.bords[k]), x1 = sx(r.bords[k + 1]);
      var bw = Math.max(1, x1 - x0 - (x1 - x0 > 4 ? 1 : 0));
      r.comptes.forEach(function (c, g) {
        if (!c[k]) return;
        var y0 = sy(base[k]), y1 = sy(base[k] + c[k]);
        ctx.fillStyle = motif(ctx, T, ids[g].col, r.groupes.length > 1 ? ids[g].motif : 0);
        ctx.fillRect(x0, y1, bw, Math.max(1, y0 - y1));
        base[k] += c[k];
      });
      S.cibles.push({ x0: x0, x1: x1, k: k });
    }
    /* Session aberrante : repère sur l'axe (elle n'entre pas dans les comptes). */
    if (r.extreme) {
      var xe = sx(r.extreme.affiche);
      ctx.fillStyle = T.warn; marque(ctx, 'triangle', xe, z.b - 7, 5); ctx.fill();
      texte(ctx, T, 'session ajoutée', Math.min(xe, z.r - 4), z.b - 16, { align: xe > z.r - 60 ? 'right' : 'center', couleur: T.ink, fond: T.surface });
    }
    if (r.seuil !== null && r.seuil !== undefined) {
      var xs = sx(r.seuil);
      if (xs >= z.l && xs <= z.r) {
        ctx.save(); ctx.strokeStyle = T.ink; ctx.lineWidth = 2; ctx.setLineDash([5, 3]);
        ctx.beginPath(); ctx.moveTo(xs, z.t - 4); ctx.lineTo(xs, z.b); ctx.stroke(); ctx.restore();
        var d = r.cote === 'gauche' ? '← bot' : 'bot →';
        var lab = 'seuil ' + nf(r.seuil, 2) + ' · ' + d;
        var droite = xs < z.r - 120;
        texte(ctx, T, lab, droite ? xs + 6 : xs - 6, z.t + 6, { align: droite ? 'left' : 'right', base: 'top', couleur: T.ink, gras: true, fond: T.surface });
      }
    }
    var items = r.groupes.length > 1 || coul !== 'aucune'
      ? r.groupes.map(function (g, i) { return { lib: ids[i].lib, col: ids[i].col, barre: true, motif: r.groupes.length > 1 ? ids[i].motif : 0, n: M ? null : g.n }; })
      : [{ lib: 'sessions', col: T.neutre, barre: true, motif: 0, n: r.n }];
    legende(S, items);
    /* Résumé chiffré. */
    var s = semaineTxt(S) + nf(r.n, 0) + ' sessions';
    if (norm && norm !== 'aucune' && r.parametres) {
      var p = r.parametres;
      s += norm === 'standard' ? ' · centrées-réduites (moyenne ' + nf(p.moyenne[0], 1) + ', écart-type ' + nf(p.echelle[0], 1) + ')' : ' · ramenées entre 0 et 1 (min ' + nf(p.min[0], 1) + ', max ' + nf(p.min[0] + p.etendue[0], 1) + ')';
    }
    if (r.extreme) s += ' · session ajoutée à ' + nf(r.extreme.valeur, 0) + (norm !== 'aucune' ? ' (affichée à ' + nf(r.extreme.affiche, 3) + ')' : '');
    var q = quartiles(S, r);
    if (q) s += ' · moitié centrale des sessions de ' + nf(q[0], 3) + ' à ' + nf(q[1], 3) + ' (largeur ' + nf(q[1] - q[0], 3) + ')';
    if (r.seuil !== null && r.seuil !== undefined) {
      s += ' · seuil ' + nf(r.seuil, 2) + ', bot ' + (r.cote === 'gauche' ? 'en dessous' : 'au-dessus');
      if (M) s += '. ' + phraseMasque(S);
      else if (r.bilan) s += ' : ' + nf(r.bilan.bots_attrapes, 0) + ' bots attrapés sur ' + nf(r.bilan.bots, 0) + ' (' + pctx(r.bilan.part_attrapes, 1) + '), ' +
        nf(r.bilan.humains_bloques, 0) + ' humains bloqués sur ' + nf(r.bilan.humains, 0) + ' (' + pctx(r.bilan.part_bloques, 1) + ').';
    } else s += '.';
    resume(S, s);
    detail(S, null);
    S.bulleFn = function (mx) {
      var c = S.cibles.filter(function (t) { return mx >= t.x0 && mx < t.x1; })[0];
      if (!c) return null;
      var k = c.k, lignes = ['<b>de ' + esc(nf(r.bords[k], 3)) + ' à ' + esc(nf(r.bords[k + 1], 3)) + '</b>'];
      if (r.groupes.length > 1) r.groupes.forEach(function (g, i) { lignes.push(esc(ids[i].lib) + ' : ' + nf(r.comptes[i][k], 0)); });
      else lignes.push(nf(tot[k], 0) + ' sessions');
      return lignes.join('<br>');
    };
  }
  /* Quartiles des valeurs affichées (scène avec bascule de normalisation) : lecture des
   * colonnes et quantile du moteur, puis la même transformation que l'affichage. */
  function quartiles(S, r) {
    if (!Array.isArray(S.spec.normalisation)) return null;
    try {
      var noms = nomsJeux(S.spec), vals = [];
      noms.forEach(function (n) {
        var t = jeux()[n], f = Object.assign({}, S.spec.filtre || {});
        if (S.etat.semaine !== undefined && t.index.semaine !== undefined) f.semaine = S.etat.semaine;
        var v = ML.donnees.colonne(t, S.spec.x);
        ML.donnees.filtrer(t, f).forEach(function (i) { vals.push(v[i]); });
      });
      if (r.extreme) vals.push(r.extreme.valeur);
      var p = r.parametres, tr = function (x) {
        if (!p || r.normalisation === 'aucune') return x;
        return r.normalisation === 'standard' ? (x - p.moyenne[0]) / p.echelle[0] : (x - p.min[0]) / p.etendue[0];
      };
      vals.sort(function (a, b) { return a - b; });
      return [tr(ML.util.quantile(vals, 0.25)), tr(ML.util.quantile(vals, 0.75))];
    } catch (e) { return null; }
  }

  /* ------------------------------------------------------------------ nuage de points */
  function repere(S, r, T, w, h, z) {
    var lx = (r.log || []).indexOf('x') >= 0, ly = (r.log || []).indexOf('y') >= 0;
    var norm = r.normalisation;
    var sx = echelle(r.axes.x, [z.l, z.r], lx && norm === 'aucune' ? 'log' : 'lin');
    var sy = echelle(r.axes.y, [z.b, z.t], ly && norm === 'aucune' ? 'log' : 'lin');
    return { sx: sx, sy: sy, lx: lx, ly: ly };
  }
  function dessinerPoints(ctx, T, px, py, cles, ids, rayon, ordreGrand) {
    /* Les groupes nombreux d'abord, les petits par-dessus. */
    var n = {}; cles.forEach(function (k) { n[k] = (n[k] || 0) + 1; });
    var ordre = Object.keys(n).map(Number).sort(function (a, b) { return n[b] - n[a]; });
    ordre.forEach(function (g, rang) {
      var id = ids(g), gros = rang === 0 && ordre.length > 1 && ordreGrand;
      ctx.fillStyle = alpha(id.col, gros ? 0.45 : 0.85);
      ctx.strokeStyle = alpha(T.surface, 0.9); ctx.lineWidth = 0.6;
      for (var i = 0; i < cles.length; i++) {
        if (cles[i] !== g) continue;
        marque(ctx, id.forme, px[i], py[i], gros ? rayon * 0.85 : rayon);
        ctx.fill(); if (!gros) ctx.stroke();
      }
    });
  }
  function anneaux(ctx, T, px, py, indices) {
    ctx.save(); ctx.strokeStyle = T.ink; ctx.lineWidth = 1.6;
    indices.forEach(function (i) { ctx.beginPath(); ctx.arc(px[i], py[i], 6.5, 0, 6.2832); ctx.stroke(); });
    ctx.restore();
  }
  function dNuage(S, r, T, w) {
    var h = hauteur(S, 360, w), M = masque(S);
    var ctx = preparerCanvas(S.canvas, w, h);
    var z = { l: 58, r: w - 14, t: 22, b: h - 40 };
    var R = repere(S, r, T, w, h, z);
    axes(ctx, T, z, R.sx, R.sy, { fmtX: fmtAxe(r.axes.x, R.sx.type), fmtY: fmtAxe(r.axes.y, R.sy.type),
      titreX: titreAxe(r.x, R.lx, r.normalisation), titreY: titreAxe(r.y, R.ly, r.normalisation) });
    var coul = couleurAffichee(S);
    var px = r.points.x.map(R.sx), py = r.points.y.map(R.sy);
    var ids = function (g) { return identite(T, coul, r.groupes[g].cle, g); };
    ctx.save(); ctx.beginPath(); ctx.rect(z.l - 4, z.t - 4, z.r - z.l + 8, z.b - z.t + 8); ctx.clip();
    dessinerPoints(ctx, T, px, py, r.points.groupe, ids, 2.6, true);
    if (r.surligne) anneaux(ctx, T, px, py, r.surligne.indices);
    ctx.restore();
    var items = coul === 'aucune' ? [{ lib: 'sessions', col: T.neutre, n: r.n }]
      : r.groupes.map(function (g, i) { var id = ids(i); return { lib: id.lib, col: id.col, forme: id.forme, n: M ? null : g.n }; });
    if (r.surligne) items.push({ lib: 'entourées : ' + libSurligne(S, r), anneau: true, n: M ? null : r.surligne.indices.length });
    legende(S, items);
    var s = semaineTxt(S) + nf(r.n, 0) + ' sessions';
    if (M) s += '. ' + phraseMasque(S);
    else {
      if (coul !== 'aucune') s += ' : ' + r.groupes.map(function (g, i) { return ids(i).lib + ' ' + nf(g.n, 0); }).join(', ');
      if (r.surligne) s += ' ; ' + nf(r.surligne.indices.length, 0) + ' entourées (' + libSurligne(S, r) + ')';
      s += '.';
    }
    resume(S, s);
    detail(S, null);
    S.bulleFn = bullePoints(S, px, py, function (i) {
      var lignes = [esc(nomCol(r.x)) + ' : ' + nf(r.points.x[i], 3), esc(nomCol(r.y)) + ' : ' + nf(r.points.y[i], 3)];
      if (coul !== 'aucune' && !M) lignes.unshift('<b>' + esc(ids(r.points.groupe[i]).lib) + '</b>');
      return lignes.join('<br>');
    });
  }
  function bullePoints(S, px, py, fn) {
    return function (mx, my) {
      var best = -1, bd = 64;
      for (var i = 0; i < px.length; i++) { var dx = px[i] - mx, dy = py[i] - my, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = i; } }
      return best < 0 ? null : fn(best);
    };
  }

  /* ------------------------------------------------------------------ frontière de décision */
  function dFrontiere(S, r, T, w) {
    var M = masque(S), deux = r.panneaux.length > 1 && S.canvas2;
    var cote = deux && w >= 600;
    S.plot.classList.toggle('msc-cote', !!cote);
    var pw = cote ? Math.floor((w - 14) / 2) : w;
    var h = hauteur(S, cote ? 320 : 340, pw);
    var coul = couleurAffichee(S);
    var ids = function (g) { return identite(T, coul, r.groupes[g].cle, g); };
    var phrases = [];
    r.panneaux.forEach(function (pan, ip) {
      var cv = ip === 0 ? S.canvas : S.canvas2;
      if (!cv) return;
      var ctx = preparerCanvas(cv, pw, h);
      var z = { l: 54, r: pw - 12, t: 40, b: h - 40 };
      var R = repere(S, r, T, pw, h, z);
      /* Fond : la classe prédite, plus franche quand la probabilité s'éloigne de 0,5. */
      var g = pan.grille, cw = (z.r - z.l) / g.nx, ch = (z.b - z.t) / g.ny;
      var off = D.createElement('canvas'); off.width = g.nx; off.height = g.ny;
      var oc = off.getContext('2d'), img = oc.createImageData(g.nx, g.ny);
      var fond = rgb(T.surface), cH = rgb(T.hum), cB = rgb(T.bot);
      for (var j = 0; j < g.ny; j++) for (var i = 0; i < g.nx; i++) {
        var q = j * g.nx + i, p = g.proba[q], a = 0.12 + 0.24 * Math.min(1, Math.abs(2 * p - 1)), c = g.classe[q] ? cB : cH;
        var o = ((g.ny - 1 - j) * g.nx + i) * 4;
        img.data[o] = fond[0] * (1 - a) + c[0] * a; img.data[o + 1] = fond[1] * (1 - a) + c[1] * a; img.data[o + 2] = fond[2] * (1 - a) + c[2] * a; img.data[o + 3] = 255;
      }
      oc.putImageData(img, 0, 0);
      ctx.save(); ctx.imageSmoothingEnabled = false; ctx.drawImage(off, z.l, z.t, z.r - z.l, z.b - z.t); ctx.restore();
      ctx.save(); ctx.strokeStyle = T.ink; ctx.lineWidth = 1.6; ctx.beginPath();
      for (j = 0; j < g.ny; j++) for (i = 0; i < g.nx; i++) {
        var c0 = g.classe[j * g.nx + i];
        if (i + 1 < g.nx && g.classe[j * g.nx + i + 1] !== c0) { var xb = z.l + (i + 1) * cw; ctx.moveTo(xb, z.b - j * ch); ctx.lineTo(xb, z.b - (j + 1) * ch); }
        if (j + 1 < g.ny && g.classe[(j + 1) * g.nx + i] !== c0) { var yb = z.b - (j + 1) * ch; ctx.moveTo(z.l + i * cw, yb); ctx.lineTo(z.l + (i + 1) * cw, yb); }
      }
      ctx.stroke(); ctx.restore();
      axes(ctx, T, z, R.sx, R.sy, { grilleX: false, ticksY: graduations(R.sy.dom, R.sy.type, 4), fmtX: fmtAxe(r.axes.x, R.sx.type), fmtY: fmtAxe(r.axes.y, R.sy.type),
        titreX: titreAxe(r.x, R.lx), titreY: null });
      texte(ctx, T, nomCol(r.y) + (R.ly ? ' — log' : ''), z.l + 2, z.t - 6, { couleur: T.ink, taille: 11 });
      texte(ctx, T, libModele(pan, S), z.l, 15, { couleur: T.ink, gras: true, taille: 12.5 });
      var px = r.points.x.map(R.sx), py = r.points.y.map(R.sy);
      ctx.save(); ctx.beginPath(); ctx.rect(z.l - 3, z.t - 3, z.r - z.l + 6, z.b - z.t + 6); ctx.clip();
      dessinerPoints(ctx, T, px, py, r.points.groupe, ids, 2.4, true);
      if (r.surligne) anneaux(ctx, T, px, py, r.surligne.indices);
      ctx.restore();
      if (ip === 0) S.bulleFn = bullePoints(S, px, py, function (k) {
        var l = [esc(nomCol(r.x)) + ' : ' + nf(r.points.x[k], 3), esc(nomCol(r.y)) + ' : ' + nf(r.points.y[k], 3)];
        if (coul !== 'aucune' && !M) l.unshift('<b>' + esc(ids(r.points.groupe[k]).lib) + '</b>');
        return l.join('<br>');
      });
      phrases.push(phrasePanneau(S, pan, M));
    });
    var items = [{ lib: 'zone classée humain', col: T.hum, zone: true }, { lib: 'zone classée bot', col: T.bot, zone: true }];
    if (coul === 'aucune') items.push({ lib: 'sessions', col: T.neutre, n: r.n });
    else r.groupes.forEach(function (g, i) { var id = ids(i); items.push({ lib: id.lib, col: id.col, forme: id.forme, n: M ? null : g.n }); });
    if (r.surligne) items.push({ lib: 'entourées : ' + libSurligne(S, r), anneau: true, n: M ? null : r.surligne.indices.length });
    legende(S, items, r.normalisation !== 'aucune' ? 'modèle appris sur colonnes ' + NORMS[r.normalisation] : null);
    var s = semaineTxt(S) + nf(r.n, 0) + ' sessions affichées. ' + phrases.map(maj).join(' ');
    if (M) s += ' ' + phraseMasque(S);
    resume(S, s);
    detail(S, null);
  }
  function libModele(pan, S) {
    var m = pan.modele || {}, s = pan.libelle && pan.libelle !== m.type ? pan.libelle : (MODELES[m.type] || m.type);
    var hp = [], pilotes = S ? Object.keys(S.curseurs || {}) : [];
    if (pan.libelle && pan.libelle !== m.type) {
      /* Libellé de l'auteur : n'ajouter que les réglages qu'un curseur fait bouger. */
      if (m.type === 'foret' && pilotes.indexOf('n_estimators') >= 0) hp.push(nf(m.n_estimators, 0) + ' arbre' + (m.n_estimators > 1 ? 's' : ''));
      if (pilotes.indexOf('max_depth') >= 0) hp.push('profondeur ' + (m.max_depth === null ? 'sans limite' : m.max_depth));
      if (pilotes.indexOf('k') >= 0) hp.push('k = ' + m.k);
      if (pilotes.indexOf('C') >= 0) hp.push('C = ' + nf(m.C, 3));
      return hp.length ? s + ' (' + hp.join(', ') + ')' : s;
    }
    if (m.type === 'foret' && m.n_estimators !== undefined) hp.push(nf(m.n_estimators, 0) + ' arbre' + (m.n_estimators > 1 ? 's' : ''));
    if ((m.type === 'arbre' || m.type === 'foret') && 'max_depth' in m) hp.push('profondeur ' + (m.max_depth === null ? 'sans limite' : m.max_depth));
    if (m.type === 'knn') hp.push('k = ' + m.k);
    if (m.type === 'logistique' && m.C !== undefined) hp.push('C = ' + nf(m.C, 3));
    return hp.length ? s + ' (' + hp.join(', ') + ')' : s;
  }
  function jugeSur(S, pan) {
    var m = pan.modele || {}, sem = S.etat.semaine;
    if (m.entraine_sur !== undefined && m.entraine_sur !== null && sem !== undefined && sem !== null && sem !== m.entraine_sur)
      return 'appris sur la semaine ' + m.entraine_sur + ', jugé sur la semaine ' + sem + ' (' + nf(pan.n.test, 0) + ' sessions)';
    return 'appris sur 70 % (' + nf(pan.n.apprentissage, 0) + ' sessions), jugé sur les 30 % mis de côté (' + nf(pan.n.test, 0) + ')';
  }
  function phrasePanneau(S, pan, M) {
    var s = libModele(pan, S) + ' : ' + jugeSur(S, pan);
    if (M || !pan.scores || !pan.scores.test) return s + '.';
    var t = pan.scores.test;
    var a = pan.scores.apprentissage;
    s += ' ; ' + nf(t.bots_attrapes, 0) + ' bots attrapés sur ' + nf(t.bots, 0) + ', ' + nf(t.humains_bloques, 0) + ' humains bloqués, F1 ' + nfx(t.f1, 3) +
      ', exactitude ' + pctx(t.accuracy, 1) + ' ; sur ce qu\'il a appris : F1 ' + nfx(a.f1, 3) + ', exactitude ' + pctx(a.accuracy, 1);
    if (pan.parametres && pan.parametres.coefficients) {
      var c = pan.parametres.coefficients, cols = (pan.modele && pan.modele.colonnes) || [S.spec.x, S.spec.y];
      s += ' ; décision' + (S.etat.normalisation && S.etat.normalisation !== 'aucune' ? ' (colonnes ' + NORMS[S.etat.normalisation] + ')' : '') + ' = ' + nf(pan.parametres.intercept, 3) + c.map(function (v, i) { return (v < 0 ? ' − ' : ' + ') + nf(Math.abs(v), 3) + ' × ' + cols[i]; }).join('');
    }
    return s + '.';
  }

  /* ------------------------------------------------------------------ clusters */
  function dClusters(S, r, T, w) {
    var h = hauteur(S, 380, w), M = masque(S);
    var ctx = preparerCanvas(S.canvas, w, h);
    var z = { l: 58, r: w - 14, t: 22, b: h - 40 };
    var lx = (S.spec.log || []).indexOf('x') >= 0, ly = (S.spec.log || []).indexOf('y') >= 0;
    var sx = echelle(r.axes.x, [z.l, z.r], lx ? 'log' : 'lin'), sy = echelle(r.axes.y, [z.b, z.t], ly ? 'log' : 'lin');
    axes(ctx, T, z, sx, sy, { fmtX: fmtAxe(r.axes.x, sx.type), fmtY: fmtAxe(r.axes.y, sy.type), titreX: titreAxe(r.x, lx), titreY: titreAxe(r.y, ly) });
    /* Étape affichée (pas à pas) : 0 = centres de départ, sans groupes. */
    var etapes = r.etapes, e = S.etat.etape, nEt = etapes ? etapes.length - 1 : 0;
    if (etapes && e !== null && e !== undefined && e >= nEt) { S.etat.etape = null; e = null; }
    var labels = r.labels, centres = r.centres, enCours = etapes && e !== null && e !== undefined;
    if (enCours) { labels = etapes[e].labels; centres = etapes[e].centres; }
    var revProfil = S.etat.revele && S.spec.revele && S.spec.revele.couleur === 'profil';
    var px = r.points.x.map(sx), py = r.points.y.map(sy);
    var prof = (revProfil || S.etat.surligne || r.surligne) ? lecteurColonne(S.spec, 'profil') : null;
    ctx.save(); ctx.beginPath(); ctx.rect(z.l - 4, z.t - 4, z.r - z.l + 8, z.b - z.t + 8); ctx.clip();
    var cles, ids;
    if (revProfil) {
      var vus = []; cles = r.points.rang.map(function (rg) { var p = prof(rg), i = vus.indexOf(p); if (i < 0) { vus.push(p); i = vus.length - 1; } return i; });
      ids = function (g) { return identite(T, 'profil', vus[g], g); };
      /* Le bruit s'efface, les membres des groupes restent nets. */
      ctx.globalAlpha = 1;
      var bruit = [], membres = [];
      labels.forEach(function (l, i) { (l === -1 ? bruit : membres).push(i); });
      ctx.globalAlpha = 0.35;
      dessinerPoints(ctx, T, bruit.map(function (i) { return px[i]; }), bruit.map(function (i) { return py[i]; }), bruit.map(function (i) { return cles[i]; }), ids, 2.2, false);
      ctx.globalAlpha = 1;
      dessinerPoints(ctx, T, membres.map(function (i) { return px[i]; }), membres.map(function (i) { return py[i]; }), membres.map(function (i) { return cles[i]; }), ids, 3, false);
    } else if (!labels) {
      cles = r.points.x.map(function () { return 0; });
      ids = function () { return identite(T, 'aucune'); };
      dessinerPoints(ctx, T, px, py, cles, ids, 2.4, false);
    } else {
      cles = labels;
      ids = function (g) { return identite(T, 'cluster', g); };
      dessinerPoints(ctx, T, px, py, cles, ids, 2.5, false);
    }
    if (r.surligne) anneaux(ctx, T, px, py, r.surligne.indices);
    /* Centres et leur trajet. */
    if (centres) {
      if (etapes) {
        ctx.save(); ctx.lineWidth = 1.4; ctx.setLineDash([3, 3]);
        for (var c = 0; c < centres.length; c++) {
          ctx.strokeStyle = T.ink; ctx.beginPath();
          var fin = enCours ? e : nEt;
          for (var k = 0; k <= fin; k++) { var cc = etapes[k].centres[c]; if (!cc) continue; var X = sx(cc[0]), Y = sy(cc[1]); if (k) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }
          ctx.stroke();
        }
        ctx.restore();
      }
      centres.forEach(function (cc, i) {
        if (!cc || cc[0] === null) return;
        var X = sx(cc[0]), Y = sy(cc[1]);
        ctx.lineWidth = 5; ctx.strokeStyle = T.surface; croix(ctx, X, Y, 7);
        ctx.lineWidth = 2.4; ctx.strokeStyle = revProfil || !labels ? T.ink : identite(T, 'cluster', i).col; croix(ctx, X, Y, 7);
      });
    }
    ctx.restore();
    /* Groupes : taille, étendue sur l'axe vertical, composition (révélée). */
    var nG = {}, ymin = {}, ymax = {}, compo = {};
    if (labels) labels.forEach(function (l, i) {
      nG[l] = (nG[l] || 0) + 1;
      var y = r.points.y[i]; ymin[l] = Math.min(ymin[l] === undefined ? Infinity : ymin[l], y); ymax[l] = Math.max(ymax[l] === undefined ? -Infinity : ymax[l], y);
      if (prof) { var p = prof(r.points.rang[i]); compo[l] = compo[l] || {}; compo[l][p] = (compo[l][p] || 0) + 1; }
    });
    var cl = Object.keys(nG).map(Number).sort(function (a, b) { return a - b; });
    var items;
    if (revProfil) {
      items = []; ORDRE_PROFILS.forEach(function (p) { var id = identite(T, 'profil', p); items.push({ lib: id.lib, col: id.col, forme: id.forme }); });
    } else if (!labels) items = [{ lib: 'sessions, pas encore groupées', col: T.neutre, n: r.points.x.length }];
    else items = cl.map(function (l) { var id = identite(T, 'cluster', l); return { lib: id.lib, col: id.col, forme: id.forme, n: nG[l] }; });
    if (centres) items.push({ lib: 'centres', col: T.ink, forme: 'croix' });
    if (r.surligne) items.push({ lib: 'entourées : ' + libSurligne(S, r), anneau: true, n: r.surligne.indices.length });
    legende(S, items, r.normalisation !== 'aucune' ? 'groupes calculés sur colonnes ' + NORMS[r.normalisation] : 'groupes calculés sur valeurs brutes');
    /* Résumé. */
    var m = r.modele, s = '';
    if (m.type === 'dbscan') s = 'DBSCAN, eps = ' + nf(m.eps, 3) + ', min_samples = ' + m.min_samples + ' : ' + nf(r.nGroupes, 0) + ' groupe' + (r.nGroupes > 1 ? 's' : '') + ', ' + nf(r.bruit, 0) + ' sessions en bruit sur ' + nf(labels.length, 0);
    else {
      s = 'k-means, k = ' + m.k + ' : ';
      if (enCours) s += e === 0 ? 'centres de départ, aucune session encore rattachée' : 'itération ' + e + ' sur ' + nEt;
      else s += nf(r.iterations, 0) + ' itérations, inertie finale ' + nf(r.inertie, 1);
    }
    if (labels && cl.length) s += ' ; tailles : ' + cl.filter(function (l) { return l !== -1; }).map(function (l) { return identite(T, 'cluster', l).lib + ' ' + nf(nG[l], 0); }).join(', ');
    if (r.surligne && labels && prof && !M) {
      var cible = S.spec.surligne && S.spec.surligne.filtre && S.spec.surligne.filtre.profil;
      if (cible) {
        var ou = cl.filter(function (l) { return compo[l] && compo[l][cible]; });
        s += ' ; ' + (r.surligne.libelle || cible) + ' : ' + ou.map(function (l) { return nf(compo[l][cible], 0) + ' dans le ' + identite(T, 'cluster', l).lib + ' (avec ' + nf(nG[l] - compo[l][cible], 0) + ' autres sessions)'; }).join(', ');
      }
    }
    if (revProfil && labels && !M) {
      var parts = cl.filter(function (l) { return l !== -1; }).map(function (l) {
        return identite(T, 'cluster', l).lib + ' : ' + ORDRE_PROFILS.filter(function (p) { return compo[l] && compo[l][p]; }).map(function (p) { return compo[l][p] + ' ' + PROFILS[p]; }).join(', ');
      });
      if (parts.length) s += ' ; composition par profil — ' + parts.join(' ; ');
    }
    s += '.';
    if (M) s += ' ' + phraseMasque(S);
    resume(S, s);
    if (labels && cl.length) {
      var ent = ['groupe', 'sessions', nomCol(r.y) + ' : de … à …'];
      var avecCompo = prof && !M && (revProfil || !S.spec.revele);
      if (avecCompo) ent.push('profils');
      detail(S, tableau(ent, cl.map(function (l) {
        var ligne = [identite(T, 'cluster', l).lib, nf(nG[l], 0), nf(ymin[l], 3) + ' – ' + nf(ymax[l], 3)];
        if (avecCompo) ligne.push(ORDRE_PROFILS.filter(function (p) { return compo[l] && compo[l][p]; }).map(function (p) { return PROFILS[p] + ' ' + compo[l][p]; }).join(', '));
        return ligne;
      })));
    } else detail(S, null);
    if (S.btnPas) {
      S.btnPas.disabled = !enCours;
      S.btnFin.disabled = !enCours;
      S.btnZero.disabled = enCours && e === 0;
    }
    S.bulleFn = bullePoints(S, px, py, function (i) {
      var l = [esc(nomCol(r.x)) + ' : ' + nf(r.points.x[i], 3), esc(nomCol(r.y)) + ' : ' + nf(r.points.y[i], 3)];
      if (labels) l.unshift('<b>' + esc(identite(T, 'cluster', labels[i]).lib) + '</b>');
      if (revProfil) l.push(esc(PROFILS[prof(r.points.rang[i])] || ''));
      return l.join('<br>');
    });
  }
  function croix(ctx, x, y, a) { ctx.beginPath(); ctx.moveTo(x - a, y - a); ctx.lineTo(x + a, y + a); ctx.moveTo(x + a, y - a); ctx.lineTo(x - a, y + a); ctx.stroke(); }

  /* ------------------------------------------------------------------ matrice de confusion */
  function dMatrice(S, r, T, w) {
    var M = masque(S) || !r.matrice, sc = r.scores, mat = r.matrice || [[0, 0], [0, 0]]; /* [[vn, fp], [fn, vp]] */
    var q = function (v) { return M ? '?' : nf(v, 0); };
    var semTxt = S.etat.semaine !== undefined && S.etat.semaine !== null ? 'semaine ' + S.etat.semaine : '';
    var m = S.spec.modele || {}, juge;
    if (m.entraine_sur !== undefined && S.etat.semaine !== undefined && S.etat.semaine !== m.entraine_sur) juge = 'appris sur toute la semaine ' + m.entraine_sur + ', jugé sur la ' + semTxt + ' entière (' + nf(r.n, 0) + ' sessions)';
    else juge = 'appris sur 70 % de la semaine ' + (m.entraine_sur || S.etat.semaine || '') + ', jugé sur les 30 % mis de côté (' + nf(r.n, 0) + ' sessions)';
    var html = '<div class="msc-mat-t"><b>' + esc(S.spec.modele.libelle || MODELES[m.type] || m.type) + '</b> · ' + esc(juge) + ' · seuil ' + esc(nf(r.seuil, 3)) + '</div>' +
      '<div class="msc-mat-w"><table class="msc-mat"><caption class="msc-sr">Matrice de confusion : lignes = vérité (étiquette), colonnes = prédiction du modèle</caption>' +
      '<thead><tr><td class="coin">vérité ↓ · prédiction →</td><th scope="col">prédit humain</th><th scope="col">prédit bot</th></tr></thead><tbody>' +
      '<tr><th scope="row">humain</th><td class="ok">' + cell(q(mat[0][0]), 'humains laissés passer') + '</td><td class="ko">' + cell(q(mat[0][1]), 'humains bloqués') + '</td></tr>' +
      '<tr><th scope="row">bot</th><td class="ko">' + cell(q(mat[1][0]), 'bots ratés') + '</td><td class="ok">' + cell(q(mat[1][1]), 'bots attrapés') + '</td></tr>' +
      '</tbody></table>';
    var sc0 = sc || {}, met = [['exactitude', sc0.accuracy], ['précision', sc0.precision], ['rappel', sc0.rappel], ['F1', sc0.f1]];
    html += '<dl class="msc-met">' + met.map(function (x) { return '<div><dt>' + x[0] + '</dt><dd>' + (M ? '?' : (x[0] === 'F1' ? nfx(x[1], 3) : pctx(x[1], 1))) + '</dd></div>'; }).join('') +
      '<div class="msc-naif"><dt>« toujours humain »</dt><dd>' + (M ? '?' : 'exactitude ' + pctx(r.naif.accuracy, 1)) + '</dd></div></dl></div>';
    html += '<canvas class="msc-mini" role="img" aria-label="Courbe précision-rappel du modèle, avec le point du seuil courant"></canvas>';
    S.html.innerHTML = html;
    var cv = S.html.querySelector('canvas');
    var cote = w >= 560;
    S.html.classList.toggle('msc-cote', cote);
    var cw = cote ? Math.min(260, Math.floor(w * 0.36)) : Math.min(w, 340), chh = cote ? 220 : 200;
    var ctx = preparerCanvas(cv, cw, chh);
    var z = { l: 44, r: cw - 22, t: 22, b: chh - 34 };
    var sx = echelle([0, 1], [z.l, z.r], 'lin'), sy = echelle([0, 1], [z.b, z.t], 'lin');
    axes(ctx, T, z, sx, sy, { ticksX: [0, 0.5, 1], ticksY: [0, 0.5, 1], fmtX: function (v) { return pct(v, 0); }, fmtY: function (v) { return pct(v, 0); }, titreX: 'rappel', titreY: 'précision' });
    if (M) {
      texte(ctx, T, 'courbe cachée', (z.l + z.r) / 2, (z.t + z.b) / 2, { align: 'center', base: 'middle', couleur: T.ink2 });
    } else {
      courbeMarches(ctx, T, r.courbe_pr.rappel, r.courbe_pr.precision, sx, sy, T.acc);
      var x = sx(r.point_pr.rappel), y = sy(r.point_pr.precision);
      ctx.fillStyle = T.ink; ctx.strokeStyle = T.surface; ctx.lineWidth = 2; marque(ctx, 'rond', x, y, 5); ctx.fill(); ctx.stroke();
    }
    legende(S, []);
    var s = semTxt ? 'Semaine ' + S.etat.semaine.toString() + ', ' : '';
    s += 'seuil ' + nf(r.seuil, 3) + ' : ';
    if (M) s += phraseMasque(S);
    else s += nf(mat[1][1], 0) + ' bots attrapés, ' + nf(mat[1][0], 0) + ' ratés, ' + nf(mat[0][1], 0) + ' humains bloqués, ' + nf(mat[0][0], 0) +
      ' laissés passer ; exactitude ' + pctx(sc.accuracy, 1) + ', précision ' + pctx(sc.precision, 1) + ', rappel ' + pctx(sc.rappel, 1) + ', F1 ' + nfx(sc.f1, 3) +
      ' ; « toujours humain » ferait ' + pctx(r.naif.accuracy, 1) + ' d\'exactitude.';
    resume(S, s);
    detail(S, null);
  }
  function cell(v, lib) { return '<span class="n">' + v + '</span><span class="l">' + lib + '</span>'; }
  function courbeMarches(ctx, T, xs, ys, sx, sy, col) {
    ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath();
    for (var i = 0; i < xs.length; i++) {
      var X = sx(xs[i]), Y = sy(ys[i]);
      if (!i) ctx.moveTo(X, Y); else { ctx.lineTo(X, sy(ys[i - 1])); ctx.lineTo(X, Y); }
    }
    ctx.stroke(); ctx.restore();
  }

  /* ------------------------------------------------------------------ courbes */
  function dCourbe(S, r, T, w) {
    if (r.mesure === 'chronique') return dChronique(S, r, T, w);
    var h = hauteur(S, 300, w);
    var ctx = preparerCanvas(S.canvas, w, h);
    var z = { l: 50, r: w - 16, t: 22, b: h - 40 };
    var cA = T.c[0], cV = T.c[1];
    if (r.mesure === 'validation' || r.mesure === 'apprentissage') {
      var pts = r.points, cat = r.mesure === 'validation';
      var xs = pts.map(function (p, i) { return cat ? i : p.taille; });
      var sx = cat ? echelle([-0.4, pts.length - 0.6], [z.l, z.r], 'lin') : echelle([0, Math.max.apply(null, xs) * 1.04], [z.l, z.r], 'lin');
      var lo = Math.min.apply(null, pts.map(function (p) { return Math.min(p.entrainement, p.validation - (p.ecart_type || 0)); }));
      var sy = echelle([Math.max(0, Math.floor(lo * 10) / 10 - 0.05), 1.0], [z.b, z.t], 'lin');
      var nomP = cat ? (r.param === 'max_depth' ? 'profondeur maximale de l\'arbre' : r.param) : 'sessions apprises par pli';
      axes(ctx, T, z, sx, sy, { ticksX: cat ? xs : null, grilleX: !cat,
        fmtX: cat ? function (i) { var v = pts[Math.round(i)].valeur; return v === null ? 'sans limite' : nf(v, 3); } : function (v) { return nf(v, 0); },
        fmtY: function (v) { return nfx(v, 2); }, titreX: nomP, titreY: 'F1 (moyenne des 5 plis)' });
      /* Bande ± un écart-type de la validation. */
      if (pts[0].ecart_type !== undefined) {
        ctx.fillStyle = alpha(cV, 0.15); ctx.beginPath();
        pts.forEach(function (p, i) { var X = sx(xs[i]), Y = sy(Math.min(1, p.validation + p.ecart_type)); if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
        for (var i = pts.length - 1; i >= 0; i--) ctx.lineTo(sx(xs[i]), sy(Math.max(0, pts[i].validation - pts[i].ecart_type)));
        ctx.closePath(); ctx.fill();
      }
      ligne(ctx, T, xs.map(sx), pts.map(function (p) { return sy(p.entrainement); }), cA, 'carre', [6, 3]);
      ligne(ctx, T, xs.map(sx), pts.map(function (p) { return sy(p.validation); }), cV, 'rond');
      var cur = r.courant, ic = cur ? pts.indexOf(pts.filter(function (p) { return p === cur || (cat ? p.valeur === cur.valeur : p.taille === cur.taille); })[0]) : -1;
      if (ic >= 0) {
        var X = sx(xs[ic]);
        ctx.save(); ctx.strokeStyle = T.ink; ctx.lineWidth = 1.2; ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(X, z.t); ctx.lineTo(X, z.b); ctx.stroke(); ctx.restore();
        var Ya = sy(pts[ic].entrainement), Yv = sy(pts[ic].validation), droite = X < z.r - 110;
        texte(ctx, T, 'apprentissage ' + nfx(pts[ic].entrainement, 3), X + (droite ? 8 : -8), Ya - 8, { align: droite ? 'left' : 'right', couleur: T.ink, gras: true, fond: T.surface });
        texte(ctx, T, 'validation ' + nfx(pts[ic].validation, 3), X + (droite ? 8 : -8), Yv + 16, { align: droite ? 'left' : 'right', couleur: T.ink, gras: true, fond: T.surface });
      }
      legende(S, [{ lib: 'F1 d\'apprentissage (ce que le modèle a vu)', col: cA, ligne: true, forme: 'carre', tirets: [6, 3] }, { lib: 'F1 de validation croisée (5 plis), bande ± un écart-type', col: cV, ligne: true, forme: 'rond' }]);
      var s = (cat ? 'Selon la ' + nomP : 'Selon le nombre de sessions apprises') + ' : ';
      if (ic >= 0) s += (cat ? 'à ' + valCurseur(pts[ic].valeur) : 'avec ' + nf(pts[ic].taille, 0) + ' sessions') + ', F1 d\'apprentissage ' + nfx(pts[ic].entrainement, 3) + ', de validation ' + nfx(pts[ic].validation, 3) + ' ; ';
      var best = pts.reduce(function (a, p) { return p.validation > a.validation ? p : a; }, pts[0]);
      s += 'validation la plus haute ' + nfx(best.validation, 3) + (cat ? ' à ' + valCurseur(best.valeur) : ' avec ' + nf(best.taille, 0) + ' sessions') + '.';
      resume(S, s);
      detail(S, tableau([cat ? nomP : 'sessions apprises', 'F1 apprentissage', 'F1 validation'].concat(cat ? ['écart-type validation'] : []),
        pts.map(function (p) { var l = [cat ? valCurseur(p.valeur) : nf(p.taille, 0), nfx(p.entrainement, 3), nfx(p.validation, 3)]; if (cat) l.push(nfx(p.ecart_type, 3)); return l; })));
      S.bulleFn = function (mx) {
        var bi = 0, bd = Infinity; xs.forEach(function (x, i) { var d = Math.abs(sx(x) - mx); if (d < bd) { bd = d; bi = i; } });
        if (bd > 40) return null;
        var p = pts[bi];
        return '<b>' + esc(cat ? valCurseur(p.valeur) : nf(p.taille, 0) + ' sessions') + '</b><br>apprentissage ' + nfx(p.entrainement, 3) + '<br>validation ' + nfx(p.validation, 3);
      };
      return;
    }
    /* pr ou roc */
    var pr = r.mesure === 'pr', c = r.courbe;
    var X0 = pr ? c.rappel : c.fpr, Y0 = pr ? c.precision : c.tpr;
    var sx2 = echelle([0, 1], [z.l, z.r], 'lin'), sy2 = echelle([0, 1.02], [z.b, z.t], 'lin');
    axes(ctx, T, z, sx2, sy2, { ticksX: [0, 0.25, 0.5, 0.75, 1], ticksY: [0, 0.25, 0.5, 0.75, 1], fmtX: function (v) { return pct(v, 0); }, fmtY: function (v) { return pct(v, 0); },
      titreX: pr ? 'rappel (part des bots attrapés)' : 'taux de faux positifs (humains bloqués)', titreY: pr ? 'précision (part de vrais bots parmi les bloqués)' : 'taux de vrais positifs (rappel)' });
    if (pr) courbeMarches(ctx, T, X0, Y0, sx2, sy2, cV);
    else ligne(ctx, T, X0.map(sx2), Y0.map(sy2), cV, null);
    var co = r.courant;
    if (co) {
      var px = sx2(pr ? co.rappel : (co.humains ? co.humains_bloques / co.humains : 0)), py = sy2(pr ? co.precision : co.rappel);
      ctx.fillStyle = T.ink; ctx.strokeStyle = T.surface; ctx.lineWidth = 2; marque(ctx, 'rond', px, py, 5.5); ctx.fill(); ctx.stroke();
      var dr = px < z.r - 150;
      texte(ctx, T, 'seuil ' + nf(S.etat.curseurs.seuil, 3), px + (dr ? 9 : -9), py - 9, { align: dr ? 'left' : 'right', couleur: T.ink, gras: true, fond: T.surface });
    }
    legende(S, [{ lib: pr ? 'courbe précision-rappel' : 'courbe ROC', col: cV, ligne: true }, { lib: 'seuil courant', col: T.ink, forme: 'rond' }]);
    var s2 = semaineTxt(S) + (pr ? 'précision moyenne ' + nfx(r.precision_moyenne, 3) : 'aire sous la courbe ' + nfx(r.auc, 3));
    if (co) s2 += ' ; au seuil ' + nf(S.etat.curseurs.seuil, 3) + ' : rappel ' + pctx(co.rappel, 1) + ', précision ' + pctx(co.precision, 1) + ', ' + nf(co.bots_attrapes, 0) + ' bots attrapés sur ' + nf(co.bots, 0) + ', ' + nf(co.humains_bloques, 0) + ' humains bloqués sur ' + nf(co.humains, 0);
    resume(S, s2 + '.');
    var lignesT = [];
    if (pr) for (var k = 0; k < c.seuils.length; k++) lignesT.push([nf(c.seuils[k], 4), pctx(c.rappel[k], 1), pctx(c.precision[k], 1)]);
    detail(S, pr && lignesT.length <= 60 ? tableau(['seuil (probabilité au moins)', 'rappel', 'précision'], lignesT) : null);
    S.bulleFn = null;
  }
  function ligne(ctx, T, X, Y, col, forme, tirets) {
    ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.setLineDash(tirets || []); ctx.beginPath();
    X.forEach(function (x, i) { if (i) ctx.lineTo(x, Y[i]); else ctx.moveTo(x, Y[i]); });
    ctx.stroke(); ctx.setLineDash([]);
    if (forme) { ctx.fillStyle = col; ctx.strokeStyle = T.surface; ctx.lineWidth = 1.5; X.forEach(function (x, i) { marque(ctx, forme, x, Y[i], 4); ctx.fill(); ctx.stroke(); }); }
    ctx.restore();
  }

  /* Chronique : un petit graphique par série, axe des jours commun (jamais deux échelles). */
  var SERIES = {
    psi: { lib: 'PSI de ', fmt: function (v) { return nf(v, 3); } },
    part_bot: { lib: 'part des sessions classées bot', fmt: function (v) { return pctx(v, 1); } },
    rappel: { lib: 'rappel, connu en retard', fmt: function (v) { return pctx(v, 1); } }
  };
  function dChronique(S, r, T, w) {
    var M = masque(S), jours = r.jours, series = (S.spec.series || ['psi']).filter(function (k) { return jours.some(function (j) { return typeof j[k] === 'number'; }); });
    var hp = w < 520 ? 120 : 130, h = S.spec.hauteur || (hp * series.length + 40);
    var ctx = preparerCanvas(S.canvas, w, h);
    var l = 56, rr = w - 14, n = jours.length;
    var sx = echelle([-0.5, n - 0.5], [l, rr], 'lin');
    var sa = S.etat.curseurs.seuil_alerte;
    var cols = [T.c[0], T.c[1], T.c[2]];
    series.forEach(function (k, si) {
      var t = 22 + si * hp, b = t + hp - 34;
      var vals = jours.map(function (j) { return j[k]; });
      var max = k === 'psi' ? Math.max(0.3, (sa || 0) * 1.2, Math.max.apply(null, vals.filter(nombre))) * 1.08 : k === 'rappel' ? 1 : Math.max(0.1, Math.max.apply(null, vals.filter(nombre)) * 1.25);
      var sy = echelle([0, max], [b, t], 'lin');
      var z = { l: l, r: rr, t: t, b: b };
      axes(ctx, T, z, sx, sy, { ticksX: [], grilleX: false, ticksY: graduations([0, max], 'lin', 3), fmtY: k === 'psi' ? SERIES.psi.fmt : function (v) { return pct(v, 0); } });
      texte(ctx, T, (k === 'psi' ? SERIES.psi.lib + nomCol(S.spec.x) : SERIES[k].lib) + (k === 'rappel' && r.retard_rappel ? ' (' + r.retard_rappel + ' jours plus tard)' : ''), l + 2, t - 6, { couleur: T.ink, gras: true, taille: 11.5 });
      /* Séparation des semaines. */
      jours.forEach(function (j, i) {
        if (i && semaineDe(j.jour) !== semaineDe(jours[i - 1].jour)) {
          var X = (sx(i) + sx(i - 1)) / 2;
          ctx.save(); ctx.strokeStyle = T.line; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(X, t); ctx.lineTo(X, b); ctx.stroke(); ctx.restore();
          if (si === 0) { texte(ctx, T, '← semaine 1', X - 4, t + 12, { align: 'right', taille: 10.5 }); texte(ctx, T, 'semaine 2 →', X + 4, t + 12, { taille: 10.5 }); }
        }
      });
      if (k === 'psi' && sa !== undefined) {
        var Ys = sy(sa);
        ctx.save(); ctx.strokeStyle = T.warn; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]); ctx.beginPath(); ctx.moveTo(l, Ys); ctx.lineTo(rr, Ys); ctx.stroke(); ctx.restore();
        /* Étiquette sur la ligne du titre, à droite : posée sur le pointillé, elle couvrait les points du PSI à 390 px. */
        ctx.save(); ctx.strokeStyle = T.warn; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]); ctx.beginPath(); ctx.moveTo(rr - 18, t - 10); ctx.lineTo(rr, t - 10); ctx.stroke(); ctx.restore();
        texte(ctx, T, 'seuil d\'alerte ' + nf(sa, 2), rr - 22, t - 6, { align: 'right', couleur: T.ink, taille: 11 });
      }
      var X = jours.map(function (j, i) { return sx(i); }), Y = vals.map(function (v) { return nombre(v) ? sy(v) : NaN; });
      ligne(ctx, T, X, Y, cols[si % 3], null);
      jours.forEach(function (j, i) {
        if (!nombre(vals[i])) return;
        var alerte = k === 'psi' && sa !== undefined && vals[i] > sa;
        ctx.fillStyle = alerte ? T.warn : cols[si % 3]; ctx.strokeStyle = T.surface; ctx.lineWidth = 1.5;
        marque(ctx, alerte ? 'triangle' : 'rond', X[i], Y[i], alerte ? 5.5 : 3.6); ctx.fill(); ctx.stroke();
      });
      if (si === series.length - 1) {
        var der = -1e9;
        jours.forEach(function (j, i) {
          var s = j.date ? +j.date.slice(8, 10) + '/' + j.date.slice(5, 7) : String(j.jour);
          ctx.font = '11px ' + T.font;
          var ww = ctx.measureText(s).width;
          if (sx(i) - ww / 2 < der + 4) return;
          texte(ctx, T, s, sx(i), b + 15, { align: 'center', taille: 11 }); der = sx(i) + ww / 2;
        });
      }
    });
    var items = series.map(function (k, si) { return { lib: k === 'psi' ? 'PSI, jour contre semaine de référence' : SERIES[k].lib, col: cols[si % 3], ligne: true, forme: 'rond' }; });
    if (series.indexOf('psi') >= 0 && sa !== undefined) items.push({ lib: 'jour en alerte (PSI au-dessus du seuil)', col: T.warn, forme: 'triangle' });
    legende(S, items);
    /* Résumé par semaine. */
    var parts = [];
    [1, 2].forEach(function (sem) {
      var js = jours.filter(function (j) { return semaineDe(j.jour) === sem; });
      if (!js.length) return;
      var p = 'Semaine ' + sem + ' : ';
      var bouts = [];
      if (series.indexOf('psi') >= 0) {
        var al = js.filter(function (j) { return sa !== undefined && j.psi > sa; });
        bouts.push('PSI de ' + nf(min(js, 'psi'), 3) + ' à ' + nf(max2(js, 'psi'), 3) + (sa !== undefined ? ', ' + al.length + ' jour' + (al.length > 1 ? 's' : '') + ' en alerte' + (al.length ? ' (' + al.map(function (j) { return +j.date.slice(8, 10) + '/' + j.date.slice(5, 7); }).join(', ') + ')' : '') : ''));
      }
      if (series.indexOf('part_bot') >= 0) bouts.push('part classée bot de ' + pctx(min(js, 'part_bot'), 1) + ' à ' + pctx(max2(js, 'part_bot'), 1));
      if (series.indexOf('rappel') >= 0 && !M) bouts.push('rappel de ' + pctx(min(js, 'rappel'), 1) + ' à ' + pctx(max2(js, 'rappel'), 1));
      parts.push(p + bouts.join(', '));
    });
    var s = parts.join(' ; ') + '.';
    if (M) s += ' ' + phraseMasque(S);
    resume(S, s);
    var ent = ['jour', 'sessions'].concat(M ? [] : ['bots (étiquette)']).concat(series.filter(function (k) { return !(M && k === 'rappel'); }).map(function (k) { return k === 'psi' ? 'PSI' : SERIES[k].lib; }));
    detail(S, tableau(ent, jours.map(function (j) {
      var li = [j.date || String(j.jour), nf(j.sessions, 0)];
      if (!M) li.push(nf(j.bots, 0));
      series.forEach(function (k) { if (!(M && k === 'rappel')) li.push(SERIES[k].fmt(j[k])); });
      return li;
    })));
    S.bulleFn = function (mx) {
      var i = Math.round(sx.inv(mx));
      if (i < 0 || i >= n) return null;
      var j = jours[i], l2 = ['<b>' + esc(j.date || j.jour) + '</b>', nf(j.sessions, 0) + ' sessions'];
      series.forEach(function (k) { if (!(M && k === 'rappel')) l2.push((k === 'psi' ? 'PSI' : SERIES[k].lib) + ' : ' + SERIES[k].fmt(j[k])); });
      return l2.join('<br>');
    };
  }
  function semaineDe(jour) { return jour <= 8 ? 1 : 2; }
  function nombre(v) { return typeof v === 'number' && isFinite(v); }
  function min(js, k) { return Math.min.apply(null, js.map(function (j) { return j[k]; }).filter(nombre)); }
  function max2(js, k) { return Math.max.apply(null, js.map(function (j) { return j[k]; }).filter(nombre)); }

  /* ------------------------------------------------------------------ dérive */
  function dDerive(S, r, T, w) {
    var h = hauteur(S, 290, w);
    var ctx = preparerCanvas(S.canvas, w, h);
    var z = { l: 50, r: w - 14, t: 22, b: h - 40 };
    var nb = r.bords.length - 1, hr = r.histogrammes.reference, hc = r.histogrammes.courante;
    var max = Math.max.apply(null, hr.concat(hc)) * 1.1 || 1;
    var sx = echelle([r.bords[0], r.bords[nb]], [z.l, z.r], 'lin'), sy = echelle([0, max], [z.b, z.t], 'lin');
    axes(ctx, T, z, sx, sy, { grilleX: false, fmtX: fmtAxe([r.bords[0], r.bords[nb]], 'lin'), fmtY: function (v) { return pct(v, 0); }, titreX: nomCol(r.x), titreY: 'part des sessions de la semaine' });
    var cR = T.c[0], cC = T.c[1];
    /* Bornes des tranches du PSI. */
    ctx.save(); ctx.strokeStyle = alpha(T.ink2, 0.5); ctx.setLineDash([2, 3]);
    (r.tranches.bornes || []).forEach(function (b) { if (!isFinite(b)) return; var X = sx(b); if (X <= z.l || X >= z.r) return; ctx.beginPath(); ctx.moveTo(X, z.t); ctx.lineTo(X, z.b); ctx.stroke(); });
    ctx.restore();
    var marches = function (v) { var p = []; for (var k = 0; k < nb; k++) { p.push([sx(r.bords[k]), sy(v[k])]); p.push([sx(r.bords[k + 1]), sy(v[k])]); } return p; };
    var pR = marches(hr), pC = marches(hc);
    ctx.fillStyle = alpha(cR, 0.28); ctx.beginPath(); ctx.moveTo(z.l, z.b); pR.forEach(function (p) { ctx.lineTo(p[0], p[1]); }); ctx.lineTo(z.r, z.b); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = cR; ctx.lineWidth = 1.5; ctx.beginPath(); pR.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.stroke();
    ctx.fillStyle = motif(ctx, T, cC, 1); ctx.globalAlpha = 0.7; ctx.beginPath(); ctx.moveTo(z.l, z.b); pC.forEach(function (p) { ctx.lineTo(p[0], p[1]); }); ctx.lineTo(z.r, z.b); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    ctx.strokeStyle = cC; ctx.lineWidth = 2; ctx.beginPath(); pC.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); ctx.stroke();
    var ntr = (r.tranches.reference || []).length;
    legende(S, [{ lib: 'semaine ' + r.reference + ' (référence)', col: cR, zone: true, n: r.n.reference }, { lib: 'semaine ' + r.courante, col: cC, barre: true, motif: 1, n: r.n.courante }, { lib: 'bornes des ' + ntr + ' tranches du PSI', col: T.ink2, ligne: true, tirets: [2, 3] }]);
    var f = S.spec.filtres ? S.spec.filtres[S.etat.filtre || 0].libelle : 'toutes les sessions';
    resume(S, f.charAt(0).toUpperCase() + f.slice(1) + ' : PSI ' + nfx(r.psi, 3) + ' avec ' + ntr + ' tranches ; Kolmogorov-Smirnov ' + nfx(r.ks.statistique, 3) + ', p = ' + pval(r.ks.p) +
      ' ; médiane ' + nf(r.medianes.reference, 3) + ' en semaine ' + r.reference + ', ' + nf(r.medianes.courante, 3) + ' en semaine ' + r.courante + ' (' + nf(r.n.reference, 0) + ' et ' + nf(r.n.courante, 0) + ' sessions).');
    var bo = r.tranches.bornes || [];
    detail(S, tableau(['tranche', 'part semaine ' + r.reference, 'part semaine ' + r.courante], (r.tranches.reference || []).map(function (p, i) {
      var a = bo[i], b = bo[i + 1];
      return [(isFinite(a) ? nf(a, 3) : '−∞') + ' à ' + (isFinite(b) ? nf(b, 3) : '+∞'), pct(p), pct(r.tranches.courante[i])];
    })));
    S.bulleFn = function (mx) {
      var k = Math.floor((sx.inv(mx) - r.bords[0]) / (r.bords[1] - r.bords[0]));
      if (k < 0 || k >= nb) return null;
      return '<b>de ' + esc(nf(r.bords[k], 3)) + ' à ' + esc(nf(r.bords[k + 1], 3)) + '</b><br>semaine ' + r.reference + ' : ' + pct(hr[k]) + '<br>semaine ' + r.courante + ' : ' + pct(hc[k]);
    };
  }

  /* ------------------------------------------------------------------ vue 3D */
  function dVue3d(S, r, T, w) {
    var h = hauteur(S, 420, w), M = masque(S);
    var ctx = preparerCanvas(S.canvas, w, h);
    var cx = w / 2, cy = (h - 18) / 2, k = echelle3D(w, h - 18);
    var vue = S.vue;
    var pr = ML.vue3d.projeter(r.points, vue);
    /* Cube de -1 à 1 : arêtes discrètes, les trois axes partant du même coin plus marqués. */
    var coins = [];
    for (var c = 0; c < 8; c++) coins.push([c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1]);
    var pc = ML.vue3d.projeter(coins, vue);
    var P = function (p) { return [cx + p.x * k, cy - p.y * k]; };
    ctx.save(); ctx.lineWidth = 1;
    for (var a = 0; a < 8; a++) for (var b = a + 1; b < 8; b++) {
      var d = a ^ b; if (d !== 1 && d !== 2 && d !== 4) continue;
      var u = P(pc[a]), v = P(pc[b]);
      ctx.strokeStyle = a === 0 ? T.ink2 : alpha(T.ink2, 0.28); ctx.lineWidth = a === 0 ? 1.4 : 1;
      ctx.beginPath(); ctx.moveTo(u[0], u[1]); ctx.lineTo(v[0], v[1]); ctx.stroke();
    }
    ctx.restore();
    var ax = [pc[0], pc[1], pc[2], pc[4]];
    var coul = couleurAffichee(S);
    var ordre = pr.map(function (p, i) { return i; }).sort(function (a, b) { return pr[b].profondeur - pr[a].profondeur; });
    var surl = {}; (r.surligne ? r.surligne.indices : []).forEach(function (i) { surl[i] = true; });
    var ids = r.groupes.map(function (g, i) { return identite(T, coul, g.cle, i); });
    ordre.forEach(function (i) {
      var p = P(pr[i]), id = ids[r.groupe[i]], f = 4 / (4 + pr[i].profondeur);
      var rad = 2.3 * f;
      if (r.surligne && !surl[i]) { ctx.fillStyle = alpha(id.col, coul === 'aucune' ? 0.2 : 0.3); marque(ctx, id.forme, p[0], p[1], rad * 0.85); ctx.fill(); return; }
      ctx.fillStyle = r.surligne && coul === 'aucune' ? T.acc : alpha(id.col, r.surligne ? 1 : (coul === 'aucune' ? 0.55 : 0.8));
      marque(ctx, id.forme, p[0], p[1], r.surligne ? rad * 1.3 : rad); ctx.fill();
      if (r.surligne) { ctx.strokeStyle = T.ink; ctx.lineWidth = 0.8; ctx.stroke(); }
    });
    [1, 2, 3].forEach(function (i) {
      var b = P(ax[i]), o = P(ax[0]), s0 = nomCol(r.axes[i - 1]).replace(/ \(.*\)$/, '');
      ctx.font = '11.5px ' + T.font;
      var tw = ctx.measureText(s0).width;
      /* Libellé au bout de l'axe, poussé vers l'extérieur et gardé dans le cadre. */
      var dx = b[0] - o[0], dy = b[1] - o[1], n = Math.sqrt(dx * dx + dy * dy) || 1;
      var x = b[0] + dx / n * 10, y = b[1] + dy / n * 10 + 4;
      x = Math.max(4 + tw / 2, Math.min(w - 4 - tw / 2, x)); y = Math.max(14, Math.min(h - 24, y));
      texte(ctx, T, s0, x, y, { align: 'center', couleur: T.ink, fond: T.surface, taille: 11.5 });
    });
    texte(ctx, T, 'azimut ' + Math.round(vue.azimut) + '°, élévation ' + Math.round(vue.elevation) + '° · glisser ou flèches pour tourner', 8, h - 8, { taille: 10.5 });
    var items = coul === 'aucune' ? [{ lib: 'sessions', col: T.neutre, n: r.points.length }] : r.groupes.map(function (g, i) { return { lib: ids[i].lib, col: ids[i].col, forme: ids[i].forme, n: M ? null : g.n }; });
    if (r.surligne) items.push({ lib: 'mises en avant : ' + libSurligne(S, r), col: coul === 'aucune' ? T.acc : T.ink, forme: 'rond', n: M ? null : r.surligne.indices.length });
    legende(S, items, r.normalisation !== 'aucune' ? 'axes ' + NORMS[r.normalisation] : null);
    var s = nf(r.points.length, 0) + ' sessions en trois dimensions : ' + r.axes.map(nomCol).join(', ') + '. Vue : azimut ' + Math.round(vue.azimut) + '°, élévation ' + Math.round(vue.elevation) + '°.';
    if (r.surligne && !M) s += ' ' + nf(r.surligne.indices.length, 0) + ' sessions mises en avant (' + (r.surligne.libelle || '') + ').';
    if (coul !== 'aucune' && !M) s += ' ' + r.groupes.map(function (g, i) { return ids[i].lib + ' ' + nf(g.n, 0); }).join(', ') + '.';
    if (M) s += ' ' + phraseMasque(S);
    resume(S, s);
    detail(S, null);
    S.bulleFn = null;
  }
  /* Facteur d'échelle constant qui garde le cube dans le cadre quelle que soit la vue. */
  var R3D = null;
  function echelle3D(w, h) {
    if (R3D === null) {
      var coins = [], m = 0;
      for (var c = 0; c < 8; c++) coins.push([c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1]);
      for (var az = 0; az < 360; az += 15) for (var el = -85; el <= 85; el += 17)
        ML.vue3d.projeter(coins, { azimut: az, elevation: el }).forEach(function (p) { m = Math.max(m, Math.abs(p.x), Math.abs(p.y)); });
      R3D = m || 1;
    }
    return Math.min(w / 2 - 8, h / 2 - 8) / R3D;
  }
  function brancher3D(S) {
    var cv = S.canvas;
    cv.setAttribute('tabindex', '0');
    cv.setAttribute('aria-label', (S.spec.description || '') + ' Flèches gauche et droite : tourner ; haut et bas : incliner.');
    var tourner = function (da, de) {
      S.vue.azimut = ((S.vue.azimut + da) % 360 + 360) % 360;
      S.vue.elevation = Math.max(-89, Math.min(89, S.vue.elevation + de));
      if (!S.raf) S.raf = requestAnimationFrame(function () { S.raf = 0; dessiner(S); });
    };
    cv.addEventListener('keydown', function (e) {
      var m = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, 6], ArrowDown: [0, -6] }[e.key];
      if (!m) return;
      e.preventDefault(); tourner(m[0], m[1]);
    });
    var glisse = null;
    cv.addEventListener('pointerdown', function (e) { glisse = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); cv.classList.add('msc-glisse'); });
    cv.addEventListener('pointermove', function (e) {
      if (!glisse) return;
      tourner((e.clientX - glisse.x) * 0.5, (e.clientY - glisse.y) * 0.4);
      glisse = { x: e.clientX, y: e.clientY };
    });
    var fin = function () { glisse = null; cv.classList.remove('msc-glisse'); };
    cv.addEventListener('pointerup', fin); cv.addEventListener('pointercancel', fin);
    cv.style.touchAction = 'none';
  }

  /* ------------------------------------------------------------------ barres (HTML) */
  function dBarres(S, r, T, w) {
    var maxPar = {};
    r.panneaux.forEach(function (p) { p.barres.forEach(function (b) { maxPar[p.importance] = Math.max(maxPar[p.importance] || 0, Math.abs(b.valeur)); }); });
    var html = '<div class="msc-bars">';
    var phrases = [];
    r.panneaux.forEach(function (p) {
      var max = maxPar[p.importance] || 1, signe = p.importance === 'coefficients';
      html += '<section class="msc-bar-p"><h4>' + esc(p.libelle) + '<span>' + esc(IMPORTANCES[p.importance] || p.importance) + '</span></h4><ol>';
      p.barres.forEach(function (b) {
        var part = Math.abs(b.valeur) / max * (signe ? 50 : 100);
        var style = signe ? (b.valeur >= 0 ? 'left:50%;width:' + part + '%' : 'left:' + (50 - part) + '%;width:' + part + '%') : 'left:0;width:' + part + '%';
        var cls = signe ? (b.valeur >= 0 ? 'pos' : 'neg') : '';
        html += '<li><code>' + esc(b.colonne) + '</code><span class="msc-bar-t' + (signe ? ' sg' : '') + '"><i class="' + cls + '" style="' + style + '"></i></span><span class="msc-bar-v">' + esc(signe ? (b.valeur < 0 ? '−' : '+') + nfx(Math.abs(b.valeur), 2) : nfx(b.valeur, 3)) + '</span></li>';
      });
      html += '</ol>' + (signe ? '<p class="msc-bar-n">à droite, la colonne pousse vers « bot » ; à gauche, vers « humain »</p>' : '') + '</section>';
      phrases.push(p.libelle + ', ' + (IMPORTANCES[p.importance] || p.importance) + ' : ' + p.barres.slice(0, 3).map(function (b) { return b.colonne + ' ' + nf(b.valeur, 3); }).join(', '));
    });
    html += '</div>';
    S.html.innerHTML = html;
    legende(S, []);
    resume(S, phrases.join(' ; ') + '.');
    detail(S, null);
  }

  /* ------------------------------------------------------------------ info-bulle */
  function brancherSouris(S) {
    var cv = function (e) { return e.target === S.canvas || e.target === S.canvas2; };
    S.plot.addEventListener('pointermove', function (e) {
      if (!cv(e) || !S.bulleFn || e.pointerType === 'touch' && S.type === 'vue-3d') { S.bulle.hidden = true; return; }
      var rc = e.target.getBoundingClientRect(), mx = e.clientX - rc.left, my = e.clientY - rc.top;
      if (e.target === S.canvas2) { S.bulle.hidden = true; return; }
      var html = null;
      try { html = S.bulleFn(mx, my); } catch (err) { html = null; }
      if (!html) { S.bulle.hidden = true; return; }
      S.bulle.innerHTML = html;
      S.bulle.hidden = false;
      var pr = S.plot.getBoundingClientRect(), bw = S.bulle.offsetWidth;
      var x = e.clientX - pr.left + 14, y = e.clientY - pr.top + 14;
      if (x + bw > pr.width - 4) x = e.clientX - pr.left - bw - 14;
      S.bulle.style.left = Math.max(4, x) + 'px'; S.bulle.style.top = y + 'px';
    });
    S.plot.addEventListener('pointerleave', function () { S.bulle.hidden = true; });
  }

  /* ------------------------------------------------------------------ démarrage */
  function demarrer() {
    var figs = D.querySelectorAll('figure.scene[data-scene]');
    if (!figs.length) return;
    if (!ML || !ML.scene || typeof ML.scene.calculer !== 'function') {
      figs.forEach(function (fig) {
        var st = fig.querySelector('[data-scene-stage]');
        if (st) echec({ fig: fig, stage: st, spec: (function () { try { return JSON.parse(fig.getAttribute('data-scene')); } catch (e) { return {}; } })() }, 'le moteur de calcul (engine.js) n\'est pas chargé');
      });
      return;
    }
    figs.forEach(function (fig) { try { initFigure(fig); } catch (e) { var st = fig.querySelector('[data-scene-stage]'); if (st) echec({ fig: fig, stage: st, spec: {} }, (e && e.message) || String(e)); } });
    var vis = function (S) { if (!S.visible) { S.visible = true; if (S.sale) planifier(S); } };
    if (window.IntersectionObserver) {
      var io = new IntersectionObserver(function (es) {
        es.forEach(function (e) { if (e.isIntersecting) { var S = SCENES.filter(function (x) { return x.fig === e.target; })[0]; if (S) vis(S); } });
      }, { rootMargin: '300px 0px' });
      SCENES.forEach(function (S) { io.observe(S.fig); });
    } else SCENES.forEach(vis);
    /* Changement de thème : redessiner sans recalculer. */
    var redessiner = function () { MOTIFS = {}; SCENES.forEach(function (S) { if (S.res) dessiner(S); }); };
    new MutationObserver(redessiner).observe(D.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', redessiner);
    }
  }
  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', demarrer);
  else demarrer();
})();
