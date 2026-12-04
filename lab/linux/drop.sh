#!/bin/bash
# Arrête le clone sb-linux-<préfixe> et supprime sa définition et ses disques.
# La référence et l'état propre ne sont pas touchés. Sans effet si le clone n'existe pas.
#
#   ./drop.sh <préfixe>
set -eu
. "$(dirname "$0")/commun.sh"

[ $# -eq 1 ] || meurt "usage : $0 <préfixe>"
[[ "$1" =~ ^[a-z0-9][a-z0-9-]{0,20}$ ]] || meurt "préfixe invalide : $1"
supprime "$REF-$1"
echo "$REF-$1 supprimé"
