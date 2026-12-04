---
id: svc-dns-noms
titre: "Comment fonctionne le DNS d'un cluster, et pourquoi le nom `web` suffit-il parfois ?"
niveau: 2
tags: [dns, coredns, service, namespace]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tu connais la forme d'un nom de Service et le rôle du fichier
`/etc/resolv.conf` du Pod. La réponse qui inquiète est « Kubernetes résout les noms des
Services », sans dire qui répond, ni pourquoi un nom court cesse de fonctionner d'un
namespace à l'autre.

## Réponse en 30 secondes

Chaque Service reçoit un nom DNS de la forme `service.namespace.svc.cluster.local`, qui se
résout vers sa ClusterIP. Le serveur est CoreDNS : il tourne dans `kube-system`, surveille
l'API et répond pour le domaine du cluster. Le kubelet écrit dans chaque Pod un fichier
`/etc/resolv.conf` avec l'adresse du Service de CoreDNS et une liste de domaines de
recherche, qui commence par le namespace du Pod. C'est cette liste qui complète les noms
courts. `web` devient `web.<mon-namespace>.svc.cluster.local`, donc il ne trouve que les
Services de mon propre namespace. Pour un autre namespace, j'écris `web.autre-namespace`.
Tout nom qui n'appartient pas au domaine du cluster est transmis par CoreDNS au résolveur
du nœud.

## Comprendre

Dans le laboratoire, un Service `web` vit dans le namespace `demo-svc`, et un Pod `client`
dans le namespace `demo-svc-client`. Depuis ce Pod, `curl http://web` échoue avec
« Could not resolve host », alors que `curl http://web.demo-svc` répond. Le fichier
`/etc/resolv.conf` du Pod explique les deux résultats :

```text
search demo-svc-client.svc.cluster.local svc.cluster.local cluster.local […]
nameserver 10.96.0.10
options ndots:5
```

Ce fichier n'est pas celui de l'image : le kubelet l'écrit au démarrage de chaque Pod. La
ligne `nameserver` désigne l'adresse `10.96.0.10`, qui est la ClusterIP du Service
`kube-dns` du namespace `kube-system`. Derrière ce Service tournent les Pods de CoreDNS, le
serveur DNS du cluster. Le Service a gardé le nom `kube-dns`, celui du serveur que CoreDNS
a remplacé, pour ne pas casser ce qui en dépendait.

CoreDNS surveille les Services et les EndpointSlices dans l'API, et il fabrique les
réponses à la volée. Le nom complet d'un Service suit toujours la même forme.

```diagram
type: blocks
caption: Le nom complet d'un Service se lit du plus précis au plus général. La ligne search du Pod ajoute les morceaux de droite que tu n'as pas tapés.
nodes:
  - {id: a, label: web, sub: "nom du Service", at: [1, 1], style: accent}
  - {id: b, label: demo-svc, sub: "namespace", at: [2, 1]}
  - {id: c, label: svc, sub: "c'est un Service", at: [3, 1]}
  - {id: d, label: cluster.local, sub: "domaine du cluster", at: [4, 1]}
edges:
  - a -- b
  - b -- c
  - c -- d
```

La ligne `search` est une liste de suffixes que le résolveur du Pod essaie d'ajouter au
nom demandé, dans l'ordre. Le premier suffixe contient le namespace du Pod. Quand le
client demande `web`, le résolveur essaie donc `web.demo-svc-client.svc.cluster.local`,
qui n'existe pas, puis `web.svc.cluster.local` et `web.cluster.local`, qui n'existent pas
non plus. Quand il demande `web.demo-svc`, le deuxième suffixe donne
`web.demo-svc.svc.cluster.local`, qui existe.

| Le client est | Il écrit | Pourquoi cela fonctionne |
|---|---|---|
| dans le même namespace | `web` | le premier suffixe ajoute son propre namespace |
| dans un autre namespace | `web.demo-svc` | le deuxième suffixe ajoute `svc.cluster.local` |
| n'importe où | `web.demo-svc.svc.cluster.local` | le nom est déjà complet |

La ligne `search` du laboratoire est coupée ici. Elle se termine par les domaines de
recherche du nœud lui-même, que le kubelet recopie à la suite des trois domaines du
cluster et qui dépendent de la machine. La ligne `options ndots:5` fixe le seuil à partir
duquel un nom est essayé tel quel avant la liste, et elle a un coût.

Un nom extérieur comme `kubernetes.io` arrive aussi chez CoreDNS. Comme il n'appartient pas
à `cluster.local`, CoreDNS le transmet au résolveur configuré sur son nœud et relaie la
réponse. CoreDNS publie d'autres enregistrements utiles : un enregistrement SRV par port
nommé d'un Service, qui donne le numéro du port, et un enregistrement inverse, de type PTR,
qui retrouve le nom à partir de la ClusterIP.

## Vérifie-le toi-même

Crée un Service `web` dans un namespace et un client dans un autre.

```bash
kubectl create namespace demo-svc
kubectl create namespace demo-svc-client
kubectl -n demo-svc create deployment web --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector:
    app: web
  ports:
    - name: http
      port: 80
      targetPort: 8080
EOF
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc get service web
```

- `-n demo-svc` : le namespace visé par la commande.
- `--replicas=2` : deux Pods.
- `--image=...` : l'image de test agnhost, qui contient un serveur HTTP, `curl` et `dig`.
- `--` : sépare les options de `kubectl` de la commande du conteneur.
- `--http-port=8080` : le port d'écoute du serveur.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.

```console
NAME   TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE
web    ClusterIP   10.96.227.171   <none>        80/TCP    4s
```

```bash
kubectl -n demo-svc-client run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc-client wait --for=condition=Ready pod/client
kubectl -n demo-svc-client exec client -- cat /etc/resolv.conf
kubectl -n kube-system get service kube-dns
```

- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.

La première sortie est le fichier commenté plus haut. La seconde montre d'où vient
l'adresse de la ligne `nameserver` :

```console
NAME       TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)                  AGE
kube-dns   ClusterIP   10.96.0.10   <none>        53/UDP,53/TCP,9153/TCP   50m
```

Appelle le Service sous ses trois formes. Prédis laquelle échoue depuis ce namespace.

```bash
kubectl -n demo-svc-client exec client -- curl -sS -m 5 http://web/hostname
kubectl -n demo-svc-client exec client -- curl -sS -m 5 http://web.demo-svc/hostname; echo
kubectl -n demo-svc-client exec client -- curl -sS -m 5 \
  http://web.demo-svc.svc.cluster.local/hostname; echo
```

- `-sS` : silencieux, mais affiche les erreurs.
- `-m 5` : abandonne après cinq secondes.

```console
curl: (6) Could not resolve host: web
command terminated with exit code 6
web-65fdcb68bd-pd5k5
web-65fdcb68bd-6f8ql
```

Interroge maintenant le DNS directement avec `dig`, qui n'applique pas la liste `search` :
l'adresse du Service, l'enregistrement SRV de son port nommé `http`, puis la résolution
inverse de sa ClusterIP, à remplacer par la tienne.

```bash
kubectl -n demo-svc-client exec client -- dig +short web.demo-svc.svc.cluster.local
kubectl -n demo-svc-client exec client -- dig +short SRV _http._tcp.web.demo-svc.svc.cluster.local
kubectl -n demo-svc-client exec client -- dig +short -x 10.96.227.171
```

- `+short` : n'affiche que la valeur de la réponse.
- `-x` : résolution inverse, d'une adresse vers un nom.

```console
10.96.227.171
0 100 80 web.demo-svc.svc.cluster.local.
web.demo-svc.svc.cluster.local.
```

La ligne SRV se lit « priorité 0, poids 100, port 80, sur ce nom ». Les Pods ont aussi un
nom, formé de leur adresse où les points deviennent des tirets. Demande celui d'un Pod
`web`, en remplaçant `10-244-1-81` par l'adresse d'un de tes Pods relevée avec
`kubectl -n demo-svc get pods -o wide`, puis celui d'une adresse qui n'existe pas dans le
cluster.

```bash
kubectl -n demo-svc-client exec client -- dig +short 10-244-1-81.demo-svc.pod.cluster.local
kubectl -n demo-svc-client exec client -- dig +short 1-2-3-4.demo-svc.pod.cluster.local
```

```console
10.244.1.81
1.2.3.4
```

Les deux répondent. CoreDNS est configuré ici avec l'option `pods insecure` : il fabrique
la réponse à partir du nom, sans vérifier qu'un Pod porte cette adresse.

```bash
kubectl delete namespace demo-svc demo-svc-client
```

## Idée reçue

« Le nom court d'un Service fonctionne partout dans le cluster. » Il ne fonctionne que
depuis le namespace du Service, parce que le premier domaine de recherche d'un Pod est son
propre namespace. Le défaut ne se voit pas tant que tout vit dans un seul namespace, et il
apparaît le jour où une application est déplacée. Deux Services `web` dans deux namespaces
peuvent d'ailleurs coexister, et le même nom court désigne alors l'un ou l'autre selon
l'endroit d'où tu appelles.

## Relances probables

- **À quoi sert `ndots:5`, et que coûte-t-il ?** Il fait passer par la liste `search` tout
  nom de moins de cinq points, ce qui multiplie les requêtes pour les noms extérieurs :
  voir [[svc-ndots]].
- **Que renvoie le DNS pour un Service sans ClusterIP ?** Les adresses des Pods
  eux-mêmes : voir [[svc-headless]].
- **Qui écrit le `/etc/resolv.conf` du Pod, et peut-on le changer ?** Le kubelet, à partir
  de sa configuration `clusterDNS` et `clusterDomain`. Les champs `dnsPolicy` et
  `dnsConfig` du Pod permettent de le modifier : voir [[svc-ndots]].
- **Pourquoi passer par un Service pour joindre CoreDNS ?** Parce que les Pods de CoreDNS
  sont éphémères comme les autres : voir [[svc-pourquoi]]. L'adresse `10.96.0.10` reste
  stable quand ils sont remplacés.

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/ — DNS for Services and Pods : le kubelet configure le `/etc/resolv.conf` de chaque Pod, et la liste de recherche contient le namespace du Pod et le domaine du cluster.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#namespaces-of-services — DNS for Services and Pods, section « Namespaces of Services » : un nom sans namespace est limité au namespace du Pod.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#services — DNS for Services and Pods, section « Services » : la forme des enregistrements A, AAAA et SRV.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pods — DNS for Services and Pods, section « Pods » : le nom d'un Pod formé à partir de son adresse.
- #link https://kubernetes.io/docs/tasks/administer-cluster/dns-custom-nameservers/ — Customizing DNS Service : le Service s'appelle `kube-dns` par compatibilité, et le kubelet transmet l'adresse du DNS par `--cluster-dns` et le domaine par `--cluster-domain`.
- #link https://coredns.io/plugins/kubernetes/ — CoreDNS, plugin kubernetes : l'option `pods insecure` renvoie une adresse tirée du nom sans vérifier l'existence du Pod, et les enregistrements PTR.
