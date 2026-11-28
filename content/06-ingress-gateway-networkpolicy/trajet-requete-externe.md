---
id: net-trajet-requete
titre: "Quel est le trajet complet d'une requête HTTP, d'un client extérieur jusqu'au conteneur ?"
niveau: 4
tags: [ingress, nodeport, kube-proxy, source-ip]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est la question de synthèse du réseau Kubernetes. Le jury écoute si tu sais nommer chaque
saut, dire ce qui réécrit le paquet à cet endroit, et en déduire où regarder quand la
requête n'arrive pas. La réponse qui l'inquiète enchaîne « load balancer, Ingress, Service,
Pod » comme une liste, sans savoir lequel de ces mots est un processus et lequel est une
règle du noyau.

## Réponse en 30 secondes

La requête arrive sur un nœud, par un load balancer externe ou directement sur un NodePort.
Aucun processus n'écoute sur ce port : les règles de kube-proxy, dans le noyau, remplacent
la destination par l'adresse d'un Pod de l'ingress controller et, par défaut, la source par
l'adresse du nœud. Le proxy reçoit la connexion, lit la requête HTTP, choisit une route
d'après l'hôte et le chemin, puis ouvre une seconde connexion vers un Pod de l'application,
dont il connaît l'adresse par les EndpointSlices. Il y a deux connexions et deux
répartitions de charge. Le Pod final voit l'adresse du proxy, et celle du client ne
subsiste que dans l'en-tête `X-Forwarded-For`, quand elle n'a pas été perdue en route.

## Comprendre

Sur le laboratoire, tu lances `curl` depuis ta machine vers `127.0.0.1:18080` avec l'hôte
`web.demo.test`, et un Pod `web` répond. Entre les deux, le paquet a été réécrit deux fois
et la requête a changé de connexion. Le schéma suit les valeurs relevées.

```diagram
type: sequence
caption: Une requête externe traverse deux connexions, et son adresse source est réécrite avant même d'atteindre le proxy.
actors: [client, nœud d'entrée, Pod Traefik, Pod web]
steps:
  - client -> nœud d'entrée: TCP vers le NodePort 30080
  - note nœud d'entrée: kube-proxy fait un DNAT et un SNAT
  - nœud d'entrée -> Pod Traefik: vers 10.244.1.181:8000, source 172.20.0.2
  - note Pod Traefik: lit Host, choisit la route
  - Pod Traefik => Pod web: nouvelle connexion vers 10.244.2.152:8080
  - Pod web --> Pod Traefik: réponse HTTP
  - Pod Traefik --> client: réponse, NAT inversé au nœud
```

Le premier saut amène le paquet sur un nœud. En production, un nom DNS désigne un load
balancer du fournisseur, qui envoie vers le NodePort des nœuds. Ici, Docker publie le
port 30080 du nœud `kubebank-control-plane` sur le port 18080 de ta machine. Le Service de
l'ingress controller est de type NodePort : ce port est ouvert sur tous les nœuds, y
compris ceux qui n'hébergent pas le proxy.

À l'étape 1, rien n'écoute sur le port 30080. `kube-proxy` a traduit le Service en règles
de traduction d'adresses, que tu liras dans la table `nat` du nœud. La règle finale est un
DNAT, un remplacement de la destination par `10.244.1.181:8000`, l'adresse du Pod Traefik.
Ce Pod tourne sur un autre nœud, et le réseau des Pods achemine le paquet. Une autre règle
marque le paquet pour un SNAT, un remplacement de la source par l'adresse du nœud d'entrée.
Sans cela, le Pod répondrait directement au client, qui ne reconnaîtrait pas cette réponse.
C'est le comportement de `externalTrafficPolicy: Cluster`, la valeur par défaut.

À l'étape 3, la connexion TCP du client se termine dans le proxy. Traefik lit la requête,
trouve la route de l'hôte `web.demo.test`, et ouvre une **seconde connexion**, vers un Pod
`web`. Il ne passe pas par l'adresse du Service `web`. Il connaît les adresses des Pods
prêts par les EndpointSlices du Service et choisit lui-même. L'expérience le prouve par un
compteur : sur le nœud du proxy, la règle de l'adresse du Service `web` reste à zéro paquet
pendant que six requêtes sont servies.

Le Pod `web` voit donc comme source l'adresse du Pod Traefik. L'origine de la requête n'est
plus que dans l'en-tête `X-Forwarded-For` ajouté par le proxy, et cet en-tête contient
`172.20.0.2`, l'adresse du nœud d'entrée : l'adresse du client a été effacée par le SNAT de
l'étape 2. Pour la garder, on passe le Service du proxy en `externalTrafficPolicy: Local`.
Le nœud ne transmet alors qu'aux Pods qu'il héberge, sans réécrire la source, et il jette
le trafic s'il n'en héberge aucun. L'expérience montre les deux faces : d'abord un délai
dépassé, puis, une fois le proxy placé sur le nœud d'entrée, l'en-tête `172.20.0.1`,
l'adresse de ta machine sur le réseau du laboratoire.

Ce trajet a deux conséquences pratiques. Une NetworkPolicy qui protège les Pods `web` doit
autoriser les Pods du proxy, pas les adresses des clients, qu'elle ne voit jamais. Et un
diagnostic se fait saut par saut, parce que chaque étage a sa signature : connexion refusée
ou coupée quand rien ne sert le NodePort, 404 du proxy quand aucune route ne correspond,
503 quand la route existe mais que le Service n'a aucun Pod prêt.

## Vérifie-le toi-même

L'expérience réutilise le contrôleur et l'Ingress `web` de [[net-ingress-controleur]].
Relève d'abord les trois lieux du trajet : la publication du port par Docker, le Pod du
proxy et son nœud, les Pods de l'application.

```bash
docker port kubebank-control-plane
kubectl -n net-system get pods -o wide
kubectl -n demo-net get endpointslices -l kubernetes.io/service-name=web
```

- `docker port` : liste les ports du conteneur publiés sur la machine ; avec kind, ce
  conteneur est le nœud.
- `-n net-system` : le namespace du contrôleur ; `-n demo-net` : celui de l'application.
- `-o wide` : ajoute l'adresse du Pod et son nœud.
- `-l kubernetes.io/service-name=web` : ne garde que les EndpointSlices du Service `web`.

```console
6443/tcp -> 127.0.0.1:25845
30080/tcp -> 127.0.0.1:18080
30443/tcp -> 127.0.0.1:18443
NAME                           READY   STATUS    RESTARTS   AGE   IP             NODE
net-traefik-64596f8db4-clpfr   1/1     Running   0          11m   10.244.1.181   kubebank-worker2
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                   AGE
web-m8k9z   IPv4          8080    10.244.1.151,10.244.2.152   15m
```

Lis maintenant, sur le nœud d'entrée, les règles que `kube-proxy` a écrites pour le port
HTTP du proxy.

```bash
docker exec kubebank-control-plane iptables -t nat -S | grep 'net-traefik:web[" ]' | grep -v 127.0.0.0
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud d'entrée.
- `-t nat` : la table de traduction d'adresses ; `-S` : affiche les règles sous forme de
  commandes.
- `grep 'net-traefik:web[" ]'` : ne garde que les règles du port `web` de ce Service.
- `grep -v 127.0.0.0` : retire la variante réservée aux appels locaux.

```console
-A KUBE-EXT-YEKRRSHALQTCK36T -m comment --comment "masquerade traffic for net-system/net-traefik:web external destinations" -j KUBE-MARK-MASQ
-A KUBE-NODEPORTS -p tcp -m comment --comment "net-system/net-traefik:web" -m tcp --dport 30080 -j KUBE-EXT-YEKRRSHALQTCK36T
-A KUBE-SEP-TR2TC4WICKHMXD2F -p tcp -m comment --comment "net-system/net-traefik:web" -m tcp -j DNAT --to-destination 10.244.1.181:8000
-A KUBE-SVC-YEKRRSHALQTCK36T -m comment --comment "net-system/net-traefik:web -> 10.244.1.181:8000" -j KUBE-SEP-TR2TC4WICKHMXD2F
```

La sortie est raccourcie aux quatre règles du trajet externe : tu verras aussi celles de
l'adresse de cluster du Service et celle qui traite un Pod qui se joint lui-même. La
chaîne se lit de `KUBE-NODEPORTS`, qui reconnaît le port 30080, à `KUBE-SEP`, qui fait
le DNAT vers le Pod, en passant par `KUBE-MARK-MASQ`, qui prépare le SNAT. Vérifie ensuite
que le proxy n'emprunte pas l'adresse du Service `web`. Remplace `kubebank-worker2` par le
nœud de ton Pod Traefik, et prédis la valeur du compteur après six requêtes.

```bash
docker exec kubebank-worker2 iptables -t nat -L KUBE-SERVICES -v -n | grep -E 'pkts|demo-net/web '
for i in 1 2 3 4 5 6; do curl -s -m 5 -H 'Host: web.demo.test' http://127.0.0.1:18080/hostname; echo; done
docker exec kubebank-worker2 iptables -t nat -L KUBE-SERVICES -v -n | grep -E 'pkts|demo-net/web '
```

- `-L KUBE-SERVICES` : liste les règles de cette chaîne ; `-v` : avec les compteurs de
  paquets ; `-n` : sans résolution de noms.
- `grep -E 'pkts|demo-net/web '` : garde l'en-tête des colonnes et la règle du Service `web`.
- `-s` : curl n'affiche pas sa barre de progression ; `-m 5` : il abandonne après cinq
  secondes.
- `-H 'Host: web.demo.test'` : envoie cet en-tête `Host`.

```console
 pkts bytes target     prot opt in     out     source               destination
    0     0 KUBE-SVC-OMJOCLYRBXWZLHQE  tcp  --  *      *       0.0.0.0/0            10.96.108.29         /* demo-net/web cluster IP */ tcp dpt:80
web-65fdcb68bd-r4ncd
web-65fdcb68bd-rkqgv
web-65fdcb68bd-r4ncd
web-65fdcb68bd-rkqgv
web-65fdcb68bd-r4ncd
web-65fdcb68bd-rkqgv
 pkts bytes target     prot opt in     out     source               destination
    0     0 KUBE-SVC-OMJOCLYRBXWZLHQE  tcp  --  *      *       0.0.0.0/0            10.96.108.29         /* demo-net/web cluster IP */ tcp dpt:80
```

Six réponses, zéro paquet vers l'adresse du Service. Demande à présent au Pod `web` ce
qu'il voit : l'adresse de celui qui lui parle, puis l'en-tête laissé par le proxy.

```bash
curl -s -m 5 -H 'Host: web.demo.test' http://127.0.0.1:18080/clientip; echo
curl -s -m 5 -H 'Host: web.demo.test' 'http://127.0.0.1:18080/header?key=X-Forwarded-For'; echo
```

```console
10.244.1.181:34732
172.20.0.2
```

La première ligne est l'adresse du Pod Traefik, la seconde celle du nœud d'entrée. Passe
le Service du proxy en politique `Local`, alors que le proxy n'est pas sur le nœud d'entrée.

```bash
kubectl -n net-system patch service net-traefik -p '{"spec":{"externalTrafficPolicy":"Local"}}'
curl -sS -m 5 -H 'Host: web.demo.test' 'http://127.0.0.1:18080/header?key=X-Forwarded-For'
docker exec kubebank-control-plane iptables -S KUBE-EXTERNAL-SERVICES | grep 'net-traefik:web '
```

- `-p '{...}'` : fusionne ce JSON dans le Service, ici pour changer `externalTrafficPolicy`.
- `-sS` : curl n'affiche pas sa barre de progression, mais affiche les erreurs.
- `-S KUBE-EXTERNAL-SERVICES` : affiche les règles de cette chaîne de la table de filtrage.

```console
service/net-traefik patched
curl: (28) Operation timed out after 5002 milliseconds with 0 bytes received
-A KUBE-EXTERNAL-SERVICES -p tcp -m comment --comment "net-system/net-traefik:web has no local endpoints" -m addrtype --dst-type LOCAL -m tcp --dport 30080 -j DROP
```

Le nœud d'entrée n'héberge pas le proxy, donc il jette le paquet, et la règle le dit.
Place le proxy sur ce nœud, qui porte le rôle `control-plane`, et rejoue la requête.

```bash
kubectl -n net-system patch deployment net-traefik -p '{"spec":{"template":{"spec":{
  "nodeSelector":{"node-role.kubernetes.io/control-plane":""},
  "tolerations":[{"key":"node-role.kubernetes.io/control-plane","operator":"Exists","effect":"NoSchedule"}]}}}}'
kubectl -n net-system rollout status deployment/net-traefik --timeout=180s
curl -sS -m 5 -H 'Host: web.demo.test' 'http://127.0.0.1:18080/header?key=X-Forwarded-For'; echo
```

- `nodeSelector` : n'accepte que le nœud qui porte ce label ; `tolerations` : autorise le
  Pod sur ce nœud malgré sa taint `NoSchedule`.
- `--timeout=180s` : laisse trois minutes au remplacement du Pod.

```console
deployment.apps/net-traefik patched
deployment "net-traefik" successfully rolled out
172.20.0.1
```

L'adresse du client est conservée. Remets la configuration d'origine.

```bash
kubectl -n net-system patch service net-traefik -p '{"spec":{"externalTrafficPolicy":"Cluster"}}'
kubectl -n net-system patch deployment net-traefik --type=json -p '[
  {"op":"remove","path":"/spec/template/spec/nodeSelector"},
  {"op":"remove","path":"/spec/template/spec/tolerations"}]'
kubectl -n net-system rollout status deployment/net-traefik --timeout=180s
```

- `--type=json` : `-p` contient une liste d'opérations JSON Patch, ici deux suppressions.

Deux dernières observations : ce que devient un en-tête forgé par le client, et ce que
répond le proxy quand le Service n'a plus aucun Pod.

```bash
curl -s -m 5 -H 'Host: web.demo.test' -H 'X-Forwarded-For: 203.0.113.9' 'http://127.0.0.1:18080/header?key=X-Forwarded-For'; echo
kubectl -n demo-net scale deployment web --replicas=0
curl -s -m 5 -o /dev/null -w '%{http_code}\n' -H 'Host: web.demo.test' http://127.0.0.1:18080/hostname
kubectl -n demo-net scale deployment web --replicas=2
```

- `--replicas=0` : retire tous les Pods du Deployment ; `--replicas=2` : en redemande deux.
- `-o /dev/null` : jette le corps de la réponse ; `-w '%{http_code}\n'` : affiche le code
  HTTP.

```console
172.20.0.2
deployment.apps/web scaled
503
deployment.apps/web scaled
```

Le proxy a remplacé la valeur forgée par l'adresse qu'il a vue, et il répond 503 quand la
route existe sans aucun Pod derrière.

## Idée reçue

« La requête passe par l'Ingress, puis par le Service, puis arrive au Pod. » Ni l'Ingress
ni le Service ne sont des étapes du trajet. L'Ingress est une règle lue par le proxy, et le
Service de l'application sert ici d'annuaire : le proxy y prend la liste des Pods prêts,
puis leur parle directement. Le seul Service réellement traversé par des paquets est celui
de l'ingress controller, sous la forme de règles du noyau sur le nœud d'entrée. Savoir cela
évite de chercher une panne dans `kube-proxy` quand elle est dans la configuration du
proxy, et inversement.

## Relances probables

- **Pourquoi le NodePort répond-il sur un nœud qui n'héberge pas le proxy ?** Parce que
  `kube-proxy` écrit les mêmes règles sur tous les nœuds, et qu'avec la politique `Cluster`
  n'importe quel nœud retransmet vers un Pod du Service, où qu'il soit. C'est aussi ce
  qui impose le SNAT.
- **Quel est le prix de `externalTrafficPolicy: Local` ?** Seuls les nœuds qui hébergent un
  Pod du proxy reçoivent du trafic utile. Le load balancer externe doit le savoir par une
  sonde de santé, et la charge se répartit par nœud et non par Pod. On l'accompagne donc
  d'une répartition des Pods du proxy sur les nœuds. Le mécanisme est mesuré dans
  [[svc-traffic-policy]].
- **Comment une NetworkPolicy doit-elle autoriser ce trafic ?** En autorisant, à l'entrée
  des Pods de l'application, les Pods du namespace du proxy. Un `ipBlock` sur les adresses
  des clients ne correspondrait à rien, comme l'explique [[net-networkpolicy-selecteurs]].
- **Où le TLS s'arrête-t-il sur ce trajet ?** Au proxy dans le cas général, ce qui laisse
  la seconde connexion en clair. Les autres modes sont dans [[net-tls-terminaison]].

## Ce qui distingue une réponse senior

Une réponse senior sait que ce trajet dépend de choix d'implémentation et les nomme. Le
mode de `kube-proxy` d'abord : `iptables` reste la valeur par défaut en v1.37, la
documentation annonce que `nftables` la remplacera, et `ipvs` est déprécié. Certains
plugins réseau se chargent eux-mêmes du travail de `kube-proxy`, et les règles à lire ne
sont alors plus celles-ci. Elle traite ensuite l'adresse du client comme une donnée de
sécurité. Elle sait à quel saut cette adresse disparaît, et elle ne se
fie à `X-Forwarded-For` que si le proxy écrase la valeur reçue. Elle arbitre entre la
politique `Local`, qui garde l'adresse mais concentre le trafic, et la politique `Cluster`,
qui répartit mieux mais la perd. Elle diagnostique enfin par élimination, du dehors vers le
dedans : le port du nœud, puis la route du proxy, puis les Pods prêts du Service, puis la
NetworkPolicy qui doit laisser passer le proxy.

## Sources

- #link https://kubernetes.io/docs/tutorials/services/source-ip/ — Using Source IP, section « Source IP for Services with Type=NodePort » : le nœud remplace la source par sa propre adresse et la destination par celle du Pod ; `externalTrafficPolicy: Local` préserve la source et jette le trafic sans Pod local.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#external-traffic-policy — Virtual IPs and Service Proxies, section « External traffic policy » : `Cluster` route vers tous les Pods prêts, `Local` seulement vers ceux du nœud.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-modes — Virtual IPs and Service Proxies, section « Proxy modes » : `iptables` est le mode par défaut de kube-proxy, `nftables` doit le devenir, et le mode `ipvs` est déprécié.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#type-nodeport — Service, section « type: NodePort » : chaque nœud relaie le port alloué vers le Service.
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/ — EndpointSlices : la liste des adresses des Pods derrière un Service, avec leur état de disponibilité.
- #link https://doc.traefik.io/traefik/v3.8/reference/install-configuration/providers/kubernetes/kubernetes-ingress/#opt-providers-kubernetesIngress-nativeLBByDefault — Documentation de Traefik v3.8, option `nativeLBByDefault` : par défaut, Traefik répartit lui-même entre les adresses des Pods au lieu de passer par l'adresse du Service.
- #link https://kubernetes.io/docs/tasks/access-application-cluster/create-external-load-balancer/#preserving-the-client-source-ip — Create an External Load Balancer, section « Preserving the client source IP » : la politique `Local` et le port de sonde de santé `healthCheckNodePort` pour un load balancer externe.
