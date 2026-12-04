---
id: arch-labels-annotations
titre: "Labels, selectors et annotations : à quoi sert chacun ?"
niveau: 2
tags: [labels, selectors, annotations]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu vois les labels comme le mécanisme qui relie les objets entre eux,
et pas comme des étiquettes décoratives. Il attend aussi une frontière nette avec les
annotations. La réponse qui l'inquiète est « le Service est rattaché au Deployment ».

## Réponse en 30 secondes

Un label est une paire clé-valeur posée sur un objet pour l'identifier et le regrouper,
comme `app=web`. Un selector est une requête sur ces labels, et c'est par lui que les
objets se relient : un Service envoie le trafic aux Pods que son selector désigne, un
ReplicaSet compte ceux que le sien désigne. Ce lien n'est pas une liste de noms, il est
réévalué en permanence. Si tu retires le label d'un Pod, il sort du Service et le
ReplicaSet lui crée un remplaçant. Une annotation est aussi une paire clé-valeur, mais
aucun selector ne peut la lire. Elle porte de l'information libre pour les outils et les
humains, comme un numéro de build. Le label sert à sélectionner, l'annotation sert à
décrire.

## Comprendre

Dans le laboratoire, un Deployment `web` fait tourner trois Pods derrière un Service `web`.
Un Pod est un groupe de conteneurs lancé sur un nœud ; le Deployment maintient trois
copies identiques de ce Pod, et le Service est une adresse stable qui répartit le trafic
entre elles. Chaque Pod porte le label `app=web`. Tu retires ce label d'un seul Pod, sans toucher à rien
d'autre. Quelques secondes plus tard il y a quatre Pods : le Pod modifié tourne toujours,
mais le Service ne lui envoie plus rien, et un nouveau Pod a pris sa place.

```diagram
type: blocks
caption: Le Service et le ReplicaSet ne connaissent pas les Pods par leur nom. Chacun retrouve les siens par un selector, et le Pod qui a perdu son label n'est plus relié à rien.
nodes:
  - {id: svc, label: Service web, sub: "selector : app=web", at: [2, 1]}
  - {id: p1, label: Pod …5n4m4, sub: "app=web", at: [1, 2]}
  - {id: p2, label: Pod …bvc49, sub: "app=web", at: [2, 2]}
  - {id: p3, label: Pod …rqqkm, sub: "app=web", at: [3, 2]}
  - {id: p4, label: Pod …8b68g, sub: "label app retiré", at: [4, 2], style: accent}
  - {id: rs, label: ReplicaSet web-65fdcb68bd, sub: "selector : app=web + pod-template-hash", at: [1, 3], w: 3}
edges:
  - svc -> p1
  - svc -> p2
  - svc -> p3
  - rs -> p1
  - rs -> p2
  - rs -> p3
```

Ce comportement vient de la façon dont les objets se désignent. Le Service ne contient pas
la liste de ses Pods, il contient un **selector**, ici `app=web`. Un contrôleur évalue
cette requête en continu et tient à jour la liste des adresses, rangée dans un objet
EndpointSlice. Le ReplicaSet, l'objet que le Deployment crée pour maintenir le nombre de Pods, fait
de même avec son propre selector. Quand le Pod perd son label, il ne répond plus à aucune
des deux requêtes : le Service retire son adresse, et le ReplicaSet, qui n'en compte plus
que deux, en crée un troisième. La documentation décrit ce geste comme la façon de sortir
un Pod du service pour le déboguer.

Kubernetes relie les objets par des labels plutôt que par des noms parce que les Pods sont
remplaçables et que leurs noms changent à chaque remplacement. Un selector décrit une
population, pas des individus. Il permet aussi des regroupements qui se croisent : un même
Pod peut répondre au selector d'un Service, à celui d'un ReplicaSet et à celui d'une
politique réseau, sans qu'aucun de ces objets connaisse les autres.

Un selector s'écrit de deux façons. La forme par égalité, `app=web`, est la seule que
connaît un Service. Les objets plus récents, comme le Deployment, le ReplicaSet, le
DaemonSet ou le Job, acceptent en plus des expressions sur des ensembles, avec les
opérateurs `In`, `NotIn`, `Exists` et `DoesNotExist`. Dans les deux formes, toutes les
conditions doivent être vraies en même temps : il n'existe pas de « ou » entre deux
conditions.

Les annotations partagent la syntaxe des labels et rien de leur rôle. L'API sait filtrer
une liste par labels, et leurs valeurs sont contraintes : 63 caractères au plus, dans un
jeu de caractères restreint. Une annotation ne sert jamais à sélectionner, et sa valeur est
libre, espaces et JSON compris, dans la limite de 256 Kio pour l'ensemble des annotations
d'un objet. On y range ce qu'un outil ou un humain viendra lire sur l'objet :
`kubectl apply` y garde la dernière configuration appliquée, le contrôleur de Deployments y
note le numéro de révision.

Un dernier détail se lit dans le relevé ci-dessous. Tes Pods portent trois labels alors que
`kubectl create deployment` n'en a posé qu'un, `app=web`. `pod-template-hash` est ajouté
par le contrôleur de Deployments pour que les ReplicaSets successifs d'un même Deployment ne se recouvrent pas.
`topology.kubernetes.io/zone` est recopié depuis le nœud au moment où le Pod y est
attribué, par un contrôle d'admission, un module de l'API server qui complète les objets
avant leur enregistrement, activé par défaut depuis Kubernetes 1.35.

## Vérifie-le toi-même

Crée le Deployment et son Service, puis affiche les labels des Pods.

```bash
kubectl create namespace demo-arch-labels
kubectl -n demo-arch-labels create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-arch-labels expose deployment web --port=80 --target-port=8080
kubectl -n demo-arch-labels rollout status deployment/web
kubectl -n demo-arch-labels get pods --show-labels
```

- `-n demo-arch-labels` : le namespace de l'expérience.
- `--replicas=3` : trois Pods.
- `--image=...` : l'image de test du projet Kubernetes ; `netexec` y lance un serveur HTTP.
- `--` : ce qui suit est la commande du conteneur, plus une option de `kubectl`.
- `--http-port=8080` : le port d'écoute du serveur dans le conteneur.
- `--port=80` : le port du Service ; `--target-port=8080` : le port du conteneur visé.
- `--show-labels` : ajoute une colonne avec tous les labels de chaque Pod.

```console
NAME                   READY   STATUS    RESTARTS   AGE   LABELS
web-65fdcb68bd-8b68g   1/1     Running   0          5s    app=web,pod-template-hash=65fdcb68bd,topology.kubernetes.io/zone=zone-c
web-65fdcb68bd-bvc49   1/1     Running   0          5s    app=web,pod-template-hash=65fdcb68bd,topology.kubernetes.io/zone=zone-b
web-65fdcb68bd-rqqkm   1/1     Running   0          5s    app=web,pod-template-hash=65fdcb68bd,topology.kubernetes.io/zone=zone-a
```

Lis maintenant les deux selectors, celui du Service et celui du ReplicaSet.

```bash
kubectl -n demo-arch-labels get service web -o jsonpath='{.spec.selector}{"\n"}'
kubectl -n demo-arch-labels get replicaset -o jsonpath='{.items[0].spec.selector.matchLabels}{"\n"}'
```

- `-o jsonpath='...'` : n'affiche que le champ demandé, suivi d'un retour à la ligne.

```console
{"app":"web"}
{"app":"web","pod-template-hash":"65fdcb68bd"}
```

Relève l'état de départ : pour chaque Pod, son label `app`, son propriétaire et son
adresse, puis les adresses que le Service a retenues.

```bash
kubectl -n demo-arch-labels get pods -o 'custom-columns=POD:.metadata.name,APP:.metadata.labels.app,OWNER:.metadata.ownerReferences[0].kind,IP:.status.podIP'
kubectl -n demo-arch-labels get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{.items[*].endpoints[*].addresses[0]}{"\n"}'
```

- `-o 'custom-columns=...'` : une colonne par champ ; les apostrophes protègent les crochets
  du shell.
- `-l kubernetes.io/service-name=web` : un selector de labels en ligne de commande ; il ne
  garde que les EndpointSlices rattachés au Service `web`.

```console
POD                    APP   OWNER        IP
web-65fdcb68bd-8b68g   web   ReplicaSet   10.244.3.21
web-65fdcb68bd-bvc49   web   ReplicaSet   10.244.1.47
web-65fdcb68bd-rqqkm   web   ReplicaSet   10.244.2.46
10.244.1.47 10.244.3.21 10.244.2.46
```

Retire le label `app` du premier Pod. Avant de relancer les deux commandes de relevé,
prédis le nombre de Pods et le contenu de la liste d'adresses.

```bash
POD=$(kubectl -n demo-arch-labels get pods -l app=web -o name | head -n 1)
kubectl -n demo-arch-labels label "$POD" app-
```

- `-l app=web` : ne liste que les Pods qui portent ce label.
- `-o name` : affiche seulement `pod/<nom>`, que la variable `POD` retient.
- `-n 1` : `head` ne garde que la première ligne.
- `app-` : le tiret final demande à `kubectl label` de retirer le label `app`.

```console
pod/web-65fdcb68bd-8b68g unlabeled
```

```bash
kubectl -n demo-arch-labels get pods -o 'custom-columns=POD:.metadata.name,APP:.metadata.labels.app,OWNER:.metadata.ownerReferences[0].kind,IP:.status.podIP'
kubectl -n demo-arch-labels get endpointslices -l kubernetes.io/service-name=web -o jsonpath='{.items[*].endpoints[*].addresses[0]}{"\n"}'
```

```console
POD                    APP      OWNER        IP
web-65fdcb68bd-5n4m4   web      ReplicaSet   10.244.3.22
web-65fdcb68bd-8b68g   <none>   <none>       10.244.3.21
web-65fdcb68bd-bvc49   web      ReplicaSet   10.244.1.47
web-65fdcb68bd-rqqkm   web      ReplicaSet   10.244.2.46
10.244.1.47 10.244.2.46 10.244.3.22
```

Le Pod `8b68g` tourne encore, mais il n'a plus de propriétaire et son adresse
`10.244.3.21` a quitté le Service. Le Pod `5n4m4` a été créé pour revenir à trois. Note sur
le Pod isolé la raison de sa mise à l'écart, d'abord par un label, puis par une annotation.

```bash
kubectl -n demo-arch-labels label "$POD" note="en quarantaine, ticket 1234"
kubectl -n demo-arch-labels annotate "$POD" note="en quarantaine, ticket 1234"
kubectl -n demo-arch-labels get pods -l note
kubectl -n demo-arch-labels get "$POD" -o jsonpath='{.metadata.annotations.note}{"\n"}'
```

- `-l note` : sélectionne les Pods qui portent un label de clé `note`, quelle que soit sa
  valeur.

```console
error: invalid label value: "note=en quarantaine, ticket 1234": a valid label must be an empty string or consist of alphanumeric characters, '-', '_' or '.', and must start and end with an alphanumeric character (e.g. 'MyValue',  or 'my_value',  or '12345', regex used for validation is '(([A-Za-z0-9][-A-Za-z0-9_.]*)?[A-Za-z0-9])?')
pod/web-65fdcb68bd-8b68g annotated
No resources found in demo-arch-labels namespace.
en quarantaine, ticket 1234
```

Le label est refusé à cause des espaces et de la virgule. L'annotation accepte le même
texte, et le selector `-l note` ne la voit pas : une annotation ne se sélectionne pas.
Supprime le namespace, Pod isolé compris.

```bash
kubectl delete namespace demo-arch-labels
```

## Idée reçue

« Le Service est relié à son Deployment. » Le Service ignore jusqu'à l'existence du
Deployment. `kubectl expose deployment` se contente de recopier le selector du Deployment
dans celui du Service, et ensuite seul ce selector compte. Deux conséquences en
découlent. Un selector mal orthographié donne un Service sans aucune adresse, et aucune
erreur ne le signale. Un selector assez large pour couvrir les Pods de deux Deployments
répartit le trafic entre les deux. C'est la base d'un déploiement canary, où une nouvelle
version reçoit une petite part du trafic à côté de l'ancienne.

## Relances probables

- **Peut-on modifier le selector d'un Deployment ?** Non. Dans `apps/v1`, le champ
  `spec.selector` est immuable après la création, et il doit correspondre aux labels du
  modèle de Pod, sinon l'API refuse l'objet. Pour le changer, on supprime et on recrée le
  Deployment.
- **Que se passe-t-il si deux contrôleurs ont des selectors qui se recouvrent ?**
  Kubernetes ne l'empêche pas, et les deux contrôleurs se disputent les mêmes Pods avec
  des résultats imprévisibles. Le label `pod-template-hash` existe pour éviter ce
  recouvrement entre les ReplicaSets d'un même Deployment.
- **Quels labels poses-tu sur une application ?** La documentation recommande une série
  commune sous le préfixe `app.kubernetes.io`, dont `name`, `instance`, `version`,
  `component`, `part-of` et `managed-by`. Un préfixe de domaine distingue les labels
  partagés par des outils de ceux, sans préfixe, qui sont privés à l'utilisateur.
- **Un namespace ne suffit-il pas à regrouper ?** Un objet n'a qu'un namespace, alors
  qu'il peut porter autant de labels qu'il faut d'axes de regroupement. Voir
  [[arch-namespaces]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/labels/ — Labels and Selectors : le rôle des labels, la syntaxe et la limite de 63 caractères, les selectors par égalité et par ensemble, l'absence d'opérateur « ou », et les objets qui acceptent `matchExpressions`.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/annotations/ — Annotations : des métadonnées qui ne servent pas à sélectionner, sans restriction de caractères sur la valeur, limitées à 256 Kio par objet, avec des exemples d'usage.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/replicaset/#isolating-pods-from-a-replicaset — ReplicaSet, section « Isolating Pods from a ReplicaSet » : changer les labels d'un Pod le retire du ReplicaSet, qui le remplace.
- #link https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service — Service, section « Defining a Service » : le contrôleur cherche en continu les Pods qui correspondent au selector et met à jour les EndpointSlices.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#selector — Deployments, section « Selector » : le selector doit correspondre aux labels du modèle de Pod, il est immuable dans `apps/v1`, et des selectors qui se recouvrent mettent les contrôleurs en conflit.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#pod-template-hash-label — Deployments, section « Pod-template-hash label » : le label ajouté par le contrôleur de Deployments pour que ses ReplicaSets ne se recouvrent pas.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#podtopologylabels — Admission Control in Kubernetes, section « PodTopologyLabels » : le contrôle d'admission qui recopie les labels de zone et de région du nœud sur le Pod au moment du binding, en bêta et activé par défaut depuis la version 1.35.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/common-labels/ — Recommended Labels : la série de labels `app.kubernetes.io` et le rôle du préfixe.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_expose/ — kubectl expose : la commande reprend le selector de la ressource exposée comme selector du nouveau Service.
- #link https://kubernetes.io/docs/concepts/workloads/management/#canary-deployments — Managing Workloads, section « Canary deployments » : un Service dont le selector couvre les Pods de deux Deployments répartit le trafic entre la version stable et la version canary.
