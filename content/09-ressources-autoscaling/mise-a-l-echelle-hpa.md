---
id: res-hpa
titre: "Comment fonctionne le HorizontalPodAutoscaler ?"
niveau: 2
tags: [hpa, autoscaling, metrics-server, requests]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais la boucle, pas seulement le mot : d'où viennent les
mesures, quelle formule donne le nombre de réplicas, et pourquoi la descente est lente.
La réponse qui inquiète est « il ajoute des Pods quand le CPU dépasse 50 % », sans dire
50 % de quoi.

## Réponse en 30 secondes

Le HorizontalPodAutoscaler est un contrôleur du control plane qui règle le nombre de
réplicas d'un Deployment ou d'un StatefulSet. Toutes les quinze secondes, il lit la
consommation des Pods dans l'API de métriques, alimentée par metrics-server, et la compare
à une cible. Pour le CPU, la cible est un pourcentage de la request des conteneurs, pas
de la limit. Le nombre voulu est le nombre actuel multiplié par le rapport entre la mesure
et la cible, arrondi vers le haut, puis borné entre `minReplicas` et `maxReplicas`. Il
monte tout de suite et descend prudemment : il applique la plus haute recommandation des
cinq dernières minutes. Sans request sur les conteneurs, ou sans metrics-server, il ne
peut rien calculer.

## Comprendre

Dans le laboratoire, le Deployment `web` démarre avec un Pod dont le conteneur demande
`100m` de CPU. Un HPA vise 50 % d'utilisation, entre 1 et 6 réplicas. Un Pod `charge`
envoie alors des requêtes qui coûtent du calcul. En moins d'une minute, le Deployment passe
de 1 à 4 Pods, et il y reste. Quand la charge s'arrête, il garde ses 4 Pods pendant
cinq minutes avant de revenir à 1.

```diagram
type: blocks
caption: Le HPA lit la consommation dans l'API de métriques et écrit le nombre de réplicas dans la sous-ressource scale du Deployment.
nodes:
  - {id: hpa, label: contrôleur HPA, sub: "toutes les 15 s", at: [1, 1], style: accent}
  - {id: ms, label: metrics-server, sub: "API metrics.k8s.io", at: [2, 1]}
  - {id: kubelet, label: kubelet, sub: "mesure les conteneurs", at: [3, 1]}
  - {id: dep, label: Deployment web, sub: "sous-ressource scale", at: [1, 2]}
  - {id: pods, label: Pods web, sub: "request 100m chacun", at: [3, 2]}
edges:
  - hpa -> ms: CPU des Pods
  - ms -> kubelet: collecte
  - hpa => dep: replicas
  - dep -> pods: crée, supprime
  - kubelet -- pods
```

Le contrôleur HPA tourne dans le `kube-controller-manager`. Il ne mesure rien lui-même.
Il interroge l'API `metrics.k8s.io`, servie par metrics-server, un module complémentaire
qui collecte auprès du kubelet de chaque nœud le CPU et la mémoire consommés par les
conteneurs. Il convertit ensuite la consommation de chaque Pod en pourcentage de sa
request : un Pod qui consomme `96m` pour une request de `100m` est à 96 %.

La formule tient en une ligne : réplicas voulus = arrondi supérieur de (réplicas actuels ×
mesure ÷ cible). Avec 1 Pod à 168 % pour une cible de 50 %, le calcul donne 3,36, donc 4.
Au tour suivant, la mesure affichée vaut encore 99 % : le statut montre la moyenne brute,
sans les trois Pods neufs qui ne sont pas encore prêts. Pour décider, le contrôleur compte
ces Pods comme s'ils consommaient 0 %, pour ne pas surréagir. La moyenne recalculée
tombe alors sous la cible, ce qui inverserait le sens du changement, et dans ce cas le
contrôleur ne fait rien. Avec 4 Pods autour de 40 %, le calcul donne 3,2, arrondi à 4 :
le système est stable. Un écart de moins de 10 % autour de
la cible est de toute façon ignoré, c'est la tolérance.

La descente obéit à une règle de plus. À chaque tour, le contrôleur garde en mémoire sa
recommandation, et pour réduire il applique la plus haute de celles des cinq dernières
minutes. Cette fenêtre de stabilisation évite de supprimer des Pods qu'il faudrait
recréer une minute plus tard. C'est elle qui explique les cinq minutes d'attente du
laboratoire, alors que la mesure était retombée à 1 % en moins d'une minute.

Deux conditions sont nécessaires. Chaque conteneur visé doit déclarer une request de CPU,
sinon le pourcentage n'a pas de dénominateur et le HPA n'agit pas. L'API de métriques doit
répondre, sinon la colonne `TARGETS` affiche `<unknown>`.

## Vérifie-le toi-même

Crée le Deployment et son Service. Le serveur `netexec` exécute une commande à la demande,
ce qui permettra de lui faire consommer du CPU.

```bash
kubectl create namespace demo-res-hpa
kubectl apply -n demo-res-hpa -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: agnhost
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        resources:
          requests: {cpu: 100m, memory: 64Mi}
          limits: {cpu: 500m, memory: 128Mi}
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
  - port: 80
    targetPort: 8080
EOF
kubectl -n demo-res-hpa rollout status deployment/web
```

- `-n demo-res-hpa` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `rollout status` : attend que le Pod du Deployment soit disponible.

Crée le HPA, lis-le tout de suite, puis relis-le une minute plus tard.

```bash
kubectl apply -n demo-res-hpa -f - <<'EOF'
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: web
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: web
  minReplicas: 1
  maxReplicas: 6
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization
        averageUtilization: 50
EOF
kubectl -n demo-res-hpa get hpa web
```

- `get hpa web` : affiche la mesure courante, la cible, les bornes et le nombre de réplicas.

```console
NAME   REFERENCE        TARGETS              MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: <unknown>/50%   1         6         1          0s
```

```console
NAME   REFERENCE        TARGETS       MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: 1%/50%   1         6         1          60s
```

Le premier affichage dit `<unknown>` parce que metrics-server n'a pas encore de mesure
pour ce Pod. Lance maintenant la charge : un Pod qui appelle le Service environ quatre
fois par seconde, chaque appel faisant calculer une empreinte SHA-256 de 8 Mo au serveur.
Prédis le nombre de réplicas final, sachant que cette charge coûte environ `180m` de CPU
au total.

```bash
kubectl apply -n demo-res-hpa -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: charge
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c"]
    args:
    - while true; do wget -q -O /dev/null "http://web/shell?cmd=dd%20if=/dev/zero%20bs=1M%20count=8%20|%20sha256sum"; sleep 0.2; done
    resources:
      requests: {cpu: 50m, memory: 16Mi}
      limits: {cpu: 200m, memory: 64Mi}
EOF
kubectl -n demo-res-hpa get hpa web --watch
```

- `--watch` : garde la commande ouverte et affiche une ligne à chaque changement de l'objet.
  Interromps-la avec Ctrl+C après trois minutes ; rien ne s'affiche à l'arrêt.

```console
NAME   REFERENCE        TARGETS       MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: 1%/50%   1         6         1          60s
web    Deployment/web   cpu: 11%/50%   1         6         1          75s
web    Deployment/web   cpu: 168%/50%   1         6         1          90s
web    Deployment/web   cpu: 168%/50%   1         6         4          105s
web    Deployment/web   cpu: 99%/50%    1         6         4          2m
web    Deployment/web   cpu: 39%/50%    1         6         4          2m15s
web    Deployment/web   cpu: 42%/50%    1         6         4          2m30s
web    Deployment/web   cpu: 38%/50%    1         6         4          2m45s
web    Deployment/web   cpu: 47%/50%    1         6         4          3m
web    Deployment/web   cpu: 39%/50%    1         6         4          3m15s
web    Deployment/web   cpu: 49%/50%    1         6         4          3m30s
web    Deployment/web   cpu: 43%/50%    1         6         4          3m45s
web    Deployment/web   cpu: 45%/50%    1         6         4          4m
```

Une ligne toutes les quinze secondes : c'est la période de la boucle. Les lignes à 168 %
puis à 99 % rejouent le calcul de la section précédente : 4 Pods, puis aucun changement.
Les `180m` de charge répartis sur 4 Pods donnent environ 45 % chacun.

Le chemin dépend de l'instant où tombent les mesures, et tu n'obtiendras pas toujours 4.
Dans [[res-hpa-behavior]], la même charge sur le même Deployment l'a fait passer par 3
puis par 5 Pods. Les événements de l'objet donnent la raison de chaque décision.

```bash
kubectl -n demo-res-hpa describe hpa web
```

- `describe hpa web` : affiche les conditions du HPA et ses événements.

```console
Conditions:
  Type            Status  Reason               Message
  ----            ------  ------               -------
  AbleToScale     True    ReadyForNewScale    recommended size matches current size
  ScalingActive   True    ValidMetricFound    the HPA was able to successfully calculate a replica count from cpu resource utilization (percentage of request)
  ScalingLimited  False   DesiredWithinRange  the desired count is within the acceptable range
  ScaledToZero    False   NotScaledToZero     the HPA controller did not scale the workload to zero
Events:
  Type     Reason                        Age                 From                       Message
  ----     ------                        ----                ----                       -------
  Warning  FailedGetResourceMetric       3m45s (x2 over 4m)  horizontal-pod-autoscaler  failed to get cpu utilization: unable to get metrics for resource cpu: no metrics returned from resource metrics API
  Normal   SuccessfulRescale             2m30s               horizontal-pod-autoscaler  New size: 4; reason: cpu resource utilization (percentage of request) above target
```

La sortie est raccourcie aux conditions et à deux des événements. Les mots « percentage
of request » confirment le dénominateur. La condition `ScaledToZero` date de la version
1.37 et sert au passage à zéro Pod, traité dans [[res-keda]]. Arrête la charge et observe
de nouveau, cette fois pendant sept minutes, puis interromps la commande avec Ctrl+C.

```bash
kubectl -n demo-res-hpa delete pod charge
kubectl -n demo-res-hpa get hpa web --watch
```

- `delete pod charge` : supprime le générateur de requêtes.

```console
NAME   REFERENCE        TARGETS        MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: 42%/50%   1         6         4          4m32s
web    Deployment/web   cpu: 40%/50%   1         6         4          4m45s
web    Deployment/web   cpu: 24%/50%   1         6         4          5m
web    Deployment/web   cpu: 1%/50%    1         6         4          5m15s
web    Deployment/web   cpu: 1%/50%    1         6         4          9m45s
web    Deployment/web   cpu: 1%/50%    1         6         2          10m
web    Deployment/web   cpu: 1%/50%    1         6         1          10m
```

La mesure tombe à 1 % en quarante-cinq secondes, mais le Deployment garde 4 réplicas
jusqu'à 9 min 45 s : la recommandation de 4 calculée à 4 min 45 s, avec 40 %, reste la
plus haute de la fenêtre pendant cinq minutes. Le passage par 2 vient de la recommandation
calculée à 5 min, quand la mesure valait encore 24 % : 4 × 24 ÷ 50 donne 1,92, donc 2.
Supprime le namespace.

```bash
kubectl delete namespace demo-res-hpa
```

- `delete namespace` : supprime le namespace, le Deployment, le Service et le HPA.

```console
namespace "demo-res-hpa" deleted
```

## Idée reçue

« Une cible de 80 % veut dire que le HPA ajoute des Pods quand ils atteignent 80 % de
leur limite. » Le pourcentage se calcule par rapport à la request. Un conteneur qui
demande `100m` avec une limit de `500m` peut afficher 300 % d'utilisation. Conséquence
pratique : une request sous-évaluée fait monter le HPA trop tôt, et une request
surévaluée l'empêche de réagir alors que l'application sature déjà.

## Relances probables

- **Que se passe-t-il si metrics-server tombe ?** Le HPA ne peut plus calculer. Il émet
  l'événement `FailedGetResourceMetric`, visible plus haut au démarrage, sa condition
  `ScalingActive` devient fausse et le nombre de réplicas reste où il est.
- **Faut-il garder `replicas` dans le manifeste du Deployment ?** Non. Chaque
  `kubectl apply` du manifeste remettrait le nombre de réplicas à la valeur écrite, contre
  la décision du HPA. La documentation recommande de retirer le champ.
- **Comment éviter que le nombre de Pods fasse le yo-yo ?** Avec la section `behavior`,
  qui règle la fenêtre de stabilisation et la vitesse dans chaque sens. C'est le sujet de
  [[res-hpa-behavior]].
- **Peut-on se baser sur autre chose que le CPU ?** Oui : la mémoire, une métrique custom
  exposée par l'application, ou une métrique externe comme la longueur d'une file. Les
  deux dernières demandent un adaptateur de métriques, voir [[res-keda]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#how-does-a-horizontalpodautoscaler-work — Horizontal Pod Autoscaling, section « How does a HorizontalPodAutoscaler work? » : la boucle de quinze secondes, la lecture de l'API de métriques et l'utilisation calculée en pourcentage de la request.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#algorithm-details — même page, section « Algorithm details » : la formule, la tolérance de 10 %, les Pods non prêts comptés à 0 % lors d'une montée et la fenêtre de cinq minutes pour la descente.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#support-for-metrics-apis — même page, section « Support for metrics APIs » : les API `metrics.k8s.io`, `custom.metrics.k8s.io` et `external.metrics.k8s.io`, et le rôle de metrics-server.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#migrating-deployments-and-statefulsets-to-horizontal-autoscaling — même page, section « Migrating Deployments and StatefulSets to horizontal autoscaling » : retirer `spec.replicas` du manifeste.
- #link https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/ — Resource metrics pipeline : le trajet des mesures, du kubelet à metrics-server puis à l'API de métriques.
- #link https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale-walkthrough/ — HorizontalPodAutoscaler Walkthrough : l'exemple officiel, avec un générateur de charge et la lecture de `kubectl get hpa`.
