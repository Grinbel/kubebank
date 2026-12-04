'use strict';
/* Divergences entre la VM de labo et le moteur relevées en écrivant les modules
 * (.cache/sysbank/divergences-modules.md, 2026-12-04) : un test par divergence corrigée, qui
 * échouait avant la correction du moteur. Attendus : relevés de la VM recopiés dans le fichier
 * des divergences. L'ensemble ambiant levé sans l'héritable est couvert par F47
 * (adverse-fichiers.test.js). */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim } = require('./helpers.js');

const L = LinuxSim, SD = L.systemd, U = '/etc/systemd/system/';
const machine = (def) => L.machine.construire(SD.definitionMachine(def)).systemd;
const depart = { pid_base: 1000, processus: [{ pid: 1, comm: 'systemd', recolte: true }, { pid: 950, ppid: 1, comm: 'sh', utilisateur: 'alice' }] };

test('DIV-01 : capability de fichier « =p » sans « e » : l\'ensemble effectif reste vide, bind 80 refusé', () => {
  const tr = L.proc.simuler({ depart, programme: [{ t: 1, pid: 950, action: 'exec', comm: 'py', fichier: { capabilities: 'cap_net_bind_service=p' } }, { t: 2, pid: 950, action: 'bind', port: 80 }] });
  assert.deepStrictEqual(tr.erreurs.map((e) => e.errno), ['EACCES']);
  const tr2 = L.proc.simuler({ depart, programme: [{ t: 1, pid: 950, action: 'exec', comm: 'py', fichier: { capabilities: 'cap_net_bind_service=ep' } }, { t: 2, pid: 950, action: 'bind', port: 80 }] });
  assert.deepStrictEqual(tr2.erreurs, []);
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/p', type: 'f', mode: '0755', capabilities: 'cap_net_bind_service=p' }] });
  assert.strictEqual(s.inodes[L.fs.resoudre(s, L.fs.credRoot(), '/srv/p').ino].capabilities.eff, false);
});

test('DIV-02 : socket Accept=yes sans modèle : elle écoute, la première connexion la fait échouer (resources)', () => {
  const st = machine({ fichiers: { [U + 'echo.socket']: '[Socket]\nListenStream=127.0.0.1:7777\nAccept=yes\n', [U + 'echo.service']: '[Service]\nExecStart=/usr/local/bin/echo\n' },
    programmes: { '/usr/local/bin/echo': { socket: true } } });
  assert.strictEqual(SD.commande(st, 'systemctl start echo.socket').statut, 0);
  assert.deepStrictEqual([SD.rt(st, 'echo.socket').actif, SD.rt(st, 'echo.socket').sous], ['active', 'listening']);
  const c = SD.commande(st, 'connexion 7777');
  assert.strictEqual(c.statut, 1);
  assert.deepStrictEqual([SD.rt(st, 'echo.socket').actif, SD.proprietes(st, 'echo.socket').Result], ['failed', 'resources']);
  assert.ok(st.journal.some((e) => e.texte === 'echo.socket: Failed to load connection service unit: No such file or directory'));
});

test('DIV-03 : Accept=yes avec Service= : bad-setting, démarrage refusé', () => {
  const st = machine({ fichiers: { [U + 'echo.socket']: '[Socket]\nListenStream=127.0.0.1:7777\nAccept=yes\nService=echo.service\n', [U + 'echo.service']: '[Service]\nExecStart=/usr/local/bin/echo\n' },
    programmes: { '/usr/local/bin/echo': { socket: true } } });
  const r = SD.commande(st, 'systemctl start echo.socket');
  assert.deepStrictEqual(r, { lignes: ['Failed to start echo.socket: Unit echo.socket has a bad unit file setting.', 'See system logs and \'systemctl status echo.socket\' for details.'], statut: 1 });
  assert.ok(st.journal.some((e) => e.texte === 'echo.socket: Explicit service configuration for accepting socket units not supported. Refusing.'));
});

test('DIV-04 : unité en échec, fichier modifié : reset-failed puis start relit le fichier ; stop puis start garde l\'ancien', () => {
  const ex = { id: 't', type: 'unites-systemd',
    fichiers: { [U + 'api.service']: '[Service]\nExecStart=/srv/m11/api\n', '/srv/m11/api.service.corrige': '[Service]\nEnvironment=CONFIG=/etc/api/api.conf\nExecStart=/srv/m11/api\n' },
    programmes: { '/srv/m11/api': { besoin_env: ['CONFIG'] } },
    etat: { actives: ['api.service'], commandes: ['mv /srv/m11/api.service.corrige /etc/systemd/system/api.service', 'systemctl restart api'] },
    objectifs: [{ id: 'valeur', type: 'directive-effective', unite: 'api.service', directive: 'Environment', variable: 'CONFIG', valeur: '/etc/api/api.conf' }, { id: 'actif', type: 'etat-unite', unite: 'api.service', attendu: 'active' }] };
  const ok = (cmds) => L.exercise.evaluate(ex, { commandes: cmds }, {}).objectifs.map((o) => o.ok);
  assert.deepStrictEqual(ok(['systemctl reset-failed api', 'systemctl start api']), [true, true]);
  assert.deepStrictEqual(ok(['systemctl stop api', 'systemctl start api']), [false, false]);
});

test('DIV-05 : tmpfs plus petit que son contenu : rien n\'est libéré, le lint le signale', () => {
  const def = { machine: { ram: '2G', cpus: 2 }, duree: 5, tmpfs: [{ point: '/srv/m08/cache', taille: '500M', utilise: '900M' }], processus: [] };
  const m = L.machine.construire({ systeme: {}, ressources: def });
  const free = L.term.executer(m, 'free -m').lignes;
  assert.match(free[1], /^Mem: +\d+ +\d+ +\d+ +900 /, free.join('\n'));
  assert.ok(L.lint({ type: 'ressources', ressources: def }).some((d) => d.code === 'MEM_TMPFS'));
});

test('DIV-06 : user namespace à correspondance identité : l\'UID non nul du namespace perd les capabilities', () => {
  const s = L.fs.construire({ arbre: [{ chemin: '/srv/a/f', type: 'f', mode: '0000', proprio: 'alice', groupe: 'alice' }] });
  const ident = L.fs.cred(s, { utilisateur: 'alice', capabilities: 'all', userns: { uid_map: ['1001 1001 1'], gid_map: ['1002 1002 1'] } });
  assert.strictEqual(L.fs.operer(s, ident, 'lire', { chemin: '/srv/a/f' }).errno, 'EACCES');
  const root = L.fs.cred(s, { utilisateur: 'alice', capabilities: 'all', userns: { uid_map: ['0 1001 1'], gid_map: ['0 1002 1'] } });
  assert.ok(L.fs.operer(s, root, 'lire', { chemin: '/srv/a/f' }).ok);
});

test('DIV-07 : NVMe est intégré au noyau cloud : il ne manque jamais à l\'initramfs', () => {
  const v = L.exercise.evaluate({ id: 't', type: 'demarrage', fichiers: { '/etc/initramfs-tools/initramfs.conf': 'MODULES=dep\n' },
    noyau: { materiel: { racine: { controleur: 'virtio_blk' }, racine_apres_reboot: { controleur: 'nvme' } }, initramfs: ['virtio_blk'] },
    objectifs: [{ type: 'atteint', cible: 'multi-user.target' }] }, { commandes: ['reboot'] }, {});
  assert.ok(v.ok, JSON.stringify(v.diagnostic));
});
