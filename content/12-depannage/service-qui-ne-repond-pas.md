---
id: dbg-service-muet
titre: "Les Pods tournent mais le Service ne répond pas : quelle est ta liste de contrôle ?"
niveau: 2
tags: [depannage, service, endpointslice, readiness]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury attend une liste ordonnée, où chaque contrôle élimine un maillon entre le client
et le conteneur. Il veut entendre le mot EndpointSlice très tôt, parce que c'est l'objet
qui sépare les pannes de configuration des pannes de réseau. La réponse qui inquiète
commence par « je redémarre les Pods » ou par une capture de paquets.

## Réponse en 30 secondes

Je remonte du client vers le conteneur, en quatre contrôles. D'abord le nom : depuis un
Pod client, `nslookup` doit renvoyer l'adresse du Service. Ensuite les adresses :
`kubectl get endpointslices` me dit si le Service a trouvé des Pods. Une liste vide
désigne le sélecteur, que je compare aux labels des Pods. Des adresses présentes mais non
prêtes désignent la readiness probe. Puis le port : j'appelle un Pod directement sur son
adresse et sur le `targetPort` du Service, ce qui révèle un port faux ou une application
qui n'écoute pas. Si ces contrôles passent et que le Service ne répond toujours pas, je
regarde le réseau : une NetworkPolicy, puis kube-proxy sur le nœud.

## Comprendre

Dans le laboratoire, le Deployment `boutique` a deux Pods `Running` et prêts, et pourtant
`curl http://boutique/` échoue depuis un Pod client en zéro milliseconde. Le Service
cumule deux erreurs, puis en subira une troisième. Le symptôme est chaque fois le même,
une connexion refusée, et seul l'ordre des contrôles permet de les séparer.

```diagram
type: blocks
caption: Chaque contrôle élimine un maillon. Un « non » désigne la cause, un « oui » fait passer au contrôle suivant.
nodes:
  - {id: q1, label: "Le nom se résout ?", sub: "nslookup boutique", at: [1, 1]}
  - {id: c1, label: DNS, sub: "nom, namespace, CoreDNS", at: [2, 1], style: muted}
  - {id: q2, label: "Des adresses ?", sub: "get endpointslices", at: [1, 2], style: accent}
  - {id: c2, label: sélecteur, sub: "labels des Pods", at: [2, 2], style: muted}
  - {id: q3, label: "Adresses prêtes ?", sub: "colonne READY", at: [1, 3]}
  - {id: c3, label: readiness probe, sub: "describe pod", at: [2, 3], style: muted}
  - {id: q4, label: "Le Pod répond ?", sub: "curl IP:targetPort", at: [1, 4]}
  - {id: c4, label: targetPort, sub: "ou l'application", at: [2, 4], style: muted}
  - {id: q5, label: réseau, sub: "NetworkPolicy, kube-proxy", at: [1, 5]}
edges:
  - q1 -> q2: oui
  - q1 -> c1: non
  - q2 -> q3: oui
  - q2 -> c2: non
  - q3 -> q4: oui
  - q3 -> c3: non
  - q4 -> q5: oui
  - q4 -> c4: non
```

Un Service ne connaît pas ses Pods par leur nom. Il porte un sélecteur de labels, et un
contrôleur du control plane écrit dans un objet EndpointSlice l'adresse de chaque Pod qui
porte ces labels, avec le port visé et un état `ready`. kube-proxy, sur chaque nœud,
traduit cette liste en règles du noyau. L'EndpointSlice est donc le point de contrôle
central : il dit ce que le Service croit avoir derrière lui.

Le premier défaut du laboratoire est un sélecteur `app=boutik` alors que les Pods portent
`app=boutique`. Aucun Pod ne correspond, l'EndpointSlice est vide, et kube-proxy installe
sur chaque nœud une règle qui rejette toute connexion vers l'adresse du Service. C'est
pourquoi le client reçoit un refus immédiat plutôt qu'un délai d'attente.

Le deuxième défaut apparaît une fois le sélecteur corrigé. L'EndpointSlice contient alors
les deux adresses, mais sur le port 8000, alors que le serveur écoute sur 8080. Le
`targetPort` du Service est recopié tel quel, sans aucune vérification : Kubernetes ne
sait pas sur quel port ton processus écoute. La connexion arrive jusqu'au Pod et c'est le
noyau du Pod qui la refuse. L'appel direct d'un Pod sur les deux ports tranche en dix
secondes.

Le troisième défaut est une readiness probe qui échoue sur tous les Pods. Les adresses
restent dans l'EndpointSlice, mais marquées `ready: false`, et kube-proxy les ignore.
Avec zéro adresse prête, le Service est de nouveau rejeté, alors que chaque Pod répond
très bien quand on l'appelle directement. Ce cas trompe souvent, parce que la colonne
ENDPOINTS de `kubectl get endpointslices` affiche les adresses sans dire qu'elles ne sont
pas prêtes. La colonne READY de `kubectl get pods` le dit.

## Vérifie-le toi-même

Crée un Pod client, puis le Deployment et son Service fautif. La sonde de disponibilité
lit un fichier `/tmp/pret`, que tu pourras retirer pour la faire échouer.

```bash
kubectl -n demo-dbg run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl apply -n demo-dbg -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: boutique
spec:
  replicas: 2
  selector:
    matchLabels: {app: boutique}
  template:
    metadata:
      labels: {app: boutique}
    spec:
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command: ["sh", "-c", "touch /tmp/pret; exec /agnhost netexec --http-port=8080"]
        readinessProbe:
          exec:
            command: ["cat", "/tmp/pret"]
          periodSeconds: 2
---
apiVersion: v1
kind: Service
metadata:
  name: boutique
spec:
  selector: {app: boutik}
  ports:
  - port: 80
    targetPort: 8000
EOF
kubectl -n demo-dbg rollout status deployment/boutique
```

- `-n demo-dbg` : le namespace de travail, à créer avec `kubectl create namespace demo-dbg`.
- `run client --image=... -- pause` : crée un Pod nommé `client` avec l'image donnée par
  `--image` ; sa commande `pause` ne fait rien, il sert à lancer les tests.
- `-f -` : lit le manifeste sur l'entrée standard.
- `sh -c` : fait exécuter la chaîne par le shell ; `--http-port=8080` est le port d'écoute
  du serveur de test.

Appelle le Service depuis le client, puis passe au premier contrôle, le nom.

```bash
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://boutique/hostname
kubectl -n demo-dbg exec client -- nslookup boutique
```

- `exec client --` : exécute dans le Pod `client` la commande placée après `--`.
- `-sS` : curl n'affiche pas sa barre de progression mais affiche les erreurs.
- `--max-time 5` : curl abandonne après cinq secondes.

```console
curl: (7) Failed to connect to boutique port 80 after 0 ms: Could not connect to server
command terminated with exit code 7
Name:	boutique.demo-dbg.svc.cluster.local
Address: 10.96.122.188
```

Le nom se résout : le DNS est hors de cause. Deuxième contrôle, les adresses. Prédis ce
que contient l'EndpointSlice.

```bash
kubectl -n demo-dbg get endpointslices -l kubernetes.io/service-name=boutique
kubectl -n demo-dbg get service boutique -o wide
kubectl -n demo-dbg get pods -l app=boutique --show-labels
```

- `-l kubernetes.io/service-name=boutique` : les EndpointSlices d'un Service portent ce label.
- `-o wide` : ajoute la colonne SELECTOR du Service.
- `--show-labels` : ajoute les labels de chaque Pod.

```console
NAME             ADDRESSTYPE   PORTS     ENDPOINTS   AGE
boutique-gss4d   IPv4          <unset>   <unset>     1s
NAME       TYPE        CLUSTER-IP      EXTERNAL-IP   PORT(S)   AGE   SELECTOR
boutique   ClusterIP   10.96.122.188   <none>        80/TCP    1s    app=boutik
NAME                        READY   STATUS    RESTARTS   AGE   LABELS
boutique-55ddf4d9c7-d8m2k   1/1     Running   0          1s    app=boutique,pod-template-hash=55ddf4d9c7,topology.kubernetes.io/zone=zone-b
boutique-55ddf4d9c7-q6zdn   1/1     Running   0          1s    app=boutique,pod-template-hash=55ddf4d9c7,topology.kubernetes.io/zone=zone-c
```

Aucune adresse, et le sélecteur `app=boutik` ne correspond à aucun label. Corrige-le et
relis l'EndpointSlice.

```bash
kubectl -n demo-dbg set selector service boutique app=boutique
kubectl -n demo-dbg get endpointslices -l kubernetes.io/service-name=boutique
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://boutique/hostname
```

- `set selector service boutique app=boutique` : remplace le sélecteur du Service.

```console
service/boutique selector updated
NAME             ADDRESSTYPE   PORTS   ENDPOINTS                  AGE
boutique-gss4d   IPv4          8000    10.244.3.100,10.244.1.15   15s
curl: (7) Failed to connect to boutique port 80 after 1 ms: Could not connect to server
```

Deux adresses, et toujours un refus. Les Pods sont prêts, donc le troisième contrôle
passe. Quatrième contrôle : appelle un Pod directement, sur le port de l'EndpointSlice
puis sur celui du serveur.

```bash
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://10.244.1.15:8000/hostname
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://10.244.1.15:8080/hostname
```

```console
curl: (7) Failed to connect to 10.244.1.15 port 8000 after 0 ms: Could not connect to server
boutique-55ddf4d9c7-d8m2k
```

Le Pod répond sur 8080 et refuse sur 8000 : le `targetPort` est faux. Corrige-le.

```bash
kubectl -n demo-dbg patch service boutique --type=json \
  -p '[{"op":"replace","path":"/spec/ports/0/targetPort","value":8080}]'
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://boutique/hostname
```

- `--type=json` : le correctif est une liste d'opérations JSON Patch.
- `-p '[...]'` : remplace la valeur du champ `targetPort` du premier port.

```console
service/boutique patched
boutique-55ddf4d9c7-q6zdn
```

Le Service répond. Provoque la troisième panne en retirant le fichier que lit la sonde,
dans les deux Pods, dont tu adaptes les noms.

```bash
kubectl -n demo-dbg exec boutique-55ddf4d9c7-d8m2k -- rm /tmp/pret
kubectl -n demo-dbg exec boutique-55ddf4d9c7-q6zdn -- rm /tmp/pret
```

Dix secondes plus tard, rappelle le Service et relis les deux témoins.

```bash
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://boutique/hostname
kubectl -n demo-dbg get pods -l app=boutique
kubectl -n demo-dbg get endpointslices -l kubernetes.io/service-name=boutique \
  -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{" ready="}{.conditions.ready}{"\n"}{end}'
```

- `-o jsonpath='{range ...}{end}'` : affiche, pour chaque adresse de l'EndpointSlice, sa
  condition `ready`.

```console
curl: (7) Failed to connect to boutique port 80 after 0 ms: Could not connect to server
NAME                        READY   STATUS    RESTARTS   AGE
boutique-55ddf4d9c7-d8m2k   0/1     Running   0          72s
boutique-55ddf4d9c7-q6zdn   0/1     Running   0          72s
10.244.3.100 ready=false
10.244.1.15 ready=false
```

Les adresses existent mais aucune n'est prête. Regarde ce que kube-proxy a programmé sur
un nœud pour ce Service.

```bash
docker exec kubebank-worker iptables-save | grep 'demo-dbg/boutique'
```

- `docker exec kubebank-worker` : exécute la commande dans le nœud du laboratoire.
- `iptables-save` : affiche toutes les règles iptables du nœud, que `grep` filtre sur le
  nom du Service.

```console
-A KUBE-SERVICES -d 10.96.122.188/32 -p tcp -m comment --comment "demo-dbg/boutique has no endpoints" -m tcp --dport 80 -j REJECT --reject-with icmp-port-unreachable
```

La règle `REJECT` explique le refus en zéro milliseconde. Remets le fichier, vérifie que
le Service répond, puis nettoie.

```bash
kubectl -n demo-dbg exec boutique-55ddf4d9c7-d8m2k -- touch /tmp/pret
kubectl -n demo-dbg exec boutique-55ddf4d9c7-q6zdn -- touch /tmp/pret
kubectl -n demo-dbg exec client -- curl -sS --max-time 5 http://boutique/hostname
kubectl -n demo-dbg delete deployment,service boutique
kubectl -n demo-dbg delete pod client
```

```console
boutique-55ddf4d9c7-q6zdn
```

## Idée reçue

« Si les Pods sont `Running`, le Service fonctionne. » `Running` dit seulement que le
conteneur a démarré. Dans l'expérience, les deux Pods sont `Running` pendant les trois
pannes. Le Service dépend de trois autres choses : un sélecteur qui correspond aux labels,
un `targetPort` où le processus écoute, et une readiness probe qui réussit.

## Relances probables

- **`nslookup` échoue alors que le Service existe. Que regardes-tu ?** Le namespace
  d'abord : depuis un autre namespace, le nom court ne se résout pas, il faut
  `boutique.demo-dbg`. Si même `kubernetes.default` ne se résout pas, le problème est le
  DNS du cluster, traité dans [[dbg-dns-ne-resout-pas]].
- **Un client reçoit un délai d'attente au lieu d'un refus. Qu'est-ce que cela change ?**
  Un refus immédiat vient d'une règle `REJECT` ou d'un port fermé : le paquet est arrivé
  quelque part. Un délai d'attente signifie que le paquet est jeté en silence, ce qui
  oriente vers une NetworkPolicy ou un pare-feu entre les nœuds.
- **Le Service répond une fois sur deux.** Une partie des adresses prêtes ne répond pas
  vraiment : un Pod sans readiness probe est déclaré prêt dès que son conteneur démarre.
  J'appelle chaque adresse de l'EndpointSlice directement pour trouver le Pod fautif.
- **Par quoi commences-tu avant même le Service ?** Par l'état des Pods, selon
  [[dbg-methode]].

## Sources

- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/#does-the-service-work-by-dns-name — Debug Services, section « Does the Service work by DNS name? » : le contrôle du nom depuis un Pod, avec et sans le namespace.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/#does-the-service-have-any-endpointslices — Debug Services, section « Does the Service have any EndpointSlices? » : une liste vide renvoie au sélecteur et aux labels des Pods.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/#are-the-pods-working — Debug Services, section « Are the Pods working? » : appeler chaque Pod directement sur son adresse et son port.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/debug-service/#is-the-kube-proxy-working — Debug Services, section « Is the kube-proxy working? » : le dernier contrôle, sur le nœud.
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/#conditions — EndpointSlices, section « Conditions » : le sens des conditions `ready`, `serving` et `terminating` d'une adresse.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service — Service, section « Defining a Service » : `targetPort` désigne le port du Pod et vaut `port` par défaut.
