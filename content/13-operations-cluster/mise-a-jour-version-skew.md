---
id: ops-mise-a-jour-version-skew
titre: "Dans quel ordre mets-tu à jour un cluster, et quelle règle impose cet ordre ?"
niveau: 2
tags: [mise-a-jour, version-skew, kubeadm]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu connais la version skew policy, la règle qui fixe les écarts de
version permis entre composants, et si tu en déduis l'ordre au lieu de le réciter. La
réponse qui l'inquiète est « on met tout à jour en même temps », ou « on commence par
les nœuds pour tester ».

## Réponse en 30 secondes

On met à jour une version mineure à la fois, jamais deux, et toujours l'API server en
premier. La raison est la version skew policy : aucun composant du cluster ne doit être
plus récent que l'API server à qui il parle. Le controller manager et le scheduler
peuvent avoir une version mineure de retard, les kubelets et kube-proxy jusqu'à trois,
et `kubectl` une de plus ou de moins. L'ordre en découle : les API servers, puis le controller manager et le
scheduler, puis les kubelets nœud par nœud, chacun vidé avant. Avec kubeadm, cela donne
`kubeadm upgrade apply` sur le premier nœud du control plane, `kubeadm upgrade node` sur
les autres, puis le kubelet de chaque nœud.

## Comprendre

Sur le laboratoire, `kubectl version` répond `Client Version: v1.37.3` et `Server Version:
v1.37.0`. Le client est plus récent que le serveur, et pourtant c'est permis : `kubectl`
a droit à une version mineure d'écart dans les deux sens. Les quatre kubelets et les
quatre composants du control plane sont tous en v1.37.0. Sur un cluster jetable,
`kubeadm upgrade plan` propose la v1.37.3 et rappelle que le kubelet se met à jour à part.

```diagram
type: blocks
caption: Les composants du cluster peuvent être en retard sur l'API server, aucun en avance ; seul kubectl, un client, peut avoir une version d'avance. L'API server passe donc en premier.
nodes:
  - {id: api, label: kube-apiserver, sub: "1.37", at: [2, 1], style: accent}
  - {id: kcm, label: "controller manager", sub: "et scheduler : 1.36 ou 1.37", at: [1, 2]}
  - {id: kubelet, label: "kubelet, kube-proxy", sub: "1.34 à 1.37", at: [2, 2]}
  - {id: kubectl, label: kubectl, sub: "1.36 à 1.38", at: [3, 2], style: ext}
edges:
  - kcm -> api
  - kubelet -> api
  - kubectl <-> api
```

Kubernetes numérote ses versions `x.y.z` : `y` est la version mineure, celle qui ajoute
des fonctions et retire des API, `z` est le correctif. Le projet maintient les trois
dernières versions mineures, chacune environ un an. Un cluster qui ne se met pas à jour
sort donc du support en un an.

La règle centrale est qu'un composant ne doit jamais être plus récent que l'API server.
Un kubelet récent pourrait envoyer des champs ou appeler des API que le serveur ignore.
Un composant plus ancien, en revanche, ne voit que ce qu'il connaît, et l'API server
continue de servir les versions d'API anciennes. D'où les écarts permis : une version
mineure pour le controller manager et le scheduler, trois pour le kubelet et kube-proxy.
Dans un control plane à plusieurs nœuds, les API servers entre eux ne doivent pas
s'écarter de plus d'une version mineure.

L'API server ne saute pas de version mineure, même sur un cluster d'un seul nœud. La
politique de dépréciation et les migrations de données sont écrites pour un passage de
`y` à `y+1`. Pour aller de 1.35 à 1.37, on passe par 1.36.

L'ordre en découle. Les API servers d'abord, un nœud à la fois. Puis le controller
manager et le scheduler, dans n'importe quel ordre. Puis les kubelets, qui peuvent rester
en arrière tant que l'écart tient. La documentation demande de vider un nœud avant de
changer la version mineure de son kubelet, parce qu'elle ne prend pas en charge cette mise
à jour en place. Elle prévient aussi qu'un kubelet resté trois versions en arrière
bloque la mise à jour suivante du control plane.

Avec kubeadm, `kubeadm upgrade plan` vérifie que le cluster peut être mis à jour et
propose une version. `kubeadm upgrade apply` met à jour le premier nœud du control plane,
`kubeadm upgrade node` les suivants. kubeadm lui-même doit être à la version cible avant
de lancer `apply`. Le kubelet et `kubectl` se mettent à jour par le gestionnaire de
paquets, nœud par nœud.

## Vérifie-le toi-même

Commence par les versions du client et du serveur, en lecture seule.

```bash
kubectl version
```

```console
Client Version: v1.37.3
Kustomize Version: v5.8.1
Server Version: v1.37.0
```

Relève ensuite la version de chaque kubelet et l'image de chaque composant du control
plane.

```bash
kubectl get nodes -o custom-columns=NOM:.metadata.name,KUBELET:.status.nodeInfo.kubeletVersion
kubectl -n kube-system get pods -l tier=control-plane -o 'custom-columns=POD:.metadata.name,IMAGE:.spec.containers[0].image'
```

- `-o custom-columns=…` : n'affiche que les colonnes nommées, chacune suivie du chemin du
  champ. Les guillemets protègent les crochets du shell.
- `-n kube-system` : le namespace des composants du control plane.
- `-l tier=control-plane` : ne garde que les Pods qui portent cette étiquette.

```console
NOM                      KUBELET
kubebank-control-plane   v1.37.0
kubebank-worker          v1.37.0
kubebank-worker2         v1.37.0
kubebank-worker3         v1.37.0
POD                                              IMAGE
etcd-kubebank-control-plane                      registry.k8s.io/etcd:3.7.0-0
kube-apiserver-kubebank-control-plane            registry.k8s.io/kube-apiserver:v1.37.0
kube-controller-manager-kubebank-control-plane   registry.k8s.io/kube-controller-manager:v1.37.0
kube-scheduler-kubebank-control-plane            registry.k8s.io/kube-scheduler:v1.37.0
```

Demande enfin à kubeadm ce qu'il propose. La commande ne met rien à jour, mais elle
contrôle la santé du cluster avant de répondre : joue-la plutôt sur un laboratoire que tu
peux recréer avec `sh lab/down.sh && sh lab/up.sh`. Il lui faut aussi un accès à
internet, pour connaître la dernière version publiée.

```bash
docker exec kubebank-control-plane kubeadm upgrade plan
```

- `docker exec kubebank-control-plane` : exécute la commande dans le nœud du control plane.
- `upgrade plan` : vérifie que le cluster peut être mis à jour et affiche les versions
  proposées.

```console
[upgrade/versions] Cluster version: 1.37.0
[upgrade/versions] kubeadm version: v1.37.0
[upgrade/versions] Target version: v1.37.3
[upgrade/versions] Latest version in the v1.37 series: v1.37.3

Components that must be upgraded manually after you have upgraded the control plane with 'kubeadm upgrade apply':
COMPONENT   NODE                   CURRENT   TARGET
kubelet     kubebank-control-plane   v1.37.0   v1.37.3

Upgrade to the latest version in the v1.37 series:

COMPONENT                 NODE                   CURRENT   TARGET
kube-apiserver            kubebank-control-plane   v1.37.0   v1.37.3
kube-controller-manager   kubebank-control-plane   v1.37.0   v1.37.3
kube-scheduler            kubebank-control-plane   v1.37.0   v1.37.3
kube-proxy                                       1.37.0    v1.37.3
CoreDNS                                          v1.14.6   v1.14.6
etcd                      kubebank-control-plane   3.7.0-0   3.7.0-0

You can now apply the upgrade by executing the following command:

	kubeadm upgrade apply v1.37.3

Note: Before you can perform this upgrade, you have to update kubeadm to v1.37.3.
```

La sortie est raccourcie et vient d'un cluster jetable d'un seul nœud. Elle confirme
l'ordre : le control plane passe par `kubeadm upgrade apply`, le kubelet ensuite, à la
main, et kubeadm doit d'abord être mis à la version cible.

## Idée reçue

« On met à jour quelques workers d'abord, pour tester la nouvelle version sans risque. »
C'est l'ordre interdit : un kubelet plus récent que l'API server sort de la politique de
compatibilité. Pour tester une version, on monte un cluster de préproduction à cette
version, puis on met à jour la production dans l'ordre.

## Relances probables

- **Un kubelet peut-il rester en 1.34 sous un API server en 1.37 ?** Oui, l'écart de trois
  versions est permis. Mais l'API server ne pourra pas passer en 1.38 avant que ce kubelet
  ait été mis à jour, puisque l'écart deviendrait quatre.
- **Pourquoi passer d'abord au dernier correctif de sa version mineure ?** La
  documentation le recommande, pour bénéficier des corrections de régression avant le
  changement de version mineure.
- **Comment éviter de couper les applications pendant ce temps ?** En vidant les nœuds un
  par un sous la protection des PodDisruptionBudgets, et en chassant les API dépréciées
  avant de commencer : c'est [[ops-mise-a-jour-sans-interruption]].
- **Que fait kubeadm des certificats pendant la mise à jour ?** Il renouvelle ceux du
  nœud mis à jour, comme l'explique [[ops-certificats-control-plane]].

## Sources

- #link https://kubernetes.io/releases/version-skew-policy/#supported-version-skew — Version Skew Policy, section « Supported version skew » : les écarts permis pour chaque composant.
- #link https://kubernetes.io/releases/version-skew-policy/#supported-component-upgrade-order — même page, section « Supported component upgrade order » : l'ordre de mise à jour, l'API server qui ne saute pas de version mineure, le drain avant la mise à jour du kubelet.
- #link https://kubernetes.io/releases/version-skew-policy/#supported-versions — même page, section « Supported versions » : les trois dernières versions mineures maintenues, environ un an de correctifs.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/ — Upgrading kubeadm clusters : `kubeadm upgrade plan`, `apply` sur le premier nœud, `node` sur les suivants, puis kubelet et kubectl.
