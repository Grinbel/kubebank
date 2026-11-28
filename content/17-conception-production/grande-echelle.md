---
id: prod-grande-echelle
titre: "Qu'est-ce qui casse quand un cluster Kubernetes grandit ?"
niveau: 5
tags: [scalabilite, etcd, api-server, limites]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu connais les limites officielles et surtout leur nature : une
enveloppe de dimensions liées, pas un nombre de nœuds isolé. Il attend que tu désignes
le goulot réel, l'API server et etcd, et les mesures qui le révèlent. La réponse qui
l'inquiète cite « 5 000 nœuds » comme une garantie, ou propose d'agrandir les machines du
control plane sans savoir ce qui sature.

## Réponse en 30 secondes

Kubernetes est testé jusqu'à 5 000 nœuds, 150 000 Pods et 110 Pods par nœud, mais ces
seuils doivent être tenus ensemble, et ce ne sont pas des limites dures : au-delà, les
performances se dégradent. Le goulot que je regarde en premier est le point de passage
commun. Tout passe par l'API server et etcd : le nombre et la taille des objets, les
listes complètes demandées par des contrôleurs mal écrits, les Events qui s'accumulent.
etcd refuse les écritures quand sa base atteint son quota, deux gigaoctets par défaut. Je
surveille donc la taille d'etcd, la latence de l'API server et le nombre d'objets par
type, et je découpe en plusieurs clusters bien avant les seuils.

## Comprendre

Pars des chiffres du laboratoire, relevés un soir où d'autres expériences tournaient. Sa
base etcd occupe 65 863 680 octets, soit environ 63 Mio, pour quelques centaines
d'objets : 627 Events, 83 ClusterRoles, 75 ServiceAccounts. Ces nombres changent avec ce
qui est installé et avec l'heure du relevé. Un grand cluster peut en porter des dizaines de milliers, et le seuil publié est de
150 000 objets par type. Chaque
objet est stocké dans etcd, gardé en mémoire dans le cache de l'API server, et envoyé à
chaque client qui le surveille. La croissance du cluster multiplie donc trois coûts : le
stockage, la mémoire du control plane et le trafic des watches, ces connexions par
lesquelles kubelets et contrôleurs reçoivent chaque changement.

```diagram
type: blocks
caption: Chaque nœud ajoute des clients qui lisent et surveillent l'API ; tous convergent vers un seul API server et une seule base etcd.
nodes:
  - {id: kl, label: kubelets, sub: "un par nœud", at: [1, 1], style: ext}
  - {id: ctl, label: contrôleurs, sub: "operators, CI", at: [1, 2], style: ext}
  - {id: api, label: kube-apiserver, sub: "cache des watches", at: [2, 1], style: accent}
  - {id: etcd, label: etcd, sub: "quota 2 Gio", at: [3, 1], style: store}
edges:
  - kl -> api: watch, état des Pods
  - ctl -> api: LIST, watch
  - api -> etcd: lectures, écritures
```

Les seuils publiés par la documentation et par le groupe SIG Scalability, l'équipe du
projet chargée de la montée en charge, forment ce qu'elle appelle une enveloppe. Au plus
5 000 nœuds, 150 000 Pods, 300 000 conteneurs et 110 Pods par nœud, tous en même temps. Le
groupe ajoute d'autres seuils : 10 000 namespaces, 10 000 Services, 250 points d'accès par
Service, 150 000 objets d'un même type hors Events, trois gigaoctets par type. Il
précise trois choses qui changent la lecture. Les seuils ne sont pas des limites dures.
S'approcher d'une dimension réduit les autres. Pour un cluster plus petit, les seuils sont
proportionnellement plus bas. [[ops-limites-taille-cluster]] détaille ces seuils un par un.

Ce qui casse se range en quatre familles, chacune avec son signal.

| Ce qui casse | Mécanisme | Signal à surveiller | Garde-fou |
|---|---|---|---|
| etcd plein | au quota, deux gigaoctets par défaut, etcd refuse les écritures | `apiserver_storage_size_bytes` | compactage, quota relevé sans dépasser 8 Gio, Events dans un etcd séparé |
| Listes complètes | un LIST de tous les Pods sérialise tout l'ensemble | latence des appels de liste | pagination, watch au lieu de LIST répétés |
| Gros objets | un objet est limité, un ConfigMap à 1 Mio | taille estimée par type | données volumineuses hors de l'API |
| Clients bruyants | un contrôleur affame les autres requêtes | requêtes rejetées par la file d'attente | API Priority and Fairness |

Le choix d'architecture découle de ce tableau. Je préfère plusieurs clusters de taille
moyenne à un cluster géant : une panne d'etcd ou une erreur de configuration y touche
moins d'équipes, et chaque control plane reste loin de l'enveloppe. Je changerais d'avis
pour un calcul massif d'un seul tenant, où un grand cluster évite de répartir le travail
entre plusieurs ordonnanceurs.

## Vérifie-le toi-même

Lis d'abord la taille de la base et les types les plus nombreux, tels que l'API server
les mesure. Prédis lequel arrive en tête.

```bash
kubectl get --raw /metrics | grep '^apiserver_storage_size_bytes'
kubectl get --raw /metrics | grep '^apiserver_resource_objects' | sort -k2 -g -r | head -5
```

- `--raw /metrics` : lit le chemin brut `/metrics` de l'API server, ses métriques Prometheus.
- `^` : dans `grep`, ne garde que les lignes qui commencent par ce nom.
- `-k2 -g -r` : `sort` trie sur la deuxième colonne, en valeur numérique générale, du plus grand au plus petit.
- `-5` : `head` ne garde que les cinq premières lignes.

```console
apiserver_storage_size_bytes{storage_cluster_id="etcd-0"} 6.586368e+07
apiserver_resource_objects{group="",resource="events"} 627
apiserver_resource_objects{group="rbac.authorization.k8s.io",resource="clusterroles"} 83
apiserver_resource_objects{group="",resource="serviceaccounts"} 75
apiserver_resource_objects{group="rbac.authorization.k8s.io",resource="clusterrolebindings"} 70
apiserver_resource_objects{group="",resource="pods"} 58
```

Tes nombres différeront. Sur ce relevé, les Events arrivent en tête, et la documentation
propose justement de les stocker dans une instance etcd à part. Essaie ensuite de ranger deux
mégaoctets dans un ConfigMap.

```bash
kubectl create namespace demo-prod-echelle
head -c 2000000 /dev/zero | tr '\0' 'a' > gros.txt
kubectl create configmap gros -n demo-prod-echelle --from-file=gros.txt
```

- `-c 2000000` : `head` ne lit que deux millions d'octets.
- `tr '\0' 'a'` : remplace chaque octet nul par la lettre `a`.
- `-n demo-prod-echelle` : le namespace de l'expérience.
- `--from-file=gros.txt` : met le contenu du fichier dans une clé du ConfigMap.

```console
namespace/demo-prod-echelle created
error: failed to create configmap: ConfigMap "gros" is invalid: []: Too long: may not be more than 1048576 bytes
```

L'API server refuse l'objet avant qu'il n'atteigne etcd. Observe enfin une liste
paginée : kubectl demande les Pods par pages de dix.

```bash
kubectl get pods -A --chunk-size=10 -v=6 2>&1 | grep -E 'GET|Response' | head
```

- `-A` : tous les namespaces.
- `-E 'GET|Response'` : `grep` lit une expression étendue et garde les lignes des requêtes.
- `--chunk-size=10` : demande la liste par pages de dix objets.
- `-v=6` : affiche chaque requête HTTP envoyée.
- `2>&1` : envoie le journal, écrit sur la sortie d'erreur, dans le tube.

```console
I1127 23:27:43.441178 1150538 round_trippers.go:632] "Response" verb="GET" url="https://127.0.0.1:25845/api/v1/pods?limit=10" status="200 OK" milliseconds=5
I1127 23:27:43.443258 1150538 round_trippers.go:632] "Response" verb="GET" url="https://127.0.0.1:25845/api/v1/pods?continue=eyJ2IjoibWV0YS5rOHMuaW8vdjEiLCJydiI6ODEwMDAsInN0YXJ0IjoiL2t1YmUtc3lzdGVtL2t1YmUtcHJveHktZDVsZDVcdTAwMDAifQ&limit=10" status="200 OK" milliseconds=1
```

La seconde page repart du jeton `continue` rendu par la première. Un contrôleur qui
liste 150 000 Pods d'un coup, sans pagination ni cache, fait porter tout l'ensemble à
l'API server en une réponse. Nettoie.

```bash
kubectl delete namespace demo-prod-echelle
```

## Idée reçue

« Kubernetes supporte 5 000 nœuds, donc mon cluster de 800 nœuds est tranquille. » Les
seuils sont donnés pour le plus grand cluster possible et s'appliquent ensemble. Le groupe
SIG Scalability écrit que s'éloigner sur une dimension rétrécit les autres, et que pour un
cluster plus petit les limites sont proportionnellement plus basses. Huit cents nœuds
avec beaucoup de Services, de CRD ou de contrôleurs bavards peuvent saturer avant.

## Relances probables

- **Comment protéger l'API server d'un contrôleur qui s'emballe ?** API Priority and
  Fairness classe les requêtes et limite chaque classe, pour qu'un client bruyant ne
  bloque pas les kubelets. Voir [[ext-apf]].
- **Pourquoi les EndpointSlices ont-ils remplacé les Endpoints ?** Un Service à milliers
  de Pods produisait un objet unique énorme, renvoyé en entier à chaque changement. Les
  EndpointSlices le découpent en tranches de 100 points d'accès par défaut, 1 000 au plus.
  Voir [[svc-endpointslice]].
- **Que faire quand etcd approche de son quota ?** Compacter et défragmenter, chercher le
  type qui grossit, puis relever le quota sans dépasser huit gigaoctets. Voir
  [[prod-incidents-garde-fous]] et l'entretien courant d'etcd dans [[ops-etcd-production]].
- **Et le nombre de clusters ?** L'arbitrage est dans [[prod-un-ou-plusieurs-clusters]].

## Ce qui distingue une réponse senior

Une réponse senior raisonne en objectifs de service, pas en nombre de nœuds. Le groupe
SIG Scalability définit les siens : 99 % des appels qui modifient un objet unique servis
en une seconde au plus, et 99 % des Pods sans état démarrés en cinq secondes au plus, hors
téléchargement d'image. Un cluster tient l'échelle tant qu'il respecte ces objectifs, et
c'est sur leur dérive qu'elle déclenche un découpage. Elle connaît les marges d'etcd : un
quota par défaut de deux gigaoctets, huit au plus conseillés, et une requête limitée à
1,5 Mio. Elle sait enfin que les modules complémentaires, comme le DNS ou la collecte de
journaux, ont des limites de ressources réglées sur des clusters petits ou moyens : sur un
grand cluster, sans réglage, ils peuvent être tués en boucle en atteignant leur limite de
mémoire.

## Sources

- #link https://kubernetes.io/docs/setup/best-practices/cluster-large/ — Considerations for large clusters : au plus 5 000 nœuds, 150 000 Pods, 300 000 conteneurs et 110 Pods par nœud, tous ensemble ; Events dans un etcd séparé ; limites des modules complémentaires réglées pour des clusters petits ou moyens.
- #link https://github.com/kubernetes/community/blob/main/sig-scalability/configs-and-limits/thresholds.md — Kubernetes Scalability thresholds : l'enveloppe, des seuils qui ne sont pas des limites dures, plus bas pour un petit cluster ; 10 000 namespaces, 10 000 Services, 250 points d'accès par Service, 150 000 objets et 3 Go par type.
- #link https://github.com/kubernetes/community/blob/main/sig-scalability/slos/slos.md — Kubernetes scalability and performance SLIs/SLOs : appels de modification au 99e centile en une seconde au plus, démarrage des Pods sans état au 99e centile en cinq secondes au plus.
- #link https://etcd.io/docs/v3.7/dev-guide/limit/ — etcd limits : requête de 1,5 Mio au plus par défaut, quota de stockage de 2 Gio par défaut, 8 Gio au plus conseillés.
- #link https://etcd.io/docs/v3.7/op-guide/maintenance/#space-quota — etcd Maintenance, section « Space quota » : quand un membre manque d'espace, le quota déclenche une alarme qui met le cluster en maintenance à fonctionnement limité, et les écritures sont refusées.
- #link https://kubernetes.io/docs/concepts/configuration/configmap/ — ConfigMaps : les données d'un ConfigMap ne peuvent dépasser 1 Mio.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#retrieving-large-results-sets-in-chunks — Kubernetes API Concepts, section « Retrieving large results sets in chunks » : la pagination par `limit` et `continue`.
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/ — EndpointSlices : au plus 100 points d'accès par tranche par défaut, réglable jusqu'à 1 000.
- #link https://kubernetes.io/docs/reference/instrumentation/metrics/ — Kubernetes Metrics Reference : les métriques `apiserver_storage_size_bytes` et `apiserver_resource_objects`.
