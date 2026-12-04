---
id: pkg-kustomize-generateurs-patches
titre: "Kustomize : à quoi servent le suffixe de hash des générateurs, les deux types de patches, les components et les replacements ?"
niveau: 3
tags: [kustomize, configmap, patch, rollout]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu as dépassé l'overlay de trois lignes. Il veut entendre pourquoi un
ConfigMap généré change de nom, et quand choisir un patch JSON plutôt qu'un strategic
merge. La réponse qui l'inquiète désactive le suffixe de hash « parce qu'il gêne ».

## Réponse en 30 secondes

Un `configMapGenerator` fabrique un ConfigMap et ajoute à son nom une empreinte de son
contenu. Kustomize réécrit ce nom partout où il est cité, donc quand le contenu change,
le modèle de Pod du Deployment change aussi et un rollout démarre : les Pods ne tournent
jamais avec une configuration périmée. Pour modifier un objet, un patch strategic merge
est un morceau de l'objet, fusionné en reconnaissant les listes à clé comme les
conteneurs ; un patch JSON 6902 est une liste d'opérations sur des chemins, utile pour
viser un élément par sa position ou toucher une ressource personnalisée. Un component
est un lot de transformations réutilisable que plusieurs overlays activent à la demande.
Un replacement copie la valeur d'un champ d'un objet vers un champ d'un autre.

## Comprendre

Dans le laboratoire, la base déclare un générateur `web-config` avec `MODE=calme`. Le
rendu produit un ConfigMap nommé `web-config-kmhhdfc645`, et le Deployment cite ce nom
exact. Tu changes la valeur en `MODE=rapide` et tu réappliques : un second ConfigMap
apparaît, `web-config-td842mkgt7`, et un nouveau ReplicaSet remplace l'ancien.

```diagram
type: blocks
caption: Le contenu du ConfigMap détermine son nom, et ce nom figure dans le modèle de Pod. Changer le contenu change donc le modèle de Pod, ce qui déclenche un rollout.
nodes:
  - {id: a1, label: "MODE=calme", sub: "configMapGenerator", at: [1, 1], style: muted}
  - {id: a2, label: "web-config-kmhhdfc645", sub: "ConfigMap, reste en place", at: [2, 1], style: muted}
  - {id: a3, label: "web-57fff7f664", sub: "ReplicaSet, 0 Pod", at: [3, 1], style: muted}
  - {id: b1, label: "MODE=rapide", sub: "configMapGenerator", at: [1, 2]}
  - {id: b2, label: "web-config-td842mkgt7", sub: "nouveau ConfigMap", at: [2, 2], style: accent}
  - {id: b3, label: "web-bd78ffbf4", sub: "ReplicaSet, 1 Pod", at: [3, 2]}
edges:
  - a1 -> a2: empreinte
  - a2 -> a3: cité par le modèle
  - b1 => b2: autre empreinte
  - b2 -> b3: modèle modifié
```

Ce suffixe répond à un défaut de Kubernetes. Modifier un ConfigMap en place ne redémarre
aucun Pod : les variables d'environnement lues au démarrage gardent leur ancienne valeur.
En donnant un nouveau nom à chaque contenu, Kustomize transforme un changement de
configuration en changement du modèle de Pod, que le Deployment déploie progressivement
et sait annuler. L'ancien ConfigMap reste dans le namespace, ce qui permet au rollback de
fonctionner, mais personne ne le supprime : ce nettoyage est à ta charge.

Pour modifier un objet de la base, le champ `patches` accepte deux écritures. Le
**strategic merge patch** ressemble à l'objet : tu réécris son type, son nom et le seul
chemin à changer. Il connaît le schéma de Kubernetes, donc il fusionne la liste
`containers` en se servant du nom du conteneur comme clé, au lieu de remplacer toute la
liste. Le patch JSON 6902, du nom de la RFC qui le définit, est une suite d'opérations
`add`, `replace` ou `remove` sur des chemins comme `/spec/replicas`. Il désigne un
élément de liste par son rang, et le chemin `/args/-` ajoute en fin de liste. On le
préfère pour une modification ponctuelle, pour une liste sans clé de fusion comme `args`,
et pour les ressources personnalisées, dont Kustomize ne connaît pas le schéma.

Un **component** règle un problème de combinatoire. Avec trois options indépendantes et
quatre environnements, les overlays se recopient. Un component est un dossier dont le
`kustomization.yaml` est de type `Component` : il contient des patches ou des
générateurs, et s'applique aux ressources de l'overlay qui le cite dans `components`.
Chaque overlay active les options qu'il veut, sans héritage en cascade.

Un replacement, enfin, copie une valeur d'un champ source vers des champs cibles. Dans
le laboratoire, il recopie le nom du Service dans une variable d'environnement du
Deployment : avec le préfixe `prod-`, la variable reçoit `prod-web` sans que personne ne
l'écrive deux fois. Les replacements succèdent au champ `vars`, déprécié depuis
Kustomize v5.0.0.

## Vérifie-le toi-même

Les sorties ont été relevées avec Kustomize v5.8.1, embarqué dans kubectl v1.37.3. Écris
une base dont le Deployment lit un ConfigMap généré.

```bash
mkdir -p app/base app/components/debug app/overlays/prod
cat > app/base/deployment.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: ["netexec", "--http-port=8080"]
          envFrom:
            - configMapRef:
                name: web-config
          env:
            - name: SERVICE_NAME
              value: a-remplacer
EOF
cat > app/base/service.yaml <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
EOF
cat > app/base/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - deployment.yaml
  - service.yaml
configMapGenerator:
  - name: web-config
    literals:
      - MODE=calme
EOF
```

- `mkdir -p` : crée les dossiers intermédiaires.
- `--http-port=8080` : dans le manifeste, le port d'écoute du serveur de test agnhost.

Rends la base et cherche le nom du ConfigMap, puis applique.

```bash
kubectl kustomize app/base | grep -n "web-config"
kubectl create namespace demo-pkg
kubectl apply -n demo-pkg -k app/base
kubectl -n demo-pkg rollout status deployment/web
```

- `grep -n` : affiche le numéro de ligne devant chaque ligne trouvée.
- `-n demo-pkg` : le namespace visé.
- `-k app/base` : rend le dossier avec Kustomize, puis applique le résultat.

```console
6:  name: web-config-kmhhdfc645
42:            name: web-config-kmhhdfc645
namespace/demo-pkg created
configmap/web-config-kmhhdfc645 created
service/web created
deployment.apps/web created
deployment "web" successfully rolled out
```

Le nom a reçu un suffixe, à la ligne 6 dans le ConfigMap et à la ligne 42 dans le
Deployment, où le fichier source disait `web-config`. Change le contenu et prédis ce que
contiendra le namespace après le second `apply`.

```bash
sed -i 's/MODE=calme/MODE=rapide/' app/base/kustomization.yaml
kubectl apply -n demo-pkg -k app/base
kubectl -n demo-pkg rollout status deployment/web
kubectl -n demo-pkg get configmaps,replicasets
```

- `sed -i 's/a/b/'` : remplace `a` par `b` directement dans le fichier.

```console
configmap/web-config-td842mkgt7 created
service/web unchanged
deployment.apps/web configured
deployment "web" successfully rolled out
NAME                              DATA   AGE
configmap/kube-root-ca.crt        1      2s
configmap/web-config-kmhhdfc645   1      1s
configmap/web-config-td842mkgt7   1      1s

NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-57fff7f664   0         0         0       1s
replicaset.apps/web-bd78ffbf4    1         1         1       1s
```

Le Deployment est `configured` alors que tu n'as pas touché à son fichier : seul le nom
du ConfigMap qu'il cite a changé. Deux ReplicaSets, donc un rollout, et les deux
ConfigMaps cohabitent. Écris maintenant un component, puis un overlay qui réunit les
quatre mécanismes.

```bash
cat > app/components/debug/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1alpha1
kind: Component
patches:
  - target:
      kind: Deployment
    patch: |-
      - op: add
        path: /spec/template/metadata/annotations
        value:
          debug: "true"
EOF
cat > app/overlays/prod/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: demo-pkg
namePrefix: prod-
resources:
  - ../../base
components:
  - ../../components/debug
patches:
  - patch: |-
      apiVersion: apps/v1
      kind: Deployment
      metadata:
        name: web
      spec:
        template:
          spec:
            containers:
              - name: web
                resources:
                  limits:
                    memory: 64Mi
  - target:
      kind: Deployment
      name: web
    patch: |-
      - op: replace
        path: /spec/replicas
        value: 3
      - op: add
        path: /spec/template/spec/containers/0/args/-
        value: --udp-port=8081
replacements:
  - source:
      kind: Service
      name: web
      fieldPath: metadata.name
    targets:
      - select:
          kind: Deployment
          name: web
        fieldPaths:
          - spec.template.spec.containers.[name=web].env.[name=SERVICE_NAME].value
EOF
kubectl kustomize app/overlays/prod
```

- `--udp-port=8081` : dans le patch, un argument ajouté au conteneur pour l'exemple.

La sortie ci-dessous ne garde que le Deployment ; le ConfigMap et le Service la précèdent.

```console
apiVersion: apps/v1
kind: Deployment
metadata:
  name: prod-web
  namespace: demo-pkg
spec:
  replicas: 3
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      annotations:
        debug: "true"
      labels:
        app: web
    spec:
      containers:
      - args:
        - netexec
        - --http-port=8080
        - --udp-port=8081
        env:
        - name: SERVICE_NAME
          value: prod-web
        envFrom:
        - configMapRef:
            name: prod-web-config-td842mkgt7
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        name: web
        resources:
          limits:
            memory: 64Mi
```

Chaque mécanisme a laissé sa trace. Le strategic merge patch a ajouté `resources` au
conteneur `web` sans effacer son image ni ses arguments. Le patch JSON a remplacé
`replicas` et ajouté un argument en fin de liste. Le component a posé l'annotation
`debug`. Le replacement a écrit `prod-web`, le nom final du Service, dans la variable
`SERVICE_NAME`. Supprime le namespace.

```bash
kubectl delete namespace demo-pkg
```

## Idée reçue

« Le suffixe de hash est gênant, il suffit de mettre `disableNameSuffixHash: true`. »
L'option existe, et elle rend au ConfigMap un nom stable. Mais elle rend aussi le défaut
d'origine : un changement de contenu met à jour le ConfigMap en place, le modèle de Pod
ne bouge pas, et aucun Pod ne redémarre. Elle se justifie quand un autre objet, hors de
Kustomize, cite le ConfigMap par son nom fixe, et il faut alors déclencher le rollout
autrement.

## Relances probables

- **Qui supprime les anciens ConfigMaps ?** Personne par défaut. `kubectl apply -k` ne
  supprime rien, donc ils s'accumulent à chaque changement. On les retire avec l'option
  `--prune` de kubectl, ou on laisse un outil de GitOps supprimer ce qui a quitté le rendu.
- **Pourquoi mon strategic merge patch a-t-il remplacé toute une liste ?** Parce que la
  liste n'a pas de clé de fusion connue. C'est le cas de `args`, et de toutes les listes
  d'une ressource personnalisée dont Kustomize n'a pas le schéma. Un patch JSON 6902
  lève l'ambiguïté.
- **Quelle différence entre un component et une base ?** Une base apporte ses propres
  ressources et ignore celles des autres. Un component est appliqué aux ressources déjà
  rassemblées par l'overlay qui le cite, ce qui lui permet de les modifier.
- **Comment Helm obtient-il le même rollout ?** Par une annotation du modèle de Pod qui
  contient l'empreinte du ConfigMap rendu, calculée avec la fonction `sha256sum`. La
  comparaison des deux outils est dans [[pkg-kustomize-base-overlay]].

## Sources

- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/#generatoroptions — Declarative Management of Kubernetes Objects Using Kustomize, section « generatorOptions » : les ConfigMaps et Secrets générés reçoivent un suffixe d'empreinte de contenu, et `disableNameSuffixHash` le retire.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/configmapgenerator/#propagating-the-name-suffix — Kustomize, référence de `configMapGenerator`, section « Propagating the Name Suffix » : Kustomize réécrit le nom du ConfigMap, suffixe compris, dans les objets qui le citent.
- #link https://kubernetes.io/docs/concepts/configuration/configmap/#mounted-configmaps-are-updated-automatically — ConfigMaps, section « Mounted ConfigMaps are updated automatically » : un ConfigMap consommé en variable d'environnement n'est pas mis à jour dans un Pod en cours d'exécution, il faut redémarrer le Pod.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/patches/ — Kustomize, référence de `patches` : un patch est soit un strategic merge patch, soit un patch JSON 6902, en fichier ou en ligne, et les ressources personnalisées demandent une configuration supplémentaire pour le strategic merge.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/update-api-object-kubectl-patch/#notes-on-the-strategic-merge-patch — Update API Objects in Place Using kubectl patch, section « Notes on the strategic merge patch » : une liste est fusionnée ou remplacée selon sa stratégie de patch, et `containers` se fusionne sur la clé `name`.
- #link https://www.rfc-editor.org/rfc/rfc6902.html#section-4.1 — RFC 6902, JavaScript Object Notation (JSON) Patch, section 4.1 : l'opération `add`, et le caractère `-` qui désigne la fin d'un tableau.
- #link https://kubectl.docs.kubernetes.io/guides/config_management/components/ — Kustomize Components : un component est un morceau de configuration réutilisable, de type `Component`, que plusieurs overlays incluent pour activer une option.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/replacements/ — Kustomize, référence de `replacements` : copier un champ d'une source vers un nombre quelconque de cibles.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/vars/ — Kustomize, référence de `vars` : le champ est déprécié depuis la v5.0.0 au profit de `replacements`.
- #link https://helm.sh/docs/howto/charts_tips_and_tricks/#automatically-roll-deployments — Chart Development Tips and Tricks, section « Automatically Roll Deployments » : l'annotation calculée avec `sha256sum` qui déclenche un rollout quand un ConfigMap change.
