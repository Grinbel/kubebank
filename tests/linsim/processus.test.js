'use strict';
/* Processus, signaux et descripteurs (M05 à M07) : frise rejouée par le moteur. */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim, depart } = require('./helpers.js');
const P = LinuxSim.proc;
const sim = (programme, p900, autres, evenements) => P.simuler({ depart: depart(p900, autres), programme, evenements });
const parti = (x) => !x || x.etat === 'disparu';
const bash = { comm: 'bash', pgid: 900, sid: 900, tty: 'pts/0', interactif: true };

test('fork, exec, exit, wait : zombie jusqu\'au wait, statut récolté (wait(2))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1000, action: 'exec', comm: 'tache' }, { t: 3, pid: 1000, action: 'exit', code: 3 }, { t: 5, pid: 900, action: 'wait' }]);
  assert.strictEqual(P.a(tr, 1)[1000].etat !== undefined, true);
  assert.strictEqual(P.a(tr, 4)[1000].etat, 'Z');
  assert.ok(parti(P.a(tr, 5)[1000]));
  assert.deepStrictEqual(tr.recoltes.map((r) => [r.pid, r.par, r.statut]), [[1000, 900, 3]]);
});
test('statut vu du shell : 128 + n (VM : 130, 137, 143, 139)', () => {
  assert.strictEqual(P.statutShell({ signal: 'SIGINT' }), 130);
  assert.strictEqual(P.statutShell({ signal: 'SIGKILL' }), 137);
  assert.strictEqual(P.statutShell({ signal: 'SIGTERM' }), 143);
  assert.strictEqual(P.statutShell({ signal: 'SIGSEGV' }), 139);
  assert.strictEqual(P.statutShell({ code: 2 }), 2);
});
test('numéros des signaux sur x86-64 (signal(7))', () => {
  const n = LinuxSim.signaux.numero;
  assert.deepStrictEqual(['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGKILL', 'SIGSEGV', 'SIGPIPE', 'SIGTERM', 'SIGCHLD', 'SIGCONT', 'SIGSTOP', 'SIGTSTP'].map(n), [1, 2, 3, 9, 11, 13, 15, 17, 18, 19, 20]);
});
test('orphelin : adopté par le subreaper le plus proche, sinon par PID 1 (prctl(2) PR_SET_CHILD_SUBREAPER)', () => {
  const sans = sim([{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1000, action: 'fork' }, { t: 3, pid: 1000, action: 'exit' }]);
  assert.strictEqual(P.a(sans, 4)[1001].ppid, 1);
  const avec = sim([{ t: 1, pid: 900, action: 'subreaper' }, { t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1000, action: 'fork' }, { t: 3, pid: 1000, action: 'exit' }]);
  assert.strictEqual(P.a(avec, 4)[1001].ppid, 900);
});
test('SIGCHLD ignoré explicitement : pas de zombie (sigaction(2), « SA_NOCLDWAIT »)', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'disposition', signal: 'CHLD', valeur: 'ignore' }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 1000, action: 'exit' }]);
  assert.ok(parti(P.a(tr, 4)[1000]));
});
test('SIGKILL et SIGSTOP : ni interceptés, ni bloqués, ni ignorés (signal(7))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'disposition', signal: 'KILL', valeur: 'ignore' }, { t: 2, pid: 900, action: 'masque', bloquer: ['KILL'] }, { t: 3, pid: 1, action: 'kill', cible: 900, signal: 'KILL' }]);
  assert.strictEqual(tr.erreurs[0].errno, 'EINVAL');
  assert.strictEqual(tr.fins[0].fin.signal, 'SIGKILL');
});
test('signal masqué : en attente, délivré au déblocage (sigprocmask(2))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'masque', bloquer: ['TERM'] }, { t: 2, pid: 1, action: 'kill', cible: 900, signal: 'TERM' }, { t: 4, pid: 900, action: 'masque', debloquer: ['TERM'] }]);
  assert.strictEqual(P.a(tr, 3)[900].pendants.includes('SIGTERM'), true);
  assert.strictEqual(tr.fins[0].t, 4);
});
test('état D : les signaux, SIGKILL compris, attendent la fin de l\'attente', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'attente-noyau', jusqua: 5 }, { t: 2, pid: 1, action: 'kill', cible: 900, signal: 'KILL' }]);
  assert.strictEqual(P.a(tr, 3)[900].etat, 'D');
  assert.strictEqual(tr.fins[0].t, 5);
  assert.strictEqual(tr.signaux[0].cause, 'etat-d');
});
test('gestionnaire remis au défaut par execve, « ignoré » conservé (execve(2))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'disposition', signal: 'TERM', valeur: 'gestionnaire' }, { t: 1, pid: 900, action: 'disposition', signal: 'HUP', valeur: 'ignore' }, { t: 2, pid: 900, action: 'exec', comm: 'autre' }]);
  assert.deepStrictEqual(P.a(tr, 3)[900].dispositions, { SIGHUP: 'ignore', SIGTERM: 'defaut' });
});
test('shell non interactif : commandes d\'arrière-plan avec SIGINT et SIGQUIT ignorés (VM : SigIgn 0x6)', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'lance', commandes: ['sleep'], arriere_plan: true }], { comm: 'sh', shell: true });
  const p = P.a(tr, 2)[1000];
  assert.strictEqual(LinuxSim.render.procStatus(p).lignes.find((l) => l.startsWith('SigIgn')), 'SigIgn:\t0000000000000006');
});
test('bash interactif : ignore SIGTERM, intercepte SIGINT ; ses commandes retrouvent le défaut (bash(1))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'lance', commandes: ['sleep'] }, { t: 2, pid: 1, action: 'kill', cible: 900, signal: 'TERM' }], bash);
  assert.strictEqual(P.a(tr, 3)[900].etat !== 'Z', true);
  assert.deepStrictEqual(P.a(tr, 1)[1000].dispositions, {});
});
test('Ctrl+C : SIGINT au groupe de premier plan, le shell reprend la main (termios(3))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'lance', commandes: ['yes', 'head'] }], bash, [], [{ t: 2, terminal: 'pts/0', touche: 'ctrl-c' }]);
  assert.deepStrictEqual(tr.signaux.filter((s) => s.signal === 'SIGINT').map((s) => s.pid).sort(), [1000, 1001]);
  assert.strictEqual(P.a(tr, 3)[900].dernierStatut, 130);
});
test('fermeture du terminal : SIGHUP au chef de session, renvoyé à ses tâches ; nohup protège (bash(1), nohup(1))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'lance', commandes: ['job'], arriere_plan: true }, { t: 1, pid: 900, action: 'lance', commandes: ['garde'], arriere_plan: true, nohup: true }], bash, [], [{ t: 3, terminal: 'pts/0', touche: 'fermeture' }]);
  const fin = P.a(tr, 4);
  assert.ok(parti(fin[1000]));
  assert.ok(fin[1001] && fin[1001].etat !== 'Z', 'le processus lancé avec nohup survit');
  assert.strictEqual(fin[1001].ppid, 1);
});
test('PID 1 d\'un namespace : ignore un signal sans gestionnaire, SIGKILL d\'un ancêtre s\'impose (pid_namespaces(7))', () => {
  const base = [{ t: 1, pid: 900, action: 'unshare-pid' }, { t: 2, pid: 900, action: 'fork' }];
  const term = sim(base.concat([{ t: 3, pid: 900, action: 'kill', cible: 1000, signal: 'TERM' }]));
  assert.strictEqual(term.signaux[0].cause, 'pid1');
  assert.ok(P.a(term, 4)[1000].etat !== 'Z');
  const kill = sim(base.concat([{ t: 3, pid: 900, action: 'kill', cible: 1000, signal: 'KILL' }]));
  assert.strictEqual(kill.fins[0].pid, 1000);
  assert.strictEqual(P.a(term, 3)[1000].nspid[1], 1, 'PID 1 vu de l\'intérieur');
});
test('tube : fin de fichier seulement quand tous les écrivains ont fermé (pipe(7))', () => {
  const garde = sim([{ t: 1, pid: 900, action: 'pipe' }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 1000, action: 'read', fd: 3, jusqua_eof: true }, { t: 4, pid: 900, action: 'close', fd: 4 }]);
  assert.strictEqual(garde.eofs.length, 0, 'le lecteur garde lui-même une extrémité d\'écriture');
  const ferme = sim([{ t: 1, pid: 900, action: 'pipe' }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 1000, action: 'close', fd: 4 }, { t: 3, pid: 1000, action: 'read', fd: 3, jusqua_eof: true }, { t: 4, pid: 900, action: 'close', fd: 4 }]);
  assert.strictEqual(ferme.eofs[0].t, 4);
});
test('tube : écrire sans lecteur donne SIGPIPE, statut 141 (pipe(7))', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'pipe' }, { t: 2, pid: 900, action: 'close', fd: 3 }, { t: 3, pid: 900, action: 'write', fd: 4, octets: 10 }]);
  assert.strictEqual(tr.sigpipes.length, 1);
  assert.strictEqual(tr.fins[0].statut, 141);
});
test('descripteurs : close-on-exec fermé par execve, hérités sinon (fcntl(2) FD_CLOEXEC)', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'open', chemin: '/srv/a', cloexec: true }, { t: 1, pid: 900, action: 'open', chemin: '/srv/b' }, { t: 2, pid: 900, action: 'exec', comm: 'x' }]);
  const fds = P.a(tr, 3)[900].fds;
  assert.strictEqual(fds[3], undefined);
  assert.strictEqual(fds[4].cible, '/srv/b');
});
test('position partagée après fork ; O_APPEND écrit toujours à la fin (open(2))', () => {
  const partage = sim([{ t: 1, pid: 900, action: 'open', chemin: '/srv/log', mode: 'w' }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 900, action: 'write', fd: 3, texte: 'a\n' }, { t: 4, pid: 1000, action: 'write', fd: 3, texte: 'b\n' }]);
  assert.strictEqual(partage.fichiers['/srv/log'], 'a\nb\n');
  const separe = sim([{ t: 1, pid: 900, action: 'open', chemin: '/srv/log', mode: 'w' }, { t: 1, pid: 900, action: 'open', chemin: '/srv/log', mode: 'w' }, { t: 2, pid: 900, action: 'write', fd: 3, texte: 'aa\n' }, { t: 3, pid: 900, action: 'write', fd: 4, texte: 'b\n' }]);
  assert.strictEqual(separe.fichiers['/srv/log'], 'b\n\n');
  const ajout = sim([{ t: 1, pid: 900, action: 'open', chemin: '/srv/log', mode: 'a' }, { t: 1, pid: 900, action: 'open', chemin: '/srv/log', mode: 'a' }, { t: 2, pid: 900, action: 'write', fd: 3, texte: 'aa\n' }, { t: 3, pid: 900, action: 'write', fd: 4, texte: 'b\n' }]);
  assert.strictEqual(ajout.fichiers['/srv/log'], 'aa\nb\n');
});
test('limites : RLIMIT_NOFILE (EMFILE) et RLIMIT_NPROC (EAGAIN) (getrlimit(2))', () => {
  const nf = sim([{ t: 1, pid: 900, action: 'open', chemin: '/srv/a' }, { t: 2, pid: 900, action: 'open', chemin: '/srv/b' }], { limites: { nofile: 4 } });
  assert.deepStrictEqual(nf.erreurs.map((e) => e.errno), ['EMFILE']);
  const np = sim([{ t: 1, pid: 900, action: 'fork' }], { utilisateur: 'alice', limites: { nproc: 1 } });
  assert.deepStrictEqual(np.erreurs.map((e) => e.errno), ['EAGAIN']);
});
test('port privilégié : EACCES sans CAP_NET_BIND_SERVICE, capability perdue à l\'execve sans ensemble ambiant (capabilities(7))', () => {
  const sans = sim([{ t: 1, pid: 900, action: 'bind', port: 80 }], { utilisateur: 'alice' });
  assert.strictEqual(sans.erreurs[0].errno, 'EACCES');
  const perdue = sim([{ t: 1, pid: 900, action: 'exec', comm: 'srv' }, { t: 2, pid: 900, action: 'bind', port: 80 }], { utilisateur: 'alice', capabilities: ['CAP_NET_BIND_SERVICE'] });
  assert.strictEqual(perdue.erreurs[0].errno, 'EACCES');
  assert.deepStrictEqual(perdue.execs[0].capsPerdues, ['CAP_NET_BIND_SERVICE']);
  const ambiante = sim([{ t: 1, pid: 900, action: 'exec', comm: 'srv' }, { t: 2, pid: 900, action: 'bind', port: 80 }], { utilisateur: 'alice', capabilities: ['CAP_NET_BIND_SERVICE'], heritables: ['CAP_NET_BIND_SERVICE'], ambiantes: ['CAP_NET_BIND_SERVICE'] });
  assert.strictEqual(ambiante.erreurs.length, 0);
  const haut = sim([{ t: 1, pid: 900, action: 'bind', port: 8080 }], { utilisateur: 'alice' });
  assert.strictEqual(haut.erreurs.length, 0, 'ip_unprivileged_port_start vaut 1024 (VM)');
});
test('déterminisme : deux simulations du même scénario donnent la même frise', () => {
  const sc = { depart: depart(bash), programme: [{ t: 1, pid: 900, action: 'lance', commandes: ['a', 'b'] }], evenements: [{ t: 2, terminal: 'pts/0', touche: 'ctrl-z' }] };
  assert.deepStrictEqual(JSON.stringify(P.simuler(sc)), JSON.stringify(P.simuler(sc)));
});
test('Ctrl+Z : SIGTSTP au groupe de premier plan, état T', () => {
  const tr = sim([{ t: 1, pid: 900, action: 'lance', commandes: ['vi'] }], bash, [], [{ t: 2, terminal: 'pts/0', touche: 'ctrl-z' }]);
  assert.strictEqual(P.a(tr, 3)[1000].etat, 'T');
});
