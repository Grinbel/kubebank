/* sysbank — noyau partagé des simulateurs (réseau, Linux…).
 *
 * Ce fichier contient la seule partie du labo qui doit être identique d'un simulateur à
 * l'autre, parce que build.py la calcule une seule fois pour tous les domaines : la forme
 * canonique d'une réponse et son empreinte (FNV-1a 32 bits), la liste des feuilles d'une
 * solution et la version publiable d'un module. Miroir exact de labo_canon, labo_empreinte,
 * labo_feuilles et public_labo de build.py ; tools/check_labo.mjs vérifie la parité.
 *
 * Sans DOM. Dans un navigateur, il se charge avant engine.js et ui.js et expose
 * window.SysbankCore ; sous Node, require('./core.js'). Format : theme/sim/MODULES.md.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SysbankCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var core = {};

  /* Clés retirées des données publiées (build.py, public_labo) : jamais envoyées au navigateur. */
  core.CLES_SECRETES = ['solution', 'erreurs_typiques', 'preuve_moteur'];

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }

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
  var GROUPES = /^\d{1,3}([    ]\d{3})+$/;
  core.canon = function (v) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    var t = String(v).trim().toLowerCase();
    return GROUPES.test(t) ? t.replace(/[    ]/g, '') : t;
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

  return core;
});
