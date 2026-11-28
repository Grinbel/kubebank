---
id: ext-crd
titre: "Qu'est-ce qu'une CustomResourceDefinition, et que se passe-t-il quand tu en crées une ?"
niveau: 2
tags: [crd, api, extensibilite]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qu'une CRD apporte et ce qu'elle n'apporte pas. La réponse
qui l'inquiète est « une CRD, c'est un operator » : elle confond le type de données, que
l'API server sert seul, avec le programme qui agit sur ces données.

## Réponse en 30 secondes

Une CustomResourceDefinition, ou CRD, est un objet Kubernetes qui déclare un nouveau type
d'objet : un groupe d'API, un nom, une ou plusieurs versions et un schéma. Dès qu'elle est
créée, l'API server ouvre un nouveau chemin REST et y sert ce type comme un type natif. Tu
peux créer, lire, surveiller et supprimer ses objets avec `kubectl`, ils sont stockés dans
etcd, et le contrôle d'accès, les namespaces et l'audit s'y appliquent sans rien écrire.
En revanche une CRD ne fait rien de ces objets : elle les stocke et les valide. Pour qu'un
objet créé produise un effet dans le cluster, il faut un contrôleur qui le surveille. CRD
plus contrôleur, c'est le pattern operator.

## Comprendre

Sur le laboratoire, la commande `kubectl get sites` échoue : le cluster ne connaît aucun
type de ce nom. Tu appliques alors un manifeste de moins de trente lignes, de type
CustomResourceDefinition, qui déclare le type `Site` dans le groupe `ext.kubebank.example`.
Une seconde plus tard, la même commande répond, et tu peux créer un objet `Site` nommé
`vitrine`. Aucun programme n'a été déployé et l'API server n'a pas redémarré.

```diagram
type: blocks
caption: La CRD fait apparaître un chemin REST dans l'API server, qui stocke les objets dans etcd. Tant qu'aucun contrôleur ne les surveille, personne n'agit.
nodes:
  - {id: kubectl, label: kubectl, sub: "apply, get, delete", at: [1, 1], style: ext}
  - {id: api, label: kube-apiserver, sub: "/apis/ext.kubebank.example/v1/…/sites", at: [2, 1], w: 2, style: accent}
  - {id: etcd, label: etcd, sub: "/registry/ext.kubebank.example/sites/…", at: [2, 2], w: 2, style: store}
  - {id: ctrl, label: contrôleur, sub: "absent : rien ne se passe", at: [4, 1], style: muted}
edges:
  - kubectl -> api: HTTPS
  - api <-> etcd: lit, écrit
  - ctrl --> api: watch
```

Ce résultat tient à la façon dont l'API server traite les CRD. Une CRD est elle-même un
objet de l'API, de portée cluster. Quand l'API server en reçoit une nouvelle, il enregistre
à chaud un chemin REST pour chaque version déclarée, ici
`/apis/ext.kubebank.example/v1/namespaces/<namespace>/sites`. Ce chemin est servi par du
code générique, le même pour toutes les CRD, qui sait valider un objet contre un schéma et
l'écrire dans etcd. C'est pour cela que tu n'as rien à programmer.

Le manifeste d'une CRD dit quatre choses. Le groupe et la version forment l'`apiVersion`
des futurs objets. Les noms donnent le `kind`, ainsi que le pluriel utilisé dans l'URL et
par `kubectl`. La portée, `Namespaced` ou `Cluster`, dit si les objets vivent dans un
namespace. Le schéma, écrit au format OpenAPI v3, décrit les champs admis et leurs types.
Le nom de la CRD elle-même est imposé : c'est le pluriel suivi du groupe, donc
`sites.ext.kubebank.example`.

Comme le nouveau type passe par l'API server, il hérite de tout ce que l'API server fait
pour un type natif. L'authentification et l'autorisation s'appliquent : il faut une règle
RBAC, c'est-à-dire un droit d'accès attribué par rôle, qui nomme la ressource `sites` pour
qu'un compte puisse en créer. Le watch, l'abonnement d'un client aux changements d'un type, fonctionne, ainsi que les labels, les annotations,
les finalizers et l'audit. `kubectl get`, `describe`, `apply` et `delete` marchent sans
plugin, parce que `kubectl` découvre les types en interrogeant l'API.

La limite est tout aussi nette. Une CRD décrit des données, pas un comportement. L'objet
`vitrine` demande deux réplicas d'une image, et aucun Pod n'apparaît, parce qu'aucun
composant du cluster ne sait quoi faire d'un `Site`. Il faut écrire et déployer un
contrôleur, un programme qui surveille les `Site` et crée ce qu'ils décrivent. L'ensemble
formé par une CRD et son contrôleur s'appelle un operator.

Enfin la CRD possède ses objets. La supprimer retire le chemin REST et efface tous les
objets de ce type dans tous les namespaces. Recréer la même CRD donne un type vide.

## Vérifie-le toi-même

Crée un namespace de travail, puis la CRD. Avant de lancer la deuxième commande de
contrôle, prédis ce qu'elle affichera dans la colonne `KIND`.

```bash
kubectl create namespace demo-ext
kubectl apply -f - <<'EOF'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: sites.ext.kubebank.example
spec:
  group: ext.kubebank.example
  scope: Namespaced
  names:
    plural: sites
    singular: site
    kind: Site
  versions:
    - name: v1
      served: true
      storage: true
      schema:
        openAPIV3Schema:
          type: object
          properties:
            spec:
              type: object
              properties:
                image:
                  type: string
                replicas:
                  type: integer
EOF
```

- `-f -` : lit le manifeste sur l'entrée standard, ici le texte placé entre les deux `EOF`.

```bash
kubectl api-resources --api-group=ext.kubebank.example
```

- `--api-group=ext.kubebank.example` : ne liste que les types de ce groupe d'API.

```console
NAME    SHORTNAMES   APIVERSION                NAMESPACED   KIND
sites                ext.kubebank.example/v1   true         Site
```

Le type existe. Crée un objet et relis-le, d'abord avec `kubectl`, puis en regardant si
quelque chose a été lancé pour lui.

```bash
kubectl apply -n demo-ext -f - <<'EOF'
apiVersion: ext.kubebank.example/v1
kind: Site
metadata:
  name: vitrine
spec:
  image: registry.k8s.io/e2e-test-images/agnhost:2.53
  replicas: 2
EOF
kubectl -n demo-ext get sites
kubectl -n demo-ext get pods
```

- `-n demo-ext` : le namespace où vit l'objet.

```console
site.ext.kubebank.example/vitrine created
NAME      AGE
vitrine   0s
No resources found in demo-ext namespace.
```

L'objet est enregistré, et aucun Pod n'existe : personne ne réagit à un `Site`. Regarde
maintenant où il est rangé, en listant les clés d'etcd depuis le Pod etcd du laboratoire.

```bash
kubectl -n kube-system exec etcd-kubebank-control-plane -- etcdctl \
  --cacert /etc/kubernetes/pki/etcd/ca.crt \
  --cert /etc/kubernetes/pki/etcd/server.crt \
  --key /etc/kubernetes/pki/etcd/server.key \
  get /registry/ext.kubebank.example --prefix --keys-only
```

- `--cacert`, `--cert`, `--key` : l'autorité de certification et le certificat client que
  `etcdctl` présente à etcd, qui n'accepte que des clients authentifiés.
- `--prefix` : renvoie toutes les clés qui commencent par le chemin donné.
- `--keys-only` : affiche le nom des clés, sans leur contenu.

```console
/registry/ext.kubebank.example/sites/demo-ext/vitrine
```

La clé suit le même plan que celle d'un objet natif : groupe, pluriel, namespace, nom.
Supprime enfin la CRD et redemande les objets.

```bash
kubectl delete crd sites.ext.kubebank.example
kubectl -n demo-ext get sites
```

```console
customresourcedefinition.apiextensions.k8s.io "sites.ext.kubebank.example" deleted
Error from server (NotFound): Unable to list "ext.kubebank.example/v1, Resource=sites": the server could not find the requested resource (get sites.ext.kubebank.example)
```

Le type a disparu, et l'objet `vitrine` avec lui, sans que tu l'aies supprimé. Le namespace
`demo-ext` sert aux autres questions du chapitre ; `kubectl delete namespace demo-ext` le
retire quand tu as fini.

## Idée reçue

« Installer une CRD, c'est installer une fonctionnalité. » Une CRD seule ajoute un type de
données et rien d'autre. Un cluster où quelqu'un a appliqué les CRD d'un outil sans
déployer son contrôleur accepte les objets, répond `created`, et ne fait jamais rien.
C'est une panne silencieuse classique : l'API dit oui, et l'état voulu n'est jamais
réalisé.

## Relances probables

- **Quelle différence entre une CRD et un operator ?** La CRD est le type, servi et stocké
  par l'API server. L'operator ajoute un contrôleur qui surveille les objets de ce type et
  agit. Voir [[ext-operator]].
- **Que se passe-t-il si tu supprimes une CRD en production ?** Tous les objets de ce type
  sont effacés d'etcd, dans tous les namespaces. Si un contrôleur avait posé des finalizers
  sur ces objets, la suppression de la CRD attend qu'ils soient retirés, voir
  [[ext-finalizers]]. Parce que cet effacement est massif, la désinstallation d'un chart
  Helm laisse en place les CRD de son dossier `crds/`, voir [[pkg-crd]].
- **Pourquoi ne pas ranger ces données dans un ConfigMap ?** Un ConfigMap convient à un
  fichier de configuration qu'un Pod consomme. Une CRD apporte un schéma validé par
  l'API server, un `kind` propre, des droits RBAC distincts et un objet qu'un contrôleur
  peut surveiller, voir [[ext-crd-schema]].
- **Une CRD peut-elle servir de base de données applicative ?** La documentation le
  déconseille : chaque objet pèse sur etcd et sur l'API server, et l'application devient
  dépendante du control plane pour fonctionner.

## Sources

- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/ — Custom Resources : une ressource personnalisée étend l'API ; seule, elle stocke et restitue des données structurées, et c'est le contrôleur qui en fait une API déclarative ; note déconseillant d'y stocker des données applicatives.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#create-a-customresourcedefinition — Extend the Kubernetes API with CustomResourceDefinitions, section « Create a CustomResourceDefinition » : l'API server crée un chemin REST par version, et le nom de la CRD a la forme pluriel.groupe.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/#delete-a-customresourcedefinition — même page, section « Delete a CustomResourceDefinition » : supprimer la CRD retire le chemin REST et supprime tous les objets ; la recréer donne un type vide.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/api-extension/custom-resources/#should-i-use-a-configmap-or-a-custom-resource — Custom Resources, section « Should I use a ConfigMap or a custom resource? » : les critères de choix entre ConfigMap et ressource personnalisée.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/operator/ — Operator pattern : un operator associe un contrôleur à une ou plusieurs ressources personnalisées.
