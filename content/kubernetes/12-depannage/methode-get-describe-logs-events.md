---
id: dbg-methode
titre: "Une application ne fonctionne pas sur le cluster : par quelles commandes commences-tu ?"
niveau: 1
tags: [depannage, methode, kubectl, events]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre un ordre, pas une liste de commandes. Il vérifie que tu sais à qui
chaque commande pose sa question : à l'API, au scheduler, au kubelet ou à l'application.
La réponse qui inquiète est « je supprime le Pod pour voir », parce qu'elle détruit les
indices avant de les avoir lus.

## Réponse en 30 secondes

Je commence par `kubectl get pods -o wide`, parce que les colonnes STATUS, READY et
RESTARTS me disent à quelle étape le Pod est arrêté. Ensuite je choisis la commande selon
cet état. Un Pod `Pending` ou coincé avant le démarrage n'a encore rien écrit : je lis ses
événements avec `kubectl describe pod`, où le scheduler et le kubelet expliquent leur
refus. Un Pod qui redémarre a parlé avant de mourir : je lis `kubectl logs`, avec
`--previous` pour le conteneur précédent. Un Pod `Running` mais pas prêt échoue à sa sonde,
et `describe` donne la réponse exacte de la sonde. Enfin `kubectl events` me donne la
chronologie du namespace entier. Je ne supprime rien avant d'avoir lu.

## Comprendre

Dans le laboratoire, le namespace `demo-dbg` contient trois Pods en panne, chacun pour une
raison différente. La commande `kubectl get pods` les distingue déjà : `attente` est
`Pending`, `plante` affiche `Error` avec trois redémarrages, `sourd` est `Running` mais
sa colonne READY vaut `0/1`. Ces trois lignes désignent trois composants différents, donc
trois endroits où lire.

```diagram
type: blocks
caption: La colonne STATUS de kubectl get pods désigne le composant qui bloque, donc la commande à taper ensuite.
nodes:
  - {id: get, label: kubectl get pods, sub: "STATUS, READY, RESTARTS", at: [1, 2], style: accent}
  - {id: pend, label: Pending, sub: "aucun nœud choisi", at: [2, 1]}
  - {id: crash, label: Error, sub: "ou CrashLoopBackOff", at: [2, 2]}
  - {id: nr, label: Running 0/1, sub: "sonde en échec", at: [2, 3]}
  - {id: d1, label: describe pod, sub: "événements du scheduler", at: [3, 1]}
  - {id: lg, label: logs --previous, sub: "la voix de l'application", at: [3, 2]}
  - {id: d2, label: describe pod, sub: "événements du kubelet", at: [3, 3]}
edges:
  - get -> pend
  - get -> crash
  - get -> nr
  - pend -> d1
  - crash -> lg
  - nr -> d2
```

Un Pod traverse toujours les mêmes étapes : l'API l'enregistre, le scheduler lui choisit
un nœud, le kubelet de ce nœud tire l'image et démarre le conteneur, puis l'application
tourne et répond à ses sondes. Chaque étape a son témoin. Le scheduler et le kubelet
écrivent des événements, c'est-à-dire de petits objets de l'API qui racontent une décision
ou un échec. L'application, elle, écrit sur sa sortie standard, que le kubelet conserve
sur le nœud et que `kubectl logs` va chercher.

Cette répartition explique l'ordre des commandes. Le Pod `attente` n'a jamais eu de
conteneur, donc `kubectl logs` ne peut rien renvoyer : seul le scheduler sait pourquoi il
attend, et il le dit dans un événement `FailedScheduling`. Le Pod `plante` a démarré puis
s'est arrêté avec le code 1 : le kubelet sait seulement qu'il est mort, la raison est dans
ce que le processus a écrit avant de sortir. Le Pod `sourd` tourne sans erreur, et ses
logs sont sains : c'est le kubelet qui constate que la sonde de disponibilité, la
readiness probe, n'obtient pas de réponse, et il écrit un événement `Unhealthy` avec le
message exact de l'échec.

`kubectl describe pod` rassemble trois choses que tu devrais sinon chercher séparément :
la spécification, l'état de chaque conteneur avec son dernier code de sortie, et les
événements du Pod. C'est pourquoi la documentation officielle en fait la première commande
de diagnostic d'un Pod. `kubectl events` élargit la vue au namespace entier et montre aussi
les événements des objets qui n'ont pas de Pod à décrire, par exemple un ReplicaSet dont
les créations de Pods sont refusées.

Les événements ont une limite à connaître : l'API server les supprime après une heure par
défaut, par son option `--event-ttl`. Un incident de la nuit ne se lit donc plus dans les
événements le matin. Il reste alors l'état des conteneurs dans `describe`, les logs, et
ce que ta plateforme d'observabilité a collecté.

## Vérifie-le toi-même

Crée les trois Pods en panne. Le premier demande 64 CPU, le deuxième sort avec le code 1
après un message d'erreur, le troisième a une sonde qui vise un port où rien n'écoute.

```bash
kubectl create namespace demo-dbg
kubectl apply -n demo-dbg -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: attente
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    resources:
      requests:
        cpu: "64"
---
apiVersion: v1
kind: Pod
metadata:
  name: plante
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo 'config: fichier /etc/app/config.yaml introuvable' >&2; exit 1"]
---
apiVersion: v1
kind: Pod
metadata:
  name: sourd
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    readinessProbe:
      httpGet:
        path: /healthz
        port: 9090
      periodSeconds: 5
EOF
```

- `-n demo-dbg` : le namespace visé.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--http-port=8080` : le port d'écoute du serveur de test `netexec` dans le conteneur.
- `sh -c` : fait exécuter par le shell la chaîne qui suit ; `>&2` envoie le message sur
  la sortie d'erreur.

Attends une minute, puis prédis la colonne STATUS de chacun avant de regarder.

```bash
kubectl -n demo-dbg get pods -o wide
```

- `-o wide` : ajoute l'adresse IP du Pod et le nœud où il tourne.

```console
NAME      READY   STATUS    RESTARTS      AGE   IP             NODE               NOMINATED NODE   READINESS GATES
attente   0/1     Pending   0             64s   <none>         <none>             <none>           <none>
plante    0/1     Error     3 (48s ago)   64s   10.244.3.212   kubebank-worker3   <none>           <none>
sourd     0/1     Running   0             64s   10.244.3.213   kubebank-worker3   <none>           <none>
```

La colonne NODE confirme la lecture : `attente` n'a pas de nœud, donc le blocage est avant
le kubelet. Interroge le scheduler à travers les événements du Pod.

```bash
kubectl -n demo-dbg describe pod attente
```

```console
Events:
  Type     Reason            Age                From               Message
  ----     ------            ----               ----               -------
  Warning  FailedScheduling  63s                default-scheduler  0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Le message compte les nœuds écartés et donne le motif de chacun : un nœud porte un taint,
celui du control plane, et les trois autres n'ont pas 64 CPU libres. Le Pod `plante`, lui,
a un nœud et des redémarrages : c'est l'application qu'il faut écouter.

```bash
kubectl -n demo-dbg logs plante
```

```console
config: fichier /etc/app/config.yaml introuvable
```

Le Pod `sourd` ne redémarre pas et n'a aucune erreur dans ses logs. La fin de `describe`
donne le verdict du kubelet.

```bash
kubectl -n demo-dbg describe pod sourd
```

```console
Conditions:
  Type                        Status
  PodReadyToStartContainers   True 
  Initialized                 True 
  Ready                       False 
  ContainersReady             False 
  PodScheduled                True 
...
Events:
  Type     Reason     Age                From               Message
  ----     ------     ----               ----               -------
  Normal   Scheduled  63s                default-scheduler  Successfully assigned demo-dbg/sourd to kubebank-worker3
  Normal   Started    63s                kubelet            spec.containers{app}: Container started
  Warning  Unhealthy  3s (x14 over 63s)  kubelet            spec.containers{app}: Readiness probe failed: Get "http://10.244.3.213:9090/healthz": dial tcp 10.244.3.213:9090: connect: connection refused
```

`connection refused` sur le port 9090 : la sonde vise un port où le serveur n'écoute pas,
puisqu'il écoute sur 8080. Termine par la vue d'ensemble du namespace, limitée aux
anomalies.

```bash
kubectl -n demo-dbg events --types=Warning
```

- `--types=Warning` : ne garde que les événements de type `Warning`, donc les échecs.

```console
LAST SEEN           TYPE      REASON             OBJECT        MESSAGE
64s                 Warning   FailedScheduling   Pod/attente   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
24s (x3 over 62s)   Warning   BackOff            Pod/plante    Back-off restarting failed container app in pod plante_demo-dbg(2c77b696-cb2a-404f-af39-ec7a109315ae)
3s (x14 over 63s)   Warning   Unhealthy          Pod/sourd     Readiness probe failed: Get "http://10.244.3.213:9090/healthz": dial tcp 10.244.3.213:9090: connect: connection refused
```

Trois lignes, trois pannes, trois composants. Supprime les Pods quand tu as fini.

```bash
kubectl -n demo-dbg delete pod attente plante sourd
```

## Idée reçue

« Quand un Pod ne marche pas, on regarde ses logs. » Les logs ne contiennent que ce que
l'application a écrit. Un Pod `Pending`, une image introuvable ou un volume qui ne se monte
pas n'ont jamais lancé l'application : `kubectl logs` renvoie alors une erreur ou rien du
tout. Pour ces pannes, la réponse est dans les événements, écrits par le scheduler et le
kubelet.

## Relances probables

- **Le Pod reste en `ImagePullBackOff`, que fais-tu ?** Les événements du kubelet donnent
  le message du registre. La démarche complète est dans [[dbg-imagepullbackoff]].
- **Le Pod redémarre en boucle et `kubectl logs` est vide, pourquoi ?** Sans option, la
  commande lit le conteneur en cours, qui vient de démarrer. L'option `--previous` lit
  celui qui est mort, comme le montre [[dbg-crashloopbackoff]].
- **Tous les Pods sont `Running` et prêts, mais l'application ne répond pas.** Le problème
  est alors entre le client et les Pods : je vérifie le Service et ses endpoints, selon la
  liste de [[dbg-service-muet]].
- **Aucun Pod n'apparaît après un `kubectl apply`.** Je remonte la chaîne décrite dans
  [[arch-apply-au-conteneur]] : les événements du Deployment, puis ceux du ReplicaSet, où
  un quota ou une admission refuse souvent la création des Pods.

## Sources

- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-pods/#debugging-pods — Debug Pods, section « Debugging Pods » : la première étape est `kubectl describe pods`, puis la démarche dépend de l'état Pending, Waiting ou en échec.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-running-pod/#examine-pod-logs — Debug Running Pods, section « Examining pod logs » : `kubectl logs` et son option `--previous` pour un conteneur qui a planté.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_events/ — kubectl events : la commande, ses options `--types` et `--for`.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : l'option `--event-ttl`, durée de conservation des événements, vaut une heure par défaut.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase — Pod Lifecycle, section « Pod phase » : le sens des phases Pending, Running, Succeeded et Failed.
