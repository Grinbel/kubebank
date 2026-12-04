---
id: cld-vpc
titre: "Qu'est-ce qu'un VPC, et que contient-il ?"
niveau: 1
tags: [vpc, cloud, sous-reseau, routage]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais décrire un VPC comme un réseau, avec une plage d'adresses, des
sous-réseaux, des routes et des portes de sortie. La réponse qui inquiète est « c'est un
réseau privé dans le cloud », qui ne dit rien de ce qu'on y configure ni de ce qui décide
du chemin d'un paquet.

## Réponse en 30 secondes

Un VPC, pour Virtual Private Cloud, est un réseau virtuel isolé, dédié à ton compte chez un
fournisseur de cloud. Tu lui donnes une plage d'adresses IPv4 privée, par exemple
10.0.0.0/16, que tu découpes en sous-réseaux. Chez AWS, chaque sous-réseau vit dans une
seule zone de disponibilité, et c'est là que tu lances tes instances. Chaque sous-réseau
est associé à une table de routage, qui dit où envoyer le trafic : la route locale pour le
reste du VPC, puis éventuellement une passerelle Internet, une passerelle NAT, un VPN ou
un autre VPC. Les groupes de sécurité et les listes de contrôle d'accès filtrent ensuite ce
que les routes ont rendu possible.

## Comprendre

Prends un VPC créé avec la plage 10.0.0.0/16, soit 65 536 adresses. Tu y crées quatre
sous-réseaux en /24 : 10.0.1.0/24 et 10.0.2.0/24 dans la zone A, 10.0.11.0/24 et
10.0.12.0/24 dans la zone B. Une zone de disponibilité est un emplacement d'une région
conçu pour tomber en panne indépendamment des autres. Répartir les sous-réseaux entre deux
zones permet donc à l'application de survivre à la perte d'une zone, parce qu'un
sous-réseau ne peut pas s'étendre sur deux zones.

```diagram
type: blocks
caption: Un VPC est une plage d'adresses découpée en sous-réseaux par zone ; la table de routage de chaque sous-réseau décide s'il a une sortie.
nodes:
  - {id: igw, label: passerelle Internet, sub: "igw", at: [2, 1], style: ext}
  - {id: pubA, label: public zone A, sub: "10.0.1.0/24", at: [1, 2]}
  - {id: rt, label: table publique, sub: "local + 0.0.0.0/0", at: [2, 2], style: accent}
  - {id: pubB, label: public zone B, sub: "10.0.11.0/24", at: [3, 2]}
  - {id: privA, label: privé zone A, sub: "10.0.2.0/24", at: [1, 3]}
  - {id: rtp, label: table privée, sub: "local seulement", at: [2, 3], style: muted}
  - {id: privB, label: privé zone B, sub: "10.0.12.0/24", at: [3, 3]}
groups:
  - {label: "VPC 10.0.0.0/16", from: [1, 2], to: [3, 3]}
edges:
  - pubA -> rt
  - pubB -> rt
  - privA -> rtp
  - privB -> rtp
  - rt -> igw: 0.0.0.0/0
```

Les adresses d'un sous-réseau ne sont pas toutes utilisables. AWS en réserve cinq dans
chacun : l'adresse de réseau, la première suivante pour le routeur du VPC, la deuxième pour
le serveur DNS, la troisième pour un usage futur, et la dernière, l'adresse de diffusion,
parce que le VPC ne gère pas la diffusion. Un /24 offre donc 251 adresses et non 254. La
taille d'un VPC comme celle d'un sous-réseau va d'un /16 à un /28.

La table de routage est le cœur du VPC. Chaque route associe une destination à une cible :
une passerelle, une interface réseau ou une connexion. Toute table contient une route
locale pour la plage du VPC, ce qui explique que deux instances de sous-réseaux différents
se joignent sans rien configurer. Un sous-réseau sans association explicite suit la table
principale du VPC. Les autres routes ouvrent des sorties : 0.0.0.0/0 vers une passerelle
Internet, vers une passerelle NAT, vers une passerelle VPN ou vers une connexion de peering.

Les passerelles sont les portes du VPC. La passerelle Internet relie le VPC à Internet et
traduit l'adresse privée d'une instance en son adresse publique. La passerelle NAT permet
aux instances privées de sortir sans être joignables. Les passerelles VPN et les
connexions de peering relient d'autres réseaux.

Le filtrage vient en dernier. Un groupe de sécurité s'attache à l'interface d'une instance,
une liste de contrôle d'accès réseau, ou NACL, s'attache au sous-réseau. Une route rend un
chemin possible, un filtre l'autorise ou non : un diagnostic commence toujours par la route.

Google Cloud fait un choix différent sur un point qui revient en entretien : son réseau VPC,
avec ses routes et ses règles de pare-feu, est une ressource globale, et ses sous-réseaux
sont régionaux, pas liés à une zone. Le vocabulaire est le même, la portée change.

## Idée reçue

« Deux sous-réseaux d'un même VPC sont isolés tant qu'on ne les relie pas. » C'est
l'inverse : la route locale, présente dans toutes les tables, rend tout le VPC joignable d'un sous-réseau à l'autre. L'isolement entre
sous-réseaux se construit avec des groupes de sécurité et des NACL, pas avec les routes.

## Relances probables

- **Pourquoi ne pas prendre un /16 par sous-réseau ?** Parce que la plage du VPC est
  finie et que les plages de VPC destinés à être reliés ne doivent pas se chevaucher. Un
  plan d'adressage trop gourmand bloque le peering et le transit plus tard, voir
  [[cld-architecture-multi-vpc]].
- **Qu'est-ce qui rend un sous-réseau public ?** Une route vers la passerelle Internet,
  et rien d'autre : voir [[cld-public-prive]].
- **À quoi sert l'adresse .2 du VPC ?** C'est le résolveur DNS fourni par AWS, voir
  [[cld-dns-vpc]].

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/how-it-works.html — How Amazon VPC works : un VPC est un réseau virtuel dédié au compte et isolé, découpé en sous-réseaux ; les tables de routage dirigent le trafic, et un sous-réseau non associé suit la table principale.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/configure-subnets.html — Subnets for your VPC, section « Subnet basics » : un sous-réseau réside entièrement dans une seule zone de disponibilité.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html — Subnet CIDR blocks : tailles de /16 à /28, et les cinq adresses réservées dans chaque sous-réseau (réseau, routeur, DNS, usage futur, diffusion).
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-cidr-blocks.html — VPC CIDR blocks : la plage IPv4 d'un VPC va d'un /16 (65 536 adresses) à un /28.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html — Internet gateways : la passerelle Internet réalise la traduction un pour un entre adresse privée et adresse publique.
- #link https://cloud.google.com/vpc/docs/vpc — Google Cloud, VPC networks, section « Specifications » : un réseau VPC, ses routes et ses règles de pare-feu sont des ressources globales, et les sous-réseaux sont régionaux.
