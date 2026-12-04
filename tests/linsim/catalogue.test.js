'use strict';
/* Un scénario par code du catalogue des diagnostics du cœur (familles M01 à M07,
 * linux-labo-programme.md §2.1 à §2.3, plus les codes ajoutés par le moteur). Chaque scénario
 * doit produire ce code, un « ou » non vide et trois indices sans valeur attendue. */
const test = require('node:test');
const assert = require('node:assert');
const H = require('./helpers.js');
const { LinuxSim, systeme, sys, op, goalFs, goalProc, goalShell, depart, indicesPropres } = H;

const f = (chemin, mode, proprio, groupe, extra) => Object.assign({ chemin, type: 'f', mode, proprio: proprio || 'root', groupe: groupe || 'root' }, extra || {});
const d = (chemin, mode, proprio, groupe, extra) => Object.assign({ chemin, type: 'd', mode, proprio: proprio || 'root', groupe: groupe || 'root' }, extra || {});
const cause = (r) => (r.ok ? null : LinuxSim.diag.make(r.cause.code, r.cause.ou, r.cause.constat));
const diagGoal = (r) => (r.ok ? null : r.diagnostic);
const champ = (c, rep, ctx) => LinuxSim.calc.verifier(c, rep, ctx || {}).diagnostic;
const evalEx = (ex, rep) => H.principal(LinuxSim.exercise.evaluate(ex, rep, { moduleId: 'm', core: H.core }));

const SCENARIOS = {
  /* ---- 2.1 Fichiers, chemins et droits ---- */
  FS_COMPOSANT_SANS_X: () => cause(op(sys([d('/srv/t/p', '0740', 'root', 'dev'), f('/srv/t/p/n', '0644')]), 'alice', 'lire', { chemin: '/srv/t/p/n' })),
  FS_BIT_MODE: () => cause(op(sys([f('/srv/t/n', '0600')]), 'alice', 'lire', { chemin: '/srv/t/n' })),
  FS_CLASSE_PRIORITAIRE: () => cause(op(sys([f('/srv/t/n', '0064', 'alice', 'dev')]), 'alice', 'lire', { chemin: '/srv/t/n' })),
  FS_PARENT_NON_INSCRIPTIBLE: () => cause(op(sys([]), 'alice', 'creer', { chemin: '/srv/t/nouveau' })),
  FS_STICKY: () => cause(op(sys([d('/srv/t/tmp', '1777'), f('/srv/t/tmp/f', '0666', 'alice')]), 'bob', 'supprimer', { chemin: '/srv/t/tmp/f' })),
  FS_UMASK: () => diagGoal(goalFs(systeme([d('/srv/t/w', '0777')]), [{ id: 'alice', utilisateur: 'alice', umask: '0077' }], { type: 'cree-avec', acteur: 'alice', chemin: '/srv/t/w/f', mode: '0644' })),
  FS_PROPRIETAIRE: () => cause(op(sys([f('/srv/t/n', '0644')]), 'alice', 'chmod', { chemin: '/srv/t/n', mode: '0666' })),
  FS_GROUPE_MANQUANT: () => cause(op(sys([f('/srv/t/n', '0640', 'root', 'dev')]), 'bob', 'lire', { chemin: '/srv/t/n' })),
  FS_GROUPE_SESSION_PERIMEE: () => cause(op(sys([f('/srv/t/n', '0640', 'root', 'dev')]), { id: 'alice', utilisateur: 'alice', groupes_session: [] }, 'lire', { chemin: '/srv/t/n' })),
  FS_SETUID_SCRIPT: () => diagGoal(goalFs(systeme([f('/srv/t/s.sh', '4755', 'root', 'root', { interpreteur: '/bin/sh' })]), [], { type: 'identite-exec', acteur: 'alice', chemin: '/srv/t/s.sh', euid: 'root' })),
  FS_SETUID_BINAIRE: () => diagGoal(goalFs(systeme([f('/srv/t/bin', '0755')]), [], { type: 'identite-exec', acteur: 'alice', chemin: '/srv/t/bin', euid: 0 })),
  FS_SETGID_REPERTOIRE: () => diagGoal(goalFs(systeme([d('/srv/t/p', '0775', 'root', 'dev')]), [], { type: 'cree-avec', acteur: 'alice', chemin: '/srv/t/p/f', groupe: 'dev' })),
  FS_ACL_MASQUE: () => cause(op(sys([f('/srv/t/n', '0640', 'alice', 'dev', { acl: ['user:bob:rw-', 'mask::r--'] })]), 'bob', 'ecrire', { chemin: '/srv/t/n', texte: 'x' })),
  FS_IMMUABLE: () => cause(op(sys([f('/srv/t/n', '0644', 'root', 'root', { attributs: ['i'] })]), 'root', 'ecrire', { chemin: '/srv/t/n', texte: 'x' })),
  FS_MONTAGE_RO: () => cause(op(sys([f('/srv/t/ro/x', '0666')], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/ro', fs: 'tmpfs', options: ['ro'] }] }), 'root', 'ecrire', { chemin: '/srv/t/ro/x', texte: 'x' })),
  FS_MONTAGE_NOEXEC: () => cause(op(sys([f('/srv/t/m/prog', '0755')], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw', 'noexec'] }] }), 'alice', 'executer', { chemin: '/srv/t/m/prog' })),
  FS_MONTAGE_NOSUID: () => diagGoal(goalFs(systeme([f('/srv/t/m/prog', '4755')], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw', 'nosuid'] }] }), [], { type: 'identite-exec', acteur: 'alice', chemin: '/srv/t/m/prog', euid: 0 })),
  FS_MONTAGE_MASQUE: () => cause(op(sys([d('/srv/t/data', '0755'), f('/srv/t/data/vieux', '0644', 'root', 'root', { sous_montage: true })], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/data', fs: 'ext4', options: ['rw'], source: '/dev/vdb1' }] }), 'root', 'lire', { chemin: '/srv/t/data/vieux' })),
  FS_LIEN_CASSE: () => cause(op(sys([{ chemin: '/srv/t/l', type: 'l', cible: '/srv/t/absent' }]), 'alice', 'lire', { chemin: '/srv/t/l' })),
  FS_LIEN_RELATIF: () => cause(op(sys([d('/srv/t/a', '0755'), f('/srv/t/cible', '0644'), { chemin: '/srv/t/a/l', type: 'l', cible: 'cible' }]), 'alice', 'lire', { chemin: '/srv/t/a/l' })),
  FS_BOUCLE_LIENS: () => cause(op(sys([{ chemin: '/srv/t/a', type: 'l', cible: 'b' }, { chemin: '/srv/t/b', type: 'l', cible: 'a' }]), 'alice', 'lire', { chemin: '/srv/t/a' })),
  FS_LIEN_DUR_INTER_FS: () => cause(op(sys([d('/srv/t/m', '0777'), f('/srv/t/n', '0644')], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw'] }] }), 'root', 'lien-dur', { chemin: '/srv/t/n', vers: '/srv/t/m/n' })),
  FS_LIEN_DUR_REPERTOIRE: () => cause(op(sys([d('/srv/t/rep', '0755')]), 'root', 'lien-dur', { chemin: '/srv/t/rep', vers: '/srv/t/rep2' })),
  FS_SUPPRIME_OUVERT: () => diagGoal(goalFs(systeme([d('/var/log', '0755')], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/var', fs: 'ext4', options: ['rw'], taille: '1G' }], processus: [{ pid: 2001, comm: 'app', utilisateur: 'bob', fds: [{ fd: 3, chemin: '/var/log/app.log', supprime: true, taille: '900M' }] }] }), [], { type: 'espace', point: '/var', libre_min: '500M' })),
  FS_INODES_EPUISES: () => cause(op(sys([d('/srv/t/m', '0777'), f('/srv/t/m/f{n}', '0644', 'root', 'root', { nombre: 3 })], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/srv/t/m', fs: 'tmpfs', options: ['rw'], inodes: 4 }] }), 'root', 'creer', { chemin: '/srv/t/m/encore' })),
  CAP_MANQUANTE: () => diagGoal(goalProc({ depart: depart({ utilisateur: 'alice' }), programme: [{ t: 1, pid: 900, action: 'bind', port: 80 }] }, { type: 'aucune-erreur' })),
  CAP_EXEC_PERDUE: () => diagGoal(goalProc({ depart: depart({ utilisateur: 'alice', capabilities: ['CAP_NET_BIND_SERVICE'] }), programme: [{ t: 1, pid: 900, action: 'exec', comm: 'serveur' }, { t: 2, pid: 900, action: 'bind', port: 80 }] }, { type: 'aucune-erreur' })),
  CAP_NO_NEW_PRIVS: () => diagGoal(goalFs(systeme([f('/srv/t/prog', '4755')]), [{ id: 'alice', utilisateur: 'alice', nnp: true }], { type: 'identite-exec', acteur: 'alice', chemin: '/srv/t/prog', euid: 0 })),
  /* ---- Fichiers : codes ajoutés par le moteur ---- */
  FS_CHEMIN_ABSENT: () => cause(op(sys([]), 'alice', 'lire', { chemin: '/srv/t/absent' })),
  FS_PAS_UN_REPERTOIRE: () => cause(op(sys([f('/srv/t/n', '0644')]), 'alice', 'lire', { chemin: '/srv/t/n/x' })),
  FS_EST_UN_REPERTOIRE: () => cause(op(sys([d('/srv/t/rep', '0777')]), 'alice', 'ecrire', { chemin: '/srv/t/rep', texte: 'x' })),
  FS_EXISTE: () => cause(op(sys([d('/srv/t/w', '0777'), f('/srv/t/w/n', '0644')]), 'alice', 'creer', { chemin: '/srv/t/w/n' })),
  FS_LIEN_DUR_PROTEGE: () => cause(op(sys([d('/srv/t/tmp', '1777'), f('/srv/t/tmp/n', '0600', 'alice', 'alice')]), 'bob', 'lien-dur', { chemin: '/srv/t/tmp/n', vers: '/srv/t/tmp/copie' })),
  FS_ACCES_TROP_LARGE: () => diagGoal(goalFs(systeme([f('/srv/t/n', '0644')]), [], { type: 'acces', acteur: 'bob', op: 'lire', chemin: '/srv/t/n', attendu: 'EACCES' })),
  FS_ACCES_ACCORDE: () => champ({ id: 'q', question: 'acces', entree: { systeme: systeme([f('/srv/t/n', '0644')]), acteur: 'bob', op: 'lire', chemin: '/srv/t/n' }, saisie: 'ouinon' }, 'non'),
  FS_MODE_TROP_LARGE: () => diagGoal(goalFs(systeme([d('/srv/t/p', '0777')]), [], { type: 'mode-max', chemin: '/srv/t/p', masque: '0770' })),
  FS_INCHANGE: () => {
    const s0 = systeme([f('/srv/t/n', '0640')]), s1 = systeme([f('/srv/t/n', '0644')]);
    return diagGoal(LinuxSim.goals.check({ sys: LinuxSim.fs.construire(s1), sys0: LinuxSim.fs.construire(s0), credDe: () => null }, { type: 'inchange', chemin: '/srv/t/n' }));
  },
  FS_RESOLUTION_AUTRE: () => diagGoal(goalFs(systeme([f('/srv/t/a', '0644'), f('/srv/t/b', '0644'), { chemin: '/srv/t/l', type: 'l', cible: 'a' }]), [], { type: 'resout-vers', chemin: '/srv/t/l', cible: '/srv/t/b' })),
  FS_ESPACE_INSUFFISANT: () => diagGoal(goalFs(systeme([d('/var/log', '0755'), f('/var/log/gros', '0644', 'root', 'root', { taille: '950M' })], { montages: [{ point: '/', fs: 'ext4', options: ['rw'] }, { point: '/var', fs: 'ext4', options: ['rw'], taille: '1G' }] }), [], { type: 'espace', point: '/var', libre_min: '500M' })),
  FS_MODE_ILLISIBLE: () => LinuxSim.lint({ systeme: { arbre: [{ chemin: '/srv/t', type: 'd', mode: 493 }] } }).find((x) => x.code === 'FS_MODE_ILLISIBLE'),
  FS_COMPTE_INCONNU: () => LinuxSim.lint({ systeme: { arbre: [{ chemin: '/srv/t', type: 'd', mode: '0755', proprio: 'zoe' }] } }).find((x) => x.code === 'FS_COMPTE_INCONNU'),
  FS_OPERATION_INCONNUE: () => cause(op(sys([]), 'alice', 'voler', { chemin: '/srv/t' })),
  /* ---- 2.2 Processus et signaux ---- */
  PROC_ZOMBIE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1000, action: 'exit' }] }, { type: 'aucun-zombie' })),
  PROC_ORPHELIN: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 900, action: 'exit' }] }, { type: 'parent', pid: 1000, t: 3, attendu: 900 })),
  SIG_IGNORE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'disposition', signal: 'TERM', valeur: 'ignore' }, { t: 2, pid: 1, action: 'kill', cible: 900, signal: 'TERM' }] }, { type: 'issue-signal', pid: 900, signal: 'TERM', attendu: 'termine' })),
  SIG_HERITE_IGNORE: () => diagGoal(goalProc({ depart: depart({ comm: 'sh', shell: true }), programme: [{ t: 1, pid: 900, action: 'lance', commandes: ['worker'], arriere_plan: true }, { t: 2, pid: 1, action: 'kill', cible: 1000, signal: 'INT' }] }, { type: 'issue-signal', pid: 1000, signal: 'INT', attendu: 'termine' })),
  SIG_NON_INTERCEPTABLE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'disposition', signal: 'KILL', valeur: 'gestionnaire' }] }, { type: 'aucune-erreur' })),
  SIG_GESTIONNAIRE_REMIS: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'disposition', signal: 'TERM', valeur: 'gestionnaire' }, { t: 2, pid: 900, action: 'exec', comm: 'autre' }, { t: 3, pid: 1, action: 'kill', cible: 900, signal: 'TERM' }] }, { type: 'issue-signal', pid: 900, signal: 'TERM', attendu: 'gestionnaire' })),
  SIG_GROUPE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1, action: 'kill', cible: 1000, signal: 'TERM' }] }, { type: 'issue-signal', pid: 900, signal: 'TERM', attendu: 'termine' })),
  SIG_SIGHUP_SESSION: () => diagGoal(goalProc({ depart: depart({ pgid: 900, sid: 900, tty: 'pts/0', interactif: true, comm: 'bash' }), programme: [{ t: 1, pid: 900, action: 'lance', commandes: ['job'], arriere_plan: true }], evenements: [{ t: 2, terminal: 'pts/0', touche: 'fermeture' }] }, { type: 'vivant', pid: 1000 })),
  SIG_MASQUE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'masque', bloquer: ['TERM'] }, { t: 2, pid: 1, action: 'kill', cible: 900, signal: 'TERM' }] }, { type: 'issue-signal', pid: 900, signal: 'TERM', attendu: 'termine' })),
  PROC_ETAT_D: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'attente-noyau', jusqua: 5 }] }, { type: 'etat', pid: 900, t: 2, attendu: 'S' })),
  SIG_PID1_NAMESPACE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'unshare-pid' }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 900, action: 'kill', cible: 1000, signal: 'TERM' }] }, { type: 'issue-signal', pid: 1000, signal: 'TERM', attendu: 'termine' })),
  PROC_FORK_LIMITE: () => diagGoal(goalProc({ depart: depart({ utilisateur: 'alice', limites: { nproc: 1 } }), programme: [{ t: 1, pid: 900, action: 'fork' }] }, { type: 'aucune-erreur' })),
  PROC_STATUT_SORTIE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'fork' }, { t: 2, pid: 1000, action: 'exit', code: 1 }, { t: 3, pid: 900, action: 'wait' }] }, { type: 'statut', pid: 1000, attendu: 0 })),
  PROC_ETAT: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'sommeil' }] }, { type: 'etat', pid: 900, t: 2, attendu: 'R' })),
  PROC_SURVIE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'exit' }] }, { type: 'vivant', pid: 900 })),
  PROC_ABSENT: () => diagGoal(goalProc({ depart: depart(), programme: [] }, { type: 'identite', pid: 4242, euid: 0 })),
  PROC_ERREUR: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'wait' }] }, { type: 'aucune-erreur' })),
  PROC_PARENT: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'fork' }] }, { type: 'parent', pid: 1000, t: 2, attendu: 1 })),
  /* ---- 2.3 Descripteurs, redirections et tubes ---- */
  FD_HERITE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'bind', port: 80 }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 900, action: 'close', fd: 3 }] }, { type: 'ressource-liberee', port: 80, t: 4 })),
  FD_CLOEXEC: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'bind', port: 80 }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 1000, action: 'exec', comm: 'aide' }, { t: 4, pid: 900, action: 'close', fd: 3 }] }, { type: 'ressource-liberee', port: 80, t: 5 })),
  FD_EOF_ECRIVAIN: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'pipe' }, { t: 2, pid: 900, action: 'fork' }, { t: 3, pid: 1000, action: 'read', fd: 3, jusqua_eof: true }, { t: 4, pid: 900, action: 'close', fd: 4 }] }, { type: 'eof', pid: 1000, fd: 3, t: 6 })),
  FD_SIGPIPE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'pipe' }, { t: 2, pid: 900, action: 'close', fd: 3 }, { t: 3, pid: 900, action: 'write', fd: 4, octets: 10 }] }, { type: 'sigpipe', pid: 900, attendu: false })),
  REDIR_ORDRE: () => diagGoal(goalShell('ls absent 2>&1 > /srv/t/out', { systeme: systeme([d('/srv/t', '0777')], { arbre: [d('/srv/t', '0777')] }), acteur: { utilisateur: 'alice' } }, { type: 'terminal', vide: true })),
  REDIR_PAR_SHELL: () => diagGoal(goalShell('sudo echo x > /srv/t/root-seul', { systeme: systeme([f('/srv/t/root-seul', '0644')]), acteur: { utilisateur: 'alice' } }, { type: 'fichier-contient', chemin: '/srv/t/root-seul', contient: ['x'] })),
  FD_OFFSET_PARTAGE: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'open', chemin: '/srv/t/log', mode: 'w' }, { t: 1, pid: 900, action: 'open', chemin: '/srv/t/log', mode: 'w' }, { t: 2, pid: 900, action: 'write', fd: 3, texte: 'premier\n' }, { t: 3, pid: 900, action: 'write', fd: 4, texte: 'second\n' }] }, { type: 'fichier-contient', chemin: '/srv/t/log', lignes: ['premier', 'second'] })),
  FD_NOFILE: () => diagGoal(goalProc({ depart: depart({ limites: { nofile: 4 } }), programme: [{ t: 1, pid: 900, action: 'open', chemin: '/srv/t/a' }, { t: 2, pid: 900, action: 'open', chemin: '/srv/t/b' }] }, { type: 'aucune-erreur' })),
  PROC_DESCRIPTEUR: () => diagGoal(goalProc({ depart: depart(), programme: [{ t: 1, pid: 900, action: 'open', chemin: '/srv/t/a' }] }, { type: 'descripteur', pid: 900, fd: 3, t: 2, cible: '/srv/t/b' })),
  REDIR_SYNTAXE: () => evalEx({ id: 'r', type: 'redirections', systeme: systeme([]), objectifs: [{ type: 'terminal', vide: true }] }, { ligne: 'true && false' }),
  SHELL_CONTENU: () => diagGoal(goalShell('echo y > /srv/t/out', { systeme: systeme([d('/srv/t', '0777')], { arbre: [d('/srv/t', '0777')] }), acteur: { utilisateur: 'alice' } }, { type: 'fichier-contient', chemin: '/srv/t/out', contient: ['x'] })),
  SHELL_TERMINAL: () => diagGoal(goalShell('echo x', { systeme: systeme([]) }, { type: 'terminal', vide: true })),
  SHELL_SANS_FIN: () => diagGoal(goalShell('yes | sort', { systeme: systeme([]) }, { type: 'statut', attendu: 0 })),
  /* ---- Calculs, ordres, pannes, exercices ---- */
  CALC_OCTAL: () => champ({ id: 'a', question: 'mode-octal', entree: { symbolique: '-rwsr-x---' } }, '0750'),
  CALC_SYMBOLIQUE: () => champ({ id: 'b', question: 'mode-symbolique', entree: { octal: '0640', type: 'f' } }, '-rw-rw----'),
  CALC_UMASK: () => champ({ id: 'c', question: 'umask-resultat', entree: { demande: '0666', umask: '0033' } }, '0633'),
  CALC_STATUT: () => champ({ id: 'd', question: 'statut-sortie', entree: { fin: { signal: 'SIGKILL' } } }, '9'),
  CALC_FAUX: () => champ({ id: 'e', question: 'signal-numero', entree: { signal: 'SIGTERM' } }, '9'),
  CALC_VIDE: () => champ({ id: 'f', question: 'signal-numero', entree: { signal: 'SIGTERM' } }, ''),
  CALC_SYNTAXE: () => champ({ id: 'g', question: 'mode-octal', entree: { symbolique: '-rw-r--r--' } }, '9x'),
  ORDRE_FAUX: () => evalEx({ id: 'o', type: 'ordre', elements: [{ id: 'b' }, { id: 'a' }], empreintes: { 0: H.core.empreinte('m', 'o', '0', 'a'), 1: H.core.empreinte('m', 'o', '1', 'b') } }, null),
  PANNE_DIAGNOSTIC: () => evalEx({ id: 'p', type: 'panne', machine: { systeme: systeme([]) }, outils: ['df'], diagnostic: { objets: ['/'], causes: ['x'] }, objectifs: [{ type: 'inodes', point: '/', libres_min: 1 }] }, null),
  OBJ_MODIF_INTERDITE: () => evalEx({ id: 'a', type: 'arbre-fs', systeme: systeme([f('/srv/t/n', '0600')]), modifiable: [], objectifs: [{ type: 'acces', acteur: 'alice', op: 'lire', chemin: '/srv/t/n' }] }, { modifications: { '/srv/t/n': { mode: '0644' } } }),
  EX_FORME: () => evalEx({ id: 'x', type: 'inconnu' }, null),
};

test('chaque code du catalogue du cœur a son scénario', () => {
  const coeur = Object.keys(LinuxSim.diag.catalogue).filter((c) => LinuxSim.diag.catalogue[c].sousSysteme === 'coeur');
  const manquants = coeur.filter((c) => !SCENARIOS[c]);
  assert.deepStrictEqual(manquants, []);
});

for (const [code, run] of Object.entries(SCENARIOS)) {
  test(`catalogue : ${code}`, () => {
    const dg = run();
    assert.ok(dg, 'aucun diagnostic produit');
    assert.strictEqual(dg.code, code, `code ${dg.code} (${JSON.stringify(dg.ou)} ; ${dg.constat})`);
    assert.ok(dg.ou && Object.keys(dg.ou).length > 0, 'ou vide');
    assert.ok(dg.type && dg.type !== 'inconnu', 'type du catalogue absent');
    assert.ok(indicesPropres(dg), 'indices non conformes : ' + JSON.stringify(dg.indices));
  });
}

test('les gabarits du catalogue ne contiennent ni mode, ni errno, ni valeur', () => {
  for (const [code, e] of Object.entries(LinuxSim.diag.catalogue)) {
    assert.strictEqual(e.indices.length, 3, code);
    for (const g of e.indices) {
      assert.ok(!/\b0?[0-7]{3,4}\b/.test(g), code + ' : ' + g);
      assert.ok(!/\bE[A-Z]{3,}\b/.test(g), code + ' : ' + g);
      assert.ok(!/\bCAP_[A-Z_]+\b/.test(g), code + ' : ' + g);
    }
    assert.ok(e.type && e.categorie && e.titre, code);
  }
});
