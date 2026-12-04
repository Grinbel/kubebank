---
id: prod-applications-a-etat
titre: "Mettrais-tu une base de données dans Kubernetes ? Quand oui, quand non ?"
niveau: 5
tags: [statefulset, stockage, base-de-donnees, operator]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais où vit la donnée et ce qui se passe quand son nœud tombe.
Il attend une réponse conditionnelle : le type de stockage, l'existence d'un operator mûr
et la compétence de l'équipe décident, pas une préférence. La réponse qui l'inquiète est
un « jamais » de principe, ou un « oui, avec un StatefulSet » qui s'arrête là.

## Réponse en 30 secondes

Trois choses décident. D'abord le stockage : si le volume est attaché à un seul nœud,
comme un disque local, la base ne peut pas redémarrer ailleurs quand ce nœud meurt, donc
la disponibilité doit venir de la réplication de la base elle-même. Ensuite l'operator :
un StatefulSet donne une identité et un volume stables, mais pas la bascule, la sauvegarde
ni la mise à jour de version, et c'est l'operator qui les apporte. Enfin l'équipe : quelqu'un
doit savoir restaurer à trois heures du matin. Si un service de base de données géré
existe et convient, je le prends par défaut. Sinon, je la mets dans le cluster
avec un operator éprouvé.

## Comprendre

Le laboratoire montre la contrainte en une minute. Un StatefulSet `base` à un réplica
demande un volume à la StorageClass `standard`, qui crée des volumes sur le disque local
d'un nœud. Le Pod `base-0` démarre sur `kubebank-worker3`. Le PersistentVolume, l'objet
qui représente le disque, porte alors une affinité de nœud qui ne désigne que
`kubebank-worker3`. Supprime le Pod : le StatefulSet le recrée, toujours sur ce nœud.
Demande-lui maintenant un autre nœud : il reste `Pending`, parce que le scheduler refuse
de le placer loin de son volume. Si `kubebank-worker3` tombait pour de bon, la base ne
redémarrerait nulle part tant qu'on n'a pas restauré ses données ailleurs.

```diagram
type: blocks
caption: Le volume local fixe le Pod à son nœud. Quand ce nœud tombe, aucun autre nœud ne peut reprendre la base sans copie des données.
nodes:
  - {id: sts, label: StatefulSet base, at: [1, 1]}
  - {id: pod, label: Pod base-0, sub: "identité stable", at: [2, 1], style: accent}
  - {id: pvc, label: PVC donnees-base-0, at: [3, 1]}
  - {id: w3, label: kubebank-worker3, sub: "disque local", at: [3, 2], style: store}
  - {id: w1, label: kubebank-worker, sub: "pas de données", at: [1, 2], style: muted}
edges:
  - sts -> pod: recrée
  - pod -> pvc
  - pvc -> w3: affinité
  - pod --> w1: refusé
```

Le StatefulSet garantit moins qu'on ne croit. Il donne à chaque Pod un nom ordonné, une
adresse DNS stable et son propre volume, et il garantit qu'au plus un Pod porte une
identité donnée. Cette garantie a une conséquence : si un nœud devient injoignable, le
StatefulSet ne recrée pas le Pod ailleurs tant que l'ancien n'est pas confirmé arrêté,
parce que deux copies de la même base écrivant en parallèle corrompraient les données.
Rien de tout cela ne promeut une réplique, ne prend une sauvegarde ni ne migre un schéma.

Trois options se comparent sur les mêmes critères.

| Critère | Service géré du fournisseur | Base dans Kubernetes avec un operator | StatefulSet seul |
|---|---|---|---|
| Bascule sur une réplique | fournie | fournie par l'operator | à écrire soi-même |
| Sauvegarde et restauration à un instant | fournies | fournies par l'operator, à tester | à écrire soi-même |
| Contrôle des versions et réglages | limité au catalogue | complet | complet |
| Compétence demandée à l'équipe | faible | la base et l'operator | la base, en profondeur |
| Même outillage que les applications | non | oui, GitOps et manifestes | oui |

Mon choix par défaut est le service géré, parce que la bascule et la restauration y sont
le métier de quelqu'un d'autre. Je change d'avis dans trois cas : aucun service géré
n'existe, par exemple sur site ; le catalogue n'a pas la version ou l'extension voulue ;
ou l'équipe exploite déjà un operator qu'elle a éprouvé par des restaurations répétées.
Un cache ou une base répliquée par conception, qui tolère la perte d'un membre, entre
plus facilement dans un cluster qu'une base primaire unique.

## Vérifie-le toi-même

Crée un StatefulSet à un réplica avec un volume de la StorageClass par défaut. Avant de
regarder, prédis si le volume dépend d'un nœud.

```bash
kubectl create namespace demo-prod-etat
kubectl apply -n demo-prod-etat -f - <<'EOF'
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: base
spec:
  serviceName: base
  replicas: 1
  selector:
    matchLabels: {app: base}
  template:
    metadata:
      labels: {app: base}
    spec:
      containers:
      - name: base
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["pause"]
        volumeMounts:
        - {name: donnees, mountPath: /donnees}
  volumeClaimTemplates:
  - metadata:
      name: donnees
    spec:
      accessModes: [ReadWriteOnce]
      resources:
        requests: {storage: 1Gi}
EOF
```

- `-n demo-prod-etat` : le namespace de l'expérience.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.

```bash
kubectl rollout status -n demo-prod-etat statefulset/base --timeout=120s
kubectl get pod,pvc -n demo-prod-etat -o wide
```

- `--timeout=120s` : abandonne l'attente au bout de deux minutes.
- `-o wide` : ajoute des colonnes, dont le nœud du Pod.

```console
partitioned roll out complete: 1 new pods have been updated...
NAME         READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
pod/base-0   1/1     Running   0          5s    10.244.3.178   kubebank-worker3   <none>           <none>

NAME                                   STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS
persistentvolumeclaim/donnees-base-0   Bound    pvc-7ee9fac9-807f-4fae-a358-f37754468171   1Gi        RWO            standard
```

Lis l'affinité du volume créé. Remplace le nom par celui de ta colonne `VOLUME`.

```bash
kubectl get pv pvc-7ee9fac9-807f-4fae-a358-f37754468171 -o jsonpath='{.spec.nodeAffinity}{"\n"}'
```

- `-o jsonpath='{.spec.nodeAffinity}{"\n"}'` : n'affiche que le champ d'affinité de nœud, suivi d'un retour à la ligne.

```console
{"required":{"nodeSelectorTerms":[{"matchExpressions":[{"key":"kubernetes.io/hostname","operator":"In","values":["kubebank-worker3"]}]}]}}
```

Supprime le Pod et regarde où il revient.

```bash
kubectl delete pod -n demo-prod-etat base-0
kubectl wait -n demo-prod-etat pod/base-0 --for=condition=Ready --timeout=60s
kubectl get pod -n demo-prod-etat -o wide
```

- `--for=condition=Ready` : attend que le Pod recréé soit prêt.

```console
pod "base-0" deleted from demo-prod-etat namespace
pod/base-0 condition met
NAME     READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
base-0   1/1     Running   0          2s    10.244.3.179   kubebank-worker3   <none>           <none>
```

Impose maintenant un autre nœud, comme si `kubebank-worker3` avait disparu. Le scheduler
a pu placer ton Pod ailleurs : dans la commande, mets un worker différent de celui de ta
colonne `NODE`, sinon le Pod redémarre normalement et l'expérience ne montre rien.

```bash
kubectl patch statefulset base -n demo-prod-etat --type=json -p '[{"op":"add","path":"/spec/template/spec/nodeSelector","value":{"kubernetes.io/hostname":"kubebank-worker"}}]'
kubectl get pod -n demo-prod-etat -o wide
kubectl get events -n demo-prod-etat --field-selector reason=FailedScheduling -o custom-columns=MESSAGE:.message
```

- `--type=json -p '[…]'` : un patch JSON qui ajoute un `nodeSelector` au modèle de Pod.
- `--field-selector reason=FailedScheduling` : ne garde que les refus du scheduler.
- `-o custom-columns=MESSAGE:.message` : n'affiche que le message.

```console
NAME     READY   STATUS    RESTARTS   AGE   IP       NODE     NOMINATED NODE   READINESS GATES
base-0   0/1     Pending   0          7s    <none>   <none>   <none>           <none>
MESSAGE
0/4 nodes are available: 1 node(s) didn't match PersistentVolume's node affinity, 1 node(s) had untolerated taint(s), 2 node(s) didn't match Pod's node affinity/selector. preemption: 0/4 nodes are available: 4 Preemption is not helpful for scheduling.
```

Le seul nœud qui a les données ne correspond plus au sélecteur, et le scheduler ne
déplace pas un volume local. Nettoie.

```bash
kubectl delete namespace demo-prod-etat
```

## Idée reçue

« Un StatefulSet rend une base de données hautement disponible. » Il rend son identité et
son volume stables, rien de plus. La documentation précise qu'il garantit au plus un Pod
par identité, et qu'une suppression forcée qui viole cette garantie peut mener à une
perte de données, par exemple un cerveau divisé dans un système à quorum. La haute
disponibilité vient de la réplication que la base elle-même organise, pilotée par un
operator.

## Relances probables

- **Que se passe-t-il quand le nœud d'une réplique tombe ?** Le Pod reste sur le nœud
  injoignable, et le StatefulSet ne le recrée pas ailleurs tant qu'il n'est pas confirmé
  arrêté. Si l'on sait le nœud éteint, poser le taint `node.kubernetes.io/out-of-service`
  force la suppression de ses Pods et le détachement des volumes, comme le montre
  [[ops-arret-noeud]].
- **Un volume réseau règle-t-il le problème ?** Il permet au Pod de redémarrer sur un
  autre nœud de la même zone, mais un volume de zone ne franchit pas une zone, et le
  redémarrage ne remplace pas une réplique à jour. Voir [[sto-base-de-donnees]].
- **Que fait un operator de plus ?** Il encode le savoir d'un exploitant : bascule,
  sauvegarde, mise à jour de version. Voir [[ext-operator]].
- **Et les instantanés de volumes ?** Ils copient un disque, pas une transaction ; la
  base doit être prévenue avant. Voir [[sto-snapshots-clones]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre l'attente d'une bascule naïve. Un nœud muet est marqué
injoignable après 50 secondes, puis ses Pods tolèrent le taint `unreachable` pendant
300 secondes par défaut avant d'être évincés, et un Pod de StatefulSet n'est de toute façon pas recréé tant que
l'ancien n'est pas confirmé arrêté. Sans operator qui promeut une réplique, l'interruption
d'une base primaire unique se compte donc au minimum en minutes, et dure jusqu'au retour
du nœud ou jusqu'à ce qu'un humain confirme son arrêt. Elle pose aussi la limite opposée : le service géré borne tes
versions et tes extensions au catalogue. Son critère de décision tient en une phrase :
la base va dans le cluster seulement si l'équipe a déjà restauré une sauvegarde de cet
operator, chronométrée, sur un cluster vide.

## Sources

- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#node-affinity — Persistent Volumes, section « Node Affinity » : un PV peut limiter les nœuds depuis lesquels il est accessible, et les Pods qui l'utilisent ne sont placés que sur ces nœuds ; obligatoire pour les volumes locaux.
- #link https://github.com/rancher/local-path-provisioner — Local Path Provisioner : le provisionneur de la StorageClass du laboratoire crée les volumes sur le disque local d'un nœud.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#stable-storage — StatefulSets, section « Stable Storage » : chaque Pod reçoit son propre volume, conservé quand le Pod est recréé.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/#statefulset-considerations — Force Delete StatefulSet Pods, section « StatefulSet considerations » : au plus un Pod par identité, et une suppression forcée peut mener à une perte de données.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown — Node Shutdowns, section « Non-graceful node shutdown handling » : le taint `node.kubernetes.io/out-of-service` force la suppression des Pods d'un nœud arrêté.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : `--node-monitor-grace-period` vaut 50 s par défaut, délai avant qu'un nœud muet soit marqué injoignable.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : la tolérance de 300 secondes ajoutée automatiquement pour un nœud injoignable.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/ — Operator pattern : un operator encode le savoir d'un exploitant humain, dont les sauvegardes et les mises à jour d'une application.
