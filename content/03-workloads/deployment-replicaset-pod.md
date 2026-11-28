---
id: wl-deployment-replicaset-pod
titre: "Deployment, ReplicaSet, Pod : qui fait quoi ?"
niveau: 1
tags: [deployment, replicaset, pod]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question d'échauffement, et le jury écoute si tu donnes un rôle précis à chaque
étage. La réponse qui inquiète est « le Deployment crée les Pods » : elle saute le
ReplicaSet, et avec lui l'explication des mises à jour progressives et du retour arrière.

## Réponse en 30 secondes

Le Pod est l'unité qui tourne : un ou plusieurs conteneurs sur un nœud. Le ReplicaSet
garde en vie un nombre fixe de Pods identiques : s'il en manque un, il le recrée à partir
de son modèle, s'il y en a trop, il en supprime. Le Deployment est l'objet que tu écris.
Il ne crée aucun Pod lui-même : il crée un ReplicaSet par version du modèle de Pod, et il
règle leur taille pour passer d'une version à la suivante. Le ReplicaSet répond donc à la
question « combien », et le Deployment à la question « quelle version, et à quel rythme
la remplacer ». C'est pour cela qu'on n'écrit presque jamais un ReplicaSet à la main.

## Comprendre

Dans le laboratoire, la commande `kubectl create deployment web --replicas=3` produit cinq
objets : un Deployment `web`, un ReplicaSet `web-65fdcb68bd` et trois Pods dont le nom
commence par celui du ReplicaSet, par exemple `web-65fdcb68bd-dnqx8`. Les noms emboîtés
disent déjà qui a créé qui.

```diagram
type: blocks
caption: Tu écris le Deployment. Il possède un ReplicaSet par version du modèle de Pod, et chaque ReplicaSet possède ses Pods.
nodes:
  - {id: dep, label: Deployment web, sub: "quelle version ?", at: [1, 2], style: accent}
  - {id: rs, label: ReplicaSet, sub: "web-65fdcb68bd", at: [2, 2]}
  - {id: p1, label: Pod, sub: "…-dnqx8", at: [3, 1]}
  - {id: p2, label: Pod, sub: "…-w7g4k", at: [3, 2]}
  - {id: p3, label: Pod, sub: "…-z5pr7", at: [3, 3]}
edges:
  - "dep -> rs: crée, règle replicas"
  - "rs -> p1: crée, remplace"
  - rs -> p2
  - rs -> p3
```

Le Pod est le seul des trois qui consomme du processeur et de la mémoire. Il est attaché
à un nœud, c'est-à-dire à une machine du cluster, et il est jetable : supprimé ou perdu
avec son nœud, il ne revient pas tout seul. Rien dans un Pod ne dit combien d'exemplaires doivent exister.

Le ReplicaSet apporte ce nombre. Il contient trois choses : un nombre de réplicas, un
modèle de Pod et un sélecteur d'étiquettes, c'est-à-dire un filtre qui désigne les Pods
qu'il considère comme les siens. Son contrôleur est une boucle qui tourne dans le control
plane, l'ensemble des composants qui pilotent le cluster. Ce contrôleur compte en
permanence les Pods qui correspondent au sélecteur et corrige l'écart avec le nombre
voulu. Quand tu supprimes un Pod, c'est lui qui en crée un autre, avec un nouveau nom.
Un ReplicaSet ne sait rien faire d'autre. En particulier, si tu modifies son modèle, il ne
touche pas aux Pods existants : il n'utilise le modèle que pour les prochaines créations.

Le Deployment existe pour combler ce manque. Changer la version d'une application revient
à remplacer des Pods par d'autres, et pendant ce remplacement deux générations cohabitent.
Le Deployment représente chaque génération par un ReplicaSet. Pour mettre à jour, son
contrôleur crée un nouveau ReplicaSet, l'agrandit, et réduit l'ancien en parallèle. Il
garde ensuite l'ancien à zéro réplica, ce qui rend le retour arrière possible. Les dix
caractères `65fdcb68bd` sont une empreinte du modèle de Pod : un modèle différent donne
une empreinte différente, donc un autre ReplicaSet.

Le lien entre les étages est écrit dans chaque objet, dans le champ
`metadata.ownerReferences`, qui désigne son propriétaire. Le Pod pointe vers le
ReplicaSet, et le ReplicaSet vers le Deployment. Ce lien a deux effets. Supprimer le
Deployment supprime tout ce qu'il possède. Et un étage que tu supprimes à la main est
recréé par l'étage du dessus, puisque celui-ci constate qu'il lui manque quelque chose.

La conséquence pratique est qu'on agit toujours sur le Deployment. Sur le laboratoire,
passer à 5 le nombre de réplicas d'un ReplicaSet possédé ne crée aucun Pod : le
Deployment le remet à 3 dans la seconde. Changer l'image de son modèle de Pod ne le
corrige pas, en revanche : le Deployment ne reconnaît plus son modèle dans ce ReplicaSet,
donc il en crée un nouveau avec l'image d'origine et ramène le modifié à zéro Pod. Un Pod
modifié à la main sera remplacé au prochain rollout, c'est-à-dire à la prochaine mise à
jour du Deployment.

## Vérifie-le toi-même

Crée un Deployment de trois réplicas et regarde les trois étages d'un seul coup.

```bash
kubectl create namespace demo-wl
kubectl -n demo-wl create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-wl rollout status deployment/web
```

- `-n demo-wl` : travaille dans le namespace `demo-wl`.
- `--replicas=3` : trois Pods voulus.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, et plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.

```bash
kubectl -n demo-wl get replicaset,pod \
  -o 'custom-columns=KIND:.kind,NAME:.metadata.name,OWNER-KIND:.metadata.ownerReferences[0].kind,OWNER:.metadata.ownerReferences[0].name'
```

- `get replicaset,pod` : liste deux types d'objets en une commande.
- `-o 'custom-columns=...'` : affiche le type, le nom, puis le type et le nom du
  propriétaire lus dans `ownerReferences` ; les apostrophes protègent les crochets du shell.

```console
KIND         NAME                   OWNER-KIND   OWNER
ReplicaSet   web-65fdcb68bd         Deployment   web
Pod          web-65fdcb68bd-dnqx8   ReplicaSet   web-65fdcb68bd
Pod          web-65fdcb68bd-w7g4k   ReplicaSet   web-65fdcb68bd
Pod          web-65fdcb68bd-z5pr7   ReplicaSet   web-65fdcb68bd
```

Supprime maintenant un Pod, en remplaçant le nom par l'un des tiens. Avant de regarder,
prédis quel composant signera la création du remplaçant.

```bash
kubectl -n demo-wl delete pod web-65fdcb68bd-dnqx8 --wait=false
kubectl -n demo-wl get events --sort-by=.metadata.resourceVersion \
  -o custom-columns=SOURCE:.reportingComponent,OBJECT:.involvedObject.name,REASON:.reason,MESSAGE:.message
```

- `--wait=false` : rend la main sans attendre la fin de l'arrêt du Pod.
- `--sort-by=.metadata.resourceVersion` : trie les événements dans leur ordre d'arrivée.
- `-o custom-columns=...` : garde le composant émetteur, l'objet concerné, la raison et
  le message.

```console
SOURCE                  OBJECT                 REASON              MESSAGE
deployment-controller   web                    ScalingReplicaSet   Scaled up replica set web-65fdcb68bd from 0 to 3
replicaset-controller   web-65fdcb68bd         SuccessfulCreate    Created pod: web-65fdcb68bd-z5pr7
replicaset-controller   web-65fdcb68bd         SuccessfulCreate    Created pod: web-65fdcb68bd-dnqx8
replicaset-controller   web-65fdcb68bd         SuccessfulCreate    Created pod: web-65fdcb68bd-w7g4k
replicaset-controller   web-65fdcb68bd         SuccessfulCreate    Created pod: web-65fdcb68bd-czzdx
```

La sortie est réduite aux lignes des deux contrôleurs. Le Deployment n'a parlé qu'une
fois, pour fixer la taille du ReplicaSet à trois. Le quatrième Pod, `czzdx`, est créé par
le contrôleur de ReplicaSets : le Deployment n'a rien vu, puisque son ReplicaSet demandait
toujours trois réplicas. Monte d'un étage et supprime le ReplicaSet lui-même.

```bash
kubectl -n demo-wl delete replicaset web-65fdcb68bd --wait=false
sleep 3
kubectl -n demo-wl get replicaset,pod
```

- `--wait=false` : rend la main tout de suite, pour observer la suite.
- `sleep 3` : laisse trois secondes aux contrôleurs avant de regarder.

```console
NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-65fdcb68bd   3         3         3       3s

NAME                       READY   STATUS    RESTARTS   AGE
pod/web-65fdcb68bd-4mrlv   1/1     Running   0          3s
pod/web-65fdcb68bd-hdvf8   1/1     Running   0          3s
pod/web-65fdcb68bd-vjdjv   1/1     Running   0          3s
```

Trois secondes plus tard, un ReplicaSet du même nom existe de nouveau, avec trois Pods
neufs. Le Deployment a constaté qu'aucun ReplicaSet ne correspondait à son modèle et en a
recréé un. Le nom est identique parce que le modèle de Pod n'a pas changé, donc son
empreinte non plus. Les anciens Pods, eux, ont été supprimés avec leur propriétaire.
Termine par une mise à l'échelle, qui ne crée aucun ReplicaSet.

```bash
kubectl -n demo-wl scale deployment web --replicas=5
kubectl -n demo-wl get replicaset
kubectl delete namespace demo-wl
```

- `--replicas=5` : le nouveau nombre de Pods voulus, écrit dans le Deployment.

```console
deployment.apps/web scaled
NAME             DESIRED   CURRENT   READY   AGE
web-65fdcb68bd   5         5         3       3s
```

Le Deployment a recopié le nombre cinq dans le même ReplicaSet, qui crée les deux Pods
manquants. La colonne `READY` vaut encore 3 parce que la commande a été lancée dans la
seconde qui suit.

## Idée reçue

« Un ReplicaSet met ses Pods à jour quand on change son modèle. » Un ReplicaSet ne
compare jamais ses Pods à son modèle : il les compte. Si tu modifies l'image dans un
ReplicaSet, les Pods en place gardent l'ancienne, et seuls les Pods créés ensuite prennent
la nouvelle. Le remplacement ordonné des Pods est le travail du Deployment, qui l'obtient
en changeant de ReplicaSet.

## Relances probables

- **Pourquoi le Deployment ne crée-t-il pas directement les Pods ?** Parce qu'une mise à
  jour progressive fait cohabiter deux versions, et qu'il faut compter les Pods de chacune
  séparément. Un ReplicaSet par version rend ce comptage trivial et laisse l'ancienne
  version disponible pour un retour arrière, détaillé dans [[wl-rollback]].
- **Comment un ReplicaSet reconnaît-il ses Pods ?** Par son sélecteur d'étiquettes, puis
  par le champ `ownerReferences` qu'il pose sur chaque Pod acquis. Un Pod sans
  propriétaire dont les étiquettes correspondent est adopté, ce que montre
  [[wl-garbage-collection]].
- **D'où vient le suffixe `65fdcb68bd` ?** C'est une empreinte du modèle de Pod, posée
  aussi comme étiquette `pod-template-hash` sur le ReplicaSet et ses Pods. Le détail du
  calcul et de son rôle est dans [[wl-pod-template-hash]].
- **Que se passe-t-il entre la commande et le conteneur qui tourne ?** La chaîne complète,
  scheduler et kubelet compris, est déroulée dans [[arch-apply-au-conteneur]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/ — Deployments : un Deployment fournit des mises à jour déclaratives pour les Pods et les ReplicaSets, et il ne faut pas gérer soi-même les ReplicaSets qu'il possède.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#how-a-replicaset-works — ReplicaSet, section « How a ReplicaSet works » : sélecteur, nombre de réplicas, modèle de Pod, et lien par `ownerReferences`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#when-to-use-a-replicaset — ReplicaSet, section « When to use a ReplicaSet » : on utilise un Deployment plutôt qu'un ReplicaSet écrit à la main.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#pod-template-hash-label — Deployments, section « Pod-template-hash label » : l'étiquette est calculée à partir du modèle de Pod du ReplicaSet.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/ — Owners and Dependents : le champ `metadata.ownerReferences` et son rôle dans la suppression des objets dépendants.
