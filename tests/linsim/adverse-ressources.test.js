'use strict';
/* Constats de la relecture adverse « ressources » (ladv3, 2026-12-04,
 * .cache/sysbank/adverse-linux-ressources.md) : un test par constat retenu, qui échouait
 * avant la correction du moteur. Chaque attendu vient du relevé de la VM de labo (Debian 13,
 * noyau 6.12.118, procps-ng 4.0.4, sysstat 12.7.5) ou de la source citée dans le constat. */
const test = require('node:test');
const assert = require('node:assert');
const { LinuxSim } = require('./helpers.js');

const L = LinuxSim;
const R = L.ressources;
const API = 'system.slice/api.service';
function mach(res) {
  return L.machine.construire({ systeme: {}, ressources: Object.assign({
    machine: { ram: '2G', cpus: 2 }, duree: 10,
    cgroups: [{ chemin: API, 'memory.max': '300M' }],
    processus: [{ pid: 1201, comm: 'api', cgroup: API, charge: { anon: '100M', cpu: 0.3 } }] }, res || {}) });
}
function run(m, l) { return L.term.executer(m, l); }

test('ADV3-01 : echo d\'une valeur illisible dans memory.max est refusé (EINVAL), la limite reste', () => {
  const m = mach();
  const r = run(m, 'echo foo > /sys/fs/cgroup/' + API + '/memory.max');
  assert.deepStrictEqual([r.statut, r.lignes], [1, ['bash: echo: write error: Invalid argument']]);
  assert.deepStrictEqual(run(m, 'cat /sys/fs/cgroup/' + API + '/memory.max').lignes, ['314572800']);
  assert.strictEqual(run(m, 'echo 20000 > /sys/fs/cgroup/' + API + '/cpu.weight').statut, 1);
  assert.strictEqual(run(m, 'echo 200M > /sys/fs/cgroup/' + API + '/memory.max').statut, 0);
});

test('ADV3-02 : subtree_control et cgroup.procs refusent ce que le noyau refuse', () => {
  const m = mach();
  const r1 = run(m, 'echo +memory > /sys/fs/cgroup/' + API + '/cgroup.subtree_control');
  assert.deepStrictEqual([r1.statut, r1.lignes], [1, ['bash: echo: write error: Device or resource busy']]);
  const m2 = L.machine.construire({ systeme: {}, ressources: { machine: { ram: '2G' }, duree: 5,
    cgroups: [{ chemin: 'app.slice', subtree_control: ['memory'] }, { chemin: 'app.slice/w' }],
    processus: [{ pid: 300, comm: 'z', cgroup: 'app.slice/w', charge: { anon: '10M' } }] } });
  const r2 = run(m2, 'echo 300 > /sys/fs/cgroup/app.slice/cgroup.procs');
  assert.deepStrictEqual([r2.statut, r2.lignes], [1, ['bash: echo: write error: Device or resource busy']]);
  assert.deepStrictEqual(run(m2, 'cat /sys/fs/cgroup/app.slice/cgroup.procs').lignes, []);
  const r3 = run(m2, 'echo +io > /sys/fs/cgroup/app.slice/w/cgroup.subtree_control');
  assert.deepStrictEqual([r3.statut, r3.lignes], [1, ['bash: echo: write error: No such file or directory']]);
});

test('ADV3-03 : écrire un fichier en lecture seule (memory.current…) est refusé', () => {
  for (const f of ['memory.current', 'memory.events', 'cpu.stat', 'pids.current', 'cgroup.controllers']) {
    const r = run(mach(), 'echo 1 > /sys/fs/cgroup/' + API + '/' + f);
    assert.deepStrictEqual([f, r.statut, r.lignes], [f, 1, ['bash: echo: write error: Invalid argument']]);
  }
});

test('ADV3-04 : fichier absent d\'un cgroup existant : Permission denied, chemin tel que tapé', () => {
  const r = run(mach(), 'echo 50M > /sys/fs/cgroup/memory.max');
  assert.deepStrictEqual([r.statut, r.lignes], [1, ['bash: /sys/fs/cgroup/memory.max: Permission denied']]);
});

test('ADV3-05 : subtree_control d\'un nœud intermédiaire montre ce qu\'il transmet', () => {
  const S = R.simuler({ machine: { ram: '2G' }, duree: 1, cgroups: [{ chemin: API, 'memory.max': '300M' }],
    processus: [{ pid: 1201, comm: 'api', cgroup: API, charge: { anon: '100M' } }] });
  const l = R.fichierCg(S, 'system.slice', 'cgroup.subtree_control').lignes[0].split(' ');
  assert.ok(l.indexOf('memory') >= 0 && l.indexOf('cpu') >= 0 && l.indexOf('pids') >= 0, l.join(' '));
  assert.deepStrictEqual(R.fichierCg(S, API, 'cgroup.subtree_control').lignes, ['']);
});

test('ADV3-06 : la racine n\'a ni memory.current, ni pids.current, ni cgroup.events', () => {
  const S = R.simuler({ machine: { ram: '2G' }, duree: 1, processus: [{ pid: 1201, comm: 'api', cgroup: API, charge: { anon: '100M' } }] });
  for (const f of ['memory.current', 'memory.swap.current', 'memory.events.local', 'pids.current', 'cgroup.events']) assert.ok(R.fichierCg(S, '', f).erreur, f);
  const ls = run(mach(), 'ls /sys/fs/cgroup').lignes;
  assert.ok(ls.indexOf('memory.current') < 0 && ls.indexOf('cgroup.events') < 0);
});

test('ADV3-07 : memory.min et memory.low passent par le format de memory.max', () => {
  const S = R.simuler({ cgroups: [{ chemin: 'x.service', 'memory.min': 'max', 'memory.low': 100 }], processus: [{ pid: 1, comm: 'a', cgroup: 'x.service' }], duree: 1 });
  assert.deepStrictEqual(R.fichierCg(S, 'x.service', 'memory.min').lignes, ['max']);
  assert.deepStrictEqual(R.fichierCg(S, 'x.service', 'memory.low').lignes, ['0']);
});

test('ADV3-08 : cpu.stat sans contrôleur cpu n\'a que les quatre compteurs d\'usage', () => {
  const S = R.simuler({ cgroups: [{ chemin: 'a.slice', subtree_control: ['memory'] }],
    processus: [{ pid: 5, comm: 'z', cgroup: 'a.slice/b.service', charge: { cpu: 0.5 } }], duree: 3 });
  assert.deepStrictEqual(R.fichierCg(S, 'a.slice/b.service', 'cpu.stat').lignes.map((x) => x.split(' ')[0]), ['usage_usec', 'user_usec', 'system_usec', 'nice_usec']);
});

test('ADV3-09 : vmstat b ne compte pas une tâche freinée par memory.high', () => {
  const def = { machine: { ram: '2G', cpus: 2 }, duree: 10,
    cgroups: [{ chemin: 'system.slice/h.service', 'memory.high': '50M', 'memory.swap.max': 0 }],
    processus: [{ pid: 43903, comm: 'stress-ng-vm', cgroup: 'system.slice/h.service', charge: { anon: '80M', cpu: 1 } }] };
  assert.strictEqual(R.render.vmstat(R.simuler(def)).lignes[2].trim().split(/\s+/)[1], '0');
  assert.ok(L.calc.verifier({ id: 'b', question: 'res-sortie', entree: { colonne: 'b' } }, '0', { ex: Object.assign({ type: 'ressources' }, def) }).ok);
});

test('ADV3-10 : OOM de cgroup sans victime : la tâche reste R et l\'OOM se répète', () => {
  const S = R.simuler({ cgroups: [{ chemin: 'x.service', 'memory.max': '50M' }],
    processus: [{ pid: 10, comm: 'a', cgroup: 'x.service', oom_score_adj: -1000, charge: { anon: ['10M', '+20M/s'], cpu: 0 } }], duree: 10 });
  assert.strictEqual(R.resume(S).processus[0].etat, 'R');
  const oom = +R.fichierCg(S, 'x.service', 'memory.events').lignes.find((l) => /^oom /.test(l)).split(' ')[1];
  assert.ok(oom > 1, 'oom ' + oom);
  assert.ok(S.noyau.some((l) => l === 'Huh VM_FAULT_OOM leaked out to the #PF handler. Retrying PF'));
});

test('ADV3-11 : memory.oom.group retient le plus haut cgroup sous le domaine de l\'OOM', () => {
  const S = R.simuler({ machine: { ram: '4G' }, duree: 20, cgroups: [
    { chemin: 'app.slice', 'memory.oom.group': 1 }, { chemin: 'app.slice/web', 'memory.max': '200M' }, { chemin: 'app.slice/web/workers', 'memory.oom.group': 1 }],
  processus: [{ pid: 201, comm: 'w1', cgroup: 'app.slice/web/workers', charge: { anon: ['50M', '+20M/s'] } },
    { pid: 202, comm: 'w2', cgroup: 'app.slice/web/workers', charge: { anon: '20M' } },
    { pid: 203, comm: 'front', cgroup: 'app.slice/web/front', charge: { anon: '20M' } }] });
  assert.deepStrictEqual(S.procs.map((p) => p.vivant), [false, false, true]);
  assert.strictEqual(S.M.cg['app.slice/web/workers'].ev.oom_group_kill, 1);
});

test('ADV3-12 : unshare : -c et --map-* impliquent user, les options du programme ne comptent pas', () => {
  assert.deepStrictEqual(R.nsUnshare('unshare -c readlink /proc/self/ns/user'), { user: true });
  assert.deepStrictEqual(R.nsUnshare('unshare --map-users=0:1001:1 sh'), { user: true });
  assert.deepStrictEqual(R.nsUnshare('unshare --map-auto sh'), { user: true });
  assert.deepStrictEqual(R.nsUnshare('unshare -r ls -ln /tmp'), { user: true });
  assert.deepStrictEqual(R.nsUnshare('unshare -S 0 -n sh'), { net: true });
});

test('ADV3-13 : après un OOM du système, le diagnostic désigne le cgroup qui a grossi', () => {
  const ex = { type: 'ressources', machine: { ram: '1G', cpus: 2, noyau: '128M' }, duree: 80,
    cgroups: [{ chemin: 'system.slice/a.service' }, { chemin: 'system.slice/b.service' }, { chemin: 'system.slice/c.service' }],
    processus: [
      { pid: 1101, comm: 'cachewarm', cgroup: 'system.slice/a.service', charge: { anon: ['0', '+50M/s', '150M'] } },
      { pid: 1201, comm: 'leaky', cgroup: 'system.slice/b.service', charge: { anon: ['100M', '+10M/s'] } },
      { pid: 1301, comm: 'db', cgroup: 'system.slice/c.service', charge: { anon: '200M' } }],
    objectifs: [{ id: 'x', type: 'aucun-oom' }], modifiable: [{ cible: 'cgroup:system.slice/b.service' }] };
  const v = L.exercise.evaluate(Object.assign({ id: 't' }, ex), {}, { moduleId: 't' });
  assert.strictEqual(v.objectifs[0].diagnostic.ou.chemin, 'system.slice/b.service');
});

test('ADV3-14 : les indices ne doublent pas « le cgroup »', () => {
  const cat = L.diag.catalogue;
  for (const c of ['MEM_OOM_SYSTEME', 'CG_OOM_POLICY', 'MEM_DISPONIBLE']) {
    for (const h of cat[c].indices) assert.ok(!/(le cgroup|l'unité|consommateur) \{cgroup\}/.test(h), c + ' : ' + h);
  }
});

test('ADV3-15 : free -h tronque et passe à l\'unité suivante au-delà de 4 chiffres', () => {
  const S1 = R.simuler({ machine: { ram: '2G', noyau: 0 }, processus: [{ pid: 100, comm: 'x', charge: { anon: '286310K' } }], duree: 1 });
  assert.match(R.render.free(S1, { h: true }).lignes[1], /^Mem:\s+2\.0Gi\s+279Mi /);
  const S2 = R.simuler({ machine: { ram: '2G', noyau: 0 }, processus: [{ pid: 100, comm: 'x', charge: { anon: '1034240K' } }], duree: 1 });
  assert.match(R.render.free(S2, { h: true }).lignes[1], /^Mem:\s+2\.0Gi\s+1\.0Gi /);
});

test('ADV3-16 : pidstat sans intervalle : pas de ligne vide ni de moyenne', () => {
  const S = R.simuler({ processus: [{ pid: 1, comm: 'systemd', charge: { cpu: 0.5 } }], duree: 5 });
  const l = R.render.pidstat(S, 1).lignes;
  assert.strictEqual(l.length, 4);
  assert.ok(!l.some((x) => /^Average:/.test(x)));
});

test('ADV3-17 : iostat -xz aligné comme sysstat, attentes nulles sans requête', () => {
  const S = R.simuler({ processus: [{ pid: 1, comm: 'x', charge: { io: { lecture: '5M/s', periph: 'vda' } } }], duree: 5 });
  const l = R.render.iostat(S).lignes;
  assert.strictEqual(l[3].indexOf('.') + 3, l[2].indexOf('%user') + 5);
  const dev = l[6];
  assert.match(dev, /^vda {10,}\d/);
  const v = dev.trim().split(/\s+/);
  assert.strictEqual(dev.indexOf(v[1]) + v[1].length, l[5].indexOf('r/s') + 3);
  assert.strictEqual(v[11], '0.00');
});

test('ADV3-18 : ns-signal : SIGKILL envoyé de l\'intérieur à l\'init est ignoré même avec un gestionnaire', () => {
  assert.ok(L.calc.verifier({ id: 'q', question: 'ns-signal', entree: { signal: 'SIGKILL', depuis: 'dedans', gestionnaire: true } }, 'ignore', {}).ok);
  assert.ok(L.calc.verifier({ id: 'q', question: 'ns-signal', entree: { signal: 'SIGTERM', depuis: 'dedans', gestionnaire: true } }, 'delivre', {}).ok);
});

test('ADV3-19 : /proc/meminfo porte Mapped, SReclaimable et PageTables', () => {
  const l = run(mach(), 'cat /proc/meminfo').lignes.map((x) => x.split(':')[0]);
  for (const k of ['Mapped', 'SReclaimable', 'PageTables']) assert.ok(l.indexOf(k) >= 0, k);
});
