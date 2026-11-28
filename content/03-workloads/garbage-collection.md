---
id: wl-garbage-collection
titre: "Quand tu supprimes un Deployment, qui supprime ses Pods, et comment peux-tu les garder ?"
niveau: 4
tags: [garbage-collection, ownerreferences, suppression]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste la compréhension du lien de propriété entre objets, qui explique à la fois
la suppression en cascade, les objets bloqués en `Terminating` et l'adoption. Il attend
les trois modes de cascade et un cas où chacun sert. La réponse qui inquiète est « le
Deployment supprime ses Pods », alors que le Deployment n'existe déjà plus.

## Réponse en 30 secondes

Chaque objet créé par un contrôleur porte un champ `ownerReferences` qui désigne son
propriétaire par son UID. Quand je supprime un Deployment, c'est le garbage collector, un
contrôleur du control plane, qui supprime ses dépendants en suivant ces références. Trois
modes existent. En `background`, le mode par défaut, le Deployment disparaît tout de
suite et le nettoyage suit. En `foreground`, il reste visible avec un finalizer jusqu'à ce
que ses dépendants soient supprimés. En `orphan`, les dépendants survivent et perdent leur
référence. Un contrôleur adopte ensuite tout objet sans propriétaire qui correspond à son
sélecteur. C'est ce qui permet de remplacer un Deployment sans redémarrer un seul Pod.

## Comprendre

Dans le laboratoire, un Deployment `web` possède un ReplicaSet, qui possède trois Pods.
Supprime le Deployment avec `--cascade=orphan` : le ReplicaSet et les Pods continuent de
tourner, et la référence au propriétaire a disparu du ReplicaSet. Recrée ensuite le même
Deployment. Il retrouve le ReplicaSet, s'y inscrit comme propriétaire, et les trois Pods
n'ont pas bougé : mêmes noms, mêmes UID. Le Deployment a changé d'identité sans que
l'application le sache.

Le lien de propriété tient dans `metadata.ownerReferences`. Chaque entrée donne le type,
le nom et surtout l'UID du propriétaire, l'identifiant unique que l'API attribue à chaque
objet créé. Le nom ne suffit pas : un Deployment `web` supprimé puis recréé a un nouvel
UID, et il n'est pas le propriétaire des objets de l'ancien. Deux booléens complètent
l'entrée. `controller: true` désigne le contrôleur qui gère l'objet, un seul au plus.
`blockOwnerDeletion: true` dit que ce dépendant doit avoir disparu avant que son
propriétaire puisse être retiré lors d'une suppression `foreground`.

Le garbage collector observe tous les objets et tient le graphe de ces références. Quand
un propriétaire disparaît, il supprime les dépendants qui n'ont plus aucun propriétaire
vivant. Les trois modes de cascade ne changent que l'ordre et le sort des dépendants.

| Mode | Le propriétaire | Les dépendants | Usage |
|---|---|---|---|
| `background`, par défaut | supprimé tout de suite | supprimés ensuite par le garbage collector | le cas courant |
| `foreground` | reste visible, avec `deletionTimestamp` et le finalizer `foregroundDeletion` | supprimés d'abord | script qui doit attendre la fin réelle du nettoyage |
| `orphan` | supprimé tout de suite | conservés, référence retirée | remplacer un contrôleur sans toucher aux Pods |

```diagram
type: sequence
caption: En mode foreground, le Deployment reste dans l'API tant que ses dépendants existent. Le finalizer foregroundDeletion est retiré en dernier.
actors: [kubectl, kube-apiserver, garbage collector, kubelet]
steps:
  - "kubectl -> kube-apiserver: DELETE Deployment, mode Foreground"
  - "note kube-apiserver: deletionTimestamp + finalizer"
  - "kube-apiserver --> kubectl: accepté, l'objet existe encore"
  - "garbage collector -> kube-apiserver: DELETE ReplicaSet, puis Pods"
  - "kube-apiserver -> kubelet: Pods en cours de suppression"
  - "kubelet -> kubelet: arrête les conteneurs"
  - "kubelet --> kube-apiserver: Pods arrêtés, objets retirés"
  - "garbage collector => kube-apiserver: retire le finalizer"
  - "note kube-apiserver: le Deployment disparaît"
```

Un finalizer est une entrée de `metadata.finalizers` qui interdit à l'API de retirer
l'objet tant qu'elle est présente. La suppression `foreground` s'appuie sur ce mécanisme :
l'API pose `foregroundDeletion` sur le propriétaire dès l'étape 1, et le garbage collector
ne le retire qu'à l'étape 7, quand plus aucun dépendant bloquant n'existe. C'est aussi
pourquoi un objet peut rester bloqué en `Terminating` : un dépendant qui ne part pas,
souvent à cause de son propre finalizer, retient toute la chaîne au-dessus de lui.

L'adoption est le mouvement inverse. Un contrôleur cherche les objets qui correspondent
à son sélecteur d'étiquettes. S'il en trouve un sans contrôleur propriétaire, il s'y
inscrit. S'il possède un objet dont les étiquettes ne correspondent plus, il le libère en
retirant sa référence. Le sélecteur désigne les candidats, et `ownerReferences` enregistre
la décision. Deux conséquences en découlent. Retirer une étiquette d'un Pod le sort de
son ReplicaSet sans le tuer, ce qui est utile pour l'examiner pendant que le ReplicaSet
le remplace. Et un Pod nu dont les étiquettes correspondent au sélecteur d'un ReplicaSet
est adopté, puis éventuellement supprimé s'il est en trop.

## Vérifie-le toi-même

Écris le manifeste dans un fichier, car il sert quatre fois. Le conteneur ignore le
signal d'arrêt, parce que `sleep` y tourne comme premier processus et que le noyau ne lui
livre pas un SIGTERM qu'il ne gère pas. Le Pod met donc les dix secondes de son délai
d'arrêt à disparaître, ce qui laisse le temps d'observer.

```bash
cat > /tmp/web.yaml <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      terminationGracePeriodSeconds: 10
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sleep", "3600"]
EOF
kubectl create namespace demo-wl
kubectl apply -n demo-wl -f /tmp/web.yaml
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl get pods -o jsonpath='{.items[0].metadata.ownerReferences}{"\n"}'
```

- `cat > /tmp/web.yaml <<'EOF'` : écrit dans le fichier le texte placé jusqu'à `EOF`.
- `-n demo-wl` : le namespace de l'essai.
- `-f /tmp/web.yaml` : le fichier du manifeste.
- `-o jsonpath='{.items[0].metadata.ownerReferences}{"\n"}'` : affiche les références de
  propriété du premier Pod.

```console
[{"apiVersion":"apps/v1","blockOwnerDeletion":true,"controller":true,"kind":"ReplicaSet","name":"web-54569bcc76","uid":"013f7e1b-3ee9-410d-a56f-d5f06fd78827"}]
```

Supprime le Deployment sans option, donc en mode `background`, et liste aussitôt les trois
étages. Prédis lesquels sont encore là.

```bash
kubectl -n demo-wl delete deployment web --wait=false
kubectl -n demo-wl get deployment,rs,pods
```

- `--wait=false` : rend la main sans attendre la disparition de l'objet.
- `get deployment,rs,pods` : liste les trois types d'objets en une commande.

```console
deployment.apps "web" deleted from demo-wl namespace
NAME                       READY   STATUS        RESTARTS   AGE
pod/web-54569bcc76-4mgg6   1/1     Terminating   0          1s
pod/web-54569bcc76-k57sq   1/1     Terminating   0          1s
pod/web-54569bcc76-p2njp   1/1     Terminating   0          1s
```

Le Deployment et le ReplicaSet ont déjà disparu, et les Pods s'arrêtent sans eux. Attends
que les Pods soient partis, recrée le Deployment, puis supprime-le en mode `foreground`.

```bash
kubectl apply -n demo-wl -f /tmp/web.yaml
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl delete deployment web --cascade=foreground --wait=false
kubectl -n demo-wl get deployment,rs,pods
kubectl -n demo-wl get deployment web \
  -o jsonpath='{.metadata.deletionTimestamp}{"\t"}{.metadata.finalizers}{"\n"}'
```

- `--cascade=foreground` : demande la suppression des dépendants avant celle du propriétaire.
- `-o jsonpath='...'` : affiche l'heure de la demande de suppression et les finalizers du
  Deployment, séparés par une tabulation.

```console
deployment.apps "web" deleted from demo-wl namespace
NAME                  READY   UP-TO-DATE   AVAILABLE   AGE
deployment.apps/web   0/3     0            0           1s

NAME                             DESIRED   CURRENT   READY   AGE
replicaset.apps/web-54569bcc76   3         0         0       1s

NAME                       READY   STATUS        RESTARTS   AGE
pod/web-54569bcc76-4248g   1/1     Terminating   0          1s
pod/web-54569bcc76-9fdsj   1/1     Terminating   0          1s
pod/web-54569bcc76-rr6nl   1/1     Terminating   0          1s
2026-11-27T21:40:38Z	["foregroundDeletion"]
```

`kubectl` annonce la suppression, mais le Deployment et le ReplicaSet sont toujours
listés. Ils portent une heure de suppression et le finalizer `foregroundDeletion`, et ils
ne disparaîtront qu'après les Pods, dix secondes plus tard. Attends, recrée encore le
Deployment, et supprime-le cette fois en mode `orphan`.

```bash
kubectl apply -n demo-wl -f /tmp/web.yaml
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl delete deployment web --cascade=orphan
kubectl -n demo-wl get deployment,rs,pods \
  -o 'custom-columns=KIND:.kind,NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].name,UID:.metadata.uid'
```

- `--cascade=orphan` : supprime le propriétaire et laisse ses dépendants en place.
- `-o 'custom-columns=...'` : affiche le type, le nom, le propriétaire et l'UID de chaque objet.

```console
deployment.apps "web" deleted from demo-wl namespace
KIND         NAME                   OWNER            UID
ReplicaSet   web-54569bcc76         <none>           5a1251b3-b709-4c9e-9f7e-539e98891c73
Pod          web-54569bcc76-46nzf   web-54569bcc76   7ac55580-dd24-451f-82c0-1f2b2bd3b975
Pod          web-54569bcc76-cv9qd   web-54569bcc76   7d25444a-8175-4a1f-984b-289aa126c7db
Pod          web-54569bcc76-wskp8   web-54569bcc76   7b556eef-73b6-4b1f-b44e-b3b8ecca8898
```

Plus de Deployment, et le ReplicaSet n'a plus de propriétaire. Les Pods gardent le leur,
le ReplicaSet, qui continue de les surveiller. Applique le manifeste une quatrième fois
et relance la même commande. Prédis si de nouveaux Pods apparaissent.

```bash
kubectl apply -n demo-wl -f /tmp/web.yaml
```

```console
deployment.apps/web created
KIND         NAME                   OWNER            UID
Deployment   web                    <none>           fe425df4-78ad-4e1d-a67a-8423038b87b9
ReplicaSet   web-54569bcc76         web              5a1251b3-b709-4c9e-9f7e-539e98891c73
Pod          web-54569bcc76-46nzf   web-54569bcc76   7ac55580-dd24-451f-82c0-1f2b2bd3b975
Pod          web-54569bcc76-cv9qd   web-54569bcc76   7d25444a-8175-4a1f-984b-289aa126c7db
Pod          web-54569bcc76-wskp8   web-54569bcc76   7b556eef-73b6-4b1f-b44e-b3b8ecca8898
```

Le Deployment est neuf, son UID le prouve, mais le ReplicaSet et les Pods ont les mêmes
UID qu'avant : ils ont été adoptés, pas recréés. Fais la même chose à l'échelle d'un Pod.
Retire-lui l'étiquette que le ReplicaSet sélectionne, en remplaçant le nom par l'un des
tiens.

```bash
kubectl -n demo-wl label pod web-54569bcc76-46nzf app-
kubectl -n demo-wl get pods \
  -o 'custom-columns=NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].name,APP:.metadata.labels.app,STATUS:.status.phase'
```

- `label pod ... app-` : le tiret final retire l'étiquette `app` du Pod.
- `-o 'custom-columns=...'` : affiche le nom, le propriétaire, l'étiquette `app` et la
  phase de chaque Pod.

```console
pod/web-54569bcc76-46nzf unlabeled
NAME                   OWNER            APP      STATUS
web-54569bcc76-46nzf   <none>           <none>   Running
web-54569bcc76-cv9qd   web-54569bcc76   web      Running
web-54569bcc76-qb5zz   web-54569bcc76   web      Running
web-54569bcc76-wskp8   web-54569bcc76   web      Running
```

Le Pod tourne toujours, mais il n'appartient plus à personne, et le ReplicaSet a créé
`qb5zz` pour revenir à trois. Rends-lui son étiquette, puis nettoie.

```bash
kubectl -n demo-wl label pod web-54569bcc76-46nzf app=web
kubectl -n demo-wl get pods \
  -o 'custom-columns=NAME:.metadata.name,OWNER:.metadata.ownerReferences[0].name,APP:.metadata.labels.app,DELETING:.metadata.deletionTimestamp'
kubectl delete namespace demo-wl
rm /tmp/web.yaml
```

- `label pod ... app=web` : remet l'étiquette sur le Pod.
- `DELETING:.metadata.deletionTimestamp` : cette colonne n'est remplie que pour un Pod en
  cours de suppression. Elle affiche l'échéance de son arrêt, soit l'heure de la demande
  plus le délai d'arrêt de dix secondes.

```console
pod/web-54569bcc76-46nzf labeled
NAME                   OWNER            APP   DELETING
web-54569bcc76-46nzf   web-54569bcc76   web   <none>
web-54569bcc76-cv9qd   web-54569bcc76   web   <none>
web-54569bcc76-qb5zz   web-54569bcc76   web   2026-11-27T21:41:17Z
web-54569bcc76-wskp8   web-54569bcc76   web   <none>
```

Le Pod a été adopté de nouveau. Le ReplicaSet en compte alors quatre pour trois voulus, et
il en supprime un : ici le plus récent, `qb5zz`.

## Idée reçue

« `kubectl delete` a rendu la main, donc tout est supprimé. » En mode par défaut, la
commande attend seulement la disparition de l'objet que tu as nommé. Ses dépendants sont
nettoyés après, et leurs conteneurs peuvent tourner encore pendant tout leur délai
d'arrêt. Un script qui recrée aussitôt les mêmes ressources, ou qui démonte un stockage
utilisé par ces Pods, doit demander `--cascade=foreground`.

## Relances probables

- **Pourquoi un objet reste-t-il en `Terminating` ?** Parce qu'un finalizer n'a pas été
  retiré, sur lui ou sur un de ses dépendants. On cherche quel
  contrôleur devait le retirer et pourquoi il ne le fait pas. Retirer le finalizer à la
  main court-circuite le nettoyage qu'il protégeait. La démarche
  complète de déblocage est dans [[dbg-terminating-finalizer]].
- **À quoi sert `--cascade=orphan` en pratique ?** À remplacer un contrôleur sans toucher
  à ses Pods. Le sélecteur d'un Deployment est immuable : pour le changer, on supprime le
  Deployment en mode `orphan` et on en crée un nouveau, qui adopte ou non l'existant
  selon son sélecteur.
- **Une référence de propriété peut-elle traverser les namespaces ?** Non. Un propriétaire
  doit être dans le même namespace que son dépendant, ou être de portée cluster. Une
  référence vers un autre namespace est traitée comme absente, et le dépendant peut alors
  être supprimé par le garbage collector.
- **Quel rapport avec le suffixe des ReplicaSets ?** L'adoption d'un ReplicaSet par un
  Deployment passe par le sélecteur, puis par la comparaison des modèles de Pod, décrite
  dans [[wl-pod-template-hash]].

## Ce qui distingue une réponse senior

Une réponse senior relie ce mécanisme à des incidents. Elle sait qu'un ReplicaSet adopte
un Pod nu dont les étiquettes correspondent, et qu'il peut donc supprimer un Pod de
débogage lancé avec les mauvaises étiquettes. Elle utilise l'inverse volontairement :
retirer une étiquette met un Pod fautif en quarantaine pour l'examiner, pendant que le
ReplicaSet le remplace. Si le Service sélectionne la même étiquette, il cesse aussi de lui
envoyer du trafic. Elle sait que deux contrôleurs aux sélecteurs qui se recouvrent se
disputent les mêmes Pods, et que l'API ne l'empêche pas. Elle choisit `foreground` dans les scripts de démontage, où
l'ordre compte. Et devant un objet bloqué en `Terminating`, elle lit les finalizers et
les événements avant d'agir, parce qu'un finalizer forcé laisse derrière lui la ressource
externe qu'il devait libérer.

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/garbage-collection/#cascading-deletion — Garbage Collection, section « Cascading deletion » : les modes foreground et background, le mode background par défaut, et les dépendants orphelins.
- #link https://kubernetes.io/docs/concepts/architecture/garbage-collection/#foreground-deletion — Garbage Collection, section « Foreground cascading deletion » : `deletionTimestamp`, finalizer `foregroundDeletion`, et rôle de `blockOwnerDeletion`.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/ — Owners and Dependents : le champ `ownerReferences`, l'UID du propriétaire, `blockOwnerDeletion`, l'interdiction des références entre namespaces et le sort d'une référence invalide.
- #link https://kubernetes.io/docs/tasks/administer-cluster/use-cascading-deletion/ — Use Cascading Deletion in a Cluster : les trois valeurs de l'option `--cascade` de `kubectl delete`.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/ — Finalizers : un finalizer retient l'objet tant qu'il est présent, et le retirer à la main est déconseillé.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#how-a-replicaset-works — ReplicaSet, section « How a ReplicaSet works » : un Pod sans contrôleur propriétaire dont les étiquettes correspondent au sélecteur est acquis par le ReplicaSet.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#isolating-pods-from-a-replicaset — ReplicaSet, section « Isolating Pods from a ReplicaSet » : changer les étiquettes d'un Pod le retire du ReplicaSet, qui le remplace.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#label-selector-updates — Deployments, section « Label selector updates » : le sélecteur est immuable, et son changement passe par une suppression avec `--cascade=orphan`.
