---
id: dbg-noeud-notready
titre: "Un nœud passe NotReady : que se passe-t-il pour ses Pods, et quand ?"
niveau: 3
tags: [depannage, noeud, kubelet, taint]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une chronologie chiffrée : quand le nœud devient NotReady, quand ses Pods
sont remplacés, et pourquoi pas plus tôt. Il attend les mots Lease, taint
`unreachable` et toleration de 300 secondes, et le cas particulier du StatefulSet. La
réponse qui inquiète est « Kubernetes déplace les Pods tout de suite sur un autre nœud ».

## Réponse en 30 secondes

Le kubelet renouvelle un objet Lease toutes les dix secondes. Quand il cesse, le
contrôleur des nœuds attend 50 secondes, puis passe la condition `Ready` à `Unknown` et
pose les taints `node.kubernetes.io/unreachable`. Les adresses des Pods du nœud passent
aussitôt à non prêtes dans les EndpointSlices, mais les Pods ne sont pas supprimés : chaque Pod tolère ce taint pendant
300 secondes par défaut. Au bout de ces cinq minutes, ils sont marqués pour suppression
et leurs contrôleurs en recréent ailleurs. Un Pod de StatefulSet, lui, reste en
Terminating tant que le kubelet n'a pas confirmé l'arrêt, parce que deux Pods du même
nom ne doivent jamais tourner ensemble. Côté diagnostic, je vais sur le nœud et je lis
l'état du kubelet.

## Comprendre

L'expérience arrête le kubelet d'un worker. Elle se fait sur un cluster jetable de trois
nœuds, jamais sur un cluster partagé. Le worker `noeud-worker2` porte trois Pods :
deux réplicas du Deployment `web` et le Pod `db-0` d'un StatefulSet. Le kubelet est
arrêté à 23:28:12, son dernier renouvellement de Lease date de 23:28:09.

```diagram
type: sequence
caption: "La chronologie relevée : 52 secondes jusqu'aux taints, puis 300 secondes jusqu'au remplacement des Pods du Deployment."
actors: [kubelet, Lease, contrôleur des nœuds, Pods]
steps:
  - "kubelet -> Lease: dernier renouvellement, 23:28:09"
  - "note kubelet: arrêté, 23:28:12"
  - "== 50 s de grâce =="
  - "contrôleur des nœuds => Pods: nœud Unknown, taints, 23:29:01"
  - "note Pods: ready=false dans les EndpointSlices"
  - "== 300 s de toleration =="
  - "contrôleur des nœuds -> Pods: marqués pour suppression, 23:34:01"
  - "note Pods: web recréés ailleurs, db-0 en attente"
```

Un nœud prouve qu'il vit par deux battements de cœur : la mise à jour de son statut, et
le renouvellement de son objet Lease dans le namespace `kube-node-lease`. Le contrôleur
des nœuds, dans le kube-controller-manager, vérifie toutes les cinq secondes la date du
dernier renouvellement. Après 50 secondes sans nouvelle, la valeur par défaut de
`--node-monitor-grace-period`, il passe les quatre conditions du nœud à `Unknown` avec le
message `Kubelet stopped posting node status`. Dans l'expérience, les taints sont posés
à 23:29:01, 52 secondes après le dernier renouvellement.

Deux taints sont posés en même temps. `unreachable:NoSchedule` interdit d'y placer de
nouveaux Pods. `unreachable:NoExecute` demande l'expulsion des Pods qui ne le tolèrent
pas. Or chaque Pod reçoit à sa création une toleration de 300 secondes pour ce taint,
ajoutée automatiquement. Le contrôleur attend donc cinq minutes avant de marquer les Pods
pour suppression, le temps qu'une coupure réseau brève se répare. Les Pods des DaemonSets
tolèrent ce taint sans limite et restent sur le nœud.

Pendant ces cinq minutes, les Pods affichent toujours `Running`, parce que personne ne
peut mettre leur statut à jour. Mais le contrôleur des EndpointSlices les marque
`ready=false` dès 23:29:01, donc les Services n'envoient déjà plus de trafic au nœud.
`kubectl logs` et `kubectl exec` échouent, parce qu'ils passent par le kubelet absent.
Sur le nœud lui-même, les conteneurs tournent toujours : seul le kubelet est arrêté.

À 23:34:01, les trois Pods sont marqués pour suppression. Le ReplicaSet de `web` crée
aussitôt deux remplaçants sur l'autre worker, parce qu'il ne compte plus les Pods en
Terminating. Le StatefulSet ne recrée pas `db-0` : le Pod garde son nom et son volume, et
le recréer pendant que l'ancien tourne peut-être encore risquerait deux écrivains sur
les mêmes données. `db-0` reste en Terminating jusqu'au retour du kubelet, qui confirme
l'arrêt. Si le nœud est mort pour de bon, c'est à toi de le dire, par le taint
`node.kubernetes.io/out-of-service` ou une suppression forcée.

## Vérifie-le toi-même

Cette expérience arrête un kubelet. Fais-la sur un cluster kind jetable de trois nœuds,
un control plane et deux workers, jamais sur le laboratoire partagé. Décris les nœuds
dans un fichier de configuration de kind, puis crée le cluster avec son propre fichier
kubeconfig, pour que tes commandes ne visent que lui.

```bash
cat > noeud.yaml <<'EOF'
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
- role: worker
- role: worker
EOF
kind create cluster --name noeud --image kindest/node:v1.37.0 --config noeud.yaml --kubeconfig noeud.kubeconfig --wait 2m
export KUBECONFIG=$PWD/noeud.kubeconfig
```

- `--name noeud` : le nom du cluster, qui sert de préfixe aux nœuds : `noeud-control-plane`, `noeud-worker`, `noeud-worker2`.
- `--image kindest/node:v1.37.0` : l'image des nœuds, celle de la version du laboratoire.
- `--config noeud.yaml` : la liste des nœuds écrite juste avant.
- `--kubeconfig noeud.kubeconfig` : écrit les accès dans ce fichier plutôt que dans ton kubeconfig habituel.
- `--wait 2m` : attend jusqu'à deux minutes que le control plane soit prêt avant de rendre la main.
- `export KUBECONFIG=...` : fait viser ce cluster par toutes les commandes `kubectl` qui suivent dans ce terminal.

Déploie quatre réplicas `web` et un StatefulSet `db` de deux Pods, un par worker.

```bash
kubectl create namespace demo-dbg-noeud
kubectl apply -n demo-dbg-noeud -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 4
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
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
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 2
  selector:
    matchLabels: {app: db}
  template:
    metadata:
      labels: {app: db}
    spec:
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
          - labelSelector:
              matchLabels: {app: db}
            topologyKey: kubernetes.io/hostname
      containers:
      - name: db
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
EOF
kubectl -n demo-dbg-noeud get pods -o wide
```

- `-n demo-dbg-noeud` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard.
- `--http-port=8080` : le port du serveur de test.
- `-o wide` : ajoute l'adresse et le nœud de chaque Pod.

```console
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE            NOMINATED NODE   READINESS GATES
db-0                   1/1     Running   0          7s    10.244.2.4   noeud-worker2   <none>           <none>
db-1                   1/1     Running   0          0s    10.244.1.4   noeud-worker    <none>           <none>
web-66b4c78b67-4wzch   1/1     Running   0          7s    10.244.1.2   noeud-worker    <none>           <none>
web-66b4c78b67-f8zcc   1/1     Running   0          7s    10.244.2.2   noeud-worker2   <none>           <none>
web-66b4c78b67-lbgj4   1/1     Running   0          7s    10.244.2.3   noeud-worker2   <none>           <none>
web-66b4c78b67-zl94q   1/1     Running   0          7s    10.244.1.3   noeud-worker    <none>           <none>
```

Si les quatre Pods `web` sont tous sur le même worker, ce qui arrive quand le second
n'était pas encore prêt à leur création, répartis-les avec
`kubectl -n demo-dbg-noeud rollout restart deployment/web`, puis relis la liste.

Note la date du dernier renouvellement du Lease du nœud, puis arrête son kubelet.

```bash
kubectl -n kube-node-lease get lease noeud-worker2 -o jsonpath='{.spec.renewTime}{"\n"}'
docker exec noeud-worker2 systemctl stop kubelet
```

- `-o jsonpath='{.spec.renewTime}'` : n'affiche que la date du dernier renouvellement.
- `docker exec noeud-worker2` : lance la commande dans le conteneur qui joue le nœud.
- `systemctl stop kubelet` : arrête le service du kubelet.

```console
2026-11-27T22:28:09.546245Z
```

Trente secondes plus tard, prédis l'état du nœud.

```bash
kubectl get nodes
```

```console
NAME                  STATUS   ROLES           AGE   VERSION
noeud-control-plane   Ready    control-plane   94s   v1.37.0
noeud-worker          Ready    <none>          84s   v1.37.0
noeud-worker2         Ready    <none>          84s   v1.37.0
```

Toujours `Ready` : le délai de grâce de 50 secondes n'est pas écoulé. Attends 45 secondes
de plus, puis lis le nœud, ses Pods et l'EndpointSlice du Service.

```bash
kubectl get nodes
kubectl describe node noeud-worker2 | sed -n '/^Taints/,/^Addresses/p'
kubectl -n demo-dbg-noeud get pods -o wide
kubectl -n demo-dbg-noeud get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{" ready="}{.conditions.ready}{"\n"}{end}'
```

- `sed -n '/^Taints/,/^Addresses/p'` : n'affiche que les lignes des taints aux conditions.
- `-l kubernetes.io/service-name=web` : sélectionne les EndpointSlices du Service `web`.
- `range ...endpoints[*]` : affiche une ligne par adresse avec son état `ready`.

```console
NAME                  STATUS     ROLES           AGE     VERSION
noeud-control-plane   Ready      control-plane   2m20s   v1.37.0
noeud-worker          Ready      <none>          2m10s   v1.37.0
noeud-worker2         NotReady   <none>          2m10s   v1.37.0
Taints:             node.kubernetes.io/unreachable:NoExecute
                    node.kubernetes.io/unreachable:NoSchedule
Unschedulable:      false
Lease:
  HolderIdentity:  noeud-worker2
  AcquireTime:     <unset>
  RenewTime:       Fri, 27 Nov 2026 23:28:09 +0100
Conditions:
  Type             Status    LastHeartbeatTime                 LastTransitionTime                Reason              Message
  ----             ------    -----------------                 ------------------                ------              -------
  MemoryPressure   Unknown   Fri, 27 Nov 2026 23:27:30 +0100   Fri, 27 Nov 2026 23:29:01 +0100   NodeStatusUnknown   Kubelet stopped posting node status.
  DiskPressure     Unknown   Fri, 27 Nov 2026 23:27:30 +0100   Fri, 27 Nov 2026 23:29:01 +0100   NodeStatusUnknown   Kubelet stopped posting node status.
  PIDPressure      Unknown   Fri, 27 Nov 2026 23:27:30 +0100   Fri, 27 Nov 2026 23:29:01 +0100   NodeStatusUnknown   Kubelet stopped posting node status.
  Ready            Unknown   Fri, 27 Nov 2026 23:27:30 +0100   Fri, 27 Nov 2026 23:29:01 +0100   NodeStatusUnknown   Kubelet stopped posting node status.
NAME                   READY   STATUS    RESTARTS   AGE   IP           NODE            NOMINATED NODE   READINESS GATES
db-0                   1/1     Running   0          87s   10.244.2.4   noeud-worker2   <none>           <none>
db-1                   1/1     Running   0          80s   10.244.1.4   noeud-worker    <none>           <none>
web-66b4c78b67-4wzch   1/1     Running   0          87s   10.244.1.2   noeud-worker    <none>           <none>
web-66b4c78b67-f8zcc   1/1     Running   0          87s   10.244.2.2   noeud-worker2   <none>           <none>
web-66b4c78b67-lbgj4   1/1     Running   0          87s   10.244.2.3   noeud-worker2   <none>           <none>
web-66b4c78b67-zl94q   1/1     Running   0          87s   10.244.1.3   noeud-worker    <none>           <none>
10.244.2.2 ready=false
10.244.1.2 ready=true
10.244.2.3 ready=false
10.244.1.3 ready=true
```

Le nœud est `NotReady`, ses conditions sont `Unknown` depuis 23:29:01, et les deux taints
sont posés. Les Pods du nœud affichent `Running`, mais leurs adresses sont déjà
`ready=false`. Essaie de lire un log, puis regarde le nœud de l'intérieur.

```bash
kubectl -n demo-dbg-noeud logs db-0 --tail=1
docker exec noeud-worker2 systemctl is-active kubelet
docker exec noeud-worker2 crictl ps --name 'web|db'
```

- `--tail=1` : ne lit que la dernière ligne.
- `systemctl is-active kubelet` : affiche l'état du service.
- `crictl ps --name 'web|db'` : liste les conteneurs en cours dont le nom correspond au motif.

```console
Error from server: Get "https://172.20.0.11:10250/containerLogs/demo-dbg-noeud/db-0/db?tailLines=1": dial tcp 172.20.0.11:10250: connect: connection refused
inactive
CONTAINER           IMAGE               CREATED              STATE               NAME                ATTEMPT             POD ID              POD                    NAMESPACE
789e5acaec400       b3167efc68942       About a minute ago   Running             db                  0                   9e0556daae2ba       db-0                   demo-dbg-noeud
c0bdc0aa06223       b3167efc68942       About a minute ago   Running             web                 0                   9f0e586579266       web-66b4c78b67-lbgj4   demo-dbg-noeud
366a48c35da63       b3167efc68942       About a minute ago   Running             web                 0                   518174ee7b769       web-66b4c78b67-f8zcc   demo-dbg-noeud
```

L'API server n'atteint plus le port 10250 du kubelet, et le service est `inactive`. Les
conteneurs, eux, tournent toujours. Attends cinq minutes, puis regarde les Pods et les
événements.

```bash
kubectl -n demo-dbg-noeud get pods -o wide
kubectl -n demo-dbg-noeud events | grep -i "taint\|SuccessfulCreate" | tail -8
```

- `grep -i` : filtre sans tenir compte de la casse.
- `tail -8` : garde les huit dernières lignes.

```console
NAME                   READY   STATUS        RESTARTS   AGE     IP           NODE            NOMINATED NODE   READINESS GATES
db-0                   1/1     Terminating   0          6m27s   10.244.2.4   noeud-worker2   <none>           <none>
db-1                   1/1     Running       0          6m20s   10.244.1.4   noeud-worker    <none>           <none>
web-66b4c78b67-4wzch   1/1     Running       0          6m27s   10.244.1.2   noeud-worker    <none>           <none>
web-66b4c78b67-f8zcc   1/1     Terminating   0          6m27s   10.244.2.2   noeud-worker2   <none>           <none>
web-66b4c78b67-lbgj4   1/1     Terminating   0          6m27s   10.244.2.3   noeud-worker2   <none>           <none>
web-66b4c78b67-ph9r6   1/1     Running       0          27s     10.244.1.5   noeud-worker    <none>           <none>
web-66b4c78b67-xmnww   1/1     Running       0          27s     10.244.1.6   noeud-worker    <none>           <none>
web-66b4c78b67-zl94q   1/1     Running       0          6m27s   10.244.1.3   noeud-worker    <none>           <none>
6m27s       Normal    SuccessfulCreate       ReplicaSet/web-66b4c78b67   Created pod: web-66b4c78b67-f8zcc
6m27s       Normal    SuccessfulCreate       StatefulSet/db              Create Pod db-0 in StatefulSet db successful
6m20s       Normal    SuccessfulCreate       StatefulSet/db              Create Pod db-1 in StatefulSet db successful
27s         Normal    TaintManagerEviction   Pod/web-66b4c78b67-f8zcc    Marking for deletion Pod demo-dbg-noeud/web-66b4c78b67-f8zcc
27s         Normal    TaintManagerEviction   Pod/db-0                    Marking for deletion Pod demo-dbg-noeud/db-0
27s         Normal    SuccessfulCreate       ReplicaSet/web-66b4c78b67   Created pod: web-66b4c78b67-ph9r6
27s         Normal    SuccessfulCreate       ReplicaSet/web-66b4c78b67   Created pod: web-66b4c78b67-xmnww
27s         Normal    TaintManagerEviction   Pod/web-66b4c78b67-lbgj4    Marking for deletion Pod demo-dbg-noeud/web-66b4c78b67-lbgj4
```

Les événements `TaintManagerEviction` datent de 23:34:01, 300 secondes après les taints.
Deux nouveaux Pods `web` tournent sur l'autre worker. `db-0` reste en Terminating, sans
remplaçant. Relance maintenant le kubelet : c'est la commande qui répare le nœud.

```bash
docker exec noeud-worker2 systemctl start kubelet
kubectl get nodes
kubectl describe node noeud-worker2 | sed -n '/^Taints/,/^Unschedulable/p'
kubectl -n demo-dbg-noeud get pods -o wide
```

- `systemctl start kubelet` : redémarre le service du kubelet.

```console
NAME                  STATUS   ROLES           AGE     VERSION
noeud-control-plane   Ready    control-plane   8m30s   v1.37.0
noeud-worker          Ready    <none>          8m20s   v1.37.0
noeud-worker2         Ready    <none>          8m20s   v1.37.0
Taints:             <none>
Unschedulable:      false
NAME                   READY   STATUS    RESTARTS   AGE     IP           NODE            NOMINATED NODE   READINESS GATES
db-0                   1/1     Running   0          38s     10.244.2.5   noeud-worker2   <none>           <none>
db-1                   1/1     Running   0          7m30s   10.244.1.4   noeud-worker    <none>           <none>
web-66b4c78b67-4wzch   1/1     Running   0          7m37s   10.244.1.2   noeud-worker    <none>           <none>
web-66b4c78b67-ph9r6   1/1     Running   0          97s     10.244.1.5   noeud-worker    <none>           <none>
web-66b4c78b67-xmnww   1/1     Running   0          97s     10.244.1.6   noeud-worker    <none>           <none>
web-66b4c78b67-zl94q   1/1     Running   0          7m37s   10.244.1.3   noeud-worker    <none>           <none>
```

Quarante secondes après le redémarrage, le nœud est `Ready` et ses taints ont disparu. Le
kubelet a arrêté les anciens conteneurs et confirmé leur suppression, et le StatefulSet a
seulement alors recréé `db-0`, avec une nouvelle adresse. Supprime ensuite le cluster
jetable et ses deux fichiers.

```bash
kind delete cluster --name noeud
rm noeud.yaml noeud.kubeconfig
unset KUBECONFIG
```

- `delete cluster --name noeud` : supprime les trois conteneurs qui jouaient les nœuds.
- `unset KUBECONFIG` : rend à `kubectl` ton kubeconfig habituel.

## Idée reçue

« Un nœud NotReady voit ses Pods redémarrer ailleurs en quelques secondes. » Il faut
50 secondes pour que le nœud soit déclaré injoignable, puis 300 secondes de toleration
avant que ses Pods soient marqués pour suppression : plus de cinq minutes en tout. Le
trafic, lui, est détourné dès la première minute par les EndpointSlices. Et un Pod de
StatefulSet n'est pas remplacé du tout tant que personne ne confirme que l'ancien est
arrêté.

## Relances probables

- **Comment raccourcir les cinq minutes ?** En déclarant une toleration
  `node.kubernetes.io/unreachable` avec un `tolerationSeconds` plus court dans le modèle
  de Pod. Trop court, chaque coupure réseau brève provoque une vague de recréations. Le
  mécanisme des tolerations est dans [[sched-taints-tolerations]].
- **Le nœud est mort pour de bon. Comment libères-tu `db-0` ?** En posant le taint
  `node.kubernetes.io/out-of-service` sur le nœud, qui force la suppression de ses Pods
  et le détachement des volumes, ou en supprimant le Pod avec `--force` après avoir
  vérifié que la machine est éteinte. Le blocage en Terminating est aussi traité dans
  [[dbg-terminating-finalizer]].
- **Par où commences-tu le diagnostic du nœud ?** `kubectl describe node` pour les
  conditions, puis sur la machine `systemctl status kubelet` et le journal du kubelet,
  puis containerd, le disque et le réseau vers l'API server.

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/nodes/#node-controller — Nodes, section « Node controller » : la condition `Ready` passe à `Unknown` quand le nœud est injoignable, le contrôle a lieu toutes les cinq secondes.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : `--node-monitor-grace-period`, 50 secondes par défaut.
- #link https://kubernetes.io/docs/concepts/architecture/leases/ — Leases : le kubelet renouvelle le Lease de son nœud dans `kube-node-lease`, et le control plane lit `renewTime`.
- #link https://kubernetes.io/docs/reference/node/node-status/#heartbeats — Node Status, section « Heartbeats » : le kubelet met à jour son Lease toutes les 10 secondes.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : les taints `unreachable` et la toleration ajoutée automatiquement avec `tolerationSeconds=300`, illimitée pour les DaemonSets.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/ — Force Delete StatefulSet Pods : un Pod de StatefulSet sur un nœud injoignable n'est pas supprimé sans confirmation, et la suppression forcée est une décision de l'administrateur.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown — Node Shutdowns, section « Non-graceful node shutdown handling » : le taint `node.kubernetes.io/out-of-service` force la suppression des Pods et le détachement des volumes.
