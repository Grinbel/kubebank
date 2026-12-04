---
id: adr-plan-adressage-cloud
titre: "Comment choisis-tu le plan d'adressage de VPC qui devront être reliés ?"
niveau: 4
tags: [cloud, vpc, cidr, kubernetes]
verifie: docs
---

## Ce que l'intervieweur cherche

C'est une question d'architecture. Le jury attend une méthode : un registre central des
plages, aucun recouvrement entre tout ce qui sera relié un jour, de la marge pour grandir,
et une place prévue pour les Pods et les Services Kubernetes. Celui qui répond
« 10.0.0.0/16 pour chaque VPC, c'est la valeur par défaut » décrit l'incident qu'on lui
demandera de réparer dans deux ans.

## Réponse en 30 secondes

Je pars d'un registre unique qui découpe un grand bloc privé, par exemple 10.0.0.0/8, en
plages par région et par environnement, sans aucun recouvrement avec les réseaux de
l'entreprise et des partenaires. Un recouvrement interdit le peering : AWS refuse
d'appairer deux VPC dont un seul bloc CIDR, même secondaire, se chevauche. Je dimensionne
large, parce qu'on ne redimensionne pas un bloc existant, on en ajoute. Je réserve la place
des Pods, qui prennent chacun une adresse du VPC avec le CNI d'AWS, ou d'une plage
secondaire chez GKE. Et je garde des plages non routées, comme 100.64.0.0/10, pour ce qui
n'a pas besoin d'être joint de l'extérieur.

## Comprendre

Prends le cas classique. Une équipe crée trois VPC avec la plage des exemples de la documentation,
10.0.0.0/16, en développement, en préproduction et en production. Un an plus tard, il faut
relier la production au centre de données de l'entreprise, lui-même en 10.0.0.0/12, puis
la préproduction à la production pour une migration. Aucun de ces liens n'est possible sans
traduction d'adresses, parce que chaque destination existe des deux côtés : un routeur ne
peut pas savoir lequel des deux 10.0.3.7 on veut joindre.

La documentation d'AWS est explicite. Un peering de VPC est refusé si les blocs IPv4 ou IPv6
des deux VPC se recouvrent, même partiellement, et même si un seul des blocs secondaires
est en cause. Un bloc existant ne se redimensionne pas : on peut seulement en associer
d'autres, de /16 à /28, sous des restrictions qui dépendent du bloc principal. La plage
choisie le premier jour vit donc aussi longtemps que le VPC.

```diagram
type: blocks
caption: Un plan tiré d'un registre unique. Les plages routées ne se recouvrent nulle part ; la plage des Pods, non routée, peut se répéter seulement entre VPC qui ne se parlent pas en direct.
nodes:
  - {id: dc, label: centre de données, sub: "10.0.0.0/12 (existant)", at: [1, 1], style: ext}
  - {id: reg, label: registre IPAM, sub: "10.0.0.0/8 découpé", at: [2, 1], style: store}
  - {id: prod, label: VPC production, sub: "10.32.0.0/16", at: [1, 2], style: accent}
  - {id: stg, label: VPC préproduction, sub: "10.33.0.0/16", at: [2, 2]}
  - {id: dev, label: VPC développement, sub: "10.34.0.0/16", at: [3, 2]}
  - {id: pods, label: "Pods (bloc secondaire)", sub: "100.64.0.0/16, non routé", at: [1, 3]}
  - {id: svc, label: Services Kubernetes, sub: "virtuels, hors VPC", at: [2, 3], style: muted}
edges:
  - reg -- dc
  - reg -> prod
  - reg -> stg
  - reg -> dev
  - prod -- pods
```

La méthode tient en quatre règles. La première est un registre unique, un tableur au pire,
un outil d'IPAM au mieux, où chaque plage a un propriétaire. On y inscrit aussi ce qu'on ne
contrôle pas : le réseau de l'entreprise, celui des VPN de partenaires, et les plages que le
fournisseur utilise lui-même, comme 172.17.0.0/16 qu'AWS déconseille pour cette raison.

La deuxième règle est l'alignement hiérarchique. On découpe le bloc par région, puis par
environnement, en blocs alignés. Chaque région peut alors être annoncée en un seul agrégat
vers le centre de données, et une table de routage reste lisible.

La troisième règle est la marge. AWS retire cinq adresses par sous-réseau, et chaque Pod
consomme une adresse du sous-réseau avec le CNI d'AWS. Chez GKE, chaque nœud reçoit par
défaut un /24 de la plage secondaire des Pods pour 110 Pods au plus, donc un cluster de
900 nœuds demande 230 400 adresses pour ses Pods. Un /16 qui paraissait immense le premier
jour ne l'est plus.

La quatrième règle sépare ce qui doit être routé de ce qui ne doit pas l'être. Les
adresses des Services Kubernetes sont virtuelles : kubeadm prend 10.96.0.0/12 par défaut,
et la documentation de `kube-apiserver` exige qu'elle ne recouvre aucune plage attribuée
aux nœuds ni aux Pods. Elle a sa place dans le registre, même si elle n'existe dans aucun
VPC. Les Pods, eux,
peuvent vivre dans une plage secondaire non routée, que la documentation d'EKS conseille de
prendre dans 100.64.0.0/10. Comme elle se répète d'un VPC à l'autre, le trafic des Pods
vers l'extérieur du VPC passe alors par une traduction d'adresses, par exemple une
passerelle NAT privée.

## Idée reçue

« On pourra toujours renuméroter plus tard. » Renuméroter un VPC veut dire recréer ses
sous-réseaux, donc déplacer chaque instance, équilibreur et base, et mettre à jour toutes
les règles et tous les pare-feu qui citent les anciennes adresses. Une passerelle NAT
privée peut relier deux réseaux qui se recouvrent, mais elle ajoute un composant, un coût
et une traduction dans chaque trace. Le plan d'adressage est l'une des rares décisions
qu'on ne corrige presque jamais.

## Relances probables

- **Pourquoi ne pas donner un /8 à chaque VPC pour être tranquille ?** Parce qu'AWS
  limite un bloc de VPC à un /16, et parce qu'un bloc trop large recouvre tôt ou tard un
  réseau qu'il faudra joindre. La marge se prend en réservant des blocs alignés voisins.
- **Comment découper la plage d'un VPC en sous-réseaux ?** Du plus grand au plus petit,
  chaque bloc aligné sur sa taille, avec la méthode de [[adr-vlsm]].
- **Que faire quand un sous-réseau de Pods est déjà plein ?** Ajouter un bloc secondaire,
  passer en délégation de préfixes ou en IPv6 ; les causes et les sorties sont dans
  [[adr-epuisement-ipv4]].

## Ce qui distingue une réponse senior

Un senior traite la plage d'adresses comme une ressource partagée avec un processus
d'attribution, pas comme un paramètre de module Terraform. Il sait que le recouvrement se
découvre au pire moment, lors d'une acquisition, d'un partenariat ou d'un plan de reprise,
et il garde une réserve non attribuée dans chaque région. Il inscrit aussi les plages
Kubernetes au registre au même titre que celles du VPC, puisque la plage des Services ne
doit recouvrir ni les nœuds ni les Pods. Enfin, il regarde IPv6 comme une sortie réelle :
AWS attribue à chaque VPC un /56 qu'il choisit lui-même dans ses propres plages, ce qui
supprime le problème du recouvrement.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html — Amazon VPC Peering, « VPC peering basics », section sur les blocs qui se recouvrent : aucun peering si un seul bloc IPv4 ou IPv6 se chevauche, même parmi plusieurs blocs.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-cidr-blocks.html#add-cidr-block-restrictions — Amazon VPC, « VPC CIDR blocks », restrictions d'association : tailles de /16 à /28, bloc non redimensionnable, blocs secondaires permis selon le bloc principal, avertissement sur 172.17.0.0/16.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html — Amazon VPC, « Subnet CIDR blocks » : les cinq adresses réservées par sous-réseau.
- #link https://docs.cloud.google.com/kubernetes-engine/docs/concepts/alias-ips — GKE, « VPC-native clusters » : un /24 par nœud par défaut pour 110 Pods, et l'exemple de 900 nœuds qui demandent 230 400 adresses.
- #link https://kubernetes.io/docs/reference/config-api/kubeadm-config.v1beta4/ — kubeadm Configuration (v1beta4), champ `serviceSubnet` : 10.96.0.0/12 par défaut.
- #link https://docs.aws.amazon.com/eks/latest/best-practices/custom-networking.html — Amazon EKS Best Practices, « Custom Networking » : Pods dans un bloc secondaire 100.64.0.0/16 non routé, et passerelle NAT privée pour relier des plages qui se recouvrent.
- #link https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/ — kube-apiserver, option `--service-cluster-ip-range` : la plage des Services ne doit recouvrir aucune plage attribuée aux nœuds ou aux Pods.
