---
id: wl-choisir-controleur
titre: "Deployment, StatefulSet, DaemonSet, Job, CronJob : lequel choisir, et sur quel critère ?"
niveau: 1
tags: [deployment, statefulset, daemonset, job]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre un critère de choix, pas cinq définitions récitées. La réponse qui
inquiète est « StatefulSet pour tout ce qui a une base de données, Deployment pour le
reste » : elle confond avoir un volume et avoir besoin d'une identité.

## Réponse en 30 secondes

Je pose trois questions. La première : le processus doit-il tourner en permanence ou se
terminer ? S'il se termine, c'est un Job, et un CronJob s'il revient selon un horaire. La
deuxième : doit-il y en avoir un exemplaire par nœud ? Si oui, c'est un DaemonSet, comme
pour un collecteur de logs ou un plugin réseau. La troisième : les réplicas sont-ils
interchangeables ? S'ils le sont, c'est un Deployment, le cas de loin le plus courant.
S'ils ne le sont pas, parce que chacun a son nom, son disque ou son rang dans un cluster
applicatif, c'est un StatefulSet. Le critère du StatefulSet est donc l'identité de chaque
Pod, et pas la simple présence de données.

## Comprendre

Un Pod est l'unité que Kubernetes lance sur une machine du cluster, appelée nœud : un ou
plusieurs conteneurs qui partagent le même réseau. Un contrôleur est une boucle du control
plane qui crée et remplace des Pods pour tenir la promesse écrite dans son objet. Lance les
cinq contrôleurs dans le même namespace du laboratoire et regarde seulement les noms des
Pods. `web-794bc96499-4wl8h` vient d'un Deployment : un suffixe aléatoire, donc
un Pod anonyme. `db-0` et `db-1` viennent d'un StatefulSet : un numéro stable. Les trois
`agent-…` sont répartis à raison d'un par nœud worker. `migration-tmqxx` et
`rapport-29930235-tm5cf` sont dans la phase `Succeeded` : ils ont fini leur travail et ne
redémarreront pas. Chaque nom porte la promesse de son contrôleur.

| Contrôleur | Ce qu'il garantit | Cas typique |
|---|---|---|
| Deployment | N Pods interchangeables, remplacés progressivement à chaque version | API, frontal web, worker sans état |
| StatefulSet | N Pods numérotés, chacun avec un nom et un volume qui lui restent attachés | base de données répliquée, broker, quorum |
| DaemonSet | un Pod sur chaque nœud éligible, y compris les nœuds ajoutés plus tard | agent de logs, de métriques, plugin réseau ou stockage |
| Job | un nombre donné de terminaisons réussies, avec reprise en cas d'échec | migration de schéma, traitement par lot |
| CronJob | un Job créé à chaque échéance d'un horaire | sauvegarde nocturne, rapport, purge |

Le Deployment considère ses Pods comme interchangeables. Il peut donc en créer un nouveau
avant d'avoir supprimé l'ancien, les placer n'importe où et leur donner un nom au hasard.
C'est ce qui rend ses mises à jour rapides et progressives. Une application qui écrit sur
un volume partagé en lecture et écriture par tous ses réplicas reste un cas de Deployment.

Le StatefulSet fait l'inverse : il rend chaque Pod unique. Le Pod `db-0` remplacé
s'appelle encore `db-0`, garde le même nom DNS et retrouve le même volume. Il n'existe
jamais deux `db-0` en même temps, et les Pods sont créés dans l'ordre des numéros. Cette
rigueur a un prix : les mises à jour sont plus lentes et un Pod bloqué bloque les
suivants. On le choisit quand l'application distingue elle-même ses membres, par exemple
un primaire et des réplicas, ou des nœuds d'un quorum qui se connaissent par leur nom.

Le DaemonSet ne compte pas des réplicas, il suit les nœuds. Son contrôleur crée un Pod
pour chaque nœud éligible et en ajoute un quand un nœud rejoint le cluster. Dans le
laboratoire, il y a trois Pods `agent` pour quatre nœuds : le nœud du control plane porte
un taint, une marque qui repousse les Pods ne déclarant pas la tolérer.

Le Job et le CronJob traitent des processus qui se terminent. Un Deployment relancerait
sans fin un conteneur qui sort avec le code zéro, puisque sa `restartPolicy` est toujours
`Always`. Un Job, lui, considère cette sortie comme le but : il compte les réussites,
relance en cas d'échec jusqu'à une limite, puis s'arrête. Le CronJob ne fait que créer des
Jobs selon un horaire au format cron.

Il existe un sixième cas, le Pod nu, créé sans contrôleur. Personne ne le recrée s'il est
supprimé ou si son nœud disparaît : il ne sert qu'à un essai ou à un débogage.

## Vérifie-le toi-même

Crée un objet de chaque type. Les trois premiers se créent en une ligne, le StatefulSet
et le DaemonSet demandent un manifeste. Le Service headless qui accompagne normalement un
StatefulSet est omis ici pour rester court : il est détaillé dans [[wl-statefulset]].

```bash
kubectl create namespace demo-wl
kubectl -n demo-wl create deployment web --replicas=2 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53
kubectl -n demo-wl create job migration \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- sh -c 'echo migration terminee'
kubectl -n demo-wl create cronjob rapport --schedule='* * * * *' \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- date
```

- `-n demo-wl` : le namespace de l'essai.
- `--replicas=2` : deux Pods pour le Deployment.
- `--image=...` : l'image agnhost, dont la commande par défaut, `pause`, ne fait
  qu'attendre.
- `--` : ce qui suit est la commande du conteneur.
- `sh -c '...'` : fait exécuter la chaîne par un shell ; l'option `-c` lui passe la
  commande en argument.
- `--schedule='* * * * *'` : l'horaire au format cron, ici chaque minute.

```bash
kubectl apply -n demo-wl -f - <<'EOF'
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: db
spec:
  serviceName: db
  replicas: 2
  selector:
    matchLabels: {app: db}
  template:
    metadata:
      labels: {app: db}
    spec:
      containers:
      - name: main
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
---
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: agent
spec:
  selector:
    matchLabels: {app: agent}
  template:
    metadata:
      labels: {app: agent}
    spec:
      containers:
      - name: main
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte entre les deux `EOF`.

Attends le prochain changement de minute pour que le CronJob ait créé son premier Job.
Avant de lancer la commande, prédis combien de Pods `agent` tu verras sur un cluster de
quatre nœuds, et dans quelle phase seront les Pods des Jobs.

```bash
kubectl -n demo-wl get pods --sort-by=.metadata.name \
  -o 'custom-columns=POD:.metadata.name,OWNER:.metadata.ownerReferences[0].kind,NODE:.spec.nodeName,PHASE:.status.phase'
```

- `--sort-by=.metadata.name` : trie par nom, ce qui regroupe les Pods par contrôleur.
- `-o 'custom-columns=...'` : affiche le nom du Pod, le type de son propriétaire, son
  nœud et sa phase.

```console
POD                      OWNER         NODE               PHASE
agent-bldxz              DaemonSet     kubebank-worker3   Running
agent-rzrc7              DaemonSet     kubebank-worker2   Running
agent-tbfw8              DaemonSet     kubebank-worker    Running
db-0                     StatefulSet   kubebank-worker2   Running
db-1                     StatefulSet   kubebank-worker    Running
migration-tmqxx          Job           kubebank-worker    Succeeded
rapport-29930235-tm5cf   Job           kubebank-worker    Succeeded
web-794bc96499-4wl8h     ReplicaSet    kubebank-worker2   Running
web-794bc96499-nvgpd     ReplicaSet    kubebank-worker    Running
```

La colonne `OWNER` montre deux étages intermédiaires. Les Pods du Deployment appartiennent
à un ReplicaSet, l'objet que le Deployment crée pour chaque version de son modèle de
Pod, et le Pod `rapport-…` appartient à un Job, lui-même créé par le CronJob. Le StatefulSet et le DaemonSet possèdent leurs Pods directement. Supprime ensuite le
namespace, ce qui retire aussi le DaemonSet des nœuds.

```bash
kubectl delete namespace demo-wl
```

## Idée reçue

« Une application qui a des données doit être un StatefulSet. » Ce qui appelle un
StatefulSet, c'est que chaque réplica ait ses propres données ou sa propre identité. Une
application à un seul réplica avec un volume fonctionne en Deployment, à condition
d'empêcher deux Pods d'écrire en même temps, par exemple avec la stratégie `Recreate`. À
l'inverse, un StatefulSet ne rend pas une base de données répliquée : il fournit des noms
et des volumes stables, et la réplication reste l'affaire de l'application ou d'un
opérateur.

## Relances probables

- **Pourquoi pas un Deployment avec une anti-affinité plutôt qu'un DaemonSet ?** Parce que
  le nombre de réplicas d'un Deployment est fixe : il ne suit pas l'ajout ou le retrait
  d'un nœud. Le DaemonSet tolère aussi d'office des nœuds qu'un Pod ordinaire évite, ce que
  détaille [[wl-daemonset]].
- **Un Job peut-il servir à lancer une migration avant un déploiement ?** Oui, c'est son
  usage courant, à condition que la migration supporte d'être relancée, car un Job peut
  démarrer son Pod plus d'une fois. Les réglages de reprise sont dans [[wl-job]].
- **Que choisis-tu pour une file de workers qui consomment des messages ?** Un Deployment
  si les workers tournent en permanence et que n'importe lequel peut prendre n'importe quel
  message. Un Job avec `parallelism` si le lot a une fin.
- **Et pour une base de données en production ?** Un StatefulSet au minimum, et le plus
  souvent un opérateur qui pilote ce StatefulSet, parce que la bascule, la sauvegarde et la
  resynchronisation ne sont pas dans le contrôleur natif. Le contrat du StatefulSet est
  détaillé dans [[wl-statefulset]], et l'arbitrage pour une vraie base de production dans
  [[sto-base-de-donnees]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/ — Workload Management : les API natives de gestion de workloads et le cas d'usage de chacune, Deployment sans état, StatefulSet à identité distincte, DaemonSet lié au nœud, Job et CronJob pour ce qui se termine.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#using-statefulsets — StatefulSets, section « Using StatefulSets » : les quatre besoins qui justifient un StatefulSet, et le renvoi vers un Deployment sinon.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/daemonset/ — DaemonSet : un exemplaire du Pod sur tous les nœuds ou sur certains, ajouté quand un nœud rejoint le cluster.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/job/ — Jobs : un Job crée des Pods et relance leur exécution jusqu'à un nombre donné de terminaisons réussies.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/cron-jobs/ — CronJob : un CronJob crée des Jobs selon un horaire répété.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#pod-template — Deployments, section « Pod Template » : seule la `restartPolicy` `Always` est admise dans le modèle de Pod d'un Deployment.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/#statefulset-considerations — Force Delete StatefulSet Pods, section « StatefulSet considerations » : un StatefulSet garantit au plus un Pod par identité.
