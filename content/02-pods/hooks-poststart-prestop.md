---
id: pod-hooks
titre: "Hooks postStart et preStop : quelles garanties offrent-ils, et quels sont leurs pièges ?"
niveau: 3
tags: [pod, lifecycle, hooks, prestop]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les garanties réelles des deux hooks, pas seulement leur
nom. La réponse qui l'inquiète affirme que `postStart` s'exécute « avant l'application »
ou que `preStop` s'exécute « à chaque fin de conteneur » : les deux sont fausses, et les
deux produisent des bugs intermittents.

## Réponse en 30 secondes

Un hook est une action que le kubelet déclenche à un moment précis de la vie d'un
conteneur. `postStart` part juste après la création du conteneur, en même temps que son
processus principal, sans ordre garanti entre les deux. Le conteneur peut ne passer
`Running` qu'à la fin du hook, et un hook qui échoue fait tuer le conteneur. `preStop`
s'exécute quand le kubelet arrête un conteneur, avant SIGTERM : le signal n'est envoyé
qu'une fois le hook terminé. Trois pièges : la durée du `preStop` est prise sur le délai
de grâce, il ne s'exécute pas quand le conteneur se termine de lui-même, et la livraison
est « au moins une fois », donc un hook doit supporter d'être rejoué.

## Comprendre

Dans le laboratoire, le Pod `accueil` a deux conteneurs, que lance le kubelet, l'agent qui
fait tourner les Pods sur chaque nœud. Le premier porte un hook
`postStart` qui dort cinq secondes. Les logs montrent que son processus principal écrit
sa première ligne à 21:34:43, que le hook se termine à 21:34:48, et que le second
conteneur ne démarre qu'à 21:34:48. Le premier fait est garanti par la documentation :
l'application tournait déjà pendant le hook. Le second est seulement observé : dans ce
laboratoire, le kubelet a attendu la fin du hook avant de lancer le conteneur suivant,
mais la documentation ne promet pas cet ordre.

```diagram
type: sequence
caption: postStart court en parallèle du processus principal et peut retarder l'état Running. preStop passe avant SIGTERM, à l'intérieur du délai de grâce.
actors: [kubelet, processus principal, hook]
steps:
  - "kubelet -> processus principal: crée et démarre le conteneur"
  - "kubelet -> hook: postStart, au même moment"
  - "note kubelet: Running peut attendre le hook"
  - "hook --> kubelet: postStart terminé"
  - "== suppression du Pod : le délai de grâce démarre =="
  - "kubelet -> hook: preStop"
  - "hook --> kubelet: preStop terminé"
  - "kubelet => processus principal: SIGTERM"
  - "note kubelet: SIGKILL si le délai de grâce expire"
```

Un hook se déclare dans le champ `lifecycle` d'un conteneur, avec l'un de ces
gestionnaires. `exec` lance une commande à l'intérieur du conteneur, et ce qu'elle
consomme est compté sur ses ressources. `httpGet` envoie une requête HTTP au conteneur
depuis le kubelet. `sleep` fait simplement attendre le kubelet un nombre de secondes ; il
est stable depuis Kubernetes 1.34 et ne demande aucun binaire dans l'image.

Le hook `postStart` est lancé à la création du conteneur, en même temps que son point
d'entrée. Rien ne dit lequel avance le premier : tu ne peux donc pas t'en servir pour
préparer un fichier que l'application lit en démarrant. La documentation prévient que
le conteneur peut ne passer `Running` qu'au retour du hook, ce qui retarde aussi la
condition `Ready` du Pod : c'est ce que montre le laboratoire. Si le hook échoue, le
kubelet tue le conteneur et applique la `restartPolicy`, la règle de redémarrage du Pod,
qui relance par défaut : un `postStart` défaillant donne un Pod en redémarrage permanent,
avec la raison `PostStartHookError`.

Le hook `preStop` est appelé quand le kubelet décide d'arrêter un conteneur : Pod
supprimé, liveness probe en échec, c'est-à-dire le test de santé qui fait redémarrer un
conteneur bloqué, Pod chassé pour laisser la place à un plus prioritaire ou faute de
ressources. Le kubelet attend sa fin avant de faire envoyer SIGTERM. Cette attente
n'allonge rien : le délai de grâce, le temps total laissé au conteneur pour s'arrêter,
30 secondes par défaut, a commencé à la demande d'arrêt, et le hook le consomme. Le Pod `trop-long` du laboratoire a cinq
secondes de grâce et un `preStop` de trente secondes. Au bout de cinq secondes, le
kubelet abandonne le hook, publie un événement `FailedPreStopHook` et envoie SIGTERM.
La documentation précise qu'il accorde alors deux secondes de plus, une seule fois,
avant SIGKILL.

Le `preStop` ne s'exécute que si le kubelet arrête un conteneur encore en marche. Un
conteneur qui se termine de lui-même, comme celui d'un Job, l'objet qui mène une tâche
jusqu'à sa fin, qui a fini son travail, ne
déclenche aucun hook : le Pod `tache` le montre. Ce n'est donc pas l'endroit où placer
un envoi de rapport ou une libération de verrou qui doit toujours avoir lieu.

Dernier point, la livraison est « au moins une fois ». En général le hook est appelé
une fois, mais un kubelet qui redémarre au milieu d'un appel peut le relancer. À
l'inverse, un hook HTTP dont la cible ne répond pas n'est pas retenté. La sortie d'un
hook n'est pas exposée dans les événements du Pod : seul un échec en publie un, dont le
message reprend la sortie de la commande, comme le montre le Pod `rate`.

## Vérifie-le toi-même

Le premier conteneur écrit une ligne en démarrant, et son hook en écrit une autre cinq
secondes plus tard dans le même log. Prédis à quelle heure démarrera le second conteneur.

```bash
kubectl create namespace demo-pod-hooks
kubectl apply -n demo-pod-hooks -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: accueil
spec:
  containers:
  - name: premier
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo premier: processus principal demarre; sleep 3600"]
    lifecycle:
      postStart:
        exec:
          command: ["sh", "-c", "sleep 5; echo postStart: fini > /proc/1/fd/1"]
  - name: second
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo second: processus principal demarre; sleep 3600"]
EOF
sleep 3
kubectl -n demo-pod-hooks get pod accueil
kubectl -n demo-pod-hooks wait --for=condition=Ready pod/accueil --timeout=60s
kubectl -n demo-pod-hooks logs accueil --all-containers --prefix --timestamps
```

- `-n demo-pod-hooks` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : abandonne
  après une minute.
- `--all-containers` : les logs de tous les conteneurs ; `--prefix` : chaque ligne
  précédée du nom du conteneur ; `--timestamps` : chaque ligne précédée de son heure.

Dans le manifeste, la redirection vers `/proc/1/fd/1` envoie le texte sur la sortie
standard du processus numéro 1, donc dans les logs du conteneur. Sans cette astuce, la
sortie d'un hook n'apparaît dans aucun log.

```console
NAME      READY   STATUS              RESTARTS   AGE
accueil   0/2     ContainerCreating   0          3s
pod/accueil condition met
[pod/accueil/premier] 2026-11-27T21:34:43.658159799Z premier: processus principal demarre
[pod/accueil/premier] 2026-11-27T21:34:48.671230826Z postStart: fini
[pod/accueil/second] 2026-11-27T21:34:48.754491637Z second: processus principal demarre
```

Trois secondes après la création, le Pod s'affiche `ContainerCreating` alors que le
processus de `premier` tourne déjà. Passe à un hook qui échoue.

```bash
kubectl apply -n demo-pod-hooks -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: rate
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "trap 'exit 0' TERM; echo app: demarre; sleep 3600 & wait"]
    lifecycle:
      postStart:
        exec:
          command: ["sh", "-c", "echo configuration introuvable; exit 1"]
EOF
sleep 20
kubectl -n demo-pod-hooks get pod rate
kubectl -n demo-pod-hooks get pod rate -o jsonpath='{.status.containerStatuses[0].state.waiting.message}{"\n"}'
```

- `-o jsonpath='...'` : n'affiche que le message attaché à l'état d'attente du conteneur.

```console
NAME   READY   STATUS               RESTARTS     AGE
rate   0/1     PostStartHookError   2 (3s ago)   20s
Exec lifecycle hook ([sh -c echo configuration introuvable; exit 1]) for Container "app" in Pod "rate_demo-pod-hooks(ec097795-201a-4278-a3b3-7b0d0483cd07)" failed - error: command 'sh -c echo configuration introuvable; exit 1' exited with 1: , message: "configuration introuvable\n"
```

L'application était saine, et son conteneur a pourtant déjà redémarré deux fois en vingt
secondes à cause du hook. Le message reprend la sortie de la commande du hook. Crée
maintenant trois Pods qui portent un `preStop` : `adieu` tourne en continu, `tache` se
termine seule après trois secondes, `trop-long` a un hook plus long que son délai de grâce.
Prédis lequel des trois écrira `preStop: fini`.

```bash
kubectl apply -n demo-pod-hooks -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: adieu
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "trap 'echo app: SIGTERM recu; exit 0' TERM; echo app: demarre; sleep 3600 & wait"]
    lifecycle:
      preStop:
        exec:
          command: ["sh", "-c", "echo preStop: commence > /proc/1/fd/1; sleep 5; echo preStop: fini > /proc/1/fd/1"]
---
apiVersion: v1
kind: Pod
metadata:
  name: tache
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo app: demarre; sleep 3; echo app: termine seule"]
    lifecycle:
      preStop:
        exec:
          command: ["sh", "-c", "echo preStop: commence > /proc/1/fd/1; sleep 5; echo preStop: fini > /proc/1/fd/1"]
---
apiVersion: v1
kind: Pod
metadata:
  name: trop-long
spec:
  terminationGracePeriodSeconds: 5
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "trap 'echo app: SIGTERM recu; exit 0' TERM; echo app: demarre; sleep 3600 & wait"]
    lifecycle:
      preStop:
        exec:
          command: ["sh", "-c", "echo preStop: commence > /proc/1/fd/1; sleep 30; echo preStop: fini > /proc/1/fd/1"]
EOF
kubectl -n demo-pod-hooks wait --for=condition=Ready pod/adieu pod/trop-long --timeout=60s
sleep 6
kubectl -n demo-pod-hooks logs tache --timestamps
```

```console
pod/adieu condition met
pod/trop-long condition met
2026-11-27T21:35:09.529185725Z app: demarre
2026-11-27T21:35:12.529930992Z app: termine seule
```

Le conteneur de `tache` s'est terminé sans que son `preStop` écrive une ligne. Dans un
second terminal, suis les logs de `adieu`, puis supprime ce Pod depuis le premier.

```bash
kubectl -n demo-pod-hooks logs -f adieu --timestamps
```

- `-f` : suit les logs en continu, jusqu'à la fin du conteneur.

```bash
kubectl -n demo-pod-hooks delete pod adieu
```

```console
2026-11-27T21:35:09.529180025Z app: demarre
2026-11-27T21:35:16.791623100Z preStop: commence
2026-11-27T21:35:21.792831357Z preStop: fini
2026-11-27T21:35:21.800922856Z app: SIGTERM recu
```

SIGTERM est arrivé huit millisecondes après la fin du hook, cinq secondes après la
demande de suppression. Refais la même manipulation avec `trop-long`, puis lis ses
événements d'avertissement.

```bash
kubectl -n demo-pod-hooks logs -f trop-long --timestamps
```

```bash
kubectl -n demo-pod-hooks delete pod trop-long
kubectl -n demo-pod-hooks get events --field-selector involvedObject.name=trop-long,type=Warning \
  -o custom-columns=REASON:.reason,COUNT:.count,MESSAGE:.message
```

- `--field-selector involvedObject.name=trop-long,type=Warning` : ne garde que les
  événements de type avertissement qui concernent ce Pod.
- `-o custom-columns=...` : affiche la raison, le nombre d'occurrences et le message.

```console
2026-11-27T21:35:09.534292725Z app: demarre
2026-11-27T21:35:23.422106248Z preStop: commence
2026-11-27T21:35:28.417314677Z app: SIGTERM recu
REASON              COUNT   MESSAGE
FailedPreStopHook   1       PreStopHook failed
```

La ligne `preStop: fini` n'apparaît jamais : le hook a été abandonné au bout des cinq
secondes de grâce, et SIGTERM est parti à cet instant.

```bash
kubectl delete namespace demo-pod-hooks
```

## Idée reçue

« `postStart` s'exécute avant l'application, c'est l'endroit pour l'initialiser. » Le
hook et le point d'entrée partent en même temps, et dans le laboratoire l'application
avait déjà écrit dans ses logs cinq secondes avant la fin du hook. Une préparation qui
doit précéder l'application va dans un init container, un conteneur déclaré à part qui
s'exécute jusqu'au bout et dont la fin est garantie avant le démarrage des conteneurs
applicatifs.

## Relances probables

- **Pourquoi utiliser le gestionnaire `sleep` plutôt qu'un `exec` de `sleep` ?** Parce
  qu'il est exécuté par le kubelet et ne dépend pas du contenu de l'image. Une image
  minimale sans shell ni binaire `sleep` ne peut pas exécuter la version `exec`.
- **À quoi sert un `preStop` qui ne fait qu'attendre ?** À laisser aux nœuds le temps de
  retirer le Pod de leurs règles réseau avant que l'application cesse d'écouter. Voir
  [[pod-arret-sans-perte]].
- **Le `preStop` s'exécute-t-il quand une liveness probe tue le conteneur ?** Oui : la
  documentation cite l'échec d'une sonde, la préemption et le manque de ressources parmi
  les arrêts qui le déclenchent. Voir [[pod-probes]].
- **Comment garantir l'ordre de démarrage entre deux conteneurs ?** Pas avec un
  `postStart` qui bloque, même si l'effet s'observe ici : la documentation ne le promet
  pas. Le mécanisme prévu est le sidecar natif, un conteneur auxiliaire déclaré parmi les init
containers, que le kubelet démarre à son rang avant les suivants. Voir [[pod-init-sidecar]].

## Sources

- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#container-hooks — Container Lifecycle Hooks, section « Container hooks » : `postStart` s'exécute en parallèle du point d'entrée et peut retarder l'état `Running` ; `preStop` doit finir avant l'envoi de SIGTERM, n'est pas appelé pour un conteneur déjà terminé, et le délai de grâce court dès avant le hook.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#hook-handler-implementations — même page, section « Hook handler implementations » : les gestionnaires `exec`, HTTP et `sleep`.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#hook-handler-execution — même page, section « Hook handler execution » : un hook qui échoue fait tuer le conteneur, et l'exemple chiffré du délai de grâce partagé entre le hook et l'arrêt.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#hook-delivery-guarantees — même page, section « Hook delivery guarantees » : livraison au moins une fois, pas de nouvel essai pour un hook HTTP sans réponse.
- #link https://kubernetes.io/docs/concepts/containers/container-lifecycle-hooks/#debugging-hook-handlers — même page, section « Debugging Hook handlers » : les logs d'un hook ne sont pas exposés dans les événements du Pod, un échec publie `FailedPostStartHook` ou `FailedPreStopHook`.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : si le `preStop` tourne encore à l'expiration du délai de grâce, le kubelet accorde une prolongation unique de deux secondes.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#PodLifecycleSleepAction — Feature Gates, entrée « PodLifecycleSleepAction » : l'action `sleep` des hooks est stable depuis la 1.34.
