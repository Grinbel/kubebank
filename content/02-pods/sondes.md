---
id: pod-probes
titre: "Liveness, readiness, startup : à quoi sert chaque sonde, et quels sont les pièges ?"
niveau: 2
tags: [pod, probes, readiness, liveness]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre que les trois sondes n'ont pas la même conséquence : l'une retire
du trafic, les deux autres tuent le conteneur. La réponse qui l'inquiète est « on met la
même URL partout », parce qu'elle mène droit aux redémarrages en chaîne en production.

## Réponse en 30 secondes

Les trois sondes sont des tests que le kubelet exécute sur un conteneur, et elles
répondent à trois questions différentes. La startup probe demande si l'application a fini
de démarrer : tant qu'elle n'a pas réussi, les deux autres sont suspendues, et si elle
échoue trop longtemps le conteneur est tué. La liveness probe demande si le processus est
bloqué sans espoir : des échecs répétés tuent le conteneur, qui redémarre. La readiness
probe demande si le conteneur peut recevoir du trafic maintenant : un échec retire le Pod
des Services, sans rien redémarrer. Le piège principal est une liveness trop sensible ou
qui teste une dépendance externe : elle transforme une lenteur passagère en redémarrages
en chaîne.

## Comprendre

Dans le laboratoire, le Pod `sonde`, un groupe de conteneurs qui en compte ici un seul,
porte deux sondes qui lisent chacune un fichier. Un Service, l'adresse stable qui répartit
le trafic entre les Pods d'une application, est placé devant lui. Quand tu supprimes
`/tmp/pret`, le Pod passe à `0/1` dans la colonne `READY`, son adresse est marquée non
prête dans le Service, et le compteur `RESTARTS` reste à 0. Quand tu
supprimes `/tmp/vivant`, le conteneur est tué et relancé, et `RESTARTS` passe à 1. Le
même genre de test produit donc deux effets opposés selon le champ où tu l'écris.

Une sonde est un diagnostic que le kubelet, l'agent qui fait tourner les Pods sur chaque
nœud, lance à intervalle régulier. Il existe
quatre façons de le faire : exécuter une commande dans le conteneur (`exec`), envoyer une
requête HTTP (`httpGet`), ouvrir une connexion TCP (`tcpSocket`) ou appeler le service de
santé gRPC (`grpc`). Ce que le kubelet fait du résultat dépend du type de sonde. Quand il tue un conteneur, la
suite dépend de la `restartPolicy` du Pod, la règle qui dit s'il faut relancer un
conteneur terminé : par défaut, il est relancé.

| Sonde | Question posée | Si elle échoue | Quand elle tourne |
|---|---|---|---|
| `startupProbe` | L'application a-t-elle fini de démarrer ? | conteneur tué, puis `restartPolicy` | au démarrage seulement, jusqu'au premier succès |
| `livenessProbe` | Le processus est-il bloqué pour de bon ? | conteneur tué, puis `restartPolicy` | toute la vie du conteneur |
| `readinessProbe` | Peut-il recevoir du trafic maintenant ? | Pod retiré des Services, aucun redémarrage | toute la vie du conteneur |

```diagram
type: sequence
caption: Tant que la startup probe n'a pas réussi, le kubelet n'exécute ni la liveness ni la readiness. Ensuite les deux tournent en parallèle, avec des conséquences différentes.
actors: [kubelet, conteneur, kube-apiserver]
steps:
  - "kubelet -> conteneur: startup probe : échec"
  - "note kubelet: liveness et readiness suspendues"
  - "kubelet -> conteneur: startup probe : succès"
  - "== l'application a démarré =="
  - "kubelet -> conteneur: readiness probe : succès"
  - "kubelet -> kube-apiserver: condition Ready = True"
  - "note kube-apiserver: l'adresse du Pod entre dans le Service"
  - "kubelet -> conteneur: liveness probe : 3 échecs de suite"
  - "kubelet => conteneur: tue le conteneur, puis le relance"
```

Quatre réglages décident de la sensibilité d'une sonde, et leurs valeurs par défaut se
lisent dans le laboratoire. `periodSeconds` vaut 10 : un test toutes les dix secondes.
`timeoutSeconds` vaut 1 : une réponse plus lente qu'une seconde compte comme un échec.
`failureThreshold` vaut 3 : il faut trois échecs de suite pour agir. `successThreshold`
vaut 1. Par défaut, une liveness tue donc un conteneur après environ trente secondes sans
réponse correcte.

Le premier piège découle de ces chiffres. Une application qui met quarante secondes à
démarrer est tuée par sa liveness avant d'avoir répondu une seule fois, puis relancée, et
ainsi de suite. Allonger le délai de la liveness règle le démarrage mais retarde ensuite
la détection d'un vrai blocage. La startup probe sépare les deux besoins : tu lui donnes
un `failureThreshold` élevé pour couvrir le pire démarrage, et la liveness garde un
réglage serré puisqu'elle ne commence qu'après.

Le deuxième piège est une liveness qui teste une dépendance, par exemple la base de
données. Quand la base ralentit, tous les Pods échouent à leur liveness en même temps et
redémarrent ensemble, ce qui ajoute une panne à une lenteur. Une dépendance indisponible
relève de la readiness : le Pod sort du Service, attend, et revient seul. La liveness ne
doit tester que ce qu'un redémarrage peut réparer.

Le troisième piège est de croire la readiness réservée au démarrage. Elle tourne pendant
toute la vie du conteneur, et un Pod peut sortir du Service et y revenir plusieurs fois.

## Vérifie-le toi-même

Le Pod crée deux fichiers puis lance un serveur HTTP. La readiness lit le premier
fichier, la liveness le second, toutes les deux secondes. Prédis l'effet de chaque
suppression sur les colonnes `READY` et `RESTARTS`.

```bash
kubectl create namespace demo-pod-sondes
kubectl apply -n demo-pod-sondes -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sonde
  labels:
    app: sonde
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "touch /tmp/pret /tmp/vivant; exec /agnhost netexec --http-port=8080"]
    readinessProbe:
      exec:
        command: ["cat", "/tmp/pret"]
      periodSeconds: 2
    livenessProbe:
      exec:
        command: ["cat", "/tmp/vivant"]
      periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: sonde
spec:
  selector:
    app: sonde
  ports:
  - port: 80
    targetPort: 8080
EOF
kubectl -n demo-pod-sondes wait --for=condition=Ready pod/sonde --timeout=60s
kubectl -n demo-pod-sondes get pod sonde -o jsonpath='{.spec.containers[0].readinessProbe}{"\n"}'
```

- `-n demo-pod-sondes` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : abandonne
  après une minute.
- `-o jsonpath='...'` : n'affiche que la readiness probe telle que l'API l'a enregistrée,
  avec les valeurs par défaut ajoutées.

```console
pod/sonde condition met
{"exec":{"command":["cat","/tmp/pret"]},"failureThreshold":3,"periodSeconds":2,"successThreshold":1,"timeoutSeconds":1}
```

Le manifeste ne fixait que `periodSeconds` : les trois autres valeurs sont les défauts.
Fais échouer la readiness, attends huit secondes, puis regarde le Pod et son Service.

```bash
kubectl -n demo-pod-sondes exec sonde -- rm /tmp/pret
sleep 8
kubectl -n demo-pod-sondes get pod sonde
kubectl -n demo-pod-sondes get endpointslices -l kubernetes.io/service-name=sonde \
  -o 'custom-columns=ADDRESS:.endpoints[0].addresses[0],READY:.endpoints[0].conditions.ready'
```

- `--` : ce qui suit est la commande exécutée dans le conteneur.
- `-l kubernetes.io/service-name=sonde` : ne garde que les EndpointSlices du Service
  `sonde`, c'est-à-dire la liste des adresses vers lesquelles il envoie le trafic.
- `-o 'custom-columns=...'` : affiche l'adresse du Pod et sa condition `ready`.

```console
NAME    READY   STATUS    RESTARTS   AGE
sonde   0/1     Running   0          9s
ADDRESS       READY
10.244.2.57   false
```

Le Pod est toujours `Running`, il n'a pas redémarré, mais le Service ne lui envoie plus
rien. Rétablis la readiness et fais maintenant échouer la liveness.

```bash
kubectl -n demo-pod-sondes exec sonde -- touch /tmp/pret
kubectl -n demo-pod-sondes exec sonde -- rm /tmp/vivant
sleep 10
kubectl -n demo-pod-sondes get pod sonde
kubectl -n demo-pod-sondes get events --sort-by=.metadata.resourceVersion \
  -o custom-columns=REASON:.reason,MESSAGE:.message
```

- `--sort-by=.metadata.resourceVersion` : trie les événements dans l'ordre où l'API les a
  enregistrés.
- `-o custom-columns=...` : garde la raison et le message de chaque événement.

```console
NAME    READY   STATUS    RESTARTS     AGE
sonde   1/1     Running   1 (5s ago)   19s
REASON      MESSAGE
Scheduled   Successfully assigned demo-pod-sondes/sonde to kubebank-worker
Unhealthy   Readiness probe failed: cat: can't open '/tmp/pret': No such file or directory
Unhealthy   Liveness probe failed: cat: can't open '/tmp/vivant': No such file or directory
Killing     Container app failed liveness probe, will be restarted
Unhealthy   Readiness probe errored and resulted in unknown state: rpc error: code = Unknown desc = failed to exec in container: container is in CONTAINER_EXITED state
Pulled      Container image "registry.k8s.io/e2e-test-images/agnhost:2.53" already present on machine and can be accessed by the pod
Created     Container created
Started     Container started
```

L'événement `Killing` est la conséquence de la liveness, et le nouveau conteneur recrée
les deux fichiers en démarrant. La ligne `unknown state` n'apparaît pas à chaque essai,
selon que la readiness tombe ou non pendant le remplacement du conteneur. Elle montre le
troisième résultat possible d'une sonde : le test n'a pas pu s'exécuter, donc le kubelet
n'en tire aucune conclusion. Passe au piège du démarrage lent. Les deux Pods suivants
attendent vingt secondes avant d'écouter ; seul le second a une startup probe.

```bash
kubectl apply -n demo-pod-sondes -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: lent
spec:
  terminationGracePeriodSeconds: 1
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "sleep 20; exec /agnhost netexec --http-port=8080"]
    livenessProbe:
      httpGet:
        path: /hostname
        port: 8080
      periodSeconds: 5
      failureThreshold: 2
---
apiVersion: v1
kind: Pod
metadata:
  name: lent-startup
spec:
  terminationGracePeriodSeconds: 1
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "sleep 20; exec /agnhost netexec --http-port=8080"]
    startupProbe:
      httpGet:
        path: /hostname
        port: 8080
      periodSeconds: 2
      failureThreshold: 30
    livenessProbe:
      httpGet:
        path: /hostname
        port: 8080
      periodSeconds: 5
      failureThreshold: 2
EOF
sleep 60
kubectl -n demo-pod-sondes get pods lent lent-startup
```

Le champ `terminationGracePeriodSeconds: 1` abrège l'arrêt du conteneur tué, pour que la
boucle se voie en une minute. La startup probe accorde soixante secondes au démarrage,
soit trente essais espacés de deux secondes.

```console
NAME           READY   STATUS             RESTARTS      AGE
lent           0/1     CrashLoopBackOff   3 (18s ago)   60s
lent-startup   1/1     Running            0             60s
```

Le Pod `lent` est tué au bout de dix secondes à chaque tentative et n'atteindra jamais
ses vingt secondes de démarrage. Le Pod `lent-startup` a la même liveness et tourne.

```bash
kubectl -n demo-pod-sondes get events --field-selector involvedObject.name=lent \
  --sort-by=.metadata.resourceVersion -o custom-columns=REASON:.reason,COUNT:.count,MESSAGE:.message
```

- `--field-selector involvedObject.name=lent` : ne garde que les événements du Pod `lent`.

```console
REASON      COUNT    MESSAGE
Scheduled   <none>   Successfully assigned demo-pod-sondes/lent to kubebank-worker2
Pulled      4        Container image "registry.k8s.io/e2e-test-images/agnhost:2.53" already present on machine and can be accessed by the pod
Created     4        Container created
Started     4        Container started
Unhealthy   8        Liveness probe failed: Get "http://10.244.1.60:8080/hostname": dial tcp 10.244.1.60:8080: connect: connection refused
Killing     4        Container app failed liveness probe, will be restarted
BackOff     2        Back-off restarting failed container app in pod lent_demo-pod-sondes(458ceaa3-9cbf-4e6a-97fd-cd060dba12c3)
```

Huit échecs de liveness, quatre conteneurs tués : deux échecs par tentative, comme le
demande `failureThreshold: 2`.

```bash
kubectl delete namespace demo-pod-sondes
```

## Idée reçue

« Un Pod `Running` reçoit du trafic. » `Running` dit seulement qu'au moins un conteneur
tourne. Ce qui décide du trafic est la condition `Ready` du Pod, alimentée par la
readiness probe : le Pod `sonde` est resté `Running` pendant qu'il était sorti du Service.
À l'inverse, un conteneur sans readiness probe est considéré prêt dès qu'il a démarré,
même si l'application met encore trente secondes à écouter.

## Relances probables

- **Faut-il toujours une liveness probe ?** Non. Si le processus sait se terminer seul
  quand il est en mauvais état, le kubelet le relance déjà selon la `restartPolicy`. La
  liveness sert au cas où le processus reste vivant mais bloqué, un deadlock par exemple.
- **Peut-on utiliser la même URL pour liveness et readiness ?** Oui, à condition que
  cette URL ne teste que le processus lui-même. La documentation suggère alors un
  `failureThreshold` plus élevé sur la liveness, pour que le Pod sorte du Service avant
  d'être tué.
- **Que se passe-t-il pour les sondes pendant l'arrêt d'un Pod ?** Le Pod est retiré des
  Services dès sa suppression, sans attendre un échec de readiness. Voir
  [[pod-suppression]] et [[pod-arret-sans-perte]].
- **Pourquoi le Pod `lent` affiche-t-il `CrashLoopBackOff` ?** Parce que le kubelet
  espace les redémarrages d'un conteneur qui échoue en boucle. Voir
  [[pod-crashloopbackoff]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#types-of-probe — Liveness, Readiness, and Startup Probes, section « Types of probe » : le rôle de chaque sonde, la suspension des deux autres pendant la startup probe, et la mise en garde sur les pannes en cascade causées par une liveness mal conçue.
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#configure-probes — même page, section « Configuration fields » : les valeurs par défaut de `periodSeconds` (10), `timeoutSeconds` (1), `failureThreshold` (3) et `successThreshold` (1).
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#probe-results — même page, section « Probe results » : les trois résultats `Success`, `Failure` et `Unknown`, et le fait qu'un conteneur sans sonde est considéré en succès.
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#when-to-use-each-probe — même page, section « When to use each probe » : pas de liveness nécessaire si le processus se termine seul, même URL avec un `failureThreshold` plus élevé, readiness pour les dépendances.
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#check-mechanisms — même page, section « Check mechanisms » : les quatre mécanismes `exec`, `grpc`, `httpGet` et `tcpSocket`.
- #link https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/ — Configure Liveness, Readiness and Startup Probes : des exemples complets de chaque sonde.
