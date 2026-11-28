---
id: svc-endpointslice
titre: "Comment un Service sait-il vers quels Pods envoyer le trafic ?"
niveau: 2
tags: [service, endpointslice, readiness, selector]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre trois mots dans l'ordre : sélecteur, EndpointSlice, readiness. Il
vérifie surtout que tu sais où regarder quand un Service ne répond pas. La réponse qui
inquiète s'arrête à « le Service sélectionne les Pods par leurs labels » et ignore qu'un
Pod sélectionné mais non prêt ne reçoit rien.

## Réponse en 30 secondes

Le Service porte un sélecteur de labels, pas une liste d'adresses. Dans le control plane,
le contrôleur d'EndpointSlices cherche en continu les Pods du namespace qui portent ces
labels, et il écrit leurs adresses dans des objets EndpointSlice rattachés au Service.
Chaque adresse y figure avec un état : elle n'est marquée `ready` que si le Pod réussit sa
sonde de readiness et n'est pas en cours d'arrêt. kube-proxy, sur chaque nœud, surveille
ces EndpointSlices et ne route que vers les adresses prêtes. Un Pod qui échoue à sa
readiness sort donc du trafic sans être redémarré. Pour diagnostiquer un Service muet, je
lis d'abord ses EndpointSlices : une liste vide désigne le sélecteur, une adresse non prête
désigne la sonde.

## Comprendre

Dans le laboratoire, le Service `web` a pour sélecteur `app=web` et trois Pods portent ce
label. Le control plane a créé pour lui un objet `web-tdwsl`, de type EndpointSlice, qui
contient une entrée par Pod. Voici celle du Pod `web-78d9b5ff6d-98k7x` :

```yaml
- addresses:
  - 10.244.3.23
  conditions:
    ready: true
    serving: true
    terminating: false
  nodeName: kubebank-worker3
  targetRef:
    kind: Pod
    name: web-78d9b5ff6d-98k7x
  zone: zone-c
```

Un EndpointSlice est donc la liste, tenue à jour, des destinations réelles d'un Service.
Le nom vient de ce que la liste est découpée en tranches : par défaut, une tranche reçoit
au plus cent adresses, et un Service de mille Pods en possède une dizaine. Ce découpage
existe parce que chaque modification d'une tranche est envoyée à tous les nœuds, et qu'une
petite tranche coûte moins cher à retransmettre qu'une liste entière.

L'entrée porte trois conditions. `serving` reflète la condition `Ready` du Pod, donc le
résultat de sa sonde de readiness. `terminating` devient vrai dès que le Pod est supprimé,
avant même l'arrêt de ses conteneurs. `ready` résume les deux : le Pod sert et il n'est pas
en cours d'arrêt. C'est `ready` que kube-proxy consulte pour décider si une adresse reçoit
du trafic.

Le chemin complet, quand la sonde de readiness du Pod échoue, tient en trois écritures.

```diagram
type: sequence
caption: Un Pod qui échoue à sa sonde de readiness sort du trafic en trois écritures, sans être ni supprimé ni redémarré.
actors: [kubelet, kube-apiserver, controller-manager, kube-proxy]
steps:
  - "kubelet -> kubelet: la sonde de readiness échoue"
  - "kubelet -> kube-apiserver: status du Pod : Ready=False"
  - "kube-apiserver -> controller-manager: watch : Pod modifié"
  - "controller-manager => kube-apiserver: EndpointSlice : ready=false"
  - "kube-apiserver -> kube-proxy: watch : EndpointSlice modifié"
  - "kube-proxy -> kube-proxy: retire l'adresse des règles du nœud"
```

À l'étape 1, le kubelet du nœud exécute la sonde et constate l'échec. Il ne touche pas au
conteneur : seule une sonde de liveness provoque un redémarrage. À l'étape 4, le contrôleur
d'EndpointSlices, qui tourne dans `kube-controller-manager`, passe l'adresse à
`ready: false`. À l'étape 6, le kube-proxy de chaque nœud retire cette adresse de ses
règles. Entre l'échec de la sonde et la dernière étape, il s'écoule un court délai pendant
lequel des connexions partent encore vers le Pod.

Ce mécanisme explique les deux pannes les plus fréquentes d'un Service. Si le sélecteur ne
correspond à aucun Pod, à cause d'une faute de frappe ou d'un label oublié, l'EndpointSlice
est vide et kube-proxy refuse immédiatement les connexions. Si les Pods existent mais ne
sont pas prêts, l'EndpointSlice les contient avec `ready: false`, et le résultat pour le
client est le même. Dans les deux cas, l'objet Service est sain et `kubectl get service` ne
montre rien d'anormal.

## Vérifie-le toi-même

Crée un Deployment dont la readiness dépend d'un fichier, ce qui permet de la faire
échouer à la demande, et un Service devant lui.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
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
          command: ["sh", "-c", "touch /tmp/pret && exec /agnhost netexec --http-port=8080"]
          readinessProbe:
            exec:
              command: ["cat", "/tmp/pret"]
            periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
EOF
kubectl -n demo-svc rollout status deployment/web
```

- `-n demo-svc` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-c` (de `sh`, dans le manifeste) : exécute la chaîne qui suit, qui crée le fichier
  `/tmp/pret` puis lance le serveur.
- `--http-port=8080` : le port d'écoute du serveur agnhost.

```bash
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web
```

- `-l kubernetes.io/service-name=web` : ne garde que les EndpointSlices qui portent ce
  label, celui qui les rattache au Service `web`.

```console
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                             AGE
web-tdwsl   IPv4          8080    10.244.1.59,10.244.3.23,10.244.2.58   6s
```

Fais échouer la sonde d'un Pod en supprimant son fichier, avec le nom d'un de tes Pods.

```bash
kubectl -n demo-svc exec web-78d9b5ff6d-98k7x -- rm /tmp/pret
```

- `--` : sépare les options de `kubectl` de la commande lancée dans le conteneur.

Attends une dizaine de secondes : la sonde tourne toutes les deux secondes et doit échouer
trois fois de suite, le seuil par défaut, avant que le Pod soit déclaré non prêt. Relis
ensuite les Pods et l'EndpointSlice. Prédis d'abord si l'adresse `10.244.3.23` disparaît
de la colonne `ENDPOINTS`.

```bash
sleep 10
kubectl -n demo-svc get pods -o wide
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web
```

- `sleep 10` : laisse à la sonde le temps d'échouer trois fois.
- `-o wide` : ajoute l'adresse IP et le nœud.

```console
NAME                   READY   STATUS    RESTARTS   AGE   IP            NODE
web-78d9b5ff6d-98k7x   0/1     Running   0          22s   10.244.3.23   kubebank-worker3
web-78d9b5ff6d-csprq   1/1     Running   0          22s   10.244.1.59   kubebank-worker2
web-78d9b5ff6d-mz4ph   1/1     Running   0          22s   10.244.2.58   kubebank-worker
NAME        ADDRESSTYPE   PORTS   ENDPOINTS                             AGE
web-tdwsl   IPv4          8080    10.244.1.59,10.244.3.23,10.244.2.58   24s
```

Le Pod est `Running`, sans redémarrage, mais `0/1` : il tourne et n'est pas prêt. Son
adresse est toujours dans la colonne `ENDPOINTS`, qui liste toutes les adresses sans leur
état. Il faut lire les conditions.

```bash
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web \
  -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{"  ready="}{.conditions.ready}{"  "}{.targetRef.name}{"\n"}{end}'
```

- `-o jsonpath='...'` : parcourt chaque entrée de chaque EndpointSlice et affiche son
  adresse, sa condition `ready` et le nom du Pod.

```console
10.244.1.59  ready=true  web-78d9b5ff6d-csprq
10.244.3.23  ready=false  web-78d9b5ff6d-98k7x
10.244.2.58  ready=true  web-78d9b5ff6d-mz4ph
```

Vérifie que le trafic suit : douze requêtes, comptées par Pod.

```bash
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
kubectl -n demo-svc exec client -- sh -c \
  'for i in $(seq 12); do curl -s http://web/hostname; echo; done | sort | uniq -c'
```

- `--image=...` : l'image du Pod client.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod client soit prêt.
- `-s` (de `curl`) : n'affiche ni progression ni erreur.
- `-c` (de `uniq`) : préfixe chaque ligne distincte par son nombre d'occurrences.

```console
      7 web-78d9b5ff6d-csprq
      5 web-78d9b5ff6d-mz4ph
```

Le Pod `98k7x` ne reçoit plus rien. Casse maintenant le sélecteur par une faute de frappe,
puis relis l'EndpointSlice.

```bash
kubectl -n demo-svc patch service web -p '{"spec":{"selector":{"app":"wbe"}}}'
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web
```

- `-p '...'` : le fragment JSON à fusionner dans l'objet, ici un sélecteur `app=wbe`.

```console
service/web patched
NAME        ADDRESSTYPE   PORTS     ENDPOINTS   AGE
web-tdwsl   IPv4          <unset>   <unset>     37s
```

L'EndpointSlice est vidé aussitôt. Laisse deux ou trois secondes au kube-proxy du nœud
pour retirer ses règles, sans quoi un ancien Pod répondrait encore, puis rappelle le
Service.

```bash
sleep 3
kubectl -n demo-svc exec client -- curl -sS -m 5 http://web/hostname
```

- `sleep 3` : laisse ces trois secondes au kube-proxy du nœud.
- `-sS` (de `curl`) : silencieux, mais affiche les erreurs.
- `-m 5` : abandonne après cinq secondes.

```console
curl: (7) Failed to connect to web port 80 after 0 ms: Could not connect to server
command terminated with exit code 7
```

Le nom `web` se résout toujours et le Service garde son adresse, mais la liste est vide et
la connexion est refusée en zéro milliseconde, sans attente.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Un Pod qui n'est pas prêt disparaît de la liste du Service. » Sur le laboratoire, son
adresse reste dans l'EndpointSlice, avec `ready: false`, et `kubectl get endpointslices`
continue de l'afficher. Elle est retirée des règles de kube-proxy, pas de l'objet. Lire la
seule colonne `ENDPOINTS` fait donc conclure à tort que le Pod reçoit du trafic. La page
Pod Lifecycle de la documentation écrit que le contrôleur « retire » l'adresse des
EndpointSlices : c'est un raccourci, exact pour le trafic et pas pour le contenu de l'objet.

## Relances probables

- **Quelle différence avec l'ancien objet Endpoints ?** Endpoints rangeait toutes les
  adresses d'un Service dans un seul objet, tronqué au-delà de mille adresses. Il est
  déprécié depuis Kubernetes v1.33, et `kubectl get endpoints` affiche un avertissement qui
  renvoie vers EndpointSlice.
- **Un Service peut-il exister sans sélecteur ?** Oui. Le control plane ne crée alors
  aucun EndpointSlice, et c'est à toi d'en écrire un, par exemple pour pointer vers une
  base hors du cluster.
- **Que se passe-t-il pour un Pod en cours d'arrêt ?** Il passe à `terminating: true`, donc
  `ready: false`, dès sa suppression. kube-proxy cesse de lui envoyer de nouvelles
  connexions, sauf si tous les Pods du Service sont en cours d'arrêt : il envoie alors le
  trafic à ceux qui restent `serving`, pour ne rien perdre pendant un rollout. Les erreurs
  qui restent pendant un rollout sont traitées dans [[dbg-502-rollout]].
- **Comment kube-proxy applique-t-il cette liste ?** Voir [[svc-kube-proxy]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/#conditions — EndpointSlices, section « Conditions » : `serving` reflète la condition Ready du Pod, `terminating` sa suppression, `ready` vaut « serving et pas terminating ».
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/#ownership — EndpointSlices, section « Ownership » : le label `kubernetes.io/service-name` et la référence de propriété vers le Service.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#endpointslices — Service, section « EndpointSlices » : une nouvelle tranche est créée quand les tranches existantes contiennent au moins cent adresses.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#endpoints — Service, section « Endpoints (deprecated) » : la dépréciation en v1.33 et la troncature à mille adresses.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#services-without-selectors — Service, section « Services without selectors » : sans sélecteur, aucun EndpointSlice n'est créé automatiquement.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-probes — Pod Lifecycle, section « Container probes » : la readiness décide du trafic, la liveness décide du redémarrage.
