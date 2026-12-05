#!/bin/bash
# Supprime tout le labo MLOps : les conteneurs encore présents (marqués sysbank-mlops), le
# réseaux du labo et les quatre images. Les données générées (content/mlops/donnees/) et les
# scripts restent. Relançable : ce qui n'existe plus est ignoré.
set -eu
. "$(dirname "$0")/commun.sh"

# docker ps -a -q --filter label=… : identifiants de tous les conteneurs du labo, arrêtés compris.
ids=$(docker ps -a -q --filter label=sysbank-mlops=1)
if [ -n "$ids" ]; then
  # shellcheck disable=SC2086
  docker rm -f $ids >/dev/null
  echo "conteneurs du labo supprimés"
fi
# Tous les réseaux du labo (le réseau partagé et ceux, par lancement, de 09-api.sh).
for net in $(docker network ls -q --filter label=sysbank-mlops=1); do
  docker network rm "$net" >/dev/null
  echo "réseau $net supprimé"
done
for img in "$IMAGE" "$IMAGE_PROCHE" "$IMAGE_ANCIENNE" "$IMAGE_ANCIENNE_NP126"; do
  if docker image inspect "$img" >/dev/null 2>&1; then
    docker rmi "$img" >/dev/null
    echo "image $img supprimée"
  fi
done
