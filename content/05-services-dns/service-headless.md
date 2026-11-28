---
id: svc-headless
titre: "À quoi sert un Service headless ?"
niveau: 2
tags: [service, dns, statefulset, headless]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'un Service headless retire, et pas seulement comment on
l'écrit. La réponse qui inquiète est « c'est un Service sans IP, pour les StatefulSets »,
sans expliquer que la répartition de charge disparaît et que le client parle directement
aux Pods.

## Réponse en 30 secondes

Un Service headless est un Service dont le champ `clusterIP` vaut `None`. Il n'a pas
d'adresse virtuelle, donc kube-proxy ne programme rien pour lui et la plateforme ne
répartit aucune connexion. À la place, le DNS du cluster répond au nom du Service par la
liste des adresses des Pods prêts, et le client choisit lui-même celle qu'il contacte. Il
sert dans deux cas. Le premier est le StatefulSet : chaque Pod y reçoit un nom DNS
individuel et stable, comme `db-0.db`, ce qui permet de viser un réplica précis, par
exemple le primaire d'une base. Le second est le client qui veut connaître tous les
backends pour répartir lui-même sa charge, comme un client gRPC.

## Comprendre

Dans le laboratoire, un StatefulSet `db` de trois Pods est placé derrière un Service `db`
déclaré avec `clusterIP: None`. La colonne `CLUSTER-IP` de `kubectl get service` affiche
`None`, et la résolution du nom ne renvoie pas une adresse de Service mais trois adresses
de Pods : `10.244.2.103`, `10.244.3.43` et `10.244.1.103`.

Avec un Service ordinaire, le DNS donne une adresse virtuelle, et kube-proxy redirige
chaque connexion vers un Pod. Avec un Service headless, cet étage disparaît.

```diagram
type: sequence
caption: Avec un Service headless, le DNS donne les adresses des Pods et le client se connecte directement à l'un d'eux. Aucune règle de kube-proxy n'est sur le chemin.
actors: [client, CoreDNS, Pod db-1]
steps:
  - "client -> CoreDNS: A db.demo-svc.svc.cluster.local ?"
  - "CoreDNS --> client: 10.244.2.103, 10.244.3.43, 10.244.1.103"
  - "note client: choisit lui-même une adresse"
  - "client => Pod db-1: TCP vers 10.244.3.43:8080"
```

Trois conséquences en découlent. La première est qu'il n'y a plus de répartition de charge
par la plateforme. Le client reçoit une liste et en fait ce qu'il veut : rien ne
l'empêche de prendre la première adresse et de la garder. La deuxième est qu'il n'y a plus
de traduction de port. Le client se connecte à l'adresse du Pod, donc au port où le
conteneur écoute réellement. Dans le laboratoire, le Service déclare `port: 80` et
`targetPort: 8080`, et `curl http://db` est refusé alors que `curl http://db:8080` répond.
La troisième est que le client dépend du cache DNS : une adresse retenue trop longtemps
désigne un Pod qui n'existe plus.

Le Service headless garde pourtant son sélecteur. Le control plane crée bien un
EndpointSlice, et c'est à partir de lui que CoreDNS construit ses réponses. Un Pod qui
n'est pas prêt n'apparaît donc pas dans la réponse DNS, sauf si le Service porte
`publishNotReadyAddresses: true`.

Le StatefulSet est l'usage principal. Son champ `serviceName` désigne un Service headless,
et chaque Pod reçoit alors un nom de la forme `pod.service.namespace.svc.cluster.local`,
ici `db-1.db.demo-svc.svc.cluster.local`. Ce nom est stable. Quand `db-1` est supprimé, le
StatefulSet recrée un Pod du même nom, son adresse passe de `10.244.3.43` à `10.244.3.45`,
et le nom désigne la nouvelle adresse. Une base de données répliquée a besoin de cela :
les réplicas doivent se retrouver entre eux un par un, et les clients doivent pouvoir
écrire sur le primaire et pas sur un Pod tiré au hasard.

Le second usage est la découverte par le client. Un client gRPC ou un pilote de base de
données qui gère son propre équilibrage a besoin de toutes les adresses, pas d'une adresse
virtuelle qui les cache.

## Vérifie-le toi-même

Crée le Service headless et son StatefulSet.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: db
spec:
  clusterIP: None
  selector:
    app: db
  ports:
    - name: http
      port: 80
      targetPort: 8080
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 3
  selector:
    matchLabels:
      app: db
  template:
    metadata:
      labels:
        app: db
    spec:
      containers:
        - name: db
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: ["netexec", "--http-port=8080"]
EOF
kubectl -n demo-svc rollout status statefulset/db
kubectl -n demo-svc get service db
kubectl -n demo-svc get pods -o wide
```

- `-n demo-svc` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--http-port=8080` : le port d'écoute du serveur agnhost, qui joue ici le rôle de la base.
- `-o wide` : ajoute l'adresse IP et le nœud.

```console
NAME   TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)   AGE
db     ClusterIP   None         <none>        80/TCP    4s
NAME   READY   STATUS    RESTARTS   AGE   IP             NODE
db-0   1/1     Running   0          6s    10.244.1.103   kubebank-worker2
db-1   1/1     Running   0          6s    10.244.3.43    kubebank-worker3
db-2   1/1     Running   0          5s    10.244.2.103   kubebank-worker
```

Lance un client et interroge le DNS : le nom du Service, le nom d'un Pod, puis
l'enregistrement SRV du port nommé `http`.

```bash
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
kubectl -n demo-svc exec client -- dig +short db.demo-svc.svc.cluster.local
kubectl -n demo-svc exec client -- dig +short db-1.db.demo-svc.svc.cluster.local
kubectl -n demo-svc exec client -- dig +short SRV _http._tcp.db.demo-svc.svc.cluster.local
```

- `--image=...` : l'image du client, qui contient `dig` et `curl`.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `+short` : n'affiche que la valeur de la réponse.

```console
10.244.2.103
10.244.3.43
10.244.1.103
10.244.3.43
0 33 8080 db-0.db.demo-svc.svc.cluster.local.
0 33 8080 db-1.db.demo-svc.svc.cluster.local.
0 33 8080 db-2.db.demo-svc.svc.cluster.local.
```

Les trois premières lignes sont la réponse au nom du Service, la quatrième au nom de
`db-1`. Les lignes SRV donnent un nom par Pod et le port `8080`, celui du conteneur.
Prédis maintenant le résultat de ces deux appels, sachant que le Service déclare le port 80.

```bash
kubectl -n demo-svc exec client -- curl -sS -m 5 http://db/hostname
kubectl -n demo-svc exec client -- curl -sS -m 5 http://db:8080/hostname; echo
```

- `-sS` : silencieux, mais affiche les erreurs.
- `-m 5` : abandonne après cinq secondes.

```console
curl: (7) Failed to connect to db port 80 after 0 ms: Could not connect to server
command terminated with exit code 7
db-0
```

Le port 80 est refusé parce que personne ne traduit plus `80` en `8080`. Vérifie que
kube-proxy n'a posé aucune règle pour ce Service sur un nœud.

```bash
docker exec kubebank-worker sh -c 'iptables-save | grep -c demo-svc/db'
```

- `-c` (de `sh`) : exécute la chaîne qui suit dans le nœud.
- `-c` (de `grep`) : compte les lignes qui contiennent le motif au lieu de les afficher.

```console
0
```

Supprime enfin `db-1`, attends son remplaçant et redemande son nom.

```bash
kubectl -n demo-svc delete pod db-1
kubectl -n demo-svc rollout status statefulset/db
kubectl -n demo-svc exec client -- dig +short db-1.db.demo-svc.svc.cluster.local
```

```console
10.244.3.45
```

Le nom est resté le même et désigne la nouvelle adresse du Pod.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Un Service headless répartit quand même la charge, par le DNS. » Le DNS renvoie toutes
les adresses et s'arrête là. Rien n'oblige le client à en changer d'une requête à l'autre :
il peut garder la première, mettre la réponse en cache, ou réutiliser une connexion
ouverte. La répartition devient la responsabilité du client, et un client qui ne s'en
occupe pas charge un seul Pod.

## Relances probables

- **Pourquoi un StatefulSet a-t-il besoin d'un Service headless ?** Parce que c'est ce
  Service, nommé par `serviceName`, qui donne un domaine DNS aux Pods. Sans lui, les Pods
  ont un nom stable dans l'API mais aucun nom individuel dans le DNS. Le stockage propre à
  chaque Pod est traité dans [[sto-statefulset-pvc]].
- **Le nom d'un Pod est-il résolvable dès sa création ?** Seulement quand le Pod est prêt.
  Une recherche faite trop tôt peut en outre laisser une réponse négative en cache
  pendant quelques secondes.
- **Peut-on avoir à la fois un nom par Pod et une adresse stable répartie ?** Oui, avec
  deux Services sur le même sélecteur : un headless pour l'identité, un ClusterIP ordinaire
  pour les clients qui veulent n'importe quel réplica.
- **Quel rapport avec la répartition de charge gRPC ?** Voir [[svc-grpc-desequilibre]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/service/#headless-services — Service, section « Headless Services » : pas de cluster IP, kube-proxy ne traite pas ces Services, aucune répartition par la plateforme, les adresses des Pods sont publiées par le DNS.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#services — DNS for Services and Pods, section « Services » : un Service headless se résout vers l'ensemble des adresses de ses Pods, et ses enregistrements SRV donnent un nom par Pod.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-hostname-and-subdomain-field — DNS for Services and Pods, section « Pod's hostname and subdomain fields » : un Pod doit être prêt pour avoir son enregistrement, sauf avec `publishNotReadyAddresses`.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#stable-network-id — StatefulSets, section « Stable Network ID » : le nom `pod.service.namespace.svc.cluster.local`, le rôle de `serviceName`, et le cache négatif du DNS.
