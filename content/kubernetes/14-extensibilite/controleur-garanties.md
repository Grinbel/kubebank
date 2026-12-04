---
id: ext-controleur-garanties
titre: "Ton contrôleur lit un cache en retard et tourne en plusieurs réplicas : qu'est-ce qui l'empêche de corrompre l'état ?"
niveau: 5
tags: [controleur, concurrence, leader-election, coherence]
verifie: cluster
---

## Ce que l'intervieweur cherche

C'est la question qui distingue celui qui a écrit un contrôleur de celui qui en a opéré
un en production. Le jury veut entendre que le contrôleur travaille sur une vue périmée,
qu'il n'est jamais seul à écrire, et que la leader election ne garantit pas l'exclusivité.
La réponse qui l'inquiète dit « on active la leader election, donc un seul réplica
écrit ».

## Réponse en 30 secondes

Trois mécanismes se complètent, et aucun ne suffit seul. Le cache de l'informer est
cohérent à terme : je suppose toujours que ma lecture a du retard. La concurrence
optimiste rattrape l'erreur : chaque objet porte une `resourceVersion`, et une mise à jour
faite à partir d'une version périmée est refusée par un code 409, après quoi je relis et
je recommence. Pour les créations, un nom déterministe joue le même rôle : rejouer la
création échoue en `AlreadyExists` au lieu de produire un doublon. La leader election, par
un objet Lease, évite que plusieurs réplicas fassent le même travail, mais elle ne
garantit pas qu'un ancien leader s'est arrêté. La correction vient donc de la
réconciliation idempotente et des préconditions ; la leader election n'apporte que
l'efficacité.

## Comprendre

Sur le laboratoire, tu enregistres une copie d'un ConfigMap `compteur`, qui porte la
`resourceVersion` 44138. Un autre écrivain le modifie entre-temps. Tu changes une valeur
dans ta copie et tu la renvoies : l'API server répond `Conflict` avec le message
`the object has been modified`. Ta copie n'était plus la vérité, et le serveur a refusé d'écraser une écriture
que tu n'avais pas vue. Un contrôleur vit cette situation en permanence, pour trois
raisons.

```diagram
type: sequence
caption: Deux écrivains partent de la même version. Le premier qui écrit fait avancer resourceVersion, et le second est refusé au lieu d'écraser en silence.
actors: [contrôleur A, kube-apiserver, contrôleur B]
steps:
  - "contrôleur A -> kube-apiserver: GET compteur"
  - "kube-apiserver --> contrôleur A: valeur 0, version 44138"
  - "contrôleur B -> kube-apiserver: GET compteur"
  - "kube-apiserver --> contrôleur B: valeur 0, version 44138"
  - "contrôleur B -> kube-apiserver: écrit valeur 1"
  - "note kube-apiserver: la version n'est plus 44138"
  - "contrôleur A => kube-apiserver: PUT valeur 2, version 44138"
  - "kube-apiserver --> contrôleur A: 409 Conflict"
  - "contrôleur A -> kube-apiserver: relit, puis réécrit"
```

La première raison est le cache. Un contrôleur lit dans la copie locale tenue par son
informer, le composant de la bibliothèque client qui surveille l'API et garde les objets en
mémoire. Cette copie suit l'API avec un léger retard. Le cas le plus piégeux est sa propre
écriture : juste après avoir créé un objet, le contrôleur peut être rappelé alors que son
cache ne contient pas encore cet objet. S'il raisonne sur ce qu'il voit, il le crée une
seconde fois.

La deuxième raison est qu'il n'est pas seul. Des utilisateurs, d'autres contrôleurs et
l'API server écrivent les mêmes objets. Kubernetes ne pose pas de verrou : il utilise la
concurrence optimiste. Chaque objet porte une `resourceVersion`, que le serveur change à
chaque modification. Une mise à jour complète, un PUT, renvoie la version lue. Si elle ne
correspond plus à la version courante, le serveur répond 409 et n'écrit rien. La bonne
réaction est de relire l'objet et de refaire le calcul, jamais de réessayer le même corps.
Dans un contrôleur, cela revient à rendre une erreur : la clé retourne dans la file et la
réconciliation repart d'une lecture fraîche. Un patch, lui, ne porte en général pas cette
précondition : il convient quand le changement ne dépend pas de l'état lu.

Pour les créations, la précondition est le nom. Deux créations du même nom dans le même
namespace ne peuvent pas réussir toutes les deux. Un contrôleur qui nomme ses objets de
façon déterministe, à partir du nom du parent, transforme donc une création rejouée en
erreur `AlreadyExists` inoffensive. Avec `generateName`, chaque appel réussit et le
doublon passe.

La troisième raison est la haute disponibilité. On déploie un contrôleur en plusieurs
réplicas, et on ne veut pas que tous réconcilient les mêmes objets. La leader election
résout cela avec un objet Lease : le réplica qui y inscrit son identité travaille, et il
renouvelle le bail à intervalle court. Les autres attendent. Si le bail n'est plus
renouvelé pendant sa durée, 15 secondes par défaut pour les composants du control plane,
un autre réplica le prend.

Ce mécanisme a une limite que la bibliothèque client-go écrit en toutes lettres : il ne
garantit pas qu'un seul client agit en leader. Un leader figé par une pause du processus
ou coupé du réseau ne sait pas tout de suite qu'il a perdu le bail. Pendant ce court
instant, deux réplicas peuvent écrire. Rien de grave n'arrive si le contrôleur respecte
les deux règles précédentes, puisque les écritures de l'ancien leader portent des
versions périmées ou des noms déjà pris. La leader election évite le travail en double ;
ce sont les préconditions qui protègent l'état.

## Vérifie-le toi-même

Crée un ConfigMap dans `demo-ext`, que tu crées avec `kubectl create namespace demo-ext`
s'il n'existe pas, et garde une copie de l'objet tel que le serveur le renvoie.

```bash
kubectl -n demo-ext create configmap compteur --from-literal=valeur=0
kubectl -n demo-ext get configmap compteur -o yaml > copie.yaml
grep resourceVersion copie.yaml
```

- `-n demo-ext` : le namespace de travail.
- `--from-literal=valeur=0` : crée l'entrée `valeur` depuis la ligne de commande.
- `-o yaml` : écrit l'objet complet, `resourceVersion` comprise, dans `copie.yaml`.

```console
configmap/compteur created
  resourceVersion: "44138"
```

Un autre écrivain modifie maintenant l'objet. Modifie ensuite ta copie et renvoie-la.
Prédis la réponse.

```bash
kubectl -n demo-ext patch configmap compteur --type=merge -p '{"data":{"valeur":"1"}}'
sed -i 's/valeur: "0"/valeur: "2"/' copie.yaml
kubectl replace -f copie.yaml
```

- `--type=merge` : envoie un JSON merge patch ; `-p` en donne le contenu.
- `-i` : `sed` modifie le fichier sur place.
- `-f copie.yaml` : `kubectl replace` envoie un PUT avec l'objet du fichier, version comprise.

```console
configmap/compteur patched
Error from server (Conflict): error when replacing "copie.yaml": Operation cannot be fulfilled on configmaps "compteur": the object has been modified; please apply your changes to the latest version and try again
```

Le patch, sans précondition, est passé. Le remplacement, fondé sur la version 44138, est
refusé. Fais ce que fait un contrôleur : relis, recalcule, réécris.

```bash
kubectl -n demo-ext get configmap compteur -o yaml > copie.yaml
sed -i 's/valeur: "1"/valeur: "2"/' copie.yaml
kubectl replace -f copie.yaml
kubectl -n demo-ext get configmap compteur -o jsonpath='{.data.valeur}  rv={.metadata.resourceVersion}{"\n"}'
```

- `-o jsonpath='...'` : affiche la valeur et la `resourceVersion` courantes.

```console
configmap/compteur replaced
2  rv=44141
```

Passe aux créations. Joue deux fois la même création, d'abord avec un nom généré, puis
avec un nom déterministe.

```bash
cat > enfant-aleatoire.yaml <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  generateName: enfant-
  labels:
    parent: vitrine
EOF
kubectl -n demo-ext create -f enfant-aleatoire.yaml
kubectl -n demo-ext create -f enfant-aleatoire.yaml
kubectl -n demo-ext create configmap enfant-de-vitrine
kubectl -n demo-ext create configmap enfant-de-vitrine
```

```console
configmap/enfant-r6dbf created
configmap/enfant-742lp created
configmap/enfant-de-vitrine created
error: failed to create configmap: configmaps "enfant-de-vitrine" already exists
```

Avec `generateName`, la création rejouée a produit un doublon. Avec un nom déterministe,
l'API server l'a refusée. Regarde enfin la leader election du control plane, en lecture
seule.

```bash
kubectl -n kube-system get leases
kubectl -n kube-system get lease kube-controller-manager -o jsonpath='{.spec}{"\n"}'
```

- `-n kube-system` : le namespace où les composants du control plane tiennent leurs baux.
- `-o jsonpath='{.spec}{"\n"}'` : affiche le contenu du bail.

```console
NAME                                   HOLDER                                                                      AGE
apiserver-cvmg2rq25rebscis3rw4sdt4la   apiserver-cvmg2rq25rebscis3rw4sdt4la_3a69aa76-059f-4404-84d9-5faf5dcc075d   51m
kube-controller-manager                kubebank-control-plane_28db7718-b445-4149-bdd0-4c13df0a3bf1                 82m
kube-scheduler                         kubebank-control-plane_2edcf138-8efd-427b-8d49-d68207694f70                 82m
{"acquireTime":"2026-11-27T21:02:20.140820Z","holderIdentity":"kubebank-control-plane_28db7718-b445-4149-bdd0-4c13df0a3bf1","leaseDurationSeconds":15,"leaseTransitions":1,"renewTime":"2026-11-27T21:53:13.822785Z"}
```

Le bail nomme son détenteur, sa durée de 15 secondes et la date du dernier
renouvellement. Relance la seconde commande : `renewTime` avance de quelques secondes à
chaque fois. Le compteur `leaseTransitions` dit combien de fois le bail a changé de main.
Supprime les objets créés.

```bash
kubectl -n demo-ext delete configmap compteur enfant-de-vitrine
kubectl -n demo-ext delete configmaps -l parent=vitrine
rm copie.yaml enfant-aleatoire.yaml
```

- `-l parent=vitrine` : désigne les ConfigMaps par leur label.

La dernière ligne efface les deux fichiers écrits dans ton dossier courant.

## Idée reçue

« Avec la leader election, un seul réplica écrit à la fois. » C'est vrai presque tout le
temps, et faux au pire moment. La documentation de la bibliothèque le dit sans détour :
l'implémentation ne garantit pas qu'un seul client agit en leader. Un contrôleur dont la
correction dépend de cette exclusivité corrompra son état le jour d'une pause de
processus ou d'une coupure réseau. La leader election est une optimisation, pas un verrou.

## Relances probables

- **Pourquoi pas un verrou plutôt que des conflits ?** Parce qu'un verrou suppose que son
  détenteur le relâche, et qu'un client peut disparaître. La concurrence optimiste ne
  bloque personne : le perdant d'une course recommence à partir de l'état réel.
- **Comment éviter les conflits entre le contrôleur et l'utilisateur ?** En séparant ce
  que chacun écrit. L'utilisateur écrit `spec`, le contrôleur écrit `status` par sa
  sous-ressource, et le Server-Side Apply répartit la propriété champ par champ. Voir
  [[ext-crd-schema]] et [[ext-ssa]].
- **Comment un lecteur sait-il que le `status` est à jour ?** Par `observedGeneration` : le
  contrôleur y recopie la `metadata.generation` qu'il a traitée. Si elle est inférieure à
  la génération courante, le `status` décrit une demande plus ancienne.
- **Que règles-tu sur la leader election ?** La durée du bail, le délai de renouvellement
  et la période de nouvel essai, 15, 10 et 2 secondes par défaut pour
  kube-controller-manager. Un bail court raccourcit la bascule et rend le contrôleur plus
  sensible à une API lente. Le reste de l'architecture est décrit dans [[ext-controleur]].

## Ce qui distingue une réponse senior

Une réponse senior raisonne par scénario de panne. Elle prend le cas d'un leader figé
pendant vingt secondes, qui reprend son exécution au milieu d'une réconciliation. Elle
montre pourquoi rien ne casse : sa mise à jour porte une `resourceVersion` périmée et
reçoit un 409, sa création porte un nom déjà pris. Elle sait que les effets hors du
cluster n'ont pas cette protection, parce qu'un appel à l'API d'un fournisseur cloud ne
connaît pas la `resourceVersion`. Il lui faut sa propre idempotence, par exemple un
identifiant de requête dérivé de l'UID de l'objet. Elle traite aussi le 409 comme un
signal normal et non comme une erreur à alerter, et s'inquiète seulement de son taux : des
conflits fréquents révèlent deux écrivains sur les mêmes champs, donc un défaut de
conception. Elle règle enfin le bail en connaissance de cause, puisque la bibliothèque
recommande de surveiller le taux de changements de leader et d'allonger les durées tant
qu'il n'est pas stable.

## Sources

- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#concurrency-control-and-consistency — API Conventions, section « Concurrency Control and Consistency » : la `resourceVersion`, le code 409 sur une version périmée, et la consigne de relire puis de réappliquer le changement.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#resource-versions — Kubernetes API Concepts, section « Resource versions » : la `resourceVersion` identifie la version d'un objet côté serveur, et les lectures servies depuis un cache peuvent être en retard.
- #link https://kubernetes.io/docs/reference/using-api/api-concepts/#patch-and-apply — même page, section « Updates to existing resources » : un PUT porte la `resourceVersion` et peut recevoir `409 Conflict` ; un patch convient quand le changement ne dépend pas des données existantes.
- #link https://github.com/kubernetes-sigs/controller-runtime/blob/main/FAQ.md — controller-runtime, FAQ : face à un cache périmé, utiliser des noms déterministes pour que l'API server signale un objet déjà créé, et imposer tout l'état à chaque réconciliation.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/names/ — Object Names and IDs : un nom est unique pour un type dans un namespace ; `generateName` fait produire un suffixe par le serveur.
- #link https://kubernetes.io/docs/concepts/architecture/leases/#leader-election — Leases, section « Leader election » : les composants du control plane utilisent un Lease pour qu'une seule instance soit active.
- #link https://github.com/kubernetes/client-go/blob/master/tools/leaderelection/leaderelection.go — client-go, paquet `leaderelection` : « This implementation does not guarantee that only one client is acting as a leader (a.k.a. fencing) » ; conseil de surveiller le taux de transitions et d'ajuster les durées.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-controller-manager/ — kube-controller-manager : valeurs par défaut de `--leader-elect-lease-duration` (15s), `--leader-elect-renew-deadline` (10s) et `--leader-elect-retry-period` (2s).
- #link https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md#spec-and-status — API Conventions, section « Spec and Status » : `observedGeneration` est la génération la plus récente observée par le composant qui agit sur l'objet.
