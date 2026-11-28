---
id: sched-topology-spread
titre: "Comment répartir les réplicas d'une application entre plusieurs zones ?"
niveau: 3
tags: [topologie, repartition, zones, disponibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais `topologySpreadConstraints`, que tu sais calculer un écart
entre zones, et que tu mesures ce que coûte `DoNotSchedule` le jour où une zone est
indisponible. La réponse qui l'inquiète s'arrête à « je mets maxSkew à 1 » sans dire ce
qui arrive aux Pods qui ne peuvent plus respecter la règle.

## Réponse en 30 secondes

J'utilise `topologySpreadConstraints` dans le modèle de Pod. Une contrainte nomme un label
de nœud, par exemple la zone, un sélecteur qui dit quels Pods compter, et `maxSkew`,
l'écart maximal toléré entre la zone la plus chargée et la moins chargée. Le champ
`whenUnsatisfiable` fixe la sévérité. Avec `DoNotSchedule`, la contrainte filtre : un Pod
qui dépasserait l'écart reste `Pending`. Avec `ScheduleAnyway`, elle ne fait que noter :
le scheduler préfère la zone la moins remplie mais place toujours le Pod. Le piège est la
zone en panne ou cordonnée : elle compte encore dans le calcul, donc `DoNotSchedule` peut
bloquer une montée en charge au pire moment. Et la règle n'est vérifiée qu'au placement,
rien ne rééquilibre ensuite.

## Comprendre

Dans le laboratoire, chaque worker est dans sa zone : `zone-a`, `zone-b`, `zone-c`. Un
Deployment `strict` de six réplicas porte une contrainte sur `topology.kubernetes.io/zone`
avec `maxSkew: 1` et `DoNotSchedule`. Les Pods se répartissent à deux par zone. Tu
cordonnes ensuite `kubebank-worker3`, ce qui ferme `zone-c` aux nouveaux Pods, et tu
demandes neuf réplicas. Huit tournent, le neuvième reste `Pending`.

```diagram
type: blocks
caption: L'écart se mesure par rapport à la zone la moins remplie, même quand elle est fermée. Le neuvième Pod n'a plus aucune zone où aller.
nodes:
  - {id: za, label: zone-a, sub: "3 Pods", at: [1, 2]}
  - {id: zb, label: zone-b, sub: "3 Pods", at: [3, 2]}
  - {id: zc, label: zone-c, sub: "2 Pods, nœud cordonné", at: [2, 1], style: accent}
  - {id: p, label: "Pod n° 9", sub: "Pending", at: [2, 2], style: ext}
edges:
  - p --> za: 4 − 2 > maxSkew
  - p --> zb: 4 − 2 > maxSkew
  - p --> zc: fermée
```

Le calcul est le suivant. Le scheduler compte, dans chaque domaine, les Pods qui
correspondent au `labelSelector` de la contrainte. Un domaine est l'ensemble des nœuds qui
partagent la même valeur du label nommé par `topologyKey`. Pour un nœud candidat, l'écart
vaut le nombre de Pods qu'aurait son domaine une fois le nouveau Pod placé, moins le
minimum constaté sur l'ensemble des domaines. Si cet écart dépasse `maxSkew`, le nœud est
écarté. Avec six Pods à deux par zone, le minimum vaut 2 et chaque zone peut monter à 3.

La zone cordonnée fausse ce calcul. Par défaut, les taints des nœuds sont ignorés quand
le scheduler dresse la liste des domaines, et un nœud cordonné n'est qu'un nœud tainté.
`zone-c` reste donc dans le calcul avec ses deux Pods, et le minimum reste bloqué à 2. Les
zones a et b montent à trois Pods, puis le neuvième se heurte partout au même mur : un
quatrième Pod en `zone-a` ou `zone-b` donnerait un écart de 2, et `zone-c` est fermée. Une
zone fermée qui ne contient encore aucun Pod bloque plus tôt, puisque le minimum vaut
alors zéro : les autres zones n'acceptent qu'un Pod chacune.

Deux réglages évitent cette impasse. `whenUnsatisfiable: ScheduleAnyway` transforme la
contrainte en préférence : le Deployment `souple` de l'expérience place ses six Pods à
trois par zone ouverte. `nodeTaintsPolicy: Honor`, stable depuis la v1.33, garde la
contrainte dure mais retire du calcul les nœuds dont le Pod ne tolère pas les taints, donc la zone cordonnée.

La contrainte est lue au placement, jamais après. Quand tu rouvres `zone-c`, le Pod en
attente de `strict` s'y place, mais `souple` reste à trois, trois, zéro : aucun de ses
Pods n'est en attente, donc le scheduler n'a rien à faire. Une réduction du nombre de
réplicas peut aussi déséquilibrer les zones, parce que la contrainte s'applique aux Pods
qui arrivent et pas au choix de ceux qui partent.

Plusieurs contraintes se combinent par « et », par exemple une par zone et une par nœud.
Enfin, le sélecteur doit correspondre aux labels du Pod lui-même, sinon le Pod ne se
compte pas et la répartition ne veut plus rien dire.

## Vérifie-le toi-même

Crée `strict` et compte ses Pods par nœud, donc par zone.

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: strict
spec:
  replicas: 6
  selector:
    matchLabels:
      app: strict
  template:
    metadata:
      labels:
        app: strict
    spec:
      topologySpreadConstraints:
      - maxSkew: 1
        topologyKey: topology.kubernetes.io/zone
        whenUnsatisfiable: DoNotSchedule
        labelSelector:
          matchLabels:
            app: strict
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/strict
kubectl -n demo-sched get pods -l app=strict --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
```

- `-n demo-sched` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-l app=strict` : ne liste que les Pods qui portent ce label.
- `--no-headers` : retire la ligne d'en-tête, pour que le comptage ne la prenne pas.
- `-o custom-columns=NODE:.spec.nodeName` : n'affiche que le nœud de chaque Pod.
- `sort | uniq -c` : trie les lignes puis compte les lignes identiques ; `-c` affiche le
  compte devant chaque valeur.

```console
      2 kubebank-worker
      2 kubebank-worker2
      2 kubebank-worker3
```

Ferme `zone-c` en cordonnant son seul nœud, puis demande neuf réplicas. Prédis combien
tourneront.

```bash
kubectl cordon kubebank-worker3
kubectl -n demo-sched scale deployment strict --replicas=9
kubectl -n demo-sched get pods -l app=strict --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
kubectl -n demo-sched get events --field-selector reason=FailedScheduling -o custom-columns=MESSAGE:.message
```

- `kubectl cordon` : marque le nœud comme fermé aux nouveaux Pods, sans toucher à ceux
  qui y tournent.
- `--replicas=9` : le nouveau nombre de Pods voulu.
- `--field-selector reason=FailedScheduling` : ne garde que les échecs de placement.

```console
      3 kubebank-worker
      3 kubebank-worker2
      2 kubebank-worker3
      1 <none>
MESSAGE
0/4 nodes are available: 1 node(s) had untolerated taint(s), 1 node(s) were unschedulable, 2 node(s) didn't match pod topology spread constraints. preemption: 0/4 nodes are available: 2 No preemption victims found for incoming pod, 2 Preemption is not helpful for scheduling.
```

Le message compte les quatre nœuds : le control plane et son taint, le nœud cordonné, et
deux nœuds refusés par la contrainte de répartition. Crée maintenant `souple`, identique
à un mot près : `ScheduleAnyway`.

```bash
kubectl apply -n demo-sched -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: souple
spec:
  replicas: 6
  selector:
    matchLabels:
      app: souple
  template:
    metadata:
      labels:
        app: souple
    spec:
      topologySpreadConstraints:
      - maxSkew: 1
        topologyKey: topology.kubernetes.io/zone
        whenUnsatisfiable: ScheduleAnyway
        labelSelector:
          matchLabels:
            app: souple
      containers:
      - name: pause
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [pause]
EOF
kubectl -n demo-sched rollout status deployment/souple
kubectl -n demo-sched get pods -l app=souple --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
```

```console
      3 kubebank-worker
      3 kubebank-worker2
```

Les six Pods tournent, sur deux zones. Rouvre le nœud, attends quelques secondes, et
compte de nouveau les deux Deployments. Prédis lequel des deux change.

```bash
kubectl uncordon kubebank-worker3
sleep 5
kubectl -n demo-sched get pods -l app=strict --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
kubectl -n demo-sched get pods -l app=souple --no-headers -o custom-columns=NODE:.spec.nodeName | sort | uniq -c
```

- `kubectl uncordon` : rouvre le nœud aux nouveaux Pods.
- `sleep 5` : laisse au scheduler le temps de retenter le Pod en attente.

```console
node/kubebank-worker3 uncordoned
      3 kubebank-worker
      3 kubebank-worker2
      3 kubebank-worker3
      3 kubebank-worker
      3 kubebank-worker2
```

`strict` avait un Pod en attente, qui a pris la place libérée. `souple` n'en avait pas et
reste absent de `zone-c`. Supprime le namespace ; le nœud est déjà rouvert.

```bash
kubectl delete namespace demo-sched
```

## Idée reçue

« Avec maxSkew à 1, mes réplicas sont toujours équilibrés entre les zones. » La contrainte
est un critère de placement, pas un état maintenu. Elle s'applique au Pod qui arrive, en
comptant les Pods présents à cet instant. Une zone qui revient, une réduction de réplicas
ou une série de Pods placés pendant une panne laissent un déséquilibre que le scheduler ne
corrige pas : `souple` l'a montré en restant sur deux zones. Rééquilibrer demande de
recréer des Pods, à la main ou avec un outil comme le descheduler.

## Relances probables

- **`DoNotSchedule` ou `ScheduleAnyway` en production ?** `DoNotSchedule` garantit la
  répartition au prix de Pods `Pending` quand un domaine manque de place ou est fermé.
  `ScheduleAnyway` garantit le placement au prix d'une répartition approximative. Un
  compromis possible est `DoNotSchedule` avec `nodeTaintsPolicy: Honor`, pour qu'un nœud
  cordonné ne bloque pas le calcul.
- **Pourquoi pas une anti-affinité ?** L'anti-affinité requise autorise un seul Pod par
  domaine, donc trois réplicas au plus sur trois zones. La contrainte de répartition
  accepte autant de Pods qu'on veut et borne seulement l'écart, voir [[sched-pod-affinity]].
- **Pendant un rollout, les anciens Pods comptent-ils ?** Oui, tant qu'ils correspondent
  au sélecteur, ce qui fausse la répartition de la nouvelle version. Le champ
  `matchLabelKeys` avec la clé `pod-template-hash`, en beta et actif par défaut depuis la
  v1.27, limite le compte aux Pods de la même révision du Deployment.
- **Qui corrige un déséquilibre apparu après coup ?** Personne dans Kubernetes lui-même.
  C'est le rôle du descheduler, décrit dans [[sched-descheduler]].

## Sources

- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#spread-constraint-definition — Pod Topology Spread Constraints, section « Spread constraint definition » : `maxSkew` et le minimum global, `whenUnsatisfiable`, `matchLabelKeys`, et les valeurs par défaut `Honor` pour `nodeAffinityPolicy` et `Ignore` pour `nodeTaintsPolicy`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#example-one-topologyspreadconstraint — Pod Topology Spread Constraints, section « Example: one topology spread constraint » : le calcul de l'écart sur un exemple et l'effet de `ScheduleAnyway`.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#known-limitations — Pod Topology Spread Constraints, section « Known limitations » : la contrainte n'est pas maintenue quand des Pods sont retirés, et un Pod qui ne correspond pas à son propre sélecteur ne se compte pas.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/#comparison-with-podaffinity-podantiaffinity — Pod Topology Spread Constraints, section « Comparison with podAffinity and podAntiAffinity » : une anti-affinité requise n'admet qu'un Pod par domaine.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-nodes-by-condition — Taints and Tolerations, section « Taint Nodes by Condition » : le taint `node.kubernetes.io/unschedulable`, que porte un nœud cordonné.
- #link https://kubernetes.io/docs/reference/scheduling/config/#scheduling-plugins — Scheduler Configuration, section « Scheduling plugins » : le plugin `PodTopologySpread` agit au filtrage et à la notation.
