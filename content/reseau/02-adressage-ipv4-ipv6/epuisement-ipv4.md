---
id: adr-epuisement-ipv4
titre: "Plus d'adresses IPv4 dans un sous-réseau cloud : quelles causes, et quelles sorties ?"
niveau: 5
tags: [cloud, eks, ipv4, vpc-cni]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury décrit un cluster EKS dont les nouveaux Pods restent bloqués alors que les nœuds
ont du processeur et de la mémoire. Il veut que tu penses au sous-réseau vide, que tu
expliques pourquoi il se vide plus vite que prévu, et que tu classes les sorties par coût et
par délai. Celui qui propose seulement « agrandir le sous-réseau » ignore qu'on ne le peut
pas.

## Réponse en 30 secondes

Avec le CNI d'AWS, chaque Pod reçoit une vraie adresse du sous-réseau, et le CNI en
réserve d'avance une réserve chaude par nœud, par défaut une interface réseau entière. Il
faut ajouter les cinq adresses que retire AWS dans chaque sous-réseau. Un /24 se vide donc
avec quelques nœuds bien remplis. Un sous-réseau ne s'agrandit pas. Les sorties, de la plus
rapide à la plus structurante : réduire la réserve chaude, ajouter des sous-réseaux tirés
d'un bloc secondaire du VPC, souvent dans 100.64.0.0/10 avec le custom networking, passer
en délégation de préfixes /28 pour la densité, et à terme passer le cluster en IPv6.

## Comprendre

Pars de l'exemple chiffré de la documentation d'AWS. Trois nœuds c5.large, chacun limité à
trois interfaces réseau de dix adresses, viennent de démarrer avec seulement deux Pods
CoreDNS. Le CNI consomme déjà 50 adresses du sous-réseau, dont 43 dorment dans la réserve
chaude. Sur un /24, qui n'offre que 251 adresses après les cinq réservées, trois nœuds
presque vides en ont pris un cinquième.

Le mécanisme vient du mode par défaut du CNI d'AWS, appelé mode des adresses secondaires.
Une ENI, Elastic Network Interface, est une carte réseau virtuelle attachée à une instance,
qui porte une adresse principale et un nombre limité d'adresses secondaires selon le type
d'instance. Le CNI attribue à chaque Pod une adresse secondaire. Pour démarrer les Pods vite,
son démon `ipamd` garde des adresses prêtes : par défaut, dès qu'un Pod prend une adresse de
la première ENI, il attache une ENI de plus, avec toutes ses adresses, qui restent
réservées même sans Pod. Une adresse libérée par un Pod passe en outre trente secondes en
quarantaine avant d'être réutilisée.

```diagram
type: blocks
caption: "Où partent les adresses d'un /24 avec le CNI d'AWS en mode par défaut, d'après l'exemple de la documentation : trois nœuds, deux Pods, 50 adresses consommées."
nodes:
  - {id: sub, label: "sous-réseau /24", sub: "256 adresses", at: [1, 1], style: store}
  - {id: aws, label: réservées par AWS, sub: "5 adresses : .0 .1 .2 .3 .255", at: [2, 1], style: muted}
  - {id: n1, label: "nœud 1 : 2 ENI", sub: "20 adresses, 1 Pod", at: [2, 2]}
  - {id: n2, label: "nœud 2 : 2 ENI", sub: "20 adresses, 1 Pod", at: [3, 2]}
  - {id: n3, label: "nœud 3 : 1 ENI", sub: "10 adresses, 0 Pod", at: [4, 2]}
  - {id: warm, label: "réserve chaude, répartie sur les 3 nœuds", sub: "43 adresses sans Pod", at: [2, 3], w: 3, style: accent}
groups:
  - {label: "50 adresses consommées", from: [2, 2], to: [4, 3]}
edges:
  - sub -> aws
  - sub -> n1
  - n1 -- warm
  - n2 -- warm
  - n3 -- warm
```

Le symptôme se lit dans le cluster plutôt que dans le VPC. Les nouveaux Pods ne
démarrent pas, alors que les nœuds ont des ressources libres, parce que le CNI n'obtient
plus d'adresse du sous-réseau. En mode préfixe, ses journaux contiennent par exemple
`failed to allocate a private IP/Prefix address: InsufficientCidrBlocks`.

La première sortie ne demande aucune modification d'architecture. Les variables
`WARM_ENI_TARGET`, `WARM_IP_TARGET` et `MINIMUM_IP_TARGET` règlent la taille de la réserve
chaude. AWS prévient que c'est une solution temporaire : une réserve trop petite multiplie
les appels à l'API d'EC2, qui peuvent être limités, et ralentit le démarrage des Pods.

La deuxième sortie ajoute de l'espace. Un bloc de VPC ne se redimensionne pas, mais on peut
associer des blocs secondaires et y créer de nouveaux sous-réseaux. Le custom networking du
CNI place alors les Pods dans ces sous-réseaux, décrits par des objets `ENIConfig`. AWS
recommande d'y prendre 100.64.0.0/10, l'espace partagé de la RFC 6598, moins susceptible
d'être déjà utilisé dans le réseau de l'entreprise. Les Pods y sont non routés depuis
l'extérieur du VPC, et leur trafic sortant est traduit.

La troisième sortie est la délégation de préfixes. Le CNI attache à l'ENI des préfixes /28,
seize adresses chacun, au lieu d'adresses une par une. La densité de Pods par nœud augmente
et les appels à l'API diminuent. Le piège est qu'un /28 doit être contigu et aligné : un
sous-réseau morcelé par des adresses secondaires éparpillées renvoie l'erreur
`InsufficientCidrBlocks` alors qu'il reste des adresses libres. Les réservations de plages
dans le sous-réseau évitent ce morcellement.

La quatrième sortie supprime le problème : un cluster EKS en IPv6. Pods et Services y
reçoivent des adresses IPv6, et le CNI traduit vers l'adresse IPv4 du nœud ce qui doit
encore sortir en IPv4.

## Idée reçue

« Il reste 40 adresses libres dans le sous-réseau, donc la délégation de préfixes va
fonctionner. » Un préfixe /28 exige seize adresses contiguës, alignées sur un multiple de
seize. Quarante adresses éparpillées entre des adresses déjà prises peuvent ne contenir
aucun /28 entier. C'est l'erreur `InsufficientCidrBlocks` que décrit AWS, et la raison
pour laquelle il conseille un sous-réseau neuf ou une réservation de plage avant de
basculer.

## Relances probables

- **Pourquoi ne pas simplement agrandir le sous-réseau ?** Parce qu'un bloc CIDR, de VPC
  ou de sous-réseau, ne se redimensionne pas : on ajoute un bloc secondaire et de nouveaux
  sous-réseaux, ce que le plan de [[adr-plan-adressage-cloud]] doit prévoir dès le départ.
- **Que coûte un sous-réseau /28 dans un VPC ?** 16 adresses dont 11 utilisables, puisque
  AWS en réserve cinq, comme le rappelle [[adr-calcul-sous-reseau]].
- **Les Pods dans 100.64.0.0/10 posent-ils un problème pour un peering ?** Oui si le VPC
  voisin utilise la même plage : AWS refuse un peering dès qu'un bloc se recouvre, même
  secondaire. Les plages non routées répétées se relient par traduction, par exemple une
  passerelle NAT privée.

## Ce qui distingue une réponse senior

Un senior chiffre avant de choisir. Il calcule la consommation réelle par nœud,
adresses des Pods plus réserve chaude plus adresses principales des ENI, et la multiplie
par la taille maximale du groupe de nœuds pendant un déploiement, quand anciens et
nouveaux Pods coexistent. Il distingue l'urgence, régler la réserve chaude pour respirer
une semaine, de la correction, un bloc secondaire et des sous-réseaux dédiés aux Pods. Il
sait que la délégation de préfixes se prépare, sur un sous-réseau neuf ou réservé, et que
la bascule demande de nouveaux groupes de nœuds plutôt qu'un remplacement progressif. Et il
présente IPv6 comme la sortie durable, avec ses conséquences : Services en IPv6 seulement,
et une traduction pour le trafic qui doit encore sortir en IPv4.

## Sources

- #link https://docs.aws.amazon.com/eks/latest/best-practices/vpc-cni.html — Amazon EKS Best Practices, « Amazon VPC CNI » : le mode des adresses secondaires par défaut, l'ENI chaude attachée dès le premier Pod, la quarantaine de trente secondes et l'exemple des trois c5.large qui consomment 50 adresses.
- #link https://docs.aws.amazon.com/eks/latest/best-practices/ip-opt.html — Amazon EKS Best Practices, « Optimizing IP Address Utilization » : réserve chaude d'une ENI entière par défaut, réglages temporaires, blocs secondaires en 100.64.0.0/10 et custom networking.
- #link https://docs.aws.amazon.com/eks/latest/best-practices/prefix-mode-linux.html — Amazon EKS Best Practices, « Prefix Mode for Linux » : préfixes /28 de seize adresses, contigus, erreur `InsufficientCidrBlocks` d'un sous-réseau morcelé, réservations de plages.
- #link https://docs.aws.amazon.com/eks/latest/userguide/cni-increase-ip-addresses.html — Amazon EKS User Guide, « Assign more IP addresses to Amazon EKS nodes with prefixes » : la délégation de préfixes et la recommandation de nouveaux groupes de nœuds pour la transition.
- #link https://docs.aws.amazon.com/eks/latest/userguide/cni-ipv6.html — Amazon EKS User Guide, « Learn about IPv6 addresses to clusters, Pods, and services » : Services en IPv6 seulement, et traduction vers l'adresse IPv4 principale du nœud pour le trafic IPv4 sortant.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html — Amazon VPC, « Subnet CIDR blocks » : les cinq adresses réservées par sous-réseau.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/subnet-cidr-reservation.html — Amazon VPC, « Subnet CIDR reservations » : réserver une plage d'un sous-réseau pour les préfixes.
