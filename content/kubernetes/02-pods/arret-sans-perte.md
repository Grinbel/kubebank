---
id: pod-arret-sans-perte
titre: "Pendant un rolling update, quelques requêtes échouent : pourquoi, et comment arrêter un Pod sans en perdre ?"
niveau: 4
tags: [pod, terminaison, prestop, endpointslice]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury cherche la course entre deux chemins que rien ne synchronise : l'arrêt du
conteneur par le kubelet et le retrait du Pod des règles réseau de chaque nœud. La
réponse qui l'inquiète est « Kubernetes retire le Pod du Service avant de l'arrêter » :
elle suppose un ordre que le système ne garantit pas.

## Réponse en 30 secondes

Quand un Pod est supprimé, deux choses partent en parallèle. Le kubelet envoie SIGTERM
au conteneur. De son côté, le control plane marque l'adresse du Pod comme non prête, puis
le kube-proxy de chaque nœud réécrit ses règles. Si l'application cesse d'écouter dès
SIGTERM, des nœuds lui envoient encore du trafic pendant un court instant, et ces
requêtes échouent. La correction a trois parties. Un hook `preStop` qui attend quelques
secondes, pour que l'application serve encore pendant que les règles se mettent à jour.
Une application qui, à SIGTERM, termine ses requêtes en cours avant de sortir. Et un
délai de grâce supérieur à la somme des deux.

## Comprendre

Dans le laboratoire, un client envoie 3000 requêtes à un Service, l'adresse stable qui
répartit le trafic entre les Pods d'une application, ici trois copies identiques, les
réplicas, gérées par un Deployment. Pendant ce temps, `kubectl rollout restart` déclenche
un rolling update : le Deployment remplace progressivement ses Pods par de nouveaux, et
chaque ancien Pod est supprimé. Sans précaution, deux essais ont donné 4 et 9
échecs, surtout des connexions refusées. Avec un hook `preStop` de cinq secondes sur les
mêmes Pods, trois essais ont donné 1, 0 et 1 échec, tous des délais dépassés, alors que
deux essais sans aucun rollout n'en ont donné aucun. Rien d'autre n'a changé entre les essais : ni l'image,
ni le nombre de réplicas, ni la stratégie de déploiement.

```diagram
type: sequence
caption: Deux chemins partent du même événement. Le conteneur reçoit SIGTERM à l'étape 3, alors que kube-proxy ne retire le Pod de ses règles qu'après l'étape 5. Entre les deux, le trafic arrive sur un processus arrêté.
actors: [kube-apiserver, kubelet, application, contrôleur, kube-proxy]
steps:
  - "kube-apiserver -> kubelet: watch : Pod en cours de suppression"
  - "kube-apiserver -> contrôleur: watch : Pod en cours de suppression"
  - "kubelet => application: SIGTERM : elle cesse d'écouter"
  - "note kube-proxy: ses règles visent encore ce Pod"
  - "contrôleur -> kube-apiserver: EndpointSlice : ready = false"
  - "kube-apiserver -> kube-proxy: watch : EndpointSlice modifié"
  - "note kube-proxy: réécrit les règles du nœud"
```

La suppression inscrit une date limite dans l'objet Pod, et deux composants réagissent à
ce même changement, chacun de son côté. Le kubelet, l'agent qui fait tourner les Pods sur
chaque nœud, commence l'arrêt local : hook `preStop`, une action exécutée avant l'arrêt,
s'il existe, puis SIGTERM. Le contrôleur d'EndpointSlices, lui, met à jour la
liste des adresses du Service. Un EndpointSlice est l'objet qui contient cette liste, et
chaque adresse y porte trois conditions. Pour un Pod en cours d'arrêt, `terminating`
passe à vrai et `ready` passe à faux, pendant que `serving` continue de refléter la
readiness réelle du Pod.

Le trafic ne s'arrête pas pour autant. kube-proxy, l'agent qui traduit les Services en
règles réseau sur chaque nœud, suit les EndpointSlices par un watch, une connexion ouverte
par laquelle l'API server lui envoie chaque changement. Le trafic s'arrête quand le
kube-proxy de chaque nœud a reçu la modification et réécrit ses règles. Ce second chemin est plus long
que le premier, puisqu'il passe par une écriture dans l'API puis par un second watch, et
il se répète sur tous les nœuds. Il aboutit donc souvent après SIGTERM. Dans
l'intervalle, une nouvelle connexion dirigée vers le Pod trouve un port fermé ou une
adresse qui ne répond plus. Le client de la démonstration a surtout reçu des
connexions refusées.

Aucun réglage ne supprime ce délai, il faut donc le couvrir. Le hook `preStop` retarde
SIGTERM : pendant qu'il attend, l'application écoute toujours, et les requêtes que des
règles périmées lui envoient encore reçoivent une réponse. Si sa durée couvre la
propagation, plus aucun nœud n'envoie de nouvelle connexion quand il se termine, et
l'application peut s'arrêter sans témoin. Cette durée se mesure, elle ne se garantit pas.

Le hook ne règle que les nouvelles connexions. Une requête déjà en cours au moment de
SIGTERM dépend de l'application : si elle sort immédiatement, la requête est coupée.
L'application doit donc cesser d'accepter de nouvelles connexions, finir les requêtes en
cours, puis sortir. Dans le laboratoire, une requête de quatre secondes lancée juste
avant la suppression aboutit grâce aux cinq secondes du hook ; sans lui, curl rapporte
une réponse vide, parce que le serveur de démonstration sort dès SIGTERM.

Le tout doit tenir dans `terminationGracePeriodSeconds`, le délai de grâce au-delà duquel
le kubelet tue le conteneur par SIGKILL, puisque le compte à rebours démarre à la
suppression. Avec un hook de cinq secondes et des requêtes qui durent
jusqu'à vingt secondes, les trente secondes par défaut suffisent à peine.

## Vérifie-le toi-même

Crée un Deployment de trois réplicas, son Service et un Pod client.

```bash
kubectl create namespace demo-pod-drain
kubectl -n demo-pod-drain create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-pod-drain expose deployment web --port=80 --target-port=8080
kubectl -n demo-pod-drain run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-pod-drain rollout status deployment/web
kubectl -n demo-pod-drain wait --for=condition=Ready pod/client --timeout=60s
```

- `-n demo-pod-drain` : le namespace de la démonstration.
- `--replicas=3` : trois Pods derrière le Service.
- `--image=...` : l'image agnhost ; `--` introduit la commande du conteneur, et
  `--http-port=8080` est le port d'écoute de son serveur `netexec`.
- `--port=80` : le port du Service ; `--target-port=8080` : le port des Pods.
- `--for=condition=Ready` : attend que le client soit prêt ; `--timeout=60s` : abandonne
  après une minute.

Dans un second terminal, lance 3000 requêtes à la suite depuis le client. La commande
affiche à la fin le nombre de requêtes par code de sortie de curl.

```bash
kubectl -n demo-pod-drain exec client -- sh -c 'for i in $(seq 1 3000); do curl -s -o /dev/null --max-time 1 http://web/hostname; echo $?; done | sort | uniq -c'
```

- `-s` : curl n'affiche pas sa progression ; `-o /dev/null` : il jette la réponse ;
  `--max-time 1` : il abandonne après une seconde.
- `echo $?` : affiche le code de sortie de curl, 0 pour un succès.
- `uniq -c` : compte les lignes identiques, une fois triées par `sort`.

Trois secondes plus tard, dans le premier terminal, remplace tous les Pods. Prédis le
nombre d'échecs.

```bash
kubectl -n demo-pod-drain rollout restart deployment/web
```

```console
   2996 0
      1 28
      3 7
```

Quatre requêtes ont échoué dans ce relevé, neuf dans un second essai : le nombre varie
d'un essai à l'autre. Le code 7 de curl signifie que la connexion a été refusée, le code
28 que le délai d'une seconde a expiré. Ajoute maintenant un hook `preStop` de cinq
secondes, et attends que les Pods aient été remplacés.

```bash
kubectl -n demo-pod-drain patch deployment web -p '{"spec":{"template":{"spec":{"containers":[{"name":"agnhost","lifecycle":{"preStop":{"sleep":{"seconds":5}}}}]}}}}'
kubectl -n demo-pod-drain rollout status deployment/web
sleep 10
```

- `-p '...'` : le fragment à fusionner dans le Deployment, ici un champ `lifecycle`
  ajouté au conteneur nommé `agnhost`.

Relance la même boucle de 3000 requêtes dans le second terminal, puis le même
`kubectl rollout restart` dans le premier.

```console
   2999 0
      1 28
```

Les connexions refusées ont disparu. Il reste un délai dépassé, et trois essais ont donné
1, 0 puis 1 échec de ce type. La même boucle lancée deux fois sans aucun rollout n'en a
relevé aucun : ces délais naissent donc pendant le remplacement des Pods, et le hook ne
les supprime pas tous. Regarde ce que le Service sait d'un Pod pendant son `preStop`. Réduis le
Deployment à un réplica, puis note le nom du Pod restant.

```bash
kubectl -n demo-pod-drain scale deployment web --replicas=1
sleep 10
kubectl -n demo-pod-drain get pods -l app=web -o wide
```

- `--replicas=1` : ne garde qu'un Pod, pour que la requête suivante lui soit destinée.
- `-l app=web` : ne liste que les Pods du Deployment ; `-o wide` : ajoute l'adresse et
  le nœud.

```console
deployment.apps/web scaled
NAME                   READY   STATUS    RESTARTS   AGE   IP             NODE               NOMINATED NODE   READINESS GATES
web-7d45d786dc-4db87   1/1     Running   0          28s   10.244.3.216   kubebank-worker3   <none>           <none>
```

Dans le second terminal, lance une requête qui dure quatre secondes.

```bash
kubectl -n demo-pod-drain exec client -- curl -s --max-time 10 'http://web/shell?cmd=sleep%204%3B%20echo%20fini'
```

- `/shell?cmd=...` : fait exécuter une commande par le serveur `netexec` avant de
  répondre, ici `sleep 4; echo fini` avec ses espaces et son point-virgule encodés.

Dans la seconde qui suit, supprime le Pod depuis le premier terminal et lis
l'EndpointSlice du Service. Remplace le nom du Pod par le tien.

```bash
kubectl -n demo-pod-drain delete pod web-7d45d786dc-4db87 --wait=false
kubectl -n demo-pod-drain get endpointslices -l kubernetes.io/service-name=web \
  -o jsonpath='{range .items[*].endpoints[*]}{.targetRef.name}{"  "}{.conditions}{"\n"}{end}'
```

- `--wait=false` : rend la main sans attendre la disparition du Pod.
- `-l kubernetes.io/service-name=web` : les EndpointSlices du Service `web`.
- `-o jsonpath='...'` : pour chaque adresse, le Pod visé et ses trois conditions.

```console
pod "web-7d45d786dc-4db87" deleted from demo-pod-drain namespace
web-7d45d786dc-4db87  {"ready":false,"serving":true,"terminating":true}
```

Le Pod n'est plus `ready` pour le Service alors qu'il sert encore. Le second terminal le
confirme : la requête lancée avant la suppression a reçu sa réponse.

```console
{"output":"fini\n"}
```

Retire maintenant le hook, attends le remplacement des Pods, puis refais la même
expérience avec le Pod restant. La commande affiche cette fois le code de sortie de curl.

```bash
kubectl -n demo-pod-drain patch deployment web --type=json \
  -p '[{"op":"remove","path":"/spec/template/spec/containers/0/lifecycle"}]'
kubectl -n demo-pod-drain rollout status deployment/web
kubectl -n demo-pod-drain get pods -l app=web
kubectl -n demo-pod-drain exec client -- sh -c "curl -s --max-time 10 'http://web/shell?cmd=sleep%204%3B%20echo%20fini'; echo code=\$?"
```

- `--type=json` : le fragment est une liste d'opérations, ici la suppression du champ
  `lifecycle` du premier conteneur.
- `echo code=\$?` : affiche le code de sortie de curl ; la barre oblique empêche ton shell
  local de remplacer `$?` avant l'envoi.

Dans la seconde qui suit, supprime le Pod listé avec `--wait=false`, comme plus haut.

```console
code=52
```

Le code 52 de curl signifie que le serveur a fermé la connexion sans rien répondre : sans
hook, le processus a reçu SIGTERM en pleine requête et il est sorti aussitôt.

```bash
kubectl delete namespace demo-pod-drain
```

## Idée reçue

« Il suffit que la readiness probe échoue pendant l'arrêt. » La readiness n'a pas à
intervenir : dès la suppression, l'adresse du Pod passe à `ready: false` dans
l'EndpointSlice, sonde ou pas. Le problème n'est pas de signaler l'arrêt, c'est le temps
que ce signal met à atteindre chaque nœud. Une sonde qui échoue emprunte le même chemin,
avec en plus le délai de ses propres échecs.

## Relances probables

- **Combien de secondes pour le `preStop` ?** Assez pour couvrir la propagation la plus
  lente sur le trajet réel du trafic, ce qui se mesure comme ici. Cinq secondes ont fait
  disparaître les connexions refusées entre Pods de ce cluster de quatre nœuds, dans ces
  essais. Le trajet depuis l'extérieur compte aussi les composants qui lisent les
  EndpointSlices à leur tour, un load balancer par exemple.
- **Pourquoi ne pas tout traiter dans l'application, sans hook ?** C'est possible :
  l'application peut continuer de servir quelques secondes après SIGTERM avant de fermer.
  Le hook donne le même résultat sans toucher au code, et le gestionnaire `sleep` ne
  demande rien à l'image. Voir [[pod-hooks]].
- **Et les connexions longues, comme le keep-alive ou les WebSockets ?** Retirer une
  adresse du Service n'empêche que les nouvelles connexions. Une connexion déjà établie
  reste ouverte jusqu'à ce que l'application la ferme ou que le Pod meure : c'est à
  l'application de la terminer proprement.
- **Le démarrage peut-il aussi perdre des requêtes ?** Oui, si un Pod reçoit du trafic
  avant d'écouter. La protection est alors la readiness probe. Voir [[pod-probes]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre et borne. Elle donne l'ordre de grandeur mesuré : ici, 4 et 9
échecs sur 3000 requêtes en deux essais sans hook, et plus aucune connexion refusée en
trois essais avec. Elle présente ces nombres comme des relevés, pas comme une garantie :
ils varient d'un essai à l'autre, et quelques échecs par rolling update passent
facilement inaperçus en recette.

Elle dimensionne ensuite les trois durées ensemble : le `preStop`, le temps de vidage de
l'application et `terminationGracePeriodSeconds`, qui doit dépasser leur somme sous peine
de SIGKILL en plein vidage. Elle sait que le hook allonge chaque rolling update d'autant
et que c'est le prix accepté.

Elle élargit enfin au trajet complet. Le kube-proxy n'est qu'un des consommateurs des
EndpointSlices : un load balancer peut les lire aussi pour vider ses connexions à son
rythme. Les conditions `serving` et `terminating` existent pour eux : elles
permettent de continuer à envoyer du trafic à un Pod en cours d'arrêt quand il n'en
reste aucun autre, au lieu de tout refuser. Voir [[pod-suppression]] pour la séquence
d'arrêt complète.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : le kubelet commence l'arrêt « en même temps » que le control plane retire le Pod des EndpointSlices ; un endpoint en cours d'arrêt a toujours `ready` à faux, et `serving` porte sa readiness réelle.
- #link https://kubernetes.io/docs/concepts/services-networking/endpoint-slices/#conditions — EndpointSlices, section « Conditions » : la définition de `serving`, `terminating` et `ready`, et le fait que les proxys ignorent normalement les endpoints en cours d'arrêt, sauf s'il ne reste qu'eux.
- #link https://kubernetes.io/docs/tutorials/services/pods-and-endpoint-termination-flow/ — Explore Termination Behavior for Pods And Their Endpoints : le même déroulé pas à pas, avec l'état de l'EndpointSlice pendant l'arrêt.
- #link https://kubernetes.io/docs/concepts/workloads/pods/probes/#readiness-probe — Liveness, Readiness, and Startup Probes, section « Readiness probe » : la note précisant qu'une readiness probe n'est pas nécessaire pour retirer du trafic un Pod supprimé.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#hook-handler-execution — Container Lifecycle Hooks, section « Hook handler execution » : le délai de grâce couvre à la fois le `preStop` et l'arrêt du conteneur.
- #link https://kubernetes.io/docs/reference/networking/virtual-ips/ — Virtual IPs and Service Proxies : kube-proxy observe les Services et les EndpointSlices et programme les règles de chaque nœud.
