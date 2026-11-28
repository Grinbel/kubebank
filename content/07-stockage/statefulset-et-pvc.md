---
id: sto-statefulset-pvc
titre: "Comment un StatefulSet gère-t-il son stockage ? Que deviennent les PVC au scale down et à la suppression ?"
niveau: 3
tags: [statefulset, pvc, volumeclaimtemplates]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le comportement par défaut, qui surprend dans les deux
sens : des données qu'on croyait supprimées et qui restent, des volumes qu'on paie encore
des mois après. Il attend aussi le réglage qui change ce défaut. La réponse qui l'inquiète
est « les PVC sont supprimés avec le StatefulSet ».

## Réponse en 30 secondes

Un StatefulSet crée un PVC par réplica, à partir du modèle `volumeClaimTemplates`. Le nom
du claim est stable : `data-bd-0` appartient au Pod `bd-0`, et ce Pod le retrouve chaque
fois qu'il est recréé, sur le même nœud ou sur un autre. Par défaut, ni le scale down ni la
suppression du StatefulSet ne suppriment les PVC : Kubernetes préfère garder des données
plutôt que de les purger. Un scale up réutilise donc les anciens claims, avec leurs anciennes
données, et les volumes inutiles se nettoient à la main. Le champ
`persistentVolumeClaimRetentionPolicy`, stable depuis Kubernetes 1.32, change cela : ses
deux réglages `whenScaled` et `whenDeleted` valent `Retain` par défaut et peuvent passer à
`Delete`.

## Comprendre

Dans le laboratoire, un StatefulSet `bd` de trois réplicas déclare un modèle de claim
nommé `data`. Trois PVC apparaissent : `data-bd-0`, `data-bd-1`, `data-bd-2`. On réduit à
un réplica : les Pods `bd-2` puis `bd-1` disparaissent, les trois PVC sont toujours là. On
remonte à trois : `bd-2` revient, et son fichier journal contient deux lignes de démarrage,
la preuve qu'il a retrouvé son ancien volume. On supprime le StatefulSet : plus aucun Pod,
toujours trois PVC.

```diagram
type: blocks
caption: Après un scale down à un réplica, les Pods bd-1 et bd-2 n'existent plus, mais leurs PVC restent et attendent leur retour.
nodes:
  - {id: sts, label: StatefulSet bd, sub: "replicas: 1", at: [2, 1], style: accent}
  - {id: p0, label: Pod bd-0, at: [1, 2]}
  - {id: p1, label: Pod bd-1, sub: "supprimé", at: [2, 2], style: muted}
  - {id: p2, label: Pod bd-2, sub: "supprimé", at: [3, 2], style: muted}
  - {id: c0, label: PVC data-bd-0, at: [1, 3], style: store}
  - {id: c1, label: PVC data-bd-1, sub: "conservé", at: [2, 3], style: store}
  - {id: c2, label: PVC data-bd-2, sub: "conservé", at: [3, 3], style: store}
edges:
  - sts -> p0: crée
  - p0 -> c0: monte
  - p1 --> c1: au retour
  - p2 --> c2: au retour
```

Un Deployment donne à tous ses Pods le même manifeste, donc le même claim : ses réplicas
partagent un seul volume, ou n'en ont pas. Un StatefulSet donne à chaque Pod une identité,
un numéro d'ordre, et le modèle `volumeClaimTemplates` produit un claim par numéro. Le
nom suit toujours la même forme, le nom du modèle, celui du StatefulSet, puis le numéro.
C'est ce nom fixe qui fait le lien : le contrôleur ne mémorise rien, il recrée le Pod
`bd-2` avec un volume qui cite le claim `data-bd-2`, et crée ce claim seulement s'il
n'existe pas.

La conservation par défaut découle d'un choix écrit dans la documentation : la sécurité
des données vaut plus qu'une purge automatique. Elle a deux conséquences pratiques. Les
volumes des réplicas retirés continuent d'exister, et d'être facturés chez un fournisseur
de cloud, jusqu'à ce que quelqu'un supprime leurs PVC. Et un réplica qui revient après un
scale up reprend des données anciennes. Pour une base répliquée, cela veut dire un membre
qui redémarre avec un état périmé : la façon dont le logiciel le rattrape est à vérifier
avant de compter sur un scale up.

Le champ `persistentVolumeClaimRetentionPolicy` rend ce comportement réglable. `whenScaled`
s'applique aux claims des réplicas retirés par une baisse de `replicas`, `whenDeleted` à
tous les claims quand le StatefulSet est supprimé. Avec `Delete`, le contrôleur inscrit
sur les PVC une référence de propriétaire, et le garbage collector les supprime après
l'arrêt du Pod, ce qui laisse au volume le temps d'être démonté. La politique ne joue que
dans ces deux cas. Un Pod qui meurt et que le contrôleur remplace garde toujours son claim.

Supprimer le PVC n'est pas encore supprimer la donnée. Ce qui arrive au volume dépend
ensuite de la politique de récupération du PV, voir [[sto-reclaim-policy]]. Les deux
étages se combinent : un StatefulSet en `Delete` sur une classe en `Retain` laisse des PV
à l'état `Released`.

## Vérifie-le toi-même

Crée un Service headless et un StatefulSet de trois réplicas. Chaque Pod ajoute une ligne à
un fichier de son volume à chaque démarrage.

```bash
kubectl create namespace demo-sto
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: bd
spec:
  clusterIP: None
  selector:
    app: bd
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: bd
spec:
  serviceName: bd
  replicas: 3
  selector:
    matchLabels:
      app: bd
  template:
    metadata:
      labels:
        app: bd
    spec:
      containers:
      - name: app
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo \"demarrage de $(hostname)\" >> /data/journal.txt; exec /agnhost pause"]
        volumeMounts:
        - name: data
          mountPath: /data
  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 1Gi
EOF
kubectl -n demo-sto rollout status statefulset/bd --timeout=180s
kubectl -n demo-sto get pods -o wide
kubectl -n demo-sto get pvc
```

- `-n demo-sto` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--timeout=180s` : `rollout status` abandonne après trois minutes si les Pods ne sont pas prêts.
- `-o wide` : ajoute des colonnes, dont le nœud de chaque Pod.

```console
NAME   READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
bd-0   1/1     Running   0          13s   10.244.1.226   kubebank-worker2   <none>           <none>
bd-1   1/1     Running   0          9s    10.244.3.125   kubebank-worker3   <none>           <none>
bd-2   1/1     Running   0          4s    10.244.2.245   kubebank-worker    <none>           <none>
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-bd-0   Bound    pvc-089bc224-938e-4c48-832b-e48253b11262   1Gi        RWO            standard       <unset>                 13s
data-bd-1   Bound    pvc-61347caa-dee2-4118-9e2b-29463ddc9c2f   1Gi        RWO            standard       <unset>                 9s
data-bd-2   Bound    pvc-ba39f8d9-14b7-46df-a318-9bb52078d916   1Gi        RWO            standard       <unset>                 4s
```

Un claim par Pod, créés dans l'ordre des Pods. Réduis à un réplica. Prédis combien de PVC
il restera.

```bash
kubectl -n demo-sto scale statefulset bd --replicas=1
kubectl -n demo-sto wait --for=delete pod/bd-1 --timeout=120s
kubectl -n demo-sto get pods
kubectl -n demo-sto get pvc
```

- `--replicas=1` : le nouveau nombre de réplicas.
- `--for=delete` : `kubectl wait` rend la main quand le Pod `bd-1` a disparu. Il est le
  dernier à partir, puisque les Pods sont retirés du numéro le plus haut au plus bas.
- `--timeout=120s` : il abandonne après deux minutes.

```console
statefulset.apps/bd scaled
pod/bd-1 condition met
NAME   READY   STATUS    RESTARTS   AGE
bd-0   1/1     Running   0          20s
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-bd-0   Bound    pvc-089bc224-938e-4c48-832b-e48253b11262   1Gi        RWO            standard       <unset>                 20s
data-bd-1   Bound    pvc-61347caa-dee2-4118-9e2b-29463ddc9c2f   1Gi        RWO            standard       <unset>                 16s
data-bd-2   Bound    pvc-ba39f8d9-14b7-46df-a318-9bb52078d916   1Gi        RWO            standard       <unset>                 11s
```

Un Pod, trois claims. Remonte à trois et lis le journal de `bd-2`.

```bash
kubectl -n demo-sto scale statefulset bd --replicas=3
kubectl -n demo-sto rollout status statefulset/bd --timeout=180s
kubectl -n demo-sto exec bd-2 -- cat /data/journal.txt
```

- `--` : ce qui suit est la commande lancée dans le conteneur.

```console
demarrage de bd-2
demarrage de bd-2
```

Deux lignes : le nouveau Pod `bd-2` a écrit à la suite de l'ancien, dans le même volume.
Supprime maintenant le StatefulSet et regarde ce qu'il reste.

```bash
kubectl -n demo-sto delete statefulset bd
kubectl -n demo-sto wait --for=delete pod/bd-0 --timeout=120s
kubectl -n demo-sto get pvc
```

```console
statefulset.apps "bd" deleted from demo-sto namespace
pod/bd-0 condition met
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-bd-0   Bound    pvc-089bc224-938e-4c48-832b-e48253b11262   1Gi        RWO            standard       <unset>                 22s
data-bd-1   Bound    pvc-61347caa-dee2-4118-9e2b-29463ddc9c2f   1Gi        RWO            standard       <unset>                 18s
data-bd-2   Bound    pvc-ba39f8d9-14b7-46df-a318-9bb52078d916   1Gi        RWO            standard       <unset>                 13s
```

Les trois claims ont survécu à leur StatefulSet. Recrée-le avec la politique `Delete` dans
les deux cas : il adopte les claims existants, puisqu'ils portent les noms qu'il attend.

```bash
kubectl apply -n demo-sto -f - <<'EOF'
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: bd
spec:
  serviceName: bd
  replicas: 3
  persistentVolumeClaimRetentionPolicy:
    whenScaled: Delete
    whenDeleted: Delete
  selector:
    matchLabels:
      app: bd
  template:
    metadata:
      labels:
        app: bd
    spec:
      containers:
      - name: app
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "echo \"demarrage de $(hostname)\" >> /data/journal.txt; exec /agnhost pause"]
        volumeMounts:
        - name: data
          mountPath: /data
  volumeClaimTemplates:
  - metadata:
      name: data
    spec:
      accessModes: ["ReadWriteOnce"]
      resources:
        requests:
          storage: 1Gi
EOF
kubectl -n demo-sto rollout status statefulset/bd --timeout=180s
kubectl -n demo-sto exec bd-2 -- cat /data/journal.txt
kubectl -n demo-sto get pvc -o custom-columns='PVC:.metadata.name,PROPRIETAIRE:.metadata.ownerReferences[0].kind,NOM:.metadata.ownerReferences[0].name'
```

- `-o custom-columns=...` : affiche pour chaque claim son nom, puis le type et le nom de son
  propriétaire, lus dans `metadata.ownerReferences`.

```console
demarrage de bd-2
demarrage de bd-2
demarrage de bd-2
PVC         PROPRIETAIRE   NOM
data-bd-0   StatefulSet    bd
data-bd-1   StatefulSet    bd
data-bd-2   StatefulSet    bd
```

Troisième ligne dans le journal : c'est toujours le même volume. Les claims ont maintenant
un propriétaire, le StatefulSet, à cause de `whenDeleted: Delete`. Réduis à un réplica,
laisse cinq secondes au garbage collector, puis supprime le StatefulSet.

```bash
kubectl -n demo-sto scale statefulset bd --replicas=1
kubectl -n demo-sto wait --for=delete pod/bd-1 --timeout=120s
```

```bash
sleep 5
kubectl -n demo-sto get pvc -o custom-columns='PVC:.metadata.name,PROPRIETAIRE:.metadata.ownerReferences[0].kind,NOM:.metadata.ownerReferences[0].name'
```

```console
PVC         PROPRIETAIRE   NOM
data-bd-0   StatefulSet    bd
```

```bash
kubectl -n demo-sto delete statefulset bd
kubectl -n demo-sto wait --for=delete pod/bd-0 --timeout=120s
```

Laisse dix secondes au provisioner pour effacer les volumes.

```bash
sleep 10
kubectl -n demo-sto get pvc
kubectl get pv
```

```console
No resources found in demo-sto namespace.
No resources found
```

Cette fois les claims ont suivi les Pods, et la classe `standard`, en `Delete`, a emporté
les volumes. Nettoie.

```bash
kubectl delete namespace demo-sto
```

## Idée reçue

« Supprimer un StatefulSet libère son stockage. » Par défaut il ne libère rien. La
documentation range ce point dans les limites du StatefulSet : le supprimer ou le réduire
ne supprime pas les volumes associés, et le nettoyage se fait à la main. L'erreur inverse
existe aussi. Avec `whenDeleted: Delete`, un `kubectl delete statefulset` lancé pour
recréer l'objet proprement efface toutes les données.

## Relances probables

- **Peut-on changer la taille dans `volumeClaimTemplates` ?** Non. Sur le laboratoire, la
  tentative échoue avec « spec.volumeClaimTemplates: Invalid value […] field is
  immutable ». On agrandit chaque PVC existant un par un, voir [[sto-agrandir-volume]], et
  le modèle garde l'ancienne taille pour les réplicas futurs, sauf à recréer le
  StatefulSet.
- **Que devient le claim d'un Pod dont le nœud tombe en panne ?** Il est conservé, la
  politique de rétention ne s'applique pas à ce cas. Le Pod de remplacement reprend le
  même claim, mais il doit d'abord pouvoir obtenir le volume sur un autre nœud, ce qui est
  le sujet de [[sto-multi-attach]].
- **Dans quel ordre les Pods sont-ils retirés au scale down ?** Du numéro le plus haut au
  plus bas, et un Pod n'est arrêté qu'une fois ses successeurs complètement arrêtés. À la
  suppression du StatefulSet, en revanche, aucun ordre n'est garanti : pour un arrêt
  ordonné, on réduit d'abord à zéro.
- **Pourquoi pas un Deployment avec un PVC ?** Parce que tous les réplicas d'un Deployment
  citent le même claim. Cela convient à un volume partagé en lecture et écriture par
  plusieurs nœuds, pas à une base où chaque membre a ses propres données. Les modes
  d'accès sont dans [[sto-modes-acces]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#stable-storage — StatefulSets, section « Stable Storage » : un PVC par Pod pour chaque entrée de `volumeClaimTemplates`, remonté quand le Pod est replanifié, et des PersistentVolumes associés qui ne sont pas supprimés avec les Pods ou le StatefulSet, le nettoyage se faisant à la main.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#limitations — StatefulSets, section « Limitations » : supprimer ou réduire un StatefulSet ne supprime pas ses volumes, par souci de sécurité des données ; aucune garantie d'ordre d'arrêt à la suppression.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention — StatefulSets, section « PersistentVolumeClaim retention » : les réglages `whenDeleted` et `whenScaled`, leurs valeurs `Retain` et `Delete`, les références de propriétaire posées sur les PVC, et le cas du Pod remplacé après une panne de nœud.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#StatefulSetAutoDeletePVC — Feature Gates, « StatefulSetAutoDeletePVC » : la fonctionnalité est stable depuis Kubernetes 1.32.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#deployment-and-scaling-guarantees — StatefulSets, section « Deployment and Scaling Guarantees » : création dans l'ordre des numéros, suppression dans l'ordre inverse.
