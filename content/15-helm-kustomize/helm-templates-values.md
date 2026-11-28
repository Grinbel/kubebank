---
id: pkg-templates-values
titre: "Dans quel ordre Helm fusionne-t-il les values, et comment vérifier un rendu avant de l'installer ?"
niveau: 2
tags: [helm, templates, values, dry-run]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu peux prédire le manifeste qu'un chart produira, puis le
contrôler avant qu'il n'atteigne le cluster. La réponse qui l'inquiète dit que
`helm template` valide les manifestes : il ne fait que les écrire.

## Réponse en 30 secondes

Helm part du `values.yaml` du chart, lui superpose chaque fichier passé par `-f` dans
l'ordre de la ligne de commande, le dernier l'emportant, puis applique les `--set`, qui
ont le dernier mot. Les dictionnaires sont fusionnés clé par clé. Le résultat devient
l'objet `.Values`, que les modèles Go du dossier `templates/` lisent. Les fragments
répétés, comme les labels, sont définis une fois dans `_helpers.tpl` et insérés avec
`include`. Pour contrôler un rendu, `helm template` écrit les manifestes sans toucher au
cluster. `--dry-run=server` interroge le cluster pendant le rendu, ce qui fait
fonctionner `lookup`, mais ne lui soumet pas les manifestes. Pour une vraie validation
par l'API server, je passe la sortie de `helm template` à
`kubectl apply --dry-run=server`.

## Comprendre

Dans le laboratoire, le chart `web` fixe `replicaCount: 1`. Un fichier `prod.yaml` le
porte à 3, et la ligne de commande ajoute `--set replicaCount=5`. Le Deployment rendu
demande cinq réplicas. Chaque source de values recouvre la précédente, de la plus
générale à la plus proche de celui qui lance la commande.

```diagram
type: blocks
caption: Les sources de values se recouvrent de haut en bas. Le résultat, l'objet .Values, remplit les modèles pour donner les manifestes.
nodes:
  - {id: v1, label: values.yaml du chart, sub: "replicaCount: 1", at: [1, 1]}
  - {id: v2, label: "-f lab.yaml -f prod.yaml", sub: "replicaCount: 3", at: [1, 2]}
  - {id: v3, label: "--set", sub: "replicaCount=5", at: [1, 3]}
  - {id: tpl, label: templates/, sub: "modèles et _helpers.tpl", at: [3, 1]}
  - {id: vals, label: .Values, sub: "replicaCount: 5", at: [2, 2], style: accent}
  - {id: out, label: manifestes, sub: "replicas: 5", at: [3, 2]}
edges:
  - v1 -> vals: base
  - v2 -> vals: recouvre
  - v3 -> vals: dernier mot
  - vals -> out: remplit
  - tpl -> out
```

La fusion se fait clé par clé dans les dictionnaires. Le fichier `lab.yaml` donne
`image.repository` et `image.tag`, `prod.yaml` ne donne que `image.tag` : le résultat
garde le `repository` du premier et prend le `tag` du second. L'ordre des `-f` compte
donc, et le fichier le plus à droite gagne. Cette règle permet d'empiler un fichier
commun et un fichier par environnement.

Les modèles sont écrits dans le langage de templates de Go, enrichi par Helm de
fonctions comme `default`, `quote` ou `toYaml`. Ils lisent `.Values`, mais aussi des
objets que Helm fournit, dont `.Release.Name` pour le nom de la release et `.Chart` pour
le contenu de `Chart.yaml`. Un fichier dont le nom commence par un tiret bas, comme
`_helpers.tpl`, ne produit aucun manifeste : il sert à ranger des **named templates**,
des fragments nommés par `define`. Le chart d'exemple y définit `web.selectorLabels`, que
le Deployment et le Service insèrent tous les deux, ce qui garantit que le sélecteur du
Service correspond aux labels des Pods.

Deux actions insèrent un fragment. `template` écrit son résultat tel quel. `include` le
rend sous forme de chaîne, que l'on peut donc passer à une autre fonction. C'est ce qui
permet d'écrire `include "web.selectorLabels" . | nindent 4` pour indenter le fragment
de quatre espaces, et la documentation de Helm recommande `include` pour cette raison.
Le point qui suit le nom transmet au fragment le contexte courant, sans quoi il ne
verrait ni `.Values` ni `.Release`.

Pour contrôler un rendu, trois niveaux existent, et ils ne vérifient pas la même chose.
`helm template` rend le chart sur ton poste, sans connexion au cluster. La fonction
`lookup`, qui lit un objet du cluster pendant le rendu, y renvoie donc une valeur vide.
Avec `--dry-run=server`, sur `helm template` comme sur `helm install`, Helm se connecte
au cluster pour rendre : `lookup` renvoie de vraies données. Mais Helm ne soumet pas pour
autant les objets à l'API server. Il contrôle que chaque type d'objet existe dans le
cluster et qu'aucun objet du même nom n'appartient déjà à quelqu'un d'autre, puis il
s'arrête, sans regarder la valeur des champs. Dans le laboratoire, avec Helm 3.19 comme
avec Helm 4.3, un Deployment rendu avec `replicas: deux` passe `helm template`,
`helm lint` et `helm install --dry-run=server` sans erreur. Il n'est refusé qu'au moment
où l'API server reçoit réellement l'objet, ou quand tu lui soumets le rendu avec
`kubectl apply --dry-run=server`.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Crée le chart d'exemple et deux fichiers
de values.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
cat > prod.yaml <<'EOF'
replicaCount: 3
image:
  tag: "1.28.0-2"
EOF
```

Prédis le nombre de réplicas et l'image pour chacune de ces deux commandes.

```bash
helm template web ./web -f lab.yaml -f prod.yaml --show-only templates/deployment.yaml | grep -E "replicas:|image:"
helm template web ./web -f lab.yaml -f prod.yaml --set replicaCount=5 --show-only templates/deployment.yaml | grep -E "replicas:|image:"
```

- `helm template web ./web` : rend le chart `./web` pour une release nommée `web`, sans
  rien installer.
- `-f lab.yaml -f prod.yaml` : deux fichiers de values, le second recouvrant le premier.
- `--set replicaCount=5` : une valeur donnée en ligne de commande, prioritaire sur les fichiers.
- `--show-only templates/deployment.yaml` : n'affiche que le rendu de ce modèle.
- `grep -E` : ne garde que les lignes qui correspondent à l'expression régulière étendue.

```console
  replicas: 3
          image: "registry.k8s.io/e2e-test-images/nginx:1.28.0-2"
  replicas: 5
          image: "registry.k8s.io/e2e-test-images/nginx:1.28.0-2"
```

Le dépôt de l'image vient de `lab.yaml`, l'étiquette de `prod.yaml`, et `--set` passe
devant les deux. Regarde maintenant un helper et son usage.

```bash
grep -A 3 'define "web.selectorLabels"' web/templates/_helpers.tpl
helm template prod ./web --show-only templates/service.yaml | grep -A 3 "selector:"
```

- `grep -A 3` : affiche aussi les trois lignes qui suivent la ligne trouvée.

```console
{{- define "web.selectorLabels" -}}
app.kubernetes.io/name: {{ include "web.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
  selector:
    app.kubernetes.io/name: web
    app.kubernetes.io/instance: prod
```

Le fragment a été inséré dans le Service et indenté, avec le nom de la release `prod`.
Ajoute au chart un modèle qui lit un objet du cluster avec `lookup`, puis rends-le des
deux façons.

```bash
cat > web/templates/info.yaml <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ include "web.fullname" . }}-info
data:
  uid: {{ (lookup "v1" "Namespace" "" "kube-system").metadata | default dict | dig "uid" "inconnu" | quote }}
EOF
helm template web ./web --show-only templates/info.yaml | grep uid
helm template web ./web --show-only templates/info.yaml --dry-run=server | grep uid
```

- `--dry-run=server` : autorise Helm à se connecter au cluster pendant le rendu.

```console
  uid: "inconnu"
  uid: "2e8a536d-913a-43f2-b4b3-56dddb2c07ae"
```

Sans connexion, `lookup` ne trouve rien et le modèle retombe sur sa valeur de repli.
Dernière expérience : un rendu que l'API server refusera. Prédis laquelle de ces
commandes le détecte.

```bash
kubectl create namespace demo-pkg
helm template web ./web --set replicaCount=deux --show-only templates/deployment.yaml | grep replicas:
helm install web ./web -n demo-pkg --set replicaCount=deux --dry-run=server > /dev/null; echo "code de retour : $?"
helm template web ./web -n demo-pkg --set replicaCount=deux | kubectl apply -n demo-pkg --dry-run=server -f -
```

- `-n demo-pkg` : le namespace visé, pour Helm comme pour kubectl.
- `kubectl apply --dry-run=server` : envoie les objets à l'API server, qui les valide et
  les fait passer par l'admission sans les enregistrer.
- `-f -` : lit les manifestes sur l'entrée standard.

```console
namespace/demo-pkg created
  replicas: deux
code de retour : 0
serviceaccount/web created (server dry run)
configmap/web-info created (server dry run)
service/web created (server dry run)
pod/web-test-connection created (server dry run)
Error from server (BadRequest): error when creating "STDIN": Deployment in version "v1" cannot be handled as a Deployment: json: cannot unmarshal string into Go struct field DeploymentSpec.spec.replicas of type int32
```

Seule la dernière commande échoue : c'est l'API server qui connaît le type du champ
`replicas`. Supprime le namespace.

```bash
kubectl delete namespace demo-pkg
```

## Idée reçue

« `helm install --dry-run=server` fait la même chose que `kubectl apply --dry-run=server`. »
Le nom est le même, pas le comportement. Celui de kubectl envoie chaque objet à l'API
server avec la consigne de ne pas l'enregistrer : la validation et l'admission sont
réelles. Celui de Helm ouvre l'accès au cluster pendant le rendu, puis affiche les
manifestes sans les soumettre, comme l'expérience ci-dessus le montre avec Helm v4.3.2.

## Relances probables

- **Que fait `--reuse-values` à l'upgrade ?** Il repart des values de la révision
  précédente, puis applique tes surcharges. Sans lui, dès que tu passes un `-f` ou un
  `--set`, Helm oublie les values précédentes : dans le laboratoire, un upgrade avec le
  seul `--set replicaCount=2` a ramené l'image à celle par défaut du chart. Fournir le
  fichier complet à chaque upgrade est plus sûr.
- **Comment retirer une clé définie par défaut dans le chart ?** En lui donnant la valeur
  `null` dans un fichier de values ou par `--set`, ce qui la supprime du résultat fusionné.
- **Où se retrouvent les values d'une release installée ?** Dans le Secret de la
  révision, décodé dans [[pkg-etat-release]], et `helm get values` les relit.

## Sources

- #link https://helm.sh/docs/chart_template_guide/values_files/ — Values Files (page marquée comme non encore mise à jour pour Helm 4) : l'ordre de priorité des sources de values, du `values.yaml` du chart aux paramètres `--set`, et la suppression d'une clé par `null`.
- #link https://helm.sh/docs/helm/helm_install/ — helm install : le fichier `-f` le plus à droite est prioritaire, et les modes `client` et `server` de `--dry-run`.
- #link https://helm.sh/docs/chart_template_guide/named_templates/#the-include-function — Named Templates, section « The include function » : `include` rend un fragment que l'on peut passer à une autre fonction, et il est préférable à `template`.
- #link https://helm.sh/docs/chart_template_guide/named_templates/#partials-and-_-files — Named Templates, section « Partials and _ files » : un fichier dont le nom commence par un tiret bas ne produit pas de manifeste.
- #link https://helm.sh/docs/chart_template_guide/functions_and_pipelines/#using-the-lookup-function — Template Functions and Pipelines, section « Using the lookup function » (page marquée comme non encore mise à jour pour Helm 4) : `lookup` renvoie une valeur vide sans connexion au cluster, et `--dry-run=server` autorise cette connexion.
- #link https://helm.sh/docs/chart_template_guide/debugging/ — Debugging Templates : le rôle de `helm lint`, `helm template` et `--dry-run` pour contrôler un rendu.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/action/install.go — Code de Helm v4.3.2, `install.go` : en dry-run, Helm construit la liste des objets, cherche les objets existants en conflit quand il a accès au cluster, puis rend la main avant tout envoi à l'API server ; le rendu des modèles ne reçoit l'accès au cluster, donc à `lookup`, que si `interactWithServer` est vrai, c'est-à-dire sans dry-run ou avec `--dry-run=server` (fonction définie dans `action.go`).
- #link https://helm.sh/docs/helm/helm_upgrade/ — helm upgrade : les options `--reuse-values` et `--reset-values`.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#dry-run — Kubernetes API Concepts, section « Dry-run » : une requête en dry-run passe par la validation et l'admission sans être enregistrée.
