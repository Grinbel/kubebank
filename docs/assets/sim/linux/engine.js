/* sysbank — moteur du simulateur Linux (LinuxSim).
 *
 * Moteur pur : aucun DOM, aucune dépendance, aucun hasard. Il reçoit un état en JSON (arbre de
 * fichiers, table de processus, ligne de shell…), simule ce que ferait un Linux 6.12 (Debian 13,
 * systemd 257, coreutils 9.7, bash 5.2) et renvoie des objets JSON : résultats, événements pas à
 * pas, diagnostics localisés avec trois indices gradués qui ne donnent jamais la valeur attendue.
 *
 * Référence de l'API : theme/sim/linux/ENGINE.md. Chaque comportement modélisé cite sa source
 * (page de manuel man7.org, docs.kernel.org, code du noyau 6.12) ou le relevé fait dans la VM de
 * labo (lab/linux, relevés du 2026-12-04, marqués « VM »).
 *
 * Forme UMD sans déclaration globale : window.LinuxSim dans un navigateur (la page unique porte
 * aussi le simulateur réseau, theme/sim/MODULES.md §12.3), module.exports sous Node.
 *
 * Plan du fichier :
 *   A. socle : utilitaires, registre des sous-systèmes, diagnostics, modes, signaux, errno
 *   B. système de fichiers : construction, résolution de chemin, contrôle d'accès, opérations
 *   C. processus : fork, exec, wait, signaux, descripteurs, tubes (simulation pas à pas)
 *   D. shell : analyse d'une ligne, redirections, tubes, statuts
 *   E. rendus de terminal et terminal simulé (ls -l, stat, namei, id, ps, df, lsof…)
 *   F. calculs, objectifs, lint
 *   G. exercices : evaluate, verifierModule, preuves
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LinuxSim = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LS = { version: '1.0.0' };

  /* =======================================================================
   * A. SOCLE
   * ======================================================================= */

  function isObj(x) { return x !== null && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function arr(x) { return x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]; }
  function trim(s) { return String(s === undefined || s === null ? '' : s).trim(); }
  function pad(s, n, droite) { s = String(s); while (s.length < n) s = droite ? s + ' ' : ' ' + s; return s; }

  /* Tailles : « 3G », « 500M », « 64k », « 1024 » (octets). Unités binaires (Kio = 1024 octets),
   * comme df et les options de montage de tmpfs (tmpfs(5) : « k, m, g » en puissances de 1024). */
  function octets(v) {
    if (v === undefined || v === null || v === '') return 0;
    if (typeof v === 'number') return v;
    var m = /^\s*(\d+(?:[.,]\d+)?)\s*([kKmMgGtT]?)i?[oOB]?\s*$/.exec(String(v));
    if (!m) return NaN;
    var n = parseFloat(m[1].replace(',', '.'));
    var p = { '': 0, k: 1, m: 2, g: 3, t: 4 }[m[2].toLowerCase()];
    return Math.round(n * Math.pow(1024, p));
  }
  LS.octets = octets;

  /* ---- A.1 Registre des sous-systèmes (voir ENGINE.md, « Étendre le moteur ») ----
   * Un sous-système apporte, chacun facultatif :
   *   diagnostics : { CODE: { type, categorie, titre, indices: [3 gabarits] } }
   *   objectifs   : { type: function (ctx, objectif) -> { ok, constat, diagnostic } }
   *   questions   : { question: function (entree, ctx) -> { valeur, saisie?, sous_types? } }
   *   commandes   : { nom: function (machine, argv, io) -> { sortie: [lignes], statut } }
   *   exercices   : { type: { evaluer(ex, reponse, ctx), verifier?(ex) -> [textes], preuve?(ex) -> [textes] } }
   *   lint        : function (etat) -> [diagnostics avec gravite]
   * Le cœur s'enregistre lui-même avec le même mécanisme (sous-systèmes « fs », « processus »,
   * « shell », « calcul ») : un ajout ne touche jamais au code existant. */
  LS.sousSystemes = [];
  var REG = { diagnostics: {}, objectifs: {}, questions: {}, commandes: {}, exercices: {}, lint: [] };
  LS.register = function (def) {
    if (!def || !def.nom) throw new Error('LinuxSim.register : un sous-système a un « nom »');
    if (LS.sousSystemes.some(function (s) { return s.nom === def.nom; })) throw new Error('LinuxSim.register : sous-système déjà enregistré : ' + def.nom);
    ['diagnostics', 'objectifs', 'questions', 'commandes', 'exercices'].forEach(function (k) {
      Object.keys(def[k] || {}).forEach(function (c) {
        if (has(REG[k], c)) throw new Error('LinuxSim.register (' + def.nom + ') : ' + k + ' « ' + c + ' » déjà défini');
        REG[k][c] = def[k][c];
        if (k === 'diagnostics') REG.diagnostics[c] = Object.assign({ code: c, sousSysteme: def.nom }, def[k][c]);
      });
    });
    if (typeof def.lint === 'function') REG.lint.push(def.lint);
    LS.sousSystemes.push({ nom: def.nom, description: def.description || '' });
    return LS;
  };
  LS._registre = REG;

  /* ---- A.2 Diagnostics ----
   * Un diagnostic : { code, type, categorie, titre, ou: { genre, … }, constat, indices: [3] }.
   * « type » est le type d'erreur du programme (linux-labo-programme.md §2), « ou » la
   * localisation (même document, §1), « constat » ce que le moteur a observé. Les indices sont
   * des gabarits remplis par la localisation seule : ils disent où regarder et quelle notion
   * s'applique, jamais la valeur à écrire (règle tenue par tests/linsim/diag.test.js). */
  var NOMS_CLASSE = { proprietaire: 'la classe propriétaire', groupe: 'la classe groupe', autres: 'la classe « autres »', capability: 'les capabilities du processus' };
  function libClasse(c) {
    if (!c) return 'la classe qui s\'applique';
    if (NOMS_CLASSE[c]) return NOMS_CLASSE[c];
    if (/^acl:/.test(c)) return 'l\'entrée ACL ' + c.slice(4);
    return c;
  }
  function rangTexte(n) {
    if (n === undefined || n === null) return 'un composant';
    if (n === 0) return 'la racine';
    var noms = ['', 'premier', 'deuxième', 'troisième', 'quatrième', 'cinquième', 'sixième', 'septième', 'huitième', 'neuvième', 'dixième'];
    return 'le ' + (noms[n] || ('composant de rang ' + n)) + (noms[n] ? ' composant' : '');
  }
  function remplir(gabarit, ou) {
    ou = ou || {};
    var v = {
      chemin: ou.chemin ? '« ' + ou.chemin + ' »' : 'ce chemin',
      composant: rangTexte(ou.composant),
      classe: libClasse(ou.classe),
      point: ou.point ? '« ' + ou.point + ' »' : 'ce point de montage',
      option: ou.option ? '« ' + ou.option + ' »' : 'ses options',
      pid: ou.pid !== undefined ? 'le processus ' + ou.pid : (ou.etage !== undefined ? 'l\'étage ' + ou.etage : 'ce processus'),
      fd: ou.fd !== undefined ? 'le descripteur ' + ou.fd : 'ce descripteur',
      etage: ou.etage !== undefined ? 'l\'étage ' + ou.etage : 'cet étage',
      rang: ou.rang !== undefined ? 'la redirection de rang ' + ou.rang : 'cette redirection',
      id: ou.id ? '« ' + ou.id + ' »' : 'ce champ',
      signal: ou.signal || 'ce signal',
      attribut: ou.attribut || 'cet attribut',
      outil: ou.outil ? '« ' + ou.outil + ' »' : 'les outils',
      acteur: ou.acteur ? '« ' + ou.acteur + ' »' : 'l\'acteur',
      action: ou.action !== undefined ? 'l\'action de rang ' + ou.action : 'cette action'
    };
    return gabarit.replace(/\{([a-z]+)\}/g, function (m, k) { return has(v, k) ? v[k] : m; }).replace(/\bde le /g, 'du ').replace(/\bà le /g, 'au ').replace(/\bde les /g, 'des ');
  }
  LS.diag = {
    catalogue: REG.diagnostics,
    hints: function (code, ou) {
      var e = REG.diagnostics[code];
      if (!e) return ['Regarde l\'élément désigné.', 'Compare ce que tu attendais avec ce que le système a fait.', 'Quelle règle du noyau s\'applique ici ?'];
      return e.indices.map(function (g) { var t = remplir(g, ou); return t.charAt(0).toUpperCase() + t.slice(1); });
    },
    make: function (code, ou, constat, extra) {
      var e = REG.diagnostics[code] || { type: 'inconnu', categorie: 'inconnu', titre: code };
      var o2 = {}; Object.keys(ou || {}).forEach(function (k) { if (ou[k] !== undefined && ou[k] !== null) o2[k] = ou[k]; }); ou = o2;
      var d = { code: code, type: e.type, categorie: e.categorie, titre: e.titre, ou: ou, constat: constat || e.titre, indices: LS.diag.hints(code, ou) };
      if (extra) Object.keys(extra).forEach(function (k) { d[k] = extra[k]; });
      return d;
    },
    remplir: remplir
  };
  function diag(code, ou, constat, extra) { return LS.diag.make(code, ou, constat, extra); }

  /* ---- A.3 Modes ----
   * Bits de st_mode : inode(7). Affichage comme ls -l (coreutils 9.7, filemodestring) : « s »
   * quand setuid et x, « S » sans x ; « t »/« T » pour le sticky (VM : -rwsr-xr-x, drwxrws---,
   * drwxrwxrwt). */
  var S_ISUID = 2048, S_ISGID = 1024, S_ISVTX = 512;
  var Mode = LS.mode = {};
  /* Un mode s'écrit en texte octal (« 0750 », « 750 », « 4755 ») ; un nombre est lu chiffre par
   * chiffre comme de l'octal (YAML lit 0750 non cité comme 488 : verifierModule l'interdit). */
  Mode.lire = function (v) {
    if (v === undefined || v === null || v === '') return NaN;
    var s = trim(v);
    if (!/^[0-7]{1,5}$/.test(s)) return NaN;
    return parseInt(s, 8) & 4095;
  };
  Mode.octal = function (m, chiffres) {
    var s = (m & 4095).toString(8);
    while (s.length < (chiffres || 4)) s = '0' + s;
    return s;
  };
  Mode.symbolique = function (m, type) {
    var t = { d: 'd', l: 'l', f: '-', '-': '-', p: 'p', s: 's', c: 'c', b: 'b' }[type || 'f'] || '-';
    function tri(r, w, x, sp, chs, chS) {
      return (m & r ? 'r' : '-') + (m & w ? 'w' : '-') + (m & sp ? (m & x ? chs : chS) : (m & x ? 'x' : '-'));
    }
    return t + tri(256, 128, 64, S_ISUID, 's', 'S') + tri(32, 16, 8, S_ISGID, 's', 'S') + tri(4, 2, 1, S_ISVTX, 't', 'T');
  };
  /* « -rwsr-x--- » ou « rwsr-x--- » → entier ; NaN si mal formé. */
  Mode.depuisSymbolique = function (s) {
    s = trim(s);
    if (s.length === 10) s = s.slice(1);
    if (!/^[r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-]$/.test(s)) return NaN;
    var m = 0;
    var poids = [256, 128, 64, 32, 16, 8, 4, 2, 1];
    for (var i = 0; i < 9; i++) {
      var c = s[i];
      if (c === 'r' || c === 'w' || c === 'x' || c === 's' || c === 't') m |= poids[i];
      if (c === 's' || c === 'S') m |= (i === 2 ? S_ISUID : S_ISGID);
      if (c === 't' || c === 'T') m |= S_ISVTX;
      if (c === 'S' || c === 'T') m &= ~poids[i];
    }
    return m;
  };
  /* Les douze positions de la grille de bits, dans l'ordre d'affichage. */
  Mode.POSITIONS = ['setuid', 'setgid', 'sticky', 'u.r', 'u.w', 'u.x', 'g.r', 'g.w', 'g.x', 'o.r', 'o.w', 'o.x'];
  var POIDS_POS = [S_ISUID, S_ISGID, S_ISVTX, 256, 128, 64, 32, 16, 8, 4, 2, 1];
  Mode.bitsDifferents = function (a, b) {
    var out = [];
    for (var i = 0; i < 12; i++) if ((a & POIDS_POS[i]) !== (b & POIDS_POS[i])) out.push(Mode.POSITIONS[i]);
    return out;
  };
  /* umask(2) : le mode obtenu est « demande & ~umask » (masquage bit à bit, pas une soustraction). */
  Mode.appliquerUmask = function (demande, umask) { return demande & ~umask & 4095; };
  /* chmod(1), coreutils 9.7. Numérique : un répertoire garde ses bits setuid et setgid avec un
   * mode de quatre chiffres ou moins (il faut cinq chiffres, « 00755 », pour les effacer) ;
   * relevé VM : 3775 puis « chmod 0755 » donne 2755, « chmod 00755 » donne 755. Symbolique :
   * [ugoa]*[+-=][rwxXst]*, séparés par des virgules ; sans [ugoa], les bits du umask ne sont pas
   * touchés. Renvoie NaN si la spécification est illisible. */
  Mode.chmod = function (ancien, spec, estRep, umask) {
    spec = trim(spec);
    if (/^[0-7]{1,5}$/.test(spec)) {
      var n = parseInt(spec, 8) & 4095;
      if (estRep && spec.length < 5) n |= ancien & (S_ISUID | S_ISGID);
      return n;
    }
    var m = ancien & 4095;
    var parties = spec.split(',');
    for (var p = 0; p < parties.length; p++) {
      var r = /^([ugoa]*)([+=-])([rwxXst]*)$/.exec(parties[p]);
      if (!r) return NaN;
      var qui = r[1] || 'a', sansQui = !r[1], op = r[2], droits = r[3];
      var masqueQui = 0, special = 0;
      if (/[ua]/.test(qui)) { masqueQui |= 448; }
      if (/[ga]/.test(qui)) { masqueQui |= 56; }
      if (/[oa]/.test(qui)) { masqueQui |= 7; }
      var bits = 0;
      for (var i = 0; i < droits.length; i++) {
        var c = droits[i];
        if (c === 'r') bits |= 292 & masqueQui;
        if (c === 'w') bits |= 146 & masqueQui;
        if (c === 'x') bits |= 73 & masqueQui;
        /* X se décide sur le mode en cours, après les clauses précédentes (mode_adjust,
         * lib/modechange.c ; VM : chmod u+x,g+X sur un 644 → 754). */
        if (c === 'X' && (estRep || (m & 73))) bits |= 73 & masqueQui;
        if (c === 's') { if (/[ua]/.test(qui)) special |= S_ISUID; if (/[ga]/.test(qui)) special |= S_ISGID; }
        if (c === 't') special |= S_ISVTX;
      }
      if (sansQui && umask) bits &= ~umask;
      if (op === '+') m |= bits | special;
      else if (op === '-') m &= ~(bits | special);
      else {
        var efface = masqueQui;
        if (/[ua]/.test(qui)) efface |= S_ISUID;
        if (/[ga]/.test(qui)) efface |= S_ISGID;
        if (qui.indexOf('o') >= 0 || qui.indexOf('a') >= 0) efface |= S_ISVTX;
        if (estRep && !special) efface &= ~(S_ISUID | S_ISGID);
        m = (m & ~efface) | bits | special;
      }
    }
    return m;
  };

  /* ---- A.4 Signaux (signal(7), table x86_64 ; « kill -l » relevé dans la VM) ---- */
  var SIGNAUX = [
    ['SIGHUP', 1, 'term'], ['SIGINT', 2, 'term'], ['SIGQUIT', 3, 'core'], ['SIGILL', 4, 'core'],
    ['SIGTRAP', 5, 'core'], ['SIGABRT', 6, 'core'], ['SIGBUS', 7, 'core'], ['SIGFPE', 8, 'core'],
    ['SIGKILL', 9, 'term'], ['SIGUSR1', 10, 'term'], ['SIGSEGV', 11, 'core'], ['SIGUSR2', 12, 'term'],
    ['SIGPIPE', 13, 'term'], ['SIGALRM', 14, 'term'], ['SIGTERM', 15, 'term'], ['SIGSTKFLT', 16, 'term'],
    ['SIGCHLD', 17, 'ign'], ['SIGCONT', 18, 'cont'], ['SIGSTOP', 19, 'stop'], ['SIGTSTP', 20, 'stop'],
    ['SIGTTIN', 21, 'stop'], ['SIGTTOU', 22, 'stop'], ['SIGURG', 23, 'ign'], ['SIGXCPU', 24, 'core'],
    ['SIGXFSZ', 25, 'core'], ['SIGVTALRM', 26, 'term'], ['SIGPROF', 27, 'term'], ['SIGWINCH', 28, 'ign'],
    ['SIGIO', 29, 'term'], ['SIGPWR', 30, 'term'], ['SIGSYS', 31, 'core']
  ];
  var Sig = LS.signaux = { table: {} };
  SIGNAUX.forEach(function (s) { Sig.table[s[0]] = { nom: s[0], numero: s[1], defaut: s[2] }; });
  /* « TERM », « SIGTERM », « 15 », « -15 » → « SIGTERM » ; null si inconnu. */
  Sig.nom = function (x) {
    if (x === undefined || x === null) return null;
    var s = trim(x).replace(/^-/, '').toUpperCase();
    if (/^\d+$/.test(s)) { var n = +s; var t = SIGNAUX.find(function (e) { return e[1] === n; }); return t ? t[0] : null; }
    if (s.indexOf('SIG') !== 0) s = 'SIG' + s;
    return has(Sig.table, s) ? s : null;
  };
  Sig.numero = function (x) { var n = Sig.nom(x); return n ? Sig.table[n].numero : null; };
  Sig.defaut = function (x) { var n = Sig.nom(x); return n ? Sig.table[n].defaut : null; };
  /* SIGKILL et SIGSTOP ne peuvent être ni interceptés, ni bloqués, ni ignorés (signal(7)). */
  Sig.nonInterceptable = function (x) { var n = Sig.nom(x); return n === 'SIGKILL' || n === 'SIGSTOP'; };

  /* ---- A.5 errno (errno(3), numéros x86_64 ; messages de strerror de la glibc relevés dans la VM) ---- */
  LS.errno = {
    EPERM: { numero: 1, message: 'Operation not permitted' },
    ENOENT: { numero: 2, message: 'No such file or directory' },
    ESRCH: { numero: 3, message: 'No such process' },
    EBADF: { numero: 9, message: 'Bad file descriptor' },
    ECHILD: { numero: 10, message: 'No child processes' },
    EAGAIN: { numero: 11, message: 'Resource temporarily unavailable' },
    EACCES: { numero: 13, message: 'Permission denied' },
    EEXIST: { numero: 17, message: 'File exists' },
    EXDEV: { numero: 18, message: 'Invalid cross-device link' },
    ENOTDIR: { numero: 20, message: 'Not a directory' },
    EISDIR: { numero: 21, message: 'Is a directory' },
    EINVAL: { numero: 22, message: 'Invalid argument' },
    EMFILE: { numero: 24, message: 'Too many open files' },
    ENOSPC: { numero: 28, message: 'No space left on device' },
    EROFS: { numero: 30, message: 'Read-only file system' },
    EPIPE: { numero: 32, message: 'Broken pipe' },
    ENOTEMPTY: { numero: 39, message: 'Directory not empty' },
    ELOOP: { numero: 40, message: 'Too many levels of symbolic links' },
    EADDRINUSE: { numero: 98, message: 'Address already in use' }
  };
  function msgErrno(e) { return LS.errno[e] ? LS.errno[e].message : e; }

  /* Capabilities connues (capabilities(7)) ; les autres noms CAP_* sont acceptés tels quels. */
  var CAPS = ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_DAC_READ_SEARCH', 'CAP_FOWNER', 'CAP_FSETID', 'CAP_KILL',
    'CAP_SETGID', 'CAP_SETUID', 'CAP_SETPCAP', 'CAP_LINUX_IMMUTABLE', 'CAP_NET_BIND_SERVICE', 'CAP_NET_BROADCAST',
    'CAP_NET_ADMIN', 'CAP_NET_RAW', 'CAP_IPC_LOCK', 'CAP_IPC_OWNER', 'CAP_SYS_MODULE', 'CAP_SYS_RAWIO', 'CAP_SYS_CHROOT',
    'CAP_SYS_PTRACE', 'CAP_SYS_PACCT', 'CAP_SYS_ADMIN', 'CAP_SYS_BOOT', 'CAP_SYS_NICE', 'CAP_SYS_RESOURCE',
    'CAP_SYS_TIME', 'CAP_SYS_TTY_CONFIG', 'CAP_MKNOD', 'CAP_LEASE', 'CAP_AUDIT_WRITE', 'CAP_AUDIT_CONTROL',
    'CAP_SETFCAP', 'CAP_MAC_OVERRIDE', 'CAP_MAC_ADMIN', 'CAP_SYSLOG', 'CAP_WAKE_ALARM', 'CAP_BLOCK_SUSPEND',
    'CAP_AUDIT_READ', 'CAP_PERFMON', 'CAP_BPF', 'CAP_CHECKPOINT_RESTORE'];
  LS.capabilities = CAPS.slice();
  function normCap(c) { var s = trim(c).toUpperCase().replace(/[=+].*$/, ''); return s.indexOf('CAP_') === 0 ? s : 'CAP_' + s; }
  /* Capabilities de fichier (setcap(8)) : « cap_x=ep » ; sans le drapeau « e », l'ensemble
   * effectif reste vide à l'execve (capabilities(7) : P'(effective) = F(effective) ? P'(permitted)
   * : P'(ambient) ; VM : setcap cap_net_bind_service=p, bind 80 refusé). Forme objet : effectif. */
  function capsFichier(v) {
    if (!v) return null;
    if (isObj(v)) return { perm: normCaps(v.permises || v.perm || []), inh: normCaps(v.heritables || []), eff: v.effectif !== false };
    var l = arr(v).map(String), eff = true;
    var drapeaux = l.map(function (x) { var m = /[=+]([a-z]*)$/i.exec(trim(x)); return m ? m[1].toLowerCase() : null; }).filter(function (x) { return x !== null; });
    if (drapeaux.length) eff = drapeaux.some(function (d) { return d.indexOf('e') >= 0; });
    var inh = l.filter(function (x) { var m = /[=+]([a-z]*)$/i.exec(trim(x)); return m && m[1].toLowerCase().indexOf('i') >= 0; });
    return { perm: normCaps(l.filter(function (x) { var m = /[=+]([a-z]*)$/i.exec(trim(x)); return !m || m[1].toLowerCase().indexOf('p') >= 0; })), inh: normCaps(inh), eff: eff };
  }
  function normCaps(l) { if (l === 'all' || l === 'toutes') return CAPS.slice(); return arr(l).map(normCap); }

  /* =======================================================================
   * B. SYSTÈME DE FICHIERS
   * ======================================================================= */

  var FS = LS.fs = {};

  /* Comptes de la VM de labo (lab/linux/README.md, « id » relevé le 2026-12-04). Un exercice peut
   * en ajouter : UID et GID attribués à partir de 1100, dans l'ordre de déclaration. */
  FS.UTILISATEURS_LABO = [
    { nom: 'root', uid: 0, gid: 0, groupes: [] },
    { nom: 'admin', uid: 1000, gid: 1001, groupes: ['adm', 'systemd-journal'] },
    { nom: 'alice', uid: 1001, gid: 1002, groupes: ['dev'] },
    { nom: 'bob', uid: 1002, gid: 1003, groupes: [] }
  ];
  FS.GROUPES_LABO = [
    { nom: 'root', gid: 0 }, { nom: 'adm', gid: 4 }, { nom: 'systemd-journal', gid: 999 }, { nom: 'dev', gid: 1000 },
    { nom: 'admin', gid: 1001 }, { nom: 'alice', gid: 1002 }, { nom: 'bob', gid: 1003 }
  ];
  /* Options de montage retenues (mount(8)) ; les autres sont gardées et affichées sans effet. */
  var OPTIONS_EFFET = ['ro', 'rw', 'noexec', 'exec', 'nosuid', 'suid'];
  var MAXSYMLINKS = 40; /* include/linux/namei.h ; VM : une chaîne de 40 liens se suit, 41 donne ELOOP */
  var R = 4, W = 2, X = 1;

  function decouper(chemin) { return String(chemin).split('/').filter(function (c) { return c !== ''; }); }
  function joindre(parts) { return '/' + parts.join('/'); }
  function parentDe(chemin) { var p = decouper(chemin); p.pop(); return joindre(p); }
  function nomDe(chemin) { var p = decouper(chemin); return p.length ? p[p.length - 1] : '/'; }
  function normaliser(chemin, cwd) {
    var abs = String(chemin).charAt(0) === '/' ? String(chemin) : (cwd || '/') + '/' + chemin;
    var out = [];
    decouper(abs).forEach(function (c) { if (c === '.') return; if (c === '..') out.pop(); else out.push(c); });
    return joindre(out);
  }
  FS.normaliser = normaliser;

  /* ---- B.1 Construction ----
   * systeme = { utilisateurs, groupes, montages, arbre, processus } (linux-labo-programme.md §3.3).
   * Renvoie un état « sys » sérialisable en JSON ; les opérations le modifient sur place, copiez-le
   * d'abord avec LinuxSim.fs.copier(sys). Lève une Error si l'arbre est incohérent (lint d'abord). */
  FS.construire = function (systeme) {
    systeme = systeme || {};
    var sys = { users: {}, groups: {}, mounts: [], inodes: {}, prochainIno: 2, racine: null, procs: [], erreurs: [] };
    FS.GROUPES_LABO.forEach(function (g) { sys.groups[g.nom] = g.gid; });
    FS.UTILISATEURS_LABO.forEach(function (u) { sys.users[u.nom] = clone(u); });
    var prochainGid = 1100, prochainUid = 1100;
    arr(systeme.groupes).forEach(function (g) {
      var nom = typeof g === 'string' ? g : g.nom;
      if (!has(sys.groups, nom)) sys.groups[nom] = g.gid !== undefined ? +g.gid : prochainGid++;
    });
    arr(systeme.utilisateurs).forEach(function (u) {
      var nom = typeof u === 'string' ? u : u.nom;
      var ex = sys.users[nom];
      if (!ex) {
        if (!has(sys.groups, nom)) sys.groups[nom] = u.gid !== undefined ? +u.gid : prochainGid++;
        ex = sys.users[nom] = { nom: nom, uid: u.uid !== undefined ? +u.uid : prochainUid++, gid: sys.groups[nom], groupes: [] };
      }
      if (u.groupes) ex.groupes = arr(u.groupes).slice();
      ex.groupes.forEach(function (g) { if (!has(sys.groups, g)) sys.groups[g] = prochainGid++; });
    });
    var montages = arr(systeme.montages).slice();
    if (!montages.some(function (m) { return normaliser(m.point) === '/'; })) montages.unshift({ point: '/', fs: 'ext4', options: ['rw'] });
    montages.sort(function (a, b) { return decouper(a.point).length - decouper(b.point).length; });
    var entreesArbre = {};
    arr(systeme.arbre).forEach(function (e) { if (e && e.chemin && !e.sous_montage) entreesArbre[normaliser(e.chemin)] = e; });
    montages.forEach(function (m, i) {
      var point = normaliser(m.point);
      var opts = arr(m.options).map(String);
      var mt = {
        id: i, point: point, fs: m.fs || 'ext4', source: m.source || (m.fs === 'tmpfs' ? 'tmpfs' : '/dev/vda' + (i + 1)),
        options: opts, ro: opts.indexOf('ro') >= 0, noexec: opts.indexOf('noexec') >= 0, nosuid: opts.indexOf('nosuid') >= 0,
        inodes: m.inodes !== undefined ? +m.inodes : null, inodes_base: +(m.inodes_utilises || 0),
        taille: m.taille !== undefined ? octets(m.taille) : null, utilise_base: octets(m.utilise || 0),
        propagation: m.propagation || 'shared', racine: null, couvre: null
      };
      var e = entreesArbre[point] || {};
      /* tmpfs(5) : racine en 1777 par défaut ; ext4 : 0755 (mkfs.ext4 crée la racine en 0755). */
      var modeRacine = e.mode !== undefined ? Mode.lire(e.mode) : (mt.fs === 'tmpfs' ? Mode.lire('1777') : Mode.lire('0755'));
      if (point !== '/') {
        var couvre = creerChemin(sys, decouper(point), null, true);
        if (couvre === null) { sys.erreurs.push('point de montage impossible : ' + point); return; }
        mt.couvre = couvre;
      }
      mt.racine = nouvelInode(sys, { type: 'd', mode: modeRacine, uid: uidDe(sys, e.proprio || 'root'), gid: gidDe(sys, e.groupe || 'root'), dev: i });
      sys.mounts.push(mt);
      if (point === '/') sys.racine = mt.racine;
    });
    /* Entrées : d'abord tout sauf les liens durs, puis les liens durs (leur cible doit exister). */
    var arbre = [];
    arr(systeme.arbre).forEach(function (e) {
      if (!e || !e.chemin) return;
      var n = e.nombre !== undefined ? +e.nombre : 0;
      if (!n) { arbre.push(e); return; }
      for (var k = 1; k <= n; k++) {
        var c = clone(e); delete c.nombre;
        var num = pad(k, String(n).length).replace(/ /g, '0');
        c.chemin = e.chemin.indexOf('{n}') >= 0 ? e.chemin.replace('{n}', num) : e.chemin + '-' + num;
        arbre.push(c);
      }
    });
    arbre.filter(function (e) { return !e.lien_dur; }).forEach(function (e) { ajouterEntree(sys, e); });
    arbre.filter(function (e) { return e.lien_dur; }).forEach(function (e) {
      var r = FS.resoudre(sys, credRoot(), e.lien_dur, { suivre: false });
      if (!r.ok) { sys.erreurs.push('lien dur vers une cible absente : ' + e.chemin + ' → ' + e.lien_dur); return; }
      var parts = decouper(e.chemin), nom = parts.pop();
      var dir = creerChemin(sys, parts, null, false);
      sys.inodes[dir].entrees[nom] = r.ino;
      sys.inodes[r.ino].nlink++;
    });
    /* Processus qui tiennent des fichiers ouverts (fichier supprimé encore ouvert : unlink(2),
     * « If the name was the last link to a file but any processes still have the file open, the
     * file will remain in existence until the last file descriptor referring to it is closed »). */
    arr(systeme.processus).forEach(function (p) {
      var pr = { pid: +p.pid, ppid: p.ppid !== undefined ? +p.ppid : 1, comm: p.comm || 'proc', utilisateur: p.utilisateur || 'root', etat: p.etat || 'S', critique: !!p.critique, fds: [],
        pgid: p.pgid !== undefined ? +p.pgid : undefined, sid: p.sid !== undefined ? +p.sid : undefined, tty: p.tty || null,
        dispositions: clone(p.dispositions || {}), masque: arr(p.masque), capabilities: p.capabilities, nnp: !!p.nnp };
      arr(p.fds).forEach(function (f) {
        var ino;
        var chemin = normaliser(f.chemin || '/');
        if (chemin === '/dev/null') { pr.fds.push({ fd: +f.fd, ino: null, chemin: chemin, acces: f.acces || (+f.fd === 0 ? 'r' : 'w') }); return; }
        if (f.supprime) {
          var mt = montageDuChemin(sys, chemin);
          ino = nouvelInode(sys, { type: 'f', mode: Mode.lire(f.mode || '0644'), uid: uidDe(sys, f.proprio || pr.utilisateur), gid: gidDe(sys, f.groupe || groupePrincipal(sys, pr.utilisateur)), dev: mt.id, taille: octets(f.taille || 0) });
          sys.inodes[ino].nlink = 0;
        } else {
          var r = FS.resoudre(sys, credRoot(), chemin, { suivre: true });
          if (!r.ok) { sys.erreurs.push('descripteur vers un fichier absent : ' + chemin); return; }
          ino = r.ino;
        }
        pr.fds.push({ fd: +f.fd, ino: ino, chemin: chemin, supprime: !!f.supprime, acces: f.acces || 'w' });
      });
      sys.procs.push(pr);
    });
    return sys;
  };
  FS.copier = function (sys) { return clone(sys); };

  function nouvelInode(sys, d) {
    var ino = sys.prochainIno++;
    sys.inodes[ino] = {
      ino: ino, type: d.type, mode: d.mode & 4095, uid: d.uid, gid: d.gid, nlink: d.type === 'd' ? 2 : 1,
      taille: d.taille !== undefined ? d.taille : (d.type === 'd' ? 4096 : 0), contenu: d.contenu !== undefined ? d.contenu : null,
      cible: d.cible || null, entrees: d.type === 'd' ? {} : null, acl: d.acl || null, attributs: d.attributs || [],
      dev: d.dev, interpreteur: d.interpreteur || null, capabilities: d.capabilities || null
    };
    return ino;
  }
  function uidDe(sys, nom) {
    if (typeof nom === 'number' || /^\d+$/.test(String(nom))) return +nom;
    return sys.users[nom] ? sys.users[nom].uid : NaN;
  }
  function gidDe(sys, nom) {
    if (typeof nom === 'number' || /^\d+$/.test(String(nom))) return +nom;
    return has(sys.groups, nom) ? sys.groups[nom] : NaN;
  }
  function groupePrincipal(sys, nom) { var u = sys.users[nom]; return u ? u.gid : 0; }
  function nomUid(sys, uid) { for (var k in sys.users) if (sys.users[k].uid === uid) return k; return String(uid); }
  function nomGid(sys, gid) { for (var k in sys.groups) if (sys.groups[k] === gid) return k; return String(gid); }
  FS.nomUid = nomUid; FS.nomGid = nomGid; FS.uidDe = uidDe; FS.gidDe = gidDe;

  function montageSur(sys, ino) {
    for (var i = sys.mounts.length - 1; i >= 0; i--) if (sys.mounts[i].couvre === ino) return sys.mounts[i];
    return null;
  }
  function montageParId(sys, id) { return sys.mounts.find(function (m) { return m.id === id; }); }
  function montageDuChemin(sys, chemin) {
    var c = normaliser(chemin), best = sys.mounts[0];
    sys.mounts.forEach(function (m) {
      if (m.point === '/' || c === m.point || c.indexOf(m.point + '/') === 0) {
        if (decouper(m.point).length >= decouper(best.point).length) best = m;
      }
    });
    return best;
  }
  FS.montageDuChemin = montageDuChemin;

  /* Crée (root:root 0755) les répertoires manquants le long de parts ; traverse les montages,
   * sauf « couvert » : renvoie alors le répertoire couvert par le dernier montage (données
   * cachées sous un point de montage). */
  function creerChemin(sys, parts, devForce, sansTraverserDernier) {
    var cur = sys.racine;
    if (cur === null) {
      cur = sys.racine = nouvelInode(sys, { type: 'd', mode: Mode.lire('0755'), uid: 0, gid: 0, dev: 0 });
    }
    for (var i = 0; i < parts.length; i++) {
      var d = sys.inodes[cur];
      if (d.type !== 'd') return null;
      var n = d.entrees[parts[i]];
      if (n === undefined) {
        n = nouvelInode(sys, { type: 'd', mode: Mode.lire('0755'), uid: 0, gid: 0, dev: devForce !== null && devForce !== undefined ? devForce : d.dev });
        d.entrees[parts[i]] = n;
        d.nlink++;
      }
      var mt = montageSur(sys, n);
      if (mt && !(sansTraverserDernier && i === parts.length - 1)) n = mt.racine;
      cur = n;
    }
    return cur;
  }
  function ajouterEntree(sys, e) {
    var chemin = normaliser(e.chemin);
    var mtExact = sys.mounts.find(function (m) { return m.point === chemin; });
    if (mtExact && !e.sous_montage) return; /* la racine du montage a déjà reçu mode et propriétaire */
    var parts = decouper(chemin), nom = parts.pop();
    var dir;
    if (e.sous_montage) {
      /* L'entrée vit dans le système de fichiers du dessous, cachée par le montage le plus profond
       * qui la couvre (mount(8) : « the previous contents … become invisible »). */
      var mt = montageDuChemin(sys, chemin);
      if (mt.point === '/') { sys.erreurs.push('sous_montage sans montage au-dessus : ' + chemin); return; }
      var rel = decouper(chemin).slice(decouper(mt.point).length);
      rel.pop();
      var parent = montageParId(sys, sys.inodes[mt.couvre].dev);
      dir = mt.couvre;
      for (var i = 0; i < rel.length; i++) {
        var dd = sys.inodes[dir];
        if (dd.entrees[rel[i]] === undefined) { dd.entrees[rel[i]] = nouvelInode(sys, { type: 'd', mode: Mode.lire('0755'), uid: 0, gid: 0, dev: parent.id }); dd.nlink++; }
        dir = dd.entrees[rel[i]];
      }
    } else {
      dir = creerChemin(sys, parts, null, false);
    }
    if (dir === null || sys.inodes[dir].type !== 'd') { sys.erreurs.push('parent qui n\'est pas un répertoire : ' + chemin); return; }
    var d = sys.inodes[dir];
    var type = e.type || 'f';
    var existant = d.entrees[nom];
    var def = {
      type: type, mode: Mode.lire(e.mode !== undefined ? e.mode : (type === 'd' ? '0755' : type === 'l' ? '0777' : '0644')),
      uid: uidDe(sys, e.proprio || 'root'), gid: gidDe(sys, e.groupe || (e.proprio ? groupePrincipal(sys, e.proprio) : 'root')),
      dev: d.dev, taille: e.taille !== undefined ? octets(e.taille) : (e.contenu !== undefined ? String(e.contenu).length : undefined),
      contenu: e.contenu !== undefined ? String(e.contenu) : undefined, cible: e.cible,
      acl: null, attributs: arr(e.attributs).map(String),
      interpreteur: e.interpreteur || null,
      capabilities: capsFichier(e.capabilities)
    };
    if (type === 'l') def.taille = String(e.cible || '').length;
    if (existant !== undefined && sys.inodes[existant].type === 'd' && type === 'd') {
      var x = sys.inodes[existant];
      x.mode = def.mode; x.uid = def.uid; x.gid = def.gid; x.attributs = def.attributs;
      if (e.acl) { x.acl = lireAcl(sys, e.acl, def.mode); synchroniserMode(x); }
      return;
    }
    var ino = nouvelInode(sys, def);
    if (e.acl) { sys.inodes[ino].acl = lireAcl(sys, e.acl, def.mode); synchroniserMode(sys.inodes[ino]); }
    d.entrees[nom] = ino;
    if (type === 'd') d.nlink++;
  }

  /* ACL POSIX (acl(5)) : liste de textes « user:bob:r-- », « group:dev:rw- », « mask::r-- »,
   * « other::--- » (forme de getfacl) ou abrégés « u:bob:r ». Sans entrée « mask » alors qu'il y
   * a des entrées nommées, le masque vaut l'union des entrées de la classe groupe, comme
   * setfacl le recalcule (setfacl(1), option -n absente). */
  function bitsTexte(t) {
    t = trim(t);
    if (/^[0-7]$/.test(t)) return +t;
    return (t.indexOf('r') >= 0 ? R : 0) | (t.indexOf('w') >= 0 ? W : 0) | (t.indexOf('x') >= 0 ? X : 0);
  }
  function lireAcl(sys, liste, mode) {
    var acl = { user: {}, group: {}, groupObj: (mode >> 3) & 7, mask: null };
    var masqueDonne = false;
    arr(liste).forEach(function (t) {
      var p = String(t).split(':');
      if (p.length < 3) return;
      var k = p[0].toLowerCase(), q = p[1], b = bitsTexte(p[2]);
      if (k === 'u' || k === 'user') { if (q) acl.user[uidDe(sys, q)] = b; }
      else if (k === 'g' || k === 'group') { if (q) acl.group[gidDe(sys, q)] = b; else acl.groupObj = b; }
      else if (k === 'm' || k === 'mask') { acl.mask = b; masqueDonne = true; }
    });
    if (!masqueDonne) recalculerMasque(acl);
    return acl;
  }
  /* setfacl -m recalcule le masque : union des entrées de la classe groupe (setfacl(1)). */
  function recalculerMasque(acl) {
    if (!Object.keys(acl.user).length && !Object.keys(acl.group).length) { acl.mask = null; return; }
    var m = acl.groupObj;
    Object.keys(acl.user).forEach(function (k) { m |= acl.user[k]; });
    Object.keys(acl.group).forEach(function (k) { m |= acl.group[k]; });
    acl.mask = m;
  }
  /* Avec un masque, les bits « groupe » du mode affichent le masque (acl(5), « CORRESPONDENCE
   * BETWEEN ACL ENTRIES AND FILE PERMISSION BITS » ; VM : ls -l montre -rw-r-----+ après
   * chmod 640 sur une ACL user:bob:rw-). */
  function synchroniserMode(inode) {
    if (inode.acl && inode.acl.mask !== null) inode.mode = (inode.mode & ~56) | (inode.acl.mask << 3);
  }
  function masqueAcl(inode) { return inode.acl ? inode.acl.mask : null; }
  FS.masqueAcl = masqueAcl;
  FS.lireAcl = lireAcl; FS.recalculerMasque = recalculerMasque; FS.synchroniserMode = synchroniserMode;

  /* ---- B.2 Identités (credentials(7)) ----
   * acteur = { id, utilisateur, groupes_session?, umask?, capabilities?, nnp?, cwd?, ambiantes?,
   * heritables? }. groupes_session : groupes du processus, figés à l'ouverture de session
   * (initgroups(3) au login) ; par défaut ceux de la base des comptes. root a toutes les
   * capabilities sauf si l'acteur en donne la liste (capabilities(7), « root »). */
  FS.cred = function (sys, acteur) {
    acteur = acteur || {};
    var nom = acteur.utilisateur || acteur.id || 'root';
    var u = sys.users[nom] || { nom: nom, uid: uidDe(sys, nom), gid: 0, groupes: [] };
    var groupesNoms = acteur.groupes_session !== undefined ? arr(acteur.groupes_session) : u.groupes;
    var uid = acteur.uid !== undefined ? +acteur.uid : u.uid;
    var euid = acteur.euid !== undefined ? +acteur.euid : uid;
    var caps = acteur.capabilities !== undefined ? normCaps(acteur.capabilities) : (euid === 0 ? CAPS.slice() : []);
    return {
      id: acteur.id || nom, utilisateur: nom, uid: uid, euid: euid, suid: euid, fsuid: euid,
      gid: u.gid, egid: acteur.gid !== undefined ? gidDe(sys, acteur.gid) : u.gid,
      groupes: groupesNoms.map(function (g) { return gidDe(sys, g); }).filter(function (g) { return !isNaN(g); }),
      groupesSessionDonnes: acteur.groupes_session !== undefined,
      caps: { eff: caps, perm: caps.slice(), inh: normCaps(acteur.heritables || []), amb: normCaps(acteur.ambiantes || []) },
      umask: acteur.umask !== undefined ? Mode.lire(acteur.umask) : Mode.lire('0022'),
      nnp: !!acteur.nnp, cwd: acteur.cwd ? normaliser(acteur.cwd) : '/'
    };
  };
  function credRoot() { return { id: 'root', utilisateur: 'root', uid: 0, euid: 0, suid: 0, fsuid: 0, gid: 0, egid: 0, groupes: [], caps: { eff: CAPS.slice(), perm: CAPS.slice(), inh: [], amb: [] }, umask: 18, nnp: false, cwd: '/' }; }
  FS.credRoot = credRoot;
  function aCap(cred, cap) { return cred.caps.eff.indexOf(cap) >= 0; }
  function dansGroupe(cred, gid) { return cred.egid === gid || cred.groupes.indexOf(gid) >= 0; }
  FS.aCap = aCap;

  /* ---- B.3 Contrôle d'accès ----
   * Algorithme d'acl(5), « ACCESS CHECK ALGORITHM » (sans ACL : celui de path_resolution(7),
   * « Permissions ») : une seule classe s'applique, propriétaire puis entrée nommée puis groupe
   * puis autres. Ensuite generic_permission() (fs/namei.c, noyau 6.12) : sur un répertoire,
   * CAP_DAC_READ_SEARCH accorde lecture et traversée, CAP_DAC_OVERRIDE tout ; sur un fichier,
   * CAP_DAC_READ_SEARCH accorde la lecture seule, CAP_DAC_OVERRIDE lecture et écriture, et
   * l'exécution seulement si l'un des trois bits x est posé (VM : root ne lance pas un script
   * en 644, « Permission denied », et le lance en 744).
   * Renvoie { ok, classe, bits, manque, via, cap?, alternative? } ; « alternative » dit quelle
   * autre classe aurait accordé (pour classe-prioritaire, groupe-manquant, groupe périmé). */
  FS.permission = function (sys, cred, inode, voulu) {
    var mode = inode.mode, acl = inode.acl, masque = masqueAcl(inode);
    var res = { ok: false, classe: null, bits: 0, via: 'mode' };
    var bitsGroupeObj = acl ? (acl.groupObj & (masque !== null ? masque : 7)) : ((mode >> 3) & 7);
    if (cred.fsuid === inode.uid) { res.classe = 'proprietaire'; res.bits = (mode >> 6) & 7; }
    else if (acl && has(acl.user, cred.fsuid)) { res.classe = 'acl:user:' + nomUid(sys, cred.fsuid); res.bits = acl.user[cred.fsuid] & masque; res.via = 'acl'; res.brut = acl.user[cred.fsuid]; }
    else {
      var corres = [];
      if (dansGroupe(cred, inode.gid)) corres.push({ classe: 'groupe', bits: bitsGroupeObj, brut: (mode >> 3) & 7 });
      if (acl) Object.keys(acl.group).forEach(function (g) { if (dansGroupe(cred, +g)) corres.push({ classe: 'acl:group:' + nomGid(sys, +g), bits: acl.group[g] & masque, brut: acl.group[g], via: 'acl' }); });
      if (corres.length) {
        var bon = corres.find(function (c) { return (c.bits & voulu) === voulu; });
        var pris = bon || corres[0];
        res.classe = pris.classe; res.bits = pris.bits; res.brut = pris.brut; if (pris.via) res.via = pris.via;
      } else { res.classe = 'autres'; res.bits = mode & 7; }
    }
    res.ok = (res.bits & voulu) === voulu;
    res.manque = lettres(voulu & ~res.bits);
    if (!res.ok) {
      /* Capabilities (generic_permission). */
      var estRep = inode.type === 'd';
      if (estRep) {
        if (!(voulu & W) && aCap(cred, 'CAP_DAC_READ_SEARCH')) { res.ok = true; res.via = 'capability'; res.cap = 'CAP_DAC_READ_SEARCH'; }
        else if (aCap(cred, 'CAP_DAC_OVERRIDE')) { res.ok = true; res.via = 'capability'; res.cap = 'CAP_DAC_OVERRIDE'; }
      } else {
        if (voulu === R && aCap(cred, 'CAP_DAC_READ_SEARCH')) { res.ok = true; res.via = 'capability'; res.cap = 'CAP_DAC_READ_SEARCH'; }
        else if ((!(voulu & X) || (mode & 73)) && aCap(cred, 'CAP_DAC_OVERRIDE')) { res.ok = true; res.via = 'capability'; res.cap = 'CAP_DAC_OVERRIDE'; }
        else if ((voulu & X) && !(mode & 73) && aCap(cred, 'CAP_DAC_OVERRIDE')) res.capSansX = true;
      }
    }
    if (!res.ok) {
      /* Une autre classe aurait-elle accordé ? */
      var alt = [];
      if (res.classe === 'proprietaire') {
        if ((((mode >> 3) & 7) & voulu) === voulu && dansGroupe(cred, inode.gid)) alt.push('groupe');
        if (((mode & 7) & voulu) === voulu) alt.push('autres');
      }
      if (res.classe === 'autres' || res.classe === 'proprietaire') {
        if ((bitsGroupeObj & voulu) === voulu && !dansGroupe(cred, inode.gid)) {
          var u = sys.users[cred.utilisateur];
          var nomG = nomGid(sys, inode.gid);
          if (u && (u.groupes.indexOf(nomG) >= 0 || u.gid === inode.gid)) res.groupePerime = true;
          else res.groupeManquant = true;
        }
      }
      if (res.via === 'acl' && ((res.brut & voulu) === voulu)) res.aclMasque = true;
      if (alt.length) res.alternative = alt;
    }
    return res;
  };
  function lettres(b) { return (b & R ? 'r' : '') + (b & W ? 'w' : '') + (b & X ? 'x' : ''); }

  /* Cause d'un refus de permission → code de diagnostic et localisation. */
  function causeRefus(perm, base, surParent) {
    var ou = Object.assign({ genre: 'chemin', classe: perm.classe }, base);
    if (perm.aclMasque) return { code: 'FS_ACL_MASQUE', ou: Object.assign({}, ou, { genre: 'inode', attribut: 'acl', entree: perm.classe.slice(4) }) };
    if (perm.groupePerime) return { code: 'FS_GROUPE_SESSION_PERIMEE', ou: Object.assign({}, ou, { genre: 'processus', attribut: 'groupes' }) };
    if (perm.groupeManquant) return { code: 'FS_GROUPE_MANQUANT', ou: Object.assign({}, ou, { genre: 'inode', attribut: 'groupe' }) };
    if (perm.alternative && perm.classe === 'proprietaire') return { code: 'FS_CLASSE_PRIORITAIRE', ou: ou };
    if (surParent) return { code: 'FS_PARENT_NON_INSCRIPTIBLE', ou: ou };
    return { code: 'FS_BIT_MODE', ou: ou };
  }

  /* ---- B.4 Résolution de chemin (path_resolution(7)) ----
   * Composant par composant : le répertoire courant doit être un répertoire (ENOTDIR), le
   * processus doit y avoir le droit de traversée x (EACCES, vérifié avant la recherche du nom :
   * may_lookup() dans fs/namei.c), puis le nom doit exister (ENOENT). Un lien symbolique est suivi
   * relativement au répertoire qui le contient (symlink(7)) ; au-delà de 40 liens, ELOOP. Un
   * point de montage mène à la racine du système monté.
   * opts : { suivre (le dernier composant, vrai par défaut), parent (le dernier nom peut manquer),
   * cwd }. Renvoie { ok, ino, dir, nom, etapes, errno?, cause? }. La « cause » porte le code de
   * diagnostic et le « ou » (composant compté à partir de 1 après « / »). */
  FS.resoudre = function (sys, cred, chemin, opts) {
    opts = opts || {};
    var suivre = opts.suivre !== false;
    var original = String(chemin);
    var abs = original.charAt(0) === '/';
    var cheminNorm = abs ? original : normaliser(original, opts.cwd || cred.cwd || '/');
    var pile = [{ ino: sys.racine, rang: 0, chemin: '/' }];
    if (!abs) {
      var parts0 = decouper(opts.cwd || cred.cwd || '/');
      var cur0 = sys.racine;
      for (var j = 0; j < parts0.length; j++) {
        var nx = sys.inodes[cur0].entrees && sys.inodes[cur0].entrees[parts0[j]];
        if (nx === undefined) break;
        var mt0 = montageSur(sys, nx); if (mt0) nx = mt0.racine;
        cur0 = nx;
        pile.push({ ino: cur0, rang: j + 1, chemin: joindre(parts0.slice(0, j + 1)) });
      }
    }
    /* Composants numérotés sur le chemin absolu (ENGINE.md §9) : un chemin relatif commence
     * après les composants du répertoire courant. */
    var base0 = abs ? 0 : pile[pile.length - 1].rang;
    var finSlash = /\/$/.test(original) && decouper(original).length > 0;
    var file = decouper(original).map(function (c, i) { return { nom: c, rang: base0 + i + 1, lien: null }; });
    var etapes = [{ composant: 0, nom: '/', chemin: '/', ino: sys.racine, decision: 'ok' }];
    var nLiens = 0, vus = {};
    function echec(errno, code, ou, constat) {
      return { ok: false, errno: errno, cause: { code: code, ou: Object.assign({ chemin: cheminNorm }, ou), constat: constat }, etapes: etapes, chemin: cheminNorm };
    }
    while (file.length) {
      var it = file.shift();
      var haut = pile[pile.length - 1];
      var cur = sys.inodes[haut.ino];
      if (cur.type !== 'd') {
        etapes.push({ composant: it.rang, nom: it.nom, decision: 'refus', errno: 'ENOTDIR' });
        return echec('ENOTDIR', 'FS_PAS_UN_REPERTOIRE', { genre: 'chemin', composant: haut.rang }, haut.chemin + ' n\'est pas un répertoire.');
      }
      var p = FS.permission(sys, cred, cur, X);
      if (!p.ok) {
        etapes[etapes.length - 1].decision = 'refus';
        etapes[etapes.length - 1].classe = p.classe;
        var c = causeRefus(p, { composant: haut.rang }, false);
        if (c.code === 'FS_BIT_MODE') c.code = 'FS_COMPOSANT_SANS_X';
        c.ou.composantChemin = haut.chemin;
        return echec('EACCES', c.code, c.ou, 'Le répertoire ' + haut.chemin + ' refuse la traversée (x) à ' + (cred.id || cred.utilisateur) + ' : la classe appliquée est « ' + p.classe + ' ».');
      }
      if (it.nom === '.') continue;
      if (it.nom === '..') { if (pile.length > 1) pile.pop(); continue; }
      var enfant = cur.entrees[it.nom];
      var cheminEnfant = (haut.chemin === '/' ? '' : haut.chemin) + '/' + it.nom;
      if (enfant === undefined) {
        if (!file.length && opts.parent) {
          etapes.push({ composant: it.rang, nom: it.nom, chemin: cheminEnfant, ino: null, decision: 'absent' });
          return { ok: true, ino: null, dir: haut.ino, dirRang: haut.rang, dirChemin: haut.chemin, nom: it.nom, etapes: etapes, chemin: cheminNorm, cheminReel: cheminEnfant };
        }
        etapes.push({ composant: it.rang, nom: it.nom, chemin: cheminEnfant, decision: 'refus', errno: 'ENOENT' });
        if (it.lien) {
          var relatif = it.lien.cible.charAt(0) !== '/';
          return echec('ENOENT', relatif ? 'FS_LIEN_RELATIF' : 'FS_LIEN_CASSE', { genre: 'chemin', composant: it.rang, lien: it.lien.chemin },
            'Le lien ' + it.lien.chemin + ' pointe vers « ' + it.lien.cible + ' », qui n\'existe pas une fois résolu depuis ' + it.lien.depuis + '.');
        }
        /* Données cachées sous un point de montage ? */
        var cache = FS.cacheSousMontage(sys, cheminNorm);
        if (cache) return echec('ENOENT', 'FS_MONTAGE_MASQUE', { genre: 'montage', point: cache.point }, cheminNorm + ' n\'est pas visible : le montage sur ' + cache.point + ' le recouvre.');
        return echec('ENOENT', 'FS_CHEMIN_ABSENT', { genre: 'chemin', composant: it.rang }, cheminEnfant + ' n\'existe pas.');
      }
      var mt = montageSur(sys, enfant);
      if (mt) enfant = mt.racine;
      var ei = sys.inodes[enfant];
      etapes.push({ composant: it.rang, nom: it.nom, chemin: cheminEnfant, ino: enfant, type: ei.type, decision: 'ok', montage: mt ? mt.point : undefined });
      if (ei.type === 'l' && (file.length || suivre)) {
        nLiens++;
        if (nLiens > MAXSYMLINKS) {
          etapes[etapes.length - 1].decision = 'refus';
          return echec('ELOOP', 'FS_BOUCLE_LIENS', { genre: 'chemin', composant: it.lien ? it.lien.rang : it.rang, cycle: Object.keys(vus).length },
            'Plus de ' + MAXSYMLINKS + ' liens symboliques suivis en résolvant ' + cheminNorm + '.');
        }
        vus[enfant] = (vus[enfant] || 0) + 1;
        var cible = ei.cible || '';
        if (cible.charAt(0) === '/') pile = [{ ino: sys.racine, rang: 0, chemin: '/' }];
        var lien = { chemin: cheminEnfant, cible: cible, depuis: cible.charAt(0) === '/' ? '/' : haut.chemin, rang: it.lien ? it.lien.rang : it.rang };
        var ajout = decouper(cible).map(function (c2) { return { nom: c2, rang: lien.rang, lien: lien }; });
        file = ajout.concat(file);
        continue;
      }
      /* path_resolution(7) : un chemin terminé par « / » doit désigner un répertoire. */
      if (!file.length && finSlash && ei.type !== 'd' && ei.type !== 'l') {
        etapes[etapes.length - 1].decision = 'refus';
        return echec('ENOTDIR', 'FS_PAS_UN_REPERTOIRE', { genre: 'chemin', composant: it.rang }, cheminEnfant + ' n\'est pas un répertoire.');
      }
      if (!file.length) return { ok: true, ino: enfant, dir: haut.ino, dirRang: haut.rang, dirChemin: haut.chemin, nom: it.nom, etapes: etapes, chemin: cheminNorm, cheminReel: cheminEnfant, rang: it.rang };
      pile.push({ ino: enfant, rang: it.rang, chemin: cheminEnfant });
    }
    /* Chemin vide ou « / » : la racine (ou le répertoire courant). */
    var top = pile[pile.length - 1];
    return { ok: true, ino: top.ino, dir: pile.length > 1 ? pile[pile.length - 2].ino : top.ino, nom: nomDe(top.chemin), etapes: etapes, chemin: cheminNorm, cheminReel: top.chemin, rang: top.rang };
  };
  /* Un chemin absent qui existe dans le système de fichiers recouvert par un montage. */
  FS.cacheSousMontage = function (sys, chemin) {
    var c = normaliser(chemin);
    for (var i = sys.mounts.length - 1; i >= 0; i--) {
      var m = sys.mounts[i];
      if (m.couvre === null || !(c === m.point || c.indexOf(m.point + '/') === 0)) continue;
      var rel = decouper(c).slice(decouper(m.point).length);
      var cur = m.couvre, ok = true;
      for (var k = 0; k < rel.length; k++) {
        var d = sys.inodes[cur];
        if (!d.entrees || d.entrees[rel[k]] === undefined) { ok = false; break; }
        cur = d.entrees[rel[k]];
      }
      if (ok && rel.length) return { point: m.point, ino: cur };
    }
    return null;
  };

  /* ---- B.5 Exécution : identité obtenue (execve(2), capabilities(7), mount(2)) ----
   * Le bit setuid donne l'UID effectif du propriétaire, sauf : sur un script (Linux ignore setuid
   * et setgid des scripts : execve(2), VM : « suid.sh » en 4755 root lancé par alice affiche
   * 1001), sous un montage nosuid (mount(2), MS_NOSUID ; VM : id copié en 4755 sur un tmpfs
   * nosuid ne donne pas euid=0), avec no_new_privs (prctl(2), PR_SET_NO_NEW_PRIVS ; VM :
   * setpriv --no-new-privs). Capabilities après execve (capabilities(7), « Transformation of
   * capabilities during execve() ») :
   *   P'(ambient) = fichier privilégié ? 0 : P(ambient)
   *   P'(permitted) = (P(inheritable) & F(inheritable)) | (F(permitted) & P(bounding)) | P'(ambient)
   *   P'(effective) = F(effective) ? P'(permitted) : P'(ambient)
   * avec, pour un UID réel ou effectif 0, F(inheritable) = F(permitted) = tout, et F(effective)
   * vrai si l'UID effectif est 0. */
  FS.credApresExec = function (cred, inode, montage) {
    var c = clone(cred);
    var script = !!inode.interpreteur || (typeof inode.contenu === 'string' && inode.contenu.indexOf('#!') === 0);
    var bloque = (montage && montage.nosuid) || cred.nnp;
    var raison = [];
    var euid = cred.euid, egid = cred.egid;
    var suidPose = !!(inode.mode & S_ISUID), sgidPose = !!(inode.mode & S_ISGID) && !!(inode.mode & 8);
    var privilegie = false;
    if (suidPose || sgidPose) {
      if (script) raison.push('script');
      else if (montage && montage.nosuid) raison.push('nosuid');
      else if (cred.nnp) raison.push('nnp');
      else { if (suidPose) euid = inode.uid; if (sgidPose) egid = inode.gid; privilegie = true; }
    }
    var fcap = inode.capabilities && !bloque && !script ? inode.capabilities : null;
    if (inode.capabilities && bloque) raison.push(montage && montage.nosuid ? 'nosuid' : 'nnp');
    if (fcap) privilegie = true;
    var Finh = fcap ? fcap.inh : [], Fperm = fcap ? fcap.perm : [], Feff = fcap ? !!fcap.eff : false;
    if (c.uid === 0 || euid === 0) { Finh = CAPS.slice(); Fperm = CAPS.slice(); }
    if (euid === 0) Feff = true;
    var amb = privilegie ? [] : cred.caps.amb.slice();
    var perm = cred.caps.inh.filter(function (x) { return Finh.indexOf(x) >= 0; });
    Fperm.forEach(function (x) { if (perm.indexOf(x) < 0) perm.push(x); });
    amb.forEach(function (x) { if (perm.indexOf(x) < 0) perm.push(x); });
    c.euid = euid; c.suid = euid; c.fsuid = euid; c.egid = egid;
    c.caps = { eff: Feff ? perm.slice() : amb.slice(), perm: perm, inh: cred.caps.inh.slice(), amb: amb };
    c.ignore = raison;
    c.script = script;
    return c;
  };

  /* ---- B.6 Opérations ----
   * FS.operer(sys, cred, op, args) -> { ok, errno?, cause?: { code, ou, constat }, etapes, valeur? }.
   * Modifie sys sur place. Ordre des contrôles, celui du noyau 6.12 (fs/namei.c, fs/open.c) :
   * résolution du chemin (droit x sur chaque répertoire), puis montage en lecture seule (EROFS,
   * sb_permission() et mnt_want_write()), puis attribut immuable (EPERM, inode_permission()),
   * puis contrôle d'accès sur la cible ou le répertoire parent (EACCES, generic_permission()),
   * puis règles propres à l'opération (sticky, EXDEV, lien dur vers un répertoire, inodes). */
  var OPS = {};
  FS.OPERATIONS = OPS;
  FS.operer = function (sys, cred, op, a) {
    var f = OPS[op];
    if (!f) return { ok: false, errno: 'EINVAL', cause: { code: 'FS_OPERATION_INCONNUE', ou: { genre: 'champ', id: 'op' }, constat: 'Opération inconnue : ' + op }, etapes: [] };
    return f(sys, cred, a || {});
  };
  function depuisRes(r) { return { ok: false, errno: r.errno, cause: r.cause, etapes: r.etapes }; }
  function refus(errno, code, ou, constat, etapes) { return { ok: false, errno: errno, cause: { code: code, ou: ou, constat: constat }, etapes: etapes || [] }; }
  function montageInode(sys, inode) { return montageParId(sys, inode.dev); }
  function estImmuable(inode) { return inode.attributs.indexOf('i') >= 0; }
  function estAjoutSeul(inode) { return inode.attributs.indexOf('a') >= 0; }
  function nomActeur(cred) { return cred.id || cred.utilisateur; }
  function refusPerm(perm, r, voulu, surParent, cible) {
    var base = surParent ? { chemin: r.chemin, composant: r.dirRang, composantChemin: r.dirChemin } : { chemin: r.chemin, composant: r.rang };
    if (perm.capSansX) return refus('EACCES', 'FS_BIT_MODE', Object.assign({ genre: 'chemin', classe: 'capability' }, base),
      'Aucun bit x sur ' + r.chemin + ' : même CAP_DAC_OVERRIDE ne donne pas l\'exécution.', r.etapes);
    var c = causeRefus(perm, base, surParent);
    var quoi = surParent ? 'Le répertoire ' + r.dirChemin + ' refuse ' + lettresTexte(voulu) : (cible || r.chemin) + ' refuse ' + lettresTexte(voulu);
    return refus('EACCES', c.code, c.ou, quoi + ' à ' + perm.qui + ' : la classe appliquée est « ' + perm.classe + ' ».', r.etapes);
  }
  function lettresTexte(v) { return 'le droit ' + lettres(v).split('').join(' et '); }
  function perm(sys, cred, inode, voulu) { var p = FS.permission(sys, cred, inode, voulu); p.qui = nomActeur(cred); return p; }
  function controleMontageRo(sys, inode, r) {
    var mt = montageInode(sys, inode);
    if (mt && mt.ro) return refus('EROFS', 'FS_MONTAGE_RO', { genre: 'montage', point: mt.point, option: 'ro', chemin: r.chemin }, mt.point + ' est monté en lecture seule.', r.etapes);
    return null;
  }
  /* notify_change() (fs/attr.c) : changer le mode ou le propriétaire d'un inode immuable ou en
   * ajout seul est refusé (EPERM ; VM : chmod d'un fichier chattr +a refusé à root). */
  function controleAttributs(inode, r) {
    if (estAjoutSeul(inode) && !estImmuable(inode)) return refus('EPERM', 'FS_IMMUABLE', { genre: 'inode', chemin: r.chemin, attribut: 'attributs' }, r.chemin + ' n\'accepte que l\'ajout (attribut a).', r.etapes);
    return controleImmuable(inode, r);
  }
  function controleImmuable(inode, r, chemin) {
    if (estImmuable(inode)) return refus('EPERM', 'FS_IMMUABLE', { genre: 'inode', chemin: chemin || r.chemin, attribut: 'attributs' }, (chemin || r.chemin) + ' porte l\'attribut immuable.', r.etapes);
    return null;
  }
  /* file_remove_privs() (write(2), truncate(2)) : sans CAP_FSETID, setuid tombe, et setgid s'il
   * est accompagné de g+x ; les capabilities de fichier tombent toujours (VM : 4755 → 755). */
  function retirerPrivileges(cred, i) {
    if (i.type !== 'f') return;
    if (!aCap(cred, 'CAP_FSETID')) { i.mode &= ~S_ISUID; if (i.mode & 8) i.mode &= ~S_ISGID; }
    if (i.capabilities) i.capabilities = null;
  }
  function ouvert(sys, ino) { return sys.procs.some(function (p) { return p.fds.some(function (f) { return f.ino === ino; }); }); }
  function liberer(sys, ino) { var i = sys.inodes[ino]; if (i && i.nlink <= 0 && !ouvert(sys, ino)) delete sys.inodes[ino]; }
  FS.ouvert = ouvert;

  /* Espace et inodes d'un montage, comme df et df -i : les fichiers comptent tant qu'ils ont un
   * nom ou un descripteur ouvert (unlink(2)) ; du ne voit que ceux qui ont un nom. */
  FS.usage = function (sys, point) {
    var mt = typeof point === 'object' ? point : montageDuChemin(sys, point);
    var octetsUtil = mt.utilise_base, nIno = mt.inodes_base;
    Object.keys(sys.inodes).forEach(function (k) {
      var i = sys.inodes[k];
      if (i.dev !== mt.id) return;
      if (i.nlink <= 0 && !ouvert(sys, i.ino)) return;
      nIno++;
      /* Blocs de 4 Kio (IO Block de stat, VM) : un fichier non vide occupe au moins un bloc. */
      if (i.type === 'f') octetsUtil += Math.ceil(i.taille / 4096) * 4096;
    });
    var taille = mt.taille !== null ? mt.taille : Math.max(octetsUtil * 4, 10 * 1024 * 1024 * 1024);
    return {
      point: mt.point, source: mt.source, fs: mt.fs, taille: taille, utilise: octetsUtil, libre: Math.max(0, taille - octetsUtil),
      inodes: mt.inodes, inodes_utilises: nIno, inodes_libres: mt.inodes !== null ? Math.max(0, mt.inodes - nIno) : null
    };
  };
  /* du : somme des fichiers qui ont un nom sous le chemin (chaque inode compté une fois). */
  FS.du = function (sys, chemin) {
    var r = FS.resoudre(sys, credRoot(), chemin, { suivre: true });
    if (!r.ok) return 0;
    var vus = {}, total = 0;
    (function tour(ino) {
      if (vus[ino]) return; vus[ino] = true;
      var i = sys.inodes[ino];
      if (i.type === 'f') total += i.taille;
      if (i.type === 'd') Object.keys(i.entrees).forEach(function (n) { var e = i.entrees[n]; var mt = montageSur(sys, e); tour(mt ? mt.racine : e); });
    })(r.ino);
    return total;
  };

  OPS.lire = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    if (i.type === 'd') return refus('EISDIR', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' est un répertoire.', r.etapes);
    var p = perm(sys, cred, i, R);
    if (!p.ok) return refusPerm(p, r, R, false);
    return { ok: true, etapes: r.etapes, valeur: { contenu: i.contenu === null ? '' : i.contenu, ino: r.ino }, classe: p.classe, via: p.via };
  };
  OPS.ecrire = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true, parent: !!a.creer });
    if (!r.ok) return depuisRes(r);
    if (r.ino === null) {
      /* open(2) O_CREAT sans O_EXCL suit un lien pendant et crée sa cible (VM). */
      var c = OPS.creer(sys, cred, { chemin: r.cheminReel || a.chemin, type: 'f', mode: a.mode });
      if (!c.ok) return c;
      r = FS.resoudre(sys, cred, r.cheminReel || a.chemin, { suivre: true });
      var nv = sys.inodes[r.ino];
      nv.contenu = String(a.texte || ''); nv.taille = nv.contenu.length;
      return { ok: true, etapes: r.etapes, valeur: { ino: r.ino, cree: true } };
    }
    var i = sys.inodes[r.ino];
    if (i.type === 'd') return refus('EISDIR', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' est un répertoire.', r.etapes);
    var e = controleMontageRo(sys, i, r) || controleImmuable(i, r);
    if (e) return e;
    var p = perm(sys, cred, i, W);
    if (!p.ok) return refusPerm(p, r, W, false);
    /* open(2) : un fichier « append-only » (chattr +a) refuse une ouverture en écriture sans O_APPEND (EPERM). */
    if (estAjoutSeul(i) && !a.ajout) return refus('EPERM', 'FS_IMMUABLE', { genre: 'inode', chemin: r.chemin, attribut: 'attributs' }, r.chemin + ' n\'accepte que l\'ajout (attribut a).', r.etapes);
    var texte = String(a.texte === undefined ? '' : a.texte);
    retirerPrivileges(cred, i);
    i.contenu = a.ajout ? (i.contenu || '') + texte : texte;
    if (a.tronquer === false && !a.ajout) i.contenu = texte;
    i.taille = i.contenu.length;
    return { ok: true, etapes: r.etapes, valeur: { ino: r.ino }, classe: p.classe, via: p.via };
  };
  OPS.executer = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    /* execve(2) : EACCES si le fichier n'est pas un fichier ordinaire, ou si le système de
     * fichiers est monté noexec (vérifié avant les droits : may_open(), fs/namei.c). */
    if (i.type !== 'f') return refus('EACCES', 'FS_BIT_MODE', { genre: 'chemin', chemin: r.chemin, composant: r.rang, classe: 'type' }, r.chemin + ' n\'est pas un fichier ordinaire.', r.etapes);
    var mt = montageInode(sys, i);
    if (mt.noexec) return refus('EACCES', 'FS_MONTAGE_NOEXEC', { genre: 'montage', point: mt.point, option: 'noexec', chemin: r.chemin }, r.chemin + ' est sur ' + mt.point + ', monté noexec.', r.etapes);
    var p = perm(sys, cred, i, X);
    if (!p.ok) return refusPerm(p, r, X, false);
    var c2 = FS.credApresExec(cred, i, mt);
    /* Un script est lu par son interpréteur, qui tourne avec l'identité de l'appelant : il lui
     * faut aussi le droit r (binfmt_script ; « bash: ./x: Permission denied » sinon). */
    if (c2.script) {
      var pr = perm(sys, cred, i, R);
      if (!pr.ok) return refusPerm(pr, r, R, false);
    }
    return { ok: true, etapes: r.etapes, valeur: { uid: c2.uid, euid: c2.euid, suid: c2.suid, egid: c2.egid, capabilities: c2.caps.eff, ignore: c2.ignore, script: c2.script }, cred: c2, classe: p.classe, via: p.via };
  };
  /* « sh script » : sh est lancé depuis /usr/bin, il ne fait que lire le script (pas de noexec,
   * pas de setuid ; VM : « sh t/deploy.sh » passe sur un tmpfs noexec). */
  OPS.interpreter = function (sys, cred, a) {
    var r = OPS.lire(sys, cred, a);
    if (!r.ok) return r;
    return { ok: true, etapes: r.etapes, valeur: { uid: cred.uid, euid: cred.euid, suid: cred.suid, egid: cred.egid, capabilities: cred.caps.eff, ignore: [], script: true }, cred: clone(cred) };
  };
  OPS.lister = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    if (i.type !== 'd') return { ok: true, etapes: r.etapes, valeur: { noms: [nomDe(r.chemin)], fichier: true } };
    var p = perm(sys, cred, i, R);
    if (!p.ok) return refusPerm(p, r, R, false);
    /* Sans x sur le répertoire, les noms se lisent mais leurs inodes non (VM : « ls -l » montre
     * « -????????? » et « cannot access … Permission denied »). */
    var px = FS.permission(sys, cred, i, X);
    return { ok: true, etapes: r.etapes, valeur: { noms: Object.keys(i.entrees).sort(), details: px.ok }, classe: p.classe };
  };
  OPS.traverser = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    if (i.type !== 'd') return refus('ENOTDIR', 'FS_PAS_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' n\'est pas un répertoire.', r.etapes);
    var p = perm(sys, cred, i, X);
    if (!p.ok) { var e = refusPerm(p, r, X, false); if (e.cause.code === 'FS_BIT_MODE') e.cause.code = 'FS_COMPOSANT_SANS_X'; return e; }
    return { ok: true, etapes: r.etapes, valeur: {} };
  };
  OPS.stat = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: !!a.suivre });
    if (!r.ok) return depuisRes(r);
    return { ok: true, etapes: r.etapes, valeur: { ino: r.ino, inode: clone(sys.inodes[r.ino]) } };
  };
  function controleCreation(sys, cred, r) {
    var dir = sys.inodes[r.dir];
    var e = controleMontageRo(sys, dir, r) || controleImmuable(dir, r, r.dirChemin);
    if (e) return e;
    var p = perm(sys, cred, dir, W | X);
    if (!p.ok) return refusPerm(p, r, W | X, true);
    var mt = montageInode(sys, dir);
    var u = FS.usage(sys, mt);
    if (mt.inodes !== null && u.inodes_utilises >= mt.inodes)
      return refus('ENOSPC', 'FS_INODES_EPUISES', { genre: 'montage', point: mt.point, chemin: r.chemin }, mt.point + ' n\'a plus d\'inode libre (' + u.inodes_utilises + ' utilisés sur ' + mt.inodes + ').', r.etapes);
    return null;
  }
  /* Création (open(2) O_CREAT, mkdir(2)) : mode = demandé & ~umask (umask(2)) ; groupe = celui du
   * répertoire parent s'il porte setgid, sinon le GID effectif ; un sous-répertoire hérite du bit
   * setgid (inode(7), « The set-group-ID bit » ; VM : alice crée f en 644 alice:dev et d en 2755
   * dans un répertoire root:dev 2770). */
  OPS.creer = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: false, parent: true });
    if (!r.ok) return depuisRes(r);
    if (r.ino !== null) return refus('EEXIST', 'FS_EXISTE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' existe déjà.', r.etapes);
    var e = controleCreation(sys, cred, r);
    if (e) return e;
    var dir = sys.inodes[r.dir];
    var type = a.type === 'd' ? 'd' : 'f';
    var demande = a.mode !== undefined ? Mode.lire(a.mode) : (type === 'd' ? 511 : 438);
    var mode = Mode.appliquerUmask(demande, cred.umask);
    var gid = (dir.mode & S_ISGID) ? dir.gid : cred.egid;
    if (type === 'd' && (dir.mode & S_ISGID)) mode |= S_ISGID;
    var ino = nouvelInode(sys, { type: type, mode: mode, uid: cred.fsuid, gid: gid, dev: dir.dev, contenu: type === 'f' ? '' : undefined, taille: type === 'f' ? 0 : undefined });
    dir.entrees[r.nom] = ino;
    if (type === 'd') dir.nlink++;
    return { ok: true, etapes: r.etapes, valeur: { ino: ino, mode: mode, uid: cred.fsuid, gid: gid, demande: demande, umask: cred.umask, setgidParent: !!(dir.mode & S_ISGID) } };
  };
  OPS.mkdir = function (sys, cred, a) { return OPS.creer(sys, cred, Object.assign({}, a, { type: 'd' })); };
  /* Répertoire sticky (inode(7), « The sticky bit ») : seul le propriétaire du fichier, celui du
   * répertoire, ou un processus muni de CAP_FOWNER supprime ou renomme (VM : alice ne supprime
   * pas le fichier de bob dans un répertoire 1777, « Operation not permitted »). */
  function controleSuppression(sys, cred, r) {
    var dir = sys.inodes[r.dir], cible = sys.inodes[r.ino];
    /* rmdir(2), unlink(2), rename(2) : la racine est occupée (EBUSY). */
    if (r.ino === sys.racine) return refus('EBUSY', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: '/', composant: 0 }, '/ est la racine.', r.etapes);
    var e = controleMontageRo(sys, dir, r);
    if (e) return e;
    /* may_delete() : inode_permission(dir) refuse un répertoire immuable (EPERM), puis
     * IS_APPEND(dir) (fs/namei.c ; VM : rm dans un répertoire chattr +i refusé, même en root). */
    if (estImmuable(dir) || estAjoutSeul(dir)) return refus('EPERM', 'FS_IMMUABLE', { genre: 'inode', chemin: r.dirChemin, attribut: 'attributs' }, r.dirChemin + ' porte l\'attribut immuable ou « ajout seul ».', r.etapes);
    var p = perm(sys, cred, dir, W | X);
    if (!p.ok) return refusPerm(p, r, W | X, true);
    if ((dir.mode & S_ISVTX) && cred.fsuid !== cible.uid && cred.fsuid !== dir.uid && !aCap(cred, 'CAP_FOWNER'))
      return refus('EPERM', 'FS_STICKY', { genre: 'chemin', chemin: r.chemin, composant: r.dirRang, composantChemin: r.dirChemin }, r.dirChemin + ' porte le bit sticky et ' + nomActeur(cred) + ' ne possède ni le fichier ni le répertoire.', r.etapes);
    if (estImmuable(cible) || estAjoutSeul(cible)) return refus('EPERM', 'FS_IMMUABLE', { genre: 'inode', chemin: r.chemin, attribut: 'attributs' }, r.chemin + ' porte l\'attribut immuable ou « ajout seul ».', r.etapes);
    return null;
  }
  OPS.supprimer = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: false });
    if (!r.ok) return depuisRes(r);
    var dernier = decouper(a.chemin).pop();
    if (dernier === '.') return refus('EINVAL', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, 'Le dernier composant de ' + a.chemin + ' est « . ».', r.etapes);
    if (dernier === '..') return refus('ENOTEMPTY', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, 'Le dernier composant de ' + a.chemin + ' est « .. ».', r.etapes);
    var cible0 = sys.inodes[r.ino];
    /* rmdir(2) sur autre chose qu'un répertoire : ENOTDIR (VM). */
    if (a.rmdir && cible0 && cible0.type !== 'd') return refus('ENOTDIR', 'FS_PAS_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' n\'est pas un répertoire.', r.etapes);
    /* rm -r doit lire un répertoire non vide pour en connaître les noms (VM : rm -r d'un 0300
     * → « Permission denied »). */
    if (a.recursif && cible0 && cible0.type === 'd' && Object.keys(cible0.entrees).length) {
      var pl = perm(sys, cred, cible0, R | X);
      if (!pl.ok) return refusPerm(pl, r, R | X, false);
    }
    var e = controleSuppression(sys, cred, r);
    if (e) return e;
    var cible = sys.inodes[r.ino], dir = sys.inodes[r.dir];
    if (cible.type === 'd') {
      var noms = Object.keys(cible.entrees);
      if (noms.length && !a.recursif) return refus(a.rmdir ? 'ENOTEMPTY' : 'EISDIR', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' est un répertoire non vide.', r.etapes);
      if (!noms.length && !a.recursif && !a.rmdir) return refus('EISDIR', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: r.chemin, composant: r.rang }, r.chemin + ' est un répertoire.', r.etapes);
      for (var k = 0; k < noms.length; k++) {
        var sous = OPS.supprimer(sys, cred, { chemin: r.chemin.replace(/\/$/, '') + '/' + noms[k], recursif: true });
        if (!sous.ok) return sous;
      }
      delete dir.entrees[r.nom]; dir.nlink--; cible.nlink = 0; liberer(sys, r.ino);
    } else {
      delete dir.entrees[r.nom]; cible.nlink--; liberer(sys, r.ino);
    }
    return { ok: true, etapes: r.etapes, valeur: { nlink: cible.nlink } };
  };
  /* rename(2) : EXDEV entre deux montages, vérifié avant les droits (do_renameat2). */
  OPS.renommer = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: false });
    if (!r.ok) return depuisRes(r);
    var d = FS.resoudre(sys, cred, a.vers, { suivre: false, parent: true });
    if (!d.ok) return depuisRes(d);
    if (sys.inodes[r.dir].dev !== sys.inodes[d.dir].dev) return refus('EXDEV', 'FS_LIEN_DUR_INTER_FS', { genre: 'chemin', chemin: d.chemin, montage: montageInode(sys, sys.inodes[d.dir]).point }, 'Source et destination sont sur deux systèmes de fichiers différents.', r.etapes);
    /* rename(2) : deux liens du même inode, rien à faire, succès. */
    if (d.ino === r.ino) return { ok: true, etapes: r.etapes, valeur: { ino: r.ino, meme: true } };
    var src = sys.inodes[r.ino];
    if (r.ino === sys.racine) return refus('EBUSY', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: '/', composant: 0 }, '/ est la racine.', r.etapes);
    /* Destination sous la source : EINVAL (rename(2)). */
    if (src.type === 'd') {
      var dc = normaliser(d.cheminReel || d.chemin), rc = normaliser(r.cheminReel || r.chemin);
      if (dc.indexOf(rc === '/' ? '/' : rc + '/') === 0) return refus('EINVAL', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: d.chemin }, d.chemin + ' est sous ' + r.chemin + '.', r.etapes);
    }
    if (d.ino !== null) {
      var dst = sys.inodes[d.ino];
      if (src.type !== 'd' && dst.type === 'd') return refus('EISDIR', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: d.chemin, composant: d.rang }, d.chemin + ' est un répertoire.', r.etapes);
      if (src.type === 'd' && dst.type !== 'd') return refus('ENOTDIR', 'FS_PAS_UN_REPERTOIRE', { genre: 'chemin', chemin: d.chemin, composant: d.rang }, d.chemin + ' n\'est pas un répertoire.', r.etapes);
      if (dst.type === 'd' && Object.keys(dst.entrees).length) return refus('ENOTEMPTY', 'FS_EST_UN_REPERTOIRE', { genre: 'chemin', chemin: d.chemin, composant: d.rang }, d.chemin + ' est un répertoire non vide.', r.etapes);
    }
    var e = controleSuppression(sys, cred, r);
    if (e) return e;
    /* vfs_rename() : un répertoire qui change de parent réécrit son « .. » : droit w sur lui. */
    if (src.type === 'd' && r.dir !== d.dir) { var pw = perm(sys, cred, src, W); if (!pw.ok) return refusPerm(pw, r, W, false); }
    var e2 = controleCreation(sys, cred, d);
    if (e2 && e2.errno !== 'ENOSPC') return e2;
    if (d.ino !== null) { var e3 = controleSuppression(sys, cred, d); if (e3) return e3; var dsti = sys.inodes[d.ino]; if (dsti.type === 'd') { dsti.nlink = 0; sys.inodes[d.dir].nlink--; } else dsti.nlink--; liberer(sys, d.ino); }
    var ino = r.ino;
    delete sys.inodes[r.dir].entrees[r.nom];
    sys.inodes[d.dir].entrees[d.nom] = ino;
    if (sys.inodes[ino].type === 'd') { sys.inodes[r.dir].nlink--; sys.inodes[d.dir].nlink++; }
    return { ok: true, etapes: r.etapes, valeur: { ino: ino } };
  };
  /* link(2) : EEXIST, EROFS, puis EXDEV entre montages (do_linkat), puis protected_hardlinks
   * (valeur 1 dans la VM, /proc/sys/fs/protected_hardlinks : sans être propriétaire ni avoir
   * CAP_FOWNER, il faut un fichier ordinaire sans setuid et les droits r et w ; sinon EPERM,
   * may_linkat()), puis droits du répertoire, puis EPERM pour un répertoire (vfs_link()).
   * VM : « ln run.sh t/hl » vers un tmpfs donne « Invalid cross-device link » ; ln refuse un
   * répertoire de lui-même (« hard link not allowed for directory »). */
  OPS['lien-dur'] = function (sys, cred, a) {
    var s = FS.resoudre(sys, cred, a.chemin, { suivre: false });
    if (!s.ok) return depuisRes(s);
    var d = FS.resoudre(sys, cred, a.vers, { suivre: false, parent: true });
    if (!d.ok) return depuisRes(d);
    if (d.ino !== null) return refus('EEXIST', 'FS_EXISTE', { genre: 'chemin', chemin: d.chemin, composant: d.rang }, d.chemin + ' existe déjà.', d.etapes);
    var dir = sys.inodes[d.dir], src = sys.inodes[s.ino];
    var e = controleMontageRo(sys, dir, d);
    if (e) return e;
    if (src.dev !== dir.dev) return refus('EXDEV', 'FS_LIEN_DUR_INTER_FS', { genre: 'chemin', chemin: d.chemin, montage: montageInode(sys, dir).point }, s.chemin + ' et ' + d.chemin + ' sont sur deux systèmes de fichiers différents.', d.etapes);
    if (src.type === 'd') return refus('EPERM', 'FS_LIEN_DUR_REPERTOIRE', { genre: 'chemin', chemin: s.chemin }, s.chemin + ' est un répertoire.', d.etapes);
    if (cred.fsuid !== src.uid && !aCap(cred, 'CAP_FOWNER')) {
      var sur = src.type === 'f' && !(src.mode & S_ISUID) && !((src.mode & S_ISGID) && (src.mode & 8)) && FS.permission(sys, cred, src, R | W).ok;
      if (!sur) return refus('EPERM', 'FS_LIEN_DUR_PROTEGE', { genre: 'inode', chemin: s.chemin, attribut: 'proprio' }, 'protected_hardlinks : ' + nomActeur(cred) + ' ne possède pas ' + s.chemin + ' et n\'y a pas les droits r et w.', d.etapes);
    }
    var ei0 = controleImmuable(dir, d, d.dirChemin);
    if (ei0) return ei0;
    var p = perm(sys, cred, dir, W | X);
    if (!p.ok) return refusPerm(p, d, W | X, true);
    if (estImmuable(src) || estAjoutSeul(src)) return refus('EPERM', 'FS_IMMUABLE', { genre: 'inode', chemin: s.chemin, attribut: 'attributs' }, s.chemin + ' porte l\'attribut immuable.', d.etapes);
    var mt = montageInode(sys, dir);
    dir.entrees[d.nom] = s.ino; src.nlink++;
    void mt;
    return { ok: true, etapes: d.etapes, valeur: { ino: s.ino, nlink: src.nlink } };
  };
  /* symlink(2) : aucun contrôle sur la cible, qui peut ne pas exister ; mode 0777. */
  OPS['lien-symbolique'] = function (sys, cred, a) {
    var d = FS.resoudre(sys, cred, a.vers, { suivre: false, parent: true });
    if (!d.ok) return depuisRes(d);
    if (d.ino !== null) return refus('EEXIST', 'FS_EXISTE', { genre: 'chemin', chemin: d.chemin, composant: d.rang }, d.chemin + ' existe déjà.', d.etapes);
    var e = controleCreation(sys, cred, d);
    if (e) return e;
    var dir = sys.inodes[d.dir];
    var ino = nouvelInode(sys, { type: 'l', mode: 511, uid: cred.fsuid, gid: cred.egid, dev: dir.dev, cible: String(a.cible), taille: String(a.cible).length });
    dir.entrees[d.nom] = ino;
    return { ok: true, etapes: d.etapes, valeur: { ino: ino } };
  };
  function controleProprio(sys, cred, i, r, quoi) {
    if (cred.fsuid !== i.uid && !aCap(cred, 'CAP_FOWNER'))
      return refus('EPERM', 'FS_PROPRIETAIRE', { genre: 'inode', chemin: r.chemin, attribut: 'proprio' }, nomActeur(cred) + ' n\'est pas propriétaire de ' + r.chemin + ' et ne peut pas ' + quoi + '.', r.etapes);
    return null;
  }
  /* chmod(2) : propriétaire ou CAP_FOWNER (EPERM) ; le bit setgid tombe si l'appelant n'est pas
   * dans le groupe du fichier et n'a pas CAP_FSETID (setattr_prepare(), fs/attr.c). Avec une
   * ACL, les bits « groupe » deviennent le masque (acl(5)). */
  OPS.chmod = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    var e = controleMontageRo(sys, i, r) || controleAttributs(i, r) || controleProprio(sys, cred, i, r, 'changer son mode');
    if (e) return e;
    var m = Mode.chmod(i.mode, a.mode, i.type === 'd', cred.umask);
    if (isNaN(m)) return refus('EINVAL', 'FS_MODE_ILLISIBLE', { genre: 'champ', id: 'mode' }, 'Mode illisible : ' + a.mode, r.etapes);
    if ((m & S_ISGID) && !dansGroupe(cred, i.gid) && !aCap(cred, 'CAP_FSETID')) m &= ~S_ISGID;
    var ancienMode = i.mode;
    i.mode = m;
    if (i.acl && i.acl.mask !== null) i.acl.mask = (m >> 3) & 7;
    return { ok: true, etapes: r.etapes, valeur: { mode: m, ancien: ancienMode } };
  };
  /* chown(2) : changer le propriétaire demande CAP_CHOWN ; le propriétaire peut changer le groupe
   * pour un groupe dont il est membre. Sur un fichier non répertoire, setuid tombe, et setgid
   * s'il est accompagné de g+x (chown_common(), fs/open.c ; notify_change(), fs/attr.c). */
  OPS.chown = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    var e = controleMontageRo(sys, i, r) || controleAttributs(i, r);
    if (e) return e;
    var uid = a.proprio !== undefined && a.proprio !== '' ? uidDe(sys, a.proprio) : i.uid;
    var gid = a.groupe !== undefined && a.groupe !== '' ? gidDe(sys, a.groupe) : i.gid;
    if (isNaN(uid) || isNaN(gid)) return refus('EINVAL', 'FS_COMPTE_INCONNU', { genre: 'champ', id: isNaN(uid) ? 'proprio' : 'groupe' }, 'Utilisateur ou groupe inconnu.', r.etapes);
    /* chown_ok() / chgrp_ok() (fs/attr.c) : donner un UID, même inchangé, demande d'être
     * propriétaire ou CAP_CHOWN ; un GID, même inchangé, aussi (VM : alice, chown bob d'un
     * fichier de bob → EPERM). */
    var uidDonne = a.proprio !== undefined && a.proprio !== '', gidDonne = a.groupe !== undefined && a.groupe !== '';
    if (uidDonne && uid === i.uid && cred.fsuid !== i.uid && !aCap(cred, 'CAP_CHOWN')) return refus('EPERM', 'FS_PROPRIETAIRE', { genre: 'inode', chemin: r.chemin, attribut: 'proprio' }, nomActeur(cred) + ' n\'est pas propriétaire de ' + r.chemin + '.', r.etapes);
    if (gidDonne && gid === i.gid && cred.fsuid !== i.uid && !aCap(cred, 'CAP_CHOWN')) return refus('EPERM', 'FS_PROPRIETAIRE', { genre: 'inode', chemin: r.chemin, attribut: 'groupe' }, nomActeur(cred) + ' n\'est pas propriétaire de ' + r.chemin + '.', r.etapes);
    if (uid !== i.uid && !aCap(cred, 'CAP_CHOWN')) return refus('EPERM', 'CAP_MANQUANTE', { genre: 'processus', attribut: 'capabilities', acteur: nomActeur(cred), chemin: r.chemin }, 'Changer le propriétaire demande CAP_CHOWN.', r.etapes);
    if (gid !== i.gid && !aCap(cred, 'CAP_CHOWN') && !(cred.fsuid === i.uid && dansGroupe(cred, gid)))
      return refus('EPERM', 'FS_PROPRIETAIRE', { genre: 'inode', chemin: r.chemin, attribut: 'groupe' }, nomActeur(cred) + ' ne peut pas donner ce groupe à ' + r.chemin + '.', r.etapes);
    i.uid = uid; i.gid = gid;
    /* ATTR_KILL_PRIV : security.capability tombe (capabilities(7) ; VM : getcap vide après chown). */
    if (i.type !== 'd') { i.mode &= ~S_ISUID; if (i.mode & 8) i.mode &= ~S_ISGID; i.capabilities = null; }
    return { ok: true, etapes: r.etapes, valeur: { uid: uid, gid: gid } };
  };
  /* setfacl -m / -x / -b (setfacl(1)) : propriétaire ou CAP_FOWNER ; le masque est recalculé
   * sauf s'il est donné. */
  OPS.setfacl = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    var e = controleMontageRo(sys, i, r) || controleAttributs(i, r) || controleProprio(sys, cred, i, r, 'changer son ACL');
    if (e) return e;
    if (a.tout_retirer) { i.acl = null; return { ok: true, etapes: r.etapes, valeur: {} }; }
    var acl = i.acl ? i.acl : { user: {}, group: {}, groupObj: (i.mode >> 3) & 7, mask: null };
    var masqueDonne = false;
    arr(a.ajouter).forEach(function (t) {
      var p = String(t).split(':'); if (p.length < 3) return;
      var k = p[0].toLowerCase(), q = p[1], b = bitsTexte(p[2]);
      if (k === 'u' || k === 'user') { if (q) acl.user[uidDe(sys, q)] = b; else i.mode = (i.mode & ~448) | (b << 6); }
      else if (k === 'g' || k === 'group') { if (q) acl.group[gidDe(sys, q)] = b; else acl.groupObj = b; }
      else if (k === 'm' || k === 'mask') { acl.mask = b; masqueDonne = true; }
      else if (k === 'o' || k === 'other') i.mode = (i.mode & ~7) | b;
    });
    arr(a.retirer).forEach(function (t) {
      var p = String(t).split(':'); var k = p[0].toLowerCase(), q = p[1];
      if ((k === 'u' || k === 'user') && q) delete acl.user[uidDe(sys, q)];
      if ((k === 'g' || k === 'group') && q) delete acl.group[gidDe(sys, q)];
    });
    if (!masqueDonne) recalculerMasque(acl);
    /* Une ACL étendue le reste après « -x » de sa dernière entrée nommée : le masque est gardé et
     * recalculé, le « + » reste (VM) ; seul « -b » la retire. */
    var etendue = Object.keys(acl.user).length || Object.keys(acl.group).length || (i.acl && arr(a.retirer).length);
    if (etendue && acl.mask === null) acl.mask = acl.groupObj;
    i.acl = etendue ? acl : null;
    if (i.acl) synchroniserMode(i); else i.mode = (i.mode & ~56) | (acl.groupObj << 3);
    return { ok: true, etapes: r.etapes, valeur: {} };
  };
  /* chattr +i / +a : CAP_LINUX_IMMUTABLE (fileattr_set_prepare(), fs/ioctl.c), propriétaire ou
   * CAP_FOWNER. */
  OPS.chattr = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    var e = controleMontageRo(sys, i, r) || controleProprio(sys, cred, i, r, 'changer ses attributs');
    if (e) return e;
    var att = String(a.attribut || 'i');
    if ((att === 'i' || att === 'a') && !aCap(cred, 'CAP_LINUX_IMMUTABLE')) return refus('EPERM', 'CAP_MANQUANTE', { genre: 'processus', attribut: 'capabilities', acteur: nomActeur(cred), chemin: r.chemin }, 'Poser ou retirer l\'attribut ' + att + ' demande CAP_LINUX_IMMUTABLE.', r.etapes);
    var l = i.attributs.filter(function (x) { return x !== att; });
    if (a.ajouter !== false) l.push(att);
    i.attributs = l;
    return { ok: true, etapes: r.etapes, valeur: { attributs: l } };
  };
  /* Tronquer un fichier, y compris par /proc/PID/fd/N (proc(5) : lien « magique » qui ouvre le
   * fichier même supprimé ; « : > /proc/2001/fd/3 » rend l'espace sans arrêter le processus). */
  OPS.tronquer = function (sys, cred, a) {
    var m = /^\/proc\/(\d+)\/fd\/(\d+)$/.exec(String(a.chemin));
    var ino, r = { chemin: a.chemin, etapes: [] };
    if (m) {
      var pr = sys.procs.find(function (p) { return p.pid === +m[1]; });
      var f = pr && pr.fds.find(function (x) { return x.fd === +m[2]; });
      if (!f) return refus('ENOENT', 'FS_CHEMIN_ABSENT', { genre: 'chemin', chemin: a.chemin, composant: 4 }, a.chemin + ' n\'existe pas.', []);
      ino = f.ino;
    } else {
      r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
      if (!r.ok) return depuisRes(r);
      ino = r.ino;
    }
    var i = sys.inodes[ino];
    var e = controleMontageRo(sys, i, r) || controleImmuable(i, r);
    if (e) return e;
    var p = perm(sys, cred, i, W);
    if (!p.ok) return refusPerm(p, Object.assign({ rang: 0 }, r), W, false);
    retirerPrivileges(cred, i);
    i.taille = 0; i.contenu = '';
    return { ok: true, etapes: r.etapes, valeur: { ino: ino } };
  };
  /* kill(2) sur un processus de l'état « système » : même UID réel ou effectif que la cible, ou
   * CAP_KILL (EPERM) ; ses descripteurs se ferment, et un fichier sans nom est enfin libéré. */
  /* utimensat(2) à l'heure courante (touch d'un fichier existant). */
  OPS.horodater = function (sys, cred, a) {
    var r = FS.resoudre(sys, cred, a.chemin, { suivre: true });
    if (!r.ok) return depuisRes(r);
    var i = sys.inodes[r.ino];
    var e = controleMontageRo(sys, i, r) || controleAttributs(i, r);
    if (e) return e;
    if (cred.fsuid !== i.uid && !aCap(cred, 'CAP_FOWNER') && !aCap(cred, 'CAP_DAC_OVERRIDE')) {
      var p = perm(sys, cred, i, W);
      if (!p.ok) return refusPerm(p, r, W, false);
    }
    return { ok: true, etapes: r.etapes, valeur: { ino: r.ino } };
  };
  OPS.kill = function (sys, cred, a) {
    var pid = +a.pid;
    var pr = sys.procs.find(function (p) { return p.pid === pid; });
    if (!pr) return refus('ESRCH', 'PROC_ABSENT', { genre: 'processus', pid: pid }, 'Aucun processus ' + pid + '.', []);
    var uidCible = uidDe(sys, pr.utilisateur);
    if (cred.euid !== uidCible && cred.uid !== uidCible && !aCap(cred, 'CAP_KILL')) return refus('EPERM', 'CAP_MANQUANTE', { genre: 'processus', pid: pid, attribut: 'capabilities', acteur: nomActeur(cred) }, nomActeur(cred) + ' ne peut pas envoyer de signal au processus ' + pid + '.', []);
    /* kill(2) : signal 0, contrôles seuls. */
    if (String(a.signal) === '0') return { ok: true, etapes: [], valeur: { termine: false } };
    var sig = Sig.nom(a.signal || 'TERM');
    if (!sig) return refus('EINVAL', 'PROC_ABSENT', { genre: 'processus', pid: pid }, 'Signal inconnu : ' + a.signal + '.', []);
    /* Dispositions (signal(7)) : ignoré, jeté ; intercepté, le gestionnaire tourne et le
     * processus vit (sauf « puis: exit ») ; SIGKILL et SIGSTOP passent toujours. */
    var dispo = null;
    Object.keys(pr.dispositions || {}).forEach(function (k) { if (Sig.nom(k) === sig) dispo = pr.dispositions[k]; });
    var action = dispo === null ? null : typeof dispo === 'string' ? dispo : (dispo.action || 'gestionnaire');
    if (sig === 'SIGCONT') { if (pr.etat === 'T') pr.etat = pr.etatAvantStop || 'S'; if (action !== 'gestionnaire') return { ok: true, etapes: [], valeur: { termine: false } }; }
    if (sig !== 'SIGKILL' && sig !== 'SIGSTOP' && (action === 'ignore' || (action === 'gestionnaire' && !(dispo && dispo.puis === 'exit')))) return { ok: true, etapes: [], valeur: { termine: false } };
    if (sig === 'SIGCHLD' || sig === 'SIGCONT' || sig === 'SIGWINCH' || sig === 'SIGURG' || arr(pr.ignore).map(Sig.nom).indexOf(sig) >= 0) return { ok: true, etapes: [], valeur: { termine: false } };
    if (sig === 'SIGSTOP' || sig === 'SIGTSTP' || sig === 'SIGTTIN' || sig === 'SIGTTOU') { if (pr.etat !== 'T') pr.etatAvantStop = pr.etat || 'S'; pr.etat = 'T'; return { ok: true, etapes: [], valeur: { termine: false } }; }
    var fds = pr.fds;
    sys.procs = sys.procs.filter(function (p) { return p !== pr; });
    fds.forEach(function (f) { liberer(sys, f.ino); });
    sys.tues = (sys.tues || []).concat([pid]);
    return { ok: true, etapes: [], valeur: { termine: true } };
  };
  OPS.remonter = function (sys, cred, a) {
    var mt = sys.mounts.find(function (m) { return m.point === normaliser(a.point); });
    if (!mt) return refus('EINVAL', 'FS_CHEMIN_ABSENT', { genre: 'montage', point: a.point }, a.point + ' n\'est pas un point de montage.', []);
    if (!aCap(cred, 'CAP_SYS_ADMIN')) return refus('EPERM', 'CAP_MANQUANTE', { genre: 'processus', attribut: 'capabilities', acteur: nomActeur(cred) }, 'mount demande CAP_SYS_ADMIN.', []);
    arr(a.options).forEach(function (o) {
      var paires = { ro: 'rw', rw: 'ro', noexec: 'exec', exec: 'noexec', nosuid: 'suid', suid: 'nosuid' };
      if (paires[o]) mt.options = mt.options.filter(function (x) { return x !== paires[o]; });
      if (mt.options.indexOf(o) < 0) mt.options.push(o);
    });
    mt.ro = mt.options.indexOf('ro') >= 0; mt.noexec = mt.options.indexOf('noexec') >= 0; mt.nosuid = mt.options.indexOf('nosuid') >= 0;
    return { ok: true, etapes: [], valeur: { options: mt.options } };
  };
  OPS.usermod = function (sys, cred, a) {
    if (cred.euid !== 0) return refus('EACCES', 'CAP_MANQUANTE', { genre: 'processus', attribut: 'uid', acteur: nomActeur(cred) }, 'usermod modifie /etc/group : il faut être root.', []);
    var u = sys.users[a.utilisateur];
    if (!u || !has(sys.groups, a.groupe)) return refus('EINVAL', 'FS_COMPTE_INCONNU', { genre: 'champ', id: 'utilisateur' }, 'Utilisateur ou groupe inconnu.', []);
    if (u.groupes.indexOf(a.groupe) < 0) u.groupes.push(a.groupe);
    return { ok: true, etapes: [], valeur: {} };
  };

  /* ---- B.7 Console : commandes simulées sur l'état « système » ----
   * FS.commande(sys, cred, ligne) -> { ok, statut, sortie: [lignes], cred? (si la commande change
   * l'identité : newgrp, umask, reconnexion), resultat }. Messages au format de coreutils 9.7
   * relevé dans la VM (« rm: cannot remove 'X': Permission denied »…). */
  function motsShell(ligne) {
    var out = [], cur = '', q = null, a = false;
    for (var i = 0; i < ligne.length; i++) {
      var c = ligne[i];
      if (q) { if (c === q) q = null; else cur += c; continue; }
      if (c === '\'' || c === '"') { q = c; a = true; continue; }
      if (/\s/.test(c)) { if (cur || a) out.push(cur); cur = ''; a = false; continue; }
      cur += c;
    }
    if (cur || a) out.push(cur);
    return out;
  }
  LS.motsShell = motsShell;
  function msg(r) { return msgErrno(r.errno); }
  FS.commande = function (sys, cred, ligne) {
    var mots = motsShell(trim(ligne));
    var sortie = [];
    function err(t) { sortie.push(t); }
    if (!mots.length) return { ok: true, statut: 0, sortie: [] };
    if (mots[0] === 'sudo') { var c0 = credRoot(); c0.cwd = cred.cwd; var rr = FS.commande(sys, c0, mots.slice(1).map(citer).join(' ')); rr.cred = undefined; return rr; }
    var cmd = mots[0], args = mots.slice(1);
    var opts = args.filter(function (x) { return /^-/.test(x) && x !== '-'; });
    var pos = args.filter(function (x) { return !/^-/.test(x) || x === '-'; });
    var res = null, statut = 0;
    function un(op, a, message) {
      var r = FS.operer(sys, cred, op, a);
      res = r;
      if (!r.ok) { err(message(r)); statut = 1; }
      return r;
    }
    var recursif = opts.some(function (o) { return /^-[a-zA-Z]*[rR]/.test(o); });
    var force = opts.some(function (o) { return /^-[a-zA-Z]*f/.test(o); });
    /* Opérandes manquants et saisies invalides : messages de coreutils 9.7 (VM, C.UTF-8 :
     * guillemets typographiques autour de la valeur), aucun appel système. */
    function aide(t) { err(t); err("Try '" + cmd + " --help' for more information."); statut = 1; return { ok: false, statut: 1, sortie: sortie, resultat: null }; }
    switch (cmd) {
      case 'chmod': {
        /* Le mode peut commencer par « - » (chmod -w f) : seul -R, -v, -c, -f est une option. */
        var cargs = args.filter(function (x) { return !/^-[Rcfv]+$/.test(x) && !/^--/.test(x); });
        if (!cargs.length) return aide('chmod: missing operand');
        var cmode = cargs[0], cfics = cargs.slice(1);
        if (!cfics.length) return aide('chmod: missing operand after ‘' + cmode + '’');
        if (isNaN(Mode.chmod(0, cmode, false, 0))) return aide('chmod: invalid mode: ‘' + cmode + '’');
        /* Clause sans classe limitée par le umask : coreutils le signale et rend 1 (VM :
         * « chmod: w6: new permissions are r--rw-rw-, not r--r--r-- »). */
        var specA = /^[0-7]+$/.test(cmode) ? cmode : cmode.split(',').map(function (x) { return /^[+=-]/.test(x) ? 'a' + x : x; }).join(',');
        cfics.forEach(function (p) {
          var avant = FS.resoudre(sys, cred, p, { suivre: true });
          var r = un('chmod', { chemin: p, mode: cmode }, function (x) { return "chmod: changing permissions of '" + p + "': " + msg(x); });
          if (r.ok && specA !== cmode) {
            var ia = sys.inodes[avant.ino], voulu = Mode.chmod(r.valeur.ancien !== undefined ? r.valeur.ancien : ia.mode, specA, ia.type === 'd', 0);
            if ((voulu & 511) !== (r.valeur.mode & 511)) { err('chmod: ' + p + ': new permissions are ' + Mode.symbolique(r.valeur.mode, 'f').slice(1, 10) + ', not ' + Mode.symbolique(voulu, 'f').slice(1, 10)); statut = 1; }
          }
        });
        break;
      }
      case 'chown': case 'chgrp': {
        if (!pos.length) return aide(cmd + ': missing operand');
        if (pos.length < 2) return aide(cmd + ': missing operand after ‘' + pos[0] + '’');
        var spec = pos[0] || '', pr = cmd === 'chgrp' ? '' : spec.split(':')[0], gr = cmd === 'chgrp' ? spec : (spec.split(':')[1] || '');
        if (pr && isNaN(uidDe(sys, pr))) { err('chown: invalid user: ‘' + spec + '’'); statut = 1; break; }
        if (gr && isNaN(gidDe(sys, gr))) { err(cmd + ': invalid ' + (cmd === 'chgrp' ? 'group' : 'group') + ': ‘' + spec + '’'); statut = 1; break; }
        pos.slice(1).forEach(function (p) { un('chown', { chemin: p, proprio: pr, groupe: gr }, function (r) { return cmd + ": changing " + (cmd === 'chgrp' || !pr ? 'group' : 'ownership') + " of '" + p + "': " + msg(r); }); });
        break;
      }
      case 'setfacl': {
        var i = 0, aj = [], re = [], tout = false;
        while (i < args.length) {
          if (args[i] === '-m') { aj = aj.concat(String(args[i + 1]).split(',')); i += 2; }
          else if (args[i] === '-x') { re = re.concat(String(args[i + 1]).split(',')); i += 2; }
          else if (args[i] === '-b') { tout = true; i++; }
          else break;
        }
        /* Nom inconnu dans une entrée : refus de l'option entière (VM : « setfacl: Option -m:
         * Invalid argument near character 3 », statut 2). */
        var mauvais = null;
        [['-m', aj], ['-x', re]].forEach(function (o) {
          var pos0 = 1;
          o[1].forEach(function (t) {
            var pp = String(t).split(':'), k = (pp[0] || '').toLowerCase(), q = pp[1];
            if (!mauvais && q && (((k === 'u' || k === 'user') && isNaN(uidDe(sys, q))) || ((k === 'g' || k === 'group') && isNaN(gidDe(sys, q))))) mauvais = 'setfacl: Option ' + o[0] + ': Invalid argument near character ' + (pos0 + pp[0].length + 1);
            pos0 += String(t).length + 1;
          });
        });
        if (mauvais) { err(mauvais); statut = 2; break; }
        if (!args.slice(i).length) { err('Usage: setfacl [-bkndRLP] { -m|-M|-x|-X ... } file ...'); err("Try `setfacl --help' for more information."); statut = 2; break; }
        args.slice(i).forEach(function (p) { un('setfacl', { chemin: p, ajouter: aj, retirer: re, tout_retirer: tout }, function (r) { return 'setfacl: ' + p + ': ' + msg(r); }); });
        break;
      }
      case 'chattr': {
        var m = /^([+-])([ia])$/.exec(args[0] || '');
        if (!m) { err('chattr: invalid argument'); statut = 1; break; }
        args.slice(1).forEach(function (p) { un('chattr', { chemin: p, attribut: m[2], ajouter: m[1] === '+' }, function (r) { return 'chattr: ' + msg(r) + ' while setting flags on ' + p; }); });
        break;
      }
      case 'ln': {
        var sym = opts.some(function (o) { return /^-[a-zA-Z]*s/.test(o); });
        if (pos.length < 2) { if (!pos.length) return aide('ln: missing file operand'); }
        /* ln(1) : une destination qui est un répertoire reçoit le lien sous le nom de la cible. */
        if (pos.length < 2) pos.push(nomDe(pos[0]));
        var dl = FS.resoudre(sys, cred, pos[1], { suivre: true });
        if (dl.ok && sys.inodes[dl.ino].type === 'd') pos[1] = pos[1].replace(/\/$/, '') + '/' + nomDe(pos[0]);
        if (force) { var ex = FS.resoudre(sys, cred, pos[1], { suivre: false }); if (ex.ok) FS.operer(sys, cred, 'supprimer', { chemin: pos[1] }); }
        if (sym) un('lien-symbolique', { cible: pos[0], vers: pos[1] }, function (r) { return "ln: failed to create symbolic link '" + pos[1] + "': " + msg(r); });
        else {
          var st = FS.resoudre(sys, cred, pos[0], { suivre: false });
          if (st.ok && sys.inodes[st.ino].type === 'd') { err('ln: ' + pos[0] + ': hard link not allowed for directory'); statut = 1; res = refus('EPERM', 'FS_LIEN_DUR_REPERTOIRE', { genre: 'chemin', chemin: st.chemin }, st.chemin + ' est un répertoire.', st.etapes); break; }
          un('lien-dur', { chemin: pos[0], vers: pos[1] }, function (r) { return "ln: failed to create hard link '" + pos[1] + "' => '" + pos[0] + "': " + msg(r); });
        }
        break;
      }
      case 'rm':
        if (!pos.length && !force) return aide('rm: missing operand');
        pos.forEach(function (p) {
          /* --preserve-root (défaut, rm(1)) et refus de « . » ou « .. » en dernier composant. */
          if (recursif && normaliser(p, cred.cwd) === '/' && opts.indexOf('--no-preserve-root') < 0) { err("rm: it is dangerous to operate recursively on '/'"); err('rm: use --no-preserve-root to override this failsafe'); statut = 1; return; }
          var der = decouper(p).pop();
          if (der === '.' || der === '..') { err("rm: refusing to remove '.' or '..' directory: skipping '" + p + "'"); statut = 1; return; }
          var r = FS.operer(sys, cred, 'supprimer', { chemin: p, recursif: recursif });
          res = r;
          if (!r.ok && !(force && r.errno === 'ENOENT')) { err("rm: cannot remove '" + p + "': " + msg(r)); statut = 1; }
        });
        break;
      case 'rmdir': if (!pos.length) return aide('rmdir: missing operand'); pos.forEach(function (p) { un('supprimer', { chemin: p, rmdir: true }, function (r) { return "rmdir: failed to remove '" + p + "': " + msg(r); }); }); break;
      case 'mkdir': {
        var mi = args.indexOf('-m'); var md = mi >= 0 ? args[mi + 1] : undefined;
        var parents = opts.some(function (o) { return /^-[a-zA-Z]*p/.test(o) || o === '--parents'; });
        var mfics = pos.filter(function (p, k) { return !(mi >= 0 && p === md && args.indexOf(p) === mi + 1) || k > 0 && p !== md; });
        if (!mfics.length) return aide('mkdir: missing operand');
        /* mkdir cite le nom avec les guillemets de la locale (VM : « ‘d’ ») ; -p crée les parents
         * et accepte un répertoire existant (mkdir(1)). */
        mfics.forEach(function (p) {
          if (parents) {
            var parts = decouper(p), cur = p.charAt(0) === '/' ? '' : '.';
            for (var k = 0; k < parts.length; k++) {
              cur = cur + '/' + parts[k];
              var ex = FS.resoudre(sys, cred, cur, { suivre: true });
              if (ex.ok && sys.inodes[ex.ino].type === 'd') continue;
              var cheminP = p.charAt(0) === '/' ? cur : cur.replace(/^\.\//, '');
              var r = un('creer', { chemin: cheminP, type: 'd', mode: k === parts.length - 1 ? md : undefined }, function (x) { return 'mkdir: cannot create directory ‘' + cheminP + '’: ' + msg(x); });
              if (!r.ok) break;
            }
            return;
          }
          un('creer', { chemin: p, type: 'd', mode: md !== undefined ? md : undefined }, function (r) { return 'mkdir: cannot create directory ‘' + p + '’: ' + msg(r); });
        });
        break;
      }
      case 'touch':
        if (!pos.length) return aide('touch: missing file operand');
        pos.forEach(function (p) {
          var ex2 = FS.resoudre(sys, cred, p, { suivre: true });
          /* utimensat(2) à l'heure courante : propriétaire, droit w, CAP_FOWNER ou
           * CAP_DAC_OVERRIDE ; EROFS ; EPERM sur un inode immuable ou en ajout seul (VM). */
          if (ex2.ok) { un('horodater', { chemin: p }, function (r) { return "touch: cannot touch '" + p + "': " + msg(r); }); return; }
          /* Lien pendant : open(2) O_CREAT crée sa cible (VM). */
          un('ecrire', { chemin: p, creer: true, texte: '' }, function (r) { return "touch: cannot touch '" + p + "': " + msg(r); });
        });
        break;
      case 'mv': {
        if (!pos.length) return aide('mv: missing file operand');
        if (pos.length < 2) return aide('mv: missing destination file operand after ‘' + pos[0] + '’');
        var srcMv = pos[0], dstMv = pos[1];
        /* mv(1) : une destination qui est un répertoire reçoit la source sous son nom. */
        var dd0 = FS.resoudre(sys, cred, dstMv, { suivre: true });
        var ss0 = FS.resoudre(sys, cred, srcMv, { suivre: false });
        if (dd0.ok && ss0.ok && dd0.ino === ss0.ino) { err("mv: '" + srcMv + "' and '" + dstMv + "' are the same file"); statut = 1; break; }
        if (dd0.ok && sys.inodes[dd0.ino].type === 'd' && !(ss0.ok && dd0.ino === ss0.ino)) dstMv = dstMv.replace(/\/$/, '') + '/' + nomDe(srcMv);
        var dd1 = FS.resoudre(sys, cred, dstMv, { suivre: false });
        if (dd1.ok && ss0.ok && dd1.ino === ss0.ino) { err("mv: '" + srcMv + "' and '" + dstMv + "' are the same file"); statut = 1; break; }
        var rmv = FS.operer(sys, cred, 'renommer', { chemin: srcMv, vers: dstMv });
        res = rmv;
        /* EXDEV : mv copie puis supprime (coreutils ; VM : mv /tmp/z /srv/…/z réussit). */
        if (!rmv.ok && rmv.errno === 'EXDEV' && ss0.ok && sys.inodes[ss0.ino].type === 'f') {
          var lu = FS.operer(sys, cred, 'lire', { chemin: srcMv });
          var ec = lu.ok ? FS.operer(sys, cred, 'ecrire', { chemin: dstMv, creer: true, texte: lu.valeur.contenu, mode: Mode.octal(sys.inodes[ss0.ino].mode & 4095) }) : lu;
          var su = ec.ok ? FS.operer(sys, cred, 'supprimer', { chemin: srcMv }) : ec;
          rmv = su; res = su;
          if (!su.ok) { err((ec.ok ? "mv: cannot remove '" + srcMv + "': " : "mv: cannot move '" + srcMv + "' to '" + dstMv + "': ") + msg(su)); statut = 1; }
          break;
        }
        if (!rmv.ok) { err(rmv.errno === 'EINVAL' ? "mv: cannot move '" + srcMv + "' to a subdirectory of itself, '" + dstMv + "'" : "mv: cannot move '" + srcMv + "' to '" + dstMv + "': " + msg(rmv)); statut = 1; }
        break;
      }
      case 'cat': pos.forEach(function (p) { var r = un('lire', { chemin: p }, function (x) { return 'cat: ' + p + ': ' + msg(x); }); if (r.ok && r.valeur.contenu) r.valeur.contenu.replace(/\n$/, '').split('\n').forEach(function (l) { sortie.push(l); }); }); break;
      case 'truncate': pos.forEach(function (p) { if (p === '0') return; un('tronquer', { chemin: p }, function (r) { return "truncate: cannot open '" + p + "' for writing: " + msg(r); }); }); break;
      case ':': case '>': case 'true': {
        var m2 = /^\s*(?::|true)?\s*>\s*(\S+)\s*$/.exec(ligne);
        /* « : > f » crée f s'il n'existe pas (bash(1), « Redirecting Output »). */
        if (m2) { if (/^\/proc\//.test(m2[1])) un('tronquer', { chemin: m2[1] }, function (r) { return 'bash: ' + m2[1] + ': ' + msg(r); }); else un('ecrire', { chemin: m2[1], creer: true, texte: '' }, function (r) { return 'bash: ' + m2[1] + ': ' + msg(r); }); }
        break;
      }
      case 'mount': {
        var oi = args.indexOf('-o');
        var o = oi >= 0 ? String(args[oi + 1]).split(',') : [];
        var point = pos.filter(function (p) { return p !== args[oi + 1]; }).pop();
        /* mount(8) : refus en deux lignes, code 32 (« mount failure »), relevé VM. */
        var rm0 = un('remonter', { point: point, options: o.filter(function (x) { return x !== 'remount'; }) }, function (r) { return 'mount: ' + point + ': ' + (r.errno === 'EPERM' ? 'must be superuser to use mount.' : msg(r)); });
        if (!rm0.ok) { err('       dmesg(1) may have more information after failed mount system call.'); statut = 32; }
        break;
      }
      case 'usermod': {
        var gi = args.findIndex(function (x) { return /^-a?G$|^-aG$/.test(x); });
        un('usermod', { utilisateur: pos[pos.length - 1], groupe: args[gi + 1] }, function () { return 'usermod: Permission denied.'; });
        break;
      }
      case 'gpasswd': un('usermod', { utilisateur: args[1], groupe: args[2] }, function () { return 'gpasswd: Permission denied.'; }); break;
      case 'kill': {
        var sg = opts.length ? opts[0].replace(/^-/, '') : 'TERM';
        if (sg === 's' || sg === 'n') sg = args[args.indexOf('-' + sg) + 1];
        var cibles = pos.filter(function (p) { return p !== sg; });
        if (!cibles.length) { err('kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]'); statut = 2; break; }
        if (String(sg) !== '0' && !Sig.nom(sg)) { err('bash: kill: ' + sg + ': invalid signal specification'); statut = 1; break; }
        cibles.filter(function (p) { return /^\d+$/.test(p); }).forEach(function (p) { un('kill', { pid: p, signal: sg }, function (r) { return 'bash: kill: (' + p + ') - ' + msg(r); }); });
        break;
      }
      case 'newgrp': {
        /* newgrp(1) : nouveau shell avec le groupe demandé, si la base des comptes l'accorde. */
        var g = pos[0], u = sys.users[cred.utilisateur];
        if (g && !has(sys.groups, g)) { err('newgrp: no such group'); statut = 1; break; }
        if (!u || (u.groupes.indexOf(g) < 0 && cred.euid !== 0)) { err('newgrp: failed to crypt password with previous salt: Invalid argument'); statut = 1; break; }
        var c2 = clone(cred); c2.egid = gidDe(sys, g); c2.groupes = u.groupes.map(function (x) { return gidDe(sys, x); });
        return { ok: true, statut: 0, sortie: [], cred: c2 };
      }
      case 'reconnexion': case 'login': case 'su': {
        var u2 = sys.users[cred.utilisateur];
        var c3 = clone(cred); c3.groupes = (u2 ? u2.groupes : []).map(function (x) { return gidDe(sys, x); }); c3.egid = u2 ? u2.gid : c3.egid;
        return { ok: true, statut: 0, sortie: [], cred: c3 };
      }
      case 'umask': {
        if (!pos.length) { sortie.push(Mode.octal(cred.umask, 4)); break; }
        var c4 = clone(cred); c4.umask = Mode.lire(pos[0]);
        if (isNaN(c4.umask)) { err('bash: umask: ' + pos[0] + ': octal number out of range'); statut = 1; break; }
        return { ok: true, statut: 0, sortie: [], cred: c4 };
      }
      default:
        return { ok: false, statut: 127, sortie: ['bash: ' + cmd + ': command not found'], inconnue: true };
    }
    return { ok: statut === 0, statut: statut, sortie: sortie, resultat: res };
  };
  function citer(m) { return /[\s'"]/.test(m) ? "'" + m.replace(/'/g, "'\\''") + "'" : m; }

  /* =======================================================================
   * C. PROCESSUS
   * ======================================================================= */

  /* LinuxSim.proc.simuler(scenario) rejoue un programme d'actions horodatées sur une table de
   * processus et renvoie une trace : un instantané par instant, la liste des événements dans
   * l'ordre (pour l'animation pas à pas) et des registres (signaux livrés, fork, exec, fins,
   * EOF, SIGPIPE, erreurs) dont les objectifs et les diagnostics se servent.
   *
   * scenario = { depart: { pid_base, processus: [...], limites?, pids_max?, fichiers? },
   *              programme: [{ t, pid, action, … }], evenements: [{ t, terminal, touche }],
   *              duree?, systeme? (format arbre-fs, pour exec d'un fichier par son chemin) }
   *
   * Temps discret (linux-labo-programme.md §1, « Déterminisme ») : à chaque instant, d'abord
   * les fins d'attente (sommeil, attente noyau), puis les événements du terminal, puis les
   * actions du programme dans l'ordre de la liste. Une action d'un processus bloqué (wait, read),
   * arrêté (T) ou en attente noyau (D) est reportée jusqu'à ce qu'il reprenne. */
  var Proc = LS.proc = {};
  var CAPACITE_TUBE = 65536; /* pipe(7) : « Since Linux 2.6.11, the pipe capacity is 16 pages (65,536 bytes) » */

  function procVivant(p) { return p && p.etat !== 'Z' && p.etat !== 'X'; }
  Proc.statutShell = function (fin) {
    if (!fin) return null;
    /* bash(1), « EXIT STATUS » : « When a command terminates on a fatal signal N, bash uses the
     * value of 128+N as the exit status » (VM : 130, 137, 143, 139). */
    if (fin.signal) return 128 + Sig.numero(fin.signal);
    return fin.code & 255;
  };

  function nouvelEtat(scenario) {
    var dep = scenario.depart || {};
    var st = {
      t: 0, pidSuivant: dep.pid_base !== undefined ? +dep.pid_base : 1000, seq: 0,
      procs: {}, descs: {}, descSuivant: 1, tubes: {}, tubeSuivant: 1, fichiers: {}, terminaux: {},
      ns: { 0: { id: 0, parent: null, init: 1, suivant: 2 } }, nsSuivant: 1,
      evenements: [], signaux: [], forks: [], execs: [], fins: [], eofs: [], sigpipes: [], erreurs: [], ecrasements: [], recoltes: [], reparentages: [],
      pidsMax: dep.pids_max !== undefined && dep.pids_max !== 'max' ? +dep.pids_max : null,
      portNonPrivilegie: dep.ip_unprivileged_port_start !== undefined ? +dep.ip_unprivileged_port_start : 1024,
      systeme: scenario.systeme ? FS.construire(scenario.systeme) : null,
      reportes: []
    };
    Object.keys(dep.fichiers || {}).forEach(function (c) { st.fichiers[c] = String(dep.fichiers[c]); });
    var descTty = {};
    function tty(nom) {
      if (!nom) return null;
      if (!descTty[nom]) {
        var d = nouveauDesc(st, { type: 'terminal', chemin: '/dev/' + nom });
        descTty[nom] = d.id;
        st.terminaux[nom] = { nom: nom, fg: null, session: null, sortie: [], desc: d.id };
      }
      return descTty[nom];
    }
    arr(dep.processus).forEach(function (d) {
      var pid = +d.pid;
      var sysU = st.systeme ? st.systeme.users : null;
      var u = (sysU && sysU[d.utilisateur]) || FS.UTILISATEURS_LABO.find(function (x) { return x.nom === (d.utilisateur || 'root'); }) || { uid: d.uid !== undefined ? +d.uid : 0, gid: 0 };
      var uid = d.uid !== undefined ? +d.uid : u.uid;
      var euid = d.euid !== undefined ? +d.euid : uid;
      var caps = d.capabilities !== undefined ? normCaps(d.capabilities) : (euid === 0 ? CAPS.slice() : []);
      var p = {
        pid: pid, ppid: d.ppid !== undefined ? +d.ppid : 0, pgid: d.pgid !== undefined ? +d.pgid : pid, sid: d.sid !== undefined ? +d.sid : (d.pgid !== undefined ? +d.pgid : pid),
        tty: d.tty || null, comm: d.comm || 'proc', etat: d.etat || 'S', uid: uid, euid: euid, suid: euid, gid: u.gid,
        caps: { eff: caps, perm: caps.slice(), inh: normCaps(d.heritables || []), amb: normCaps(d.ambiantes || []), bnd: CAPS.slice() },
        nnp: !!d.nnp, disp: {}, masque: arr(d.masque).map(Sig.nom).filter(Boolean), pendants: [], fds: {}, fin: null,
        recolte: !!d.recolte, subreaper: !!d.subreaper, interactif: !!d.interactif, shell: !!d.interactif || d.shell === true || /^(ba|da|z)?sh$/.test(d.comm || ''),
        ns: 0, nsEnfants: 0, nspid: {}, attente: null, limites: { nofile: d.limites && d.limites.nofile !== undefined ? +d.limites.nofile : 1024, nproc: d.limites && d.limites.nproc !== undefined ? +d.limites.nproc : null },
        jobs: [], creePar: null, critique: !!d.critique, dernierStatut: null
      };
      p.nspid[0] = pid;
      /* bash(1), « SIGNALS » : un shell interactif ignore SIGTERM et SIGQUIT, intercepte SIGINT et,
       * avec le contrôle des tâches, ignore SIGTTIN, SIGTTOU et SIGTSTP. */
      if (p.interactif) {
        p.disp.SIGTERM = { action: 'ignore', origine: 'shell' }; p.disp.SIGQUIT = { action: 'ignore', origine: 'shell' };
        p.disp.SIGINT = { action: 'gestionnaire', origine: 'shell' };
        ['SIGTTIN', 'SIGTTOU', 'SIGTSTP'].forEach(function (s) { p.disp[s] = { action: 'ignore', origine: 'shell' }; });
      }
      Object.keys(d.dispositions || {}).forEach(function (s) {
        var n = Sig.nom(s); if (!n) return;
        var v = d.dispositions[s];
        p.disp[n] = typeof v === 'string' ? { action: v, origine: 'depart' } : { action: v.action || 'gestionnaire', origine: 'depart', puis: v.puis, code: v.code };
      });
      var t = tty(p.tty);
      if (d.fds) {
        arr(d.fds).forEach(function (f) { p.fds[+f.fd] = { desc: descDepart(st, f, t), cloexec: !!f.cloexec }; });
      } else if (t) { [0, 1, 2].forEach(function (n) { p.fds[n] = { desc: t, cloexec: false }; }); }
      else { var dn = nouveauDesc(st, { type: 'null', chemin: '/dev/null' }).id; [0, 1, 2].forEach(function (n) { p.fds[n] = { desc: dn, cloexec: false }; }); }
      if (p.tty && p.sid === p.pid && st.terminaux[p.tty]) { st.terminaux[p.tty].session = p.sid; if (st.terminaux[p.tty].fg === null) st.terminaux[p.tty].fg = p.pgid; }
      st.procs[pid] = p;
    });
    Object.keys(st.terminaux).forEach(function (n) {
      var term = st.terminaux[n];
      if (term.fg === null) { var p = Object.keys(st.procs).map(function (k) { return st.procs[k]; }).find(function (x) { return x.tty === n; }); if (p) { term.fg = p.pgid; term.session = p.sid; } }
    });
    if (dep.terminal_premier_plan) Object.keys(dep.terminal_premier_plan).forEach(function (n) { if (st.terminaux[n]) st.terminaux[n].fg = +dep.terminal_premier_plan[n]; });
    return st;
  }
  function nouveauDesc(st, d) { var id = st.descSuivant++; d.id = id; d.offset = d.offset || 0; st.descs[id] = d; return d; }
  function descDepart(st, f, tty) {
    if (f.terminal || f.cible === 'terminal') return tty;
    if (f.tube !== undefined) {
      var tid = 'T' + f.tube;
      if (!st.tubes[tid]) st.tubes[tid] = { id: tid, tampon: [], octets: 0 };
      var cle = tid + (f.extremite === 'lecture' || f.extremite === 'r' ? ':r' : ':w');
      st._descTubes = st._descTubes || {};
      if (!st._descTubes[cle]) st._descTubes[cle] = nouveauDesc(st, { type: cle.slice(-1) === 'r' ? 'tube-r' : 'tube-w', tube: tid }).id;
      return st._descTubes[cle];
    }
    if (f.port !== undefined) return nouveauDesc(st, { type: 'socket', port: +f.port }).id;
    if (f.partage !== undefined) {
      st._descPartages = st._descPartages || {};
      if (!st._descPartages[f.partage]) st._descPartages[f.partage] = nouveauDesc(st, { type: f.chemin === '/dev/null' ? 'null' : 'fichier', chemin: f.chemin, append: f.mode === 'a' || !!f.append }).id;
      return st._descPartages[f.partage];
    }
    if (f.chemin === '/dev/null') return nouveauDesc(st, { type: 'null', chemin: '/dev/null' }).id;
    if (f.chemin !== undefined && st.fichiers[f.chemin] === undefined) st.fichiers[f.chemin] = '';
    return nouveauDesc(st, { type: 'fichier', chemin: f.chemin, append: f.mode === 'a' || !!f.append }).id;
  }
  function ev(st, e) { e.seq = ++st.seq; e.t = st.t; st.evenements.push(e); return e; }
  function listeProcs(st) { return Object.keys(st.procs).map(function (k) { return st.procs[k]; }).sort(function (a, b) { return a.pid - b.pid; }); }
  function plusPetitFd(p, min) { var n = min || 0; while (p.fds[n]) n++; return n; }
  function refsTube(st, tid, sens) {
    var n = 0, qui = [];
    listeProcs(st).forEach(function (p) {
      if (!procVivant(p) && p.etat !== 'Z') return;
      Object.keys(p.fds).forEach(function (fd) {
        var d = st.descs[p.fds[fd].desc];
        if (d && d.tube === tid && d.type === (sens === 'r' ? 'tube-r' : 'tube-w')) { n++; qui.push({ pid: p.pid, fd: +fd }); }
      });
    });
    return { n: n, qui: qui };
  }
  Proc.refsTube = refsTube;
  function nsInit(st, p) { return p.ns !== 0 && p.nspid[p.ns] === 1; }
  function estAncetreNs(st, a, b) { /* a est-il un namespace ancêtre strict de b ? */
    var x = st.ns[b] ? st.ns[b].parent : null;
    while (x !== null && x !== undefined) { if (x === a) return true; x = st.ns[x].parent; }
    return false;
  }

  /* ---- C.1 Signaux ----
   * kill(2) : l'émetteur doit avoir CAP_KILL, ou son UID réel ou effectif doit égaler l'UID réel
   * ou sauvegardé de la cible (EPERM sinon). Livraison (signal(7)) : SIGKILL et SIGSTOP ne
   * peuvent être ni interceptés, ni bloqués, ni ignorés ; un signal bloqué reste en attente ; un
   * processus en sommeil ininterruptible (D) ne traite ses signaux qu'à la fin de l'attente ;
   * le PID 1 d'un namespace ne reçoit que les signaux pour lesquels il a un gestionnaire, sauf
   * SIGKILL et SIGSTOP venus d'un namespace ancêtre (pid_namespaces(7)). */
  function envoyer(st, emetteur, cible, sig, rang) {
    sig = Sig.nom(sig);
    var cibles;
    var s = String(cible);
    if (/^-\d+$/.test(s)) cibles = listeProcs(st).filter(function (p) { return p.pgid === -(+s) && p.etat !== 'X'; });
    else cibles = [st.procs[+s]].filter(function (p) { return p && p.etat !== 'X'; });
    if (!cibles.length) { erreur(st, emetteur, 'ESRCH', rang, 'kill'); return []; }
    var issues = [];
    cibles.forEach(function (p) {
      if (emetteur && emetteur.caps.eff.indexOf('CAP_KILL') < 0 && emetteur.euid !== 0 &&
        [emetteur.uid, emetteur.euid].indexOf(p.uid) < 0 && [emetteur.uid, emetteur.euid].indexOf(p.suid) < 0 &&
        !(sig === 'SIGCONT' && emetteur.sid === p.sid)) {
        erreur(st, emetteur, 'EPERM', rang, 'kill'); return;
      }
      var ancetre = emetteur ? estAncetreNs(st, emetteur.ns, p.ns) : true;
      issues.push(livrer(st, p, sig, { de: emetteur ? emetteur.pid : null, rang: rang, ancetre: ancetre, groupe: /^-/.test(s) }));
    });
    return issues;
  }
  function noter(st, p, sig, issue, info, cause) {
    var r = { t: st.t, pid: p.pid, signal: sig, issue: issue, cause: cause || null, de: info.de, rang: info.rang, origineDisposition: p.disp[sig] ? p.disp[sig].origine : 'defaut', groupe: !!info.groupe };
    st.signaux.push(r);
    ev(st, { type: 'signal', pid: p.pid, signal: sig, issue: issue, de: info.de, rang: info.rang, texte: sig + ' → ' + p.pid + ' (' + p.comm + ') : ' + issue + (cause ? ' (' + cause + ')' : '') });
    return r;
  }
  function livrer(st, p, sig, info) {
    info = info || {};
    if (p.etat === 'Z') return noter(st, p, sig, 'sans-effet', info, 'zombie');
    var disp = p.disp[sig] || { action: 'defaut', origine: 'defaut' };
    if (nsInit(st, p) || (p.ns === 0 && p.pid === 1 && p.nspid[0] === 1)) {
      var force = Sig.nonInterceptable(sig) && info.ancetre && p.ns !== 0;
      if (disp.action !== 'gestionnaire' && !force) return noter(st, p, sig, 'ignore', info, 'pid1');
    }
    if (p.etat === 'D') { p.pendants.push(sig); return noter(st, p, sig, 'en-attente', info, 'etat-d'); }
    if (sig === 'SIGKILL') { mourir(st, p, { signal: sig }); return noter(st, p, sig, 'termine', info, null); }
    if (sig === 'SIGSTOP') { arreter(st, p); return noter(st, p, sig, 'arrete', info, null); }
    if (sig === 'SIGCONT') {
      var etaitArrete = p.etat === 'T';
      if (etaitArrete) { p.etat = p.etatAvantStop || 'R'; ev(st, { type: 'etat', pid: p.pid, etat: p.etat, texte: p.pid + ' reprend' }); }
      p.pendants = p.pendants.filter(function (x) { return ['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU'].indexOf(x) < 0; });
      if (p.masque.indexOf(sig) >= 0) { p.pendants.push(sig); return noter(st, p, sig, etaitArrete ? 'continue' : 'en-attente', info, 'masque'); }
      if (disp.action === 'gestionnaire') return noter(st, p, sig, 'gestionnaire', info, null);
      return noter(st, p, sig, etaitArrete ? 'continue' : 'ignore', info, etaitArrete ? null : 'defaut-ignore');
    }
    if (p.masque.indexOf(sig) >= 0) { p.pendants.push(sig); return noter(st, p, sig, 'en-attente', info, 'masque'); }
    return traiter(st, p, sig, disp, info);
  }
  function traiter(st, p, sig, disp, info) {
    if (disp.action === 'ignore') return noter(st, p, sig, 'ignore', info, disp.origine === 'heritee-async' ? 'ignore-herite' : (disp.origine === 'nohup' ? 'nohup' : 'ignore'));
    if (disp.action === 'gestionnaire') {
      var r = noter(st, p, sig, 'gestionnaire', info, null);
      if (disp.puis === 'exit' || disp.puis === 'sortie') mourir(st, p, { code: disp.code !== undefined ? +disp.code : 0 });
      return r;
    }
    var def = Sig.defaut(sig);
    /* Shell interactif qui reçoit SIGHUP : il le renvoie à toutes ses tâches, puis se termine
     * (bash(1), « SIGNALS » : « Before exiting, an interactive shell resends the SIGHUP to all
     * jobs, running or stopped »). */
    if (sig === 'SIGHUP' && p.interactif) {
      var r2 = noter(st, p, sig, 'termine', info, null);
      p.jobs.slice().forEach(function (pg) { if (listeProcs(st).some(function (q) { return q.pgid === pg && procVivant(q); })) envoyer(st, p, -pg, 'SIGHUP', info.rang); });
      mourir(st, p, { signal: sig });
      return r2;
    }
    if (def === 'term' || def === 'core') { mourir(st, p, { signal: sig }); return noter(st, p, sig, 'termine', info, null); }
    if (def === 'stop') { arreter(st, p); return noter(st, p, sig, 'arrete', info, null); }
    return noter(st, p, sig, 'ignore', info, 'defaut-ignore');
  }
  function arreter(st, p) {
    if (p.etat !== 'T') { p.etatAvantStop = p.etat; p.etat = 'T'; ev(st, { type: 'etat', pid: p.pid, etat: 'T', texte: p.pid + ' est arrêté (T)' }); }
    /* bash(1), « JOB CONTROL » : une tâche de premier plan arrêtée rend la main au shell, qui
     * reprend le terminal (wait(2), WUNTRACED) ; la tâche reste dans la liste des tâches. */
    var parent = st.procs[p.ppid];
    if (parent && procVivant(parent) && parent.attente && parent.attente.type === 'job' && parent.attente.pgid === p.pgid) {
      var vivants = listeProcs(st).filter(function (q) { return q.pgid === p.pgid && procVivant(q); });
      if (vivants.every(function (q) { return q.etat === 'T'; })) {
        var term = parent.tty ? st.terminaux[parent.tty] : null;
        if (term) term.fg = parent.pgid;
        parent.attente = null; parent.etat = 'S';
        ev(st, { type: 'etat', pid: parent.pid, etat: 'S', texte: 'le shell ' + parent.pid + ' reprend la main : la tâche ' + p.pgid + ' est arrêtée' });
      }
    }
  }
  function delivrerPendants(st, p) {
    if (!procVivant(p) || p.etat === 'D') return;
    var restants = [];
    var liste = p.pendants; p.pendants = [];
    liste.forEach(function (sig) {
      if (!procVivant(p)) return;
      if (p.masque.indexOf(sig) >= 0) { restants.push(sig); return; }
      var info = { de: null, rang: null, ancetre: true, differe: true };
      if (sig === 'SIGKILL') { mourir(st, p, { signal: sig }); noter(st, p, sig, 'termine', info, 'differe'); return; }
      if (sig === 'SIGSTOP') { arreter(st, p); noter(st, p, sig, 'arrete', info, 'differe'); return; }
      traiter(st, p, sig, p.disp[sig] || { action: 'defaut', origine: 'defaut' }, info);
    });
    p.pendants = p.pendants.concat(restants);
  }

  /* ---- C.2 Fin, zombie, orphelin, récolte ----
   * _exit(2) : les descripteurs sont fermés ; les enfants passent au « subreaper » vivant le plus
   * proche (prctl(2), PR_SET_CHILD_SUBREAPER), sinon au PID 1 de leur namespace (VM : un orphelin
   * d'une session ssh est repris par systemd, PID 1) ; le parent reçoit SIGCHLD ; si le
   * processus est un processus de contrôle, SIGHUP part au groupe de premier plan de son
   * terminal. wait(2) : l'enfant terminé reste zombie (Z) tant que le parent ne l'a pas attendu,
   * sauf si le parent ignore explicitement SIGCHLD. Fin du PID 1 d'un namespace : tous les
   * processus du namespace reçoivent SIGKILL (pid_namespaces(7)). */
  function mourir(st, p, fin) {
    if (!procVivant(p)) return;
    p.fin = fin; p.etat = 'Z'; p.attente = null;
    st.fins.push({ t: st.t, pid: p.pid, fin: fin, statut: Proc.statutShell(fin) });
    ev(st, { type: 'exit', pid: p.pid, fin: fin, statut: Proc.statutShell(fin), texte: p.pid + ' (' + p.comm + ') se termine : ' + (fin.signal ? 'tué par ' + fin.signal : 'code ' + fin.code) });
    Object.keys(p.fds).forEach(function (fd) { fermerFd(st, p, +fd, true); });
    if (nsInit(st, p)) {
      listeProcs(st).forEach(function (q) { if (q !== p && procVivant(q) && (q.ns === p.ns || estAncetreNs(st, p.ns, q.ns))) { mourir(st, q, { signal: 'SIGKILL' }); q.etat = 'X'; ev(st, { type: 'recolte', pid: q.pid, par: p.pid, texte: q.pid + ' tué avec son namespace' }); } });
    }
    listeProcs(st).forEach(function (c) {
      if (c.ppid !== p.pid || c.etat === 'X' || c === p) return;
      var reaper = trouverReaper(st, p);
      var ancien = c.ppid;
      c.ppid = reaper ? reaper.pid : 0;
      st.reparentages.push({ t: st.t, pid: c.pid, ancien: ancien, nouveau: c.ppid });
      ev(st, { type: 'orphelin', pid: c.pid, nouveauParent: c.ppid, texte: c.pid + ' devient orphelin, adopté par ' + c.ppid });
      if (c.etat === 'Z' && reaper) verifierRecolte(st, reaper, c);
    });
    if (p.tty && p.sid === p.pid) {
      var term = st.terminaux[p.tty];
      if (term && term.fg !== null && term.fg !== p.pgid) envoyer(st, null, -term.fg, 'SIGHUP', null);
      if (term) { term.session = null; }
      listeProcs(st).forEach(function (q) { if (q.sid === p.sid) q.tty = null; });
    }
    var parent = st.procs[p.ppid];
    if (parent && procVivant(parent)) verifierRecolte(st, parent, p);
    else if (!parent) { p.etat = 'X'; }
  }
  function trouverReaper(st, p) {
    var a = st.procs[p.ppid];
    while (a && a.ns === p.ns) {
      if (a.subreaper && procVivant(a)) return a;
      a = st.procs[a.ppid];
    }
    var ns = st.ns[p.ns];
    var init = listeProcs(st).find(function (q) { return q.ns === p.ns && q.nspid[p.ns] === 1 && procVivant(q); });
    if (init && init !== p) return init;
    if (ns && ns.parent !== null) { var x = listeProcs(st).find(function (q) { return q.nspid[0] === 1; }); return x || null; }
    return st.procs[1] && st.procs[1] !== p ? st.procs[1] : null;
  }
  function verifierRecolte(st, parent, enfant) {
    var dispChld = parent.disp.SIGCHLD;
    if ((dispChld && dispChld.action === 'ignore') || parent.recolte) {
      recolter(st, parent, enfant, parent.recolte ? 'recolte' : 'sigchld-ignore');
      /* wait(2), NOTES : avec SIGCHLD ignoré, wait bloque jusqu'à la fin de tous les enfants,
       * puis échoue en ECHILD (VM). */
      if (!parent.recolte && parent.attente && parent.attente.type === 'wait') {
        var cb = parent.attente.cible;
        var restent = listeProcs(st).some(function (c) { return c.ppid === parent.pid && c.etat !== 'X' && (cb === undefined || cb === -1 || c.pid === +cb); });
        if (!restent) { var rg = parent.attente.rang; parent.attente = null; parent.etat = 'R'; erreur(st, parent, 'ECHILD', rg, 'wait'); ev(st, { type: 'etat', pid: parent.pid, etat: 'R', texte: parent.pid + ' sort de wait (ECHILD)' }); }
      }
      return;
    }
    /* Pipeline d'un shell non interactif : le shell attend tous les étages, le statut est celui
     * du dernier (bash(1), « Pipelines » ; VM : sh -c "sleep 2 | true" dure 2 s). */
    if (parent.attente && parent.attente.type === 'wait' && parent.attente.cibles && parent.attente.cibles.indexOf(enfant.pid) >= 0) {
      recolter(st, parent, enfant, 'wait');
      var at = parent.attente;
      at.statuts[enfant.pid] = Proc.statutShell(enfant.fin);
      at.cibles = at.cibles.filter(function (x) { return x !== enfant.pid; });
      if (!at.cibles.length) {
        parent.dernierStatut = at.statuts[at.dernier];
        parent.attente = null; parent.etat = 'R';
        ev(st, { type: 'etat', pid: parent.pid, etat: 'R', texte: parent.pid + ' sort de wait' });
      }
      return;
    }
    if (parent.attente && parent.attente.type === 'wait' && !parent.attente.cibles && (parent.attente.cible === undefined || parent.attente.cible === -1 || +parent.attente.cible === enfant.pid)) {
      recolter(st, parent, enfant, 'wait');
      parent.attente = null; parent.etat = 'R';
      ev(st, { type: 'etat', pid: parent.pid, etat: 'R', texte: parent.pid + ' sort de wait' });
      return;
    }
    if (parent.attente && parent.attente.type === 'job' && enfant.pgid === parent.attente.pgid) {
      recolter(st, parent, enfant, 'job');
      if (!listeProcs(st).some(function (q) { return q.pgid === parent.attente.pgid && (procVivant(q) || q.etat === 'Z'); })) {
        var term = parent.tty ? st.terminaux[parent.tty] : null;
        if (term) term.fg = parent.pgid;
        parent.attente = null; parent.etat = 'S';
        ev(st, { type: 'etat', pid: parent.pid, etat: 'S', texte: 'le shell ' + parent.pid + ' reprend la main' });
      }
      return;
    }
    if (dispChld && dispChld.action === 'gestionnaire') noter(st, parent, 'SIGCHLD', 'gestionnaire', { de: enfant.pid }, null);
    ev(st, { type: 'zombie', pid: enfant.pid, parent: parent.pid, texte: enfant.pid + ' est zombie (Z) : ' + parent.pid + ' ne l\'a pas encore attendu' });
  }
  function recolter(st, parent, enfant, comment) {
    enfant.etat = 'X';
    var s = Proc.statutShell(enfant.fin);
    if (comment === 'wait' || comment === 'job') parent.dernierStatut = s;
    st.recoltes.push({ t: st.t, pid: enfant.pid, par: parent.pid, comment: comment, statut: s });
    ev(st, { type: 'recolte', pid: enfant.pid, par: parent.pid, statut: s, texte: parent.pid + ' récolte ' + enfant.pid + ' (statut ' + s + ')' });
  }

  /* ---- C.3 Descripteurs et tubes ----
   * pipe(7) : un lecteur obtient la fin de fichier quand toutes les extrémités d'écriture sont
   * fermées ; écrire dans un tube sans lecteur envoie SIGPIPE (et EPIPE si le signal est ignoré
   * ou intercepté). open(2) : deux ouvertures séparées ont chacune leur position ; un fork partage
   * la même description et donc la même position (fork(2)) ; O_APPEND place chaque écriture en
   * fin de fichier. execve(2) : les descripteurs marqués close-on-exec sont fermés. */
  function fermerFd(st, p, fd, silencieux) {
    var e = p.fds[fd];
    if (!e) return false;
    delete p.fds[fd];
    var d = st.descs[e.desc];
    if (!silencieux) ev(st, { type: 'close', pid: p.pid, fd: fd, texte: p.pid + ' ferme le descripteur ' + fd });
    if (d && d.type === 'tube-w') reveillerLecteurs(st, d.tube);
    if (d && d.type === 'tube-r') reveillerEcrivains(st, d.tube);
    return true;
  }
  function reveillerLecteurs(st, tid) {
    listeProcs(st).forEach(function (q) {
      if (q.attente && q.attente.type === 'read' && procVivant(q)) {
        var e = q.fds[q.attente.fd];
        var d = e && st.descs[e.desc];
        if (d && d.tube === tid) lireTube(st, q, q.attente.fd, q.attente);
      }
    });
  }
  function lireTube(st, p, fd, a) {
    var d = st.descs[p.fds[fd].desc], tube = st.tubes[d.tube];
    if (tube.tampon.length) {
      var lu = tube.tampon.splice(0);
      tube.octets = 0;
      ev(st, { type: 'read', pid: p.pid, fd: fd, donnees: lu.join(''), texte: p.pid + ' lit ' + lu.length + ' écriture(s) sur le descripteur ' + fd });
      reveillerEcrivains(st, d.tube);
      if (!a.jusqua_eof) { p.attente = null; p.etat = 'R'; return; }
    }
    var w = refsTube(st, d.tube, 'w');
    if (w.n === 0) {
      st.eofs.push({ t: st.t, pid: p.pid, fd: fd });
      ev(st, { type: 'eof', pid: p.pid, fd: fd, texte: p.pid + ' obtient la fin de fichier sur le descripteur ' + fd });
      p.attente = null; p.etat = 'R';
      if (a.puis === 'exit' || a.puis === 'sortie') mourir(st, p, { code: 0 });
      return;
    }
    p.attente = { type: 'read', fd: fd, jusqua_eof: !!a.jusqua_eof, puis: a.puis, ecrivains: w.qui };
    if (p.etat !== 'S') { p.etat = 'S'; ev(st, { type: 'etat', pid: p.pid, etat: 'S', texte: p.pid + ' attend des données sur le descripteur ' + fd + ' (un écrivain le garde ouvert)' }); }
  }
  /* Écrivains bloqués sur un tube : de la place s'est libérée, ou le dernier lecteur est parti
   * (SIGPIPE, pipe(7)). */
  function reveillerEcrivains(st, tid) {
    listeProcs(st).forEach(function (q) {
      if (!procVivant(q) || !q.attente || q.attente.type !== 'ecriture' || q.attente.tube !== tid) return;
      var tb = st.tubes[tid], at = q.attente;
      if (refsTube(st, tid, 'r').n === 0) {
        q.attente = null; q.etat = 'R';
        st.sigpipes.push({ t: st.t, pid: q.pid, fd: at.fd, rang: at.rang });
        var iss = livrer(st, q, 'SIGPIPE', { de: null, rang: at.rang, ancetre: true });
        if (procVivant(q)) erreur(st, q, 'EPIPE', at.rang, 'write', { issue: iss.issue });
        return;
      }
      var pris = Math.min(Math.max(0, CAPACITE_TUBE - tb.octets), at.reste);
      if (pris > 0) { tb.tampon.push('[' + pris + ' octets]'); tb.octets += pris; at.reste -= pris; }
      if (at.reste <= 0) { q.attente = null; q.etat = 'R'; ev(st, { type: 'etat', pid: q.pid, etat: 'R', texte: q.pid + ' finit son écriture dans le tube' }); }
    });
  }
  function erreur(st, p, errno, rang, action, extra) {
    var e = Object.assign({ t: st.t, pid: p ? p.pid : null, errno: errno, rang: rang, action: action }, extra || {});
    st.erreurs.push(e);
    ev(st, { type: 'erreur', pid: e.pid, errno: errno, rang: rang, texte: (p ? p.pid + ' : ' : '') + action + ' échoue : ' + errno + ' (' + msgErrno(errno) + ')' });
    return e;
  }
  function allouerFd(st, p, voulu, rang, action) {
    var fd = voulu !== undefined ? +voulu : plusPetitFd(p, 0);
    if (fd >= p.limites.nofile) { erreur(st, p, 'EMFILE', rang, action, { limite: p.limites.nofile }); return null; }
    if (p.fds[fd]) fermerFd(st, p, fd, true);
    return fd;
  }

  /* ---- C.4 Actions ---- */
  var ACTIONS = Proc.ACTIONS = {};
  ACTIONS.fork = function (st, p, a) {
    /* RLIMIT_NPROC (getrlimit(2)) : fork échoue en EAGAIN quand l'utilisateur réel a déjà autant de
     * processus ; root (CAP_SYS_RESOURCE ou CAP_SYS_ADMIN) n'est pas limité. pids.max (cgroup v2,
     * docs.kernel.org admin-guide/cgroup-v2, « PID ») : fork échoue en EAGAIN au-delà. */
    var meme = listeProcs(st).filter(function (q) { return q.uid === p.uid && q.etat !== 'X'; }).length;
    if (p.limites.nproc !== null && meme >= p.limites.nproc && p.caps.eff.indexOf('CAP_SYS_RESOURCE') < 0 && p.caps.eff.indexOf('CAP_SYS_ADMIN') < 0) { erreur(st, p, 'EAGAIN', a.rang, 'fork', { limite: 'nproc' }); return; }
    if (st.pidsMax !== null && listeProcs(st).filter(function (q) { return q.etat !== 'X'; }).length >= st.pidsMax) { erreur(st, p, 'EAGAIN', a.rang, 'fork', { limite: 'pids.max' }); return; }
    var pid = st.pidSuivant++;
    var c = clone(p);
    c.pid = pid; c.ppid = p.pid; c.etat = 'R'; c.pendants = []; c.fin = null; c.attente = null; c.jobs = []; c.recolte = false; c.subreaper = false;
    c.creePar = { pid: p.pid, rang: a.rang, t: st.t }; c.dernierStatut = null; c.interactif = false;
    c.ns = p.nsEnfants; c.nsEnfants = p.nsEnfants; c.nspid = {};
    var chaine = [], x = c.ns;
    while (x !== null && x !== undefined) { chaine.push(x); x = st.ns[x].parent; }
    chaine.forEach(function (n) { c.nspid[n] = n === 0 ? pid : st.ns[n].suivant++; });
    st.procs[pid] = c;
    st.forks.push({ t: st.t, parent: p.pid, enfant: pid, rang: a.rang });
    ev(st, { type: 'fork', pid: p.pid, enfant: pid, rang: a.rang, texte: p.pid + ' crée ' + pid + ' par fork' + (c.ns ? ' (PID ' + c.nspid[c.ns] + ' dans son namespace)' : '') });
    return c;
  };
  ACTIONS.exec = function (st, p, a) {
    var avant = { caps: p.caps.eff.slice(), disp: clone(p.disp) };
    Object.keys(p.fds).forEach(function (fd) { if (p.fds[fd].cloexec) { fermerFd(st, p, +fd, true); ev(st, { type: 'close', pid: p.pid, fd: +fd, cloexec: true, texte: 'execve ferme le descripteur ' + fd + ' (close-on-exec)' }); } });
    var remis = [];
    Object.keys(p.disp).forEach(function (s) { if (p.disp[s].action === 'gestionnaire') { p.disp[s] = { action: 'defaut', origine: 'exec' }; remis.push(s); } });
    /* Identité : fichier exécuté (setuid, capabilities de fichier), par chemin dans « systeme » ou
     * décrit sur place ; sinon un exécutable ordinaire 0755 de root. */
    var inode = { type: 'f', mode: Mode.lire('0755'), uid: 0, gid: 0, capabilities: null, interpreteur: null }, montage = null;
    if (a.fichier && typeof a.fichier === 'object') {
      inode = { type: 'f', mode: Mode.lire(a.fichier.mode || '0755'), uid: FS.uidDe(st.systeme || { users: {} }, a.fichier.proprio || 'root'), gid: 0, interpreteur: a.fichier.script ? '/bin/sh' : null,
        capabilities: a.fichier.capabilities ? Object.assign(capsFichier(a.fichier.capabilities), a.fichier.effectif === false ? { eff: false } : {}) : null };
      if (isNaN(inode.uid)) inode.uid = (FS.UTILISATEURS_LABO.find(function (u) { return u.nom === a.fichier.proprio; }) || { uid: 0 }).uid;
      montage = { nosuid: !!a.fichier.nosuid };
    } else if (a.fichier && st.systeme) {
      var r = FS.resoudre(st.systeme, FS.credRoot(), a.fichier, { suivre: true });
      if (r.ok) { inode = st.systeme.inodes[r.ino]; montage = montageParId(st.systeme, inode.dev); }
    }
    var cred = { uid: p.uid, euid: p.euid, suid: p.suid, egid: p.gid, caps: { eff: p.caps.eff, perm: p.caps.perm, inh: p.caps.inh, amb: p.caps.amb }, nnp: p.nnp };
    var c2 = FS.credApresExec(cred, inode, montage);
    p.euid = c2.euid; p.suid = c2.suid; p.caps = { eff: c2.caps.eff, perm: c2.caps.perm, inh: c2.caps.inh, amb: c2.caps.amb, bnd: p.caps.bnd };
    if (a.comm) p.comm = a.comm;
    var perdues = avant.caps.filter(function (x) { return p.caps.eff.indexOf(x) < 0; });
    st.execs.push({ t: st.t, pid: p.pid, rang: a.rang, gestionnairesRemis: remis, capsPerdues: perdues, ignore: c2.ignore });
    ev(st, { type: 'exec', pid: p.pid, comm: p.comm, rang: a.rang, texte: p.pid + ' exécute ' + p.comm + (remis.length ? ' (gestionnaires remis au défaut : ' + remis.join(', ') + ')' : '') });
  };
  ACTIONS.exit = function (st, p, a) { mourir(st, p, { code: a.code !== undefined ? +a.code : 0 }); };
  ACTIONS.wait = function (st, p, a) {
    var cible = a.cible !== undefined ? +a.cible : -1;
    var enfants = listeProcs(st).filter(function (c) { return c.ppid === p.pid && c.etat !== 'X' && (cible === -1 || c.pid === cible); });
    if (!enfants.length) { erreur(st, p, 'ECHILD', a.rang, 'wait'); return; }
    var z = enfants.find(function (c) { return c.etat === 'Z'; });
    if (z) { recolter(st, p, z, 'wait'); return; }
    p.attente = { type: 'wait', cible: cible, rang: a.rang }; p.etat = 'S';
    ev(st, { type: 'etat', pid: p.pid, etat: 'S', texte: p.pid + ' attend la fin d\'un enfant (wait)' });
  };
  ACTIONS.kill = function (st, p, a) { envoyer(st, p, a.cible !== undefined ? a.cible : p.pid, a.signal || 'TERM', a.rang); };
  ACTIONS.disposition = function (st, p, a) {
    var s = Sig.nom(a.signal);
    /* sigaction(2) : EINVAL pour SIGKILL et SIGSTOP. */
    if (Sig.nonInterceptable(s)) { erreur(st, p, 'EINVAL', a.rang, 'sigaction', { signal: s }); return; }
    p.disp[s] = { action: a.valeur || a.disposition || 'gestionnaire', origine: 'action', puis: a.puis, code: a.code };
    ev(st, { type: 'disposition', pid: p.pid, signal: s, valeur: p.disp[s].action, texte: p.pid + ' : ' + s + ' → ' + p.disp[s].action });
  };
  ACTIONS.masque = function (st, p, a) {
    /* sigprocmask(2) : « It is not possible to block SIGKILL or SIGSTOP. Attempts to do so are
     * silently ignored. » */
    var bl = arr(a.bloquer).concat(a.operation === 'bloquer' ? [a.signal] : []).map(Sig.nom).filter(function (s) { return s && !Sig.nonInterceptable(s); });
    var de = arr(a.debloquer).concat(a.operation === 'debloquer' ? [a.signal] : []).map(Sig.nom).filter(Boolean);
    bl.forEach(function (s) { if (p.masque.indexOf(s) < 0) p.masque.push(s); });
    p.masque = p.masque.filter(function (s) { return de.indexOf(s) < 0; });
    ev(st, { type: 'masque', pid: p.pid, masque: p.masque.slice(), texte: p.pid + ' : masque = {' + p.masque.join(', ') + '}' });
    if (de.length) delivrerPendants(st, p);
  };
  ACTIONS.setsid = function (st, p, a) {
    /* setsid(2) : EPERM si l'appelant est déjà chef de groupe. */
    if (p.pgid === p.pid) { erreur(st, p, 'EPERM', a.rang, 'setsid'); return; }
    p.sid = p.pid; p.pgid = p.pid; p.tty = null;
    ev(st, { type: 'setsid', pid: p.pid, texte: p.pid + ' ouvre une nouvelle session, sans terminal' });
  };
  ACTIONS.setpgid = function (st, p, a) { p.pgid = a.pgid !== undefined ? +a.pgid : p.pid; ev(st, { type: 'setpgid', pid: p.pid, pgid: p.pgid, texte: p.pid + ' passe dans le groupe ' + p.pgid }); };
  ACTIONS.sommeil = function (st, p, a) { p.etat = 'S'; p.attente = a.jusqua !== undefined ? { type: 'sommeil', jusqua: +a.jusqua } : { type: 'sommeil' }; ev(st, { type: 'etat', pid: p.pid, etat: 'S', texte: p.pid + ' dort (S)' }); };
  ACTIONS.calcul = function (st, p) { p.etat = 'R'; p.attente = null; ev(st, { type: 'etat', pid: p.pid, etat: 'R', texte: p.pid + ' calcule (R)' }); };
  ACTIONS['attente-noyau'] = function (st, p, a) { p.etat = 'D'; p.attente = { type: 'noyau', jusqua: a.jusqua !== undefined ? +a.jusqua : null }; ev(st, { type: 'etat', pid: p.pid, etat: 'D', texte: p.pid + ' attend le noyau (D, ininterruptible)' }); };
  ACTIONS.stop = function (st, p, a) { livrer(st, p, 'SIGSTOP', { de: p.pid, rang: a.rang, ancetre: false }); };
  ACTIONS.cont = function (st, p, a) { envoyer(st, p, a.cible !== undefined ? a.cible : p.pid, 'SIGCONT', a.rang); };
  ACTIONS.open = function (st, p, a) {
    var fd = allouerFd(st, p, a.fd, a.rang, 'open');
    if (fd === null) return;
    var mode = a.mode || 'r';
    if (a.chemin === '/dev/null') { p.fds[fd] = { desc: nouveauDesc(st, { type: 'null', chemin: '/dev/null' }).id, cloexec: !!a.cloexec }; }
    else {
      if (st.fichiers[a.chemin] === undefined || mode === 'w') st.fichiers[a.chemin] = mode === 'w' ? '' : (st.fichiers[a.chemin] || '');
      p.fds[fd] = { desc: nouveauDesc(st, { type: 'fichier', chemin: a.chemin, append: mode === 'a' || !!a.append }).id, cloexec: !!a.cloexec };
    }
    ev(st, { type: 'open', pid: p.pid, fd: fd, chemin: a.chemin, texte: p.pid + ' ouvre ' + a.chemin + ' sur le descripteur ' + fd + (a.cloexec ? ' (O_CLOEXEC)' : '') + (mode === 'a' || a.append ? ' (O_APPEND)' : '') });
  };
  ACTIONS.close = function (st, p, a) { if (!fermerFd(st, p, +a.fd)) erreur(st, p, 'EBADF', a.rang, 'close'); };
  ACTIONS.pipe = function (st, p, a) {
    var voulus = arr(a.fds);
    var r = allouerFd(st, p, voulus[0], a.rang, 'pipe'); if (r === null) return;
    p.fds[r] = { desc: -1, cloexec: false };
    var w = allouerFd(st, p, voulus[1], a.rang, 'pipe'); if (w === null) { delete p.fds[r]; return; }
    var tid = 'T' + (st.tubeSuivant++);
    st.tubes[tid] = { id: tid, tampon: [], octets: 0 };
    p.fds[r] = { desc: nouveauDesc(st, { type: 'tube-r', tube: tid }).id, cloexec: !!a.cloexec };
    p.fds[w] = { desc: nouveauDesc(st, { type: 'tube-w', tube: tid }).id, cloexec: !!a.cloexec };
    ev(st, { type: 'pipe', pid: p.pid, fds: [r, w], tube: tid, texte: p.pid + ' crée un tube : lecture sur ' + r + ', écriture sur ' + w });
  };
  ACTIONS.dup2 = function (st, p, a) {
    var de = +a.de, vers = +a.vers;
    if (!p.fds[de]) { erreur(st, p, 'EBADF', a.rang, 'dup2'); return; }
    if (de === vers) return;
    if (vers >= p.limites.nofile) { erreur(st, p, 'EBADF', a.rang, 'dup2'); return; }
    fermerFd(st, p, vers, true);
    p.fds[vers] = { desc: p.fds[de].desc, cloexec: false };
    ev(st, { type: 'dup2', pid: p.pid, de: de, vers: vers, texte: p.pid + ' : le descripteur ' + vers + ' devient une copie de ' + de });
  };
  ACTIONS.dup = function (st, p, a) {
    if (!p.fds[+a.de]) { erreur(st, p, 'EBADF', a.rang, 'dup'); return; }
    var fd = allouerFd(st, p, undefined, a.rang, 'dup'); if (fd === null) return;
    p.fds[fd] = { desc: p.fds[+a.de].desc, cloexec: false };
    ev(st, { type: 'dup2', pid: p.pid, de: +a.de, vers: fd, texte: p.pid + ' : le descripteur ' + fd + ' devient une copie de ' + a.de });
  };
  ACTIONS.cloexec = function (st, p, a) { if (!p.fds[+a.fd]) { erreur(st, p, 'EBADF', a.rang, 'fcntl'); return; } p.fds[+a.fd].cloexec = a.valeur !== false; ev(st, { type: 'cloexec', pid: p.pid, fd: +a.fd, texte: p.pid + ' : close-on-exec ' + (a.valeur !== false ? 'posé' : 'retiré') + ' sur ' + a.fd }); };
  ACTIONS.write = function (st, p, a) {
    var e = p.fds[+a.fd];
    if (!e) { erreur(st, p, 'EBADF', a.rang, 'write'); return; }
    var d = st.descs[e.desc];
    var texte = a.texte !== undefined ? String(a.texte) : 'x';
    if (!/\n$/.test(texte) && a.ligne !== false && a.octets === undefined) texte += '\n';
    /* « octets » : taille de l'écriture (ENGINE.md §5) ; les données sont résumées. */
    var nOct = a.octets !== undefined ? +a.octets : texte.length;
    if (a.octets !== undefined && a.texte === undefined) texte = '[' + nOct + ' octets]';
    if (d.type === 'tube-r') { erreur(st, p, 'EBADF', a.rang, 'write'); return; }
    if (d.type === 'tube-w') {
      var lect = refsTube(st, d.tube, 'r');
      if (lect.n === 0) {
        st.sigpipes.push({ t: st.t, pid: p.pid, fd: +a.fd, rang: a.rang });
        ev(st, { type: 'sigpipe', pid: p.pid, fd: +a.fd, texte: p.pid + ' écrit dans un tube sans lecteur' });
        var issue = livrer(st, p, 'SIGPIPE', { de: null, rang: a.rang, ancetre: true });
        if (procVivant(p)) erreur(st, p, 'EPIPE', a.rang, 'write', { issue: issue.issue });
        return;
      }
      /* pipe(7) : au-delà de 65 536 octets non lus, write bloque jusqu'à une lecture (VM :
       * python, deux write de 65 536 puis 100 000 octets → bloqué). */
      var tb = st.tubes[d.tube], place = Math.max(0, CAPACITE_TUBE - tb.octets);
      var pris = Math.min(place, nOct);
      if (pris > 0) { tb.tampon.push(pris === nOct ? texte : '[' + pris + ' octets]'); tb.octets += pris; }
      ev(st, { type: 'write', pid: p.pid, fd: +a.fd, donnees: texte, octets: pris, texte: p.pid + ' écrit dans le tube (descripteur ' + a.fd + ')' + (pris < nOct ? ' : tube plein, ' + (nOct - pris) + ' octets en attente' : '') });
      if (pris < nOct) {
        p.etat = 'S'; p.attente = { type: 'ecriture', fd: +a.fd, tube: d.tube, reste: nOct - pris, rang: a.rang };
        ev(st, { type: 'etat', pid: p.pid, etat: 'S', texte: p.pid + ' attend de la place dans le tube (write bloquant)' });
      }
      reveillerLecteurs(st, d.tube);
      return;
    }
    if (d.type === 'terminal') { var term = Object.keys(st.terminaux).map(function (k) { return st.terminaux[k]; }).find(function (x) { return x.desc === d.id; }); if (term) term.sortie.push(texte); ev(st, { type: 'write', pid: p.pid, fd: +a.fd, donnees: texte, texte: p.pid + ' écrit au terminal' }); return; }
    if (d.type === 'null') return;
    var contenu = st.fichiers[d.chemin] || '';
    var off = d.append ? contenu.length : d.offset;
    if (off < contenu.length) {
      st.ecrasements.push({ t: st.t, pid: p.pid, fd: +a.fd, chemin: d.chemin, rang: a.rang, ecrase: contenu.slice(off, off + texte.length) });
      ev(st, { type: 'ecrasement', pid: p.pid, fd: +a.fd, chemin: d.chemin, texte: p.pid + ' écrit à la position ' + off + ' de ' + d.chemin + ' et recouvre ce qui s\'y trouvait' });
    }
    st.fichiers[d.chemin] = contenu.slice(0, off) + texte + contenu.slice(off + texte.length);
    d.offset = off + texte.length;
    ev(st, { type: 'write', pid: p.pid, fd: +a.fd, donnees: texte, chemin: d.chemin, texte: p.pid + ' écrit dans ' + d.chemin });
  };
  ACTIONS.read = function (st, p, a) {
    var e = p.fds[+a.fd];
    if (!e) { erreur(st, p, 'EBADF', a.rang, 'read'); return; }
    var d = st.descs[e.desc];
    if (d.type === 'tube-r') { lireTube(st, p, +a.fd, a); return; }
    if (d.type === 'fichier') { ev(st, { type: 'read', pid: p.pid, fd: +a.fd, donnees: (st.fichiers[d.chemin] || '').slice(d.offset), texte: p.pid + ' lit ' + d.chemin }); d.offset = (st.fichiers[d.chemin] || '').length; return; }
    if (d.type === 'null') { st.eofs.push({ t: st.t, pid: p.pid, fd: +a.fd }); ev(st, { type: 'eof', pid: p.pid, fd: +a.fd, texte: p.pid + ' lit /dev/null : fin de fichier' }); return; }
    /* Lecture du terminal par un groupe d'arrière-plan : SIGTTIN au groupe, qui s'arrête ; EIO si
     * SIGTTIN est ignoré ou bloqué (signal(7), termios(3) ; VM : « cat & » → T, do_sig). */
    if (d.type === 'terminal') {
      var term = Object.keys(st.terminaux).map(function (k) { return st.terminaux[k]; }).find(function (x) { return x.desc === d.id; });
      if (term && p.tty === term.nom && term.fg !== null && term.fg !== p.pgid) {
        var dt = p.disp.SIGTTIN;
        if ((dt && dt.action === 'ignore') || p.masque.indexOf('SIGTTIN') >= 0) { erreur(st, p, 'EIO', a.rang, 'read'); return; }
        envoyer(st, null, -p.pgid, 'SIGTTIN', a.rang);
        return;
      }
    }
    p.etat = 'S'; p.attente = { type: 'read', fd: +a.fd, terminal: true };
  };
  ACTIONS.setuid = function (st, p, a) {
    /* setuid(2) et capabilities(7), « Effect of user ID changes on capabilities ». */
    var uid = +a.uid;
    var avant0 = p.uid === 0 || p.euid === 0 || p.suid === 0;
    if (p.caps.eff.indexOf('CAP_SETUID') >= 0) { p.uid = p.euid = p.suid = uid; }
    else if (uid === p.uid || uid === p.suid) { p.euid = uid; }
    else { erreur(st, p, 'EPERM', a.rang, 'setuid'); return; }
    if (avant0 && p.uid !== 0 && p.euid !== 0 && p.suid !== 0 && !a.garder_caps) p.caps = { eff: [], perm: [], inh: p.caps.inh, amb: [], bnd: p.caps.bnd };
    else if (p.euid !== 0 && avant0) p.caps.eff = [];
    ev(st, { type: 'setuid', pid: p.pid, texte: p.pid + ' : UID réel ' + p.uid + ', effectif ' + p.euid + ', sauvegardé ' + p.suid });
  };
  ACTIONS.capabilities = function (st, p, a) {
    /* capset(2) : sans CAP_SETPCAP effective, le nouvel ensemble hérité doit être inclus dans
     * l'ancien hérité uni au permis (VM : setpriv --inh-caps refusé à alice). */
    if (a.heritables !== undefined) {
      var inh = normCaps(a.heritables);
      var horsInh = inh.filter(function (c) { return p.caps.inh.indexOf(c) < 0 && p.caps.perm.indexOf(c) < 0; });
      if (horsInh.length && p.caps.eff.indexOf('CAP_SETPCAP') < 0) { erreur(st, p, 'EPERM', a.rang, 'capset', { capability: horsInh[0] }); return; }
      p.caps.inh = inh;
    }
    /* prctl(2), PR_CAP_AMBIENT_RAISE : EPERM si la capability n'est pas à la fois dans le permis
     * et l'hérité ; rien n'est élargi (VM : alice sans capability → « Operation not permitted »). */
    if (a.ambiantes !== undefined) {
      var amb = normCaps(a.ambiantes);
      var horsAmb = amb.filter(function (c) { return p.caps.perm.indexOf(c) < 0 || p.caps.inh.indexOf(c) < 0; });
      if (horsAmb.length) { erreur(st, p, 'EPERM', a.rang, 'prctl', { capability: horsAmb[0] }); return; }
      p.caps.amb = amb;
    }
    if (a.effectives !== undefined) p.caps.eff = normCaps(a.effectives).filter(function (c) { return p.caps.perm.indexOf(c) >= 0; });
    ev(st, { type: 'capabilities', pid: p.pid, texte: p.pid + ' : capabilities effectives {' + p.caps.eff.join(', ') + '}' });
  };
  ACTIONS.nnp = function (st, p) { p.nnp = true; ev(st, { type: 'nnp', pid: p.pid, texte: p.pid + ' pose no_new_privs (héritée et irréversible)' }); };
  ACTIONS.subreaper = function (st, p, a) { p.subreaper = a.valeur !== false; ev(st, { type: 'subreaper', pid: p.pid, texte: p.pid + ' devient subreaper' }); };
  ACTIONS['unshare-pid'] = function (st, p) {
    /* unshare(2), CLONE_NEWPID : l'appelant reste dans son namespace, ses enfants entrent dans le
     * nouveau ; le premier y porte le PID 1 (pid_namespaces(7)). */
    var id = st.nsSuivant++;
    st.ns[id] = { id: id, parent: p.ns, init: null, suivant: 1 };
    p.nsEnfants = id;
    ev(st, { type: 'unshare', pid: p.pid, ns: id, texte: p.pid + ' crée un namespace PID pour ses enfants' });
  };
  /* bind(2) sur un port : en dessous de net.ipv4.ip_unprivileged_port_start (1024 dans la VM), il
   * faut CAP_NET_BIND_SERVICE dans l'ensemble effectif (capabilities(7)), sinon EACCES (VM :
   * « PermissionError: [Errno 13] » pour alice sur le port 80) ; port déjà pris : EADDRINUSE. */
  ACTIONS.bind = function (st, p, a) {
    var port = +a.port;
    if (port < st.portNonPrivilegie && p.caps.eff.indexOf('CAP_NET_BIND_SERVICE') < 0) { erreur(st, p, 'EACCES', a.rang, 'bind', { port: port }); return; }
    var pris = listeProcs(st).some(function (q) { return (procVivant(q)) && Object.keys(q.fds).some(function (fd) { var d = st.descs[q.fds[fd].desc]; return d && d.type === 'socket' && d.port === port; }); });
    if (pris) { erreur(st, p, 'EADDRINUSE', a.rang, 'bind', { port: port }); return; }
    var fd = allouerFd(st, p, a.fd, a.rang, 'socket'); if (fd === null) return;
    p.fds[fd] = { desc: nouveauDesc(st, { type: 'socket', port: port }).id, cloexec: !!a.cloexec };
    ev(st, { type: 'bind', pid: p.pid, fd: fd, port: port, texte: p.pid + ' écoute sur le port ' + port + ' (descripteur ' + fd + ')' });
  };
  ACTIONS.ecoute = ACTIONS.bind;
  /* Un shell lance une ou plusieurs commandes (un pipeline). bash(1) : sans contrôle des tâches
   * (shell non interactif), une commande lancée en arrière-plan ignore SIGINT et SIGQUIT (VM :
   * SigIgn 0x6 pour « bash -c 'sleep 30 &' ») ; un shell interactif met chaque tâche dans son
   * propre groupe, et donne le terminal au groupe de premier plan. nohup(1) ignore SIGHUP.
   * setsid(1) lance la commande dans une nouvelle session (sans terminal). */
  ACTIONS.lance = function (st, p, a) {
    var comms = a.commandes ? arr(a.commandes) : [a.commande || a.comm || 'cmd'];
    var bg = !!(a.arriere_plan || a.async);
    var enfants = [], pgid = null;
    comms.forEach(function (comm, i) {
      var c = ACTIONS.fork(st, p, a);
      if (!c) return;
      /* bash(1), « COMMAND EXECUTION ENVIRONMENT » : les commandes lancées retrouvent les
       * dispositions que le shell a reçues de son parent ; celles que le shell pose parce qu'il
       * est interactif (SIGTERM, SIGQUIT, SIGINT, SIGTTIN, SIGTTOU, SIGTSTP) reviennent au défaut. */
      Object.keys(c.disp).forEach(function (s) { if (c.disp[s] && c.disp[s].origine === 'shell') delete c.disp[s]; });
      if (a.setsid) { c.sid = c.pid; c.pgid = c.pid; c.tty = null; }
      else if (p.interactif) { if (pgid === null) pgid = c.pid; c.pgid = pgid; }
      if (bg && !p.interactif && !a.setsid) {
        ['SIGINT', 'SIGQUIT'].forEach(function (s) { if (!c.disp[s] || c.disp[s].action === 'defaut') c.disp[s] = { action: 'ignore', origine: 'heritee-async' }; });
      }
      if (a.nohup) c.disp.SIGHUP = { action: 'ignore', origine: 'nohup' };
      enfants.push(c);
      void i;
    });
    for (var k = 0; k + 1 < enfants.length; k++) {
      var tid = 'T' + (st.tubeSuivant++);
      st.tubes[tid] = { id: tid, tampon: [], octets: 0 };
      enfants[k].fds[1] = { desc: nouveauDesc(st, { type: 'tube-w', tube: tid }).id, cloexec: false };
      enfants[k + 1].fds[0] = { desc: nouveauDesc(st, { type: 'tube-r', tube: tid }).id, cloexec: false };
    }
    enfants.forEach(function (c, i) {
      if (a.fds && a.fds[i]) Object.keys(a.fds[i]).forEach(function (fd) { var v = a.fds[i][fd]; if (v === null || v === 'ferme') delete c.fds[fd]; else if (v === '/dev/null') c.fds[fd] = { desc: nouveauDesc(st, { type: 'null', chemin: '/dev/null' }).id, cloexec: false }; });
      ACTIONS.exec(st, c, { comm: comms[i], rang: a.rang, fichier: a.fichier });
    });
    if (!enfants.length) return;
    if (!a.setsid && pgid !== null) p.jobs.push(pgid);
    if (!bg && !a.setsid) {
      var term = p.tty ? st.terminaux[p.tty] : null;
      if (p.interactif && term) term.fg = pgid;
      var dern = enfants[enfants.length - 1].pid;
      p.attente = p.interactif ? { type: 'job', pgid: pgid } : enfants.length > 1 ? { type: 'wait', cible: dern, cibles: enfants.map(function (c) { return c.pid; }), statuts: {}, dernier: dern, rang: a.rang } : { type: 'wait', cible: dern, rang: a.rang };
      p.etat = 'S';
    }
    ev(st, { type: 'lance', pid: p.pid, enfants: enfants.map(function (c) { return c.pid; }), arriere_plan: bg, texte: p.pid + ' lance ' + comms.join(' | ') + (bg ? ' en arrière-plan' : '') + ' (PID ' + enfants.map(function (c) { return c.pid; }).join(', ') + ')' });
  };
  ACTIONS['lance-async'] = function (st, p, a) { ACTIONS.lance(st, p, Object.assign({}, a, { arriere_plan: true })); };

  /* Touches du terminal (termios(3), caractères INTR, SUSP, QUIT) : le signal part au groupe de
   * premier plan du terminal. Fermeture du terminal : SIGHUP au processus de contrôle, le chef
   * de session (tty_signal_session_leader(), drivers/tty/tty_jobctrl.c, noyau 6.12). */
  function evenementTerminal(st, e) {
    var term = st.terminaux[e.terminal || 'pts/0'];
    if (!term) return;
    var sig = { 'ctrl-c': 'SIGINT', 'ctrl-z': 'SIGTSTP', 'ctrl-backslash': 'SIGQUIT' }[e.touche];
    ev(st, { type: 'terminal', terminal: term.nom, touche: e.touche, texte: 'Terminal ' + term.nom + ' : ' + e.touche });
    if (sig && term.fg !== null) { envoyer(st, null, -term.fg, sig, null); return; }
    if (e.touche === 'fermeture' || e.touche === 'hangup') {
      var chef = listeProcs(st).find(function (q) { return q.sid === term.session && q.pid === q.sid && procVivant(q); });
      if (chef) { livrer(st, chef, 'SIGHUP', { de: null, rang: null, ancetre: true }); if (procVivant(chef)) livrer(st, chef, 'SIGCONT', { de: null }); }
    }
  }

  function instantane(st) {
    var out = {};
    listeProcs(st).forEach(function (p) {
      out[p.pid] = {
        pid: p.pid, ppid: p.ppid, pgid: p.pgid, sid: p.sid, tty: p.tty, comm: p.comm, etat: p.etat === 'X' ? 'disparu' : p.etat,
        uid: p.uid, euid: p.euid, suid: p.suid, caps: p.caps.eff.slice(), nnp: p.nnp, masque: p.masque.slice(), pendants: p.pendants.slice(),
        dispositions: Object.keys(p.disp).reduce(function (o, s) { o[s] = p.disp[s].action; return o; }, {}),
        fds: Object.keys(p.fds).reduce(function (o, fd) { o[fd] = descrire(st, p.fds[fd]); return o; }, {}),
        nspid: clone(p.nspid), fin: p.fin ? clone(p.fin) : null, statut: Proc.statutShell(p.fin), dernierStatut: p.dernierStatut,
        attente: p.attente ? p.attente.type : null, attenteTerminal: !!(p.attente && p.attente.terminal)
      };
    });
    return out;
  }
  function descrire(st, e) {
    var d = st.descs[e.desc] || {};
    var cible = d.type === 'fichier' ? d.chemin : d.type === 'terminal' ? d.chemin : d.type === 'null' ? '/dev/null' : d.type === 'socket' ? 'socket:port ' + d.port : d.type === 'tube-r' ? 'pipe:' + d.tube + ' (lecture)' : d.type === 'tube-w' ? 'pipe:' + d.tube + ' (écriture)' : '?';
    return { cible: cible, type: d.type, description: d.id, cloexec: !!e.cloexec, offset: d.offset, append: !!d.append };
  }
  Proc.descrire = descrire;

  Proc.simuler = function (scenario) {
    scenario = scenario || {};
    var st = nouvelEtat(scenario);
    var prog = arr(scenario.programme).map(function (a, i) { return Object.assign({}, a, { rang: i + 1 }); });
    var extr = arr(scenario.evenements).slice();
    var tMax = 0;
    prog.forEach(function (a) { tMax = Math.max(tMax, +a.t || 0); if (a.jusqua !== undefined) tMax = Math.max(tMax, +a.jusqua); });
    extr.forEach(function (e) { tMax = Math.max(tMax, +e.t || 0); });
    var T = Math.max(tMax + 1, +(scenario.duree || 0));
    var instants = [];
    var ordre = prog.slice().sort(function (a, b) { return (+a.t || 0) - (+b.t || 0) || a.rang - b.rang; });
    function bloque(p) { return !p || p.etat === 'T' || p.etat === 'D' || (p.attente && (p.attente.type === 'wait' || p.attente.type === 'read' || p.attente.type === 'job' || p.attente.type === 'ecriture')); }
    function executer(a) {
      var p = st.procs[+a.pid];
      if (!procVivant(p)) { ev(st, { type: 'ignoree', pid: +a.pid, rang: a.rang, texte: 'action ' + a.rang + ' ignorée : ' + a.pid + ' n\'existe plus' }); return; }
      if (bloque(p)) { st.reportes.push(a); ev(st, { type: 'reportee', pid: p.pid, rang: a.rang, texte: 'action ' + a.rang + ' reportée : ' + p.pid + ' est bloqué' }); return; }
      if (p.attente && p.attente.type === 'sommeil') { p.attente = null; p.etat = 'R'; }
      var f = ACTIONS[a.action];
      if (!f) { erreur(st, p, 'EINVAL', a.rang, a.action || '?'); return; }
      f(st, p, a);
    }
    for (var t = 0; t <= T; t++) {
      st.t = t;
      listeProcs(st).forEach(function (p) {
        if (p.attente && p.attente.jusqua !== undefined && p.attente.jusqua !== null && p.attente.jusqua <= t && (p.attente.type === 'sommeil' || p.attente.type === 'noyau')) {
          var etaitD = p.etat === 'D';
          p.attente = null; if (p.etat === 'D' || p.etat === 'S') p.etat = 'R';
          ev(st, { type: 'etat', pid: p.pid, etat: 'R', texte: p.pid + (etaitD ? ' sort de l\'attente noyau' : ' se réveille') });
          if (etaitD) delivrerPendants(st, p);
        }
      });
      extr.filter(function (e) { return (+e.t || 0) === t; }).forEach(function (e) { evenementTerminal(st, e); });
      var maintenant = ordre.filter(function (a) { return (+a.t || 0) === t; });
      var garde = 0;
      var aFaire = maintenant;
      do {
        aFaire.forEach(executer);
        var reprises = st.reportes.filter(function (a) { return !bloque(st.procs[+a.pid]) || !procVivant(st.procs[+a.pid]); });
        st.reportes = st.reportes.filter(function (a) { return reprises.indexOf(a) < 0; });
        aFaire = reprises;
      } while (aFaire.length && garde++ < 1000);
      instants.push({ t: t, processus: instantane(st) });
    }
    var terminal = {};
    Object.keys(st.terminaux).forEach(function (n) { terminal[n] = st.terminaux[n].sortie.join(''); });
    return {
      instants: instants, evenements: st.evenements, final: instants[instants.length - 1].processus, duree: T,
      signaux: st.signaux, forks: st.forks, execs: st.execs, fins: st.fins, eofs: st.eofs, sigpipes: st.sigpipes, erreurs: st.erreurs,
      ecrasements: st.ecrasements, recoltes: st.recoltes, reparentages: st.reparentages, reportes: st.reportes.map(function (a) { return a.rang; }),
      fichiers: clone(st.fichiers), terminal: terminal, programme: prog
    };
  };
  /* L'instantané à l'instant t (le dernier si t dépasse la durée). */
  Proc.a = function (trace, t) {
    if (t === undefined || t === null || t === 'fin') return trace.final;
    var i = Math.max(0, Math.min(trace.instants.length - 1, +t));
    return trace.instants[i].processus;
  };

  /* =======================================================================
   * D. SHELL : une ligne, ses redirections, ses tubes
   * ======================================================================= */

  /* Grammaire réduite (linux-labo-programme.md §3.5) :
   *   ligne := etage ( '|' etage )*
   *   etage := commande mot* redir*        (redirections permises entre les mots)
   *   redir := [n]'>' cible | [n]'>>' cible | [n]'<' cible | [n]'>&' m | [n]'<&' m | [n]'>&-'
   *          | '&>' cible | '&>>' cible
   * Sémantique : bash(1), « REDIRECTION » — les redirections s'appliquent de gauche à droite ;
   * « 2>&1 » copie la cible actuelle de 1 ; « &>f » vaut « >f 2>&1 ». Une redirection est faite
   * par le shell qui lance la commande, avec son identité, avant la commande (donc avant sudo). */
  var Shell = LS.shell = {};
  Shell.analyser = function (ligne) {
    var s = String(ligne || ''), n = s.length, i = 0;
    var toks = [], cur = '', cite = false, erreurs = [];
    function pousserMot() { if (cur !== '' || cite) toks.push({ t: 'mot', v: cur, cite: cite }); cur = ''; cite = false; }
    function lireMot() {
      while (i < n && /[ \t]/.test(s[i])) i++;
      var m = '', q = null, vu = false;
      while (i < n) {
        var c = s[i];
        if (q) { if (c === q) q = null; else m += c; i++; vu = true; continue; }
        if (c === '\'' || c === '"') { q = c; i++; vu = true; continue; }
        if (/[ \t|<>&;]/.test(c)) break;
        m += c; i++; vu = true;
      }
      if (q) erreurs.push('guillemet non fermé');
      return vu ? m : null;
    }
    while (i < n) {
      var c = s[i];
      if (c === '\'' || c === '"') {
        var q = c; i++; cite = true;
        while (i < n && s[i] !== q) cur += s[i++];
        if (i >= n) erreurs.push('guillemet non fermé'); else i++;
        continue;
      }
      if (c === ' ' || c === '\t') { pousserMot(); i++; continue; }
      if (c === '|') {
        pousserMot();
        if (s[i + 1] === '|') { erreurs.push('« || » n\'est pas pris en charge par le simulateur'); i += 2; continue; }
        toks.push({ t: 'tube' }); i++; continue;
      }
      if (c === ';' || (c === '&' && s[i + 1] === '&')) { erreurs.push('« ' + (c === ';' ? ';' : '&&') + ' » n\'est pas pris en charge : une seule ligne de tubes'); i += c === ';' ? 1 : 2; continue; }
      if (c === '>' || c === '<' || (c === '&' && s[i + 1] === '>')) {
        var fd = null, debut = i;
        if (/^\d+$/.test(cur) && !cite) { fd = +cur; cur = ''; debut -= String(fd).length; } else pousserMot();
        var op;
        if (c === '&') { op = s[i + 2] === '>' ? '&>>' : '&>'; i += op.length; }
        else if (c === '>' && s[i + 1] === '>') { op = '>>'; i += 2; }
        else if (s[i + 1] === '&') { op = c + '&'; i += 2; }
        else { op = c; i += 1; }
        var cible = lireMot();
        if (cible === null) { erreurs.push('redirection « ' + op + ' » sans cible'); continue; }
        var r = { t: 'redir', op: op, fd: fd, jeton: s.slice(debut, i).trim() };
        if (op === '>&' || op === '<&') {
          if (cible === '-') r.ferme = true;
          else if (/^\d+$/.test(cible)) r.dup = +cible;
          else if (op === '>&') { r.op = '&>'; r.cible = cible; }
          else erreurs.push('« <& » attend un numéro de descripteur');
        } else r.cible = cible;
        if (r.fd === null) r.fd = (op === '<' || op === '<&') ? 0 : 1;
        toks.push(r);
        continue;
      }
      if (c === '&') { erreurs.push('« & » (arrière-plan) n\'est pas pris en charge ici'); i++; continue; }
      cur += c; i++;
    }
    pousserMot();
    var etages = [{ mots: [], redirs: [] }];
    toks.forEach(function (tk) {
      var e = etages[etages.length - 1];
      if (tk.t === 'tube') { etages.push({ mots: [], redirs: [] }); return; }
      if (tk.t === 'mot') e.mots.push(tk.v);
      else { tk.rang = e.redirs.length + 1; e.redirs.push(tk); }
    });
    etages.forEach(function (e, k) { e.numero = k + 1; if (!e.mots.length) erreurs.push('étage ' + (k + 1) + ' sans commande'); });
    return { etages: etages, erreurs: erreurs };
  };

  /* Commandes simulées (comportement de coreutils 9.7, grep 3.11, bash 5.2 relevé dans la VM).
   * Chaque commande reçoit { argv, entree, cred, sys, ecrire(fd, texte) } et renvoie
   * { statut, lit } : « lit » = octets lus sur l'entrée ('tout' pour tout lire jusqu'à la fin). */
  var CMD = Shell.COMMANDES = {};
  function lignesDe(t) { if (!t) return []; var l = t.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; }
  CMD.echo = function (c) {
    var a = c.argv.slice(1), nl = true;
    if (a[0] === '-n') { nl = false; a.shift(); }
    return { statut: c.ecrire(1, a.join(' ') + (nl ? '\n' : '')) ? 0 : 1, lit: 0 };
  };
  /* bash(1), printf : « The format is reused as necessary to consume all of the arguments »
   * (VM : printf '%s\n' a b c → trois lignes). */
  CMD.printf = function (c) {
    var f = c.argv[1] || '', args = c.argv.slice(2), k = 0, out = '';
    var conv = (f.match(/%[sd]/g) || []).length;
    do {
      out += f.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/%%/g, '\u0000').replace(/%[sd]/g, function () { return args[k++] || ''; }).replace(/\u0000/g, '%');
    } while (conv && k < args.length);
    return { statut: c.ecrire(1, out) ? 0 : 1, lit: 0 };
  };
  CMD.true = function () { return { statut: 0, lit: 0 }; };
  CMD.false = function () { return { statut: 1, lit: 0 }; };
  CMD[':'] = CMD.true;
  CMD.sleep = function () { return { statut: 0, lit: 0 }; };
  CMD.yes = function (c) { var m = (c.argv.slice(1).join(' ') || 'y') + '\n'; c.infini(m); return { statut: 0, lit: 0 }; };
  CMD.cat = function (c) {
    var fichiers = c.argv.slice(1).filter(function (x) { return !/^-./.test(x); });
    if (!fichiers.length) fichiers = ['-'];
    var statut = 0, lit = 0;
    fichiers.forEach(function (f) {
      /* « < répertoire » : l'ouverture réussit, la lecture échoue (read(2) : EISDIR ; VM :
       * « cat: -: Is a directory », statut 1). */
      if (f === '-' && c.entreeRepertoire()) { c.ecrire(2, 'cat: -: Is a directory\n'); statut = 1; return; }
      if (f === '-') { if (!c.ecrire(1, c.entree())) statut = 1; lit = 'tout'; return; }
      var r = FS.operer(c.sys, c.cred, 'lire', { chemin: f });
      if (!r.ok) { c.ecrire(2, 'cat: ' + f + ': ' + msgErrno(r.errno) + '\n'); statut = 1; c.erreurFs(r); return; }
      /* Écriture impossible (sortie fermée) : cat rend 1 (VM). */
      if (!c.ecrire(1, r.valeur.contenu)) statut = 1;
    });
    return { statut: statut, lit: lit };
  };
  CMD.ls = function (c) {
    var args = c.argv.slice(1).filter(function (x) { return !/^-./.test(x); });
    var longue = c.argv.slice(1).some(function (x) { return /^-[a-zA-Z]*l/.test(x); });
    var tous = c.argv.slice(1).some(function (x) { return /^-[a-zA-Z]*a/.test(x); });
    if (!args.length) args = ['.'];
    /* ls trie ses arguments comme ses entrées (VM : « ls l/b l/a » → l/a puis l/b). */
    args = args.slice().sort();
    var statut = 0, fichiers = [], reps = [];
    /* ls (coreutils 9.7) : erreurs sur les arguments d'abord, puis les fichiers, puis les
     * répertoires, chacun sous un en-tête « nom: » s'il y a plusieurs arguments (VM). Code 2
     * pour un argument inaccessible. */
    args.forEach(function (a) {
      var r = FS.operer(c.sys, c.cred, 'stat', { chemin: a, suivre: true });
      if (!r.ok) { c.ecrire(2, "ls: cannot access '" + a + "': " + msgErrno(r.errno) + '\n'); statut = 2; c.erreurFs(r); return; }
      if (r.valeur.inode.type === 'd') reps.push(a); else fichiers.push(a);
    });
    fichiers.forEach(function (f) { c.ecrire(1, f + '\n'); });
    reps.forEach(function (d, k) {
      var r = FS.operer(c.sys, c.cred, 'lister', { chemin: d });
      if (!r.ok) { c.ecrire(2, "ls: cannot open directory '" + d + "': " + msgErrno(r.errno) + '\n'); statut = 2; c.erreurFs(r); return; }
      if (args.length > 1) c.ecrire(1, (k || fichiers.length ? '\n' : '') + d + ':\n');
      /* Sans -a, les noms commençant par « . » sont cachés (ls(1)). */
      r.valeur.noms.filter(function (nm) { return tous || nm.charAt(0) !== '.'; }).forEach(function (nm) { c.ecrire(1, nm + '\n'); });
      void longue;
    });
    return { statut: statut, lit: 0 };
  };
  /* Motif BRE de GNU grep traduit en RegExp : « \| \( \) \{ \} \+ \? » sont actifs, « | ( ) { } + ? »
   * littéraux (grep(1), « Basic vs Extended » ; VM : grep 'a|b' ne trouve que « a|b »). Avec -E,
   * le motif est déjà étendu. */
  function breVersRegExp(m) {
    var out = '', i = 0;
    while (i < m.length) {
      var ch = m[i];
      if (ch === '\\' && i + 1 < m.length) { var n = m[i + 1]; out += '|(){}+?'.indexOf(n) >= 0 ? n : '\\' + n; i += 2; continue; }
      if ('|(){}+?'.indexOf(ch) >= 0) { out += '\\' + ch; i++; continue; }
      if (ch === '[') { var j = m.indexOf(']', i + (m[i + 1] === ']' ? 2 : 1)); if (j < 0) j = m.length - 1; out += m.slice(i, j + 1); i = j + 1; continue; }
      out += ch; i++;
    }
    return out;
  }
  CMD.grep = function (c) {
    var a = c.argv.slice(1), inv = false, compte = false, q = false, etendu = false;
    while (a.length && /^-/.test(a[0])) { var o = a.shift(); if (o.indexOf('v') >= 0) inv = true; if (o.indexOf('c') >= 0) compte = true; if (o.indexOf('q') >= 0) q = true; if (o.indexOf('E') >= 0) etendu = true; }
    var motif = a.shift() || '';
    var re;
    try { re = new RegExp(etendu ? motif : breVersRegExp(motif)); } catch (e) { c.ecrire(2, 'grep: Unmatched ( or \\(\n'); return { statut: 2, lit: 0 }; }
    var texte = '', lit = 0, statutErr = 0;
    if (!a.length && q) {
      /* -q : sortie au premier résultat (grep(1)) ; le reste de l'entrée n'est pas lu, un
       * producteur sans fin reçoit SIGPIPE (VM : « yes | grep -q y » → PIPESTATUS 141 0). */
      var b = c.entreeBrute();
      if (b.infini) { if (re.test(b.infini.replace(/\n$/, '')) !== inv) { c.entreeLignes(1); return { statut: 0, lit: 0 }; } }
      else {
        var ll = lignesDe(b.texte);
        for (var kq = 0; kq < ll.length; kq++) if (re.test(ll[kq]) !== inv) { c.entreeLignes(kq + 1); return { statut: 0, lit: 0 }; }
      }
    }
    var plusieurs = a.length > 1, l = [];
    if (!a.length) { texte = c.entree(); lit = 'tout'; l = lignesDe(texte).filter(function (x) { return re.test(x) !== inv; }); }
    /* Avec plusieurs fichiers, chaque ligne est préfixée du nom (grep(1), -H par défaut). */
    a.forEach(function (f) { var r = FS.operer(c.sys, c.cred, 'lire', { chemin: f }); if (!r.ok) { c.ecrire(2, 'grep: ' + f + ': ' + msgErrno(r.errno) + '\n'); statutErr = 2; c.erreurFs(r); } else lignesDe(r.valeur.contenu).forEach(function (x) { if (re.test(x) !== inv) l.push(plusieurs ? f + ':' + x : x); }); });
    if (compte) c.ecrire(1, l.length + '\n'); else if (!q) l.forEach(function (x) { c.ecrire(1, x + '\n'); });
    return { statut: l.length ? 0 : (statutErr || 1), lit: lit };
  };
  /* Lecture du fichier nommé, ou de l'entrée standard (tail, sort). */
  function texteOuEntree(c, nomCmd, f, msgOuv) {
    if (!f) return { texte: c.entree(), lit: 'tout' };
    var r = FS.operer(c.sys, c.cred, 'lire', { chemin: f });
    if (!r.ok) { c.ecrire(2, msgOuv(f, msgErrno(r.errno)) + '\n'); c.erreurFs(r); return null; }
    return { texte: r.valeur.contenu, lit: 0 };
  }
  CMD.head = function (c) {
    var a = c.argv.slice(1), nb = 10;
    if (a[0] === '-n') { nb = +a[1]; a = a.slice(2); } else if (/^-\d+$/.test(a[0] || '')) { nb = +a[0].slice(1); a = a.slice(1); } else if (/^-n\d+$/.test(a[0] || '')) { nb = +a[0].slice(2); a = a.slice(1); }
    if (a.length) {
      var r = FS.operer(c.sys, c.cred, 'lire', { chemin: a[0] });
      if (!r.ok) { c.ecrire(2, "head: cannot open '" + a[0] + "' for reading: " + msgErrno(r.errno) + '\n'); c.erreurFs(r); return { statut: 1, lit: 0 }; }
      lignesDe(r.valeur.contenu).slice(0, nb).forEach(function (x) { c.ecrire(1, x + '\n'); });
      return { statut: 0, lit: 0 };
    }
    var pris = c.entreeLignes(nb);
    pris.lignes.forEach(function (x) { c.ecrire(1, x + '\n'); });
    return { statut: 0, lit: pris.octets };
  };
  CMD.tail = function (c) {
    var a = c.argv.slice(1), nb = 10;
    if (a[0] === '-n') { nb = +a[1]; a = a.slice(2); } else if (/^-\d+$/.test(a[0] || '')) { nb = +a[0].slice(1); a = a.slice(1); }
    var e = texteOuEntree(c, 'tail', a[0], function (f, m) { return "tail: cannot open '" + f + "' for reading: " + m; });
    if (!e) return { statut: 1, lit: 0 };
    lignesDe(e.texte).slice(-nb).forEach(function (x) { c.ecrire(1, x + '\n'); });
    return { statut: 0, lit: e.lit };
  };
  CMD.sort = function (c) {
    var f = c.argv.slice(1).filter(function (x) { return !/^-./.test(x); })[0];
    var e = texteOuEntree(c, 'sort', f, function (x, m) { return 'sort: cannot read: ' + x + ': ' + m; });
    if (!e) return { statut: 2, lit: 0 };
    lignesDe(e.texte).sort().forEach(function (x) { c.ecrire(1, x + '\n'); });
    return { statut: 0, lit: e.lit };
  };
  /* wc (coreutils 9.7) : sans option, lignes, mots, octets ; largeur 7 sur l'entrée standard,
   * largeur du nombre d'octets pour un fichier nommé, aucune si une seule colonne (VM :
   * « 3 3 6 t3 », « echo a | wc » → « 1       1       2 » sur 7). */
  CMD.wc = function (c) {
    var opts = c.argv.slice(1).filter(function (x) { return /^-./.test(x); }).join('');
    var f = c.argv.slice(1).filter(function (x) { return !/^-./.test(x); });
    var cl = /l/.test(opts), cw = /w/.test(opts), cc = /[cm]/.test(opts);
    if (!cl && !cw && !cc) { cl = cw = cc = true; }
    var texte, lit = 0;
    if (f.length) {
      var r = FS.operer(c.sys, c.cred, 'lire', { chemin: f[0] });
      if (!r.ok) { c.ecrire(2, 'wc: ' + f[0] + ': ' + msgErrno(r.errno) + '\n'); c.erreurFs(r); return { statut: 1, lit: 0 }; }
      texte = r.valeur.contenu || '';
    } else { texte = c.entree(); lit = 'tout'; }
    var vals = [];
    if (cl) vals.push((texte.match(/\n/g) || []).length);
    if (cw) vals.push(texte.split(/\s+/).filter(Boolean).length);
    var nOct = unescape(encodeURIComponent(texte)).length;
    if (cc) vals.push(nOct);
    var larg = vals.length === 1 ? 1 : f.length ? String(nOct).length : 7;
    c.ecrire(1, vals.map(function (v) { return pad(v, larg); }).join(' ') + (f.length ? ' ' + f[0] : '') + '\n');
    return { statut: 0, lit: lit };
  };
  CMD.tee = function (c) {
    var a = c.argv.slice(1), ajout = false;
    if (a[0] === '-a') { ajout = true; a.shift(); }
    var t = c.entree(), statut = 0;
    a.forEach(function (f) {
      var r = FS.operer(c.sys, c.cred, 'ecrire', { chemin: f, creer: true, ajout: ajout, texte: t });
      if (!r.ok) { c.ecrire(2, 'tee: ' + f + ': ' + msgErrno(r.errno) + '\n'); statut = 1; c.erreurFs(r); }
    });
    c.ecrire(1, t);
    return { statut: statut, lit: 'tout' };
  };
  CMD.id = function (c) {
    var s = c.sys, cr = c.cred;
    var g = [cr.egid].concat(cr.groupes.filter(function (x) { return x !== cr.egid; }));
    c.ecrire(1, 'uid=' + cr.uid + '(' + nomUid(s, cr.uid) + ') gid=' + cr.egid + '(' + nomGid(s, cr.egid) + ')' + (cr.euid !== cr.uid ? ' euid=' + cr.euid + '(' + nomUid(s, cr.euid) + ')' : '') + ' groups=' + g.map(function (x) { return x + '(' + nomGid(s, x) + ')'; }).join(',') + '\n');
    return { statut: 0, lit: 0 };
  };
  CMD.whoami = function (c) { c.ecrire(1, nomUid(c.sys, c.cred.euid) + '\n'); return { statut: 0, lit: 0 }; };

  /* Exécute une ligne. options = { systeme (format arbre-fs) | sys, acteur | cred, pipefail }.
   * Renvoie { etages: [{ numero, argv, fds, redirections, statut, sigpipe, sortie, execPar }],
   * terminal: [{ flux, texte, etage }], sortieTerminal, statut, pipestatus, fichiers, erreurs, sys }.
   * Les étages s'exécutent l'un après l'autre, chacun lisant ce que le précédent a écrit ; les
   * sorties sont donc rangées étage par étage (l'entrelacement réel dépend de l'ordonnanceur). */
  Shell.executer = function (ligne, options) {
    options = options || {};
    var sys = options.sys || FS.construire(options.systeme || {});
    var credLigne = options.cred || FS.cred(sys, options.acteur || { utilisateur: 'alice' });
    var an = typeof ligne === 'object' ? ligne : Shell.analyser(ligne);
    var res = { etages: [], terminal: [], statut: null, pipestatus: [], erreurs: an.erreurs.slice(), sys: sys, analyse: an };
    var parent = options._parent || null;
    /* Préfixe des messages du shell : « bash: » en interactif, « bash: line 1: » pour bash -c,
     * « sh: 1: » pour sh -c (dash, VM). */
    var nomShell = options._shell || null;
    var prefixeShell = nomShell === 'sh' ? 'sh: 1: ' : nomShell === 'bash' ? 'bash: line 1: ' : 'bash: ';
    if (an.erreurs.length) {
      res.statut = 2;
      var msgSyntaxe = 'bash: syntax error: ' + an.erreurs[0] + '\n';
      if (parent) parent.ecrireDesc(parent.fds[2], 2, msgSyntaxe, parent.r); else res.terminal.push({ flux: 'stderr', texte: msgSyntaxe, etage: 0 });
      res.sortieTerminal = res.terminal.map(function (x) { return x.texte; }).join('');
      res.fichiers = {};
      return res;
    }
    var descs = {}, nDesc = parent ? 1000 * (parent.profondeur + 1) : 0;
    function desc(d) { d.id = ++nDesc; d.offset = d.offset || 0; descs[d.id] = d; return d.id; }
    var tubes = {};
    var fdsBase;
    if (parent) fdsBase = clone(parent.fds);
    else { var tty = desc({ type: 'terminal' }); fdsBase = { 0: tty, 1: tty, 2: tty }; }
    function trouverDesc(id) { return descs[id] || (parent ? parent.trouverDesc(id) : undefined); }
    function cibleDe(id) {
      var d = trouverDesc(id);
      if (!d) return 'fermé';
      if (d.type === 'terminal') return 'terminal';
      if (d.type === 'tube-r') return 'pipe:' + d.tube + ' (lecture)';
      if (d.type === 'tube-w') return 'pipe:' + d.tube + ' (écriture)';
      return d.chemin;
    }
    /* Écrit sur une description : locale (tube ou fichier de cette ligne) ou héritée de la ligne
     * appelante (sh -c écrit là où l'étage appelant a ses descripteurs). */
    function ecrireDesc(id, fd, texte, r) {
      if (!descs[id] && parent) return parent.ecrireDesc(id, fd, texte, parent.r);
      var d = descs[id];
      if (!d) return false;
      if (!texte) return true;
      r.sortie.push({ fd: fd, texte: texte });
      if (d.type === 'terminal') { res.terminal.push({ flux: fd === 2 ? 'stderr' : 'stdout', texte: texte, etage: r.numero }); return true; }
      if (d.type === 'tube-w') { tubes[d.tube].donnees += texte; r.ecritTube = (r.ecritTube || 0) + texte.length; return true; }
      if (d.type === 'fichier') {
        var rr = FS.resoudre(sys, FS.credRoot(), d.chemin, { suivre: true });
        if (!rr.ok) return false;
        var ino = sys.inodes[rr.ino];
        var c = ino.contenu || '';
        var off = d.append ? c.length : d.offset;
        ino.contenu = c.slice(0, off) + texte + c.slice(off + texte.length);
        ino.taille = ino.contenu.length;
        d.offset = off + texte.length;
        return true;
      }
      return true;
    }
    function ecrireVers(fds, fd, texte, r) {
      if (fds[fd] === undefined || !trouverDesc(fds[fd])) {
        /* Seul un builtin porte le préfixe du shell (VM : « bash: echo: write error: Bad file
         * descriptor », mais « cat: standard output: Bad file descriptor »). Un message par étage. */
        var nomC = r.argv[0] === 'sudo' ? (r.argv[1] === '-u' ? r.argv[3] : r.argv[1]) : r.argv[0];
        if (fd !== 2 && fds[2] !== undefined && !r.erreurEcriture) {
          r.erreurEcriture = true;
          var builtin = ['echo', 'printf', ':', 'true', 'pwd'].indexOf(nomC) >= 0;
          ecrireDesc(fds[2], 2, builtin ? prefixeShell + (nomC || '') + ': write error: Bad file descriptor\n' : nomC === 'cat' ? 'cat: standard output: Bad file descriptor\n' : (nomC || '') + ': write error: Bad file descriptor\n', r);
        }
        return false;
      }
      return ecrireDesc(fds[fd], fd, texte, r);
    }
    /* Lecture d'une description : renvoie un lecteur qui note combien il a lu. */
    function lecteur(id) {
      if (!descs[id] && parent) return parent.lecteur(id);
      var d = descs[id];
      var o = { lu: 0 };
      function brut() {
        if (!d) return { texte: '', infini: null };
        if (d.type === 'tube-r') { var tb = tubes[d.tube]; var prod = tb.producteur; return { texte: tb.donnees, infini: prod && prod.infini ? prod.infini : null }; }
        if (d.type === 'fichier') { var rr = FS.resoudre(sys, FS.credRoot(), d.chemin, { suivre: true }); return { texte: rr.ok ? (sys.inodes[rr.ino].contenu || '') : '', infini: null }; }
        return { texte: '', infini: null };
      }
      o.brut = brut;
      o.repertoire = function () { return !!(d && d.type === 'repertoire'); };
      o.toutLire = function () { o.lu = 'tout'; var b = brut(); return b.infini ? '' : b.texte; };
      o.lireLignes = function (n) {
        var b = brut();
        var src = b.infini ? new Array(n + 1).join(b.infini) : b.texte;
        var l = lignesDe(src).slice(0, n);
        var oct = l.reduce(function (s2, x) { return s2 + x.length + 1; }, 0);
        if (o.lu !== 'tout') o.lu = (o.lu || 0) + oct;
        return { lignes: l, octets: oct };
      };
      return o;
    }
    an.etages.forEach(function (e, k) {
      var fds = clone(fdsBase);
      var r = { numero: e.numero, argv: e.mots.slice(), redirections: [], statut: null, sigpipe: false, sortie: [], ecritTube: 0 };
      res.etages.push(r);
      if (k > 0) fds[0] = desc({ type: 'tube-r', tube: k });
      if (k + 1 < an.etages.length) { tubes[k + 1] = { donnees: '', producteur: r }; fds[1] = desc({ type: 'tube-w', tube: k + 1 }); }
      var ok = true;
      for (var j = 0; j < e.redirs.length && ok; j++) {
        var rd = e.redirs[j];
        var rr = { rang: rd.rang, jeton: rd.jeton, op: rd.op, fd: rd.fd, ok: true };
        r.redirections.push(rr);
        if (rd.ferme) { delete fds[rd.fd]; rr.cible = 'fermé'; continue; }
        if (rd.dup !== undefined) {
          if (fds[rd.dup] === undefined) { rr.ok = false; rr.errno = 'EBADF'; ecrireVers(fds, 2, 'bash: ' + rd.dup + ': Bad file descriptor\n', r); ok = false; break; }
          fds[rd.fd] = fds[rd.dup]; rr.cible = cibleDe(fds[rd.fd]); continue;
        }
        var ecr = rd.op === '>' || rd.op === '>>' || rd.op === '&>' || rd.op === '&>>';
        if (FS.normaliser(rd.cible, credLigne.cwd) === '/dev/null') {
          /* null(4) : les écritures sont jetées, une lecture donne la fin de fichier. */
          var idn = desc({ type: 'null', chemin: '/dev/null', lecture: !ecr });
          if (rd.op === '&>' || rd.op === '&>>') { fds[1] = idn; fds[2] = idn; } else fds[rd.fd] = idn;
          rr.cible = '/dev/null';
          continue;
        }
        var o = ecr ? FS.operer(sys, credLigne, 'ecrire', { chemin: rd.cible, creer: true, ajout: rd.op === '>>' || rd.op === '&>>', texte: '' })
          : FS.operer(sys, credLigne, 'lire', { chemin: rd.cible });
        /* open(2) en lecture seule d'un répertoire réussit (droit r) ; c'est read(2) qui échoue. */
        if (!o.ok && !ecr && o.errno === 'EISDIR') {
          var ol = FS.operer(sys, credLigne, 'lister', { chemin: rd.cible });
          if (ol.ok) { var idr = desc({ type: 'repertoire', chemin: FS.normaliser(rd.cible, credLigne.cwd), lecture: true }); fds[rd.fd] = idr; rr.cible = FS.normaliser(rd.cible, credLigne.cwd); continue; }
          o = ol;
        }
        if (!o.ok) {
          rr.ok = false; rr.errno = o.errno; rr.cause = o.cause; rr.par = credLigne.utilisateur;
          /* bash(1) : la redirection ratée est signalée sur la sortie d'erreur courante de l'étage,
           * et la commande n'est pas lancée (statut 1). VM : « echo x 2>e1 >/srv/…/root-seul »
           * écrit le message dans e1. */
          ecrireVers(fds, 2, nomShell === 'sh' ? prefixeShell + 'cannot ' + (ecr ? 'create ' : 'open ') + rd.cible + ': ' + msgErrno(o.errno) + '\n' : prefixeShell + rd.cible + ': ' + msgErrno(o.errno) + '\n', r);
          ok = false; break;
        }
        var chemin = FS.normaliser(rd.cible, credLigne.cwd);
        var id = desc({ type: 'fichier', chemin: chemin, append: rd.op === '>>' || rd.op === '&>>', lecture: !ecr });
        if (rd.op === '&>' || rd.op === '&>>') { fds[1] = id; fds[2] = id; } else fds[rd.fd] = id;
        rr.cible = chemin;
      }
      r.fds = {};
      Object.keys(fds).forEach(function (n) { r.fds[n] = cibleDe(fds[n]); });
      /* dash : redirection ratée → statut 2 (VM). */
      if (!ok) { r.statut = nomShell === 'sh' ? 2 : 1; r.echecRedirection = true; r.lit = 0; return; }
      var cmdCred = credLigne, argv = e.mots.slice();
      if (argv[0] === 'sudo') {
        /* sudo(8) lance la commande en root ; la ligne, redirections comprises, a déjà été
         * traitée par le shell de l'utilisateur. */
        argv.shift();
        var cu = 'root';
        if (argv[0] === '-u') { cu = argv[1]; argv = argv.slice(2); }
        /* VM : « sudo -u zz id » → deux lignes, statut 1, rien n'est lancé. */
        if (cu !== 'root' && !sys.users[cu]) { ecrireVers(fds, 2, 'sudo: unknown user ' + cu + '\nsudo: error initializing audit plugin sudoers_audit\n', r); r.statut = 1; r.lit = 0; r.execPar = credLigne.utilisateur; return; }
        cmdCred = cu === 'root' ? FS.credRoot() : FS.cred(sys, { utilisateur: cu });
        cmdCred.cwd = credLigne.cwd; r.sudo = true;
      }
      r.execPar = cmdCred.utilisateur;
      var lec = lecteur(fds[0]);
      var etat = { infini: null };
      var ctx = {
        argv: argv, cred: cmdCred, sys: sys,
        ecrire: function (fd, texte) { return ecrireVers(fds, fd, texte, r); },
        entree: function () { return lec.toutLire(); },
        entreeLignes: function (n) { return lec.lireLignes(n); },
        entreeBrute: function () { return lec.brut(); },
        entreeRepertoire: function () { return lec.repertoire(); },
        infini: function (m) { etat.infini = m; },
        erreurFs: function (x) { r.erreursFs = (r.erreursFs || []).concat([x]); }
      };
      var out;
      if (argv[0] === 'sh' || argv[0] === 'bash') {
        if (argv[1] !== '-c') { ecrireVers(fds, 2, argv[0] + ': le simulateur ne prend que la forme « ' + argv[0] + ' -c \'…\' »\n', r); out = { statut: 2, lit: 0 }; }
        else {
          var sous = Shell.executer(argv[2] || '', { sys: sys, cred: cmdCred, pipefail: options.pipefail, _shell: argv[0],
            _parent: { fds: fds, r: r, profondeur: parent ? parent.profondeur + 1 : 0, trouverDesc: trouverDesc, ecrireDesc: ecrireDesc, lecteur: lecteur } });
          out = { statut: sous.statut, lit: 0 };
          r.sousLigne = sous;
        }
      } else if (!CMD[argv[0]]) { ecrireVers(fds, 2, prefixeShell + argv[0] + (nomShell === 'sh' ? ': not found\n' : ': command not found\n'), r); out = { statut: 127, lit: 0 }; }
      else out = CMD[argv[0]](ctx);
      r.statut = out.statut;
      r.lit = lec.lu || out.lit || 0;
      if (etat.infini) r.infini = etat.infini;
    });
    /* SIGPIPE (pipe(7), signal(7)) : un producteur dont le lecteur s'arrête avant la fin est tué
     * par SIGPIPE, statut 141 (VM : « yes | head -1 » donne PIPESTATUS 141 0). Issue déterministe
     * d'une course : le tube absorbe 65 536 octets ; un producteur sans fin, ou qui écrit plus que
     * ce que son lecteur a lu plus cette capacité, reçoit SIGPIPE. */
    for (var i = 0; i + 1 < res.etages.length; i++) {
      var prod = res.etages[i], cons = res.etages[i + 1];
      if (prod.echecRedirection) continue;
      var luCons = cons.echecRedirection ? 0 : (cons.lit === 'tout' ? Infinity : (cons.lit || 0));
      if (cons.fds && !/^pipe:/.test(String(cons.fds[0] || ''))) luCons = 0;
      if (prod.infini && /^pipe:/.test(String(prod.fds[1] || ''))) {
        if (luCons === Infinity) { prod.statut = null; prod.sansFin = true; res.erreurs.push('l\'étage ' + prod.numero + ' ne s\'arrête jamais : son lecteur lit tout'); }
        else { prod.statut = 141; prod.sigpipe = true; }
      } else if ((prod.ecritTube || 0) > luCons + CAPACITE_TUBE) { prod.statut = 141; prod.sigpipe = true; }
    }
    var sts = res.etages.map(function (e2) { return e2.statut; });
    res.pipestatus = sts;
    if (options.pipefail) {
      /* bash(1), « Pipelines » : avec pipefail, le statut est celui de la dernière commande (la
       * plus à droite) sortie avec un statut non nul, ou zéro. */
      var nz = sts.filter(function (x) { return x !== 0 && x !== null; });
      res.statut = sts.some(function (x) { return x === null; }) ? null : (nz.length ? nz[nz.length - 1] : 0);
    } else res.statut = sts.some(function (x) { return x === null; }) ? null : sts[sts.length - 1];
    res.fichiers = {};
    Object.keys(descs).forEach(function (n) {
      var d = descs[n];
      if (d.type === 'fichier' && !d.lecture) { var rr = FS.resoudre(sys, FS.credRoot(), d.chemin, { suivre: true }); if (rr.ok) res.fichiers[d.chemin] = sys.inodes[rr.ino].contenu || ''; }
    });
    res.etages.forEach(function (e2) { if (e2.sousLigne) Object.keys(e2.sousLigne.fichiers || {}).forEach(function (c) { res.fichiers[c] = e2.sousLigne.fichiers[c]; }); });
    res.sortieTerminal = res.terminal.map(function (x) { return x.texte; }).join('');
    return res;
  };

  /* =======================================================================
   * E. RENDUS DE TERMINAL ET TERMINAL SIMULÉ
   * ======================================================================= */

  /* Chaque rendu produit des lignes au format relevé dans la VM de labo le 2026-12-04 (Debian 13,
   * coreutils 9.7, util-linux 2.41, procps-ng 4.0.4, lsof 4.99). Les dates et heures sont celles
   * de l'horloge simulée (LinuxSim.render.DATE), jamais l'heure réelle : le moteur reste
   * déterministe. */
  var Render = LS.render = {};
  Render.DATE = { court: 'Dec  4 08:40', long: '2026-12-04 08:40:00.000000000 +0000' };
  function colonnes(lignes, alignDroite, sep) {
    var w = [];
    lignes.forEach(function (l) { l.forEach(function (c, i) { w[i] = Math.max(w[i] || 0, String(c).length); }); });
    return lignes.map(function (l) {
      return l.map(function (c, i) { return i === l.length - 1 && !alignDroite[i] ? String(c) : pad(c, w[i], !alignDroite[i]); }).join(sep === undefined ? ' ' : sep);
    });
  }
  Render.colonnes = colonnes;
  function typeLettre(i) { return i.type === 'd' ? 'd' : i.type === 'l' ? 'l' : 'f'; }
  function modeLs(i) { return Mode.symbolique(i.mode, typeLettre(i)) + (i.acl ? '+' : ''); }
  function nlinkAffiche(sys, i) {
    if (i.type !== 'd') return i.nlink;
    var n = 2;
    Object.keys(i.entrees).forEach(function (k) { var e = sys.inodes[i.entrees[k]]; if (e && e.type === 'd') n++; });
    return n;
  }
  /* Répertoire sur tmpfs : 40 octets plus 20 par entrée (BOGO_DIRENT_SIZE, mm/shmem.c), aucun
   * bloc (VM : « Size: 80 Blocks: 0 » pour deux entrées). */
  function surTmpfs(sys, i) { var mt = sys && montageParId(sys, i.dev); return !!(mt && mt.fs === 'tmpfs'); }
  function tailleInode(sys, i) { return i.type === 'd' && surTmpfs(sys, i) ? 40 + 20 * Object.keys(i.entrees || {}).length : i.taille; }
  function blocs1k(i, sys) { return i.type === 'l' ? 0 : i.type === 'd' ? (surTmpfs(sys, i) ? 0 : 4) : Math.ceil(i.taille / 4096) * 4; }

  /* ls -l (VM : « -rw-r----- 2 alice dev 8 Dec  4 08:40 notes.txt », « total 8 » en tête d'un
   * répertoire, « + » quand une ACL existe). */
  Render.lsl = function (sys, cred, chemin, opts) {
    opts = opts || {};
    var r = FS.operer(sys, cred, 'stat', { chemin: chemin, suivre: !opts.d && true });
    if (!r.ok) return { lignes: ["ls: cannot access '" + chemin + "': " + msgErrno(r.errno)], statut: 2 };
    var i = r.valeur.inode;
    function ligne(ino, nom) {
      var x = sys.inodes[ino];
      return [modeLs(x), String(nlinkAffiche(sys, x)), nomUid(sys, x.uid), nomGid(sys, x.gid), String(tailleInode(sys, x)), Render.DATE.court, nom + (x.type === 'l' ? ' -> ' + x.cible : '')];
    }
    if (opts.brut && (i.type !== 'd' || opts.d)) return { rows: [ligne(r.valeur.ino, chemin)], statut: 0 };
    if (i.type !== 'd' || opts.d) return { lignes: colonnes([ligne(r.valeur.ino, chemin)], [false, true, false, false, true, false, false]), statut: 0 };
    var l = FS.operer(sys, cred, 'lister', { chemin: chemin });
    if (!l.ok) return { lignes: ["ls: cannot open directory '" + chemin + "': " + msgErrno(l.errno)], statut: 2 };
    var dir = sys.inodes[r.valeur.ino];
    if (!l.valeur.details) {
      var out = l.valeur.noms.map(function (n) { return ['-?????????', '?', '?', '?', '?', '           ?', n]; });
      return { lignes: ['total 0'].concat(colonnes(out, [false, true, false, false, true, false, false])).concat(l.valeur.noms.map(function (n) { return "ls: cannot access '" + chemin.replace(/\/$/, '') + '/' + n + "': Permission denied"; })), statut: 1 };
    }
    var noms = l.valeur.noms.filter(function (n) { return opts.a || n.charAt(0) !== '.'; });
    var inoDe = function (n) { var e = dir.entrees[n]; var mt = montageSur(sys, e); return mt ? mt.racine : e; };
    /* -a : « . » et « .. » en tête, comptés dans total (VM). */
    var speciaux = [];
    if (opts.a) {
      var rp = FS.resoudre(sys, credRoot(), normaliser(chemin + '/..', cred.cwd), { suivre: true });
      speciaux = [[r.valeur.ino, '.'], [rp.ok ? rp.ino : r.valeur.ino, '..']];
    }
    var lignes = speciaux.map(function (x) { return ligne(x[0], x[1]); }).concat(noms.map(function (n) { return ligne(inoDe(n), n); }));
    var total = speciaux.reduce(function (s, x) { return s + blocs1k(sys.inodes[x[0]], sys); }, 0) + noms.reduce(function (s, n) { return s + blocs1k(sys.inodes[inoDe(n)], sys); }, 0);
    return { lignes: ['total ' + total].concat(colonnes(lignes, [false, true, false, false, true, false, false])), statut: 0 };
  };
  /* stat (coreutils 9.7 ; VM : « Access: (0640/-rw-r-----)  Uid: ( 1001/   alice)   Gid: ( 1000/     dev) »). */
  Render.stat = function (sys, cred, chemin) {
    var r = FS.operer(sys, cred, 'stat', { chemin: chemin, suivre: false });
    if (!r.ok) return { lignes: ["stat: cannot statx '" + chemin + "': " + msgErrno(r.errno)], statut: 1 };
    var i = r.valeur.inode, mt = montageParId(sys, i.dev);
    var type = i.type === 'd' ? 'directory' : i.type === 'l' ? 'symbolic link' : (i.taille === 0 ? 'regular empty file' : 'regular file');
    var blocs = i.type === 'l' ? 0 : i.type === 'd' ? (surTmpfs(sys, i) ? 0 : 8) : Math.ceil(i.taille / 4096) * 8;
    var dev = mt.fs === 'tmpfs' ? '0,' + (30 + mt.id) : '254,' + (mt.id + 1);
    return { lignes: [
      '  File: ' + chemin + (i.type === 'l' ? ' -> ' + i.cible : ''),
      '  Size: ' + pad(tailleInode(sys, i), 10, true) + '\tBlocks: ' + pad(blocs, 10, true) + ' IO Block: ' + pad(4096, 6, true) + ' ' + type,
      'Device: ' + dev + '\tInode: ' + pad(i.ino, 11, true) + ' Links: ' + nlinkAffiche(sys, i),
      'Access: (' + Mode.octal(i.mode, 4) + '/' + Mode.symbolique(i.mode, typeLettre(i)) + ')  Uid: (' + pad(i.uid, 5) + '/' + pad(nomUid(sys, i.uid), 8) + ')   Gid: (' + pad(i.gid, 5) + '/' + pad(nomGid(sys, i.gid), 8) + ')',
      'Access: ' + Render.DATE.long, 'Modify: ' + Render.DATE.long, 'Change: ' + Render.DATE.long, ' Birth: ' + Render.DATE.long
    ], statut: 0 };
  };
  /* namei -l (util-linux ; VM : un composant par ligne, et « notes.txt - Permission denied »
   * aligné sur la colonne des noms quand l'inode ne peut pas être lu). */
  Render.namei = function (sys, cred, chemin) {
    var lignes = [['f:', chemin]], rows = [];
    var parts = decouper(chemin), cur = sys.racine, curChemin = '/';
    function ajout(ino, nom, indent) { var x = sys.inodes[ino]; rows.push({ cols: [Mode.symbolique(x.mode, typeLettre(x)), nomUid(sys, x.uid), nomGid(sys, x.gid)], nom: nom + (x.type === 'l' ? ' -> ' + (x.cible || '') : ''), indent: indent }); }
    /* Chemin relatif : namei part du répertoire courant, sans ligne « / » (VM). */
    if (String(chemin).charAt(0) !== '/') { var rc = FS.resoudre(sys, credRoot(), cred.cwd || '/', { suivre: true }); if (rc.ok) cur = rc.ino; }
    else ajout(cur, '/', 0);
    var erreur = null;
    (function marcher(liste, indent, depth) {
      for (var k = 0; k < liste.length && !erreur; k++) {
        var nom = liste[k];
        var d = sys.inodes[cur];
        if (d.type !== 'd') { erreur = { nom: nom, msg: 'Not a directory', indent: indent }; return; }
        if (!FS.permission(sys, cred, d, X).ok) { erreur = { nom: nom, msg: 'Permission denied', indent: indent }; return; }
        var e = d.entrees[nom];
        if (e === undefined) { erreur = { nom: nom, msg: 'No such file or directory', indent: indent }; return; }
        var mt = montageSur(sys, e); if (mt) e = mt.racine;
        ajout(e, nom, indent);
        var x = sys.inodes[e];
        if (x.type === 'l' && depth < MAXSYMLINKS) {
          var saveCur = cur;
          if (String(x.cible || '').charAt(0) === '/') { cur = sys.racine; ajout(cur, '/', indent + 2); }
          marcher(decouper(x.cible || ''), indent + 2, depth + 1);
          if (erreur) return;
          void saveCur;
        } else cur = e;
      }
    })(parts, 0, 0);
    var w = [0, 0, 0];
    rows.forEach(function (r) { r.cols.forEach(function (c, i) { w[i] = Math.max(w[i], c.length); }); });
    rows.forEach(function (r) { lignes.push([pad(r.cols[0], w[0], true), pad(r.cols[1], w[1], true), pad(r.cols[2], w[2], true), pad('', r.indent, true) + r.nom]); });
    var out = lignes.map(function (l) { return l.join(' '); });
    if (erreur) out.push(pad('', w[0] + w[1] + w[2] + 4 + erreur.indent, true) + erreur.nom + ' - ' + erreur.msg);
    void curChemin;
    return { lignes: out, statut: erreur ? 1 : 0 };
  };
  /* id (VM : « uid=1001(alice) gid=1002(alice) euid=0(root) groups=1002(alice),1000(dev) »). */
  Render.id = function (sys, cred) {
    var g = [cred.egid].concat(cred.groupes.filter(function (x) { return x !== cred.egid; }));
    return { lignes: ['uid=' + cred.uid + '(' + nomUid(sys, cred.uid) + ') gid=' + cred.egid + '(' + nomGid(sys, cred.egid) + ')' + (cred.euid !== cred.uid ? ' euid=' + cred.euid + '(' + nomUid(sys, cred.euid) + ')' : '') + ' groups=' + g.map(function (x) { return x + '(' + nomGid(sys, x) + ')'; }).join(',')], statut: 0 };
  };
  function tailleHumaine(octetsN) {
    /* df -h : puissances de 1024, arrondi vers le haut, une décimale sous 10 (VM : « 9.7G »). */
    var u = ['', 'K', 'M', 'G', 'T'], v = octetsN, k = 0;
    while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
    if (k === 0) return String(octetsN);
    if (v < 10) { var r = Math.ceil(v * 10) / 10; if (r >= 10) return '10' + u[k]; return r.toFixed(1) + u[k]; }
    return Math.ceil(v) + u[k];
  }
  Render.tailleHumaine = tailleHumaine;
  /* df, df -h, df -i (coreutils 9.7 : colonne source de 14 caractères au moins, nombres alignés à
   * droite sur 5 au moins, pourcentage arrondi vers le haut). */
  Render.df = function (sys, points, opts) {
    opts = opts || {};
    var mts = points && points.length ? points.map(function (p) { return montageDuChemin(sys, p); }) : sys.mounts;
    var vus = {};
    mts = mts.filter(function (m) { if (vus[m.id]) return false; vus[m.id] = true; return true; });
    var tete, rows;
    function pc(u, t) { return t ? Math.ceil(u * 100 / t) + '%' : '-'; }
    if (opts.i) {
      tete = ['Filesystem', 'Inodes', 'IUsed', 'IFree', 'IUse%', 'Mounted on'];
      rows = mts.map(function (m) { var u = FS.usage(sys, m); var tot = m.inodes !== null ? m.inodes : (m.point === '/' ? 647168 : 65536); /* défaut : la racine de la VM (df -i) */ var libre = tot - u.inodes_utilises; return [m.source, String(tot), String(u.inodes_utilises), String(libre), pc(u.inodes_utilises, tot), m.point]; });
    } else if (opts.h) {
      tete = ['Filesystem', 'Size', 'Used', 'Avail', 'Use%', 'Mounted on'];
      rows = mts.map(function (m) { var u = FS.usage(sys, m); return [m.source, tailleHumaine(u.taille), tailleHumaine(u.utilise), tailleHumaine(u.libre), pc(u.utilise, u.utilise + u.libre), m.point]; });
    } else {
      tete = ['Filesystem', '1K-blocks', 'Used', 'Available', 'Use%', 'Mounted on'];
      rows = mts.map(function (m) { var u = FS.usage(sys, m); return [m.source, String(Math.ceil(u.taille / 1024)), String(Math.ceil(u.utilise / 1024)), String(Math.floor(u.libre / 1024)), pc(u.utilise, u.utilise + u.libre), m.point]; });
    }
    var all = [tete].concat(rows);
    var w = [14, 5, 5, 5, 4, 0];
    all.forEach(function (l) { l.forEach(function (c, i) { w[i] = Math.max(w[i], c.length); }); });
    return { lignes: all.map(function (l) { return l.map(function (c, i) { return i === 5 ? c : pad(c, w[i], i === 0); }).join(' '); }), statut: 0 };
  };
  Render.du = function (sys, chemin, opts) {
    var o = FS.du(sys, chemin);
    return { lignes: [(opts && opts.h ? tailleHumaine(o) : String(Math.ceil(o / 1024))) + '\t' + chemin], statut: 0 };
  };
  /* lsof et lsof +L1 (VM : « sleep 6531 bob 3w REG 0,33 1000000 0 30 /tmp/… (deleted) » ;
   * l'alignement exact des colonnes de lsof est approché, les valeurs sont celles du modèle). */
  Render.lsof = function (sys, opts) {
    opts = opts || {};
    var tete = ['COMMAND', 'PID', 'USER', 'FD', 'TYPE', 'DEVICE', 'SIZE/OFF'].concat(opts.L1 ? ['NLINK'] : []).concat(['NODE', 'NAME']);
    var rows = [];
    sys.procs.slice().sort(function (a, b) { return a.pid - b.pid; }).forEach(function (p) {
      if (opts.pid !== undefined && p.pid !== +opts.pid) return;
      p.fds.forEach(function (f) {
        var i = sys.inodes[f.ino];
        if (!i) return;
        if (opts.L1 && i.nlink >= 1) return;
        var mt = montageParId(sys, i.dev);
        var dev = mt.fs === 'tmpfs' ? '0,' + (30 + mt.id) : '254,' + (mt.id + 1);
        rows.push([p.comm.slice(0, 9), String(p.pid), p.utilisateur, f.fd + (f.acces || 'w'), i.type === 'd' ? 'DIR' : 'REG', dev, String(i.taille)].concat(opts.L1 ? [String(i.nlink)] : []).concat([String(i.ino), f.chemin + (i.nlink < 1 ? ' (deleted)' : '')]));
      });
    });
    if (!rows.length) return { lignes: [], statut: 1 };
    /* Alignement relevé dans la VM (lsof 4.99, « lsof +L1 ») : COMMAND à gauche, PID et USER à
     * droite, FD et TYPE à gauche sur quatre au moins ; DEVICE, SIZE/OFF, NLINK et NODE à droite,
     * la valeur finissant un cran avant la fin de l'en-tête ; NAME suit NODE après une espace. */
    var n = tete.length;
    var w = tete.map(function (h, k) { return Math.max(h.length, k === 3 || k === 4 ? 4 : 0); });
    rows.forEach(function (r) { r.forEach(function (c, k) { var long = c.length + (k >= 5 && k < n - 1 ? 1 : 0); if (long > w[k]) w[k] = long; }); });
    var tetes = tete.map(function (h, k) { return k === n - 1 ? h : (k === 1 || k === 2 || (k >= 5 && k < n - 1) ? pad(h, w[k], false) : pad(h, w[k], true)); }).join(' ');
    var lignesL = rows.map(function (r) {
      var o = '';
      r.forEach(function (c, k) {
        if (k === n - 1) { o += c; return; }
        if (k === 0 || k === 3 || k === 4) o += pad(c, w[k], true) + ' ';
        else if (k === 1 || k === 2) o += pad(c, w[k], false) + ' ';
        else if (k === n - 2) o += pad(c, w[k] - 1, false) + ' ';
        else o += pad(c, w[k] - 1, false) + '  ';
      });
      return o;
    });
    return { lignes: [tetes].concat(lignesL), statut: 0 };
  };
  /* /proc/PID/status (proc_pid_status(5)) : extrait, masques en hexadécimal sur 16 chiffres. */
  function masqueHex(liste, table) {
    var hi = 0, lo = 0;
    liste.forEach(function (n) { var b = table(n); if (b === null || b === undefined || b < 0) return; if (b < 32) lo = (lo | (1 << b)) >>> 0; else hi = (hi | (1 << (b - 32))) >>> 0; });
    return ('00000000' + hi.toString(16)).slice(-8) + ('00000000' + lo.toString(16)).slice(-8);
  }
  Render.masqueSignaux = function (liste) { return masqueHex(liste, function (s) { var n = Sig.numero(s); return n ? n - 1 : null; }); };
  Render.masqueCaps = function (liste) { return masqueHex(liste, function (c) { return CAPS.indexOf(c); }); };
  var NOMS_ETAT = { R: 'R (running)', S: 'S (sleeping)', D: 'D (disk sleep)', T: 'T (stopped)', Z: 'Z (zombie)' };
  Render.procStatus = function (p) {
    var ign = [], cgt = [];
    Object.keys(p.dispositions || {}).forEach(function (s) { if (p.dispositions[s] === 'ignore') ign.push(s); if (p.dispositions[s] === 'gestionnaire') cgt.push(s); });
    return { lignes: [
      'Name:\t' + p.comm, 'State:\t' + (NOMS_ETAT[p.etat] || p.etat), 'Tgid:\t' + p.pid, 'Pid:\t' + p.pid, 'PPid:\t' + p.ppid,
      'Uid:\t' + [p.uid, p.euid, p.suid, p.euid].join('\t'), 'Gid:\t' + [p.gid || 0, p.gid || 0, p.gid || 0, p.gid || 0].join('\t'),
      /* Le noyau trie les groupes supplémentaires (groups_sort(), kernel/groups.c ; VM). */
      'Groups:\t' + (p.groupes || [p.gid || 0]).slice().sort(function (a, b) { return a - b; }).join(' ') + ' ',
      'NSpid:\t' + Object.keys(p.nspid || { 0: p.pid }).sort().map(function (k) { return p.nspid[k]; }).join('\t'),
      'SigPnd:\t' + Render.masqueSignaux(p.pendants || []), 'SigBlk:\t' + Render.masqueSignaux(p.masque || []),
      'SigIgn:\t' + Render.masqueSignaux(ign), 'SigCgt:\t' + Render.masqueSignaux(cgt),
      'CapEff:\t' + Render.masqueCaps(p.caps || []), 'NoNewPrivs:\t' + (p.nnp ? 1 : 0)
    ], statut: 0 };
  };
  /* ps (procps-ng 4.0.4) : colonnes PID et PPID sur 7, STAT avec « s » pour un chef de session et
   * « + » pour le groupe de premier plan (VM : « 6140 6139 Ss do_wai bash »). */
  /* [en-tête, à droite, valeur, largeur minimale] : largeurs de procps-ng 4.0.4 (VM : TT 8, USER
   * 8 élargie au besoin, UID 5, WCHAN 6 ; formats -f et par défaut : C 2, STIME 5, TTY 8,
   * TIME 8). Le moteur est sans horloge réelle : C 0, STIME l'heure simulée, TIME 00:00:00. */
  var COLS_PS = {
    pid: ['PID', true, function (p) { return p.pid; }, 7], ppid: ['PPID', true, function (p) { return p.ppid; }, 7],
    pgid: ['PGID', true, function (p) { return p.pgid; }, 7], sid: ['SID', true, function (p) { return p.sid; }, 7],
    tty: ['TT', false, function (p) { return p.tty || '?'; }, 8], stat: ['STAT', false, function (p, c) { return statPs(p, c); }, 4],
    user: ['USER', false, function (p, c) { return c.nomUid(p.euid); }, 8], uid: ['UID', true, function (p) { return p.euid; }, 5],
    comm: ['COMMAND', false, function (p) { return p.comm; }, 0], args: ['COMMAND', false, function (p) { return p.comm; }, 0], cmd: ['CMD', false, function (p) { return p.comm; }, 0],
    wchan: ['WCHAN', false, function (p) { return wchanPs(p); }, 6],
    c: ['C', true, function () { return 0; }, 2], stime: ['STIME', false, function () { return Render.DATE.court.slice(-5); }, 5],
    time: ['TIME', true, function () { return '00:00:00'; }, 8], _tty: ['TTY', false, function (p) { return p.tty || '?'; }, 8],
    _uidnom: ['UID', false, function (p, c) { return c.nomUid(p.euid); }, 8]
  };
  /* WCHAN (VM) : do_wai pour un wait, do_sig pour un arrêté, pipe_r pour un lecteur de tube,
   * hrtime pour un sommeil, io_sch en D. */
  function wchanPs(p) {
    if (p.etat === 'T') return 'do_sig';
    if (p.etat === 'D') return 'io_sch';
    if (p.etat !== 'S') return '-';
    if (p.wchan) return p.wchan;
    var a = p.attente && typeof p.attente === 'object' ? p.attente.type : p.attente;
    if (a === 'wait' || a === 'job') return 'do_wai';
    if (a === 'read') return p.attenteTerminal ? 'wait_w' : 'pipe_r';
    return 'hrtime';
  }
  function statPs(p, c) {
    var s = p.etat === 'disparu' ? 'X' : p.etat;
    if (p.pid === p.sid) s += 's';
    if (p.tty && c.fg && c.fg[p.tty] === p.pgid) s += '+';
    return s;
  }
  Render.ps = function (procs, cols, ctx) {
    cols = cols && cols.length ? cols : ['pid', 'tty', 'stat', 'comm'];
    ctx = ctx || {};
    ctx.nomUid = ctx.nomUid || function (u) { return String(u); };
    var liste = procs.filter(function (p) { return p.etat !== 'disparu'; }).sort(function (a, b) { return a.pid - b.pid; });
    var w = cols.map(function (c) { var d = COLS_PS[c]; return Math.max(d[3] || 0, d[0].length); });
    var data = liste.map(function (p) { return cols.map(function (c, i) { var v = String(COLS_PS[c][2](p, ctx)); w[i] = Math.max(w[i], v.length); return v; }); });
    var tete = cols.map(function (c) { return COLS_PS[c][0]; });
    function fmt(l) { return l.map(function (v, i) { var d = COLS_PS[cols[i]]; return i === l.length - 1 && !d[1] ? v : pad(v, w[i], !d[1]); }).join(' '); }
    return { lignes: [fmt(tete)].concat(data.map(fmt)), statut: 0 };
  };
  Render.COLONNES_PS = Object.keys(COLS_PS);
  /* ls -l /proc/PID/fd (VM : « l-wx------ 1 bob bob 64 Dec  4 08:41 3 -> /tmp/app.log (deleted) »). */
  Render.procFd = function (sys, p) {
    var u = p.utilisateur || 'root';
    var rows = p.fds.slice().sort(function (a, b) { return a.fd - b.fd; }).map(function (f) {
      var i = sys.inodes[f.ino];
      var m = f.acces === 'r' ? 'lr-x------' : f.acces === 'rw' ? 'lrwx------' : 'l-wx------';
      return [m, '1', u, u, '64', Render.DATE.court, f.fd + ' -> ' + f.chemin + (i && i.nlink < 1 ? ' (deleted)' : '')];
    });
    return { lignes: ['total 0'].concat(colonnes(rows, [false, true, false, false, true, false, false])), statut: 0 };
  };
  /* getfacl (acl 2.3 ; VM : « user:bob:rw-	#effective:r-- » quand le masque réduit l'entrée). */
  Render.getfacl = function (sys, cred, chemin) {
    var r = FS.operer(sys, cred, 'stat', { chemin: chemin, suivre: true });
    if (!r.ok) return { lignes: ['getfacl: ' + chemin + ': ' + msgErrno(r.errno)], statut: 1 };
    var i = r.valeur.inode, a = i.acl, m = a ? a.mask : null;
    var nomAff = chemin.replace(/^\//, '');
    var l = ['# file: ' + nomAff, '# owner: ' + nomUid(sys, i.uid), '# group: ' + nomGid(sys, i.gid)];
    var sf = i.mode & (S_ISUID | S_ISGID | S_ISVTX);
    if (sf) l.push('# flags: ' + (sf & S_ISUID ? 's' : '-') + (sf & S_ISGID ? 's' : '-') + (sf & S_ISVTX ? 't' : '-'));
    function rwx(b) { return (b & R ? 'r' : '-') + (b & W ? 'w' : '-') + (b & X ? 'x' : '-'); }
    function eff(b) { return m !== null && (b & m) !== b ? '\t#effective:' + rwx(b & m) : ''; }
    l.push('user::' + rwx((i.mode >> 6) & 7));
    if (a) Object.keys(a.user).forEach(function (u) { l.push('user:' + nomUid(sys, +u) + ':' + rwx(a.user[u]) + eff(a.user[u])); });
    l.push('group::' + rwx(a ? a.groupObj : (i.mode >> 3) & 7) + (a ? eff(a.groupObj) : ''));
    if (a) Object.keys(a.group).forEach(function (g) { l.push('group:' + nomGid(sys, +g) + ':' + rwx(a.group[g]) + eff(a.group[g])); });
    if (a && m !== null) l.push('mask::' + rwx(m));
    l.push('other::' + rwx(i.mode & 7));
    l.push('');
    return { lignes: l, statut: 0 };
  };
  /* findmnt (util-linux ; VM : « /srv/m03/t tmpfs tmpfs rw,nosuid,noexec,relatime,… »). */
  Render.findmnt = function (sys, point) {
    var mts = point ? sys.mounts.filter(function (m) { return m.point === normaliser(point); }) : sys.mounts;
    if (!mts.length) return { lignes: [], statut: 1 };
    var rows = mts.map(function (m) {
      /* Ordre du noyau (show_mnt_opts, fs/proc_namespace.c) : ro|rw, nosuid, nodev, noexec, puis
       * l'atime ; ensuite les options propres au système de fichiers (VM : « rw,nosuid,noexec,relatime,size=1024k,… »). */
      var a_ = function (x) { return m.options.indexOf(x) >= 0; };
      var o = [m.ro ? 'ro' : 'rw'].concat(m.nosuid ? ['nosuid'] : []).concat(a_('nodev') ? ['nodev'] : []).concat(m.noexec ? ['noexec'] : []).concat([a_('noatime') ? 'noatime' : 'relatime']);
      m.options.forEach(function (x) { if (OPTIONS_EFFET.indexOf(x) < 0 && ['nodev', 'dev', 'noatime', 'relatime', 'defaults'].indexOf(x) < 0 && o.indexOf(x) < 0) o.push(x); });
      return [m.point, m.source, m.fs, o.join(',')];
    });
    return { lignes: colonnes([['TARGET', 'SOURCE', 'FSTYPE', 'OPTIONS']].concat(rows), [false, false, false, false]), statut: 0 };
  };

  /* ---- E.2 Machine et terminal simulé (exercices « panne ») ----
   * Une machine regroupe l'état de tous les sous-systèmes : le cœur y met « sys » (fichiers,
   * comptes, montages et processus qui tiennent des fichiers) ; un sous-système enregistré
   * avec un crochet « machine » y ajoute le sien (unités systemd, cgroups…). */
  LS.machine = {};
  REG.machines = [];
  var registerAvant = LS.register;
  LS.register = function (def) {
    registerAvant(def);
    if (typeof def.machine === 'function') REG.machines.push(def.machine);
    return LS;
  };
  LS.machine.construire = function (def) {
    def = def || {};
    var sysDef = def.systeme || {};
    var m = { def: def, sys: FS.construire(sysDef), compteurs: {}, historique: [], acteur: def.acteur || { utilisateur: 'root' } };
    m.cred = FS.cred(m.sys, m.acteur);
    REG.machines.forEach(function (f) { f(m, def); });
    return m;
  };
  /* Commandes du terminal. Chaque entrée : { outil(argv) -> identifiant d'outil compté et
   * contrôlé contre la liste « outils » de l'exercice, executer(machine, argv, ligne) ->
   * { lignes, statut } }. Un sous-système en ajoute par LinuxSim.register({ commandes }). */
  var TERM = REG.commandes;
  function argsSansOptions(argv) { return argv.slice(1).filter(function (x) { return !/^-/.test(x) && x.charAt(0) !== '+'; }); }
  function procsVues(m) {
    var fg = {};
    return m.sys.procs.map(function (p) {
      var u = m.sys.users[p.utilisateur] || { uid: 0, gid: 0 };
      var disp = {};
      Object.keys(p.dispositions || {}).forEach(function (k) { var n = Sig.nom(k); if (n) disp[n] = typeof p.dispositions[k] === 'string' ? p.dispositions[k] : (p.dispositions[k].action || 'gestionnaire'); });
      return { pid: p.pid, ppid: p.ppid, pgid: p.pgid || p.pid, sid: p.sid !== undefined ? p.sid : p.ppid, tty: p.tty || null, comm: p.comm, etat: p.etat || 'S', uid: u.uid, euid: u.uid, suid: u.uid, gid: u.gid,
        groupes: [u.gid].concat((u.groupes || []).map(function (g) { return gidDe(m.sys, g); }).filter(function (g) { return g !== u.gid; })),
        dispositions: disp, masque: arr(p.masque).map(Sig.nom).filter(Boolean), pendants: [], caps: p.capabilities !== undefined ? normCaps(p.capabilities) : (u.uid === 0 ? CAPS.slice() : []), nnp: !!p.nnp, nspid: { 0: p.pid } };
    }).concat([]).map(function (x) { x._fg = fg; return x; });
  }
  TERM.ls = { outil: function () { return 'ls'; }, executer: function (m, argv) {
    var longue = argv.slice(1).some(function (x) { return /^-[a-zA-Z]*l/.test(x); });
    var dOpt = argv.slice(1).some(function (x) { return /^-[a-zA-Z]*d/.test(x); });
    var cibles = argsSansOptions(argv); if (!cibles.length) cibles = [m.cred.cwd];
    var out = [], st = 0;
    if (longue && !dOpt) {
      /* ls -l a b : erreurs, puis les fichiers dans une seule table sans en-tête, puis chaque
       * répertoire sous « nom: » s'il y a plusieurs arguments (VM). */
      var aOpt = argv.slice(1).some(function (x) { return /^-[a-zA-Z]*a/.test(x); });
      var errs2 = [], rowsF = [], reps = [];
      cibles.slice().sort().forEach(function (c) {
        if (/^\/proc\/\d+\/fd\/?$/.test(c)) { reps.push(c); return; }
        var r0 = FS.operer(m.sys, m.cred, 'stat', { chemin: c, suivre: true });
        if (!r0.ok) { errs2.push("ls: cannot access '" + c + "': " + msgErrno(r0.errno)); st = 2; return; }
        if (r0.valeur.inode.type === 'd') reps.push(c); else rowsF = rowsF.concat(Render.lsl(m.sys, m.cred, c, { brut: true }).rows || []);
      });
      out = errs2.concat(rowsF.length ? colonnes(rowsF, [false, true, false, false, true, false, false]) : []);
      reps.forEach(function (c, k) {
        var mproc2 = /^\/proc\/(\d+)\/fd\/?$/.exec(c);
        if (cibles.length > 1) out.push((k || rowsF.length ? '\n' : '') + c + ':');
        if (mproc2) { var p2 = m.sys.procs.find(function (x) { return x.pid === +mproc2[1]; }); if (!p2) { out.push("ls: cannot access '" + c + "': No such file or directory"); st = 2; return; } out = out.concat(Render.procFd(m.sys, p2).lignes); return; }
        var r = Render.lsl(m.sys, m.cred, c, { a: aOpt }); out = out.concat(r.lignes); st = Math.max(st, r.statut);
      });
      return { lignes: out, statut: st };
    }
    if (longue && dOpt) {
      /* ls -ld a b : une seule table, colonnes alignées sur toutes les lignes (VM). */
      var rows = [], errs = [];
      cibles.forEach(function (c) { var r = Render.lsl(m.sys, m.cred, c, { d: true, brut: true }); if (r.rows) rows = rows.concat(r.rows); else { errs = errs.concat(r.lignes); st = Math.max(st, r.statut); } });
      return { lignes: errs.concat(colonnes(rows, [false, true, false, false, true, false, false])), statut: st };
    }
    cibles.forEach(function (c, k) {
      var mproc = /^\/proc\/(\d+)\/fd\/?$/.exec(c);
      if (mproc) { var p = m.sys.procs.find(function (x) { return x.pid === +mproc[1]; }); if (!p) { out.push("ls: cannot access '" + c + "': No such file or directory"); st = 2; return; } out = out.concat(Render.procFd(m.sys, p).lignes); return; }
      if (cibles.length > 1) out.push((k ? '\n' : '') + c + ':');
      if (longue) { var r = Render.lsl(m.sys, m.cred, c, { d: dOpt, a: argv.some(function (x) { return /^-[a-zA-Z]*a/.test(x); }) }); out = out.concat(r.lignes); st = Math.max(st, r.statut); }
      else { var s = Shell.executer('ls ' + citer(c), { sys: m.sys, cred: m.cred }); out = out.concat(s.sortieTerminal.replace(/\n$/, '').split('\n').filter(function (x) { return x !== ''; })); st = Math.max(st, s.statut); }
    });
    return { lignes: out, statut: st };
  } };
  TERM.stat = { outil: function () { return 'stat'; }, executer: function (m, argv) { var o = [], s = 0; argsSansOptions(argv).forEach(function (c) { var r = Render.stat(m.sys, m.cred, c); o = o.concat(r.lignes); s = Math.max(s, r.statut); }); return { lignes: o, statut: s }; } };
  TERM.namei = { outil: function () { return 'namei'; }, executer: function (m, argv) { var o = [], s = 0; argsSansOptions(argv).forEach(function (c) { var r = Render.namei(m.sys, m.cred, c); o = o.concat(r.lignes); s = Math.max(s, r.statut); }); return { lignes: o, statut: s }; } };
  TERM.id = { outil: function () { return 'id'; }, executer: function (m, argv) {
    var u = argsSansOptions(argv)[0];
    if (u) { if (!m.sys.users[u]) return { lignes: ["id: '" + u + "': no such user"], statut: 1 }; return Render.id(m.sys, FS.cred(m.sys, { utilisateur: u })); }
    return Render.id(m.sys, m.cred);
  } };
  TERM.df = { outil: function (argv) { return argv.slice(1).some(function (x) { return /^-[a-zA-Z]*i/.test(x); }) ? 'df-i' : 'df'; }, executer: function (m, argv) {
    var o = argv.slice(1);
    /* Chemin absent : « df: /nope: No such file or directory », statut 1 (VM). */
    var absents = argsSansOptions(argv).filter(function (c) { return !FS.resoudre(m.sys, m.cred, c, { suivre: true }).ok; });
    if (absents.length) return { lignes: absents.map(function (c) { var rr = FS.resoudre(m.sys, m.cred, c, { suivre: true }); return 'df: ' + c + ': ' + msgErrno(rr.errno); }), statut: 1 };
    return Render.df(m.sys, argsSansOptions(argv), { i: o.some(function (x) { return /^-[a-zA-Z]*i/.test(x); }), h: o.some(function (x) { return /^-[a-zA-Z]*h/.test(x); }) });
  } };
  TERM.du = { outil: function () { return 'du'; }, executer: function (m, argv) { var c = argsSansOptions(argv); var o = [], h = argv.some(function (x) { return /^-[a-zA-Z]*h/.test(x); }); var st = 0; (c.length ? c : [m.cred.cwd]).forEach(function (x) { var rr = FS.resoudre(m.sys, m.cred, x, { suivre: true }); if (!rr.ok) { o.push("du: cannot access '" + x + "': " + msgErrno(rr.errno)); st = 1; return; } o = o.concat(Render.du(m.sys, x, { h: h }).lignes); }); return { lignes: o, statut: st }; } };
  TERM.lsof = { outil: function () { return 'lsof'; }, executer: function (m, argv) {
    var pi = argv.indexOf('-p');
    return Render.lsof(m.sys, { L1: argv.indexOf('+L1') >= 0, pid: pi >= 0 ? argv[pi + 1] : undefined });
  } };
  TERM.getfacl = { outil: function () { return 'getfacl'; }, executer: function (m, argv) { var o = [], s = 0;
    /* Sans -p, un chemin absolu ajoute un avertissement sur la sortie d'erreur (VM). */
    if (argv.indexOf('-p') < 0 && argsSansOptions(argv).some(function (c) { return c.charAt(0) === '/'; })) o.push("getfacl: Removing leading '/' from absolute path names");
    argsSansOptions(argv).forEach(function (c) { var r = Render.getfacl(m.sys, m.cred, c); o = o.concat(r.lignes); s = Math.max(s, r.statut); }); return { lignes: o, statut: s }; } };
  TERM.findmnt = { outil: function () { return 'findmnt'; }, executer: function (m, argv) { return Render.findmnt(m.sys, argsSansOptions(argv)[0]); } };
  TERM.ps = { outil: function () { return 'ps'; }, executer: function (m, argv) {
    var oi = argv.findIndex(function (x) { return /^-[a-zA-Z]*o$/.test(x); });
    /* Formats de procps : -f « UID PID PPID C STIME TTY TIME CMD », par défaut « PID TTY TIME CMD » (VM). */
    var cols = oi >= 0 ? String(argv[oi + 1]).split(',') : (argv.indexOf('-ef') >= 0 || argv.indexOf('-f') >= 0 ? ['_uidnom', 'pid', 'ppid', 'c', 'stime', '_tty', 'time', 'cmd'] : ['pid', '_tty', 'time', 'cmd']);
    var inconnues = cols.filter(function (c) { return !COLS_PS[c]; });
    if (inconnues.length) return { lignes: ['error: unknown user-defined format specifier "' + inconnues[0] + '"'], statut: 1 };
    var pi = argv.indexOf('-p');
    var procs = procsVues(m);
    if (pi >= 0) { var l = String(argv[pi + 1]).split(',').map(Number); procs = procs.filter(function (p) { return l.indexOf(p.pid) >= 0; }); }
    return Render.ps(procs, cols, { nomUid: function (u) { return nomUid(m.sys, u); }, fg: {} });
  } };
  TERM.cat = { outil: function (argv) { return /^\/proc\//.test(argv[1] || '') ? 'cat-proc' : 'cat'; }, executer: function (m, argv) {
    var c = argv[1] || '';
    var mp = /^\/proc\/(\d+)\/status$/.exec(c);
    if (mp) { var p = procsVues(m).find(function (x) { return x.pid === +mp[1]; }); if (!p) return { lignes: ['cat: ' + c + ': No such file or directory'], statut: 1 }; return Render.procStatus(p); }
    var r = FS.commande(m.sys, m.cred, argv.map(citer).join(' '));
    return { lignes: r.sortie, statut: r.statut };
  } };
  TERM.ulimit = { outil: function () { return 'ulimit'; }, executer: function (m, argv) { var lim = (m.def.limites || {}); return { lignes: [String(argv.indexOf('-n') >= 0 ? (lim.nofile || 1024) : argv.indexOf('-u') >= 0 ? (lim.nproc || 7680) : 'unlimited')], statut: 0 }; } };
  /* Commandes qui modifient la machine (corrections) : passées à la console de l'état « système ». */
  ['rm', 'chmod', 'chown', 'chgrp', 'setfacl', 'chattr', 'ln', 'mv', 'mkdir', 'rmdir', 'touch', 'truncate', 'kill', 'mount', 'usermod', 'gpasswd', ':', 'newgrp', 'umask', 'sudo'].forEach(function (nom) {
    if (TERM[nom]) return;
    TERM[nom] = { outil: function () { return nom === ':' ? 'truncate' : nom; }, modifie: true, executer: function (m, argv, ligne) {
      var r = FS.commande(m.sys, m.cred, ligne);
      if (r.cred) m.cred = r.cred;
      return { lignes: r.sortie, statut: r.statut, resultat: r.resultat };
    } };
  });
  /* sudo(8) exécute n'importe quel outil du terminal en root (ou -u COMPTE), le temps de la
   * commande (VM : « sudo ls -l /root » liste /root, 0700). */
  TERM.sudo = { outil: function () { return 'sudo'; }, modifie: true, executer: function (m, argv, ligne) {
    var a = argv.slice(1), qui = 'root';
    if (a[0] === '-u') { qui = a[1]; a = a.slice(2); }
    if (qui !== 'root' && !m.sys.users[qui]) return { lignes: ['sudo: unknown user ' + qui, 'sudo: error initializing audit plugin sudoers_audit'], statut: 1 };
    if (!a.length) return { lignes: ['usage: sudo -h | -K | -k | -V'], statut: 1 };
    var sous = TERM[a[0]];
    var c0 = qui === 'root' ? credRoot() : FS.cred(m.sys, { utilisateur: qui });
    c0.cwd = m.cred.cwd;
    if (!sous || sous === TERM.sudo) { var rr = FS.commande(m.sys, c0, a.map(citer).join(' ')); if (rr.inconnue) return { lignes: ['sudo: ' + a[0] + ': command not found'], statut: 1 }; return { lignes: rr.sortie, statut: rr.statut, resultat: rr.resultat }; }
    var garde = m.cred;
    m.cred = c0;
    try { return sous.executer(m, a, a.map(citer).join(' ')); } finally { m.cred = garde; }
  } };
  LS.term = {};
  /* LinuxSim.term.executer(machine, ligne, { outils }) -> { lignes, statut, outil, refuse? }.
   * Une commande hors de la liste « outils » répond « commande non disponible dans ce scénario »
   * et liste les outils (linux-labo-programme.md §3.9). Chaque usage est compté dans
   * machine.compteurs[outil]. */
  LS.term.executer = function (machine, ligne, options) {
    options = options || {};
    var l = trim(ligne);
    if (!l) return { lignes: [], statut: 0, outil: null };
    if (/^:?\s*>\s*\S+$/.test(l)) l = ': ' + l.replace(/^:?\s*/, '');
    var argv = motsShell(l);
    var nom = argv[0], cmd = TERM[nom];
    var outil = cmd ? cmd.outil(argv) : nom;
    var permis = options.outils ? arr(options.outils) : null;
    machine.historique.push(l);
    if (!cmd || (permis && permis.indexOf(outil) < 0)) {
      return { lignes: ['commande non disponible dans ce scénario : ' + nom, 'outils disponibles : ' + (permis ? permis.join(', ') : Object.keys(TERM).sort().join(', '))], statut: 127, outil: outil, refuse: true };
    }
    machine.compteurs[outil] = (machine.compteurs[outil] || 0) + 1;
    var r = cmd.executer(machine, argv, l, options);
    r.outil = outil;
    return r;
  };
  LS.term.outils = function () { return Object.keys(TERM).sort(); };

  /* =======================================================================
   * F. CATALOGUE DES DIAGNOSTICS DU CŒUR (familles M01 à M07)
   * ======================================================================= */

  /* Chaque code se rattache à un type du catalogue de linux-labo-programme.md §2 (champ
   * « type ») ; les types marqués « (moteur) » dans ENGINE.md sont ajoutés par le moteur pour
   * des cas que le programme ne nomme pas (chemin absent, saisie illisible…). */
  var DIAG_COEUR = {
    /* -- 2.1 Fichiers, chemins et droits -- */
    FS_COMPOSANT_SANS_X: { type: 'composant-sans-x', categorie: 'fichiers', titre: 'Un répertoire du chemin refuse la traversée', indices: [
      'L\'accès casse sur {composant} du chemin {chemin}, avant même d\'atteindre la cible.',
      'Pour traverser un répertoire, il faut le droit d\'exécution x dans {classe} : une seule classe s\'applique à un processus donné.',
      'Sur ce répertoire, quelle classe s\'applique à l\'acteur, et que manque-t-il à cette classe pour le traverser ?'] },
    FS_BIT_MODE: { type: 'bit-mode', categorie: 'fichiers', titre: 'Un bit manque à la classe qui s\'applique', indices: [
      'Le refus vient de la cible {chemin} elle-même : le chemin est traversé jusqu\'à elle.',
      'Le noyau compare l\'opération demandée aux trois bits de {classe} sur cet inode, et à eux seuls.',
      'Quelle opération est demandée, et quel bit de {classe} doit la permettre ?'] },
    FS_CLASSE_PRIORITAIRE: { type: 'classe-prioritaire', categorie: 'fichiers', titre: 'La classe propriétaire décide seule', indices: [
      'Regarde {chemin} et {classe} : c\'est elle qui décide, même si une autre classe serait plus généreuse.',
      'Les classes ne s\'additionnent pas : le propriétaire est jugé sur ses seuls bits, puis le groupe, puis les autres, et la première classe qui correspond décide.',
      'L\'acteur est-il le propriétaire de {chemin} ? Si oui, que disent les bits du propriétaire, indépendamment des autres ?'] },
    FS_PARENT_NON_INSCRIPTIBLE: { type: 'repertoire-non-inscriptible', categorie: 'fichiers', titre: 'Le répertoire parent refuse la modification', indices: [
      'Le refus vient du répertoire qui contient {chemin} ({composant}), pas du fichier.',
      'Créer, renommer ou supprimer un nom modifie le répertoire : il faut l\'écriture et la traversée sur le répertoire parent, dans {classe}.',
      'Que permet {classe} sur le répertoire parent, et les droits du fichier lui-même entrent-ils en jeu pour cette opération ?'] },
    FS_STICKY: { type: 'sticky', categorie: 'fichiers', titre: 'Répertoire sticky : seul le propriétaire supprime', indices: [
      'Le répertoire parent de {chemin} ({composant}) porte un bit spécial qui protège les noms des autres.',
      'Dans un répertoire sticky, seuls le propriétaire du fichier, celui du répertoire ou un processus muni de la capability adaptée suppriment ou renomment un nom.',
      'Qui possède le fichier, qui possède le répertoire, et l\'acteur est-il l\'un des deux ?'] },
    FS_UMASK: { type: 'umask', categorie: 'fichiers', titre: 'Le mode obtenu vient du umask', indices: [
      'Le mode obtenu à la création de {chemin} ne correspond pas : regarde le masque de création de {acteur}.',
      'Le mode d\'un nouveau fichier est le mode demandé masqué bit à bit par le umask du processus : un bit présent dans le umask disparaît.',
      'Quels bits le umask de {acteur} retire-t-il au mode demandé, et lesquels faut-il garder pour l\'objectif ?'] },
    FS_PROPRIETAIRE: { type: 'proprietaire', categorie: 'fichiers', titre: 'L\'opération est réservée au propriétaire', indices: [
      '{chemin} : l\'opération dépend de qui possède l\'inode.',
      'Changer le mode, l\'ACL ou les attributs d\'un inode, ou lui donner un autre groupe, est réservé à son propriétaire, ou à un processus muni de la capability adaptée.',
      'Qui possède {chemin}, et l\'acteur qui lance l\'opération est-il ce propriétaire ?'] },
    FS_GROUPE_MANQUANT: { type: 'groupe-manquant', categorie: 'fichiers', titre: 'L\'utilisateur n\'est pas dans le groupe du fichier', indices: [
      'Regarde le groupe propriétaire de {chemin} et les groupes de l\'acteur.',
      'La classe groupe ne s\'applique qu\'à un processus dont le GID effectif ou l\'un des groupes supplémentaires est le groupe du fichier.',
      'L\'utilisateur fait-il partie du groupe de {chemin} dans la base des comptes ? Que faut-il changer : le fichier ou les groupes ?'] },
    FS_GROUPE_SESSION_PERIMEE: { type: 'groupe-session-perimee', categorie: 'identites', titre: 'Groupes de session périmés', indices: [
      'Les groupes du processus de l\'acteur ne sont pas ceux de la base des comptes.',
      'Les groupes supplémentaires sont lus à l\'ouverture de session et hérités par les processus : un ajout dans la base des comptes ne change rien aux processus déjà lancés.',
      'Ce processus a-t-il été lancé avant la modification des groupes ? Quel geste lui donne une liste de groupes à jour ?'] },
    FS_SETUID_SCRIPT: { type: 'setuid-script', categorie: 'identites', titre: 'Bit setuid ignoré sur un script', indices: [
      '{chemin} porte le bit setuid, mais l\'identité ne change pas à l\'exécution.',
      'Linux ignore les bits setuid et setgid d\'un script : c\'est l\'interpréteur qui est exécuté, avec l\'identité de l\'appelant.',
      'Ce fichier est-il un binaire ou un script ? Quel autre moyen donne le privilège voulu sans compter sur ce bit ?'] },
    FS_SETUID_BINAIRE: { type: 'setuid-binaire', categorie: 'identites', titre: 'Identité effective inattendue à l\'exécution', indices: [
      'L\'identité effective obtenue en exécutant {chemin} n\'est pas celle attendue : regarde ses bits spéciaux et son propriétaire.',
      'Le bit setuid d\'un binaire donne au processus l\'UID effectif du propriétaire du fichier ; sans lui, l\'appelant garde le sien.',
      'Ce binaire doit-il donner une autre identité ? Si oui, à qui appartient-il et porte-t-il le bon bit ; sinon, que donne-t-il de trop ?'] },
    FS_SETGID_REPERTOIRE: { type: 'setgid-repertoire', categorie: 'fichiers', titre: 'Le groupe du fichier créé n\'est pas celui du répertoire', indices: [
      'Le groupe du fichier créé dans {chemin} n\'est pas celui attendu.',
      'Sans bit setgid sur le répertoire, un nouveau fichier prend le groupe du créateur ; avec lui, il prend le groupe du répertoire.',
      'Ce répertoire porte-t-il ce bit, et quel groupe veux-tu pour les fichiers qui y sont créés ?'] },
    FS_ACL_MASQUE: { type: 'acl-masque', categorie: 'fichiers', titre: 'Le masque de l\'ACL réduit l\'entrée', indices: [
      '{chemin} a une ACL : regarde l\'entrée qui concerne l\'acteur, et le masque.',
      'Une entrée nommée ou de groupe d\'une ACL est limitée par le masque : seuls les droits présents dans les deux comptent.',
      'Que vaut le masque de {chemin} après la dernière opération sur son mode, et que laisse-t-il à l\'entrée de l\'acteur ?'] },
    FS_IMMUABLE: { type: 'immuable', categorie: 'fichiers', titre: 'Attribut immuable', indices: [
      '{chemin} porte un attribut de fichier qui refuse la modification, quel que soit le mode.',
      'Un fichier immuable ne peut être ni modifié, ni supprimé, ni renommé, ni lié, même par root ; les attributs se lisent avec lsattr, pas avec ls.',
      'Quel attribut porte {chemin}, et quelle capability faut-il pour le retirer ?'] },
    FS_MONTAGE_RO: { type: 'montage-ro', categorie: 'fichiers', titre: 'Montage en lecture seule', indices: [
      'L\'opération vise un fichier situé sous le montage {point}.',
      'Un montage en lecture seule refuse toute écriture, avant même de regarder les droits du fichier, y compris pour root.',
      'Quelles options a le montage {point}, et faut-il changer le montage ou écrire ailleurs ?'] },
    FS_MONTAGE_NOEXEC: { type: 'montage-noexec', categorie: 'fichiers', titre: 'Exécution refusée par le montage', indices: [
      'Le fichier est sous le montage {point} : regarde {option}.',
      'Sous un montage noexec, l\'exécution directe est refusée quels que soient les bits x ; un interpréteur lancé d\'ailleurs peut encore lire le fichier.',
      'Faut-il changer le montage, déplacer le fichier, ou lancer autrement ce qu\'il contient ?'] },
    FS_MONTAGE_NOSUID: { type: 'montage-nosuid', categorie: 'identites', titre: 'Bit setuid ignoré par le montage', indices: [
      'Le binaire est sous le montage {point} : regarde {option}.',
      'Sous un montage nosuid, les bits setuid et setgid et les capabilities de fichier sont ignorés à l\'exécution.',
      'Où ce binaire devrait-il se trouver pour que son bit setuid compte, ou faut-il un autre mécanisme ?'] },
    FS_MONTAGE_MASQUE: { type: 'montage-masque', categorie: 'fichiers', titre: 'Données cachées sous un point de montage', indices: [
      'Le chemin passe par le point de montage {point}.',
      'Un montage recouvre le contenu du répertoire où il est posé : ces fichiers existent toujours dans le système du dessous, invisibles mais comptés par df.',
      'Que contient le répertoire {point} quand rien n\'y est monté, et comment le voir sans démonter ?'] },
    FS_LIEN_CASSE: { type: 'lien-symbolique-casse', categorie: 'fichiers', titre: 'Lien symbolique pendant', indices: [
      'La résolution de {chemin} casse sur {composant}, qui est un lien symbolique.',
      'Un lien symbolique contient un chemin texte ; si ce chemin n\'existe pas au moment de la résolution, le lien est pendant.',
      'Que contient ce lien, et ce chemin existe-t-il ?'] },
    FS_LIEN_RELATIF: { type: 'lien-relatif', categorie: 'fichiers', titre: 'Lien relatif interprété depuis son répertoire', indices: [
      'La résolution de {chemin} casse sur {composant}, un lien symbolique relatif.',
      'Un lien relatif est interprété depuis le répertoire qui contient le lien, pas depuis le répertoire courant de qui l\'a créé ou de qui le suit.',
      'En partant du répertoire du lien, où mène son contenu ? Où devrait-il mener ?'] },
    FS_BOUCLE_LIENS: { type: 'boucle-liens', categorie: 'fichiers', titre: 'Trop de liens symboliques', indices: [
      'La résolution de {chemin} suit des liens symboliques sans fin à partir de {composant}.',
      'Le noyau abandonne au-delà de quarante liens suivis : une chaîne de liens qui revient sur elle-même ne se résout jamais.',
      'Dessine la chaîne : quel lien ramène à un lien déjà visité, et vers quoi devrait-il pointer ?'] },
    FS_LIEN_DUR_INTER_FS: { type: 'lien-dur-inter-fs', categorie: 'fichiers', titre: 'Lien dur entre deux systèmes de fichiers', indices: [
      'Le nouveau nom {chemin} et la cible ne sont pas sur le même système de fichiers.',
      'Un lien dur est un second nom pour le même inode, et un numéro d\'inode n\'a de sens que dans son propre système de fichiers.',
      'Quel type de lien peut traverser les systèmes de fichiers ?'] },
    FS_LIEN_DUR_REPERTOIRE: { type: 'lien-dur-repertoire', categorie: 'fichiers', titre: 'Lien dur vers un répertoire', indices: [
      'La cible du lien dur {chemin} est un répertoire.',
      'Linux refuse les liens durs vers un répertoire : ils permettraient des cycles dans l\'arbre.',
      'Quel type de lien permet de donner un autre chemin vers un répertoire ?'] },
    FS_SUPPRIME_OUVERT: { type: 'fichier-supprime-ouvert', categorie: 'fichiers', titre: 'Fichier supprimé encore ouvert', indices: [
      'Regarde {fd} de {pid}.',
      'Un fichier supprimé dont un processus garde un descripteur ouvert occupe toujours ses blocs : df les compte, du ne les voit plus.',
      'Comment rendre cet espace sans supprimer à nouveau, et faut-il vraiment arrêter ce processus ?'] },
    FS_INODES_EPUISES: { type: 'inodes-epuises', categorie: 'fichiers', titre: 'Plus d\'inode libre', indices: [
      'Le système de fichiers monté sur {point} refuse la création.',
      'Chaque fichier consomme un inode ; quand il n\'en reste plus, la création échoue même s\'il reste des blocs.',
      'Que montre df -i pour {point}, et quels fichiers peut-on retirer sans toucher à ceux qu\'il faut garder ?'] },
    CAP_MANQUANTE: { type: 'capability-manquante', categorie: 'identites', titre: 'Capability absente de l\'ensemble effectif', indices: [
      'L\'opération demande un privilège que {acteur} n\'a pas dans son ensemble effectif.',
      'Les privilèges de root sont découpés en capabilities ; chaque opération privilégiée en demande une précise.',
      'Quelle capability cette opération demande-t-elle, et par quel moyen le processus peut-il l\'avoir sans devenir root ?'] },
    CAP_EXEC_PERDUE: { type: 'capability-exec-perdue', categorie: 'identites', titre: 'Capability perdue à l\'execve', indices: [
      '{pid} avait le privilège avant execve et ne l\'a plus après.',
      'À l\'execve, les capabilities d\'un processus non root disparaissent, sauf celles de l\'ensemble ambiant ou données par le fichier exécuté.',
      'Par quel ensemble, celui du processus ou celui du fichier, faire survivre cette capability à l\'execve ?'] },
    CAP_NO_NEW_PRIVS: { type: 'no-new-privs', categorie: 'identites', titre: 'no_new_privs : pas de privilège à l\'execve', indices: [
      '{pid} porte l\'attribut no_new_privs.',
      'Avec no_new_privs, execve ne donne plus de privilège : bits setuid et capabilities de fichier sont ignorés, et l\'attribut est hérité par les enfants.',
      'D\'où vient cet attribut, et l\'opération voulue a-t-elle vraiment besoin d\'un changement d\'identité ?'] },
    /* -- Fichiers : cas ajoutés par le moteur -- */
    FS_CHEMIN_ABSENT: { type: 'chemin-absent', categorie: 'fichiers', titre: 'Nom absent', indices: [
      'La résolution de {chemin} casse sur {composant} : ce nom n\'existe pas dans son répertoire.',
      'Chaque composant est cherché dans le répertoire précédent ; un nom absent arrête la résolution.',
      'Ce nom est-il mal écrit, ou l\'élément a-t-il été déplacé ou supprimé ?'] },
    FS_PAS_UN_REPERTOIRE: { type: 'chemin-absent', categorie: 'fichiers', titre: 'Un composant du chemin n\'est pas un répertoire', indices: [
      '{composant} de {chemin} n\'est pas un répertoire.',
      'Seul un répertoire contient des noms : un fichier ordinaire au milieu d\'un chemin arrête la résolution.',
      'Quel est le vrai type de ce composant ?'] },
    FS_EST_UN_REPERTOIRE: { type: 'chemin-absent', categorie: 'fichiers', titre: 'La cible est un répertoire', indices: [
      'La cible {chemin} est un répertoire.',
      'Lire, écrire ou supprimer un répertoire demande d\'autres opérations que pour un fichier.',
      'Quelle opération convient à un répertoire, ou quel fichier dedans visais-tu ?'] },
    FS_EXISTE: { type: 'chemin-absent', categorie: 'fichiers', titre: 'Le nom existe déjà', indices: [
      'Le nom {chemin} existe déjà.',
      'Créer un fichier, un répertoire ou un lien échoue quand le nom est déjà pris dans le répertoire.',
      'Faut-il un autre nom, ou retirer d\'abord l\'ancien ?'] },
    FS_LIEN_DUR_PROTEGE: { type: 'proprietaire', categorie: 'fichiers', titre: 'Lien dur refusé par protected_hardlinks', indices: [
      'L\'acteur ne possède pas {chemin}.',
      'Avec fs.protected_hardlinks, on ne crée un lien dur que vers un fichier qu\'on possède, ou sur lequel on a lecture et écriture.',
      'Qui possède la cible, et un lien symbolique suffirait-il ?'] },
    FS_ACCES_TROP_LARGE: { type: 'bit-mode', categorie: 'fichiers', titre: 'Accès accordé alors qu\'il devait être refusé', indices: [
      '{chemin} laisse passer l\'acteur, par {classe}.',
      'Moindre privilège : la classe qui s\'applique à cet acteur ne doit pas porter le droit de cette opération.',
      'Quel bit de {classe} accorde cette opération, et en a-t-on besoin pour les autres objectifs ?'] },
    FS_ACCES_ACCORDE: { type: 'bit-mode', categorie: 'fichiers', titre: 'Prédiction d\'accès fausse', indices: [
      'Pour le champ {id}, refais la résolution de {chemin} composant par composant.',
      'À chaque répertoire, une seule classe s\'applique et elle doit porter x ; sur la cible, la même règle vaut pour l\'opération ; root passe par ses capabilities.',
      'Sur quel élément pensais-tu que l\'accès cassait, et quelle classe s\'y applique vraiment ?'] },
    FS_MODE_TROP_LARGE: { type: 'bit-mode', categorie: 'fichiers', titre: 'Droits plus larges que nécessaire', indices: [
      '{chemin} porte des droits au-delà de ce qui est nécessaire, dans {classe}.',
      'Moindre privilège : chaque bit posé doit servir à l\'un des accès demandés.',
      'Quel accès justifie chaque bit de {classe} ? Lesquels ne servent à rien ?'] },
    FS_INCHANGE: { type: 'bit-mode', categorie: 'fichiers', titre: 'Élément modifié qui devait rester tel quel', indices: [
      '{chemin} a été modifié alors que l\'objectif demande de le laisser tel quel.',
      'On corrige l\'endroit où l\'accès casse, sans élargir ce qui fonctionne déjà.',
      'Quel est le seul élément à changer pour que l\'accès voulu passe ?'] },
    FS_RESOLUTION_AUTRE: { type: 'lien-relatif', categorie: 'fichiers', titre: 'Le chemin mène ailleurs', indices: [
      '{chemin} se résout, mais pas vers l\'élément attendu.',
      'Un lien relatif part du répertoire qui le contient ; un lien absolu part de la racine.',
      'Suis le chemin composant par composant : à quel lien la résolution prend-elle une autre direction ?'] },
    FS_ESPACE_INSUFFISANT: { type: 'espace', categorie: 'fichiers', titre: 'Espace libre insuffisant', indices: [
      '{point} n\'a pas assez d\'espace libre.',
      'df compte tout ce qui occupe des blocs : fichiers nommés, fichiers supprimés encore ouverts, données cachées sous un montage.',
      'Qu\'est-ce qui occupe {point} et peut être libéré sans casser ce qu\'il faut garder ?'] },
    FS_MODE_ILLISIBLE: { type: 'saisie', categorie: 'saisie', titre: 'Mode illisible', indices: [
      'Le mode donné pour {id} ne se lit pas.',
      'Un mode s\'écrit en octal (trois ou quatre chiffres de zéro à sept) ou en symbolique (u, g, o, a puis +, - ou = puis r, w, x, s, t).',
      'Relis la valeur saisie : quel caractère n\'appartient à aucune de ces deux formes ?'] },
    FS_COMPTE_INCONNU: { type: 'saisie', categorie: 'saisie', titre: 'Utilisateur ou groupe inconnu', indices: [
      'Le compte donné pour {id} n\'existe pas sur cette machine.',
      'Seuls les comptes et groupes de la machine décrite par l\'exercice existent.',
      'Quels comptes et groupes l\'exercice déclare-t-il ?'] },
    FS_OPERATION_INCONNUE: { type: 'saisie', categorie: 'saisie', titre: 'Opération inconnue', indices: [
      'L\'opération demandée n\'existe pas dans le simulateur.',
      'Les opérations reconnues sont listées dans la référence du moteur.',
      'Laquelle correspond à ce que tu voulais faire ?'] },
    /* -- 2.2 Processus et signaux -- */
    PROC_ZOMBIE: { type: 'zombie-non-recolte', categorie: 'processus', titre: 'Enfant terminé non récolté', indices: [
      '{pid} a des enfants terminés qui restent zombies ; regarde {action}.',
      'Un enfant terminé reste dans la table des processus, en état Z, tant que son parent n\'a pas récupéré son statut par wait.',
      'À quel moment le parent devrait-il attendre cet enfant, ou comment pourrait-il ne pas avoir à le faire ?'] },
    PROC_ORPHELIN: { type: 'orphelin', categorie: 'processus', titre: 'Nouveau parent d\'un orphelin', indices: [
      'Regarde le parent de {pid} après la fin de son parent.',
      'Un orphelin est adopté par le subreaper vivant le plus proche parmi ses ancêtres, sinon par le PID 1 de son namespace.',
      'Un ancêtre de ce processus est-il subreaper, et dans quel namespace PID vit-il ?'] },
    SIG_IGNORE: { type: 'signal-ignore', categorie: 'signaux', titre: 'Signal ignoré', indices: [
      '{pid} a reçu {signal}, et rien ne s\'est passé.',
      'Un signal dont la disposition est « ignoré » est jeté à l\'arrivée.',
      'Qui a posé cette disposition, et quel signal peut agir sur ce processus malgré tout ?'] },
    SIG_HERITE_IGNORE: { type: 'signal-herite-ignore', categorie: 'signaux', titre: 'Disposition « ignoré » héritée', indices: [
      '{pid} ignore {signal} sans l\'avoir demandé lui-même.',
      'Une disposition « ignoré » survit à fork et à execve ; un shell sans contrôle des tâches lance ses commandes d\'arrière-plan avec SIGINT et SIGQUIT ignorés.',
      'Comment ce processus a-t-il été lancé, et quel signal ou quelle façon de lancer permettrait de l\'arrêter proprement ?'] },
    SIG_NON_INTERCEPTABLE: { type: 'signal-non-interceptable', categorie: 'signaux', titre: 'SIGKILL ou SIGSTOP', indices: [
      '{signal} vers {pid} : regarde quel signal est en jeu.',
      'SIGKILL et SIGSTOP ne peuvent être ni interceptés, ni bloqués, ni ignorés : le noyau les applique sans demander au processus.',
      'Ce que tu attendais demande-t-il un signal que le processus peut traiter lui-même, ou vise-t-il le bon processus ?'] },
    SIG_GESTIONNAIRE_REMIS: { type: 'gestionnaire-remis-a-zero', categorie: 'signaux', titre: 'Gestionnaire remis au défaut par execve', indices: [
      '{pid} n\'a plus son gestionnaire de {signal} : regarde {action}.',
      'execve remplace le programme : un gestionnaire n\'existe plus et revient au défaut, alors qu\'une disposition « ignoré » est conservée.',
      'Qui doit installer ce gestionnaire, et à quel moment par rapport à l\'execve ?'] },
    SIG_GROUPE: { type: 'groupe-processus', categorie: 'signaux', titre: 'Processus ou groupe de processus', indices: [
      'Regarde qui a reçu {signal} : un processus seul ou tout un groupe.',
      'kill avec un PID vise un seul processus ; avec un PID négatif, tout un groupe ; une touche du terminal vise le groupe de premier plan.',
      'Quels processus devaient recevoir le signal, et dans quel groupe sont-ils ?'] },
    SIG_SIGHUP_SESSION: { type: 'sighup-session', categorie: 'signaux', titre: 'SIGHUP à la fin de la session', indices: [
      '{pid} a reçu SIGHUP à la fermeture de sa session.',
      'Quand le terminal se ferme, le chef de session reçoit SIGHUP ; un shell interactif le renvoie à ses tâches, et le groupe de premier plan le reçoit aussi.',
      'Comment détacher ce processus de la session, ou lui faire ignorer ce signal, avant de partir ?'] },
    SIG_MASQUE: { type: 'signal-masque', categorie: 'signaux', titre: 'Signal bloqué par le masque', indices: [
      '{signal} vers {pid} reste en attente.',
      'Un signal bloqué par le masque du processus n\'est pas perdu : il est délivré au moment où il est débloqué.',
      'Quand ce processus débloque-t-il ce signal, et le fait-il jamais ?'] },
    PROC_ETAT_D: { type: 'etat-d', categorie: 'processus', titre: 'Sommeil ininterruptible (D)', indices: [
      'Regarde l\'état de {pid}.',
      'L\'état D est un sommeil ininterruptible dans le noyau : les signaux attendent la fin de l\'attente, SIGKILL compris.',
      'Sur quoi ce processus attend-il, et que se passe-t-il quand l\'attente se termine ?'] },
    SIG_PID1_NAMESPACE: { type: 'pid1-namespace', categorie: 'signaux', titre: 'PID 1 d\'un namespace protégé des signaux', indices: [
      '{pid} est le premier processus de son namespace PID.',
      'Le PID 1 d\'un namespace ne reçoit que les signaux pour lesquels il a un gestionnaire ; seuls SIGKILL et SIGSTOP venus d\'un namespace ancêtre s\'imposent.',
      'Le programme lancé en premier installe-t-il ce gestionnaire, et qui pourrait relayer les signaux pour lui ?'] },
    PROC_FORK_LIMITE: { type: 'fork-limite', categorie: 'processus', titre: 'fork refusé par une limite', indices: [
      'fork échoue pour {pid} : regarde ses limites.',
      'Une limite par utilisateur ou par groupe de contrôle borne le nombre de processus : au-delà, fork renvoie une erreur temporaire.',
      'Quelle limite est atteinte, et est-ce la limite ou le nombre de processus qu\'il faut changer ?'] },
    PROC_STATUT_SORTIE: { type: 'statut-sortie', categorie: 'processus', titre: 'Code de sortie ou signal', indices: [
      'Regarde comment {pid} s\'est terminé.',
      'Le shell rend le code de sortie d\'un processus sorti de lui-même, et cent vingt-huit plus le numéro du signal pour un processus tué.',
      'Ce processus est-il sorti de lui-même ou a-t-il été tué, et par quel signal ?'] },
    PROC_ETAT: { type: 'etat', categorie: 'processus', titre: 'État inattendu', indices: [
      'L\'état de {pid} n\'est pas celui attendu à cet instant.',
      'R calcule ou attend le processeur, S dort, D attend le noyau sans interruption, T est arrêté, Z est terminé mais pas encore récolté.',
      'Quelle action du programme fait passer ce processus dans cet état, et à quel instant ?'] },
    PROC_SURVIE: { type: 'etat', categorie: 'processus', titre: 'Processus terminé à tort', indices: [
      '{pid} s\'est terminé alors qu\'il devait survivre.',
      'Un processus se termine de lui-même, ou parce qu\'un signal dont la disposition par défaut est de terminer l\'a atteint.',
      'Quel événement de la frise met fin à ce processus ?'] },
    PROC_ABSENT: { type: 'etat', categorie: 'processus', titre: 'Processus inexistant', indices: [
      '{pid} n\'existe pas, ou plus.',
      'Un PID ne désigne un processus que tant qu\'il n\'a pas été récolté.',
      'À quel instant ce processus a-t-il disparu ?'] },
    PROC_ERREUR: { type: 'etat', categorie: 'processus', titre: 'Une action du programme échoue', indices: [
      'Regarde {action} de {pid}.',
      'Chaque appel système vérifie ses arguments et l\'état du processus avant d\'agir.',
      'Que demande cette action, et le processus est-il en mesure de la faire à ce moment-là ?'] },
    PROC_PARENT: { type: 'orphelin', categorie: 'processus', titre: 'Parent inattendu', indices: [
      'Regarde le parent de {pid} à cet instant.',
      'Le parent est celui qui a appelé fork, jusqu\'à sa fin ; ensuite, l\'orphelin est adopté.',
      'Le parent d\'origine est-il encore vivant à cet instant ?'] },
    /* -- 2.3 Descripteurs, redirections et tubes -- */
    FD_HERITE: { type: 'fd-herite', categorie: 'descripteurs', titre: 'Descripteur hérité qui garde la ressource', indices: [
      '{fd} de {pid} garde la ressource ouverte.',
      'Un enfant hérite des descripteurs de son parent par fork, et les garde à travers execve s\'ils n\'ont pas close-on-exec.',
      'Ce processus a-t-il besoin de ce descripteur ? Où faudrait-il le fermer ?'] },
    FD_CLOEXEC: { type: 'cloexec', categorie: 'descripteurs', titre: 'Descripteur sans close-on-exec', indices: [
      '{fd} de {pid} a traversé un execve.',
      'Un descripteur ouvert avec O_CLOEXEC, ou marqué FD_CLOEXEC, est fermé automatiquement par execve.',
      'À quel moment ce descripteur est-il ouvert, et quel drapeau lui éviterait de passer au programme lancé ?'] },
    FD_EOF_ECRIVAIN: { type: 'eof-ecrivain-ouvert', categorie: 'descripteurs', titre: 'Pas de fin de fichier : un écrivain garde le tube', indices: [
      'Le lecteur n\'obtient pas la fin de fichier : regarde {fd} de {pid}.',
      'Un lecteur de tube n\'obtient la fin de fichier que lorsque toutes les extrémités d\'écriture sont fermées, chez tous les processus.',
      'Pourquoi ce processus a-t-il une extrémité d\'écriture, et en a-t-il besoin ?'] },
    FD_SIGPIPE: { type: 'sigpipe', categorie: 'descripteurs', titre: 'SIGPIPE : écriture sans lecteur', indices: [
      '{pid} écrit dans un tube : regarde {fd}.',
      'Écrire dans un tube dont plus personne ne lit envoie SIGPIPE, qui termine le processus ; le shell affiche alors le statut d\'un processus tué.',
      'Le lecteur s\'arrête-t-il avant la fin, et ce statut est-il une vraie erreur ou une fin normale du pipeline ?'] },
    REDIR_ORDRE: { type: 'ordre-redirections', categorie: 'shell', titre: 'Ordre des redirections', indices: [
      'Regarde {rang} de {etage}.',
      'Les redirections s\'appliquent de gauche à droite ; une copie de descripteur prend la cible qu\'a l\'autre descripteur à ce moment-là.',
      'Au moment où cette copie est faite, vers quoi pointe le descripteur copié ?'] },
    REDIR_PAR_SHELL: { type: 'redirection-par-shell', categorie: 'shell', titre: 'Redirection faite par le shell appelant', indices: [
      '{rang} de {etage} échoue avant que la commande ne démarre.',
      'La redirection est faite par ton shell, avec tes droits, avant de lancer la commande : sudo n\'élève que la commande.',
      'Quel programme doit ouvrir le fichier pour que l\'ouverture se fasse avec les droits de root ?'] },
    FD_OFFSET_PARTAGE: { type: 'offset-partage', categorie: 'descripteurs', titre: 'Positions d\'écriture qui se recouvrent', indices: [
      'Des écritures se recouvrent dans le fichier : regarde {fd} de {pid}.',
      'Deux ouvertures séparées ont chacune leur position ; seules les copies d\'une même description, par fork ou dup, partagent la position.',
      'Comment chaque écriture peut-elle aller à la fin du fichier, quelle que soit la position de chacun ?'] },
    FD_NOFILE: { type: 'nofile-limite', categorie: 'descripteurs', titre: 'Trop de descripteurs ouverts', indices: [
      '{pid} ne peut plus ouvrir de descripteur.',
      'La limite RLIMIT_NOFILE borne le numéro de descripteur ; au-delà, open, pipe ou socket échouent.',
      'Les descripteurs ouverts sont-ils tous encore utiles, ou certains ne sont-ils jamais fermés ?'] },
    PROC_DESCRIPTEUR: { type: 'fd-herite', categorie: 'descripteurs', titre: 'Descripteur inattendu', indices: [
      '{fd} de {pid} ne pointe pas vers ce qui est attendu.',
      'Un descripteur change par open, close, dup2, par les redirections du shell, et à l\'execve s\'il porte close-on-exec.',
      'Quelle opération de la frise ou de la ligne a fixé ce descripteur en dernier ?'] },
    REDIR_SYNTAXE: { type: 'saisie', categorie: 'shell', titre: 'Ligne illisible', indices: [
      'La ligne ne s\'analyse pas.',
      'Le simulateur accepte une suite de commandes reliées par des tubes, avec leurs redirections.',
      'Relis la ligne : quel jeton est mal placé ou mal fermé ?'] },
    SHELL_CONTENU: { type: 'ordre-redirections', categorie: 'shell', titre: 'Contenu du fichier inattendu', indices: [
      'Regarde ce qui arrive dans le fichier visé par {etage}.',
      'Chaque descripteur de chaque étage pointe vers une cible fixée par les tubes puis par les redirections, de gauche à droite.',
      'Vers quoi pointent la sortie standard et la sortie d\'erreur de chaque étage, une fois toutes les redirections faites ?'] },
    SHELL_TERMINAL: { type: 'ordre-redirections', categorie: 'shell', titre: 'Sortie du terminal inattendue', indices: [
      'Regarde ce qui arrive au terminal depuis {etage}.',
      'Tout descripteur qui n\'est ni redirigé ni relié à un tube reste dirigé vers le terminal.',
      'Quel descripteur de quel étage écrit encore au terminal ?'] },
    SHELL_SANS_FIN: { type: 'sigpipe', categorie: 'shell', titre: 'Pipeline sans fin', indices: [
      '{etage} produit sans fin, et son lecteur lit tout.',
      'Un producteur sans fin ne s\'arrête que lorsque son lecteur ferme le tube.',
      'Quel étage devrait cesser de lire, et quand ?'] },
    /* -- Calculs, ordres, pannes, exercices -- */
    CALC_OCTAL: { type: 'calcul-octal', categorie: 'calcul', titre: 'Conversion octale fausse', indices: [
      'Le champ {id} a au moins un bit faux, surligné sur la grille.',
      'Chaque chiffre octal code une classe : quatre pour r, deux pour w, un pour x ; le chiffre de tête code setuid, setgid et sticky.',
      'Pour chaque position surlignée, la lettre affichée correspond-elle à un bit posé ? Une majuscule veut dire bit spécial sans x.'] },
    CALC_SYMBOLIQUE: { type: 'calcul-octal', categorie: 'calcul', titre: 'Chaîne de mode fausse', indices: [
      'Le champ {id} a au moins une position fausse, surlignée.',
      'La chaîne se lit par blocs de trois après le type : propriétaire, groupe, autres ; s, S, t et T occupent la place du x.',
      'Pour chaque position surlignée, quel chiffre octal la décide, et quel poids a ce bit dans le chiffre ?'] },
    CALC_UMASK: { type: 'umask', categorie: 'calcul', titre: 'Masquage par le umask', indices: [
      'Le champ {id} ne correspond pas au masquage.',
      'Le umask retire des bits, il ne se soustrait pas : un bit absent du mode demandé reste absent, même si le umask le contient.',
      'Prends chaque chiffre : quels bits du mode demandé sont aussi dans le umask ?'] },
    CALC_STATUT: { type: 'statut-sortie', categorie: 'calcul', titre: 'Statut de sortie faux', indices: [
      'Le champ {id} n\'a pas le bon statut.',
      'Le shell rend le code de sortie d\'un processus sorti de lui-même, et cent vingt-huit plus le numéro du signal pour un processus tué ; avec pipefail, le dernier statut non nul du pipeline.',
      'Ce processus est-il sorti de lui-même ou a-t-il été tué, et quel est le numéro de ce signal sur x86-64 ?'] },
    CALC_FAUX: { type: 'champ', categorie: 'calcul', titre: 'Réponse fausse', indices: [
      'Le champ {id} est faux.',
      'Refais le raisonnement à partir de la situation décrite, pas d\'un souvenir.',
      'Quelle règle du système décide de ce résultat ?'] },
    CALC_VIDE: { type: 'champ', categorie: 'calcul', titre: 'Champ vide', indices: [
      'Le champ {id} est vide.',
      'Chaque champ attend une réponse.',
      'Que demande la consigne pour ce champ ?'] },
    CALC_SYNTAXE: { type: 'saisie', categorie: 'calcul', titre: 'Réponse illisible', indices: [
      'Le champ {id} n\'a pas la forme attendue.',
      'Relis le format demandé par la consigne : octal, chaîne de dix caractères, nombre, nom d\'errno, oui ou non.',
      'Quel caractère de ta réponse sort de ce format ?'] },
    ORDRE_FAUX: { type: 'position', categorie: 'calcul', titre: 'Éléments mal placés', indices: [
      'Les éléments surlignés ne sont pas à leur place.',
      'Chaque étape a besoin de ce que produit la précédente.',
      'Pour chaque élément surligné, de quoi a-t-il besoin pour commencer ?'] },
    PANNE_DIAGNOSTIC: { type: 'cause-racine', categorie: 'diagnostic', titre: 'Diagnostic pas encore juste', indices: [
      'Le diagnostic ne désigne pas encore la cause : regarde avec {outil}.',
      'Un symptôme se lit dans une sortie ; la cause est l\'objet qui explique tous les symptômes.',
      'Quelle ligne de la sortie de {outil} montre l\'objet en cause ?'] },
    OBJ_MODIF_INTERDITE: { type: 'saisie', categorie: 'exercice', titre: 'Modification hors de l\'exercice', indices: [
      'La modification de {id} n\'est pas permise dans cet exercice.',
      'L\'exercice dit ce que l\'on peut changer ; le reste de la machine est fixé.',
      'Parmi les éléments modifiables, lequel agit sur l\'objectif ?'] },
    EX_FORME: { type: 'saisie', categorie: 'exercice', titre: 'Réponse mal formée', indices: [
      'La réponse ne suit pas la forme attendue pour {id}.',
      'Chaque type d\'exercice attend une forme de réponse précise.',
      'Que demande la consigne ?'] }
  };

  /* =======================================================================
   * F.2 CALCULS (questions de l'exercice « calcul » et des champs de prédiction)
   * ======================================================================= */
  var Calc = LS.calc = {};
  var OUI = ['oui', 'o', 'yes', 'y', 'ok', 'true', 'vrai'], NON = ['non', 'n', 'no', 'false', 'faux'];
  function errnoDe(r) { return r.ok ? 'ok' : r.errno; }
  function ctxAcces(entree, ctx) {
    var systeme = entree.systeme || (ctx.ex && ctx.ex.systeme) || {};
    var sys = FS.construire(systeme);
    var acteurs = arr(entree.acteurs || (ctx.ex && ctx.ex.acteurs));
    var a = acteurs.find(function (x) { return x.id === entree.acteur; }) || { id: entree.acteur, utilisateur: entree.acteur };
    return { sys: sys, cred: FS.cred(sys, a) };
  }
  function opDeEntree(entree) {
    var args = Object.assign({}, entree.args || {});
    if (entree.chemin !== undefined && args.chemin === undefined) args.chemin = entree.chemin;
    ['vers', 'mode', 'cible', 'texte', 'ajout', 'type', 'proprio', 'groupe'].forEach(function (k) { if (entree[k] !== undefined && args[k] === undefined) args[k] = entree[k]; });
    return args;
  }
  var QUESTIONS = REG.questions;
  QUESTIONS['mode-octal'] = function (e) {
    var m = Mode.depuisSymbolique(e.symbolique);
    return { valeur: m, saisie: 'octal', majuscule: /[ST]/.test(String(e.symbolique || '')) };
  };
  QUESTIONS['mode-symbolique'] = function (e) { return { valeur: Mode.symbolique(Mode.lire(e.octal), e.type || 'f'), saisie: 'texte' }; };
  QUESTIONS['umask-resultat'] = function (e) {
    var d = Mode.lire(e.demande), u = Mode.lire(e.umask);
    return { valeur: Mode.appliquerUmask(d, u), saisie: 'octal', demande: d, umask: u };
  };
  QUESTIONS.acces = function (e, ctx) {
    var c = ctxAcces(e, ctx);
    var r = FS.operer(c.sys, c.cred, e.op || 'lire', opDeEntree(e));
    return { valeur: errnoDe(r), resultat: r, saisie: e.saisie || 'ouinon' };
  };
  QUESTIONS.errno = function (e, ctx) { var q = QUESTIONS.acces(e, ctx); q.saisie = 'errno'; return q; };
  QUESTIONS['statut-sortie'] = function (e) {
    if (e.pipeline !== undefined) {
      var r = Shell.executer(e.pipeline, { systeme: e.systeme || {}, acteur: e.acteur ? { utilisateur: e.acteur } : undefined, pipefail: !!e.pipefail });
      return { valeur: r.statut, saisie: 'nombre', shell: r };
    }
    return { valeur: Proc.statutShell(e.fin || {}), saisie: 'nombre' };
  };
  QUESTIONS['signal-numero'] = function (e) { return { valeur: Sig.numero(e.signal), saisie: 'nombre' }; };
  QUESTIONS['uid-exec'] = function (e, ctx) {
    var c = ctxAcces(e, ctx);
    var r = FS.operer(c.sys, c.cred, 'executer', { chemin: e.chemin });
    if (!r.ok) return { valeur: errnoDe(r), resultat: r, saisie: 'nombre' };
    var v = { reel: r.valeur.uid, effectif: r.valeur.euid, sauvegarde: r.valeur.suid }[e.quoi || 'effectif'];
    return { valeur: v, resultat: r, saisie: 'nombre', sys: c.sys };
  };
  /* Prédictions sur une frise de processus (champ.question + entree) : calculées sur le
   * scénario de l'exercice tel qu'il est donné (programme de départ). */
  function traceDe(ctx) {
    if (!ctx.traceDepart) ctx.traceDepart = Proc.simuler(scenarioDe(ctx.ex, null));
    return ctx.traceDepart;
  }
  QUESTIONS['proc-etat'] = function (e, ctx) { var s = Proc.a(traceDe(ctx), e.t)[e.pid]; return { valeur: s ? s.etat : 'disparu', saisie: 'choix' }; };
  QUESTIONS['proc-parent'] = function (e, ctx) { var s = Proc.a(traceDe(ctx), e.t)[e.pid]; return { valeur: s ? s.ppid : null, saisie: 'nombre' }; };
  QUESTIONS['proc-statut'] = function (e, ctx) {
    var tr = traceDe(ctx);
    if (e.shell !== undefined) { var s = Proc.a(tr, e.t)[e.shell]; return { valeur: s ? s.dernierStatut : null, saisie: 'nombre' }; }
    var f = tr.fins.find(function (x) { return x.pid === +e.pid; });
    return { valeur: f ? f.statut : null, saisie: 'nombre' };
  };
  QUESTIONS['proc-issue'] = function (e, ctx) {
    var tr = traceDe(ctx), sig = Sig.nom(e.signal);
    var l = tr.signaux.filter(function (x) { return x.pid === +e.pid && x.signal === sig && (e.t === undefined || x.t === +e.t); });
    return { valeur: l.length ? l[0].issue : 'non-recu', livraison: l[0], saisie: 'choix' };
  };
  QUESTIONS['proc-survit'] = function (e, ctx) { var s = Proc.a(traceDe(ctx), e.t)[e.pid]; return { valeur: !!(s && s.etat !== 'Z' && s.etat !== 'disparu'), saisie: 'ouinon', etat: s }; };
  QUESTIONS['proc-fd'] = function (e, ctx) { var s = Proc.a(traceDe(ctx), e.t)[e.pid]; var f = s && s.fds[e.fd]; return { valeur: f ? f.cible : 'fermé', saisie: 'texte' }; };
  QUESTIONS['proc-pid-ns'] = function (e, ctx) {
    var s = Proc.a(traceDe(ctx), e.t)[e.pid];
    if (!s) return { valeur: null, saisie: 'nombre' };
    var ids = Object.keys(s.nspid).map(Number).sort(function (a, b) { return a - b; });
    return { valeur: e.vu === 'dedans' ? s.nspid[ids[ids.length - 1]] : s.nspid[0], saisie: 'nombre' };
  };
  QUESTIONS['shell-statut'] = function (e, ctx) {
    var ex = ctx.ex || {};
    var r = Shell.executer(e.ligne || ex.ligne, { systeme: e.systeme || ex.systeme || {}, acteur: ex.acteur ? (typeof ex.acteur === 'string' ? { utilisateur: ex.acteur } : ex.acteur) : undefined, pipefail: e.pipefail !== undefined ? !!e.pipefail : !!ex.pipefail });
    return { valeur: r.statut, saisie: 'nombre', shell: r };
  };
  QUESTIONS['shell-pipestatus'] = function (e, ctx) {
    var q = QUESTIONS['shell-statut'](e, ctx);
    return { valeur: q.shell.pipestatus.map(function (x) { return x === null ? '-' : x; }).join(' '), saisie: 'texte', shell: q.shell };
  };
  QUESTIONS.lecture = function () { return { empreinte: true, saisie: 'texte' }; };
  QUESTIONS.libre = function () { return { empreinte: true, saisie: 'texte' }; };

  function normOuiNon(v) { var s = trim(v).toLowerCase(); if (v === true || OUI.indexOf(s) >= 0) return true; if (v === false || NON.indexOf(s) >= 0) return false; return null; }
  function normErrno(v) { var s = trim(v).toUpperCase(); if (['OK', 'OUI', '0', 'SUCCES', 'SUCCÈS'].indexOf(s) >= 0) return 'ok'; return s; }
  function champOu(champ, extra) { return Object.assign({ genre: 'champ', id: champ.id }, extra || {}); }
  /* Vérifie un champ : { ok, diagnostic?, bits?, positions?, sous_type? }. Jamais la valeur
   * attendue dans le diagnostic : seulement l'endroit (champ, bit, position) et la notion. */
  Calc.verifier = function (champ, reponse, ctx) {
    ctx = ctx || {};
    var q = QUESTIONS[champ.question];
    if (!q) return { ok: false, diagnostic: diag('EX_FORME', champOu(champ), 'Question inconnue : ' + champ.question) };
    if (reponse === undefined || reponse === null || trim(reponse) === '') return { ok: false, vide: true, diagnostic: diag('CALC_VIDE', champOu(champ), 'Le champ ' + champ.id + ' est vide.') };
    var att = q(champ.entree || {}, ctx);
    var cst = 'La réponse du champ ' + champ.id + ' ne correspond pas à ce que fait le système.';
    if (att.empreinte) {
      var emp = ctx.ex && ctx.ex.empreintes && ctx.ex.empreintes[champ.id];
      if (!emp || !ctx.core) return { ok: false, diagnostic: diag('CALC_FAUX', champOu(champ), 'Réponse non vérifiable sans empreinte.') };
      var ok = ctx.core.empreinte(ctx.moduleId, ctx.ex.id, champ.id, reponse) === emp;
      var e = champ.entree || {};
      return ok ? { ok: true } : { ok: false, diagnostic: diag(champ.code_erreur || 'CALC_FAUX', e.outil || e.ligne !== undefined ? { genre: 'sortie', outil: e.outil, ligne: e.ligne, colonne: e.colonne, id: champ.id } : champOu(champ), cst) };
    }
    if (att.saisie === 'octal') {
      var m = Mode.lire(reponse);
      if (isNaN(m)) return { ok: false, diagnostic: diag('CALC_SYNTAXE', champOu(champ), cst) };
      if (m === att.valeur) return { ok: true };
      var bits = Mode.bitsDifferents(m, att.valeur);
      if (champ.question === 'umask-resultat') {
        var dch = Mode.octal(att.demande, 4), uch = Mode.octal(att.umask, 4), sous = '';
        for (var k = 0; k < 4; k++) sous += String(Math.max(0, +dch[k] - +uch[k]));
        var soustrait = parseInt(sous, 8) === m || ((att.demande - att.umask) & 4095) === m;
        return { ok: false, bits: bits, sous_type: soustrait ? 'soustraction' : 'umask', diagnostic: diag('CALC_UMASK', champOu(champ, { bits: bits }), cst) };
      }
      return { ok: false, bits: bits, sous_type: att.majuscule ? 'majuscule' : 'calcul-octal', diagnostic: diag('CALC_OCTAL', champOu(champ, { bits: bits }), cst) };
    }
    if (champ.question === 'mode-symbolique') {
      var rr = trim(reponse), v = att.valeur;
      if (rr.length === 9) v = v.slice(1);
      if (rr.length !== v.length) return { ok: false, diagnostic: diag('CALC_SYNTAXE', champOu(champ), cst) };
      var pos = [];
      for (var i = 0; i < v.length; i++) if (rr[i] !== v[i]) pos.push(i + 1 + (v.length === 9 ? 1 : 0));
      return pos.length ? { ok: false, positions: pos, diagnostic: diag('CALC_SYMBOLIQUE', champOu(champ, { positions: pos }), cst) } : { ok: true };
    }
    if (champ.question === 'acces' || champ.question === 'errno') {
      var attendu = att.valeur, donne;
      if (att.saisie === 'ouinon' || champ.saisie === 'ouinon') {
        var b = normOuiNon(reponse);
        if (b === null) return { ok: false, diagnostic: diag('CALC_SYNTAXE', champOu(champ), cst) };
        if (b === (attendu === 'ok')) return { ok: true };
        donne = b ? 'ok' : 'refus';
      } else {
        donne = normErrno(reponse);
        if (donne !== 'ok' && !LS.errno[donne]) return { ok: false, diagnostic: diag('CALC_SYNTAXE', champOu(champ), cst) };
        if (donne === attendu) return { ok: true };
      }
      var r = att.resultat;
      var ouC = champOu(champ, { chemin: (champ.entree || {}).chemin, acteur: (champ.entree || {}).acteur });
      if (attendu === 'ok') return { ok: false, diagnostic: diag('FS_ACCES_ACCORDE', Object.assign(ouC, { classe: r.via === 'capability' ? 'capability' : r.classe }), cst) };
      return { ok: false, diagnostic: diag(r.cause.code, Object.assign(ouC, { classe: r.cause.ou.classe, point: r.cause.ou.point, option: r.cause.ou.option }), cst) };
    }
    if (att.saisie === 'ouinon') {
      var b2 = normOuiNon(reponse);
      if (b2 === null) return { ok: false, diagnostic: diag('CALC_SYNTAXE', champOu(champ), cst) };
      if (b2 === att.valeur) return { ok: true };
      return { ok: false, diagnostic: diag(champ.code_erreur || causeProcChamp(champ, att, ctx), champOu(champ, { pid: (champ.entree || {}).pid }), cst) };
    }
    /* Nombres, choix et textes : comparaison canonique. Un UID peut se donner par son nom. */
    var canon = function (x) { return x === null || x === undefined ? '' : trim(x).toLowerCase().replace(/\s+/g, ' '); };
    var donneC = canon(reponse), attC = canon(att.valeur);
    if (champ.question === 'uid-exec' && att.sys && !/^\d+$/.test(donneC)) { var u = att.sys.users[donneC]; if (u) donneC = String(u.uid); }
    if (champ.question === 'shell-pipestatus') donneC = donneC.replace(/[,()]/g, ' ').replace(/\s+/g, ' ').trim();
    if (att.saisie === 'nombre' && donneC !== '' && !/^-?\d+$/.test(donneC) && champ.question !== 'uid-exec') return { ok: false, diagnostic: diag('CALC_SYNTAXE', champOu(champ), cst) };
    if (donneC === attC) return { ok: true };
    var code = champ.code_erreur || (champ.question === 'statut-sortie' || champ.question === 'shell-statut' || champ.question === 'shell-pipestatus' || champ.question === 'proc-statut' ? 'CALC_STATUT' : champ.question === 'uid-exec' ? causeUidExec(att) : /^proc-/.test(champ.question) ? causeProcChamp(champ, att, ctx) : 'CALC_FAUX');
    return { ok: false, sous_type: code === 'CALC_STATUT' ? 'statut-sortie' : undefined, diagnostic: diag(code, champOu(champ, { pid: (champ.entree || {}).pid, signal: (champ.entree || {}).signal ? Sig.nom(champ.entree.signal) : undefined }), cst) };
  };
  function causeUidExec(att) {
    var ig = att.resultat && att.resultat.valeur ? att.resultat.valeur.ignore : [];
    if (ig.indexOf('script') >= 0) return 'FS_SETUID_SCRIPT';
    if (ig.indexOf('nosuid') >= 0) return 'FS_MONTAGE_NOSUID';
    if (ig.indexOf('nnp') >= 0) return 'CAP_NO_NEW_PRIVS';
    return 'FS_SETUID_BINAIRE';
  }
  /* Cause d'une prédiction fausse sur la frise : la notion que la vraie issue met en jeu. */
  function causeProcChamp(champ, att, ctx) {
    var e = champ.entree || {}, tr = traceDe(ctx);
    if (champ.question === 'proc-issue') {
      var l = att.livraison;
      if (!l) return 'SIG_GROUPE';
      return codeIssue(l, tr) || (Sig.nonInterceptable(l.signal) ? 'SIG_NON_INTERCEPTABLE' : 'SIG_IGNORE');
    }
    if (champ.question === 'proc-etat') { var s = att.valeur; return s === 'D' ? 'PROC_ETAT_D' : s === 'Z' ? 'PROC_ZOMBIE' : 'PROC_ETAT'; }
    if (champ.question === 'proc-parent' || champ.question === 'proc-pid-ns') return champ.question === 'proc-pid-ns' ? 'SIG_PID1_NAMESPACE' : 'PROC_ORPHELIN';
    if (champ.question === 'proc-fd') return tr.execs.some(function (x) { return x.pid === +e.pid; }) ? 'FD_CLOEXEC' : 'PROC_DESCRIPTEUR';
    if (champ.question === 'proc-survit') {
      var f = tr.fins.find(function (x) { return x.pid === +e.pid; });
      if (f && f.fin.signal === 'SIGHUP') return 'SIG_SIGHUP_SESSION';
      var sh = tr.signaux.find(function (x) { return x.pid === +e.pid && x.signal === 'SIGHUP'; });
      if (sh) return 'SIG_SIGHUP_SESSION';
      return 'PROC_SURVIE';
    }
    return 'CALC_FAUX';
  }
  function codeIssue(l, tr) {
    if (l.cause === 'pid1') return 'SIG_PID1_NAMESPACE';
    if (l.cause === 'ignore-herite') return 'SIG_HERITE_IGNORE';
    if (l.cause === 'ignore' || l.cause === 'nohup') return 'SIG_IGNORE';
    if (l.cause === 'etat-d') return 'PROC_ETAT_D';
    if (l.cause === 'masque') return 'SIG_MASQUE';
    if (l.cause === 'zombie') return 'PROC_ZOMBIE';
    if (Sig.nonInterceptable(l.signal)) return 'SIG_NON_INTERCEPTABLE';
    if (l.issue === 'termine' && tr && tr.execs.some(function (x) { return x.pid === l.pid && x.gestionnairesRemis.indexOf(l.signal) >= 0 && x.t <= l.t; })) return 'SIG_GESTIONNAIRE_REMIS';
    if (l.signal === 'SIGHUP' && l.issue === 'termine') return 'SIG_SIGHUP_SESSION';
    return null;
  }

  /* =======================================================================
   * F.3 OBJECTIFS
   * ======================================================================= */
  /* LinuxSim.goals.check(ctx, objectif) -> { id, type, ok, constat, diagnostic }.
   * ctx porte l'état évalué : sys et sys0 (fichiers), credDe(id) (acteurs), trace (processus),
   * shell (redirections), machine (panne). Chaque type d'objectif est une fonction du registre :
   * un sous-système en ajoute par LinuxSim.register({ objectifs }). */
  var GOALS = REG.objectifs;
  LS.goals = {
    types: GOALS,
    check: function (ctx, o) {
      var f = GOALS[o.type];
      var base = { id: o.id || o.type, type: o.type, libelle: o.libelle };
      if (!f) return Object.assign(base, { ok: false, constat: 'Type d\'objectif inconnu : ' + o.type, diagnostic: diag('EX_FORME', { genre: 'champ', id: o.id || o.type }, 'Type d\'objectif inconnu : ' + o.type) });
      var r = f(ctx, o) || {};
      return Object.assign(base, { ok: !!r.ok, constat: r.constat || (r.ok ? 'Objectif atteint.' : 'Objectif non atteint.'), diagnostic: r.ok ? null : (r.diagnostic || null), detail: r.detail });
    }
  };
  function avecCause(cause, extra, constat) {
    return diag(cause.code, Object.assign({}, cause.ou, extra || {}), constat || cause.constat);
  }
  function credActeur(ctx, id) { return ctx.credDe(id); }

  /* ---- Fichiers (arbre-fs, panne) ---- */
  GOALS.acces = function (ctx, o) {
    var sys = FS.copier(ctx.sys);
    var cred = credActeur(ctx, o.acteur);
    var args = opDeEntree(o);
    var r = FS.operer(sys, cred, o.op || 'lire', args);
    var vu = errnoDe(r), attendu = o.attendu === undefined ? 'ok' : (o.attendu === true ? 'ok' : String(o.attendu).toUpperCase() === 'OK' ? 'ok' : String(o.attendu).toUpperCase());
    var quoi = (o.acteur || 'l\'acteur') + ' ' + (o.op || 'lire') + ' ' + (o.chemin || '');
    if (vu === attendu) return { ok: true, constat: quoi + ' : ' + (vu === 'ok' ? 'accordé' : 'refusé (' + vu + ')') + ', comme voulu.', detail: { etapes: r.etapes } };
    if (r.ok) {
      var cls = r.via === 'capability' ? 'capability' : r.classe;
      return { ok: false, constat: quoi + ' : accordé alors qu\'il devait être refusé.', diagnostic: diag('FS_ACCES_TROP_LARGE', { genre: 'chemin', chemin: FS.normaliser(o.chemin, cred.cwd), classe: cls, acteur: o.acteur }, quoi + ' est accordé par ' + libClasse(cls) + '.'), detail: { etapes: r.etapes } };
    }
    return { ok: false, constat: quoi + ' : refusé (' + vu + ').', diagnostic: avecCause(r.cause, { acteur: o.acteur }, r.cause.constat), detail: { etapes: r.etapes } };
  };
  GOALS['cree-avec'] = function (ctx, o) {
    var sys = FS.copier(ctx.sys);
    var cred = credActeur(ctx, o.acteur);
    var r = FS.operer(sys, cred, 'creer', { chemin: o.chemin, type: o.type_fichier || o.type_cree || 'f', mode: o.mode_demande });
    if (!r.ok) return { ok: false, constat: (o.acteur || '') + ' ne peut pas créer ' + o.chemin + ' (' + r.errno + ').', diagnostic: avecCause(r.cause, { acteur: o.acteur }) };
    var v = r.valeur, pbs = [];
    if (o.mode !== undefined && (v.mode & 4095) !== Mode.lire(o.mode)) pbs.push('mode');
    if (o.avec !== undefined && (v.mode & Mode.lire(o.avec)) !== Mode.lire(o.avec)) pbs.push('mode');
    if (o.sans !== undefined && (v.mode & Mode.lire(o.sans))) pbs.push('mode');
    if (o.groupe !== undefined && v.gid !== gidDe(sys, o.groupe)) pbs.push('groupe');
    var obtenu = 'mode ' + Mode.octal(v.mode, 4) + ', groupe ' + nomGid(sys, v.gid);
    if (!pbs.length) return { ok: true, constat: o.chemin + ' est créé avec ' + obtenu + '.' };
    if (pbs.indexOf('groupe') >= 0) return { ok: false, constat: o.chemin + ' est créé avec ' + obtenu + '.', diagnostic: diag('FS_SETGID_REPERTOIRE', { genre: 'inode', chemin: parentDe(FS.normaliser(o.chemin, cred.cwd)), attribut: 'mode', acteur: o.acteur }, o.chemin + ' prend le groupe ' + nomGid(sys, v.gid) + '.') };
    return { ok: false, constat: o.chemin + ' est créé avec ' + obtenu + '.', diagnostic: diag('FS_UMASK', { genre: 'inode', chemin: FS.normaliser(o.chemin, cred.cwd), attribut: 'mode', acteur: o.acteur }, o.chemin + ' est créé avec le mode ' + Mode.octal(v.mode, 4) + '.') };
  };
  GOALS['identite-exec'] = function (ctx, o) {
    var sys = FS.copier(ctx.sys);
    var cred = credActeur(ctx, o.acteur);
    var r = FS.operer(sys, cred, 'executer', { chemin: o.chemin });
    if (!r.ok) return { ok: false, constat: o.chemin + ' ne s\'exécute pas (' + r.errno + ').', diagnostic: avecCause(r.cause, { acteur: o.acteur }) };
    var voulu = /^\d+$/.test(String(o.euid)) ? +o.euid : uidDe(sys, o.euid);
    if (r.valeur.euid === voulu) return { ok: true, constat: o.chemin + ' tourne avec l\'UID effectif ' + r.valeur.euid + '.' };
    var c = causeUidExec({ resultat: r });
    var mt = montageInode(sys, sys.inodes[FS.resoudre(sys, FS.credRoot(), o.chemin).ino]);
    var ou = c === 'FS_MONTAGE_NOSUID' ? { genre: 'montage', point: mt.point, option: 'nosuid', chemin: o.chemin } : c === 'CAP_NO_NEW_PRIVS' ? { genre: 'processus', attribut: 'nnp', acteur: o.acteur } : { genre: 'inode', chemin: FS.normaliser(o.chemin, cred.cwd), attribut: 'mode' };
    return { ok: false, constat: o.chemin + ' tourne avec l\'UID effectif ' + r.valeur.euid + '.', diagnostic: diag(c, ou, o.chemin + ' tourne avec l\'UID effectif ' + r.valeur.euid + ' (' + nomUid(sys, r.valeur.euid) + ').') };
  };
  GOALS['mode-max'] = function (ctx, o) {
    var r = FS.resoudre(ctx.sys, FS.credRoot(), o.chemin, { suivre: true });
    if (!r.ok) return { ok: false, constat: o.chemin + ' est introuvable.', diagnostic: avecCause(r.cause) };
    var m = ctx.sys.inodes[r.ino].mode, trop = m & ~Mode.lire(o.masque) & 4095;
    if (!trop) return { ok: true, constat: o.chemin + ' ne porte que les droits nécessaires.' };
    var cls = trop & 448 ? 'proprietaire' : trop & 56 ? 'groupe' : trop & 7 ? 'autres' : 'speciaux';
    return { ok: false, constat: o.chemin + ' porte des droits en trop.', diagnostic: diag('FS_MODE_TROP_LARGE', { genre: 'inode', chemin: r.chemin, attribut: 'mode', classe: cls }, o.chemin + ' porte des droits que rien ne justifie, dans ' + libClasse(cls) + '.') };
  };
  GOALS['resout-vers'] = function (ctx, o) {
    var cred = o.acteur ? credActeur(ctx, o.acteur) : FS.credRoot();
    var r = FS.resoudre(ctx.sys, cred, o.chemin, { suivre: true });
    if (!r.ok) return { ok: false, constat: o.chemin + ' ne se résout pas (' + r.errno + ').', diagnostic: avecCause(r.cause), detail: { etapes: r.etapes } };
    var c = FS.resoudre(ctx.sys, FS.credRoot(), o.cible, { suivre: true });
    if (c.ok && c.ino === r.ino) return { ok: true, constat: o.chemin + ' mène à ' + o.cible + '.', detail: { etapes: r.etapes } };
    return { ok: false, constat: o.chemin + ' mène ailleurs.', diagnostic: diag('FS_RESOLUTION_AUTRE', { genre: 'chemin', chemin: FS.normaliser(o.chemin, cred.cwd) }, o.chemin + ' se résout vers un autre élément.'), detail: { etapes: r.etapes } };
  };
  GOALS.espace = function (ctx, o) {
    var u = FS.usage(ctx.sys, o.point);
    var min = octets(o.libre_min);
    if (u.libre >= min) return { ok: true, constat: o.point + ' : ' + Render.tailleHumaine(u.libre) + ' libres.' };
    var cst = o.point + ' : ' + Render.tailleHumaine(u.libre) + ' libres seulement.';
    var mt = montageDuChemin(ctx.sys, o.point);
    var tenu = null;
    ctx.sys.procs.forEach(function (p) { p.fds.forEach(function (f) { var i = ctx.sys.inodes[f.ino]; if (!tenu && i && i.nlink < 1 && i.dev === mt.id && i.taille > 0) tenu = { pid: p.pid, fd: f.fd }; }); });
    if (tenu) return { ok: false, constat: cst, diagnostic: diag('FS_SUPPRIME_OUVERT', { genre: 'descripteur', pid: tenu.pid, fd: tenu.fd, point: mt.point }, cst) };
    var couvrant = ctx.sys.mounts.find(function (m) { return m.couvre !== null && ctx.sys.inodes[m.couvre] && ctx.sys.inodes[m.couvre].dev === mt.id && Object.keys(ctx.sys.inodes[m.couvre].entrees).length; });
    if (couvrant) return { ok: false, constat: cst, diagnostic: diag('FS_MONTAGE_MASQUE', { genre: 'montage', point: couvrant.point }, cst) };
    return { ok: false, constat: cst, diagnostic: diag('FS_ESPACE_INSUFFISANT', { genre: 'montage', point: mt.point }, cst) };
  };
  GOALS.inodes = function (ctx, o) {
    var u = FS.usage(ctx.sys, o.point);
    if (u.inodes_libres === null || u.inodes_libres >= +o.libres_min) return { ok: true, constat: o.point + ' : ' + u.inodes_libres + ' inodes libres.' };
    return { ok: false, constat: o.point + ' : ' + u.inodes_libres + ' inodes libres.', diagnostic: diag('FS_INODES_EPUISES', { genre: 'montage', point: u.point }, o.point + ' n\'a que ' + u.inodes_libres + ' inodes libres.') };
  };
  function empreinteInode(sys, chemin) {
    var r = FS.resoudre(sys, FS.credRoot(), chemin, { suivre: false });
    if (!r.ok) return 'absent';
    var i = sys.inodes[r.ino];
    return JSON.stringify([i.type, i.mode, i.uid, i.gid, i.acl, i.attributs, i.contenu, i.cible, i.taille]);
  }
  GOALS.inchange = function (ctx, o) {
    var chemins = arr(o.chemins || o.chemin);
    for (var k = 0; k < chemins.length; k++) {
      if (empreinteInode(ctx.sys0, chemins[k]) !== empreinteInode(ctx.sys, chemins[k]))
        return { ok: false, constat: chemins[k] + ' a été modifié.', diagnostic: diag('FS_INCHANGE', { genre: 'inode', chemin: FS.normaliser(chemins[k]), attribut: 'mode' }, chemins[k] + ' a été modifié.') };
    }
    return { ok: true, constat: 'Inchangé.' };
  };
  GOALS.vivant = function (ctx, o) {
    if (ctx.trace) return GOALS['proc-vivant'](ctx, o);
    var ok = ctx.sys.procs.some(function (p) { return p.pid === +o.pid; });
    return ok ? { ok: true, constat: 'Le processus ' + o.pid + ' tourne toujours.' } : { ok: false, constat: 'Le processus ' + o.pid + ' a été arrêté.', diagnostic: diag('PROC_SURVIE', { genre: 'processus', pid: +o.pid }, 'Le processus ' + o.pid + ' a été arrêté.') };
  };

  /* ---- Processus ---- */
  function snap(ctx, pid, t) { return Proc.a(ctx.trace, t)[+pid]; }
  function rangFork(tr, pid) { var f = tr.forks.find(function (x) { return x.enfant === +pid; }); return f ? f.rang : undefined; }
  GOALS.etat = function (ctx, o) {
    var s = snap(ctx, o.pid, o.t);
    var vu = s ? s.etat : 'disparu';
    if (vu === o.attendu) return { ok: true, constat: o.pid + ' est en ' + vu + ' à t = ' + o.t + '.' };
    var cst = o.pid + ' est en ' + vu + ' à t = ' + (o.t === undefined ? 'la fin' : o.t) + '.';
    if (vu === 'Z') return { ok: false, constat: cst, diagnostic: diag('PROC_ZOMBIE', { genre: 'processus', pid: s.ppid, attribut: 'action:' + rangFork(ctx.trace, o.pid), action: rangFork(ctx.trace, o.pid), instant: o.t }, cst) };
    if (vu === 'D') return { ok: false, constat: cst, diagnostic: diag('PROC_ETAT_D', { genre: 'processus', pid: +o.pid, attribut: 'etat', instant: o.t }, cst) };
    return { ok: false, constat: cst, diagnostic: diag('PROC_ETAT', { genre: 'processus', pid: +o.pid, attribut: 'etat', instant: o.t }, cst) };
  };
  GOALS.parent = function (ctx, o) {
    var s = snap(ctx, o.pid, o.t);
    if (s && s.ppid === +o.attendu) return { ok: true, constat: 'Le parent de ' + o.pid + ' est ' + s.ppid + '.' };
    var cst = 'Le parent de ' + o.pid + ' est ' + (s ? s.ppid : '(disparu)') + '.';
    var orph = ctx.trace.reparentages.some(function (x) { return x.pid === +o.pid; });
    return { ok: false, constat: cst, diagnostic: diag(orph ? 'PROC_ORPHELIN' : 'PROC_PARENT', { genre: 'processus', pid: +o.pid, attribut: 'ppid', instant: o.t }, cst) };
  };
  GOALS['issue-signal'] = function (ctx, o) {
    var sig = Sig.nom(o.signal);
    var l = ctx.trace.signaux.filter(function (x) { return x.pid === +o.pid && x.signal === sig && (o.t === undefined || x.t === +o.t); });
    var att = o.attendu;
    if (!l.length) return { ok: false, constat: o.pid + ' ne reçoit pas ' + sig + '.', diagnostic: diag('SIG_GROUPE', { genre: 'processus', pid: +o.pid, attribut: 'pgid', signal: sig }, o.pid + ' ne reçoit jamais ' + sig + '.') };
    var dernier = l[l.length - 1];
    var issue = l.some(function (x) { return x.issue === att; }) ? att : dernier.issue;
    if (issue === att) return { ok: true, constat: sig + ' → ' + o.pid + ' : ' + issue + '.' };
    var cst = sig + ' → ' + o.pid + ' : ' + dernier.issue + (dernier.cause ? ' (' + dernier.cause + ')' : '') + '.';
    var code = codeIssue(dernier, ctx.trace);
    if (!code) code = (att === 'gestionnaire' || att === 'ignore') && Sig.nonInterceptable(sig) ? 'SIG_NON_INTERCEPTABLE' : (att === 'termine' ? 'SIG_IGNORE' : 'SIG_GESTIONNAIRE_REMIS');
    var exec = ctx.trace.execs.filter(function (x) { return x.pid === +o.pid; }).pop();
    return { ok: false, constat: cst, diagnostic: diag(code, { genre: 'processus', pid: +o.pid, attribut: 'signal:' + sig, signal: sig, action: code === 'SIG_GESTIONNAIRE_REMIS' && exec ? exec.rang : dernier.rang }, cst) };
  };
  GOALS.statut = function (ctx, o) {
    var vu = null, pidRef = o.pid;
    if (o.shell !== undefined) { var s = snap(ctx, o.shell, o.t); vu = s ? s.dernierStatut : null; pidRef = o.shell; }
    else { var f = ctx.trace.fins.find(function (x) { return x.pid === +o.pid; }); vu = f ? f.statut : null; }
    if (vu === +o.attendu) return { ok: true, constat: 'Statut ' + vu + '.' };
    var cst = 'Statut ' + (vu === null ? 'absent (pas encore terminé ou pas attendu)' : vu) + '.';
    var sp = ctx.trace.sigpipes.find(function (x) { return x.pid === +o.pid; });
    if (sp) return { ok: false, constat: cst, diagnostic: diag('FD_SIGPIPE', { genre: 'descripteur', pid: sp.pid, fd: sp.fd }, cst) };
    return { ok: false, constat: cst, diagnostic: diag('PROC_STATUT_SORTIE', { genre: 'processus', pid: +pidRef, attribut: 'etat' }, cst) };
  };
  GOALS['aucun-zombie'] = function (ctx, o) {
    var fin = Proc.a(ctx.trace, o.t);
    var z = Object.keys(fin).map(function (k) { return fin[k]; }).filter(function (p) { return p.etat === 'Z'; });
    if (!z.length) return { ok: true, constat: 'Aucun zombie.' };
    var p = z[0];
    var cst = z.length + ' zombie(s) : ' + z.map(function (x) { return x.pid; }).join(', ') + ' (parent ' + p.ppid + ').';
    var rg = rangFork(ctx.trace, p.pid);
    return { ok: false, constat: cst, diagnostic: diag('PROC_ZOMBIE', { genre: 'processus', pid: p.ppid, attribut: 'action:' + rg, action: rg }, cst) };
  };
  GOALS['proc-vivant'] = function (ctx, o) {
    var s = snap(ctx, o.pid, o.t);
    if (s && s.etat !== 'Z' && s.etat !== 'disparu') return { ok: true, constat: o.pid + ' est vivant.' };
    var f = ctx.trace.fins.find(function (x) { return x.pid === +o.pid; });
    var cst = o.pid + ' s\'est terminé' + (f ? (f.fin.signal ? ' (tué par ' + f.fin.signal + ')' : ' (code ' + f.fin.code + ')') : '') + '.';
    if (f && f.fin.signal === 'SIGHUP') return { ok: false, constat: cst, diagnostic: diag('SIG_SIGHUP_SESSION', { genre: 'processus', pid: +o.pid, attribut: 'sid' }, cst) };
    if (f && f.fin.signal) {
      var l = ctx.trace.signaux.find(function (x) { return x.pid === +o.pid && x.signal === f.fin.signal && x.issue === 'termine'; });
      if (l && l.groupe) return { ok: false, constat: cst, diagnostic: diag('SIG_GROUPE', { genre: 'processus', pid: +o.pid, attribut: 'pgid', signal: f.fin.signal }, cst) };
      if (f.fin.signal === 'SIGPIPE') { var sp = ctx.trace.sigpipes.find(function (x) { return x.pid === +o.pid; }); return { ok: false, constat: cst, diagnostic: diag('FD_SIGPIPE', { genre: 'descripteur', pid: +o.pid, fd: sp ? sp.fd : undefined }, cst) }; }
    }
    return { ok: false, constat: cst, diagnostic: diag('PROC_SURVIE', { genre: 'processus', pid: +o.pid, attribut: 'etat' }, cst) };
  };
  GOALS.eof = function (ctx, o) {
    var e = ctx.trace.eofs.find(function (x) { return x.pid === +o.pid && (o.fd === undefined || x.fd === +o.fd) && (o.t === undefined || x.t <= +o.t); });
    if (e) return { ok: true, constat: o.pid + ' obtient la fin de fichier à t = ' + e.t + '.' };
    var cst = o.pid + ' n\'obtient pas la fin de fichier' + (o.t !== undefined ? ' avant t = ' + o.t : '') + '.';
    var tube = null, s = snap(ctx, o.pid, o.t);
    if (s && s.fds[o.fd !== undefined ? o.fd : 0]) tube = s.fds[o.fd !== undefined ? o.fd : 0].cible.replace(/ \(lecture\)$/, '');
    var detenteur = null;
    if (tube) {
      var tous = Proc.a(ctx.trace, o.t);
      Object.keys(tous).forEach(function (k) {
        var p = tous[k];
        if (detenteur || p.etat === 'disparu' || p.etat === 'Z') return;
        Object.keys(p.fds).forEach(function (fd) { if (!detenteur && p.fds[fd].cible === tube + ' (écriture)') detenteur = { pid: p.pid, fd: +fd }; });
      });
    }
    if (detenteur) return { ok: false, constat: cst, diagnostic: diag('FD_EOF_ECRIVAIN', { genre: 'descripteur', pid: detenteur.pid, fd: detenteur.fd }, cst + ' ' + detenteur.pid + ' garde une extrémité d\'écriture (descripteur ' + detenteur.fd + ').') };
    return { ok: false, constat: cst, diagnostic: diag('PROC_DESCRIPTEUR', { genre: 'descripteur', pid: +o.pid, fd: o.fd !== undefined ? +o.fd : 0 }, cst) };
  };
  GOALS.sigpipe = function (ctx, o) {
    var sp = ctx.trace.sigpipes.find(function (x) { return x.pid === +o.pid; });
    var voulu = o.attendu !== false;
    if (!!sp === voulu) return { ok: true, constat: o.pid + (sp ? ' reçoit' : ' ne reçoit pas') + ' SIGPIPE.' };
    var cst = o.pid + (sp ? ' reçoit' : ' ne reçoit pas') + ' SIGPIPE.';
    return { ok: false, constat: cst, diagnostic: diag('FD_SIGPIPE', { genre: 'descripteur', pid: +o.pid, fd: sp ? sp.fd : 1 }, cst) };
  };
  GOALS.descripteur = function (ctx, o) {
    if (ctx.shell) return GOALS['shell-descripteur'](ctx, o);
    var s = snap(ctx, o.pid, o.t);
    var f = s && s.fds[o.fd];
    var vu = f ? f.cible : 'fermé';
    var att = o.cible === null || o.cible === 'ferme' || o.cible === 'fermé' ? 'fermé' : String(o.cible);
    if (vu === att || (att !== 'fermé' && vu.indexOf(att) === 0)) return { ok: true, constat: 'Le descripteur ' + o.fd + ' de ' + o.pid + ' pointe vers ' + vu + '.' };
    var cst = 'Le descripteur ' + o.fd + ' de ' + o.pid + ' pointe vers ' + vu + '.';
    var code = 'PROC_DESCRIPTEUR';
    if (att === 'fermé' && f && ctx.trace.execs.some(function (x) { return x.pid === +o.pid; })) code = f.cloexec ? 'PROC_DESCRIPTEUR' : 'FD_CLOEXEC';
    return { ok: false, constat: cst, diagnostic: diag(code, { genre: 'descripteur', pid: +o.pid, fd: +o.fd }, cst) };
  };
  GOALS['descripteurs-max'] = function (ctx, o) {
    var s = snap(ctx, o.pid, o.t);
    var n = s ? Object.keys(s.fds).length : 0;
    if (n <= +o.max) return { ok: true, constat: o.pid + ' a ' + n + ' descripteurs ouverts.' };
    return { ok: false, constat: o.pid + ' a ' + n + ' descripteurs ouverts.', diagnostic: diag('FD_NOFILE', { genre: 'processus', pid: +o.pid, attribut: 'limite' }, o.pid + ' garde ' + n + ' descripteurs ouverts.') };
  };
  GOALS['ressource-liberee'] = function (ctx, o) {
    var tous = Proc.a(ctx.trace, o.t), det = null;
    Object.keys(tous).forEach(function (k) {
      var p = tous[k];
      if (det || p.etat === 'disparu' || p.etat === 'Z') return;
      Object.keys(p.fds).forEach(function (fd) {
        var c = p.fds[fd].cible;
        if (!det && ((o.port !== undefined && c === 'socket:port ' + o.port) || (o.chemin !== undefined && c === o.chemin))) det = { pid: p.pid, fd: +fd };
      });
    });
    var quoi = o.port !== undefined ? 'le port ' + o.port : o.chemin;
    if (!det) return { ok: true, constat: quoi + ' n\'a plus de détenteur.' };
    var cst = quoi + ' est encore tenu par ' + det.pid + ' (descripteur ' + det.fd + ').';
    var herite = ctx.trace.execs.some(function (x) { return x.pid === det.pid; }) && ctx.trace.forks.some(function (x) { return x.enfant === det.pid; });
    return { ok: false, constat: cst, diagnostic: diag(herite ? 'FD_CLOEXEC' : 'FD_HERITE', { genre: 'descripteur', pid: det.pid, fd: det.fd }, cst) };
  };
  GOALS['aucune-erreur'] = function (ctx, o) {
    var l = ctx.trace.erreurs.filter(function (e) { return (o.pid === undefined || e.pid === +o.pid) && (o.errno === undefined || e.errno === o.errno) && (o.action === undefined || e.action === o.action); });
    if (!l.length) return { ok: true, constat: 'Aucune erreur.' };
    var e = l[0];
    var cst = e.action + ' de ' + e.pid + ' échoue à t = ' + e.t + ' (' + e.errno + ').';
    return { ok: false, constat: cst, diagnostic: diagErreurProc(ctx, e, cst) };
  };
  function diagErreurProc(ctx, e, cst) {
    if (e.errno === 'EMFILE') return diag('FD_NOFILE', { genre: 'processus', pid: e.pid, attribut: 'limite' }, cst);
    if (e.errno === 'EAGAIN' && e.action === 'fork') return diag('PROC_FORK_LIMITE', { genre: 'processus', pid: e.pid, attribut: 'limite' }, cst);
    if (e.errno === 'EACCES' && e.action === 'bind') {
      var perdu = ctx.trace.execs.some(function (x) { return x.pid === e.pid && x.capsPerdues.indexOf('CAP_NET_BIND_SERVICE') >= 0; });
      return diag(perdu ? 'CAP_EXEC_PERDUE' : 'CAP_MANQUANTE', { genre: 'processus', pid: e.pid, attribut: 'capabilities' }, cst);
    }
    if (e.errno === 'EADDRINUSE') {
      var det = null, tous = Proc.a(ctx.trace, e.t);
      Object.keys(tous).forEach(function (k) { var p = tous[k]; if (det || p.pid === e.pid || p.etat === 'disparu' || p.etat === 'Z') return; Object.keys(p.fds).forEach(function (fd) { if (!det && p.fds[fd].cible === 'socket:port ' + e.port) det = { pid: p.pid, fd: +fd }; }); });
      if (det) return diag(ctx.trace.execs.some(function (x) { return x.pid === det.pid; }) ? 'FD_CLOEXEC' : 'FD_HERITE', { genre: 'descripteur', pid: det.pid, fd: det.fd }, cst);
    }
    if (e.errno === 'EINVAL' && e.signal) return diag('SIG_NON_INTERCEPTABLE', { genre: 'processus', pid: e.pid, attribut: 'action:' + e.rang, action: e.rang, signal: e.signal }, cst);
    return diag('PROC_ERREUR', { genre: 'processus', pid: e.pid, attribut: 'action:' + e.rang, action: e.rang }, cst);
  }
  GOALS.bind = function (ctx, o) {
    var ok = ctx.trace.evenements.some(function (e) { return e.type === 'bind' && e.pid === +o.pid && e.port === +o.port; });
    if (ok) return { ok: true, constat: o.pid + ' écoute sur le port ' + o.port + '.' };
    var e = ctx.trace.erreurs.find(function (x) { return x.pid === +o.pid && x.action === 'bind'; });
    var cst = o.pid + ' n\'écoute pas sur le port ' + o.port + (e ? ' (' + e.errno + ')' : '') + '.';
    return { ok: false, constat: cst, diagnostic: e ? diagErreurProc(ctx, e, cst) : diag('PROC_ERREUR', { genre: 'processus', pid: +o.pid }, cst) };
  };
  GOALS.identite = function (ctx, o) {
    var s = snap(ctx, o.pid, o.t);
    if (!s) return { ok: false, constat: o.pid + ' n\'existe pas.', diagnostic: diag('PROC_ABSENT', { genre: 'processus', pid: +o.pid }, o.pid + ' n\'existe pas.') };
    var pbs = [];
    if (o.euid !== undefined && s.euid !== +o.euid) pbs.push('euid');
    if (o.uid !== undefined && s.uid !== +o.uid) pbs.push('uid');
    if (o.capabilities !== undefined && normCaps(o.capabilities).some(function (c) { return s.caps.indexOf(c) < 0; })) pbs.push('capabilities');
    if (o.sans_autres_capabilities && o.capabilities !== undefined && s.caps.some(function (c) { return normCaps(o.capabilities).indexOf(c) < 0; })) pbs.push('trop');
    if (!pbs.length) return { ok: true, constat: o.pid + ' a l\'identité voulue.' };
    var cst = o.pid + ' : UID ' + s.uid + ', effectif ' + s.euid + ', capabilities {' + s.caps.join(', ') + '}.';
    var ex = ctx.trace.execs.filter(function (x) { return x.pid === +o.pid; }).pop();
    if (ex && ex.ignore.indexOf('nnp') >= 0) return { ok: false, constat: cst, diagnostic: diag('CAP_NO_NEW_PRIVS', { genre: 'processus', pid: +o.pid, attribut: 'nnp' }, cst) };
    if (pbs.indexOf('capabilities') >= 0) return { ok: false, constat: cst, diagnostic: diag(ex && ex.capsPerdues.length ? 'CAP_EXEC_PERDUE' : 'CAP_MANQUANTE', { genre: 'processus', pid: +o.pid, attribut: 'capabilities' }, cst) };
    return { ok: false, constat: cst, diagnostic: diag('FS_SETUID_BINAIRE', { genre: 'processus', pid: +o.pid, attribut: 'euid' }, cst) };
  };
  GOALS['fichier-contient'] = function (ctx, o) {
    if (ctx.shell) return GOALS['shell-fichier'](ctx, o);
    var c = (ctx.trace.fichiers || {})[o.chemin] || '';
    if (contenuConforme(c, o)) return { ok: true, constat: o.chemin + ' contient ce qui est attendu.' };
    var cst = o.chemin + ' contient : « ' + c.replace(/\n/g, '⏎') + ' ».';
    var ec = ctx.trace.ecrasements.find(function (x) { return x.chemin === o.chemin; });
    if (ec) return { ok: false, constat: cst, diagnostic: diag('FD_OFFSET_PARTAGE', { genre: 'descripteur', pid: ec.pid, fd: ec.fd }, cst) };
    return { ok: false, constat: cst, diagnostic: diag('PROC_DESCRIPTEUR', { genre: 'descripteur', chemin: o.chemin }, cst) };
  };
  function contenuConforme(c, o) {
    var l = lignesDe(c);
    if (o.lignes !== undefined) { var att = arr(o.lignes).map(String); if (o.ordre === false) return l.slice().sort().join('\n') === att.slice().sort().join('\n'); return l.join('\n') === att.join('\n'); }
    if (o.contient !== undefined && arr(o.contient).some(function (x) { return c.indexOf(String(x)) < 0; })) return false;
    if (o['ne-contient-pas'] !== undefined && arr(o['ne-contient-pas']).some(function (x) { return c.indexOf(String(x)) >= 0; })) return false;
    if (o.vide === true && c !== '') return false;
    return true;
  }

  /* ---- Redirections (une ligne de shell) ---- */
  /* Analyse commune d'un échec : redirection ratée (par le shell ou faute de droit), copie de
   * descripteur faite trop tôt, SIGPIPE, puis repli sur le contenu ou le terminal. */
  function diagShell(res, cst, repli) {
    for (var i = 0; i < res.etages.length; i++) {
      var e = res.etages[i];
      var rk = (e.redirections || []).find(function (x) { return !x.ok; });
      if (rk) {
        var ou = { genre: 'redirection', etage: e.numero, rang: rk.rang, chemin: rk.cause && rk.cause.ou ? rk.cause.ou.chemin : undefined };
        if (rk.errno === 'EACCES' && (e.sudo || e.argv[0] === 'sudo')) return diag('REDIR_PAR_SHELL', ou, cst);
        if (rk.cause) return diag(rk.cause.code === 'FS_PARENT_NON_INSCRIPTIBLE' || rk.cause.code === 'FS_BIT_MODE' ? 'FS_BIT_MODE' : rk.cause.code, Object.assign({}, rk.cause.ou, ou), cst);
        return diag('PROC_DESCRIPTEUR', { genre: 'descripteur', etage: e.numero, fd: rk.fd }, cst);
      }
    }
    var an = res.analyse;
    for (var k = 0; an && k < an.etages.length; k++) {
      var rd = an.etages[k].redirs;
      for (var j = 0; j < rd.length; j++) {
        if (rd[j].dup === undefined) continue;
        var m = rd[j].dup, n = rd[j].fd;
        var apres = rd.slice(j + 1);
        if (apres.some(function (x) { return x.fd === m || x.op === '&>' || x.op === '&>>'; }) && !apres.some(function (x) { return x.fd === n; }))
          return diag('REDIR_ORDRE', { genre: 'redirection', etage: k + 1, rang: rd[j].rang }, cst);
      }
    }
    return repli();
  }
  GOALS['shell-fichier'] = function (ctx, o) {
    var r = FS.resoudre(ctx.shell.sys, FS.credRoot(), o.chemin, { suivre: true });
    var c = r.ok ? (ctx.shell.sys.inodes[r.ino].contenu || '') : null;
    if (c !== null && contenuConforme(c, o)) return { ok: true, constat: o.chemin + ' contient ce qui est attendu.' };
    var cst = c === null ? o.chemin + ' n\'existe pas.' : o.chemin + ' contient : « ' + c.replace(/\n/g, '⏎') + ' ».';
    return { ok: false, constat: cst, diagnostic: diagShell(ctx.shell, cst, function () {
      var e = ctx.shell.etages.find(function (x) { return x.fds && (x.fds[1] === FS.normaliser(o.chemin) || x.fds[2] === FS.normaliser(o.chemin)); }) || ctx.shell.etages[ctx.shell.etages.length - 1];
      return diag('SHELL_CONTENU', { genre: 'descripteur', etage: e.numero, fd: 1, chemin: o.chemin }, cst);
    }) };
  };
  GOALS.terminal = function (ctx, o) {
    var t = ctx.shell.sortieTerminal;
    var ok = true;
    if (o.contient !== undefined && arr(o.contient).some(function (x) { return t.indexOf(String(x)) < 0; })) ok = false;
    if (o['ne-contient-pas'] !== undefined && arr(o['ne-contient-pas']).some(function (x) { return t.indexOf(String(x)) >= 0; })) ok = false;
    if (o.vide === true && t !== '') ok = false;
    if (o.lignes !== undefined && lignesDe(t).join('\n') !== arr(o.lignes).join('\n')) ok = false;
    if (ok) return { ok: true, constat: 'Le terminal affiche ce qui est attendu.' };
    var cst = 'Le terminal affiche : « ' + t.replace(/\n/g, '⏎') + ' ».';
    return { ok: false, constat: cst, diagnostic: diagShell(ctx.shell, cst, function () {
      var x = ctx.shell.terminal[0];
      var et = x ? x.etage : ctx.shell.etages.length;
      return diag('SHELL_TERMINAL', { genre: 'descripteur', etage: et, fd: x && x.flux === 'stderr' ? 2 : 1 }, cst);
    }) };
  };
  GOALS['shell-statut'] = function (ctx, o) {
    var vu = ctx.shell.statut;
    if (vu === +o.attendu) return { ok: true, constat: '$? vaut ' + vu + '.' };
    var cst = '$? vaut ' + (vu === null ? '(la ligne ne se termine pas)' : vu) + '.';
    return { ok: false, constat: cst, diagnostic: diagShell(ctx.shell, cst, function () { return diagStatutShell(ctx.shell, cst); }) };
  };
  function diagStatutShell(res, cst) {
    var sp = res.etages.find(function (e) { return e.sigpipe; });
    if (sp) return diag('FD_SIGPIPE', { genre: 'descripteur', etage: sp.numero, fd: 1 }, cst);
    var sf = res.etages.find(function (e) { return e.sansFin; });
    if (sf) return diag('SHELL_SANS_FIN', { genre: 'processus', etage: sf.numero }, cst);
    return diag('PROC_STATUT_SORTIE', { genre: 'processus', etage: res.etages.length }, cst);
  }
  GOALS.pipestatus = function (ctx, o) {
    var vu = ctx.shell.pipestatus;
    if (JSON.stringify(vu) === JSON.stringify(arr(o.attendu).map(Number))) return { ok: true, constat: 'PIPESTATUS vaut (' + vu.join(' ') + ').' };
    var cst = 'PIPESTATUS vaut (' + vu.map(function (x) { return x === null ? '-' : x; }).join(' ') + ').';
    return { ok: false, constat: cst, diagnostic: diagShell(ctx.shell, cst, function () { return diagStatutShell(ctx.shell, cst); }) };
  };
  GOALS['shell-descripteur'] = function (ctx, o) {
    var e = ctx.shell.etages[(+o.etage || 1) - 1];
    var vu = e && e.fds ? (e.fds[o.fd] || 'fermé') : 'fermé';
    var att = o.cible === 'terminal' ? 'terminal' : FS.normaliser(String(o.cible));
    if (vu === att || (o.cible === 'fermé' && vu === 'fermé')) return { ok: true, constat: 'Le descripteur ' + o.fd + ' de l\'étage ' + o.etage + ' pointe vers ' + vu + '.' };
    var cst = 'Le descripteur ' + o.fd + ' de l\'étage ' + (o.etage || 1) + ' pointe vers ' + vu + '.';
    return { ok: false, constat: cst, diagnostic: diagShell(ctx.shell, cst, function () { return diag('PROC_DESCRIPTEUR', { genre: 'descripteur', etage: +o.etage || 1, fd: +o.fd }, cst); }) };
  };

  /* =======================================================================
   * F.4 LINT
   * ======================================================================= */
  /* LinuxSim.lint(etat) : incohérences repérées sans rien exécuter. etat est un « systeme »
   * (arbre-fs), un scénario de processus ({ depart, programme }), une ligne ({ ligne }), ou un
   * exercice entier (on y prend systeme, depart/programme, ligne, machine). Chaque diagnostic
   * porte « gravite » : « erreur » (l'état ne peut pas être simulé tel quel) ou
   * « avertissement » (piège pédagogique, simulé tel quel). */
  LS.lint = function (etat) {
    etat = etat || {};
    var out = [];
    function pousser(code, ou, constat, gravite) { var d = diag(code, ou, constat); d.gravite = gravite; out.push(d); }
    var systeme = etat.arbre || etat.montages || etat.utilisateurs ? etat : (etat.systeme || (etat.machine && etat.machine.systeme));
    if (systeme) lintSysteme(systeme, pousser);
    if (etat.programme || etat.depart) lintProcessus(etat, pousser);
    if (typeof etat.ligne === 'string') { var a = Shell.analyser(etat.ligne); a.erreurs.forEach(function (e) { pousser('REDIR_SYNTAXE', { genre: 'redirection', etage: 1 }, e, 'erreur'); }); }
    REG.lint.forEach(function (f) { (f(etat) || []).forEach(function (d) { out.push(d); }); });
    return out;
  };
  function lintSysteme(systeme, pousser) {
    var vus = {};
    arr(systeme.arbre).forEach(function (e, i) {
      if (!e || !e.chemin) { pousser('EX_FORME', { genre: 'champ', id: 'arbre[' + i + ']' }, 'Entrée sans chemin.', 'erreur'); return; }
      var c = FS.normaliser(e.chemin);
      if (vus[c] && !e.sous_montage) pousser('FS_EXISTE', { genre: 'chemin', chemin: c }, c + ' est déclaré deux fois.', 'avertissement');
      vus[c] = true;
      if (e.mode !== undefined && (typeof e.mode !== 'string' || isNaN(Mode.lire(e.mode)))) pousser('FS_MODE_ILLISIBLE', { genre: 'inode', chemin: c, attribut: 'mode', id: c }, 'Mode de ' + c + ' illisible ou non cité (« ' + e.mode + ' ») : écrire le mode entre guillemets.', 'erreur');
      if ((e.mode !== undefined) && (e.interpreteur || (typeof e.contenu === 'string' && e.contenu.indexOf('#!') === 0)) && (Mode.lire(e.mode) & S_ISUID)) pousser('FS_SETUID_SCRIPT', { genre: 'inode', chemin: c, attribut: 'mode' }, c + ' : setuid sur un script, sans effet.', 'avertissement');
    });
    var sys;
    try { sys = FS.construire(systeme); } catch (err) { pousser('EX_FORME', { genre: 'champ', id: 'systeme' }, 'Système impossible à construire : ' + err.message, 'erreur'); return; }
    sys.erreurs.forEach(function (e) { pousser('EX_FORME', { genre: 'champ', id: 'systeme' }, e, 'erreur'); });
    arr(systeme.arbre).forEach(function (e) {
      if (!e || !e.chemin) return;
      ['proprio', 'groupe'].forEach(function (k) {
        if (e[k] === undefined) return;
        if (isNaN(k === 'proprio' ? uidDe(sys, e[k]) : gidDe(sys, e[k]))) pousser('FS_COMPTE_INCONNU', { genre: 'inode', chemin: FS.normaliser(e.chemin), attribut: k === 'proprio' ? 'proprio' : 'groupe', id: e.chemin }, (k === 'proprio' ? 'Utilisateur' : 'Groupe') + ' inconnu : ' + e[k], 'erreur');
      });
      /* symlink(2) refuse une cible vide (ENOENT) : un tel lien n'existe pas. */
      if (e.type === 'l' && (typeof e.cible !== 'string' || !e.cible)) { pousser('EX_FORME', { genre: 'inode', chemin: FS.normaliser(e.chemin), attribut: 'cible', id: e.chemin }, 'Lien ' + e.chemin + ' sans cible.', 'erreur'); return; }
      if (e.type === 'l') {
        var r = FS.resoudre(sys, FS.credRoot(), e.chemin, { suivre: true });
        if (!r.ok && r.errno === 'ELOOP') pousser('FS_BOUCLE_LIENS', r.cause.ou, r.cause.constat, 'avertissement');
        else if (!r.ok && r.errno === 'ENOENT') pousser(r.cause.code, r.cause.ou, r.cause.constat, 'avertissement');
      }
    });
    arr(systeme.montages).forEach(function (m) {
      arr(m.options).forEach(function (o) { if (!/^(ro|rw|noexec|exec|nosuid|suid|nodev|dev|relatime|noatime|size=.*|nr_inodes=.*|mode=.*|uid=.*|gid=.*|inode64|defaults|nofail|bind|private|shared|slave)$/.test(String(o))) pousser('EX_FORME', { genre: 'montage', point: m.point, option: o }, 'Option de montage inconnue : ' + o, 'avertissement'); });
    });
  }
  function lintProcessus(sc, pousser) {
    var connus = {};
    arr(sc.depart && sc.depart.processus).forEach(function (p) { connus[+p.pid] = true; });
    var base = sc.depart && sc.depart.pid_base !== undefined ? +sc.depart.pid_base : 1000;
    var nForks = arr(sc.programme).filter(function (a) { return a.action === 'fork' || a.action === 'lance' || a.action === 'lance-async'; }).reduce(function (n, a) { return n + (a.action === 'fork' ? 1 : arr(a.commandes || [a.commande || 'x']).length); }, 0);
    arr(sc.programme).forEach(function (a, i) {
      var rang = i + 1;
      if (!Proc.ACTIONS[a.action]) pousser('PROC_ERREUR', { genre: 'processus', pid: a.pid, attribut: 'action:' + rang, action: rang }, 'Action inconnue : ' + a.action, 'erreur');
      if (a.t === undefined || !/^\d+$/.test(String(a.t))) pousser('EX_FORME', { genre: 'processus', pid: a.pid, attribut: 'action:' + rang, action: rang }, 'Instant t manquant ou non entier pour l\'action ' + rang + '.', 'erreur');
      if (!connus[+a.pid] && !(+a.pid >= base && +a.pid < base + nForks)) pousser('PROC_ABSENT', { genre: 'processus', pid: a.pid, attribut: 'action:' + rang, action: rang }, 'L\'action ' + rang + ' vise le processus ' + a.pid + ', ni présent au départ ni créé par le programme.', 'avertissement');
      if (a.action === 'disposition' && Sig.nonInterceptable(a.signal)) pousser('SIG_NON_INTERCEPTABLE', { genre: 'processus', pid: a.pid, attribut: 'action:' + rang, action: rang, signal: Sig.nom(a.signal) }, Sig.nom(a.signal) + ' ne peut pas changer de disposition.', 'avertissement');
      if ((a.action === 'kill' || a.action === 'disposition' || a.action === 'masque') && a.signal !== undefined && !Sig.nom(a.signal)) pousser('EX_FORME', { genre: 'processus', pid: a.pid, attribut: 'action:' + rang, action: rang }, 'Signal inconnu : ' + a.signal, 'erreur');
    });
  }

  /* =======================================================================
   * G. EXERCICES : enregistrement du cœur, types, evaluate, contrôles d'auteur
   * ======================================================================= */
  REG.preuves = REG.preuves || {};
  var registerAvecPreuves = LS.register;
  LS.register = function (def) {
    Object.keys((def && def.preuves) || {}).forEach(function (k) { if (has(REG.preuves, k)) throw new Error('LinuxSim.register (' + def.nom + ') : preuve « ' + k + ' » déjà définie'); });
    registerAvecPreuves(def);
    Object.keys(def.preuves || {}).forEach(function (k) { REG.preuves[k] = def.preuves[k]; });
    return LS;
  };
  /* Une ligne supprimée du programme garde son rang : elle devient « rien », sans effet. */
  Proc.ACTIONS.rien = function () {};

  function estModif(rep) { return rep && isObj(rep.modifications) ? rep.modifications : {}; }
  /* ajouts : liste d'actions qui portent leur pid, ou dictionnaire { pid: [actions] } (forme
   * conseillée dans une solution : le pid reste une clé, pas une valeur secrète). */
  function ajoutsDe(m) {
    if (Array.isArray(m.ajouts)) return m.ajouts;
    if (!isObj(m.ajouts)) return [];
    var out = [];
    Object.keys(m.ajouts).forEach(function (pid) { arr(m.ajouts[pid]).forEach(function (a) { out.push(Object.assign({ pid: +pid }, a)); }); });
    return out;
  }
  function champsDe(ex) { return arr(ex.champs); }
  function credsDe(sys, acteurs, overrides) {
    var cache = {};
    return function (id) {
      if (overrides && overrides[id]) return overrides[id];
      if (cache[id]) return cache[id];
      var a = acteurs.find(function (x) { return x.id === id; }) || { id: id, utilisateur: id };
      cache[id] = FS.cred(sys, a);
      return cache[id];
    };
  }
  function scenarioDe(ex, rep) {
    var m = estModif(rep);
    var prog = arr(ex.programme).map(function (a) { return clone(a); });
    var mp = m.programme;
    if (Array.isArray(mp)) prog = mp.map(function (a, i) { return a === null ? { t: prog[i] ? prog[i].t : 0, pid: prog[i] ? prog[i].pid : 0, action: 'rien' } : clone(a); });
    else if (isObj(mp)) Object.keys(mp).forEach(function (k) {
      var i = +k - 1;
      if (i < 0 || i >= prog.length) return;
      prog[i] = mp[k] === null ? { t: prog[i].t, pid: prog[i].pid, action: 'rien' } : Object.assign({}, prog[i], clone(mp[k]));
    });
    ajoutsDe(m).forEach(function (a) { prog.push(clone(a)); });
    var depart = clone(ex.depart || {});
    if (isObj(m.depart)) Object.keys(m.depart).forEach(function (pid) {
      var p = arr(depart.processus).find(function (x) { return +x.pid === +pid; });
      if (p) Object.keys(m.depart[pid]).forEach(function (k) { p[k] = clone(m.depart[pid][k]); });
    });
    return { depart: depart, programme: prog, evenements: clone(ex.evenements || []), duree: ex.duree };
  }
  LS.exercise = LS.exercise || {};
  LS.exercise.scenario = scenarioDe;

  /* ---- Contrôle des modifications contre « modifiable » ---- */
  /* modifiable (arbre-fs, panne) : liste de { cible, champs } et/ou { commandes: [noms] } ;
   * modifiable (processus) : { programme: [rangs], actions: [palette], ajouts: bool, depart: [pids] }. */
  function permisFs(ex, cible, champ) {
    return arr(ex.modifiable).some(function (r) { return isObj(r) && r.cible !== undefined && (r.cible === cible || FS.normaliser(String(r.cible)) === cible) && (r.champs === undefined || arr(r.champs).indexOf(champ) >= 0); });
  }
  function commandesPermises(ex) {
    var out = null;
    arr(ex.modifiable).concat(isObj(ex.modifiable) ? [ex.modifiable] : []).forEach(function (r) { if (isObj(r) && r.commandes) out = (out || []).concat(arr(r.commandes)); });
    return out;
  }
  function interdit(id, constat) { return diag('OBJ_MODIF_INTERDITE', { genre: 'champ', id: String(id) }, constat || 'Modification non permise : ' + id); }

  /* Applique les modifications par champs à une copie de la définition { systeme, acteurs }. */
  function appliquerChamps(ex, defs, mods) {
    var systeme = defs.systeme, acteurs = defs.acteurs;
    var cibles = Object.keys(mods).filter(function (k) { return ['programme', 'ajouts', 'depart', 'ligne', 'commandes'].indexOf(k) < 0; });
    for (var n = 0; n < cibles.length; n++) {
      var cible = cibles[n], vals = mods[cible];
      if (!isObj(vals)) return { diagnostic: diag('EX_FORME', { genre: 'champ', id: cible }, 'Modification mal formée pour ' + cible + '.') };
      var champs = Object.keys(vals);
      for (var c = 0; c < champs.length; c++) {
        var ch = champs[c], v = clone(vals[ch]);
        var nc = /^(acteur|utilisateur|montage|processus):/.test(cible) ? cible : FS.normaliser(cible);
        if (!permisFs(ex, nc, ch)) return { diagnostic: interdit(nc + '.' + ch, 'Dans cet exercice, ' + ch + ' de ' + nc + ' ne se modifie pas.') };
        var mm = /^(acteur|utilisateur|montage|processus):(.*)$/.exec(nc);
        if (!mm) {
          var e = arr(systeme.arbre).find(function (x) { return x && FS.normaliser(x.chemin) === nc; });
          if (!e) return { diagnostic: diag('FS_CHEMIN_ABSENT', { genre: 'chemin', chemin: nc }, nc + ' n\'existe pas dans le système de l\'exercice.') };
          if (ch === 'mode' && isNaN(Mode.lire(String(v)))) {
            var base = Mode.lire(e.mode || (e.type === 'd' ? '0755' : '0644'));
            var r = Mode.chmod(base, String(v), e.type === 'd', 0);
            if (r === null || r === undefined || isNaN(r)) return { diagnostic: diag('FS_MODE_ILLISIBLE', { genre: 'champ', id: nc + '.mode' }, 'Mode illisible pour ' + nc + '.') };
            v = Mode.octal(r, 4);
          }
          if (ch === 'mode' && e.acl) e.acl = arr(e.acl).filter(function (x) { return !/^mask::/.test(x); });
          e[ch] = v;
        } else if (mm[1] === 'acteur') {
          var a = acteurs.find(function (x) { return x.id === mm[2]; });
          if (!a) return { diagnostic: diag('FS_COMPTE_INCONNU', { genre: 'champ', id: nc }, 'Acteur inconnu : ' + mm[2]) };
          a[ch] = v;
        } else if (mm[1] === 'utilisateur') {
          systeme.utilisateurs = arr(systeme.utilisateurs);
          var u = systeme.utilisateurs.find(function (x) { return x.nom === mm[2]; });
          if (!u) { u = { nom: mm[2] }; systeme.utilisateurs.push(u); }
          u[ch] = v;
        } else if (mm[1] === 'montage') {
          var mt = arr(systeme.montages).find(function (x) { return FS.normaliser(x.point) === FS.normaliser(mm[2]); });
          if (!mt) return { diagnostic: diag('EX_FORME', { genre: 'montage', point: mm[2] }, 'Montage inconnu : ' + mm[2]) };
          mt[ch] = v;
        } else if (mm[1] === 'processus') {
          var p = arr(systeme.processus).find(function (x) { return +x.pid === +mm[2]; });
          if (!p) return { diagnostic: diag('PROC_ABSENT', { genre: 'processus', pid: +mm[2] }, 'Processus inconnu : ' + mm[2]) };
          if (ch === 'fds') p.fds = arr(p.fds).filter(function (f) { return arr(v).some(function (k) { return +k === +f.fd || (isObj(k) && +k.fd === +f.fd); }); });
          else if (ch === 'arrete' && v) systeme.processus = systeme.processus.filter(function (x) { return x !== p; });
          else p[ch] = v;
        }
      }
    }
    return {};
  }
  /* Commandes saisies dans la console : exécutées dans l'ordre sur le système construit ;
   * acteur de la console : ex.console (défaut root). Une commande change l'identité de la
   * console (newgrp, umask, reconnexion) : le nouvel état vaut aussi pour l'acteur du même
   * nom dans les objectifs. */
  function appliquerCommandes(ex, sys, credDe, lignes, overrides) {
    var permises = commandesPermises(ex);
    var idConsole = ex.console || 'root';
    var cred = idConsole === 'root' ? FS.credRoot() : credDe(idConsole);
    var journal = [];
    for (var i = 0; i < lignes.length; i++) {
      var l = trim(lignes[i]);
      if (!l) continue;
      if (/^:?\s*>\s*\S+$/.test(l)) l = ': ' + l.replace(/^:?\s*/, '');
      var mots = LS.motsShell(l), nom = mots[0] === 'sudo' ? mots[1] : mots[0];
      if (permises && permises.indexOf(nom) < 0 && !(nom === ':' && permises.indexOf('truncate') >= 0)) return { diagnostic: interdit('commande:' + nom, 'La commande ' + nom + ' n\'est pas disponible dans cet exercice.'), journal: journal };
      if (mots[0] === 'sudo' && permises && permises.indexOf('sudo') < 0 && idConsole !== 'root') return { diagnostic: interdit('commande:sudo', 'sudo n\'est pas disponible dans cet exercice.'), journal: journal };
      var r = FS.commande(sys, cred, l);
      if (r.inconnue) return { diagnostic: diag('FS_OPERATION_INCONNUE', { genre: 'champ', id: 'commande:' + nom }, 'Commande inconnue du simulateur : ' + nom), journal: journal };
      if (r.cred) { cred = r.cred; if (idConsole !== 'root') overrides[idConsole] = r.cred; }
      journal.push({ ligne: l, statut: r.statut, sortie: r.sortie, resultat: r.resultat });
    }
    return { journal: journal };
  }

  /* ---- Verdict commun ---- */
  function verdict(objectifs, champsRes, lint, extra) {
    var tous = objectifs.concat(champsRes);
    var ok = tous.length > 0 && tous.every(function (o) { return o.ok; });
    var v = { ok: ok, objectifs: tous, lint: lint || [] };
    Object.keys(extra || {}).forEach(function (k) { if (extra[k] !== undefined) v[k] = extra[k]; });
    /* Diagnostic principal : le premier objectif en échec ; sinon le premier champ faux qui a
     * été rempli ; sinon le premier champ vide (on ne renvoie pas vers une case vide quand
     * l'apprenant s'est trompé ailleurs). */
    if (!ok && !v.diagnostic) {
      var f = objectifs.find(function (o) { return !o.ok; })
        || champsRes.find(function (o) { return !o.ok && o.diagnostic && o.diagnostic.code !== 'CALC_VIDE'; })
        || champsRes.find(function (o) { return !o.ok; });
      v.diagnostic = f && f.diagnostic ? f.diagnostic : (f ? undefined : diag('EX_FORME', { genre: 'champ', id: 'objectifs' }, 'L\'exercice ne déclare aucun objectif ni champ.'));
      if (v.diagnostic === undefined) delete v.diagnostic;
    }
    return v;
  }
  function verifierChamps(ex, rep, ctx) {
    return champsDe(ex).map(function (champ) {
      var val = rep && isObj(rep) ? rep[champ.id] : undefined;
      var r = Calc.verifier(champ, val, ctx);
      return { id: champ.id, type: 'champ', ok: r.ok, constat: r.ok ? 'Champ juste.' : (r.vide ? 'Champ vide.' : 'Champ faux.'), diagnostic: r.ok ? null : r.diagnostic, bits: r.bits, positions: r.positions, sous_type: r.sous_type };
    });
  }
  function verifierObjectifs(ex, ctx, conv) {
    return arr(ex.objectifs).map(function (o) {
      var oo = conv ? conv(o) : o;
      var r = LS.goals.check(ctx, oo);
      r.id = o.id || o.type;
      return r;
    });
  }
  function ctxCalc(ex, opts) { return { ex: ex, core: opts.core, moduleId: opts.moduleId }; }

  /* ---- Types d'exercices du cœur ---- */
  var TYPES = REG.exercices;
  TYPES.calcul = function (ex, rep, opts) {
    return verdict([], verifierChamps(ex, rep, ctxCalc(ex, opts)), []);
  };
  TYPES.ordre = function (ex, rep, opts) {
    var elems = arr(ex.elements).map(function (e) { return isObj(e) ? String(e.id) : String(e); });
    var liste = rep === null || rep === undefined ? elems : (Array.isArray(rep) ? rep : arr(rep.ordre)).map(String);
    var emp = ex.empreintes || {};
    if (liste.length !== elems.length) return verdict([{ id: 'ordre', type: 'ordre', ok: false, constat: 'Il faut placer tous les éléments.', diagnostic: diag('EX_FORME', { genre: 'champ', id: 'ordre' }, 'Il faut placer tous les éléments.') }], [], []);
    var groupes = arr(ex.groupes_libres).map(function (g) { return arr(g).map(String); });
    function groupeDe(x) { return groupes.find(function (g) { return g.indexOf(x) >= 0; }); }
    function bon(i, x) { return opts.core && emp[String(i)] === opts.core.empreinte(opts.moduleId, ex.id, String(i), x); }
    var faux = [];
    liste.forEach(function (x, i) {
      if (bon(i, x)) return;
      var g = groupeDe(x);
      if (g && g.some(function (y) { return bon(i, y); })) return;
      faux.push(i + 1);
    });
    if (!faux.length) return verdict([{ id: 'ordre', type: 'ordre', ok: true, constat: 'Ordre juste.' }], [], []);
    var cst = faux.length + ' élément(s) ne sont pas à leur place.';
    return verdict([{ id: 'ordre', type: 'ordre', ok: false, constat: cst, diagnostic: diag('ORDRE_FAUX', { genre: 'position', rangs: faux }, cst) }], [], []);
  };
  TYPES['arbre-fs'] = function (ex, rep, opts) {
    var defs = { systeme: clone(ex.systeme || {}), acteurs: clone(arr(ex.acteurs)) };
    var sys0 = FS.construire(ex.systeme || {});
    var mods = estModif(rep), overrides = {};
    var a = appliquerChamps(ex, defs, mods);
    if (a.diagnostic) return verdict([], [], [], { diagnostic: a.diagnostic, ok: false });
    var sys = FS.construire(defs.systeme);
    var credDe = credsDe(sys, defs.acteurs, overrides);
    var cmds = arr(rep && rep.commandes).concat(arr(mods.commandes));
    var journal = [];
    if (cmds.length) {
      var c = appliquerCommandes(ex, sys, credDe, cmds, overrides);
      journal = c.journal;
      if (c.diagnostic) return verdict([], [], [], { diagnostic: c.diagnostic, ok: false, journal: journal });
    }
    var ctx = { sys: sys, sys0: sys0, credDe: credDe, ex: ex };
    var objs = verifierObjectifs(ex, ctx);
    var champs = verifierChamps(ex, rep, ctxCalc(ex, opts));
    return verdict(objs, champs, LS.lint({ systeme: defs.systeme }), { journal: journal, etat: { systeme: defs.systeme, acteurs: defs.acteurs } });
  };
  function controleProgramme(ex, rep) {
    var m = estModif(rep), mod = isObj(ex.modifiable) ? ex.modifiable : {};
    var rangs = arr(mod.programme).map(Number), palette = mod.actions ? arr(mod.actions) : null;
    var n = arr(ex.programme).length;
    if (Array.isArray(m.programme)) {
      for (var i = 0; i < Math.max(n, m.programme.length); i++) {
        if (i >= n) return interdit('programme', 'Le programme ne s\'allonge que par « ajouts ».');
        if (JSON.stringify(m.programme[i]) !== JSON.stringify(ex.programme[i]) && rangs.indexOf(i + 1) < 0) return interdit('programme:' + (i + 1), 'La ligne ' + (i + 1) + ' du programme ne se modifie pas.');
        if (m.programme[i] && palette && JSON.stringify(m.programme[i]) !== JSON.stringify(ex.programme[i]) && palette.indexOf(m.programme[i].action) < 0) return interdit('programme:' + (i + 1), 'Action non permise : ' + m.programme[i].action);
      }
    } else if (isObj(m.programme)) {
      var ks = Object.keys(m.programme);
      for (var k = 0; k < ks.length; k++) {
        if (rangs.indexOf(+ks[k]) < 0) return interdit('programme:' + ks[k], 'La ligne ' + ks[k] + ' du programme ne se modifie pas.');
        var act = m.programme[ks[k]];
        if (act && act.action && palette && palette.indexOf(act.action) < 0) return interdit('programme:' + ks[k], 'Action non permise : ' + act.action);
      }
    }
    if (ajoutsDe(m).length) {
      if (!mod.ajouts && !palette) return interdit('ajouts', 'Cet exercice ne permet pas d\'ajouter des lignes au programme.');
      var bad = ajoutsDe(m).find(function (a) { return palette && palette.indexOf(a.action) < 0; });
      if (bad) return interdit('ajouts', 'Action non permise : ' + bad.action);
    }
    if (isObj(m.depart)) {
      var pids = arr(mod.depart).map(Number);
      var kp = Object.keys(m.depart).find(function (p) { return pids.indexOf(+p) < 0; });
      if (kp !== undefined) return interdit('depart:' + kp, 'Le processus ' + kp + ' de départ ne se modifie pas.');
    }
    return null;
  }
  TYPES.processus = function (ex, rep, opts) {
    var d = controleProgramme(ex, rep);
    if (d) return verdict([], [], [], { diagnostic: d, ok: false });
    var sc = scenarioDe(ex, rep);
    var trace = Proc.simuler(sc);
    var ctx = { trace: trace, ex: ex };
    var c = ctxCalc(ex, opts);
    var objs = verifierObjectifs(ex, ctx);
    var champs = verifierChamps(ex, rep, c);
    return verdict(objs, champs, LS.lint(sc), { trace: trace });
  };
  TYPES.redirections = function (ex, rep, opts) {
    var m = estModif(rep);
    var ligne = rep === null || rep === undefined ? (ex.ligne_depart !== undefined ? ex.ligne_depart : ex.ligne || '') : (typeof rep === 'string' ? rep : rep.ligne !== undefined ? rep.ligne : m.ligne !== undefined ? m.ligne : (ex.ligne_depart || ''));
    ligne = String(ligne);
    var champs = verifierChamps(ex, rep, ctxCalc(ex, opts));
    if (!trim(ligne)) return verdict([], champs, [], { ok: false, diagnostic: diag('REDIR_SYNTAXE', { genre: 'redirection', etage: 1, rang: 0 }, 'La ligne est vide.') });
    var an = Shell.analyser(ligne);
    if (an.erreurs.length) return verdict([], champs, LS.lint({ ligne: ligne }), { ok: false, diagnostic: diag('REDIR_SYNTAXE', { genre: 'redirection', etage: 1, rang: 0 }, an.erreurs[0]) });
    var acteur = ex.acteur ? (typeof ex.acteur === 'string' ? (arr(ex.acteurs).find(function (a) { return a.id === ex.acteur; }) || { id: ex.acteur, utilisateur: ex.acteur }) : ex.acteur) : undefined;
    var res = Shell.executer(ligne, { systeme: ex.systeme || {}, acteur: acteur, pipefail: !!ex.pipefail });
    var ctx = { shell: res, ex: ex };
    var objs = verifierObjectifs(ex, ctx, function (o) {
      if (o.type === 'statut') return Object.assign({}, o, { type: 'shell-statut' });
      if (o.type === 'descripteur') return Object.assign({}, o, { type: 'shell-descripteur' });
      return o;
    });
    return verdict(objs, champs, LS.lint({ ligne: ligne }), { shell: res });
  };
  /* panne : diagnostic { objet, cause } vérifié par empreintes (solution.diagnostic.objet,
   * solution.diagnostic.cause), puis corrections (modifications par champs et commandes
   * passées au terminal), puis objectifs. Tant que le diagnostic n'est pas juste, les
   * objectifs sont cochés mais leurs diagnostics retirés (le point de panne n'est pas coloré),
   * et le verdict porte PANNE_DIAGNOSTIC qui renvoie vers un outil à lire. */
  TYPES.panne = function (ex, rep, opts) {
    var defMachine = clone(ex.machine || {});
    defMachine.systeme = defMachine.systeme || {};
    var defs = { systeme: defMachine.systeme, acteurs: clone(arr(ex.acteurs || defMachine.acteurs)) };
    var sys0 = FS.construire(clone((ex.machine || {}).systeme || {}));
    var mods = estModif(rep), overrides = {};
    var a = appliquerChamps(ex, defs, mods);
    if (a.diagnostic) return verdict([], [], [], { diagnostic: a.diagnostic, ok: false });
    var machine = LS.machine.construire(defMachine);
    var credDe = credsDe(machine.sys, defs.acteurs, overrides);
    var cmds = arr(rep && rep.commandes).concat(arr(mods.commandes));
    var permises = commandesPermises(ex);
    var sorties = [];
    for (var i = 0; i < cmds.length; i++) {
      var l = trim(cmds[i]);
      if (!l) continue;
      var mots = LS.motsShell(l), nom = mots[0] === 'sudo' ? mots[1] : mots[0];
      var t = TERM[nom === ':' || /^:/.test(l) ? ':' : nom];
      if (t && t.modifie && (!permises || (permises.indexOf(nom) < 0 && !(/^:/.test(l) && permises.indexOf('truncate') >= 0)))) return verdict([], [], [], { ok: false, diagnostic: interdit('commande:' + nom, 'La commande ' + nom + ' ne fait pas partie des corrections permises.') });
      var r = LS.term.executer(machine, l, { outils: t && t.modifie ? null : ex.outils });
      sorties.push({ ligne: l, lignes: r.lignes, statut: r.statut, outil: r.outil });
    }
    var ctx = { sys: machine.sys, sys0: sys0, credDe: credDe, machine: machine, ex: ex };
    var objs = verifierObjectifs(ex, ctx);
    var dr = rep && isObj(rep.diagnostic) ? rep.diagnostic : {};
    var emp = ex.empreintes || {};
    var dOk = !!opts.core && ['objet', 'cause'].every(function (k) { return dr[k] !== undefined && emp['diagnostic.' + k] === opts.core.empreinte(opts.moduleId, ex.id, 'diagnostic.' + k, dr[k]); });
    var extra = { compteurs: machine.compteurs, sorties: sorties, diagnosticJuste: dOk };
    if (!dOk) {
      var piste = (ex.diagnostic && ex.diagnostic.piste) || {};
      var outil = piste.outil || arr(ex.outils)[0];
      var dd = diag('PANNE_DIAGNOSTIC', { genre: 'sortie', outil: outil, ligne: piste.ligne, colonne: piste.colonne }, dr.objet === undefined ? 'Le diagnostic n\'est pas encore posé.' : 'Le diagnostic posé ne désigne pas la cause.');
      objs.forEach(function (o) { o.diagnostic = null; });
      extra.diagnostic = dd;
      var v = verdict(objs, [], LS.lint({ systeme: defs.systeme }), extra);
      v.ok = false;
      return v;
    }
    return verdict(objs, [], LS.lint({ systeme: defs.systeme }), extra);
  };

  /* LinuxSim.exercise.evaluate(exercice, reponse, { moduleId, core }) -> verdict
   * { ok, objectifs: [{ id, type, ok, constat, diagnostic }], lint, diagnostic? , … }.
   * exercice : la version publiée (sans solution) ; reponse : null pour l'état de départ. */
  LS.exercise.types = TYPES;
  LS.exercise.evaluate = function (ex, reponse, opts) {
    opts = opts || {};
    ex = ex || {};
    var f = TYPES[ex.type];
    if (!f) return { ok: false, objectifs: [], lint: [], diagnostic: diag('EX_FORME', { genre: 'champ', id: 'type' }, 'Type d\'exercice inconnu du moteur Linux : ' + ex.type) };
    return f(ex, reponse === undefined ? null : reponse, opts);
  };

  /* ---- Preuves moteur (ordre) ---- */
  /* preuve_moteur: { scenario: { depart, programme, evenements }, evenements: { <élément>:
   * motif } } : l'ordre attendu est celui de la première occurrence, dans la frise du moteur,
   * d'un événement qui contient tous les champs du motif. Un sous-système ajoute une sorte de
   * preuve par LinuxSim.register({ preuves: { <clé>: function (ex) -> [ids dans l'ordre] } }),
   * la clé étant le champ présent dans preuve_moteur. */
  REG.preuves.scenario = function (ex) {
    var p = ex.preuve_moteur;
    var tr = Proc.simuler(p.scenario);
    var motifs = p.evenements || {};
    var pos = {};
    Object.keys(motifs).forEach(function (id) {
      var m = motifs[id];
      var listes = { signal: tr.signaux, fork: tr.forks, exec: tr.execs, fin: tr.fins, eof: tr.eofs, sigpipe: tr.sigpipes, recolte: tr.recoltes, reparentage: tr.reparentages, erreur: tr.erreurs };
      var source = m.liste ? listes[m.liste] || [] : tr.evenements;
      var k = source.findIndex(function (e) { return Object.keys(m).every(function (c) { return c === 'liste' || String(e[c]) === String(m[c]); }); });
      pos[id] = k < 0 ? null : (m.liste ? (source[k].t * 10000 + k) : k);
    });
    return Object.keys(pos).filter(function (id) { return pos[id] !== null; }).sort(function (a, b) { return pos[a] - pos[b]; }).concat(Object.keys(pos).filter(function (id) { return pos[id] === null; }).map(function (id) { return '?' + id; }));
  };
  LS.exercise.verifierPreuve = function (ex) {
    var p = ex && ex.preuve_moteur;
    if (!p) return [];
    var cle = Object.keys(p).find(function (k) { return has(REG.preuves, k); });
    if (!cle) return ['preuve_moteur : aucune sorte de preuve connue parmi ' + Object.keys(p).join(', ') + ' (connues : ' + Object.keys(REG.preuves).join(', ') + ')'];
    var ordre;
    try { ordre = REG.preuves[cle](ex); } catch (e) { return ['preuve_moteur : calcul impossible : ' + e.message]; }
    var manque = ordre.filter(function (x) { return /^\?/.test(x); });
    if (manque.length) return ['preuve_moteur : événement introuvable dans la frise du moteur pour ' + manque.map(function (x) { return x.slice(1); }).join(', ')];
    var sol = arr(ex.solution).map(String);
    if (JSON.stringify(ordre) !== JSON.stringify(sol)) return ['preuve_moteur : le moteur donne l\'ordre ' + ordre.join(' → ') + ', la solution dit ' + sol.join(' → ')];
    return [];
  };
  /* Valeurs affichées dans les figures d'un exercice (jamais la réponse) : visuel.grille. */
  LS.exercise.valeursAffichees = function (ex) {
    var out = [];
    var v = ex && ex.visuel;
    if (v && v.grille !== undefined) out.push(String(v.grille));
    return out;
  };

  /* ---- Contrôles d'auteur (check_labo) ---- */
  var CLES_OBJECTIFS = {
    acces: ['acteur', 'chemin'], 'cree-avec': ['acteur', 'chemin'], 'identite-exec': ['acteur', 'chemin', 'euid'], 'mode-max': ['chemin', 'masque'],
    'resout-vers': ['chemin', 'cible'], espace: ['point', 'libre_min'], inodes: ['point', 'libres_min'], inchange: [],
    etat: ['pid', 'attendu'], parent: ['pid', 'attendu'], 'issue-signal': ['pid', 'signal', 'attendu'], statut: ['attendu'], 'aucun-zombie': [],
    eof: ['pid'], sigpipe: ['pid'], descripteur: ['fd'], 'ressource-liberee': [], 'fichier-contient': ['chemin'], terminal: [], pipestatus: ['attendu']
  };
  function modesNonCites(o, chemin, out) {
    if (Array.isArray(o)) o.forEach(function (x, i) { modesNonCites(x, chemin + '[' + i + ']', out); });
    else if (isObj(o)) Object.keys(o).forEach(function (k) {
      var v = o[k];
      if (/^(mode|umask|masque|avec|sans|mode_demande|demande|octal|grille)$/.test(k) && typeof v === 'number') out.push(chemin + '.' + k + ' : mode écrit sans guillemets (' + v + ') ; YAML le lit comme un nombre, écrire « "' + ('000' + v).slice(-4) + '" »');
      else modesNonCites(v, chemin + '.' + k, out);
    });
  }
  LS.exercise.verifierModule = function (mod) {
    var err = [];
    arr(mod && mod.exercices).forEach(function (ex, n) {
      var w = 'exercice ' + (n + 1) + ' (' + (ex && ex.id) + ')';
      if (!ex || !TYPES[ex.type]) { err.push(w + ' : type inconnu du moteur Linux : ' + (ex && ex.type) + ' (connus : ' + Object.keys(TYPES).join(', ') + ')'); return; }
      modesNonCites(ex, w, err);
      var ids = {};
      champsDe(ex).forEach(function (c) {
        if (!c.id) err.push(w + ' : un champ sans id');
        if (ids[c.id]) err.push(w + ' : champ en double ' + c.id);
        ids[c.id] = true;
        if (!QUESTIONS[c.question]) err.push(w + ' : champ ' + c.id + ' : question inconnue ' + c.question);
      });
      if (ex.type === 'calcul' && !champsDe(ex).length) err.push(w + ' : un calcul a au moins un champ');
      arr(ex.objectifs).forEach(function (o, i) {
        var t = ex.type === 'redirections' && o.type === 'statut' ? 'shell-statut' : ex.type === 'redirections' && o.type === 'descripteur' ? 'shell-descripteur' : o.type;
        if (!GOALS[t]) { err.push(w + ' : objectif ' + (i + 1) + ' : type inconnu ' + o.type); return; }
        arr(CLES_OBJECTIFS[o.type]).forEach(function (k) { if (o[k] === undefined && !(k === 'chemin' && o.chemins)) err.push(w + ' : objectif ' + (o.id || i + 1) + ' (' + o.type + ') : champ « ' + k + ' » manquant'); });
      });
      if (['arbre-fs', 'processus', 'redirections', 'panne'].indexOf(ex.type) >= 0 && !arr(ex.objectifs).length && !champsDe(ex).length) err.push(w + ' : ni objectif ni champ à remplir');
      if (ex.type === 'panne') {
        if (!ex.outils || !arr(ex.outils).length) err.push(w + ' : une panne déclare ses « outils »');
        arr(ex.outils).forEach(function (o) { var connu = Object.keys(TERM).some(function (k) { var t = TERM[k]; try { return t.outil([k]) === o || t.outil([k, '-i']) === o || t.outil([k, '/proc/1/status']) === o; } catch (e) { return false; } }); if (!connu) err.push(w + ' : outil inconnu du terminal : ' + o); });
        if (!ex.diagnostic || !arr(ex.diagnostic.objets).length || !arr(ex.diagnostic.causes).length) err.push(w + ' : une panne déclare diagnostic.objets et diagnostic.causes');
        if (!ex.indices) err.push(w + ' : les indices sont obligatoires pour une panne');
        var sd = ex.solution && ex.solution.diagnostic;
        if (sd && ex.diagnostic) {
          if (arr(ex.diagnostic.objets).map(String).indexOf(String(sd.objet)) < 0) err.push(w + ' : solution.diagnostic.objet absent de diagnostic.objets');
          if (!arr(ex.diagnostic.causes).some(function (c) { return String(isObj(c) ? c.id : c) === String(sd.cause); })) err.push(w + ' : solution.diagnostic.cause absente de diagnostic.causes');
        }
      }
      if (ex.type === 'ordre') {
        var el = arr(ex.elements).map(function (e) { return String(isObj(e) ? e.id : e); });
        var sol = arr(ex.solution).map(String);
        if (ex.solution !== undefined && (sol.length !== el.length || sol.slice().sort().join('|') !== el.slice().sort().join('|'))) err.push(w + ' : la solution ne reprend pas exactement les éléments');
        if (ex.solution !== undefined && JSON.stringify(sol) === JSON.stringify(el)) err.push(w + ' : les éléments sont déjà affichés dans l\'ordre de la solution');
        LS.exercise.verifierPreuve(ex).forEach(function (e) { err.push(w + ' : ' + e); });
      }
      var aff = LS.exercise.valeursAffichees(ex);
      if (aff.length && ex.solution !== undefined) {
        var feuilles = [];
        (function f(o) { if (Array.isArray(o)) o.forEach(f); else if (isObj(o)) Object.keys(o).forEach(function (k) { f(o[k]); }); else if (o !== null && o !== undefined) feuilles.push(String(o)); })(ex.solution);
        aff.forEach(function (a) {
          var am = Mode.lire(a);
          if (feuilles.some(function (s) { return s.trim().toLowerCase() === a.trim().toLowerCase() || (!isNaN(am) && Mode.lire(s) === am); })) err.push(w + ' : la figure (visuel.grille) montre une valeur de la solution');
        });
      }
      var etat = ex.type === 'processus' ? { depart: ex.depart, programme: ex.programme } : ex.type === 'redirections' ? {} : ex.type === 'panne' ? { systeme: ex.machine && ex.machine.systeme } : ex.systeme ? { systeme: ex.systeme } : null;
      if (etat) LS.lint(etat).filter(function (d) { return d.gravite === 'erreur'; }).forEach(function (d) { err.push(w + ' : état de départ incohérent : ' + d.code + ' ' + d.constat); });
    });
    return err;
  };

  /* ---- Enregistrement du cœur ----
   * Les registres (questions, objectifs, commandes, exercices) sont déjà remplis
   * directement par les parties précédentes ; ici on déclare le sous-système et son catalogue
   * de diagnostics, comme le fera tout sous-système ajouté. */
  LS.register({ nom: 'coeur', description: 'Fichiers, chemins, droits, identités, processus, signaux, descripteurs, redirections (M01 à M07)', diagnostics: DIAG_COEUR });


















  /* ==== DEBUT PARTIE H (lsim2 : systemd et démarrage) ==== */
  (function () {
  /* =======================================================================
   * H. SYSTEMD ET DÉMARRAGE (familles M10 à M12) — sous-système « systemd »
   * =======================================================================
   * Ajouté par LinuxSim.register (ENGINE.md, section 15), sans toucher au cœur. Modélise le
   * gestionnaire systemd 257 (unités service, socket, timer, target, mount, device), journald et
   * la séquence de démarrage (firmware, chargeur, noyau, initramfs, PID 1, cibles), sur les
   * fichiers de la machine (« sys ») : les fichiers d'unité, drop-ins, fstab, sysctl.d,
   * modules-load.d et /etc/default/grub sont de vrais fichiers de l'arbre, que la console du cœur
   * (rm, ln, mkdir…) peut modifier. Sources : pages de systemd 257 sur freedesktop.org
   * (systemd.unit(5), systemd.service(5), systemd.socket(5), systemd.timer(5), systemd.mount(5),
   * systemd.special(7), systemd-system.conf(5), journald.conf(5), systemd-fstab-generator(8),
   * systemd-modules-load.service(8), systemd-sysctl.service(8), sysctl.d(5), bootup(7)), code
   * de systemd 257 (src/core/job.c, transaction.c, service.c, timer.c, mount.c) et relevés
   * faits le 2026-12-04 dans la VM de labo (Debian 13, systemd 257.13, noyau 6.12), marqués
   * « VM ». */
  var SDM = LS.systemd = {};

  /* ---- H.1 Constantes ----
   * Valeurs par défaut du gestionnaire : VM, `systemctl show -p DefaultTimeoutStartUSec,
   * DefaultTimeoutStopUSec, DefaultRestartUSec, DefaultStartLimitIntervalUSec,
   * DefaultStartLimitBurst, DefaultDeviceTimeoutUSec` → 1min 30s, 1min 30s, 100ms, 10s, 5,
   * 1min 30s (systemd-system.conf(5)). Le temps du moteur est en millisecondes entières. */
  var SD_DEFAUTS = { TimeoutStartSec: 90000, TimeoutStopSec: 90000, RestartSec: 100, StartLimitIntervalSec: 10000, StartLimitBurst: 5, DeviceTimeoutSec: 90000 };
  SDM.DEFAUTS = SD_DEFAUTS;
  /* Chemin de recherche des unités du gestionnaire système, du plus prioritaire au moins
   * prioritaire (systemd.unit(5), « Unit File Load Path », table 1, réduite aux répertoires
   * qu'un administrateur écrit ; VM : /lib est un lien vers /usr/lib, fusion de /usr). */
  var SD_REPERTOIRES = ['/etc/systemd/system', '/run/systemd/system', '/usr/local/lib/systemd/system', '/usr/lib/systemd/system'];
  SDM.REPERTOIRES = SD_REPERTOIRES;
  var SD_GENERATEUR = '/run/systemd/generator';
  /* Directives retenues (linux-labo-programme.md §3.6) ; les autres sont signalées par le lint
   * comme le fait systemd-analyze verify (VM : « Unknown key 'Foo' in section [Unit], ignoring. »). */
  var SD_DIRECTIVES = {
    Unit: ['Description', 'Documentation', 'Wants', 'Requires', 'Requisite', 'BindsTo', 'PartOf', 'Conflicts', 'After', 'Before', 'OnFailure', 'OnFailureJobMode', 'StartLimitIntervalSec', 'StartLimitBurst', 'ConditionPathExists', 'DefaultDependencies', 'AllowIsolate', 'IgnoreOnIsolate', 'RequiresMountsFor', 'Upholds', 'SourcePath'],
    Service: ['Type', 'ExecStart', 'ExecStartPre', 'ExecStartPost', 'ExecStop', 'ExecReload', 'Restart', 'RestartSec', 'RemainAfterExit', 'TimeoutStartSec', 'TimeoutStopSec', 'TimeoutSec', 'User', 'Group', 'Environment', 'EnvironmentFile', 'WorkingDirectory', 'KillMode', 'MemoryMax', 'TasksMax', 'CPUQuota', 'StandardOutput', 'StandardError', 'StandardInput', 'NotifyAccess', 'PIDFile'],
    Socket: ['ListenStream', 'ListenDatagram', 'Accept', 'Service', 'BindIPv6Only'],
    Timer: ['OnCalendar', 'OnBootSec', 'OnStartupSec', 'OnActiveSec', 'OnUnitActiveSec', 'OnUnitInactiveSec', 'Persistent', 'Unit', 'AccuracySec', 'RandomizedDelaySec'],
    Mount: ['What', 'Where', 'Type', 'Options', 'TimeoutSec'],
    Install: ['WantedBy', 'RequiredBy', 'Alias', 'Also', 'UpheldBy'],
    Journal: ['Storage', 'SystemMaxUse', 'RuntimeMaxUse', 'MaxRetentionSec', 'Compress', 'ForwardToSyslog']
  };
  /* Directives de liste : chaque affectation s'ajoute, une affectation vide remet la liste à
   * zéro (systemd.unit(5) : « if the empty string is assigned to this option, the list is
   * reset » ; systemd.service(5), ExecStart= : « If the empty string is assigned to this option,
   * the list of commands to start is reset »). */
  var SD_LISTES = ['Documentation', 'Wants', 'Requires', 'Requisite', 'BindsTo', 'PartOf', 'Conflicts', 'After', 'Before', 'OnFailure', 'Upholds', 'RequiresMountsFor', 'ConditionPathExists',
    'ExecStart', 'ExecStartPre', 'ExecStartPost', 'ExecStop', 'ExecReload', 'Environment', 'EnvironmentFile', 'ListenStream', 'ListenDatagram',
    'OnCalendar', 'OnBootSec', 'OnStartupSec', 'OnActiveSec', 'OnUnitActiveSec', 'OnUnitInactiveSec', 'WantedBy', 'RequiredBy', 'Alias', 'Also', 'UpheldBy'];
  var SD_DEPENDANCES = ['Wants', 'Requires', 'Requisite', 'BindsTo', 'PartOf', 'Conflicts', 'After', 'Before', 'OnFailure', 'Upholds'];
  var SD_TYPES_SERVICE = ['simple', 'exec', 'forking', 'oneshot', 'notify', 'notify-reload', 'dbus', 'idle'];
  var SD_RESTART = ['no', 'always', 'on-success', 'on-failure', 'on-abnormal', 'on-abort', 'on-watchdog'];
  /* Noms des codes de sortie affichés par systemd (« status=1/FAILURE », « 203/EXEC »,
   * « 217/USER » : VM ; table de systemd.exec(5), « Process Exit Codes »). */
  var SD_STATUTS = { 0: 'SUCCESS', 1: 'FAILURE', 2: 'INVALIDARGUMENT', 3: 'NOTIMPLEMENTED', 4: 'NOPERMISSION', 5: 'NOTINSTALLED', 6: 'NOTCONFIGURED', 7: 'NOTRUNNING', 200: 'CHDIR', 203: 'EXEC', 216: 'GROUP', 217: 'USER' };
  /* Signaux qui comptent comme une fin propre (systemd.service(5), SuccessExitStatus= :
   * « SIGHUP, SIGINT, SIGTERM, and SIGPIPE » pour le code « success »). */
  var SD_SIGNAUX_PROPRES = ['SIGHUP', 'SIGINT', 'SIGTERM', 'SIGPIPE'];
  /* Priorités syslog (journalctl(1), -p) ; celles des messages de systemd relevées dans la
   * VM (`journalctl -o json`) : « Started » 6, « Main process exited » 5, « Failed with
   * result » 4. */
  var SD_PRIORITES = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
  function prioNum(p) { if (p === undefined || p === null) return 6; if (/^\d$/.test(String(p))) return +p; var i = SD_PRIORITES.indexOf(String(p).toLowerCase()); return i < 0 ? (String(p) === 'error' ? 3 : String(p) === 'warn' ? 4 : 6) : i; }

  /* ---- H.2 Fichiers de la machine (sans contrôle d'accès : c'est PID 1 qui lit) ---- */
  function sdInode(sys, chemin, suivre) {
    var r = FS.resoudre(sys, credRoot(), chemin, { suivre: !!suivre });
    return r.ok ? sys.inodes[r.ino] : null;
  }
  function sdContenu(sys, chemin) { var i = sdInode(sys, chemin, true); return i && i.type === 'f' ? String(i.contenu || '') : null; }
  function sdExiste(sys, chemin) { return !!sdInode(sys, chemin, false); }
  function sdLister(sys, chemin) {
    var i = sdInode(sys, chemin, true);
    return i && i.type === 'd' ? Object.keys(i.entrees).sort() : [];
  }
  function sdEcrire(sys, chemin, contenu) {
    var parts = decouper(normaliser(chemin)), nom = parts.pop();
    var dir = creerChemin(sys, parts, null, false);
    var d = sys.inodes[dir];
    var ex = d.entrees[nom] !== undefined ? sys.inodes[d.entrees[nom]] : null;
    if (ex && ex.type === 'f') { ex.contenu = String(contenu); ex.taille = ex.contenu.length; return; }
    if (ex) delete d.entrees[nom];
    var ino = nouvelInode(sys, { type: 'f', mode: Mode.lire('0644'), uid: 0, gid: 0, dev: d.dev, contenu: String(contenu), taille: String(contenu).length });
    d.entrees[nom] = ino;
  }
  function sdLien(sys, chemin, cible) {
    var parts = decouper(normaliser(chemin)), nom = parts.pop();
    var dir = creerChemin(sys, parts, null, false);
    var d = sys.inodes[dir];
    if (d.entrees[nom] !== undefined) delete d.entrees[nom];
    d.entrees[nom] = nouvelInode(sys, { type: 'l', mode: Mode.lire('0777'), uid: 0, gid: 0, dev: d.dev, cible: cible, taille: String(cible).length });
  }
  function sdMkdir(sys, chemin) { creerChemin(sys, decouper(normaliser(chemin)), null, false); }
  function sdSupprimer(sys, chemin) {
    var parts = decouper(normaliser(chemin)), nom = parts.pop();
    var dirI = sdInode(sys, joindre(parts), true);
    if (!dirI || dirI.type !== 'd' || dirI.entrees[nom] === undefined) return false;
    var ino = dirI.entrees[nom];
    delete dirI.entrees[nom];
    if (sys.inodes[ino] && sys.inodes[ino].type === 'd') dirI.nlink--;
    return true;
  }
  /* Vide /run : tmpfs, recréé vide à chaque démarrage (file-hierarchy(7), « /run … flushed at
   * boot ») ; les drop-ins posés par `systemctl edit --runtime` disparaissent avec lui. */
  function sdViderRun(sys) {
    var run = sdInode(sys, '/run', true);
    if (run && run.type === 'd') Object.keys(run.entrees).forEach(function (n) { if (n !== 'systemd') delete run.entrees[n]; });
    var rs = sdInode(sys, '/run/systemd', true);
    if (rs && rs.type === 'd') Object.keys(rs.entrees).forEach(function (n) { delete rs.entrees[n]; });
  }

  /* ---- H.3 Lecture d'un fichier d'unité (format INI de systemd.syntax(7)) ----
   * Sections « [Nom] », lignes « Clé=Valeur » (espaces autour du « = » ignorés), commentaires
   * « # » et « ; », continuation par une barre oblique inverse en fin de ligne. */
  function analyserUnite(texte) {
    var lignes = String(texte || '').split('\n'), out = { affectations: [], sections: [], erreurs: [] };
    var section = null;
    for (var i = 0; i < lignes.length; i++) {
      var n = i + 1, l = lignes[i].replace(/\r$/, '');
      while (/\\$/.test(l) && i + 1 < lignes.length) { l = l.slice(0, -1) + ' ' + lignes[++i].replace(/\r$/, '').trim(); }
      var t = l.trim();
      if (!t || t[0] === '#' || t[0] === ';') continue;
      var ms = /^\[([^\]]+)\]$/.exec(t);
      if (ms) { section = ms[1]; out.sections.push({ nom: section, ligne: n }); continue; }
      var eq = t.indexOf('=');
      if (eq <= 0) { out.erreurs.push({ ligne: n, texte: 'Missing \'=\', ignoring line.' }); continue; }
      if (!section) { out.erreurs.push({ ligne: n, texte: 'Assignment outside of section. Ignoring.' }); continue; }
      out.affectations.push({ section: section, cle: t.slice(0, eq).trim(), valeur: t.slice(eq + 1).trim(), ligne: n, ligneSection: out.sections[out.sections.length - 1].ligne });
    }
    return out;
  }
  SDM.analyser = analyserUnite;
  SDM.ecrire = sdEcrire;

  function typeUnite(nom) { var m = /\.([a-z]+)$/.exec(nom); return m ? m[1] : ''; }
  function baseUnite(nom) { return String(nom).replace(/\.[a-z]+$/, ''); }
  function estGabarit(nom) { return /@\.[a-z]+$/.test(nom); }
  function gabaritDe(nom) { var m = /^([^@]+@).*(\.[a-z]+)$/.exec(nom); return m ? m[1] + m[2] : null; }
  function instanceDe(nom) { var m = /^[^@]+@(.*)\.[a-z]+$/.exec(nom); return m ? m[1] : ''; }
  function nomUniteValide(nom) { return /^[A-Za-z0-9:_.\\@-]+\.(service|socket|timer|target|mount|device|slice|scope|path|swap|automount)$/.test(nom); }
  /* Nom d'unité d'un chemin (systemd-escape --path, systemd.unit(5), « String Escaping ») :
   * « / » → « -.mount », « /srv/data » → « srv-data.mount », « - » échappé en « \x2d ». */
  function echapperChemin(chemin) {
    var p = normaliser(chemin);
    if (p === '/') return '-';
    return decouper(p).map(function (c) { return c.replace(/[^A-Za-z0-9:_.]/g, function (ch) { return '\\x' + ('0' + ch.charCodeAt(0).toString(16)).slice(-2); }).replace(/^\./, '\\x2e'); }).join('-');
  }
  SDM.echapperChemin = echapperChemin;
  function deviceDe(quoi) {
    var m = /^(UUID|LABEL|PARTUUID)=(.+)$/.exec(String(quoi));
    var chemin = m ? '/dev/disk/by-' + m[1].toLowerCase() + '/' + m[2] : String(quoi);
    return { chemin: chemin, unite: echapperChemin(chemin) + '.device' };
  }

  /* Unités livrées par systemd et Debian, réduites aux directives qui comptent ici ; textes
   * relevés dans la VM (`systemctl cat local-fs.target emergency.target rescue.target
   * multi-user.target sysinit.target basic.target`) et systemd.special(7). Elles sont lues
   * comme si elles étaient dans /usr/lib/systemd/system, sauf si l'exercice en fournit une. */
  var SD_INTEGREES = {
    'default.target': null,
    'local-fs-pre.target': '[Unit]\nDescription=Preparation for Local File Systems\nDefaultDependencies=no\nConflicts=shutdown.target\n',
    'local-fs.target': '[Unit]\nDescription=Local File Systems\nDefaultDependencies=no\nAfter=local-fs-pre.target\nConflicts=shutdown.target\nOnFailure=emergency.target\nOnFailureJobMode=replace-irreversibly\n',
    'swap.target': '[Unit]\nDescription=Swaps\nDefaultDependencies=no\nConflicts=shutdown.target\n',
    'sysinit.target': '[Unit]\nDescription=System Initialization\nDefaultDependencies=no\nWants=local-fs.target swap.target systemd-modules-load.service systemd-sysctl.service systemd-journald.service\nAfter=local-fs.target swap.target systemd-modules-load.service systemd-sysctl.service systemd-journald.service\nConflicts=emergency.service emergency.target\nBefore=emergency.service emergency.target\n',
    'sockets.target': '[Unit]\nDescription=Socket Units\n',
    'timers.target': '[Unit]\nDescription=Timer Units\nDefaultDependencies=no\nConflicts=shutdown.target\n',
    'paths.target': '[Unit]\nDescription=Path Units\n',
    'slices.target': '[Unit]\nDescription=Slice Units\n',
    'basic.target': '[Unit]\nDescription=Basic System\nRequires=sysinit.target\nWants=sockets.target timers.target paths.target slices.target\nAfter=sysinit.target sockets.target paths.target slices.target\n',
    'network.target': '[Unit]\nDescription=Network\n',
    'remote-fs-pre.target': '[Unit]\nDescription=Preparation for Remote File Systems\nDocumentation=man:systemd.special(7)\n',
    'remote-fs.target': '[Unit]\nDescription=Remote File Systems\nDocumentation=man:systemd.special(7)\nAfter=remote-fs-pre.target\nDefaultDependencies=no\nConflicts=shutdown.target\n\n[Install]\nWantedBy=multi-user.target\n',
    'network-online.target': '[Unit]\nDescription=Network is Online\nAfter=network.target\n',
    'time-set.target': '[Unit]\nDescription=System Time Set\nDefaultDependencies=no\n',
    'getty.target': '[Unit]\nDescription=Login Prompts\n',
    'multi-user.target': '[Unit]\nDescription=Multi-User System\nRequires=basic.target\nConflicts=rescue.service rescue.target\nAfter=basic.target rescue.service rescue.target\nAllowIsolate=yes\n',
    'graphical.target': '[Unit]\nDescription=Graphical Interface\nRequires=multi-user.target\nConflicts=rescue.service rescue.target\nAfter=multi-user.target rescue.service rescue.target\nAllowIsolate=yes\n',
    'rescue.target': '[Unit]\nDescription=Rescue Mode\nRequires=sysinit.target rescue.service\nAfter=sysinit.target rescue.service\nAllowIsolate=yes\n',
    'emergency.target': '[Unit]\nDescription=Emergency Mode\nRequires=emergency.service\nAfter=emergency.service\nAllowIsolate=yes\n',
    'shutdown.target': '[Unit]\nDescription=System Shutdown\nDefaultDependencies=no\n',
    'rescue.service': '[Unit]\nDescription=Rescue Shell\nDefaultDependencies=no\nConflicts=shutdown.target\nAfter=sysinit.target\nBefore=shutdown.target\n[Service]\nType=idle\nExecStart=/usr/lib/systemd/systemd-sulogin-shell rescue\n',
    'emergency.service': '[Unit]\nDescription=Emergency Shell\nDefaultDependencies=no\nConflicts=shutdown.target\nBefore=shutdown.target\n[Service]\nType=idle\nExecStart=/usr/lib/systemd/systemd-sulogin-shell emergency\n',
    'systemd-journald.service': '[Unit]\nDescription=Journal Service\nDefaultDependencies=no\nIgnoreOnIsolate=yes\n[Service]\nType=notify\nExecStart=/usr/lib/systemd/systemd-journald\n',
    'systemd-modules-load.service': '[Unit]\nDescription=Load Kernel Modules\nDefaultDependencies=no\nConflicts=shutdown.target\nBefore=sysinit.target shutdown.target\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/lib/systemd/systemd-modules-load\n',
    'systemd-sysctl.service': '[Unit]\nDescription=Apply Kernel Variables\nDefaultDependencies=no\nConflicts=shutdown.target\nAfter=systemd-modules-load.service\nBefore=sysinit.target shutdown.target\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/usr/lib/systemd/systemd-sysctl\n',
    'system.slice': '[Unit]\nDescription=System Slice\nDefaultDependencies=no\n',
    '-.slice': '[Unit]\nDescription=Root Slice\nDefaultDependencies=no\n'
  };
  /* Programmes internes : ce que font les binaires des unités intégrées (le moteur les
   * exécute lui-même, voir H.11). */
  var SD_PROGRAMMES_INTERNES = ['/usr/lib/systemd/systemd-sulogin-shell', '/usr/lib/systemd/systemd-journald', '/usr/lib/systemd/systemd-modules-load', '/usr/lib/systemd/systemd-sysctl'];

  /* ---- H.4 Chargement d'une unité ----
   * Fichier principal : le premier trouvé dans l'ordre du chemin de recherche ; un lien vers
   * /dev/null masque l'unité (systemd.unit(5) et systemctl(1), mask). Drop-ins : les fichiers
   * « *.conf » des répertoires « <unité>.d/ » de tous les répertoires du chemin (et de
   * « <gabarit>.d/ » pour une instance) ; un même nom de fichier dans un répertoire plus
   * prioritaire cache les autres ; tous sont appliqués par ordre lexical de leur nom, après le
   * fichier principal (systemd.unit(5) : « drop-in files … are sorted by their filename and
   * parsed in that order … files in /etc/ override files with the same name in /run/ and
   * /usr/lib/ »). Les répertoires « <unité>.wants/ » et « .requires/ » ajoutent des Wants= et
   * Requires= (créés par `systemctl enable`). */
  function chargerDepuisDisque(st, nom, cheminForce) {
    var sys = st.sys, u = { nom: nom, type: typeUnite(nom), etatChargement: 'loaded', fichier: null, dropins: [], erreurs: [], affectations: [], liens: { Wants: [], Requires: [] } };
    var principal = null, masque = null;
    if (cheminForce) { var tf = sdContenu(sys, cheminForce); if (tf !== null) principal = { chemin: cheminForce, texte: tf }; }
    var candidats = cheminForce ? [] : [nom];
    var gab = gabaritDe(nom);
    if (gab && !cheminForce) candidats.push(gab);
    for (var k = 0; k < candidats.length && !principal && !masque; k++) {
      for (var i = 0; i < SD_REPERTOIRES.length; i++) {
        var ch = SD_REPERTOIRES[i] + '/' + candidats[k];
        var ino = sdInode(sys, ch, false);
        if (!ino) continue;
        if (ino.type === 'l' && (ino.cible === '/dev/null')) { masque = ch; break; }
        var lu = sdContenu(sys, ch);
        if (lu === null) continue;
        principal = { chemin: ch, texte: lu, cible: ino.type === 'l' ? ino.cible : null };
        break;
      }
    }
    if (!principal && !masque && st.generes[nom]) principal = { chemin: SD_GENERATEUR + '/' + nom, texte: st.generes[nom] };
    if (!principal && !masque && has(SD_INTEGREES, nom) && SD_INTEGREES[nom]) principal = { chemin: '/usr/lib/systemd/system/' + nom, texte: SD_INTEGREES[nom], integree: true };
    /* Une unité device n'a pas de fichier : systemd la crée à la demande, chargée, et son job de
     * démarrage attend que udev annonce le périphérique (systemd.device(5)). */
    if (!principal && !masque && typeUnite(nom) === 'device') principal = { chemin: '', texte: '', integree: true };
    if (masque) { u.etatChargement = 'masked'; u.fichier = masque; u.masque = true; }
    /* Drop-ins */
    var vus = {}, dropins = [];
    var dirsDrop = [nom + '.d'].concat(gab ? [gab + '.d'] : []);
    SD_REPERTOIRES.concat([SD_GENERATEUR]).forEach(function (rep) {
      dirsDrop.forEach(function (dd) {
        sdLister(sys, rep + '/' + dd).forEach(function (f) {
          if (!/\.conf$/.test(f) || vus[f]) return;
          vus[f] = true;
          var chf = rep + '/' + dd + '/' + f;
          var ino = sdInode(sys, chf, false);
          if (ino && ino.type === 'l' && ino.cible === '/dev/null') return;
          var t = sdContenu(sys, chf);
          if (t !== null) dropins.push({ nom: f, chemin: chf, texte: t });
        });
      });
    });
    dropins.sort(function (a, b) { return a.nom < b.nom ? -1 : a.nom > b.nom ? 1 : 0; });
    /* Liens .wants / .requires (tous les répertoires) */
    SD_REPERTOIRES.concat([SD_GENERATEUR]).forEach(function (rep) {
      ['wants', 'requires'].forEach(function (s) {
        sdLister(sys, rep + '/' + nom + '.' + s).forEach(function (f) { var l = u.liens[s === 'wants' ? 'Wants' : 'Requires']; if (l.indexOf(f) < 0) l.push(f); });
      });
    });
    (st.liensGeneres[nom] || { Wants: [], Requires: [] }).Wants.forEach(function (f) { if (u.liens.Wants.indexOf(f) < 0) u.liens.Wants.push(f); });
    (st.liensGeneres[nom] || { Wants: [], Requires: [] }).Requires.forEach(function (f) { if (u.liens.Requires.indexOf(f) < 0) u.liens.Requires.push(f); });
    if (!principal && !masque && !dropins.length) { u.etatChargement = 'not-found'; return finaliserUnite(st, u); }
    if (masque) return finaliserUnite(st, u);
    if (principal) {
      u.fichier = principal.chemin; u.integree = !!principal.integree;
      var a = analyserUnite(principal.texte);
      a.affectations.forEach(function (x) { x.fichier = principal.chemin; u.affectations.push(x); });
      a.erreurs.forEach(function (e) { u.erreurs.push({ fichier: principal.chemin, ligne: e.ligne, texte: e.texte }); });
    } else u.etatChargement = 'not-found';
    dropins.forEach(function (d) {
      u.dropins.push(d.chemin);
      var a2 = analyserUnite(d.texte);
      a2.affectations.forEach(function (x) { x.fichier = d.chemin; u.affectations.push(x); });
      a2.erreurs.forEach(function (e) { u.erreurs.push({ fichier: d.chemin, ligne: e.ligne, texte: e.texte }); });
    });
    u.instance = instanceDe(nom);
    return finaliserUnite(st, u);
  }
  /* Empreinte de ce qui est sur le disque pour une unité : sert à repérer qu'un fichier a
   * changé depuis le dernier chargement (systemctl(1) : « Warning: The unit file, source
   * configuration file or drop-ins of … changed on disk. Run 'systemctl daemon-reload' »). */
  function empreinteDisque(st, nom) {
    var sys = st.sys, morceaux = [];
    var gab = gabaritDe(nom);
    [nom].concat(gab ? [gab] : []).forEach(function (n) {
      SD_REPERTOIRES.forEach(function (rep) {
        var ino = sdInode(sys, rep + '/' + n, false);
        if (ino) morceaux.push(rep + '/' + n + '|' + (ino.type === 'l' ? '->' + ino.cible : (sdContenu(sys, rep + '/' + n) || '')));
        sdLister(sys, rep + '/' + n + '.d').forEach(function (f) { morceaux.push(rep + '/' + n + '.d/' + f + '|' + (sdContenu(sys, rep + '/' + n + '.d/' + f) || '')); });
      });
    });
    return morceaux.join('\n');
  }

  /* Valeur effective de chaque directive, avec le fichier et la ligne qui la donnent. */
  function finaliserUnite(st, u) {
    var eff = {}, src = {}, srcDep = {}, sectionsVues = {};
    u.affectations.forEach(function (a) {
      var connu = SD_DIRECTIVES[a.section] && SD_DIRECTIVES[a.section].indexOf(a.cle) >= 0;
      if (!connu) {
        if (/^X-/.test(a.cle) || /^X-/.test(a.section)) return;
        /* Section inconnue : signalée une fois, à la ligne de son en-tête (VM : « v1.service:10:
         * Unknown section 'Bar'. Ignoring. », 10 étant la ligne de « [Bar] »). */
        if (!SD_DIRECTIVES[a.section]) { var cs = a.fichier + '|' + a.section + '|' + a.ligneSection; if (sectionsVues[cs]) return; sectionsVues[cs] = true; u.erreurs.push({ fichier: a.fichier, ligne: a.ligneSection || a.ligne, inconnue: true, directive: a.cle, section: a.section, texte: 'Unknown section \'' + a.section + '\'. Ignoring.' }); return; }
        u.erreurs.push({ fichier: a.fichier, ligne: a.ligne, inconnue: true, directive: a.cle, section: a.section, texte: 'Unknown key \'' + a.cle + '\' in section [' + a.section + '], ignoring.' });
        return;
      }
      /* Durées illisibles : ignorées avec un avertissement (VM : « Failed to parse
       * TimeoutStartSec= parameter, ignoring: abc »). */
      if (['TimeoutStartSec', 'TimeoutStopSec', 'TimeoutSec', 'RestartSec', 'StartLimitIntervalSec'].indexOf(a.cle) >= 0 && a.valeur !== '' && lireDuree(a.valeur, null) === null) {
        u.erreurs.push({ fichier: a.fichier, ligne: a.ligne, directive: a.cle, texte: 'Failed to parse ' + a.cle + '= parameter, ignoring: ' + a.valeur });
        return;
      }
      var k = a.cle;
      if (SD_LISTES.indexOf(k) >= 0) {
        if (a.valeur === '') { eff[k] = []; src[k] = [{ fichier: a.fichier, ligne: a.ligne, valeur: '', remise: true }]; if (srcDep[k]) srcDep[k] = {}; return; }
        eff[k] = (eff[k] || []);
        src[k] = (src[k] || []);
        if (SD_DEPENDANCES.indexOf(k) >= 0 || ['WantedBy', 'RequiredBy', 'Alias', 'Also', 'UpheldBy', 'ListenStream', 'ListenDatagram'].indexOf(k) >= 0) {
          a.valeur.split(/\s+/).filter(Boolean).forEach(function (n) {
            if (eff[k].indexOf(n) < 0) eff[k].push(n);
            srcDep[k] = srcDep[k] || {}; srcDep[k][n] = { fichier: a.fichier, ligne: a.ligne };
          });
        } else eff[k].push(a.valeur);
        src[k].push({ fichier: a.fichier, ligne: a.ligne, valeur: a.valeur });
      } else {
        eff[k] = a.valeur; src[k] = [{ fichier: a.fichier, ligne: a.ligne, valeur: a.valeur }];
      }
    });
    if (eff.TimeoutSec !== undefined) { if (eff.TimeoutStartSec === undefined) eff.TimeoutStartSec = eff.TimeoutSec; if (eff.TimeoutStopSec === undefined) eff.TimeoutStopSec = eff.TimeoutSec; }
    u.eff = eff; u.src = src; u.srcDep = srcDep;
    u.description = eff.Description || (u.type === 'mount' && eff.Where ? eff.Where : u.nom);
    if (u.etatChargement !== 'loaded') return u;
    /* Contrôles faits au chargement (service.c, service_verify) : message relevé dans la VM. */
    if (u.type === 'service') {
      var nExec = arr(eff.ExecStart).length;
      /* Sans ExecStart=, Type= vaut oneshot par défaut (service_add_extras, systemd 257 ; VM :
       * « Type=oneshot » pour une unité qui n'a qu'ExecStop=). */
      var type = eff.Type || (nExec === 0 ? 'oneshot' : 'simple');
      if (SD_TYPES_SERVICE.indexOf(type) < 0) { u.erreurs.push({ fichier: (src.Type || [{}])[0].fichier, ligne: (src.Type || [{}])[0].ligne, directive: 'Type', texte: 'Failed to parse Type=' + type + ', ignoring: Invalid argument' }); type = 'simple'; }
      u.typeService = type;
      var n = arr(eff.ExecStart).length;
      /* service_verify (src/core/service.c, systemd 257), messages relevés dans la VM. */
      var restartSrc = (src.Restart || [{}])[0];
      if (n > 1 && type !== 'oneshot') { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'ExecStart', genre: 'plusieurs', texte: 'Service has more than one ExecStart= setting, which is only allowed for Type=oneshot services. Refusing.' }; }
      else if (n === 0 && !arr(eff.ExecStop).length && !u.integree) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'ExecStart', genre: 'aucun', texte: 'Service has no ExecStart=, ExecStop=, or SuccessAction=. Refusing.' }; }
      else if (n === 0 && type !== 'oneshot' && !u.integree) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'ExecStart', genre: 'aucun', texte: 'Service has no ExecStart= setting, which is only allowed for Type=oneshot services. Refusing.' }; }
      else if (n === 0 && !oui(eff.RemainAfterExit) && !u.integree) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'ExecStart', genre: 'aucun', texte: 'Service has no ExecStart= and no SuccessAction= settings and does not have RemainAfterExit=yes set. Refusing.' }; }
      else if (type === 'oneshot' && (eff.Restart === 'always' || eff.Restart === 'on-success')) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'Restart', genre: 'restart', fichier: restartSrc.fichier, ligne: restartSrc.ligne, texte: 'Service has Restart= set to either always or on-success, which isn\'t allowed for Type=oneshot services. Refusing.' }; }
      if (eff.Restart !== undefined && SD_RESTART.indexOf(eff.Restart) < 0) u.erreurs.push({ fichier: src.Restart[0].fichier, ligne: src.Restart[0].ligne, directive: 'Restart', texte: 'Failed to parse Restart=' + eff.Restart + ', ignoring: Invalid argument' });
    }
    if (u.type === 'timer') {
      /* Une expression de calendrier illisible est ignorée : elle ne compte pas comme
       * déclencheur (VM : « OnCalendar=lundi » → « Timer unit lacks value setting. Refusing. »). */
      var aDeclencheur = ['OnBootSec', 'OnStartupSec', 'OnActiveSec', 'OnUnitActiveSec', 'OnUnitInactiveSec'].some(function (k2) { return arr(eff[k2]).length; }) || arr(eff.OnCalendar).some(function (c) { return !!lireCalendrier(c); });
      arr(eff.OnCalendar).forEach(function (c, i) { if (!lireCalendrier(c)) u.erreurs.push({ fichier: src.OnCalendar[i] ? src.OnCalendar[i].fichier : u.fichier, ligne: src.OnCalendar[i] ? src.OnCalendar[i].ligne : 0, directive: 'OnCalendar', texte: 'Failed to parse calendar specification, ignoring: ' + c }); });
      if (!aDeclencheur) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'OnCalendar', texte: 'Timer unit lacks value setting. Refusing.' }; }
    }
    if (u.type === 'socket' && !arr(eff.ListenStream).length && !arr(eff.ListenDatagram).length) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'ListenStream', texte: 'Unit has no Listen setting (ListenStream=, ListenDatagram=, ListenFIFO=, ...). Refusing.' }; }
    /* socket_verify (src/core/socket.c) : Service= est refusé avec Accept=yes (VM : bad-setting,
     * « Explicit service configuration for accepting socket units not supported. Refusing. »). */
    else if (u.type === 'socket' && oui(eff.Accept) && eff.Service) { u.etatChargement = 'bad-setting'; u.mauvais = { directive: 'Service', texte: 'Explicit service configuration for accepting socket units not supported. Refusing.' }; }
    return u;
  }

  /* Durées de systemd.time(7) : « 30 », « 30s », « 100ms », « 2min », « 1h 30min », « infinity ». */
  function lireDuree(v, defautMs) {
    if (v === undefined || v === null || v === '') return defautMs;
    var s = String(v).trim();
    if (s === 'infinity') return Infinity;
    if (/^\d+$/.test(s)) return +s * 1000;
    var total = 0, re = /(\d+(?:\.\d+)?)\s*(us|usec|ms|msec|s|sec|second|seconds|m|min|minute|minutes|h|hr|hour|hours|d|day|days)/g, m, vu = false;
    while ((m = re.exec(s))) {
      vu = true;
      var n = parseFloat(m[1]), u = m[2];
      total += n * ({ us: 0.001, usec: 0.001, ms: 1, msec: 1, s: 1000, sec: 1000, second: 1000, seconds: 1000, m: 60000, min: 60000, minute: 60000, minutes: 60000, h: 3600000, hr: 3600000, hour: 3600000, hours: 3600000, d: 86400000, day: 86400000, days: 86400000 })[u];
    }
    return vu ? Math.round(total) : defautMs;
  }
  SDM.lireDuree = lireDuree;
  function texteDuree(ms) {
    if (ms === Infinity) return 'infinity';
    if (ms < 1000) return ms + 'ms';
    var s = Math.floor(ms / 1000), out = [];
    var h = Math.floor(s / 3600), mi = Math.floor((s % 3600) / 60), se = s % 60, r = ms % 1000;
    if (h) out.push(h + 'h'); if (mi) out.push(mi + 'min'); if (se || r) out.push(se + (r ? '.' + ('00' + r).slice(-3).replace(/0+$/, '') : '') + 's');
    return out.join(' ');
  }
  function oui(v) { return /^(1|yes|y|true|t|on)$/i.test(String(v === undefined ? '' : v).trim()); }

  /* Expressions de calendrier (systemd.time(7), « Calendar Events »), sous-ensemble : minutely,
   * hourly, daily, weekly, « [*-*-* ]HH:MM[:SS] », « *:MM[:SS] », « *:0/N ». Renvoie une
   * fonction prochain(murMs) -> instant strictement après (temps UTC, fuseau de la VM). */
  function lireCalendrier(expr) {
    var s = String(expr || '').trim().toLowerCase();
    var J = 86400000, H = 3600000, M = 60000;
    function apres(pas, decal) { return function (t) { return Math.floor((t - decal) / pas) * pas + decal + pas; }; }
    if (s === 'minutely') return apres(M, 0);
    if (s === 'hourly') return apres(H, 0);
    if (s === 'daily') return apres(J, 0);
    if (s === 'weekly') return apres(7 * J, 4 * J); /* lundi 00:00 : le 1970-01-05 était un lundi */
    var m = /^(?:\*-\*-\*\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (m && +m[1] < 24 && +m[2] < 60) return apres(J, +m[1] * H + +m[2] * M + (+m[3] || 0) * 1000);
    m = /^(?:\*-\*-\*\s+)?\*:(\d{2})(?::(\d{2}))?$/.exec(s);
    if (m && +m[1] < 60) return apres(H, +m[1] * M + (+m[2] || 0) * 1000);
    m = /^(?:\*-\*-\*\s+)?\*:0\/(\d{1,2})$/.exec(s);
    if (m && +m[1] > 0) return apres(+m[1] * M, 0);
    return null;
  }
  SDM.lireCalendrier = lireCalendrier;

  /* Chargement paresseux, comme le gestionnaire : une unité est lue au premier usage ; une
   * unité déjà chargée garde sa configuration jusqu'au prochain daemon-reload, même si ses
   * fichiers changent ; une unité « not-found » est relue à chaque usage (le cache des chemins
   * est rafraîchi quand un répertoire change : manager_unit_cache_should_retry_load, systemd
   * 257). */
  function charger(st, nom) {
    if (st.charge[nom] && st.charge[nom].etatChargement !== 'not-found' && !(modifieSurDisque(st, nom) && collectable(st, nom))) return st.charge[nom];
    var avant = st.charge[nom];
    var u = chargerDepuisDisque(st, nom);
    u.empreinte = empreinteDisque(st, nom);
    st.charge[nom] = u;
    /* Refus au chargement : journalisé par le gestionnaire (VM : « a.service: Service has no
     * ExecStart= … Refusing. »), une fois par chargement. */
    if (u.etatChargement === 'bad-setting' && u.mauvais && st.journal && !(avant && avant.etatChargement === 'bad-setting' && avant.empreinte === u.empreinte)) journaliser(st, { unite: nom, prio: 3, texte: nom + ': ' + u.mauvais.texte });
    return u;
  }
  SDM.charger = charger;
  /* Ramasse-miettes des unités (unit_may_gc et unit_gc_sweep, src/core/unit.c et manager.c,
   * systemd 257) : une unité inactive (pas en échec : CollectMode=inactive par défaut), sans job
   * et qu'aucune unité gardée ne référence par une dépendance est déchargée. Au prochain accès
   * (systemctl show, start…), elle est relue sur le disque : ses fichiers modifiés comptent sans
   * daemon-reload. VM (oracle sd05, 2026-12-04) : unité active ou en échec → ancienne
   * configuration et NeedDaemonReload=yes ; unité jamais démarrée, ou démarrée puis arrêtée →
   * nouvelle configuration, NeedDaemonReload=no. Le moteur ne recharge qu'une unité dont les
   * fichiers ont changé (sinon le rechargement ne change rien). */
  var SD_REFERENCES = ['Requires', 'Requisite', 'Wants', 'BindsTo', 'PartOf', 'Conflicts', 'Before', 'After', 'OnFailure'];
  function gardee(st, n) {
    var r = st.rt[n];
    if (st.jobs[n]) return true;
    return !!(r && r.actif !== 'inactive');
  }
  function collectable(st, nom) {
    var u = st.charge[nom];
    if (!u || u.integree || gardee(st, nom)) return false;
    /* Unités gardées, puis tout ce qu'elles référencent, de proche en proche. */
    var vus = {}, file = Object.keys(st.charge).filter(function (n) { return gardee(st, n); });
    while (file.length) {
      var n = file.shift();
      if (vus[n]) continue;
      vus[n] = true;
      var v = st.charge[n];
      if (!v || v.etatChargement !== 'loaded') continue;
      var refs = [];
      SD_REFERENCES.forEach(function (k) { refs = refs.concat(deps(st, v, k)); });
      if (v.type === 'socket') refs.push(serviceDeSocket(v));
      if (v.type === 'timer') refs.push(uniteDeTimer(v));
      for (var i = 0; i < refs.length; i++) {
        if (refs[i] === nom) return false;
        if (!vus[refs[i]]) file.push(refs[i]);
      }
    }
    return true;
  }
  /* Unité déchargée par le ramasse-miettes : son état d'exécution part avec elle (horodatages,
   * statut du processus, Result, NRestarts, compteur de la limite de démarrage). VM : un
   * oneshot fini et non référencé → « Active: inactive (dead) » sans « since », sans Process ;
   * sept démarrages de suite acceptés ; la même unité tirée par Wants= d'un service actif
   * garde tout et atteint la limite au sixième. */
  function ramassee(st, nom) { var r = st.rt[nom]; return !!(r && r.actif === 'inactive' && !st.jobs[nom] && collectable(st, nom)); }
  function modifieSurDisque(st, nom) { var u = st.charge[nom]; return !!(u && !u.integree && u.empreinte !== empreinteDisque(st, nom)); }
  SDM.modifieSurDisque = modifieSurDisque;

  /* ---- H.5 Graphe des dépendances, dépendances implicites ----
   * systemd.unit(5) et systemd.special(7), « Default Dependencies » : un service, une socket ou
   * un timer avec DefaultDependencies=yes (défaut) prend Requires= et After= sysinit.target,
   * After= basic.target (service), Conflicts= et Before= shutdown.target ; une socket prend
   * Before= sockets.target et Before= le service qu'elle déclenche (systemd.socket(5)) ; un
   * timer Before= timers.target et Before= son unité (systemd.timer(5)) ; une target complète
   * chacun de ses Wants= et Requires= par un After= (systemd.target(5)), sauf vers une unité en
   * DefaultDependencies=no. */
  function defautDeps(u) { return u.eff.DefaultDependencies === undefined ? true : oui(u.eff.DefaultDependencies); }
  function serviceDeSocket(u) {
    if (u.eff.Service) return u.eff.Service;
    return oui(u.eff.Accept) ? baseUnite(u.nom) + '@.service' : baseUnite(u.nom) + '.service';
  }
  function uniteDeTimer(u) { return u.eff.Unit || baseUnite(u.nom) + '.service'; }
  function deps(st, u, k) {
    if (!u) return [];
    var l = arr(u.eff[k]).slice();
    if (k === 'Wants') l = l.concat(u.liens.Wants);
    if (k === 'Requires') l = l.concat(u.liens.Requires);
    var dd = defautDeps(u);
    if (dd && ['service', 'socket', 'timer'].indexOf(u.type) >= 0) {
      if (k === 'Requires') l.push('sysinit.target');
      if (k === 'After') { l.push('sysinit.target'); if (u.type === 'service') l.push('basic.target'); if (u.type === 'timer') l.push('time-set.target'); }
      if (k === 'Conflicts' || k === 'Before') l.push('shutdown.target');
      if (k === 'Before' && u.type === 'socket') l.push('sockets.target');
      if (k === 'Before' && u.type === 'timer') l.push('timers.target');
    }
    if (dd && u.type === 'target' && (k === 'Conflicts' || k === 'Before')) l.push('shutdown.target');
    if (dd && u.type === 'target' && k === 'After') {
      deps(st, u, 'Wants').concat(deps(st, u, 'Requires')).forEach(function (n) { var v = charger(st, n); if (v.etatChargement === 'loaded' && defautDeps(v)) l.push(n); });
    }
    if (k === 'Before' && u.type === 'socket' && !oui(u.eff.Accept)) l.push(serviceDeSocket(u));
    if (k === 'Before' && u.type === 'timer') l.push(uniteDeTimer(u));
    if (u.type === 'mount' && u.eff.What && /^(\/dev\/|UUID=|LABEL=|PARTUUID=)/.test(u.eff.What)) {
      var dv = deviceDe(u.eff.What).unite;
      if (k === 'BindsTo' || k === 'After') l.push(dv);
    }
    var vus = {};
    return l.filter(function (n) { if (vus[n] || n === u.nom) return false; vus[n] = true; return true; });
  }
  SDM.deps = deps;
  /* a est-il ordonné avant b (b After=a ou a Before=b) ? */
  function ordonneAvant(st, a, b) {
    return deps(st, charger(st, b), 'After').indexOf(a) >= 0 || deps(st, charger(st, a), 'Before').indexOf(b) >= 0;
  }
  /* Unités chargées qui ont une dépendance de type k vers nom. */
  function inverses(st, nom, k) {
    return Object.keys(st.charge).filter(function (n) { var u = st.charge[n]; return u.etatChargement === 'loaded' && deps(st, u, k).indexOf(nom) >= 0; }).sort();
  }

  /* ---- H.6 État d'exécution, journal, frise ---- */
  function rt(st, nom) {
    if (!st.rt[nom]) st.rt[nom] = { actif: 'inactive', sous: 'dead', resultat: 'success', nRestarts: 0, lancements: [], historique: [], invocation: 0, pid: null };
    return st.rt[nom];
  }
  SDM.rt = rt;
  function mur(st) { return st.mur0 + st.t + st.horsTension; }
  var MOIS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var JOURS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function deux(n) { return ('0' + n).slice(-2); }
  function dateJournal(ms) { var d = new Date(ms); return MOIS[d.getUTCMonth()] + ' ' + deux(d.getUTCDate()) + ' ' + deux(d.getUTCHours()) + ':' + deux(d.getUTCMinutes()) + ':' + deux(d.getUTCSeconds()); }
  function dateStatus(ms) { var d = new Date(ms); return JOURS[d.getUTCDay()] + ' ' + d.getUTCFullYear() + '-' + deux(d.getUTCMonth() + 1) + '-' + deux(d.getUTCDate()) + ' ' + deux(d.getUTCHours()) + ':' + deux(d.getUTCMinutes()) + ':' + deux(d.getUTCSeconds()) + ' UTC'; }
  SDM.dateJournal = dateJournal;
  function journaliser(st, e) {
    var x = { t: st.t, mur: mur(st), boot: st.boot, unite: e.unite || null, ident: e.ident || 'systemd', pid: e.pid || 1, prio: e.prio === undefined ? 6 : e.prio, texte: e.texte, noyau: !!e.noyau };
    st.journal.push(x);
    return x;
  }
  function frise(st, e) { e.t = st.t; e.seq = ++st.seq; e.boot = st.boot; st.evenements.push(e); return e; }
  function desc(st, nom) { if (st.descInstances && st.descInstances[nom]) return st.descInstances[nom]; var u = charger(st, nom); return u.description; }
  function nomEtDesc(st, nom) { var d = desc(st, nom); return d && d !== nom ? nom + ' - ' + d : nom; }
  function setEtat(st, nom, actif, sous) {
    var r = rt(st, nom), avant = r.actif;
    r.actif = actif; r.sous = sous;
    r.historique.push({ t: st.t, boot: st.boot, actif: actif, sous: sous });
    if (actif === 'active' && avant !== 'active') { r.actifDepuis = st.t; r.actifMur = mur(st); }
    var quitteInactif = (avant === 'inactive' || avant === 'failed') && actif !== 'inactive' && actif !== 'failed';
    if (quitteInactif) r.sortieInactif = st.t;
    if ((actif === 'inactive' || actif === 'failed') && (avant === 'active' || avant === 'activating' || avant === 'deactivating')) { r.inactifDepuis = st.t; r.inactifMur = mur(st); }
    frise(st, { type: 'etat', unite: nom, actif: actif, sous: sous, texte: nom + ' : ' + actif + ' (' + sous + ')' });
    /* BindsTo= : une unité liée s'arrête quand l'unité dont elle dépend devient inactive,
     * quelle qu'en soit la raison (systemd.unit(5), BindsTo= : « a unit bound to another unit
     * that suddenly enters inactive state will be stopped too »). */
    if ((actif === 'inactive' || actif === 'failed') && (avant === 'active' || avant === 'activating' || avant === 'deactivating') && !st.enDemarrage0) {
      inverses(st, nom, 'BindsTo').forEach(function (b) {
        var rb = rt(st, b);
        if (rb.actif === 'active' || rb.actif === 'activating') { frise(st, { type: 'propagation', unite: b, depuis: nom, directive: 'BindsTo', texte: b + ' s\'arrête : il est lié (BindsTo=) à ' + nom }); enfiler(st, b, 'stop', { cause: 'bindsto', depuis: nom }); }
      });
    }
    if (actif === 'failed' && avant !== 'failed') declencherOnFailure(st, nom);
    /* Timers qui déclenchent cette unité (timer.c, systemd 257) : « running » dès que l'unité
     * quitte l'état inactif, de nouveau « waiting » quand elle y revient (timer_trigger_notify ;
     * VM : long.timer « running » pendant que long.service est « activating ») ; le prochain
     * instant de OnUnitActiveSec= se recalcule à chaque changement (VM : t.timer et un oneshot
     * déclenché toutes les 10 s). */
    if (typeUnite(nom) !== 'timer' && (quitteInactif || ((actif === 'inactive' || actif === 'failed') && avant !== actif))) {
      timersDe(st, nom).forEach(function (tm) {
        var rtm = st.rt[tm];
        if (!rtm || rtm.actif !== 'active') return;
        if (quitteInactif && rtm.sous !== 'running') setEtat(st, tm, 'active', 'running');
        else if (!quitteInactif && rtm.sous === 'running') setEtat(st, tm, 'active', 'waiting');
        rtm.invocation++; armerTimer(st, tm);
      });
    }
    /* Socket qui déclenche ce service (Accept=no) : « running » tant qu'il tourne, de nouveau
     * « listening » quand il s'arrête (socket_trigger_notify, src/core/socket.c, systemd 257 ;
     * VM, oracle sd06 : SubState=running après la première connexion). */
    if (typeUnite(nom) === 'service') {
      socketsDe(st, nom).forEach(function (sk) {
        var rs = st.rt[sk];
        if (!rs || rs.actif !== 'active' || (rs.sous !== 'listening' && rs.sous !== 'running')) return;
        if (actif === 'active' && sous === 'running' && rs.sous !== 'running') setEtat(st, sk, 'active', 'running');
        else if ((actif === 'inactive' || actif === 'failed' || sous === 'auto-restart') && rs.sous !== 'listening') setEtat(st, sk, 'active', 'listening');
      });
    }
  }
  function timersDe(st, unite) {
    return Object.keys(st.charge).filter(function (t) { var u = st.charge[t]; return u.type === 'timer' && u.etatChargement === 'loaded' && uniteDeTimer(u) === unite; });
  }
  function declencherOnFailure(st, nom) {
    var u = charger(st, nom);
    deps(st, u, 'OnFailure').forEach(function (f) {
      frise(st, { type: 'onfailure', unite: f, depuis: nom, texte: nom + ' a échoué : OnFailure= démarre ' + f });
      transaction(st, f, 'start', { mode: u.eff.OnFailureJobMode || 'replace', cause: 'onfailure' });
    });
  }

  /* ---- File d'événements à temps discret ---- */
  function planifier(st, dt, fn, quoi) { st.file.push({ t: st.t + dt, seq: ++st.seq, fn: fn, quoi: quoi }); }
  function prochain(st) {
    var best = null;
    st.file.forEach(function (e) { if (!best || e.t < best.t || (e.t === best.t && e.seq < best.seq)) best = e; });
    return best;
  }
  function avancer(st, ms) {
    var fin = st.t + ms, garde = 0;
    distribuer(st);
    while (garde++ < 100000) {
      var e = prochain(st);
      if (!e || e.t > fin) break;
      st.file.splice(st.file.indexOf(e), 1);
      st.t = Math.max(st.t, e.t);
      e.fn();
      distribuer(st);
    }
    st.t = Math.max(st.t, fin);
    distribuer(st);
  }
  SDM.avancer = avancer;
  /* Avance jusqu'à ce que la condition soit vraie ou que plus rien ne se passe (borne : max). */
  function avancerJusqua(st, cond, max) {
    var fin = st.t + max, garde = 0;
    distribuer(st);
    while (!cond() && garde++ < 100000) {
      var e = prochain(st);
      if (!e || e.t > fin) { break; }
      st.file.splice(st.file.indexOf(e), 1);
      st.t = Math.max(st.t, e.t);
      e.fn();
      distribuer(st);
    }
    return cond();
  }
  function sansJob(st) { return !Object.keys(st.jobs).length; }

  /* ---- H.7 Jobs et transactions ----
   * transaction.c (systemd 257) : un job de démarrage tire les unités de Requires= et
   * BindsTo= (une erreur de chargement de l'une d'elles fait échouer toute la transaction :
   * « Unit … not found. », « Unit … is masked. »), celles de Wants= (erreurs ignorées),
   * vérifie celles de Requisite= sans les démarrer, arrête celles de Conflicts= (dans les deux
   * sens). Un arrêt propage l'arrêt aux unités qui ont Requires=, BindsTo= ou PartOf= vers
   * l'unité ; un redémarrage leur propage un redémarrage conditionnel (try-restart). Les jobs
   * inutiles (démarrer une unité déjà active) sont retirés, sauf l'ancre. Un cycle d'ordre est
   * cassé en retirant un job qui ne compte pas pour l'ancre (tiré par Wants=) ; sinon la
   * transaction échoue (messages relevés dans les binaires de la VM : « Job %s/%s deleted to
   * break ordering cycle starting with %s/%s », « Requested transaction contains an unfixable
   * cyclic ordering dependency: %s »). */
  function messageChargement(u) {
    if (u.etatChargement === 'not-found') return 'Unit ' + u.nom + ' not found.';
    if (u.etatChargement === 'masked') return 'Unit ' + u.nom + ' is masked.';
    if (u.etatChargement === 'bad-setting') return 'Unit ' + u.nom + ' has a bad unit file setting.';
    return 'Unit ' + u.nom + ' failed to load properly.';
  }
  function transaction(st, nom, type, opts) {
    opts = opts || {};
    var tr = {}, ordreAjout = [], erreur = null;
    function ajouter(n, t, parent, requis, via) {
      if (erreur) return;
      var u = charger(st, n);
      if ((t === 'start' || t === 'restart') && !tr[n] && ramassee(st, n)) { var rr0 = rt(st, n); rr0.lancements = []; rr0.resultat = 'success'; rr0.nRestarts = 0; }
      if (t !== 'stop' && t !== 'try-restart' && u.etatChargement !== 'loaded') {
        if (requis) erreur = { unite: n, depuis: parent, via: via, message: messageChargement(u), etatChargement: u.etatChargement };
        else frise(st, { type: 'dependance-ignoree', unite: n, depuis: parent, texte: parent + ' : ' + via + '=' + n + ' ignoré (' + u.etatChargement + ')' });
        return;
      }
      if (tr[n]) {
        if (requis && !tr[n].requis) tr[n].requis = true;
        if (tr[n].type === 'start' && t === 'stop') erreur = { unite: n, message: 'Transaction for ' + nom + '/' + type + ' is destructive (' + n + ' has \'start\' job queued, but \'stop\' is included in transaction).' };
        /* Fusion des jobs d'une même unité (job_type_merge_and_collapse, job.c) : start et
         * restart ou try-restart donnent restart (VM : restart d'une cible qui a Wants= vers
         * une unité PartOf= d'elle redémarre l'unité). */
        else if ((tr[n].type === 'start' && (t === 'try-restart' || t === 'restart')) || (t === 'start' && (tr[n].type === 'try-restart' || tr[n].type === 'restart'))) tr[n].type = 'restart';
        return;
      }
      tr[n] = { type: t, parent: parent, requis: !!requis, via: via, ancre: parent === null };
      ordreAjout.push(n);
      if (t === 'start' || t === 'restart') {
        deps(st, u, 'Requires').concat(deps(st, u, 'BindsTo')).forEach(function (d) { ajouter(d, 'start', n, requis, deps(st, u, 'BindsTo').indexOf(d) >= 0 ? 'BindsTo' : 'Requires'); });
        deps(st, u, 'Wants').forEach(function (d) { ajouter(d, 'start', n, false, 'Wants'); });
        deps(st, u, 'Upholds').forEach(function (d) { ajouter(d, 'start', n, false, 'Upholds'); });
        deps(st, u, 'Requisite').forEach(function (d) { if (!tr[d]) { tr[d] = { type: 'verify', parent: n, requis: requis, via: 'Requisite' }; ordreAjout.push(d); } });
        var conf = deps(st, u, 'Conflicts').concat(inverses(st, n, 'Conflicts'));
        conf.forEach(function (d) { var r = rt(st, d); if (r.actif === 'active' || r.actif === 'activating' || st.jobs[d]) ajouter(d, 'stop', n, true, 'Conflicts'); });
      }
      if (t === 'stop' || t === 'restart' || t === 'try-restart') {
        var propage = t === 'stop' ? 'stop' : 'try-restart';
        /* UNIT_ATOM_PROPAGATE_STOP / _RESTART : Requires=, BindsTo=, PartOf= et Requisite=
         * (unit-dependency-atom.c ; VM : stop rb arrête ra qui a Requisite=rb). */
        inverses(st, n, 'Requires').concat(inverses(st, n, 'BindsTo')).concat(inverses(st, n, 'PartOf')).concat(inverses(st, n, 'Requisite')).forEach(function (d) {
          var r = rt(st, d);
          if (r.actif === 'active' || r.actif === 'activating' || (st.jobs[d] && t === 'stop')) ajouter(d, propage, n, false, 'propagation');
        });
      }
    }
    ajouter(nom, type, null, true, null);
    if (!erreur && opts.arreterAutres) {
      /* systemctl isolate : un arrêt pour chaque unité active qui n'est pas dans la transaction
       * (IgnoreOnIsolate= vaut oui par défaut pour slice, scope, device, swap, mount et
       * automount : systemd.unit(5)). */
      Object.keys(st.rt).sort().forEach(function (m) {
        var rm = st.rt[m]; if (tr[m] || !(rm.actif === 'active' || rm.actif === 'activating' || rm.actif === 'reloading')) return;
        var um = charger(st, m);
        var ignore = um.eff.IgnoreOnIsolate !== undefined ? oui(um.eff.IgnoreOnIsolate) : ['slice', 'scope', 'device', 'swap', 'mount', 'automount'].indexOf(um.type) >= 0;
        if (ignore) return;
        tr[m] = { type: 'stop', parent: nom, requis: false, via: 'isolate' }; ordreAjout.push(m);
      });
    }
    if (erreur) {
      frise(st, { type: 'transaction-refusee', unite: nom, texte: erreur.message, erreur: erreur });
      return { ok: false, message: erreur.message, erreur: erreur };
    }
    /* Retrait des jobs sans effet (démarrer une unité déjà active), sauf l'ancre. */
    ordreAjout.slice().forEach(function (n) {
      var j = tr[n], r = rt(st, n);
      if (!j.ancre && j.type === 'start' && (r.actif === 'active' || (r.actif === 'activating' && !st.jobs[n] && r.sous !== 'auto-restart')) && !st.jobs[n]) { delete tr[n]; ordreAjout.splice(ordreAjout.indexOf(n), 1); }
    });
    /* Cycles d'ordre entre jobs de démarrage. */
    var supprimes = [];
    for (var essai = 0; essai < 20; essai++) {
      var cyc = trouverCycle(st, tr, ordreAjout);
      if (!cyc) break;
      var victime = cyc.slice().reverse().find(function (n) { return !tr[n].ancre && !tr[n].requis; });
      /* VM (cycle a After b, b After a, start a) : « a.service: Found ordering cycle on
       * b.service/start », « a.service: Found dependency on a.service/start », puis « Job
       * b.service/start deleted to break ordering cycle starting with a.service/start ». */
      journaliser(st, { unite: cyc[0], prio: 4, texte: cyc[0] + ': Found ordering cycle on ' + cyc[1] + '/start' });
      cyc.slice(2).concat([cyc[0]]).forEach(function (n) { journaliser(st, { unite: cyc[0], prio: 4, texte: cyc[0] + ': Found dependency on ' + n + '/start' }); });
      if (!victime) {
        var msg = 'Requested transaction contains an unfixable cyclic ordering dependency: Transaction order is cyclic. See system logs for details.';
        frise(st, { type: 'transaction-refusee', unite: nom, texte: msg, cycle: cyc });
        return { ok: false, message: msg, cycle: cyc };
      }
      journaliser(st, { unite: cyc[0], prio: 3, texte: cyc[0] + ': Job ' + victime + '/start deleted to break ordering cycle starting with ' + cyc[0] + '/start' });
      frise(st, { type: 'cycle', unite: victime, cycle: cyc, texte: 'Cycle d\'ordre ' + cyc.join(' → ') + ' : le job de ' + victime + ' est retiré' });
      supprimes.push({ unite: victime, cycle: cyc });
      delete tr[victime]; ordreAjout.splice(ordreAjout.indexOf(victime), 1);
    }
    /* Installation des jobs : un job déjà en file pour la même unité est remplacé. */
    var ids = [];
    if (opts.mode === 'replace-irreversibly' || opts.mode === 'isolate') {
      Object.keys(st.jobs).forEach(function (n) { if (!tr[n]) terminerJob(st, n, 'canceled'); });
    }
    ordreAjout.forEach(function (n) {
      var j = tr[n];
      var id = ++st.jobId;
      st.jobs[n] = { id: id, unite: n, type: j.type, etat: 'attente', t0: st.t, via: j.via, parent: j.parent, ancre: !!j.ancre, requis: j.requis, commande: opts.commande || null, cause: opts.cause || null };
      ids.push(id);
      frise(st, { type: 'job', unite: n, job: j.type, via: j.via, depuis: j.parent, texte: 'job ' + n + '/' + j.type + (j.via ? ' (tiré par ' + j.via + '= de ' + j.parent + ')' : '') });
    });
    return { ok: true, jobs: ids, ancre: st.jobs[nom] ? st.jobs[nom].id : null, supprimes: supprimes };
  }
  SDM.transaction = transaction;
  function trouverCycle(st, tr, liste) {
    var demarrages = liste.filter(function (n) { return tr[n] && (tr[n].type === 'start' || tr[n].type === 'restart'); });
    var etat = {}, pile = [], trouve = null;
    function visiter(n) {
      if (trouve) return;
      etat[n] = 1; pile.push(n);
      demarrages.forEach(function (m) {
        if (trouve || m === n) return;
        if (!ordonneAvant(st, m, n)) return; /* n attend m */
        if (etat[m] === 1) { trouve = pile.slice(pile.indexOf(m)); return; }
        if (!etat[m]) visiter(m);
      });
      pile.pop(); etat[n] = 2;
    }
    demarrages.forEach(function (n) { if (!etat[n] && !trouve) visiter(n); });
    return trouve;
  }
  /* Un job attend les jobs des unités ordonnées avant lui (démarrage) ou après lui (arrêt) ;
   * un arrêt passe avant un démarrage quel que soit le sens de l'ordre (systemd.unit(5),
   * Before=/After= : « the shut down is ordered before the start-up regardless »). */
  function enDemarrage(j) { return j.type === 'restart' || j.type === 'try-restart' ? j.phase === 'start' : j.type !== 'stop'; }
  function peutCommencer(st, j) {
    var n = j.unite;
    var autres = Object.keys(st.jobs).filter(function (m) { return m !== n; });
    for (var i = 0; i < autres.length; i++) {
      var m = autres[i], jm = st.jobs[m];
      /* Un restart (ou try-restart) commence par sa phase d'arrêt : il compte comme un arrêt
       * tant que sa phase de démarrage n'a pas commencé. */
      var debutN = enDemarrage(j), debutM = enDemarrage(jm);
      if (debutN && debutM) { if (ordonneAvant(st, m, n)) return false; }
      else if (!debutN && !debutM) { if (ordonneAvant(st, n, m)) return false; }
      else if (debutN && !debutM) { if (ordonneAvant(st, m, n) || ordonneAvant(st, n, m)) return false; }
    }
    return true;
  }
  function distribuer(st) {
    for (var tour = 0; tour < 10; tour++) { distribuerJobs(st); if (!maintenirUpholds(st)) break; }
  }
  /* Upholds= (systemd.unit(5)) : tant que l'unité est active, les unités listées sont démarrées
   * dès qu'elles sont trouvées inactives ou en échec (VM : stop ub, ub relancée aussitôt) ; au
   * plus une fois par instant, jamais après la limite de démarrage. */
  function maintenirUpholds(st) {
    var lance = false;
    Object.keys(st.charge).sort().forEach(function (n) {
      var u = st.charge[n], r = st.rt[n];
      if (!u || u.etatChargement !== 'loaded' || !arr(u.eff.Upholds).length || !r || r.actif !== 'active') return;
      arr(u.eff.Upholds).forEach(function (d) {
        var rd = rt(st, d);
        if (st.jobs[d] || (rd.actif !== 'inactive' && rd.actif !== 'failed') || rd.limiteAtteinte || rd.upholdT === st.t) return;
        rd.upholdT = st.t;
        frise(st, { type: 'propagation', unite: d, depuis: n, directive: 'Upholds', texte: d + ' est relancée : ' + n + ' la maintient (Upholds=)' });
        if (transaction(st, d, 'start', { cause: 'upholds' }).ok) lance = true;
      });
    });
    return lance;
  }
  function distribuerJobs(st) {
    var garde = 0, change = true;
    while (change && garde++ < 1000) {
      change = false;
      var noms = Object.keys(st.jobs).sort(function (a, b) { return st.jobs[a].id - st.jobs[b].id; });
      for (var i = 0; i < noms.length; i++) {
        var j = st.jobs[noms[i]];
        if (!j || j.etat !== 'attente') continue;
        if (!peutCommencer(st, j)) continue;
        j.etat = 'execution'; j.tDebut = st.t;
        executerJob(st, j);
        change = true;
      }
    }
  }
  function enfiler(st, nom, type, opts) { return transaction(st, nom, type, opts || {}); }
  /* Fin d'un job : done, failed, dependency, timeout, canceled, skipped (job.c,
   * job_finish_and_invalidate). Un échec de démarrage fait échouer en « dependency » les jobs
   * de démarrage des unités qui ont Requires=, BindsTo= ou Requisite= vers l'unité
   * (job_fail_dependencies), et déclenche OnFailure= (« Trigger OnFailure= dependencies
   * manually here … a failed job might not cause a unit state change »). */
  function terminerJob(st, nom, resultat, info) {
    var j = st.jobs[nom];
    if (!j) return;
    delete st.jobs[nom];
    j.resultat = resultat; j.tFin = st.t;
    st.jobsFinis.push({ id: j.id, unite: nom, type: j.type, resultat: resultat, t: st.t, boot: st.boot, via: j.via, parent: j.parent, ancre: j.ancre, commande: j.commande, info: info || null });
    frise(st, { type: 'fin-job', unite: nom, job: j.type, resultat: resultat, texte: 'job ' + nom + '/' + j.type + ' : ' + resultat });
    if ((j.type === 'start' || j.type === 'verify' || j.type === 'restart') && ['failed', 'dependency', 'timeout'].indexOf(resultat) >= 0) {
      if (resultat === 'dependency') {
        journaliser(st, { unite: nom, prio: 3, texte: 'Dependency failed for ' + nomEtDesc(st, nom) + '.' });
        journaliser(st, { unite: nom, prio: 5, texte: nom + ': Job ' + nom + '/start failed with result \'dependency\'.' });
      }
      inverses(st, nom, 'Requires').concat(inverses(st, nom, 'BindsTo')).concat(inverses(st, nom, 'Requisite')).forEach(function (d) {
        var jd = st.jobs[d];
        if (jd && (jd.type === 'start' || jd.type === 'restart' || jd.type === 'verify')) {
          if (rt(st, d).actif === 'activating') { rt(st, d).invocation++; setEtat(st, d, 'inactive', 'dead'); }
          terminerJob(st, d, 'dependency', { depuis: nom });
        }
      });
      if (resultat === 'timeout') journaliser(st, { unite: nom, prio: 5, texte: nom + ': Job ' + nom + '/' + j.type + ' failed with result \'timeout\'.' });
      if (charger(st, nom).etatChargement === 'loaded') declencherOnFailure(st, nom);
    }
  }
  SDM.terminerJob = terminerJob;
  function executerJob(st, j) {
    var n = j.unite, u = charger(st, n), r = rt(st, n);
    if (j.type === 'verify') {
      /* VM (Requisite= vers une unité arrêtée) : seul le dépendant journalise « Dependency failed
       * for … » ; le job de vérification lui-même ne laisse pas de ligne. */
      if (r.actif === 'active') terminerJob(st, n, 'done');
      else {
        terminerJob(st, n, 'skipped', { requisite: true });
        inverses(st, n, 'Requisite').forEach(function (d) { var jd = st.jobs[d]; if (jd && (jd.type === 'start' || jd.type === 'restart')) terminerJob(st, d, 'dependency', { depuis: n }); });
      }
      return;
    }
    if (j.type === 'try-restart' && !j.phase && r.actif !== 'active' && r.actif !== 'activating') { terminerJob(st, n, 'done'); return; }
    if ((j.type === 'restart' || j.type === 'try-restart') && j.phase !== 'start') {
      j.phase = 'stop';
      arreterUnite(st, n, j, function () { j.phase = 'start'; j.etat = 'attente'; });
      return;
    }
    if (j.type === 'stop') { arreterUnite(st, n, j, function () { terminerJob(st, n, 'done'); }); return; }
    demarrerUnite(st, n, j);
  }

  /* ---- H.8 Démarrer et arrêter une unité, selon son type ---- */
  function conditionOk(st, u) {
    var echec = null;
    arr(u.eff.ConditionPathExists).forEach(function (c) {
      if (echec) return;
      var neg = c.charAt(0) === '!', ch = c.replace(/^[!|]+/, '');
      if (sdExiste(st.sys, ch) === neg) echec = { directive: 'ConditionPathExists', valeur: c };
    });
    return echec;
  }
  function demarrerUnite(st, n, j) {
    var u = charger(st, n), r = rt(st, n);
    if (u.etatChargement !== 'loaded') { terminerJob(st, n, 'failed', { chargement: u.etatChargement }); return; }
    if (r.actif === 'active' && !j.autoRestart) { terminerJob(st, n, 'done'); return; }
    var cond = conditionOk(st, u);
    if (cond) {
      /* « %s skipped, unmet condition check %s=%s%s » (VM, libsystemd-core-257) ; le job finit
       * en « skipped » et l'unité reste inactive (job.c : condition non remplie). */
      r.conditionEchec = cond;
      journaliser(st, { unite: n, prio: 6, texte: nomEtDesc(st, n) + ' skipped, unmet condition check ' + cond.directive + '=' + cond.valeur.replace(/^!/, '!') });
      frise(st, { type: 'condition', unite: n, texte: n + ' : condition ' + cond.directive + '=' + cond.valeur + ' non remplie' });
      /* job.c : une condition non remplie mène à JOB_DONE (VM, signal JobRemoved : « done ») ;
       * JOB_SKIPPED est réservé aux jobs sans objet. */
      terminerJob(st, n, 'done', { condition: cond });
      return;
    }
    r.conditionEchec = null;
    if (u.type === 'service') return demarrerService(st, n, j);
    if (u.type === 'socket') return demarrerSocket(st, n, j);
    if (u.type === 'timer') return demarrerTimer(st, n, j);
    if (u.type === 'mount') return demarrerMount(st, n, j);
    if (u.type === 'device') return demarrerDevice(st, n, j);
    setEtat(st, n, 'active', u.type === 'target' ? 'active' : 'active');
    if (u.type === 'target') {
      journaliser(st, { unite: n, prio: 6, texte: 'Reached target ' + nomEtDesc(st, n) + '.' });
      if (n === 'emergency.target' || n === 'rescue.target') st.secours = n;
    }
    terminerJob(st, n, 'done');
  }
  function arreterUnite(st, n, j, suite) {
    var u = charger(st, n), r = rt(st, n);
    if (r.actif === 'inactive' || r.actif === 'failed') { suite(); return; }
    r.invocation++;
    if (u.type === 'service') {
      if (r.sous === 'auto-restart') { setEtat(st, n, r.resultat === 'success' ? 'inactive' : 'failed', r.resultat === 'success' ? 'dead' : 'failed'); suite(); return; }
      journaliser(st, { unite: n, prio: 6, texte: 'Stopping ' + nomEtDesc(st, n) + '...' });
      setEtat(st, n, 'deactivating', 'stop-sigterm');
      var p = programmeDe(st, u);
      var inv = r.invocation;
      if (p && p.ignore_sigterm) {
        var tStop = lireDuree(u.eff.TimeoutStopSec, SD_DEFAUTS.TimeoutStopSec);
        planifier(st, tStop, function () {
          if (rt(st, n).invocation !== inv) return;
          journaliser(st, { unite: n, prio: 4, texte: n + ': State \'stop-sigterm\' timed out. Killing.' });
          journaliser(st, { unite: n, prio: 4, texte: n + ': Killing process ' + r.pid + ' (' + nomDe(cheminCommande(arr(u.eff.ExecStart)[0])).slice(0, 15) + ') with signal SIGKILL.' });
          journaliser(st, { unite: n, prio: 5, texte: n + ': Main process exited, code=killed, status=9/KILL' });
          if (r.resultat === 'success') r.resultat = 'timeout';
          journaliser(st, { unite: n, prio: 4, texte: n + ': Failed with result \'timeout\'.' });
          setEtat(st, n, 'failed', 'failed');
          journaliser(st, { unite: n, prio: 6, texte: 'Stopped ' + nomEtDesc(st, n) + '.' });
          liberer(st, n);
          suite();
        }, 'arret');
        return;
      }
      journaliser(st, { unite: n, prio: 6, texte: n + ': Deactivated successfully.' });
      setEtat(st, n, 'inactive', 'dead');
      journaliser(st, { unite: n, prio: 6, texte: 'Stopped ' + nomEtDesc(st, n) + '.' });
      liberer(st, n);
      suite();
      return;
    }
    if (u.type === 'socket') { delete st.ecoutes[r.port]; setEtat(st, n, 'inactive', 'dead'); journaliser(st, { unite: n, prio: 6, texte: 'Closed ' + nomEtDesc(st, n) + '.' }); suite(); return; }
    if (u.type === 'mount') { journaliser(st, { unite: n, prio: 6, texte: 'Unmounting ' + nomEtDesc(st, n) + '...' }); setEtat(st, n, 'inactive', 'dead'); journaliser(st, { unite: n, prio: 6, texte: 'Unmounted ' + nomEtDesc(st, n) + '.' }); suite(); return; }
    if (u.type === 'target') { setEtat(st, n, 'inactive', 'dead'); journaliser(st, { unite: n, prio: 6, texte: 'Stopped target ' + nomEtDesc(st, n) + '.' }); suite(); return; }
    setEtat(st, n, 'inactive', 'dead');
    if (u.type === 'timer') journaliser(st, { unite: n, prio: 6, texte: nomEtDesc(st, n) + ' stopped.' });
    suite();
  }
  function liberer(st, n) { Object.keys(st.ports).forEach(function (p) { if (st.ports[p] === n) delete st.ports[p]; }); }

  /* ---- H.9 Services ----
   * systemd.service(5) : moment où le service est « démarré » selon Type= — simple : juste
   * après le fork (« systemctl start … will report success even if the service's binary cannot
   * be invoked successfully ») ; exec : après execve ; forking : quand le processus lancé sort
   * (le démon est son enfant) ; oneshot : quand le processus a fini (actif ensuite seulement
   * avec RemainAfterExit=yes) ; notify : à la réception de READY=1. TimeoutStartSec= (90 s par
   * défaut, désactivé par défaut pour oneshot) borne l'attente : « start operation timed out.
   * Terminating. » puis Result=timeout (VM : forking qui ne forke pas, notify sans READY=1).
   * Un simple dont le programme forke puis sort : « Deactivated successfully », le démon est
   * tué avec le cgroup (VM). Codes 203/EXEC et 217/USER : VM (« Failed to determine user
   * credentials: No such process », « Failed at step USER spawning … »). */
  function programmeDe(st, u) {
    var c = arr(u.eff.ExecStart)[0];
    return c ? st.programmes[cheminExec(st, cheminCommande(c))] || null : null;
  }
  /* Nom de commande relatif : cherché dans le chemin fixe de systemd (systemd.service(5),
   * « Command lines » : /usr/local/bin, /usr/bin et leurs sbin sur un système qui sépare bin et
   * sbin, comme Debian 13). Introuvable : le nom tel quel (203/EXEC). */
  var SD_CHEMIN_EXEC = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin'];
  function cheminExec(st, chemin) {
    if (!chemin || chemin.charAt(0) === '/') return chemin;
    for (var i = 0; i < SD_CHEMIN_EXEC.length; i++) { var c = SD_CHEMIN_EXEC[i] + '/' + chemin; if (sdExiste(st.sys, c)) return c; }
    return chemin;
  }
  function cheminCommande(ligne) { return String(ligne || '').trim().replace(/^[-@:+!]+/, '').split(/\s+/)[0] || ''; }
  function identDe(chemin) { return nomDe(chemin); }
  function texteStatut(fin, pourStatus) {
    /* Journal : « code=killed, status=9/KILL » ; systemctl status : « code=killed,
     * signal=KILL » (VM, systemd 257). */
    if (fin.signal) { var s = Sig.nom(fin.signal) || fin.signal; return pourStatus ? 'code=killed, signal=' + String(s).replace(/^SIG/, '') : 'code=killed, status=' + (Sig.numero(s) || '?') + '/' + String(s).replace(/^SIG/, ''); }
    return 'code=exited, status=' + fin.code + '/' + (SD_STATUTS[fin.code] || String(fin.code));
  }
  function credService(st, u) {
    var user = u.eff.User;
    if (!user || user === 'root' || user === '0') return credRoot();
    return FS.cred(st.sys, { id: user, utilisateur: user });
  }
  /* Ce que le lancement d'une commande donne : échec avant execve (217, 203) ou programme. */
  function lancement(st, n, u, ligne) {
    var chemin = cheminExec(st, cheminCommande(ligne));
    var user = u.eff.User;
    if (user && user !== 'root' && user !== '0' && !st.sys.users[user]) {
      return { echec: { code: 217, etape: 'USER', directive: 'User', journal: [n + ': Failed to determine user credentials: No such process', n + ': Failed at step USER spawning ' + chemin + ': No such process'] } };
    }
    if (SD_PROGRAMMES_INTERNES.indexOf(chemin) >= 0) return { prog: { interne: chemin }, chemin: chemin };
    var r = FS.operer(st.sys, credService(st, u), 'executer', { chemin: chemin });
    if (!r.ok) {
      var msg = r.errno === 'ENOENT' ? 'No such file or directory' : r.errno === 'EACCES' ? 'Permission denied' : msgErrno(r.errno);
      var j = [];
      if (r.errno === 'ENOENT') j.push(n + ': Unable to locate executable \'' + chemin + '\': ' + msg);
      j.push(n + ': Failed at step EXEC spawning ' + chemin + ': ' + msg);
      return { echec: { code: 203, etape: 'EXEC', directive: 'ExecStart', errno: r.errno, cause: r.cause, journal: j } };
    }
    var p = clone(st.programmes[chemin] || {});
    return { prog: p, chemin: chemin };
  }
  /* Environnement du service : Environment= (affectations « CLÉ=valeur », la dernière gagne),
   * plus PATH fixe du gestionnaire (systemd.exec(5), « Environment Variables in Spawned
   * Processes » : PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin, et rien d'autre de
   * l'environnement d'un shell). */
  function environnement(u) {
    var env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin' };
    arr(u.eff.Environment).forEach(function (l) {
      var re = /("([^"]*)"|'([^']*)'|\S+)/g, m;
      while ((m = re.exec(l))) { var a = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[1]; var e = a.indexOf('='); if (e > 0) env[a.slice(0, e)] = a.slice(e + 1); }
    });
    if (u.eff.User) env.USER = u.eff.User;
    return env;
  }
  SDM.environnement = environnement;
  /* Le programme lancé constate-t-il un problème dès son départ ? Renvoie sa fin ou null. */
  function verifierDepart(st, n, u, p, chemin, parSocket) {
    var env = environnement(u);
    var manque = arr(p.besoin_env).find(function (v) { return env[v] === undefined; });
    if (manque) return { apres: 0, code: 1, journal: identDe(chemin) + ': variable ' + manque + ' absente de l\'environnement', cause: { genre: 'environnement', variable: manque } };
    var absent = arr(p.besoin_fichier).find(function (f) { return !sdExiste(st.sys, f); });
    if (absent) return { apres: 0, code: 1, journal: identDe(chemin) + ': ' + absent + ': No such file or directory', cause: { genre: 'fichier', fichier: absent } };
    var pasPret = arr(p.exige_pret).find(function (d) { return !programmePret(st, d); });
    if (pasPret) return { apres: p.delai_echec !== undefined ? lireDuree(p.delai_echec, 0) : 0, code: 1, journal: identDe(chemin) + ': ' + pasPret + ' ne répond pas encore', cause: { genre: 'pas-pret', unite: pasPret } };
    if (p.port !== undefined && !parSocket) {
      var tenu = st.ecoutes[p.port] || (st.ports[p.port] && st.ports[p.port] !== n ? st.ports[p.port] : null);
      if (tenu) return { apres: 0, code: 1, journal: identDe(chemin) + ': bind 0.0.0.0:' + p.port + ': Address already in use', cause: { genre: 'port', port: p.port, tenu: tenu } };
    }
    if (p.port !== undefined && parSocket && !p.socket) return { apres: 0, code: 1, journal: identDe(chemin) + ': bind 0.0.0.0:' + p.port + ': Address already in use', cause: { genre: 'port', port: p.port, tenu: st.ecoutes[p.port] } };
    return null;
  }
  /* Le programme d'une unité a-t-il fini de s'initialiser (pret_apres écoulé) ? C'est ce que
   * voit un client, indépendamment de ce que systemd croit (Type=simple : actif tout de suite). */
  function programmePret(st, nom) {
    var r = st.rt[nom];
    if (!r || r.actif !== 'active' || !r.proc) return false;
    return st.t >= r.proc.pretInterne;
  }
  SDM.programmePret = programmePret;
  function demarrerService(st, n, j) {
    var u = charger(st, n), r = rt(st, n), eff = u.eff;
    var auto = !!(j && j.autoRestart);
    /* Limite de démarrage (unit_test_start_limit, vérifiée avant la remise à zéro du
     * résultat) : au-delà de StartLimitBurst= démarrages dans StartLimitIntervalSec=, refus
     * (« Start request repeated too quickly. ») ; Result garde le premier échec du cycle (VM :
     * boucle Restart=always → NRestarts=5, Result=exit-code, puis « Failed to start »). */
    var intervalle = eff.StartLimitIntervalSec !== undefined && /^0+(s|ms)?$/.test(String(eff.StartLimitIntervalSec).trim()) ? 0 : lireDuree(eff.StartLimitIntervalSec, SD_DEFAUTS.StartLimitIntervalSec);
    var rafale = eff.StartLimitBurst !== undefined && /^\d+$/.test(eff.StartLimitBurst) ? +eff.StartLimitBurst : SD_DEFAUTS.StartLimitBurst;
    if (intervalle > 0) {
      r.lancements = r.lancements.filter(function (t) { return t > st.t - intervalle; });
      if (r.lancements.length >= rafale) {
        r.limiteAtteinte = { t: st.t, n: r.lancements.length, intervalle: intervalle, rafale: rafale };
        journaliser(st, { unite: n, prio: 4, texte: n + ': Start request repeated too quickly.' });
        if (r.resultat === 'success') r.resultat = 'start-limit-hit';
        journaliser(st, { unite: n, prio: 4, texte: n + ': Failed with result \'' + r.resultat + '\'.' });
        frise(st, { type: 'limite', unite: n, texte: n + ' : limite de démarrage atteinte (' + r.lancements.length + ' démarrages en ' + texteDuree(intervalle) + ')' });
        setEtat(st, n, 'failed', 'failed');
        journaliser(st, { unite: n, prio: 3, texte: 'Failed to start ' + nomEtDesc(st, n) + '.' });
        terminerJob(st, n, 'failed', { limite: true });
        return;
      }
      r.lancements.push(st.t);
    }
    if (!auto) { r.resultat = 'success'; r.nRestarts = 0; r.limiteAtteinte = r.limiteAtteinte && r.limiteAtteinte.t === st.t ? r.limiteAtteinte : null; }
    r.invocation++;
    var inv = r.invocation;
    r.lance = st.t; r.lanceMur = mur(st); r.pid = ++st.pidSuivant; r.statutPrincipal = null; r.proc = null; r.echecLancement = null; r.finProgramme = null;
    r.nLancements = (r.nLancements || 0) + 1;
    r.typeEffectif = u.typeService;
    frise(st, { type: 'lancement', unite: n, pid: r.pid, texte: n + ' : ExecStart lancé (PID ' + r.pid + ')' });
    var cmds = arr(eff.ExecStart);
    var pres = arr(eff.ExecStartPre);
    var type = u.typeService;
    var lentAuDemarrage = ['forking', 'notify', 'oneshot', 'notify-reload', 'dbus'].indexOf(type) >= 0 || pres.length;
    if (lentAuDemarrage) { journaliser(st, { unite: n, prio: 6, texte: 'Starting ' + nomEtDesc(st, n) + '...' }); setEtat(st, n, 'activating', pres.length ? 'start-pre' : 'start'); }
    /* Type=exec : le job attend execve, d'où « Starting … » (VM, ExecStart non exécutable). */
    else if (type === 'exec') { journaliser(st, { unite: n, prio: 6, texte: 'Starting ' + nomEtDesc(st, n) + '...' }); setEtat(st, n, 'activating', 'start'); }
    var tStart = eff.TimeoutStartSec !== undefined ? (/^0+s?$/.test(String(eff.TimeoutStartSec).trim()) ? Infinity : lireDuree(eff.TimeoutStartSec, SD_DEFAUTS.TimeoutStartSec)) : (type === 'oneshot' ? Infinity : SD_DEFAUTS.TimeoutStartSec);
    if (lentAuDemarrage && tStart !== Infinity) {
      planifier(st, tStart, function () {
        var rr = rt(st, n);
        if (rr.invocation !== inv || rr.actif !== 'activating' || rr.sous === 'auto-restart') return;
        journaliser(st, { unite: n, prio: 3, texte: n + ': start operation timed out. Terminating.' });
        frise(st, { type: 'delai', unite: n, texte: n + ' : TimeoutStartSec dépassé' });
        rr.delaiDepasse = { t: st.t, type: type };
        echecService(st, n, 'timeout', null);
      }, 'timeout');
    }
    /* ExecStartPre= : chaque commande doit sortir en 0 avant la suivante. */
    var k = 0;
    function suivantPre() {
      if (rt(st, n).invocation !== inv) return;
      if (k >= pres.length) { principal(0); return; }
      var ligne = pres[k++], ign = /^\s*-/.test(ligne);
      var l = lancement(st, n, u, ligne);
      var fin = l.echec ? { code: l.echec.code } : (l.prog.sort ? { code: l.prog.sort.code !== undefined ? +l.prog.sort.code : 0, signal: l.prog.sort.signal } : { code: 0 });
      var delai = l.echec ? 0 : lireDuree(l.prog.sort && l.prog.sort.apres, 0);
      planifier(st, delai, function () {
        if (rt(st, n).invocation !== inv) return;
        if (l.echec) l.echec.journal.forEach(function (t) { journaliser(st, { unite: n, prio: 3, texte: t }); });
        var propre = !fin.signal && fin.code === 0;
        if (!propre && !ign) {
          journaliser(st, { unite: n, prio: 5, texte: n + ': Control process exited, ' + texteStatut(fin) });
          rt(st, n).echecLancement = l.echec ? Object.assign({ commande: 'ExecStartPre' }, l.echec) : { commande: 'ExecStartPre', code: fin.code };
          echecService(st, n, fin.signal ? 'signal' : 'exit-code', fin);
          return;
        }
        suivantPre();
      }, 'pre');
    }
    function principal(idx) {
      if (rt(st, n).invocation !== inv) return;
      /* oneshot sans ExecStart= avec RemainAfterExit=yes : actif aussitôt (service_enter_start). */
      if (!cmds.length) { setEtat(st, n, 'active', 'exited'); journaliser(st, { unite: n, prio: 6, texte: 'Finished ' + nomEtDesc(st, n) + '.' }); if (st.jobs[n]) terminerJob(st, n, 'done'); return; }
      var ligne = cmds[idx];
      var l = lancement(st, n, u, ligne);
      if (lentAuDemarrage) setEtat(st, n, 'activating', 'start');
      if (l.echec) {
        /* Échec avant execve : pour simple, le gestionnaire a déjà déclaré le service démarré. */
        if (!lentAuDemarrage && type !== 'exec') { setEtat(st, n, 'active', 'running'); journaliser(st, { unite: n, prio: 6, texte: 'Started ' + nomEtDesc(st, n) + '.' }); if (st.jobs[n]) terminerJob(st, n, 'done'); }
        /* Ces lignes viennent du processus fils, avant execve : son nom dans le journal est
         * celui du programme entre parenthèses (VM : « (absent)[943]: … Failed at step EXEC »). */
        var pidF = ++st.pidSuivant; rt(st, n).pid = pidF; rt(st, n).lance = st.t;
        l.echec.journal.forEach(function (t) { journaliser(st, { unite: n, prio: 3, texte: t, ident: '(' + nomDe(cheminCommande(ligne)) + ')', pid: pidF }); });
        rt(st, n).echecLancement = l.echec;
        var fin0 = { code: l.echec.code };
        rt(st, n).statutPrincipal = fin0;
        journaliser(st, { unite: n, prio: 5, texte: n + ': Main process exited, ' + texteStatut(fin0) });
        echecService(st, n, 'exit-code', fin0);
        return;
      }
      var p = l.prog, chemin = l.chemin, ident = identDe(chemin), pid = rt(st, n).pid;
      if (p.interne) p = Object.assign({}, p, programmeInterne(st, n, p.interne));
      var parSocket = !!(j && j.parSocket) || socketsDe(st, n).some(function (s) { return rt(st, s).actif === 'active'; });
      var pb = p.interne ? null : verifierDepart(st, n, u, p, chemin, parSocket);
      var pret = lireDuree(p.pret_apres, 0);
      var proc = { inv: inv, t0: st.t, pretInterne: st.t + pret, prog: p, chemin: chemin, parSocket: parSocket };
      rt(st, n).proc = proc;
      if (!pb && p.port !== undefined && !parSocket) st.ports[p.port] = n;
      arr(p.journal).forEach(function (e) {
        planifier(st, lireDuree(e.apres, 0), function () { if (rt(st, n).invocation === inv && rt(st, n).proc === proc) journaliser(st, { unite: n, ident: ident, pid: pid, prio: prioNum(e.niveau), texte: e.texte }); }, 'journal');
      });
      var fin = null;
      if (pb) fin = pb;
      else if (p.sort) fin = { apres: lireDuree(p.sort.apres, 0), code: p.sort.code !== undefined ? +p.sort.code : (p.sort.signal ? undefined : 0), signal: p.sort.signal ? Sig.nom(p.sort.signal) : undefined };
      else if (type === 'oneshot' && !p.infini) fin = { apres: lireDuree(p.duree, 0), code: 0 };
      if (pb) { proc.probleme = pb.cause; planifier(st, lireDuree(pb.apres, 0), function () { if (rt(st, n).invocation === inv) journaliser(st, { unite: n, ident: ident, pid: pid, prio: 3, texte: pb.journal }); }, 'journal'); }
      if (type === 'simple' || type === 'exec' || type === 'idle' || type === 'dbus') {
        setEtat(st, n, 'active', 'running');
        journaliser(st, { unite: n, prio: 6, texte: 'Started ' + nomEtDesc(st, n) + '.' });
        if (st.jobs[n]) terminerJob(st, n, 'done');
        if (p.fork && !pb) planifier(st, pret, function () { finPrincipal(st, n, inv, { code: 0 }, { parentDemon: true }); }, 'fork');
      } else if (type === 'forking') {
        if (p.fork && !pb) planifier(st, pret, function () {
          var rr = rt(st, n);
          if (rr.invocation !== inv || rr.actif !== 'activating') return;
          rr.pid = ++st.pidSuivant;
          setEtat(st, n, 'active', 'running');
          journaliser(st, { unite: n, prio: 6, texte: 'Started ' + nomEtDesc(st, n) + '.' });
          if (st.jobs[n]) terminerJob(st, n, 'done');
        }, 'fork');
      } else if (type === 'notify' || type === 'notify-reload') {
        if (p.notify && !pb) planifier(st, pret, function () {
          var rr = rt(st, n);
          if (rr.invocation !== inv || rr.actif !== 'activating') return;
          setEtat(st, n, 'active', 'running');
          journaliser(st, { unite: n, prio: 6, texte: 'Started ' + nomEtDesc(st, n) + '.' });
          if (st.jobs[n]) terminerJob(st, n, 'done');
        }, 'notify');
      }
      if (fin) planifier(st, fin.apres || 0, function () { finPrincipal(st, n, inv, fin, { idx: idx }); }, 'sortie');
    }
    if (pres.length) suivantPre(); else principal(0);
  }
  /* Le processus principal se termine. */
  function finPrincipal(st, n, inv, fin, info) {
    var r = rt(st, n), u = charger(st, n);
    if (r.invocation !== inv || r.actif === 'inactive' || r.actif === 'failed' || r.actif === 'deactivating' || r.sous === 'auto-restart') return;
    info = info || {};
    var type = u.typeService;
    var propre = fin.signal ? SD_SIGNAUX_PROPRES.indexOf(fin.signal) >= 0 : fin.code === 0;
    r.statutPrincipal = fin;
    r.finProgramme = { t: st.t, fin: fin, parentDemon: !!info.parentDemon };
    liberer(st, n);
    /* unit_log_process_exit() (src/core/unit.c, v257) : niveau debug quand le processus est
     * sorti proprement, notice sinon ; le journal par défaut (LogLevel=info) ne garde donc
     * que les sorties en échec. */
    if (!propre) journaliser(st, { unite: n, prio: fin.signal ? 4 : 5, texte: n + ': Main process exited, ' + texteStatut(fin) });
    if (type === 'oneshot' && r.actif === 'activating') {
      if (!propre) { echecService(st, n, fin.signal ? 'signal' : 'exit-code', fin); return; }
      var cmds = arr(u.eff.ExecStart);
      if ((info.idx || 0) + 1 < cmds.length) { finCommandeSuivante(st, n, inv, (info.idx || 0) + 1); return; }
      if (oui(u.eff.RemainAfterExit)) setEtat(st, n, 'active', 'exited');
      else { journaliser(st, { unite: n, prio: 6, texte: n + ': Deactivated successfully.' }); setEtat(st, n, 'inactive', 'dead'); }
      journaliser(st, { unite: n, prio: 6, texte: 'Finished ' + nomEtDesc(st, n) + '.' });
      if (st.jobs[n]) terminerJob(st, n, 'done');
      return;
    }
    if (r.actif === 'activating' && (type === 'forking' || type === 'notify')) {
      if (type === 'forking' && propre) {
        /* Le parent sort sans laisser de démon : plus aucun processus à suivre (VM : « Deactivated
         * successfully. » puis « Started … », job réussi, unité inactive). */
        journaliser(st, { unite: n, prio: 6, texte: n + ': Deactivated successfully.' });
        journaliser(st, { unite: n, prio: 6, texte: 'Started ' + nomEtDesc(st, n) + '.' });
        setEtat(st, n, 'inactive', 'dead');
        if (st.jobs[n]) terminerJob(st, n, 'done');
        return;
      }
      echecService(st, n, propre ? 'protocol' : (fin.signal ? 'signal' : 'exit-code'), fin);
      return;
    }
    if (propre) {
      if (oui(u.eff.RemainAfterExit)) { setEtat(st, n, 'active', 'exited'); return; }
      journaliser(st, { unite: n, prio: 6, texte: n + ': Deactivated successfully.' });
      if (doitRedemarrer(u, 'success', fin)) { programmerRedemarrage(st, n); return; }
      setEtat(st, n, 'inactive', 'dead');
      return;
    }
    echecService(st, n, fin.signal ? 'signal' : 'exit-code', fin);
  }
  function finCommandeSuivante(st, n, inv, idx) {
    var u = charger(st, n), r = rt(st, n);
    var ligne = arr(u.eff.ExecStart)[idx];
    var l = lancement(st, n, u, ligne);
    if (l.echec) { var pidG = ++st.pidSuivant; r.pid = pidG; l.echec.journal.forEach(function (t) { journaliser(st, { unite: n, prio: 3, texte: t, ident: '(' + nomDe(cheminCommande(ligne)) + ')', pid: pidG }); }); r.echecLancement = l.echec; var f0 = { code: l.echec.code }; journaliser(st, { unite: n, prio: 5, texte: n + ': Main process exited, ' + texteStatut(f0) }); echecService(st, n, 'exit-code', f0); return; }
    var p = l.prog;
    var fin = p.sort ? { apres: lireDuree(p.sort.apres, 0), code: p.sort.code !== undefined ? +p.sort.code : 0, signal: p.sort.signal ? Sig.nom(p.sort.signal) : undefined } : { apres: lireDuree(p.duree, 0), code: 0 };
    r.proc = { inv: inv, t0: st.t, pretInterne: st.t, prog: p, chemin: l.chemin };
    planifier(st, fin.apres, function () { finPrincipal(st, n, inv, fin, { idx: idx }); }, 'sortie');
  }
  /* Restart= (systemd.service(5), tableau « Exit causes and the effect of the Restart=
   * settings ») ; RestartSec= (100 ms par défaut, VM). */
  function doitRedemarrer(u, resultat, fin) {
    var pol = u.eff.Restart || 'no';
    if (pol === 'no' || resultat === 'start-limit-hit') return false;
    if (pol === 'always') return true;
    var propre = resultat === 'success';
    var signalSale = resultat === 'signal';
    if (pol === 'on-success') return propre;
    if (pol === 'on-failure') return !propre;
    if (pol === 'on-abnormal') return signalSale || resultat === 'timeout' || resultat === 'watchdog';
    if (pol === 'on-abort') return signalSale;
    if (pol === 'on-watchdog') return resultat === 'watchdog';
    return false;
  }
  function programmerRedemarrage(st, n) {
    var u = charger(st, n), r = rt(st, n);
    setEtat(st, n, 'activating', 'auto-restart');
    var inv = r.invocation;
    var delai = lireDuree(u.eff.RestartSec, SD_DEFAUTS.RestartSec);
    planifier(st, delai, function () {
      var rr = rt(st, n);
      if (rr.invocation !== inv || rr.sous !== 'auto-restart') return;
      rr.nRestarts++;
      journaliser(st, { unite: n, prio: 6, texte: n + ': Scheduled restart job, restart counter is at ' + rr.nRestarts + '.' });
      frise(st, { type: 'redemarrage', unite: n, n: rr.nRestarts, texte: n + ' : redémarrage automatique n° ' + rr.nRestarts });
      if (!st.jobs[n]) { var id = ++st.jobId; st.jobs[n] = { id: id, unite: n, type: 'restart', etat: 'execution', phase: 'start', t0: st.t, autoRestart: true, cause: 'restart' }; }
      var j = st.jobs[n]; j.autoRestart = true; j.etat = 'execution';
      demarrerService(st, n, j);
    }, 'restart');
  }
  function echecService(st, n, resultat, fin) {
    var r = rt(st, n), u = charger(st, n);
    if (r.resultat === 'success') r.resultat = resultat;
    liberer(st, n);
    journaliser(st, { unite: n, prio: 4, texte: n + ': Failed with result \'' + r.resultat + '\'.' });
    r.invocation++;
    if (doitRedemarrer(u, resultat, fin)) { programmerRedemarrage(st, n); return; }
    setEtat(st, n, 'failed', 'failed');
    if (st.jobs[n] && st.jobs[n].type !== 'stop') {
      journaliser(st, { unite: n, prio: 3, texte: 'Failed to start ' + nomEtDesc(st, n) + '.' });
      terminerJob(st, n, 'failed', { resultat: r.resultat });
    }
  }

  /* ---- H.10 Sockets, timers, montages, périphériques ---- */
  function portDe(ecoute) { var m = /(?:^|:)(\d+)$/.exec(String(ecoute || '').trim()); return m ? +m[1] : String(ecoute); }
  function socketsDe(st, service) {
    return Object.keys(st.charge).filter(function (s) { var u = st.charge[s]; return u.type === 'socket' && u.etatChargement === 'loaded' && !oui(u.eff.Accept) && serviceDeSocket(u) === service; });
  }
  /* systemd.socket(5) : Accept=no → un seul service, « <socket>.service » ou Service= ;
   * Accept=yes → une instance de « <socket>@.service » par connexion. Le service doit exister au
   * démarrage de la socket (VM, chaîne de libsystemd-core : « Socket service %s not loaded,
   * refusing. »). */
  function demarrerSocket(st, n, j) {
    var u = charger(st, n), r = rt(st, n);
    var s = serviceDeSocket(u), su = charger(st, s);
    /* Accept=yes : le modèle n'est cherché qu'à la connexion (VM : la socket écoute sans
     * « x@.service », la première connexion la fait échouer). */
    if (su.etatChargement !== 'loaded' && !oui(u.eff.Accept)) {
      journaliser(st, { unite: n, prio: 3, texte: n + ': Socket service ' + s + ' not loaded, refusing.' });
      /* VM : la socket reste « inactive (dead) », systemctl répond « Job failed. See
       * "journalctl -xe" for details. » (socket_start() refuse, le job échoue). */
      r.socketSansService = s;
      setEtat(st, n, 'inactive', 'dead');
      journaliser(st, { unite: n, prio: 3, texte: 'Failed to listen on ' + nomEtDesc(st, n) + '.' });
      terminerJob(st, n, 'failed', { service: s });
      return;
    }
    var port = portDe(arr(u.eff.ListenStream)[0] || arr(u.eff.ListenDatagram)[0]);
    var occupe = st.ecoutes[port] && st.ecoutes[port] !== n ? st.ecoutes[port] : (st.ports[port] || null);
    if (occupe) {
      journaliser(st, { unite: n, prio: 3, texte: n + ': Failed to create listening socket ([::]:' + port + '): Address already in use' });
      journaliser(st, { unite: n, prio: 3, texte: n + ': Failed to receive listening socket ([::]:' + port + '): Input/output error' });
      journaliser(st, { unite: n, prio: 3, texte: n + ': Failed to listen on sockets: Input/output error' });
      journaliser(st, { unite: n, prio: 4, texte: n + ': Failed with result \'resources\'.' });
      r.resultat = 'resources'; r.portOccupe = occupe;
      setEtat(st, n, 'failed', 'failed');
      journaliser(st, { unite: n, prio: 3, texte: 'Failed to listen on ' + nomEtDesc(st, n) + '.' });
      terminerJob(st, n, 'failed', { port: port });
      return;
    }
    r.port = port; st.ecoutes[port] = n; r.resultat = 'success';
    setEtat(st, n, 'active', 'listening');
    journaliser(st, { unite: n, prio: 6, texte: 'Listening on ' + nomEtDesc(st, n) + '.' });
    terminerJob(st, n, 'done');
  }
  /* Une connexion arrive sur un port (geste du simulateur « connexion PORT »). */
  function connexion(st, port) {
    port = +port;
    var c = { t: st.t, boot: st.boot, port: port, etat: 'refusee', unite: null };
    st.connexions.push(c);
    var sn = st.ecoutes[port];
    if (sn) {
      var su = charger(st, sn);
      var rs = rt(st, sn);
      if (oui(su.eff.Accept)) {
        /* Instance « <n>-<adresse locale>-<adresse distante> », décrite par l'adresse distante
         * (VM : « Started sk@0-127.0.0.1:8090-127.0.0.1:57138.service - 127.0.0.1:57138. ») ;
         * NAccepted compte les connexions acceptées, NConnections celles encore servies. */
        rs.nAcceptees = (rs.nAcceptees || 0) + 1;
        st.portClient = (st.portClient || 57137) + 1;
        var distant = '127.0.0.1:' + st.portClient;
        var gab = serviceDeSocket(su), inst = gab.replace('@.', '@' + (st.instanceSuivante++) + '-127.0.0.1:' + port + '-' + distant + '.');
        /* Modèle absent : la connexion est coupée et la socket échoue en « resources » (VM :
         * « Failed to load connection service unit: No such file or directory »). */
        if (charger(st, gab).etatChargement !== 'loaded') {
          journaliser(st, { unite: sn, prio: 3, texte: sn + ': Failed to load connection service unit: No such file or directory' });
          journaliser(st, { unite: sn, prio: 4, texte: sn + ': Failed with result \'resources\'.' });
          rs.resultat = 'resources'; rs.serviceConnexionAbsent = gab;
          delete st.ecoutes[port];
          setEtat(st, sn, 'failed', 'failed');
          c.etat = 'perdue'; c.socket = sn; c.unite = null;
          frise(st, { type: 'connexion', port: port, unite: null, texte: 'Connexion sur le port ' + port + ' : ' + gab + ' introuvable, connexion coupée, ' + sn + ' échoue' });
          distribuer(st);
          return c;
        }
        st.descInstances = st.descInstances || {}; st.descInstances[inst] = distant;
        c.unite = inst; c.etat = 'en-attente'; c.socket = sn;
        var tr = transaction(st, inst, 'start', { cause: 'socket' });
        if (tr.ok && st.jobs[inst]) st.jobs[inst].parSocket = true;
      } else {
        var s = serviceDeSocket(su);
        c.unite = s; c.etat = 'en-attente'; c.socket = sn;
        var r = rt(st, s);
        if (r.actif !== 'active' && r.actif !== 'activating') {
          frise(st, { type: 'activation-socket', unite: s, socket: sn, texte: 'Connexion sur ' + port + ' : ' + sn + ' démarre ' + s });
          var t2 = transaction(st, s, 'start', { cause: 'socket' });
          if (t2.ok && st.jobs[s]) st.jobs[s].parSocket = true;
        }
      }
    } else {
      var tenu = st.ports[port];
      if (tenu) { c.unite = tenu; c.etat = 'en-attente'; }
    }
    frise(st, { type: 'connexion', port: port, unite: c.unite, texte: 'Connexion sur le port ' + port + (c.unite ? ' → ' + c.unite : ' : personne n\'écoute') });
    distribuer(st);
    return c;
  }
  /* Issue d'une connexion, lue après coup : servie si l'unité qui la reçoit est active et que
   * son programme sait la traiter (descripteur passé par systemd, ou port ouvert lui-même). */
  function issueConnexion(st, c) {
    if (!c.unite && c.etat === 'perdue') return 'perdue';
    if (!c.unite) return 'refusee';
    var r = st.rt[c.unite];
    var p = r && r.proc ? r.proc.prog : null;
    if (c.socket) {
      if (r && (r.actif === 'active' || (r.finProgramme && r.finProgramme.fin.code === 0 && r.proc && r.proc.parSocket)) && p && p.socket) return 'servie';
      if (r && r.actif === 'activating') return 'en-attente';
      return 'perdue';
    }
    if (r && r.actif === 'active' && p && +p.port === c.port) return 'servie';
    return 'refusee';
  }
  SDM.issueConnexion = issueConnexion;

  /* Timers (systemd.timer(5)). Persistent=true : l'instant du dernier déclenchement est gardé
   * sur disque (/var/lib/systemd/timers/stamp-<timer>) ; au démarrage du timer, le service est
   * déclenché tout de suite si un instant de calendrier est passé depuis. Sans fichier, le
   * timer en crée un à l'heure courante (timer.c, timer_start : « The timer has never run
   * before, make sure a stamp file exists ») : un rattrapage suppose donc que le timer ait déjà
   * été démarré une fois en Persistent=true. AccuracySec= (1 min par défaut) n'est pas simulé :
   * le déclenchement tombe à l'instant exact. */
  function prochainTimer(st, n) {
    var u = charger(st, n), r = rt(st, n), m = mur(st), best = Infinity;
    arr(u.eff.OnCalendar).forEach(function (c) { var f = lireCalendrier(c); if (f) best = Math.min(best, f(m) - m); });
    var depuisBoot = st.t - st.bootT;
    arr(u.eff.OnBootSec).concat(arr(u.eff.OnStartupSec)).forEach(function (v) { var d = lireDuree(v, 0) - depuisBoot; if (d >= 0 && !r.bootFait) best = Math.min(best, d); });
    arr(u.eff.OnActiveSec).forEach(function (v) { var d = r.actifDepuis + lireDuree(v, 0) - st.t; if (d >= 0 && !r.actifFait) best = Math.min(best, d); });
    var cible = uniteDeTimer(u), rc = st.rt[cible];
    /* Base de OnUnitActiveSec= : dernière sortie de l'état inactif de l'unité déclenchée
     * (inactive_exit_timestamp) ; un instant déjà servi par le dernier déclenchement attend que
     * l'unité redémarre. */
    arr(u.eff.OnUnitActiveSec).forEach(function (v) {
      var base = rc ? (rc.sortieInactif !== undefined ? rc.sortieInactif : rc.actifDepuis) : undefined;
      if (base === undefined) return;
      var ech = base + lireDuree(v, 0);
      if (r.dernierT !== undefined && ech <= r.dernierT) return;
      best = Math.min(best, Math.max(ech - st.t, 0));
    });
    return best;
  }
  function armerTimer(st, n) {
    var r = rt(st, n), inv = r.invocation;
    var d = prochainTimer(st, n);
    if (d === Infinity) { r.prochain = null; return; }
    r.prochain = mur(st) + d;
    planifier(st, Math.max(d, 1), function () { if (rt(st, n).invocation === inv && rt(st, n).actif === 'active') declencherTimer(st, n, false); }, 'timer');
  }
  function declencherTimer(st, n, rattrapage) {
    var u = charger(st, n), r = rt(st, n), cible = uniteDeTimer(u);
    r.dernierDeclenchement = mur(st); r.dernierT = st.t; r.nDeclenchements = (r.nDeclenchements || 0) + 1;
    if (arr(u.eff.OnBootSec).length || arr(u.eff.OnStartupSec).length) r.bootFait = true;
    if (arr(u.eff.OnActiveSec).length) r.actifFait = true;
    if (oui(u.eff.Persistent)) ecrireStamp(st, n);
    st.declenchements.push({ t: st.t, mur: mur(st), boot: st.boot, timer: n, unite: cible, rattrapage: !!rattrapage });
    frise(st, { type: 'declenchement', unite: cible, timer: n, rattrapage: !!rattrapage, texte: n + ' déclenche ' + cible + (rattrapage ? ' (rattrapage, Persistent=)' : '') });
    transaction(st, cible, 'start', { cause: 'timer' });
    var rcib = rt(st, cible);
    if ((rcib.actif === 'active' || rcib.actif === 'activating') && r.sous !== 'running') setEtat(st, n, 'active', 'running');
    r.invocation++;
    armerTimer(st, n);
  }
  function ecrireStamp(st, n) { st.stamps[n] = mur(st); sdEcrire(st.sys, '/var/lib/systemd/timers/stamp-' + n, ''); }
  function demarrerTimer(st, n, j) {
    var u = charger(st, n), r = rt(st, n);
    var cible = uniteDeTimer(u), cu = charger(st, cible);
    if (cu.etatChargement !== 'loaded') {
      /* timer_start renvoie l'erreur avant tout changement d'état : c'est le job qui échoue,
       * l'unité reste inactive (VM : Result=success, ActiveState=inactive). */
      journaliser(st, { unite: n, prio: 3, texte: n + ': Refusing to start, unit ' + cible + ' to trigger not loaded.' });
      journaliser(st, { unite: n, prio: 3, texte: 'Failed to start ' + nomEtDesc(st, n) + '.' });
      r.timerSansUnite = cible;
      terminerJob(st, n, 'failed', { unite: cible }); return;
    }
    r.invocation++; r.bootFait = false; r.actifFait = false; r.resultat = 'success'; r.timerSansUnite = null; r.dernierT = undefined;
    setEtat(st, n, 'active', 'waiting');
    journaliser(st, { unite: n, prio: 6, texte: 'Started ' + nomEtDesc(st, n) + '.' });
    terminerJob(st, n, 'done');
    var rattrape = false;
    if (oui(u.eff.Persistent)) {
      if (st.stamps[n] !== undefined) {
        var base = st.stamps[n], m = mur(st);
        rattrape = arr(u.eff.OnCalendar).some(function (c) { var f = lireCalendrier(c); return f && f(base) <= m; });
      } else ecrireStamp(st, n);
    }
    if (rattrape) declencherTimer(st, n, true); else armerTimer(st, n);
  }

  /* Montages et périphériques (systemd.mount(5), systemd-fstab-generator(8)). Un montage tiré
   * par fstab dépend de son périphérique (BindsTo= et After=) ; le job du périphérique attend
   * au plus x-systemd.device-timeout= (90 s par défaut, DefaultDeviceTimeoutSec, VM) puis finit
   * en « timeout » (« Timed out waiting for device %s. », VM) ; le montage finit alors en
   * « dependency ». Quand le périphérique apparaît plus tard, un montage de fstab sans noauto
   * est démarré par lui (mount.c, mount_add_device_dependencies : le périphérique « veut » le
   * montage). */
  function demarrerDevice(st, n, j) {
    var r = rt(st, n);
    var chemin = st.devices[n] || n;
    if (st.peripheriques[chemin]) {
      setEtat(st, n, 'active', 'plugged');
      journaliser(st, { unite: n, prio: 6, texte: 'Found device ' + n + ' - ' + chemin + '.' });
      terminerJob(st, n, 'done');
      return;
    }
    r.attenteDepuis = st.t;
    journaliser(st, { unite: n, prio: 6, texte: 'Expecting device ' + n + ' - ' + chemin + '...' });
    var delai = st.delaisDevices[n] || SD_DEFAUTS.DeviceTimeoutSec;
    var id = j.id;
    planifier(st, delai, function () {
      if (!st.jobs[n] || st.jobs[n].id !== id) return;
      /* VM (x-systemd.device-timeout=3s, disque absent) : « X.device: Job X.device/start timed
       * out. », « Timed out waiting for device X.device - /dev/disk/by-uuid/… », puis le job du
       * device finit en « timeout » et ceux qui en dépendent en « dependency ». */
      journaliser(st, { unite: n, prio: 3, texte: n + ': Job ' + n + '/start timed out.' });
      journaliser(st, { unite: n, prio: 3, texte: 'Timed out waiting for device ' + n + ' - ' + chemin + '.' });
      frise(st, { type: 'delai', unite: n, texte: n + ' : périphérique absent après ' + texteDuree(delai) });
      terminerJob(st, n, 'timeout', { peripherique: chemin, delai: delai });
    }, 'device');
  }
  function brancher(st, chemin) {
    var dv = deviceDe(chemin);
    st.peripheriques[dv.chemin] = true;
    st.devices[dv.unite] = dv.chemin;
    var j = st.jobs[dv.unite];
    if (j && j.etat === 'execution') {
      setEtat(st, dv.unite, 'active', 'plugged');
      journaliser(st, { unite: dv.unite, prio: 6, texte: 'Found device ' + dv.unite + ' - ' + dv.chemin + '.' });
      terminerJob(st, dv.unite, 'done');
    } else if (!j) {
      setEtat(st, dv.unite, 'active', 'plugged');
      Object.keys(st.charge).forEach(function (m) {
        var u = st.charge[m];
        if (u.type !== 'mount' || u.etatChargement !== 'loaded' || !u.depuisFstab || u.noauto) return;
        if (deviceDe(u.eff.What).unite === dv.unite && rt(st, m).actif !== 'active') { frise(st, { type: 'montage-auto', unite: m, texte: dv.chemin + ' apparaît : ' + m + ' est monté' }); transaction(st, m, 'start', { cause: 'device' }); }
      });
    }
    distribuer(st);
  }
  function debrancher(st, chemin) {
    var dv = deviceDe(chemin);
    delete st.peripheriques[dv.chemin];
    if (rt(st, dv.unite).actif === 'active') setEtat(st, dv.unite, 'inactive', 'dead');
    distribuer(st);
  }
  function demarrerMount(st, n, j) {
    var u = charger(st, n);
    journaliser(st, { unite: n, prio: 6, texte: 'Mounting ' + nomEtDesc(st, n) + '...' });
    setEtat(st, n, 'active', 'mounted');
    journaliser(st, { unite: n, prio: 6, texte: 'Mounted ' + nomEtDesc(st, n) + '.' });
    st.montes[u.eff.Where || ''] = n;
    terminerJob(st, n, 'done');
  }

  /* ---- H.11 Noyau, démarrage, programmes internes ----
   * bootup(7) : firmware → chargeur (GRUB lit grub.cfg, généré par update-grub depuis
   * /etc/default/grub : GRUB_CMDLINE_LINUX puis GRUB_CMDLINE_LINUX_DEFAULT) → noyau et sa ligne
   * de commande → initramfs (doit contenir le pilote du disque racine ; sinon, script local
   * d'initramfs-tools, relevé dans la VM : « Gave up waiting for ${name} device. Common
   * problems: », puis « ALERT! ${dev_id} does not exist. Dropping to a shell! ») → montage de
   * la racine et switch_root → systemd (PID 1) → cible par défaut (VM : graphical.target) ou
   * celle de la ligne de commande (kernel-command-line(7) : systemd.unit=, rescue, emergency,
   * single, 1, s, S, -b). */
  var SD_NOYAU = '6.12.118+deb13-cloud-amd64';
  var SD_CMDLINE_BASE = 'BOOT_IMAGE=/boot/vmlinuz-' + SD_NOYAU + ' root=PARTUUID=1593293c-a732-44cd-acdb-651f97532215 ro';
  /* Contenu de /etc/default/grub et de la ligne de commande de la VM (relevés). */
  /* Lignes non commentées de /etc/default/grub et des fichiers de /etc/default/grub.d de la VM
   * (clone sb-linux, relevé du 2026-12-04) : le délai effectif 0 vient de 15_timeout.cfg. */
  var SD_GRUB_DEFAUT = 'GRUB_DEFAULT=0\nGRUB_TIMEOUT=5\nGRUB_DISTRIBUTOR=`lsb_release -i -s 2> /dev/null || echo Debian`\nGRUB_CMDLINE_LINUX_DEFAULT=""\nGRUB_CMDLINE_LINUX="console=tty0 console=ttyS0,115200 earlyprintk=ttyS0,115200 consoleblank=0"\nGRUB_TERMINAL_OUTPUT="gfxterm serial"\nGRUB_SERIAL_COMMAND="serial --speed=115200"\n';
  var SD_GRUB_D_DEFAUT = { '10_cloud.cfg': 'GRUB_DISABLE_LINUX_UUID=true\nGRUB_DISABLE_LINUX_PARTUUID=\n', '15_timeout.cfg': 'GRUB_TIMEOUT=0\n' };
  /* Pilotes de stockage qu'update-initramfs met dans l'image avec MODULES=most (défaut de
   * Debian, VM : /etc/initramfs-tools/initramfs.conf) ; avec MODULES=dep, seulement celui du
   * matériel présent au moment de la génération (initramfs.conf(5)). */
  /* Pilotes intégrés au noyau cloud de la VM (/boot/config-6.12.118+deb13-cloud-amd64 :
   * CONFIG_BLK_DEV_NVME=y, alors que virtio_blk et virtio_scsi sont des modules) : ils ne
   * peuvent pas manquer à l'initramfs. */
  var SD_MODULES_INTEGRES = ['nvme'];
  var SD_PILOTES_STOCKAGE = ['ahci', 'nvme', 'virtio_blk', 'virtio_scsi', 'sd_mod', 'mptsas', 'megaraid_sas', 'xen_blkfront'];
  /* grub-mkconfig source /etc/default/grub puis chaque /etc/default/grub.d/*.cfg avec le shell :
   * « $VAR » et « ${VAR} » se développent avec les valeurs déjà lues (hors apostrophes ; VM :
   * GRUB_CMDLINE_LINUX="$GRUB_CMDLINE_LINUX audit=0" dans un .cfg ajoute audit=0). */
  function lireGrub(texte, env) {
    var v = env || {};
    String(texte || '').split('\n').forEach(function (l) {
      var m = /^\s*(GRUB_[A-Z_]+)=(.*)$/.exec(l);
      if (!m) return;
      var val = m[2].trim();
      if (/^'.*'$/.test(val)) val = val.slice(1, -1);
      else {
        if (/^".*"$/.test(val)) val = val.slice(1, -1);
        val = val.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, function (x, a, b) { var k = a || b; return v[k] !== undefined ? v[k] : ''; });
      }
      v[m[1]] = val;
    });
    return v;
  }
  function cmdlineDeGrub(st) {
    var g = lireGrub(sdContenu(st.sys, '/etc/default/grub'), {});
    sdLister(st.sys, '/etc/default/grub.d').filter(function (f) { return /\.cfg$/.test(f); }).sort().forEach(function (f) { lireGrub(sdContenu(st.sys, '/etc/default/grub.d/' + f), g); });
    return (SD_CMDLINE_BASE + ' ' + (g.GRUB_CMDLINE_LINUX || '') + ' ' + (g.GRUB_CMDLINE_LINUX_DEFAULT || '')).replace(/\s+/g, ' ').trim();
  }
  function paramsCmdline(c) {
    var out = {};
    String(c || '').split(/\s+/).filter(Boolean).forEach(function (p) { var e = p.indexOf('='); if (e < 0) out[p] = true; else out[p.slice(0, e)] = p.slice(e + 1); });
    return out;
  }
  /* kernel-command-line(7) : systemd.unit=, emergency (-b), rescue (single, s, S, 1), et les
   * niveaux 2, 3, 4 (multi-user.target) et 5 (graphical.target) ; le dernier mot qui désigne
   * une cible l'emporte (VM : « systemd.unit=graphical.target 3 » → multi-user.target). */
  function cibleDeCmdline(st, c) {
    var cible = null;
    String(c || '').split(/\s+/).filter(Boolean).forEach(function (p) {
      if (/^systemd\.unit=/.test(p)) cible = p.slice(13) || cible;
      else if (p === 'emergency' || p === '-b') cible = 'emergency.target';
      else if (p === 'rescue' || p === 'single' || p === 's' || p === 'S' || p === '1') cible = 'rescue.target';
      else if (p === '2' || p === '3' || p === '4') cible = 'multi-user.target';
      else if (p === '5') cible = 'graphical.target';
    });
    return cible;
  }
  /* Fichiers de configuration « .d » à la manière de systemd (sysctl.d(5), modules-load.d(5)) :
   * un même nom dans /etc cache /run puis /usr/local/lib puis /usr/lib ; tous triés par nom. */
  function fichiersConfD(sys, base) {
    var reps = ['/etc/' + base, '/run/' + base, '/usr/local/lib/' + base, '/usr/lib/' + base], vus = {}, out = [];
    reps.forEach(function (r) { sdLister(sys, r).forEach(function (f) { if (!/\.conf$/.test(f) || vus[f]) return; vus[f] = true; var t = sdContenu(sys, r + '/' + f); if (t !== null) out.push({ nom: f, chemin: r + '/' + f, texte: t }); }); });
    return out.sort(function (a, b) { return a.nom < b.nom ? -1 : a.nom > b.nom ? 1 : 0; });
  }
  function normCle(k) { return String(k).trim().replace(/\//g, '.'); }
  /* systemd-sysctl (sysctl.d(5)) : chaque fichier lu dans l'ordre, la dernière affectation
   * d'une clé l'emporte ; « - » devant une clé : erreur ignorée. */
  function appliquerSysctlD(st) {
    var n = st.noyau, sources = {};
    fichiersConfD(st.sys, 'sysctl.d').forEach(function (f) {
      f.texte.split('\n').forEach(function (l, i) {
        var t = l.trim();
        if (!t || t[0] === '#' || t[0] === ';') return;
        var m = /^(-?)([^=]+?)\s*=\s*(.*)$/.exec(t);
        if (!m) return;
        var k = normCle(m[2]), v = m[3].trim();
        if (!has(n.sysctl, k)) { if (!m[1]) journaliser(st, { unite: 'systemd-sysctl.service', ident: 'systemd-sysctl', pid: 300, prio: 4, texte: 'Couldn\'t write \'' + v + '\' to \'' + k.replace(/\./g, '/') + '\', ignoring: No such file or directory' }); return; }
        n.sysctl[k] = v; sources[k] = { fichier: f.chemin, ligne: i + 1 };
      });
    });
    n.sysctlSources = sources;
    return 0;
  }
  function listeNoireKmod(st) {
    var noir = {}, bloque = {};
    fichiersConfD(st.sys, 'modprobe.d').forEach(function (f) {
      f.texte.split('\n').forEach(function (l, i) {
        var m = /^\s*blacklist\s+(\S+)/.exec(l); if (m) noir[m[1].replace(/-/g, '_')] = { fichier: f.chemin, ligne: i + 1 };
        var m2 = /^\s*install\s+(\S+)\s+\/bin\/(false|true)/.exec(l); if (m2) bloque[m2[1].replace(/-/g, '_')] = { fichier: f.chemin, ligne: i + 1 };
      });
    });
    return { noir: noir, bloque: bloque };
  }
  /* systemd-modules-load (systemd-modules-load.service(8)) : modules de modules-load.d et de
   * modules_load= ; un module en liste noire de kmod n'est pas chargé (VM, chaînes du binaire :
   * « Module '%s' is deny-listed (by kmod) », « … (by kernel) » pour module_blacklist=),
   * un module introuvable est signalé (« Failed to find module '%s' ») sans faire échouer le
   * service (VM : « Finished systemd-modules-load.service » juste après). */
  function chargerModulesD(st) {
    var n = st.noyau, ln = listeNoireKmod(st), p = paramsCmdline(n.cmdline), echec = false;
    var refusNoyau = String(p.module_blacklist || '').split(',').filter(Boolean);
    var demandes = [];
    n.modulesSources = {};
    fichiersConfD(st.sys, 'modules-load.d').forEach(function (f) { f.texte.split('\n').forEach(function (l, i) { var t = l.trim(); if (!t || t[0] === '#' || t[0] === ';') return; var m = t.split(/\s+/)[0].replace(/-/g, '_'); demandes.push(m); n.modulesSources[m] = { fichier: f.chemin, ligne: i + 1 }; }); });
    /* « rd.modules_load= » n'est lu que dans l'initrd (systemd-modules-load.service(8)) ; celui
     * de Debian (initramfs-tools) ne lance pas systemd-modules-load (VM : dummy non chargé). */
    String(p.modules_load || '').split(',').filter(Boolean).forEach(function (m) { demandes.push(m.replace(/-/g, '_')); n.modulesSources[m] = { cmdline: true }; });
    var ident = { unite: 'systemd-modules-load.service', ident: 'systemd-modules-load', pid: 290 };
    demandes.forEach(function (m) {
      if (n.modules.indexOf(m) >= 0) return;
      if (refusNoyau.indexOf(m) >= 0) { journaliser(st, Object.assign({ prio: 6, texte: 'Module \'' + m + '\' is deny-listed (by kernel)' }, ident)); n.refuses[m] = 'noyau'; return; }
      if (ln.noir[m]) { journaliser(st, Object.assign({ prio: 6, texte: 'Module \'' + m + '\' is deny-listed (by kmod)' }, ident)); n.refuses[m] = 'kmod'; return; }
      if (n.modulesDispo.indexOf(m) < 0) { journaliser(st, Object.assign({ prio: 3, texte: 'Failed to find module \'' + m + '\'' }, ident)); n.refuses[m] = 'introuvable'; return; }
      if (ln.bloque[m]) { journaliser(st, Object.assign({ prio: 3, texte: 'Failed to insert module \'' + m + '\': Operation not permitted' }, ident)); echec = true; n.refuses[m] = 'install'; return; }
      n.modules.push(m);
      journaliser(st, Object.assign({ prio: 6, texte: 'Inserted module \'' + m + '\'' }, ident));
    });
    return echec ? 1 : 0;
  }
  /* Ce que font les binaires des unités intégrées : renvoie le comportement du programme. */
  function programmeInterne(st, n, chemin) {
    if (chemin === '/usr/lib/systemd/systemd-modules-load') return st.noyau ? { sort: { apres: 0, code: chargerModulesD(st) } } : { sort: { apres: 0, code: 0 } };
    if (chemin === '/usr/lib/systemd/systemd-sysctl') return st.noyau ? { sort: { apres: 0, code: appliquerSysctlD(st) } } : { sort: { apres: 0, code: 0 } };
    if (chemin === '/usr/lib/systemd/systemd-journald') { st.journalPersistant = journalPersistantConfig(st); return { notify: true }; }
    if (chemin === '/usr/lib/systemd/systemd-sulogin-shell') {
      var mode = n === 'emergency.service' ? 'emergency' : 'rescue';
      st.console.push('You are in ' + mode + ' mode. After logging in, type "journalctl -xb" to view');
      st.console.push('system logs, "systemctl reboot" to reboot, or "exit"');
      st.console.push('to continue bootup.');
      return {};
    }
    return {};
  }
  /* journald.conf(5) : Storage=auto (défaut) écrit dans /var/log/journal seulement si ce
   * répertoire existe, sinon en mémoire (/run/log/journal), perdu au redémarrage ;
   * persistent crée le répertoire ; volatile et none ne gardent rien sur disque. Fichiers
   * lus : /etc/systemd/journald.conf puis les drop-ins journald.conf.d (ordre lexical). VM :
   * journal persistant par /etc/systemd/journald.conf.d/sysbank.conf. */
  function configJournald(st) {
    var storage = 'auto', src = null;
    var fichiers = [{ chemin: '/etc/systemd/journald.conf', texte: sdContenu(st.sys, '/etc/systemd/journald.conf') }];
    var vus = {}, drops = [];
    ['/etc/systemd/journald.conf.d', '/run/systemd/journald.conf.d', '/usr/lib/systemd/journald.conf.d'].forEach(function (r) { sdLister(st.sys, r).forEach(function (f) { if (!/\.conf$/.test(f) || vus[f]) return; vus[f] = true; drops.push({ nom: f, chemin: r + '/' + f, texte: sdContenu(st.sys, r + '/' + f) }); }); });
    drops.sort(function (a, b) { return a.nom < b.nom ? -1 : 1; });
    fichiers.concat(drops).forEach(function (f) {
      if (f.texte === null || f.texte === undefined) return;
      var a = analyserUnite(f.texte);
      a.affectations.forEach(function (x) { if (x.section === 'Journal' && x.cle === 'Storage') { storage = x.valeur; src = { fichier: f.chemin, ligne: x.ligne }; } });
    });
    return { storage: storage, source: src };
  }
  function journalPersistantConfig(st) {
    var c = configJournald(st);
    if (c.storage === 'persistent') { sdMkdir(st.sys, '/var/log/journal'); return true; }
    if (c.storage === 'auto') { var i = sdInode(st.sys, '/var/log/journal', true); return !!(i && i.type === 'd'); }
    return false;
  }
  SDM.configJournald = configJournald;

  /* Générateur de fstab (systemd-fstab-generator(8), systemd.mount(5), « fstab ») : une unité
   * mount par ligne ; sans nofail, local-fs.target la requiert (Requires=) et l'ordonne avant
   * elle ; avec nofail, elle est seulement voulue (Wants=) et non ordonnée ; noauto : rien ;
   * x-systemd.device-timeout= règle l'attente du périphérique. */
  var SD_FS_RESEAU = ['afs', 'ceph', 'cifs', 'smb3', 'smbfs', 'sshfs', 'ncpfs', 'ncp', 'nfs', 'nfs4', 'gfs', 'gfs2', 'glusterfs', 'gpfs', 'pvfs2', 'ocfs2', 'lustre', 'davfs'];
  function lireFstab(texte) {
    var out = [];
    String(texte || '').split('\n').forEach(function (l, i) {
      var t = l.trim();
      if (!t || t[0] === '#') return;
      var c = t.split(/\s+/);
      out.push({ ligne: i + 1, quoi: c[0], ou: c[1], type: c[2] || 'auto', options: (c[3] || 'defaults').split(','), texte: t, colonnes: c.length });
    });
    return out;
  }
  SDM.lireFstab = lireFstab;
  function generer(st) {
    st.generes = {}; st.liensGeneres = {}; st.delaisDevices = {}; st.fstabUnites = {};
    lireFstab(sdContenu(st.sys, '/etc/fstab')).forEach(function (e) {
      if (!e.ou || e.ou === 'none' || e.type === 'swap' || e.ou === '/') return;
      var nom = echapperChemin(e.ou) + '.mount';
      var nofail = e.options.indexOf('nofail') >= 0, noauto = e.options.indexOf('noauto') >= 0;
      var delai = null;
      e.options.forEach(function (o) { var m = /^x-systemd\.device-timeout=(.+)$/.exec(o); if (m) delai = lireDuree(m[1], SD_DEFAUTS.DeviceTimeoutSec); });
      /* VM (systemctl cat d'unités générées) : What= devient le chemin /dev/disk/by-uuid/… ;
       * les options x-systemd.* sont retirées et Options= est omise si elle se réduit à
       * « defaults » ; nofail reste dans Options=. Les lignes systemd-fsck@ et blockdev@ du
       * générateur ne sont pas modélisées. */
      var opts = e.options.filter(function (o) { return !/^x-systemd\./.test(o); }).join(',');
      var quoi = /^(UUID|LABEL|PARTUUID)=/.test(e.quoi) ? deviceDe(e.quoi).chemin : e.quoi;
      /* Système de fichiers réseau (fstype_is_network) ou option _netdev : rattaché à
       * remote-fs.target, qui n'envoie pas en mode d'urgence (VM : Before=remote-fs.target,
       * RequiredBy=remote-fs.target ; systemd.mount(5), « _netdev »). */
      var reseau = SD_FS_RESEAU.indexOf(e.type) >= 0 || e.options.indexOf('_netdev') >= 0;
      var cibleFs = reseau ? 'remote-fs.target' : 'local-fs.target';
      st.generes[nom] = '# Automatically generated by systemd-fstab-generator\n\n[Unit]\nDocumentation=man:fstab(5) man:systemd-fstab-generator(8)\nSourcePath=/etc/fstab\n' + (nofail ? '' : 'Before=' + cibleFs + '\n') + '\n[Mount]\nWhat=' + quoi + '\nWhere=' + e.ou + '\nType=' + e.type + '\n' + (opts && opts !== 'defaults' ? 'Options=' + opts + '\n' : '');
      st.fstabUnites[nom] = { ligne: e.ligne, nofail: nofail, noauto: noauto, quoi: e.quoi, ou: e.ou };
      if (/^(\/dev\/|UUID=|LABEL=|PARTUUID=)/.test(e.quoi)) { var dv = deviceDe(e.quoi); st.devices[dv.unite] = dv.chemin; if (delai !== null) st.delaisDevices[dv.unite] = delai; }
      if (!noauto) { st.liensGeneres[cibleFs] = st.liensGeneres[cibleFs] || { Wants: [], Requires: [] }; st.liensGeneres[cibleFs][nofail ? 'Wants' : 'Requires'].push(nom); }
      /* remote-fs.target est activée par défaut ([Install] WantedBy=multi-user.target). */
      if (reseau) { st.liensGeneres['multi-user.target'] = st.liensGeneres['multi-user.target'] || { Wants: [], Requires: [] }; if (st.liensGeneres['multi-user.target'].Wants.indexOf('remote-fs.target') < 0) st.liensGeneres['multi-user.target'].Wants.push('remote-fs.target'); }
    });
  }
  function marquerFstab(st) {
    Object.keys(st.fstabUnites).forEach(function (nom) { var u = charger(st, nom); u.depuisFstab = true; u.noauto = st.fstabUnites[nom].noauto; u.ligneFstab = st.fstabUnites[nom].ligne; u.nofail = st.fstabUnites[nom].nofail; });
  }
  function cibleParDefaut(st) {
    var i = sdInode(st.sys, '/etc/systemd/system/default.target', false);
    if (i && i.type === 'l') return nomDe(i.cible);
    return st.cibleDefaut;
  }
  /* Redémarrage. opts.horsTension : durée (ms) pendant laquelle la machine reste éteinte. */
  function redemarrer(st, opts) {
    opts = opts || {};
    if (st.journalPersistant === false) st.journal = st.journal.filter(function (e) { return e.boot !== st.boot; });
    st.horsTension += opts.horsTension || 0;
    st.t += 2000; st.boot++; st.bootT = st.t;
    st.rt = {}; st.jobs = {}; st.file = []; st.charge = {}; st.ecoutes = {}; st.ports = {}; st.montes = {}; st.secours = null; st.console = [];
    sdViderRun(st.sys);
    var d = { boot: st.boot, t: st.t, mur: mur(st), etapes: [], echec: null, cible: null, atteintes: [], secours: null };
    st.demarrages.push(d);
    function etape(nom, ok, info) { d.etapes.push(Object.assign({ nom: nom, ok: ok, t: st.t }, info || {})); frise(st, { type: 'etape', etape: nom, ok: ok, texte: 'Démarrage : ' + nom + (ok ? '' : ' échoue') }); }
    var n = st.noyau;
    if (n) {
      etape('firmware', true);
      n.cmdline = (n.grubCfg + (n.menuPonctuel ? ' ' + n.menuPonctuel : '')).replace(/\s+/g, ' ').trim();
      n.menuPonctuel = null;
      etape('chargeur', true, { cmdline: n.cmdline });
      sdEcrire(st.sys, '/proc/cmdline', n.cmdline + '\n');
      n.sysctl = clone(n.sysctlDefauts); n.sysctlSources = {}; n.modules = n.modulesAuto.slice(); n.refuses = {};
      journaliser(st, { ident: 'kernel', pid: 0, noyau: true, prio: 5, texte: 'Linux version ' + SD_NOYAU + ' (debian-kernel@lists.debian.org) (x86_64-linux-gnu-gcc-14 (Debian 14.2.0-19) 14.2.0, GNU ld (GNU Binutils for Debian) 2.44) #1 SMP PREEMPT_DYNAMIC Debian 6.12.118-1 (2026-11-20)' });
      journaliser(st, { ident: 'kernel', pid: 0, noyau: true, prio: 6, texte: 'Command line: ' + n.cmdline });
      etape('noyau', true);
      if (n.racineApres) { n.racine = n.racineApres; n.racineApres = null; }
      var pilote = n.racine && n.racine.controleur;
      if (pilote && n.initramfs.indexOf(pilote) < 0 && n.integres.indexOf(pilote) < 0) {
        var dev = n.racine.uuid ? 'UUID=' + n.racine.uuid : '/dev/' + (pilote === 'nvme' ? 'nvme0n1p1' : /^(virtio_scsi|sd_mod|ahci|mptsas|megaraid_sas)$/.test(pilote) ? 'sda1' : 'vda1');
        st.console = ['Gave up waiting for root file system device.  Common problems:', ' - Boot args (cat /proc/cmdline)', '   - Check rootdelay= (did the system wait long enough?)', ' - Missing modules (cat /proc/modules; ls /dev)', 'ALERT!  ' + dev + ' does not exist.  Dropping to a shell!', '', '', 'BusyBox v1.37.0 (Debian 1:1.37.0-6) built-in shell (ash)', 'Enter \'help\' for a list of built-in commands.', '', '(initramfs) '];
        st.console.forEach(function (l) { if (l.trim()) journaliser(st, { ident: 'kernel', pid: 0, noyau: true, prio: 3, texte: l }); });
        etape('initramfs', false, { pilote: pilote });
        d.echec = { etape: 'initramfs', pilote: pilote };
        st.journalPersistant = false;
        return d;
      }
      etape('initramfs', true);
      etape('racine', true);
    }
    generer(st);
    marquerFstab(st);
    st.journalPersistant = journalPersistantConfig(st);
    var cmd = n ? cibleDeCmdline(st, n.cmdline) : null;
    var cible = cmd || cibleParDefaut(st);
    d.cible = cible; d.parCmdline = !!cmd;
    if (n) etape('systemd', true, { cible: cible });
    journaliser(st, { prio: 6, texte: 'systemd 257.13-1~deb13u1 running in system mode (+PAM +AUDIT +SELINUX +APPARMOR +IMA +IPE +SMACK +SECCOMP +GCRYPT -GNUTLS +OPENSSL +ACL +BLKID +CURL +ELFUTILS +FIDO2 +IDN2 -IDN +IPTC +KMOD +LIBCRYPTSETUP +LIBCRYPTSETUP_PLUGINS +LIBFDISK +PCRE2 +PWQUALITY +P11KIT +QRENCODE +TPM2 +BZIP2 +LZ4 +XZ +ZLIB +ZSTD +BPF_FRAMEWORK +BTF -XKBCOMMON -UTMP +SYSVINIT +LIBARCHIVE)' });
    var tr = transaction(st, cible, 'start', { mode: 'isolate', cause: 'boot' });
    if (!tr.ok) { d.echec = { etape: 'systemd', message: tr.message }; journaliser(st, { prio: 2, texte: 'Failed to isolate default target: ' + tr.message }); return d; }
    avancerJusqua(st, function () { return sansJob(st); }, opts.max || 900000);
    d.atteintes = Object.keys(st.rt).filter(function (k) { return /\.target$/.test(k) && st.rt[k].actif === 'active'; }).sort();
    d.secours = st.secours;
    d.duree = st.t - d.t;
    if (n) {
      ['sysinit.target', 'basic.target', cible].forEach(function (c) { etape(c, d.atteintes.indexOf(c) >= 0); });
    }
    return d;
  }
  SDM.redemarrer = redemarrer;

  /* ---- H.12 Construction de l'état systemd d'une machine ----
   * def (clé « systemd » d'une machine, ou l'exercice unites-systemd / demarrage) :
   *   programmes : { chemin: { pret_apres, fork, notify, socket, port, sort: {apres, code |
   *     signal}, besoin_env, besoin_fichier, exige_pret, ignore_sigterm, journal, existe,
   *     executable, infini, duree } }
   *   peripheriques : [« UUID=… », « /dev/vdb1 »] présents ; fstab : texte ou lignes ;
   *   journald : { Storage, var_log_journal } ; horloge : « 2026-12-04 08:40 » ;
   *   etat : { actives: [unités démarrées], activees: [unités activées par enable], stamps:
   *     { timer: horloge du dernier déclenchement } } ;
   *   noyau (démarrage) : { materiel: { racine: { controleur, uuid }, racine_apres_reboot },
   *     initramfs: [modules], modules_dispo: [...], modules_charges: [...], sysctl: {défauts},
   *     sysctl_courant: {valeurs posées à chaud} }. */
  function lireHorloge(h) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(h || '').trim());
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    var m2 = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(h || '').trim());
    if (m2) return Date.UTC(2026, 11, 4, +m2[1], +m2[2], +(m2[3] || 0));
    return Date.UTC(2026, 11, 4, 8, 40, 0);
  }
  SDM.lireHorloge = lireHorloge;
  function construireSd(sys, def) {
    def = def || {};
    var st = {
      sys: sys, def: def, t: 0, bootT: 0, mur0: lireHorloge(def.horloge), horsTension: 0, boot: 1, seq: 0,
      file: [], charge: {}, rt: {}, jobs: {}, jobId: 0, jobsFinis: [], journal: [], evenements: [],
      programmes: {}, peripheriques: {}, devices: {}, delaisDevices: {}, generes: {}, liensGeneres: {}, fstabUnites: {},
      connexions: [], ecoutes: {}, ports: {}, montes: {}, stamps: {}, declenchements: [], demarrages: [], console: [],
      pidSuivant: 2000, instanceSuivante: 0, cibleDefaut: def.cible_defaut || 'graphical.target', secours: null, journalPersistant: null, historiqueCommandes: []
    };
    Object.keys(def.programmes || {}).forEach(function (c) {
      var p = def.programmes[c] || {};
      st.programmes[normaliser(c)] = clone(p);
      if (p.existe === false || sdExiste(sys, c)) return;
      sdEcrire(sys, c, '#!/bin/sh\n# programme simulé\n');
      var i = sdInode(sys, c, false); i.mode = Mode.lire(p.executable === false ? '0644' : (p.mode || '0755'));
    });
    if (def.fstab !== undefined) sdEcrire(sys, '/etc/fstab', Array.isArray(def.fstab) ? def.fstab.join('\n') + '\n' : String(def.fstab));
    arr(def.peripheriques).forEach(function (p) { st.peripheriques[deviceDe(p).chemin] = true; });
    if (def.journald) {
      if (def.journald.Storage && sdContenu(sys, '/etc/systemd/journald.conf') === null) sdEcrire(sys, '/etc/systemd/journald.conf', '[Journal]\nStorage=' + def.journald.Storage + '\n');
      if (def.journald.var_log_journal) sdMkdir(sys, '/var/log/journal');
    }
    var nd = def.noyau;
    if (nd) {
      if (sdContenu(sys, '/etc/default/grub') === null) { sdEcrire(sys, '/etc/default/grub', SD_GRUB_DEFAUT); Object.keys(SD_GRUB_D_DEFAUT).forEach(function (f) { if (sdContenu(sys, '/etc/default/grub.d/' + f) === null) sdEcrire(sys, '/etc/default/grub.d/' + f, SD_GRUB_D_DEFAUT[f]); }); }
      var mat = nd.materiel || {};
      st.noyau = {
        racine: clone(mat.racine || { controleur: 'virtio_blk' }), racineApres: clone(mat.racine_apres_reboot || null),
        initramfs: arr(nd.initramfs).length ? arr(nd.initramfs).slice() : SD_PILOTES_STOCKAGE.slice(),
        integres: nd.modules_integres !== undefined ? arr(nd.modules_integres) : SD_MODULES_INTEGRES.slice(), modulesDispo: arr(nd.modules_dispo).concat(SD_PILOTES_STOCKAGE).concat(arr(nd.initramfs)),
        modulesAuto: arr(nd.modules_auto), sysctlDefauts: clone(nd.sysctl || {}), sysctl: {}, sysctlSources: {}, modules: [], refuses: {},
        grubCfg: nd.grub_cfg || null, menuPonctuel: null, cmdline: ''
      };
      if (!st.noyau.grubCfg) st.noyau.grubCfg = cmdlineDeGrub(st);
      if (nd.grub_cfg === undefined && nd.cmdline_courante) st.noyau.grubCfg = nd.cmdline_courante;
    }
    /* Machine déjà démarrée : unités intégrées actives, fstab générée, unités activées et
     * actives démarrées (sans rejouer tout le démarrage). */
    if (st.noyau) {
      var n = st.noyau;
      n.cmdline = (nd.cmdline_courante || n.grubCfg);
      sdEcrire(sys, '/proc/cmdline', n.cmdline + '\n');
      n.sysctl = clone(n.sysctlDefauts); n.modules = n.modulesAuto.slice();
      appliquerSysctlD(st); chargerModulesD(st);
      Object.keys(nd.sysctl_courant || {}).forEach(function (k) { n.sysctl[normCle(k)] = String(nd.sysctl_courant[k]); n.sysctlChaud = n.sysctlChaud || {}; n.sysctlChaud[normCle(k)] = true; });
      arr(nd.modules_charges).forEach(function (m) { if (n.modules.indexOf(m) < 0) n.modules.push(m); });
    }
    generer(st);
    st.enDemarrage0 = true;
    ['-.slice', 'system.slice', 'local-fs-pre.target', 'local-fs.target', 'swap.target', 'systemd-journald.service', 'systemd-modules-load.service', 'systemd-sysctl.service', 'sysinit.target', 'sockets.target', 'timers.target', 'paths.target', 'slices.target', 'basic.target', 'network.target', 'network-online.target', 'time-set.target', 'getty.target', 'multi-user.target', 'graphical.target'].forEach(function (k) {
      var r = rt(st, k); r.actif = 'active'; r.sous = /\.service$/.test(k) ? (k === 'systemd-journald.service' ? 'running' : 'exited') : 'active'; r.actifDepuis = 0; r.actifMur = st.mur0;
    });
    marquerFstab(st);
    Object.keys(st.fstabUnites).forEach(function (m) { var f = st.fstabUnites[m]; if (f.noauto) return; var dv = /^(\/dev\/|UUID=|LABEL=|PARTUUID=)/.test(f.quoi) ? deviceDe(f.quoi) : null; if (!dv || st.peripheriques[dv.chemin]) { var r = rt(st, m); r.actif = 'active'; r.sous = 'mounted'; st.montes[f.ou] = m; if (dv) { var rd = rt(st, dv.unite); rd.actif = 'active'; rd.sous = 'plugged'; } } });
    st.journalPersistant = journalPersistantConfig(st);
    st.enDemarrage0 = false;
    var et = def.etat || {};
    Object.keys(et.stamps || {}).forEach(function (k) { st.stamps[k] = lireHorloge(et.stamps[k]); sdEcrire(sys, '/var/lib/systemd/timers/stamp-' + k, ''); });
    arr(et.activees).forEach(function (u) { activer(st, u, { silencieux: true }); });
    arr(et.masquees).forEach(function (u) { sdLien(sys, '/etc/systemd/system/' + u, '/dev/null'); });
    st.charge = {};
    arr(et.charge).forEach(function (u) { charger(st, u); });
    arr(et.actives).forEach(function (u) { transaction(st, u, 'start', { cause: 'depart' }); avancerJusqua(st, function () { return sansJob(st); }, 600000); });
    if (et.duree_depart !== undefined) avancer(st, lireDuree(et.duree_depart, 0));
    arr(et.commandes).forEach(function (l) { commandeSd(st, l); });
    st.t0Exercice = st.t;
    st.marqueJournal = st.journal.length;
    return st;
  }
  SDM.construire = construireSd;

  /* ---- H.13 Commandes : systemctl, journalctl, systemd-analyze, noyau, gestes ----
   * Formats relevés dans la VM le 2026-12-04 (systemctl status, list-dependencies, show -p,
   * --failed, is-active ; journalctl ; systemd-analyze critical-chain et verify ; lsmod,
   * sysctl). Messages d'échec de `systemctl start` : table de systemctl (bus-wait-for-jobs.c,
   * « Job for %s failed because … ») ; VM : « Job for … failed because a timeout was
   * exceeded. », « … because the control process exited with error code. ». */
  var SD_EXPLICATIONS = { resources: 'of unavailable resources or another system error', protocol: 'the service did not take the steps required by its unit configuration', timeout: 'a timeout was exceeded', 'exit-code': 'the control process exited with error code', signal: 'a fatal signal was delivered to the control process', 'core-dump': 'a fatal signal was delivered causing the control process to dump core', watchdog: 'the service failed to send watchdog ping', 'start-limit-hit': 'start of the service was attempted too often' };
  function avertissementRecharge(st, n) { return 'Warning: The unit file, source configuration file or drop-ins of ' + n + ' changed on disk. Run \'systemctl daemon-reload\' to reload units.'; }
  function nomComplet(n) { n = String(n); return /\.(service|socket|timer|target|mount|device|slice|scope|path|swap|automount)$/.test(n) ? n : n + '.service'; }
  /* Nom d'alias : un lien, dans un répertoire d'unités, vers un fichier d'un autre nom ; il
   * désigne cette unité-là (VM : « systemctl status webalias » → « ○ al.service »). */
  function nomCanonique(st, n) {
    for (var i = 0; i < SD_REPERTOIRES.length; i++) {
      var ino = sdInode(st.sys, SD_REPERTOIRES[i] + '/' + n, false);
      if (!ino) continue;
      if (ino.type === 'l' && ino.cible !== '/dev/null' && nomDe(ino.cible) !== n && typeUnite(nomDe(ino.cible)) === typeUnite(n)) return nomDe(ino.cible);
      return n;
    }
    return n;
  }
  SDM.nomCanonique = nomCanonique;
  function etatFichier(st, n) {
    var u = charger(st, n);
    if (u.etatChargement === 'masked') return 'masked';
    if (u.etatChargement === 'not-found') return null;
    if (nomCanonique(st, n) !== n) return 'alias';
    var liens = false, liensRun = false;
    SD_REPERTOIRES.forEach(function (rep) { sdLister(st.sys, rep).forEach(function (d) { if (/\.(wants|requires)$/.test(d) && sdExiste(st.sys, rep + '/' + d + '/' + n)) { if (rep.indexOf('/run/') === 0) liensRun = true; else liens = true; } }); });
    if (liens) return 'enabled';
    /* Lien sous /run seulement : « enabled-runtime » (VM, systemctl enable --runtime). */
    if (liensRun) return 'enabled-runtime';
    var disque = chargerDepuisDisque(st, n);
    var inst = ['WantedBy', 'RequiredBy', 'Alias', 'Also', 'UpheldBy'].some(function (k) { return arr(disque.eff[k]).length; });
    if (u.integree || u.fichier && u.fichier.indexOf(SD_GENERATEUR) === 0) return u.fichier && u.fichier.indexOf(SD_GENERATEUR) === 0 ? 'generated' : 'static';
    /* [Install] réduit à Also= : « indirect » (VM, code 0). */
    if (inst && !['WantedBy', 'RequiredBy', 'Alias', 'UpheldBy'].some(function (k) { return arr(disque.eff[k]).length; })) return 'indirect';
    return inst ? 'disabled' : 'static';
  }
  SDM.etatFichier = etatFichier;
  var SD_SANS_INSTALL = ['The unit files have no installation config (WantedBy=, RequiredBy=, UpheldBy=,', 'Also=, or Alias= settings in the [Install] section, and DefaultInstance= for', 'template units). This means they are not meant to be enabled or disabled using systemctl.', ' ', 'Possible reasons for having these kinds of units are:', '• A unit may be statically enabled by being symlinked from another unit\'s', '  .wants/, .requires/, or .upholds/ directory.', '• A unit\'s purpose may be to act as a helper for some other unit which has', '  a requirement dependency on it.', '• A unit may be started when needed via activation (socket, path, timer,', '  D-Bus, udev, scripted systemctl call, ...).', '• In case of template units, the unit is meant to be enabled with some', '  instance name specified.'];
  /* systemctl enable : lit la section [Install] sur le disque (pas la configuration chargée),
   * crée les liens, puis recharge le gestionnaire (systemctl(1), enable : « … followed by a
   * daemon-reload »). Format du message : VM, « Created symlink '%s' → '%s'. ». */
  function activer(st, n, opts) {
    opts = opts || {};
    var d = chargerDepuisDisque(st, n), out = [];
    if (d.etatChargement === 'not-found') return { lignes: ['Failed to enable unit: Unit ' + n + ' does not exist'], statut: 1 };
    if (d.etatChargement === 'masked') return { lignes: ['Failed to enable unit: Unit ' + n + ' is masked.'], statut: 1 };
    var cibles = [];
    arr(d.eff.WantedBy).forEach(function (t) { cibles.push({ dir: t + '.wants' }); });
    arr(d.eff.RequiredBy).forEach(function (t) { cibles.push({ dir: t + '.requires' }); });
    var alias = arr(d.eff.Alias);
    if (!cibles.length && !alias.length && !arr(d.eff.Also).length) { st.sansInstall = st.sansInstall || {}; st.sansInstall[n] = true; return { lignes: SD_SANS_INSTALL.slice(), statut: 0, sansInstall: true }; }
    var cibleLien = d.fichier;
    /* Les alias d'abord, puis les liens .wants/.requires (VM, ordre des « Created symlink »). */
    alias.forEach(function (a) { var ch = '/etc/systemd/system/' + a; var ia = sdInode(st.sys, ch, false); if (ia && ia.type === 'l' && ia.cible === cibleLien) return; sdLien(st.sys, ch, cibleLien); out.push('Created symlink \'' + ch + '\' → \'' + cibleLien + '\'.'); });
    cibles.forEach(function (c) {
      var ch = '/etc/systemd/system/' + c.dir + '/' + n;
      var i = sdInode(st.sys, ch, false);
      if (i && i.type === 'l' && i.cible === cibleLien) return;
      sdLien(st.sys, ch, cibleLien);
      out.push('Created symlink \'' + ch + '\' → \'' + cibleLien + '\'.');
    });
    arr(d.eff.Also).forEach(function (a) { out = out.concat(activer(st, a, { silencieux: true, sansRecharge: true }).lignes); });
    if (!opts.sansRecharge && !opts.silencieux) rechargerGestionnaire(st);
    return { lignes: out, statut: 0 };
  }
  function desactiver(st, n) {
    var out = [];
    /* Les liens d'alias déclarés dans [Install] partent aussi (VM : « Removed
     * '/etc/systemd/system/webalias.service'. » avant le lien .wants). */
    var dd = chargerDepuisDisque(st, n);
    arr(dd.eff.Alias).forEach(function (a) { SD_REPERTOIRES.slice(0, 2).forEach(function (rep) { var ch = rep + '/' + a, ia = sdInode(st.sys, ch, false); if (ia && ia.type === 'l' && nomDe(ia.cible) === n) { sdSupprimer(st.sys, ch); out.push('Removed \'' + ch + '\'.'); } }); });
    SD_REPERTOIRES.slice(0, 2).forEach(function (rep) {
      sdLister(st.sys, rep).forEach(function (d) {
        if (!/\.(wants|requires)$/.test(d)) return;
        var ch = rep + '/' + d + '/' + n;
        if (sdExiste(st.sys, ch)) { sdSupprimer(st.sys, ch); out.push('Removed \'' + ch + '\'.'); }
      });
    });
    rechargerGestionnaire(st);
    return { lignes: out, statut: 0 };
  }
  /* daemon-reload : relit toutes les unités chargées et relance les générateurs (fstab) ;
   * l'état d'exécution des unités est gardé (systemctl(1), daemon-reload). */
  function rechargerGestionnaire(st) {
    var noms = Object.keys(st.charge);
    st.charge = {};
    generer(st);
    noms.forEach(function (n) { charger(st, n); });
    marquerFstab(st);
    frise(st, { type: 'daemon-reload', texte: 'daemon-reload : configuration relue depuis le disque' });
    journaliser(st, { prio: 6, texte: 'Reload requested from client PID 3001 (\'systemctl\') (unit session-1.scope)...' });
    journaliser(st, { prio: 6, texte: 'Reloading...' });
    journaliser(st, { prio: 6, texte: 'Reloading finished in 120 ms.' });
    st.rechargements = (st.rechargements || 0) + 1;
  }
  SDM.recharger = rechargerGestionnaire;

  /* Lancement d'un job depuis systemctl : attend la fin du job de l'unité demandée, comme la
   * commande (bloquante sans --no-block), au plus 10 minutes de temps simulé. */
  function systemctlJob(st, n, type, sansBloquer) {
    var out = [];
    if (modifieSurDisque(st, n)) out.push(avertissementRecharge(st, n));
    var u = charger(st, n);
    if (type !== 'stop' && u.etatChargement !== 'loaded') {
      var verbe = type === 'restart' ? 'restart' : 'start';
      return { lignes: out.concat(['Failed to ' + verbe + ' ' + n + ': ' + messageChargement(u)].concat(u.etatChargement === 'not-found' ? [] : u.etatChargement === 'bad-setting' ? ['See system logs and \'systemctl status ' + n + '\' for details.'] : [])), statut: u.etatChargement === 'not-found' ? 5 : 1 };
    }
    if (type === 'stop' && u.etatChargement === 'not-found') return { lignes: out.concat(['Failed to stop ' + n + ': Unit ' + n + ' not loaded.']), statut: 5 };
    var tr = transaction(st, n, type, { commande: 'systemctl ' + type + ' ' + n });
    if (!tr.ok) return { lignes: out.concat(['Failed to ' + (type === 'restart' ? 'restart' : type) + ' ' + n + ': ' + tr.message]), statut: tr.erreur && tr.erreur.etatChargement === 'not-found' ? 5 : 1 };
    if (sansBloquer || tr.ancre === null) { distribuer(st); return { lignes: out, statut: 0 }; }
    var id = tr.ancre;
    avancerJusqua(st, function () { return !Object.keys(st.jobs).some(function (k) { return st.jobs[k].id === id; }); }, 600000);
    /* Ce qui arrive au même instant se joue avant de rendre la main : un programme qui meurt dès
     * son départ est en échec quand la commande suivante est tapée (VM : restart, puis
     * reset-failed, trouve l'unité failed). */
    avancer(st, 0);
    var fin = st.jobsFinis.filter(function (x) { return x.id === id; })[0];
    if (!fin) return { lignes: out, statut: 0, enCours: true };
    if (fin.resultat === 'done' || fin.resultat === 'skipped') return { lignes: out, statut: 0 };
    if (fin.resultat === 'dependency') return { lignes: out.concat(['A dependency job for ' + n + ' failed. See \'journalctl -xe\' for details.']), statut: 1 };
    if (fin.resultat === 'canceled') return { lignes: out.concat(['Job for ' + n + ' canceled.']), statut: 1 };
    if (fin.resultat === 'timeout') return { lignes: out.concat(['Job for ' + n + ' timed out.']), statut: 1 };
    /* VM : une unité autre qu'un service répond « Job failed. See "journalctl -xe" for
     * details. » (socket dont le service manque). */
    if (!/\.service$/.test(n)) return { lignes: out.concat(['Job failed. See "journalctl -xe" for details.']), statut: 1 };
    var res = rt(st, n).resultat, ex = SD_EXPLICATIONS[res];
    var l3 = [ex ? 'Job for ' + n + ' failed because ' + ex + '.' : 'Job for ' + n + ' failed.', 'See "systemctl status ' + n + '" and "journalctl -xeu ' + n + '" for details.'];
    if (res === 'start-limit-hit') l3.push('To force a start use "systemctl reset-failed ' + n + '"', 'followed by "systemctl start ' + n + '" again.');
    return { lignes: out.concat(l3), statut: 1 };
  }
  function depuis(st, tMs) { return relatif(st.t - tMs, 'ago'); }
  function relatif(ms, suffixe) {
    var d = Math.max(0, Math.round(ms)), H = 3600000, M = 60000, S = 1000, D = 24 * H;
    var t;
    if (d >= 2 * D) t = Math.floor(d / D) + ' days ' + Math.floor((d % D) / H) + 'h';
    else if (d >= 25 * H) t = '1 day ' + Math.floor((d - D) / H) + 'h';
    else if (d >= 6 * H) t = Math.floor(d / H) + 'h';
    else if (d >= H) t = Math.floor(d / H) + 'h ' + Math.floor((d % H) / M) + 'min';
    else if (d >= 5 * M) t = Math.floor(d / M) + 'min';
    else if (d >= M) t = Math.floor(d / M) + 'min ' + Math.floor((d % M) / S) + 's';
    else if (d >= S) t = Math.floor(d / S) + 's';
    else t = d + 'ms';
    return t + ' ' + suffixe;
  }
  function reste(ms) { return relatif(ms, 'left'); }
  function puce(r) { return r.actif === 'failed' ? '×' : (r.actif === 'active' || r.actif === 'activating' || r.actif === 'deactivating' || r.actif === 'reloading') ? '●' : '○'; }
  function renderStatus(st, n, nLignes) {
    var u = charger(st, n), r = rt(st, n), out = [];
    if (u.etatChargement === 'not-found' && r.actif === 'inactive') return { lignes: ['Unit ' + n + ' could not be found.'], statut: 4 };
    var frais = ramassee(st, n);
    out.push(puce(r) + ' ' + n + (u.description && u.description !== n ? ' - ' + u.description : ''));
    if (u.etatChargement === 'masked') out.push('     Loaded: masked (Reason: Unit ' + n + ' is masked.)');
    else if (u.etatChargement === 'bad-setting') out.push('     Loaded: bad-setting (Reason: Unit ' + n + ' has a bad unit file setting.)');
    else if (u.etatChargement === 'not-found') out.push('     Loaded: not-found (Reason: Unit ' + n + ' not found.)');
    else {
      /* VM : « (chemin; static) » ; « (chemin; enabled; preset: enabled) » pour une unité
       * qui a une section [Install] (preset Debian : tout activer). */
      var ef = etatFichier(st, n) || 'static';
      out.push('     Loaded: loaded (' + (u.fichier || '') + '; ' + ef + (ef === 'enabled' || ef === 'disabled' || ef === 'enabled-runtime' || ef === 'indirect' ? '; preset: enabled' : '') + ')');
    }
    if (u.dropins.length) {
      var parRep = {};
      u.dropins.forEach(function (d) { var rep = parentDe(d); (parRep[rep] = parRep[rep] || []).push(nomDe(d)); });
      Object.keys(parRep).forEach(function (rep, i) {
        out.push((i ? '             ' : '    Drop-In: ') + rep);
        parRep[rep].forEach(function (f, k) { out.push('             ' + (k === parRep[rep].length - 1 ? '└─' : '├─') + f); });
      });
    }
    var sinceT = r.actif === 'active' ? r.actifDepuis : r.actif === 'inactive' || r.actif === 'failed' ? r.inactifDepuis : r.historique.length ? r.historique[r.historique.length - 1].t : undefined;
    if (frais) sinceT = undefined;
    var depuisTxt = sinceT !== undefined ? ' since ' + dateStatus(st.mur0 + sinceT + st.horsTension) + '; ' + depuis(st, sinceT) : '';
    /* systemctl-show.c : « (sous-état) » seulement s'il diffère de l'état, « (Result: …) » dès
     * que Result n'est pas success (VM : « Active: failed (Result: exit-code) since … »). */
    var res = r.resultat !== 'success' && !frais ? ' (Result: ' + r.resultat + ')' : '';
    out.push('     Active: ' + r.actif + (r.sous !== r.actif ? ' (' + r.sous + ')' : '') + res + depuisTxt);
    /* « Triggers: » et « TriggeredBy: » : la puce est toujours « ● » (systemctl-show.c :
     * GLYPH_BLACK_CIRCLE, seule la couleur suit l'état ; VM : « Triggers: ● t.service » pour un
     * service inactif). */
    if (u.type === 'service') {
      var declencheurs = Object.keys(st.charge).filter(function (k) { var v = st.charge[k]; return v.etatChargement === 'loaded' && ((v.type === 'timer' && uniteDeTimer(v) === n) || (v.type === 'socket' && !oui(v.eff.Accept) && serviceDeSocket(v) === n)); }).sort();
      declencheurs.forEach(function (k, i) { out.push((i ? '             ● ' : 'TriggeredBy: ● ') + k); });
    }
    if (u.type === 'timer') {
      /* VM : « Trigger: Sat 2026-12-05 00:00:00 UTC; 13h left » puis « Triggers: ● x.service ». */
      if (r.actif === 'active') out.push('    Trigger: ' + (r.prochain ? dateStatus(r.prochain) + '; ' + reste(r.prochain - mur(st)) : 'n/a'));
      out.push('   Triggers: ● ' + uniteDeTimer(u));
    }
    if (u.type === 'socket') {
      var sv = serviceDeSocket(u);
      if (!oui(u.eff.Accept)) out.push('   Triggers: ● ' + sv);
      arr(u.eff.ListenStream).forEach(function (l) { out.push('     Listen: [::]:' + portDe(l) + ' (Stream)'); });
    }
    if (u.type === 'service' && r.lance !== undefined && !frais) {
      var cmd = arr(u.eff.ExecStart)[0] || '';
      if (r.actif !== 'active' && r.statutPrincipal) {
        out.push('    Process: ' + r.pid + ' ExecStart=' + cmd.replace(/^[-@:+!]+/, '') + ' (' + texteStatut(r.statutPrincipal, true) + ')');
        out.push('   Main PID: ' + r.pid + ' (' + texteStatut(r.statutPrincipal, true) + ')');
      } else if (r.actif === 'active' && r.sous === 'running') {
        out.push('   Main PID: ' + r.pid + ' (' + nomDe(cheminCommande(cmd)) + ')');
        out.push('     CGroup: /system.slice/' + n);
        out.push('             └─' + r.pid + ' ' + cmd.replace(/^[-@:+!]+/, ''));
      }
    }
    var lignes = st.journal.filter(function (e) { return e.unite === n && e.boot === st.boot; }).slice(-(nLignes === undefined ? 10 : nLignes));
    if (lignes.length) { out.push(''); lignes.forEach(function (e) { out.push(ligneJournal(st, e)); }); }
    if (modifieSurDisque(st, n)) out.push(avertissementRecharge(st, n));
    return { lignes: out, statut: r.actif === 'active' ? 0 : 3 };
  }
  function renderCat(st, n) {
    var u = charger(st, n), out = [];
    if (u.etatChargement === 'not-found') return { lignes: ['No files found for ' + n + '.'], statut: 1 };
    if (u.etatChargement === 'masked') return { lignes: ['# Unit ' + n + ' is masked.'], statut: 0 };
    var morceaux = [u.fichier].concat(u.dropins);
    morceaux.forEach(function (f, i) {
      if (i) out.push('');
      out.push('# ' + f);
      var t = f.indexOf(SD_GENERATEUR) === 0 && !sdExiste(st.sys, f) ? st.generes[n] : (sdContenu(st.sys, f) !== null ? sdContenu(st.sys, f) : (u.integree ? SD_INTEGREES[n] : ''));
      String(t || '').replace(/\n$/, '').split('\n').forEach(function (l) { out.push(l); });
    });
    if (modifieSurDisque(st, n)) out.unshift('# Warning: ' + n + ' changed on disk, the version systemd has loaded is outdated.', '# This output shows the current version of the unit\'s original fragment and drop-in files.', '# If fragments or drop-ins were added or removed, they are not properly reflected in this output.', '# Run \'systemctl daemon-reload\' to reload units.');
    return { lignes: out, statut: 0 };
  }
  function usec(ms) { return texteDuree(ms); }
  function proprietes(st, n) {
    var u = charger(st, n), r = rt(st, n), e = u.eff, p = {};
    var service = u.type === 'service';
    if (ramassee(st, n)) r = { actif: r.actif, sous: r.sous, resultat: 'success', nRestarts: 0, lancements: [], historique: [], invocation: 0, pid: null };
    if (service) {
      p.Type = u.typeService || 'simple';
      p.Restart = SD_RESTART.indexOf(e.Restart) >= 0 ? e.Restart : 'no';
      p.RestartUSec = usec(lireDuree(e.RestartSec, SD_DEFAUTS.RestartSec));
      p.TimeoutStartUSec = usec(e.TimeoutStartSec !== undefined ? lireDuree(e.TimeoutStartSec, SD_DEFAUTS.TimeoutStartSec) : (p.Type === 'oneshot' ? Infinity : SD_DEFAUTS.TimeoutStartSec));
      p.TimeoutStopUSec = usec(lireDuree(e.TimeoutStopSec, SD_DEFAUTS.TimeoutStopSec));
      p.RemainAfterExit = oui(e.RemainAfterExit) ? 'yes' : 'no';
      p.MainPID = r.actif === 'active' && r.sous === 'running' ? String(r.pid) : '0';
      p.ExecMainStartTimestampMonotonic = r.lance !== undefined ? String((r.lance - st.bootT) * 1000) : '0';
      p.ExecMainCode = r.statutPrincipal ? (r.statutPrincipal.signal ? '2' : '1') : '0';
      p.ExecMainStatus = r.statutPrincipal ? String(r.statutPrincipal.signal ? Sig.numero(r.statutPrincipal.signal) : r.statutPrincipal.code) : '0';
      p.Result = r.resultat;
      p.NRestarts = String(r.nRestarts);
      p.ExecStart = arr(e.ExecStart).map(function (c) { var ch = cheminCommande(c); return '{ path=' + ch + ' ; argv[]=' + c.replace(/^[-@:+!]+/, '') + ' ; ignore_errors=' + (/^-/.test(c) ? 'yes' : 'no') + ' ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }'; }).join(' ');
      p.User = e.User || '';
      var env = environnement(u); delete env.PATH; delete env.USER;
      p.Environment = Object.keys(env).map(function (k) { return k + '=' + env[k]; }).join(' ');
    }
    if (u.type === 'socket') { p.Listen = arr(e.ListenStream).map(function (l) { return '[::]:' + portDe(l) + ' (Stream)'; }).join(' '); p.Accept = oui(e.Accept) ? 'yes' : 'no'; p.Result = r.resultat;
      p.NConnections = String(st.connexions.filter(function (c) { if (c.socket !== n || !oui(e.Accept)) return false; var ri = st.rt[c.unite]; return ri && (ri.actif === 'active' || ri.actif === 'activating'); }).length);
      p.NAccepted = String(r.nAcceptees || 0); }
    if (u.type === 'timer') { p.Unit = uniteDeTimer(u); p.Persistent = oui(e.Persistent) ? 'yes' : 'no'; p.Result = r.resultat; p.LastTriggerUSec = r.dernierDeclenchement ? dateStatus(r.dernierDeclenchement) : 'n/a'; p.NextElapseUSecRealtime = r.prochain ? dateStatus(r.prochain) : ''; }
    if (u.type === 'mount') { p.Where = e.Where || ''; p.What = e.What || ''; p.Result = r.resultat; }
    p.Id = n;
    p.Description = u.description;
    p.LoadState = u.etatChargement;
    p.ActiveState = r.actif;
    p.SubState = r.sous;
    p.FragmentPath = u.fichier || '';
    p.DropInPaths = u.dropins.join(' ');
    p.UnitFileState = etatFichier(st, n) || '';
    ['Requires', 'Requisite', 'Wants', 'BindsTo', 'PartOf', 'Conflicts', 'Before', 'After', 'OnFailure'].forEach(function (k) { p[k] = deps(st, u, k).join(' '); });
    p.ActiveEnterTimestampMonotonic = r.actifDepuis !== undefined ? String((r.actifDepuis - st.bootT) * 1000) : '0';
    p.NeedDaemonReload = modifieSurDisque(st, n) ? 'yes' : 'no';
    p.StartLimitIntervalUSec = usec(lireDuree(e.StartLimitIntervalSec, SD_DEFAUTS.StartLimitIntervalSec));
    p.StartLimitBurst = String(e.StartLimitBurst !== undefined ? e.StartLimitBurst : SD_DEFAUTS.StartLimitBurst);
    /* Ordre de systemctl show (VM, service : Type, Restart, RestartUSec, TimeoutStartUSec,
     * TimeoutStopUSec, MainPID, Result, NRestarts, ExecMainStatus, puis les propriétés de
     * l'unité : Id, dépendances, Description, LoadState … UnitFileState, NeedDaemonReload,
     * StartLimitIntervalUSec, StartLimitBurst). */
    var ordre = ['Type', 'Restart', 'RestartUSec', 'TimeoutStartUSec', 'TimeoutStopUSec', 'RemainAfterExit', 'MainPID', 'Result', 'NRestarts', 'ExecMainStartTimestampMonotonic', 'ExecMainCode', 'ExecMainStatus', 'ExecStart', 'User', 'Environment', 'Listen', 'Accept', 'NAccepted', 'NConnections', 'Unit', 'Persistent', 'LastTriggerUSec', 'NextElapseUSecRealtime', 'Where', 'What', 'Id', 'Requires', 'Requisite', 'Wants', 'BindsTo', 'PartOf', 'Conflicts', 'Before', 'After', 'OnFailure', 'Description', 'LoadState', 'ActiveState', 'SubState', 'FragmentPath', 'DropInPaths', 'UnitFileState', 'ActiveEnterTimestampMonotonic', 'NeedDaemonReload', 'StartLimitIntervalUSec', 'StartLimitBurst'];
    var q = {};
    ordre.forEach(function (k) { if (has(p, k)) q[k] = p[k]; });
    Object.keys(p).forEach(function (k) { if (!has(q, k)) q[k] = p[k]; });
    return q;
  }
  SDM.proprietes = proprietes;
  function renderShow(st, n, props, valeurSeule) {
    var p = proprietes(st, n), out = [];
    var liste = props && props.length ? Object.keys(p).filter(function (k) { return props.indexOf(k) >= 0; }) : Object.keys(p);
    liste.forEach(function (k) { out.push(valeurSeule ? p[k] : k + '=' + p[k]); });
    return { lignes: out, statut: 0 };
  }
  function renderDeps(st, n, inverse, tout) {
    var out = [n], vus = {};
    function enfants(m) {
      var u = charger(st, m);
      var l = inverse ? inverses(st, m, 'Requires').concat(inverses(st, m, 'Wants')).concat(inverses(st, m, 'BindsTo')).concat(inverses(st, m, 'Requisite')).concat(inverses(st, m, 'PartOf').length ? [] : [])
        : deps(st, u, 'Requires').concat(deps(st, u, 'Requisite')).concat(deps(st, u, 'Wants')).concat(deps(st, u, 'BindsTo')).concat(Object.keys(st.charge).filter(function (x) { return deps(st, st.charge[x], 'PartOf').indexOf(m) >= 0; }));
      /* Un service prend Requires= et After= system.slice (Slice= par défaut,
       * systemd.resource-control(5)), que la commande affiche (VM). */
      if (!inverse && u.etatChargement === 'loaded' && u.type === 'service' && defautDeps(u)) l.push('system.slice');
      var v = {};
      /* list_dependencies_compare : une cible passe après une unité qui n'en est pas une, sinon
       * ordre alphabétique sans casse (VM). */
      var cible = function (x) { return /\.target$/.test(x) ? 1 : 0; };
      return l.filter(function (x) { if (v[x]) return false; v[x] = true; return true; }).sort(function (a, b) { return cible(a) - cible(b) || (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0); });
    }
    function rec(m, prefixe, prof) {
      if (prof > 12) return;
      var l = enfants(m);
      l.forEach(function (x, i) {
        var der = i === l.length - 1, r = rt(st, x);
        out.push((/\.slice$/.test(x) ? '●' : puce(r)) + ' ' + prefixe + (der ? '└─' : '├─') + x);
        if ((tout || /\.target$/.test(x)) && !vus[x]) { vus[x] = true; rec(x, prefixe + (der ? '  ' : '│ '), prof + 1); }
      });
    }
    vus[n] = true;
    rec(n, '', 0);
    return { lignes: out, statut: 0 };
  }
  function tempsAnalyse(ms) { if (ms < 1000) return ms + 'ms'; return (ms / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + 's'; }
  /* systemd-analyze critical-chain (systemd-analyze(1)) : chaîne des unités dont chacune a
   * attendu la précédente (After=), en suivant celle qui est devenue active le plus tard. */
  function renderCriticalChain(st, n) {
    var out = ['The time when unit became active or started is printed after the "@" character.', 'The time the unit took to start is printed after the "+" character.', ''];
    var vus = {};
    function ligne(m, prefixe, racine) {
      var r = rt(st, m);
      var at = r.actifDepuis !== undefined ? Math.max(0, r.actifDepuis - st.bootT) : null;
      var duree = r.lance !== undefined && r.actifDepuis !== undefined && r.actifDepuis >= r.lance ? r.actifDepuis - r.lance : 0;
      var t = racine && duree ? '+' + tempsAnalyse(duree) : (at !== null ? '@' + tempsAnalyse(at) + (duree ? ' +' + tempsAnalyse(duree) : '') : '');
      out.push(prefixe + m + (t ? ' ' + t : ''));
    }
    function rec(m, prof, prefixe) {
      vus[m] = true;
      var r = rt(st, m);
      var debut = r.lance !== undefined ? r.lance : r.actifDepuis;
      var candidats = deps(st, charger(st, m), 'After').filter(function (x) { var rx = st.rt[x]; return rx && rx.actifDepuis !== undefined && (debut === undefined || rx.actifDepuis <= debut) && !vus[x]; });
      if (!candidats.length || prof > 15) return;
      candidats.sort(function (a, b) { return st.rt[b].actifDepuis - st.rt[a].actifDepuis || (a < b ? -1 : 1); });
      var x = candidats[0];
      ligne(x, prefixe + '└─', false);
      rec(x, prof + 1, prefixe + '  ');
    }
    if (rt(st, n).actif !== 'active') return { lignes: ['Bootup is not yet finished (org.freedesktop.systemd1.Manager.FinishTimestampMonotonic=0).', 'Please try again later.', 'Hint: Use \'systemctl list-jobs\' to see active jobs'], statut: 1 };
    ligne(n, '', true);
    rec(n, 0, '');
    return { lignes: out, statut: 0 };
  }
  /* systemd-analyze verify (VM : « /chemin:4: Unknown key 'Foo' in section [Unit],
   * ignoring. », « … Refusing. » puis « Unit … has a bad unit file setting. », « Command … is
   * not executable: No such file or directory ») ; crée aussi un job de démarrage d'essai, ce
   * qui fait voir les dépendances introuvables et les cycles. */
  function renderVerify(st, cibles) {
    var out = [], statut = 0;
    cibles.forEach(function (c) {
      /* Un chemin désigne ce fichier-là (systemd-analyze(1), verify : « Files specified on the
       * command line will be loaded ») ; les erreurs d'un fichier sortent dans l'ordre de ses
       * lignes. */
      var n = /\//.test(c) ? nomDe(c) : nomComplet(c);
      var u = chargerDepuisDisque(st, n, /\//.test(c) ? c : null);
      var ordreF = [];
      u.erreurs.forEach(function (e) { if (ordreF.indexOf(e.fichier) < 0) ordreF.push(e.fichier); });
      u.erreurs.map(function (e, i) { return { e: e, i: i }; }).sort(function (a, b) { return ordreF.indexOf(a.e.fichier) - ordreF.indexOf(b.e.fichier) || (a.e.ligne || 0) - (b.e.ligne || 0) || a.i - b.i; }).forEach(function (x) { out.push(x.e.fichier + ':' + x.e.ligne + ': ' + x.e.texte); });
      if (u.etatChargement === 'not-found') { out.push('Unit ' + n + ' not found.'); statut = 1; return; }
      if (u.etatChargement === 'bad-setting') { out.push(n + ': ' + u.mauvais.texte); out.push('Unit ' + n + ' has a bad unit file setting.'); statut = 1; return; }
      if (u.type === 'service') arr(u.eff.ExecStart).concat(arr(u.eff.ExecStartPre)).forEach(function (l) {
        var ch = cheminExec(st, cheminCommande(l));
        if (SD_PROGRAMMES_INTERNES.indexOf(ch) >= 0) return;
        var r = FS.operer(st.sys, credRoot(), 'executer', { chemin: ch });
        if (!r.ok) { out.push(n + ': Command ' + ch + ' is not executable: ' + (r.errno === 'ENOENT' ? 'No such file or directory' : 'Permission denied')); statut = 1; }
      });
      var copie = { charge: st.charge };
      ['Requires', 'BindsTo'].forEach(function (k) { deps(st, u, k).forEach(function (d) { var v = charger(st, d); if (v.etatChargement !== 'loaded') { out.push(n + ': Failed to create ' + n + '/start: ' + messageChargement(v)); statut = 1; } }); });
      var cyc = cycleDe(st, n);
      /* VM : « a.service: Found ordering cycle on b.service/start », « a.service: Found
       * dependency on a.service/start », « a.service: Job b.service/start deleted to break
       * ordering cycle starting with a.service/start » ; code de retour 0. */
      if (cyc) { var i0 = cyc.indexOf(n) >= 0 ? cyc.indexOf(n) : 0; var c2 = cyc.slice(i0).concat(cyc.slice(0, i0)); out.push(c2[0] + ': Found ordering cycle on ' + c2[1] + '/start'); c2.slice(2).concat([c2[0]]).forEach(function (x) { out.push(c2[0] + ': Found dependency on ' + x + '/start'); }); out.push(c2[0] + ': Job ' + c2[1] + '/start deleted to break ordering cycle starting with ' + c2[0] + '/start'); }
      void copie;
    });
    return { lignes: out, statut: statut };
  }
  /* Cycle d'ordre parmi les unités qu'un démarrage de n tirerait (sans rien modifier). */
  function cycleDe(st, n) {
    var tire = {}, pile = [n];
    while (pile.length) { var m = pile.pop(); if (tire[m]) continue; tire[m] = true; var u = charger(st, m); if (u.etatChargement !== 'loaded') continue; deps(st, u, 'Requires').concat(deps(st, u, 'Wants')).concat(deps(st, u, 'BindsTo')).forEach(function (d) { if (!tire[d] && !/^(sysinit|basic|shutdown|sockets|timers|time-set|local-fs|local-fs-pre|swap|paths|slices)\.target$/.test(d)) pile.push(d); }); }
    var tr = {}; Object.keys(tire).forEach(function (k) { tr[k] = { type: 'start' }; });
    return trouverCycle(st, tr, Object.keys(tire));
  }
  SDM.cycleDe = cycleDe;
  function idBoot(b) { return ('d3bc96dad7b449e6a3d802eab9ccfd60' + b.toString(16)).slice(-32); }
  function ligneJournal(st, e, format) {
    if (format === 'cat') return e.texte;
    var qui = e.noyau ? 'kernel' : e.ident + '[' + e.pid + ']';
    if (format === 'short-monotonic') return '[' + pad(((e.t - bootDe(st, e.boot)) / 1000).toFixed(6), 12) + '] labo ' + qui + ': ' + e.texte;
    return dateJournal(e.mur) + ' labo ' + qui + ': ' + e.texte;
  }
  function bootDe(st, b) { var d = st.demarrages.filter(function (x) { return x.boot === b; })[0]; return d ? d.t : 0; }
  SDM.ligneJournal = ligneJournal;
  /* journalctl (journalctl(1)) : -u, -b [N|-N], -p, -n, -k, -o, --list-boots, --flush. Sans
   * journal persistant, -b -1 répond « Specifying boot ID or boot offset has no effect, no
   * persistent journal was found. » (chaîne relevée dans journalctl de la VM). */
  function journalctl(st, argv) {
    var unites = [], boot = null, prio = null, n = null, noyau = false, format = 'short', liste = false;
    for (var i = 1; i < argv.length; i++) {
      var a = argv[i];
      if (a === '-u' || a === '--unit') unites.push(nomComplet(argv[++i]));
      else if (/^--unit=/.test(a)) unites.push(nomComplet(a.slice(7)));
      else if (/^-u./.test(a)) unites.push(nomComplet(a.slice(2)));
      else if (a === '-b' || a === '--boot') { if (argv[i + 1] !== undefined && /^-?\d+$/.test(argv[i + 1])) boot = +argv[++i]; else boot = 0; }
      else if (/^-b-?\d+$/.test(a)) boot = +a.slice(2);
      else if (a === '-p' || a === '--priority') prio = argv[++i];
      else if (/^--priority=/.test(a)) prio = a.slice(11);
      else if (a === '-n' || a === '--lines') n = +argv[++i];
      else if (/^-n\d+$/.test(a)) n = +a.slice(2);
      else if (a === '-k' || a === '--dmesg') { noyau = true; if (boot === null) boot = 0; }
      else if (a === '-o' || a === '--output') format = argv[++i];
      else if (a === '--list-boots') liste = true;
      else if (a === '--flush') { if (journalPersistantConfig(st)) st.journalPersistant = true; return { lignes: [], statut: 0 }; }
      else if (/^-[xefaq]+$/.test(a) || a === '--no-pager' || a === '--no-hostname') { if (/e/.test(a) && n === null) n = 1000; }
    }
    var boots = []; st.journal.forEach(function (e) { if (boots.indexOf(e.boot) < 0) boots.push(e.boot); });
    if (st.boot && boots.indexOf(st.boot) < 0) boots.push(st.boot);
    boots.sort(function (a, b) { return a - b; });
    if (liste) {
      var o = ['IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY'];
      boots.forEach(function (b) {
        var es = st.journal.filter(function (e) { return e.boot === b; });
        var p0 = es.length ? es[0].mur : mur(st), p1 = es.length ? es[es.length - 1].mur : mur(st);
        o.push(pad(String(b - st.boot), 3) + ' ' + idBoot(b) + ' ' + dateStatus(p0) + ' ' + dateStatus(p1));
      });
      return { lignes: o, statut: 0 };
    }
    var cibleBoot = null;
    if (boot !== null) {
      if (boot < 0 || (boot > 0 && boot !== st.boot)) {
        /* VM (journal en mémoire, après redémarrage) : ce message seul, code de retour 0. */
        if (!st.journalPersistant && boots.length <= 1) return { lignes: ['Specifying boot ID or boot offset has no effect, no persistent journal was found.'], statut: 0 };
        cibleBoot = boot <= 0 ? boots[boots.length - 1 + boot] : boots[boot - 1];
        if (cibleBoot === undefined) return { lignes: ['No journal boot entry found for the specified boot (' + (boot > 0 ? '+' : '') + boot + ').'], statut: 1 };
      } else cibleBoot = st.boot;
    }
    var pmax = 7, pmin = 0;
    if (prio !== null) { var pp = String(prio).split('..'); if (pp.length === 2) { var pa = prioNum(pp[0]), pb = prioNum(pp[1]); pmin = Math.min(pa, pb); pmax = Math.max(pa, pb); } else pmax = prioNum(pp[0]); }
    var es2 = st.journal.filter(function (e) {
      if (cibleBoot !== null && e.boot !== cibleBoot) return false;
      if (noyau && !e.noyau) return false;
      if (unites.length && unites.indexOf(e.unite) < 0) return false;
      return e.prio <= pmax && e.prio >= pmin;
    });
    if (n !== null) es2 = es2.slice(-n);
    if (!es2.length) return { lignes: ['-- No entries --'], statut: 0 };
    var out = [], bootCourant = null;
    es2.forEach(function (e) {
      if (bootCourant !== null && e.boot !== bootCourant && format !== 'cat') out.push('-- Boot ' + idBoot(e.boot) + ' --');
      bootCourant = e.boot;
      out.push(ligneJournal(st, e, format));
    });
    return { lignes: out, statut: 0 };
  }
  var SD_TAILLES_MODULES = { xfs: 2605056, overlay: 217088, unix_diag: 12288, dm_crypt: 65536, loop: 40960, nvme: 61440, ahci: 49152, virtio_blk: 24576, dummy: 12288, br_netfilter: 32768, nf_conntrack: 200704, wireguard: 118784, bonding: 249856, '8021q': 45056, vfio_pci: 16384 };
  function renderLsmod(st) {
    var out = ['Module                  Size  Used by'];
    (st.noyau ? st.noyau.modules : []).slice().reverse().forEach(function (m) { out.push(pad(m, 19, true) + ' ' + pad(String(SD_TAILLES_MODULES[m] || 16384), 8) + '  0'); });
    return { lignes: out, statut: 0 };
  }
  /* sysctl (procps-ng 4.0.4, VM) : « vm.swappiness = 60 », -n, -w, --system, -p. */
  function sysctlCmd(st, argv) {
    var n = st.noyau;
    if (!n) return { lignes: ['sysctl: commande non simulée sur cette machine'], statut: 1 };
    var seul = argv.indexOf('-n') >= 0, out = [], statut = 0;
    if (argv.indexOf('--system') >= 0) {
      /* VM (procps-ng) : toutes les lignes « * Applying <fichier> ... » d'abord, dans l'ordre
       * des noms, puis chaque affectation lue, dans l'ordre, doublons compris. */
      var fs2 = fichiersConfD(st.sys, 'sysctl.d');
      fs2.forEach(function (f) { out.push('* Applying ' + f.chemin + ' ...'); });
      fs2.forEach(function (f) { f.texte.split('\n').forEach(function (l) { var t = l.trim(); if (!t || t[0] === '#' || t[0] === ';') return; var m = /^-?([^=]+?)\s*=\s*(.*)$/.exec(t); if (m && has(n.sysctl, normCle(m[1]))) out.push(normCle(m[1]) + ' = ' + m[2].trim()); }); });
      appliquerSysctlD(st);
      Object.keys(n.sysctlSources).forEach(function (k) { if (n.sysctlChaud) delete n.sysctlChaud[k]; });
      return { lignes: out, statut: 0 };
    }
    var wi = argv.indexOf('-w');
    var args = argv.slice(1).filter(function (a) { return !/^-/.test(a); });
    if (argv.indexOf('-p') >= 0) {
      var fich = args[0] || '/etc/sysctl.conf', t = sdContenu(st.sys, fich);
      if (t === null) return { lignes: ['sysctl: cannot open "' + fich + '": No such file or directory'], statut: 1 };
      t.split('\n').forEach(function (l) { var m = /^\s*([^#;=\s][^=]*?)\s*=\s*(.*)$/.exec(l); if (!m) return; var k = normCle(m[1]); if (!has(n.sysctl, k)) { out.push('sysctl: cannot stat /proc/sys/' + k.replace(/\./g, '/') + ': No such file or directory'); statut = 1; return; } n.sysctl[k] = m[2].trim(); n.sysctlChaud = n.sysctlChaud || {}; n.sysctlChaud[k] = true; out.push(k + ' = ' + m[2].trim()); });
      return { lignes: out, statut: statut };
    }
    args.forEach(function (a) {
      var e = a.indexOf('=');
      if (e > 0 || wi >= 0) {
        var k = normCle(a.slice(0, e)), v = a.slice(e + 1);
        if (!has(n.sysctl, k)) { out.push('sysctl: cannot stat /proc/sys/' + k.replace(/\./g, '/') + ': No such file or directory'); statut = 1; return; }
        n.sysctl[k] = v; n.sysctlChaud = n.sysctlChaud || {}; n.sysctlChaud[k] = true;
        frise(st, { type: 'sysctl', cle: k, valeur: v, texte: 'sysctl -w ' + k + '=' + v + ' (à chaud, jusqu\'au redémarrage)' });
        out.push(seul ? v : k + ' = ' + v);
        return;
      }
      var k2 = normCle(a);
      if (!has(n.sysctl, k2)) { out.push('sysctl: cannot stat /proc/sys/' + k2.replace(/\./g, '/') + ': No such file or directory'); statut = 1; return; }
      out.push(seul ? n.sysctl[k2] : k2 + ' = ' + n.sysctl[k2]);
    });
    return { lignes: out, statut: statut };
  }
  function modprobe(st, argv) {
    var n = st.noyau;
    if (!n) return { lignes: [], statut: 1 };
    var retirer = argv.indexOf('-r') >= 0;
    var m = argv.slice(1).filter(function (a) { return !/^-/.test(a); })[0];
    if (!m) return { lignes: ['modprobe: ERROR: missing parameters. See -h.'], statut: 1 };
    m = m.replace(/-/g, '_');
    if (retirer) { var i = n.modules.indexOf(m); if (i >= 0) n.modules.splice(i, 1); return { lignes: [], statut: 0 }; }
    var ln = listeNoireKmod(st);
    /* modprobe.d(5) : « blacklist » n'empêche pas un chargement explicite par le nom ;
     * « install … /bin/false » l'empêche. */
    /* VM : « install dummy /bin/false » donne ces deux lignes et le code 1. */
    if (ln.bloque[m]) return { lignes: ['modprobe: ERROR: Error running install command \'/bin/false\' for module ' + m + ': retcode 1', 'modprobe: ERROR: could not insert \'' + m + '\': Invalid argument'], statut: 1 };
    if (n.modulesDispo.indexOf(m) < 0) return { lignes: ['modprobe: FATAL: Module ' + m + ' not found in directory /lib/modules/' + SD_NOYAU], statut: 1 };
    if (n.modules.indexOf(m) < 0) n.modules.push(m);
    frise(st, { type: 'module', module: m, texte: 'modprobe ' + m + ' (chargé jusqu\'au redémarrage)' });
    return { lignes: [], statut: 0 };
  }
  function updateGrub(st) {
    if (!st.noyau) return { lignes: [], statut: 1 };
    st.noyau.grubCfg = cmdlineDeGrub(st);
    frise(st, { type: 'update-grub', texte: 'update-grub : grub.cfg régénéré depuis /etc/default/grub' });
    return { lignes: ['Generating grub configuration file ...', 'Found linux image: /boot/vmlinuz-' + SD_NOYAU, 'Found initrd image: /boot/initrd.img-' + SD_NOYAU, 'Adding boot menu entry for UEFI Firmware Settings ...', 'done'], statut: 0 };
  }
  function updateInitramfs(st) {
    var n = st.noyau;
    if (!n) return { lignes: [], statut: 1 };
    var conf = sdContenu(st.sys, '/etc/initramfs-tools/initramfs.conf') || 'MODULES=most\n';
    var m = /^\s*MODULES=(\w+)/m.exec(conf), mode = m ? m[1] : 'most';
    var liste = (sdContenu(st.sys, '/etc/initramfs-tools/modules') || '').split('\n').map(function (l) { return l.trim().split(/\s+/)[0]; }).filter(function (l) { return l && l[0] !== '#'; }).map(function (l) { return l.replace(/-/g, '_'); });
    var mods = mode === 'most' ? SD_PILOTES_STOCKAGE.slice() : mode === 'dep' ? [n.racine.controleur] : [];
    liste.forEach(function (x) { if (mods.indexOf(x) < 0) mods.push(x); });
    n.initramfs = mods;
    frise(st, { type: 'update-initramfs', texte: 'update-initramfs : image régénérée (MODULES=' + mode + ')' });
    return { lignes: ['update-initramfs: Generating /boot/initrd.img-' + SD_NOYAU], statut: 0 };
  }
  function renderDmesg(st) {
    var b0 = bootDe(st, st.boot);
    return { lignes: st.journal.filter(function (e) { return e.noyau && e.boot === st.boot; }).map(function (e) { var s = (e.t - b0) / 1000; return '[' + pad(s.toFixed(6), 12) + '] ' + e.texte; }), statut: 0 };
  }
  function listeUnites(st, echecSeul) {
    var noms = Object.keys(st.rt).filter(function (n) { var r = st.rt[n]; return echecSeul ? r.actif === 'failed' : (r.actif !== 'inactive' || st.jobs[n]); }).sort();
    var rows = [['UNIT', 'LOAD', 'ACTIVE', 'SUB', 'DESCRIPTION']];
    noms.forEach(function (n) { var u = charger(st, n), r = st.rt[n]; rows.push([n, u.etatChargement, r.actif, r.sous, u.description]); });
    var larg = [0, 0, 0, 0];
    rows.forEach(function (r) { for (var i = 0; i < 4; i++) larg[i] = Math.max(larg[i], r[i].length); });
    var out = rows.map(function (r, k) { return (k === 0 ? '  ' : (st.rt[r[0]].actif === 'failed' ? '● ' : '  ')) + r.slice(0, 4).map(function (c, i) { return pad(c, larg[i], true); }).join(' ') + ' ' + r[4]; });
    out.push('', 'Legend: LOAD   → Reflects whether the unit definition was properly loaded.', '        ACTIVE → The high-level unit activation state, i.e. generalization of SUB.', '        SUB    → The low-level unit activation state, values depend on unit type.', '', noms.length + ' loaded units listed.');
    if (!noms.length) return { lignes: ['  UNIT LOAD ACTIVE SUB DESCRIPTION', '', '0 loaded units listed.'], statut: 0 };
    return { lignes: out, statut: 0 };
  }
  /* Une ligne de commande sur la machine systemd. Renvoie { lignes, statut }. */
  function commandeSd(st, ligne) {
    var argv = LS.motsShell(trim(ligne));
    st.historiqueCommandes.push({ t: st.t, ligne: trim(ligne) });
    var nom = argv[0] === 'sudo' ? (argv.shift(), argv[0]) : argv[0];
    if (!nom) return { lignes: [], statut: 0 };
    if (nom === 'systemctl') return systemctl(st, argv);
    if (nom === 'journalctl') return journalctl(st, argv);
    if (nom === 'systemd-analyze') {
      var sub = argv[1];
      if (sub === 'critical-chain') return renderCriticalChain(st, nomComplet(argv[2] || cibleParDefaut(st)));
      if (sub === 'verify') return renderVerify(st, argv.slice(2).filter(function (a) { return !/^-/.test(a); }));
      if (sub === 'cat-config') { var f = argv[2] || ''; var t = sdContenu(st.sys, f) || sdContenu(st.sys, '/etc/' + f); return { lignes: t === null ? ['No files found for ' + f + '.'] : ['# ' + f].concat(t.replace(/\n$/, '').split('\n')), statut: t === null ? 1 : 0 }; }
      return { lignes: ['Unknown command verb \'' + sub + '\'.'], statut: 1 };
    }
    if (nom === 'lsmod') return renderLsmod(st);
    if (nom === 'sysctl') return sysctlCmd(st, argv);
    if (nom === 'dmesg') return renderDmesg(st);
    if (nom === 'modprobe') return modprobe(st, argv);
    if (nom === 'update-grub' || nom === 'update-grub2') return updateGrub(st);
    if (nom === 'update-initramfs') return updateInitramfs(st);
    if (nom === 'menu-grub') { if (!st.noyau) return { lignes: [], statut: 1 }; st.noyau.menuPonctuel = argv.slice(1).join(' '); frise(st, { type: 'menu-grub', texte: 'Menu GRUB édité pour le prochain démarrage seulement : ' + st.noyau.menuPonctuel }); return { lignes: ['(paramètres ajoutés pour le prochain démarrage seulement)'], statut: 0 }; }
    if (nom === 'reboot' || (nom === 'systemctl' && argv[1] === 'reboot')) { var d = redemarrer(st); return { lignes: st.console.slice(), statut: 0, demarrage: d }; }
    if (nom === 'eteindre') { var dd = redemarrer(st, { horsTension: lireDuree(argv[1] || '0', 0) }); return { lignes: st.console.slice(), statut: 0, demarrage: dd }; }
    if (nom === 'avancer') { avancer(st, lireDuree(argv.slice(1).join(' ') || '1', 1000)); return { lignes: [], statut: 0 }; }
    if (nom === 'connexion') { var c = connexion(st, argv[1]); avancerJusqua(st, function () { return sansJob(st); }, 120000); var is = issueConnexion(st, c); c.issue = is; return { lignes: ['connexion au port ' + argv[1] + ' : ' + ({ servie: 'servie', refusee: 'refusée (Connection refused)', 'en-attente': 'en attente', perdue: 'acceptée puis perdue' })[is]], statut: is === 'servie' ? 0 : 1 }; }
    if (nom === 'brancher') { brancher(st, argv[1]); avancerJusqua(st, function () { return sansJob(st); }, 120000); return { lignes: [], statut: 0 }; }
    if (nom === 'debrancher') { debrancher(st, argv[1]); return { lignes: [], statut: 0 }; }
    if (nom === 'kill') {
      /* kill [-SIG] PID sur le processus principal d'un service : sortie par signal, traitée
       * comme une fin imprévue (Restart=, BindsTo=). Autres PID : commande du cœur. */
      var sig = 'SIGTERM', pids = [];
      argv.slice(1).forEach(function (a) { var mm = /^-(?:s\s*)?(\w+)$/.exec(a); if (mm) sig = /^\d+$/.test(mm[1]) ? Sig.nom(+mm[1]) : (Sig.nom(mm[1]) || 'SIG' + mm[1].replace(/^SIG/, '')); else if (/^\d+$/.test(a)) pids.push(+a); });
      var cible = Object.keys(st.rt).filter(function (k) { var r0 = st.rt[k]; return r0.pid !== undefined && pids.indexOf(+r0.pid) >= 0 && (r0.actif === 'active' || r0.actif === 'activating') && r0.sous !== 'auto-restart'; })[0];
      if (cible) { tuerService(st, cible, sig); return { lignes: [], statut: 0 }; }
    }
    if (nom === 'mkdir') { var cibles = argv.slice(1).filter(function (a) { return !/^-/.test(a); }); cibles.forEach(function (c) { sdMkdir(st.sys, c); }); return { lignes: [], statut: 0 }; }
    if (nom === 'rm' && argv.slice(1).filter(function (a) { return !/^-/.test(a); }).every(function (c) { return /^\/(etc|run|usr\/lib|var\/lib)\//.test(c); })) {
      var out = [], s = 0;
      argv.slice(1).filter(function (a) { return !/^-/.test(a); }).forEach(function (c) { if (!sdSupprimer(st.sys, c)) { out.push('rm: cannot remove \'' + c + '\': No such file or directory'); s = 1; } });
      return { lignes: out, statut: s };
    }
    if (nom === 'ln' && argv.indexOf('-s') >= 0) { var pa = argv.slice(1).filter(function (a) { return !/^-/.test(a); }); if (pa.length === 2) { sdLien(st.sys, pa[1], pa[0]); return { lignes: [], statut: 0 }; } }
    var r = FS.commande(st.sys, credRoot(), trim(ligne));
    return { lignes: r.sortie || [], statut: r.statut, inconnue: r.inconnue };
  }
  SDM.commande = commandeSd;
  function tuerService(st, n, sig) {
    var r = rt(st, n);
    frise(st, { type: 'signal', unite: n, signal: sig, texte: sig + ' envoyé au processus principal de ' + n });
    finPrincipal(st, n, r.invocation, { signal: sig });
    avancer(st, 0);
  }
  function systemctl(st, argv) {
    var opts = argv.filter(function (a) { return /^-/.test(a); }), args = argv.slice(1).filter(function (a) { return !/^-/.test(a); });
    var sub = args[0];
    if (!sub) { if (opts.indexOf('--failed') >= 0) return listeUnites(st, true); return listeUnites(st, false); }
    var unites = args.slice(1).map(nomComplet), out = [], statut = 0;
    if (['is-enabled', 'enable', 'disable', 'mask', 'unmask'].indexOf(sub) < 0) unites = unites.map(function (n) { return nomCanonique(st, n); });
    function chaque(f, separer) { unites.forEach(function (n, i) { var r = f(n); if (separer && i && (r.lignes || []).length) out.push(''); out = out.concat(r.lignes || []); statut = Math.max(statut, r.statut || 0); }); return { lignes: out, statut: statut }; }
    /* is-active, is-failed, is-enabled : 0 dès qu'une unité satisfait le test (systemctl(1) :
     * « Returns an exit code 0 if at least one is active »), sinon le code de la dernière. */
    function auMoinsUne(f) { var ok = false, dernier = 0; unites.forEach(function (n) { var r = f(n); out = out.concat(r.lignes); if (r.statut === 0) ok = true; dernier = r.statut; }); return { lignes: out, statut: ok ? 0 : dernier }; }
    var sansBloquer = opts.indexOf('--no-block') >= 0, maintenant = opts.indexOf('--now') >= 0;
    switch (sub) {
      case 'start': case 'stop': case 'restart': case 'try-restart':
        return chaque(function (n) { return systemctlJob(st, n, sub, sansBloquer); });
      case 'reload': case 'reload-or-restart':
        /* reload : sans ExecReload=, « Job type reload is not applicable » (code 3, VM) ; avec,
         * « Reloading … » / « Reloaded … » sans changer de processus principal. reload-or-restart
         * redémarre une unité sans ExecReload= ou inactive. */
        return chaque(function (n) {
          var ur = charger(st, n), rr = rt(st, n);
          var actif = rr.actif === 'active';
          if (ur.etatChargement === 'loaded' && ur.type === 'service' && arr(ur.eff.ExecReload).length && actif) {
            journaliser(st, { unite: n, prio: 6, texte: 'Reloading ' + nomEtDesc(st, n) + '...' });
            frise(st, { type: 'reload', unite: n, texte: n + ' : ExecReload= (PID ' + rr.pid + ' gardé)' });
            journaliser(st, { unite: n, prio: 6, texte: 'Reloaded ' + nomEtDesc(st, n) + '.' });
            return { lignes: [], statut: 0 };
          }
          if (sub === 'reload-or-restart') return systemctlJob(st, n, 'restart', sansBloquer);
          if (ur.etatChargement !== 'loaded') return systemctlJob(st, n, 'start', sansBloquer);
          if (!(ur.type === 'service' && arr(ur.eff.ExecReload).length)) return { lignes: ['Failed to reload ' + n + ': Job type reload is not applicable for unit ' + n + '.'], statut: 3 };
          return { lignes: ['Failed to reload ' + n + ': Unit ' + n + ' cannot be reloaded because it is inactive.'], statut: 1 };
        });
      case 'status': {
        var nl = opts.filter(function (o) { return /^-n/.test(o) || /^--lines=/.test(o); })[0];
        var nn = nl ? +String(nl).replace(/^(-n|--lines=)/, '') : undefined;
        if (!unites.length) return { lignes: ['● labo', '    State: ' + etatSysteme(st), '    Units: ' + Object.keys(st.rt).length + ' loaded (incl. loaded aliases)', '     Jobs: ' + Object.keys(st.jobs).length + ' queued', '   Failed: ' + Object.keys(st.rt).filter(function (k) { return st.rt[k].actif === 'failed'; }).length + ' units'], statut: 0 };
        return chaque(function (n) { return renderStatus(st, n, nn); }, true);
      }
      case 'cat': return chaque(function (n) { return renderCat(st, n); }, true);
      case 'show': {
        var pi = argv.indexOf('-p'), props = [];
        argv.forEach(function (a, i) { if (a === '-p' || a === '--property') props = props.concat(String(argv[i + 1]).split(',')); else if (/^--property=/.test(a)) props = props.concat(a.slice(11).split(',')); else if (/^-p./.test(a)) props = props.concat(a.slice(2).split(',')); });
        var units2 = args.slice(1).filter(function (a, i) { return !(pi >= 0 && argv[argv.indexOf(a) - 1] === '-p'); }).map(nomComplet);
        var vs = opts.indexOf('--value') >= 0;
        units2.forEach(function (n, i) { if (i) out.push(''); out = out.concat(renderShow(st, n, props, vs).lignes); });
        return { lignes: out, statut: 0 };
      }
      case 'list-dependencies': return renderDeps(st, unites[0] || cibleParDefaut(st), opts.indexOf('--reverse') >= 0, opts.indexOf('--all') >= 0);
      case 'list-units': return listeUnites(st, opts.indexOf('--failed') >= 0 || opts.indexOf('--state=failed') >= 0);
      case 'is-active': return auMoinsUne(function (n) { var r = rt(st, n), u = charger(st, n); var e = r.actif; return { lignes: [e], statut: e === 'active' ? 0 : (u.etatChargement === 'not-found' ? 4 : 3) }; });
      case 'is-failed': return auMoinsUne(function (n) { var e = rt(st, n).actif; return { lignes: [e], statut: e === 'failed' ? 0 : 1 }; });
      case 'is-enabled': return auMoinsUne(function (n) { var e = etatFichier(st, n); if (!e) return { lignes: ['not-found'], statut: 4 }; return { lignes: [e], statut: ['enabled', 'enabled-runtime', 'static', 'generated', 'alias', 'indirect'].indexOf(e) >= 0 ? 0 : 1 }; });
      case 'enable': return chaque(function (n) { var r = activer(st, n); if (maintenant && r.statut === 0) { var j = systemctlJob(st, n, 'start', sansBloquer); return { lignes: r.lignes.concat(j.lignes), statut: j.statut }; } return r; });
      case 'disable': return chaque(function (n) { var r = desactiver(st, n); if (maintenant) { var j = systemctlJob(st, n, 'stop', sansBloquer); return { lignes: r.lignes.concat(j.lignes), statut: j.statut }; } return r; });
      case 'mask': return chaque(function (n) {
        var ch = '/etc/systemd/system/' + n, i = sdInode(st.sys, ch, false);
        if (i && i.type === 'f') return { lignes: ['Failed to mask unit: File \'' + ch + '\' already exists'], statut: 1 };
        sdLien(st.sys, ch, '/dev/null'); rechargerGestionnaire(st);
        var l = ['Created symlink \'' + ch + '\' → \'/dev/null\'.'];
        if (maintenant) l = l.concat(systemctlJob(st, n, 'stop', sansBloquer).lignes);
        return { lignes: l, statut: 0 };
      });
      case 'unmask': return chaque(function (n) {
        var ch = '/etc/systemd/system/' + n, i = sdInode(st.sys, ch, false), l = [];
        SD_REPERTOIRES.slice(0, 2).forEach(function (rep) { var c2 = rep + '/' + n, i2 = sdInode(st.sys, c2, false); if (i2 && i2.type === 'l' && i2.cible === '/dev/null') { sdSupprimer(st.sys, c2); l.push('Removed \'' + c2 + '\'.'); } });
        void i; void ch;
        rechargerGestionnaire(st);
        return { lignes: l, statut: 0 };
      });
      case 'daemon-reload': rechargerGestionnaire(st); return { lignes: [], statut: 0 };
      case 'reset-failed': {
        var cibles = unites.length ? unites : Object.keys(st.rt);
        cibles.forEach(function (n) { var r = st.rt[n]; if (!r) return; if (r.actif === 'failed') setEtat(st, n, 'inactive', 'dead'); r.resultat = 'success'; r.lancements = []; r.nRestarts = 0; r.limiteAtteinte = null; });
        return { lignes: [], statut: 0 };
      }
      case 'get-default': return { lignes: [cibleParDefaut(st)], statut: 0 };
      case 'set-default': {
        var c = unites[0] ? nomComplet(unites[0]).replace(/\.service$/, '.target') : '';
        var u = charger(st, c);
        if (u.etatChargement !== 'loaded') return { lignes: ['Failed to set default target: Unit file ' + c + ' does not exist.'], statut: 1 };
        var l2 = [];
        if (sdExiste(st.sys, '/etc/systemd/system/default.target')) { sdSupprimer(st.sys, '/etc/systemd/system/default.target'); l2.push('Removed \'/etc/systemd/system/default.target\'.'); }
        sdLien(st.sys, '/etc/systemd/system/default.target', u.fichier);
        l2.push('Created symlink \'/etc/systemd/system/default.target\' → \'' + u.fichier + '\'.');
        rechargerGestionnaire(st);
        return { lignes: l2, statut: 0 };
      }
      case 'isolate': return chaque(function (n) {
        /* AllowIsolate= (défaut non) : refus, code 4 (VM : « Operation refused, unit may not be
         * isolated. ») ; sinon démarre l'unité et ses dépendances et arrête toutes les autres
         * (sauf IgnoreOnIsolate=yes). */
        var ui = charger(st, n);
        if (ui.etatChargement === 'loaded' && !oui(ui.eff.AllowIsolate)) return { lignes: ['Failed to start ' + n + ': Operation refused, unit may not be isolated.', 'See system logs and \'systemctl status ' + n + '\' for details.'], statut: 4 };
        var tr = transaction(st, n, 'start', { mode: 'isolate', arreterAutres: true }); if (!tr.ok) return { lignes: ['Failed to start ' + n + ': ' + tr.message], statut: 1 }; avancerJusqua(st, function () { return sansJob(st); }, 600000); return { lignes: [], statut: 0 }; });
      case 'kill': {
        var sg = 'SIGTERM';
        argv.forEach(function (a, i) { if (a === '-s' || a === '--signal') sg = argv[i + 1]; else if (/^--signal=/.test(a)) sg = a.slice(9); });
        sg = /^\d+$/.test(sg) ? Sig.nom(+sg) : 'SIG' + String(sg).replace(/^SIG/, '');
        unites = args.slice(1).filter(function (a) { return a !== argv[argv.indexOf('-s') + 1]; }).map(nomComplet);
        return chaque(function (n) {
          var r = rt(st, n);
          if (r.actif === 'active' || r.actif === 'activating') {
            /* VM : « Sent signal SIGKILL to main process 936 (sleep) on client request. » puis
             * « Killed unit cgroup with SIGKILL on client request. » */
            var cmdK = arr(charger(st, n).eff.ExecStart)[0] || '';
            journaliser(st, { unite: n, prio: 6, texte: n + ': Sent signal ' + sg + ' to main process ' + r.pid + ' (' + nomDe(cheminCommande(cmdK)).slice(0, 15) + ') on client request.' });
            journaliser(st, { unite: n, prio: 6, texte: n + ': Killed unit cgroup with ' + sg + ' on client request.' });
            tuerService(st, n, sg);
          }
          return { lignes: [], statut: 0 };
        });
      }
      case 'is-system-running': { var e = etatSysteme(st); return { lignes: [e], statut: e === 'running' ? 0 : 1 }; }
      case 'reboot': { var d = redemarrer(st); return { lignes: st.console.slice(), statut: 0, demarrage: d }; }
      case 'list-jobs': {
        var js = Object.keys(st.jobs).map(function (k) { return st.jobs[k]; }).sort(function (a, b) { return a.id - b.id; });
        if (!js.length) return { lignes: ['No jobs running.'], statut: 0 };
        /* Colonnes alignées (VM : « JOB  UNIT          TYPE  STATE »). */
        var lignesJ = [['JOB', 'UNIT', 'TYPE', 'STATE']].concat(js.map(function (j) { return [String(j.id), j.unite, j.type, j.etat === 'attente' ? 'waiting' : 'running']; }));
        var lj = [0, 0, 0];
        lignesJ.forEach(function (x) { for (var q = 0; q < 3; q++) lj[q] = Math.max(lj[q], x[q].length); });
        var o = lignesJ.map(function (x) { return x.slice(0, 3).map(function (c, q) { return pad(c, lj[q], true); }).join(' ') + ' ' + x[3]; });
        o.push('', js.length + ' jobs listed.');
        return { lignes: o, statut: 0 };
      }
      case 'edit': return { lignes: ['systemctl edit ouvre un éditeur : dans le simulateur, crée ou modifie le drop-in dans l\'éditeur de fichiers (/etc/systemd/system/' + (unites[0] || 'unité') + '.d/override.conf).'], statut: 1 };
      default: {
        /* verbs.c / strv_find_closest (systemd 257) : verbe le plus proche par la distance
         * d'édition, au plus 5, le premier dans l'ordre de systemctl à égalité (VM : « foo » →
         * « did you mean 'stop'? »). */
        var proche = null, dmin = Infinity;
        SD_VERBES_SYSTEMCTL.forEach(function (v) { var dv = levenshtein(v, sub); if (dv <= 5 && dv < dmin) { dmin = dv; proche = v; } });
        return { lignes: [proche && proche !== sub ? 'Unknown command verb \'' + sub + '\', did you mean \'' + proche + '\'?' : 'Unknown command verb \'' + sub + '\'.'], statut: 1 };
      }
    }
  }
  var SD_VERBES_SYSTEMCTL = ['list-units', 'list-automounts', 'list-paths', 'list-sockets', 'list-timers', 'list-jobs', 'list-machines', 'list-unit-files', 'list-dependencies', 'start', 'stop', 'condstop', 'reload', 'condreload', 'restart', 'try-restart', 'reload-or-restart', 'reload-or-try-restart', 'force-reload', 'condrestart', 'isolate', 'kill', 'clean', 'freeze', 'thaw', 'is-active', 'check', 'is-failed', 'show', 'cat', 'status', 'help', 'daemon-reload', 'daemon-reexec', 'log-level', 'log-target', 'service-log-level', 'service-log-target', 'service-watchdogs', 'show-environment', 'set-environment', 'unset-environment', 'import-environment', 'halt', 'poweroff', 'reboot', 'kexec', 'soft-reboot', 'sleep', 'suspend', 'hibernate', 'hybrid-sleep', 'suspend-then-hibernate', 'default', 'rescue', 'emergency', 'exit', 'switch-root', 'enable', 'disable', 'is-enabled', 'reenable', 'preset', 'preset-all', 'mask', 'unmask', 'link', 'revert', 'add-wants', 'add-requires', 'edit', 'get-default', 'set-default', 'set-property', 'is-system-running', 'bind', 'mount-image', 'whoami'];
  function levenshtein(a, b) {
    var d = [], i, j;
    for (i = 0; i <= a.length; i++) { d[i] = [i]; }
    for (j = 0; j <= b.length; j++) d[0][j] = j;
    for (i = 1; i <= a.length; i++) for (j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  function etatSysteme(st) {
    if (Object.keys(st.jobs).length) return 'starting';
    if (st.secours) return 'maintenance';
    return Object.keys(st.rt).some(function (k) { return st.rt[k].actif === 'failed'; }) ? 'degraded' : 'running';
  }

  /* ---- H.14 Catalogue des diagnostics du sous-système « systemd » ----
   * Chaque code se rattache à un type de linux-labo-programme.md §2.4 (systemd et journald)
   * ou §2.7 (démarrage et noyau). Les indices désignent l'unité, la directive, le fichier ou
   * l'étape, nomment la notion, puis posent une question ; jamais la directive à écrire, ni
   * la valeur, ni la commande. */
  var DIAG_SD = {
    SD_DEPENDANCE_SANS_ORDRE: { type: 'dependance-vs-ordre', categorie: 'systemd', titre: 'Dépendance sans ordre',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Une dépendance dit quelles unités démarrer ensemble, pas dans quel ordre : sans directive d\'ordre entre elles, systemd lance les deux en même temps.', 'Laquelle des deux unités doit être prête avant que l\'autre ne lance son programme, et qu\'est-ce qui l\'exprime dans {unite} ?'] },
    SD_ORDRE_SANS_DEPENDANCE: { type: 'dependance-vs-ordre', categorie: 'systemd', titre: 'Ordre sans dépendance',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Une directive d\'ordre ne s\'applique qu\'aux unités qui ont un job dans la même transaction : elle ne tire aucune unité.', 'Si l\'autre unité est arrêtée au moment du démarrage de {unite}, qu\'est-ce qui la ferait démarrer ?'] },
    SD_CYCLE_ORDRE: { type: 'dependance-vs-ordre', categorie: 'systemd', titre: 'Cycle d\'ordre',
      indices: ['Suis les directives d\'ordre à partir de {unite}.', 'Si chaque unité d\'une boucle doit attendre la suivante, aucune ne peut commencer : systemd casse le cycle en retirant un job.', 'Laquelle des deux unités doit vraiment attendre l\'autre, et quelle directive contredit ce sens ?'] },
    SD_DEPENDANCE_TROP_FAIBLE: { type: 'requires-vs-wants', categorie: 'systemd', titre: 'Dépendance trop faible',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Il y a des dépendances faibles, dont l\'échec n\'empêche rien, et des dépendances fortes, dont l\'échec fait échouer le job de l\'unité qui dépend.', 'Quel type de dépendance faut-il pour que {unite} ne démarre pas quand l\'autre échoue, et que faut-il en plus pour que systemd attende l\'issue de l\'autre ?'] },
    SD_DEPENDANCE_TROP_FORTE: { type: 'requires-vs-wants', categorie: 'systemd', titre: 'Dépendance trop forte',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Une dépendance forte propage l\'échec : le job de {unite} finit en « dependency » quand l\'autre unité échoue ou n\'est pas là.', '{unite} doit-elle vraiment refuser de démarrer sans l\'autre, ou seulement la démarrer si possible ?'] },
    SD_ARRET_NON_LIE: { type: 'bindsto-partof', categorie: 'systemd', titre: 'Arrêt ou redémarrage non propagé',
      indices: ['Regarde la section [Unit] de {unite} ({fichier}).', 'Wants= et Requires= disent quoi démarrer ensemble ; seules certaines dépendances font aussi suivre à {unite} l\'arrêt ou le redémarrage de l\'unité dont elle dépend, et pas dans les mêmes cas.', 'Quand l\'autre unité s\'arrête (par une commande ou parce qu\'elle tombe), qu\'est-ce qui doit arriver à {unite}, et quelle dépendance le décrit ?'] },
    SD_TYPE_SERVICE: { type: 'type-service', categorie: 'systemd', titre: 'Type= ne correspond pas au programme',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Type= dit à systemd à quel moment le service est démarré : juste après le fork, quand le premier processus sort, quand le programme le signale, ou à la fin du programme.', 'Que fait réellement le programme de {unite} au démarrage (il reste au premier plan, il se détache, il prévient systemd ?), et quel Type= le décrit ?'] },
    SD_RESTART_BOUCLE: { type: 'restart-boucle', categorie: 'systemd', titre: 'Redémarrage automatique inadapté',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Restart= dit dans quels cas systemd relance le programme quand il se termine, RestartSec= combien de temps il attend avant.', 'Dans quel cas le programme de {unite} se termine-t-il ici, et la politique de redémarrage le couvre-t-elle comme tu le veux ?'] },
    SD_START_LIMIT: { type: 'start-limit', categorie: 'systemd', titre: 'Limite de démarrage atteinte',
      indices: ['Regarde les redémarrages de {unite} dans le journal.', 'systemd refuse de démarrer une unité qui a démarré trop de fois dans une fenêtre de temps (StartLimitIntervalSec=, StartLimitBurst=) ; chaque redémarrage automatique compte.', 'Combien de démarrages tombent dans une fenêtre avec le délai actuel entre deux tentatives, et quel réglage de {unite} change ce nombre ?'] },
    SD_DROPIN_PRIORITE: { type: 'drop-in-priorite', categorie: 'systemd', titre: 'Un autre fichier l\'emporte',
      indices: ['La valeur effective de {directive} pour {unite} vient de {fichier}.', 'Les drop-ins s\'appliquent après le fichier principal, par ordre alphabétique de leur nom quel que soit leur répertoire ; à nom égal, /etc cache /run qui cache /usr/lib.', 'Quel fichier est lu en dernier pour {unite}, et où poser ta valeur pour qu\'elle passe après lui sans toucher aux autres ?'] },
    SD_LISTE_NON_VIDEE: { type: 'liste-non-videe', categorie: 'systemd', titre: 'Directive de liste complétée au lieu d\'être remplacée',
      indices: ['Regarde {directive} pour {unite} : {fichier}.', 'Certaines directives sont des listes : une nouvelle affectation dans un drop-in s\'ajoute aux précédentes au lieu de les remplacer.', 'Combien de valeurs {directive} a-t-elle une fois tous les fichiers lus, et comment ton drop-in peut-il repartir d\'une liste vide ?'] },
    SD_UNITE_REFUSEE: { type: 'liste-non-videe', categorie: 'systemd', titre: 'Unité refusée au chargement',
      indices: ['Regarde la ligne « Refusing » de {unite} dans le journal, puis {fichier}.', 'systemd refuse au chargement une unité incomplète (un service sans rien à lancer, une socket sans rien à écouter) : elle ne démarre alors ni à la main ni par une dépendance.', 'Une fois tous les fichiers de {unite} lus dans l\'ordre, que reste-t-il de la directive que systemd réclame ?'] },
    SD_DAEMON_RELOAD: { type: 'daemon-reload-oublie', categorie: 'systemd', titre: 'Configuration chargée périmée',
      indices: ['Compare les fichiers de {unite} sur le disque et la configuration que systemd utilise.', 'systemd lit un fichier d\'unité quand il le charge ; une modification sur le disque n\'est pas vue tant que le gestionnaire ne relit pas sa configuration (systemctl le signale par un avertissement).', 'Qu\'as-tu fait après avoir modifié les fichiers de {unite} pour que systemd les relise ?'] },
    SD_INSTALL_ABSENT: { type: 'install-absent', categorie: 'systemd', titre: 'Rien n\'est activé au démarrage',
      indices: ['Regarde la section [Install] de {unite} ({fichier}).', 'systemctl enable crée des liens à partir de la section [Install] ; sans elle, il n\'y a rien à créer et rien ne tire l\'unité au démarrage.', 'Quelle cible du démarrage devrait tirer {unite}, et où le fichier l\'indique-t-il à systemctl enable ?'] },
    SD_NON_ACTIVEE: { type: 'install-absent', categorie: 'systemd', titre: 'Unité non activée',
      indices: ['Regarde si quelque chose tire {unite} au démarrage.', 'Une section [Install] ne sert à rien tant que les liens qu\'elle décrit n\'ont pas été créés ; démarrer une unité à la main ne la fait pas démarrer au prochain boot.', 'Quelle commande lit la section [Install] de {unite} et crée ce qui la fera démarrer au boot ?'] },
    SD_MASQUE: { type: 'masque', categorie: 'systemd', titre: 'Unité masquée',
      indices: ['Regarde le fichier qui définit {unite} : {fichier}.', 'Une unité masquée est un lien vers /dev/null dans un répertoire prioritaire : elle ne peut être démarrée ni à la main, ni par une dépendance.', 'Ce masque est-il voulu ici, et que faut-il défaire pour que {unite} redevienne démarrable ?'] },
    SD_SOCKET: { type: 'socket-activation', categorie: 'systemd', titre: 'Socket et service ne se correspondent pas',
      indices: ['Regarde {unite} et {directive} ({fichier}).', 'Avec l\'activation par socket, systemd ouvre le port lui-même et passe le descripteur au service qu\'il démarre à la première connexion ; le nom du service et Accept= décident lequel, et le service ne doit pas rouvrir le port.', 'Quel service la socket démarre-t-elle à la connexion, existe-t-il, et que fait son programme du port ?'] },
    SD_TIMER: { type: 'timer-calendrier', categorie: 'systemd', titre: 'Le timer ne déclenche pas comme voulu',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Un timer déclenche son service aux instants de son calendrier tant qu\'il est actif ; un instant passé machine éteinte n\'est rattrapé que si le timer garde la trace de son dernier déclenchement.', 'Quand le timer de {unite} a-t-il déclenché pour la dernière fois, et que se passe-t-il au redémarrage si l\'heure prévue est passée ?'] },
    SD_EXEC: { type: 'exec-introuvable', categorie: 'systemd', titre: 'Programme introuvable ou non exécutable',
      indices: ['Regarde {directive} dans {unite} ({fichier}) et le statut de sortie dans le journal.', 'Un échec de systemd à l\'étape d\'exécution veut dire que l\'appel système qui remplace le programme a échoué : le fichier n\'existe pas au chemin donné, ou il n\'est pas exécutable par l\'utilisateur du service.', 'Le chemin de {directive} existe-t-il, avec un droit d\'exécution pour l\'utilisateur qui lance {unite} ?'] },
    SD_UTILISATEUR: { type: 'utilisateur-inconnu', categorie: 'systemd', titre: 'Utilisateur du service inconnu',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Un échec de systemd à l\'étape de l\'utilisateur veut dire qu\'il n\'a pas pu trouver les identifiants de l\'utilisateur demandé, avant même de lancer le programme.', 'Le compte nommé dans {unite} existe-t-il sur la machine ?'] },
    SD_ENVIRONNEMENT: { type: 'environnement-minimal', categorie: 'systemd', titre: 'Variable absente de l\'environnement du service',
      indices: ['Regarde la ligne du programme de {unite} dans le journal, puis l\'environnement que {unite} définit ({fichier}).', 'Un service ne reçoit pas l\'environnement de ton shell : seulement un PATH fixe et ce que son unité définit.', 'De quelle variable le programme a-t-il besoin, et où la donner pour qu\'elle arrive au service ?'] },
    SD_PROGRAMME_ECHEC: { type: 'cause-racine', categorie: 'systemd', titre: 'Le programme du service échoue',
      indices: ['Regarde les lignes du programme de {unite} dans le journal, juste avant sa sortie.', 'systemd ne fait que constater le statut de sortie : la cause est dans ce que le programme écrit avant de sortir.', 'Qu\'est-ce que le programme de {unite} réclame, et est-ce présent sur la machine ?'] },
    SD_UNITE_ABSENTE: { type: 'saisie', categorie: 'systemd', titre: 'Unité introuvable',
      indices: ['Regarde le nom {unite} et l\'endroit où il est cité.', 'systemd cherche un fichier d\'unité de ce nom exact dans /etc/systemd/system, /run/systemd/system et /usr/lib/systemd/system.', 'Le nom cité correspond-il à un fichier existant, à la lettre et à l\'extension près ?'] },
    SD_CONDITION: { type: 'dependance-vs-ordre', categorie: 'systemd', titre: 'Condition non remplie : unité sautée',
      indices: ['Regarde {directive} dans {unite} ({fichier}).', 'Une condition fausse ne fait pas échouer l\'unité : systemd la saute et le job finit sans rien démarrer.', 'La condition de {unite} est-elle vraie sur cette machine au moment du démarrage ?'] },
    SD_LINT: { type: 'saisie', categorie: 'systemd', titre: 'Directive ignorée par systemd',
      indices: ['Regarde {fichier}, directive {directive}.', 'systemd ignore une directive inconnue, mal placée dans une section, ou dont la valeur ne se lit pas, avec un avertissement que systemd-analyze verify affiche.', 'Le nom, la section et la valeur de cette directive sont-ils ceux que la page de manuel décrit ?'] },
    SD_ETAT_UNITE: { type: 'cause-racine', categorie: 'systemd', titre: 'État de l\'unité inattendu',
      indices: ['Regarde l\'état de {unite} et ses lignes dans le journal.', 'L\'état d\'une unité vient de la transaction qui l\'a tirée (ou non) et de ce qu\'a fait son programme.', 'Qui devait démarrer ou arrêter {unite}, et qu\'est-ce qui s\'est passé à ce moment-là ?'] },
    SD_CONNEXION: { type: 'socket-activation', categorie: 'systemd', titre: 'Connexion non servie',
      indices: ['Regarde qui écoute le port {port}.', 'Une connexion n\'est servie que si une socket ou un service actif écoute le port et que le programme qui la reçoit sait la traiter.', 'Quelle unité devait recevoir la connexion sur ce port, et dans quel état est-elle ?'] },
    SD_FSTAB: { type: 'fstab-bloquant', categorie: 'systemd', titre: 'Un montage de fstab bloque le démarrage',
      indices: ['Regarde la ligne {ligne} de /etc/fstab ({unite}).', 'Chaque ligne de fstab devient une unité mount ; sans option particulière, local-fs.target la requiert, et l\'échec de local-fs.target envoie la machine en mode d\'urgence.', 'Ce montage doit-il empêcher le démarrage quand son disque est absent ? Quelle option de fstab change ce que local-fs.target exige de lui ?'] },
    SD_JOURNAL_VOLATILE: { type: 'journal-volatile', categorie: 'systemd', titre: 'Journal en mémoire seulement',
      indices: ['Regarde la configuration de journald ({fichier}).', 'Storage=auto n\'écrit sur le disque que si le répertoire du journal persistant existe ; sinon le journal vit en mémoire et disparaît au redémarrage.', 'Où journald écrit-il aujourd\'hui, et qu\'est-ce qui le ferait écrire sur le disque au prochain démarrage ?'] },
    SD_DEMARRAGE_BLOQUE: { type: 'etape-demarrage', categorie: 'demarrage', titre: 'Le démarrage attend une unité qui ne finit pas',
      indices: ['Regarde les jobs encore en attente au démarrage, en particulier {unite}.', 'Une cible n\'est atteinte que quand les unités ordonnées avant elle ont fini de démarrer ; une unité qui ne finit jamais bloque tout ce qui l\'attend.', 'Comment démarrer la machine sans tirer {unite}, puis l\'empêcher d\'être démarrée du tout ?'] },
    BOOT_INITRAMFS: { type: 'initramfs-perime', categorie: 'demarrage', titre: 'Pilote de la racine absent de l\'initramfs',
      indices: ['Le démarrage s\'arrête à l\'étape {etape}.', 'L\'initramfs doit contenir le pilote du contrôleur qui porte la racine ; il est figé au moment où il a été généré, avec la liste de modules de ce moment-là.', 'Pour quel matériel l\'image actuelle a-t-elle été générée, et que faut-il changer avant de la régénérer ?'] },
    BOOT_MODULE_ABSENT: { type: 'module-absent', categorie: 'demarrage', titre: 'Module non chargé au démarrage',
      indices: ['Regarde l\'étape {etape} pour le module {module}.', 'Un module chargé à la main disparaît au redémarrage ; au démarrage, systemd-modules-load ne charge que ceux que ses fichiers de configuration nomment.', 'Quel fichier lu au démarrage nomme {module} ?'] },
    BOOT_MODULE_LISTE_NOIRE: { type: 'module-absent', categorie: 'demarrage', titre: 'Module en liste noire',
      indices: ['Regarde {fichier} pour le module {module}.', 'Une liste noire de modprobe empêche aussi systemd-modules-load de charger le module (« deny-listed » dans le journal).', 'Cette liste noire est-elle encore voulue pour {module} ?'] },
    BOOT_SYSCTL_NON_PERSISTANT: { type: 'sysctl-non-persistant', categorie: 'demarrage', titre: 'Valeur posée à chaud seulement',
      indices: ['Regarde d\'où vient la valeur de {cle} au démarrage.', 'sysctl -w change le noyau jusqu\'au redémarrage seulement ; au démarrage, systemd-sysctl relit les fichiers de sysctl.d.', 'Quel fichier lu au démarrage pose {cle} ?'] },
    BOOT_SYSCTL_PRIORITE: { type: 'sysctl-priorite', categorie: 'demarrage', titre: 'Un autre fichier sysctl l\'emporte',
      indices: ['La valeur de {cle} au démarrage vient de {fichier}.', 'systemd-sysctl lit tous les fichiers de sysctl.d par ordre alphabétique de leur nom ; la dernière affectation d\'une clé l\'emporte.', 'Quel nom de fichier ferait lire ta valeur après celle de {fichier} ?'] },
    BOOT_CMDLINE: { type: 'cmdline', categorie: 'demarrage', titre: 'Paramètre absent de la ligne de commande',
      indices: ['Regarde la ligne de commande du noyau au dernier démarrage (étape {etape}).', 'Une modification faite dans le menu de GRUB ne vaut que pour un démarrage ; pour durer, le paramètre doit être dans le fichier dont GRUB est généré.', 'Où ce paramètre doit-il être écrit pour se retrouver à chaque démarrage ?'] },
    BOOT_UPDATE_GRUB: { type: 'cmdline', categorie: 'demarrage', titre: 'Configuration de GRUB non régénérée',
      indices: ['Compare {fichier} et la ligne de commande du dernier démarrage.', 'GRUB ne lit pas /etc/default/grub au démarrage : il lit grub.cfg, généré à partir de ce fichier par une commande.', 'Qu\'as-tu fait après avoir modifié {fichier} pour que grub.cfg en tienne compte ?'] },
    BOOT_SECOURS: { type: 'cmdline', categorie: 'demarrage', titre: 'Mode secours non atteint',
      indices: ['Regarde la cible atteinte au démarrage (étape {etape}).', 'La ligne de commande du noyau peut demander une autre cible que celle par défaut, pour un seul démarrage.', 'Quel paramètre, ajouté une seule fois au démarrage, fait viser la cible de secours ?'] },
    BOOT_ETAPE: { type: 'etape-demarrage', categorie: 'demarrage', titre: 'Le démarrage n\'atteint pas la cible',
      indices: ['Regarde la frise du démarrage : elle s\'arrête à l\'étape {etape}.', 'Chaque étape du démarrage suppose la précédente : firmware, chargeur, noyau, initramfs, racine, systemd, puis les cibles.', 'Quelle est la première étape qui échoue, et qu\'est-ce que le journal ou la console en disent ?'] }
  };

  /* ---- H.15 Analyse des causes ----
   * Pour un objectif en échec, on remonte à la cause et on la localise : unité, directive,
   * fichier et ligne (ou.genre « unite ») ; étape du démarrage (ou.genre « etape »). */
  function ouUnite(st, n, directive, extra) {
    var u = st.charge[n] || charger(st, n), src = null;
    if (directive && u.srcDep && u.srcDep[directive]) { var k = Object.keys(u.srcDep[directive]); if (k.length) src = u.srcDep[directive][extra && extra.cible && u.srcDep[directive][extra.cible] ? extra.cible : k[k.length - 1]]; }
    if (!src && directive && u.src && u.src[directive]) src = u.src[directive][u.src[directive].length - 1];
    var o = { genre: 'unite', unite: n, directive: directive || undefined, fichier: src ? src.fichier : (u.fichier || undefined), ligne: src ? src.ligne : undefined };
    if (extra) Object.keys(extra).forEach(function (k2) { if (k2 !== 'cible') o[k2] = extra[k2]; });
    return o;
  }
  function dirDep(st, n, cible, kinds) {
    var u = charger(st, n);
    for (var i = 0; i < kinds.length; i++) if (arr(u.eff[kinds[i]]).indexOf(cible) >= 0 || (kinds[i] === 'Wants' && u.liens.Wants.indexOf(cible) >= 0) || (kinds[i] === 'Requires' && u.liens.Requires.indexOf(cible) >= 0)) return kinds[i];
    return null;
  }
  function dernierJob(st, n, depuisT) { var l = st.jobsFinis.filter(function (j) { return j.unite === n && j.t >= (depuisT || 0) && j.type !== 'stop'; }); return l.length ? l[l.length - 1] : null; }
  function jobsDe(st, n, depuisT) { return st.jobsFinis.filter(function (j) { return j.unite === n && j.t >= (depuisT || 0); }); }
  /* Pourquoi n n'est-il pas actif ? (ou pourquoi a-t-il échoué) */
  function causeInactif(st, n, depuisT) {
    var u = charger(st, n), r = rt(st, n);
    if (u.etatChargement === 'not-found') return diag('SD_UNITE_ABSENTE', { genre: 'unite', unite: n }, 'Aucun fichier ne définit ' + n + '.');
    if (u.etatChargement === 'masked') return diag('SD_MASQUE', { genre: 'unite', unite: n, fichier: u.fichier }, n + ' est masquée (' + u.fichier + ' pointe vers /dev/null).');
    if (u.etatChargement === 'bad-setting') return diagRefus(st, n, u);
    if (modifieSurDisque(st, n)) return diag('SD_DAEMON_RELOAD', { genre: 'unite', unite: n, fichier: u.fichier }, 'Les fichiers de ' + n + ' ont changé sur le disque depuis le dernier chargement : systemd utilise encore l\'ancienne configuration.');
    var j = dernierJob(st, n, depuisT);
    if (j && j.resultat === 'dependency') {
      var dep = (j.info && j.info.depuis) || null;
      var kind = dep ? dirDep(st, n, dep, ['Requires', 'BindsTo', 'Requisite']) : null;
      if (dep && kind) return diag('SD_DEPENDANCE_TROP_FORTE', ouUnite(st, n, kind, { cible: dep }), 'Le job de ' + n + ' a fini en « dependency » : ' + dep + ', tiré par ' + kind + '=, n\'a pas démarré.');
      return diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, 'Le job de ' + n + ' a fini en « dependency ».');
    }
    if (j && (j.resultat === 'skipped' || (j.info && j.info.condition))) return diag('SD_CONDITION', ouUnite(st, n, 'ConditionPathExists'), n + ' a été sautée : condition non remplie.');
    if (r.limiteAtteinte) return diag('SD_START_LIMIT', ouUnite(st, n, u.eff.StartLimitBurst !== undefined ? 'StartLimitBurst' : u.eff.RestartSec !== undefined ? 'RestartSec' : u.eff.Restart !== undefined ? 'Restart' : null, { etape: 'redemarrage' }), n + ' a démarré ' + r.limiteAtteinte.n + ' fois en ' + texteDuree(r.limiteAtteinte.intervalle) + ' : systemd refuse un démarrage de plus (« Start request repeated too quickly »), après ' + r.nRestarts + ' redémarrage(s) automatique(s).');
    if (r.echecLancement) {
      var e = r.echecLancement;
      if (e.code === 217) return diag('SD_UTILISATEUR', ouUnite(st, n, 'User'), n + ' : statut 217/USER, l\'utilisateur « ' + u.eff.User + ' » n\'existe pas.');
      if (e.code === 203) return diag('SD_EXEC', ouUnite(st, n, e.commande === 'ExecStartPre' ? 'ExecStartPre' : 'ExecStart'), n + ' : statut 203/EXEC (' + (e.errno === 'ENOENT' ? 'fichier absent' : 'exécution refusée') + ').');
    }
    if (r.delaiDepasse && (r.delaiDepasse.type === 'forking' || r.delaiDepasse.type === 'notify')) return diag('SD_TYPE_SERVICE', ouUnite(st, n, 'Type'), n + ' (Type=' + r.delaiDepasse.type + ') n\'a jamais été déclaré démarré : TimeoutStartSec dépassé, Result=timeout.');
    if (r.finProgramme && r.finProgramme.parentDemon) return diag('SD_TYPE_SERVICE', ouUnite(st, n, 'Type'), 'Le processus lancé par ' + n + ' est sorti en 0 après avoir détaché son démon : systemd a considéré le service terminé et a arrêté son groupe de contrôle.');
    var pb = r.proc && r.proc.probleme;
    if (pb && pb.genre === 'environnement') return diag('SD_ENVIRONNEMENT', ouUnite(st, n, u.eff.Environment !== undefined ? 'Environment' : 'ExecStart'), 'Le programme de ' + n + ' est sorti en erreur : une variable d\'environnement lui manque.');
    if (pb && pb.genre === 'pas-pret') {
      var x = pb.unite, kd = dirDep(st, n, x, ['Requires', 'Wants', 'BindsTo', 'Requisite']);
      if (ordonneAvant(st, x, n)) return diag('SD_TYPE_SERVICE', ouUnite(st, x, 'Type'), n + ' a été lancé dès que systemd a vu ' + x + ' démarré, mais le programme de ' + x + ' n\'était pas encore prêt.');
      if (kd) return diag('SD_DEPENDANCE_SANS_ORDRE', ouUnite(st, n, kd, { cible: x }), n + ' et ' + x + ' ont été lancés en même temps : ' + n + ' n\'attend pas que ' + x + ' soit prêt.');
      return diag('SD_DEPENDANCE_SANS_ORDRE', ouUnite(st, n, null), n + ' a besoin de ' + x + ' mais rien ne le dit à systemd.');
    }
    if (pb && pb.genre === 'port') {
      var sk = st.ecoutes[pb.port] || (socketsDe(st, n)[0]);
      return diag('SD_SOCKET', ouUnite(st, n, 'ExecStart', sk ? { socket: sk } : undefined), 'Le programme de ' + n + ' ouvre lui-même le port ' + pb.port + ', déjà tenu par ' + (pb.tenu || 'une autre unité') + '.');
    }
    if (pb && pb.genre === 'fichier') return diag('SD_PROGRAMME_ECHEC', ouUnite(st, n, 'ExecStart'), 'Le programme de ' + n + ' est sorti en erreur (il ne trouve pas un fichier dont il a besoin).');
    if (r.resultat !== 'success' && r.nRestarts > 0 && (u.eff.Restart || 'no') !== 'no') return diag('SD_RESTART_BOUCLE', ouUnite(st, n, 'Restart'), n + ' redémarre (' + r.nRestarts + ' fois) sans jamais tenir : Result=' + r.resultat + '.');
    if (r.resultat !== 'success') return diag('SD_PROGRAMME_ECHEC', ouUnite(st, n, 'ExecStart'), 'Le programme de ' + n + ' est sorti en erreur (Result=' + r.resultat + ').');
    /* Jamais démarrée : qui aurait dû la tirer ? */
    if (!j) {
      var cyc = st.evenements.filter(function (ev) { return ev.type === 'cycle' && ev.unite === n; })[0];
      if (cyc) { var autre = cyc.cycle.filter(function (x2) { return x2 !== n; })[0]; return diag('SD_CYCLE_ORDRE', ouUnite(st, n, 'After', { cible: autre }), 'Cycle d\'ordre ' + cyc.cycle.join(' → ') + ' : systemd a retiré le job de ' + n + '.'); }
      var ordonnes = Object.keys(st.charge).filter(function (m) { var v = st.charge[m]; return v.etatChargement === 'loaded' && arr(v.eff.After).indexOf(n) >= 0 && !dirDep(st, m, n, ['Requires', 'Wants', 'BindsTo', 'Requisite']); });
      if (ordonnes.length) return diag('SD_ORDRE_SANS_DEPENDANCE', ouUnite(st, ordonnes[0], 'After', { cible: n }), ordonnes[0] + ' s\'ordonne après ' + n + ' sans la tirer : ' + n + ' n\'a pas été démarrée.');
      return diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, n + ' n\'a été démarrée par rien.');
    }
    return diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, n + ' est ' + r.actif + ' (' + r.sous + ').');
  }
  SDM.causeInactif = causeInactif;
  /* Unité refusée au chargement (bad-setting) : la cause dépend du refus. « more than one
   * ExecStart= » → liste complétée ; Restart= interdit pour un oneshot → politique de
   * redémarrage ; plus rien à lancer ou à écouter → une clé mal écrite dans la section (lint),
   * sinon le refus lui-même, localisé sur la remise à zéro qui a vidé la liste. */
  function diagRefus(st, n, u) {
    var d0 = u.mauvais.directive, srcs = u.src[d0] || [];
    var s0 = srcs.filter(function (x) { return !x.remise; });
    var s = s0.length ? s0[s0.length - 1] : srcs[srcs.length - 1] || {};
    var cst = n + ' refusée au chargement : « ' + u.mauvais.texte + ' »';
    if (u.type === 'timer') return diag('SD_TIMER', { genre: 'unite', unite: n, directive: d0, fichier: s.fichier || u.fichier, ligne: s.ligne }, n + ' refusée au chargement : ' + u.mauvais.texte);
    if (u.mauvais.genre === 'plusieurs') return diag('SD_LISTE_NON_VIDEE', { genre: 'unite', unite: n, directive: d0, fichier: s.fichier || u.fichier, ligne: s.ligne }, cst + ' (' + arr(u.eff[d0]).length + ' valeur(s) après lecture de tous les fichiers).');
    if (u.mauvais.genre === 'restart') return diag('SD_RESTART_BOUCLE', { genre: 'unite', unite: n, directive: 'Restart', fichier: u.mauvais.fichier || u.fichier, ligne: u.mauvais.ligne }, cst + '.');
    var section = u.type === 'socket' ? 'Socket' : 'Service';
    var faute = u.erreurs.filter(function (e) { return e.inconnue && e.section === section && SD_DIRECTIVES[e.section]; })[0];
    if (faute) return diag('SD_LINT', { genre: 'unite', unite: n, directive: faute.directive, fichier: faute.fichier, ligne: faute.ligne }, cst + ' ; ' + faute.fichier + ':' + faute.ligne + ' : ' + faute.texte);
    var remise = srcs.filter(function (x) { return x.remise; }).pop();
    return diag('SD_UNITE_REFUSEE', { genre: 'unite', unite: n, directive: d0, fichier: remise ? remise.fichier : u.fichier, ligne: remise ? remise.ligne : undefined }, cst + '.');
  }
  /* Pourquoi n est-il encore actif alors qu'il devait s'arrêter ? */
  function causeActif(st, n) {
    var u = charger(st, n);
    var morte = deps(st, u, 'Requires').concat(deps(st, u, 'Wants')).concat(arr(u.eff.After)).filter(function (d) { var r = st.rt[d]; return r && (r.actif === 'inactive' || r.actif === 'failed') && r.historique.some(function (h) { return h.actif === 'active'; }) && !/\.target$/.test(d); });
    if (morte.length) { var k = dirDep(st, n, morte[0], ['Requires', 'Wants']) || 'After'; return diag('SD_ARRET_NON_LIE', ouUnite(st, n, k, { cible: morte[0] }), morte[0] + ' s\'est arrêtée, mais rien ne fait suivre cet arrêt à ' + n + '.'); }
    return diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, n + ' est encore active.');
  }

  /* ---- H.16 Objectifs ----
   * ctx.sd : état systemd de la machine évaluée ; ctx.apresReboot : même scénario suivi d'un
   * redémarrage (calculé par l'exercice quand un objectif le demande). */
  function sdBase(ctx) { return ctx.sd || (ctx.machine && ctx.machine.systemd); }
  function sdCtx(ctx, o) { var reboot = o.apres === 'reboot' || o.apres === 'boot' || REBOOT_IMPLICITE[o.type]; return reboot ? (ctx.sdReboot || sdBase(ctx)) : sdBase(ctx); }
  var REBOOT_IMPLICITE = { 'active-au-demarrage': true, 'demarrage-atteint': true, 'journal-persistant': true, atteint: true, 'cmdline-contient': true, 'module-charge': true };
  function etatA(st, n, t) {
    var r = rt(st, n);
    if (t === undefined) return { actif: r.actif, sous: r.sous };
    var tt = st.t0Exercice + lireDuree(t, 0), e = { actif: 'inactive', sous: 'dead' };
    r.historique.forEach(function (h) { if (h.t <= tt && h.boot === st.boot) e = h; });
    return e;
  }
  var GOALS_SD = {
    'etat-unite': function (ctx, o) {
      var st = sdCtx(ctx, o), n = nomComplet(o.unite), e = etatA(st, n, o.t);
      var att = o.attendu || 'active';
      if (e.actif === att) return { ok: true, constat: n + ' est ' + e.actif + ' (' + e.sous + ').' };
      var d = att === 'active' || att === 'activating' ? causeInactif(st, n, st.t0Exercice) : causeActif(st, n);
      return { ok: false, constat: n + ' est ' + e.actif + ' (' + e.sous + ').', diagnostic: d };
    },
    resultat: function (ctx, o) {
      var st = sdCtx(ctx, o), n = nomComplet(o.unite), r = rt(st, n);
      var att = o.attendu || 'success';
      var vu = r.resultat;
      if (vu === att) return { ok: true, constat: 'Result=' + vu + ' pour ' + n + '.' };
      return { ok: false, constat: 'Result=' + vu + ' pour ' + n + '.', diagnostic: att === 'success' ? causeInactif(st, n, st.t0Exercice) : diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, 'Result=' + vu + ' pour ' + n + '.') };
    },
    job: function (ctx, o) {
      var st = sdCtx(ctx, o), n = nomComplet(o.unite), j = dernierJob(st, n, st.t0Exercice);
      var vu = j ? j.resultat : 'aucun', att = o.attendu || 'done';
      if (vu === att) return { ok: true, constat: 'Le job de ' + n + ' a fini en « ' + vu + ' ».' };
      var cst = j ? 'Le job de ' + n + ' a fini en « ' + vu + ' ».' : 'Aucun job pour ' + n + '.';
      var d;
      if (att === 'dependency') {
        var u = charger(st, n);
        var echoues = Object.keys(st.rt).filter(function (m) { return m !== n && (st.rt[m].actif === 'failed' || jobsDe(st, m, st.t0Exercice).some(function (x) { return ['failed', 'dependency', 'timeout'].indexOf(x.resultat) >= 0; })); });
        var faible = echoues.map(function (m) { return { m: m, k: dirDep(st, n, m, ['Wants']) }; }).filter(function (x) { return x.k; })[0];
        var fort = echoues.map(function (m) { return { m: m, k: dirDep(st, n, m, ['Requires', 'BindsTo', 'Requisite']) }; }).filter(function (x) { return x.k; })[0];
        if (fort && !ordonneAvant(st, fort.m, n)) d = diag('SD_DEPENDANCE_SANS_ORDRE', ouUnite(st, n, fort.k, { cible: fort.m }), cst + ' ' + n + ' a été lancé en même temps que ' + fort.m + ' : son job était fini avant l\'échec de ' + fort.m + '.');
        else if (faible) d = diag('SD_DEPENDANCE_TROP_FAIBLE', ouUnite(st, n, faible.k, { cible: faible.m }), cst + ' ' + faible.m + ' a échoué, mais ' + n + ' ne dépend de lui que faiblement.');
        else d = diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, cst);
        void u;
      } else if (att === 'done' && vu === 'dependency') d = causeInactif(st, n, st.t0Exercice);
      else d = att === 'done' ? causeInactif(st, n, st.t0Exercice) : diag('SD_ETAT_UNITE', { genre: 'unite', unite: n }, cst);
      return { ok: false, constat: cst, diagnostic: d };
    },
    avant: function (ctx, o) {
      var st = sdCtx(ctx, o), a = nomComplet(o.a), b = nomComplet(o.b), ra = rt(st, a), rb = rt(st, b);
      var lanceB = rb.historique.length ? (function () { var l = st.evenements.filter(function (ev) { return ev.type === 'lancement' && ev.unite === b && ev.t >= st.t0Exercice; }); return l.length ? l[0].t : rb.lance; })() : rb.lance;
      var pretA = ra.historique.filter(function (h) { return h.actif === 'active' && h.t >= st.t0Exercice; }).map(function (h) { return h.t; })[0];
      if (pretA === undefined && ra.actif === 'active') pretA = ra.actifDepuis;
      var ok = lanceB !== undefined && pretA !== undefined && pretA <= lanceB && (ordonneAvant(st, a, b) || pretA < lanceB);
      if (ok) return { ok: true, constat: a + ' était démarré avant le lancement de ' + b + '.' };
      var kd = dirDep(st, b, a, ['Requires', 'Wants', 'BindsTo', 'Requisite']);
      var d, apresA = arr(charger(st, b).eff.After).indexOf(a) >= 0;
      if (kd && !ordonneAvant(st, a, b)) d = diag('SD_DEPENDANCE_SANS_ORDRE', ouUnite(st, b, kd, { cible: a }), b + ' et ' + a + ' ont été lancés en même temps : rien n\'ordonne ' + b + ' après ' + a + '.');
      else if (!kd && apresA && pretA === undefined) d = diag('SD_ORDRE_SANS_DEPENDANCE', ouUnite(st, b, 'After', { cible: a }), b + ' s\'ordonne après ' + a + ' sans la tirer : ' + a + ' n\'a pas démarré.');
      else if (pretA === undefined) d = causeInactif(st, a, st.t0Exercice);
      else if (!kd) d = diag('SD_ORDRE_SANS_DEPENDANCE', ouUnite(st, b, apresA ? 'After' : null, { cible: a }), b + ' ne tire pas ' + a + ' et ne l\'attend pas.');
      else d = diag('SD_ETAT_UNITE', { genre: 'unite', unite: b }, b + ' a été lancé avant que ' + a + ' soit démarré.');
      return { ok: false, constat: b + ' a été lancé ' + (pretA === undefined ? 'sans que ' + a + ' soit démarré.' : 'avant que ' + a + ' soit démarré.'), diagnostic: d };
    },
    redemarrages: function (ctx, o) {
      var st = sdCtx(ctx, o), n = nomComplet(o.unite), r = rt(st, n), v = r.nRestarts;
      if ((o.max === undefined || v <= +o.max) && (o.min === undefined || v >= +o.min)) return { ok: true, constat: n + ' : ' + v + ' redémarrage(s) automatique(s).' };
      var d;
      if (o.min !== undefined && v < +o.min) d = r.limiteAtteinte ? causeInactif(st, n, st.t0Exercice) : diag('SD_RESTART_BOUCLE', ouUnite(st, n, 'Restart'), n + ' ne redémarre que ' + v + ' fois.');
      else d = diag('SD_RESTART_BOUCLE', ouUnite(st, n, 'Restart'), n + ' redémarre ' + v + ' fois.');
      return { ok: false, constat: n + ' : ' + v + ' redémarrage(s) automatique(s).', diagnostic: d };
    },
    'active-au-demarrage': function (ctx, o) {
      var st = ctx.sdReboot || sdBase(ctx), n = nomComplet(o.unite), r = rt(st, n);
      if (r.actif === 'active') return { ok: true, constat: n + ' est active après le redémarrage.' };
      var cst = n + ' est ' + r.actif + ' après le redémarrage.';
      var u = charger(st, n);
      if (u.etatChargement === 'loaded' && !dernierJob(st, n, st.bootT)) {
        var disque = chargerDepuisDisque(st, n);
        var inst = ['WantedBy', 'RequiredBy', 'Alias'].some(function (k) { return arr(disque.eff[k]).length; });
        if (!inst) return { ok: false, constat: cst, diagnostic: diag('SD_INSTALL_ABSENT', { genre: 'unite', unite: n, fichier: u.fichier, section: 'Install' }, cst + ' Sa section [Install] est vide : enable n\'a rien créé.') };
        return { ok: false, constat: cst, diagnostic: diag('SD_NON_ACTIVEE', { genre: 'unite', unite: n, fichier: u.fichier, section: 'Install' }, cst + ' Aucun lien de démarrage ne la tire.') };
      }
      return { ok: false, constat: cst, diagnostic: causeInactif(st, n, st.bootT) };
    },
    'directive-effective': function (ctx, o) {
      var st = sdCtx(ctx, o), n = nomComplet(o.unite), u = charger(st, n), k = o.directive;
      var v = u.eff[k], liste = Array.isArray(v);
      var vu = liste ? v.join(' ') : (v === undefined ? '' : String(v));
      if (k === 'Environment' && o.variable) { var env = environnement(u); vu = env[o.variable] === undefined ? '' : env[o.variable]; }
      var ok = true, cst = k + (o.variable ? ' (' + o.variable + ')' : '') + ' effective pour ' + n + ' : « ' + vu + ' »';
      if (o.nombre !== undefined) ok = ok && arr(v).length === +o.nombre;
      if (o.valeur !== undefined) ok = ok && trim(vu) === trim(o.valeur);
      if (o.contient !== undefined) ok = ok && vu.indexOf(String(o.contient)) >= 0;
      if (o.empreinte && ctx.core && ctx.ex && ctx.ex.empreintes) ok = ok && ctx.ex.empreintes['valeurs.' + (o.id || k)] === ctx.core.empreinte(ctx.moduleId, ctx.ex.id, 'valeurs.' + (o.id || k), vu);
      if (ok) return { ok: true, constat: cst + '.' };
      var d;
      if (modifieSurDisque(st, n)) d = diag('SD_DAEMON_RELOAD', { genre: 'unite', unite: n, fichier: u.fichier, directive: k }, cst + ', alors que les fichiers sur le disque ont changé depuis le dernier chargement.');
      else if (u.etatChargement === 'bad-setting' || (o.nombre !== undefined && liste && v.length > +o.nombre)) {
        var srcs = (u.src[k] || []).filter(function (x) { return !x.remise; });
        var s = srcs[srcs.length - 1] || {};
        d = diag('SD_LISTE_NON_VIDEE', { genre: 'unite', unite: n, directive: k, fichier: s.fichier, ligne: s.ligne }, cst + ' : ' + arr(v).length + ' valeur(s) une fois tous les fichiers lus.');
      } else {
        var src = (u.src[k] || []);
        var dern = src[src.length - 1] || {};
        if (k === 'Environment' && o.variable) { src.forEach(function (x) { if (new RegExp('(^|\\s)' + o.variable + '=').test(x.valeur)) dern = x; }); }
        d = diag('SD_DROPIN_PRIORITE', { genre: 'unite', unite: n, directive: k, fichier: dern.fichier || u.fichier, ligne: dern.ligne }, cst + ' (valeur venue de ' + (dern.fichier || u.fichier) + ').');
      }
      return { ok: false, constat: cst + '.', diagnostic: d };
    },
    'demarrage-atteint': function (ctx, o) { return objectifAtteint(ctx, o); },
    atteint: function (ctx, o) { return objectifAtteint(ctx, o); },
    'journal-persistant': function (ctx, o) {
      var st = ctx.sdReboot || sdBase(ctx);
      if (st.journalPersistant) return { ok: true, constat: 'journald écrit sur le disque : le journal survit au redémarrage.' };
      var c = configJournald(st);
      return { ok: false, constat: 'journald garde le journal en mémoire (Storage=' + c.storage + ').', diagnostic: diag('SD_JOURNAL_VOLATILE', { genre: 'unite', unite: 'systemd-journald.service', directive: 'Storage', fichier: c.source ? c.source.fichier : '/etc/systemd/journald.conf', ligne: c.source ? c.source.ligne : undefined }, 'Après redémarrage, le journal du démarrage précédent n\'existe plus : Storage=' + c.storage + (c.storage === 'auto' ? ' sans répertoire /var/log/journal.' : '.')) };
    },
    lint: function (ctx, o) {
      var st = sdBase(ctx), l = lintChargees(st).filter(function (d) { return !o.unite || d.ou.unite === nomComplet(o.unite); });
      if (!l.length) return { ok: true, constat: 'Aucun avertissement de systemd.' };
      return { ok: false, constat: l.length + ' avertissement(s) de systemd.', diagnostic: l[0] };
    },
    connexion: function (ctx, o) {
      var st = sdCtx(ctx, o), port = +o.port, att = o.attendu || 'servie';
      var cs = st.connexions.filter(function (c) { return c.port === port; });
      if (!cs.length) return { ok: false, constat: 'Aucune connexion sur le port ' + port + '.', diagnostic: diag('SD_CONNEXION', { genre: 'unite', port: port, unite: st.ecoutes[port] || undefined }, 'Aucune connexion n\'a été tentée sur le port ' + port + '.') };
      var c = cs[cs.length - 1], is = issueConnexion(st, c);
      if (is === att) return { ok: true, constat: 'Connexion sur le port ' + port + ' : ' + is + '.' };
      var cst = 'Connexion sur le port ' + port + ' : ' + is + '.';
      var d;
      var sks = Object.keys(st.charge).filter(function (s) { var u = st.charge[s]; return u.type === 'socket' && u.etatChargement === 'loaded' && arr(u.eff.ListenStream).some(function (l) { return portDe(l) === port; }); });
      if (sks.length) {
        var sk = sks[0], rsk = rt(st, sk);
        if (rsk.socketSansService) d = diag('SD_SOCKET', ouUnite(st, sk, charger(st, sk).eff.Service ? 'Service' : 'ListenStream'), cst + ' ' + sk + ' n\'a pas démarré : le service qu\'elle doit activer (' + rsk.socketSansService + ') n\'existe pas.');
        else if (c.unite && st.rt[c.unite] && st.rt[c.unite].proc && st.rt[c.unite].proc.probleme && st.rt[c.unite].proc.probleme.genre === 'port') d = diag('SD_SOCKET', ouUnite(st, c.unite, 'ExecStart', { socket: sk }), cst + ' Le programme de ' + c.unite + ' rouvre le port tenu par ' + sk + '.');
        else if (c.unite && st.rt[c.unite] && st.rt[c.unite].proc && !st.rt[c.unite].proc.prog.socket) d = diag('SD_SOCKET', ouUnite(st, sk, 'Accept'), cst + ' Le programme de ' + c.unite + ' ne sait pas utiliser le descripteur que la socket lui passe sous cette forme.');
        else if (rsk.actif !== 'active') d = causeInactif(st, sk, st.t0Exercice);
        else d = c.unite ? causeInactif(st, c.unite, st.t0Exercice) : diag('SD_CONNEXION', { genre: 'unite', port: port }, cst);
      } else d = diag('SD_CONNEXION', { genre: 'unite', port: port }, cst + ' Aucune socket ne déclare ce port.');
      return { ok: false, constat: cst, diagnostic: d };
    },
    monte: function (ctx, o) {
      var st = sdCtx(ctx, o), n = st.montes[normaliser(o.point)];
      if (n && rt(st, n).actif === 'active') return { ok: true, constat: o.point + ' est monté.' };
      var nom = echapperChemin(o.point) + '.mount';
      return { ok: false, constat: o.point + ' n\'est pas monté.', diagnostic: causeInactif(st, nom, st.t0Exercice) };
    },
    declenche: function (ctx, o) {
      var st = sdCtx(ctx, o), n = nomComplet(o.unite);
      var ds = st.declenchements.filter(function (d) { return d.unite === n && d.t >= (o.apres === 'reboot' ? st.bootT : st.t0Exercice); });
      var min = o.min !== undefined ? +o.min : 1;
      if (ds.length >= min) return { ok: true, constat: n + ' a été déclenché ' + ds.length + ' fois.' };
      var tm = Object.keys(st.charge).filter(function (x) { return st.charge[x].type === 'timer' && uniteDeTimer(st.charge[x]) === n; })[0];
      return { ok: false, constat: n + ' a été déclenché ' + ds.length + ' fois.', diagnostic: tm ? diag('SD_TIMER', ouUnite(st, tm, charger(st, tm).eff.Persistent !== undefined ? 'Persistent' : 'OnCalendar'), n + ' n\'a pas été déclenché par ' + tm + '.') : diag('SD_UNITE_ABSENTE', { genre: 'unite', unite: baseUnite(n) + '.timer' }, 'Aucun timer ne déclenche ' + n + '.') };
    },
    'cmdline-contient': function (ctx, o) {
      var st = ctx.sdReboot || sdBase(ctx), n = st.noyau;
      var ok = n && (' ' + n.cmdline + ' ').indexOf(' ' + o.parametre + ' ') >= 0;
      if (ok) return { ok: true, constat: 'La ligne de commande contient le paramètre.' };
      var dansGrub = (' ' + cmdlineDeGrub(st) + ' ').indexOf(' ' + o.parametre + ' ') >= 0;
      if (dansGrub) return { ok: false, constat: 'Le paramètre est dans /etc/default/grub mais pas dans la ligne de commande du démarrage.', diagnostic: diag('BOOT_UPDATE_GRUB', { genre: 'etape', processus: 'demarrage', etape: 'chargeur', fichier: '/etc/default/grub' }, 'grub.cfg n\'a pas été régénéré depuis la modification de /etc/default/grub.') };
      return { ok: false, constat: 'La ligne de commande du démarrage ne contient pas le paramètre.', diagnostic: diag('BOOT_CMDLINE', { genre: 'etape', processus: 'demarrage', etape: 'chargeur' }, 'Le paramètre n\'est pas dans la ligne de commande du noyau au démarrage.') };
    },
    sysctl: function (ctx, o) {
      var st = o.apres === 'maintenant' ? sdBase(ctx) : (ctx.sdReboot || sdBase(ctx)), n = st.noyau, k = normCle(o.cle);
      var vu = n && has(n.sysctl, k) ? String(n.sysctl[k]) : '';
      if (trim(vu) === trim(o.valeur)) return { ok: true, constat: k + ' = ' + vu + '.' };
      var src = n && n.sysctlSources[k];
      var cst = k + ' = ' + vu + (o.apres === 'maintenant' ? '.' : ' après le redémarrage.');
      var poseQuelquePart = null;
      fichiersConfD(st.sys, 'sysctl.d').forEach(function (f) { f.texte.split('\n').forEach(function (l, i) { var m = /^\s*-?([^=#;]+?)\s*=\s*(.*)$/.exec(l); if (m && normCle(m[1]) === k && trim(m[2]) === trim(o.valeur)) poseQuelquePart = { fichier: f.chemin, ligne: i + 1 }; }); });
      if (poseQuelquePart && src) return { ok: false, constat: cst, diagnostic: diag('BOOT_SYSCTL_PRIORITE', { genre: 'etape', processus: 'demarrage', etape: 'sysctl', cle: k, fichier: src.fichier, ligne: src.ligne }, cst + ' La dernière affectation lue vient de ' + src.fichier + '.') };
      return { ok: false, constat: cst, diagnostic: diag('BOOT_SYSCTL_NON_PERSISTANT', { genre: 'etape', processus: 'demarrage', etape: 'sysctl', cle: k }, cst + (src ? ' La valeur vient de ' + src.fichier + '.' : ' Aucun fichier de sysctl.d ne pose cette clé : seule la valeur par défaut du noyau s\'applique au démarrage.')) };
    },
    'module-charge': function (ctx, o) {
      var st = ctx.sdReboot || sdBase(ctx), n = st.noyau, m = String(o.module).replace(/-/g, '_');
      if (n && n.modules.indexOf(m) >= 0) return { ok: true, constat: m + ' est chargé.' };
      var cst = m + ' n\'est pas chargé après le redémarrage.';
      var ref = n && n.refuses[m];
      if (ref === 'kmod' || ref === 'install') { var ln = listeNoireKmod(st), s = ln.noir[m] || ln.bloque[m]; return { ok: false, constat: cst, diagnostic: diag('BOOT_MODULE_LISTE_NOIRE', { genre: 'etape', processus: 'demarrage', etape: 'modules', module: m, fichier: s.fichier, ligne: s.ligne }, cst + ' systemd-modules-load l\'a refusé (liste noire).') }; }
      if (ref === 'noyau') return { ok: false, constat: cst, diagnostic: diag('BOOT_MODULE_LISTE_NOIRE', { genre: 'etape', processus: 'demarrage', etape: 'modules', module: m, fichier: '/proc/cmdline' }, cst + ' La ligne de commande du noyau l\'interdit.') };
      return { ok: false, constat: cst, diagnostic: diag('BOOT_MODULE_ABSENT', { genre: 'etape', processus: 'demarrage', etape: 'modules', module: m }, cst + (ref === 'introuvable' ? ' Le module demandé n\'existe pas sous ce nom.' : ' Aucun fichier de modules-load.d ne le nomme.')) };
    },
    'mode-secours': function (ctx, o) {
      var st = sdBase(ctx);
      var ok = st.demarrages.some(function (d) { return d.secours === 'rescue.target' && d.boot > 1; });
      if (ok) return { ok: true, constat: 'Un démarrage a atteint rescue.target.' };
      return { ok: false, constat: 'Aucun démarrage n\'a atteint rescue.target.', diagnostic: diag('BOOT_SECOURS', { genre: 'etape', processus: 'demarrage', etape: 'chargeur' }, 'Aucun des démarrages n\'a visé la cible de secours.') };
    }
  };
  function objectifAtteint(ctx, o) {
    var st = o.apres === 'maintenant' ? sdBase(ctx) : (ctx.sdReboot || sdBase(ctx)), c = o.cible || 'multi-user.target';
    var d = st.demarrages[st.demarrages.length - 1];
    var r = st.rt[c];
    if (r && r.actif === 'active') return { ok: true, constat: c + ' est atteinte.' };
    var cst = c + ' n\'est pas atteinte' + (d && d.secours ? ' (la machine est en ' + d.secours + ')' : '') + '.';
    if (d && d.echec && d.echec.etape === 'initramfs') return { ok: false, constat: cst, diagnostic: diag('BOOT_INITRAMFS', { genre: 'etape', processus: 'demarrage', etape: 'initramfs' }, 'Le noyau n\'a pas trouvé le disque racine : le pilote ' + d.echec.pilote + ' n\'est pas dans l\'initramfs.') };
    if (d && d.secours === 'emergency.target') {
      var mts = Object.keys(st.fstabUnites).filter(function (m) { var j = dernierJob(st, m, st.bootT); return j && ['dependency', 'failed', 'timeout'].indexOf(j.resultat) >= 0 && !st.fstabUnites[m].nofail; });
      if (mts.length) { var f = st.fstabUnites[mts[0]]; return { ok: false, constat: cst, diagnostic: diag('SD_FSTAB', { genre: 'unite', unite: mts[0], fichier: '/etc/fstab', ligne: f.ligne }, 'Le montage de ' + f.ou + ' (ligne ' + f.ligne + ' de /etc/fstab) a échoué ; local-fs.target le requiert, la machine est passée en mode d\'urgence.') }; }
    }
    if (d && d.parCmdline && (d.cible === 'rescue.target' || d.cible === 'emergency.target')) return { ok: false, constat: cst, diagnostic: diag('BOOT_CMDLINE', { genre: 'etape', processus: 'demarrage', etape: 'chargeur' }, 'La ligne de commande du noyau demande la cible de secours.') };
    var enAttente = Object.keys(st.jobs);
    var bloquant = enAttente.filter(function (n) { var rr = st.rt[n]; return rr && rr.actif === 'activating'; })[0];
    if (bloquant) return { ok: false, constat: cst, diagnostic: diag('SD_DEMARRAGE_BLOQUE', { genre: 'unite', unite: bloquant, fichier: charger(st, bloquant).fichier }, cst + ' Le démarrage attend encore ' + bloquant + ', qui ne finit pas de démarrer.') };
    if (d && !d.echec && d.cible && d.cible !== c && d.atteintes.indexOf(c) < 0) return { ok: false, constat: cst, diagnostic: diag('BOOT_ETAPE', { genre: 'etape', processus: 'demarrage', etape: 'systemd', fichier: sdExiste(st.sys, '/etc/systemd/system/default.target') ? '/etc/systemd/system/default.target' : undefined }, cst + ' Le démarrage visait ' + d.cible + '.') };
    var etapeKo = d && d.etapes.filter(function (e) { return !e.ok; })[0];
    return { ok: false, constat: cst, diagnostic: diag('BOOT_ETAPE', { genre: 'etape', processus: 'demarrage', etape: etapeKo ? etapeKo.nom : c }, cst + (d && d.cible && d.cible !== c && !etapeKo ? ' Le démarrage visait ' + d.cible + '.' : '')) };
  }

  /* ---- H.17 Lint : ce que systemd-analyze verify dirait des unités chargées ---- */
  function lintChargees(st) {
    var out = [], vus = {};
    Object.keys(st.charge).sort().forEach(function (n) {
      var u = st.charge[n];
      if (u.integree) return;
      u.erreurs.forEach(function (e) {
        var cle = e.fichier + ':' + (e.inconnue && !SD_DIRECTIVES[e.section] ? 'section:' + e.section : e.ligne);
        if (vus[cle]) return; vus[cle] = true;
        var d = diag('SD_LINT', { genre: 'unite', unite: n, directive: e.directive, fichier: e.fichier, ligne: e.ligne }, e.fichier + ':' + e.ligne + ': ' + e.texte); d.gravite = 'avertissement'; out.push(d);
      });
      if (u.etatChargement === 'bad-setting') { var d2 = diagRefus(st, n, u); d2.gravite = 'avertissement'; out.push(d2); }
      if (u.etatChargement === 'loaded') {
        ['Requires', 'BindsTo', 'Requisite'].forEach(function (k) { arr(u.eff[k]).forEach(function (dn) { var v = charger(st, dn); if (v.etatChargement === 'not-found') { var d3 = diag('SD_UNITE_ABSENTE', ouUnite(st, n, k, { cible: dn }), n + ' : ' + k + '=' + dn + ', unité introuvable.'); d3.gravite = 'avertissement'; out.push(d3); } }); });
        var cyc = cycleDe(st, n);
        if (cyc && cyc[0] === n || (cyc && !vus['cycle:' + cyc.slice().sort().join(',')])) { if (cyc) { vus['cycle:' + cyc.slice().sort().join(',')] = true; var d4 = diag('SD_CYCLE_ORDRE', ouUnite(st, cyc[0], 'After', { cible: cyc[1] }), 'Cycle d\'ordre : ' + cyc.concat([cyc[0]]).join(' → ') + '.'); d4.gravite = 'avertissement'; out.push(d4); } }
      }
    });
    return out;
  }
  SDM.lint = lintChargees;
  function definitionMachine(ex) {
    var arbre = [];
    var fichiers = ex.fichiers || {};
    Object.keys(fichiers).forEach(function (c) {
      var v = fichiers[c];
      if (v && isObj(v) && v.lien !== undefined) arbre.push({ chemin: c, type: 'l', cible: v.lien });
      else if (v && isObj(v) && v.type === 'd') arbre.push({ chemin: c, type: 'd' });
      else arbre.push({ chemin: c, type: 'f', mode: '0644', contenu: String(v === null || v === undefined ? '' : v) });
    });
    var systeme = clone(ex.systeme || {});
    systeme.arbre = arr(systeme.arbre).concat(arbre);
    var sd = {};
    ['programmes', 'peripheriques', 'fstab', 'journald', 'horloge', 'etat', 'noyau', 'cible_defaut'].forEach(function (k) { if (ex[k] !== undefined) sd[k] = clone(ex[k]); });
    return { systeme: systeme, systemd: sd, acteur: { utilisateur: 'root' } };
  }
  SDM.definitionMachine = definitionMachine;
  function lintEtat(etat) {
    var out = [];
    function pousser(code, ou, cst, g) { var d = diag(code, ou, cst); d.gravite = g; out.push(d); }
    var def = null;
    if (etat && isObj(etat.fichiers) && (etat.programmes || etat.type === 'unites-systemd' || etat.type === 'demarrage' || Object.keys(etat.fichiers).some(function (c) { return /systemd|fstab|sysctl|modules|grub/.test(c); }))) def = definitionMachine(etat);
    else if (etat && etat.machine && etat.machine.systemd) def = { systeme: etat.machine.systeme || {}, systemd: etat.machine.systemd };
    if (!def) return out;
    Object.keys((def.systemd && def.systemd.programmes) || {}).forEach(function (c) { if (c.charAt(0) !== '/') pousser('EX_FORME', { genre: 'champ', id: 'programmes.' + c }, 'Chemin de programme non absolu : ' + c, 'erreur'); });
    if (def.systemd.horloge !== undefined && !/^(\d{4}-\d{2}-\d{2}[ T])?\d{1,2}:\d{2}(:\d{2})?$/.test(String(def.systemd.horloge).trim())) pousser('EX_FORME', { genre: 'champ', id: 'horloge' }, 'Horloge illisible : ' + def.systemd.horloge, 'erreur');
    var m;
    try { m = LS.machine.construire(def); } catch (e) { pousser('EX_FORME', { genre: 'champ', id: 'systemd' }, 'Machine systemd impossible à construire : ' + e.message, 'erreur'); return out; }
    lireFstab(sdContenu(m.sys, '/etc/fstab')).forEach(function (e) { if (e.colonnes < 3) pousser('SD_FSTAB', { genre: 'unite', unite: echapperChemin(e.ou || '/') + '.mount', fichier: '/etc/fstab', ligne: e.ligne }, 'Ligne ' + e.ligne + ' de /etc/fstab incomplète.', 'avertissement'); });
    var st = m.systemd;
    SD_REPERTOIRES.forEach(function (rep) { sdLister(m.sys, rep).forEach(function (f) { if (nomUniteValide(f)) charger(st, f); }); });
    return out.concat(lintChargees(st));
  }

  /* ---- H.18 Questions des champs de prédiction ---- */
  function etatPrediction(ex, entree, opts) {
    var r = evaluerScenario(ex, { modifications: {} , commandes: arr(entree.commandes !== undefined ? entree.commandes : ex.scenario) }, opts || {}, { sansScenarioExercice: true, reboot: !!entree.apres_reboot });
    return entree.apres_reboot ? r.sdReboot : r.sd;
  }
  var QUESTIONS_SD = {
    'unite-etat': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, e, ctx); return { valeur: rt(st, nomComplet(e.unite)).actif, saisie: 'choix' }; },
    'unite-resultat': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, e, ctx); return { valeur: rt(st, nomComplet(e.unite)).resultat, saisie: 'choix' }; },
    'unite-job': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, e, ctx); var j = dernierJob(st, nomComplet(e.unite), st.t0Exercice); return { valeur: j ? j.resultat : 'aucun', saisie: 'choix' }; },
    'unite-redemarrages': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, e, ctx); return { valeur: String(rt(st, nomComplet(e.unite)).nRestarts), saisie: 'nombre' }; },
    'directive-effective': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, e, ctx); var u = charger(st, nomComplet(e.unite)); if (e.variable) return { valeur: environnement(u)[e.variable] || '', saisie: 'texte' }; var v = u.eff[e.directive]; return { valeur: Array.isArray(v) ? v.join(' ') : (v || ''), saisie: 'texte' }; },
    'sysctl-valeur': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, e, ctx); return { valeur: st.noyau ? String(st.noyau.sysctl[normCle(e.cle)]) : '', saisie: 'texte' }; },
    'cible-atteinte': function (e, ctx) { var st = etatPrediction(ctx.ex || {}, Object.assign({ apres_reboot: true }, e), ctx); var d = st.demarrages[st.demarrages.length - 1]; return { valeur: d ? (d.secours || (d.atteintes.indexOf('graphical.target') >= 0 ? 'graphical.target' : d.atteintes.indexOf('multi-user.target') >= 0 ? 'multi-user.target' : d.echec ? 'aucune' : d.cible)) : '', saisie: 'choix' }; }
  };

  /* ---- H.19 Exercices unites-systemd et demarrage ----
   * Réponse : { modifications: { "<chemin>": { contenu } | { supprime: true } }, commandes:
   * [lignes], <champ>: valeur }. modifiable : [{ cible: chemin (ou répertoire terminé par
   * « / »), champs: [contenu] }, { commandes: [noms, ou « systemctl <verbe> »] }]. Après les
   * modifications (écrites sur le disque, sans rechargement sauf daemon_reload: auto), les
   * commandes de l'apprenant puis celles de ex.scenario sont jouées ; puis ex.duree s'écoule.
   * Les objectifs « après redémarrage » sont évalués sur le même scénario suivi d'un reboot. */
  function permisFichier(ex, chemin, champ) {
    return arr(ex.modifiable).some(function (r) {
      if (!isObj(r) || r.cible === undefined) return false;
      var c = String(r.cible);
      var vise = c === chemin || (/\/$/.test(c) && chemin.indexOf(c) === 0 && chemin.slice(c.length).indexOf('/') < 0);
      return vise && (r.champs === undefined || arr(r.champs).indexOf(champ) >= 0);
    });
  }
  function commandePermise(permises, ligne) {
    if (!permises) return true;
    var m = LS.motsShell(trim(ligne)); if (m[0] === 'sudo') m.shift();
    var verbe = m[0] === 'systemctl' ? 'systemctl ' + (m.slice(1).filter(function (a) { return !/^-/.test(a); })[0] || '') : null;
    return permises.indexOf(m[0]) >= 0 || (verbe && permises.indexOf(verbe) >= 0) || (m[0] === 'update-initramfs' && permises.indexOf('update-initramfs') >= 0);
  }
  function evaluerScenario(ex, rep, opts, cfg) {
    cfg = cfg || {};
    var def = definitionMachine(ex);
    var m = LS.machine.construire(def);
    var st = m.systemd;
    var sys0 = FS.copier(m.sys);
    var mods = estModif(rep);
    var sorties = [], erreur = null;
    Object.keys(mods).forEach(function (c) {
      if (erreur || c === 'commandes') return;
      var v = mods[c], ch = normaliser(c);
      if (!isObj(v)) { erreur = diag('EX_FORME', { genre: 'champ', id: c }, 'Modification mal formée pour ' + c + '.'); return; }
      var champ = v.supprime ? 'supprime' : 'contenu';
      if (!cfg.sansControle && !permisFichier(ex, ch, champ) && !(champ === 'supprime' && permisFichier(ex, ch, 'contenu'))) { erreur = interdit(ch + '.' + champ, 'Dans cet exercice, ' + ch + ' ne se modifie pas.'); return; }
      if (v.supprime) sdSupprimer(m.sys, ch); else sdEcrire(m.sys, ch, String(v.contenu === undefined ? '' : v.contenu));
    });
    if (erreur) return { erreur: erreur };
    if (ex.daemon_reload === 'auto' && Object.keys(mods).length) rechargerGestionnaire(st);
    var permises = commandesPermises(ex);
    var cmds = arr(rep && rep.commandes).concat(arr(mods.commandes));
    for (var i = 0; i < cmds.length; i++) {
      var l = trim(cmds[i]);
      if (!l) continue;
      if (!cfg.sansControle && !commandePermise(permises, l)) return { erreur: interdit('commande:' + LS.motsShell(l)[0], 'La commande « ' + l + ' » n\'est pas disponible dans cet exercice.') };
      var r = commandeSd(st, l);
      if (r.inconnue) return { erreur: diag('FS_OPERATION_INCONNUE', { genre: 'champ', id: 'commande:' + LS.motsShell(l)[0] }, 'Commande inconnue du simulateur : ' + l) };
      sorties.push({ ligne: l, lignes: r.lignes, statut: r.statut });
    }
    if (!cfg.sansScenarioExercice) arr(ex.scenario).forEach(function (l) { var r = commandeSd(st, l); sorties.push({ ligne: l, lignes: r.lignes, statut: r.statut, scenario: true }); });
    avancer(st, ex.duree !== undefined ? lireDuree(ex.duree, 0) : 0);
    var res = { machine: m, sd: st, sys0: sys0, sorties: sorties };
    if (cfg.reboot) {
      var m2 = cfg.reboot === true ? evaluerScenario(ex, rep, opts, Object.assign({}, cfg, { reboot: false })) : null;
      if (m2 && !m2.erreur) {
        var st2 = m2.sd;
        var der = st2.historiqueCommandes.length ? st2.historiqueCommandes[st2.historiqueCommandes.length - 1].ligne : '';
        if (!/^(sudo\s+)?(reboot|systemctl\s+reboot|eteindre)\b/.test(der) || ex.type === 'demarrage') {
          redemarrer(st2);
          st2.t0Exercice = st2.bootT;
        }
        res.sdReboot = st2;
        res.machineReboot = m2.machine;
      }
    }
    return res;
  }
  SDM.evaluerScenario = evaluerScenario;
  function besoinReboot(ex) {
    if (ex.type === 'demarrage') return arr(ex.objectifs).some(function (o) { return o.apres !== 'maintenant' && ['atteint', 'demarrage-atteint', 'cmdline-contient', 'sysctl', 'module-charge', 'active-au-demarrage', 'journal-persistant', 'etat-unite', 'monte'].indexOf(o.type) >= 0; }) || arr(ex.champs).some(function (c) { return c.entree && c.entree.apres_reboot; });
    return arr(ex.objectifs).some(function (o) { return REBOOT_IMPLICITE[o.type] || o.apres === 'reboot' || o.apres === 'boot'; });
  }
  function resume(st) {
    if (!st) return null;
    var unites = Object.keys(st.charge).filter(function (n) { return !st.charge[n].integree || (st.rt[n] && st.rt[n].historique.length); }).sort();
    var aretes = [];
    unites.forEach(function (n) {
      var u = st.charge[n];
      ['Wants', 'Requires', 'Requisite', 'BindsTo', 'PartOf', 'Conflicts'].forEach(function (k) { arr(u.eff[k]).concat(k === 'Wants' ? u.liens.Wants : k === 'Requires' ? u.liens.Requires : []).forEach(function (d) { aretes.push({ de: n, vers: d, type: k, trait: k === 'Conflicts' ? 'conflit' : 'plein' }); }); });
      arr(u.eff.After).forEach(function (d) { aretes.push({ de: n, vers: d, type: 'After', trait: 'pointille' }); });
      arr(u.eff.Before).forEach(function (d) { aretes.push({ de: d, vers: n, type: 'After', trait: 'pointille', depuis: 'Before' }); });
    });
    return {
      t: st.t, boot: st.boot, unites: unites.map(function (n) { var r = st.rt[n] || {}; var u = st.charge[n]; return { nom: n, type: u.type, chargement: u.etatChargement, actif: r.actif || 'inactive', sous: r.sous || 'dead', resultat: r.resultat || 'success', nRestarts: r.nRestarts || 0, fichier: u.fichier, dropins: u.dropins, recharger: modifieSurDisque(st, n) }; }),
      aretes: aretes, evenements: st.evenements.slice(), jobs: st.jobsFinis.slice(), journal: st.journal.map(function (e) { return ligneJournal(st, e); }),
      demarrages: st.demarrages.slice(), console: st.console.slice(), connexions: st.connexions.map(function (c) { return { port: c.port, unite: c.unite, issue: issueConnexion(st, c) }; }),
      noyau: st.noyau ? { cmdline: st.noyau.cmdline, sysctl: clone(st.noyau.sysctl), modules: st.noyau.modules.slice() } : null
    };
  }
  SDM.resume = resume;
  /* Pile des fichiers d'une unité : pour chaque directive, le fichier qui l'emporte. */
  SDM.pile = function (st, n) {
    var u = charger(st, n), out = [];
    Object.keys(u.src).forEach(function (k) { var s = u.src[k]; out.push({ directive: k, valeur: Array.isArray(u.eff[k]) ? u.eff[k].slice() : u.eff[k], affectations: s.slice(), gagnant: s[s.length - 1] }); });
    return { fichiers: [u.fichier].concat(u.dropins), directives: out };
  };
  function evaluerExercice(ex, rep, opts) {
    var reboot = besoinReboot(ex);
    var r = evaluerScenario(ex, rep, opts, { reboot: reboot });
    if (r.erreur) return verdict([], [], [], { ok: false, diagnostic: r.erreur });
    var ctx = { machine: r.machine, sys: r.machine.sys, sys0: r.sys0, sd: r.sd, sdReboot: r.sdReboot, ex: ex, core: opts.core, moduleId: opts.moduleId, credDe: function (id) { return FS.cred(r.machine.sys, { id: id, utilisateur: id }); } };
    var objs = arr(ex.objectifs).map(function (o) { var x = LS.goals.check(ctx, o); x.id = o.id || o.type; return x; });
    var champs = verifierChamps(ex, rep, ctxCalc(ex, opts));
    var lint = lintChargees(r.sd);
    return verdict(objs, champs, lint, { sorties: r.sorties, systemd: resume(r.sd), systemdApresReboot: r.sdReboot ? resume(r.sdReboot) : undefined });
  }
  /* Preuves pour les exercices « ordre » : unites (ordre d'activation d'une transaction) et
   * demarrage (ordre des étapes et des unités d'un démarrage). preuve_moteur: { unites | demarrage:
   * { <définition comme un exercice unites-systemd/demarrage>, commande?, elements: { id:
   * « unité » ou « étape » } } }. */
  function ordreActivation(st, depuisT, elements) {
    var pos = {};
    Object.keys(elements).forEach(function (id) {
      var cible = elements[id];
      var ev = st.evenements.filter(function (e) { return e.t >= depuisT && ((e.type === 'etat' && e.unite === cible && e.actif === 'active') || (e.type === 'etape' && e.etape === cible && e.ok) || (e.type === 'lancement' && e.unite === cible && false)); })[0];
      pos[id] = ev ? ev.seq : null;
    });
    return Object.keys(pos).filter(function (id) { return pos[id] !== null; }).sort(function (a, b) { return pos[a] - pos[b]; }).concat(Object.keys(pos).filter(function (id) { return pos[id] === null; }).map(function (id) { return '?' + id; }));
  }
  var PREUVES_SD = {
    unites: function (ex) {
      var p = ex.preuve_moteur.unites;
      var r = evaluerScenario(Object.assign({ type: 'unites-systemd' }, p), { commandes: arr(p.commande || p.commandes) }, {}, { sansControle: true });
      return ordreActivation(r.sd, r.sd.t0Exercice, p.elements || {});
    },
    demarrage: function (ex) {
      var p = ex.preuve_moteur.demarrage;
      var def = definitionMachine(Object.assign({ noyau: {} }, p));
      var m = LS.machine.construire(def), st = m.systemd;
      var t0 = st.t;
      redemarrer(st);
      return ordreActivation(st, t0, p.elements || {});
    }
  };

  /* ---- H.20 Terminal ---- */
  function sdDe(m) { if (!m.systemd) m.systemd = construireSd(m.sys, {}); return m.systemd; }
  function cmdTerm(nom, outil, outils) {
    return { outil: outil || function () { return nom; }, outils: outils || [nom], executer: function (m, argv, ligne) { var r = commandeSd(sdDe(m), ligne); return { lignes: r.lignes, statut: r.statut }; } };
  }
  var SD_VERBES = ['status', 'cat', 'show', 'list-dependencies', 'list-units', 'is-active', 'is-enabled', 'is-failed', 'start', 'stop', 'restart', 'try-restart', 'reload', 'reload-or-restart', 'kill', 'enable', 'disable', 'mask', 'unmask', 'daemon-reload', 'reset-failed', 'get-default', 'set-default', 'isolate', 'is-system-running', 'list-jobs', 'reboot', 'edit'];
  var COMMANDES_SD = {
    systemctl: cmdTerm('systemctl', function (argv) { if (argv.indexOf('--failed') >= 0) return 'systemctl-failed'; var v = argv.slice(1).filter(function (a) { return !/^-/.test(a); })[0]; return 'systemctl-' + (v || 'list-units'); }, SD_VERBES.map(function (v) { return 'systemctl-' + v; }).concat(['systemctl-failed'])),
    journalctl: cmdTerm('journalctl'),
    'systemd-analyze': cmdTerm('systemd-analyze', function (argv) { return 'systemd-analyze-' + (argv[1] || 'time'); }, ['systemd-analyze-critical-chain', 'systemd-analyze-verify', 'systemd-analyze-cat-config']),
    lsmod: cmdTerm('lsmod'), sysctl: cmdTerm('sysctl'), dmesg: cmdTerm('dmesg'), modprobe: cmdTerm('modprobe'),
    'update-grub': cmdTerm('update-grub'), 'update-initramfs': cmdTerm('update-initramfs'), reboot: cmdTerm('reboot'), 'menu-grub': cmdTerm('menu-grub'),
    avancer: cmdTerm('avancer'), connexion: cmdTerm('connexion'), brancher: cmdTerm('brancher'), debrancher: cmdTerm('debrancher'), eteindre: cmdTerm('eteindre')
  };
  /* verifierModule du cœur reconnaît un outil par outil([nom]) ; les sous-commandes de
   * systemctl et systemd-analyze sont déclarées dans « outils » de chaque commande. */
  var verifierModuleCoeur = LS.exercise.verifierModule;
  LS.exercise.verifierModule = function (mod) {
    var connus = {};
    Object.keys(COMMANDES_SD).forEach(function (k) { arr(COMMANDES_SD[k].outils).forEach(function (o) { connus[o] = true; }); });
    var err = verifierModuleCoeur(mod).filter(function (e) { var mm = / : outil inconnu du terminal : (\S+)$/.exec(e); return !(mm && connus[mm[1]]); });
    arr(mod && mod.exercices).forEach(function (ex, i) {
      if (!ex || ['unites-systemd', 'demarrage'].indexOf(ex.type) < 0) return;
      var w = 'exercice ' + (i + 1) + ' (' + ex.id + ')';
      if (!arr(ex.objectifs).length && !arr(ex.champs).length) err.push(w + ' : ni objectif ni champ à remplir');
      arr(ex.objectifs).forEach(function (o, k) {
        var oblig = { 'etat-unite': ['unite'], resultat: ['unite'], job: ['unite'], avant: ['a', 'b'], redemarrages: ['unite'], 'active-au-demarrage': ['unite'], 'directive-effective': ['unite', 'directive'], connexion: ['port'], monte: ['point'], declenche: ['unite'], 'cmdline-contient': ['parametre'], sysctl: ['cle', 'valeur'], 'module-charge': ['module'] }[o.type] || [];
        oblig.forEach(function (c) { if (o[c] === undefined) err.push(w + ' : objectif ' + (o.id || k + 1) + ' (' + o.type + ') : champ « ' + c + ' » manquant'); });
      });
      if (ex.fichiers !== undefined && !isObj(ex.fichiers)) err.push(w + ' : « fichiers » doit être un dictionnaire chemin → contenu');
      lintEtat(Object.assign({ type: ex.type }, ex)).filter(function (d) { return d.gravite === 'erreur'; }).forEach(function (d) { err.push(w + ' : état de départ incohérent : ' + d.code + ' ' + d.constat); });
    });
    return err;
  };

  /* ---- Enregistrement ---- */
  LS.register({
    nom: 'systemd',
    description: 'Unités, dépendances, services, sockets, timers, journald, démarrage et noyau (M10 à M12)',
    diagnostics: DIAG_SD,
    objectifs: GOALS_SD,
    questions: QUESTIONS_SD,
    commandes: COMMANDES_SD,
    exercices: { 'unites-systemd': evaluerExercice, demarrage: evaluerExercice },
    preuves: PREUVES_SD,
    machine: function (m, def) { if (def && (def.systemd || def.noyau)) m.systemd = construireSd(m.sys, def.systemd || { noyau: def.noyau }); },
    lint: lintEtat
  });
  /* Remplissage des gabarits propres à ce sous-système ({unite}, {directive}, {fichier},
   * {ligne}, {etape}, {cle}, {module}, {port}, {cible}) : LinuxSim.diag.hints est complété
   * sans changer les champs du cœur. */
  var NOMS_ETAPES = { firmware: 'le firmware', chargeur: 'le chargeur (GRUB)', noyau: 'le noyau', initramfs: 'l\'initramfs', racine: 'le montage de la racine', systemd: 'le lancement de systemd', modules: 'le chargement des modules', sysctl: 'l\'application des sysctl', cmdline: 'la ligne de commande du noyau', redemarrage: 'les redémarrages' };
  var hintsCoeur = LS.diag.hints;
  LS.diag.hints = function (code, ou) {
    var e = REG.diagnostics[code];
    if (!e || e.sousSysteme !== 'systemd') return hintsCoeur(code, ou);
    ou = ou || {};
    var v = {
      unite: ou.unite ? '« ' + ou.unite + ' »' : 'cette unité',
      directive: ou.directive ? ou.directive + '=' : (ou.section ? 'la section [' + ou.section + ']' : 'la section [Unit]'),
      fichier: ou.fichier ? '« ' + ou.fichier + ' »' : 'son fichier',
      ligne: ou.ligne !== undefined ? String(ou.ligne) : '?',
      etape: ou.etape ? (NOMS_ETAPES[ou.etape] || '« ' + ou.etape + ' »') : 'cette étape',
      cle: ou.cle ? '« ' + ou.cle + ' »' : 'cette clé',
      module: ou.module ? '« ' + ou.module + ' »' : 'ce module',
      port: ou.port !== undefined ? String(ou.port) : 'ce port',
      cible: ou.cible ? '« ' + ou.cible + ' »' : 'cette cible'
    };
    return e.indices.map(function (g) {
      var t = remplir(g.replace(/\{(unite|directive|fichier|ligne|etape|cle|module|port|cible)\}/g, function (mm, k) { return v[k]; }), ou);
      return t.charAt(0).toUpperCase() + t.slice(1);
    });
  };
  })();
  /* ==== FIN PARTIE H ==== */

  /* ==== DEBUT PARTIE I (lsim3 : mémoire, cgroups, namespaces, performance) ==== */
  (function () {
  /* =======================================================================
   * I. RESSOURCES : MÉMOIRE, CGROUPS V2, NAMESPACES, PERFORMANCE (M08, M09, M13, M14, M15)
   * =======================================================================
   * Sous-système « ressources », ajouté par LinuxSim.register (ENGINE.md, section 15) sans
   * toucher au cœur. Il modélise, à temps discret (pas d'une seconde) :
   *  - la mémoire d'une machine : anonyme, cache de pages récupérable, shmem et tmpfs, swap,
   *    MemAvailable, surengagement (vm.overcommit_memory / overcommit_ratio) ;
   *  - l'OOM killer : oom_badness() de mm/oom_kill.c (branche linux-6.12.y), oom_score_adj,
   *    portée (cgroup ou système), compteurs de memory.events, réaction de systemd (OOMPolicy=) ;
   *  - les cgroups v2 : hiérarchie, contrôleurs actifs (cgroup.subtree_control), memory.max,
   *    memory.high, memory.swap.max, cpu.max (bridage, cpu.stat), cpu.weight (partage sous
   *    contention), pids.max (fork refusé, pids.events), io.max (débit plafonné) ;
   *  - les namespaces : options d'unshare(1), correspondance d'UID d'un user namespace,
   *    propagation des montages ; le namespace PID est simulé par le cœur (unshare-pid) ;
   *  - la performance : load average (R + D, formule de kernel/sched/loadavg.c), PSI
   *    (approximation), sorties de free, top, vmstat, uptime, pidstat, iostat, strace -c.
   * Sources : docs.kernel.org (admin-guide/cgroup-v2, admin-guide/sysctl/vm,
   * mm/overcommit-accounting, accounting/psi, scheduler/sched-bwc), code du noyau 6.12
   * (mm/oom_kill.c, mm/util.c __vm_enough_memory, mm/memcontrol.c mem_cgroup_get_max,
   * fs/proc/base.c proc_oom_score, kernel/sched/loadavg.c, include/linux/sched/loadavg.h,
   * fs/proc/loadavg.c, kernel/sched/psi.c), man7.org (proc_meminfo(5), proc_loadavg(5),
   * user_namespaces(7), mount_namespaces(7), unshare(1), free(1), vmstat(8), top(1),
   * pidstat(1), iostat(1), strace(1)), freedesktop.org (systemd.resource-control(5),
   * systemd.service(5) OOMPolicy=, systemd 257) et relevés faits le 2026-12-04 dans la VM de
   * labo (Debian 13, noyau 6.12.118, systemd 257.13, procps-ng 4.0.4, sysstat 12.7.5), dans la
   * référence sous le préfixe lsim3 (scopes systemd-run bornés) ou dans le clone sb-linux-lsim3
   * (OOM du système, surengagement, tâches en D), marqués « VM ». */
  var RES = LS.ressources = {};
  var PAGE = 4096, MIO = 1048576;
  var FIXED_1 = 2048, EXP_1 = 1884, EXP_5 = 2014, EXP_15 = 2037;   /* include/linux/sched/loadavg.h */
  var EXP_10s = 1677, EXP_60s = 1981, EXP_300s = 2034;             /* kernel/sched/psi.c (période de 2 s) */
  var OOM_ADJ_MIN = -1000, OOM_ADJ_MAX = 1000;                     /* include/uapi/linux/oom.h */
  /* Contrôleurs activés pour les enfants de la racine dans la VM :
   * /sys/fs/cgroup/cgroup.subtree_control = « cpu memory hugetlb pids rdma misc » (pas io, pas
   * cpuset : systemd n'active io que si une unité utilise une directive IO*=). */
  var CTRL_RACINE = ['cpu', 'memory', 'hugetlb', 'pids', 'rdma', 'misc'];
  var CONTROLEURS = ['cpuset', 'cpu', 'io', 'memory', 'hugetlb', 'pids', 'rdma', 'misc'];
  var FICHIERS_CTRL = { 'memory.max': 'memory', 'memory.high': 'memory', 'memory.swap.max': 'memory', 'memory.min': 'memory', 'memory.low': 'memory', 'memory.oom.group': 'memory', 'memory.current': 'memory', 'memory.events': 'memory', 'memory.events.local': 'memory', 'memory.stat': 'memory', 'memory.peak': 'memory', 'memory.swap.current': 'memory', 'memory.pressure': null,
    'cpu.max': 'cpu', 'cpu.weight': 'cpu', 'cpu.stat': null, 'cpu.pressure': null, 'pids.max': 'pids', 'pids.current': 'pids', 'pids.events': 'pids', 'io.max': 'io', 'io.stat': 'io', 'io.pressure': null,
    'cgroup.procs': null, 'cgroup.controllers': null, 'cgroup.subtree_control': null, 'cgroup.events': null };
  /* Équivalents systemd (systemd.resource-control(5), systemd 257). */
  var EQUIV_SD = { MemoryMax: 'memory.max', MemoryHigh: 'memory.high', MemorySwapMax: 'memory.swap.max', MemoryMin: 'memory.min', MemoryLow: 'memory.low', CPUQuota: 'cpu.max', CPUWeight: 'cpu.weight', TasksMax: 'pids.max', OOMPolicy: 'oom_policy' };
  var LIMITES_MODIFIABLES = ['memory.max', 'memory.high', 'memory.swap.max', 'memory.min', 'memory.low', 'memory.oom.group', 'cpu.max', 'cpu.weight', 'pids.max', 'io.max', 'subtree_control', 'oom_policy'];

  /* ---- I.1 Lecture des valeurs ---- */
  function estMax(v) { return v === undefined || v === null || v === '' || /^(max|infinity)$/i.test(String(v).trim()); }
  /* Taille : « 300M », « 2G », un nombre d'octets, « max » (Infinity) ; « 50% » relatif à la RAM
   * (MemoryMax=50%, systemd.resource-control(5)). */
  function taille(v, ram) {
    if (estMax(v)) return Infinity;
    var s = String(v).trim();
    var pc = /^(\d+(?:[.,]\d+)?)%$/.exec(s);
    if (pc) return Math.floor((ram || 0) * parseFloat(pc[1].replace(',', '.')) / 100);
    var n = octets(s);
    return isNaN(n) ? NaN : n;
  }
  /* Débit ou croissance : « +10M/s », « 10M/s », « 2/s » (tâches), nombre par seconde. */
  function parSeconde(v, sansUnite) {
    if (v === undefined || v === null || v === '') return 0;
    if (typeof v === 'number') return v;
    var m = /^\s*\+?\s*([^/]+?)\s*(?:\/\s*(s|min|h))?\s*$/.exec(String(v));
    if (!m) return NaN;
    var q = sansUnite ? parseFloat(m[1]) : octets(m[1]);
    var d = { s: 1, min: 60, h: 3600 }[m[2] || 's'];
    return q / d;
  }
  function secondes(v, defaut) {
    if (v === undefined || v === null || v === '') return defaut;
    if (typeof v === 'number') return v;
    var tot = 0, ok = false;
    String(v).replace(/(\d+(?:\.\d+)?)\s*(ms|s|min|m|h|d)?/g, function (x, n, u) { ok = true; tot += parseFloat(n) * ({ ms: 0.001, s: 1, min: 60, m: 60, h: 3600, d: 86400 }[u || 's']); return ''; });
    return ok ? tot : defaut;
  }
  /* cpu.max : « max 100000 », « 50000 100000 », « 50000 » (période par défaut 100000 µs,
   * admin-guide/cgroup-v2, « cpu.max »). CPUQuota=50% → « 50000 100000 » (systemd 257 : période
   * de 100 ms ; VM : CPUQuota=50% donne « 50000 100000 », CPUQuota=150% « 150000 100000 »). */
  function lireCpuMax(v) {
    if (v === undefined || v === null || v === '') return { quota: Infinity, periode: 100000 };
    var s = String(v).trim();
    var pc = /^(\d+(?:[.,]\d+)?)\s*%$/.exec(s);
    if (pc) return { quota: Math.round(parseFloat(pc[1].replace(',', '.')) * 1000), periode: 100000 };
    var m = /^(max|\d+)(?:\s+(\d+))?$/.exec(s);
    if (!m) return null;
    return { quota: m[1] === 'max' ? Infinity : +m[1], periode: m[2] ? +m[2] : 100000 };
  }
  function texteCpuMax(c) { return (c.quota === Infinity ? 'max' : String(c.quota)) + ' ' + c.periode; }
  function texteLimite(b) { return b === Infinity ? 'max' : String(Math.floor(b / PAGE) * PAGE); }
  /* Valeur acceptée par l'écriture d'un fichier d'interface (admin-guide/cgroup-v2 : memparse
   * pour les tailles, « max » ; cpu.weight dans [1, 10000] ; VM : « echo foo > memory.max » →
   * « write error: Invalid argument »). */
  function valeurInterfaceValide(f, v) {
    var s = trim(String(v === undefined || v === null ? '' : v));
    if (/^memory\.(max|high|swap\.max|min|low)$/.test(f)) return /^(max|\d+[kmgtpe]?)$/i.test(s);
    if (f === 'memory.oom.group') return /^[01]$/.test(s);
    if (f === 'cpu.weight') return /^\d+$/.test(s) && +s >= 1 && +s <= 10000;
    if (f === 'pids.max') return /^(max|\d+)$/.test(s);
    if (f === 'cpu.max') return /^(max|\d+)(\s+\d+)?$/.test(s) && !/^0(\s|$)/.test(s);
    if (f === 'io.max') return /^\S+(\s+(rbps|wbps|riops|wiops)=(max|\d+))+$/.test(s);
    return false;
  }
  /* io.max : « 254:0 rbps=10485760 wbps=max riops=max wiops=max » ; un nom de périphérique
   * (vda) vaut 254:0 dans la VM (lsblk : « vda 254:0 »). */
  var PERIPHS = { vda: '254:0', vdb: '254:16', sda: '8:0', sdb: '8:16', nvme0n1: '259:0' };
  function majMin(p) { p = String(p || 'vda').replace(/^\/dev\//, ''); return PERIPHS[p] || p; }
  function lireIoMax(v) {
    var out = {};
    arr(v).forEach(function (ligne) {
      String(ligne).split(/\n/).forEach(function (l) {
        var mots = trim(l).split(/\s+/); if (!mots[0]) return;
        var d = majMin(mots[0]); out[d] = out[d] || { rbps: Infinity, wbps: Infinity, riops: Infinity, wiops: Infinity };
        mots.slice(1).forEach(function (kv) { var m = /^(rbps|wbps|riops|wiops)=(\S+)$/.exec(kv); if (m) out[d][m[1]] = estMax(m[2]) ? Infinity : (/^(r|w)bps$/.test(m[1]) ? octets(m[2]) : +m[2]); });
      });
    });
    return out;
  }
  function normCg(c) { return String(c === undefined || c === null ? '' : c).replace(/^\/sys\/fs\/cgroup\/?/, '').replace(/^\/+|\/+$/g, ''); }
  function estUnite(c) { return /\.(service|scope)$/.test(c); }
  function nomUnite(c) { var p = c.split('/'); return p[p.length - 1]; }
  /* Une charge [initial, « +10M/s »] ou un scalaire. */
  function lireCharge(v, sansUnite) {
    if (Array.isArray(v)) return { v0: sansUnite ? +v[0] : octets(v[0]), pente: parSeconde(v[1], sansUnite), max: v[2] !== undefined ? (sansUnite ? +v[2] : octets(v[2])) : Infinity };
    if (v === undefined || v === null) return { v0: 0, pente: 0, max: Infinity };
    return { v0: sansUnite ? +v : octets(v), pente: 0, max: Infinity };
  }

  /* ---- I.2 Normalisation d'une définition « ressources » ----
   * Définition (linux-labo-programme.md §3.7) :
   *   machine: { ram, swap, cpus, noyau, cache, uptime }   sysctl: { vm.overcommit_memory, … }
   *   tmpfs: [{ point, taille, utilise, cgroup? }]          duree: 60   load_initial: [l1, l5, l15]
   *   cgroups: [{ chemin, memory.max, memory.high, memory.swap.max, cpu.max, cpu.weight, pids.max,
   *               io.max, subtree_control, oom_policy, memory.oom.group }]
   *   processus: [{ pid, comm, cgroup, utilisateur, oom_score_adj, depart, charge: { anon, fichiers_lus,
   *               shmem, mappe, tables, cpu, threads, rafales: { cpu_ms, toutes_les }, taches,
   *               bloques, io: { lecture, ecriture, periph }, reserve }, appels, trace }] */
  function norm(def) {
    def = def || {};
    var mach = def.machine || {};
    var ram = octets(mach.ram || '2G'), swap = octets(mach.swap || 0);
    var sc = def.sysctl || {};
    function sv(k, d) { return sc[k] !== undefined ? +sc[k] : d; }
    var M = {
      ram: ram, swap: swap, cpus: +(mach.cpus || 2), noyau: mach.noyau !== undefined ? octets(mach.noyau) : 128 * MIO,
      cacheBase: octets(mach.cache || 0), reserve: octets(mach.reserve || 0), uptime0: secondes(mach.uptime, 3600),
      steal: +(mach.steal || 0), engage: octets(mach.engage || 0), taches0: mach.taches !== undefined ? +mach.taches : 0,
      sysctl: { 'vm.overcommit_memory': sv('vm.overcommit_memory', 0), 'vm.overcommit_ratio': sv('vm.overcommit_ratio', 50), 'vm.overcommit_kbytes': sv('vm.overcommit_kbytes', 0), 'vm.swappiness': sv('vm.swappiness', 60), 'vm.panic_on_oom': sv('vm.panic_on_oom', 0) },
      duree: Math.max(0, Math.round(secondes(def.duree, 60))),
      load0: arr(def.load_initial).map(Number), tmpfs: [], cg: {}, procs: [], erreurs: [], horloge: def.horloge || '08:40:00'
    };
    while (M.load0.length < 3) M.load0.push(0);
    arr(def.tmpfs).forEach(function (t) { M.tmpfs.push({ point: t.point || '/dev/shm', taille: taille(t.taille, ram), utilise: octets(t.utilise || 0), cgroup: t.cgroup !== undefined ? normCg(t.cgroup) : null }); });
    function noeud(chemin) {
      chemin = normCg(chemin);
      if (M.cg[chemin]) return M.cg[chemin];
      var parent = chemin === '' ? null : chemin.split('/').slice(0, -1).join('/');
      var n = { chemin: chemin, parent: parent, enfants: [], mem: { max: Infinity, high: Infinity, swapMax: Infinity, min: 0, low: 0 }, cpu: { quota: Infinity, periode: 100000, weight: 100 }, pidsMax: Infinity, io: {}, subtree: null, demandes: {}, oomPolicy: null, oomGroup: false, ev: { low: 0, high: 0, max: 0, oom: 0, oom_kill: 0, oom_group_kill: 0 }, cpuStat: { usage_usec: 0, nr_periods: 0, nr_throttled: 0, throttled_usec: 0 }, pidsEv: 0, peak: 0, psi: null };
      M.cg[chemin] = n;
      if (parent !== null) { var p = noeud(parent); p.enfants.push(chemin); }
      return n;
    }
    noeud('');
    M.cg[''].subtree = CTRL_RACINE.slice();
    arr(def.cgroups).forEach(function (c) {
      var n = noeud(c.chemin);
      Object.keys(c).forEach(function (k) { if (k !== 'chemin') appliquerLimite(M, n, k, c[k]); });
    });
    arr(def.processus).forEach(function (p) {
      var ch = p.charge || {};
      var cg = normCg(p.cgroup || '');
      noeud(cg);
      var rf = ch.rafales || null;
      M.procs.push({
        pid: +p.pid, comm: p.comm || 'proc', cgroup: cg, utilisateur: p.utilisateur || 'root', adj: p.oom_score_adj !== undefined ? +p.oom_score_adj : 0,
        anon: lireCharge(ch.anon), cache: lireCharge(ch.fichiers_lus !== undefined ? ch.fichiers_lus : ch.cache), shmem: octets(ch.shmem || 0), mappe: octets(ch.mappe || 0),
        tables: ch.tables !== undefined ? octets(ch.tables) : null, swap0: octets(ch.swap || 0), cpu: +(ch.cpu || 0), threads: ch.threads !== undefined ? +ch.threads : Math.max(1, Math.ceil(+(ch.cpu || 0))),
        rafales: rf ? { cpuMs: +(rf.cpu_ms || 0), intervalle: secondes(rf.toutes_les, 1) } : null,
        taches: lireCharge(ch.taches !== undefined ? ch.taches : 1, true), bloques: +(ch.bloques || 0),
        io: ch.io ? { lecture: parSeconde(ch.io.lecture), ecriture: parSeconde(ch.io.ecriture), periph: majMin(ch.io.periph) } : null,
        reserve: ch.reserve !== undefined ? octets(ch.reserve) : 0, depart: secondes(p.depart, 0), arret: p.arret !== undefined ? secondes(p.arret, Infinity) : Infinity,
        etat: p.etat || null, appels: p.appels || null, trace: p.trace || null, vsz: p.vsz !== undefined ? octets(p.vsz) : null
      });
    });
    M.procs.sort(function (a, b) { return a.pid - b.pid; });
    /* Contrôleurs actifs : ceux du subtree_control du parent ; un nœud sans subtree_control
     * déclaré transmet ceux qu'il a reçus (simplification : systemd active les contrôleurs
     * nécessaires le long du chemin). Un subtree_control posé sur un nœud qui a des processus
     * est refusé (EBUSY, règle « no internal processes », admin-guide/cgroup-v2). */
    Object.keys(M.cg).sort(function (a, b) { return a.length - b.length; }).forEach(function (c) {
      var n = M.cg[c];
      /* La racine peut avoir des processus et distribuer quand même (exception de la règle). */
      if (c === '') { n.actifs = CONTROLEURS.slice(); if (n.subtreeDemande) n.subtree = n.subtreeDemande.filter(function (x) { return CONTROLEURS.indexOf(x) >= 0; }); return; }
      var p = M.cg[n.parent];
      n.actifs = (p.subtree || p.actifs).filter(function (x) { return p.actifs.indexOf(x) >= 0; });
      if (n.subtreeDemande) {
        var interne = M.procs.some(function (pr) { return pr.cgroup === c; });
        if (interne && n.subtreeDemande.length) { n.subtree = []; n.subtreeRefuse = true; }
        else n.subtree = n.subtreeDemande.filter(function (x) { return n.actifs.indexOf(x) >= 0; });
        if (n.subtreeDemande.some(function (x) { return n.actifs.indexOf(x) < 0; })) n.subtreeInvalide = true;
      }
    });
    /* Une limite posée pour un contrôleur absent n'a pas de fichier : elle est ignorée. */
    Object.keys(M.cg).forEach(function (c) {
      var n = M.cg[c];
      n.absents = [];
      Object.keys(n.demandes).forEach(function (f) {
        var ctl = FICHIERS_CTRL[f];
        if (ctl && c !== '' && n.actifs.indexOf(ctl) < 0) {
          n.absents.push(f);
          if (ctl === 'memory') { n.mem = { max: Infinity, high: Infinity, swapMax: Infinity, min: 0, low: 0 }; }
          if (ctl === 'cpu') { n.cpu = { quota: Infinity, periode: 100000, weight: 100 }; }
          if (ctl === 'pids') n.pidsMax = Infinity;
          if (ctl === 'io') n.io = {};
        }
      });
    });
    return M;
  }
  /* Une limite d'interface (ou son équivalent systemd) appliquée au nœud. */
  function appliquerLimite(M, n, k, v) {
    var f = EQUIV_SD[k] || k;
    if (f === 'subtree_control' || f === 'cgroup.subtree_control') { n.subtreeDemande = (Array.isArray(v) ? v : String(v || '').split(/\s+/)).map(function (x) { return String(x).replace(/^\+/, ''); }).filter(Boolean); n.demandes['cgroup.subtree_control'] = true; return; }
    if (f === 'oom_policy') { n.oomPolicy = String(v); return; }
    if (f === 'memory.oom.group') { n.oomGroup = !!(+v || v === true); n.demandes[f] = true; return; }
    n.demandes[f] = true;
    if (f === 'memory.max') n.mem.max = taille(v, M.ram);
    else if (f === 'memory.high') n.mem.high = taille(v, M.ram);
    else if (f === 'memory.swap.max') n.mem.swapMax = taille(v, M.ram);
    else if (f === 'memory.min') n.mem.min = taille(v, M.ram) === Infinity ? Infinity : taille(v, M.ram);
    else if (f === 'memory.low') n.mem.low = taille(v, M.ram);
    else if (f === 'cpu.max') { var c = lireCpuMax(v); if (!c) M.erreurs.push({ cgroup: n.chemin, fichier: f, valeur: v }); else { n.cpu.quota = c.quota; n.cpu.periode = c.periode; } }
    else if (f === 'cpu.weight') n.cpu.weight = +v;
    else if (f === 'pids.max') n.pidsMax = estMax(v) ? Infinity : +v;
    else if (f === 'io.max') n.io = lireIoMax(v);
    else { M.erreurs.push({ cgroup: n.chemin, fichier: f, valeur: v, inconnu: true }); return; }
    if (['memory.max', 'memory.high', 'memory.swap.max', 'memory.min', 'memory.low'].indexOf(f) >= 0 && isNaN(f === 'memory.max' ? n.mem.max : f === 'memory.high' ? n.mem.high : f === 'memory.swap.max' ? n.mem.swapMax : 0)) M.erreurs.push({ cgroup: n.chemin, fichier: f, valeur: v });
    if (f === 'pids.max' && isNaN(n.pidsMax)) M.erreurs.push({ cgroup: n.chemin, fichier: f, valeur: v });
  }
  RES.normaliser = norm;

  /* ---- I.3 Hiérarchie ---- */
  function chaine(M, c) { var out = []; var n = M.cg[c]; while (n) { out.push(n); n = n.parent === null ? null : M.cg[n.parent]; } return out; }
  function dansSousArbre(c, racine) { return racine === '' || c === racine || c.indexOf(racine + '/') === 0; }
  function procsDe(S, racine) { return S.procs.filter(function (p) { return p.vivant && dansSousArbre(p.def.cgroup, racine); }); }

  /* ---- I.4 oom_badness() (mm/oom_kill.c, linux-6.12.y) ----
   *   points = rss + swapents + pgtables_bytes / PAGE_SIZE ;  adj *= totalpages / 1000 ;
   *   points += adj ; oom_score_adj = -1000 : LONG_MIN (jamais choisi).
   * rss = pages anonymes + pages de fichiers projetées + shmem projetée (get_mm_rss_sum) ; le
   * cache de pages lu par read() n'est pas dans le RSS. totalpages : RAM + swap (OOM du
   * système, constrained_alloc) ou mem_cgroup_get_max() = memory.max + min(memory.swap.max,
   * swap) (OOM d'un cgroup). Égalité : le dernier examiné l'emporte (oom_evaluate_task garde
   * une tâche si points >= chosen_points) ; le moteur examine par PID croissant.
   * /proc/PID/oom_score = (1000 + badness × 1000 / totalpages) × 2 / 3 (fs/proc/base.c,
   * proc_oom_score ; VM, clone de 1 Gio : 300 Mio résidents → 879, comme la formule). */
  function pagesDe(b) { return Math.floor(b / PAGE); }
  function tablesDe(p) { return p.def.tables !== null ? p.def.tables : Math.ceil((p.anon + p.def.mappe + p.def.shmem) / 512 / PAGE) * PAGE; }
  function rssDe(p) { return p.anon + p.def.mappe + p.def.shmem; }
  function badnessBrut(rss, swap, tables, adj, totalpages) {
    if (adj === OOM_ADJ_MIN) return null;
    return pagesDe(rss) + pagesDe(swap) + Math.floor(tables / PAGE) + adj * Math.floor(totalpages / 1000);
  }
  function badness(p, totalpages) { return badnessBrut(rssDe(p), p.swap, tablesDe(p), p.adj, totalpages); }
  function oomScore(b, totalpages) { return b === null ? 0 : Math.max(0, Math.trunc((1000 + Math.trunc(b * 1000 / totalpages)) * 2 / 3)); }
  RES.badness = badnessBrut;
  RES.oomScore = oomScore;

  /* ---- I.5 Simulation ---- */
  function totalPagesSys(S) { return pagesDe(S.M.ram) + pagesDe(S.M.swap); }
  function totalPagesCg(S, n) {
    var max = n.mem.max === Infinity ? S.M.ram : n.mem.max;
    var sw = S.M.sysctl['vm.swappiness'] ? Math.min(n.mem.swapMax, S.M.swap) : 0;
    return Math.max(1, pagesDe(max) + pagesDe(sw));
  }
  function tmpfsDe(S, racine) { return S.tmpfs.filter(function (t) { return racine === null || (t.cgroup !== null && dansSousArbre(t.cgroup, racine)); }).reduce(function (s, t) { return s + t.residente; }, 0); }
  function usageCg(S, c) {
    return procsDe(S, c).reduce(function (s, p) { return s + p.anon + p.cache + p.def.shmem; }, 0) + tmpfsDe(S, c);
  }
  function swapCg(S, c) { return procsDe(S, c).reduce(function (s, p) { return s + p.swap; }, 0) + S.tmpfs.filter(function (t) { return t.cgroup !== null && dansSousArbre(t.cgroup, c); }).reduce(function (s, t) { return s + t.swap; }, 0); }
  function cacheTotal(S) { return S.procs.reduce(function (s, p) { return s + p.cache; }, 0) + S.cacheBase; }
  function utiliseSys(S) {
    return S.M.noyau + S.procs.reduce(function (s, p) { return s + (p.vivant ? p.anon + p.def.shmem : 0) + p.cache; }, 0) + tmpfsDe(S, null) + S.cacheBase;
  }
  function swapUtilise(S) { return S.procs.reduce(function (s, p) { return s + (p.vivant ? p.swap : 0); }, 0) + S.tmpfs.reduce(function (s, t) { return s + t.swap; }, 0); }
  function noyauPush(S, txt) { S.noyau.push(txt); S.noyauT.push(S.t); }
  function ev(S, e) { e.t = S.t; e.seq = ++S.seq; S.evenements.push(e); return e; }
  /* Récupère du cache de pages (propre, donc libérable sans écriture), d'abord celui du
   * sous-arbre visé ; le cache n'est jamais une cause d'OOM tant qu'il en reste. */
  function recupererCache(S, racine, besoin) {
    var libere = 0;
    if (racine === null && S.cacheBase > 0) { var b = Math.min(S.cacheBase, besoin); S.cacheBase -= b; libere += b; }
    S.procs.forEach(function (p) {
      if (libere >= besoin || p.cache <= 0) return;
      if (racine !== null && !dansSousArbre(p.def.cgroup, racine)) return;
      var x = Math.min(p.cache, besoin - libere); p.cache -= x; libere += x; p.cacheRecupere += x;
    });
    if (libere > 0) S.recupere += libere;
    return libere;
  }
  function swapPermis(S, p) {
    if (!S.M.sysctl['vm.swappiness']) return false;
    return chaine(S.M, p.def.cgroup).every(function (n) { return swapCg(S, n.chemin) < n.mem.swapMax; });
  }
  /* Échange de pages anonymes (puis de tmpfs) vers le swap : seulement s'il reste du swap,
   * que vm.swappiness n'est pas nul et que memory.swap.max de chaque ancêtre le permet. */
  function echanger(S, racine, besoin) {
    var libre = S.M.swap - swapUtilise(S), fait = 0;
    if (libre <= 0 || !S.M.sysctl['vm.swappiness']) return 0;
    var cand = S.procs.filter(function (p) { return p.vivant && p.anon > 0 && (racine === null || dansSousArbre(p.def.cgroup, racine)) && swapPermis(S, p); }).sort(function (a, b) { return b.anon - a.anon || a.pid - b.pid; });
    cand.forEach(function (p) {
      if (fait >= besoin || libre <= 0) return;
      var marge = chaine(S.M, p.def.cgroup).reduce(function (m, n) { return Math.min(m, n.mem.swapMax - swapCg(S, n.chemin)); }, Infinity);
      var x = Math.min(p.anon, besoin - fait, libre, marge);
      if (x <= 0) return;
      p.anon -= x; p.swap += x; fait += x; libre -= x;
    });
    S.tmpfs.forEach(function (t) {
      if (fait >= besoin || libre <= 0 || (racine !== null && (t.cgroup === null || !dansSousArbre(t.cgroup, racine)))) return;
      var x = Math.min(t.residente, besoin - fait, libre); t.residente -= x; t.swap += x; fait += x; libre -= x;
    });
    if (fait) { S.echange += fait; ev(S, { type: 'swap', cgroup: racine, octets: fait, texte: 'Échange vers le swap : ' + Math.round(fait / MIO) + ' Mio' + (racine !== null ? ' (cgroup ' + (racine || '/') + ')' : '') }); }
    return fait;
  }
  function tuer(S, p, cause, info) {
    if (!p.vivant) return;
    p.vivant = false; p.fin = { t: S.t, cause: cause, info: info || {} };
    ev(S, { type: 'fin', pid: p.pid, cause: cause, cgroup: p.def.cgroup, texte: p.pid + ' (' + p.def.comm + ') ' + ({ 'oom-cgroup': 'tué par l\'OOM du cgroup ' + (info && info.cgroup), 'oom-systeme': 'tué par l\'OOM du système', 'oom-groupe': 'tué avec tout son cgroup (memory.oom.group)', 'arret-unite': 'arrêté par systemd avec son unité (OOMPolicy=stop)', arrete: 'arrêté', fin: 'terminé' }[cause] || cause) });
  }
  /* Une tâche OOM : victime choisie, message noyau au format relevé dans la VM. */
  function oom(S, portee, n, allocateur) {
    var racine = portee === 'cgroup' ? n.chemin : '';
    var total = portee === 'cgroup' ? totalPagesCg(S, n) : totalPagesSys(S);
    var cand = procsDe(S, racine);
    if (portee === 'cgroup') n.ev.oom++;
    var meilleur = null, pts = null;
    cand.forEach(function (p) { var b = badness(p, total); if (b === null) return; if (meilleur === null || b >= pts) { meilleur = p; pts = b; } });
    var o = { t: S.t, portee: portee, cgroup: racine, allocateur: allocateur ? allocateur.pid : null, victime: meilleur ? meilleur.pid : null, points: pts, totalpages: total,
      candidats: cand.map(function (p) { return { pid: p.pid, comm: p.def.comm, points: badness(p, total), score: oomScore(badness(p, total), total), rss: rssDe(p), swap: p.swap, adj: p.adj }; }) };
    S.ooms.push(o);
    var noyau = { push: function (x) { noyauPush(S, x); } };
    var a = allocateur || meilleur;
    noyau.push((a ? a.def.comm : 'kworker') + ' invoked oom-killer: gfp_mask=' + (portee === 'cgroup' ? '0xcc0(GFP_KERNEL)' : '0x140cca(GFP_HIGHUSER_MOVABLE|__GFP_COMP)') + ', order=0, oom_score_adj=' + (a ? a.adj : 0));
    if (portee === 'cgroup') {
      noyau.push('memory: usage ' + Math.round(usageCg(S, racine) / 1024) + 'kB, limit ' + Math.round(n.mem.max / 1024) + 'kB, failcnt ' + n.ev.max);
      noyau.push('swap: usage ' + Math.round(swapCg(S, racine) / 1024) + 'kB, limit ' + (n.mem.swapMax === Infinity ? '9007199254740988' : Math.round(n.mem.swapMax / 1024)) + 'kB, failcnt 0');
    }
    if (!meilleur) {
      noyau.push(portee === 'cgroup' ? 'Out of memory and no killable processes...' : 'Kernel panic - not syncing: System is deadlocked on memory');
      if (portee === 'cgroup' && n.huh) return null;
      if (portee === 'cgroup') { n.huh = true; noyau.push('Huh VM_FAULT_OOM leaked out to the #PF handler. Retrying PF'); }
      ev(S, { type: 'oom', portee: portee, cgroup: racine, victime: null, texte: 'OOM ' + (portee === 'cgroup' ? 'du cgroup ' + (racine || '/') : 'du système') + ' sans victime possible (tous à oom_score_adj -1000)' });
      return null;
    }
    var vcg = '/' + meilleur.def.cgroup;
    noyau.push('oom-kill:constraint=' + (portee === 'cgroup' ? 'CONSTRAINT_MEMCG' : 'CONSTRAINT_NONE') + ',nodemask=(null),cpuset=/,mems_allowed=0,' + (portee === 'cgroup' ? 'oom_memcg=/' + racine + ',' : 'global_oom,') + 'task_memcg=' + vcg + ',task=' + meilleur.def.comm + ',pid=' + meilleur.pid + ',uid=' + uidRes(S, meilleur.def.utilisateur));
    noyau.push((portee === 'cgroup' ? 'Memory cgroup out of memory: ' : 'Out of memory: ') + 'Killed process ' + meilleur.pid + ' (' + meilleur.def.comm + ') total-vm:' + Math.round(vszDe(meilleur) / 1024) + 'kB, anon-rss:' + Math.round(meilleur.anon / 1024) + 'kB, file-rss:' + Math.round(meilleur.def.mappe / 1024) + 'kB, shmem-rss:' + Math.round(meilleur.def.shmem / 1024) + 'kB, UID:' + uidRes(S, meilleur.def.utilisateur) + ' pgtables:' + Math.round(tablesDe(meilleur) / 1024) + 'kB oom_score_adj:' + meilleur.adj);
    ev(S, { type: 'oom', portee: portee, cgroup: racine, victime: meilleur.pid, allocateur: o.allocateur, texte: 'OOM ' + (portee === 'cgroup' ? 'du cgroup ' + racine : 'du système') + ' : victime ' + meilleur.pid + ' (' + meilleur.def.comm + ')' });
    /* oom_kill est compté dans le cgroup de la victime (memcg_memory_event_mm) ; oom dans le
     * cgroup dont la limite a été atteinte (admin-guide/cgroup-v2, memory.events). */
    var vn = S.M.cg[meilleur.def.cgroup];
    tuer(S, meilleur, portee === 'cgroup' ? 'oom-cgroup' : 'oom-systeme', { cgroup: racine });
    vn.ev.oom_kill++;
    /* memory.oom.group (ou OOMPolicy=kill de systemd, qui le pose) : tout le cgroup part. */
    /* mem_cgroup_get_oom_group (mm/memcontrol.c, 6.12) : de la victime vers le haut jusqu'au
     * domaine de l'OOM (le cgroup limité, ou la racine), le plus haut nœud qui a oom.group ;
     * oom_group_kill est compté sur ce nœud. */
    var grp = null, chV = chaine(S.M, meilleur.def.cgroup);
    for (var gi = 0; gi < chV.length; gi++) {
      if (chV[gi].chemin === '' ) break;
      if (chV[gi].oomGroup || chV[gi].oomPolicy === 'kill') grp = chV[gi];
      if (portee === 'cgroup' && chV[gi].chemin === racine) break;
    }
    if (grp) {
      procsDe(S, grp.chemin).forEach(function (p) { if (p.adj === OOM_ADJ_MIN) return; tuer(S, p, 'oom-groupe', { cgroup: grp.chemin }); S.M.cg[p.def.cgroup].ev.oom_kill++; });
      grp.ev.oom_group_kill++;
    }
    /* OOMPolicy= (systemd.service(5), défaut DefaultOOMPolicy=stop ; VM : scope systemd-run
     * avec MemoryMax=100M → « A process of this unit has been killed by the OOM killer. »,
     * « Failed with result 'oom-kill'. », et les autres processus de l'unité arrêtés). */
    var unite = chaine(S.M, meilleur.def.cgroup).filter(function (x) { return estUnite(x.chemin); })[0];
    if (unite) {
      var pol = unite.oomPolicy || 'stop';
      S.systemd.push({ unite: nomUnite(unite.chemin), texte: nomUnite(unite.chemin) + ': A process of this unit has been killed by the OOM killer.' });
      if (pol === 'stop' || pol === 'kill') {
        procsDe(S, unite.chemin).forEach(function (p) { tuer(S, p, 'arret-unite', { cgroup: unite.chemin }); });
        S.systemd.push({ unite: nomUnite(unite.chemin), texte: nomUnite(unite.chemin) + ': Failed with result \'oom-kill\'.', echec: true });
        S.unitesEchec[nomUnite(unite.chemin)] = 'oom-kill';
      }
    }
    return meilleur;
  }
  function vszDe(p) { return p.def.vsz !== null ? p.def.vsz : p.anon + p.swap + p.def.mappe + p.def.shmem + p.def.reserve + 8 * MIO; }
  function uidRes(S, nom) { var u = { root: 0, admin: 1000, alice: 1001, bob: 1002 }[nom]; return u !== undefined ? u : (/^\d+$/.test(String(nom)) ? +nom : 1100); }
  /* Une allocation de n octets (« anon » ou « cache ») : d'abord la page (réclamation globale,
   * swap, OOM du système), puis la facturation au cgroup (memory.max, puis memory.high), dans
   * l'ordre du noyau (alloc_anon_folio : vma_alloc_folio puis mem_cgroup_charge ;
   * try_charge_memcg ; mem_cgroup_handle_over_high au retour en espace utilisateur). */
  function allouer(S, p, n, genre) {
    /* memory.high, examiné avant l'allocation : le noyau freine la tâche dès qu'elle dépasse
     * le seuil (elle n'obtient pas d'un coup ce qu'elle voulait) ; réclamation, puis freinage ; jamais d'OOM (admin-guide/cgroup-v2 ; VM :
     * MemoryHigh=50M, processus qui veut 80 Mio → état D, wchan mem_cgroup_handle_over_high,
     * memory.current ≈ 57 Mio, compteur high qui monte, aucun OOM). */
    var chH = chaine(S.M, p.def.cgroup);
    for (var j = 0; j < chH.length; j++) {
      var h = chH[j];
      if (h.chemin === '' || h.mem.high === Infinity) continue;
      var uh = usageCg(S, h.chemin);
      if (uh + n <= h.mem.high) continue;
      recupererCache(S, h.chemin, uh + n - h.mem.high);
      uh = usageCg(S, h.chemin);
      if (uh + n > h.mem.high && genre !== 'cache') { echanger(S, h.chemin, uh + n - h.mem.high); uh = usageCg(S, h.chemin); }
      if (uh + n > h.mem.high) {
        if (genre !== 'cache') { h.ev.high++; p.freine = true; h.freine = true; }
        n = Math.max(0, h.mem.high - uh);
      }
    }
    for (var essai = 0; essai < 50 && n > 0 && p.vivant; essai++) {
      var libre = S.M.ram - utiliseSys(S);
      if (n > libre) { recupererCache(S, null, n - libre); libre = S.M.ram - utiliseSys(S); }
      if (n > libre && genre !== 'cache') { echanger(S, null, n - libre); libre = S.M.ram - utiliseSys(S); }
      if (n > libre) {
        if (genre === 'cache') { n = Math.max(0, libre); break; }
        if (S.M.sysctl['vm.panic_on_oom']) { S.panique = true; noyauPush(S, 'Kernel panic - not syncing: Out of memory: system-wide panic_on_oom is enabled'); return 0; }
        var v = oom(S, 'systeme', null, p);
        if (!v) { p.bloque = true; return 0; }
        continue;
      }
      var depasse = null;
      var ch = chaine(S.M, p.def.cgroup);
      for (var i = 0; i < ch.length; i++) {
        var c = ch[i];
        if (c.chemin === '' || c.mem.max === Infinity) continue;
        var u = usageCg(S, c.chemin);
        if (u + n <= c.mem.max) continue;
        recupererCache(S, c.chemin, u + n - c.mem.max);
        u = usageCg(S, c.chemin);
        if (u + n > c.mem.max && genre !== 'cache') { echanger(S, c.chemin, u + n - c.mem.max); u = usageCg(S, c.chemin); }
        if (u + n > c.mem.max) { c.ev.max++; depasse = c; break; }
      }
      if (depasse) {
        if (genre === 'cache') { n = Math.max(0, depasse.mem.max - usageCg(S, depasse.chemin)); continue; }
        var vv = oom(S, 'cgroup', depasse, p);
        /* OOM de cgroup sans victime : le défaut de page est rejoué sans fin, la tâche reste
         * exécutable et brûle un CPU (VM : MemoryMax=50M, OOMScoreAdjust=-1000 → Rs, ~93 % CPU,
         * compteur oom qui monte ; « Huh VM_FAULT_OOM leaked out to the #PF handler »). */
        if (!vv) { p.boucleOom = true; return 0; }
        continue;
      }
      break;
    }
    if (!p.vivant || n <= 0) return 0;
    if (genre === 'cache') p.cache += n; else p.anon += n;
    return n;
  }
  /* Surengagement (mm/util.c, __vm_enough_memory, 6.12) : mode 1 accepte tout ; mode 0 refuse
   * une seule demande plus grande que RAM + swap ; mode 2 refuse quand Committed_AS dépasse
   * CommitLimit = swap + RAM × overcommit_ratio / 100 (ou overcommit_kbytes). VM (clone de
   * 1 Gio sans swap) : mode 0 → 0,9 Gio accepté, 1,5 et 3 Gio refusés (ENOMEM) ; mode 1 → tout
   * accepté ; mode 2 ratio 50 (CommitLimit 495 444 kB) → 0,3 Gio accepté, 0,6 Gio refusé, même
   * pour root ; ratio 80 → 0,6 Gio accepté. */
  function commitLimitKo(ramKo, swapKo, ratio, kbytes) {
    var pages = kbytes ? Math.floor(kbytes / 4) : Math.floor(Math.floor(ramKo / 4) * ratio / 100);
    return pages * 4 + swapKo;
  }
  RES.commitLimitKo = commitLimitKo;
  function commitLimit(S) { return commitLimitKo(Math.floor(S.M.ram / 1024), Math.floor(S.M.swap / 1024), S.M.sysctl['vm.overcommit_ratio'], S.M.sysctl['vm.overcommit_kbytes']) * 1024; }
  function engage(S) { return S.M.engage + S.procs.reduce(function (s, p) { return s + (p.vivant ? p.anon + p.swap + p.def.shmem + (p.allocOk ? p.def.reserve : 0) : 0); }, 0); }
  function reserver(S, p) {
    var mode = S.M.sysctl['vm.overcommit_memory'], n = p.def.reserve;
    if (!n) return;
    var ok = mode === 1 ? true : mode === 0 ? pagesDe(n) <= pagesDe(S.M.ram) + pagesDe(S.M.swap) : engage(S) + n <= commitLimit(S);
    p.allocOk = ok;
    p.allocation = { demande: n, ok: ok, mode: mode, limite: mode === 2 ? commitLimit(S) : S.M.ram + S.M.swap, engage: engage(S) };
    ev(S, { type: 'allocation', pid: p.pid, ok: ok, texte: p.pid + ' réserve ' + Math.round(n / MIO) + ' Mio : ' + (ok ? 'accepté' : 'refusé (ENOMEM)') });
    if (!ok) noyauPush(S, '__vm_enough_memory: pid: ' + p.pid + ', comm: ' + p.def.comm + ', bytes: ' + n + ' not enough memory for the allocation');
  }
  function valeurA(c, t) { return Math.min(c.max, c.v0 + c.pente * t); }
  /* CPU d'un pas : demande par cgroup feuille, plafonds hiérarchiques de cpu.max, partage par
   * cpu.weight quand la demande dépasse les CPU (admin-guide/cgroup-v2, « Weights » et
   * « Limits »), bridage par période (scheduler/sched-bwc ; VM : boucle infinie sous
   * CPUQuota=50% → nr_periods 31, nr_throttled 30, throttled_usec 1 494 729 en 3 s ; quatre
   * processus qui brûlent 60 ms de CPU toutes les 500 ms, moyenne 0,48 CPU, sous cpu.max
   * « 50000 100000 » → nr_throttled 36 sur 64 périodes, sous « 300000 100000 » → 0 ; rafales de
   * 4 × 20 ms → 0). Une rafale de B ms de CPU sur w = min(threads, CPU) fils parallèles couvre
   * ceil(B / (w × période)) périodes, plus une : elle est toujours supposée chevaucher une
   * frontière (cas moyen) ; elle est bridée si B dépasse le quota de ces périodes. Simplification :
   * dans la VM, sous un quota intermédiaire, l'issue dépend de la phase des rafales par rapport
   * à la période (relevés 4 × 30 ms : bridé à 70 %, pas à 100 % ; 4 × 60 ms : bridé à 100 %),
   * ce qu'aucune règle déterministe de ce moteur ne reproduit pour tous les relevés. */
  function pasCpu(S) {
    var M = S.M, dem = {};
    Object.keys(M.cg).forEach(function (c) { dem[c] = 0; });
    var parProc = {};
    S.procs.forEach(function (p) {
      if (!p.vivant || p.freine || p.bloque) { parProc[p.pid] = 0; return; }
      var d = p.boucleOom ? Math.max(1, Math.min(p.def.cpu, p.def.threads)) : Math.min(p.def.cpu, p.def.threads);
      if (p.def.rafales) d += p.def.rafales.cpuMs / 1000 / p.def.rafales.intervalle;
      parProc[p.pid] = d; dem[p.def.cgroup] += d;
    });
    /* Demande plafonnée de bas en haut. */
    var cap = {};
    function plafond(n) { return n.cpu.quota === Infinity ? Infinity : n.cpu.quota / n.cpu.periode; }
    function capee(c) {
      var n = M.cg[c];
      var s = dem[c] + n.enfants.reduce(function (x, e) { return x + capee(e); }, 0);
      cap[c] = Math.min(s, plafond(n));
      return cap[c];
    }
    capee('');
    /* Distribution des CPU de haut en bas, par poids (remplissage par niveaux). */
    var alloue = {};
    function distribuer(c, A) {
      var n = M.cg[c];
      var parts = n.enfants.map(function (e) { return { c: e, d: cap[e], w: M.cg[e].cpu.weight }; });
      if (dem[c] > 0) parts.push({ c: null, d: Math.min(dem[c], plafond(n)), w: 100 });
      var reste = Math.min(A, cap[c]), actifs = parts.filter(function (x) { return x.d > 0; });
      parts.forEach(function (x) { x.a = 0; });
      for (var it = 0; it < 20 && reste > 1e-9 && actifs.length; it++) {
        var W = actifs.reduce(function (s, x) { return s + x.w; }, 0);
        var distrib = 0;
        actifs.forEach(function (x) { var q = Math.min(x.d - x.a, reste * x.w / W); x.a += q; distrib += q; });
        reste -= distrib;
        actifs = actifs.filter(function (x) { return x.d - x.a > 1e-9; });
      }
      alloue[c] = 0;
      parts.forEach(function (x) { if (x.c === null) alloue[c] = x.a; else distribuer(x.c, x.a); });
    }
    distribuer('', M.cpus);
    var R = 0, utilise = 0;
    Object.keys(M.cg).forEach(function (c) {
      var n = M.cg[c], d = dem[c];
      if (d <= 0) return;
      var capC = chaine(M, c).reduce(function (m, x) { return Math.min(m, plafond(x)); }, Infinity);
      R += Math.min(d, capC);
      utilise += alloue[c];
      var procs = S.procs.filter(function (p) { return p.vivant && p.def.cgroup === c && parProc[p.pid] > 0; });
      procs.forEach(function (p) { p.cpuUse = alloue[c] * parProc[p.pid] / d; p.cpuTotal += p.cpuUse; p.attente = Math.max(0, parProc[p.pid] - p.cpuUse); });
      /* Bridage : chaque nœud de la chaîne qui a un quota compte ses périodes. */
      chaine(M, c).forEach(function (x) {
        if (x.cpu.quota === Infinity) return;
        var per = 1e6 / x.cpu.periode;
        var w = Math.min(M.cpus, procs.reduce(function (s, p) { return s + p.def.threads; }, 0) || 1);
        var regulier = procs.reduce(function (s, p) { return s + Math.min(p.def.cpu, p.def.threads); }, 0);
        var brides = 0, tusec = 0;
        if (regulier * x.cpu.periode > x.cpu.quota + 1e-6) { brides = per; tusec = per * Math.max(0, Math.min(w, Math.ceil(regulier)) * x.cpu.periode - x.cpu.quota); }
        else {
          /* Rafales des processus du cgroup qui partagent la même cadence : supposées
           * simultanées (VM : quatre processus alignés sur l'horloge). */
          var parCadence = {};
          procs.forEach(function (p) { var r = p.def.rafales; if (!r) return; var k = String(r.intervalle); parCadence[k] = parCadence[k] || { B: 0, w: 0, intervalle: r.intervalle }; parCadence[k].B += r.cpuMs * 1000; parCadence[k].w += p.def.threads; });
          Object.keys(parCadence).forEach(function (k) {
            var g = parCadence[k], wr = Math.min(M.cpus, g.w), B = g.B;
            var span = Math.ceil(B / (wr * x.cpu.periode)) + 1;
            if (B > x.cpu.quota * span) { var parRafale = Math.ceil(B / x.cpu.quota) - 1; brides += parRafale / g.intervalle; tusec += (parRafale / g.intervalle) * Math.max(0, wr * x.cpu.periode - x.cpu.quota); }
          });
        }
        x.cpuStat.nr_periods += per; x.cpuStat.nr_throttled += brides; x.cpuStat.throttled_usec += tusec;
        if (brides > 0) x.bride = true;
      });
    });
    Object.keys(M.cg).forEach(function (c) {
      var sous = procsDe(S, c).reduce(function (s, p) { return s + (p.cpuUse || 0); }, 0);
      M.cg[c].cpuStat.usage_usec += sous * 1e6;
    });
    return { R: R, utilise: utilise };
  }
  /* pids.max : chaque tâche (processus ou fil) compte ; un fork au-delà de la limite d'un
   * ancêtre échoue en EAGAIN et incrémente pids.events « max » (VM : TasksMax=4, quatre fork
   * refusés « EAGAIN Resource temporarily unavailable », pids.events « max 4 », message noyau
   * « cgroup: fork rejected by pids controller in /system.slice/lsim3-pids.scope »). */
  function tachesCg(S, c) { return procsDe(S, c).reduce(function (s, p) { return s + p.taches; }, 0); }
  function pasPids(S, t) {
    S.procs.forEach(function (p) {
      if (!p.vivant) return;
      var voulu = Math.floor(valeurA(p.def.taches, t));
      var echecs = 0, deja = p.tente || 0;
      p.tente = Math.max(deja, voulu);
      while (p.taches < voulu) {
        var bloquant = chaine(S.M, p.def.cgroup).find(function (n) { return n.chemin !== '' && tachesCg(S, n.chemin) + 1 > n.pidsMax; });
        if (bloquant) {
          echecs = Math.max(0, voulu - Math.max(p.taches, deja));
          bloquant.pidsEv += echecs;
          if (!bloquant.pidsMsg) { bloquant.pidsMsg = true; noyauPush(S, 'cgroup: fork rejected by pids controller in /' + bloquant.chemin); }
          p.forkEchecs += echecs;
          if (!p.forkEchec) { p.forkEchec = { t: S.t, cgroup: bloquant.chemin }; ev(S, { type: 'fork', pid: p.pid, cgroup: bloquant.chemin, texte: 'fork refusé (EAGAIN) pour ' + p.pid + ' : pids.max de ' + bloquant.chemin }); }
          break;
        }
        p.taches++;
      }
    });
  }
  /* io.max : débit plafonné par périphérique et par cgroup (admin-guide/cgroup-v2, « IO
   * Interface Files »). Le débit obtenu est le minimum des plafonds de la chaîne. */
  function pasIo(S) {
    S.io = {};
    S.procs.forEach(function (p) {
      p.ioUse = null;
      if (!p.vivant || !p.def.io) return;
      var d = p.def.io.periph, r = p.def.io.lecture, w = p.def.io.ecriture;
      chaine(S.M, p.def.cgroup).forEach(function (n) { var l = n.io[d]; if (!l) return; if (r > l.rbps) { r = l.rbps; n.ioBride = true; p.ioBride = n.chemin; } if (w > l.wbps) { w = l.wbps; n.ioBride = true; p.ioBride = n.chemin; } });
      p.ioUse = { periph: d, lecture: r, ecriture: w };
      S.io[d] = S.io[d] || { lecture: 0, ecriture: 0 };
      S.io[d].lecture += r; S.io[d].ecriture += w;
    });
  }
  /* Load average (kernel/sched/loadavg.c) : toutes les 5 s, active = nr_running +
   * nr_uninterruptible en virgule fixe (FIXED_1 = 2048), puis calc_load() avec EXP_1 1884,
   * EXP_5 2014, EXP_15 2037 ; /proc/loadavg arrondit avec FIXED_1/200 (fs/proc/loadavg.c).
   * VM (clone) : 4 tâches en D pendant 65 s depuis 0 → « 2.65 0.78 0.27 ». Les tâches bridées
   * par cpu.max ne sont pas sur la file (throttle_cfs_rq) : elles ne comptent pas. */
  function calcLoad(load, exp, active) {
    var n = load * exp + active * (FIXED_1 - exp);
    if (active >= load) n += FIXED_1 - 1;
    return Math.floor(n / FIXED_1);
  }
  RES.calcLoad = calcLoad;
  function loadTexte(x) { var v = x + Math.floor(FIXED_1 / 200); return (v >> 11) + '.' + ('0' + (((v & (FIXED_1 - 1)) * 100) >> 11)).slice(-2); }
  RES.loadTexte = loadTexte;
  /* load moyenne après une suite de phases { actives, duree } depuis un départ. */
  function loadApres(phases, depart) {
    var av = arr(depart).map(function (x) { return Math.round(+x * FIXED_1); });
    while (av.length < 3) av.push(0);
    var t = 0;
    arr(phases).forEach(function (ph) {
      var d = secondes(ph.duree, 0), act = Math.round(+ph.actives * FIXED_1);
      for (var s = 0; s < d; s++) { t++; if (t % 5 === 0) { av = [calcLoad(av[0], EXP_1, act), calcLoad(av[1], EXP_5, act), calcLoad(av[2], EXP_15, act)]; } }
    });
    return av;
  }
  RES.loadApres = loadApres;
  /* PSI (accounting/psi) : moyennes avg10, avg60, avg300 mises à jour toutes les 2 s avec
   * EXP_10s 1677, EXP_60s 1981, EXP_300s 2034 (kernel/sched/psi.c). Le moteur estime la part de
   * temps de blocage de chaque pas (voir ENGINE.md, Simplifications) : cpu « some » si la
   * demande dépasse les CPU ou si un cgroup est bridé, memory « some » et « full » si une tâche
   * est freinée par memory.high (VM : 98,85 % sur le cgroup freiné), io « some » si une tâche
   * est en D sur un disque, « full » si aucune tâche n'est exécutable (VM : 99,61 / 98,84). */
  function psiNouveau() { return { some: [0, 0, 0], full: [0, 0, 0], totalSome: 0, totalFull: 0 }; }
  function psiPas(ps, some, full, deuxSec) {
    ps.totalSome += some * 1e6; ps.totalFull += full * 1e6;
    if (!deuxSec) return;
    var e = [EXP_10s, EXP_60s, EXP_300s];
    for (var i = 0; i < 3; i++) { ps.some[i] = (ps.some[i] * e[i] + some * 100 * (FIXED_1 - e[i])) / FIXED_1; ps.full[i] = (ps.full[i] * e[i] + full * 100 * (FIXED_1 - e[i])) / FIXED_1; }
  }
  function simuler(def) {
    var M = norm(def);
    var S = { M: M, t: 0, seq: 0, evenements: [], ooms: [], noyau: [], noyauT: [], systemd: [], unitesEchec: {}, instants: [], recupere: 0, echange: 0, cacheBase: M.cacheBase,
      /* Un tmpfs ne se réduit pas sous ce qu'il contient : shmem_reconfigure refuse le remontage
       * (VM : « tmpfs: Too small a size for current use », Shmem inchangé). Une taille inférieure
       * à l'occupation ne libère donc rien : tout le contenu reste en mémoire. */
      tmpfs: M.tmpfs.map(function (t) { return { point: t.point, taille: t.taille, cgroup: t.cgroup, residente: t.utilise, swap: 0 }; }),
      procs: M.procs.map(function (d) { return { pid: d.pid, def: d, adj: d.adj, vivant: false, demarre: false, anon: 0, cache: 0, swap: 0, cacheRecupere: 0, taches: 0, forkEchecs: 0, cpuUse: 0, cpuTotal: 0, attente: 0 }; }),
      latence: def && def.machine && def.machine.latence_disque !== undefined ? +def.machine.latence_disque : 1, load: M.load0.map(function (x) { return Math.round(x * FIXED_1); }), psi: { cpu: psiNouveau(), memory: psiNouveau(), io: psiNouveau() }, io: {} };
    Object.keys(M.cg).forEach(function (c) { M.cg[c].psi = { cpu: psiNouveau(), memory: psiNouveau(), io: psiNouveau() }; });
    var arretes = arr(def && def.arretes).map(Number);
    for (var t = 0; t <= M.duree; t++) {
      S.t = t;
      S.procs.forEach(function (p) { p.freine = false; });
      Object.keys(M.cg).forEach(function (c) { M.cg[c].freine = false; M.cg[c].bride = false; });
      /* Démarrages et arrêts prévus. */
      S.procs.forEach(function (p) {
        if (!p.demarre && t >= p.def.depart && arretes.indexOf(p.pid) < 0) {
          p.demarre = true; p.vivant = true; p.swap = 0;
          if (p.def.swap0) p.swap = Math.min(p.def.swap0, M.swap);
          ev(S, { type: 'depart', pid: p.pid, texte: p.pid + ' (' + p.def.comm + ') démarre dans ' + (p.def.cgroup || '/') });
          reserver(S, p);
          if (p.def.shmem) { var sh = p.def.shmem; p.def = Object.assign({}, p.def, { shmem: 0 }); var got = allouer(S, p, sh, 'anon'); p.anon -= got; p.def = Object.assign({}, p.def, { shmem: got }); }
        }
        if (p.vivant && t >= p.def.arret) tuer(S, p, 'fin');
      });
      /* Mémoire : croissance de l'anonyme puis lecture de fichiers. */
      S.procs.forEach(function (p) {
        if (!p.vivant || p.bloque) return;
        var tl = t - p.def.depart;
        var voulu = valeurA(p.def.anon, tl);
        var besoin = voulu - (p.anon + p.swap);
        if (besoin > 0) allouer(S, p, besoin, 'anon');
      });
      S.procs.forEach(function (p) {
        if (!p.vivant) return;
        var tl = t - p.def.depart;
        var lu = valeurA(p.def.cache, tl);
        p.lu = p.lu || 0;
        if (lu > p.lu) { allouer(S, p, lu - p.lu, 'cache'); p.lu = lu; }
      });
      pasPids(S, t);
      pasIo(S);
      var cpu = pasCpu(S);
      var D = S.procs.reduce(function (s, p) { return s + (p.vivant ? p.def.bloques + (p.freine ? 1 : 0) : 0); }, 0);
      var Dio = S.procs.reduce(function (s, p) { return s + (p.vivant ? p.def.bloques : 0); }, 0);
      S.R = cpu.R; S.D = D; S.Dio = Dio; S.cpuUtilise = cpu.utilise;
      if (t > 0 && t % 5 === 0) { var act = Math.round((cpu.R + D) * FIXED_1); S.load = [calcLoad(S.load[0], EXP_1, act), calcLoad(S.load[1], EXP_5, act), calcLoad(S.load[2], EXP_15, act)]; }
      if (t > 0) {
        var deux = t % 2 === 0;
        var anyBride = Object.keys(M.cg).some(function (c) { return M.cg[c].bride; });
        var cpuSome = Math.max(cpu.R > M.cpus ? Math.min(1, cpu.R - M.cpus) : 0, anyBride ? 1 : 0);
        psiPas(S.psi.cpu, cpuSome, 0, deux);
        var memS = S.procs.some(function (p) { return p.vivant && p.freine; }) ? 1 : 0;
        psiPas(S.psi.memory, memS, memS && cpu.R < 1e-9 ? 1 : 0, deux);
        psiPas(S.psi.io, Dio > 0 ? 1 : 0, Dio > 0 && cpu.R < 1e-9 ? 1 : 0, deux);
        Object.keys(M.cg).forEach(function (c) {
          var n = M.cg[c], pr = procsDe(S, c);
          var f = pr.some(function (p) { return p.freine; }) ? 1 : 0, allF = pr.length && pr.every(function (p) { return p.freine || !p.cpuUse; }) && f ? 1 : 0;
          var b = chaine(M, c).some(function (x) { return x.bride; }) ? 1 : 0;
          var di = pr.some(function (p) { return p.def.bloques > 0; }) ? 1 : 0;
          psiPas(n.psi.cpu, b, 0, deux); psiPas(n.psi.memory, f, allF, deux); psiPas(n.psi.io, di, 0, deux);
        });
      }
      Object.keys(M.cg).forEach(function (c) { var u = usageCg(S, c); if (u > M.cg[c].peak) M.cg[c].peak = u; });
      if (M.duree <= 600 || t % Math.ceil(M.duree / 600) === 0 || t === M.duree) S.instants.push(instantane(S));
    }
    return S;
  }
  RES.simuler = simuler;
  function instantane(S) {
    var M = S.M;
    var cg = {};
    Object.keys(M.cg).forEach(function (c) {
      var n = M.cg[c];
      cg[c] = { usage: usageCg(S, c), anon: procsDe(S, c).reduce(function (s, p) { return s + p.anon; }, 0), cache: procsDe(S, c).reduce(function (s, p) { return s + p.cache; }, 0), shmem: procsDe(S, c).reduce(function (s, p) { return s + p.def.shmem; }, 0) + tmpfsDe(S, c), swap: swapCg(S, c), max: n.mem.max, high: n.mem.high, freine: !!n.freine, bride: !!n.bride, taches: tachesCg(S, c), cpu: procsDe(S, c).reduce(function (s, p) { return s + (p.cpuUse || 0); }, 0) };
    });
    return { t: S.t, memoire: memoire(S), load: S.load.map(loadTexte), R: S.R, D: S.D, cgroups: cg,
      processus: S.procs.filter(function (p) { return p.demarre; }).map(function (p) { return { pid: p.pid, vivant: p.vivant, anon: p.anon, cache: p.cache, swap: p.swap, cpu: p.cpuUse || 0, etat: etatDe(S, p), taches: p.taches }; }) };
  }
  function etatDe(S, p) {
    if (!p.demarre) return 'absent';
    if (!p.vivant) return 'disparu';
    if (p.def.etat) return p.def.etat;
    if (p.freine || p.def.bloques > 0 || p.bloque) return 'D';
    return (p.cpuUse || 0) >= 0.5 ? 'R' : 'S';
  }
  /* Comptes de /proc/meminfo et free (procps-ng 4.0.4 : used = total - available ; buff/cache
   * = Buffers + Cached + SReclaimable ; VM : 2021548 total, 1735628 available → used 285920). */
  function memoire(S) {
    var M = S.M;
    var cachePages = cacheTotal(S);
    var shmem = S.procs.reduce(function (s, p) { return s + (p.vivant ? p.def.shmem : 0); }, 0) + tmpfsDe(S, null);
    var anon = S.procs.reduce(function (s, p) { return s + (p.vivant ? p.anon : 0); }, 0);
    var libre = Math.max(0, M.ram - utiliseSys(S));
    var dispo = Math.max(0, Math.min(M.ram, libre + cachePages - M.reserve));
    var swapU = swapUtilise(S);
    var mappe = S.procs.reduce(function (s, p) { return s + (p.vivant ? p.def.mappe : 0); }, 0);
    var tables = S.procs.reduce(function (s, p) { return s + (p.vivant ? tablesDe(p) : 0); }, 0);
    return { mappe: mappe, tables: tables, total: M.ram, libre: libre, disponible: dispo, anon: anon, cache: cachePages + shmem, cacheRecuperable: cachePages, shmem: shmem, utilise: M.ram - dispo, swapTotal: M.swap, swapLibre: M.swap - swapU, swapUtilise: swapU, noyau: M.noyau, commitLimit: commitLimit(S), engage: engage(S) };
  }

  /* ---- I.6 Rendus au format des outils (relevés dans la VM) ---- */
  function ko(b) { return Math.round(b / 1024); }
  function hum(b, frSans) {
    /* free -h (procps-ng 4.0.4) : « 1.9Gi », « 279Mi », « 628Ki », « 0B ». */
    /* scale_size (src/free.c) : octets si « NB » tient en 4 caractères ; sinon, unité par unité,
     * « %.1f » puis la partie entière tronquée, la première qui tient en 5 caractères. */
    void frSans;
    if (String(Math.floor(b)).length + 1 <= 4) return Math.floor(b) + 'B';
    var u = ['Ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei'];
    for (var i = 0; i < u.length; i++) {
      var v = b / Math.pow(1024, i + 1);
      var a1 = v.toFixed(1) + u[i]; if (a1.length <= 5) return a1;
      var a2 = Math.trunc(v) + u[i]; if (a2.length <= 5) return a2;
    }
    return Math.trunc(b / Math.pow(1024, 6)) + 'Ei';
  }
  var R_ = {};
  R_.free = function (S, opts) {
    opts = opts || {};
    var m = memoire(S);
    var f = opts.h ? hum : opts.m ? function (b) { return String(Math.floor(b / MIO)); } : opts.g ? function (b) { return String(Math.floor(b / 1073741824)); } : function (b) { return String(ko(b)); };
    var tete = '               total        used        free      shared  buff/cache   available';
    var mem = 'Mem:' + pad(f(m.total), 16) + pad(f(m.utilise), 12) + pad(f(m.libre), 12) + pad(f(m.shmem), 12) + pad(f(m.cache), 12) + pad(f(m.disponible), 12);
    var sw = 'Swap:' + pad(f(m.swapTotal), 15) + pad(f(m.swapUtilise), 12) + pad(f(m.swapLibre), 12);
    return { lignes: [tete, mem, sw], statut: 0 };
  };
  R_.meminfo = function (S) {
    var m = memoire(S);
    function v(nom, b) { var s = nom + ':'; while (s.length < 16) s += ' '; return s + pad(ko(b), 8) + ' kB'; }
    return { lignes: [v('MemTotal', m.total), v('MemFree', m.libre), v('MemAvailable', m.disponible), v('Buffers', 0), v('Cached', m.cache), v('SwapCached', 0),
      v('SwapTotal', m.swapTotal), v('SwapFree', m.swapLibre), v('AnonPages', m.anon), v('Mapped', m.mappe), v('Shmem', m.shmem), v('SReclaimable', 0), v('PageTables', m.tables), v('CommitLimit', m.commitLimit), v('Committed_AS', m.engage)], statut: 0 };
  };
  R_.loadavg = function (S) {
    var tot = S.procs.reduce(function (s, p) { return s + (p.vivant ? p.taches : 0); }, 0) + (S.M.taches0 || 120);
    var der = S.procs.reduce(function (m, p) { return Math.max(m, p.pid); }, 1000);
    return { lignes: [S.load.map(loadTexte).join(' ') + ' ' + Math.max(1, Math.round(S.R)) + '/' + tot + ' ' + der], statut: 0 };
  };
  function horloge(S) {
    var m = /^(\d+):(\d+)(?::(\d+))?$/.exec(S.M.horloge) || [0, 8, 40, 0];
    var s = (+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0)) + S.M.duree;
    return deux(Math.floor(s / 3600) % 24) + ':' + deux(Math.floor(s / 60) % 60) + ':' + deux(s % 60);
  }
  function deux(n) { return ('0' + n).slice(-2); }
  /* uptime (procps-ng 4.0.4 ; VM : « 10:42:13 up  2:06,  1 user,  load average: 0.00, 0.00, 0.00 »). */
  function texteUp(sec) {
    var j = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), mi = Math.floor(sec % 3600 / 60);
    var out = 'up ';
    if (j) out += j + (j > 1 ? ' days, ' : ' day, ');
    out += h ? pad(h, 2) + ':' + deux(mi) : mi + ' min';
    return out;
  }
  R_.uptime = function (S) {
    var l = S.load.map(loadTexte);
    return { lignes: [' ' + horloge(S) + ' ' + texteUp(S.M.uptime0 + S.M.duree) + ',  1 user,  load average: ' + l.join(', ')], statut: 0 };
  };
  function cpuPourcents(S) {
    var M = S.M, us = Math.min(100, S.cpuUtilise / M.cpus * 100), st = Math.min(100 - us, M.steal);
    var idle = Math.max(0, 100 - us - st);
    var wa = S.Dio > 0 ? idle * Math.min(1, S.Dio / M.cpus) : 0;
    return { us: us, sy: 0, ni: 0, id: idle - wa, wa: wa, hi: 0, si: 0, st: st };
  }
  function tempsTop(sec) { var cs = Math.round(sec * 100); var m = Math.floor(cs / 6000), s = Math.floor(cs % 6000 / 100), c = cs % 100; return m + ':' + deux(s) + '.' + deux(c); }
  /* top -b -n 1 (procps-ng 4.0.4 ; en-tête relevé dans la VM). */
  R_.top = function (S) {
    var m = memoire(S), c = cpuPourcents(S), M = S.M;
    var vivants = S.procs.filter(function (p) { return p.vivant; });
    var nR = vivants.filter(function (p) { return etatDe(S, p) === 'R'; }).length;
    var base = M.taches0 || 0;
    function f1(x) { return (Math.round(x * 10) / 10).toFixed(1); }
    function mib(b) { return f1(b / MIO); }
    var l = [
      'top - ' + horloge(S) + ' ' + texteUp(M.uptime0 + M.duree) + ',  1 user,  load average: ' + S.load.map(loadTexte).join(', '),
      'Tasks: ' + pad(vivants.length + base, 3) + ' total, ' + pad(nR, 3) + ' running, ' + pad(vivants.length + base - nR, 3) + ' sleeping,   0 stopped,   0 zombie',
      '%Cpu(s):' + pad(f1(c.us), 5) + ' us,' + pad(f1(c.sy), 5) + ' sy,' + pad(f1(c.ni), 5) + ' ni,' + pad(f1(c.id), 5) + ' id,' + pad(f1(c.wa), 5) + ' wa,' + pad(f1(c.hi), 5) + ' hi,' + pad(f1(c.si), 5) + ' si,' + pad(f1(c.st), 5) + ' st ',
      'MiB Mem : ' + pad(mib(m.total), 8) + ' total, ' + pad(mib(m.libre), 8) + ' free, ' + pad(mib(m.utilise), 8) + ' used, ' + pad(mib(m.cache), 8) + ' buff/cache     ',
      'MiB Swap: ' + pad(mib(m.swapTotal), 8) + ' total, ' + pad(mib(m.swapLibre), 8) + ' free, ' + pad(mib(m.swapUtilise), 8) + ' used. ' + pad(mib(m.disponible), 8) + ' avail Mem ',
      '',
      '    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND'
    ];
    vivants.slice().sort(function (a, b) { return (b.cpuUse || 0) - (a.cpuUse || 0) || a.pid - b.pid; }).forEach(function (p) {
      var rss = rssDe(p);
      l.push(pad(p.pid, 7) + ' ' + pad(p.def.utilisateur, 8, true) + '  20   0 ' + pad(ko(vszDe(p)), 7) + ' ' + pad(ko(rss), 6) + ' ' + pad(ko(p.def.mappe + p.def.shmem), 6) + ' ' + etatDe(S, p) + ' ' + pad(f1((p.cpuUse || 0) * 100), 5) + ' ' + pad(f1(rss / M.ram * 100), 5) + ' ' + pad(tempsTop(p.cpuTotal), 9) + ' ' + p.def.comm);
    });
    return { lignes: l, statut: 0 };
  };
  /* vmstat (procps-ng 4.0.4, colonne gu ; VM : « r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu »). */
  R_.vmstat = function (S, n) {
    var m = memoire(S), c = cpuPourcents(S);
    var bi = 0, bo = 0;
    Object.keys(S.io || {}).forEach(function (d) { bi += S.io[d].lecture / 1024; bo += S.io[d].ecriture / 1024; });
    function ligne() {
      /* b = procs_blocked de /proc/stat : tâches en attente d'E/S seulement ; une tâche freinée
       * par memory.high est en D sans être comptée (VM : wchan mem_cgroup_handle_over_high,
       * procs_blocked 0). */
      return [pad(Math.round(S.R), 2), pad(S.Dio, 2), pad(ko(m.swapUtilise), 6), pad(ko(m.libre), 6), pad(0, 6), pad(ko(m.cache), 6), pad(0, 4), pad(0, 4), pad(Math.round(bi), 5), pad(Math.round(bo), 5), pad(60, 4), pad(80, 4),
        pad(Math.round(c.us), 2), pad(Math.round(c.sy), 2), pad(Math.round(c.id), 2), pad(Math.round(c.wa), 2), pad(Math.round(c.st), 2), pad(0, 2)].join(' ');
    }
    var l = ['procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------', ' r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu'];
    for (var i = 0; i < Math.max(1, n || 1); i++) l.push(ligne());
    return { lignes: l, statut: 0 };
  };
  var ENTETE_SYSSTAT = function (S) { return 'Linux 6.12.118+deb13-cloud-amd64 (labo) \t12/04/26 \t_x86_64_\t(' + S.M.cpus + ' CPU)'; };
  /* pidstat -u (sysstat 12.7.5) : %wait = temps passé prêt sans CPU, bridage par cpu.max
   * compris (VM : boucle infinie sous CPUQuota=30% → %CPU 29.00, %wait 70.50). */
  R_.pidstat = function (S, pid) {
    var h = horloge(S);
    var l = [ENTETE_SYSSTAT(S), '', h + '      UID       PID    %usr %system  %guest   %wait    %CPU   CPU  Command'];
    var procs = S.procs.filter(function (p) { return p.vivant && (pid === undefined ? (p.cpuUse || 0) > 0 || p.attente > 0 : p.pid === +pid); });
    function f2(x) { return (Math.round(x * 100) / 100).toFixed(2); }
    var rows = procs.map(function (p) { var u = (p.cpuUse || 0) * 100, w = (p.attente || 0) * 100; /* sans -I, %CPU d'un processus à plusieurs fils dépasse 100 (pidstat(1)) */ return [pad(uidRes(S, p.def.utilisateur), 8), pad(p.pid, 9), pad(f2(u), 7), pad(f2(0), 7), pad(f2(0), 7), pad(f2(w), 7), pad(f2(u), 7), p.def.comm]; });
    /* Sans intervalle (seule forme acceptée), une seule mesure depuis le démarrage, sans ligne
     * vide ni « Average: » (VM : pidstat -p 1). */
    rows.forEach(function (r) { l.push(h + ' ' + r.slice(0, 7).join(' ') + '     0  ' + r[7]); });
    return { lignes: l, statut: 0 };
  };
  /* iostat -xz (sysstat 12.7.5 ; colonnes relevées dans la VM). Requêtes de 4 Kio par défaut,
   * attente de service tirée de « machine.latence_disque » (ms, défaut 1). */
  R_.iostat = function (S) {
    var c = cpuPourcents(S);
    function f2(x) { return (Math.round(x * 100) / 100).toFixed(2); }
    var l = [ENTETE_SYSSTAT(S), '', 'avg-cpu:  %user   %nice %system %iowait  %steal   %idle', '        ' + [c.us, 0, c.sy, c.wa, c.st, c.id].map(function (x) { return pad(f2(x), 7); }).join(' '), '',
      'Device            r/s     rkB/s   rrqm/s  %rrqm r_await rareq-sz     w/s     wkB/s   wrqm/s  %wrqm w_await wareq-sz     d/s     dkB/s   drqm/s  %drqm d_await dareq-sz     f/s f_await  aqu-sz  %util'];
    var lat = S.latence || 1;
    Object.keys(S.io).forEach(function (d) {
      var io = S.io[d]; if (!io.lecture && !io.ecriture) return;
      var rk = io.lecture / 1024, wk = io.ecriture / 1024, rs = rk / 4, ws = wk / 4;
      var aqu = (rs + ws) * lat / 1000, util = Math.min(100, (rs + ws) * lat / 10);
      var nom = Object.keys(PERIPHS).find(function (k) { return PERIPHS[k] === d; }) || d;
      /* Nom sur 13 colonnes ; une attente vaut 0.00 sans requête dans ce sens (VM : sr0). */
      l.push(pad(nom, 13, true) + [rs, rk, 0, 0, rs ? lat : 0, rs ? 4 : 0, ws, wk, 0, 0, ws ? lat : 0, ws ? 4 : 0, 0, 0, 0, 0, 0, 0, 0, 0, aqu, util].map(function (x, i) { return pad(f2(x), [8, 9, 8, 6, 7, 8, 7, 9, 8, 6, 7, 8, 7, 9, 8, 6, 7, 8, 7, 7, 7, 6][i]); }).join(' '));
    });
    l.push('');
    return { lignes: l, statut: 0 };
  };
  /* strace -c (strace 6.13 ; VM : en-tête « % time     seconds  usecs/call     calls    errors syscall »). */
  R_.straceC = function (p) {
    var appels = arr(p.def.appels);
    var total = appels.reduce(function (s, a) { return s + (+a.usecs || 0); }, 0) || 1;
    var tirets = '------ ----------- ----------- --------- --------- ----------------';
    var l = ['% time     seconds  usecs/call     calls    errors syscall', tirets];
    var nb = 0, er = 0;
    appels.slice().sort(function (a, b) { return (+b.usecs || 0) - (+a.usecs || 0); }).forEach(function (a) {
      var u = +a.usecs || 0, n = +a.appels || +a.nombre || 1, e = +a.erreurs || 0;
      nb += n; er += e;
      l.push(pad((u / total * 100).toFixed(2), 6) + ' ' + pad((u / 1e6).toFixed(6), 11) + ' ' + pad(Math.round(u / n), 11) + ' ' + pad(n, 9) + ' ' + (e ? pad(e, 9) : '         ') + ' ' + a.nom);
    });
    l.push(tirets);
    l.push('100.00 ' + pad((total / 1e6).toFixed(6), 11) + ' ' + pad(Math.round(total / (nb || 1)), 11) + ' ' + pad(nb, 9) + ' ' + (er ? pad(er, 9) : '         ') + ' total');
    return { lignes: l, statut: 0 };
  };
  function psiLignes(ps, sansFull) {
    function f(a, tot) { return 'avg10=' + a[0].toFixed(2) + ' avg60=' + a[1].toFixed(2) + ' avg300=' + a[2].toFixed(2) + ' total=' + Math.round(tot); }
    return ['some ' + f(ps.some, ps.totalSome), 'full ' + f(sansFull ? [0, 0, 0] : ps.full, sansFull ? 0 : ps.totalFull)];
  }
  /* Fichiers d'interface d'un cgroup (formats relevés dans la VM : memory.events « low high max
   * oom oom_kill oom_group_kill », cpu.stat avec nice_usec et nr_bursts, pids.events « max N »). */
  function evHier(S, c, k) { return Object.keys(S.M.cg).filter(function (x) { return dansSousArbre(x, c); }).reduce(function (s, x) { return s + S.M.cg[x].ev[k]; }, 0); }
  /* Contrôleurs que le nœud distribue (cgroup.subtree_control) : ceux qui ont été demandés, ou,
   * pour un nœud intermédiaire sans demande, ceux que ses enfants reçoivent (systemd active le
   * long du chemin les contrôleurs nécessaires ; VM : system.slice « cpu memory hugetlb pids
   * rdma misc »). Un nœud sans enfant ne distribue rien. */
  function subtreeEffectif(S, c) {
    var n = S.M.cg[c];
    if (!n) return [];
    if (c === '') return n.subtree || CTRL_RACINE;
    if (n.subtreeDemande) return n.subtree || [];
    return n.enfants.length ? n.actifs.filter(function (x) { return x !== 'cpuset' && x !== 'io'; }) : [];
  }
  function fichierCg(S, c, f) {
    var n = S.M.cg[c];
    if (!n) return { erreur: 'ENOENT' };
    var ctl = FICHIERS_CTRL[f];
    if (f === undefined || !has(FICHIERS_CTRL, f)) return { erreur: 'ENOENT' };
    if (c !== '' && ctl && n.actifs.indexOf(ctl) < 0) return { erreur: 'ENOENT', absent: true };
    /* Fichiers CFTYPE_NOT_ON_ROOT (VM : ls /sys/fs/cgroup). */
    if (c === '' && /^(memory\.(max|high|swap\.max|swap\.current|min|low|events|events\.local|oom\.group|peak|current)|cpu\.max|cpu\.weight|pids\.max|pids\.events|pids\.current|io\.max|cgroup\.events)$/.test(f)) return { erreur: 'ENOENT', racine: true };
    var cs = n.cpuStat;
    var ev_ = function (loc) { return ['low', 'high', 'max', 'oom', 'oom_kill', 'oom_group_kill'].map(function (k) { return k + ' ' + (loc ? n.ev[k] : evHier(S, c, k)); }); };
    switch (f) {
      case 'memory.max': return { lignes: [texteLimite(n.mem.max)] };
      case 'memory.high': return { lignes: [texteLimite(n.mem.high)] };
      case 'memory.swap.max': return { lignes: [texteLimite(n.mem.swapMax)] };
      case 'memory.min': return { lignes: [texteLimite(n.mem.min)] };
      case 'memory.low': return { lignes: [texteLimite(n.mem.low)] };
      case 'memory.oom.group': return { lignes: [n.oomGroup || n.oomPolicy === 'kill' ? '1' : '0'] };
      case 'memory.current': return { lignes: [String(Math.floor(usageCg(S, c) / PAGE) * PAGE)] };
      case 'memory.peak': return { lignes: [String(Math.floor(n.peak / PAGE) * PAGE)] };
      case 'memory.swap.current': return { lignes: [String(swapCg(S, c))] };
      case 'memory.events': return { lignes: ev_(false) };
      case 'memory.events.local': return { lignes: ev_(true) };
      case 'memory.stat': {
        var pr = procsDe(S, c);
        var anon = pr.reduce(function (s, p) { return s + p.anon; }, 0), file = pr.reduce(function (s, p) { return s + p.cache; }, 0), sh = pr.reduce(function (s, p) { return s + p.def.shmem; }, 0) + tmpfsDe(S, c);
        var pt = pr.reduce(function (s, p) { return s + tablesDe(p); }, 0);
        return { lignes: ['anon ' + anon, 'file ' + (file + sh), 'kernel ' + pt, 'pagetables ' + pt, 'sock 0', 'shmem ' + sh] };
      }
      case 'memory.pressure': return { lignes: psiLignes(n.psi.memory) };
      case 'cpu.pressure': return { lignes: psiLignes(n.psi.cpu) };
      case 'io.pressure': return { lignes: psiLignes(n.psi.io) };
      case 'cpu.max': return { lignes: [texteCpuMax(n.cpu)] };
      case 'cpu.weight': return { lignes: [String(n.cpu.weight)] };
      case 'cpu.stat': {
        var u = Math.round(cs.usage_usec);
        var l = ['usage_usec ' + u, 'user_usec ' + u, 'system_usec 0', 'nice_usec 0'];
        if (c !== '' && n.actifs.indexOf('cpu') >= 0) l = l.concat(['nr_periods ' + Math.round(cs.nr_periods), 'nr_throttled ' + Math.round(cs.nr_throttled), 'throttled_usec ' + Math.round(cs.throttled_usec), 'nr_bursts 0', 'burst_usec 0']);
        return { lignes: l };
      }
      case 'pids.max': return { lignes: [n.pidsMax === Infinity ? 'max' : String(n.pidsMax)] };
      case 'pids.current': return { lignes: [String(tachesCg(S, c))] };
      case 'pids.events': return { lignes: ['max ' + Object.keys(S.M.cg).filter(function (x) { return dansSousArbre(x, c); }).reduce(function (s, x) { return s + S.M.cg[x].pidsEv; }, 0)] };
      case 'io.max': return { lignes: Object.keys(n.io).map(function (d) { var x = n.io[d]; return d + ' ' + ['rbps', 'wbps', 'riops', 'wiops'].map(function (k) { return k + '=' + (x[k] === Infinity ? 'max' : x[k]); }).join(' '); }) };
      case 'io.stat': return { lignes: [] };
      case 'cgroup.procs': return { lignes: S.procs.filter(function (p) { return p.vivant && p.def.cgroup === c; }).map(function (p) { return String(p.pid); }) };
      case 'cgroup.controllers': return { lignes: [n.actifs.filter(function (x) { return x !== 'cpuset' || c === ''; }).join(' ')] };
      case 'cgroup.subtree_control': return { lignes: [subtreeEffectif(S, c).join(' ')] };
      case 'cgroup.events': return { lignes: ['populated ' + (procsDe(S, c).length ? 1 : 0), 'frozen 0'] };
    }
    return { erreur: 'ENOENT' };
  }
  function fichiersCg(S, c) {
    var n = S.M.cg[c];
    if (!n) return null;
    return Object.keys(FICHIERS_CTRL).filter(function (f) { return !fichierCg(S, c, f).erreur; }).concat(n.enfants.map(function (e) { return e.split('/').pop(); })).sort();
  }
  RES.fichierCg = fichierCg;
  RES.render = R_;

  /* ---- I.7 Namespaces ----
   * unshare(1) (util-linux 2.41) : -m/--mount, -u/--uts, -i/--ipc, -n/--net, -p/--pid,
   * -U/--user, -C/--cgroup, -T/--time ; -r/--map-root-user et --map-user impliquent -U ;
   * --mount-proc implique -m. Un namespace non demandé est partagé avec le parent
   * (namespaces(7)). VM : « unshare -fp --mount-proc » → « 1 sh », « 2 ps » ; « unshare -C » →
   * /proc/self/cgroup « 0::/ ». */
  var NS_OPTS = { m: 'mnt', u: 'uts', i: 'ipc', n: 'net', p: 'pid', U: 'user', C: 'cgroup', T: 'time' };
  var NS_LONGS = { mount: 'mnt', uts: 'uts', ipc: 'ipc', net: 'net', pid: 'pid', user: 'user', cgroup: 'cgroup', time: 'time', 'map-root-user': 'user', 'map-user': 'user', 'map-current-user': 'user', 'map-group': 'user', 'map-users': 'user', 'map-groups': 'user', 'map-auto': 'user', 'mount-proc': 'mnt' };
  /* Options de unshare(1) qui prennent un argument (util-linux 2.41) : l'analyse s'arrête au
   * premier mot qui n'est pas une option, le reste appartient au programme lancé. -r, -c,
   * --map-user(s), --map-group(s) et --map-auto impliquent --user (man unshare, VM). */
  var NS_ARG_COURTES = 'SGRwl';
  var NS_ARG_LONGUES = ['map-user', 'map-group', 'map-users', 'map-groups', 'propagation', 'setgroups', 'setuid', 'setgid', 'root', 'wd', 'monotonic', 'boottime', 'load-interp'];
  function nsUnshare(cmd) {
    var out = {}, mots = LS.motsShell(String(cmd || ''));
    var i = mots.length && /unshare$/.test(mots[0]) ? 1 : 0;
    for (; i < mots.length; i++) {
      var m = mots[i];
      if (m === '--') break;
      var lm = /^--([a-z-]+)(=.*)?$/.exec(m);
      if (lm) { if (NS_LONGS[lm[1]]) out[NS_LONGS[lm[1]]] = true; if (!lm[2] && NS_ARG_LONGUES.indexOf(lm[1]) >= 0) i++; continue; }
      var cm = /^-([A-Za-z]+)(.*)$/.exec(m);
      if (!cm) break;
      var lettres = cm[1].split(''), argu = false;
      for (var k = 0; k < lettres.length; k++) {
        var c = lettres[k];
        if (NS_OPTS[c]) out[NS_OPTS[c]] = true;
        if (c === 'r' || c === 'c') out.user = true;
        if (NS_ARG_COURTES.indexOf(c) >= 0) { argu = k === lettres.length - 1 && !cm[2]; break; }
      }
      if (argu) i++;
    }
    return out;
  }
  RES.nsUnshare = nsUnshare;
  var NOMS_NS = { mnt: 'mnt', mount: 'mnt', uts: 'uts', ipc: 'ipc', net: 'net', reseau: 'net', pid: 'pid', user: 'user', utilisateurs: 'user', cgroup: 'cgroup', time: 'time', hostname: 'uts', montages: 'mnt' };
  /* user_namespaces(7) : un UID hors de uid_map apparaît comme l'UID de débordement 65534
   * (/proc/sys/kernel/overflowuid). VM, alice dans « unshare -U » sans correspondance : « id » →
   * « uid=65534(nobody) », son fichier créé vu « 65534 65534 », /etc/shadow vu « nobody
   * nogroup » et illisible ; avec « unshare -Ur » : uid_map « 0 1001 1 », « uid=0(root) », son
   * fichier vu « root root », /etc/passwd vu « 65534 65534 », /etc/shadow illisible,
   * écriture dans /etc refusée, chown vers un UID non projeté → EINVAL. */
  function lireMap(map) {
    return arr(map).map(function (l) { var m = trim(l).split(/\s+/).map(Number); return { dedans: m[0], dehors: m[1], n: m[2] || 1 }; }).filter(function (x) { return !isNaN(x.dedans) && !isNaN(x.dehors); });
  }
  function versDedans(map, uid) { var e = lireMap(map).find(function (x) { return uid >= x.dehors && uid < x.dehors + x.n; }); return e ? e.dedans + uid - e.dehors : 65534; }
  function projete(map, uid) { return lireMap(map).some(function (x) { return uid >= x.dehors && uid < x.dehors + x.n; }); }
  /* Un processus sans privilège dans le namespace parent ne peut écrire qu'une ligne qui
   * projette son propre UID effectif (user_namespaces(7), « Defining user and group ID
   * mappings »). */
  function mapPermise(map, uidHote, privilegie) {
    var l = lireMap(map);
    if (!l.length) return true;
    if (privilegie) return true;
    return l.length === 1 && l[0].n === 1 && l[0].dehors === uidHote;
  }
  RES.userns = { versDedans: versDedans, projete: projete, mapPermise: mapPermise };
  /* mount_namespaces(7) et unshare(1) : « unshare -m » rend tous les montages privés par
   * défaut (--propagation private) ; slave reçoit de l'hôte sans renvoyer ; shared dans les
   * deux sens ; unchanged garde la propagation de l'hôte (shared sous systemd). VM (/ en
   * shared) : private → rien dans un sens ni dans l'autre ; slave → hôte→ns visible, ns→hôte
   * invisible ; shared et unchanged → visibles dans les deux sens. */
  function propagationVisible(hote, opt, sens) {
    var eff = !opt || opt === 'defaut' ? 'private' : opt === 'unchanged' ? (hote || 'shared') : opt;
    if (eff === 'private' || eff === 'unbindable') return false;
    if (eff === 'slave') return sens === 'hote-vers-ns';
    return eff === 'shared';
  }
  RES.propagationVisible = propagationVisible;
  /* Arbre de fichiers : un acteur peut porter « userns: { uid_map, gid_map } ». Il garde son
   * identité dans le noyau (UID de l'hôte) et ses capabilities ne valent que sur les inodes
   * dont le propriétaire et le groupe sont projetés dans son namespace
   * (capable_wrt_inode_uidgid, kernel/capability.c ; generic_permission, fs/namei.c). LinuxSim.fs.cred et
   * LinuxSim.fs.permission sont complétés sans changer leur comportement hors namespace. */
  var credCoeur = FS.cred;
  FS.cred = function (sys, acteur) {
    var c = credCoeur(sys, acteur);
    if (acteur && isObj(acteur.userns)) {
      c.userns = { uid_map: arr(acteur.userns.uid_map), gid_map: arr(acteur.userns.gid_map) };
      c.usernsRefus = !mapPermise(c.userns.uid_map, c.uid, false) ? 'uid_map' : (!mapPermise(c.userns.gid_map, c.gid, false) ? 'gid_map' : null);
      if (c.usernsRefus) c.userns[c.usernsRefus] = [];
      /* Le shell du namespace a été lancé par execve : avec un UID non nul dans le namespace (pas
       * de ligne « 0 … », ou une correspondance identité), ses capabilities tombent
       * (capabilities(7), « Capabilities and execution of programs by root » ; VM : unshare -U
       * --map-user=1001 → CapEff 0, fichier 0000 d'alice illisible). */
      if (versDedans(c.userns.uid_map, c.uid) !== 0) c.caps = { eff: [], perm: [], inh: c.caps.inh, amb: [] };
    }
    return c;
  };
  var permCoeur = FS.permission;
  FS.permission = function (sys, cred, inode, voulu) {
    if (cred && cred.userns && inode && !(projete(cred.userns.uid_map, inode.uid) && projete(cred.userns.gid_map.length ? cred.userns.gid_map : [], inode.gid))) {
      cred = Object.assign({}, cred, { caps: { eff: [], perm: [], inh: [], amb: [] } });
    }
    return permCoeur(sys, cred, inode, voulu);
  };

  /* chown dans un user namespace : le propriétaire demandé est un UID du namespace, traduit
   * vers l'hôte par uid_map ; sans ligne qui le projette, chown(2) échoue en EINVAL
   * (user_namespaces(7) ; VM : alice dans « unshare -Ur », chown vers un UID non projeté →
   * « Invalid argument »). */
  function versDehors(map, id) { var e = lireMap(map).find(function (x) { return id >= x.dedans && id < x.dedans + x.n; }); return e ? e.dehors + id - e.dedans : null; }
  var opererCoeur = FS.operer;
  FS.operer = function (sys, cred, op, a) {
    if (op === 'chown' && cred && cred.userns && a) {
      var b = Object.assign({}, a), champs = [['proprio', 'uid_map'], ['groupe', 'gid_map']];
      for (var i = 0; i < champs.length; i++) {
        var k = champs[i][0], v = b[k];
        if (v === undefined || v === '') continue;
        var n = /^\d+$/.test(String(v)) ? +v : (String(v) === 'root' ? 0 : NaN);
        var h = isNaN(n) ? null : versDehors(cred.userns[champs[i][1]], n);
        if (h === null) { var d = diag('NS_USER_MAPPAGE', { genre: 'processus', attribut: champs[i][1], acteur: cred.id, chemin: a.chemin }, 'L\'identifiant ' + v + ' n\'est pas projeté dans le user namespace de l\'acteur.'); return { ok: false, errno: 'EINVAL', diagnostic: d, etapes: [] }; }
        b[k] = String(h);
      }
      return opererCoeur(sys, cred, op, b);
    }
    return opererCoeur(sys, cred, op, a);
  };
  RES.userns.versDehors = versDehors;

  /* ---- I.8 Catalogue des diagnostics (programme §2.5, §2.6, §2.8) ---- */
  var DIAG_RES = {
    MEM_OOM_CIBLE: { type: 'oom-cible', categorie: 'memoire', titre: 'La victime de l\'OOM n\'est pas celle prévue',
      indices: ['Regarde {pid} et les autres candidats de l\'OOM.', 'L\'OOM killer choisit le score de badness le plus élevé : pages résidentes, swap et tables de pages, puis l\'ajustement oom_score_adj ; ce n\'est pas forcément le processus qui demandait la mémoire.', 'Parmi les processus que l\'OOM pouvait choisir, lequel occupe le plus de mémoire une fois l\'ajustement compté ?'] },
    MEM_OOM_SCORE_ADJ: { type: 'oom-score-adj', categorie: 'memoire', titre: 'oom_score_adj protège ou expose le mauvais processus',
      indices: ['Regarde l\'ajustement oom_score_adj de {pid}.', 'oom_score_adj ajoute ou retire une part de la mémoire totale au score ; la valeur la plus basse exclut le processus, et si tous sont exclus il ne reste aucune victime.', 'Quel processus doit survivre, lequel peut être sacrifié, et dans quel sens faut-il pousser l\'ajustement de chacun ?'] },
    MEM_OOM_PORTEE: { type: 'oom-portee', categorie: 'memoire', titre: 'OOM du cgroup ou OOM du système',
      indices: ['Regarde la ligne « constraint » du message de l\'OOM, et {cgroup}.', 'Un OOM provoqué par memory.max ne regarde que les processus du cgroup (CONSTRAINT_MEMCG) ; un OOM du système (CONSTRAINT_NONE) choisit parmi tous les processus.', 'La limite atteinte était-elle celle d\'un cgroup ou la mémoire de la machine entière ?'] },
    MEM_OOM_SYSTEME: { type: 'oom-portee', categorie: 'memoire', titre: 'OOM du système entier',
      indices: ['Regarde la mémoire de toute la machine, et {cgroup}, qui a grossi.', 'Sans limite de cgroup, une charge qui grandit épuise la RAM et le swap de toute la machine : l\'OOM du système peut alors tuer n\'importe quel processus.', 'Où poser une limite pour que le débordement reste confiné au service qui grossit ?'] },
    CG_OOM_POLICY: { type: 'oom-portee', categorie: 'cgroups', titre: 'systemd a arrêté toute l\'unité après l\'OOM',
      indices: ['Regarde ce que systemd a fait de {cgroup} après l\'OOM.', 'Le noyau ne tue qu\'un processus, mais systemd applique ensuite la politique OOMPolicy= de l\'unité : par défaut, il arrête toute l\'unité et la marque en échec.', 'Quelle politique de l\'unité laisserait vivre les autres processus après la mort de la victime ?'] },
    MEM_OVERCOMMIT: { type: 'overcommit', categorie: 'memoire', titre: 'L\'allocation dépend du mode de surengagement',
      indices: ['Regarde le réglage {cle} et l\'allocation de {pid}.', 'Le mode heuristique refuse seulement une demande plus grande que RAM et swap réunis ; le mode strict compare la mémoire engagée à CommitLimit, calculée avec overcommit_ratio ; le mode « toujours » accepte tout.', 'Avec ce mode et ce ratio, quelle est la limite d\'engagement, et la demande la dépasse-t-elle ?'] },
    MEM_CACHE_RECUPERABLE: { type: 'cache-pas-utilise', categorie: 'memoire', titre: 'Le cache de pages est récupérable',
      indices: ['Regarde la part de cache dans {cgroup} (ou dans buff/cache).', 'Le cache de pages est compté dans l\'occupation, mais le noyau le récupère avant tout OOM : il ne manque pas de mémoire tant qu\'il en reste.', 'Une fois le cache retiré, que reste-t-il vraiment d\'occupé, et faut-il changer quelque chose ?'] },
    MEM_HIGH_VS_MAX: { type: 'memory-high-vs-max', categorie: 'memoire', titre: 'Seuil de freinage et limite dure confondus',
      indices: ['Regarde les seuils mémoire de {cgroup}.', 'memory.high freine et réclame sans jamais tuer ; memory.max est une limite dure qui déclenche l\'OOM du cgroup quand rien n\'est récupérable.', 'Lequel des deux seuils doit contenir ce débordement, et lequel doit rester en dernier recours ?'] },
    MEM_CGROUP_LIMITE: { type: 'cgroup-limite', categorie: 'memoire', titre: 'Limite mémoire du cgroup trop basse pour la charge',
      indices: ['Regarde {fichier} de {cgroup}.', 'Quand l\'anonyme et la shmem du cgroup atteignent memory.max sans cache à récupérer ni swap permis, l\'OOM du cgroup tue un de ses processus.', 'Combien la charge occupe-t-elle vraiment, cache retiré, et la limite laisse-t-elle cette place ?'] },
    MEM_TMPFS: { type: 'tmpfs-memoire', categorie: 'memoire', titre: 'Le tmpfs occupe de la mémoire non récupérable',
      indices: ['Regarde le tmpfs monté sur {point}.', 'Les fichiers d\'un tmpfs vivent en mémoire (shmem) : sans swap, le noyau ne peut pas les récupérer comme du cache, et MemAvailable ne les compte pas.', 'Que contient ce tmpfs, et quelle taille lui faut-il vraiment ?'] },
    MEM_SWAP: { type: 'swap-confusion', categorie: 'memoire', titre: 'Le swap ne se comporte pas comme prévu',
      indices: ['Regarde le swap de la machine et {fichier} de {cgroup}.', 'Le swap ne sert que s\'il existe, si vm.swappiness n\'est pas nul et si memory.swap.max du cgroup le permet ; du swap occupé n\'est pas un problème en soi, des échanges continus en sont un.', 'Le cgroup avait-il le droit d\'échanger, et la machine avait-elle de quoi ?'] },
    MEM_DISPONIBLE: { type: 'cgroup-limite', categorie: 'memoire', titre: 'Mémoire disponible insuffisante',
      indices: ['Regarde la colonne available de free, et le plus gros consommateur, {cgroup}.', 'available estime ce qui peut être alloué sans échanger : la mémoire libre plus le cache récupérable ; l\'anonyme et la shmem n\'y entrent pas.', 'Quelle charge occupe la mémoire qui manque, et comment la contenir ?'] },
    CG_CPU_BRIDAGE: { type: 'cpu-bridage', categorie: 'cgroups', titre: 'Bridage par cpu.max',
      indices: ['Regarde {fichier} et cpu.stat de {cgroup}.', 'cpu.max donne un quota de temps CPU par période ; dès qu\'il est épuisé, les tâches du cgroup attendent la période suivante (nr_throttled), même si la moyenne reste sous le quota.', 'Pendant une période chargée, combien de temps CPU le cgroup demande-t-il, et le quota le couvre-t-il ?'] },
    CG_CPU_WEIGHT_VS_MAX: { type: 'cpu-weight-vs-max', categorie: 'cgroups', titre: 'Part relative et plafond confondus',
      indices: ['Regarde cpu.weight et cpu.max de {cgroup}.', 'cpu.weight ne joue que lorsque plusieurs cgroups se disputent les CPU, sans jamais plafonner ; cpu.max plafonne toujours, même sur une machine au repos.', 'Ce que tu veux obtenir est-il un partage sous contention ou un plafond absolu ?'] },
    CG_CPU_CALCUL: { type: 'unite-mesure', categorie: 'calcul', titre: 'Conversion de cpu.max fausse',
      indices: ['Regarde le champ {id}.', 'cpu.max s\'écrit « quota période » en microsecondes ; le nombre de CPU est le quota divisé par la période, et un quota égal à la période vaut un CPU entier.', 'Quelle fraction de la période le quota représente-t-il, et combien de CPU cela fait-il ?'] },
    CG_PIDS_MAX: { type: 'pids-max', categorie: 'cgroups', titre: 'fork refusé par pids.max',
      indices: ['Regarde {fichier} et pids.events de {cgroup}.', 'Chaque tâche compte dans pids.current, les fils d\'exécution comme les processus ; au-delà de pids.max, fork et clone échouent et pids.events compte les refus.', 'Combien de tâches la charge crée-t-elle vraiment, et pourquoi ne finissent-elles pas ?'] },
    CG_IO_LIMITE: { type: 'io-limite', categorie: 'cgroups', titre: 'Débit plafonné par io.max',
      indices: ['Regarde {fichier} de {cgroup}.', 'io.max plafonne le débit (octets ou opérations par seconde) d\'un cgroup sur un périphérique désigné par majeur:mineur.', 'Le plafond porte-t-il sur le bon périphérique et le bon sens (lecture ou écriture), et laisse-t-il passer le débit voulu ?'] },
    CG_CONTROLEUR_NON_ACTIVE: { type: 'controleur-non-active', categorie: 'cgroups', titre: 'Contrôleur non activé pour ce cgroup',
      indices: ['Regarde cgroup.subtree_control du parent de {cgroup}.', 'Le fichier d\'une limite n\'existe dans un cgroup que si le parent a activé le contrôleur pour ses enfants (cgroup.subtree_control), et ainsi de suite jusqu\'à la racine.', 'Quel contrôleur manque, et à quel niveau de l\'arbre faut-il l\'activer ?'] },
    CG_PROCESSUS_INTERNE: { type: 'processus-interne', categorie: 'cgroups', titre: 'Processus dans un nœud intérieur',
      indices: ['Regarde cgroup.procs de {cgroup}.', 'Un cgroup qui distribue des contrôleurs à ses enfants ne peut pas contenir lui-même de processus (règle « pas de processus internes ») : l\'activation est refusée tant qu\'il en a.', 'Où déplacer les processus de ce nœud pour qu\'il puisse distribuer ses contrôleurs ?'] },
    CG_VALEUR: { type: 'cgroup-limite', categorie: 'cgroups', titre: 'Valeur d\'interface inattendue',
      indices: ['Regarde {fichier} de {cgroup}.', 'Chaque fichier d\'interface reflète l\'état du cgroup : limite écrite, compteur ou contrôleurs actifs.', 'Qu\'est-ce qui, dans la configuration, produit la valeur lue ici ?'] },
    NS_PID: { type: 'namespace-pid', categorie: 'namespaces', titre: 'PID vu depuis un autre namespace',
      indices: ['Regarde {pid} et le namespace depuis lequel on le regarde.', 'Un processus a un PID dans son namespace PID et un autre dans chaque namespace ancêtre ; le premier processus d\'un nouveau namespace y porte le numéro 1.', 'Depuis quel namespace la question regarde-t-elle ce processus ?'] },
    NS_MANQUANT: { type: 'namespace-manquant', categorie: 'namespaces', titre: 'Namespace hérité du parent au lieu d\'un nouveau',
      indices: ['Regarde le champ {id} et les options de création du processus.', 'Un namespace que la commande ne demande pas reste celui du parent ; certaines options en impliquent une autre (--mount-proc implique un namespace de montage, -r un user namespace).', 'Quelles options de la commande créent ce namespace-là ?'] },
    NS_USER_MAPPAGE: { type: 'user-namespace', categorie: 'namespaces', titre: 'Correspondance d\'UID absente ou fausse',
      indices: ['Regarde la correspondance d\'UID de {acteur}.', 'Dans un user namespace, un UID de l\'hôte sans correspondance apparaît comme l\'utilisateur de débordement, nobody ; un processus sans privilège ne peut projeter que son propre UID, et ses capabilities ne valent que sur les fichiers dont le propriétaire est projeté.', 'Quel UID de l\'hôte doit apparaître sous quel UID dans le namespace, et l\'acteur a-t-il le droit d\'écrire cette ligne ?'] },
    NS_PROPAGATION: { type: 'mount-propagation', categorie: 'namespaces', titre: 'Propagation des montages',
      indices: ['Regarde le champ {id} et la propagation du montage.', 'Un namespace de montage copie les montages ; ensuite, private ne propage rien, slave reçoit de l\'hôte sans renvoyer, shared propage dans les deux sens ; unshare rend tout privé par défaut.', 'Dans quel sens le montage doit-il voyager, et quelle propagation le permet ?'] },
    PERF_LOAD_D: { type: 'load-d-state', categorie: 'performance', titre: 'La charge vient de tâches en D',
      indices: ['Regarde l\'état D dans ps, et la colonne b de vmstat pour les attentes d\'E/S.', 'Sous Linux, le load average compte les tâches exécutables (R) et celles en sommeil ininterruptible (D) : une charge haute avec des CPU au repos vient d\'attentes, souvent disque.', 'Sur quoi ces tâches en D attendent-elles ?'] },
    PERF_LOAD_R: { type: 'saturation-vs-utilisation', categorie: 'performance', titre: 'La charge vient de tâches exécutables',
      indices: ['Regarde la colonne r de vmstat et %CPU dans top.', 'Une charge supérieure au nombre de CPU, avec des CPU pleins, signale une saturation : des tâches attendent leur tour.', 'Quel processus demande le CPU, et faut-il le plafonner ou en partager l\'accès ?'] },
    PERF_LOAD_PAR_CPU: { type: 'load-par-cpu', categorie: 'calcul', titre: 'Charge non rapportée au nombre de CPU',
      indices: ['Regarde le champ {id}.', 'Une même charge n\'a pas le même sens sur 1 ou sur 32 CPU : on la divise par le nombre de CPU pour juger la saturation.', 'Combien de CPU a cette machine, et que vaut la charge par CPU ?'] },
    PERF_LOAD_CALCUL: { type: 'load-par-cpu', categorie: 'calcul', titre: 'Moyenne de charge fausse',
      indices: ['Regarde le champ {id}.', 'Le load average est une moyenne exponentielle mise à jour toutes les 5 s : sur 1 minute, une charge constante n\'est atteinte qu\'aux deux tiers environ au bout d\'une minute.', 'Combien de tâches R ou D sont actives, depuis combien de temps, et sur quelle fenêtre ?'] },
    PERF_STEAL: { type: 'steal', categorie: 'performance', titre: 'Temps volé par l\'hyperviseur',
      indices: ['Regarde la colonne st de top ou de vmstat.', 'Le temps volé (steal) est du temps où la VM voulait un CPU que l\'hyperviseur donnait à une autre : la lenteur ne vient pas de la machine elle-même.', 'Que montre st, et qui peut agir sur cette ressource ?'] },
    PERF_UTIL_TROMPEUR: { type: 'util-trompeur', categorie: 'performance', titre: '%util au maximum n\'est pas une saturation',
      indices: ['Regarde la colonne %util de iostat, puis aqu-sz et les attentes.', '%util est la part du temps où au moins une requête était en cours ; un périphérique qui sert des requêtes en parallèle peut être occupé en permanence sans être saturé.', 'Quelle colonne montre vraiment une file qui s\'allonge ?'] },
    PERF_USE: { type: 'saturation-vs-utilisation', categorie: 'performance', titre: 'Utilisation et saturation confondues',
      indices: ['Regarde la cellule {id} du tableau USE.', 'L\'utilisation dit quelle part du temps la ressource est occupée ; la saturation dit combien de travail attend en plus ; les erreurs se comptent à part.', 'La valeur lue mesure-t-elle une occupation ou une file d\'attente ?'] },
    PERF_UNITE: { type: 'unite-mesure', categorie: 'calcul', titre: 'Unité confondue',
      indices: ['Regarde le champ {id}.', 'Les outils mélangent les unités : kB de /proc/meminfo (Kio), Mi de free -h, octets de memory.current, microsecondes de cpu.stat.', 'Dans quelle unité la valeur est-elle donnée, et dans laquelle la réponse est-elle attendue ?'] }
  };

  /* ---- I.9 Questions de calcul ---- */
  function tolerance(champ, def) { return champ && champ.tolerance !== undefined ? +champ.tolerance : def; }
  var USE_MESURES = { '%util': 'utilisation', '%CPU': 'utilisation', 'us+sy': 'utilisation', 'memory.current': 'utilisation', 'r>nproc': 'saturation', 'vmstat r': 'saturation', 'aqu-sz': 'saturation', 'si/so': 'saturation', 'psi some': 'saturation', 'nr_throttled': 'saturation', 'memory.events high': 'saturation', 'pids.events max': 'erreurs', 'oom_kill': 'erreurs', 'I/O error': 'erreurs', 'drops': 'erreurs' };
  var COL_CODE = { st: 'PERF_STEAL', wa: 'PERF_LOAD_D', b: 'PERF_LOAD_D', r: 'PERF_LOAD_R', '%util': 'PERF_UTIL_TROMPEUR', 'aqu-sz': 'PERF_UTIL_TROMPEUR', us: 'PERF_USE', id: 'PERF_USE' };
  function disque(S, p) { var d = majMin(p || 'vda'); return S.io[d] || { lecture: 0, ecriture: 0 }; }
  function utilDisque(S, p) { var io = disque(S, p), r = (io.lecture + io.ecriture) / 1024 / 4, lat = S.latence || 1; return Math.round(Math.min(100, r * lat / 10) * 100) / 100; }
  function aquDisque(S, p) { var io = disque(S, p), r = (io.lecture + io.ecriture) / 1024 / 4, lat = S.latence || 1; return Math.round(r * lat / 1000 * 100) / 100; }
  var PORTEE_MOT = { cgroup: 'locale', systeme: 'globale' };
  function motPortee(v) { v = String(v === undefined ? '' : v).toLowerCase(); return { cgroup: 'locale', memcg: 'locale', systeme: 'globale', 'système': 'globale' }[v] || v; }
  var QUESTIONS_RES = {
    /* Charge par CPU (programme §3.1) : nombre décimal à 0,05 près. */
    'charge-par-cpu': function (e) { return { valeur: +e.load / +e.cpus, saisie: 'nombre', tolerance: 0.05, code: 'PERF_LOAD_PAR_CPU', brut: +e.load }; },
    'cpu-max': function (e) { var c = lireCpuMax(e.ligne); return { valeur: c && c.quota !== Infinity ? c.quota / c.periode : 'max', saisie: 'nombre', tolerance: 0.005, code: 'CG_CPU_CALCUL' }; },
    'cpu-quota': function (e) { var c = lireCpuMax(String(e.pourcentage).replace(/%?$/, '%')); if (e.periode) c.periode = +e.periode; return { valeur: texteCpuMax(c), saisie: 'texte', code: 'CG_CPU_CALCUL', cpuMax: true }; },
    'commit-limit': function (e) { return { valeur: commitLimitKo(Math.floor(octets(e.ram) / 1024), Math.floor(octets(e.swap || 0) / 1024), e.ratio !== undefined ? +e.ratio : 50, e.kbytes ? +e.kbytes : 0), saisie: 'nombre', tolerance: 4, code: 'MEM_OVERCOMMIT', unites: true }; },
    'oom-badness': function (e) {
      var p = e.processus || e;
      var tot = e.total !== undefined ? pagesDe(octets(e.total)) : 0;
      var b = badnessBrut(octets(p.rss), octets(p.swap || 0), octets(p.tables || 0), e.oom_score_adj !== undefined ? +e.oom_score_adj : +(p.oom_score_adj || 0), tot);
      return { valeur: b === null ? 'exclu' : b, saisie: 'nombre', code: 'MEM_OOM_CIBLE', sansAdj: badnessBrut(octets(p.rss), octets(p.swap || 0), octets(p.tables || 0), 0, tot) };
    },
    'oom-score': function (e) {
      var p = e.processus || e, tot = pagesDe(octets(e.total));
      return { valeur: oomScore(badnessBrut(octets(p.rss), octets(p.swap || 0), octets(p.tables || 0), +(e.oom_score_adj !== undefined ? e.oom_score_adj : p.oom_score_adj || 0), tot), tot), saisie: 'nombre', code: 'MEM_OOM_CIBLE' };
    },
    'oom-victime': function (e) {
      var tot = pagesDe(octets(e.total)), best = null, bp = null;
      arr(e.processus).slice().sort(function (a, b) { return a.pid - b.pid; }).forEach(function (p) { var b = badnessBrut(octets(p.rss), octets(p.swap || 0), octets(p.tables || 0), +(p.oom_score_adj || 0), tot); if (b !== null && (bp === null || b >= bp)) { best = p; bp = b; } });
      var adjDecisif = best && arr(e.processus).some(function (p) { return p !== best && pagesDe(octets(p.rss)) + pagesDe(octets(p.swap || 0)) > pagesDe(octets(best.rss)) + pagesDe(octets(best.swap || 0)); });
      return { valeur: best ? best.pid : 'aucune', saisie: 'nombre', code: adjDecisif ? 'MEM_OOM_SCORE_ADJ' : 'MEM_OOM_CIBLE', pid: best ? best.pid : undefined };
    },
    'load-moyenne': function (e) {
      var av = loadApres(e.phases, e.depart);
      var i = { 1: 0, 5: 1, 15: 2 }[String(e.fenetre || 1)];
      return { valeur: +loadTexte(av[i]), saisie: 'nombre', tolerance: 0.05, code: 'PERF_LOAD_CALCUL' };
    },
    'ns-isole': function (e) {
      var ns = NOMS_NS[String(e.ns || e.namespace || '').toLowerCase()] || e.ns;
      var demandes = e.commande !== undefined ? nsUnshare(e.commande) : {};
      arr(e.namespaces).forEach(function (n) { demandes[NOMS_NS[n] || n] = true; });
      if (isObj(e.lsns)) { var a = e.lsns.processus || {}, h = e.lsns.hote || {}; if (a[ns] !== undefined && h[ns] !== undefined) demandes[ns] = String(a[ns]) !== String(h[ns]); }
      return { valeur: demandes[ns] ? 'isole' : 'partage', saisie: 'choix', code: 'NS_MANQUANT', choix: ['isole', 'partage'] };
    },
    'userns-uid': function (e) { return { valeur: versDedans(e.uid_map, +e.uid), saisie: 'nombre', code: 'NS_USER_MAPPAGE' }; },
    'userns-acces': function (e) {
      var sys = FS.construire(e.systeme || {});
      var c = FS.cred(sys, { id: e.acteur || 'acteur', utilisateur: e.utilisateur || e.acteur || 'alice', capabilities: e.root_ns === false ? [] : 'all', userns: { uid_map: arr(e.uid_map), gid_map: arr(e.gid_map) } });
      var r = FS.operer(sys, c, e.op || 'lire', { chemin: e.chemin, texte: 'x', creer: true });
      return { valeur: r.ok ? 'ok' : r.errno, saisie: 'errno', code: 'NS_USER_MAPPAGE' };
    },
    /* pid_namespaces(7) : un processus a un PID dans son namespace et dans chacun des
     * ancêtres ; entree.pids liste ses PID du namespace racine au plus profond. */
    'ns-pid': function (e) { var l = arr(e.pids).map(Number), i = e.niveau !== undefined ? +e.niveau : (e.depuis === 'hote' ? 0 : l.length - 1); return { valeur: l[Math.max(0, Math.min(l.length - 1, i))], saisie: 'nombre', code: 'NS_PID' }; },
    /* pid_namespaces(7) : le « init » d'un namespace ne reçoit, d'un membre du même namespace,
     * que les signaux pour lesquels il a posé un gestionnaire ; depuis un namespace ancêtre,
     * SIGKILL et SIGSTOP sont toujours délivrés, les autres seulement avec un gestionnaire. */
    'ns-signal': function (e) {
      var sig = String(e.signal || 'SIGTERM').toUpperCase().replace(/^(?!SIG)/, 'SIG'), pid1 = e.pid1 !== false;
      /* SIGKILL et SIGSTOP n'ont jamais de gestionnaire (sigaction(2)) : de l'intérieur, l'init
       * les ignore toujours (sig_task_ignored, kernel/signal.c). */
      var forces = sig === 'SIGKILL' || sig === 'SIGSTOP';
      var ok = !pid1 || (e.depuis === 'parent' && forces) || (!!e.gestionnaire && !forces);
      return { valeur: ok ? 'delivre' : 'ignore', saisie: 'choix', code: 'NS_PID', choix: ['delivre', 'ignore'] };
    },
    /* Méthode USE (Brendan Gregg) : une mesure relève de l'utilisation (part du temps occupé),
     * de la saturation (travail en attente) ou des erreurs. */
    'use-cellule': function (e) { return { valeur: USE_MESURES[String(e.mesure)] || 'inconnue', saisie: 'choix', code: 'PERF_USE', choix: ['utilisation', 'saturation', 'erreurs'] }; },
    /* Lecture d'une colonne d'un outil sur la machine de départ (top, vmstat, iostat). */
    'res-sortie': function (e, ctx) {
      var S = simDepart(ctx), col = String(e.colonne), c = cpuPourcents(S);
      var v = { st: Math.round(c.st * 10) / 10, wa: Math.round(c.wa * 10) / 10, id: Math.round(c.id * 10) / 10, us: Math.round(c.us * 10) / 10, r: Math.round(S.R), b: S.Dio, '%util': utilDisque(S, e.periph), 'aqu-sz': aquDisque(S, e.periph) }[col];
      return { valeur: v, saisie: 'nombre', tolerance: col === '%util' || col === 'aqu-sz' ? 0.5 : 0.5, code: COL_CODE[col] || 'PERF_USE' };
    },
    'propagation': function (e) { return { valeur: propagationVisible(e.hote, e.unshare || e.propagation, e.sens || 'hote-vers-ns') ? 'visible' : 'invisible', saisie: 'choix', code: 'NS_PROPAGATION', choix: ['visible', 'invisible'] }; },
    /* Prédictions sur la simulation de départ de l'exercice (comme proc-* pour une frise). */
    'res-victime': function (e, ctx) { var S = simDepart(ctx); var o = S.ooms.filter(function (x) { return x.victime !== null && (!e.cgroup || x.cgroup === normCg(e.cgroup)); })[+(e.rang || 1) - 1]; return { valeur: o ? o.victime : 'aucune', saisie: 'nombre', code: o && o.candidats.some(function (c) { return c.adj; }) ? 'MEM_OOM_SCORE_ADJ' : 'MEM_OOM_CIBLE', pid: o ? o.victime : undefined }; },
    /* Portée : « locale » (OOM d'un cgroup, CONSTRAINT_MEMCG), « globale » (OOM du système,
     * CONSTRAINT_NONE) ou « aucune ». */
    'res-portee': function (e, ctx) { var S = simDepart(ctx); var o = S.ooms[0]; return { valeur: o ? PORTEE_MOT[o.portee] : 'aucune', saisie: 'choix', code: o ? 'MEM_OOM_PORTEE' : 'MEM_CACHE_RECUPERABLE', choix: ['locale', 'globale', 'aucune'], cgroup: o ? o.cgroup : undefined }; },
    'res-evenement': function (e, ctx) {
      var S = simDepart(ctx), c = normCg(e.cgroup), k = e.champ || 'oom_kill', n = S.M.cg[c];
      var v = !n ? null : k === 'nr_throttled' ? Math.round(n.cpuStat.nr_throttled) : k === 'pids.max' || k === 'pids' ? n.pidsEv : (e.local ? n.ev[k] : evHier(S, c, k));
      return { valeur: v, saisie: 'nombre', code: k === 'nr_throttled' ? 'CG_CPU_BRIDAGE' : /^pids/.test(k) ? 'CG_PIDS_MAX' : k === 'high' ? 'MEM_HIGH_VS_MAX' : 'MEM_OOM_PORTEE', cgroup: c, fichier: k === 'nr_throttled' ? 'cpu.stat' : /^pids/.test(k) ? 'pids.events' : 'memory.events' };
    },
    'res-survit': function (e, ctx) { var S = simDepart(ctx), p = S.procs.find(function (x) { return x.pid === +e.pid; }); return { valeur: !!(p && p.vivant), saisie: 'ouinon', code: p && p.fin ? codeMort(S, p) : 'MEM_CACHE_RECUPERABLE', pid: +e.pid }; },
    'res-allocation': function (e, ctx) { var S = simDepart(ctx), p = S.procs.find(function (x) { return x.pid === +e.pid; }); return { valeur: p && p.allocation ? (p.allocation.ok ? 'reussit' : 'echoue') : 'reussit', saisie: 'choix', code: 'MEM_OVERCOMMIT', choix: ['reussit', 'echoue'], pid: +e.pid }; },
    'res-bridage': function (e, ctx) { var S = simDepart(ctx), n = S.M.cg[normCg(e.cgroup)]; return { valeur: !!(n && n.cpuStat.nr_throttled > 0), saisie: 'ouinon', code: 'CG_CPU_BRIDAGE', cgroup: normCg(e.cgroup) }; },
    'res-disponible': function (e, ctx) { var S = simDepart(ctx), m = memoire(S); return { valeur: Math.floor(m.disponible / MIO), saisie: 'nombre', tolerance: Math.max(8, Math.floor(m.disponible / MIO * 0.05)), code: 'MEM_CACHE_RECUPERABLE', unites: true }; },
    'res-charge': function (e, ctx) { var S = simDepart(ctx); var i = { 1: 0, 5: 1, 15: 2 }[String(e.fenetre || 1)]; return { valeur: +loadTexte(S.load[i]), saisie: 'nombre', tolerance: 0.05, code: S.D > S.R ? 'PERF_LOAD_D' : 'PERF_LOAD_CALCUL' }; },
    'res-valeur': function (e, ctx) { var S = simDepart(ctx), r = fichierCg(S, normCg(e.cgroup), e.fichier); return { valeur: r.erreur ? 'absent' : r.lignes.join('\n'), saisie: 'texte', code: r.absent ? 'CG_CONTROLEUR_NON_ACTIVE' : 'CG_VALEUR', cgroup: normCg(e.cgroup), fichier: e.fichier }; }
  };
  function simDepart(ctx) {
    if (!ctx.resDepart) ctx.resDepart = simuler(defDe(ctx.ex || {}));
    return ctx.resDepart;
  }
  function codeMort(S, p) {
    var c = p.fin.cause;
    if (c === 'arret-unite') return 'CG_OOM_POLICY';
    if (c === 'oom-systeme') return p.adj > 0 ? 'MEM_OOM_SCORE_ADJ' : 'MEM_OOM_SYSTEME';
    if (c === 'oom-cgroup' || c === 'oom-groupe') return 'MEM_CGROUP_LIMITE';
    return 'MEM_OOM_CIBLE';
  }
  /* Vérification d'un champ des questions de ce sous-système : tolérance numérique, unités
   * (une réponse décalée d'un facteur 1024 désigne la confusion d'unité), code de la notion.
   * Calc.verifier est complété pour ces questions seulement. */
  var verifierCoeur = Calc.verifier;
  Calc.verifier = function (champ, reponse, ctx) {
    if (!champ || !has(QUESTIONS_RES, champ.question)) return verifierCoeur(champ, reponse, ctx);
    ctx = ctx || {};
    if (reponse === undefined || reponse === null || trim(reponse) === '') return { ok: false, vide: true, diagnostic: diag('CALC_VIDE', { genre: 'champ', id: champ.id }, 'Le champ ' + champ.id + ' est vide.') };
    var att = QUESTIONS_RES[champ.question](champ.entree || {}, ctx);
    var cst = 'La réponse du champ ' + champ.id + ' ne correspond pas à ce que fait le système.';
    /* Le lieu désigne le champ et ce que l'énoncé nomme déjà (jamais la réponse attendue : un PID
     * de victime n'y figure pas). */
    var ou = { genre: 'champ', id: champ.id, pid: (champ.entree || {}).pid, chemin: att.cgroup, fichier: att.fichier };
    var code = champ.code_erreur || att.code || 'CALC_FAUX';
    function faux(c) { return { ok: false, diagnostic: diag(c || code, ou, cst) }; }
    if (att.saisie === 'ouinon') {
      var s = trim(reponse).toLowerCase(), b = reponse === true || ['oui', 'o', 'yes', 'vrai', 'true'].indexOf(s) >= 0 ? true : reponse === false || ['non', 'n', 'no', 'faux', 'false'].indexOf(s) >= 0 ? false : null;
      if (b === null) return { ok: false, diagnostic: diag('CALC_SYNTAXE', { genre: 'champ', id: champ.id }, cst) };
      return b === att.valeur ? { ok: true } : faux();
    }
    if (att.saisie === 'nombre' && typeof att.valeur === 'number') {
      var x = parseFloat(String(reponse).replace(',', '.').replace(/\s/g, ''));
      if (isNaN(x)) return { ok: false, diagnostic: diag('CALC_SYNTAXE', { genre: 'champ', id: champ.id }, cst) };
      var tol = tolerance(champ, att.tolerance || 0);
      if (Math.abs(x - att.valeur) <= tol + 1e-9) return { ok: true };
      if (att.unites && att.valeur && [1024, 1 / 1024, 1000, 1 / 1000, 1048576, 1 / 1048576].some(function (f) { return Math.abs(x - att.valeur * f) <= Math.max(tol * Math.max(1, f), Math.abs(att.valeur * f) * 0.01); })) return faux('PERF_UNITE');
      if (champ.question === 'charge-par-cpu' && Math.abs(x - att.brut) <= 0.05) return faux('PERF_LOAD_PAR_CPU');
      if (champ.question === 'oom-badness' && att.sansAdj !== null && Math.abs(x - att.sansAdj) < 1) return faux('MEM_OOM_SCORE_ADJ');
      return faux();
    }
    var canon = function (v) { return trim(v).toLowerCase().replace(/\s+/g, ' ').replace(/[ée]/g, 'e').replace(/^partagé$/, 'partage').replace(/^isolé$/, 'isole'); };
    var d = canon(reponse), a = canon(att.valeur);
    if (att.saisie === 'errno') { d = d.toUpperCase(); a = String(att.valeur).toUpperCase(); if (d === 'OUI' || d === '0' || d === 'OK') d = 'OK'; }
    if (att.cpuMax) { var lr = lireCpuMax(reponse); d = lr ? texteCpuMax(lr) : d; }
    return d === a ? { ok: true } : faux();
  };

  /* ---- I.10 Exercice « ressources » : définition, modifications, simulation ---- */
  /* Définition simulée d'un exercice (ou d'une machine de panne : machine.ressources). */
  function defDe(ex) {
    if (ex && ex.ressources) return clone(ex.ressources);
    var d = {};
    ['machine', 'sysctl', 'tmpfs', 'cgroups', 'processus', 'duree', 'load_initial', 'horloge', 'arretes'].forEach(function (k) { if (ex[k] !== undefined) d[k] = clone(ex[k]); });
    return d;
  }
  RES.definition = defDe;
  function cgDef(d, c) {
    c = normCg(c);
    d.cgroups = arr(d.cgroups);
    var x = d.cgroups.find(function (g) { return normCg(g.chemin) === c; });
    if (!x) { x = { chemin: c }; d.cgroups.push(x); }
    return x;
  }
  function permisRes(ex, cible, champ) {
    return arr(ex.modifiable).some(function (r) {
      if (!isObj(r) || r.cible === undefined) return false;
      var rc = String(r.cible); if (/^cgroup:/.test(rc)) rc = 'cgroup:' + normCg(rc.slice(7));
      if (rc !== cible) return false;
      if (r.champs === undefined) return true;
      var ch = arr(r.champs).map(function (x) { return EQUIV_SD[x] || x; });
      return ch.indexOf(EQUIV_SD[champ] || champ) >= 0;
    });
  }
  /* Applique { "cgroup:<chemin>": { memory.max, MemoryMax, … }, "processus:<pid>": {
   * oom_score_adj, cgroup, arrete }, "sysctl": { clé: valeur }, "machine": { swap }, "tmpfs:<point>":
   * { taille, utilise } } à la définition, après contrôle contre « modifiable ». */
  function appliquerModifs(ex, d, mods, sansControle) {
    var cibles = Object.keys(mods).filter(function (k) { return k !== 'commandes'; });
    for (var i = 0; i < cibles.length; i++) {
      var cible = cibles[i], vals = mods[cible];
      if (!isObj(vals)) return diag('EX_FORME', { genre: 'champ', id: cible }, 'Modification mal formée pour ' + cible + '.');
      var nc = /^cgroup:/.test(cible) ? 'cgroup:' + normCg(cible.slice(7)) : cible;
      var ks = Object.keys(vals);
      for (var k = 0; k < ks.length; k++) {
        var ch = ks[k], v = vals[ch];
        if (!sansControle && !permisRes(ex, nc, ch)) return interdit(nc + '.' + ch, 'Dans cet exercice, ' + ch + ' de ' + nc.replace(/^cgroup:/, '') + ' ne se modifie pas.');
        var m = /^(cgroup|processus|tmpfs):(.*)$/.exec(nc);
        if (m && m[1] === 'cgroup') cgDef(d, m[2])[ch] = v;
        else if (m && m[1] === 'processus') {
          var p = arr(d.processus).find(function (x) { return +x.pid === +m[2]; });
          if (!p) return diag('PROC_ABSENT', { genre: 'processus', pid: +m[2] }, 'Processus inconnu : ' + m[2]);
          if (ch === 'arrete') { if (v) d.arretes = arr(d.arretes).concat([+m[2]]); }
          else p[ch] = v;
        } else if (m && m[1] === 'tmpfs') {
          var t = arr(d.tmpfs).find(function (x) { return x.point === m[2]; });
          if (!t) return diag('EX_FORME', { genre: 'montage', point: m[2] }, 'tmpfs inconnu : ' + m[2]);
          t[ch] = v;
        } else if (nc === 'sysctl') { d.sysctl = d.sysctl || {}; d.sysctl[ch] = v; }
        else if (nc === 'machine') { d.machine = d.machine || {}; d.machine[ch] = v; }
        else return diag('EX_FORME', { genre: 'champ', id: nc }, 'Cible inconnue : ' + nc);
      }
    }
    return null;
  }
  /* Commandes équivalentes : « echo V > /sys/fs/cgroup/<chemin>/<fichier> », « echo V >
   * /proc/<pid>/oom_score_adj », « sysctl -w clé=valeur », « systemctl set-property <unité>
   * Clé=valeur… », « kill <pid> ». Traduites en modifications, contrôlées comme elles. */
  function traduireCommande(d, ligne) {
    var l = trim(ligne).replace(/^sudo\s+/, '');
    var e = /^echo\s+(?:-n\s+)?["']?([^"'>]*?)["']?\s*>\s*(\S+)$/.exec(l);
    if (e) {
      var v = trim(e[1]), cible = e[2];
      var mp = /^\/proc\/(\d+)\/oom_score_adj$/.exec(cible);
      if (mp) return { 'processus:': mp[1], champ: 'oom_score_adj', valeur: +v };
      var mc = /^\/sys\/fs\/cgroup\/(.*)\/([a-z_.]+)$/.exec(cible) || /^\/sys\/fs\/cgroup\/([a-z_.]+)$/.exec(cible) && [null, '', cible.split('/').pop()];
      if (mc) {
        if (mc[2] === 'cgroup.subtree_control') {
          var x = arr(d.cgroups).find(function (g) { return normCg(g.chemin) === normCg(mc[1]); }) || {};
          var cur = arr(x.subtree_control);
          v.split(/\s+/).forEach(function (t) { var n = t.replace(/^[+-]/, ''); if (/^-/.test(t)) cur = cur.filter(function (y) { return y !== n; }); else if (cur.indexOf(n) < 0) cur = cur.concat([n]); });
          return { cgroup: normCg(mc[1]), champ: 'subtree_control', valeur: cur, brut: v };
        }
        if (mc[2] === 'cgroup.procs') return { deplacer: +v, cgroup: normCg(mc[1]) };
        return { cgroup: normCg(mc[1]), champ: mc[2], valeur: v };
      }
      var ms = /^\/proc\/sys\/(.*)$/.exec(cible);
      if (ms) return { sysctl: ms[1].replace(/\//g, '.'), valeur: v };
      return { erreur: 'cible inconnue : ' + cible };
    }
    var s = /^sysctl\s+(?:-w\s+)?([a-z_.]+)\s*=\s*(\S+)$/.exec(l);
    if (s) return { sysctl: s[1], valeur: s[2] };
    var sp = /^systemctl\s+set-property\s+(?:--runtime\s+)?(\S+)\s+(.+)$/.exec(l);
    if (sp) {
      var u = sp[1].indexOf('.') < 0 ? sp[1] + '.service' : sp[1];
      var cg = arr(d.cgroups).map(function (g) { return normCg(g.chemin); }).concat(arr(d.processus).map(function (p) { return normCg(p.cgroup); })).find(function (c) { return nomUnite(c) === u; }) || 'system.slice/' + u;
      return { cgroup: cg, proprietes: sp[2].split(/\s+/).map(function (kv) { var m = /^([A-Za-z]+)=(.*)$/.exec(kv); return m ? [m[1], m[2]] : null; }).filter(Boolean) };
    }
    var k = /^kill(?:\s+-\S+)?\s+(\d+)$/.exec(l);
    if (k) return { 'processus:': k[1], champ: 'arrete', valeur: true };
    return { erreur: 'commande inconnue du simulateur : ' + l };
  }
  function commandesEnModifs(d, lignes) {
    var mods = {};
    function put(c, ch, v) { mods[c] = mods[c] || {}; mods[c][ch] = v; }
    for (var i = 0; i < lignes.length; i++) {
      if (!trim(lignes[i])) continue;
      var t = traduireCommande(d, lignes[i]);
      if (t.erreur) return { erreur: t.erreur, ligne: lignes[i] };
      if (t['processus:'] !== undefined) put('processus:' + t['processus:'], t.champ, t.valeur);
      else if (t.sysctl) put('sysctl', t.sysctl, t.valeur);
      else if (t.proprietes) t.proprietes.forEach(function (kv) { put('cgroup:' + t.cgroup, kv[0], kv[1]); });
      else if (t.deplacer !== undefined) put('processus:' + t.deplacer, 'cgroup', t.cgroup);
      else put('cgroup:' + t.cgroup, t.champ, t.valeur);
    }
    return { mods: mods };
  }
  /* Une limite systemd vers la valeur du fichier : CPUQuota=50% → « 50000 100000 »,
   * MemoryMax=infinity → max (systemd.resource-control(5)). */
  function preparerDef(ex, rep, sansControle) {
    var d = defDe(ex);
    var mods = estModif(rep);
    var cmds = arr(rep && rep.commandes).concat(arr(mods.commandes));
    var e1 = appliquerModifs(ex, d, mods, sansControle);
    if (e1) return { erreur: e1 };
    if (cmds.length) {
      var tr = commandesEnModifs(d, cmds);
      if (tr.erreur) return { erreur: diag('FS_OPERATION_INCONNUE', { genre: 'champ', id: 'commande:' + trim(tr.ligne).split(/\s+/)[0] }, 'Commande non reconnue : ' + tr.ligne) };
      var e2 = appliquerModifs(ex, d, tr.mods, sansControle);
      if (e2) return { erreur: e2 };
    }
    return { def: d };
  }

  /* ---- I.11 Objectifs ---- */
  function simCtx(ctx) {
    if (ctx.res) return ctx.res;
    if (ctx.machine && ctx.machine.ressources) { var mr = ctx.machine.ressources; return mr.resim(); }
    return null;
  }
  function ouCg(c, f, t) { return { genre: 'cgroup', chemin: c, fichier: f, instant: t }; }
  function sansSim() { return { ok: false, constat: 'Aucune machine de ressources à évaluer.', diagnostic: diag('EX_FORME', { genre: 'champ', id: 'ressources' }, 'L\'exercice ne décrit pas de ressources.') }; }
  function diagMort(S, p, o) {
    var f = p.fin, c = f.info.cgroup;
    var cst = 'Le processus ' + p.pid + ' (' + p.def.comm + ') a disparu à t=' + f.t + ' s.';
    if (o && o.code_erreur) return diag(o.code_erreur, f.cause === 'oom-systeme' ? { genre: 'processus', pid: p.pid, attribut: 'oom_score_adj' } : ouCg(c, 'memory.max', f.t), cst);
    if (f.cause === 'arret-unite') return diag('CG_OOM_POLICY', ouCg(c, 'memory.events', f.t), cst + ' systemd a arrêté son unité après un OOM.');
    if (f.cause === 'oom-systeme') {
      var o1 = S.ooms.filter(function (x) { return x.victime === p.pid; })[0] || {};
      var autres = (o1.candidats || []).filter(function (x) { return x.pid !== p.pid; });
      var protegeable = autres.some(function (x) { return x.points !== null; });
      if (p.adj > 0 || (protegeable && autres.some(function (x) { return x.adj < 0 && x.adj > OOM_ADJ_MIN; }))) return diag('MEM_OOM_SCORE_ADJ', { genre: 'processus', pid: p.pid, attribut: 'oom_score_adj' }, cst + ' L\'OOM du système l\'a choisi.');
      var gros = plusGrosCg(S, p.pid);
      return diag('MEM_OOM_SYSTEME', ouCg(gros, 'memory.max', f.t), cst + ' L\'OOM du système l\'a choisi.');
    }
    var n = S.M.cg[c] || {};
    if (n.mem && n.mem.high === Infinity && o && o.memoire_high) return diag('MEM_HIGH_VS_MAX', ouCg(c, 'memory.high', f.t), cst);
    /* Swap présent sur la machine mais interdit au cgroup (memory.swap.max à 0 sur la chaîne,
     * ou vm.swappiness à 0) : l'OOM aurait pu être évité en échangeant. */
    if (S.M.swap > 0 && n.mem) {
      var bloqueSwap = chaine(S.M, c).filter(function (x) { return x.mem.swapMax === 0; })[0];
      if (bloqueSwap) return diag('MEM_SWAP', ouCg(bloqueSwap.chemin, 'memory.swap.max', f.t), cst + ' Le swap de la machine était interdit à ce cgroup.');
      if (!S.M.sysctl['vm.swappiness']) return diag('MEM_SWAP', { genre: 'champ', id: 'sysctl:vm.swappiness', cle: 'vm.swappiness', chemin: c }, cst + ' vm.swappiness vaut 0.');
    }
    return diag('MEM_CGROUP_LIMITE', ouCg(c, 'memory.max', f.t), cst + ' L\'OOM du cgroup ' + c + ' l\'a choisi.');
  }
  /* Le cgroup dont l'anonyme a le plus grossi : là où manque une limite. */
  function plusGrosCg(S, sauf) {
    /* Croissance réelle de l'anonyme jusqu'au premier OOM du système (ou la fin) : plafond de
     * la charge et instant de départ compris, processus non démarrés ignorés. */
    var par = {}, oo = S.ooms.filter(function (x) { return x.portee === 'systeme'; })[0];
    var tf = oo ? oo.t : S.M.duree;
    void sauf;
    S.procs.forEach(function (p) {
      if (!p.demarre || p.def.depart > tf) return;
      var g = valeurA(p.def.anon, tf - p.def.depart) - p.def.anon.v0;
      par[p.def.cgroup] = (par[p.def.cgroup] || 0) + Math.max(0, g);
    });
    return Object.keys(par).sort(function (a, b) { return par[b] - par[a]; })[0] || '';
  }
  var GOALS_RES = {
    survit: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var p = S.procs.find(function (x) { return x.pid === +o.pid; });
      if (!p) return { ok: false, constat: 'Processus ' + o.pid + ' inconnu.', diagnostic: diag('PROC_ABSENT', { genre: 'processus', pid: +o.pid }, 'Processus ' + o.pid + ' inconnu.') };
      if (!p.demarre) return { ok: false, constat: p.pid + ' n\'a pas démarré.', diagnostic: diag('PROC_ABSENT', { genre: 'processus', pid: p.pid }, 'Le processus ' + p.pid + ' n\'a pas démarré pendant la durée simulée.') };
      var t = o.t !== undefined ? secondes(o.t, S.M.duree) : S.M.duree;
      if (p.vivant || (p.fin && p.fin.t > t) || (p.fin && p.fin.cause === 'fin')) return { ok: true, constat: p.pid + ' est vivant à t=' + t + ' s.' };
      if (p.fin.cause === 'arrete') return { ok: false, constat: p.pid + ' a été arrêté.', diagnostic: diag('PROC_SURVIE', { genre: 'processus', pid: p.pid }, 'Le processus ' + p.pid + ' a été arrêté par la correction.') };
      return { ok: false, constat: p.pid + ' a disparu à t=' + p.fin.t + ' s.', diagnostic: diagMort(S, p, o) };
    },
    victime: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var oo = S.ooms.filter(function (x) { return x.victime !== null && (!o.cgroup || x.cgroup === normCg(o.cgroup)); })[0];
      var att = o.attendu !== undefined ? o.attendu : o.pid;
      var v = oo ? oo.victime : 'aucune';
      if (String(v) === String(att)) return { ok: true, constat: 'Victime : ' + v + '.' };
      var cst = oo ? 'L\'OOM a choisi une autre victime que celle visée.' : 'Aucun OOM n\'a eu lieu.';
      var vp = oo ? S.procs.find(function (x) { return x.pid === oo.victime; }) : null;
      if (oo && oo.candidats.some(function (c) { return c.adj !== 0; })) return { ok: false, constat: cst, diagnostic: diag('MEM_OOM_SCORE_ADJ', { genre: 'processus', pid: vp.pid, attribut: 'oom_score_adj' }, cst) };
      return { ok: false, constat: cst, diagnostic: diag(oo ? 'MEM_OOM_CIBLE' : 'MEM_CGROUP_LIMITE', oo ? { genre: 'processus', pid: oo.victime } : ouCg(normCg(o.cgroup || ''), 'memory.max'), cst) };
    },
    'aucun-oom': function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var l = S.ooms.filter(function (x) { return !o.cgroup || (x.portee === 'cgroup' && dansSousArbre(x.cgroup, normCg(o.cgroup))) || (x.portee === 'systeme' && x.victime !== null && dansSousArbre(S.procs.find(function (p) { return p.pid === x.victime; }).def.cgroup, normCg(o.cgroup))); });
      if (!l.length) return { ok: true, constat: 'Aucun OOM.' };
      var x = l[0], cst = 'OOM ' + (x.portee === 'cgroup' ? 'du cgroup ' + x.cgroup : 'du système') + ' à t=' + x.t + ' s.';
      if (o.code_erreur) return { ok: false, constat: cst, diagnostic: diag(o.code_erreur, ouCg(x.portee === 'cgroup' ? x.cgroup : plusGrosCg(S), x.portee === 'cgroup' ? 'memory.max' : 'memory.max', x.t), cst) };
      if (x.portee === 'systeme') return { ok: false, constat: cst, diagnostic: diag('MEM_OOM_SYSTEME', ouCg(plusGrosCg(S), 'memory.max', x.t), cst) };
      return { ok: false, constat: cst, diagnostic: diag('MEM_CGROUP_LIMITE', ouCg(x.cgroup, 'memory.max', x.t), cst) };
    },
    'oom-portee': function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var x = S.ooms[0], v = x ? PORTEE_MOT[x.portee] : 'aucune';
      if (v === motPortee(o.attendu) && (!o.cgroup || !x || x.cgroup === normCg(o.cgroup))) return { ok: true, constat: 'Portée : ' + v + '.' };
      var cst = 'La portée de l\'OOM n\'est pas celle visée.';
      return { ok: false, constat: cst, diagnostic: diag('MEM_OOM_PORTEE', ouCg(x && x.portee === 'cgroup' ? x.cgroup : normCg(o.cgroup || ''), 'memory.max', x ? x.t : undefined), cst) };
    },
    bridage: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var c = normCg(o.cgroup), n = S.M.cg[c];
      if (!n) return { ok: false, constat: 'cgroup inconnu.', diagnostic: diag('CG_VALEUR', ouCg(c, 'cpu.stat'), 'cgroup inconnu : ' + c) };
      var v = Math.round(n.cpuStat.nr_throttled);
      var ok = (o.max === undefined || v <= +o.max) && (o.min === undefined || v >= +o.min) && (o.plafond !== true || chaine(S.M, c).some(function (x) { return x.cpu.quota !== Infinity; }));
      if (ok) return { ok: true, constat: 'nr_throttled = ' + v + '.' };
      var sansPlafond = o.plafond === true && !chaine(S.M, c).some(function (x) { return x.cpu.quota !== Infinity; });
      var cst = sansPlafond ? 'Le cgroup ' + c + ' n\'a plus de plafond CPU.' : 'Le compteur de bridage de ' + c + ' n\'est pas dans la borne visée.';
      var code = sansPlafond || (o.max !== undefined && n.demandes['cpu.weight'] && n.cpu.quota !== Infinity) ? 'CG_CPU_WEIGHT_VS_MAX' : 'CG_CPU_BRIDAGE';
      return { ok: false, constat: cst, diagnostic: diag(code, ouCg(c, 'cpu.max'), cst) };
    },
    allocation: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var p = S.procs.find(function (x) { return x.pid === +o.pid; });
      var v = p && p.allocation ? (p.allocation.ok ? 'reussit' : 'echoue') : 'reussit';
      if (v === o.attendu) return { ok: true, constat: 'Allocation : ' + v + '.' };
      var cst = 'L\'allocation de ' + o.pid + ' ' + (v === 'reussit' ? 'réussit' : 'échoue') + '.';
      return { ok: false, constat: cst, diagnostic: diag('MEM_OVERCOMMIT', { genre: 'champ', id: 'sysctl:vm.overcommit_memory', cle: 'vm.overcommit_memory', pid: +o.pid }, cst) };
    },
    fork: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var p = S.procs.find(function (x) { return x.pid === +o.pid; });
      var v = p && p.forkEchecs ? 'echoue' : 'reussit';
      if (v === (o.attendu || 'reussit')) return { ok: true, constat: 'fork : ' + v + '.' };
      var c = p && p.forkEchec ? p.forkEchec.cgroup : normCg(p ? p.def.cgroup : '');
      var cst = 'Les fork de ' + o.pid + ' ' + (v === 'echoue' ? 'échouent' : 'réussissent') + '.';
      return { ok: false, constat: cst, diagnostic: diag('CG_PIDS_MAX', ouCg(c, 'pids.max', p && p.forkEchec ? p.forkEchec.t : undefined), cst) };
    },
    valeur: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var c = normCg(o.cgroup), r = fichierCg(S, c, o.fichier);
      if (r.erreur) {
        var n = S.M.cg[c], p = n && n.parent !== null ? S.M.cg[n.parent] : null;
        var cst = o.fichier + ' n\'existe pas dans ' + c + '.';
        if (p && p.subtreeRefuse) return { ok: false, constat: cst, diagnostic: diag('CG_PROCESSUS_INTERNE', ouCg(p.chemin, 'cgroup.procs'), cst) };
        return { ok: false, constat: cst, diagnostic: diag('CG_CONTROLEUR_NON_ACTIVE', ouCg(c, o.fichier), cst) };
      }
      var txt = r.lignes.join('\n');
      var ok;
      if (o.valeur !== undefined) {
        var a = String(o.valeur);
        ok = txt === a || (/^\d/.test(a) && !isNaN(taille(a)) && String(taille(a)) === txt) || (o.fichier === 'cpu.max' && lireCpuMax(a) && texteCpuMax(lireCpuMax(a)) === txt);
      } else {
        var num = o.ligne ? +((r.lignes.find(function (l) { return l.split(' ')[0] === o.ligne; }) || '').split(' ')[1]) : (txt === 'max' ? Infinity : +txt);
        ok = (o.min === undefined || num >= taille(o.min)) && (o.max === undefined || num <= taille(o.max));
      }
      if (ok) return { ok: true, constat: o.fichier + ' de ' + c + ' : ' + txt };
      var n2 = S.M.cg[c] || {};
      var p2 = n2.parent !== undefined && n2.parent !== null ? S.M.cg[n2.parent] : null;
      var cst2 = o.fichier + ' de ' + c + ' n\'a pas la valeur visée.';
      if (p2 && p2.subtreeRefuse) return { ok: false, constat: cst2, diagnostic: diag('CG_PROCESSUS_INTERNE', ouCg(p2.chemin, 'cgroup.procs'), cst2) };
      return { ok: false, constat: cst2, diagnostic: diag(o.code_erreur || 'CG_VALEUR', ouCg(c, o.fichier), cst2) };
    },
    'disponible-min': function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var m = memoire(S), min = octets(o.valeur || o.min);
      if (m.disponible >= min) return { ok: true, constat: 'available : ' + Math.floor(m.disponible / MIO) + ' Mio.' };
      var cst = 'La mémoire disponible est sous le seuil visé.';
      var t = S.tmpfs.slice().sort(function (a, b) { return (b.residente + b.swap) - (a.residente + a.swap); })[0];
      if (t && t.residente >= m.anon * 0.5) return { ok: false, constat: cst, diagnostic: diag('MEM_TMPFS', { genre: 'montage', point: t.point }, cst) };
      return { ok: false, constat: cst, diagnostic: diag('MEM_DISPONIBLE', ouCg(plusGrosCg(S), 'memory.max'), cst) };
    },
    'limite-inchangee': function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var S0 = ctx.res0 || (ctx.machine && ctx.machine.ressources ? ctx.machine.ressources.sim : null);
      var c = normCg(o.cgroup), f = o.fichier || 'memory.max';
      var a = S0 ? fichierCg(S0, c, f) : null, b = fichierCg(S, c, f);
      if (a && !a.erreur && !b.erreur && a.lignes.join() === b.lignes.join()) return { ok: true, constat: f + ' de ' + c + ' inchangé.' };
      var cst = f + ' de ' + c + ' a été changé sans nécessité.';
      return { ok: false, constat: cst, diagnostic: diag(o.code_erreur || 'MEM_CACHE_RECUPERABLE', ouCg(c, f), cst) };
    },
    debit: function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var p = S.procs.find(function (x) { return x.pid === +o.pid; });
      var v = p && p.ioUse ? (o.sens === 'ecriture' ? p.ioUse.ecriture : p.ioUse.lecture) : 0;
      if (v >= octets(o.min)) return { ok: true, constat: 'Débit obtenu : ' + Math.round(v / MIO) + ' Mio/s.' };
      var c = p && p.ioBride ? p.ioBride : normCg(p ? p.def.cgroup : '');
      var cst = 'Le débit de ' + o.pid + ' est plafonné.';
      return { ok: false, constat: cst, diagnostic: diag('CG_IO_LIMITE', ouCg(c, 'io.max'), cst) };
    },
    'charge-max': function (ctx, o) {
      var S = simCtx(ctx); if (!S) return sansSim();
      var i = { 1: 0, 5: 1, 15: 2 }[String(o.fenetre || 1)], v = +loadTexte(S.load[i]);
      if (v <= +o.max) return { ok: true, constat: 'Charge : ' + v + '.' };
      var cst = 'La charge reste à ' + v + '.';
      return { ok: false, constat: cst, diagnostic: S.D >= S.R ? diag('PERF_LOAD_D', { genre: 'sortie', outil: 'vmstat', colonne: 'b' }, cst) : diag('PERF_LOAD_R', { genre: 'sortie', outil: 'vmstat', colonne: 'r' }, cst) };
    },
    /* Arbre de fichiers : propriétaire d'un inode tel que le voit un acteur dans son user namespace. */
    'userns-vu': function (ctx, o) {
      var cred = ctx.credDe(o.acteur);
      var r = FS.operer(FS.copier(ctx.sys), cred, 'stat', { chemin: o.chemin, suivre: true });
      var vu = r.ok && cred.userns ? versDedans(cred.userns.uid_map, r.valeur.inode.uid) : (r.ok ? r.valeur.inode.uid : null);
      var att = /^\d+$/.test(String(o.attendu)) ? +o.attendu : (ctx.sys.users[o.attendu] ? ctx.sys.users[o.attendu].uid : o.attendu === 'nobody' ? 65534 : NaN);
      if (vu === att) return { ok: true, constat: o.chemin + ' apparaît sous l\'UID ' + vu + '.' };
      var cst = cred.usernsRefus ? 'L\'écriture de ' + cred.usernsRefus + ' a été refusée : la correspondance reste vide.' : o.chemin + ' n\'apparaît pas sous le propriétaire visé dans le namespace.';
      return { ok: false, constat: cst, diagnostic: diag('NS_USER_MAPPAGE', { genre: 'processus', attribut: 'uid_map', acteur: o.acteur, chemin: o.chemin }, cst) };
    }
  };

  /* ---- Exercice ---- */
  function resumeSim(S) {
    if (!S) return null;
    return {
      duree: S.M.duree, machine: { ram: S.M.ram, swap: S.M.swap, cpus: S.M.cpus }, memoire: memoire(S), load: S.load.map(loadTexte),
      cgroups: Object.keys(S.M.cg).sort().map(function (c) { var n = S.M.cg[c]; return { chemin: c, parent: n.parent, actifs: n.actifs.slice(), absents: n.absents.slice(), memory: { max: n.mem.max === Infinity ? null : n.mem.max, high: n.mem.high === Infinity ? null : n.mem.high, swapMax: n.mem.swapMax === Infinity ? null : n.mem.swapMax, current: usageCg(S, c), peak: n.peak, events: { low: n.ev.low, high: n.ev.high, max: n.ev.max, oom: n.ev.oom, oom_kill: n.ev.oom_kill } }, cpu: { max: texteCpuMax(n.cpu), weight: n.cpu.weight, stat: { usage_usec: Math.round(n.cpuStat.usage_usec), nr_periods: Math.round(n.cpuStat.nr_periods), nr_throttled: Math.round(n.cpuStat.nr_throttled), throttled_usec: Math.round(n.cpuStat.throttled_usec) } }, pids: { max: n.pidsMax === Infinity ? null : n.pidsMax, current: tachesCg(S, c), events: n.pidsEv } }; }),
      processus: S.procs.map(function (p) { var tp = S.M.cg[p.def.cgroup] ? totalPagesSys(S) : 1; return { pid: p.pid, comm: p.def.comm, cgroup: p.def.cgroup, vivant: p.vivant, fin: p.fin || null, etat: etatDe(S, p), anon: p.anon, cache: p.cache, swap: p.swap, rss: rssDe(p), oom_score_adj: p.adj, oom_score: oomScore(badness(p, tp), tp), cpu: p.cpuUse || 0, taches: p.taches, forkEchecs: p.forkEchecs, allocation: p.allocation || null }; }),
      ooms: S.ooms.slice(), evenements: S.evenements.slice(), instants: S.instants, noyau: S.noyau.slice(), systemd: S.systemd.slice()
    };
  }
  RES.resume = resumeSim;
  function evaluerRessources(ex, rep, opts) {
    var pr = preparerDef(ex, rep, false);
    if (pr.erreur) return verdict([], [], [], { ok: false, diagnostic: pr.erreur });
    var S = simuler(pr.def), S0 = simuler(defDe(ex));
    var ctx = { res: S, res0: S0, ex: ex };
    var objs = arr(ex.objectifs).map(function (o) { var x = LS.goals.check(ctx, o); x.id = o.id || o.type; return x; });
    var champs = verifierChamps(ex, rep, ctxCalc(ex, opts));
    return verdict(objs, champs, lintRes(pr.def), { ressources: resumeSim(S) });
  }

  /* ---- I.12 Terminal et machine de panne ----
   * Une panne porte « machine.ressources » (format de l'exercice ressources) : la machine est
   * simulée sur « duree » (ce qui s'est passé jusqu'à maintenant), ses processus sont ajoutés à
   * la table du cœur (ps, kill), les messages du noyau et de systemd au journal du sous-système
   * systemd (dmesg, journalctl -k). Une correction (echo > fichier d'interface, sysctl -w via
   * echo > /proc/sys, kill) modifie la définition ; les objectifs rejouent la même durée avec
   * la machine corrigée. */
  function machineRes(m, def) {
    if (!def || !def.ressources) return;
    var d = clone(def.ressources);
    var mr = { def: d, modifs: {}, sim: simuler(d), dirty: false };
    mr.resim = function () {
      if (!mr.dirty && !(m.sys.tues || []).length) return mr.sim;
      var d2 = clone(mr.def);
      d2.arretes = arr(d2.arretes).concat(m.sys.tues || []);
      return simuler(d2);
    };
    m.ressources = mr;
    var S = mr.sim;
    S.procs.forEach(function (p) {
      if (!p.demarre || !p.vivant) return;
      if (m.sys.procs.some(function (x) { return x.pid === p.pid; })) return;
      m.sys.procs.push({ pid: p.pid, ppid: 1, pgid: p.pid, sid: p.pid, comm: p.def.comm, utilisateur: m.sys.users[p.def.utilisateur] ? p.def.utilisateur : 'root', etat: etatDe(S, p), fds: [], dispositions: {}, masque: [] });
    });
    m.sys.procs.sort(function (a, b) { return a.pid - b.pid; });
    if (!m.systemd && LS.systemd && typeof LS.systemd.construire === 'function' && (S.noyau.length || S.systemd.length)) m.systemd = LS.systemd.construire(m.sys, {});
    var st = m.systemd;
    if (st && st.journal) {
      var mur = (st.mur0 || 0) + (st.t || 0) + (st.horsTension || 0);
      /* Instant noyau : M.uptime0 secondes après le démarrage au début de la simulation. */
      S.noyau.forEach(function (txt, i) { st.journal.push({ t: (st.bootT || 0) + (S.M.uptime0 + S.noyauT[i]) * 1000, mur: mur, boot: st.boot, unite: null, ident: 'kernel', pid: 0, prio: /Killed process|Out of memory/.test(txt) ? 3 : 4, texte: txt, noyau: true }); });
      S.systemd.forEach(function (x) {
        st.journal.push({ t: st.t || 0, mur: mur, boot: st.boot, unite: x.unite, ident: 'systemd', pid: 1, prio: x.echec ? 4 : 5, texte: x.texte, noyau: false });
        if (x.echec && st.charge && st.charge[x.unite] && st.rt && st.rt[x.unite]) { var r = st.rt[x.unite]; r.actif = 'failed'; r.sous = 'failed'; r.resultat = 'oom-kill'; }
      });
    }
  }
  function resDe(m) { return m.ressources ? m.ressources.resim() : null; }
  function sansRes() { return { lignes: ['commande non disponible : la machine de ce scénario ne décrit pas ses ressources'], statut: 1 }; }
  var COMMANDES_RES = {
    free: { outil: function () { return 'free'; }, executer: function (m, argv) { var S = resDe(m); if (!S) return sansRes(); return R_.free(S, { h: argv.some(function (a) { return /^-[a-z]*h/.test(a); }), m: argv.indexOf('-m') >= 0, g: argv.indexOf('-g') >= 0 }); } },
    uptime: { outil: function () { return 'uptime'; }, executer: function (m) { var S = resDe(m); return S ? R_.uptime(S) : sansRes(); } },
    vmstat: { outil: function () { return 'vmstat'; }, executer: function (m, argv) { var S = resDe(m); if (!S) return sansRes(); var n = argsSansOptions(argv).map(Number); return R_.vmstat(S, n.length > 1 ? n[1] : 1); } },
    top: { outil: function () { return 'top'; }, executer: function (m) { var S = resDe(m); return S ? R_.top(S) : sansRes(); } },
    pidstat: { outil: function () { return 'pidstat'; }, executer: function (m, argv) { var S = resDe(m); if (!S) return sansRes(); var pi = argv.indexOf('-p'); return R_.pidstat(S, pi >= 0 ? argv[pi + 1] : undefined); } },
    iostat: { outil: function () { return 'iostat'; }, executer: function (m) { var S = resDe(m); return S ? R_.iostat(S) : sansRes(); } },
    strace: { outil: function () { return 'strace'; }, executer: function (m, argv) {
      var S = resDe(m); if (!S) return sansRes();
      var pi = argv.indexOf('-p'), pid = pi >= 0 ? +argv[pi + 1] : NaN;
      var p = S.procs.find(function (x) { return x.pid === pid && x.vivant; });
      if (!p) return { lignes: ['strace: attach: ptrace(PTRACE_SEIZE, ' + (isNaN(pid) ? '?' : pid) + '): No such process'], statut: 1 };
      if (argv.indexOf('-c') >= 0) return R_.straceC(p);
      return { lignes: ['strace: Process ' + pid + ' attached'].concat(arr(p.def.trace)), statut: 0 };
    } },
    lsns: { outil: function () { return 'lsns'; }, executer: function () { return { lignes: ['        NS TYPE   NPROCS   PID USER COMMAND'], statut: 0 }; } },
    echo: { outil: function () { return 'echo'; }, modifie: true, executer: function (m, argv, ligne) {
      /* Hors des fichiers d'interface d'une machine de ressources : echo ordinaire, avec une
       * redirection > ou >> vers un fichier de l'arbre (droits du cœur). */
      var red = /^echo\s+(-n\s+)?(.*?)\s*(>>?)\s*(\S+)$/.exec(trim(ligne));
      var virtuel = red && /^\/(sys\/fs\/cgroup|proc)\//.test(red[4]);
      if (!m.ressources || (red && !virtuel)) {
        var mots = LS.motsShell(red ? 'echo ' + red[2] : trim(ligne)).slice(1);
        var n = mots[0] === '-n'; if (n) mots = mots.slice(1);
        if (!red) return { lignes: [mots.join(' ')], statut: 0 };
        if (virtuel) return { lignes: ['bash: ' + red[4] + ': No such file or directory'], statut: 1 };
        var w = FS.operer(m.sys, m.cred, 'ecrire', { chemin: red[4], texte: mots.join(' ') + (red[1] ? '' : '\n'), creer: true, ajout: red[3] === '>>' });
        if (!w.ok) return { lignes: ['bash: ' + red[4] + ': ' + ((LS.errno[w.errno] || {}).message || w.errno)], statut: 1 };
        return { lignes: [], statut: 0 };
      }
      var t = traduireCommande(m.ressources.def, ligne);
      if (t.erreur) return { lignes: ['bash: ' + t.erreur], statut: 1 };
      var d = m.ressources.def;
      if (t['processus:'] !== undefined) { var p = arr(d.processus).find(function (x) { return +x.pid === +t['processus:']; }); if (!p) return { lignes: ['bash: echo: write error: No such process'], statut: 1 }; p[t.champ] = t.valeur; }
      else if (t.sysctl) { d.sysctl = d.sysctl || {}; d.sysctl[t.sysctl] = t.valeur; }
      else {
        /* Écriture dans cgroupfs (admin-guide/cgroup-v2 ; VM, 2026-12-04) : un fichier absent du
         * nœud ne se crée pas (EACCES) ; un fichier en lecture seule ou une valeur illisible
         * donnent EINVAL ; « +ctrl » absent de cgroup.controllers donne ENOENT ; activer un
         * contrôleur sur un nœud qui a des processus, ou y déplacer un processus quand le nœud
         * distribue des contrôleurs, donne EBUSY (« no internal processes »). */
        var S = resDe(m), cgc = t.cgroup, n = S.M.cg[cgc], tape = red ? red[4] : '/sys/fs/cgroup/' + cgc;
        var werr = function (msg) { return { lignes: ['bash: echo: write error: ' + msg], statut: 1 }; };
        if (!n) return { lignes: ['bash: ' + tape + ': No such file or directory'], statut: 1 };
        var aDesProcs = S.procs.some(function (x) { return x.vivant && x.def.cgroup === cgc; });
        if (t.deplacer !== undefined) {
          if (cgc !== '' && subtreeEffectif(S, cgc).length) return werr('Device or resource busy');
          var q = arr(d.processus).find(function (x) { return +x.pid === t.deplacer; });
          if (!q) return werr('No such process');
          q.cgroup = t.cgroup;
        } else if (t.champ === 'subtree_control') {
          var mots = trim(t.brut || '').split(/\s+/).filter(Boolean);
          var dispo = cgc === '' ? CONTROLEURS : n.actifs;
          if (mots.some(function (x) { return !/^[+-]/.test(x) || dispo.indexOf(x.slice(1)) < 0 && x.charAt(0) === '+'; })) return werr(mots.some(function (x) { return !/^[+-]/.test(x); }) ? 'Invalid argument' : 'No such file or directory');
          if (cgc !== '' && aDesProcs && mots.some(function (x) { return x.charAt(0) === '+'; })) return werr('Device or resource busy');
          cgDef(d, t.cgroup)[t.champ] = t.valeur;
        } else {
          var r = fichierCg(S, cgc, t.champ);
          if (r.erreur) return { lignes: ['bash: ' + tape + ': Permission denied'], statut: 1 };
          if (LIMITES_MODIFIABLES.indexOf(t.champ) < 0 || !valeurInterfaceValide(t.champ, t.valeur)) return werr('Invalid argument');
          cgDef(d, t.cgroup)[t.champ] = t.valeur;
        }
      }
      m.ressources.dirty = true;
      return { lignes: [], statut: 0 };
    } }
  };
  /* cat de /proc/meminfo, /proc/loadavg, /proc/pressure/*, /proc/PID/oom_score(_adj) et des
   * fichiers de /sys/fs/cgroup : complète « cat » du cœur (identifiants cat-proc et
   * cat-cgroup), qui garde tout le reste (fichiers, /proc/PID/status). */
  var catCoeur = TERM.cat;
  var lsCoeur = TERM.ls;
  function lireVirtuel(m, chemin) {
    var S = resDe(m);
    if (!S) return null;
    if (chemin === '/proc/meminfo') return R_.meminfo(S);
    if (chemin === '/proc/loadavg') return R_.loadavg(S);
    var pp = /^\/proc\/pressure\/(cpu|memory|io)$/.exec(chemin);
    if (pp) return { lignes: psiLignes(S.psi[pp[1]], false), statut: 0 };
    var po = /^\/proc\/(\d+)\/(oom_score|oom_score_adj)$/.exec(chemin);
    if (po) { var p = S.procs.find(function (x) { return x.pid === +po[1] && x.vivant; }); if (!p) return { lignes: ['cat: ' + chemin + ': No such file or directory'], statut: 1 }; var tp = totalPagesSys(S); return { lignes: [String(po[2] === 'oom_score' ? oomScore(badness(p, tp), tp) : p.adj)], statut: 0 }; }
    var ps = /^\/proc\/sys\/vm\/([a-z_]+)$/.exec(chemin);
    if (ps && S.M.sysctl['vm.' + ps[1]] !== undefined) return { lignes: [String(S.M.sysctl['vm.' + ps[1]])], statut: 0 };
    var pc = /^\/sys\/fs\/cgroup(?:\/(.*))?\/([a-z_.]+)$/.exec(chemin);
    if (pc) {
      if (S.M.cg[normCg(chemin)]) return { lignes: ['cat: ' + chemin + ': Is a directory'], statut: 1 };
      var c = normCg(pc[1] || ''), r = fichierCg(S, c, pc[2]);
      if (r.erreur) return { lignes: ['cat: ' + chemin + ': No such file or directory'], statut: 1 };
      return { lignes: r.lignes, statut: 0 };
    }
    return null;
  }
  var TERM_EXT = {
    cat: { outil: function (argv) { var c = argv[1] || ''; return /^\/sys\/fs\/cgroup/.test(c) ? 'cat-cgroup' : catCoeur.outil(argv); }, outils: ['cat', 'cat-proc', 'cat-cgroup'], executer: function (m, argv, ligne, o) {
      var lignes = [], st = 0, gere = false;
      argv.slice(1).forEach(function (c) { var r = lireVirtuel(m, c); if (r) { gere = true; lignes = lignes.concat(r.lignes); st = Math.max(st, r.statut); } });
      if (gere) return { lignes: lignes, statut: st };
      return catCoeur.executer(m, argv, ligne, o);
    } },
    ls: { outil: lsCoeur.outil, executer: function (m, argv, ligne, o) {
      var c = argsSansOptions(argv)[0];
      if (c && /^\/sys\/fs\/cgroup/.test(c) && m.ressources) {
        var S = resDe(m), l = fichiersCg(S, normCg(c));
        if (!l) return { lignes: ["ls: cannot access '" + c + "': No such file or directory"], statut: 2 };
        return { lignes: l, statut: 0 };
      }
      return lsCoeur.executer(m, argv, ligne, o);
    } }
  };
  function argsSansOptions(argv) { return argv.slice(1).filter(function (x) { return !/^-/.test(x) && x.charAt(0) !== '+'; }); }

  /* ---- I.13 Lint et contrôles d'auteur ---- */
  function lintRes(def) {
    var out = [];
    if (!def) return out;
    function p(code, gravite, ou, cst) { var d = diag(code, ou, cst); d.gravite = gravite; out.push(d); }
    var M;
    try { M = norm(def); } catch (e) { p('EX_FORME', 'erreur', { genre: 'champ', id: 'ressources' }, 'Définition impossible à lire : ' + e.message); return out; }
    if (isNaN(M.ram) || M.ram <= 0) p('EX_FORME', 'erreur', { genre: 'champ', id: 'machine.ram' }, 'Taille de RAM illisible.');
    M.erreurs.forEach(function (e) { p('CG_VALEUR', 'erreur', ouCg(e.cgroup, e.fichier), (e.inconnu ? 'Fichier d\'interface inconnu' : 'Valeur illisible') + ' : ' + e.fichier + ' = ' + e.valeur + ' dans ' + e.cgroup + '.'); });
    Object.keys(M.cg).forEach(function (c) {
      var n = M.cg[c];
      if (n.mem.high !== Infinity && n.mem.max !== Infinity && n.mem.high > n.mem.max) p('MEM_HIGH_VS_MAX', 'avertissement', ouCg(c, 'memory.high'), 'memory.high dépasse memory.max dans ' + c + ' : le seuil de freinage ne sera jamais atteint.');
      n.absents.forEach(function (f) { p('CG_CONTROLEUR_NON_ACTIVE', 'avertissement', ouCg(c, f), f + ' est posé dans ' + c + ', mais le contrôleur n\'y est pas activé : la limite n\'existe pas.'); });
      if (n.subtreeRefuse) p('CG_PROCESSUS_INTERNE', 'avertissement', ouCg(c, 'cgroup.procs'), c + ' a des processus et distribue des contrôleurs : l\'activation est refusée.');
    });
    M.tmpfs.forEach(function (t) { if (t.utilise > t.taille) p('MEM_TMPFS', 'avertissement', { genre: 'champ', id: 'tmpfs:' + t.point, point: t.point }, 'Le tmpfs ' + t.point + ' contient plus que sa taille : mount -o remount refuse de le réduire sous son contenu (« Too small a size for current use »), rien n\'est libéré.'); });
    M.procs.forEach(function (pr) {
      if (pr.adj < OOM_ADJ_MIN || pr.adj > OOM_ADJ_MAX || isNaN(pr.adj)) p('MEM_OOM_SCORE_ADJ', 'erreur', { genre: 'processus', pid: pr.pid, attribut: 'oom_score_adj' }, 'oom_score_adj hors de [-1000, 1000] pour ' + pr.pid + '.');
      if (isNaN(pr.anon.v0) || isNaN(pr.anon.pente) || isNaN(pr.cache.v0)) p('EX_FORME', 'erreur', { genre: 'processus', pid: pr.pid, attribut: 'charge' }, 'Charge illisible pour ' + pr.pid + '.');
      if (isNaN(pr.pid)) p('EX_FORME', 'erreur', { genre: 'champ', id: 'processus' }, 'Processus sans PID.');
    });
    if (M.procs.length && M.procs.every(function (pr) { return pr.adj === OOM_ADJ_MIN; })) p('MEM_OOM_SCORE_ADJ', 'avertissement', { genre: 'processus', pid: M.procs[0].pid, attribut: 'oom_score_adj' }, 'Tous les processus sont exclus de l\'OOM.');
    return out;
  }
  function lintEtat(etat) {
    if (!etat) return [];
    if (etat.type === 'ressources') return lintRes(defDe(etat));
    if (etat.ressources) return lintRes(etat.ressources);
    return [];
  }
  var CLES_OBJ_RES = { survit: ['pid'], victime: [], 'aucun-oom': [], 'oom-portee': ['attendu'], bridage: ['cgroup'], allocation: ['pid', 'attendu'], fork: ['pid'], valeur: ['cgroup', 'fichier'], 'disponible-min': ['valeur'], 'limite-inchangee': ['cgroup'], debit: ['pid', 'min'], 'charge-max': ['max'], 'userns-vu': ['acteur', 'chemin', 'attendu'] };
  var verifierModulePrec = LS.exercise.verifierModule;
  LS.exercise.verifierModule = function (mod) {
    var connus = { 'cat-cgroup': true };
    Object.keys(COMMANDES_RES).forEach(function (k) { connus[k] = true; });
    var err = verifierModulePrec(mod).filter(function (e) { var mm = / : outil inconnu du terminal : (\S+)$/.exec(e); return !(mm && connus[mm[1]]); });
    arr(mod && mod.exercices).forEach(function (ex, i) {
      if (!ex) return;
      var w = 'exercice ' + (i + 1) + ' (' + ex.id + ')';
      arr(ex.objectifs).forEach(function (o, k) {
        arr(CLES_OBJ_RES[o.type]).forEach(function (c) { if (o[c] === undefined && !(c === 'valeur' && o.min !== undefined) && !(c === 'cgroup' && o.type === 'valeur' && o.cgroup === '')) err.push(w + ' : objectif ' + (o.id || k + 1) + ' (' + o.type + ') : champ « ' + c + ' » manquant'); });
      });
      if (ex.type === 'ressources') {
        if (!arr(ex.objectifs).length && !arr(ex.champs).length) err.push(w + ' : ni objectif ni champ à remplir');
        if (!arr(ex.processus).length) err.push(w + ' : un exercice ressources déclare ses « processus »');
        lintRes(defDe(ex)).filter(function (d) { return d.gravite === 'erreur'; }).forEach(function (d) { err.push(w + ' : état de départ incohérent : ' + d.code + ' ' + d.constat); });
      }
      if (ex.type === 'panne' && ex.machine && ex.machine.ressources) lintRes(ex.machine.ressources).filter(function (d) { return d.gravite === 'erreur'; }).forEach(function (d) { err.push(w + ' : machine incohérente : ' + d.code + ' ' + d.constat); });
    });
    return err;
  };

  /* ---- I.14 Enregistrement ---- */
  LS.register({
    nom: 'ressources',
    description: 'Mémoire, OOM, cgroups v2, namespaces, performance (M08, M09, M13, M14, M15)',
    diagnostics: DIAG_RES,
    objectifs: GOALS_RES,
    questions: QUESTIONS_RES,
    commandes: COMMANDES_RES,
    exercices: { ressources: evaluerRessources },
    machine: machineRes,
    lint: lintEtat
  });
  /* cat et ls du cœur complétés (chemins virtuels de /proc et /sys/fs/cgroup). */
  TERM.cat = TERM_EXT.cat;
  TERM.ls = TERM_EXT.ls;
  /* Gabarits propres à ce sous-système : {cgroup}, {fichier}, {cle}, {instant}. */
  var hintsPrec = LS.diag.hints;
  LS.diag.hints = function (code, ou) {
    var e = REG.diagnostics[code];
    if (!e || e.sousSysteme !== 'ressources') return hintsPrec(code, ou);
    ou = ou || {};
    var v = {
      cgroup: ou.genre === 'cgroup' ? (ou.chemin ? 'le cgroup « ' + ou.chemin + ' »' : 'le cgroup racine') : (ou.chemin && ou.genre === 'champ' ? 'le cgroup « ' + ou.chemin + ' »' : 'ce cgroup'),
      fichier: ou.fichier ? ou.fichier : 'le fichier de limite',
      cle: ou.cle ? ou.cle : 'ce réglage',
      instant: ou.instant !== undefined ? 't=' + ou.instant + ' s' : 'cet instant'
    };
    return e.indices.map(function (g) {
      var t = remplir(g.replace(/\{(cgroup|fichier|cle|instant)\}/g, function (mm, k) { return v[k]; }), ou);
      return t.charAt(0).toUpperCase() + t.slice(1);
    });
  };
  })();
  /* ==== FIN PARTIE I ==== */
  return LS;
});
