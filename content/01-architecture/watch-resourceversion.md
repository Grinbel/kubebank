---
id: arch-watch
titre: "Comment fonctionne un watch, et que signifie l'erreur « too old resource version » ?"
niveau: 4
tags: [watch, resourceversion, api-server]
verifie: cluster
---

## Ce que l'intervieweur cherche

Tout Kubernetes repose sur des composants qui réagissent à des changements, et le jury
veut savoir si tu connais le protocole qui les leur apporte. Il attend l'enchaînement list
puis watch, le rôle de `resourceVersion`, et ce qui se passe quand un client revient trop
tard. La réponse qui l'inquiète est « les contrôleurs interrogent l'API à intervalles
réguliers ».

## Réponse en 30 secondes

Un watch est une requête HTTP longue : le client demande à l'API server de lui envoyer
chaque changement d'un type d'objet. Le protocole est toujours list puis watch. Le client
liste les objets et reçoit avec la liste une `resourceVersion` qui date cet état. Il ouvre
ensuite un watch à partir de cette version, et reçoit les événements ADDED, MODIFIED et
DELETED survenus depuis, dans l'ordre et sans trou. Si la connexion tombe, il reprend à la
dernière version reçue. L'API server ne garde qu'un historique court : si la version
demandée en est sortie, il répond 410 Gone, « too old resource version », et le client
doit relister. Les bookmarks, des événements qui ne portent qu'une version, rendent ce cas
rare.

## Comprendre

Dans le laboratoire, tu listes les ConfigMaps d'un namespace. Un ConfigMap est un petit
objet qui range des paires clé-valeur de configuration, et un namespace est l'espace de
noms qui regroupe des objets. La réponse annonce la
`resourceVersion` 1363. Tu crées ensuite un ConfigMap, tu le modifies et tu le supprimes,
sans aucun watch ouvert. Puis tu ouvres un watch en demandant « tout ce qui a changé
depuis 1363 ». L'API server te renvoie les trois événements, dans l'ordre, alors qu'ils
sont déjà passés : il les a rejoués depuis son historique.

```diagram
type: sequence
caption: Le client liste une fois, puis suit les changements à partir de la version reçue. Il ne reliste que si l'API server ne possède plus l'historique demandé.
actors: [client, kube-apiserver]
steps:
  - "client -> kube-apiserver: GET configmaps"
  - "kube-apiserver --> client: la liste, resourceVersion 1363"
  - "client => kube-apiserver: GET ?watch=1&resourceVersion=1363"
  - "kube-apiserver --> client: ADDED, version 1364"
  - "kube-apiserver --> client: MODIFIED, version 1365"
  - "kube-apiserver --> client: BOOKMARK, version 1381"
  - "== la connexion tombe, le client revient vite =="
  - "client -> kube-apiserver: GET ?watch=1&resourceVersion=1381"
  - "== le client revient trop tard =="
  - "client -> kube-apiserver: GET ?watch=1&resourceVersion=1"
  - "kube-apiserver --> client: 410 : too old resource version"
  - "client -> kube-apiserver: nouveau list, puis nouveau watch"
```

La pièce centrale est la **resourceVersion**. Chaque objet en porte une, qui identifie la
version de l'objet telle qu'elle est stockée, et la réponse à un list en porte une aussi,
qui date la liste entière. Pour un client, c'est une chaîne opaque à renvoyer telle
quelle. Sa seule propriété utile est l'ordre : deux versions d'un même type de ressource
se comparent comme des entiers croissants. Dans le relevé, les événements portent 1364,
1365 et 1368. Les numéros 1366 et 1367 manquent parce que le compteur est commun à tout le
cluster : d'autres objets ont changé entre-temps.

Le watch lui-même est une requête GET ordinaire avec le paramètre `watch=1`. La réponse ne
se termine pas : l'API server y écrit un document JSON par événement, avec son type et
l'objet dans son nouvel état. Ce protocole évite au client de relire sans cesse des
milliers d'objets pour y chercher une différence, et il garantit qu'aucun changement
n'est perdu entre le list et le watch, puisque le watch démarre à la version exacte du
list. Côté serveur, ces flux sont servis depuis le watch cache, une copie en mémoire de
l'état d'etcd que l'API server tient à jour.

L'historique n'est pas infini. Par défaut, un cluster adossé à etcd 3 conserve les
changements des cinq dernières minutes. Un client qui demande une version plus ancienne
reçoit une erreur 410 Gone, dont le message est « too old resource version ». La règle est
alors fixée par la documentation : vider son cache local, relister, et repartir de la
nouvelle version. C'est correct, mais coûteux sur un grand cluster, où relister tous les
Pods pèse sur l'API server.

Le piège est qu'un client peut vieillir sans rien faire de mal. Un watch sur une
ressource qui change peu, ou filtré par un selector, un filtre sur les étiquettes des objets, ne reçoit presque
aucun événement.
La dernière version qu'il connaît reste donc ancienne pendant que le compteur du cluster
avance. À la première coupure, sa reprise tombe hors de l'historique. Les bookmarks
répondent à ce cas : l'API server envoie de temps en temps un événement de type BOOKMARK,
qui ne contient aucun objet, seulement une version récente. Il signifie « tu as tout reçu
jusqu'ici », et le client met à jour son point de reprise.

Le list initial peut lui-même passer par le watch. Avec le paramètre
`sendInitialEvents=true`, l'API server envoie d'abord un événement ADDED par objet
existant, puis un bookmark annoté `k8s.io/initial-events-end` qui marque la fin de l'état
initial, puis les changements. Cette fonctionnalité est en bêta depuis Kubernetes 1.32 et
activée par défaut depuis la 1.34. Elle évite à l'API server de construire en mémoire une
liste géante pour chaque client qui démarre.

## Vérifie-le toi-même

Crée un namespace et liste ses ConfigMaps en lisant la réponse brute de l'API. Seul le
début t'intéresse.

```bash
kubectl create namespace demo-arch-watch
kubectl get --raw /api/v1/namespaces/demo-arch-watch/configmaps | head -c 90
```

- `--raw` : envoie une requête GET sur le chemin donné et affiche la réponse brute.
- `-c 90` : `head` ne garde que les 90 premiers octets.

```console
namespace/demo-arch-watch created
{"kind":"ConfigMapList","apiVersion":"v1","metadata":{"resourceVersion":"1363"},"items":[{
```

Retiens la version de la liste dans une variable, puis fais trois changements sans ouvrir
de watch.

```bash
RV=$(kubectl get --raw /api/v1/namespaces/demo-arch-watch/configmaps | grep -o '"resourceVersion":"[0-9]*"' | head -n 1 | grep -o '[0-9]*')
echo "$RV"
kubectl -n demo-arch-watch create configmap demo --from-literal=couleur=bleu
kubectl -n demo-arch-watch patch configmap demo --type=merge -p '{"data":{"couleur":"rouge"}}'
kubectl -n demo-arch-watch delete configmap demo
```

- `-o` : `grep` n'affiche que le texte qui correspond au motif ; le premier `grep` isole
  les champs `resourceVersion`, le second n'en garde que les chiffres.
- `-n 1` : `head` garde la première ligne, qui est la version de la liste.
- `-n demo-arch-watch` : le namespace de l'expérience.
- `--from-literal=couleur=bleu` : une clé `couleur` de valeur `bleu`.
- `--type=merge` : le patch est un fragment JSON fusionné dans l'objet.
- `-p '...'` : le contenu du patch, qui passe la couleur à `rouge`.

```console
1363
configmap/demo created
configmap/demo patched
configmap "demo" deleted from demo-arch-watch namespace
```

La variable peut porter un nombre un peu plus grand que la réponse précédente. La version
d'une liste est celle du cluster entier au moment de la requête, et un autre objet a pu
être écrit entre tes deux commandes.

Ouvre maintenant un watch à partir de la version retenue. Prédis combien d'événements tu
vas recevoir pour un objet qui n'existe plus.

```bash
kubectl get --raw "/api/v1/namespaces/demo-arch-watch/configmaps?watch=1&resourceVersion=$RV&timeoutSeconds=3" \
  | grep -oE '"type":"[A-Z]+"|"resourceVersion":"[0-9]+"|"couleur":"[a-z]+"'
```

- `watch=1` : transforme le list en watch.
- `resourceVersion=$RV` : le point de départ, la version de la liste.
- `timeoutSeconds=3` : l'API server ferme le flux après trois secondes, sinon la commande
  ne rendrait pas la main.
- `-oE` : `-o` n'affiche que ce qui correspond au motif, `-E` active les expressions
  régulières étendues ; le motif garde le type, la version et la couleur de chaque
  événement.

```console
"type":"ADDED"
"resourceVersion":"1364"
"couleur":"bleu"
"type":"MODIFIED"
"resourceVersion":"1365"
"couleur":"rouge"
"type":"DELETED"
"resourceVersion":"1368"
"couleur":"rouge"
```

Trois événements, dans l'ordre, pour des changements antérieurs à l'ouverture du watch.
Demande à présent une version que l'API server ne possède plus. Vise les Leases du
namespace `kube-node-lease`, que chaque kubelet réécrit toutes les dix secondes : leur
historique se renouvelle vite, donc la version 1 en est sortie même sur un laboratoire
neuf. Les ConfigMaps changent si rarement sur un laboratoire neuf que l'API server garde
encore tout leur historique, et la même requête sur elles rejouerait les événements au
lieu d'échouer.

```bash
kubectl get --raw "/apis/coordination.k8s.io/v1/namespaces/kube-node-lease/leases?watch=1&resourceVersion=1&timeoutSeconds=3"
```

```console
{"type":"ERROR","object":{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Failure","message":"too old resource version: 1 (1076)","reason":"Expired","code":410}}
```

L'erreur arrive comme un événement de type ERROR, avec le code 410. Le nombre entre
parenthèses est le point de reprise le plus ancien que le serveur accepte encore. Termine
par le list transporté dans le watch, en demandant des bookmarks.

```bash
kubectl get --raw "/api/v1/namespaces/demo-arch-watch/configmaps?watch=1&sendInitialEvents=true&resourceVersionMatch=NotOlderThan&allowWatchBookmarks=true&timeoutSeconds=3" \
  | grep -oE '"type":"[A-Z]+"|"name":"[a-z.-]+"|"resourceVersion":"[0-9]+"|"k8s.io/initial-events-end":"true"'
```

- `sendInitialEvents=true` : demande l'état initial sous forme d'événements ADDED.
- `resourceVersionMatch=NotOlderThan` : obligatoire avec le paramètre précédent.
- `allowWatchBookmarks=true` : accepte les événements BOOKMARK.

```console
"type":"ADDED"
"name":"kube-root-ca.crt"
"resourceVersion":"1362"
"type":"BOOKMARK"
"resourceVersion":"1379"
"k8s.io/initial-events-end":"true"
"type":"BOOKMARK"
"resourceVersion":"1381"
```

Le seul ConfigMap restant, créé par Kubernetes dans chaque namespace, arrive en ADDED.
Le premier bookmark porte l'annotation de fin d'état initial. Les suivants ne portent
qu'une version : aucun objet n'a changé dans ce namespace, et pourtant le point de reprise
du client est passé de 1362 à 1381. Leur nombre varie d'un essai à l'autre, et il arrive
qu'aucun ne parte en trois secondes : la documentation prévient qu'un client ne doit
compter sur aucune cadence. Relance la commande si tu ne vois que le premier. Supprime le
namespace.

```bash
kubectl delete namespace demo-arch-watch
```

## Idée reçue

« Un watch garantit de recevoir tous les événements. » Il le garantit à l'intérieur de la
fenêtre d'historique. Un client resté déconnecté plus longtemps reçoit un 410, reliste, et
obtient l'état présent : les états intermédiaires sont perdus pour lui, et aucune option
ne les fera revenir. C'est la raison pour laquelle un contrôleur ne doit jamais dépendre
d'avoir vu chaque transition, comme l'explique [[arch-reconciliation]].

## Relances probables

- **Pourquoi une version plutôt qu'une date ?** Parce qu'une horloge logique ne dépend
  d'aucune horloge de machine. La `resourceVersion` vient du compteur de révisions d'etcd,
  qui ordonne toutes les écritures du cluster. Le client doit la renvoyer sans la
  modifier, et ne peut comparer que des versions d'un même type de ressource.
- **Que change `resourceVersion=0` ?** Le serveur peut répondre avec n'importe quelle
  version qu'il a en cache, même ancienne. C'est rapide et cela ne sollicite pas etcd,
  mais le client peut voir un état plus vieux que celui qu'il connaissait déjà. La
  documentation déconseille ce mode à qui ne tolère pas ce retour en arrière. Voir
  [[arch-lectures-coherentes]].
- **Qui écrit ce protocole dans un contrôleur ?** Personne à la main. Dans la bibliothèque
  Go client-go, le Reflector enchaîne list et watch, gère les reprises et les 410, et
  alimente un cache local partagé appelé informer. Le contrôleur lit ce cache et ne
  s'adresse à l'API que pour écrire. L'assemblage complet, informer et file de travail
  compris, est décrit dans [[ext-controleur]].
- **Un watch reste-t-il ouvert indéfiniment ?** Non. L'API server ferme chaque watch après
  un délai tiré au hasard au-dessus de 1800 secondes par défaut, pour répartir la charge,
  et le client se reconnecte à sa dernière version.

## Ce qui distingue une réponse senior

Une réponse senior parle du coût. Un relist de dizaines de milliers d'objets, multiplié
par tous les clients qui se reconnectent après le redémarrage d'un API server, peut
suffire à le faire retomber. Elle cite les protections qui existent : les bookmarks, le
list transporté par le watch, et le refus des watches par un code 429 avec un en-tête
`Retry-After` tant que le watch cache n'est pas initialisé. Elle sait aussi ce que le
watch ne promet pas. Les événements sont ordonnés et sans trou dans la fenêtre, mais leur
délai n'est pas borné, donc le cache d'un contrôleur a toujours un léger retard sur etcd.
Elle en déduit que toute écriture décidée à partir de ce cache doit être protégée par la
concurrence optimiste, sujet de [[arch-concurrence-optimiste]]. Elle sait enfin lire un
journal qui répète « too old resource version » : un client qui reprend trop tard un flux
interrompu, ou une ressource dont l'historique défile très vite.

## Sources

- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#efficient-detection-of-changes — Kubernetes API Concepts, section « Efficient detection of changes » : le protocole list puis watch, la conservation des changements pendant cinq minutes par défaut, la conduite à tenir sur un 410 Gone, et le Reflector de client-go.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#watch-bookmarks — même page, section « Watch bookmarks » : l'événement BOOKMARK, qui ne contient qu'une `resourceVersion`, le paramètre `allowWatchBookmarks`, et l'absence de toute garantie sur leur fréquence.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#streaming-lists — même page, section « Streaming lists » : la fonctionnalité passée en bêta en v1.32, `sendInitialEvents=true`, les événements ADDED synthétiques suivis d'un bookmark, et l'obligation de `resourceVersionMatch=NotOlderThan`.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-versions — même page, section « Resource versions » : des chaînes à renvoyer sans modification, comparables comme des entiers croissants au sein d'un même type de ressource.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#semantics-for-watch — même page, section « Semantics for watch » : le sens de `resourceVersion` absent, à 0 ou à une valeur précise pour un watch, et la mise en garde sur le démarrage « at Any ».
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#410-gone-responses — même page, section « 410 Gone responses » : le serveur n'est pas tenu de servir toutes les anciennes versions et les clients doivent tolérer ce code.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#watch-cache-initialization — même page, section « Watch cache initialization » : le rejet des watches par un code 429 avec `Retry-After` pendant l'initialisation du watch cache.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : `--etcd-compaction-interval` (5 minutes par défaut), `--min-request-timeout` (1800 secondes par défaut, délai au-dessus duquel un watch est fermé à une valeur aléatoire) et `--watch-cache` (activé par défaut).
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#feature-gates — Feature Gates, liste : `WatchList` est en bêta depuis la version 1.32, désactivé par défaut en 1.33 et activé par défaut depuis la 1.34.
- #link https://etcd.io/docs/v3.7/learning/api_guarantees/#watch-apis — etcd, API guarantees, section « Watch APIs » : des événements ordonnés, uniques et sans trou dans la fenêtre d'historique ; l'introduction de la page précise qu'ils sont livrés avec un délai non borné.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-api-machinery/controllers.md — Writing Controllers : les SharedInformers, leur cache partagé, et la règle de ne pas compter sur le fait d'avoir vu un changement.
