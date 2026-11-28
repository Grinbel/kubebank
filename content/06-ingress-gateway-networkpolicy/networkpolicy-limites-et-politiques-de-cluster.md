---
id: net-networkpolicy-limites
titre: "Quelles sont les limites de NetworkPolicy, et comment un administrateur impose-t-il des règles réseau à tout le cluster ?"
niveau: 4
tags: [networkpolicy, clusternetworkpolicy, securite, multi-tenant]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais l'outil au point de savoir ce qu'il ne fait pas, et que tu
suis l'évolution de l'API. Il attend une liste de limites précises, puis la réponse
actuelle du projet au besoin de règles imposées par l'administrateur. La réponse qui
l'inquiète cite AdminNetworkPolicy comme l'état de l'art sans savoir que l'API a changé de
nom et de forme.

## Réponse en 30 secondes

NetworkPolicy a quatre grandes limites. Elle s'arrête aux couches 3 et 4, donc aux
adresses et aux ports. Elle ne contient que des autorisations, sans refus explicite ni
priorité. Elle vit dans un namespace et appartient à l'équipe applicative, donc
l'administrateur ne peut rien imposer à tout le cluster. Elle ne produit ni journal ni
statut. Pour le besoin de l'administrateur, le SIG Network développe ClusterNetworkPolicy,
une ressource de portée cluster, installée comme CRD et passée en `v1beta1` fin 2026. Elle
remplace AdminNetworkPolicy et BaselineAdminNetworkPolicy par un seul objet à deux
niveaux : `Admin`, évalué avant les NetworkPolicy et impossible à contourner, et
`Baseline`, évalué après. Ses règles portent une action explicite, `Accept`, `Deny` ou
`Pass`.

## Comprendre

Imagine un cluster partagé par vingt équipes. L'équipe sécurité veut trois choses : que
personne n'entre dans le namespace de paiement depuis un autre namespace, que la
supervision puisse interroger tous les Pods, et que tout namespace soit fermé par défaut.
Avec NetworkPolicy seule, elle ne peut en garantir aucune.

La première raison est la portée. Une NetworkPolicy est un objet de namespace. Il faut
donc copier chaque règle dans les vingt namespaces, et tout administrateur d'un namespace
peut supprimer la copie ou ajouter une autorisation plus large. La deuxième raison est le
modèle : une politique ne contient que des autorisations, qui s'additionnent. Il n'existe
ni refus ni ordre, donc « personne n'entre ici, quoi qu'en disent les équipes » ne
s'écrit pas.

La documentation de Kubernetes dresse elle-même la liste de ce que l'API ne sait pas faire.
Elle ne traite que TCP, UDP et SCTP : rien sur le chemin HTTP ni sur le TLS, et le sort
d'ICMP n'est pas défini. Elle ne désigne pas un Service par son nom, ni un nœud par son
identité. Elle ne journalise pas les connexions refusées, et aucun champ ne dit quand une
politique est appliquée. Elle ne peut pas bloquer le trafic venu du nœud du Pod.

Pour le besoin de l'administrateur, le groupe de travail Network Policy API du SIG Network
publie des ressources complémentaires, sous forme de CRD dans le groupe
`policy.networking.k8s.io`. Les premières s'appelaient AdminNetworkPolicy et
BaselineAdminNetworkPolicy, en `v1alpha1`. Le site du projet les classe désormais parmi les
API qui ne sont plus développées. Elles ont été fusionnées en une seule, **ClusterNetworkPolicy**, parue en `v1alpha2` en avril 2026
puis passée en `v1beta1` avec la version 0.3.0 du projet, le 6 novembre 2026.

```diagram
type: blocks
caption: Une connexion traverse trois niveaux dans l'ordre, et le niveau Admin tranche avant que les NetworkPolicy des équipes soient consultées.
nodes:
  - {id: admin, label: niveau Admin, sub: "ClusterNetworkPolicy", at: [1, 1], style: accent}
  - {id: np, label: NetworkPolicy, sub: "équipes, par namespace", at: [2, 1]}
  - {id: base, label: niveau Baseline, sub: "ClusterNetworkPolicy", at: [3, 1]}
  - {id: def, label: aucune règle, sub: "trafic autorisé", at: [4, 1], style: muted}
  - {id: v, label: verdict final, sub: "autorisé ou refusé", at: [2, 2], style: ext}
edges:
  - admin -> np: Pass, ou rien
  - np -> base: Pod non isolé
  - base -> def: rien
  - admin -> v: Accept, Deny
  - np -> v: Pod isolé
  - base -> v: Accept, Deny
```

Une ClusterNetworkPolicy désigne ses Pods par un champ `subject`, qui sélectionne des
namespaces ou des Pods dans tout le cluster. Son champ `tier` vaut `Admin` ou `Baseline`.
Le niveau `Admin` est évalué avant les NetworkPolicy : une équipe ne peut pas le
contourner. Le niveau `Baseline` est évalué après : il fixe le comportement par défaut, que
les NetworkPolicy d'une équipe peuvent remplacer. Son usage principal est d'inverser la
posture du cluster, c'est-à-dire de tout fermer par défaut.

Chaque règle porte une action. `Accept` autorise et arrête l'évaluation. `Deny` jette le
trafic et arrête l'évaluation. `Pass` saute le reste du niveau et passe la main au niveau
suivant, ce qui permet à l'administrateur de déléguer explicitement une décision aux
équipes. À l'intérieur d'un niveau, le champ `priority` ordonne les politiques : la plus
petite valeur l'emporte. Et, à la différence d'une NetworkPolicy, sélectionner un Pod ne
l'isole pas : les règles se lisent telles qu'elles sont écrites.

Les trois exigences du départ deviennent trois objets : un `Deny` de niveau `Admin` sur
l'entrée du namespace de paiement, un `Accept` de niveau `Admin` depuis la supervision, et
un `Deny` général de niveau `Baseline`. Les équipes gardent leurs NetworkPolicy.

Deux réserves pour finir. ClusterNetworkPolicy ne fait pas partie de Kubernetes : il faut
installer la CRD, et surtout disposer d'un plugin réseau qui la met en œuvre. La page des
implémentations cite kube-network-policies, Calico et Kube-OVN, et la documentation de
Cilium indique une prise en charge à partir de sa version 1.20, à activer explicitement.
Ensuite, l'API reste limitée aux couches 3 et 4. Filtrer sur une méthode HTTP ou sur un nom
de domaine passe par les ressources propres à un plugin, comme CiliumNetworkPolicy, ou par
un service mesh.

## Idée reçue

« AdminNetworkPolicy est l'API standard pour les règles d'administrateur. » C'était vrai
des versions alpha, et c'est encore ce que disent beaucoup d'articles. Le projet a fusionné
AdminNetworkPolicy et BaselineAdminNetworkPolicy dans ClusterNetworkPolicy, renommé
l'action `Allow` en `Accept`, et remplacé le champ `ports` par `protocols`. Un manifeste
écrit pour l'ancienne API ne s'applique donc pas tel quel. Avant de promettre cette
fonction, il faut lire quelle version de quelle ressource le plugin réseau du cluster
prend en charge.

## Relances probables

- **Pourquoi ne pas simplement déployer un default-deny dans chaque namespace ?** C'est la
  pratique courante, détaillée dans [[net-default-deny-dns]], mais elle repose sur la
  discipline : rien n'empêche l'administrateur d'un namespace de supprimer cette politique.
  Un `Deny` de niveau `Baseline` donne le même défaut sans objet à recopier, et un `Deny`
  de niveau `Admin` ne peut pas être levé par une équipe.
- **Que se passe-t-il si une équipe écrit une NetworkPolicy qui autorise un flux refusé au
  niveau Admin ?** Le flux reste refusé. Le niveau `Admin` est évalué en premier, et un
  `Deny` arrête l'évaluation avant que les NetworkPolicy soient consultées.
- **À quoi sert l'action Pass ?** À rendre la main aux équipes pour un trafic précis. Par
  exemple, l'administrateur laisse chaque namespace gérer son trafic interne, tout en
  gardant pour le reste un `Deny` évalué après le `Pass`, donc avec une valeur de
  `priority` plus grande.
- **Comment filtrer sur un nom de domaine en sortie ?** NetworkPolicy ne le permet pas :
  ses destinations sont des Pods, des namespaces ou des plages d'adresses, comme le
  rappelle [[net-networkpolicy-selecteurs]]. Du côté de Network Policy API, un sélecteur
  par nom de domaine fait l'objet d'une proposition, la NPEP-133. En attendant, on passe
  par les ressources propres à un plugin réseau qui offre cette fonction.

## Ce qui distingue une réponse senior

Une réponse senior date ce qu'elle affirme. Elle sait que cette API est une CRD en beta,
hors du cycle de Kubernetes, et que son nom a changé en 2026. Elle vérifie donc la prise en
charge par le plugin réseau avant de bâtir une architecture dessus. Elle propose ensuite
une répartition claire : au niveau `Admin`, peu de règles, écrites par la sécurité, qui
refusent l'inacceptable et garantissent le DNS et la supervision ; au niveau `Baseline`, le
refus par défaut ; dans les namespaces, les NetworkPolicy des équipes. Elle connaît le
coût de la superposition : la documentation de Cilium prévient que mélanger plusieurs types
de politiques rend le trafic réellement autorisé difficile à comprendre. Elle rappelle
enfin que le statut de ces objets n'est pas normalisé, et que la seule preuve d'une règle
réseau reste un test de connexion, comme pour une NetworkPolicy dans
[[net-networkpolicy-defaut]].

## Sources

- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#what-you-can-t-do-with-network-policies-at-least-not-yet — Network Policies, section « What you can't do with network policies » : pas de règle par défaut pour tout le cluster, pas de refus explicite, pas de journalisation, pas de TLS, pas de ciblage d'un Service par son nom ni d'un nœud par son identité, pas de blocage du trafic du nœud.
- #link https://kubernetes.io/docs/concepts/services-networking/network-policies/#network-traffic-filtering — Network Policies, section « Network traffic filtering » : l'API est définie pour TCP, UDP et SCTP, et le comportement pour ICMP n'est pas défini.
- #link https://network-policy-api.sigs.k8s.io/ — Network Policy API, page d'accueil : ClusterNetworkPolicy est l'API en développement actif ; AdminNetworkPolicy et BaselineAdminNetworkPolicy sont classées parmi les API qui ne sont plus développées.
- #link https://network-policy-api.sigs.k8s.io/api-overview/ — Network Policy API, « The ClusterNetworkPolicy Resource » : le groupe `policy.networking.k8s.io`, les niveaux `Admin` et `Baseline` et leur ordre d'évaluation, les actions `Accept`, `Deny` et `Pass`, le champ `priority`, l'absence d'isolation implicite.
- #link https://github.com/kubernetes-sigs/network-policy-api/releases/tag/v0.3.0 — Notes de la version 0.3.0 de network-policy-api, 6 novembre 2026 : ClusterNetworkPolicy passe en `v1beta1`, `v1alpha2` restant servie.
- #link https://github.com/kubernetes-sigs/network-policy-api/releases/tag/v0.2.0 — Notes de la version 0.2.0 de network-policy-api, 21 avril 2026 : ClusterNetworkPolicy réunit AdminNetworkPolicy et BaselineAdminNetworkPolicy, `Allow` devient `Accept`, `ports` devient `protocols`.
- #link https://network-policy-api.sigs.k8s.io/implementations/ — Network Policy API, « Implementations » : les plugins réseau qui mettent en œuvre ClusterNetworkPolicy et les anciennes ressources.
- #link https://network-policy-api.sigs.k8s.io/reference/examples/ — Network Policy API, « Examples » : les manifestes types, dont le refus à l'échelle du cluster, la délégation par `Pass` et le refus par défaut au niveau `Baseline`.
- #link https://docs.cilium.io/en/stable/network/kubernetes/policy/ — Documentation de Cilium, « Network Policy » : les formats pris en charge, dont ClusterNetworkPolicy à partir de Cilium 1.20 et CiliumNetworkPolicy pour les couches 3 à 7, et l'avertissement sur le mélange des types de politiques.
- #link https://network-policy-api.sigs.k8s.io/npeps/npep-133-fqdn-egress-selector/ — NPEP-133, « FQDN Selector for Egress Traffic » : la proposition d'un sélecteur de sortie par nom de domaine.
