#!/bin/bash
# Module 5 : l'API Bot Hunter dans un conteneur, interrogée depuis un second conteneur.
#
#   lab/mlops/scenarios/09-api.sh
#
# Crée un réseau propre à ce lancement, démarre l'API (conteneur sysbank-mlops-api-<instance>,
# dépôt monté en lecture seule), lance le client (sysbank-mlops-client-<instance>), affiche le
# journal de l'API, puis arrête l'API et supprime ce réseau, et rien d'autre.
# <instance> vaut SB_INSTANCE s'il est défini, sinon le numéro de processus du script : deux
# lancements en parallèle ne partagent aucune ressource. Les noms n'apparaissent pas dans la sortie.
# Prérequis : up.sh, et le modèle de 07-serialise.py dans lab/mlops/modeles/.
set -eu
. "$(dirname "$0")/../commun.sh"

INST=${SB_INSTANCE:-$$}
API=sysbank-mlops-api-$INST
NET=$RESEAU-$INST
CREE_NET=0
CREE_API=0
nettoie() {
  # Ne supprime que ce que ce lancement a créé.
  [ "$CREE_API" = 1 ] && docker stop "$API" >/dev/null 2>&1
  [ "$CREE_NET" = 1 ] && docker network rm "$NET" >/dev/null 2>&1
  return 0
}
trap nettoie EXIT

docker network inspect "$NET" >/dev/null 2>&1 && meurt "le réseau $NET existe déjà (autre lancement avec la même instance ?)"
docker network create --label sysbank-mlops=1 "$NET" >/dev/null
CREE_NET=1

# -d : en arrière-plan ; --rm : supprimé à l'arrêt ; -v …:ro : dépôt en lecture seule ;
# --hostname api : nom d'hôte neutre dans le journal.
docker run -d --rm --name "$API" --hostname api --network "$NET" \
  --label sysbank-mlops=1 -u "$(id -u):$(id -g)" -v "$RACINE:/labo:ro" -w /labo \
  "$IMAGE" uvicorn --app-dir lab/mlops/api app:app --host 0.0.0.0 --port 8000 >/dev/null
CREE_API=1

SB_RESEAU=$NET "$ICI/py.sh" --reseau --nom "client-$INST" lab/mlops/scenarios/09-client.py \
  "http://$API:8000"

echo
echo "Journal de l'API (5 premières et 3 dernières lignes)"
echo "----------------------------------------------------"
docker logs "$API" 2>&1 | head -5
echo "  …"
docker logs "$API" 2>&1 | tail -3
