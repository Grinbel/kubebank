---
id: dbg-crashloopbackoff
titre: "Un Pod est en CrashLoopBackOff : comment trouves-tu pourquoi il plante ?"
niveau: 2
tags: [depannage, crashloopbackoff, logs, code-de-sortie]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut une démarche en trois gestes : le code de sortie, la durée de vie du
conteneur, les logs du conteneur précédent. Il vérifie que tu sais pourquoi `kubectl
logs` montre parfois un démarrage sans erreur sur un Pod qui plante. La réponse qui
inquiète est « je supprime le Pod », qui efface les logs et le compteur de redémarrages.

## Réponse en 30 secondes

`CrashLoopBackOff` n'est pas une cause : c'est l'attente que le kubelet s'impose entre
deux redémarrages d'un conteneur qui s'arrête sans cesse. Je cherche donc pourquoi le
conteneur s'arrête. `kubectl describe pod` me donne le dernier état : le code de sortie,
et les heures de début et de fin, donc la durée de vie. Un code 1 après vingt secondes
désigne l'application, et je lis ses derniers mots avec `kubectl logs --previous`, parce
que sans cette option je lis le conteneur relancé, qui n'a encore rien dit. Un code 127
ou 126 désigne la commande, un 137 un processus tué, souvent par manque de mémoire. Je
corrige la cause dans le Deployment, ce qui crée un nouveau Pod sans attendre la fin du
délai.

## Comprendre

Dans le laboratoire, le Deployment `paiement` démarre, écrit deux lignes, puis s'arrête
vingt secondes plus tard avec le code 1 parce qu'une variable d'environnement manque. Une
minute après sa création, `kubectl get pods` affiche pourtant `1/1 Running`. Le seul
indice est la colonne RESTARTS, qui vaut déjà 2. Un Pod en boucle de plantage passe en
effet par trois affichages : `Running` pendant que le conteneur vit, `Error` quand il
vient de mourir, `CrashLoopBackOff` pendant l'attente avant la relance.

Le kubelet garde, pour chaque conteneur d'un Pod, deux états. Le champ `state` décrit le
conteneur courant, et `lastState` décrit celui d'avant. `kubectl describe pod` les
affiche sous les noms `State` et `Last State`. C'est dans `Last State` que se trouve le
diagnostic : la raison, le code de sortie, l'heure de début et l'heure de fin.

```diagram
type: sequence
caption: Sans option, kubectl logs lit le conteneur courant, qui vient de démarrer. Le message fatal est dans le conteneur précédent.
actors: [kubectl, kubelet, conteneur précédent, conteneur courant]
steps:
  - "kubelet -> conteneur précédent: démarre"
  - "conteneur précédent --> kubelet: sort avec le code 1"
  - "note kubelet: Last State : Terminated, Exit Code 1"
  - "note kubelet: attend : CrashLoopBackOff"
  - "kubelet -> conteneur courant: démarre"
  - "kubectl -> conteneur courant: logs : démarrage sans erreur"
  - "kubectl => conteneur précédent: logs --previous : le message fatal"
```

Le code de sortie oriente la recherche avant même de lire un log. Un code 1, ou tout
petit nombre choisi par le programme, signifie que l'application a décidé de s'arrêter :
elle a presque toujours écrit pourquoi. Les codes 126 et 127 viennent du lancement de la
commande, introuvable ou non exécutable : l'image ou le champ `command` est en cause. Un
code supérieur à 128 signifie que le processus a été tué par un signal, dont le numéro est
le code moins 128 : 137 pour SIGKILL, 143 pour SIGTERM. Un code 0 signifie que le
programme a fini normalement, et qu'il est relancé parce que la politique de redémarrage
d'un Deployment est `Always`.

La durée de vie affine le diagnostic. Un conteneur qui meurt dans la seconde n'a pas pu
lire sa configuration ou lancer son binaire. Un conteneur qui vit vingt secondes puis
meurt a échoué sur une dépendance, base de données ou service distant, après ses
tentatives de connexion. Un conteneur qui vit toujours le même temps, multiple de la
période d'une sonde, est probablement tué par sa liveness probe, ce que les événements
du Pod confirment.

L'option `--previous` a une limite qu'il faut connaître. Elle lit le conteneur de
`lastState`, et le kubelet ne garde qu'un seul conteneur terminé par conteneur du Pod.
Pendant l'attente, quand le conteneur courant est lui-même mort, `kubectl logs` sans
option renvoie déjà le message fatal, et `--previous` répond `unable to retrieve
container logs`, parce que le conteneur d'avant a déjà été supprimé. Le réflexe sûr est
de lancer les deux commandes.

Le délai entre deux relances double à chaque échec, de dix secondes jusqu'à un plafond
de cinq minutes. Après ta correction, un Pod isolé peut donc attendre plusieurs minutes
avant de réessayer. Avec un Deployment la question ne se pose pas : modifier le modèle de
Pod crée un nouveau Pod, dont le compteur repart de zéro.

## Vérifie-le toi-même

Crée le Deployment fautif. Son conteneur attend vingt secondes, puis s'arrête si la
variable `DB_URL` est absente.

```bash
kubectl apply -n demo-dbg -f - <<'EOF'
apiVersion: apps/v1
kind: Deployment
metadata:
  name: paiement
spec:
  replicas: 1
  selector:
    matchLabels: {app: paiement}
  template:
    metadata:
      labels: {app: paiement}
    spec:
      containers:
      - name: app
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        command:
        - sh
        - -c
        - |
          echo "paiement: démarrage"
          echo "paiement: lecture de la configuration"
          sleep 20
          if [ -z "$DB_URL" ]; then
            echo "paiement: FATAL variable DB_URL absente, arrêt" >&2
            exit 1
          fi
          echo "paiement: prêt"
          exec /agnhost netexec --http-port=8080
EOF
```

- `-n demo-dbg` : le namespace de travail, à créer avec `kubectl create namespace demo-dbg`.
- `-f -` : lit le manifeste sur l'entrée standard.
- `sh -c` : fait exécuter le script par le shell ; `-z "$DB_URL"` est vrai quand la
  variable est vide.
- `--http-port=8080` : le port d'écoute du serveur de test, lancé si la variable existe.

Attends une minute, puis regarde le Pod et ses logs. Prédis ce que `kubectl logs` va
afficher.

```bash
kubectl -n demo-dbg get pods -l app=paiement
kubectl -n demo-dbg logs deployment/paiement
```

- `-l app=paiement` : ne liste que les Pods qui portent ce label.
- `logs deployment/paiement` : lit les logs d'un Pod du Deployment, sans avoir à recopier son nom.

```console
NAME                       READY   STATUS    RESTARTS      AGE
paiement-757648b67-45p49   1/1     Running   2 (18s ago)   60s
paiement: démarrage
paiement: lecture de la configuration
```

Le Pod paraît sain et ses logs aussi. Seule la colonne RESTARTS trahit la panne. Lis
maintenant le conteneur précédent, puis l'état que le kubelet en a gardé, en remplaçant
le nom du Pod par le tien.

```bash
kubectl -n demo-dbg logs deployment/paiement --previous
kubectl -n demo-dbg describe pod paiement-757648b67-45p49
```

- `--previous` : lit les logs du conteneur précédent, celui de `Last State`.

```console
paiement: démarrage
paiement: lecture de la configuration
paiement: FATAL variable DB_URL absente, arrêt
...
    State:          Running
      Started:      Fri, 27 Nov 2026 23:12:55 +0100
    Last State:     Terminated
      Reason:       Error
      Exit Code:    1
      Started:      Fri, 27 Nov 2026 23:12:22 +0100
      Finished:     Fri, 27 Nov 2026 23:12:42 +0100
    Ready:          True
    Restart Count:  2
```

Code 1, vingt secondes de vie, et la cause en toutes lettres. Observe la boucle pendant
deux minutes et demie pour voir les trois affichages se succéder.

```bash
timeout 150 kubectl -n demo-dbg get pods -l app=paiement -w
```

- `timeout 150` : arrête la commande après 150 secondes.
- `-w` : reste connecté et affiche une ligne à chaque changement d'état du Pod.

```console
NAME                       READY   STATUS    RESTARTS      AGE
paiement-757648b67-45p49   1/1     Running   2 (18s ago)   60s
paiement-757648b67-45p49   0/1     Error     2 (34s ago)   76s
paiement-757648b67-45p49   0/1     CrashLoopBackOff   2 (26s ago)   101s
paiement-757648b67-45p49   1/1     Running            3 (26s ago)   101s
paiement-757648b67-45p49   0/1     Error              3 (47s ago)   2m2s
paiement-757648b67-45p49   0/1     CrashLoopBackOff   3 (47s ago)   2m48s
paiement-757648b67-45p49   1/1     Running            4 (47s ago)   2m48s
```

Les âges entre parenthèses datent chaque relance : la deuxième à 42 secondes, la
troisième à 75, la quatrième à 121. Le conteneur vit vingt secondes à chaque fois, donc
l'attente est passée de 13 à 26 secondes. Les événements du Pod comptent les relances et
les attentes.

```bash
kubectl -n demo-dbg events --for pod/paiement-757648b67-45p49
```

- `--for pod/...` : ne garde que les événements de ce Pod.

```console
LAST SEEN             TYPE      REASON      OBJECT                         MESSAGE
3m29s                 Normal    Scheduled   Pod/paiement-757648b67-45p49   Successfully assigned demo-dbg/paiement-757648b67-45p49 to kubebank-worker3
42s (x5 over 3m29s)   Normal    Started     Pod/paiement-757648b67-45p49   Container started
22s (x4 over 2m48s)   Warning   BackOff     Pod/paiement-757648b67-45p49   Back-off restarting failed container app in pod paiement-757648b67-45p49_demo-dbg(4698091f-1940-4fe4-821a-97516ca3457e)
```

Corrige la cause en ajoutant la variable au Deployment.

```bash
kubectl -n demo-dbg set env deployment/paiement DB_URL=postgres://db.demo-dbg.svc:5432/paiement
kubectl -n demo-dbg rollout status deployment/paiement
```

- `set env deployment/paiement DB_URL=...` : ajoute la variable d'environnement au modèle
  de Pod, ce qui déclenche un rollout.

```console
deployment.apps/paiement env updated
deployment "paiement" successfully rolled out
```

Le rollout est annoncé terminé dès que le nouveau conteneur démarre, parce qu'il n'a pas
de readiness probe. Or il attend encore vingt secondes avant de lire sa variable, et
l'ancien Pod met trente secondes à s'arrêter, parce que son shell ignore SIGTERM. Attends
une demi-minute, puis vérifie que le nouveau Pod tient.

```bash
kubectl -n demo-dbg get pods -l app=paiement
kubectl -n demo-dbg logs deployment/paiement
```

```console
NAME                        READY   STATUS    RESTARTS   AGE
paiement-66cf7859bf-8z2rm   1/1     Running   0          26s
paiement: démarrage
paiement: lecture de la configuration
paiement: prêt
I1127 22:15:51.144004       1 log.go:245] Started HTTP server on port 8080
```

Un nouveau Pod, zéro redémarrage, et la ligne `prêt`. Supprime le Deployment.

```bash
kubectl -n demo-dbg delete deployment paiement
```

## Idée reçue

« Le Pod est `Running` et `1/1`, donc il va bien. » Un conteneur qui plante toutes les
vingt secondes est `Running` la plupart du temps, et sans readiness probe il est déclaré
prêt dès son démarrage. Dans l'expérience, le Pod affiche `1/1 Running` avec deux
redémarrages en une minute. La colonne RESTARTS et son âge entre parenthèses se lisent
toujours avec la colonne STATUS.

## Relances probables

- **Les logs précédents sont vides. Que fais-tu ?** Je regarde le code de sortie : un 127
  ou un 137 n'écrit souvent rien, et leur lecture est dans [[dbg-oomkilled-codes-sortie]].
  Si le code ne suffit pas, je copie le Pod avec une autre commande pour l'inspecter,
  comme le montre [[dbg-kubectl-debug]].
- **Le conteneur plante seulement dans le cluster, pas sur ton poste.** Je compare ce qui
  diffère : variables d'environnement, ConfigMaps et Secrets montés, limites de mémoire,
  utilisateur imposé par le `securityContext`, accès réseau aux dépendances.
- **Pourquoi ne pas supprimer le Pod pour repartir de zéro ?** Parce que le remplaçant
  plantera pour la même raison, et que j'aurai perdu `Last State` et les logs précédents.
  La suppression n'est utile qu'après la correction, pour un Pod sans contrôleur.
- **Où sont ces logs sur le nœud, et combien de temps restent-ils ?** Dans des fichiers
  que le kubelet fait tourner et supprime avec le Pod, ce que détaille
  [[dbg-logs-conteneur]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-restarts — Pod Lifecycle, section « How Pods handle problems with containers » : le sens de `CrashLoopBackOff`, ses causes habituelles et la démarche de diagnostic par les logs, les événements et la configuration.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#restart-policy — Pod Lifecycle, section « Container restarts » : le délai de 10 s, 20 s, 40 s, plafonné à 300 secondes, et sa remise à zéro après dix minutes sans incident.
- #link https://kubernetes.io/docs/tasks/debug/debug-application/determine-reason-pod-failure/ — Determine the Reason for Pod Failure : l'état `lastState` d'un conteneur, avec sa raison, son code de sortie et son message de fin.
- #link https://kubernetes.io/docs/concepts/cluster-administration/logging/#how-nodes-handle-container-logs — Logging Architecture, section « How nodes handle container logs » : après un redémarrage, le kubelet garde un seul conteneur terminé avec ses logs.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_logs/ — kubectl logs : l'option `--previous` renvoie les logs de l'instance précédente du conteneur.
