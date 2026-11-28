---
id: svc-pourquoi
titre: "Qu'est-ce qu'un Service, et pourquoi en faut-il un ?"
niveau: 1
tags: [service, clusterip, decouverte]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu pars du problème avant de citer la solution : un Pod est éphémère
et son adresse change. La réponse qui inquiète est « un Service, c'est un load balancer »,
sans un mot sur l'adresse stable, le sélecteur de labels et le nom DNS.

## Réponse en 30 secondes

Un Service donne une adresse stable et un nom DNS à un groupe de Pods interchangeables. Il
en faut un parce qu'un Pod est éphémère : chaque Pod reçoit sa propre adresse IP, et cette
adresse disparaît avec lui lors d'un déploiement, d'une panne de nœud ou d'une mise à
l'échelle. Le Service ne désigne pas ses Pods par leurs adresses mais par un sélecteur de
labels. Le control plane tient à jour la liste des Pods qui portent ces labels, et
kube-proxy, sur chaque nœud, répartit entre ceux qui sont prêts les connexions adressées
au Service. Le client ne connaît qu'un nom, par exemple `web`, qui reste valable quels que soient le
nombre de Pods derrière et leur durée de vie.

## Comprendre

Dans le laboratoire, un Deployment `web` fait tourner trois Pods, d'adresses `10.244.2.22`,
`10.244.3.17` et `10.244.1.17`. Tu supprimes le premier. Le Deployment le remplace en deux
secondes, mais le remplaçant s'appelle autrement et répond sur `10.244.2.23`. Un client qui
aurait noté l'ancienne adresse parle désormais dans le vide. Ce n'est pas un accident : un
Pod n'est jamais réparé, il est remplacé, et chaque remplaçant reçoit une adresse neuve.

Le Service répond à ce problème en ajoutant un étage fixe devant des Pods qui bougent.

```diagram
type: blocks
caption: Le client ne connaît que le nom et l'adresse du Service. Les Pods derrière peuvent être remplacés sans qu'il le sache.
nodes:
  - {id: client, label: Pod client, sub: "curl http://web", at: [1, 2], style: ext}
  - {id: svc, label: Service web, sub: "10.96.126.166:80", at: [2, 2], style: accent}
  - {id: p1, label: Pod web, sub: "10.244.2.23:8080", at: [3, 1]}
  - {id: p2, label: Pod web, sub: "10.244.3.17:8080", at: [3, 2]}
  - {id: p3, label: Pod web, sub: "10.244.1.17:8080", at: [3, 3]}
groups:
  - {label: "sélecteur app=web", from: [3, 1], to: [3, 3]}
edges:
  - client => svc: adresse stable
  - svc -> p1
  - svc -> p2
  - svc -> p3
```

Un Service est un objet de l'API, comme un Pod ou un ConfigMap. À sa création, l'API
server lui attribue une adresse dans une plage réservée aux Services, ici `10.96.126.166`
dans `10.96.0.0/16`. Cette adresse s'appelle la ClusterIP. Elle ne change plus tant que le
Service existe, et le DNS du cluster publie aussitôt un nom qui pointe vers elle : `web`
pour les Pods du même namespace.

Le Service ne contient aucune liste d'adresses de Pods. Il porte un sélecteur, c'est-à-dire
une condition sur les labels, ici `app=web`. Un contrôleur du control plane cherche en
permanence les Pods qui portent ces labels, et il range leurs adresses dans des objets
appelés EndpointSlices, chacune avec son état, prête ou non. Quand un Pod est remplacé,
c'est cette liste qui change, pas le Service.

Sur chaque nœud, le composant kube-proxy lit les Services et leurs EndpointSlices, puis il
programme le noyau Linux pour que toute connexion vers `10.96.126.166:80` soit redirigée
vers l'un des Pods prêts de la liste, choisi au hasard. Le Service fait donc trois choses
à la fois : il donne une identité stable, il sélectionne ses Pods par leurs labels, et il
répartit les connexions entre eux.

La conséquence pratique est le découplage. L'équipe du frontend écrit `http://web` une fois
pour toutes dans sa configuration. L'équipe du backend peut ensuite déployer une nouvelle
version, passer de trois à trente Pods ou perdre un nœud, sans prévenir personne.

## Vérifie-le toi-même

Crée trois Pods derrière un Deployment, et relève leurs adresses.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc get pods -o wide
```

- `-n demo-svc` : travaille dans le namespace `demo-svc`.
- `--replicas=3` : trois Pods identiques.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; sa commande `netexec`
  lance un petit serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `-o wide` : ajoute les colonnes de l'adresse IP et du nœud.

```console
NAME                   READY   STATUS    RESTARTS   AGE   IP            NODE
web-65fdcb68bd-9nw5d   1/1     Running   0          5s    10.244.2.22   kubebank-worker
web-65fdcb68bd-q4pt9   1/1     Running   0          5s    10.244.3.17   kubebank-worker3
web-65fdcb68bd-s8prr   1/1     Running   0          5s    10.244.1.17   kubebank-worker2
```

Supprime un Pod, en remplaçant le nom par l'un des tiens. Avant de relire la liste, prédis
ce que deviennent son nom et son adresse.

```bash
kubectl -n demo-svc delete pod web-65fdcb68bd-9nw5d
kubectl -n demo-svc get pods -o wide
```

```console
NAME                   READY   STATUS    RESTARTS   AGE   IP            NODE
web-65fdcb68bd-nv7mh   1/1     Running   0          2s    10.244.2.23   kubebank-worker
web-65fdcb68bd-q4pt9   1/1     Running   0          9s    10.244.3.17   kubebank-worker3
web-65fdcb68bd-s8prr   1/1     Running   0          9s    10.244.1.17   kubebank-worker2
```

Le Pod `9nw5d` et l'adresse `10.244.2.22` ont disparu ensemble. Place maintenant un Service
devant le Deployment.

```bash
kubectl -n demo-svc expose deployment web --port=80 --target-port=8080
kubectl -n demo-svc get service web
```

- `--port=80` : le port sur lequel le Service écoute.
- `--target-port=8080` : le port des Pods vers lequel il redirige.

```console
NAME   TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
web    ClusterIP   10.96.126.166   <none>        80/TCP    2s
```

Lance un Pod client et appelle six fois le Service par son nom. Le chemin `/hostname` du
serveur renvoie le nom du Pod qui a répondu.

```bash
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
kubectl -n demo-svc exec client -- sh -c \
  'for i in 1 2 3 4 5 6; do curl -s http://web/hostname; echo; done'
```

- `--command` : ce qui suit `--` remplace la commande de l'image, ici par `pause`, qui ne
  fait qu'attendre.
- `--for=condition=Ready` : rend la main quand le Pod est prêt.
- `-c` (de `sh`) : exécute la chaîne qui suit comme un script.
- `-s` (de `curl`) : n'affiche ni barre de progression ni message d'erreur.

```console
web-65fdcb68bd-s8prr
web-65fdcb68bd-nv7mh
web-65fdcb68bd-nv7mh
web-65fdcb68bd-s8prr
web-65fdcb68bd-nv7mh
web-65fdcb68bd-s8prr
```

Les réponses viennent de plusieurs Pods, et le tirage est aléatoire : sur six essais, le
troisième Pod n'est pas sorti. Remplace maintenant tous les Pods d'un coup, et attends que
les remplaçants soient prêts.

```bash
kubectl -n demo-svc delete pods -l app=web
kubectl -n demo-svc rollout status deployment/web
```

- `-l app=web` : vise les Pods qui portent le label `app=web`, celui que
  `kubectl create deployment` a posé.

Laisse deux ou trois secondes au kube-proxy des nœuds pour inscrire les nouveaux Pods dans
ses règles : un appel lancé trop tôt reviendrait vide. Relis ensuite l'adresse du Service
et rappelle-le.

```bash
sleep 3
kubectl -n demo-svc get service web
kubectl -n demo-svc exec client -- sh -c \
  'for i in 1 2 3 4 5 6; do curl -s http://web/hostname; echo; done'
```

- `sleep 3` : laisse ces trois secondes à kube-proxy avant les appels.

```console
NAME   TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
web    ClusterIP   10.96.126.166   <none>        80/TCP    16s
web-65fdcb68bd-zv4sz
web-65fdcb68bd-nmvhj
web-65fdcb68bd-nmvhj
web-65fdcb68bd-zv4sz
web-65fdcb68bd-gzkqr
web-65fdcb68bd-gzkqr
```

Aucun des trois Pods du premier appel n'existe encore, et le client n'a rien changé : même
nom, même ClusterIP, des réponses.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Un Service est un load balancer qui tourne quelque part dans le cluster. » Aucun processus
ne porte le Service et aucune machine ne possède son adresse. Le Service est une ligne dans
l'API, et la répartition est faite par des règles du noyau, sur le nœud même où se trouve
le client. Il n'y a donc ni goulot d'étranglement central, ni composant « Service » à
redémarrer quand le trafic ne passe pas : on regarde la liste des Pods sélectionnés, puis
les règles du nœud.

## Relances probables

- **Comment le client apprend-il l'adresse du Service ?** Par le DNS du cluster, qui publie
  un nom pour chaque Service : voir [[svc-dns-noms]]. Le kubelet injecte aussi des variables
  d'environnement comme `WEB_SERVICE_HOST` dans les Pods créés après le Service, un
  mécanisme plus ancien qui dépend de l'ordre de création.
- **Que se passe-t-il si aucun Pod ne correspond au sélecteur ?** Le Service existe, garde
  son adresse et son nom, mais sa liste de Pods est vide et les connexions sont refusées.
  C'est le premier contrôle d'un diagnostic : voir [[svc-endpointslice]].
- **La répartition se fait-elle par requête ?** Non, par connexion. Un client qui garde une
  connexion ouverte parle toujours au même Pod, ce qui déséquilibre la charge avec HTTP/2
  et gRPC : voir [[svc-grpc-desequilibre]].
- **Qui applique concrètement la redirection ?** kube-proxy, par des règles dans le noyau de
  chaque nœud : voir [[svc-kube-proxy]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/service/ — Service : les Pods sont éphémères et chacun a sa propre adresse IP, le Service expose un groupe de Pods derrière une adresse stable.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service — Service, section « Defining a Service » : le Service reçoit une cluster IP, et un contrôleur cherche en continu les Pods qui correspondent au sélecteur pour mettre à jour les EndpointSlices.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#discovering-services — Service, section « Discovering services » : les deux modes de découverte, variables d'environnement et DNS, et la contrainte d'ordre des variables.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/ — Virtual IPs and Service Proxies : kube-proxy surveille les Services et les EndpointSlices et configure chaque nœud pour rediriger le trafic de la ClusterIP vers un endpoint.
