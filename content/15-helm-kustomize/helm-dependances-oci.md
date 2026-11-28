---
id: pkg-dependances-oci
titre: "Comment un chart en réutilise-t-il d'autres : dépendances, sous-charts, library charts et registres OCI ?"
niveau: 3
tags: [helm, dependances, oci, library-chart]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà assemblé une application à partir de plusieurs charts,
et si tu sais d'où viennent les values d'un sous-chart. La réponse qui l'inquiète croit
qu'une dépendance donne une release séparée, ou que le sous-chart lit les values du parent.

## Réponse en 30 secondes

Un chart déclare ses dépendances dans `Chart.yaml`, avec un nom, une version et un
dépôt. `helm dependency update` les télécharge sous forme d'archives dans le dossier
`charts/` et fige les versions dans `Chart.lock`. Une dépendance ainsi embarquée est un
sous-chart : il est rendu avec le parent, dans la même release. Le parent règle les
values du sous-chart sous une clé qui porte son nom, le sous-chart ne voit jamais celles
du parent, et la clé `global` est visible de tous. Une library chart est une dépendance
qui ne fournit que des fragments de modèles et ne s'installe pas seule. Enfin un chart se
publie dans un registre OCI comme une image, et se désigne par une adresse `oci://`,
aussi bien pour l'installer que comme dépôt d'une dépendance.

## Comprendre

Dans le laboratoire, le chart `shop` dépend de deux autres. `cache` est un chart
ordinaire, avec `size: 1` par défaut. `common` est une library chart qui ne contient
qu'un fragment de labels. Le fichier de values de `shop` contient `cache.size: 2`. Le
rendu produit deux ConfigMaps dans une seule release : celui de `shop`, avec les labels
venus de `common`, et celui de `cache`, avec `size: "2"`.

```diagram
type: blocks
caption: Le chart parent embarque ses dépendances. Il prend des fragments de modèles dans la library chart, règle les values du sous-chart, et le tout donne une seule release.
nodes:
  - {id: lib, label: common, sub: "library chart, fragments", at: [1, 1], style: muted}
  - {id: shop, label: shop, sub: "chart parent", at: [2, 1], style: accent}
  - {id: cache, label: cache, sub: "sous-chart, size: 1", at: [3, 1]}
  - {id: rel, label: release demo, sub: "demo-shop, demo-cache", at: [2, 2]}
edges:
  - lib -> shop: include
  - shop -> cache: "cache.size: 2"
  - shop -> rel: helm install
```

La déclaration se fait dans le champ `dependencies` de `Chart.yaml`. Chaque entrée donne
un nom, une version, qui peut être une plage SemVer, et un dépôt : une adresse HTTP, une
adresse `oci://`, ou un chemin `file://` pour un chart voisin. La commande
`helm dependency update` résout les versions, place les archives dans `charts/` et écrit
`Chart.lock`, qui note les versions exactes retenues. `helm dependency build` reconstruit
ensuite `charts/` à partir de ce fichier, ce qui donne des rendus reproductibles en CI.

À l'installation, Helm réunit les objets du parent et de tous ses sous-charts en un seul
ensemble, les trie par type et les crée dans cet ordre. Il n'y a donc qu'une release,
qu'un historique, et un `helm rollback` ramène tout le monde à la fois. C'est commode
pour un tout cohérent, et gênant quand la dépendance est une base de données dont le
cycle de vie n'a rien à voir avec celui de l'application.

Les values suivent une règle d'isolation. Un sous-chart est autonome : il ne lit que ses
propres values, et ne peut pas accéder à celles du parent. Le parent, lui, surcharge
celles du sous-chart en les plaçant sous une clé au nom du sous-chart, ici `cache`. La
clé `global` fait exception : son contenu est visible sous `.Values.global` dans le
parent et dans chaque sous-chart, ce qui sert à partager un nom d'environnement ou un
registre d'images. Le champ `condition` d'une dépendance désigne une valeur booléenne
du parent qui active ou désactive le sous-chart entier.

Une **library chart** porte `type: library` dans son `Chart.yaml`. Helm ne rend aucun
de ses fichiers comme manifeste et refuse de l'installer. Elle sert à partager des
`define` entre des charts : des labels, un modèle de Deployment maison. Ses fragments
s'exécutent dans le contexte du chart qui les inclut, ce qui explique que
`.Chart.Name` y vaille `shop` dans l'expérience.

Reste la distribution. Un registre OCI stocke un chart comme un artefact, à côté des
images. `helm push` l'y envoie, `helm pull` et `helm install` le lisent par une adresse
`oci://`, sans `helm repo add` ni fichier d'index. L'étiquette est la version du chart,
et une adresse terminée par `@sha256:...` désigne une empreinte, qui ne peut pas changer
de contenu. Avec Helm 4, `helm registry login` n'accepte que le nom de domaine du
registre, sans chemin ni schéma.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Écris la library chart et le sous-chart.

```bash
mkdir -p common/templates cache/templates shop/templates
cat > common/Chart.yaml <<'EOF'
apiVersion: v2
name: common
type: library
version: 0.1.0
EOF
cat > common/templates/_labels.tpl <<'EOF'
{{- define "common.labels" -}}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/part-of: {{ .Chart.Name }}
{{- end }}
EOF
cat > cache/Chart.yaml <<'EOF'
apiVersion: v2
name: cache
version: 0.1.0
EOF
cat > cache/values.yaml <<'EOF'
size: 1
EOF
cat > cache/templates/configmap.yaml <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}-cache
data:
  size: {{ .Values.size | quote }}
  env: {{ .Values.global.env | quote }}
EOF
```

- `mkdir -p` : crée les dossiers intermédiaires.

Écris le chart parent, qui déclare les deux dépendances et règle les values du sous-chart.

```bash
cat > shop/Chart.yaml <<'EOF'
apiVersion: v2
name: shop
version: 0.1.0
dependencies:
  - name: common
    version: 0.1.0
    repository: file://../common
  - name: cache
    version: 0.1.0
    repository: file://../cache
    condition: cache.enabled
EOF
cat > shop/values.yaml <<'EOF'
global:
  env: lab
cache:
  enabled: true
  size: 2
EOF
cat > shop/templates/configmap.yaml <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}-shop
  labels:
    {{- include "common.labels" . | nindent 4 }}
data:
  env: {{ .Values.global.env | quote }}
EOF
```

Résous les dépendances et regarde ce que Helm a écrit.

```bash
helm dependency update shop
ls shop shop/charts
```

```console
Saving 2 charts
Deleting outdated charts
shop:
Chart.lock
charts
Chart.yaml
templates
values.yaml

shop/charts:
cache-0.1.0.tgz
common-0.1.0.tgz
```

Les deux dépendances sont devenues des archives dans `charts/`, et `Chart.lock` est
apparu. Prédis la valeur de `size` et le label `part-of` dans le rendu.

```bash
helm template demo ./shop
```

```console
---
# Source: shop/charts/cache/templates/configmap.yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: demo-cache
data:
  size: "2"
  env: "lab"

---
# Source: shop/templates/configmap.yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: demo-shop
  labels:
    app.kubernetes.io/instance: demo
    app.kubernetes.io/part-of: shop
data:
  env: "lab"
```

Le sous-chart a reçu `size: 2` du parent et `env: lab` par la clé `global`. La library
chart n'a produit aucun manifeste, seulement les deux labels insérés dans celui du
parent. Désactive le sous-chart, puis tente d'installer la library chart seule.

```bash
helm template demo ./shop --set cache.enabled=false | grep '^# Source'
helm install lib ./common --dry-run=client
```

- `--set cache.enabled=false` : la valeur que désigne le champ `condition` de la dépendance.
- `--dry-run=client` : simule l'installation sans contacter le cluster.

```console
# Source: shop/templates/configmap.yaml
Error: INSTALLATION FAILED: library charts are not installable
```

Installe le chart parent et compte les releases.

```bash
kubectl create namespace demo-pkg
helm install demo ./shop -n demo-pkg
helm list -n demo-pkg
kubectl -n demo-pkg get configmaps
```

- `-n demo-pkg` : le namespace de la release.

```console
NAME	NAMESPACE	REVISION	UPDATED                                	STATUS  	CHART     	APP VERSION
demo	demo-pkg 	1       	2026-11-27 22:38:20.875040678 +0100 CET	deployed	shop-0.1.0	           
NAME               DATA   AGE
demo-cache         2      0s
demo-shop          1      0s
kube-root-ca.crt   1      0s
```

Une seule release, `demo`, pour les objets des deux charts. Termine par un chart public
servi par un registre OCI, celui de cert-manager, que tu télécharges sans l'installer.

```bash
helm pull oci://quay.io/jetstack/charts/cert-manager --version v1.21.3
ls *.tgz
kubectl delete namespace demo-pkg
```

- `oci://quay.io/jetstack/charts/cert-manager` : l'adresse du chart dans le registre,
  sans `helm repo add` préalable.
- `--version v1.21.3` : la version du chart, qui est son étiquette dans le registre.

```console
Pulled: quay.io/jetstack/charts/cert-manager:v1.21.3
Digest: sha256:e482675aec32862d323a9218293ff7de81192337998615e4378c56498473f240
cert-manager-v1.21.3.tgz
namespace "demo-pkg" deleted
```

Helm affiche l'empreinte du chart téléchargé. La même adresse suivie de
`@sha256:e482675a...` au lieu de `--version` désigne ce contenu exact.

## Idée reçue

« Un sous-chart peut lire les values de son parent. » C'est le sens inverse qui existe.
Le parent écrit dans les values du sous-chart, sous la clé à son nom, et le sous-chart
ignore tout du parent. Cette isolation est voulue : elle garantit qu'un chart publié
fonctionne de la même façon seul ou embarqué. Ce qu'il faut partager passe par `global`.

## Relances probables

- **Faut-il commiter le dossier `charts/` ?** Deux pratiques existent. Commiter
  `Chart.lock` seul et lancer `helm dependency build` en CI garde le dépôt léger. Commiter
  les archives rend le rendu indépendant de la disponibilité des dépôts distants.
- **Comment embarquer deux fois le même sous-chart ?** Avec le champ `alias` de la
  dépendance, qui lui donne un autre nom, donc une autre clé de values.
- **Quand ne pas mettre une base de données en dépendance ?** Quand son cycle de vie
  diffère de celui de l'application. Une seule release veut dire un seul rollback et une
  seule désinstallation pour les deux, ce qui se retrouve dans [[pkg-etat-release]].
- **Comment vérifier ce qu'on tire d'un registre ?** En installant par empreinte plutôt
  que par étiquette, et en contrôlant la signature du chart quand l'éditeur en publie une.

## Sources

- #link https://helm.sh/docs/topics/charts/#chart-dependencies — Charts, section « Chart Dependencies » (page marquée comme non encore mise à jour pour Helm 4) : le champ `dependencies`, `helm dependency update` qui remplit `charts/`, les champs `alias`, `condition` et `tags`, et le fait qu'une seule release contient les objets du chart et de ses dépendances.
- #link https://helm.sh/docs/helm/helm_dependency/ — helm dependency : le champ `version` accepte une version ou une plage de versions, et le dépôt peut être un chemin `file://`.
- #link https://helm.sh/docs/helm/helm_dependency_build/ — helm dependency build : reconstruit `charts/` à partir de `Chart.lock`, sans renégocier les versions comme le fait `update`.
- #link https://helm.sh/docs/chart_template_guide/subcharts_and_globals/ — Subcharts and Global Values : un sous-chart est autonome et ne peut pas accéder aux values du parent, le parent peut surcharger les siennes, et les valeurs globales sont accessibles à tous les charts.
- #link https://helm.sh/docs/topics/library_charts/ — Library Charts : une library chart ne s'installe pas, ses modèles ne sont pas rendus comme manifestes, et ses définitions s'exécutent dans le contexte du chart qui les importe.
- #link https://helm.sh/docs/topics/registries/ — Use OCI-based registries (page marquée comme non encore mise à jour pour Helm 4 ; l'installation par empreinte figure aussi dans le Helm 4 Overview) : `helm push`, `helm pull` et `helm install` avec une adresse `oci://`, l'installation par empreinte, et une dépendance dont le dépôt est un registre OCI.
- #link https://helm.sh/docs/overview/#registry-login-does-not-accept-full-urls — Helm 4 Overview, section « Registry login does not accept full URLs » : `helm registry login` se fait avec le seul nom de domaine.
- #link https://cert-manager.io/docs/installation/helm/ — cert-manager, Installing with Helm : le chart officiel est publié à l'adresse `oci://quay.io/jetstack/charts/cert-manager`.
