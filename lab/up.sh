#!/bin/sh
# Monte le laboratoire de kubebank : télécharge kind et kubectl aux versions
# épinglées dans versions.env, puis crée un cluster de 4 nœuds dans Docker.
# Le script est idempotent : le relancer ne recrée rien de ce qui existe.
set -eu

LAB="$(cd "$(dirname "$0")" && pwd)"
. "$LAB/versions.env"
BIN="$LAB/bin"
KUBECONFIG_FILE="$LAB/kubeconfig"
mkdir -p "$BIN"

case "$(uname -m)" in
  x86_64) ARCH=amd64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "architecture non prise en charge : $(uname -m)" >&2; exit 1 ;;
esac
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"

command -v docker >/dev/null 2>&1 || { echo "docker est requis" >&2; exit 1; }

# curl : -f échoue sur une erreur HTTP, -sS reste silencieux sauf en cas
# d'erreur, -L suit les redirections, -o écrit dans le fichier nommé.
if [ ! -x "$BIN/kind" ] || ! "$BIN/kind" version | grep -q "$KIND_VERSION"; then
  curl -fsSLo "$BIN/kind" "https://kind.sigs.k8s.io/dl/$KIND_VERSION/kind-$OS-$ARCH"
  chmod +x "$BIN/kind"
fi
if [ ! -x "$BIN/kubectl" ] || ! "$BIN/kubectl" version --client | grep -q "$KUBECTL_VERSION"; then
  curl -fsSLo "$BIN/kubectl" "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/$OS/$ARCH/kubectl"
  chmod +x "$BIN/kubectl"
fi

# kind create cluster : --name nomme le cluster, --image fixe la version de
# Kubernetes des nœuds, --config décrit les nœuds, --kubeconfig écrit les
# accès dans un fichier à part pour ne pas toucher à ~/.kube/config,
# --wait attend que le control plane soit prêt.
if "$BIN/kind" get clusters 2>/dev/null | grep -qx "$CLUSTER_NAME"; then
  echo "le cluster $CLUSTER_NAME existe déjà"
  "$BIN/kind" export kubeconfig --name "$CLUSTER_NAME" --kubeconfig "$KUBECONFIG_FILE"
else
  "$BIN/kind" create cluster --name "$CLUSTER_NAME" --image "$NODE_IMAGE" \
    --config "$LAB/kind-config.yaml" --kubeconfig "$KUBECONFIG_FILE" --wait 180s
fi

# metrics-server fournit les mesures de `kubectl top` et du HorizontalPodAutoscaler. Le
# livre suppose qu'il est là. Dans kind, les certificats des kubelets ne sont pas signés
# par l'autorité du cluster : l'option --kubelet-insecure-tls, réservée à un laboratoire,
# dit à metrics-server de ne pas les vérifier.
# kubectl apply -f : crée ou met à jour les objets du manifeste ; patch --type=json :
# modifie l'objet par une liste d'opérations ; rollout status --timeout : attend que le
# Deployment soit prêt, au plus le temps indiqué.
KC="$BIN/kubectl --kubeconfig $KUBECONFIG_FILE"
if ! $KC -n kube-system get deployment metrics-server >/dev/null 2>&1; then
  $KC apply -f "https://github.com/kubernetes-sigs/metrics-server/releases/download/$METRICS_SERVER_VERSION/components.yaml"
  $KC -n kube-system patch deployment metrics-server --type=json \
    -p '[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
fi
$KC -n kube-system rollout status deployment/metrics-server --timeout=180s

cat <<EOF

Laboratoire prêt. Dans chaque terminal où tu veux rejouer les commandes du livre :

  export KUBECONFIG="$KUBECONFIG_FILE"
  export PATH="$BIN:\$PATH"
  kubectl get nodes
EOF
