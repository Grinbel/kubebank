/* sysbank — interface du Labo ML (simulateur du domaine MLOps).
 *
 * Deux parties dans ce fichier :
 *   1. le NOYAU (sans DOM) : lit un exercice de content/mlops/labo/NN-<id>.yml, traduit ce que
 *      l'apprenant a fait en « réponse » au format du moteur (theme/sim/ml/MODULES.md) et la
 *      fait évaluer par MLSim.exercise.evaluate. Le moteur (engine.js, API dans ENGINE.md) est
 *      la seule source de vérité : l'interface ne juge rien elle-même. Le noyau est exporté sous
 *      Node ({ core, MLSim }) pour tools/check_labo.mjs et les tests ;
 *   2. l'INTERFACE (DOM) : carte des modules, page d'exercice, un plan de travail par type
 *      (histogramme à curseur, champs, ordre, colonnes, réglages, protocole en boîtes, nuage de
 *      clusters, chronique de surveillance, manifestes de déploiement), verdict localisé (où,
 *      type d'erreur) et trois indices révélés un par un. Jamais de solution : elle n'est pas
 *      dans la page, et les mesures d'un test caché ne s'affichent qu'au rendu.
 *
 * Cohabitation dans la page unique (theme/sim/MODULES.md §12.3) : aucune déclaration globale
 * hors SysbankLaboML, seulement #labo-ml-data, #labo-ml-root et les jeux .ml-data,
 * identifiants et classes en mx-, routes #/ml/…, stockage sysbank:labo-ml:v1.
 */
(function (root, factory) {
  'use strict';
  var engine = root && root.MLSim;
  if (!engine && typeof require === 'function') engine = require('./engine.js');
  var partage = root && root.SysbankCore;
  if (!partage && typeof require === 'function') partage = require('../core.js');
  var api = factory(engine, root, partage);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SysbankLaboML = api;
  if (typeof document !== 'undefined' && api.boot) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.boot);
    else api.boot();
  }
})(typeof self !== 'undefined' ? self : this, function (ML, root, Partage) {
  'use strict';
  Partage = Partage || {};

  /* =========================================================================
   * 1. NOYAU (sans DOM)
   * ========================================================================= */

  var core = {};
  var api = { core: core, MLSim: ML };

  core.canon = Partage.canon;
  core.empreinte = Partage.empreinte;
  core.feuilles = Partage.feuilles;
  core.empreintes = Partage.empreintes;
  core.publier = Partage.publier;
  core.CLES_SECRETES = Partage.CLES_SECRETES;

  core.TYPES = ['calcul', 'ordre', 'seuil', 'selection-features', 'reglage', 'protocole', 'clustering', 'surveillance', 'deploiement'];
  core.TYPE_LIB = { calcul: 'calcul', ordre: 'ordre', seuil: 'seuil', 'selection-features': 'colonnes', reglage: 'réglage',
    protocole: 'protocole', clustering: 'clustering', surveillance: 'surveillance', deploiement: 'déploiement' };
  core.CONFIG = { seuil: 1, 'selection-features': 1, reglage: 1, protocole: 1, clustering: 1, surveillance: 1, deploiement: 1 };
  core.MESURES = (ML && ML.donnees && ML.donnees.MESURES) || ['clics_par_min', 'intervalle_moyen_ms', 'intervalle_ecart_type_ms', 'linearite_souris', 'nb_requetes'];

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function arr(x) { return x === undefined || x === null ? [] : (Array.isArray(x) ? x : [x]); }
  function trim(s) { return String(s === undefined || s === null ? '' : s).trim(); }
  core.clone = clone;

  /* Saisie par défaut d'une question de champ (ENGINE.md §4, « Questions d'un champ calcul »). */
  core.SAISIE = {
    metrique: 'nombre', 'case-matrice': 'entier', sigmoide: 'nombre', 'somme-ponderee': 'nombre', distance: 'nombre',
    standardiser: 'nombre', minmax: 'nombre', psi: 'nombre', ks: 'nombre', prediction: 'nombre', libre: 'texte'
  };
  core.SAISIES = ['nombre', 'entier', 'choix', 'ouinon', 'texte'];
  core.saisieDe = function (c) {
    if (c.saisie) return c.saisie;
    if (c.question === 'prediction' && c.entree && c.entree.choix) return 'choix';
    if (c.choix) return 'choix';
    return core.SAISIE[c.question] || 'texte';
  };
  /* Choix d'un champ : « choix » du champ (trois formes, comme Linux), sinon les fourchettes de
   * entree.choix d'une prédiction. Aucune n'est désignée comme juste. */
  core.choixDe = function (c) {
    var l = c.choix ? arr(c.choix) : (c.entree && c.entree.choix ? c.entree.choix.map(function (o) { return { valeur: o.id, libelle: o.libelle || (o.min + ' à ' + o.max) }; }) : null);
    if (!l && core.saisieDe(c) === 'ouinon') l = [['oui', 'oui'], ['non', 'non']];
    if (!l) return null;
    return l.map(function (x) {
      if (Array.isArray(x)) return { valeur: String(x[0]), libelle: String(x[1]) };
      if (isObj(x)) return { valeur: String(x.valeur !== undefined ? x.valeur : x.id), libelle: String(x.libelle || x.valeur || x.id) };
      return { valeur: String(x), libelle: String(x) };
    });
  };
  core.champs = function (ex) { return arr(ex.champs).filter(isObj); };

  /* ---- État de travail et réponse au moteur ---- */
  core.etatInitial = function (ex) {
    var reponses = {};
    core.champs(ex).forEach(function (c) { reponses[c.id] = c.depart !== undefined ? String(c.depart) : ''; });
    if (ex.type === 'calcul') return { reponses: reponses };
    if (ex.type === 'ordre') return { ordre: arr(ex.elements).map(function (e) { return isObj(e) ? e.id : e; }) };
    return { config: clone(ex.depart || {}), reponses: reponses, rendus: 0 };
  };
  /* Différence entre la configuration de départ et l'état courant, au format des
   * « modifications » du moteur : un dictionnaire ; une liste de même longueur se modifie par
   * index ({0: {...}}) ; une liste de longueur différente est remplacée en entier. */
  core.diff = function (base, cur) {
    if (base === undefined && (isObj(cur) ? !Object.keys(cur).length : Array.isArray(cur) && !cur.length)) return undefined;
    if (isObj(base) && isObj(cur)) {
      var out = {}, n = 0;
      Object.keys(cur).forEach(function (k) { var d = core.diff(base[k], cur[k]); if (d !== undefined) { out[k] = d; n++; } });
      return n ? out : undefined;
    }
    if (Array.isArray(base) && Array.isArray(cur)) {
      if (base.length !== cur.length) return clone(cur);
      var o2 = {}, m = 0;
      cur.forEach(function (v, i) { var d = core.diff(base[i], v); if (d !== undefined) { o2[i] = d; m++; } });
      return m ? o2 : undefined;
    }
    if (JSON.stringify(base) === JSON.stringify(cur)) return undefined;
    return clone(cur);
  };
  function avecChamps(rep, etat) {
    Object.keys((etat && etat.reponses) || {}).forEach(function (k) {
      var v = etat.reponses[k];
      if (v !== undefined && v !== null && trim(v) !== '') rep[k] = trim(v);
    });
    return rep;
  }
  core.reponseDe = function (ex, etat) {
    etat = etat || core.etatInitial(ex);
    if (ex.type === 'calcul') return avecChamps({}, etat);
    if (ex.type === 'ordre') return arr(etat.ordre).slice();
    var rep = avecChamps({}, etat);
    var mods = core.diff(ex.depart || {}, etat.config || {});
    rep.modifications = mods || {};
    return rep;
  };
  core.evaluer = function (moduleId, ex, etat, jeux) {
    var rep = core.reponseDe(ex, etat);
    try { return ML.exercise.evaluate(ex, rep, { moduleId: moduleId, core: Partage, jeux: jeux }); }
    catch (e) { return { ok: false, objectifs: [], lint: [], erreurInterne: String(e && e.message || e) }; }
  };

  /* ---- Indices : champ désigné, puis exercice (code, type, « * »), puis moteur ---- */
  core.indices = function (ex, verdict) {
    var d = verdict && verdict.diagnostic;
    if (!d) return [];
    var ou = d.ou || {};
    var champ = ou.id !== undefined ? core.champs(ex).filter(function (c) { return c.id === ou.id; })[0] : null;
    var sources = [champ && champ.indices, ex.indices];
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      if (!s) continue;
      if (Array.isArray(s)) return s.slice(0, 3);
      if (s[d.code]) return arr(s[d.code]).slice(0, 3);
      if (d.type && s[d.type]) return arr(s[d.type]).slice(0, 3);
      if (s['*']) return arr(s['*']).slice(0, 3);
    }
    return arr(d.indices).slice(0, 3);
  };

  /* ---- Ce que l'interface sait afficher (appelé par check_labo, MODULES.md §13) ---- */
  core.VISUELS = ['histogramme'];
  core.verifierModule = function (mod) {
    var err = [];
    arr(mod && mod.exercices).forEach(function (ex) {
      if (!isObj(ex)) return;
      var w = 'exercice ' + ex.id;
      if (core.TYPES.indexOf(ex.type) < 0) { err.push(w + ' : type « ' + ex.type + ' » que l\'interface ne sait pas afficher'); return; }
      core.champs(ex).forEach(function (c) {
        var s = core.saisieDe(c);
        if (core.SAISIES.indexOf(s) < 0) err.push(w + ' : champ ' + c.id + ' : saisie « ' + s + ' » inconnue de l\'interface (' + core.SAISIES.join(', ') + ')');
        if (s === 'choix' && !core.choixDe(c)) err.push(w + ' : champ ' + c.id + ' : saisie « choix » sans « choix » ni fourchettes (entree.choix)');
      });
      if (ex.type === 'ordre' && !arr(ex.elements).length) err.push(w + ' : un ordre sans « elements »');
      if (ex.visuel && core.VISUELS.indexOf(ex.visuel.type) < 0) err.push(w + ' : visuel « ' + ex.visuel.type + ' » inconnu de l\'interface (' + core.VISUELS.join(', ') + ')');
      if (ex.visuel && ex.visuel.type === 'histogramme' && !ex.visuel.colonne) err.push(w + ' : un visuel histogramme demande « colonne »');
      if (core.CONFIG[ex.type] && !isObj(ex.depart)) err.push(w + ' : un exercice ' + ex.type + ' demande « depart » (la configuration de départ)');
      if (ex.type === 'seuil' && ex.depart && ex.depart.reglage_sur !== undefined && !ex.jeux) err.push(w + ' : « reglage_sur » sans « jeux » nommés à proposer');
      var objs = arr(ex.objectifs).map(function (o) { return o.type; });
      if (ex.type === 'reglage' && objs.indexOf('test-min') >= 0 && !permis(ex, 'rendu')) err.push(w + ' : l\'objectif test-min demande « rendu » dans « modifiable » (bouton Rendre)');
      if (ex.type === 'seuil' && permis(ex, 'regles.0.colonne') && !arr(ex.donnees && ex.donnees.colonnes_visibles).length) err.push(w + ' : une colonne modifiable demande donnees.colonnes_visibles');
    });
    return err;
  };
  /* Le chemin est-il modifiable (mêmes jokers que le moteur) ? */
  function permis(ex, chemin) {
    var a = chemin.split('.');
    return arr(ex.modifiable).some(function (m) {
      var b = String(m).split('.');
      if (b.length > a.length) return false;
      for (var i = 0; i < b.length; i++) if (b[i] !== '*' && b[i] !== a[i]) return false;
      return true;
    });
  }
  core.permis = permis;

  /* ---- Libellés ---- */
  function pctTxt(x) { return (Math.round(x * 1000) / 10).toString().replace('.', ',') + ' %'; }
  core.pct = pctTxt;
  core.libelleObjectif = function (ex, id) {
    var o = arr(ex.objectifs).filter(function (x) { return (x.id || x.type) === id; })[0];
    if (!o) return id;
    if (o.libelle) return o.libelle;
    var j = o.jeu ? ' (' + core.libelleJeu(ex, o.jeu) + ')' : '';
    switch (o.type) {
      case 'attrape-min': return 'au moins ' + pctTxt(o.part) + ' des bots attrapés' + j;
      case 'bloque-max': return 'au plus ' + pctTxt(o.part) + ' des humains bloqués' + j;
      case 'erreurs-max': return 'au plus ' + o.n + ' erreurs' + j;
      case 'precision-min': return 'précision d\'au moins ' + o.valeur + j;
      case 'rappel-min': return 'rappel d\'au moins ' + o.valeur + j;
      case 'f1-min': return 'F1 d\'au moins ' + o.valeur + j;
      case 'choisi-sur': return 'seuil réglé sur ' + core.libelleJeu(ex, o.jeu);
      case 'score-min': return (o.metrique || 'f1') + ' d\'au moins ' + o.valeur + (o.jeu === 'test_cache' ? ' sur le test caché' : ' en validation croisée');
      case 'sans-fuite': return 'aucune colonne qui fuit';
      case 'colonnes-max': return 'au plus ' + o.n + ' colonnes';
      case 'tient-sur': return (o.metrique || 'f1') + ' d\'au moins ' + o.valeur + ' en semaine ' + o.semaine;
      case 'vc-min': return (o.metrique || 'f1') + ' d\'au moins ' + o.valeur + ' en validation croisée';
      case 'ecart-max': return 'écart apprentissage − validation d\'au plus ' + o.valeur;
      case 'test-min': return (o.metrique || 'f1') + ' d\'au moins ' + o.valeur + ' sur le test caché, au rendu';
      case 'explicable': return 'un modèle qu\'on peut lire';
      case 'frontiere-forme': return o.forme === 'lineaire' ? 'une frontière droite' : 'une frontière qui n\'est pas une droite';
      case 'sans-contamination': return 'aucune donnée de jugement ne sert à apprendre ni à choisir';
      case 'fidele-au-deploiement': return 'le découpage imite le déploiement';
      case 'estimation-honnete': return 'le score annoncé tient sur des données neuves';
      case 'plis-avec-bots': return 'chaque pli contient des bots';
      case 'isole-profil': return 'un groupe isole les sessions cherchées';
      case 'bruit-max': return 'au plus ' + pctTxt(o.part) + ' de points en bruit';
      case 'verifie-avant-etiquette': return 'au moins ' + o.n + ' sessions examinées avant d\'étiqueter';
      case 'detecte-nouveaux': return 'les nouveaux bots sont détectés (rappel d\'au moins ' + pctTxt(o.rappel_min) + ')';
      case 'alerte-en': return 'une alerte sonne les jours ' + arr(o.jours).join(' à ');
      case 'silence-en': return 'aucune alerte les jours ' + arr(o.jours).join(' à ');
      case 'rappel-retrouve': return 'rappel d\'au moins ' + pctTxt(o.valeur) + ' après réentraînement';
      case 'compare-avant-promotion': return 'promotion décidée sur une comparaison';
      case 'retour-possible': return 'retour arrière possible';
      case 'charge-sans-avertissement': return 'le service charge le modèle sans avertissement';
      case 'memes-predictions': return 'le service prédit comme l\'entraînement';
      case 'refuse-mal-forme': return 'une requête mal formée est refusée';
      case 'reconstructible': return 'l\'image et le modèle se reconstruisent à l\'identique';
    }
    return o.type;
  };
  core.libelleJeu = function (ex, nom) {
    if (ex.jeux && ex.jeux[nom] && ex.jeux[nom].libelle) return ex.jeux[nom].libelle;
    var m = /^semaine:?(\d)$/.exec(String(nom));
    if (m) return 'semaine ' + m[1];
    return String(nom);
  };

  /* ---- Préparation d'affichage (lecture seule, sans juger) ----
   * L'interface montre les données comme le moteur les lit : mêmes jeux nommés, mêmes règles,
   * mêmes groupes. Ces fonctions appellent l'API publique du moteur ; elles ne décident rien. */
  core.table = function (ex, jeux) { return ML.donnees.jeu((ex.donnees && ex.donnees.jeu) || 'botgen', jeux); };
  core.rangsJeu = function (ex, nom, jeux) {
    var t = core.table(ex, jeux);
    return { t: t, rangs: ML.exercise.internes.jeuxSeuil(ex, t)(nom) };
  };
  /* Ce qui manque avant de pouvoir vérifier : une règle d'alerte ajoutée sans signal ou sans
   * seuil. Rend un message neutre (il ne dit rien de la valeur attendue) ou null. */
  core.incomplet = function (ex, etat) {
    var c = (etat && etat.config) || {};
    if (ex.type === 'surveillance') {
      var r = arr(c.regles_alerte), manque = [];
      r.forEach(function (x, i) { if (!x || x.signal === undefined || x.signal === '' || typeof x.seuil !== 'number' || isNaN(x.seuil)) manque.push(i + 1); });
      if (manque.length) return (manque.length > 1 ? 'Règles ' + manque.join(', ') + ' incomplètes' : 'Règle ' + manque[0] + ' incomplète') + ' : choisis un signal et saisis un seuil avant de vérifier, ou supprime la règle.';
    }
    return null;
  };
  core.bilanRegles = function (ex, nom, regles, connecteur, jeux) {
    var r = core.rangsJeu(ex, nom, jeux), y = ML.donnees.colonne(r.t, 'est_bot');
    return ML.metriques.scores(r.rangs.map(function (i) { return y[i]; }), ML.modeles.regles(r.t, r.rangs, regles, connecteur));
  };
  /* Jeu montré par un exercice seuil : celui de réglage s'il y en a un, sinon celui du premier
   * objectif chiffré. */
  core.jeuAffiche = function (ex, cfg) {
    if (cfg && cfg.reglage_sur) return cfg.reglage_sur;
    var o = arr(ex.objectifs).filter(function (x) { return x.jeu && x.type !== 'choisi-sur'; })[0];
    return o ? o.jeu : 'semaine:1';
  };

  /* =========================================================================
   * 2. INTERFACE (DOM)
   * ========================================================================= */

  var STORE_KEY = 'sysbank:labo-ml:v1';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var uid = 0;
  function nid(p) { uid++; return 'mx-' + p + '-' + uid; }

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
  /* Renvois [[id]] vers une question ou un épisode : table {id: {t, href}} résolue par build.py
   * pour la cible (site ou page unique), dans #labo-ml-data-renvois. Un id absent (contenu non
   * construit) reste du texte ; build.py le signale en erreur. */
  var RENVOIS = {};
  function renvoi(id) {
    var r = RENVOIS[id];
    return r && r.href ? h('a', { class: 'xref', href: r.href }, r.t || id) : h('span', null, id);
  }
  function inline(t) {
    var out = [], re = /(`[^`]+`|\*\*[^*]+\*\*|\[\[[a-z0-9-]+\]\])/g, last = 0, m;
    t = String(t || '');
    while ((m = re.exec(t))) {
      if (m.index > last) out.push(t.slice(last, m.index));
      out.push(m[0][0] === '`' ? h('code', null, m[0].slice(1, -1)) : m[0][0] === '[' ? renvoi(m[0].slice(2, -2)) : h('strong', null, m[0].slice(2, -2)));
      last = m.index + m[0].length;
    }
    if (last < t.length) out.push(t.slice(last));
    return out;
  }
  function plural(n, s, p) { return n + ' ' + (n > 1 ? (p || s + 's') : s); }
  function section(titre, cls) {
    var body = h('div', { class: 'mx-panel-b' });
    var el = h('section', { class: 'mx-panel ' + (cls || '') }, h('h3', { class: 'mx-panel-h' }, titre), body);
    el.body = body;
    return el;
  }
  function nombre(x, d) {
    if (x === null || x === undefined || x === '') return '—';
    if (typeof x !== 'number') return String(x);
    if (!isFinite(x)) return String(x);
    var v = d === undefined ? (Math.abs(x) >= 100 ? Math.round(x * 10) / 10 : Math.round(x * 1000) / 1000) : Number(x.toFixed(d));
    return String(v).replace('.', ',');
  }
  function lireSaisie(s) { var x = Number(String(s).replace(',', '.').replace(/\s/g, '')); return isFinite(x) ? x : null; }
  function pathGet(o, chemin) { return String(chemin).split('.').reduce(function (a, k) { return a === undefined || a === null ? undefined : a[k]; }, o); }
  function pathSet(o, chemin, v) {
    var ks = String(chemin).split('.'), cur = o;
    for (var i = 0; i < ks.length - 1; i++) {
      if (cur[ks[i]] === undefined || cur[ks[i]] === null) cur[ks[i]] = /^\d+$/.test(ks[i + 1]) ? [] : {};
      cur = cur[ks[i]];
    }
    cur[ks[ks.length - 1]] = v;
  }
  var SENS_LIB = { '>': 'au-dessus de', '>=': 'au-dessus de (ou égal à)', '<': 'en dessous de', '<=': 'en dessous de (ou égal à)' };
  var SENS_SYM = { '>': '>', '>=': '≥', '<': '<', '<=': '≤' };
  function regleTxt(r) { return r.colonne + ' ' + (SENS_SYM[r.sens] || r.sens) + ' ' + nombre(r.seuil); }

  /* ---- Progression ---- */
  var store = { v: 1, exos: {} };
  function loadStore() {
    try { var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (s && s.v === 1 && s.exos) store = s; } catch (e) { /* stockage indisponible */ }
  }
  function saveStore() { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* plein ou interdit */ } }
  function exState(key) { return store.exos[key] || (store.exos[key] = { fait: false, essais: 0, indices: 0, etat: null }); }

  var DATA = [], ROOT = null, current = null;

  /* Jeux de données embarqués par build.py (<script class="ml-data" data-nom="semaine1">). */
  function enregistrerJeux() {
    var els = document.querySelectorAll('script.ml-data[data-nom]');
    Array.prototype.forEach.call(els, function (el) {
      var nom = el.getAttribute('data-nom');
      try { ML.donnees.enregistrer(nom.replace(/\.json$/, ''), JSON.parse(el.textContent)); } catch (e) { if (typeof console !== 'undefined') console.warn('jeu illisible : ' + nom, e); }
    });
  }

  function boot() {
    ROOT = document.getElementById('labo-ml-root');
    var dataEl = document.getElementById('labo-ml-data');
    if (!ROOT || !dataEl) return;
    if (!ML || !ML.exercise || !Partage.empreinte) { ROOT.textContent = 'Le moteur du Labo ML ne s\'est pas chargé.'; return; }
    enregistrerJeux();
    try { DATA = JSON.parse(dataEl.textContent || '[]'); } catch (e) { DATA = []; }
    var renEl = document.getElementById('labo-ml-data-renvois');
    try { RENVOIS = renEl ? JSON.parse(renEl.textContent || '{}') : {}; } catch (e) { RENVOIS = {}; }
    DATA.sort(function (a, b) { return (a.numero || 0) - (b.numero || 0); });
    loadStore();
    ROOT.classList.add('mx');
    window.addEventListener('hashchange', function () { if (parseHash()) route(); });
    route();
  }
  api.boot = boot;

  function parseHash() {
    var hsh = location.hash || '';
    if (hsh.indexOf('#/ml') !== 0 || /^#\/ml[a-z]/.test(hsh)) return null;
    var m = /^#\/ml\/?(?:([a-z0-9-]+)(?:\/([a-z0-9-]+))?)?/.exec(hsh);
    return m ? { mod: m[1] || null, ex: m[2] || null } : { mod: null, ex: null };
  }
  function route() {
    if (current && current.stop) current.stop();
    current = null;
    var r = parseHash();
    var mod = r && r.mod && DATA.filter(function (m) { return m.id === r.mod; })[0];
    if (!mod) { renderMap(); return; }
    var ex = r.ex && mod.exercices.filter(function (e) { return e.id === r.ex; })[0];
    if (!ex) {
      ex = mod.exercices.filter(function (e) { return !exState(mod.id + '/' + e.id).fait; })[0] || mod.exercices[0];
      history.replaceState(null, '', '#/ml/' + mod.id + '/' + ex.id);
    }
    renderExercise(mod, ex);
  }

  /* ---- Carte des modules ---- */
  function renderMap() {
    clear(ROOT);
    var total = 0, faits = 0;
    DATA.forEach(function (m) { arr(m.exercices).forEach(function (e) { total++; if (exState(m.id + '/' + e.id).fait) faits++; }); });
    if (!DATA.length) { ROOT.appendChild(h('p', { class: 'mx-empty' }, 'Aucun module n\'est encore publié.')); return; }
    ROOT.appendChild(h('div', { class: 'mx-prog' },
      h('div', { class: 'mx-prog-txt' }, h('strong', null, faits + ' / ' + total), ' exercices réussis'),
      h('div', { class: 'mx-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(faits), 'aria-label': 'Progression dans le Labo ML' },
        h('span', { style: 'width:' + (total ? Math.round(100 * faits / total) : 0) + '%' }))));
    var grid = h('ol', { class: 'mx-map' });
    DATA.forEach(function (m) {
      var ex = arr(m.exercices), n = ex.length, f = 0, started = false;
      var dots = h('span', { class: 'mx-dots', 'aria-hidden': 'true' });
      ex.forEach(function (e) {
        var s = exState(m.id + '/' + e.id);
        if (s.fait) f++;
        if (s.essais) started = true;
        dots.appendChild(h('i', { class: s.fait ? 'ok' : s.essais ? 'wip' : '' }));
      });
      var types = {};
      ex.forEach(function (e) { types[core.TYPE_LIB[e.type] || e.type] = 1; });
      grid.appendChild(h('li', { class: 'mx-card' + (n && f === n ? ' done' : '') },
        h('a', { href: '#/ml/' + m.id, 'aria-label': 'Module ' + (m.numero || '') + ' : ' + m.titre + ', ' + f + ' exercices réussis sur ' + n },
          h('span', { class: 'mx-num' }, 'L' + String(m.numero || '').padStart(2, '0')),
          h('span', { class: 'mx-card-t' }, m.titre),
          m.resume ? h('span', { class: 'mx-card-r' }, m.resume) : null,
          h('span', { class: 'mx-card-f' }, dots, h('span', null, f + '/' + n), h('span', { class: 'mx-tags' }, Object.keys(types).join(' · '))),
          h('span', { class: 'mx-go' }, n && f === n ? 'Revoir' : started ? 'Reprendre' : 'Commencer'))));
    });
    ROOT.appendChild(grid);
  }

  /* ---- Page d'exercice ---- */
  function renderExercise(mod, ex) {
    clear(ROOT);
    var key = mod.id + '/' + ex.id, st = exState(key);
    var base = core.etatInitial(ex);
    var etat = st.etat ? clone(st.etat) : base;
    Object.keys(base).forEach(function (k) { if (etat[k] === undefined) etat[k] = base[k]; });
    if (ex.type === 'ordre' && arr(etat.ordre).length !== arr(ex.elements).length) etat.ordre = base.ordre;
    var ctx = { mod: mod, ex: ex, key: key, st: st, etat: etat, verdict: null, hints: 0, hintCode: null, els: {}, timers: [], marqueurs: [] };
    ctx.stop = function () { ctx.timers.forEach(clearTimeout); ctx.timers = []; };
    current = ctx;
    var idx = mod.exercices.indexOf(ex);

    var steps = h('ol', { class: 'mx-steps', 'aria-label': 'Exercices du module' });
    mod.exercices.forEach(function (e, i) {
      var s = exState(mod.id + '/' + e.id);
      steps.appendChild(h('li', null, h('a', { href: '#/ml/' + mod.id + '/' + e.id, class: (s.fait ? 'ok' : s.essais ? 'wip' : '') + (e === ex ? ' cur' : ''), 'aria-current': e === ex ? 'step' : null, title: e.titre },
        h('span', { class: 'n' }, String(i + 1)), h('span', { class: 't' }, e.titre))));
    });
    ROOT.appendChild(h('nav', { class: 'mx-crumbs', 'aria-label': 'Fil d\'Ariane' },
      h('a', { href: '#/ml/' }, '← Carte des modules'), h('span', null, 'Module L' + String(mod.numero || '').padStart(2, '0') + ' · ' + mod.titre)));
    ROOT.appendChild(steps);

    var art = h('article', { class: 'mx-ex mx-t-' + ex.type, 'aria-labelledby': 'mx-ex-titre' });
    art.appendChild(h('header', { class: 'mx-ex-h' },
      h('p', { class: 'eyebrow' }, 'Exercice ' + (idx + 1) + ' sur ' + mod.exercices.length + ' · ' + (core.TYPE_LIB[ex.type] || ex.type) + (ex.oracle ? ' · rejoué par scikit-learn' : '')),
      h('h2', { id: 'mx-ex-titre', tabindex: '-1' }, ex.titre, st.fait ? h('span', { class: 'mx-badge ok' }, 'réussi') : null)));
    if (ex.concept) art.appendChild(h('details', { class: 'mx-concept', open: !st.essais },
      h('summary', null, 'Le concept'), h('div', { class: 'mx-concept-b' }, paragraphs(ex.concept))));
    art.appendChild(h('div', { class: 'mx-consigne' }, h('span', { class: 'mx-k' }, 'Consigne'), h('p', null, inline(ex.consigne))));
    if (arr(ex.objectifs).length && ex.type !== 'calcul' && ex.type !== 'ordre') {
      art.appendChild(h('div', { class: 'mx-obj' }, h('span', { class: 'mx-k' }, 'Objectif'),
        h('ul', null, arr(ex.objectifs).map(function (o) { return h('li', { 'data-objectif': o.id || o.type }, core.libelleObjectif(ex, o.id || o.type)); }))));
    }
    var work = h('div', { class: 'mx-work' });
    art.appendChild(work);
    ctx.els.work = work;

    var btnCheck = h('button', { type: 'button', class: 'mx-btn primary', onclick: function () { verifier(ctx); } }, 'Vérifier');
    var btnHint = h('button', { type: 'button', class: 'mx-btn', disabled: true, onclick: function () { indiceSuivant(ctx); } }, 'Indice');
    var btnReset = h('button', { type: 'button', class: 'mx-btn ghost', onclick: function () {
      if (typeof confirm === 'function' && !confirm('Revenir à l\'état de départ de cet exercice ?')) return;
      st.etat = null; saveStore(); renderExercise(mod, ex);
    } }, 'Réinitialiser');
    ctx.els.btnHint = btnHint;
    ctx.els.btnCheck = btnCheck;
    ctx.els.actions = h('div', { class: 'mx-actions' }, btnCheck, btnHint, btnReset);
    art.appendChild(ctx.els.actions);
    var verdict = h('section', { class: 'mx-verdict', 'aria-live': 'polite', 'aria-label': 'Résultat' });
    art.appendChild(verdict);
    ctx.els.verdict = verdict;

    var prev = mod.exercices[idx - 1], next = mod.exercices[idx + 1];
    art.appendChild(h('nav', { class: 'mx-pn', 'aria-label': 'Exercice précédent ou suivant' },
      prev ? h('a', { href: '#/ml/' + mod.id + '/' + prev.id }, '← ' + prev.titre) : h('span'),
      next ? h('a', { href: '#/ml/' + mod.id + '/' + next.id }, next.titre + ' →') : h('a', { href: '#/ml/' }, 'Carte des modules →')));
    ROOT.appendChild(art);

    var W = WORK[ex.type];
    try { if (W) W(ctx); else work.appendChild(h('p', { class: 'mx-empty' }, 'Type d\'exercice inconnu : ' + ex.type)); }
    catch (e) { work.appendChild(h('p', { class: 'mx-err' }, 'Cet exercice n\'a pas pu être dessiné : ' + (e && e.message))); if (typeof console !== 'undefined') console.warn(e); }
    if (core.champs(ex).length && ex.type !== 'calcul') work.appendChild(champsPanel(ctx, 'Ta prédiction'));
    if (ex.visuel) work.appendChild(visuelPanel(ctx, ex.visuel));
  }

  function persist(ctx) { ctx.st.etat = clone(ctx.etat); saveStore(); }
  function changed(ctx) { persist(ctx); (ctx.onChange || []).forEach(function (f) { f(); }); }

  function verifier(ctx) {
    var btn = ctx.els.btnCheck;
    var manque = core.incomplet(ctx.ex, ctx.etat);
    if (manque) {
      var box = clear(ctx.els.verdict);
      box.className = 'mx-verdict neutre';
      box.appendChild(h('p', { class: 'mx-v-c', role: 'status' }, manque));
      return;
    }
    btn.disabled = true; btn.classList.add('busy');
    var prevTxt = btn.textContent;
    btn.textContent = 'Calcul…';
    /* Laisse le navigateur peindre l'état « calcul » avant un calcul qui peut prendre une seconde. */
    ctx.timers.push(setTimeout(function () {
      var v = core.evaluer(ctx.mod.id, ctx.ex, ctx.etat);
      btn.disabled = false; btn.classList.remove('busy'); btn.textContent = prevTxt;
      ctx.verdict = v;
      ctx.st.essais++;
      if (v.ok && !ctx.st.fait) ctx.st.fait = true;
      persist(ctx);
      var d = v.diagnostic;
      var code = d ? d.code + ':' + JSON.stringify(d.ou || {}) : null;
      if (code !== ctx.hintCode) { ctx.hintCode = code; ctx.hints = 0; }
      (ctx.onVerdict || []).forEach(function (f) { try { f(v); } catch (e) { if (typeof console !== 'undefined') console.warn(e); } });
      renderVerdict(ctx);
      majPastilles(ctx);
    }, 30));
  }
  function majPastilles(ctx) {
    var a = ROOT.querySelector('.mx-steps a.cur');
    if (a) { a.classList.toggle('ok', ctx.st.fait); a.classList.toggle('wip', !ctx.st.fait && ctx.st.essais > 0); }
    var t = ROOT.querySelector('#mx-ex-titre');
    if (t && ctx.st.fait && !t.querySelector('.mx-badge')) t.appendChild(h('span', { class: 'mx-badge ok' }, 'réussi'));
  }
  function indiceSuivant(ctx) {
    var list = core.indices(ctx.ex, ctx.verdict);
    if (ctx.hints < list.length) { ctx.hints++; ctx.st.indices++; saveStore(); }
    renderVerdict(ctx);
    (ctx.onHint || []).forEach(function (f) { f(ctx.hints); });
    var last = ctx.els.verdict.querySelector('.mx-hints li:last-child');
    if (last) last.focus();
  }
  function on(ctx, k, f) { (ctx[k] = ctx[k] || []).push(f); }

  /* « Où » : chaque champ de la localisation devient une étiquette lisible. */
  var GENRE_LIB = { colonne: 'colonnes', seuil: 'curseur', hyperparametre: 'réglage', protocole: 'protocole', pipeline: 'préparation', cellule: 'matrice',
    metrique: 'métrique', point: 'session', cluster: 'groupe', 'regle-alerte': 'règle d\'alerte', artefact: 'manifeste', semaine: 'semaine', champ: 'champ', position: 'ordre' };
  var VAL_LIB = {
    groupe: { ajoutees: 'les colonnes ajoutées', numeriques: 'les colonnes numériques', categorielles: 'les colonnes catégorielles', retenues: 'les colonnes retenues' },
    cote: { 'trop-haut': 'trop haut', 'trop-bas': 'trop bas' },
    sens: { 'trop-libre': 'trop libre', 'trop-contraint': 'trop contraint', 'trop-haut': 'trop haut', 'trop-bas': 'trop bas' },
    etape: { decoupage: 'découpage', stratification: 'stratification', pretraitement: 'préparation', reglage: 'réglage', 'evaluation-finale': 'évaluation finale' },
    jeu: { entrainement: 'entraînement', validation: 'validation', test: 'jeu de jugement' },
    phase: { preparation: 'préparation des données', modele: 'modèle' },
    champ: { versions: 'versions', image: 'image de base', graine: 'graine', pipeline: 'contenu de l\'artefact', schema: 'schéma d\'entrée', version: 'artefact précédent', sens: 'sens', seuil: 'seuil', colonne: 'signal', statistique: 'statistique', fenetre: 'fenêtre' }
  };
  var CLE_LIB = { curseur: 'curseur', cote: 'côté', groupe: 'groupe', nom: 'réglage', modele: 'modèle', sens: 'sens', etape: 'étape', jeu: 'jeu', phase: 'phase', rang: 'rang', id: 'champ', champ: 'ligne', rangs: 'positions', ligne: 'ligne', colonne: 'colonne', n: 'semaine', session: 'session' };
  function libelleCurseur(ctx, v) {
    if (v === 'seuil_probabilite') return 'seuil de probabilité';
    var m = /^regle:(\d+)$/.exec(String(v));
    if (m) { var r = arr(ctx.etat.config && ctx.etat.config.regles)[+m[1]]; return 'règle ' + (+m[1] + 1) + (r ? ' (' + r.colonne + ')' : ''); }
    return String(v);
  }
  function ouChips(ctx, d) {
    var ou = d.ou || {}, out = [], ex = ctx.ex;
    var autres = Object.keys(ou).filter(function (k) { return k !== 'genre' && ou[k] !== undefined && ou[k] !== null && ou[k] !== ''; });
    if (ou.genre && GENRE_LIB[ou.genre] && (!autres.length || ou.genre === 'protocole' || ou.genre === 'pipeline' || ou.genre === 'colonne')) out.push(['où', GENRE_LIB[ou.genre]]);
    Object.keys(ou).forEach(function (k) {
      var v = ou[k];
      if (k === 'genre' || v === undefined || v === null || v === '') return;
      if (k === 'curseur') { out.push(['curseur', libelleCurseur(ctx, v)]); return; }
      if (k === 'id' && (ou.genre === 'champ' || core.champs(ex).some(function (c) { return c.id === v; }))) {
        var c = core.champs(ex).filter(function (x) { return x.id === v; })[0];
        if (c) { out.push(['champ', c.libelle || c.id]); return; }
        out.push(['réglage', String(v)]); return;
      }
      if (k === 'id' && ou.genre === 'cluster') { out.push(['groupe', 'n° ' + v]); return; }
      if (k === 'rang' && ou.genre === 'regle-alerte') { out.push(['règle', String(+v + 1)]); return; }
      if (k === 'rang' && ou.genre === 'pipeline') { out.push(['étape', String(+v + 1)]); return; }
      if (k === 'rangs') { out.push(['positions', arr(v).map(function (x) { return +x + 1; }).join(', ')]); return; }
      if (k === 'jeu' && /^semaine:/.test(String(v))) { out.push(['jeu', 'semaine ' + String(v).split(':')[1]]); return; }
      if (k === 'jeu' && ctx.ex && ctx.ex.jeux && ctx.ex.jeux[v]) { out.push(['jeu', core.libelleJeu(ctx.ex, v)]); return; }
      var lib = (VAL_LIB[k] && VAL_LIB[k][v]) || (Array.isArray(v) ? v.join(', ') : String(v));
      var cle = k === 'champ' ? ({ seuil: 'réglage', 'regle-alerte': 'case', artefact: 'ligne' }[ou.genre] || 'champ') : (CLE_LIB[k] || k);
      out.push([cle, lib]);
    });
    return out;
  }

  function renderVerdict(ctx) {
    var v = ctx.verdict, box = clear(ctx.els.verdict), ex = ctx.ex;
    if (!v) return;
    ctx.els.btnHint.disabled = v.ok;
    var goals = arr(v.objectifs).filter(function (o) { return o.type !== 'champ' && o.type !== 'ordre'; });
    if (v.erreurInterne) { box.className = 'mx-verdict bad'; box.appendChild(h('p', { class: 'mx-v-t' }, 'Le moteur n\'a pas pu évaluer cet état : ' + v.erreurInterne)); return; }
    if (v.ok) {
      box.className = 'mx-verdict ok';
      box.appendChild(h('p', { class: 'mx-v-t' }, h('span', { class: 'mx-ico', 'aria-hidden': 'true' }, '✓'), goals.length ? 'Objectifs atteints.' : 'Tout est juste.'));
      if (goals.length) box.appendChild(objectifsList(ctx, goals));
      if (ex.conclusion) box.appendChild(h('div', { class: 'mx-concl' }, h('span', { class: 'mx-k' }, 'Pour finir'), paragraphs(ex.conclusion)));
      lintList(box, v);
      ctx.els.btnHint.textContent = 'Indice';
      return;
    }
    var d = v.diagnostic;
    box.className = 'mx-verdict bad';
    if (d) {
      box.appendChild(h('p', { class: 'mx-v-t' }, h('span', { class: 'mx-ico', 'aria-hidden': 'true' }, '✗'),
        h('span', { class: 'mx-v-type' }, 'Type d\'erreur : ', h('strong', null, d.type || d.code)), h('code', { class: 'mx-chip' }, d.code)));
      if (d.constat) box.appendChild(h('p', { class: 'mx-v-c' }, inline(d.constat)));
      var where = ouChips(ctx, d);
      if (where.length) box.appendChild(h('p', { class: 'mx-v-w' }, h('span', { class: 'mx-k' }, 'Où'), where.map(function (w) { return h('span', { class: 'mx-chip bad' }, h('small', null, w[0]), ' ', String(w[1])); })));
    } else box.appendChild(h('p', { class: 'mx-v-t' }, h('span', { class: 'mx-ico', 'aria-hidden': 'true' }, '✗'), 'Pas encore.'));
    var champsFaux = arr(v.objectifs).filter(function (o) { return o.type === 'champ' && !o.ok; }).length;
    if (champsFaux > 1) box.appendChild(h('p', { class: 'mx-v-n' }, plural(champsFaux, 'champ') + ' à revoir, marqués en rouge. Les indices portent sur celui que désigne le diagnostic.'));
    if (goals.length) box.appendChild(objectifsList(ctx, goals));
    lintList(box, v);
    var list = core.indices(ex, v), shown = Math.min(ctx.hints || 0, list.length);
    if (shown) {
      var ol = h('ol', { class: 'mx-hints', 'aria-label': 'Indices révélés' });
      for (var i = 0; i < shown; i++) ol.appendChild(h('li', { tabindex: '-1' }, h('span', { class: 'mx-k' }, 'Indice ' + (i + 1)), ' ', inline(list[i])));
      box.appendChild(ol);
    }
    ctx.els.btnHint.disabled = shown >= list.length;
    ctx.els.btnHint.textContent = list.length ? (shown >= list.length ? 'Plus d\'indice' : 'Indice ' + (shown + 1) + ' sur ' + list.length) : 'Indice';
  }
  function objectifsList(ctx, goals) {
    var ul = h('ul', { class: 'mx-goals', 'aria-label': 'Objectifs' });
    goals.forEach(function (o) {
      ul.appendChild(h('li', { class: o.ok ? 'ok' : 'bad' },
        h('span', { class: 'mx-ico', 'aria-hidden': 'true' }, o.ok ? '✓' : '✗'),
        h('span', { class: 'mx-sr' }, o.ok ? 'atteint : ' : 'non atteint : '),
        h('span', { class: 'mx-g-t' }, o.type === 'modifiable' || o.type === 'lint' ? o.constat : core.libelleObjectif(ctx.ex, o.id), o.constat && o.type !== 'modifiable' && o.type !== 'lint' ? h('small', null, o.constat) : null)));
    });
    return ul;
  }
  function lintList(box, v) {
    var l = arr(v.lint).filter(function (x) { return x && x.constat; });
    if (!l.length) return;
    box.appendChild(h('details', { class: 'mx-lint' }, h('summary', null, 'Le moteur signale ' + plural(l.length, 'point') + ' (lint)'),
      h('ul', null, l.map(function (x) { return h('li', { class: x.gravite === 'erreur' ? 'err' : '' }, h('code', null, x.code), ' ', x.constat); }))));
  }

  /* =========================================================================
   * Composants communs
   * ========================================================================= */

  function select(opts, val, attrs, onch) {
    var s = h('select', attrs);
    opts.forEach(function (o) {
      var v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o;
      s.appendChild(h('option', { value: String(v), selected: String(v) === String(val) }, String(l)));
    });
    if (onch) s.addEventListener('change', function () { onch(s.value); });
    return s;
  }
  function ctrl(label, el, cls) { return h('label', { class: 'mx-ctrl ' + (cls || '') }, h('small', null, label), el); }
  function lecture(label, valeur) { return h('div', { class: 'mx-ctrl ro' }, h('small', null, label), h('span', { class: 'mx-ro' }, valeur)); }
  /* Un contrôle par chemin de configuration : éditable si le chemin est modifiable, sinon en
   * lecture seule. opts : {type: select|nombre|case, options, min, max, pas, lib}. */
  function champConfig(ctx, chemin, label, opts) {
    var ex = ctx.ex, val = pathGet(ctx.etat.config, chemin);
    var lib = opts.lib || function (v) { return v === null || v === undefined ? '—' : String(v); };
    if (!permis(ex, chemin)) {
      var ro = lecture(label, lib(val));
      ro.setAttribute('data-chemin', chemin);
      return ro;
    }
    var el;
    var set = function (v) { pathSet(ctx.etat.config, chemin, v); changed(ctx); };
    if (opts.type === 'select') {
      el = select(opts.options.map(function (o) { return Array.isArray(o) ? o : [o, lib(o)]; }).map(function (o) { return [JSON.stringify(o[0]), o[1]]; }), JSON.stringify(val === undefined ? null : val), null, function (v) { set(JSON.parse(v)); });
    } else if (opts.type === 'case') {
      el = h('input', { type: 'checkbox', checked: !!val });
      el.addEventListener('change', function () { set(el.checked); });
    } else {
      el = h('input', { type: 'text', inputmode: 'decimal', class: 'mx-in', value: val === undefined || val === null ? '' : String(val).replace('.', ','), size: '8' });
      el.addEventListener('change', function () {
        var x = trim(el.value) === '' && opts.vide !== undefined ? opts.vide : lireSaisie(el.value);
        if (x === null && opts.vide === undefined) { el.value = val === undefined || val === null ? '' : String(val); return; }
        if (typeof x === 'number' && opts.min !== undefined) x = Math.max(opts.min, x);
        if (typeof x === 'number' && opts.max !== undefined) x = Math.min(opts.max, x);
        if (typeof x === 'number' && opts.entier) x = Math.round(x);
        val = x; el.value = x === null ? '' : String(x).replace('.', ','); set(x);
      });
    }
    var c = ctrl(label, el, 'ed');
    c.setAttribute('data-chemin', chemin);
    return c;
  }
  function marque(ctx, selecteur, cls) {
    var n = ctx.els.work.querySelectorAll(selecteur);
    Array.prototype.forEach.call(n, function (e) { e.classList.add(cls || 'fault'); });
    return n.length;
  }
  function effaceMarques(ctx) {
    Array.prototype.forEach.call(ctx.els.work.querySelectorAll('.fault, .fault-zone'), function (e) { e.classList.remove('fault'); e.classList.remove('fault-zone'); });
  }

  /* ---- Histogramme en miroir : humains au-dessus de l'axe, bots en dessous, chacun à sa
   * propre échelle (les bots sont quelques pour cent : à échelle commune, ils seraient
   * invisibles). La légende le dit. ---- */
  var PAL = ['#2563eb', '#d97706', '#059669', '#7c3aed', '#db2777', '#0891b2', '#65a30d', '#dc2626', '#4f46e5', '#ca8a04'];
  function echelleX(vals, opts) {
    var v = vals.filter(function (x) { return typeof x === 'number' && isFinite(x); });
    var mn = Math.min.apply(null, v), mx = Math.max.apply(null, v);
    var log = opts && opts.log !== undefined ? opts.log : (mn > 0 && mx / mn > 60);
    var a = log ? Math.log10(mn) : mn, b = log ? Math.log10(mx) : mx;
    if (b <= a) b = a + 1;
    return { log: log, min: mn, max: mx, a: a, b: b,
      t: function (x) { var u = log ? Math.log10(Math.max(x, mn)) : x; return (u - a) / (b - a); },
      inv: function (f) { var u = a + f * (b - a); return log ? Math.pow(10, u) : u; } };
  }
  function graduations(sx, n) {
    var out = [];
    if (sx.log) {
      for (var e = Math.floor(sx.a); e <= Math.ceil(sx.b); e++) [1, 2, 5].forEach(function (m) { var v = m * Math.pow(10, e); if (v >= sx.min && v <= sx.max) out.push(v); });
      return out;
    }
    var span = sx.max - sx.min, step = Math.pow(10, Math.floor(Math.log10(span / n)));
    [1, 2, 5, 10].some(function (m) { if (span / (step * m) <= n) { step *= m; return true; } return false; });
    for (var x = Math.ceil(sx.min / step) * step; x <= sx.max + 1e-9; x += step) out.push(Math.round(x * 1e6) / 1e6);
    return out;
  }
  function histoMiroir(o) {
    /* o : {valeurs, classes (0/1), sx, bins, largeur, hauteur, titre, regles:[{seuil, sens, actif}], aria} */
    var W = Math.max(300, Math.round(o.largeur || 640)), H = o.hauteur || (W < 480 ? 200 : 230), padL = 10, padR = 10, top = 18, mid = Math.round(H * 0.56), bot = H - 26;
    var nb = o.bins || 48, hum = new Array(nb).fill(0), bots = new Array(nb).fill(0);
    o.valeurs.forEach(function (x, i) { if (typeof x !== 'number') return; var k = Math.min(nb - 1, Math.max(0, Math.floor(o.sx.t(x) * nb))); if (o.classes[i]) bots[k]++; else hum[k]++; });
    var mh = Math.max.apply(null, hum) || 1, mb = Math.max.apply(null, bots) || 1, bw = (W - padL - padR) / nb;
    var svg = sv('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'mx-histo', role: 'img', 'aria-label': o.aria || 'Histogramme' });
    var X = function (f) { return padL + f * (W - padL - padR); };
    var g = sv('g', { class: 'mx-zones' });
    svg.appendChild(g);
    for (var k = 0; k < nb; k++) {
      if (hum[k]) svg.appendChild(sv('rect', { class: 'mx-bh', x: X(k / nb) + 0.5, y: mid - (mid - top) * hum[k] / mh, width: Math.max(1, bw - 1), height: (mid - top) * hum[k] / mh }));
      if (bots[k]) svg.appendChild(sv('rect', { class: 'mx-bb', x: X(k / nb) + 0.5, y: mid + 1, width: Math.max(1, bw - 1), height: (bot - mid - 4) * bots[k] / mb }));
    }
    svg.appendChild(sv('line', { class: 'mx-axe', x1: padL, x2: W - padR, y1: mid + 0.5, y2: mid + 0.5 }));
    graduations(o.sx, 7).forEach(function (v) {
      var x = X(o.sx.t(v));
      svg.appendChild(sv('line', { class: 'mx-tick', x1: x, x2: x, y1: bot, y2: bot + 4 }));
      svg.appendChild(sv('text', { class: 'mx-tl', x: x, y: bot + 15, 'text-anchor': 'middle' }, nombre(v)));
    });
    svg.appendChild(sv('text', { class: 'mx-lg h', x: padL + 2, y: top - 5 }, 'humains (' + o.classes.filter(function (c) { return !c; }).length + ')'));
    svg.appendChild(sv('text', { class: 'mx-lg b', x: padL + 2, y: bot - 2 }, 'bots (' + o.classes.filter(Boolean).length + ', échelle propre)'));
    /* Zones et curseurs des règles. */
    var zones = [], curseurs = [];
    arr(o.regles).forEach(function (r, i) {
      var z = sv('rect', { class: 'mx-zone' + (r.actif === false ? ' off' : ''), y: top - 2, height: bot - top + 2 });
      var c = sv('g', { class: 'mx-cur' + (r.actif === false ? ' off' : ''), 'data-regle': String(i) },
        sv('line', { x1: 0, x2: 0, y1: top - 6, y2: bot }), sv('rect', { class: 'mx-cur-h', x: -6, y: top - 14, width: 12, height: 12, rx: 3 }));
      g.appendChild(z);
      svg.appendChild(c);
      zones.push(z); curseurs.push(c);
    });
    function place(i, r) {
      var f = Math.max(0, Math.min(1, o.sx.t(r.seuil))), x = X(f);
      var haut = r.sens === '>' || r.sens === '>=';
      zones[i].setAttribute('x', haut ? x : padL);
      zones[i].setAttribute('width', Math.max(0, haut ? W - padR - x : x - padL));
      curseurs[i].setAttribute('transform', 'translate(' + x + ',0)');
    }
    arr(o.regles).forEach(function (r, i) { place(i, r); });
    svg.place = place;
    svg.fraction = function (clientX) {
      var b = svg.getBoundingClientRect();
      var px = (clientX - b.left) * W / b.width;
      return Math.max(0, Math.min(1, (px - padL) / (W - padL - padR)));
    };
    svg.curseurs = curseurs;
    svg.zones = zones;
    return svg;
  }

  /* =========================================================================
   * Plans de travail, un par type
   * ========================================================================= */
  var WORK = {};

  /* ---- seuil ---- */
  WORK.seuil = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work;
    var proba = cfg.seuil_probabilite !== undefined;
    var colonnes = arr(ex.donnees && ex.donnees.colonnes_visibles);
    if (!colonnes.length) colonnes = arr(cfg.regles).map(function (r) { return r.colonne; });
    var pal = ex.palette || {};
    var panel = section(proba ? 'Seuil de probabilité' : (arr(cfg.regles).length > 1 ? 'Tes règles' : 'Ta règle'), 'mx-seuil');
    work.appendChild(panel);
    var B = panel.body;

    /* Jeu affiché pendant le réglage (exercices « choisi-sur »). */
    var jeuRow = null;
    if (cfg.reglage_sur !== undefined) {
      var noms = Object.keys(ex.jeux || {});
      var sJeu = select(noms.map(function (n) { return [n, core.libelleJeu(ex, n)]; }), cfg.reglage_sur, { 'aria-label': 'Jeu regardé pendant le réglage' }, function (v) { cfg.reglage_sur = v; changed(ctx); redraw(); });
      if (!permis(ex, 'reglage_sur')) sJeu.disabled = true;
      jeuRow = h('div', { class: 'mx-row mx-jeu', 'data-chemin': 'reglage_sur' }, h('span', { class: 'mx-k' }, 'Tu regardes'), sJeu,
        h('span', { class: 'mx-note' }, 'Le moteur note sur quel jeu tu as réglé le seuil.'));
      B.appendChild(jeuRow);
    }
    var regleBox = h('div', { class: 'mx-regles' });
    B.appendChild(regleBox);
    var chartBox = h('div', { class: 'mx-chart' });
    B.appendChild(chartBox);
    var bilanBox = h('div', { class: 'mx-bilan', 'aria-live': 'polite' });
    B.appendChild(bilanBox);

    var y = null, table = null;
    function rangs() { return core.rangsJeu(ex, core.jeuAffiche(ex, cfg)); }
    function probas(rr) {
      /* Probabilités du verdict, par le moteur (internes.probasSeuil) : même modèle, même jeu ;
       * le moteur mémorise l'entraînement, bouger le seuil ne réentraîne rien. */
      return ML.exercise.internes.probasSeuil(ex, cfg, core.jeuAffiche(ex, cfg)).probas;
    }
    var svg = null, sxs = [];
    function pasDe(col) { return (pal.pas_par_colonne && pal.pas_par_colonne[col]) || pal.pas || null; }
    function arrondi(col, v, sx) {
      var p = pasDe(col);
      if (!p) { var span = sx.log ? v : (sx.max - sx.min); p = Math.pow(10, Math.floor(Math.log10(Math.max(span, 1e-9) / 200))); }
      return Math.round(v / p) * p;
    }
    function drawRegles() {
      clear(regleBox);
      if (proba) {
        var inp = h('input', { type: 'range', min: '0', max: '1', step: '0.01', value: String(cfg.seuil_probabilite), 'aria-label': 'Seuil de probabilité' });
        var num = h('input', { type: 'text', inputmode: 'decimal', class: 'mx-in', size: '6', value: String(cfg.seuil_probabilite).replace('.', ','), 'aria-label': 'Seuil de probabilité (valeur)' });
        var ok = permis(ex, 'seuil_probabilite');
        inp.disabled = !ok; num.disabled = !ok;
        inp.addEventListener('input', function () { cfg.seuil_probabilite = +inp.value; num.value = inp.value.replace('.', ','); maj(); });
        inp.addEventListener('change', function () { changed(ctx); });
        num.addEventListener('change', function () { var x = lireSaisie(num.value); if (x === null) return; cfg.seuil_probabilite = Math.max(0, Math.min(1, x)); inp.value = String(cfg.seuil_probabilite); maj(); changed(ctx); });
        regleBox.appendChild(h('div', { class: 'mx-regle', 'data-curseur': 'seuil_probabilite' }, h('span', { class: 'mx-rtxt' }, 'bot si probabilité >'), num, inp));
        return;
      }
      arr(cfg.regles).forEach(function (r, i) {
        if (i > 0) {
          var con = cfg.connecteur || 'et';
          var sCon = select([['et', 'ET'], ['ou', 'OU']], con, { 'aria-label': 'Connecteur entre les règles' }, function (v) { cfg.connecteur = v; changed(ctx); maj(); });
          if (!permis(ex, 'connecteur')) sCon.disabled = true;
          regleBox.appendChild(h('div', { class: 'mx-con', 'data-chemin': 'connecteur' }, sCon));
        }
        var row = h('div', { class: 'mx-regle', 'data-curseur': 'regle:' + i },
          h('span', { class: 'mx-rn' }, String(i + 1)), h('span', { class: 'mx-rtxt' }, 'bot si'));
        var sCol = select(colonnes, r.colonne, { 'aria-label': 'Colonne de la règle ' + (i + 1) }, function (v) { r.colonne = v; r.seuil = arrondi(v, ML.util.median(colonneVals(v)), echelleX(colonneVals(v))); changed(ctx); redraw(); });
        sCol.disabled = !permis(ex, 'regles.' + i + '.colonne');
        var sSens = select([['>', '> au-dessus'], ['<=', '≤ en dessous'], ['>=', '≥ au-dessus'], ['<', '< en dessous']], r.sens, { 'aria-label': 'Sens de la règle ' + (i + 1) }, function (v) { r.sens = v; changed(ctx); maj(); });
        sSens.disabled = !permis(ex, 'regles.' + i + '.sens');
        var num = h('input', { type: 'text', inputmode: 'decimal', class: 'mx-in', size: '7', value: String(r.seuil).replace('.', ','), 'aria-label': 'Seuil de la règle ' + (i + 1) });
        num.disabled = !permis(ex, 'regles.' + i + '.seuil');
        num.addEventListener('change', function () { var x = lireSaisie(num.value); if (x === null) { num.value = String(r.seuil).replace('.', ','); return; } r.seuil = x; changed(ctx); maj(); });
        var sl = h('input', { type: 'range', min: '0', max: '1000', step: '1', 'aria-label': 'Curseur du seuil de la règle ' + (i + 1) });
        sl.disabled = num.disabled;
        sl.addEventListener('input', function () { var sx = sxs[i]; r.seuil = arrondi(r.colonne, sx.inv(+sl.value / 1000), sx); num.value = String(r.seuil).replace('.', ','); maj(true); });
        sl.addEventListener('change', function () { changed(ctx); });
        row.appendChild(sCol); row.appendChild(sSens); row.appendChild(num);
        row.appendChild(h('span', { class: 'mx-sl' }, sl));
        row.num = num; row.sl = sl;
        regleBox.appendChild(row);
      });
    }
    function colonneVals(col) { var rr = rangs(); var v = ML.donnees.colonne(rr.t, col); return rr.rangs.map(function (i) { return v[i]; }); }
    function drawChart() {
      clear(chartBox);
      var rr = rangs(); table = rr.t; y = ML.donnees.colonne(rr.t, 'est_bot');
      var classes = rr.rangs.map(function (i) { return y[i]; });
      var charts = [];
      if (proba) {
        var p = probas(rr), sx = echelleX([0, 1], { log: false });
        sxs = [sx];
        svg = histoMiroir({ largeur: chartBox.clientWidth, valeurs: p, classes: classes, sx: sx, regles: [{ seuil: cfg.seuil_probabilite, sens: '>' }], aria: 'Probabilité de bot donnée par le modèle, humains et bots' });
        charts.push(h('figure', { class: 'mx-fig' }, svg, h('figcaption', null, 'Probabilité « bot » donnée par le modèle · ' + core.libelleJeu(ex, core.jeuAffiche(ex, cfg)))));
        brancher(svg, 0);
      } else {
        sxs = [];
        var cols = [];
        arr(cfg.regles).forEach(function (r) { if (cols.indexOf(r.colonne) < 0) cols.push(r.colonne); });
        var svgs = {};
        cols.forEach(function (col) {
          var vals = colonneVals(col), sx = echelleX(vals);
          var regs = arr(cfg.regles).map(function (r) { return { seuil: r.seuil, sens: r.sens, actif: r.colonne === col }; });
          var s = histoMiroir({ largeur: chartBox.clientWidth, valeurs: vals, classes: classes, sx: sx, regles: regs, aria: 'Histogramme de ' + col + ', humains et bots, ' + core.libelleJeu(ex, core.jeuAffiche(ex, cfg)) });
          svgs[col] = { svg: s, sx: sx };
          charts.push(h('figure', { class: 'mx-fig' }, s, h('figcaption', null, h('code', null, col), ' · ' + core.libelleJeu(ex, core.jeuAffiche(ex, cfg)) + (sx.log ? ' · échelle logarithmique' : ''))));
        });
        arr(cfg.regles).forEach(function (r, i) {
          var e = svgs[r.colonne];
          sxs[i] = e.sx;
          brancher(e.svg, i);
          arr(cfg.regles).forEach(function (r2, j) { if (r2.colonne !== r.colonne) { e.svg.curseurs[j].style.display = 'none'; e.svg.zones[j].style.display = 'none'; } });
        });
        svg = svgs;
      }
      charts.forEach(function (c) { chartBox.appendChild(c); });
    }
    /* Glisser le curseur à la souris ou au doigt (le clavier passe par le curseur natif). */
    function brancher(s, i) {
      var cur = s.curseurs[i];
      var chemin = proba ? 'seuil_probabilite' : 'regles.' + i + '.seuil';
      if (!permis(ex, chemin)) return;
      cur.classList.add('drag');
      var actif = false;
      function moveTo(ev) {
        var f = s.fraction(ev.clientX), sx = sxs[i];
        if (proba) cfg.seuil_probabilite = Math.round(f * 100) / 100;
        else cfg.regles[i].seuil = arrondi(cfg.regles[i].colonne, sx.inv(f), sx);
        maj(true);
      }
      s.addEventListener('pointerdown', function (ev) {
        var f = s.fraction(ev.clientX), sx = sxs[i];
        /* Le clic choisit le curseur le plus proche quand plusieurs partagent l'histogramme. */
        var best = i, bd = Infinity;
        s.curseurs.forEach(function (c, j) {
          if (c.style.display === 'none') return;
          var r = proba ? { seuil: cfg.seuil_probabilite } : cfg.regles[j];
          var d = Math.abs(sxs[j] ? sxs[j].t(r.seuil) - f : 1);
          if (d < bd) { bd = d; best = j; }
        });
        if (best !== i) return;
        void sx;
        actif = true; s.setPointerCapture(ev.pointerId); moveTo(ev); ev.preventDefault();
      });
      s.addEventListener('pointermove', function (ev) { if (actif) moveTo(ev); });
      s.addEventListener('pointerup', function () { if (actif) { actif = false; changed(ctx); drawRegles(); maj(); } });
    }
    function maj(depuisCurseur) {
      /* Position des curseurs, valeurs des champs, bilan en direct sur le jeu regardé. */
      if (proba) svg.place(0, { seuil: cfg.seuil_probabilite, sens: '>' });
      else arr(cfg.regles).forEach(function (r, i) {
        var e = svg[r.colonne];
        if (e) arr(cfg.regles).forEach(function (r2, j) { if (r2.colonne === r.colonne) e.svg.place(j, r2); });
        var row = regleBox.querySelector('[data-curseur="regle:' + i + '"]');
        if (row && row.sl && sxs[i]) { row.sl.value = String(Math.round(sxs[i].t(r.seuil) * 1000)); if (depuisCurseur) row.num.value = String(r.seuil).replace('.', ','); }
      });
      bilan();
    }
    function bilan() {
      clear(bilanBox);
      var nom = core.jeuAffiche(ex, cfg), s;
      if (proba) {
        var rr = rangs(), p = probas(rr), yy = rr.rangs.map(function (i) { return y[i]; });
        s = ML.metriques.scores(yy, p.map(function (q) { return ML.modeles.classer(q, cfg.seuil_probabilite); }));
      } else s = core.bilanRegles(ex, nom, cfg.regles, cfg.connecteur);
      bilanBox.appendChild(h('span', { class: 'mx-k' }, 'En direct · ' + core.libelleJeu(ex, nom)));
      var cell = function (lib, v, sub, cls) { return h('div', { class: 'mx-stat ' + (cls || '') }, h('small', null, lib), h('b', null, v), sub ? h('span', null, sub) : null); };
      bilanBox.appendChild(h('div', { class: 'mx-stats' },
        cell('bots attrapés', s.bots_attrapes + ' / ' + s.bots, pctTxt(s.part_attrapes), 'b'),
        cell('humains bloqués', s.humains_bloques + ' / ' + s.humains, pctTxt(s.part_bloques), 'h'),
        cell('erreurs', String(s.erreurs), s.fn + ' bots ratés · ' + s.fp + ' humains bloqués')));
    }
    function redraw() { drawRegles(); drawChart(); maj(); }
    redraw();
    var largeur = chartBox.clientWidth;
    var onResize = function () {
      clearTimeout(ctx.tResize);
      ctx.tResize = setTimeout(function () { if (Math.abs(chartBox.clientWidth - largeur) > 24) { largeur = chartBox.clientWidth; drawChart(); maj(); if (ctx.verdict) (ctx.onVerdict || []).forEach(function (f) { f(ctx.verdict); }); } }, 150);
    };
    window.addEventListener('resize', onResize);
    var stop0 = ctx.stop;
    ctx.stop = function () { window.removeEventListener('resize', onResize); stop0(); };
    on(ctx, 'onVerdict', function (v) {
      effaceMarques(ctx);
      var d = v.diagnostic;
      if (!d || v.ok) return;
      var ou = d.ou || {};
      if (ou.curseur) {
        var row = regleBox.querySelector('[data-curseur="' + ou.curseur + '"]');
        if (row) row.classList.add('fault');
        var m = /^regle:(\d+)$/.exec(ou.curseur), i = m ? +m[1] : 0;
        var sObj = proba ? svg : (svg[(cfg.regles[i] || {}).colonne] || {}).svg;
        if (sObj) { sObj.curseurs[i].classList.add('fault'); if (ou.champ === 'sens' || ou.cote) sObj.zones[i].classList.add('fault-zone'); }
      }
      if (ou.genre === 'colonne') Array.prototype.forEach.call(regleBox.querySelectorAll('select[aria-label^="Colonne"]'), function (s) { s.classList.add('fault'); });
      if (ou.genre === 'protocole' && jeuRow) jeuRow.classList.add('fault');
      if (ou.champ === 'connecteur') { var con = regleBox.querySelector('[data-chemin="connecteur"] select'); if (con) con.classList.add('fault'); }
    });
  };

  /* ---- calcul ---- */
  WORK.calcul = function (ctx) { ctx.els.work.appendChild(champsPanel(ctx, 'Tes réponses')); };
  function entreeVue(c) {
    /* Données de la question montrées à côté du champ, jamais la réponse (pas de vue pour
     * case-matrice ni prediction : la matrice ou la configuration est ce qu'il faut trouver). */
    var e = c.entree || {}, q = c.question;
    if (c.affiche_entree === false) return null;
    if (q === 'metrique' && e.matrice) {
      var m = Array.isArray(e.matrice) ? { vn: e.matrice[0][0], fp: e.matrice[0][1], fn: e.matrice[1][0], vp: e.matrice[1][1] } : e.matrice;
      return matriceVue(m);
    }
    if (q === 'sigmoide' || q === 'somme-ponderee') {
      return h('table', { class: 'mx-tbl mini' }, h('thead', null, h('tr', null, h('th', null, 'colonne'), h('th', null, 'coefficient'), h('th', null, 'valeur de la session'))),
        h('tbody', null, Object.keys(e.coefficients || {}).map(function (k) { return h('tr', { 'data-colonne': k }, h('th', null, k), h('td', null, nombre(e.coefficients[k], 4)), h('td', null, nombre((e.session || {})[k], 4))); }),
          e.intercept !== undefined ? h('tr', null, h('th', null, 'intercept'), h('td', null, nombre(e.intercept, 4)), h('td', null, '')) : null));
    }
    if (q === 'distance') {
      var cols = Object.keys(e.a || {});
      return h('table', { class: 'mx-tbl mini' }, h('thead', null, h('tr', null, h('th', null, ''), cols.map(function (k) { return h('th', null, k); }))),
        h('tbody', null, h('tr', null, h('th', null, 'A'), cols.map(function (k) { return h('td', null, nombre(e.a[k])); })),
          h('tr', null, h('th', null, 'B'), cols.map(function (k) { return h('td', null, nombre(e.b[k])); })),
          e.standardise ? h('tr', null, h('th', null, 'moyenne'), cols.map(function (k) { return h('td', null, nombre(e.moyennes[k])); })) : null,
          e.standardise ? h('tr', null, h('th', null, 'écart-type'), cols.map(function (k) { return h('td', null, nombre(e.ecarts_types[k])); })) : null));
    }
    if (q === 'standardiser') return h('p', { class: 'mx-donne' }, 'valeur ', h('b', null, nombre(e.valeur)), ' · moyenne ', h('b', null, nombre(e.moyenne)), ' · écart-type ', h('b', null, nombre(e.ecart_type)));
    if (q === 'minmax') return h('p', { class: 'mx-donne' }, 'valeur ', h('b', null, nombre(e.valeur)), ' · min ', h('b', null, nombre(e.min)), ' · max ', h('b', null, nombre(e.max)));
    if (q === 'psi') {
      return h('table', { class: 'mx-tbl mini' }, h('thead', null, h('tr', null, h('th', null, 'tranche'), arr(e.parts_reference).map(function (x, i) { return h('th', null, String(i + 1)); }))),
        h('tbody', null, h('tr', null, h('th', null, 'référence'), arr(e.parts_reference).map(function (x) { return h('td', null, nombre(x, 3)); })),
          h('tr', null, h('th', null, 'courante'), arr(e.parts_courantes).map(function (x) { return h('td', null, nombre(x, 3)); }))));
    }
    if (q === 'ks') return h('div', { class: 'mx-donne' }, h('p', null, 'A : ', arr(e.a).map(function (x) { return nombre(x); }).join(' · ')), h('p', null, 'B : ', arr(e.b).map(function (x) { return nombre(x); }).join(' · ')));
    return null;
  }
  function matriceVue(m, faute) {
    var cell = function (k, lib) { return h('td', { class: 'mx-mc ' + k + (faute === k ? ' fault' : ''), 'data-case': k }, h('b', null, String(m[k])), h('small', null, lib)); };
    return h('table', { class: 'mx-matrice', 'aria-label': 'Matrice de confusion : lignes = vérité, colonnes = prédiction' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', { scope: 'col' }, 'prédit humain'), h('th', { scope: 'col' }, 'prédit bot'))),
      h('tbody', null,
        h('tr', null, h('th', { scope: 'row' }, 'vrai humain'), cell('vn', 'vrais négatifs'), cell('fp', 'faux positifs')),
        h('tr', null, h('th', { scope: 'row' }, 'vrai bot'), cell('fn', 'faux négatifs'), cell('vp', 'vrais positifs'))));
  }
  function champsPanel(ctx, titre) {
    var ex = ctx.ex, p = section(titre, 'mx-champs');
    var list = h('div', { class: 'mx-fields' });
    p.body.appendChild(list);
    var rows = {};
    core.champs(ex).forEach(function (c) {
      var id = nid('f'), s = core.saisieDe(c), val = ctx.etat.reponses[c.id] || '';
      var set = function (v) { ctx.etat.reponses[c.id] = v; changed(ctx); row.classList.remove('bad', 'ok', 'vide'); };
      var control;
      if (s === 'choix' || s === 'ouinon') {
        var opts = core.choixDe(c) || [];
        if (opts.length <= 5) {
          /* Options longues : un bloc par option, pleine largeur, texte à gauche (pas de pastille). */
          var longues = opts.some(function (o) { return String(o.libelle).length > 28; });
          control = h('div', { class: 'mx-radios' + (longues ? ' long' : ''), role: 'radiogroup', 'aria-labelledby': id + '-l' });
          opts.forEach(function (o) {
            var r = h('input', { type: 'radio', name: id, value: o.valeur, checked: val === o.valeur });
            r.addEventListener('change', function () { if (r.checked) set(o.valeur); });
            control.appendChild(h('label', { class: 'mx-radio' }, r, h('span', null, o.libelle)));
          });
        } else {
          control = select([['', '— choisir —']].concat(opts.map(function (o) { return [o.valeur, o.libelle]; })), val, { id: id, 'aria-labelledby': id + '-l' }, set);
        }
      } else {
        control = h('input', { id: id, type: 'text', class: 'mx-in', value: val, inputmode: s === 'texte' ? null : (s === 'entier' ? 'numeric' : 'decimal'), placeholder: c.aide || (s === 'entier' ? 'un entier' : s === 'nombre' ? 'un nombre (0,25 ou 25 %)' : ''), autocomplete: 'off' });
        control.addEventListener('input', function () { set(control.value); });
      }
      var vue = entreeVue(c);
      var msg = h('p', { class: 'mx-field-m', 'aria-live': 'polite' });
      var row = h('div', { class: 'mx-field', 'data-champ': c.id },
        h('label', { class: 'mx-field-l', id: id + '-l', for: s === 'choix' || s === 'ouinon' ? null : id }, inline(c.libelle || c.id)),
        h('div', { class: 'mx-field-c' }, vue ? h('div', { class: 'mx-field-v' }, vue) : null, control, msg));
      rows[c.id] = { row: row, msg: msg };
      list.appendChild(row);
    });
    on(ctx, 'onVerdict', function (v) {
      var d = v.diagnostic;
      /* Le champ désigné : l'id de ou, quel que soit le genre (champ, colonne, regle-alerte…). */
      var designe = d && !v.ok && d.ou && d.ou.id !== undefined ? String(d.ou.id) : null;
      arr(v.objectifs).forEach(function (o) {
        var r = rows[o.id];
        if (!r || o.type !== 'champ') return;
        r.row.classList.remove('bad', 'ok', 'vide', 'fault');
        r.row.classList.add(o.ok ? 'ok' : (o.vide ? 'vide' : 'bad'));
        clear(r.msg);
        if (o.ok) r.msg.appendChild(h('span', { class: 'okt' }, '✓ juste'));
        else if (o.vide) r.msg.textContent = 'à remplir';
        else if (designe === String(o.id) || (d && o.diagnostic === d)) r.msg.textContent = 'C\'est ce champ que désigne le diagnostic.';
        else r.msg.textContent = 'faux';
        Array.prototype.forEach.call(r.row.querySelectorAll('.fault'), function (e) { e.classList.remove('fault'); });
        if (!o.ok && designe === String(o.id)) {
          r.row.classList.add('fault');
          Array.prototype.forEach.call(r.row.querySelectorAll('.mx-field-c input:not([type="radio"]), .mx-field-c select, .mx-radios'), function (e) { e.classList.add('fault'); });
        }
        if (!o.ok && o.diagnostic && o.diagnostic.ou && o.diagnostic.ou.genre === 'colonne' && o.diagnostic.ou.nom) {
          var tr = r.row.querySelector('tr[data-colonne="' + o.diagnostic.ou.nom + '"]');
          if (tr) tr.classList.add('fault');
        }
      });
    });
    return p;
  }

  /* ---- Visuel révélé : histogramme des semaines, montré après un nombre d'indices ---- */
  function visuelPanel(ctx, vz) {
    var p = section(vz.titre || 'Ce que montrent les données', 'mx-visuel');
    var B = p.body;
    function dessiner() {
      clear(B);
      var seuilIndices = vz.apres_indice || 0;
      if (ctx.hints < seuilIndices && !ctx.st.fait) {
        B.appendChild(h('p', { class: 'mx-note' }, 'Ce graphique s\'ouvre avec l\'indice ' + seuilIndices + ', ou une fois l\'exercice réussi. Prédis d\'abord.'));
        return;
      }
      var t = ML.donnees.jeu('botgen'), y = ML.donnees.colonne(t, 'est_bot'), v = ML.donnees.colonne(t, vz.colonne);
      var toutes = arr(vz.semaines || [1]).map(function (sem) { return ML.donnees.filtrer(t, { semaines: [sem] }); });
      var sx = echelleX([].concat.apply([], toutes.map(function (rr) { return rr.map(function (i) { return v[i]; }); })));
      arr(vz.semaines || [1]).forEach(function (sem, k) {
        var rr = toutes[k];
        var s = histoMiroir({ largeur: B.clientWidth, valeurs: rr.map(function (i) { return v[i]; }), classes: rr.map(function (i) { return y[i]; }), sx: sx, hauteur: 170,
          regles: vz.regle ? [{ seuil: vz.regle.seuil, sens: vz.regle.sens }] : [], aria: 'Histogramme de ' + vz.colonne + ', semaine ' + sem });
        B.appendChild(h('figure', { class: 'mx-fig' }, s, h('figcaption', null, 'Semaine ' + sem + ' · ', h('code', null, vz.colonne))));
      });
      if (vz.legende) B.appendChild(h('p', { class: 'mx-note' }, inline(vz.legende)));
    }
    dessiner();
    on(ctx, 'onHint', dessiner);
    on(ctx, 'onVerdict', function (v) { if (v.ok) dessiner(); });
    return p;
  }

  /* ---- ordre ---- */
  WORK.ordre = function (ctx) {
    var ex = ctx.ex, p = section(ex.rendu === 'frise' ? 'La frise' : 'Les étapes', 'mx-ordre' + (ex.rendu === 'frise' ? ' frise' : ''));
    ctx.els.work.appendChild(p);
    var lib = {};
    arr(ex.elements).forEach(function (e) { if (isObj(e)) lib[e.id] = e; else lib[e] = { id: e, libelle: e }; });
    var ol = h('ol', { class: 'mx-olist' });
    p.body.appendChild(h('p', { class: 'mx-note' }, 'Déplace chaque étape avec ses flèches (ou Alt + flèche haut et bas au clavier), puis vérifie.'));
    p.body.appendChild(ol);
    var fautes = [];
    function draw(focusId) {
      clear(ol);
      arr(ctx.etat.ordre).forEach(function (id, i) {
        var e = lib[id] || { id: id, libelle: id };
        var up = h('button', { type: 'button', class: 'mx-mini', 'aria-label': 'Monter « ' + e.libelle + ' »', disabled: i === 0, onclick: function () { bouge(i, -1); } }, '↑');
        var dn = h('button', { type: 'button', class: 'mx-mini', 'aria-label': 'Descendre « ' + e.libelle + ' »', disabled: i === ctx.etat.ordre.length - 1, onclick: function () { bouge(i, 1); } }, '↓');
        var li = h('li', { class: 'mx-oi' + (fautes.indexOf(i) >= 0 ? ' fault' : ''), tabindex: '0', 'data-id': id, 'aria-label': (i + 1) + ' : ' + e.libelle },
          h('span', { class: 'mx-on' }, String(i + 1)), h('span', { class: 'mx-ot' }, inline(e.libelle), e.detail ? h('small', null, inline(e.detail)) : null), h('span', { class: 'mx-oa' }, up, dn));
        li.addEventListener('keydown', function (ev) {
          if (ev.altKey && ev.key === 'ArrowUp') { ev.preventDefault(); bouge(i, -1); }
          else if (ev.altKey && ev.key === 'ArrowDown') { ev.preventDefault(); bouge(i, 1); }
        });
        ol.appendChild(li);
        if (focusId === id) li.focus();
      });
    }
    function bouge(i, d) {
      var o = ctx.etat.ordre, j = i + d;
      if (j < 0 || j >= o.length) return;
      var x = o[i]; o[i] = o[j]; o[j] = x;
      fautes = [];
      changed(ctx);
      draw(x);
    }
    draw();
    on(ctx, 'onVerdict', function (v) { var o = arr(v.objectifs)[0]; fautes = v.ok ? [] : arr((o && o.positions) || (v.diagnostic && v.diagnostic.ou && v.diagnostic.ou.rangs)); draw(); });
  };

  /* ---- Tableau des mesures (selection-features, reglage) ---- */
  var MET_LIB = { f1: 'F1', accuracy: 'exactitude', precision: 'précision', rappel: 'rappel' };
  /* Ce sur quoi portent les scores, lu dans la configuration que le moteur exécute
   * (exercise.internes.configExecution) : nombre de plis, stratification, test caché ou non. */
  function noteValidation(ex, cfg) {
    var c = null;
    try { c = ML.exercise.internes.configExecution(ex, cfg || {}); } catch (e) { c = null; }
    var d = ex.donnees || {}, v = (c && c.validation) || { k: 5 }, test = c ? c.test : (d.test_cache === null ? null : {});
    var sem = arr((c && c.donnees && c.donnees.semaines) || d.semaines || [1]);
    var jeu = sem.length > 1 ? 'des semaines ' + sem.join(' et ') : 'de la semaine ' + sem[0];
    var plis = 'Validation croisée ' + (v.stratifie === false || v.decoupage === 'hasard' ? '' : 'stratifiée ') + 'à ' + (v.k || 5) + ' plis';
    if (!test) return plis + ' sur toutes les sessions ' + jeu + ' : pas de test mis à part dans cet exercice.';
    var part = Math.round((test.part === undefined ? 0.3 : test.part) * 100);
    return plis + ' sur la partie d\'entraînement (' + (100 - part) + ' % des sessions ' + jeu + '). ' +
      (permis(ex, 'rendu') ? 'Les ' + part + ' % restants forment le test caché, qui ne s\'affiche qu\'au rendu.' : 'Les ' + part + ' % restants forment le test caché, qui ne s\'affiche jamais ici.');
  }
  function mesuresVue(ctx, m, mtObj) {
    var box = h('div', { class: 'mx-mesures' });
    if (!m || !m.vc) { box.appendChild(h('p', { class: 'mx-note' }, 'Vérifie pour entraîner le modèle et voir ses scores.')); return box; }
    var mets = ['f1', 'precision', 'rappel', 'accuracy'].filter(function (k) { return m.vc[k]; });
    var tbl = h('table', { class: 'mx-tbl' }, h('thead', null, h('tr', null, h('th', null, 'métrique'), h('th', null, 'validation croisée'), h('th', null, 'écart-type'), h('th', null, 'apprentissage'), m.test ? h('th', null, 'test caché') : null)),
      h('tbody', null, mets.map(function (k) {
        var r = m.vc[k], te = m.test ? m.test[k === 'accuracy' ? 'accuracy' : k] : undefined;
        return h('tr', { class: k === mtObj ? 'cur' : '', 'data-metrique': k }, h('th', null, MET_LIB[k] || k), h('td', null, nombre(r.validation, 3)), h('td', null, '± ' + nombre(r.ecart_type, 3)), h('td', null, nombre(r.entrainement, 3)), m.test ? h('td', null, nombre(te, 3)) : null);
      })));
    box.appendChild(h('div', { class: 'mx-scroll' }, tbl));
    var k0 = mtObj && m.vc[mtObj] ? mtObj : mets[0];
    if (k0) {
      var r0 = m.vc[k0];
      box.appendChild(h('div', { class: 'mx-ecart', 'aria-hidden': 'true' },
        h('div', { class: 'mx-eb' }, h('small', null, 'apprentissage'), h('span', { class: 'tr', style: 'width:' + Math.round(100 * Math.max(0, r0.entrainement)) + '%' }), h('b', null, nombre(r0.entrainement, 3))),
        h('div', { class: 'mx-eb' }, h('small', null, 'validation'), h('span', { class: 'va', style: 'width:' + Math.round(100 * Math.max(0, r0.validation)) + '%' }), h('b', null, nombre(r0.validation, 3)))));
    }
    if (m.autres) Object.keys(m.autres).forEach(function (nom) {
      var s = m.autres[nom];
      box.appendChild(h('p', { class: 'mx-note' }, 'Sur ' + core.libelleJeu(ctx.ex, nom) + ' : F1 ' + nombre(s.f1, 3) + ', ' + s.bots_attrapes + ' bots attrapés sur ' + s.bots + ', ' + s.humains_bloques + ' humains bloqués.'));
    });
    return box;
  }
  function modeleTxt(m) {
    if (!m) return '—';
    var p = [];
    ['C', 'max_depth', 'min_samples_leaf', 'n_estimators', 'class_weight', 'k'].forEach(function (k) { if (m[k] !== undefined) p.push(k + '=' + (m[k] === null ? 'None' : m[k])); });
    var NOM = { logistique: 'régression logistique', arbre: 'arbre de décision', foret: 'forêt aléatoire', knn: 'k plus proches voisins' };
    return (NOM[m.type] || m.type) + (p.length ? ' (' + p.join(', ') + ')' : '');
  }

  /* ---- selection-features ---- */
  WORK['selection-features'] = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work, pal = ex.palette || {};
    var dispo = arr(pal.colonnes || (ex.donnees && ex.donnees.colonnes_visibles));
    arr(cfg.colonnes).forEach(function (c) { if (dispo.indexOf(c) < 0) dispo.push(c); });
    var base = ex.colonnes_base || core.MESURES.concat(['regularite', 'heure', 'pays']);
    var split = h('div', { class: 'mx-split' });
    work.appendChild(split);
    var pC = section('Colonnes données au modèle', 'mx-cols');
    split.appendChild(pC);
    var okCol = permis(ex, 'colonnes');
    var ul = h('ul', { class: 'mx-checks' });
    dispo.forEach(function (c) {
      var id = nid('c');
      var cb = h('input', { type: 'checkbox', id: id, checked: arr(cfg.colonnes).indexOf(c) >= 0, disabled: !okCol });
      cb.addEventListener('change', function () {
        var l = arr(cfg.colonnes).filter(function (x) { return x !== c; });
        if (cb.checked) l = dispo.filter(function (x) { return x === c || l.indexOf(x) >= 0; });
        cfg.colonnes = l; changed(ctx); effaceMarques(ctx);
      });
      ul.appendChild(h('li', { class: 'mx-check', 'data-colonne': c, 'data-groupe': base.indexOf(c) >= 0 ? 'retenues' : 'ajoutees' }, cb, h('label', { for: id }, h('code', null, c), pal.descriptions && pal.descriptions[c] ? h('small', null, pal.descriptions[c]) : null)));
    });
    pC.body.appendChild(ul);
    var trans = arr(pal.transformations);
    if (trans.length) {
      pC.body.appendChild(h('h4', { class: 'mx-h4' }, 'Transformations'));
      var okTr = permis(ex, 'transformations');
      var ul2 = h('ul', { class: 'mx-checks' });
      trans.forEach(function (tr) {
        var id = nid('t'), cle = JSON.stringify(tr);
        var actif = function () { return arr(cfg.transformations).some(function (x) { return JSON.stringify(x) === cle; }); };
        var cb = h('input', { type: 'checkbox', id: id, checked: actif(), disabled: !okTr });
        cb.addEventListener('change', function () {
          var l = arr(cfg.transformations).filter(function (x) { return JSON.stringify(x) !== cle; });
          if (cb.checked) l.push(clone(tr));
          cfg.transformations = l; changed(ctx); effaceMarques(ctx);
        });
        var txt = tr.type === 'ratio' ? 'ratio(' + tr.a + ', ' + tr.b + ')' : tr.type + '(' + tr.colonne + ')';
        ul2.appendChild(h('li', { class: 'mx-check', 'data-transformation': tr.type, 'data-colonne': tr.colonne || '', 'data-groupe': tr.type === 'entier' || tr.type === 'one-hot' ? 'categorielles' : 'ajoutees' }, cb, h('label', { for: id }, h('code', null, txt), tr.libelle ? h('small', null, tr.libelle) : null)));
      });
      pC.body.appendChild(ul2);
    }
    var pR = section('Modèle et scores', 'mx-res');
    split.appendChild(pR);
    pR.body.appendChild(lecture('modèle', modeleTxt(cfg.modele)));
    if (arr(cfg.preparation).length) pR.body.appendChild(lecture('préparation', arr(cfg.preparation).join(', ')));
    var mBox = h('div');
    pR.body.appendChild(mBox);
    var mt = (arr(ex.objectifs).filter(function (o) { return o.metrique; })[0] || {}).metrique || 'f1';
    mBox.appendChild(mesuresVue(ctx, null, mt));
    pR.body.appendChild(h('p', { class: 'mx-note' }, noteValidation(ex, cfg)));
    on(ctx, 'onVerdict', function (v) {
      clear(mBox); mBox.appendChild(mesuresVue(ctx, v.mesures, mt));
      effaceMarques(ctx);
      var d = v.diagnostic, ou = d && !v.ok ? d.ou || {} : {};
      if (ou.genre === 'colonne' && ou.groupe) {
        /* Le groupe désigné, jamais la colonne seule (règle du cran au-dessus). */
        var n = marque(ctx, '.mx-check[data-groupe="' + ou.groupe + '"]');
        if (!n && ou.groupe === 'retenues') marque(ctx, '.mx-check');
        if (ou.groupe === 'categorielles') marque(ctx, '.mx-check[data-transformation="entier"], .mx-check[data-transformation="one-hot"]');
      }
      if (ou.genre === 'metrique') marque(ctx, 'tr[data-metrique="' + (ou.nom || mt) + '"]');
    });
  };

  /* ---- reglage ---- */
  var MODELES = [['logistique', 'régression logistique'], ['arbre', 'arbre de décision'], ['foret', 'forêt aléatoire'], ['knn', 'k plus proches voisins']];
  var HYPER = { logistique: ['C', 'class_weight'], arbre: ['max_depth', 'min_samples_leaf', 'class_weight'], foret: ['n_estimators', 'max_depth', 'min_samples_leaf', 'class_weight'], knn: ['k'] };
  var HYPER_DEF = {
    C: [0.001, 0.01, 0.1, 1, 10, 100, 1000], max_depth: [null, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20], min_samples_leaf: [1, 2, 3, 5, 10, 20, 50, 100],
    n_estimators: [1, 5, 10, 20, 50, 100, 200], class_weight: [null, 'balanced'], k: [1, 3, 5, 9, 15, 25, 51]
  };
  function libHyper(k, v) { return v === null || v === undefined ? (k === 'max_depth' ? 'sans limite' : 'aucun') : String(v); }
  WORK.reglage = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work, pal = ex.palette || {};
    cfg.modele = cfg.modele || {};
    var split = h('div', { class: 'mx-split' });
    work.appendChild(split);
    var pM = section('Modèle et réglages', 'mx-hyper');
    split.appendChild(pM);
    var form = h('div', { class: 'mx-form' });
    pM.body.appendChild(form);
    function drawForm() {
      clear(form);
      var mods = arr(pal.modeles).length ? MODELES.filter(function (m) { return pal.modeles.indexOf(m[0]) >= 0; }) : MODELES;
      var cMod = champConfig(ctx, 'modele.type', 'modèle', { type: 'select', options: mods, lib: function (v) { return (MODELES.filter(function (m) { return m[0] === v; })[0] || [v, v])[1]; } });
      form.appendChild(cMod);
      var sel = cMod.querySelector('select');
      if (sel) sel.addEventListener('change', function () { drawForm(); });
      (HYPER[cfg.modele.type] || []).forEach(function (k) {
        var vals = (pal.hyper && pal.hyper[k]) || HYPER_DEF[k];
        var cur = cfg.modele[k];
        if (cur !== undefined && !vals.some(function (v) { return v === cur; })) vals = vals.concat([cur]);
        form.appendChild(champConfig(ctx, 'modele.' + k, k, { type: 'select', options: vals.map(function (v) { return [v, libHyper(k, v)]; }), lib: function (v) { return libHyper(k, v); } }));
      });
      if (cfg.preparation !== undefined || permis(ex, 'preparation')) {
        var preps = arr(pal.preparations).length ? pal.preparations : [[], ['standard'], ['minmax']];
        form.appendChild(champConfig(ctx, 'preparation', 'préparation', { type: 'select', options: preps.map(function (p) { return [p, p.length ? p.join(' puis ') : 'aucune']; }), lib: function (v) { return arr(v).length ? arr(v).join(' puis ') : 'aucune'; } }));
      }
      if (cfg.scoring !== undefined || permis(ex, 'scoring')) form.appendChild(champConfig(ctx, 'scoring', 'choisi sur', { type: 'select', options: [['f1', 'F1'], ['accuracy', 'exactitude'], ['rappel', 'rappel'], ['precision', 'précision']] }));
      if (cfg.seuil !== undefined || permis(ex, 'seuil')) form.appendChild(champConfig(ctx, 'seuil', 'seuil de probabilité', { type: 'nombre', min: 0, max: 1, vide: undefined }));
    }
    drawForm();
    /* Rendre : consulte le test caché une fois ; chaque nouveau rendu est compté. */
    if (permis(ex, 'rendu')) {
      var btnR = h('button', { type: 'button', class: 'mx-btn warn', onclick: function () {
        var n = (ctx.etat.rendus || 0) + 1;
        if (typeof confirm === 'function' && !confirm(n === 1 ? 'Rendre consulte le test caché. On ne le regarde qu\'une fois : tes réglages sont-ils définitifs ?' : 'Tu as déjà rendu une fois. Rendre à nouveau, c\'est choisir en regardant le test. Continuer ?')) return;
        ctx.etat.rendus = n;
        cfg.rendu = true;
        if (permis(ex, 'consultations_test')) cfg.consultations_test = n;
        changed(ctx); majRendu(); verifier(ctx);
      } }, 'Rendre (consulter le test caché)');
      var rInfo = h('span', { class: 'mx-note' });
      var majRendu = function () { rInfo.textContent = ctx.etat.rendus ? 'Test consulté ' + plural(ctx.etat.rendus, 'fois', 'fois') + '.' : 'Le test caché n\'a pas encore été consulté.'; };
      majRendu();
      ctx.els.actions.insertBefore(btnR, ctx.els.actions.lastChild);
      ctx.els.actions.insertBefore(rInfo, ctx.els.actions.lastChild);
    }
    var pR = section('Scores', 'mx-res');
    split.appendChild(pR);
    var mt = (arr(ex.objectifs).filter(function (o) { return o.metrique; })[0] || {}).metrique || 'f1';
    var mBox = h('div');
    pR.body.appendChild(mBox);
    mBox.appendChild(mesuresVue(ctx, null, mt));
    pR.body.appendChild(h('p', { class: 'mx-note' }, noteValidation(ex, cfg)));
    on(ctx, 'onVerdict', function (v) {
      clear(mBox); mBox.appendChild(mesuresVue(ctx, v.mesures, mt));
      effaceMarques(ctx);
      var d = v.diagnostic, ou = d && !v.ok ? d.ou || {} : {};
      if (ou.genre === 'hyperparametre') {
        var nom = ou.nom === 'modele' ? 'modele.type' : 'modele.' + ou.nom;
        if (!marque(ctx, '[data-chemin="' + nom + '"]')) marque(ctx, '[data-chemin="modele.type"]');
      }
      if (ou.genre === 'pipeline') marque(ctx, '[data-chemin="preparation"]');
      if (ou.genre === 'metrique') { marque(ctx, 'tr[data-metrique="' + (ou.nom || mt) + '"]'); marque(ctx, '[data-chemin="scoring"]'); }
    });
  };

  /* ---- protocole ---- */
  var PROTO = [
    { cle: 'decoupage', etape: 'decoupage', lib: 'Découpage', options: [['hasard', 'au hasard'], ['stratifie', 'stratifié'], ['temporel', 'temporel'], ['groupe', 'par groupe']] },
    { cle: 'k', etape: 'stratification', lib: 'Plis de validation', options: [[2, '2'], [3, '3'], [5, '5'], [10, '10']] },
    { cle: 'fit_preparation', etape: 'pretraitement', lib: 'La préparation apprend sur', options: [['tout', 'tout le jeu'], ['entrainement', 'l\'entraînement'], ['pli', 'chaque pli d\'entraînement']] },
    { cle: 'reglage_sur', etape: 'reglage', lib: 'Les réglages se choisissent sur', options: [['validation', 'la validation'], ['test', 'le test'], ['entrainement', 'l\'entraînement']] },
    { cle: 'evaluation_sur', etape: 'evaluation-finale', lib: 'Le score final se mesure sur', options: [['test', 'le test'], ['entrainement', 'l\'entraînement'], ['validation', 'la validation']] },
    { cle: 'consultations_test', etape: 'reglage', lib: 'Consultations du test', options: [[1, '1'], [2, '2'], [5, '5'], [20, '20']] },
    { cle: 'reequilibrage', etape: 'evaluation-finale', lib: 'Rééquilibrage appliqué à', options: [['aucun', 'rien'], ['entrainement', 'l\'entraînement'], ['test', 'le test'], ['tout', 'tout le jeu']] }
  ];
  var PROTO_DEF = { decoupage: 'stratifie', k: 5, graine: 0, fit_preparation: 'pli', reglage_sur: 'validation', evaluation_sur: 'test', consultations_test: 1, reequilibrage: 'aucun' };
  WORK.protocole = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work;
    cfg.protocole = cfg.protocole || {};
    var p = section('Le protocole d\'évaluation', 'mx-proto');
    work.appendChild(p);
    var flow = h('ol', { class: 'mx-flow' });
    p.body.appendChild(flow);
    PROTO.forEach(function (b) {
      var chemin = 'protocole.' + b.cle;
      if (cfg.protocole[b.cle] === undefined && !permis(ex, chemin) && (ex.protocole_affiche || []).indexOf(b.cle) < 0 && ['decoupage', 'fit_preparation', 'reglage_sur', 'evaluation_sur'].indexOf(b.cle) < 0) return;
      var val = cfg.protocole[b.cle] !== undefined ? cfg.protocole[b.cle] : PROTO_DEF[b.cle];
      var li = h('li', { class: 'mx-box', 'data-etape': b.etape, 'data-chemin': chemin });
      li.appendChild(h('span', { class: 'mx-box-h' }, b.lib));
      if (permis(ex, chemin)) {
        li.classList.add('ed');
        li.appendChild(select(b.options.map(function (o) { return [JSON.stringify(o[0]), o[1]]; }), JSON.stringify(val), { 'aria-label': b.lib }, function (v) { cfg.protocole[b.cle] = JSON.parse(v); changed(ctx); fleches(null); }));
      } else li.appendChild(h('span', { class: 'mx-ro' }, (b.options.filter(function (o) { return o[0] === val; })[0] || [val, String(val)])[1]));
      flow.appendChild(li);
    });
    var fl = h('div', { class: 'mx-fleches' });
    p.body.appendChild(fl);
    var plis = h('div', { class: 'mx-plis' });
    p.body.appendChild(plis);
    function fleches(v) {
      clear(fl); clear(plis);
      if (!v || !v.fleches) { fl.appendChild(h('p', { class: 'mx-note' }, 'Vérifie pour que le moteur exécute le protocole et trace ce que chaque étape apprend et juge.')); return; }
      var d = v.diagnostic, et = d && !v.ok && d.ou ? d.ou.etape : null;
      fl.appendChild(h('ul', { class: 'mx-arrows' }, v.fleches.map(function (f) {
        var bad = et && f.etape === et;
        var lib = (VAL_LIB.etape[f.etape] || f.etape);
        var txt = f.apprend_sur ? 'apprend sur : ' + (VAL_LIB.jeu[f.apprend_sur] || (f.apprend_sur === 'tout' ? 'tout le jeu, test compris' : f.apprend_sur === 'pli' ? 'chaque pli d\'entraînement' : f.apprend_sur)) : 'juge sur : ' + (VAL_LIB.jeu[f.juge_sur] || f.juge_sur);
        return h('li', { class: bad ? 'fault' : '' }, h('b', null, lib), h('span', { class: 'mx-arw', 'aria-hidden': 'true' }, '→'), txt);
      })));
      var m = v.mesures || {};
      if (m.bots_par_pli) {
        var mx = Math.max.apply(null, m.bots_par_pli) || 1;
        plis.appendChild(h('h4', { class: 'mx-h4' }, 'Bots par pli de validation'));
        plis.appendChild(h('div', { class: 'mx-pbars' }, m.bots_par_pli.map(function (b, i) {
          return h('div', { class: 'mx-pbar' + (b === 0 ? ' zero' : '') }, h('span', { style: 'height:' + Math.max(2, Math.round(60 * b / mx)) + 'px' }), h('b', null, String(b)), h('small', null, 'pli ' + (i + 1) + ' · ' + m.sessions_par_pli[i]));
        })));
      }
    }
    fleches(null);
    on(ctx, 'onVerdict', function (v) {
      fleches(v);
      effaceMarques(ctx);
      var d = v.diagnostic, ou = d && !v.ok ? d.ou || {} : {};
      if (ou.genre === 'protocole' && ou.etape) marque(ctx, '.mx-box[data-etape="' + ou.etape + '"]');
    });
  };

  /* ---- clustering ---- */
  WORK.clustering = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work, pal = ex.palette || {};
    cfg.clustering = cfg.clustering || {};
    var c = cfg.clustering;
    var split = h('div', { class: 'mx-split' });
    work.appendChild(split);
    var pF = section('Algorithme', 'mx-clu');
    split.appendChild(pF);
    var form = h('div', { class: 'mx-form' });
    pF.body.appendChild(form);
    var pV = section('Ce que voit l\'algorithme', 'mx-vue');
    split.appendChild(pV);
    var canvasBox = h('div', { class: 'mx-scatter' });
    pV.body.appendChild(canvasBox);
    var legend = h('div', { class: 'mx-legend' });
    pV.body.appendChild(legend);
    var etBox = h('div', { class: 'mx-etiq' });
    var labels = null, D = null;
    function drawForm() {
      clear(form);
      var a = champConfig(ctx, 'clustering.algo', 'algorithme', { type: 'select', options: [['kmeans', 'k-means'], ['dbscan', 'DBSCAN']] });
      form.appendChild(a);
      var s = a.querySelector('select'); if (s) s.addEventListener('change', function () { drawForm(); calcul(); });
      var algo = c.algo || 'kmeans';
      if (algo === 'kmeans') form.appendChild(champConfig(ctx, 'clustering.k', 'k (nombre de groupes)', { type: 'nombre', min: 1, max: 50, entier: true }));
      else {
        form.appendChild(champConfig(ctx, 'clustering.eps', 'eps (rayon du voisinage)', { type: 'nombre', min: 0.001 }));
        form.appendChild(champConfig(ctx, 'clustering.min_samples', 'min_samples', { type: 'nombre', min: 1, entier: true }));
      }
      form.appendChild(champConfig(ctx, 'clustering.mise_echelle', 'mise à l\'échelle', { type: 'select', options: [['standard', 'centrer-réduire'], ['minmax', 'min-max'], ['aucune', 'aucune']], lib: function (v) { return v === 'aucune' || v === false ? 'aucune' : v === 'minmax' ? 'min-max' : 'centrer-réduire'; } }));
      if (permis(ex, 'clustering.colonnes') || arr(c.colonnes).length) {
        var dispo = arr(pal.colonnes || c.colonnes || core.MESURES);
        form.appendChild(lecture('colonnes', arr(c.colonnes || core.MESURES).join(', ')));
        if (permis(ex, 'clustering.colonnes')) {
          var ul = h('ul', { class: 'mx-checks' });
          dispo.forEach(function (col) {
            var id = nid('k'), cb = h('input', { type: 'checkbox', id: id, checked: arr(c.colonnes || core.MESURES).indexOf(col) >= 0 });
            cb.addEventListener('change', function () { var l = arr(c.colonnes || core.MESURES).filter(function (x) { return x !== col; }); if (cb.checked) l = dispo.filter(function (x) { return x === col || l.indexOf(x) >= 0; }); c.colonnes = l; changed(ctx); calcul(); });
            ul.appendChild(h('li', { class: 'mx-check' }, cb, h('label', { for: id }, h('code', null, col))));
          });
          form.appendChild(ul);
        }
      }
      Array.prototype.forEach.call(form.querySelectorAll('input, select'), function (el) { el.addEventListener('change', function () { calcul(); }); });
    }
    function calcul() {
      /* Groupes calculés par le moteur, sur les données préparées comme l'exercice les prépare. */
      try {
        D = ML.exercise.internes.donneesClustering(ex, cfg, {});
        labels = D.c.algo === 'dbscan' ? ML.clustering.dbscan(D.X, D.c).labels : ML.clustering.kmeans(D.X, { k: D.c.k, init: D.c.init, graine: D.c.graine || 0 }).labels;
      } catch (e) { labels = null; clear(canvasBox); canvasBox.appendChild(h('p', { class: 'mx-err' }, e.message)); return; }
      dessine();
      drawEtiquetage();
    }
    var surligne = null;
    function dessine() {
      clear(canvasBox); clear(legend);
      var W = 560, H = 380, dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
      var cv = h('canvas', { width: String(W * dpr), height: String(H * dpr), class: 'mx-cv', role: 'img', 'aria-label': 'Nuage des sessions selon les deux premières colonnes, coloré par groupe' });
      canvasBox.appendChild(cv);
      var g = cv.getContext('2d');
      if (!g) return;
      g.scale(dpr, dpr);
      var X = D.X, xs = X.map(function (r) { return r[0]; }), ys = X.map(function (r) { return r[1] !== undefined ? r[1] : 0; });
      var q = function (v, p) { return ML.util.quantile(v, p); };
      var x0 = q(xs, 0.005), x1 = q(xs, 0.995), y0 = q(ys, 0.005), y1 = q(ys, 0.995);
      if (x1 <= x0) x1 = x0 + 1; if (y1 <= y0) y1 = y0 + 1;
      var pad = 28, sx = function (v) { return pad + (v - x0) / (x1 - x0) * (W - 2 * pad); }, sy = function (v) { return H - pad - (v - y0) / (y1 - y0) * (H - 2 * pad); };
      var st = getComputedStyle(ROOT), ink = st.getPropertyValue('--ink-2') || '#666', line = st.getPropertyValue('--line') || '#ccc';
      g.strokeStyle = line; g.lineWidth = 1; g.strokeRect(pad, pad, W - 2 * pad, H - 2 * pad);
      g.fillStyle = ink; g.font = '11px ui-monospace, monospace';
      var noms = arr(D.c.colonnes);
      g.fillText((noms[0] || 'x') + (D.norm && D.norm !== 'aucune' ? ' (préparé)' : ' (brut)'), pad, H - 8);
      g.save(); g.translate(11, H - pad); g.rotate(-Math.PI / 2); g.fillText(noms[1] || 'y', 0, 0); g.restore();
      var tailles = {};
      labels.forEach(function (l) { tailles[l] = (tailles[l] || 0) + 1; });
      for (var i = 0; i < X.length; i++) {
        var l = labels[i], px = sx(xs[i]), py = sy(ys[i]);
        if (px < pad - 2 || px > W - pad + 2 || py < pad - 2 || py > H - pad + 2) continue;
        g.globalAlpha = surligne === null || surligne === l ? 0.75 : 0.12;
        g.fillStyle = l < 0 ? '#9aa4b2' : PAL[l % PAL.length];
        g.fillRect(px - 1.5, py - 1.5, 3, 3);
      }
      g.globalAlpha = 1;
      var ids = Object.keys(tailles).map(Number).sort(function (a, b) { return a - b; });
      ids.forEach(function (id) {
        legend.appendChild(h('button', { type: 'button', class: 'mx-lgi' + (surligne === id ? ' on' : ''), 'data-cluster': String(id), 'aria-pressed': surligne === id ? 'true' : 'false', onclick: function () { surligne = surligne === id ? null : id; dessine(); } },
          h('i', { style: 'background:' + (id < 0 ? '#9aa4b2' : PAL[id % PAL.length]) }), id < 0 ? 'bruit' : 'groupe ' + id, h('small', null, String(tailles[id]))));
      });
      legend.appendChild(h('p', { class: 'mx-note' }, 'Deux premières colonnes seulement (quantiles 0,5 % à 99,5 %) ; l\'algorithme, lui, mesure ses distances sur toutes les colonnes retenues.'));
      if (ctx.faute) Array.prototype.forEach.call(legend.querySelectorAll('[data-cluster="' + ctx.faute + '"]'), function (e) { e.classList.add('fault'); });
    }
    /* Étiquetage : choisir un groupe, examiner des sessions (leur étiquette est alors révélée,
     * comme quand un modérateur les regarde), étiqueter. */
    function drawEtiquetage() {
      clear(etBox);
      if (!permis(ex, 'etiquetage') && !permis(ex, 'etiquetage.cluster') && !cfg.etiquetage) return;
      var et = cfg.etiquetage = cfg.etiquetage || {};
      var tailles = {};
      labels.forEach(function (l) { if (l >= 0) tailles[l] = (tailles[l] || 0) + 1; });
      var ids = Object.keys(tailles).map(Number);
      var ok = permis(ex, 'etiquetage') || permis(ex, 'etiquetage.cluster');
      var s = select([['', '— aucun —']].concat(ids.map(function (i) { return [String(i), 'groupe ' + i + ' (' + tailles[i] + ')']; })), et.cluster === undefined || et.cluster === null ? '' : String(et.cluster), { 'aria-label': 'Groupe à étiqueter bot', disabled: !ok }, function (v) { et.cluster = v === '' ? null : +v; et.examinees = 0; changed(ctx); drawEtiquetage(); });
      etBox.appendChild(h('div', { class: 'mx-row', 'data-chemin': 'etiquetage.cluster' }, h('span', { class: 'mx-k' }, 'Étiqueter bot'), s));
      if (et.cluster !== undefined && et.cluster !== null) {
        var membres = [];
        labels.forEach(function (l, i) { if (l === et.cluster) membres.push(D.rangs[i]); });
        var n = et.examinees || 0, yy = ML.donnees.colonne(D.t, 'est_bot');
        var btn = h('button', { type: 'button', class: 'mx-btn small', disabled: !(ok || permis(ex, 'etiquetage.examinees')) || n >= membres.length, onclick: function () { et.examinees = Math.min(membres.length, n + 5); changed(ctx); drawEtiquetage(); } }, 'Examiner 5 sessions de plus');
        etBox.appendChild(h('div', { class: 'mx-row', 'data-chemin': 'etiquetage.examinees' }, btn, h('span', { class: 'mx-note' }, plural(n, 'session examinée', 'sessions examinées') + ' sur ' + membres.length)));
        if (n) {
          var cols = arr(D.c.colonnes);
          etBox.appendChild(h('div', { class: 'mx-scroll' }, h('table', { class: 'mx-tbl mini' },
            h('thead', null, h('tr', null, h('th', null, 'modération'), cols.map(function (k) { return h('th', null, k); }))),
            h('tbody', null, membres.slice(0, n).map(function (r) { return h('tr', null, h('td', { class: yy[r] ? 'bot' : 'hum' }, yy[r] ? 'bot' : 'humain'), cols.map(function (k) { return h('td', null, nombre(ML.donnees.colonne(D.t, k)[r])); })); })))));
        }
      }
      if (permis(ex, 'mesure_sur') || cfg.mesure_sur !== undefined) {
        etBox.appendChild(champConfig(ctx, 'mesure_sur', 'la détection se mesure sur', { type: 'select', options: [['etiquetees', 'les sessions étiquetées'], ['non-examinees', 'les sessions du groupe non étiquetées']] }));
      }
    }
    pF.body.appendChild(etBox);
    drawForm();
    calcul();
    on(ctx, 'onVerdict', function (v) {
      effaceMarques(ctx);
      var d = v.diagnostic, ou = d && !v.ok ? d.ou || {} : {};
      ctx.faute = null;
      if (ou.genre === 'hyperparametre') {
        var k = ou.nom === 'modele' ? 'clustering.algo' : 'clustering.' + ou.nom;
        if (!marque(ctx, '[data-chemin="' + k + '"]')) marque(ctx, '[data-chemin="clustering.algo"]');
      }
      if (ou.genre === 'pipeline') marque(ctx, '[data-chemin="clustering.mise_echelle"]');
      if (ou.genre === 'cluster' && ou.id !== null && ou.id !== undefined) { ctx.faute = String(ou.id); marque(ctx, '[data-chemin="etiquetage.cluster"]'); }
      if (ou.genre === 'protocole') marque(ctx, '[data-chemin="mesure_sur"]');
      dessine();
    });
  };

  /* ---- surveillance ---- */
  var SIGNAUX_SPECIAUX = [['part-bot', 'part de sessions classées bot'], ['rappel-retarde', 'rappel (étiquettes en retard)']];
  WORK.surveillance = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work, pal = ex.palette || {};
    cfg.regles_alerte = arr(cfg.regles_alerte);
    var pR = section('Règles d\'alerte', 'mx-alertes');
    /* Panneau affiché seulement s'il y a des règles ou si l'exercice permet d'en écrire. */
    if (cfg.regles_alerte.length || arr(ex.modifiable).some(function (m) { return String(m).indexOf('regles_alerte') === 0; })) work.appendChild(pR);
    var tbl = h('div', { class: 'mx-rules' });
    pR.body.appendChild(tbl);
    var signaux = SIGNAUX_SPECIAUX.concat(arr(pal.colonnes || core.MESURES.concat(['regularite'])).map(function (c) { return [c, c]; }));
    var okListe = permis(ex, 'regles_alerte');
    function drawRules() {
      clear(tbl);
      cfg.regles_alerte.forEach(function (r, i) {
        var row = h('div', { class: 'mx-rule', 'data-regle': String(i) }, h('span', { class: 'mx-rn' }, String(i + 1)));
        var setR = function (k, v) { r[k] = v; changed(ctx); };
        var fs = function (k) { return okListe || permis(ex, 'regles_alerte.' + i + '.' + k); };
        var sSig = select((r.signal === undefined ? [['', '— choisir un signal —']] : []).concat(signaux), r.signal === undefined ? '' : r.signal, { 'aria-label': 'Signal de la règle ' + (i + 1), disabled: !fs('signal') }, function (v) { setR('signal', v === '' ? undefined : v); drawRules(); });
        row.appendChild(ctrl('signal', sSig));
        row.lastChild.setAttribute('data-champ-regle', 'colonne');
        if (r.signal !== undefined && ['part-bot', 'rappel-retarde'].indexOf(r.signal) < 0) {
          row.appendChild(ctrl('statistique', select([['psi', 'PSI'], ['ks', 'KS (statistique D)'], ['variation', 'variation de la médiane']], r.statistique || 'psi', { disabled: !fs('statistique') }, function (v) { setR('statistique', v); })));
          row.lastChild.setAttribute('data-champ-regle', 'statistique');
        } else if (r.signal !== undefined) row.appendChild(h('span', { class: 'mx-ctrl ro' }, h('small', null, 'mesure'), h('span', { class: 'mx-ro' }, r.signal === 'part-bot' ? 'écart relatif à la référence' : 'baisse du rappel')));
        var num = h('input', { type: 'text', inputmode: 'decimal', class: 'mx-in', size: '6', value: r.seuil === undefined ? '' : String(r.seuil).replace('.', ','), disabled: !fs('seuil'), 'aria-label': 'Seuil de la règle ' + (i + 1) });
        num.addEventListener('change', function () { if (trim(num.value) === '') { setR('seuil', undefined); return; } var x = lireSaisie(num.value); if (x === null) return; setR('seuil', x); });
        row.appendChild(ctrl('sonne au-dessus de', num));
        row.lastChild.setAttribute('data-champ-regle', 'seuil');
        row.appendChild(ctrl('fenêtre (jours)', select([[1, '1'], [2, '2'], [3, '3'], [7, '7']].map(function (o) { return [String(o[0]), o[1]]; }), String(r.fenetre || 1), { disabled: !fs('fenetre') }, function (v) { setR('fenetre', +v); })));
        row.lastChild.setAttribute('data-champ-regle', 'fenetre');
        if (okListe) row.appendChild(h('button', { type: 'button', class: 'mx-mini del', 'aria-label': 'Supprimer la règle ' + (i + 1), onclick: function () { cfg.regles_alerte.splice(i, 1); changed(ctx); drawRules(); } }, '✕'));
        tbl.appendChild(row);
      });
      if (okListe) tbl.appendChild(h('button', { type: 'button', class: 'mx-mini add', 'data-regle': String(cfg.regles_alerte.length), onclick: function () { cfg.regles_alerte.push({}); changed(ctx); drawRules(); } }, '+ ajouter une règle'));
    }
    drawRules();
    /* Réentraînement, promotion, conservation. */
    var pD = null;
    if (permis(ex, 'reentrainement') || permis(ex, 'reentrainement.fenetre') || cfg.reentrainement || permis(ex, 'promotion') || cfg.promotion || permis(ex, 'conserve_precedent') || cfg.conserve_precedent !== undefined) {
      pD = section('Réentraînement et promotion', 'mx-retrain');
      work.appendChild(pD);
      var fen = pal.fenetres || [];
      if (fen.length && (permis(ex, 'reentrainement') || permis(ex, 'reentrainement.fenetre') || cfg.reentrainement)) {
        var cur = JSON.stringify((cfg.reentrainement || {}).fenetre || null);
        var opts = [[JSON.stringify(null), 'pas de réentraînement']].concat(fen.map(function (f) { return [JSON.stringify(f.fenetre), f.libelle]; }));
        var ok = permis(ex, 'reentrainement') || permis(ex, 'reentrainement.fenetre');
        pD.body.appendChild(h('div', { class: 'mx-row', 'data-chemin': 'reentrainement' }, h('span', { class: 'mx-k' }, 'Réentraîner sur'),
          select(opts, cur, { disabled: !ok, 'aria-label': 'Fenêtre de réentraînement' }, function (v) { var f = JSON.parse(v); cfg.reentrainement = f ? { fenetre: f } : {}; changed(ctx); })));
      }
      if (permis(ex, 'promotion') || cfg.promotion) {
        cfg.promotion = cfg.promotion || {};
        var row = h('div', { class: 'mx-form', 'data-chemin': 'promotion' });
        row.appendChild(champConfig(ctx, 'promotion.decision', 'décision', { type: 'select', options: [['garder', 'garder le modèle en place'], ['promouvoir', 'promouvoir le nouveau modèle']] }));
        row.appendChild(champConfig(ctx, 'promotion.comparaison', 'comparé à l\'ancien avant', { type: 'select', options: [[false, 'non'], [true, 'oui']], lib: function (v) { return v ? 'oui' : 'non'; } }));
        row.appendChild(champConfig(ctx, 'promotion.sur', 'comparaison sur', { type: 'select', options: [['entrainement', 'les données d\'entraînement'], ['neuves', 'des jours que ni l\'un ni l\'autre n\'a vus']] }));
        if (permis(ex, 'promotion.derogation')) row.appendChild(champConfig(ctx, 'promotion.derogation', 'dérogation signée', { type: 'case' }));
        pD.body.appendChild(row);
      }
      if (permis(ex, 'conserve_precedent') || cfg.conserve_precedent !== undefined) pD.body.appendChild(champConfig(ctx, 'conserve_precedent', 'conserver l\'artefact précédent', { type: 'select', options: [[false, 'non'], [true, 'oui']], lib: function (v) { return v ? 'oui' : 'non'; } }));
    }
    var pC = section('Chronique jour par jour', 'mx-chrono');
    work.appendChild(pC);
    var chBox = h('div');
    pC.body.appendChild(chBox);
    chBox.appendChild(h('p', { class: 'mx-note' }, 'Vérifie pour rejouer les jours avec tes règles.'));
    var d0 = ex.donnees || {};
    var temoins = (arr(ex.objectifs).filter(function (o) { return o.type === 'silence-en'; })[0] || {}).jours;
    function chronique(v) {
      clear(chBox);
      var m = v.mesures || {}, jours = arr(m.jours);
      if (!jours.length) return;
      var regles = cfg.regles_alerte;
      var dans = function (j, js) { return js && js.length === 2 ? j >= js[0] && j <= js[1] : arr(js).indexOf(j) >= 0; };
      chBox.appendChild(h('p', { class: 'mx-note' }, 'Référence : jours ' + arr(d0.reference || [2, 5]).join(' à ') + ' de novembre. Part classée bot de référence : ' + pctTxt(m.reference.part_bot) + '. Rappel de référence : ' + pctTxt(m.reference.rappel) + '.'));
      var tblC = h('table', { class: 'mx-tbl chrono' },
        h('thead', null, h('tr', null, h('th', null, 'jour'), h('th', null, 'sessions'), h('th', null, 'classées bot'), regles.map(function (r, i) { return h('th', null, 'règle ' + (i + 1)); }), h('th', null, 'alerte'))),
        h('tbody', null, jours.map(function (j) {
          var tem = dans(j.jour, temoins);
          return h('tr', { class: (j.alerte ? 'al ' : '') + (tem ? 'tem' : '') },
            h('th', null, j.jour + ' nov.' + (tem ? ' · témoin' : '')), h('td', null, String(j.sessions)), h('td', null, pctTxt(j.part_bot)),
            arr(j.signaux).map(function (s, i) { var son = !!(j.sonnent && j.sonnent[i]); return h('td', { class: son ? 'son' : '' }, s === null || s === undefined ? '—' : nombre(s, 3)); }),
            h('td', null, j.alerte ? h('span', { class: 'mx-chip bad' }, 'alerte') : '—'));
        })));
      chBox.appendChild(h('div', { class: 'mx-scroll' }, tblC));
    }
    on(ctx, 'onVerdict', function (v) {
      chronique(v);
      effaceMarques(ctx);
      var d = v.diagnostic, ou = d && !v.ok ? d.ou || {} : {};
      if (ou.genre === 'regle-alerte') {
        var sel = '[data-regle="' + ou.rang + '"]';
        if (ou.champ) { if (!marque(ctx, sel + ' [data-champ-regle="' + ou.champ + '"]')) marque(ctx, sel); }
        else marque(ctx, sel);
        if (ou.rang >= cfg.regles_alerte.length) marque(ctx, '.mx-mini.add');
      }
      if (ou.genre === 'protocole') marque(ctx, ou.etape === 'decoupage' ? '[data-chemin="reentrainement"]' : '[data-chemin="promotion"], [data-chemin^="promotion."]');
      if (ou.genre === 'artefact') marque(ctx, '[data-chemin="conserve_precedent"]');
    });
  };

  /* ---- deploiement ---- */
  var MANIF = [['python', 'Python'], ['scikit-learn', 'scikit-learn'], ['numpy', 'NumPy'], ['image', 'image de base'], ['graine', 'graine (random_state)'], ['schema', 'schéma d\'entrée']];
  WORK.deploiement = function (ctx) {
    var ex = ctx.ex, cfg = ctx.etat.config, work = ctx.els.work, pal = ex.palette || {};
    cfg.entrainement = cfg.entrainement || {}; cfg.service = cfg.service || {};
    var p = section('Les deux manifestes', 'mx-manif');
    work.appendChild(p);
    var tbl = h('table', { class: 'mx-tbl manif' });
    p.body.appendChild(h('div', { class: 'mx-scroll' }, tbl));
    /* Valeurs proposées : celles de la palette, sinon celles de la table relevée par le labo. */
    var compat = ex.table || (ML.exercise && ML.exercise.compatibilite) || [];
    function valeurs(cote, k) {
      if (pal[cote] && pal[cote][k]) return pal[cote][k];
      if (pal[k]) return pal[k];
      var s = {};
      compat.forEach(function (row) { if (cote === 'entrainement' && k === 'scikit-learn') s[row.entrainement] = 1; else if (cote === 'service' && row.service[k]) s[row.service[k]] = 1; });
      if (k === 'schema') return [false, true];
      if (k === 'graine') return [null, 0, 42];
      return Object.keys(s);
    }
    var divergent = false;
    function draw() {
      clear(tbl);
      tbl.appendChild(h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'entraînement'), h('th', null, 'service'))));
      var tb = h('tbody');
      MANIF.forEach(function (m) {
        var k = m[0];
        if (cfg.entrainement[k] === undefined && cfg.service[k] === undefined && !permis(ex, 'entrainement.' + k) && !permis(ex, 'service.' + k)) return;
        var cell = function (cote) {
          var chemin = cote + '.' + k, v = cfg[cote][k];
          if (v === undefined && !permis(ex, chemin)) return h('td', { class: 'na' }, '—');
          var lib = function (x) { return x === null || x === undefined ? 'non fixée' : x === true ? 'oui' : x === false ? 'non' : String(x); };
          var c = champConfig(ctx, chemin, m[1] + ' (' + cote + ')', { type: 'select', options: valeurs(cote, k).map(function (x) { return [x, lib(x)]; }), lib: lib });
          c.classList.add('incell');
          return h('td', null, c);
        };
        var diff = divergent && ['python', 'scikit-learn', 'numpy'].indexOf(k) >= 0 && cfg.entrainement[k] !== undefined && cfg.service[k] !== undefined && cfg.entrainement[k] !== cfg.service[k];
        tb.appendChild(h('tr', { class: diff ? 'chg' : '', 'data-ligne': ['python', 'scikit-learn', 'numpy'].indexOf(k) >= 0 ? 'versions' : k }, h('th', null, m[1]), cell('entrainement'), cell('service')));
      });
      var ligne = function (k, lib, opts, libv) {
        if (cfg[k] === undefined && !permis(ex, k)) return;
        tb.appendChild(h('tr', { 'data-ligne': k === 'artefact' ? 'pipeline' : k === 'artefact_precedent' ? 'version' : k }, h('th', null, lib), h('td', { colspan: '2' }, champConfig(ctx, k, lib, { type: 'select', options: opts, lib: libv }))));
      };
      ligne('artefact', 'contenu de l\'artefact', [['modele', 'le modèle seul'], ['pipeline', 'le pipeline entier (préparation + modèle)']], function (v) { return v === 'pipeline' ? 'le pipeline entier' : 'le modèle seul'; });
      ligne('artefact_precedent', 'artefact précédent conservé', [[false, 'non'], [true, 'oui']], function (v) { return v ? 'oui' : 'non'; });
      if (cfg.encodeur !== undefined || permis(ex, 'encodeur.inconnues')) {
        cfg.encodeur = cfg.encodeur || {};
        tb.appendChild(h('tr', { 'data-ligne': 'encodeur' }, h('th', null, 'catégorie inconnue'), h('td', { colspan: '2' }, champConfig(ctx, 'encodeur.inconnues', 'catégorie inconnue', { type: 'select', options: [['erreur', 'lever une erreur (handle_unknown="error")'], ['ignorer', 'l\'ignorer (handle_unknown="ignore")']] }))));
      }
      tbl.appendChild(tb);
    }
    draw();
    var pJ = section('Journal du service', 'mx-journal');
    work.appendChild(pJ);
    var term = h('pre', { class: 'mx-term' }, '# Vérifie pour construire, charger et interroger le service.');
    pJ.body.appendChild(term);
    pJ.body.appendChild(h('p', { class: 'mx-note' }, 'Les lignes du journal sont recopiées du labo réel (conteneurs Docker aux versions indiquées) : le moteur ne les invente pas.'));
    on(ctx, 'onVerdict', function (v) {
      divergent = true;
      draw();
      term.textContent = arr(v.journal).length ? arr(v.journal).join('\n') : '# (aucune ligne)';
      if (v.mesures) term.textContent += '\n# requêtes de contrôle : ' + v.mesures.n + ', prédictions différentes : ' + v.mesures.differences + ', erreurs : ' + v.mesures.erreurs;
      effaceMarques(ctx);
      var d = v.diagnostic, ou = d && !v.ok ? d.ou || {} : {};
      if (ou.genre === 'artefact' && ou.champ) marque(ctx, 'tr[data-ligne="' + ou.champ + '"]');
      if (ou.genre === 'pipeline') marque(ctx, 'tr[data-ligne="encodeur"]');
    });
  };

  return api;
});
