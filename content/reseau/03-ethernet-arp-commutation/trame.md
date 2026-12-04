---
id: eth-trame
titre: "Que contient une trame Ethernet, et que fait un commutateur avec ?"
niveau: 1
tags: [ethernet, trame, commutateur, mac]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui circule réellement sur un câble, sous le paquet IP, et
que tu décris le commutateur comme une machine qui apprend. La réponse qui l'inquiète
confond le commutateur avec un routeur, ou affirme qu'il « lit l'adresse IP ».

## Réponse en 30 secondes

Une trame Ethernet commence par l'adresse MAC de destination, puis l'adresse MAC source,
chacune sur six octets, puis l'EtherType sur deux octets, qui dit ce que transporte la
trame : 0x0800 pour IPv4, 0x0806 pour ARP, 0x86DD pour IPv6. Suivent les données, de 46 à
1500 octets, et un code de contrôle de quatre octets, le FCS. Un commutateur ne regarde
que les adresses MAC. Il apprend sur quel port se trouve chaque MAC source qu'il voit
passer, et il range cette association dans sa table. Quand il connaît la MAC de
destination, il envoie la trame sur ce seul port ; quand il ne la connaît pas, ou qu'elle
vaut ff:ff:ff:ff:ff:ff, il l'inonde sur tous les autres ports.

## Comprendre

Pars d'un petit LAN jetable : trois machines, `ch03-a1` (10.1.0.10), `ch03-a2` (10.1.0.11)
et le routeur `ch03-r1` (10.1.0.1), branchées sur un pont Linux `br0` qui joue le
commutateur. Une adresse MAC (Media Access Control) est l'identifiant de couche 2 d'une
carte réseau, six octets écrits en hexadécimal. Au départ, la table du pont, sa FDB
(Forwarding Database, la table de transmission), ne contient aucune adresse apprise. Puis
`ch03-a1` pinge sa passerelle, et la capture montre quatre trames. Les deux premières
sont un échange ARP, le protocole qui demande la MAC correspondant à une adresse IP ; les
deux suivantes portent le ping lui-même.

```diagram
type: blocks
caption: La trame du ping, champ par champ. Le commutateur lit la destination pour choisir le port et la source pour apprendre ; il ignore tout ce qui suit.
nodes:
  - {id: dst, label: "MAC destination", sub: "42:ca:e4:3b:43:c7 (r1)", at: [1, 1], style: accent}
  - {id: src, label: "MAC source", sub: "16:0a:01:ce:49:38 (a1)", at: [2, 1]}
  - {id: typ, label: "EtherType", sub: "0x0800 = IPv4", at: [3, 1]}
  - {id: dat, label: "données", sub: "paquet IP, 46 à 1500 octets", at: [4, 1]}
  - {id: port, label: "choisir le port", sub: "FDB : 42:ca… sur p-r1", at: [1, 2], style: muted}
  - {id: learn, label: "apprendre", sub: "16:0a… est derrière p-a1", at: [2, 2], style: muted}
  - {id: noyau, label: "remettre à IPv4", sub: "rôle du destinataire", at: [3, 2], style: muted}
  - {id: fcs, label: "FCS", sub: "4 octets, contrôle d'erreur", at: [4, 2], style: muted}
edges:
  - dst -> port
  - src -> learn
  - typ -> noyau
  - dat -- fcs
```

Les octets bruts de la trame du ping se lisent dans l'ordre du schéma : `42ca e43b 43c7`
est la MAC de destination, celle du routeur ; `160a 01ce 4938` est la MAC source, celle de
`ch03-a1` ; `0800` est l'EtherType, donc le reste est un paquet IPv4, qui commence par
`45`, version 4 et en-tête de vingt octets. L'EtherType est indispensable parce qu'une
même carte transporte plusieurs protocoles : le destinataire s'en sert pour remettre les
données au bon module du noyau. Les valeurs sont tenues dans un registre public de l'IANA.
Le FCS (Frame Check Sequence) est un code de contrôle calculé sur la trame entière, que la
carte vérifie et retire avant de remettre la trame au système. C'est pour cela que
`tcpdump` affiche une longueur de 98 octets, 14 d'en-tête et 84 de paquet IP, sans les 4
octets du FCS.

Le commutateur fait trois gestes avec ces champs. Il apprend : à chaque trame reçue, il
note que la MAC source se trouve derrière le port d'arrivée. Il transmet : si la MAC de
destination est dans sa table, la trame part sur ce seul port. Il inonde : si la
destination est inconnue, ou si c'est l'adresse de diffusion ff:ff:ff:ff:ff:ff, la trame
part sur tous les ports sauf celui d'arrivée. Une entrée est oubliée au bout d'un délai sans
trafic, cinq minutes par défaut sur un pont Linux, ce qui permet de suivre une machine
qu'on débranche et rebranche ailleurs. Après le ping, la table contient la MAC de
`ch03-a1` et celle du routeur, mais pas celle de `ch03-a2`, qui n'a encore rien émis.

Le pont n'a jamais regardé une adresse IP. Il transmettrait de la même façon de l'IPv6 ou
un protocole qu'il ne connaît pas, puisqu'il ne lit que l'en-tête de couche 2. La chaîne
« ARP et commutation », dans la page des chaînes de ce domaine, déroule ces étapes une à
une et montre ce qui casse quand la table est fausse.

## Vérifie-le toi-même

Monte le LAN jetable : un namespace par machine, un pont pour le commutateur, une paire
veth par câble. IPv6 est coupé pour que seules tes trames apparaissent dans la capture.

```bash
for n in ch03-sw ch03-a1 ch03-a2 ch03-r1; do
  sudo ip netns add $n
  sudo ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv4.ip_forward=0
done
sudo ip -n ch03-sw link add br0 type bridge
sudo ip -n ch03-sw link set br0 up
for h in a1 a2 r1; do
  sudo ip link add eth0 netns ch03-$h type veth peer name p-$h netns ch03-sw
  sudo ip -n ch03-sw link set p-$h master br0 up
  sudo ip -n ch03-$h link set eth0 up
done
sudo ip -n ch03-a1 addr add 10.1.0.10/24 dev eth0
sudo ip -n ch03-a2 addr add 10.1.0.11/24 dev eth0
sudo ip -n ch03-r1 addr add 10.1.0.1/24 dev eth0
sudo ip -n ch03-a1 route add default via 10.1.0.1
sudo ip -n ch03-a2 route add default via 10.1.0.1
```

- `ip netns add` : crée un namespace réseau, une pile réseau isolée qui joue une machine.
- `sysctl -qw` : `-w` écrit les valeurs, `-q` n'affiche rien.
- `disable_ipv6=1` : coupe IPv6, pour que la capture ne montre pas ses annonces automatiques.
- `ip_forward=0` : cette machine ne route pas ; un namespace neuf hérite sinon la valeur de l'hôte.
- `ip -n ch03-sw` : exécute la commande `ip` dans le namespace `ch03-sw`.
- `type bridge` : crée un pont Linux, un commutateur logiciel.
- `type veth peer name p-$h netns ch03-sw` : une paire d'interfaces reliées comme un câble, `eth0` d'un côté, `p-$h` dans le commutateur.
- `master br0` : branche le port sur le pont ; `up` l'active.
- `addr add` et `route add default via` : l'adresse de la machine et sa passerelle.

Note la MAC de chaque machine, puis prédis le contenu de la table du pont avant tout trafic.

```bash
for h in a1 a2 r1; do sudo ip netns exec ch03-$h ip -br link show eth0; done
sudo ip netns exec ch03-sw bridge fdb show br br0 dynamic
```

- `ip netns exec ch03-$h` : lance la commande dans le namespace de la machine.
- `-br` : affichage bref, une ligne par interface.
- `bridge fdb show br br0` : la table de transmission du pont `br0`.
- `dynamic` : ne garde que les entrées apprises, pas les adresses propres du pont.

```console
eth0@if7         UP             16:0a:01:ce:49:38 <BROADCAST,MULTICAST,UP,LOWER_UP>
eth0@if8         UP             ea:39:db:14:be:e3 <BROADCAST,MULTICAST,UP,LOWER_UP>
eth0@if9         UP             42:ca:e4:3b:43:c7 <BROADCAST,MULTICAST,UP,LOWER_UP>
```

La table est vide : la seconde commande n'affiche rien. Lance une capture sur le pont dans
un second terminal, puis un ping depuis `ch03-a1`.

```bash
sudo ip netns exec ch03-sw tcpdump -i br0 -nn -e arp or icmp
```

- `-i br0` : écoute sur le pont, qui voit passer toutes les trames.
- `-nn` : n'essaie de traduire ni les adresses ni les ports en noms.
- `-e` : affiche l'en-tête Ethernet, avec les MAC et l'EtherType.
- `arp or icmp` : filtre de capture, ne garde que l'ARP et le ping.

```bash
sudo ip netns exec ch03-a1 ping -c1 10.1.0.1
```

- `-c1` : une seule requête d'écho.

```console
03:47:17.057292 16:0a:01:ce:49:38 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.1 tell 10.1.0.10, length 28
03:47:17.057332 42:ca:e4:3b:43:c7 > 16:0a:01:ce:49:38, ethertype ARP (0x0806), length 42: Reply 10.1.0.1 is-at 42:ca:e4:3b:43:c7, length 28
03:47:17.057341 16:0a:01:ce:49:38 > 42:ca:e4:3b:43:c7, ethertype IPv4 (0x0800), length 98: 10.1.0.10 > 10.1.0.1: ICMP echo request, id 33250, seq 1, length 64
03:47:17.057354 42:ca:e4:3b:43:c7 > 16:0a:01:ce:49:38, ethertype IPv4 (0x0800), length 98: 10.1.0.1 > 10.1.0.10: ICMP echo reply, id 33250, seq 1, length 64
```

Relis la table et la durée de vie de ses entrées.

```bash
sudo ip netns exec ch03-sw bridge fdb show br br0 dynamic
sudo ip netns exec ch03-sw ip -d link show br0
```

- `-d` : affichage détaillé, avec les paramètres du pont, dont `ageing_time`.

```console
16:0a:01:ce:49:38 dev p-a1 master br0
42:ca:e4:3b:43:c7 dev p-r1 master br0
[…] ageing_time 30000 […]
```

Deux MAC apprises, chacune sur son port ; celle de `ch03-a2` manque. `ageing_time` est en
centièmes de seconde : 30000 vaut cinq minutes. Pour voir les octets bruts, capture une
seule trame en hexadécimal pendant un nouveau ping.

```bash
sudo ip netns exec ch03-sw tcpdump -i br0 -nn -e -c1 -xx icmp
```

- `-c1` : s'arrête après une trame.
- `-xx` : affiche la trame en hexadécimal, en-tête Ethernet compris.

```console
03:47:22.100159 16:0a:01:ce:49:38 > 42:ca:e4:3b:43:c7, ethertype IPv4 (0x0800), length 98: 10.1.0.10 > 10.1.0.1: ICMP echo request, id 33530, seq 1, length 64
	0x0000:  42ca e43b 43c7 160a 01ce 4938 0800 4500
	0x0010:  0054 8033 4000 4001 a669 0a01 000a 0a01
[…]
```

Supprime le LAN jetable.

```bash
for n in ch03-sw ch03-a1 ch03-a2 ch03-r1; do sudo ip netns del $n; done
```

- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Un commutateur sait où se trouve chaque machine dès qu'on la branche. » Il ne sait rien
avant d'avoir reçu une trame de cette machine : la capture montre une table vide, puis
remplie seulement avec les MAC qui ont émis. Une machine silencieuse reste inconnue, et
les trames qui lui sont destinées sont inondées sur tous les ports jusqu'à ce qu'elle
réponde.

## Relances probables

- **Pourquoi la réponse ARP n'a-t-elle pas été inondée ?** Parce que la requête, diffusée
  juste avant, a appris au pont où se trouvait la MAC de `ch03-a1`. La réponse, adressée à
  cette MAC, est partie sur le seul port `p-a1` ; [[eth-arp]] détaille l'échange.
- **Que se passe-t-il si deux ports annoncent la même MAC source ?** Le pont déplace
  l'entrée à chaque trame, et le trafic part tantôt vers l'un, tantôt vers l'autre. C'est
  le sujet de [[eth-mac-flapping]].
- **Quelle différence avec un routeur ?** Le routeur lit l'adresse IP de destination,
  décrémente le TTL et réécrit l'en-tête Ethernet à chaque saut. Le commutateur transmet la
  trame sans la modifier.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc894.html — RFC 894, « Frame Format » : IPv4 est transporté avec l'EtherType 0800, dans un champ de données de 46 à 1500 octets complété au besoin.
- #link https://www.iana.org/assignments/ieee-802-numbers/ieee-802-numbers.xhtml#ieee-802-numbers-1 — Registre IANA des EtherTypes : 0800 IPv4, 0806 ARP, 86DD IPv6, 8100 étiquette VLAN.
- #link https://wiki.wireshark.org/Ethernet — Wireshark, « Packet format » : l'ordre des champs, les 4 octets du FCS et le fait que la plupart des cartes ne remettent pas le FCS aux outils de capture.
- #link https://docs.kernel.org/networking/bridge.html#bridge-netlink-attributes — Ethernet Bridging, attribut `IFLA_BR_AGEING_TIME` : durée de vie d'une entrée de la FDB, 300 × USER_HZ par défaut ; section FAQ : le pont n'utilise que les en-têtes de couche 2.
- #link https://man7.org/linux/man-pages/man8/bridge.8.html — bridge(8) : `bridge fdb show`, et l'inondation du trafic sans entrée dans la FDB.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : les options `-e`, `-nn`, `-c` et `-xx`.
