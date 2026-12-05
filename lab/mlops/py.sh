#!/bin/bash
# Raccourci : lance un script Python du labo dans un conteneur jetable.
#
#   ./py.sh [--image NOM] [--reseau] [--nom NOM] lab/mlops/scenarios/01-regle.py [arguments…]
#
# Le chemin du script est relatif à la racine du dépôt (montée sous /labo). Les options sont
# celles de x.sh.
set -eu
OPTS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --ancien|--reseau) OPTS+=("$1"); shift ;;
    --nom|--image) OPTS+=("$1" "$2"); shift 2 ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || { echo "usage : $0 [options] script.py [arguments…]" >&2; exit 1; }
exec "$(dirname "$0")/x.sh" "${OPTS[@]}" -- python "$@"
