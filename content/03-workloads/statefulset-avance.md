---
id: wl-statefulset-avance
titre: "Comment mets-tu à jour un StatefulSet sans exposer tous les Pods d'un coup, et que deviennent ses volumes ?"
niveau: 4
tags: [statefulset, rollout, pvc]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a déjà mis à jour une base ou un broker en production. Il
attend le champ `partition`, la différence entre l'ordre de création et l'ordre de mise à
jour, et un avis sur la suppression automatique des volumes. La réponse qui inquiète
applique à un StatefulSet les réflexes d'un Deployment.

## Réponse en 30 secondes

Un StatefulSet se met à jour un Pod à la fois, du plus grand ordinal au plus petit, en
attendant que chacun soit prêt. Pour limiter le risque, je fixe
`updateStrategy.rollingUpdate.partition` : seuls les Pods d'ordinal supérieur ou égal à
cette valeur reçoivent la nouvelle version. Je mets à jour le dernier Pod, je l'observe,
puis j'abaisse la partition par paliers. `podManagementPolicy: Parallel` lève l'ordre pour
la création et la suppression, sans toucher à l'identité des Pods. Les volumes, eux,
survivent par défaut à la réduction et à la suppression du StatefulSet.
`persistentVolumeClaimRetentionPolicy` permet de les faire supprimer dans l'un ou l'autre
cas, ce que je réserve aux environnements jetables.

## Comprendre

Dans le laboratoire, un StatefulSet `db` a quatre Pods, de `db-0` à `db-3`. Le numéro de
chaque Pod s'appelle son ordinal. Avec
`partition: 3`, un changement du modèle de Pod ne remplace que `db-3`. Les trois autres
gardent l'ancienne révision. Si tu supprimes `db-0` à ce moment, il est recréé à
l'ancienne révision, et non à la nouvelle : la partition est une frontière que le
contrôleur respecte aussi pour les Pods qu'il recrée.

```diagram
type: blocks
caption: Avec partition 3, seul le Pod d'ordinal 3 passe à la nouvelle révision. Abaisser la partition fait avancer la mise à jour vers les petits ordinaux, un Pod à la fois.
nodes:
  - {id: sts, label: StatefulSet db, sub: "partition: 3", at: [2, 1], w: 2}
  - {id: p0, label: db-0, sub: "révision 1", at: [1, 2], style: muted}
  - {id: p1, label: db-1, sub: "révision 1", at: [2, 2], style: muted}
  - {id: p2, label: db-2, sub: "révision 1", at: [3, 2], style: muted}
  - {id: p3, label: db-3, sub: "révision 2", at: [4, 2], style: accent}
groups:
  - {label: "ordinal < partition : inchangés", from: [1, 2], to: [3, 2]}
edges:
  - "sts => p3: mis à jour"
```

Le contrôleur suit deux révisions du modèle de Pod. Chaque version du modèle est
enregistrée dans un objet ControllerRevision, et chaque Pod porte l'étiquette
`controller-revision-hash` de la révision dont il est issu. Le statut du StatefulSet
expose `currentRevision`, l'ancienne, et `updateRevision`, la nouvelle. Pendant une mise à
jour, le contrôleur parcourt les Pods du plus grand ordinal au plus petit. Il supprime
celui qui n'est pas à la révision voulue, le recrée, attend qu'il soit prêt, puis passe
au suivant. C'est l'inverse de l'ordre de création : le Pod 0, souvent le premier membre
du cluster applicatif, est donc touché en dernier.

La partition transforme ce parcours en déploiement par paliers. Elle sert de canary pour
une application à état : un seul membre reçoit la nouvelle version, tu vérifies qu'il
rejoint le cluster applicatif et réplique correctement, puis tu continues. Elle sert aussi
de frein de sécurité. Une partition égale au nombre de réplicas fige tous les Pods, quel
que soit le modèle appliqué.

`podManagementPolicy` règle une autre question : l'ordre à la création et à la
suppression. Avec la valeur par défaut, `OrderedReady`, quatre Pods démarrent l'un après
l'autre. Avec `Parallel`, ils sont créés tous ensemble, ce qui raccourcit le démarrage
d'un grand ensemble dont les membres n'ont pas besoin les uns des autres pour démarrer.
Les mises à jour restent progressives dans les deux cas. Leur largeur se règle par
`rollingUpdate.maxUnavailable`, qui vaut un par défaut. Ce champ est en bêta et actif par
défaut dans Kubernetes 1.37.

Les volumes suivent une troisième règle. Par défaut, les PersistentVolumeClaims, ou PVC,
les demandes de stockage créées pour chaque Pod à partir de `volumeClaimTemplates`,
ne sont jamais supprimés par le StatefulSet. Le champ
`persistentVolumeClaimRetentionPolicy`, stable depuis Kubernetes 1.32, porte deux
réglages. `whenScaled: Delete` supprime le PVC d'un Pod retiré par une réduction.
`whenDeleted: Delete` supprime tous les PVC quand le StatefulSet est supprimé. Le
mécanisme est le lien de propriété : le contrôleur inscrit le StatefulSet, ou le Pod
condamné, comme propriétaire du PVC, et le garbage collector, le contrôleur qui supprime
les objets dont le propriétaire a disparu, fait le reste une fois le Pod arrêté. La politique ne joue que dans ces deux cas. Un Pod perdu avec son nœud et
recréé retrouve toujours son volume.

## Vérifie-le toi-même

Crée un StatefulSet de quatre Pods en mode `Parallel`, avec la suppression des volumes
activée dans les deux cas. Prédis l'écart entre les heures de création des quatre Pods.

```bash
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  clusterIP: None
  selector: {app: db}
  ports:
  - {name: http, port: 8080}
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 4
  podManagementPolicy: Parallel
  persistentVolumeClaimRetentionPolicy:
    whenScaled: Delete
    whenDeleted: Delete
  selector:
    matchLabels: {app: db}
  template:
    metadata:
      labels: {app: db}
    spec:
      containers:
      - name: db
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["netexec", "--http-port=8080"]
        env:
        - {name: VERSION, value: "1"}
        readinessProbe:
          httpGet: {path: /healthz, port: 8080}
        volumeMounts:
        - {name: data, mountPath: /data}
  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests: {storage: 64Mi}
EOF
kubectl -n demo-wl rollout status statefulset/db
kubectl -n demo-wl get pods \
  -o 'custom-columns=POD:.metadata.name,CREATED:.metadata.creationTimestamp,REVISION:.metadata.labels.controller-revision-hash'
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `rollout status` : attend que tous les Pods du StatefulSet soient prêts.
- `-o 'custom-columns=...'` : affiche le nom de chaque Pod, son heure de création et
  l'étiquette de la révision dont il est issu.

```console
partitioned roll out complete: 4 new pods have been updated...
POD    CREATED                REVISION
db-0   2026-11-27T21:37:27Z   db-79c666d887
db-1   2026-11-27T21:37:27Z   db-79c666d887
db-2   2026-11-27T21:37:27Z   db-79c666d887
db-3   2026-11-27T21:37:27Z   db-79c666d887
```

Les quatre Pods sont créés dans la même seconde : c'est l'effet de `Parallel`. Cette
commande `get pods` sert de témoin dans toute la suite : relance-la après chaque étape,
les sorties affichées en viennent. Pose maintenant la partition à 3, puis change le
modèle de Pod.

```bash
kubectl -n demo-wl patch statefulset db --type=merge \
  -p '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":3}}}}'
kubectl -n demo-wl set env statefulset/db VERSION=2
kubectl -n demo-wl rollout status statefulset/db
```

- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet existant.
- `-p '...'` : le correctif, qui fixe la partition à l'ordinal 3.
- `set env ... VERSION=2` : change une variable du modèle de Pod, ce qui crée une
  nouvelle révision.

```console
partitioned roll out complete: 1 new pods have been updated...
POD    CREATED                REVISION
db-0   2026-11-27T21:37:27Z   db-79c666d887
db-1   2026-11-27T21:37:27Z   db-79c666d887
db-2   2026-11-27T21:37:27Z   db-79c666d887
db-3   2026-11-27T21:37:39Z   db-7cc89bf546
```

Un seul Pod a changé de révision, et la commande annonce le rollout terminé. Supprime
`db-0`, qui est sous la partition, et prédis la révision de son remplaçant.

```bash
kubectl -n demo-wl delete pod db-0
kubectl -n demo-wl rollout status statefulset/db
kubectl -n demo-wl get controllerrevisions
```

- `controllerrevisions` : les objets dans lesquels le StatefulSet garde chaque version de
  son modèle de Pod.

```console
POD    CREATED                REVISION
db-0   2026-11-27T21:37:47Z   db-79c666d887
db-1   2026-11-27T21:37:27Z   db-79c666d887
db-2   2026-11-27T21:37:27Z   db-79c666d887
db-3   2026-11-27T21:37:39Z   db-7cc89bf546
NAME            CONTROLLER            REVISION   AGE
db-79c666d887   statefulset.apps/db   1          21s
db-7cc89bf546   statefulset.apps/db   2          12s
```

Le nouveau `db-0`, créé à 21:37:47, porte encore l'ancienne révision. Abaisse la partition
à zéro pour terminer la mise à jour, et regarde l'ordre des heures de création.

```bash
kubectl -n demo-wl patch statefulset db --type=merge \
  -p '{"spec":{"updateStrategy":{"rollingUpdate":{"partition":0}}}}'
kubectl -n demo-wl rollout status statefulset/db
```

```console
POD    CREATED                REVISION
db-0   2026-11-27T21:37:53Z   db-7cc89bf546
db-1   2026-11-27T21:37:51Z   db-7cc89bf546
db-2   2026-11-27T21:37:49Z   db-7cc89bf546
db-3   2026-11-27T21:37:39Z   db-7cc89bf546
```

`db-2` est recréé à 21:37:49, `db-1` à 21:37:51 et `db-0` à 21:37:53 : un Pod à la fois,
par ordinal décroissant, alors même que la création initiale était parallèle. Élargis la
mise à jour à deux Pods à la fois, puis déclenche une troisième révision.

```bash
kubectl -n demo-wl patch statefulset db --type=merge \
  -p '{"spec":{"updateStrategy":{"rollingUpdate":{"maxUnavailable":2}}}}'
kubectl -n demo-wl set env statefulset/db VERSION=3
kubectl -n demo-wl rollout status statefulset/db
```

- `-p '...'` : le correctif, qui autorise deux Pods indisponibles pendant une mise à jour.

```console
POD    CREATED                REVISION
db-0   2026-11-27T21:38:03Z   db-6c4fc97997
db-1   2026-11-27T21:38:03Z   db-6c4fc97997
db-2   2026-11-27T21:38:01Z   db-6c4fc97997
db-3   2026-11-27T21:38:01Z   db-6c4fc97997
```

Les Pods avancent cette fois par paires : `db-3` et `db-2` ensemble, puis `db-1` et
`db-0`. Passe aux volumes. Lis le propriétaire de chaque PVC, réduis le StatefulSet à deux
Pods, attends quelques secondes et relis.

```bash
kubectl -n demo-wl get pvc \
  -o 'custom-columns=PVC:.metadata.name,OWNER-KIND:.metadata.ownerReferences[0].kind,OWNER:.metadata.ownerReferences[0].name'
kubectl -n demo-wl scale statefulset db --replicas=2
```

- `-o 'custom-columns=...'` : affiche le nom de chaque PVC et le premier propriétaire
  inscrit dans ses `ownerReferences`.
- `--replicas=2` : retire les deux Pods de plus grand ordinal.

```console
PVC         OWNER-KIND    OWNER
data-db-0   StatefulSet   db
data-db-1   StatefulSet   db
data-db-2   StatefulSet   db
data-db-3   StatefulSet   db
statefulset.apps/db scaled
PVC         OWNER-KIND    OWNER
data-db-0   StatefulSet   db
data-db-1   StatefulSet   db
```

Chaque PVC appartient au StatefulSet, ce qui prépare la suppression en cascade demandée
par `whenDeleted: Delete`. Les PVC de `db-2` et `db-3` ont disparu avec leurs Pods, comme
le demande `whenScaled: Delete`. Supprime enfin le StatefulSet, attends quelques secondes
et liste les PVC.

```bash
kubectl -n demo-wl delete statefulset db
kubectl -n demo-wl get pvc
kubectl delete namespace demo-wl
```

```console
statefulset.apps "db" deleted from demo-wl namespace
No resources found in demo-wl namespace.
```

Il ne reste aucun PVC. Dans [[wl-statefulset]], la même suppression sans politique
laissait les trois PVC en place.

## Idée reçue

« `podManagementPolicy: Parallel` accélère les mises à jour. » Ce champ ne concerne que la
création et la suppression des Pods lors d'un changement d'échelle. L'expérience le
montre : le StatefulSet était en `Parallel`, et sa mise à jour a quand même remplacé les
Pods un par un, dans l'ordre. C'est `maxUnavailable` qui élargit une mise à
jour, et la politique `Parallel` lui permet alors de traiter plusieurs Pods de front.

## Relances probables

- **Que se passe-t-il si le Pod mis à jour ne devient jamais prêt ?** Le rollout s'arrête
  sur lui, ce qui est le but. Avec `OrderedReady`, corriger le modèle ne suffit pas : le
  contrôleur attend que le Pod cassé soit prêt avant d'y toucher. Il faut corriger le
  modèle puis supprimer ce Pod à la main, comme le décrit la documentation.
- **Comment revenir en arrière ?** Avec `kubectl rollout undo statefulset/db`, qui
  réapplique le modèle d'une ControllerRevision précédente. La logique est celle de
  [[wl-rollback]], avec les mêmes limites sur ce qui n'est pas dans le modèle de Pod.
- **Existe-t-il une stratégie `Recreate` pour les StatefulSets ?** Elle apparaît en alpha
  dans Kubernetes 1.37, derrière la feature gate `StatefulSetRecreateStrategy`, désactivée
  par défaut. Les deux stratégies utilisables sans réglage du cluster restent
  `RollingUpdate` et `OnDelete`.
- **À qui appartient un PVC quand la politique vaut `Retain` ?** À personne : il n'a pas
  d'`ownerReferences`, donc le garbage collector ne le touche jamais. Le mécanisme est
  détaillé dans [[wl-garbage-collection]].

## Ce qui distingue une réponse senior

Une réponse senior traite la partition comme un outil de pilotage, pas comme une option.
Elle décrit la séquence réelle : partition au nombre de réplicas avant toute modification,
application du nouveau modèle, descente d'un cran, vérification de l'état de réplication
côté application, puis la suite. Elle sait que c'est exactement ce qu'un opérateur de
base de données automatise, et que la readiness probe ne remplace pas ce contrôle, parce
qu'un membre peut répondre sans avoir rattrapé son retard. Elle garde `Retain` en
production et explique pourquoi : avec `whenDeleted: Delete`, un `kubectl delete` ou la
désinstallation d'un chart Helm emporte les données, sous réserve de la politique de
récupération du volume lui-même. Enfin elle vérifie le statut des champs récents sur la
version du cluster. `maxUnavailable` a été désactivé par défaut de la 1.35.4 à la 1.36 à
cause d'un bogue, puis réactivé en 1.37.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#partitions — StatefulSets, section « Partitioned rolling updates » : seuls les Pods d'ordinal supérieur ou égal à la partition sont mis à jour, et un Pod d'ordinal inférieur supprimé est recréé à l'ancienne version.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#rolling-updates — StatefulSets, section « Rolling Updates » : mise à jour un Pod à la fois, du plus grand ordinal au plus petit, en attendant l'état prêt.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#pod-management-policies — StatefulSets, section « Pod Management Policies » : `OrderedReady` par défaut, `Parallel` pour créer et supprimer les Pods ensemble, et son effet avec `maxUnavailable`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#maximum-unavailable-pods — StatefulSets, section « Maximum unavailable Pods » : le champ `maxUnavailable`, sa valeur par défaut de 1 et son statut bêta.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention — StatefulSets, section « PersistentVolumeClaim retention » : les réglages `whenDeleted` et `whenScaled`, la valeur `Retain` par défaut, le mécanisme par `ownerReferences`, et les cas où la politique ne s'applique pas.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#forced-rollback — StatefulSets, section « Forced rollback » : avec `OrderedReady`, un Pod cassé doit être supprimé à la main après correction du modèle.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#revision-history — StatefulSets, section « Revision history » : les ControllerRevision et le retour arrière.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#update-strategies — StatefulSets, section « Update strategies » : `OnDelete`, `RollingUpdate`, et `Recreate` sous feature gate.
- #link https://kubernetes.io/blog/2026/08/26/kubernetes-v1-37-release/ — Kubernetes v1.37 : `maxUnavailable` des StatefulSets réactivé par défaut après un bogue observé en 1.36 (la page des feature gates, que suit la réponse, fait commencer la désactivation à la 1.35.4), et nouvelle stratégie `Recreate` en alpha.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : les étapes de `MaxUnavailableStatefulSet`, `StatefulSetAutoDeletePVC` et `StatefulSetRecreateStrategy` selon la version.
