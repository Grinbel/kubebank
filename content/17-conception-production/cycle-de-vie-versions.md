---
id: prod-cycle-de-vie
titre: "Quelle est ta stratégie de mise à jour des clusters, et à quel rythme ?"
niveau: 4
tags: [versions, upgrade, support, deprecation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le rythme imposé par le projet, trois versions par an et
un an de support, et que tu en tires un calendrier. Il attend l'ordre de mise à jour des
composants et l'écart de version toléré entre eux. La réponse qui l'inquiète est « on met
à jour quand on a le temps », parce qu'elle mène à un cluster hors support qu'on ne peut
plus rattraper en un saut.

## Réponse en 30 secondes

Le projet publie environ trois versions mineures par an et maintient les trois dernières,
chacune pendant un an environ. On ne saute pas de version mineure. Je prévois donc une
montée de version par publication, quelques semaines après sa sortie, plutôt qu'un
rattrapage annuel de trois versions d'affilée. L'ordre est fixé par la politique d'écart
de versions : le control plane d'abord, les nœuds ensuite, parce qu'un kubelet ne doit
jamais être plus récent que l'API server et peut avoir jusqu'à trois versions de retard.
Avant chaque montée, je cherche les API dépréciées encore appelées, grâce à une métrique
de l'API server. Je la répète d'abord hors production, et je garde une sauvegarde d'etcd.

## Comprendre

Le laboratoire tourne en v1.37.0, avec un `kubectl` en v1.37.3. Si tu y demandes l'objet
`Endpoints` du DNS, la réponse arrive précédée d'un avertissement : cette API est
dépréciée depuis la v1.33. Rien n'est cassé aujourd'hui, mais l'API server vient de noter
qu'un client utilise encore une API en fin de vie, et il l'expose dans une métrique. Toute
la stratégie de mise à jour tient dans ce réflexe : savoir avant de monter ce qui cessera
de marcher après. La procédure pas à pas est dans [[ops-mise-a-jour-sans-interruption]].

Le calendrier vient du projet. Il publie environ trois versions mineures par an, et il
maintient des branches de correctifs pour les trois plus récentes. Chaque version reçoit
des correctifs pendant douze mois, puis deux mois de maintenance réduite aux failles et
aux défauts critiques. Une version sortie en décembre est donc en fin de vie quatorze
mois plus tard. Comme la mise à jour d'un API server ne peut pas sauter de version
mineure, un cluster qui a pris trois versions de retard exige trois montées successives.

L'ordre vient de la politique d'écart de versions, qui dit quelles versions peuvent
coexister ; [[ops-mise-a-jour-version-skew]] la démontre composant par composant.

```diagram
type: blocks
caption: Les écarts tolérés autour d'un API server en 1.37. Aucun composant n'est plus récent que lui, sauf kubectl d'une version.
nodes:
  - {id: kubectl, label: kubectl, sub: "1.36 à 1.38", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "1.37", at: [2, 1], style: accent}
  - {id: cm, label: controller-manager, sub: "et scheduler : 1.37 ou 1.36", at: [3, 1]}
  - {id: kubelet, label: kubelet, sub: "1.37 à 1.34", at: [2, 2]}
  - {id: proxy, label: kube-proxy, sub: "1.37 à 1.34", at: [3, 2]}
edges:
  - kubectl -> api: une version d'écart
  - cm -> api: une de retard
  - kubelet -> api: trois de retard
  - proxy -> api
```

La règle se lit ainsi : rien ne doit être plus récent que l'API server. Tu montes donc les
API servers en premier, puis le controller manager et le scheduler, puis les kubelets,
nœud par nœud après un drain. La tolérance de trois versions pour le kubelet permet
d'étaler la mise à jour des nœuds, mais la documentation avertit qu'un kubelet resté à
trois versions de retard bloque la montée suivante du control plane.

Reste le choix de la méthode, qui est un arbitrage.

| Critère | Mise à jour en place | Nouveau cluster, puis bascule |
|---|---|---|
| Retour arrière | restauration d'etcd, aucun chemin de descente décrit | on rebascule le trafic vers l'ancien cluster |
| Capacité nécessaire | un nœud de marge pour les drains | un second cluster pendant la bascule |
| Applications à état | restent en place | données à migrer ou à répliquer |
| Ce que la méthode exerce | la procédure de montée | la reconstruction complète du cluster |
| Charge d'exploitation | faible si outillée | forte, demande une bascule de trafic rodée |

Je choisis la mise à jour en place, répétée d'abord sur un cluster hors production,
quand les applications ont de l'état et que l'équipe est petite. Je change d'avis quand
le cluster est entièrement décrit dans Git et sans état local : le reconstruire à côté
donne un retour arrière immédiat, et prouve à chaque version que la reconstruction marche.

## Vérifie-le toi-même

Relève les versions en présence : le client, l'API server et le kubelet de chaque nœud.

```bash
kubectl version
kubectl get nodes -o custom-columns=NODE:.metadata.name,KUBELET:.status.nodeInfo.kubeletVersion
```

- `-o custom-columns=...` : affiche le nom du nœud et la version de son kubelet, lue dans
  le champ `status.nodeInfo`.

```console
Client Version: v1.37.3
Kustomize Version: v5.8.1
Server Version: v1.37.0
NODE                     KUBELET
kubebank-control-plane   v1.37.0
kubebank-worker          v1.37.0
kubebank-worker2         v1.37.0
kubebank-worker3         v1.37.0
```

Tout est en 1.37 : aucun écart. Appelle maintenant une API dépréciée, puis demande à
l'API server ce qu'il en a retenu. Prédis si la commande échoue.

```bash
kubectl -n kube-system get endpoints kube-dns
kubectl get --raw /metrics | grep '^apiserver_requested_deprecated_apis'
```

- `-n kube-system` : le namespace du Service DNS.
- `--raw /metrics` : envoie une requête GET à ce chemin de l'API server et affiche la
  réponse brute, ici ses métriques au format Prometheus.

```console
Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice
NAME       ENDPOINTS                                                   AGE
kube-dns   10.244.0.3:9153,10.244.0.4:9153,10.244.0.3:53 + 3 more...   101m
apiserver_requested_deprecated_apis{group="",removed_release="",resource="endpoints",subresource="",version="v1"} 1
```

La commande réussit, avec un avertissement. La métrique vaut 1 pour la ressource
`endpoints` en version `v1` : quelqu'un l'a demandée depuis le démarrage de l'API server.
Le label `removed_release` est vide, parce qu'aucune version de retrait n'est annoncée
pour cette API stable. Sur un cluster réel, une ligne dont ce label porte la version que
tu vises désigne un client à corriger avant la montée.

## Idée reçue

« Une API en version v1 ne disparaît jamais, donc seules les API beta comptent. » La
première moitié est vraie : la politique de dépréciation interdit de retirer une version
stable au sein de la version majeure. Mais une montée de version casse par d'autres
voies : un comportement par défaut qui change, un webhook d'admission qui ne comprend pas
un nouveau champ, un module tiers qui ne supporte pas encore la version. La politique
d'écart demande d'ailleurs de vérifier les webhooks avant de monter l'API server.

## Relances probables

- **Combien de temps une API beta reste-t-elle servie ?** Elle est dépréciée au plus tard
  neuf mois ou trois versions mineures après son introduction, et cesse d'être servie neuf
  mois ou trois versions après sa dépréciation, la plus longue des deux durées à chaque fois.
- **Pourquoi drainer un nœud avant de mettre à jour son kubelet ?** La politique d'écart
  précise que la mise à jour mineure d'un kubelet sans drain n'est pas supportée. Le drain
  passe par l'API d'éviction et respecte les PodDisruptionBudgets décrits dans
  [[prod-deployment-pret]].
- **Que devient le trafic pendant la mise à jour du control plane ?** Les applications
  continuent de servir, comme l'explique [[arch-panne-control-plane]], et avec plusieurs
  API servers derrière un load balancer l'API elle-même reste joignable.
- **Combien de clusters à mettre à jour ?** Chaque cluster multiplie ce travail, ce qui
  pèse dans [[prod-un-ou-plusieurs-clusters]].

## Ce qui distingue une réponse senior

Une réponse senior pose le calcul. Une version arrive en fin de vie environ quatorze mois
après sa sortie, et au rythme de trois versions par an, trois versions plus récentes ont
alors paru. Comme on ne saute pas de version mineure, rattraper la dernière demande trois
montées successives. Monter à chaque publication coûte trois petites opérations par an,
attendre coûte la même quantité de travail concentrée, sur un cluster qui n'a plus de
correctifs de sécurité. Elle place la montée quelques semaines après la sortie, le temps
que les premiers correctifs paraissent : la documentation note que leur cadence est plus
rapide juste après une version mineure, puis mensuelle. Elle cite enfin la version émulée,
une option des composants du control plane apparue en v1.32, qui permet à un binaire neuf
de se comporter comme une version antérieure et de séparer le changement de binaire du
changement de comportement.

## Sources

- #link https://kubernetes.io/releases/ — Releases : le projet maintient les branches des trois dernières versions mineures, avec environ un an de correctifs pour chacune.
- #link https://kubernetes.io/releases/release/#the-release-cycle — Kubernetes Release Cycle, section « The Release Cycle » : les versions paraissent environ trois fois par an.
- #link https://kubernetes.io/releases/patch-releases/#support-period — Patch Releases, section « Support Period » : douze mois de support standard, puis deux mois de maintenance, soit environ quatorze mois.
- #link https://kubernetes.io/releases/patch-releases/#cadence — Patch Releases, section « Cadence » : un correctif par mois en régime normal, plus rapproché juste après une version mineure.
- #link https://kubernetes.io/releases/version-skew-policy/#supported-version-skew — Version Skew Policy, section « Supported version skew » : kubelet et kube-proxy jusqu'à trois versions de retard, controller manager et scheduler une, kubectl une version d'écart dans les deux sens.
- #link https://kubernetes.io/releases/version-skew-policy/#supported-component-upgrade-order — Version Skew Policy, section « Supported component upgrade order » : l'API server d'abord, sans saut de version mineure, les webhooks vérifiés avant, le drain avant la mise à jour mineure d'un kubelet.
- #link https://kubernetes.io/docs/reference/deprecation-policy/#deprecating-parts-of-the-api — Kubernetes Deprecation Policy, section « Deprecating parts of the API » : la règle 4a, une API stable n'est pas retirée au sein d'une version majeure, une API beta est dépréciée puis retirée par paliers de neuf mois ou trois versions.
- #link https://kubernetes.io/docs/reference/deprecation-policy/#rest-resources-aka-api-objects — Kubernetes Deprecation Policy, section « REST resources (aka API objects) » : l'appel d'une API dépréciée renvoie un avertissement et met à 1 la métrique `apiserver_requested_deprecated_apis`, dont le label `removed_release` porte la version de retrait.
- #link https://kubernetes.io/docs/tasks/administer-cluster/cluster-upgrade/ — Upgrade A Cluster : les étapes d'une mise à jour, control plane puis nœuds puis clients, et la réécriture des objets stockés.
- #link https://kubernetes.io/docs/concepts/cluster-administration/compatibility-version/ — Compatibility Version For Kubernetes Control Plane Components : l'option `--emulated-version`, introduite en v1.32.
