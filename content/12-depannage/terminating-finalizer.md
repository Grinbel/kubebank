---
id: dbg-terminating-finalizer
titre: "Un Pod ou un namespace reste en Terminating : comment le débloques-tu ?"
niveau: 3
tags: [depannage, finalizer, namespace, terminating]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu distingues les deux causes d'un Terminating qui dure : un
kubelet qui n'a pas fini d'arrêter les conteneurs, ou un finalizer que personne ne
retire. Il attend que tu trouves le finalizer et son propriétaire avant d'y toucher. La
réponse qui inquiète est « je retire les finalizers du namespace avec un script trouvé en
ligne », qui laisse des ressources orphelines derrière soi.

## Réponse en 30 secondes

Terminating veut dire que l'objet porte une date de suppression mais existe encore. Je
lis d'abord `metadata.finalizers` : un finalizer est un nom inscrit dans l'objet, qui
interdit à l'API d'effacer l'objet tant qu'un contrôleur ne l'a pas retirée après son nettoyage. Pour un
namespace, je lis ses conditions, qui nomment le type d'objet restant et le finalizer qui
le retient. Ensuite je cherche le contrôleur qui possède ce finalizer : s'il est en panne,
je le répare, et il finit le travail. Je ne retire le finalizer à la main qu'en dernier
recours, en sachant quelle ressource externe je risque d'abandonner.

## Comprendre

Dans le laboratoire, le Pod `ancre` porte le finalizer `dbg.kubebank.example/sauvegarde`,
qu'aucun contrôleur ne gère. Après `kubectl delete pod ancre`, le Pod reste affiché
quinze secondes plus tard, avec le statut `Completed`. Son conteneur est pourtant arrêté :
le kubelet a fait son travail, et c'est l'objet de l'API qui ne peut pas disparaître.

La suppression d'un objet se fait en deux temps. Quand tu demandes la suppression, l'API
server ne l'efface pas : il écrit `metadata.deletionTimestamp`, la date de la demande, et
l'objet passe en Terminating. L'API server n'efface réellement l'objet que lorsque la
liste `metadata.finalizers` est vide. Chaque contrôleur qui a besoin de nettoyer quelque
chose avant la disparition, un disque chez un fournisseur cloud ou une entrée DNS, ajoute
son finalizer, fait son nettoyage quand il voit la date de suppression, puis retire son
nom de la liste.

```diagram
type: sequence
caption: L'objet n'est effacé qu'au moment où le dernier finalizer est retiré. Sans contrôleur pour le retirer, il reste en Terminating indéfiniment.
actors: [kubectl, kube-apiserver, contrôleur]
steps:
  - "kubectl -> kube-apiserver: DELETE pod ancre"
  - "note kube-apiserver: écrit deletionTimestamp"
  - "kube-apiserver --> kubectl: 200, objet toujours là"
  - "contrôleur -> kube-apiserver: voit la date, nettoie"
  - "contrôleur => kube-apiserver: retire son finalizer"
  - "note kube-apiserver: liste vide : efface l'objet"
```

Un Pod en Terminating a donc deux causes possibles, que les champs de l'objet séparent.
Si `metadata.finalizers` est vide, le kubelet n'a pas encore confirmé l'arrêt : le nœud
est injoignable, ou le processus ignore le signal d'arrêt et attend la fin du délai de
grâce. Si la liste contient un nom, c'est un contrôleur qui manque à l'appel, et le
préfixe du nom désigne presque toujours son projet.

Le namespace ajoute un niveau. Sa suppression déclenche celle de tout son contenu, et le
namespace attend que le dernier objet ait disparu. Un seul objet retenu par un finalizer
bloque donc tout le namespace. Le contrôleur des namespaces écrit son diagnostic dans les
conditions de l'objet : `NamespaceContentRemaining` dit quel type d'objet reste, et
`NamespaceFinalizersRemaining` dit quel finalizer le retient. Dans le laboratoire, ces
deux lignes désignent la ConfigMap `reglages` sans qu'il faille la chercher.

La correction propre consiste à remettre en marche le contrôleur absent : un opérateur
désinstallé avant ses ressources, un webhook qui refuse ses mises à jour, une API
agrégée indisponible qui empêche même de lister le contenu. Retirer le finalizer à la
main efface l'objet tout de suite, mais le nettoyage prévu n'a pas lieu. Pour un
finalizer sans propriétaire, comme dans ce laboratoire, il n'y a rien à nettoyer et le
retrait est sans risque.

## Vérifie-le toi-même

Crée un namespace contenant un Pod et une ConfigMap qui portent un finalizer imaginaire.

```bash
kubectl create namespace demo-dbg-fin
kubectl apply -n demo-dbg-fin -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: ancre
  finalizers: ["dbg.kubebank.example/sauvegarde"]
spec:
  containers:
  - name: app
    image: registry.k8s.io/e2e-test-images/agnhost:2.53
    args: ["netexec", "--http-port=8080"]
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: reglages
  finalizers: ["dbg.kubebank.example/sauvegarde"]
data:
  mode: production
EOF
kubectl -n demo-dbg-fin wait --for=condition=Ready pod/ancre --timeout=60s
```

- `-n demo-dbg-fin` : le namespace visé.
- `-f -` : lit le manifeste sur l'entrée standard.
- `--http-port=8080` : le port d'écoute du serveur de test.
- `--for=condition=Ready` : attend que le Pod soit prêt.
- `--timeout=60s` : abandonne après une minute.

Supprime le Pod sans attendre, puis regarde-le quinze secondes plus tard. Prédis son
statut.

```bash
kubectl -n demo-dbg-fin delete pod ancre --wait=false
kubectl -n demo-dbg-fin get pods
kubectl -n demo-dbg-fin get pod ancre -o jsonpath='{.metadata.deletionTimestamp}{" "}{.metadata.finalizers}{"\n"}'
```

- `--wait=false` : rend la main sans attendre la disparition de l'objet.
- `-o jsonpath=...` : n'affiche que la date de suppression et la liste des finalizers.

```console
pod "ancre" deleted from demo-dbg-fin namespace
NAME    READY   STATUS      RESTARTS   AGE
ancre   0/1     Completed   0          16s
2026-11-27T22:27:14Z ["dbg.kubebank.example/sauvegarde"]
```

`kubectl` annonce `deleted`, alors que l'objet existe toujours. Le conteneur est arrêté,
la date de suppression est posée, et le finalizer reste. Retire-le : l'objet disparaît
aussitôt.

```bash
kubectl -n demo-dbg-fin patch pod ancre --type=json -p '[{"op":"remove","path":"/metadata/finalizers"}]'
kubectl -n demo-dbg-fin get pods
```

- `--type=json` : applique un patch JSON, une liste d'opérations explicites.
- `-p '...'` : l'opération, ici retirer le champ `/metadata/finalizers`.

```console
pod/ancre patched
No resources found in demo-dbg-fin namespace.
```

Supprime maintenant le namespace. Le contrôleur des namespaces met quelques secondes à
vider le contenu et à écrire son diagnostic : attends une dizaine de secondes avant la
troisième commande, sinon elle n'affiche encore rien.

```bash
kubectl delete namespace demo-dbg-fin --wait=false
kubectl get namespace demo-dbg-fin
kubectl get namespace demo-dbg-fin -o jsonpath='{range .status.conditions[*]}{.type}{"="}{.status}{" : "}{.message}{"\n"}{end}'
```

- `range .status.conditions[*]` : parcourt les conditions et en affiche une par ligne.

```console
namespace "demo-dbg-fin" deleted
NAME           STATUS        AGE
demo-dbg-fin   Terminating   34s
NamespaceDeletionDiscoveryFailure=False : All resources successfully discovered
NamespaceDeletionGroupVersionParsingFailure=False : All legacy kube types successfully parsed
NamespaceDeletionContentFailure=False : All content successfully deleted, may be waiting on finalization
NamespaceContentRemaining=True : Some resources are remaining: configmaps. has 1 resource instances
NamespaceFinalizersRemaining=True : Some content in the namespace has finalizers remaining: dbg.kubebank.example/sauvegarde in 1 resource instances
```

Les deux dernières conditions donnent le type d'objet et le finalizer. Une condition
`NamespaceDeletionDiscoveryFailure=True` désignerait au contraire une API agrégée en
panne. Liste ce qui reste, puis vérifie qu'on ne peut plus rien créer dans le namespace.

```bash
kubectl api-resources --verbs=list --namespaced -o name | xargs -n 1 kubectl get --show-kind --ignore-not-found -n demo-dbg-fin
kubectl -n demo-dbg-fin create configmap autre --from-literal=a=b
```

- `--verbs=list` : ne garde que les types qu'on peut lister.
- `--namespaced` : ne garde que les types qui vivent dans un namespace.
- `-o name` : n'affiche que le nom de chaque type.
- `xargs -n 1` : lance un `kubectl get` par type.
- `--show-kind` : préfixe chaque ligne par le type de l'objet.
- `--ignore-not-found` : n'affiche rien pour un type absent.
- `--from-literal=a=b` : la clé et la valeur de la ConfigMap d'essai.

```console
NAME                 DATA   AGE
configmap/reglages   1      34s
error: failed to create configmap: configmaps "autre" is forbidden: unable to create new content in namespace demo-dbg-fin because it is being terminated
```

Retire le finalizer de la ConfigMap. Le namespace disparaît quelques secondes plus tard,
au prochain passage de son contrôleur : sur le laboratoire, il était encore en
Terminating trois secondes après le patch, et absent une dizaine de secondes après.
Attends donc un peu avant la seconde commande.

```bash
kubectl -n demo-dbg-fin patch configmap reglages --type=json -p '[{"op":"remove","path":"/metadata/finalizers"}]'
kubectl get namespace demo-dbg-fin
```

```console
configmap/reglages patched
Error from server (NotFound): namespaces "demo-dbg-fin" not found
```

## Idée reçue

« Pour débloquer un namespace, on vide `spec.finalizers` par l'API `finalize`. » Dans le
laboratoire, ce champ contient seulement `kubernetes`, le finalizer du contrôleur qui
vide le namespace, et il n'était pas en cause : c'était une ConfigMap du contenu. Forcer
ce champ ne retire rien à la ConfigMap. Essayé sur le laboratoire, l'appel à `finalize`
fait disparaître le namespace, mais la ConfigMap `reglages` reste stockée, avec sa date
de suppression et son finalizer, dans un namespace qui n'existe plus. La cause reste
entière, et seul l'indicateur qui la montrait a disparu.

## Relances probables

- **Le Pod reste en Terminating sans aucun finalizer. Pourquoi ?** Le kubelet n'a pas
  confirmé l'arrêt : son nœud est injoignable, ou le délai de grâce n'est pas écoulé.
  `kubectl delete --grace-period=0 --force` efface l'objet sans cette confirmation, au
  risque de laisser tourner le conteneur, ce que traite [[dbg-noeud-notready]].
- **Comment sais-tu à qui appartient un finalizer ?** Par son préfixe, qui est un nom de
  domaine du projet, et par les contrôleurs installés. Le mécanisme côté contrôleur est
  décrit dans [[ext-finalizers]].
- **Qui peut retirer un finalizer ?** Quiconque a le droit `patch` sur l'objet. Je le
  vérifie avec `kubectl auth can-i`, comme dans [[acc-can-i-forbidden]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/#how-finalizers-work — Finalizers, section « How finalizers work » : la suppression pose `deletionTimestamp`, l'objet reste en Terminating jusqu'à ce que la liste des finalizers soit vide.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/finalizers/#owners-labels-finalizers — Finalizers, section « Owner references, labels, and finalizers » : une note déconseille le retrait manuel d'un finalizer, sauf quand son but est compris et atteint autrement.
- #link https://kubernetes.io/docs/tasks/administer-cluster/namespaces/#deleting-a-namespace — Share a Cluster with Namespaces, section « Deleting a namespace » : la suppression d'un namespace supprime tout ce qu'il contient.
- #link https://kubernetes.io/docs/tasks/administer-cluster/namespaces/#creating-a-new-namespace — Share a Cluster with Namespaces, section « Creating a new namespace » : le champ facultatif `finalizers` du namespace, qu'un finalizer inexistant bloque en Terminating.
- #link https://kubernetes.io/docs/reference/kubectl/generated/kubectl_patch/ — kubectl patch : les types de patch `json`, `merge` et `strategic`.
- #link https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/#pod-termination-forced — Pod Termination, section « Forced Pod termination » : ce qu'efface `--force`, et le risque de laisser tourner le conteneur.
