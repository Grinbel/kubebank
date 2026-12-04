---
id: svc-grpc-desequilibre
titre: "Trois Pods derrière un Service gRPC, un seul reçoit le trafic : pourquoi, et que fais-tu ?"
niveau: 4
tags: [service, grpc, http2, affinite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury décrit un symptôme de production : des Pods au repos à côté d'un Pod saturé, et un
autoscaler qui ajoute des Pods sans effet. Il attend que tu remontes à la cause, une
répartition par connexion face à un protocole à connexion unique, puis que tu compares
plusieurs remèdes. La réponse qui inquiète est « il faut augmenter le nombre de réplicas ».

## Réponse en 30 secondes

Un Service répartit des connexions, pas des requêtes. Le Pod est tiré au sort une fois, à
l'ouverture de la connexion TCP, puis tous les paquets de cette connexion le suivent. Or
gRPC repose sur HTTP/2, qui fait passer toutes les requêtes d'un client dans une seule
connexion gardée ouverte. Un client gRPC reste donc collé au Pod de son premier tirage, y
compris après une mise à l'échelle. Trois remèdes existent. Le client répartit lui-même,
avec un Service headless et la politique `round_robin` de gRPC. Un proxy qui comprend
HTTP/2, souvent celui d'un service mesh, répartit requête par requête. Ou le serveur borne
la durée de vie des connexions pour forcer un nouveau tirage. L'affinité de session, elle,
répond au besoin inverse.

## Comprendre

Dans le laboratoire, trois Pods `web` sont derrière un Service. Un client envoie trente
requêtes en ouvrant une connexion à chaque fois : les trois Pods en reçoivent 8, 7 et 15.
Le même client envoie ensuite trente requêtes dans une seule connexion gardée ouverte : un
seul Pod reçoit les trente. Puis, pendant qu'une connexion longue est en cours, le
Deployment passe de trois à six Pods : les quarante requêtes de cette connexion arrivent
toutes au même Pod, et les nouveaux Pods n'en voient aucune.

```diagram
type: sequence
caption: Le tirage au sort a lieu une fois, à l'ouverture de la connexion. Les requêtes suivantes ne sont plus réparties, même quand des Pods s'ajoutent.
actors: [client gRPC, Service web, Pod A, Pod B]
steps:
  - "client gRPC -> Service web: ouvre une connexion TCP"
  - "Service web => Pod A: tirage au sort, une seule fois"
  - "client gRPC -> Pod A: requête 1"
  - "client gRPC -> Pod A: requête 2"
  - "== le Deployment passe de 3 à 6 Pods =="
  - "client gRPC -> Pod A: requête 1000"
  - "note Pod B: Pod B ne reçoit rien de ce client"
```

La cause est le niveau auquel le Service travaille. Les règles de kube-proxy choisissent un
Pod pour le premier paquet d'une connexion, et le suivi de connexions du noyau applique ce
choix à tous les paquets suivants. Le Service ne lit pas le contenu : il ne sait pas où
commence une requête HTTP. Il répartit donc bien, à condition que les clients ouvrent
beaucoup de connexions courtes.

HTTP/1.1 remplit à peu près cette condition. Une connexion n'y porte qu'une requête à la
fois, donc un client qui veut du parallélisme en ouvre plusieurs, et elles sont
renouvelées régulièrement. HTTP/2 fait l'inverse par conception : une seule connexion de
longue durée, dans laquelle toutes les requêtes sont multiplexées. gRPC est construit sur
HTTP/2 et hérite de ce comportement. Le déséquilibre touche de la même façon tout client
qui garde ses connexions : un pool de connexions vers une base, une file de messages.

Le défaut s'aggrave avec le temps. Les Pods ajoutés par une mise à l'échelle ne reçoivent
que les connexions ouvertes après leur arrivée. Si les clients sont peu nombreux et ne se
reconnectent jamais, les nouveaux Pods restent vides et le Pod chargé le reste.

| Remède | Où se fait la répartition | Ce que cela coûte |
|---|---|---|
| Service headless et politique `round_robin` du client gRPC | dans le client, appel par appel | chaque client doit être configuré, et suivre les changements du DNS |
| Proxy de niveau 7 ou service mesh | dans un proxy qui comprend HTTP/2 | un composant de plus sur le chemin, à déployer et à exploiter |
| Durée de vie maximale des connexions côté serveur | toujours dans le Service, mais retirée régulièrement | une répartition seulement approchée, et des reconnexions |

Le premier remède s'appuie sur le fait qu'un client gRPC sait répartir lui-même, appel par
appel, entre plusieurs adresses. Sa politique par défaut, `pick_first`, n'en utilise
qu'une. Avec `round_robin` et un Service headless, qui publie les adresses de tous les
Pods, il ouvre une connexion par Pod et alterne. Le deuxième place un proxy entre le
client et les Pods : le proxy ouvre lui-même une connexion vers chaque Pod et distribue
les requêtes. Le troisième est le plus simple : le serveur gRPC ferme chaque connexion
après une durée fixée, le paramètre `MAX_CONNECTION_AGE`, et le client qui se reconnecte
passe par un nouveau tirage.

L'affinité de session traite le besoin opposé, quand un client doit retrouver le même Pod.
Avec `sessionAffinity: ClientIP`, kube-proxy envoie toutes les connexions d'une même
adresse source au même Pod, pendant trois heures par défaut. Le critère est l'adresse IP
vue par le nœud, pas un cookie : des clients cachés derrière une même adresse partagent le
même Pod.

## Vérifie-le toi-même

Crée trois Pods, un Service et un client.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-svc expose deployment web --port=80 --target-port=8080
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
```

- `-n demo-svc` : le namespace de travail.
- `--replicas=3` : trois Pods.
- `--image=...` : l'image de test agnhost, dont la commande `netexec` est un serveur HTTP.
- `--` : sépare les options de `kubectl` de la commande du conteneur.
- `--http-port=8080` : le port d'écoute du serveur.
- `--port=80` : le port du Service.
- `--target-port=8080` : le port des Pods.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.

Envoie trente requêtes avec trente processus `curl`, donc trente connexions.

```bash
kubectl -n demo-svc exec client -- sh -c \
  'for i in $(seq 30); do curl -s -w "\n" http://web/hostname; done | sort | uniq -c'
```

- `-c` (de `sh`) : exécute la chaîne qui suit comme un script.
- `-s` : n'affiche ni progression ni erreur.
- `-w "\n"` : ajoute un retour à la ligne après chaque réponse.
- `-c` (de `uniq`) : préfixe chaque ligne distincte par son nombre d'occurrences.

```console
      8 web-65fdcb68bd-mnxxv
      7 web-65fdcb68bd-ppf7m
     15 web-65fdcb68bd-qkkxz
```

Envoie maintenant trente requêtes avec un seul `curl`. La plage `[1-30]` lui fait
enchaîner trente URL, et il réutilise la même connexion. Prédis la répartition.

```bash
kubectl -n demo-svc exec client -- sh -c \
  'curl -s -w "\n" "http://web/hostname?[1-30]" | sort | uniq -c'
```

```console
     30 web-65fdcb68bd-mnxxv
```

Reproduis la mise à l'échelle sous trafic. Lance en arrière-plan une connexion qui envoie
quarante requêtes à raison de deux par seconde, et double le nombre de Pods pendant
qu'elle tourne.

```bash
kubectl -n demo-svc exec client -- sh -c \
  'curl -s -w "\n" --rate 2/s "http://web/hostname?[1-40]" > /tmp/longue.txt 2>&1 &'
kubectl -n demo-svc scale deployment web --replicas=6
kubectl -n demo-svc rollout status deployment/web
```

- `--rate 2/s` : limite `curl` à deux requêtes par seconde, pour que la connexion dure
  vingt secondes.
- `> /tmp/longue.txt 2>&1 &` : écrit les réponses et les erreurs dans un fichier du Pod et
  lance `curl` en arrière-plan. Sans `2>&1`, `kubectl exec` resterait attaché à la sortie
  d'erreur de `curl` et ne rendrait la main qu'à la fin des quarante requêtes, donc après
  la mise à l'échelle.
- `--replicas=6` : le nouveau nombre de Pods.

Attends une vingtaine de secondes, le temps que la connexion se termine, puis lis le
résultat.

```bash
sleep 20
kubectl -n demo-svc exec client -- sh -c 'sort /tmp/longue.txt | uniq -c'
```

- `sleep 20` : laisse aux quarante requêtes le temps de se terminer.

```console
     40 web-65fdcb68bd-ppf7m
```

Six Pods tournent, et la connexion ouverte avant la mise à l'échelle n'en a utilisé qu'un.
De nouvelles connexions, elles, atteignent les six.

```bash
kubectl -n demo-svc exec client -- sh -c \
  'for i in $(seq 30); do curl -s -w "\n" http://web/hostname; done | sort | uniq -c'
```

```console
      6 web-65fdcb68bd-4hnbz
      3 web-65fdcb68bd-hjbqx
      1 web-65fdcb68bd-mnxxv
     10 web-65fdcb68bd-pldsp
      4 web-65fdcb68bd-ppf7m
      6 web-65fdcb68bd-qkkxz
```

Active enfin l'affinité par adresse cliente, et renvoie trente connexions distinctes.

```bash
kubectl -n demo-svc patch service web -p '{"spec":{"sessionAffinity":"ClientIP"}}'
kubectl -n demo-svc get service web \
  -o jsonpath='{.spec.sessionAffinity} {.spec.sessionAffinityConfig}{"\n"}'
kubectl -n demo-svc exec client -- sh -c \
  'for i in $(seq 30); do curl -s -w "\n" http://web/hostname; done | sort | uniq -c'
```

- `-p '...'` : le fragment JSON à fusionner dans le Service.
- `-o jsonpath='...'` : n'affiche que l'affinité et sa configuration.

```console
service/web patched
ClientIP {"clientIP":{"timeoutSeconds":10800}}
     30 web-65fdcb68bd-pldsp
```

Les trente connexions vont au même Pod, et l'API a rempli la durée par défaut, 10800
secondes.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Un Service répartit les requêtes en round-robin. » Les deux mots sont faux en mode
iptables. Le choix est aléatoire, pas alterné : sur trente connexions, le laboratoire
donne 8, 7 et 15. Et il porte sur des connexions, pas sur des requêtes. L'équilibre n'est
donc qu'une moyenne sur un grand nombre de connexions courtes.

## Relances probables

- **Pourquoi le problème ne se voit-il pas avec un navigateur ou un client HTTP/1.1 ?**
  Parce que ces clients ouvrent plusieurs connexions et les renouvellent, ce qui redonne
  régulièrement la main au tirage au sort.
- **Le Service headless suffit-il ?** Non. Il publie les adresses, mais c'est au client de
  s'en servir et de suivre leurs changements : voir [[svc-headless]].
- **Que devient l'affinité `ClientIP` quand le Pod choisi meurt ?** Le client est envoyé
  vers un autre Pod et perd ce qu'il y avait d'état local. L'affinité est une optimisation,
  pas un endroit où ranger une session.
- **Où a lieu le tirage au sort ?** Dans les règles de kube-proxy : voir
  [[svc-kube-proxy]].

## Ce qui distingue une réponse senior

Une réponse senior commence par mesurer : le nombre de requêtes par Pod et le nombre de
connexions ouvertes par client, avant de choisir un remède. Elle relie ensuite le remède
au nombre de clients. Avec des milliers de clients, la répartition par connexion suffit
statistiquement. Avec quelques clients internes très actifs, elle échoue toujours. Elle
sait que borner la durée de vie des connexions est le correctif le moins coûteux, et qu'un
service mesh ne se justifie pas par ce seul problème, mais qu'il le règle s'il est déjà
là. Elle signale enfin l'effet sur l'autoscaling : un HorizontalPodAutoscaler ajoute des
Pods qui restent vides tant que les clients ne se reconnectent pas, donc la charge moyenne
baisse sur le papier pendant que le Pod saturé le reste.

## Sources

- #link https://kubernetes.io/blog/2018/11/07/grpc-load-balancing-on-kubernetes-without-tears/ — gRPC Load Balancing on Kubernetes without Tears : HTTP/2 multiplexe les requêtes dans une connexion longue, ce qui annule la répartition par connexion ; pourquoi HTTP/1.1 y échappe ; les remèdes par un client qui répartit lui-même, appuyé sur un Service headless, et par un proxy qui comprend HTTP/2.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#proxy-mode-iptables — Virtual IPs and Service Proxies, section « iptables proxy mode » : un backend est choisi au hasard, ou selon l'affinité de session, à la connexion.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#session-affinity — Virtual IPs and Service Proxies, section « Session affinity » : `sessionAffinity: ClientIP` et sa durée par défaut de 10800 secondes.
- #link https://github.com/grpc/grpc/blob/master/doc/load-balancing.md — gRPC, Load Balancing : la répartition dans gRPC se fait par appel, et les politiques `pick_first`, par défaut, et `round_robin`.
- #link https://github.com/grpc/proposal/blob/master/A9-server-side-conn-mgt.md — gRPC, proposition A9 : `MAX_CONNECTION_AGE` ferme les connexions pour aider les load balancers de niveau 4 à répartir équitablement.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#headless-services — Service, section « Headless Services » : un Service headless publie les adresses de chaque Pod, sans répartition par la plateforme.
