---
id: ext-finalizers
titre: "À quoi sert un finalizer, et que fais-tu d'un objet bloqué en `Terminating` ?"
niveau: 3
tags: [finalizers, suppression, controleurs]
verifie: cluster
---

## Ce que l'intervieweur cherche

Tout le monde a déjà vu un namespace bloqué en `Terminating`. Le jury veut savoir si tu
comprends pourquoi, ou si tu as copié une commande qui vide `finalizers` trouvée sur un
forum. La réponse qui l'inquiète retire le finalizer d'abord et se demande ensuite ce
qu'il protégeait.

## Réponse en 30 secondes

Un finalizer est une clé inscrite dans `metadata.finalizers` d'un objet. Tant que cette
liste n'est pas vide, l'API server ne supprime pas l'objet : à la demande de suppression,
il pose seulement `metadata.deletionTimestamp` et garde l'objet visible. Le contrôleur qui
a posé la clé voit cette date, fait son nettoyage, par exemple supprimer un volume ou un
load balancer chez le fournisseur cloud, puis retire sa clé. Quand la liste est vide,
l'objet disparaît. Un objet bloqué en `Terminating` signifie donc qu'un contrôleur n'a pas
retiré sa clé : il est absent, en panne, ou son nettoyage échoue. Je cherche lequel et je
le répare. Retirer la clé à la main est le dernier recours, parce que cela abandonne ce
que le finalizer protégeait.

## Comprendre

Sur le laboratoire, un ConfigMap `verrou` porte dans ses métadonnées le finalizer
`ext.kubebank.example/nettoyage`. Tu lances `kubectl delete configmap verrou`. La commande
répond `deleted`, et pourtant `kubectl get configmap verrou` trouve toujours l'objet. Il
porte maintenant un champ `deletionTimestamp`, et il restera là aussi longtemps que la clé
figure dans la liste.

Un finalizer ne contient aucun code. C'est une chaîne de caractères qui sert de signal
entre l'API server et un contrôleur, c'est-à-dire un programme qui surveille des objets et
agit sur eux. L'API server applique une seule règle : un objet dont
la liste `finalizers` n'est pas vide n'est pas retiré d'etcd, on lui pose une date de
suppression. Tout le reste est le travail du contrôleur qui possède la clé.

```diagram
type: sequence
caption: La suppression se fait en deux temps. L'API server marque l'objet, le contrôleur nettoie puis retire sa clé, et c'est seulement alors que l'objet quitte etcd.
actors: [kubectl, kube-apiserver, contrôleur, ressource externe]
steps:
  - "kubectl -> kube-apiserver: DELETE objet"
  - "note kube-apiserver: pose deletionTimestamp, garde l'objet"
  - "kube-apiserver --> kubectl: répond tout de suite"
  - "kube-apiserver -> contrôleur: watch : deletionTimestamp posé"
  - "contrôleur => ressource externe: nettoie : volume, DNS, load balancer"
  - "contrôleur -> kube-apiserver: retire sa clé de finalizers"
  - "note kube-apiserver: liste vide : l'objet est supprimé"
```

Le mécanisme existe parce qu'une suppression dans l'API est instantanée, alors que le
nettoyage du monde réel ne l'est pas. Un contrôleur qui a créé un disque chez un
fournisseur cloud doit le détruire quand l'objet disparaît. Sans finalizer, l'objet
serait effacé avant que le contrôleur ait pu lire ce qu'il devait détruire, et le disque
resterait facturé. Le finalizer garde l'objet lisible pendant le nettoyage, c'est-à-dire à
l'étape 4 du schéma.

Kubernetes utilise lui-même ce mécanisme. Un PersistentVolumeClaim porte
`kubernetes.io/pvc-protection`, que le control plane ne retire pas tant qu'un Pod utilise
le volume. Un namespace porte le finalizer `kubernetes` dans `spec.finalizers` : il retient
le namespace le temps que tout son contenu soit purgé.

Une fois la date de suppression posée, deux règles s'appliquent. La suppression ne
s'annule pas : il est impossible de retirer `deletionTimestamp`. Et la liste ne peut plus
que rétrécir : l'API server refuse l'ajout d'un nouveau finalizer sur un objet en cours de
suppression.

Les blocages viennent en cascade. Supprimer un namespace demande de supprimer chaque objet
qu'il contient. Si un seul de ces objets garde un finalizer que personne ne retire, le
namespace reste `Terminating`. Un cas classique est celui d'un operator désinstallé
avant ses objets : le contrôleur est parti, ses clés sont restées. Le namespace le dit
lui-même dans ses conditions, qui nomment le finalizer en cause.

Le diagnostic suit donc toujours le même ordre : lire les conditions du namespace, trouver
l'objet et la clé, identifier le contrôleur propriétaire de cette clé, comprendre pourquoi
il n'agit pas. Retirer la clé à la main débloque la suppression, mais personne ne fera le
nettoyage qu'elle garantissait.

## Vérifie-le toi-même

Crée un namespace jetable et un ConfigMap protégé par un finalizer qu'aucun contrôleur ne
gère. C'est exactement la situation d'un operator désinstallé.

```bash
kubectl create namespace demo-ext-fin
kubectl apply -n demo-ext-fin -f - <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: verrou
  finalizers:
    - ext.kubebank.example/nettoyage
data:
  note: "un contrôleur doit nettoyer avant ma suppression"
EOF
```

- `-n demo-ext-fin` : le namespace de l'objet.
- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.

Supprime le ConfigMap, puis relis-le. Prédis ce que la deuxième commande affiche.

```bash
kubectl -n demo-ext-fin delete configmap verrou --wait=false
kubectl -n demo-ext-fin get configmap verrou \
  -o jsonpath='{.metadata.deletionTimestamp}{"  "}{.metadata.finalizers}{"\n"}'
```

- `--wait=false` : rend la main sans attendre la disparition de l'objet ; sans cette
  option, `kubectl delete` resterait bloqué ici.
- `-o jsonpath='...'` : n'affiche que la date de suppression et la liste des finalizers.

```console
configmap "verrou" deleted from demo-ext-fin namespace
2026-11-27T21:22:18Z  ["ext.kubebank.example/nettoyage"]
```

`kubectl` annonce `deleted` et l'objet existe encore, marqué. Essaie de forcer.

```bash
kubectl -n demo-ext-fin delete configmap verrou --force --grace-period=0 --wait=false
kubectl -n demo-ext-fin get configmap verrou
```

- `--force` : demande une suppression immédiate, sans attendre de confirmation.
- `--grace-period=0` : ramène à zéro le délai de grâce accordé à l'objet.

```console
Warning: Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.
configmap "verrou" force deleted from demo-ext-fin namespace
NAME     DATA   AGE
verrou   1      0s
```

`force deleted`, et l'objet est toujours là : ces options agissent sur le délai de grâce,
pas sur les finalizers. Supprime maintenant le namespace entier, puis regarde son état. Le
contrôleur de namespaces met quelques secondes à écrire ses conditions : si la dernière
commande n'affiche rien, attends une dizaine de secondes et relance-la.

```bash
kubectl delete namespace demo-ext-fin --wait=false
kubectl get namespace demo-ext-fin
kubectl get namespace demo-ext-fin \
  -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type}{": "}{.message}{"\n"}{end}'
```

- `-o jsonpath='{range ...}...{end}'` : parcourt les conditions du namespace dont le statut
  vaut `True` et affiche pour chacune son type et son message.

```console
namespace "demo-ext-fin" deleted
NAME           STATUS        AGE
demo-ext-fin   Terminating   15s
NamespaceContentRemaining: Some resources are remaining: configmaps. has 1 resource instances
NamespaceFinalizersRemaining: Some content in the namespace has finalizers remaining: ext.kubebank.example/nettoyage in 1 resource instances
```

Le namespace donne lui-même le type de ressource restant et le nom de la clé. Ici tu sais
que rien n'est à nettoyer derrière cette clé, donc tu peux la retirer. Laisse ensuite
quelques secondes au contrôleur de namespaces avant de redemander le namespace.

```bash
kubectl -n demo-ext-fin patch configmap verrou --type=merge -p '{"metadata":{"finalizers":null}}'
kubectl get namespace demo-ext-fin
```

- `--type=merge` : envoie un JSON merge patch, où la valeur `null` supprime le champ.
- `-p '...'` : le contenu du patch.

```console
configmap/verrou patched
Error from server (NotFound): namespaces "demo-ext-fin" not found
```

La liste vidée, l'API server a supprimé le ConfigMap, puis le contrôleur de namespaces a
terminé son travail : sur le laboratoire, le namespace disparaît deux secondes après le
patch.

## Idée reçue

« Un objet bloqué en `Terminating` se règle avec `--force --grace-period=0`. » Ces options
raccourcissent le délai de grâce d'un Pod, elles ne touchent pas aux finalizers :
l'expérience ci-dessus affiche `force deleted` et l'objet reste. La seule façon de
supprimer un objet qui porte un finalizer est que la liste se vide, par le contrôleur qui
en a la charge ou, en dernier recours, par toi.

## Relances probables

- **Quel risque à retirer un finalizer à la main ?** Le nettoyage qu'il garantissait n'aura
  pas lieu. Selon la clé, cela laisse un disque ou un load balancer facturé chez le
  fournisseur cloud, ou des objets enfants orphelins. La documentation demande de ne le
  faire que lorsque le rôle de la clé est compris et rempli autrement.
- **Pourquoi la suppression d'une CRD peut-elle rester bloquée ?** Parce qu'à la demande
  de suppression, l'API server pose sur la CRD elle-même un finalizer,
  `customresourcecleanup.apiextensions.k8s.io`, retiré seulement quand tous ses objets ont
  disparu. Sur le laboratoire, une CRD dont un objet garde un finalizer reste en condition
  `Terminating`, raison `InstanceDeletionInProgress`. Voir [[ext-crd]].
- **Quelle différence avec une `ownerReference` ?** L'`ownerReference` dit au garbage
  collector quels objets enfants supprimer avec leur parent. Le finalizer retarde la
  suppression d'un objet jusqu'à ce qu'un contrôleur ait fini. La suppression en cascade
  au premier plan combine les deux : elle pose le finalizer `foregroundDeletion` sur le
  parent le temps de supprimer les enfants.
- **Comment un contrôleur gère-t-il son finalizer ?** Il l'ajoute dès qu'il prend l'objet en
  charge, et dans sa boucle il teste `deletionTimestamp` avant toute autre action. Voir
  [[ext-controleur]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/ — Finalizers : l'API server pose `deletionTimestamp` et garde l'objet tant que la liste n'est pas vide ; on ne peut plus ajouter de finalizer ni annuler la suppression ; mise en garde contre le retrait manuel.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#finalizers — Extend the Kubernetes API with CustomResourceDefinitions, section « Finalizers » : un finalizer est un hook de pré-suppression asynchrone, que chaque contrôleur retire lui-même ; tant qu'il en reste, la suppression ne peut pas être forcée.
- #link https://kubernetes.io/docs/concepts/storage/persistent-volumes/#storage-object-in-use-protection — Persistent Volumes, section « Storage Object in Use Protection » : le finalizer `kubernetes.io/pvc-protection` retarde la suppression d'un PVC utilisé par un Pod.
- #link https://kubernetes.io/docs/concepts/architecture/garbage-collection/#foreground-deletion — Garbage Collection, section « Foreground cascading deletion » : le finalizer `foregroundDeletion` et le rôle des `ownerReferences`.
- #link https://kubernetes.io/docs/tasks/administer-cluster/namespaces/ — Share a Cluster with Namespaces : le champ `finalizers` d'un namespace, qui permet de purger ses ressources à la suppression.
