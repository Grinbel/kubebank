---
id: svc-modele-reseau-cni
titre: "Quel est le modèle réseau de Kubernetes, et que fait exactement un plugin CNI ?"
niveau: 4
tags: [reseau, cni, pods, routage]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares ce que Kubernetes exige de ce qu'il fournit. Il attend les
règles du modèle, le partage des rôles entre le runtime, le plugin CNI et l'agent réseau,
puis un critère de choix. La réponse qui inquiète est « le CNI, c'est Calico ou Cilium »,
qui nomme des produits sans dire ce qu'ils doivent garantir.

## Réponse en 30 secondes

Le modèle réseau tient en trois règles. Chaque Pod a sa propre adresse IP, unique dans le
cluster et partagée par ses conteneurs. Tout Pod peut joindre tout autre Pod, sur le même
nœud ou sur un autre, sans traduction d'adresse. Les agents d'un nœud peuvent joindre les
Pods de ce nœud. Kubernetes énonce ces règles et ne les implémente pas : c'est le rôle du
réseau de Pods, branché par l'interface CNI. À la création d'un Pod, le container runtime
crée son espace réseau, puis appelle le plugin CNI, un exécutable qui y installe une
interface, lui attribue une adresse et pose les routes. Le routage entre nœuds, lui, est
assuré par l'agent du même fournisseur, par routage direct ou par encapsulation.

## Comprendre

Dans le laboratoire, le Pod `a` tourne sur `kubebank-worker` avec l'adresse `10.244.2.32`,
et le Pod `b` sur `kubebank-worker2` avec `10.244.1.13`. Quand `a` appelle `b` par son
adresse, `b` voit arriver la connexion depuis `10.244.2.32`. L'adresse n'a été réécrite
nulle part, alors que le paquet a traversé deux nœuds.

```diagram
type: blocks
caption: Un paquet de Pod à Pod traverse deux nœuds en gardant son adresse source. Chaque flèche est une route, aucune n'est une traduction d'adresse.
nodes:
  - {id: a, label: Pod a, sub: "10.244.2.32", at: [1, 1], style: accent}
  - {id: n1, label: kubebank-worker, sub: "172.20.0.3", at: [2, 1]}
  - {id: n2, label: kubebank-worker2, sub: "172.20.0.5", at: [3, 1]}
  - {id: b, label: Pod b, sub: "10.244.1.13", at: [4, 1]}
edges:
  - a -> n1: veth
  - n1 -> n2: route
  - n2 -> b: veth
```

C'est le modèle réseau de Kubernetes, qui tient en trois règles. Chaque Pod reçoit une
adresse IP unique dans tout le cluster, et ses conteneurs partagent le même espace réseau :
ils se parlent par `localhost`. Tous les Pods peuvent communiquer entre eux directement,
sans proxy ni traduction d'adresse, qu'ils soient ou non sur le même nœud. Les agents d'un
nœud, comme le kubelet, peuvent joindre les Pods de ce nœud. La conséquence est qu'un Pod
se manipule comme une machine : il écoute sur le port qu'il veut, sans négocier avec ses
voisins, et l'adresse qu'il se connaît est celle que les autres voient.

Kubernetes ne réalise pas ce modèle lui-même. Il le délègue en deux étages.

Le premier étage est local au nœud. Quand le kubelet demande un Pod, le container runtime
crée l'espace de noms réseau du Pod, puis exécute un plugin CNI, l'interface standard entre
un runtime et un réseau de conteneurs. Un plugin CNI est un simple exécutable : le runtime
lui passe une configuration JSON et une opération, `ADD` à la création et `DEL` à la
suppression. Sur le laboratoire, la configuration enchaîne le plugin `ptp`, qui crée une
paire d'interfaces virtuelles, une veth, avec un bout dans le Pod et l'autre sur le nœud.
Il délègue le choix de l'adresse au plugin `host-local`, qui pioche dans la plage du nœud,
ici `10.244.2.0/24`. Chaque nœud a sa propre plage, ce qui garantit l'unicité des adresses
sans coordination.

Le second étage relie les nœuds. Un plugin CNI ne s'exécute qu'à la création et à la
suppression d'un Pod : il ne peut pas tenir à jour des routes vers les autres nœuds. Cette
partie revient à un agent du même fournisseur, déployé en DaemonSet. Celui du laboratoire,
kindnet, tourne sur chaque nœud et y maintient une route par voisin :
`10.244.1.0/24 via 172.20.0.5` signifie « les Pods de worker2 sont derrière l'adresse de
worker2 ». Ce routage direct fonctionne parce que les nœuds se voient sur le même réseau.

Quand le réseau sous-jacent ne sait pas acheminer les adresses de Pods, le fournisseur a
deux familles de solutions. L'encapsulation enveloppe chaque paquet de Pod dans un paquet
de nœud à nœud, par exemple en VXLAN. Elle fonctionne sur n'importe quel réseau, mais
chaque paquet perd de la place, cinquante octets en VXLAN. Le routage natif fait connaître
les adresses de Pods au réseau lui-même, par un protocole de routage ou par l'API du
fournisseur de cloud. Il évite ce surcoût, mais exige un réseau qui coopère.

Le fournisseur du réseau de Pods porte souvent deux autres fonctions. Il applique les
NetworkPolicies : avec un fournisseur qui ne les gère pas, l'API les accepte et elles
restent sans effet. Certains remplacent aussi kube-proxy par leur propre implémentation des
Services.

## Vérifie-le toi-même

Crée deux Pods sur deux nœuds différents, et relève les adresses des nœuds et leurs plages
d'adresses de Pods.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc run a --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeName":"kubebank-worker"}}' -- netexec --http-port=8080
kubectl -n demo-svc run b --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeName":"kubebank-worker2"}}' -- netexec --http-port=8080
kubectl -n demo-svc wait --for=condition=Ready pod/a pod/b
kubectl -n demo-svc get pods -o wide
kubectl get nodes -o custom-columns='NODE:.metadata.name,ADRESSE:.status.addresses[0].address,PODCIDR:.spec.podCIDR'
```

- `-n demo-svc` : le namespace de travail.
- `--image=...` : l'image de test agnhost.
- `--overrides='{"spec":{"nodeName":"..."}}'` : fixe le nœud du Pod.
- `--` : ce qui suit est passé au conteneur comme arguments, ici la commande `netexec`.
- `--http-port=8080` : le port d'écoute du serveur HTTP.
- `--for=condition=Ready` : attend que les deux Pods soient prêts.
- `-o wide` : ajoute l'adresse IP et le nœud.
- `-o custom-columns='...'` : affiche le nom du nœud, sa première adresse et sa plage
  d'adresses de Pods. Les apostrophes empêchent le shell d'interpréter les crochets de
  `[0]`, ce que zsh ferait en refusant la commande.

```console
NAME   READY   STATUS    RESTARTS   AGE   IP            NODE
a      1/1     Running   0          6s    10.244.2.32   kubebank-worker
b      1/1     Running   0          4s    10.244.1.13   kubebank-worker2
NODE                     ADRESSE      PODCIDR
kubebank-control-plane   172.20.0.2   10.244.0.0/24
kubebank-worker          172.20.0.3   10.244.2.0/24
kubebank-worker2         172.20.0.5   10.244.1.0/24
kubebank-worker3         172.20.0.4   10.244.3.0/24
```

Depuis `a`, appelle `b` par son adresse. Le chemin `/clientip` renvoie l'adresse source
que `b` a vue. Prédis-la, puis trace les sauts du paquet.

```bash
kubectl -n demo-svc exec a -- curl -s http://10.244.1.13:8080/clientip; echo
kubectl -n demo-svc exec a -- traceroute -n -w 1 -q 1 10.244.1.13
```

- `-s` : n'affiche ni progression ni erreur.
- `-n` (de `traceroute`) : affiche les adresses sans chercher leurs noms.
- `-w 1` : attend chaque réponse une seconde au plus.
- `-q 1` : envoie une seule sonde par saut.

```console
10.244.2.32:38176
traceroute to 10.244.1.13 (10.244.1.13), 30 hops max, 46 byte packets
 1  10.244.2.1  0.004 ms
 2  172.20.0.5  0.002 ms
 3  10.244.1.13  0.002 ms
```

`b` a vu l'adresse de `a`, sans traduction. Le paquet a fait trois sauts : le nœud de `a`,
le nœud de `b`, puis `b`. Regarde la table de routage du premier nœud, qui explique le
deuxième saut.

```bash
docker exec kubebank-worker ip route
```

```console
default via 172.20.0.1 dev eth0 
10.244.0.0/24 via 172.20.0.2 dev eth0 
10.244.1.0/24 via 172.20.0.5 dev eth0 
10.244.2.32 dev vethec43b01f scope host 
10.244.2.33 dev vethfc36af83 scope host 
10.244.3.0/24 via 172.20.0.4 dev eth0 
172.20.0.0/16 dev eth0 proto kernel scope link src 172.20.0.3 
```

La sortie est raccourcie : elle contient une ligne `veth` par Pod du nœud. Les trois
lignes en `/24` sont les routes vers les Pods des autres nœuds, et la ligne
`10.244.2.32 dev veth…` est le bout de la veth du Pod `a` resté sur le nœud. Lis enfin la
configuration que le container runtime passe au plugin CNI, et la liste des plugins
installés.

```bash
docker exec kubebank-worker cat /etc/cni/net.d/10-kindnet.conflist
docker exec kubebank-worker ls /opt/cni/bin
```

```console
{
	"cniVersion": "0.3.1",
	"name": "kindnet",
	"plugins": [
	{
		"type": "ptp",
		"ipMasq": false,
		"ipam": {
			"type": "host-local",
			"dataDir": "/run/cni-ipam-state",
			"routes": [
				{ "dst": "0.0.0.0/0" }
			],
			"ranges": [
				[ { "subnet": "10.244.2.0/24" } ]
			]
		}
		,
		"mtu": 1500
	},
	{
		"type": "portmap",
		"capabilities": {
			"portMappings": true
		}
	}
	]
}
host-local
loopback
portmap
ptp
```

Les valeurs de `type` sont des noms d'exécutables de `/opt/cni/bin`. La plage de
`host-local` est celle que l'API attribue à ce nœud, vue plus haut dans la colonne
`PODCIDR`.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Le plugin CNI achemine le trafic entre les Pods. » Un plugin CNI est un exécutable lancé
à la création et à la suppression d'un Pod, qui se termine aussitôt. Il branche le Pod,
puis il n'existe plus. Le trafic est acheminé par le noyau de chaque nœud, selon les routes
et les règles que le plugin et l'agent du fournisseur ont posées. Ce qu'on appelle
couramment « le CNI », Calico ou Cilium, désigne l'ensemble : le plugin, l'agent en
DaemonSet et parfois un plan de données complet.

## Relances probables

- **Deux conteneurs d'un même Pod peuvent-ils écouter sur le même port ?** Non. Ils
  partagent le même espace réseau, donc la même adresse et les mêmes ports, et ils se
  joignent par `localhost`.
- **Qui appelle le plugin CNI, le kubelet ou le runtime ?** Le container runtime. Le
  kubelet ne gère plus les plugins CNI depuis Kubernetes 1.24.
- **Si rien ne traduit les adresses entre Pods, d'où vient la traduction des Services ?**
  De kube-proxy, qui l'ajoute par-dessus le réseau de Pods pour les seules adresses de
  Service : voir [[svc-kube-proxy]].
- **Comment un client extérieur garde-t-il son adresse en entrant dans le cluster ?** Voir
  [[svc-traffic-policy]].

## Ce qui distingue une réponse senior

Une réponse senior choisit un réseau de Pods à partir de contraintes et pas d'une
réputation. Elle demande d'abord si le réseau sous-jacent peut router les adresses de
Pods. Si oui, le routage natif évite le surcoût d'encapsulation, mais il consomme des
adresses du réseau de l'entreprise ou du cloud, et la taille des plages devient un sujet
de capacité. Sinon, l'encapsulation s'impose et la taille maximale des paquets doit être
réglée en conséquence. Elle vérifie ensuite que le fournisseur applique les
NetworkPolicies, parce qu'un cluster qui les accepte sans les appliquer donne une fausse
sécurité. Elle sait enfin que la plage attribuée à chaque nœud borne le nombre de Pods
qu'il peut héberger, et que ce dimensionnement se décide à la création du cluster.

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/#the-kubernetes-network-model — Services, Load Balancing, and Networking, section « The Kubernetes network model » : les règles du modèle, ce que Kubernetes délègue au runtime et au réseau de Pods, et le cas des NetworkPolicies sans effet.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/network-plugins/ — Network Plugins : un plugin CNI est requis pour implémenter le modèle, il est chargé par le container runtime, et le kubelet ne le gère plus depuis la version 1.24.
- #link https://kubernetes.io/docs/concepts/cluster-administration/networking/ — Cluster Networking : les plages d'adresses des Pods, des Services et des nœuds ne se chevauchent pas, et le modèle est implémenté par le runtime au moyen de plugins CNI.
- #link https://www.cni.dev/docs/spec/#cni-operations — Spécification CNI, section « CNI operations » : un plugin est un exécutable qui reçoit sa configuration en JSON et répond aux opérations ADD et DEL.
- #link https://www.cni.dev/plugins/current/main/ptp/ — Plugin CNI ptp : il crée une paire veth entre le conteneur et l'hôte.
- #link https://www.cni.dev/plugins/current/ipam/host-local/ — Plugin CNI host-local : il attribue les adresses à partir d'une plage locale au nœud.
- #link https://docs.cilium.io/en/stable/network/concepts/routing/ — Cilium, Routing : la comparaison entre encapsulation, avec cinquante octets de surcoût par paquet en VXLAN, et routage natif, qui exige un réseau capable de router les adresses de Pods.
