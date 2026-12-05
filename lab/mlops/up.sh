#!/bin/bash
# Construit les images du labo MLOps. Relançable : docker build réutilise son cache, une image
# déjà à jour se « reconstruit » en une seconde.
#
#   ./up.sh            construit les quatre images
#   ./up.sh --travail  construit seulement l'image de travail (celle de tous les scénarios)
#
# Images (noms et versions dans versions.env) :
#   travail        Python 3.12, scikit-learn 1.9.1      requirements.txt
#   proche         Python 3.12, scikit-learn 1.6.1      requirements-proche.txt
#   ancien         Python 3.11, numpy 1.24, sklearn 1.2 requirements-ancien.txt
#   ancien-np126   la même avec numpy 1.26              requirements-ancien-np126.txt
set -eu
. "$(dirname "$0")/commun.sh"

construit() {
  # docker build -t : nom de l'image ; --build-arg : valeur d'un ARG du Dockerfile ;
  # --label : étiquette qui permet à down.sh de retrouver ce que le labo a créé ;
  # -q : n'affiche que l'identifiant de l'image ; le dernier argument est le contexte.
  docker build -q -t "$1" \
    --build-arg "PYTHON_IMAGE=$2" \
    --build-arg "REQS=$3" \
    --label sysbank-mlops=1 \
    "$ICI" >/dev/null
  echo "$1 prête"
}

construit "$IMAGE" "$PYTHON_IMAGE" requirements.txt
if [ "${1:-}" != --travail ]; then
  construit "$IMAGE_PROCHE" "$PYTHON_IMAGE" requirements-proche.txt
  construit "$IMAGE_ANCIENNE" "$PYTHON_IMAGE_ANCIENNE" requirements-ancien.txt
  construit "$IMAGE_ANCIENNE_NP126" "$PYTHON_IMAGE_ANCIENNE" requirements-ancien-np126.txt
fi
echo "essai : $ICI/x.sh -- python -c 'import sklearn; print(sklearn.__version__)'"
