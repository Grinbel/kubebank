---
id: ext-ssa
titre: "Qu'apporte le Server-Side Apply par rapport à `kubectl apply` côté client ?"
niveau: 4
tags: [apply, managedfields, conflits]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question vise le cas où plusieurs acteurs écrivent le même objet : un pipeline GitOps,
un autoscaler, un humain avec `kubectl edit`. Le jury veut entendre la notion de
propriété des champs, pas seulement « l'apply se fait côté serveur ». La réponse qui
l'inquiète ajoute `--force-conflicts` partout sans se demander quel acteur vient d'être
écrasé.

## Réponse en 30 secondes

Avec l'apply côté client, `kubectl` calcule un patch à partir du fichier, de
l'objet en place et de l'annotation `last-applied-configuration`. Il ignore les autres
écrivains et écrase en silence une valeur qu'un autre a changée. Avec le Server-Side
Apply, le client envoie seulement les champs sur lesquels il a un avis, sous un nom, son
field manager. L'API server fusionne, et note dans `metadata.managedFields` qui possède
chaque champ. Si je change un champ possédé par un autre manager, je reçois un conflit qui
le nomme. J'ai trois issues : forcer et devenir propriétaire, retirer le champ de mon
manifeste, ou m'aligner sur la valeur existante et partager le champ. Un contrôleur force
toujours ; un humain ou une CI lit d'abord le conflit.

## Comprendre

Sur le laboratoire, l'équipe applicative applique un Deployment `api` à deux réplicas sous
le nom de manager `equipe-app`. Un second acteur, `autoscaler`, applique le même
Deployment avec quatre réplicas. L'API server refuse : `conflict with "equipe-app":
.spec.replicas`. Il sait que ce champ appartient à quelqu'un d'autre, parce qu'il tient un
registre de propriété champ par champ.

```diagram
type: blocks
caption: L'API server note dans managedFields le propriétaire de chaque champ. Un apply qui change un champ possédé par un autre manager est refusé, sauf s'il est forcé.
nodes:
  - {id: app, label: equipe-app, sub: "apply du manifeste", at: [1, 1], style: ext}
  - {id: hpa, label: autoscaler, sub: "apply de replicas", at: [1, 2], style: ext}
  - {id: kcm, label: controller-manager, sub: "update du status", at: [1, 3], style: ext}
  - {id: tpl, label: spec.template, sub: "manager : equipe-app", at: [3, 1]}
  - {id: rep, label: spec.replicas, sub: "manager : un seul à la fois", at: [3, 2], style: accent}
  - {id: st, label: status, sub: "manager : controller-manager", at: [3, 3]}
groups:
  - {label: "Deployment api", from: [3, 1], to: [3, 3]}
edges:
  - app -> tpl: Apply
  - app --> rep: conflit
  - hpa => rep: Apply forcé
  - kcm -> st: Update
```

L'apply historique, dit côté client, fonctionne autrement. `kubectl` lit l'objet en place,
relit dans l'annotation `kubectl.kubernetes.io/last-applied-configuration` ce qu'il avait
envoyé la fois précédente, compare avec ton fichier et calcule un patch. Cette méthode a
une mémoire à un seul acteur : elle sait ce que toi tu as appliqué, pas ce que les autres
ont écrit. Si un autoscaler a porté `replicas` à quatre et que ton fichier dit deux, le
patch remet deux, sans avertissement.

Le Server-Side Apply déplace la fusion dans l'API server et change ce que le client
envoie. Tu envoies ton intention complète : un objet partiel qui ne contient que les
champs sur lesquels tu as un avis, accompagné d'un nom de field manager. Le serveur
fusionne cet objet avec l'existant et met à jour `managedFields`, une liste d'entrées qui
associe à chaque manager l'ensemble des champs qu'il possède. Toute écriture y figure : un
apply y est noté `Apply`, une écriture classique, comme `kubectl scale` ou la mise à jour
du `status` par un contrôleur, y est notée `Update`.

Un conflit survient quand un apply veut donner à un champ une valeur différente de celle
posée par un autre manager. La documentation prévoit trois issues. Forcer, avec
`--force-conflicts` : la valeur change et tu deviens le seul propriétaire. Renoncer : tu
retires le champ de ton manifeste, la valeur reste et tu n'en es plus propriétaire.
Partager : tu alignes ta valeur sur celle du serveur, et vous êtes deux propriétaires. La
deuxième issue est la bonne réponse au cas de l'autoscaler : le manifeste versionné ne
doit plus contenir `replicas`.

Retirer un champ de ton manifeste a aussi un sens précis. Si tu en étais le seul
propriétaire, le serveur le supprime ou le ramène à sa valeur par défaut. Si un autre
manager le possède, il reste. C'est ce qui rend le résultat prévisible à plusieurs.

Une asymétrie est à connaître. Seul un apply échoue sur un conflit. Une écriture classique
ne rencontre jamais de conflit de champs : elle passe et prend la propriété. Le
Server-Side Apply protège donc des appliers les uns des autres, et il rend visible, au
prochain apply, ce qu'une commande impérative a changé entre-temps.

## Vérifie-le toi-même

Écris le manifeste de l'équipe applicative et applique-le côté serveur dans `demo-ext`,
que tu crées avec `kubectl create namespace demo-ext` s'il n'existe pas.

```bash
cat > api.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 2
  selector:
    matchLabels:
      app: api
  template:
    metadata:
      labels:
        app: api
    spec:
      containers:
        - name: api
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: ["pause"]
EOF
kubectl -n demo-ext apply --server-side --field-manager=equipe-app -f api.yaml
```

- `-n demo-ext` : le namespace de travail.
- `--server-side` : envoie le manifeste tel quel à l'API server, qui fait la fusion.
- `--field-manager=equipe-app` : le nom sous lequel les champs seront enregistrés.
- `-f api.yaml` : le fichier à appliquer.

Lis les annotations de l'objet, liste ses managers, puis les champs de `spec` que possède
`equipe-app`.

```bash
kubectl -n demo-ext get deployment api -o jsonpath='{.metadata.annotations}{"\n"}'
kubectl -n demo-ext get deployment api --show-managed-fields \
  -o jsonpath='{range .metadata.managedFields[*]}{.manager}{"\t"}{.operation}{"\t"}{.subresource}{"\n"}{end}'
kubectl -n demo-ext get deployment api --show-managed-fields \
  -o jsonpath='{.metadata.managedFields[?(@.manager=="equipe-app")].fieldsV1.f:spec}{"\n"}'
```

- `--show-managed-fields` : inclut `managedFields`, que `kubectl get` masque par défaut.
- `-o jsonpath='{range ...}...{end}'` : affiche pour chaque entrée le manager, l'opération
  et la sous-ressource ; la seconde expression filtre l'entrée de `equipe-app`.

```console
{"deployment.kubernetes.io/revision":"1"}
equipe-app	Apply	
kube-controller-manager	Update	status
{"f:replicas":{},"f:selector":{},"f:template":{"f:metadata":{"f:labels":{"f:app":{}}},"f:spec":{"f:containers":{"k:{\"name\":\"api\"}":{".":{},"f:args":{},"f:image":{},"f:name":{}}}}}}
```

Aucune annotation `last-applied-configuration` : la mémoire de l'apply est dans
`managedFields`. Chaque clé `f:` y est un champ possédé, et `k:` désigne un élément de
liste par sa clé. Un second acteur applique maintenant un manifeste qui ne parle que de `replicas`. Prédis la
réponse du serveur.

```bash
cat > replicas.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
spec:
  replicas: 4
EOF
kubectl -n demo-ext apply --server-side --field-manager=autoscaler -f replicas.yaml
```

```console
error: Apply failed with 1 conflict: conflict with "equipe-app": .spec.replicas
Please review the fields above--they currently have other managers. Here
are the ways you can resolve this warning:
* If you intend to manage all of these fields, please re-run the apply
  command with the `--force-conflicts` flag.
```

Le conflit nomme le propriétaire et le champ. Force, puis regarde qui possède `replicas`.

```bash
kubectl -n demo-ext apply --server-side --field-manager=autoscaler --force-conflicts -f replicas.yaml
kubectl -n demo-ext get deployment api --show-managed-fields \
  -o jsonpath='{range .metadata.managedFields[*]}{.manager}{"\t"}{.operation}{"\t"}{.fieldsV1.f:spec.f:replicas}{"\n"}{end}'
```

- `--force-conflicts` : impose la valeur et transfère la propriété des champs en conflit.

```console
deployment.apps/api serverside-applied
equipe-app	Apply	
autoscaler	Apply	{}
kube-controller-manager	Update	
```

Seul `autoscaler` possède désormais `replicas`. L'équipe applicative réapplique son
fichier inchangé, reçoit le conflit à son tour, et choisit de renoncer au champ.

```bash
kubectl -n demo-ext apply --server-side --field-manager=equipe-app -f api.yaml
sed -i '/replicas: 2/d' api.yaml
kubectl -n demo-ext apply --server-side --field-manager=equipe-app -f api.yaml
kubectl -n demo-ext get deployment api -o jsonpath='{.spec.replicas}{"\n"}'
```

- `-i` : `sed` modifie le fichier sur place ; l'expression supprime la ligne `replicas: 2`.
- `-o jsonpath='{.spec.replicas}{"\n"}'` : n'affiche que le nombre de réplicas.

```console
error: Apply failed with 1 conflict: conflict with "autoscaler": .spec.replicas
deployment.apps/api serverside-applied
4
```

Le second apply passe et les quatre réplicas sont conservés. Compare maintenant avec
l'apply côté client, sur un Deployment `api-csa`.

```bash
cat > api-csa.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api-csa
spec:
  replicas: 2
  selector:
    matchLabels:
      app: api-csa
  template:
    metadata:
      labels:
        app: api-csa
    spec:
      containers:
        - name: api
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: ["pause"]
EOF
kubectl -n demo-ext apply -f api-csa.yaml
kubectl -n demo-ext get deployment api-csa \
  -o jsonpath='{.metadata.annotations.kubectl\.kubernetes\.io/last-applied-configuration}'
kubectl -n demo-ext get deployment api-csa --show-managed-fields \
  -o jsonpath='{range .metadata.managedFields[*]}{.manager}{"\t"}{.operation}{"\t"}{.subresource}{"\n"}{end}'
```

- `-o jsonpath='{.metadata.annotations.kubectl\.kubernetes\.io/...}'` : affiche la seule
  annotation `last-applied-configuration` ; les barres obliques inverses protègent les
  points du nom.

```console
deployment.apps/api-csa created
{"apiVersion":"apps/v1","kind":"Deployment","metadata":{"annotations":{},"name":"api-csa","namespace":"demo-ext"},"spec":{"replicas":2,"selector":{"matchLabels":{"app":"api-csa"}},"template":{"metadata":{"labels":{"app":"api-csa"}},"spec":{"containers":[{"args":["pause"],"image":"registry.k8s.io/e2e-test-images/agnhost:2.53","name":"api"}]}}}}
kube-controller-manager	Update	status
kubectl-client-side-apply	Update	
```

L'annotation contient une copie entière du dernier fichier appliqué : c'est toute la
mémoire de l'apply côté client. Dans `managedFields`, cet apply n'est qu'un `Update`.
Change maintenant les réplicas par une autre voie, puis réapplique le fichier inchangé.

```bash
kubectl -n demo-ext scale deployment api-csa --replicas=4
kubectl -n demo-ext apply -f api-csa.yaml
kubectl -n demo-ext get deployment api-csa -o jsonpath='{.spec.replicas}{"\n"}'
```

- `--replicas=4` : le nombre de réplicas écrit par `kubectl scale`.

```console
deployment.apps/api-csa scaled
deployment.apps/api-csa configured
2
```

L'apply côté client a remis deux réplicas sans rien signaler : `configured`. Là où le
Server-Side Apply t'a opposé un conflit, il a écrasé la valeur de l'autre écrivain.
Supprime les deux Deployments avec `kubectl -n demo-ext delete deployment api api-csa`,
puis les trois fichiers avec `rm api.yaml replicas.yaml api-csa.yaml`.

## Idée reçue

« `--force-conflicts` est l'option à mettre dans la CI pour que l'apply passe toujours. »
Forcer n'est pas neutre : la valeur de l'autre manager est écrasée et sa propriété lui est
retirée. Si cet autre manager est un autoscaler, les deux vont s'écraser à tour de rôle à
chaque synchronisation. Le conflit est une information : il dit que deux sources
prétendent décider du même champ, et la correction durable est d'en retirer une.

## Relances probables

- **Comment faire cohabiter GitOps et un HorizontalPodAutoscaler ?** En retirant
  `replicas` du manifeste versionné, pour que l'autoscaler en soit le seul propriétaire.
  Le retirer trop tôt ramènerait le champ à sa valeur par défaut, un réplica : la
  documentation décrit le transfert de propriété à faire avant. Le cas d'Argo CD est traité
  dans [[gitops-diff-ignoredifferences]].
- **Pourquoi un contrôleur force-t-il toujours ?** Parce qu'il ne peut pas arbitrer un
  conflit comme un humain. La documentation recommande aux contrôleurs de forcer sur les
  objets qu'ils possèdent, et le Server-Side Apply leur évite de lire l'objet avant de
  l'écrire. Voir [[ext-controleur]].
- **Peut-on passer d'un mode à l'autre sur un objet existant ?** Oui. `kubectl apply
  --server-side` reprend les champs de l'apply côté client sans conflit, à condition que
  l'annotation `last-applied-configuration` soit à jour.
- **Et pour les listes d'une ressource personnalisée ?** Par défaut une liste de CRD est
  atomique, donc possédée en bloc par un seul manager. Les marqueurs
  `x-kubernetes-list-type` et `x-kubernetes-list-map-keys` du schéma permettent une
  propriété par élément. Voir [[ext-crd-schema]].

## Ce qui distingue une réponse senior

Une réponse senior lit `managedFields` comme un outil de diagnostic. Devant un champ qui
« change tout seul », elle affiche les managers de l'objet et trouve en une commande qui
écrit quoi, par quelle opération et par quelle sous-ressource. Sur le laboratoire, un
`kubectl scale` apparaît comme manager `kubectl`, opération `Update`, sous-ressource
`scale`. Elle connaît la limite du mécanisme : seuls les apply sont arrêtés par un
conflit. Un `kubectl edit` ou un contrôleur qui fait des mises à jour classiques prend
donc la propriété sans prévenir, et c'est le prochain apply qui révèle le désaccord. Elle
traite enfin la répartition des champs comme une décision de conception : pour chaque
champ d'un objet partagé, un seul acteur décide, et les manifestes des autres ne le
mentionnent pas.

## Sources

- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#field-management — Server-Side Apply, section « Field management » : l'intention complète, le suivi dans `managedFields`, la propriété partagée, le sort d'un champ retiré du manifeste.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#conflicts — même page, section « Conflicts » : les trois issues d'un conflit et l'option `--force-conflicts`.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#apply-and-update — même page, section « Operations in scope for field management » : un apply échoue sur un conflit, une mise à jour classique jamais.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#comparison-with-client-side-apply — même page, section « Comparison with Client-Side Apply » : avec l'apply côté client, l'applier ne sait pas s'il va écraser les changements d'un autre.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#using-server-side-apply-in-a-controller — même page, section « Using Server-Side Apply in a controller » : pas de lecture préalable, et la recommandation de toujours forcer.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#transferring-ownership — même page, section « Transferring ownership » : le transfert de `replicas` vers un HorizontalPodAutoscaler et le risque de retour à la valeur par défaut.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#upgrading-from-client-side-apply-to-server-side-apply — même page, section « Upgrading from client-side apply to server-side apply » : la reprise des champs et le rôle de l'annotation.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#custom-resources-and-server-side-apply — même page, section « Custom resources and Server-Side Apply » : les listes d'une ressource personnalisée sont atomiques sans marqueur de fusion.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/declarative-config/#how-apply-calculates-differences-and-merges-changes — Declarative Management of Kubernetes Objects Using Configuration Files, section « How apply calculates differences and merges changes » : le patch calculé par `kubectl` à partir du fichier, de l'objet en place et de l'annotation `last-applied-configuration`.
