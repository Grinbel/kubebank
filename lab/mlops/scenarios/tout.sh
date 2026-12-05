#!/bin/bash
# Rejoue tout le labo MLOps : régénère les données, lance chaque scénario dans un conteneur
# jetable et range chaque sortie dans le dossier donné (défaut : sorties/ à côté de ce script,
# ignoré par git).
#
#   lab/mlops/scenarios/tout.sh [DOSSIER]
set -eu
ICI=$(cd "$(dirname "$0")" && pwd)
LAB=$(dirname "$ICI")
OUT=${1:-$ICI/sorties}
mkdir -p "$OUT"
cd "$LAB/../.."

"$LAB/py.sh" lab/mlops/botgen.py | tee "$OUT/00-botgen.txt"
for s in 01-regle-if-else 02-supervise-duel 03-non-supervise 04-miroir-alouettes 05-carburant \
         06-derive 07-serialise; do
  echo "== $s"
  "$LAB/py.sh" "lab/mlops/scenarios/$s.py" >"$OUT/$s.txt" 2>&1
done
"$LAB/py.sh" --image proche lab/mlops/scenarios/07-serialise.py >"$OUT/07-serialise-proche.txt" 2>&1
M=lab/mlops/modeles/bot-hunter-sklearn-1.9.1.joblib
for im in proche ancien ancien-np126; do
  echo "== 08-charge ($im)"
  "$LAB/py.sh" --image "$im" lab/mlops/scenarios/08-charge.py "$M" >"$OUT/08-charge-$im.txt" 2>&1 || true
done
"$LAB/py.sh" lab/mlops/scenarios/08-charge.py lab/mlops/modeles/bot-hunter-sklearn-1.6.1.joblib \
  >"$OUT/08-charge-travail-depuis-1.6.1.txt" 2>&1
echo "== 10-mauvaise-entree"
"$LAB/py.sh" lab/mlops/scenarios/10-mauvaise-entree.py >"$OUT/10-mauvaise-entree.txt" 2>&1
echo "== 12-surveillance"
"$LAB/py.sh" lab/mlops/scenarios/12-surveillance.py >"$OUT/12-surveillance.txt" 2>&1
echo "== 11-api-versions"
"$ICI/11-api-versions.sh" >"$OUT/11-api-versions.txt" 2>&1
echo "== 09-api"
"$ICI/09-api.sh" >"$OUT/09-api.txt" 2>&1
echo "sorties dans $OUT"
