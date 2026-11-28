---
id: pod-suppression
titre: "Que se passe-t-il, étape par étape, quand on supprime un Pod ?"
niveau: 2
tags: [pod, terminaison, sigterm, grace-period]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut la séquence complète : l'objet marqué, le hook, SIGTERM, le délai de grâce,
SIGKILL. Il écoute surtout si tu sais que le Pod n'est pas effacé tout de suite et que
ton application a un rôle à jouer. La réponse qui l'inquiète est « le Pod est tué ».

## Réponse en 30 secondes

Supprimer un Pod ne l'efface pas : l'API server y inscrit une date limite,
`deletionTimestamp`, calculée avec le délai de grâce, trente secondes par défaut. Deux
choses partent alors en parallèle. Le control plane retire le Pod des Services. Le
kubelet du nœud exécute le hook `preStop` s'il y en a un, puis fait envoyer SIGTERM au
processus principal de chaque conteneur. Si tous les processus se terminent avant la
limite, c'est fini. Sinon, à l'expiration du délai, le kubelet fait envoyer SIGKILL. Il
demande ensuite à l'API server de supprimer l'objet pour de bon. Une application bien
écrite réagit donc à SIGTERM : elle termine ses requêtes en cours et sort d'elle-même.

## Comprendre

Dans le laboratoire, deux Pods reçoivent le même `kubectl delete`. Le Pod `poli` affiche
un message à la réception de SIGTERM et se termine : la commande rend la main en une
demi-seconde. Le Pod `sourd` reçoit le même signal et continue de tourner : la commande
met onze secondes, soit son délai de grâce de dix secondes plus le ménage, et son
conteneur finit avec le code de sortie 137.

```diagram
type: sequence
caption: La suppression du Pod sourd. L'objet reste dans l'API pendant tout le délai de grâce, et c'est le kubelet qui demande sa disparition à la fin.
actors: [kubectl, kube-apiserver, contrôleurs, kubelet, conteneur]
steps:
  - "kubectl -> kube-apiserver: DELETE Pod sourd"
  - "note kube-apiserver: écrit deletionTimestamp, grâce de 10 s"
  - "kube-apiserver -> contrôleurs: watch : Pod en cours de suppression"
  - "note contrôleurs: retirent l'adresse des Services"
  - "kube-apiserver -> kubelet: watch : Pod en cours de suppression"
  - "kubelet -> conteneur: hook preStop, s'il existe"
  - "kubelet -> conteneur: SIGTERM"
  - "== 10 s plus tard, le processus tourne encore =="
  - "kubelet => conteneur: SIGKILL"
  - "kubelet -> kube-apiserver: phase Failed, puis DELETE immédiat"
  - "note kube-apiserver: l'objet Pod disparaît"
```

La requête `DELETE` ne détruit rien. L'API server écrit dans l'objet deux champs :
`deletionGracePeriodSeconds`, le délai accordé, et `deletionTimestamp`, l'heure à
laquelle ce délai expire. Le Pod existe toujours, et `kubectl get pods` l'affiche avec le
mot `Terminating`. Au même moment, des contrôleurs du control plane, les programmes qui
pilotent le cluster, retirent son adresse des Services, ces adresses stables qui
répartissent le trafic entre les Pods d'une application. Le délai vient du champ `terminationGracePeriodSeconds` du Pod, qui
vaut 30 par défaut, sauf si la commande en impose un autre avec `--grace-period`.

Le kubelet, l'agent qui fait tourner les Pods sur chaque nœud, voit ce marquage par son
watch, la connexion ouverte par laquelle l'API server lui envoie chaque changement, et
commence l'arrêt local. Si un conteneur déclare un hook `preStop`, une commande ou une
requête HTTP à exécuter avant l'arrêt, il l'exécute d'abord. Il demande ensuite au
container runtime d'envoyer le signal d'arrêt au processus numéro 1 de chaque conteneur.
Ce signal est SIGTERM, à moins que l'image n'en déclare un autre avec l'instruction
`STOPSIGNAL`. Sans sidecar, ce conteneur auxiliaire déclaré à part pour s'arrêter en dernier, les
conteneurs du Pod le reçoivent dans un ordre quelconque.

SIGTERM est une demande. Le processus peut l'intercepter pour finir son travail, fermer
ses connexions et sortir avec le code 0 : le Pod passe alors en phase `Succeeded`. S'il
ignore le signal, le kubelet attend la fin du délai puis fait envoyer SIGKILL, que le
noyau applique sans que le processus puisse s'y opposer. Le code de sortie vaut alors 137,
c'est-à-dire 128 plus 9, le numéro de SIGKILL, et le Pod passe en phase `Failed`.

Le compte à rebours part de la demande de suppression, pas de SIGTERM. Un hook `preStop`
de vingt secondes laisse donc dix secondes à l'application sur les trente par défaut.

La dernière étape appartient au kubelet. Une fois les conteneurs arrêtés, il écrit la
phase finale dans le statut, puis renvoie une suppression avec un délai nul. C'est à ce
moment que l'API server efface l'objet. Cette confirmation par le nœud garantit qu'un Pod
absent de l'API ne tourne plus nulle part.

La suppression forcée, `--grace-period=0 --force`, rompt cette garantie. L'API server
efface l'objet tout de suite, sans attendre le kubelet, ce qui libère le nom. Sur le
nœud, le processus peut tourner encore quelques secondes, ou indéfiniment si le nœud est
injoignable. C'est pourquoi elle est dangereuse sur un StatefulSet, l'objet qui donne à chaque Pod un
nom et un volume stables : deux Pods du même nom pourraient écrire en même temps sur le même volume.

## Vérifie-le toi-même

Les deux Pods interceptent SIGTERM avec `trap`. Le premier sort, le second écrit un
message et continue. Prédis combien de temps prendra chaque suppression.

```bash
kubectl create namespace demo-pod-arret
kubectl apply -n demo-pod-arret -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: poli
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "trap 'echo SIGTERM recu, je termine; exit 0' TERM; sleep 3600 & wait"]
---
apiVersion: v1
kind: Pod
metadata:
  name: sourd
spec:
  terminationGracePeriodSeconds: 10
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "trap 'echo SIGTERM recu, je continue' TERM; while true; do sleep 1; done"]
EOF
kubectl -n demo-pod-arret wait --for=condition=Ready pod --all --timeout=60s
```

- `-n demo-pod-arret` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Ready` : attend que les Pods soient prêts ; `--all` : tous les Pods du
  namespace ; `--timeout=60s` : abandonne après une minute.

Dans un second terminal, surveille les champs de suppression des deux Pods.

```bash
kubectl -n demo-pod-arret get pods -w -o 'custom-columns=NAME:.metadata.name,PHASE:.status.phase,DELETION:.metadata.deletionTimestamp,GRACE:.metadata.deletionGracePeriodSeconds,EXIT:.status.containerStatuses[0].state.terminated.exitCode'
```

- `-w` : garde la commande ouverte et affiche une ligne à chaque changement.
- `-o 'custom-columns=...'` : affiche la phase, l'heure limite, le délai de grâce et le
  code de sortie du conteneur.

Dans le premier terminal, supprime les deux Pods en mesurant la durée de chaque commande.

```bash
date -u +%T
time kubectl -n demo-pod-arret delete pod poli
time kubectl -n demo-pod-arret delete pod sourd
```

- `date -u +%T` : affiche l'heure courante en UTC, le fuseau des horodatages de l'API.
- `time` : mesure la durée de la commande qui suit ; la ligne `real` est le temps écoulé.

```console
21:26:06
pod "poli" deleted from demo-pod-arret namespace

real	0m0,486s
pod "sourd" deleted from demo-pod-arret namespace

real	0m11,007s
```

Le second terminal a enregistré ce que l'API a vu.

```console
NAME    PHASE     DELETION   GRACE    EXIT
poli    Running   <none>     <none>   <none>
sourd   Running   <none>     <none>   <none>
poli    Running   2026-11-27T21:26:36Z   30       <none>
poli    Succeeded   2026-11-27T21:26:36Z   30       0
poli    Succeeded   2026-11-27T21:26:07Z   0        0
sourd   Running     2026-11-27T21:26:17Z   10       <none>
sourd   Failed      2026-11-27T21:26:17Z   10       137
sourd   Failed      2026-11-27T21:26:18Z   0        137
```

La suppression de `poli`, demandée à 21:26:06, a inscrit une heure limite trente secondes
plus tard. Le Pod s'est terminé seul, avec le code 0, et le kubelet a renvoyé une
suppression de délai nul. Pour `sourd`, l'heure limite est dix secondes après la demande,
et le code 137 signe le SIGKILL. Recrée maintenant `sourd` pour le supprimer de force.

```bash
kubectl apply -n demo-pod-arret -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: sourd
spec:
  terminationGracePeriodSeconds: 10
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    command: ["sh", "-c", "trap 'echo SIGTERM recu, je continue' TERM; while true; do sleep 1; done"]
EOF
kubectl -n demo-pod-arret wait --for=condition=Ready pod/sourd --timeout=60s
kubectl -n demo-pod-arret get pod sourd -o jsonpath='{.spec.nodeName}{"\n"}'
```

- `-o jsonpath='{.spec.nodeName}{"\n"}'` : n'affiche que le nom du nœud qui porte le Pod.

```console
pod/sourd condition met
kubebank-worker
```

Enchaîne les trois commandes suivantes sans attendre, en remplaçant le nom du nœud par
le tien.

```bash
kubectl -n demo-pod-arret delete pod sourd --grace-period=0 --force
kubectl -n demo-pod-arret get pod sourd
docker exec kubebank-worker crictl ps --name app --namespace demo-pod-arret
```

- `--grace-period=0` avec `--force` : demande l'effacement immédiat de l'objet, sans
  attendre la confirmation du kubelet.
- `docker exec kubebank-worker` : exécute la commande dans le nœud.
- `crictl ps` : liste les conteneurs en marche d'après le container runtime ; `--name app`
  et `--namespace demo-pod-arret` filtrent sur le nom du conteneur et le namespace du Pod.

```console
Warning: Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.
pod "sourd" force deleted from demo-pod-arret namespace
Error from server (NotFound): pods "sourd" not found
CONTAINER           IMAGE               CREATED                  STATE               NAME                ATTEMPT             POD ID              POD                 NAMESPACE
16d2892138c2c       b3167efc68942       Less than a second ago   Running             app                 0                   ad0b2e2672e4c       sourd               demo-pod-arret
```

L'API ne connaît plus le Pod, et son conteneur tourne encore sur le nœud. Cinq secondes
plus tard, la même commande `crictl` ne liste plus rien : le kubelet a fini le ménage.

```bash
kubectl delete namespace demo-pod-arret
```

## Idée reçue

« Mon application reçoit SIGTERM, donc elle s'arrête proprement. » Seul le processus
numéro 1 du conteneur reçoit le signal. Si l'image lance l'application à travers un
script shell qui ne transmet pas les signaux, l'application ne voit rien, attend la fin
du délai de grâce et meurt par SIGKILL. De plus, le noyau ne délivre au processus
numéro 1 d'un namespace PID que les signaux pour lesquels il a installé un gestionnaire.
Les symptômes sont des arrêts qui durent trente secondes et un code de sortie 137.

## Relances probables

- **Comment laisser plus de trente secondes à une application ?** En augmentant
  `terminationGracePeriodSeconds` dans la spec du Pod. Le délai couvre le hook `preStop`
  et l'arrêt du processus, donc il se dimensionne sur leur somme.
- **Que devient le trafic pendant l'arrêt ?** Le retrait des Services et l'arrêt du
  conteneur partent en parallèle, sans coordination. Voir [[pod-arret-sans-perte]].
- **À quoi sert le hook `preStop` ?** À exécuter une action avant SIGTERM, souvent une
  simple attente. Voir [[pod-hooks]].
- **Que se passe-t-il si le nœud est injoignable ?** Le kubelet ne peut pas confirmer la
  fin du Pod, qui reste affiché `Terminating`. Voir [[arch-panne-control-plane]] pour ce
  que chaque moitié du cluster sait faire sans l'autre, et [[dbg-noeud-notready]] pour
  le diagnostic d'un nœud `NotReady`.

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-flow — Termination of Pods, section « Pod Termination Flow » : le marquage du Pod, le hook `preStop`, SIGTERM au processus 1, le retrait des EndpointSlices en parallèle, SIGKILL à l'expiration, puis la suppression de l'objet par le kubelet avec un délai nul.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-stop-signals — même page, section « Stop Signals » : le signal vient de l'instruction `STOPSIGNAL` de l'image, sinon SIGTERM.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-forced — même page, section « Forced Pod termination » : avec un délai nul, l'API server efface l'objet sans attendre la confirmation du kubelet.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-phase — Pod Lifecycle, section « Pod phase » : depuis la 1.27, le kubelet fait passer un Pod supprimé en phase `Succeeded` ou `Failed` avant sa disparition de l'API.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/ — Force Delete StatefulSet Pods : le risque de deux Pods de même identité quand on force une suppression.
- #link https://man7.org/linux/man-pages/man7/pid_namespaces.7.html — pid_namespaces(7) : le processus numéro 1 d'un namespace PID ne reçoit que les signaux pour lesquels il a installé un gestionnaire, SIGKILL et SIGSTOP venant d'un namespace parent mis à part.
