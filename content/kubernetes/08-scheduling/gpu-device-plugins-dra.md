---
id: sched-gpu-dra
titre: "Comment Kubernetes alloue-t-il un GPU : device plugin ou Dynamic Resource Allocation ?"
niveau: 5
tags: [gpu, dra, device-plugin, performance]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les deux modèles d'allocation de matériel et ce qui les
sépare : un compteur entier sur le nœud contre des objets que le scheduler alloue. Il
attend le statut actuel de DRA, ses limites, et ce que coûte un scheduler sur un gros
cluster. La réponse qui l'inquiète est « on met `nvidia.com/gpu: 1` et c'est tout ».

## Réponse en 30 secondes

Le modèle historique est le device plugin : un DaemonSet annonce au kubelet un nombre de
périphériques, qui devient une ressource étendue sur le nœud, et le scheduler la traite
comme un compteur entier, sans partage ni description du matériel. Dynamic Resource
Allocation, stable depuis la v1.34, décrit les périphériques dans des objets
`ResourceSlice` publiés par un pilote. Le Pod référence un `ResourceClaim`, qui choisit un
périphérique par une expression CEL sur ses attributs, et c'est le scheduler qui alloue
le périphérique et écrit le résultat dans le claim. Pour passer à l'échelle, le scheduler
ne note qu'une partie des nœuds possibles, réglée par `percentageOfNodesToScore`.

## Comprendre

Dans un cluster à toi, tu annonces sur `kubebank-worker` une ressource étendue
`example.com/gpu` de capacité 2, en écrivant toi-même dans le statut du Node ce qu'un
device plugin aurait annoncé. C'est une simulation : le nœud n'a aucun GPU et aucun device
plugin ne tourne, donc rien ne sera monté dans les conteneurs, mais le scheduler ne lit que
ce compteur. Un premier Pod demande deux GPU et démarre ; un second en demande un et reste
`Pending` avec `Insufficient example.com/gpu`. Le scheduler n'a fait
qu'une soustraction : il ignore le modèle, la mémoire et la position des cartes.

C'est tout le modèle du device plugin. Le plugin, un DaemonSet du fabricant, s'enregistre
auprès du kubelet par une socket gRPC et lui liste des identifiants de périphériques. Le
kubelet publie leur nombre dans `status.capacity`. Au démarrage du conteneur, le kubelet
demande au plugin quels périphériques monter. Une ressource étendue est entière, ne se
surengage pas, donc la request et la limite sont égales, et un périphérique n'est jamais
partagé entre conteneurs. Pour distinguer deux modèles de GPU, il ne reste que les labels
de nœud et l'affinité.

```diagram
type: blocks
caption: Avec DRA, le pilote décrit le matériel dans l'API, et le scheduler écrit son choix dans le ResourceClaim avant de lier le Pod.
nodes:
  - {id: pilote, label: pilote DRA, sub: "DaemonSet du fabricant", at: [1, 1], style: ext}
  - {id: slice, label: ResourceSlice, sub: "périphériques et attributs", at: [2, 1], style: store}
  - {id: classe, label: DeviceClass, sub: "sélecteur CEL", at: [3, 1]}
  - {id: sched, label: kube-scheduler, sub: "plugin DynamicResources", at: [2, 2], style: accent}
  - {id: claim, label: ResourceClaim, sub: "status.allocation", at: [3, 2]}
  - {id: pod, label: Pod, sub: "spec.resourceClaims", at: [4, 2]}
edges:
  - pilote -> slice: publie
  - slice -> sched: lit
  - classe -> claim: référencée
  - sched => claim: alloue
  - pod -> claim: référence
```

DRA renverse la logique, sur le modèle des volumes persistants. Le pilote publie des
`ResourceSlice` qui décrivent chaque périphérique, avec ses attributs et sa capacité. Un
administrateur définit des `DeviceClass`, des catégories filtrées par une expression CEL,
pour Common Expression Language, un petit langage d'expressions. Le Pod déclare un
`ResourceClaim`, ou un `ResourceClaimTemplate` dont un contrôleur tire un claim par Pod.
Le scheduler cherche un périphérique libre qui satisfait le claim, écrit l'allocation dans
le claim, puis lie le Pod au nœud qui y a accès. Le kubelet demande enfin au pilote de
préparer le périphérique.

Dans le laboratoire, l'API `resource.k8s.io/v1` est servie, mais aucun pilote n'est
installé : aucune `ResourceSlice` n'existe. Un Pod qui réclame un GPU par DRA reste
`Pending`, son claim aussi, et le scheduler dit `cannot allocate all claims`.

DRA permet ce que le compteur ne peut pas exprimer : choisir un périphérique par ses
attributs, partager un claim entre plusieurs conteneurs ou Pods, transmettre une
configuration propre au fabricant. Depuis la v1.37, la fonction `DRAExtendedResource` est
stable : une `DeviceClass` peut porter un `extendedResourceName`, et un Pod qui demande
`example.com/gpu: 2` à l'ancienne est servi par DRA. Deux limites restent dans la
documentation : le scheduler ne préempte pas pour des ressources DRA, et il prend le
premier périphérique qui convient, sans notation.

Le passage à l'échelle touche tous les Pods, pas seulement les GPU. Sur un gros cluster,
noter chaque nœud pour chaque Pod coûte trop cher. Le scheduler arrête donc la recherche
de nœuds possibles dès qu'il en a trouvé un pourcentage, `percentageOfNodesToScore`.
Par défaut, ce pourcentage vaut 50 % à 100 nœuds, 10 % à 5 000 nœuds, et jamais moins
de 5 % ; en dessous de 100 nœuds, tous sont examinés. Les filtres et les scores tournent
en parallèle sur 16 fils par défaut, réglés par `parallelism`.

## Vérifie-le toi-même

Ces commandes modifient le statut d'un nœud : lance-les sur un cluster à toi. Annonce
deux GPU fictifs sur `kubebank-worker`, comme le ferait un device plugin.

```bash
kubectl create namespace demo-sched-gpu
kubectl patch node kubebank-worker --subresource=status --type=json \
  -p '[{"op":"add","path":"/status/capacity/example.com~1gpu","value":"2"}]'
sleep 15
kubectl get node kubebank-worker -o jsonpath='{.status.capacity.example\.com/gpu} {.status.allocatable.example\.com/gpu}{"\n"}'
```

- `--subresource=status` : modifie la sous-ressource `status` du Node, où le kubelet
  publie les capacités.
- `--type=json` : un patch JSON, une liste d'opérations.
- `-p '...'` : ajoute la clé `example.com/gpu` ; le `~1` code la barre oblique du nom
  dans le chemin JSON.
- `sleep 15` : laisse au kubelet le temps de recopier la capacité dans `allocatable`.
- `-o jsonpath='...'` : affiche la capacité puis la part allouable ; le point du nom de
  domaine est protégé par `\.`.

```console
namespace/demo-sched-gpu created
node/kubebank-worker patched
2 2
```

Crée deux Pods, l'un demandant deux GPU, l'autre un seul. Prédis lequel démarre.

```bash
kubectl apply -n demo-sched-gpu -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: entraine-1
spec:
  containers:
  - name: main
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    resources:
      limits:
        example.com/gpu: 2
---
apiVersion: v1
kind: Pod
metadata:
  name: entraine-2
spec:
  containers:
  - name: main
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    resources:
      limits:
        example.com/gpu: 1
EOF
sleep 10
kubectl -n demo-sched-gpu get pods -o wide
kubectl -n demo-sched-gpu get events --field-selector reason=FailedScheduling -o custom-columns=POD:.involvedObject.name,MESSAGE:.message
```

- `-f -` : lit les manifestes sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-o wide` : ajoute le nœud et l'adresse IP de chaque Pod.
- `--field-selector reason=FailedScheduling` : ne garde que les échecs de placement.
- `-o custom-columns=...` : n'affiche que le Pod concerné et le message.

```console
pod/entraine-1 created
pod/entraine-2 created
NAME         READY   STATUS    RESTARTS   AGE   IP           NODE              NOMINATED NODE   READINESS GATES
entraine-1   1/1     Running   0          10s   10.244.1.6   kubebank-worker   <none>           <none>
entraine-2   0/1     Pending   0          10s   <none>       <none>            <none>           <none>
POD          MESSAGE
entraine-2   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient example.com/gpu. preemption: 0/4 nodes are available: 1 No preemption victims found for incoming pod, 3 Preemption is not helpful for scheduling.
```

Le premier Pod a pris les deux GPU, le second n'a plus rien. Fais maintenant la même
demande par DRA : une `DeviceClass`, un modèle de claim et un Pod qui s'en sert.

```bash
kubectl apply -n demo-sched-gpu -f - <<'EOF'
apiVersion: resource.k8s.io/v1
kind: DeviceClass
metadata:
  name: sched-gpu.example.com
spec:
  selectors:
  - cel:
      expression: device.driver == "gpu.example.com"
---
apiVersion: resource.k8s.io/v1
kind: ResourceClaimTemplate
metadata:
  name: un-gpu
spec:
  spec:
    devices:
      requests:
      - name: gpu
        exactly:
          deviceClassName: sched-gpu.example.com
---
apiVersion: v1
kind: Pod
metadata:
  name: inference
spec:
  resourceClaims:
  - name: gpu
    resourceClaimTemplateName: un-gpu
  containers:
  - name: main
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    resources:
      claims:
      - name: gpu
EOF
sleep 10
kubectl get resourceslices
kubectl -n demo-sched-gpu get resourceclaims
kubectl -n demo-sched-gpu get pod inference
kubectl -n demo-sched-gpu get events --field-selector involvedObject.name=inference,reason=FailedScheduling -o custom-columns=MESSAGE:.message
```

- `-n demo-sched-gpu` : le namespace de travail ; la `DeviceClass`, de portée cluster,
  l'ignore.
- `--field-selector involvedObject.name=inference,reason=FailedScheduling` : les échecs
  de placement de ce Pod seulement.

```console
deviceclass.resource.k8s.io/sched-gpu.example.com created
resourceclaimtemplate.resource.k8s.io/un-gpu created
pod/inference created
No resources found
NAME                  STATE     AGE
inference-gpu-v9l2r   pending   10s
NAME        READY   STATUS    RESTARTS   AGE
inference   0/1     Pending   0          10s
MESSAGE
0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 cannot allocate all claims. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Le contrôleur a bien tiré du modèle un claim propre au Pod, `inference-gpu-v9l2r`. Mais
aucun pilote n'a publié de `ResourceSlice`, donc le scheduler ne trouve aucun périphérique
à allouer. Nettoie, en retirant aussi la capacité fictive.

```bash
kubectl delete namespace demo-sched-gpu
kubectl delete deviceclass sched-gpu.example.com
kubectl patch node kubebank-worker --subresource=status --type=json \
  -p '[{"op":"remove","path":"/status/capacity/example.com~1gpu"}]'
sleep 15
kubectl get node kubebank-worker -o jsonpath='capacité={.status.capacity.example\.com/gpu} allouable={.status.allocatable.example\.com/gpu}{"\n"}'
```

- `"op":"remove"` : retire la clé ajoutée plus haut.
- `sleep 15` : laisse au kubelet le temps de retirer aussi la clé de `allocatable`.

```console
namespace "demo-sched-gpu" deleted
deviceclass.resource.k8s.io "sched-gpu.example.com" deleted
node/kubebank-worker patched
capacité= allouable=
```

Les deux valeurs sont vides : le nœud n'annonce plus de GPU fictif.

## Idée reçue

« DRA est encore expérimental. » Le cœur de DRA, l'allocation par paramètres structurés,
est stable depuis la v1.34, et la porte de fonctionnalité `DynamicResourceAllocation` est
verrouillée à activée depuis la v1.35. Ce qui reste en beta ou en alpha, ce sont des
extensions, comme les périphériques partitionnables ou la capacité consommable.

## Relances probables

- **Pourquoi le Pod DRA ne peut-il pas préempter un Pod moins prioritaire ?** La
  documentation le liste comme une limite : la préemption ne sait pas libérer un
  périphérique DRA, donc le Pod prioritaire attend. Pour la préemption classique, voir
  [[sched-priorite-preemption]].
- **Comment empêcher des Pods ordinaires d'occuper les nœuds à GPU ?** Un taint sur ces
  nœuds et une toleration sur les seuls Pods GPU, voir [[sched-taints-tolerations]] ; la
  ressource étendue seule n'interdit rien aux Pods qui ne la demandent pas.
- **Un Pod reste `Pending` avec un claim. Que lis-tu ?** L'événement `FailedScheduling`,
  puis `kubectl get resourceslices` pour savoir si un pilote publie quelque chose, et le
  statut du claim, voir [[sched-pod-pending]].
- **Faut-il baisser `percentageOfNodesToScore` sur un cluster de 300 nœuds ?** Rarement :
  la documentation déconseille de descendre trop bas, car le placement devient moins bon,
  et la valeur par défaut s'adapte déjà à la taille.

## Ce qui distingue une réponse senior

Une réponse senior relie le choix au matériel et à l'exploitation. Le device plugin reste
la voie la plus simple quand un fabricant n'a que lui, et `extendedResourceName` permet de
migrer sans toucher aux manifestes des équipes. DRA vaut l'effort dès qu'il faut choisir
par attribut, partager un GPU ou le découper. Elle sait aussi qu'avec DRA le scheduler
prend le premier périphérique qui convient, en parcourant les pools et les slices par
ordre alphabétique de nom, donc qu'un pilote oriente le choix par le nommage. Et elle
mesure le scheduler par ses métriques avant de toucher à `percentageOfNodesToScore`.

## Sources

- #link https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/device-plugins/ — Device Plugins : enregistrement auprès du kubelet, ressources entières sans surengagement, périphériques non partagés entre conteneurs.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#extended-resources — Resource Management, section « Extended resources » : request et limite égales, ressource annoncée dans le statut du Node.
- #link https://kubernetes.io/docs/tasks/administer-cluster/extended-resource-node/ — Advertise Extended Resources for a Node : annoncer une ressource étendue en écrivant dans `status.capacity` du Node.
- #link https://kubernetes.io/docs/concepts/resource-management/dynamic-resource-allocation/ — Dynamic Resource Allocation : avantages face aux device plugins, rôles des utilisateurs, et la limite sur la préemption.
- #link https://kubernetes.io/docs/concepts/resource-management/dynamic-resource-allocation/how-dra-works/#kubernetes-workflow — How DRA works, section « Workflow for Kubernetes » : ResourceSlices, claims générés depuis un modèle, allocation par le scheduler en premier trouvé et par ordre de nom.
- #link https://kubernetes.io/docs/concepts/resource-management/dynamic-resource-allocation/dra-api/#extended-resource — DRA API, section « Extended resource allocation by DRA » : `extendedResourceName` sur une DeviceClass.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `DynamicResourceAllocation` stable depuis la v1.34 et verrouillée depuis la v1.35, `DRAExtendedResource` stable en v1.37, `DRAPartitionableDevices` et `DRAConsumableCapacity` en beta.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduler-perf-tuning/#percentage-of-nodes-to-score — Scheduler Performance Tuning : seuil par défaut de 50 % à 100 nœuds, 10 % à 5 000 nœuds, plancher de 5 %.
- #link https://kubernetes.io/docs/reference/config-api/kube-scheduler-config.v1/ — kube-scheduler Configuration (v1) : `parallelism` vaut 16 par défaut.
