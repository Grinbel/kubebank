---
id: svc-traffic-distribution
titre: "Comment garder le trafic d'un Service dans la zone du client, et quel risque prends-tu ?"
niveau: 4
tags: [service, topologie, zones, endpointslice]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury part d'une facture ou d'une latence : sur un cluster réparti en trois zones, les
deux tiers du trafic interne changent de zone. Il attend le champ `trafficDistribution`,
son mécanisme, et surtout la contrepartie. La réponse qui inquiète active le réglage sans
se demander où sont les Pods et d'où vient le trafic.

## Réponse en 30 secondes

Par défaut, un Service répartit entre tous ses Pods sans regarder où ils sont : avec trois
zones, deux connexions sur trois quittent la zone du client. Le champ
`trafficDistribution: PreferSameZone` demande de préférer les Pods de la zone du client.
Le contrôleur d'EndpointSlices inscrit alors, sur chaque adresse, une indication de zone,
et le kube-proxy de chaque nœud ne garde que les adresses indiquées pour sa propre zone.
Si la zone n'a aucun Pod prêt, il revient à tous les Pods du cluster : c'est une
préférence, pas une contrainte. Le risque est la surcharge. La répartition suit désormais
l'emplacement des clients et plus la capacité, donc il faut des Pods bien répartis entre
les zones et un trafic qui l'est aussi.

## Comprendre

Dans le laboratoire, les trois workers portent chacun un label de zone, `zone-a`, `zone-b`
et `zone-c`, et un Pod `web` tourne dans chaque zone. Un client placé en `zone-a` ouvre
trente connexions vers le Service. Sans réglage, elles se partagent en 11, 10 et 9 :
dix-neuf d'entre elles sortent de la zone. Dans un cloud, ce trafic entre zones est plus lent que le
trafic local, et il peut être facturé.

Le champ `trafficDistribution` du Service exprime une préférence de proximité. Avec la
valeur `PreferSameZone`, les trente connexions du même client arrivent toutes au Pod de
`zone-a`.

```diagram
type: blocks
caption: Le kube-proxy du nœud du client ne garde que les Pods indiqués pour sa zone. Les autres ne servent que si cette zone n'a plus aucun Pod prêt.
nodes:
  - {id: c, label: client, sub: "zone-a", at: [1, 2], style: ext}
  - {id: kp, label: règles du nœud, sub: "kube-proxy, zone-a", at: [2, 2]}
  - {id: pa, label: Pod web, sub: "indiqué pour zone-a", at: [3, 1], style: accent}
  - {id: pb, label: Pod web, sub: "indiqué pour zone-b", at: [3, 2]}
  - {id: pc, label: Pod web, sub: "indiqué pour zone-c", at: [3, 3]}
edges:
  - c -> kp
  - kp => pa: même zone
  - kp --> pb: repli
  - kp --> pc: repli
```

Le mécanisme tient en deux étapes, et aucune ne se passe dans le client. Le contrôleur
d'EndpointSlices connaît la zone de chaque Pod, par le label
`topology.kubernetes.io/zone` de son nœud. Quand le Service porte `PreferSameZone`, il
ajoute à chaque adresse un champ `hints`, une indication qui dit pour quelle zone cette
adresse doit servir. Le kube-proxy de chaque nœud connaît la zone de son propre nœud. Il
filtre alors la liste et ne programme que les adresses indiquées pour cette zone. Sur le
worker de `zone-a`, la chaîne du Service ne contient plus qu'une règle au lieu de trois.

Le filtrage a un repli. Si aucune adresse prête n'est indiquée pour la zone du nœud,
kube-proxy reprend toutes les adresses du cluster. Dans le laboratoire, quand le Pod de
`zone-a` échoue à sa readiness, les connexions du client se partagent aussitôt entre les
deux autres zones. C'est la différence avec `internalTrafficPolicy: Local`, qui jette le
trafic dans la même situation.

Ce repli ne se déclenche que sur l'absence de Pod, jamais sur la charge. Imagine que
`zone-a` héberge 80 % des clients et un tiers des Pods : ces Pods reçoivent 80 % du trafic
et saturent pendant que les autres zones sont au repos. La documentation le dit sans
détour : le réglage route vers la zone locale même si certains Pods reçoivent beaucoup
plus que d'autres. Deux précautions vont donc avec lui. Les Pods doivent être répartis
régulièrement entre les zones, par des contraintes de répartition topologique. Et si le
trafic est très inégal d'une zone à l'autre, un Deployment par zone, mis à l'échelle
séparément, donne à chaque zone la capacité qui correspond à sa charge.

Deux autres valeurs existent. `PreferSameNode` préfère d'abord le nœud du client, puis sa
zone, puis le cluster : elle convient à un service présent sur chaque nœud. `PreferClose`
est l'ancien nom de `PreferSameZone`, aujourd'hui déprécié. Une annotation plus ancienne,
`service.kubernetes.io/topology-mode: Auto`, vise le même but avec une heuristique fondée
sur les CPU de chaque zone, moins prévisible ; elle l'emporte si les deux sont présents.

## Vérifie-le toi-même

Vérifie les zones des nœuds, puis crée un Deployment qui place un Pod par zone et dont la
readiness dépend d'un fichier, avec un Service sans réglage particulier.

```bash
kubectl get nodes -L topology.kubernetes.io/zone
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
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: topology.kubernetes.io/zone
          whenUnsatisfiable: DoNotSchedule
          labelSelector:
            matchLabels:
              app: web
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
kubectl -n demo-svc get pods -o wide
```

- `-L topology.kubernetes.io/zone` : ajoute une colonne avec la valeur de ce label.
- `-n demo-svc` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-c` (de `sh`, dans le manifeste) : exécute la chaîne qui crée `/tmp/pret` puis lance le
  serveur.
- `--http-port=8080` : le port d'écoute du serveur agnhost.
- `-o wide` : ajoute l'adresse IP et le nœud.

```console
NAME                     STATUS   ROLES           AGE   VERSION   ZONE
kubebank-control-plane   Ready    control-plane   79m   v1.37.0   
kubebank-worker          Ready    <none>          79m   v1.37.0   zone-a
kubebank-worker2         Ready    <none>          79m   v1.37.0   zone-b
kubebank-worker3         Ready    <none>          79m   v1.37.0   zone-c
NAME                   READY   STATUS    RESTARTS   AGE   IP             NODE
web-655c48b4b6-4f2t4   1/1     Running   0          4s    10.244.3.185   kubebank-worker3
web-655c48b4b6-gn592   1/1     Running   0          4s    10.244.2.49    kubebank-worker
web-655c48b4b6-zq9zj   1/1     Running   0          4s    10.244.1.26    kubebank-worker2
```

Place un client en `zone-a`, sur `kubebank-worker`, et compte trente connexions par Pod.

```bash
kubectl -n demo-svc run client-a --image=registry.k8s.io/e2e-test-images/agnhost:2.53 \
  --overrides='{"spec":{"nodeName":"kubebank-worker"}}' --command -- /agnhost pause
kubectl -n demo-svc wait --for=condition=Ready pod/client-a
kubectl -n demo-svc exec client-a -- sh -c \
  'for i in $(seq 30); do curl -s -w "\n" http://web/hostname; done | sort | uniq -c'
```

- `--image=...` : l'image du Pod client.
- `--overrides='{"spec":{"nodeName":"kubebank-worker"}}'` : fixe le nœud du client, donc
  sa zone.
- `--command` : ce qui suit `--` remplace la commande de l'image.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `-s` : n'affiche ni progression ni erreur.
- `-w "\n"` : ajoute un retour à la ligne après chaque réponse.
- `-c` (de `uniq`) : préfixe chaque ligne distincte par son nombre d'occurrences.

```console
      9 web-655c48b4b6-4f2t4
     11 web-655c48b4b6-gn592
     10 web-655c48b4b6-zq9zj
```

Active la préférence de zone, puis lis les indications que le control plane vient
d'écrire dans l'EndpointSlice.

```bash
kubectl -n demo-svc patch service web -p '{"spec":{"trafficDistribution":"PreferSameZone"}}'
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web \
  -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{"  zone="}{.zone}{"  hints="}{.hints}{"\n"}{end}'
```

- `-p '...'` : le fragment JSON à fusionner dans le Service.
- `-l kubernetes.io/service-name=web` : ne garde que les EndpointSlices du Service `web`.
- `-o jsonpath='...'` : affiche pour chaque adresse sa zone et son champ `hints`.

```console
service/web patched
10.244.1.26  zone=zone-b  hints={"forZones":[{"name":"zone-b"}]}
10.244.3.185  zone=zone-c  hints={"forZones":[{"name":"zone-c"}]}
10.244.2.49  zone=zone-a  hints={"forZones":[{"name":"zone-a"}]}
```

Prédis la répartition des trente connexions suivantes, puis regarde ce que le kube-proxy
du nœud du client a gardé dans ses règles.

```bash
kubectl -n demo-svc exec client-a -- sh -c \
  'for i in $(seq 30); do curl -s -w "\n" http://web/hostname; done | sort | uniq -c'
docker exec kubebank-worker sh -c 'iptables-save -t nat | grep "demo-svc/web ->"'
```

- `-t nat` : limite la sortie à la table des traductions d'adresses.

```console
     30 web-655c48b4b6-gn592
-A KUBE-SVC-FEHBTLTKLH6I4UJH -m comment --comment "demo-svc/web -> 10.244.2.49:8080" -j KUBE-SEP-QATMTB5LBCG3ZQIF
```

Il ne reste qu'une règle de répartition, vers le Pod de `zone-a`. Fais maintenant échouer
la readiness de ce Pod, avec le nom du tien, attends une dizaine de secondes et recommence.

```bash
kubectl -n demo-svc exec web-655c48b4b6-gn592 -- rm /tmp/pret
sleep 10
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web \
  -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{"  zone="}{.zone}{"  ready="}{.conditions.ready}{"  hints="}{.hints}{"\n"}{end}'
kubectl -n demo-svc exec client-a -- sh -c \
  'for i in $(seq 30); do curl -s -w "\n" http://web/hostname; done | sort | uniq -c'
```

- `sleep 10` : laisse à la sonde le temps d'échouer trois fois, à deux secondes d'écart, et
  à kube-proxy celui de reprendre toutes les adresses.

```console
10.244.1.26  zone=zone-b  ready=true  hints={"forZones":[{"name":"zone-b"}]}
10.244.3.185  zone=zone-c  ready=true  hints={"forZones":[{"name":"zone-c"}]}
10.244.2.49  zone=zone-a  ready=false  hints=
     19 web-655c48b4b6-4f2t4
     11 web-655c48b4b6-zq9zj
```

L'adresse non prête a perdu son indication, plus aucune adresse n'est indiquée pour
`zone-a`, et le client est servi par les deux autres zones. Passe enfin à la préférence de
nœud et relis les indications.

```bash
kubectl -n demo-svc patch service web -p '{"spec":{"trafficDistribution":"PreferSameNode"}}'
kubectl -n demo-svc get endpointslices -l kubernetes.io/service-name=web \
  -o jsonpath='{range .items[*].endpoints[*]}{.addresses[0]}{"  zone="}{.zone}{"  ready="}{.conditions.ready}{"  hints="}{.hints}{"\n"}{end}'
```

```console
service/web patched
10.244.1.26  zone=zone-b  ready=true  hints={"forNodes":[{"name":"kubebank-worker2"}],"forZones":[{"name":"zone-b"}]}
10.244.3.185  zone=zone-c  ready=true  hints={"forNodes":[{"name":"kubebank-worker3"}],"forZones":[{"name":"zone-c"}]}
10.244.2.49  zone=zone-a  ready=false  hints=
```

Chaque adresse prête porte maintenant deux indications, une de nœud et une de zone, ce
qui donne à kube-proxy ses deux niveaux de repli.

```bash
kubectl delete namespace demo-svc
```

## Idée reçue

« Avec `PreferSameZone`, le trafic déborde vers les autres zones quand la zone locale est
surchargée. » Le repli ne regarde que la présence d'un Pod prêt, jamais sa charge. Un seul
Pod prêt dans la zone suffit à capter tout le trafic de cette zone, même s'il sature et
que dix Pods attendent ailleurs. Le réglage suppose donc une capacité déjà alignée sur le
trafic de chaque zone.

## Relances probables

- **Comment kube-proxy connaît-il sa zone ?** Par le label `topology.kubernetes.io/zone`
  de son nœud, celui que le laboratoire pose sur chaque worker. S'il ne trouve aucune
  adresse indiquée pour cette zone, il revient à toutes les adresses du cluster.
- **Que se passe-t-il si le Service porte aussi `internalTrafficPolicy: Local` ?** La
  politique stricte l'emporte sur la préférence pour le trafic interne : voir
  [[svc-traffic-policy]].
- **Comment garantir un Pod par zone ?** Par des contraintes de répartition topologique
  sur le Deployment, comme dans le manifeste de cette page, et un nombre de réplicas au
  moins égal au nombre de zones : voir [[sched-topology-spread]].
- **Où sont stockées les indications ?** Dans les EndpointSlices, à côté de l'état de
  chaque adresse : voir [[svc-endpointslice]].

## Ce qui distingue une réponse senior

Une réponse senior traite le réglage comme un arbitrage entre coût et résilience de
charge. Avant de l'activer, elle regarde la répartition réelle des clients par zone et
celle des Pods, parce que le réglage transforme un déséquilibre de placement en
déséquilibre de charge. Elle l'accompagne de contraintes de répartition topologique, et
elle sait que l'autoscaling sur une moyenne globale masque une zone saturée, d'où
l'intérêt d'un Deployment par zone quand le trafic est inégal. Elle connaît l'état des
valeurs : le champ est stable depuis la v1.33, `PreferSameZone` et `PreferSameNode` depuis
la v1.35, et `PreferClose` est déprécié. Elle distingue enfin préférence et contrainte :
`trafficDistribution` se replie, `internalTrafficPolicy: Local` jette.

## Sources

- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#traffic-distribution — Virtual IPs and Service Proxies, section « Traffic distribution control » : les valeurs `PreferSameZone`, `PreferSameNode` et `PreferClose`, le rôle des `hints` écrits par le contrôleur d'EndpointSlices, et le repli vers tout le cluster.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/#considerations-for-using-traffic-distribution-control — Virtual IPs and Service Proxies, section « Considerations for using traffic distribution control » : le risque de surcharge, les contraintes de répartition topologique et le Deployment par zone.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#traffic-distribution — Service, section « Traffic distribution control » : une préférence, par opposition aux garanties strictes des politiques de trafic.
- #link https://kubernetes.io/docs/concepts/services-networking/topology-aware-routing/ — Topology Aware Routing : l'annotation `service.kubernetes.io/topology-mode: Auto`, son heuristique et ses garde-fous, et les bénéfices attendus en latence et en coût.
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/#topology — EndpointSlices, section « Topology information » : les champs `nodeName` et `zone` de chaque adresse.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/ — Feature Gates : `ServiceTrafficDistribution` est stable depuis la v1.33 et `PreferSameTrafficDistribution` depuis la v1.35.
