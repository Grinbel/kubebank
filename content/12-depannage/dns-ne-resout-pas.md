---
id: dbg-dns-ne-resout-pas
titre: "Un Pod n'arrive plus à résoudre les noms : quelle est ta démarche ?"
niveau: 3
tags: [depannage, dns, coredns, networkpolicy]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une démarche qui réduit le périmètre avant d'accuser CoreDNS : un seul Pod,
un namespace, ou tout le cluster. Il attend la lecture du `/etc/resolv.conf` du Pod et
une requête qui contourne le Service DNS. La réponse qui inquiète est « je redémarre
CoreDNS », qui ne corrige rien quand la panne vient de la configuration du Pod.

## Réponse en 30 secondes

Je compare d'abord le Pod en panne à un Pod sain du même namespace : si le sain résout,
CoreDNS fonctionne et la panne est propre au Pod. Je lis ensuite le `/etc/resolv.conf` du
Pod. Un serveur de noms différent de l'adresse du Service `kube-dns` désigne un
`dnsPolicy` ou un `dnsConfig` faux. Si le fichier est correct, j'interroge directement un
Pod CoreDNS par son adresse : un délai d'attente là aussi désigne le réseau, et la
première chose à chercher est une NetworkPolicy de sortie qui oublie le port 53. Je ne
regarde les logs et la configuration de CoreDNS que si tous les Pods sont touchés.

## Comprendre

Dans le laboratoire, trois Pods du namespace `demo-dbg-dns` tentent de résoudre
`kubernetes.default`. Le Pod `sain` obtient la réponse. Les Pods `perdu` et `isole`
échouent tous deux avec le même message, `communications error ... timed out`, pour deux
causes sans rapport. Le symptôme ne suffit donc pas, et l'ordre des contrôles fait le
diagnostic.

```diagram
type: blocks
caption: Le chemin d'une requête DNS. La panne de perdu se lit dans le fichier du Pod, celle de isole dans la NetworkPolicy qui coupe la sortie.
nodes:
  - {id: conf, label: /etc/resolv.conf, sub: "écrit par le kubelet", at: [1, 1], style: accent}
  - {id: pod, label: Pod, sub: "client DNS", at: [1, 2]}
  - {id: np, label: NetworkPolicy, sub: "sortie autorisée ?", at: [2, 2]}
  - {id: svc, label: Service kube-dns, sub: "10.96.0.10:53", at: [3, 2]}
  - {id: core, label: Pods CoreDNS, sub: "10.244.0.3, 10.244.0.4", at: [3, 3]}
edges:
  - conf -> pod: nameserver
  - pod -> np: UDP 53
  - np -> svc
  - svc -> core
```

Le fichier `/etc/resolv.conf` d'un Pod n'est pas celui de l'image : le kubelet l'écrit
au démarrage selon le champ `dnsPolicy`. Avec la valeur par défaut `ClusterFirst`, le
serveur de noms est l'adresse du Service `kube-dns`, ici 10.96.0.10, et la liste de
recherche contient les domaines du namespace et du cluster. Avec `dnsPolicy: None`, le
kubelet n'écrit que le contenu de `dnsConfig`. Le Pod `perdu` y déclare 10.96.0.53, une
adresse où rien n'écoute : chaque requête attend puis échoue. Le fichier suffit à le
voir, sans aucune requête réseau.

Le Pod `isole` a un fichier correct. Ses requêtes partent bien vers 10.96.0.10, mais une
NetworkPolicy le sélectionne et n'autorise en sortie que le port TCP 443. Une
NetworkPolicy est une règle de pare-feu par Pod, appliquée par le plugin réseau : dès
qu'une politique de type `Egress` sélectionne un Pod, toute sortie non listée est
interdite. Le port UDP 53 n'est pas listé, donc les requêtes DNS disparaissent sans
réponse. Le plugin kindnet du laboratoire applique les NetworkPolicy, ce que tous les
plugins ne font pas.

La requête directe vers un Pod CoreDNS sépare les deux familles de pannes. Si le Pod
obtient une réponse en interrogeant 10.244.0.3 mais pas 10.96.0.10, la traduction du
Service est en cause, donc kube-proxy. Si les deux échouent, le paquet ne sort pas du Pod
ou n'arrive pas à CoreDNS, ce qui désigne une NetworkPolicy ou le réseau des nœuds. Pour
`isole`, les deux échouent, et `kubectl get networkpolicy` montre la politique coupable.

La correction ajoute une règle de sortie vers les Pods CoreDNS sur le port 53, en UDP et
en TCP. Le TCP sert aux réponses trop grandes pour un datagramme UDP. Les règles de
plusieurs NetworkPolicy s'additionnent, donc une seconde politique suffit, sans toucher
à la première.

## Vérifie-le toi-même

Crée un Pod sain, puis les deux Pods en panne et la NetworkPolicy.

```bash
kubectl create namespace demo-dbg-dns
kubectl -n demo-dbg-dns run sain --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl apply -n demo-dbg-dns -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata: {name: perdu}
spec:
  dnsPolicy: None
  dnsConfig:
    nameservers: ["10.96.0.53"]
    searches: ["demo-dbg-dns.svc.cluster.local", "svc.cluster.local", "cluster.local"]
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
---
apiVersion: v1
kind: Pod
metadata:
  name: isole
  labels: {app: isole}
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: sortie-web-seulement}
spec:
  podSelector:
    matchLabels: {app: isole}
  policyTypes: [Egress]
  egress:
  - ports:
    - {port: 443, protocol: TCP}
EOF
kubectl -n demo-dbg-dns wait --for=condition=Ready pod --all --timeout=60s
```

- `-n demo-dbg-dns` : le namespace de travail.
- `--image=...` : l'image du Pod ; `-- pause` lance la commande `pause` d'agnhost, qui ne
  fait qu'attendre.
- `-f -` : lit le manifeste sur l'entrée standard.
- `--for=condition=Ready` : attend que les Pods soient prêts.
- `--all` : vise tous les Pods du namespace.
- `--timeout=60s` : abandonne après une minute.

Lance la même résolution depuis les trois Pods. Prédis lesquels échouent.

```bash
for p in sain perdu isole; do echo "== $p"; kubectl -n demo-dbg-dns exec $p -- nslookup -timeout=3 -retry=1 kubernetes.default; done
```

- `exec $p --` : exécute la commande qui suit dans le Pod.
- `-timeout=3` : attend trois secondes une réponse.
- `-retry=1` : ne réessaie qu'une fois.

```console
== sain
Server:		10.96.0.10
Address:	10.96.0.10#53

Name:	kubernetes.default.svc.cluster.local
Address: 10.96.0.1

== perdu
;; communications error to 10.96.0.53#53: timed out
;; no servers could be reached

command terminated with exit code 1
== isole
;; communications error to 10.96.0.10#53: timed out
;; no servers could be reached

command terminated with exit code 1
```

Le Pod sain résout : CoreDNS fonctionne. Les deux pannes sont propres à leur Pod. La
première différence se voit déjà : `perdu` interroge 10.96.0.53. Compare les fichiers.

```bash
for p in sain perdu; do echo "== $p"; kubectl -n demo-dbg-dns exec $p -- cat /etc/resolv.conf; done
kubectl -n kube-system get svc kube-dns
```

```console
== sain
search demo-dbg-dns.svc.cluster.local svc.cluster.local cluster.local […]
nameserver 10.96.0.10
options ndots:5
== perdu
search demo-dbg-dns.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.53
NAME       TYPE        CLUSTER-IP   EXTERNAL-IP   PORT(S)                  AGE
kube-dns   ClusterIP   10.96.0.10   <none>        53/UDP,53/TCP,9153/TCP   120m
```

La ligne `search` du Pod sain se termine par les domaines de recherche du nœud, qui
dépendent de ta machine et sont coupés ici. Le serveur de `perdu` n'est pas celui du
Service : son `dnsPolicy` vaut `None`, et la correction est de revenir à `ClusterFirst`.
Pour `isole`, le fichier est correct : interroge directement un Pod CoreDNS.

```bash
kubectl -n kube-system get pods -l k8s-app=kube-dns -o wide
kubectl -n demo-dbg-dns exec isole -- nslookup -timeout=3 -retry=1 kubernetes.default 10.244.0.3
kubectl -n demo-dbg-dns get networkpolicy
```

- `-l k8s-app=kube-dns` : sélectionne les Pods CoreDNS par leur label.
- `-o wide` : ajoute l'adresse et le nœud de chaque Pod.
- `10.244.0.3` : le serveur à interroger, l'adresse d'un Pod CoreDNS relevée à la ligne précédente.

```console
NAME                       READY   STATUS    RESTARTS   AGE   IP           NODE
coredns-559f6c778d-xl5rh   1/1     Running   0          14m   10.244.0.3   kubebank-control-plane
coredns-559f6c778d-xs9tl   1/1     Running   0          14m   10.244.0.4   kubebank-control-plane
;; communications error to 10.244.0.3#53: timed out
;; no servers could be reached

command terminated with exit code 1
NAME                   POD-SELECTOR   AGE
sortie-web-seulement   app=isole      40s
```

Le Pod CoreDNS ne répond pas non plus : kube-proxy est hors de cause, le paquet ne sort
pas. La NetworkPolicy sélectionne `isole`. Ajoute une seconde politique qui ouvre le DNS
vers CoreDNS.

```bash
kubectl apply -n demo-dbg-dns -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: sortie-dns}
spec:
  podSelector:
    matchLabels: {app: isole}
  policyTypes: [Egress]
  egress:
  - to:
    - namespaceSelector:
        matchLabels: {kubernetes.io/metadata.name: kube-system}
      podSelector:
        matchLabels: {k8s-app: kube-dns}
    ports:
    - {port: 53, protocol: UDP}
    - {port: 53, protocol: TCP}
EOF
kubectl -n demo-dbg-dns exec isole -- nslookup -timeout=3 -retry=1 kubernetes.default
```

```console
networkpolicy.networking.k8s.io/sortie-dns created
Server:		10.96.0.10
Address:	10.96.0.10#53

Name:	kubernetes.default.svc.cluster.local
Address: 10.96.0.1
```

Supprime le namespace.

```bash
kubectl delete namespace demo-dbg-dns
```

## Idée reçue

« Si la NetworkPolicy autorise la sortie vers l'adresse du Service DNS, ça suffit. » Le
paquet part vers 10.96.0.10, mais kube-proxy réécrit sa destination vers l'adresse d'un
Pod CoreDNS. La page NetworkPolicy de la documentation dit qu'il n'est pas défini si
cette réécriture a lieu avant ou après le traitement de la NetworkPolicy, et que le
comportement peut différer selon le plugin réseau, le fournisseur cloud ou
l'implémentation des Services. Elle réserve d'ailleurs `ipBlock` aux adresses extérieures
au cluster. Une règle `ipBlock` sur l'adresse du Service n'est donc pas fiable. La règle
sûre sélectionne les Pods CoreDNS par leur namespace et leur label, comme dans la
correction.

## Relances probables

- **Tous les Pods du cluster échouent. Que regardes-tu ?** Les Pods CoreDNS et leurs
  logs, puis l'EndpointSlice du Service `kube-dns` : s'il est vide, aucun Pod CoreDNS
  n'est prêt. La démarche de liste de contrôle est celle de [[dbg-service-muet]].
- **Les noms internes résolvent, pas les noms externes ?** CoreDNS transmet les noms
  externes au serveur du nœud ; je teste depuis un Pod, puis depuis le nœud. Les domaines
  de recherche et l'option `ndots:5` multiplient aussi les requêtes, comme l'explique
  [[svc-ndots]].
- **Comment voir les requêtes qui arrivent à CoreDNS ?** En ajoutant le plugin `log` à
  son Corefile le temps du diagnostic, sur un cluster où j'en ai le droit.
- **Comment éviter cette panne quand tu poses un default-deny ?** En livrant avec le refus
  par défaut une politique séparée qui rouvre le DNS, comme le recommande la
  documentation. La marche est dans [[net-default-deny-dns]].

## Sources

- #link https://kubernetes.io/docs/tasks/administer-cluster/dns-debugging-resolution/ — Debugging DNS Resolution : la démarche officielle, de `nslookup` depuis un Pod au contrôle du `resolv.conf`, des Pods et des endpoints de CoreDNS.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-s-dns-policy — DNS for Services and Pods, section « Pod's DNS Policy » : `ClusterFirst` par défaut, `None` qui ne garde que `dnsConfig`.
- #link https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/#pod-dns-config — DNS for Services and Pods, section « Pod's DNS Config » : les champs `nameservers` et `searches`.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#the-two-sorts-of-pod-isolation — Network Policies, section « The two sorts of pod isolation » : un Pod sélectionné par une politique `Egress` n'a plus que les sorties autorisées, et les politiques s'additionnent.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#behavior-of-ipblock-selectors — Network Policies, paragraphe « ipBlock » : `ipBlock` vise des adresses extérieures au cluster, et il n'est pas défini si la réécriture d'adresse a lieu avant ou après le traitement de la NetworkPolicy, selon le plugin, le fournisseur cloud et l'implémentation des Services.
