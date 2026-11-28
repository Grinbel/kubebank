---
id: wl-statefulset
titre: "Qu'est-ce qu'un StatefulSet garantit qu'un Deployment ne garantit pas ?"
niveau: 3
tags: [statefulset, stockage, dns]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury attend trois garanties précises et leur mécanisme : un nom stable, un volume par
Pod, un ordre. Il écoute aussi ce que tu dis des limites. La réponse qui inquiète est
« un StatefulSet, c'est pour les bases de données » sans pouvoir dire ce qui reste stable
quand un Pod est remplacé, ni ce qui ne l'est pas.

## Réponse en 30 secondes

Un StatefulSet donne à chaque Pod une identité qui survit à son remplacement. Les Pods
sont numérotés, `db-0`, `db-1`, `db-2`, et ce nom est aussi leur nom d'hôte. Associé à un
Service headless, chaque Pod reçoit un nom DNS individuel et stable, alors que son
adresse IP change à chaque recréation. Avec `volumeClaimTemplates`, chaque Pod possède son
propre PersistentVolumeClaim, qu'il retrouve après un redémarrage. Enfin les opérations
sont ordonnées : création de 0 vers N, suppression et mise à jour de N vers 0, un Pod à
la fois, en attendant que le précédent soit prêt. Le StatefulSet ne réplique aucune
donnée : il fournit le cadre, et l'application ou un opérateur fait le reste.

## Comprendre

Dans le laboratoire, un StatefulSet `db` de trois réplicas tourne dans `demo-wl`. Le Pod
`db-1` a l'adresse `10.244.2.131`, et son volume contient un fichier `marque`. Supprime ce
Pod : son remplaçant s'appelle encore `db-1`, relit le même fichier, et porte une
nouvelle adresse, `10.244.2.133`. Le nom et les données sont restés, l'adresse a changé.
Un Deployment aurait créé un Pod au nom aléatoire, sans lien avec le précédent.

```diagram
type: blocks
caption: Chaque Pod du StatefulSet a un nom DNS et un volume qui lui sont propres. Un Pod remplacé reprend les deux, seule son adresse IP change.
nodes:
  - {id: svc, label: Service db, sub: "headless, clusterIP None", at: [1, 2]}
  - {id: p0, label: Pod db-0, sub: "db-0.db.demo-wl.svc…", at: [2, 1]}
  - {id: p1, label: Pod db-1, sub: "recréé : même nom", at: [2, 2], style: accent}
  - {id: p2, label: Pod db-2, sub: "db-2.db.demo-wl.svc…", at: [2, 3]}
  - {id: v0, label: PVC data-db-0, at: [3, 1], style: store}
  - {id: v1, label: PVC data-db-1, sub: "même volume", at: [3, 2], style: store}
  - {id: v2, label: PVC data-db-2, at: [3, 3], style: store}
edges:
  - "svc --> p0"
  - "svc --> p1: un nom DNS par Pod"
  - "svc --> p2"
  - "p0 -> v0"
  - "p1 -> v1: monte /data"
  - "p2 -> v2"
```

La première garantie est le nom. Le contrôleur nomme chaque Pod d'après le StatefulSet et
un numéro d'ordre, l'ordinal, qui va de zéro au nombre de réplicas moins un. Comme ce nom
est fixe, le contrôleur ne peut pas créer le remplaçant avant que l'ancien ait disparu :
il n'existe jamais deux `db-1` à la fois. C'est ce que les applications à quorum
exigent, parce que deux instances portant la même identité corrompraient leurs données.

La deuxième garantie est le nom réseau. Une adresse IP de Pod ne survit pas au Pod, donc
les membres d'un cluster applicatif ne peuvent pas se désigner par adresse. Un Service est
l'objet qui donne un nom DNS et, d'ordinaire, une adresse virtuelle stable à un groupe de
Pods. Le champ `serviceName` du StatefulSet désigne un Service headless, c'est-à-dire un
Service sans adresse virtuelle, déclaré avec `clusterIP: None`. Le DNS du cluster publie alors un nom
par Pod, de la forme `db-1.db.demo-wl.svc.cluster.local`, qui suit le Pod à chaque
recréation. Ce Service n'est pas créé par le StatefulSet : c'est à toi de l'écrire.

La troisième garantie est le stockage. Un PersistentVolumeClaim, ou PVC, est une demande
de stockage que Kubernetes satisfait en lui liant un volume. Chaque entrée de
`volumeClaimTemplates` produit un PersistentVolumeClaim par Pod, nommé d'après le modèle et le Pod, ici `data-db-1`. Le Pod
recréé réclame le même PVC, donc le même volume. Par défaut, ces PVC ne sont jamais
supprimés par le StatefulSet, ni à la réduction du nombre de réplicas ni à sa propre
suppression : la donnée vaut plus que le ménage. Le volume peut aussi fixer le placement.
Dans le laboratoire, les volumes sont des répertoires d'un nœud, et `db-1` est revenu sur
le même nœud, le seul où son volume existe.

La quatrième garantie est l'ordre. À la création, `db-1` n'est lancé que lorsque `db-0`
est `Running` et prêt. À la réduction, le Pod de plus grand ordinal part le premier. La
contrepartie est qu'un Pod qui ne devient jamais prêt bloque tous les suivants.

## Vérifie-le toi-même

Crée le Service headless et le StatefulSet. Dans un second terminal, lance d'abord
`kubectl -n demo-wl get pods -w` pour voir l'ordre de création, et prédis-le.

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
  replicas: 3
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
```

- `-n demo-wl` : le namespace de l'essai.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.
- `-w` : dans le second terminal, garde la liste ouverte et affiche chaque changement.
- `rollout status` : attend que tous les Pods du StatefulSet soient prêts.

Voici la surveillance du second terminal, réduite aux changements d'état.

```console
NAME   READY   STATUS    RESTARTS   AGE
db-0   0/1     Pending   0          0s
db-0   0/1     ContainerCreating   0          3s
db-0   0/1     Running             0          3s
db-0   1/1     Running             0          4s
db-1   0/1     Pending             0          0s
db-1   0/1     ContainerCreating   0          4s
db-1   0/1     Running             0          4s
db-1   1/1     Running             0          5s
db-2   0/1     Pending             0          0s
db-2   0/1     ContainerCreating   0          3s
db-2   0/1     Running             0          3s
db-2   1/1     Running             0          4s
```

`db-1` n'apparaît qu'après la ligne où `db-0` passe à `1/1`, et `db-2` après `db-1`.
Regarde ensuite les Pods et les volumes créés pour eux.

```bash
kubectl -n demo-wl get pods -o wide
kubectl -n demo-wl get pvc
```

- `-o wide` : ajoute l'adresse IP et le nœud de chaque Pod.
- `pvc` : l'abréviation de `persistentvolumeclaims`.

```console
NAME   READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
db-0   1/1     Running   0          13s   10.244.1.130   kubebank-worker2   <none>           <none>
db-1   1/1     Running   0          9s    10.244.2.131   kubebank-worker    <none>           <none>
db-2   1/1     Running   0          4s    10.244.3.55    kubebank-worker3   <none>           <none>
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-db-0   Bound    pvc-b43faa6c-cb52-4918-9c47-579e96bcc230   64Mi       RWO            standard       <unset>                 13s
data-db-1   Bound    pvc-466e9b8d-d950-4d03-9acf-b587cd262fca   64Mi       RWO            standard       <unset>                 9s
data-db-2   Bound    pvc-3106f441-745d-4820-9a21-facbeae6bae8   64Mi       RWO            standard       <unset>                 4s
```

Interroge le DNS depuis `db-0` : d'abord le nom du Service, puis le nom d'un seul Pod.

```bash
kubectl -n demo-wl exec db-0 -- dig +short db.demo-wl.svc.cluster.local
kubectl -n demo-wl exec db-0 -- dig +short db-1.db.demo-wl.svc.cluster.local
```

- `exec db-0 --` : exécute dans le Pod `db-0` la commande placée après les deux tirets.
- `dig +short` : interroge le DNS et n'affiche que les adresses de la réponse.

```console
10.244.3.55
10.244.1.130
10.244.2.131
10.244.2.131
```

Le nom du Service renvoie les trois adresses des Pods, et non une adresse virtuelle. Le
nom `db-1.db…` renvoie la seule adresse de `db-1`. Écris maintenant un fichier dans le
volume de `db-1`, supprime le Pod, et prédis ce qui aura changé à son retour.

```bash
kubectl -n demo-wl exec db-1 -- sh -c 'hostname > /data/marque'
kubectl -n demo-wl delete pod db-1
kubectl -n demo-wl rollout status statefulset/db
kubectl -n demo-wl get pod db-1 -o wide
kubectl -n demo-wl exec db-1 -- cat /data/marque
kubectl -n demo-wl exec db-0 -- dig +short db-1.db.demo-wl.svc.cluster.local
```

- `sh -c '...'` : fait exécuter la chaîne par un shell du conteneur ; l'option `-c` lui
  passe la commande, ici l'écriture du nom d'hôte dans le fichier `/data/marque`.

```console
pod "db-1" deleted from demo-wl namespace
NAME   READY   STATUS    RESTARTS   AGE   IP             NODE              NOMINATED NODE   READINESS GATES
db-1   1/1     Running   0          1s    10.244.2.133   kubebank-worker   <none>           <none>
db-1
10.244.2.133
```

Le Pod a une seconde d'existence, il s'appelle `db-1`, le fichier est là, et le même nom
DNS renvoie la nouvelle adresse. Termine par la réduction, puis la suppression.

```bash
kubectl -n demo-wl scale statefulset db --replicas=1
sleep 6
kubectl -n demo-wl get events --field-selector involvedObject.kind=StatefulSet \
  --sort-by=.metadata.resourceVersion -o custom-columns=TIME:.lastTimestamp,REASON:.reason,MESSAGE:.message
kubectl -n demo-wl delete statefulset db
kubectl -n demo-wl get pvc
kubectl delete namespace demo-wl
```

- `--replicas=1` : ne garde qu'un Pod.
- `sleep 6` : laisse six secondes au contrôleur pour arrêter les deux Pods.
- `--field-selector involvedObject.kind=StatefulSet` : ne garde que les événements du StatefulSet.
- `--sort-by=.metadata.resourceVersion` : les trie dans leur ordre d'arrivée.
- `-o custom-columns=...` : affiche l'heure, la raison et le message.

Voici les deux dernières lignes des événements, puis la liste des PVC.

```console
TIME                   REASON             MESSAGE
2026-11-27T21:26:14Z   SuccessfulDelete   Delete Pod db-2 in StatefulSet db successful
2026-11-27T21:26:15Z   SuccessfulDelete   Delete Pod db-1 in StatefulSet db successful
NAME        STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS   VOLUMEATTRIBUTESCLASS   AGE
data-db-0   Bound    pvc-b43faa6c-cb52-4918-9c47-579e96bcc230   64Mi       RWO            standard       <unset>                 31s
data-db-1   Bound    pvc-466e9b8d-d950-4d03-9acf-b587cd262fca   64Mi       RWO            standard       <unset>                 27s
data-db-2   Bound    pvc-3106f441-745d-4820-9a21-facbeae6bae8   64Mi       RWO            standard       <unset>                 22s
```

`db-2` est supprimé avant `db-1`. Et les trois PVC existent toujours alors que le
StatefulSet a disparu : seule la suppression du namespace, ou celle des PVC eux-mêmes, les
retire.

## Idée reçue

« Un StatefulSet garde l'adresse IP de ses Pods. » L'expérience montre le contraire :
`db-1` est passé de `10.244.2.131` à `10.244.2.133`. Ce qui est stable, c'est le nom. Une
application qui enregistre l'adresse IP de ses pairs dans sa configuration cassera au
premier redémarrage, alors que celle qui enregistre `db-1.db` continuera de fonctionner.

## Relances probables

- **Pourquoi faut-il un Service headless ?** Un Service ordinaire donne une seule adresse
  virtuelle et répartit le trafic au hasard entre les Pods. Un client de base de données
  doit pouvoir viser un membre précis, le primaire par exemple, donc il lui faut un nom
  par Pod, que seul un Service sans adresse virtuelle fournit. Le
  fonctionnement DNS de ce Service est détaillé dans [[svc-headless]].
- **Que deviennent les volumes quand on réduit ou supprime le StatefulSet ?** Ils restent,
  par défaut. Le champ `persistentVolumeClaimRetentionPolicy` permet de changer cette
  règle, et il est décrit dans [[wl-statefulset-avance]].
- **Un StatefulSet à un réplica a-t-il un intérêt ?** Oui, quand une application doit
  n'exister qu'en un exemplaire à la fois avec son volume. Le StatefulSet attend la
  disparition de l'ancien Pod avant de créer le nouveau, ce qu'un Deployment en rolling
  update ne fait pas.
- **Comment met-on à jour un StatefulSet sans risquer tous les Pods ?** Les Pods sont
  remplacés un par un du plus grand ordinal au plus petit, et le champ `partition` permet
  de s'arrêter à un ordinal donné. Voir [[wl-statefulset-avance]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#pod-identity — StatefulSets, section « Pod Identity » : l'identité d'un Pod réunit un ordinal, un nom réseau stable et un stockage stable, et elle le suit quel que soit le nœud.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#stable-network-id — StatefulSets, section « Stable Network ID » : forme du nom d'hôte et du nom DNS de chaque Pod, rôle du Service désigné par `serviceName`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#stable-storage — StatefulSets, section « Stable Storage » : un PersistentVolumeClaim par Pod et par modèle, non supprimé avec le Pod ou le StatefulSet.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#deployment-and-scaling-guarantees — StatefulSets, section « Deployment and Scaling Guarantees » : création dans l'ordre des ordinaux, suppression dans l'ordre inverse, attente de l'état prêt du prédécesseur.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#limitations — StatefulSets, section « Limitations » : le Service headless est à créer soi-même, les volumes ne sont pas supprimés, un rolling update peut rester bloqué.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#headless-services — Service, section « Headless Services » : un Service sans adresse de cluster, dont le DNS renvoie les adresses des Pods.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/#statefulset-considerations — Force Delete StatefulSet Pods, section « StatefulSet considerations » : un StatefulSet garantit au plus un Pod par identité.
