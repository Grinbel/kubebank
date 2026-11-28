---
id: svc-types
titre: "ClusterIP, NodePort, LoadBalancer, ExternalName : quelle différence, et quand utilises-tu chacun ?"
niveau: 1
tags: [service, clusterip, nodeport, loadbalancer]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury attend que tu classes les types par la question « d'où le client arrive-t-il ? »,
et que tu saches qu'ils s'emboîtent. La réponse qui inquiète récite quatre définitions sans
dire qu'un LoadBalancer contient un NodePort, ni que Kubernetes ne fournit pas lui-même le
load balancer.

## Réponse en 30 secondes

Le type dit d'où le Service est joignable. ClusterIP, le type par défaut, donne une adresse
virtuelle interne : seuls les Pods et les nœuds du cluster l'atteignent. NodePort ajoute un
port, le même sur chaque nœud, entre 30000 et 32767 par défaut : tout ce qui peut joindre
un nœud peut joindre le Service. LoadBalancer ajoute encore un load balancer externe, que
le cluster demande au fournisseur de cloud et qui renvoie vers ce port de nœud. Les trois
s'emboîtent, chacun contient le précédent. ExternalName est à part : c'est un alias DNS, un
enregistrement CNAME vers un nom extérieur, sans adresse virtuelle ni redirection. En
pratique, ClusterIP sert au trafic interne, et le HTTP entrant passe par un seul
LoadBalancer placé devant un Ingress ou une Gateway.

## Comprendre

Dans le laboratoire, quatre Services pointent vers le même Deployment `web`, ou vers
l'extérieur pour le dernier :

```console
NAME          TYPE           CLUSTER-IP      EXTERNAL-IP     PORT(S)        AGE
doc           ExternalName   <none>          kubernetes.io   <none>         2s
web-interne   ClusterIP      10.96.166.126   <none>          80/TCP         8s
web-lb        LoadBalancer   10.96.110.75    <pending>       80:32477/TCP   4s
web-noeud     NodePort       10.96.118.21    <none>          80:30080/TCP   6s
```

Ce tableau contient déjà la réponse. Le Service NodePort a une ClusterIP. Le Service
LoadBalancer a une ClusterIP et un port de nœud, `32477`. Chaque type ajoute une porte
d'entrée devant celles du type précédent, et toutes mènent aux mêmes Pods.

```diagram
type: blocks
caption: Trois portes d'entrée vers les mêmes Pods. Un Service NodePort garde sa ClusterIP, un Service LoadBalancer garde son port de nœud et sa ClusterIP.
nodes:
  - {id: c1, label: Internet, at: [1, 1], style: ext}
  - {id: lb, label: load balancer externe, sub: "type LoadBalancer", at: [2, 1]}
  - {id: c2, label: réseau des nœuds, at: [1, 2], style: ext}
  - {id: np, label: port de chaque nœud, sub: "type NodePort, :30080", at: [2, 2]}
  - {id: pods, label: Pods web, sub: "port 8080", at: [3, 2], style: accent}
  - {id: c3, label: Pod du cluster, at: [1, 3], style: ext}
  - {id: cip, label: ClusterIP, sub: "10.96.118.21:80", at: [2, 3]}
edges:
  - c1 -> lb
  - lb -> np: renvoie vers
  - c2 -> np
  - np -> pods
  - c3 -> cip
  - cip -> pods
```

**ClusterIP** est le type par défaut. L'adresse est prise dans la plage des Services et n'a
de sens que dans le cluster, parce que ce sont les règles posées par kube-proxy sur les
nœuds qui la font fonctionner. C'est le bon choix pour tout ce qui se parle à l'intérieur :
un backend, une base, un cache.

NodePort demande en plus au control plane de réserver un port, pris par défaut entre 30000
et 32767. Chaque nœud redirige alors ce port vers les Pods du Service, y compris un nœud qui
n'héberge aucun de ces Pods. Le type sert quand tu fournis toi-même la répartition devant
les nœuds, ou pour un accès de test. Il t'oblige à connaître les adresses des nœuds et à
ouvrir une plage de ports, ce qui le rend rare en production.

LoadBalancer ajoute une demande adressée à l'extérieur. Kubernetes ne contient pas de load
balancer : un contrôleur du fournisseur de cloud, le cloud-controller-manager, voit le
Service, crée un load balancer chez le fournisseur, le configure pour viser le port de
nœud, puis écrit l'adresse obtenue dans `status.loadBalancer`. Le laboratoire tourne sur
kind, sans fournisseur. Personne ne traite donc la demande, et la colonne `EXTERNAL-IP`
reste à `<pending>` indéfiniment. Le Service fonctionne quand même par ses deux autres
portes.

ExternalName ne ressemble aux autres que par son nom. Il ne sélectionne aucun Pod, et il
n'a ni ClusterIP, ni règle sur les nœuds. Le DNS du cluster répond à
`doc.demo-svc.svc.cluster.local` par un CNAME, c'est-à-dire un alias, vers
`kubernetes.io`. Il sert à donner un nom interne stable à une dépendance externe, par exemple une base managée. Sa limite est que le client se
connecte avec le nom interne : un serveur HTTP reçoit un en-tête `Host` qu'il ne connaît
pas, et un serveur TLS présente un certificat qui ne correspond pas au nom demandé.

## Vérifie-le toi-même

Crée le Deployment, puis un Service de chaque type. Le NodePort est fixé à `30080` parce
que le laboratoire publie ce port du nœud control plane sur `127.0.0.1:18080` de ta machine.
Si un autre Service du cluster occupe déjà ce port, la création de `web-noeud` échoue avec
« provided port is already allocated » : supprime ce Service ou choisis un autre port.

```bash
kubectl create namespace demo-svc
kubectl -n demo-svc create deployment web --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-svc rollout status deployment/web
kubectl -n demo-svc expose deployment web --name=web-interne --port=80 --target-port=8080
```

- `-n demo-svc` : le namespace de travail.
- `--replicas=2` : deux Pods.
- `--image=...` : l'image de test agnhost, dont la commande `netexec` est un serveur HTTP.
- `--` : sépare les options de `kubectl` de la commande du conteneur.
- `--http-port=8080` : le port d'écoute du serveur.
- `--name=web-interne` : le nom du Service, différent de celui du Deployment.
- `--port=80` : le port du Service.
- `--target-port=8080` : le port des Pods.

```bash
kubectl -n demo-svc apply -f - <<'EOF'
apiVersion: v1
kind: Service
metadata:
  name: web-noeud
spec:
  type: NodePort
  selector:
    app: web
  ports:
    - port: 80
      targetPort: 8080
      nodePort: 30080
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```bash
kubectl -n demo-svc expose deployment web --name=web-lb --type=LoadBalancer \
  --port=80 --target-port=8080
kubectl -n demo-svc create service externalname doc --external-name=kubernetes.io
kubectl -n demo-svc get services
```

- `--type=LoadBalancer` : le type demandé, à la place de ClusterIP.
- `--external-name=kubernetes.io` : le nom DNS extérieur vers lequel l'alias pointe.

La sortie est le tableau placé au début de « Comprendre ». Avant de lancer la commande
suivante, prédis lequel des Services répond sur `127.0.0.1:18080`, depuis ta machine et
donc hors du cluster.

```bash
curl -s http://127.0.0.1:18080/hostname; echo
```

- `-s` : n'affiche ni progression ni message d'erreur.

```console
web-65fdcb68bd-7p9j4
```

C'est `web-noeud` qui a répondu, par le port 30080 du nœud. Regarde maintenant ce que le
Service LoadBalancer a obtenu, puis essaie son port de nœud, en remplaçant `32477` par le
tien et l'adresse par celle de ton nœud `kubebank-worker`, que donne la colonne
`INTERNAL-IP` de `kubectl get node kubebank-worker -o wide`.

```bash
kubectl -n demo-svc get service web-lb -o jsonpath='{.status}{"\n"}'
docker exec kubebank-worker curl -s http://172.20.0.3:32477/hostname; echo
```

- `-o jsonpath='{.status}{"\n"}'` : n'affiche que le champ `status`, suivi d'un retour à la
  ligne.

```console
{"loadBalancer":{}}
web-65fdcb68bd-6ghjf
```

Le champ `status.loadBalancer` est vide : aucun contrôleur n'y a écrit d'adresse. La
partie NodePort du même Service répond pourtant. Termine par la ClusterIP et par l'alias,
depuis un Pod.

```bash
kubectl -n demo-svc run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client
kubectl -n demo-svc exec client -- curl -s http://web-interne/hostname; echo
kubectl -n demo-svc exec client -- dig +noall +answer doc.demo-svc.svc.cluster.local
```

- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `+noall +answer` (de `dig`) : masque tout sauf la section des réponses.

```console
web-65fdcb68bd-6ghjf
doc.demo-svc.svc.cluster.local.	30 IN	CNAME	kubernetes.io.
kubernetes.io.		30	IN	A	15.197.167.90
kubernetes.io.		30	IN	A	3.33.186.135
```

La première ligne de `dig` est l'alias servi par le DNS du cluster. Les deux suivantes
sont la résolution du nom extérieur, que le cluster a seulement relayée.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Il faut un Service LoadBalancer par application exposée. » Chaque Service LoadBalancer
fait créer un load balancer distinct chez le fournisseur, avec sa propre adresse à gérer.
Pour du HTTP, on en crée un seul devant un contrôleur d'Ingress ou une Gateway, qui route
ensuite par nom d'hôte et par chemin vers des Services ClusterIP. Le type LoadBalancer par
application reste justifié pour un protocole qui n'est pas du HTTP.

## Relances probables

- **Que se passe-t-il avec un Service LoadBalancer sur un cluster sans fournisseur de
  cloud ?** Il reste en `<pending>`, mais sa ClusterIP et son port de nœud fonctionnent. Sur
  du bare metal, on installe un contrôleur qui joue le rôle du fournisseur, par exemple
  MetalLB.
- **Peut-on choisir le numéro du NodePort ?** Oui, par le champ `nodePort`, à condition de
  rester dans la plage configurée et que le port soit libre, sinon la création échoue :
  voir [[svc-ports]].
- **Et un Service headless, c'est un cinquième type ?** Non, c'est un Service de type
  ClusterIP dont le champ `clusterIP` vaut `None` : voir [[svc-headless]].
- **Le client garde-t-il son adresse IP en passant par un NodePort ?** Pas par défaut :
  voir [[svc-traffic-policy]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/service/#publishing-services-service-types — Service, section « Service type » : les quatre types, ClusterIP par défaut, et l'emboîtement des types.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#type-nodeport — Service, section « type: NodePort » : la plage 30000-32767 par défaut, le même port sur chaque nœud.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#loadbalancer — Service, section « type: LoadBalancer » : la création asynchrone par le fournisseur, le champ `status.loadBalancer`, le renvoi vers le port de nœud par le cloud-controller-manager.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#externalname — Service, section « type: ExternalName » : l'enregistrement CNAME, l'absence de proxy, la mise en garde sur HTTP et TLS.
- #link https://kubernetes.io/docs/concepts/services-networking/ingress/ — Ingress : un point d'entrée HTTP unique qui route vers plusieurs Services.
- #link https://metallb.io/ — MetalLB : une implémentation de load balancer pour les clusters bare metal, qui ne disposent pas de fournisseur de cloud.
