'use strict';
/* Sorties du terminal simulé comparées aux sorties relevées dans la VM de labo (Debian 13,
 * coreutils 9.7, util-linux, lsof, procps-ng) le 2026-12-04. Les chemins de la VM sont
 * remplacés par /srv/demo ; le numéro d'inode et les dates, propres à la VM, ne sont pas
 * comparés (le moteur affiche toujours « Dec  4 08:40 »). */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim } = require('./helpers.js');

const DEF = {
  utilisateurs: [{ nom: 'alice', groupes: ['dev'] }, { nom: 'bob', groupes: [] }],
  groupes: [{ nom: 'dev' }],
  montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/tmp', fs: 'tmpfs', options: ['rw', 'nosuid', 'nodev'] },
    { point: '/srv/demo/t', fs: 'tmpfs', options: ['rw', 'nosuid', 'noexec', 'size=1024k', 'nr_inodes=8', 'inode64'], inodes: 8 }],
  arbre: [
    { chemin: '/srv/demo', type: 'd', mode: '0755' },
    { chemin: '/srv/demo/projet', type: 'd', mode: '2770', groupe: 'dev' },
    { chemin: '/srv/demo/projet/notes.txt', type: 'f', mode: '0640', proprio: 'alice', groupe: 'dev', contenu: 'notes 1\n' },
    { chemin: '/srv/demo/projet/copie', type: 'f', lien_dur: '/srv/demo/projet/notes.txt' },
    { chemin: '/srv/demo/lien', type: 'l', cible: 'projet/notes.txt' },
    { chemin: '/srv/demo/run.sh', type: 'f', mode: '4755' },
    { chemin: '/srv/demo/acl', type: 'f', mode: '0640', proprio: 'alice', groupe: 'dev', acl: ['user:bob:rw-', 'mask::r--'] },
    { chemin: '/tmp/app.log', type: 'f', mode: '0644', proprio: 'bob' },
  ],
  processus: [{ pid: 6531, ppid: 6528, comm: 'sleep', utilisateur: 'bob', dispositions: { INT: 'ignore', QUIT: 'ignore' },
    fds: [{ fd: 0, chemin: '/dev/null' }, { fd: 3, chemin: '/tmp/app.log', supprime: true, taille: 1000000 }] }],
};
function term(acteur, ligne) {
  const m = LinuxSim.machine.construire({ systeme: DEF, acteur: { utilisateur: acteur } });
  return LinuxSim.term.executer(m, ligne);
}

test('ls -l : colonnes, total, lien et setuid (VM)', () => {
  /* Même forme que la VM ; ici la colonne propriétaire s'élargit pour « alice » (fichier acl).
   * t est la racine d'un tmpfs vide : 40 octets, aucun bloc (VM, constat F52). */
  assert.deepStrictEqual(term('root', 'ls -l /srv/demo').lignes.filter((l) => !/ acl$/.test(l)), [
    'total 4',
    'lrwxrwxrwx  1 root  root   16 Dec  4 08:40 lien -> projet/notes.txt',
    'drwxrws---  2 root  dev  4096 Dec  4 08:40 projet',
    '-rwsr-xr-x  1 root  root    0 Dec  4 08:40 run.sh',
    'drwxrwxrwt  2 root  root   40 Dec  4 08:40 t',
  ]);
});
test('ls -l : lien dur compté deux fois (VM : total 8, Links 2)', () => {
  assert.deepStrictEqual(term('root', 'ls -l /srv/demo/projet').lignes, [
    'total 8',
    '-rw-r----- 2 alice dev 8 Dec  4 08:40 copie',
    '-rw-r----- 2 alice dev 8 Dec  4 08:40 notes.txt',
  ]);
});
test('ls -ld de deux chemins : une seule table alignée', () => {
  assert.deepStrictEqual(term('root', 'ls -ld /srv/demo/projet /srv/demo/run.sh').lignes, [
    'drwxrws--- 2 root dev  4096 Dec  4 08:40 /srv/demo/projet',
    '-rwsr-xr-x 1 root root    0 Dec  4 08:40 /srv/demo/run.sh',
  ]);
});
test('ls -l sur un répertoire lisible sans x : noms seuls et « ? » (VM, statut 1)', () => {
  const m = LinuxSim.machine.construire({ systeme: { arbre: [{ chemin: '/srv/demo/rx', type: 'd', mode: '0744' }, { chemin: '/srv/demo/rx/a', type: 'f', mode: '0644' }] }, acteur: { utilisateur: 'alice' } });
  const r = LinuxSim.term.executer(m, 'ls -l /srv/demo/rx');
  assert.strictEqual(r.statut, 1);
  assert.deepStrictEqual(r.lignes, ['total 0', '-????????? ? ? ? ?            ? a', "ls: cannot access '/srv/demo/rx/a': Permission denied"]);
});
test('stat : quatre premières lignes au format de coreutils 9.7 (VM)', () => {
  const l = term('root', 'stat /srv/demo/projet/notes.txt').lignes;
  assert.strictEqual(l[0], '  File: /srv/demo/projet/notes.txt');
  assert.strictEqual(l[1], '  Size: 8         \tBlocks: 8          IO Block: 4096   regular file');
  assert.match(l[2], /^Device: 254,1\tInode: \d+ +Links: 2$/);
  assert.strictEqual(l[3], 'Access: (0640/-rw-r-----)  Uid: ( 1001/   alice)   Gid: ( 1000/     dev)');
  assert.strictEqual(l[7].slice(0, 7), ' Birth:');
  const lien = term('root', 'stat /srv/demo/lien').lignes;
  assert.strictEqual(lien[0], '  File: /srv/demo/lien -> projet/notes.txt');
  assert.strictEqual(lien[1], '  Size: 16        \tBlocks: 0          IO Block: 4096   symbolic link');
  assert.strictEqual(lien[3], 'Access: (0777/lrwxrwxrwx)  Uid: (    0/    root)   Gid: (    0/    root)');
  const rep = term('root', 'stat /srv/demo/projet').lignes;
  assert.strictEqual(rep[1], '  Size: 4096      \tBlocks: 8          IO Block: 4096   directory');
  assert.strictEqual(rep[3], 'Access: (2770/drwxrws---)  Uid: (    0/    root)   Gid: ( 1000/     dev)');
});
test('namei -l : ligne d\'erreur alignée sous les noms, lien suivi en retrait (VM)', () => {
  assert.deepStrictEqual(term('bob', 'namei -l /srv/demo/projet/notes.txt').lignes, [
    'f: /srv/demo/projet/notes.txt',
    'drwxr-xr-x root root /',
    'drwxr-xr-x root root srv',
    'drwxr-xr-x root root demo',
    'drwxrws--- root dev  projet',
    '                      notes.txt - Permission denied',
  ]);
  assert.deepStrictEqual(term('bob', 'namei -l /srv/demo/lien').lignes.slice(4), [
    'lrwxrwxrwx root root lien -> projet/notes.txt',
    'drwxrws--- root dev    projet',
    '                        notes.txt - Permission denied',
  ]);
});
test('id : comptes du labo (VM)', () => {
  assert.deepStrictEqual(term('root', 'id alice').lignes, ['uid=1001(alice) gid=1002(alice) groups=1002(alice),1000(dev)']);
  assert.deepStrictEqual(term('root', 'id bob').lignes, ['uid=1002(bob) gid=1003(bob) groups=1003(bob)']);
  assert.deepStrictEqual(term('root', 'id').lignes, ['uid=0(root) gid=0(root) groups=0(root)']);
});
test('id après exécution d\'un binaire setuid root (VM : euid=0(root))', () => {
  const s = LinuxSim.fs.construire(DEF);
  const r = LinuxSim.fs.operer(s, LinuxSim.fs.cred(s, { utilisateur: 'alice' }), 'executer', { chemin: '/srv/demo/run.sh' });
  assert.ok(r.ok);
  assert.deepStrictEqual(LinuxSim.render.id(s, r.cred).lignes, ['uid=1001(alice) gid=1002(alice) euid=0(root) groups=1002(alice),1000(dev)']);
});
test('df, df -h, df -i : en-têtes et largeurs de coreutils 9.7 (VM)', () => {
  assert.strictEqual(term('root', 'df /').lignes[0], 'Filesystem     1K-blocks  Used Available Use% Mounted on');
  assert.strictEqual(term('root', 'df -h /').lignes[0], 'Filesystem      Size  Used Avail Use% Mounted on');
  const i = term('root', 'df -i /srv/demo/t').lignes;
  assert.match(i[0], /^Filesystem +Inodes IUsed IFree IUse% Mounted on$/);
  assert.match(i[1], /^tmpfs +8 +\d +\d +\d+% \/srv\/demo\/t$/);
});
test('lsof +L1 : fichier supprimé encore ouvert, alignement de lsof (VM)', () => {
  assert.deepStrictEqual(term('root', 'lsof +L1').lignes, [
    'COMMAND  PID USER FD   TYPE DEVICE SIZE/OFF NLINK NODE NAME',
    'sleep   6531  bob 3w   REG   0,31  1000000     0   ' + term('root', 'lsof +L1').lignes[1].split(/\s+/)[8] + ' /tmp/app.log (deleted)',
  ]);
  assert.match(term('root', 'lsof +L1').lignes[1], /^sleep   6531  bob 3w   REG   0,\d\d  1000000     0 +\d+ \/tmp\/app\.log \(deleted\)$/);
});
test('ls -l /proc/PID/fd et /proc/PID/status (VM)', () => {
  assert.deepStrictEqual(term('root', 'ls -l /proc/6531/fd').lignes, [
    'total 0',
    'lr-x------ 1 bob bob 64 Dec  4 08:40 0 -> /dev/null',
    'l-wx------ 1 bob bob 64 Dec  4 08:40 3 -> /tmp/app.log (deleted)',
  ]);
  const st = term('root', 'cat /proc/6531/status').lignes;
  for (const l of ['Name:\tsleep', 'State:\tS (sleeping)', 'PPid:\t6528', 'Uid:\t1002\t1002\t1002\t1002', 'Gid:\t1003\t1003\t1003\t1003', 'Groups:\t1003 ',
    'SigBlk:\t0000000000000000', 'SigIgn:\t0000000000000006', 'SigCgt:\t0000000000000000', 'CapEff:\t0000000000000000', 'NoNewPrivs:\t0']) {
    assert.ok(st.includes(l), 'ligne absente : ' + JSON.stringify(l));
  }
});
test('getfacl : #effective quand le masque réduit l\'entrée, ls marque « + » (VM)', () => {
  /* Sans -p, getfacl d'un chemin absolu avertit d'abord sur la sortie d'erreur (VM, constat F56). */
  assert.deepStrictEqual(term('root', 'getfacl /srv/demo/acl').lignes, [
    "getfacl: Removing leading '/' from absolute path names",
    '# file: srv/demo/acl', '# owner: alice', '# group: dev', 'user::rw-', 'user:bob:rw-\t#effective:r--', 'group::r--', 'mask::r--', 'other::---', '',
  ]);
  assert.match(term('root', 'ls -l /srv/demo').lignes.find((l) => / acl$/.test(l)), /^-rw-r-----\+ 1 alice dev +0 Dec  4 08:40 acl$/);
});
test('findmnt : options dans l\'ordre du noyau (VM)', () => {
  assert.deepStrictEqual(term('root', 'findmnt /srv/demo/t').lignes, [
    'TARGET      SOURCE FSTYPE OPTIONS',
    '/srv/demo/t tmpfs  tmpfs  rw,nosuid,noexec,relatime,size=1024k,nr_inodes=8,inode64',
  ]);
});
test('ps -eo pid,ppid,stat,comm : colonnes numériques sur sept', () => {
  assert.deepStrictEqual(term('root', 'ps -eo pid,ppid,stat,comm').lignes, ['    PID    PPID STAT COMMAND', '   6531    6528 S    sleep']);
});
test('terminal : commande hors des outils de l\'exercice', () => {
  const m = LinuxSim.machine.construire({ systeme: DEF });
  const r = LinuxSim.term.executer(m, 'top', { outils: ['df', 'ls'] });
  assert.strictEqual(r.refuse, true);
  assert.strictEqual(r.statut, 127);
  assert.match(r.lignes[0], /commande non disponible dans ce scénario/);
  LinuxSim.term.executer(m, 'df', { outils: ['df', 'ls'] });
  LinuxSim.term.executer(m, 'df -h', { outils: ['df', 'ls'] });
  assert.strictEqual(m.compteurs.df, 2);
});
test('messages d\'erreur de coreutils (VM)', () => {
  const s = LinuxSim.fs.construire(DEF);
  const c = (u, l) => LinuxSim.fs.commande(LinuxSim.fs.copier(s), LinuxSim.fs.cred(s, { utilisateur: u }), l);
  assert.deepStrictEqual(c('bob', 'cat /srv/demo/projet/notes.txt').sortie, ['cat: /srv/demo/projet/notes.txt: Permission denied']);
  assert.deepStrictEqual(c('root', 'ln /srv/demo/run.sh /srv/demo/t/hl').sortie, ["ln: failed to create hard link '/srv/demo/t/hl' => '/srv/demo/run.sh': Invalid cross-device link"]);
  assert.deepStrictEqual(c('root', 'ln /srv/demo/projet /srv/demo/p2').sortie, ['ln: /srv/demo/projet: hard link not allowed for directory']);
  assert.deepStrictEqual(c('root', 'cat /srv/demo/run.sh/x').sortie, ['cat: /srv/demo/run.sh/x: Not a directory']);
});
