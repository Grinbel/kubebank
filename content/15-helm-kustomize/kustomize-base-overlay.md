---
id: pkg-kustomize-base-overlay
titre: "Comment fonctionne Kustomize, et en quoi diffère-t-il de Helm ?"
niveau: 2
tags: [kustomize, overlay, patch, helm]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les deux outils par leur mécanisme, pas par leur
réputation. Il attend les mots base, overlay et patch, et la différence de fond : l'un
remplit des modèles et tient un registre, l'autre transforme du YAML et ne retient rien.
« Kustomize, c'est Helm en plus simple » est la réponse qui l'inquiète.

## Réponse en 30 secondes

Kustomize part de manifestes Kubernetes complets et valides, et les transforme sans
modèle. Une base est un dossier qui contient ces manifestes et un fichier
`kustomization.yaml` qui les liste. Un overlay est un autre dossier dont le
`kustomization.yaml` référence la base et lui applique des modifications : un préfixe de
nom, un namespace, des patches qui ne contiennent que les champs à changer. On a un
overlay par environnement, et la base ignore qu'ils existent. Kustomize est intégré à
kubectl, avec `kubectl kustomize` pour voir le résultat et `kubectl apply -k` pour
l'appliquer. Contrairement à Helm, il n'a ni paquet versionné, ni release, ni historique
dans le cluster : il produit du YAML, et c'est tout.

## Comprendre

Dans le laboratoire, le dossier `app/base` décrit un Deployment `web` d'un réplica et son
Service. Le dossier `app/overlays/prod` contient deux petits fichiers : un
`kustomization.yaml` qui pointe vers la base, pose le namespace `demo-pkg` et le préfixe
`prod-`, et un patch de six lignes qui porte `replicas` à 3. La commande
`kubectl kustomize app/overlays/prod` affiche un Deployment `prod-web` de trois réplicas.
Aucun fichier de la base n'a été modifié.

```diagram
type: blocks
caption: La base est partagée, chaque overlay y ajoute ses transformations. Le résultat est un flux YAML complet, que kubectl applique comme n'importe quel manifeste.
nodes:
  - {id: base, label: base, sub: "web, 1 réplica", at: [1, 1]}
  - {id: prod, label: overlay prod, sub: "préfixe prod-, 3 réplicas", at: [2, 1], style: accent}
  - {id: dev, label: overlay dev, sub: "d'autres patches", at: [2, 2], style: muted}
  - {id: out, label: YAML complet, sub: "prod-web, replicas: 3", at: [3, 1]}
  - {id: api, label: kube-apiserver, at: [4, 1], style: ext}
edges:
  - base -> prod: resources
  - base -> dev
  - prod -> out: kubectl kustomize
  - out -> api: apply
```

Le principe de Kustomize est de ne jamais écrire de modèle. La base est du YAML que
`kubectl apply -f` accepterait tel quel. Un **patch** est un fragment du même objet,
identifié par son type et son nom, qui ne contient que ce qui change. Kustomize fusionne
le fragment dans l'objet de la base. Pour les modifications courantes, des champs
dédiés du `kustomization.yaml` évitent même le patch : `namespace`, `namePrefix`,
`labels`, `images` pour changer une étiquette d'image.

Ces transformations connaissent la structure de Kubernetes. Le préfixe `prod-` est
ajouté au nom du Deployment et du Service, et Kustomize met aussi à jour les références
entre objets, par exemple le nom d'un ConfigMap cité dans un Deployment. Le sélecteur
`app: web` du Service n'est pas un nom d'objet, donc il ne change pas.

La comparaison avec Helm se fait sur cinq points, que le tableau résume.

| | Helm | Kustomize |
|---|---|---|
| Ce qu'on écrit | des modèles Go et un fichier de values | du YAML complet et des patches |
| Unité de partage | un chart, paquet versionné publié dans un dépôt | un dossier, souvent dans Git |
| Mémoire dans le cluster | une release et son historique, dans des Secrets | aucune |
| Objet retiré de la source | supprimé au prochain `helm upgrade` | laissé en place |
| Outil | le binaire `helm` | intégré à `kubectl` |

Le troisième point a le plus de conséquences. Helm sait ce qu'il a installé, donc il
peut revenir en arrière et supprimer ce qui a disparu du chart. Kustomize ne sait rien :
il rend du YAML, et `kubectl apply` l'envoie. Si tu retires le Service de la base et que
tu réappliques, le Service reste dans le cluster, comme l'expérience le montre. Le
nettoyage est alors l'affaire de l'option `--prune` de kubectl, ou d'un outil de GitOps
qui compare le dépôt au cluster.

Le choix entre les deux découle de ces mécanismes. Un chart Helm convient pour distribuer
une application à des gens que tu ne connais pas, parce que les values forment une
interface. Kustomize convient pour décliner tes propres manifestes sur quelques
environnements, parce qu'un overlay se relit en entier d'un coup d'œil. Les deux se
combinent, ce que traite [[pkg-helm-ou-kustomize]].

## Vérifie-le toi-même

Les sorties ont été relevées avec Kustomize v5.8.1, la version embarquée dans kubectl
v1.37.3 : la commande `kubectl version` l'affiche. Écris la base.

```bash
mkdir -p app/base app/overlays/prod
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
EOF
```

- `mkdir -p` : crée les dossiers intermédiaires.
- `--http-port=8080` : dans le manifeste, le port d'écoute du serveur de test agnhost.

Écris l'overlay : un `kustomization.yaml` et un patch.

```bash
cat > app/overlays/prod/kustomization.yaml <<'EOF'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
namespace: demo-pkg
namePrefix: prod-
resources:
  - ../../base
patches:
  - path: replicas.yaml
EOF
cat > app/overlays/prod/replicas.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
EOF
```

Prédis le nom du Deployment, son nombre de réplicas et le sélecteur du Service, puis
rends l'overlay sans rien appliquer.

```bash
kubectl kustomize app/overlays/prod
```

```console
apiVersion: v1
kind: Service
metadata:
  name: prod-web
  namespace: demo-pkg
spec:
  ports:
  - port: 80
    targetPort: 8080
  selector:
    app: web
---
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
      labels:
        app: web
    spec:
      containers:
      - args:
        - netexec
        - --http-port=8080
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        name: web
```

Le patch désigne le Deployment par son nom d'origine, `web` : Kustomize fait le lien avec
`prod-web`. Applique l'overlay et cherche la trace que Kustomize aurait laissée.

```bash
kubectl create namespace demo-pkg
kubectl apply -k app/overlays/prod
kubectl -n demo-pkg rollout status deployment/prod-web
kubectl -n demo-pkg get deployments,services
kubectl -n demo-pkg get secrets
```

- `-k app/overlays/prod` : rend ce dossier avec Kustomize, puis applique le résultat.
- `-n demo-pkg` : le namespace où lire les objets.

```console
namespace/demo-pkg created
service/prod-web created
deployment.apps/prod-web created
deployment "prod-web" successfully rolled out
NAME                       READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/prod-web   3/3     3            3           1s

NAME               TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
service/prod-web   ClusterIP   10.96.195.227   <none>        80/TCP    1s
No resources found in demo-pkg namespace.
```

Aucun Secret, aucun objet de suivi : rien ne dit au cluster que ces objets viennent de
Kustomize. Retire maintenant le Service de la base, réapplique, et prédis ce qu'il
devient.

```bash
sed -i '/service.yaml/d' app/base/kustomization.yaml
kubectl apply -k app/overlays/prod
kubectl -n demo-pkg get services
kubectl delete namespace demo-pkg
```

- `sed -i '/service.yaml/d'` : supprime du fichier la ligne qui cite `service.yaml`.

```console
deployment.apps/prod-web unchanged
NAME       TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
prod-web   ClusterIP   10.96.195.227   <none>        80/TCP    1s
namespace "demo-pkg" deleted
```

Le Service est toujours là. Avec Helm, l'upgrade suivant l'aurait supprimé, parce que la
release gardait la liste de ses objets.

## Idée reçue

« Kustomize est un Helm sans les modèles. » Il lui manque surtout la release. Kustomize
n'a pas d'équivalent à `helm rollback`, à `helm history` ni à `helm uninstall` : revenir
en arrière, c'est réappliquer un ancien état du dépôt Git, et désinstaller, c'est
`kubectl delete -k`. En retour, il n'a aucun état à corrompre, donc aucune release
bloquée à réparer.

## Relances probables

- **Comment changer une image sans écrire de patch ?** Avec le champ `images` du
  `kustomization.yaml`, qui remplace le nom, l'étiquette ou l'empreinte d'une image dans
  tous les objets. C'est le champ que les pipelines modifient à chaque livraison.
- **Un overlay peut-il référencer une base distante ?** Oui, une entrée de `resources`
  peut désigner un dossier d'un dépôt Git. Épingle alors une révision précise, sans quoi
  le rendu change quand la base distante change.
- **Comment déclencher un rollout quand un ConfigMap change ?** Avec un
  `configMapGenerator`, qui ajoute au nom une empreinte du contenu. Le mécanisme est
  rejoué dans [[pkg-kustomize-generateurs-patches]].
- **Et la différence entre un patch strategic merge et un patch JSON 6902 ?** Elle est
  dans la même question, [[pkg-kustomize-generateurs-patches]].

## Sources

- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/#bases-and-overlays — Declarative Management of Kubernetes Objects Using Kustomize, section « Bases and Overlays » : une base est un dossier avec un `kustomization.yaml`, un overlay référence des bases, et une base ignore ses overlays.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/#customizing — Même page, section « Customizing » : le champ `patches`, les deux mécanismes de patch et le champ `images`.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/patches/ — Kustomize, référence de `patches` : un patch ajoute ou remplace des champs, et peut désigner un objet par son nom d'origine ou par son nom transformé.
- #link https://kustomize.io/ — Kustomize : une personnalisation « template-free », où tout ce que l'outil manipule est du YAML ordinaire, intégrée à kubectl par `apply -k`.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#alternative-kubectl-apply-f-directory-prune — Declarative Management of Kubernetes Objects Using Configuration Files, section « Alternative: `kubectl apply -f <directory> --prune` » : c'est cette option qui permet à `kubectl apply` de supprimer les objets dont le manifeste a été retiré du dossier, en alternative à `kubectl delete`.
- #link https://kubectl.docs.kubernetes.io/references/kustomize/kustomization/resource/ — Kustomize, référence de `resources` : une entrée peut être un fichier, un dossier local ou une adresse distante.
- #link https://helm.sh/docs/intro/introduction/#key-components — Introduction to Helm, section « Key Components » : chart, dépôt et release, les trois notions que Kustomize n'a pas.
