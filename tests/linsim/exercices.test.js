'use strict';
/* Types d'exercices, evaluate, contrôles d'auteur et extension du moteur. Les modules
 * d'exemple de tests/linsim/exemples/ (un par type) sont évalués comme le fait check_labo. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const H = require('./helpers.js');
const { LinuxSim, core, evaluer, principal, indicesPropres } = H;

const MODULES = H.chargerModules(path.join(__dirname, 'exemples'));

test('un module d\'exemple par type pris en charge', () => {
  const types = [...new Set(MODULES.flatMap((m) => m.exercices.map((e) => e.type)))].sort();
  assert.deepStrictEqual(types, ['arbre-fs', 'calcul', 'demarrage', 'ordre', 'panne', 'processus', 'redirections', 'ressources', 'unites-systemd']);
  assert.deepStrictEqual(Object.keys(LinuxSim.exercise.types).sort(), types);
});

for (const mod of MODULES) {
  for (const ex of mod.exercices) {
    test(`exemple ${mod.id} › ${ex.id} : départ, solution, erreurs typiques`, () => {
      assert.deepStrictEqual(LinuxSim.exercise.verifierModule(mod), []);
      const v0 = evaluer(mod, ex.id, null);
      assert.strictEqual(v0.ok, false);
      const d0 = principal(v0);
      assert.ok(d0 && d0.code && Object.keys(d0.ou).length, 'départ sans diagnostic localisé');
      assert.ok(indicesPropres(d0), JSON.stringify(d0.indices));
      const vs = evaluer(mod, ex.id, ex.solution);
      assert.strictEqual(vs.ok, true, JSON.stringify(principal(vs)));
      assert.deepStrictEqual((vs.lint || []).filter((x) => x.gravite === 'erreur'), []);
      for (const err of ex.erreurs_typiques || []) {
        const v = evaluer(mod, ex.id, err.reponse);
        assert.strictEqual(v.ok, false, err.nom);
        assert.strictEqual(principal(v).code, err.code, err.nom);
        assert.ok(indicesPropres(principal(v)), err.nom);
      }
    });
  }
}

test('la version publiée ne contient ni solution, ni erreurs typiques, ni preuve', () => {
  for (const mod of MODULES) {
    const pub = core.publier(mod);
    for (const ex of pub.exercices) for (const k of core.CLES_SECRETES) assert.ok(!(k in ex), k);
  }
});

const calc = MODULES.find((m) => m.id === 'demo-calcul');
test('calcul : chaque champ est vérifié à part ; bits faux désignés, jamais la valeur', () => {
  const v = evaluer(calc, 'modes-et-statuts', { a: '0750', b: '-rw-r-----', c: '0644', d: '137' });
  const a = v.objectifs.find((o) => o.id === 'a');
  assert.strictEqual(a.ok, false);
  assert.deepStrictEqual(a.bits, ['setuid']);
  assert.ok(v.objectifs.filter((o) => o.id !== 'a').every((o) => o.ok));
  assert.ok(!JSON.stringify(a.diagnostic).includes('4750'));
});
test('calcul : un champ faux rempli passe avant un champ vide', () => {
  const v = evaluer(calc, 'modes-et-statuts', { d: '9' });
  assert.strictEqual(principal(v).code, 'CALC_STATUT');
});
test('calcul : réponse lue par empreinte (question lecture)', () => {
  const mod = { id: 'm-lect', titre: 't', exercices: [{ id: 'l', titre: 't', type: 'calcul', consigne: 'c', champs: [{ id: 'pid', question: 'lecture', entree: { outil: 'lsof', ligne: 2, colonne: 'PID' } }], solution: { pid: '2001' } }] };
  assert.strictEqual(evaluer(mod, 'l', { pid: '2001' }).ok, true);
  const v = evaluer(mod, 'l', { pid: '2002' });
  assert.strictEqual(principal(v).code, 'CALC_FAUX');
  assert.strictEqual(principal(v).ou.genre, 'sortie');
});
test('calcul : prédiction d\'accès et d\'errno', () => {
  const sys = H.systeme([{ chemin: '/srv/t/p', type: 'd', mode: '0700' }, { chemin: '/srv/t/p/n', type: 'f', mode: '0644' }]);
  const champ = { id: 'e', question: 'errno', entree: { systeme: sys, acteur: 'alice', op: 'lire', chemin: '/srv/t/p/n' } };
  assert.ok(LinuxSim.calc.verifier(champ, 'EACCES', {}).ok);
  const r = LinuxSim.calc.verifier(champ, 'ENOENT', {});
  assert.strictEqual(r.diagnostic.code, 'FS_COMPOSANT_SANS_X');
  assert.ok(!r.diagnostic.indices.join(' ').includes('EACCES'));
  assert.strictEqual(LinuxSim.calc.verifier(champ, 'EPOUET', {}).diagnostic.code, 'CALC_SYNTAXE');
});
test('arbre-fs : saisie par commandes dans la console, contrôlée contre « modifiable »', () => {
  const ex = { id: 'c', type: 'arbre-fs', systeme: H.systeme([{ chemin: '/srv/t/n', type: 'f', mode: '0600', proprio: 'root', groupe: 'dev' }]),
    acteurs: [{ id: 'alice', utilisateur: 'alice' }], modifiable: [{ commandes: ['chmod', 'chgrp'] }],
    objectifs: [{ type: 'acces', acteur: 'alice', op: 'lire', chemin: '/srv/t/n' }] };
  assert.strictEqual(LinuxSim.exercise.evaluate(ex, { commandes: ['chmod 0640 /srv/t/n'] }).ok, true);
  assert.strictEqual(LinuxSim.exercise.evaluate(ex, { commandes: ['chmod g+r /srv/t/n'] }).ok, true);
  assert.strictEqual(principal(LinuxSim.exercise.evaluate(ex, { commandes: ['chown alice /srv/t/n'] })).code, 'OBJ_MODIF_INTERDITE');
});
test('arbre-fs : groupes de session, reconnexion par la console d\'un acteur', () => {
  const ex = { id: 'g', type: 'arbre-fs', console: 'alice-session',
    systeme: H.systeme([{ chemin: '/srv/t/n', type: 'f', mode: '0640', proprio: 'root', groupe: 'dev' }], { utilisateurs: [{ nom: 'alice', groupes: ['dev'] }] }),
    acteurs: [{ id: 'alice-session', utilisateur: 'alice', groupes_session: [] }], modifiable: [{ commandes: ['reconnexion'] }],
    objectifs: [{ type: 'acces', acteur: 'alice-session', op: 'lire', chemin: '/srv/t/n' }] };
  assert.strictEqual(principal(LinuxSim.exercise.evaluate(ex, null)).code, 'FS_GROUPE_SESSION_PERIMEE');
  assert.strictEqual(LinuxSim.exercise.evaluate(ex, { commandes: ['reconnexion'] }).ok, true);
});
test('processus : lignes modifiables par rang, autres refusées', () => {
  const ex = { id: 'p', type: 'processus', depart: H.depart(), programme: [{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1000, action: 'exit' }, { t: 3, pid: 900, action: 'sommeil' }],
    modifiable: { programme: [3], actions: ['wait', 'sommeil'] }, objectifs: [{ type: 'aucun-zombie' }] };
  assert.strictEqual(LinuxSim.exercise.evaluate(ex, { modifications: { programme: { 3: { action: 'wait' } } } }).ok, true);
  assert.strictEqual(principal(LinuxSim.exercise.evaluate(ex, { modifications: { programme: { 2: null } } })).code, 'OBJ_MODIF_INTERDITE');
  assert.strictEqual(principal(LinuxSim.exercise.evaluate(ex, { modifications: { programme: { 3: { action: 'kill', cible: 1000 } } } })).code, 'OBJ_MODIF_INTERDITE');
});
test('redirections : la ligne vide et la ligne illisible échouent avec un diagnostic localisé', () => {
  const ex = { id: 'r', type: 'redirections', systeme: H.systeme([]), objectifs: [{ type: 'terminal', vide: true }] };
  assert.strictEqual(principal(LinuxSim.exercise.evaluate(ex, { ligne: '' })).code, 'REDIR_SYNTAXE');
  assert.strictEqual(principal(LinuxSim.exercise.evaluate(ex, { ligne: 'echo x' })).code, 'SHELL_TERMINAL');
  assert.strictEqual(LinuxSim.exercise.evaluate(ex, { ligne: 'echo x > /dev/null' }).ok, true);
});
test('panne : diagnostic faux → indice vers un outil, objectifs cochés sans point de panne coloré', () => {
  const mod = MODULES.find((m) => m.id === 'demo-panne');
  const v = evaluer(mod, 'disque-plein', { diagnostic: { objet: '/var', cause: 'inodes' }, commandes: [': > /proc/2001/fd/3'] });
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.diagnostic.code, 'PANNE_DIAGNOSTIC');
  assert.strictEqual(v.diagnostic.ou.outil, 'lsof');
  assert.ok(v.objectifs.every((o) => o.ok && o.diagnostic === null));
  const outils = evaluer(mod, 'disque-plein', { diagnostic: { objet: 'pid:2001', cause: 'supprime-ouvert' }, commandes: ['df -h', 'lsof +L1', ': > /proc/2001/fd/3'] });
  assert.strictEqual(outils.ok, true);
  assert.deepStrictEqual(outils.compteurs, { df: 1, lsof: 1, truncate: 1 });
});
test('evaluate : type inconnu → EX_FORME', () => {
  assert.strictEqual(LinuxSim.exercise.evaluate({ type: 'nimporte' }, null).diagnostic.code, 'EX_FORME');
});

test('verifierModule : mode non cité, question et objectif inconnus, figure qui montre la réponse, preuve fausse', () => {
  const mod = { id: 'x', exercices: [
    { id: 'a', type: 'arbre-fs', systeme: { arbre: [{ chemin: '/srv/x', type: 'd', mode: 493 }] }, objectifs: [{ type: 'voler' }] },
    { id: 'b', type: 'calcul', champs: [{ id: 'q', question: 'devinette' }] },
    { id: 'c', type: 'calcul', visuel: { grille: '0750' }, champs: [{ id: 'q', question: 'mode-octal', entree: { symbolique: '-rwxr-x---' } }], solution: { q: '750' } },
    { id: 'd', type: 'ordre', elements: [{ id: 'b' }, { id: 'a' }], solution: ['b', 'a'] },
    Object.assign({}, MODULES.find((m) => m.id === 'demo-ordre').exercices[0], { id: 'e', solution: ['exec', 'fork', 'exit', 'recolte'] }),
  ] };
  const e = LinuxSim.exercise.verifierModule(mod).join('\n');
  assert.match(e, /mode écrit sans guillemets/);
  assert.match(e, /type inconnu voler/);
  assert.match(e, /question inconnue devinette/);
  assert.match(e, /figure \(visuel.grille\) montre une valeur de la solution/);
  assert.match(e, /déjà affichés dans l'ordre de la solution/);
  assert.match(e, /preuve_moteur : le moteur donne l'ordre fork → exec → exit → recolte/);
});
test('lint : erreurs (non simulable) et avertissements (piège pédagogique)', () => {
  const l = LinuxSim.lint({ systeme: { arbre: [
    { chemin: '/srv/x', type: 'd', mode: '0755', proprio: 'zoe' },
    { chemin: '/srv/x/s.sh', type: 'f', mode: '4755', interpreteur: '/bin/sh' },
    { chemin: '/srv/x/l', type: 'l', cible: 'l' },
  ] } });
  const par = (c) => l.find((x) => x.code === c);
  assert.strictEqual(par('FS_COMPTE_INCONNU').gravite, 'erreur');
  assert.strictEqual(par('FS_SETUID_SCRIPT').gravite, 'avertissement');
  assert.strictEqual(par('FS_BOUCLE_LIENS').gravite, 'avertissement');
  const p = LinuxSim.lint({ depart: H.depart(), programme: [{ t: 1, pid: 900, action: 'voler' }, { t: 2, pid: 4242, action: 'exit' }, { t: 3, pid: 900, action: 'disposition', signal: 'KILL', valeur: 'ignore' }] });
  assert.deepStrictEqual(p.map((x) => x.code), ['PROC_ERREUR', 'PROC_ABSENT', 'SIG_NON_INTERCEPTABLE']);
  assert.strictEqual(LinuxSim.lint({ ligne: 'a ; b' })[0].code, 'REDIR_SYNTAXE');
});

test('extension : un sous-système déclare diagnostics, objectifs, questions, commandes, type d\'exercice, preuve et crochet de machine', () => {
  const L = require('../../theme/sim/linux/engine.js');
  L.register({
    nom: 'essai-ext',
    diagnostics: { ESSAI_COMPTEUR: { type: 'essai', categorie: 'essai', titre: 'Compteur trop bas', indices: ['Regarde {id}.', 'Un compteur doit atteindre le seuil.', 'Que manque-t-il au compteur ?'] } },
    objectifs: { 'essai-seuil': (ctx, o) => (ctx.machine.essai >= o.min ? { ok: true } : { ok: false, constat: 'bas', diagnostic: L.diag.make('ESSAI_COMPTEUR', { genre: 'champ', id: 'essai' }, 'bas') }) },
    questions: { 'essai-double': (e) => ({ valeur: 2 * e.n, saisie: 'nombre' }) },
    commandes: { essai: { outil: () => 'essai', modifie: true, executer: (m) => { m.essai += 1; return { lignes: ['ok'], statut: 0 }; } } },
    exercices: { 'essai-type': (ex, rep) => ({ ok: rep === 'oui', objectifs: [], lint: [] }) },
    preuves: { essai: (ex) => ex.preuve_moteur.essai },
    machine: (m) => { m.essai = 0; },
  });
  assert.throws(() => L.register({ nom: 'essai-ext' }), /déjà enregistré/);
  assert.throws(() => L.register({ nom: 'essai-ext-2', diagnostics: { FS_STICKY: { type: 'x', categorie: 'x', titre: 'x', indices: ['a', 'b', 'c'] } } }), /déjà défini/);
  assert.ok(L.sousSystemes.some((s) => s.nom === 'essai-ext'));
  const m = L.machine.construire({ systeme: {} });
  assert.strictEqual(m.essai, 0);
  L.term.executer(m, 'essai');
  assert.strictEqual(L.goals.check({ machine: m }, { type: 'essai-seuil', min: 2 }).diagnostic.code, 'ESSAI_COMPTEUR');
  assert.ok(L.calc.verifier({ id: 'q', question: 'essai-double', entree: { n: 21 } }, '42', {}).ok);
  assert.strictEqual(L.exercise.evaluate({ type: 'essai-type' }, 'oui').ok, true);
  assert.deepStrictEqual(L.exercise.verifierPreuve({ preuve_moteur: { essai: ['a', 'b'] }, solution: ['a', 'b'] }), []);
});
