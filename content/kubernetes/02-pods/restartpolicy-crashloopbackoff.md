---
id: pod-crashloopbackoff
titre: "Que signifie CrashLoopBackOff, et comment restartPolicy décide-t-elle des redémarrages ?"
niveau: 2
tags: [pod, restartpolicy, crashloopbackoff, kubelet]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu lis `CrashLoopBackOff` comme un symptôme et non comme une
cause, et si tu connais les délais qui se cachent derrière. La réponse qui l'inquiète est
« le Pod est cassé, je le supprime », sans avoir regardé le code de sortie ni les logs de
l'exécution précédente.

## Réponse en 30 secondes

`restartPolicy` dit au kubelet quoi faire quand un conteneur se termine : `Always` le
relance toujours, `OnFailure` seulement si le code de sortie est non nul, `Never` jamais.
La valeur par défaut est `Always`. Le redémarrage se fait sur place, dans le même Pod et
sur le même nœud. Pour ne pas relancer en boucle un conteneur qui plante, le kubelet
attend entre deux essais un délai qui double : dix secondes, vingt, quarante, jusqu'à un
plafond de cinq minutes. `CrashLoopBackOff` est le nom de cette attente : le conteneur a
échoué plusieurs fois et le kubelet patiente avant le prochain essai. La cause est
ailleurs, dans le code de sortie et dans les logs de l'exécution précédente.

## Comprendre

Dans le laboratoire, le conteneur `fragile` du Pod `crash` note l'heure dans un fichier
puis sort avec le code 1. Un quart d'heure plus tard, le fichier contient neuf lignes,
une par démarrage. Les écarts entre deux démarrages valent 0, 13, 26, 59, 88, 168, 313
puis 306 secondes. Le premier redémarrage est immédiat, les suivants s'espacent en
doublant, et les deux derniers plafonnent à un peu plus de cinq minutes.

```diagram
type: sequence
caption: Le kubelet relance aussitôt la première fois, puis double l'attente à chaque échec jusqu'au plafond de 300 secondes.
actors: [kubelet, conteneur]
steps:
  - "kubelet -> conteneur: démarre"
  - "conteneur --> kubelet: sort avec le code 1"
  - "kubelet -> conteneur: relance aussitôt"
  - "conteneur --> kubelet: sort avec le code 1"
  - "note kubelet: back-off : attend 10 s"
  - "kubelet -> conteneur: relance"
  - "conteneur --> kubelet: sort avec le code 1"
  - "note kubelet: attend 20 s, puis 40, 80, 160"
  - "== à partir du septième redémarrage =="
  - "note kubelet: attend 300 s, le plafond"
  - "kubelet => conteneur: une relance toutes les cinq minutes"
```

La décision de relancer appartient au kubelet, l'agent qui fait tourner les Pods sur
chaque nœud, et elle dépend de deux choses : la
`restartPolicy` du Pod et le code de sortie du conteneur.

| Code de sortie | `Always` | `OnFailure` | `Never` |
|---|---|---|---|
| 0, succès | relancé | pas relancé | pas relancé |
| non nul, échec | relancé | relancé | pas relancé |

`Always` convient à un service, qui ne doit jamais s'arrêter : un Deployment, l'objet qui
maintient en vie un nombre voulu de Pods identiques, n'accepte d'ailleurs que cette
valeur. `OnFailure` et `Never` conviennent aux tâches qui ont une fin, et ce sont les
valeurs qu'utilisent les Jobs, les objets qui mènent une tâche jusqu'à son terme. Un redémarrage ne crée pas un nouveau
Pod : le kubelet crée un nouveau conteneur dans le même Pod, qui garde son nom, son
adresse et ses volumes. Le compteur `RESTARTS` compte ces remplacements.

Relancer sans attendre un programme qui plante au démarrage userait le nœud pour rien.
Le kubelet applique donc un délai exponentiel, le back-off : dix secondes, puis le double
à chaque nouvel échec, sans dépasser 300 secondes. Les écarts mesurés sont un peu plus
longs que ces valeurs parce qu'ils incluent le temps de recréer le conteneur. Le délai
revient à zéro quand un conteneur a tourné dix minutes sans problème.

Pendant l'attente, le kubelet finit par publier l'état `Waiting` avec la raison
`CrashLoopBackOff`, et le message indique le délai en cours, par exemple `back-off 5m0s`.
Ce n'est pas immédiat : dans le laboratoire, après chaque plantage, la colonne `STATUS`
affiche d'abord `Error`, la raison de l'état `Terminated`, pendant une bonne minute.
Tant que les délais sont courts, elle reste donc presque toujours sur `Error` ; au
plafond, elle montre `Error` environ une minute puis `CrashLoopBackOff` le reste des
cinq minutes.

Ce mot ne décrit pas une panne particulière. Il s'affiche de la même façon pour une
erreur de configuration, une dépendance injoignable, une limite mémoire trop basse ou une
liveness probe, le test périodique qui fait redémarrer un conteneur jugé bloqué. Le
diagnostic se fait avec le code de sortie du champ `lastState`, qui garde l'état de
l'exécution précédente, puis avec les logs de cette exécution.

Le plafond de cinq minutes a une conséquence pratique : une fois la cause corrigée, par
exemple une base de données revenue, le conteneur peut attendre jusqu'à cinq minutes
avant d'être réessayé. Depuis Kubernetes 1.35, ce plafond se règle par nœud dans la
configuration du kubelet, champ `crashLoopBackOff.maxContainerRestartPeriod`, entre une
seconde et 300 secondes.

## Vérifie-le toi-même

L'expérience dure un quart d'heure, le temps d'atteindre le plafond. Le Pod `crash`
contient le conteneur `fragile`, qui échoue, et un conteneur `temoin` qui reste en vie
pour pouvoir lire le fichier partagé. Lance-le d'abord.

```bash
kubectl create namespace demo-pod-crash
kubectl apply -n demo-pod-crash -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: crash
spec:
  volumes:
  - name: journal
    emptyDir: {}
  containers:
  - name: fragile
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "date +%s >> /journal/demarrages; exit 1"]
    volumeMounts:
    - name: journal
      mountPath: /journal
  - name: temoin
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
    volumeMounts:
    - name: journal
      mountPath: /journal
EOF
```

- `-n demo-pod-crash` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.

Dans le manifeste, `date +%s` écrit l'heure en secondes depuis 1970, ce qui rend les
écarts faciles à calculer. Pendant que le Pod échoue, crée quatre Pods qui croisent les
politiques et les codes de sortie. Prédis lesquels seront relancés.

```bash
kubectl apply -n demo-pod-crash -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: always-0
spec:
  restartPolicy: Always
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 0"]
---
apiVersion: v1
kind: Pod
metadata:
  name: onfailure-0
spec:
  restartPolicy: OnFailure
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 0"]
---
apiVersion: v1
kind: Pod
metadata:
  name: onfailure-1
spec:
  restartPolicy: OnFailure
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 1"]
---
apiVersion: v1
kind: Pod
metadata:
  name: never-1
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "exit 1"]
EOF
sleep 30
kubectl -n demo-pod-crash get pods -o 'custom-columns=NAME:.metadata.name,POLICY:.spec.restartPolicy,PHASE:.status.phase,RESTARTS:.status.containerStatuses[0].restartCount'
```

- `-o 'custom-columns=...'` : affiche la politique, la phase et le compteur de
  redémarrages du premier conteneur de chaque Pod.

```console
NAME          POLICY      PHASE       RESTARTS
always-0      Always      Running     2
never-1       Never       Failed      0
onfailure-0   OnFailure   Succeeded   0
onfailure-1   OnFailure   Running     2
```

Le Pod `always-0` est relancé alors que son conteneur réussit : avec `Always`, un
programme qui se termine normalement finit lui aussi en `CrashLoopBackOff`. Reviens au
Pod `crash` un quart d'heure après sa création et calcule les écarts entre ses démarrages.

```bash
kubectl -n demo-pod-crash exec crash -c temoin -- awk 'NR>1{print $1-p} {p=$1}' /journal/demarrages
```

- `-c temoin` : exécute la commande dans le conteneur qui tourne encore.
- `--` : ce qui suit est la commande à exécuter dans le conteneur.
- `awk 'NR>1{print $1-p} {p=$1}'` : à partir de la deuxième ligne, affiche la différence
  avec la ligne précédente.

```console
0
13
26
59
88
168
313
306
```

La suite 10, 20, 40, 80, 160 se reconnaît sous les mesures, puis le plafond de 300
secondes. Regarde l'état que le kubelet publie pendant l'attente.

```bash
kubectl -n demo-pod-crash get pod crash
kubectl -n demo-pod-crash get pod crash -o jsonpath='{.status.containerStatuses[0].state}{"\n"}{.status.containerStatuses[0].lastState.terminated.exitCode}{"\n"}'
```

- `-o jsonpath='...'` : affiche l'état courant du conteneur `fragile`, puis le code de
  sortie de son exécution précédente.

```console
NAME    READY   STATUS             RESTARTS      AGE
crash   1/2     CrashLoopBackOff   8 (85s ago)   17m
{"waiting":{"message":"back-off 5m0s restarting failed container=fragile pod=crash_demo-pod-crash(90516ab4-ba02-4e9d-ad66-390c399019e9)","reason":"CrashLoopBackOff"}}
1
```

Le message donne le délai en cours, cinq minutes, et `lastState` garde le code de sortie
1. Le plafond lui-même se lit dans la configuration du kubelet du nœud.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker/proxy/configz | grep -o '"crashLoopBackOff":{[^}]*}'
```

- `--raw` : envoie une requête brute à l'API server, ici vers le kubelet du nœud
  `kubebank-worker` à travers l'API, pour lire sa configuration en cours.
- `grep -o` : n'affiche que la partie de la réponse qui correspond au motif.

```console
"crashLoopBackOff":{"maxContainerRestartPeriod":"5m0s"}
```

```bash
kubectl delete namespace demo-pod-crash
```

## Idée reçue

« `CrashLoopBackOff` est une erreur de Kubernetes. » C'est Kubernetes qui fonctionne
comme prévu : ton conteneur se termine, le kubelet le relance, et il espace ses essais.
Supprimer le Pod remet le délai à zéro mais ne corrige rien, puisque le Pod de
remplacement lance le même conteneur avec la même configuration.

## Relances probables

- **Comment trouver la cause ?** Le code de sortie d'abord, dans `lastState` ou dans
  `kubectl describe pod` : un code choisi par l'application pour une erreur qu'elle a
  détectée, 137 pour un SIGKILL, typiquement un dépassement de la limite mémoire. Ensuite
  `kubectl logs --previous`, qui affiche les logs du conteneur précédent. Les états sont
  détaillés dans [[pod-phases]]. La méthode complète est dans [[dbg-crashloopbackoff]].
- **Une liveness probe peut-elle provoquer un `CrashLoopBackOff` ?** Oui. Un conteneur
  tué par sa sonde est relancé selon la même politique et subit le même back-off. Voir
  [[pod-probes]].
- **Peut-on avoir une politique différente pour un seul conteneur ?** Oui. Un sidecar
  natif, conteneur auxiliaire déclaré parmi les init containers, porte son propre `restartPolicy: Always`, et depuis la 1.35 un conteneur peut
  déclarer un `restartPolicy` et des `restartPolicyRules` qui décident selon le code de
  sortie. Voir [[pod-init-sidecar]].
- **Le back-off s'applique-t-il au téléchargement d'image ?** Un mécanisme du même genre
  existe, `ImagePullBackOff`, lui aussi plafonné à cinq minutes. Voir [[pod-image-pull]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#restart-policy — Pod Lifecycle, section « Container restarts » : les trois valeurs de `restartPolicy`, le tableau par code de sortie, le délai exponentiel de 10 s plafonné à 300 s et sa remise à zéro après dix minutes sans problème.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-restarts — même page, section « How Pods handle problems with containers » : premier redémarrage immédiat, puis back-off ; `CrashLoopBackOff` désigne le délai en cours, avec ses causes habituelles et la démarche de diagnostic.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#configurable-container-restart-delay — même page, section « Configurable container restart delay » : le champ `crashLoopBackOff.maxContainerRestartPeriod` du kubelet, de 1 s à 300 s.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#KubeletCrashLoopBackOffMax — Feature Gates, entrée « KubeletCrashLoopBackOffMax » : beta et activé par défaut depuis la 1.35.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#container-restart-rules — Pod Lifecycle, section « Individual container restart policy and rules » : `restartPolicy` et `restartPolicyRules` au niveau d'un conteneur.
- #link https://kubernetes.io/docs/concepts/containers/images/#imagepullbackoff — Images, section « ImagePullBackOff » : le délai croissant entre deux tentatives de téléchargement, plafonné à 300 secondes.
