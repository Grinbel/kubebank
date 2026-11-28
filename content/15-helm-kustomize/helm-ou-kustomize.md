---
id: pkg-helm-ou-kustomize
titre: "Helm, Kustomize, ou les deux ? Comment les combiner, et à quoi sert le post-rendering ?"
niveau: 4
tags: [helm, kustomize, post-renderer, conception]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question de conception. Le jury attend des critères, pas une préférence : qui
écrit les manifestes, qui les consomme, qui doit garder l'état d'une installation. Il
veut aussi savoir ce que tu fais quand un chart tiers n'expose pas le champ dont tu as
besoin. « Helm est trop compliqué » et « Kustomize ne passe pas à l'échelle » sont les
deux réponses qui l'inquiètent.

## Réponse en 30 secondes

Je choisis selon le rôle. Pour distribuer une application à d'autres équipes, un chart
Helm : les values forment une interface, le paquet est versionné, la release donne un
historique et un rollback. Pour décliner mes propres manifestes sur quelques
environnements, Kustomize : du YAML lisible et des patches, sans modèle. Et je les
combine quand un chart tiers n'expose pas un champ. Soit Helm reste maître et passe son
rendu à Kustomize par un post-renderer avant de l'appliquer, ce qui garde la release.
Soit Kustomize est maître et rend le chart lui-même avec `helmCharts`, ce qui abandonne
la release, les hooks et le rollback de Helm. Dans les deux cas j'évite de forker le
chart.

## Comprendre

Dans le laboratoire, le chart `web` ne propose aucune value pour
`terminationGracePeriodSeconds`, le délai laissé à un Pod pour s'arrêter. Tu veux 60
secondes. Forker le chart pour une ligne t'obligerait à reporter chaque nouvelle version
à la main. Deux montages obtiennent le même Deployment sans toucher au chart, et ils
diffèrent par celui des deux outils qui a le dernier mot.

```diagram
type: blocks
caption: En haut, Helm rend, délègue une retouche au post-renderer, puis applique et enregistre la release. En bas, Kustomize appelle helm template, patche, et kubectl applique sans aucune release.
nodes:
  - {id: c1, label: chart web, at: [1, 1]}
  - {id: h, label: helm install, sub: "rend les modèles", at: [2, 1]}
  - {id: pr, label: post-renderer, sub: "kubectl kustomize", at: [3, 1], style: accent}
  - {id: r, label: release web, sub: "Secret, historique", at: [4, 1], style: store}
  - {id: c2, label: chart web, at: [1, 2]}
  - {id: k, label: kubectl kustomize, sub: "--enable-helm", at: [2, 2]}
  - {id: y, label: YAML patché, sub: "hooks devenus objets", at: [3, 2]}
  - {id: a, label: kubectl apply, sub: "aucune release", at: [4, 2], style: muted}
edges:
  - c1 -> h
  - h -> pr: manifestes
  - pr -> r: patchés
  - c2 -> k: helm template
  - k -> y: patches
  - y -> a
```

Le **post-rendering** est un point d'extension de Helm. Après avoir rendu les modèles et
avant d'envoyer quoi que ce soit au cluster, Helm passe les manifestes à un programme
sur son entrée standard et reprend ce que ce programme écrit sur sa sortie. Le programme
peut être Kustomize, qui applique ses patches au passage. Helm applique ensuite le
résultat et l'enregistre dans la release : `helm get manifest` montre la version
patchée, et `helm rollback` fonctionne. Avec Helm 3, l'option `--post-renderer` recevait
le chemin d'un exécutable. Helm 4 exige le nom d'un plugin de type `postrenderer/v1`, et
il fait aussi passer les hooks par le post-renderer, ce que Helm 3 ne faisait pas.

Ce montage a une contrainte, que la documentation de Helm écrit en majuscules : tous
ceux qui modifient la release doivent utiliser le même post-renderer. Helm ne retient
pas qu'un post-renderer a servi. Dans le laboratoire, un `helm upgrade` lancé sans
l'option ramène le délai à 30 secondes, la valeur par défaut de Kubernetes, sans aucun
avertissement.

Le montage inverse met Kustomize aux commandes. Le champ `helmCharts` d'un
`kustomization.yaml` lui fait exécuter `helm template` sur un chart, puis traiter le
rendu comme n'importe quelle ressource. Il faut l'option `--enable-helm` et le binaire
`helm` sur la machine. La documentation de Kustomize présente ce générateur comme un
sous-ensemble limité de Helm, destiné à démarrer. Surtout, plus rien n'est une release :
pas de Secret d'historique, pas de `helm rollback`, et les hooks sont rendus comme des
objets ordinaires. Dans l'expérience, le Pod de test du chart sort du rendu avec son
annotation `helm.sh/hook`, que `kubectl apply` ignore : il serait créé comme un Pod normal.

| Montage | Qui garde l'état | Ce que tu perds |
|---|---|---|
| Helm seul | Helm, dans la release | les champs que le chart n'expose pas |
| Helm, puis Kustomize en post-renderer | Helm, dans la release | la simplicité : chaque commande doit porter l'option |
| Kustomize avec `helmCharts` | personne, ou un outil de GitOps | release, hooks, rollback de Helm |
| Kustomize seul | personne, ou un outil de GitOps | le paquet versionné et son interface de values |

Le critère de choix est donc la réponse à une question : qui doit se souvenir de ce qui
est installé. Si c'est Helm, le post-renderer garde ce rôle intact. Si c'est un
contrôleur de GitOps qui compare en permanence Git et le cluster, la release Helm
devient redondante, et rendre le chart puis le patcher suffit.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2 et Kustomize v5.8.1, embarqué dans kubectl
v1.37.3. Crée le chart, puis un plugin de post-rendering : un manifeste de plugin, un
`kustomization.yaml` et un script de sept lignes.

```bash
helm create web
cat > lab.yaml <<'EOF'
image:
  repository: registry.k8s.io/e2e-test-images/nginx
  tag: "1.27-0"
EOF
mkdir kustomize-renderer
cat > kustomize-renderer/plugin.yaml <<'EOF'
apiVersion: v1
type: postrenderer/v1
name: kustomize-renderer
version: 0.1.0
runtime: subprocess
runtimeConfig:
  platformCommand:
    - command: ${HELM_PLUGIN_DIR}/kustomize.sh
EOF
cat > kustomize-renderer/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - all.yaml
patches:
  - target:
      kind: Deployment
    patch: |-
      - op: add
        path: /spec/template/spec/terminationGracePeriodSeconds
        value: 60
EOF
cat > kustomize-renderer/kustomize.sh <<'EOF'
#!/usr/bin/env sh
set -e
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cp "${HELM_PLUGIN_DIR}/kustomization.yaml" "$dir/"
cat > "$dir/all.yaml"
kubectl kustomize "$dir"
EOF
chmod +x kustomize-renderer/kustomize.sh
```

- `set -e` : dans le script, arrête à la première erreur, pour que Helm voie l'échec.
- `mktemp -d` : crée un dossier temporaire, où le script range le rendu reçu de Helm.
- `rm -rf` : dans le script, supprime ce dossier temporaire à la sortie.
- `chmod +x` : rend le script exécutable.

Installe le plugin depuis son dossier et vérifie son type.

```bash
helm plugin install ./kustomize-renderer
helm plugin list
```

```console
Installing plugin from local directory (development mode)
Installed plugin: kustomize-renderer
NAME              	VERSION	TYPE           	APIVERSION	PROVENANCE	SOURCE 
kustomize-renderer	0.1.0  	postrenderer/v1	v1        	local dev 	unknown
```

Installe la release en passant par le post-renderer, puis lis le champ dans le cluster et
dans le manifeste que Helm a enregistré.

```bash
kubectl create namespace demo-pkg
helm install web ./web -n demo-pkg -f lab.yaml --post-renderer kustomize-renderer
kubectl -n demo-pkg get deployment web -o jsonpath='{.spec.template.spec.terminationGracePeriodSeconds}{"\n"}'
helm get manifest web -n demo-pkg | grep terminationGracePeriodSeconds
```

- `-n demo-pkg` : le namespace de la release.
- `-f lab.yaml` : le fichier de values.
- `--post-renderer kustomize-renderer` : le nom du plugin par lequel passe le rendu.
- `-o jsonpath='{...}{"\n"}'` : n'affiche que le délai d'arrêt du modèle de Pod.

```console
60
      terminationGracePeriodSeconds: 60
```

Le chart n'a pas changé, et la release contient pourtant le champ. Prédis sa valeur
après un upgrade où quelqu'un oublie l'option.

```bash
helm upgrade web ./web -n demo-pkg -f lab.yaml
kubectl -n demo-pkg get deployment web -o jsonpath='{.spec.template.spec.terminationGracePeriodSeconds}{"\n"}'
```

```console
Release "web" has been upgraded. Happy Helming!
30
```

Le patch a disparu sans message. Essaie maintenant le montage inverse : un
`kustomization.yaml` qui rend le chart lui-même et applique le même patch.

```bash
mkdir -p kz/charts
cp -r web kz/charts/
cp lab.yaml kz/
cat > kz/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
helmCharts:
  - name: web
    releaseName: web
    valuesFile: lab.yaml
patches:
  - target:
      kind: Deployment
    patch: |-
      - op: add
        path: /spec/template/spec/terminationGracePeriodSeconds
        value: 60
EOF
kubectl kustomize --enable-helm kz | grep -E "^kind:|terminationGrace|helm.sh/hook"
```

- `mkdir -p` : crée les dossiers intermédiaires ; Kustomize cherche le chart dans
  `charts/`, à côté du `kustomization.yaml`.
- `cp -r` : copie le dossier du chart et son contenu.
- `--enable-helm` : autorise Kustomize à lancer le binaire `helm`.
- `grep -E` : ne garde que les lignes qui correspondent à l'un des trois motifs.

```console
kind: ServiceAccount
kind: Service
kind: Deployment
      terminationGracePeriodSeconds: 60
kind: Pod
    helm.sh/hook: test
```

Le patch est appliqué, mais le Pod de test figure dans le flux comme un objet à créer.
Nettoie.

```bash
kubectl delete namespace demo-pkg
helm plugin uninstall kustomize-renderer
```

## Idée reçue

« Il faut choisir un camp. » Les deux projets documentent eux-mêmes leur combinaison : la
documentation de Helm cite Kustomize comme premier usage du post-rendering, et celle de
Kustomize fournit un générateur de charts Helm. Les outils de GitOps font de même : Flux
propose des post-renderers Kustomize dans son objet HelmRelease, et Argo CD sait rendre
un chart à travers Kustomize. La vraie décision porte sur le propriétaire de l'état, pas
sur l'outil.

## Relances probables

- **Pourquoi ne pas simplement forker le chart ?** Parce que chaque version amont
  demande alors une fusion manuelle. Un patch en post-rendering survit aux montées de
  version tant que le champ visé existe, et il échoue bruyamment sinon.
- **Que se passe-t-il si le post-renderer échoue ?** Il sort avec un code non nul, et
  Helm abandonne l'opération avant d'avoir rien envoyé au cluster.
- **Comment Argo CD traite-t-il un chart Helm ?** Il le rend avec `helm template` et
  gère lui-même le cycle de vie : il n'y a pas de release, donc `helm list` ne montre
  rien. La contrepartie est qu'il compare en continu le rendu au cluster, voir [[gitops-architecture]].
- **Quel risque de sécurité porte un post-renderer ?** Il reçoit tous les manifestes
  rendus, Secrets compris. C'est un exécutable à traiter comme tel : source vérifiée,
  version épinglée.

## Ce qui distingue une réponse senior

Une réponse senior part de l'organisation. Elle sépare l'équipe qui publie un chart de
celles qui l'installent, et note que les values sont un contrat qu'il faut versionner
comme une API. Elle sait que le nombre de values d'un chart croît sans fin si chaque
besoin local y entre, et que le post-rendering sert justement de soupape. Elle connaît
le prix de chaque montage : un post-renderer oublié efface un patch en silence, un
`helmCharts` rend les hooks comme des objets, un rendu commité dans Git doit être
régénéré à chaque version. Elle tranche enfin par l'état : avec un contrôleur de GitOps,
la source de vérité est Git et la release Helm compte peu ; avec un pipeline qui pousse,
la release est le seul historique disponible et elle vaut d'être préservée.

## Sources

- #link https://helm.sh/docs/topics/advanced/#post-rendering — Advanced Helm Techniques, section « Post Rendering » (page marquée comme non encore mise à jour pour Helm 4) : le post-renderer reçoit les manifestes sur son entrée standard et les renvoie sur sa sortie, Kustomize est l'usage cité, et tous ceux qui modifient la release doivent utiliser le même.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/action/action.go — Code de Helm v4.3.2, `action.go`, type `PostRenderStrategy` : la stratégie `combined`, défaut de Helm 4, envoie hooks et modèles ensemble au post-renderer ; « Passing hooks to post-renderers was introduced in Helm 4; Helm 3 never did so ».
- #link https://helm.sh/docs/overview/#post-renderers-implemented-as-plugins — Helm 4 Overview, section « Post-renderers implemented as plugins » : `--post-renderer` n'accepte plus un exécutable, il faut le nom d'un plugin.
- #link https://helm.sh/docs/plugins/developer/tutorial-postrenderer-plugin/#use-kustomize-as-a-post-renderer — Tutorial: Build a Postrenderer Plugin, section « Use kustomize as a Post-Renderer » : le manifeste de plugin et le script repris dans l'expérience.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/helmcharts/ — Kustomize, référence de `helmCharts` : le générateur exige `--enable-helm` et ne couvre qu'un sous-ensemble limité de Helm.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/builtins/#_helmchartinflationgenerator_ — Kustomize, builtins, « HelmChartInflationGenerator » : le rendu inclut tout le contenu de `templates/`, hooks compris, ce qui peut différer de `helm install`, sauf avec `skipHooks`.
- #link https://fluxcd.io/flux/components/helm/helmreleases/#post-renderers — Flux, HelmRelease, section « Post renderers » : des patches Kustomize appliqués au rendu d'un chart avant son installation.
- #link https://argo-cd.readthedocs.io/en/stable/user-guide/kustomize/#kustomizing-helm-charts — Argo CD, Kustomize, section « Kustomizing Helm charts » : rendre un chart Helm à travers Kustomize avec `--enable-helm`.
- #link https://argo-cd.readthedocs.io/en/stable/user-guide/helm/ — Argo CD, Helm : Helm ne sert qu'à rendre le chart avec `helm template`, et le cycle de vie est géré par Argo CD.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : « The default `terminationGracePeriodSeconds` setting is 30 seconds ».
