---
id: svc-ports
titre: "port, targetPort, nodePort, containerPort : qui est qui ?"
niveau: 2
tags: [service, ports, nodeport]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question paraît scolaire, mais elle révèle qui a déjà débogué un « connection refused »
derrière un Service pourtant bien peuplé. Le jury attend que tu places chaque port sur une
machine précise, et que tu connaisses l'intérêt d'un port nommé. La réponse qui inquiète
confond `port` et `targetPort`.

## Réponse en 30 secondes

Chaque port appartient à une adresse différente. `port` est le port du Service, celui que
les clients du cluster utilisent sur la ClusterIP. `targetPort` est le port du Pod vers
lequel le Service redirige, donc celui où l'application écoute réellement ; s'il est omis,
il vaut `port`. `nodePort` est le port ouvert sur chaque nœud pour un Service de type
NodePort ou LoadBalancer, pris par défaut entre 30000 et 32767. `containerPort`, dans le
Pod, est une déclaration : elle documente le port et permet de lui donner un nom, mais elle
n'ouvre et ne ferme rien. Ce nom sert au Service : avec `targetPort: http`, le numéro est
lu dans chaque Pod, et l'application peut changer de port sans qu'on touche au Service.

## Comprendre

Dans le laboratoire, le Service `web` s'affiche ainsi :

```console
NAME   TYPE       CLUSTER-IP     EXTERNAL-IP   PORT(S)        AGE
web    NodePort   10.96.91.223   <none>        80:30081/TCP   4s
```

La colonne `PORT(S)` montre deux des trois ports, `80:30081`, et tait le troisième. Les
trois se rangent en posant une seule question : sur quelle adresse ce port est-il ouvert ?

```diagram
type: blocks
caption: Trois ports, trois adresses. Le Service traduit son port, ou celui du nœud, vers le port où l'application écoute dans le Pod.
nodes:
  - {id: ext, label: client externe, at: [1, 1], style: ext}
  - {id: node, label: nœud, sub: "172.20.0.3:30081", at: [2, 1]}
  - {id: pod, label: Pod web, sub: "10.244.1.138:8080", at: [3, 1], style: accent}
  - {id: cli, label: Pod client, at: [1, 2], style: ext}
  - {id: svc, label: Service web, sub: "10.96.91.223:80", at: [2, 2]}
edges:
  - ext -> node: nodePort
  - cli -> svc: port
  - node -> pod: targetPort
  - svc -> pod: targetPort
```

Le champ `port` vit sur la ClusterIP. Il est libre : deux Services peuvent tous deux
écouter sur 80, puisque chacun a sa propre adresse. Le champ `targetPort` vit sur l'adresse
du Pod, et il doit correspondre au port où le processus écoute. Le Service traduit l'un
vers l'autre, ce qui permet d'exposer sur 80 une application qui écoute sur 8080 sans
privilège. Le champ `nodePort` vit sur l'adresse de chaque nœud. Il est le seul à être une
ressource partagée par tout le cluster : un numéro ne peut servir qu'à un seul Service.

Le champ `containerPort` du Pod n'entre pas dans ce trajet. Il est informatif : un port
non déclaré reste joignable si le processus y écoute, et un port déclaré où rien n'écoute
reste fermé. Sa vraie utilité est de porter un nom. Dans le laboratoire, le conteneur
déclare un port nommé `http` qui vaut 8080, et le Service écrit `targetPort: http`. Le
contrôleur d'EndpointSlices lit alors le numéro dans chaque Pod, pas dans le Service.

Cette indirection sert lors d'un changement de port. La version suivante de l'application
écoute sur 9090 et déclare `http` à 9090. Pendant le déploiement, les anciens Pods sont
inscrits avec 8080 et les nouveaux avec 9090, chacun avec le bon numéro, et le Service
n'est jamais modifié. Avec un `targetPort` numérique, il aurait fallu changer le Service
au même instant que les Pods, et une partie du trafic aurait été refusée entre les deux.

Un `targetPort` faux produit une panne trompeuse. L'EndpointSlice est peuplé, les Pods
sont prêts, le nom se résout, et pourtant chaque connexion est refusée : le Service
redirige vers un port où personne n'écoute. Quand les EndpointSlices sont pleins et que la
connexion échoue, le premier réflexe est de comparer leur colonne `PORTS` au port réel de
l'application.

## Vérifie-le toi-même

Crée un Deployment dont le conteneur déclare un port nommé, et un Service NodePort qui le
vise par son nom.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: ["netexec", "--http-port=8080"]
          ports:
            - name: http
              containerPort: 8080
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  type: NodePort
  selector:
    app: web
  ports:
    - name: http
      port: 80
      targetPort: http
      nodePort: 30081
EOF
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc get endpointslices
kubectl -n demo-svc get pods -o wide
```

- `-n demo-svc` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--http-port=8080` : le port d'écoute du serveur agnhost.
- `-o wide` : ajoute l'adresse IP et le nœud.

```console
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                  AGE
web-526kn   IPv4          8080    10.244.3.58,10.244.1.138   6s
NAME                   READY   STATUS    RESTARTS   AGE   IP             NODE
web-5455fd856b-55rt8   1/1     Running   0          8s    10.244.1.138   kubebank-worker2
web-5455fd856b-drnd5   1/1     Running   0          8s    10.244.3.58    kubebank-worker3
```

L'EndpointSlice a résolu le nom `http` en `8080`. Atteins maintenant le même serveur par
les trois ports : celui du Service, celui du nœud, puis celui du Pod, avec l'adresse d'un
de tes Pods et celle de ton nœud `kubebank-worker`, que donne la colonne `INTERNAL-IP` de
`kubectl get node kubebank-worker -o wide`.

```bash
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
kubectl -n demo-svc exec client -- curl -s http://web:80/hostname; echo
docker exec kubebank-worker curl -s http://172.20.0.3:30081/hostname; echo
kubectl -n demo-svc exec client -- curl -s http://10.244.1.138:8080/hostname; echo
```

- `--image=...` : l'image du Pod client.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `-s` : n'affiche ni progression ni erreur.

```console
web-5455fd856b-55rt8
web-5455fd856b-55rt8
web-5455fd856b-55rt8
```

Dans ce relevé, le nœud `kubebank-worker` a répondu sur 30081 alors qu'il n'héberge aucun
Pod `web` : la colonne `NODE` ne cite que les deux autres workers. Un port de nœud est
ouvert sur tous les nœuds, où que soient les Pods. Essaie maintenant de réserver le même
port de nœud pour un second Service.

```bash
kubectl -n demo-svc create service nodeport autre --tcp=80:8080 --node-port=30081
```

- `--tcp=80:8080` : le port du Service, puis le port visé dans les Pods.
- `--node-port=30081` : le port de nœud demandé.

```console
error: failed to create NodePort service: Service "autre" is invalid: spec.ports[0].nodePort: Invalid value: 30081: provided port is already allocated
```

Fais maintenant écouter l'application sur 9090, sans toucher au Service. Prédis ce que
devient la colonne `PORTS` de l'EndpointSlice, et si `http://web:80` répond encore.

```bash
kubectl -n demo-svc patch deployment web --type=json -p '[
  {"op":"replace","path":"/spec/template/spec/containers/0/args/1","value":"--http-port=9090"},
  {"op":"replace","path":"/spec/template/spec/containers/0/ports/0/containerPort","value":9090}]'
kubectl -n demo-svc rollout status deployment/web
```

- `--type=json` : le correctif est une liste d'opérations JSON Patch, chacune avec un
  chemin et une valeur.
- `-p '[...]'` : les deux opérations, qui remplacent l'argument du serveur et le numéro du
  port nommé `http`.

Attends cinq secondes avant de lire le résultat. Juste après le déploiement, le dernier
ancien Pod figure encore dans un second EndpointSlice, avec le port 8080, et dans les
règles des nœuds : une connexion qui tomberait sur lui resterait sans réponse.

```bash
sleep 5
kubectl -n demo-svc get endpointslices
kubectl -n demo-svc exec client -- curl -s http://web:80/hostname; echo
```

- `sleep 5` : laisse partir le dernier ancien Pod et sa ligne de l'EndpointSlice.

```console
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                   AGE
web-pkqs6   IPv4          9090    10.244.1.141,10.244.2.143   4s
web-79d8b67bb-hbk5d
```

Le Service n'a pas changé et il répond toujours. Remplace enfin le nom par un numéro qui
est devenu faux.

```bash
kubectl -n demo-svc patch service web --type=json \
  -p '[{"op":"replace","path":"/spec/ports/0/targetPort","value":8080}]'
kubectl -n demo-svc get endpointslices
kubectl -n demo-svc exec client -- curl -sS -m 5 http://web:80/hostname
```

- `-sS` : silencieux, mais affiche les erreurs.
- `-m 5` : abandonne après cinq secondes.

```console
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                   AGE
web-pkqs6   IPv4          8080    10.244.2.143,10.244.1.141   10s
curl: (7) Failed to connect to web port 80 after 0 ms: Could not connect to server
command terminated with exit code 7
```

L'EndpointSlice contient deux adresses prêtes, et la connexion est refusée : il vise 8080
alors que les Pods écoutent sur 9090.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Il faut déclarer `containerPort` pour que le port soit ouvert. » Le champ ne configure
rien dans le réseau du Pod. Un Deployment créé sans aucune déclaration de port se place
derrière un Service et répond, tant que le processus écoute sur une adresse joignable.
Retirer un `containerPort` ne protège donc rien : pour fermer un port, il faut une
NetworkPolicy.

## Relances probables

- **Que vaut `targetPort` si on ne l'écrit pas ?** La valeur de `port`. C'est une source
  d'erreur classique quand le Service écoute sur 80 et l'application sur 8080.
- **Pourquoi un Service à plusieurs ports doit-il les nommer ?** Parce que le nom est ce
  qui distingue les ports dans les EndpointSlices et dans le DNS. L'API refuse un Service à
  plusieurs ports sans noms uniques.
- **Peut-on choisir son `nodePort` sans risque de collision ?** La plage est divisée en
  deux : l'allocation automatique pioche d'abord dans la partie haute, et la partie basse,
  de 30000 à 30085 par défaut, est laissée aux numéros choisis à la main.
- **Le port du Service a-t-il un sens pour un Service headless ?** Non, il n'y a plus de
  traduction : voir [[svc-headless]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/service/#field-spec-ports — Service, section « Port definitions » : un `targetPort` peut désigner un port nommé du Pod, ce qui permet de changer le numéro dans une nouvelle version sans casser les clients.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/service-v1/#ServicePort — API Service, « ServicePort » : la définition de `port`, `targetPort`, qui vaut `port` s'il est omis, et `nodePort`, dont la création échoue si le numéro est déjà pris.
- #link https://kubernetes.io/docs/reference/kubernetes-api/core/pod-v1/#Container — API Pod, « Container », champ `ports` : ne pas déclarer un port n'empêche pas qu'il soit exposé.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#multi-port-services — Service, section « Multi-port Services » : tous les ports d'un Service à plusieurs ports doivent être nommés.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#avoid-nodeport-collisions — Service, section « Reserve Nodeport ranges to avoid collisions » : la bande statique 30000-30085 et la bande dynamique 30086-32767.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/ — Network Policies : c'est une NetworkPolicy, et pas la déclaration des ports, qui restreint le trafic entrant vers un Pod.
