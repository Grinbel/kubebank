---
id: pod-init-sidecar
titre: "Quelle différence entre un init container et un sidecar container, et comment Kubernetes gère-t-il les sidecars ?"
niveau: 2
tags: [pod, init-containers, sidecar]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais l'ordre de démarrage d'un Pod et que tu sais ce qu'est un
sidecar natif, stable depuis Kubernetes 1.33. La réponse qui l'inquiète présente encore
le sidecar comme « un deuxième conteneur dans la liste `containers` », sans parler de ses
problèmes d'ordre au démarrage et à l'arrêt.

## Réponse en 30 secondes

Un init container s'exécute avant les conteneurs applicatifs et doit se terminer avec
succès : les init containers passent un par un, dans l'ordre, et l'application ne démarre
qu'après le dernier. On s'en sert pour préparer : attendre une dépendance, générer une
configuration, appliquer une migration. Un sidecar est un conteneur auxiliaire qui tourne
pendant toute la vie du Pod, comme un proxy ou un collecteur de logs. Dans Kubernetes, un
sidecar natif se déclare dans `initContainers` avec `restartPolicy: Always`. Il démarre à
son rang parmi les init containers, reste en marche, redémarre s'il plante, s'arrête
après l'application et n'empêche pas un Job de se terminer.

## Comprendre

Dans le laboratoire, le Pod `ordre` déclare trois entrées dans `initContainers`, dans cet
ordre : `init-1`, `sidecar` et `init-2`, puis un conteneur `app`. Chacun écrit son heure de
démarrage dans un fichier partagé. Le fichier montre `init-1` à 21:22:59, `sidecar` et
`init-2` à 21:23:02, puis `app` à 21:23:06. Chaque init container dort trois secondes :
le suivant a donc attendu sa fin, sauf `init-2`, qui est parti dès que `sidecar` a démarré.

```diagram
type: sequence
caption: Le kubelet attend la fin d'un init container, mais seulement le démarrage d'un sidecar. À l'arrêt, le sidecar reçoit SIGTERM après la fin de l'application.
actors: [kubelet, init-1, sidecar, init-2, app]
steps:
  - "kubelet -> init-1: démarre"
  - "init-1 --> kubelet: terminé, code 0"
  - "kubelet => sidecar: démarre, et reste en marche"
  - "kubelet -> init-2: démarre dès que sidecar a démarré"
  - "init-2 --> kubelet: terminé, code 0"
  - "kubelet -> app: démarre"
  - "== suppression du Pod =="
  - "kubelet -> app: SIGTERM"
  - "app --> kubelet: terminé"
  - "kubelet => sidecar: SIGTERM, en dernier"
```

Un init container ordinaire a un contrat simple : il s'exécute jusqu'au bout, et son code
de sortie décide de la suite. S'il échoue, le kubelet, l'agent qui fait tourner les Pods
sur chaque nœud, le relance, sauf si la
`restartPolicy` du Pod vaut `Never`, auquel cas le Pod entier est déclaré en échec. Tant
qu'il reste un init container à passer, le Pod est en phase `Pending`, l'état d'attente et la colonne
`STATUS` affiche `Init:1/3`, c'est-à-dire un terminé sur trois. Un init container n'a ni
sonde, ce test périodique par lequel le kubelet juge un conteneur vivant ou prêt, ni hook,
une commande lancée à son démarrage ou avant son arrêt : être prêt et avoir terminé
reviennent pour lui au même.

Avant les sidecars natifs, un conteneur auxiliaire se plaçait dans `containers`, à côté
de l'application. Cela posait trois problèmes. Les conteneurs de cette liste démarrent en
parallèle, donc l'application pouvait partir avant son proxy. À l'arrêt, ils reçoivent
SIGTERM dans un ordre arbitraire, donc le proxy pouvait disparaître avant que
l'application ait fini ses requêtes. Enfin, dans un Job, l'objet qui exécute une tâche jusqu'à sa fin, le conteneur auxiliaire
ne se terminait jamais et le Pod ne passait jamais à `Succeeded`.

Le sidecar natif règle les trois en réutilisant la liste `initContainers`, qui est
ordonnée. Une entrée dont le champ `restartPolicy` vaut `Always` est traitée à part : le
kubelet la démarre à son rang, attend qu'elle soit démarrée, puis passe à la suivante
sans attendre qu'elle se termine. « Démarrée » veut dire que le processus tourne, ou que
la startup probe, la sonde qui confirme la fin du démarrage, a réussi si le sidecar en
déclare une. Contrairement à un init container
ordinaire, un sidecar accepte les sondes, et sa readiness probe, celle qui dit si le conteneur peut recevoir du trafic, compte
dans l'état prêt du Pod. C'est pour cela que la colonne `READY` du Pod `ordre` affiche `2/2` : le sidecar et
l'application.

À la suppression du Pod, le kubelet envoie SIGTERM aux conteneurs applicatifs, attend
qu'ils soient tous terminés, puis arrête les sidecars dans l'ordre inverse de leur
déclaration. Dans le laboratoire, `app` met trois secondes à s'arrêter, et le sidecar
reçoit son signal une quarantaine de millisecondes après la fin de `app`. Cette attente a
une limite : le délai de grâce du Pod, le temps laissé aux conteneurs pour s'arrêter
d'eux-mêmes, 30 secondes par défaut, couvre l'ensemble, et s'il expire, tout ce qui reste est
tué en même temps.

## Vérifie-le toi-même

Dans un second terminal, lance d'abord la surveillance des Pods du namespace, puis reviens
au premier.

```bash
kubectl create namespace demo-pod-init
kubectl -n demo-pod-init get pods -w
```

- `-n demo-pod-init` : le namespace de la démonstration.
- `-w` : garde la commande ouverte et affiche une ligne à chaque changement d'un Pod.

Crée le Pod. Avant de lire le fichier, prédis l'ordre des quatre lignes et l'écart entre
leurs heures.

```bash
kubectl apply -n demo-pod-init -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: ordre
spec:
  volumes:
  - name: journal
    emptyDir: {}
  initContainers:
  - name: init-1
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo \"$(date +%T) init-1 demarre\" >> /journal/ordre; sleep 3"]
    volumeMounts: [{name: journal, mountPath: /journal}]
  - name: sidecar
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    restartPolicy: Always
    command: ["sh", "-c", "echo \"$(date +%T) sidecar demarre\" >> /journal/ordre; trap 'echo sidecar: SIGTERM recu; exit 0' TERM; sleep 3600 & wait"]
    volumeMounts: [{name: journal, mountPath: /journal}]
  - name: init-2
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo \"$(date +%T) init-2 demarre\" >> /journal/ordre; sleep 3"]
    volumeMounts: [{name: journal, mountPath: /journal}]
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "echo \"$(date +%T) app demarre\" >> /journal/ordre; trap 'echo app: SIGTERM recu; sleep 3; echo app: termine; exit 0' TERM; sleep 3600 & wait"]
    volumeMounts: [{name: journal, mountPath: /journal}]
EOF
kubectl -n demo-pod-init wait --for=condition=Ready pod/ordre --timeout=60s
kubectl -n demo-pod-init exec ordre -c app -- cat /journal/ordre
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod soit prêt ; `--timeout=60s` : abandonne
  après une minute.
- `-c app` : exécute la commande dans le conteneur `app` ; `--` sépare les options de
  `kubectl` de la commande.

Dans le manifeste, `trap '...' TERM` fait afficher un message au conteneur quand il reçoit
SIGTERM, et le volume `emptyDir` nommé `journal` est un dossier vide partagé par les
quatre conteneurs.

```console
pod/ordre condition met
21:22:59 init-1 demarre
21:23:02 sidecar demarre
21:23:02 init-2 demarre
21:23:06 app demarre
```

Le second terminal a suivi les mêmes étapes dans la colonne `STATUS`.

```console
NAME    READY   STATUS    RESTARTS   AGE
ordre   0/2     Pending   0          0s
ordre   0/2     Init:0/3   0          0s
ordre   0/2     Init:1/3   0          3s
ordre   1/2     Init:2/3   0          3s
ordre   1/2     PodInitializing   0          7s
ordre   2/2     Running           0          7s
```

À la ligne `Init:2/3`, la colonne `READY` vaut déjà `1/2` : le sidecar tourne pendant que
`init-2` s'exécute. Arrête la surveillance avec Ctrl-C et suis à la place les logs de
tous les conteneurs.

```bash
kubectl -n demo-pod-init logs -f ordre --all-containers --prefix --timestamps
```

- `-f` : suit les logs en continu.
- `--all-containers` : affiche les logs de tous les conteneurs du Pod.
- `--prefix` : préfixe chaque ligne par le nom du Pod et du conteneur.
- `--timestamps` : ajoute l'heure de chaque ligne.

Dans le premier terminal, supprime le Pod.

```bash
kubectl -n demo-pod-init delete pod ordre
```

```console
[pod/ordre/app] 2026-11-27T21:23:09.990984858Z app: SIGTERM recu
[pod/ordre/app] 2026-11-27T21:23:12.991846720Z app: termine
[pod/ordre/sidecar] 2026-11-27T21:23:13.035207281Z sidecar: SIGTERM recu
```

Le sidecar n'a reçu son signal qu'après la fin de `app`. Compare enfin les deux façons de
déclarer un conteneur auxiliaire dans un Pod qui exécute une tâche de cinq secondes.

```bash
kubectl apply -n demo-pod-init -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: tache-ancienne
spec:
  restartPolicy: Never
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "sleep 5"]
  - name: proxy
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["pause"]
---
apiVersion: v1
kind: Pod
metadata:
  name: tache-native
spec:
  restartPolicy: Never
  initContainers:
  - name: proxy
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    restartPolicy: Always
    args: ["pause"]
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "sleep 5"]
EOF
sleep 20
kubectl -n demo-pod-init get pods
```

```console
NAME             READY   STATUS      RESTARTS   AGE
tache-ancienne   1/2     NotReady    0          20s
tache-native     0/2     Completed   0          20s
```

Avec l'ancienne déclaration, le Pod reste indéfiniment en cours parce que `proxy` tourne
toujours. Avec le sidecar natif, le kubelet a arrêté `proxy` dès la fin de `app`, et le
Pod est terminé.

```bash
kubectl delete namespace demo-pod-init
```

## Idée reçue

« Un sidecar est n'importe quel deuxième conteneur du Pod. » C'est le sens courant du
mot, mais Kubernetes lui donne une définition précise : une entrée de `initContainers`
dont le `restartPolicy` vaut `Always`. Seule cette forme reçoit les garanties d'ordre au
démarrage et à l'arrêt. Deux conteneurs placés dans `containers` restent un choix valable
quand aucun ordre n'est nécessaire.

## Relances probables

- **Comment les init containers pèsent-ils sur les ressources demandées par le Pod ?**
  Ils tournent un par un, donc le scheduler retient le plus gros d'entre eux, ou la somme
  des conteneurs applicatifs si elle est supérieure. Les demandes d'un sidecar s'ajoutent
  à celles de l'application, puisqu'il tourne en même temps qu'elle. Ce que représente
  une request pour le scheduler est expliqué dans [[res-requests-limits]].
- **Un init container peut-il s'exécuter plusieurs fois ?** Oui, s'il échoue et qu'il est
  relancé, ou si le sandbox du Pod, l'enveloppe isolée qui porte son réseau, est recréé. Son code doit donc être idempotent, en
  particulier quand il écrit dans un volume `emptyDir`.
- **Que se passe-t-il si un sidecar plante pendant que l'application tourne ?** Le
  kubelet le redémarre seul, quelle que soit la `restartPolicy` du Pod, et l'application
  n'est pas touchée. Voir [[pod-crashloopbackoff]] pour les délais entre redémarrages.
- **Et si l'application met plus longtemps que le délai de grâce à s'arrêter ?** Voir
  [[pod-suppression]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/init-containers/#understanding-init-containers — Init Containers, section « Understanding init containers » : exécution jusqu'au bout, un par un, relance en cas d'échec, pas de sondes.
- #link https://kubernetes.io/docs/concepts/workloads/pods/init-containers/#detailed-behavior — même page, section « Detailed behavior » : le Pod reste `Pending` pendant l'initialisation, et le code d'un init container doit être idempotent.
- #link https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/#sidecar-containers-and-pod-lifecycle — Sidecar Containers, section « Sidecar containers and Pod lifecycle » : un init container avec `restartPolicy: Always` reste en marche, le suivant démarre quand il est `started`, et sa readiness probe compte pour le Pod.
- #link https://kubernetes.io/docs/concepts/workloads/pods/sidecar-containers/#jobs-with-sidecar-containers — même page, section « Jobs with sidecar containers » : un sidecar n'empêche pas un Job de se terminer.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#termination-with-sidecars — Termination of Pods, section « Pod shutdown and sidecar containers » : les sidecars reçoivent SIGTERM après la fin du dernier conteneur principal, dans l'ordre inverse, et tout est tué ensemble si le délai de grâce expire.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#SidecarContainers — Feature Gates, entrée « SidecarContainers » : activé par défaut depuis la 1.29, stable depuis la 1.33.
- #link https://kubernetes.io/docs/concepts/workloads/pods/init-containers/#resource-sharing-within-containers — Init Containers, section « Resource requests and limits » : le Pod demande de quoi faire tourner son plus gros init container.
