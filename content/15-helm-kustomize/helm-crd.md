---
id: pkg-crd
titre: "Comment Helm gère-t-il les CRD d'un chart, et pourquoi ne les met-il pas à jour ?"
niveau: 3
tags: [helm, crd, upgrade]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a déjà mis à jour un opérateur installé par Helm. Il attend
que tu saches que `helm upgrade` laisse les CRD telles quelles, et que tu dises comment
tu les fais évoluer. La réponse qui l'inquiète suppose que Helm s'en charge.

## Réponse en 30 secondes

Une CRD, CustomResourceDefinition, déclare un nouveau type d'objet pour tout le cluster.
Helm la traite à part : placée dans le dossier `crds/` du chart, elle est du YAML brut,
sans modèle, et Helm l'installe avant tout le reste, puis attend que l'API server serve
le nouveau type. Ensuite un upgrade ou un rollback n'y touche plus, et la désinstallation
ne la supprime pas, parce que supprimer une CRD supprime tous les objets de ce type dans
tous les namespaces. Faire évoluer une CRD est donc une étape à part : je l'applique avec
`kubectl apply --server-side` avant l'upgrade, ou je la livre dans un chart séparé.

## Comprendre

Dans le laboratoire, un chart `widgets` contient une CRD `PkgWidget` dans `crds/` et un
objet de ce type dans `templates/`. L'installation réussit du premier coup. Tu ajoutes
ensuite un champ `color` au schéma de la CRD et à l'objet, puis tu lances
`helm upgrade` : l'upgrade échoue, avec le message `.spec.color: field not declared in
schema`. La CRD du cluster est restée celle de l'installation, alors que le chart en
contient une plus récente.

| Opération | Ce que Helm fait des CRD de `crds/` | Raison donnée par la documentation |
|---|---|---|
| `helm install` | les crée avant de rendre les modèles, si elles sont absentes | le type doit exister pour créer ses objets |
| `helm install`, CRD déjà présente | rien selon la documentation ; Helm v4.3.2 la réapplique, voir plus bas | une CRD est partagée par tout le cluster |
| `helm upgrade`, `helm rollback` | rien | aucune mise à jour automatique d'un objet global |
| `helm uninstall` | rien, la CRD reste | la supprimer détruirait tous les objets du type |

Une CRD doit exister avant ses objets, parce que l'API server refuse un objet dont il ne
connaît pas le type. Helm résout cette dépendance par l'ordre : il envoie le contenu de
`crds/`, attend que l'API server annonce le type, puis seulement rend les modèles et
applique le reste. C'est aussi pour cela que les fichiers de `crds/` ne peuvent pas
contenir de modèles : ils sont envoyés avant que le moteur de rendu ne démarre.

La prudence qui suit vient de la portée d'une CRD. Elle est globale au cluster, alors
qu'une release vit dans un namespace. Deux releases du même chart partagent la même CRD,
et d'autres équipes peuvent en dépendre. Si Helm la mettait à jour ou la supprimait avec
une release, une action locale aurait un effet sur tout le cluster. La documentation de
Helm parle d'une décision explicite, prise à cause du risque de perte de données.

La conséquence pratique est l'échec que tu viens de voir, ou sa variante silencieuse :
l'opérateur est mis à jour, attend un champ que l'ancienne CRD ne connaît pas, et se
comporte mal sans message clair. Trois réponses existent. La plus courante consiste à
appliquer les CRD soi-même avant l'upgrade, avec `kubectl apply --server-side`. La
deuxième les sort dans un chart à part, installé et mis à jour séparément : dans ce
chart, les CRD sont dans `templates/`, donc Helm les met à jour comme n'importe quel
objet. La troisième les laisse dans `templates/` du chart principal, avec l'annotation
`helm.sh/resource-policy: keep` pour que la désinstallation ne les supprime pas. Elle
suppose que ce chart ne crée pas lui-même d'objets de ce type.

Deux écarts ont été relevés sur ce laboratoire. Le premier touche ta mise à jour
manuelle. L'API server retient quel acteur a posé chaque champ d'un objet, et Helm 3.19
comme Helm 4.3 restent propriétaires du champ `.spec.versions` de la CRD qu'ils ont
créée. `kubectl apply --server-side` répond donc par un conflit, et il faut
`--force-conflicts` pour reprendre le champ. Le second contredit la règle « jamais
réinstallée ». Helm 3.19 ignore bien une CRD déjà présente. Helm v4.3.2 envoie `crds/`
par server-side apply, une requête qui modifie l'objet existant au lieu d'échouer :
l'installation d'une seconde release, dont le chart portait le champ `color`, a mis à
jour la CRD en place. Quand la CRD avait été créée par `kubectl create` ou par Helm 3,
la même installation a échoué sur un conflit. Avec `--server-side=false`, Helm 4 l'a
ignorée, comme Helm 3.

## Vérifie-le toi-même

Les sorties ont été relevées avec Helm v4.3.2. Une CRD a une portée de cluster : fais
cette expérience sur un cluster de laboratoire. Écris un chart minimal, avec une CRD et
un objet de son type.

```bash
mkdir -p widgets/crds widgets/templates
cat > widgets/Chart.yaml <<'EOF'
apiVersion: v2
name: widgets
version: 0.1.0
EOF
cat > widgets/crds/pkgwidget.yaml <<'EOF'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: pkgwidgets.pkg.kubebank.example
spec:
  group: pkg.kubebank.example
  scope: Namespaced
  names:
    plural: pkgwidgets
    singular: pkgwidget
    kind: PkgWidget
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                size:
                  type: integer
EOF
cat > widgets/templates/widget.yaml <<'EOF'
apiVersion: pkg.kubebank.example/v1
kind: PkgWidget
metadata:
  name: {{ .Release.Name }}
spec:
  size: 3
EOF
```

- `mkdir -p` : crée les dossiers intermédiaires et ne se plaint pas s'ils existent.

Installe, puis regarde ce que Helm considère comme le manifeste de la release.

```bash
kubectl create namespace demo-pkg
helm install w ./widgets -n demo-pkg
helm get manifest w -n demo-pkg | grep '^kind:'
```

- `-n demo-pkg` : le namespace de la release ; la CRD, elle, n'a pas de namespace.

```console
kind: PkgWidget
```

L'objet `PkgWidget` a pu être créé, donc la CRD est passée avant lui. Elle ne figure pas
dans le manifeste de la release : Helm ne la suit pas. Fais évoluer la CRD et l'objet
dans le chart, en ajoutant un champ `color` aux deux, puis prédis le résultat de l'upgrade.

```bash
cat >> widgets/crds/pkgwidget.yaml <<'EOF'
                color:
                  type: string
EOF
echo '  color: bleu' >> widgets/templates/widget.yaml
helm upgrade w ./widgets -n demo-pkg
```

```console
Error: UPGRADE FAILED: server-side apply failed for object demo-pkg/w pkg.kubebank.example/v1, Kind=PkgWidget: failed to create typed patch object (demo-pkg/w; pkg.kubebank.example/v1, Kind=PkgWidget): .spec.color: field not declared in schema
```

Sur la sortie d'erreur, Helm 4 peut afficher avant la ligne `Error:` une ligne
`level=WARN msg="upgrade failed"` qui répète la même erreur ; elle est retirée ici.

Helm n'a pas envoyé la nouvelle CRD, et l'API server refuse un champ que l'ancienne ne
déclare pas. Vérifie le schéma en place, applique la CRD toi-même, puis relance.

```bash
kubectl get crd pkgwidgets.pkg.kubebank.example -o jsonpath='{.spec.versions[0].schema.openAPIV3Schema.properties.spec.properties}{"\n"}'
kubectl apply --server-side --force-conflicts -f widgets/crds/pkgwidget.yaml
helm upgrade w ./widgets -n demo-pkg
kubectl -n demo-pkg get pkgwidget w -o jsonpath='{.spec}{"\n"}'
```

- `-o jsonpath='{...}{"\n"}'` : n'affiche que le champ demandé, ici les propriétés
  déclarées sous `spec` dans le schéma, puis le contenu de `spec` de l'objet.
- `--server-side` : l'API server calcule la fusion, ce qui évite l'annotation volumineuse
  que l'apply côté client ajoute à l'objet.
- `--force-conflicts` : reprend les champs possédés par le gestionnaire `helm`, qui a
  créé la CRD.
- `-f widgets/crds/pkgwidget.yaml` : le fichier de la CRD, pris dans le chart.

```console
{"size":{"type":"integer"}}
customresourcedefinition.apiextensions.k8s.io/pkgwidgets.pkg.kubebank.example serverside-applied
Release "w" has been upgraded. Happy Helming!
{"color":"bleu","size":3}
```

Désinstalle la release et regarde ce qu'il reste dans le cluster.

```bash
helm uninstall w -n demo-pkg
kubectl -n demo-pkg get pkgwidgets
kubectl get crd pkgwidgets.pkg.kubebank.example
```

```console
release "w" uninstalled
No resources found in demo-pkg namespace.
NAME                              SCOPE        VERSIONS      CREATED AT
pkgwidgets.pkg.kubebank.example   Namespaced   v1(storage)   2026-11-27T21:31:39Z
```

L'objet est parti avec la release, la CRD est restée. Supprime-la à la main, puis le
namespace.

```bash
kubectl delete crd pkgwidgets.pkg.kubebank.example
kubectl delete namespace demo-pkg
```

## Idée reçue

« `helm upgrade` met à jour tout ce que contient le chart. » Il met à jour ce que
contient `templates/`. Le dossier `crds/` n'est lu qu'à l'installation d'une release,
jamais lors d'un upgrade. Un chart d'opérateur passé de la version 1 à la version 5
par des upgrades successifs peut donc tourner avec les CRD de la version 1. Les notes de
version des opérateurs sérieux indiquent pour cette raison une étape manuelle sur les CRD.

## Relances probables

- **Pourquoi ne pas mettre la CRD et son objet tous les deux dans `templates/` ?** Parce
  que Helm prépare tous les objets avant d'en créer un seul. Dans le laboratoire, cette
  installation échoue avec `no matches for kind "PkgWidget"` et le conseil `ensure CRDs
  are installed first`. Le dossier `crds/` existe pour résoudre cette dépendance d'ordre.
- **Que fait `--skip-crds` ?** Il fait ignorer le dossier `crds/` à l'installation. On
  s'en sert quand les CRD sont gérées par ailleurs, par un autre chart ou par un pipeline
  réservé aux administrateurs du cluster.
- **Comment supprimer proprement une CRD ?** En supprimant d'abord ses objets et en
  vérifiant qu'aucune autre release n'en dépend, puis avec `kubectl delete crd`. La
  suppression de la CRD efface tous les objets restants du type, dans tous les namespaces.
  Voir [[ext-crd]].
- **Qui a le droit d'installer un tel chart ?** Quelqu'un qui peut créer des CRD, donc un
  droit de portée cluster. C'est souvent ce qui sépare le chart des CRD, installé par les
  administrateurs, du chart de l'application, installé par l'équipe.

## Sources

- #link https://helm.sh/docs/topics/charts/#custom-resource-definitions-crds — Charts, section « Custom Resource Definitions (CRDs) » (page marquée comme non encore mise à jour pour Helm 4, qui décrit Helm 3) : les CRD du dossier `crds/` ne sont pas des modèles, sont installées avant le reste du chart, et Helm attend que l'API server les serve.
- #link https://helm.sh/docs/topics/charts/#limitations-on-crds — Charts, section « Limitations on CRDs » (page marquée comme non encore mise à jour pour Helm 4 ; la règle « jamais réinstallées » vaut pour Helm 3, voir le code de Helm 4 ci-dessous) : les CRD ne sont jamais réinstallées, jamais installées lors d'un upgrade ou d'un rollback, et jamais supprimées.
- #link https://github.com/helm/helm/blob/v4.3.2/pkg/action/install.go — Code de Helm v4.3.2, `install.go`, fonction `installCRDs` : le contenu de `crds/` est envoyé avec la méthode d'application de la release, et une CRD n'est ignorée que si l'API server répond qu'elle existe déjà, ce qu'un server-side apply ne répond pas.
- #link https://github.com/helm/helm/issues/32706 — Dépôt de Helm, issue 32706, ouverte : avec le server-side apply par défaut de Helm 4, `helm install` échoue sur un conflit quand une CRD de `crds/` existe déjà, écrite en client-side apply (par Helm 3 ou par Helm 4 avec `--server-side=false`), et que son contenu diffère de celle du chart ; Helm 3 et `--server-side=false` réussissent dans ce cas.
- #link https://helm.sh/docs/chart_best_practices/custom_resource_definitions/ — Custom Resource Definitions, bonnes pratiques : l'absence de mise à jour et de suppression est une décision explicite liée au risque de perte de données, l'option `--skip-crds`, et la méthode des charts séparés.
- #link https://helm.sh/docs/howto/charts_tips_and_tricks/#tell-helm-not-to-uninstall-a-resource — Chart Development Tips and Tricks, section « Tell Helm Not To Uninstall a Resource » : l'annotation `helm.sh/resource-policy: keep`.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#delete-a-customresourcedefinition — Extend the Kubernetes API with CustomResourceDefinitions, section « Delete a CustomResourceDefinition » : supprimer une CRD supprime tous les objets de ce type.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#conflicts — Server-Side Apply, section « Conflicts » : un apply qui modifie un champ possédé par un autre gestionnaire échoue, sauf s'il est forcé.
