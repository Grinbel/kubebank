---
id: net-gateway-avance
titre: "Avec Gateway API, comment partager une Gateway entre équipes, router vers un autre namespace et répartir le trafic par poids ?"
niveau: 4
tags: [gateway-api, referencegrant, canary, multi-tenant]
verifie: cluster
---

## Ce que l'intervieweur cherche

La question porte sur l'usage de Gateway API dans un cluster partagé. Le jury attend deux
choses : que tu connaisses les deux accords explicites qui encadrent le franchissement
d'un namespace, et que tu saches ce qu'un poids garantit réellement lors d'un déploiement
progressif. La réponse qui l'inquiète met `from: All` partout pour que cela fonctionne.

## Réponse en 30 secondes

Chaque franchissement de namespace demande l'accord explicite du côté qui est référencé.
Pour qu'une route s'attache à une Gateway d'un autre namespace, c'est le listener de la
Gateway qui l'autorise, par `allowedRoutes`. Pour qu'une route envoie du trafic vers un
Service d'un autre namespace, le propriétaire du Service crée un ReferenceGrant dans son
namespace. Sans cet accord, la route est marquée `RefNotPermitted` et la requête échoue.
Pour la répartition, je liste plusieurs `backendRefs` avec un champ `weight` : les poids
sont des proportions, appliquées par le proxy requête par requête, indépendamment du
nombre de Pods derrière chaque Service. C'est ce qui permet un canary à dix pour cent sans
toucher aux replicas.

## Comprendre

Dans le laboratoire, la Gateway `passerelle` vit dans le namespace `demo-net`, avec le
Service `api`. Une autre équipe travaille dans `demo-net-b` : elle veut publier son Service
`vitrine` derrière cette Gateway, et envoyer le chemin `/api` vers le Service `api` de
`demo-net`. Sa route franchit donc deux fois la frontière d'un namespace.

```diagram
type: blocks
caption: La route de demo-net-b franchit deux frontières, et chacune s'ouvre du côté de l'objet référencé.
nodes:
  - {id: client, label: client, at: [1, 1], style: ext}
  - {id: gw, label: Gateway passerelle, sub: "allowedRoutes", at: [2, 1]}
  - {id: api, label: Service api, at: [3, 1]}
  - {id: rg, label: ReferenceGrant, sub: "from: HTTPRoute de demo-net-b", at: [4, 1], style: accent}
  - {id: rt, label: HTTPRoute vitrine, at: [2, 3]}
  - {id: vit, label: Service vitrine, at: [3, 3]}
groups:
  - {label: "namespace demo-net", from: [2, 1], to: [4, 1]}
  - {label: "namespace demo-net-b", from: [2, 3], to: [3, 3]}
edges:
  - client -> gw
  - rt -> gw: parentRefs
  - rt -> vit
  - rt => api: backendRefs
  - rg -- api: autorise
```

Le premier accord concerne l'attachement à la Gateway. Il est intégré au listener : le
champ `allowedRoutes.namespaces.from` vaut `Same` par défaut, et l'opérateur peut le passer
à `All` ou à `Selector` avec un sélecteur de namespaces. L'expérience utilise un sélecteur
sur le label `kubernetes.io/metadata.name`, que le control plane pose lui-même sur chaque
namespace. La documentation recommande ce label plutôt qu'un label maison, parce que
quiconque peut étiqueter un namespace pourrait sinon s'inviter sur la Gateway.

Le second accord concerne la destination. Une route qui désigne un Service d'un autre
namespace est invalide tant que le propriétaire de ce Service n'a pas créé un
**ReferenceGrant** dans son propre namespace. L'objet contient deux listes : `from` dit
quel type d'objet, de quel namespace, a le droit de référencer, et `to` dit quel type
d'objet peut l'être, avec un nom facultatif. Dans l'expérience, sans cet objet, la route
affiche `ResolvedRefs=False` avec la raison `RefNotPermitted`, et `/api` renvoie un 500.
La raison d'être de ce mécanisme est une attaque dite du délégué abusé. Le contrôleur lit
les Services de tout le cluster. Sans garde-fou, quelqu'un qui peut écrire une route dans
son namespace ferait exposer par le contrôleur un Service auquel il n'a aucun accès.

La répartition pondérée se configure dans une règle, en listant plusieurs `backendRefs`
avec un `weight`. Les poids sont des proportions : leur somme sert de dénominateur, un
poids absent vaut 1, et un poids nul retire la destination. Dans l'expérience, avec 90 et
10, cent requêtes ont donné exactement 90 réponses de `site` et 10 de `site-v2` avec
Traefik ; la spécification fixe la proportion, pas un partage exact sur chaque centaine.
Quand `site-v2` passe de un à trois Pods, le partage reste de 90 contre 10. C'est la différence
avec un canary bâti sur un seul Service et deux Deployments, où la proportion dépend du
nombre de Pods de chaque version. Ici le proxy choisit d'abord le Service selon le poids,
puis un Pod de ce Service.

Ce partage se fait requête par requête. Rien ne garantit qu'un même utilisateur reste sur
la même version d'une requête à l'autre. Pour envoyer une population choisie sur la
nouvelle version, on ajoute une règle qui reconnaît un en-tête, ce que la spécification
prévoit dans les correspondances d'une HTTPRoute.

## Vérifie-le toi-même

L'expérience reprend la Gateway `passerelle` et la route `vitrine` refusée à la fin de
[[net-gateway-api]], servies par le contrôleur Traefik installé dans
[[net-ingress-controleur]]. Ouvre d'abord le listener `http` aux deux namespaces, puis
relis le statut de la route. La commande modifie seulement le champ `allowedRoutes` du premier
listener : elle laisse intacts les listeners que [[net-tls-terminaison]] a pu ajouter.

```bash
kubectl -n demo-net patch gateway passerelle --type=json --patch-file=/dev/stdin <<'EOF'
- op: add
  path: /spec/listeners/0/allowedRoutes
  value:
    namespaces:
      from: Selector
      selector:
        matchExpressions:
          - key: kubernetes.io/metadata.name
            operator: In
            values: [demo-net, demo-net-b]
EOF
sleep 3
kubectl -n demo-net-b get httproute vitrine \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {.reason}{"\n"}{end}'
curl -s -m 5 -H 'Host: vitrine.demo.test' http://127.0.0.1:18080/; echo
```

- `-n demo-net` : le namespace de la Gateway ; `-n demo-net-b` : celui de la seconde équipe.
- `--type=json` : le correctif est une liste d'opérations JSON Patch, ici une seule, `add`,
  qui pose la valeur donnée à l'emplacement `path`. Le `0` désigne le premier listener.
- `--patch-file=/dev/stdin` : lit le correctif sur l'entrée standard, ici le texte placé
  entre les deux `EOF`, que `kubectl` accepte en YAML.
- `sleep 3` : attend trois secondes, le temps que Traefik charge la nouvelle configuration.
  Tu retrouveras cette attente après chaque modification : sans elle, la requête qui suit
  peut encore voir l'ancien état.
- `-o jsonpath='{range ...}...{end}'` : affiche le type, l'état et la raison de chaque
  condition du statut de la route.
- `-s` : curl n'affiche pas sa barre de progression ; `-m 5` : il abandonne après cinq
  secondes.
- `-H 'Host: vitrine.demo.test'` : envoie cet en-tête `Host`.

```console
gateway.gateway.networking.k8s.io/passerelle patched
Accepted=True Accepted
ResolvedRefs=True ResolvedRefs
vitrine-69fcb56775-gbgm5
```

La route est acceptée sans avoir été modifiée. Ajoute-lui maintenant une règle qui envoie
`/api` vers le Service `api` de l'autre namespace. Prédis le statut et le code HTTP.

```bash
kubectl apply -n demo-net-b -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: vitrine
spec:
  parentRefs:
    - name: passerelle
      namespace: demo-net
  hostnames:
    - vitrine.demo.test
  rules:
    - matches:
        - path:
            type: PathPrefix
            value: /api
      backendRefs:
        - name: api
          namespace: demo-net
          port: 80
    - backendRefs:
        - name: vitrine
          port: 80
EOF
sleep 3
kubectl -n demo-net-b get httproute vitrine \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {.reason}: {.message}{"\n"}{end}'
curl -s -m 5 -o /dev/null -w '%{http_code}\n' -H 'Host: vitrine.demo.test' http://127.0.0.1:18080/api
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
  Les commandes suivantes l'emploient de la même façon.
- `-o /dev/null` : jette le corps de la réponse ; `-w '%{http_code}\n'` : affiche le code
  HTTP.

```console
httproute.gateway.networking.k8s.io/vitrine configured
Accepted=True Accepted: 
ResolvedRefs=False RefNotPermitted: Cannot load HTTPBackendRef core/Service/demo-net/api: missing ReferenceGrant
500
```

Passe du côté du propriétaire de `api`, et accorde la référence depuis son namespace.

```bash
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: ReferenceGrant
metadata:
  name: api-pour-demo-net-b
spec:
  from:
    - group: gateway.networking.k8s.io
      kind: HTTPRoute
      namespace: demo-net-b
  to:
    - group: ""
      kind: Service
      name: api
EOF
sleep 3
kubectl -n demo-net-b get httproute vitrine \
  -o jsonpath='{range .status.parents[*].conditions[*]}{.type}={.status} {.reason}: {.message}{"\n"}{end}'
curl -s -m 5 -H 'Host: vitrine.demo.test' http://127.0.0.1:18080/api; echo
```

```console
referencegrant.gateway.networking.k8s.io/api-pour-demo-net-b created
Accepted=True Accepted: 
ResolvedRefs=True ResolvedRefs: 
api-54848cf7d-fmknr
```

Passe à la répartition pondérée. Crée une seconde version du site et une route qui lui
envoie un dixième du trafic. La fonction `tirage` envoie cent requêtes et compte les
réponses par Pod.

```bash
kubectl -n demo-net create deployment site-v2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost serve-hostname --port=8080
kubectl -n demo-net expose deployment site-v2 --port=80 --target-port=8080
kubectl -n demo-net rollout status deployment/site-v2
kubectl apply -n demo-net -f - <<'EOF'
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: canari
spec:
  parentRefs:
    - name: passerelle
  hostnames:
    - canari.demo.test
  rules:
    - backendRefs:
        - name: site
          port: 80
          weight: 90
        - name: site-v2
          port: 80
          weight: 10
EOF
tirage() {
  for i in $(seq 100); do curl -s -m 5 -H 'Host: canari.demo.test' http://127.0.0.1:18080/; echo; done | sort | uniq -c
}
sleep 3
tirage
```

- `--image=...` : agnhost est l'image de test du projet Kubernetes ; `serve-hostname`
  répond à toute requête par le nom du Pod.
- `--` : ce qui suit est la commande du conteneur ; `--port=8080` : son port d'écoute.
- `--port=80` (de `expose`) : le port du Service ; `--target-port=8080` : le port du Pod.
- `seq 100` : produit les nombres de 1 à 100, donc cent tours de boucle.
- `sort | uniq -c` : regroupe les réponses identiques ; `-c` affiche le nombre de chacune.

```console
httproute.gateway.networking.k8s.io/canari created
     90 site-6f7d6976c5-hsrft
     10 site-v2-65fc7b9b6d-75m6l
```

Triple maintenant le nombre de Pods de la nouvelle version. Prédis sa part du trafic.

```bash
kubectl -n demo-net scale deployment site-v2 --replicas=3
kubectl -n demo-net rollout status deployment/site-v2
sleep 3
tirage
```

- `--replicas=3` : demande trois Pods pour ce Deployment.

```console
deployment.apps/site-v2 scaled
deployment "site-v2" successfully rolled out
     90 site-6f7d6976c5-hsrft
      3 site-v2-65fc7b9b6d-55rcr
      3 site-v2-65fc7b9b6d-75m6l
      4 site-v2-65fc7b9b6d-zzlx6
```

La part reste de dix pour cent, répartie entre les trois Pods. Termine la bascule en
donnant tout le poids à la nouvelle version.

```bash
kubectl -n demo-net patch httproute canari --type=json -p '[
  {"op":"replace","path":"/spec/rules/0/backendRefs/0/weight","value":0},
  {"op":"replace","path":"/spec/rules/0/backendRefs/1/weight","value":1}]'
sleep 3
tirage
```

- `--type=json` : `-p` contient une liste d'opérations JSON Patch, ici le remplacement des
  deux poids.

```console
httproute.gateway.networking.k8s.io/canari patched
     33 site-v2-65fc7b9b6d-55rcr
     34 site-v2-65fc7b9b6d-75m6l
     33 site-v2-65fc7b9b6d-zzlx6
```

## Idée reçue

« Un ReferenceGrant se crée dans le namespace de la route, puisque c'est elle qui a besoin
de l'accès. » C'est l'inverse, et tout le mécanisme repose là-dessus. Le ReferenceGrant vit
dans le namespace de l'objet référencé et il est créé par son propriétaire. Si le demandeur
pouvait s'accorder lui-même la référence, l'objet ne protégerait rien. Pour la même raison,
la liste `from` ne permet pas de nommer une route précise : celui qui peut écrire des
routes dans un namespace peut les renommer à volonté, donc le nom n'apporterait aucune
garantie.

## Relances probables

- **Une Gateway peut-elle utiliser un certificat rangé dans un autre namespace ?** Oui, à
  la même condition : un ReferenceGrant dans le namespace du Secret, qui autorise les
  Gateways du namespace demandeur. Le TLS des listeners est détaillé dans
  [[net-tls-terminaison]].
- **Deux équipes déclarent le même nom d'hôte sur une Gateway partagée : qui gagne ?** La
  documentation indique que les conflits se règlent le plus souvent au premier arrivé,
  donc en faveur de l'objet le plus ancien. Elle conseille de déléguer chaque nom d'hôte à
  un namespace par un listener dédié, plutôt que d'ouvrir un listener à tous.
- **Comment automatiser la progression des poids ?** Par un outil de livraison progressive
  qui modifie l'HTTPRoute à ta place en surveillant des métriques. La page des
  implémentations de Gateway API cite Argo Rollouts et Flagger parmi les intégrations.
- **Quelle différence avec la répartition que fait un Service ?** Un Service répartit entre
  ses Pods sans notion de version ni de poids, comme le montre [[net-trajet-requete]] pour
  le chemin d'une requête, et comme le détaille [[svc-kube-proxy]]. Le poids d'une
  HTTPRoute agit un étage au-dessus, entre Services.

## Ce qui distingue une réponse senior

Une réponse senior traite la Gateway partagée comme une frontière de sécurité. Elle
restreint `allowedRoutes` par nom de namespace, elle sait que `from: All` permet à
n'importe quelle équipe de revendiquer un nom d'hôte, et elle fait relire les
ReferenceGrant comme on relit des RoleBinding, puisque le droit d'en créer est le droit
d'ouvrir son namespace. Elle arbitre aussi entre une Gateway commune, qui économise des
load balancers et centralise les certificats, et une Gateway par équipe, qui limite la
portée d'une erreur. Sur le canary, elle rappelle que le poids ne donne aucune affinité de
session : dix pour cent des requêtes ne sont pas dix pour cent des utilisateurs. Elle
ajoute que la bascule n'a de valeur que si quelqu'un regarde le taux d'erreur de la
nouvelle version avant d'augmenter le poids.

## Sources

- #link https://gateway-api.sigs.k8s.io/docs/concepts/security/#crossing-namespace-boundaries — Gateway API, « Security », section « Crossing Namespace Boundaries » : tout franchissement de namespace exige un accord explicite, par `allowedRoutes` ou par ReferenceGrant, et le label `kubernetes.io/metadata.name` est le plus sûr pour le sélecteur.
- #link https://gateway-api.sigs.k8s.io/reference/api-types/referencegrant/ — Gateway API, « ReferenceGrant » : l'objet se crée dans le namespace de la ressource référencée, sa structure `from` et `to`, l'absence voulue de nom dans `from`, et le risque de délégué abusé qu'il prévient.
- #link https://gateway-api.sigs.k8s.io/docs/concepts/api-overview/#restricting-route-attachment — Gateway API, section « Restricting Route Attachment » : les valeurs `Same`, `All` et `Selector` de `allowedRoutes.namespaces.from`.
- #link https://gateway-api.sigs.k8s.io/guides/user-guides/traffic-splitting/ — Gateway API, « HTTP traffic splitting » : le poids est une proportion, vaut 1 par défaut, et un poids nul retire la destination ; l'exemple du canary par en-tête puis par poids.
- #link https://gateway-api.sigs.k8s.io/docs/concepts/security/#avoiding-hostnamedomain-hijacking — Gateway API, « Security », section « Avoiding hostname/domain hijacking » : la résolution des conflits de nom d'hôte au premier arrivé, et la délégation des noms par listener.
- #link https://gateway-api.sigs.k8s.io/docs/implementations/list/#integrations — Gateway API, « Implementations », section « Integrations » : Argo Rollouts et Flagger utilisent les ressources de Gateway API.
- #link https://gateway-api.sigs.k8s.io/guides/user-guides/multiple-ns/ — Gateway API, « Cross-Namespace routing » : le partage d'une Gateway entre équipes de namespaces différents.
