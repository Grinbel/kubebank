---
id: svc-traffic-policy
titre: "`externalTrafficPolicy` : `Cluster` ou `Local` ? Et que devient l'adresse IP du client ?"
niveau: 3
tags: [service, nodeport, loadbalancer, snat]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question arrive souvent sous la forme « mes logs montrent l'adresse d'un nœud à la
place de celle du client, pourquoi ? ». Le jury attend la cause, une traduction d'adresse
source, puis l'arbitrage que le réglage `Local` impose. La réponse qui inquiète connaît le
réglage et ignore ce qu'il coûte.

## Réponse en 30 secondes

Avec `externalTrafficPolicy: Cluster`, la valeur par défaut, n'importe quel nœud accepte
une connexion externe et la transmet à un Pod du Service, où qu'il soit. Pour que la
réponse repasse par lui, le nœud remplace l'adresse source par la sienne : le Pod ne voit
jamais le client. Avec `Local`, un nœud ne transmet qu'à ses propres Pods. Il n'a plus
besoin de réécrire la source, donc l'adresse du client est conservée et un saut réseau
disparaît. En échange, un nœud sans Pod du Service jette le trafic. Le load balancer doit
l'écarter, grâce à un port de contrôle de santé ouvert par kube-proxy, et la charge se
répartit par nœud, et non plus par Pod. `internalTrafficPolicy: Local` applique la même
règle stricte au trafic venu des Pods.

## Comprendre

Dans le laboratoire, un seul Pod `web` tourne sur le nœud `kubebank-worker2`, derrière un
Service qui ouvre le port 30082 sur chaque nœud. Le client est une machine extérieure aux
workers, d'adresse `172.20.0.2`. Il appelle le chemin `/clientip` du serveur, qui renvoie
l'adresse source vue par le Pod.

| Politique | Nœud visé | Adresse vue par le Pod |
|---|---|---|
| `Cluster` | `kubebank-worker2`, qui héberge le Pod | `10.244.1.1`, une adresse du nœud |
| `Cluster` | `kubebank-worker3`, sans Pod | `172.20.0.4`, l'adresse de ce nœud |
| `Local` | `kubebank-worker2` | `172.20.0.2`, le vrai client |
| `Local` | `kubebank-worker3` | aucune réponse, délai dépassé |

```diagram
type: blocks
caption: Avec Cluster, tout nœud accepte la connexion et la relaie en réécrivant la source. Avec Local, seul le nœud qui héberge un Pod l'accepte, et la source est conservée.
nodes:
  - {id: c, label: client externe, sub: "172.20.0.2", at: [1, 2], style: ext}
  - {id: n3, label: kubebank-worker3, sub: "aucun Pod web", at: [2, 1]}
  - {id: n2, label: kubebank-worker2, sub: "héberge le Pod web", at: [2, 3]}
  - {id: pod, label: Pod web, sub: "10.244.1.213", at: [3, 3], style: accent}
edges:
  - c -> n3: Cluster
  - n3 -> pod: source devenue 172.20.0.4
  - c => n2: Local
  - n2 => pod: source restée 172.20.0.2
```

Avec `Cluster`, le nœud qui reçoit la connexion choisit un Pod parmi tous ceux du Service.
Ce Pod peut être ailleurs. Le nœud traduit alors la destination vers le Pod, et la réponse
doit revenir par lui pour que la traduction soit défaite. Il s'en assure en remplaçant
aussi l'adresse source par la sienne. Cette traduction de source, abrégée en SNAT, est ce
qui efface l'adresse du client. Le laboratoire montre qu'en mode iptables elle a lieu même
quand le Pod est sur le nœud visé.

Avec `Local`, le nœud ne considère que les Pods qu'il héberge. Le paquet ne quitte pas le
nœud, la réponse repasse forcément par lui, et la source n'a plus besoin d'être réécrite.
Le client apparaît avec sa vraie adresse, ce qui compte pour les journaux d'accès, les
listes d'adresses autorisées et la limitation de débit par client.

Ce réglage a deux coûts. Le premier est qu'un nœud sans Pod du Service jette les paquets :
kube-proxy y pose une règle `DROP`. Un load balancer qui enverrait du trafic à tous les
nœuds en perdrait une partie. Pour un Service de type LoadBalancer en politique `Local`,
Kubernetes alloue donc un port supplémentaire, `healthCheckNodePort`. kube-proxy y répond
`200` sur un nœud qui héberge au moins un Pod prêt du Service, et `503` sur les autres. Le
load balancer interroge ce port et retire les nœuds qui échouent.

Le second coût est la répartition. Le load balancer partage le trafic entre les nœuds
retenus, sans connaître le nombre de Pods de chacun. Un nœud avec un Pod reçoit autant
qu'un nœud avec trois, donc ce Pod reçoit trois fois plus que les autres. On corrige cela
en répartissant les Pods régulièrement sur les nœuds.

Le champ `internalTrafficPolicy` est le pendant pour le trafic interne, celui d'un Pod
vers la ClusterIP. Avec `Local`, un Pod ne joint que les Pods du Service situés sur son
propre nœud, et le trafic est jeté s'il n'y en a pas. Il sert pour un agent déployé sur
chaque nœud, comme un collecteur de logs, quand parler à l'agent d'un autre nœud n'a pas de
sens. Le trafic interne n'a pas de problème d'adresse source : un Pod qui passe par une
ClusterIP garde la sienne.

## Vérifie-le toi-même

Crée un Pod `web` fixé sur `kubebank-worker2` et un Service de type LoadBalancer.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 1
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      nodeSelector:
        kubernetes.io/hostname: kubebank-worker2
      containers:
        - name: web
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  type: LoadBalancer
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
      nodePort: 30082
EOF
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc get service web \
  -o jsonpath='{.spec.externalTrafficPolicy} {.spec.internalTrafficPolicy}{"\n"}'
```

- `-n demo-svc` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--http-port=8080` : le port d'écoute du serveur agnhost.
- `-o jsonpath='...'` : n'affiche que les deux politiques de trafic du Service.

```console
Cluster Cluster
```

Les deux politiques valent `Cluster` par défaut. Appelle le port de nœud depuis le
conteneur du control plane, qui joue le client externe, d'abord sur le nœud qui héberge le
Pod, puis sur un nœud qui ne l'héberge pas. Prédis l'adresse que le Pod verra.

```bash
docker exec kubebank-control-plane curl -s http://kubebank-worker2:30082/clientip; echo
docker exec kubebank-control-plane curl -s http://kubebank-worker3:30082/clientip; echo
```

- `-s` : n'affiche ni progression ni erreur.

```console
10.244.1.1:22040
172.20.0.4:38224
```

Aucune des deux adresses n'est celle du client. Passe la politique externe à `Local`, lis
le port de contrôle de santé qui vient d'être alloué, et recommence.

```bash
kubectl -n demo-svc patch service web -p '{"spec":{"externalTrafficPolicy":"Local"}}'
kubectl -n demo-svc get service web -o jsonpath='{.spec.healthCheckNodePort}{"\n"}'
docker exec kubebank-control-plane curl -s http://kubebank-worker2:30082/clientip; echo
docker exec kubebank-control-plane curl -sS -m 3 http://kubebank-worker3:30082/clientip; echo
```

- `-p '...'` : le fragment JSON à fusionner dans le Service.
- `-sS` : silencieux, mais affiche les erreurs.
- `-m 3` : abandonne après trois secondes.

```console
service/web patched
32435
172.20.0.2:40730
curl: (28) Connection timed out after 3001 milliseconds
```

Le Pod voit maintenant `172.20.0.2`, l'adresse du client, et le nœud sans Pod ne répond
plus. Interroge le port de contrôle de santé sur les deux nœuds, avec ton numéro de port.

```bash
docker exec kubebank-control-plane curl -s -w ' [HTTP %{http_code}]\n' http://kubebank-worker2:32435/healthz
docker exec kubebank-control-plane curl -s -w ' [HTTP %{http_code}]\n' http://kubebank-worker3:32435/healthz
```

- `-w ' [HTTP %{http_code}]\n'` : ajoute le code HTTP de la réponse après son contenu.

```console
{
	"service": {
		"namespace": "demo-svc",
		"name": "web"
	},
	"localEndpoints": 1,
	"serviceProxyHealthy": true
} [HTTP 200]
{
	"service": {
		"namespace": "demo-svc",
		"name": "web"
	},
	"localEndpoints": 0,
	"serviceProxyHealthy": true
} [HTTP 503]
```

C'est ce `503` qu'un load balancer lit pour écarter `kubebank-worker3`. Passe au trafic
interne. Place un client sur chacun des deux nœuds et vérifie que, par défaut, le client
du nœud sans Pod joint le Service en gardant son adresse.

```bash
kubectl -n demo-svc run client-2 --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeName":"kubebank-worker2"}}' --command -- /agnhost pause
kubectl -n demo-svc run client-3 --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeName":"kubebank-worker3"}}' --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client-2 pod/client-3
kubectl -n demo-svc get pods -o wide
kubectl -n demo-svc exec client-3 -- curl -sS -m 3 http://web/clientip; echo
```

- `--image=...` : l'image des Pods clients.
- `--overrides='{"spec":{"nodeName":"..."}}'` : fixe le nœud du Pod.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que les deux Pods soient prêts.
- `-o wide` : ajoute l'adresse IP et le nœud.

```console
NAME                  READY   STATUS    RESTARTS   AGE   IP             NODE
client-2              1/1     Running   0          7s    10.244.1.214   kubebank-worker2
client-3              1/1     Running   0          5s    10.244.3.116   kubebank-worker3
web-5bdbdbcf8-mlgt9   1/1     Running   0          49s   10.244.1.213   kubebank-worker2
10.244.3.116:55360
```

Restreins maintenant le trafic interne au nœud, et rappelle depuis les deux clients.

```bash
kubectl -n demo-svc patch service web -p '{"spec":{"internalTrafficPolicy":"Local"}}'
kubectl -n demo-svc exec client-2 -- curl -sS -m 3 http://web/clientip; echo
kubectl -n demo-svc exec client-3 -- curl -sS -m 3 http://web/clientip; echo
```

```console
service/web patched
10.244.1.214:56708
curl: (28) Connection timed out after 3003 milliseconds
command terminated with exit code 28
```

Le client du même nœud passe, l'autre est jeté. Les règles de `kubebank-worker3` le
disent en toutes lettres.

```bash
docker exec kubebank-worker3 sh -c 'iptables-save | grep "demo-svc/web" | grep -i -E "internal|no local"'
```

- `-c` (de `sh`) : exécute la chaîne qui suit dans le nœud.
- `-i` : ignore la casse.
- `-E` : active les expressions régulières étendues, pour l'alternative `|`.

```console
-A KUBE-EXTERNAL-SERVICES -p tcp -m comment --comment "demo-svc/web has no local endpoints" -m addrtype --dst-type LOCAL -m tcp --dport 30082 -j DROP
-A KUBE-SERVICES -d 10.96.242.173/32 -p tcp -m comment --comment "demo-svc/web has no local endpoints" -m tcp --dport 80 -j DROP
```

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« `externalTrafficPolicy: Local` rend le Service plus sûr en limitant le trafic. » Le
réglage ne filtre rien : il change l'endroit où la connexion aboutit et conserve l'adresse
source. Tout client qui atteint un nœud hébergeant un Pod passe comme avant. Le contrôle
d'accès relève d'une NetworkPolicy ou du pare-feu du load balancer, qui deviennent
d'ailleurs utilisables par adresse cliente une fois la source conservée.

## Relances probables

- **Que se passe-t-il pendant une mise à jour progressive en politique `Local` ?** Un nœud
  peut passer brièvement à zéro Pod prêt alors que le load balancer ne l'a pas encore
  écarté. kube-proxy envoie alors le trafic aux Pods locaux en cours d'arrêt, s'il ne
  reste qu'eux, pour ne pas perdre de connexions.
- **Et si le load balancer termine lui-même la connexion ?** Alors le Pod voit l'adresse
  du load balancer, quelle que soit la politique. L'adresse du client doit être transmise
  autrement, par l'en-tête HTTP `Forwarded` ou `X-Forwarded-For`, ou par le protocole PROXY.
- **`internalTrafficPolicy: Local` est-elle une préférence ?** Non, c'est une règle
  stricte : sans Pod local, le trafic est jeté. Pour préférer la proximité sans perdre le
  repli, voir [[svc-traffic-distribution]].
- **D'où vient la traduction d'adresse ?** Des règles de kube-proxy : voir
  [[svc-kube-proxy]].

## Sources

- #link https://kubernetes.io/docs/tutorials/services/source-ip/ — Using Source IP : le trafic NodePort et LoadBalancer subit une traduction de source par défaut, `externalTrafficPolicy: Local` la supprime et jette les paquets sur un nœud sans endpoint, et le rôle de `healthCheckNodePort`.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#traffic-policies — Virtual IPs and Service Proxies, section « Traffic policies » : les valeurs `Cluster` et `Local` des deux politiques, et le trafic jeté en l'absence d'endpoint local.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#traffic-to-terminating-endpoints — Virtual IPs and Service Proxies, section « Traffic to terminating endpoints » : en politique `Local`, le trafic va aux endpoints en cours d'arrêt si ce sont les seuls du nœud.
- #link https://kubernetes.io/docs/tasks/access-application-cluster/create-external-load-balancer/#caveats-and-limitations-when-preserving-source-ips — Create an External Load Balancer, section « Caveats and limitations when preserving source IPs » : le load balancer ignore le nombre de Pods par nœud, donc la charge n'est plus égale entre Pods.
- #link https://kubernetes.io/docs/tutorials/services/source-ip/#cross-platform-support — Using Source IP, section « Cross-platform support » : un load balancer qui termine la connexion doit transmettre l'adresse du client par `Forwarded`, `X-Forwarded-For` ou le protocole PROXY.
- #link https://kubernetes.io/docs/concepts/services-networking/service-traffic-policy/ — Service Internal Traffic Policy : `internalTrafficPolicy: Local` limite le trafic interne aux endpoints du nœud d'origine, et un nœud sans endpoint se comporte comme si le Service n'en avait aucun.
