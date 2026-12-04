---
id: vpn-site-a-site-vs-nomade
titre: "VPN site à site contre accès distant : quelles différences de conception ?"
niveau: 2
tags: [vpn, site-a-site, nomade, split-tunnel]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu raisonnes en adresses et en routes, pas en produits. Un VPN site à
site et un VPN pour télétravailleurs utilisent les mêmes protocoles, mais leurs tables de
routage, leur adressage et leur gestion des identités n'ont rien à voir. La réponse qui
inquiète se contente de « l'un relie des bureaux, l'autre des personnes ».

## Réponse en 30 secondes

Un VPN site à site relie deux passerelles fixes : chacune annonce un réseau entier, par
exemple 10.1.0.0/16 d'un côté et 10.2.0.0/16 de l'autre, et les machines des deux LAN
s'échangent du trafic sans rien installer. Un VPN d'accès distant, dit road warrior,
relie une passerelle à des clients nombreux, aux adresses publiques changeantes et
souvent derrière un NAT. Chaque client reçoit une adresse intérieure à lui, tirée d'un
pool, ce qui rend le retour routable. Reste à choisir ce qui passe dans le tunnel : tout
le trafic, ou seulement les réseaux de l'entreprise, ce qu'on appelle le split tunnel.

## Comprendre

La documentation de strongSwan pose les deux cas avec les mêmes passerelles. Dans le cas
site à site, la passerelle `moon` sert le réseau 10.1.0.0/16 et la passerelle `sun` le
réseau 10.2.0.0/16. Chaque passerelle connaît l'adresse publique de l'autre, et la
politique du tunnel dit simplement : ce qui va de 10.1.0.0/16 vers 10.2.0.0/16 passe par
le tunnel. Les hôtes des deux LAN gardent leur passerelle habituelle et ignorent tout du
VPN.

```diagram
type: blocks
caption: Site à site, deux réseaux entiers se voient par deux passerelles fixes. Accès distant, chaque client reçoit une adresse du pool, ce qui rend le retour routable.
nodes:
  - {id: lan1, label: LAN moon, sub: "10.1.0.0/16", at: [1, 1]}
  - {id: moon, label: passerelle moon, sub: "adresse publique fixe", at: [2, 1], style: accent}
  - {id: sun, label: passerelle sun, sub: "adresse publique fixe", at: [3, 1]}
  - {id: lan2, label: LAN sun, sub: "10.2.0.0/16", at: [4, 1]}
  - {id: carol, label: client carol, sub: "IP publique variable, NAT", at: [2, 2], style: ext}
  - {id: pool, label: pool d'adresses, sub: "10.3.0.0/16, carol : 10.3.0.1", at: [3, 2], style: store}
edges:
  - lan1 -- moon
  - moon <-> sun: tunnel, 10.1/16 ↔ 10.2/16
  - sun -- lan2
  - carol -> moon: tunnel, 10.3.0.1 ↔ 10.1/16
  - moon -- pool
```

Le cas du nomade, `carol`, change trois choses. La première est l'adresse : `carol` a une
adresse publique attribuée par son fournisseur du moment, qui change à chaque réseau.
Sans adresse intérieure stable, la passerelle devrait router le retour vers une adresse
inconnue à l'avance. La documentation de strongSwan règle cela par une adresse virtuelle
tirée d'un pool, 10.3.0.0/16 dans son exemple : le client la reçoit pendant la négociation
IKE, et le LAN de `moon` n'a qu'une route vers 10.3.0.0/16 à connaître. WireGuard fait la
même chose de façon statique : chaque client a sa propre adresse `/32` dans les
`AllowedIPs` de la passerelle.

La deuxième est l'identité. Deux passerelles s'authentifient par certificat ou par clé, et
cette relation change rarement. Des centaines de clients exigent au contraire une
émission et une révocation simples, liées à l'annuaire de l'entreprise : d'où
l'authentification EAP d'IKEv2 avec identifiant et mot de passe ou certificat
utilisateur, que strongSwan décrit dans les variantes road warrior. La troisième est la
traversée des NAT, quasi systématique pour un client, rare pour une passerelle.

Reste le choix de ce qui entre dans le tunnel. En tunnel complet, toute la navigation du
client passe par la passerelle : elle peut tout filtrer, mais elle porte tout le trafic
web, et la documentation de strongSwan note qu'on veut parfois l'en décharger. En split
tunnel, seuls les réseaux de l'entreprise entrent dans le tunnel et le reste sort
directement. Avec WireGuard, la différence tient aux `AllowedIPs` du client :
`0.0.0.0/0` pour tout envoyer, comme l'exemple de la page de manuel de `wg-quick`, ou la
liste des seuls réseaux internes.

## Relances probables

**Le split tunnel est-il moins sûr ?** Il laisse le poste sur Internet sans filtrage
central pendant qu'il est connecté au réseau interne ; on le compense par un filtrage sur
le poste. Le tunnel complet coûte du débit et de la latence à la passerelle.

**Comment le LAN répond-il à un client nomade ?** Par une route vers le pool d'adresses des
clients via la passerelle, ou par une traduction d'adresse sur la passerelle ; c'est
l'intérêt d'un pool dédié.

**Comment configure-t-on le site à site dans le cloud ?** Par deux tunnels IPsec et du BGP,
voir [[vpn-routage-dynamique-tunnels]]. Les principes de WireGuard sont dans
[[vpn-wireguard]].

## Sources

- #link https://docs.strongswan.org/docs/latest/config/quickstart.html#_site_to_site_case — strongSwan, Configuration Quickstart, « Site-to-Site Case » : deux passerelles `moon` et `sun` relient 10.1.0.0/16 et 10.2.0.0/16.
- #link https://docs.strongswan.org/docs/latest/config/quickstart.html#_roadwarrior_case_with_virtual_ip — strongSwan, « Roadwarrior Case with Virtual IP » : les clients aux adresses dynamiques reçoivent une adresse intérieure d'un pool, ici 10.3.0.0/16, pour simplifier le routage du retour.
- #link https://docs.strongswan.org/docs/latest/howtos/forwarding.html#_split_tunneling — strongSwan, Forwarding and Split-Tunneling : par défaut tout le trafic d'un client passe par la passerelle ; le split tunneling n'y envoie que certains réseaux.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg-quick.8 — wg-quick(8) : exemple de client avec `AllowedIPs = 0.0.0.0/0` et règles de routage pour la route par défaut.
- #link https://www.wireguard.com/quickstart/ — WireGuard, Quick Start : configuration d'un pair par sa clé publique, son endpoint et ses `AllowedIPs`.
