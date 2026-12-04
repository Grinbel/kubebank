---
id: ext-controleur
titre: "Comment est construit un contrôleur Kubernetes : informers, workqueue, réconciliation ?"
niveau: 4
tags: [controleur, informer, workqueue, reconciliation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu peux écrire ou relire le code d'un operator, pas seulement en
installer. Il attend trois mots, informer, workqueue, réconciliation, et surtout la raison
de cette architecture. La réponse qui l'inquiète décrit un programme qui réagit à
l'événement « créé » d'une façon et à l'événement « modifié » d'une autre.

## Réponse en 30 secondes

Un contrôleur a trois étages. Un informer liste puis surveille un type d'objet et tient
une copie locale à jour, pour que les lectures ne chargent pas l'API server. À chaque
changement, il ne transmet pas l'événement : il dépose la clé de l'objet dans une
workqueue, qui déduplique les clés et espace les nouvelles tentatives après une erreur.
Des workers prennent une clé et appellent la fonction de réconciliation. Cette fonction
relit l'état voulu et l'état observé, puis corrige l'écart. Elle est idempotente et ignore
ce qui a déclenché l'appel : elle réagit à l'état, pas à l'événement. C'est ce
qui permet au contrôleur de rater des événements, de redémarrer, et de converger quand
même.

## Comprendre

Sur le laboratoire, un script `reconcile.sh` joue le rôle d'un contrôleur pour le type
`Site`. Tu lui donnes un namespace et un nom, rien d'autre. Pendant qu'il ne tourne pas,
tu changes deux fois le nombre de réplicas d'un `Site` et tu supprimes son Deployment. Tu
le lances une seule fois, et tout est en ordre. Il n'a jamais su ce qui s'était passé : il
a comparé ce qui est demandé à ce qui existe.

```diagram
type: blocks
caption: L'informer alimente un cache et une file de clés. La réconciliation ne reçoit qu'une clé, lit l'état dans le cache et écrit ses corrections dans l'API.
nodes:
  - {id: inf, label: informer, sub: "list, puis watch", at: [1, 1]}
  - {id: q, label: workqueue, sub: "clés namespace/nom", at: [2, 1]}
  - {id: rec, label: "reconcile(clé)", sub: "compare, corrige l'écart", at: [3, 1], style: accent}
  - {id: cache, label: cache local, sub: "copie des objets", at: [2, 2], style: store}
  - {id: api, label: kube-apiserver, sub: "source de vérité", at: [1, 3], w: 3}
edges:
  - api -> inf: événements
  - inf -> q: dépose la clé
  - inf -> cache: met à jour
  - q -> rec: une clé
  - rec --> cache: lit
  - rec -> api: écrit
```

L'informer résout un problème de charge. Un contrôleur qui interrogerait l'API server à
chaque décision le saturerait. L'informer fait une seule liste initiale, puis ouvre un
watch, et range chaque objet reçu dans un cache en mémoire. Le code du contrôleur lit dans
ce cache. La contrepartie est que cette copie peut avoir un instant de retard sur l'API,
ce que la réconciliation doit tolérer.

La workqueue sépare la réception d'un changement de son traitement. Elle ne contient que
des clés, jamais d'objets ni d'événements. Trois propriétés en découlent. Dix
modifications rapides du même objet ne laissent qu'une clé dans la file, donc un seul
traitement. Une même clé n'est jamais traitée par deux workers à la fois. Et une
réconciliation qui échoue est remise dans la file avec un délai croissant, au lieu de
tourner en boucle. Le contrôleur d'exemple du projet Kubernetes le fait en quelques
lignes :

```text
	err := c.syncHandler(ctx, objRef)
	if err == nil {
		// If no error occurs then we Forget this item so it does not
		// get queued again until another change happens.
		c.workqueue.Forget(objRef)
		(…)
		return true
	}
	(…)
	// since we failed, we should requeue the item to work on later.  This
	// method will add a backoff to avoid hotlooping on particular items
	(…)
	c.workqueue.AddRateLimited(objRef)
```

La réconciliation est le seul endroit où l'on réfléchit. Elle reçoit une clé, lit l'objet
et tout ce dont elle a besoin, calcule ce qui devrait exister, et écrit la différence.
Puisqu'elle repart toujours de l'état présent, l'appeler dix fois donne le même résultat
qu'une fois : elle est idempotente. Et puisqu'elle ne regarde pas l'événement, elle traite
de la même façon une création, une modification, un redémarrage du contrôleur ou une
resynchronisation périodique. La documentation de controller-runtime est explicite : il ne
faut pas de logique différente selon le type d'événement.

Cette discipline vient d'un constat : les événements se perdent. Un contrôleur arrêté dix
minutes n'a reçu aucun des événements de ces dix minutes, et un watch interrompu trop
longtemps repart d'une nouvelle liste, sans rejouer l'historique. L'état, lui, est
toujours lisible dans l'API. Un programme qui réagit aux fronts, les changements, accumule
les erreurs ; un programme qui lit le niveau, l'état présent, se corrige à chaque passage.

Deux mécanismes complètent le tableau. Le contrôleur marque les objets qu'il crée avec une
`ownerReference` vers leur parent, donc le garbage collector, le composant du control
plane qui supprime les objets dont le propriétaire a disparu, les supprime avec lui sans
code de nettoyage. Et il surveille aussi ces objets enfants : quand l'un d'eux change, il
remet la clé du parent dans la file. Sans ce second watch, le `status` du parent reste en
retard, ce que l'expérience ci-dessous montre.

## Vérifie-le toi-même

L'expérience suppose la CRD `sites` de [[ext-crd-schema]], avec ses sous-ressources
`status` et `scale`, et le namespace `demo-ext`. Écris d'abord la fonction de
réconciliation, en shell.

```bash
cat > reconcile.sh <<'EOF'
#!/bin/sh
# reconcile.sh <namespace> <nom> : amène le cluster vers l'état décrit par un Site.
# Le script ne reçoit qu'une clé. Il relit tout le reste dans l'API à chaque appel.
ns="$1"; name="$2"
uid=$(kubectl -n "$ns" get site "$name" -o jsonpath='{.metadata.uid}' 2>/dev/null)
if [ -z "$uid" ]; then
  echo "$ns/$name : le Site n'existe plus, rien à faire"
  exit 0
fi
image=$(kubectl -n "$ns" get site "$name" -o jsonpath='{.spec.image}')
replicas=$(kubectl -n "$ns" get site "$name" -o jsonpath='{.spec.replicas}')

# État voulu : un Deployment site-<nom>, possédé par le Site, décrit en entier.
kubectl apply --server-side --field-manager=site-controller --force-conflicts -f - <<MANIFEST
apiVersion: apps/v1
kind: Deployment
metadata:
  name: site-$name
  namespace: $ns
  ownerReferences:
    - apiVersion: ext.kubebank.example/v1
      kind: Site
      name: $name
      uid: $uid
      controller: true
spec:
  replicas: $replicas
  selector:
    matchLabels:
      site: $name
  template:
    metadata:
      labels:
        site: $name
    spec:
      containers:
        - name: web
          image: $image
          args: ["netexec", "--http-port=8080"]
MANIFEST

# État observé : recopié dans le status du Site, par la sous-ressource.
ready=$(kubectl -n "$ns" get deployment "site-$name" -o jsonpath='{.status.readyReplicas}')
kubectl -n "$ns" patch site "$name" --subresource=status --type=merge \
  -p "{\"status\":{\"readyReplicas\":${ready:-0},\"selector\":\"site=$name\"}}"
EOF
chmod +x reconcile.sh
```

- `+x` : rend le script exécutable.

Le script tient entre les deux `EOF`. Il applique le Deployment par Server-Side Apply sous
le nom `site-controller`, en forçant les conflits comme le fait un contrôleur, voir
[[ext-ssa]]. Il écrit le `status` par la sous-ressource. Si l'objet `vitrine` de
[[ext-crd-schema]] existe encore, supprime-le d'abord avec
`kubectl -n demo-ext delete site vitrine`. Crée maintenant un `Site`, puis
réconcilie-le deux fois après le déploiement.

```bash
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: vitrine
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
  replicas: 2
EOF
./reconcile.sh demo-ext vitrine
kubectl -n demo-ext rollout status deployment/site-vitrine
./reconcile.sh demo-ext vitrine
./reconcile.sh demo-ext vitrine
kubectl -n demo-ext get deployment site-vitrine -o jsonpath='{.metadata.generation}{"\n"}'
```

- `-n demo-ext` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard.
- `-o jsonpath='{.metadata.generation}{"\n"}'` : affiche le compteur de modifications de la
  `spec` du Deployment.

```console
site.ext.kubebank.example/vitrine created
deployment.apps/site-vitrine serverside-applied
site.ext.kubebank.example/vitrine patched
Waiting for deployment "site-vitrine" rollout to finish: 0 of 2 updated replicas are available...
deployment "site-vitrine" successfully rolled out
deployment.apps/site-vitrine serverside-applied
site.ext.kubebank.example/vitrine patched
deployment.apps/site-vitrine serverside-applied
site.ext.kubebank.example/vitrine patched (no change)
1
```

Le deuxième appel met à jour le `status`, le troisième ne change plus rien, et la
génération du Deployment est restée à 1 : la réconciliation est idempotente. Fais
maintenant trois changements sans appeler le script, comme si le contrôleur était arrêté.
Prédis ce qu'un seul appel va rétablir.

```bash
kubectl -n demo-ext scale site vitrine --replicas=5
kubectl -n demo-ext scale site vitrine --replicas=3
kubectl -n demo-ext delete deployment site-vitrine
./reconcile.sh demo-ext vitrine
kubectl -n demo-ext rollout status deployment/site-vitrine
./reconcile.sh demo-ext vitrine
kubectl -n demo-ext get sites
```

- `--replicas` : le nombre de réplicas écrit dans le `Site` par sa sous-ressource `scale`.

```console
site.ext.kubebank.example/vitrine scaled
site.ext.kubebank.example/vitrine scaled
deployment.apps "site-vitrine" deleted from demo-ext namespace
deployment.apps/site-vitrine serverside-applied
site.ext.kubebank.example/vitrine patched
Waiting for deployment "site-vitrine" rollout to finish: 0 of 3 updated replicas are available...
Waiting for deployment "site-vitrine" rollout to finish: 1 of 3 updated replicas are available...
deployment "site-vitrine" successfully rolled out
deployment.apps/site-vitrine serverside-applied
site.ext.kubebank.example/vitrine patched
NAME      VOULUS   PRÊTS   DOMAINE   AGE
vitrine   3        3                 3s
```

Le script n'a rien su du passage par cinq réplicas ni de la suppression. Il a lu trois
réplicas voulus et aucun Deployment, et il a créé un Deployment de trois réplicas. Branche
maintenant le script sur un watch, pour qu'il se déclenche seul, et crée un second `Site`.

```bash
timeout 45 kubectl get sites -A --watch \
  -o jsonpath='{.metadata.namespace}{" "}{.metadata.name}{"\n"}' \
  | while read -r ns name; do ./reconcile.sh "$ns" "$name"; done &
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: blog
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
EOF
```

- `timeout 45` : arrête la boucle au bout de 45 secondes.
- `-A` : surveille les `Site` de tous les namespaces.
- `--watch` : après la liste initiale, écrit une ligne à chaque changement d'un `Site`.
- `-o jsonpath='...'` : réduit chaque ligne à la clé, namespace et nom.
- `-r` : `read` ne traite pas la barre oblique inverse comme un caractère spécial.

Attends une vingtaine de secondes, puis compare les `Site` et les Deployments.

```bash
kubectl -n demo-ext get sites
kubectl -n demo-ext get deployments
```

```console
deployment.apps/site-vitrine serverside-applied
site.ext.kubebank.example/vitrine patched (no change)
site.ext.kubebank.example/blog created
deployment.apps/site-blog serverside-applied
site.ext.kubebank.example/blog patched
deployment.apps/site-blog serverside-applied
site.ext.kubebank.example/blog patched (no change)
NAME      VOULUS   PRÊTS   DOMAINE   AGE
blog      1        0                 20s
vitrine   3        3                 27s
NAME           READY   UP-TO-DATE   AVAILABLE   AGE
site-blog      1/1     1            1           20s
site-vitrine   3/3     3            3           25s
```

La boucle a réconcilié `vitrine` au démarrage, à cause de la liste initiale, puis `blog`
deux fois : à sa création, puis parce que l'écriture du `status` est elle-même un
changement du `Site`. Le second passage n'a rien changé, donc la boucle s'est tue. Regarde
la colonne `PRÊTS` de `blog` : 0, alors que son Deployment est `1/1`. Le Deployment est
devenu prêt après le dernier passage, et ce contrôleur ne surveille que les `Site`. Un vrai
contrôleur surveille aussi les Deployments qu'il possède. Supprime enfin les deux `Site`.

```bash
kubectl -n demo-ext delete site vitrine blog
kubectl -n demo-ext get deployments
```

```console
site.ext.kubebank.example "vitrine" deleted from demo-ext namespace
site.ext.kubebank.example "blog" deleted from demo-ext namespace
demo-ext/vitrine : le Site n'existe plus, rien à faire
demo-ext/blog : le Site n'existe plus, rien à faire
No resources found in demo-ext namespace.
```

Si la boucle tourne encore, elle reçoit les deux suppressions comme des clés ordinaires,
et la réconciliation constate que l'objet n'existe plus. Le script ne contient aucune
ligne de suppression : le garbage collector a supprimé les Deployments en quelques
secondes, parce que leur `ownerReference` désigne les `Site`. Efface enfin le script avec
`rm reconcile.sh`.

## Idée reçue

« Un contrôleur réagit aux événements : un handler pour la création, un pour la
modification, un pour la suppression. » Les handlers d'un informer existent, mais ils ne
font qu'une chose, déposer une clé dans la file. Toute la logique vit dans une seule
fonction qui ignore pourquoi elle est appelée. Un contrôleur qui met sa logique dans les
handlers fonctionne en démonstration et dérive en production, au premier événement manqué.

## Relances probables

- **Que se passe-t-il si la réconciliation échoue ?** Elle renvoie une erreur, et la clé
  est remise dans la file avec un délai qui croît à chaque échec. Le contrôleur d'exemple
  combine un délai exponentiel par clé, de 5 millisecondes à 1000 secondes, et une limite
  globale de débit.
- **Pourquoi ne pas lire directement l'API server dans la réconciliation ?** Parce que
  chaque lecture serait une requête, multipliée par le nombre d'objets et de passages. Le
  cache de l'informer rend les lectures locales. Ce que ce cache implique est traité dans
  [[ext-controleur-garanties]].
- **Comment le contrôleur nettoie-t-il une ressource externe à la suppression ?** Le
  garbage collector ne connaît que les objets du cluster. Pour le reste, le contrôleur
  pose un finalizer et fait le nettoyage quand `deletionTimestamp` apparaît, voir
  [[ext-finalizers]].
- **Quels outils pour écrire un vrai contrôleur ?** En Go, la bibliothèque client-go
  fournit informers et workqueue, et controller-runtime, sur laquelle s'appuie
  Kubebuilder, les assemble derrière une seule fonction `Reconcile`. La documentation
  liste aussi des cadres pour Java, Python, Rust ou .NET.

## Ce qui distingue une réponse senior

Une réponse senior parle de ce que la réconciliation doit garantir, pas des bibliothèques.
Elle impose l'ensemble de l'état à chaque passage, au lieu de corriger seulement le champ
qui a changé. Elle donne aux objets créés des noms déterministes, pour qu'une création
rejouée échoue proprement au lieu de produire un doublon. Elle n'écrit dans le `status`
que si la valeur a changé, parce que chaque écriture réveille le contrôleur lui-même et
tous ceux qui surveillent ce type. Elle surveille les objets enfants et remonte à leur
propriétaire par l'`ownerReference`, sans quoi le `status` ment, comme dans l'expérience.
Enfin elle dimensionne : nombre de workers, limite de débit de la file, coût de la liste
initiale sur un cluster de dix mille objets. Elle sait que tout cela consomme la capacité
de l'API server, dont le partage est décrit dans [[ext-apf]].

## Sources

- #link https://kubernetes.io/docs/concepts/architecture/controller/ — Controllers : la boucle de contrôle, qui rapproche l'état courant de l'état voulu en passant par l'API server.
- #link https://github.com/kubernetes/sample-controller/blob/kubernetes-1.37.0/docs/controller-client-go.md — sample-controller, « client-go under the hood » : le reflector qui liste et surveille, l'informer, l'indexer qui sert de cache, les handlers qui déposent une clé dans la workqueue.
- #link https://github.com/kubernetes/sample-controller/blob/kubernetes-1.37.0/controller.go — sample-controller, `controller.go` : l'extrait cité (`Forget`, `AddRateLimited`), les bornes du délai exponentiel, et `handleObject` qui remet en file le propriétaire d'un Deployment modifié.
- #link https://github.com/kubernetes/client-go/blob/master/util/workqueue/doc.go — client-go, paquet `workqueue` : une clé ajoutée plusieurs fois n'est traitée qu'une fois, et jamais par deux workers en même temps.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#efficient-detection-of-changes — Kubernetes API Concepts, section « Efficient detection of changes » : l'historique des changements est borné ; au-delà, le client reçoit `410 Gone` et doit relister.
- #link https://github.com/kubernetes-sigs/controller-runtime/blob/main/FAQ.md — controller-runtime, FAQ : une réconciliation idempotente, sans logique par type d'événement, qui impose tout l'état à chaque passage ; noms déterministes face à un cache en retard.
- #link https://kubernetes.io/docs/concepts/architecture/garbage-collection/#owners-dependents — Garbage Collection, section « Owners and dependents » : les objets dépendants sont supprimés avec leur propriétaire grâce aux `ownerReferences`.
- #link https://github.com/kubernetes-sigs/kubebuilder/blob/master/README.md — Kubebuilder, README : Kubebuilder est développé au-dessus des bibliothèques controller-runtime et controller-tools.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/#writing-operator — Operator pattern, section « Writing your own operator » : les bibliothèques et cadres disponibles selon le langage.
- #link https://kubernetes.io/docs/reference/using-api/server-side-apply/#using-server-side-apply-in-a-controller — Server-Side Apply, section « Using Server-Side Apply in a controller » : un contrôleur applique son état voulu et force les conflits.
