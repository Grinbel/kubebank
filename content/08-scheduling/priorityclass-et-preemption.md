---
id: sched-priorite-preemption
titre: "À quoi sert une PriorityClass, et comment se déroule une préemption ?"
niveau: 3
tags: [priorityclass, preemption, eviction, scheduler]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'une priorité change concrètement : l'ordre dans la file
d'attente, puis le droit d'expulser des Pods moins prioritaires quand aucun nœud ne
convient. Il attend le déroulé d'une préemption et ses limites. La réponse qui l'inquiète
confond la priorité avec les classes de QoS, ou croit qu'un PodDisruptionBudget protège à
coup sûr de la préemption.

## Réponse en 30 secondes

Une PriorityClass est un objet de portée cluster qui associe un nom à un entier. Un Pod la
désigne par `priorityClassName`, et l'admission recopie l'entier dans `spec.priority`. Cet
entier sert deux fois. Dans la file du scheduler, les Pods en attente sont triés par
priorité décroissante. Et quand un Pod ne passe le filtrage sur aucun nœud, le scheduler
cherche un nœud où le retrait de Pods strictement moins prioritaires suffirait à le
placer : c'est la préemption. Il inscrit ce nœud dans `status.nominatedNodeName` du Pod en
attente, supprime les victimes, qui gardent leur délai d'arrêt normal, puis place le Pod
une fois la place libérée. Sans PriorityClass, un Pod a la priorité zéro.

## Comprendre

Dans le laboratoire, un Deployment `batch` de trois réplicas utilise la classe
`sched-basse`, de valeur 100. Pour que l'expérience ne dépende pas de la taille de ta
machine, chaque Pod réserve le port 8080 de son nœud avec `hostPort` : un nœud n'a qu'un
port 8080, donc il n'offre qu'une place, et les trois workers sont pleins. Tu crées
ensuite un Pod `critique`, de classe `sched-haute` et de valeur 100000, qui demande le
même port. Aucun nœud ne passe le filtrage, et le scheduler préempte.

```diagram
type: sequence
caption: La préemption a lieu dans le scheduler, après un filtrage sans résultat. Le Pod prioritaire attend la fin de l'arrêt de la victime avant d'être lié au nœud.
actors: [kube-apiserver, kube-scheduler, kubelet]
steps:
  - "kube-apiserver -> kube-scheduler: watch : critique, priorité 100000"
  - "note kube-scheduler: filtrage : 0 nœud sur 4"
  - "kube-scheduler => kube-scheduler: quel nœud, quelles victimes ?"
  - "kube-scheduler -> kube-apiserver: critique : nominatedNodeName"
  - "kube-scheduler -> kube-apiserver: victime : DisruptionTarget, suppression"
  - "kube-apiserver -> kubelet: watch : Pod batch à arrêter"
  - "note kubelet: preStop, SIGTERM, délai de grâce"
  - "== le port est libre =="
  - "kube-scheduler -> kube-apiserver: binding : critique sur le nœud"
  - "kube-apiserver -> kubelet: watch : Pod critique à lancer"
```

À l'étape 2, le scheduler se pose une question par nœud : si je retirais tous les Pods de
priorité inférieure à celle du Pod en attente, passerait-il le filtrage ici ? Les nœuds où
la réponse est non sont abandonnés. C'est le sens de « Preemption is not helpful for
scheduling » dans les messages : sur le nœud du control plane, le refus vient d'un taint,
et supprimer des Pods n'y change rien. Parmi les nœuds restants, le scheduler choisit
celui dont les victimes ont la priorité la plus basse, et ne retire que les Pods
nécessaires.

Les étapes 3 à 5 expliquent le délai que tu observeras. La victime n'est pas tuée : elle
est supprimée comme par `kubectl delete`, avec son hook `preStop` et son délai de grâce,
ici dix secondes d'attente. Pendant ce temps, le Pod prioritaire reste `Pending` avec le
nœud visé dans `nominatedNodeName`. Ce champ est une réservation et non une décision : si
une place se libère ailleurs entre-temps, ou si un Pod encore plus prioritaire arrive, le
scheduler peut changer d'avis. La victime reçoit avant sa suppression une condition
`DisruptionTarget` de raison `PreemptionByScheduler`, qu'un Job peut reconnaître dans sa
politique d'échec pour ne pas compter cet arrêt comme une erreur de l'application.

La suite montre que la préemption déplace le problème sans le résoudre. Le ReplicaSet de
`batch` recrée aussitôt le Pod perdu. Ce remplaçant a la priorité 100, il ne trouve aucune
place, et il n'a personne à expulser puisque tous les autres Pods ont une priorité égale
ou supérieure. Il reste `Pending` jusqu'à ce qu'un nœud se libère ou s'ajoute.

Trois réglages encadrent le mécanisme. Le champ `preemptionPolicy: Never` d'une
PriorityClass donne la priorité dans la file sans le droit d'expulser. Les valeurs
ouvertes aux utilisateurs s'arrêtent à un milliard : au-dessus se trouvent les deux
classes livrées avec Kubernetes, `system-cluster-critical` et `system-node-critical`. Et
comme n'importe qui peut écrire `priorityClassName` dans un Pod, un ResourceQuota limité à
une classe de priorité réserve les classes hautes aux namespaces qui en ont besoin.

## Vérifie-le toi-même

Crée les deux classes et regarde celles qui existent déjà.

```bash
kubectl apply -f - <<'EOF'
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: sched-basse
value: 100
description: "Traitements interruptibles."
---
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: sched-haute
value: 100000
description: "Services qui doivent trouver une place."
EOF
kubectl get priorityclasses
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
NAME                      VALUE        GLOBAL-DEFAULT   AGE   PREEMPTIONPOLICY
sched-basse               100          false            0s    PreemptLowerPriority
sched-haute               100000       false            0s    PreemptLowerPriority
system-cluster-critical   2000000000   false            21m   PreemptLowerPriority
system-node-critical      2000001000   false            21m   PreemptLowerPriority
```

Remplis les trois workers avec `batch`. Le hook `preStop` fait durer l'arrêt de chaque
Pod dix secondes, pour que tu aies le temps d'observer la préemption.

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: batch
spec:
  replicas: 3
  selector:
    matchLabels:
      app: batch
  template:
    metadata:
      labels:
        app: batch
    spec:
      priorityClassName: sched-basse
      terminationGracePeriodSeconds: 20
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
        ports:
        - containerPort: 8080
          hostPort: 8080
        lifecycle:
          preStop:
            sleep:
              seconds: 10
EOF
kubectl -n demo-sched rollout status deployment/batch
kubectl -n demo-sched get pods -o custom-columns=POD:.metadata.name,PRIORITY:.spec.priority,STATUS:.status.phase,NODE:.spec.nodeName
```

- `-n demo-sched` : le namespace de travail.
- `-o custom-columns=...` : affiche le nom du Pod, l'entier de priorité recopié par
  l'admission, la phase et le nœud.

```console
POD                      PRIORITY   STATUS    NODE
batch-746bc77b97-6pdcj   100        Running   kubebank-worker2
batch-746bc77b97-87mgt   100        Running   kubebank-worker3
batch-746bc77b97-ssh8s   100        Running   kubebank-worker
```

Crée le Pod prioritaire, attends trois secondes et liste les Pods. Prédis l'état de
`critique` et celui des Pods `batch`.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: critique
spec:
  priorityClassName: sched-haute
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    ports:
    - containerPort: 8080
      hostPort: 8080
EOF
sleep 3
kubectl -n demo-sched get pods -o wide
```

- `sleep 3` : laisse trois secondes au scheduler pour choisir sa victime.
- `-o wide` : ajoute les colonnes du nœud et du nœud nominé, `NOMINATED NODE`.

```console
NAME                     READY   STATUS        RESTARTS   AGE   IP            NODE               NOMINATED NODE    READINESS GATES
batch-746bc77b97-6pdcj   1/1     Running       0          4s    10.244.3.33   kubebank-worker2   <none>            <none>
batch-746bc77b97-87mgt   1/1     Running       0          4s    10.244.2.29   kubebank-worker3   <none>            <none>
batch-746bc77b97-ssh8s   1/1     Terminating   0          4s    10.244.1.36   kubebank-worker    <none>            <none>
batch-746bc77b97-zsx5p   0/1     Pending       0          3s    <none>        <none>             <none>            <none>
critique                 0/1     Pending       0          3s    <none>        <none>             kubebank-worker   <none>
```

Tout le mécanisme est sur cet écran. Une victime est en cours d'arrêt, `critique` attend
avec `kubebank-worker` pour nœud nominé, et le ReplicaSet a déjà créé un remplaçant, qui
attend lui aussi. Lis la condition posée sur la victime avant qu'elle disparaisse.

```bash
kubectl -n demo-sched get pods -l app=batch -o custom-columns='POD:.metadata.name,DISRUPTION:.status.conditions[?(@.type=="DisruptionTarget")].reason,MESSAGE:.status.conditions[?(@.type=="DisruptionTarget")].message'
```

- `-l app=batch` : ne liste que les Pods du Deployment `batch`.
- `-o custom-columns='...'` : l'expression `[?(@.type=="DisruptionTarget")]` retient la
  condition de ce type, dont on affiche la raison et le message.

```console
POD                      DISRUPTION              MESSAGE
batch-746bc77b97-6pdcj   <none>                  <none>
batch-746bc77b97-87mgt   <none>                  <none>
batch-746bc77b97-ssh8s   PreemptionByScheduler   default-scheduler: preempting to accommodate a higher priority pod
batch-746bc77b97-zsx5p   <none>                  <none>
```

Attends vingt secondes, le temps que la victime termine, puis regarde l'état final et les
événements du scheduler.

```bash
sleep 20
kubectl -n demo-sched get pods -o custom-columns=POD:.metadata.name,PRIORITY:.spec.priority,STATUS:.status.phase,NODE:.spec.nodeName
kubectl -n demo-sched get events --field-selector reason=Preempted \
  -o custom-columns=SOURCE:.reportingComponent,POD:.involvedObject.name,MESSAGE:.message
kubectl -n demo-sched get events --field-selector reason=FailedScheduling \
  -o custom-columns=POD:.involvedObject.name,MESSAGE:.message
```

- `sleep 20` : laisse à la victime le temps de finir son arrêt, et à `critique` celui de
  démarrer.
- `--field-selector reason=...` : ne garde que les événements de cette raison.

```console
POD                      PRIORITY   STATUS    NODE
batch-746bc77b97-6pdcj   100        Running   kubebank-worker2
batch-746bc77b97-87mgt   100        Running   kubebank-worker3
batch-746bc77b97-zsx5p   100        Pending   <none>
critique                 100000     Running   kubebank-worker
SOURCE              POD                      MESSAGE
default-scheduler   batch-746bc77b97-ssh8s   Preempted by pod 9f23cc55-ebba-418e-93d6-e51b3cef104a on node kubebank-worker
POD                      MESSAGE
batch-746bc77b97-zsx5p   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't have free ports for the requested pod ports. preemption: 0/4 nodes are available: 1 Preemption is not helpful for scheduling, 3 No preemption victims found for incoming pod.
critique                 0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 node(s) didn't have free ports for the requested pod ports. preemption: found a potential placement for pod on node kubebank-worker, preempting 1 victims
```

Les deux messages `FailedScheduling` commencent pareil et finissent à l'opposé. Pour
`critique`, la préemption a trouvé un nœud et une victime. Pour le remplaçant de `batch`,
« No preemption victims found » : aucun Pod n'est moins prioritaire que lui. Supprime le
namespace et les deux classes, qui sont des objets de portée cluster.

```bash
kubectl delete namespace demo-sched
kubectl delete priorityclass sched-basse sched-haute
```

## Idée reçue

« Un PodDisruptionBudget empêche la préemption de mes Pods. » Le scheduler en tient
compte du mieux qu'il peut, sans garantie. Il cherche d'abord des victimes dont
l'expulsion ne viole aucun budget. S'il n'en trouve pas, il préempte quand même, et les
Pods moins prioritaires partent malgré leur PodDisruptionBudget. La seule protection
réelle contre la préemption est la priorité elle-même : un Pod n'est jamais victime d'un
Pod de priorité égale ou inférieure.

## Relances probables

- **Quelle différence entre priorité et classe de QoS ?** Ce sont deux notions
  indépendantes. La priorité décide de l'ordre de placement et des victimes d'une
  préemption par le scheduler. La classe de QoS découle des requests et des limits. Le
  kubelet regarde aussi la priorité quand il évince des Pods d'un nœud sous pression, après
  avoir vérifié si le Pod dépasse ses requests. Les classes de QoS sont expliquées dans
  [[res-qos]], l'éviction par le kubelet dans [[res-eviction]].
- **Comment passer devant les autres sans expulser personne ?** Avec une PriorityClass
  dont `preemptionPolicy` vaut `Never`. Le Pod est en tête de file et prend la première
  place qui se libère d'elle-même.
- **Que se passe-t-il si le Pod prioritaire a une affinité envers une des victimes
  possibles ?** Retirer la victime rendrait l'affinité impossible à satisfaire, donc le
  scheduler ne préempte pas sur ce nœud. La documentation recommande de n'avoir d'affinité
  qu'envers des Pods de priorité égale ou supérieure, voir [[sched-pod-affinity]].
- **Quel lien avec le budget d'interruption d'une application ?** Voir [[sched-pdb]], qui
  détaille ce qu'un PodDisruptionBudget bloque vraiment.

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/#priorityclass — Pod Priority and Preemption, section « PriorityClass » : l'objet, la borne d'un milliard, les deux classes système et leurs valeurs, `globalDefault` et la priorité zéro par défaut.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/#preemption — Pod Priority and Preemption, section « Preemption » : le déclenchement après un placement impossible, `nominatedNodeName`, le délai de grâce des victimes, le respect « best effort » des PodDisruptionBudgets et le cas de l'affinité.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/#non-preempting-priority-class — Pod Priority and Preemption, section « Non-preempting PriorityClass » : `preemptionPolicy: Never`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/#interactions-of-pod-priority-and-qos — Pod Priority and Preemption, section « Interactions between Pod priority and quality of service » : priorité et QoS sont indépendantes, et le kubelet utilise la priorité pour l'éviction sous pression.
- #link https://kubernetes.io/docs/concepts/workloads/pods/disruptions/#pod-disruption-conditions — Disruptions, section « Pod disruption conditions » : la condition `DisruptionTarget` et sa raison `PreemptionByScheduler`.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/#resource-quota-per-priorityclass — Resource Quotas, section « PriorityClass scope » : un quota qui ne s'applique qu'aux Pods d'une classe de priorité donnée.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/scheduling-framework/#post-filter — Scheduling Framework, section « PostFilter » : la préemption est le plugin appelé quand le filtrage ne retient aucun nœud.
