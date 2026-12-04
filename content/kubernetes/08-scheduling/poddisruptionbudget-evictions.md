---
id: sched-pdb
titre: "À quoi sert un PodDisruptionBudget, et contre quoi ne protège-t-il pas ?"
niveau: 3
tags: [pdb, eviction, disponibilite, maintenance]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais par où passe la protection : un PodDisruptionBudget n'agit que
sur l'API d'éviction. Il attend la liste de ce qui le contourne, et le piège du budget qui
rend un nœud impossible à vider. La réponse qui l'inquiète est « ça garantit que j'ai
toujours N Pods disponibles ».

## Réponse en 30 secondes

Un PodDisruptionBudget, ou PDB, borne le nombre de Pods d'une application qu'on peut
retirer volontairement en même temps. Il sélectionne des Pods par labels et fixe soit
`minAvailable`, soit `maxUnavailable`. Il ne s'applique qu'aux évictions demandées par
l'API d'éviction, celle qu'utilisent `kubectl drain` et les outils de maintenance. À chaque
demande, l'API server compare le nombre de Pods prêts au minimum exigé : il accepte, ou il
répond 429 et l'appelant réessaie plus tard. Le PDB ne protège ni d'un `kubectl delete`,
ni d'une panne de nœud, ni d'un rollout, et la préemption ne le respecte que si elle le
peut. Un budget qui n'autorise aucune éviction bloque tout drain du nœud.

## Comprendre

Dans le laboratoire, un Deployment `web` a trois réplicas et un PDB `web` exige
`minAvailable: 2`. Le statut du PDB affiche une interruption autorisée. Tu demandes
l'éviction d'un premier Pod : acceptée. Tu demandes aussitôt celle d'un deuxième : refusée,
parce que le remplaçant du premier n'est pas encore prêt et qu'il ne reste que deux Pods
disponibles. Tu supprimes ensuite ce deuxième Pod avec `kubectl delete` : accepté sans
discussion, et l'application tombe à un seul Pod prêt, sous son budget.

```diagram
type: blocks
caption: Seules les demandes qui passent par l'API d'éviction consultent le budget. Une suppression directe atteint le Pod sans aucun contrôle.
nodes:
  - {id: del, label: kubectl delete pod, sub: "rollout, panne de nœud", at: [1, 1], style: ext}
  - {id: pod, label: Pod web, at: [3, 1]}
  - {id: drain, label: kubectl drain, sub: "outils de maintenance", at: [1, 2], style: ext}
  - {id: evic, label: API d'éviction, sub: "accepte, ou répond 429", at: [2, 2], style: accent}
  - {id: pdb, label: PodDisruptionBudget, sub: "disruptionsAllowed", at: [2, 3], style: store}
edges:
  - del -> pod: sans contrôle
  - drain -> evic: POST eviction
  - evic -> pod: supprime
  - evic <-> pdb: lit, décompte
```

Le mécanisme repose sur un compteur. Un contrôleur du control plane observe les Pods
sélectionnés et tient à jour le statut du PDB : `expectedPods`, le nombre de Pods voulu
par le contrôleur propriétaire ; `currentHealthy`, le nombre de Pods prêts ;
`desiredHealthy`, le minimum exigé ; et `disruptionsAllowed`, la différence. Un Pod compte
comme sain quand sa condition `Ready` est vraie. L'éviction est une sous-ressource du
Pod : on crée un objet `Eviction` à l'adresse du Pod, et l'API server le traite comme une
suppression sous condition. Si `disruptionsAllowed` vaut au moins 1, l'éviction est
accordée : le Pod est supprimé avec son délai d'arrêt normal, et le compteur baisse
d'autant. Sinon l'API server répond 429.

Tout ce qui ne passe pas par cette sous-ressource ignore le budget. Une suppression
directe, par toi ou par un contrôleur, n'est pas une éviction. Un Deployment en cours de
mise à jour suit son propre réglage, `maxUnavailable` de la stratégie de rollout, et non
le PDB. Une panne de nœud ne demande la permission à personne. Ces interruptions comptent
quand même dans le budget : après une panne, `currentHealthy` baisse et les évictions sont
refusées tant que l'application n'a pas retrouvé ses Pods. Le budget est donc une limite
imposée aux outils polis, pas une garantie de disponibilité.

Deux réglages méritent d'être connus. `maxUnavailable` suit de lui-même le nombre de
réplicas, alors qu'un `minAvailable` en nombre absolu doit être revu à chaque changement
d'échelle : la documentation recommande le premier. Et `unhealthyPodEvictionPolicy`,
stable depuis la v1.31, décide du sort des Pods qui tournent sans être prêts. Par défaut ils ne peuvent être évincés que
si l'application respecte déjà son budget, si bien qu'une application en
`CrashLoopBackOff` peut bloquer un drain. La valeur `AlwaysAllow`, que la documentation
recommande, permet de les évincer dans tous les cas.

Le piège classique est le budget à zéro. `maxUnavailable: 0`, ou `minAvailable` égal au
nombre de réplicas, interdit toute éviction : le nœud qui héberge un de ces Pods ne peut
plus être vidé, et la mise à jour du cluster s'arrête là.

## Vérifie-le toi-même

Crée le Deployment et son PDB. La sonde de disponibilité attend vingt secondes avant de
déclarer un Pod prêt, ce qui te laisse le temps d'observer le budget consommé.

```bash
kubectl create namespace demo-sched
kubectl apply -n demo-sched -f - <<'EOF'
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
      containers:
      - name: web
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: [netexec, --http-port=8080]
        readinessProbe:
          httpGet:
            path: /healthz
            port: 8080
          initialDelaySeconds: 20
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: web
spec:
  minAvailable: 2
  selector:
    matchLabels:
      app: web
EOF
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get poddisruptionbudget web
kubectl -n demo-sched get poddisruptionbudget web -o jsonpath='{.status.expectedPods} {.status.currentHealthy} {.status.desiredHealthy} {.status.disruptionsAllowed}{"\n"}'
```

- `-n demo-sched` : le namespace de travail.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `-o jsonpath='...'` : affiche quatre champs du statut, dans l'ordre Pods attendus, Pods
  sains, minimum exigé, interruptions autorisées.

```console
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
web    2               N/A               1                     21s
3 3 2 1
```

Range le nom de deux Pods dans des variables, puis demande l'éviction du premier en
écrivant directement à l'API.

```bash
P1=$(kubectl -n demo-sched get pods -l app=web -o jsonpath='{.items[0].metadata.name}')
P2=$(kubectl -n demo-sched get pods -l app=web -o jsonpath='{.items[1].metadata.name}')
kubectl create --raw "/api/v1/namespaces/demo-sched/pods/$P1/eviction" -f - <<EOF
{"apiVersion":"policy/v1","kind":"Eviction","metadata":{"name":"$P1","namespace":"demo-sched"}}
EOF
```

- `-l app=web` : ne retient que les Pods du Deployment.
- `-o jsonpath='{.items[0].metadata.name}'` : le nom du premier Pod de la liste, `items[1]`
  pour le deuxième.
- `--raw "..."` : envoie la requête telle quelle à ce chemin de l'API, ici la
  sous-ressource `eviction` du Pod.
- `-f -` : le corps de la requête est lu sur l'entrée standard ; le heredoc n'est pas
  entre apostrophes, pour que le shell remplace `$P1`.

```console
{"kind":"Status","apiVersion":"v1","metadata":{},"status":"Success","code":201}
```

L'éviction est acceptée. Demande tout de suite celle du deuxième Pod, et prédis la
réponse.

```bash
kubectl create --raw "/api/v1/namespaces/demo-sched/pods/$P2/eviction" -f - <<EOF
{"apiVersion":"policy/v1","kind":"Eviction","metadata":{"name":"$P2","namespace":"demo-sched"}}
EOF
kubectl -n demo-sched get pods
kubectl -n demo-sched get poddisruptionbudget web
```

```console
Error from server (TooManyRequests): Cannot evict pod as it would violate the pod's disruption budget.
NAME                   READY   STATUS              RESTARTS   AGE
web-79fddf498b-9xttm   1/1     Terminating         0          22s
web-79fddf498b-csbhx   1/1     Running             0          22s
web-79fddf498b-jzrhg   1/1     Running             0          22s
web-79fddf498b-xnzdf   0/1     ContainerCreating   0          0s
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
web    2               N/A               0                     22s
```

`TooManyRequests` est le nom du code HTTP 429. Il reste deux Pods prêts, le minimum, donc
le compteur est à zéro. Supprime maintenant ce même Pod sans passer par l'éviction.

```bash
kubectl -n demo-sched delete pod "$P2"
kubectl -n demo-sched get poddisruptionbudget web -o jsonpath='{.status.expectedPods} {.status.currentHealthy} {.status.desiredHealthy} {.status.disruptionsAllowed}{"\n"}'
```

```console
pod "web-79fddf498b-csbhx" deleted from demo-sched namespace
3 1 2 0
```

La suppression a réussi, et l'application n'a plus qu'un Pod sain pour un minimum de
deux : le budget est violé sans que personne n'ait été arrêté. Attends que les
remplaçants soient prêts, puis constate que le compteur revient à 1.

```bash
kubectl -n demo-sched rollout status deployment/web
kubectl -n demo-sched get poddisruptionbudget web
kubectl delete namespace demo-sched
```

```console
deployment "web" successfully rolled out
NAME   MIN AVAILABLE   MAX UNAVAILABLE   ALLOWED DISRUPTIONS   AGE
web    2               N/A               1                     43s
namespace "demo-sched" deleted
```

## Idée reçue

« Avec un PDB à minAvailable 2, j'ai toujours au moins deux Pods. » L'expérience vient de
montrer le contraire avec une seule commande. Le PDB ne filtre que les évictions, et
seulement celles des outils qui utilisent l'API prévue pour cela. Il ne peut rien contre
une panne, une suppression directe ou un Pod qui cesse d'être prêt. La disponibilité se
construit d'abord avec assez de réplicas, répartis sur plusieurs nœuds et plusieurs zones,
et le PDB empêche seulement la maintenance de les retirer tous ensemble.

## Relances probables

- **`minAvailable` ou `maxUnavailable` ?** `maxUnavailable` suit le nombre de réplicas du
  contrôleur, donc il reste juste quand l'application change d'échelle. Un pourcentage est
  arrondi au supérieur dans les deux cas : avec `maxUnavailable`, cela peut autoriser plus
  d'indisponibilité que le pourcentage écrit.
- **Que fait `kubectl drain` quand il reçoit un 429 ?** Il réessaie toutes les cinq
  secondes, jusqu'au succès ou jusqu'à son délai d'attente. Le déroulé complet est dans
  [[sched-cordon-drain]].
- **Un PDB sur une application à un seul réplica, bonne idée ?** Avec `minAvailable: 1`,
  aucune éviction n'est possible et le nœud ne peut plus être vidé. Soit on accepte la
  coupure et on ne met pas de PDB, soit on passe à deux réplicas.
- **La préemption respecte-t-elle le PDB ?** Le scheduler essaie, sans garantie : s'il ne
  trouve pas d'autre victime, il préempte malgré le budget, voir
  [[sched-priorite-preemption]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/disruptions/#pod-disruption-budgets — Disruptions, section « Pod disruption budgets » : ce que limite un PDB, le calcul du nombre de Pods voulu, les interruptions involontaires et les rollouts qui comptent dans le budget sans être limités par lui.
- #link https://kubernetes.io/docs/concepts/workloads/pods/disruptions/#voluntary-and-involuntary-disruptions — Disruptions, section « Voluntary and involuntary disruptions » : la suppression directe d'un Pod ou d'un Deployment contourne les PDB.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/#how-api-initiated-eviction-works — API-initiated Eviction, section « How API-initiated eviction works » : la réponse 429 quand le budget interdit l'éviction, et la suppression du Pod avec son délai de grâce quand elle est acceptée.
- #link https://kubernetes.io/docs/tasks/run-application/configure-pdb/#specifying-a-poddisruptionbudget — Specifying a Disruption Budget for your Application, section « Specifying a PodDisruptionBudget » : `minAvailable`, `maxUnavailable`, la recommandation d'utiliser `maxUnavailable` et le budget à zéro qui empêche de vider un nœud.
- #link https://kubernetes.io/docs/tasks/run-application/configure-pdb/#rounding-logic-when-specifying-percentages — Specifying a Disruption Budget for your Application, section « Rounding logic when specifying percentages » : les pourcentages sont arrondis au supérieur.
- #link https://kubernetes.io/docs/tasks/run-application/configure-pdb/#unhealthy-pod-eviction-policy — Specifying a Disruption Budget for your Application, section « Unhealthy Pod Eviction Policy » : `IfHealthyBudget` par défaut, `AlwaysAllow` pour évincer les Pods non prêts.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates-removed/#PDBUnhealthyPodEvictionPolicy — Feature Gates (removed), entrée « PDBUnhealthyPodEvictionPolicy » : stable depuis la v1.31, porte retirée depuis, le champ restant toujours actif.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/pod-priority-preemption/#poddisruptionbudget-is-supported-but-not-guaranteed — Pod Priority and Preemption, section « PodDisruptionBudget is supported, but not guaranteed » : la préemption respecte les PDB au mieux, sans garantie.
