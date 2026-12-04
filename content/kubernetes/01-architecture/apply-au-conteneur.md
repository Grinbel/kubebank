---
id: arch-apply-au-conteneur
titre: "Que se passe-t-il entre `kubectl apply` d'un Deployment et un conteneur qui tourne ?"
niveau: 2
tags: [architecture, controleurs, scheduler, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est la question qui sépare l'utilisateur de `kubectl` de celui qui a compris le système.
Le jury attend une chaîne d'acteurs dans l'ordre, et surtout l'idée que personne n'appelle
personne : chaque composant réagit à un objet qu'il voit apparaître dans l'API.

## Réponse en 30 secondes

`kubectl` envoie le Deployment à l'API server, qui authentifie la requête, vérifie les
droits, passe l'objet par l'admission, puis l'enregistre dans etcd. Le contrôleur de
Deployments, qui observe l'API, voit le nouvel objet et crée un ReplicaSet. Le contrôleur
de ReplicaSets voit ce ReplicaSet et crée les Pods, encore sans nœud. Le scheduler voit des
Pods sans nœud, en choisit un pour chacun et l'écrit dans le Pod. Le kubelet de ce nœud
voit un Pod qui lui est attribué : il demande au container runtime de créer le sandbox, de
tirer l'image et de démarrer le conteneur, puis il rapporte l'état dans l'API. Cinq
acteurs, aucun appel direct entre eux.

## Comprendre

Prends le cas le plus simple : un Deployment `web` d'un seul réplica. Trois objets entrent
en jeu. Le Deployment décrit l'application et sa version. Le ReplicaSet maintient un
nombre donné de copies identiques, les réplicas. Le Pod est une de ces copies : un groupe
d'un ou plusieurs conteneurs que le cluster place sur un nœud. Entre ta commande et le
conteneur qui répond, ces trois objets sont créés en cascade, et quatre composants
interviennent chacun pour une seule décision. Les contrôleurs, en particulier, sont des
boucles du `kube-controller-manager` qui créent ou suppriment des objets pour que la
réalité rejoigne ce qui est demandé.

```diagram
type: sequence
caption: Chaque composant réagit à un objet apparu dans l'API server et y écrit le résultat de sa décision. Aucun ne s'adresse directement à un autre.
actors: [kubectl, kube-apiserver, controller-manager, kube-scheduler, kubelet]
steps:
  - "kubectl -> kube-apiserver: POST Deployment web"
  - "note kube-apiserver: authentifie, autorise, admet, écrit dans etcd"
  - "kube-apiserver --> kubectl: 201 Created"
  - "kube-apiserver -> controller-manager: watch : Deployment créé"
  - "controller-manager -> kube-apiserver: crée le ReplicaSet"
  - "controller-manager -> kube-apiserver: crée le Pod, sans nœud"
  - "kube-apiserver -> kube-scheduler: watch : Pod sans nœud"
  - "kube-scheduler -> kube-apiserver: binding : nodeName = worker"
  - "kube-apiserver -> kubelet: watch : Pod pour mon nœud"
  - "kubelet -> kubelet: sandbox, image, conteneur"
  - "kubelet -> kube-apiserver: status : Running"
```

Tout commence par une écriture. `kubectl` traduit ton fichier en une requête HTTP vers
l'API server. Celui-ci vérifie qui tu es, vérifie que tu as le droit de créer un Deployment
dans ce namespace, fait passer l'objet par les contrôles d'admission, des modules qui peuvent compléter ou
refuser l'objet selon les règles du cluster, valide son schéma,
puis l'enregistre dans etcd. Il répond `201 Created` dès cet instant : à ce moment précis,
rien ne tourne encore. Ton Deployment est une intention enregistrée.

La suite repose sur un mécanisme appelé watch. Un composant ouvre une connexion longue vers
l'API server et lui dit : « préviens-moi de tout changement sur tel type d'objet ». Le
contrôleur de Deployments surveille ainsi les Deployments. Il voit le tien, constate
qu'aucun ReplicaSet ne lui correspond, et en crée un. Le contrôleur de ReplicaSets surveille
les ReplicaSets et les Pods. Il voit un ReplicaSet qui demande un réplica et n'en possède
aucun, et il crée un Pod. Ces deux contrôleurs tournent dans le même processus,
`kube-controller-manager`, mais ils ne se parlent pas : le second découvre le travail du
premier en lisant l'API.

Le Pod qui vient d'être créé a un champ `spec.nodeName` vide. C'est le signal qu'attend le
scheduler, qui surveille exactement cela : les Pods sans nœud. Il écarte les nœuds qui ne
conviennent pas, note ceux qui restent, choisit le mieux noté et enregistre sa décision
par une opération appelée binding, qui remplit `spec.nodeName`. Le scheduler ne démarre
rien et ne contacte pas le nœud choisi.

Le kubelet de chaque nœud surveille les Pods dont `spec.nodeName` porte son nom. Celui du
nœud retenu voit donc apparaître le Pod. Il demande au container runtime de créer le
sandbox du Pod, c'est-à-dire son espace réseau isolé, puis de tirer l'image si elle manque
sur le nœud, puis de créer et de démarrer le conteneur. Il écrit ensuite l'état observé
dans le champ `status` du Pod, et le recommence à chaque changement.

Ce fonctionnement a une conséquence pratique que tu peux citer en entretien : quand un
déploiement « ne fait rien », la chaîne te dit où chercher. Pas de ReplicaSet : regarde le
Deployment et ses événements. Un ReplicaSet mais pas de Pod : un quota ou une admission
refuse les Pods. Un Pod en phase `Pending`, c'est-à-dire en attente, et sans nœud : le scheduler n'a trouvé aucun nœud. Un Pod
avec un nœud mais pas de conteneur : le problème est sur le nœud, image ou runtime.

## Vérifie-le toi-même

Chaque maillon de la chaîne publie un événement signé de son nom : un objet Event, une
courte note que le composant écrit dans l'API. Crée un Deployment dans un namespace neuf,
un espace de noms isolé que tu supprimeras à la fin, attends qu'il soit prêt, puis lis
les événements dans l'ordre où ils ont été enregistrés. Avant de lancer la deuxième
commande, prédis l'ordre des composants dans la colonne `SOURCE`.

```bash
kubectl create namespace demo-arch
kubectl -n demo-arch create deployment web --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-arch rollout status deployment/web
```

- `-n demo-arch` : travaille dans le namespace `demo-arch`.
- `--replicas=1` : un seul Pod, pour que la chaîne se lise sans doublons.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `rollout status` : attend que le Pod du Deployment soit prêt avant de rendre la main.

```bash
kubectl -n demo-arch get events --sort-by=.metadata.resourceVersion \
  -o custom-columns=SOURCE:.reportingComponent,OBJECT:.involvedObject.kind,REASON:.reason
```

- `--sort-by=.metadata.resourceVersion` : trie par version d'enregistrement dans l'API,
  donc dans l'ordre réel d'arrivée, même quand plusieurs événements portent la même seconde.
- `-o custom-columns=...` : garde trois colonnes, le composant qui a émis l'événement,
  le type d'objet concerné et la raison.

```console
SOURCE                  OBJECT       REASON
deployment-controller   Deployment   ScalingReplicaSet
replicaset-controller   ReplicaSet   SuccessfulCreate
default-scheduler       Pod          Scheduled
kubelet                 Pod          Pulled
kubelet                 Pod          Created
kubelet                 Pod          Started
```

La colonne `SOURCE` rejoue le schéma de haut en bas : le contrôleur de Deployments, celui de
ReplicaSets, le scheduler, puis trois fois le kubelet. Si l'image n'a encore jamais servi
sur le nœud choisi, une ligne `kubelet Pod Pulling` précède `Pulled` : le kubelet annonce
le téléchargement avant de le terminer. La cascade laisse aussi une trace durable dans les
objets eux-mêmes, par le champ `ownerReferences` qui désigne le propriétaire de chacun.

```bash
kubectl -n demo-arch get pods -o 'custom-columns=POD:.metadata.name,OWNER:.metadata.ownerReferences[0].kind,NODE:.spec.nodeName'
```

- `-o 'custom-columns=...'` : affiche le nom du Pod, le type de son propriétaire et le
  nœud écrit par le scheduler ; les apostrophes protègent les crochets du shell.

```console
POD                    OWNER        NODE
web-65fdcb68bd-pmkr9   ReplicaSet   kubebank-worker
```

Le propriétaire du Pod est bien le ReplicaSet, et le nœud est celui que le scheduler a
écrit ; chez toi, ce peut être un autre worker. Supprime le namespace pour finir.

```bash
kubectl delete namespace demo-arch
```

## Idée reçue

« `kubectl apply` déploie l'application. » `kubectl apply` enregistre un objet et rend la
main. Le code de retour zéro signifie que l'API server a accepté ta description, pas que
quoi que ce soit tourne. C'est pour cela qu'un pipeline de déploiement sérieux enchaîne sur
`kubectl rollout status`, qui attend que les Pods soient réellement prêts et échoue sinon.

## Relances probables

- **Pourquoi un Deployment crée-t-il un ReplicaSet plutôt que des Pods directement ?** Parce
  qu'une mise à jour progressive demande deux générations de Pods en parallèle. Chaque
  version du modèle de Pod a son ReplicaSet, et le Deployment fait monter le nouveau
  pendant qu'il fait descendre l'ancien.
- **Que se passe-t-il si le scheduler est arrêté ?** Les Pods sont créés mais restent
  `Pending`, avec `spec.nodeName` vide. Rien n'est perdu : le scheduler les traitera en
  redémarrant, puisque l'information est dans l'API et pas dans sa mémoire.
- **Où interviennent les webhooks d'admission ?** Dans l'API server, après l'autorisation
  et avant l'écriture dans etcd. Ils s'appliquent aussi aux Pods créés par le contrôleur
  de ReplicaSets, ce qui explique qu'un Deployment soit accepté et que ses Pods soient refusés.
  Ce qui arrive quand le serveur d'un webhook tombe est dans [[ext-webhooks]].
- **Et si le control plane tombe juste après ?** Voir [[arch-panne-control-plane]].

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/controller/ — Controllers : le principe de la boucle de contrôle et la section « Control via API server », où un contrôleur agit en créant des objets dans l'API.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/ — Deployments : un Deployment crée un ReplicaSet, qui crée les Pods.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/ — Kubernetes Scheduler : le scheduler surveille les Pods sans nœud, filtre, note, puis notifie l'API server de sa décision par un binding.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#efficient-detection-of-changes — Kubernetes API Concepts, section « Efficient detection of changes » : le mécanisme de watch.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-versions — Kubernetes API Concepts, section « Resource versions » : les versions de ressource d'un même type se comparent comme des entiers croissants.
- #link https://kubernetes.io/docs/concepts/security/controlling-access/ — Controlling Access to the Kubernetes API : l'ordre authentification, autorisation, admission.
