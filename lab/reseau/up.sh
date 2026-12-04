#!/bin/sh
# Monte le laboratoire réseau de sysbank dans des namespaces réseau Linux (netns).
# Rien n'est configuré sur l'hôte : chaque routeur, hôte et serveur est un netns
# préfixé « sb- », relié aux autres par des paires veth. Idempotent : le script
# démonte d'abord un éventuel labo précédent. À lancer avec sudo.
#
#   LAN A 10.1.0.0/24 (pont sb-swa)        LAN B 10.2.0.0/24 (pont sb-swb)
#   sb-a1 .10   sb-a2 .11                  sb-b1 .10 (web)   sb-dns .53 (dnsmasq)
#          \     /                                 \     /
#          sb-r1 .1 ---- transit 10.0.12.0/30 ---- sb-r2 .1
#            | 10.0.13.0/30
#          sb-gw (NAT masquerade) 203.0.113.1 ---- sb-inet 203.0.113.10 (« Internet »)
#            wg0 10.99.0.1  <==== tunnel WireGuard UDP 51820 ====>  wg0 10.99.0.2
set -eu

[ "$(id -u)" -eq 0 ] || { echo "lance-moi avec sudo" >&2; exit 1; }
for c in ip nft dnsmasq; do
  command -v "$c" >/dev/null 2>&1 || { echo "$c est requis" >&2; exit 1; }
done

DIR="$(cd "$(dirname "$0")" && pwd)"
"$DIR/down.sh" >/dev/null 2>&1 || true
RUN=/run/sysbank-lab
mkdir -p "$RUN"

NS="sb-swa sb-swb sb-a1 sb-a2 sb-b1 sb-dns sb-r1 sb-r2 sb-gw sb-inet"
for n in $NS; do
  ip netns add "$n"
  ip -n "$n" link set lo up
done

# Relie l'interface $2 du netns $1 à l'interface $4 du netns $3 (paire veth).
lien() {
  ip link add "tmp-$2" type veth peer name "tmp-$4"
  ip link set "tmp-$2" netns "$1"
  ip link set "tmp-$4" netns "$3"
  ip -n "$1" link set "tmp-$2" name "$2"
  ip -n "$3" link set "tmp-$4" name "$4"
  ip -n "$1" link set "$2" up
  ip -n "$3" link set "$4" up
}
# Le netns $1 devient un routeur : il transmet les paquets entre ses interfaces.
routeur() { ip netns exec "$1" sysctl -qw net.ipv4.ip_forward=1; }

# Commutateurs : un pont Linux par LAN, dans son propre netns.
for s in sb-swa sb-swb; do
  ip -n "$s" link add br0 type bridge
  ip -n "$s" link set br0 up
done
lien sb-a1 eth0 sb-swa p-a1
lien sb-a2 eth0 sb-swa p-a2
lien sb-r1 lana sb-swa p-r1
lien sb-b1 eth0 sb-swb p-b1
lien sb-dns eth0 sb-swb p-dns
lien sb-r2 lanb sb-swb p-r2
for p in p-a1 p-a2 p-r1; do ip -n sb-swa link set "$p" master br0; done
for p in p-b1 p-dns p-r2; do ip -n sb-swb link set "$p" master br0; done

# Liens point à point entre routeurs.
lien sb-r1 to-r2 sb-r2 to-r1
lien sb-r1 to-gw sb-gw to-r1
lien sb-gw to-inet sb-inet eth0

# Adresses.
ip -n sb-a1 addr add 10.1.0.10/24 dev eth0
ip -n sb-a2 addr add 10.1.0.11/24 dev eth0
ip -n sb-r1 addr add 10.1.0.1/24 dev lana
ip -n sb-b1 addr add 10.2.0.10/24 dev eth0
ip -n sb-dns addr add 10.2.0.53/24 dev eth0
ip -n sb-r2 addr add 10.2.0.1/24 dev lanb
ip -n sb-r1 addr add 10.0.12.1/30 dev to-r2
ip -n sb-r2 addr add 10.0.12.2/30 dev to-r1
ip -n sb-r1 addr add 10.0.13.1/30 dev to-gw
ip -n sb-gw addr add 10.0.13.2/30 dev to-r1
ip -n sb-gw addr add 203.0.113.1/24 dev to-inet
ip -n sb-inet addr add 203.0.113.10/24 dev eth0

# Routes.
for h in sb-a1 sb-a2; do ip -n "$h" route add default via 10.1.0.1; done
for h in sb-b1 sb-dns; do ip -n "$h" route add default via 10.2.0.1; done
routeur sb-r1; routeur sb-r2; routeur sb-gw
ip -n sb-r1 route add 10.2.0.0/24 via 10.0.12.2
ip -n sb-r1 route add default via 10.0.13.2
ip -n sb-r2 route add default via 10.0.12.1
ip -n sb-gw route add 10.1.0.0/24 via 10.0.13.1
ip -n sb-gw route add 10.2.0.0/24 via 10.0.13.1
ip -n sb-gw route add 10.0.12.0/30 via 10.0.13.1
# sb-inet n'a aucune route vers 10.0.0.0/8 : seul le tunnel y mène.

# NAT : ce qui sort de sb-gw vers « Internet » prend l'adresse 203.0.113.1.
ip netns exec sb-gw nft -f - <<'NFT'
table ip nat {
  chain postrouting {
    type nat hook postrouting priority srcnat; policy accept;
    oifname "to-inet" ip saddr 10.0.0.0/8 masquerade
  }
}
NFT

# DNS : dnsmasq écoute seulement sur 10.2.0.53, dans sb-dns, zone lab.test.
ip netns exec sb-dns dnsmasq \
  --conf-file=/dev/null --no-resolv --no-hosts --bind-interfaces \
  --listen-address=10.2.0.53 --except-interface=lo \
  --pid-file="$RUN/dnsmasq.pid" \
  --local=/lab.test/ --domain=lab.test \
  --host-record=web.lab.test,10.2.0.10 \
  --host-record=a1.lab.test,10.1.0.10 \
  --host-record=dns.lab.test,10.2.0.53 \
  --cname=www.lab.test,web.lab.test \
  --mx-host=lab.test,web.lab.test,10

# WireGuard entre sb-gw et sb-inet, si le module et l'outil wg sont là.
if command -v wg >/dev/null 2>&1 && modprobe wireguard 2>/dev/null; then
  umask 077
  wg genkey >"$RUN/gw.key";   wg pubkey <"$RUN/gw.key"   >"$RUN/gw.pub"
  wg genkey >"$RUN/inet.key"; wg pubkey <"$RUN/inet.key" >"$RUN/inet.pub"
  for n in sb-gw sb-inet; do ip -n "$n" link add wg0 type wireguard; done
  ip netns exec sb-gw wg set wg0 listen-port 51820 private-key "$RUN/gw.key" \
    peer "$(cat "$RUN/inet.pub")" allowed-ips 10.99.0.2/32
  ip netns exec sb-inet wg set wg0 private-key "$RUN/inet.key" \
    peer "$(cat "$RUN/gw.pub")" allowed-ips 10.99.0.1/32,10.1.0.0/24,10.2.0.0/24 \
    endpoint 203.0.113.1:51820 persistent-keepalive 25
  ip -n sb-gw addr add 10.99.0.1/24 dev wg0
  ip -n sb-inet addr add 10.99.0.2/24 dev wg0
  for n in sb-gw sb-inet; do ip -n "$n" link set wg0 up; done
  ip -n sb-inet route add 10.1.0.0/24 dev wg0
  ip -n sb-inet route add 10.2.0.0/24 dev wg0
  echo "tunnel WireGuard monté"
else
  echo "wireguard absent : labo monté sans tunnel" >&2
fi

echo "labo réseau monté : $NS"
