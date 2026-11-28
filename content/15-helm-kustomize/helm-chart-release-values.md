---
id: pkg-chart-release-values
titre: "Qu'est-ce qu'un chart, une release, des values et un dépôt dans Helm ?"
niveau: 1
tags: [helm, chart, release]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares le paquet de son installation. La réponse qui l'inquiète
confond chart et release, ou présente Helm comme « un outil qui applique des YAML » sans
dire qu'il garde la trace de ce qu'il a installé.

## Réponse en 30 secondes

Helm est le gestionnaire de paquets de Kubernetes. Un chart est le paquet : un dossier de
manifestes écrits sous forme de modèles, avec un fichier `values.yaml` qui donne les
valeurs par défaut de leurs paramètres. Les values sont ces paramètres, que je surcharge à
l'installation par un fichier ou par la ligne de commande. Une release est une
installation nommée d'un chart dans un namespace : le même chart installé deux fois donne
deux releases indépendantes, chacune avec son historique de révisions. Un dépôt est
l'endroit où l'on publie les charts : un serveur HTTP qui sert un fichier `index.yaml` et
des archives, ou bien un registre OCI, le même type de registre que pour les images de
conteneurs.

## Comprendre

Dans le laboratoire, la commande `helm create web` fabrique un chart d'exemple. Tu
l'installes deux fois dans le namespace `demo-pkg`, sous les noms `web-a` et `web-b`, la
seconde fois avec deux réplicas. Le cluster contient alors deux Deployments, `web-a` et
`web-b`, qui viennent du même dossier et ne partagent rien d'autre.

```diagram
type: blocks
caption: Un chart est un paquet, une release est une installation nommée de ce paquet. Le même chart, installé deux fois avec des values différentes, donne deux releases indépendantes.
nodes:
  - {id: repo, label: dépôt, sub: "index.yaml, web-0.1.0.tgz", at: [1, 1], style: ext}
  - {id: chart, label: chart web, sub: "templates, values.yaml", at: [2, 1], style: accent}
  - {id: ra, label: release web-a, sub: "1 réplica", at: [3, 1]}
  - {id: rb, label: release web-b, sub: "replicaCount=2", at: [3, 2]}
groups:
  - {label: "namespace demo-pkg", from: [3, 1], to: [3, 2]}
edges:
  - repo -> chart: helm pull
  - chart -> ra: helm install
  - chart -> rb: helm install
```

Un **chart** est un dossier dont la forme est imposée. `Chart.yaml` porte le nom et la
version du paquet. Le dossier `templates/` contient les manifestes Kubernetes, écrits
comme des modèles : à la place d'un nombre de réplicas figé, on y lit
`{{ .Values.replicaCount }}`. Le fichier `values.yaml` donne la valeur par défaut de
chaque paramètre. Le dossier `charts/` reçoit les charts dont celui-ci dépend.

Les values sont donc l'interface du paquet. L'auteur du chart décide de ce qui est
réglable, et celui qui installe fournit ses réglages sans toucher aux modèles, avec `-f`
pour un fichier ou `--set` pour une valeur isolée. Helm fusionne ces réglages avec les
valeurs par défaut, remplit les modèles, puis envoie les manifestes obtenus à l'API server.

Une release est le résultat de cette opération, et c'est ce qui distingue Helm d'un simple
générateur de YAML. Helm enregistre dans le cluster le nom de la release, le chart
utilisé, les values fournies et les manifestes produits. Chaque `helm upgrade` ou
`helm rollback` ajoute une révision numérotée à cet enregistrement. Le nom de la release
sert aussi à nommer les objets, ce qui explique que deux installations du même chart
cohabitent dans un namespace sans collision.

Un chart porte deux numéros de version, que le jury aime faire distinguer. Le champ
`version` est celui du paquet et suit la règle SemVer : il change dès que les modèles
changent. Le champ `appVersion` indique la version de l'application empaquetée, et sert
d'étiquette d'image par défaut dans le chart d'exemple. La sortie de `helm list` affiche
les deux, dans les colonnes `CHART` et `APP VERSION`.

Reste le dépôt. Pour partager un chart, `helm package` en fait une archive
`web-0.1.0.tgz`. Un dépôt classique est un serveur HTTP ordinaire qui sert ces archives et
un fichier `index.yaml` qui les recense. Helm n'a aucun dépôt configuré par défaut : on en
ajoute avec `helm repo add`. L'autre voie est un registre OCI (Open Container Initiative),
le format des registres d'images : le chart y est poussé comme une image et se désigne
par une adresse `oci://`, sans `helm repo add`.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2 ; les commandes de cette question sont les
mêmes avec Helm 3. Crée le chart d'exemple et regarde sa structure.

```bash
helm create web
ls web web/templates
```

```console
Creating web
web:
charts
Chart.yaml
templates
values.yaml

web/templates:
deployment.yaml
_helpers.tpl
hpa.yaml
httproute.yaml
ingress.yaml
NOTES.txt
serviceaccount.yaml
service.yaml
tests
```

Le chart d'exemple déploie nginx. Écris un fichier de values qui remplace l'image par
celle du registre du projet Kubernetes, puis crée le namespace.

```bash
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
kubectl create namespace demo-pkg
```

Prédis combien de Deployments tu obtiendras après ces deux installations du même chart.

```bash
helm install web-a ./web -n demo-pkg -f lab.yaml
helm install web-b ./web -n demo-pkg -f lab.yaml --set replicaCount=2
helm list -n demo-pkg
```

- `web-a` puis `./web` : le nom de la release, puis le chemin du chart.
- `-n demo-pkg` : le namespace de la release et de ses objets.
- `-f lab.yaml` : un fichier de values qui surcharge celles du chart.
- `--set replicaCount=2` : surcharge une seule valeur depuis la ligne de commande.

```console
NAME 	NAMESPACE	REVISION	UPDATED                                	STATUS  	CHART    	APP VERSION
web-a	demo-pkg 	1       	2026-11-27 22:18:15.75966987 +0100 CET 	deployed	web-0.1.0	1.16.0     
web-b	demo-pkg 	1       	2026-11-27 22:18:15.905237457 +0100 CET	deployed	web-0.1.0	1.16.0     
```

Deux releases, un seul chart `web-0.1.0`. Chacune possède son Deployment, nommé d'après
la release.

```bash
kubectl -n demo-pkg get deployments
helm get values web-b -n demo-pkg
```

```console
NAME    READY   UP-TO-DATE   AVAILABLE   AGE
web-a   1/1     1            1           8s
web-b   2/2     2            2           8s
USER-SUPPLIED VALUES:
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: 1.27-0
replicaCount: 2
```

`helm get values` relit dans le cluster les values que tu as fournies pour cette release :
Helm s'en souvient, tu n'as pas à garder la ligne de commande. Fabrique enfin ce qu'un
dépôt servirait : `helm package` écrit l'archive `web-0.1.0.tgz` dans le dossier courant,
et `helm repo index` écrit l'index, seule sortie reproduite ici.

```bash
helm package web
helm repo index .
cat index.yaml
```

```console
apiVersion: v1
entries:
  web:
  - apiVersion: v2
    appVersion: 1.16.0
    created: "2026-11-27T22:18:16.165188221+01:00"
    description: A Helm chart for Kubernetes
    digest: 6d1c05bf8d81299850af6376988bdeb76474a942b91b0724ccfe6fee564447cf
    name: web
    type: application
    urls:
    - web-0.1.0.tgz
    version: 0.1.0
generated: "2026-11-27T22:18:16.164628552+01:00"
```

Un dépôt Helm classique n'est rien de plus que ces deux fichiers derrière un serveur
HTTP : l'index donne, pour chaque version de chaque chart, l'adresse de l'archive et son
empreinte. Supprime le namespace pour terminer.

```bash
kubectl delete namespace demo-pkg
```

## Idée reçue

« Helm installe un agent dans le cluster. » C'était vrai de Helm 2 et de son composant
Tiller, supprimé dès Helm 3. Helm est un programme client : il parle à l'API server avec
ton kubeconfig, donc avec tes droits, et il range ses enregistrements dans des Secrets du
namespace de la release. Rien ne tourne dans le cluster entre deux commandes `helm`.

## Relances probables

- **Où Helm garde-t-il la trace d'une release ?** Dans un Secret par révision, dans le
  namespace de la release. Son contenu est décodé dans [[pkg-etat-release]].
- **Dans quel ordre les values se surchargent-elles ?** Le `values.yaml` du chart est la
  base, les fichiers `-f` passent dessus dans l'ordre de la ligne de commande, et `--set`
  a le dernier mot. Le détail est dans [[pkg-templates-values]].
- **Dépôt HTTP ou registre OCI ?** Les deux fonctionnent. Le registre OCI réutilise
  l'authentification et le stockage de tes images, et se passe d'index, comme le montre
  [[pkg-dependances-oci]].

## Sources

- #link https://helm.sh/docs/intro/introduction/#key-components — Introduction to Helm, section « Key Components » : les définitions de chart, repository et release ; la section « Architecture » de la même page décrit un client et une bibliothèque qui parlent à l'API server, sans composant côté cluster.
- #link https://helm.sh/docs/topics/charts/#the-chart-file-structure — Charts, section « The Chart File Structure » (page marquée comme non encore mise à jour pour Helm 4) : les fichiers et dossiers qu'un chart contient, dont `Chart.yaml`, `values.yaml`, `templates/` et `charts/`.
- #link https://helm.sh/docs/topics/charts/#charts-and-versioning — Charts, section « Charts and Versioning » (page marquée comme non encore mise à jour pour Helm 4) : le champ `version` suit SemVer 2 ; la section suivante, « The appVersion Field », dit que `appVersion` décrit l'application, sans lien avec la version du chart.
- #link https://helm.sh/docs/glossary/#repository-repo-chart-repository — Glossary, entrée « Repository » (page marquée comme non encore mise à jour pour Helm 4) : un dépôt est un serveur HTTP qui sert un `index.yaml`, et Helm n'en a aucun configuré par défaut.
- #link https://helm.sh/docs/topics/registries/ — Use OCI-based registries (page marquée comme non encore mise à jour pour Helm 4) : un chart peut être stocké et distribué par un registre OCI, désigné par une adresse `oci://`.
- #link https://helm.sh/docs/v3/faq/changes_since_helm2/#removal-of-tiller — Changes Since Helm 2, section « Removal of Tiller » : le composant serveur de Helm 2 a été retiré dans Helm 3.
