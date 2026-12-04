---
id: res-vpa
titre: "Que fait le VerticalPodAutoscaler, et quand le préférer au HPA ?"
niveau: 3
tags: [vpa, autoscaling, requests, rightsizing]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que le VPA modifie, comment il l'applique et pourquoi on ne
le branche pas sans réfléchir à côté d'un HPA. La réponse qui inquiète présente le VPA
comme « un HPA pour la mémoire », ou ignore qu'il n'est pas livré avec Kubernetes et que
son mode historique redémarre les Pods.

## Réponse en 30 secondes

Le VerticalPodAutoscaler ajuste la taille des Pods, là où le HPA ajuste leur nombre. Il
mesure la consommation réelle de CPU et de mémoire des conteneurs d'un workload et en
déduit les requests qu'ils devraient déclarer. Ce n'est pas un composant du cœur de
Kubernetes : c'est une ressource personnalisée et trois programmes à installer. Le
recommender calcule, l'updater applique aux Pods existants, le webhook d'admission corrige
les Pods à leur création. Le champ `updateMode` choisit jusqu'où il va : `Off` se contente
de recommander, `Recreate` évince les Pods pour les recréer, `InPlaceOrRecreate` tente
d'abord un redimensionnement sans redémarrage. Je le préfère au HPA pour une charge qui ne
se répartit pas sur plusieurs réplicas, et je ne pilote jamais les deux sur le même CPU.

## Comprendre

Dans le laboratoire, le Deployment `calcul` déclare une request de `50m` de CPU et de
`32Mi` de mémoire, alors que chacun de ses Pods consomme environ `180m`. Un objet
VerticalPodAutoscaler en mode `Off` cible ce Deployment. Quatre-vingt-dix secondes plus
tard, son `status` contient une recommandation : `203m` de CPU et `250Mi` de mémoire.
Aucun Pod n'a été touché, le mode `Off` ne fait que publier le calcul.

```diagram
type: blocks
caption: Le recommender écrit sa recommandation dans l'objet VPA ; l'updater et le webhook la lisent pour l'appliquer. En mode Off, seuls metrics-server, le recommender et l'objet VPA travaillent.
nodes:
  - {id: ms, label: metrics-server, sub: "consommation des Pods", at: [1, 1], style: ext}
  - {id: reco, label: recommender, sub: "calcule target et bornes", at: [2, 1], style: accent}
  - {id: vpa, label: objet VPA, sub: "status.recommendation", at: [2, 2], style: store}
  - {id: adm, label: webhook d'admission, sub: "Pods en création", at: [1, 3]}
  - {id: upd, label: updater, sub: "Pods déjà en place", at: [3, 3]}
  - {id: pods, label: Pods du workload, sub: "requests ajustées", at: [2, 4]}
edges:
  - ms -> reco: usage
  - reco -> vpa: écrit
  - vpa -> adm: lit
  - vpa -> upd: lit
  - adm -> pods: corrige
  - upd -> pods: évince
```

Le VPA est défini par une CustomResourceDefinition, une extension de l'API, dans le groupe
`autoscaling.k8s.io`. Le recommender lit la consommation de chaque conteneur dans l'API de
métriques, la range dans un histogramme, et écrit trois valeurs dans le `status` de l'objet.
La valeur `target` est la request conseillée : par défaut le 90e centile de l'usage,
augmenté d'une marge de sécurité de 15 %. Les valeurs `lowerBound` et `upperBound`
encadrent la zone où la request actuelle est jugée acceptable. Elles sont élargies par un
facteur de confiance calculé sur 24 heures, ce qui explique une borne haute absurde
quand l'historique ne compte que deux minutes.

L'updater compare les requests des Pods en place aux bornes. Quand un Pod en sort, il
agit selon `updateMode`. En `Recreate`, il évince le Pod par l'API d'éviction, en
respectant les PodDisruptionBudgets, et le contrôleur du workload en crée un autre. Le
webhook d'admission intercepte cette création et remplace les requests par la valeur
`target`. En `InPlaceOrRecreate`, l'updater tente d'abord le redimensionnement en place
du Pod, puis retombe sur l'éviction s'il échoue. En `Initial`, seul le webhook agit, à la
création. Le mode `InPlace`, alpha depuis VPA 1.7.0, tente seulement le redimensionnement
en place et ne retombe jamais sur l'éviction. Le mode `Auto`, déprécié depuis VPA 1.4.0,
est un alias de `Recreate`.

Le VPA et le HPA entrent en conflit s'ils pilotent la même métrique. Le HPA raisonne en
pourcentage de la request de CPU : si le VPA augmente cette request, le pourcentage
baisse et le HPA retire des Pods, ce qui fait remonter l'usage par Pod, et ainsi de
suite. La documentation du projet déconseille donc de les combiner sur le CPU ou la
mémoire. Ils cohabitent quand le HPA suit une métrique custom ou externe, ou quand
chacun gère une ressource différente.

## Vérifie-le toi-même

L'installation officielle déploie les trois composants dans `kube-system`. Sur un cluster
partagé, limite-toi au recommender, qui ne modifie aucun Pod. Installe d'abord les deux
CustomResourceDefinitions du projet, dans la version 1.8.1.

```bash
kubectl create namespace demo-res-vpa
kubectl apply -f https://raw.githubusercontent.com/kubernetes/autoscaler/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/deploy/vpa-v1-crd-gen.yaml
```

- `-f https://...` : applique le manifeste publié dans le dépôt du projet, à l'étiquette
  de la version 1.8.1.

```console
namespace/demo-res-vpa created
customresourcedefinition.apiextensions.k8s.io/verticalpodautoscalercheckpoints.autoscaling.k8s.io created
customresourcedefinition.apiextensions.k8s.io/verticalpodautoscalers.autoscaling.k8s.io created
```

Déploie ensuite le recommender dans ton namespace. Le Role lui donne la lecture des Pods,
de leurs métriques et des contrôleurs du namespace, et l'écriture du `status` des VPA et de
leurs points de sauvegarde.

```bash
kubectl apply -n demo-res-vpa -f - <<'EOF'
apiVersion: v1
kind: ServiceAccount
metadata:
  name: vpa-recommender
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: vpa-recommender
rules:
- apiGroups: [""]
  resources: ["pods", "limitranges", "replicationcontrollers"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["", "events.k8s.io"]
  resources: ["events"]
  verbs: ["create", "get", "list", "watch", "patch", "update"]
- apiGroups: ["metrics.k8s.io"]
  resources: ["pods"]
  verbs: ["get", "list"]
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalers/status"]
  verbs: ["get", "patch"]
- apiGroups: ["autoscaling.k8s.io"]
  resources: ["verticalpodautoscalercheckpoints"]
  verbs: ["get", "list", "watch", "create", "patch", "delete"]
- apiGroups: ["*"]
  resources: ["*/scale"]
  verbs: ["get", "watch"]
- apiGroups: ["apps"]
  resources: ["daemonsets", "deployments", "replicasets", "statefulsets"]
  verbs: ["get", "list", "watch"]
- apiGroups: ["batch"]
  resources: ["jobs", "cronjobs"]
  verbs: ["get", "list", "watch"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: vpa-recommender
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: vpa-recommender
subjects:
- kind: ServiceAccount
  name: vpa-recommender
  namespace: demo-res-vpa
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: vpa-recommender
spec:
  replicas: 1
  selector:
    matchLabels: {app: vpa-recommender}
  template:
    metadata:
      labels: {app: vpa-recommender}
    spec:
      serviceAccountName: vpa-recommender
      securityContext:
        runAsNonRoot: true
        runAsUser: 65534
      containers:
      - name: recommender
        image: registry.k8s.io/autoscaling/vpa-recommender:1.8.1
        args: ["--vpa-object-namespace=demo-res-vpa"]
        resources:
          requests: {cpu: 50m, memory: 200Mi}
          limits: {cpu: 200m, memory: 500Mi}
EOF
kubectl -n demo-res-vpa rollout status deployment/vpa-recommender --timeout=120s
```

- `-n demo-res-vpa` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--vpa-object-namespace=demo-res-vpa` : option du recommender, dans le manifeste, qui
  restreint sa recherche d'objets VPA à ce namespace.
- `--timeout=120s` : abandonne l'attente du déploiement après deux minutes.

```console
serviceaccount/vpa-recommender created
role.rbac.authorization.k8s.io/vpa-recommender created
rolebinding.rbac.authorization.k8s.io/vpa-recommender created
deployment.apps/vpa-recommender created
deployment "vpa-recommender" successfully rolled out
```

Crée maintenant un workload sous-dimensionné et son VPA en mode `Off`. Chaque Pod calcule
une empreinte SHA-256 cinq fois par seconde, pour une request de `50m`.

```bash
kubectl apply -n demo-res-vpa -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: calcul
spec:
  replicas: 2
  selector:
    matchLabels: {app: calcul}
  template:
    metadata:
      labels: {app: calcul}
    spec:
      containers:
      - name: agnhost
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c"]
        args:
        - while true; do dd if=/dev/zero bs=1M count=8 2>/dev/null | sha256sum >/dev/null; sleep 0.2; done
        resources:
          requests: {cpu: 50m, memory: 32Mi}
          limits: {cpu: 500m, memory: 64Mi}
---
apiVersion: autoscaling.k8s.io/v1
kind: VerticalPodAutoscaler
metadata:
  name: calcul
spec:
  targetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: calcul
  updatePolicy:
    updateMode: "Off"
EOF
```

- `apply -n demo-res-vpa -f -` : crée le Deployment `calcul` et l'objet VPA qui le cible.

```console
deployment.apps/calcul created
verticalpodautoscaler.autoscaling.k8s.io/calcul created
```

Prédis si la recommandation de CPU sera au-dessus ou au-dessous de la consommation
mesurée, puis compare, après quatre-vingt-dix secondes d'attente.

```bash
sleep 90
kubectl -n demo-res-vpa top pods
kubectl -n demo-res-vpa get vpa calcul
```

- `sleep 90` : laisse au recommender le temps de collecter ses premières mesures.
- `top pods` : la consommation mesurée par metrics-server.
- `get vpa calcul` : le mode, la recommandation `target` et l'état de l'objet VPA.

```console
NAME                               CPU(cores)   MEMORY(bytes)
calcul-656678c8c4-fgw6k            180m         0Mi
calcul-656678c8c4-qj8f5            178m         0Mi
vpa-recommender-56c445b4cb-gmrpf   1m           8Mi
NAME     MODE   CPU    MEM     PROVIDED   AGE
calcul   Off    203m   250Mi   True       90s
```

La cible de CPU, `203m`, dépasse l'usage mesuré d'environ 13 % : le recommender part d'un
centile élevé des mesures, pas de leur moyenne, et y ajoute sa marge de sécurité. Les
`250Mi` de mémoire sont le plancher par défaut du recommender, alors que le Pod n'en
utilise presque pas. Le détail montre les bornes.

```bash
kubectl -n demo-res-vpa get vpa calcul -o jsonpath='{.status.recommendation.containerRecommendations[0]}{"\n"}'
```

- `-o jsonpath='...'` : n'affiche que la recommandation du premier conteneur, suivie d'un
  retour à la ligne.

```console
{"containerName":"agnhost","lowerBound":{"cpu":"25m","memory":"250Mi"},"target":{"cpu":"203m","memory":"250Mi"},"uncappedTarget":{"cpu":"203m","memory":"250Mi"},"upperBound":{"cpu":"5846603m","memory":"331211500000"}}
```

La borne haute vaut 5 847 cœurs : avec moins de deux minutes d'historique, le facteur de
confiance est énorme. Relis la même recommandation quatre minutes plus tard.

```bash
sleep 240
kubectl -n demo-res-vpa get vpa calcul -o jsonpath='{.status.recommendation.containerRecommendations[0]}{"\n"}'
```

- `sleep 240` : attend quatre minutes.
- `get vpa calcul` : relit le même objet, avec le même filtre que la commande précédente.

```console
{"containerName":"agnhost","lowerBound":{"cpu":"111m","memory":"250Mi"},"target":{"cpu":"203m","memory":"250Mi"},"uncappedTarget":{"cpu":"203m","memory":"250Mi"},"upperBound":{"cpu":"77949m","memory":"4001861445"}}
```

La cible n'a pas bougé, mais les bornes se resserrent : la basse est passée de `25m` à
`111m`, la haute de 5 847 à 78 cœurs. C'est pour cette raison qu'on laisse un VPA observer
plusieurs jours avant de lui confier un mode qui agit. Vérifie enfin que les Pods n'ont
pas été modifiés.

```bash
kubectl -n demo-res-vpa get pods -l app=calcul \
  -o jsonpath='{range .items[*]}{.metadata.name}{" "}{.spec.containers[0].resources.requests}{"\n"}{end}'
```

- `-l app=calcul` : ne garde que les Pods du Deployment `calcul`.
- `{range .items[*]}...{end}` : répète le motif pour chaque Pod, ici son nom et ses requests.

```console
calcul-656678c8c4-fgw6k {"cpu":"50m","memory":"32Mi"}
calcul-656678c8c4-qj8f5 {"cpu":"50m","memory":"32Mi"}
```

Le mode `Off` n'a rien changé. Supprime le namespace, puis les deux
CustomResourceDefinitions, qui sont des objets de portée cluster.

```bash
kubectl delete namespace demo-res-vpa
kubectl delete crd verticalpodautoscalers.autoscaling.k8s.io verticalpodautoscalercheckpoints.autoscaling.k8s.io
```

- `delete crd` : supprime les définitions de ressources, et avec elles tout objet VPA restant.

```console
namespace "demo-res-vpa" deleted
customresourcedefinition.apiextensions.k8s.io "verticalpodautoscalers.autoscaling.k8s.io" deleted
customresourcedefinition.apiextensions.k8s.io "verticalpodautoscalercheckpoints.autoscaling.k8s.io" deleted
```

## Idée reçue

« Le VPA fait partie de Kubernetes, comme le HPA. » Le HPA est une ressource de l'API et
un contrôleur du `kube-controller-manager`, présents dans tout cluster. Le VPA vit dans
le dépôt `kubernetes/autoscaler` : sans ses CustomResourceDefinitions, l'API ne connaît
même pas le type VerticalPodAutoscaler, et sans ses trois programmes un objet VPA reste
sans effet. Les offres managées qui proposent un « autoscaling vertical » installent ou
réimplémentent ces composants pour toi.

## Relances probables

- **Le VPA modifie-t-il aussi les limits ?** Par défaut oui. Le champ `controlledValues`
  vaut `RequestsAndLimits` : la limit suit la request en conservant le rapport déclaré
  dans le Pod. La valeur `RequestsOnly` laisse les limits intactes.
- **Comment éviter qu'il recommande une taille déraisonnable ?** Avec `resourcePolicy`,
  qui borne chaque conteneur par `minAllowed` et `maxAllowed`. Une recommandation plus
  grande que le plus gros nœud laisserait sinon le Pod en attente, sans nœud pour
  l'accueillir.
- **Pourquoi commencer en mode Off ?** Parce que le mode `Recreate` évince des Pods, et
  qu'une recommandation fondée sur peu d'historique est peu fiable. On lit d'abord les
  recommandations, puis on passe à `InPlaceOrRecreate`, qui s'appuie sur le
  redimensionnement en place de [[res-resize]].
- **Peut-on le combiner avec le HPA ?** Pas sur la même métrique de ressource. Le HPA de
  [[res-hpa]] calcule un pourcentage de la request, que le VPA modifie.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/ — Vertical Pod Autoscaling : le VPA est une CustomResourceDefinition à installer séparément, avec trois composants, recommender, updater et webhook d'admission.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/#update-modes — même page, section « Update modes » : les modes `Off`, `Initial`, `Recreate`, `InPlaceOrRecreate` et `InPlace`, et la dépréciation de `Auto` depuis VPA 1.4.0.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/#resource-policies — même page, section « Resource policies » : `minAllowed`, `maxAllowed` et `controlledValues`, dont la valeur par défaut `RequestsAndLimits` conserve le rapport entre limit et request.
- #link https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/components.md — VPA, « Components » : le rôle de chaque composant ; l'updater évince par l'API d'éviction en respectant les PodDisruptionBudgets.
- #link https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/flags.md — VPA, « Flags » : les valeurs par défaut du recommender, 90e centile pour la cible de CPU, marge de 15 %, plancher de mémoire, intervalle de confiance de 24 heures et option `vpa-object-namespace`.
- #link https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/known-limitations.md — VPA, « Known limitations » : ne pas combiner VPA et HPA sur la même métrique de CPU ou de mémoire ; une recommandation peut dépasser la taille des nœuds.
- #link https://github.com/kubernetes/autoscaler/blob/vertical-pod-autoscaler-1.8.1/vertical-pod-autoscaler/docs/installation.md — VPA, « Installation » : la procédure officielle, qui déploie les trois composants dans `kube-system`.
