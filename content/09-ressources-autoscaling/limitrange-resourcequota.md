---
id: res-limitrange-quota
titre: "À quoi servent un LimitRange et un ResourceQuota, et pourquoi les utilise-t-on ensemble ?"
niveau: 2
tags: [limitrange, resourcequota, namespace, admission]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu distingues une règle par objet d'un plafond pour tout le namespace,
et que tu sais à quel moment les deux agissent. La réponse qui inquiète confond les deux
objets, ou croit qu'un quota bride les Pods déjà en cours d'exécution.

## Réponse en 30 secondes

Les deux objets vivent dans un namespace et agissent à l'admission, au moment où l'API
server reçoit un Pod. Le LimitRange règle chaque conteneur un par un : il ajoute des
requests et des limits par défaut à ceux qui n'en ont pas, puis refuse ceux qui sortent
d'un minimum ou d'un maximum. Le ResourceQuota plafonne la somme pour tout le namespace :
total des requests, total des limits, nombre de Pods ou d'autres objets. Ils vont ensemble
parce qu'un quota sur le CPU ou la mémoire oblige chaque Pod à déclarer ces valeurs, sous
peine de refus. Le LimitRange fournit les valeurs par défaut qui évitent ce refus. Ni
l'un ni l'autre ne touche aux Pods qui tournent déjà.

## Comprendre

Dans le laboratoire, le namespace `demo-res-quota` reçoit d'abord un ResourceQuota nommé
`equipe`, qui limite la somme des requests de CPU à `500m`. La commande `kubectl run nu`,
qui crée un Pod sans aucune ressource déclarée, est alors refusée avec le message « must
specify requests.cpu ». Une fois le LimitRange `defauts` ajouté, la même commande réussit,
et le Pod créé porte des requests et des limits qu'il n'avait pas demandées.

Les deux objets sont appliqués par des contrôleurs d'admission, des modules de l'API
server qui examinent chaque requête d'écriture avant qu'elle soit enregistrée. Celui du
LimitRange s'appelle LimitRanger, il peut modifier l'objet puis le valider. Celui du
ResourceQuota ne fait que valider. Comme l'API server exécute toutes les modifications
avant les validations, le quota voit un Pod déjà complété par les valeurs par défaut.

```diagram
type: sequence
caption: Les deux contrôles ont lieu dans l'API server, à la création du Pod. Le LimitRange complète puis borne chaque conteneur, le quota vérifie ensuite la somme du namespace.
actors: [client, LimitRanger, ResourceQuota, etcd]
steps:
  - client -> LimitRanger: POST Pod sans ressources
  - LimitRanger -> LimitRanger: ajoute les valeurs par défaut
  - LimitRanger -> LimitRanger: vérifie min et max
  - LimitRanger -> ResourceQuota: Pod complété
  - ResourceQuota => ResourceQuota: utilisé + demandé ≤ plafond ?
  - ResourceQuota -> etcd: oui, le Pod est enregistré
  - ResourceQuota --> client: non, 403 Forbidden
```

Un LimitRange décrit, pour un type d'objet, quatre choses possibles. Les champs
`defaultRequest` et `default` donnent la request et la limit injectées dans un conteneur
qui n'en déclare pas. Les champs `min` et `max` bornent ce qu'un conteneur a le droit de
déclarer. Un dernier champ, `maxLimitRequestRatio`, borne le rapport entre limit et
request. Un Pod qui viole une borne est refusé avec le code HTTP 403.

Un ResourceQuota porte une liste `hard` de plafonds, et son `status` tient à jour la
consommation `used`. Les plafonds de calcul sont `requests.cpu`, `requests.memory`,
`limits.cpu` et `limits.memory`, et ils comptent les Pods qui ne sont pas terminés.
D'autres entrées comptent des objets : `pods`, ou `count/` suivi d'un type de ressource.
Le quota s'exprime en valeur absolue et ne suit pas la taille du cluster.

Deux conséquences surprennent souvent. La première est que la création d'un Deployment
réussit même si le quota ne permet pas tous ses Pods : le refus frappe chaque Pod quand
le ReplicaSet tente de le créer, et se lit dans les événements du ReplicaSet. La seconde
est que rien n'est rétroactif. Durcir un LimitRange ou baisser un quota ne modifie ni ne
supprime aucun Pod existant, le contrôle n'a lieu qu'à l'admission.

## Vérifie-le toi-même

Crée le namespace et le quota seul, puis tente de lancer un Pod sans ressources.

```bash
kubectl create namespace demo-res-quota
kubectl apply -n demo-res-quota -f - <<'EOF'
apiVersion: v1
kind: ResourceQuota
metadata:
  name: equipe
spec:
  hard:
    requests.cpu: 500m
    requests.memory: 512Mi
    limits.cpu: "1"
    limits.memory: 1Gi
    pods: "10"
EOF
kubectl -n demo-res-quota run nu --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
```

- `-n demo-res-quota` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `run nu` : crée un Pod nommé `nu`, sans requests ni limits.
- `--image=...` : l'image du conteneur.
- `--` : ce qui suit est l'argument du conteneur, ici `pause`, qui ne fait qu'attendre.

```console
namespace/demo-res-quota created
resourcequota/equipe created
Error from server (Forbidden): pods "nu" is forbidden: failed quota: equipe: must specify limits.cpu for: nu; limits.memory for: nu; requests.cpu for: nu; requests.memory for: nu
```

Le quota ne peut pas compter un Pod qui ne déclare rien, donc il le refuse. Ajoute le
LimitRange, puis relance exactement la même commande.

```bash
kubectl apply -n demo-res-quota -f - <<'EOF'
apiVersion: v1
kind: LimitRange
metadata:
  name: defauts
spec:
  limits:
  - type: Container
    defaultRequest: {cpu: 100m, memory: 64Mi}
    default: {cpu: 200m, memory: 128Mi}
    max: {cpu: 500m, memory: 256Mi}
EOF
kubectl -n demo-res-quota run nu --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- pause
kubectl -n demo-res-quota get pod nu -o jsonpath='{.spec.containers[0].resources}{"\n"}'
```

- `-o jsonpath='...'` : n'affiche que le champ `resources` du premier conteneur, suivi d'un
  retour à la ligne.

```console
limitrange/defauts created
pod/nu created
{"limits":{"cpu":"200m","memory":"128Mi"},"requests":{"cpu":"100m","memory":"64Mi"}}
```

Le Pod porte les valeurs du LimitRange. Demande maintenant une limit de CPU supérieure au
maximum autorisé par conteneur.

```bash
kubectl apply -n demo-res-quota -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: gros
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    resources:
      limits: {cpu: "1", memory: 128Mi}
EOF
```

- `apply -n demo-res-quota -f -` : soumet le Pod `gros`, dont la limit de CPU vaut un cœur.

```console
Error from server (Forbidden): error when creating "STDIN": pods "gros" is forbidden: maximum cpu usage per Container is 500m, but limit is 1
```

Reste le plafond du namespace. Le Pod `nu` consomme déjà `100m` de request sur les `500m`
du quota. Prédis combien de Pods un Deployment de six réplicas parviendra à créer.

```bash
kubectl -n demo-res-quota create deployment web --replicas=6 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost pause
kubectl -n demo-res-quota get deployment web
kubectl -n demo-res-quota describe resourcequota equipe
```

- `--replicas=6` : six Pods demandés.
- `describe resourcequota equipe` : affiche pour chaque plafond la consommation et la limite.

```console
deployment.apps/web created
NAME   READY   UP-TO-DATE   AVAILABLE   AGE
web    4/6     4            4           5s
Name:            equipe
Namespace:       demo-res-quota
Resource         Used   Hard
--------         ----   ----
limits.cpu       1      1
limits.memory    640Mi  1Gi
pods             5      10
requests.cpu     500m   500m
requests.memory  320Mi  512Mi
```

Le Deployment a été accepté, mais seuls quatre Pods existent : avec `nu`, cela fait cinq
fois `100m`. L'explication se trouve dans les événements du ReplicaSet.

```bash
kubectl -n demo-res-quota get events --field-selector reason=FailedCreate \
  -o custom-columns=OBJECT:.involvedObject.kind,MESSAGE:.message
```

- `--field-selector reason=FailedCreate` : ne garde que les événements d'échec de création.
- `-o custom-columns=...` : affiche le type de l'objet concerné et le message.

```console
OBJECT       MESSAGE
ReplicaSet   Error creating: pods "web-75bbbb76bc-g5fxv" is forbidden: exceeded quota: equipe, requested: limits.cpu=200m,requests.cpu=100m, used: limits.cpu=1,requests.cpu=500m, limited: limits.cpu=1,requests.cpu=500m
```

La sortie est raccourcie à une ligne : le ReplicaSet réessaie, et la même erreur revient
une dizaine de fois, avec un nom de Pod différent à chaque tentative. Supprime le
namespace.

```bash
kubectl delete namespace demo-res-quota
```

- `delete namespace` : supprime le namespace, le quota, le LimitRange et les Pods.

```console
namespace "demo-res-quota" deleted
```

## Idée reçue

« Un ResourceQuota empêche les Pods du namespace de consommer plus que le plafond. » Le
quota additionne des valeurs déclarées, pas des consommations mesurées. Un quota sur
`requests.cpu` seul laisse un Pod sans limit consommer tous les cœurs d'un nœud. Pour
borner la consommation réelle, il faut que chaque conteneur ait une limit, ce que le
noyau du nœud applique, et un quota sur `limits.cpu` et `limits.memory` pour que la somme
de ces limits soit elle-même plafonnée.

## Relances probables

- **Un LimitRange par défaut peut-il rendre un Pod invalide ?** Oui. Le LimitRange ne
  vérifie pas la cohérence de ses valeurs par défaut avec ce que le Pod déclare. Un Pod
  qui demande une request de `700m` sans limit, dans un namespace dont la limit par
  défaut vaut `500m`, est refusé parce que sa request dépasse sa limit.
- **Comment réserver un quota aux Pods d'une certaine priorité ?** Avec un `scopeSelector`
  sur le scope `PriorityClass` : le quota ne compte alors que les Pods de cette classe.
  D'autres scopes existent, par exemple `BestEffort` et `NotBestEffort`, liés aux classes
  de [[res-qos]].
- **Le quota tient-il compte de la capacité du cluster ?** Non. La somme des quotas peut
  dépasser la capacité, et les Pods se disputent alors les nœuds selon l'ordre d'arrivée.
  Le placement reste l'affaire du scheduler et des requests, vues dans
  [[res-requests-limits]].

## Sources

- #link https://kubernetes.io/docs/concepts/policy/limit-range/ — Limit Ranges : les valeurs par défaut injectées à l'admission, les bornes min, max et ratio, le code 403 en cas de violation et l'absence d'effet sur les Pods existants.
- #link https://kubernetes.io/docs/concepts/policy/limit-range/#limitrange-and-admission-checks-for-pods — même page, section « LimitRange and admission checks for Pods » : le LimitRange ne vérifie pas la cohérence de ses valeurs par défaut, exemple de la request de 700m.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/#how-kubernetes-resourcequotas-work — Resource Quotas, section « How Kubernetes ResourceQuotas work » : un quota sur le CPU ou la mémoire impose de déclarer ces valeurs, et un Deployment est accepté même si ses Pods sont refusés.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/#compute-resource-quota — même page, section « Quota for infrastructure resources » : les plafonds `requests.cpu`, `requests.memory`, `limits.cpu` et `limits.memory` portent sur les Pods non terminés.
- #link https://kubernetes.io/docs/concepts/policy/resource-quotas/#quota-scopes — même page, section « Quota scopes » : les scopes `BestEffort`, `NotBestEffort` et `PriorityClass`.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#limitranger — Admission Control in Kubernetes, section « LimitRanger » : un contrôleur d'admission qui modifie et valide ; la section « ResourceQuota » décrit un contrôleur qui valide seulement.
- #link https://kubernetes.io/docs/reference/access-authn-authz/admission-controllers/#admission-control-phases — même page, section « Admission control phases » : la phase de modification s'exécute avant la phase de validation.
