---
id: svc-kube-proxy
titre: "Que fait kube-proxy, et par où passe un paquet envoyé à une ClusterIP ?"
niveau: 3
tags: [kube-proxy, iptables, nftables, conntrack]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si la ClusterIP est pour toi une boîte noire ou un mécanisme que tu
peux suivre règle par règle. Il attend trois éléments : la réécriture de l'adresse de
destination dans le noyau, le rôle du suivi de connexions, et l'état actuel des modes. La
réponse qui inquiète est « kube-proxy est le proxy par lequel passe le trafic ».

## Réponse en 30 secondes

kube-proxy tourne sur chaque nœud, surveille les Services et les EndpointSlices, et traduit
chaque Service en règles dans le noyau. Il ne voit passer aucun paquet. Quand un Pod ouvre
une connexion vers une ClusterIP, le premier paquet rencontre ces règles sur son propre
nœud : l'une reconnaît l'adresse du Service, une autre tire au sort un Pod, une dernière
remplace l'adresse de destination par celle de ce Pod. Le suivi de connexions du noyau,
conntrack, mémorise cette traduction et l'applique aux paquets suivants et aux réponses. La
répartition se fait donc par connexion. Trois modes existent sous Linux : iptables, qui reste
le mode par défaut ; IPVS, déprécié depuis la v1.35 ; et nftables, stable depuis la v1.33 et
appelé à devenir le défaut.

## Comprendre

Dans le laboratoire, le Pod `client`, d'adresse `10.244.2.162`, tourne sur le nœud
`kubebank-worker` et appelle le Service `web` à l'adresse `10.96.119.80:80`. Aucune
interface du cluster ne porte cette adresse : un `ping` vers elle reste sans réponse. Elle
n'existe que comme condition dans des règles du noyau, posées par kube-proxy sur chaque
nœud. Le laboratoire utilise le mode iptables, et voici les règles qui concernent ce
Service, réduites à l'essentiel :

```text
-A KUBE-SERVICES -d 10.96.119.80/32 -p tcp --dport 80 -j KUBE-SVC-FEHBTLTKLH6I4UJH
-A KUBE-SVC-FEHBTLTKLH6I4UJH -m statistic --mode random --probability 0.33333333349 -j KUBE-SEP-765NJLW7GXPKI7HC
-A KUBE-SVC-FEHBTLTKLH6I4UJH -m statistic --mode random --probability 0.50000000000 -j KUBE-SEP-UATYHLE3Z37WSVM3
-A KUBE-SVC-FEHBTLTKLH6I4UJH -j KUBE-SEP-S2XP74KXFBO2B3YG
-A KUBE-SEP-765NJLW7GXPKI7HC -p tcp -j DNAT --to-destination 10.244.1.156:8080
```

Ces règles sont rangées en chaînes, et un paquet les traverse dans l'ordre.

```diagram
type: sequence
caption: La traduction a lieu dans le noyau du nœud du client, une fois par connexion. conntrack l'applique ensuite dans les deux sens.
actors: [Pod client, noyau du nœud, Pod web]
steps:
  - "Pod client -> noyau du nœud: SYN vers 10.96.119.80:80"
  - "noyau du nœud -> noyau du nœud: KUBE-SERVICES : adresse d'un Service"
  - "noyau du nœud -> noyau du nœud: KUBE-SVC : tire un Pod au sort"
  - "noyau du nœud => noyau du nœud: KUBE-SEP : DNAT vers 10.244.1.156:8080"
  - "note noyau du nœud: conntrack mémorise la traduction"
  - "noyau du nœud -> Pod web: SYN vers 10.244.1.156:8080"
  - "Pod web --> noyau du nœud: réponse de 10.244.1.156:8080"
  - "noyau du nœud --> Pod client: source réécrite en 10.96.119.80:80"
```

La chaîne `KUBE-SERVICES` est le point d'entrée. Elle est appelée pour tout paquet qui
entre dans le nœud, donc pour ceux de ses Pods, et pour tout paquet émis par le nœud
lui-même. Elle contient une règle par port de Service. La règle de `web` reconnaît la
destination `10.96.119.80:80` et renvoie vers une chaîne propre à ce Service, `KUBE-SVC-…`.

Cette chaîne contient une règle par Pod, et c'est elle qui répartit. La première règle est
retenue avec une probabilité d'un tiers. Si elle ne l'est pas, la deuxième est retenue une
fois sur deux, et la troisième prend tout le reste. Chaque Pod reçoit ainsi un tiers des
connexions. Chaque règle renvoie vers une chaîne `KUBE-SEP-…`, une par Pod, qui effectue la
traduction d'adresse de destination, abrégée en DNAT : la destination du paquet devient
`10.244.1.156:8080`. Le paquet est ensuite routé comme n'importe quel paquet destiné à un
Pod.

Ce parcours n'a lieu que pour le premier paquet d'une connexion. Le noyau enregistre la
traduction dans sa table de suivi de connexions, conntrack, et l'applique directement aux
paquets suivants. Il s'en sert aussi dans l'autre sens : la réponse du Pod repasse par le
nœud du client, où son adresse source redevient `10.96.119.80`. Le client croit donc avoir
parlé au Service du début à la fin, et son adresse source n'est pas modifiée.

Les trois modes de kube-proxy sous Linux diffèrent par l'outil du noyau qu'ils programment.

| Mode | État en v1.37 | Ce qui le caractérise |
|---|---|---|
| `iptables` | mode par défaut | une règle par Service dans `KUBE-SERVICES`, parcourues l'une après l'autre |
| `ipvs` | déprécié depuis la v1.35, désactivé par défaut à partir de la v1.40 | table de hachage et choix d'algorithmes, mais ne couvre pas tous les cas des Services |
| `nftables` | stable depuis la v1.33, futur mode par défaut | une seule règle et une table de correspondance, noyau 5.13 ou plus récent |

En mode iptables, le premier paquet d'une connexion est comparé aux règles de
`KUBE-SERVICES` une par une, donc son coût croît avec le nombre de Services. Le mode
nftables remplace cette liste par une recherche dans une table, à coût à peu près constant.
La documentation précise que la différence ne devient sensible que sur des clusters de
dizaines de milliers de Services.

## Vérifie-le toi-même

Crée un Service devant trois Pods et relève leurs adresses.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-svc expose deployment web --port=80 --target-port=8080
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc get service web
kubectl -n demo-svc get pods -o wide
```

- `-n demo-svc` : le namespace de travail.
- `--replicas=3` : trois Pods, donc trois règles de répartition à lire.
- `--image=...` : l'image de test agnhost et son serveur HTTP `netexec`.
- `--` : sépare les options de `kubectl` de la commande du conteneur.
- `--http-port=8080` : le port d'écoute du serveur.
- `--port=80` : le port du Service.
- `--target-port=8080` : le port des Pods.
- `-o wide` : ajoute l'adresse IP et le nœud.

```console
NAME   TYPE        CLUSTER-IP     EXTERNAL-IP   PORT(S)   AGE
web    ClusterIP   10.96.119.80   <none>        80/TCP    4s
NAME                   READY   STATUS    RESTARTS   AGE   IP             NODE
web-65fdcb68bd-8fvft   1/1     Running   0          8s    10.244.1.156   kubebank-worker2
web-65fdcb68bd-r7xvb   1/1     Running   0          8s    10.244.3.71    kubebank-worker3
web-65fdcb68bd-rjzx5   1/1     Running   0          8s    10.244.2.157   kubebank-worker
```

Lis le mode de kube-proxy dans sa configuration.

```bash
kubectl -n kube-system get configmap kube-proxy -o jsonpath='{.data.config\.conf}' | grep '^mode'
```

- `-n kube-system` : le namespace où vit la configuration de kube-proxy.
- `-o jsonpath='{.data.config\.conf}'` : n'affiche que la clé `config.conf` du ConfigMap ;
  la barre oblique inverse protège le point du nom de la clé.

```console
mode: iptables
```

Affiche maintenant les règles de traduction d'un nœud qui mentionnent le Service. Avant de
lancer la commande, prédis le nombre de chaînes `KUBE-SEP` que tu vas voir.

```bash
docker exec kubebank-worker sh -c 'iptables-save -t nat | grep demo-svc/web'
```

- `-c` (de `sh`) : exécute la chaîne qui suit dans le nœud.
- `-t nat` : limite la sortie à la table `nat`, celle des traductions d'adresses.

```console
-A KUBE-SEP-765NJLW7GXPKI7HC -s 10.244.1.156/32 -m comment --comment "demo-svc/web" -j KUBE-MARK-MASQ
-A KUBE-SEP-765NJLW7GXPKI7HC -p tcp -m comment --comment "demo-svc/web" -m tcp -j DNAT --to-destination 10.244.1.156:8080
-A KUBE-SEP-S2XP74KXFBO2B3YG -s 10.244.3.71/32 -m comment --comment "demo-svc/web" -j KUBE-MARK-MASQ
-A KUBE-SEP-S2XP74KXFBO2B3YG -p tcp -m comment --comment "demo-svc/web" -m tcp -j DNAT --to-destination 10.244.3.71:8080
-A KUBE-SEP-UATYHLE3Z37WSVM3 -s 10.244.2.157/32 -m comment --comment "demo-svc/web" -j KUBE-MARK-MASQ
-A KUBE-SEP-UATYHLE3Z37WSVM3 -p tcp -m comment --comment "demo-svc/web" -m tcp -j DNAT --to-destination 10.244.2.157:8080
-A KUBE-SERVICES -d 10.96.119.80/32 -p tcp -m comment --comment "demo-svc/web cluster IP" -m tcp --dport 80 -j KUBE-SVC-FEHBTLTKLH6I4UJH
-A KUBE-SVC-FEHBTLTKLH6I4UJH ! -s 10.244.0.0/16 -d 10.96.119.80/32 -p tcp -m comment --comment "demo-svc/web cluster IP" -m tcp --dport 80 -j KUBE-MARK-MASQ
-A KUBE-SVC-FEHBTLTKLH6I4UJH -m comment --comment "demo-svc/web -> 10.244.1.156:8080" -m statistic --mode random --probability 0.33333333349 -j KUBE-SEP-765NJLW7GXPKI7HC
-A KUBE-SVC-FEHBTLTKLH6I4UJH -m comment --comment "demo-svc/web -> 10.244.2.157:8080" -m statistic --mode random --probability 0.50000000000 -j KUBE-SEP-UATYHLE3Z37WSVM3
-A KUBE-SVC-FEHBTLTKLH6I4UJH -m comment --comment "demo-svc/web -> 10.244.3.71:8080" -j KUBE-SEP-S2XP74KXFBO2B3YG
```

Il y a une chaîne `KUBE-SEP` par Pod. Les règles `KUBE-MARK-MASQ` marquent deux cas
particuliers où l'adresse source devra aussi être réécrite : un client qui n'est pas un Pod
du cluster, et un Pod qui se joint lui-même à travers le Service. Vérifie d'où
`KUBE-SERVICES` est appelée.

```bash
docker exec kubebank-worker sh -c 'iptables-save -t nat | grep -E "^-A (PREROUTING|OUTPUT)"'
```

- `-E` : active les expressions régulières étendues, nécessaires pour l'alternative entre
  parenthèses.
- `-A` : dans le motif, ce n'est pas une option de `grep`. C'est le début de chaque ligne
  d'`iptables-save`, qui se lit « ajoute cette règle à la chaîne nommée ensuite ».

```console
-A PREROUTING -m comment --comment "kubernetes service portals" -j KUBE-SERVICES
-A PREROUTING -d 172.20.0.1/32 -j DOCKER_OUTPUT
-A OUTPUT -m comment --comment "kubernetes service portals" -j KUBE-SERVICES
-A OUTPUT -d 172.20.0.1/32 -j DOCKER_OUTPUT
```

Selon ce qui a déjà tourné sur le nœud, tu peux voir en plus des lignes
`CNI-HOSTPORT-DNAT`. Elles appartiennent au plugin réseau `portmap`, qui traduit les
`hostPort` des Pods, et pas à kube-proxy.

`PREROUTING` traite les paquets qui entrent dans le nœud, y compris ceux de ses Pods, et
`OUTPUT` ceux que le nœud émet. Place un client sur ce nœud, appelle le Service, puis lis
l'entrée que le noyau a créée dans conntrack, avec ta ClusterIP.

```bash
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeName":"kubebank-worker"}}' --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
kubectl -n demo-svc exec client -- curl -s http://web/hostname; echo
docker exec kubebank-worker conntrack -L -p tcp -d 10.96.119.80
```

- `--overrides='{"spec":{"nodeName":"kubebank-worker"}}'` : fixe le nœud du Pod, pour que
  la connexion soit visible sur le nœud inspecté.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `-s` (de `curl`) : n'affiche ni progression ni erreur.
- `-L` : liste les entrées de la table de suivi de connexions.
- `-p tcp` : ne garde que les connexions TCP.
- `-d 10.96.119.80` : ne garde que celles dont la destination d'origine est la ClusterIP.

```console
web-65fdcb68bd-8fvft
conntrack v1.4.8 (conntrack-tools): 1 flow entries have been shown.
tcp      6 117 TIME_WAIT src=10.244.2.162 dst=10.96.119.80 sport=35916 dport=80 src=10.244.1.156 dst=10.244.2.162 sport=8080 dport=35916 [ASSURED] mark=0 use=1
```

L'entrée contient les deux moitiés de la traduction. La première est le paquet tel que le
client l'a émis, vers `10.96.119.80:80`. La seconde est la réponse attendue, qui viendra
de `10.244.1.156:8080`, le Pod `8fvft` qui a répondu. Vérifie enfin que l'adresse ne
répond à rien d'autre que ce que les règles décrivent, puis mesure la répartition sur
trois cents connexions.

```bash
kubectl -n demo-svc exec client -- ping -c 2 -W 2 10.96.119.80
kubectl -n demo-svc exec client -- sh -c \
  'for i in $(seq 300); do curl -s http://web/hostname; echo; done | sort | uniq -c'
```

- `-c 2` (de `ping`) : envoie deux paquets.
- `-W 2` : attend chaque réponse deux secondes au plus.
- `-c` (de `uniq`) : préfixe chaque ligne distincte par son nombre d'occurrences.

```console
PING 10.96.119.80 (10.96.119.80): 56 data bytes

--- 10.96.119.80 ping statistics ---
2 packets transmitted, 0 packets received, 100% packet loss
command terminated with exit code 1
    108 web-65fdcb68bd-8fvft
     92 web-65fdcb68bd-r7xvb
    100 web-65fdcb68bd-rjzx5
```

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« kube-proxy est un proxy, le trafic des Services passe par lui. » Le nom rappelle un ancien
mode, le proxy en espace utilisateur, qui n'existe plus. Dans les modes actuels, kube-proxy
écrit des règles et le noyau fait tout le travail. L'entrée conntrack relevée plus haut le
montre : la connexion va du Pod client au Pod `web`, sans intermédiaire. Un
kube-proxy arrêté n'interrompt donc pas le trafic existant, il cesse seulement de mettre
les règles à jour.

## Relances probables

- **Pourquoi une ClusterIP ne répond-elle pas au ping ?** En mode iptables, les règles ne
  reconnaissent que le protocole et le port déclarés par le Service. Un paquet ICMP ne
  correspond à aucune règle, et aucune interface ne porte l'adresse.
- **Pourquoi IPVS est-il abandonné alors qu'il était plus rapide ?** Parce que l'API IPVS du
  noyau s'est révélée mal adaptée à celle des Services, et que ce mode n'a jamais couvert
  tous leurs cas limites. Le mode nftables apporte le gain de performance sans ce défaut.
- **Que se passe-t-il entre la création d'un Service et sa disponibilité ?** kube-proxy
  regroupe les changements et ne resynchronise pas plus d'une fois par `minSyncPeriod`,
  une seconde par défaut. Pendant ce délai, les règles d'un nœud sont en retard sur l'API.
- **La répartition par connexion pose-t-elle un problème ?** Oui, pour les connexions
  longues : voir [[svc-grpc-desequilibre]].
- **Et si le control plane tombe ?** Les règles restent en place : voir
  [[arch-panne-control-plane]].

## Sources

- #link https://kubernetes.io/docs/reference/networking/virtual-ips/ — Virtual IPs and Service Proxies : kube-proxy surveille les Services et les EndpointSlices et configure le nœud pour capturer le trafic de la ClusterIP et le rediriger vers un endpoint.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-modes — Virtual IPs and Service Proxies, section « Proxy modes » : les trois modes Linux, `iptables` par défaut, et l'annonce d'un futur défaut `nftables`.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-mode-iptables — Virtual IPs and Service Proxies, section « iptables proxy mode » : une règle par Service puis par endpoint, un Pod choisi au hasard, la traduction de destination sans réécriture de l'adresse du client, et le paramètre `minSyncPeriod`.
- #link https://www.cni.dev/plugins/current/meta/portmap/ — Plugin CNI portmap : le plugin traduit les ports d'hôte en ports de conteneur par ses propres chaînes iptables `CNI-HOSTPORT-DNAT`.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-mode-ipvs — Virtual IPs and Service Proxies, section « IPVS proxy mode » : la dépréciation en v1.35, la désactivation par défaut en v1.40 et le retrait en v1.43, avec leurs raisons.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-mode-nftables — Virtual IPs and Service Proxies, section « nftables proxy mode » : le noyau 5.13 requis, un gain qui ne devient sensible qu'avec des dizaines de milliers de Services, et les différences de comportement avec le mode iptables.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `NFTablesProxyMode`, le mode nftables de kube-proxy, est stable depuis la v1.33.
- #link https://kubernetes.io/blog/2025/02/28/nftables-kube-proxy/ — NFTables mode for kube-proxy : le coût du premier paquet croît avec le nombre de Services en mode iptables, et reste à peu près constant en mode nftables, qui tient en une seule règle et une table de correspondance.
- #link https://kubernetes.io/docs/reference/config-api/kube-proxy-config.v1alpha1/ — kube-proxy Configuration (v1alpha1) : le champ `mode`, `iptables.minSyncPeriod`, et la mention de l'ancien proxy en espace utilisateur, dont le champ `portRange` est désormais inutilisé.
