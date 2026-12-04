---
id: vpn-cloud-hybride
titre: "VPN, interconnexion dédiée ou peering : comment relier un datacenter au cloud ?"
niveau: 4
tags: [hybride, direct-connect, interconnect, macsec]
verifie: docs
---

## Ce que l'intervieweur cherche

C'est une question d'architecture : le jury veut voir des critères chiffrés, pas une
préférence. Débit, latence et stabilité, délai de mise en place, redondance, chiffrement :
chaque option gagne sur certains et perd sur d'autres. La réponse qui inquiète affirme
qu'une liaison dédiée est « sécurisée parce que privée », ou choisit sans parler de
redondance.

## Réponse en 30 secondes

Le VPN IPsec passe par Internet : il se crée sans travaux physiques, il est chiffré, mais son débit
est plafonné, 1,25 Gbit/s par tunnel standard chez AWS, et sa latence suit celle
d'Internet. L'interconnexion dédiée, Direct Connect chez AWS ou Dedicated Interconnect
chez Google, est un port physique de 10, 100 ou 400 Gbit/s dans un centre
d'hébergement : débit élevé et chemin fixe, mais un brassage physique à commander, et pas
de chiffrement par défaut. On chiffre alors avec MACsec sur le lien ou un VPN IPsec par
dessus. La redondance se conçoit dans tous les cas : deux tunnels, ou plusieurs liens dans
plusieurs sites, et souvent un VPN en secours d'une interconnexion.

## Comprendre

Prends une entreprise qui veut relier son datacenter à un VPC. La première question est
le volume : une sauvegarde nocturne de plusieurs téraoctets ou une base répliquée en
continu ne tient pas dans un tunnel. La deuxième est la stabilité : une application
bavarde entre le datacenter et le cloud souffre d'une latence qui varie avec Internet. La
troisième est le délai : un VPN se crée depuis la console, alors qu'un lien physique
demande un équipement dans un centre d'hébergement, une lettre d'autorisation du
fournisseur et un câble de brassage commandé à l'hébergeur.

| Critère | VPN IPsec géré | Interconnexion dédiée |
|---|---|---|
| Chemin | Internet public | lien physique privé vers le fournisseur |
| Débit | 1,25 Gbit/s par tunnel standard chez AWS, plus par ECMP ou tunnels larges | ports de 10, 100 ou 400 Gbit/s, agrégeables |
| Latence | celle d'Internet, variable | stable, chemin fixe |
| Chiffrement | IPsec, toujours | aucun par défaut ; MACsec ou IPsec par-dessus |
| Mise en place | logicielle, depuis la console | brassage physique dans un centre d'hébergement |
| Redondance | deux tunnels par connexion | plusieurs liens, plusieurs sites |

Le VPN géré a pour lui la simplicité et le chiffrement. Chez AWS, une connexion a deux
tunnels dans deux zones ; chez Google, HA VPN offre une disponibilité de 99,99 % dans les
topologies prévues. Ses limites tiennent au transport : le débit par tunnel est plafonné,
la MTU est réduite à 1446 octets chez AWS, et la latence dépend des opérateurs traversés.

L'interconnexion dédiée change de nature. Direct Connect propose des ports de 1, 10, 100
et 400 Gbit/s ; Dedicated Interconnect, des circuits de 10, 100 ou 400 Gbit/s, jusqu'à huit
par connexion. Quand on ne peut pas rejoindre le fournisseur dans un centre d'hébergement,
une offre via un opérateur partenaire, Partner Interconnect ou une connexion hébergée,
apporte le lien jusqu'à soi. Le trafic ne traverse plus Internet, d'où une latence
stable.

Privé ne veut pas dire chiffré. La documentation d'AWS le dit sans détour : Direct Connect
ne chiffre pas le trafic en transit par défaut. Deux parades existent. MACsec chiffre au
niveau 2 le lien entre ton routeur et l'équipement d'AWS, en AES-GCM à 256 bits, sur
certains ports dédiés de 10, 100 et 400 Gbit/s ; il protège ce lien, pas le chemin de bout
en bout. L'autre parade monte un VPN IPsec par-dessus l'interconnexion : chiffrement de
bout en bout, mais on retrouve le plafond de débit des tunnels.

La redondance ne s'improvise pas. AWS décrit des modèles : la résilience maximale vise une
disponibilité de 99,99 %, la haute résilience 99,9 %, et le modèle de développement
accepte deux connexions sur deux équipements d'un même site. Une architecture courante combine une interconnexion pour le
débit et un VPN de secours, que BGP active si le lien tombe, voir
[[vpn-routage-dynamique-tunnels]].

Le mot peering désigne autre chose : l'échange de routes publiques avec le réseau du
fournisseur, pour joindre ses services publics. Google recommande Cloud Interconnect
plutôt que ses offres de peering direct pour joindre les VPC.

## Relances probables

**Pourquoi ne pas tout faire en VPN ?** Pour un débit de quelques gigabits stable et une
latence prévisible, le VPN sur Internet ne suffit pas ; il reste idéal pour démarrer, pour
les petits sites et en secours.

**MACsec suffit-il pour une exigence de chiffrement de bout en bout ?** Non, il protège le
lien entre ton routeur et le point de présence ; au-delà, c'est le réseau du fournisseur.
Pour du bout en bout, IPsec ou TLS au niveau applicatif.

**Comment la bascule entre lien dédié et VPN se fait-elle ?** Par BGP : les deux chemins
annoncent les mêmes préfixes, et on préfère le lien dédié. Les mécanismes IPsec sont dans
[[vpn-ipsec]].

## Ce qui distingue une réponse senior

Un senior part des exigences chiffrées : débit soutenu, latence tolérée, disponibilité
cible et délai. Il sait qu'un lien physique dépend d'un brassage commandé à un tiers et prévoit
un VPN en attendant. Il traite le chiffrement d'une liaison dédiée comme une décision
explicite, et il teste la bascule en coupant le lien principal.

## Sources

- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNTunnels.html — AWS Site-to-Site VPN, Tunnel options : deux tunnels dans deux zones, 1,25 Gbit/s par tunnel standard, 5 Gbit/s en tunnel large.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html — AWS Site-to-Site VPN quotas : MTU de 1446 octets, ECMP sur Transit Gateway.
- #link https://docs.aws.amazon.com/directconnect/latest/UserGuide/dedicated_connection.html — AWS Direct Connect, Dedicated connections : ports de 1, 10, 100 et 400 Gbit/s, lettre d'autorisation LOA-CFA pour commander le brassage.
- #link https://docs.aws.amazon.com/directconnect/latest/UserGuide/encryption-in-transit.html — AWS Direct Connect, Encryption : pas de chiffrement en transit par défaut ; VPN IPsec par-dessus ou MACsec.
- #link https://docs.aws.amazon.com/directconnect/latest/UserGuide/MACsec.html — AWS Direct Connect, MAC Security : chiffrement de niveau 2 point à point sur des ports dédiés de 10, 100 et 400 Gbit/s, clés de 256 bits.
- #link https://docs.aws.amazon.com/directconnect/latest/UserGuide/resiliency_toolkit.html — AWS Direct Connect Resiliency Toolkit : modèles de résilience maximale à 99,99 %, haute à 99,9 %, et développement.
- #link https://cloud.google.com/network-connectivity/docs/interconnect/concepts/dedicated-overview — Google Cloud, Dedicated Interconnect overview : circuits de 10, 100 ou 400 Gbit/s, jusqu'à huit par connexion.
- #link https://cloud.google.com/network-connectivity/docs/vpn/concepts/overview — Google Cloud VPN overview : HA VPN et son SLA de 99,99 % selon la topologie.
- #link https://cloud.google.com/network-connectivity/docs/how-to/choose-product — Google Cloud, Choosing a Network Connectivity product : Dedicated et Partner Interconnect, Cloud Interconnect recommandé plutôt que le peering direct.
