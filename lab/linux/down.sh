#!/bin/bash
# Supprime tout le labo Linux : les clones, la référence sb-linux, leurs disques et l'état
# propre figé. Garde seulement l'image Debian téléchargée (cache/), pour que up.sh ne la
# retélécharge pas. Le réseau libvirt « default » n'est pas touché.
# Jamais lancé par un agent de rédaction : il efface le travail de tous.
set -eu
. "$(dirname "$0")/commun.sh"

for vm in $(clones) "$REF"; do
  supprime "$vm"
  echo "$vm supprimée"
done
sudo rm -f "$PROPRE"
echo "état propre supprimé ; image en cache gardée : $CACHE"
