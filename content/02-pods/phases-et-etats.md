---
id: pod-phases
titre: "Quelle différence entre la phase d'un Pod et l'état de ses conteneurs ?"
niveau: 1
tags: [pod, status, phases]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire l'état d'un Pod sans te fier au seul mot affiché par
`kubectl get pods`. La réponse qui l'inquiète cite `CrashLoopBackOff` ou `Terminating`
parmi les phases : ce sont des mots d'affichage, et les confondre avec le modèle fait
chercher la panne au mauvais endroit.

## Réponse en 30 secondes

La phase résume le Pod entier en cinq valeurs : `Pending` tant que tout n'est pas créé,
`Running` dès que les conteneurs sont créés et qu'au moins un tourne ou redémarre,
`Succeeded` ou `Failed` quand tous sont terminés pour de bon, `Unknown` quand le nœud ne
répond plus. L'état, lui, appartient à chaque conteneur : `Waiting`, `Running` ou
`Terminated`, avec une raison et un code de sortie. Les deux ne se recouvrent pas : un Pod
peut être en phase `Running` alors que son seul conteneur est `Terminated` et attend
d'être relancé. Quant à la colonne `STATUS` de `kubectl`, elle n'est ni l'un ni l'autre :
`CrashLoopBackOff`, `Completed` ou `Terminating` sont des mots calculés pour l'affichage.

## Comprendre

Dans le laboratoire, le Pod `boucle` lance un conteneur qui sort aussitôt avec le code 1.
Une minute après sa création, `kubectl get pods` affiche `Error` dans la colonne `STATUS`.
Le champ `status.phase` du même Pod vaut pourtant `Running`, et l'état de son conteneur
vaut `Terminated`. Trois mots différents décrivent le même instant, et chacun répond à
une question différente.

```diagram
type: blocks
caption: La colonne STATUS de kubectl n'est pas un champ du Pod. kubectl la calcule à partir de trois informations, la phase ne servant que par défaut.
nodes:
  - {id: phase, label: status.phase, sub: "résumé du Pod, 5 valeurs", at: [1, 1]}
  - {id: etat, label: état du conteneur, sub: "3 valeurs et une raison", at: [2, 1]}
  - {id: del, label: deletionTimestamp, sub: "suppression demandée", at: [3, 1]}
  - {id: status, label: colonne STATUS de kubectl, sub: "Error, CrashLoopBackOff, Completed, Terminating", at: [1, 2], w: 3, style: accent}
edges:
  - phase -> status: à défaut
  - etat -> status: la raison
  - del -> status: Terminating
```

La **phase** est volontairement grossière. La documentation la décrit comme un résumé de
haut niveau, pas comme une machine à états complète. `Pending` couvre toute l'attente
avant que les conteneurs soient créés : pas encore de nœud, image en cours de
téléchargement, init containers en cours, ces conteneurs de préparation qui doivent finir
avant que les autres démarrent. `Running` signifie que le Pod a un nœud, que
ses conteneurs ont été créés et qu'au moins un tourne, démarre ou redémarre. C'est pour
cela que `boucle` reste `Running` : son conteneur va être relancé. `Succeeded` et `Failed`
sont des phases finales : tous les conteneurs sont terminés et aucun ne sera relancé, avec
un code nul pour tous dans le premier cas, et au moins un échec dans le second.

L'état d'un conteneur est plus précis. `Waiting` veut dire qu'il n'est ni lancé ni
terminé, et le champ `reason` dit pourquoi : `ContainerCreating`, `ErrImagePull`,
`CrashLoopBackOff`. `Running` porte l'heure de démarrage. `Terminated` porte le code de
sortie, la raison et les heures de début et de fin. Le statut garde aussi `lastState`,
l'état de l'exécution précédente, qui te donne le code de sortie du dernier plantage
quand le conteneur a déjà été relancé.

La colonne `STATUS` est fabriquée par `kubectl` pour tenir en un mot. Si la suppression du
Pod est demandée, elle affiche `Terminating`. Sinon, si un conteneur est en attente ou
terminé, elle affiche sa raison. À défaut, elle affiche la phase. Le Pod `sert` du
laboratoire, en cours de suppression, s'affiche `Terminating` alors que sa phase est
encore `Running`.

Il existe un troisième niveau d'information, les conditions du Pod. Ce sont des réponses
par oui ou par non à des questions précises : `PodScheduled`, le Pod a-t-il un nœud ;
`PodReadyToStartContainers`, son sandbox, l'enveloppe isolée qui accueille ses conteneurs,
et son réseau sont-ils en place ; `Initialized`,
ses init containers ont-ils réussi ; `ContainersReady`, tous ses conteneurs sont-ils
prêts ; `Ready`, peut-il recevoir du trafic. Pour diagnostiquer, tu lis donc dans cet
ordre : les conditions pour savoir à quelle étape le Pod est bloqué, puis l'état et le
`lastState` du conteneur fautif pour savoir pourquoi.

## Vérifie-le toi-même

Crée cinq Pods : un serveur, un conteneur qui échoue en boucle, une image qui n'existe
pas, une tâche qui réussit et une tâche qui échoue. Les deux derniers ont
`restartPolicy: Never`, donc leur conteneur n'est jamais relancé. Prédis la phase de
chacun avant de regarder.

```bash
kubectl create namespace demo-pod-phases
kubectl apply -n demo-pod-phases -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sert
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: Pod
metadata:
  name: boucle
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 1"]
---
apiVersion: v1
kind: Pod
metadata:
  name: sans-image
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:0.0.0-absente
---
apiVersion: v1
kind: Pod
metadata:
  name: fini
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 0"]
---
apiVersion: v1
kind: Pod
metadata:
  name: rate
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 3"]
EOF
sleep 60
kubectl -n demo-pod-phases get pods
```

- `-n demo-pod-phases` : le namespace de la démonstration.
- `-f -` : lit les cinq manifestes sur l'entrée standard, entre les deux `EOF`.
- `sleep 60` : laisse une minute aux Pods pour atteindre leur état.

```console
NAME         READY   STATUS         RESTARTS      AGE
boucle       0/1     Error          3 (46s ago)   60s
fini         0/1     Completed      0             60s
rate         0/1     Error          0             60s
sans-image   0/1     ErrImagePull   0             60s
sert         1/1     Running        0             60s
```

Sur cinq mots affichés, un seul est une phase. Demande maintenant la phase et l'état du
conteneur, champ par champ.

```bash
kubectl -n demo-pod-phases get pods -o 'custom-columns=NAME:.metadata.name,PHASE:.status.phase,WAITING:.status.containerStatuses[0].state.waiting.reason,RUNNING:.status.containerStatuses[0].state.running.startedAt,TERMINATED:.status.containerStatuses[0].state.terminated.reason,CODE:.status.containerStatuses[0].state.terminated.exitCode'
```

- `-o 'custom-columns=...'` : une colonne pour la phase, puis une colonne par état
  possible du premier conteneur ; une seule des trois est remplie sur chaque ligne.

```console
NAME         PHASE       WAITING        RUNNING                TERMINATED   CODE
boucle       Running     <none>         <none>                 Error        1
fini         Succeeded   <none>         <none>                 Completed    0
rate         Failed      <none>         <none>                 Error        3
sans-image   Pending     ErrImagePull   <none>                 <none>       <none>
sert         Running     <none>         2026-11-27T21:21:33Z   <none>       <none>
```

`boucle` et `rate` affichaient le même `STATUS`, `Error`, mais le premier est `Running`
parce qu'il sera relancé, et le second est `Failed` parce qu'il ne le sera pas. Regarde
les conditions du Pod `sert`, puis supprime-le sans attendre la fin de l'opération.

```bash
kubectl -n demo-pod-phases get pod sert -o jsonpath='{range .status.conditions[*]}{.type}={.status}{"\n"}{end}'
kubectl -n demo-pod-phases delete pod sert --wait=false
kubectl -n demo-pod-phases get pod sert
kubectl -n demo-pod-phases get pod sert -o 'custom-columns=NAME:.metadata.name,PHASE:.status.phase,DELETION:.metadata.deletionTimestamp'
```

- `-o jsonpath='{range ...}{end}'` : parcourt les conditions et affiche le type et la
  valeur de chacune, une par ligne.
- `--wait=false` : rend la main tout de suite, sans attendre que le Pod ait disparu.

```console
PodReadyToStartContainers=True
Initialized=True
Ready=True
ContainersReady=True
PodScheduled=True
pod "sert" deleted from demo-pod-phases namespace
NAME   READY   STATUS        RESTARTS   AGE
sert   1/1     Terminating   0          60s
NAME   PHASE     DELETION
sert   Running   2026-11-27T21:23:02Z
```

`Terminating` vient du champ `deletionTimestamp`, pas de la phase. Attends enfin quatre
minutes et reviens au Pod `boucle`.

```bash
sleep 240
kubectl -n demo-pod-phases get pod boucle
kubectl -n demo-pod-phases get pod boucle -o 'custom-columns=NAME:.metadata.name,PHASE:.status.phase,WAITING:.status.containerStatuses[0].state.waiting.reason,LAST:.status.containerStatuses[0].lastState.terminated.reason'
```

```console
NAME     READY   STATUS             RESTARTS        AGE
boucle   0/1     CrashLoopBackOff   5 (2m14s ago)   5m
NAME     PHASE     WAITING            LAST
boucle   Running   CrashLoopBackOff   Error
```

Le kubelet, l'agent qui fait tourner les Pods sur chaque nœud, espace de plus en plus les
redémarrages. À cet instant, le conteneur est
`Waiting` avec la raison `CrashLoopBackOff`, son plantage est conservé dans `lastState`,
et la phase n'a pas bougé.

```bash
kubectl delete namespace demo-pod-phases
```

## Idée reçue

« Un Pod `Running` est un Pod qui marche. » La phase `Running` dit qu'un conteneur
tourne, démarre ou redémarre. Elle ne dit ni que l'application répond, ni même qu'un
processus est vivant à cet instant : le Pod `boucle` est resté `Running` pendant cinq
redémarrages. Ce qui indique qu'un Pod peut servir est sa condition `Ready`, visible dans
la colonne `READY`.

## Relances probables

- **Un Pod géré par un Deployment peut-il atteindre `Succeeded` ?** Pas en régime normal.
  Un Deployment, l'objet qui maintient en vie un nombre voulu de Pods identiques, impose
`restartPolicy: Always`, donc un conteneur qui se termine est
  toujours relancé et le Pod reste `Running`. Les phases finales concernent les Jobs,
  qui mènent une tâche jusqu'à sa fin, et les Pods supprimés ou évincés.
- **Où trouver la cause d'un `CrashLoopBackOff` ?** Dans `lastState` pour le code de
  sortie, et dans `kubectl logs --previous` pour les logs de l'exécution précédente. Le
  mécanisme des délais est détaillé dans [[pod-crashloopbackoff]].
- **Que signifie la phase `Unknown` ?** Que l'état du Pod n'a pas pu être obtenu, le plus
  souvent parce que le nœud ne communique plus avec le control plane. Voir
  [[arch-panne-control-plane]].
- **Quelle différence entre `Ready` et `ContainersReady` ?** `Ready` exige en plus les
  readiness gates, des conditions supplémentaires que le Pod peut déclarer. Sans elles,
  les deux vont ensemble. Les sondes qui les alimentent sont dans [[pod-probes]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase — Pod Lifecycle, section « Pod phase » : les cinq phases et leur définition, et la note qui distingue la phase de la colonne `STATUS` de kubectl pour `CrashLoopBackOff` et `Terminating`.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-states — même page, section « Container states » : les trois états `Waiting`, `Running` et `Terminated`, et ce que chacun contient.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-conditions — même page, section « Pod conditions » : la liste des conditions tenues par le kubelet.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-readiness-gate — même page, section « Pod readiness » : un Pod avec des readiness gates n'est `Ready` que si ses conteneurs sont prêts et que ces conditions sont vraies.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#restart-policy — même page, section « Container restarts » : les trois politiques de redémarrage, et le fait qu'un Deployment n'accepte que `Always`.
