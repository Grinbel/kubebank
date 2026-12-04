---
id: cld-peering-transit
titre: "Peering de VPC ou Transit Gateway : quand passer de l'un à l'autre ?"
niveau: 3
tags: [vpc, peering, transit, routage]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury teste deux propriétés du peering que l'on découvre souvent en production : il
n'est pas transitif et il refuse les plages qui se chevauchent. Il attend ensuite le
critère de bascule vers un routeur central. La réponse qui inquiète est « on appaire A
avec B et B avec C, donc A joint C ».

## Réponse en 30 secondes

Un peering relie deux VPC un à un, et chaque côté ajoute une route vers la plage de
l'autre. Il n'est pas transitif : si A est appairé à B et à C, B ne joint
pas C à travers A. Il refuse aussi deux VPC dont les plages se chevauchent. Avec n VPC qui
doivent tous se parler, il faut n fois n moins un divisé par deux peerings et autant de
routes à tenir. La Transit Gateway est un routeur régional : chaque VPC s'y attache une
fois, et ses tables de routage décident qui joint qui. On bascule quand le maillage devient
ingérable, ou dès qu'on veut segmenter ou inspecter le trafic au centre. Elle se paie à
l'attachement et au gigaoctet.

## Comprendre

Prends trois VPC : A en 10.0.0.0/16, B en 10.1.0.0/16, C en 10.2.0.0/16. A est appairé à
B et à C. Une instance de B envoie un paquet vers 10.2.0.10. La table de B a une route vers
10.0.0.0/16 par le peering A-B, mais aucune vers 10.2.0.0/16. Même si tu ajoutais dans B
une route vers C par le peering A-B, AWS ne ferait pas transiter le paquet par A : le
peering ne livre que le trafic destiné au VPC d'en face. C'est la non-transitivité, et elle
vaut aussi pour la sortie : B ne peut pas emprunter la passerelle Internet, la passerelle
NAT ou le VPN de A à travers le peering.

```diagram
type: blocks
caption: À gauche, le peering ne relie que des paires ; à droite, la Transit Gateway route entre tous ses attachements.
nodes:
  - {id: b, label: VPC B, sub: "10.1.0.0/16", at: [1, 1]}
  - {id: a, label: VPC A, sub: "10.0.0.0/16", at: [1, 2]}
  - {id: c, label: VPC C, sub: "10.2.0.0/16", at: [1, 3]}
  - {id: tgw, label: Transit Gateway, sub: "table de routage", at: [3, 2], style: accent}
  - {id: x, label: VPC X, sub: "10.10.0.0/16", at: [4, 1]}
  - {id: y, label: VPC Y, sub: "10.11.0.0/16", at: [4, 2]}
  - {id: z, label: VPC Z, sub: "10.12.0.0/16", at: [4, 3]}
edges:
  - a <-> b: peering
  - a <-> c: peering
  - tgw <-> x
  - tgw <-> y
  - tgw <-> z
```

Le chevauchement est l'autre mur. Deux VPC ne peuvent pas être appairés si une seule de
leurs plages IPv4 ou IPv6 se recouvre, même si tu comptais n'utiliser que les plages
distinctes. Le plan d'adressage se décide donc avant le premier VPC, pas au moment du
premier peering.

Le nombre de liens est le troisième. Avec dix VPC qui doivent tous se joindre, il faut
45 peerings, chacun avec ses routes des deux côtés. Un VPC accepte par défaut 50 peerings
actifs, extensible jusqu'à 125. Le maillage complet devient vite un tableau de routes que
plus personne ne comprend.

La Transit Gateway remplace le maillage par une étoile. Chaque VPC y crée un attachement,
et la table du VPC envoie les autres plages vers la Transit Gateway. Ses propres tables de
routage, apprises par propagation ou écrites à la main, choisissent l'attachement suivant
selon l'adresse de destination. Avec plusieurs tables, tu segmentes : la production et le
développement s'attachent au même routeur sans se voir. Le routage transitif devient
possible, y compris vers un VPN ou Direct Connect attaché au même routeur, et vers un VPC
d'inspection placé sur le chemin.

Le prix change de forme. Le transfert par peering est gratuit tant qu'il reste dans une
même zone de disponibilité, et facturé au tarif standard entre zones ou entre régions. La
Transit Gateway facture en plus chaque attachement à l'heure et chaque gigaoctet qu'elle
traite. Pour deux VPC qui échangent beaucoup de données, un peering direct reste souvent le bon choix, même dans une
architecture qui a une Transit Gateway.

## Idée reçue

« Un peering de VPC, c'est comme un VPN : tout ce qui est derrière l'autre VPC devient
joignable. » Le peering ne livre que les adresses du VPC d'en face. Le réseau sur site
relié à A par VPN, la passerelle Internet de A, ou un troisième VPC appairé à A restent
hors de portée de B.

## Relances probables

- **Deux VPC ont la même plage 10.0.0.0/16 : comment les relier ?** Pas par peering. Il
  faut renuméroter, ou passer par une traduction d'adresse privée, ou exposer seulement un
  service par PrivateLink, voir [[cld-endpoints-privatelink]].
- **Comment les noms DNS traversent-ils un peering ?** Par une option de résolution DNS du
  peering, et par des zones privées associées aux deux VPC, voir [[cld-dns-vpc]].
- **Comment concevoir le tout pour trente comptes ?** Voir [[cld-architecture-multi-vpc]].

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html — VPC peering basics : relation un à un, pas de peering transitif, refus des plages qui se chevauchent même partiellement, et pas de routage de bout en bout vers les passerelles du VPC d'en face.
- #link https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-connection-quotas.html — VPC peering quotas : 50 peerings actifs par VPC par défaut, jusqu'à 125.
- #link https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html — How AWS Transit Gateway works : un routeur régional qui choisit l'attachement suivant selon la destination, avec tables, association et propagation.
- #link https://docs.aws.amazon.com/vpc/latest/tgw/what-is-transit-gateway.html — What is AWS Transit Gateway, section « Pricing » : facturation horaire par attachement et au volume traité.
- #link https://docs.aws.amazon.com/whitepapers/latest/building-scalable-secure-multi-vpc-network-infrastructure/vpc-peering.html — Livre blanc AWS multi-VPC, VPC peering : transfert gratuit dans une même zone, maillage en n(n-1)/2 liens difficile à gérer à grande échelle, et accès sur site à refaire pour chaque VPC.
