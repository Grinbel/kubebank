---
id: net-ingress-controleur
titre: "À quoi sert un Ingress, et pourquoi faut-il un ingress controller ?"
niveau: 1
tags: [ingress, ingress-controller, http]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares l'objet de ce qui l'exécute. Un Ingress est une description,
et un cluster neuf ne contient rien qui la lise. La réponse qui l'inquiète est « l'Ingress
est le load balancer de Kubernetes », parce qu'elle confond la règle et le proxy, et qu'elle
laisse croire que créer l'objet suffit.

## Réponse en 30 secondes

Un Ingress est un objet de l'API qui décrit des règles de routage HTTP : tel nom d'hôte et
tel chemin mènent à tel Service. Il sert à exposer plusieurs applications derrière un seul
point d'entrée, plutôt qu'un load balancer par Service. Mais l'objet ne fait rien tout
seul, et Kubernetes ne livre pas le composant qui l'exécute. Il faut installer un ingress
controller : un reverse proxy, accompagné d'un contrôleur qui observe les Ingress dans
l'API et reconfigure le proxy à chaque changement. Sans lui, l'Ingress est accepté et
aucune requête ne passe. J'ajoute que l'API Ingress est gelée : elle reste stable et
maintenue, mais le projet recommande Gateway API pour les nouveaux besoins.

## Comprendre

Dans le laboratoire, deux Pods `web` tournent derrière un Service `web` de type ClusterIP,
donc joignable seulement depuis l'intérieur du cluster. Tu crées un Ingress qui dit : « les
requêtes HTTP pour l'hôte `web.demo.test` vont au Service `web`, port 80 ». L'API server
répond `created`, puis rien ne se passe. La colonne `ADDRESS` de l'Ingress reste vide et
une requête envoyée de ta machine vers le cluster est coupée, parce qu'aucun processus
n'écoute.

C'est le comportement normal. Kubernetes définit le type Ingress, mais aucun des
contrôleurs livrés dans `kube-controller-manager` ne s'en occupe. La documentation le dit
en une phrase : créer seulement la ressource Ingress n'a aucun effet. Ce qui manque
s'appelle un **ingress controller**, et c'est à toi, ou à ton fournisseur de cloud, de
l'installer.

```diagram
type: blocks
caption: L'ingress controller est un Pod qui lit les règles dans l'API et relaie lui-même les requêtes vers les Pods.
nodes:
  - {id: api, label: kube-apiserver, sub: "Ingress, Services, EndpointSlices", at: [2, 1], w: 2}
  - {id: client, label: client HTTP, sub: "Host: web.demo.test", at: [1, 2], style: ext}
  - {id: ctrl, label: Pod Traefik, sub: "contrôleur + reverse proxy", at: [2, 2], style: accent}
  - {id: p1, label: Pod web, sub: "10.244.1.151", at: [3, 2]}
  - {id: p2, label: Pod web, sub: "10.244.2.152", at: [3, 3]}
edges:
  - ctrl -> api: watch
  - client -> ctrl: NodePort 30080
  - ctrl -> p1: HTTP
  - ctrl -> p2: HTTP
```

Un ingress controller réunit deux rôles dans le même logiciel. Le premier est un reverse
proxy, c'est-à-dire un serveur qui reçoit les requêtes HTTP des clients et les relaie vers
les applications. Le second est une boucle de contrôle : elle observe dans l'API les
Ingress, les Services et les EndpointSlices, qui sont les listes d'adresses des Pods
derrière chaque Service, et elle traduit le tout en configuration du proxy. Quand tu
modifies un Ingress ou qu'un Pod est remplacé, la boucle le voit et le proxy est mis à
jour sans que tu interviennes. Dans l'expérience, ce logiciel est Traefik Proxy v3.8.0,
installé dans le namespace `net-system` : c'est un Deployment ordinaire, exposé par un
Service ordinaire.

Ce Service est le vrai point d'entrée. Ici, il est de type NodePort : le port 30080 de
chaque nœud mène au proxy, et le laboratoire publie ce port sur `127.0.0.1:18080` de ta
machine. Chez un fournisseur de cloud, ce serait un Service de type LoadBalancer avec une
adresse publique. L'intérêt de l'Ingress apparaît à ce moment : un seul point d'entrée,
donc un seul load balancer à payer et une seule adresse à déclarer dans le DNS, sert autant
d'applications que tu écris de règles. Le proxy les distingue par l'en-tête `Host` et par
le chemin de chaque requête.

Deux limites sont à connaître dès ce niveau. Un Ingress ne route que du HTTP et du HTTPS :
pour exposer une base de données ou un protocole TCP quelconque, on utilise un Service
NodePort ou LoadBalancer. Et l'API Ingress est gelée. Elle est stable, le projet n'a aucun
plan pour la retirer, mais elle ne recevra plus d'évolution, et la documentation recommande
désormais Gateway API, présentée dans [[net-gateway-api]].

## Vérifie-le toi-même

Crée l'application et son Service, puis l'Ingress, alors qu'aucun contrôleur n'est
installé. Prédis ce que renverra la requête envoyée depuis ta machine.

```bash
kubectl create namespace demo-net
kubectl -n demo-net create deployment web --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-net expose deployment web --port=80 --target-port=8080
kubectl -n demo-net rollout status deployment/web
```

- `-n demo-net` : le namespace de l'application.
- `--replicas=2` : deux Pods, pour voir la répartition.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du Pod visé.

```bash
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: web
spec:
  ingressClassName: net-traefik
  rules:
    - host: web.demo.test
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: web
                port:
                  number: 80
EOF
kubectl -n demo-net get ingress web
kubectl get ingressclass
curl -sS -m 5 -H 'Host: web.demo.test' http://127.0.0.1:18080/hostname
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-sS` : curl n'affiche pas sa barre de progression, mais affiche les erreurs.
- `-m 5` : curl abandonne après cinq secondes.
- `-H 'Host: web.demo.test'` : envoie cet en-tête `Host`, comme si le nom pointait vers le
  cluster dans le DNS.

```console
ingress.networking.k8s.io/web created
NAME   CLASS         HOSTS           ADDRESS   PORTS   AGE
web    net-traefik   web.demo.test             80      0s
No resources found
curl: (56) Recv failure: Connection reset by peer
```

L'Ingress existe, il nomme une classe `net-traefik` que personne n'a créée, et la requête
échoue. Installe maintenant le contrôleur avec Helm, le gestionnaire de paquets de
Kubernetes.

```bash
helm install net-traefik traefik --repo https://traefik.github.io/charts --version 43.0.0 \
  --namespace net-system --create-namespace --skip-crds -f - <<'EOF'
providers:
  kubernetesCRD:
    enabled: false
  kubernetesIngress:
    enabled: true
    ingressClass: net-traefik
ingressClass:
  name: net-traefik
  isDefaultClass: false
gateway:
  enabled: false
gatewayClass:
  enabled: false
service:
  spec:
    type: NodePort
ports:
  web:
    nodePort: 30080
  websecure:
    nodePort: 30443
global:
  checkNewVersion: false
EOF
kubectl -n net-system rollout status deployment/net-traefik --timeout=180s
kubectl -n net-system get pods,service
kubectl get ingressclass
```

- `net-traefik traefik` : le nom donné à l'installation, puis le nom du chart.
- `--repo` : l'adresse du dépôt de charts de Traefik.
- `--version 43.0.0` : la version du chart, qui installe Traefik Proxy v3.8.0.
- `--namespace net-system` : le namespace du contrôleur ; `--create-namespace` : le crée
  s'il n'existe pas.
- `--skip-crds` : n'installe pas les types d'objets propres à Traefik, inutiles ici.
- `-f -` (de `helm`) : lit les réglages sur l'entrée standard. `providers` n'active que la
  lecture des Ingress, et seulement de ceux qui nomment la classe `net-traefik`.
  `ingressClass` crée cette classe sans en faire la classe par défaut. `gateway` et
  `gatewayClass` désactivent la partie Gateway API. `service` et `ports` exposent le proxy
  sur les NodePort 30080 et 30443. `global.checkNewVersion` coupe la recherche de mise à
  jour.
- `--timeout=180s` : laisse trois minutes au téléchargement de l'image.

```console
deployment "net-traefik" successfully rolled out
NAME                               READY   STATUS    RESTARTS   AGE
pod/net-traefik-64f8cb6cdb-vxzkk   1/1     Running   0          19s

NAME                  TYPE       CLUSTER-IP      EXTERNAL-IP   PORT(S)                      AGE
service/net-traefik   NodePort   10.96.167.236   <none>        80:30080/TCP,443:30443/TCP   19s
NAME          CONTROLLER                      PARAMETERS   AGE
net-traefik   traefik.io/ingress-controller   <none>       19s
```

Le contrôleur est un Pod et un Service, rien de plus. Tu n'as pas touché à l'Ingress.
Rejoue la requête quatre fois, puis demande un hôte qu'aucune règle ne connaît.

```bash
for i in 1 2 3 4; do curl -sS -m 5 -H 'Host: web.demo.test' http://127.0.0.1:18080/hostname; echo; done
curl -sS -m 5 -i -H 'Host: autre.demo.test' http://127.0.0.1:18080/hostname
```

- `-i` : affiche aussi la ligne de statut et les en-têtes de la réponse.

```console
web-65fdcb68bd-rkqgv
web-65fdcb68bd-r4ncd
web-65fdcb68bd-rkqgv
web-65fdcb68bd-r4ncd
HTTP/1.1 404 Not Found
Content-Type: text/plain; charset=utf-8
X-Content-Type-Options: nosniff
Date: Fri, 27 Nov 2026 21:28:33 GMT
Content-Length: 19

404 page not found
```

Les deux Pods répondent à tour de rôle, et l'hôte inconnu reçoit un 404 émis par le proxy
lui-même. Regarde enfin ce que le contrôleur a le droit de lire dans l'API.

```bash
kubectl get clusterrole net-traefik-net-system \
  -o jsonpath='{range .rules[*]}{.resources}{" "}{.verbs}{"\n"}{end}'
```

- `-o jsonpath='{range .rules[*]}...{end}'` : pour chaque règle du ClusterRole, affiche les
  ressources puis les verbes autorisés.

```console
["configmaps","nodes","services"] ["get","list","watch"]
["endpointslices"] ["list","watch"]
["pods"] ["get"]
["secrets"] ["get","list","watch"]
["ingressclasses","ingresses"] ["get","list","watch"]
["ingresses/status"] ["update"]
["namespaces"] ["list","watch"]
```

Il observe les Ingress, les Services et les EndpointSlices de tout le cluster, et il lit
les Secrets, où se trouvent les certificats TLS. Garde le contrôleur et le namespace
`demo-net` : les questions suivantes du chapitre les réutilisent. Quand tu auras fini le
chapitre, supprime tout ce qu'il a installé, y compris les types de Gateway API ajoutés
dans [[net-gateway-api]].

```bash
kubectl delete namespace demo-net demo-net-b --ignore-not-found
kubectl delete gatewayclass net-traefik --ignore-not-found
helm uninstall net-traefik -n net-system
kubectl delete namespace net-system
kubectl delete --ignore-not-found -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.0/standard-install.yaml
```

- `--ignore-not-found` : ne signale pas d'erreur si l'objet n'existe plus.
- `-n net-system` : le namespace où `helm` a installé le contrôleur.
- `-f https://...` : supprime les objets décrits à cette adresse, ici les types de Gateway
  API et la politique d'admission installée avec eux.

## Idée reçue

« L'Ingress remplace le Service. » L'Ingress s'appuie sur le Service et ne le remplace pas.
Chaque règle désigne un Service comme destination, et c'est le Service, par son sélecteur
et ses EndpointSlices, qui dit quels Pods sont prêts à recevoir du trafic. L'ingress
controller est lui-même exposé par un Service, de type NodePort ou LoadBalancer. Il y a
donc toujours au moins deux Services sur le trajet : celui qui fait entrer la requête dans
le cluster jusqu'au proxy, et celui de l'application.

## Relances probables

- **Pourquoi ne pas donner un Service LoadBalancer à chaque application ?** Parce que
  chacun crée un load balancer chez le fournisseur, avec son adresse et son coût, et qu'un
  Service ne connaît ni les noms d'hôte ni les chemins. Un Ingress mutualise un seul point
  d'entrée et route au niveau HTTP. Les types de Service sont comparés dans [[svc-types]].
- **Comment un Ingress choisit-il son contrôleur quand il y en a plusieurs ?** Par le champ
  `ingressClassName`, qui désigne un objet IngressClass, lequel nomme le contrôleur. Le
  détail, avec les règles d'hôte et de chemin, est dans [[net-ingress-regles]].
- **Le proxy passe-t-il par l'adresse du Service pour joindre les Pods ?** Dans cette
  installation, non : il lit les EndpointSlices et s'adresse directement aux Pods. Le
  trajet complet est déroulé dans [[net-trajet-requete]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#prerequisites — Ingress, section « Prerequisites » : il faut un ingress controller pour satisfaire un Ingress, et créer seulement la ressource n'a aucun effet.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#what-is-ingress — Ingress, section « What is Ingress? » : un Ingress expose des routes HTTP et HTTPS vers des Services et n'expose pas de ports ou de protocoles arbitraires.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/ — Ingress, note d'en-tête : l'API Ingress est gelée, reste stable sans plan de retrait, et le projet recommande Gateway API.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress-controllers/ — Ingress Controllers : un contrôleur doit tourner dans le cluster pour qu'un Ingress fonctionne, avec la liste des contrôleurs existants.
- #link https://doc.traefik.io/traefik/v3.8/reference/install-configuration/providers/kubernetes/kubernetes-ingress/ — Documentation de Traefik v3.8, « Kubernetes Ingress » : le fournisseur qui fait de Traefik un ingress controller.
- #link https://github.com/traefik/traefik-helm-chart — Dépôt du chart Helm de Traefik : les réglages `providers`, `ingressClass`, `service` et `ports` utilisés pour l'installation.
