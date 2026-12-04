'use strict';
/* Modes, droits, liens et identités (M01 à M04). Chaque comportement cite sa source : page de
 * manuel, code du noyau 6.12, ou mesure dans la VM de labo (Debian 13, coreutils 9.7). */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim, systeme, sys, cred, op } = require('./helpers.js');
const M = LinuxSim.mode;

const f = (chemin, mode, proprio, groupe, extra) => Object.assign({ chemin, type: 'f', mode, proprio: proprio || 'root', groupe: groupe || 'root' }, extra || {});
const d = (chemin, mode, proprio, groupe, extra) => Object.assign({ chemin, type: 'd', mode, proprio: proprio || 'root', groupe: groupe || 'root' }, extra || {});

test('mode : octal et symbolique dans les deux sens (ls -l, inode(7))', () => {
  assert.strictEqual(M.symbolique(M.lire('4755'), 'f'), '-rwsr-xr-x');
  assert.strictEqual(M.symbolique(M.lire('4644'), 'f'), '-rwSr--r--');
  assert.strictEqual(M.symbolique(M.lire('2770'), 'd'), 'drwxrws---');
  assert.strictEqual(M.symbolique(M.lire('1777'), 'd'), 'drwxrwxrwt');
  assert.strictEqual(M.symbolique(M.lire('1776'), 'd'), 'drwxrwxrwT');
  assert.strictEqual(M.octal(M.depuisSymbolique('-rwsr-x---'), 4), '4750');
  assert.strictEqual(M.octal(M.depuisSymbolique('drwxrwsr-t'), 4), '3775');
  assert.ok(Number.isNaN(M.lire('9z')));
});
test('umask : un masque, pas une soustraction (VM : umask 033 → 644)', () => {
  assert.strictEqual(M.octal(M.appliquerUmask(M.lire('0666'), M.lire('0033')), 4), '0644');
  assert.strictEqual(M.octal(M.appliquerUmask(M.lire('0777'), M.lire('0027')), 4), '0750');
});
test('chmod numérique sur un répertoire garde setuid et setgid (coreutils 9.7, VM : 3775 → chmod 0755 → 2755… )', () => {
  assert.strictEqual(M.octal(M.chmod(M.lire('2775'), '0755', true, 0), 4), '2755');
  assert.strictEqual(M.octal(M.chmod(M.lire('2775'), '00755', true, 0), 4), '0755');
  assert.strictEqual(M.octal(M.chmod(M.lire('2775'), '0755', false, 0), 4), '0755');
  assert.strictEqual(M.octal(M.chmod(M.lire('0644'), 'g+w,o-r', false, 0), 4), '0660');
  assert.strictEqual(M.octal(M.chmod(M.lire('0644'), 'u+s', false, 0), 4), '4644');
});
test('création dans un répertoire setgid : groupe du répertoire, setgid hérité par un sous-répertoire (VM : f 644 alice:dev, d 2755)', () => {
  const s = sys([d('/srv/t/p', '2777', 'root', 'dev')]);
  const c = cred(s, 'alice');
  const rf = LinuxSim.fs.operer(s, c, 'creer', { chemin: '/srv/t/p/f' });
  const rd = LinuxSim.fs.operer(s, c, 'creer', { chemin: '/srv/t/p/d', type: 'd' });
  assert.ok(rf.ok && rd.ok);
  assert.strictEqual(M.octal(rf.valeur.mode, 4), '0644');
  assert.strictEqual(rf.valeur.gid, 1000);
  assert.strictEqual(M.octal(rd.valeur.mode, 4), '2755');
});
test('résolution : x sur chaque répertoire, vérifié avant la recherche du nom (path_resolution(7))', () => {
  const s = sys([d('/srv/t/p', '0700'), f('/srv/t/p/n', '0644')]);
  const absent = op(s, 'alice', 'lire', { chemin: '/srv/t/p/absent' });
  assert.strictEqual(absent.errno, 'EACCES', 'le refus de traversée passe avant ENOENT');
  assert.strictEqual(absent.cause.ou.composant, 3);
});
test('liens symboliques : quarante suivis, ELOOP au quarante et unième (VM : l40 st=0, l41 ELOOP)', () => {
  const arbre = [f('/srv/t/l0', '0644')];
  for (let i = 1; i <= 41; i++) arbre.push({ chemin: '/srv/t/l' + i, type: 'l', cible: 'l' + (i - 1) });
  const s = sys(arbre);
  assert.ok(op(s, 'alice', 'lire', { chemin: '/srv/t/l40' }).ok);
  assert.strictEqual(op(s, 'alice', 'lire', { chemin: '/srv/t/l41' }).errno, 'ELOOP');
});
test('lien relatif interprété depuis le répertoire du lien', () => {
  const s = sys([d('/srv/t/a', '0755'), f('/srv/t/a/cible', '0644'), f('/srv/t/cible', '0600'), { chemin: '/srv/t/a/l', type: 'l', cible: 'cible' }]);
  const r = LinuxSim.fs.resoudre(s, cred(s, 'alice'), '/srv/t/a/l', { suivre: true });
  assert.ok(r.ok);
  assert.strictEqual(r.ino, LinuxSim.fs.resoudre(s, cred(s, 'root'), '/srv/t/a/cible', { suivre: true }).ino);
});
test('une seule classe : propriétaire refusé alors que les autres lisent (fichier 0064, VM ; acl(5))', () => {
  const s = sys([f('/srv/t/n', '0064', 'alice', 'dev')]);
  assert.strictEqual(op(s, 'alice', 'lire', { chemin: '/srv/t/n' }).errno, 'EACCES');
  assert.ok(op(s, 'bob', 'lire', { chemin: '/srv/t/n' }).ok);
  /* Mesure VM du 2026-12-04 : un fichier 0604 reste lisible par son propriétaire (rw-). */
  assert.ok(op(sys([f('/srv/t/n', '0604', 'alice', 'dev')]), 'alice', 'lire', { chemin: '/srv/t/n' }).ok);
});
test('root : CAP_DAC_OVERRIDE lit un fichier 000, mais n\'exécute que si un bit x existe (generic_permission, VM)', () => {
  const s = sys([f('/srv/t/zero', '0000'), f('/srv/t/nox', '0644'), f('/srv/t/unx', '0700', 'alice')]);
  assert.ok(op(s, 'root', 'lire', { chemin: '/srv/t/zero' }).ok);
  assert.strictEqual(op(s, 'root', 'executer', { chemin: '/srv/t/nox' }).errno, 'EACCES');
  assert.ok(op(s, 'root', 'executer', { chemin: '/srv/t/unx' }).ok);
});
test('CAP_DAC_READ_SEARCH seule : lecture et traversée, pas d\'écriture', () => {
  const s = sys([d('/srv/t/p', '0700'), f('/srv/t/p/n', '0600')]);
  const a = { id: 'sauv', utilisateur: 'alice', capabilities: ['CAP_DAC_READ_SEARCH'] };
  assert.ok(op(s, a, 'lire', { chemin: '/srv/t/p/n' }).ok);
  assert.strictEqual(op(s, a, 'ecrire', { chemin: '/srv/t/p/n', texte: 'x' }).errno, 'EACCES');
});
test('ordre des contrôles : EROFS, puis immuable, puis droits (may_open, VM : rm d\'un immuable → EPERM)', () => {
  const montages = [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/ro', fs: 'ext4', options: ['ro'] }];
  const s = sys([f('/srv/t/ro/n', '0000', 'root', 'root', { attributs: ['i'] }), f('/srv/t/i', '0644', 'root', 'root', { attributs: ['i'] })], { montages });
  assert.strictEqual(op(s, 'alice', 'ecrire', { chemin: '/srv/t/ro/n', texte: 'x' }).errno, 'EROFS');
  assert.strictEqual(op(s, 'root', 'supprimer', { chemin: '/srv/t/i' }).errno, 'EPERM');
});
test('noexec passe avant les droits ; « sh script » lit le fichier quand même (VM : st=126 puis 0)', () => {
  const montages = [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw', 'noexec'] }];
  const s = sys([f('/srv/t/m/deploy.sh', '0755', 'root', 'root', { interpreteur: '/bin/sh' })], { montages });
  assert.strictEqual(op(s, 'alice', 'executer', { chemin: '/srv/t/m/deploy.sh' }).errno, 'EACCES');
  assert.ok(op(s, 'alice', 'interpreter', { chemin: '/srv/t/m/deploy.sh' }).ok);
});
test('sticky : seuls le propriétaire du fichier, celui du répertoire ou CAP_FOWNER suppriment (VM : rm et mv → EPERM)', () => {
  const s = sys([d('/srv/t/st', '1777', 'alice', 'alice'), f('/srv/t/st/b', '0666', 'bob')]);
  assert.strictEqual(op(s, 'root', 'renommer', { chemin: '/srv/t/st/b', vers: '/srv/t/st/c' }).ok, true);
  assert.ok(op(s, 'alice', 'supprimer', { chemin: '/srv/t/st/b' }).ok, 'propriétaire du répertoire');
  assert.ok(op(s, 'bob', 'supprimer', { chemin: '/srv/t/st/b' }).ok, 'propriétaire du fichier');
  const s2 = sys([d('/srv/t/st', '1777'), f('/srv/t/st/b', '0666', 'bob')]);
  assert.strictEqual(op(s2, 'alice', 'renommer', { chemin: '/srv/t/st/b', vers: '/srv/t/st/c' }).errno, 'EPERM');
});
test('supprimer demande w et x sur le parent, pas de droit sur le fichier (VM : rm dans 0777 d\'un fichier 0444)', () => {
  const s = sys([d('/srv/t/w', '0777'), f('/srv/t/w/f', '0444'), d('/srv/t/nw', '0755'), f('/srv/t/nw/f', '0666', 'alice')]);
  assert.ok(op(s, 'alice', 'supprimer', { chemin: '/srv/t/w/f' }).ok);
  assert.strictEqual(op(s, 'alice', 'supprimer', { chemin: '/srv/t/nw/f' }).errno, 'EACCES');
});
test('lien dur : EXDEV, EPERM pour un répertoire, protected_hardlinks (link(2), VM)', () => {
  const montages = [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw'] }];
  const s = sys([d('/srv/t/m', '0777'), f('/srv/t/n', '0644', 'alice'), d('/srv/t/rep', '0755'), d('/srv/t/tmp', '1777'), f('/srv/t/tmp/a', '0644', 'alice', 'alice')], { montages });
  assert.strictEqual(op(s, 'root', 'lien-dur', { chemin: '/srv/t/n', vers: '/srv/t/m/n' }).errno, 'EXDEV');
  assert.strictEqual(op(s, 'root', 'lien-dur', { chemin: '/srv/t/rep', vers: '/srv/t/rep2' }).errno, 'EPERM');
  assert.strictEqual(op(s, 'bob', 'lien-dur', { chemin: '/srv/t/tmp/a', vers: '/srv/t/tmp/b' }).errno, 'EPERM');
  assert.ok(op(s, 'alice', 'lien-dur', { chemin: '/srv/t/tmp/a', vers: '/srv/t/tmp/b' }).ok);
});
test('ACL : le masque limite l\'entrée nommée, chmod du groupe change le masque (acl(5), VM)', () => {
  const s = sys([f('/srv/t/acl', '0640', 'alice', 'dev', { acl: ['user:bob:rw-'] })]);
  assert.ok(op(s, 'bob', 'ecrire', { chemin: '/srv/t/acl', texte: 'x' }).ok, 'masque recalculé à rw-');
  const s2 = LinuxSim.fs.copier(s);
  assert.ok(LinuxSim.fs.operer(s2, cred(s2, 'alice'), 'chmod', { chemin: '/srv/t/acl', mode: '0640' }).ok);
  const r = LinuxSim.fs.operer(s2, cred(s2, 'bob'), 'ecrire', { chemin: '/srv/t/acl', texte: 'x' });
  assert.strictEqual(r.errno, 'EACCES');
  assert.strictEqual(r.cause.code, 'FS_ACL_MASQUE');
});
test('chown retire setuid ; chmod retire setgid hors du groupe sans CAP_FSETID (chown(2), inode_init_owner)', () => {
  const s = sys([f('/srv/t/b', '6755', 'alice', 'dev')]);
  const s1 = LinuxSim.fs.copier(s);
  assert.ok(LinuxSim.fs.operer(s1, cred(s1, 'root'), 'chown', { chemin: '/srv/t/b', proprio: 'bob' }).ok);
  const i1 = s1.inodes[LinuxSim.fs.resoudre(s1, cred(s1, 'root'), '/srv/t/b', {}).ino];
  assert.strictEqual(M.octal(i1.mode, 4), '0755');
  const s2 = sys([f('/srv/t/g', '0755', 'bob', 'dev')]);
  assert.ok(LinuxSim.fs.operer(s2, cred(s2, 'bob'), 'chmod', { chemin: '/srv/t/g', mode: '2755' }).ok);
  const i2 = s2.inodes[LinuxSim.fs.resoudre(s2, cred(s2, 'root'), '/srv/t/g', {}).ino];
  assert.strictEqual(M.octal(i2.mode, 4), '0755', 'bob n\'est pas dans dev : setgid retiré');
});
test('execve : setuid ignoré sur un script, sous nosuid et avec no_new_privs ; appliqué sur un binaire (execve(2), VM)', () => {
  const montages = [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw', 'nosuid'] }];
  const s = sys([f('/srv/t/bin', '4755'), f('/srv/t/s.sh', '4755', 'root', 'root', { interpreteur: '/bin/sh' }), f('/srv/t/m/bin', '4755')], { montages });
  const e = (a, c) => op(s, a, 'executer', { chemin: c }).valeur;
  assert.strictEqual(e('alice', '/srv/t/bin').euid, 0);
  assert.strictEqual(e('alice', '/srv/t/s.sh').euid, 1001);
  assert.deepStrictEqual(e('alice', '/srv/t/s.sh').ignore, ['script']);
  assert.strictEqual(e('alice', '/srv/t/m/bin').euid, 1001);
  assert.strictEqual(e({ id: 'n', utilisateur: 'alice', nnp: true }, '/srv/t/bin').euid, 1001);
});
test('capabilities de fichier : P\'perm = (P(inh) & F(inh)) | (F(perm) & bset), effectif si F(eff) (capabilities(7))', () => {
  const s = sys([f('/srv/t/py', '0755', 'root', 'root', { capabilities: 'cap_net_bind_service=ep' })]);
  const v = op(s, 'alice', 'executer', { chemin: '/srv/t/py' }).valeur;
  assert.deepStrictEqual(v.capabilities, ['CAP_NET_BIND_SERVICE']);
});
test('groupes de session : un ajout dans la base ne change pas un processus déjà lancé (credentials(7))', () => {
  const s = sys([f('/srv/t/n', '0640', 'root', 'dev')], { utilisateurs: [{ nom: 'alice', groupes: [] }, { nom: 'bob', groupes: [] }] });
  const r1 = LinuxSim.fs.commande(s, LinuxSim.fs.credRoot(), 'usermod -aG dev alice');
  assert.strictEqual(r1.statut, 0);
  const ancienne = cred(LinuxSim.fs.construire(systeme([], { utilisateurs: [{ nom: 'alice', groupes: [] }] })), 'alice');
  assert.strictEqual(LinuxSim.fs.operer(s, ancienne, 'lire', { chemin: '/srv/t/n' }).errno, 'EACCES');
  const nouvelle = LinuxSim.fs.commande(s, ancienne, 'reconnexion').cred;
  assert.ok(LinuxSim.fs.operer(s, nouvelle, 'lire', { chemin: '/srv/t/n' }).ok);
});
test('espace : rendu seulement quand il n\'y a plus ni nom ni descripteur (unlink(2))', () => {
  const def = systeme([d('/var/log', '0755')], {
    montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/var', fs: 'ext4', options: ['rw'], taille: '1G' }],
    processus: [{ pid: 2001, comm: 'app', utilisateur: 'bob', fds: [{ fd: 3, chemin: '/var/log/app.log', supprime: true, taille: '900M' }] }],
  });
  const s = LinuxSim.fs.construire(def);
  assert.ok(LinuxSim.fs.usage(s, '/var').libre < 200 * 1024 * 1024);
  assert.strictEqual(LinuxSim.fs.du(s, '/var'), 0, 'du ne voit plus le fichier');
  assert.strictEqual(LinuxSim.fs.commande(s, LinuxSim.fs.credRoot(), ': > /proc/2001/fd/3').statut, 0);
  assert.ok(LinuxSim.fs.usage(s, '/var').libre > 900 * 1024 * 1024);
  const s2 = LinuxSim.fs.construire(def);
  LinuxSim.fs.commande(s2, LinuxSim.fs.credRoot(), 'kill 2001');
  assert.ok(LinuxSim.fs.usage(s2, '/var').libre > 900 * 1024 * 1024, 'la fin du processus ferme le descripteur');
});
test('inodes : ENOSPC par manque d\'inodes alors qu\'il reste des blocs (VM : tmpfs nr_inodes=8, touch → No space left on device)', () => {
  const montages = [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw'], inodes: 8 }];
  const s = sys([d('/srv/t/m', '0777'), f('/srv/t/m/f{n}', '0644', 'root', 'root', { nombre: 7 })], { montages });
  const r = LinuxSim.fs.commande(s, cred(s, 'alice'), 'touch /srv/t/m/f8');
  assert.deepStrictEqual(r.sortie, ["touch: cannot touch '/srv/t/m/f8': No space left on device"]);
  assert.strictEqual(LinuxSim.fs.usage(s, '/srv/t/m').inodes_libres, 0);
});
test('montage qui masque : le fichier existe sous le point de montage, invisible (mount(8))', () => {
  const montages = [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/data', fs: 'ext4', options: ['rw'], source: '/dev/vdb1' }];
  const s = sys([d('/srv/t/data', '0755'), f('/srv/t/data/vieux', '0644', 'root', 'root', { sous_montage: true, taille: '10M' })], { montages });
  assert.strictEqual(op(s, 'root', 'lire', { chemin: '/srv/t/data/vieux' }).errno, 'ENOENT');
  assert.ok(LinuxSim.fs.usage(s, '/').utilise >= 10 * 1024 * 1024, 'df du système du dessous les compte');
});
