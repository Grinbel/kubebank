---
id: ops-arret-noeud
titre: "Que se passe-t-il quand un nœud s'arrête proprement, et quand il disparaît d'un coup ?"
niveau: 4
tags: [noeud, arret, statefulset, taints]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu distingues l'arrêt que le kubelet voit venir de celui qu'il ne
voit pas, et si tu connais la seule issue au second pour un StatefulSet. La réponse qui
l'inquiète est « Kubernetes reprogramme les Pods ailleurs au bout de cinq minutes » : vrai
pour un Deployment, faux pour un StatefulSet, qui reste bloqué.

## Réponse en 30 secondes

Quand le kubelet voit venir l'arrêt de la machine, il retarde cet arrêt grâce à un verrou
systemd et termine proprement les Pods, d'abord les ordinaires puis les critiques. C'est
l'arrêt gracieux, inactif par défaut : il faut régler `shutdownGracePeriod` et
`shutdownGracePeriodCriticalPods`. Quand la machine disparaît sans prévenir, le nœud passe
`NotReady` au bout de cinquante secondes, puis ses Pods sont évincés au bout de cinq
minutes. Mais personne ne peut confirmer leur arrêt, donc ils restent `Terminating`. Un
Deployment les remplace quand même ; un StatefulSet attend, pour ne jamais faire tourner
deux Pods du même nom. Après avoir vérifié que la machine est bien éteinte, on pose le
taint `node.kubernetes.io/out-of-service` : les Pods sont supprimés et leurs volumes
détachés.

## Comprendre

Sur un laboratoire jetable, le Pod `base-0` d'un StatefulSet tourne sur `kubebank-worker`.
Le conteneur du nœud est arrêté brutalement avec `docker stop`. Cinquante secondes plus
tard, le nœud porte le taint `node.kubernetes.io/unreachable`. Cinq minutes après ce
taint, `base-0` passe `Terminating` et y reste. Dès que le taint `out-of-service` est
posé, il est recréé sur le nœud restant.

```diagram
type: sequence
caption: Sans kubelet pour confirmer l'arrêt, le Pod d'un StatefulSet reste bloqué jusqu'au taint out-of-service.
actors: [toi, kube-controller-manager, kube-apiserver, contrôleur StatefulSet]
steps:
  - toi -> toi: docker stop du nœud
  - note kube-controller-manager: 50 s sans nouvelles
  - kube-controller-manager -> kube-apiserver: taint unreachable
  - note kube-controller-manager: 300 s de tolérance
  - kube-controller-manager -> kube-apiserver: évince base-0
  - note kube-apiserver: base-0 reste Terminating
  - toi => kube-apiserver: taint out-of-service
  - kube-apiserver -> contrôleur StatefulSet: base-0 supprimé
  - contrôleur StatefulSet -> kube-apiserver: recrée base-0 ailleurs
```

L'**arrêt gracieux** repose sur systemd. Le kubelet prend un verrou d'inhibition, qui
retarde l'arrêt de la machine de la durée de `shutdownGracePeriod`. Pendant ce délai, il
marque le nœud `NotReady` avec la raison `node is shutting down`, refuse tout nouveau Pod
et termine ceux qui tournent, en gardant la fin du délai,
`shutdownGracePeriodCriticalPods`, pour les Pods critiques. Le feature gate `GracefulNodeShutdown`, en beta, est activé
par défaut, mais les deux valeurs valent zéro par défaut, donc la fonction reste inactive
tant que tu ne les règles pas. C'est le cas du laboratoire.

L'**arrêt non gracieux** est tout le reste : coupure de courant, noyau figé, ou arrêt que
systemd n'a pas transmis au kubelet. Le kubelet cesse simplement de renouveler son Lease.
Le controller manager attend `--node-monitor-grace-period`, cinquante secondes par
défaut, marque le nœud `Unknown` et pose les taints `unreachable`. Chaque Pod tolère ce
taint pendant trois cents secondes, une tolérance ajoutée par défaut à l'admission. Ce
délai écoulé, le Pod est évincé : il reçoit une date de suppression.

La suppression ne s'achève jamais, parce que c'est le kubelet du nœud qui confirme l'arrêt
d'un conteneur, et qu'il est éteint. Un Deployment ne s'en soucie pas : son ReplicaSet
crée un remplaçant au nom différent. Un StatefulSet garantit au plus un Pod par identité,
`base-0` ici. Il ne peut pas en créer un second tant que le premier existe, puisque le
nœud perdu est peut-être seulement isolé du réseau, avec un conteneur qui écrit encore
sur le volume. Les VolumeAttachments restent aussi en place, ce qui empêche d'attacher le
disque ailleurs.

Le taint `node.kubernetes.io/out-of-service` est ta déclaration que le nœud est vraiment
éteint. Les Pods qui ne le tolèrent pas sont supprimés de force, et leurs volumes sont
détachés immédiatement. C'est une décision humaine, parce qu'une erreur produirait deux
écrivains sur un même disque. Une fois le nœud réparé, tu retires le taint toi-même.

## Vérifie-le toi-même

Cette expérience arrête un nœud et pose des taints. Joue-la sur un laboratoire que tu
peux casser et recréer avec `sh lab/down.sh && sh lab/up.sh`. Les relevés viennent d'un
laboratoire à un seul worker ; avec trois workers, le Pod repartira sur un autre worker
et le retrait du taint du control plane devient inutile. Regarde d'abord le réglage de
l'arrêt gracieux, en lecture seule.

```bash
kubectl get --raw /api/v1/nodes/kubebank-worker/proxy/configz | jq '.kubeletconfig | {shutdownGracePeriod, shutdownGracePeriodCriticalPods, shutdownGracePeriodByPodPriority}'
```

- `--raw` : envoie une requête GET sur ce chemin ; l'API server la relaie au kubelet.
- `jq '.kubeletconfig | {…}'` : ne garde que les trois réglages de l'arrêt gracieux.

```console
{
  "shutdownGracePeriod": "0s",
  "shutdownGracePeriodCriticalPods": "0s",
  "shutdownGracePeriodByPodPriority": null
}
```

L'arrêt gracieux est inactif : tout arrêt de ce nœud sera non gracieux. Crée un
StatefulSet d'un Pod.

```bash
kubectl create namespace demo-ops
kubectl apply -n demo-ops -f - <<'EOF'
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: base
spec:
  serviceName: base
  replicas: 1
  selector:
    matchLabels: {app: base}
  template:
    metadata:
      labels: {app: base}
    spec:
      containers:
      - name: base
        image: registry.k8s.io/e2e-test-images/agnhost:2.53
        args: ["pause"]
EOF
kubectl -n demo-ops get pods -o wide
```

- `-n demo-ops` : le namespace visé.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `-o wide` : ajoute le nœud et l'adresse du Pod.

```console
NAME     READY   STATUS    RESTARTS   AGE   IP           NODE              NOMINATED NODE   READINESS GATES
base-0   1/1     Running   0          4s    10.244.1.2   kubebank-worker   <none>           <none>
```

Rends le control plane disponible pour le remplaçant, relève les tolérances du Pod, puis
arrête brutalement le nœud.

```bash
kubectl taint node kubebank-control-plane node-role.kubernetes.io/control-plane:NoSchedule-
kubectl -n demo-ops get pod base-0 -o jsonpath='{range .spec.tolerations[*]}{.key}{" "}{.effect}{" "}{.tolerationSeconds}{"\n"}{end}'
date -u +%T; docker stop kubebank-worker
```

- `…:NoSchedule-` : le tiret final retire ce taint du nœud.
- `-o jsonpath='{range …}…{end}'` : une ligne par tolérance, avec sa clé, son effet et sa
  durée.
- `date -u +%T` : affiche l'heure UTC, pour dater l'arrêt.
- `docker stop` : arrête le conteneur qui tient lieu de nœud, sans que le kubelet puisse
  terminer ses Pods.

```console
node/kubebank-control-plane untainted
node.kubernetes.io/not-ready NoExecute 300
node.kubernetes.io/unreachable NoExecute 300
22:37:29
kubebank-worker
```

Une minute plus tard, prédis l'état du nœud et du Pod.

```bash
kubectl get nodes
kubectl get node kubebank-worker -o jsonpath='{.spec.taints}{"\n"}'
kubectl -n demo-ops get pods -o wide
```

```console
NAME                     STATUS     ROLES           AGE   VERSION
kubebank-control-plane   Ready      control-plane   95s   v1.37.0
kubebank-worker          NotReady   <none>          81s   v1.37.0
[{"effect":"NoSchedule","key":"node.kubernetes.io/unreachable","timeAdded":"2026-11-27T22:38:19Z"},{"effect":"NoExecute","key":"node.kubernetes.io/unreachable","timeAdded":"2026-11-27T22:38:19Z"}]
NAME     READY   STATUS    RESTARTS   AGE   IP           NODE              NOMINATED NODE   READINESS GATES
base-0   1/1     Running   0          69s   10.244.1.2   kubebank-worker   <none>           <none>
```

Le taint est posé à 22:38:19, cinquante secondes après l'arrêt. Le Pod apparaît toujours
`Running` : c'est le dernier état que le kubelet a publié. Attends six minutes.

```bash
kubectl -n demo-ops get pods -o wide
kubectl -n demo-ops get pod base-0 -o jsonpath='{.metadata.deletionTimestamp}{"\n"}'
```

```console
NAME     READY   STATUS        RESTARTS   AGE     IP           NODE              NOMINATED NODE   READINESS GATES
base-0   1/1     Terminating   0          6m33s   10.244.1.2   kubebank-worker   <none>           <none>
2026-11-27T22:43:50Z
```

L'éviction a eu lieu trois cents secondes après le taint ; la date de suppression y ajoute
les trente secondes de grâce du Pod. Une minute plus tard, `base-0` est toujours
`Terminating` sur le nœud éteint. Déclare le nœud hors service.

```bash
kubectl taint node kubebank-worker node.kubernetes.io/out-of-service=nodeshutdown:NoExecute
kubectl -n demo-ops get pods -o wide
```

- `node.kubernetes.io/out-of-service=nodeshutdown:NoExecute` : la clé du taint, une valeur
  libre, et l'effet qui chasse les Pods qui ne le tolèrent pas.

```console
node/kubebank-worker tainted
NAME     READY   STATUS    RESTARTS   AGE   IP           NODE                     NOMINATED NODE   READINESS GATES
base-0   1/1     Running   0          15s   10.244.0.5   kubebank-control-plane   <none>           <none>
```

`base-0` a été supprimé de force puis recréé sur l'autre nœud. Rallume le nœud et retire
le taint, puisque c'est toi qui l'as posé.

```bash
docker start kubebank-worker
kubectl taint node kubebank-worker node.kubernetes.io/out-of-service=nodeshutdown:NoExecute-
```

```console
kubebank-worker
node/kubebank-worker untainted
```

## Idée reçue

« Au bout de cinq minutes, Kubernetes recrée les Pods d'un nœud mort ailleurs. » Il les
évince, ce qui ne veut pas dire qu'il les supprime. Un Deployment crée un remplaçant ; un
StatefulSet attend indéfiniment, parce qu'il ne peut pas savoir si l'ancien Pod écrit
encore. Sans taint `out-of-service` ni retour du nœud, `base-0` serait resté
`Terminating`.

## Relances probables

- **Pourquoi ne pas faire `kubectl delete pod --force` ?** Le résultat est proche pour le
  Pod, mais le taint traite tous les Pods du nœud et déclenche le détachement immédiat des
  volumes. Dans les deux cas, tu dois d'abord vérifier que la machine est éteinte.
- **Et si le nœud était seulement isolé du réseau ?** Alors son conteneur tourne encore, et
  forcer la suppression crée deux exemplaires de `base-0`. C'est pour cela que la
  documentation exige un nœud arrêté avant de poser le taint. Le risque pour les volumes
  est détaillé dans [[sto-multi-attach]].
- **Que fait Kubernetes des volumes si personne ne pose le taint ?** Au bout de six
  minutes de suppression bloquée sur un nœud malade, il force le détachement, au risque de
  corrompre les données. Ce comportement se désactive dans le controller manager.
- **Pourquoi un StatefulSet est-il aussi prudent ?** Parce qu'il promet une identité
  stable et unique à chaque Pod, garantie décrite dans [[wl-statefulset]].

## Ce qui distingue une réponse senior

Un senior règle l'arrêt gracieux sur ses nœuds, parce que les mises à jour du système et
les arrêts planifiés du fournisseur cloud deviennent alors propres. Il sait que cet
arrêt ne protège que contre ce que systemd annonce, et qu'une coupure de courant reste un
arrêt non gracieux. Pour l'arrêt non gracieux, il automatise le taint `out-of-service`
seulement quand une source fiable, comme l'API du fournisseur, confirme que la machine est éteinte.

## Sources

- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#graceful-node-shutdown — Node Shutdowns, section « Graceful node shutdown » : le verrou systemd, `shutdownGracePeriod` et `shutdownGracePeriodCriticalPods` à zéro par défaut, la condition `node is shutting down`.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#non-graceful-node-shutdown — même page, section « Non-graceful node shutdown handling » : les Pods de StatefulSet bloqués en `Terminating`, le taint `out-of-service`, la suppression forcée et le détachement immédiat, la vérification préalable et le retrait manuel du taint.
- #link https://kubernetes.io/docs/concepts/cluster-administration/node-shutdown/#storage-force-detach-on-timeout — même page, section « Forced storage detach on timeout » : le détachement forcé après six minutes et le risque de corruption.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : `--node-monitor-grace-period`, de 50 secondes par défaut.
- #link https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/#taint-based-evictions — Taints and Tolerations, section « Taint based Evictions » : les tolérances `not-ready` et `unreachable` de 300 secondes ajoutées par défaut.
- #link https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/ — Force Delete StatefulSet Pods : un StatefulSet garantit au plus un Pod par identité, et forcer la suppression d'un Pod encore vivant peut violer cette garantie.
