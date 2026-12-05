#!/bin/bash
# Lance une commande dans un conteneur jetable du labo MLOps.
#
#   ./x.sh [--image NOM] [--reseau] [--nom NOM] [--] commande [arguments…]
#
#   --image NOM image à utiliser : travail (défaut), proche, ancien ou ancien-np126 (module 5,
#               voir up.sh) ; --ancien est un raccourci pour --image ancien
#   --reseau    branche le conteneur sur le réseau Docker du labo (RESEAU, créé s'il manque ;
#               SB_RESEAU=nom en choisit un autre, ce que fait 09-api.sh pour avoir un réseau
#               propre à chaque lancement), pour faire parler deux conteneurs ; par défaut aucun
#   --nom NOM   nom du conteneur (préfixé sysbank-mlops-), utile pour le joindre sur le réseau
#
# La racine du dépôt est montée sous /labo (dossier courant du conteneur), le nom d'hôte est
# « labo » et le conteneur tourne avec ton UID : les fichiers écrits t'appartiennent et aucune
# sortie ne trahit un chemin ou un nom de l'hôte. Le conteneur est supprimé à la sortie (--rm).
set -eu
. "$(dirname "$0")/commun.sh"

IMG=$IMAGE
NET=none
NOM=
while [ $# -gt 0 ]; do
  case "$1" in
    --ancien) IMG=$IMAGE_ANCIENNE; shift ;;
    --image)
      case "$2" in
        travail) IMG=$IMAGE ;;
        proche) IMG=$IMAGE_PROCHE ;;
        ancien) IMG=$IMAGE_ANCIENNE ;;
        ancien-np126) IMG=$IMAGE_ANCIENNE_NP126 ;;
        *) meurt "image inconnue : $2 (travail, proche, ancien, ancien-np126)" ;;
      esac
      shift 2 ;;
    --reseau) NET=${SB_RESEAU:-$RESEAU}; shift ;;
    --nom) NOM="sysbank-mlops-$2"; shift 2 ;;
    --) shift; break ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || meurt "usage : $0 [--image NOM] [--reseau] [--nom NOM] [--] commande…"
docker image inspect "$IMG" >/dev/null 2>&1 || meurt "$IMG absente : lance $ICI/up.sh"

if [ "$NET" != none ] && ! docker network inspect "$NET" >/dev/null 2>&1; then
  docker network create --label sysbank-mlops=1 "$NET" >/dev/null
fi

# -i : entrée standard gardée ouverte ; -t seulement si on est dans un terminal ;
# --rm : conteneur supprimé à la sortie ; -u : UID:GID de l'appelant ; -v : montage ;
# -w : dossier courant ; --network : réseau (none = aucune interface hors loopback).
OPTS=(--rm -i --hostname labo -u "$(id -u):$(id -g)" -v "$RACINE:/labo" -w /labo
      --network "$NET" --label sysbank-mlops=1)
[ -t 0 ] && [ -t 1 ] && OPTS+=(-t)
[ -n "$NOM" ] && OPTS+=(--name "$NOM")
exec docker run "${OPTS[@]}" "$IMG" "$@"
