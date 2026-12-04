---
id: net-tls-terminaison
titre: "Où se termine le TLS d'une requête entrante : terminaison, passthrough ou re-chiffrement ?"
niveau: 3
tags: [tls, gateway-api, cert-manager, sni]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais où le trafic circule en clair dans ton cluster, et qui
détient les clés privées. Il attend les trois modes, ce que chacun fait perdre au proxy,
et la façon dont les certificats sont renouvelés. La réponse qui l'inquiète est « on a du
HTTPS, donc c'est chiffré de bout en bout ».

## Réponse en 30 secondes

Trois modes existent au point d'entrée. En terminaison, le proxy détient le certificat,
déchiffre, route au niveau HTTP et parle en clair aux Pods : c'est le cas d'un Ingress. En
passthrough, le proxy ne déchiffre rien, il lit seulement le nom demandé dans l'extension
SNI et relaie le flux chiffré jusqu'au Pod, qui détient le certificat. Il ne peut donc
router que sur ce nom. En re-chiffrement, le proxy termine le TLS du client, puis ouvre une
seconde connexion TLS vers le Pod en vérifiant son certificat : on garde le routage HTTP
sans trafic en clair sur le réseau des Pods. Les certificats eux-mêmes se gèrent avec
cert-manager, qui les émet dans des Secrets et les renouvelle avant expiration.

## Comprendre

Dans le laboratoire, la Gateway `passerelle` porte deux listeners sur le même port : un
listener HTTPS pour `*.tls.demo.test`, qui présente un certificat de sujet `passerelle`,
et un listener TLS en mode passthrough pour `direct.demo.test`. Derrière, le Service `site`
parle HTTP en clair, et le Service `coffre` ne parle que TLS, avec son propre certificat de
sujet `coffre`. Trois noms d'hôte montrent les trois modes.

```diagram
type: sequence
caption: Les trois modes diffèrent par l'endroit où le TLS du client est déchiffré, donc par celui qui détient la clé.
actors: [client, Gateway, Pod]
steps:
  - == terminaison ==
  - client => Gateway: TLS, certificat de la Gateway
  - Gateway -> Pod: HTTP en clair
  - == passthrough ==
  - note Gateway: lit le SNI, ne déchiffre pas
  - client => Pod: TLS, certificat du Pod
  - == re-chiffrement ==
  - client => Gateway: TLS, certificat de la Gateway
  - Gateway => Pod: second TLS, certificat du Pod vérifié
```

En **terminaison**, la clé privée est dans un Secret que le contrôleur lit. Le proxy
déchiffre, donc il voit la requête HTTP : il peut router sur le chemin et les en-têtes,
réécrire, journaliser. Le prix est le dernier tronçon, étape 2 du schéma, qui circule en
clair sur le réseau des Pods. Avec Gateway API, c'est un listener de protocole `HTTPS`,
dont le mode vaut `Terminate` par défaut, avec des `certificateRefs`. Le certificat est
chez l'opérateur de la Gateway, et les routes des équipes n'y touchent pas.

En passthrough, le proxy ne possède aucune clé. Au début de l'échange TLS, le client
annonce en clair le nom qu'il veut joindre, dans l'extension SNI, le Server Name
Indication. Le proxy lit ce nom, choisit une destination et relaie les octets chiffrés tels
quels. Dans l'expérience, le client qui demande `direct.demo.test` reçoit le certificat de
sujet `coffre`, celui du Pod, et non celui de la Gateway. La contrepartie est que le proxy
ne voit pas le HTTP. La route est une TLSRoute, qui ne connaît que des noms d'hôte, et
chaque application doit gérer son certificat.

Le re-chiffrement combine les deux. Le client voit le certificat de la Gateway, qui
déchiffre et route en HTTP, puis la Gateway ouvre une connexion TLS vers le Pod. Ce second
tronçon se décrit avec une BackendTLSPolicy attachée au Service : elle donne le nom que la
Gateway annonce et vérifie, et l'autorité de certification à laquelle elle fait confiance.
Dans l'expérience, sans cette politique, la Gateway parle HTTP à un Pod qui attend du TLS
et le client reçoit « Client sent an HTTP request to an HTTPS server ». Avec la politique,
la requête aboutit. Avec un nom volontairement faux, la Gateway refuse le certificat du
Pod et renvoie un 500 : le second tronçon est chiffré et authentifié.

Reste la vie des certificats. Le laboratoire utilise des certificats autosignés fabriqués
à la main, ce qui ne tient pas en production. L'outil habituel est cert-manager, un
contrôleur qui ajoute des types d'objets : un Issuer ou un ClusterIssuer décrit une
autorité, par exemple Let's Encrypt ou une autorité interne, et un Certificate décrit le
certificat voulu. cert-manager génère la clé, obtient la signature, range le tout dans un
Secret de type TLS, puis renouvelle par défaut aux deux tiers de la durée de validité. Une
annotation posée sur un Ingress ou sur une Gateway suffit à lui faire créer le Certificate
correspondant. Le proxy, lui, ne fait que relire le Secret quand il change.

## Vérifie-le toi-même

L'expérience réutilise la Gateway `passerelle` et sa route `boutique`, créées dans
[[net-gateway-api]], ainsi que les applications `web` et `site` des questions précédentes.
Le contrôleur Traefik qui sert la Gateway est celui qu'installe
[[net-ingress-controleur]] ; l'expérience n'a besoin de rien d'autre. Fabrique deux
certificats autosignés, l'un pour la Gateway et l'autre pour l'application `coffre`, et
range-les dans des Secrets.

```bash
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout passerelle.key -out passerelle.crt \
  -subj '/CN=passerelle' -addext 'subjectAltName=DNS:*.tls.demo.test'
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout coffre.key -out coffre.crt \
  -subj '/CN=coffre' -addext 'subjectAltName=DNS:coffre.demo-net.svc,DNS:direct.demo.test'
kubectl -n demo-net create secret tls passerelle-tls --cert=passerelle.crt --key=passerelle.key
kubectl -n demo-net create secret tls coffre-tls --cert=coffre.crt --key=coffre.key
```

- `req -x509` : produit directement un certificat autosigné.
- `-newkey rsa:2048` : crée une clé RSA de 2048 bits ; `-nodes` : ne la chiffre pas.
- `-days 30` : le certificat vaut trente jours.
- `-keyout`, `-out` : les fichiers de la clé et du certificat.
- `-subj '/CN=...'` : le sujet, qui servira à reconnaître chaque certificat.
- `-addext 'subjectAltName=...'` : les noms d'hôte pour lesquels le certificat est valide.
- `-n demo-net` : le namespace de l'expérience.
- `--cert`, `--key` : les fichiers placés dans le Secret sous `tls.crt` et `tls.key`.

```console
secret/passerelle-tls created
secret/coffre-tls created
```

Déploie `coffre`, un serveur qui ne parle que TLS avec son propre certificat, et vérifie
qu'il refuse le HTTP en clair.

```bash
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: coffre
spec:
  selector:
    matchLabels:
      app: coffre
  template:
    metadata:
      labels:
        app: coffre
    spec:
      containers:
        - name: agnhost
          image: registry.k8s.io/e2e-test-images/agnhost:2.53
          args:
            - netexec
            - --http-port=8443
            - --tls-cert-file=/tls/tls.crt
            - --tls-private-key-file=/tls/tls.key
          volumeMounts:
            - name: tls
              mountPath: /tls
              readOnly: true
      volumes:
        - name: tls
          secret:
            secretName: coffre-tls
---
apiVersion: v1
kind: Service
metadata:
  name: coffre
spec:
  selector:
    app: coffre
  ports:
    - port: 443
      targetPort: 8443
EOF
kubectl -n demo-net rollout status deployment/coffre
sleep 3
kubectl -n demo-net exec deploy/web -- curl -s -m 5 http://coffre:443/hostname
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--http-port=8443` : le port d'écoute du serveur `netexec`.
- `--tls-cert-file`, `--tls-private-key-file` : font passer ce serveur en HTTPS avec le
  certificat et la clé montés depuis le Secret.
- `sleep 3` : attend trois secondes, le temps que le nouveau Service soit joignable. Tu
  retrouveras cette attente après chaque modification, pour laisser au proxy le temps de
  l'appliquer : sans elle, la commande suivante peut voir l'ancien état.
- `deploy/web` : exécute la commande dans un Pod du Deployment `web`.
- `-s` : curl n'affiche pas sa barre de progression ; `-m 5` : il abandonne après cinq
  secondes.

```console
deployment "coffre" successfully rolled out
Client sent an HTTP request to an HTTPS server.
```

Ajoute à la Gateway un listener HTTPS et un listener TLS en passthrough, puis une route
par mode. Le manifeste reprend le listener `http` tel que [[net-gateway-api]] l'a laissé.
Si tu as déjà joué [[net-gateway-avance]], il referme ce listener aux routes des autres
namespaces : rejoue ensuite la première commande de [[net-gateway-avance]].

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
      port: 8000
    - name: https
      protocol: HTTPS
      port: 8443
      hostname: "*.tls.demo.test"
      tls:
        mode: Terminate
        certificateRefs:
          - name: passerelle-tls
    - name: direct
      protocol: TLS
      port: 8443
      hostname: direct.demo.test
      tls:
        mode: Passthrough
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: clair
spec:
  parentRefs:
    - name: passerelle
      sectionName: https
  hostnames:
    - clair.tls.demo.test
  rules:
    - backendRefs:
        - name: site
          port: 80
---
apiVersion: gateway.networking.k8s.io/v1
kind: TLSRoute
metadata:
  name: direct
spec:
  parentRefs:
    - name: passerelle
      sectionName: direct
  hostnames:
    - direct.demo.test
  rules:
    - backendRefs:
        - name: coffre
          port: 443
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: rechiffre
spec:
  parentRefs:
    - name: passerelle
      sectionName: https
  hostnames:
    - rechiffre.tls.demo.test
  rules:
    - backendRefs:
        - name: coffre
          port: 443
EOF
kubectl -n demo-net get gateway passerelle \
  -o jsonpath='{range .status.listeners[*]}{.name} routes={.attachedRoutes}{range .conditions[*]} {.type}={.status}{end}{"\n"}{end}'
```

- `-o jsonpath='{range ...}...{end}'` : pour chaque listener, affiche son nom, le nombre de
  routes attachées et l'état de ses conditions.

```console
gateway.gateway.networking.k8s.io/passerelle configured
httproute.gateway.networking.k8s.io/clair created
tlsroute.gateway.networking.k8s.io/direct created
httproute.gateway.networking.k8s.io/rechiffre created
http routes=1 Accepted=True ResolvedRefs=True Programmed=True
https routes=2 Accepted=True ResolvedRefs=True Programmed=True
direct routes=1 Accepted=True ResolvedRefs=True Programmed=True
```

Le port 8443 est celui sur lequel le proxy écoute dans son Pod, publié sur le port 18443 de
ta machine. La fonction `sujet` affiche le sujet du certificat présenté pour un nom donné.
Commence par la terminaison, et prédis le sujet affiché.

```bash
sujet() {
  openssl s_client -connect 127.0.0.1:18443 -servername "$1" </dev/null 2>/dev/null \
    | openssl x509 -noout -subject
}
sujet clair.tls.demo.test
curl -s -m 5 --cacert passerelle.crt --resolve clair.tls.demo.test:18443:127.0.0.1 \
  https://clair.tls.demo.test:18443/hostname; echo
```

- `s_client -connect` : ouvre une connexion TLS vers cette adresse ; `-servername` : le
  nom annoncé dans le SNI.
- `x509 -noout -subject` : n'affiche que le sujet du certificat reçu.
- `--cacert passerelle.crt` : seule autorité acceptée pour vérifier le serveur.
- `--resolve nom:18443:127.0.0.1` : fait pointer ce nom vers le laboratoire sans toucher au
  DNS.

```console
subject=CN = passerelle
site-6f7d6976c5-t6gbp
```

Le client a vu le certificat de la Gateway, et un Pod qui ne parle que HTTP a répondu.
Passe au passthrough : même port, autre nom.

```bash
sujet direct.demo.test
curl -s -m 5 --cacert coffre.crt --resolve direct.demo.test:18443:127.0.0.1 \
  https://direct.demo.test:18443/hostname; echo
```

```console
subject=CN = coffre
coffre-68dc45fdd4-9wcqc
```

Le certificat est celui du Pod : la Gateway n'a rien déchiffré. Essaie enfin la route
`rechiffre`, qui envoie vers `coffre` après une terminaison à la Gateway.

```bash
sujet rechiffre.tls.demo.test
curl -s -m 5 --cacert passerelle.crt --resolve rechiffre.tls.demo.test:18443:127.0.0.1 \
  https://rechiffre.tls.demo.test:18443/hostname; echo
```

```console
subject=CN = passerelle
Client sent an HTTP request to an HTTPS server.
```

La Gateway a terminé le TLS, puis a parlé en clair à un Pod qui attend du TLS. Décris le
second tronçon avec une BackendTLSPolicy, et rejoue la requête.

```bash
kubectl -n demo-net create configmap coffre-ca --from-file=ca.crt=coffre.crt
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: BackendTLSPolicy
metadata:
  name: coffre
spec:
  targetRefs:
    - group: ""
      kind: Service
      name: coffre
  validation:
    hostname: coffre.demo-net.svc
    caCertificateRefs:
      - group: ""
        kind: ConfigMap
        name: coffre-ca
EOF
sleep 3
curl -s -m 5 --cacert passerelle.crt --resolve rechiffre.tls.demo.test:18443:127.0.0.1 \
  https://rechiffre.tls.demo.test:18443/hostname; echo
```

- `--from-file=ca.crt=coffre.crt` : crée dans le ConfigMap une clé `ca.crt` dont la valeur
  est le contenu du fichier.

```console
configmap/coffre-ca created
backendtlspolicy.gateway.networking.k8s.io/coffre created
coffre-68dc45fdd4-9wcqc
```

Vérifie que la Gateway contrôle bien le certificat du Pod, en lui donnant un nom qui ne
figure pas dans ce certificat, puis remets le bon.

```bash
kubectl -n demo-net patch backendtlspolicy coffre --type=merge \
  -p '{"spec":{"validation":{"hostname":"autre.demo-net.svc"}}}'
sleep 3
curl -s -m 5 -o /dev/null -w '%{http_code}\n' --cacert passerelle.crt \
  --resolve rechiffre.tls.demo.test:18443:127.0.0.1 https://rechiffre.tls.demo.test:18443/hostname
kubectl -n demo-net patch backendtlspolicy coffre --type=merge \
  -p '{"spec":{"validation":{"hostname":"coffre.demo-net.svc"}}}'
```

- `--type=merge` : fusionne le JSON donné par `-p` dans l'objet.
- `-o /dev/null` : jette le corps de la réponse ; `-w '%{http_code}\n'` : affiche le code
  HTTP.

```console
backendtlspolicy.gateway.networking.k8s.io/coffre patched
500
backendtlspolicy.gateway.networking.k8s.io/coffre patched
```

Les certificats sont maintenant dans des Secrets et un ConfigMap : supprime les quatre
fichiers de ton dossier.

```bash
rm passerelle.key passerelle.crt coffre.key coffre.crt
```

## Idée reçue

« Le passthrough est le mode le plus sûr, donc il faut le préférer. » Il réduit en effet
le nombre d'endroits où la clé existe, mais il retire au point d'entrée tout ce qui exige
de lire la requête : routage par chemin, réécriture, authentification, limitation de
débit, journal d'accès HTTP. Il reporte aussi la gestion des certificats sur chaque équipe
applicative. Quand l'exigence est « pas de trafic en clair entre les nœuds », le
re-chiffrement y répond en gardant les fonctions HTTP, au prix d'un second échange TLS et
d'un certificat à maintenir côté Pod.

## Relances probables

- **Sur quoi un proxy en passthrough peut-il router ?** Sur le nom annoncé dans le SNI, et
  sur rien d'autre du contenu. Deux applications qui partagent le même nom d'hôte et ne
  diffèrent que par le chemin ne peuvent donc pas être séparées en passthrough.
- **Comment un Ingress fait-il du passthrough ou du re-chiffrement ?** L'API Ingress ne
  décrit que la terminaison, comme le montre [[net-ingress-regles]]. Les autres modes
  passent par des annotations propres à chaque contrôleur, alors que Gateway API les
  prévoit avec les listeners TLS, la TLSRoute et la BackendTLSPolicy.
- **Que fait cert-manager quand le certificat approche de son expiration ?** Il en
  redemande un à l'autorité et remplace le contenu du Secret. Par défaut, il programme ce
  renouvellement aux deux tiers de la durée de validité, ce qui se règle avec le champ
  `renewBefore` du Certificate.
- **Et le chiffrement entre deux services internes ?** Il ne relève plus du point d'entrée.
  C'est le terrain du service mesh et de son TLS mutuel, traité dans [[net-service-mesh]].

## Sources

- #link https://gateway-api.sigs.k8s.io/guides/user-guides/tls/ — Gateway API, « TLS Configuration » : les connexions amont et aval se configurent séparément, le tableau des protocoles de listener, des modes `Terminate` et `Passthrough` et des routes admises, et la BackendTLSPolicy pour le re-chiffrement.
- #link https://gateway-api.sigs.k8s.io/reference/api-types/policy/backendtlspolicy/ — Gateway API, « BackendTLSPolicy » : la politique s'attache à un Service du même namespace et fixe le nom annoncé et l'autorité de confiance pour la connexion de la Gateway vers le Pod.
- #link https://gateway-api.sigs.k8s.io/docs/concepts/api-overview/#tlsroute — Gateway API, « API Overview », section « TLSRoute » : en passthrough, le flux chiffré est relayé tel quel au backend, qui le déchiffre, et le routage se fait sur le SNI.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/#tls — Ingress, section « TLS » : l'API Ingress suppose la terminaison au point d'entrée, le trafic vers les Pods étant en clair.
- #link https://www.rfc-editor.org/rfc/rfc6066.html#section-3 — RFC 6066, section 3 « Server Name Indication » : le client annonce le nom du serveur visé dans son premier message TLS.
- #link https://cert-manager.io/docs/ — Documentation de cert-manager : il crée les certificats TLS des workloads, les range dans des Secrets et les renouvelle avant expiration, auprès d'autorités comme Let's Encrypt, Vault ou une PKI privée.
- #link https://cert-manager.io/docs/usage/certificate/ — cert-manager, « Certificate resource » : le Certificate, son Issuer ou ClusterIssuer, le Secret produit, et le renouvellement par défaut aux deux tiers de la durée de validité.
- #link https://cert-manager.io/docs/usage/gateway/ — cert-manager, « Annotated Gateway resource » : les annotations `cert-manager.io/issuer` et `cert-manager.io/cluster-issuer` font créer un Certificate pour une Gateway, comme pour un Ingress.
