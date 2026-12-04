---
id: res-resize
titre: "Peut-on changer le CPU ou la mémoire d'un Pod sans le recréer ?"
niveau: 3
tags: [resize, ressources, kubelet, vpa]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury teste si tes connaissances sont à jour. Pendant des années la réponse était non :
les ressources d'un Pod étaient immuables. La réponse qui inquiète est donc « il faut
supprimer le Pod », dite sans nuance, ou un oui qui ne connaît ni la sous-ressource
`resize` ni les cas où la demande reste en attente.

## Réponse en 30 secondes

Oui. Le redimensionnement en place est stable depuis Kubernetes 1.35. Les requests et les
limits de CPU et de mémoire d'un conteneur sont devenues modifiables, à condition de
passer par la sous-ressource `resize` du Pod. Le champ `spec` porte alors la valeur
voulue, et `status.containerStatuses[].resources` la valeur réellement appliquée par le
kubelet. Par défaut le conteneur n'est pas redémarré, et une `resizePolicy` par ressource
permet d'exiger un redémarrage, souvent utile pour la mémoire. Si le nœud n'a pas la
place, la demande reste en attente avec la condition `PodResizePending`. La classe de QoS
du Pod ne peut pas changer, et seuls le CPU et la mémoire sont concernés.

## Comprendre

Dans le laboratoire, le Pod `app` tourne avec une limit de CPU de `200m`, que le fichier
`cpu.max` de son cgroup traduit par `20000 100000`. Une commande `kubectl patch` envoyée à
la sous-ressource `resize` porte la limit à `400m`. Cinq secondes plus tard, le même
fichier contient `40000 100000`, la colonne `RESTARTS` vaut toujours 0 et le Pod n'a pas
changé de nom : le processus a continué de tourner pendant que son plafond bougeait.

```diagram
type: sequence
caption: Le spec porte la valeur voulue, le status la valeur appliquée. Entre les deux, le kubelet vérifie que le nœud a la place puis fait réécrire le cgroup.
actors: [kubectl, kube-apiserver, kubelet, containerd]
steps:
  - kubectl => kube-apiserver: PATCH pods/app/resize
  - note kube-apiserver: spec.resources = valeur voulue
  - kube-apiserver --> kubectl: pod/app patched
  - kubelet -> kube-apiserver: watch, voit le nouveau spec
  - kubelet -> kubelet: le nœud a-t-il la place ?
  - kubelet -> containerd: UpdateContainerResources
  - note containerd: réécrit cpu.max du cgroup
  - kubelet -> kube-apiserver: status.resources = valeur appliquée
```

Le mécanisme repose sur une séparation entre ce qui est voulu et ce qui est appliqué. Le
champ `spec.containers[].resources` est la demande. Le kubelet, l'agent du nœud, la
compare à ce qu'il a déjà accordé, vérifie que la somme des requests tient encore dans le
nœud, puis demande au container runtime de modifier le cgroup du conteneur, le groupe de
processus dont le noyau plafonne les ressources. Il écrit enfin la valeur effective dans
`status.containerStatuses[].resources`. Tant que les deux champs diffèrent, le
redimensionnement n'est pas terminé.

Une modification ordinaire du Pod est refusée, parce que les ressources ne font pas
partie des champs modifiables d'un Pod. Il faut viser la sous-ressource `resize`, un
point d'entrée distinct de l'API. `kubectl` la connaît depuis sa version 1.32, avec
l'option `--subresource resize`.

Chaque conteneur peut déclarer une `resizePolicy` par ressource. La valeur par défaut,
`NotRequired`, applique le changement à chaud. La valeur `RestartContainer` fait
redémarrer le conteneur, ce qui convient aux programmes qui fixent leur budget de mémoire
au démarrage et ne savent pas l'ajuster ensuite.

Quand le nœud ne peut pas satisfaire la demande, le kubelet pose la condition
`PodResizePending` sur le Pod. La raison `Deferred` signifie que la place manque pour
l'instant et que le kubelet réessaiera, par exemple quand un autre Pod partira. La raison
`Infeasible` signifie, d'après la documentation, que la demande ne pourra jamais être
satisfaite sur ce nœud. Le laboratoire montre un filtre de plus : en version 1.37, une
demande supérieure à l'allocatable du nœud est refusée par l'API server avant d'atteindre
le kubelet, donc sans aucune condition sur le Pod. Pendant l'attente, le scheduler compte
pour ce Pod le maximum entre la request voulue et la request appliquée, afin de ne pas promettre la même place deux fois.

Les limites sont à connaître. La classe de QoS est fixée à la création : un Pod
`Burstable` ne peut pas devenir `Guaranteed` par un redimensionnement. Une request ou une
limit ne peut pas être retirée, seulement changée. Les Pods gérés par la politique `static`
du CPU Manager ou du Memory Manager ne sont pas redimensionnables, ni les Pods Windows.

## Vérifie-le toi-même

Crée un Pod dont le CPU se redimensionne à chaud et dont la mémoire exige un redémarrage.

```bash
kubectl create namespace demo-res-resize
kubectl apply -n demo-res-resize -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: app
spec:
  containers:
  - name: agnhost
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
    resizePolicy:
    - resourceName: cpu
      restartPolicy: NotRequired
    - resourceName: memory
      restartPolicy: RestartContainer
    resources:
      requests: {cpu: 100m, memory: 64Mi}
      limits: {cpu: 200m, memory: 128Mi}
EOF
kubectl -n demo-res-resize wait --for=condition=Ready pod/app --timeout=60s
kubectl -n demo-res-resize exec app -- cat /sys/fs/cgroup/cpu.max
```

- `-n demo-res-resize` : le namespace de la démonstration.
- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.
- `--for=condition=Ready` : attend que le Pod porte la condition `Ready`.
- `--timeout=60s` : abandonne après soixante secondes.
- `exec app --` : exécute dans le conteneur la commande placée après `--`.

```console
namespace/demo-res-resize created
pod/app created
pod/app condition met
20000 100000
```

Double le CPU par une modification ordinaire du Pod, sans la sous-ressource.

```bash
kubectl -n demo-res-resize patch pod app \
  --patch '{"spec":{"containers":[{"name":"agnhost","resources":{"requests":{"cpu":"200m"},"limits":{"cpu":"400m"}}}]}}'
```

- `--patch '...'` : la modification à fusionner dans l'objet, en JSON.

```console
The Pod "app" is invalid: spec: Forbidden: pod updates may not change fields other than `spec.containers[*].image`,`spec.initContainers[*].image`,`spec.activeDeadlineSeconds`,`spec.tolerations` (only additions to existing tolerations),`spec.terminationGracePeriodSeconds` (allow it to be set to 1 if it was previously negative)
```

La sortie est raccourcie : kubectl ajoute après ce message un extrait du diff refusé.

Envoie la même modification à la sous-ressource `resize`, attends cinq secondes, puis
relis le cgroup, le status et le compteur de redémarrages.

```bash
kubectl -n demo-res-resize patch pod app --subresource resize \
  --patch '{"spec":{"containers":[{"name":"agnhost","resources":{"requests":{"cpu":"200m"},"limits":{"cpu":"400m"}}}]}}'
sleep 5
kubectl -n demo-res-resize exec app -- cat /sys/fs/cgroup/cpu.max
kubectl -n demo-res-resize get pod app -o jsonpath='{.status.containerStatuses[0].resources}{"\n"}'
kubectl -n demo-res-resize get pod app
```

- `--subresource resize` : adresse la requête à la sous-ressource `resize` du Pod.
- `sleep 5` : laisse cinq secondes au kubelet pour appliquer le changement.
- `-o jsonpath='...'` : n'affiche que les ressources appliquées au premier conteneur,
  suivies d'un retour à la ligne.

```console
pod/app patched
40000 100000
{"limits":{"cpu":"400m","memory":"128Mi"},"requests":{"cpu":"200m","memory":"64Mi"}}
NAME   READY   STATUS    RESTARTS   AGE
app    1/1     Running   0          6s
```

Le plafond a doublé sans redémarrage. Prédis ce qui change si tu modifies maintenant la
mémoire, dont la politique est `RestartContainer`, et laisse de nouveau cinq secondes au
kubelet avant de lire le résultat.

```bash
kubectl -n demo-res-resize patch pod app --subresource resize \
  --patch '{"spec":{"containers":[{"name":"agnhost","resources":{"limits":{"memory":"256Mi"}}}]}}'
sleep 5
kubectl -n demo-res-resize get pod app
kubectl -n demo-res-resize exec app -- cat /sys/fs/cgroup/memory.max
```

- `get pod app` : affiche l'état du Pod et son compteur de redémarrages. Sans le
  `sleep 5`, il afficherait encore `RESTARTS 0`.

```console
pod/app patched
NAME   READY   STATUS    RESTARTS     AGE
app    1/1     Running   1 (5s ago)   11s
268435456
```

Le conteneur a redémarré une fois et sa limite vaut 256 Mi. Demande à présent 15,9 cœurs
sur un nœud qui en compte 16, puis lis la première condition du Pod et les deux jeux de
ressources. Un nœud kind voit les cœurs de la machine hôte, 16 lors du relevé : si la
tienne en a un autre nombre, remplace `15900m` par ce nombre de cœurs moins 100m, et plus
loin `32` par le double de ce nombre.

```bash
kubectl -n demo-res-resize patch pod app --subresource resize \
  --patch '{"spec":{"containers":[{"name":"agnhost","resources":{"requests":{"cpu":"15900m"},"limits":{"cpu":"15900m"}}}]}}'
kubectl -n demo-res-resize get pod app \
  -o jsonpath='{.status.conditions[0].type}{" "}{.status.conditions[0].reason}{": "}{.status.conditions[0].message}{"\n"}'
kubectl -n demo-res-resize get pod app \
  -o jsonpath='{.spec.containers[0].resources.requests.cpu}{" voulu, "}{.status.containerStatuses[0].resources.requests.cpu}{" appliqué\n"}'
```

- `{.status.conditions[0]...}` : le type, la raison et le message de la première condition.
- `{.spec...}` et `{.status...}` : la request de CPU voulue, puis celle que le kubelet applique.

```console
pod/app patched
PodResizePending Deferred: Node didn't have enough resource: cpu, requested: 15900, used: 510, capacity: 16000
15900m voulu, 200m appliqué
```

La demande est acceptée par l'API mais différée par le kubelet : le spec dit `15900m`, le
status reste à `200m`, et le conteneur garde son ancien plafond. Le nombre après `used`
est la somme des requests des autres Pods du nœud, il dépend donc de ton nœud. Demande
enfin 32 cœurs, le double de ce que le nœud possède.

```bash
kubectl -n demo-res-resize patch pod app --subresource resize \
  --patch '{"spec":{"containers":[{"name":"agnhost","resources":{"requests":{"cpu":"32"},"limits":{"cpu":"32"}}}]}}'
```

- `--patch '...'` : une request et une limit de 32 cœurs, sur un nœud qui en compte 16.

```console
Error from server (Forbidden): pods "app" is forbidden: node didn't have enough allocatable resources: cpu, requested: 32000, allocatable: 16000
```

Cette fois l'API server refuse la demande, et le spec garde `15900m`. La page de tâche de
la documentation annonce pour ce cas la condition `PodResizePending` avec la raison
`Infeasible` : sur le laboratoire en 1.37, c'est le refus à l'admission que l'on observe.
Supprime le namespace.

```bash
kubectl delete namespace demo-res-resize
```

- `delete namespace` : supprime le namespace et le Pod.

```console
namespace "demo-res-resize" deleted
```

## Idée reçue

« Avec le redimensionnement en place, le VerticalPodAutoscaler n'a plus besoin de
redémarrer les Pods. » Le redimensionnement en place est un mécanisme, pas un
autoscaler : il faut encore que quelqu'un décide de la nouvelle valeur. Le VPA sait
l'utiliser dans son mode `InPlaceOrRecreate`, mais ce mode retombe sur l'éviction du Pod
quand le changement ne peut pas être appliqué à chaud, par exemple si le nœud est plein.
Les modes du VPA sont détaillés dans [[res-vpa]].

## Relances probables

- **Peut-on baisser la limit de mémoire d'un conteneur qui tourne ?** Oui depuis la
  version 1.35. Le kubelet n'applique la baisse que si l'usage courant est sous la
  nouvelle limite, sans garantie absolue : un pic juste après la vérification peut
  provoquer un OOM kill.
- **Le redimensionnement d'un Pod de Deployment survit-il à un rollout ?** Non. Le
  changement porte sur le Pod, pas sur le modèle du Deployment. Le prochain Pod créé
  reprend les valeurs du modèle, qu'il faut donc modifier aussi.
- **Que devient la classe de QoS ?** Elle est figée à la création. Une demande qui la
  ferait changer est refusée par l'API, comme le montre [[res-qos]].

## Sources

- #link https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/ — Resize CPU and Memory Resources assigned to Containers : ressources voulues et appliquées, sous-ressource `resize`, `resizePolicy`, conditions `PodResizePending` et `PodResizeInProgress`, et la section « Limitations ».
- #link https://kubernetes.io/docs/tasks/configure-pod-container/resize-container-resources/#pod-resize-status — même page, section « Pod resize status » : les raisons `Deferred` et `Infeasible`, et l'ordre dans lequel les demandes différées sont retentées.
- #link https://kubernetes.io/blog/2025/12/19/kubernetes-v1-35-in-place-pod-resize-ga/ — Kubernetes 1.35: In-Place Pod Resize Graduates to Stable : alpha en 1.27, beta en 1.33, stable en 1.35 ; la baisse de la limit de mémoire devient possible.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-resize — Pod Lifecycle, section « Resizing Pods » : le redimensionnement passe par la sous-ressource `/resize` et se suit par les conditions du Pod.
- #link https://kubernetes.io/docs/concepts/workloads/autoscaling/vertical-pod-autoscale/#updateMode-InPlaceOrRecreate — Vertical Pod Autoscaling, section « InPlaceOrRecreate » : le VPA tente le redimensionnement en place et retombe sur l'éviction s'il échoue.
- #link https://kubernetes.io/blog/2025/11/26/kubernetes-v1-35-sneak-peek/ — Kubernetes v1.35 Sneak Peek, section « In-place update of Pod resources » : le passage en GA du redimensionnement en place, et l'extension de l'API CRI `UpdateContainerResources` qui l'accompagne.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/kubelet/kuberuntime/kuberuntime_container.go — Code du kubelet à l'étiquette v1.37.0, fonction `updateContainerResources` : le kubelet transmet les nouvelles ressources au runtime par l'appel CRI `runtimeService.UpdateContainerResources`.
