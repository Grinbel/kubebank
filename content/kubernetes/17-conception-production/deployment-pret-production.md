---
id: prod-deployment-pret
titre: "On te donne un Deployment qui marche en développement : que lui ajoutes-tu avant la production ?"
niveau: 3
tags: [deployment, production, securite, disponibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une liste ordonnée par risque, pas un inventaire de champs YAML. Il écoute si
chaque ajout répond à une panne précise : un nœud qui tombe, une mise à jour, un conteneur
compromis, un voisin trop gourmand. La réponse qui l'inquiète est « j'augmente le nombre de
réplicas », parce qu'elle ne traite qu'une panne sur six.

## Réponse en 30 secondes

J'ajoute six choses, chacune contre une panne précise. Des requests de CPU et de mémoire et
une limite de mémoire, pour que le scheduler place le Pod en connaissance de cause. Trois
sondes, startup, readiness et liveness, pour qu'un Pod ne reçoive du trafic que lorsqu'il
répond. Plusieurs réplicas répartis sur les zones par une contrainte de répartition, et un
PodDisruptionBudget qui limite les évictions pendant une maintenance. Un arrêt propre, avec
un hook `preStop` et un délai de grâce suffisant. Un contexte de sécurité qui passe le
profil `restricted` : pas de root, pas de capabilities, système de fichiers en lecture
seule. Enfin un ServiceAccount dédié, sans jeton monté si l'application n'appelle pas l'API.

## Comprendre

Dans le laboratoire, `kubectl create deployment` suivi d'une image produit un Deployment
qui fonctionne : un Pod démarre et répond. Ce même Deployment, créé dans un namespace qui
applique le profil de sécurité `restricted`, reste à zéro Pod. Il tourne en root, il garde
toutes ses capabilities et il ne déclare aucun profil seccomp. Le chemin entre ces deux
états est la liste que le jury attend, et chaque ligne se justifie par ce qui casse sans elle.

| Ce que tu ajoutes | Champ | Ce qui casse sans lui |
|---|---|---|
| Requests et limite mémoire | `resources` | le scheduler place le Pod à l'aveugle, et le Pod est le premier évincé quand le nœud manque de mémoire |
| Sondes | `startupProbe`, `readinessProbe`, `livenessProbe` | un Pod reçoit du trafic avant d'être prêt, ou reste bloqué sans être relancé |
| Répartition | `replicas`, `topologySpreadConstraints` | tous les réplicas tombent avec le même nœud ou la même zone |
| Budget d'éviction | PodDisruptionBudget | un drain de nœuds évince tous les réplicas en même temps |
| Arrêt propre | `preStop`, `terminationGracePeriodSeconds` | des requêtes en cours sont coupées à chaque mise à jour |
| Moindre privilège | `securityContext`, ServiceAccount | un conteneur compromis est root et tient un jeton pour l'API |

Les requests sont la quantité de CPU et de mémoire que le scheduler réserve sur un nœud
pour le Pod. Sans requests ni limites, le Pod est de classe de qualité de service
`BestEffort`, la première évincée sous pression. La limite de mémoire fixe le seuil au-delà duquel le noyau
tue le conteneur. La checklist officielle demande une limite de mémoire au moins égale à la
request, et réserve la limite de CPU aux workloads sensibles.

Les trois sondes répondent à trois questions différentes. La startup probe attend la fin
du démarrage et suspend les deux autres jusque-là : ici trente essais espacés de deux
secondes laissent une minute. La readiness probe décide si le Pod figure parmi les
destinations du Service. La liveness probe fait redémarrer le conteneur après trois échecs. Les pièges de chacune sont dans [[pod-probes]].

La contrainte de répartition, `maxSkew: 1` sur la clé `topology.kubernetes.io/zone`,
interdit plus d'un Pod d'écart entre deux zones. Le PodDisruptionBudget, abrégé PDB,
complète cette protection contre les interruptions volontaires : avec `maxUnavailable: 1`,
un drain de nœud ne peut évincer qu'un Pod à la fois.

L'arrêt propre tient à une course. Quand un Pod est supprimé, le kubelet lance l'arrêt du
conteneur au même moment où le control plane retire le Pod des destinations du Service. Le
hook `preStop` de cinq secondes retarde le signal TERM, le temps que les nœuds cessent de
lui envoyer du trafic.

Le contexte de sécurité reprend mot pour mot les exigences du profil `restricted` :
`runAsNonRoot`, `allowPrivilegeEscalation: false`, toutes les capabilities retirées, profil
seccomp `RuntimeDefault`. Le système de fichiers en lecture seule et le jeton non monté ne
sont pas exigés par le profil, ils viennent de la checklist de sécurité des applications.

## Vérifie-le toi-même

Crée un namespace qui applique le profil `restricted`, puis déploie la version naïve.
Prédis ce que deviennent le Deployment et ses Pods.

```bash
kubectl create namespace demo-prod
kubectl label namespace demo-prod pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted
kubectl -n demo-prod create deployment naif --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-prod get deployment naif
```

- `pod-security.kubernetes.io/enforce=restricted` : l'étiquette qui fait refuser tout Pod
  contraire au profil ; `warn=restricted` ajoute un avertissement dès la création du Deployment.
- `-n demo-prod` : le namespace visé.
- `--replicas=3` : trois Pods demandés.
- `--image=...` : agnhost est l'image de test du projet Kubernetes.
- `--` : ce qui suit est la commande du conteneur ; `--http-port=8080` est le port d'écoute
  du serveur `netexec`.

```console
namespace/demo-prod created
namespace/demo-prod labeled
Warning: would violate PodSecurity "restricted:latest": allowPrivilegeEscalation != false (container "agnhost" must set securityContext.allowPrivilegeEscalation=false), unrestricted capabilities (container "agnhost" must set securityContext.capabilities.drop=["ALL"]), runAsNonRoot != true (pod or container "agnhost" must set securityContext.runAsNonRoot=true), seccompProfile (pod or container "agnhost" must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")
deployment.apps/naif created
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
naif   0/3     0            0           10s
```

Le Deployment est accepté et aucun Pod n'existe. Le mode `enforce` ne s'applique qu'aux
Pods : c'est le ReplicaSet qui se voit refuser chaque création. Supprime-le et applique la
version complète.

```bash
kubectl -n demo-prod delete deployment naif
kubectl apply -n demo-prod -f - <<'EOF'
apiVersion: v1
kind: ServiceAccount
metadata:
  name: web
automountServiceAccountToken: false
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  strategy:
    rollingUpdate: {maxSurge: 1, maxUnavailable: 0}
  template:
    metadata:
      labels: {app: web}
    spec:
      serviceAccountName: web
      terminationGracePeriodSeconds: 30
      securityContext:
        runAsNonRoot: true
        runAsUser: 65534
        runAsGroup: 65534
        seccompProfile: {type: RuntimeDefault}
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels: {app: web}
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          command: ["/agnhost", "netexec", "--http-port=8080"]
          ports:
            - {name: http, containerPort: 8080}
          resources:
            requests: {cpu: 50m, memory: 64Mi}
            limits: {memory: 64Mi}
          startupProbe:
            httpGet: {path: /healthz, port: http}
            periodSeconds: 2
            failureThreshold: 30
          readinessProbe:
            httpGet: {path: /healthz, port: http}
            periodSeconds: 5
          livenessProbe:
            httpGet: {path: /healthz, port: http}
            periodSeconds: 10
            failureThreshold: 3
          lifecycle:
            preStop:
              sleep: {seconds: 5}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: ["ALL"]}
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  maxUnavailable: 1
  selector:
    matchLabels: {app: web}
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports:
    - {name: http, port: 80, targetPort: http}
EOF
kubectl -n demo-prod rollout status deployment/web --timeout=90s
```

- `-f -` : lit les quatre manifestes sur l'entrée standard, entre les deux `EOF`.
- `--timeout=90s` : `rollout status` échoue si les trois Pods ne sont pas prêts en 90 secondes.

```console
deployment.apps "naif" deleted from demo-prod namespace
serviceaccount/web created
deployment.apps/web created
poddisruptionbudget.policy/web created
service/web created
Waiting for deployment "web" rollout to finish: 0 of 3 updated replicas are available...
Waiting for deployment "web" rollout to finish: 1 of 3 updated replicas are available...
Waiting for deployment "web" rollout to finish: 2 of 3 updated replicas are available...
deployment "web" successfully rolled out
```

Aucun avertissement cette fois. Regarde où sont les Pods et ce que le budget autorise.

```bash
kubectl -n demo-prod get pods -o 'custom-columns=POD:.metadata.name,NODE:.spec.nodeName,QOS:.status.qosClass'
kubectl -n demo-prod get pdb web
```

- `-o 'custom-columns=...'` : affiche le nom du Pod, son nœud et sa classe de qualité de service.

```console
POD                   NODE               QOS
web-867cc5cf7-2lxvh   kubebank-worker    Burstable
web-867cc5cf7-h7tft   kubebank-worker3   Burstable
web-867cc5cf7-wn4zq   kubebank-worker2   Burstable
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
web    N/A             1                 1                     3s
```

Un Pod par nœud, donc un par zone, et une seule éviction autorisée à la fois. La classe est
`Burstable` et non `Guaranteed`, parce que le CPU n'a pas de limite. Vérifie enfin ce que
voit le processus dans le conteneur.

```bash
kubectl -n demo-prod exec deployment/web -- id
kubectl -n demo-prod exec deployment/web -- touch /essai
kubectl -n demo-prod exec deployment/web -- ls /var/run/secrets/kubernetes.io/serviceaccount
kubectl delete namespace demo-prod
```

- `exec deployment/web --` : exécute la commande qui suit dans un Pod du Deployment.

```console
uid=65534(nobody) gid=65534(nobody) groups=65534(nobody)
touch: /essai: Read-only file system
command terminated with exit code 1
ls: /var/run/secrets/kubernetes.io/serviceaccount: No such file or directory
command terminated with exit code 1
```

## Idée reçue

« Le PodDisruptionBudget protège mon application pendant un déploiement. » Il ne le fait
pas. La documentation précise que les Deployments et les StatefulSets ne sont pas limités
par les PDB pendant leurs mises à jour progressives : ce sont `maxSurge` et
`maxUnavailable` qui règlent ce cas. Le PDB ne s'applique qu'aux évictions demandées par
l'API d'éviction, celles d'un `kubectl drain` ou d'un autoscaler de nœuds, et il ne peut
rien contre la panne brutale d'un nœud. [[sched-pdb]] détaille ces limites.

## Relances probables

- **Pourquoi pas de limite de CPU ?** Une limite de CPU bride le conteneur même quand le
  nœud a du CPU libre, alors qu'un dépassement de mémoire tue le conteneur. La checklist
  officielle rend donc la limite de mémoire systématique et la limite de CPU facultative.
  Le débat complet est dans [[res-limites-cpu]].
- **Readiness et liveness peuvent-elles viser le même chemin ?** Oui pour un service simple
  comme ici. Elles divergent dès que l'application dépend d'un service externe : la
  readiness peut en tenir compte, la liveness jamais, sinon une panne de la dépendance fait
  redémarrer tous les Pods en même temps.
- **Que change `maxUnavailable: 0` dans la stratégie ?** Le Deployment crée un Pod neuf et
  attend qu'il soit prêt avant d'en retirer un ancien, ce que détaille [[wl-rolling-update]].
  Le déroulé complet sous trafic est dans [[prod-zero-interruption]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre ses réglages et dit ce qu'ils ne couvrent pas. Le délai de grâce
de 30 secondes couvre à la fois le hook `preStop` et l'arrêt du processus : un hook de 5
secondes laisse 25 secondes à l'application, et la documentation prend l'exemple d'un hook
de 55 secondes sur 60 pour montrer le conteneur tué avant d'avoir fini. Avec trois
réplicas et `maxUnavailable: 1`, le budget tolère une éviction, mais une zone perdue
consomme déjà ce budget et bloque le drain suivant. Elle signale enfin que
`whenUnsatisfiable: DoNotSchedule` laisse un Pod `Pending` quand une zone est pleine, et
choisit `ScheduleAnyway` si la disponibilité prime sur la répartition.

## Sources

- #link https://kubernetes.io/docs/concepts/security/pod-security-standards/#restricted — Pod Security Standards, section « Restricted » : les champs exigés par le profil, dont `runAsNonRoot`, `allowPrivilegeEscalation`, les capabilities et le profil seccomp.
- #link https://kubernetes.io/docs/concepts/security/pod-security-admission/#workload-resources-and-pod-templates — Pod Security Admission, section « Workload resources and Pod templates » : les modes `audit` et `warn` s'appliquent aux Deployments, le mode `enforce` seulement aux Pods.
- #link https://kubernetes.io/docs/concepts/security/application-security-checklist/ — Application Security Checklist : limite de mémoire au moins égale à la request, limite de CPU pour les workloads sensibles, ServiceAccount dédié, jeton non monté, système de fichiers en lecture seule.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/ — Pod Quality of Service Classes : les critères des classes `Guaranteed`, `Burstable` et `BestEffort`, et l'ordre d'éviction.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/#define-startup-probes — Configure Liveness, Readiness and Startup Probes, section « Protect slow starting containers with startup probes » : la startup probe laisse `failureThreshold * periodSeconds` au démarrage avant que la liveness probe prenne le relais.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/ — Pod Topology Spread Constraints : le sens de `maxSkew`, `topologyKey` et `whenUnsatisfiable`.
- #link https://kubernetes.io/docs/concepts/workloads/pods/disruptions/#pod-disruption-budgets — Disruptions, section « Pod disruption budgets » : un PDB limite les interruptions volontaires passant par l'API d'éviction, et ne limite pas les mises à jour progressives des Deployments.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : le kubelet lance l'arrêt en même temps que le control plane retire le Pod des EndpointSlices.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/ — Container Lifecycle Hooks : le hook `preStop` s'exécute avant le signal TERM, l'action `sleep`, et le délai de grâce qui couvre le hook et l'arrêt.
