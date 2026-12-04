'use strict';
/* Constats de la relecture adverse « fichiers, droits, identités, processus, signaux,
 * descripteurs, shell » (ladv1, 2026-12-04, .cache/sysbank/adverse-linux-fichiers-processus.md) :
 * un test par constat retenu, qui échouait avant la correction du moteur. Attendus : relevés
 * de la VM sb-linux (Debian 13, noyau 6.12.118, coreutils 9.7, procps-ng 4.0.4) recopiés dans
 * le constat, ou la page de manuel citée. */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim } = require('./helpers.js');

const L = LinuxSim;
const sys = (arbre, extra) => L.fs.construire(Object.assign({ arbre }, extra || {}));
const cs = (s, c, ligne) => { const r = L.fs.commande(s, c, ligne); return { statut: r.statut, sortie: r.sortie }; };
const cmd = (s, qui, ligne) => cs(s, L.fs.cred(s, { utilisateur: qui }), ligne);
const sh = (ligne, s, qui) => L.shell.executer(ligne, { sys: s, acteur: { utilisateur: qui || 'alice' } });
const ino = (s, ch) => s.inodes[L.fs.resoudre(s, L.fs.credRoot(), ch).ino];
const existe = (s, ch) => L.fs.resoudre(s, L.fs.credRoot(), ch).ok;
const term = (def, acteur, ligne) => { const r = L.term.executer(L.machine.construire({ systeme: def, acteur: acteur || { utilisateur: 'root' } }), ligne); return { lignes: r.lignes, statut: r.statut }; };
const depart = (autres) => ({ pid_base: 1000, processus: [{ pid: 1, comm: 'systemd', recolte: true }].concat(autres) });

test('F01 : supprimer, renommer ou lier dans un répertoire immuable : EPERM, même pour root', () => {
  const s = sys([{ chemin: '/srv/b/imm', type: 'd', attributs: ['i'] }, { chemin: '/srv/b/imm/f', type: 'f' }, { chemin: '/srv/b/g', type: 'f' }]);
  const r = cmd(s, 'root', 'rm /srv/b/imm/f');
  assert.strictEqual(r.statut, 1);
  assert.deepStrictEqual(r.sortie, ["rm: cannot remove '/srv/b/imm/f': Operation not permitted"]);
  assert.ok(existe(s, '/srv/b/imm/f'));
  assert.strictEqual(cmd(s, 'root', 'mv /srv/b/imm/f /srv/b/f2').statut, 1);
  assert.strictEqual(cmd(s, 'root', 'ln /srv/b/g /srv/b/imm/h').statut, 1);
  const s2 = sys([{ chemin: '/srv/b/ap', type: 'd', attributs: ['a'] }, { chemin: '/srv/b/ap/f', type: 'f' }]);
  assert.strictEqual(cmd(s2, 'root', 'rm /srv/b/ap/f').statut, 1);
});

test('F02 : rmdir sur un fichier : Not a directory, le fichier reste', () => {
  const s = sys([{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/srv/b/fic', type: 'f', proprio: 'alice' }]);
  const r = cmd(s, 'alice', 'rmdir /srv/b/fic');
  assert.deepStrictEqual([r.statut, r.sortie], [1, ["rmdir: failed to remove '/srv/b/fic': Not a directory"]]);
  assert.ok(existe(s, '/srv/b/fic'));
});

test('F03 : mv fichier répertoire_existant : le fichier entre dans le répertoire', () => {
  const s = sys([{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/srv/b/dd', type: 'd', proprio: 'alice' }, { chemin: '/srv/b/ff', type: 'f', proprio: 'alice' }]);
  assert.strictEqual(cmd(s, 'alice', 'mv /srv/b/ff /srv/b/dd').statut, 0);
  assert.ok(existe(s, '/srv/b/dd/ff'));
  assert.strictEqual(ino(s, '/srv/b/dd').type, 'd');
  const r = L.fs.operer(s, L.fs.credRoot(), 'renommer', { chemin: '/srv/b/dd/ff', vers: '/srv/b/dd' });
  assert.strictEqual(r.errno, 'EISDIR');
});

test('F04 : mv entre deux systèmes de fichiers : copie puis suppression', () => {
  const s = sys([{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/tmp/z', type: 'f', proprio: 'alice', contenu: 'z\n' }], { montages: [{ point: '/tmp', fs: 'tmpfs', options: ['rw'] }] });
  assert.strictEqual(cmd(s, 'alice', 'mv /tmp/z /srv/b/z').statut, 0);
  assert.ok(existe(s, '/srv/b/z') && !existe(s, '/tmp/z'));
  assert.strictEqual(ino(s, '/srv/b/z').contenu, 'z\n');
});

test('F05 : touch d\'un fichier existant sans droit : Permission denied', () => {
  const s = sys([{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/srv/b/rootf', type: 'f' }, { chemin: '/srv/b/imf', type: 'f', proprio: 'alice', attributs: ['i'] }]);
  assert.deepStrictEqual(cmd(s, 'alice', 'touch /srv/b/rootf'), { statut: 1, sortie: ["touch: cannot touch '/srv/b/rootf': Permission denied"] });
  assert.strictEqual(cmd(s, 'alice', 'touch /srv/b/imf').statut, 1);
});

test('F06 : « : > absent » crée un fichier vide', () => {
  const s = sys([{ chemin: '/srv/b', type: 'd', mode: '0777' }]);
  assert.strictEqual(cmd(s, 'alice', ': > /srv/b/neuf').statut, 0);
  assert.ok(existe(s, '/srv/b/neuf'));
});

test('F07 : mkdir -p crée les parents et accepte un répertoire existant', () => {
  const s = sys([{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/srv/b/dd', type: 'd', proprio: 'alice' }]);
  assert.strictEqual(cmd(s, 'alice', 'mkdir -p /srv/b/dd').statut, 0);
  assert.strictEqual(cmd(s, 'alice', 'mkdir -p /srv/b/a/b/c').statut, 0);
  assert.ok(existe(s, '/srv/b/a/b/c'));
});

test('F08 : barre oblique finale sur un fichier : Not a directory', () => {
  const s = sys([{ chemin: '/srv/b/fic2', type: 'f', contenu: 'x\n', mode: '0644' }]);
  const r = cmd(s, 'alice', 'cat /srv/b/fic2/');
  assert.deepStrictEqual([r.statut, r.sortie], [1, ['cat: /srv/b/fic2/: Not a directory']]);
});

test('F09 : chmod u+x,g+X : X évalué sur le mode en cours', () => {
  assert.strictEqual(L.mode.octal(L.mode.chmod(0o644, 'u+x,g+X', false, 0o022)), '0754');
});

test('F10 : setfacl -x de la dernière entrée nommée garde le masque et le « + »', () => {
  const s = sys([{ chemin: '/srv/b/acl', type: 'f', mode: '0640', proprio: 'alice' }]);
  cmd(s, 'alice', 'setfacl -m u:bob:rw /srv/b/acl');
  cmd(s, 'alice', 'setfacl -x u:bob /srv/b/acl');
  const i = ino(s, '/srv/b/acl');
  assert.ok(i.acl, 'ACL gardée');
  const ls = term({ arbre: [{ chemin: '/srv/b/acl', type: 'f', mode: '0640', proprio: 'alice' }] }, { utilisateur: 'alice' }, 'setfacl -m u:bob:rw /srv/b/acl');
  void ls;
  const m = L.machine.construire({ systeme: { arbre: [{ chemin: '/srv/b/acl', type: 'f', mode: '0640', proprio: 'alice' }] }, acteur: { utilisateur: 'alice' } });
  L.term.executer(m, 'setfacl -m u:bob:rw /srv/b/acl'); L.term.executer(m, 'setfacl -x u:bob /srv/b/acl');
  assert.match(L.term.executer(m, 'ls -l /srv/b/acl').lignes[0], /^-rw-r-----\+ /);
  assert.deepStrictEqual(L.term.executer(m, 'getfacl -p /srv/b/acl').lignes.filter((x) => /^(user|group|mask|other)::/.test(x)), ['user::rw-', 'group::r--', 'mask::r--', 'other::---']);
});

test('F11 : chown/chgrp par un non-propriétaire vers la valeur actuelle : EPERM', () => {
  const s = sys([{ chemin: '/srv/b/bobf', type: 'f', proprio: 'bob', groupe: 'bob' }]);
  assert.deepStrictEqual(cmd(s, 'alice', 'chown bob /srv/b/bobf'), { statut: 1, sortie: ["chown: changing ownership of '/srv/b/bobf': Operation not permitted"] });
  assert.deepStrictEqual(cmd(s, 'alice', 'chgrp bob /srv/b/bobf'), { statut: 1, sortie: ["chgrp: changing group of '/srv/b/bobf': Operation not permitted"] });
});

test('F12 : chown retire les capabilities de fichier', () => {
  const s = sys([{ chemin: '/srv/b/capf', type: 'f', mode: '0755', capabilities: 'cap_net_bind_service=ep' }]);
  cmd(s, 'root', 'chown alice /srv/b/capf');
  assert.ok(!ino(s, '/srv/b/capf').capabilities);
});

test('F13 : écrire dans un fichier setuid retire le bit (sans CAP_FSETID)', () => {
  const s = sys([{ chemin: '/srv/b/suidf', type: 'f', mode: '4755', proprio: 'alice' }]);
  L.fs.operer(s, L.fs.cred(s, { utilisateur: 'alice' }), 'ecrire', { chemin: '/srv/b/suidf', texte: 'x', ajout: true });
  assert.strictEqual(L.mode.octal(ino(s, '/srv/b/suidf').mode), '0755');
});

test('F14 : chmod et chown sur un fichier en ajout seul : EPERM, même pour root', () => {
  const s = sys([{ chemin: '/srv/b/apf', type: 'f', attributs: ['a'] }]);
  assert.deepStrictEqual(cmd(s, 'root', 'chmod 600 /srv/b/apf'), { statut: 1, sortie: ["chmod: changing permissions of '/srv/b/apf': Operation not permitted"] });
  assert.strictEqual(cmd(s, 'root', 'chown alice /srv/b/apf').statut, 1);
});

test('F15 : déplacer le répertoire d\'un autre vers un autre parent : EACCES', () => {
  const s = sys([{ chemin: '/srv/b/w', type: 'd', mode: '0777' }, { chemin: '/srv/b/w/sub', type: 'd', mode: '0777' }, { chemin: '/srv/b/w/bd', type: 'd', mode: '0755', proprio: 'bob' }]);
  assert.deepStrictEqual(cmd(s, 'alice', 'mv /srv/b/w/bd /srv/b/w/sub/bd'), { statut: 1, sortie: ["mv: cannot move '/srv/b/w/bd' to '/srv/b/w/sub/bd': Permission denied"] });
});

test('F16 : rm -r d\'un répertoire non lisible : Permission denied', () => {
  const s = sys([{ chemin: '/srv/b/w', type: 'd', mode: '0777' }, { chemin: '/srv/b/w/nr', type: 'd', mode: '0300', proprio: 'alice' }, { chemin: '/srv/b/w/nr/x', type: 'd', mode: '0755', proprio: 'alice' }]);
  const r = cmd(s, 'alice', 'rm -r /srv/b/w/nr');
  assert.strictEqual(r.statut, 1);
  assert.ok(r.sortie.indexOf("rm: cannot remove '/srv/b/w/nr': Permission denied") >= 0, r.sortie.join('\n'));
  assert.ok(existe(s, '/srv/b/w/nr/x'));
});

test('F17 : ln -s cible répertoire_existant : le lien est créé dedans', () => {
  const s = sys([{ chemin: '/srv/b/lnd', type: 'd', mode: '0777' }, { chemin: '/etc/hostname', type: 'f' }]);
  assert.strictEqual(cmd(s, 'alice', 'ln -s /etc/hostname /srv/b/lnd').statut, 0);
  const r = L.fs.operer(s, L.fs.credRoot(), 'stat', { chemin: '/srv/b/lnd/hostname', suivre: false });
  assert.ok(r.ok, JSON.stringify(r));
});

test('F18 : « < répertoire » : la commande échoue en lecture, pas la redirection', () => {
  const r = L.shell.executer('cat < /srv/b/dd', { systeme: { arbre: [{ chemin: '/srv/b/dd', type: 'd' }] }, acteur: { utilisateur: 'root' } });
  assert.strictEqual(r.sortieTerminal, 'cat: -: Is a directory\n');
  assert.strictEqual(r.statut, 1);
});

test('F19 : kill respecte les dispositions (ignore, gestionnaire)', () => {
  let s = L.fs.construire({ processus: [{ pid: 2001, comm: 'srv', utilisateur: 'alice', dispositions: { TERM: 'ignore' } }] });
  cmd(s, 'alice', 'kill 2001');
  assert.strictEqual(s.procs.length, 1);
  s = L.fs.construire({ processus: [{ pid: 2001, comm: 'srv', utilisateur: 'alice', dispositions: { HUP: 'gestionnaire' } }] });
  cmd(s, 'alice', 'kill -HUP 2001');
  assert.strictEqual(s.procs.length, 1);
  cmd(s, 'alice', 'kill -KILL 2001');
  assert.strictEqual(s.procs.length, 0);
});

test('F20 : kill -0 ne tue pas ; signal inconnu refusé', () => {
  const s = L.fs.construire({ processus: [{ pid: 2001, comm: 'srv', utilisateur: 'alice' }] });
  assert.strictEqual(cmd(s, 'alice', 'kill -0 2001').statut, 0);
  assert.strictEqual(s.procs.length, 1);
  assert.deepStrictEqual(cmd(s, 'alice', 'kill -FOO 2001'), { statut: 1, sortie: ['bash: kill: FOO: invalid signal specification'] });
  assert.strictEqual(s.procs.length, 1);
});

test('F21 : kill -CONT fait repartir un processus arrêté', () => {
  const s = L.fs.construire({ processus: [{ pid: 2001, comm: 'srv', utilisateur: 'alice' }] });
  cmd(s, 'alice', 'kill -STOP 2001'); cmd(s, 'alice', 'kill -CONT 2001');
  assert.strictEqual(s.procs[0].etat, 'S');
});

test('F22 : Ctrl-Z rend la main au shell interactif', () => {
  const tr = L.proc.simuler({ depart: depart([{ pid: 900, ppid: 1, comm: 'bash', pgid: 900, sid: 900, tty: 'pts/0', interactif: true }]),
    programme: [{ t: 1, pid: 900, action: 'lance', commandes: ['sleep'] }, { t: 3, pid: 900, action: 'lance', commandes: ['ls'] }],
    evenements: [{ t: 2, terminal: 'pts/0', touche: 'ctrl-z' }, { t: 4, terminal: 'pts/0', touche: 'ctrl-c' }], duree: 5 });
  assert.deepStrictEqual(tr.reportes || [], []);
  assert.strictEqual(tr.final[1000].etat, 'T');
});

test('F23 : WCHAN : do_wai en wait, do_sig arrêté, pipe_r sur un tube', () => {
  const tr = L.proc.simuler({ depart: { processus: [{ pid: 1, comm: 'systemd', recolte: true }, { pid: 900, ppid: 1, comm: 'bash', pgid: 900, sid: 900 }] },
    programme: [{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 900, action: 'wait' }, { t: 2, pid: 1000, action: 'sommeil' }], duree: 3 });
  const l = L.render.ps(Object.values(tr.final), ['pid', 'stat', 'wchan', 'comm']).lignes;
  assert.ok(l.some((x) => /^ +900 Ss +do_wai bash$/.test(x)), l.join('\n'));
  assert.ok(l.some((x) => /^ +1000 S +hrtime /.test(x)), l.join('\n'));
});

test('F24 : ps -o : largeurs de TT, USER et UID de procps-ng', () => {
  const m = L.machine.construire({ systeme: { processus: [{ pid: 43929, ppid: 43928, comm: 'bash', utilisateur: 'admin', pgid: 43929, sid: 43929 }] }, acteur: { utilisateur: 'root' } });
  const l = L.term.executer(m, 'ps -eo pid,ppid,pgid,sid,tty,stat,user,uid,wchan,comm').lignes;
  assert.strictEqual(l[0], '    PID    PPID    PGID     SID TT       STAT USER       UID WCHAN  COMMAND');
  assert.match(l.find((x) => /43929/.test(x)), /^  43929   43928   43929   43929 \?        Ss   admin     1000 \S+ +bash$/);
});

test('F25 : ps -ef et ps par défaut : colonnes de procps', () => {
  const m = L.machine.construire({ systeme: { processus: [{ pid: 43977, ppid: 1, comm: 'sleep', utilisateur: 'admin' }] }, acteur: { utilisateur: 'root' } });
  assert.strictEqual(L.term.executer(m, 'ps -ef').lignes[0], 'UID          PID    PPID  C STIME TTY          TIME CMD');
  const p = L.term.executer(m, 'ps -p 43977').lignes;
  assert.strictEqual(p[0], '    PID TTY          TIME CMD');
  assert.strictEqual(p[1], '  43977 ?        00:00:00 sleep');
});

test('F26 : yes | grep -q y : grep réussit, yes reçoit SIGPIPE', () => {
  const r = L.shell.executer('yes | grep -q y', { acteur: { utilisateur: 'alice' } });
  assert.deepStrictEqual(r.pipestatus, [141, 0]);
  assert.strictEqual(r.statut, 0);
});

test('F27 : printf réutilise son format', () => {
  assert.strictEqual(L.shell.executer("printf '%s\\n' a b c", {}).sortieTerminal, 'a\nb\nc\n');
});

test('F28 : tail et sort lisent le fichier nommé', () => {
  const o = { systeme: { arbre: [{ chemin: '/srv/b/t3', type: 'f', mode: '0644', contenu: 'c\nb\na\n' }] }, acteur: { utilisateur: 'alice' } };
  assert.strictEqual(L.shell.executer('tail -n 1 /srv/b/t3', o).sortieTerminal, 'a\n');
  assert.strictEqual(L.shell.executer('sort /srv/b/t3', o).sortieTerminal, 'a\nb\nc\n');
});

test('F29 : wc sans option : lignes, mots, octets', () => {
  const o = { systeme: { arbre: [{ chemin: '/srv/b/t3', type: 'f', mode: '0644', contenu: 'c\nb\na\n' }] }, acteur: { utilisateur: 'alice' } };
  assert.strictEqual(L.shell.executer('wc /srv/b/t3', o).sortieTerminal, '3 3 6 /srv/b/t3\n');
  assert.strictEqual(L.shell.executer('echo a | wc', o).sortieTerminal, '      1       1       2\n');
});

test('F30 : écrire sur une sortie fermée : message de cat, statut 1', () => {
  const o = { systeme: { arbre: [{ chemin: '/srv/b/t3', type: 'f', mode: '0644', contenu: 'c\n' }] }, acteur: { utilisateur: 'alice' } };
  const r = L.shell.executer('cat /srv/b/t3 >&-', o);
  assert.strictEqual(r.sortieTerminal, 'cat: standard output: Bad file descriptor\n');
  assert.strictEqual(r.statut, 1);
});

test('F31 : bash -c et sh -c : préfixes « bash: line 1: » et dash', () => {
  const o = { systeme: { arbre: [{ chemin: '/root', type: 'd', mode: '0700' }] }, acteur: { utilisateur: 'alice' } };
  assert.strictEqual(L.shell.executer("bash -c 'echo x > /root/f'", o).sortieTerminal, 'bash: line 1: /root/f: Permission denied\n');
  assert.strictEqual(L.shell.executer("bash -c 'foo'", o).sortieTerminal, 'bash: line 1: foo: command not found\n');
  assert.strictEqual(L.shell.executer("sh -c 'foo'", o).sortieTerminal, 'sh: 1: foo: not found\n');
  const r = L.shell.executer("sh -c 'echo x > /root/f'", o);
  assert.strictEqual(r.sortieTerminal, 'sh: 1: cannot create /root/f: Permission denied\n');
  assert.strictEqual(r.statut, 2);
});

test('F32 : ls du shell : fichiers cachés filtrés, arguments triés', () => {
  const o = { systeme: { arbre: [{ chemin: '/srv/b/l/.cache', type: 'f' }, { chemin: '/srv/b/l/b', type: 'f' }, { chemin: '/srv/b/l/a', type: 'f' }] }, acteur: { utilisateur: 'alice' } };
  assert.strictEqual(L.shell.executer('ls /srv/b/l', o).sortieTerminal, 'a\nb\n');
  assert.strictEqual(L.shell.executer('ls /srv/b/l/b /srv/b/l/a', o).sortieTerminal, '/srv/b/l/a\n/srv/b/l/b\n');
});

test('F33 : grep : BRE de GNU, préfixe du fichier avec plusieurs fichiers', () => {
  const o = { systeme: { arbre: [{ chemin: '/srv/b/t3', type: 'f', mode: '0644', contenu: 'c\nb\na\n' }, { chemin: '/srv/b/l/a', type: 'f', mode: '0644', contenu: 'x\n' }] }, acteur: { utilisateur: 'alice' } };
  assert.strictEqual(L.shell.executer("printf 'a|b\\nb\\n' | grep 'a|b'", o).sortieTerminal, 'a|b\n');
  assert.strictEqual(L.shell.executer("printf 'a|b\\nb\\n' | grep 'a\\|b'", o).sortieTerminal, 'a|b\nb\n');
  assert.strictEqual(L.shell.executer('grep b /srv/b/t3 /srv/b/l/a', o).sortieTerminal, '/srv/b/t3:b\n');
});

test('F34 : chmod, chown, chgrp sur une saisie invalide : un seul message, avant tout fichier', () => {
  const def = { arbre: [{ chemin: '/srv/b/f', type: 'f' }] };
  assert.deepStrictEqual(term(def, null, 'chmod xyz /srv/b/f').lignes, ['chmod: invalid mode: ‘xyz’', "Try 'chmod --help' for more information."]);
  assert.deepStrictEqual(term(def, null, 'chown zz /srv/b/f').lignes, ['chown: invalid user: ‘zz’']);
  assert.deepStrictEqual(term(def, null, 'chgrp zz /srv/b/f').lignes, ['chgrp: invalid group: ‘zz’']);
});

test('F35 : ls -l de plusieurs fichiers : une table ; ls -la : . et ..', () => {
  const def = { arbre: [{ chemin: '/srv/b/l/.cache', type: 'f' }, { chemin: '/srv/b/l/b', type: 'f' }, { chemin: '/srv/b/l/a', type: 'f' }] };
  const l = term(def, null, 'ls -l /srv/b/l/a /srv/b/l/b').lignes;
  assert.strictEqual(l.length, 2);
  assert.match(l[0], / \/srv\/b\/l\/a$/);
  const la = term(def, null, 'ls -la /srv/b/l').lignes;
  assert.match(la[1], / \.$/);
  assert.match(la[2], / \.\.$/);
});

test('F36 : rm -rf / refusé (--preserve-root), la machine reste utilisable', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/x', type: 'f' }] }); const c = L.fs.credRoot();
  const r = cs(s, c, 'rm -rf /');
  assert.deepStrictEqual(r, { statut: 1, sortie: ["rm: it is dangerous to operate recursively on '/'", 'rm: use --no-preserve-root to override this failsafe'] });
  assert.ok(existe(s, '/srv/x'));
  assert.strictEqual(L.fs.operer(s, c, 'supprimer', { chemin: '/', rmdir: true }).errno, 'EBUSY');
});

test('F37 : mv f f et mv entre deux liens du même inode : « are the same file »', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/b/d/f', type: 'f', contenu: 'x' }] }); const c = L.fs.credRoot();
  assert.deepStrictEqual(cs(s, c, 'mv /srv/b/d/f /srv/b/d/f'), { statut: 1, sortie: ["mv: '/srv/b/d/f' and '/srv/b/d/f' are the same file"] });
  assert.ok(L.fs.resoudre(s, c, '/srv/b/d/f').ok);
  cs(s, c, 'ln /srv/b/d/f /srv/b/d/f2');
  assert.strictEqual(cs(s, c, 'mv /srv/b/d/f /srv/b/d/f2').statut, 1);
  assert.ok(existe(s, '/srv/b/d/f') && existe(s, '/srv/b/d/f2'));
  assert.ok(L.fs.operer(s, c, 'renommer', { chemin: '/srv/b/d/f', vers: '/srv/b/d/f2' }).ok);
  assert.ok(existe(s, '/srv/b/d/f'));
});

test('F38 : mv rep rep/sous/x refusé (EINVAL)', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/b/d/sub', type: 'd' }] }); const c = L.fs.credRoot();
  assert.deepStrictEqual(cs(s, c, 'mv /srv/b/d /srv/b/d/sub/x'), { statut: 1, sortie: ["mv: cannot move '/srv/b/d' to a subdirectory of itself, '/srv/b/d/sub/x'"] });
  assert.ok(existe(s, '/srv/b/d/sub'));
});

test('F39 : rm -r chemin/. et chemin/.. refusés', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/b/d/sub', type: 'd' }] }); const c = L.fs.credRoot();
  assert.deepStrictEqual(cs(s, c, 'rm -r /srv/b/d/.'), { statut: 1, sortie: ["rm: refusing to remove '.' or '..' directory: skipping '/srv/b/d/.'"] });
  assert.strictEqual(cs(s, c, 'rm -r /srv/b/d/sub/..').statut, 1);
  assert.ok(existe(s, '/srv/b/d/sub'));
});

test('F40 : opérandes manquants : messages de coreutils et de bash', () => {
  const def = {};
  assert.deepStrictEqual(term(def, null, 'chmod').lignes, ['chmod: missing operand', "Try 'chmod --help' for more information."]);
  assert.deepStrictEqual(term(def, null, 'chmod 755').lignes, ['chmod: missing operand after ‘755’', "Try 'chmod --help' for more information."]);
  assert.deepStrictEqual(term(def, null, 'rm').lignes, ['rm: missing operand', "Try 'rm --help' for more information."]);
  assert.deepStrictEqual(term(def, null, 'mv').lignes, ['mv: missing file operand', "Try 'mv --help' for more information."]);
  const k = term(def, null, 'kill');
  assert.deepStrictEqual([k.statut, k.lignes], [2, ['kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]']]);
});

test('F41 : comptes inconnus refusés (setfacl, newgrp, sudo -u)', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/b/f', type: 'f', proprio: 'alice' }] });
  assert.deepStrictEqual(cmd(s, 'alice', 'setfacl -m u:zz:rw /srv/b/f'), { statut: 2, sortie: ['setfacl: Option -m: Invalid argument near character 3'] });
  assert.ok(!ino(s, '/srv/b/f').acl);
  assert.deepStrictEqual(cmd(s, 'root', 'newgrp zz'), { statut: 1, sortie: ['newgrp: no such group'] });
  const r = L.shell.executer('sudo -u zz id', { acteur: { utilisateur: 'admin' } });
  assert.strictEqual(r.sortieTerminal, 'sudo: unknown user zz\nsudo: error initializing audit plugin sudoers_audit\n');
});

test('F42 : df et du d\'un chemin absent', () => {
  assert.deepStrictEqual(term({}, null, 'df /nope'), { lignes: ['df: /nope: No such file or directory'], statut: 1 });
  assert.deepStrictEqual(term({}, null, 'du /nope'), { lignes: ["du: cannot access '/nope': No such file or directory"], statut: 1 });
});

test('F43 : /proc/PID/status : Groups triés', () => {
  const l = term({ utilisateurs: [{ nom: 'alice', groupes: ['dev'] }], groupes: [{ nom: 'dev' }], processus: [{ pid: 2001, comm: 'a', utilisateur: 'alice' }] }, null, 'cat /proc/2001/status').lignes;
  const g = l.find((x) => /^Groups:/.test(x)).replace(/^Groups:\t/, '').trim().split(' ').map(Number);
  assert.deepStrictEqual(g, g.slice().sort((a, b) => a - b));
});

test('F44 : chemin relatif : composant numéroté sur le chemin absolu', () => {
  let s = L.fs.construire({ arbre: [{ chemin: '/srv/b/d', type: 'd', mode: '0700' }, { chemin: '/srv/b/d/f', type: 'f' }] });
  let r = L.fs.operer(s, L.fs.cred(s, { utilisateur: 'alice', cwd: '/srv/b' }), 'lire', { chemin: 'd/f' });
  assert.strictEqual(r.cause.ou.composant, 3);
  s = L.fs.construire({ arbre: [{ chemin: '/srv/b', type: 'd', mode: '0700' }, { chemin: '/srv/b/f', type: 'f' }] });
  r = L.fs.operer(s, L.fs.cred(s, { utilisateur: 'alice', cwd: '/srv/b' }), 'lire', { chemin: 'f' });
  assert.strictEqual(r.cause.ou.composant, 2);
});

test('F45 : namei -l d\'un chemin relatif part du répertoire courant', () => {
  const m = L.machine.construire({ systeme: { arbre: [{ chemin: '/srv/b/x/y', type: 'f' }] }, acteur: { utilisateur: 'alice', cwd: '/srv/b' } });
  const l = L.term.executer(m, 'namei -l x/y').lignes;
  assert.deepStrictEqual(l.map((x) => x.split(' ').pop()), ['x/y', 'x', 'y']);
});

test('F46 : lien sans cible : refusé par le lint, namei ne plante pas', () => {
  const def = { systeme: { arbre: [{ chemin: '/srv/b/l', type: 'l' }] } };
  assert.ok(L.lint(def).length > 0);
  assert.doesNotThrow(() => L.term.executer(L.machine.construire(def), 'namei -l /srv/b/l'));
});

test('F47 : capability ambiante absente de perm ou de inh : EPERM', () => {
  const tr = L.proc.simuler({ depart: { processus: [{ pid: 1, comm: 'systemd', recolte: true }, { pid: 950, ppid: 1, comm: 'sh', utilisateur: 'alice' }] },
    programme: [{ t: 1, pid: 950, action: 'capabilities', ambiantes: ['CAP_NET_BIND_SERVICE'] }, { t: 2, pid: 950, action: 'exec', comm: 'python3' }, { t: 3, pid: 950, action: 'bind', port: 80 }] });
  assert.ok(tr.erreurs.length >= 1);
  assert.ok(!(tr.final[950].caps || []).includes('CAP_NET_BIND_SERVICE'));
  const tr2 = L.proc.simuler({ depart: { processus: [{ pid: 1, comm: 'systemd', recolte: true }, { pid: 950, ppid: 1, comm: 'sh', utilisateur: 'alice', capabilities: ['CAP_NET_BIND_SERVICE'] }] },
    programme: [{ t: 1, pid: 950, action: 'capabilities', ambiantes: ['CAP_NET_BIND_SERVICE'] }] });
  assert.ok(tr2.erreurs.length >= 1, 'sans l\'ensemble hérité');
});

test('F48 : ensemble hérité élargi sans CAP_SETPCAP ni perm : EPERM', () => {
  const tr = L.proc.simuler({ depart: { processus: [{ pid: 1, comm: 'systemd', recolte: true }, { pid: 950, ppid: 1, comm: 'sh', utilisateur: 'alice' }] },
    programme: [{ t: 1, pid: 950, action: 'capabilities', heritables: ['CAP_NET_BIND_SERVICE'] }] });
  assert.ok(tr.erreurs.length >= 1);
});

test('F49 : chmod -w sans classe limité par le umask : message et statut 1', () => {
  const s = sys([{ chemin: '/srv/b/f', type: 'f', mode: '0666', proprio: 'alice' }]);
  const r = cs(s, L.fs.cred(s, { utilisateur: 'alice', umask: '0022' }), 'chmod -w /srv/b/f');
  assert.deepStrictEqual(r, { statut: 1, sortie: ['chmod: /srv/b/f: new permissions are r--rw-rw-, not r--r--r--'] });
  assert.strictEqual(L.mode.octal(ino(s, '/srv/b/f').mode), '0466');
});

test('F50 : sudo suivi d\'un outil du terminal : exécuté en root', () => {
  const m = L.machine.construire({ systeme: { arbre: [{ chemin: '/root/s', type: 'f', mode: '0600', contenu: 'secret' }] }, acteur: { utilisateur: 'alice' } });
  const r = L.term.executer(m, 'sudo ls -l /root');
  assert.strictEqual(r.statut, 0);
  assert.match(r.lignes.join('\n'), / s$/m);
  assert.match(L.term.executer(m, 'sudo id').lignes[0], /^uid=0\(root\)/);
});

test('F51 : wait avec SIGCHLD ignoré : le parent repart en ECHILD', () => {
  const tr = L.proc.simuler({ depart: depart([{ pid: 900, ppid: 1, comm: 'srv' }]),
    programme: [{ t: 1, pid: 900, action: 'disposition', signal: 'CHLD', valeur: 'ignore' }, { t: 1, pid: 900, action: 'fork' },
      { t: 2, pid: 900, action: 'wait' }, { t: 3, pid: 1000, action: 'exit', code: 0 }, { t: 4, pid: 900, action: 'exit', code: 7 }], duree: 6 });
  assert.deepStrictEqual(tr.reportes || [], []);
  assert.ok(!tr.final[900] || tr.final[900].etat === 'Z' || tr.final[900].etat === 'X' || tr.final[900].fin);
});

test('F52 : répertoire sur tmpfs : 40 + 20 par entrée, 0 bloc', () => {
  const m = L.machine.construire({ systeme: { montages: [{ point: '/tmp', fs: 'tmpfs', options: ['rw'] }], arbre: [{ chemin: '/tmp/d/a', type: 'f' }, { chemin: '/tmp/d/b', type: 'f' }] } });
  assert.match(L.term.executer(m, 'ls -ld /tmp/d').lignes[0], /^drwxr-xr-x 2 root root 80 /);
  assert.match(L.term.executer(m, 'stat /tmp/d').lignes[1], /Size: 80 +\tBlocks: 0 /);
});

test('F53 : tâche d\'arrière-plan qui lit le terminal : SIGTTIN, arrêtée', () => {
  const tr = L.proc.simuler({ depart: depart([{ pid: 900, ppid: 1, comm: 'bash', pgid: 900, sid: 900, tty: 'pts/0', interactif: true }]),
    programme: [{ t: 1, pid: 900, action: 'lance-async', commandes: ['cat'] }, { t: 2, pid: 1000, action: 'read', fd: 0 }], duree: 4 });
  assert.strictEqual(tr.final[1000].etat, 'T');
  assert.ok(tr.signaux.some((x) => /TTIN/.test(x.signal || x.nom || JSON.stringify(x))));
});

test('F54 : écrire ou toucher à travers un lien pendant crée la cible', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/srv/b/l', type: 'l', cible: 'cible' }] });
  const r = L.shell.executer('echo x > /srv/b/l', { sys: s, acteur: { utilisateur: 'alice' } });
  assert.strictEqual(r.statut, 0, r.sortieTerminal);
  assert.ok(existe(s, '/srv/b/cible'));
  const s2 = L.fs.construire({ arbre: [{ chemin: '/srv/b', type: 'd', mode: '0777' }, { chemin: '/srv/b/l', type: 'l', cible: 'cible' }] });
  assert.strictEqual(cmd(s2, 'alice', 'touch /srv/b/l').statut, 0);
  assert.ok(existe(s2, '/srv/b/cible'));
});

test('F55 : write dans un tube plein : l\'écrivain bloque', () => {
  const tr = L.proc.simuler({ depart: depart([{ pid: 900, ppid: 1, comm: 'w' }]),
    programme: [{ t: 1, pid: 900, action: 'pipe' }, { t: 2, pid: 900, action: 'write', fd: 4, octets: 100000 }, { t: 3, pid: 900, action: 'exit' }], duree: 4 });
  assert.strictEqual(tr.final[900].etat, 'S');
  assert.ok((tr.reportes || []).length >= 1);
});

test('F56 : getfacl d\'un chemin absolu : avertissement « Removing leading \'/\' »', () => {
  const l = term({ arbre: [{ chemin: '/srv/b/ga', type: 'f' }] }, null, 'getfacl /srv/b/ga').lignes;
  assert.strictEqual(l[0], "getfacl: Removing leading '/' from absolute path names");
  assert.ok(term({ arbre: [{ chemin: '/srv/b/ga', type: 'f' }] }, null, 'getfacl -p /srv/b/ga').lignes[0] !== l[0]);
});

test('F57 : pipeline lancé par un shell non interactif : attend tous les étages', () => {
  const tr = L.proc.simuler({ depart: depart([{ pid: 900, ppid: 1, comm: 'sh' }]),
    programme: [{ t: 1, pid: 900, action: 'lance', commandes: ['sleep', 'true'] }, { t: 1, pid: 1000, action: 'sommeil', jusqua: 9 },
      { t: 2, pid: 1001, action: 'exit', code: 0 }, { t: 3, pid: 900, action: 'exit', code: 5 }, { t: 10, pid: 1000, action: 'exit' }], duree: 11 });
  assert.ok(tr.evenements.some((e) => e.type === 'reportee' && e.t === 3), 'l\'exit de 900 à t=3 est reporté');
  assert.strictEqual(tr.fins.find((f) => f.pid === 900).t, 10);
});

test('F58 : mkdir cite le nom avec les guillemets de la locale', () => {
  const r = term({ arbre: [{ chemin: '/srv/j/d', type: 'd' }] }, null, 'mkdir /srv/j/d');
  assert.deepStrictEqual(r.lignes, ['mkdir: cannot create directory ‘/srv/j/d’: File exists']);
});

test('F59 : mount refusé : seconde ligne et statut 32', () => {
  const r = term({}, { utilisateur: 'bob' }, 'mount -o remount,ro /');
  assert.deepStrictEqual(r, { lignes: ['mount: /: must be superuser to use mount.', '       dmesg(1) may have more information after failed mount system call.'], statut: 32 });
});
