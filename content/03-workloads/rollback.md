---
id: wl-rollback
titre: "Comment reviens-tu à la version précédente d'un Deployment, et où sont stockées les révisions ?"
niveau: 2
tags: [deployment, rollback, replicaset]
verifie: cluster
---

## Ce que l'intervieweur cherche

Tout le monde connaît `kubectl rollout undo`. Le jury veut savoir si tu comprends ce que
la commande fait, pour juger si tu sauras dire quand elle ne suffira pas. La réponse qui
inquiète imagine un historique caché quelque part, ou croit que le retour arrière restaure
tout l'objet.

## Réponse en 30 secondes

`kubectl rollout undo deployment/web` ramène le Deployment à sa révision précédente, et
`--to-revision` à une révision choisie. Il n'existe pas d'historique à part : chaque
révision est un ancien ReplicaSet, conservé à zéro réplica avec son modèle de Pod intact.
Revenir en arrière consiste à recopier ce modèle dans le Deployment, ce qui déclenche un
rolling update ordinaire vers l'ancien ReplicaSet. Seul le modèle de Pod est restauré : le
nombre de réplicas et la stratégie ne bougent pas. `revisionHistoryLimit` fixe combien
d'anciens ReplicaSets sont gardés, dix par défaut, et à zéro il n'y a plus de retour
possible. Si le déploiement vient de Git, le vrai retour arrière est un revert du commit,
sinon la prochaine synchronisation réapplique la version fautive.

## Comprendre

Dans le laboratoire, le Deployment `web` a connu trois versions de son modèle de Pod. Un
ReplicaSet est l'objet que le Deployment crée pour chaque version de son modèle de Pod, et
qui maintient le nombre voulu de Pods de cette version. La commande `kubectl get rs`
montre alors trois ReplicaSets : `web-5cddf5ffc9` avec trois
réplicas, et deux autres à zéro. Chacun porte une annotation
`deployment.kubernetes.io/revision`, de valeur 1, 2 et 3. Cette annotation est tout
l'historique. La commande `kubectl rollout history` ne lit rien d'autre : elle liste les
ReplicaSets du Deployment et affiche leur numéro.

```diagram
type: blocks
caption: Après un rollout undo depuis la révision 3, l'ancien ReplicaSet de la révision 2 remonte à trois réplicas et reçoit le numéro 4. Aucun ReplicaSet n'est créé.
nodes:
  - {id: dep, label: Deployment web, sub: "révision 4", at: [1, 2]}
  - {id: r1, label: web-65fdcb68bd, sub: "révision 1, 0 réplica", at: [3, 1], style: muted}
  - {id: r2, label: web-6876b4bb76, sub: "révision 2 puis 4, 3 réplicas", at: [3, 2], style: accent}
  - {id: r3, label: web-5cddf5ffc9, sub: "révision 3, 0 réplica", at: [3, 3], style: muted}
edges:
  - "dep --> r1"
  - "dep => r2: modèle recopié"
  - "dep --> r3: réduit à 0"
```

Un ancien ReplicaSet à zéro réplica ne fait tourner aucun Pod et n'occupe qu'un peu de
place dans etcd, la base de données où le cluster garde ses objets, mais il contient le modèle de Pod complet de sa version : image,
variables, volumes, sondes. Quand tu demandes un retour arrière, `kubectl` lit le modèle du ReplicaSet visé et
l'écrit dans `spec.template` du Deployment. Le contrôleur constate alors que le modèle
voulu correspond à un ReplicaSet qu'il possède déjà. Il ne crée rien : il agrandit ce
ReplicaSet et réduit l'actuel, avec les mêmes bornes `maxSurge` et `maxUnavailable` qu'une
mise à jour normale, c'est-à-dire le nombre de Pods en plus et en moins tolérés pendant la
bascule. Un retour arrière est donc un rollout comme un autre, soumis aux
mêmes sondes et à la même durée.

Le ReplicaSet réutilisé reçoit un nouveau numéro, le plus grand plus un. Dans l'exemple,
la révision 2 devient la révision 4, et le numéro 2 disparaît de l'historique. Les
numéros ne décrivent donc pas des versions, ils décrivent l'ordre des passages. C'est la
raison pour laquelle deux `rollout undo` de suite te ramènent au point de départ : le
second annule le premier.

Deux limites comptent en production. La première : seul `spec.template` est restauré. Si
la mise en production fautive avait aussi changé le nombre de réplicas, un ConfigMap ou
un schéma de base, le retour arrière n'y touche pas. Un ConfigMap modifié en place reste
modifié, et l'ancien code redémarre avec la nouvelle configuration. La seconde : la
profondeur de l'historique est bornée par `spec.revisionHistoryLimit`. Le contrôleur
supprime les ReplicaSets les plus anciens au-delà de cette limite, et une révision
supprimée ne peut plus être restaurée.

La colonne `CHANGE-CAUSE` de l'historique vient de l'annotation
`kubernetes.io/change-cause` du Deployment, recopiée sur le ReplicaSet de chaque révision.
L'ancienne option `--record`, qui la remplissait automatiquement, est dépréciée : on pose
l'annotation soi-même ou on laisse l'outil de déploiement le faire.

## Vérifie-le toi-même

Crée un Deployment et fais-le passer par trois versions, en notant la raison de chacune.

```bash
kubectl create namespace demo-wl
kubectl -n demo-wl create deployment web --replicas=3 \
  --image=registry.k8s.io/e2e-test-images/agnhost:2.53 -- /agnhost netexec --http-port=8080
kubectl -n demo-wl annotate deployment web kubernetes.io/change-cause='v1 : premiere mise en ligne'
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl set env deployment/web VERSION=2
kubectl -n demo-wl annotate deployment web --overwrite kubernetes.io/change-cause='v2 : nouveau moteur de recherche'
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl set env deployment/web VERSION=3
kubectl -n demo-wl annotate deployment web --overwrite kubernetes.io/change-cause='v3 : correctif du panier'
kubectl -n demo-wl rollout status deployment/web
```

- `-n demo-wl` : le namespace de l'essai.
- `--replicas=3` : trois Pods.
- `--image=...` : l'image agnhost ; `--` introduit la commande du conteneur, un serveur
  HTTP sur le port donné par `--http-port=8080`.
- `annotate ... kubernetes.io/change-cause='...'` : écrit la raison du changement, que
  l'historique affichera.
- `--overwrite` : autorise le remplacement d'une annotation qui existe déjà.
- `set env ... VERSION=2` : change une variable d'environnement du modèle de Pod, ce qui
  crée une nouvelle révision.

```bash
kubectl -n demo-wl rollout history deployment/web
kubectl -n demo-wl get rs \
  -o 'custom-columns=NAME:.metadata.name,REVISION:.metadata.annotations.deployment\.kubernetes\.io/revision,REPLICAS:.spec.replicas,VERSION:.spec.template.spec.containers[0].env[0].value'
```

- `rollout history` : liste les révisions connues du Deployment.
- `-o 'custom-columns=...'` : affiche pour chaque ReplicaSet son nom, son annotation de
  révision, son nombre de réplicas et la variable `VERSION` de son modèle ; les barres
  obliques inverses protègent les points du nom de l'annotation.

```console
deployment.apps/web 
REVISION  CHANGE-CAUSE
1         v1 : premiere mise en ligne
2         v2 : nouveau moteur de recherche
3         v3 : correctif du panier

NAME             REVISION   REPLICAS   VERSION
web-5cddf5ffc9   3          3          3
web-65fdcb68bd   1          0          <none>
web-6876b4bb76   2          0          2
```

Les deux sorties disent la même chose, et la seconde montre où l'information réside.
Reviens maintenant d'une version en arrière. Avant de relancer les deux commandes
précédentes, prédis les numéros de révision que tu vas lire.

```bash
kubectl -n demo-wl rollout undo deployment/web
kubectl -n demo-wl rollout status deployment/web
```

- `rollout undo` : sans autre précision, revient à la révision qui précède l'actuelle.

```console
deployment.apps/web 
REVISION  CHANGE-CAUSE
1         v1 : premiere mise en ligne
3         v3 : correctif du panier
4         v2 : nouveau moteur de recherche

NAME             REVISION   REPLICAS   VERSION
web-5cddf5ffc9   3          0          3
web-65fdcb68bd   1          0          <none>
web-6876b4bb76   4          3          2
```

Il y a toujours trois ReplicaSets, avec les mêmes noms. `web-6876b4bb76` est remonté à
trois réplicas et son numéro est passé de 2 à 4. Vise maintenant une révision précise,
puis réduis l'historique à un seul ancien ReplicaSet.

```bash
kubectl -n demo-wl rollout undo deployment/web --to-revision=1
kubectl -n demo-wl rollout status deployment/web
kubectl -n demo-wl patch deployment web --type=merge -p '{"spec":{"revisionHistoryLimit":1}}'
kubectl -n demo-wl rollout history deployment/web
```

- `--to-revision=1` : la révision à restaurer, telle que l'historique l'affiche.
- `--type=merge` : le correctif est un fragment JSON fusionné avec l'objet.
- `-p '...'` : le correctif, qui limite l'historique à un ancien ReplicaSet.

```console
deployment.apps/web 
REVISION  CHANGE-CAUSE
4         v2 : nouveau moteur de recherche
5         v1 : premiere mise en ligne
```

La révision 1 est devenue la révision 5, et le ReplicaSet de la révision 3 a été supprimé
dès que la limite a été abaissée. Essaie d'y revenir, puis nettoie.

```bash
kubectl -n demo-wl rollout undo deployment/web --to-revision=3
kubectl delete namespace demo-wl
```

```console
error: unable to find specified revision 3 in history
```

## Idée reçue

« `rollout undo` remet le Deployment dans l'état où il était. » Il ne remet que le modèle
de Pod. Le nombre de réplicas, la stratégie de mise à jour et tout ce qui vit hors du
Deployment restent tels quels : ConfigMap, Secret, Service, migration de base déjà jouée.
Un retour arrière fiable suppose donc des versions qui portent leur configuration avec
elles, par exemple un ConfigMap au nom suffixé par version, et des migrations de schéma
compatibles avec la version précédente du code.

## Relances probables

- **Que se passe-t-il si tu lances `rollout undo` pendant un rollout bloqué ?** C'est le
  cas d'usage principal. Le contrôleur abandonne le ReplicaSet en cours, le réduit à zéro
  et remonte le précédent. Le diagnostic qui précède cette décision est dans
  [[wl-rollout-bloque]].
- **Pourquoi `revisionHistoryLimit: 0` est-il une mauvaise idée ?** Parce que tous les
  anciens ReplicaSets sont supprimés à la fin de chaque rollout, donc `rollout undo` n'a
  plus rien à restaurer. On descend plutôt à deux ou trois pour alléger `kubectl get rs`.
- **Le retour arrière existe-t-il pour un StatefulSet ou un DaemonSet ?** Oui, avec la même
  commande. Leur historique n'est pas dans des ReplicaSets mais dans des objets
  ControllerRevision, que montre [[wl-statefulset-avance]].
- **Comment le contrôleur sait-il qu'il doit réutiliser un ancien ReplicaSet ?** Il compare
  le modèle de Pod voulu à celui de chaque ReplicaSet qu'il possède, comme l'explique
  [[wl-pod-template-hash]].
- **Et si le déploiement vient de Git ?** Le retour arrière se fait par un `git revert` du
  commit fautif, que l'outil GitOps applique comme tout autre changement. Un `rollout undo`
  serait écrasé à la synchronisation suivante, puisque Git décrit toujours la mauvaise
  version ; le principe est posé dans [[gitops-principes]].

## Sources

- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#rolling-back-a-deployment — Deployments, section « Rolling Back a Deployment » : une révision est créée seulement quand le modèle de Pod change, et un retour arrière ne restaure que le modèle de Pod.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#checking-rollout-history-of-a-deployment — Deployments, section « Checking Rollout History of a Deployment » : la colonne `CHANGE-CAUSE` vient de l'annotation `kubernetes.io/change-cause`, et l'option `--record` est dépréciée.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#revision-history-limit — Deployments, section « Revision History Limit » : l'historique est stocké dans les ReplicaSets, dix sont gardés par défaut, et zéro interdit tout retour arrière.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#clean-up-policy — Deployments, section « Clean up Policy » : les anciens ReplicaSets au-delà de la limite sont supprimés en arrière-plan.
- #link https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#revision-history — StatefulSets, section « Revision history » : l'historique d'un StatefulSet est tenu dans des objets ControllerRevision.
