---
id: cou-vlan-et-qinq-en-tete
titre: "Comment une étiquette 802.1Q change-t-elle la trame, et quel effet sur la MTU ?"
niveau: 4
tags: [vlan, 802-1q, qinq, mtu]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où se place l'étiquette VLAN dans la trame, ce qu'elle
contient et ce qu'elle coûte. La bonne réponse distingue la taille du paquet IP, qui ne
change pas, de celle de la trame, qui grandit de 4 octets par étiquette. Un candidat qui
pense que le VLAN « réduit la MTU à 1 496 » ou ignore la double étiquette des opérateurs
reste au niveau du schéma de cours.

## Réponse en 30 secondes

Une étiquette 802.1Q s'insère entre l'adresse MAC source et l'EtherType. Elle fait 4
octets : un TPID de 2 octets, 0x8100, qui annonce l'étiquette, puis 2 octets de contrôle
qui portent une priorité et l'identifiant de VLAN sur 12 bits, d'où 4 094 VLAN
utilisables. Le paquet IP garde sa MTU de 1 500 : c'est la trame qui passe de 1 514 à
1 518 octets hors somme de contrôle, et chaque équipement du chemin doit l'accepter. Le
QinQ, 802.1ad, empile une seconde étiquette de TPID 0x88a8 devant la première, et ajoute
encore 4 octets.

## Comprendre

Le cas concret est une paire d'interfaces reliées directement, chacune avec une
sous-interface `eth0.10` dans le VLAN 10. Un `ping` ordinaire, 56 octets de données et
64 octets de message ICMP, produit une trame de 98 octets sur l'interface VLAN, sans étiquette visible, et de 102 octets sur
`eth0`, avec `ethertype 802.1Q (0x8100) ... vlan 10`. Avec une seconde étiquette 802.1ad,
la même trame en fait 106. Un `ping` de 1 472 octets avec DF passe sans erreur sur la
sous-interface, dont la MTU est restée à 1 500, et la capture sur `eth0` affiche
`length 1518`.

```diagram
type: blocks
caption: L'étiquette s'insère entre la MAC source et l'EtherType d'origine ; le paquet IP ne change pas, la trame grandit de 4 octets.
nodes:
  - {id: dst, label: MAC destination, sub: "6 octets", at: [1, 1]}
  - {id: src, label: MAC source, sub: "6 octets", at: [2, 1]}
  - {id: tag, label: étiquette 802.1Q, sub: "TPID 0x8100, TCI 0x000a", at: [3, 1], style: accent}
  - {id: et, label: EtherType, sub: "0x0800 : IPv4", at: [4, 1]}
  - {id: tpid, label: TPID, sub: "16 bits : 0x8100", at: [3, 2]}
  - {id: tci, label: "TCI : priorité, VID", sub: "000a : priorité 0, VLAN 10", at: [3, 3]}
  - {id: ip, label: paquet IP, sub: "inchangé, 1 500 octets au plus", at: [4, 2]}
edges:
  - tag -- tpid
  - tpid -- tci
  - et -- ip
```

L'étiquette se place après les deux adresses MAC et devant l'EtherType d'origine, qui
reste en place pour dire ce que transporte la trame. Le TPID, Tag Protocol Identifier, prend la position de
l'EtherType et vaut 0x8100 : c'est lui qui dit « une étiquette suit ». Les deux octets
suivants forment le TCI, Tag Control Information. Leurs bits de poids fort portent une
priorité de qualité de service, que `tcpdump` affiche sous la forme `p 0` et que Linux
relie à la priorité interne des paquets par les options `egress-qos-map` et
`ingress-qos-map` ; les 12 bits de poids faible, le VID, désignent le VLAN, ici `000a`,
soit 10. La RFC 7348 cite ces 12 bits et la limite de 4 094 VLAN qui en découle comme une
des raisons de créer VXLAN.

L'effet sur la MTU découle de la position de l'étiquette. La MTU limite le paquet IP,
c'est-à-dire la charge de la trame ; l'étiquette se trouve dans l'en-tête de la trame,
pas dans sa charge. Linux laisse donc la MTU de `eth0.10` à 1 500, et le paquet de
1 500 octets voyage dans une trame de 14 + 4 + 1 500 = 1 518 octets, sans compter les
4 octets de la somme de contrôle Ethernet. Chaque carte et chaque commutateur du chemin
doit accepter cette trame plus longue ; un équipement qui plafonne la taille des trames
sans tenir compte de l'étiquette jettera les plus gros paquets en silence, avec les
symptômes d'un trou noir PMTUD. La parade est soit d'autoriser des trames plus grandes,
soit de baisser la MTU de la sous-interface de 4 octets.

Le QinQ, normalisé sous le nom 802.1ad, sert aux opérateurs qui transportent les VLAN de
plusieurs clients dans leur propre réseau. Ils ajoutent une étiquette de service, la
S-Tag, de TPID 0x88a8, devant l'étiquette du client, la C-Tag de TPID 0x8100. Le client
garde ses numéros de VLAN, et l'opérateur dispose de son propre espace de 4 094 VLAN. Le
coût est de 8 octets d'en-tête par trame, donc une trame de 1 522 octets pour un paquet
de 1 500.

## Vérifie-le toi-même

Cette expérience se fait dans deux espaces de noms jetables, hors du labo de référence,
parce qu'elle crée des interfaces. Crée-les et relie-les par une paire veth.

```bash
sudo ip netns add vl-1
sudo ip netns add vl-2
sudo ip link add tmp-v1 type veth peer name tmp-v2
sudo ip link set tmp-v1 netns vl-1
sudo ip link set tmp-v2 netns vl-2
```

- `netns add vl-1` : crée l'espace de noms réseau `vl-1`.
- `link add tmp-v1 type veth peer name tmp-v2` : crée une paire veth, deux interfaces
  reliées comme les deux bouts d'un câble.
- `link set tmp-v1 netns vl-1` : déplace l'interface dans l'espace de noms.

Dans chaque espace, renomme l'interface en `eth0`, ajoute une sous-interface VLAN 10 et une
adresse. Voici les commandes pour `vl-1` ; répète-les pour `vl-2` avec `tmp-v2` et
l'adresse 192.0.2.2.

```bash
sudo ip -n vl-1 link set tmp-v1 name eth0
sudo ip -n vl-1 link set eth0 up
sudo ip -n vl-1 link add link eth0 name eth0.10 type vlan id 10
sudo ip -n vl-1 addr add 192.0.2.1/24 dev eth0.10
sudo ip -n vl-1 link set eth0.10 up
```

- `-n vl-1` : exécute la commande `ip` dans l'espace de noms `vl-1`.
- `link set tmp-v1 name eth0` : renomme l'interface.
- `link add link eth0 name eth0.10 type vlan id 10` : crée une sous-interface qui étiquette
  ses trames avec le VLAN 10 avant de les envoyer sur `eth0`.
- `addr add 192.0.2.1/24 dev eth0.10` : donne une adresse à la sous-interface.

```bash
sudo ip -n vl-1 -d link show eth0.10
```

- `-d` : affiche les détails propres au type d'interface, ici le protocole et l'identifiant
  du VLAN.

```console
6: eth0.10@eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 0a:d0:b8:11:69:d8 brd ff:ff:ff:ff:ff:ff promiscuity 0  allmulti 0 minmtu 0 maxmtu 65535
    vlan protocol 802.1Q id 10 <REORDER_HDR> […]
```

Capture sur `eth0` de `vl-2`, puis envoie un ping de 1 500 octets avec DF depuis `vl-1`.
Prédis la longueur de la trame affichée.

```bash
sudo ip netns exec vl-2 tcpdump -i eth0 -e -nn -c 1 'vlan and icmp'
```

- `ip netns exec vl-2` : lance la capture dans `vl-2`.
- `-i eth0` : capture sur l'interface physique, sous la sous-interface, pour voir
  l'étiquette.
- `-e` : affiche l'en-tête Ethernet, étiquette comprise.
- `-nn` : n'affiche ni noms d'hôtes ni noms de services.
- `-c 1` : s'arrête après un paquet.
- `'vlan and icmp'` : ne garde que les trames étiquetées qui portent de l'ICMP.

```bash
sudo ip netns exec vl-1 ping -c1 -M do -s 1472 192.0.2.2
```

- `-c1` : un seul paquet.
- `-M do` : lève le bit DF.
- `-s 1472` : 1 472 octets de données, soit un paquet IP de 1 500 octets.

```console
0a:d0:b8:11:69:d8 > 8e:7b:a9:ab:8e:4c, ethertype 802.1Q (0x8100), length 1518: vlan 10, p 0, ethertype IPv4 (0x0800), 192.0.2.1 > 192.0.2.2: ICMP echo request, id 17444, seq 1, length 1480
```

La trame fait 1 518 octets : 14 d'en-tête Ethernet, 4 d'étiquette, 1 500 de paquet. Avec
l'option `-XX`, un ping ordinaire montre l'étiquette en clair, `8100 000a` suivi de `0800`
juste après les deux MAC :

```console
	0x0000:  8e7b a9ab 8e4c 0ad0 b811 69d8 8100 000a  .{...L....i.....
	0x0010:  0800 4500 0054 55fc 4000 4001 60a9 c000  ..E..TU.@.@.`...
```

Pour voir le QinQ, ajoute dans chaque espace une étiquette de service 100 et, dessus, une
étiquette client 20, puis une adresse en 198.51.100.0/24. Voici `vl-1` ; répète pour
`vl-2` avec 198.51.100.2.

```bash
sudo ip -n vl-1 link add link eth0 name eth0.100 type vlan proto 802.1ad id 100
sudo ip -n vl-1 link add link eth0.100 name eth0.100.20 type vlan id 20
sudo ip -n vl-1 link set eth0.100 up
sudo ip -n vl-1 link set eth0.100.20 up
sudo ip -n vl-1 addr add 198.51.100.1/24 dev eth0.100.20
```

- `type vlan proto 802.1ad id 100` : crée une sous-interface qui ajoute une étiquette de
  service, de TPID 0x88a8, avec le VLAN 100.
- `link add link eth0.100 ... id 20` : empile une étiquette 802.1Q, VLAN 20, au-dessus.

```bash
sudo ip netns exec vl-2 tcpdump -i eth0 -e -nn -c 1 'greater 90'
```

- `'greater 90'` : ne garde que les trames de plus de 90 octets ; le filtre `icmp` seul ne
  regarde pas sous les étiquettes (essayé sur le labo : il ne capture rien), d'où ce
  filtre par taille.

Envoie un ping ordinaire vers 198.51.100.2 depuis `vl-1` :

```bash
sudo ip netns exec vl-1 ping -c1 198.51.100.2
```

- `-c1` : un seul paquet.

```console
0a:d0:b8:11:69:d8 > 8e:7b:a9:ab:8e:4c, ethertype 802.1Q-QinQ (0x88a8), length 106: vlan 100, p 0, ethertype 802.1Q (0x8100), vlan 20, p 0, ethertype IPv4 (0x0800), 198.51.100.1 > 198.51.100.2: ICMP echo request, id 18695, seq 1, length 64
```

Les deux étiquettes apparaissent dans l'ordre, la S-Tag d'abord, et la trame fait 106
octets contre 98 sans étiquette. Supprime enfin les deux espaces de noms, ce qui détruit
leurs interfaces.

```bash
sudo ip netns del vl-1
sudo ip netns del vl-2
```

- `netns del` : supprime l'espace de noms et les interfaces qu'il contient.

## Idée reçue

« Un VLAN réduit la MTU à 1 496 octets. » La MTU limite la charge de la trame, et
l'étiquette fait partie de l'en-tête. Linux garde 1 500 sur la sous-interface, et c'est la
trame qui grandit. On baisse la MTU seulement quand un équipement du chemin refuse les
trames étiquetées de pleine taille.

## Relances probables

- **Pourquoi une capture sur `eth0.10` ne montre-t-elle pas l'étiquette ?** Parce que la
  sous-interface reçoit les trames après que le noyau a retiré l'étiquette, et les émet
  avant qu'il ne l'ajoute. Dans le labo, la même trame mesure 98 octets sur `eth0.10` et
  102 sur `eth0`.
- **Pourquoi VXLAN a-t-il été créé ?** Entre autres parce que 12 bits limitent à 4 094 VLAN,
  trop peu pour un datacenter multi-locataire ; VXLAN porte un identifiant de 24 bits, au
  prix de 50 octets d'en-tête supplémentaires en IPv4.
- **Où se placent les priorités de qualité de service ?** Dans le champ de priorité de
  l'étiquette pour la couche 2, et dans le champ DSCP de l'en-tête IP pour la couche 3. Les
  autres champs de l'en-tête IP sont dans [[cou-en-tete-ipv4]].

## Ce qui distingue une réponse senior

Le senior relie l'étiquette aux pannes de taille. Il sait qu'empiler VLAN, QinQ puis un
overlay comme VXLAN ajoute 4, 8 puis 50 octets, et qu'il faut soit agrandir les trames du
réseau physique, soit baisser la MTU des interfaces du dessus d'autant. Il vérifie avec
`ping -M do -s` à la taille exacte, à travers chaque étage, plutôt que de supposer que
« ça passe ». Il sait aussi qu'une capture sur une interface VLAN ne montre pas
l'étiquette, et qu'il faut capturer sur l'interface du dessous.

## Sources

- #link https://www.iana.org/assignments/ieee-802-numbers — IANA, « IEEE 802 Numbers » : l'EtherType 0x8100 pour l'étiquette client (C-Tag) et 0x88A8 pour l'étiquette de service (S-Tag) de 802.1Q.
- #link https://www.rfc-editor.org/rfc/rfc7348.html#section-3.1 — RFC 7348, section 3.1 « Limitations Imposed by Spanning Tree and VLAN Ranges » : l'identifiant de VLAN de 12 bits et la limite de 4 094 VLAN.
- #link https://www.rfc-editor.org/rfc/rfc7348.html#section-5 — RFC 7348, section 5 « VXLAN Frame Format » : l'identifiant VXLAN de 24 bits et les en-têtes ajoutés.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8) : le type `vlan`, ses paramètres `id`, `protocol` 802.1Q ou 802.1ad, `egress-qos-map` et `ingress-qos-map` pour le champ de priorité, et l'option `-d`.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : l'option `-e` et les primitives de filtre `vlan` et `greater`.
