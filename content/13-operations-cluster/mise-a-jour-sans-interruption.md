---
id: ops-mise-a-jour-sans-interruption
titre: "Comment mets-tu à jour un cluster de production sans interruption, et comment traites-tu les API dépréciées ?"
niveau: 4
tags: [mise-a-jour, deprecation, drain, storage-version]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre une méthode, pas une commande : ce qui se prépare avant, ce qui
protège les applications pendant, ce qui reste à faire après. La réponse qui l'inquiète
ne parle que du control plane, et découvre les API retirées le jour où les déploiements
échouent.

## Réponse en 30 secondes

Avant, je cherche les API dépréciées encore appelées : l'API server compte ces appels
dans la métrique `apiserver_requested_deprecated_apis`, les marque dans le journal
d'audit et renvoie un avertissement au client. Je migre les manifestes et les charts
avant la version qui retire ces API, et je sauvegarde etcd. Pendant, je mets à jour les
nœuds du control plane un par un derrière le load balancer, puis les workers un par un
avec `kubectl drain`, qui respecte les PodDisruptionBudgets. Les applications survivent
si elles ont plusieurs réplicas, une readiness probe et un budget. Après, si une
ressource a changé de version de stockage, je réécris ses objets avec une
StorageVersionMigration.

## Comprendre

Sur le laboratoire, la métrique `apiserver_requested_deprecated_apis` vaut 1 pour la
ressource `endpoints` de la version `v1`, avec une étiquette `removed_release` vide. Un
`kubectl get endpoints` affiche aussitôt `Warning: v1 Endpoints is deprecated in v1.33+;
use discovery.k8s.io/v1 EndpointSlice`. Quelqu'un, sur ce cluster, appelle donc une API
dépréciée. L'étiquette vide dit qu'aucune version de retrait n'est fixée, parce que la
politique de dépréciation interdit de retirer une API stable dans une même version
majeure.

```diagram
type: blocks
caption: Une mise à jour sans interruption avance une couche à la fois, et chaque couche garde assez de capacité pendant qu'une partie est remplacée.
nodes:
  - {id: prep, label: préparation, sub: "API dépréciées, sauvegarde", at: [1, 1], style: ext}
  - {id: cp, label: control plane, sub: "un nœud à la fois", at: [2, 1]}
  - {id: w, label: workers, sub: "drain, un à la fois", at: [3, 1], style: accent}
  - {id: svm, label: après, sub: "StorageVersionMigration", at: [4, 1], style: muted}
  - {id: lb, label: load balancer, sub: "retire le nœud en cours", at: [2, 2]}
  - {id: pdb, label: PodDisruptionBudget, sub: "limite les évictions", at: [3, 2]}
edges:
  - prep -> cp
  - cp -> w
  - w -> svm
  - lb -- cp
  - pdb -- w
```

La préparation commence par les API. Un appel à une API dépréciée produit trois traces :
un en-tête `Warning` dans la réponse, que `kubectl` affiche, une annotation
`k8s.io/deprecated` dans l'événement d'audit, et la métrique ci-dessus, dont l'étiquette
`removed_release` donne la version de retrait. Une requête Prometheus sur cette métrique
liste tout ce qui casserait à la version suivante. Les API en beta, elles, ont une durée
de vie bornée par la politique ; le guide des migrations liste, version par version, ce
qui est retiré et par quoi le remplacer. La sauvegarde d'etcd vient ensuite, parce qu'une
mise à jour mineure ne se défait pas en revenant à l'ancienne image.

Pendant la mise à jour, chaque couche garde de la capacité. Les nœuds du control plane
passent un par un ; le load balancer cesse d'envoyer des requêtes à celui qui redémarre.
Pour les workers, `kubectl drain` marque le nœud non programmable puis évince ses Pods par
l'API d'éviction, qui refuse une éviction quand elle ferait passer une application sous
son PodDisruptionBudget. Le drain attend alors, au lieu de couper le service. Le kubelet
d'une version mineure ne se met pas à jour en place : la documentation demande de vider
le nœud d'abord.

Après la mise à jour, une donnée reste en retard : etcd. Chaque objet y est écrit dans une
version de stockage, et il n'est réécrit dans la nouvelle que lorsqu'il est modifié. Le
jour où l'ancienne version n'est plus lisible, ces objets dormants posent problème. Une
**StorageVersionMigration** demande au controller manager de réécrire tous les objets
d'une ressource, sans les modifier. Sur le laboratoire en v1.37.0, sans aucune option
ajoutée, l'API `storagemigration.k8s.io/v1` est servie et le feature gate
`StorageVersionMigrator` est activé. Le code source de la v1.37.0 le déclare stable et
actif par défaut à partir de la 1.37 ; la fiche du feature gate sur le site, qui
s'arrête à l'étape beta désactivée, n'a pas encore suivi. Le même besoin se pose quand
une CRD change de version de stockage.

## Vérifie-le toi-même

Toutes les commandes sont en lecture seule. Commence par la métrique des API dépréciées.

```bash
kubectl get --raw /metrics | grep -E "^apiserver_requested_deprecated_apis" | head
```

- `--raw /metrics` : lit les métriques Prometheus exposées par l'API server.
- `grep -E "^apiserver_requested_deprecated_apis"` : ne garde que les lignes de cette
  métrique.
- `head` : limite l'affichage aux dix premières lignes.

```console
apiserver_requested_deprecated_apis{group="",removed_release="",resource="endpoints",subresource="",version="v1"} 1
```

Le groupe vide désigne le groupe historique `v1`. Sur ton laboratoire, la ligne peut
manquer si personne n'a encore appelé cette API depuis le démarrage de l'API server.
Regarde maintenant si l'API de migration est servie.

```bash
kubectl api-resources --api-group=storagemigration.k8s.io
```

- `--api-group=storagemigration.k8s.io` : ne liste que les ressources de ce groupe.

```console
NAME                       SHORTNAMES   APIVERSION                   NAMESPACED   KIND
storageversionmigrations                storagemigration.k8s.io/v1   false        StorageVersionMigration
```

Elle est servie en `v1`, à l'échelle du cluster. Confirme l'état du feature gate dans
les métriques de l'API server.

```bash
kubectl get --raw /metrics | grep 'kubernetes_feature_enabled{name="StorageVersionMigrator"'
```

- `grep '…'` : ne garde que la ligne de ce feature gate ; les guillemets simples
  protègent les accolades et les guillemets doubles du shell.

```console
kubernetes_feature_enabled{name="StorageVersionMigrator",stage=""} 1
```

La valeur `1` dit que le feature gate est activé. L'étiquette `stage` reprend l'étape
déclarée dans le code : `ALPHA`, `BETA`, ou une chaîne vide pour une fonctionnalité
stable. Appelle enfin toi-même l'API dépréciée et prédis ce que `kubectl` affiche en
plus du résultat.

```bash
kubectl -n default get endpoints kubernetes
```

- `-n default` : le namespace du Service `kubernetes`, qui désigne l'API server.

```console
Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice
NAME         ENDPOINTS         AGE
kubernetes   172.20.0.2:6443   145m
```

L'avertissement vient de l'en-tête `Warning` de la réponse. Un outil de déploiement le
voit passer à chaque appel ; une CI peut le transformer en échec.

## Idée reçue

« Si mes manifestes passent `kubectl apply` aujourd'hui, ils passeront après la mise à
jour. » Ils passent tant que l'API qu'ils nomment est servie. Le jour où la version
cible la retire, `apply` échoue sur `no matches for kind`, souvent dans un chart tiers
qu'on n'a pas relu. Les avertissements et la métrique donnent des mois d'avance, à
condition de les regarder.

## Relances probables

- **Le drain reste bloqué sur un nœud : pourquoi ?** Parce qu'un PodDisruptionBudget
  interdit l'éviction, souvent avec une seule réplique et `minAvailable: 1`. Le budget
  fait son travail ; il faut ajouter une réplique ou accepter la coupure en connaissance
  de cause, plutôt que de forcer.
- **Faut-il sauter des versions pour rattraper un retard ?** Non. L'API server ne saute
  pas de version mineure, donc on enchaîne les mises à jour une à une, avec l'ordre décrit
  dans [[ops-mise-a-jour-version-skew]].
- **Comment changer la version de stockage d'une CRD sans perdre d'objets ?** En servant
  les deux versions, en basculant `storage`, puis en migrant les objets avant de retirer
  l'ancienne version de `storedVersions`. C'est le sujet de [[ext-crd-versions]].
- **Où retrouver qui appelle l'API dépréciée ?** Dans le journal d'audit, qui porte
  l'annotation `k8s.io/deprecated` et le nom de l'utilisateur. La configuration de ce
  journal est dans [[acc-audit]].

## Ce qui distingue une réponse senior

Un senior traite la mise à jour comme une routine trimestrielle, parce qu'un cluster mis
à jour souvent garde des certificats frais et des écarts courts. Il répète la mise à jour
sur un cluster de préproduction de même version, avec les mêmes charts et opérateurs, et
il alerte sur `apiserver_requested_deprecated_apis` avec une étiquette `removed_release`
non vide. Il sait qu'un PodDisruptionBudget mal réglé bloque un drain, et le vérifie avant
la fenêtre de maintenance.

## Sources

- #link https://kubernetes.io/docs/reference/deprecation-policy/#rest-resources-aka-api-objects — Kubernetes Deprecation Policy, section « REST resources (aka API objects) » : l'en-tête `Warning`, l'annotation d'audit `k8s.io/deprecated` et la métrique `apiserver_requested_deprecated_apis` avec son étiquette `removed_release`.
- #link https://kubernetes.io/docs/reference/deprecation-policy/ — même page, règle 4a : une API stable peut être dépréciée mais pas retirée dans une même version majeure ; la durée de vie bornée des API beta.
- #link https://kubernetes.io/docs/reference/using-api/deprecation-guide/ — Deprecated API Migration Guide : les API retirées par version et leur remplaçant.
- #link https://kubernetes.io/docs/tasks/administer-cluster/safely-drain-node/ — Safely Drain a Node : `kubectl drain` et l'API d'éviction qui respecte les PodDisruptionBudgets.
- #link https://kubernetes.io/docs/tasks/administer-cluster/kubeadm/kubeadm-upgrade/ — Upgrading kubeadm clusters : le control plane nœud par nœud, puis le drain de chaque nœud avant la mise à jour de son kubelet.
- #link https://kubernetes.io/releases/version-skew-policy/#kubelet-1 — Version Skew Policy, section « kubelet » de l'ordre de mise à jour : vider un nœud avant de changer la version mineure de son kubelet.
- #link https://kubernetes.io/docs/tasks/manage-kubernetes-objects/storage-version-migration/ — Migrate Kubernetes Objects Using Storage Version Migration : la StorageVersionMigration, et l'API `storagemigration.k8s.io/v1` annoncée activée par défaut.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/pkg/features/kube_features.go — Code source v1.37.0, `kube_features.go` : `StorageVersionMigrator` passe en `GA`, activé par défaut, à la version 1.37.
- #link https://github.com/kubernetes/kubernetes/blob/v1.37.0/staging/src/k8s.io/component-base/featuregate/feature_gate.go — Code source v1.37.0, `feature_gate.go` : l'étape `GA` vaut la chaîne vide, et c'est elle que la métrique `kubernetes_feature_enabled` reçoit dans son étiquette `stage`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/configure-feature-gates/#check-via-metrics-endpoint — Configure Feature Gates, section « Check via metrics endpoint » : la métrique `kubernetes_feature_enabled` vaut 1 pour un feature gate activé.
