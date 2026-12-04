---
id: wl-daemonset
titre: "Comment un DaemonSet décide-t-il sur quels nœuds tourner, et comment se met-il à jour ?"
niveau: 3
tags: [daemonset, tolerations, rollout]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais pourquoi un agent manque sur certains nœuds, et ce que risque le
cluster pendant la mise à jour d'un composant présent partout. La réponse qui inquiète
est « un DaemonSet tourne sur tous les nœuds », sans parler de taints ni de stratégie de
mise à jour.

## Réponse en 30 secondes

Un DaemonSet maintient un Pod sur chaque nœud éligible. Son contrôleur crée un Pod par
nœud en y inscrivant une affinité vers ce nœud précis, puis le scheduler l'y lie. Un nœud
est éligible s'il satisfait le `nodeSelector` ou l'affinité du modèle, et si le Pod tolère
ses taints. Le contrôleur ajoute d'office des tolérations pour les nœuds non prêts, sous
pression ou marqués non ordonnançables, mais pas pour les autres taints, comme celui du
control plane. La mise à jour est un rolling update nœud par nœud. Par
défaut, un seul Pod est indisponible à la fois, et l'ancien Pod est supprimé avant que le
nouveau soit créé : chaque nœud perd donc son agent un court instant.

## Comprendre

Le laboratoire a quatre nœuds, et un DaemonSet `agent` créé sans aucun réglage y lance
trois Pods. La colonne `DESIRED` de `kubectl get daemonset` vaut 3 et non 4 : le
contrôleur a exclu de lui-même le nœud du control plane, celui qui héberge les composants
de pilotage du cluster, avant de créer quoi que ce soit.

```diagram
type: blocks
caption: Le DaemonSet crée un Pod pour chaque nœud éligible. Le nœud du control plane porte un taint que le modèle de Pod ne tolère pas, donc il n'est pas compté.
nodes:
  - {id: ds, label: DaemonSet agent, sub: "DESIRED 3", at: [2, 1], w: 2, style: accent}
  - {id: p0, label: aucun Pod, sub: "taint non toléré", at: [1, 2], style: muted}
  - {id: p1, label: Pod agent, sub: "affinité : worker", at: [2, 2]}
  - {id: p2, label: Pod agent, sub: "affinité : worker2", at: [3, 2]}
  - {id: p3, label: Pod agent, sub: "affinité : worker3", at: [4, 2]}
groups:
  - {label: "control-plane", from: [1, 2], to: [1, 2]}
  - {label: "worker", from: [2, 2], to: [2, 2]}
  - {label: "worker2", from: [3, 2], to: [3, 2]}
  - {label: "worker3", from: [4, 2], to: [4, 2]}
edges:
  - "ds -> p1"
  - "ds -> p2"
  - "ds -> p3"
```

Le contrôleur de DaemonSets parcourt la liste des nœuds. Pour chacun, il vérifie qu'un Pod
issu du modèle pourrait y tourner. Le nœud doit porter les étiquettes exigées par le
`nodeSelector` du modèle et respecter son affinité de nœud, une règle plus riche qui
restreint aussi les nœuds permis. Le Pod doit enfin tolérer les taints du nœud. Un taint est une marque posée
sur un nœud pour repousser les Pods, et une toleration est la déclaration, dans un Pod,
qu'il accepte cette marque. Pour chaque nœud retenu, le contrôleur crée un Pod dont
l'affinité de nœud désigne ce nœud par son nom. Le scheduler, le composant qui choisit le
nœud de chaque Pod, n'a alors plus qu'un candidat et y lie le Pod.

Le contrôleur ajoute aussi une série de tolérations que tu n'as pas écrites. Elles
couvrent les nœuds non prêts ou injoignables, les nœuds sous pression de disque, de
mémoire ou de processus, et les nœuds marqués non ordonnançables. La raison est qu'un
agent de nœud doit tourner précisément quand le nœud va mal. Un plugin réseau doit
démarrer sur un nœud qui n'est pas encore prêt, puisque c'est lui qui le rendra prêt. Ces
tolérations expliquent aussi pourquoi `kubectl drain`, qui vide un nœud de ses Pods avant
une maintenance, exige l'option
`--ignore-daemonsets` : un nœud fermé à l'ordonnancement garde ses Pods de DaemonSet, et
le contrôleur recréerait aussitôt ceux qu'on évincerait.

Les autres taints ne sont pas couverts, qu'ils viennent d'un administrateur ou de l'outil
d'installation. Le nœud du control plane porte
`node-role.kubernetes.io/control-plane:NoSchedule`, et un agent qui doit aussi y tourner
déclare lui-même la toleration correspondante. Dans l'autre sens, un
`nodeSelector` dans le modèle restreint le DaemonSet à un sous-ensemble, par exemple les
nœuds équipés d'un GPU.

La mise à jour suit `spec.updateStrategy`. La valeur par défaut est `RollingUpdate` avec
`maxUnavailable: 1` et `maxSurge: 0`. Le contrôleur supprime l'ancien Pod d'un nœud, crée
le nouveau, attend qu'il soit disponible, puis passe au nœud suivant. Comme le surplus
vaut zéro, le nœud reste sans agent entre la suppression et le démarrage. Mettre
`maxSurge` à un et `maxUnavailable` à zéro inverse l'ordre : le nouveau Pod démarre à
côté de l'ancien. Ce réglage ne convient pas à un agent qui réserve un port de l'hôte
avec `hostPort`. Sur le laboratoire, le nouveau Pod reste alors `Pending` : le scheduler
répond que le nœud n'a pas le port libre, puisque l'ancien Pod le tient encore, et le
rollout ne finit jamais. L'autre stratégie, `OnDelete`, ne remplace un Pod que lorsque tu
le supprimes toi-même.

## Vérifie-le toi-même

Crée un DaemonSet minimal. Avant de regarder, prédis la valeur de la colonne `DESIRED`
sur ce cluster de quatre nœuds.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: agent
spec:
  selector:
    matchLabels: {app: agent}
  template:
    metadata:
      labels: {app: agent}
    spec:
      containers:
      - name: agent
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        env:
        - {name: VERSION, value: "1"}
EOF
kubectl -n demo-wl rollout status daemonset/agent
kubectl -n demo-wl get daemonset agent
kubectl -n demo-wl get pods -o wide
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `rollout status` : attend que chaque nœud éligible ait son Pod prêt.
- `-o wide` : ajoute l'adresse IP et le nœud de chaque Pod.

```console
daemon set "agent" successfully rolled out
NAME    DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR   AGE
agent   3         3         3       3            3           <none>          1s
NAME          READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
agent-j6d57   1/1     Running   0          1s    10.244.1.150   kubebank-worker2   <none>           <none>
agent-sp9kx   1/1     Running   0          1s    10.244.2.151   kubebank-worker    <none>           <none>
agent-t247v   1/1     Running   0          1s    10.244.3.66    kubebank-worker3   <none>           <none>
```

Lis ce que le contrôleur a ajouté au premier Pod de la liste : ses tolérations, puis son
affinité.

```bash
kubectl -n demo-wl get pods -l app=agent \
  -o jsonpath='{range .items[0].spec.tolerations[*]}{.key}{"\t"}{.operator}{"\t"}{.effect}{"\n"}{end}'
kubectl -n demo-wl get pods -l app=agent -o jsonpath='{.items[0].spec.affinity}{"\n"}'
```

- `-l app=agent` : ne garde que les Pods portant cette étiquette.
- `-o jsonpath='{range ...}...{end}'` : parcourt les tolérations du premier Pod et affiche
  la clé, l'opérateur et l'effet de chacune, séparés par des tabulations.
- `-o jsonpath='{.items[0].spec.affinity}{"\n"}'` : affiche le champ `affinity` du même Pod.

```console
node.kubernetes.io/not-ready	Exists	NoExecute
node.kubernetes.io/unreachable	Exists	NoExecute
node.kubernetes.io/disk-pressure	Exists	NoSchedule
node.kubernetes.io/memory-pressure	Exists	NoSchedule
node.kubernetes.io/pid-pressure	Exists	NoSchedule
node.kubernetes.io/unschedulable	Exists	NoSchedule
{"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{"nodeSelectorTerms":[{"matchFields":[{"key":"metadata.name","operator":"In","values":["kubebank-worker2"]}]}]}}}
```

Le manifeste ne contenait ni toleration ni affinité : les six tolérations et l'affinité
vers `kubebank-worker2` viennent du contrôleur. Ajoute maintenant la toleration du control
plane. Le modèle de Pod change, donc un rolling update démarre.

```bash
kubectl -n demo-wl patch daemonset agent --type=merge \
  -p '{"spec":{"template":{"spec":{"tolerations":[{"key":"node-role.kubernetes.io/control-plane","operator":"Exists","effect":"NoSchedule"}]}}}}'
kubectl -n demo-wl rollout status daemonset/agent
kubectl -n demo-wl get events --field-selector involvedObject.kind=DaemonSet \
  --sort-by=.metadata.resourceVersion -o custom-columns=TIME:.lastTimestamp,REASON:.reason,MESSAGE:.message
```

- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet existant.
- `-p '...'` : le correctif, qui ajoute au modèle de Pod une toleration pour le taint du
  control plane.
- `--field-selector involvedObject.kind=DaemonSet` : ne garde que les événements du DaemonSet.
- `--sort-by=.metadata.resourceVersion` : les trie dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche l'heure, la raison et le message.

```console
TIME                   REASON             MESSAGE
2026-11-27T21:28:05Z   SuccessfulCreate   Created pod: agent-sp9kx
2026-11-27T21:28:05Z   SuccessfulCreate   Created pod: agent-j6d57
2026-11-27T21:28:05Z   SuccessfulCreate   Created pod: agent-t247v
2026-11-27T21:28:13Z   SuccessfulCreate   Created pod: agent-m2kzw
2026-11-27T21:28:18Z   SuccessfulDelete   Deleted pod: agent-sp9kx
2026-11-27T21:28:18Z   SuccessfulCreate   Created pod: agent-tjg4g
2026-11-27T21:28:18Z   SuccessfulDelete   Deleted pod: agent-j6d57
2026-11-27T21:28:18Z   SuccessfulCreate   Created pod: agent-8l8dn
2026-11-27T21:28:19Z   SuccessfulDelete   Deleted pod: agent-t247v
2026-11-27T21:28:19Z   SuccessfulCreate   Created pod: agent-gwg22
```

Deux choses se lisent. À 21:28:13, un quatrième Pod, `agent-m2kzw`, est créé : c'est celui
du control plane, devenu éligible. Dans ce relevé, rien d'autre ne bouge pendant les cinq
secondes où il démarre, parce qu'il compte comme le Pod indisponible autorisé. Si l'image
est déjà présente sur ce nœud, il est prêt presque aussitôt et tu ne verras pas de pause.
Ensuite chaque nœud est traité tour à tour, et toujours dans le même ordre : suppression de l'ancien Pod, puis
création du nouveau. Restreins enfin le DaemonSet à une zone.

```bash
kubectl -n demo-wl patch daemonset agent --type=merge \
  -p '{"spec":{"template":{"spec":{"nodeSelector":{"topology.kubernetes.io/zone":"zone-a"}}}}}'
kubectl -n demo-wl rollout status daemonset/agent
kubectl -n demo-wl get daemonset agent
kubectl -n demo-wl rollout history daemonset/agent
kubectl delete namespace demo-wl
```

- `-p '...'` : ajoute au modèle un `nodeSelector` sur l'étiquette de zone du laboratoire.
- `rollout history` : liste les révisions du modèle de Pod du DaemonSet.

```console
daemon set "agent" successfully rolled out
NAME    DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE   NODE SELECTOR                        AGE
agent   1         1         1       1            1           topology.kubernetes.io/zone=zone-a   26s
daemonset.apps/agent 
REVISION  CHANGE-CAUSE
1         <none>
2         <none>
3         <none>
```

`DESIRED` est tombé à 1 : seul `kubebank-worker` porte l'étiquette `zone-a`, et les Pods
des trois autres nœuds ont été supprimés. Le nœud du control plane n'a pas d'étiquette de
zone, donc la toleration ne suffit plus à l'y garder. Le DaemonSet a trois révisions, une
par modèle de Pod, ce qui permet un `kubectl rollout undo` comme pour un Deployment. La
suppression du namespace retire le DaemonSet des nœuds.

## Idée reçue

« Un DaemonSet tourne sur tous les nœuds. » Il tourne sur les nœuds éligibles, et la
différence produit des pannes discrètes. Un agent de logs sans toleration ne collecte rien
sur les nœuds du control plane ni sur un pool de nœuds dédié et protégé par un taint. Le
symptôme est un trou dans les tableaux de bord, pas une erreur. Le premier réflexe est de
comparer la colonne `DESIRED` au nombre de nœuds.

## Relances probables

- **Comment faire tourner un agent sur absolument tous les nœuds ?** En ajoutant au modèle
  une toleration sans clé, avec `operator: Exists`, qui accepte n'importe quel taint. Dans
  le laboratoire, `kindnet` et `kube-proxy` sont écrits ainsi, avec en plus la
  `priorityClassName` `system-node-critical` pour passer avant les Pods applicatifs.
  Les effets des taints et la syntaxe des tolérations sont détaillés dans
  [[sched-taints-tolerations]].
- **Pourquoi pas un Deployment avec une anti-affinité entre Pods ?** Parce que son nombre
  de réplicas est fixe. Un nœud ajouté ne recevrait pas d'agent, et un nœud retiré
  laisserait un Pod en attente. Le DaemonSet suit le nombre de nœuds sans intervention.
- **Quel est le risque de mettre à jour un plugin réseau en DaemonSet ?** Pendant le
  remplacement, le nœud n'a plus d'agent réseau en cours d'exécution. On garde donc
  `maxUnavailable` bas, on surveille le rollout, et on prépare le retour arrière. Le cas
  d'un rollout qui n'avance plus est traité dans [[wl-rollout-bloque]].
- **Comment un DaemonSet garde-t-il son historique ?** Dans des objets ControllerRevision,
  comme un StatefulSet, et non dans des ReplicaSets. Voir [[wl-statefulset-avance]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/daemonset/#how-daemon-pods-are-scheduled — DaemonSet, section « How Daemon Pods are scheduled » : le contrôleur crée un Pod par nœud éligible avec une affinité de nœud vers ce nœud, puis le scheduler le lie.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/daemonset/#taints-and-tolerations — DaemonSet, section « Taints and tolerations » : la liste des tolérations ajoutées automatiquement et leur raison d'être.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/daemonset/#running-pods-on-select-nodes — DaemonSet, section « Running Pods on select Nodes » : `nodeSelector` et affinité restreignent les nœuds visés.
- #link https://kubernetes.io/docs/tasks/manage-daemon/update-daemon-set/#daemonset-update-strategy — Perform a Rolling Update on a DaemonSet, section « DaemonSet Update Strategy » : les stratégies `OnDelete` et `RollingUpdate`, cette dernière par défaut.
- #link https://kubernetes.io/docs/tasks/manage-daemon/update-daemon-set/#performing-a-rolling-update — Perform a Rolling Update on a DaemonSet, section « Performing a Rolling Update » : `maxUnavailable` vaut 1 par défaut et `maxSurge` vaut 0.
- #link https://github.com/kubernetes/kubernetes/tree/v1.37.0/pkg/controller/daemon — Code du contrôleur de DaemonSets, v1.37.0 : dans `update.go`, la fonction `rollingUpdate` compte dans `maxUnavailable` un nouveau Pod qui n'est pas encore disponible, et ne supprime un ancien Pod que si cette borne le permet.
- #link https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/#use-kubectl-drain-to-remove-a-node-from-service — Safely Drain a Node, section « Use kubectl drain to remove a node from service » : l'option `--ignore-daemonsets` et le fait que le contrôleur recrée les Pods de DaemonSet malgré le nœud non ordonnançable.
- #link https://kubernetes.io/docs/tasks/manage-daemon/rollback-daemon-set/#understanding-daemonset-revisions — Perform a Rollback on a DaemonSet, section « Understanding DaemonSet revisions » : les révisions d'un DaemonSet sont des ControllerRevision.
