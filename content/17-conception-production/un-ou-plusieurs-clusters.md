---
id: prod-un-ou-plusieurs-clusters
titre: "Un grand cluster avec des namespaces, ou plusieurs clusters : comment choisis-tu ?"
niveau: 3
tags: [conception, namespace, multi-cluster, isolation]
verifie: cluster
---

## Ce que l'intervieweur cherche

Le jury veut entendre ce qu'un cluster met en commun et qu'aucun namespace ne sépare : la
version de Kubernetes, les objets de portée cluster, la zone d'effet d'une erreur. Il
attend un critère de découpage, pas une préférence. La réponse qui l'inquiète est « un
cluster par équipe » ou « un seul cluster pour tout », annoncée sans avoir demandé combien
de personnes l'exploiteront.

## Réponse en 30 secondes

Un namespace sépare des noms et porte des politiques. Un cluster sépare tout le reste :
la version de Kubernetes, les CRD, les webhooks d'admission, les nœuds, et la zone d'effet
d'une mauvaise manipulation. Je pars donc du plus petit nombre de clusters possible, parce
que chaque cluster se met à jour, se surveille et se sécurise. J'en ajoute un quand un
namespace ne peut pas répondre au besoin : la production séparée du reste, pour pouvoir
essayer une montée de version du cluster ailleurs qu'en production ; une obligation
d'isolation forte ; une autre région ; ou une limite de taille. Une équipe de plus n'est
pas une raison : c'est un namespace de plus.

## Comprendre

Dans le laboratoire, l'équipe A installe une CRD, une définition de type d'objet
personnalisé, pour décrire ses `Maquette` avec un champ `taille` entier. L'équipe B
installe sa propre version de la même CRD, où `taille` vaut `petite` ou `grande`. La
seconde installation écrase la première, et l'objet de l'équipe A ne peut plus être
modifié. Les deux équipes travaillaient pourtant chacune dans son namespace.

L'incident vient de ce qu'une CRD n'appartient à aucun namespace. Elle fait partie de
plusieurs dizaines de types d'objets de portée cluster, parmi lesquels les nœuds, les volumes
persistants, les StorageClasses, les ClusterRoles et les configurations de webhooks. Un
namespace ne les divise pas : il n'en existe qu'un exemplaire pour tout le monde. La
documentation le dit de l'isolation par namespace, qui ne s'applique pas aux ressources
sans namespace comme les CRD, les StorageClasses et les webhooks.

Trois autres choses sont communes à tout un cluster. La version de Kubernetes d'abord :
une montée de version touche tous les locataires le même jour. Le control plane ensuite :
un etcd saturé ou un webhook en panne bloque toutes les équipes. Les modules partagés
enfin, DNS, plugin réseau, contrôleur d'entrée, dont une erreur de configuration atteint
tout le monde.

| Critère | Un cluster, des namespaces | Plusieurs clusters |
|---|---|---|
| Objets de portée cluster | communs à tous | propres à chaque cluster |
| Version de Kubernetes | une seule, même jour pour tous | choisie par cluster |
| Zone d'effet d'une erreur | tout le cluster | un cluster |
| Charge d'exploitation | une mise à jour, une supervision | multipliée par le nombre de clusters |
| Appels entre services | un Service suffit | réseau et découverte entre clusters à construire |
| Remplissage des nœuds | mutualisé | une marge par cluster |

Mon critère de choix est la question « un namespace peut-il le faire ? ». Séparer deux
équipes qui se font confiance : oui, avec RBAC, quota et NetworkPolicy. Essayer la
prochaine version de Kubernetes sans risque pour la production : non, donc au moins un
cluster hors production. Garantir à un auditeur que deux clients ne partagent pas un
noyau : non. Servir deux régions : non, un cluster s'étend en général sur les zones d'une
seule région.

Ce choix est un jugement, et son critère est la capacité d'exploitation. Chaque cluster
ajoute un control plane, des modules et une montée de version à refaire. La documentation
le formule ainsi pour les clusters dédiés : le bénéfice d'une isolation plus forte se pèse
contre le coût et la complexité de gérer plusieurs clusters.

## Vérifie-le toi-même

Liste d'abord quelques-uns des types d'objets qui n'appartiennent à aucun namespace.

```bash
kubectl api-resources --namespaced=false -o name | grep -E '^(namespaces|nodes|persistentvolumes)$|customresourcedefinitions|storageclasses|priorityclasses|clusterroles|webhookconfigurations|ingressclasses'
```

- `--namespaced=false` : ne garde que les types de portée cluster.
- `-o name` : n'affiche que le nom de chaque type.
- `-E` : active les expressions régulières étendues de `grep`, pour le motif à alternatives.

```console
namespaces
nodes
persistentvolumes
mutatingwebhookconfigurations.admissionregistration.k8s.io
validatingwebhookconfigurations.admissionregistration.k8s.io
customresourcedefinitions.apiextensions.k8s.io
ingressclasses.networking.k8s.io
clusterroles.rbac.authorization.k8s.io
priorityclasses.scheduling.k8s.io
storageclasses.storage.k8s.io
```

Joue maintenant l'équipe A : installe la CRD, puis crée une `Maquette` dans ton namespace.

```bash
kubectl create namespace demo-prod-a
kubectl create namespace demo-prod-b
kubectl apply -f - <<'EOF'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: maquettes.prod.kubebank.example
spec:
  group: prod.kubebank.example
  scope: Namespaced
  names: {kind: Maquette, plural: maquettes, singular: maquette}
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
                taille: {type: integer}
EOF
kubectl wait --for=condition=Established crd/maquettes.prod.kubebank.example --timeout=20s
kubectl apply -n demo-prod-a -f - <<'EOF'
apiVersion: prod.kubebank.example/v1
kind: Maquette
metadata:
  name: accueil
spec:
  taille: 3
EOF
kubectl -n demo-prod-b get maquettes
```

- `-f -` : lit le manifeste sur l'entrée standard, entre les deux `EOF`.
- `--for=condition=Established` : attend que l'API server serve le nouveau type ;
  `--timeout=20s` borne l'attente.
- `-n demo-prod-a` : le namespace de l'équipe A ; `-n demo-prod-b` : celui de l'équipe B.

```console
customresourcedefinition.apiextensions.k8s.io/maquettes.prod.kubebank.example created
customresourcedefinition.apiextensions.k8s.io/maquettes.prod.kubebank.example condition met
maquette.prod.kubebank.example/accueil created
No resources found in demo-prod-b namespace.
```

La dernière ligne compte : l'équipe B n'a rien installé, et le type existe déjà chez elle.
Joue à présent l'équipe B, qui applique sa version, puis reviens modifier l'objet de A.
Prédis la réponse de l'API.

```bash
kubectl apply -f - <<'EOF'
apiVersion: apiextensions.k8s.io/v1
kind: CustomResourceDefinition
metadata:
  name: maquettes.prod.kubebank.example
spec:
  group: prod.kubebank.example
  scope: Namespaced
  names: {kind: Maquette, plural: maquettes, singular: maquette}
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
                taille: {type: string, enum: [petite, grande]}
EOF
kubectl -n demo-prod-a patch maquette accueil --type=merge -p '{"spec":{"taille":4}}'
```

- `--type=merge` : fusionne le fragment JSON donné par `-p` dans l'objet existant.

```console
customresourcedefinition.apiextensions.k8s.io/maquettes.prod.kubebank.example configured
The Maquette "accueil" is invalid: 
* spec.taille: Invalid value: "integer": spec.taille in body must be of type string: "integer"
* spec.taille: Unsupported value: 4: supported values: "petite", "grande"
```

L'équipe A n'a rien changé et son objet est refusé. Supprime la CRD et les namespaces.

```bash
kubectl delete crd maquettes.prod.kubebank.example
kubectl delete namespace demo-prod-a demo-prod-b
```

## Idée reçue

« Plus de clusters, c'est plus de sécurité. » Chaque cluster est aussi une surface de
plus à tenir à jour : un control plane, des certificats, des modules, des droits d'accès.
Dix clusters dont trois ont deux versions de retard sont moins sûrs qu'un cluster bien
tenu. L'isolation gagnée ne vaut que si l'équipe a les moyens d'exploiter le nombre de
clusters qu'elle crée, d'où l'intérêt de les décrire et de les mettre à jour par un outil
commun plutôt qu'à la main.

## Relances probables

- **Et si une seule équipe a besoin de ses propres CRD ?** Un control plane virtuel par
  locataire donne un API server à cette équipe sans créer un cluster entier : c'est le
  modèle intermédiaire décrit dans [[prod-multi-tenancy]].
- **Qu'est-ce qu'un namespace isole réellement ?** Les noms, et les politiques qu'on lui
  attache. Sans RBAC, quota ni NetworkPolicy, il ne sépare rien, ce que détaille
  [[arch-namespaces]].
- **Combien de clusters pour deux régions ?** Au moins un par région, avec une bascule à
  concevoir pour le trafic et les données : voir [[prod-multi-clusters-regions]].

## Ce qui distingue une réponse senior

Une réponse senior chiffre le coût d'un cluster de plus en charge récurrente. Le projet
publie trois versions mineures par an et maintient chacune environ un an, donc chaque
cluster impose au moins une campagne de montée de version par an pour rester supporté.
Comme on ne saute pas de version mineure, comme l'explique [[ops-mise-a-jour-version-skew]],
suivre le rythme du projet revient à franchir environ trois versions par an. Avec dix clusters, c'est dix fois ce travail, plus dix jeux de modules à tenir
alignés. Elle propose donc un découpage par raison, production et hors production, région,
contrainte réglementaire, et s'interdit le cluster par équipe tant qu'un namespace ou un
control plane virtuel suffit. Elle ajoute la condition qui la ferait changer d'avis : un
cluster unique dont la panne arrêterait toute l'entreprise est lui-même un risque. Sur la
taille, elle découpe bien avant les limites officielles du projet, dès que la latence de
l'API server ou la taille d'etcd dérivent, comme le détaille [[prod-grande-echelle]].

## Sources

- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/#not-all-objects-are-in-a-namespace — Namespaces, section « Not all objects are in a namespace » : les nœuds et les volumes persistants n'appartiennent à aucun namespace, et la commande qui liste les types de portée cluster.
- #link https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/#when-to-use-multiple-namespaces — Namespaces, section « When to Use Multiple Namespaces » : un namespace donne une portée aux noms et sert à partager un cluster entre équipes.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#implementations — Multi-tenancy, section « Implementations » : l'isolation par namespace ne s'applique pas aux ressources sans namespace, comme les CRD, les StorageClasses et les webhooks.
- #link https://kubernetes.io/docs/concepts/security/multi-tenancy/#isolation — Multi-tenancy, section « Isolation » : le bénéfice de clusters dédiés se pèse contre le coût et la complexité de gérer plusieurs clusters.
- #link https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/ — Extend the Kubernetes API with CustomResourceDefinitions : une CRD est un objet de portée cluster, même quand les objets qu'elle définit sont dans un namespace.
- #link https://kubernetes.io/releases/ — Releases : le projet maintient les trois dernières versions mineures, chacune pendant environ un an.
- #link https://kubernetes.io/docs/setup/production-environment/ — Production environment : ce qu'un cluster de production exige en disponibilité, en capacité et en gestion des accès.
