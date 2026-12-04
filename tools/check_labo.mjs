#!/usr/bin/env node
/* Contrôle des modules du simulateur réseau (content/<domaine>/labo/NN-<id>.yml).
 *
 * Pour chaque exercice : forme ; l'état de départ échoue avec un diagnostic localisé ; la
 * solution de référence réussit, évaluée comme dans le navigateur à partir des données
 * publiées (empreintes, sans la solution) ; aucun indice ne contient une valeur de la
 * solution ; chaque erreur typique produit le code attendu, à l'endroit attendu ;
 * preuve_moteur confirme l'ordre ; la page construite ne contient aucune clé secrète.
 *
 * Usage : node tools/check_labo.mjs [--domaine reseau] [--dossier chemin] [--verbeux]
 *   --domaine : le domaine dont on lit content/<domaine>/labo (reseau par défaut) ;
 *   --dossier : lit les modules d'un autre dossier (pour essayer un brouillon) ;
 *   --verbeux : affiche le diagnostic obtenu pour chaque erreur typique ;
 *   --site    : dossier qui contient docs/ et dist/ à contrôler (la racine du dépôt par défaut).
 * Le format est décrit dans theme/sim/MODULES.md.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NetSim = require(path.join(ROOT, 'theme/sim/engine.js'));
const { core: C } = require(path.join(ROOT, 'theme/sim/ui.js'));

const args = process.argv.slice(2);
const DOMAINE = args.includes('--domaine') ? args[args.indexOf('--domaine') + 1] : 'reseau';
const VERBEUX = args.includes('--verbeux');
const SITE = args.includes('--site') ? path.resolve(args[args.indexOf('--site') + 1]) : null;
const LDIR = args.includes('--dossier') ? path.resolve(args[args.indexOf('--dossier') + 1]) : path.join(ROOT, 'content', DOMAINE, 'labo');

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

const SECRETS = C.CLES_SECRETES;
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
function contientValeur(texte, valeurs) {
  const t = sansAccents(texte);
  for (const v of valeurs) {
    const re = new RegExp('(^|[^0-9a-z./:])' + echapper(sansAccents(v)) + '($|[^0-9a-z/:]|\\.(?![0-9]))', 'i');
    if (re.test(t)) return v;
  }
  return null;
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

function verifierModule(m) {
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
  // Parité des empreintes : build.py et ui.js doivent calculer la même chose.
  const js = C.publier(src);
  (pub.exercices || []).forEach((e, i) => {
    if (JSON.stringify(e.empreintes || {}) !== JSON.stringify((js.exercices[i] || {}).empreintes || {})) echec(where + ' ' + e.id, 'empreintes différentes entre build.py et ui.js');
  });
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

const modules = charger();
if (!modules.length) console.log(`aucun module dans ${path.relative(ROOT, LDIR)}`);
[REFERENCE, ...modules].forEach(verifierModule);
verifierPage(`docs/${DOMAINE}/labo.html`, /<script type="application\/json" id="labo-data">([\s\S]*?)<\/script>/g);
verifierPage('dist/sysbank.html', /<script type="application\/json"[^>]*>(\[\{"id"[\s\S]*?)<\/script>/g);

console.log(`\n${modules.length} module(s) et l'exemple de référence, ${nEx} exercices, ${nTyp} erreurs typiques : ${nOk} exercices sans défaut.`);
if (nErr) {
  console.log(`\n${nErr} défaut(s) :`);
  echecs.forEach((e) => console.log('  - ' + e));
  process.exit(1);
}
console.log('Aucun défaut.');
