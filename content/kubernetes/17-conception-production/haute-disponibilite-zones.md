---
id: prod-ha-multi-zones
titre: "Comment conçois-tu la haute disponibilité d'une application sur trois zones ?"
niveau: 4
tags: [disponibilite, zones, scheduling, etcd]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu traites les quatre étages, control plane, Pods, stockage et trafic,
et pas seulement « trois réplicas ». Il attend surtout que tu aies pensé au jour où la
zone tombe : où vont les Pods, et y a-t-il de la place pour eux. La réponse qui l'inquiète
répartit les Pods et ne dit rien de la capacité restante.

## Réponse en 30 secondes

Je traite quatre étages. Le control plane a un membre par zone, sur trois zones, parce
qu'etcd exige une majorité : trois membres tolèrent la perte d'un seul, alors qu'avec deux
zones la perte de celle qui porte la majorité arrête tout. Les Pods sont répartis par une contrainte de répartition sur la clé de
zone, et je choisis `ScheduleAnyway` plutôt que `DoNotSchedule` quand la disponibilité
prime, sinon les Pods d'une zone perdue restent `Pending`. Le stockage est zonal : un Pod
avec un volume ne change pas de zone, donc une application à état réplique ses données
elle-même. Enfin la capacité : si une zone sur trois disparaît, les deux autres doivent
porter toute la charge, donc chaque zone tourne aux deux tiers au plus.

## Comprendre

Le laboratoire a trois workers, chacun étiqueté d'une zone différente par le label
`topology.kubernetes.io/zone` : `zone-a`, `zone-b`, `zone-c`. Un Deployment de six réplicas
muni d'une contrainte de répartition sur ce label place deux Pods par zone. Cette
répartition est l'étage le plus visible, et il y en a trois autres.

```diagram
type: blocks
caption: Une zone perdue emporte un membre du control plane, un tiers des Pods et les volumes de cette zone. Les deux zones restantes gardent la majorité d'etcd.
nodes:
  - {id: lb, label: load balancer, sub: "vérifie la santé", at: [2, 1], style: ext}
  - {id: cpa, label: control plane, sub: "API server, etcd", at: [1, 2]}
  - {id: cpb, label: control plane, sub: "API server, etcd", at: [2, 2]}
  - {id: cpc, label: control plane, sub: "API server, etcd", at: [3, 2], style: muted}
  - {id: wa, label: nœuds, sub: "2 Pods web", at: [1, 3]}
  - {id: wb, label: nœuds, sub: "2 Pods web", at: [2, 3]}
  - {id: wc, label: nœuds, sub: "2 Pods web", at: [3, 3], style: muted}
  - {id: va, label: volumes, sub: "zonaux", at: [1, 4], style: store}
  - {id: vb, label: volumes, sub: "zonaux", at: [2, 4], style: store}
  - {id: vc, label: volumes, sub: "zonaux", at: [3, 4], style: muted}
groups:
  - {label: "zone-a", from: [1, 2], to: [1, 4]}
  - {label: "zone-b", from: [2, 2], to: [2, 4]}
  - {label: "zone-c, perdue", from: [3, 2], to: [3, 4]}
edges:
  - lb -> cpa
  - lb -> cpb
  - lb --> cpc
  - wa -- va
  - wb -- vb
  - wc -- vc
```

Le control plane d'abord. La documentation recommande de répliquer chacun de ses
composants sur au moins trois zones. La raison est le quorum d'etcd : une écriture exige
la majorité des membres. Trois membres ont une majorité de deux et tolèrent une panne.
Deux zones seulement ne protègent pas : la zone qui porte deux membres sur trois emporte
la majorité avec elle. Kubernetes ne fournit pas non plus la bascule entre API servers :
il faut un load balancer avec contrôle de santé devant eux, comme le montre
[[ops-ha-control-plane]].

Les Pods ensuite. La contrainte `maxSkew: 1` avec `whenUnsatisfiable: DoNotSchedule`
garantit la répartition, mais elle se retourne contre toi le jour de la panne. Par défaut,
le scheduler continue de compter une zone dont les nœuds sont en panne, parce que
`nodeTaintsPolicy` vaut `Ignore`. Une fois ses Pods évincés, la zone perdue compte zéro
Pod, et l'écart maximal de un interdit d'en placer davantage ailleurs. Les Pods de
remplacement restent `Pending`, ce que l'expérience ci-dessous reproduit. Les autres
réglages de la contrainte sont décrits dans [[sched-topology-spread]].

Le délai compte aussi. Le contrôleur de nœuds déclare un nœud injoignable 50 secondes
après son dernier signal, puis le Pod y reste attaché cinq minutes de plus, la durée de la
tolérance ajoutée automatiquement, avant d'être évincé. Pendant ces six minutes environ, tu tournes avec les deux tiers des réplicas : c'est la capacité qu'il faut avoir
prévue.

Le stockage enfin. Un volume persistant est en général attaché à une zone, et le
scheduler ne place un Pod que dans la zone de son volume. Une base de données sur un seul
volume ne survit donc pas à la perte de sa zone, quelle que soit la contrainte de
répartition : la réplication doit se faire dans l'application. Le lien entre volume et
zone est détaillé dans [[sto-wait-for-first-consumer]].

| Critère | `DoNotSchedule` | `ScheduleAnyway` |
|---|---|---|
| Répartition en temps normal | garantie | recherchée, non garantie |
| Zone perdue | remplaçants `Pending` | remplaçants placés dans les zones restantes |
| Quand la choisir | un quorum par zone à ne jamais concentrer | un service sans état, où servir prime |

## Vérifie-le toi-même

Déploie six réplicas avec une contrainte stricte, puis compte les Pods par nœud. Chaque
worker du laboratoire est une zone.

```bash
kubectl create namespace demo-prod-zones
kubectl apply -n demo-prod-zones -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 6
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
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
EOF
kubectl -n demo-prod-zones rollout status deployment/web
kubectl -n demo-prod-zones get pods -l app=web -o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}' | sort | uniq -c
```

- `-n demo-prod-zones` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-l app=web` : ne garde que les Pods qui portent ce label.
- `-o jsonpath='{range .items[*]}{.spec.nodeName}{"\n"}{end}'` : affiche le nœud de chaque
  Pod, un par ligne.
- `uniq -c` : compte les lignes identiques ; `-c` ajoute le nombre devant chaque nœud.

```console
      2 kubebank-worker
      2 kubebank-worker2
      2 kubebank-worker3
```

Tu ne peux pas éteindre une zone sur un cluster partagé, mais tu peux reproduire le calcul
du scheduler. Le Deployment suivant s'interdit `zone-c` par une affinité, comme si ses
nœuds étaient en panne, et `nodeAffinityPolicy: Ignore` demande à la contrainte de compter
quand même cette zone, comme elle compte par défaut un nœud en panne. Prédis combien de
Pods démarrent.

```bash
kubectl apply -n demo-prod-zones -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web-sans-c
spec:
  replicas: 6
  selector:
    matchLabels: {app: web-sans-c}
  template:
    metadata:
      labels: {app: web-sans-c}
    spec:
      affinity:
        nodeAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            nodeSelectorTerms:
              - matchExpressions:
                  - {key: topology.kubernetes.io/zone, operator: NotIn, values: [zone-c]}
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          nodeAffinityPolicy: Ignore
          labelSelector:
            matchLabels: {app: web-sans-c}
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          command: ["/agnhost", "netexec", "--http-port=8080"]
EOF
kubectl -n demo-prod-zones get pods -l app=web-sans-c -o custom-columns=POD:.metadata.name,STATUS:.status.phase,NODE:.spec.nodeName
```

- `-o custom-columns=...` : affiche le nom du Pod, sa phase et son nœud.

```console
POD                           STATUS    NODE
web-sans-c-5945d69fcc-5tsdt   Pending   <none>
web-sans-c-5945d69fcc-ckxmd   Pending   <none>
web-sans-c-5945d69fcc-ddrlf   Running   kubebank-worker2
web-sans-c-5945d69fcc-fjvl4   Running   kubebank-worker
web-sans-c-5945d69fcc-k2prp   Pending   <none>
web-sans-c-5945d69fcc-rgx7l   Pending   <none>
```

Deux Pods sur six. La zone interdite compte zéro Pod, donc chacune des deux autres ne peut
en recevoir qu'un. Passe la contrainte en `ScheduleAnyway`, attends une vingtaine de
secondes que les anciens Pods disparaissent, puis recompte.

```bash
kubectl -n demo-prod-zones patch deployment web-sans-c --type=json -p '[{"op":"replace","path":"/spec/template/spec/topologySpreadConstraints/0/whenUnsatisfiable","value":"ScheduleAnyway"}]'
kubectl -n demo-prod-zones rollout status deployment/web-sans-c --timeout=60s
kubectl -n demo-prod-zones get pods -l app=web-sans-c -o jsonpath='{range .items[*]}{.status.phase}{" "}{.spec.nodeName}{"\n"}{end}' | sort | uniq -c
kubectl delete namespace demo-prod-zones
```

- `--type=json` : le patch est une liste d'opérations JSON Patch ; `-p` en donne le contenu,
  ici le remplacement d'un seul champ.
- `--timeout=60s` : `rollout status` échoue si le rollout dure plus d'une minute.

```console
      3 Running kubebank-worker
      3 Running kubebank-worker2
```

## Idée reçue

« Deux zones, c'est déjà de la haute disponibilité. » Pour les Pods sans état, oui. Pour
le control plane, non : etcd a besoin d'une majorité, et avec deux zones l'une d'elles
porte forcément la majorité des membres. Si elle tombe, le cluster perd son quorum, et la
zone survivante ne peut plus rien écrire. Le tableau de tolérance d'etcd le dit autrement :
deux membres ne tolèrent aucune panne, pas plus qu'un seul.

## Relances probables

- **Que fait le contrôleur de nœuds quand une zone entière tombe ?** Il évince les Pods au
  rythme normal, un nœud toutes les dix secondes par défaut. Il ralentit, ou s'arrête sur
  un cluster de 50 nœuds au plus, quand une partie seulement de la zone est en panne, à
  partir de 55 % de nœuds malsains. Il cesse toute éviction si toutes les zones paraissent
  en panne à la fois, signe d'un problème de réseau côté control plane.
- **Pourquoi pas une anti-affinité entre Pods plutôt qu'une contrainte de répartition ?**
  Une anti-affinité stricte interdit deux Pods dans la même zone : au-delà de trois
  réplicas, le quatrième reste `Pending`. La contrainte de répartition équilibre un nombre
  quelconque de réplicas.
- **Et si le control plane lui-même est perdu ?** Les applications continuent de servir,
  mais plus rien n'est réparé, comme le détaille [[arch-panne-control-plane]].
- **Comment survivre à la perte de la région ?** Un cluster ne s'étend pas sur plusieurs
  régions : c'est le sujet de [[prod-multi-clusters-regions]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre la capacité. Sur trois zones, la perte d'une zone retire un
tiers des nœuds, donc la charge de chaque zone restante passe de 100 à 150 % de sa valeur
normale. Soit chaque zone tourne aux deux tiers au plus, ce qui revient à payer 50 % de
capacité en plus du besoin, soit un autoscaler de nœuds doit trouver cette capacité au
moment où tous les clients de la zone la demandent en même temps. Elle distingue les six
minutes environ d'attente avant l'éviction des Pods, pendant lesquelles seuls les réplicas déjà
en place servent, du temps de démarrage des remplaçants. Elle règle `nodeTaintsPolicy:
Honor` ou `ScheduleAnyway` en connaissance de cause, et elle teste la perte d'une zone en
préproduction plutôt que de la supposer.

## Sources

- #link https://kubernetes.io/docs/setup/best-practices/multiple-zones/ — Running in multiple zones : répliquer chaque composant du control plane sur au moins trois zones, l'absence de résilience entre zones pour les API servers, et les volumes persistants liés à une zone par le prédicat `NoVolumeZoneConflict`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#spread-constraint-definition — Pod Topology Spread Constraints, section « Spread constraint definition » : `maxSkew`, `whenUnsatisfiable`, `nodeAffinityPolicy` (défaut `Honor`) et `nodeTaintsPolicy` (défaut `Ignore`).
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#known-limitations — Pod Topology Spread Constraints, section « Known limitations » : les Pods des nœuds portant un taint sont comptés, et le scheduler ne connaît que les zones qui ont au moins un nœud.
- #link https://kubernetes.io/docs/concepts/architecture/nodes/#rate-limits-on-eviction — Nodes, section « Rate limits on eviction » : taux d'éviction de 0,1 nœud par seconde, seuil de 0,55 de nœuds malsains par zone, arrêt des évictions quand toutes les zones sont malsaines.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : la tolérance de 300 secondes ajoutée automatiquement, qui garde un Pod cinq minutes sur un nœud injoignable.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : `--node-monitor-grace-period` vaut 50 s par défaut, délai avant qu'un nœud muet soit marqué injoignable.
- #link https://etcd.io/docs/v3.7/faq/#what-is-failure-tolerance — etcd FAQ, section « What is failure tolerance? » : le tableau taille, majorité, tolérance ; trois membres tolèrent une panne, deux n'en tolèrent aucune.
- #link https://kubernetes.io/docs/reference/labels-annotations-taints/#topologykubernetesiozone — Well-Known Labels, Annotations and Taints, entrée `topology.kubernetes.io/zone` : le label de zone posé sur les nœuds et les volumes.
