---
id: vpn-vxlan
titre: "VXLAN : à quoi sert un overlay de niveau 2 sur un réseau de niveau 3 ?"
niveau: 4
tags: [vxlan, overlay, vtep, evpn]
verifie: labo
---

## Ce que l'intervieweur cherche

VXLAN est partout sans qu'on le voie : dans les fabrics de datacenter, dans plusieurs
plugins réseau de Kubernetes, dans les clouds privés. Le jury vérifie que tu sais pourquoi
on transporte de l'Ethernet dans de l'UDP, ce qu'est un VTEP, comment un VTEP sait où
envoyer une trame, et ce que cela coûte. La réponse qui inquiète présente VXLAN comme
« des VLAN en plus nombreux » sans parler du transport IP ni de l'apprentissage.

## Réponse en 30 secondes

VXLAN emballe une trame Ethernet entière dans un datagramme UDP vers le port 4789, avec un
en-tête de 8 octets qui porte le VNI, un identifiant de segment de 24 bits. Cela donne
environ seize millions de réseaux isolés, contre 4094 VLAN, et cela étend un même réseau
de niveau 2 au-dessus de n'importe quel réseau IP routé. Les extrémités s'appellent des
VTEP. Le surcoût est de 50 octets sur IPv4, d'où une MTU de 1450 sur un lien à 1500.
Pour savoir quel VTEP héberge quelle adresse MAC, on apprend par inondation, en multicast
ou vers une liste de pairs, ou on distribue ces correspondances par un plan de contrôle
comme BGP EVPN.

## Comprendre

Sur deux routeurs de test reliés par le réseau IP 192.0.2.0/24, on crée une interface
`vxlan0` de VNI 42 et on lui donne une adresse dans 10.9.42.0/24. Les deux interfaces se
comportent alors comme deux ports d'un même commutateur : `ch09-r1` résout 10.9.42.2 par
ARP et obtient l'adresse MAC de l'interface d'en face, `8e:d5:2f:13:27:25`, alors qu'un
réseau routé les sépare. La capture sur le lien physique montre pourquoi : chaque trame
Ethernet de 98 octets voyage dans une trame de 148 octets, en UDP vers le port 4789, avec
`vni 42`.

```diagram
type: blocks
caption: Une trame Ethernet entière devient la charge d'un datagramme UDP. Les 50 octets ajoutés sont l'en-tête Ethernet intérieur, VXLAN, UDP et IP extérieur.
nodes:
  - {id: oip, label: IP extérieur, sub: "192.0.2.1 → .2, 20 o", at: [1, 1]}
  - {id: udp, label: UDP, sub: "vers 4789, 8 o", at: [2, 1]}
  - {id: vx, label: en-tête VXLAN, sub: "VNI 42 sur 24 bits, 8 o", at: [3, 1], style: accent}
  - {id: eth, label: Ethernet intérieur, sub: "3e:c8:… → 8e:d5:…, 14 o", at: [4, 1]}
  - {id: pl, label: paquet IP intérieur, sub: "10.9.42.1 → 10.9.42.2, 84 o", at: [3, 2], w: 2}
  - {id: v1, label: VTEP ch09-r1, sub: "emballe", at: [1, 2], style: ext}
edges:
  - v1 -> oip
  - eth -> pl
```

Le problème que VXLAN résout est triple, selon son RFC. Les VLAN plafonnent à 4094
segments, trop peu pour un cloud multi-locataire. Un réseau de niveau 2 étendu sur tout un
datacenter dépend du spanning tree, qui coupe des liens pour éviter les boucles et gaspille
de la capacité. Enfin, les commutateurs de haut de baie devraient apprendre les adresses
MAC de toutes les machines virtuelles. En transportant le niveau 2 sur du IP routé, VXLAN
garde un cœur de réseau routé, qui sait utiliser plusieurs chemins à la fois, et ne laisse
voir aux commutateurs que les adresses des VTEP.

Le VTEP, VXLAN Tunnel End Point, est l'extrémité qui emballe et déballe. Il tient une
table de transfert qui associe une adresse MAC distante à l'adresse IP du VTEP qui
l'héberge ; sous Linux, c'est la base `bridge fdb` de l'interface `vxlan0`. Une entrée
`00:00:00:00:00:00 dst 192.0.2.2` sert de destination par défaut pour les trames inconnues
ou diffusées, comme une requête ARP. Une fois la réponse reçue, le VTEP apprend l'adresse
MAC source et l'IP du VTEP qui l'a envoyée, d'où la seconde entrée. C'est le modèle
« inonder puis apprendre », proche d'un commutateur classique.

Ce modèle passe mal à l'échelle, parce que chaque trame diffusée est copiée vers tous les
VTEP du segment. Les déploiements importants remplacent l'apprentissage par un plan de
contrôle : BGP EVPN annonce, pour chaque VNI, quelles MAC et quelles IP se trouvent derrière
quel VTEP, et les VTEP n'inondent presque plus. Kubernetes fait un choix voisin : un plugin
réseau en mode VXLAN programme lui-même les tables des VTEP de chaque nœud à partir de ce
qu'il sait des Pods.

Le RFC recommande aussi de calculer le port UDP source par un hachage de la trame
intérieure. Les routeurs du cœur répartissent le trafic selon les ports, donc des flux
différents prennent des chemins différents au lieu de s'entasser sur un seul. Le prix de
tout cela reste la MTU : 50 octets de moins, et les liens physiques des fabrics sont
souvent réglés au-delà de 1500 pour garder 1500 dans l'overlay.

## Vérifie-le toi-même

Dans tes netns de test, crée l'interface sur `ch09-r1`, puis l'équivalent sur `ch09-r2`
avec `local` et `remote` inversés.

```bash
sudo ip netns exec ch09-r1 ip link add vxlan0 type vxlan id 42 dstport 4789 local 192.0.2.1 remote 192.0.2.2 dev wan
```

- `ip netns exec ch09-r1` : exécute dans le routeur de test `ch09-r1`.
- `ip link add vxlan0 type vxlan` : crée une interface VXLAN nommée `vxlan0`.
- `id 42` : le VNI du segment.
- `dstport 4789` : le port UDP de destination, celui attribué par l'IANA.
- `local 192.0.2.1` : l'adresse source des datagrammes extérieurs.
- `remote 192.0.2.2` : le VTEP à qui envoyer les trames dont la destination est inconnue.
- `dev wan` : l'interface physique par laquelle sortent les datagrammes.

Donne les adresses 10.9.42.1/24 et 10.9.42.2/24, active les interfaces, puis prédis la MTU
de `vxlan0` et la taille de la trame sur le fil pendant un ping.

```bash
sudo ip netns exec ch09-r1 tcpdump -n -i wan -c2 -e udp port 4789
```

- `ip netns exec ch09-r1` : exécute dans `ch09-r1`.
- `-n` : sans résolution de noms.
- `-i wan` : l'interface du réseau sous-jacent.
- `-c2` : deux paquets, la requête et la réponse.
- `-e` : affiche aussi les en-têtes Ethernet, extérieur et intérieur.
- `udp port 4789` : ne garde que le trafic VXLAN.

```console
03:43:13.814307 12:cc:bc:75:3d:76 > 4a:c6:d4:98:a6:55, ethertype IPv4 (0x0800), length 148: 192.0.2.1.48195 > 192.0.2.2.4789: VXLAN, flags [I] (0x08), vni 42
3e:c8:e0:a0:11:7f > 8e:d5:2f:13:27:25, ethertype IPv4 (0x0800), length 98: 10.9.42.1 > 10.9.42.2: ICMP echo request, id 19442, seq 1, length 64
03:43:13.814329 4a:c6:d4:98:a6:55 > 12:cc:bc:75:3d:76, ethertype IPv4 (0x0800), length 148: 192.0.2.2.48195 > 192.0.2.1.4789: VXLAN, flags [I] (0x08), vni 42
8e:d5:2f:13:27:25 > 3e:c8:e0:a0:11:7f, ethertype IPv4 (0x0800), length 98: 10.9.42.2 > 10.9.42.1: ICMP echo reply, id 19442, seq 1, length 64
```

Chaque paquet a deux lignes : la trame extérieure de 148 octets entre les cartes réseau des
routeurs, puis la trame intérieure de 98 octets entre les interfaces `vxlan0`. L'écart est
de 50 octets. Lis maintenant la table de transfert du VTEP.

```bash
sudo ip netns exec ch09-r1 bridge fdb show dev vxlan0
```

- `ip netns exec ch09-r1` : exécute dans `ch09-r1`.
- `bridge fdb show` : affiche la base de transfert, les associations entre MAC et destination.
- `dev vxlan0` : seulement pour l'interface VXLAN.

```console
00:00:00:00:00:00 dst 192.0.2.2 via wan self permanent
8e:d5:2f:13:27:25 dst 192.0.2.2 self 
```

La première entrée vient de `remote` et reçoit tout ce qui est inconnu. La seconde a été
apprise : la MAC de l'interface d'en face se trouve derrière le VTEP 192.0.2.2. `ip link
show vxlan0` affiche `mtu 1450`.

## Relances probables

**Quelle différence avec Geneve ?** Geneve, le RFC 8926, garde l'idée d'un en-tête UDP
mais ajoute des options de longueur variable, ce qui permet de transporter des métadonnées
supplémentaires ; le surcoût minimal est du même ordre.

**Comment Kubernetes utilise-t-il VXLAN ?** Certains plugins réseau relient les nœuds par
un overlay VXLAN pour que les Pods se joignent sans que le réseau physique connaisse leurs
adresses, voir [[svc-modele-reseau-cni]].

**VXLAN chiffre-t-il ?** Non, comme GRE ; pour traverser un réseau non fiable, on le fait
passer dans IPsec ou WireGuard, et les surcoûts s'additionnent, voir [[vpn-mtu]].

## Ce qui distingue une réponse senior

Un senior parle du plan de contrôle avant de parler de l'encapsulation : l'inondation par
multicast exige un cœur qui le route, la réplication vers une liste de pairs coûte en
débit, et BGP EVPN supprime presque toute inondation. Il chiffre aussi la MTU de bout en
bout et sait qu'un écart de MTU entre nœuds fait perdre les gros paquets en silence.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc7348.html#section-5 — RFC 7348, VXLAN, section 5 : en-tête de 8 octets, VNI de 24 bits, port UDP 4789, port source issu d'un hachage de la trame intérieure.
- #link https://www.rfc-editor.org/rfc/rfc7348.html#section-3 — RFC 7348, section 3 : limites des VLAN et du spanning tree, tables MAC des commutateurs de baie.
- #link https://www.rfc-editor.org/rfc/rfc7348.html#section-4.1 — RFC 7348, section 4.1 : le VTEP apprend la correspondance entre MAC intérieure et IP du VTEP distant.
- #link https://www.rfc-editor.org/rfc/rfc8365.html — RFC 8365, A Network Virtualization Overlay Solution Using EVPN : BGP EVPN comme plan de contrôle des overlays VXLAN.
- #link https://www.rfc-editor.org/rfc/rfc8926.html — RFC 8926, Geneve : encapsulation UDP avec options de longueur variable.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8), type `vxlan` : options `id`, `dstport`, `local`, `remote`, `dev` et `learning`.
