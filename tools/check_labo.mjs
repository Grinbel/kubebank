#!/usr/bin/env node
/* Contrôle des modules d'un simulateur (content/<domaine>/labo/NN-<id>.yml).
 *
 * Pour chaque exercice : forme ; l'état de départ échoue avec un diagnostic localisé ; la
 * solution de référence réussit, évaluée comme dans le navigateur à partir des données
 * publiées (empreintes, sans la solution) ; aucun indice ne contient une valeur de la
 * solution ; chaque erreur typique produit le code attendu, à l'endroit attendu ;
 * la page construite ne contient aucune clé secrète.
 *
 * Le fichier a trois parties :
 *   1. le COMMUN : lecture des modules par build.py, noyau partagé theme/sim/core.js
 *      (empreintes, parité avec build.py), recherche de valeurs de la solution dans un
 *      texte, contrôle des pages construites ;
 *   2. le contrôle RÉSEAU : moteur theme/sim/engine.js et noyau de theme/sim/ui.js
 *      (topologies, calculs, ordre des couches, preuve_moteur) ;
 *   3. le contrôle LINUX : moteur theme/sim/linux/engine.js, par le contrat
 *      LinuxSim.exercise.evaluate et LinuxSim.lint (MODULES.md, « Autres moteurs ») ; le
 *      contrôle ML (--domaine mlops, theme/sim/ml/engine.js, global MLSim) suit le même contrat.
 * Un nouveau moteur ajoute sa fonction controle<Moteur>() et son entrée dans CONTROLES.
 *
 * Usage : node tools/check_labo.mjs [--domaine reseau] [--moteur m] [--dossier chemin] [--verbeux]
 *   --domaine : le domaine dont on lit content/<domaine>/labo (reseau par défaut) ;
 *   --moteur  : le simulateur à utiliser (par défaut labo_moteur de content/<domaine>/domaine.yml,
 *               sinon reseau) ;
 *   --dossier : lit les modules d'un autre dossier (pour essayer un brouillon) ;
 *   --verbeux : affiche le diagnostic obtenu pour chaque erreur typique ;
 *   --site    : dossier qui contient docs/ et dist/ à contrôler (la racine du dépôt par défaut).
 * Les formats sont décrits dans theme/sim/MODULES.md (réseau) et theme/sim/linux/MODULES.md.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* =========================================================================
 * 1. COMMUN
 * ========================================================================= */

/* Noyau partagé : canon, empreinte, feuilles, publier. build.py fait le même calcul. */
const K = require(path.join(ROOT, 'theme/sim/core.js'));

const args = process.argv.slice(2);
const DOMAINE = args.includes('--domaine') ? args[args.indexOf('--domaine') + 1] : 'reseau';
const VERBEUX = args.includes('--verbeux');
const SITE = args.includes('--site') ? path.resolve(args[args.indexOf('--site') + 1]) : null;
const LDIR = args.includes('--dossier') ? path.resolve(args[args.indexOf('--dossier') + 1]) : path.join(ROOT, 'content', DOMAINE, 'labo');

/* Le simulateur du domaine : --moteur, sinon labo_moteur de domaine.yml, sinon le moteur
 * qui porte le nom du domaine (reseau, linux), sinon reseau (comme build.py). */
function moteurDuDomaine() {
  if (args.includes('--moteur')) return args[args.indexOf('--moteur') + 1];
  const defaut = ['reseau', 'linux'].includes(DOMAINE) ? DOMAINE : DOMAINE === 'mlops' ? 'ml' : 'reseau';
  const f = path.join(ROOT, 'content', DOMAINE, 'domaine.yml');
  if (!existsSync(f)) return defaut;
  const py = 'import sys, yaml\nd = yaml.safe_load(open(sys.argv[1], encoding="utf-8")) or {}\nprint(d.get("labo_moteur") or sys.argv[2])';
  return execFileSync('python3', ['-c', py, f, defaut], { encoding: 'utf-8' }).trim();
}
const MOTEUR = moteurDuDomaine();

/* Les YAML sont lus par build.py lui-même (mêmes règles, et public_labo pour la version publiée). */
function charger() {
  if (!existsSync(LDIR)) return [];
  const py = [
    'import json, sys, pathlib',
    'sys.path.insert(0, sys.argv[1])',
    'import yaml, build',
    'out = []',
    'for f in sorted(pathlib.Path(sys.argv[2]).glob("*.yml")):',
    '    try:',
    '        d = yaml.safe_load(f.read_text(encoding="utf-8"))',
    '    except Exception as e:',
    '        out.append({"fichier": f.name, "erreur": str(e)}); continue',
    '    pub = build.public_labo([d])[0] if isinstance(d, dict) and d.get("id") else None',
    '    out.append({"fichier": f.name, "source": json.loads(json.dumps(d, ensure_ascii=False, default=str)), "public": pub})',
    'print(json.dumps(out, ensure_ascii=False))',
  ].join('\n');
  return JSON.parse(execFileSync('python3', ['-c', py, ROOT, LDIR], { encoding: 'utf-8', maxBuffer: 64 << 20 }));
}


const SECRETS = K.CLES_SECRETES;
let nErr = 0, nEx = 0, nOk = 0, nTyp = 0;
const echecs = [];
function echec(where, msg) { nErr++; echecs.push(where + ' : ' + msg); }

function chercherCles(o, cles, chemin = '') {
  const out = [];
  if (Array.isArray(o)) o.forEach((v, i) => out.push(...chercherCles(v, cles, chemin + '[' + i + ']')));
  else if (o && typeof o === 'object') for (const k of Object.keys(o)) {
    if (cles.includes(k)) out.push(chemin + '.' + k);
    out.push(...chercherCles(o[k], cles, chemin + '.' + k));
  }
  return out;
}
const sansAccents = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const echapper = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function contientValeur(texte, valeurs) {
  const t = sansAccents(texte);
  for (const v of valeurs) {
    const re = new RegExp('(^|[^0-9a-z./:])' + echapper(sansAccents(v)) + '($|[^0-9a-z/:]|\\.(?![0-9]))', 'i');
    if (re.test(t)) return v;
  }
  return null;
}
function indicesDuModule(ex) {
  const out = [];
  const prendre = (ind) => {
    if (!ind) return;
    if (Array.isArray(ind)) out.push(...ind);
    else Object.values(ind).forEach((l) => Array.isArray(l) && out.push(...l));
  };
  prendre(ex.indices);
  (ex.champs || []).forEach((c) => prendre(c.indices));
  return out;
}
/* Parité des empreintes : build.py (données publiées) et theme/sim/core.js doivent calculer
 * la même chose, sinon l'interface refuserait une bonne réponse. */
function verifierParite(where, src, pub) {
  const js = K.publier(src);
  (pub.exercices || []).forEach((e, i) => {
    if (JSON.stringify(e.empreintes || {}) !== JSON.stringify((js.exercices[i] || {}).empreintes || {})) echec(where + ' ' + e.id, 'empreintes différentes entre build.py et theme/sim/core.js');
  });
}
/* Le noyau qu'une interface expose (core.canon, core.empreinte) doit être celui de core.js. */
function verifierNoyauInterface(nom, U) {
  if (!U || typeof U.canon !== 'function' || typeof U.empreinte !== 'function') { echec(nom, 'l\'interface n\'exporte pas core.canon et core.empreinte (theme/sim/core.js)'); return; }
  if (U.canon === K.canon && U.empreinte === K.empreinte) return;
  const essais = ['10.0.0.1', ' 16 777 216 ', true, null, 42, 'Été', 'rwxr-x---', '0755'];
  for (const v of essais) if (U.canon(v) !== K.canon(v) || U.empreinte('m', 'e', 'k', v) !== K.empreinte('m', 'e', 'k', v)) { echec(nom, 'core.canon ou core.empreinte diffère de theme/sim/core.js pour ' + JSON.stringify(v)); return; }
}

/* =========================================================================
 * 2. CONTRÔLE RÉSEAU (theme/sim/engine.js, noyau de theme/sim/ui.js)
 * ========================================================================= */

let NetSim = null, C = null;   // chargés par controleReseau()
const ADRESSE = /^(\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?|[0-9a-f:]*:[0-9a-f:]+(\/\d+)?|\d+)$/i;

/* Les valeurs de la solution qu'aucun indice ne doit contenir. */
function valeursSecretes(ex) {
  const out = new Set();
  if (ex.type === 'ordre') return out; // un ordre se contrôle par ordreDansTexte : nommer une couche n'est pas la réponse
  const f = C.feuilles(ex.solution);
  for (const k of Object.keys(f)) {
    const v = C.canon(f[k]);
    if (!v || ['oui', 'non', 'true', 'false'].includes(v)) continue;
    if (/^\d$/.test(v)) continue; // un chiffre seul se confondrait avec un emplacement (« octet 4 »)
    out.add(v);
    if (/^[01.]{8,}$/.test(v)) v.split('.').forEach((o) => { if (o.length === 8) out.add(o); });
  }
  // Valeurs d'adresse et de nombre dans les modifications de topologie (routes, règles…).
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') Object.values(o).forEach(walk);
    else if (o !== null && o !== undefined) String(o).split(/[\s,;=]+/).forEach((t) => { if (ADRESSE.test(t) && t.length > 1) out.add(t.toLowerCase()); });
  };
  if (ex.solution && ex.solution.modifications) walk(ex.solution.modifications);
  // L'ordre attendu : trois libellés ou plus cités dans l'ordre de la solution.
  return out;
}
/* Ce que les figures affichent en clair (ui.js, figureDe) : rien de cela ne doit être une réponse. */
function valeursAffichees(ex) {
  const out = [];
  const b8 = (n) => NetSim.ip.toBinary(n + '.0.0.0').bits.slice(0, 8);
  const bin = (a) => { const t = NetSim.ip.toBinary(a); return [t.bits, t.dotted]; };
  const dec = (bits) => bits.match(/.{8}/g).map((o) => String(parseInt(o, 2)));
  const voir = (vz, ou) => {
    (vz || []).forEach((z) => {
      if (z.bits !== undefined) { const b = String(z.bits); out.push([ou, b]); b.match(/.{8}/g).forEach((o) => out.push([ou, o])); if (z.decimal === true) dec(b).forEach((d) => out.push([ou, d])); }
      if (z.octet !== undefined) { out.push([ou, b8(z.octet)]); if (z.decimal === true) out.push([ou, String(z.octet)]); }
      if (z.adresse !== undefined) {
        const a = String(z.adresse).split('/')[0];
        out.push([ou, a]); a.split('.').forEach((o) => out.push([ou, o])); bin(a).forEach((x) => out.push([ou, x]));
        // la ligne du masque montre ses bits, jamais sa valeur décimale
        if (z.prefixe !== undefined && z.masque !== false) bin(NetSim.ip.prefixToMask(z.prefixe)).forEach((x) => out.push([ou, x]));
      }
      if (z.paire) z.paire.forEach((c) => bin(String(c).split('/')[0]).forEach((x) => out.push([ou, x])));
    });
  };
  voir(ex.visuel, 'visuel de l\'exercice');
  (ex.champs || []).forEach((c) => voir(c.visuel, 'visuel du champ ' + c.id));
  return out;
}
function ordreDansTexte(texte, ex) {
  if (ex.type !== 'ordre' || !Array.isArray(ex.solution)) return false;
  const lib = Object.fromEntries((ex.elements || []).map((e) => [e.id, sansAccents(e.libelle)]));
  const t = sansAccents(texte);
  const pos = ex.solution.map((id) => t.indexOf(lib[id])).filter((p) => p >= 0);
  return pos.length >= 3 && pos.every((p, i) => i === 0 || p > pos[i - 1]);
}
function localise(ex, v) {
  const d = v.principal_diagnostic || v.principal;
  if (ex.type === 'ordre') return v.positions.length > 0;
  if (ex.type === 'calcul' || ex.type === 'vlsm') return !!(d && d.champ);
  if (ex.type === 'panne') {
    const o = v.objectifs.find((x) => !x.ok);
    return !!(v.principal_diagnostic && o && o.diagnostic && (o.diagnostic.noeud || o.diagnostic.champ));
  }
  return !!(d && (d.noeud || d.champ));
}
function resume(v) {
  const d = v.principal_diagnostic || v.principal;
  if (!d) return v.ok ? 'réussi' : 'échec sans diagnostic';
  return [d.code, d.noeud, d.interface, d.champ, d.sens].filter(Boolean).join(' · ');
}

function verifierPreuve(ex, w) {
  const p = ex.preuve_moteur;
  if (!p) return;
  let net;
  try { net = NetSim.build(p.topologie); } catch (e) { echec(w, 'preuve_moteur : topologie refusée (' + e.message + ')'); return; }
  const r = C.operer(net, p.operation);
  const ev = (r && r.evenements || []).find((e) => e.type === 'emission' && e.paquet && !e.paquet.some((l) => l.proto === 'ARP'));
  if (!ev) { echec(w, 'preuve_moteur : aucun paquet émis par l\'opération'); return; }
  const couches = ev.paquet.map((l) => l.proto);
  const attendu = ex.solution.filter((id) => p.protos[id]).map((id) => p.protos[id]);
  const vu = couches.filter((c) => attendu.includes(c));
  if (JSON.stringify(vu) !== JSON.stringify(attendu)) echec(w, 'preuve_moteur : le moteur empile ' + couches.join(' > ') + ', la solution dit ' + attendu.join(' > '));
  else if (VERBEUX) console.log('    preuve moteur : ' + couches.join(' > '));
}

function verifierModuleReseau(m) {
  const where = m.fichier;
  if (m.erreur) { echec(where, 'YAML illisible : ' + m.erreur); return; }
  const src = m.source, pub = m.public;
  const errs = C.verifierModule(src);
  errs.forEach((e) => echec(where, e));
  if (!pub) return;
  const mm = /^(\d\d)-([a-z0-9-]+)\.yml$/.exec(m.fichier);
  if (m.fichier.endsWith('.yml') && (!mm || mm[2] !== src.id)) echec(where, 'le fichier doit s\'appeler NN-' + src.id + '.yml');
  const fuite = chercherCles(pub, SECRETS);
  if (fuite.length) echec(where, 'données publiées avec une clé secrète : ' + fuite.join(', '));
  verifierParite(where, src, pub);
  console.log(`${where} — ${src.titre} (${(src.exercices || []).length} exercices)`);
  (src.exercices || []).forEach((ex, i) => {
    const pex = pub.exercices[i];
    const w = `${where} › ${ex.id}`;
    nEx++;
    const avant = nErr;
    if (ex.solution === undefined) echec(w, 'pas de « solution »');
    let v0, vs;
    try { v0 = C.evaluer(src.id, pex, C.etatInitial(pex)); } catch (e) { echec(w, 'évaluation du départ impossible : ' + e.stack); return; }
    if (v0.ok) echec(w, 'l\'état de départ réussit déjà');
    else if (!localise(ex, v0)) echec(w, 'l\'état de départ échoue sans diagnostic localisé (' + resume(v0) + ')');
    try { vs = C.evaluer(src.id, pex, C.etatDepuisSolution(pex, ex.solution)); } catch (e) { echec(w, 'évaluation de la solution impossible : ' + e.stack); return; }
    if (!vs.ok) echec(w, 'la solution échoue : ' + resume(vs) + (vs.principal && vs.principal.constat ? ' — ' + vs.principal.constat : ''));
    // Indices : ceux du module, puis ceux affichés pour le départ et pour chaque erreur typique.
    const secrets = valeursSecretes(ex);
    const testes = indicesDuModule(ex).map((t) => ['module', t]);
    C.indices(pex, v0).forEach((t) => testes.push(['départ', t]));
    (ex.erreurs_typiques || []).forEach((err, k) => {
      nTyp++;
      const wt = `${w} › erreur typique ${k + 1} (${err.nom || '?'})`;
      let v;
      try { v = C.evaluer(src.id, pex, C.etatErreurTypique(pex, ex.solution, err)); } catch (e) { echec(wt, 'évaluation impossible : ' + e.message); return; }
      const d = v.principal_diagnostic || v.principal;
      const attendu = err.code || (ex.type === 'ordre' ? 'ORDRE_FAUX' : null);
      if (v.ok) { echec(wt, 'réussit alors qu\'elle devrait échouer'); return; }
      if (attendu && (!d || d.code !== attendu)) echec(wt, `code ${d ? d.code : 'aucun'} au lieu de ${attendu} (${resume(v)})`);
      if (err.champ && (!d || d.champ !== err.champ)) echec(wt, `désigne le champ ${d && d.champ} au lieu de ${err.champ}`);
      if (err.noeud && (!d || d.noeud !== err.noeud)) echec(wt, `désigne le nœud ${d && d.noeud} au lieu de ${err.noeud}`);
      if (err.objectif && v.principal_objectif !== err.objectif) echec(wt, `premier objectif en échec ${v.principal_objectif} au lieu de ${err.objectif}`);
      if (err.sous_type) { const r = v.champs[err.champ || (d && d.champ)]; if (!r || r.sous_type !== err.sous_type) echec(wt, `sous-type ${r && r.sous_type} au lieu de ${err.sous_type}`); }
      if (err.positions && JSON.stringify(v.positions) !== JSON.stringify(err.positions)) echec(wt, `positions ${JSON.stringify(v.positions)} au lieu de ${JSON.stringify(err.positions)}`);
      C.indices(pex, v).forEach((t) => testes.push(['erreur typique ' + (k + 1), t]));
      if (VERBEUX) console.log('    erreur typique « ' + err.nom + ' » → ' + resume(v));
    });
    for (const [origine, t] of testes) {
      const val = contientValeur(t, secrets);
      if (val) echec(w, `indice (${origine}) qui contient une valeur de la solution « ${val} » : ${t}`);
      if (ordreDansTexte(t, ex)) echec(w, `indice (${origine}) qui énonce l'ordre attendu : ${t}`);
    }
    // Figures : une valeur affichée qui est aussi une réponse donne la solution sans calcul.
    if (ex.type === 'calcul' && ex.solution && typeof ex.solution === 'object') {
      const sol = C.feuilles(ex.solution);
      const vues = valeursAffichees(ex);
      for (const k of Object.keys(sol)) {
        const v = C.canon(sol[k]);
        const champ = (ex.champs || []).find((c) => c.id === k.split('.')[0]);
        const donne = champ && champ.entree ? Object.values(champ.entree).map((x) => C.canon(String(x).split('/')[0])) : [];
        if (!v || /^\d$/.test(v) || ['oui', 'non'].includes(v) || donne.includes(v)) continue;
        const hit = vues.find(([, x]) => C.canon(x) === v);
        if (hit) echec(w, `le ${hit[0]} affiche « ${v} », qui est la réponse du champ ${k}`);
      }
    }
    if (ex.type === 'ordre') verifierPreuve(ex, w);
    const ok = nErr === avant;
    if (ok) nOk++;
    console.log(`  ${ok ? 'ok   ' : 'ÉCHEC'} ${ex.id} [${ex.type}] départ : ${resume(v0)} ; solution : ${vs.ok ? 'réussie' : 'échoue'} ; ${(ex.erreurs_typiques || []).length} erreurs typiques`);
  });
}

function controleReseau() {
  NetSim = require(path.join(ROOT, 'theme/sim/engine.js'));
  C = require(path.join(ROOT, 'theme/sim/ui.js')).core;
  verifierNoyauInterface('theme/sim/ui.js', C);
  /* Exemple de référence de theme/sim/MODULES.md §6.1 : contrôlé comme un module. */
  const REFERENCE = {
    fichier: 'MODULES.md §6.1',
    source: {
      id: 'exemple', titre: 'Exemple de MODULES.md', exercices: [{
        id: 'le-retour', titre: 'Le retour', type: 'topologie', oracle: true,
        consigne: 'a1 ne joint pas b1. Corrige la table de r2 pour que la réponse revienne.',
        topologie: {
          nodes: [
            { id: 'a1', x: 60, y: 120, interfaces: [{ name: 'eth0', addresses: ['10.1.0.10/24'] }], routes: ['default via 10.1.0.1'] },
            { id: 'r1', type: 'router', x: 220, y: 120, interfaces: [{ name: 'eth0', addresses: ['10.1.0.1/24'] }, { name: 'eth1', addresses: ['10.0.12.1/30'] }], routes: ['10.2.0.0/24 via 10.0.12.2'] },
            { id: 'r2', type: 'router', x: 380, y: 120, interfaces: [{ name: 'eth0', addresses: ['10.0.12.2/30'] }, { name: 'eth1', addresses: ['10.2.0.1/24'] }] },
            { id: 'b1', type: 'server', icone: 'web', x: 540, y: 120, interfaces: [{ name: 'eth0', addresses: ['10.2.0.10/24'] }], routes: ['default via 10.2.0.1'], services: [{ type: 'http', port: 80 }] },
          ],
          links: [{ a: 'a1:eth0', b: 'r1:eth0' }, { a: 'r1:eth1', b: 'r2:eth0' }, { a: 'r2:eth1', b: 'b1:eth0' }],
        },
        modifiable: [{ noeud: 'r2', champs: ['routes'] }],
        objectifs: [
          { id: 'ping', libelle: 'a1 joint b1 (ping)', type: 'ping', de: 'a1', vers: 'b1' },
          { id: 'web', libelle: 'a1 ouvre une connexion TCP vers b1:80', type: 'tcp', de: 'a1', vers: 'b1', port: 80 },
        ],
        envois: [{ libelle: 'traceroute a1 → b1', op: 'traceroute', de: 'a1', vers: 'b1' }],
        solution: { modifications: { r2: { routes: ['default via 10.0.12.1'] } } },
        erreurs_typiques: [{ nom: 'passerelle hors du lien', modifications: { r2: { routes: ['default via 10.1.0.1'] } }, code: 'PASSERELLE_HORS_SOUS_RESEAU', noeud: 'r2' }],
      }],
    },
  };
  REFERENCE.public = C.publier(REFERENCE.source);
  return { nom: 'réseau', reference: REFERENCE, verifierModule: verifierModuleReseau };
}

/* =========================================================================
 * 3. CONTRÔLE LINUX (theme/sim/linux/engine.js, contrat de MODULES.md « Autres moteurs »)
 * ========================================================================= */

/* Diagnostic principal d'un verdict : verdict.diagnostic, sinon celui du premier objectif
 * en échec. Localisé quand il a un code et un « ou » non vide. */
function principalLinux(v) {
  if (!v) return null;
  if (v.diagnostic) return v.diagnostic;
  const o = (v.objectifs || []).find((x) => !x.ok);
  return o ? o.diagnostic || null : null;
}
const ouNonVide = (ou) => !!ou && (typeof ou === 'string' ? ou.trim() !== '' : typeof ou === 'object' && Object.keys(ou).length > 0);
function resumeLinux(v) {
  const d = principalLinux(v);
  if (!d) return v && v.ok ? 'réussi' : 'échec sans diagnostic';
  return [d.code, typeof d.ou === 'object' ? Object.entries(d.ou || {}).map(([k, x]) => k + '=' + x).join(',') : d.ou].filter(Boolean).join(' · ');
}
/* Valeurs de la solution qu'aucun indice ne doit contenir : ses feuilles (core.feuilles, hors
 * « modifications »), plus, dans « modifications », les modes et les nombres de deux
 * chiffres ou plus. Un chemin ou un nom d'unité n'y est pas : c'est souvent l'emplacement. */
function valeursSecretesLinux(ex) {
  const out = new Set();
  const f = K.feuilles(ex.solution);
  for (const k of Object.keys(f)) {
    const v = K.canon(f[k]);
    if (!v || ['oui', 'non', 'true', 'false'].includes(v) || /^\d$/.test(v)) continue;
    out.add(v);
  }
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') Object.values(o).forEach(walk);
    else if (o !== null && o !== undefined) String(o).split(/[\s,;=]+/).forEach((t) => {
      if (/^\d{2,}$/.test(t) || /^[ugoa]*[+=-][rwxXst]+$/.test(t) || /^[r-][w-][xsStT-]([r-][w-][xsStT-]){2}$/.test(t)) out.add(t.toLowerCase());
    });
  };
  if (ex.solution && typeof ex.solution === 'object' && ex.solution.modifications) walk(ex.solution.modifications);
  return out;
}
/* Forme minimale d'un module Linux ; le détail par type d'exercice revient au moteur
 * (LinuxSim.exercise.verifierModule s'il existe) ou à l'interface (core.verifierModule). */
function formeLinux(src) {
  const err = [];
  const e = (w, m) => err.push((w ? w + ' : ' : '') + m);
  if (!src || typeof src !== 'object' || Array.isArray(src)) return ['le module doit être un dictionnaire'];
  for (const k of ['id', 'titre', 'exercices']) if (!src[k]) e('', 'champ « ' + k + ' » manquant');
  if (src.id && !/^[a-z0-9-]+$/.test(src.id)) e('', 'id de module mal formé : ' + src.id);
  const ids = new Set();
  (Array.isArray(src.exercices) ? src.exercices : []).forEach((ex, n) => {
    const w = 'exercice ' + (n + 1) + (ex && ex.id ? ' (' + ex.id + ')' : '');
    if (!ex || typeof ex !== 'object') { e(w, 'un exercice est un dictionnaire'); return; }
    for (const k of ['id', 'titre', 'type', 'consigne']) if (!ex[k]) e(w, 'champ « ' + k + ' » manquant');
    if (ex.id && !/^[a-z0-9-]+$/.test(ex.id)) e(w, 'id mal formé');
    if (ids.has(ex.id)) e(w, 'id en double'); ids.add(ex.id);
    const listes = ex.indices === undefined ? [] : Array.isArray(ex.indices) ? [ex.indices] : (typeof ex.indices === 'object' ? Object.values(ex.indices) : [null]);
    if (listes.some((l) => !Array.isArray(l) || l.length !== 3 || l.some((t) => typeof t !== 'string' || !t.trim()))) e(w, 'chaque jeu d\'indices compte exactement trois phrases');
    (ex.erreurs_typiques || []).forEach((t, k) => { if (!t || !t.code) e(w, 'erreur typique ' + (k + 1) + ' sans « code »'); if (t && t.reponse === undefined) e(w, 'erreur typique ' + (k + 1) + ' sans « reponse »'); });
  });
  return err;
}

/* Les moteurs « autres » (Linux, ML) partagent le même contrat (MODULES.md, « Autres moteurs ») :
 * <Global>.exercise.evaluate et <Global>.lint ; seuls le dossier, le nom et le global changent. */
function controleLinux() {
  return controleContrat({ nom: 'Linux', dossier: 'theme/sim/linux', global: 'LinuxSim', domaine: 'linux', contrat: 'theme/sim/MODULES.md' });
}
function controleML() {
  return controleContrat({ nom: 'ML', dossier: 'theme/sim/ml', global: 'MLSim', domaine: 'mlops', contrat: 'theme/sim/ml/MODULES.md' });
}
function controleContrat(cfg) {
  const dir = path.join(ROOT, cfg.dossier);
  const fEngine = path.join(dir, 'engine.js'), fUi = path.join(dir, 'ui.js');
  if (!existsSync(fEngine)) {
    console.error(`Le moteur ${cfg.nom} n'est pas encore installé : ${cfg.dossier}/engine.js est absent.\n`
      + `check_labo --domaine ${cfg.domaine} ne peut rien contrôler sans lui (contrat : ${cfg.contrat}, « Autres moteurs »).`);
    process.exit(2);
  }
  const LinuxSim = require(fEngine);
  const manque = [];
  if (!LinuxSim || !LinuxSim.exercise || typeof LinuxSim.exercise.evaluate !== 'function') manque.push(cfg.global + '.exercise.evaluate');
  if (!LinuxSim || typeof LinuxSim.lint !== 'function') manque.push(cfg.global + '.lint');
  if (manque.length) {
    console.error(`${cfg.dossier}/engine.js n'expose pas le contrat attendu : ` + manque.join(', ') + ` (${cfg.contrat}, « Autres moteurs »).`);
    process.exit(2);
  }
  let U = null;
  if (!existsSync(fUi)) echec(cfg.dossier + '/ui.js', `absent : l'interface ${cfg.nom} n'est pas encore écrite (les modules sont contrôlés avec le moteur seul)`);
  else {
    U = require(fUi).core || null;
    verifierNoyauInterface(cfg.dossier + '/ui.js', U);
  }
  const evaluer = (src, pex, reponse) => LinuxSim.exercise.evaluate(pex, reponse, { moduleId: src.id, core: K });

  function verifierModuleLinux(m) {
    const where = m.fichier;
    if (m.erreur) { echec(where, 'YAML illisible : ' + m.erreur); return; }
    const src = m.source, pub = m.public;
    formeLinux(src).forEach((e) => echec(where, e));
    if (typeof LinuxSim.exercise.verifierModule === 'function') (LinuxSim.exercise.verifierModule(src) || []).forEach((e) => echec(where, typeof e === 'string' ? e : e.message || JSON.stringify(e)));
    if (U && typeof U.verifierModule === 'function') (U.verifierModule(src) || []).forEach((e) => echec(where, e));
    if (!pub) return;
    const mm = /^(\d\d)-([a-z0-9-]+)\.yml$/.exec(m.fichier);
    if (!mm || mm[2] !== src.id) echec(where, 'le fichier doit s\'appeler NN-' + src.id + '.yml');
    const fuite = chercherCles(pub, SECRETS);
    if (fuite.length) echec(where, 'données publiées avec une clé secrète : ' + fuite.join(', '));
    verifierParite(where, src, pub);
    console.log(`${where} — ${src.titre} (${(src.exercices || []).length} exercices)`);
    (src.exercices || []).forEach((ex, i) => {
      const pex = pub.exercices[i];
      const w = `${where} › ${ex.id}`;
      nEx++;
      const avant = nErr;
      if (ex.solution === undefined) echec(w, 'pas de « solution »');
      let v0, vs;
      try { v0 = evaluer(src, pex, null); } catch (e) { echec(w, 'évaluation du départ impossible : ' + e.stack); return; }
      const d0 = principalLinux(v0);
      if (v0.ok) echec(w, 'l\'état de départ réussit déjà');
      else if (!d0 || !d0.code || !ouNonVide(d0.ou)) echec(w, 'l\'état de départ échoue sans diagnostic localisé (' + resumeLinux(v0) + ')');
      try { vs = evaluer(src, pex, ex.solution); } catch (e) { echec(w, 'évaluation de la solution impossible : ' + e.stack); return; }
      if (!vs.ok) echec(w, 'la solution échoue : ' + resumeLinux(vs));
      (vs.lint || []).filter((x) => x && x.gravite === 'erreur').forEach((x) => echec(w, 'la solution laisse une erreur de lint : ' + (x.code || '') + ' ' + (x.constat || '')));
      const secrets = valeursSecretesLinux(ex);
      const testes = indicesDuModule(ex).map((t) => ['module', t]);
      const indicesDe = (v) => { const d = principalLinux(v); return [].concat((d && d.indices) || [], (v && v.indices) || []).filter((t) => typeof t === 'string'); };
      indicesDe(v0).forEach((t) => testes.push(['départ', t]));
      (ex.erreurs_typiques || []).forEach((err, k) => {
        nTyp++;
        const wt = `${w} › erreur typique ${k + 1} (${err.nom || '?'})`;
        let v;
        try { v = evaluer(src, pex, err.reponse); } catch (e) { echec(wt, 'évaluation impossible : ' + e.message); return; }
        const d = principalLinux(v);
        if (v.ok) { echec(wt, 'réussit alors qu\'elle devrait échouer'); return; }
        if (err.code && (!d || d.code !== err.code)) echec(wt, `code ${d ? d.code : 'aucun'} au lieu de ${err.code} (${resumeLinux(v)})`);
        if (err.ou && typeof err.ou === 'object') for (const [cle, val] of Object.entries(err.ou)) {
          const vu = d && d.ou && typeof d.ou === 'object' ? d.ou[cle] : undefined;
          if (String(vu) !== String(val)) echec(wt, `désigne ${cle}=${vu} au lieu de ${cle}=${val}`);
        }
        if (err.objectif) { const o = (v.objectifs || []).find((x) => !x.ok); if (!o || o.id !== err.objectif) echec(wt, `premier objectif en échec ${o && o.id} au lieu de ${err.objectif}`); }
        indicesDe(v).forEach((t) => testes.push(['erreur typique ' + (k + 1), t]));
        if (VERBEUX) console.log('    erreur typique « ' + err.nom + ' » → ' + resumeLinux(v));
      });
      for (const [origine, t] of testes) {
        const val = contientValeur(t, secrets);
        if (val) echec(w, `indice (${origine}) qui contient une valeur de la solution « ${val} » : ${t}`);
      }
      const ok = nErr === avant;
      if (ok) nOk++;
      console.log(`  ${ok ? 'ok   ' : 'ÉCHEC'} ${ex.id} [${ex.type}] départ : ${resumeLinux(v0)} ; solution : ${vs.ok ? 'réussie' : 'échoue'} ; ${(ex.erreurs_typiques || []).length} erreurs typiques`);
    });
  }
  return { nom: cfg.nom, reference: null, verifierModule: verifierModuleLinux };
}

/* =========================================================================
 * Contrôle des pages construites, puis lancement
 * ========================================================================= */

/* La page construite ne doit contenir aucune clé secrète. */
function verifierPage(fichier, motif) {
  const p = path.join(SITE || ROOT, fichier);
  if (!existsSync(p)) { console.log(`${fichier} : absent (lance python3 build.py pour le contrôler)`); return; }
  const html = readFileSync(p, 'utf-8');
  const blocs = [...html.matchAll(motif)].map((x) => x[1]);
  let n = 0;
  const avant = nErr;
  for (const b of blocs) {
    let data;
    try { data = JSON.parse(b.replace(/<\\\//g, '</')); } catch (e) { echec(fichier, 'JSON du labo illisible'); continue; }
    if (!Array.isArray(data) || !data.length || !data[0].exercices) continue;
    n++;
    const fuite = chercherCles(data, SECRETS);
    if (fuite.length) echec(fichier, 'clés secrètes dans la page : ' + fuite.slice(0, 5).join(', '));
  }
  for (const k of SECRETS) if (html.includes('"' + k + '"')) echec(fichier, `la page contient la chaîne "${k}"`);
  console.log(`${fichier} : ${n} bloc(s) de données du labo, ${nErr === avant ? 'aucune clé secrète' : 'clés secrètes trouvées (voir plus bas)'}`);
}

const CONTROLES = { reseau: controleReseau, linux: controleLinux, ml: controleML };
if (!CONTROLES[MOTEUR]) {
  console.error(`moteur inconnu « ${MOTEUR} » ; moteurs connus : ${Object.keys(CONTROLES).join(', ')}`);
  process.exit(2);
}
const controle = CONTROLES[MOTEUR]();
const modules = charger();
if (!modules.length) console.log(`aucun module dans ${path.relative(ROOT, LDIR)}`);
[...(controle.reference ? [controle.reference] : []), ...modules].forEach(controle.verifierModule);
// labo-data pour le réseau, labo-<moteur>-data pour les autres (build.py, sim_ctx).
verifierPage(`docs/${DOMAINE}/labo.html`, /<script type="application\/json" id="labo-(?:[a-z]+-)?data"[^>]*>([\s\S]*?)<\/script>/g);
verifierPage('dist/sysbank.html', /<script type="application\/json"[^>]*>(\[\{"id"[\s\S]*?)<\/script>/g);

console.log(`\nSimulateur ${controle.nom} : ${modules.length} module(s)${controle.reference ? ' et l\'exemple de référence' : ''}, ${nEx} exercices, ${nTyp} erreurs typiques : ${nOk} exercices sans défaut.`);
if (nErr) {
  console.log(`\n${nErr} défaut(s) :`);
  echecs.forEach((e) => console.log('  - ' + e));
  process.exit(1);
}
console.log('Aucun défaut.');
