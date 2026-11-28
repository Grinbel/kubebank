#!/bin/sh
# Détruit le cluster de laboratoire et son fichier d'accès. Les binaires
# téléchargés dans lab/bin sont conservés pour le prochain up.sh.
set -eu

LAB="$(cd "$(dirname "$0")" && pwd)"
. "$LAB/versions.env"

# kind delete cluster : --name désigne le cluster à supprimer.
"$LAB/bin/kind" delete cluster --name "$CLUSTER_NAME"
rm -f "$LAB/kubeconfig"
