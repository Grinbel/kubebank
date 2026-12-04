#!/bin/sh
# Démonte le laboratoire réseau de sysbank : arrête dnsmasq, supprime les netns
# « sb-* » (leurs interfaces, routes et règles disparaissent avec eux) et le
# dossier d'état. Idempotent. À lancer avec sudo.
set -u
[ "$(id -u)" -eq 0 ] || { echo "lance-moi avec sudo" >&2; exit 1; }
RUN=/run/sysbank-lab
if [ -f "$RUN/dnsmasq.pid" ]; then
  kill "$(cat "$RUN/dnsmasq.pid")" 2>/dev/null || true
fi
for n in $(ip netns list | awk '/^sb-/ {print $1}'); do
  ip netns pids "$n" 2>/dev/null | xargs -r kill 2>/dev/null || true
  ip netns del "$n"
done
rm -rf "$RUN"
echo "labo réseau démonté"
