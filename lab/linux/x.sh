#!/bin/bash
# Exécute une commande dans une VM du labo Linux, par ssh avec la clé du labo.
#
#   ./x.sh [--vm NOM] [--user COMPTE] -- commande [arguments…]
#
#   --vm NOM      sb-linux (défaut), ou un clone : sb-linux-<préfixe> ou simplement <préfixe>
#   --user COMPTE compte qui exécute la commande (défaut : admin, qui a sudo sans mot de passe) ;
#                 root ou n'importe quel compte de la VM, via sudo -u COMPTE -i (shell de
#                 connexion du compte : son HOME, ses groupes, son environnement)
#
# La commande est passée telle quelle au shell de la VM, comme avec ssh : un seul argument
# entre apostrophes peut contenir des tubes et des redirections
# (./x.sh -- 'journalctl -k | grep -i oom'). La sortie est brute (pas de terminal alloué)
# et le code de retour est celui de la commande.
set -eu
. "$(dirname "$0")/commun.sh"

VM=$REF
COMPTE=admin
while [ $# -gt 0 ]; do
  case "$1" in
    --vm) VM="$2"; shift 2 ;;
    --user) COMPTE="$2"; shift 2 ;;
    --) shift; break ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || meurt "usage : $0 [--vm NOM] [--user COMPTE] -- commande…"
case "$VM" in "$REF"|"$REF"-*) ;; *) VM="$REF-$VM" ;; esac

IP=$(adresse "$VM") || meurt "$VM : adresse introuvable (VM arrêtée ou absente ?)"

if [ "$COMPTE" = admin ]; then
  exec ssh "${SSH_OPTS[@]}" "admin@$IP" "$*"
fi
# sudo -u COMPTE -i : shell de connexion du compte ; bash -c reçoit la commande entière
# (printf %q la protège pour le shell distant d'ssh, sudo -i la reprotège pour le sien).
exec ssh "${SSH_OPTS[@]}" "admin@$IP" sudo -u "$COMPTE" -i bash -c "$(printf '%q' "$*")"
