---
id: net-gateway-api
titre: "Qu'apporte Gateway API par rapport à Ingress, et que font GatewayClass, Gateway et HTTPRoute ?"
niveau: 3
tags: [gateway-api, httproute, gatewayclass, roles]
verifie: cluster
---

## Ce que l'intervieweur cherche

Gateway API est la direction recommandée par le projet depuis que l'API Ingress est gelée.
Le jury veut savoir si tu as compris l'idée qui la porte, la séparation des rôles entre
ceux qui tiennent le point d'entrée et ceux qui publient une application. La réponse qui
l'inquiète est « c'est un Ingress avec plus de champs ».

## Réponse en 30 secondes

Gateway API découpe en trois objets ce qu'un Ingress mélangeait. La GatewayClass, de portée
cluster, désigne le contrôleur, comme le fait une IngressClass. La Gateway demande un point
d'entrée : elle déclare des listeners, donc des ports, des protocoles et des certificats,
et dit quels namespaces ont le droit de s'y attacher. Les routes, HTTPRoute le plus
souvent, décrivent le routage vers les Services et s'attachent à une Gateway par
`parentRefs`. Ce découpage suit les rôles : le fournisseur d'infrastructure livre la
classe, l'opérateur du cluster tient la Gateway, l'équipe applicative écrit ses routes dans
son namespace, et le RBAC s'applique objet par objet. L'API est aussi plus riche :
réécritures, poids et correspondances d'en-têtes sont dans la spécification, pas dans des
annotations.

## Comprendre

Dans le laboratoire, la Gateway `passerelle` du namespace `demo-net` ouvre un listener
HTTP, et l'HTTPRoute `boutique` y attache trois règles pour l'hôte `gw.demo.test` : `/api`
vers le Service `api`, `/web` vers le Service `web` en retirant ce préfixe, et le reste
vers `site`. Un second namespace, `demo-net-b`, tente d'attacher sa propre route à la même
Gateway. Le schéma montre les objets et qui tient chacun.

```diagram
type: blocks
caption: Chaque objet de Gateway API appartient à un rôle, et une route ne s'attache que si le listener de la Gateway l'accepte.
nodes:
  - {id: gc, label: GatewayClass, sub: "fournisseur : quel contrôleur", at: [1, 1]}
  - {id: gw, label: Gateway, sub: "opérateur : ports, TLS, accès", at: [2, 1], style: accent}
  - {id: rt, label: HTTPRoute boutique, sub: "équipe : hôtes, chemins", at: [3, 1]}
  - {id: svc, label: Services, sub: "site, api, web", at: [4, 1]}
  - {id: rt2, label: HTTPRoute vitrine, sub: "autre namespace", at: [3, 2], style: muted}
edges:
  - gw -> gc: gatewayClassName
  - rt -> gw: parentRefs
  - rt -> svc: backendRefs
  - rt2 --> gw: refusée
```

La **GatewayClass** joue le rôle de l'IngressClass : un objet de portée cluster dont le
champ `controllerName` désigne le contrôleur. La documentation l'attribue au fournisseur
d'infrastructure, celui qui met l'implémentation à disposition. La Gateway est une demande
de point d'entrée, tenue par l'opérateur du cluster. Chaque listener porte un port, un
protocole, éventuellement un nom d'hôte et un certificat, et un champ `allowedRoutes` qui
dit d'où les routes peuvent venir. Par défaut, seules les routes du namespace de la Gateway
sont admises.

L'HTTPRoute appartient à l'équipe applicative. Elle nomme sa Gateway dans `parentRefs`, ses
noms d'hôte, puis des règles faites de correspondances, de filtres et de `backendRefs`.
L'attachement demande l'accord des deux côtés : la route doit désigner la Gateway, et le
listener doit accepter la route. Dans l'expérience, la route `vitrine` de `demo-net-b`
désigne bien `passerelle`, mais son statut affiche `Accepted=False` avec la raison
`NotAllowedByListeners`, et la requête reçoit un 404. Une équipe ne peut donc pas se
brancher sur le point d'entrée d'une autre sans que son propriétaire l'ait prévu.

Trois différences avec Ingress pèsent dans un entretien. La première est ce partage des
responsabilités : avec un Ingress, la même personne écrit le certificat, l'hôte et les
chemins dans un seul objet. La deuxième est l'expressivité. La réécriture de chemin de
l'expérience est un filtre `URLRewrite` de la spécification, là où un Ingress exigerait une
annotation propre au contrôleur. La troisième est le statut : chaque objet rapporte des
conditions lisibles, `Accepted`, `Programmed`, `ResolvedRefs`, avec une raison, alors qu'un
Ingress mal servi ne dit rien.

Gateway API n'est pas livrée avec Kubernetes. Ce sont des CustomResourceDefinitions, des
types d'objets ajoutés au cluster, publiées en deux canaux : standard pour ce qui a
atteint le niveau beta ou stable, expérimental pour le reste. Il faut donc installer les
types, puis un contrôleur qui les met en œuvre. Le laboratoire utilise le canal standard
v1.7.0 et Traefik Proxy v3.8.0. Une implémentation garde ses particularités. Avec Traefik,
un listener sur le port 80 est refusé avec la raison `PortUnavailable`, parce que ce
contrôleur attend le port sur lequel son proxy écoute dans le Pod, le 8000, que son Service
publie ensuite sur le port 80. Ce numéro ne vient pas de la spécification, il vient de la
configuration de ce contrôleur.

## Vérifie-le toi-même

L'expérience réutilise le contrôleur et le Service `web` de [[net-ingress-controleur]],
et les Services `site` et `api` créés dans [[net-ingress-regles]]. Installe d'abord les
types de Gateway API, puis vérifie qu'ils sont servis par l'API.

```bash
kubectl apply --server-side -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.7.0/standard-install.yaml
kubectl api-resources --api-group=gateway.networking.k8s.io
```

- `--server-side` : la fusion est calculée par l'API server et non par `kubectl` ; c'est
  la commande que donne la documentation de Gateway API.
- `-f https://...` : lit les manifestes à cette adresse, ici le canal standard v1.7.0.
- `--api-group=gateway.networking.k8s.io` : ne liste que les ressources de ce groupe d'API.

```console
NAME                 SHORTNAMES   APIVERSION                     NAMESPACED   KIND
backendtlspolicies   btlspolicy   gateway.networking.k8s.io/v1   true         BackendTLSPolicy
gatewayclasses       gc           gateway.networking.k8s.io/v1   false        GatewayClass
gateways             gtw          gateway.networking.k8s.io/v1   true         Gateway
grpcroutes                        gateway.networking.k8s.io/v1   true         GRPCRoute
httproutes                        gateway.networking.k8s.io/v1   true         HTTPRoute
listenersets         lset         gateway.networking.k8s.io/v1   true         ListenerSet
referencegrants      refgrant     gateway.networking.k8s.io/v1   true         ReferenceGrant
tcproutes                         gateway.networking.k8s.io/v1   true         TCPRoute
tlsroutes                         gateway.networking.k8s.io/v1   true         TLSRoute
udproutes                         gateway.networking.k8s.io/v1   true         UDPRoute
```

Seule la GatewayClass est de portée cluster. Active maintenant la lecture de ces objets
dans Traefik, puis crée la classe.

```bash
helm upgrade net-traefik traefik --repo https://traefik.github.io/charts --version 43.0.0 \
  --namespace net-system --reuse-values --skip-crds \
  --set providers.kubernetesGateway.enabled=true \
  --set providers.kubernetesGateway.gatewayClass=net-traefik
kubectl -n net-system rollout status deployment/net-traefik --timeout=180s
kubectl apply -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass
metadata:
  name: net-traefik
spec:
  controllerName: traefik.io/gateway-controller
EOF
kubectl get gatewayclass
```

- `--repo`, `--version 43.0.0` : le dépôt et la version du chart de Traefik.
- `--namespace net-system` : le namespace du contrôleur.
- `--reuse-values` : garde les réglages précédents ; `--skip-crds` : n'installe pas les
  types propres à Traefik.
- `--set providers.kubernetesGateway.enabled=true` : active la prise en charge de Gateway
  API ; `--set providers.kubernetesGateway.gatewayClass=net-traefik` : ne traite que cette
  classe.
- `--timeout=180s` : laisse trois minutes au remplacement du Pod.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```console
deployment "net-traefik" successfully rolled out
gatewayclass.gateway.networking.k8s.io/net-traefik created
NAME          CONTROLLER                      ACCEPTED   AGE
net-traefik   traefik.io/gateway-controller   True       4s
```

Demande une Gateway avec un listener HTTP sur le port 80, et lis ce qu'en dit son statut.

```bash
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: passerelle
spec:
  gatewayClassName: net-traefik
  listeners:
    - name: http
      protocol: HTTP
      port: 80
EOF
kubectl -n demo-net get gateway passerelle
kubectl -n demo-net get gateway passerelle \
  -o jsonpath='{range .status.listeners[*].conditions[*]}{.type}={.status} {.reason}: {.message}{"\n"}{end}'
```

- `-n demo-net` : le namespace de la Gateway.
- `-o jsonpath='{range ...}...{end}'` : pour chaque condition de chaque listener, affiche
  son type, son état, sa raison et son message.

```console
gateway.gateway.networking.k8s.io/passerelle created
NAME         CLASS         ADDRESS   PROGRAMMED   AGE
passerelle   net-traefik             False        3s
Accepted=False PortUnavailable: Cannot find entryPoint for Gateway: no matching entryPoint for port 80 and protocol "HTTP"
```

La demande est refusée, et le statut dit pourquoi. Corrige le port, puis attache la route.

```bash
kubectl -n demo-net patch gateway passerelle --type=json \
  -p '[{"op":"replace","path":"/spec/listeners/0/port","value":8000}]'
kubectl -n demo-net get gateway passerelle
```

- `--type=json` : `-p` contient une liste d'opérations JSON Patch, ici le remplacement du
  port du premier listener.

```console
gateway.gateway.networking.k8s.io/passerelle patched
NAME         CLASS         ADDRESS   PROGRAMMED   AGE
passerelle   net-traefik             True         6s
```

```bash
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: boutique
spec:
  parentRefs:
    - name: passerelle
  hostnames:
    - gw.demo.test
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /api
      backendRefs:
        - name: api
          port: 80
    - matches:
        - path:
            type: PathPrefix
            value: /web
      filters:
        - type: URLRewrite
          urlRewrite:
            path:
              type: ReplacePrefixMatch
              replacePrefixMatch: /
      backendRefs:
        - name: web
          port: 80
    - backendRefs:
        - name: site
          port: 80
EOF
sleep 3
kubectl -n demo-net get httproute boutique \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
for chemin in / /api/v1 /apixyz /web/hostname; do
  printf '%-14s ' "$chemin"
  curl -s -m 5 -H 'Host: gw.demo.test' "http://127.0.0.1:18080$chemin"; echo
done
```

- `sleep 3` : attend trois secondes, le temps que Traefik charge la route. Le statut de la
  route est écrit avant que le proxy l'applique, et une requête trop rapide reçoit un 404.
- `printf '%-14s '` : affiche le chemin demandé, complété à quatorze caractères.
- `-s` : curl n'affiche pas sa barre de progression ; `-m 5` : il abandonne après cinq
  secondes.
- `-H 'Host: gw.demo.test'` : envoie cet en-tête `Host`.

```console
httproute.gateway.networking.k8s.io/boutique created
Accepted=True Accepted
ResolvedRefs=True ResolvedRefs
/              site-6f7d6976c5-hsrft
/api/v1        api-54848cf7d-fmknr
/apixyz        site-6f7d6976c5-hsrft
/web/hostname  web-65fdcb68bd-r4ncd
```

La dernière ligne prouve la réécriture : le Service `web` ne connaît que le chemin
`/hostname`, et c'est bien lui qui a répondu à `/web/hostname`. Joue enfin le rôle d'une
autre équipe, qui tente de s'attacher à cette Gateway depuis son namespace.

```bash
kubectl create namespace demo-net-b
kubectl -n demo-net-b create deployment vitrine \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost serve-hostname --port=8080
kubectl -n demo-net-b expose deployment vitrine --port=80 --target-port=8080
kubectl -n demo-net-b rollout status deployment/vitrine
kubectl apply -n demo-net-b -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: vitrine
spec:
  parentRefs:
    - name: passerelle
      namespace: demo-net
  hostnames:
    - vitrine.demo.test
  rules:
    - backendRefs:
        - name: vitrine
          port: 80
EOF
kubectl -n demo-net-b get httproute vitrine \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
curl -s -m 5 -o /dev/null -w '%{http_code}\n' -H 'Host: vitrine.demo.test' http://127.0.0.1:18080/
```

- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `serve-hostname`
  répond à toute requête par le nom du Pod.
- `--` : ce qui suit est la commande du conteneur ; `--port=8080` : son port d'écoute.
- `--port=80` (de `expose`) : le port du Service ; `--target-port=8080` : le port du Pod.
- `-o /dev/null` : jette le corps de la réponse ; `-w '%{http_code}\n'` : affiche le code
  HTTP.

```console
httproute.gateway.networking.k8s.io/vitrine created
Accepted=False NotAllowedByListeners
ResolvedRefs=True ResolvedRefs
404
```

Garde ces objets : [[net-gateway-avance]] ouvre la Gateway à ce second namespace.

## Idée reçue

« Gateway API remplace l'ingress controller. » Gateway API est une spécification, pas un
logiciel. Il faut toujours un contrôleur et un proxy pour la mettre en œuvre, et beaucoup
d'ingress controllers servent les deux API : dans ce laboratoire, le même Pod Traefik sert
l'Ingress `boutique` et l'HTTPRoute `boutique`. Ce qui change est le contrat entre toi et
ce contrôleur, plus riche, mieux réparti et vérifié par des tests de conformité.

## Relances probables

- **Ingress va-t-il disparaître ?** Non. La documentation indique que l'API Ingress est
  gelée, donc sans évolution, mais stable et sans plan de retrait. Ce qui a été retiré est
  un contrôleur, ce que détaille [[net-retrait-ingress-nginx]].
- **Comment une Gateway accepte-t-elle des routes d'un autre namespace ?** Par le champ
  `allowedRoutes.namespaces.from` de son listener, qui vaut `Same` par défaut et peut
  valoir `All` ou `Selector`. L'expérience est dans [[net-gateway-avance]].
- **Où se configure le TLS ?** Sur le listener de la Gateway, donc chez l'opérateur, et
  non dans la route. Les modes de terminaison sont comparés dans [[net-tls-terminaison]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/gateway/#design-principles — Gateway API, section « Design principles » : les trois rôles, et les fonctions de routage qui n'existaient dans Ingress que par annotations.
- #link https://gateway-api.sigs.k8s.io/docs/concepts/api-overview/#resource-model — Gateway API, « API Overview » : GatewayClass, Gateway et Routes, et le rôle de chacun.
- #link https://gateway-api.sigs.k8s.io/docs/concepts/api-overview/#restricting-route-attachment — Gateway API, section « Restricting Route Attachment » : `allowedRoutes.namespaces.from` vaut `Same` par défaut, et peut valoir `All` ou `Selector`.
- #link https://gateway-api.sigs.k8s.io/docs/concepts/security/#write-permissions-for-simple-3-tier-model — Gateway API, « Security » : quel rôle écrit quel objet.
- #link https://gateway-api.sigs.k8s.io/guides/getting-started/introduction/#install-standard-channel — Gateway API, « Getting started » : l'installation des CRD du canal standard avec `kubectl apply --server-side`.
- #link https://gateway-api.sigs.k8s.io/docs/implementations/list/#traefik-proxy — Gateway API, « Implementations » : Traefik Proxy figure parmi les implémentations conformes.
- #link https://doc.traefik.io/traefik/v3.8/reference/install-configuration/providers/kubernetes/kubernetes-gateway/ — Documentation de Traefik v3.8, « Kubernetes Gateway » : cette version met en œuvre le canal standard v1.7.0 de Gateway API.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/ — Ingress, note d'en-tête : l'API Ingress est gelée, sans plan de retrait.
