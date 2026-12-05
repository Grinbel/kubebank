#!/bin/bash
# Réglages partagés du labo MLOps, chargés par les autres scripts (ne se lance pas seul).
ICI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=versions.env
. "$ICI/versions.env"
# Dossier monté sous /labo : la racine du dépôt sysbank, pour que les scripts lisent
# lab/mlops/ et écrivent dans content/mlops/donnees/ par des chemins relatifs.
RACINE=$(cd "$ICI/../.." && pwd)

meurt() { echo "erreur : $*" >&2; exit 1; }
command -v docker >/dev/null 2>&1 || meurt "docker est requis"
