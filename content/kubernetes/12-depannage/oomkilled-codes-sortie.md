---
id: dbg-oomkilled-codes-sortie
titre: "OOMKilled ou Evicted, 137 ou 143 : que te disent la raison et le code de sortie ?"
niveau: 3
tags: [depannage, oomkilled, eviction, code-de-sortie]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu lis deux informations à deux niveaux différents : la raison et le
code du conteneur, écrits par le runtime, et la raison du Pod, écrite par le kubelet. Il
attend que tu saches dire qui a tué le processus pour chaque code. La réponse qui
inquiète est « 137, c'est un manque de mémoire », alors que 137 dit seulement qu'un
SIGKILL a été reçu.

## Réponse en 30 secondes

Je regarde deux niveaux. Au niveau du conteneur, le code de sortie dit comment le
processus est mort : au-dessus de 128, il a reçu un signal, 137 pour SIGKILL et 143 pour
SIGTERM ; 126 et 127 viennent du shell, qui n'a pas pu exécuter ou trouver la commande.
La raison `OOMKilled` précise que ce SIGKILL vient du noyau, parce que le conteneur a
dépassé sa limite de mémoire. Au niveau du Pod, la raison `Evicted` dit que c'est le
kubelet qui a expulsé le Pod entier, pour une pression sur le nœud ou une limite de
stockage. Après un OOM kill, le conteneur redémarre dans le même Pod si sa politique le
permet ; une éviction termine le Pod, et son contrôleur en recrée un ailleurs.

## Comprendre

Le laboratoire crée huit Pods qui meurent chacun d'une façon différente, puis affiche
leurs codes dans un seul tableau. Trois composants peuvent arrêter un conteneur, et
chacun laisse une trace différente.

```diagram
type: blocks
caption: Trois auteurs possibles, trois traces différentes. Le code 137 seul ne dit pas lequel a frappé.
nodes:
  - {id: noyau, label: noyau Linux, sub: "limite mémoire du cgroup", at: [1, 1], style: accent}
  - {id: kubelet, label: kubelet, sub: "sonde, éviction", at: [1, 2]}
  - {id: shell, label: shell sh -c, sub: "commande en échec", at: [1, 3]}
  - {id: oom, label: "137, OOMKilled", sub: "conteneur", at: [2, 1]}
  - {id: sig, label: "0, 143 ou 137", sub: "selon le processus, ou Evicted", at: [2, 2]}
  - {id: sh, label: "126 ou 127, Error", sub: "conteneur", at: [2, 3]}
edges:
  - noyau => oom: SIGKILL
  - kubelet -> sig: SIGTERM puis SIGKILL
  - shell -> sh: exit
```

Le noyau agit le premier. La limite de mémoire d'un conteneur devient la limite de son
cgroup, le groupe de contrôle du noyau qui borne ses ressources. Quand le conteneur la
dépasse, le noyau tue un processus avec SIGKILL, sans délai ni préavis. Le runtime de
conteneurs constate cette mort et écrit la raison `OOMKilled` avec le code 137. Le Pod
`gourmand`, limité à 64 Mio, meurt ainsi dans la seconde de son démarrage. Le Pod reste
sur son nœud, et le conteneur serait relancé si sa politique de redémarrage le
permettait.

Le kubelet agit pour deux motifs. Quand une liveness probe échoue, il arrête le
conteneur en envoyant SIGTERM, puis SIGKILL à la fin du délai de grâce. Le code dépend
alors du processus. Le serveur `agnhost` du Pod `sonde` gère SIGTERM et sort avec 0.
Le Pod `sonde-sh` lance `sleep` comme processus numéro 1 : le noyau ne livre pas à ce
processus un signal qu'il ne gère pas, donc SIGTERM est ignoré et le code est 137 dix
secondes plus tard. Le Pod `termine` lance le même `sleep` avec un espace de processus
partagé, où `sleep` n'est plus le numéro 1 : SIGTERM le tue, et le code est 143.

Le second motif est l'éviction. Le Pod `disque` écrit 100 Mio alors que sa limite de
stockage éphémère est de 50 Mio. Le kubelet ne laisse pas le conteneur continuer : il
passe le Pod entier en phase `Failed` avec la raison `Evicted` et un message qui donne la
cause. Le conteneur, arrêté par le kubelet, affiche un code 137 et une raison `Error`.
C'est la raison du Pod qui dit « éviction », jamais celle du conteneur.

Les codes 126 et 127 viennent du shell, et seulement de lui. `sh -c` renvoie 127 quand
la commande est introuvable, et 126 quand le fichier existe mais n'est pas exécutable. Le
Pod `sans-shell` lance la commande introuvable sans shell : le runtime échoue avant même
de démarrer le processus, et l'erreur est `StartError` avec le code 128, accompagnée
d'un message explicite.

## Vérifie-le toi-même

Crée les Pods. Chacun a une politique `Never`, sauf ceux qui testent une sonde.

```bash
kubectl create namespace demo-dbg-oom
kubectl apply -n demo-dbg-oom -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: {name: gourmand}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "tail /dev/zero"]
    resources:
      limits: {memory: 64Mi}
---
apiVersion: v1
kind: Pod
metadata: {name: introuvable}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "demarre-app --port 8080"]
---
apiVersion: v1
kind: Pod
metadata: {name: non-executable}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "/etc/hosts"]
---
apiVersion: v1
kind: Pod
metadata: {name: sans-shell}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["demarre-app"]
---
apiVersion: v1
kind: Pod
metadata: {name: disque}
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "dd if=/dev/zero of=/tmp/gros bs=1M count=100; sleep 3600"]
    resources:
      limits: {ephemeral-storage: 50Mi}
---
apiVersion: v1
kind: Pod
metadata: {name: sonde}
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    livenessProbe:
      httpGet: {path: /healthz, port: 9999}
      periodSeconds: 3
      failureThreshold: 1
---
apiVersion: v1
kind: Pod
metadata: {name: sonde-sh}
spec:
  terminationGracePeriodSeconds: 10
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exec sleep 3600"]
    livenessProbe:
      httpGet: {path: /healthz, port: 9999}
      periodSeconds: 3
      failureThreshold: 1
EOF
```

- `-n demo-dbg-oom` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard.
- `tail /dev/zero` : lit un flux d'octets nuls sans aucun retour à la ligne et garde la
  « ligne » en cours en mémoire, donc consomme la mémoire sans limite.
- `--port 8080` : argument de la commande imaginaire, jamais lu.
- `dd if=/dev/zero of=/tmp/gros bs=1M count=100` : écrit 100 blocs de 1 Mio dans un
  fichier du conteneur.
- `--http-port=8080` : le port du serveur, alors que la sonde vise 9999 pour échouer.

Ajoute le Pod `termine`, identique à `sonde-sh` mais avec un espace de processus partagé.

```bash
kubectl apply -n demo-dbg-oom -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: {name: termine}
spec:
  shareProcessNamespace: true
  terminationGracePeriodSeconds: 10
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exec sleep 3600"]
    livenessProbe:
      httpGet: {path: /healthz, port: 9999}
      periodSeconds: 3
      failureThreshold: 1
EOF
```

Attends une minute. Avant de lancer la commande suivante, prédis le code de chaque Pod.

```bash
kubectl -n demo-dbg-oom get pods -o custom-columns='POD:.metadata.name,PHASE:.status.phase,POD_REASON:.status.reason,CODE:.status.containerStatuses[0].state.terminated.exitCode,REASON:.status.containerStatuses[0].state.terminated.reason,LAST_CODE:.status.containerStatuses[0].lastState.terminated.exitCode,LAST_REASON:.status.containerStatuses[0].lastState.terminated.reason'
```

- `-o custom-columns=...` : affiche une colonne par champ, avec le nom avant les
  deux-points et le chemin après.

```console
POD              PHASE     POD_REASON   CODE     REASON       LAST_CODE   LAST_REASON
disque           Failed    Evicted      137      Error        <none>      <none>
gourmand         Failed    <none>       137      OOMKilled    <none>      <none>
introuvable      Failed    <none>       127      Error        <none>      <none>
non-executable   Failed    <none>       126      Error        <none>      <none>
sans-shell       Failed    <none>       128      StartError   <none>      <none>
sonde            Running   <none>       <none>   <none>       0           Completed
sonde-sh         Running   <none>       <none>   <none>       137         Error
termine          Running   <none>       <none>   <none>       143         Error
```

Trois Pods affichent 137 pour trois causes : le noyau pour `gourmand`, le kubelet après
le délai de grâce pour `sonde-sh`, l'éviction pour `disque`. Seules les colonnes REASON et
POD_REASON les séparent. Les Pods à sonde sont relancés, d'où les colonnes LAST. Lis
maintenant le Pod évincé et ses événements.

```bash
kubectl -n demo-dbg-oom describe pod disque | grep -E '^(Status|Reason|Message)'
kubectl -n demo-dbg-oom events --for pod/disque
```

- `grep -E '^(Status|Reason|Message)'` : ne garde que les trois lignes d'état du Pod.
- `--for pod/disque` : ne garde que les événements de ce Pod.

```console
Status:           Failed
Reason:           Evicted
Message:          Pod ephemeral local storage usage exceeds the total limit of containers 50Mi. 
LAST SEEN   TYPE      REASON      OBJECT       MESSAGE
96s         Normal    Scheduled   Pod/disque   Successfully assigned demo-dbg-oom/disque to kubebank-worker3
95s         Normal    Started     Pod/disque   Container started
85s         Warning   Evicted     Pod/disque   Pod ephemeral local storage usage exceeds the total limit of containers 50Mi.
85s         Normal    Killing     Pod/disque   Stopping container app
```

L'éviction est un événement du kubelet, avec sa cause en clair. L'OOM kill, lui, ne
produit aucun événement `Warning` sur le Pod : la seule trace est dans l'état du
conteneur.

```bash
kubectl -n demo-dbg-oom describe pod gourmand | sed -n '/State:/,/Restart/p'
kubectl delete namespace demo-dbg-oom
```

- `sed -n '/State:/,/Restart/p'` : n'affiche que les lignes de `State:` à `Restart Count`.

```console
    State:          Terminated
      Reason:       OOMKilled
      Exit Code:    137
      Started:      Fri, 27 Nov 2026 23:28:38 +0100
      Finished:     Fri, 27 Nov 2026 23:28:38 +0100
    Ready:          False
    Restart Count:  0
namespace "demo-dbg-oom" deleted
```

## Idée reçue

« Un conteneur qui dépasse sa limite de mémoire est évincé. » Ce sont deux mécanismes
distincts. Le dépassement de la limite déclenche le noyau, qui tue un processus du
conteneur : raison `OOMKilled`, le Pod reste en place. L'éviction est une décision du
kubelet, qui retire un Pod entier quand le nœud manque de mémoire ou de disque, ou quand
le Pod dépasse sa limite de stockage éphémère : raison `Evicted` au niveau du Pod.

## Relances probables

- **Un 137 sans `OOMKilled`, que cherches-tu ?** Un SIGKILL venu d'ailleurs : le kubelet
  après le délai de grâce, parce que le processus ignore SIGTERM. Les événements
  `Killing` et `Unhealthy` du Pod le confirment, et la correction est dans
  [[pod-arret-sans-perte]].
- **Comment le kubelet choisit-il le Pod à évincer sous pression mémoire ?** Il classe les
  Pods selon leur dépassement de requête et leur priorité, comme le détaille
  [[res-eviction]].
- **Pourquoi `sleep` ignore-t-il SIGTERM ?** Parce qu'il est le processus numéro 1 de son
  espace de processus, et que le noyau ne lui livre que les signaux pour lesquels il a
  installé un gestionnaire. Un petit init, ou le partage d'espace de processus, règle le
  problème.
- **Et le throttling CPU ?** Il ne tue jamais : il ralentit le conteneur. Le diagnostic
  est dans [[dbg-throttling-cpu]], la comparaison avec la mémoire dans
  [[res-throttling-oom]].

## Sources

- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-limits-are-run — Resource Management for Pods and Containers, section « How Kubernetes applies resource requests and limits » : la limite de mémoire devient celle du cgroup, et le noyau arrête un processus qui la dépasse.
- #link https://kubernetes.io/docs/concepts/storage/ephemeral-storage/#resource-emphemeralstorage-consumption — Local ephemeral storage, section « Ephemeral storage consumption management » : le kubelet évince un Pod qui dépasse sa limite de stockage éphémère.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/ — Node-pressure Eviction : l'éviction est une décision du kubelet, qui passe le Pod en phase `Failed`.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/determine-reason-pod-failure/ — Determine the Reason for Pod Failure : le code de sortie et la raison écrits dans l'état du conteneur.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/ — Pod Termination : l'arrêt envoie SIGTERM, puis SIGKILL à la fin du délai de grâce.
- #link https://man7.org/linux/man-pages/man1/bash.1.html#EXIT_STATUS — bash(1), section « EXIT STATUS » : 127 pour une commande introuvable, 126 pour une commande non exécutable, 128 plus N pour un signal N.
- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html — pid_namespaces(7) : le processus init d'un espace de processus ne reçoit un signal que s'il a installé un gestionnaire pour lui, sauf SIGKILL envoyé depuis l'extérieur.
