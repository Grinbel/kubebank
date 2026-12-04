---
id: cld-architecture-multi-vpc
titre: "Comment concevrais-tu le réseau de trente comptes répartis sur trois régions ?"
niveau: 5
tags: [architecture, transit, adressage, inspection]
verifie: docs
---

## Ce que l'intervieweur cherche

C'est une question de conception : le jury écoute l'ordre des décisions et les arbitrages
chiffrés, pas un schéma récité. Il attend le plan d'adressage d'abord, puis le transit, la
sortie, l'inspection et le DNS, chacun avec son coût. La réponse qui inquiète commence par
« un VPC par compte, tous appairés entre eux ».

## Réponse en 30 secondes

Je commence par un plan d'adressage sans chevauchement, découpé par région puis par
environnement, géré dans un outil comme IPAM. Chaque région a une Transit Gateway dans un
compte réseau central, et les Transit Gateways des trois régions sont reliées par peering.
Des tables de routage séparent la production du reste. La sortie Internet IPv4 est
centralisée dans un VPC de sortie avec des passerelles NAT par zone, sauf pour les gros
volumes. L'inspection passe par un VPC de sécurité avec le mode appliance activé. Le DNS
repose sur des zones privées partagées et des Resolver endpoints centraux, et les
endpoints d'interface sont regroupés dans un VPC partagé.

## Comprendre

Prends une entreprise avec trente comptes : dix applications, chacune en production, en
préproduction et en développement, sur trois régions. La première décision est
l'adressage, parce qu'elle est la seule irréversible : deux VPC dont les plages se
recouvrent ne peuvent jamais être appairés, et une route vers une plage ne peut désigner
qu'un seul VPC. On réserve par exemple un /12 par région dans
10.0.0.0/8, découpé en un bloc par environnement, puis un /20 ou un /19 par VPC, assez
grand pour des Pods qui prennent des adresses du VPC. Un service comme Amazon VPC IPAM
attribue et suit ces plages, ce qui évite le tableur.

```diagram
type: blocks
caption: Une Transit Gateway par région, des VPC applicatifs en étoile, et les services partagés au centre ; les régions se relient par peering de Transit Gateways.
nodes:
  - {id: app1, label: VPC prod app A, sub: "10.16.0.0/20", at: [1, 1]}
  - {id: app2, label: VPC dev app A, sub: "10.24.0.0/20", at: [1, 2]}
  - {id: app3, label: VPC prod app B, sub: "10.16.16.0/20", at: [1, 3]}
  - {id: tgw, label: Transit Gateway, sub: "tables prod et non-prod", at: [2, 2], style: accent}
  - {id: egress, label: VPC de sortie, sub: "NAT par zone", at: [3, 1]}
  - {id: insp, label: VPC d'inspection, sub: "pare-feu, mode appliance", at: [3, 2]}
  - {id: shared, label: VPC services, sub: "endpoints, Resolver", at: [3, 3]}
  - {id: tgw2, label: Transit Gateways, sub: "autres régions", at: [2, 3], style: ext}
edges:
  - app1 -> tgw
  - app2 -> tgw
  - app3 -> tgw
  - tgw -> egress: 0.0.0.0/0
  - tgw -> insp
  - tgw -> shared
  - tgw <-> tgw2: peering
```

Le transit vient ensuite. Avec trente VPC, un maillage de peerings demanderait 435 liens ;
une Transit Gateway par région, partagée depuis un compte réseau, ramène chaque VPC à un
attachement. Ses tables de routage font la segmentation : les VPC de production sont
associés à une table qui ne connaît pas ceux de développement, et une route vers un trou
noir interdit les échanges non voulus. Les trois Transit Gateways se relient par peering
entre régions ; ce peering n'accepte que des routes statiques, ce qui oblige à des blocs
régionaux propres. AWS Cloud WAN propose la même chose sous forme de réseau global géré
par une politique, une option quand le nombre de régions grandit.

La sortie Internet est un arbitrage de coût. Une passerelle NAT dans chacun des trente VPC
se paie trente fois à l'heure, dans chaque zone. La centraliser dans un VPC de sortie
réduit ce coût fixe, mais ajoute les frais de traitement de la Transit Gateway sur chaque
gigaoctet. AWS le dit : pour un VPC qui envoie d'énormes volumes, garder une passerelle NAT
locale peut coûter moins cher. On route chaque zone vers la passerelle NAT de sa zone pour
éviter le trafic entre zones. En IPv6, la sortie se fait plutôt localement, par une
passerelle Internet de sortie seule dans chaque VPC.

L'inspection centrale place un pare-feu, AWS Network Firewall ou des appliances derrière
un Gateway Load Balancer, dans un VPC de sécurité sur le chemin du trafic entre VPC et
vers le site. Un pare-feu avec état doit voir l'aller et le retour d'une même connexion ;
le mode appliance de la Transit Gateway garantit que les deux sens empruntent la même zone,
donc la même appliance.

Le DNS et les endpoints suivent le même principe de centre partagé. Des zones hébergées
privées s'associent aux VPC de tous les comptes, des Resolver endpoints entrants et
sortants dans le compte réseau portent le DNS hybride, et leurs règles de transfert se
partagent entre comptes. Les endpoints d'interface, payés à l'heure par zone, se regroupent
dans un VPC de services joint par la Transit Gateway au lieu d'être recréés trente fois.

## Idée reçue

« Centraliser la sortie Internet est toujours moins cher. » La centralisation économise
des passerelles NAT, mais chaque gigaoctet traverse alors la Transit Gateway, facturé en
plus du traitement NAT. Pour un VPC à fort volume sortant, une passerelle NAT locale
revient moins cher ; le bon choix se calcule par VPC à partir du volume réel.

## Relances probables

- **Pourquoi pas un seul grand VPC partagé entre comptes ?** Le partage de VPC est une
  vraie option : les comptes participants déploient dans des sous-réseaux partagés, ce qui
  économise des adresses et supprime le transit entre eux ; l'isolement repose alors sur les
  groupes de sécurité et les NACL.
- **Comment garantir la symétrie à travers le pare-feu central ?** Avec le mode appliance
  sur l'attachement du VPC d'inspection.
- **Comment éviter que deux équipes prennent la même plage ?** Par une attribution
  centrale dans IPAM, avant la création de chaque VPC, voir [[cld-vpc]].

## Ce qui distingue une réponse senior

Un senior chiffre. Il met en regard le coût horaire de trente passerelles NAT et le coût
au gigaoctet de la Transit Gateway pour le volume réel de chaque application, et il garde
la décision réversible VPC par VPC. Il prévoit les quotas qui mordront : 5 000 attachements
par Transit Gateway, 100 Gbit/s par attachement de VPC et par zone, 50 peerings de Transit
Gateways. Il sépare les responsabilités : l'équipe réseau possède le compte réseau, les
Transit Gateways, IPAM et le DNS, les équipes applicatives possèdent leurs VPC et leurs
groupes de sécurité. Il nomme enfin le point qu'on oublie, la reprise : une Transit Gateway
est régionale, et la perte d'une région doit avoir été testée.

## Sources

- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/vpc-peering.html — Livre blanc AWS multi-VPC, VPC peering : un maillage de n VPC demande n(n-1)/2 peerings et devient ingérable à grande échelle.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/using-nat-gateway-for-centralized-egress.html — Using the NAT gateway for centralized IPv4 egress : VPC de sortie, route vers le trou noir entre VPC, passerelle NAT par zone, et surcoût de traitement Transit Gateway qui peut rendre une passerelle locale moins chère.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/centralized-egress-to-internet.html — Centralized egress to internet : sortie IPv6 par une passerelle de sortie seule, décentralisée ou centralisée.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/using-gwlb-with-tg-for-cns.html — Using Gateway Load Balancer with Transit Gateway : VPC de sécurité central et mode appliance pour la symétrie des flux.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/amazon-vpc-sharing.html — VPC sharing : sous-réseaux partagés entre comptes, isolement par groupes de sécurité et NACL, meilleure utilisation des adresses.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/dns.html — DNS : zones privées associées à plusieurs VPC, comptes et régions, et DNS hybride par Resolver endpoints.
- #link https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html — How AWS Transit Gateway works : routeur régional, tables, mode appliance, et routes statiques seulement sur les attachements de peering.
- #link https://docs.aws.amazon.com/vpc/latest/tgw/transit-gateway-quotas.html — AWS Transit Gateway quotas : 5 000 attachements, 50 attachements de peering, 100 Gbit/s par attachement de VPC et par zone.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/aws-cloud-wan.html — AWS Cloud WAN : un réseau global dont la segmentation se définit par une politique.
- #link https://docs.aws.amazon.com/vpc/latest/ipam/what-it-is-ipam.html — What is IPAM : planifier, suivre et surveiller les adresses IP des charges AWS.
