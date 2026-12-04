---
id: cld-overlay-vs-routage-natif
titre: "Réseau de conteneurs : overlay ou routage natif ?"
niveau: 4
tags: [overlay, vxlan, mtu, cni]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend un arbitrage, pas une préférence : ce que coûte l'encapsulation, ce
qu'exige le routage natif, et ce que fait un réseau de conteneurs sur AWS. La réponse qui
inquiète est « l'overlay, c'est plus lent », sans le mécanisme de la MTU, ni le prix en
adresses du routage natif.

## Réponse en 30 secondes

Un overlay enveloppe chaque paquet de conteneur dans un paquet entre nœuds, en VXLAN ou en
Geneve sur UDP. Il marche sur n'importe quel réseau qui relie les nœuds, sans que ce
réseau connaisse les adresses des conteneurs, mais il prend cinquante octets par paquet en
VXLAN : la MTU des conteneurs tombe à 1450 sur un lien à 1500. Le routage natif fait
connaître les adresses des conteneurs au réseau lui-même, par des routes, par BGP ou par
l'API du cloud. Il évite l'en-tête en plus, mais exige un réseau qui coopère et consomme
de l'adressage routable. Sur AWS, le plugin VPC CNI donne aux Pods de vraies adresses du
VPC.

## Comprendre

Le laboratoire relie deux nœuds, `ch10-n1` en 10.30.0.1 et `ch10-n2` en 10.30.0.2, par un
lien à 1500 octets. Une interface VXLAN, `vxlan0`, avec l'identifiant de réseau 42,
donne à chacun une adresse d'overlay, 10.244.0.1 et 10.244.0.2. Le réseau entre les
nœuds ne connaît pas 10.244.0.0/24 : il ne voit passer que de l'UDP entre 10.30.0.1 et
10.30.0.2.

```diagram
type: blocks
caption: En VXLAN, le paquet de 1450 octets voyage dans un paquet UDP de 1500 octets ; le réseau des nœuds ne voit que l'enveloppe.
nodes:
  - {id: in, label: paquet interne, sub: "10.244.0.1 > .2, 1450 o", at: [1, 1], style: accent}
  - {id: vx, label: en-tête VXLAN, sub: "8 o, VNI 42", at: [2, 1]}
  - {id: udp, label: UDP, sub: "8 o, port 4789", at: [3, 1]}
  - {id: ip, label: IP externe, sub: "20 o, 10.30.0.1 > .2", at: [4, 1]}
  - {id: eth, label: Ethernet interne, sub: "14 o, dans la charge", at: [1, 2], style: muted}
  - {id: tot, label: total sur le lien, sub: "1450 + 50 = 1500", at: [4, 2], style: store}
edges:
  - in -> vx
  - vx -> udp
  - udp -> ip
  - eth -- in
  - ip -> tot
```

Les cinquante octets se décomposent ainsi : la trame Ethernet interne, 14 octets, est
transportée telle quelle, puis s'ajoutent l'en-tête VXLAN, 8 octets, l'en-tête UDP,
8 octets, et l'en-tête IP externe, 20 octets. Le noyau en tire seul la conséquence : il
crée `vxlan0` avec une MTU de 1450, et refuse de la monter à 1500 tant que l'interface est
liée à un lien à 1500. Un ping de 1422 octets de données, qui fait un paquet de 1450,
passe ; un de 1423 est refusé avant même de partir.

Dans un vrai cluster, le danger vient des endroits où cette règle n'est pas appliquée :
une MTU de Pod réglée à la main, un lien sous-jacent plus petit que prévu, comme un tunnel
VPN ou un lien entre clouds. Les petits paquets passent, les gros disparaissent :
la connexion TCP s'établit, puis se bloque au premier transfert volumineux.

Le routage natif supprime l'enveloppe. Cilium le propose en mode `native` : il confie
l'acheminement au réseau, qui doit alors savoir router les plages de Pods, par des routes
statiques, par BGP ou par l'intégration d'un cloud. Sur AWS, le plugin Amazon VPC CNI va
plus loin : il attache des interfaces réseau élastiques aux nœuds et donne à chaque Pod
une adresse privée du VPC. Les groupes de sécurité, les flow logs et les tables de routage
voient alors les Pods comme des instances. En contrepartie, chaque Pod consomme une
adresse du sous-réseau, et le nombre de Pods par nœud dépend des interfaces et adresses
que le type d'instance accepte ; la délégation de préfixes desserre cette limite.

| Critère | Overlay VXLAN ou Geneve | Routage natif |
|---|---|---|
| Ce que le réseau doit savoir | rien, seulement joindre les nœuds | router les plages de Pods |
| MTU des Pods sur un lien à 1500 | 1450 en VXLAN | 1500 |
| Adresses consommées | une plage privée, réutilisable | des adresses routables du réseau ou du VPC |
| Visibilité pour les outils du cloud | les nœuds seulement | chaque Pod |
| Pare-feu entre nœuds | ouvrir le port UDP de l'encapsulation | rien de plus |

Un détail revient en entretien : le port. L'IANA a attribué le port UDP 4789 à VXLAN, mais
le noyau Linux, dont l'implémentation est antérieure à ce choix, prend 8472 quand on ne
précise rien, et Cilium utilise aussi 8472 par défaut, avec 6081 pour Geneve.
Un groupe de sécurité qui n'ouvre que 4789 casse donc un overlay Cilium par défaut.

## Vérifie-le toi-même

Crée deux nœuds reliés par une paire veth, puis l'interface VXLAN de chacun.

```bash
sudo ip netns add ch10-n1
sudo ip netns add ch10-n2
sudo ip link add eth0 netns ch10-n1 type veth peer name eth0 netns ch10-n2
sudo ip -n ch10-n1 addr add 10.30.0.1/24 dev eth0
sudo ip -n ch10-n2 addr add 10.30.0.2/24 dev eth0
sudo ip -n ch10-n1 link set eth0 up
sudo ip -n ch10-n2 link set eth0 up
sudo ip -n ch10-n1 link add vxlan0 type vxlan id 42 dstport 4789 local 10.30.0.1 remote 10.30.0.2 dev eth0
sudo ip -n ch10-n2 link add vxlan0 type vxlan id 42 dstport 4789 local 10.30.0.2 remote 10.30.0.1 dev eth0
sudo ip -n ch10-n1 addr add 10.244.0.1/24 dev vxlan0
sudo ip -n ch10-n2 addr add 10.244.0.2/24 dev vxlan0
sudo ip -n ch10-n1 link set vxlan0 up
sudo ip -n ch10-n2 link set vxlan0 up
```

- `ip netns add` : crée un namespace réseau vide.
- `-n ch10-n1` : exécute la commande `ip` dans ce namespace.
- `type vxlan id 42` : crée une interface VXLAN avec l'identifiant de réseau 42.
- `dstport 4789` : le port UDP de destination, celui de l'IANA.
- `local 10.30.0.1 remote 10.30.0.2` : les adresses de l'enveloppe, ici et en face.
- `dev eth0` : l'interface sous-jacente qui porte l'enveloppe.

Lis la MTU des deux interfaces du nœud 1. Prédis celle de `vxlan0`.

```bash
sudo ip -n ch10-n1 link show eth0
sudo ip -n ch10-n1 -d link show vxlan0
```

- `-d` : affiche le détail, ici les paramètres VXLAN.

```console
6: eth0@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 66:0c:d7:03:c3:46 brd ff:ff:ff:ff:ff:ff link-netns ch10-n2
7: vxlan0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1450 qdisc noqueue state UNKNOWN mode DEFAULT group default qlen 1000
    link/ether 2e:02:3e:ae:91:ba brd ff:ff:ff:ff:ff:ff promiscuity 0  allmulti 0 minmtu 68 maxmtu 65535 
    vxlan id 42 remote 10.30.0.2 local 10.30.0.1 dev eth0 srcport 0 0 dstport 4789 ttl auto ageing 300 udpcsum […]
```

Capture l'enveloppe sur le nœud 2, puis envoie le plus gros ping qui tient dans 1450
octets : 1450 moins 20 octets d'en-tête IP et 8 d'en-tête ICMP, soit 1422.

```bash
sudo ip netns exec ch10-n2 tcpdump -ni eth0 -c1 -v udp port 4789 and greater 1000 &
sudo ip netns exec ch10-n1 ping -c1 -W1 -M do -s 1422 10.244.0.2
```

- `ip netns exec ch10-n2` : lance la commande qui suit dans ce namespace.
- `-ni eth0` (de `tcpdump`) : `-n` affiche les adresses sans chercher leurs noms, `-i eth0`
  écoute l'interface sous-jacente.
- `-c1` : un seul paquet ; `-v` : affiche les longueurs et les drapeaux IP.
- `udp port 4789 and greater 1000` : le trafic VXLAN de plus de 1000 octets.
- `-W1` (de `ping`) : attend une seconde au plus.
- `-M do` : interdit la fragmentation, le drapeau DF est posé.
- `-s 1422` : la taille des données ICMP.

```console
PING 10.244.0.2 (10.244.0.2) 1422(1450) bytes of data.
1430 bytes from 10.244.0.2: icmp_seq=1 ttl=64 time=0.064 ms
03:50:51.277670 IP (tos 0x0, ttl 64, id 59951, offset 0, flags [none], proto UDP (17), length 1500)
    10.30.0.1.33211 > 10.30.0.2.4789: VXLAN, flags [I] (0x08), vni 42
IP (tos 0x0, ttl 64, id 0, offset 0, flags [DF], proto ICMP (1), length 1450)
    10.244.0.1 > 10.244.0.2: ICMP echo request, id 45108, seq 1, length 1430
```

La capture montre les deux étages : le paquet externe UDP de 1500 octets vers le port 4789,
et dedans le paquet ICMP de 1450 octets entre adresses d'overlay. Tente un octet de plus,
puis une MTU de 1500 sur `vxlan0`.

```bash
sudo ip netns exec ch10-n1 ping -c1 -W1 -M do -s 1423 10.244.0.2
sudo ip -n ch10-n1 link set vxlan0 mtu 1500
```

- `mtu 1500` : demande une MTU de 1500 pour l'interface.

```console
PING 10.244.0.2 (10.244.0.2) 1423(1451) bytes of data.
ping: local error: message too long, mtu=1450
RTNETLINK answers: Invalid argument
```

Le noyau refuse les deux. Vérifie enfin le port que prend le noyau si tu ne le précises
pas.

```bash
sudo ip -n ch10-n1 link add vxtest type vxlan id 7 remote 10.30.0.2 dev eth0
sudo ip -n ch10-n1 -d link show vxtest | grep -o "dstport [0-9]*"
```

- `grep -o "dstport [0-9]*"` : n'affiche que le port de destination.

```console
vxlan: destination port not specified
Will use Linux kernel default (non-standard value)
Use 'dstport 4789' to get the IANA assigned value
Use 'dstport 0' to get default and quiet this message
dstport 8472
```

Nettoie.

```bash
sudo ip netns del ch10-n1
sudo ip netns del ch10-n2
```

- `ip netns del` : supprime le namespace et ses interfaces.

## Idée reçue

« VXLAN, c'est forcément le port 4789. » C'est le port attribué par l'IANA et celui que
recommande la RFC 7348, mais la RFC elle-même prévoit que le port soit configurable, parce
que des implémentations anciennes en utilisaient d'autres. Le noyau Linux prend 8472 quand
on ne précise rien, et Cilium aussi.

## Relances probables

- **Comment repérer une MTU trop grande dans un cluster ?** Un ping avec `-M do` et une
  taille croissante entre deux Pods de nœuds différents : la taille où il échoue donne la
  MTU réelle du chemin.
- **Pourquoi Geneve plutôt que VXLAN ?** Geneve, port 6081, porte des options de longueur
  variable dans son en-tête, ce que VXLAN ne permet pas ; Cilium le propose comme
  alternative.
- **Que fait le reste du réseau de Pods ?** Voir [[svc-modele-reseau-cni]] pour le partage
  des rôles entre plugin CNI et agent, et [[cld-ebpf-datapath]] pour le plan de données.
- **Et un tunnel entre sites ?** Même problème de MTU, voir [[vpn-gre-ipip]].

## Ce qui distingue une réponse senior

Un senior part de deux questions : le réseau sous-jacent sait-il router les plages de
Pods, et a-t-on assez d'adresses routables ? Sur AWS, le VPC CNI répond oui aux deux tant
que les sous-réseaux sont dimensionnés pour les Pods, ce qui se décide avant la création
du cluster ; un /24 de nœuds se remplit vite quand chaque Pod y prend une adresse. Sur un
réseau d'entreprise sans BGP, l'overlay s'impose, et le senior règle la MTU des Pods à
celle du lien moins l'en-tête, ou relève la MTU du lien en trames jumbo : cinquante octets
sur 9000 coûtent bien moins que sur 1500. Il vérifie enfin que les pare-feu entre nœuds
laissent passer le port réellement utilisé, et pas seulement celui de la RFC.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc7348.html#section-5 — RFC 7348, section 5 « VXLAN Frame Format » : en-tête VXLAN de 8 octets dans UDP, port 4789 attribué par l'IANA, port configurable pour les implémentations anciennes.
- #link https://docs.cilium.io/en/stable/network/concepts/routing/ — Cilium, Routing : mode encapsulation en VXLAN (8472/UDP par défaut) ou Geneve (6081/UDP), 50 octets de surcoût en VXLAN, et mode natif qui exige un réseau capable de router les plages de Pods.
- #link https://docs.aws.amazon.com/eks/latest/userguide/managing-vpc-cni.html — Amazon VPC CNI : le plugin attache des interfaces réseau élastiques aux nœuds et donne à chaque Pod une adresse du VPC.
- #link https://docs.aws.amazon.com/eks/latest/userguide/cni-increase-ip-addresses.html — Assign more IP addresses with prefixes : la délégation de préfixes augmente le nombre d'adresses de Pods par nœud.
- #link https://docs.kernel.org/networking/vxlan.html — Virtual eXtensible Local Area Networking documentation : l'implémentation Linux est antérieure au port de l'IANA et garde par défaut sa propre valeur.
- #link https://www.rfc-editor.org/rfc/rfc8926.html#section-3 — RFC 8926, section 3 : Geneve sur UDP, port 6081, avec des options de longueur variable après un en-tête fixe.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8), type VXLAN : les paramètres `id`, `dstport`, `local`, `remote` et `dev`.
- #link https://www.iana.org/assignments/service-names-port-numbers/service-names-port-numbers.xhtml?search=4789 — Registre IANA des ports : 4789/UDP attribué à VXLAN.
