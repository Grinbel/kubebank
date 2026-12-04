#!/bin/bash
# Crée un clone jetable de la référence : sb-linux-<préfixe>, 1 Gio de RAM, 2 vCPU, disque
# en copie sur écriture adossé à l'état propre figé (sb-linux-propre.qcow2). Le clone part
# donc de l'état propre, pas de l'état courant de la référence, et rien de ce qu'il fait
# n'atteint la référence ni l'état propre : on peut y casser le noyau ou le démarrage.
#
#   ./clone.sh <préfixe>     puis   ./x.sh --vm <préfixe> -- …     et enfin   ./drop.sh <préfixe>
#
# Trois clones au plus en même temps (mémoire de l'hôte). Si le clone existe déjà, il est
# démarré au besoin et rien n'est recréé.
set -eu
. "$(dirname "$0")/commun.sh"

[ $# -eq 1 ] || meurt "usage : $0 <préfixe>"
# Préfixe : minuscules, chiffres et tirets, comme un nom d'hôte.
[[ "$1" =~ ^[a-z0-9][a-z0-9-]{0,20}$ ]] || meurt "préfixe invalide : $1"
VM="$REF-$1"

sudo test -f "$PROPRE" || meurt "état propre absent : lance up.sh d'abord"
reseau_pret

if existe "$VM"; then
  [ "$(virsh domstate "$VM")" = running ] || virsh start "$VM" >/dev/null
  echo "$VM existe déjà"
else
  n=$(clones | grep -c . || true)
  [ "$n" -lt "$MAX_CLONES" ] || meurt "déjà $n clones ($(clones | tr '\n' ' ')) : drop.sh d'abord"
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  disque_cow "$VM"
  amorce_commune "$TMP" "$VM"
  fabrique_iso "$TMP" "$DISQUES/$VM-seed.iso"
  cree_vm "$VM" 1024
  echo "$VM créé"
fi
attend_ssh "$VM" 300
attend_cloudinit "$VM"
echo "$VM prêt : $(dirname "$0")/x.sh --vm $1 -- …"
