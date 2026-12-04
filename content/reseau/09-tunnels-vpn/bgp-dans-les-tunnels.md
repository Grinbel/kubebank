---
id: vpn-routage-dynamique-tunnels
titre: "Pourquoi fait-on tourner BGP dans les tunnels d'un VPN géré dans le cloud ?"
niveau: 4
tags: [bgp, vpn, aws, haute-disponibilite]
verifie: docs
---

## Ce que l'intervieweur cherche

Un VPN géré, comme AWS Site-to-Site VPN, livre toujours deux tunnels, et la documentation
recommande BGP. Le jury vérifie que tu sais pourquoi : ce que BGP apporte que des routes
statiques n'ont pas, sur quelles adresses tournent les sessions, et comment on choisit le
tunnel actif. La réponse qui inquiète configure un seul tunnel en statique « parce que ça
marche ».

## Réponse en 30 secondes

Une connexion AWS Site-to-Site VPN a deux tunnels IPsec vers deux adresses publiques,
terminés dans deux zones de disponibilité, parce qu'AWS peut en couper un pour
maintenance. Pour que le trafic bascule seul, chaque tunnel porte une session BGP entre
des adresses intérieures en 169.254.0.0/16. Chaque côté annonce ses préfixes ; quand un
tunnel tombe, sa session BGP tombe aussi, ses routes disparaissent et l'autre tunnel prend
tout. On choisit le tunnel préféré avec des préfixes plus spécifiques, l'AS path ou la
local preference. Les numéros d'AS sont privés, 64512 par défaut côté AWS.

## Comprendre

Pars de ce qu'AWS fournit. Une connexion relie une passerelle client, ton routeur, à une
passerelle privée virtuelle ou à un Transit Gateway. Elle comporte deux tunnels, chacun
avec sa propre adresse publique côté AWS, et chacun terminé dans une zone de
disponibilité différente. La documentation est explicite : quand un tunnel devient
indisponible, par exemple pendant une maintenance, le trafic doit passer par l'autre.
Configurer un seul tunnel, c'est accepter des coupures planifiées par AWS.

```diagram
type: blocks
caption: Deux tunnels IPsec, deux sessions BGP. Si le tunnel 1 tombe, sa session tombe et ses routes sont retirées, donc le trafic passe par le tunnel 2.
nodes:
  - {id: lan, label: réseau du site, sub: "10.20.0.0/16", at: [1, 1], style: ext}
  - {id: cgw, label: passerelle client, sub: "ASN privé, ex. 65051", at: [2, 1], w: 1, style: accent}
  - {id: t1, label: tunnel 1, sub: "BGP sur 169.254.x.x/30, zone a", at: [3, 1]}
  - {id: t2, label: tunnel 2, sub: "BGP sur 169.254.y.y/30, zone b", at: [3, 2]}
  - {id: vgw, label: passerelle AWS, sub: "ASN 64512 par défaut", at: [4, 1]}
  - {id: vpc, label: VPC, sub: "10.0.0.0/16", at: [4, 2], style: ext}
edges:
  - lan -- cgw
  - cgw -> t1
  - cgw -> t2
  - t1 -> vgw
  - t2 -> vgw
  - vgw -- vpc
```

Avec des routes statiques, le routeur client sait que le VPC est derrière les tunnels,
mais il ne sait pas lequel est vivant. Un tunnel IPsec peut d'ailleurs rester négocié
alors que le chemin derrière ne répond plus. BGP, Border Gateway Protocol, règle les deux
problèmes : chaque session échange les préfixes joignables, et ses messages de maintien
détectent la perte du pair. Quand une session expire, les routes apprises par elle sont
retirées de la table, et seules restent celles de l'autre tunnel. AWS recommande donc un
équipement capable de BGP, parce que sa détection de vivacité assiste la bascule vers le
second tunnel ; sans BGP, il faut des contrôles de santé propres à l'équipement.

Les sessions tournent sur les adresses intérieures des tunnels. Chaque tunnel reçoit un
bloc `/30` pris dans 169.254.0.0/16, la plage locale au lien : une adresse pour AWS, une
pour toi. Ces adresses n'existent qu'à l'intérieur du tunnel, ce qui garantit que la
session BGP passe par le chemin qu'elle surveille. Les numéros d'AS, Autonomous System,
sont privés : la plage 64512 à 65534 est réservée à cet usage, et AWS donne 64512 à sa
passerelle si tu n'en choisis pas d'autre.

Reste à décider quel tunnel porte le trafic. De ton site vers AWS, tu choisis toi-même,
avec la local preference sur ton routeur. D'AWS vers ton site, la passerelle applique ses
règles : préfixe le plus spécifique d'abord, puis AS path le plus court, puis MED le plus
bas. AWS recommande d'annoncer des préfixes plus spécifiques pour orienter ce choix ;
l'allongement de l'AS path, le prepending, n'est conseillé que pour un équipement qui ne
supporte pas le routage asymétrique. Le trafic d'AWS vers le site préfère un tunnel, celui
du site vers AWS peut utiliser les deux.

Les chiffres limitent aussi la conception. Un tunnel standard monte à 1,25 Gbit/s et
140 000 paquets par seconde, et la MTU maximale est de 1446 octets. Un Transit Gateway
accepte des tunnels larges, jusqu'à 5 Gbit/s, et la répartition sur plusieurs tunnels en
ECMP, à condition d'utiliser le routage dynamique : sans BGP, pas d'ECMP. Au-delà, on
passe à une interconnexion dédiée.

## Relances probables

**Que se passe-t-il pendant une maintenance d'AWS ?** Un tunnel est remplacé, sa session
BGP tombe et le trafic passe sur l'autre ; si un seul tunnel était configuré, la coupure
dure le temps de la maintenance.

**Pourquoi une route statique gagne-t-elle sur une route BGP identique ?** La passerelle
privée virtuelle préfère les routes statiques aux routes BGP pour un même préfixe ; on ne
mélange donc pas les deux sur une connexion.

**Quelle alternative quand le débit dépasse un tunnel ?** Plusieurs connexions en ECMP
derrière un Transit Gateway, ou une interconnexion dédiée, voir [[vpn-cloud-hybride]].

## Ce qui distingue une réponse senior

Un senior chiffre le temps de bascule : il dépend des minuteries BGP de son routeur et
de la détection de pair mort d'IKE, 40 secondes par défaut chez AWS, et il les règle au
lieu de les subir. Il vérifie que le routeur client accepte le retour asymétrique, il surveille
l'état des deux tunnels plutôt que celui de la connexion, et il teste la bascule en coupant
volontairement le tunnel actif.

## Sources

- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNTunnels.html — AWS Site-to-Site VPN, Tunnel options : deux tunnels par connexion, deux adresses publiques, deux zones de disponibilité, bascule automatique, 1,25 Gbit/s par tunnel standard.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-static-dynamic.html — AWS Site-to-Site VPN, Static and dynamic routing : BGP recommandé pour sa détection de vivacité qui assiste la bascule vers le second tunnel.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/tunnel-configure.html — AWS, Tunnel options : adresses intérieures en `/30` dans 169.254.0.0/16, délai de détection de pair mort de 40 s par défaut.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-route-priority.html — AWS, Route tables and route priority : préfixe le plus spécifique, puis AS path le plus court, puis MED ; préférence des routes statiques ; prepending réservé aux équipements sans routage asymétrique.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/how_it_works.html — AWS Site-to-Site VPN, How it works : ASN privé de la passerelle, 64512 par défaut.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html — AWS Site-to-Site VPN quotas : 1,25 Gbit/s et 140 000 paquets par seconde par tunnel standard, MTU 1446 ; ECMP sur Transit Gateway réservé au routage dynamique.
- #link https://www.rfc-editor.org/rfc/rfc6996.html — RFC 6996, Autonomous System Reservation for Private Use : plage privée 64512 à 65534.
