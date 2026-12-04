'use strict';
/* Constats de la relecture adverse « systemd et démarrage » (ladv2, 2026-12-04,
 * .cache/sysbank/adverse-linux-systemd-demarrage.md) : un test par constat retenu, qui
 * échouait avant la correction du moteur. Attendus : relevés du clone sb-linux-ladv2
 * (Debian 13, systemd 257.13) ou pages de manuel de la VM, recopiés dans le constat. */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim } = require('./helpers.js');

const SD = LinuxSim.systemd, U = '/etc/systemd/system/', A = '/usr/local/bin/app';
const machine = (def) => LinuxSim.machine.construire(SD.definitionMachine(def)).systemd;
const ev = (ex, rep) => LinuxSim.exercise.evaluate(Object.assign({ id: 't', type: 'unites-systemd' }, ex), rep === undefined ? null : rep, {});

test('ADV-SD-01 : sans ExecStart= ni RemainAfterExit=yes, l\'unité est refusée (bad-setting) ; avec, oneshot actif', () => {
  const st = machine({ fichiers: { [U + 'a.service']: '[Service]\nExecStop=/bin/true\n', [U + 'a2.service']: '[Service]\nExecStop=/bin/true\nRemainAfterExit=yes\n' }, programmes: { '/bin/true': {} } });
  const r = SD.commande(st, 'systemctl start a');
  assert.strictEqual(r.statut, 1);
  assert.strictEqual(SD.charger(st, 'a.service').etatChargement, 'bad-setting');
  assert.ok(st.journal.some((e) => e.texte === 'a.service: Service has no ExecStart= and no SuccessAction= settings and does not have RemainAfterExit=yes set. Refusing.'));
  assert.strictEqual(SD.commande(st, 'systemctl start a2').statut, 0);
  assert.strictEqual(SD.rt(st, 'a2.service').actif, 'active');
  assert.strictEqual(SD.proprietes(st, 'a2.service').Type, 'oneshot');
});

test('ADV-SD-02 : Type=oneshot avec Restart=always est refusé', () => {
  const st = machine({ fichiers: { [U + 'b.service']: '[Service]\nType=oneshot\nRestart=always\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  assert.strictEqual(SD.commande(st, 'systemctl start b').statut, 1);
  assert.strictEqual(SD.charger(st, 'b.service').etatChargement, 'bad-setting');
  assert.ok(st.journal.some((e) => e.texte === 'b.service: Service has Restart= set to either always or on-success, which isn\'t allowed for Type=oneshot services. Refusing.'));
});

test('ADV-SD-03 : liste vidée sans remplacement ou socket sans Listen : pas SD_LISTE_NON_VIDEE', () => {
  const v = ev({ fichiers: { [U + 'c.service']: '[Service]\nExecStart=' + A + '\n', [U + 'c.service.d/x.conf']: '[Service]\nExecStart=\n' },
    programmes: { [A]: {} }, scenario: ['systemctl start c'], objectifs: [{ type: 'etat-unite', unite: 'c.service' }] });
  const d = v.objectifs.find((x) => !x.ok).diagnostic;
  assert.notStrictEqual(d.code, 'SD_LISTE_NON_VIDEE');
  const v2 = ev({ fichiers: { [U + 's0.socket']: '[Socket]\nListenStrem=8080\n', [U + 's0.service']: '[Service]\nExecStart=' + A + '\n' },
    programmes: { [A]: {} }, scenario: ['systemctl start s0.socket'], objectifs: [{ type: 'etat-unite', unite: 's0.socket' }] });
  const d2 = v2.objectifs.find((x) => !x.ok).diagnostic;
  assert.notStrictEqual(d2.code, 'SD_LISTE_NON_VIDEE');
});

test('ADV-SD-04 : status d\'un processus tué : signal=KILL ; systemctl kill journalise l\'envoi', () => {
  const st = machine({ fichiers: { [U + 'e.service']: '[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start e'); SD.commande(st, 'systemctl kill -s KILL e');
  const l = SD.commande(st, 'systemctl status e').lignes;
  assert.ok(l.some((x) => /^    Process: \d+ ExecStart=\/usr\/local\/bin\/app \(code=killed, signal=KILL\)$/.test(x)), l.join('\n'));
  assert.ok(l.some((x) => /^   Main PID: \d+ \(code=killed, signal=KILL\)$/.test(x)));
  assert.ok(st.journal.some((e) => /^e\.service: Sent signal SIGKILL to main process \d+ \(app\) on client request\.$/.test(e.texte)));
  assert.ok(st.journal.some((e) => e.texte === 'e.service: Killed unit cgroup with SIGKILL on client request.'));
  assert.ok(st.journal.some((e) => e.texte === 'e.service: Main process exited, code=killed, status=9/KILL'));
});

test('ADV-SD-05 : l\'arrêt se propage aux unités qui ont Requisite= vers elle', () => {
  const st = machine({ fichiers: { [U + 'rb.service']: '[Service]\nExecStart=' + A + '\n',
    [U + 'ra.service']: '[Unit]\nRequisite=rb.service\nAfter=rb.service\n[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start rb ra'); SD.commande(st, 'systemctl stop rb');
  assert.strictEqual(SD.rt(st, 'ra.service').actif, 'inactive');
});

test('ADV-SD-06 : timer dont l\'unité n\'existe pas : job en échec, timer inactive/success', () => {
  const st = machine({ fichiers: { [U + 'tm.timer']: '[Timer]\nOnCalendar=daily\nUnit=nexistepas.service\n' }, programmes: {} });
  assert.strictEqual(SD.commande(st, 'systemctl start tm.timer').statut, 1);
  const p = SD.proprietes(st, 'tm.timer');
  assert.deepStrictEqual([p.ActiveState, p.SubState, p.Result], ['inactive', 'dead', 'success']);
  assert.ok(st.journal.some((e) => e.texte === 'Failed to start tm.timer.'));
});

test('ADV-SD-07 : ExecStart= relatif cherché dans le chemin fixe de systemd', () => {
  const st = machine({ fichiers: { [U + 'rel.service']: '[Service]\nExecStart=app 1000\n' }, programmes: { '/usr/bin/app': {} } });
  SD.commande(st, 'systemctl start rel');
  assert.strictEqual(SD.rt(st, 'rel.service').actif, 'active');
});

test('ADV-SD-08 : condition non remplie : le job finit « done »', () => {
  const st = machine({ fichiers: { [U + 'cnd.service']: '[Unit]\nConditionPathExists=/nope\n[Service]\nExecStart=' + A + '\n',
    [U + 'dep.service']: '[Unit]\nRequires=cnd.service\nAfter=cnd.service\n[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start dep');
  assert.strictEqual(st.jobsFinis.find((j) => j.unite === 'cnd.service').resultat, 'done');
  assert.strictEqual(SD.rt(st, 'cnd.service').actif, 'inactive');
  assert.strictEqual(SD.rt(st, 'dep.service').actif, 'active');
  const v = ev({ fichiers: { [U + 'cnd.service']: '[Unit]\nConditionPathExists=/nope\n[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} },
    scenario: ['systemctl start cnd'], objectifs: [{ type: 'etat-unite', unite: 'cnd.service' }] });
  assert.strictEqual(v.objectifs.find((x) => !x.ok).diagnostic.code, 'SD_CONDITION');
});

test('ADV-SD-09 : list-dependencies : cibles en dernier, system.slice', () => {
  const st = machine({ fichiers: { [U + 'web.service']: '[Unit]\nWants=zeta.service sysinit.target\nRequires=alpha.service\n[Service]\nExecStart=' + A + '\n',
    [U + 'zeta.service']: '[Service]\nExecStart=' + A + '\n', [U + 'alpha.service']: '[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  const l = SD.commande(st, 'systemctl list-dependencies web').lignes;
  assert.deepStrictEqual(l.slice(0, 4), ['web.service', '○ ├─alpha.service', '● ├─system.slice', '○ ├─zeta.service']);
  assert.match(l[4], /└─sysinit\.target$/);
});

test('ADV-SD-10 : list-jobs aligné en colonnes', () => {
  const st = machine({ fichiers: { [U + 'lj.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/sleep 20\n',
    [U + 'ljdep.service']: '[Unit]\nRequires=lj.service\nAfter=lj.service\n[Service]\nExecStart=/usr/bin/sleep 1000\n' },
  programmes: { '/usr/bin/sleep': { duree: '20s' } } });
  SD.commande(st, 'systemctl start --no-block ljdep'); SD.commande(st, 'avancer 1s');
  const l = SD.commande(st, 'systemctl list-jobs').lignes;
  assert.match(l[0], /^JOB +UNIT +TYPE +STATE$/);
  assert.strictEqual(l[0].indexOf('UNIT'), l[1].indexOf(l[1].split(/ +/)[1]));
  assert.strictEqual(l[0].indexOf('TYPE'), l[1].indexOf(' start') + 1);
});

test('ADV-SD-11 : unité inactive ramassée : status sans since, Process ni Main PID', () => {
  const st = machine({ fichiers: { [U + 'os.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/true\n' }, programmes: { '/usr/bin/true': {} } });
  SD.commande(st, 'systemctl start os'); SD.commande(st, 'avancer 1s');
  const l = SD.commande(st, 'systemctl status os').lignes;
  assert.strictEqual(l[2], '     Active: inactive (dead)');
  assert.ok(!l.some((x) => /Process:|Main PID:/.test(x)));
});

test('ADV-SD-12 : status de deux unités : une ligne vide entre les blocs', () => {
  const st = machine({ fichiers: { [U + 'os.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/true\n', [U + 'os2.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/true\n' }, programmes: { '/usr/bin/true': {} } });
  const l = SD.commande(st, 'systemctl status os os2').lignes;
  const i = l.indexOf('○ os2.service');
  assert.ok(i > 0 && l[i - 1] === '', l.join('\n'));
});

test('ADV-SD-13 : isolate refusé sans AllowIsolate=, et arrête les autres unités', () => {
  const st = machine({ fichiers: { [U + 'iso.target']: '[Unit]\nDescription=Iso\n',
    [U + 'iso2.target']: '[Unit]\nDescription=Iso2\nRequires=multi-user.target\nAfter=multi-user.target\nAllowIsolate=yes\n',
    [U + 'h.service']: '[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  const r1 = SD.commande(st, 'systemctl isolate iso.target');
  assert.deepStrictEqual([r1.statut, r1.lignes[0]], [4, 'Failed to start iso.target: Operation refused, unit may not be isolated.']);
  SD.commande(st, 'systemctl start h'); SD.commande(st, 'systemctl isolate iso2.target');
  assert.strictEqual(SD.rt(st, 'h.service').actif, 'inactive');
  assert.strictEqual(SD.rt(st, 'graphical.target').actif, 'inactive');
  assert.strictEqual(SD.rt(st, 'multi-user.target').actif, 'active');
  assert.strictEqual(SD.rt(st, 'iso2.target').actif, 'active');
});

test('ADV-SD-14 : journalctl -p dans les deux sens', () => {
  const st = machine({ fichiers: { [U + 'fl.service']: '[Service]\nExecStart=/usr/bin/false\n' }, programmes: { '/usr/bin/false': { sort: { code: 1 } } } });
  SD.commande(st, 'systemctl start fl'); SD.commande(st, 'avancer 1s');
  const a = SD.commande(st, 'journalctl -p warning..err -o cat').lignes;
  assert.deepStrictEqual(a, SD.commande(st, 'journalctl -p err..warning -o cat').lignes);
  assert.notDeepStrictEqual(a, ['-- No entries --']);
});

test('ADV-SD-15 : lien d\'activation sous /run : enabled-runtime', () => {
  const V = '/usr/local/lib/systemd/system/vend.service';
  const st = machine({ fichiers: { [V]: '[Service]\nExecStart=' + A + '\n[Install]\nWantedBy=multi-user.target\n',
    '/run/systemd/system/multi-user.target.wants/vend.service': { lien: V } }, programmes: { [A]: {} } });
  assert.deepStrictEqual(SD.commande(st, 'systemctl is-enabled vend'), { lignes: ['enabled-runtime'], statut: 0 });
  assert.match(SD.commande(st, 'systemctl status vend').lignes[1], /; enabled-runtime; preset: enabled\)$/);
});

test('ADV-SD-16 : timer « running » pendant que son service tourne', () => {
  const st = machine({ fichiers: { [U + 'long.timer']: '[Timer]\nOnActiveSec=1s\nUnit=long.service\n',
    [U + 'long.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/sleep 30\n' }, programmes: { '/usr/bin/sleep': { duree: '30s' } } });
  SD.commande(st, 'systemctl start long.timer'); SD.commande(st, 'avancer 3s');
  assert.strictEqual(SD.rt(st, 'long.timer').sous, 'running');
  SD.commande(st, 'avancer 40s');
  assert.strictEqual(SD.rt(st, 'long.timer').sous, 'waiting');
});

test('ADV-SD-17 : socket dont le port est pris : cinq lignes de journal', () => {
  const st = machine({ fichiers: { [U + 'busy.socket']: '[Socket]\nListenStream=8081\n', [U + 'busy.service']: '[Service]\nExecStart=/usr/bin/sleep 1000\n',
    [U + 'py.service']: '[Service]\nExecStart=/usr/bin/py\n' }, programmes: { '/usr/bin/sleep': {}, '/usr/bin/py': { port: 8081 } } });
  SD.commande(st, 'systemctl start py'); SD.commande(st, 'avancer 1s'); SD.commande(st, 'systemctl start busy.socket');
  assert.deepStrictEqual(SD.commande(st, 'journalctl -o cat -u busy.socket').lignes, [
    'busy.socket: Failed to create listening socket ([::]:8081): Address already in use',
    'busy.socket: Failed to receive listening socket ([::]:8081): Input/output error',
    'busy.socket: Failed to listen on sockets: Input/output error',
    "busy.socket: Failed with result 'resources'.",
    'Failed to listen on busy.socket.']);
});

test('ADV-SD-18 : journalctl -b hors des démarrages connus', () => {
  const st = machine({ fichiers: {}, programmes: {}, journald: { var_log_journal: true } });
  assert.deepStrictEqual(SD.commande(st, 'journalctl -b -50').lignes, ['No journal boot entry found for the specified boot (-50).']);
  assert.deepStrictEqual(SD.commande(st, 'journalctl -b 50').lignes, ['No journal boot entry found for the specified boot (+50).']);
});

test('ADV-SD-19 : ligne de commande : niveaux 2 à 5, le dernier mot qui désigne une cible gagne', () => {
  const st = machine({ fichiers: {}, programmes: {}, noyau: { sysctl: { 'vm.swappiness': '60' } } });
  SD.ecrire(st.sys, '/etc/default/grub', 'GRUB_CMDLINE_LINUX_DEFAULT="systemd.unit=graphical.target 3"\nGRUB_CMDLINE_LINUX="console=tty0"\n');
  SD.commande(st, 'update-grub'); SD.commande(st, 'reboot');
  assert.strictEqual(SD.rt(st, 'graphical.target').actif, 'inactive');
  assert.strictEqual(SD.rt(st, 'multi-user.target').actif, 'active');
});

test('ADV-SD-20 : rd.modules_load= n\'est pas lu par le système principal', () => {
  const st = machine({ fichiers: {}, programmes: {}, noyau: { modules_dispo: ['dummy'] } });
  SD.ecrire(st.sys, '/etc/default/grub', 'GRUB_CMDLINE_LINUX_DEFAULT="rd.modules_load=dummy"\n');
  SD.commande(st, 'update-grub'); SD.commande(st, 'reboot');
  assert.strictEqual(st.noyau.modules.indexOf('dummy'), -1);
});

test('ADV-SD-21 : /etc/default/grub par défaut recopié de la VM, avec grub.d', () => {
  const st = machine({ fichiers: {}, programmes: {}, noyau: {} });
  const t = SD.commande(st, 'cat /etc/default/grub').lignes.join('\n');
  assert.match(t, /^GRUB_TIMEOUT=5$/m);
  assert.match(t, /^GRUB_DISTRIBUTOR=`lsb_release -i -s 2> \/dev\/null \|\| echo Debian`$/m);
  assert.match(SD.commande(st, 'cat /etc/default/grub.d/15_timeout.cfg').lignes.join('\n'), /^GRUB_TIMEOUT=0$/m);
});

test('ADV-SD-22 : $GRUB_CMDLINE_LINUX développé dans un fichier .d', () => {
  const st = machine({ fichiers: { '/etc/default/grub.d/50-x.cfg': 'GRUB_CMDLINE_LINUX="$GRUB_CMDLINE_LINUX audit=0"\n' }, programmes: {}, noyau: {} });
  SD.commande(st, 'update-grub'); SD.commande(st, 'reboot');
  assert.match(st.noyau.cmdline, /consoleblank=0 audit=0$/);
  assert.doesNotMatch(st.noyau.cmdline, /\$/);
});

test('ADV-SD-23 : une unité ramassée entre deux démarrages n\'atteint pas la limite', () => {
  const st = machine({ fichiers: { [U + 'os.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/true\n' }, programmes: { '/usr/bin/true': {} } });
  const codes = []; for (let i = 0; i < 7; i++) codes.push(SD.commande(st, 'systemctl start os').statut);
  assert.deepStrictEqual(codes, [0, 0, 0, 0, 0, 0, 0]);
});

test('ADV-SD-24 : start-limit-hit : les deux lignes de reset-failed', () => {
  const st = machine({ fichiers: { [U + 'holder.service']: '[Unit]\nWants=os2.service\n[Service]\nExecStart=/usr/bin/sleep 1000\n',
    [U + 'os2.service']: '[Service]\nType=oneshot\nExecStart=/usr/bin/true\n' }, programmes: { '/usr/bin/true': {}, '/usr/bin/sleep': {} } });
  SD.commande(st, 'systemctl start holder');
  let r; for (let i = 0; i < 5; i++) r = SD.commande(st, 'systemctl start os2');
  assert.strictEqual(r.lignes[0], 'Job for os2.service failed because start of the service was attempted too often.');
  assert.deepStrictEqual(r.lignes.slice(-2), ['To force a start use "systemctl reset-failed os2.service"', 'followed by "systemctl start os2.service" again.']);
});

test('ADV-SD-25 : OnUnitActiveSec= se répète sur un oneshot', () => {
  const st = machine({ fichiers: { [U + 't.timer']: '[Timer]\nOnActiveSec=2s\nOnUnitActiveSec=10s\nAccuracySec=1ms\n',
    [U + 't.service']: '[Service]\nType=oneshot\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start t.timer'); SD.commande(st, 'avancer 35s');
  assert.strictEqual(st.declenchements.length, 4);
});

test('ADV-SD-26 et 27 : Triggers: toujours « ● » ; TriggeredBy: sur le service', () => {
  const st = machine({ fichiers: { [U + 't.timer']: '[Timer]\nOnActiveSec=2s\nOnUnitActiveSec=10s\nAccuracySec=1ms\n',
    [U + 't.service']: '[Service]\nType=oneshot\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start t.timer'); SD.commande(st, 'avancer 5s');
  assert.ok(SD.commande(st, 'systemctl status t.timer').lignes.indexOf('   Triggers: ● t.service') >= 0);
  const l = SD.commande(st, 'systemctl status t.service').lignes;
  const i = l.indexOf('TriggeredBy: ● t.timer');
  assert.ok(i >= 0, l.join('\n'));
  assert.ok(/Active:/.test(l[i - 1]) || /Invocation:/.test(l[i - 1]));
});

test('ADV-SD-28 : is-active|is-failed|is-enabled A B : 0 si une unité satisfait le test', () => {
  const st = machine({ fichiers: { [U + 'h.service']: '[Service]\nExecStart=' + A + '\n', [U + 'fl.service']: '[Service]\nExecStart=/usr/bin/false\n',
    '/usr/local/lib/systemd/system/vend.service': '[Service]\nExecStart=' + A + '\n[Install]\nWantedBy=multi-user.target\n',
    [U + 'en.service']: '[Service]\nExecStart=' + A + '\n[Install]\nWantedBy=multi-user.target\n' },
  programmes: { [A]: {}, '/usr/bin/false': { sort: { code: 1 } } } });
  SD.commande(st, 'systemctl start h fl'); SD.commande(st, 'avancer 1s');
  assert.strictEqual(SD.commande(st, 'systemctl is-active h fl').statut, 0);
  assert.strictEqual(SD.commande(st, 'systemctl is-failed h fl').statut, 0);
  assert.strictEqual(SD.commande(st, 'systemctl is-enabled h vend').statut, 0);
  assert.notStrictEqual(SD.commande(st, 'systemctl is-active fl vend').statut, 0);
});

test('ADV-SD-29 : systemctl reload sans ExecReload= ; verbe inconnu avec suggestion', () => {
  const st = machine({ fichiers: { [U + 'h.service']: '[Service]\nExecStart=' + A + '\n', [U + 'r.service']: '[Service]\nExecStart=' + A + '\nExecReload=/bin/kill -HUP $MAINPID\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start h r');
  assert.deepStrictEqual(SD.commande(st, 'systemctl reload h'), { lignes: ['Failed to reload h.service: Job type reload is not applicable for unit h.service.'], statut: 3 });
  assert.deepStrictEqual(SD.commande(st, 'systemctl foo').lignes, ["Unknown command verb 'foo', did you mean 'stop'?"]);
  const pid = SD.rt(st, 'r.service').pid;
  assert.strictEqual(SD.commande(st, 'systemctl reload r').statut, 0);
  assert.strictEqual(SD.rt(st, 'r.service').pid, pid);
  assert.ok(st.journal.some((e) => e.texte === 'Reloaded r.service.'));
});

test('ADV-SD-30 : systemd-analyze verify CHEMIN lit ce fichier', () => {
  const st = machine({ fichiers: { '/tmp/v/x.service': '[Service]\nExecStart=/usr/bin/true\n' }, programmes: { '/usr/bin/true': {} } });
  assert.deepStrictEqual(SD.commande(st, 'systemd-analyze verify /tmp/v/x.service'), { lignes: [], statut: 0 });
  const st2 = machine({ fichiers: { '/tmp/v/y.service': '[Service]\nExecStart=/usr/bin/true\nFoo=1\n' }, programmes: { '/usr/bin/true': {} } });
  assert.deepStrictEqual(SD.commande(st2, 'systemd-analyze verify /tmp/v/y.service').lignes, ["/tmp/v/y.service:3: Unknown key 'Foo' in section [Service], ignoring."]);
});

test('ADV-SD-31 : verify : section inconnue à sa ligne, durées illisibles, OnCalendar= illisible refusé', () => {
  const T = '[Unit]\nFoo=1\nRequires=nope.service\n[Service]\nType=bogus\nRestart=sometimes\nExecStart=/usr/bin/true\nTimeoutStartSec=abc\nUser=\n[Bar]\nX=1\n';
  const st = machine({ fichiers: { [U + 'v1.service']: T, [U + 'v1.timer']: '[Timer]\nOnCalendar=lundi\n' }, programmes: { '/usr/bin/true': {} } });
  assert.deepStrictEqual(SD.commande(st, 'systemd-analyze verify v1.service').lignes, [
    "/etc/systemd/system/v1.service:2: Unknown key 'Foo' in section [Unit], ignoring.",
    '/etc/systemd/system/v1.service:5: Failed to parse Type=bogus, ignoring: Invalid argument',
    '/etc/systemd/system/v1.service:6: Failed to parse Restart=sometimes, ignoring: Invalid argument',
    '/etc/systemd/system/v1.service:8: Failed to parse TimeoutStartSec= parameter, ignoring: abc',
    "/etc/systemd/system/v1.service:10: Unknown section 'Bar'. Ignoring.",
    'v1.service: Failed to create v1.service/start: Unit nope.service not found.']);
  assert.strictEqual(SD.charger(st, 'v1.timer').etatChargement, 'bad-setting');
});

test('ADV-SD-32 : lignes de daemon-reload', () => {
  const st = machine({ fichiers: {}, programmes: {} });
  SD.commande(st, 'systemctl daemon-reload');
  const t = st.journal.slice(-3).map((e) => e.texte);
  assert.match(t[0], /^Reload requested from client PID \d+ \('systemctl'\) \(unit session-\d+\.scope\)\.\.\.$/);
  assert.strictEqual(t[1], 'Reloading...');
  assert.match(t[2], /^Reloading finished in \d+ ms\.$/);
});

test('ADV-SD-33 : montage réseau (nfs, _netdev) rattaché à remote-fs.target', () => {
  const st = machine({ fichiers: {}, programmes: {}, noyau: {}, peripheriques: ['UUID=0b7c-root'],
    fstab: ['UUID=0b7c-root / ext4 defaults 0 1', '192.168.122.1:/nope /mnt/nfs nfs defaults 0 0', '/dev/vdz1 /mnt/net ext4 _netdev 0 0'] });
  assert.match(SD.commande(st, 'systemctl cat mnt-nfs.mount').lignes.join('\n'), /^Before=remote-fs\.target$/m);
  assert.match(SD.commande(st, 'systemctl cat mnt-net.mount').lignes.join('\n'), /^Before=remote-fs\.target$/m);
  SD.commande(st, 'reboot');
  assert.strictEqual(SD.rt(st, 'emergency.target').actif, 'inactive');
  assert.strictEqual(SD.rt(st, 'multi-user.target').actif, 'active');
});

test('ADV-SD-34 : SourcePath= des unités générées n\'est pas une clé inconnue', () => {
  const v = ev({ fichiers: {}, programmes: {}, fstab: ['tmpfs /mnt/t tmpfs defaults 0 0'],
    scenario: ['systemctl start mnt-t.mount'], objectifs: [{ type: 'monte', point: '/mnt/t' }, { type: 'lint' }] });
  assert.ok(v.objectifs[1].ok, JSON.stringify(v.objectifs[1]));
});

test('ADV-SD-35 : systemctl cat A B : une ligne vide entre les unités', () => {
  const st = machine({ fichiers: {}, programmes: {}, noyau: {}, peripheriques: ['UUID=0b7c-root'],
    fstab: ['UUID=0b7c-root / ext4 defaults 0 1', 'tmpfs /mnt/a tmpfs defaults 0 0', 'tmpfs /mnt/b tmpfs defaults 0 0'] });
  const l = SD.commande(st, 'systemctl cat mnt-a.mount mnt-b.mount').lignes;
  const i = l.indexOf('# /run/systemd/generator/mnt-b.mount');
  assert.ok(i > 0 && l[i - 1] === '');
});

test('ADV-SD-36 : l\'indice 2 de SD_LISTE_NON_VIDEE ne donne pas la remise à zéro', () => {
  assert.ok(!/affectation vide/.test(LinuxSim.diag.catalogue.SD_LISTE_NON_VIDEE.indices[1]));
});

test('ADV-SD-37 : Alias= et Also= : alias, indirect, résolution et disable', () => {
  const st = machine({ fichiers: { [U + 'ind.service']: '[Service]\nExecStart=' + A + '\n[Install]\nAlso=vend.service\n',
    '/usr/local/lib/systemd/system/vend.service': '[Service]\nExecStart=' + A + '\n[Install]\nWantedBy=multi-user.target\n',
    [U + 'al.service']: '[Service]\nExecStart=' + A + '\n[Install]\nWantedBy=multi-user.target\nAlias=webalias.service\n' }, programmes: { [A]: {} } });
  assert.deepStrictEqual(SD.commande(st, 'systemctl is-enabled ind'), { lignes: ['indirect'], statut: 0 });
  assert.deepStrictEqual(SD.commande(st, 'systemctl enable al').lignes, [
    "Created symlink '/etc/systemd/system/webalias.service' → '/etc/systemd/system/al.service'.",
    "Created symlink '/etc/systemd/system/multi-user.target.wants/al.service' → '/etc/systemd/system/al.service'."]);
  assert.deepStrictEqual(SD.commande(st, 'systemctl is-enabled al webalias').lignes, ['enabled', 'alias']);
  assert.strictEqual(SD.commande(st, 'systemctl status webalias').lignes[0], '○ al.service');
  assert.deepStrictEqual(SD.commande(st, 'systemctl disable al').lignes, ["Removed '/etc/systemd/system/webalias.service'.", "Removed '/etc/systemd/system/multi-user.target.wants/al.service'."]);
});

test('ADV-SD-38 : Upholds= démarre et relance l\'unité', () => {
  const st = machine({ fichiers: { [U + 'ua.service']: '[Unit]\nUpholds=ub.service\n[Service]\nExecStart=' + A + '\n',
    [U + 'ub.service']: '[Service]\nExecStart=' + A + '\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start ua');
  assert.strictEqual(SD.rt(st, 'ub.service').actif, 'active');
  SD.commande(st, 'systemctl stop ub'); SD.commande(st, 'avancer 1s');
  assert.strictEqual(SD.rt(st, 'ub.service').actif, 'active');
});

test('ADV-SD-39 : restart d\'une cible qui a Wants= vers une unité PartOf= : l\'unité redémarre', () => {
  const st = machine({ fichiers: { [U + 'pp.service']: '[Unit]\nPartOf=pt.target\n[Service]\nExecStart=' + A + '\n',
    [U + 'pt.target']: '[Unit]\nDescription=PT\nWants=pp.service\n' }, programmes: { [A]: {} } });
  SD.commande(st, 'systemctl start pt.target'); const p1 = SD.rt(st, 'pp.service').pid;
  SD.commande(st, 'systemctl restart pt.target');
  assert.notStrictEqual(SD.rt(st, 'pp.service').pid, p1);
  assert.strictEqual(SD.rt(st, 'pp.service').actif, 'active');
});

test('ADV-SD-40 : Accept=yes : nom d\'instance, NConnections et NAccepted', () => {
  const st = machine({ fichiers: { [U + 'sk.socket']: '[Socket]\nListenStream=8090\nAccept=yes\n',
    [U + 'sk@.service']: '[Service]\nExecStart=/usr/bin/echo hi\nStandardOutput=socket\n' },
  programmes: { '/usr/bin/echo': { socket: true, sort: { apres: '10ms', code: 0 } } } });
  SD.commande(st, 'systemctl start sk.socket'); SD.commande(st, 'connexion 8090'); SD.commande(st, 'avancer 1s');
  const p = SD.proprietes(st, 'sk.socket');
  assert.strictEqual(p.NConnections, '0');
  assert.strictEqual(p.NAccepted, '1');
  assert.match(SD.commande(st, 'journalctl -o cat').lignes.join('\n'), /^Started sk@0-127\.0\.0\.1:8090-127\.0\.0\.1:\d+\.service - 127\.0\.0\.1:\d+\.$/m);
});
