---
titre: "DNS : résolution récursive, zones, cache"
resume: >-
  Comment un nom devient une adresse, qui fait autorité, combien de temps une réponse vit
  dans les caches, et comment se lisent les trois pannes qui ressemblent toutes à « le DNS
  ne marche pas ».
objectifs:
  - dérouler une résolution complète, du programme au serveur autoritaire, et dire qui garde quoi en cache ;
  - "lire une réponse `dig` ligne par ligne et en tirer le diagnostic : drapeaux, sections, TTL, code de retour ;"
  - expliquer délégation, glue, CNAME et TTL négatif, et prévoir ce qu'une modification de zone mettra à se propager ;
  - distinguer NXDOMAIN, SERVFAIL et délai dépassé, et remonter à la cause de chacun ;
  - dire ce que DNSSEC, DoT et DoH protègent et ce qu'ils laissent ouvert.
---

Le DNS, le système de noms de domaine, est la première dépendance de presque toutes les
pannes réseau qu'un ingénieur cloud voit passer. Un jury pose ces questions parce qu'elles
révèlent vite si tu as déjà lu une vraie réponse `dig`, ou si tu récites « le DNS traduit
les noms en adresses ». Une bonne réponse nomme qui pose la question, qui y répond, et
pendant combien de temps la réponse reste vraie dans chaque cache.

Trois idées structurent le chapitre. La première est la séparation des rôles : le
programme et la bibliothèque C posent la question à un résolveur récursif, et lui seul
descend la hiérarchie des serveurs qui font autorité, de la racine jusqu'à la zone. La
deuxième est que chaque réponse, positive ou négative, porte une durée de vie, le TTL, et
que cette durée gouverne tout ce qui touche à une migration. La troisième est que le code
de retour dit où chercher : NXDOMAIN vient de l'autoritaire, SERVFAIL vient du récursif
qui n'a pas pu conclure, et un délai dépassé signifie que personne n'a répondu.

Les questions s'appuient sur un banc dédié, monté dans des espaces de noms réseau Linux à
côté du laboratoire du site : une racine privée à 10.7.0.1, un domaine de premier niveau
`test.` à 10.7.0.2, un serveur autoritaire pour `example.test` à 10.7.0.3, un résolveur
récursif Unbound à 10.7.0.53 et un client à 10.7.0.100. Les serveurs autoritaires sont des
NSD. Rien ne sort vers Internet : la racine est la nôtre, et le résolveur ne connaît
qu'elle. Les noms `test.` et `example.test` sont réservés aux essais par la RFC 6761.

```diagram
type: blocks
caption: Le banc du chapitre. Le client ne parle qu'au récursif ; le récursif descend seul la hiérarchie, de la racine jusqu'au serveur qui fait autorité pour example.test.
nodes:
  - {id: cli, label: ch07-cli, sub: "client 10.7.0.100", at: [1, 1], style: ext}
  - {id: rec, label: ch07-rec, sub: "Unbound 10.7.0.53", at: [2, 1], style: accent}
  - {id: racine, label: ch07-racine, sub: "NSD, zone . 10.7.0.1", at: [3, 1]}
  - {id: tld, label: ch07-tld, sub: "NSD, zone test. 10.7.0.2", at: [3, 2]}
  - {id: auth, label: ch07-auth, sub: "NSD, example.test 10.7.0.3", at: [3, 3]}
groups:
  - {label: "serveurs qui font autorité", from: [3, 1], to: [3, 3]}
edges:
  - cli => rec: question récursive
  - rec -> racine
  - rec -> tld
  - rec -> auth
```

Pour le monter, installe NSD, Unbound et les outils DNSSEC de BIND, puis désactive les
deux services que le paquet démarre sur ta machine : seul le banc doit les lancer.

```bash
sudo apt install nsd unbound bind9-utils bind9-dnsutils tcpdump strace
sudo systemctl disable --now nsd unbound
```

- `apt install` : installe les paquets nommés ; `bind9-utils` fournit `dnssec-keygen` et
  `dnssec-signzone`, `bind9-dnsutils` fournit `dig`.
- `systemctl disable --now` : `disable` retire le démarrage automatique, `--now` arrête
  aussi le service tout de suite.

Enregistre ensuite le script ci-dessous sous le nom `banc-dns.sh`, rends-le exécutable avec
`chmod +x banc-dns.sh`, et lance `sudo ./banc-dns.sh`. Il est relançable : il démonte
d'abord ce qu'il a monté. `sudo ./banc-dns.sh stop` démonte tout. Il crée un pont dans
`ch07-sw`, une paire veth par machine, écrit les zones dans `/run/banc-dns`, lance un NSD
par serveur autoritaire et Unbound dans `ch07-rec`. Il écrit enfin
`/etc/netns/ch07-cli/resolv.conf` : `ip netns exec` monte ce fichier à la place de
`/etc/resolv.conf` pour les commandes lancées dans `ch07-cli`, qui utilisent donc le
récursif du banc.

```text
#!/bin/bash
# Banc DNS du chapitre 07 : une racine, un TLD test., un autoritaire, un récursif.
# Usage : sudo ./banc-dns.sh            (relançable)   sudo ./banc-dns.sh stop
set -eu
D=/run/banc-dns
B=${BIN:-/usr/sbin}        # où se trouvent nsd et unbound
NS="ch07-cli ch07-rec ch07-auth ch07-tld ch07-racine ch07-sw"
for n in $NS; do ip netns pids "$n" 2>/dev/null | xargs -r kill; done
sleep 0.5
for n in $NS; do ip netns del "$n" 2>/dev/null || true; done
rm -rf "$D" /etc/netns/ch07-cli
[ "${1:-}" = stop ] && exit 0
mkdir -p "$D"

# Un commutateur (pont br0) et cinq machines sur 10.7.0.0/24.
ip netns add ch07-sw
ip -n ch07-sw link add br0 type bridge
ip -n ch07-sw link set br0 up
i=0
for m in racine:10.7.0.1 tld:10.7.0.2 auth:10.7.0.3 rec:10.7.0.53 cli:10.7.0.100; do
  n=ch07-${m%%:*}; i=$((i + 1))
  ip netns add "$n"
  ip -n "$n" link set lo up
  ip link add eth0 netns "$n" type veth peer name p$i netns ch07-sw
  ip -n ch07-sw link set p$i master br0 up
  ip -n "$n" addr add "${m#*:}/24" dev eth0
  ip -n "$n" link set eth0 up
done

# Les zones. La racine délègue test. ; test. délègue example.test.
cat > "$D/racine.zone" <<'Z'
$TTL 86400
.                IN SOA a.root.test. admin.nic.test. 1 1800 900 604800 86400
.                IN NS  a.root.test.
a.root.test.     IN A   10.7.0.1
test.            172800 IN NS ns1.nic.test.
ns1.nic.test.    172800 IN A  10.7.0.2
0.7.10.in-addr.arpa. 172800 IN NS ns1.example.test.
Z
cat > "$D/test.zone" <<'Z'
$TTL 3600
test.            IN SOA ns1.nic.test. admin.nic.test. 1 1800 900 604800 900
test.            IN NS  ns1.nic.test.
ns1.nic.test.    IN A   10.7.0.2
a.root.test.     IN A   10.7.0.1
example.test.    172800 IN NS ns1.example.test.
ns1.example.test. 172800 IN A 10.7.0.3
Z
cat > "$D/example.zone" <<'Z'
$TTL 300
@     IN SOA   ns1.example.test. hostmaster.example.test. 2026120401 3600 600 1209600 60
@     IN NS    ns1.example.test.
ns1   IN A     10.7.0.3
@     IN A     10.7.0.80
www   IN A     10.7.0.80
www   IN AAAA  2001:db8::80
app   IN CNAME www.example.test.
@     IN MX    10 mail.example.test.
mail  IN A     10.7.0.25
@     IN TXT   "v=spf1 mx -all"
Z
cat > "$D/rev.zone" <<'Z'
$TTL 300
@     IN SOA ns1.example.test. hostmaster.example.test. 1 3600 600 1209600 60
@     IN NS  ns1.example.test.
80    IN PTR www.example.test.
Z

# NSD, serveur autoritaire : une instance par machine.
nsd_start() { # machine adresse (zone fichier)...
  local m=$1 ip=$2; shift 2
  mkdir -p "$D/$m"
  { printf 'server:\n  ip-address: %s\n  username: ""\n  zonesdir: "%s"\n' "$ip" "$D"
    printf '  pidfile: "%s/%s/nsd.pid"\n  database: ""\n' "$D" "$m"
    printf '  xfrdfile: "%s/%s/xfrd.state"\n  zonelistfile: "%s/%s/zone.list"\n' "$D" "$m" "$D" "$m"
    printf '  logfile: "%s/%s/nsd.log"\nremote-control:\n  control-enable: no\n' "$D" "$m"
    while [ $# -gt 0 ]; do printf 'zone:\n  name: "%s"\n  zonefile: "%s"\n' "$1" "$2"; shift 2; done
  } > "$D/$m/nsd.conf"
  ip netns exec "ch07-$m" "$B/nsd" -c "$D/$m/nsd.conf"
}
nsd_start racine 10.7.0.1 . racine.zone
nsd_start tld 10.7.0.2 test. test.zone
nsd_start auth 10.7.0.3 example.test. example.zone 0.7.10.in-addr.arpa. rev.zone

# Unbound, résolveur récursif : sa seule connaissance est l'adresse de la racine.
mkdir -p "$D/rec"
printf '. 3600000 IN NS a.root.test.\na.root.test. 3600000 IN A 10.7.0.1\n' > "$D/rec/root.hints"
cat > "$D/rec/unbound.conf" <<U
server:
  interface: 10.7.0.53
  access-control: 10.7.0.0/24 allow
  username: ""
  chroot: ""
  directory: "$D/rec"
  pidfile: "$D/rec/unbound.pid"
  logfile: "$D/rec/unbound.log"
  root-hints: "$D/rec/root.hints"
  do-ip6: no
  module-config: "iterator"
  local-zone: "test." nodefault
  local-zone: "10.in-addr.arpa." nodefault
remote-control:
  control-enable: yes
  control-interface: "$D/rec/ctl.sock"
U
ip netns exec ch07-rec "$B/unbound" -c "$D/rec/unbound.conf"

# Le client utilise le récursif : ip netns exec monte ce fichier sur /etc/resolv.conf.
mkdir -p /etc/netns/ch07-cli
echo "nameserver 10.7.0.53" > /etc/netns/ch07-cli/resolv.conf
echo "banc DNS prêt : racine 10.7.0.1, test. 10.7.0.2, example.test 10.7.0.3, récursif 10.7.0.53"
```

Les sorties recopiées dans les questions ont été relevées sur ce banc en décembre 2026,
avec NSD 4.8.0, Unbound 1.19.2, dig 9.18.39 et la glibc d'Ubuntu 24.04. Deux réglages du
script méritent un mot. Unbound répond par défaut NXDOMAIN pour `test.` et pour les
adresses privées en `10.in-addr.arpa`, parce que ces noms ne doivent jamais partir vers
Internet ; les deux lignes `local-zone: … nodefault` lèvent cette protection sur le banc.
La ligne `module-config: "iterator"` désactive la validation DNSSEC, que la question sur
DNSSEC active après avoir signé les zones.
