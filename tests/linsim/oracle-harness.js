'use strict';
/* Côté moteur de l'oracle Linux.
 *
 * tools/oracle_linux.py joue chaque scénario dans un clone de la VM de labo (Debian 13, noyau
 * 6.12, systemd 257) et relève des issues discrètes ; ce module construit le même état dans le
 * moteur (theme/sim/linux/engine.js) et rend, sonde par sonde, la même forme canonique (une
 * ligne de texte : « ok », un errno, « etat=Z », « ActiveState=failed Result=exit-code »…).
 * oracle.test.js le réutilise pour rejouer verification/oracle-linux.json sans VM.
 *
 * Lancé directement (`node tests/linsim/oracle-harness.js`), il lit une requête JSON sur
 * l'entrée standard : { action: 'predire', scenario } et écrit [{ id, prediction }].
 *
 * Genres de scénario (champ `genre` du moteur) :
 *   fs          { systeme, acteurs, sondes: [op | nlink] }           opérations enchaînées
 *   proc        { scenario: {depart, programme, evenements}, roles, sondes }   frise
 *   shell       { systeme, acteur, sondes: [ligne] }                  lignes enchaînées
 *   systemd     { def, sondes: [cmd | avancer | show | avant] }       étapes enchaînées
 *   ressources  { defs: {nom: def}, roles, sondes }                   simulation par définition
 */
const LinuxSim = require('../../theme/sim/linux/engine.js');

const FS = LinuxSim.fs;
const M = LinuxSim.mode;

/* ---------- fichiers ---------- */

function acteurDe(moteur, id) {
  const a = (moteur.acteurs || []).find((x) => x.id === id);
  return a || { id, utilisateur: id };
}

function canonOp(op, r) {
  if (!r.ok) return r.errno || 'erreur';
  if (op === 'executer') return 'ok euid=' + r.valeur.euid;
  if (op === 'creer' || op === 'mkdir') return 'ok mode=' + M.octal(r.valeur.mode, 4) + ' gid=' + r.valeur.gid;
  return 'ok';
}

function predictFs(moteur) {
  const sys = FS.construire(moteur.systeme);
  if (sys.erreurs && sys.erreurs.length) throw new Error('système impossible : ' + sys.erreurs.join(' ; '));
  return moteur.sondes.map((s) => {
    if (s.type === 'nlink') {
      const r = FS.operer(sys, FS.credRoot(), 'stat', { chemin: s.chemin, suivre: false });
      return { id: s.id, prediction: r.ok ? 'nlink=' + r.valeur.inode.nlink : r.errno };
    }
    if (s.type === 'proprio') {
      const r = FS.operer(sys, FS.credRoot(), 'stat', { chemin: s.chemin, suivre: false });
      return { id: s.id, prediction: r.ok ? 'proprio=' + r.valeur.inode.uid + ':' + r.valeur.inode.gid : r.errno };
    }
    const cred = FS.cred(sys, acteurDe(moteur, s.acteur));
    const args = Object.assign({}, s.args);
    if (s.op === 'creer' && s.dir) args.type = 'd';
    const r = FS.operer(sys, cred, s.op, args);
    return { id: s.id, prediction: canonOp(s.op, r) };
  });
}

/* ---------- processus ---------- */

function role(roles, pid) {
  if (pid === null || pid === undefined) return 'aucun';
  return (roles && roles[pid]) || String(pid);
}

function etatCanon(x) {
  if (!x || x.etat === 'disparu') return 'disparu';
  if (x.etat === 'R' || x.etat === 'S') return 'vivant';
  return x.etat;
}

function finDe(tr, pid) {
  const f = tr.fins.find((x) => x.pid === pid);
  if (!f) return 'aucune';
  return f.fin.signal ? 'signal:' + f.fin.signal : 'code:' + f.fin.code;
}

function predictProc(moteur) {
  const tr = LinuxSim.proc.simuler(moteur.scenario);
  if (tr.erreurs.some((e) => e.errno === 'EX_ACTION')) throw new Error('action inconnue');
  const P = LinuxSim.proc;
  return moteur.sondes.map((s) => {
    let v;
    switch (s.type) {
      case 'etat': v = 'etat=' + etatCanon(P.a(tr, s.t)[s.pid]); break;
      case 'ppid': { const x = P.a(tr, s.t)[s.pid]; v = 'ppid=' + (x && x.etat !== 'disparu' ? role(moteur.roles, x.ppid) : 'disparu'); break; }
      case 'fin': v = 'fin=' + finDe(tr, s.pid); break;
      case 'statut': { const f = tr.fins.find((x) => x.pid === s.pid); v = 'statut=' + (f ? f.statut : 'aucun'); break; }
      case 'erreur': {
        const e = tr.erreurs.find((x) => x.pid === s.pid && (!s.action || x.action === s.action) && (s.rang === undefined || x.rang === s.rang));
        v = 'erreur=' + (e ? e.errno : 'aucune');
        break;
      }
      case 'fds': {
        const x = P.a(tr, s.t)[s.pid];
        const fds = x && x.fds ? Object.keys(x.fds).map(Number).filter((n) => n >= 3).sort((a, b) => a - b) : [];
        v = 'fds=' + fds.join(',');
        break;
      }
      case 'issue': {
        const sg = tr.signaux.find((x) => x.pid === s.pid && x.signal === s.signal && (s.t === undefined || x.t === s.t));
        v = 'issue=' + (sg ? sg.issue : 'aucune');
        break;
      }
      case 'nspid': { const x = P.a(tr, s.t)[s.pid]; v = 'nspid=' + (x && x.nspid ? x.nspid[s.niveau] : '?'); break; }
      default: throw new Error('sonde proc inconnue : ' + s.type);
    }
    return { id: s.id, prediction: v };
  });
}

/* ---------- shell ---------- */

function contenu(sys, chemin) {
  const r = FS.resoudre(sys, FS.credRoot(), chemin, { suivre: true });
  if (!r.ok) return null;
  return sys.inodes[r.ino].contenu || '';
}

function predictShell(moteur) {
  let sys = FS.construire(moteur.systeme);
  return moteur.sondes.map((s) => {
    const r = LinuxSim.shell.executer(s.ligne, { sys, acteur: moteur.acteur, pipefail: !!s.pipefail });
    sys = r.sys;
    const out = [];
    for (const q of s.quoi) {
      if (q === 'statut') out.push('statut=' + r.statut);
      else if (q === 'pipestatus') out.push('pipestatus=' + r.pipestatus.join(' '));
      else if (q === 'terminal') out.push('terminal=' + JSON.stringify(r.sortieTerminal));
      else if (q.startsWith('fichier:')) {
        const ch = q.slice(8).startsWith('/') ? q.slice(8) : moteur.acteur.cwd + '/' + q.slice(8);
        const c = contenu(sys, ch);
        out.push(q + '=' + (c === null ? 'absent' : JSON.stringify(c)));
      } else throw new Error('quoi inconnu : ' + q);
    }
    return { id: s.id, prediction: out.join('\n') };
  });
}

/* ---------- systemd ---------- */

function predictSystemd(moteur) {
  const SD = LinuxSim.systemd;
  const st = LinuxSim.machine.construire(SD.definitionMachine(moteur.def)).systemd;
  const out = [];
  for (const s of moteur.sondes) {
    switch (s.type) {
      case 'cmd': {
        const r = SD.commande(st, s.ligne);
        if (s.id) out.push({ id: s.id, prediction: 'statut=' + r.statut });
        break;
      }
      case 'avancer': SD.commande(st, 'avancer ' + s.duree); break;
      case 'ecrire': SD.ecrire(st.sys, s.chemin, s.contenu); break;
      case 'show': {
        const p = SD.proprietes(st, s.unite);
        out.push({ id: s.id, prediction: s.props.map((k) => k + '=' + p[k]).join(' ') });
        break;
      }
      case 'avant': {
        const a = SD.proprietes(st, s.a), b = SD.proprietes(st, s.b);
        const pret = +a.ActiveEnterTimestampMonotonic, lance = +b.ExecMainStartTimestampMonotonic;
        out.push({ id: s.id, prediction: 'avant=' + (pret > 0 && lance >= pret ? 'oui' : 'non') });
        break;
      }
      default: throw new Error('sonde systemd inconnue : ' + s.type);
    }
  }
  return out;
}

/* ---------- ressources ---------- */

function ligneCg(S, cg, fichier, cle) {
  const l = LinuxSim.ressources.fichierCg(S, cg, fichier).lignes;
  if (cle === undefined) return +l[0];
  const x = l.find((y) => y.split(' ')[0] === cle);
  return x ? +x.split(' ')[1] : NaN;
}

function predictRessources(moteur) {
  const R = LinuxSim.ressources;
  const cache = {};
  const sim = (nom) => {
    if (!cache[nom]) {
      const S = R.simuler(moteur.defs[nom]);
      cache[nom] = { S, res: R.resume(S) };
    }
    return cache[nom];
  };
  return moteur.sondes.map((s) => {
    const { S, res } = sim(s.def || 'principal');
    const comm = (pid) => { const p = res.processus.find((x) => x.pid === pid); return p ? p.comm : String(pid); };
    let v;
    switch (s.type) {
      case 'victime': {
        const o = res.ooms.filter((x) => !s.cgroup || x.cgroup === s.cgroup)[s.n || 0];
        v = 'victime=' + (o ? comm(o.victime) : 'aucune');
        break;
      }
      case 'portee': {
        const o = res.ooms[0];
        v = 'portee=' + (!o ? 'aucune' : o.portee === 'cgroup' ? 'locale' : 'globale');
        break;
      }
      case 'evenement': {
        const n = ligneCg(S, s.cgroup, s.fichier, s.cle);
        v = s.cle + (s.exact ? '=' + n : (n > 0 ? '>0' : '=0'));
        break;
      }
      case 'survit': {
        const p = res.processus.find((x) => x.pid === s.pid);
        v = comm(s.pid) + '=' + (p && p.vivant ? 'vivant' : 'mort');
        break;
      }
      case 'allocation': {
        const p = res.processus.find((x) => x.pid === s.pid);
        v = 'allocation=' + (p && p.allocation ? (p.allocation.ok ? 'reussit' : 'echoue') : '?');
        break;
      }
      case 'forks': {
        const p = res.processus.find((x) => x.pid === s.pid);
        v = 'taches=' + p.taches + ' echecs=' + (p.forkEchecs > 0 ? 'oui' : 'non');
        break;
      }
      case 'load-monte': {
        /* La charge sur une minute dépasse-t-elle `seuil` au-dessus de la charge de départ ? */
        const l1 = +res.load[0] - +((moteur.defs[s.def || 'principal'].load_initial || [0])[0]);
        v = 'load1>' + s.seuil + '=' + (l1 > s.seuil ? 'oui' : 'non');
        break;
      }
      case 'etat': {
        const p = res.processus.find((x) => x.pid === s.pid);
        v = 'etat=' + (p && p.vivant ? p.etat : 'disparu');
        break;
      }
      default: throw new Error('sonde ressources inconnue : ' + s.type);
    }
    return { id: s.id, prediction: v };
  });
}

function predict(moteur) {
  switch (moteur.genre) {
    case 'fs': return predictFs(moteur);
    case 'proc': return predictProc(moteur);
    case 'shell': return predictShell(moteur);
    case 'systemd': return predictSystemd(moteur);
    case 'ressources': return predictRessources(moteur);
    default: throw new Error('genre inconnu : ' + moteur.genre);
  }
}

module.exports = { predict };

if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { buf += d; });
  process.stdin.on('end', () => {
    const req = JSON.parse(buf);
    if (req.action !== 'predire') throw new Error('action inconnue');
    process.stdout.write(JSON.stringify(predict(req.scenario)));
  });
}
