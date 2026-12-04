---
id: sched-filtrer-noter
titre: "Comment le scheduler choisit-il le nœud d'un Pod ?"
niveau: 1
tags: [scheduler, filtrage, scoring]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les deux temps de la décision, filtrer puis noter, et que tu
sais ce que le scheduler regarde vraiment. La réponse qui l'inquiète est « il prend le nœud
le moins chargé » : elle oublie le filtrage et confond les requests avec la consommation.

## Réponse en 30 secondes

Le scheduler surveille les Pods qui n'ont pas encore de nœud et les traite un par un, en
deux temps. Il filtre d'abord : il écarte tous les nœuds qui ne peuvent pas accueillir le
Pod, parce qu'ils manquent de ressources, portent un taint que le Pod ne tolère pas ou ne
correspondent pas à ses contraintes. Il note ensuite les nœuds qui restent, selon plusieurs
critères pondérés, et retient le mieux noté, au hasard en cas d'égalité. Il écrit enfin sa
décision dans l'API, dans le champ `spec.nodeName` du Pod : c'est le binding. Si aucun nœud
ne passe le filtrage, le Pod reste `Pending` et le scheduler publie un événement qui donne
la raison du refus de chaque nœud.

## Comprendre

Dans le laboratoire, tu crées un Deployment `web` de six réplicas sur un cluster de quatre
nœuds. Les six Pods se retrouvent à deux par worker, et aucun ne va sur
`kubebank-control-plane`. Personne n'a écrit cette répartition : elle sort des deux temps de
la décision du scheduler, que le schéma résume pour un Pod.

```diagram
type: blocks
caption: Le filtrage élimine les nœuds impossibles, la notation classe ceux qui restent, et le binding écrit le résultat dans le Pod.
nodes:
  - {id: pod, label: Pod web, sub: "spec.nodeName vide", at: [1, 1], style: ext}
  - {id: filtre, label: 1. Filtrer, sub: "le nœud peut-il l'accueillir ?", at: [2, 1], style: accent}
  - {id: note, label: 2. Noter, sub: "lequel est le meilleur ?", at: [3, 1]}
  - {id: bind, label: 3. Binding, sub: "écrit spec.nodeName", at: [4, 1]}
  - {id: cp, label: control-plane, sub: "écarté : taint NoSchedule", at: [2, 2], style: muted}
  - {id: w, label: "worker et worker3", sub: "moins bien notés ou tirage perdu", at: [3, 2], style: muted}
  - {id: w2, label: worker2, sub: "nœud retenu", at: [4, 2]}
edges:
  - pod -> filtre: 4 nœuds
  - filtre -> note: 3 nœuds
  - note -> bind: 1 nœud
  - filtre --> cp
  - note --> w
  - bind --> w2
```

Le **filtrage** répond par oui ou par non, nœud par nœud. Un nœud est écarté dès qu'un seul
critère échoue : la somme des requests déjà placées sur lui, plus celles du Pod, dépasse ce
qu'il offre ; il porte un taint, c'est-à-dire une marque de rejet, que le Pod ne tolère
pas ; ses labels ne correspondent pas au `nodeSelector` du Pod ; un port demandé par le Pod
y est déjà pris. Ici, le nœud du control plane porte le taint
`node-role.kubernetes.io/control-plane:NoSchedule`, posé par kubeadm, donc il est éliminé
pour les six Pods. Les nœuds qui passent tous les filtres sont dits faisables.

La notation ne s'applique qu'aux nœuds faisables. Plusieurs critères donnent chacun une
note à chaque nœud, le scheduler les additionne avec un poids par critère, et le total le
plus élevé gagne. Les critères par défaut favorisent le nœud dont les ressources demandées
sont les moins engagées, celui qui a déjà l'image du conteneur, celui qui respecte les
préférences du Pod, et la répartition des Pods d'un même Deployment entre les nœuds. C'est
ce dernier groupe de critères qui donne deux Pods par worker. En cas d'égalité, le
scheduler tire au sort.

Le scheduler raisonne sur les **requests** déclarées, jamais sur la consommation mesurée.
Un nœud dont les Pods ne consomment presque rien mais dont les requests remplissent la
capacité est plein pour lui. À l'inverse, un Pod sans requests ne réserve rien : le filtre
du CPU et de la mémoire ne l'arrête pas, même sur un nœud saturé.

La décision s'enregistre par le binding, qui remplit `spec.nodeName`. Le scheduler ne
contacte pas le nœud : le kubelet du nœud retenu observe l'API, voit le Pod qui lui est
attribué et le démarre. Le scheduler ne revient pas non plus sur une décision. Une fois le
Pod lié à un nœud, il y reste jusqu'à sa suppression, même si un meilleur nœud apparaît.

Quand le filtrage ne laisse aucun nœud, le Pod reste dans la phase `Pending`, sans nœud. Le
scheduler publie alors un événement `FailedScheduling` qui compte les nœuds écartés par
raison, et il réessaiera quand le cluster aura changé.

## Vérifie-le toi-même

Regarde d'abord les taints des quatre nœuds, puis prédis où iront six Pods sans aucune
contrainte.

```bash
kubectl get nodes -o custom-columns='NODE:.metadata.name,TAINT:.spec.taints[*].key,EFFECT:.spec.taints[*].effect'
```

- `-o custom-columns='...'` : n'affiche que le nom du nœud, la clé de ses taints et leur
  effet ; les apostrophes protègent les crochets du shell.

```console
NODE                     TAINT                                   EFFECT
kubebank-control-plane   node-role.kubernetes.io/control-plane   NoSchedule
kubebank-worker          <none>                                  <none>
kubebank-worker2         <none>                                  <none>
kubebank-worker3         <none>                                  <none>
```

```bash
kubectl create namespace demo-sched
kubectl -n demo-sched create deployment web --replicas=6 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get pods --sort-by=.spec.nodeName -o custom-columns=POD:.metadata.name,NODE:.spec.nodeName
```

- `-n demo-sched` : travaille dans le namespace `demo-sched`.
- `--replicas=6` : six Pods identiques.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--sort-by=.spec.nodeName` : trie les Pods par nœud.
- `-o custom-columns=...` : n'affiche que le nom du Pod et le nœud choisi par le scheduler.

```console
POD                    NODE
web-65fdcb68bd-2spvj   kubebank-worker
web-65fdcb68bd-2tlxn   kubebank-worker
web-65fdcb68bd-4vkts   kubebank-worker2
web-65fdcb68bd-kwksn   kubebank-worker2
web-65fdcb68bd-b5r2r   kubebank-worker3
web-65fdcb68bd-n5txh   kubebank-worker3
```

Le filtrage a retiré le nœud du control plane, la notation a réparti le reste. Chaque
décision a laissé un événement signé du scheduler.

```bash
kubectl -n demo-sched get events --field-selector reason=Scheduled \
  -o custom-columns=SOURCE:.reportingComponent,MESSAGE:.message
```

- `--field-selector reason=Scheduled` : ne garde que les événements dont la raison est
  `Scheduled`.
- `-o custom-columns=...` : affiche le composant qui a émis l'événement et son message.

```console
SOURCE              MESSAGE
default-scheduler   Successfully assigned demo-sched/web-65fdcb68bd-2spvj to kubebank-worker
default-scheduler   Successfully assigned demo-sched/web-65fdcb68bd-2tlxn to kubebank-worker
default-scheduler   Successfully assigned demo-sched/web-65fdcb68bd-4vkts to kubebank-worker2
default-scheduler   Successfully assigned demo-sched/web-65fdcb68bd-b5r2r to kubebank-worker3
default-scheduler   Successfully assigned demo-sched/web-65fdcb68bd-kwksn to kubebank-worker2
default-scheduler   Successfully assigned demo-sched/web-65fdcb68bd-n5txh to kubebank-worker3
```

Crée maintenant un Pod qu'aucun nœud ne peut accueillir : il réserve mille cœurs. Prédis sa
phase et ce que dira le scheduler.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: trop-gros
spec:
  containers:
  - name: pause
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: [pause]
    resources:
      requests:
        cpu: "1000"
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```bash
kubectl -n demo-sched get pod trop-gros -o custom-columns=POD:.metadata.name,PHASE:.status.phase,NODE:.spec.nodeName
kubectl -n demo-sched get events --field-selector involvedObject.name=trop-gros \
  -o custom-columns=REASON:.reason,MESSAGE:.message
```

- `--field-selector involvedObject.name=trop-gros` : ne garde que les événements qui
  concernent ce Pod.

```console
POD         PHASE     NODE
trop-gros   Pending   <none>
REASON             MESSAGE
FailedScheduling   0/4 nodes are available: 1 node(s) had untolerated taint(s), 3 Insufficient cpu. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Le message se lit comme le compte rendu du filtrage : sur quatre nœuds, un est écarté par
son taint et trois par le manque de CPU. Aucun n'arrive à la notation. Supprime le
namespace pour finir.

```bash
kubectl delete namespace demo-sched
```

## Idée reçue

« Le scheduler place le Pod sur le nœud le moins chargé. » Il ne mesure pas la charge. Le
filtre des ressources compare les requests du Pod à ce qui reste de la capacité du nœud une
fois retirées les requests des Pods déjà placés, et la note par défaut favorise le nœud
dont la part de requests engagées est la plus faible. Un nœud dont le processeur est à
100 % à cause de Pods sans requests paraît vide au scheduler, et il continuera d'y envoyer
des Pods.

## Relances probables

- **Que se passe-t-il si aucun nœud ne convient ?** Le Pod reste `Pending` et le scheduler
  publie un événement `FailedScheduling` qui donne une raison par groupe de nœuds. La
  lecture de ce message est détaillée dans [[sched-pod-pending]].
- **Peut-on court-circuiter le scheduler ?** Oui, en remplissant soi-même `spec.nodeName`.
  Le scheduler ignore alors le Pod et le kubelet du nœud nommé tente de le lancer, sans
  aucun filtrage : c'est réservé aux schedulers maison et aux cas particuliers.
- **Comment influencer le choix ?** Par des contraintes que le filtrage applique, comme
  [[sched-nodeselector]] et [[sched-taints-tolerations]], ou par des préférences que la
  notation prend en compte, comme dans [[sched-node-affinity]].
- **Le scheduler déplace-t-il un Pod quand le cluster change ?** Non, sa décision est prise
  une fois, à la création du Pod. La raison et l'outil qui comble ce manque sont dans
  [[sched-descheduler]].

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/#kube-scheduler-implementation — Kubernetes Scheduler, section « Node selection in kube-scheduler » : les deux étapes, filtrage puis notation, le tirage au sort en cas d'égalité et le binding.
- #link https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins — Scheduler Configuration, section « Scheduling plugins » : la liste des critères de filtrage et de notation actifs par défaut, dont `NodeResourcesFit`, `TaintToleration`, `ImageLocality` et `PodTopologySpread`.
- #link https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/#how-pods-with-resource-requests-are-scheduled — Resource Management for Pods and Containers, section « How Pods with resource requests are scheduled » : le scheduler compare la somme des requests à la capacité du nœud, même si la consommation réelle est faible.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/#node-role-kubernetes-io-control-plane-taint — Well-Known Labels, Annotations and Taints : le taint `node-role.kubernetes.io/control-plane:NoSchedule` que kubeadm pose sur les nœuds du control plane.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/#nodename — Assigning Pods to Nodes, section « nodeName » : un Pod dont `nodeName` est rempli est ignoré par le scheduler.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#internal-default-constraints — Pod Topology Spread Constraints, section « Built-in default constraints » : les contraintes de répartition souples que le scheduler applique par défaut aux Pods d'un même workload.
