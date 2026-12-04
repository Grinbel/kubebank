'use strict';
/* Sous-système « systemd » (partie H d'engine.js) : un scénario par code du catalogue
 * (familles M10 à M12), puis les comportements mesurés dans la VM de labo (systemd 257,
 * noyau 6.12) le 2026-12-04. */
const test = require('node:test');
const assert = require('node:assert');
const H = require('./helpers.js');
const { LinuxSim, indicesPropres } = H;

const SD = LinuxSim.systemd;
const U = '/etc/systemd/system/';
/* Un exercice unites-systemd (ou demarrage) évalué tel quel, sans publication. */
function ev(ex, rep) {
  return LinuxSim.exercise.evaluate(Object.assign({ id: 't', type: 'unites-systemd' }, ex), rep === undefined ? null : rep, {});
}
function premier(v) { if (v.diagnostic) return v.diagnostic; const o = v.objectifs.find((x) => !x.ok); return o ? o.diagnostic : null; }
/* Machine systemd seule, pour les commandes et les rendus. */
function machine(def) { return LinuxSim.machine.construire(SD.definitionMachine(def)).systemd; }
function cmd(st, l) { return SD.commande(st, l); }
const SIMPLE = { '/usr/local/bin/app': {} };

/* ---- Un scénario par code ---- */
const SCENARIOS = {
  SD_DEPENDANCE_SANS_ORDRE: {
    ex: { fichiers: { [U + 'web.service']: '[Unit]\nRequires=db.service\n\n[Service]\nExecStart=/usr/local/bin/web\n', [U + 'db.service']: '[Service]\nType=notify\nExecStart=/usr/local/bin/db\n' },
      programmes: { '/usr/local/bin/web': { exige_pret: ['db.service'] }, '/usr/local/bin/db': { notify: true, pret_apres: '2s' } },
      scenario: ['systemctl start web'], objectifs: [{ type: 'avant', a: 'db.service', b: 'web.service' }] },
    ou: { unite: 'web.service', directive: 'Requires' },
  },
  SD_ORDRE_SANS_DEPENDANCE: {
    ex: { fichiers: { [U + 'web.service']: '[Unit]\nAfter=db.service\n\n[Service]\nExecStart=/usr/local/bin/web\n', [U + 'db.service']: '[Service]\nExecStart=/usr/local/bin/db\n' },
      programmes: { '/usr/local/bin/web': {}, '/usr/local/bin/db': {} },
      scenario: ['systemctl start web'], objectifs: [{ type: 'avant', a: 'db.service', b: 'web.service' }] },
    ou: { unite: 'web.service', directive: 'After' },
  },
  SD_CYCLE_ORDRE: {
    ex: { fichiers: { [U + 'a.service']: '[Unit]\nWants=b.service\nAfter=b.service\n\n[Service]\nExecStart=/usr/local/bin/app\n', [U + 'b.service']: '[Unit]\nAfter=a.service\n\n[Service]\nExecStart=/usr/local/bin/app\n' },
      programmes: SIMPLE, objectifs: [{ type: 'lint' }] },
    ou: { directive: 'After' },
    avant: (ex) => Object.assign(ex, { etat: { charge: ['a.service', 'b.service'] } }),
  },
  SD_DEPENDANCE_TROP_FAIBLE: {
    ex: { fichiers: { [U + 'web.service']: '[Unit]\nWants=db.service\nAfter=db.service\n\n[Service]\nExecStart=/usr/local/bin/app\n', [U + 'db.service']: '[Service]\nType=oneshot\nExecStart=/usr/local/bin/db\n' },
      programmes: { '/usr/local/bin/app': {}, '/usr/local/bin/db': { sort: { apres: '0', code: 1 } } },
      scenario: ['systemctl start web'], objectifs: [{ type: 'job', unite: 'web.service', attendu: 'dependency' }] },
    ou: { unite: 'web.service', directive: 'Wants' },
  },
  SD_DEPENDANCE_TROP_FORTE: {
    ex: { fichiers: { [U + 'web.service']: '[Unit]\nRequires=cache.service\nAfter=cache.service\n\n[Service]\nExecStart=/usr/local/bin/app\n', [U + 'cache.service']: '[Service]\nType=oneshot\nExecStart=/usr/local/bin/cache\n' },
      programmes: { '/usr/local/bin/app': {}, '/usr/local/bin/cache': { sort: { apres: '0', code: 1 } } },
      scenario: ['systemctl start web'], objectifs: [{ type: 'etat-unite', unite: 'web.service' }] },
    ou: { unite: 'web.service', directive: 'Requires' },
  },
  SD_ARRET_NON_LIE: {
    ex: { fichiers: { [U + 'web.service']: '[Unit]\nWants=db.service\nAfter=db.service\n\n[Service]\nExecStart=/usr/local/bin/app\n', [U + 'db.service']: '[Service]\nExecStart=/usr/local/bin/app\n' },
      programmes: SIMPLE, etat: { actives: ['web.service'] },
      scenario: ['systemctl stop db'], objectifs: [{ type: 'etat-unite', unite: 'web.service', attendu: 'inactive' }] },
    ou: { unite: 'web.service' },
  },
  SD_TYPE_SERVICE: {
    ex: { fichiers: { [U + 'demon.service']: '[Service]\nExecStart=/usr/local/bin/demon\n' },
      programmes: { '/usr/local/bin/demon': { fork: true } },
      scenario: ['systemctl start demon', 'avancer 5s'], objectifs: [{ type: 'etat-unite', unite: 'demon.service' }] },
    ou: { unite: 'demon.service', directive: 'Type' },
  },
  SD_RESTART_BOUCLE: {
    ex: { fichiers: { [U + 'job.service']: '[Service]\nExecStart=/usr/local/bin/job\nRestart=on-failure\nRestartSec=30s\n' },
      programmes: { '/usr/local/bin/job': { sort: { apres: '1s', code: 0 } } },
      scenario: ['systemctl start job', 'avancer 5min'], objectifs: [{ type: 'redemarrages', unite: 'job.service', min: 3 }] },
    ou: { unite: 'job.service', directive: 'Restart' },
  },
  SD_START_LIMIT: {
    ex: { fichiers: { [U + 'job.service']: '[Service]\nExecStart=/usr/local/bin/job\nRestart=always\n' },
      programmes: { '/usr/local/bin/job': { sort: { apres: '1s', code: 1 } } },
      scenario: ['systemctl start job', 'avancer 2min'], objectifs: [{ type: 'etat-unite', unite: 'job.service' }] },
    ou: { unite: 'job.service' },
  },
  SD_DROPIN_PRIORITE: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\nEnvironment=MODE=dev\n', [U + 'app.service.d/10-prod.conf']: '[Service]\nEnvironment=MODE=prod\n', '/usr/lib/systemd/system/app.service.d/50-vendor.conf': '[Service]\nEnvironment=MODE=vendor\n' },
      programmes: SIMPLE, objectifs: [{ type: 'directive-effective', unite: 'app.service', directive: 'Environment', variable: 'MODE', valeur: 'prod' }] },
    ou: { unite: 'app.service', directive: 'Environment', fichier: '/usr/lib/systemd/system/app.service.d/50-vendor.conf' },
  },
  SD_LISTE_NON_VIDEE: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n', [U + 'app.service.d/override.conf']: '[Service]\nExecStart=/usr/local/bin/app --verbose\n' },
      programmes: SIMPLE, scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', directive: 'ExecStart', fichier: U + 'app.service.d/override.conf' },
  },
  /* Relecture adverse ADV-SD-03 : drop-in qui vide la liste sans rien remettre. */
  SD_UNITE_REFUSEE: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n', [U + 'app.service.d/override.conf']: '[Service]\nExecStart=\n' },
      programmes: SIMPLE, scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', directive: 'ExecStart', fichier: U + 'app.service.d/override.conf', ligne: 2 },
  },
  SD_DAEMON_RELOAD: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\nEnvironment=MODE=dev\n' },
      /* Unité active : une unité inactive serait déchargée et relue sans daemon-reload (oracle sd05). */
      programmes: SIMPLE, etat: { charge: ['app.service'], actives: ['app.service'] }, modifiable: [{ cible: U + 'app.service', champs: ['contenu'] }],
      objectifs: [{ type: 'directive-effective', unite: 'app.service', directive: 'Environment', variable: 'MODE', valeur: 'prod' }] },
    rep: { modifications: { [U + 'app.service']: { contenu: '[Service]\nExecStart=/usr/local/bin/app\nEnvironment=MODE=prod\n' } } },
    ou: { unite: 'app.service' },
  },
  SD_INSTALL_ABSENT: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE,
      objectifs: [{ type: 'active-au-demarrage', unite: 'app.service' }] },
    rep: { commandes: ['systemctl enable app'] },
    ou: { unite: 'app.service', section: 'Install' },
  },
  SD_NON_ACTIVEE: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n\n[Install]\nWantedBy=multi-user.target\n' }, programmes: SIMPLE,
      objectifs: [{ type: 'active-au-demarrage', unite: 'app.service' }] },
    rep: { commandes: ['systemctl start app'] },
    ou: { unite: 'app.service' },
  },
  SD_MASQUE: {
    ex: { fichiers: { [U + 'app.service']: { lien: '/dev/null' }, '/usr/lib/systemd/system/app.service': '[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE,
      scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', fichier: U + 'app.service' },
  },
  SD_SOCKET: {
    ex: { fichiers: { [U + 'echo.socket']: '[Socket]\nListenStream=7777\n\n[Install]\nWantedBy=sockets.target\n', [U + 'echo-srv.service']: '[Service]\nExecStart=/usr/local/bin/echo\n' },
      programmes: { '/usr/local/bin/echo': { socket: true } },
      scenario: ['systemctl start echo.socket', 'connexion 7777'], objectifs: [{ type: 'connexion', port: 7777 }] },
    ou: { unite: 'echo.socket' },
  },
  SD_TIMER: {
    ex: { fichiers: { [U + 'sauve.timer']: '[Timer]\nOnCalendar=*-*-* 03:00:00\n\n[Install]\nWantedBy=timers.target\n', [U + 'sauve.service']: '[Service]\nType=oneshot\nExecStart=/usr/local/bin/app\n' },
      programmes: SIMPLE, horloge: '2026-12-04 02:00', etat: { activees: ['sauve.timer'], actives: ['sauve.timer'], stamps: { 'sauve.timer': '2026-12-03 03:00' } },
      scenario: ['eteindre 3h'], objectifs: [{ type: 'declenche', unite: 'sauve.service', apres: 'reboot' }] },
    ou: { unite: 'sauve.timer', directive: 'OnCalendar' },
  },
  SD_EXEC: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/ap\n' }, programmes: SIMPLE,
      scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', directive: 'ExecStart' },
  },
  SD_UTILISATEUR: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nUser=appli\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE,
      scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', directive: 'User' },
  },
  SD_ENVIRONNEMENT: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: { '/usr/local/bin/app': { besoin_env: ['APP_CONF'] } },
      scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service' },
  },
  SD_PROGRAMME_ECHEC: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: { '/usr/local/bin/app': { besoin_fichier: ['/etc/app.conf'] } },
      scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', directive: 'ExecStart' },
  },
  SD_UNITE_ABSENTE: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE,
      scenario: ['systemctl start appli'], objectifs: [{ type: 'etat-unite', unite: 'appli.service' }] },
    ou: { unite: 'appli.service' },
  },
  SD_CONDITION: {
    ex: { fichiers: { [U + 'app.service']: '[Unit]\nConditionPathExists=/etc/app.conf\n\n[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE,
      scenario: ['systemctl start app'], objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service', directive: 'ConditionPathExists' },
  },
  SD_LINT: {
    ex: { fichiers: { [U + 'app.service']: '[Unit]\nDescriptoin=App\n\n[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE, etat: { charge: ['app.service'] },
      objectifs: [{ type: 'lint' }] },
    ou: { unite: 'app.service', fichier: U + 'app.service' },
  },
  SD_ETAT_UNITE: {
    ex: { fichiers: { [U + 'app.service']: '[Service]\nExecStart=/usr/local/bin/app\n' }, programmes: SIMPLE, objectifs: [{ type: 'etat-unite', unite: 'app.service' }] },
    ou: { unite: 'app.service' },
  },
  SD_CONNEXION: {
    ex: { fichiers: {}, programmes: {}, scenario: ['connexion 8080'], objectifs: [{ type: 'connexion', port: 8080 }] },
    ou: { port: 8080 },
  },
  SD_FSTAB: {
    ex: { type: 'demarrage', fichiers: {}, noyau: {}, fstab: ['UUID=0b7c-root / ext4 defaults 0 1', 'UUID=4d2e-data /srv/data ext4 defaults 0 2'], peripheriques: ['UUID=0b7c-root'],
      objectifs: [{ type: 'atteint', cible: 'multi-user.target' }] },
    ou: { unite: 'srv-data.mount', fichier: '/etc/fstab' },
  },
  SD_JOURNAL_VOLATILE: {
    ex: { type: 'demarrage', fichiers: {}, noyau: {}, journald: { Storage: 'auto' }, objectifs: [{ type: 'journal-persistant' }] },
    ou: { unite: 'systemd-journald.service', directive: 'Storage' },
  },
  SD_DEMARRAGE_BLOQUE: {
    ex: { type: 'demarrage', fichiers: { [U + 'attente.service']: '[Unit]\nBefore=multi-user.target\n\n[Service]\nType=oneshot\nExecStart=/usr/local/bin/attente\n\n[Install]\nWantedBy=multi-user.target\n' },
      programmes: { '/usr/local/bin/attente': { infini: true } }, noyau: {}, etat: { activees: ['attente.service'] }, objectifs: [{ type: 'atteint', cible: 'multi-user.target' }] },
    ou: { unite: 'attente.service' },
  },
  BOOT_INITRAMFS: {
    ex: { type: 'demarrage', fichiers: { '/etc/initramfs-tools/initramfs.conf': 'MODULES=dep\n' }, noyau: { materiel: { racine: { controleur: 'virtio_blk' }, racine_apres_reboot: { controleur: 'virtio_scsi' } }, initramfs: ['virtio_blk'] },
      scenario: ['update-initramfs -u'], objectifs: [{ type: 'atteint', cible: 'multi-user.target' }] },
    ou: { etape: 'initramfs' },
  },
  BOOT_MODULE_ABSENT: {
    ex: { type: 'demarrage', fichiers: {}, noyau: { modules_dispo: ['br_netfilter'] }, objectifs: [{ type: 'module-charge', module: 'br_netfilter' }] },
    rep: { commandes: ['modprobe br_netfilter'] },
    ou: { etape: 'modules', module: 'br_netfilter' },
  },
  BOOT_MODULE_LISTE_NOIRE: {
    ex: { type: 'demarrage', fichiers: { '/etc/modules-load.d/k8s.conf': 'br_netfilter\n', '/etc/modprobe.d/blacklist.conf': 'blacklist br_netfilter\n' }, noyau: { modules_dispo: ['br_netfilter'] }, objectifs: [{ type: 'module-charge', module: 'br_netfilter' }] },
    ou: { etape: 'modules', module: 'br_netfilter', fichier: '/etc/modprobe.d/blacklist.conf' },
  },
  BOOT_SYSCTL_NON_PERSISTANT: {
    ex: { type: 'demarrage', fichiers: {}, noyau: { sysctl: { 'vm.swappiness': '60' } }, objectifs: [{ type: 'sysctl', cle: 'vm.swappiness', valeur: '10' }] },
    rep: { commandes: ['sysctl -w vm.swappiness=10'] },
    ou: { etape: 'sysctl', cle: 'vm.swappiness' },
  },
  BOOT_SYSCTL_PRIORITE: {
    ex: { type: 'demarrage', fichiers: { '/etc/sysctl.d/10-perf.conf': 'vm.swappiness = 10\n', '/etc/sysctl.d/90-defaut.conf': 'vm.swappiness = 60\n' }, noyau: { sysctl: { 'vm.swappiness': '60' } }, objectifs: [{ type: 'sysctl', cle: 'vm.swappiness', valeur: '10' }] },
    ou: { etape: 'sysctl', cle: 'vm.swappiness', fichier: '/etc/sysctl.d/90-defaut.conf' },
  },
  BOOT_CMDLINE: {
    ex: { type: 'demarrage', fichiers: {}, noyau: {}, objectifs: [{ type: 'cmdline-contient', parametre: 'mitigations=off' }] },
    rep: { commandes: ['menu-grub mitigations=off', 'reboot'] },
    ou: { etape: 'chargeur' },
  },
  BOOT_UPDATE_GRUB: {
    ex: { type: 'demarrage', fichiers: { '/etc/default/grub': 'GRUB_DEFAULT=0\nGRUB_TIMEOUT=5\nGRUB_CMDLINE_LINUX_DEFAULT="mitigations=off"\nGRUB_CMDLINE_LINUX="console=tty0 console=ttyS0,115200"\n' }, noyau: { grub_cfg: 'BOOT_IMAGE=/boot/vmlinuz-6.12.118+deb13-cloud-amd64 root=PARTUUID=1593293c-a732-44cd-acdb-651f97532215 ro console=tty0 console=ttyS0,115200' },
      objectifs: [{ type: 'cmdline-contient', parametre: 'mitigations=off' }] },
    ou: { etape: 'chargeur', fichier: '/etc/default/grub' },
  },
  BOOT_SECOURS: {
    ex: { type: 'demarrage', fichiers: {}, noyau: {}, objectifs: [{ type: 'mode-secours' }] },
    rep: { commandes: ['reboot'] },
    ou: { etape: 'chargeur' },
  },
  BOOT_ETAPE: {
    ex: { type: 'demarrage', fichiers: { [U + 'default.target']: { lien: '/usr/lib/systemd/system/rescue.target' } }, noyau: {}, objectifs: [{ type: 'atteint', cible: 'multi-user.target' }] },
    ou: { etape: 'systemd', fichier: '/etc/systemd/system/default.target' },
  },
};

for (const [code, s] of Object.entries(SCENARIOS)) {
  test(`systemd ${code} : diagnostic localisé, trois indices sans valeur`, () => {
    const ex = JSON.parse(JSON.stringify(s.ex));
    if (s.avant) s.avant(ex);
    const v = ev(ex, s.rep);
    assert.strictEqual(v.ok, false, code + ' : le scénario devrait échouer');
    const d = premier(v);
    assert.ok(d, code + ' : pas de diagnostic');
    assert.strictEqual(d.code, code, JSON.stringify(d));
    for (const [k, val] of Object.entries(s.ou || {})) assert.strictEqual(d.ou[k], val, code + ' : ou.' + k + ' ' + JSON.stringify(d.ou));
    assert.ok(indicesPropres(d), code + ' : ' + JSON.stringify(d.indices));
  });
}

test('chaque code du sous-système systemd a son scénario', () => {
  const codes = Object.values(LinuxSim.diag.catalogue).filter((e) => e.sousSysteme === 'systemd').map((e) => e.code).sort();
  assert.deepStrictEqual(Object.keys(SCENARIOS).sort(), codes);
});

/* ---- Comportements et rendus relevés dans la VM (systemd 257.13, clone sb-linux, 2026-12-04) ---- */
const P = { '/srv/lsim2/dort': {}, '/srv/lsim2/vrai': { duree: '0' } };
function m(fichiers, extra) { return machine(Object.assign({ fichiers, programmes: P }, extra || {})); }
function out(st, l) { const r = cmd(st, l); return { t: r.lignes.join('\n'), rc: r.statut }; }

test('VM : ExecStart absent → 203/EXEC, lignes du processus fils « (absent)[pid] », start simple en 0', () => {
  const st = m({ [U + 'l2exec.service']: '[Service]\nExecStart=/srv/lsim2/absent\n' });
  assert.strictEqual(out(st, 'systemctl start l2exec').rc, 0);
  const j = out(st, 'journalctl -u l2exec').t.split('\n').map((l) => l.replace(/^.{16}/, ''));
  assert.deepStrictEqual(j, [
    'labo systemd[1]: Started l2exec.service.',
    `labo (absent)[${st.rt['l2exec.service'].pid}]: l2exec.service: Unable to locate executable '/srv/lsim2/absent': No such file or directory`,
    `labo (absent)[${st.rt['l2exec.service'].pid}]: l2exec.service: Failed at step EXEC spawning /srv/lsim2/absent: No such file or directory`,
    'labo systemd[1]: l2exec.service: Main process exited, code=exited, status=203/EXEC',
    "labo systemd[1]: l2exec.service: Failed with result 'exit-code'.",
  ]);
  const s = out(st, 'systemctl status l2exec');
  assert.strictEqual(s.rc, 3);
  assert.match(s.t, /^× l2exec\.service\n {5}Loaded: loaded \(\/etc\/systemd\/system\/l2exec\.service; static\)\n {5}Active: failed \(Result: exit-code\) since /);
  assert.match(s.t, / {3}Main PID: \d+ \(code=exited, status=203\/EXEC\)/);
});

test('VM : Type=exec non exécutable → « Job for … failed because the control process exited with error code. »', () => {
  const st = m({ [U + 'l2nonx.service']: '[Service]\nType=exec\nExecStart=/srv/lsim2/nonx\n' }, { programmes: Object.assign({ '/srv/lsim2/nonx': { executable: false } }, P) });
  const r = out(st, 'systemctl start l2nonx');
  assert.strictEqual(r.rc, 1);
  assert.strictEqual(r.t, 'Job for l2nonx.service failed because the control process exited with error code.\nSee "systemctl status l2nonx.service" and "journalctl -xeu l2nonx.service" for details.');
  assert.match(out(st, 'journalctl -o cat -u l2nonx').t, /^Starting l2nonx\.service\.\.\.\nl2nonx\.service: Failed at step EXEC spawning \/srv\/lsim2\/nonx: Permission denied\n/);
});

test('VM : 217/USER, lignes du fils puis statut', () => {
  const st = m({ [U + 'l2usr.service']: '[Service]\nUser=l2nobody\nExecStart=/srv/lsim2/dort\n' });
  out(st, 'systemctl start l2usr');
  const j = out(st, 'journalctl -o cat -u l2usr').t.split('\n');
  assert.deepStrictEqual(j, ['Started l2usr.service.', 'l2usr.service: Failed to determine user credentials: No such process', 'l2usr.service: Failed at step USER spawning /srv/lsim2/dort: No such process', 'l2usr.service: Main process exited, code=exited, status=217/USER', "l2usr.service: Failed with result 'exit-code'."]);
  assert.match(out(st, 'journalctl -u l2usr').t, /labo \(dort\)\[\d+\]: l2usr\.service: Failed to determine user credentials/);
});

test('VM : drop-in qui ajoute un second ExecStart= → bad-setting', () => {
  const st = m({ [U + 'l2drop.service']: '[Service]\nExecStart=/srv/lsim2/dort\n', [U + 'l2drop.service.d/override.conf']: '[Service]\nExecStart=/srv/lsim2/dort -v\n' });
  const r = out(st, 'systemctl start l2drop');
  assert.strictEqual(r.rc, 1);
  assert.strictEqual(r.t, "Failed to start l2drop.service: Unit l2drop.service has a bad unit file setting.\nSee system logs and 'systemctl status l2drop.service' for details.");
  assert.match(out(st, 'systemctl status l2drop').t, /^○ l2drop\.service\n {5}Loaded: bad-setting \(Reason: Unit l2drop\.service has a bad unit file setting\.\)\n {4}Drop-In: \/etc\/systemd\/system\/l2drop\.service\.d\n {13}└─override\.conf\n {5}Active: inactive \(dead\)/);
  assert.match(out(st, 'systemd-analyze verify l2drop.service').t, /l2drop\.service: Service has more than one ExecStart= setting, which is only allowed for Type=oneshot services\. Refusing\./);
});

test('VM : fichier modifié sans daemon-reload → avertissement, ancienne configuration gardée', () => {
  const st = m({ [U + 'l2rel.service']: '[Service]\nExecStart=/srv/lsim2/dort\nEnvironment=A=1\n' });
  out(st, 'systemctl start l2rel');
  SD.ecrire(st.sys, U + 'l2rel.service', '[Service]\nExecStart=/srv/lsim2/dort\nEnvironment=A=2\n');
  const r = out(st, 'systemctl restart l2rel');
  assert.strictEqual(r.t, "Warning: The unit file, source configuration file or drop-ins of l2rel.service changed on disk. Run 'systemctl daemon-reload' to reload units.");
  assert.strictEqual(out(st, 'systemctl show -p Environment,NeedDaemonReload l2rel').t, 'Environment=A=1\nNeedDaemonReload=yes');
  assert.match(out(st, 'systemctl cat l2rel').t, /^# Warning: l2rel\.service changed on disk, the version systemd has loaded is outdated\./);
  out(st, 'systemctl daemon-reload');
  assert.strictEqual(out(st, 'systemctl show -p Environment l2rel').t, 'Environment=A=2');
});

test('VM : Requires= introuvable (code 5), Wants= introuvable ignoré, Requisite= vers une unité arrêtée', () => {
  const st = m({ [U + 'l2req.service']: '[Unit]\nRequires=l2nexiste.service\n[Service]\nExecStart=/srv/lsim2/dort\n', [U + 'l2wan.service']: '[Unit]\nWants=l2nexiste.service\n[Service]\nExecStart=/srv/lsim2/dort\n',
    [U + 'l2base.service']: '[Service]\nExecStart=/srv/lsim2/dort\n', [U + 'l2rqs.service']: '[Unit]\nRequisite=l2base.service\nAfter=l2base.service\n[Service]\nExecStart=/srv/lsim2/dort\n' });
  assert.deepStrictEqual(out(st, 'systemctl start l2req'), { t: 'Failed to start l2req.service: Unit l2nexiste.service not found.', rc: 5 });
  assert.deepStrictEqual(out(st, 'systemctl start l2wan'), { t: '', rc: 0 });
  assert.deepStrictEqual(out(st, 'systemctl start l2rqs'), { t: "A dependency job for l2rqs.service failed. See 'journalctl -xe' for details.", rc: 1 });
  assert.strictEqual(out(st, 'journalctl -o cat -u l2rqs').t, "Dependency failed for l2rqs.service.\nl2rqs.service: Job l2rqs.service/start failed with result 'dependency'.");
  assert.strictEqual(out(st, 'journalctl -o cat -u l2base').t, '-- No entries --');
});

test('VM : condition non remplie → unité sautée, Result=success', () => {
  const st = m({ [U + 'l2cond.service']: '[Unit]\nConditionPathExists=/srv/lsim2/rien\n[Service]\nExecStart=/srv/lsim2/dort\n' });
  assert.strictEqual(out(st, 'systemctl start l2cond').rc, 0);
  assert.strictEqual(out(st, 'journalctl -o cat -u l2cond').t, 'l2cond.service skipped, unmet condition check ConditionPathExists=/srv/lsim2/rien');
  assert.strictEqual(out(st, 'systemctl show -p Result,ActiveState,SubState l2cond').t, 'Result=success\nActiveState=inactive\nSubState=dead');
});

test('VM : enable sans [Install], avec [Install], disable, enable --now, unité introuvable', () => {
  const st = m({ [U + 'l2en.service']: '[Service]\nExecStart=/srv/lsim2/dort\n' });
  const r = out(st, 'systemctl enable l2en');
  assert.strictEqual(r.rc, 0);
  assert.strictEqual(r.t.split('\n')[0], 'The unit files have no installation config (WantedBy=, RequiredBy=, UpheldBy=,');
  assert.strictEqual(r.t.split('\n').length, 13);
  assert.deepStrictEqual(out(st, 'systemctl is-enabled l2en'), { t: 'static', rc: 0 });
  SD.ecrire(st.sys, U + 'l2en.service', '[Service]\nExecStart=/srv/lsim2/dort\n[Install]\nWantedBy=multi-user.target\n');
  assert.strictEqual(out(st, 'systemctl enable l2en').t, "Created symlink '/etc/systemd/system/multi-user.target.wants/l2en.service' → '/etc/systemd/system/l2en.service'.");
  assert.deepStrictEqual(out(st, 'systemctl is-enabled l2en'), { t: 'enabled', rc: 0 });
  assert.strictEqual(out(st, 'systemctl disable --now l2en').t, "Removed '/etc/systemd/system/multi-user.target.wants/l2en.service'.");
  out(st, 'systemctl enable --now l2en');
  assert.strictEqual(out(st, 'systemctl is-active l2en').t, 'active');
  assert.deepStrictEqual(out(st, 'systemctl enable l2rien'), { t: 'Failed to enable unit: Unit l2rien.service does not exist', rc: 1 });
  assert.deepStrictEqual(out(st, 'systemctl is-enabled l2rien'), { t: 'not-found', rc: 4 });
  assert.deepStrictEqual(out(st, 'systemctl status l2rien'), { t: 'Unit l2rien.service could not be found.', rc: 4 });
  assert.deepStrictEqual(out(st, 'systemctl is-active l2rien'), { t: 'inactive', rc: 4 });
  assert.deepStrictEqual(out(st, 'systemctl stop l2rien'), { t: 'Failed to stop l2rien.service: Unit l2rien.service not loaded.', rc: 5 });
});

test('VM : mask d\'un fichier de /etc refusé ; set-default', () => {
  const st = m({ [U + 'l2base.service']: '[Service]\nExecStart=/srv/lsim2/dort\n' }, { noyau: {} });
  assert.deepStrictEqual(out(st, 'systemctl mask l2base'), { t: "Failed to mask unit: File '/etc/systemd/system/l2base.service' already exists", rc: 1 });
  assert.strictEqual(out(st, 'systemctl get-default').t, 'graphical.target');
  assert.strictEqual(out(st, 'systemctl set-default multi-user.target').t, "Created symlink '/etc/systemd/system/default.target' → '/usr/lib/systemd/system/multi-user.target'.");
  assert.strictEqual(out(st, 'systemctl set-default graphical.target').t, "Removed '/etc/systemd/system/default.target'.\nCreated symlink '/etc/systemd/system/default.target' → '/usr/lib/systemd/system/graphical.target'.");
});

test('VM : cycle d\'ordre cassé en retirant le job tiré, verify en code 0', () => {
  const st = m({ [U + 'l2ca.service']: '[Unit]\nWants=l2cb.service\nAfter=l2cb.service\n[Service]\nExecStart=/srv/lsim2/dort\n', [U + 'l2cb.service']: '[Unit]\nAfter=l2ca.service\n[Service]\nExecStart=/srv/lsim2/dort\n' });
  assert.strictEqual(out(st, 'systemctl start l2ca').rc, 0);
  assert.strictEqual(out(st, 'systemctl is-active l2ca l2cb').t, 'active\ninactive');
  const v = out(st, 'systemd-analyze verify /etc/systemd/system/l2ca.service');
  assert.deepStrictEqual(v, { t: 'l2ca.service: Found ordering cycle on l2cb.service/start\nl2ca.service: Found dependency on l2ca.service/start\nl2ca.service: Job l2cb.service/start deleted to break ordering cycle starting with l2ca.service/start', rc: 0 });
  assert.match(out(st, 'journalctl -o cat').t, /^l2ca\.service: Found ordering cycle on l2cb\.service\/start\n/);
});

test('VM : socket sans service → « Job failed. », socket inactive', () => {
  const st = m({ [U + 'l2sock.socket']: '[Socket]\nListenStream=7781\n' });
  assert.deepStrictEqual(out(st, 'systemctl start l2sock.socket'), { t: 'Job failed. See "journalctl -xe" for details.', rc: 1 });
  assert.strictEqual(out(st, 'journalctl -o cat -u l2sock.socket').t, 'l2sock.socket: Socket service l2sock.service not loaded, refusing.\nFailed to listen on l2sock.socket.');
  assert.match(out(st, 'systemctl status l2sock.socket').t, / {5}Active: inactive \(dead\)\n {3}Triggers: . l2sock\.service\n {5}Listen: \[::\]:7781 \(Stream\)/);
});

test('VM : oneshot réussi, forking sans démon, arrêt d\'un programme sourd à SIGTERM', () => {
  const st = m({ [U + 'l2one.service']: '[Service]\nType=oneshot\nExecStart=/srv/lsim2/vrai\n', [U + 'l2one2.service']: '[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/srv/lsim2/vrai\n',
    [U + 'l2fk.service']: '[Service]\nType=forking\nExecStart=/srv/lsim2/fk\n', [U + 'l2sourd.service']: '[Service]\nExecStart=/srv/lsim2/sourd\nTimeoutStopSec=3\n' },
  { programmes: Object.assign({ '/srv/lsim2/fk': { sort: { apres: '0', code: 0 } }, '/srv/lsim2/sourd': { ignore_sigterm: true } }, P) });
  out(st, 'systemctl start l2one'); out(st, 'systemctl start l2one2');
  assert.strictEqual(out(st, 'journalctl -o cat -u l2one').t, 'Starting l2one.service...\nl2one.service: Deactivated successfully.\nFinished l2one.service.');
  assert.strictEqual(out(st, 'journalctl -o cat -u l2one2').t, 'Starting l2one2.service...\nFinished l2one2.service.');
  assert.strictEqual(out(st, 'systemctl start l2fk').rc, 0);
  assert.strictEqual(out(st, 'journalctl -o cat -u l2fk').t, 'Starting l2fk.service...\nl2fk.service: Deactivated successfully.\nStarted l2fk.service.');
  assert.strictEqual(out(st, 'systemctl show -p Result,ActiveState l2fk').t, 'Result=success\nActiveState=inactive');
  out(st, 'systemctl start l2sourd');
  assert.strictEqual(out(st, 'systemctl stop l2sourd').rc, 0);
  const j = out(st, 'journalctl -o cat -u l2sourd').t.split('\n');
  assert.deepStrictEqual(j.filter((l) => !/Killing process/.test(l)), ['Started l2sourd.service.', 'Stopping l2sourd.service...', "l2sourd.service: State 'stop-sigterm' timed out. Killing.", 'l2sourd.service: Main process exited, code=killed, status=9/KILL', "l2sourd.service: Failed with result 'timeout'.", 'Stopped l2sourd.service.']);
  assert.match(out(st, 'systemctl --failed').t, /^ {2}UNIT {12}LOAD {3}ACTIVE SUB {4}DESCRIPTION\n● l2sourd\.service loaded failed failed l2sourd\.service\n/);
});

test('VM : boucle Restart=always (100 ms) → 5 redémarrages, Result=exit-code, démarrage manuel refusé dans la fenêtre', () => {
  const st = m({ [U + 'l2job.service']: '[Service]\nExecStart=/srv/lsim2/job\nRestart=always\n' }, { programmes: { '/srv/lsim2/job': { sort: { apres: '1s', code: 1 } } } });
  out(st, 'systemctl start l2job'); out(st, 'avancer 8s');
  assert.strictEqual(out(st, 'systemctl show -p NRestarts,Result,ActiveState l2job').t, 'Result=exit-code\nNRestarts=5\nActiveState=failed');
  assert.deepStrictEqual(out(st, 'journalctl -o cat -u l2job -n 4').t.split('\n'), ['l2job.service: Scheduled restart job, restart counter is at 5.', 'l2job.service: Start request repeated too quickly.', "l2job.service: Failed with result 'exit-code'.", 'Failed to start l2job.service.']);
  assert.strictEqual(out(st, 'systemctl start l2job').t.split('\n')[0], 'Job for l2job.service failed because the control process exited with error code.');
});

test('VM : RestartSec=3 → activating (auto-restart), NRestarts encore à 0', () => {
  const st = m({ [U + 'l2boucle.service']: '[Service]\nExecStart=/srv/lsim2/plante\nRestart=on-failure\nRestartSec=3\n' }, { programmes: { '/srv/lsim2/plante': { sort: { apres: '1s', code: 1 } } } });
  out(st, 'systemctl start l2boucle'); out(st, 'avancer 2s');
  assert.strictEqual(out(st, 'systemctl show -p ActiveState,SubState,NRestarts l2boucle').t, 'NRestarts=0\nActiveState=activating\nSubState=auto-restart');
  assert.match(out(st, 'systemctl status l2boucle').t, / {5}Active: activating \(auto-restart\) \(Result: exit-code\) since /);
});

test('VM : forking qui ne rend jamais la main → timeout de démarrage', () => {
  const st = m({ [U + 'tf.service']: '[Service]\nType=forking\nExecStart=/srv/lsim2/fk\nTimeoutStartSec=5s\n' }, { programmes: { '/srv/lsim2/fk': { infini: true } } });
  assert.deepStrictEqual(out(st, 'systemctl start tf'), { t: 'Job for tf.service failed because a timeout was exceeded.\nSee "systemctl status tf.service" and "journalctl -xeu tf.service" for details.', rc: 1 });
  assert.strictEqual(out(st, 'journalctl -o cat -u tf').t, "Starting tf.service...\ntf.service: start operation timed out. Terminating.\ntf.service: Failed with result 'timeout'.\nFailed to start tf.service.");
});

test('VM : Requires= vers un oneshot qui échoue → dependency, descriptions dans le journal', () => {
  const st = m({ [U + 'l2cache.service']: '[Unit]\nDescription=Cache\n[Service]\nType=oneshot\nExecStart=/srv/lsim2/faux\n', [U + 'l2web.service']: '[Unit]\nDescription=Web\nRequires=l2cache.service\nAfter=l2cache.service\n[Service]\nExecStart=/srv/lsim2/dort\n' },
  { programmes: Object.assign({ '/srv/lsim2/faux': { sort: { apres: '0', code: 1 } } }, P) });
  assert.deepStrictEqual(out(st, 'systemctl start l2web'), { t: "A dependency job for l2web.service failed. See 'journalctl -xe' for details.", rc: 1 });
  assert.strictEqual(out(st, 'journalctl -o cat').t, "Starting l2cache.service - Cache...\nl2cache.service: Main process exited, code=exited, status=1/FAILURE\nl2cache.service: Failed with result 'exit-code'.\nFailed to start l2cache.service - Cache.\nDependency failed for l2web.service - Web.\nl2web.service: Job l2web.service/start failed with result 'dependency'.");
  assert.strictEqual(out(st, 'systemctl show -p Result,ActiveState l2web').t, 'Result=success\nActiveState=inactive');
  assert.match(out(st, 'systemctl list-dependencies l2web').t, /^l2web\.service\n× ├─l2cache\.service\n/);
});

test('VM : PartOf=, BindsTo=, Requires= à la chute, à l\'arrêt et au redémarrage de l\'unité dont on dépend', () => {
  const f = { [U + 'l2base.service']: '[Service]\nExecStart=/srv/lsim2/dort\n' };
  for (const [u, d] of [['l2part', 'PartOf'], ['l2bind', 'BindsTo'], ['l2reqs', 'Requires']]) f[U + u + '.service'] = `[Unit]\n${d}=l2base.service\nAfter=l2base.service\n[Service]\nExecStart=/srv/lsim2/dort\n`;
  const st = m(f);
  out(st, 'systemctl start l2base l2part l2bind l2reqs');
  out(st, 'kill -9 ' + out(st, 'systemctl show -p MainPID --value l2base').t);
  assert.strictEqual(out(st, 'systemctl is-active l2base l2part l2bind l2reqs').t, 'failed\nactive\ninactive\nactive');
  out(st, 'systemctl start l2base l2part l2bind l2reqs'); out(st, 'avancer 1s');
  const avant = ['l2part', 'l2bind', 'l2reqs'].map((u) => st.rt[u + '.service'].lance);
  out(st, 'systemctl restart l2base');
  assert.deepStrictEqual(['l2part', 'l2bind', 'l2reqs'].map((u, i) => st.rt[u + '.service'].lance !== avant[i]), [true, true, true]);
  assert.strictEqual(out(st, 'systemctl is-active l2part l2bind l2reqs').t, 'active\nactive\nactive');
  out(st, 'systemctl stop l2base');
  assert.strictEqual(out(st, 'systemctl is-active l2part l2bind l2reqs').t, 'inactive\ninactive\ninactive');
});

test('VM : Conflicts= arrête l\'autre unité', () => {
  const st = m({ [U + 'l2base.service']: '[Service]\nExecStart=/srv/lsim2/dort\n', [U + 'l2conf.service']: '[Unit]\nConflicts=l2base.service\n[Service]\nExecStart=/srv/lsim2/dort\n' });
  out(st, 'systemctl start l2base'); out(st, 'systemctl start l2conf');
  assert.strictEqual(out(st, 'systemctl is-active l2base l2conf').t, 'inactive\nactive');
});

test('VM : timer Persistent= : tampon créé au premier démarrage, rattrapage seulement avec Persistent=true', () => {
  const t = (persist) => m({ [U + 'l2tim.service']: '[Service]\nType=oneshot\nExecStart=/srv/lsim2/vrai\n', [U + 'l2tim.timer']: '[Timer]\nOnCalendar=*-*-* 00:00:00\n' + (persist ? 'Persistent=true\n' : '') }, { horloge: '2026-12-04 10:26' });
  let st = t(true);
  out(st, 'systemctl start l2tim.timer');
  assert.strictEqual(out(st, 'journalctl -o cat -u l2tim.service').t, '-- No entries --');
  assert.ok(LinuxSim.fs.resoudre(st.sys, LinuxSim.fs.cred(st.sys, { utilisateur: 'root' }), '/var/lib/systemd/timers/stamp-l2tim.timer').ok);
  for (const persist of [true, false]) {
    st = t(persist);
    st.stamps['l2tim.timer'] = SD.lireHorloge('2026-12-03 23:00');
    out(st, 'touch /var/lib/systemd/timers/stamp-l2tim.timer');
    out(st, 'systemctl start l2tim.timer'); out(st, 'avancer 2s');
    assert.strictEqual(out(st, 'journalctl -o cat -u l2tim.service').t, persist ? 'Starting l2tim.service...\nl2tim.service: Deactivated successfully.\nFinished l2tim.service.' : '-- No entries --', 'Persistent=' + persist);
  }
  assert.match(out(st, 'systemctl status l2tim.timer').t, / {4}Trigger: Sat 2026-12-05 00:00:00 UTC; 13h left\n {3}Triggers: . l2tim\.service/);
});

test('VM : modules-load : liste noire de kmod, module introuvable sans échec ; modprobe par le nom ignore « blacklist »', () => {
  const st = machine({ fichiers: { '/etc/modules-load.d/l2.conf': 'dummy\nl2pasla\n', '/etc/modprobe.d/l2.conf': 'blacklist dummy\n' }, noyau: { modules_dispo: ['dummy'] } });
  cmd(st, 'reboot');
  const j = out(st, 'journalctl -b -o cat -u systemd-modules-load').t;
  assert.match(j, /Module 'dummy' is deny-listed \(by kmod\)\nFailed to find module 'l2pasla'\nFinished systemd-modules-load\.service - Load Kernel Modules\./);
  assert.strictEqual(out(st, 'lsmod').t.split('\n').filter((l) => /^dummy /.test(l)).length, 0);
  assert.strictEqual(out(st, 'modprobe dummy').rc, 0);
  assert.match(out(st, 'lsmod').t, /^Module {18}Size {2}Used by\n(.*\n)*dummy {18}12288  0/);
  assert.deepStrictEqual(out(st, 'modprobe l2pasla'), { t: 'modprobe: FATAL: Module l2pasla not found in directory /lib/modules/6.12.118+deb13-cloud-amd64', rc: 1 });
});

test('VM : sysctl --system, -w, -p, clé inconnue', () => {
  const st = machine({ fichiers: { '/etc/sysctl.d/10-l2.conf': 'vm.swappiness = 10\n', '/etc/sysctl.d/90-l2.conf': 'vm.swappiness = 30\n' }, noyau: { sysctl: { 'vm.swappiness': '60' } } });
  assert.deepStrictEqual(out(st, 'sysctl --system').t.split('\n'), ['* Applying /etc/sysctl.d/10-l2.conf ...', '* Applying /etc/sysctl.d/90-l2.conf ...', 'vm.swappiness = 10', 'vm.swappiness = 30']);
  assert.strictEqual(out(st, 'sysctl -n vm.swappiness').t, '30');
  assert.strictEqual(out(st, 'sysctl -w vm.swappiness=12').t, 'vm.swappiness = 12');
  assert.deepStrictEqual(out(st, 'sysctl -p /nexiste'), { t: 'sysctl: cannot open "/nexiste": No such file or directory', rc: 1 });
  assert.deepStrictEqual(out(st, 'sysctl -w vm.nexiste=1'), { t: 'sysctl: cannot stat /proc/sys/vm/nexiste: No such file or directory', rc: 1 });
});

test('VM : fstab → unités générées, nofail voulu et non ordonné, attente du périphérique', () => {
  const st = machine({ fichiers: {}, noyau: {}, fstab: ['UUID=0b7c-root / ext4 defaults 0 1', 'UUID=4d2e-l2data /srv/l2data ext4 defaults,x-systemd.device-timeout=3s 0 2', 'UUID=4d2e-l2opt /srv/l2opt ext4 defaults,nofail 0 2'], peripheriques: ['UUID=0b7c-root'] });
  out(st, 'systemctl daemon-reload');
  assert.strictEqual(out(st, 'systemctl cat srv-l2data.mount').t, '# /run/systemd/generator/srv-l2data.mount\n# Automatically generated by systemd-fstab-generator\n\n[Unit]\nDocumentation=man:fstab(5) man:systemd-fstab-generator(8)\nSourcePath=/etc/fstab\nBefore=local-fs.target\n\n[Mount]\nWhat=/dev/disk/by-uuid/4d2e-l2data\nWhere=/srv/l2data\nType=ext4');
  assert.match(out(st, 'systemctl cat srv-l2opt.mount').t, /SourcePath=\/etc\/fstab\n\n\[Mount\]\nWhat=\/dev\/disk\/by-uuid\/4d2e-l2opt\nWhere=\/srv\/l2opt\nType=ext4\nOptions=defaults,nofail$/);
  assert.deepStrictEqual(out(st, 'systemctl start srv-l2data.mount'), { t: "A dependency job for srv-l2data.mount failed. See 'journalctl -xe' for details.", rc: 1 });
  const dv = 'dev-disk-by\\x2duuid-4d2e\\x2dl2data.device';
  assert.match(out(st, 'journalctl -o cat').t, new RegExp(['Expecting device ' + dv + ' - /dev/disk/by-uuid/4d2e-l2data...', dv + ': Job ' + dv + '/start timed out.', 'Timed out waiting for device ' + dv + ' - /dev/disk/by-uuid/4d2e-l2data.', 'Dependency failed for srv-l2data.mount - /srv/l2data.', "srv-l2data.mount: Job srv-l2data.mount/start failed with result 'dependency'.", dv + ': Job ' + dv + "/start failed with result 'timeout'."].map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\n')));
});

test('VM : systemctl show (ordre et valeurs par défaut de systemd 257)', () => {
  const st = m({ [U + 'l2now.service']: '[Service]\nExecStart=/srv/lsim2/dort\n[Install]\nWantedBy=multi-user.target\n', [U + 'l2one.service']: '[Service]\nType=oneshot\nExecStart=/srv/lsim2/vrai\n' });
  assert.strictEqual(out(st, 'systemctl show -p Type,Restart,RestartUSec,TimeoutStartUSec,TimeoutStopUSec,NRestarts,Result,StartLimitIntervalUSec,StartLimitBurst,UnitFileState,LoadState,ActiveState,SubState,FragmentPath,DropInPaths,NeedDaemonReload,MainPID,ExecMainStatus l2now').t,
    'Type=simple\nRestart=no\nRestartUSec=100ms\nTimeoutStartUSec=1min 30s\nTimeoutStopUSec=1min 30s\nMainPID=0\nResult=success\nNRestarts=0\nExecMainStatus=0\nLoadState=loaded\nActiveState=inactive\nSubState=dead\nFragmentPath=/etc/systemd/system/l2now.service\nDropInPaths=\nUnitFileState=disabled\nNeedDaemonReload=no\nStartLimitIntervalUSec=10s\nStartLimitBurst=5');
  assert.strictEqual(out(st, 'systemctl show -p Type,TimeoutStartUSec l2one').t, 'Type=oneshot\nTimeoutStartUSec=infinity');
});

test('VM : démarrage : ligne de commande (GRUB_CMDLINE_LINUX puis _DEFAULT), bannière du noyau, journal en mémoire', () => {
  const st = machine({ fichiers: { '/etc/default/grub': 'GRUB_DEFAULT=0\nGRUB_CMDLINE_LINUX_DEFAULT="audit=1"\nGRUB_CMDLINE_LINUX="console=tty0 console=ttyS0,115200 earlyprintk=ttyS0,115200 consoleblank=0"\n' }, noyau: {}, journald: { Storage: 'auto' } });
  assert.match(out(st, 'update-grub').t, /^Generating grub configuration file \.\.\.\nFound linux image: \/boot\/vmlinuz-6\.12\.118\+deb13-cloud-amd64\nFound initrd image: \/boot\/initrd\.img-6\.12\.118\+deb13-cloud-amd64\nAdding boot menu entry for UEFI Firmware Settings \.\.\.\ndone$/);
  cmd(st, 'reboot');
  assert.strictEqual(out(st, 'cat /proc/cmdline').t, 'BOOT_IMAGE=/boot/vmlinuz-6.12.118+deb13-cloud-amd64 root=PARTUUID=1593293c-a732-44cd-acdb-651f97532215 ro console=tty0 console=ttyS0,115200 earlyprintk=ttyS0,115200 consoleblank=0 audit=1');
  assert.match(out(st, 'dmesg').t, /^\[ {4}0\.000000\] Linux version 6\.12\.118\+deb13-cloud-amd64 \(debian-kernel@lists\.debian\.org\) \(x86_64-linux-gnu-gcc-14 \(Debian 14\.2\.0-19\) 14\.2\.0, GNU ld \(GNU Binutils for Debian\) 2\.44\) #1 SMP PREEMPT_DYNAMIC Debian 6\.12\.118-1 \(2026-11-20\)\n/);
  cmd(st, 'reboot');
  assert.deepStrictEqual(out(st, 'journalctl -b -1'), { t: 'Specifying boot ID or boot offset has no effect, no persistent journal was found.', rc: 0 });
  assert.match(out(st, 'journalctl --list-boots').t, /^IDX BOOT ID {26}FIRST ENTRY {17}LAST ENTRY\n {2}0 [0-9a-f]{32} /);
});

test('champs de prédiction : unite-job, unite-resultat, unite-redemarrages, directive-effective, sysctl-valeur', () => {
  const ex = {
    fichiers: { [U + 'web.service']: '[Unit]\nRequires=db.service\nAfter=db.service\n[Service]\nExecStart=/srv/demo/web\n', [U + 'db.service']: '[Service]\nType=oneshot\nExecStart=/srv/demo/db\n', [U + 'web.service.d/p.conf']: '[Service]\nEnvironment=PORT=8080\n' },
    programmes: { '/srv/demo/web': {}, '/srv/demo/db': { sort: { apres: '0', code: 1 } } },
    champs: [
      { id: 'j', question: 'unite-job', entree: { unite: 'web.service', commandes: ['systemctl start web'] }, saisie: 'choix' },
      { id: 'r', question: 'unite-resultat', entree: { unite: 'db.service', commandes: ['systemctl start web'] }, saisie: 'choix' },
      { id: 'n', question: 'unite-redemarrages', entree: { unite: 'web.service', commandes: [] }, saisie: 'nombre' },
      { id: 'e', question: 'directive-effective', entree: { unite: 'web.service', directive: 'Environment', variable: 'PORT', commandes: [] }, saisie: 'texte' },
    ],
  };
  assert.strictEqual(ev(ex, { j: 'dependency', r: 'exit-code', n: '0', e: '8080' }).ok, true);
  const v = ev(ex, { j: 'done', r: 'exit-code', n: '0', e: '8080' });
  assert.strictEqual(v.ok, false);
  const st = machine({ fichiers: {}, noyau: { sysctl: { 'vm.swappiness': '60' } } });
  assert.ok(st);
  const ex2 = { type: 'demarrage', fichiers: { '/etc/sysctl.d/90-a.conf': 'vm.swappiness = 30\n' }, noyau: { sysctl: { 'vm.swappiness': '60' } }, champs: [{ id: 's', question: 'sysctl-valeur', entree: { cle: 'vm.swappiness', apres_reboot: true }, saisie: 'texte' }] };
  assert.strictEqual(ev(ex2, { s: '30' }).ok, true);
  assert.strictEqual(ev(ex2, { s: '60' }).ok, false);
});

/* ---- Corrections tirées de l'oracle (tools/oracle_linux.py, clone de la VM, 2026-12-04) ---- */

test('oracle sd05 : une unité inactive non référencée est déchargée, elle relit ses fichiers sans daemon-reload (VM)', () => {
  /* VM : lorc-ga active → ancienne configuration, NeedDaemonReload=yes ; lorc-gb démarrée puis
   * arrêtée, lorc-gc jamais démarrée → nouvelle configuration, NeedDaemonReload=no ; lorc-gd en
   * échec → gardée chargée, ancienne configuration (unit_may_gc, src/core/unit.c, systemd 257). */
  const f = (v, prog) => '[Service]\nExecStart=' + (prog || '/srv/lsim2/dort') + '\nEnvironment=A=' + v + '\n';
  const st = machine({ fichiers: { [U + 'ga.service']: f('un'), [U + 'gb.service']: f('un'), [U + 'gc.service']: f('un'), [U + 'gd.service']: f('un', '/srv/lsim2/echoue') },
    programmes: { '/srv/lsim2/dort': {}, '/srv/lsim2/echoue': { sort: { apres: '0', code: 1 } } } });
  out(st, 'systemctl start ga'); out(st, 'systemctl start gb'); out(st, 'systemctl stop gb'); out(st, 'systemctl start gd');
  out(st, 'systemctl show -p Environment gc');
  for (const n of ['ga', 'gb', 'gc']) SD.ecrire(st.sys, U + n + '.service', f('deux'));
  SD.ecrire(st.sys, U + 'gd.service', f('deux', '/srv/lsim2/echoue'));
  const vu = (n) => out(st, 'systemctl show -p Environment,NeedDaemonReload ' + n).t;
  assert.strictEqual(vu('ga'), 'Environment=A=un\nNeedDaemonReload=yes');
  assert.strictEqual(vu('gb'), 'Environment=A=deux\nNeedDaemonReload=no');
  assert.strictEqual(vu('gc'), 'Environment=A=deux\nNeedDaemonReload=no');
  assert.strictEqual(vu('gd'), 'Environment=A=un\nNeedDaemonReload=yes');
});

test('oracle sd06 : la socket passe en « running » tant que son service tourne (socket_trigger_notify, VM)', () => {
  const st = machine({ fichiers: { [U + 'ec.socket']: '[Socket]\nListenStream=127.0.0.1:18090\n', [U + 'ec.service']: '[Service]\nExecStart=/srv/lsim2/ec\n' },
    programmes: { '/srv/lsim2/ec': { socket: true } } });
  out(st, 'systemctl start ec.socket');
  assert.strictEqual(out(st, 'systemctl show -p SubState ec.socket').t, 'SubState=listening');
  out(st, 'connexion 18090');
  assert.strictEqual(out(st, 'systemctl show -p SubState ec.socket').t, 'SubState=running');
  out(st, 'systemctl stop ec.service');
  assert.strictEqual(out(st, 'systemctl show -p ActiveState,SubState ec.socket').t, 'ActiveState=active\nSubState=listening');
});
