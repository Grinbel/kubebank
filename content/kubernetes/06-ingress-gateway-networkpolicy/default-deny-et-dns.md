---
id: net-default-deny-dns
titre: "Comment écris-tu un default-deny, et pourquoi faut-il rouvrir le DNS juste après ?"
niveau: 2
tags: [networkpolicy, dns, default-deny]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut voir quelqu'un qui a déjà fermé un namespace et qui sait ce qui casse dans la
minute qui suit. La réponse qui l'inquiète décrit le default-deny et s'arrête là, sans
parler du DNS ni du fait qu'une connexion entre deux Pods doit être ouverte des deux côtés.

## Réponse en 30 secondes

Un default-deny est une NetworkPolicy dont le `podSelector` est vide, donc qui sélectionne
tous les Pods du namespace, et qui ne contient aucune règle. Avec `Ingress` et `Egress`
dans `policyTypes`, chaque Pod est isolé dans les deux sens et plus rien ne passe. Le
premier effet visible est que les noms ne se résolvent plus, parce que la requête DNS vers
CoreDNS est un trafic sortant comme un autre. J'ajoute donc aussitôt une politique qui
autorise la sortie vers les Pods CoreDNS du namespace `kube-system`, en UDP et en TCP sur
le port 53. Ensuite j'ouvre chaque flux applicatif des deux côtés : la sortie chez le
client et l'entrée chez le serveur.

## Comprendre

Dans le laboratoire, le namespace `demo-net-deny` contient un Pod `client` et un Pod `api`
derrière un Service. Avant toute politique, `curl http://api/hostname` répond. Tu appliques
ensuite le default-deny, et le même appel échoue avec le message « Resolving timed out ».

Le message dit où la connexion a échoué. Pour appeler `http://api`, le client doit d'abord
transformer le nom `api` en adresse, donc envoyer une requête à CoreDNS, le serveur DNS du
cluster, qui tourne dans des Pods du namespace `kube-system`. Cette requête sort du Pod
`client`. Or le default-deny vient d'isoler tous les Pods du namespace en sortie, sans
aucune autorisation. La requête DNS est jetée, et le client n'atteint jamais l'étape où il
ouvrirait une connexion vers `api`.

```diagram
type: sequence
caption: Derrière un default-deny, un appel par nom exige trois autorisations, et la première concerne le DNS.
actors: [Pod client, CoreDNS, Pod api]
steps:
  - note Pod client: default-deny, tout est fermé
  - Pod client -> CoreDNS: api ? port 53, ouvert par allow-dns
  - CoreDNS --> Pod client: 10.96.96.187
  - Pod client => Pod api: TCP 8080, sortie client-vers-api
  - note Pod api: entrée ouverte par api-depuis-client
  - Pod api --> Pod client: réponse, sans règle
```

La politique `allow-dns` de l'expérience rouvre l'étape 1. Elle sélectionne tous les Pods
du namespace et autorise la sortie vers une destination précise : les Pods qui portent le
label `k8s-app=kube-dns`, dans le namespace dont le label `kubernetes.io/metadata.name`
vaut `kube-system`. Ce label est posé par le control plane sur chaque namespace et vaut son
nom, ce qui permet de viser un namespace sans l'étiqueter soi-même. La règle ouvre le
port 53 en UDP et en TCP, parce qu'un client DNS repasse en TCP quand la réponse ne tient
pas dans un datagramme UDP.

Une fois le DNS rouvert, l'erreur change : le nom se résout et c'est la connexion qui
expire. Le flux applicatif demande deux autorisations, parce que la connexion traverse deux
Pods isolés. La politique `client-vers-api` ouvre la sortie du client vers les Pods
`app=api`, et l'expérience montre qu'elle ne suffit pas : `api` est lui aussi isolé, en
entrée. Il faut la politique `api-depuis-client` pour que la requête arrive. La réponse
revient sans règle, parce que les paquets de retour d'une connexion autorisée passent
toujours.

Deux détails de l'expérience méritent d'être retenus. Le client appelle le Service sur le
port 80, mais les règles nomment le port 8080 et sélectionnent des Pods : dans ce
laboratoire, la politique est évaluée sur la destination réelle du paquet, le Pod, après la
traduction d'adresse du Service. La documentation ne fixe pas cet ordre entre filtrage
et réécriture : il dépend du plugin réseau, et il se vérifie sur chaque cluster. Et le
default-deny ne ferme que le namespace où il est posé : il faut en créer un dans chaque
namespace à protéger.

## Vérifie-le toi-même

Crée le serveur, son Service et le client, et vérifie que l'appel par nom fonctionne.

```bash
kubectl create namespace demo-net-deny
kubectl -n demo-net-deny create deployment api --replicas=1 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-net-deny expose deployment api --port=80 --target-port=8080
kubectl -n demo-net-deny run client --labels=role=client \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- /agnhost pause
kubectl -n demo-net-deny wait --for=condition=Ready pod --all --timeout=60s
kubectl -n demo-net-deny exec client -- curl -sS -m 5 http://api/hostname
```

- `-n demo-net-deny` : le namespace de l'expérience.
- `--replicas=1` : un seul Pod serveur.
- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `netexec` y lance un
  petit serveur HTTP et `pause` ne fait qu'attendre.
- `--` : ce qui suit est la commande du conteneur, et non plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du Pod visé.
- `--labels=role=client` : pose ce label sur le Pod créé.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : rend la main quand la condition est vraie ; `--all` : pour tous
  les Pods du namespace ; `--timeout=60s` : abandonne après une minute.
- `-sS` : curl n'affiche pas sa barre de progression, mais affiche les erreurs.
- `-m 5` : curl abandonne après cinq secondes.

```console
api-c4994b678-jlqsw
```

Ferme maintenant le namespace. Avant de relancer l'appel, prédis si le message d'erreur
parlera de connexion ou de résolution.

```bash
kubectl apply -n demo-net-deny -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: default-deny
spec:
  podSelector: {}
  policyTypes:
    - Ingress
    - Egress
EOF
kubectl -n demo-net-deny exec client -- curl -sS -m 5 http://api/hostname
kubectl -n demo-net-deny exec client -- nslookup -timeout=2 -retry=0 api.demo-net-deny.svc.cluster.local
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-timeout=2` : `nslookup` attend deux secondes la réponse du serveur.
- `-retry=0` : `nslookup` ne réessaie pas.

```console
networkpolicy.networking.k8s.io/default-deny created
curl: (28) Resolving timed out after 5001 milliseconds
command terminated with exit code 28
;; communications error to 10.96.0.10#53: timed out
;; no servers could be reached

command terminated with exit code 1
```

L'adresse `10.96.0.10` est celle du Service `kube-dns` : c'est la résolution qui échoue.
Rouvre le DNS pour tous les Pods du namespace, puis rejoue les deux commandes.

```bash
kubectl apply -n demo-net-deny -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: allow-dns
spec:
  podSelector: {}
  policyTypes:
    - Egress
  egress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
        - protocol: TCP
          port: 53
EOF
kubectl -n demo-net-deny exec client -- nslookup -timeout=2 -retry=0 api.demo-net-deny.svc.cluster.local
kubectl -n demo-net-deny exec client -- curl -sS -m 5 http://api/hostname
```

```console
networkpolicy.networking.k8s.io/allow-dns created
Server:		10.96.0.10
Address:	10.96.0.10#53

Name:	api.demo-net-deny.svc.cluster.local
Address: 10.96.96.187

curl: (28) Connection timed out after 5002 milliseconds
command terminated with exit code 28
```

Le nom se résout, et l'erreur est devenue « Connection timed out ». Ouvre la sortie du
client vers `api`, et constate que cela ne suffit pas.

```bash
kubectl apply -n demo-net-deny -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: client-vers-api
spec:
  podSelector:
    matchLabels:
      role: client
  policyTypes:
    - Egress
  egress:
    - to:
        - podSelector:
            matchLabels:
              app: api
      ports:
        - protocol: TCP
          port: 8080
EOF
kubectl -n demo-net-deny exec client -- curl -sS -m 5 http://api/hostname
```

```console
networkpolicy.networking.k8s.io/client-vers-api created
curl: (28) Connection timed out after 5002 milliseconds
command terminated with exit code 28
```

Ouvre enfin l'entrée du serveur, puis liste les quatre politiques du namespace.

```bash
kubectl apply -n demo-net-deny -f - <<'EOF'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: api-depuis-client
spec:
  podSelector:
    matchLabels:
      app: api
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector:
            matchLabels:
              role: client
      ports:
        - protocol: TCP
          port: 8080
EOF
kubectl -n demo-net-deny exec client -- curl -sS -m 5 http://api/hostname
kubectl -n demo-net-deny get networkpolicy
```

```console
networkpolicy.networking.k8s.io/api-depuis-client created
api-c4994b678-jlqsw
NAME                POD-SELECTOR   AGE
allow-dns           <none>         16s
api-depuis-client   app=api        2s
client-vers-api     role=client    9s
default-deny        <none>         36s
```

Tout le reste est resté fermé : le client ne joint plus l'API server du cluster.

```bash
kubectl -n demo-net-deny exec client -- \
  curl -sS -m 5 -k -o /dev/null -w '%{http_code}\n' https://kubernetes.default.svc/version
```

- `-k` : curl ne vérifie pas le certificat du serveur.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '%{http_code}\n'` : affiche le code HTTP, ici `000` puisque aucune réponse n'arrive.

```console
000
curl: (28) Connection timed out after 5002 milliseconds
command terminated with exit code 28
```

```bash
kubectl delete namespace demo-net-deny
```

## Idée reçue

« Le default-deny refuse, donc il passe avant les autres politiques, il faut gérer les
priorités. » Il n'y a ni refus ni priorité dans une NetworkPolicy. Le default-deny ne
contient aucune règle : son seul effet est de sélectionner tous les Pods, ce qui les isole.
Les autres politiques ajoutent des autorisations, et ce qui passe est l'union de toutes.
C'est pour cela que `allow-dns` fonctionne alors qu'elle a été créée après, et qu'elle
fonctionnerait de la même façon créée avant.

## Relances probables

- **Pourquoi ouvrir le port 53 en TCP aussi ?** Parce que le DNS utilise TCP quand la
  réponse est trop longue pour un datagramme UDP, et que la RFC 7766 demande à toute
  implémentation de prendre en charge les deux transports. Une règle limitée à UDP produit
  des pannes rares et difficiles à relier à la politique.
- **Ta règle DNS fonctionne-t-elle sur tous les clusters ?** Non, elle dépend de la façon
  dont le DNS est déployé. Avec NodeLocal DNSCache, les Pods interrogent un cache local au
  nœud, sur une adresse de portée locale et non sur les Pods CoreDNS : il faut regarder où
  part réellement la requête avant d'écrire la règle. Le diagnostic d'un DNS qui ne répond
  plus est déroulé dans [[dbg-dns-ne-resout-pas]].
- **Que reste-t-il d'ouvert après un default-deny ?** Le trafic venu du nœud qui héberge le
  Pod, donc les sondes du kubelet, comme le montre [[net-networkpolicy-defaut]]. Et tous
  les autres namespaces, que cette politique ne touche pas.
- **Comment autoriser un namespace entier plutôt qu'un Pod ?** Avec un `namespaceSelector`
  seul, dont la combinaison avec `podSelector` est le piège traité dans
  [[net-networkpolicy-selecteurs]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#default-deny-all-ingress-and-all-egress-traffic — Network Policies, section « Default deny all ingress and all egress traffic » : la politique au `podSelector` vide qui isole tous les Pods du namespace dans les deux sens.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#default-deny-all-egress-traffic — Network Policies, section « Default deny all egress traffic » : l'avertissement selon lequel un default-deny en sortie bloque aussi le DNS, qu'une politique séparée doit rouvrir.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#targeting-a-namespace-by-its-name — Network Policies, section « Targeting a Namespace by its name » : le label `kubernetes.io/metadata.name` posé par le control plane sur chaque namespace.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#the-two-sorts-of-pod-isolation — Network Policies, section « The two sorts of pod isolation » : une connexion doit être autorisée par la sortie de la source et par l'entrée de la destination, et le trafic de réponse est autorisé implicitement.
- #link https://www.rfc-editor.org/rfc/rfc7766.html — RFC 7766, DNS Transport over TCP : une implémentation DNS doit prendre en charge UDP et TCP.
- #link https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/ — Using NodeLocal DNSCache in Kubernetes Clusters : les Pods interrogent un agent de cache sur leur nœud, à une adresse de portée locale.
