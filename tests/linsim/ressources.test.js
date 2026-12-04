'use strict';
/* Sous-système « ressources » (partie I d'engine.js) : un scénario par code du catalogue
 * (familles M08, M09, M13, M14, M15), puis les comportements mesurés dans la VM de labo
 * (Debian 13, noyau 6.12.118, systemd 257.13, procps-ng 4.0.4) le 2026-12-04 et les formules
 * du noyau 6.12 (mm/oom_kill.c, mm/util.c, kernel/sched/loadavg.c). */
const test = require('node:test');
const assert = require('node:assert');
const H = require('./helpers.js');
const { LinuxSim, indicesPropres, principal } = H;

const R = LinuxSim.ressources;
const API = 'system.slice/api.service';
function ev(ex, rep) { return LinuxSim.exercise.evaluate(Object.assign({ id: 't', type: 'ressources' }, ex), rep === undefined ? null : rep, {}); }
function calc(champ, rep) { return LinuxSim.exercise.evaluate({ id: 't', type: 'calcul', champs: [Object.assign({ id: 'x' }, champ)] }, { x: rep }, {}); }
function lire(S, c, f) { return R.fichierCg(S, c, f).lignes; }
function ligne(S, c, f, cle) { return +lire(S, c, f).find((l) => l.split(' ')[0] === cle).split(' ')[1]; }

/* ---- Un scénario par code ---- */
const SCENARIOS = {
  MEM_OOM_CIBLE: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 10, comm: 'a', cgroup: API, charge: { anon: '60M' } }, { pid: 11, comm: 'b', cgroup: API, depart: 2, charge: { anon: [0, '+10M/s', '50M'] } }], duree: 10, objectifs: [{ type: 'victime', attendu: 11 }] },
    ou: { genre: 'processus', pid: 10 },
  },
  MEM_OOM_SCORE_ADJ: {
    ex: { machine: { ram: '1G', noyau: '128M' }, processus: [{ pid: 20, comm: 'db', charge: { anon: '500M' } }, { pid: 21, comm: 'job', oom_score_adj: -500, charge: { anon: ['100M', '+20M/s'] } }], duree: 40, objectifs: [{ type: 'survit', pid: 20 }] },
    ou: { genre: 'processus', pid: 20, attribut: 'oom_score_adj' },
  },
  MEM_OOM_PORTEE: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 30, comm: 'api', cgroup: API, charge: { anon: ['50M', '+10M/s'] } }], duree: 10, objectifs: [{ type: 'oom-portee', attendu: 'globale' }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.max' },
  },
  MEM_OOM_SYSTEME: {
    ex: { machine: { ram: '1G', noyau: '128M' }, processus: [{ pid: 40, comm: 'api', cgroup: API, charge: { anon: '500M' } }, { pid: 41, comm: 'batch', cgroup: 'system.slice/batch.service', charge: { anon: ['100M', '+20M/s'] } }], duree: 30, objectifs: [{ type: 'survit', pid: 40 }] },
    ou: { genre: 'cgroup', chemin: 'system.slice/batch.service', fichier: 'memory.max' },
  },
  CG_OOM_POLICY: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 50, comm: 'api', cgroup: API, charge: { anon: ['20M', '+10M/s'] } }, { pid: 51, comm: 'sidecar', cgroup: API, charge: { anon: '5M' } }], duree: 15, objectifs: [{ type: 'survit', pid: 51 }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.events' },
  },
  MEM_OVERCOMMIT: {
    ex: { sysctl: { 'vm.overcommit_memory': 2 }, processus: [{ pid: 60, comm: 'db', charge: { reserve: '1536M' } }], duree: 1, objectifs: [{ type: 'allocation', pid: 60, attendu: 'reussit' }] },
    ou: { genre: 'champ', cle: 'vm.overcommit_memory', pid: 60 },
  },
  MEM_CACHE_RECUPERABLE: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '200M' }], processus: [{ pid: 70, comm: 'api', cgroup: API, charge: { anon: '50M', fichiers_lus: [0, '+50M/s', '1G'] } }], duree: 30,
      modifiable: [{ cible: 'cgroup:' + API }], objectifs: [{ type: 'limite-inchangee', cgroup: API }] },
    rep: { modifications: { ['cgroup:' + API]: { 'memory.max': '2G' } } },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.max' },
  },
  MEM_HIGH_VS_MAX: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 80, comm: 'api', cgroup: API, charge: { anon: ['50M', '+10M/s'] } }], duree: 10, objectifs: [{ type: 'survit', pid: 80, memoire_high: true }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.high' },
  },
  MEM_CGROUP_LIMITE: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 90, comm: 'api', cgroup: API, charge: { anon: ['50M', '+10M/s'] } }], duree: 10, objectifs: [{ type: 'survit', pid: 90 }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.max' },
  },
  MEM_TMPFS: {
    ex: { machine: { ram: '2G' }, tmpfs: [{ point: '/dev/shm', taille: '1G', utilise: '900M' }], processus: [{ pid: 100, comm: 'api', charge: { anon: '300M' } }], duree: 1, objectifs: [{ type: 'disponible-min', valeur: '1G' }] },
    ou: { genre: 'montage', point: '/dev/shm' },
  },
  MEM_SWAP: {
    ex: { machine: { ram: '2G', swap: '1G' }, cgroups: [{ chemin: API, 'memory.max': '100M', 'memory.swap.max': 0 }], processus: [{ pid: 110, comm: 'api', cgroup: API, charge: { anon: ['50M', '+10M/s', '130M'] } }], duree: 10, objectifs: [{ type: 'survit', pid: 110 }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.swap.max' },
  },
  MEM_DISPONIBLE: {
    ex: { machine: { ram: '2G' }, processus: [{ pid: 120, comm: 'api', cgroup: API, charge: { anon: '1500M' } }], duree: 1, objectifs: [{ type: 'disponible-min', valeur: '1G' }] },
    ou: { genre: 'cgroup', chemin: API },
  },
  CG_CPU_BRIDAGE: {
    ex: { cgroups: [{ chemin: API, 'cpu.max': '50000 100000' }], processus: [{ pid: 130, comm: 'api', cgroup: API, charge: { cpu: 1 } }], duree: 5, objectifs: [{ type: 'bridage', cgroup: API, max: 0 }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'cpu.max' },
  },
  CG_CPU_WEIGHT_VS_MAX: {
    ex: { cgroups: [{ chemin: API, 'cpu.max': '50000 100000' }], processus: [{ pid: 140, comm: 'api', cgroup: API, charge: { cpu: 1 } }], duree: 5,
      modifiable: [{ cible: 'cgroup:' + API }], objectifs: [{ type: 'bridage', cgroup: API, max: 0, plafond: true }] },
    rep: { modifications: { ['cgroup:' + API]: { 'cpu.max': 'max' } } },
    ou: { genre: 'cgroup', chemin: API, fichier: 'cpu.max' },
  },
  CG_CPU_CALCUL: { calcul: { question: 'cpu-max', entree: { ligne: '50000 100000' } }, rep: '50000', ou: { genre: 'champ', id: 'x' } },
  CG_PIDS_MAX: {
    ex: { cgroups: [{ chemin: API, 'pids.max': 4 }], processus: [{ pid: 150, comm: 'api', cgroup: API, charge: { taches: 8 } }], duree: 2, objectifs: [{ type: 'fork', pid: 150 }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'pids.max' },
  },
  CG_IO_LIMITE: {
    ex: { cgroups: [{ chemin: '', subtree_control: ['cpu', 'io', 'memory', 'pids'] }, { chemin: API, 'io.max': 'vda rbps=1048576' }], processus: [{ pid: 160, comm: 'api', cgroup: API, charge: { io: { lecture: '50M/s', periph: 'vda' } } }], duree: 2, objectifs: [{ type: 'debit', pid: 160, min: '20M' }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'io.max' },
  },
  CG_CONTROLEUR_NON_ACTIVE: {
    ex: { cgroups: [{ chemin: 'lab.slice', subtree_control: ['cpu'] }, { chemin: 'lab.slice/j.scope', 'memory.max': '100M' }], processus: [{ pid: 170, comm: 'j', cgroup: 'lab.slice/j.scope' }], duree: 1, objectifs: [{ type: 'valeur', cgroup: 'lab.slice/j.scope', fichier: 'memory.max', valeur: '100M' }] },
    ou: { genre: 'cgroup', chemin: 'lab.slice/j.scope', fichier: 'memory.max' },
  },
  CG_PROCESSUS_INTERNE: {
    ex: { cgroups: [{ chemin: 'lab.slice', subtree_control: ['memory'] }, { chemin: 'lab.slice/j.scope', 'memory.max': '100M' }], processus: [{ pid: 180, comm: 'sh', cgroup: 'lab.slice' }, { pid: 181, comm: 'j', cgroup: 'lab.slice/j.scope' }], duree: 1, objectifs: [{ type: 'valeur', cgroup: 'lab.slice/j.scope', fichier: 'memory.max', valeur: '100M' }] },
    ou: { genre: 'cgroup', chemin: 'lab.slice', fichier: 'cgroup.procs' },
  },
  CG_VALEUR: {
    ex: { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 190, comm: 'api', cgroup: API }], duree: 1, objectifs: [{ type: 'valeur', cgroup: API, fichier: 'memory.max', valeur: '200M' }] },
    ou: { genre: 'cgroup', chemin: API, fichier: 'memory.max' },
  },
  NS_PID: { calcul: { question: 'ns-signal', entree: { signal: 'SIGTERM', depuis: 'dedans' } }, rep: 'delivre', ou: { genre: 'champ', id: 'x' } },
  NS_MANQUANT: { calcul: { question: 'ns-isole', entree: { commande: 'unshare -p -f sh', ns: 'mnt' } }, rep: 'isole', ou: { genre: 'champ', id: 'x' } },
  NS_USER_MAPPAGE: { calcul: { question: 'userns-uid', entree: { uid_map: ['0 1001 1'], uid: 0 } }, rep: '0', ou: { genre: 'champ', id: 'x' } },
  NS_PROPAGATION: { calcul: { question: 'propagation', entree: { hote: 'shared', unshare: 'slave', sens: 'ns-vers-hote' } }, rep: 'visible', ou: { genre: 'champ', id: 'x' } },
  PERF_LOAD_D: {
    ex: { processus: [{ pid: 200, comm: 'dd', charge: { bloques: 4 } }], duree: 65, objectifs: [{ type: 'charge-max', max: 1 }] },
    ou: { genre: 'sortie', outil: 'vmstat', colonne: 'b' },
  },
  PERF_LOAD_R: {
    ex: { processus: [{ pid: 210, comm: 'calc', charge: { cpu: 4, threads: 4 } }], duree: 120, objectifs: [{ type: 'charge-max', max: 2 }] },
    ou: { genre: 'sortie', outil: 'vmstat', colonne: 'r' },
  },
  PERF_LOAD_PAR_CPU: { calcul: { question: 'charge-par-cpu', entree: { load: 6, cpus: 4 } }, rep: '6', ou: { genre: 'champ', id: 'x' } },
  PERF_LOAD_CALCUL: { calcul: { question: 'load-moyenne', entree: { phases: [{ actives: 2, duree: 60 }], fenetre: 1 } }, rep: '2', ou: { genre: 'champ', id: 'x' } },
  PERF_STEAL: { calcul: { question: 'res-sortie', entree: { colonne: 'st' } }, ex: { machine: { steal: 30 }, processus: [{ pid: 1, comm: 'api', charge: { cpu: 0.5 } }], duree: 5 }, rep: '0', ou: { genre: 'champ', id: 'x' } },
  PERF_UTIL_TROMPEUR: { calcul: { question: 'res-sortie', entree: { colonne: '%util' } }, ex: { machine: { latence_disque: 2 }, processus: [{ pid: 1, comm: 'db', charge: { io: { lecture: '40M/s' } } }], duree: 2 }, rep: '0', ou: { genre: 'champ', id: 'x' } },
  PERF_USE: { calcul: { question: 'use-cellule', entree: { mesure: 'aqu-sz' } }, rep: 'utilisation', ou: { genre: 'champ', id: 'x' } },
  PERF_UNITE: { calcul: { question: 'commit-limit', entree: { ram: '2G', swap: 0, ratio: 50 } }, rep: '1024', ou: { genre: 'champ', id: 'x' } },
};
function evaluerScenario(s) {
  if (s.calcul) {
    const ex = Object.assign({ id: 't', type: 'calcul', champs: [Object.assign({ id: 'x' }, s.calcul)] }, s.ex || {});
    return LinuxSim.exercise.evaluate(ex, { x: s.rep }, {});
  }
  return ev(s.ex, s.rep);
}

test('chaque code du sous-système a son scénario', () => {
  const codes = Object.keys(LinuxSim.diag.catalogue).filter((c) => LinuxSim.diag.catalogue[c].sousSysteme === 'ressources').sort();
  assert.deepStrictEqual(Object.keys(SCENARIOS).sort(), codes);
});
for (const [code, s] of Object.entries(SCENARIOS)) {
  test(`scénario ${code} : code, lieu et indices`, () => {
    const v = evaluerScenario(s);
    assert.strictEqual(v.ok, false);
    const d = principal(v);
    assert.strictEqual(d.code, code, JSON.stringify(d));
    for (const [k, val] of Object.entries(s.ou)) assert.deepStrictEqual(d.ou[k], val, code + ' : ou.' + k + ' = ' + JSON.stringify(d.ou));
    assert.ok(indicesPropres(d), JSON.stringify(d.indices));
  });
}

/* ---- Comportements relevés dans la VM et formules du noyau ---- */
test('OOM du cgroup (VM, scope MemoryMax=100M) : le plus gros est tué, pas l\'allocateur ; OOMPolicy=stop arrête l\'unité', () => {
  const base = { cgroups: [{ chemin: 'system.slice/t.scope', 'memory.max': '100M', 'memory.swap.max': 0 }],
    processus: [{ pid: 41928, comm: 'python3', cgroup: 'system.slice/t.scope', charge: { anon: '60M' } }, { pid: 41930, comm: 'python3', cgroup: 'system.slice/t.scope', depart: 2, charge: { anon: [0, '+2M/s', '120M'] } }], duree: 60 };
  let S = R.simuler(base);
  assert.strictEqual(S.ooms[0].victime, 41928);
  assert.strictEqual(S.ooms[0].portee, 'cgroup');
  assert.strictEqual(S.procs[1].fin.cause, 'arret-unite');
  assert.ok(S.noyau.some((l) => /^oom-kill:constraint=CONSTRAINT_MEMCG,.*oom_memcg=\/system\.slice\/t\.scope,.*task=python3,pid=41928,uid=0$/.test(l)));
  assert.ok(S.noyau.some((l) => /^Memory cgroup out of memory: Killed process 41928 \(python3\) total-vm:\d+kB, anon-rss:\d+kB/.test(l)));
  assert.ok(S.systemd.some((x) => x.texte === "t.scope: Failed with result 'oom-kill'."));
  /* OOMPolicy=continue : la seconde survit au premier OOM puis est tuée à son tour (VM :
   * oom 3, oom_kill 2 ; le moteur compte un événement oom par OOM). */
  S = R.simuler(Object.assign({}, base, { cgroups: [Object.assign({}, base.cgroups[0], { oom_policy: 'continue' })] }));
  assert.deepStrictEqual(S.ooms.map((o) => o.victime), [41928, 41930]);
  assert.strictEqual(ligne(S, 'system.slice/t.scope', 'memory.events', 'oom_kill'), 2);
  assert.deepStrictEqual(lire(S, 'system.slice/t.scope', 'memory.events').map((l) => l.split(' ')[0]), ['low', 'high', 'max', 'oom', 'oom_kill', 'oom_group_kill']);
});

test('memory.high (VM, MemoryHigh=50M) : freinage en D, compteur high, aucun OOM', () => {
  const S = R.simuler({ cgroups: [{ chemin: 'system.slice/h.scope', 'memory.high': '50M' }], processus: [{ pid: 1, comm: 'python3', cgroup: 'system.slice/h.scope', charge: { anon: [0, '+20M/s', '80M'] } }], duree: 10 });
  assert.strictEqual(S.ooms.length, 0);
  assert.ok(ligne(S, 'system.slice/h.scope', 'memory.events', 'high') > 0);
  assert.ok(+lire(S, 'system.slice/h.scope', 'memory.current')[0] <= 50 * 1048576);
  assert.strictEqual(R.resume(S).processus[0].etat, 'D');
  assert.ok(/^some avg10=\d+\.\d\d avg60=/.test(lire(S, 'system.slice/h.scope', 'memory.pressure')[0]));
});

test('surengagement (mm/util.c ; VM, clone de 990888 kB sans swap)', () => {
  const essai = (mode, g, ratio) => R.simuler({ machine: { ram: '990888K' }, sysctl: { 'vm.overcommit_memory': mode, 'vm.overcommit_ratio': ratio || 50 }, processus: [{ pid: 9, comm: 'p', charge: { reserve: Math.floor(g * 1073741824) } }], duree: 0 }).procs[0].allocation.ok;
  assert.deepStrictEqual([0.3, 0.6, 0.9, 1.5, 3].map((g) => essai(0, g)), [true, true, true, false, false]);
  assert.deepStrictEqual([0.3, 0.6, 0.9, 1.5, 3].map((g) => essai(1, g)), [true, true, true, true, true]);
  assert.deepStrictEqual([0.3, 0.6].map((g) => essai(2, g)), [true, false]);
  assert.strictEqual(essai(2, 0.6, 80), true);
  assert.strictEqual(R.commitLimitKo(990888, 0, 50), 495444);
  assert.strictEqual(R.commitLimitKo(990888, 0, 80), 792708);
  assert.strictEqual(R.commitLimitKo(2021548, 0, 50), 1010772);
});

test('OOM du système (VM, clone) : oom_score_adj 500 désigne la victime ; oom_score 879', () => {
  const S = R.simuler({ machine: { ram: '990888K', noyau: '246M' }, processus: [{ pid: 911, comm: 'python3', charge: { anon: '300M' } }, { pid: 912, comm: 'python3', oom_score_adj: 500, charge: { anon: '200M' } }, { pid: 917, comm: 'python3', depart: 3, charge: { anon: [0, '+5M/s', '350M'] } }], duree: 90 });
  assert.strictEqual(S.ooms[0].victime, 912);
  assert.strictEqual(S.ooms[0].portee, 'systeme');
  assert.ok(S.noyau.some((l) => /^oom-kill:constraint=CONSTRAINT_NONE,nodemask=\(null\),cpuset=\/,mems_allowed=0,global_oom,task_memcg=/.test(l)));
  assert.ok(S.noyau.some((l) => /^Out of memory: Killed process 912 \(python3\) .* oom_score_adj:500$/.test(l)));
  const tp = Math.floor(990888 / 4);
  assert.strictEqual(R.oomScore(R.badness(309 * 1048576, 0, 640 * 1024, 0, tp), tp), 879);
  assert.strictEqual(R.badness(1, 0, 0, -1000, tp), null);
});

test('load average (kernel/sched/loadavg.c ; VM : 4 tâches en D pendant 65 s → 2.65 0.78 0.27)', () => {
  const S = R.simuler({ processus: [{ pid: 972, comm: 'dd', charge: { bloques: 4 } }], duree: 65 });
  assert.strictEqual(R.render.loadavg(S).lignes[0].split(' ').slice(0, 3).join(' '), '2.65 0.78 0.27');
  assert.deepStrictEqual(R.loadApres([{ actives: 4, duree: 65 }]).map(R.loadTexte), ['2.65', '0.78', '0.27']);
  const v = R.render.vmstat(S).lignes;
  assert.strictEqual(v[1], ' r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu');
  assert.ok(/^ 0  4 /.test(v[2]));
  /* Une tâche bridée par cpu.max n'est pas sur la file : elle ne compte pas (throttle_cfs_rq). */
  const B = R.simuler({ cgroups: [{ chemin: API, 'cpu.max': '50000 100000' }], processus: [{ pid: 1, comm: 'x', cgroup: API, charge: { cpu: 1 } }], duree: 60 });
  assert.ok(+R.loadTexte(B.load[0]) < 0.5);
});

test('cpu.max (VM) : boucle infinie à 50 % → presque toutes les périodes bridées ; rafales de 4 × 60 ms bridées à 50 %, pas à 300 %, rafales de 4 × 20 ms jamais', () => {
  let S = R.simuler({ cgroups: [{ chemin: 'system.slice/c.scope', CPUQuota: '50%' }], processus: [{ pid: 1, comm: 'sh', cgroup: 'system.slice/c.scope', charge: { cpu: 1 } }], duree: 3 });
  assert.deepStrictEqual(lire(S, 'system.slice/c.scope', 'cpu.max'), ['50000 100000']);
  assert.strictEqual(ligne(S, 'system.slice/c.scope', 'cpu.stat', 'nr_throttled'), ligne(S, 'system.slice/c.scope', 'cpu.stat', 'nr_periods'));
  assert.deepStrictEqual(lire(S, 'system.slice/c.scope', 'cpu.stat').map((l) => l.split(' ')[0]), ['usage_usec', 'user_usec', 'system_usec', 'nice_usec', 'nr_periods', 'nr_throttled', 'throttled_usec', 'nr_bursts', 'burst_usec']);
  const rafales = (ms, q) => R.simuler({ cgroups: [{ chemin: 'system.slice/r.scope', CPUQuota: q }], processus: [1, 2, 3, 4].map((i) => ({ pid: 100 + i, comm: 'p', cgroup: 'system.slice/r.scope', charge: { rafales: { cpu_ms: ms, toutes_les: '500ms' } } })), duree: 6 });
  assert.ok(ligne(rafales(60, '50%'), 'system.slice/r.scope', 'cpu.stat', 'nr_throttled') > 0);
  assert.strictEqual(ligne(rafales(60, '300%'), 'system.slice/r.scope', 'cpu.stat', 'nr_throttled'), 0);
  assert.strictEqual(ligne(rafales(20, '50%'), 'system.slice/r.scope', 'cpu.stat', 'nr_throttled'), 0);
});

test('cpu.weight : partage sous contention seulement', () => {
  const S = R.simuler({ machine: { cpus: 2 }, cgroups: [{ chemin: 'a.slice', 'cpu.weight': 300 }, { chemin: 'b.slice', 'cpu.weight': 100 }], processus: [{ pid: 1, comm: 'a', cgroup: 'a.slice', charge: { cpu: 2, threads: 2 } }, { pid: 2, comm: 'b', cgroup: 'b.slice', charge: { cpu: 2, threads: 2 } }], duree: 2 });
  const r = R.resume(S).processus;
  assert.ok(Math.abs(r[0].cpu - 1.5) < 1e-6 && Math.abs(r[1].cpu - 0.5) < 1e-6);
  const seul = R.simuler({ machine: { cpus: 2 }, cgroups: [{ chemin: 'b.slice', 'cpu.weight': 1 }], processus: [{ pid: 2, comm: 'b', cgroup: 'b.slice', charge: { cpu: 2, threads: 2 } }], duree: 2 });
  assert.ok(Math.abs(R.resume(seul).processus[0].cpu - 2) < 1e-6);
});

test('pids.max (VM, TasksMax=4) : fork refusé, pids.events compte chaque refus, message du noyau', () => {
  const S = R.simuler({ cgroups: [{ chemin: 'system.slice/p.scope', TasksMax: 4 }], processus: [{ pid: 1, comm: 'bash', cgroup: 'system.slice/p.scope' }, { pid: 2, comm: 'python3', cgroup: 'system.slice/p.scope', charge: { taches: 7 } }], duree: 2 });
  assert.deepStrictEqual(lire(S, 'system.slice/p.scope', 'pids.events'), ['max 4']);
  assert.deepStrictEqual(lire(S, 'system.slice/p.scope', 'pids.current'), ['4']);
  assert.ok(S.noyau.includes('cgroup: fork rejected by pids controller in /system.slice/p.scope'));
});

test('contrôleurs (VM) : io et cpuset ne sont pas activés sous la racine par défaut', () => {
  const S = R.simuler({ cgroups: [{ chemin: API, 'io.max': 'vda rbps=1048576' }], processus: [{ pid: 1, comm: 'x', cgroup: API }], duree: 0 });
  assert.deepStrictEqual(lire(S, '', 'cgroup.subtree_control'), ['cpu memory hugetlb pids rdma misc']);
  assert.ok(R.fichierCg(S, API, 'io.max').erreur);
  assert.deepStrictEqual(lire(S, API, 'cgroup.controllers'), ['cpu memory hugetlb pids rdma misc']);
});

test('formats : free, /proc/meminfo, uptime, top, pidstat, strace -c', () => {
  const S = R.simuler({ machine: { ram: '2021548K', noyau: '279M', cache: '697M' }, processus: [{ pid: 1201, comm: 'api', charge: { cpu: 0.3 }, appels: [{ nom: 'mmap', usecs: 325, appels: 35 }, { nom: 'openat', usecs: 242, appels: 35, erreurs: 13 }] }], duree: 5 });
  const f = R.render.free(S).lignes;
  assert.strictEqual(f[0], '               total        used        free      shared  buff/cache   available');
  assert.ok(/^Mem: {9}2021548 /.test(f[1]), f[1]);
  assert.strictEqual(R.render.free(S, { h: true }).lignes[2], 'Swap:             0B          0B          0B');
  const mi = R.render.meminfo(S).lignes;
  assert.strictEqual(mi[0], 'MemTotal:        2021548 kB');
  assert.ok(/^ \d\d:\d\d:\d\d up  1:00,  1 user,  load average: \d\.\d\d, \d\.\d\d, \d\.\d\d$/.test(R.render.uptime(S).lignes[0]));
  const t = R.render.top(S).lignes;
  assert.strictEqual(t[6], '    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND');
  assert.ok(/^MiB Mem : {3}1974\.2 total,/.test(t[3]), t[3]);
  const p = R.render.pidstat(S).lignes;
  assert.ok(/^Linux 6\.12\.118\+deb13-cloud-amd64 \(labo\) \t12\/04\/26 \t_x86_64_\t\(2 CPU\)$/.test(p[0]));
  assert.ok(/ +%usr %system +%guest +%wait +%CPU +CPU +Command$/.test(p[2]));
  const s = R.render.straceC(S.procs[0]).lignes;
  assert.strictEqual(s[0], '% time     seconds  usecs/call     calls    errors syscall');
  assert.ok(/^ 57\.32 +0\.000325 +9 +35 +mmap$/.test(s[2]), s[2]);
  assert.ok(/^100\.00 +0\.000567 +8 +70 +13 total$/.test(s[s.length - 1]), s[s.length - 1]);
});

test('pidstat (VM) : le temps bridé par cpu.max apparaît dans %wait', () => {
  const S = R.simuler({ cgroups: [{ chemin: API, CPUQuota: '30%' }], processus: [{ pid: 7, comm: 'burn', cgroup: API, charge: { cpu: 1 } }], duree: 3 });
  const l = R.render.pidstat(S, 7).lignes[3].trim().split(/\s+/);
  assert.deepStrictEqual([l[3], l[6], l[7]], ['30.00', '70.00', '30.00']);
});

test('user namespace (VM, alice dans unshare -U / -Ur)', () => {
  assert.strictEqual(R.userns.versDedans([], 1001), 65534);
  assert.strictEqual(R.userns.versDedans(['0 1001 1'], 1001), 0);
  assert.strictEqual(R.userns.versDedans(['0 1001 1'], 0), 65534);
  assert.strictEqual(R.userns.mapPermise(['0 1001 1'], 1001, false), true);
  assert.strictEqual(R.userns.mapPermise(['0 0 1'], 1001, false), false);
  const s = H.sys([{ chemin: '/srv/t', type: 'd', mode: '0755', proprio: 'alice', groupe: 'alice' }, { chemin: '/etc/shadow', type: 'f', mode: '0640', proprio: 'root', groupe: 'root' }]);
  const ns = { id: 'c', utilisateur: 'alice', capabilities: 'all', userns: { uid_map: ['0 1001 1'], gid_map: ['0 1002 1'] } };
  assert.strictEqual(H.op(s, ns, 'lire', { chemin: '/etc/shadow' }).errno, 'EACCES');
  assert.strictEqual(H.op(s, ns, 'chown', { chemin: '/srv/t', proprio: '5' }).errno, 'EINVAL');
  assert.strictEqual(H.op(s, ns, 'chown', { chemin: '/srv/t', proprio: '0' }).ok, true);
  /* Hors namespace, root garde ses capabilities sur tous les inodes. */
  assert.strictEqual(H.op(s, 'root', 'lire', { chemin: '/etc/shadow' }).ok, true);
});

test('unshare et propagation (VM, util-linux 2.41)', () => {
  assert.deepStrictEqual(R.nsUnshare('unshare -fp --mount-proc sh'), { pid: true, mnt: true });
  assert.deepStrictEqual(R.nsUnshare('unshare -Ur'), { user: true });
  assert.deepStrictEqual(R.nsUnshare('unshare -C'), { cgroup: true });
  const vu = (opt) => ['hote-vers-ns', 'ns-vers-hote'].map((s) => R.propagationVisible('shared', opt, s));
  assert.deepStrictEqual(vu(), [false, false]);
  assert.deepStrictEqual(vu('private'), [false, false]);
  assert.deepStrictEqual(vu('slave'), [true, false]);
  assert.deepStrictEqual(vu('shared'), [true, true]);
  assert.deepStrictEqual(vu('unchanged'), [true, true]);
});

test('panne : la machine simulée alimente ps, free, dmesg, cat de /sys/fs/cgroup, et echo corrige', () => {
  const def = { ressources: { machine: { ram: '1G', noyau: '128M' }, cgroups: [{ chemin: 'system.slice/batch.service' }], processus: [{ pid: 1301, comm: 'batch', cgroup: 'system.slice/batch.service', charge: { anon: ['100M', '+20M/s'] } }, { pid: 1401, comm: 'api', cgroup: API, charge: { anon: '500M' } }], duree: 30 } };
  const m = LinuxSim.machine.construire(def);
  assert.ok(m.sys.procs.some((p) => p.pid === 1301));
  assert.ok(!m.sys.procs.some((p) => p.pid === 1401));
  assert.ok(LinuxSim.term.executer(m, 'dmesg').lignes.some((l) => /Out of memory: Killed process 1401 \(api\)/.test(l)));
  assert.deepStrictEqual(LinuxSim.term.executer(m, 'cat /sys/fs/cgroup/system.slice/api.service/memory.events').lignes[4], 'oom_kill 1');
  assert.strictEqual(LinuxSim.term.executer(m, 'cat /sys/fs/cgroup/system.slice/io.max').statut, 1);
  assert.strictEqual(LinuxSim.term.executer(m, 'echo 200M > /sys/fs/cgroup/system.slice/batch.service/memory.max').statut, 0);
  const S = m.ressources.resim();
  assert.ok(S.procs.find((p) => p.pid === 1401).vivant);
  assert.deepStrictEqual(R.fichierCg(S, 'system.slice/batch.service', 'memory.max').lignes, ['209715200']);
});

test('modifications : commandes équivalentes et contrôle de « modifiable »', () => {
  const ex = { cgroups: [{ chemin: API, 'memory.max': '100M' }], processus: [{ pid: 1, comm: 'api', cgroup: API, charge: { anon: ['50M', '+10M/s', '150M'] } }], duree: 20, modifiable: [{ cible: 'cgroup:' + API, champs: ['memory.max'] }], objectifs: [{ type: 'survit', pid: 1 }] };
  assert.strictEqual(ev(ex, { commandes: ['systemctl set-property api.service MemoryMax=300M'] }).ok, true);
  assert.strictEqual(ev(ex, { commandes: ['echo 300M > /sys/fs/cgroup/system.slice/api.service/memory.max'] }).ok, true);
  const v = ev(ex, { commandes: ['echo 1000 > /sys/fs/cgroup/system.slice/api.service/cpu.weight'] });
  assert.strictEqual(principal(v).code, 'OBJ_MODIF_INTERDITE');
});
