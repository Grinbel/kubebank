'use strict';
/* Redirections et tubes d'une ligne de shell (M07), comparés au comportement de bash 5.2
 * relevé dans la VM de labo. */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim, systeme } = require('./helpers.js');

const SYS = systeme([
  { chemin: '/srv/t', type: 'd', mode: '0777' },
  { chemin: '/srv/t/root-seul', type: 'f', mode: '0644', proprio: 'root' },
  { chemin: '/srv/t/data', type: 'f', mode: '0644', contenu: 'b\na\nc\n' },
], { arbre: [{ chemin: '/srv/t', type: 'd', mode: '0777' }, { chemin: '/srv/t/root-seul', type: 'f', mode: '0644', proprio: 'root', groupe: 'root' }, { chemin: '/srv/t/data', type: 'f', mode: '0644', contenu: 'b\na\nc\n' }] });
const sh = (ligne, o) => LinuxSim.shell.executer(ligne, Object.assign({ systeme: SYS, acteur: { utilisateur: 'alice', cwd: '/srv/t' } }, o || {}));
const contenu = (r, c) => { const x = LinuxSim.fs.resoudre(r.sys, LinuxSim.fs.credRoot(), c, { suivre: true }); return x.ok ? r.sys.inodes[x.ino].contenu || '' : null; };

test('analyse : étages, mots et redirections avec leur rang', () => {
  const a = LinuxSim.shell.analyser('ls -l x 2>&1 >out | grep y 2>/dev/null');
  assert.deepStrictEqual(a.erreurs, []);
  assert.strictEqual(a.etages.length, 2);
  assert.deepStrictEqual(a.etages[0].mots, ['ls', '-l', 'x']);
  assert.deepStrictEqual(a.etages[0].redirs.map((r) => [r.rang, r.fd, r.dup !== undefined ? '&' + r.dup : r.cible]), [[1, 2, '&1'], [2, 1, 'out']]);
  assert.ok(LinuxSim.shell.analyser('a && b').erreurs.length > 0);
});
test('ordre des redirections : > f 2>&1 contre 2>&1 > f (bash(1), « REDIRECTION »)', () => {
  const bon = sh('ls absent > out 2>&1');
  assert.strictEqual(bon.sortieTerminal, '');
  assert.strictEqual(contenu(bon, '/srv/t/out'), "ls: cannot access 'absent': No such file or directory\n");
  assert.strictEqual(bon.statut, 2);
  const inverse = sh('ls absent 2>&1 > out');
  assert.strictEqual(inverse.sortieTerminal, "ls: cannot access 'absent': No such file or directory\n");
  assert.strictEqual(contenu(inverse, '/srv/t/out'), '');
});
test('redirection refusée : message sur la sortie d\'erreur courante, commande non lancée (VM : echo x 2>e1 >/root-seul écrit dans e1)', () => {
  const r = sh('echo x 2>e1 >/srv/t/root-seul');
  assert.strictEqual(r.statut, 1);
  assert.strictEqual(r.sortieTerminal, '');
  assert.strictEqual(contenu(r, '/srv/t/e1'), 'bash: /srv/t/root-seul: Permission denied\n');
  assert.strictEqual(contenu(r, '/srv/t/root-seul'), '');
});
test('sudo n\'élève pas la redirection ; sudo sh -c, oui (sudo(8))', () => {
  const r = sh('sudo echo x > /srv/t/root-seul');
  assert.strictEqual(r.statut, 1);
  assert.match(r.sortieTerminal, /Permission denied/);
  const ok = sh("sudo sh -c 'echo x > /srv/t/root-seul'");
  assert.strictEqual(ok.statut, 0);
  assert.strictEqual(contenu(ok, '/srv/t/root-seul'), 'x\n');
  const tee = sh('echo x | sudo tee /srv/t/root-seul > /dev/null');
  assert.strictEqual(tee.statut, 0);
  assert.strictEqual(tee.sortieTerminal, '');
  assert.strictEqual(contenu(tee, '/srv/t/root-seul'), 'x\n');
});
test('SIGPIPE : yes | head -n 1 donne PIPESTATUS 141 0, et 141 avec pipefail (VM)', () => {
  const r = sh('yes | head -n 1');
  assert.deepStrictEqual(r.pipestatus, [141, 0]);
  assert.strictEqual(r.statut, 0);
  assert.strictEqual(r.sortieTerminal, 'y\n');
  assert.strictEqual(sh('yes | head -n 1', { pipefail: true }).statut, 141);
});
test('producteur sans fin dont le lecteur lit tout : la ligne ne se termine pas', () => {
  const r = sh('yes | sort');
  assert.strictEqual(r.statut, null);
  assert.strictEqual(r.etages[0].sansFin, true);
});
test('pipefail : statut de la dernière commande non nulle (bash(1), « Pipelines »)', () => {
  assert.strictEqual(sh('false | true').statut, 0);
  assert.strictEqual(sh('false | true', { pipefail: true }).statut, 1);
  assert.strictEqual(sh('cat data | grep z').statut, 1);
});
test('tubes et entrées : sort < data | head -n 2', () => {
  const r = sh('sort < data | head -n 2');
  assert.strictEqual(r.sortieTerminal, 'a\nb\n');
  assert.deepStrictEqual(r.pipestatus, [0, 0]);
  assert.strictEqual(r.etages[0].fds['0'], '/srv/t/data');
  assert.match(r.etages[0].fds['1'], /^pipe:/);
});
test('&> envoie les deux sorties ; >> ajoute ; >&- ferme', () => {
  const r = sh('ls data absent &> tout');
  assert.strictEqual(contenu(r, '/srv/t/tout'), "ls: cannot access 'absent': No such file or directory\ndata\n");
  const a = sh('echo un >> data', { acteur: { utilisateur: 'root', cwd: '/srv/t' } });
  assert.strictEqual(contenu(a, '/srv/t/data'), 'b\na\nc\nun\n');
  const f = sh('echo x >&-');
  assert.strictEqual(f.statut, 1);
  assert.match(f.sortieTerminal, /write error: Bad file descriptor/);
});
test('commande inconnue : 127 ; grep sans correspondance : 1 ; ls d\'un absent : 2 (VM)', () => {
  assert.strictEqual(sh('frobnique').statut, 127);
  assert.strictEqual(sh('grep z data').statut, 1);
  assert.strictEqual(sh('ls absent').statut, 2);
});
test('sh -c : la sous-ligne écrit là où pointent les descripteurs de l\'étage appelant', () => {
  const r = sh("sh -c 'echo a; echo b' > out");
  assert.ok(r.statut === 2 || r.statut === 0);
  const r2 = sh("sh -c 'echo a | cat' > out2");
  assert.strictEqual(contenu(r2, '/srv/t/out2'), 'a\n');
  assert.strictEqual(r2.sortieTerminal, '');
});
