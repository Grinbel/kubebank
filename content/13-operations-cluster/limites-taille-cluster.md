---
id: ops-limites-taille-cluster
titre: "Jusqu'où un cluster Kubernetes peut-il grandir, et qu'est-ce qui casse en premier ?"
niveau: 5
tags: [scalabilite, etcd, limites, capacite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu raisonnes en enveloppe plutôt qu'en chiffre unique. La réponse
qui l'inquiète est « 5 000 nœuds » sans rien d'autre : le cluster qui tombe le premier
n'est presque jamais celui qui a trop de nœuds, mais celui qui a trop d'objets, des objets
trop gros ou des clients qui listent tout en boucle.

## Réponse en 30 secondes

La documentation annonce la prise en charge d'un cluster qui respecte quatre plafonds à
la fois : 5 000 nœuds, 150 000 Pods, 300 000 conteneurs et 110 Pods par nœud. Le groupe
de travail sur la scalabilité ajoute d'autres seuils, comme 10 000 Services ou 3 000 Pods par namespace, et
précise qu'ils baissent quand une autre dimension monte. Ce qui casse en premier dépend
du cluster, mais trois limites arrivent tôt : la plage d'adresses des Pods, découpée en
blocs par nœud ; etcd, dont la base a un quota et dont chaque objet est limité à 1,5 Mio ;
et l'API server, que des requêtes LIST sur de grosses collections saturent bien avant le
nombre de nœuds.

## Comprendre

Sur le laboratoire, chaque nœud a reçu un bloc `/24` pris dans la plage `10.244.0.0/16`, et
accepte 110 Pods au plus. Cette plage contient 256 blocs `/24` : le cluster ne peut donc
pas dépasser 256 nœuds, quelle que soit la puissance du control plane. Les métriques de
l'API server montrent aussi que les objets les plus nombreux ne sont pas des Pods mais
des Events, et que la base etcd occupe déjà 6,5 Mo pour un cluster presque vide.

```diagram
type: blocks
caption: Chaque couche a son propre plafond ; le premier atteint dépend de la forme du cluster, pas du nombre de nœuds seul.
nodes:
  - {id: clients, label: "contrôleurs, CI", sub: "requêtes LIST et watch", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "mémoire, APF, coût des LIST", at: [2, 1]}
  - {id: etcd, label: etcd, sub: "quota, 1,5 Mio par objet", at: [3, 1], style: accent}
  - {id: reseau, label: plage des Pods, sub: "/16 en /24 : 256 nœuds", at: [2, 2], style: store}
  - {id: noeud, label: nœud, sub: "maxPods 110", at: [3, 2]}
edges:
  - clients -> api: LIST, watch
  - api -> etcd: lectures, écritures
  - reseau -> noeud: un bloc par nœud
```

La documentation de Kubernetes décrit la configuration prise en charge, qui respecte
toutes les limites en même temps : au plus 5 000 nœuds, 150 000 Pods, 300 000 conteneurs
et 110 Pods par nœud. Le groupe de travail SIG Scalability publie des seuils plus fins et explique
pourquoi un seul chiffre ne suffit pas. Les dimensions dépendent les unes des autres :
plus tu avances sur l'une, plus la marge se réduit sur les autres. Un cluster de 5 000
nœuds n'a donc pas droit à 10 000 Services avec 250 Pods derrière chacun.

La première limite est souvent l'adressage. Le controller manager découpe la plage des
Pods, `--cluster-cidr`, en blocs de taille `--node-cidr-mask-size`, un bloc `/24` par nœud
par défaut en IPv4. Une plage `/16` donne 256 nœuds. Ce choix se fait à la création du
cluster.

La deuxième est etcd. Chaque objet est limité à 1,5 Mio, la taille maximale d'une requête
etcd. La base a un quota, de 2 Gio par défaut, et les seuils de SIG Scalability parlent de
3 Go au total par type de ressource. Les Events comptent beaucoup : ils sont nombreux et
réécrits sans cesse. La documentation propose, pour les grands clusters, de les ranger
dans une instance etcd séparée.

La troisième est l'API server lui-même. Une requête LIST sur toute une collection oblige
le serveur à construire la réponse en mémoire, puis à la sérialiser. Un contrôleur mal
écrit qui liste tous les Pods toutes les secondes coûte plus cher que mille nœuds
supplémentaires. L'API Priority and Fairness compte ces requêtes coûteuses comme
plusieurs places de concurrence, et protège ainsi les autres clients.

Les objectifs de service de SIG Scalability donnent le critère de « ça casse » : 99 % des
appels de modification d'un seul objet en moins d'une seconde, et 99 % des démarrages de
Pods sans état en moins de cinq secondes, hors téléchargement d'image. Un cluster qui
sort de ces bornes n'est plus dans l'enveloppe testée.

## Vérifie-le toi-même

Toutes les commandes sont en lecture seule. Commence par la taille de la base etcd, vue
par l'API server.

```bash
kubectl get --raw /metrics | grep -E "^apiserver_storage_size_bytes"
```

- `--raw /metrics` : lit les métriques Prometheus de l'API server.
- `grep -E "^apiserver_storage_size_bytes"` : ne garde que la taille du fichier de la base.

```console
apiserver_storage_size_bytes{storage_cluster_id="etcd-0"} 6.549504e+06
```

Environ 6,5 Mo. Prédis maintenant le type d'objet le plus nombreux.

```bash
kubectl get --raw /metrics | grep -E "^apiserver_resource_objects|^apiserver_storage_objects" | sort -k2 -g -r | head -6
```

- `grep -E "…|…"` : garde les lignes de l'une ou l'autre métrique du nombre d'objets.
- `sort -k2 -g -r` : trie sur la deuxième colonne, en valeur numérique, du plus grand au
  plus petit.
- `head -6` : garde les six premières lignes.

```console
apiserver_resource_objects{group="",resource="events"} 117
apiserver_resource_objects{group="rbac.authorization.k8s.io",resource="clusterroles"} 79
apiserver_resource_objects{group="rbac.authorization.k8s.io",resource="clusterrolebindings"} 66
apiserver_resource_objects{group="",resource="serviceaccounts"} 50
apiserver_resource_objects{group="apiregistration.k8s.io",resource="apiservices"} 23
apiserver_resource_objects{group="",resource="pods"} 16
```

Les Events dominent. L'ancienne métrique `apiserver_storage_objects` n'apparaît pas ici :
la référence des métriques la marque dépréciée depuis la v1.34 au profit de
`apiserver_resource_objects`. Regarde ensuite le découpage des adresses.

```bash
kubectl get nodes -o 'custom-columns=NOM:.metadata.name,PODCIDR:.spec.podCIDR,MAXPODS:.status.capacity.pods'
docker exec kubebank-control-plane grep -E "cluster-cidr|node-cidr|allocate-node-cidrs" /etc/kubernetes/manifests/kube-controller-manager.yaml
```

- `-o 'custom-columns=…'` : le nom du nœud, son bloc d'adresses et sa capacité en Pods.
- `docker exec kubebank-control-plane` : lit le manifeste dans le nœud du control plane.
- `grep -E "…"` : garde les options qui règlent le découpage des adresses.

```console
NOM                      PODCIDR         MAXPODS
kubebank-control-plane   10.244.0.0/24   110
kubebank-worker          10.244.2.0/24   110
kubebank-worker2         10.244.1.0/24   110
kubebank-worker3         10.244.3.0/24   110
    - --allocate-node-cidrs=true
    - --cluster-cidr=10.244.0.0/16
```

Aucune option `--node-cidr-mask-size` n'apparaît, donc la valeur par défaut s'applique :
un `/24` par nœud, soit 256 nœuds au plus dans ce `/16`. Avec 110 Pods par nœud, le
plafond théorique du laboratoire est de 28 160 Pods, loin des 150 000 de la documentation.

## Idée reçue

« Kubernetes tient 5 000 nœuds, donc mon cluster de 300 nœuds est loin de ses limites. »
Les 5 000 nœuds valent pour une configuration qui respecte toutes les autres limites à la
fois, testée par le projet avec un etcd réparti. Ton cluster de 300 nœuds peut casser
plus tôt à cause de sa plage d'adresses, de CRD aux objets énormes, ou d'un opérateur qui
liste toute une collection en boucle.

## Relances probables

- **Pourquoi pas un seul très grand cluster plutôt que plusieurs ?** Parce que chaque
  dimension réduit les autres, et qu'un cluster est aussi un domaine de panne : un etcd
  saturé ou une mise à jour ratée touche tout ce qui tourne dessus. Plusieurs clusters de
  taille moyenne limitent l'étendue d'un incident.
- **Comment protéger l'API server d'un client trop gourmand ?** Par l'API Priority and
  Fairness, qui classe les requêtes et compte les LIST coûteuses comme plusieurs places.
  Le mécanisme est détaillé dans [[ext-apf]].
- **Que regarder dans etcd quand le cluster grandit ?** La taille de la base face au quota,
  la latence du disque et le nombre d'objets par type. L'entretien correspondant est dans
  [[ops-etcd-production]].
- **Peut-on monter `maxPods` au-dessus de 110 ?** Oui, c'est un réglage du kubelet, mais
  il faut que le bloc d'adresses du nœud suive, et les seuils de SIG Scalability bornent
  cette valeur à dix fois le nombre de cœurs.

## Ce qui distingue une réponse senior

Un senior parle de forme plutôt que de taille. Il cite l'enveloppe de SIG Scalability, ses
dimensions liées et ses objectifs de latence, et il sait que les chiffres publiés
supposent un etcd réparti. Il dimensionne la plage d'adresses au jour de la création,
en comptant les nœuds qu'il aura dans trois ans. Il cherche d'abord les objets les plus
nombreux et les clients les plus bavards, parce que c'est là que les grands clusters tombent, bien avant
le nombre de nœuds.

## Sources

- #link https://kubernetes.io/docs/setup/best-practices/cluster-large/ — Considerations for large clusters : 5 000 nœuds, 150 000 Pods, 300 000 conteneurs, 110 Pods par nœud, et une instance etcd séparée pour les Events.
- #link https://github.com/kubernetes/community/blob/master/sig-scalability/configs-and-limits/thresholds.md — Kubernetes Scalability thresholds : l'enveloppe aux dimensions liées, 1,5 Mo par objet, 3 Go par type, 10 000 namespaces, 10 000 Services, 3 000 Pods par namespace, `min(110, 10*#cores)` Pods par nœud, des seuils mesurés avec un etcd réparti.
- #link https://github.com/kubernetes/community/blob/master/sig-scalability/slos/slos.md — Kubernetes scalability and performance SLIs/SLOs : une seconde au 99e percentile pour les modifications d'un objet, cinq secondes pour le démarrage d'un Pod sans état.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : `--node-cidr-mask-size`, de 24 en IPv4 par défaut.
- #link https://etcd.io/docs/v3.7/dev-guide/limit/ — etcd v3.7, System limits : 1,5 Mio par requête et un quota de 2 Gio par défaut.
- #link https://kubernetes.io/docs/reference/instrumentation/metrics/ — Kubernetes Metrics Reference : `apiserver_storage_size_bytes`, `apiserver_resource_objects`, et `apiserver_storage_objects` dépréciée depuis la v1.34.
- #link https://kubernetes.io/docs/concepts/cluster-administration/flow-control/ — API Priority and Fairness : les requêtes coûteuses occupent plusieurs places de concurrence.
