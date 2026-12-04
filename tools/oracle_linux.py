#!/usr/bin/env python3
"""Oracle Linux de sysbank : le moteur du simulateur Linux face à un vrai système.

Chaque scénario décrit un état dans le format du moteur (theme/sim/linux/engine.js : arbre de
fichiers, frise de processus, ligne de shell, unités systemd, machine de ressources) et une
liste de sondes. Le script joue le scénario dans un clone jetable de la VM de labo
(lab/linux, Debian 13, noyau 6.12, systemd 257), relève des issues discrètes (accès accordé
ou errno, état d'un processus, statut, état d'une unité, victime de l'OOM, bridage…), puis
demande au moteur ce qu'il prédit pour les mêmes sondes (tests/linsim/oracle-harness.js).
Les deux sorties ont la même forme canonique (une ligne par sonde) et se comparent à
l'identique. Le résultat va dans verification/oracle-linux.json ; tests/linsim/oracle.test.js
le rejoue sans VM pour qu'une régression du moteur se voie.

Usage (depuis la racine du dépôt, la référence sb-linux démarrée) :

    python3 tools/oracle_linux.py [--scenarios f01,sd] [--liste] [--garder]

  --scenarios  ne joue que les scénarios dont l'identifiant commence par ces préfixes (les
               autres sont repris du JSON existant) ;
  --liste      affiche les scénarios sans rien lancer ;
  --garder     ne supprime pas le clone à la fin (pour enchaîner plusieurs passes).

Choix du clone : un seul clone, sb-linux-lorc (lab/linux/clone.sh lorc), sert à tous les
scénarios, qui s'y jouent l'un après l'autre. Créer un clone par scénario coûterait une
minute chacun (démarrage, cloud-init) pour plus de quarante scénarios, et occuperait une des
trois places de clone partagées avec les autres agents. La remise à l'état est sûre parce
que chaque scénario n'écrit que sous /srv/lorc/<préfixe du scénario> (f01, sd05…), ne crée
que des unités lorc-*, et que son script commence et finit par le même nettoyage, exécuté
même en cas d'échec (trap EXIT) : unités arrêtées et effacées (reset-failed), fichiers d'unité
retirés puis daemon-reload, périphériques dm et loop détachés, sysctl remis à la valeur lue
au départ, montages sous /srv/lorc démontés, attributs retirés, /srv/lorc vidé (sauf le
programme de sonde). Les scénarios de ressources vident le tampon du noyau (dmesg -C) pour
isoler leurs messages d'OOM. Les deux scénarios qui provoquent un OOM du système entier
passent en dernier. Après chaque scénario, le script vérifie qu'il ne reste ni unité lorc-*,
ni montage, ni fichier sous /srv/lorc (champ `restes` du résumé). Le clone est supprimé à la
fin (lab/linux/drop.sh lorc), sauf --garder.

Formes canoniques : une opération de fichier rend « ok » (avec « euid=N » pour une exécution,
« mode=0644 gid=N » pour une création) ou le nom de l'errno ; un processus « etat=Z »,
« vivant » (R ou S), « disparu », « fin=signal:SIGTERM » ou « fin=code:3 » ; un PID se nomme
par son rôle (init, parent, enfant) puisque les vrais PID diffèrent ; une unité « Propriété=
valeur » dans l'ordre demandé ; une ressource « victime=<comm> », « portee=locale|globale »,
« oom_kill=1 », « nr_throttled>0 ». Seules des issues discrètes se comparent, jamais une
durée ni une taille mesurée. Les mesures du clone qui nourrissent une définition du moteur
(RAM, mémoire déjà engagée, disponible) sont gardées dans `mesures` de chaque scénario.
"""
import datetime
import json
import os
import re
import shlex
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LAB = os.path.join(ROOT, 'lab', 'linux')
HARNESS = os.path.join(ROOT, 'tests', 'linsim', 'oracle-harness.js')
OUT = os.path.join(ROOT, 'verification', 'oracle-linux.json')
NODE = os.environ.get('NODE') or 'node'
PREFIXE = 'lorc'
BASE = '/srv/lorc'

# Comptes de la VM (lab/linux/README.md) : uid, gid principal.
COMPTES = {'root': (0, 0), 'alice': (1001, 1002), 'bob': (1002, 1003)}

# ---------------------------------------------------------------------------
# Programme de sonde copié dans le clone : une opération de fichier, sa réponse canonique.
# ---------------------------------------------------------------------------
SONDE_PY = r'''
import errno, json, os, re, subprocess, sys
def main(op, a):
    if op == 'lire':
        with open(a[0], 'rb') as f: f.read()
    elif op == 'ecrire':
        fl = os.O_WRONLY | os.O_APPEND | (os.O_CREAT if len(a) > 1 and a[1] == 'creer' else 0)
        fd = os.open(a[0], fl, 0o666); os.write(fd, b'x\n'); os.close(fd)
    elif op == 'executer':
        # Le binaire d'essai est une copie de /usr/bin/id : « id -u » donne l'UID effectif ;
        # un script d'essai fait « id -u » lui-même.
        p = subprocess.run([a[0], '-u'], capture_output=True, text=True)
        return 'ok euid=' + p.stdout.strip() if p.returncode == 0 else 'statut=%d' % p.returncode
    elif op == 'interpreter':
        p = subprocess.run(['sh', a[0]], capture_output=True, text=True)
        return 'ok' if p.returncode == 0 else 'statut=%d' % p.returncode
    elif op == 'creer':
        if len(a) > 1 and a[1] == 'd': os.mkdir(a[0], 0o777)
        else: os.close(os.open(a[0], os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o666))
        st = os.stat(a[0]); return 'ok mode=%04o gid=%d' % (st.st_mode & 0o7777, st.st_gid)
    elif op == 'supprimer':
        os.rmdir(a[0]) if len(a) > 1 and a[1] == 'rmdir' else os.unlink(a[0])
    elif op == 'renommer': os.rename(a[0], a[1])
    elif op == 'lien-dur': os.link(a[0], a[1])
    elif op == 'lien-symbolique': os.symlink(a[1], a[0])
    elif op == 'lister': os.listdir(a[0])
    elif op == 'traverser': os.chdir(a[0])
    elif op == 'nlink': return 'nlink=%d' % os.lstat(a[0]).st_nlink
    elif op == 'chmod': os.chmod(a[0], int(a[1], 8))
    elif op == 'chown': os.chown(a[0], int(a[1]), int(a[2]) if len(a) > 2 and a[2] != '' else -1)
    elif op == 'shell':
        # shell <cwd> <pipefail 0|1> <ligne> <quoi…> : la ligne dans bash, stdout et stderr
        # sur le même tube (le « terminal »), $? et PIPESTATUS relevés juste après.
        cwd, pf, ligne, quoi = a[0], a[1] == '1', a[2], a[3:]
        r, w = os.pipe()
        script = ('set -o pipefail\n' if pf else '') + ligne + '\nrc=$? ps="${PIPESTATUS[*]}"\necho "$rc|$ps" >&%d\n' % w
        p = subprocess.run(['bash', '-c', script], cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, pass_fds=(w,))
        os.close(w)
        rc, ps = os.read(r, 4096).decode().strip().split('|')
        # Un shell interactif écrit « bash: f: Permission denied » ; bash -c ajoute « line N: »
        # (le moteur simule le terminal interactif) : seule cette mention est retirée.
        term = re.sub(r'(?m)^bash: line [0-9]+: ', 'bash: ', p.stdout.decode())
        out = []
        for q in quoi:
            if q == 'statut': out.append('statut=' + rc)
            elif q == 'pipestatus': out.append('pipestatus=' + ps)
            elif q == 'terminal': out.append('terminal=' + json.dumps(term, ensure_ascii=False))
            elif q.startswith('fichier:'):
                c = q[8:] if q[8:].startswith('/') else os.path.join(cwd, q[8:])
                try:
                    with open(c) as f: out.append(q + '=' + json.dumps(re.sub(r'(?m)^bash: line [0-9]+: ', 'bash: ', f.read()), ensure_ascii=False))
                except FileNotFoundError: out.append(q + '=absent')
        return '\n'.join(out)
    else: raise SystemExit('op inconnue ' + op)
    return 'ok'
try:
    res = main(sys.argv[1], sys.argv[2:])
except OSError as e:
    res = errno.errorcode.get(e.errno, str(e.errno))
print(json.dumps(res, ensure_ascii=False))
'''

# ---------------------------------------------------------------------------
# Exécution dans le clone
# ---------------------------------------------------------------------------
def x_sh(cmd, inp=None, timeout=600):
    p = subprocess.run([os.path.join(LAB, 'x.sh'), '--vm', PREFIXE, '--', cmd], input=inp,
                       capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr


def vm_script(script, timeout=600):
    """Lance un script bash en root dans le clone ; renvoie (code, sortie, erreurs)."""
    return x_sh('sudo bash -s', inp=script, timeout=timeout)


def releves(out):
    """Lignes « @@id valeur » ; une valeur entre guillemets est une chaîne JSON."""
    res = {}
    for line in out.split('\n'):
        if not line.startswith('@@'):
            continue
        k, _, v = line[2:].partition(' ')
        v = v.strip()
        if v.startswith('"'):
            v = json.loads(v)
        res[k] = v
    return res


def harness(moteur):
    p = subprocess.run([NODE, HARNESS], input=json.dumps({'action': 'predire', 'scenario': moteur}),
                       capture_output=True, text=True, timeout=300)
    if p.returncode != 0:
        raise RuntimeError('moteur : ' + p.stderr)
    return json.loads(p.stdout)


q = shlex.quote


def en_secondes(d):
    d = str(d).strip()
    m = re.fullmatch(r'([0-9.]+)\s*(ms|s|min)?', d)
    if not m:
        raise ValueError('durée illisible : ' + d)
    v = float(m.group(1))
    return v / 1000 if m.group(2) == 'ms' else v * 60 if m.group(2) == 'min' else v


# ---------------------------------------------------------------------------
# Construction d'un arbre de fichiers du moteur dans le clone (genres fs et shell)
# ---------------------------------------------------------------------------
def a_un_x(mode):
    return int(mode, 8) & 0o111 != 0


def construire_fs(systeme):
    """Lignes bash qui construisent `systeme` (format §3 d'ENGINE.md) dans le clone.

    Montages tmpfs d'abord, en rw, peuplés, puis remontés avec leurs options finales (un
    montage ro se peuple avant d'être mis en lecture seule). Un fichier exécutable sans
    `interpreteur` est un binaire : une copie de /usr/bin/id. Un fichier avec `interpreteur`
    est un script qui fait « id -u ». chown avant chmod (chown retire setuid), setfacl après
    chmod (le masque est recalculé), chattr en dernier.
    """
    L = []
    mts = [m for m in systeme.get('montages', []) if m['point'] != '/']
    for m in mts:
        o = ['rw', 'mode=1777']
        if m.get('taille'):
            o.append('size=' + m['taille'])
        if m.get('inodes'):
            o.append('nr_inodes=%d' % m['inodes'])
        L.append('mkdir -p %s && mount -t tmpfs -o %s lorc %s && MONTAGES="%s $MONTAGES"'
                 % (q(m['point']), ','.join(o), q(m['point']), m['point']))
    attributs = []
    for e in systeme.get('arbre', []):
        c, t = e['chemin'], e.get('type', 'f')
        prop = '%s:%s' % (e.get('proprio', 'root'), e.get('groupe', 'root'))
        L.append('mkdir -p %s' % q(os.path.dirname(c)))
        if e.get('lien_dur'):
            L.append('ln %s %s' % (q(e['lien_dur']), q(c)))
            continue
        if t == 'd':
            L.append('mkdir -p %s' % q(c))
        elif t == 'l':
            L.append('ln -s %s %s && chown -h %s %s' % (q(e['cible']), q(c), prop, q(c)))
            continue
        elif e.get('interpreteur'):
            L.append('printf %s > %s' % (q('#!%s\nid -u\n' % e['interpreteur']), q(c)))
        elif a_un_x(e.get('mode', '0644')):
            L.append('cp /usr/bin/id %s' % q(c))
        else:
            L.append('printf %%s %s > %s' % (q(e.get('contenu', '')), q(c)))
        L.append('chown %s %s' % (prop, q(c)))
        L.append('chmod %s %s' % (e.get('mode', '0755' if t == 'd' else '0644'), q(c)))
        for a in e.get('acl', []):
            L.append('setfacl -m %s %s' % (q(a), q(c)))
        for a in e.get('attributs', []):
            attributs.append('chattr +%s %s' % (a, q(c)))
    L += attributs
    for m in mts:
        opts = [o for o in m.get('options', ['rw'])]
        if opts != ['rw']:
            L.append('mount -o remount,%s %s' % (','.join(opts), q(m['point'])))
    return L


def lancer_comme(acteur, cmd):
    """Commande bash lancée sous l'identité d'un acteur du moteur (utilisateur, umask, userns)."""
    u = acteur.get('utilisateur', 'root')
    pre = 'umask %s; ' % acteur['umask'] if acteur.get('umask') else ''
    ns = acteur.get('userns')
    if ns is not None:
        # uid_map « 0 <uid> 1 » : unshare -r (root du namespace = l'utilisateur) ; vide : -U seul.
        cmd = ('unshare -r ' if ns.get('uid_map') else 'unshare -U ') + cmd
    if u == 'root':
        return 'bash -c %s' % q(pre + cmd)
    return 'sudo -u %s bash -c %s' % (u, q(pre + cmd))


def vm_fs(moteur):
    acteurs = {a['id']: a for a in moteur.get('acteurs', [])}
    L = construire_fs(moteur['systeme'])
    P = 'python3 %s/sonde.py' % BASE
    for s in moteur['sondes']:
        if s['type'] == 'nlink':
            L.append('echo "@@%s $(%s nlink %s)"' % (s['id'], P, q(s['chemin'])))
            continue
        if s['type'] == 'proprio':
            L.append('echo "@@%s $(stat -c proprio=%%u:%%g %s)"' % (s['id'], q(s['chemin'])))
            continue
        a = s.get('args', {})
        op = s['op']
        argv = [a.get('chemin', '')]
        if op in ('renommer', 'lien-dur'):
            argv.append(a['vers'])
        elif op == 'lien-symbolique':
            argv = [a['vers'], a['cible']]
        elif op == 'ecrire' and a.get('creer'):
            argv.append('creer')
        elif op == 'creer' and s.get('dir'):
            argv.append('d')
        elif op == 'supprimer' and a.get('rmdir'):
            argv.append('rmdir')
        elif op == 'chmod':
            argv.append(a['mode'])
        elif op == 'chown':
            argv += [str(a.get('proprio', '')), str(a.get('groupe', ''))]
        cmd = '%s %s %s' % (P, op, ' '.join(q(x) for x in argv))
        acteur = acteurs.get(s['acteur'], {'utilisateur': s['acteur']})
        L.append('echo "@@%s $(%s)"' % (s['id'], lancer_comme(acteur, cmd)))
    return '\n'.join(L)


def vm_shell(moteur):
    L = construire_fs(moteur['systeme'])
    act = moteur['acteur']
    for s in moteur['sondes']:
        cmd = 'python3 %s/sonde.py shell %s %s %s %s' % (BASE, q(act['cwd']), '1' if s.get('pipefail') else '0',
                                                        q(s['ligne']), ' '.join(q(x) for x in s['quoi']))
        L.append('echo "@@%s $(%s)"' % (s['id'], lancer_comme(act, cmd)))
    return '\n'.join(L)


# ---------------------------------------------------------------------------
# systemd : fichiers d'unité et programmes du moteur rejoués tels quels
# ---------------------------------------------------------------------------
PROGRAMME_PY = r'''#!/usr/bin/python3
# Programme d'essai : se comporte comme la description du moteur (ENGINE.md §18.1).
import json, os, socket, sys, time
B = json.loads(%s)
def notifier():
    s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    a = os.environ['NOTIFY_SOCKET']
    s.connect('\0' + a[1:] if a.startswith('@') else a); s.send(b'READY=1'); s.close()
if B.get('pret_apres'): time.sleep(B['pret_apres'])
if B.get('notify'): notifier()
if 'sort' in B:
    time.sleep(B['sort'].get('apres', 0)); sys.exit(B['sort'].get('code', 0))
if 'duree' in B:
    time.sleep(B['duree']); sys.exit(0)
if B.get('socket'):
    srv = socket.socket(fileno=3)
    while True:
        c, _ = srv.accept(); c.close()
while True: time.sleep(3600)
'''


def vm_systemd(moteur):
    d = moteur['def']
    L = []
    for chemin, texte in d.get('fichiers', {}).items():
        L.append('mkdir -p %s && printf %%s %s > %s && FICHIERS="%s $FICHIERS"'
                 % (q(os.path.dirname(chemin)), q(texte), q(chemin), chemin))
        if '.d/' in chemin:
            L.append('DOSSIERS="%s $DOSSIERS"' % os.path.dirname(chemin))
    for chemin, b in d.get('programmes', {}).items():
        if b.get('existe') is False:
            continue
        bb = dict(b)
        for k in ('pret_apres', 'duree'):
            if k in bb:
                bb[k] = en_secondes(bb[k])
        if 'sort' in bb and 'apres' in bb['sort']:
            bb['sort'] = dict(bb['sort'], apres=en_secondes(bb['sort']['apres']))
        L.append('mkdir -p %s && printf %%s %s > %s && chmod 0755 %s'
                 % (q(os.path.dirname(chemin)), q(PROGRAMME_PY % repr(json.dumps(bb))), q(chemin), q(chemin)))
    L.append('systemctl daemon-reload')
    for s in moteur['sondes']:
        t = s['type']
        if t == 'cmd':
            ligne = s['ligne']
            if ligne.startswith('connexion '):
                port = ligne.split()[1]
                c = ('python3 -c %s' % q('import socket,time; s=socket.create_connection(("127.0.0.1",%s)); time.sleep(0.5); s.close()' % port))
            else:
                c = 'timeout 120 ' + ligne
            L.append('%s >/dev/null 2>&1; st=$?' % c)
            if s.get('id'):
                L.append('echo "@@%s statut=$st"' % s['id'])
        elif t == 'avancer':
            L.append('sleep %s' % en_secondes(s['duree']))
        elif t == 'ecrire':
            L.append('printf %%s %s > %s' % (q(s['contenu']), q(s['chemin'])))
        elif t == 'show':
            parts = ' '.join('%s=$(systemctl show -p %s --value %s)' % (p, p, q(s['unite'])) for p in s['props'])
            L.append('echo "@@%s %s"' % (s['id'], parts))
        elif t == 'avant':
            L.append('a=$(systemctl show -p ActiveEnterTimestampMonotonic --value %s); '
                     'b=$(systemctl show -p ExecMainStartTimestampMonotonic --value %s); '
                     'if [ "$a" -gt 0 ] && [ "$b" -ge "$a" ]; then v=oui; else v=non; fi; echo "@@%s avant=$v"'
                     % (q(s['a']), q(s['b']), s['id']))
    return '\n'.join(L)


# ---------------------------------------------------------------------------
# Préambule et nettoyage communs à tous les scénarios
# ---------------------------------------------------------------------------
def enveloppe(sc, corps):
    rep = '%s/%s' % (BASE, sc['id'].split('-')[0])
    return r'''set -u
export LC_ALL=C
REP=%(rep)s
MONTAGES=""; FICHIERS=""; DOSSIERS=""; LOOPS=""; DMS=""
SYSCTL0=""
nettoie() {
  systemctl stop 'lorc-*' >/dev/null 2>&1
  systemctl reset-failed 'lorc-*' >/dev/null 2>&1
  for f in $FICHIERS; do rm -f "$f"; done
  for d in $DOSSIERS; do rmdir "$d" 2>/dev/null; done
  systemctl daemon-reload
  for d in $DMS; do dmsetup resume "$d" 2>/dev/null; sleep 1; dmsetup remove "$d" 2>/dev/null; done
  for l in $LOOPS; do losetup -d "$l" 2>/dev/null; done
  for kv in $SYSCTL0; do sysctl -q -w "$kv"; done
  # Tout ce qui est sous /srv/lorc, sauf le programme de sonde : montages, attributs, fichiers.
  for m in $(findmnt -rn -o TARGET | grep '^/srv/lorc/' | sort -r); do umount -l "$m" 2>/dev/null; done
  chattr -R -i /srv/lorc 2>/dev/null
  find /srv/lorc -mindepth 1 -maxdepth 1 ! -name sonde.py -exec rm -rf {} +
}
nettoie >/dev/null 2>&1
trap nettoie EXIT
rm -rf "$REP"; mkdir -p "$REP"
%(corps)s
''' % {'rep': rep, 'corps': corps}


CONTROLE = r'''
u=$(systemctl list-units --all --plain --no-legend 'lorc-*' | wc -l)
m=$(findmnt -rn -o TARGET | grep -c '^/srv/lorc' || true)
f=$(ls -A /srv/lorc | grep -vc '^sonde.py$' || true)
echo "@@controle unites=$u montages=$m fichiers=$f"
'''


# ---------------------------------------------------------------------------
# Scénarios
# ---------------------------------------------------------------------------
def d(chemin, mode, proprio='root', groupe='root', **kw):
    return dict(chemin=chemin, type='d', mode=mode, proprio=proprio, groupe=groupe, **kw)


def f(chemin, mode, proprio='root', groupe='root', **kw):
    return dict(chemin=chemin, type='f', mode=mode, proprio=proprio, groupe=groupe, **kw)


def op(id_, acteur, nom, **args):
    dir_ = args.pop('dir', False)
    s = dict(id=id_, type='op', acteur=acteur, op=nom, args=args)
    if dir_:
        s['dir'] = True
    return s


def sc_fs(id_, titre, famille, arbre, sondes, montages=None, acteurs=None):
    b = BASE + '/' + id_
    systeme = {'arbre': [d(b, '0755')] + arbre}
    if montages:
        systeme['montages'] = [{'point': '/', 'fs': 'ext4', 'options': ['rw']}] + montages
    return {'id': id_, 'titre': titre, 'famille': famille,
            'moteur': {'genre': 'fs', 'systeme': systeme, 'acteurs': acteurs or [], 'sondes': sondes}}


def scenarios_fs():
    S = []
    b = BASE + '/f01'
    S.append(sc_fs('f01-traversee', 'Droit x sur chaque répertoire du chemin, avant la recherche du nom', 'fichiers', [
        d(b + '/p', '0700'), f(b + '/p/n', '0644'), d(b + '/q', '0711'), f(b + '/q/n', '0644'),
    ], [
        op('alice-lit-p-n', 'alice', 'lire', chemin=b + '/p/n'),
        op('alice-lit-p-absent', 'alice', 'lire', chemin=b + '/p/absent'),
        op('root-lit-p-n', 'root', 'lire', chemin=b + '/p/n'),
        op('alice-lit-q-n', 'alice', 'lire', chemin=b + '/q/n'),
        op('alice-liste-q', 'alice', 'lister', chemin=b + '/q'),
        op('alice-lit-q-absent', 'alice', 'lire', chemin=b + '/q/absent'),
        op('alice-lit-sous-fichier', 'alice', 'lire', chemin=b + '/q/n/x'),
    ]))
    b = BASE + '/f02'
    S.append(sc_fs('f02-classe', 'Une seule classe s\'applique : propriétaire, puis groupe, puis autres', 'fichiers', [
        f(b + '/n1', '0064', 'alice', 'dev'), f(b + '/n2', '0604', 'alice', 'dev'), f(b + '/n3', '0604', 'root', 'dev'),
    ], [
        op('alice-lit-0064', 'alice', 'lire', chemin=b + '/n1'),
        op('bob-lit-0064', 'bob', 'lire', chemin=b + '/n1'),
        op('alice-lit-0604', 'alice', 'lire', chemin=b + '/n2'),
        op('alice-dev-lit-0604', 'alice', 'lire', chemin=b + '/n3'),
        op('bob-lit-0604', 'bob', 'lire', chemin=b + '/n3'),
        op('bob-ecrit-0604', 'bob', 'ecrire', chemin=b + '/n3'),
    ]))
    b = BASE + '/f03'
    S.append(sc_fs('f03-umask-setgid', 'umask comme masque, groupe et bit hérités d\'un répertoire setgid', 'fichiers', [
        d(b + '/w', '0777'), d(b + '/g', '2777', 'root', 'dev'),
    ], [
        op('umask033-fichier', 'a033', 'creer', chemin=b + '/w/f1'),
        op('umask027-repertoire', 'a027', 'creer', chemin=b + '/w/d1', dir=True),
        op('umask077-fichier', 'a077', 'creer', chemin=b + '/w/f2'),
        op('setgid-fichier', 'a022', 'creer', chemin=b + '/g/f'),
        op('setgid-repertoire', 'a022', 'creer', chemin=b + '/g/d', dir=True),
        op('setgid-bob-hors-groupe', 'b022', 'creer', chemin=b + '/g/f3'),
    ], acteurs=[
        {'id': 'a033', 'utilisateur': 'alice', 'umask': '033'}, {'id': 'a027', 'utilisateur': 'alice', 'umask': '027'},
        {'id': 'a077', 'utilisateur': 'alice', 'umask': '077'}, {'id': 'a022', 'utilisateur': 'alice', 'umask': '022'},
        {'id': 'b022', 'utilisateur': 'bob', 'umask': '022'},
    ]))
    b = BASE + '/f04'
    S.append(sc_fs('f04-sticky-parent', 'Supprimer : w et x sur le parent ; sticky réservé aux propriétaires', 'fichiers', [
        d(b + '/t', '1777'), f(b + '/t/b', '0666', 'bob', 'bob'), f(b + '/t/a', '0644', 'alice', 'alice'),
        d(b + '/nw', '0755'), f(b + '/nw/f', '0666', 'alice', 'alice'), d(b + '/w', '0777'), f(b + '/w/ro', '0444'),
    ], [
        op('alice-supprime-sticky-bob', 'alice', 'supprimer', chemin=b + '/t/b'),
        op('alice-renomme-sticky-bob', 'alice', 'renommer', chemin=b + '/t/b', vers=b + '/t/c'),
        op('alice-supprime-sticky-sien', 'alice', 'supprimer', chemin=b + '/t/a'),
        op('bob-supprime-sticky-sien', 'bob', 'supprimer', chemin=b + '/t/b'),
        op('alice-supprime-parent-0755', 'alice', 'supprimer', chemin=b + '/nw/f'),
        op('alice-supprime-0444-parent-0777', 'alice', 'supprimer', chemin=b + '/w/ro'),
    ]))
    b = BASE + '/f05'
    S.append(sc_fs('f05-setuid', 'setuid appliqué sur un binaire, ignoré sur un script et sous nosuid', 'identites', [
        f(b + '/myid', '4755'), f(b + '/sc', '4755', interpreteur='/bin/sh'), f(b + '/prive', '0744'),
        f(b + '/m/myid', '4755'),
    ], [
        op('alice-binaire-setuid', 'alice', 'executer', chemin=b + '/myid'),
        op('bob-binaire-setuid', 'bob', 'executer', chemin=b + '/myid'),
        op('alice-script-setuid', 'alice', 'executer', chemin=b + '/sc'),
        op('alice-binaire-nosuid', 'alice', 'executer', chemin=b + '/m/myid'),
        op('alice-binaire-0744', 'alice', 'executer', chemin=b + '/prive'),
        op('root-binaire-setuid', 'root', 'executer', chemin=b + '/myid'),
    ], montages=[{'point': b + '/m', 'fs': 'tmpfs', 'options': ['rw', 'nosuid']}]))
    b = BASE + '/f06'
    S.append(sc_fs('f06-liens', 'Liens durs et compteur, lien symbolique pendant, boucle, lien dur vers un répertoire', 'fichiers', [
        d(b + '/d', '0777'), f(b + '/d/a', '0644', 'alice', 'alice'),
    ], [
        op('lien-dur-b', 'root', 'lien-dur', chemin=b + '/d/a', vers=b + '/d/b'),
        {'id': 'nlink-apres-b', 'type': 'nlink', 'chemin': b + '/d/a'},
        op('lien-dur-c', 'root', 'lien-dur', chemin=b + '/d/a', vers=b + '/d/c'),
        op('lien-symbolique-s', 'root', 'lien-symbolique', vers=b + '/d/s', cible='a'),
        {'id': 'nlink-apres-c-et-s', 'type': 'nlink', 'chemin': b + '/d/a'},
        op('supprime-b', 'root', 'supprimer', chemin=b + '/d/b'),
        {'id': 'nlink-apres-rm-b', 'type': 'nlink', 'chemin': b + '/d/c'},
        op('lit-par-s', 'alice', 'lire', chemin=b + '/d/s'),
        op('supprime-a', 'root', 'supprimer', chemin=b + '/d/a'),
        op('lit-s-pendant', 'alice', 'lire', chemin=b + '/d/s'),
        {'id': 'nlink-c-seul', 'type': 'nlink', 'chemin': b + '/d/c'},
        op('boucle-x', 'root', 'lien-symbolique', vers=b + '/d/x', cible='y'),
        op('boucle-y', 'root', 'lien-symbolique', vers=b + '/d/y', cible='x'),
        op('lit-boucle', 'alice', 'lire', chemin=b + '/d/x'),
        op('lien-dur-repertoire', 'root', 'lien-dur', chemin=b + '/d', vers=b + '/d2'),
    ]))
    b = BASE + '/f07'
    S.append(sc_fs('f07-liens-fs', 'Lien dur entre deux systèmes de fichiers, protected_hardlinks', 'fichiers', [
        f(b + '/n', '0644', 'alice', 'alice'), d(b + '/t', '1777'), f(b + '/t/a', '0600', 'alice', 'alice'),
    ], [
        op('lien-dur-inter-fs', 'root', 'lien-dur', chemin=b + '/n', vers=b + '/m/n'),
        op('bob-lien-dur-fichier-alice', 'bob', 'lien-dur', chemin=b + '/t/a', vers=b + '/t/b'),
        op('alice-lien-dur-son-fichier', 'alice', 'lien-dur', chemin=b + '/t/a', vers=b + '/t/a2'),
        op('lien-symbolique-inter-fs', 'root', 'lien-symbolique', vers=b + '/m/s', cible=b + '/n'),
    ], montages=[{'point': b + '/m', 'fs': 'tmpfs', 'options': ['rw']}]))
    b = BASE + '/f08'
    S.append(sc_fs('f08-montages', 'noexec, lecture seule et attribut immuable passent avant les droits', 'fichiers', [
        f(b + '/x/deploy.sh', '0755', interpreteur='/bin/sh'), f(b + '/ro/f', '0666'), f(b + '/i', '0644', attributs=['i']),
    ], [
        op('alice-execute-noexec', 'alice', 'executer', chemin=b + '/x/deploy.sh'),
        op('alice-sh-script-noexec', 'alice', 'interpreter', chemin=b + '/x/deploy.sh'),
        op('alice-ecrit-ro', 'alice', 'ecrire', chemin=b + '/ro/f'),
        op('root-ecrit-ro', 'root', 'ecrire', chemin=b + '/ro/f'),
        op('root-cree-ro', 'root', 'creer', chemin=b + '/ro/g'),
        op('root-supprime-immuable', 'root', 'supprimer', chemin=b + '/i'),
        op('root-ecrit-immuable', 'root', 'ecrire', chemin=b + '/i'),
        op('alice-lit-immuable', 'alice', 'lire', chemin=b + '/i'),
    ], montages=[{'point': b + '/x', 'fs': 'tmpfs', 'options': ['rw', 'noexec']},
                 {'point': b + '/ro', 'fs': 'tmpfs', 'options': ['ro']}]))
    b = BASE + '/f09'
    S.append(sc_fs('f09-inodes', 'Inodes épuisés : ENOSPC alors qu\'il reste de la place', 'fichiers', [],
                   [op('cree-f%d' % i, 'root', 'creer', chemin=b + '/m/f%d' % i) for i in range(1, 10)],
                   montages=[{'point': b + '/m', 'fs': 'tmpfs', 'options': ['rw'], 'inodes': 8, 'taille': '1M'}]))
    b = BASE + '/f10'
    S.append(sc_fs('f10-acl', 'ACL : entrée nommée limitée par le masque, chmod du groupe change le masque', 'fichiers', [
        f(b + '/acl', '0640', 'alice', 'dev', acl=['user:bob:rw-']),
    ], [
        op('bob-ecrit-acl', 'bob', 'ecrire', chemin=b + '/acl'),
        op('alice-chmod-0640', 'alice', 'chmod', chemin=b + '/acl', mode='0640'),
        op('bob-ecrit-apres-chmod', 'bob', 'ecrire', chemin=b + '/acl'),
        op('bob-lit-apres-chmod', 'bob', 'lire', chemin=b + '/acl'),
        op('alice-chmod-0660', 'alice', 'chmod', chemin=b + '/acl', mode='0660'),
        op('bob-ecrit-apres-0660', 'bob', 'ecrire', chemin=b + '/acl'),
    ]))
    b = BASE + '/f11'
    S.append(sc_fs('f11-root-capabilities', 'root : CAP_DAC_OVERRIDE lit et écrit tout, n\'exécute que si un bit x existe', 'identites', [
        f(b + '/zero', '0000'), f(b + '/nox', '0644'), f(b + '/unx', '0700', 'alice', 'alice'),
    ], [
        op('root-lit-0000', 'root', 'lire', chemin=b + '/zero'),
        op('root-ecrit-0000', 'root', 'ecrire', chemin=b + '/zero'),
        op('root-execute-0644', 'root', 'executer', chemin=b + '/nox'),
        op('root-execute-0700-alice', 'root', 'executer', chemin=b + '/unx'),
        op('alice-lit-0000', 'alice', 'lire', chemin=b + '/zero'),
    ]))
    b = BASE + '/n01'
    S.append(sc_fs('n01-userns', 'User namespace sans privilège : correspondance d\'UID, chown, droits de l\'hôte', 'namespaces', [
        d(b + '/a', '0755', 'alice', 'alice'), f(b + '/a/f', '0644'),
    ], [
        op('ns-root-cree', 'ur', 'ecrire', chemin=b + '/a/g', creer=True),
        {'id': 'proprio-vu-de-l-hote', 'type': 'proprio', 'chemin': b + '/a/g'},
        op('ns-root-chown-vers-soi', 'ur', 'chown', chemin=b + '/a/g', proprio='0', groupe='0'),
        op('ns-root-chown-non-projete', 'ur', 'chown', chemin=b + '/a/g', proprio='5'),
        op('ns-root-ecrit-fichier-root', 'ur', 'ecrire', chemin=b + '/a/f'),
        op('ns-root-lit-fichier-root', 'ur', 'lire', chemin=b + '/a/f'),
        op('ns-sans-map-ecrit', 'un', 'ecrire', chemin=b + '/a/h', creer=True),
        {'id': 'proprio-sans-map-vu-de-l-hote', 'type': 'proprio', 'chemin': b + '/a/h'},
    ], acteurs=[
        {'id': 'ur', 'utilisateur': 'alice', 'userns': {'uid_map': ['0 1001 1'], 'gid_map': ['0 1002 1']}},
        {'id': 'un', 'utilisateur': 'alice', 'userns': {'uid_map': [], 'gid_map': []}},
    ]))
    return S


def scenarios_shell():
    b = BASE + '/sh1'
    systeme = {'arbre': [d(b, '0777'), f(b + '/root-seul', '0644')]}
    act = {'id': 'alice', 'utilisateur': 'alice', 'cwd': b}
    S = [{'id': 'sh1-sigpipe-redirections', 'titre': 'SIGPIPE et code 141, pipefail, ordre des redirections', 'famille': 'shell',
          'moteur': {'genre': 'shell', 'systeme': systeme, 'acteur': act, 'sondes': [
              {'id': 'yes-head', 'ligne': 'yes | head -n 1', 'quoi': ['statut', 'pipestatus', 'terminal']},
              {'id': 'yes-head-pipefail', 'ligne': 'yes | head -n 1', 'pipefail': True, 'quoi': ['statut', 'pipestatus']},
              {'id': 'printf-head', 'ligne': 'printf "a\\nb\\n" | head -n 1', 'quoi': ['statut', 'pipestatus', 'terminal']},
              {'id': 'false-true-pipefail', 'ligne': 'false | true', 'pipefail': True, 'quoi': ['statut', 'pipestatus']},
              {'id': 'false-true', 'ligne': 'false | true', 'quoi': ['statut', 'pipestatus']},
              {'id': 'stdout-puis-dup', 'ligne': 'ls absent > out 2>&1', 'quoi': ['statut', 'terminal', 'fichier:out']},
              {'id': 'dup-puis-stdout', 'ligne': 'ls absent 2>&1 > out2', 'quoi': ['statut', 'terminal', 'fichier:out2']},
              {'id': 'redir-refusee-stderr-avant', 'ligne': 'echo x 2>e1 > root-seul', 'quoi': ['statut', 'terminal', 'fichier:e1']},
              {'id': 'grep-sans-correspondance', 'ligne': 'echo a | grep b', 'quoi': ['statut', 'pipestatus']},
              {'id': 'ajout', 'ligne': 'echo a >> journal', 'quoi': ['statut']},
              {'id': 'ajout-2', 'ligne': 'echo b >> journal', 'quoi': ['fichier:journal']},
              {'id': 'ecrase', 'ligne': 'echo c > journal', 'quoi': ['fichier:journal']},
              {'id': 'commande-inconnue', 'ligne': 'nexistepas', 'quoi': ['statut']},
          ]}}]
    return S


# --- Processus : frise du moteur, programme Python équivalent dans le clone ---------------
def dep(*procs, pid_base=1000):
    return {'pid_base': pid_base, 'processus': [{'pid': 1, 'comm': 'systemd', 'recolte': True}] + list(procs)}


PY_COMMUN = r'''
import ctypes, os, signal, socket, sys, time
def etat(pid):
    try:
        with open('/proc/%d/stat' % pid) as f: s = f.read()
    except FileNotFoundError: return 'disparu'
    e = s.rsplit(')', 1)[1].split()[0]
    return 'vivant' if e in 'RS' else e
def ppid(pid):
    with open('/proc/%d/stat' % pid) as f: return int(f.read().rsplit(')', 1)[1].split()[1])
def fin(st):
    if os.WIFSIGNALED(st): return 'signal:' + signal.Signals(os.WTERMSIG(st)).name
    return 'code:%d' % os.WEXITSTATUS(st)
def out(k, v): print('@@%s %s' % (k, v), flush=True)
'''


def sc_proc(id_, titre, famille, scenario, roles, sondes, vm):
    return {'id': id_, 'titre': titre, 'famille': famille,
            'moteur': {'genre': 'proc', 'scenario': scenario, 'roles': roles, 'sondes': sondes},
            'vm': 'cat > "$REP/p.py" <<\'PYEOF\'\n' + PY_COMMUN + vm + '\nPYEOF\npython3 "$REP/p.py"'}


def scenarios_proc():
    S = []
    S.append(sc_proc('p01-zombie', 'Enfant terminé : zombie jusqu\'au wait du parent, statut récolté', 'processus',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'fork'}, {'t': 2, 'pid': 1000, 'action': 'exit', 'code': 3},
                       {'t': 4, 'pid': 900, 'action': 'wait'}]},
        {'900': 'parent', '1': 'init'},
        [{'id': 'etat-avant-wait', 'type': 'etat', 'pid': 1000, 't': 3},
         {'id': 'etat-apres-wait', 'type': 'etat', 'pid': 1000, 't': 5},
         {'id': 'statut-recolte', 'type': 'fin', 'pid': 1000}],
        r'''
p = os.fork()
if p == 0: os._exit(3)
time.sleep(0.5); out('etat-avant-wait', 'etat=' + etat(p))
_, st = os.waitpid(p, 0); out('etat-apres-wait', 'etat=' + etat(p)); out('statut-recolte', 'fin=' + fin(st))
'''))
    S.append(sc_proc('p02-orphelin', 'Orphelin réadopté par PID 1', 'processus',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'fork'}, {'t': 2, 'pid': 1000, 'action': 'fork'},
                       {'t': 3, 'pid': 1000, 'action': 'exit', 'code': 0}, {'t': 4, 'pid': 900, 'action': 'wait'}]},
        {'900': 'parent', '1': 'init', '1000': 'enfant'},
        [{'id': 'ppid-petit-enfant-avant', 'type': 'ppid', 'pid': 1001, 't': 2},
         {'id': 'ppid-petit-enfant-apres', 'type': 'ppid', 'pid': 1001, 't': 5},
         {'id': 'enfant-recolte', 'type': 'etat', 'pid': 1000, 't': 5}],
        r'''
r, w = os.pipe()
p = os.fork()
if p == 0:
    q = os.fork()
    if q == 0:
        os.close(r); time.sleep(0.3); a = ppid(os.getpid())
        time.sleep(1.0); b = ppid(os.getpid())
        os.write(w, ('%d %d %d\n' % (a, b, os.getppid())).encode()); os._exit(0)
    time.sleep(0.8); os._exit(0)
os.close(w); time.sleep(1.2); os.waitpid(p, 0)
a, b, _ = map(int, os.read(r, 100).split())
nom = lambda x: 'init' if x == 1 else 'enfant' if x == p else 'parent' if x == os.getpid() else str(x)
out('ppid-petit-enfant-avant', 'ppid=' + nom(a)); out('ppid-petit-enfant-apres', 'ppid=' + nom(b))
out('enfant-recolte', 'etat=' + etat(p))
'''))
    S.append(sc_proc('p03-subreaper', 'Orphelin réadopté par le subreaper le plus proche (prctl)', 'processus',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'subreaper'}, {'t': 1, 'pid': 900, 'action': 'fork'},
                       {'t': 2, 'pid': 1000, 'action': 'fork'}, {'t': 3, 'pid': 1000, 'action': 'exit', 'code': 0}]},
        {'900': 'parent', '1': 'init', '1000': 'enfant'},
        [{'id': 'ppid-petit-enfant', 'type': 'ppid', 'pid': 1001, 't': 5},
         {'id': 'enfant-zombie-chez-parent', 'type': 'etat', 'pid': 1000, 't': 5}],
        r'''
ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0)   # PR_SET_CHILD_SUBREAPER
r, w = os.pipe()
p = os.fork()
if p == 0:
    q = os.fork()
    if q == 0:
        os.close(r); time.sleep(1.0); os.write(w, b'%d\n' % ppid(os.getpid())); time.sleep(5); os._exit(0)
    os._exit(0)
os.close(w); time.sleep(0.5)
a = int(os.read(r, 100))
out('ppid-petit-enfant', 'ppid=' + ('parent' if a == os.getpid() else 'init' if a == 1 else str(a)))
out('enfant-zombie-chez-parent', 'etat=' + etat(p))
'''))
    S.append(sc_proc('p04-sigchld-ignore', 'SIGCHLD ignoré explicitement : pas de zombie', 'processus',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'disposition', 'signal': 'CHLD', 'valeur': 'ignore'},
                       {'t': 2, 'pid': 900, 'action': 'fork'}, {'t': 3, 'pid': 1000, 'action': 'exit', 'code': 0},
                       {'t': 4, 'pid': 900, 'action': 'fork'}, {'t': 5, 'pid': 900, 'action': 'disposition', 'signal': 'CHLD', 'valeur': 'defaut'},
                       {'t': 6, 'pid': 1001, 'action': 'exit', 'code': 0}]},
        {'900': 'parent', '1': 'init'},
        [{'id': 'enfant-ignore', 'type': 'etat', 'pid': 1000, 't': 4},
         {'id': 'enfant-defaut', 'type': 'etat', 'pid': 1001, 't': 7}],
        r'''
signal.signal(signal.SIGCHLD, signal.SIG_IGN)
p = os.fork()
if p == 0: os._exit(0)
time.sleep(0.5); out('enfant-ignore', 'etat=' + etat(p))
q = os.fork()
if q == 0: time.sleep(0.5); os._exit(0)
signal.signal(signal.SIGCHLD, signal.SIG_DFL)
time.sleep(1.0); out('enfant-defaut', 'etat=' + etat(q))
'''))
    procs = [{'pid': 901, 'ppid': 1, 'comm': 'gest', 'dispositions': {'TERM': 'gestionnaire'}},
             {'pid': 902, 'ppid': 1, 'comm': 'ign', 'dispositions': {'TERM': 'ignore'}},
             {'pid': 903, 'ppid': 1, 'comm': 'defaut'},
             {'pid': 904, 'ppid': 1, 'comm': 'masque', 'masque': ['TERM']},
             {'pid': 905, 'ppid': 1, 'comm': 'kill'},
             {'pid': 906, 'ppid': 1, 'comm': 'stop'}]
    S.append(sc_proc('p05-signaux', 'Signal intercepté, ignoré, par défaut, masqué ; SIGKILL et SIGSTOP non interceptables', 'signaux',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}, *procs),
         'programme': [{'t': 1, 'pid': 905, 'action': 'disposition', 'signal': 'KILL', 'valeur': 'ignore'},
                       {'t': 2, 'pid': 900, 'action': 'kill', 'cible': 901, 'signal': 'TERM'},
                       {'t': 2, 'pid': 900, 'action': 'kill', 'cible': 902, 'signal': 'TERM'},
                       {'t': 2, 'pid': 900, 'action': 'kill', 'cible': 903, 'signal': 'TERM'},
                       {'t': 2, 'pid': 900, 'action': 'kill', 'cible': 904, 'signal': 'TERM'},
                       {'t': 2, 'pid': 900, 'action': 'kill', 'cible': 905, 'signal': 'KILL'},
                       {'t': 2, 'pid': 900, 'action': 'kill', 'cible': 906, 'signal': 'STOP'},
                       {'t': 4, 'pid': 904, 'action': 'masque', 'debloquer': ['TERM']},
                       {'t': 5, 'pid': 900, 'action': 'kill', 'cible': 906, 'signal': 'KILL'}]},
        {'900': 'parent', '1': 'init'},
        [{'id': 'ignorer-sigkill', 'type': 'erreur', 'pid': 905},
         {'id': 'term-gestionnaire', 'type': 'etat', 'pid': 901, 't': 3},
         {'id': 'term-ignore', 'type': 'etat', 'pid': 902, 't': 3},
         {'id': 'term-defaut', 'type': 'fin', 'pid': 903},
         {'id': 'term-masque-avant', 'type': 'etat', 'pid': 904, 't': 3},
         {'id': 'term-masque-fin', 'type': 'fin', 'pid': 904},
         {'id': 'kill-malgre-tout', 'type': 'fin', 'pid': 905},
         {'id': 'stop-etat', 'type': 'etat', 'pid': 906, 't': 3},
         {'id': 'stop-puis-kill', 'type': 'fin', 'pid': 906}],
        r'''
def enfant(role, r, w):
    if role == 'gest': signal.signal(signal.SIGTERM, lambda *a: None)
    if role == 'ign': signal.signal(signal.SIGTERM, signal.SIG_IGN)
    if role == 'masque': signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
    if role == 'kill':
        try: signal.signal(signal.SIGKILL, signal.SIG_IGN); res = 'aucune'
        except OSError as e: res = __import__('errno').errorcode[e.errno]
        os.write(w, res.encode())
    if role == 'masque':
        os.read(r, 1); signal.pthread_sigmask(signal.SIG_UNBLOCK, {signal.SIGTERM})
    while True: time.sleep(1)
pids = {}
for role in ('gest', 'ign', 'defaut', 'masque', 'kill', 'stop'):
    r, w = os.pipe()
    p = os.fork()
    if p == 0: enfant(role, r, w)
    pids[role] = (p, r, w)
time.sleep(0.5)
out('ignorer-sigkill', 'erreur=' + os.read(pids['kill'][1], 20).decode())
for role in ('gest', 'ign', 'defaut', 'masque'): os.kill(pids[role][0], signal.SIGTERM)
os.kill(pids['kill'][0], signal.SIGKILL); os.kill(pids['stop'][0], signal.SIGSTOP)
time.sleep(0.5)
out('term-gestionnaire', 'etat=' + etat(pids['gest'][0])); out('term-ignore', 'etat=' + etat(pids['ign'][0]))
out('term-masque-avant', 'etat=' + etat(pids['masque'][0])); out('stop-etat', 'etat=' + etat(pids['stop'][0]))
out('term-defaut', 'fin=' + fin(os.waitpid(pids['defaut'][0], 0)[1]))
out('kill-malgre-tout', 'fin=' + fin(os.waitpid(pids['kill'][0], 0)[1]))
os.write(pids['masque'][2], b'x')
out('term-masque-fin', 'fin=' + fin(os.waitpid(pids['masque'][0], 0)[1]))
os.kill(pids['stop'][0], signal.SIGKILL)
out('stop-puis-kill', 'fin=' + fin(os.waitpid(pids['stop'][0], 0)[1]))
for role in ('gest', 'ign'): os.kill(pids[role][0], signal.SIGKILL); os.waitpid(pids[role][0], 0)
'''))
    S.append(sc_proc('p06-exec-dispositions', 'execve remet les gestionnaires au défaut et garde les signaux ignorés', 'signaux',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'fork'},
                       {'t': 2, 'pid': 1000, 'action': 'disposition', 'signal': 'TERM', 'valeur': 'gestionnaire'},
                       {'t': 2, 'pid': 1000, 'action': 'disposition', 'signal': 'HUP', 'valeur': 'ignore'},
                       {'t': 3, 'pid': 1000, 'action': 'exec', 'comm': 'sleep'},
                       {'t': 4, 'pid': 900, 'action': 'kill', 'cible': 1000, 'signal': 'HUP'},
                       {'t': 6, 'pid': 900, 'action': 'kill', 'cible': 1000, 'signal': 'TERM'},
                       {'t': 7, 'pid': 900, 'action': 'wait'}]},
        {'900': 'parent', '1': 'init'},
        [{'id': 'hup-apres-exec', 'type': 'etat', 'pid': 1000, 't': 5},
         {'id': 'term-apres-exec', 'type': 'fin', 'pid': 1000}],
        r'''
p = os.fork()
if p == 0:
    signal.signal(signal.SIGTERM, lambda *a: None); signal.signal(signal.SIGHUP, signal.SIG_IGN)
    os.execvp('sleep', ['sleep', '30'])
time.sleep(0.5); os.kill(p, signal.SIGHUP); time.sleep(0.3)
out('hup-apres-exec', 'etat=' + etat(p))
os.kill(p, signal.SIGTERM); out('term-apres-exec', 'fin=' + fin(os.waitpid(p, 0)[1]))
'''))
    S.append(sc_proc('p07-fd-cloexec', 'Descripteurs hérités par fork ; O_CLOEXEC fermé par execve', 'descripteurs',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'open', 'chemin': '/srv/lorc/p07/a', 'cloexec': True},
                       {'t': 1, 'pid': 900, 'action': 'open', 'chemin': '/srv/lorc/p07/b'},
                       {'t': 2, 'pid': 900, 'action': 'fork'},
                       {'t': 4, 'pid': 1000, 'action': 'exec', 'comm': 'python3'}]},
        {'900': 'parent', '1': 'init'},
        [{'id': 'fds-parent', 'type': 'fds', 'pid': 900, 't': 3},
         {'id': 'fds-enfant-apres-fork', 'type': 'fds', 'pid': 1000, 't': 3},
         {'id': 'fds-enfant-apres-exec', 'type': 'fds', 'pid': 1000, 't': 5}],
        r'''
REP = '/srv/lorc/p07'
# Descripteurs 3 à 63 qui pointent vers un fichier du scénario (readlink de /proc/self/fd/N).
LISTE = ("import os\ndef liste():\n  r = []\n  for n in range(3, 64):\n    try:\n      if os.readlink('/proc/self/fd/%%d' %% n).startswith('%s/'): r.append(str(n))\n"
         "    except OSError: pass\n  return 'fds=' + ','.join(r)\n" % REP)
exec(LISTE)
a = os.open(REP + '/a', os.O_RDONLY | os.O_CREAT | os.O_CLOEXEC, 0o644)
b = os.open(REP + '/b', os.O_RDONLY | os.O_CREAT, 0o644); os.set_inheritable(b, True)
out('fds-parent', liste())
p = os.fork()
if p == 0:
    out('fds-enfant-apres-fork', liste())
    os.execvp('python3', ['python3', '-c', LISTE + "print('@@fds-enfant-apres-exec ' + liste(), flush=True)"])
os.waitpid(p, 0)
'''))
    port = 18080
    base8 = [{'t': 1, 'pid': 900, 'action': 'ecoute', 'port': port}, {'t': 2, 'pid': 900, 'action': 'fork'},
             {'t': 3, 'pid': 1000, 'action': 'exec', 'comm': 'sleep'}, {'t': 4, 'pid': 900, 'action': 'exit', 'code': 0},
             {'t': 5, 'pid': 950, 'action': 'ecoute', 'port': port}, {'t': 6, 'pid': 950, 'action': 'close', 'fd': 3},
             {'t': 6, 'pid': 1, 'action': 'kill', 'cible': 1000, 'signal': 'KILL'},
             {'t': 7, 'pid': 951, 'action': 'ecoute', 'port': port}]
    vm8 = r'''
PORT = %d
CLOEXEC = %s
def essai():
    s = socket.socket();
    try: s.bind(('127.0.0.1', PORT)); s.listen(1); return 'aucune'
    except OSError as e: return __import__('errno').errorcode[e.errno]
    finally: s.close()
srv = os.fork()
if srv == 0:
    s = socket.socket(); s.bind(('127.0.0.1', PORT)); s.listen(5)
    if not CLOEXEC: s.set_inheritable(True)
    c = os.fork()
    if c == 0: os.execvp('sleep', ['sleep', '30'])
    open('/srv/lorc/sleep-%%d.pid' %% PORT, 'w').write(str(c)); os._exit(0)
os.waitpid(srv, 0); time.sleep(0.3)
c = int(open('/srv/lorc/sleep-%%d.pid' %% PORT).read()); os.unlink('/srv/lorc/sleep-%%d.pid' %% PORT)
out('bind-apres-mort-du-serveur', 'erreur=' + essai())
os.kill(c, signal.SIGKILL); time.sleep(0.3)
out('bind-apres-kill-du-fils', 'erreur=' + essai())
'''
    roles8 = {'900': 'serveur', '950': 'testeur', '951': 'testeur2', '1': 'init'}
    sondes8 = [{'id': 'bind-apres-mort-du-serveur', 'type': 'erreur', 'pid': 950, 'rang': 5},
               {'id': 'bind-apres-kill-du-fils', 'type': 'erreur', 'pid': 951, 'rang': 8}]
    S.append(sc_proc('p08-port-herite', 'Socket héritée par un fils lancé par execve : le port reste pris après la mort du serveur', 'descripteurs',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'serveur'}, {'pid': 950, 'ppid': 1, 'comm': 'testeur'}, {'pid': 951, 'ppid': 1, 'comm': 'testeur'}), 'programme': base8},
        roles8, sondes8, vm8 % (port, 'False')))
    base9 = [dict(base8[0], cloexec=True)] + base8[1:]
    S.append(sc_proc('p09-port-cloexec', 'Socket en close-on-exec : le fils lancé par execve ne garde pas le port', 'descripteurs',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'serveur'}, {'pid': 950, 'ppid': 1, 'comm': 'testeur'}, {'pid': 951, 'ppid': 1, 'comm': 'testeur'}), 'programme': base9},
        roles8, sondes8, vm8 % (port + 1, 'True')))
    S[-1]['moteur']['scenario']['programme'] = [dict(a, port=port + 1) if 'port' in a else a for a in base9]
    S.append(sc_proc('p10-sigpipe', 'Écrire dans un tube sans lecteur : SIGPIPE (statut 141), ou EPIPE si SIGPIPE est ignoré', 'descripteurs',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3'}, {'pid': 901, 'ppid': 1, 'comm': 'python3', 'dispositions': {'PIPE': 'ignore'}}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'pipe'}, {'t': 2, 'pid': 900, 'action': 'close', 'fd': 3},
                       {'t': 3, 'pid': 900, 'action': 'write', 'fd': 4, 'octets': 10},
                       {'t': 1, 'pid': 901, 'action': 'pipe'}, {'t': 2, 'pid': 901, 'action': 'close', 'fd': 3},
                       {'t': 3, 'pid': 901, 'action': 'write', 'fd': 4, 'octets': 10}]},
        {'900': 'defaut', '901': 'ignore', '1': 'init'},
        [{'id': 'sigpipe-statut', 'type': 'statut', 'pid': 900},
         {'id': 'sigpipe-ignore-errno', 'type': 'erreur', 'pid': 901, 'action': 'write'},
         {'id': 'sigpipe-ignore-vivant', 'type': 'etat', 'pid': 901, 't': 4}],
        r'''
import subprocess
code = "import os,signal\nsignal.signal(signal.SIGPIPE, signal.%s)\nr,w=os.pipe(); os.close(r)\ntry: os.write(w, b'x'*10); print('aucune')\nexcept OSError as e: print(__import__('errno').errorcode[e.errno])\nimport time; time.sleep(0.2); print('vivant')"
p = subprocess.run(['bash', '-c', 'python3 -c "$0"; echo "statut=$?"', code % 'SIG_DFL'], capture_output=True, text=True)
out('sigpipe-statut', p.stdout.strip().split('\n')[-1])
p = subprocess.run(['python3', '-c', code % 'SIG_IGN'], capture_output=True, text=True)
l = p.stdout.split()
out('sigpipe-ignore-errno', 'erreur=' + l[0]); out('sigpipe-ignore-vivant', 'etat=' + l[1])
'''))
    S.append(sc_proc('p11-limites', 'RLIMIT_NPROC (fork en EAGAIN) et RLIMIT_NOFILE (EMFILE)', 'processus',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'python3', 'utilisateur': 'alice', 'limites': {'nproc': 1}},
                       {'pid': 901, 'ppid': 1, 'comm': 'python3', 'utilisateur': 'alice', 'limites': {'nofile': 4}}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'fork'},
                       {'t': 1, 'pid': 901, 'action': 'open', 'chemin': '/etc/hostname'},
                       {'t': 2, 'pid': 901, 'action': 'open', 'chemin': '/etc/hostname'}]},
        {'900': 'nproc', '901': 'nofile', '1': 'init'},
        [{'id': 'fork-nproc-1', 'type': 'erreur', 'pid': 900, 'action': 'fork'},
         {'id': 'open-1-nofile-4', 'type': 'erreur', 'pid': 901, 'rang': 2},
         {'id': 'open-2-nofile-4', 'type': 'erreur', 'pid': 901, 'rang': 3}],
        r'''
import subprocess
def comme_alice(lim, code):
    return subprocess.run(['sudo', '-u', 'alice', 'bash', '-c', '%s; exec python3 -c "$0"' % lim, code], capture_output=True, text=True).stdout.split()
E = "import os,errno\ndef e(f):\n  try: f(); return 'aucune'\n  except OSError as x: return errno.errorcode[x.errno]\n"
l = comme_alice('ulimit -u 1', E + "print(e(lambda: os.fork() == 0 and os._exit(0)))")
out('fork-nproc-1', 'erreur=' + l[0])
l = comme_alice('ulimit -n 4', E + "print(e(lambda: os.open('/etc/hostname', 0))); print(e(lambda: os.open('/etc/hostname', 0)))")
out('open-1-nofile-4', 'erreur=' + l[0]); out('open-2-nofile-4', 'erreur=' + l[1])
'''))
    S.append(sc_proc('p12-namespace-pid', 'Namespace PID : PID 1 vu de l\'intérieur, protégé des signaux sans gestionnaire', 'namespaces',
        {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'unshare'}),
         'programme': [{'t': 1, 'pid': 900, 'action': 'unshare-pid'}, {'t': 2, 'pid': 900, 'action': 'fork'},
                       {'t': 3, 'pid': 1000, 'action': 'kill', 'cible': 1000, 'signal': 'TERM'},
                       {'t': 4, 'pid': 900, 'action': 'kill', 'cible': 1000, 'signal': 'TERM'},
                       {'t': 6, 'pid': 900, 'action': 'kill', 'cible': 1000, 'signal': 'KILL'}]},
        {'900': 'unshare', '1': 'init'},
        [{'id': 'pid-vu-dedans', 'type': 'nspid', 'pid': 1000, 't': 3, 'niveau': 1},
         {'id': 'term-de-lui-meme', 'type': 'etat', 'pid': 1000, 't': 4},
         {'id': 'term-du-parent', 'type': 'etat', 'pid': 1000, 't': 5},
         {'id': 'kill-du-parent', 'type': 'fin', 'pid': 1000}],
        r'''
import subprocess
code = "import os,signal,time\nprint(os.getpid(), flush=True)\nos.kill(1, signal.SIGTERM)\ntime.sleep(0.3)\nprint('vivant', flush=True)\ntime.sleep(30)"
u = subprocess.Popen(['unshare', '-fp', '--mount-proc', 'python3', '-c', code], stdout=subprocess.PIPE, text=True)
out('pid-vu-dedans', 'nspid=' + u.stdout.readline().strip())
out('term-de-lui-meme', 'etat=' + u.stdout.readline().strip())
enfant = int(open('/proc/%d/task/%d/children' % (u.pid, u.pid)).read().split()[0])
os.kill(enfant, signal.SIGTERM); time.sleep(0.3)
out('term-du-parent', 'etat=' + etat(enfant))
os.kill(enfant, signal.SIGKILL); u.wait()
# unshare -f relaie le statut de son fils : tué par SIGKILL, il rend 128 + 9 ou se tue du même signal.
out('kill-du-parent', 'fin=' + ('signal:SIGKILL' if u.returncode in (-9, 137) else 'code:%d' % u.returncode))
'''))
    S.append({'id': 'p13-etat-d', 'titre': 'Sommeil ininterruptible (D) : SIGKILL attend la fin de l\'entrée-sortie', 'famille': 'processus',
              'moteur': {'genre': 'proc', 'roles': {'900': 'dd', '1': 'init'},
                         'scenario': {'depart': dep({'pid': 900, 'ppid': 1, 'comm': 'dd'}),
                                      'programme': [{'t': 1, 'pid': 900, 'action': 'attente-noyau', 'jusqua': 6},
                                                    {'t': 3, 'pid': 1, 'action': 'kill', 'cible': 900, 'signal': 'KILL'}]},
                         'sondes': [{'id': 'etat-pendant-io', 'type': 'etat', 'pid': 900, 't': 2},
                                    {'id': 'etat-apres-kill', 'type': 'etat', 'pid': 900, 't': 4},
                                    {'id': 'fin-apres-reprise', 'type': 'fin', 'pid': 900}]},
              'vm': DM_PREP + r'''
dd if=/dev/mapper/lorc-d of=/dev/null bs=4096 count=1 iflag=direct 2>/dev/null &
DD=$!
sleep 1; echo "@@etat-pendant-io etat=$(awk '{print $3}' /proc/$DD/stat)"
kill -KILL $DD; sleep 1
echo "@@etat-apres-kill etat=$(awk '{print $3}' /proc/$DD/stat)"
dmsetup resume lorc-d; wait $DD; st=$?
echo "@@fin-apres-reprise fin=$( [ $st -eq 137 ] && echo signal:SIGKILL || echo code:$st )"
'''})
    return S


# Périphérique bloc suspendu : une lecture directe y reste en D jusqu'à la reprise.
DM_PREP = r'''
truncate -s 16M "$REP/disque"
L=$(losetup -f --show "$REP/disque"); LOOPS="$L"
dmsetup create lorc-d --table "0 32768 linear $L 0"; DMS="lorc-d"
dmsetup suspend lorc-d
'''


# --- systemd ------------------------------------------------------------------------------
U = '/etc/systemd/system/'


def sc_sd(id_, titre, fichiers, programmes, sondes, famille='systemd', etat=None):
    deff = {'fichiers': fichiers, 'programmes': programmes}
    if etat:
        deff['etat'] = etat
    return {'id': id_, 'titre': titre, 'famille': famille, 'moteur': {'genre': 'systemd', 'def': deff, 'sondes': sondes}}


def show(id_, unite, *props):
    return {'id': id_, 'type': 'show', 'unite': unite, 'props': list(props) or ['ActiveState', 'SubState', 'Result']}


def cmd(ligne, id_=None):
    s = {'type': 'cmd', 'ligne': ligne}
    if id_:
        s['id'] = id_
    return s


def scenarios_systemd():
    S = []
    B = BASE + '/sd'
    svc = lambda corps_unit, corps_service: '[Unit]\n' + corps_unit + '\n[Service]\n' + corps_service + '\n'
    S.append(sc_sd('sd01-requires', 'Requires= vers une unité qui échoue : le job dépendant échoue en « dependency »', {
        U + 'lorc-web.service': svc('Requires=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/web' % B),
        U + 'lorc-db.service': svc('', 'Type=oneshot\nExecStart=%s/db' % B),
    }, {B + '/web': {}, B + '/db': {'sort': {'apres': '0', 'code': 1}}}, [
        cmd('systemctl start lorc-web', 'start-web'),
        show('web', 'lorc-web.service'), show('db', 'lorc-db.service', 'ActiveState', 'Result', 'ExecMainStatus'),
    ]))
    S.append(sc_sd('sd02-wants', 'Wants= vers une unité qui échoue : le dépendant démarre quand même', {
        U + 'lorc-web.service': svc('Wants=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/web' % B),
        U + 'lorc-db.service': svc('', 'Type=oneshot\nExecStart=%s/db' % B),
    }, {B + '/web': {}, B + '/db': {'sort': {'apres': '0', 'code': 1}}}, [
        cmd('systemctl start lorc-web', 'start-web'),
        show('web', 'lorc-web.service'), show('db', 'lorc-db.service', 'ActiveState', 'Result'),
    ]))
    S.append(sc_sd('sd03-ordre', 'After= ordonne ; Requires= seul démarre en parallèle', {
        U + 'lorc-web.service': svc('Requires=lorc-db.service', 'ExecStart=%s/web' % B),
        U + 'lorc-db.service': svc('', 'Type=notify\nExecStart=%s/db' % B),
        U + 'lorc-web2.service': svc('Requires=lorc-db2.service\nAfter=lorc-db2.service', 'ExecStart=%s/web' % B),
        U + 'lorc-db2.service': svc('', 'Type=notify\nExecStart=%s/db' % B),
    }, {B + '/web': {}, B + '/db': {'notify': True, 'pret_apres': '2s'}}, [
        cmd('systemctl start lorc-web'), cmd('systemctl start lorc-web2'), {'type': 'avancer', 'duree': '3s'},
        {'id': 'sans-after', 'type': 'avant', 'a': 'lorc-db.service', 'b': 'lorc-web.service'},
        {'id': 'avec-after', 'type': 'avant', 'a': 'lorc-db2.service', 'b': 'lorc-web2.service'},
        show('db-pret', 'lorc-db.service', 'ActiveState', 'SubState'),
    ]))
    S.append(sc_sd('sd04-restart-start-limit', 'Restart=always et limite de démarrage ; Restart=on-failure sur une sortie propre', {
        U + 'lorc-flap.service': svc('', 'ExecStart=%s/flap\nRestart=always' % B),
        U + 'lorc-ok.service': svc('', 'ExecStart=%s/ok\nRestart=on-failure' % B),
    }, {B + '/flap': {'sort': {'apres': '1s', 'code': 1}}, B + '/ok': {'sort': {'apres': '1s', 'code': 0}}}, [
        cmd('systemctl start lorc-flap', 'start-flap'), cmd('systemctl start lorc-ok'), {'type': 'avancer', 'duree': '12s'},
        show('flap', 'lorc-flap.service', 'ActiveState', 'SubState', 'Result', 'NRestarts'),
        show('ok', 'lorc-ok.service', 'ActiveState', 'SubState', 'Result', 'NRestarts'),
        cmd('systemctl start lorc-flap', 'restart-dans-la-fenetre'),
        cmd('systemctl reset-failed lorc-flap'), cmd('systemctl start lorc-flap', 'start-apres-reset-failed'),
        show('flap-apres-reset', 'lorc-flap.service', 'ActiveState', 'SubState'),
    ]))
    R = '/run/systemd/system/'
    L_ = '/usr/lib/systemd/system/'
    S.append(sc_sd('sd05-dropin', 'Fichier principal et drop-ins : priorité des répertoires, ordre des noms ; daemon-reload oublié (unité active) ou inutile (unité inactive déchargée)', {
        L_ + 'lorc-x.service': '[Unit]\nDescription=usr\n[Service]\nExecStart=%s/app\nEnvironment=A=usr\n' % B,
        U + 'lorc-x.service': '[Unit]\nDescription=etc\n[Service]\nExecStart=%s/app\nEnvironment=B=1\n' % B,
        U + 'lorc-x.service.d/10-a.conf': '[Service]\nEnvironment=A=dix\n',
        R + 'lorc-x.service.d/10-a.conf': '[Service]\nEnvironment=A=run\n',
        R + 'lorc-x.service.d/20-b.conf': '[Service]\nEnvironment=C=3\n',
        L_ + 'lorc-y.service': '[Unit]\nDescription=usr\n[Service]\nExecStart=%s/app\n' % B,
        R + 'lorc-y.service': '[Unit]\nDescription=run\n[Service]\nExecStart=%s/app\n' % B,
    }, {B + '/app': {}}, [
        show('x-chargee', 'lorc-x.service', 'Description', 'Environment', 'NeedDaemonReload'),
        show('y-chargee', 'lorc-y.service', 'Description'),
        cmd('systemctl start lorc-x', 'start-x'),
        {'type': 'ecrire', 'chemin': U + 'lorc-x.service.d/10-a.conf', 'contenu': '[Service]\nEnvironment=A=onze\n'},
        show('x-active-sans-reload', 'lorc-x.service', 'Environment', 'NeedDaemonReload'),
        {'type': 'ecrire', 'chemin': R + 'lorc-y.service', 'contenu': '[Unit]\nDescription=run2\n[Service]\nExecStart=%s/app\n' % B},
        show('y-inactive-sans-reload', 'lorc-y.service', 'Description', 'NeedDaemonReload'),
        cmd('systemctl daemon-reload'),
        show('x-apres-reload', 'lorc-x.service', 'Environment', 'NeedDaemonReload'),
    ]))
    S.append(sc_sd('sd06-socket', 'Activation par socket : le service démarre à la première connexion', {
        U + 'lorc-echo.socket': '[Socket]\nListenStream=127.0.0.1:18090\n',
        U + 'lorc-echo.service': '[Service]\nExecStart=%s/echo\n' % B,
        U + 'lorc-orph.socket': '[Socket]\nListenStream=127.0.0.1:18091\n',
    }, {B + '/echo': {'socket': True}}, [
        cmd('systemctl start lorc-echo.socket', 'start-socket'),
        show('socket-avant', 'lorc-echo.socket', 'ActiveState', 'SubState'),
        show('service-avant', 'lorc-echo.service', 'ActiveState'),
        cmd('connexion 18090'), {'type': 'avancer', 'duree': '1s'},
        show('service-apres', 'lorc-echo.service', 'ActiveState', 'SubState'),
        show('socket-apres', 'lorc-echo.socket', 'ActiveState', 'SubState'),
        cmd('systemctl start lorc-orph.socket', 'start-socket-sans-service'),
        show('socket-sans-service', 'lorc-orph.socket', 'ActiveState', 'Result'),
    ]))
    S.append(sc_sd('sd07-type', 'Type= : simple, exec, oneshot, RemainAfterExit ; programme introuvable (203/EXEC)', {
        U + 'lorc-simple.service': '[Service]\nType=simple\nExecStart=%s/absent\n' % B,
        U + 'lorc-exec.service': '[Service]\nType=exec\nExecStart=%s/absent\n' % B,
        U + 'lorc-one.service': '[Service]\nType=oneshot\nExecStart=%s/court\n' % B,
        U + 'lorc-rae.service': '[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=%s/court\n' % B,
    }, {B + '/absent': {'existe': False}, B + '/court': {'sort': {'apres': '0', 'code': 0}}}, [
        cmd('systemctl start lorc-simple', 'start-simple-absent'),
        cmd('systemctl start lorc-exec', 'start-exec-absent'),
        cmd('systemctl start lorc-one', 'start-oneshot'),
        cmd('systemctl start lorc-rae', 'start-remain'),
        {'type': 'avancer', 'duree': '1s'},
        show('simple', 'lorc-simple.service', 'ActiveState', 'Result', 'ExecMainStatus'),
        show('exec', 'lorc-exec.service', 'ActiveState', 'Result', 'ExecMainStatus'),
        show('oneshot', 'lorc-one.service', 'ActiveState', 'SubState', 'Result'),
        show('remain', 'lorc-rae.service', 'ActiveState', 'SubState', 'Result'),
    ]))
    S.append(sc_sd('sd08-bindsto', 'Chute imprévue : BindsTo= arrête le dépendant, Wants= le laisse tourner', {
        U + 'lorc-db.service': '[Service]\nExecStart=%s/app\n' % B,
        U + 'lorc-web.service': svc('BindsTo=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/app' % B),
        U + 'lorc-web2.service': svc('Wants=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/app' % B),
        U + 'lorc-web3.service': svc('Requires=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/app' % B),
    }, {B + '/app': {}}, [
        cmd('systemctl start lorc-web lorc-web2 lorc-web3'),
        cmd('systemctl kill -s KILL lorc-db'), {'type': 'avancer', 'duree': '1s'},
        show('db', 'lorc-db.service'), show('web-bindsto', 'lorc-web.service', 'ActiveState'),
        show('web2-wants', 'lorc-web2.service', 'ActiveState'), show('web3-requires', 'lorc-web3.service', 'ActiveState'),
    ]))
    S.append(sc_sd('sd09-timeout', 'TimeoutStartSec= : un service notify jamais prêt passe en échec « timeout »', {
        U + 'lorc-lent.service': '[Service]\nType=notify\nTimeoutStartSec=2s\nExecStart=%s/lent\n' % B,
    }, {B + '/lent': {}}, [
        cmd('systemctl start lorc-lent', 'start-lent'),
        show('lent', 'lorc-lent.service'),
    ]))
    S.append(sc_sd('sd10-stop-propagation', 'Arrêt et redémarrage propagés par Requires= et PartOf=', {
        U + 'lorc-db.service': '[Service]\nExecStart=%s/app\n' % B,
        U + 'lorc-web.service': svc('Requires=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/app' % B),
        U + 'lorc-part.service': svc('PartOf=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/app' % B),
        U + 'lorc-libre.service': svc('Wants=lorc-db.service\nAfter=lorc-db.service', 'ExecStart=%s/app' % B),
    }, {B + '/app': {}}, [
        cmd('systemctl start lorc-web lorc-part lorc-libre'),
        cmd('systemctl stop lorc-db', 'stop-db'),
        show('web', 'lorc-web.service', 'ActiveState'), show('part', 'lorc-part.service', 'ActiveState'),
        show('libre', 'lorc-libre.service', 'ActiveState'),
    ]))
    return S


# --- Ressources (mémoire, cgroups, charge) ------------------------------------------------
CHARGE_PY = r'''
import ctypes, os, sys, time
# usage : charge.py <comm> <Mo de départ> <Mo par seconde> <Mo au plus> [oom_score_adj]
nom, base, pente, plafond = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
ctypes.CDLL(None).prctl(15, nom.encode(), 0, 0, 0)          # PR_SET_NAME : comm du processus
if len(sys.argv) > 5: open('/proc/self/oom_score_adj', 'w').write(sys.argv[5])
blocs = []
def prendre(mo):
    for _ in range(mo): blocs.append(b'x' * (1 << 20))
prendre(base)
t0 = time.time()
while True:
    if pente and len(blocs) < plafond:
        prendre(min(pente, plafond - len(blocs)))
    time.sleep(1)
'''

RES_PREP = r'''
cat > "$REP/charge.py" <<'PYEOF'
''' + CHARGE_PY + r'''
PYEOF
# Tampon du noyau vidé (clone seulement) : il est circulaire, compter ses lignes ne suffit pas
# à isoler les messages du scénario après plusieurs OOM.
dmesg -C; K0=0
victime() { dmesg | tail -n +$((K0 + 1)) | sed -n 's/.*[Kk]illed process [0-9]* (\([^)]*\)).*/\1/p' | head -1; }
portee() { c=$(dmesg | tail -n +$((K0 + 1)) | sed -n 's/.*oom-kill:constraint=\([A-Z_]*\),.*/\1/p' | head -1)
  case "$c" in CONSTRAINT_MEMCG) echo locale ;; CONSTRAINT_NONE) echo globale ;; "") echo aucune ;; *) echo "$c" ;; esac; }
evt() { awk -v k="$3" '$1 == k {print $2}' "/sys/fs/cgroup/system.slice/$1/$2"; }
vivant() { pgrep -x "$1" >/dev/null && echo vivant || echo mort; }
'''


def sc_res(id_, titre, famille, defs, sondes, vm, global_=False):
    return {'id': id_, 'titre': titre, 'famille': famille, 'global': global_,
            'moteur': {'genre': 'ressources', 'defs': defs, 'sondes': sondes}, 'vm': RES_PREP + vm}


def scenarios_ressources():
    S = []
    cg = 'system.slice/lorc-r01.service'
    S.append(sc_res('r01-oom-cgroup', 'OOM local au cgroup : la plus grosse tâche est tuée, puis systemd arrête l\'unité (OOMPolicy=stop)', 'memoire',
        {'principal': {'machine': {'ram': '1G'}, 'cgroups': [{'chemin': cg, 'memory.max': '150M', 'memory.swap.max': '0'}],
                       'processus': [{'pid': 10, 'comm': 'gros', 'cgroup': cg, 'charge': {'anon': '100M'}},
                                     {'pid': 11, 'comm': 'petit', 'cgroup': cg, 'depart': 1, 'charge': {'anon': [0, '+10M/s', '200M']}}],
                       'duree': 12}},
        [{'id': 'victime', 'type': 'victime'}, {'id': 'portee', 'type': 'portee'},
         {'id': 'petit-apres', 'type': 'survit', 'pid': 11}],
        r'''
systemd-run -q --unit lorc-r01 -p MemoryMax=150M -p MemorySwapMax=0 bash -c "python3 $REP/charge.py gros 100 0 100 & sleep 1; python3 $REP/charge.py petit 0 10 200 & wait"
sleep 12
echo "@@victime victime=$(victime)"; echo "@@portee portee=$(portee)"; echo "@@petit-apres petit=$(vivant petit)"
'''))
    cg = 'system.slice/lorc-r02.service'
    base2 = {'machine': {'ram': '1G'}, 'cgroups': [{'chemin': cg, 'memory.max': '150M', 'memory.swap.max': '0', 'oom_policy': 'continue'}],
             'processus': [{'pid': 10, 'comm': 'gros', 'cgroup': cg, 'charge': {'anon': '100M'}},
                           {'pid': 11, 'comm': 'petit', 'cgroup': cg, 'depart': 1, 'charge': {'anon': [0, '+10M/s', '80M']}},
                           {'pid': 12, 'comm': 'veille', 'cgroup': cg, 'charge': {'anon': '1M'}}],
             'duree': 12}
    S.append(sc_res('r02-oom-events', 'OOMPolicy=continue : memory.events (oom, oom_kill), le reste de l\'unité survit', 'cgroups',
        {'principal': base2},
        [{'id': 'victime', 'type': 'victime'}, {'id': 'petit', 'type': 'survit', 'pid': 11},
         {'id': 'events-oom', 'type': 'evenement', 'cgroup': cg, 'fichier': 'memory.events', 'cle': 'oom'},
         {'id': 'events-oom-kill', 'type': 'evenement', 'cgroup': cg, 'fichier': 'memory.events', 'cle': 'oom_kill', 'exact': True},
         {'id': 'events-max', 'type': 'evenement', 'cgroup': cg, 'fichier': 'memory.events', 'cle': 'max'},
         {'id': 'events-high', 'type': 'evenement', 'cgroup': cg, 'fichier': 'memory.events', 'cle': 'high'}],
        r'''
systemd-run -q --unit lorc-r02 -p MemoryMax=150M -p MemorySwapMax=0 -p OOMPolicy=continue bash -c "python3 $REP/charge.py veille 1 0 1 & python3 $REP/charge.py gros 100 0 100 & sleep 1; python3 $REP/charge.py petit 0 10 80 & wait"
sleep 12
echo "@@victime victime=$(victime)"; echo "@@petit petit=$(vivant petit)"
for k in oom oom_kill max high; do v=$(evt lorc-r02.service memory.events $k); echo "@@events-${k//_/-} $k$( [ "$k" = oom_kill ] && echo "=$v" || { [ "$v" -gt 0 ] && echo '>0' || echo '=0'; })"; done
'''))
    cg = 'system.slice/lorc-r03.service'
    S.append(sc_res('r03-oom-score-adj', 'oom_score_adj=1000 désigne la victime à la place de la plus grosse tâche', 'memoire',
        {'principal': {'machine': {'ram': '1G'}, 'cgroups': [{'chemin': cg, 'memory.max': '150M', 'memory.swap.max': '0', 'oom_policy': 'continue'}],
                       'processus': [{'pid': 10, 'comm': 'gros', 'cgroup': cg, 'charge': {'anon': '100M'}},
                                     {'pid': 11, 'comm': 'petit', 'cgroup': cg, 'depart': 1, 'oom_score_adj': 1000, 'charge': {'anon': [0, '+10M/s', '200M']}}],
                       'duree': 10}},
        [{'id': 'victime', 'type': 'victime'}, {'id': 'gros', 'type': 'survit', 'pid': 10}],
        r'''
systemd-run -q --unit lorc-r03 -p MemoryMax=150M -p MemorySwapMax=0 -p OOMPolicy=continue bash -c "python3 $REP/charge.py gros 100 0 100 & sleep 1; python3 $REP/charge.py petit 0 10 200 1000 & wait"
sleep 10
echo "@@victime victime=$(victime)"; echo "@@gros gros=$(vivant gros)"
'''))
    cg = 'system.slice/lorc-r04.service'
    S.append(sc_res('r04-memory-high', 'memory.high : freinage et compteur high, jamais d\'OOM', 'cgroups',
        {'principal': {'machine': {'ram': '1G'}, 'cgroups': [{'chemin': cg, 'memory.high': '50M', 'memory.swap.max': '0'}],
                       'processus': [{'pid': 10, 'comm': 'gourmand', 'cgroup': cg, 'charge': {'anon': [0, '+10M/s', '100M']}}],
                       'duree': 10}},
        [{'id': 'gourmand', 'type': 'survit', 'pid': 10}, {'id': 'victime', 'type': 'victime'},
         {'id': 'events-high', 'type': 'evenement', 'cgroup': cg, 'fichier': 'memory.events', 'cle': 'high'},
         {'id': 'events-oom-kill', 'type': 'evenement', 'cgroup': cg, 'fichier': 'memory.events', 'cle': 'oom_kill', 'exact': True}],
        r'''
systemd-run -q --unit lorc-r04 -p MemoryHigh=50M -p MemorySwapMax=0 python3 $REP/charge.py gourmand 0 10 100
sleep 10
echo "@@gourmand gourmand=$(vivant gourmand)"; echo "@@victime victime=$( v=$(victime); echo ${v:-aucune})"
h=$(evt lorc-r04.service memory.events high); echo "@@events-high high$( [ "$h" -gt 0 ] && echo '>0' || echo '=0')"
echo "@@events-oom-kill oom_kill=$(evt lorc-r04.service memory.events oom_kill)"
'''))
    cg = 'system.slice/lorc-r05.service'
    S.append(sc_res('r05-pids-max', 'pids.max : fork refusé (EAGAIN) au-delà de la limite, pids.events max', 'cgroups',
        {'principal': {'cgroups': [{'chemin': cg, 'pids.max': 4}],
                       'processus': [{'pid': 10, 'comm': 'forker', 'cgroup': cg, 'charge': {'taches': 6}}], 'duree': 3}},
        [{'id': 'forks', 'type': 'forks', 'pid': 10},
         {'id': 'events-max', 'type': 'evenement', 'cgroup': cg, 'fichier': 'pids.events', 'cle': 'max'}],
        r'''
cat > "$REP/forker.py" <<'PYEOF'
import errno, os, time
res = []
for i in range(5):
    try:
        p = os.fork()
        if p == 0: time.sleep(30); os._exit(0)
        res.append('ok')
    except OSError as e: res.append(errno.errorcode[e.errno])
open('/srv/lorc/r05/res', 'w').write(' '.join(res))
time.sleep(30)
PYEOF
systemd-run -q --unit lorc-r05 -p TasksMax=4 python3 "$REP/forker.py"
sleep 2
n=$(cat /sys/fs/cgroup/system.slice/lorc-r05.service/pids.current)
grep -q EAGAIN "$REP/res" && e=oui || e=non
echo "@@forks taches=$n echecs=$e"; echo "@@releve-forks $(cat "$REP/res")"
m=$(evt lorc-r05.service pids.events max); echo "@@events-max max$( [ "$m" -gt 0 ] && echo '>0' || echo '=0')"
'''))
    cq, cl = 'system.slice/lorc-r06q.service', 'system.slice/lorc-r06l.service'
    S.append(sc_res('r06-cpu-max', 'cpu.max : une boucle sous quota est bridée (nr_throttled > 0), sans quota jamais', 'cgroups',
        {'principal': {'machine': {'cpus': 2}, 'cgroups': [{'chemin': cq, 'cpu.max': '20000 100000'}, {'chemin': cl}],
                       'processus': [{'pid': 10, 'comm': 'boucle', 'cgroup': cq, 'charge': {'cpu': 1}},
                                     {'pid': 11, 'comm': 'libre', 'cgroup': cl, 'charge': {'cpu': 1}}], 'duree': 3}},
        [{'id': 'bride', 'type': 'evenement', 'cgroup': cq, 'fichier': 'cpu.stat', 'cle': 'nr_throttled'},
         {'id': 'libre', 'type': 'evenement', 'cgroup': cl, 'fichier': 'cpu.stat', 'cle': 'nr_throttled'}],
        r'''
systemd-run -q --unit lorc-r06q -p CPUQuota=20% python3 -c 'while True: pass'
systemd-run -q --unit lorc-r06l python3 -c 'while True: pass'
sleep 3
for u in q l; do v=$(evt lorc-r06$u.service cpu.stat nr_throttled); echo "@@$( [ $u = q ] && echo bride || echo libre) nr_throttled$( [ "$v" -gt 0 ] && echo '>0' || echo '=0')"; done
'''))
    S.append(sc_res('r07-overcommit', 'Surengagement : mode 0 (heuristique) et mode 2 (CommitLimit)', 'memoire',
        {}, [
            {'id': 'mode0-petit', 'type': 'allocation', 'pid': 10, 'def': 'mode0-petit'},
            {'id': 'mode0-grand', 'type': 'allocation', 'pid': 10, 'def': 'mode0-grand'},
            {'id': 'mode2-petit', 'type': 'allocation', 'pid': 10, 'def': 'mode2-petit'},
            {'id': 'mode2-grand', 'type': 'allocation', 'pid': 10, 'def': 'mode2-grand'},
        ], r'''
SYSCTL0="vm.overcommit_memory=$(sysctl -n vm.overcommit_memory) vm.overcommit_ratio=$(sysctl -n vm.overcommit_ratio)"
alloc() { python3 -c "import mmap,sys
try: mmap.mmap(-1, $1 * 1024); print('reussit')
except OSError: print('echoue')"; }
T=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
sysctl -q -w vm.overcommit_memory=0
echo "@@mesure-ram $T"
echo "@@mode0-petit allocation=$(alloc $((T * 8 / 10)))"
echo "@@mode0-grand allocation=$(alloc $((T * 15 / 10)))"
sysctl -q -w vm.overcommit_memory=2 vm.overcommit_ratio=50
CL=$(awk '/^CommitLimit:/ {print $2}' /proc/meminfo); CA=$(awk '/^Committed_AS:/ {print $2}' /proc/meminfo)
echo "@@mesure-engage $CA"; echo "@@mesure-commitlimit $CL"
P=$(( (CL - CA) / 2 )); G=$(( CL - CA + 150000 ))
echo "@@mesure-petit $P"; echo "@@mesure-grand $G"
echo "@@mode2-petit allocation=$(alloc $P)"
echo "@@mode2-grand allocation=$(alloc $G)"
''', global_=True))
    S[-1]['completer'] = completer_overcommit
    S.append(sc_res('r08-load-d', 'Load average : quatre tâches en D font monter la charge sans consommer de CPU', 'performance',
        {'principal': {'machine': {'ram': '1G', 'cpus': 2}, 'processus': [{'pid': 10, 'comm': 'dd', 'charge': {'bloques': 4}}], 'duree': 30}},
        [{'id': 'monte-de-1', 'type': 'load-monte', 'seuil': 1}, {'id': 'monte-de-3', 'type': 'load-monte', 'seuil': 3}],
        DM_PREP + r'''
L0=$(cut -d' ' -f1 /proc/loadavg)
for i in 1 2 3 4; do dd if=/dev/mapper/lorc-d of=/dev/null bs=4096 count=1 iflag=direct 2>/dev/null & done
sleep 30
L1=$(cut -d' ' -f1 /proc/loadavg)
echo "@@mesure-load $L0 $L1 $(cat /proc/loadavg)"
for s in 1 3; do echo "@@monte-de-$s load1>$s=$(awk -v a="$L0" -v b="$L1" -v s=$s 'BEGIN {print (b - a > s) ? "oui" : "non"}')"; done
dmsetup resume lorc-d; wait
''', global_=True))
    # OOM du système entier (clone seulement) : en dernier.
    for nom, adj, titre in (('r09-oom-systeme', None, 'OOM du système : la plus grosse tâche est tuée, même si une autre a demandé la page'),
                            ('r10-oom-systeme-adj', -1000, 'OOM du système : oom_score_adj=-1000 exclut la plus grosse tâche')):
        S.append(sc_res(nom, titre, 'memoire', {}, [
            {'id': 'victime', 'type': 'victime'}, {'id': 'portee', 'type': 'portee'},
        ], r'''
A=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo); T=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)
# gros prend 65 pour cent de MemAvailable : le noyau récupère un peu plus que cette estimation, petit
# finit donc nettement plus petit que gros (à 50 pour cent, petit dépassait gros : victime inversée).
G=$(( A / 1024 * 65 / 100 ))
echo "@@mesure-ram $T"; echo "@@mesure-disponible $A"; echo "@@mesure-gros $G"
systemd-run -q --unit lorc-gros -p OOMPolicy=continue python3 "$REP/charge.py" gros $G 0 $G %s
sleep 3
systemd-run -q --unit lorc-petit -p OOMPolicy=continue python3 "$REP/charge.py" petit 0 20 4000
for i in $(seq 1 60); do [ -n "$(victime)" ] && break; sleep 1; done
echo "@@victime victime=$(victime)"; echo "@@portee portee=$(portee)"
echo "@@mesure-oom $(dmesg | tail -n +$((K0 + 1)) | grep -m1 'Killed process' | sed 's/^\[[^]]*\] //')"
''' % (adj if adj is not None else ''), global_=True))
        S[-1]['completer'] = completer_oom_systeme(adj)
    return S


def completer_overcommit(sc, mes):
    """Définitions du moteur construites sur les mesures du clone (RAM, engagement déjà fait)."""
    ram = mes['mesure-ram'] + 'K'
    defs = {}
    for mode, taille in (('mode0-petit', int(mes['mesure-ram']) * 8 // 10), ('mode0-grand', int(mes['mesure-ram']) * 15 // 10),
                         ('mode2-petit', int(mes['mesure-petit'])), ('mode2-grand', int(mes['mesure-grand']))):
        m = int(mode[4])
        mach = {'ram': ram, 'swap': 0}
        if m == 2:
            mach['engage'] = mes['mesure-engage'] + 'K'
        defs[mode] = {'machine': mach, 'sysctl': {'vm.overcommit_memory': m, 'vm.overcommit_ratio': 50},
                      'processus': [{'pid': 10, 'comm': 'python3', 'charge': {'reserve': '%dK' % taille}}], 'duree': 1}
    sc['moteur']['defs'] = defs


def completer_oom_systeme(adj):
    def comp(sc, mes):
        ram, dispo, gros = int(mes['mesure-ram']), int(mes['mesure-disponible']), int(mes['mesure-gros'])
        gp = {'pid': 10, 'comm': 'gros', 'cgroup': 'system.slice/lorc-gros.service', 'oom_policy': 'continue', 'charge': {'anon': '%dM' % gros}}
        if adj is not None:
            gp['oom_score_adj'] = adj
        sc['moteur']['defs'] = {'principal': {
            'machine': {'ram': '%dK' % ram, 'swap': 0, 'noyau': '%dK' % (ram - dispo)},
            'cgroups': [{'chemin': 'system.slice/lorc-gros.service', 'oom_policy': 'continue'},
                        {'chemin': 'system.slice/lorc-petit.service', 'oom_policy': 'continue'}],
            'processus': [gp, {'pid': 11, 'comm': 'petit', 'cgroup': 'system.slice/lorc-petit.service', 'depart': 3,
                               'charge': {'anon': [0, '+20M/s', '4000M']}}],
            'duree': 60}}
    return comp


def scenarios():
    return scenarios_fs() + scenarios_shell() + scenarios_proc() + scenarios_systemd() + scenarios_ressources()


# ---------------------------------------------------------------------------
# Déroulement
# ---------------------------------------------------------------------------
def script_vm(sc):
    g = sc['moteur']['genre']
    if 'vm' in sc:
        corps = sc['vm']
    elif g == 'fs':
        corps = vm_fs(sc['moteur'])
    elif g == 'shell':
        corps = vm_shell(sc['moteur'])
    elif g == 'systemd':
        corps = vm_systemd(sc['moteur'])
    else:
        raise ValueError('pas de script VM pour ' + sc['id'])
    return enveloppe(sc, corps)


def jouer(sc):
    t0 = time.time()
    res = {'id': sc['id'], 'titre': sc['titre'], 'famille': sc['famille'], 'genre': sc['moteur']['genre'],
           'clone': True, 'etat_global': bool(sc.get('global'))}
    try:
        script = script_vm(sc)
        rc, out, err = vm_script(script)
        rel = releves(out)
        if rc != 0 and not rel:
            raise RuntimeError('script VM en échec (%d) : %s' % (rc, err.strip()[-2000:]))
        if sc.get('completer'):
            sc['completer'](sc, rel)
        res['mesures'] = {k: v for k, v in rel.items() if k.startswith('mesure-') or k.startswith('releve-')}
        preds = harness(sc['moteur'])
        res['moteur'] = sc['moteur']
        res['sondes'] = []
        for p in preds:
            reel = rel.get(p['id'])
            s = {'id': p['id'], 'reel': reel if reel is not None else '(non relevé)', 'prediction': p['prediction']}
            s['verdict'] = 'identique' if reel == p['prediction'] else 'divergente'
            res['sondes'].append(s)
        n_div = sum(1 for s in res['sondes'] if s['verdict'] != 'identique')
        res['verdict'] = 'identique' if n_div == 0 else 'divergent'
        if err.strip():
            res['stderr_vm'] = err.strip()[-1500:]
    except Exception as e:  # noqa: BLE001 — tout échec devient un scénario en erreur, la suite continue
        res['verdict'] = 'erreur'
        res['erreur'] = str(e)
        res['moteur'] = sc['moteur']
        res['sondes'] = []
    res['duree_s'] = round(time.time() - t0, 1)
    return res


def preparer_clone():
    rc, out, err = subprocess.run([os.path.join(LAB, 'clone.sh'), PREFIXE], capture_output=True, text=True).returncode, '', ''
    if rc != 0:
        raise SystemExit('clone.sh %s a échoué (trois clones déjà ? réessayer plus tard)' % PREFIXE)
    rc, _, err = x_sh('sudo mkdir -p %s && sudo tee %s/sonde.py >/dev/null' % (BASE, BASE), inp=SONDE_PY)
    if rc != 0:
        raise SystemExit('copie de la sonde : ' + err)


def controle():
    rc, out, _ = vm_script(CONTROLE)
    return releves(out).get('controle', '?')


def environnement():
    rc, out, _ = x_sh('uname -r; systemctl --version | head -1; ls --version | head -1; ps --version; '
                      'bash --version | head -1; python3 --version; grep PRETTY /etc/os-release')
    return [l for l in out.strip().split('\n') if l]


def main():
    args = sys.argv[1:]
    tous = scenarios()
    if '--liste' in args:
        for sc in tous:
            print('%-28s %-11s %s' % (sc['id'], sc['moteur']['genre'], sc['titre']))
        print('%d scénarios' % len(tous))
        return 0
    voulus = args[args.index('--scenarios') + 1].split(',') if '--scenarios' in args else None
    precedents = {}
    if voulus and os.path.exists(OUT):
        with open(OUT, encoding='utf-8') as fh:
            precedents = {s['id']: s for s in json.load(fh).get('scenarios', [])}
    preparer_clone()
    resultats, controles = [], []
    try:
        for sc in tous:
            if voulus and not any(sc['id'].startswith(w) for w in voulus):
                if sc['id'] in precedents:
                    resultats.append(precedents[sc['id']])
                continue
            print('== %s : %s' % (sc['id'], sc['titre']), flush=True)
            r = jouer(sc)
            c = controle()
            if c != 'unites=0 montages=0 fichiers=0':
                r['reste_apres'] = c
            for s in r['sondes']:
                if s['verdict'] != 'identique':
                    print('   ≠ %s\n     réel       %r\n     prédiction %r' % (s['id'], s['reel'], s['prediction']))
            if r['verdict'] == 'erreur':
                print('   ERREUR ' + r['erreur'])
            resultats.append(r)
        env = environnement()
    finally:
        if '--garder' not in args:
            subprocess.run([os.path.join(LAB, 'drop.sh'), PREFIXE])
    sondes = [s for r in resultats for s in r['sondes']]
    doc = {
        'genere_le': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        'machine': 'clone jetable sb-linux-lorc de la VM de labo (lab/linux), un seul clone pour tous les scénarios',
        'environnement': env,
        'resume': {
            'scenarios': len(resultats),
            'sondes': len(sondes),
            'identiques': sum(1 for s in sondes if s['verdict'] == 'identique'),
            'divergentes': sum(1 for s in sondes if s['verdict'] != 'identique'),
            'familles': sorted({r['famille'] for r in resultats}),
            'scenarios_en_erreur': [r['id'] for r in resultats if r['verdict'] == 'erreur'],
            'restes': [r['id'] for r in resultats if r.get('reste_apres')],
        },
        'scenarios': resultats,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=1)
        fh.write('\n')
    r = doc['resume']
    print('\n%d scénarios, %d sondes : %d identiques, %d divergentes ; en erreur : %s'
          % (r['scenarios'], r['sondes'], r['identiques'], r['divergentes'], ', '.join(r['scenarios_en_erreur']) or 'aucun'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
