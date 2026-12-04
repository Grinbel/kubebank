'use strict';
/* Fabriques partagées par les tests du moteur Linux. */
const path = require('path');
const { execFileSync } = require('child_process');
const LinuxSim = require('../../theme/sim/linux/engine.js');
const core = require('../../theme/sim/core.js');

const ROOT = path.join(__dirname, '..', '..');

/* Un petit système au format arbre-fs, sur la machine de labo (alice dans dev, bob hors de dev). */
function systeme(arbre, extra) {
  return Object.assign({
    utilisateurs: [{ nom: 'alice', groupes: ['dev'] }, { nom: 'bob', groupes: [] }],
    groupes: [{ nom: 'dev' }],
    arbre: [{ chemin: '/srv/t', type: 'd', mode: '0755', proprio: 'root', groupe: 'root' }].concat(arbre || []),
  }, extra || {});
}
function sys(arbre, extra) { return LinuxSim.fs.construire(systeme(arbre, extra)); }
function cred(s, acteur) { return LinuxSim.fs.cred(s, typeof acteur === 'string' ? { id: acteur, utilisateur: acteur } : acteur); }
/* Opération par un acteur, sur une copie du système. */
function op(s, acteur, nom, args) { return LinuxSim.fs.operer(LinuxSim.fs.copier(s), cred(s, acteur), nom, args); }
/* Objectif évalué sur un système (arbre-fs) ou une trace (processus) ou une ligne (redirections). */
function goalFs(systemeDef, acteurs, objectif) {
  const s = LinuxSim.fs.construire(systemeDef);
  const credDe = (id) => LinuxSim.fs.cred(s, (acteurs || []).find((a) => a.id === id) || { id, utilisateur: id });
  return LinuxSim.goals.check({ sys: s, sys0: LinuxSim.fs.construire(systemeDef), credDe }, objectif);
}
function goalProc(scenario, objectif) {
  return LinuxSim.goals.check({ trace: LinuxSim.proc.simuler(scenario) }, objectif);
}
function goalShell(ligne, options, objectif) {
  const shell = LinuxSim.shell.executer(ligne, options || {});
  const o = objectif.type === 'statut' ? Object.assign({}, objectif, { type: 'shell-statut' }) : objectif.type === 'descripteur' ? Object.assign({}, objectif, { type: 'shell-descripteur' }) : objectif;
  return LinuxSim.goals.check({ shell }, o);
}
/* Départ de frise : PID 1 qui récolte, un processus 900. */
function depart(p900, autres) {
  return { pid_base: 1000, processus: [{ pid: 1, comm: 'systemd', recolte: true }, Object.assign({ pid: 900, ppid: 1, comm: 'prog' }, p900 || {})].concat(autres || []) };
}
/* Publie un module comme build.py et évalue un exercice. */
function evaluer(mod, exId, reponse) {
  const pub = core.publier(mod);
  const ex = pub.exercices.find((e) => e.id === exId);
  return LinuxSim.exercise.evaluate(ex, reponse, { moduleId: mod.id, core });
}
function principal(v) {
  if (!v) return null;
  if (v.diagnostic) return v.diagnostic;
  const o = (v.objectifs || []).find((x) => !x.ok);
  return o ? o.diagnostic : null;
}
/* Règle pédagogique : trois indices, sans mode octal, sans nom d'errno, sans chaîne de mode. */
function indicesPropres(d) {
  if (!d || !Array.isArray(d.indices) || d.indices.length !== 3) return false;
  /* Les nombres de l'emplacement (PID, descripteur, rang) sont permis : ils désignent l'endroit. */
  const lieux = Object.values(d.ou || {}).map(String);
  const sansLieux = (h) => h.replace(/\d+/g, (n) => (lieux.indexOf(n) >= 0 ? '#' : n));
  return d.indices.map(sansLieux).every((h) => typeof h === 'string' && h.trim() && !/\b0?[0-7]{3,4}\b/.test(h) && !/\bE[A-Z]{3,}\b/.test(h) && !/[r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-]/.test(h) && !/\{[a-z]+\}/.test(h));
}
/* Modules YAML lus par build.py, comme check_labo. */
function chargerModules(dossier) {
  const py = [
    'import json, sys, pathlib', 'sys.path.insert(0, sys.argv[1])', 'import yaml',
    'out = [yaml.safe_load(f.read_text(encoding="utf-8")) for f in sorted(pathlib.Path(sys.argv[2]).glob("*.yml"))]',
    'print(json.dumps(out, ensure_ascii=False, default=str))',
  ].join('\n');
  return JSON.parse(execFileSync('python3', ['-c', py, ROOT, dossier], { encoding: 'utf-8' }));
}

module.exports = { LinuxSim, core, ROOT, systeme, sys, cred, op, goalFs, goalProc, goalShell, depart, evaluer, principal, indicesPropres, chargerModules };
