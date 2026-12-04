---
titre: "Tunnels et VPN : GRE, VXLAN, WireGuard, IPsec"
resume: >-
  Emballer un paquet dans un autre pour traverser un réseau qui ne le connaît pas, puis le
  chiffrer pour que personne en chemin ne puisse le lire ni le falsifier.
objectifs:
  - dessiner les en-têtes d'un paquet tunnelé et calculer le surcoût de GRE, IPIP, VXLAN et WireGuard ;
  - expliquer le cryptokey routing de WireGuard et diagnostiquer un tunnel monté où rien ne passe ;
  - dire pourquoi un tunnel casse les gros paquets et régler MTU et MSS ;
  - décrire IKE et ESP, la traversée des NAT et les deux tunnels d'un VPN géré dans le cloud ;
  - choisir entre VPN, interconnexion dédiée et overlay, et mener un diagnostic de tunnel instable.
---

Un ingénieur cloud passe sa vie à relier des réseaux qui ne se connaissent pas : un
datacenter et un VPC, deux régions, des postes en télétravail, des nœuds Kubernetes dont
les Pods vivent dans un réseau virtuel. Le jury pose ces questions parce que la panne
typique d'un tunnel ne ressemble à rien de connu : la connexion s'établit, le ping passe,
et pourtant la page web reste blanche ou la copie de fichier se fige. Celui qui n'a pas le
modèle en tête cherche longtemps.

Tout le chapitre tient sur une idée : un tunnel prend un paquet entier et le place comme
charge utile dans un nouveau paquet, adressé entre deux extrémités que le réseau de transit
sait joindre. De cette idée découlent toutes les autres. Les en-têtes ajoutés coûtent des
octets, donc la MTU baisse et les gros paquets cassent. L'emballage seul ne protège rien,
donc un VPN ajoute le chiffrement et l'authentification. Le paquet extérieur traverse des
NAT et des pare-feu qui ne voient que lui, donc il faut des keepalives et parfois de l'UDP.

Les questions partent du laboratoire réseau : le tunnel WireGuard entre `sb-gw` et
`sb-inet`, et des tunnels GRE, IPIP, VXLAN et WireGuard montés entre deux routeurs de test.
Chaque taille de paquet citée a été capturée avec `tcpdump`. La chaîne « Un paquet dans un
tunnel WireGuard » montre le même trajet pas à pas, avec les pannes à explorer.
