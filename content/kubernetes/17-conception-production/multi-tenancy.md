---
id: prod-multi-tenancy
titre: "Plusieurs équipes doivent partager un cluster : comment les isoles-tu ?"
niveau: 4
tags: [multi-tenancy, rbac, quota, networkpolicy]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury attend que tu commences par une question : qui sont les locataires, et se
font-ils confiance ? Il vérifie ensuite que tu connais les trois modèles et ce que chacun
laisse partagé. La réponse qui l'inquiète est « un namespace par équipe », dite comme si
le namespace isolait quoi que ce soit par lui-même.

## Réponse en 30 secondes

Je demande d'abord si les locataires se font confiance. Pour des équipes d'une même
entreprise, un namespace par équipe suffit, à condition de l'entourer de quatre murs : un
RoleBinding qui limite l'équipe à son namespace, un ResourceQuota et un LimitRange contre
le voisin bruyant, une NetworkPolicy qui refuse le trafic des autres namespaces, et un
profil Pod Security. Ce modèle laisse partagés l'API server, les CRD, les nœuds et leur
noyau. Si une équipe doit installer ses propres CRD ou opérateurs, je passe à un control
plane virtuel par locataire. Si les locataires sont des clients qui ne se font pas
confiance, je donne un cluster à chacun, ou au moins des nœuds dédiés et des conteneurs
en sandbox.

## Comprendre

Dans le laboratoire, deux namespaces `demo-prod-equipe-a` et `demo-prod-equipe-b`
reçoivent chacun les mêmes objets. Alice, du groupe `equipe-a`, peut créer un Deployment
chez elle et ne peut pas lister les Pods de l'équipe B. Un Pod de l'équipe B ne joint pas
le Service de l'équipe A. Aucun de ces refus ne vient du namespace lui-même : chacun vient
d'un objet posé dedans.

```diagram
type: blocks
caption: Le namespace ne bloque rien seul. Le RBAC filtre les appels à l'API, la NetworkPolicy filtre le trafic entre Pods, et les nœuds restent communs.
nodes:
  - {id: alice, label: alice, sub: "groupe equipe-a", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "RBAC, quota, Pod Security", at: [2, 1], w: 2, style: accent}
  - {id: ca, label: Pod client, at: [1, 2]}
  - {id: wa, label: Pods web, sub: "quota : 4 Pods", at: [2, 2]}
  - {id: cb, label: Pod client, at: [3, 2]}
  - {id: sh, label: "nœuds, noyau, CRD, DNS", sub: "partagés par les deux équipes", at: [1, 3], w: 3, style: muted}
groups:
  - {label: "namespace equipe-a", from: [1, 2], to: [2, 2]}
  - {label: "namespace equipe-b", from: [3, 2], to: [3, 2]}
edges:
  - alice -> api: droits dans equipe-a
  - ca -> wa: autorisé
  - cb --> wa: refusé
```

La documentation distingue deux étages d'isolation. Le premier est le control plane : ce
que le locataire peut lire et écrire dans l'API. L'autorisation y est le mur le plus
important, parce qu'un locataire qui peut modifier les objets d'un autre peut désactiver
toutes les autres protections. Le quota en fait partie aussi : il borne le nombre d'objets
et la somme des requests, pour qu'une équipe ne monopolise ni les nœuds ni l'API server.

Le second étage est le data plane : ce que les Pods peuvent se faire entre eux. Par
défaut, tous les Pods d'un cluster peuvent se joindre, et il faut une NetworkPolicy pour
l'interdire, appliquée par un plugin réseau qui la prend en charge, comme le montre
[[net-networkpolicy-defaut]]. Les conteneurs de deux
locataires partagent aussi le noyau du nœud : contre un locataire hostile, la
documentation renvoie vers des nœuds dédiés ou des conteneurs en sandbox.

Les trois modèles se comparent sur ce qu'ils laissent partagé.

| Critère | Namespace par locataire | Control plane virtuel | Cluster par locataire |
|---|---|---|---|
| API server et etcd | partagés | dédiés au locataire | dédiés |
| CRD, webhooks, StorageClasses | partagés, donc réservés à l'administrateur | propres au locataire | propres au locataire |
| Nœuds et noyau | partagés | partagés | dédiés |
| Coût en ressources | négligeable | un control plane par locataire | un cluster entier par locataire |
| Communication entre locataires | simple, par Service | difficile | hors du cluster |

Le control plane virtuel donne à chaque locataire son API server, son controller manager
et son stockage, pendant que les Pods tournent sur les nœuds d'un cluster hôte partagé. Il
résout les conflits de CRD et de webhooks, pas le voisinage sur les nœuds.

Mon choix par défaut, pour des équipes internes, est le namespace par équipe : il coûte
peu et laisse les services se parler. Je change d'avis sur deux critères. Dès qu'un
locataire a besoin d'objets de portée cluster, je passe au control plane virtuel. Dès que
les locataires exécutent du code qu'ils ne se montrent pas, je sépare les nœuds ou les
clusters.

## Vérifie-le toi-même

Crée les deux namespaces avec les mêmes quatre objets : un RoleBinding vers le ClusterRole
`edit`, un ResourceQuota, un LimitRange qui donne des requests par défaut, et une
NetworkPolicy qui n'accepte que le trafic du même namespace.

```bash
for t in a b; do
kubectl create namespace demo-prod-equipe-$t
kubectl label namespace demo-prod-equipe-$t pod-security.kubernetes.io/enforce=baseline
kubectl apply -n demo-prod-equipe-$t -f - <<EOF
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: equipe-edit
subjects:
  - {kind: Group, name: equipe-$t, apiGroup: rbac.authorization.k8s.io}
roleRef: {kind: ClusterRole, name: edit, apiGroup: rbac.authorization.k8s.io}
---
apiVersion: v1
kind: ResourceQuota
metadata:
  name: equipe
spec:
  hard:
    pods: "4"
    requests.cpu: 500m
    requests.memory: 512Mi
    limits.memory: 512Mi
---
apiVersion: v1
kind: LimitRange
metadata:
  name: defauts
spec:
  limits:
    - type: Container
      defaultRequest: {cpu: 100m, memory: 64Mi}
      default: {memory: 64Mi}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: meme-namespace-seulement
spec:
  podSelector: {}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: {}
EOF
done
```

- `-n demo-prod-equipe-$t` : le namespace de l'équipe, `a` puis `b` selon le tour de boucle.
- `-f -` : lit les manifestes sur l'entrée standard. Le mot `EOF` n'est pas entre
  apostrophes, pour que le shell remplace `$t` dans le texte.

Interroge l'API à la place d'Alice. Prédis les quatre réponses.

```bash
kubectl auth can-i create deployments --as=alice --as-group=equipe-a -n demo-prod-equipe-a
kubectl auth can-i create deployments --as=alice --as-group=equipe-a -n demo-prod-equipe-b
kubectl auth can-i update resourcequotas --as=alice --as-group=equipe-a -n demo-prod-equipe-a
kubectl auth can-i delete networkpolicies --as=alice --as-group=equipe-a -n demo-prod-equipe-a
```

- `--as=alice` : envoie la requête au nom de l'utilisatrice `alice`, ce qu'un
  administrateur a le droit de faire ; `--as-group=equipe-a` lui donne ce groupe.

```console
yes
no
no
yes
```

Alice ne peut pas toucher à son quota, mais elle peut supprimer la NetworkPolicy : le rôle
`edit` l'autorise. Déploie maintenant une application chez l'équipe A et un client dans
chaque namespace.

```bash
kubectl -n demo-prod-equipe-a create deployment web --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-prod-equipe-a expose deployment web --port=80 --target-port=8080
kubectl -n demo-prod-equipe-a rollout status deployment/web
kubectl -n demo-prod-equipe-a run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- /agnhost pause
kubectl -n demo-prod-equipe-b run client --image=registry.k8s.io/e2e-test-images/agnhost:2.53 --command -- /agnhost pause
kubectl -n demo-prod-equipe-b wait --for=condition=Ready pod/client --timeout=30s
kubectl -n demo-prod-equipe-a exec client -- curl -s --max-time 3 http://web.demo-prod-equipe-a/hostname
kubectl -n demo-prod-equipe-b exec client -- curl -s --max-time 3 http://web.demo-prod-equipe-a/hostname
```

- `--replicas=2` : deux Pods ; `--image=...` : l'image de test agnhost.
- `--` : ce qui suit est la commande du conteneur ; `--http-port=8080` est le port du serveur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port visé dans les Pods.
- `--command -- /agnhost pause` : un conteneur qui ne fait rien, pour y lancer `curl`.
- `--for=condition=Ready` : attend que le Pod tourne ; `--timeout=30s` borne l'attente.
- `-s` : curl n'affiche pas sa progression ; `--max-time 3` : il abandonne après trois secondes.

```console
web-65fdcb68bd-bw8d9
command terminated with exit code 28
```

Le client de l'équipe A reçoit sa réponse. Celui de l'équipe B échoue avec le code 28 de
curl, un délai dépassé : le plugin réseau kindnet du laboratoire applique bien la
NetworkPolicy. Teste le quota en demandant six réplicas.

```bash
kubectl -n demo-prod-equipe-a scale deployment web --replicas=6
kubectl -n demo-prod-equipe-a get resourcequota equipe
kubectl -n demo-prod-equipe-a get events --field-selector reason=FailedCreate -o custom-columns=MESSAGE:.message
```

- `--field-selector reason=FailedCreate` : ne garde que les événements de création refusée.
- `-o custom-columns=MESSAGE:.message` : n'affiche que le message.

```console
NAME     REQUEST                                                            LIMIT                        AGE
equipe   pods: 4/4, requests.cpu: 400m/500m, requests.memory: 256Mi/512Mi   limits.memory: 256Mi/512Mi   24s
(combined from similar events): Error creating: pods "web-65fdcb68bd-4nzdm" is forbidden: exceeded quota: equipe, requested: pods=1, used: pods=4, limited: pods=4
```

Le quota s'arrête à quatre Pods, le client compris. Fais enfin ce qu'Alice a le droit de
faire, supprimer la NetworkPolicy, et rejoue la requête de l'équipe B.

```bash
kubectl -n demo-prod-equipe-a delete networkpolicy meme-namespace-seulement --as=alice --as-group=equipe-a
kubectl -n demo-prod-equipe-b exec client -- curl -s --max-time 3 http://web.demo-prod-equipe-a/hostname
kubectl -n demo-prod-equipe-b get pods --as=alice --as-group=equipe-a
kubectl delete namespace demo-prod-equipe-a demo-prod-equipe-b
```

```console
networkpolicy.networking.k8s.io "meme-namespace-seulement" deleted from demo-prod-equipe-a namespace
web-65fdcb68bd-db89n
Error from server (Forbidden): pods is forbidden: User "alice" cannot list resource "pods" in API group "" in the namespace "demo-prod-equipe-b"
```

Le trafic de l'équipe B passe à présent. Le RBAC tient toujours, mais le mur réseau
dépendait de la bonne volonté du locataire.

## Idée reçue

« Un namespace est une frontière de sécurité. » Un namespace est une portée de nommage, à
laquelle des politiques peuvent s'attacher. Sans RoleBinding restreint, sans quota et sans
NetworkPolicy, deux namespaces ne sont séparés par rien : leurs Pods se joignent, et leurs
noms DNS se résolvent de l'un à l'autre. Les objets de portée cluster, eux, n'appartiennent
à aucun namespace : une CRD installée par une équipe existe pour toutes.

## Relances probables

- **Comment empêcher un locataire de supprimer sa NetworkPolicy ?** En ne lui donnant pas
  le rôle `edit` tel quel. Tu écris un rôle sans le droit sur les `networkpolicies`, ou tu
  poses la règle hors de sa portée avec une politique d'admission ou une politique réseau
  de niveau cluster, si ton plugin réseau en propose : [[net-networkpolicy-limites]]
  décrit ces politiques, et [[acc-rbac-objets]] les objets RBAC.
- **Le quota protège-t-il du voisin bruyant ?** En partie. Il borne les requests et le
  nombre d'objets, mais la documentation précise qu'il ne couvre pas tout, par exemple le
  trafic réseau. Deux Pods sur le même nœud partagent encore le disque et le noyau.
  Le couple quota et LimitRange est détaillé dans [[res-limitrange-quota]].
- **Comment prouver qui a fait quoi dans un cluster partagé ?** Par le journal d'audit de
  l'API server, qui enregistre l'identité de chaque requête : voir [[acc-audit]].
- **Un cluster ou plusieurs ?** La même question à l'échelle au-dessus, traitée dans
  [[prod-un-ou-plusieurs-clusters]].

## Ce qui distingue une réponse senior

Une réponse senior nomme la limite exacte de chaque mur, comme l'expérience vient de le
faire pour la NetworkPolicy. Le rôle `edit` laisse le locataire supprimer une règle réseau
de son namespace : l'isolation réseau doit donc être posée par l'administrateur, hors de
portée. Un quota oblige chaque conteneur à déclarer ses requests et limits, d'où le
LimitRange qui les fournit par défaut. Le control plane virtuel ne règle rien sur les
nœuds : la documentation le dit, les problèmes d'isolation du data plane restent à
traiter. Elle rappelle enfin que la résolution DNS traverse les namespaces par défaut, et
que la séparation la plus solide entre clients qui ne se font pas confiance reste un
cluster par client, dont le coût d'exploitation est le vrai arbitrage.

## Sources

- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/ — Multi-tenancy : les deux cas d'usage, équipes et clients, et les deux étages d'isolation, control plane et data plane.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#implementations — Multi-tenancy, section « Implementations » : l'isolation par namespace a un coût négligeable mais ne couvre pas les CRD, StorageClasses et webhooks ; le control plane virtuel isole ces objets au prix d'un control plane par locataire et ne résout pas l'isolation du data plane.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#network-isolation — Multi-tenancy, section « Network isolation » : tous les Pods peuvent se joindre par défaut, et une NetworkPolicy est ignorée sans plugin réseau qui la prend en charge.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#quotas — Multi-tenancy, section « Quotas » : un quota impose des requests et limits sur chaque conteneur et ne protège pas de tous les partages, comme le trafic réseau.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#dns — Multi-tenancy, section « DNS » : le DNS du cluster répond par défaut aux requêtes venues de tous les namespaces.
- #link https://kubernetes.io/docs/reference/access-authn-authz/rbac/#user-facing-roles — Using RBAC Authorization, section « User-facing roles » : le ClusterRole `edit` donne l'accès en lecture et en écriture à la plupart des objets d'un namespace, sauf les rôles et les RoleBindings ; même `admin` n'a pas l'écriture sur le quota.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/ — Resource Quotas : les quotas de ressources de calcul et de nombre d'objets par namespace.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/ — Network Policies : une politique sélectionne des Pods et n'autorise que le trafic décrit ; elle exige un plugin réseau qui l'applique.
