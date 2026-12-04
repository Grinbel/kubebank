#!/usr/bin/env python3
"""Oracle réseau de sysbank : le moteur du simulateur face au vrai noyau Linux.

Chaque scénario est une topologie du simulateur (même JSON que les exercices). Le script
la construit dans de vrais namespaces réseau (veth, ponts, VLAN, iptables, WireGuard,
GRE, IPIP, xfrm, BIND, OpenSSL, curl, HAProxy), lance les vraies commandes (ping,
traceroute, ip route get, nc, dig, getent, curl, openssl verify, tcpdump, conntrack,
iptables-save -c), puis demande au moteur ce qu'il prédit pour les mêmes sondes, dans
le même ordre. Les deux sorties sont ramenées à une forme canonique et comparées ligne
à ligne. Le résultat va dans verification/oracle-reseau.json ; tests/sim/oracle.test.js
le rejoue sans root pour qu'une régression du moteur se voie.

Usage (root nécessaire pour les namespaces) :

    sudo env "PATH=$PATH" python3 tools/oracle_netns.py [--scenarios s01,s05] [--liste]

  env "PATH=$PATH"  garde le PATH de l'utilisateur sous sudo (node peut venir de nvm) ;
  --scenarios       ne lance que les scénarios dont l'identifiant commence par ces préfixes ;
  --liste           affiche les scénarios sans rien lancer.

Tous les namespaces créés (préfixe « sbo- »), leurs processus, les fichiers de
/etc/netns/sbo-* et le dossier de travail de named sont supprimés à la fin, y compris
après une erreur ou un Ctrl-C.
"""
import datetime
import errno as errno_mod
import glob
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HARNESS = os.path.join(ROOT, 'tests', 'sim', 'oracle-harness.js')
OUT = os.path.join(ROOT, 'verification', 'oracle-reseau.json')
PREFIX = 'sbo-'
# Le profil AppArmor de named n'autorise l'écriture que sous /var/cache/bind.
NAMED_BASE = '/var/cache/bind/sysbank-oracle'
NODE = os.environ.get('NODE') or shutil.which('node') or 'node'

# ---------------------------------------------------------------------------
# Normalisations : motifs communs à Python (re) et à JavaScript (RegExp, drapeaux gm).
# ---------------------------------------------------------------------------
NORM_PING = [
    [r' time=[0-9.]+ ms', ''],
    [r'^rtt min/avg/max/mdev = .*$', ''],
    [r', time [0-9]+ms', ''],
    [r'\n[ \t]*\n', '\n'],
]
NORM_TRACE = [[r'  [0-9.]+ ms', '']]
NORM_ROUTE = [[r' uid [0-9]+', ''], [r'expires [0-9]+sec', 'expires Nsec']]
NORM_CURL = [[r'OpenSSL/[0-9.]+[a-z]*', 'OpenSSL'], [r'after [0-9]+ ms', 'after N ms']]


def apply_norm(text, norm):
    t = (text or '').replace('\r', '')
    for pat, rep in norm or []:
        t = re.sub(pat, rep, t, flags=re.M)
    t = '\n'.join(line.rstrip(' \t') for line in t.split('\n'))
    return t.strip('\n')


# ---------------------------------------------------------------------------
# Exécution
# ---------------------------------------------------------------------------
def run(cmd, ns=None, timeout=40, inp=None):
    """Lance une commande (liste ou chaîne shell), éventuellement dans un namespace."""
    if isinstance(cmd, str):
        cmd = ['sh', '-c', cmd]
    full = (['ip', 'netns', 'exec', ns] if ns else []) + cmd
    try:
        p = subprocess.run(full, input=inp, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired as e:
        out = e.stdout.decode() if isinstance(e.stdout, bytes) else (e.stdout or '')
        err = e.stderr.decode() if isinstance(e.stderr, bytes) else (e.stderr or '')
        return 124, out, err + '\n[délai dépassé]'


def must(cmd, ns=None, inp=None):
    rc, out, err = run(cmd, ns=ns, inp=inp)
    if rc != 0:
        raise RuntimeError('échec : %s%s\n%s%s' % ('[%s] ' % ns if ns else '', cmd, out, err))
    return out


def harness(req):
    p = subprocess.run([NODE, HARNESS], input=json.dumps(req), capture_output=True, text=True, timeout=120)
    if p.returncode != 0:
        raise RuntimeError('moteur : ' + p.stderr)
    return json.loads(p.stdout)


def version(cmd):
    rc, out, err = run(cmd)
    return ((out or err).strip().split('\n') or [''])[0]


# ---------------------------------------------------------------------------
# Programmes lancés dans les namespaces
# ---------------------------------------------------------------------------
SERVICES_PY = r'''
import json, os, socket, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
spec = json.loads(sys.argv[1]); logdir = sys.argv[2]; node = sys.argv[3]
def log(proto, port, peer):
    with open(os.path.join(logdir, '%s-%s-%s.log' % (node, proto, port)), 'a') as f:
        # Socket liée à :: : une source IPv4 arrive en adresse mappée ::ffff:a.b.c.d.
        f.write('%s:%s\n' % (str(peer[0]).replace('::ffff:', ''), peer[1]))
def tcp(s):
    fam = socket.AF_INET6 if ':' in s['bind'] else socket.AF_INET
    srv = socket.socket(fam); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind((s['bind'], s['port'])); srv.listen(64)
    while True:
        c, peer = srv.accept(); log('tcp', s['port'], peer)
        def serve(c=c):
            c.settimeout(3)
            try:
                while True:
                    d = c.recv(4096)
                    if not d: break
                    if s['type'] == 'echo': c.sendall(d)
            except Exception: pass
            c.close()
        threading.Thread(target=serve, daemon=True).start()
def udp(s):
    u = socket.socket(socket.AF_INET6 if ':' in s['bind'] else socket.AF_INET, socket.SOCK_DGRAM); u.bind((s['bind'], s['port']))
    while True:
        d, peer = u.recvfrom(65535); log('udp', s['port'], peer)
        if s['type'] == 'echo': u.sendto(d, peer)
def http(s):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def do_GET(self):
            log('tcp', s['port'], self.client_address)
            status, body = 200, s.get('body') or ('http tcp/%d' % s['port'])
            routes = s.get('routes')
            if routes:
                best = None
                for r in routes:
                    p = r.get('path', '/')
                    if self.path == p or self.path.startswith(p if p.endswith('/') else p + '/') or p == '/':
                        if best is None or len(p) > len(best.get('path', '/')): best = r
                if best is None: status, body = 404, 'Not Found'
                else: status, body = best.get('status', 200), best.get('body', body)
            xff = self.headers.get('X-Forwarded-For')
            if xff: body = body + ' xff=' + xff
            data = body.encode()
            self.send_response(status); self.send_header('Content-Length', str(len(data))); self.end_headers()
            self.wfile.write(data)
    ThreadingHTTPServer.allow_reuse_address = True
    ThreadingHTTPServer((s['bind'], s['port']), H).serve_forever()
for s in spec:
    fn = http if s['type'] == 'http' else (udp if s['proto'] == 'udp' else tcp)
    threading.Thread(target=fn, args=(s,), daemon=True).start()
print('pret', flush=True)
while True: time.sleep(3600)
'''

TCP_PROBE_PY = r'''
import errno, json, socket, sys, time
a = json.loads(sys.argv[1])
s = socket.socket(); s.settimeout(a['timeout'])
if a.get('sport'):
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('0.0.0.0', a['sport']))
try:
    s.connect((a['dst'], a['port'])); print('connecte', flush=True); time.sleep(0.3)
except socket.timeout:
    print('delai')
except OSError as e:
    print('erreur ' + errno.errorcode.get(e.errno, str(e.errno)))
s.close()
'''

UDP_PROBE_PY = r'''
import errno, json, socket, sys
a = json.loads(sys.argv[1])
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.settimeout(a['timeout'])
if a.get('sport'): s.bind(('0.0.0.0', a['sport']))
try:
    s.connect((a['dst'], a['port'])); s.send(b'x' * a['taille']); s.recv(65535); print('reponse')
except socket.timeout:
    print('delai')
except ConnectionRefusedError:
    print('refuse')
except OSError as e:
    print('erreur ' + errno.errorcode.get(e.errno, str(e.errno)))
'''


# ---------------------------------------------------------------------------
# Laboratoire : une topologie construite dans des namespaces
# ---------------------------------------------------------------------------
class Lab:
    def __init__(self, idx, work):
        self.idx = idx
        self.work = work
        self.created = []
        self.procs = []
        self.svc_procs = {}
        self.route_errors = {}
        self.netns_files = []
        self.named_dirs = []
        self.wgkeys = {}

    def ns(self, node):
        return '%s%02d-%s' % (PREFIX, self.idx, node)

    def sysctl(self, node, key, val):
        run(['sysctl', '-qw', '%s=%s' % (key, val)], ns=self.ns(node))

    def bg(self, node, cmd, log=None, cwd=None):
        out = open(log, 'w') if log else subprocess.DEVNULL
        p = subprocess.Popen(['ip', 'netns', 'exec', self.ns(node)] + cmd, stdout=out, stderr=subprocess.STDOUT,
                             start_new_session=True, cwd=cwd)
        self.procs.append(p)
        return p

    # ----- construction -----
    def build(self, prep):
        topo = prep['topologie']
        for n in topo['nodes']:
            ns = self.ns(n['id'])
            must(['ip', 'netns', 'add', ns])
            self.created.append(ns)
            for k, v in (('net.ipv6.conf.all.disable_ipv6', 1), ('net.ipv6.conf.default.disable_ipv6', 1),
                         ('net.ipv4.icmp_ratelimit', 0), ('net.ipv4.conf.all.rp_filter', 0),
                         ('net.ipv4.conf.default.rp_filter', 0), ('net.ipv4.ip_forward', 0)):
                self.sysctl(n['id'], k, v)
            must(['ip', '-n', ns, 'link', 'set', 'lo', 'up'])
        for i, l in enumerate(topo['links']):
            an, ai = l['a'].split(':', 1)
            bn, bi = l['b'].split(':', 1)
            ta, tb = 'sbo%da%d' % (self.idx, i), 'sbo%db%d' % (self.idx, i)
            must(['ip', 'link', 'add', ta, 'type', 'veth', 'peer', 'name', tb])
            for t, node, ifn in ((ta, an, ai), (tb, bn, bi)):
                must(['ip', 'link', 'set', t, 'netns', self.ns(node)])
                must(['ip', '-n', self.ns(node), 'link', 'set', t, 'name', ifn])
        for n in topo['nodes']:
            if n['type'] == 'switch':
                self.build_switch(n, topo)
        for n in topo['nodes']:
            if n['type'] != 'switch':
                self.build_node(n, prep)

    def build_switch(self, n, topo):
        ns = self.ns(n['id'])
        linked = set()
        for l in topo['links']:
            for e in (l['a'], l['b']):
                node, ifn = e.split(':', 1)
                if node == n['id']:
                    linked.add(ifn)
        must(['ip', '-n', ns, 'link', 'add', 'br0', 'type', 'bridge', 'vlan_filtering', '1', 'stp_state', '0'])
        must(['ip', '-n', ns, 'link', 'set', 'br0', 'up'])
        for p in n['ports']:
            if p['name'] not in linked:
                continue
            must(['ip', '-n', ns, 'link', 'set', p['name'], 'master', 'br0'])
            must(['ip', '-n', ns, 'link', 'set', p['name'], 'mtu', str(p['mtu']), 'up'])
            br = ['ip', 'netns', 'exec', ns, 'bridge', 'vlan']
            if p['mode'] == 'access':
                if p['vlan'] != 1:
                    must(br + ['del', 'dev', p['name'], 'vid', '1'])
                    must(br + ['add', 'dev', p['name'], 'vid', str(p['vlan']), 'pvid', 'untagged'])
            else:
                vl = p.get('vlans', 'all')
                if vl == 'all':
                    must(br + ['add', 'dev', p['name'], 'vid', '2-4094'])
                else:
                    for v in vl:
                        if v != 1:
                            must(br + ['add', 'dev', p['name'], 'vid', str(v)])
                nat = p.get('native', 1)
                if nat != 1:
                    must(br + ['del', 'dev', p['name'], 'vid', '1'])
                    if nat is not None:
                        must(br + ['add', 'dev', p['name'], 'vid', str(nat), 'pvid', 'untagged'])

    def wg_key(self, label):
        if label not in self.wgkeys:
            priv = must(['wg', 'genkey']).strip()
            pub = must(['wg', 'pubkey'], inp=priv + '\n').strip()
            self.wgkeys[label] = (priv, pub)
        return self.wgkeys[label]

    def build_node(self, n, prep):
        nid = n['id']
        ns = self.ns(nid)
        ip = ['ip', '-n', ns]
        for itf in n['interfaces']:
            kind, name = itf['kind'], itf['name']
            if kind == 'lo':
                for a in itf['addresses']:
                    if a != '127.0.0.1/8':
                        must(ip + ['addr', 'add', a, 'dev', 'lo'])
                continue
            if kind == 'vlan':
                must(ip + ['link', 'add', 'link', itf['parent'], 'name', name, 'type', 'vlan', 'id', str(itf['vlan'])])
            elif kind in ('gre', 'ipip'):
                cmd = ip + ['tunnel', 'add', name, 'mode', kind, 'remote', itf['remote']]
                if itf.get('local'):
                    cmd += ['local', itf['local']]
                cmd += ['ttl', str(itf['ttl']) if itf.get('ttl') else 'inherit']
                must(cmd)
            elif kind == 'wireguard':
                must(ip + ['link', 'add', name, 'type', 'wireguard'])
                priv, _ = self.wg_key(itf['privateKey'])
                kf = os.path.join(self.work, '%s-%s.key' % (nid, name))
                with open(kf, 'w') as f:
                    f.write(priv + '\n')
                cmd = ['wg', 'set', name, 'private-key', kf]
                if itf.get('listenPort'):
                    cmd += ['listen-port', str(itf['listenPort'])]
                for p in itf.get('peers', []):
                    cmd += ['peer', self.wg_key(p['publicKey'])[1]]
                    if p.get('endpoint'):
                        cmd += ['endpoint', p['endpoint']]
                    cmd += ['allowed-ips', ','.join(p.get('allowedIPs', []))]
                    if p.get('persistentKeepalive'):
                        cmd += ['persistent-keepalive', str(p['persistentKeepalive'])]
                must(cmd, ns=ns)
            if itf.get('mac'):
                must(ip + ['link', 'set', name, 'address', itf['mac']])
            must(ip + ['link', 'set', name, 'mtu', str(itf['mtu'])])
            if itf.get('up', True):
                must(ip + ['link', 'set', name, 'up'])
            for a in itf['addresses']:
                must(ip + ['addr', 'add', a, 'dev', name])
        fwd = 1 if n.get('ipForward') else 0
        self.sysctl(nid, 'net.ipv4.ip_forward', fwd)
        rp = n.get('rpFilter', 0)
        self.sysctl(nid, 'net.ipv4.conf.all.rp_filter', rp)
        for itf in n['interfaces']:
            self.sysctl(nid, 'net.ipv4.conf.%s.rp_filter' % itf['name'].replace('.', '/'), rp)
        errs = []
        for r in prep['routes'].get(nid, []):
            rc, out, err = run(ip + ['route', 'add'] + r['spec'].split())
            if rc != 0:
                errs.append('%s: %s' % (r['champ'], (err or out).strip()))
        self.route_errors[nid] = '\n'.join(errs)
        if nid in prep['iptables']:
            must(['iptables-restore'], ns=ns, inp=prep['iptables'][nid]['texte'])
        if n.get('ipsec'):
            self.build_ipsec(n)
        self.build_dns_client(n)
        self.start_services(n)

    def build_ipsec(self, n):
        ns = self.ns(n['id'])
        for st in n['ipsec'].get('states', []):
            spi = int(str(st['spi']), 16) if str(st['spi']).startswith('0x') else int(st['spi'])
            key = '0x' + ('%08x' % spi) * 5  # 128 bits de clé + 32 bits de sel, déterministe
            must(['ip', 'xfrm', 'state', 'add', 'src', st['src'], 'dst', st['dst'], 'proto', 'esp', 'spi', '0x%08x' % spi,
                  'mode', st.get('mode', 'tunnel'), 'aead', 'rfc4106(gcm(aes))', key, '128'], ns=ns)
        for p in n['ipsec'].get('policies', []):
            cmd = ['ip', 'xfrm', 'policy', 'add', 'src', p.get('src', '0.0.0.0/0'), 'dst', p.get('dst', '0.0.0.0/0')]
            if p.get('proto') and p['proto'] != 'any':
                cmd += ['proto', p['proto']]
            cmd += ['dir', p['dir'], 'priority', str(p.get('priority', 0))]
            if p.get('action') == 'block':
                cmd += ['action', 'block']
            if p.get('tmpl'):
                t = p['tmpl']
                cmd += ['tmpl', 'src', t['src'], 'dst', t['dst'], 'proto', 'esp', 'mode', t.get('mode', 'tunnel')]
            must(cmd, ns=ns)

    def build_dns_client(self, n):
        d = n.get('dns') or {}
        if not (d.get('nameservers') or d.get('hosts') or d.get('search')):
            return
        base = os.path.join('/etc/netns', self.ns(n['id']))
        os.makedirs(base, exist_ok=True)
        self.netns_files.append(base)
        lines = ['nameserver %s' % s for s in d.get('nameservers', [])]
        if d.get('search'):
            lines.append('search ' + ' '.join(d['search']))
        lines.append('options ndots:%d timeout:%d attempts:%d' % (d.get('ndots', 1), d.get('timeout', 5), d.get('attempts', 2)))
        with open(os.path.join(base, 'resolv.conf'), 'w') as f:
            f.write('\n'.join(lines) + '\n')
        hosts = ['127.0.0.1 localhost']
        for h in d.get('hosts', []):
            hosts.append(h if isinstance(h, str) else h['ip'] + ' ' + ' '.join(h.get('names', [])))
        with open(os.path.join(base, 'hosts'), 'w') as f:
            f.write('\n'.join(hosts) + '\n')
        with open(os.path.join(base, 'nsswitch.conf'), 'w') as f:
            f.write('hosts: ' + ' '.join(d.get('nsswitch', ['files', 'dns'])) + '\n')

    def start_services(self, n):
        simple = []
        for s in n.get('services', []):
            t = s.get('type', 'generic')
            if t == 'dns':
                self.start_named(n, s)
            elif t in ('generic', 'echo') or (t == 'http' and not s.get('tls')):
                port = s.get('port') or 80
                simple.append({'type': t, 'proto': s.get('proto', 'tcp'), 'port': int(port), 'bind': s.get('bind', '0.0.0.0'),
                               'body': s.get('body'), 'routes': s.get('routes')})
        if simple:
            log = os.path.join(self.work, 'svc-%s.out' % n['id'])
            p = self.bg(n['id'], ['python3', '-I', os.path.join(self.work, 'services.py'), json.dumps(simple), self.work, n['id']], log=log)
            self.svc_procs[n['id']] = p
            for _ in range(50):
                if os.path.exists(log) and 'pret' in open(log).read():
                    break
                time.sleep(0.1)

    def stop_services(self, node):
        p = self.svc_procs.pop(node, None)
        if p:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()

    def start_named(self, n, s):
        d = os.path.join(NAMED_BASE, self.ns(n['id']))
        os.makedirs(d, exist_ok=True)
        self.named_dirs.append(d)
        addrs = [a.split('/')[0] for i in n['interfaces'] if i['kind'] != 'lo' for a in i['addresses']]
        zones = []
        for k, z in enumerate(s.get('zones', [])):
            m = re.search(r'^\$ORIGIN\s+(\S+)', z, re.M)
            origin = m.group(1) if m else '.'
            with open(os.path.join(d, 'z%d.zone' % k), 'w') as f:
                f.write(z + '\n')
            zones.append('zone "%s" { type primary; file "z%d.zone"; };' % (origin, k))
        rec = bool(s.get('recursion') or s.get('forwarders'))
        opts = ['directory "%s";' % d, 'pid-file none;', 'listen-on { %s; };' % '; '.join(addrs), 'listen-on-v6 { none; };',
                'recursion %s;' % ('yes' if rec else 'no'), 'dnssec-validation no;', 'minimal-responses no-auth-recursive;', 'notify no;',
                'check-integrity no;', 'qname-minimization off;', 'empty-zones-enable no;']
        if rec:
            allow = s.get('allowRecursion') or ['any']
            opts.append('allow-recursion { %s; };' % '; '.join(allow))
            opts.append('allow-query-cache { %s; };' % '; '.join(allow))
        if s.get('forwarders'):
            opts.append('forwarders { %s; }; forward only;' % '; '.join(s['forwarders']))
        if s.get('roots'):
            hints = []
            for r in s['roots']:
                name = r['name'].rstrip('.') + '.'
                hints.append('.\t3600000\tNS\t%s' % name)
                hints.append('%s\t3600000\tA\t%s' % (name, r['ip']))
            with open(os.path.join(d, 'root.hints'), 'w') as f:
                f.write('\n'.join(hints) + '\n')
            zones.append('zone "." { type hint; file "root.hints"; };')
        conf = 'options {\n  %s\n};\ncontrols { };\n%s\n' % ('\n  '.join(opts), '\n'.join(zones))
        cf = os.path.join(d, 'named.conf')
        with open(cf, 'w') as f:
            f.write(conf)
        log = os.path.join(d, 'named.log')
        self.bg(n['id'], ['named', '-4', '-g', '-c', cf], log=log)
        for _ in range(100):
            if os.path.exists(log) and 'running' in open(log).read():
                return
            time.sleep(0.1)
        raise RuntimeError('named ne démarre pas sur %s :\n%s' % (n['id'], open(log).read()[-2000:]))

    def cleanup(self):
        for p in self.procs:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            try:
                p.wait(timeout=5)
            except Exception:
                pass
        for ns in self.created:
            kill_netns(ns)
        for d in self.netns_files:
            shutil.rmtree(d, ignore_errors=True)
        for d in self.named_dirs:
            shutil.rmtree(d, ignore_errors=True)


def kill_netns(ns):
    rc, out, _ = run(['ip', 'netns', 'pids', ns])
    for pid in out.split():
        try:
            os.kill(int(pid), signal.SIGKILL)
        except (ProcessLookupError, ValueError):
            pass
    run(['ip', 'netns', 'del', ns])


def cleanup_all():
    rc, out, _ = run(['ip', 'netns', 'list'])
    for line in out.split('\n'):
        name = line.split(' ')[0].strip()
        if name.startswith(PREFIX):
            kill_netns(name)
    for d in glob.glob('/etc/netns/' + PREFIX + '*'):
        shutil.rmtree(d, ignore_errors=True)
    shutil.rmtree(NAMED_BASE, ignore_errors=True)


# ---------------------------------------------------------------------------
# Sondes réelles et mise en forme canonique (miroir de tests/sim/oracle-harness.js)
# ---------------------------------------------------------------------------
def ping_cmd(args, s):
    o = args[2] if len(args) > 2 else {}
    cmd = ['ping', '-n', '-c', str(o.get('count', 1)), '-W', str(s.get('attente', 4))]
    if 'size' in o:
        cmd += ['-s', str(o['size'])]
    if 'ttl' in o:
        cmd += ['-t', str(o['ttl'])]
    if 'pmtudisc' in o:
        cmd += ['-M', o['pmtudisc']]
    if 'src' in o:
        cmd += ['-I', o['src']]
    return cmd + [args[1]]


def parse_arp(out, iface):
    res = []
    for line in out.split('\n'):
        t = line.split()
        if len(t) < 3 or 'dev' not in t:
            continue
        dev = t[t.index('dev') + 1]
        if iface and dev != iface:
            continue
        if 'lladdr' in t:
            res.append('%s %s %s' % (dev, t[0], t[t.index('lladdr') + 1]))
        elif t[-1] in ('FAILED', 'INCOMPLETE'):
            res.append('%s %s %s' % (dev, t[0], t[-1]))
    return '\n'.join(sorted(res))


def parse_fdb(out):
    res = []
    for line in out.split('\n'):
        t = line.split()
        if not t or 'permanent' in t or 'self' in t or 'dev' not in t:
            continue
        vlan = t[t.index('vlan') + 1] if 'vlan' in t else '1'
        res.append('%s %s vlan %s' % (t[t.index('dev') + 1], t[0], vlan))
    return '\n'.join(sorted(res))


def parse_conntrack(out):
    res = []
    for line in out.split('\n'):
        t = line.split()
        if len(t) < 3 or t[0] not in ('tcp', 'udp', 'icmp'):
            continue
        kv = [x.split('=', 1) for x in t if '=' in x]
        src = [v for k, v in kv if k == 'src']
        dst = [v for k, v in kv if k == 'dst']
        sp = [v for k, v in kv if k == 'sport']
        dp = [v for k, v in kv if k == 'dport']
        if len(src) < 2:
            continue
        if t[0] == 'icmp':
            res.append('icmp %s>%s | %s>%s' % (src[0], dst[0], src[1], dst[1]))
        else:
            res.append('%s %s:%s>%s:%s | %s:%s>%s:%s' % (t[0], src[0], sp[0], dst[0], dp[0], src[1], sp[1], dst[1], dp[1]))
    return '\n'.join(sorted(res))


def parse_counters(out, wanted):
    table = None
    c = {}
    for line in out.split('\n'):
        if line.startswith('*'):
            table = line[1:].strip()
        m = re.match(r'^:(\S+) (\S+) \[(\d+):\d+\]', line)
        if m:
            c.setdefault(table + '/' + m.group(1), {'regles': [], 'politique': 0})['politique'] = int(m.group(3)) if m.group(2) != '-' else 0
        m = re.match(r'^\[(\d+):\d+\] -A (\S+)', line)
        if m:
            c.setdefault(table + '/' + m.group(2), {'regles': [], 'politique': 0})['regles'].append(int(m.group(1)))
    res = []
    for w in wanted:
        tc, idx = w.split('#')
        e = c.get(tc, {'regles': [], 'politique': 0})
        if idx == 'pol':
            v = e['politique']
        else:
            k = int(idx) - 1
            v = e['regles'][k] if k < len(e['regles']) else 0
        res.append('%s=%d' % (w, v))
    return '\n'.join(res)


CAPTURE_RE = re.compile(r'^\d+:\d+:\d+\.\d+ IP \(tos \S+, ttl (\d+), id \d+, offset \d+, flags \[([^\]]*)\], '
                        r'proto \S+ \((\d+)\), length (\d+)\)\n\s+(\d+\.\d+\.\d+\.\d+)(?:\.\d+)? > (\d+\.\d+\.\d+\.\d+)(?:\.\d+)?:', re.M)


def parse_capture(out):
    res = []
    for m in CAPTURE_RE.finditer(out):
        ttl, flags, proto, length, src, dst = m.groups()
        res.append('%s>%s ttl=%s df=%d proto=%s longueur=%s' % (src, dst, ttl, 1 if 'DF' in flags else 0, proto, length))
    return '\n'.join(res)


def parse_dig(out, keep_ttl):
    if 'timed out' in out and 'status:' not in out:
        return 'statut=DELAI'
    m = re.search(r'status: (\w+)', out)
    f = re.search(r';; flags: ([^;]*);', out)
    if not m:
        return 'statut=?'
    res = ['statut=%s drapeaux=%s' % (m.group(1), f.group(1).strip() if f else '')]
    sec = None
    names = {'ANSWER': 'REPONSE', 'AUTHORITY': 'AUTORITE', 'ADDITIONAL': 'ADDITIONNEL'}
    for line in out.split('\n'):
        h = re.match(r';; (\w+) SECTION:', line)
        if h:
            sec = names.get(h.group(1))
            continue
        if not line.strip() or line.startswith(';'):
            if not line.strip():
                sec = None if sec and line == '' else sec
            continue
        if sec:
            t = line.split()
            res.append('%s %s %s %s %s' % (sec, t[0].lower(), t[1] if keep_ttl else '-', t[3], ' '.join(t[4:]).lower()))
    return '\n'.join(res)


def parse_tls(out):
    m = re.search(r'error (\d+) at (\d+) depth lookup', out)
    if m:
        return 'erreur=%s profondeur=%s' % (m.group(1), m.group(2))
    return 'OK' if re.search(r': OK\s*$', out, re.M) else out.strip()


class Prober:
    def __init__(self, lab, sc):
        self.lab = lab
        self.sc = sc

    def logpath(self, node, proto, port):
        return os.path.join(self.lab.work, '%s-%s-%s.log' % (node, proto, port))

    def real(self, s):
        """Renvoie (commande, sortie brute, forme canonique avant normalisation)."""
        t = s['type']
        a = s.get('args', [])
        lab = self.lab
        if t == 'avance':
            time.sleep(min(s['secondes'], s.get('attente_reelle', s['secondes'])))
            return 'sleep %s' % s['secondes'], '', ''
        if t == 'retirer-service':
            lab.stop_services(s['noeud'])
            time.sleep(s.get('attente_reelle', 1.5))
            return 'arrêt du service %s:%s' % (s['noeud'], s['port']), '', ''
        if t == 'ping':
            cmd = ping_cmd(a, s)
            rc, out, err = run(' '.join(cmd) + ' 2>&1', ns=lab.ns(a[0]))
            return ' '.join(cmd), out, out
        if t == 'traceroute':
            o = a[2] if len(a) > 2 else {}
            cmd = ['traceroute', '-n', '-q', '1', '-N', '1', '-w', '2', '-m', str(o.get('maxHops', 30))]
            if o.get('proto') == 'icmp':
                cmd.append('-I')
            if o.get('proto') == 'tcp':
                cmd.append('-T')
            if o.get('firstTtl'):
                cmd += ['-f', str(o['firstTtl'])]
            cmd.append(a[1])
            rc, out, err = run(' '.join(cmd) + ' 2>&1', ns=lab.ns(a[0]), timeout=120)
            return ' '.join(cmd), out, out
        if t == 'route-get':
            o = a[2] if len(a) > 2 else {}
            cmd = ['ip', 'route', 'get', a[1]]
            if o.get('from'):
                cmd += ['from', o['from']]
            if o.get('iif'):
                cmd += ['iif', o['iif']]
            rc, out, err = run(' '.join(cmd) + ' 2>&1', ns=lab.ns(a[0]))
            return ' '.join(cmd), out, out
        if t == 'nc':
            o = a[3] if len(a) > 3 else {}
            cmd = ['nc', '-z', '-v', '-w', str(int(o.get('timeout', 2))), a[1], str(a[2])]
            rc, out, err = run(' '.join(cmd) + ' 2>&1', ns=lab.ns(a[0]))
            return ' '.join(cmd), out, out
        if t == 'tcp':
            o = a[3] if len(a) > 3 else {}
            spec = {'dst': a[1], 'port': a[2], 'sport': o.get('sport'), 'timeout': o.get('timeout', 2)}
            log = self.logpath(s.get('serveur', ''), 'tcp', s.get('port_serveur', a[2]))
            before = open(log).read().split() if os.path.exists(log) else []
            rc, out, err = run(['python3', '-I', '-c', TCP_PROBE_PY, json.dumps(spec)], ns=lab.ns(a[0]))
            res = out.strip()
            if res == 'connecte':
                seen = '?'
                for _ in range(20):
                    after = open(log).read().split() if os.path.exists(log) else []
                    if len(after) > len(before):
                        seen = after[-1].split(':')[0]
                        break
                    time.sleep(0.05)
                canon = 'etat=connecte source_vue=' + seen
            elif res.startswith('erreur'):
                canon = 'etat=erreur errno=' + res.split()[1]
            else:
                canon = 'etat=delai'
            return 'connexion TCP python %s' % json.dumps(spec), out + err, canon
        if t == 'udp':
            o = a[3] if len(a) > 3 else {}
            spec = {'dst': a[1], 'port': a[2], 'sport': o.get('sport'), 'timeout': 2, 'taille': o.get('taille', 32)}
            rc, out, err = run(['python3', '-I', '-c', UDP_PROBE_PY, json.dumps(spec)], ns=lab.ns(a[0]))
            res = out.strip()
            canon = {'reponse': 'etat=reponse', 'refuse': 'etat=refuse', 'delai': 'etat=delai'}.get(res)
            if canon is None:
                canon = 'etat=erreur errno=' + (res.split()[1] if len(res.split()) > 1 else res)
            return 'datagramme UDP python %s' % json.dumps(spec), out + err, canon
        if t == 'arp':
            rc, out, err = run(['ip', '-4', 'neigh', 'show'], ns=lab.ns(s['noeud']))
            return 'ip -4 neigh show', out, parse_arp(out, s.get('interface'))
        if t == 'fdb':
            rc, out, err = run(['bridge', 'fdb', 'show', 'br', 'br0'], ns=lab.ns(s['noeud']))
            return 'bridge fdb show br br0', out, parse_fdb(out)
        if t == 'conntrack':
            rc, out, err = run(['conntrack', '-L'], ns=lab.ns(s['noeud']))
            return 'conntrack -L', out, parse_conntrack(out)
        if t == 'compteurs':
            rc, out, err = run(['iptables-save', '-c'], ns=lab.ns(s['noeud']))
            return 'iptables-save -c', out, parse_counters(out, s['chaines'])
        if t == 'pmtu':
            rc, out, err = run(['ip', 'route', 'get', s['destination']], ns=lab.ns(s['noeud']))
            m = re.search(r' mtu (\d+)', out)
            return 'ip route get ' + s['destination'], out, 'pmtu %s=%s' % (s['destination'], m.group(1) if m else '-')
        if t == 'capture':
            log = os.path.join(lab.work, 'capture-%s.txt' % s['id'])
            cmd = ['tcpdump', '-n', '-v', '-l', '-i', s['interface'], s.get('filtre', 'ip')]
            p = subprocess.Popen(['ip', 'netns', 'exec', lab.ns(s['noeud'])] + cmd, stdout=open(log, 'w'),
                                 stderr=subprocess.PIPE, text=True, start_new_session=True)
            lab.procs.append(p)
            os.set_blocking(p.stderr.fileno(), False)
            buf = ''
            for _ in range(50):
                try:
                    buf += p.stderr.read() or ''
                except (TypeError, BlockingIOError):
                    pass
                if 'listening on' in buf:
                    break
                time.sleep(0.1)
            inner = dict(s['sonde'])
            inner.setdefault('id', s['id'] + '-interne')
            icmd, iraw, _ = self.real(inner)
            time.sleep(0.5)
            os.killpg(p.pid, signal.SIGINT)
            p.wait(timeout=5)
            out = open(log).read()
            return ' '.join(cmd) + ' pendant : ' + icmd, out, parse_capture(out)
        if t == 'routes':
            rc, out, err = run(['ip', 'route', 'show'], ns=lab.ns(s['noeud']))
            lines = sorted(re.sub(r'\s+', ' ', x).strip() for x in out.split('\n') if x.strip())
            return 'ip route show', out, '\n'.join(lines)
        if t == 'route-erreurs':
            return 'ip route add (chaque route de la topologie)', lab.route_errors.get(s['noeud'], ''), lab.route_errors.get(s['noeud'], '')
        if t == 'dig':
            o = a[3] if len(a) > 3 else {}
            cmd = ['dig', '+noedns', '+nocookie', '+tries=1', '+time=2']
            if o.get('norecurse'):
                cmd.append('+norecurse')
            if o.get('server'):
                cmd.append('@' + o['server'])
            cmd += [a[1], a[2]]
            rc, out, err = run(cmd, ns=lab.ns(a[0]))
            return ' '.join(cmd), out + err, parse_dig(out + err, s.get('ttl', True))
        if t == 'getent':
            o = a[2] if len(a) > 2 else {}
            cmd = ['getent', 'hosts' if o.get('mode') == 'hosts' else 'ahostsv4', a[1]]
            rc, out, err = run(cmd, ns=lab.ns(a[0]))
            lines = [re.sub(r'[ \t]+$', '', x) for x in out.split('\n')]
            return ' '.join(cmd), out, '\n'.join(lines)
        if t == 'http':
            o = a[2] if len(a) > 2 else {}
            body = os.path.join(lab.work, 'corps-%s' % s['id'])
            cmd = ['curl', '-sS', '-o', body, '-w', '%{http_code}', '--connect-timeout', '2', '-m', '5']
            for h, addr in (o.get('resolve') or {}).items():
                port = re.match(r'https?://[^/:]+(?::(\d+))?', a[1]).group(1) or ('443' if a[1].startswith('https') else '80')
                cmd += ['--resolve', '%s:%s:%s' % (h, port, addr)]
            if s.get('cacert'):
                cmd += ['--cacert', s['cacert']]
            if o.get('insecure'):
                cmd.append('-k')
            cmd.append(a[1])
            rc, out, err = run(cmd, ns=lab.ns(a[0]))
            if rc != 0:
                first = next((x for x in err.split('\n') if x.startswith('curl: (')), err.strip())
                canon = 'erreur=' + first
            else:
                corps = open(body).read().strip() if os.path.exists(body) else ''
                canon = 'statut=%s' % out.strip() + ('' if s.get('corps') is False else ' corps=' + corps)
            return ' '.join(cmd), out + err, canon
        if t == 'tls':
            v = s['verif']
            files = self.sc['_certfiles']
            cmd = ['openssl', 'verify', '-no-CApath', '-no-CAstore']
            trust = v.get('trust', [])
            if trust:
                tf = os.path.join(lab.work, 'trust-%s.pem' % s['id'])
                with open(tf, 'w') as f:
                    for c in trust:
                        f.write(open(files[c]).read())
                cmd += ['-CAfile', tf]
            else:
                cmd += ['-no-CAfile']
            if v.get('chain'):
                uf = os.path.join(lab.work, 'chaine-%s.pem' % s['id'])
                with open(uf, 'w') as f:
                    for c in v['chain']:
                        f.write(open(files[c]).read())
                cmd += ['-untrusted', uf]
            when = s.get('date') or self.sc['date']
            epoch = int(datetime.datetime.fromisoformat(when.replace('Z', '+00:00')).timestamp())
            cmd += ['-attime', str(epoch), files[v['leaf']]]
            rc, out, err = run(cmd)
            return ' '.join(cmd), out + err, parse_tls(out + err)
        raise ValueError('sonde inconnue : ' + t)


# ---------------------------------------------------------------------------
# Certificats (python cryptography) pour les scénarios TLS
# ---------------------------------------------------------------------------
def make_certs(specs, work):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID
    import ipaddress
    keys, certs, files = {}, {}, {}
    for c in specs:
        keys[c['id']] = ec.generate_private_key(ec.SECP256R1())
    by = {c['id']: c for c in specs}
    for c in specs:
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, c['cn'])])
        iss_id = c.get('issuer') or c['id']
        iss_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, by[iss_id]['cn'])])
        b = (x509.CertificateBuilder().subject_name(name).issuer_name(iss_name).public_key(keys[c['id']].public_key())
             .serial_number(x509.random_serial_number())
             .not_valid_before(datetime.datetime.fromisoformat(c['notBefore'].replace('Z', '+00:00')))
             .not_valid_after(datetime.datetime.fromisoformat(c['notAfter'].replace('Z', '+00:00')))
             .add_extension(x509.BasicConstraints(ca=bool(c.get('ca')), path_length=None), critical=True))
        if c.get('ca'):
            b = b.add_extension(x509.KeyUsage(digital_signature=True, content_commitment=False, key_encipherment=False,
                                              data_encipherment=False, key_agreement=False, key_cert_sign=True, crl_sign=True,
                                              encipher_only=False, decipher_only=False), critical=True)
        sans = []
        for s in c.get('san', []):
            if s.startswith('IP:'):
                sans.append(x509.IPAddress(ipaddress.ip_address(s[3:])))
            else:
                sans.append(x509.DNSName(s.replace('DNS:', '')))
        if sans:
            b = b.add_extension(x509.SubjectAlternativeName(sans), critical=False)
        cert = b.sign(keys[iss_id], hashes.SHA256())
        certs[c['id']] = cert
        f = os.path.join(work, 'cert-%s.pem' % c['id'])
        with open(f, 'wb') as fh:
            fh.write(cert.public_bytes(serialization.Encoding.PEM))
        with open(os.path.join(work, 'cert-%s.key' % c['id']), 'wb') as fh:
            fh.write(keys[c['id']].private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                 serialization.NoEncryption()))
        files[c['id']] = f
    return files


def engine_pki(specs):
    out = []
    for c in specs:
        e = {'id': c['id'], 'subject': 'CN=' + c['cn'], 'san': c.get('san', []), 'ca': bool(c.get('ca')),
             'notBefore': c['notBefore'], 'notAfter': c['notAfter']}
        if c.get('issuer'):
            e['issuer'] = c['issuer']
        out.append(e)
    return out


CERTS = [
    {'id': 'racine', 'cn': 'Racine sysbank', 'ca': True, 'notBefore': '2020-01-01T00:00:00Z', 'notAfter': '2040-01-01T00:00:00Z'},
    {'id': 'inter', 'cn': 'Intermediaire sysbank', 'ca': True, 'issuer': 'racine', 'notBefore': '2020-01-01T00:00:00Z', 'notAfter': '2035-01-01T00:00:00Z'},
    {'id': 'www', 'cn': 'www.example.test', 'san': ['DNS:www.example.test'], 'issuer': 'inter', 'notBefore': '2026-01-01T00:00:00Z', 'notAfter': '2028-01-01T00:00:00Z'},
    {'id': 'api', 'cn': 'api.example.test', 'san': ['DNS:api.example.test'], 'issuer': 'racine', 'notBefore': '2026-01-01T00:00:00Z', 'notAfter': '2028-01-01T00:00:00Z'},
    {'id': 'expire', 'cn': 'www.example.test (expire)', 'san': ['DNS:www.example.test'], 'issuer': 'inter', 'notBefore': '2025-01-01T00:00:00Z', 'notAfter': '2026-01-01T00:00:00Z'},
    {'id': 'futur', 'cn': 'www.example.test (futur)', 'san': ['DNS:www.example.test'], 'issuer': 'inter', 'notBefore': '2027-06-01T00:00:00Z', 'notAfter': '2029-01-01T00:00:00Z'},
    {'id': 'pasac', 'cn': 'Pas une autorite', 'ca': False, 'issuer': 'racine', 'notBefore': '2020-01-01T00:00:00Z', 'notAfter': '2035-01-01T00:00:00Z'},
    {'id': 'parpasac', 'cn': 'www.example.test (par pasac)', 'san': ['DNS:www.example.test'], 'issuer': 'pasac', 'notBefore': '2026-01-01T00:00:00Z', 'notAfter': '2028-01-01T00:00:00Z'},
    {'id': 'auto', 'cn': 'auto.example.test', 'san': ['DNS:auto.example.test'], 'notBefore': '2026-01-01T00:00:00Z', 'notAfter': '2028-01-01T00:00:00Z'},
    {'id': 'joker', 'cn': 'joker', 'san': ['DNS:*.apps.example.test'], 'issuer': 'inter', 'notBefore': '2026-01-01T00:00:00Z', 'notAfter': '2028-01-01T00:00:00Z'},
]


# ---------------------------------------------------------------------------
# Topologies et scénarios
# ---------------------------------------------------------------------------
def itf(name, *addrs, **kw):
    d = {'name': name, 'addresses': list(addrs)}
    d.update(kw)
    return d


def hote(nid, cidr, gw=None, x=0, y=0, **kw):
    n = {'id': nid, 'x': x, 'y': y, 'interfaces': [itf('eth0', cidr)], 'routes': []}
    if gw:
        n['routes'].append({'to': 'default', 'via': gw})
    n.update(kw)
    return n


def lien(a, b):
    return {'a': a, 'b': b}


def deux_reseaux():
    return {'nodes': [
        hote('h1', '10.0.1.10/24', '10.0.1.1', 80, 120),
        {'id': 'r1', 'type': 'router', 'x': 260, 'y': 120, 'interfaces': [itf('eth0', '10.0.1.1/24'), itf('eth1', '10.0.2.1/24')]},
        hote('h2', '10.0.2.10/24', '10.0.2.1', 440, 120, services=[{'proto': 'tcp', 'port': 80}, {'type': 'echo', 'proto': 'udp', 'port': 7}]),
    ], 'links': [lien('h1:eth0', 'r1:eth0'), lien('r1:eth1', 'h2:eth0')]}


def node(t, nid):
    return next(n for n in t['nodes'] if n['id'] == nid)


def triangle(fw_rules, srv_services=None, srv_default=True):
    srv = hote('srv', '203.0.113.80/24', '203.0.113.1' if srv_default else None, 440, 120,
               services=srv_services if srv_services is not None else [{'proto': 'tcp', 'port': 80}, {'type': 'echo', 'proto': 'udp', 'port': 7}])
    return {'nodes': [
        hote('client', '192.168.1.10/24', '192.168.1.1', 80, 120, services=[{'proto': 'tcp', 'port': 80}]),
        {'id': 'fw', 'type': 'firewall', 'x': 260, 'y': 120, 'interfaces': [itf('eth0', '192.168.1.1/24'), itf('eth1', '203.0.113.1/24')], 'firewall': fw_rules},
        srv,
    ], 'links': [lien('client:eth0', 'fw:eth0'), lien('fw:eth1', 'srv:eth0')]}


# ip_error (net/ipv4/route.c) limite les « destination unreachable » d'un routeur à une
# par seconde et par source, avec un seau de jetons partagé avec la limite ICMP de
# l'hôte : avec icmp_ratelimit = 0, chaque erreur émise vide le seau. Le moteur ne
# modélise pas cette limite ; une pause d'un peu plus d'une seconde avant une sonde qui
# provoque une nouvelle erreur de routage chez le même routeur évite qu'elle soit muette.
def pause(sid='pause'):
    return {'id': sid, 'type': 'avance', 'secondes': 1.2}


def P(sid, typ, **kw):
    d = {'id': sid, 'type': typ}
    d.update(kw)
    if typ == 'ping':
        d.setdefault('norm', NORM_PING)
    if typ == 'traceroute':
        d.setdefault('norm', NORM_TRACE)
    if typ == 'route-get':
        d.setdefault('norm', NORM_ROUTE)
    if typ == 'http':
        d.setdefault('norm', NORM_CURL)
    return d


def ping(sid, de, vers, **o):
    return P(sid, 'ping', noeud=de, args=[de, vers, o])


def tcp(sid, de, vers, port, serveur, port_serveur=None, delai=2, **o):
    # Même délai de connect() des deux côtés : il fixe le nombre de SYN réémis
    # (1, 2, 3, 4, 5 puis 7 s après le premier : tcp_syn_linear_timeouts = 4), donc les
    # compteurs du pare-feu.
    o['timeout'] = delai
    d = P(sid, 'tcp', noeud=de, args=[de, vers, port, o], serveur=serveur)
    if port_serveur:
        d['port_serveur'] = port_serveur
    return d


def scenarios():
    S = []

    t = deux_reseaux()
    S.append({'id': 's01-routage', 'titre': 'Deux réseaux et un routeur : routes, ARP, ping, traceroute, TCP, UDP', 'topologie': t, 'sondes': [
        P('routes-h1', 'routes', noeud='h1'),
        P('routes-r1', 'routes', noeud='r1'),
        ping('ping-h2', 'h1', '10.0.2.10', count=2),
        P('trace-h2', 'traceroute', noeud='h1', args=['h1', '10.0.2.10', {}]),
        P('route-get-h1', 'route-get', noeud='h1', args=['h1', '10.0.2.10', {}]),
        P('route-get-r1-iif', 'route-get', noeud='r1', args=['r1', '10.0.2.10', {'from': '10.0.1.10', 'iif': 'eth0'}]),
        P('route-get-r1-iif-sans-from', 'route-get', noeud='r1', args=['r1', '10.0.2.10', {'iif': 'eth0'}]),
        P('route-get-r1-iif-source-locale', 'route-get', noeud='r1', args=['r1', '10.0.2.10', {'from': '10.0.2.1', 'iif': 'eth0'}]),
        P('route-get-r1-iif-local', 'route-get', noeud='r1', args=['r1', '10.0.1.1', {'from': '10.0.1.10', 'iif': 'eth0'}]),
        P('route-get-h1-from', 'route-get', noeud='h1', args=['h1', '10.0.2.10', {'from': '10.0.1.10'}]),
        P('route-get-h1-local', 'route-get', noeud='h1', args=['h1', '10.0.1.10', {}]),
        P('arp-h1', 'arp', noeud='h1', interface='eth0'),
        P('arp-r1', 'arp', noeud='r1'),
        P('nc-80', 'nc', noeud='h1', args=['h1', '10.0.2.10', 80, {'timeout': 2}]),
        P('nc-81', 'nc', noeud='h1', args=['h1', '10.0.2.10', 81, {'timeout': 2}]),
        tcp('tcp-80', 'h1', '10.0.2.10', 80, 'h2', sport=40001),
        P('udp-7', 'udp', noeud='h1', args=['h1', '10.0.2.10', 7, {}]),
        P('udp-9', 'udp', noeud='h1', args=['h1', '10.0.2.10', 9, {}]),
        ping('ping-r1-loin', 'h1', '10.0.2.1'),
    ]})

    t = deux_reseaux()
    node(t, 'h1')['routes'] = [{'to': '10.9.0.0/16', 'via': '10.7.7.7'}, {'to': '10.5.0.1/16', 'via': '10.0.1.1'},
                               {'to': '10.6.0.0/16', 'via': '10.0.1.1'}, {'to': '10.6.0.0/16', 'via': '10.0.1.1'}]
    S.append({'id': 's02-erreurs-route', 'titre': 'Routes refusées par le noyau et erreurs locales', 'topologie': t, 'sondes': [
        P('erreurs-h1', 'route-erreurs', noeud='h1'),
        P('routes-h1', 'routes', noeud='h1'),
        ping('ping-sans-route', 'h1', '10.0.2.10'),
        ping('ping-reseau-inconnu-r1', 'h1', '10.6.0.1'),
        P('route-get-sans-route', 'route-get', noeud='h1', args=['h1', '10.0.2.10', {}]),
        tcp('tcp-sans-route', 'h1', '10.0.2.10', 80, 'h2'),
        pause(),
        P('trace-reseau-inconnu', 'traceroute', noeud='h1', args=['h1', '10.6.0.1', {'maxHops': 4}]),
    ]})

    t = deux_reseaux()
    node(t, 'r1')['routes'] = ['unreachable 10.9.1.0/24', 'prohibit 10.9.2.0/24', 'blackhole 10.9.3.0/24']
    node(t, 'h1')['routes'] += ['unreachable 10.8.1.0/24', 'prohibit 10.8.2.0/24', 'blackhole 10.8.3.0/24']
    S.append({'id': 's03-types-route', 'titre': 'Routes unreachable, prohibit et blackhole, sur le routeur et en local', 'topologie': t, 'sondes': [
        ping('ping-unreachable', 'h1', '10.9.1.1'),
        pause('pause-1'),
        ping('ping-prohibit', 'h1', '10.9.2.1'),
        ping('ping-blackhole', 'h1', '10.9.3.1'),
        ping('ping-local-unreachable', 'h1', '10.8.1.1'),
        ping('ping-local-prohibit', 'h1', '10.8.2.1'),
        ping('ping-local-blackhole', 'h1', '10.8.3.1'),
        P('route-get-local-unreachable', 'route-get', noeud='h1', args=['h1', '10.8.1.1', {}]),
        P('route-get-local-prohibit', 'route-get', noeud='h1', args=['h1', '10.8.2.1', {}]),
        P('route-get-local-blackhole', 'route-get', noeud='h1', args=['h1', '10.8.3.1', {}]),
        P('trace-unreachable', 'traceroute', noeud='h1', args=['h1', '10.9.1.1', {'maxHops': 3}]),
        pause('pause-2'),
        tcp('tcp-unreachable', 'h1', '10.9.1.1', 80, 'h2'),
        pause('pause-3'),
        tcp('tcp-prohibit', 'h1', '10.9.2.1', 80, 'h2'),
        P('routes-r1', 'routes', noeud='r1'),
    ]})

    t = deux_reseaux()
    node(t, 'r1')['ipForward'] = False
    S.append({'id': 's04-sans-forwarding', 'titre': 'Routeur avec ip_forward = 0', 'topologie': t, 'sondes': [
        ping('ping-h2', 'h1', '10.0.2.10'),
        P('route-get-iif', 'route-get', noeud='r1', args=['r1', '10.0.2.10', {'from': '10.0.1.10', 'iif': 'eth0'}]),
        ping('ping-r1-loin', 'h1', '10.0.2.1'),
        tcp('tcp-h2', 'h1', '10.0.2.10', 80, 'h2'),
    ]})

    t = deux_reseaux()
    S.append({'id': 's05-arp-echec', 'titre': 'Résolution ARP sans réponse, sur le lien et derrière le routeur', 'topologie': t, 'sondes': [
        ping('ping-voisin-absent', 'h1', '10.0.1.99'),
        P('arp-h1', 'arp', noeud='h1', interface='eth0'),
        ping('ping-absent-loin', 'h1', '10.0.2.99'),
        P('arp-r1-eth1', 'arp', noeud='r1', interface='eth1'),
        # L'échec ARP arrive après trois requêtes (3 s) : la sonde réelle attend 5 s.
        tcp('tcp-voisin-absent', 'h1', '10.0.1.99', 80, 'h2', delai=5),
    ]})

    t = {'nodes': [
        hote('h1', '10.0.1.10/24', '10.0.1.1', 80, 120),
        {'id': 'r1', 'type': 'router', 'x': 260, 'y': 120, 'interfaces': [itf('eth0', '10.0.1.1/24'), itf('eth1', '10.0.12.1/30')],
         'routes': [{'to': 'default', 'via': '10.0.12.2'}]},
        {'id': 'r2', 'type': 'router', 'x': 440, 'y': 120, 'interfaces': [itf('eth0', '10.0.12.2/30')],
         'routes': [{'to': 'default', 'via': '10.0.12.1'}]},
    ], 'links': [lien('h1:eth0', 'r1:eth0'), lien('r1:eth1', 'r2:eth0')]}
    S.append({'id': 's06-boucle-ttl', 'titre': 'Boucle de routage : TTL épuisé, source des erreurs ICMP', 'topologie': t, 'sondes': [
        P('trace-boucle', 'traceroute', noeud='h1', args=['h1', '10.99.0.1', {'maxHops': 6}]),
        ping('ping-boucle', 'h1', '10.99.0.1'),
        ping('ping-ttl-2', 'h1', '10.99.0.1', ttl=2),
    ]})

    def rp_topo(rp):
        return {'nodes': [
            {'id': 'h1', 'x': 80, 'y': 120, 'interfaces': [itf('eth0', '10.0.1.10/24'), itf('eth1', '10.0.3.10/24')],
             'routes': [{'to': '10.0.2.0/24', 'via': '10.0.1.1', 'dev': 'eth0', 'src': '10.0.3.10'}]},
            {'id': 'r1', 'type': 'router', 'x': 260, 'y': 120, 'rpFilter': rp,
             'interfaces': [itf('eth0', '10.0.1.1/24'), itf('eth1', '10.0.2.1/24'), itf('eth2', '10.0.3.1/24')]},
            hote('h2', '10.0.2.10/24', '10.0.2.1', 440, 120),
        ], 'links': [lien('h1:eth0', 'r1:eth0'), lien('h1:eth1', 'r1:eth2'), lien('r1:eth1', 'h2:eth0')]}
    for rp, sid in ((1, 's07a-rp-filter-strict'), (2, 's07b-rp-filter-lache')):
        S.append({'id': sid, 'titre': 'Chemin asymétrique et rp_filter = %d' % rp, 'topologie': rp_topo(rp), 'sondes': [
            ping('ping-src-asym', 'h1', '10.0.2.10'),
            P('route-get-iif', 'route-get', noeud='r1', args=['r1', '10.0.2.10', {'from': '10.0.3.10', 'iif': 'eth0'}]),
            P('route-get-h1', 'route-get', noeud='h1', args=['h1', '10.0.2.10', {}]),
        ]})

    t = triangle(['-t nat -A POSTROUTING -o eth1 -j MASQUERADE',
                  '-t nat -A PREROUTING -i eth1 -p tcp --dport 8080 -j DNAT --to-destination 192.168.1.10:80'], srv_default=False)
    S.append({'id': 's08-nat', 'titre': 'MASQUERADE en sortie, DNAT en entrée, suivi de connexion', 'topologie': t, 'sondes': [
        tcp('tcp-masquerade', 'client', '203.0.113.80', 80, 'srv', sport=40002),
        P('conntrack-fw', 'conntrack', noeud='fw'),
        P('compteurs-nat-1', 'compteurs', noeud='fw', chaines=['nat/POSTROUTING#1', 'nat/PREROUTING#1']),
        tcp('tcp-dnat', 'srv', '203.0.113.1', 8080, 'client', port_serveur=80, sport=40003),
        ping('ping-srv', 'client', '203.0.113.80', count=2),
        P('udp-echo', 'udp', noeud='client', args=['client', '203.0.113.80', 7, {'sport': 40004}]),
        P('compteurs-nat-2', 'compteurs', noeud='fw', chaines=['nat/POSTROUTING#1', 'nat/PREROUTING#1']),
    ]})

    def epingle(snat):
        rules = ['-t nat -A PREROUTING -d 203.0.113.1 -p tcp --dport 8080 -j DNAT --to-destination 192.168.1.20:80']
        if snat:
            rules.append('-t nat -A POSTROUTING -s 192.168.1.0/24 -d 192.168.1.20 -p tcp --dport 80 -j MASQUERADE')
        return {'nodes': [
            {'id': 'sw', 'type': 'switch', 'x': 200, 'y': 200, 'ports': ['p1', 'p2', 'p3']},
            hote('client', '192.168.1.10/24', '192.168.1.1', 80, 280),
            hote('serveur', '192.168.1.20/24', '192.168.1.1', 320, 280, services=[{'proto': 'tcp', 'port': 80}]),
            {'id': 'fw', 'type': 'firewall', 'x': 200, 'y': 80, 'interfaces': [itf('eth0', '192.168.1.1/24'), itf('eth1', '203.0.113.1/24')], 'firewall': rules},
            hote('ext', '203.0.113.80/24', None, 400, 80),
        ], 'links': [lien('client:eth0', 'sw:p1'), lien('serveur:eth0', 'sw:p2'), lien('fw:eth0', 'sw:p3'), lien('fw:eth1', 'ext:eth0')]}
    S.append({'id': 's09a-nat-epingle', 'titre': 'DNAT en épingle sans SNAT : la réponse court-circuite le pare-feu', 'topologie': epingle(False), 'sondes': [
        tcp('tcp-epingle', 'client', '203.0.113.1', 8080, 'serveur', port_serveur=80, sport=40010),
        tcp('tcp-externe', 'ext', '203.0.113.1', 8080, 'serveur', port_serveur=80, sport=40011),
    ]})
    S.append({'id': 's09b-nat-epingle-snat', 'titre': 'DNAT en épingle avec SNAT : le serveur répond au pare-feu', 'topologie': epingle(True), 'sondes': [
        tcp('tcp-epingle', 'client', '203.0.113.1', 8080, 'serveur', port_serveur=80, sport=40012),
        P('fdb-sw', 'fdb', noeud='sw'),
    ]})

    t = triangle([
        '-P FORWARD DROP',
        '-A FORWARD -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
        '-A FORWARD -p tcp --dport 80 -m conntrack --ctstate NEW -j ACCEPT',
        '-A FORWARD -p tcp --dport 22 -j REJECT --reject-with tcp-reset',
        '-A FORWARD -p tcp --dport 23 -j REJECT',
        '-A FORWARD -p tcp --dport 24 -j REJECT --reject-with icmp-host-prohibited',
        '-A FORWARD -p tcp --dport 25 -j REJECT --reject-with icmp-net-unreachable',
        '-A FORWARD -p icmp --icmp-type echo-request -j REJECT --reject-with icmp-admin-prohibited',
        '-A FORWARD -p udp --dport 7 -j ACCEPT',
    ], srv_services=[{'proto': 'tcp', 'port': p} for p in (80, 22, 23, 24, 25, 443)] + [{'type': 'echo', 'proto': 'udp', 'port': 7}])
    S.append({'id': 's10-pare-feu', 'titre': 'Pare-feu à états : ACCEPT, REJECT (quatre variantes), DROP, compteurs', 'topologie': t, 'sondes': [
        tcp('tcp-80', 'client', '203.0.113.80', 80, 'srv', sport=40020),
        tcp('tcp-22', 'client', '203.0.113.80', 22, 'srv'),
        tcp('tcp-23', 'client', '203.0.113.80', 23, 'srv'),
        tcp('tcp-24', 'client', '203.0.113.80', 24, 'srv'),
        tcp('tcp-25', 'client', '203.0.113.80', 25, 'srv'),
        # Délai court : le SYN jeté par la politique n'est pas réémis (1 s).
        tcp('tcp-443', 'client', '203.0.113.80', 443, 'srv', delai=0.8),
        ping('ping-filtre', 'client', '203.0.113.80'),
        P('udp-7', 'udp', noeud='client', args=['client', '203.0.113.80', 7, {}]),
        P('nc-22', 'nc', noeud='client', args=['client', '203.0.113.80', 22, {'timeout': 2}]),
        P('compteurs', 'compteurs', noeud='fw', chaines=['filter/FORWARD#2', 'filter/FORWARD#3', 'filter/FORWARD#4', 'filter/FORWARD#5',
                                                        'filter/FORWARD#6', 'filter/FORWARD#7', 'filter/FORWARD#8', 'filter/FORWARD#pol']),
    ]})

    t = deux_reseaux()
    node(t, 'r1')['interfaces'][1]['mtu'] = 1400
    node(t, 'h2')['interfaces'][0]['mtu'] = 1400
    S.append({'id': 's11-pmtud', 'titre': 'MTU réduite sur le chemin : DF, frag needed, cache PMTU, fragmentation', 'topologie': t, 'sondes': [
        ping('ping-df-1500', 'h1', '10.0.2.10', size=1472, pmtudisc='do'),
        P('pmtu-h1', 'pmtu', noeud='h1', destination='10.0.2.10'),
        ping('ping-df-1500-bis', 'h1', '10.0.2.10', size=1472, pmtudisc='do'),
        ping('ping-sans-df', 'h1', '10.0.2.10', size=1472, pmtudisc='dont'),
        ping('ping-want', 'h1', '10.0.2.10', size=1472),
        ping('ping-df-1400', 'h1', '10.0.2.10', size=1372, pmtudisc='do'),
        P('route-get-h1', 'route-get', noeud='h1', args=['h1', '10.0.2.10', {}]),
    ]})

    t = {'nodes': [hote('a', '10.0.0.1/24', None, 80, 120), hote('b', '10.0.0.2/24', None, 300, 120)], 'links': [lien('a:eth0', 'b:eth0')]}
    node(t, 'b')['interfaces'][0]['mtu'] = 1400
    S.append({'id': 's12-mtu-plus-4', 'titre': 'MTU différentes sur un lien : le récepteur accepte MTU + 4 octets', 'topologie': t, 'sondes': [
        ping('ping-1404', 'a', '10.0.0.2', size=1376, pmtudisc='do'),
        ping('ping-1405', 'a', '10.0.0.2', size=1377, pmtudisc='do'),
        ping('ping-b-df', 'b', '10.0.0.1', size=1472, pmtudisc='do'),
        ping('ping-1500-want', 'a', '10.0.0.2', size=1472),
    ]})

    def vlan_topo(p2vlan):
        return {'nodes': [
            {'id': 'sw', 'type': 'switch', 'x': 260, 'y': 200, 'ports': [
                {'name': 'p1', 'vlan': 10}, {'name': 'p2', 'vlan': p2vlan}, {'name': 'p3', 'vlan': 20},
                {'name': 'p4', 'mode': 'trunk', 'vlans': [10, 20]}]},
            hote('h10a', '10.0.10.11/24', '10.0.10.1', 80, 300),
            hote('h10b', '10.0.10.12/24', '10.0.10.1', 200, 300),
            hote('h20', '10.0.20.21/24', '10.0.20.1', 320, 300),
            {'id': 'r1', 'type': 'router', 'x': 260, 'y': 60, 'interfaces': [itf('eth0'), itf('eth0.10', '10.0.10.1/24'), itf('eth0.20', '10.0.20.1/24')]},
        ], 'links': [lien('h10a:eth0', 'sw:p1'), lien('h10b:eth0', 'sw:p2'), lien('h20:eth0', 'sw:p3'), lien('r1:eth0', 'sw:p4')]}
    S.append({'id': 's13a-vlan-routeur', 'titre': 'VLAN 802.1Q : accès, trunk, routeur sur un bâton', 'topologie': vlan_topo(10), 'sondes': [
        ping('ping-meme-vlan', 'h10a', '10.0.10.12'),
        ping('ping-inter-vlan', 'h10a', '10.0.20.21'),
        P('trace-inter-vlan', 'traceroute', noeud='h10a', args=['h10a', '10.0.20.21', {}]),
        P('fdb-sw', 'fdb', noeud='sw'),
        P('arp-r1', 'arp', noeud='r1'),
    ]})
    S.append({'id': 's13b-vlan-erreur', 'titre': 'VLAN : port d\'accès dans le mauvais VLAN', 'topologie': vlan_topo(20), 'sondes': [
        ping('ping-meme-reseau', 'h10a', '10.0.10.12'),
        ping('ping-routeur', 'h10b', '10.0.10.1'),
        P('fdb-sw', 'fdb', noeud='sw'),
    ]})

    t = {'nodes': [
        {'id': 'a', 'x': 80, 'y': 120, 'interfaces': [
            itf('eth0', '192.0.2.1/24'),
            itf('wg0', '10.10.0.1/24', '10.10.0.5/24', kind='wireguard', privateKey='cle-a', listenPort=51820,
                peers=[{'publicKey': 'cle-b', 'endpoint': '192.0.2.2:51820', 'allowedIPs': ['10.10.0.2/32']}])]},
        {'id': 'b', 'x': 300, 'y': 120, 'interfaces': [
            itf('eth0', '192.0.2.2/24'),
            itf('wg0', '10.10.0.2/24', kind='wireguard', privateKey='cle-b', listenPort=51820,
                peers=[{'publicKey': 'cle-a', 'allowedIPs': ['10.10.0.1/32']}])],
         'services': [{'proto': 'tcp', 'port': 80}]},
    ], 'links': [lien('a:eth0', 'b:eth0')]}
    S.append({'id': 's14-wireguard', 'titre': 'WireGuard : poignée de main, surcoût, AllowedIPs, itinérance', 'topologie': t, 'sondes': [
        P('capture-premier-ping', 'capture', noeud='a', interface='eth0', filtre='udp port 51820', sonde=ping('i1', 'a', '10.10.0.2')),
        P('capture-gros-ping', 'capture', noeud='a', interface='eth0', filtre='udp port 51820', sonde=ping('i2', 'a', '10.10.0.2', size=1000)),
        ping('ping-sans-pair', 'a', '10.10.0.9'),
        ping('ping-source-refusee', 'a', '10.10.0.2', src='10.10.0.5'),
        tcp('tcp-dans-tunnel', 'a', '10.10.0.2', 80, 'b'),
        ping('ping-mtu-tunnel', 'a', '10.10.0.2', size=1400, pmtudisc='do'),
    ]})

    def tunnel_topo(kind):
        return {'nodes': [
            hote('h1', '10.1.0.10/24', '10.1.0.1', 60, 120),
            {'id': 'r1', 'type': 'router', 'x': 200, 'y': 120, 'interfaces': [
                itf('eth0', '10.1.0.1/24'), itf('eth1', '192.0.2.1/24'),
                itf('tun1', '10.255.0.1/30', kind=kind, local='192.0.2.1', remote='192.0.2.2')],
             'routes': [{'to': '10.2.0.0/24', 'via': '10.255.0.2', 'dev': 'tun1'}]},
            {'id': 'r2', 'type': 'router', 'x': 340, 'y': 120, 'interfaces': [
                itf('eth1', '192.0.2.2/24'), itf('eth0', '10.2.0.1/24'),
                itf('tun1', '10.255.0.2/30', kind=kind, local='192.0.2.2', remote='192.0.2.1')],
             'routes': [{'to': '10.1.0.0/24', 'via': '10.255.0.1', 'dev': 'tun1'}]},
            hote('h2', '10.2.0.10/24', '10.2.0.1', 480, 120),
        ], 'links': [lien('h1:eth0', 'r1:eth0'), lien('r1:eth1', 'r2:eth1'), lien('r2:eth0', 'h2:eth0')]}
    for kind, sid in (('gre', 's15a-gre'), ('ipip', 's15b-ipip')):
        S.append({'id': sid, 'titre': 'Tunnel %s : encapsulation, TTL hérité, DF, MTU' % kind.upper(), 'topologie': tunnel_topo(kind), 'sondes': [
            P('capture-ping', 'capture', noeud='r1', interface='eth1', sonde=ping('i1', 'h1', '10.2.0.10')),
            ping('ping-df-1500', 'h1', '10.2.0.10', size=1472, pmtudisc='do'),
            P('trace-tunnel', 'traceroute', noeud='h1', args=['h1', '10.2.0.10', {}]),
        ]})

    def esp_topo(fwd_gw2=True):
        def gw(nid, mine, peer, lan, plan, x):
            pols = [{'dir': 'out', 'src': lan, 'dst': plan, 'tmpl': {'src': mine, 'dst': peer}},
                    {'dir': 'in', 'src': plan, 'dst': lan, 'tmpl': {'src': peer, 'dst': mine}},
                    {'dir': 'fwd', 'src': plan, 'dst': lan, 'tmpl': {'src': peer, 'dst': mine}}]
            if nid == 'gw2' and not fwd_gw2:
                pols = pols[:2]
            return {'id': nid, 'type': 'router', 'x': x, 'y': 120,
                    'interfaces': [itf('eth0', lan.replace('0/24', '1/24')), itf('eth1', mine + '/24')],
                    'routes': [{'to': plan, 'via': peer}],
                    'ipsec': {'states': [{'src': '192.0.2.1', 'dst': '192.0.2.2', 'spi': '0x100'}, {'src': '192.0.2.2', 'dst': '192.0.2.1', 'spi': '0x200'}],
                              'policies': pols}}
        return {'nodes': [
            hote('h1', '10.1.0.10/24', '10.1.0.1', 60, 120),
            gw('gw1', '192.0.2.1', '192.0.2.2', '10.1.0.0/24', '10.2.0.0/24', 200),
            gw('gw2', '192.0.2.2', '192.0.2.1', '10.2.0.0/24', '10.1.0.0/24', 340),
            hote('h2', '10.2.0.10/24', '10.2.0.1', 480, 120),
        ], 'links': [lien('h1:eth0', 'gw1:eth0'), lien('gw1:eth1', 'gw2:eth1'), lien('gw2:eth0', 'h2:eth0')]}
    S.append({'id': 's16a-ipsec-esp', 'titre': 'IPsec ESP en mode tunnel entre deux passerelles', 'topologie': esp_topo(True), 'sondes': [
        P('capture-ping', 'capture', noeud='gw1', interface='eth1', sonde=ping('i1', 'h1', '10.2.0.10')),
        ping('ping-h2', 'h1', '10.2.0.10', count=2),
        ping('ping-df-1500', 'h1', '10.2.0.10', size=1472, pmtudisc='do'),
    ]})
    S.append({'id': 's16b-ipsec-sans-fwd', 'titre': 'IPsec : politique fwd absente sur une passerelle', 'topologie': esp_topo(False), 'sondes': [
        ping('ping-h2', 'h1', '10.2.0.10'),
    ]})

    root = '\n'.join(['$ORIGIN .', '$TTL 86400', '@ IN SOA a.root-servers.net. nstld.example. 1 1800 900 604800 86400',
                      '@ IN NS a.root-servers.net.', 'a.root-servers.net. IN A 10.53.0.1', 'com. IN NS ns.com.', 'ns.com. IN A 10.53.0.2'])
    com = '\n'.join(['$ORIGIN com.', '$TTL 172800', '@ IN SOA ns.com. admin.com. 1 1800 900 604800 900', '@ IN NS ns.com.',
                     'ns IN A 10.53.0.2', 'example IN NS ns1.example.com.', 'ns1.example IN A 10.53.0.3',
                     'sansglue IN NS ns.sansglue.com.', 'boiteux IN NS ns1.example.com.'])
    example = '\n'.join(['$ORIGIN example.com.', '$TTL 300', '@ IN SOA ns1 hostmaster (', '    2026060101 ; serial',
                         '    3600 900 1209600 60 )', '@ IN NS ns1', 'ns1 IN A 10.53.0.3', 'www IN A 192.0.2.10', 'web IN CNAME www',
                         'mail IN MX 10 mx1', 'mx1 IN A 192.0.2.25', 'txt IN TXT "v=spf1 -all"', 'a.b.c IN A 192.0.2.99',
                         '*.wild IN A 192.0.2.200'])

    def dns_topo(pc_hosts=None):
        def h(nid, ipaddr, services, x, extra=None):
            n = {'id': nid, 'x': x, 'y': 260, 'interfaces': [itf('eth0', ipaddr + '/24')], 'services': services}
            n.update(extra or {})
            return n
        pc_dns = {'nameservers': ['10.53.0.53'], 'search': ['example.com']}
        if pc_hosts:
            pc_dns['hosts'] = pc_hosts
        return {'nodes': [
            {'id': 'sw', 'type': 'switch', 'x': 300, 'y': 120, 'ports': ['p1', 'p2', 'p3', 'p4', 'p5']},
            h('root', '10.53.0.1', [{'type': 'dns', 'zones': [root]}], 60),
            h('tld', '10.53.0.2', [{'type': 'dns', 'zones': [com]}], 180),
            h('auth', '10.53.0.3', [{'type': 'dns', 'zones': [example]}], 300),
            h('resolver', '10.53.0.53', [{'type': 'dns', 'recursion': True, 'roots': [{'name': 'a.root-servers.net', 'ip': '10.53.0.1'}]}], 420),
            h('pc', '10.53.0.100', [], 540, {'dns': pc_dns}),
        ], 'links': [lien('root:eth0', 'sw:p1'), lien('tld:eth0', 'sw:p2'), lien('auth:eth0', 'sw:p3'),
                     lien('resolver:eth0', 'sw:p4'), lien('pc:eth0', 'sw:p5')]}

    def dig(sid, server, name, typ, norec=False, ttl=True):
        o = {'server': server}
        if norec:
            o['norecurse'] = True
        return P(sid, 'dig', noeud='pc', args=['pc', name, typ, o], ttl=ttl)
    S.append({'id': 's17a-dns-autorite', 'titre': 'DNS faisant autorité : réponse, NXDOMAIN, NODATA, nœud vide, joker, CNAME, renvoi', 'topologie': dns_topo(), 'sondes': [
        dig('auth-www', '10.53.0.3', 'www.example.com', 'A', True),
        dig('auth-nx', '10.53.0.3', 'nx.example.com', 'A', True),
        dig('auth-nodata', '10.53.0.3', 'txt.example.com', 'AAAA', True),
        dig('auth-noeud-vide', '10.53.0.3', 'b.c.example.com', 'A', True),
        dig('auth-joker', '10.53.0.3', 'x.wild.example.com', 'A', True),
        dig('auth-cname', '10.53.0.3', 'web.example.com', 'A', True),
        dig('auth-mx', '10.53.0.3', 'mail.example.com', 'MX', True),
        dig('auth-txt', '10.53.0.3', 'txt.example.com', 'TXT', True),
        dig('tld-renvoi', '10.53.0.2', 'www.example.com', 'A', True),
        dig('auth-hors-zone', '10.53.0.3', 'www.example.org', 'A', True),
    ]})
    S.append({'id': 's17b-dns-recursion', 'titre': 'Résolveur récursif et client glibc : récursion, CNAME, colle manquante, search, hosts', 'topologie': dns_topo(['10.9.9.9 www.example.com']), 'sondes': [
        dig('rec-cname', '10.53.0.53', 'web.example.com', 'A', ttl=False),
        dig('rec-nx', '10.53.0.53', 'nx.example.com', 'A', ttl=False),
        dig('rec-sans-colle', '10.53.0.53', 'www.sansglue.com', 'A', ttl=False),
        dig('rec-boiteux', '10.53.0.53', 'www.boiteux.com', 'A', ttl=False),
        P('getent-search', 'getent', noeud='pc', args=['pc', 'web', {}]),
        P('getent-hosts-cname', 'getent', noeud='pc', args=['pc', 'web.example.com', {'mode': 'hosts'}]),
        P('getent-fichier-hosts', 'getent', noeud='pc', args=['pc', 'www.example.com', {}]),
        P('getent-introuvable', 'getent', noeud='pc', args=['pc', 'nx.example.com', {}]),
        P('getent-mx-seul', 'getent', noeud='pc', args=['pc', 'mail', {}]),
    ]})

    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', 'Z')
    pki = {'certificates': engine_pki(CERTS)}

    def tlsv(sid, leaf, trust, chain, date=None):
        d = P(sid, 'tls', noeud=None, verif={'leaf': leaf, 'trust': trust, 'chain': chain})
        if date:
            d['date'] = date
        return d
    S.append({'id': 's18-tls-verify', 'titre': 'Vérification de chaîne comme openssl verify : confiance, intermédiaires, dates, rôle d\'autorité',
              'topologie': {'nodes': [], 'links': [], 'pki': pki}, 'date': now, 'certificats': True, 'sondes': [
        tlsv('chaine-ok', 'www', ['racine'], ['inter']),
        tlsv('sans-intermediaire', 'www', ['racine'], []),
        tlsv('expire', 'expire', ['racine'], ['inter']),
        tlsv('pas-encore-valide', 'futur', ['racine'], ['inter']),
        tlsv('emetteur-pas-ac', 'parpasac', ['racine'], ['pasac']),
        tlsv('auto-signe', 'auto', ['racine'], []),
        tlsv('racine-non-fiable', 'www', [], ['inter', 'racine']),
        tlsv('intermediaire-orphelin', 'www', [], ['inter']),
        tlsv('expire-a-une-date', 'www', ['racine'], ['inter'], date='2028-06-01T00:00:00Z'),
        tlsv('ancre-intermediaire', 'www', ['inter'], []),
    ]})

    t = {'nodes': [
        hote('cli', '10.0.0.10/24', None, 80, 120, trust=['racine']),
        hote('srv', '10.0.0.2/24', None, 300, 120, services=[
            {'type': 'https', 'port': 443, 'tls': {'cert': 'www', 'chain': ['inter'], 'sni': {'api.example.test': 'api'}}},
            {'type': 'https', 'port': 8443, 'tls': {'cert': 'www'}},
            {'type': 'https', 'port': 9443, 'tls': {'cert': 'expire', 'chain': ['inter']}},
            {'type': 'https', 'port': 7443, 'tls': {'cert': 'joker', 'chain': ['inter']}},
            {'type': 'http', 'port': 80, 'body': 'bonjour'},
        ]),
    ], 'links': [lien('cli:eth0', 'srv:eth0')], 'pki': pki}

    def curl(sid, url, resolve=None, corps=True):
        o = {}
        if resolve:
            o['resolve'] = resolve
        d = P(sid, 'http', noeud='cli', args=['cli', url, o], cacert='@racine')
        if not corps:
            d['corps'] = False
        return d
    R = {'www.example.test': '10.0.0.2'}
    S.append({'id': 's19-tls-curl', 'titre': 'curl face à un serveur TLS : SNI, nom, chaîne, date, mauvais port', 'topologie': t, 'date': now, 'certificats': True, 'sondes': [
        curl('https-ok', 'https://www.example.test/', R, corps=False),
        curl('https-par-ip', 'https://10.0.0.2/', corps=False),
        curl('https-sni-api', 'https://api.example.test/', {'api.example.test': '10.0.0.2'}, corps=False),
        curl('https-chaine-incomplete', 'https://www.example.test:8443/', R, corps=False),
        curl('https-expire', 'https://www.example.test:9443/', R, corps=False),
        curl('https-joker', 'https://web.apps.example.test:7443/', {'web.apps.example.test': '10.0.0.2'}, corps=False),
        curl('https-joker-deux-niveaux', 'https://a.b.apps.example.test:7443/', {'a.b.apps.example.test': '10.0.0.2'}, corps=False),
        curl('tls-sur-port-clair', 'https://10.0.0.2:80/', corps=False),
        curl('http-ok', 'http://10.0.0.2/'),
        curl('http-ferme', 'http://10.0.0.2:81/'),
    ]})

    t = {'nodes': [
        hote('cli', '10.0.0.10/24', None, 60, 120),
        {'id': 'lb', 'x': 220, 'y': 120, 'interfaces': [itf('eth0', '10.0.0.1/24'), itf('eth1', '10.0.1.1/24')],
         'services': [{'type': 'proxy', 'port': 80, 'bind': '10.0.0.1', 'backends': ['10.0.1.11:80', '10.0.1.12:80'],
                       'healthCheck': {'type': 'http', 'path': '/'}}]},
        {'id': 'sw', 'type': 'switch', 'x': 360, 'y': 120, 'ports': ['p1', 'p2', 'p3']},
        hote('b1', '10.0.1.11/24', '10.0.1.1', 480, 60, services=[{'type': 'http', 'port': 80, 'body': 'b1'}]),
        hote('b2', '10.0.1.12/24', '10.0.1.1', 480, 180, services=[{'type': 'http', 'port': 80, 'body': 'b2'}]),
    ], 'links': [lien('cli:eth0', 'lb:eth0'), lien('lb:eth1', 'sw:p1'), lien('b1:eth0', 'sw:p2'), lien('b2:eth0', 'sw:p3')]}

    def get(sid, corps=True):
        d = P(sid, 'http', noeud='cli', args=['cli', 'http://10.0.0.1/', {}])
        if not corps:
            d['corps'] = False
        return d
    S.append({'id': 's20-repartiteur', 'titre': 'Répartiteur HTTP (HAProxy) : tourniquet, X-Forwarded-For, sondes de santé, 503', 'topologie': t, 'haproxy': True, 'sondes': [
        get('req-1'), get('req-2'), get('req-3'), get('req-4'),
        P('arret-b2', 'retirer-service', noeud='b2', port=80),
        get('req-5'), get('req-6'),
        P('arret-b1', 'retirer-service', noeud='b1', port=80),
        get('req-7', corps=False),
    ]})
    t = {'nodes': [
        {'id': 'sw', 'type': 'switch', 'x': 260, 'y': 200, 'ports': ['p1', 'p2', 'p3']},
        hote('a', '10.0.0.1/24', None, 80, 300, firewall=[
            '-A OUTPUT -p icmp --icmp-type echo-request -d 10.0.0.2 -j DROP',
            '-A OUTPUT -p icmp --icmp-type echo-request -d 10.0.0.3 -j REJECT',
            '-A OUTPUT -p tcp --dport 81 -j DROP',
            '-A OUTPUT -p tcp --dport 82 -j REJECT',
            '-A OUTPUT -p tcp --dport 83 -j REJECT --reject-with tcp-reset',
            '-A OUTPUT -p udp --dport 9999 -j DROP',
        ]),
        hote('b', '10.0.0.2/24', None, 260, 300, services=[{'proto': 'tcp', 'port': q} for q in (80, 81, 82, 83)]),
        hote('c', '10.0.0.3/24', None, 440, 300),
    ], 'links': [lien('a:eth0', 'sw:p1'), lien('b:eth0', 'sw:p2'), lien('c:eth0', 'sw:p3')]}
    S.append({'id': 's21-pare-feu-sortie', 'titre': 'Règles OUTPUT : ce que voit l\'application quand son propre pare-feu jette ou rejette', 'topologie': t, 'sondes': [
        tcp('tcp-80', 'a', '10.0.0.2', 80, 'b'),
        ping('ping-sortie-drop', 'a', '10.0.0.2'),
        ping('ping-sortie-reject', 'a', '10.0.0.3'),
        tcp('tcp-sortie-drop', 'a', '10.0.0.2', 81, 'b'),
        tcp('tcp-sortie-reject', 'a', '10.0.0.2', 82, 'b'),
        tcp('tcp-sortie-reset', 'a', '10.0.0.2', 83, 'b'),
        P('udp-sortie-drop', 'udp', noeud='a', args=['a', '10.0.0.2', 9999, {}]),
        P('nc-sortie-drop', 'nc', noeud='a', args=['a', '10.0.0.2', 81, {'timeout': 2}]),
        P('compteurs-sortie', 'compteurs', noeud='a', chaines=['filter/OUTPUT#%d' % k for k in range(1, 7)]),
    ]})
    t = {'nodes': [
        hote('h1', '10.0.1.10/24', '10.0.1.1', 40, 160),
        {'id': 'r1', 'type': 'router', 'x': 180, 'y': 160,
         'interfaces': [itf('eth0', '10.0.1.1/24'), itf('eth1', '10.0.12.1/30'), itf('eth2', '10.0.13.1/30')],
         'routes': [{'to': '10.0.2.0/24', 'via': '10.0.12.2', 'metric': 10},
                    {'to': '10.0.2.0/24', 'via': '10.0.13.2', 'metric': 20},
                    {'to': '10.0.2.128/25', 'via': '10.0.13.2'}]},
        {'id': 'r2', 'type': 'router', 'x': 340, 'y': 100,
         'interfaces': [itf('eth0', '10.0.12.2/30'), itf('eth1', '10.0.2.1/24'), itf('eth2', '10.0.23.1/30')],
         'routes': [{'to': '10.0.1.0/24', 'via': '10.0.12.1'}]},
        {'id': 'r3', 'type': 'router', 'x': 340, 'y': 240,
         'interfaces': [itf('eth0', '10.0.13.2/30'), itf('eth1', '10.0.23.2/30')],
         'routes': [{'to': '10.0.2.0/24', 'via': '10.0.23.1'}, {'to': '10.0.1.0/24', 'via': '10.0.13.1'}]},
        {'id': 'sw', 'type': 'switch', 'x': 480, 'y': 100, 'ports': ['p1', 'p2', 'p3']},
        hote('h2', '10.0.2.10/24', '10.0.2.1', 600, 60),
        hote('h3', '10.0.2.200/24', '10.0.2.1', 600, 160),
    ], 'links': [lien('h1:eth0', 'r1:eth0'), lien('r1:eth1', 'r2:eth0'), lien('r1:eth2', 'r3:eth0'), lien('r3:eth1', 'r2:eth2'),
                 lien('r2:eth1', 'sw:p1'), lien('h2:eth0', 'sw:p2'), lien('h3:eth0', 'sw:p3')]}
    S.append({'id': 's22-trois-routeurs', 'titre': 'Trois routeurs : préfixe le plus long, métrique, retour asymétrique', 'topologie': t, 'sondes': [
        P('routes-r1', 'routes', noeud='r1'),
        P('route-get-h2', 'route-get', noeud='r1', args=['r1', '10.0.2.10', {}]),
        P('route-get-h3', 'route-get', noeud='r1', args=['r1', '10.0.2.200', {}]),
        P('trace-h2', 'traceroute', noeud='h1', args=['h1', '10.0.2.10', {}]),
        P('trace-h3', 'traceroute', noeud='h1', args=['h1', '10.0.2.200', {}]),
        ping('ping-h3', 'h1', '10.0.2.200', count=2),
        P('trace-retour', 'traceroute', noeud='h3', args=['h3', '10.0.1.10', {}]),
        P('arp-r2-eth1', 'arp', noeud='r2', interface='eth1'),
    ]})

    # s23 : adresse d'écoute. :: reçoit l'IPv4 (bindv6only = 0) ; une adresse que la
    # machine n'a pas fait échouer bind() (EADDRNOTAVAIL) : le service n'écoute pas ; une
    # adresse locale précise (boucle locale) ne reçoit pas ce qui vise une autre adresse.
    t = deux_reseaux()
    node(t, 'h2')['services'] = [{'proto': 'tcp', 'port': 80, 'bind': '::'}, {'proto': 'tcp', 'port': 81, 'bind': '10.0.2.1'},
                                 {'proto': 'tcp', 'port': 82, 'bind': '127.0.0.1'}, {'proto': 'udp', 'port': 83, 'bind': '::'},
                                 {'proto': 'udp', 'port': 84, 'bind': '10.0.1.10'}]
    S.append({'id': 's23-adresse-ecoute', 'titre': 'Adresse d\'écoute : ::, adresse non locale (EADDRNOTAVAIL), boucle locale', 'topologie': t, 'sondes': [
        tcp('tcp-bind-v6', 'h1', '10.0.2.10', 80, 'h2'),
        tcp('tcp-bind-non-locale', 'h1', '10.0.2.10', 81, 'h2'),
        tcp('tcp-bind-boucle', 'h1', '10.0.2.10', 82, 'h2'),
        P('udp-bind-v6', 'udp', noeud='h1', args=['h1', '10.0.2.10', 83, {}]),
        P('udp-bind-non-locale', 'udp', noeud='h1', args=['h1', '10.0.2.10', 84, {}]),
    ]})

    # s24 : triangle de ponts à vlan_filtering 1, VLAN 10 retiré d'un seul bout du lien
    # sw1-sw3 : le filtrage d'entrée coupe le cycle, le ping passe (pas de tempête).
    def tri_sw(sid, a, b, x, vl_b):
        return {'id': sid, 'type': 'switch', 'x': x, 'y': 120, 'ports': [
            {'name': 'p1', 'vlan': 10}, {'name': a, 'mode': 'trunk', 'vlans': [10], 'native': None},
            {'name': b, 'mode': 'trunk', 'vlans': vl_b, 'native': None}]}
    t = {'nodes': [
        tri_sw('sw1', 'vsw2', 'vsw3', 120, []), tri_sw('sw2', 'vsw1', 'vsw3', 300, [10]), tri_sw('sw3', 'vsw1', 'vsw2', 210, [10]),
        hote('h1', '10.1.0.11/24', None, 60, 260), hote('h2', '10.1.0.12/24', None, 360, 260),
    ], 'links': [lien('sw1:vsw2', 'sw2:vsw1'), lien('sw2:vsw3', 'sw3:vsw2'), lien('sw3:vsw1', 'sw1:vsw3'),
                 lien('h1:eth0', 'sw1:p1'), lien('h2:eth0', 'sw2:p1')]}
    # sw3:vsw1 garde le VLAN 10 ; seul sw1:vsw3 l'a retiré (listes : vsw3 de sw1 vide).
    node(t, 'sw3')['ports'][1]['vlans'] = [10]
    S.append({'id': 's24-vlan-un-bout', 'titre': 'Triangle de commutateurs, VLAN retiré d\'un seul bout : le filtrage d\'entrée coupe la boucle', 'topologie': t, 'sondes': [
        ping('ping-triangle', 'h1', '10.1.0.12', count=2),
        P('fdb-sw3', 'fdb', noeud='sw3'),
    ]})

    # s25 : zone avec un CNAME à côté d'autres données au sommet : BIND refuse de la
    # charger (« CNAME and other data ») et répond SERVFAIL.
    apex = '\n'.join(['$ORIGIN lab.test.', '$TTL 300', '@ IN SOA ns admin 1 3600 600 86400 300', '@ IN NS ns',
                      'ns IN A 10.53.0.3', '@ IN CNAME www', 'www IN A 10.53.0.10'])
    t = {'nodes': [
        {'id': 'sw', 'type': 'switch', 'x': 300, 'y': 120, 'ports': ['p1', 'p2']},
        {'id': 'auth', 'x': 200, 'y': 260, 'interfaces': [itf('eth0', '10.53.0.3/24')], 'services': [{'type': 'dns', 'zones': [apex]}]},
        {'id': 'pc', 'x': 400, 'y': 260, 'interfaces': [itf('eth0', '10.53.0.100/24')], 'services': []},
    ], 'links': [lien('auth:eth0', 'sw:p1'), lien('pc:eth0', 'sw:p2')]}
    S.append({'id': 's25-dns-cname-sommet', 'titre': 'Zone avec un CNAME et d\'autres données : non chargée, SERVFAIL', 'topologie': t, 'sondes': [
        P('dig-www', 'dig', noeud='pc', args=['pc', 'www.lab.test', 'A', {'server': '10.53.0.3', 'norecurse': True}], ttl=False),
        P('dig-sommet', 'dig', noeud='pc', args=['pc', 'lab.test', 'A', {'server': '10.53.0.3', 'norecurse': True}], ttl=False),
    ]})

    return S


def start_tls_and_proxies(lab, sc, files):
    """Serveurs que le lanceur générique ne couvre pas : TLS (openssl s_server), HAProxy."""
    for n in sc['_prep']['topologie']['nodes']:
        for s in n.get('services', []):
            t = s.get('type')
            if t in ('https', 'http') and s.get('tls'):
                tl = s['tls']
                cert = tl['cert']
                cmd = ['openssl', 's_server', '-accept', str(s.get('port', 443)), '-cert', files[cert],
                       '-key', files[cert].replace('.pem', '.key'), '-www', '-quiet']
                if tl.get('chain'):
                    cf = os.path.join(lab.work, 'chaine-srv-%s.pem' % s.get('port'))
                    with open(cf, 'w') as f:
                        for c in tl['chain']:
                            f.write(open(files[c]).read())
                    cmd += ['-cert_chain', cf]
                # Le contexte SNI d'openssl s_server n'envoie pas de chaîne : le certificat
                # « api » est donc émis directement par la racine.
                for name, cid in (tl.get('sni') or {}).items():
                    cmd += ['-servername', name, '-cert2', files[cid], '-key2', files[cid].replace('.pem', '.key')]
                lab.bg(n['id'], cmd, log=os.path.join(lab.work, 's_server-%s-%s.log' % (n['id'], s.get('port'))))
            if t == 'proxy' and sc.get('haproxy'):
                backs = s.get('backends', [])
                hc = s.get('healthCheck') or {}
                cfg = ['global', '  maxconn 100', 'defaults', '  mode http', '  timeout connect 1s', '  timeout client 5s',
                       '  timeout server 3s', '  option forwardfor', 'frontend f', '  bind %s:%s' % (s.get('bind', '0.0.0.0'), s.get('port', 80)),
                       '  default_backend b', 'backend b', '  balance roundrobin']
                if hc.get('type') == 'http':
                    cfg.append('  option httpchk GET %s' % hc.get('path', '/'))
                for k, b in enumerate(backs):
                    cfg.append('  server s%d %s check inter 300 fall 1 rise 1' % (k + 1, b))
                cf = os.path.join(lab.work, 'haproxy-%s.cfg' % n['id'])
                with open(cf, 'w') as f:
                    f.write('\n'.join(cfg) + '\n')
                lab.bg(n['id'], ['haproxy', '-f', cf, '-db'], log=os.path.join(lab.work, 'haproxy-%s.log' % n['id']))
    time.sleep(1.0)


# ---------------------------------------------------------------------------
# Programme principal
# ---------------------------------------------------------------------------
def environment():
    return {
        'noyau': version(['uname', '-r']),
        'iproute2': version(['ip', '-V']),
        'iptables': version(['iptables', '-V']),
        'ping': version(['ping', '-V']),
        'traceroute': version(['traceroute', '--version']),
        'netcat': os.path.realpath(shutil.which('nc') or 'nc'),
        'tcpdump': version(['tcpdump', '--version']),
        'conntrack': version(['conntrack', '--version']),
        'wireguard-tools': version(['wg', '--version']),
        'bind': version(['named', '-v']),
        'dig': version(['dig', '-v']),
        'glibc': version(['ldd', '--version']),
        'curl': version(['curl', '--version']),
        'openssl': version(['openssl', 'version']),
        'haproxy': version(['haproxy', '-v']),
        'node': version([NODE, '--version']),
    }


def run_scenario(idx, sc, work):
    lab = Lab(idx, work)
    entry = {'id': sc['id'], 'titre': sc['titre'], 'topologie': sc['topologie'], 'date': sc.get('date'), 'sondes': []}
    try:
        files = {}
        if sc.get('certificats'):
            files = make_certs(CERTS, work)
            sc['_certfiles'] = files
            for s in sc['sondes']:
                if s.get('cacert') == '@racine':
                    s['cacert'] = files['racine']
        prep = harness({'action': 'preparer', 'topologie': sc['topologie']})
        sc['_prep'] = prep
        with open(os.path.join(work, 'services.py'), 'w') as f:
            f.write(SERVICES_PY)
        if prep['topologie']['nodes']:
            lab.build(prep)
            start_tls_and_proxies(lab, sc, files)
        engine_sondes = [{k: v for k, v in s.items() if k != 'cacert'} for s in sc['sondes']]
        preds = harness({'action': 'predire', 'scenario': {'topologie': sc['topologie'], 'date': sc.get('date'), 'sondes': engine_sondes}})
        prober = Prober(lab, sc)
        for s, pr in zip(sc['sondes'], preds):
            cmd, raw, canon = prober.real(s)
            reel = apply_norm(canon, s.get('norm'))
            rec = {k: v for k, v in s.items() if k != 'cacert'}
            rec.update({'commande': cmd, 'sortie_brute': raw, 'reel': reel, 'prediction': pr['prediction'],
                        'verdict': 'identique' if reel == pr['prediction'] else 'divergent'})
            entry['sondes'].append(rec)
            if s['type'] not in ('avance', 'retirer-service'):
                print('  %-28s %s' % (s['id'], rec['verdict']), flush=True)
                if rec['verdict'] != 'identique':
                    print('      réel       : ' + reel.replace('\n', '\n                   '))
                    print('      prédiction : ' + pr['prediction'].replace('\n', '\n                   '))
    except Exception:
        entry['erreur'] = traceback.format_exc()
        print(entry['erreur'], file=sys.stderr)
    finally:
        lab.cleanup()
    compared = [s for s in entry['sondes'] if s['type'] not in ('avance', 'retirer-service')]
    entry['verdict'] = 'erreur' if 'erreur' in entry else ('identique' if all(s['verdict'] == 'identique' for s in compared) else 'divergent')
    return entry


def main():
    args = sys.argv[1:]
    all_sc = scenarios()
    if '--liste' in args:
        for sc in all_sc:
            print('%-26s %s (%d sondes)' % (sc['id'], sc['titre'], len(sc['sondes'])))
        return 0
    if os.geteuid() != 0:
        print('root nécessaire : sudo env "PATH=$PATH" python3 tools/oracle_netns.py', file=sys.stderr)
        return 2
    wanted = None
    if '--scenarios' in args:
        wanted = args[args.index('--scenarios') + 1].split(',')
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    netns_dir_existed = os.path.isdir('/etc/netns')
    cleanup_all()
    previous = {}
    if wanted and os.path.exists(OUT):
        with open(OUT, encoding='utf-8') as f:
            previous = {s['id']: s for s in json.load(f).get('scenarios', [])}
    results = []
    work_root = tempfile.mkdtemp(prefix='sysbank-oracle-')
    try:
        for idx, sc in enumerate(all_sc, 1):
            if wanted and not any(sc['id'].startswith(w) for w in wanted):
                if sc['id'] in previous:
                    results.append(previous[sc['id']])
                continue
            print('== %s : %s' % (sc['id'], sc['titre']), flush=True)
            work = os.path.join(work_root, sc['id'])
            os.makedirs(work)
            os.chmod(work, 0o755)
            results.append(run_scenario(idx, sc, work))
    except KeyboardInterrupt:
        print('interrompu', file=sys.stderr)
    finally:
        cleanup_all()
        shutil.rmtree(work_root, ignore_errors=True)
        # /etc/netns n'existait pas avant : on retire le dossier vide qu'on a créé.
        if not netns_dir_existed:
            try:
                os.rmdir('/etc/netns')
            except OSError:
                pass
    left = [l for l in run(['ip', 'netns', 'list'])[1].split('\n') if l.startswith(PREFIX)]
    sondes = [s for r in results for s in r['sondes'] if s['type'] not in ('avance', 'retirer-service')]
    doc = {
        'genere_le': datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat(),
        'machine': 'PC Ubuntu de développement (namespaces réseau, sudo)',
        'environnement': environment(),
        'resume': {
            'scenarios': len(results),
            'sondes': len(sondes),
            'identiques': sum(1 for s in sondes if s['verdict'] == 'identique'),
            'divergentes': sum(1 for s in sondes if s['verdict'] != 'identique'),
            'scenarios_en_erreur': [r['id'] for r in results if r['verdict'] == 'erreur'],
            'namespaces_restants': left,
        },
        'scenarios': results,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(doc, f, ensure_ascii=False, indent=1)
        f.write('\n')
    uid, gid = os.environ.get('SUDO_UID'), os.environ.get('SUDO_GID')
    if uid and gid:
        os.chown(OUT, int(uid), int(gid))
        os.chown(os.path.dirname(OUT), int(uid), int(gid))
    r = doc['resume']
    print('\n%d scénarios, %d sondes : %d identiques, %d divergentes ; namespaces restants : %d'
          % (r['scenarios'], r['sondes'], r['identiques'], r['divergentes'], len(left)))
    return 0


if __name__ == '__main__':
    sys.exit(main())
