---
id: arch-lectures-coherentes
titre: "Quand tu listes des objets, la réponse vient-elle d'etcd ou d'un cache, et que te garantit-elle ?"
niveau: 5
tags: [api-server, cache, coherence, etcd]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est une question d'expert sur le passage à l'échelle du control plane. Le jury veut
savoir si tu distingues l'endroit d'où une lecture est servie de la garantie qu'elle
porte, et si tu connais l'évolution récente : des lectures à jour servies depuis la
mémoire de l'API server. La réponse qui l'inquiète est « un cache, donc des données
peut-être périmées ».

## Réponse en 30 secondes

Cela dépend de ce que le client demande. L'API server garde en mémoire un watch cache, une
copie d'etcd tenue à jour par un watch. Une lecture avec `resourceVersion=0` est servie
telle quelle depuis ce cache : rapide, mais peut-être en retard. Une lecture sans
`resourceVersion`, celle de `kubectl get`, promet l'état le plus récent. Elle a longtemps
exigé une lecture au quorum dans etcd. Depuis Kubernetes 1.31, un list de ce type est
servi depuis le cache après un contrôle : l'API server demande à etcd sa révision
courante, attend que le cache l'ait atteinte, puis répond. La garantie est la même, pour
un coût bien moindre. La limite aussi : sans quorum etcd cette lecture échoue, alors que
la lecture à `resourceVersion=0` répond encore.

## Comprendre

Sur un cluster d'essai, tu listes dix fois les ConfigMaps d'un namespace, de petits objets
de configuration rangés dans un espace de noms, comme le ferait
`kubectl get`, et tu regardes les compteurs de l'API server avant et après. Le compteur
des lists servis depuis le watch cache a augmenté de dix. Le compteur des lists envoyés à
etcd n'a pas bougé. Un seul compteur etcd a augmenté de dix, celui d'une opération nommée
`getCurrentResourceVersion`. Les données sont donc venues de la mémoire de l'API server,
et etcd n'a fourni qu'un nombre.

```diagram
type: sequence
caption: Pour une lecture à jour, etcd ne fournit que sa révision courante. Les données viennent du watch cache, une fois qu'il a prouvé qu'il a atteint cette révision.
actors: [client, kube-apiserver, watch-cache, etcd]
steps:
  - "client -> kube-apiserver: GET configmaps, sans resourceVersion"
  - "kube-apiserver => etcd: ta révision courante ?"
  - "etcd --> kube-apiserver: 513, aucune donnée"
  - "kube-apiserver -> watch-cache: es-tu arrivé à 513 ?"
  - "note watch-cache: sinon, demande un progrès à etcd"
  - "watch-cache --> kube-apiserver: oui, voici la liste"
  - "kube-apiserver --> client: 200, liste à la révision 513"
  - "== avec resourceVersion=0 =="
  - "client -> kube-apiserver: GET configmaps?resourceVersion=0"
  - "watch-cache --> kube-apiserver: la liste, telle quelle"
```

Le **watch cache** est une copie en mémoire de l'état d'etcd, que l'API server tient à
jour par un watch sur etcd, un par type de ressource. Un watch est une requête qui reste
ouverte et par laquelle etcd envoie chaque changement dès qu'il est écrit. Il existe depuis longtemps pour
servir les watches des clients. Il sert aussi les lists pour une raison de coût : etcd ne
sait filtrer que par préfixe de clé, donc par namespace. Un list filtré par label, une étiquette posée sur l'objet, ou par
champ, comme « les Pods de mon nœud » que demande chaque kubelet, obligeait à sortir tous
les Pods d'etcd pour les trier ensuite dans l'API server.

Ce que le client obtient dépend du paramètre `resourceVersion` de sa requête, et pas de
l'endroit où la réponse est fabriquée.

| Requête | Ce que le client demande | Servie par | Garantie |
|---|---|---|---|
| `resourceVersion=0` | n'importe quelle version | le watch cache, sans consulter etcd | aucune fraîcheur, et la réponse peut être plus ancienne qu'une réponse déjà reçue |
| `resourceVersion=N` avec `NotOlderThan` | au moins la version N | le watch cache | pas plus ancien que N |
| pas de `resourceVersion` | l'état le plus récent | le watch cache, après contrôle auprès d'etcd | cohérente : équivaut à une lecture au quorum |

La troisième ligne est celle qui a changé. Une lecture « la plus récente » doit refléter
toute écriture terminée avant elle. Pour le garantir sans lire les données dans etcd,
l'API server procède en deux temps. Il demande d'abord à etcd sa révision courante, le
numéro de sa dernière écriture. Cette requête passe par le quorum, la majorité des membres
d'etcd qui doit la confirmer, mais elle ne renvoie aucune donnée. Il attend ensuite que le watch cache
ait atteint cette révision, puis sert la réponse depuis la mémoire.

L'attente cache une difficulté. La révision d'etcd est un compteur commun à tout le
cluster, alors que le cache des ConfigMaps ne reçoit que les événements des ConfigMaps.
Si la dernière écriture du cluster concernait un Pod, le cache des ConfigMaps ne verra
jamais passer cette révision. L'API server demande donc à etcd une notification de
progrès, un message qui dit « ton watch est à jour jusqu'à telle révision » même sans
événement. Il la redemande toutes les 100 millisecondes tant qu'une lecture attend. Si le
cache n'a pas rattrapé la révision dans le délai imparti, trois secondes, la lecture est
renvoyée vers etcd.

La garantie est donc celle d'avant, et les limites aussi. La lecture dépend toujours
d'etcd : sans quorum, la révision courante ne peut pas être obtenue et la requête échoue,
comme le montre la dernière étape de l'expérience. La lecture d'un objet seul par son nom
n'est pas concernée et continue d'aller dans etcd. Enfin la fonctionnalité exige un etcd
assez récent, 3.4.31 ou 3.5.13 au minimum, faute de quoi l'API server revient de lui-même
aux lectures dans etcd.

## Vérifie-le toi-même

Les compteurs se lisent mieux sur un cluster où personne d'autre ne travaille, et la fin
de l'expérience arrête etcd. Crée un cluster jetable d'un seul nœud et laisse-lui trente
secondes pour se stabiliser.

```bash
kind create cluster --name kb-arch --image kindest/node:v1.37.0 --kubeconfig kb-arch.kubeconfig
sleep 30
```

- `--name kb-arch` : le nom du cluster ; son unique nœud s'appelle `kb-arch-control-plane`.
- `--image kindest/node:v1.37.0` : la même version de Kubernetes que le laboratoire.
- `--kubeconfig kb-arch.kubeconfig` : écrit les accès dans ce fichier plutôt que dans ton
  kubeconfig habituel.

La fonction `m` lit les métriques de l'API server et garde les compteurs de lecture des
ConfigMaps. Relève les valeurs de départ.

```bash
m() { kubectl --kubeconfig kb-arch.kubeconfig get --raw /metrics \
  | grep -E '^(apiserver_storage_list_total|apiserver_watch_cache_consistent_read_total|etcd_requests_total).*resource="configmaps"' \
  | grep -vE 'operation="(create|update|delete)"'; }
m
```

- `--kubeconfig kb-arch.kubeconfig` : vise le cluster jetable.
- `--raw /metrics` : lit le point d'accès des métriques de l'API server.
- `-E` : active les expressions régulières étendues ; le motif garde trois familles de
  compteurs pour la ressource `configmaps`.
- `-vE` : `-v` inverse le filtre, ce qui retire ici les compteurs d'écriture.

```console
etcd_requests_total{group="",operation="get",resource="configmaps"} 5
etcd_requests_total{group="",operation="getCurrentResourceVersion",resource="configmaps"} 10
etcd_requests_total{group="",operation="listStream",resource="configmaps"} 1
```

L'opération `listStream` vaut 1 : c'est le list qui a rempli le watch cache au démarrage.
Tes valeurs de départ peuvent différer de quelques unités, seuls les écarts comptent.
Lance dix lists sans `resourceVersion`, puis relis les compteurs. Prédis lesquels vont
bouger.

```bash
for i in 1 2 3 4 5 6 7 8 9 10; do kubectl --kubeconfig kb-arch.kubeconfig get --raw /api/v1/namespaces/default/configmaps > /dev/null; done
m
```

```console
apiserver_storage_list_total{group="",index="",resource="configmaps",storage="watchcache"} 10
apiserver_watch_cache_consistent_read_total{fallback="false",group="",resource="configmaps",success="true"} 10
etcd_requests_total{group="",operation="get",resource="configmaps"} 5
etcd_requests_total{group="",operation="getCurrentResourceVersion",resource="configmaps"} 20
etcd_requests_total{group="",operation="listStream",resource="configmaps"} 1
```

Dix lists servis par le watch cache, dix lectures cohérentes réussies sans repli, et dix
demandes de révision à etcd, de 10 à 20. Le list dans etcd est resté à 1. Recommence avec
`resourceVersion=0`.

```bash
for i in 1 2 3 4 5 6 7 8 9 10; do kubectl --kubeconfig kb-arch.kubeconfig get --raw '/api/v1/namespaces/default/configmaps?resourceVersion=0' > /dev/null; done
m
```

```console
apiserver_storage_list_total{group="",index="",resource="configmaps",storage="watchcache"} 20
apiserver_watch_cache_consistent_read_total{fallback="false",group="",resource="configmaps",success="true"} 10
etcd_requests_total{group="",operation="get",resource="configmaps"} 5
etcd_requests_total{group="",operation="getCurrentResourceVersion",resource="configmaps"} 20
etcd_requests_total{group="",operation="listStream",resource="configmaps"} 1
```

Le cache a servi dix lists de plus et aucun compteur etcd n'a bougé : etcd n'a pas été
consulté du tout. Lis maintenant dix fois un objet seul, par son nom.

```bash
for i in 1 2 3 4 5 6 7 8 9 10; do kubectl --kubeconfig kb-arch.kubeconfig get --raw /api/v1/namespaces/default/configmaps/kube-root-ca.crt > /dev/null; done
m
```

```console
apiserver_storage_list_total{group="",index="",resource="configmaps",storage="watchcache"} 20
apiserver_watch_cache_consistent_read_total{fallback="false",group="",resource="configmaps",success="true"} 10
etcd_requests_total{group="",operation="get",resource="configmaps"} 15
etcd_requests_total{group="",operation="getCurrentResourceVersion",resource="configmaps"} 20
etcd_requests_total{group="",operation="listStream",resource="configmaps"} 1
```

L'opération `get` d'etcd est passée de 5 à 15 : la lecture d'un objet seul va dans etcd.
Dernière étape, la limite. Arrête etcd en sortant son manifeste du dossier des Pods
statiques, puis compare les deux lists.

```bash
docker exec kb-arch-control-plane mv /etc/kubernetes/manifests/etcd.yaml /root/
sleep 10
kubectl --kubeconfig kb-arch.kubeconfig get --raw /api/v1/namespaces/default/configmaps --request-timeout=10s | head -c 100
kubectl --kubeconfig kb-arch.kubeconfig get --raw '/api/v1/namespaces/default/configmaps?resourceVersion=0' --request-timeout=10s | head -c 100
```

- `docker exec kb-arch-control-plane` : exécute la commande dans le nœud, qui est un
  conteneur Docker ; le kubelet arrête un Pod statique quand son manifeste sort du dossier.
- `--request-timeout=10s` : `kubectl` abandonne après dix secondes.
- `-c 100` : `head` ne garde que les 100 premiers octets de la réponse.

```console
Unable to connect to the server: context deadline exceeded (Client.Timeout exceeded while awaiting headers)
{"kind":"ConfigMapList","apiVersion":"v1","metadata":{"resourceVersion":"513"},"items":[{"metadata":
```

La lecture cohérente échoue, parce que la révision courante ne peut plus être demandée.
Le texte de l'erreur varie d'un essai à l'autre, mais il signale toujours un délai dépassé.
La lecture à `resourceVersion=0` répond depuis la mémoire, avec l'état à la révision 513,
le dernier que le cache a vu. Supprime le cluster jetable.

```bash
kind delete cluster --name kb-arch
rm kb-arch.kubeconfig
```

## Idée reçue

« Une lecture servie depuis un cache peut toujours être périmée. » La fraîcheur ne dépend
pas de l'endroit où la réponse est fabriquée, elle dépend de ce que le serveur vérifie
avant de répondre. Une lecture cohérente servie depuis le watch cache a d'abord obtenu la
révision courante d'etcd par une requête au quorum, et n'est servie que lorsque le cache
l'a atteinte. Celle qui peut être périmée est la lecture à `resourceVersion=0`, parce que
le client a explicitement renoncé à la fraîcheur.

## Relances probables

- **Qu'y gagne-t-on, concrètement ?** L'annonce de la fonctionnalité donne les mesures
  d'un test à 5 000 nœuds : 30 % de CPU en moins pour l'API server, 25 % en moins pour
  etcd, et une latence au 99e centile des lists de Pods ramenée de 5 secondes à 1,5.
- **Et les lists paginés ?** Une page suivante doit être servie à la révision exacte de la
  première. Depuis Kubernetes 1.34, en bêta, le watch cache garde des instantanés de ses
  états récents et sert ces requêtes lui-même, au lieu de les envoyer à etcd.
- **Pourquoi demander des notifications de progrès à etcd ?** Pour la même raison que les
  bookmarks d'un watch client : un flux qui ne reçoit aucun événement ne peut pas savoir
  qu'il est à jour. Voir [[arch-watch]].
- **Une lecture cohérente me protège-t-elle d'une écriture concurrente ?** Non. Elle dit
  l'état au moment de la lecture. Entre ta lecture et ton écriture, l'objet peut avoir
  changé, et c'est la concurrence optimiste qui le détecte : voir
  [[arch-concurrence-optimiste]].

## Ce qui distingue une réponse senior

Une réponse senior compte les caches entre elle et la vérité. Il y en a deux : le watch
cache de l'API server, et le cache local de chaque contrôleur, alimenté par un watch. Le
premier peut désormais répondre de façon cohérente. Le second est toujours en léger
retard, et un contrôleur qui relit son cache juste après une écriture peut ne pas y
trouver son propre changement. Elle sait qu'avec plusieurs API servers chacun a son
cache : deux lectures à `resourceVersion=0` passées par deux serveurs peuvent sembler
remonter le temps, ce que la documentation signale, et ce qu'évite une lecture
`NotOlderThan` portant la dernière version connue. Elle connaît le mode de panne propre
au mécanisme : un flux de watch etcd engorgé laisse le cache en retard, les lectures
cohérentes attendent jusqu'à trois secondes puis se replient sur etcd, et la latence des
lists monte. Elle sait où le voir, dans le compteur
`apiserver_watch_cache_consistent_read_total` et son label `fallback`. Elle tire enfin de
la dernière étape de l'expérience une règle de prudence : pendant une panne d'etcd, une
partie des lectures répond encore, avec un état figé que rien ne signale comme tel.

## Sources

- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#semantics-for-get-and-list — Kubernetes API Concepts, section « Semantics for get and list » : les sémantiques « Any », « Not older than » et « Most recent », cette dernière servie depuis le watch cache grâce aux notifications de progrès d'etcd, et la mise en garde sur les réponses plus anciennes en haute disponibilité.
- #link https://kubernetes.io/blog/2024/08/15/consistent-read-from-cache-beta/ — Kubernetes v1.31: Accelerating Cluster Performance with Consistent Reads from Cache : le principe, le filtrage qu'etcd ne sait faire que par namespace, l'exemple du kubelet, les versions d'etcd requises et les mesures du test à 5 000 nœuds.
- #link https://github.com/kubernetes/enhancements/blob/master/keps/sig-api-machinery/2340-Consistent-reads-from-cache/README.md — KEP-2340, Consistent Reads from Cache : l'algorithme, la requête au quorum qui ne renvoie que la révision, la demande de progrès toutes les 100 ms, le repli sur etcd après le délai, le délai de trois secondes, et le maintien des GET d'un objet seul dans etcd.
- #link https://kubernetes.io/blog/2025/09/09/kubernetes-v1-34-snapshottable-api-server-cache/ — Kubernetes v1.34: Snapshottable API server cache : les instantanés du watch cache qui servent les lists paginés, en bêta ; le billet nomme la feature gate `SnapshottableCache`, la page des feature gates la nomme `ListFromCacheSnapshot`, et la réponse suit la référence.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#feature-gates — Feature Gates, liste : `ConsistentListFromCache` est en bêta depuis la version 1.31 et stable depuis la 1.34, `ListFromCacheSnapshot` en bêta depuis la 1.34.
- #link https://etcd.io/docs/v3.7/learning/api_guarantees/#linearizability — etcd, KV API guarantees, section « Linearizability » : une lecture linéarisable passe par le consensus, une lecture serializable peut renvoyer des données en retard.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver : l'option `--watch-cache`, activée par défaut.
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-api-machinery/controllers.md — Writing Controllers : les SharedInformers et leur cache local, à attendre avant d'agir et jamais supposé à jour.
