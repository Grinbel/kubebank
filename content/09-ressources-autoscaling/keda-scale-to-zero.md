---
id: res-keda
titre: "Comment faire descendre un workload à zéro Pod, et quel est le rôle de KEDA ?"
niveau: 4
tags: [keda, scale-to-zero, hpa, evenements]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu comprends pourquoi le CPU ne peut pas piloter un passage à zéro,
et que tu sais ce que KEDA ajoute au HPA au lieu de le présenter comme son remplaçant.
Il teste aussi si tu suis l'actualité : depuis Kubernetes 1.37 le HPA sait descendre à
zéro seul. La réponse qui inquiète est « KEDA remplace le HPA ».

## Réponse en 30 secondes

À zéro Pod, il n'y a plus de CPU à mesurer, donc rien ne dirait au HPA de remonter. Il
faut une métrique qui existe sans les Pods : la longueur d'une file, un retard de
consommation. Depuis la version 1.37, le HPA accepte `minReplicas: 0` à condition de
suivre une métrique de type `Object` ou `External`. Encore faut-il que quelqu'un serve
cette métrique à l'API. C'est le métier de KEDA : un opérateur qui interroge des dizaines
de sources d'événements, expose leurs valeurs comme métriques externes, et crée lui-même
le HPA à partir d'un objet ScaledObject. KEDA gère en propre le passage entre zéro et un
Pod, et laisse le HPA régler de un à N. Le prix du zéro est le démarrage à froid.

## Comprendre

Dans le laboratoire, un HPA avec `minReplicas: 0` et une cible de CPU est refusé par
l'API, avec le message « must specify at least one Object or External metric to support
scaling to zero replicas ». Le même HPA appuyé sur une métrique externe nommée
`messages_en_attente` est accepté. Il reste pourtant inerte : sa condition
`ScalingActive` est fausse, parce qu'aucun composant du cluster ne sert l'API
`external.metrics.k8s.io`. Les deux moitiés du problème sont là : une règle de l'API, et
un fournisseur de métriques qui manque.

La règle a une raison physique. Le CPU et la mémoire se mesurent sur des Pods qui
tournent. Une fois à zéro, ces métriques n'existent plus et rien ne pourrait signaler
qu'il faut remonter. Une métrique externe ou d'objet vit indépendamment des Pods : la
file continue de se remplir pendant que personne ne la consomme. Le HPA de la version
1.37 sait s'en servir, et il note sur lui-même une condition `ScaledToZero` pour
distinguer un workload qu'il a endormi d'un workload qu'un humain a mis à zéro.

Reste à fournir la métrique. Le HPA ne parle à aucune file ni à aucune base : il
interroge une API de métriques que quelqu'un doit servir. KEDA, pour Kubernetes
Event-driven Autoscaling, est un projet de la CNCF qui remplit ce rôle et un peu plus.

```diagram
type: blocks
caption: KEDA ne remplace pas le HPA. Son opérateur gère le passage entre zéro et un Pod et crée le HPA, qui règle de un à N en lisant les métriques que KEDA expose.
nodes:
  - {id: src, label: source d'événements, sub: "file, Kafka, Prometheus", at: [1, 1], style: ext}
  - {id: op, label: keda-operator, sub: "lit le ScaledObject", at: [2, 1], style: accent}
  - {id: mapi, label: keda-metrics-apiserver, sub: "external.metrics.k8s.io", at: [3, 1]}
  - {id: dep, label: Deployment, sub: "0 à N Pods", at: [2, 2]}
  - {id: hpa, label: HPA, sub: "créé par KEDA", at: [3, 2]}
edges:
  - op -> src: interroge
  - op => dep: 0 ↔ 1
  - hpa -> mapi: lit la métrique
  - hpa -> dep: 1 ↔ N
```

KEDA installe trois programmes. Le `keda-operator` surveille les objets ScaledObject, qui
relient un Deployment ou un StatefulSet à un ou plusieurs déclencheurs. Pour chacun, il
crée et entretient un HPA. Il se charge lui-même de la phase d'activation : réveiller le
Deployment de zéro à un Pod quand la source devient active, et le rendormir quand elle se
tait. Le `keda-metrics-apiserver` sert l'API des métriques externes, que le HPA interroge
pour régler le nombre de Pods au-dessus de un. Un webhook d'admission valide les objets
KEDA, par exemple pour refuser deux ScaledObject sur le même Deployment.

Les réglages par défaut d'un ScaledObject disent bien l'intention. Le champ
`minReplicaCount` vaut 0. Chaque source est interrogée toutes les 30 secondes,
`pollingInterval`. Le retour à zéro attend 300 secondes sans activité, `cooldownPeriod`.
Un déclencheur porte deux seuils : la valeur cible, passée au HPA, et un seuil
d'activation, qui décide du passage entre zéro et un. Pour les traitements par lots, un
autre objet, ScaledJob, crée des Jobs au lieu de régler un Deployment.

Le zéro a un prix : le démarrage à froid. Entre l'arrivée du premier message et le
premier Pod prêt s'écoulent le délai d'observation, le placement, le tirage de l'image et
le démarrage de l'application. Une file durable s'en accommode, les messages attendent.
Une requête HTTP non : un Service ne met rien en attente quand aucun Pod n'est prêt. Les
charges pilotées par des requêtes demandent donc un composant de plus, qui retient les
connexions pendant le réveil.

## Vérifie-le toi-même

Crée un Deployment, puis tente un HPA qui descend à zéro sur le CPU.

```bash
kubectl create namespace demo-res-zero
kubectl -n demo-res-zero create deployment worker --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl apply -n demo-res-zero -f - <<'EOF'
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: worker-cpu
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: worker
  minReplicas: 0
  maxReplicas: 5
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 50
EOF
```

- `-n demo-res-zero` : le namespace de la démonstration.
- `--replicas=1` : un Pod au départ ; `--image=...` : l'image du conteneur.
- `--` : ce qui suit est la commande du conteneur, ici `pause`, qui ne fait qu'attendre.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
namespace/demo-res-zero created
deployment.apps/worker created
The HorizontalPodAutoscaler "worker-cpu" is invalid: spec.metrics: Forbidden: must specify at least one Object or External metric to support scaling to zero replicas
```

L'API refuse. Remplace la métrique de CPU par une métrique externe, puis lis l'objet
vingt secondes plus tard. Prédis s'il sera accepté, et s'il fonctionnera.

```bash
kubectl apply -n demo-res-zero -f - <<'EOF'
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: worker-file
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: worker
  minReplicas: 0
  maxReplicas: 5
  metrics:
  - type: External
    external:
      metric:
        name: messages_en_attente
      target:
        type: AverageValue
        averageValue: "30"
EOF
sleep 20
kubectl -n demo-res-zero get hpa worker-file
```

- `sleep 20` : laisse au contrôleur le temps de faire un premier tour.
- `get hpa worker-file` : affiche la mesure, la cible, les bornes et le nombre de réplicas.

```console
horizontalpodautoscaler.autoscaling/worker-file created
NAME          REFERENCE           TARGETS              MINPODS   MAXPODS   REPLICAS   AGE
worker-file   Deployment/worker   <unknown>/30 (avg)   0         5         1          20s
```

Accepté, avec `MINPODS` à 0, mais la mesure est inconnue. Les conditions de l'objet
disent pourquoi.

```bash
kubectl -n demo-res-zero describe hpa worker-file
```

- `describe hpa worker-file` : affiche les conditions et les événements du HPA.

```console
Conditions:
  Type           Status  Reason                   Message
  ----           ------  ------                   -------
  AbleToScale    True    SucceededGetScale        the HPA controller was able to get the target's current scale
  ScalingActive  False   FailedGetExternalMetric  the HPA was unable to compute the replica count: unable to get external metric demo-res-zero/messages_en_attente/nil: unable to fetch metrics from external metrics API: the server could not find the requested resource (get messages_en_attente.external.metrics.k8s.io)
```

Le HPA cherche la métrique dans l'API `external.metrics.k8s.io`, que personne ne sert.
La liste des API agrégées du cluster le confirme.

```bash
kubectl get apiservices | grep metrics
```

- `get apiservices` : liste les groupes d'API et, pour les API agrégées, le Service qui
  les sert ; `grep metrics` ne garde que celles des métriques.

```console
v1beta1.metrics.k8s.io            kube-system/metrics-server   True        107m
```

Une seule API de métriques, celle des ressources. Installer KEDA, ou un autre adaptateur,
ajouterait la ligne `v1beta1.external.metrics.k8s.io`. Supprime le namespace.

```bash
kubectl delete namespace demo-res-zero --wait=false
```

- `--wait=false` : rend la main sans attendre la fin de la suppression.

```console
namespace "demo-res-zero" deleted
```

## Idée reçue

« Kubernetes ne sait pas descendre à zéro sans KEDA. » C'était exact tant que la
fonctionnalité du HPA restait alpha et désactivée. Depuis la version 1.37 elle est beta
et activée par défaut, comme le montre le refus très précis de l'API dans l'expérience.
Ce que KEDA apporte n'est donc plus le zéro lui-même, mais le reste de la chaîne : les
connecteurs vers les sources d'événements, l'exposition de leurs valeurs à l'API,
l'authentification auprès de ces sources et les ScaledJob.

## Relances probables

- **Peut-on avoir un HPA et un ScaledObject sur le même Deployment ?** La documentation de
  KEDA le déconseille : KEDA crée déjà un HPA pour chaque ScaledObject, et deux
  autoscalers viseraient la même cible. Une annotation permet à un ScaledObject de
  reprendre un HPA existant.
- **KEDA peut-il descendre à zéro avec un déclencheur de CPU ?** Non, pour la même raison
  que le HPA : sans Pod, la métrique n'existe pas. Sa documentation précise que les
  déclencheurs de CPU et de mémoire passent par metrics-server et excluent le zéro.
- **Comment suspendre l'autoscaling pendant une maintenance ?** Par une annotation sur le
  ScaledObject, `autoscaling.keda.sh/paused` pour figer le nombre courant, ou
  `autoscaling.keda.sh/paused-replicas` pour imposer un nombre.
- **Que règle-t-on une fois au-dessus de un Pod ?** Le HPA créé par KEDA, donc tout ce que
  décrivent [[res-hpa]] et [[res-hpa-behavior]] : formule, fenêtre de stabilisation,
  politiques.

## Ce qui distingue une réponse senior

Une réponse senior chiffre le démarrage à froid avant de promettre le zéro. Elle
additionne l'intervalle d'observation, le placement, le tirage de l'image et le temps de
démarrage, et y ajoute le délai d'un nouveau nœud si le cluster s'est lui aussi réduit,
comme dans [[res-ca-karpenter]]. Elle réserve donc le zéro aux consommateurs de files et
aux traitements par lots, où le travail attend sans dommage, et garde un Pod minimum pour
ce qui répond à des utilisateurs. Elle pense au traitement long : quand le HPA réduit le
nombre de Pods, rien ne choisit lequel est arrêté, et un message traité depuis trois
heures peut être interrompu, d'où l'usage d'un ScaledJob ou d'un arrêt gracieux. Elle
sait enfin que la métrique externe devient un point de panne : si l'adaptateur tombe, un
workload à zéro y reste.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#scaling-to-and-from-zero — Horizontal Pod Autoscaling, section « Scaling to and from zero » : `minReplicas: 0` exige une métrique `Object` ou `External`, la feature gate `HPAScaleToZero` est activée par défaut, et la condition `ScaledToZero`.
- #link https://kubernetes.io/blog/2026/09/02/kubernetes-v1-37-hpa-scale-to-zero-beta/ — Kubernetes v1.37: Scale Workloads to Zero with HorizontalPodAutoscaler : passage en beta, raison pour laquelle le CPU ne convient pas, coût du démarrage à froid et absence de mise en attente des requêtes par un Service.
- #link https://keda.sh/docs/2.21/concepts/ — KEDA, « Concepts » : KEDA complète le HPA sans le remplacer ; rôle du `keda-operator` de zéro à un, du `keda-metrics-apiserver` de un à N, et du webhook d'admission ; pas de zéro avec les déclencheurs de CPU ou de mémoire.
- #link https://keda.sh/docs/2.21/concepts/scaling-deployments/#activating-and-scaling-thresholds — KEDA, « Scaling Deployments, StatefulSets & Custom Resources », section « Activating and Scaling thresholds » : la phase d'activation gérée par KEDA et la phase de mise à l'échelle déléguée au HPA.
- #link https://keda.sh/docs/2.21/concepts/scaling-deployments/#pausing-autoscaling — même page, section « Pausing autoscaling » : les annotations de pause ; la section « Long-running executions » décrit le risque d'interrompre un traitement long.
- #link https://keda.sh/docs/2.21/reference/faq/#dont-combine-scaledobject-with-horizontal-pod-autoscaler-hpa — KEDA, FAQ, « Don't combine ScaledObject with Horizontal Pod Autoscaler (HPA) » : ne pas piloter le même workload par un ScaledObject et par un HPA écrit à la main.
- #link https://keda.sh/ — KEDA, page d'accueil : projet « graduated » de la CNCF, avec un catalogue de plus de 70 scalers intégrés.
- #link https://keda.sh/docs/2.21/reference/scaledobject-spec/ — KEDA, « ScaledObject specification » : `pollingInterval` à 30 secondes, `cooldownPeriod` à 300 secondes, `minReplicaCount` à 0 et `maxReplicaCount` à 100 par défaut.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#support-for-metrics-apis — Horizontal Pod Autoscaling, section « Support for metrics APIs » : l'API `external.metrics.k8s.io` doit être servie par un adaptateur.
