---
id: res-hpa-behavior
titre: "Comment empêcher un HPA d'osciller, et sur quelles métriques peut-il s'appuyer ?"
niveau: 3
tags: [hpa, behavior, stabilisation, metriques-custom]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà réglé un HPA en production, au-delà de la cible de CPU.
Il attend le champ `behavior`, la fenêtre de stabilisation et les politiques de vitesse,
puis les types de métriques. La réponse qui inquiète propose de « baisser la cible » pour
tout problème, ou ignore que les métriques custom demandent un composant de plus.

## Réponse en 30 secondes

Un HPA oscille quand sa métrique fluctue autour de la cible : il retire des Pods puis les
recrée. Le champ `behavior` de l'API `autoscaling/v2` règle séparément la montée et la
descente. Dans chaque sens, la fenêtre de stabilisation fait retenir la recommandation la
plus prudente des dernières secondes, et des politiques plafonnent le changement en nombre
de Pods ou en pourcentage par période. Par défaut la montée est immédiate et la descente
attend cinq minutes. Une tolérance, 10 % par défaut, ignore les petits écarts. Côté
métriques, le HPA lit trois API : celle des ressources pour le CPU et la mémoire, celle
des métriques custom pour des mesures liées aux Pods ou à un objet, et celle des métriques
externes pour une file d'attente ou un service hors du cluster.

## Comprendre

Dans le laboratoire, le même Deployment `web` reçoit la même charge que dans [[res-hpa]],
et monte de la même façon, à 4 ou 5 Pods selon l'instant des mesures. Seule la section
`behavior.scaleDown` change : une fenêtre de 60 secondes et une politique d'un Pod par 30 secondes. Le tableau compare les
deux descentes relevées.

| Après l'arrêt de la charge | Réglage par défaut | Fenêtre 60 s, 1 Pod par 30 s |
|---|---|---|
| Premier Pod retiré | après 5 min 30 s environ | après 1 min 15 s environ |
| Forme de la descente | 4, puis 2, puis 1 dans la même minute | 4, 3, 2, 1, un Pod toutes les 30 secondes |
| Retour à 1 Pod | après 5 min 30 s environ | après 2 min 15 s environ |

La **fenêtre de stabilisation** est une mémoire. À chaque tour de boucle, le contrôleur
calcule une recommandation et la range. Pour une descente, il applique la plus haute des
recommandations de la fenêtre, ce qui revient à attendre que la charge soit restée basse
pendant toute cette durée. Une fenêtre longue protège d'un creux passager. Une fenêtre
courte libère les ressources plus vite. La montée a aussi sa fenêtre, nulle par défaut :
le HPA ajoute des Pods dès que la mesure le demande.

Les politiques limitent la vitesse. Chacune dit combien de Pods, ou quel pourcentage des
Pods actuels, peuvent être ajoutés ou retirés par période. Quand plusieurs politiques
coexistent, `selectPolicy` choisit entre la plus permissive, `Max`, qui est le défaut, et
la plus restrictive, `Min`. La valeur `Disabled` interdit tout changement dans ce sens.
Les réglages par défaut tiennent en deux lignes : en descente, une fenêtre de 300 secondes
puis jusqu'à 100 % des Pods par 15 secondes ; en montée, aucune fenêtre et le plus grand
de 4 Pods ou 100 % par 15 secondes.

L'oscillation a souvent une cause en amont du HPA. Des Pods lents à démarrer consomment
beaucoup de CPU pendant leur initialisation, ce qui gonfle la moyenne et provoque une
montée de trop. Le contrôleur écarte pour cette raison les mesures de CPU des Pods qui ne
sont pas encore prêts, d'où l'importance d'une sonde de disponibilité honnête.

Le CPU n'est pas toujours le bon signal. Le champ `metrics` accepte plusieurs entrées, et
le HPA retient le plus grand nombre de réplicas proposé. Le schéma montre d'où vient
chaque type.

```diagram
type: blocks
caption: Le HPA interroge trois API de métriques. Seule la première est servie par metrics-server, les deux autres demandent un adaptateur relié à ta supervision.
nodes:
  - {id: hpa, label: contrôleur HPA, sub: "retient le maximum", at: [1, 2], style: accent}
  - {id: res, label: metrics.k8s.io, sub: "type Resource", at: [2, 1]}
  - {id: cus, label: custom.metrics.k8s.io, sub: "types Pods et Object", at: [2, 2]}
  - {id: ext, label: external.metrics.k8s.io, sub: "type External", at: [2, 3]}
  - {id: ms, label: metrics-server, sub: "CPU, mémoire", at: [3, 1]}
  - {id: ad1, label: adaptateur, sub: "requêtes par seconde", at: [3, 2], style: ext}
  - {id: ad2, label: adaptateur, sub: "longueur d'une file", at: [3, 3], style: ext}
edges:
  - hpa -> res
  - hpa -> cus
  - hpa -> ext
  - res -> ms
  - cus -> ad1
  - ext -> ad2
```

Une métrique de type `Pods` est une moyenne par Pod, par exemple des requêtes par seconde.
Une métrique `Object` décrit un autre objet du namespace, comme un Ingress. Une métrique
`External` n'a aucun lien avec un objet du cluster : la longueur d'une file gérée par un
service de cloud. Ces deux API ne sont pas fournies par Kubernetes. Un adaptateur, livré
par ta solution de supervision, les sert en traduisant les requêtes du HPA.

## Vérifie-le toi-même

Crée le Deployment, son Service et un HPA dont seule la descente est réglée.

```bash
kubectl create namespace demo-res-behavior
kubectl apply -n demo-res-behavior -f - <<'EOF'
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
---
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
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 60
      policies:
      - type: Pods
        value: 1
        periodSeconds: 30
EOF
kubectl -n demo-res-behavior rollout status deployment/web
```

- `-n demo-res-behavior` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `rollout status` : attend que le Pod du Deployment soit disponible.

Attends une minute que les premières mesures arrivent, puis lance la même charge que dans
[[res-hpa]] et laisse-la tourner deux minutes.

```bash
sleep 60
kubectl apply -n demo-res-behavior -f - <<'EOF'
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
sleep 120
kubectl -n demo-res-behavior get hpa web
```

- `sleep 60` : laisse à metrics-server la minute qu'il lui faut pour mesurer le Pod.
- `sleep 120` : laisse tourner la charge deux minutes.
- `get hpa web` : affiche la mesure, la cible et le nombre de réplicas, ici deux minutes
  après le lancement de la charge.

```console
NAME   REFERENCE        TARGETS        MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: 33%/50%   1         6         5          3m
```

Le Deployment est monté à 5 Pods, en passant par 3, alors que la même charge s'arrête à 4
dans [[res-hpa]] : le nombre dépend de l'instant des mesures. Comme la charge répartie sur
5 Pods reste sous la cible, la fenêtre de 60 secondes le ramènera à 4 peu après. Arrête la
charge. Prédis à quel moment le premier Pod sera retiré et à quel rythme les suivants partiront, puis
observe pendant trois minutes.

```bash
kubectl -n demo-res-behavior delete pod charge
kubectl -n demo-res-behavior get hpa web --watch
```

- `--watch` : garde la commande ouverte et affiche une ligne à chaque changement.
  Interromps-la avec Ctrl+C après trois minutes ; rien ne s'affiche à l'arrêt.

```console
NAME   REFERENCE        TARGETS        MINPODS   MAXPODS   REPLICAS   AGE
web    Deployment/web   cpu: 45%/50%   1         6         4          3m31s
web    Deployment/web   cpu: 30%/50%   1         6         4          3m45s
web    Deployment/web   cpu: 1%/50%    1         6         4          4m
web    Deployment/web   cpu: 1%/50%    1         6         4          4m30s
web    Deployment/web   cpu: 1%/50%    1         6         3          4m45s
web    Deployment/web   cpu: 1%/50%    1         6         3          5m
web    Deployment/web   cpu: 1%/50%    1         6         2          5m15s
web    Deployment/web   cpu: 1%/50%    1         6         2          5m30s
web    Deployment/web   cpu: 1%/50%    1         6         1          5m45s
```

Le passage de 5 à 4 Pods a eu lieu avant le début de cette observation. À 3 min 45 s, la
mesure de 30 % donne déjà une recommandation de 3 Pods, 4 × 30 ÷ 50 arrondi au-dessus. Le
premier Pod part à 4 min 45 s, au premier tour où la recommandation de 4 calculée à
3 min 31 s est sortie de la fenêtre de soixante secondes. Les suivants partent à
5 min 15 s et 5 min 45 s : c'est la politique d'un Pod par trente secondes. La description
de l'objet montre le réglage complet, y compris ce que tu n'as pas écrit.

```bash
kubectl -n demo-res-behavior describe hpa web
```

- `describe hpa web` : affiche le comportement effectif du HPA et ses événements.

```console
Behavior:
  Scale Up:
    Stabilization Window: 0 seconds
    Select Policy: Max
    Policies:
      - Type: Pods     Value: 4    Period: 15 seconds
      - Type: Percent  Value: 100  Period: 15 seconds
  Scale Down:
    Stabilization Window: 60 seconds
    Select Policy: Max
    Policies:
      - Type: Pods  Value: 1  Period: 30 seconds
Events:
  Type     Reason                        Age                    From                       Message
  ----     ------                        ----                   ----                       -------
  Normal   SuccessfulRescale             5m21s                  horizontal-pod-autoscaler  New size: 3; reason: cpu resource utilization (percentage of request) above target
  Normal   SuccessfulRescale             5m6s                   horizontal-pod-autoscaler  New size: 5; reason: cpu resource utilization (percentage of request) above target
  Normal   SuccessfulRescale             3m51s                  horizontal-pod-autoscaler  New size: 4; reason: All metrics below target
  Normal   SuccessfulRescale             2m21s                  horizontal-pod-autoscaler  New size: 3; reason: All metrics below target
  Normal   SuccessfulRescale             111s                   horizontal-pod-autoscaler  New size: 2; reason: All metrics below target
  Normal   SuccessfulRescale             81s                    horizontal-pod-autoscaler  New size: 1; reason: All metrics below target
```

La section `Scale Up`, que le manifeste ne contenait pas, a reçu les valeurs par défaut.
Les événements montrent toute l'histoire : montée à 3 puis 5, retour à 4 une fois la
fenêtre écoulée, puis trois retraits espacés de trente secondes. Les avertissements de
démarrage, faute de mesure, sont retirés de cette sortie. Supprime le namespace.

```bash
kubectl delete namespace demo-res-behavior
```

- `delete namespace` : supprime le namespace et tout ce qu'il contient.

```console
namespace "demo-res-behavior" deleted
```

## Idée reçue

« Pour calmer un HPA, il suffit d'allonger la période entre deux évaluations. » La
période de la boucle est un réglage du `kube-controller-manager`, commun à tous les HPA du
cluster, et tu n'y as pas accès sur une offre managée. Le bon levier est par objet : la
fenêtre de stabilisation et les politiques de `behavior`, et le champ `tolerance`, stable
depuis la version 1.37, qui fixe pour un HPA donné l'écart en dessous duquel il ne bouge
pas.

## Relances probables

- **Comment interdire toute descente automatique ?** Avec `selectPolicy: Disabled` dans
  `behavior.scaleDown`. Le HPA continue de monter, et la réduction devient une décision
  humaine.
- **Que se passe-t-il si une des métriques est indisponible ?** Si les métriques restantes
  proposent une descente, le HPA ne fait rien. Si elles proposent une montée, il monte.
  Une panne de supervision ne peut donc pas réduire le service.
- **Comment descendre à zéro Pod ?** Avec `minReplicas: 0`, permis seulement quand le HPA
  suit une métrique `Object` ou `External`, puisque le CPU de zéro Pod ne se mesure pas.
  Le sujet est traité dans [[res-keda]].
- **Pourquoi monter vite et descendre lentement ?** Parce que les deux erreurs ne coûtent
  pas la même chose : trop de Pods coûte de l'argent pendant quelques minutes, trop peu
  de Pods coûte des requêtes en erreur.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#configurable-scaling-behavior — Horizontal Pod Autoscaling, section « Configurable scaling behavior » : les sous-sections `scaleUp` et `scaleDown` du champ `behavior`.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#stabilization-window — même page, section « Stabilization window » : pour une descente, le contrôleur retient la plus haute recommandation de la fenêtre.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#scaling-policies — même page, section « Scaling policies » : politiques en Pods ou en pourcentage, `periodSeconds` et `selectPolicy`.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#default-behavior — même page, section « Default behavior » : fenêtre de 300 secondes en descente, aucune en montée, 4 Pods ou 100 % par 15 secondes.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#tolerance — même page, section « Tolerance » : le champ `tolerance` par HPA, et la tolérance globale de 10 %.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#algorithm-details — même page, section « Algorithm details » : les Pods non prêts sont écartés du calcul du CPU ; plusieurs métriques donnent le plus grand nombre de réplicas ; une métrique manquante bloque la descente mais pas la montée.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/#support-for-metrics-apis — même page, section « Support for metrics APIs » : les trois API de métriques et les adaptateurs qui servent les deux dernières.
- #link https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale-walkthrough/#autoscaling-on-multiple-metrics-and-custom-metrics — HorizontalPodAutoscaler Walkthrough, section « Autoscaling on multiple metrics and custom metrics » : les types `Pods`, `Object` et `External`, avec un exemple de chacun.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `HPAConfigurableTolerance` est stable depuis la version 1.37.
