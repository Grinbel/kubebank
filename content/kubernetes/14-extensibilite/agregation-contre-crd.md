---
id: ext-aggregation
titre: "Quand choisis-tu une API agrégée plutôt qu'une CRD ?"
niveau: 4
tags: [agregation, apiservice, crd, metrics-server]
verifie: cluster
---

## Ce que l'intervieweur cherche

Il existe deux façons d'ajouter un type à l'API de Kubernetes, et presque tout le monde
n'en connaît qu'une. Le jury vérifie que tu sais ce que fait la seconde, pourquoi
metrics-server l'utilise, et ce qu'elle coûte. La réponse qui l'inquiète présente
l'agrégation comme « une CRD en plus puissant » sans parler du serveur à exploiter.

## Réponse en 30 secondes

Avec une CRD, l'API server sert et stocke lui-même le nouveau type, dans etcd, avec du
code générique. Avec la couche d'agrégation, j'enregistre un objet APIService qui réclame
un groupe d'API, et l'API server relaie les requêtes de ce groupe vers un serveur d'API
que je déploie. Je choisis la CRD par défaut : rien à programmer, rien à exploiter. Je
passe à l'agrégation quand il me faut ce que le code générique ne sait pas faire. Cela
couvre un stockage autre qu'etcd, des données calculées à la volée comme les métriques,
ou des sous-ressources autres que `status` et `scale`. Le prix est un serveur à maintenir
disponible, et une panne qui déborde : un APIService indisponible bloque jusqu'à la
suppression des namespaces.

## Comprendre

Sur le laboratoire, `kubectl top nodes` affiche la consommation de chaque nœud. Ces
chiffres sont servis sous le chemin `/apis/metrics.k8s.io/v1beta1`, comme n'importe quel
type de l'API. Pourtant aucune clé d'etcd ne les contient. L'API server ne les connaît
pas : il a relayé la requête à un Pod, `metrics-server`, qui les calcule à partir de ce
que lui rapportent les kubelets.

```diagram
type: blocks
caption: La couche d'agrégation aiguille chaque requête selon son groupe d'API. Les types natifs et ceux des CRD sont servis sur place et stockés dans etcd ; un groupe agrégé part vers un autre serveur.
nodes:
  - {id: kubectl, label: kubectl, sub: "top nodes", at: [1, 2], style: ext}
  - {id: agg, label: couche d'agrégation, sub: "aiguille par groupe", at: [2, 2], style: accent}
  - {id: nat, label: types natifs, sub: "apps/v1 : Local", at: [3, 1]}
  - {id: crd, label: types des CRD, sub: "ext.kubebank.example : Local", at: [3, 2]}
  - {id: ms, label: metrics-server, sub: "metrics.k8s.io : Service", at: [3, 3]}
  - {id: etcd, label: etcd, at: [4, 1], style: store}
  - {id: kubelet, label: kubelets, sub: "source des mesures", at: [4, 3]}
groups:
  - {label: kube-apiserver, from: [2, 1], to: [3, 2]}
edges:
  - kubectl -> agg
  - agg -> nat
  - agg -> crd
  - agg => ms: relaie en HTTPS
  - nat -> etcd
  - crd -> etcd
  - ms -> kubelet: collecte
```

Le mécanisme repose sur un objet, l'APIService. Il en existe un par couple groupe et
version. Pour les types natifs et pour les groupes créés par des CRD, il est marqué
`Local` : l'API server sert ces chemins lui-même. Pour un groupe agrégé, il désigne un
Service du cluster. La couche d'agrégation, qui tourne dans le processus de l'API server,
relaie alors vers ce Service toute requête dont le chemin commence par ce groupe.

Le relais ne court-circuite pas la sécurité. L'API server authentifie d'abord
l'utilisateur et vérifie ses droits sur le chemin demandé. Il ouvre ensuite une connexion
vers le serveur d'extension en présentant son propre certificat client, et transmet
l'identité de l'utilisateur dans des en-têtes HTTP. Le serveur d'extension vérifie que la
requête vient bien de l'API server, grâce à une autorité de certification publiée dans un
ConfigMap de `kube-system`. Il demande ensuite à l'API server si cet utilisateur a le droit
de faire cette action. Les règles RBAC s'écrivent donc comme pour un type natif.

Ce montage donne au serveur d'extension une liberté totale sur ce qu'il fait d'une
requête. La documentation liste ce que l'agrégation permet et que les CRD ne permettent
pas : un stockage différent d'etcd, des sous-ressources autres que `status` et `scale`,
le strategic merge patch, l'encodage Protocol Buffers. Les métriques illustrent le premier
point : une valeur qui change toutes les quelques secondes n'a rien à faire dans etcd.

Le coût est à la mesure de cette liberté. Il faut écrire un serveur d'API, le déployer,
gérer ses certificats et le garder disponible, alors qu'une CRD ne demande rien de tout
cela. La découverte doit faire l'aller-retour en moins de cinq secondes. Et la panne n'est
pas contenue. Quand le serveur d'extension ne répond plus, son groupe renvoie une erreur
503, ce qui est attendu. Mais les composants qui parcourent tous les types du cluster
butent aussi sur ce groupe. Le contrôleur de namespaces en fait partie : il ne peut plus
garantir qu'un namespace est vide, donc il ne le supprime plus.

## Vérifie-le toi-même

La première partie est en lecture seule. Liste trois APIServices : un groupe natif, un
groupe issu d'une CRD si tu as installé celle de [[ext-crd-schema]], et celui des
métriques.

```bash
kubectl get apiservices | grep -E 'NAME|metrics|ext.kubebank|v1.apps '
```

- `-E` : active les expressions régulières étendues, pour l'alternative `|`.

```console
NAME                                SERVICE                      AVAILABLE   AGE
v1.apps                             Local                        True        70m
v1.ext.kubebank.example             Local                        True        10m
v1beta1.metrics.k8s.io              kube-system/metrics-server   True        42m
```

Le groupe de la CRD est `Local`, comme `apps`. Seul `metrics.k8s.io` désigne un Service.
Interroge ce groupe par son chemin, puis cherche ses objets dans etcd. Prédis le nombre de
clés trouvées.

```bash
kubectl get --raw /apis/metrics.k8s.io/v1beta1/nodes/kubebank-worker
kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdctl \
  --cacert /etc/kubernetes/pki/etcd/ca.crt \
  --cert /etc/kubernetes/pki/etcd/server.crt \
  --key /etc/kubernetes/pki/etcd/server.key \
  get /registry --prefix --keys-only | grep -c -E 'metrics.k8s.io/(nodes|pods)'
```

- `--raw` : envoie un GET au chemin donné et affiche la réponse brute.
- `-n kube-system` : le namespace du Pod etcd.
- `--cacert`, `--cert`, `--key` : l'autorité et le certificat client présentés à etcd.
- `--prefix` : renvoie toutes les clés qui commencent par `/registry`.
- `--keys-only` : affiche les noms des clés sans leur contenu.
- `-c` : `grep` compte les lignes correspondantes au lieu de les afficher.

```console
{"kind":"NodeMetrics","apiVersion":"metrics.k8s.io/v1beta1","metadata":{"name":"kubebank-worker","creationTimestamp":"2026-11-27T21:40:21Z","labels":{"beta.kubernetes.io/arch":"amd64","beta.kubernetes.io/os":"linux","kubernetes.io/arch":"amd64","kubernetes.io/hostname":"kubebank-worker","kubernetes.io/os":"linux","topology.kubernetes.io/zone":"zone-a"}},"timestamp":"2026-11-27T21:40:11Z","window":"20.034s","usage":{"cpu":"81228261n","memory":"710432Ki"}}
0
```

L'objet `NodeMetrics` existe dans l'API, et etcd n'en contient aucun. Regarde enfin ce que
l'API server publie pour que le serveur d'extension puisse l'authentifier.

```bash
kubectl -n kube-system get configmap extension-apiserver-authentication \
  -o jsonpath='{.data}' | tr ',' '\n' | cut -c1-90
```

- `-o jsonpath='{.data}'` : n'affiche que les données du ConfigMap.
- `tr ',' '\n'` : coupe le JSON à chaque virgule, une entrée par ligne.
- `-c1-90` : `cut` ne garde que les 90 premiers caractères de chaque ligne.

```console
{"client-ca-file":"-----BEGIN CERTIFICATE-----\nMIIDBTCCAe2gAwIBAgIIBguASk8u/d4wDQYJKoZIhv
"requestheader-allowed-names":"[\"front-proxy-client\"]"
"requestheader-client-ca-file":"-----BEGIN CERTIFICATE-----\nMIIDETCCAfmgAwIBAgIIWnyHqSGL6
"requestheader-extra-headers-prefix":"[\"X-Remote-Extra-\"]"
"requestheader-group-headers":"[\"X-Remote-Group\"]"
"requestheader-username-headers":"[\"X-Remote-User\"]"}
```

On y lit le nom du certificat client attendu, `front-proxy-client`, et les en-têtes qui
portent l'identité de l'utilisateur. La seconde partie provoque la panne. Fais-la sur un
laboratoire à toi, jamais sur un cluster partagé : elle gêne toute suppression de
namespace. Enregistre un APIService dont le Service n'existe pas. La première commande
échoue sans conséquence si le namespace `demo-ext` existe déjà.

```bash
kubectl create namespace demo-ext
kubectl apply -f - <<'EOF'
apiVersion: apiregistration.k8s.io/v1
kind: APIService
metadata:
  name: v1.ext-agg.kubebank.example
spec:
  group: ext-agg.kubebank.example
  version: v1
  groupPriorityMinimum: 1000
  versionPriority: 15
  insecureSkipTLSVerify: true
  service:
    namespace: demo-ext
    name: serveur-absent
    port: 443
EOF
kubectl get apiservice v1.ext-agg.kubebank.example
kubectl get --raw /apis/ext-agg.kubebank.example/v1
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.

```console
namespace/demo-ext created
apiservice.apiregistration.k8s.io/v1.ext-agg.kubebank.example created
NAME                          SERVICE                   AVAILABLE                 AGE
v1.ext-agg.kubebank.example   demo-ext/serveur-absent   False (ServiceNotFound)   5s
Error from server (ServiceUnavailable): the server is currently unable to handle the request
```

Le groupe est réclamé et personne ne le sert. Crée maintenant un namespace sans aucun
rapport et supprime-le. Attends une vingtaine de secondes après la suppression avant de
lancer les deux lectures : le contrôleur de namespaces n'écrit pas ses conditions tout de
suite.

```bash
kubectl create namespace demo-ext-victime
kubectl delete namespace demo-ext-victime --wait=false
kubectl get namespace demo-ext-victime
kubectl get namespace demo-ext-victime \
  -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type}{": "}{.message}{"\n"}{end}'
```

- `--wait=false` : rend la main sans attendre la disparition du namespace.
- `-o jsonpath='{range ...}...{end}'` : affiche le type et le message des conditions dont
  le statut vaut `True`.

```console
namespace/demo-ext-victime created
namespace "demo-ext-victime" deleted
NAME               STATUS        AGE
demo-ext-victime   Terminating   20s
NamespaceDeletionDiscoveryFailure: Discovery failed for some groups, 1 failing: unable to retrieve the complete list of server APIs: ext-agg.kubebank.example/v1: stale GroupVersion discovery: ext-agg.kubebank.example/v1
```

Un namespace vide reste bloqué à cause d'un groupe d'API qu'il n'utilise pas. Retire
l'APIService fautif, attends une dizaine de secondes et regarde de nouveau.

```bash
kubectl delete apiservice v1.ext-agg.kubebank.example
kubectl get namespace demo-ext-victime
```

```console
apiservice.apiregistration.k8s.io "v1.ext-agg.kubebank.example" deleted
Error from server (NotFound): namespaces "demo-ext-victime" not found
```

Le namespace bloqué a disparu dès que le groupe fautif n'a plus été annoncé. Le namespace
`demo-ext` sert aux autres questions du chapitre ; `kubectl delete namespace demo-ext` le
retire quand tu as fini.

## Idée reçue

« `kubectl top` lit les métriques dans l'API server. » L'API server ne détient aucune
métrique de consommation. Il relaie la requête vers metrics-server, un Pod ordinaire. Si
ce Pod est arrêté, plus personne ne répond pour `metrics.k8s.io` : `kubectl top` et le
HorizontalPodAutoscaler, qui lisent cette API, n'ont plus de mesures, alors que tout le
reste de l'API fonctionne. La colonne `AVAILABLE` de `kubectl get apiservices` est le premier endroit où regarder.

## Relances probables

- **Comment s'appliquent les droits sur une API agrégée ?** Comme ailleurs : l'API server
  autorise la requête sur le chemin, puis le serveur d'extension redemande une vérification
  par SubjectAccessReview, une demande d'autorisation adressée à l'API server. Les rôles RBAC nomment le groupe `metrics.k8s.io` et ses
  ressources.
- **Un namespace reste en `Terminating` et ne contient plus rien : que regardes-tu ?** Ses
  conditions, puis `kubectl get apiservices`. Une ligne `False` explique une condition
  `NamespaceDeletionDiscoveryFailure`. L'autre cause classique est un finalizer, voir
  [[ext-finalizers]].
- **Peut-on avoir plusieurs versions et de la conversion avec une CRD ?** Oui, par un
  webhook de conversion : le besoin de plusieurs versions ne justifie pas à lui seul une
  API agrégée. Voir [[ext-crd-versions]].
- **Qu'est-ce qui reste impossible avec une CRD ?** Stocker ailleurs que dans etcd, servir
  des données qui ne sont pas des objets persistés, et exposer des sous-ressources comme
  `logs` ou `exec`. Ce que la CRD sait faire seule est décrit dans [[ext-crd]].

## Ce qui distingue une réponse senior

Une réponse senior traite un APIService comme une dépendance du control plane, au même
titre qu'un webhook d'admission. Elle fait tourner le serveur d'extension en plusieurs
réplicas, répartis sur des nœuds différents, et surveille la condition `Available` de
chaque APIService. Elle connaît la portée réelle de la panne, relevée ci-dessus : au-delà
du groupe lui-même, la suppression de n'importe quel namespace se bloque. Elle sait aussi
que les CRD offrent la validation, les versions multiples et les sous-ressources `status`
et `scale`. L'agrégation est donc réservée aux cas que ces mécanismes ne couvrent pas,
dont les API de métriques qui alimentent l'autoscaling.

## Sources

- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/apiserver-aggregation/ — Kubernetes API Aggregation Layer : l'APIService réclame un chemin d'API, la couche d'agrégation tourne dans kube-apiserver et relaie ; la découverte doit répondre en cinq secondes au plus.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/#advanced-features-and-flexibility — Custom Resources, section « Advanced features and flexibility » : le tableau de ce que permettent les CRD et les API agrégées, dont le stockage, les autres sous-ressources, le strategic merge patch et Protocol Buffers.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/#comparing-ease-of-use — même page, section « Comparing ease of use » : une CRD ne demande ni programmation ni service supplémentaire, une API agrégée demande les deux.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/configure-aggregation-layer/#authentication-flow — Configure the Aggregation Layer, section « Authentication Flow » : l'API server authentifie et autorise, relaie avec son certificat client et des en-têtes, et le serveur d'extension autorise par SubjectAccessReview.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/configure-aggregation-layer/#extension-apiserver-authenticates-the-request — même page, section « Extension Apiserver Authenticates the Request » : le ConfigMap de `kube-system` qui publie l'autorité, les noms admis et les en-têtes.
- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/ — Resource metrics pipeline : metrics-server collecte les mesures auprès des kubelets et les expose par l'API `metrics.k8s.io`, que lisent `kubectl top` et l'autoscaling.
