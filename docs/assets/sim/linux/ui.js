/* sysbank — interface du simulateur Linux (laboratoire).
 *
 * Deux parties dans ce fichier :
 *   1. le NOYAU (sans DOM) : lit un exercice de content/linux/labo/NN-<id>.yml, traduit ce que
 *      l'apprenant a fait en « réponse » au format du moteur (theme/sim/linux/MODULES.md) et
 *      la fait évaluer par LinuxSim.exercise.evaluate. Le moteur (engine.js, API dans
 *      ENGINE.md) est la seule source de vérité : l'interface ne juge rien elle-même. Le noyau
 *      est exporté sous Node ({ core, LinuxSim }) pour tools/check_labo.mjs ;
 *   2. l'INTERFACE (DOM) : carte des modules, page d'exercice, dessins (arbre de fichiers,
 *      grille de bits, arbre des processus et descripteurs, frise, tubes et redirections,
 *      graphe systemd, pile des drop-ins, séquence de démarrage, jauges mémoire et cgroups,
 *      terminal simulé), verdict localisé et trois indices révélés un par un. Jamais de
 *      solution : elle n'est pas dans la page.
 *
 * Cohabitation avec le simulateur réseau dans la page unique (theme/sim/MODULES.md §12.3) :
 * aucune déclaration globale hors SysbankLaboLinux, seulement #labo-linux-data et
 * #labo-linux-root, identifiants et classes en lx-, routes #/linux/…, stockage
 * sysbank:labo-linux:v1.
 */
(function (root, factory) {
  'use strict';
  var engine = root && root.LinuxSim;
  if (!engine && typeof require === 'function') engine = require('./engine.js');
  var partage = root && root.SysbankCore;
  if (!partage && typeof require === 'function') partage = require('../core.js');
  var api = factory(engine, root, partage);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SysbankLaboLinux = api;
  if (typeof document !== 'undefined' && api.boot) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', api.boot);
    else api.boot();
  }
})(typeof self !== 'undefined' ? self : this, function (LS, root, Partage) {
  'use strict';
  Partage = Partage || {};

  /* =========================================================================
   * 1. NOYAU (sans DOM)
   * ========================================================================= */

  var core = {};
  var api = { core: core, LinuxSim: LS };

  core.canon = Partage.canon;
  core.empreinte = Partage.empreinte;
  core.feuilles = Partage.feuilles;
  core.empreintes = Partage.empreintes;
  core.publier = Partage.publier;
  core.CLES_SECRETES = Partage.CLES_SECRETES;

  core.TYPES = ['calcul', 'ordre', 'arbre-fs', 'processus', 'redirections', 'unites-systemd', 'ressources', 'demarrage', 'panne'];
  core.TYPE_LIB = { calcul: 'calcul', ordre: 'ordre', 'arbre-fs': 'fichiers', processus: 'processus', redirections: 'redirections',
    'unites-systemd': 'systemd', ressources: 'ressources', demarrage: 'démarrage', panne: 'panne' };

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function arr(x) { return x === undefined || x === null ? [] : (Array.isArray(x) ? x : [x]); }
  function trim(s) { return String(s === undefined || s === null ? '' : s).trim(); }
  core.clone = clone;

  /* Saisie par défaut d'une question quand le champ ne la donne pas (ENGINE.md §10.1, §18.3, §19.4). */
  core.SAISIE = {
    'mode-octal': 'octal', 'umask-resultat': 'octal', 'mode-symbolique': 'texte', acces: 'ouinon', errno: 'errno',
    'proc-etat': 'choix', 'proc-issue': 'choix', 'proc-survit': 'ouinon', 'proc-fd': 'texte',
    'unite-etat': 'choix', 'unite-resultat': 'choix', 'unite-job': 'choix', 'cible-atteinte': 'choix',
    'directive-effective': 'texte', 'sysctl-valeur': 'texte',
    'ns-isole': 'choix', 'ns-signal': 'choix', 'use-cellule': 'choix', propagation: 'choix', 'userns-acces': 'errno',
    'res-portee': 'choix', 'res-allocation': 'choix', 'res-survit': 'ouinon', 'res-bridage': 'ouinon',
    'cpu-quota': 'texte', 'res-valeur': 'texte', lecture: 'texte', libre: 'texte'
  };
  /* Choix proposés pour une saisie « choix » quand le champ n'a pas de « choix ». Les valeurs
   * sont celles que le moteur compare (ENGINE.md) ; aucune n'est désignée comme juste. */
  core.CHOIX = {
    'proc-etat': [['R', 'R (exécutable)'], ['S', 'S (sommeil)'], ['D', 'D (ininterruptible)'], ['T', 'T (arrêté)'], ['Z', 'Z (zombie)'], ['disparu', 'disparu']],
    'proc-issue': [['termine', 'terminé'], ['ignore', 'ignoré'], ['gestionnaire', 'gestionnaire'], ['arrete', 'arrêté'], ['continue', 'reprend'], ['en-attente', 'en attente'], ['sans-effet', 'sans effet'], ['non-recu', 'non reçu']],
    'unite-etat': ['active', 'inactive', 'failed', 'activating', 'deactivating'],
    'unite-resultat': ['success', 'exit-code', 'signal', 'core-dump', 'timeout', 'start-limit-hit', 'oom-kill', 'resources'],
    'unite-job': ['done', 'failed', 'dependency', 'timeout', 'canceled', 'skipped', 'aucun'],
    'cible-atteinte': ['multi-user.target', 'graphical.target', 'rescue.target', 'emergency.target', 'aucune'],
    'ns-isole': [['isole', 'isolé'], ['partage', 'partagé']],
    'ns-signal': [['delivre', 'délivré'], ['ignore', 'ignoré']],
    'use-cellule': ['utilisation', 'saturation', 'erreurs'],
    propagation: ['visible', 'invisible'],
    'res-portee': [['locale', 'locale (cgroup)'], ['globale', 'globale (système)'], ['aucune', 'aucune']],
    'res-allocation': [['reussit', 'réussit'], ['echoue', 'échoue']]
  };
  core.ERRNOS = ['ok'].concat(Object.keys((LS && LS.errno) || {}));

  core.saisieDe = function (c) { return c.saisie || core.SAISIE[c.question] || 'texte'; };
  core.choixDe = function (c) {
    var l = c.choix ? arr(c.choix) : core.CHOIX[c.question];
    if (!l) return null;
    return l.map(function (x) {
      if (Array.isArray(x)) return { valeur: String(x[0]), libelle: String(x[1]) };
      if (isObj(x)) return { valeur: String(x.valeur !== undefined ? x.valeur : x.id), libelle: String(x.libelle || x.valeur || x.id) };
      return { valeur: String(x), libelle: String(x) };
    });
  };

  /* Champs de prédiction d'un exercice (tout type), dans l'ordre. */
  core.champs = function (ex) { return arr(ex.champs).filter(isObj); };

  /* Système de fichiers de départ d'un exercice (arbre-fs, redirections, panne). */
  core.systemeDe = function (ex) { return ex.systeme || (ex.machine && ex.machine.systeme) || {}; };
  /* Définition « ressources » d'un exercice ou d'une panne. */
  core.ressourcesDe = function (ex) { return ex.type === 'panne' ? ((ex.machine && ex.machine.ressources) || {}) : ex; };

  /* Règles de « modifiable » (liste ou objet). */
  core.reglesFs = function (ex) { return arr(isObj(ex.modifiable) ? [ex.modifiable] : ex.modifiable).filter(function (r) { return isObj(r) && r.cible !== undefined; }); };
  core.commandesPermises = function (ex) {
    var out = null;
    arr(isObj(ex.modifiable) ? [ex.modifiable] : ex.modifiable).forEach(function (r) { if (isObj(r) && r.commandes) out = (out || []).concat(arr(r.commandes).map(String)); });
    return out;
  };

  /* ---- Champs modifiables (arbre-fs, ressources, panne) ---- */
  var LISTES = ['groupes', 'groupes_session', 'options', 'acl', 'attributs', 'subtree_control', 'fds'];
  var BOOLEENS = ['arrete', 'supprime', 'memory.oom.group'];
  core.genreChamp = function (champ) {
    if (champ === 'mode' || champ === 'umask') return champ;
    if (champ === 'contenu') return 'texte-long';
    if (champ === 'userns') return 'userns';
    if (champ === 'capabilities') return 'caps';
    if (LISTES.indexOf(champ) >= 0) return 'liste';
    if (BOOLEENS.indexOf(champ) >= 0) return 'bool';
    return 'texte';
  };
  function normCg(c) { return String(c || '').replace(/^\/+|\/+$/g, '').replace(/^sys\/fs\/cgroup\/?/, ''); }
  /* Valeur de départ d'un champ, lue dans l'exercice (pour pré-remplir l'éditeur). */
  core.valeurDepart = function (ex, cible, champ) {
    var sys = core.systemeDe(ex), res = core.ressourcesDe(ex);
    var m = /^(acteur|utilisateur|montage|processus|cgroup|tmpfs):(.*)$/.exec(cible);
    var o = null;
    if (!m && cible === 'sysctl') return (res.sysctl || {})[champ];
    if (!m && cible === 'machine') return (res.machine || {})[champ];
    if (!m) o = arr(sys.arbre).filter(function (e) { return e && e.chemin === cible; })[0];
    else if (m[1] === 'acteur') o = arr(ex.acteurs || (ex.machine && ex.machine.acteurs)).filter(function (a) { return a.id === m[2]; })[0] || (isObj(ex.acteur) && ex.acteur.id === m[2] ? ex.acteur : null);
    else if (m[1] === 'utilisateur') o = arr(sys.utilisateurs).filter(function (u) { return u.nom === m[2]; })[0];
    else if (m[1] === 'montage') o = arr(sys.montages).filter(function (x) { return x.point === m[2]; })[0];
    else if (m[1] === 'processus') o = arr(res.processus).concat(arr(sys.processus)).filter(function (p) { return String(p.pid) === m[2]; })[0];
    else if (m[1] === 'cgroup') o = arr(res.cgroups).filter(function (c) { return normCg(c.chemin) === normCg(m[2]); })[0];
    else if (m[1] === 'tmpfs') o = arr(res.tmpfs).filter(function (t) { return t.point === m[2]; })[0];
    if (!o) return undefined;
    if (champ === 'fds') return arr(o.fds).map(function (f) { return f.fd; });
    return o[champ];
  };
  /* Valeur saisie → valeur envoyée au moteur. */
  core.lireSaisie = function (champ, brut) {
    var g = core.genreChamp(champ);
    if (g === 'bool') return !!brut;
    if (g === 'userns') return { uid_map: lignes(brut && brut.uid_map), gid_map: lignes(brut && brut.gid_map) };
    if (g === 'liste' || g === 'caps') {
      if (Array.isArray(brut)) return brut;
      var t = trim(brut);
      if (g === 'caps' && /^(all|tout)$/i.test(t)) return 'all';
      var l = t ? t.split(champ === 'acl' ? /[\n,]+/ : /[\s,]+/).map(trim).filter(Boolean) : [];
      return champ === 'fds' ? l.map(Number) : l;
    }
    if (g === 'texte-long') return String(brut === undefined ? '' : brut);
    var s = trim(brut);
    if (/^-?\d+$/.test(s) && !/^0\d/.test(s) && g !== 'mode' && g !== 'umask') return Number(s);
    return s;
  };
  function lignes(t) { return Array.isArray(t) ? t : String(t || '').split('\n').map(trim).filter(Boolean); }
  core.affichable = function (champ, v) {
    var g = core.genreChamp(champ);
    if (v === undefined || v === null) return g === 'bool' ? false : g === 'userns' ? { uid_map: '', gid_map: '' } : '';
    if (g === 'userns') return { uid_map: arr(v.uid_map).join('\n'), gid_map: arr(v.gid_map).join('\n') };
    if (g === 'liste' || g === 'caps') return Array.isArray(v) ? v.join(champ === 'acl' ? '\n' : ', ') : String(v);
    if (g === 'bool') return !!v;
    return String(v);
  };

  /* ---- Fichiers d'une machine systemd (unites-systemd, demarrage) ---- */
  function machineSd(ex, fichiers) {
    var def = clone(ex);
    if (fichiers) def.fichiers = fichiers;
    var m = LS.machine.construire(LS.systemd.definitionMachine(def));
    return m;
  }
  function lireFichier(sys, chemin) {
    try {
      var r = LS.fs.resoudre(sys, LS.fs.credRoot(), chemin, { suivre: true });
      if (!r.ok) return null;
      var n = sys.inodes[r.ino];
      return n && n.type === 'f' ? String(n.contenu || '') : null;
    } catch (e) { return null; }
  }
  function listerRep(sys, chemin) {
    try {
      var r = LS.fs.resoudre(sys, LS.fs.credRoot(), chemin.replace(/\/$/, '') || '/', { suivre: true });
      if (!r.ok) return [];
      var n = sys.inodes[r.ino];
      return n && n.entrees ? Object.keys(n.entrees).sort().map(function (k) { return chemin.replace(/\/?$/, '/') + k; }).filter(function (p) { var i = sys.inodes[n.entrees[p.split('/').pop()]]; return i && i.type === 'f'; }) : [];
    } catch (e) { return []; }
  }
  /* Fichiers montrés à l'apprenant : ceux de l'exercice, puis les cibles modifiables ; chacun
   * avec son contenu de départ (lu dans la machine construite par le moteur) et ce qui est
   * permis (contenu, supprime). Les répertoires modifiables permettent un nouveau fichier. */
  core.fichiersSd = function (ex) {
    var out = [], vus = {}, reps = [];
    var m;
    try { m = machineSd(ex); } catch (e) { m = null; }
    var sys = m ? m.sys : null;
    function droit(p) {
      var d = { contenu: false, supprime: false };
      core.reglesFs(ex).forEach(function (r) {
        var c = String(r.cible);
        var ok = c === p || (/\/$/.test(c) && p.indexOf(c) === 0 && p.slice(c.length).indexOf('/') < 0);
        if (!ok) return;
        var ch = r.champs ? arr(r.champs) : ['contenu', 'supprime'];
        if (ch.indexOf('contenu') >= 0) d.contenu = true;
        if (ch.indexOf('supprime') >= 0) d.supprime = true;
      });
      return d;
    }
    function ajouter(p) {
      if (vus[p]) return;
      vus[p] = 1;
      var c = sys ? lireFichier(sys, p) : null;
      if (c === null && ex.fichiers && typeof ex.fichiers[p] === 'string') c = ex.fichiers[p];
      var d = droit(p);
      out.push({ chemin: p, depart: c, existe: c !== null, contenu: d.contenu, supprime: d.supprime });
    }
    Object.keys(ex.fichiers || {}).forEach(function (p) { if (typeof ex.fichiers[p] === 'string') ajouter(p); });
    if (ex.fstab) ajouter('/etc/fstab');
    core.reglesFs(ex).forEach(function (r) {
      var c = String(r.cible);
      if (/\/$/.test(c)) { reps.push(c); if (sys) listerRep(sys, c).forEach(ajouter); }
      else ajouter(c);
    });
    return { fichiers: out, repertoires: reps };
  };

  /* ---- État de l'interface ---- */
  core.etatInitial = function (ex) {
    var e = { reponses: {} };
    core.champs(ex).forEach(function (c) { if (c.depart !== undefined) e.reponses[c.id] = String(c.depart); });
    switch (ex.type) {
      case 'ordre': e.ordre = (ex.depart || arr(ex.elements).map(function (x) { return isObj(x) ? String(x.id) : String(x); })).slice(); break;
      case 'arbre-fs': case 'ressources': e.modifs = {}; e.commandes = []; break;
      case 'processus': e.programme = {}; e.ajouts = []; e.depart = {}; break;
      case 'redirections': e.ligne = String(ex.ligne_depart !== undefined ? ex.ligne_depart : ex.ligne || ''); break;
      case 'unites-systemd': case 'demarrage': e.fichiers = {}; e.commandes = []; break;
      case 'panne': e.commandes = []; e.diagnostic = { objet: '', cause: '' }; e.modifs = {}; break;
    }
    return e;
  };

  /* Modifications par champs : seules les valeurs qui diffèrent du départ partent au moteur. */
  core.modifsChamps = function (ex, modifs) {
    var out = {};
    Object.keys(modifs || {}).forEach(function (cible) {
      Object.keys(modifs[cible] || {}).forEach(function (ch) {
        var v = core.lireSaisie(ch, modifs[cible][ch]);
        var d = core.valeurDepart(ex, cible, ch);
        var dn = d === undefined ? undefined : core.lireSaisie(ch, core.affichable(ch, d));
        if (JSON.stringify(v) === JSON.stringify(dn)) return;
        if ((v === '' || (Array.isArray(v) && !v.length && ch !== 'fds' && ch !== 'subtree_control')) && d === undefined) return;
        (out[cible] = out[cible] || {})[ch] = v;
      });
    });
    return out;
  };
  core.modifsFichiers = function (ex, fichiers) {
    var out = {}, info = core.fichiersSd(ex), dep = {};
    info.fichiers.forEach(function (f) { dep[f.chemin] = f; });
    Object.keys(fichiers || {}).forEach(function (p) {
      var v = fichiers[p], f = dep[p];
      if (v === null) { if (!f || f.existe) out[p] = { supprime: true }; return; }
      if (f && f.existe && String(v) === String(f.depart)) return;
      out[p] = { contenu: String(v) };
    });
    return out;
  };
  function avecChamps(rep, etat) {
    Object.keys((etat && etat.reponses) || {}).forEach(function (k) {
      var v = etat.reponses[k];
      if (v !== undefined && v !== null && trim(v) !== '') rep[k] = trim(v);
    });
    return rep;
  }
  /* Réponse au format du moteur (ENGINE.md §11, MODULES.md Linux §3 à §11). */
  core.reponseDe = function (ex, etat) {
    etat = etat || core.etatInitial(ex);
    var mods, rep;
    switch (ex.type) {
      case 'calcul': return avecChamps({}, etat);
      case 'ordre': return { ordre: arr(etat.ordre).slice() };
      case 'arbre-fs': case 'ressources':
        rep = avecChamps({}, etat);
        mods = core.modifsChamps(ex, etat.modifs);
        if (Object.keys(mods).length) rep.modifications = mods;
        if (arr(etat.commandes).length) rep.commandes = arr(etat.commandes).slice();
        return rep;
      case 'processus':
        rep = avecChamps({}, etat);
        mods = {};
        if (Object.keys(etat.programme || {}).length) mods.programme = clone(etat.programme);
        if (arr(etat.ajouts).length) {
          mods.ajouts = {};
          arr(etat.ajouts).forEach(function (a) { var x = clone(a); var pid = String(x.pid); delete x.pid; (mods.ajouts[pid] = mods.ajouts[pid] || []).push(x); });
        }
        if (Object.keys(etat.depart || {}).length) mods.depart = clone(etat.depart);
        if (Object.keys(mods).length) rep.modifications = mods;
        return rep;
      case 'redirections': return avecChamps({ ligne: String(etat.ligne || '') }, etat);
      case 'unites-systemd': case 'demarrage':
        rep = avecChamps({}, etat);
        mods = core.modifsFichiers(ex, etat.fichiers);
        if (Object.keys(mods).length) rep.modifications = mods;
        if (arr(etat.commandes).length) rep.commandes = arr(etat.commandes).slice();
        return rep;
      case 'panne':
        rep = {};
        if (etat.diagnostic && (etat.diagnostic.objet || etat.diagnostic.cause)) rep.diagnostic = { objet: etat.diagnostic.objet, cause: etat.diagnostic.cause };
        if (arr(etat.commandes).length) rep.commandes = arr(etat.commandes).slice();
        mods = core.modifsChamps(ex, etat.modifs);
        if (Object.keys(mods).length) rep.modifications = mods;
        return rep;
    }
    return null;
  };
  core.evaluer = function (moduleId, ex, etat, brut) {
    var rep = brut ? null : core.reponseDe(ex, etat);
    try { return LS.exercise.evaluate(ex, rep, { moduleId: moduleId, core: Partage }); }
    catch (e) { return { ok: false, objectifs: [], lint: [], erreurInterne: String(e && e.message || e) }; }
  };

  /* ---- Indices : champ, puis exercice (sous-type, code, « * »), puis moteur ---- */
  core.objectifChamp = function (v, id) { return arr(v && v.objectifs).filter(function (o) { return o.type === 'champ' && o.id === id; })[0]; };
  core.indices = function (ex, verdict) {
    var d = verdict && verdict.diagnostic;
    if (!d) return [];
    var ou = d.ou || {};
    var champ = ou.genre === 'champ' ? core.champs(ex).filter(function (c) { return c.id === ou.id; })[0] : null;
    var oc = champ ? core.objectifChamp(verdict, champ.id) : null;
    var st = oc ? oc.sous_type : null;
    var sources = [champ && champ.indices, ex.indices];
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      if (!s) continue;
      if (Array.isArray(s)) return s.slice(0, 3);
      if (st && s[st]) return arr(s[st]).slice(0, 3);
      if (s[d.code]) return arr(s[d.code]).slice(0, 3);
      if (s['*']) return arr(s['*']).slice(0, 3);
    }
    return arr(d.indices).slice(0, 3);
  };

  /* ---- Contrôle propre à l'interface (appelé par check_labo) : ce qu'elle ne saurait pas
   * afficher. Le reste de la forme est contrôlé par LinuxSim.exercise.verifierModule. ---- */
  core.verifierModule = function (mod) {
    var err = [];
    arr(mod && mod.exercices).forEach(function (ex) {
      var w = 'exercice ' + (ex && ex.id);
      if (!isObj(ex)) return;
      if (core.TYPES.indexOf(ex.type) < 0) { err.push(w + ' : type « ' + ex.type + ' » que l\'interface ne sait pas afficher'); return; }
      core.champs(ex).forEach(function (c) {
        var s = core.saisieDe(c);
        if (['texte', 'nombre', 'octal', 'choix', 'ouinon', 'errno'].indexOf(s) < 0) err.push(w + ' : champ ' + c.id + ' : saisie « ' + s + ' » inconnue de l\'interface (texte, nombre, octal, choix, ouinon, errno)');
        if (s === 'choix' && !core.choixDe(c)) err.push(w + ' : champ ' + c.id + ' : saisie « choix » sans liste « choix » (la question ' + c.question + ' n\'a pas de choix par défaut)');
      });
      if (ex.type === 'ordre' && !arr(ex.elements).length) err.push(w + ' : un ordre sans « elements »');
      if (ex.type === 'panne' && ex.diagnostic) {
        arr(ex.diagnostic.causes).forEach(function (c) { if (!isObj(c) || !c.id || !c.libelle) err.push(w + ' : chaque cause du diagnostic a un id et un libelle'); });
      }
    });
    return err;
  };

  /* Libellé d'un objectif : celui du module, sinon une phrase tirée de ses champs. */
  core.libelleObjectif = function (ex, id) {
    var o = arr(ex.objectifs).filter(function (x) { return (x.id || x.type) === id; })[0];
    if (!o) return id;
    if (o.libelle) return o.libelle;
    var a = o.acteur ? o.acteur + ' : ' : '';
    switch (o.type) {
      case 'acces': return a + (OPS[o.op] || o.op) + ' ' + o.chemin + (o.attendu === 'ok' ? ' réussit' : ' est refusé (' + o.attendu + ')');
      case 'mode-max': return o.chemin + ' sans droits superflus';
      case 'inchange': return arr(o.chemins || o.chemin).join(', ') + ' reste inchangé';
      case 'cree-avec': return a + 'création de ' + o.chemin;
      case 'identite-exec': return a + 'exécution de ' + o.chemin + ' avec la bonne identité';
      case 'resout-vers': return o.chemin + ' mène à ' + o.cible;
      case 'espace': return 'espace libre sur ' + o.point;
      case 'inodes': return 'inodes libres sur ' + o.point;
      case 'vivant': case 'survit': return 'le processus ' + o.pid + ' est toujours vivant';
      case 'aucun-zombie': return 'aucun zombie';
      case 'aucune-erreur': return 'aucune action en erreur';
      case 'fichier-contient': return o.chemin + ' contient ce qu\'il faut';
      case 'terminal': return o.vide ? 'rien n\'arrive au terminal' : 'sortie du terminal';
      case 'statut': return 'statut de sortie';
      case 'etat-unite': return o.unite + (o.apres === 'reboot' ? ' après redémarrage' : '') + ' : ' + o.attendu;
      case 'avant': return o.a + ' prêt avant le lancement de ' + o.b;
      case 'active-au-demarrage': return o.unite + ' active au démarrage';
      case 'directive-effective': return 'directive ' + o.directive + ' de ' + o.unite;
      case 'redemarrages': return 'redémarrages de ' + o.unite;
      case 'connexion': return 'connexion sur le port ' + o.port + ' servie';
      case 'declenche': return o.unite + ' déclenchée';
      case 'journal-persistant': return 'le journal survit au redémarrage';
      case 'atteint': case 'demarrage-atteint': return 'le démarrage atteint ' + o.cible;
      case 'cmdline-contient': return 'ligne de commande du noyau';
      case 'sysctl': return o.cle + ' après redémarrage';
      case 'module-charge': return 'module ' + o.module + ' chargé au démarrage';
      case 'aucun-oom': return 'aucun OOM' + (o.cgroup ? ' dans ' + o.cgroup : '');
      case 'bridage': return 'bridage CPU de ' + o.cgroup;
      case 'allocation': return 'réservation mémoire du processus ' + o.pid;
      case 'valeur': return o.fichier + ' de ' + o.cgroup;
      case 'charge-max': return 'charge sous la barre visée';
      case 'userns-vu': return a + 'propriétaire vu de ' + o.chemin;
    }
    return o.type + (o.pid ? ' ' + o.pid : o.unite ? ' ' + o.unite : o.chemin ? ' ' + o.chemin : '');
  };
  var OPS = { lire: 'lire', ecrire: 'écrire', executer: 'exécuter', interpreter: 'interpréter', lister: 'lister', traverser: 'traverser', stat: 'stat', creer: 'créer', mkdir: 'créer le répertoire', supprimer: 'supprimer', renommer: 'renommer', 'lien-dur': 'lien dur', 'lien-symbolique': 'lien symbolique', chmod: 'chmod', chown: 'chown' };

  /* Champs des actions d'un programme (ENGINE.md §5, table « Actions »). LinuxSim.proc.ACTIONS
   * est vide dans le moteur : la liste est tenue ici, d'après ENGINE.md. */
  core.ACTIONS = {
    fork: [], exec: [['comm', 'texte']], exit: [['code', 'nombre']], wait: [['cible', 'pid']],
    kill: [['cible', 'pid'], ['signal', 'signal']], disposition: [['signal', 'signal'], ['valeur', 'disp']],
    masque: [['bloquer', 'liste'], ['debloquer', 'liste']], setsid: [], setpgid: [['pgid', 'nombre']],
    sommeil: [['jusqua', 'nombre']], calcul: [['jusqua', 'nombre']], 'attente-noyau': [['jusqua', 'nombre']],
    stop: [['cible', 'pid']], cont: [['cible', 'pid']],
    open: [['chemin', 'texte'], ['mode', 'omode'], ['cloexec', 'bool'], ['fd', 'nombre']], close: [['fd', 'nombre']],
    dup: [['fd', 'nombre']], dup2: [['fd', 'nombre'], ['vers', 'nombre']], cloexec: [['fd', 'nombre'], ['valeur', 'bool']],
    pipe: [['cloexec', 'bool']], write: [['fd', 'nombre'], ['texte', 'texte']], read: [['fd', 'nombre'], ['jusqua_eof', 'bool']],
    setuid: [['uid', 'nombre']], capabilities: [['effectives', 'liste'], ['heritables', 'liste'], ['ambiantes', 'liste']],
    nnp: [], subreaper: [], 'unshare-pid': [], bind: [['port', 'nombre']], ecoute: [['port', 'nombre']],
    lance: [['commandes', 'liste'], ['arriere_plan', 'bool'], ['nohup', 'bool'], ['setsid', 'bool']],
    'lance-async': [['commandes', 'liste'], ['nohup', 'bool'], ['setsid', 'bool']], rien: []
  };
  core.lireAction = function (action, brut) {
    var a = { action: action };
    (core.ACTIONS[action] || []).forEach(function (f) {
      var v = brut[f[0]];
      if (f[1] === 'bool') { if (v) a[f[0]] = true; return; }
      if (v === undefined || v === null || trim(v) === '') return;
      if (f[1] === 'nombre') a[f[0]] = Number(v);
      else if (f[1] === 'pid') a[f[0]] = /^-?\d+$/.test(trim(v)) ? Number(v) : trim(v);
      else if (f[1] === 'liste') a[f[0]] = Array.isArray(v) ? v : trim(v).split(/[\s,]+/).filter(Boolean);
      else a[f[0]] = trim(v);
    });
    return a;
  };
  core.resumeAction = function (a) {
    if (!a) return '(ligne supprimée)';
    var parts = [];
    (core.ACTIONS[a.action] || []).forEach(function (f) { if (a[f[0]] !== undefined) parts.push(f[0] + '=' + (Array.isArray(a[f[0]]) ? a[f[0]].join(',') : a[f[0]])); });
    Object.keys(a).forEach(function (k) { if (['t', 'pid', 'action', 'rang'].indexOf(k) < 0 && !(core.ACTIONS[a.action] || []).some(function (f) { return f[0] === k; })) parts.push(k + '=' + (typeof a[k] === 'object' ? JSON.stringify(a[k]) : a[k])); });
    return a.action + (parts.length ? ' ' + parts.join(' ') : '');
  };

  /* =========================================================================
   * 2. INTERFACE (DOM)
   * ========================================================================= */

  var STORE_KEY = 'sysbank:labo-linux:v1';
  var SVGNS = 'http://www.w3.org/2000/svg';
  var reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var uid = 0;
  function nid(p) { uid++; return 'lx-' + p + '-' + uid; }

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
  function inline(t) {
    var out = [], re = /(`[^`]+`|\*\*[^*]+\*\*)/g, last = 0, m;
    t = String(t || '');
    while ((m = re.exec(t))) {
      if (m.index > last) out.push(t.slice(last, m.index));
      out.push(m[0][0] === '`' ? h('code', null, m[0].slice(1, -1)) : h('strong', null, m[0].slice(2, -2)));
      last = m.index + m[0].length;
    }
    if (last < t.length) out.push(t.slice(last));
    return out;
  }
  function plural(n, s, p) { return n + ' ' + (n > 1 ? (p || s + 's') : s); }
  function section(titre, cls) {
    var body = h('div', { class: 'lx-panel-b' });
    var el = h('section', { class: 'lx-panel ' + (cls || '') }, h('h3', { class: 'lx-panel-h' }, titre), body);
    el.body = body;
    return el;
  }
  function term(lines, cls) { return h('pre', { class: 'lx-term ' + (cls || '') }, arr(lines).join('\n')); }
  function taille(o) {
    if (o === null || o === undefined) return '—';
    var u = ['o', 'Kio', 'Mio', 'Gio', 'Tio'], i = 0, v = +o;
    while (Math.abs(v) >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i ? (Math.round(v * 10) / 10).toString().replace('.', ',') : String(v)) + ' ' + u[i];
  }

  /* ---- Progression ---- */
  var store = { v: 1, exos: {} };
  function loadStore() {
    try { var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (s && s.v === 1 && s.exos) store = s; } catch (e) { /* stockage indisponible */ }
  }
  function saveStore() { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* plein ou interdit */ } }
  function exState(key) { return store.exos[key] || (store.exos[key] = { fait: false, essais: 0, indices: 0, etat: null }); }

  var DATA = [], ROOT = null, current = null;

  function boot() {
    ROOT = document.getElementById('labo-linux-root');
    var dataEl = document.getElementById('labo-linux-data');
    if (!ROOT || !dataEl) return;
    if (!LS || !LS.exercise || !Partage.empreinte) { ROOT.textContent = 'Le moteur du simulateur Linux ne s\'est pas chargé.'; return; }
    try { DATA = JSON.parse(dataEl.textContent || '[]'); } catch (e) { DATA = []; }
    DATA.sort(function (a, b) { return (a.numero || 0) - (b.numero || 0); });
    loadStore();
    ROOT.classList.add('lx');
    window.addEventListener('hashchange', function () { if (parseHash()) route(); });
    route();
  }
  api.boot = boot;

  function parseHash() {
    var hsh = location.hash || '';
    if (hsh.indexOf('#/linux') !== 0) return null;
    var m = /^#\/linux\/?(?:([a-z0-9-]+)(?:\/([a-z0-9-]+))?)?/.exec(hsh);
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
      history.replaceState(null, '', '#/linux/' + mod.id + '/' + ex.id);
    }
    renderExercise(mod, ex);
  }

  /* ---- Carte des modules ---- */
  function renderMap() {
    clear(ROOT);
    var total = 0, faits = 0;
    DATA.forEach(function (m) { arr(m.exercices).forEach(function (e) { total++; if (exState(m.id + '/' + e.id).fait) faits++; }); });
    if (!DATA.length) { ROOT.appendChild(h('p', { class: 'lx-empty' }, 'Aucun module n\'est encore publié.')); return; }
    ROOT.appendChild(h('div', { class: 'lx-prog' },
      h('div', { class: 'lx-prog-txt' }, h('strong', null, faits + ' / ' + total), ' exercices réussis'),
      h('div', { class: 'lx-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(faits), 'aria-label': 'Progression dans le simulateur Linux' },
        h('span', { style: 'width:' + (total ? Math.round(100 * faits / total) : 0) + '%' }))));
    var grid = h('ol', { class: 'lx-map' });
    DATA.forEach(function (m) {
      var ex = arr(m.exercices), n = ex.length, f = 0, started = false;
      var dots = h('span', { class: 'lx-dots', 'aria-hidden': 'true' });
      ex.forEach(function (e) {
        var s = exState(m.id + '/' + e.id);
        if (s.fait) f++;
        if (s.essais) started = true;
        dots.appendChild(h('i', { class: s.fait ? 'ok' : s.essais ? 'wip' : '' }));
      });
      var types = {};
      ex.forEach(function (e) { types[core.TYPE_LIB[e.type] || e.type] = 1; });
      grid.appendChild(h('li', { class: 'lx-card' + (n && f === n ? ' done' : '') },
        h('a', { href: '#/linux/' + m.id, 'aria-label': 'Module ' + (m.numero || '') + ' : ' + m.titre + ', ' + f + ' exercices réussis sur ' + n },
          h('span', { class: 'lx-num' }, String(m.numero || '').padStart(2, '0')),
          h('span', { class: 'lx-card-t' }, m.titre),
          m.resume ? h('span', { class: 'lx-card-r' }, m.resume) : null,
          h('span', { class: 'lx-card-f' }, dots, h('span', null, f + '/' + n), h('span', { class: 'lx-tags' }, Object.keys(types).join(' · '))),
          h('span', { class: 'lx-go' }, n && f === n ? 'Revoir' : started ? 'Reprendre' : 'Commencer'))));
    });
    ROOT.appendChild(grid);
  }

  /* ---- Page d'exercice ---- */
  function renderExercise(mod, ex) {
    clear(ROOT);
    var key = mod.id + '/' + ex.id, st = exState(key);
    var ctx = { mod: mod, ex: ex, key: key, st: st, etat: st.etat ? clone(st.etat) : core.etatInitial(ex), verdict: null, hints: 0, hintCode: null, els: {}, timers: [] };
    var base = core.etatInitial(ex);
    Object.keys(base).forEach(function (k) { if (ctx.etat[k] === undefined) ctx.etat[k] = base[k]; });
    if (ex.type === 'ordre' && arr(ctx.etat.ordre).length !== arr(ex.elements).length) ctx.etat.ordre = base.ordre;
    ctx.stop = function () { ctx.timers.forEach(clearTimeout); ctx.timers = []; if (ctx.player) ctx.player.stop(); };
    current = ctx;
    var idx = mod.exercices.indexOf(ex);

    var steps = h('ol', { class: 'lx-steps', 'aria-label': 'Exercices du module' });
    mod.exercices.forEach(function (e, i) {
      var s = exState(mod.id + '/' + e.id);
      steps.appendChild(h('li', null, h('a', { href: '#/linux/' + mod.id + '/' + e.id, class: (s.fait ? 'ok' : s.essais ? 'wip' : '') + (e === ex ? ' cur' : ''), 'aria-current': e === ex ? 'step' : null, title: e.titre },
        h('span', { class: 'n' }, String(i + 1)), h('span', { class: 't' }, e.titre))));
    });
    ROOT.appendChild(h('nav', { class: 'lx-crumbs', 'aria-label': 'Fil d\'Ariane' },
      h('a', { href: '#/linux/' }, '← Carte des modules'), h('span', null, 'Module ' + (mod.numero || '') + ' · ' + mod.titre)));
    ROOT.appendChild(steps);

    var art = h('article', { class: 'lx-ex lx-t-' + ex.type, 'aria-labelledby': 'lx-ex-titre' });
    art.appendChild(h('header', { class: 'lx-ex-h' },
      h('p', { class: 'eyebrow' }, 'Exercice ' + (idx + 1) + ' sur ' + mod.exercices.length + ' · ' + (core.TYPE_LIB[ex.type] || ex.type) + (ex.oracle ? ' · rejoué dans la VM' : '')),
      h('h2', { id: 'lx-ex-titre', tabindex: '-1' }, ex.titre, st.fait ? h('span', { class: 'lx-badge ok' }, 'réussi') : null)));
    if (ex.concept) art.appendChild(h('details', { class: 'lx-concept', open: !st.essais },
      h('summary', null, 'Le concept'), h('div', { class: 'lx-concept-b' }, paragraphs(ex.concept))));
    art.appendChild(h('div', { class: 'lx-consigne' }, h('span', { class: 'lx-k' }, 'Consigne'), h('p', null, inline(ex.consigne))));
    var work = h('div', { class: 'lx-work' });
    art.appendChild(work);
    ctx.els.work = work;

    var btnCheck = h('button', { type: 'button', class: 'lx-btn primary', onclick: function () { verifier(ctx); } }, ex.type === 'panne' ? '▶ Tester' : 'Vérifier');
    var btnHint = h('button', { type: 'button', class: 'lx-btn', disabled: true, onclick: function () { indiceSuivant(ctx); } }, 'Indice');
    var btnReset = h('button', { type: 'button', class: 'lx-btn ghost', onclick: function () {
      if (!confirm('Revenir à l\'état de départ de cet exercice ?')) return;
      st.etat = null; saveStore(); renderExercise(mod, ex);
    } }, 'Repartir de zéro');
    ctx.els.btnHint = btnHint;
    art.appendChild(h('div', { class: 'lx-actions' }, btnCheck, btnHint, btnReset));
    var verdict = h('section', { class: 'lx-verdict', 'aria-live': 'polite', 'aria-label': 'Résultat' });
    art.appendChild(verdict);
    ctx.els.verdict = verdict;

    var prev = mod.exercices[idx - 1], next = mod.exercices[idx + 1];
    art.appendChild(h('nav', { class: 'lx-pn', 'aria-label': 'Exercice précédent ou suivant' },
      prev ? h('a', { href: '#/linux/' + mod.id + '/' + prev.id }, '← ' + prev.titre) : h('span'),
      next ? h('a', { href: '#/linux/' + mod.id + '/' + next.id }, next.titre + ' →') : h('a', { href: '#/linux/' }, 'Carte des modules →')));
    ROOT.appendChild(art);

    var W = WORK[ex.type];
    try { if (W) W(ctx); else work.appendChild(h('p', { class: 'lx-empty' }, 'Type d\'exercice inconnu : ' + ex.type)); }
    catch (e) { work.appendChild(h('p', { class: 'lx-err' }, 'Cet exercice n\'a pas pu être dessiné : ' + (e && e.message))); if (typeof console !== 'undefined') console.warn(e); }
    if (ctx.champsAuto !== false && core.champs(ex).length && ex.type !== 'calcul') workChamps(ctx, h('div', { class: 'lx-pred' }), true);
  }

  function persist(ctx) { ctx.st.etat = clone(ctx.etat); saveStore(); }

  function verifier(ctx) {
    var v = core.evaluer(ctx.mod.id, ctx.ex, ctx.etat);
    ctx.verdict = v;
    ctx.st.essais++;
    if (v.ok && !ctx.st.fait) ctx.st.fait = true;
    persist(ctx);
    var d = v.diagnostic;
    var code = d ? d.code + ':' + JSON.stringify(d.ou || {}) : null;
    if (code !== ctx.hintCode) { ctx.hintCode = code; ctx.hints = 0; }
    (ctx.onVerdict || []).forEach(function (f) { try { f(v); } catch (e) { if (typeof console !== 'undefined') console.warn(e); } });
    renderVerdict(ctx);
  }
  function indiceSuivant(ctx) {
    var list = core.indices(ctx.ex, ctx.verdict);
    if (ctx.hints < list.length) { ctx.hints++; ctx.st.indices++; saveStore(); }
    renderVerdict(ctx);
    (ctx.onHint || []).forEach(function (f) { f(ctx.hints); });
    var last = ctx.els.verdict.querySelector('.lx-hints li:last-child');
    if (last) last.focus();
  }
  function on(ctx, k, f) { (ctx[k] = ctx[k] || []).push(f); }

  /* « Où » : chaque champ de la localisation devient une étiquette lisible. */
  var OU_LIB = { chemin: 'chemin', composant: 'composant', classe: 'classe', acteur: 'acteur', point: 'montage', option: 'option', attribut: 'attribut',
    pid: 'processus', fd: 'descripteur', etage: 'étage', rang: 'rang', unite: 'unité', directive: 'directive', fichier: 'fichier', ligne: 'ligne',
    etape: 'étape', cle: 'clé', module: 'module', port: 'port', cible: 'cible', outil: 'outil', colonne: 'colonne', instant: 'instant', id: 'champ', rangs: 'positions', processus: 'suivi' };
  var CLASSE_LIB = { proprietaire: 'propriétaire', groupe: 'groupe', autres: 'autres', capability: 'capability' };
  function ouChips(ctx, d) {
    var ou = d.ou || {}, out = [];
    var ex = ctx.ex;
    Object.keys(ou).forEach(function (k) {
      var v = ou[k];
      if (k === 'genre' || k === 'bits' || k === 'positions' || k === 'action' || k === 'composantChemin' || v === undefined || v === null || v === '') return;
      if (k === 'chemin' && ou.genre === 'cgroup') { out.push(['cgroup', v]); return; }
      if (k === 'composant') { out.push(['composant', v + (ou.composantChemin ? ' (' + ou.composantChemin + ')' : '')]); return; }
      if (k === 'classe') { out.push(['classe', CLASSE_LIB[v] || v]); return; }
      if (k === 'id' && ou.genre === 'champ') { var c = core.champs(ex).filter(function (x) { return x.id === v; })[0]; out.push(['champ', c ? (c.libelle || c.id) : v]); return; }
      if (k === 'rangs') { out.push(['positions', arr(v).join(', ')]); return; }
      if (k === 'instant') { out.push(['instant', 't = ' + v + ' s']); return; }
      if (k === 'attribut' && /^action:/.test(v)) { out.push(['ligne du programme', v.split(':')[1]]); return; }
      out.push([OU_LIB[k] || k, Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : v]);
    });
    return out;
  }

  function renderVerdict(ctx) {
    var v = ctx.verdict, box = clear(ctx.els.verdict), ex = ctx.ex;
    if (!v) return;
    ctx.els.btnHint.disabled = v.ok;
    var goals = arr(v.objectifs).filter(function (o) { return o.type !== 'champ' && !(ex.type === 'ordre' && o.id === 'ordre'); });
    if (v.erreurInterne) { box.className = 'lx-verdict bad'; box.appendChild(h('p', { class: 'lx-v-t' }, 'Le moteur n\'a pas pu évaluer cet état : ' + v.erreurInterne)); return; }
    if (v.ok) {
      box.className = 'lx-verdict ok';
      box.appendChild(h('p', { class: 'lx-v-t' }, h('span', { class: 'lx-ico', 'aria-hidden': 'true' }, '✓'), goals.length ? 'Objectifs atteints.' : 'Tout est juste.'));
      if (goals.length) box.appendChild(objectifsList(ctx, goals));
      lintList(box, v);
      ctx.els.btnHint.textContent = 'Indice';
      return;
    }
    var d = v.diagnostic;
    box.className = 'lx-verdict bad';
    if (ex.type === 'panne' && v.diagnosticJuste === false) {
      box.appendChild(h('p', { class: 'lx-v-t' }, h('span', { class: 'lx-ico', 'aria-hidden': 'true' }, '✗'), 'Le système ne fonctionne pas encore.'));
      box.appendChild(h('p', { class: 'lx-v-c' }, d ? d.constat : ''));
      if (d && d.ou && d.ou.outil) box.appendChild(h('p', { class: 'lx-v-w' }, h('span', { class: 'lx-k' }, 'Où regarder'), h('span', { class: 'lx-chip bad' }, h('small', null, 'outil'), ' ', d.ou.outil)));
    } else if (d) {
      box.appendChild(h('p', { class: 'lx-v-t' }, h('span', { class: 'lx-ico', 'aria-hidden': 'true' }, '✗'),
        h('span', { class: 'lx-v-type' }, 'Type d\'erreur : ', h('strong', null, d.titre || d.code)), d.categorie ? h('span', { class: 'lx-chip' }, d.categorie) : null));
      if (d.constat) box.appendChild(h('p', { class: 'lx-v-c' }, d.constat));
      var where = ouChips(ctx, d);
      if (where.length) box.appendChild(h('p', { class: 'lx-v-w' }, h('span', { class: 'lx-k' }, 'Où'), where.map(function (w) { return h('span', { class: 'lx-chip bad' }, h('small', null, w[0]), ' ', String(w[1])); })));
    }
    var champsFaux = arr(v.objectifs).filter(function (o) { return o.type === 'champ' && !o.ok; }).length;
    if (champsFaux > 1) box.appendChild(h('p', { class: 'lx-v-n' }, plural(champsFaux, 'champ') + ' à revoir, marqués en rouge. Les indices portent sur celui que désigne le diagnostic.'));
    if (goals.length) box.appendChild(objectifsList(ctx, goals));
    lintList(box, v);
    var list = core.indices(ex, v), shown = Math.min(ctx.hints || 0, list.length);
    if (shown) {
      var ol = h('ol', { class: 'lx-hints', 'aria-label': 'Indices révélés' });
      for (var i = 0; i < shown; i++) ol.appendChild(h('li', { tabindex: '-1' }, h('span', { class: 'lx-k' }, 'Indice ' + (i + 1)), ' ', list[i]));
      box.appendChild(ol);
    }
    ctx.els.btnHint.disabled = shown >= list.length;
    ctx.els.btnHint.textContent = list.length ? (shown >= list.length ? 'Plus d\'indice' : 'Indice ' + (shown + 1) + ' sur ' + list.length) : 'Indice';
  }
  function objectifsList(ctx, goals) {
    var ul = h('ul', { class: 'lx-goals', 'aria-label': 'Objectifs' });
    goals.forEach(function (o) {
      ul.appendChild(h('li', { class: o.ok ? 'ok' : 'bad' },
        h('span', { class: 'lx-ico', 'aria-hidden': 'true' }, o.ok ? '✓' : '✗'),
        h('span', { class: 'lx-sr' }, o.ok ? 'atteint : ' : 'non atteint : '),
        h('span', { class: 'lx-g-t' }, core.libelleObjectif(ctx.ex, o.id), o.constat ? h('small', null, o.constat) : null),
        ctx.rejouer && o.detail && o.detail.etapes ? h('button', { type: 'button', class: 'lx-mini', onclick: function () { ctx.rejouer(o); }, 'aria-label': 'Rejouer la résolution du chemin : ' + core.libelleObjectif(ctx.ex, o.id) }, 'rejouer') : null));
    });
    return ul;
  }
  function lintList(box, v) {
    var l = arr(v.lint).filter(function (x) { return x && x.constat; });
    if (!l.length) return;
    box.appendChild(h('details', { class: 'lx-lint' }, h('summary', null, 'Le système signale ' + plural(l.length, 'point') + ' (lint)'),
      h('ul', null, l.map(function (x) { return h('li', { class: x.gravite === 'erreur' ? 'err' : '' }, h('code', null, x.code), ' ', x.constat); }))));
  }

  /* =========================================================================
   * Composants communs
   * ========================================================================= */

  /* Grille de 12 bits : setuid, setgid, sticky, puis rwx du propriétaire, du groupe, des autres. */
  var POS = ['setuid', 'setgid', 'sticky', 'u.r', 'u.w', 'u.x', 'g.r', 'g.w', 'g.x', 'o.r', 'o.w', 'o.x'];
  var POS_LET = ['s', 's', 't', 'r', 'w', 'x', 'r', 'w', 'x', 'r', 'w', 'x'];
  var BLOCS = [['spe', 'spéciaux', 0], ['u', 'propriétaire', 3], ['g', 'groupe', 6], ['o', 'autres', 9]];
  var BLOC_DE_CLASSE = { proprietaire: 'u', groupe: 'g', autres: 'o' };
  function modeBits(m) { var n = typeof m === 'number' ? m : parseInt(String(m || '0'), 8); var out = []; for (var i = 11; i >= 0; i--) out.push(isNaN(n) ? 0 : (n >> i) & 1); return out; }
  function bitsMode(b) { var n = 0; b.forEach(function (x) { n = n * 2 + (x ? 1 : 0); }); return n; }
  function octal4(n) { return ('000' + n.toString(8)).slice(-4); }
  /* o : { mode, editable, onChange(octal), label, bad: [positions], blocsBad: ['u'…], classe: 'g', type } */
  function modeGrid(o) {
    var bits = modeBits(o.mode);
    var wrap = h('div', { class: 'lx-mode' + (o.editable ? ' edit' : ''), role: o.editable ? 'group' : 'img', 'aria-label': (o.label || 'bits du mode') + (o.editable ? '' : ' : ' + octal4(bitsMode(bits))) });
    var bad = {}; arr(o.bad).forEach(function (p) { bad[p] = 1; });
    var cells = [];
    BLOCS.forEach(function (b) {
      var digit = 0;
      for (var k = 0; k < 3; k++) digit = digit * 2 + bits[b[2] + k];
      var blk = h('div', { class: 'lx-mb' + (arr(o.blocsBad).indexOf(b[0]) >= 0 ? ' bad' : '') + (o.classe === b[0] ? ' cls' : '') });
      blk.appendChild(h('div', { class: 'lx-mb-h' }, h('span', null, b[1]), h('b', null, String(digit))));
      var row = h('div', { class: 'lx-mb-b' });
      for (var k2 = 0; k2 < 3; k2++) (function (i) {
        var on = !!bits[i], p = POS[i];
        var lab = (i < 3 ? p : b[1] + ' ' + POS_LET[i]);
        var cell = o.editable
          ? h('button', { type: 'button', class: 'lx-bit' + (on ? ' one' : '') + (bad[p] ? ' bad' : ''), 'aria-pressed': on ? 'true' : 'false', 'aria-label': lab, 'data-pos': p, tabindex: i === 0 ? '0' : '-1' }, on ? POS_LET[i] : '-')
          : h('span', { class: 'lx-bit' + (on ? ' one' : '') + (bad[p] ? ' bad' : ''), 'data-pos': p }, on ? POS_LET[i] : '-');
        cells.push(cell);
        row.appendChild(cell);
      })(b[2] + k2);
      blk.appendChild(row);
      wrap.appendChild(blk);
    });
    if (o.editable) {
      wrap.addEventListener('click', function (e) {
        var t = e.target.closest('button[data-pos]');
        if (!t) return;
        var i = POS.indexOf(t.getAttribute('data-pos'));
        bits[i] = bits[i] ? 0 : 1;
        o.onChange(octal4(bitsMode(bits)));
      });
      wrap.addEventListener('keydown', function (e) {
        var i = cells.indexOf(document.activeElement);
        if (i < 0) return;
        var j = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? 11 : -2;
        if (j === -2) return;
        e.preventDefault();
        j = Math.max(0, Math.min(11, j));
        cells.forEach(function (c, k) { c.setAttribute('tabindex', k === j ? '0' : '-1'); });
        cells[j].focus();
      });
    }
    var sym = (function () { try { return LS.mode.symbolique(bitsMode(bits), o.type || 'f'); } catch (e) { return ''; } })();
    wrap.appendChild(h('div', { class: 'lx-mode-f' }, h('code', null, octal4(bitsMode(bits))), sym ? h('code', null, sym) : null));
    return wrap;
  }
  /* Éditeur de mode : grille + saisie octale ou symbolique (chmod u+x accepté par le moteur). */
  function modeEditor(o) {
    var box = h('div', { class: 'lx-mode-ed' });
    var input = h('input', { class: 'lx-in mono', id: o.id, value: o.valeur || '', 'aria-label': o.label || 'mode', autocomplete: 'off', spellcheck: 'false', placeholder: 'octal' });
    var holder = h('div');
    function draw() {
      var v = input.value, num = /^[0-7]{3,4}$/.test(trim(v)) ? trim(v) : null;
      clear(holder).appendChild(modeGrid({ mode: num || o.valeurDepart || '0', editable: true, label: o.label, type: o.type, bad: o.bad, blocsBad: o.blocsBad, classe: o.classe, onChange: function (oc) { input.value = oc; o.onChange(oc); draw(); } }));
    }
    input.addEventListener('input', function () { o.onChange(input.value); draw(); });
    box.appendChild(holder);
    box.appendChild(input);
    box.refresh = function (extra) { Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; }); draw(); };
    draw();
    return box;
  }

  /* Éditeur d'un champ modifiable (fichiers, acteurs, montages, processus, cgroups, sysctl). */
  function champEditor(ctx, cible, champ, extra) {
    var ex = ctx.ex;
    ctx.etat.modifs = ctx.etat.modifs || {};
    var cur = ctx.etat.modifs[cible] && ctx.etat.modifs[cible][champ] !== undefined ? ctx.etat.modifs[cible][champ] : core.affichable(champ, core.valeurDepart(ex, cible, champ));
    function set(v) { (ctx.etat.modifs[cible] = ctx.etat.modifs[cible] || {})[champ] = v; persist(ctx); if (extra && extra.onChange) extra.onChange(); }
    var id = nid('f'), g = core.genreChamp(champ), ctrl;
    var lab = h('label', { class: 'lx-ed-l', for: id }, champ);
    if (g === 'mode') {
      var e = arr(core.systemeDe(ex).arbre).filter(function (x) { return x.chemin === cible; })[0] || {};
      ctrl = modeEditor({ id: id, valeur: cur, valeurDepart: e.mode, type: e.type, label: 'mode de ' + cible, onChange: set });
    } else if (g === 'bool') {
      ctrl = h('input', { type: 'checkbox', id: id, checked: !!cur, onchange: function () { set(ctrl.checked); } });
    } else if (g === 'texte-long') {
      ctrl = h('textarea', { class: 'lx-in mono', id: id, rows: Math.min(14, Math.max(4, String(cur).split('\n').length + 1)), spellcheck: 'false' });
      ctrl.value = cur;
      ctrl.addEventListener('input', function () { set(ctrl.value); });
    } else if (g === 'userns') {
      var ua = h('textarea', { class: 'lx-in mono', id: id, rows: 2, spellcheck: 'false', placeholder: 'dedans hôte nombre' }), ga = h('textarea', { class: 'lx-in mono', rows: 2, spellcheck: 'false', placeholder: 'dedans hôte nombre', 'aria-label': 'gid_map' });
      ua.value = cur.uid_map; ga.value = cur.gid_map;
      var upd = function () { set({ uid_map: ua.value, gid_map: ga.value }); };
      ua.addEventListener('input', upd); ga.addEventListener('input', upd);
      ctrl = h('div', { class: 'lx-userns' }, h('small', null, 'uid_map (une ligne : dedans hôte nombre)'), ua, h('small', null, 'gid_map'), ga);
    } else if (champ === 'acl') {
      ctrl = h('textarea', { class: 'lx-in mono', id: id, rows: 3, spellcheck: 'false', placeholder: 'user:bob:r--' });
      ctrl.value = cur; ctrl.addEventListener('input', function () { set(ctrl.value); });
    } else {
      ctrl = h('input', { class: 'lx-in mono', id: id, value: cur, autocomplete: 'off', spellcheck: 'false', placeholder: g === 'liste' || g === 'caps' ? 'valeurs séparées par des virgules' : '' });
      ctrl.addEventListener('input', function () { set(ctrl.value); });
    }
    var f = h('div', { class: 'lx-ed-f', 'data-cible': cible, 'data-champ': champ }, lab, ctrl);
    f.ctrl = ctrl;
    return f;
  }
  function editeurModifs(ctx, titre, regles, onChange) {
    if (!regles.length) return null;
    var p = section(titre || 'Ce que tu peux modifier', 'lx-edit');
    regles.forEach(function (r) {
      var cible = String(r.cible);
      var grp = h('div', { class: 'lx-ed-g' }, h('div', { class: 'lx-ed-t' }, h('code', null, cible)));
      arr(r.champs || []).forEach(function (ch) { grp.appendChild(champEditor(ctx, cible, ch, { onChange: onChange })); });
      p.body.appendChild(grp);
    });
    return p;
  }

  /* Console de commandes (arbre-fs, ressources, systemd) : chaque ligne est passée au moteur,
   * qui la refuse si l'exercice ne la permet pas ; on affiche ce qu'il répond. */
  function consoleCmd(ctx, o) {
    var p = section(o.titre || 'Console', 'lx-console');
    var permises = core.commandesPermises(ctx.ex) || [];
    p.body.appendChild(h('p', { class: 'lx-note' }, 'Commandes permises : ', permises.length ? permises.map(function (c) { return h('code', { class: 'lx-chip' }, c); }) : 'aucune'));
    var out = h('div', { class: 'lx-term lx-term-out', role: 'log', 'aria-label': 'Sortie de la console', tabindex: '0' });
    var id = nid('cmd');
    var input = h('input', { class: 'lx-in mono lx-prompt', id: id, autocomplete: 'off', spellcheck: 'false', placeholder: o.placeholder || 'commande', 'aria-label': 'Commande' });
    var hist = -1;
    function redraw() {
      clear(out);
      var rows = o.sorties ? o.sorties() : [];
      if (!arr(ctx.etat.commandes).length && !rows.length) out.appendChild(h('span', { class: 'lx-dim' }, '# Tape une commande puis Entrée. Elle est rejouée à chaque vérification, dans l\'ordre.'));
      rows.forEach(function (r, i) {
        var line = h('div', { class: 'lx-tl' + (r.scenario ? ' scen' : '') },
          h('span', { class: 'lx-ps' }, r.scenario ? '(scénario) # ' : '# '), r.ligne,
          r.scenario ? null : h('button', { type: 'button', class: 'lx-x', 'aria-label': 'Retirer la commande ' + r.ligne, onclick: function () { ctx.etat.commandes.splice(r.index, 1); persist(ctx); redraw(); if (o.onChange) o.onChange(); } }, '×'));
        out.appendChild(line);
        arr(r.lignes).forEach(function (l) { out.appendChild(h('div', { class: 'lx-to' }, l)); });
        if (r.refus) out.appendChild(h('div', { class: 'lx-to bad' }, r.refus));
      });
      out.scrollTop = out.scrollHeight;
    }
    function run() {
      var l = trim(input.value);
      if (!l) return;
      ctx.etat.commandes = arr(ctx.etat.commandes).concat([l]);
      var refus = o.essayer ? o.essayer(ctx.etat.commandes.length - 1) : null;
      if (refus) { ctx.etat.commandes.pop(); ctx.dernierRefus = { ligne: l, texte: refus }; }
      else ctx.dernierRefus = null;
      persist(ctx);
      input.value = ''; hist = -1;
      redraw();
      if (ctx.dernierRefus) out.appendChild(h('div', { class: 'lx-tl' }, h('span', { class: 'lx-ps' }, '# '), l)), out.appendChild(h('div', { class: 'lx-to bad' }, refus));
      if (o.onChange) o.onChange();
    }
    input.addEventListener('keydown', function (e) {
      var c = arr(ctx.etat.commandes);
      if (e.key === 'Enter') { e.preventDefault(); run(); }
      else if (e.key === 'ArrowUp' && c.length) { e.preventDefault(); hist = hist < 0 ? c.length - 1 : Math.max(0, hist - 1); input.value = c[hist]; }
      else if (e.key === 'ArrowDown' && hist >= 0) { e.preventDefault(); hist++; input.value = hist < c.length ? c[hist] : ''; if (hist >= c.length) hist = -1; }
    });
    p.body.appendChild(out);
    p.body.appendChild(h('div', { class: 'lx-cmdrow' }, h('label', { class: 'lx-k', for: id }, '$'), input, h('button', { type: 'button', class: 'lx-btn small', onclick: run }, 'Entrée')));
    p.redraw = redraw;
    redraw();
    return p;
  }

  /* Champs de prédiction (tout type) : texte, nombre, octal (grille), choix, oui/non, errno. */
  function workChamps(ctx, into, avecTitre) {
    var ex = ctx.ex, rows = {};
    var box = h('div', { class: 'lx-fields' });
    core.champs(ex).forEach(function (c) {
      var id = nid('c'), msg = h('p', { class: 'lx-field-m', id: id + '-m', 'aria-live': 'polite' });
      var val = ctx.etat.reponses[c.id] !== undefined ? String(ctx.etat.reponses[c.id]) : '';
      var s = core.saisieDe(c), ctrl, extra = null;
      var set = function (v) { ctx.etat.reponses[c.id] = v; persist(ctx); row.classList.remove('bad', 'ok', 'vide'); msg.textContent = ''; };
      if (s === 'choix' || s === 'ouinon') {
        var opts = s === 'ouinon' ? [{ valeur: 'oui', libelle: 'oui' }, { valeur: 'non', libelle: 'non' }] : (core.choixDe(c) || []);
        if (opts.length <= 4) {
          ctrl = h('div', { class: 'lx-seg', role: 'radiogroup', 'aria-labelledby': id + '-l' });
          opts.forEach(function (op) {
            var b = h('button', { type: 'button', role: 'radio', 'aria-checked': val === op.valeur ? 'true' : 'false', class: val === op.valeur ? 'on' : '' }, op.libelle);
            b.addEventListener('click', function () {
              Array.prototype.forEach.call(ctrl.children, function (x) { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); });
              b.classList.add('on'); b.setAttribute('aria-checked', 'true'); set(op.valeur);
            });
            ctrl.appendChild(b);
          });
        } else {
          ctrl = h('select', { id: id, 'aria-describedby': id + '-m' }, h('option', { value: '' }, '— choisir —'), opts.map(function (op) { return h('option', { value: op.valeur, selected: val === op.valeur }, op.libelle); }));
          ctrl.addEventListener('change', function () { set(ctrl.value); });
        }
      } else if (s === 'errno') {
        ctrl = h('select', { id: id, 'aria-describedby': id + '-m' }, h('option', { value: '' }, '— choisir —'), core.ERRNOS.map(function (e) { return h('option', { value: e, selected: val === e }, e === 'ok' ? 'ok (accès accordé)' : e); }));
        ctrl.addEventListener('change', function () { set(ctrl.value); });
      } else if (s === 'octal') {
        extra = modeEditor({ id: id, valeur: val, label: c.libelle || c.id, onChange: set });
        ctrl = extra;
      } else {
        ctrl = h('input', { class: 'lx-in', id: id, value: val, autocomplete: 'off', spellcheck: 'false', inputmode: s === 'nombre' ? 'decimal' : null, placeholder: c.aide || '', 'aria-describedby': id + '-m' });
        ctrl.addEventListener('input', function () { set(ctrl.value); });
        ctrl.addEventListener('keydown', function (e) { if (e.key === 'Enter') verifier(ctx); });
      }
      var row = h('div', { class: 'lx-field', 'data-champ': c.id },
        h('label', { class: 'lx-field-l', id: id + '-l', for: s === 'choix' || s === 'ouinon' ? null : id }, inline(c.libelle || c.id)),
        h('div', { class: 'lx-field-c' }, c.visuel ? visuels(c.visuel) : null, ctrl, msg));
      rows[c.id] = { row: row, msg: msg, editor: extra };
      box.appendChild(row);
    });
    if (!core.champs(ex).length) return;
    if (avecTitre) { var p = section('Tes prédictions', 'lx-predp'); p.body.appendChild(box); into.appendChild(p); ctx.els.work.appendChild(into); }
    else into.appendChild(box);
    var lastV = null;
    function marquer(v, niveau) {
      Object.keys(rows).forEach(function (k) {
        var r = rows[k], o = core.objectifChamp(v, k);
        r.row.classList.remove('bad', 'ok', 'vide');
        if (!o) return;
        var d = o.diagnostic;
        if (o.ok) { r.row.classList.add('ok'); r.msg.textContent = ''; r.msg.appendChild(h('span', { class: 'okt' }, '✓ juste')); }
        else if (d && d.code === 'CALC_VIDE') { r.row.classList.add('vide'); r.msg.textContent = ''; r.msg.appendChild(h('span', { class: 'badt' }, '○ champ à remplir')); }
        else { r.row.classList.add('bad'); r.msg.textContent = ''; r.msg.appendChild(h('span', { class: 'badt' }, '✗ ' + (d ? d.titre : 'faux'))); }
        if (r.editor && !o.ok) {
          /* Bits faux : la classe en cause d'abord, le bit lui-même à partir du deuxième indice. */
          var bits = arr(o.bits);
          var blocs = {};
          bits.forEach(function (b) { blocs[/^(setuid|setgid|sticky)$/.test(b) ? 'spe' : b.charAt(0)] = 1; });
          r.editor.refresh({ blocsBad: Object.keys(blocs), bad: niveau >= 2 ? bits : [] });
        } else if (r.editor) r.editor.refresh({ blocsBad: [], bad: [] });
      });
    }
    on(ctx, 'onVerdict', function (v) { lastV = v; marquer(v, ctx.hints || 0); });
    on(ctx, 'onHint', function (n) { if (lastV) marquer(lastV, n); });
  }

  /* Figures « visuel » : grille de bits en lecture seule ({grille: "0755", libelle, type}). */
  function visuels(vz) {
    var box = h('div', { class: 'lx-visuel' });
    arr(vz).forEach(function (v) {
      if (!isObj(v) || v.grille === undefined) return;
      box.appendChild(h('figure', { class: 'lx-fig' }, modeGrid({ mode: String(v.grille), type: v.type || 'f', label: v.libelle || 'mode ' + v.grille }), v.libelle ? h('figcaption', null, v.libelle) : null));
    });
    return box.childNodes.length ? box : null;
  }

  /* =========================================================================
   * Les neuf types
   * ========================================================================= */
  var WORK = {};

  /* ---- calcul ---- */
  WORK.calcul = function (ctx) {
    var v = visuels(ctx.ex.visuel);
    if (v) ctx.els.work.appendChild(v);
    workChamps(ctx, ctx.els.work, false);
  };

  /* ---- ordre ---- */
  WORK.ordre = function (ctx) {
    var ex = ctx.ex, byId = {};
    arr(ex.elements).forEach(function (e) { var o = isObj(e) ? e : { id: e, libelle: e }; byId[String(o.id)] = o; });
    var rendu = ex.rendu || 'liste';
    var list = h('ol', { class: 'lx-order r-' + rendu, 'aria-label': 'Éléments à ranger. Espace pour saisir un élément, flèches pour le déplacer.' });
    var bad = {}, grabbed = -1;
    function move(from, to) {
      if (to < 0 || to >= ctx.etat.ordre.length) return;
      var x = ctx.etat.ordre.splice(from, 1)[0];
      ctx.etat.ordre.splice(to, 0, x);
      bad = {};
      persist(ctx); draw();
      var li = list.children[to]; if (li) li.focus();
    }
    function draw() {
      clear(list);
      ctx.etat.ordre.forEach(function (id, i) {
        var e = byId[id] || { libelle: id };
        var li = h('li', { class: 'lx-oi' + (bad[i + 1] ? ' bad' : '') + (grabbed === i ? ' grab' : ''), tabindex: '0', 'aria-label': (i + 1) + '. ' + e.libelle + (bad[i + 1] ? ', mal placé' : '') + (grabbed === i ? ', saisi' : ''), 'aria-grabbed': grabbed === i ? 'true' : 'false' },
          h('span', { class: 'lx-oi-n' }, String(i + 1)),
          h('span', { class: 'lx-oi-t' }, inline(e.libelle), e.detail ? h('small', null, e.detail) : null),
          bad[i + 1] ? h('span', { class: 'lx-oi-x' }, 'mal placé') : null,
          h('span', { class: 'lx-oi-b' },
            h('button', { type: 'button', class: 'lx-mini', tabindex: '-1', 'aria-label': 'Monter ' + e.libelle, disabled: i === 0, onclick: function (ev) { ev.stopPropagation(); move(i, i - 1); } }, rendu === 'frise' ? '←' : '↑'),
            h('button', { type: 'button', class: 'lx-mini', tabindex: '-1', 'aria-label': 'Descendre ' + e.libelle, disabled: i === ctx.etat.ordre.length - 1, onclick: function (ev) { ev.stopPropagation(); move(i, i + 1); } }, rendu === 'frise' ? '→' : '↓')));
        li.addEventListener('keydown', function (ev) {
          if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); grabbed = grabbed === i ? -1 : i; draw(); list.children[i].focus(); }
          else if ((ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') && i > 0) { ev.preventDefault(); if (grabbed === i) { grabbed = i - 1; move(i, i - 1); } else list.children[i - 1].focus(); }
          else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowRight') && i < ctx.etat.ordre.length - 1) { ev.preventDefault(); if (grabbed === i) { grabbed = i + 1; move(i, i + 1); } else list.children[i + 1].focus(); }
        });
        list.appendChild(li);
      });
    }
    ctx.els.work.appendChild(h('p', { class: 'lx-order-top' }, rendu === 'pile' ? 'haut de la pile' : rendu === 'frise' ? 'du premier au dernier →' : 'premier'));
    ctx.els.work.appendChild(list);
    on(ctx, 'onVerdict', function (v) { bad = {}; var d = v.diagnostic; if (d && d.ou && d.ou.rangs) arr(d.ou.rangs).forEach(function (r) { bad[r] = 1; }); draw(); });
    draw();
  };

  /* ---- arbre-fs : arbre, chemin animé, grille de bits, acteurs, montages ---- */
  function systemeCourant(ctx) {
    var ex = ctx.ex, s = clone(core.systemeDe(ex));
    var mods = core.modifsChamps(ex, ctx.etat.modifs);
    Object.keys(mods).forEach(function (cible) {
      if (/^(acteur|utilisateur|montage|processus|cgroup|tmpfs):|^(sysctl|machine)$/.test(cible)) return;
      var e = arr(s.arbre).filter(function (x) { return x.chemin === cible; })[0];
      if (!e) return;
      Object.keys(mods[cible]).forEach(function (ch) {
        var v = mods[cible][ch];
        if (ch === 'mode' && !/^[0-7]{3,4}$/.test(String(v))) { try { var r = LS.mode.chmod(LS.mode.lire(e.mode || (e.type === 'd' ? '0755' : '0644')), String(v), e.type === 'd', 0); if (!isNaN(r)) v = octal4(r); else return; } catch (er) { return; } }
        e[ch] = v;
      });
    });
    return s;
  }
  function dessinArbre(ctx, sys, o) {
    o = o || {};
    var rows = {}, tbl = h('div', { class: 'lx-tree', role: 'tree', 'aria-label': 'Arbre des fichiers' });
    var montages = {};
    arr(sys.mounts).forEach(function (m) { montages[m.point] = m; });
    function walk(ino, chemin, nom, prof) {
      var n = sys.inodes[ino];
      if (!n) return;
      var sym = ''; try { sym = LS.mode.symbolique(n.mode, n.type); } catch (e) { sym = ''; }
      if (n.acl && n.acl.length) sym += '+';
      var mt = montages[chemin];
      var row = h('div', { class: 'lx-tr', role: 'treeitem', 'aria-level': String(prof + 1), tabindex: '-1', 'data-path': chemin, style: '--d:' + prof },
        h('span', { class: 'lx-tr-m' }, sym),
        h('span', { class: 'lx-tr-o' }, LS.fs.nomUid(sys, n.uid) + ':' + LS.fs.nomGid(sys, n.gid)),
        h('span', { class: 'lx-tr-n t-' + n.type }, nom + (n.type === 'd' && chemin !== '/' ? '/' : ''),
          n.type === 'l' ? h('span', { class: 'lx-tr-l' }, ' → ' + n.cible) : null,
          n.attributs && n.attributs.length ? h('span', { class: 'lx-tag' }, n.attributs.join('')) : null,
          n.capabilities ? h('span', { class: 'lx-tag' }, String(n.capabilities)) : null,
          n.nlink > 1 && n.type === 'f' ? h('span', { class: 'lx-tag' }, n.nlink + ' liens') : null,
          mt && chemin !== '/' ? h('span', { class: 'lx-tag mnt' }, mt.fs + ' ' + arr(mt.options).join(',')) : null));
      row.addEventListener('click', function () { if (o.onSelect) o.onSelect(chemin, n); });
      rows[chemin] = row;
      tbl.appendChild(row);
      if (n.entrees) Object.keys(n.entrees).sort().forEach(function (k) { walk(n.entrees[k], (chemin === '/' ? '' : chemin) + '/' + k, k, prof + 1); });
    }
    walk(sys.racine, '/', '/', 0);
    tbl.rows = rows;
    return tbl;
  }
  WORK['arbre-fs'] = function (ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var grid = h('div', { class: 'lx-split' });
    var left = h('div', { class: 'lx-col' }), right = h('div', { class: 'lx-col' });
    grid.appendChild(left); grid.appendChild(right);
    work.appendChild(grid);
    var pArbre = section('Arbre des fichiers', 'lx-fsp');
    var pInode = section('Inode sélectionné', 'lx-inode');
    left.appendChild(pArbre);
    var tree = null, sel = null, hl = null, sys = null;
    function inodeDe(chemin) { try { var r = LS.fs.resoudre(sys, LS.fs.credRoot(), chemin, { suivre: false }); return r.ok ? sys.inodes[r.ino] : null; } catch (e) { return null; } }
    function drawInode() {
      clear(pInode.body);
      if (!sel) { pInode.body.appendChild(h('p', { class: 'lx-note' }, 'Choisis un fichier dans l\'arbre pour voir ses bits.')); return; }
      var n = inodeDe(sel);
      if (!n) return;
      var hlc = hl ? (hl.composantChemin || hl.chemin) : null;
      var bloc = hl && hlc === sel && hl.classe ? BLOC_DE_CLASSE[hl.classe] || (/^acl/.test(hl.classe) ? 'g' : null) : null;
      pInode.body.appendChild(h('p', { class: 'lx-inode-h' }, h('code', null, sel), ' ', h('small', null, 'inode ' + n.ino + ' · ' + LS.fs.nomUid(sys, n.uid) + ':' + LS.fs.nomGid(sys, n.gid) + ' · ' + plural(n.nlink, 'lien'))));
      pInode.body.appendChild(modeGrid({ mode: n.mode, type: n.type, label: 'bits de ' + sel, classe: bloc, blocsBad: bloc ? [bloc] : [] }));
      if (bloc) pInode.body.appendChild(h('p', { class: 'lx-note' }, 'Encadrée : la classe que le noyau a appliquée (' + (CLASSE_LIB[hl.classe] || hl.classe) + ').'));
      if (n.acl && n.acl.length) pInode.body.appendChild(h('p', { class: 'lx-note' }, 'ACL : ', n.acl.map(function (a) { return h('code', { class: 'lx-chip' }, typeof a === 'string' ? a : JSON.stringify(a)); })));
    }
    function marquerChemin(etapes, k, classes) {
      if (!tree) return;
      Object.keys(tree.rows).forEach(function (p) { tree.rows[p].classList.remove('ok', 'bad', 'dim', 'cur'); });
      arr(etapes).forEach(function (e, i) {
        var r = tree.rows[e.chemin];
        if (!r) return;
        if (k !== undefined && i > k) return;
        r.classList.add(e.decision === 'refus' ? 'bad' : 'ok');
      });
      if (classes) Object.keys(tree.rows).forEach(function (p) { if (!tree.rows[p].classList.contains('ok') && !tree.rows[p].classList.contains('bad')) tree.rows[p].classList.add('dim'); });
    }
    function draw() {
      sys = LS.fs.construire(systemeCourant(ctx));
      tree = dessinArbre(ctx, sys, { onSelect: function (p) { sel = p; Object.keys(tree.rows).forEach(function (q) { tree.rows[q].classList.toggle('sel', q === p); tree.rows[q].setAttribute('aria-selected', q === p ? 'true' : 'false'); }); drawInode(); } });
      clear(pArbre.body).appendChild(tree);
      if (arr(sys.mounts).length > 1) pArbre.body.appendChild(h('ul', { class: 'lx-mounts', 'aria-label': 'Montages' }, arr(sys.mounts).map(function (m) {
        return h('li', { 'data-point': m.point, class: hl && hl.point === m.point ? 'bad' : '' }, h('code', null, m.point), ' ', m.fs, ' ', arr(m.options).map(function (op) { return h('span', { class: 'lx-tag' + (hl && hl.point === m.point && hl.option === op ? ' bad' : '') }, op); }));
      })));
      if (arr(sys.procs).length) pArbre.body.appendChild(h('ul', { class: 'lx-mounts', 'aria-label': 'Processus qui tiennent des fichiers' }, arr(sys.procs).map(function (p) {
        return h('li', null, h('code', null, 'PID ' + p.pid), ' ', p.comm || '', ' ', arr(p.fds).map(function (f) { return h('span', { class: 'lx-tag' }, 'fd ' + f.fd + ' → ' + (f.chemin || f.cible || '?') + (f.supprime ? ' (deleted)' : '')); }));
      })));
      drawInode();
    }
    /* Acteurs */
    var acteurs = arr(ex.acteurs);
    if (acteurs.length) {
      var pa = section('Qui agit', 'lx-acteurs');
      pa.body.appendChild(h('ul', { class: 'lx-acts' }, acteurs.map(function (a) {
        var u = (core.systemeDe(ex).utilisateurs || []).filter(function (x) { return x.nom === a.utilisateur; })[0];
        return h('li', null, h('b', null, a.id), ' ', h('small', null, 'utilisateur ' + a.utilisateur + (u && u.groupes ? ' · groupes ' + (arr(u.groupes).join(', ') || 'aucun') : '') + (a.umask ? ' · umask ' + a.umask : '') + (a.capabilities ? ' · capabilities ' + (Array.isArray(a.capabilities) ? a.capabilities.join(',') || 'aucune' : a.capabilities) : '') + (a.groupes_session ? ' · session ouverte avec ' + (arr(a.groupes_session).join(', ') || 'aucun groupe') : '') + (a.userns ? ' · user namespace' : '')));
      })));
      right.appendChild(pa);
    }
    right.appendChild(pInode);
    var ed = editeurModifs(ctx, 'Ce que tu peux modifier', core.reglesFs(ex), function () { hl = null; draw(); });
    if (ed) right.appendChild(ed);
    if (core.commandesPermises(ex)) {
      var cons = consoleCmd(ctx, {
        titre: 'Console (' + (ex.console || 'root') + ')',
        essayer: function () { var v = core.evaluer(ctx.mod.id, ex, ctx.etat); var d = v.diagnostic; return d && (d.code === 'OBJ_MODIF_INTERDITE' || d.code === 'FS_OPERATION_INCONNUE' || d.code === 'EX_FORME') ? d.constat : null; },
        sorties: function () {
          var v = core.evaluer(ctx.mod.id, ex, ctx.etat);
          return arr(ctx.etat.commandes).map(function (l, i) { var j = arr(v.journal)[i]; return { ligne: l, index: i, lignes: j ? j.sortie : [] }; });
        },
        onChange: function () { hl = null; draw(); }
      });
      right.appendChild(cons);
    }
    ctx.rejouer = function (o) {
      var et = arr(o.detail && o.detail.etapes);
      ctx.timers.forEach(clearTimeout); ctx.timers = [];
      if (reduceMotion) { marquerChemin(et, undefined, true); return; }
      et.forEach(function (e, i) { ctx.timers.push(setTimeout(function () { marquerChemin(et, i, true); var r = tree.rows[e.chemin]; if (r) r.classList.add('cur'); }, 420 * i)); });
    };
    on(ctx, 'onVerdict', function (v) {
      draw();
      var d = v.diagnostic, ou = (d && d.ou) || {};
      hl = ou;
      var obj = arr(v.objectifs).filter(function (o) { return !o.ok && o.detail && o.detail.etapes && o.diagnostic === d; })[0] || arr(v.objectifs).filter(function (o) { return !o.ok && o.detail && o.detail.etapes; })[0];
      if (ou.genre === 'chemin' && ou.composantChemin) sel = ou.composantChemin;
      else if (ou.chemin && tree.rows[ou.chemin]) sel = ou.chemin;
      draw();
      if (obj) ctx.rejouer(obj);
      else if (ou.genre === 'chemin' && tree.rows[ou.composantChemin || ou.chemin]) tree.rows[ou.composantChemin || ou.chemin].classList.add('bad');
      else if (ou.genre === 'inode' && tree.rows[ou.chemin]) tree.rows[ou.chemin].classList.add('bad');
      Array.prototype.forEach.call(right.querySelectorAll('.lx-ed-f'), function (f) { f.classList.toggle('fault', !!(ou.chemin && f.getAttribute('data-cible') === (ou.composantChemin || ou.chemin))); });
    });
    draw();
  };

  /* ---- processus : programme, arbre des processus, descripteurs, frise ---- */
  var ETAT_LIB = { R: 'exécutable', S: 'sommeil', D: 'ininterruptible', T: 'arrêté', Z: 'zombie', disparu: 'disparu' };
  function signauxNoms() { try { return Object.keys(LS.signaux.table).map(function (s) { return s.replace(/^SIG/, ''); }); } catch (e) { return ['TERM', 'KILL', 'INT', 'HUP', 'STOP', 'CONT', 'USR1', 'CHLD', 'PIPE']; } }
  function formAction(ctx, palette, initial, onOk, onCancel, avecPid) {
    var f = h('form', { class: 'lx-af' });
    var st = { action: initial ? initial.action : palette[0], champs: clone(initial || {}) };
    var pidIn = avecPid ? h('input', { class: 'lx-in mono small', value: initial && initial.pid !== undefined ? initial.pid : '', inputmode: 'numeric', 'aria-label': 'PID qui agit', placeholder: 'PID' }) : null;
    var tIn = h('input', { class: 'lx-in mono small', value: initial && initial.t !== undefined ? initial.t : '', inputmode: 'numeric', 'aria-label': 'instant t', placeholder: 't' });
    var sel = h('select', { 'aria-label': 'action' }, palette.map(function (a) { return h('option', { value: a, selected: a === st.action }, a); }));
    var fields = h('span', { class: 'lx-af-f' });
    function drawFields() {
      clear(fields);
      (core.ACTIONS[st.action] || []).forEach(function (fd) {
        var v = st.champs[fd[0]], el;
        if (fd[1] === 'bool') { el = h('input', { type: 'checkbox', checked: !!v, onchange: function () { st.champs[fd[0]] = el.checked; } }); fields.appendChild(h('label', { class: 'lx-chk' }, el, fd[0])); return; }
        if (fd[1] === 'signal') el = h('select', { 'aria-label': fd[0] }, h('option', { value: '' }, 'signal'), signauxNoms().map(function (s) { return h('option', { value: s, selected: String(v || '').replace(/^SIG/, '') === s }, s); }));
        else if (fd[1] === 'disp') el = h('select', { 'aria-label': fd[0] }, ['defaut', 'ignore', 'gestionnaire'].map(function (s) { return h('option', { value: s, selected: v === s }, s); }));
        else if (fd[1] === 'omode') el = h('select', { 'aria-label': fd[0] }, ['r', 'w', 'a'].map(function (s) { return h('option', { value: s, selected: v === s }, s); }));
        else el = h('input', { class: 'lx-in mono small', value: v === undefined ? '' : (Array.isArray(v) ? v.join(',') : v), placeholder: fd[0], 'aria-label': fd[0] });
        el.addEventListener('input', function () { st.champs[fd[0]] = el.value; });
        el.addEventListener('change', function () { st.champs[fd[0]] = el.value; });
        if (fd[1] === 'disp' || fd[1] === 'omode') st.champs[fd[0]] = st.champs[fd[0]] || el.value;
        fields.appendChild(el);
      });
    }
    sel.addEventListener('change', function () { st.action = sel.value; drawFields(); });
    f.appendChild(h('span', { class: 'lx-af-r' }, pidIn ? h('label', null, h('small', null, 'PID'), pidIn) : null, h('label', null, h('small', null, 't'), tIn), h('label', null, h('small', null, 'action'), sel)));
    f.appendChild(fields);
    f.appendChild(h('span', { class: 'lx-af-b' }, h('button', { type: 'submit', class: 'lx-btn small primary' }, 'OK'), onCancel ? h('button', { type: 'button', class: 'lx-btn small ghost', onclick: onCancel }, 'Annuler') : null));
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var a = core.lireAction(st.action, st.champs);
      /* Champs que le formulaire ne montre pas (fichier d'un exec, fds d'un lance…) : gardés. */
      if (initial && initial.action === st.action) Object.keys(initial).forEach(function (k) {
        if (['t', 'pid', 'action', 'rang'].indexOf(k) < 0 && a[k] === undefined && !(core.ACTIONS[st.action] || []).some(function (f) { return f[0] === k; })) a[k] = clone(initial[k]);
      });
      if (trim(tIn.value) !== '') a.t = Number(tIn.value);
      if (pidIn) { if (!/^\d+$/.test(trim(pidIn.value))) { pidIn.setAttribute('aria-invalid', 'true'); pidIn.focus(); return; } a.pid = Number(pidIn.value); }
      if (a.t === undefined || isNaN(a.t)) { tIn.setAttribute('aria-invalid', 'true'); tIn.focus(); return; }
      onOk(a);
    });
    drawFields();
    return f;
  }
  WORK.processus = function (ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var mod = isObj(ex.modifiable) ? ex.modifiable : {};
    var rangsMod = arr(mod.programme).map(Number);
    var palette = mod.actions ? arr(mod.actions) : Object.keys(core.ACTIONS);
    var peutAjouter = !!(mod.ajouts || mod.actions);
    var pProg = section('Le programme', 'lx-prog-p');
    var pTree = section('Processus à l\'instant t', 'lx-ptree');
    var pFd = section('Descripteurs', 'lx-fds');
    var pFrise = section('Frise des événements', 'lx-frise-p');
    work.appendChild(pProg);
    var grid = h('div', { class: 'lx-split' }, h('div', { class: 'lx-col' }, pTree), h('div', { class: 'lx-col' }, pFd));
    work.appendChild(grid);
    work.appendChild(pFrise);
    var trace = null, t = 0, selPid = null, hl = {}, editing = null;
    function scenario() { try { return LS.exercise.scenario(ex, core.reponseDe(ex, ctx.etat)); } catch (e) { return null; } }
    function simuler() { try { var sc = scenario(); trace = sc ? LS.proc.simuler(sc) : null; } catch (e) { trace = null; } }
    function drawProg() {
      clear(pProg.body);
      var tbl = h('table', { class: 'lx-tbl lx-progt' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, '#'), h('th', { scope: 'col' }, 't'), h('th', { scope: 'col' }, 'PID'), h('th', { scope: 'col' }, 'action'), h('th', { scope: 'col' }, h('span', { class: 'lx-sr' }, 'modifier')))));
      var tb = h('tbody');
      arr(ex.programme).forEach(function (a, i) {
        var rang = i + 1, m = ctx.etat.programme[rang];
        var act = m === undefined ? a : m;
        var editable = rangsMod.indexOf(rang) >= 0;
        var tr = h('tr', { class: (m !== undefined ? 'chg' : '') + (act === null ? ' del' : '') + (hl.action === rang ? ' bad' : '') + (trace && t >= (act ? act.t : a.t) ? ' past' : '') },
          h('td', null, String(rang)), h('td', null, String((act || a).t)), h('td', null, String((act || a).pid)),
          h('td', null, h('code', null, core.resumeAction(act))),
          h('td', null, editable ? [
            h('button', { type: 'button', class: 'lx-mini', onclick: function () { editing = rang; drawProg(); }, 'aria-label': 'Modifier la ligne ' + rang }, 'modifier'),
            act !== null ? h('button', { type: 'button', class: 'lx-mini del', onclick: function () { ctx.etat.programme[rang] = null; changed(); }, 'aria-label': 'Supprimer la ligne ' + rang }, '×') : null,
            m !== undefined ? h('button', { type: 'button', class: 'lx-mini', onclick: function () { delete ctx.etat.programme[rang]; changed(); }, 'aria-label': 'Rétablir la ligne ' + rang }, '↺') : null] : null));
        tb.appendChild(tr);
        if (editing === rang) tb.appendChild(h('tr', null, h('td', { colspan: '5' }, formAction(ctx, palette, Object.assign({}, act || a), function (na) { na.pid = (act || a).pid; ctx.etat.programme[rang] = na; editing = null; changed(); }, function () { editing = null; drawProg(); }, false))));
      });
      arr(ctx.etat.ajouts).forEach(function (a, i) {
        tb.appendChild(h('tr', { class: 'add' + (trace && t >= a.t ? ' past' : '') }, h('td', null, '+'), h('td', null, String(a.t)), h('td', null, String(a.pid)), h('td', null, h('code', null, core.resumeAction(a))),
          h('td', null, h('button', { type: 'button', class: 'lx-mini del', onclick: function () { ctx.etat.ajouts.splice(i, 1); changed(); }, 'aria-label': 'Retirer la ligne ajoutée' }, '×'))));
      });
      tbl.appendChild(tb);
      pProg.body.appendChild(h('div', { class: 'lx-scroll' }, tbl));
      if (arr(ex.evenements).length) pProg.body.appendChild(h('p', { class: 'lx-note' }, 'Événements extérieurs : ', arr(ex.evenements).map(function (e) { return h('span', { class: 'lx-tag' }, 't=' + e.t + ' ' + (e.touche ? e.touche + ' sur ' + e.terminal : JSON.stringify(e))); })));
      if (peutAjouter) {
        var btn = h('button', { type: 'button', class: 'lx-mini add' }, '+ ajouter une action');
        var holder = h('div');
        btn.addEventListener('click', function () { clear(holder).appendChild(formAction(ctx, palette, null, function (a) { ctx.etat.ajouts.push(a); changed(); }, function () { clear(holder); }, true)); });
        pProg.body.appendChild(btn); pProg.body.appendChild(holder);
        pProg.body.appendChild(h('p', { class: 'lx-note' }, 'Actions permises : ', palette.map(function (a) { return h('code', { class: 'lx-chip' }, a); })));
      }
    }
    function snap() { try { return trace ? LS.proc.a(trace, t) : {}; } catch (e) { return {}; } }
    function drawTree() {
      clear(pTree.body);
      if (!trace) { pTree.body.appendChild(h('p', { class: 'lx-err' }, 'Le moteur n\'a pas pu rejouer ce programme.')); return; }
      var s = snap(), pids = Object.keys(s).map(Number).sort(function (a, b) { return a - b; });
      var enfants = {}, racines = [];
      pids.forEach(function (p) { var pp = s[p].ppid; if (s[pp] && pp !== p) (enfants[pp] = enfants[pp] || []).push(p); else racines.push(p); });
      var ul = h('ul', { class: 'lx-pt', role: 'tree', 'aria-label': 'Arbre des processus à t = ' + t });
      function node(p, prof) {
        var x = s[p];
        var li = h('li', { role: 'treeitem', 'aria-level': String(prof + 1), class: 'lx-pn-' + (x.etat || '') + (selPid === p ? ' sel' : '') + (hl.pid === p ? ' bad' : ''), style: '--d:' + prof },
          h('button', { type: 'button', class: 'lx-pnode', 'aria-pressed': selPid === p ? 'true' : 'false', onclick: function () { selPid = p; drawTree(); drawFd(); } },
            h('span', { class: 'lx-pid' }, String(p)), h('span', { class: 'lx-comm' }, x.comm || '?'),
            h('span', { class: 'lx-state s-' + (x.etat || 'x'), title: ETAT_LIB[x.etat] || x.etat }, x.etat === 'disparu' ? '—' : x.etat),
            h('small', null, 'uid ' + x.uid + (x.euid !== x.uid ? ' euid ' + x.euid : '') + ' · pgid ' + x.pgid + ' · sid ' + x.sid + (x.tty ? ' · ' + x.tty : '') + (x.pendants && x.pendants.length ? ' · en attente ' + x.pendants.join(',') : '') + (x.masque && x.masque.length ? ' · masque ' + x.masque.join(',') : ''))));
        ul.appendChild(li);
        arr(enfants[p]).forEach(function (c) { node(c, prof + 1); });
      }
      racines.forEach(function (r) { node(r, 0); });
      pTree.body.appendChild(ul);
      pTree.body.appendChild(h('p', { class: 'lx-legend' }, ['R', 'S', 'D', 'T', 'Z'].map(function (k) { return h('span', null, h('span', { class: 'lx-state s-' + k }, k), ' ' + ETAT_LIB[k]); })));
    }
    function drawFd() {
      clear(pFd.body);
      var s = snap(), x = s[selPid];
      if (!x) { pFd.body.appendChild(h('p', { class: 'lx-note' }, 'Choisis un processus pour voir sa table des descripteurs.')); return; }
      pFd.body.appendChild(h('p', { class: 'lx-inode-h' }, 'PID ' + selPid + ' (' + (x.comm || '?') + ') à t = ' + t));
      var fds = Object.keys(x.fds || {}).map(Number).sort(function (a, b) { return a - b; });
      if (!fds.length) { pFd.body.appendChild(h('p', { class: 'lx-note' }, 'Aucun descripteur ouvert.')); return; }
      pFd.body.appendChild(h('ul', { class: 'lx-fdt', 'aria-label': 'Descripteurs du processus ' + selPid }, fds.map(function (n) {
        var f = x.fds[n], c = String(f.cible || '');
        var genre = /^pipe:/.test(c) ? 'tube' : /^socket/.test(c) ? 'socket' : c === 'terminal' ? 'tty' : 'fichier';
        return h('li', { class: 'g-' + genre + (hl.fd === n && (hl.pid === selPid || hl.pid === undefined) ? ' bad' : '') }, h('b', null, String(n)), h('span', { class: 'lx-arrow', 'aria-hidden': 'true' }, '→'), h('code', null, c), f.cloexec ? h('span', { class: 'lx-tag' }, 'close-on-exec') : null);
      })));
    }
    var player = { tid: null, stop: function () { if (player.tid) clearInterval(player.tid); player.tid = null; if (playBtn) playBtn.textContent = '▶'; } };
    ctx.player = player;
    var slider = null, playBtn = null, cap = null, frise = null;
    function drawFrise() {
      clear(pFrise.body);
      if (!trace) return;
      var duree = trace.duree || 0;
      slider = h('input', { type: 'range', min: '0', max: String(duree), value: String(t), step: '1', class: 'lx-range', 'aria-label': 'Instant t' });
      slider.addEventListener('input', function () { setT(+slider.value); });
      playBtn = h('button', { type: 'button', class: 'lx-btn small icon', 'aria-label': 'Lire la frise' }, '▶');
      playBtn.addEventListener('click', function () {
        if (player.tid) { player.stop(); return; }
        if (t >= duree) setT(0);
        playBtn.textContent = '❚❚';
        player.tid = setInterval(function () { if (t >= duree) { player.stop(); return; } setT(t + 1); }, reduceMotion ? 1200 : 800);
      });
      cap = h('p', { class: 'lx-cap', 'aria-live': 'polite' });
      frise = h('ol', { class: 'lx-frise', 'aria-label': 'Événements' });
      arr(trace.evenements).forEach(function (e) {
        frise.appendChild(h('li', { class: 'lx-fr e-' + e.type + (e.t <= t ? ' past' : '') + (e.t === t ? ' cur' : ''), 'data-t': String(e.t), tabindex: '0', onclick: function () { setT(e.t); }, onkeydown: function (ev) { if (ev.key === 'Enter') setT(e.t); } },
          h('span', { class: 'n' }, 't' + e.t), h('span', { class: 'ty' }, e.type), ' ', e.texte || ''));
      });
      pFrise.body.appendChild(h('div', { class: 'lx-ctrl' },
        h('button', { type: 'button', class: 'lx-btn small icon', 'aria-label': 'Instant précédent', onclick: function () { setT(Math.max(0, t - 1)); } }, '◀'), playBtn,
        h('button', { type: 'button', class: 'lx-btn small icon', 'aria-label': 'Instant suivant', onclick: function () { setT(Math.min(duree, t + 1)); } }, '▶▶'),
        slider, h('span', { class: 'lx-count' }, 't = ', h('b', { class: 'lx-tnow' }, String(t)), ' / ' + duree)));
      pFrise.body.appendChild(cap);
      pFrise.body.appendChild(frise);
      majCap();
    }
    function majCap() {
      if (!cap || !trace) return;
      var ev = arr(trace.evenements).filter(function (e) { return e.t === t; });
      cap.textContent = ev.length ? ev.map(function (e) { return e.texte; }).join(' · ') : 'Rien ne se passe à t = ' + t + '.';
      Array.prototype.forEach.call(frise.children, function (li) { var et = +li.getAttribute('data-t'); li.classList.toggle('past', et <= t); li.classList.toggle('cur', et === t); });
      var cur = frise.querySelector('.cur');
      if (cur && cur.scrollIntoView && !reduceMotion) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      var n = pFrise.body.querySelector('.lx-tnow'); if (n) n.textContent = String(t);
      if (slider) slider.value = String(t);
    }
    function setT(nt) { t = nt; drawTree(); drawFd(); majCap(); }
    function changed() { persist(ctx); hl = {}; simuler(); if (trace && t > trace.duree) t = trace.duree; drawProg(); drawTree(); drawFd(); drawFrise(); }
    on(ctx, 'onVerdict', function (v) {
      var d = v.diagnostic, ou = (d && d.ou) || {};
      hl = {};
      if (ou.genre === 'processus' || ou.genre === 'descripteur') { hl.pid = ou.pid; hl.fd = ou.fd; if (ou.pid !== undefined) selPid = ou.pid; }
      if (ou.action) hl.action = +ou.action;
      else if (/^action:/.test(ou.attribut || '')) hl.action = +ou.attribut.split(':')[1];
      if (v.trace) trace = v.trace;
      if (trace) t = trace.duree;
      drawProg(); drawTree(); drawFd(); drawFrise();
    });
    simuler();
    if (trace) { var p0 = Object.keys(LS.proc.a(trace, 0)).map(Number); selPid = p0.filter(function (p) { return p !== 1; })[0] || p0[0]; }
    drawProg(); drawTree(); drawFd(); drawFrise();
  };

  /* ---- redirections : la ligne, les étages, les descripteurs, le tube, les fichiers ---- */
  WORK.redirections = function (ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var id = nid('ligne');
    var input = h('input', { class: 'lx-in mono lx-ligne', id: id, value: ctx.etat.ligne, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Ligne de commande' });
    var acteur = isObj(ex.acteur) ? ex.acteur : { utilisateur: ex.acteur || 'root' };
    var pl = section('Ta ligne de commande', 'lx-line-p');
    pl.body.appendChild(h('div', { class: 'lx-cmdrow' }, h('label', { class: 'lx-ps', for: id }, (acteur.utilisateur || acteur.id || 'root') + '@labo:' + (acteur.cwd || '~') + '$'), input,
      h('button', { type: 'button', class: 'lx-btn small', onclick: function () { draw(null); } }, '▶ Exécuter')));
    pl.body.appendChild(h('p', { class: 'lx-note' }, 'Grammaire du simulateur : étages séparés par « | », redirections ', ['>', '>>', '<', 'n>&m', 'n>&-', '&>', '&>>'].map(function (x) { return h('code', { class: 'lx-chip' }, x); }), ' ; pas de « ; », « && » ni « & ». Commandes : ', arr((LS.shell && LS.shell.COMMANDES) ? Object.keys(LS.shell.COMMANDES) : []).concat(['sudo', 'sh -c']).join(', '), '.'));
    if (ex.pipefail) pl.body.appendChild(h('p', { class: 'lx-note' }, h('code', null, 'set -o pipefail'), ' est actif.'));
    work.appendChild(pl);
    var pv = section('Ce que fait le shell', 'lx-pipe-p');
    work.appendChild(pv);
    input.addEventListener('input', function () { ctx.etat.ligne = input.value; persist(ctx); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); draw(null); } });
    function draw(v) {
      v = v || core.evaluer(ctx.mod.id, ex, ctx.etat);
      var ou = v.diagnostic && v.verifie ? v.diagnostic.ou || {} : (v._ou || {});
      clear(pv.body);
      var sh = v.shell;
      if (!sh) { pv.body.appendChild(h('p', { class: 'lx-err' }, v.diagnostic ? v.diagnostic.constat : 'Ligne illisible.')); return; }
      var pipe = h('div', { class: 'lx-stages' });
      arr(sh.etages).forEach(function (e, i) {
        if (i) pipe.appendChild(h('div', { class: 'lx-tube', 'aria-hidden': 'true' }, h('span', null, '|'), h('small', null, 'tube')));
        var fds = Object.keys(e.fds || {}).map(Number).sort(function (a, b) { return a - b; });
        pipe.appendChild(h('div', { class: 'lx-stage' + (ou.etage === e.numero ? ' hot' : ''), role: 'group', 'aria-label': 'Étage ' + e.numero },
          h('div', { class: 'lx-stage-h' }, h('span', { class: 'lx-k' }, 'étage ' + e.numero), e.execPar ? h('small', null, 'exécuté par ' + e.execPar) : null),
          h('code', { class: 'lx-argv' }, arr(e.argv).join(' ')),
          arr(e.redirections).length ? h('ol', { class: 'lx-redirs', 'aria-label': 'Redirections, de gauche à droite' }, arr(e.redirections).map(function (r) {
            return h('li', { class: (r.ok ? 'ok' : 'bad') + (ou.etage === e.numero && ou.rang === r.rang ? ' hot' : '') }, h('small', null, String(r.rang)), h('code', null, r.jeton || r.op), r.ok ? ' → ' + (r.cible || '') : ' ✗ ' + (r.errno || ''));
          })) : null,
          h('ul', { class: 'lx-fdt', 'aria-label': 'Descripteurs après les redirections' }, fds.map(function (n) {
            var c = String(e.fds[n]);
            var g = /^pipe:/.test(c) ? 'tube' : c === 'terminal' ? 'tty' : c === '/dev/null' ? 'null' : 'fichier';
            return h('li', { class: 'g-' + g + (ou.etage === e.numero && ou.fd === n ? ' bad' : '') }, h('b', null, String(n)), h('span', { class: 'lx-arrow', 'aria-hidden': 'true' }, '→'), h('code', null, c));
          })),
          h('div', { class: 'lx-stage-f' }, h('span', { class: 'lx-chip' + (e.statut ? ' warn' : '') }, 'statut ' + (e.statut === null || e.statut === undefined ? '∞' : e.statut)), e.sigpipe ? h('span', { class: 'lx-chip bad' }, 'SIGPIPE') : null, e.sudo ? h('span', { class: 'lx-chip' }, 'sudo') : null)));
      });
      pv.body.appendChild(pipe);
      var out = h('div', { class: 'lx-split' });
      var files = sh.fichiers || {};
      out.appendChild(h('div', { class: 'lx-col' }, h('h4', { class: 'lx-h4' }, 'Terminal'), sh.terminal && sh.terminal.length ? h('pre', { class: 'lx-term' }, arr(sh.terminal).map(function (x) { return h('span', { class: x.flux === 'stderr' ? 'err' : '' }, x.texte); })) : h('p', { class: 'lx-note' }, 'Rien n\'arrive au terminal.')));
      out.appendChild(h('div', { class: 'lx-col' }, h('h4', { class: 'lx-h4' }, 'Fichiers écrits'), Object.keys(files).length ? Object.keys(files).map(function (p) { return h('div', { class: 'lx-file' }, h('code', null, p), h('pre', { class: 'lx-term' }, files[p] || '(vide)')); }) : h('p', { class: 'lx-note' }, 'Aucun fichier écrit.')));
      pv.body.appendChild(out);
      pv.body.appendChild(h('p', { class: 'lx-note' }, h('code', null, '$? = ' + sh.statut), ' ', h('code', null, 'PIPESTATUS = (' + arr(sh.pipestatus).join(' ') + ')')));
    }
    on(ctx, 'onVerdict', function (v) { v.verifie = true; draw(v); });
    draw(null);
  };

  /* ---- systemd : éditeur de fichiers, graphe, pile des drop-ins, chronogramme ---- */
  var TRAITS = {
    Wants: { cls: 'wants', lib: 'Wants= (tire, sans exiger)' }, Requires: { cls: 'requires', lib: 'Requires= (tire et exige)' },
    Requisite: { cls: 'requisite', lib: 'Requisite= (exige déjà actif)' }, BindsTo: { cls: 'bindsto', lib: 'BindsTo= (lié à la vie de l\'autre)' },
    PartOf: { cls: 'partof', lib: 'PartOf= (suit arrêts et redémarrages)' }, Conflicts: { cls: 'conflicts', lib: 'Conflicts= (s\'excluent)' },
    After: { cls: 'after', lib: 'After= / Before= (ordre seulement)' }, Before: { cls: 'after', lib: 'After= / Before= (ordre seulement)' }
  };
  function nomsUnites(fichiers) {
    var out = {};
    Object.keys(fichiers || {}).forEach(function (p) {
      if (/\.d\//.test(p) || !/\/systemd\/system\//.test(p)) return;
      var n = p.split('/').pop();
      if (/\.(service|socket|timer|target|mount|path|slice|scope)$/.test(n)) out[n] = 1;
    });
    return Object.keys(out);
  }
  function fichiersCourants(ctx) {
    var info = core.fichiersSd(ctx.ex), out = {};
    info.fichiers.forEach(function (f) { if (f.existe && /\/systemd\/system\//.test(f.chemin)) out[f.chemin] = f.depart; });
    Object.keys(ctx.ex.fichiers || {}).forEach(function (p) { if (typeof ctx.ex.fichiers[p] === 'string') out[p] = ctx.ex.fichiers[p]; else if (out[p] === undefined) out[p] = ctx.ex.fichiers[p]; });
    Object.keys(ctx.etat.fichiers || {}).forEach(function (p) { if (ctx.etat.fichiers[p] === null) delete out[p]; else out[p] = ctx.etat.fichiers[p]; });
    return out;
  }
  function etatSdCourant(ctx) {
    try {
      var fx = fichiersCourants(ctx);
      var m = machineSd(ctx.ex, fx), st = m.systemd;
      nomsUnites(fx).forEach(function (u) { try { LS.systemd.charger(st, u); } catch (e) { /* unité illisible : le lint la signale */ } });
      return st;
    } catch (e) { return null; }
  }
  function grapheSd(resume, o) {
    o = o || {};
    var unites = arr(resume.unites).map(function (u) { return u.nom; });
    var etat = {};
    arr(resume.unites).forEach(function (u) { etat[u.nom] = u; });
    var aretes = arr(resume.aretes).filter(function (a) { return a.de && a.vers; });
    aretes.forEach(function (a) { [a.de, a.vers].forEach(function (n) { if (unites.indexOf(n) < 0) unites.push(n); }); });
    if (!unites.length) return h('p', { class: 'lx-note' }, 'Aucune unité chargée.');
    /* Colonnes : ordre de démarrage (After=/Before=) ; sans ordre, même colonne (lancées ensemble). */
    var niv = {};
    unites.forEach(function (u) { niv[u] = 0; });
    for (var it = 0; it < unites.length + 1; it++) aretes.forEach(function (a) {
      if (a.type === 'After' && niv[a.de] < niv[a.vers] + 1) niv[a.de] = Math.min(niv[a.vers] + 1, 12);
      if (a.type === 'Before' && niv[a.vers] < niv[a.de] + 1) niv[a.vers] = Math.min(niv[a.de] + 1, 12);
    });
    var cols = {};
    unites.forEach(function (u) { (cols[niv[u]] = cols[niv[u]] || []).push(u); });
    var ncol = Math.max.apply(null, Object.keys(cols).map(Number)) + 1, nrow = Math.max.apply(null, Object.keys(cols).map(function (k) { return cols[k].length; }));
    var W = 250, H = 80, BW = 150, BH = 40, PX = 30, PY = 26;
    var width = ncol * W + PX * 2 - (W - BW), height = nrow * H + PY * 2 - (H - BH);
    var pos = {};
    Object.keys(cols).forEach(function (c) { cols[c].sort().forEach(function (u, i) { pos[u] = { x: PX + (+c) * W, y: PY + i * H + (nrow - cols[c].length) * H / 2 }; }); });
    var svg = sv('svg', { class: 'lx-graph', viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': 'Graphe des unités : ' + aretes.map(function (a) { return a.de + ' ' + a.type + ' ' + a.vers; }).join(' ; ') });
    svg.appendChild(sv('defs', null,
      sv('marker', { id: o.mk + '-o', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, sv('path', { d: 'M0,0 L10,5 L0,10 z', class: 'lx-mk-after' })),
      sv('marker', { id: o.mk + '-d', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, sv('path', { d: 'M0,1 L9,5 L0,9', class: 'lx-mk-dep' }))));
    var paires = {};
    aretes.forEach(function (a) {
      var A = pos[a.de], B = pos[a.vers];
      if (!A || !B) return;
      var k = [a.de, a.vers].sort().join('|');
      var n = paires[k] = (paires[k] || 0) + 1;
      var off = (n - 1) * 14 - 7;
      var x1 = A.x + BW / 2, y1 = A.y + BH / 2, x2 = B.x + BW / 2, y2 = B.y + BH / 2;
      var sx, sy, ex2, ey;
      if (Math.abs(x1 - x2) < 1) { sx = x1 + 30 + off; ex2 = x2 + 30 + off; sy = y1 + (y2 > y1 ? BH / 2 : -BH / 2); ey = y2 + (y2 > y1 ? -BH / 2 : BH / 2); }
      else { sx = x1 + (x2 > x1 ? BW / 2 : -BW / 2); ex2 = x2 + (x2 > x1 ? -BW / 2 : BW / 2); sy = y1 + off; ey = y2 + off; }
      var mx = (sx + ex2) / 2, my = (sy + ey) / 2;
      var d = Math.abs(x1 - x2) < 1 ? 'M' + sx + ',' + sy + ' C' + (sx + 40) + ',' + sy + ' ' + (ex2 + 40) + ',' + ey + ' ' + ex2 + ',' + ey : 'M' + sx + ',' + sy + ' C' + mx + ',' + sy + ' ' + mx + ',' + ey + ' ' + ex2 + ',' + ey;
      var tr = TRAITS[a.type] || { cls: 'wants' };
      var g = sv('g', { class: 'lx-edge e-' + tr.cls + (o.hot && o.hot.unite === a.de && o.hot.directive === a.type ? ' hot' : '') });
      g.appendChild(sv('path', { d: d, 'marker-end': 'url(#' + o.mk + (tr.cls === 'after' ? '-o' : '-d') + ')' }));
      g.appendChild(sv('text', { x: String(mx), y: String(my - 4), 'text-anchor': 'middle', class: 'lx-edge-t' }, a.type));
      svg.appendChild(g);
    });
    unites.forEach(function (u) {
      var P = pos[u], e = etat[u] || {};
      var g = sv('g', { class: 'lx-unit a-' + (e.actif || 'none') + (o.hot && o.hot.unite === u ? ' hot' : '') + (o.sel === u ? ' sel' : ''), tabindex: '0', role: 'button', 'data-unite': u, 'aria-label': u + (e.actif ? ', ' + e.actif : '') });
      g.appendChild(sv('rect', { x: String(P.x), y: String(P.y), width: String(BW), height: String(BH), rx: '9' }));
      g.appendChild(sv('text', { x: String(P.x + BW / 2), y: String(P.y + 17), 'text-anchor': 'middle', class: 'lx-unit-n' }, u.length > 22 ? u.slice(0, 21) + '…' : u));
      g.appendChild(sv('text', { x: String(P.x + BW / 2), y: String(P.y + 32), 'text-anchor': 'middle', class: 'lx-unit-s' }, e.actif ? e.actif + (e.sous && e.sous !== e.actif ? ' (' + e.sous + ')' : '') : '—'));
      if (o.onSelect) { g.addEventListener('click', function () { o.onSelect(u); }); g.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); o.onSelect(u); } }); }
      svg.appendChild(g);
    });
    svg.unitesG = function (u) { return svg.querySelector('[data-unite="' + u.replace(/"/g, '') + '"]'); };
    return svg;
  }
  function legendeSd(resume) {
    var types = {};
    arr(resume.aretes).forEach(function (a) { var t = TRAITS[a.type]; if (t) types[t.cls] = t.lib; });
    var l = Object.keys(types);
    var etats = [['active', 'active'], ['activating', 'en cours'], ['failed', 'en échec'], ['inactive', 'inactive']];
    return h('ul', { class: 'lx-legend' }, l.map(function (c) { return h('li', null, h('svg', { class: 'lx-lg-e e-' + c, viewBox: '0 0 34 10', 'aria-hidden': 'true', width: '34', height: '10' }), ' ', types[c]); }),
      etats.map(function (e) { return h('li', null, h('i', { class: 'lx-lg-u a-' + e[0] }), ' ' + e[1]); }));
  }
  /* L'élément <svg> du DOM HTML : on dessine la ligne d'exemple de la légende à la main. */
  function remplirLegendes(root) {
    Array.prototype.forEach.call(root.querySelectorAll('svg.lx-lg-e'), function (s) { if (!s.firstChild) s.appendChild(sv('line', { x1: '1', y1: '5', x2: '33', y2: '5' })); });
  }
  function pileSd(st, unite, hot) {
    var p;
    try { p = LS.systemd.pile(st, unite); } catch (e) { p = null; }
    if (!p) return h('p', { class: 'lx-note' }, 'Pas de configuration chargée pour ' + unite + '.');
    var box = h('div', { class: 'lx-pile' });
    box.appendChild(h('ol', { class: 'lx-pile-f', 'aria-label': 'Fichiers lus, du premier au dernier' }, arr(p.fichiers).map(function (f, i) { return h('li', { class: hot && hot.fichier === f ? 'bad' : '' }, h('small', null, i ? 'drop-in ' + i : 'fichier'), h('code', null, f)); })));
    var tbl = h('table', { class: 'lx-tbl' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'directive'), h('th', { scope: 'col' }, 'valeur retenue'), h('th', { scope: 'col' }, 'affectations (fichier:ligne)'))));
    var tb = h('tbody');
    arr(p.directives).forEach(function (d) {
      var hotRow = hot && hot.directive === d.directive;
      tb.appendChild(h('tr', { class: hotRow ? 'bad' : '' }, h('th', { scope: 'row' }, d.directive),
        h('td', null, h('code', null, Array.isArray(d.valeur) ? d.valeur.join(' · ') || '(vide)' : String(d.valeur))),
        h('td', null, arr(d.affectations).map(function (a) { var gagne = d.gagnant && a.fichier === d.gagnant.fichier && a.ligne === d.gagnant.ligne; return h('div', { class: 'lx-aff' + (gagne ? ' win' : '') + (a.remise ? ' reset' : '') }, h('code', null, a.fichier.split('/').slice(-2).join('/') + ':' + a.ligne), ' ', a.remise ? '(remise à zéro)' : h('span', null, a.valeur)); }))));
    });
    tbl.appendChild(tb);
    box.appendChild(h('div', { class: 'lx-scroll' }, tbl));
    return box;
  }
  /* Éditeur de fichier avec numéros de ligne ; la ligne désignée par le diagnostic est marquée. */
  function editeurFichier(ctx, f, onChange) {
    var cur = ctx.etat.fichiers[f.chemin] !== undefined ? ctx.etat.fichiers[f.chemin] : f.depart;
    var supprime = cur === null;
    var id = nid('file');
    var ta = h('textarea', { class: 'lx-in mono lx-code', id: id, spellcheck: 'false', rows: '4', readonly: f.contenu ? null : true, 'aria-label': 'Contenu de ' + f.chemin, wrap: 'off' });
    ta.value = supprime ? '' : String(cur === undefined || cur === null ? '' : cur);
    var gut = h('div', { class: 'lx-gut', 'aria-hidden': 'true' });
    var hotLine = null;
    function lignesN() { var n = Math.max(1, ta.value.split('\n').length); ta.rows = Math.min(22, n + 1); clear(gut); for (var i = 1; i <= n; i++) gut.appendChild(h('span', { class: i === hotLine ? 'bad' : '' }, String(i))); }
    ta.addEventListener('input', function () { ctx.etat.fichiers[f.chemin] = ta.value; persist(ctx); lignesN(); if (onChange) onChange(); });
    ta.addEventListener('scroll', function () { gut.scrollTop = ta.scrollTop; });
    var del = f.supprime ? h('label', { class: 'lx-chk' }, h('input', { type: 'checkbox', checked: supprime, onchange: function (e) {
      if (e.target.checked) ctx.etat.fichiers[f.chemin] = null; else if (f.existe) ctx.etat.fichiers[f.chemin] = f.depart; else delete ctx.etat.fichiers[f.chemin];
      persist(ctx); ta.disabled = e.target.checked; ta.value = e.target.checked ? '' : String(ctx.etat.fichiers[f.chemin] || f.depart || ''); lignesN(); if (onChange) onChange();
    } }), 'supprimer ce fichier') : null;
    ta.disabled = supprime;
    var box = h('div', { class: 'lx-fe' + (f.contenu ? ' edit' : ' ro'), 'data-fichier': f.chemin },
      h('div', { class: 'lx-fe-h' }, h('label', { for: id }, h('code', null, f.chemin)), f.contenu ? h('span', { class: 'lx-tag ed' }, f.existe ? 'modifiable' : 'nouveau') : h('span', { class: 'lx-tag' }, 'lecture seule'), del),
      h('div', { class: 'lx-fe-b' }, gut, ta));
    box.marquer = function (ligne) { hotLine = ligne || null; box.classList.toggle('fault', !!ligne); lignesN(); };
    lignesN();
    return box;
  }
  function workSystemd(ctx) {
    var ex = ctx.ex, work = ctx.els.work, demarrage = ex.type === 'demarrage';
    var info = core.fichiersSd(ex);
    var pFiles = section('Fichiers', 'lx-files');
    var editors = {};
    function addEditor(f) { var e = editeurFichier(ctx, f, function () { majGraphe(); }); editors[f.chemin] = e; pFiles.body.insertBefore(e, nouveau); }
    var nouveau = h('div', { class: 'lx-new' });
    pFiles.body.appendChild(nouveau);
    info.fichiers.forEach(function (f) { if (f.existe || f.contenu) addEditor(f); });
    Object.keys(ctx.etat.fichiers || {}).forEach(function (p) { if (!editors[p] && ctx.etat.fichiers[p] !== null) addEditor({ chemin: p, depart: null, existe: false, contenu: true, supprime: true }); });
    info.repertoires.forEach(function (rep) {
      var id = nid('nf');
      var inp = h('input', { class: 'lx-in mono', id: id, placeholder: 'nom.conf', autocomplete: 'off', spellcheck: 'false' });
      var go = function () {
        var n = trim(inp.value).replace(/^\/+/, '');
        if (!n || /\//.test(n)) { inp.setAttribute('aria-invalid', 'true'); return; }
        var p = rep.replace(/\/?$/, '/') + n;
        if (editors[p]) { editors[p].querySelector('textarea').focus(); return; }
        ctx.etat.fichiers[p] = ''; persist(ctx);
        addEditor({ chemin: p, depart: null, existe: false, contenu: true, supprime: true });
        inp.value = ''; editors[p].querySelector('textarea').focus();
      };
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      nouveau.appendChild(h('div', { class: 'lx-cmdrow' }, h('label', { class: 'lx-k', for: id }, 'Nouveau fichier dans ' + rep), inp, h('button', { type: 'button', class: 'lx-btn small', onclick: go }, 'Créer')));
    });
    var split = h('div', { class: 'lx-split' });
    var colL = h('div', { class: 'lx-col' }, pFiles), colR = h('div', { class: 'lx-col' });
    split.appendChild(colL); split.appendChild(colR);
    work.appendChild(split);
    if (ex.programmes && Object.keys(ex.programmes).length) {
      var pp = section('Ce que font les programmes', 'lx-progs');
      pp.body.appendChild(h('ul', { class: 'lx-acts' }, Object.keys(ex.programmes).map(function (p) { return h('li', null, h('code', null, p), ' ', h('small', null, descProgramme(ex.programmes[p]))); })));
      colL.appendChild(pp);
    }
    var pG = section(demarrage ? 'Unités' : 'Graphe des unités', 'lx-graph-p');
    var pPile = section('Pile des fichiers', 'lx-pile-p');
    var pChrono = section(demarrage ? 'Séquence de démarrage' : 'Chronogramme', 'lx-chrono');
    if (demarrage) { colR.appendChild(pChrono); }
    else { colR.appendChild(pG); colR.appendChild(pPile); }
    if (core.commandesPermises(ex) || arr(ex.scenario).length) {
      var cons = consoleCmd(ctx, {
        titre: 'Terminal',
        placeholder: 'systemctl …',
        essayer: function () { var v = core.evaluer(ctx.mod.id, ex, ctx.etat); var d = v.diagnostic; return d && (d.code === 'OBJ_MODIF_INTERDITE' || d.code === 'EX_FORME') ? d.constat : null; },
        sorties: function () {
          var v = core.evaluer(ctx.mod.id, ex, ctx.etat), so = arr(v.sorties), k = 0;
          return so.map(function (s) { return s.scenario ? { ligne: s.ligne, lignes: s.lignes, scenario: true } : { ligne: s.ligne, lignes: s.lignes, index: k++ }; });
        },
        onChange: function () { majGraphe(); }
      });
      colL.appendChild(cons);
      if (!core.commandesPermises(ex)) cons.querySelector('.lx-cmdrow').hidden = true;
    }
    if (!demarrage) work.appendChild(pChrono);
    var sel = null, hot = null, resume = null, st = null, mk = nid('mk');
    function majGraphe(res) {
      if (demarrage) return;
      st = etatSdCourant(ctx);
      resume = res || (st ? LS.systemd.resume(st) : null);
      clear(pG.body);
      if (!resume) { pG.body.appendChild(h('p', { class: 'lx-err' }, 'Configuration illisible.')); return; }
      if (!sel) sel = (arr(resume.unites)[0] || {}).nom || null;
      var g = grapheSd(resume, { mk: mk, hot: hot, sel: sel, onSelect: function (u) { sel = u; majGraphe(res); } });
      pG.body.appendChild(h('div', { class: 'lx-graph-w' }, g));
      var lg = legendeSd(resume); pG.body.appendChild(lg); remplirLegendes(lg);
      clear(pPile.body);
      if (sel && st) { pPile.body.appendChild(h('p', { class: 'lx-note' }, 'Pour ', h('code', null, sel), ' : chaque directive et le fichier qui l\'emporte (tels que systemd les chargerait maintenant).')); pPile.body.appendChild(pileSd(st, sel, hot && hot.unite === sel ? hot : null)); }
    }
    function chrono(sd, verifie) {
      clear(pChrono.body);
      if (demarrage) { pChrono.body.appendChild(sequenceDemarrage(sd, verifie, hot)); return; }
      if (!sd || !verifie) { pChrono.body.appendChild(h('p', { class: 'lx-note' }, 'Vérifie pour voir systemd jouer le scénario' + (arr(ex.scenario).length ? ' (' + arr(ex.scenario).join(', ') + ')' : '') + ' : jobs, lancements et changements d\'état, dans l\'ordre.')); return; }
      var evs = arr(sd.evenements).filter(function (e) { return ['etat', 'job', 'fin-job', 'lancement', 'cycle', 'condition', 'daemon-reload'].indexOf(e.type) >= 0; });
      var ol = h('ol', { class: 'lx-chr', 'aria-label': 'Événements de systemd' });
      evs.forEach(function (e) {
        ol.appendChild(h('li', { class: 'c-' + e.type + (e.actif ? ' a-' + e.actif : '') + (e.resultat ? ' r-' + e.resultat : '') + (hot && hot.unite === e.unite ? ' hot' : ''), 'data-unite': e.unite || '' },
          h('span', { class: 'n' }, fmtMs(e.t)), h('span', null, e.texte)));
      });
      var btn = h('button', { type: 'button', class: 'lx-btn small' }, '▶ Rejouer le démarrage');
      btn.addEventListener('click', function () { animer(evs, ol); });
      pChrono.body.appendChild(btn);
      pChrono.body.appendChild(h('div', { class: 'lx-scroll' }, ol));
      if (arr(sd.journal).length) pChrono.body.appendChild(h('details', { class: 'lx-jr' }, h('summary', null, 'Journal (journalctl)'), term(sd.journal)));
    }
    function animer(evs, ol) {
      ctx.timers.forEach(clearTimeout); ctx.timers = [];
      var svg = pG.body.querySelector('svg');
      var etats = {};
      Array.prototype.forEach.call(ol.children, function (li) { li.classList.remove('past', 'cur'); });
      if (svg) Array.prototype.forEach.call(svg.querySelectorAll('.lx-unit'), function (g) { g.setAttribute('class', g.getAttribute('class').replace(/\ba-\S+/, 'a-inactive')); });
      evs.forEach(function (e, i) {
        ctx.timers.push(setTimeout(function () {
          Array.prototype.forEach.call(ol.children, function (li, k) { li.classList.toggle('past', k < i); li.classList.toggle('cur', k === i); });
          if (e.type === 'etat' && svg) { etats[e.unite] = e.actif; var g = svg.unitesG(e.unite); if (g) { g.setAttribute('class', g.getAttribute('class').replace(/\ba-\S+/, 'a-' + e.actif)); var s = g.querySelector('.lx-unit-s'); if (s) s.textContent = e.actif + (e.sous && e.sous !== e.actif ? ' (' + e.sous + ')' : ''); } }
        }, (reduceMotion ? 0 : 500) * i));
      });
    }
    on(ctx, 'onVerdict', function (v) {
      var d = v.diagnostic, ou = (d && d.ou) || {};
      hot = ou.genre === 'unite' || ou.genre === 'etape' || ou.unite || ou.etape ? ou : null;
      if (hot && hot.unite) sel = hot.unite;
      Object.keys(editors).forEach(function (p) { editors[p].marquer(hot && hot.fichier === p ? (hot.ligne || 1) : (hot && hot.unite && !hot.fichier && p.split('/').pop() === hot.unite ? (hot.ligne || null) : null)); });
      if (hot && hot.fichier && !editors[hot.fichier]) Object.keys(editors).forEach(function () {});
      var sd = demarrage ? (v.systemdApresReboot || v.systemd) : v.systemd;
      majGraphe(sd || null);
      chrono(sd, true);
      if (cons) cons.redraw();
    });
    majGraphe();
    chrono(null, false);
  }
  function descProgramme(p) {
    if (!isObj(p)) return '';
    var t = [];
    if (p.existe === false) t.push('n\'existe pas');
    if (p.executable === false) t.push('non exécutable');
    if (p.notify) t.push('envoie READY=1');
    if (p.fork) t.push('se détache (fork)');
    if (p.pret_apres) t.push('prêt après ' + p.pret_apres);
    if (p.exige_pret) t.push('a besoin que ' + arr(p.exige_pret).join(', ') + ' soit prêt au lancement');
    if (p.sort) t.push('sort ' + (p.sort.apres ? 'après ' + p.sort.apres + ' ' : '') + (p.sort.code !== undefined ? 'en ' + p.sort.code : p.sort.signal ? 'tué par ' + p.sort.signal : ''));
    if (p.duree) t.push('dure ' + p.duree);
    if (p.infini) t.push('ne finit jamais');
    if (p.socket) t.push('sait recevoir une socket');
    if (p.port) t.push('ouvre le port ' + p.port);
    if (p.besoin_env) t.push('lit ' + arr(p.besoin_env).join(', '));
    if (p.besoin_fichier) t.push('lit ' + arr(p.besoin_fichier).join(', '));
    if (p.ignore_sigterm) t.push('ignore SIGTERM');
    return t.join(' · ') || 'tourne sans rien dire';
  }
  function fmtMs(ms) { ms = +ms || 0; return ms < 1000 ? ms + ' ms' : (Math.round(ms / 100) / 10).toString().replace('.', ',') + ' s'; }
  var ETAPES_LIB = { firmware: 'firmware', chargeur: 'chargeur (GRUB)', noyau: 'noyau', initramfs: 'initramfs', racine: 'racine montée', systemd: 'systemd (PID 1)' };
  function sequenceDemarrage(sd, verifie, hot) {
    var box = h('div', { class: 'lx-boot' });
    var d = sd && arr(sd.demarrages).length ? sd.demarrages[sd.demarrages.length - 1] : null;
    var etapes = d && verifie ? arr(d.etapes) : ['firmware', 'chargeur', 'noyau', 'initramfs', 'racine', 'systemd', 'sysinit.target', 'basic.target', 'multi-user.target'].map(function (n) { return { nom: n }; });
    var ol = h('ol', { class: 'lx-bootf', 'aria-label': 'Étapes du démarrage' });
    var casse = false;
    etapes.forEach(function (e) {
      var cls = !verifie || !d ? 'todo' : e.ok ? 'ok' : (casse ? 'dim' : 'bad');
      if (verifie && d && !e.ok) casse = true;
      if (hot && hot.etape === e.nom) cls += ' hot';
      ol.appendChild(h('li', { class: cls }, h('span', { class: 'lx-boot-n' }, ETAPES_LIB[e.nom] || e.nom), e.cmdline ? h('small', null, 'ligne de commande lue') : e.pilote ? h('small', null, 'pilote absent : ' + e.pilote) : e.cible ? h('small', null, 'cible ' + e.cible) : null));
    });
    box.appendChild(ol);
    if (!verifie) { box.appendChild(h('p', { class: 'lx-note' }, 'Vérifie pour redémarrer la machine simulée et voir jusqu\'où elle va.')); return box; }
    if (!d) { box.appendChild(h('p', { class: 'lx-note' }, 'Aucun redémarrage dans ce scénario.')); }
    else {
      box.appendChild(h('p', { class: 'lx-note' }, d.secours ? 'La machine est arrivée en ' + d.secours + '.' : d.echec ? 'Le démarrage s\'est arrêté.' : 'Cibles atteintes : ' + arr(d.atteintes).join(', ') + '.'));
      var cmd = arr(d.etapes).filter(function (e) { return e.cmdline; })[0];
      if (cmd) box.appendChild(h('div', { class: 'lx-file' }, h('code', null, '/proc/cmdline'), term([cmd.cmdline])));
    }
    if (sd && arr(sd.console).length) box.appendChild(h('div', { class: 'lx-file' }, h('code', null, 'console série'), term(sd.console)));
    if (sd && sd.noyau && sd.noyau.sysctl && Object.keys(sd.noyau.sysctl).length) box.appendChild(h('p', { class: 'lx-note' }, 'sysctl : ', Object.keys(sd.noyau.sysctl).map(function (k) { return h('code', { class: 'lx-chip' + (hot && hot.cle === k ? ' bad' : '') }, k + ' = ' + sd.noyau.sysctl[k]); })));
    if (sd && sd.noyau && arr(sd.noyau.modules).length) box.appendChild(h('p', { class: 'lx-note' }, 'modules chargés : ', arr(sd.noyau.modules).map(function (m) { return h('code', { class: 'lx-chip' }, typeof m === 'string' ? m : m.nom || JSON.stringify(m)); })));
    if (sd && arr(sd.journal).length) box.appendChild(h('details', { class: 'lx-jr' }, h('summary', null, 'Journal du démarrage'), term(sd.journal)));
    return box;
  }
  WORK['unites-systemd'] = workSystemd;
  WORK.demarrage = workSystemd;

  /* ---- ressources : machine, cgroups, jauges, CPU, OOM ---- */
  function lireTaille(v) {
    if (v === undefined || v === null || v === 'max' || v === '') return null;
    if (typeof v === 'number') return v;
    var m = /^(\d+(?:[.,]\d+)?)\s*([KMGT])?/i.exec(String(v));
    if (!m) return null;
    var n = parseFloat(m[1].replace(',', '.'));
    return n * Math.pow(1024, { K: 1, M: 2, G: 3, T: 4 }[(m[2] || '').toUpperCase()] || 0);
  }
  WORK.ressources = function (ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var split = h('div', { class: 'lx-split' });
    var colL = h('div', { class: 'lx-col' }), colR = h('div', { class: 'lx-col' });
    split.appendChild(colL); split.appendChild(colR);
    work.appendChild(split);
    var pCfg = section('La machine', 'lx-cfg');
    colL.appendChild(pCfg);
    var ed = editeurModifs(ctx, 'Ce que tu peux régler', core.reglesFs(ex), function () { drawCfg(); });
    if (ed) colR.appendChild(ed);
    if (core.commandesPermises(ex)) colR.appendChild(consoleCmd(ctx, { titre: 'Console', placeholder: 'echo … > /sys/fs/cgroup/…', essayer: function () { var v = core.evaluer(ctx.mod.id, ex, ctx.etat); var d = v.diagnostic; return d && (d.code === 'OBJ_MODIF_INTERDITE' || d.code === 'EX_FORME') ? d.constat : null; }, sorties: function () { return arr(ctx.etat.commandes).map(function (l, i) { return { ligne: l, index: i, lignes: [] }; }); } }));
    var pSim = section('La simulation', 'lx-sim');
    work.appendChild(pSim);
    var R = null, t = 0, hot = null;
    function drawCfg() {
      clear(pCfg.body);
      var res = core.ressourcesDe(ex), m = res.machine || {};
      pCfg.body.appendChild(h('p', { class: 'lx-mach' }, ['ram', 'swap', 'cpus', 'noyau'].filter(function (k) { return m[k] !== undefined; }).map(function (k) { return h('span', { class: 'lx-chip' }, h('small', null, k), ' ', String(m[k])); }),
        Object.keys(res.sysctl || {}).map(function (k) { var mo = ctx.etat.modifs && ctx.etat.modifs.sysctl && ctx.etat.modifs.sysctl[k]; return h('span', { class: 'lx-chip' + (mo !== undefined ? ' edit' : '') }, h('small', null, k), ' ', String(mo !== undefined ? mo : res.sysctl[k])); }),
        res.duree ? h('span', { class: 'lx-chip' }, h('small', null, 'durée'), ' ' + res.duree + ' s') : null));
      var cg = arr(res.cgroups);
      if (cg.length) pCfg.body.appendChild(h('div', { class: 'lx-scroll' }, h('table', { class: 'lx-tbl' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'cgroup'), h('th', { scope: 'col' }, 'limites'))),
        h('tbody', null, cg.map(function (c) {
          var mods = (ctx.etat.modifs || {})['cgroup:' + c.chemin] || {};
          var keys = Object.keys(c).filter(function (k) { return k !== 'chemin'; });
          Object.keys(mods).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
          return h('tr', { class: hot && hot.chemin === normCg(c.chemin) ? 'bad' : '' }, h('th', { scope: 'row' }, h('code', null, c.chemin)), h('td', null, keys.length ? keys.map(function (k) { var v = mods[k] !== undefined ? mods[k] : c[k]; return h('span', { class: 'lx-tag' + (mods[k] !== undefined ? ' ed' : '') + (hot && hot.chemin === normCg(c.chemin) && hot.fichier === k ? ' bad' : '') }, k + ' ' + (Array.isArray(v) ? v.join(' ') : v)); }) : h('small', null, 'aucune')));
        })))));
      var pr = arr(res.processus);
      if (pr.length) pCfg.body.appendChild(h('div', { class: 'lx-scroll' }, h('table', { class: 'lx-tbl' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'PID'), h('th', { scope: 'col' }, 'commande'), h('th', { scope: 'col' }, 'cgroup'), h('th', { scope: 'col' }, 'charge'))),
        h('tbody', null, pr.map(function (p) {
          var ch = p.charge || {};
          return h('tr', { class: hot && hot.pid === p.pid ? 'bad' : '' }, h('td', null, String(p.pid)), h('td', null, p.comm || ''), h('td', null, h('code', null, p.cgroup || '/')),
            h('td', null, Object.keys(ch).map(function (k) { return h('span', { class: 'lx-tag' }, k + ' ' + (Array.isArray(ch[k]) ? ch[k].join(' → ') : isObj(ch[k]) ? JSON.stringify(ch[k]) : ch[k])); }), p.oom_score_adj !== undefined ? h('span', { class: 'lx-tag' }, 'oom_score_adj ' + p.oom_score_adj) : null));
        })))));
    }
    function drawSim() {
      clear(pSim.body);
      if (!R) { pSim.body.appendChild(h('p', { class: 'lx-note' }, 'Vérifie pour voir la machine tourner seconde par seconde : mémoire, cgroups, bridage, OOM.')); return; }
      var inst = arr(R.instants), dur = Math.max(0, inst.length - 1);
      if (t > dur) t = dur;
      var I = inst[t] || {};
      var slider = h('input', { type: 'range', min: '0', max: String(dur), value: String(t), class: 'lx-range', 'aria-label': 'Instant de la simulation, en secondes' });
      slider.addEventListener('input', function () { t = +slider.value; drawSim(); var s = pSim.body.querySelector('.lx-range'); if (s) s.focus(); });
      var evT = arr(R.evenements).filter(function (e) { return e.t === (I.t !== undefined ? I.t : t); });
      pSim.body.appendChild(h('div', { class: 'lx-ctrl' }, h('span', { class: 'lx-count' }, 't = ', h('b', null, String(I.t !== undefined ? I.t : t)), ' s'), slider, h('span', { class: 'lx-count' }, 'load ' + arr(I.load || R.load).join(' '))));
      /* Mémoire de la machine */
      var M = I.memoire || R.memoire || {};
      var tot = M.total || 1;
      var parts = [['noyau', M.noyau, 'k'], ['anonyme', M.anon, 'a'], ['shmem', M.shmem, 's'], ['cache', M.cache, 'c'], ['libre', M.libre, 'f']];
      pSim.body.appendChild(h('div', { class: 'lx-gauge-w' }, h('h4', { class: 'lx-h4' }, 'Mémoire de la machine ', h('small', null, taille(M.total) + (M.swapTotal ? ' · swap ' + taille(M.swapUtilise) + ' / ' + taille(M.swapTotal) : ''))),
        h('div', { class: 'lx-gauge', role: 'img', 'aria-label': parts.map(function (p) { return p[0] + ' ' + taille(p[1]); }).join(', ') }, parts.map(function (p) { return h('span', { class: 'g-' + p[2], style: 'width:' + Math.max(0, 100 * (p[1] || 0) / tot) + '%', title: p[0] + ' ' + taille(p[1]) }); })),
        h('p', { class: 'lx-legend' }, parts.map(function (p) { return h('span', null, h('i', { class: 'g-' + p[2] }), ' ' + p[0] + ' ' + taille(p[1])); }), h('span', null, 'disponible ' + taille(M.disponible)))));
      /* cgroups */
      var cgs = arr(R.cgroups).filter(function (c) { return c.chemin && (I.cgroups || {})[c.chemin] && !arr(R.cgroups).some(function (o) { return o.parent === c.chemin && (I.cgroups || {})[o.chemin]; }) || (c.memory && (c.memory.max || c.memory.high)) || (c.cpu && c.cpu.max && c.cpu.max.indexOf('max') !== 0); });
      var box = h('div', { class: 'lx-cgs' });
      cgs.forEach(function (c) {
        var x = (I.cgroups || {})[c.chemin] || {};
        var max = x.max !== undefined ? x.max : c.memory && c.memory.max, high = x.high !== undefined ? x.high : c.memory && c.memory.high;
        if (typeof max !== 'number' || !isFinite(max)) max = null;
        if (typeof high !== 'number' || !isFinite(high)) high = null;
        var pic = Math.max.apply(null, inst.map(function (k) { return ((k.cgroups || {})[c.chemin] || {}).usage || 0; }).concat([0]));
        var echelle = Math.max(max || 0, high || 0, pic, 1) * 1.1;
        var isHot = hot && hot.chemin === c.chemin;
        var ev = (c.memory && c.memory.events) || {};
        var cs = (c.cpu && c.cpu.stat) || {};
        var card = h('div', { class: 'lx-cg' + (isHot ? ' bad' : ''), role: 'group', 'aria-label': 'cgroup ' + c.chemin },
          h('div', { class: 'lx-cg-h' }, h('code', null, c.chemin), x.freine ? h('span', { class: 'lx-chip warn' }, 'freiné') : null, x.bride ? h('span', { class: 'lx-chip warn' }, 'bridé') : null,
            arr(R.ooms).some(function (o) { return o.cgroup === c.chemin && o.t <= (I.t || t); }) ? h('span', { class: 'lx-chip bad' }, 'OOM') : null),
          h('div', { class: 'lx-gauge cg', role: 'img', 'aria-label': 'mémoire ' + taille(x.usage) + (max ? ' sur memory.max ' + taille(max) : '') + (high ? ', memory.high ' + taille(high) : '') },
            h('span', { class: 'g-a', style: 'width:' + 100 * (x.anon || 0) / echelle + '%' }), h('span', { class: 'g-s', style: 'width:' + 100 * (x.shmem || 0) / echelle + '%' }), h('span', { class: 'g-c', style: 'width:' + 100 * (x.cache || 0) / echelle + '%' }),
            high ? h('i', { class: 'lx-seuil high' + (isHot && hot.fichier === 'memory.high' ? ' hot' : ''), style: 'left:' + 100 * high / echelle + '%', title: 'memory.high' }) : null,
            max ? h('i', { class: 'lx-seuil max' + (isHot && hot.fichier === 'memory.max' ? ' hot' : ''), style: 'left:' + 100 * max / echelle + '%', title: 'memory.max' }) : null),
          h('p', { class: 'lx-cg-n' }, h('span', null, 'mémoire ' + taille(x.usage)), max ? h('span', { class: 'max' }, 'memory.max ' + taille(max)) : null, high ? h('span', { class: 'high' }, 'memory.high ' + taille(high)) : null,
            c.cpu && c.cpu.max ? h('span', { class: isHot && hot.fichier === 'cpu.max' ? 'hot' : '' }, 'cpu.max ' + c.cpu.max) : null, x.cpu !== undefined ? h('span', null, 'CPU ' + (Math.round((x.cpu || 0) * 100) / 100).toString().replace('.', ',')) : null),
          h('p', { class: 'lx-cg-e' }, 'fin : ', ['high', 'max', 'oom', 'oom_kill'].map(function (k) { return h('code', { class: 'lx-tag' + (ev[k] ? ' warn' : '') }, k + ' ' + (ev[k] || 0)); }),
            h('code', { class: 'lx-tag' + (cs.nr_throttled ? ' warn' : '') + (isHot && hot.fichier === 'cpu.max' ? ' bad' : '') }, 'nr_throttled ' + Math.round(cs.nr_throttled || 0) + ' / ' + Math.round(cs.nr_periods || 0)),
            c.pids && c.pids.events ? h('code', { class: 'lx-tag warn' }, 'pids max ' + c.pids.events) : null,
            arr(c.absents).length ? h('code', { class: 'lx-tag bad' }, 'contrôleurs absents : ' + c.absents.join(',')) : null));
        box.appendChild(card);
      });
      if (cgs.length) pSim.body.appendChild(h('div', null, h('h4', { class: 'lx-h4' }, 'cgroups ', h('small', null, 'trait orange : memory.high · trait rouge : memory.max')), box));
      /* Processus */
      pSim.body.appendChild(h('h4', { class: 'lx-h4' }, 'Processus'));
      pSim.body.appendChild(h('div', { class: 'lx-scroll' }, h('table', { class: 'lx-tbl' }, h('thead', null, h('tr', null, ['PID', 'commande', 'état à t', 'RSS', 'oom_score', 'oom_score_adj', 'fin'].map(function (c) { return h('th', { scope: 'col' }, c); }))),
        h('tbody', null, arr(R.processus).map(function (p) {
          var ip = arr(I.processus).filter(function (x) { return x.pid === p.pid; })[0] || {};
          var mort = p.fin && p.fin.t <= (I.t !== undefined ? I.t : t);
          return h('tr', { class: (mort ? 'dead' : '') + (hot && hot.pid === p.pid ? ' bad' : '') }, h('td', null, String(p.pid)), h('td', null, p.comm), h('td', null, mort ? 'disparu' : (ip.etat || '?')),
            h('td', null, taille(ip.anon !== undefined ? ip.anon : p.rss)), h('td', null, String(p.oom_score)), h('td', null, String(p.oom_score_adj)),
            h('td', null, p.fin ? 't=' + p.fin.t + ' s · ' + p.fin.cause + (p.allocation && !p.allocation.ok ? ' · réservation refusée' : '') : p.allocation && !p.allocation.ok ? 'réservation refusée' : '—'));
        })))));
      arr(R.ooms).forEach(function (o) {
        pSim.body.appendChild(h('div', { class: 'lx-oom' }, h('h4', { class: 'lx-h4' }, 'OOM ' + (o.portee === 'cgroup' ? 'du cgroup ' + o.cgroup : 'du système') + ' à t = ' + o.t + ' s'),
          h('table', { class: 'lx-tbl' }, h('thead', null, h('tr', null, ['candidat', 'points (badness)', 'oom_score', 'RSS', 'adj'].map(function (c) { return h('th', { scope: 'col' }, c); }))),
            h('tbody', null, arr(o.candidats).map(function (c) { return h('tr', { class: c.pid === o.victime ? 'victim' : '' }, h('td', null, c.pid + ' ' + c.comm + (c.pid === o.victime ? ' ← victime' : '')), h('td', null, String(c.points)), h('td', null, String(c.score)), h('td', null, taille(c.rss)), h('td', null, String(c.adj))); })))));
      });
      if (evT.length) pSim.body.appendChild(h('p', { class: 'lx-cap' }, evT.map(function (e) { return e.texte; }).join(' · ')));
      var fr = h('ol', { class: 'lx-frise', 'aria-label': 'Événements de la simulation' }, arr(R.evenements).map(function (e) {
        return h('li', { class: 'lx-fr e-' + e.type + (e.t === (I.t !== undefined ? I.t : t) ? ' cur' : ''), tabindex: '0', onclick: function () { t = Math.min(dur, e.t); drawSim(); }, onkeydown: function (k) { if (k.key === 'Enter') { t = Math.min(dur, e.t); drawSim(); } } }, h('span', { class: 'n' }, e.t + ' s'), ' ', e.texte);
      }));
      pSim.body.appendChild(fr);
      if (arr(R.noyau).length) pSim.body.appendChild(h('details', { class: 'lx-jr' }, h('summary', null, 'Messages du noyau (dmesg)'), term(R.noyau)));
    }
    on(ctx, 'onVerdict', function (v) {
      var d = v.diagnostic, ou = (d && d.ou) || {};
      hot = ou.genre === 'cgroup' ? { chemin: normCg(ou.chemin), fichier: ou.fichier } : ou.pid !== undefined ? { pid: ou.pid } : null;
      R = v.ressources || null;
      /* À l'instant de l'OOM la victime a déjà disparu : on montre la seconde d'avant, quand la jauge touche la limite. */
      t = ou.instant !== undefined ? Math.max(0, +ou.instant - 1) : (R ? Math.max(0, arr(R.instants).length - 1) : 0);
      drawCfg(); drawSim();
      Array.prototype.forEach.call(colR.querySelectorAll('.lx-ed-f'), function (f) { f.classList.toggle('fault', !!hot && (f.getAttribute('data-cible') === 'cgroup:' + (hot.chemin || '') && f.getAttribute('data-champ') === hot.fichier || f.getAttribute('data-cible') === 'processus:' + hot.pid)); });
    });
    drawCfg(); drawSim();
  };

  /* ---- panne : terminal simulé, diagnostic, corrections ---- */
  var GABARITS = { df: 'df -h', 'df-i': 'df -i', lsof: 'lsof +L1', ps: 'ps -eo pid,ppid,stat,user,wchan,comm', 'systemctl-failed': 'systemctl --failed', 'cat-proc': 'cat /proc/', 'cat-cgroup': 'cat /sys/fs/cgroup/', journalctl: 'journalctl -u ', namei: 'namei -l ', stat: 'stat ', ls: 'ls -l ', getfacl: 'getfacl ', 'systemd-analyze-critical-chain': 'systemd-analyze critical-chain', 'systemd-analyze-verify': 'systemd-analyze verify ', strace: 'strace -c -p ', vmstat: 'vmstat 1 5', free: 'free -h', top: 'top', uptime: 'uptime', iostat: 'iostat', pidstat: 'pidstat', dmesg: 'dmesg', id: 'id ', ulimit: 'ulimit -n', findmnt: 'findmnt', du: 'du -h ' };
  function gabarit(o) { return GABARITS[o] || (/^systemctl-/.test(o) ? 'systemctl ' + o.slice(10) + ' ' : /^systemd-analyze-/.test(o) ? 'systemd-analyze ' + o.slice(16) + ' ' : o + ' '); }
  WORK.panne = function (ctx) {
    var ex = ctx.ex, work = ctx.els.work;
    var pT = section('Terminal', 'lx-panne-t');
    var outils = arr(ex.outils);
    var chips = h('div', { class: 'lx-tools', role: 'toolbar', 'aria-label': 'Outils disponibles' });
    var out = h('div', { class: 'lx-term lx-term-out big', role: 'log', 'aria-label': 'Sortie du terminal', tabindex: '0' });
    var id = nid('pt');
    var input = h('input', { class: 'lx-in mono lx-prompt', id: id, autocomplete: 'off', spellcheck: 'false', placeholder: 'commande', 'aria-label': 'Commande à lancer' });
    var count = h('span', { class: 'lx-count' });
    outils.forEach(function (o) {
      chips.appendChild(h('button', { type: 'button', class: 'lx-tool', 'data-outil': o, onclick: function () { input.value = gabarit(o); input.focus(); } }, o));
    });
    var permises = core.commandesPermises(ex);
    pT.body.appendChild(h('p', { class: 'lx-note' }, 'Clique un outil pour préremplir la commande, complète-la, puis Entrée. Chaque usage est compté, comme le temps passé en production.', permises ? [' Corrections permises : ', permises.map(function (c) { return h('code', { class: 'lx-chip' }, c); })] : null));
    pT.body.appendChild(chips);
    pT.body.appendChild(out);
    pT.body.appendChild(h('div', { class: 'lx-cmdrow' }, h('label', { class: 'lx-ps', for: id }, 'root@labo:~#'), input, h('button', { type: 'button', class: 'lx-btn small', onclick: run }, 'Entrée'), count));
    work.appendChild(pT);
    var transcript = [];
    function rebuild() {
      var v = core.evaluer(ctx.mod.id, ex, ctx.etat);
      transcript = arr(v.sorties).map(function (s) { return { ligne: s.ligne, lignes: s.lignes, outil: s.outil }; });
      majCompteurs(v.compteurs);
      drawOut();
    }
    function majCompteurs(c) {
      var n = 0; Object.keys(c || {}).forEach(function (k) { n += c[k]; });
      count.textContent = plural(n, 'usage');
      Array.prototype.forEach.call(chips.children, function (b) { var k = (c || {})[b.getAttribute('data-outil')]; b.setAttribute('data-n', k ? String(k) : ''); b.classList.toggle('used', !!k); });
    }
    var refus = null;
    function drawOut() {
      clear(out);
      if (!transcript.length && !refus) out.appendChild(h('span', { class: 'lx-dim' }, '# Lance un outil. Le point de panne reste caché tant que ton diagnostic n\'est pas juste.'));
      transcript.forEach(function (r) { out.appendChild(h('div', { class: 'lx-tl' }, h('span', { class: 'lx-ps' }, '# '), r.ligne)); arr(r.lignes).forEach(function (l) { out.appendChild(h('div', { class: 'lx-to' }, l)); }); });
      if (refus) { out.appendChild(h('div', { class: 'lx-tl' }, h('span', { class: 'lx-ps' }, '# '), refus.ligne)); out.appendChild(h('div', { class: 'lx-to bad' }, refus.texte)); }
      out.scrollTop = out.scrollHeight;
    }
    var hist = -1;
    function run() {
      var l = trim(input.value);
      if (!l) return;
      if (l === 'clear') { input.value = ''; ctx.etat.commandes = arr(ctx.etat.commandes); transcript = []; refus = null; clear(out); return; }
      ctx.etat.commandes = arr(ctx.etat.commandes).concat([l]);
      var v = core.evaluer(ctx.mod.id, ex, ctx.etat);
      refus = null;
      if (v.diagnostic && (v.diagnostic.code === 'OBJ_MODIF_INTERDITE' || v.diagnostic.code === 'EX_FORME') && !arr(v.sorties).length && ctx.etat.commandes.length) {
        ctx.etat.commandes.pop();
        refus = { ligne: l, texte: v.diagnostic.constat };
        var v2 = core.evaluer(ctx.mod.id, ex, ctx.etat);
        transcript = arr(v2.sorties).map(function (s) { return { ligne: s.ligne, lignes: s.lignes }; });
        majCompteurs(v2.compteurs);
      } else {
        transcript = arr(v.sorties).map(function (s) { return { ligne: s.ligne, lignes: s.lignes }; });
        majCompteurs(v.compteurs);
      }
      persist(ctx);
      input.value = ''; hist = -1;
      drawOut();
    }
    input.addEventListener('keydown', function (e) {
      var c = arr(ctx.etat.commandes);
      if (e.key === 'Enter') { e.preventDefault(); run(); }
      else if (e.key === 'ArrowUp' && c.length) { e.preventDefault(); hist = hist < 0 ? c.length - 1 : Math.max(0, hist - 1); input.value = c[hist]; }
      else if (e.key === 'ArrowDown' && hist >= 0) { e.preventDefault(); hist++; input.value = hist < c.length ? c[hist] : ''; if (hist >= c.length) hist = -1; }
    });
    /* Diagnostic */
    var dg = ex.diagnostic || {};
    var pD = section('Ton diagnostic', 'lx-diag');
    var sObj = h('select', { 'aria-label': 'Objet en cause' }, h('option', { value: '' }, '— objet —'), arr(dg.objets).map(function (o) { return h('option', { value: String(o), selected: ctx.etat.diagnostic.objet === String(o) }, String(o)); }));
    var sCause = h('select', { 'aria-label': 'Cause' }, h('option', { value: '' }, '— cause —'), arr(dg.causes).map(function (c) { return h('option', { value: c.id, selected: ctx.etat.diagnostic.cause === c.id }, c.libelle); }));
    var dm = h('p', { class: 'lx-diag-m', 'aria-live': 'polite' });
    function setD() { ctx.etat.diagnostic = { objet: sObj.value, cause: sCause.value }; persist(ctx); dm.textContent = ''; dm.className = 'lx-diag-m'; }
    sObj.addEventListener('change', setD); sCause.addEventListener('change', setD);
    pD.body.appendChild(h('div', { class: 'lx-diag-r' }, h('label', null, h('small', null, 'objet'), sObj), h('label', null, h('small', null, 'cause'), sCause),
      h('button', { type: 'button', class: 'lx-btn', onclick: function () { setD(); verifier(ctx); } }, 'Poser le diagnostic')));
    pD.body.appendChild(dm);
    work.appendChild(pD);
    var ed = editeurModifs(ctx, 'Corrections par fichier ou par champ', core.reglesFs(ex), null);
    if (ed) work.appendChild(ed);
    on(ctx, 'onVerdict', function (v) {
      var d = v.diagnostic;
      if (!ctx.etat.diagnostic.objet || !ctx.etat.diagnostic.cause) { dm.className = 'lx-diag-m'; dm.textContent = 'Pose ton diagnostic : l\'objet en cause et la cause.'; }
      else if (v.diagnosticJuste) { dm.className = 'lx-diag-m ok'; dm.textContent = '✓ Diagnostic juste. Reste à corriger, puis à tester.'; }
      else { dm.className = 'lx-diag-m bad'; dm.textContent = '✗ Ce diagnostic n\'explique pas les symptômes.'; }
      Array.prototype.forEach.call(chips.children, function (b) { b.classList.toggle('hot', !!(d && d.ou && d.ou.genre === 'sortie' && d.ou.outil === b.getAttribute('data-outil'))); });
      var ou = (d && v.diagnosticJuste) ? d.ou || {} : {};
      if (ed) Array.prototype.forEach.call(ed.querySelectorAll('.lx-ed-f'), function (f) { f.classList.toggle('fault', !!(ou.chemin && f.getAttribute('data-cible') === ou.chemin) || !!(ou.unite && /\.service|\.socket|\.timer/.test(f.getAttribute('data-cible') || '') && (f.getAttribute('data-cible') || '').split('/').pop() === ou.unite)); });
      transcript = arr(v.sorties).map(function (s) { return { ligne: s.ligne, lignes: s.lignes }; });
      majCompteurs(v.compteurs); refus = null; drawOut();
    });
    rebuild();
  };

  return api;
});
