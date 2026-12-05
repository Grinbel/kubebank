#!/bin/bash
# Module 5 : l'API refuse de démarrer quand l'environnement ne correspond pas au modèle.
#
#   lab/mlops/scenarios/11-api-versions.sh
#
# Lance uvicorn avec le modèle sérialisé en scikit-learn 1.9.1 dans l'image « proche »
# (scikit-learn 1.6.1), sans réseau : le contrôle des versions de api/app.py doit refuser.
# Puis le même lancement avec VERIFIER_VERSIONS=0, pour montrer ce que le contrôle évite.
set -eu
. "$(dirname "$0")/../commun.sh"

echo "Image proche (scikit-learn $SKLEARN_VERSION_PROCHE), modèle 1.9.1, contrôle actif"
echo "------------------------------------------------------------------------------"
# timeout 20 : arrête uvicorn s'il démarrait quand même (il ne doit pas).
code=0
sortie=$("$ICI/x.sh" --image proche -- timeout 20 uvicorn --app-dir lab/mlops/api app:app \
  --host 127.0.0.1 --port 8000 2>&1) || code=$?
printf '%s\n' "$sortie" | grep -E "^RuntimeError|ERROR|Started|startup" || true
echo "code de sortie d'uvicorn : $code (0 = démarré, autre = refus)"
echo
echo "Même image, contrôle désactivé (VERIFIER_VERSIONS=0), 10 secondes"
echo "-----------------------------------------------------------------"
# docker run -e : variable d'environnement ; timeout 10 coupe le serveur après 10 s.
docker run --rm --hostname labo --network none --label sysbank-mlops=1 \
  -u "$(id -u):$(id -g)" -v "$RACINE:/labo:ro" -w /labo -e VERIFIER_VERSIONS=0 \
  "$IMAGE_PROCHE" timeout 10 uvicorn --app-dir lab/mlops/api app:app --host 127.0.0.1 \
  --port 8000 2>&1 | grep -E "InconsistentVersionWarning|Started|startup|running" | sort | uniq -c \
  | sed 's/^ */  /' | cut -c1-160 || true
