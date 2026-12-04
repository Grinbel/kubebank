---
id: eth-boucle-stp
titre: "Que se passe-t-il quand on boucle deux commutateurs, et que fait STP ?"
niveau: 3
tags: [stp, boucle, diffusion, bridge]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre pourquoi une boucle de couche 2 est catastrophique alors qu'une
boucle de routage s'éteint d'elle-même, et comment le Spanning Tree l'empêche. Il écoute
si tu cites l'absence de TTL, la racine élue et le port bloqué, et si tu connais le prix
de la protection : un délai avant que le port transmette. La réponse qui l'inquiète :
« deux câbles entre deux commutateurs, c'est de la redondance, donc c'est mieux ».

## Réponse en 30 secondes

Quand deux commutateurs sont reliés par deux câbles, une trame de diffusion entre dans la
boucle et n'en sort plus. Chaque commutateur l'inonde sur ses autres ports, donc l'autre
la renvoie, et ainsi de suite. Une trame Ethernet n'a pas de TTL, aucun compteur ne
l'arrête, et les copies se multiplient jusqu'à saturer les liens et les processeurs : c'est
la tempête de diffusion. Le Spanning Tree Protocol, STP, l'empêche. Les commutateurs
échangent des messages appelés BPDU, élisent une racine, celle qui a le plus petit
identifiant, puis chacun garde le meilleur chemin vers elle et bloque les ports
redondants. Il reste un arbre sans boucle, et le port bloqué reprend du service si un
lien tombe.

## Comprendre

Le cas : deux ponts Linux, `ch03-s1` et `ch03-s2`, reliés par deux câbles, `l1` et `l2`,
avec une machine sur chacun. STP est désactivé, ce qui est la valeur par défaut d'un pont
Linux. `ch03-h1` envoie une seule requête ARP, donc une seule trame de diffusion. Une
seconde plus tard, le compteur de trames reçues sur `l1` affiche 155 524 trames, et
238 596 la seconde suivante. Il ne s'arrête qu'au moment où l'on coupe `l2`.

```diagram
type: blocks
caption: Avec deux câbles et sans STP, une diffusion tourne sans fin entre s1 et s2. STP élit s2 racine et bloque l2 du côté de s1 ; il reste un seul chemin.
nodes:
  - {id: h1, label: ch03-h1, sub: "une requête ARP", at: [1, 1], style: ext}
  - {id: s1, label: ch03-s1, sub: "bridge_id 8000.16:90:…", at: [2, 1]}
  - {id: s2, label: ch03-s2, sub: "racine : 8000.6:e7:…", at: [3, 1], style: accent}
  - {id: h2, label: ch03-h2, sub: "10.5.0.2", at: [4, 1], style: ext}
  - {id: bl, label: "l2 bloqué", sub: "côté s1, état blocking", at: [2, 2], w: 2, style: muted}
edges:
  - h1 -> s1
  - s1 <-> s2: "l1 : forwarding"
  - s2 -> h2
  - s1 -- bl
```

Le mécanisme de la tempête tient en deux faits. D'abord, un commutateur inonde une
diffusion sur tous ses ports sauf celui d'arrivée : la trame reçue par `l1` repart par
`l2`, et réciproquement. Ensuite, l'en-tête Ethernet ne contient que deux adresses et un
EtherType : il n'y a aucun champ que chaque saut décrémenterait, contrairement au TTL
d'un paquet IP qui finit par tuer une boucle de routage. La trame tourne donc
indéfiniment. Les tables d'apprentissage deviennent folles au passage, parce que la MAC
de `ch03-h1` arrive alternativement par les deux câbles, ce qui fait sauter son entrée d'un
port à l'autre, le symptôme décrit dans [[eth-mac-flapping]].

STP règle le problème en supprimant logiquement les liens en trop. Chaque pont a un
identifiant, le bridge ID, formé d'une priorité, 32768 par défaut, et de sa MAC. Les
ponts s'échangent des BPDU (Bridge Protocol Data Units), et celui dont l'identifiant est le
plus petit devient la racine. Ici, `ch03-s2` gagne avec 8000.6:e7:d4:c8:a6:6a, plus petit
que 8000.16:90:2c:97:20:7d, puisque les priorités sont égales et que 06 précède 16. Tous
ses ports transmettent. `l1` et `l2` coûtent autant l'un que l'autre ; à coût égal,
`ch03-s1` garde vers la racine le port qui reçoit les BPDU du plus petit identifiant de port
de la racine, `l1`, et met `l2` en état `blocking` : ce port écoute toujours les BPDU, mais ne transmet plus de
trames. Le même ping passe, et la diffusion ne fait plus qu'un passage.

La protection a un prix. Un port ne transmet pas dès qu'il s'allume : il passe par les
états `listening` puis `learning`, chacun pendant `forward_delay`, 15 secondes par défaut,
soit environ 30 secondes avant `forwarding`. La sortie relevée à 3 secondes montre les trois
ports de `ch03-s2` encore en `listening`. C'est le délai que l'on voit au branchement d'un
serveur sur un commutateur classique. RSTP, la version rapide du protocole, a remplacé STP
dans la norme 802.1D-2004 ; le noyau Linux fournit STP lui-même et peut confier le
protocole à un démon en espace utilisateur, comme mstpd.

## Vérifie-le toi-même

Monte deux commutateurs reliés par deux câbles, sans STP. La tempête qui suit occupe un
processeur tant que la boucle existe, ne la laisse pas tourner.

```bash
for n in ch03-s1 ch03-s2 ch03-h1 ch03-h2; do
  sudo ip netns add $n
  sudo ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv4.ip_forward=0
done
for s in s1 s2; do sudo ip -n ch03-$s link add br0 type bridge; done
sudo ip link add eth0 netns ch03-h1 type veth peer name p-h1 netns ch03-s1
sudo ip link add eth0 netns ch03-h2 type veth peer name p-h2 netns ch03-s2
sudo ip link add l1 netns ch03-s1 type veth peer name l1 netns ch03-s2
sudo ip link add l2 netns ch03-s1 type veth peer name l2 netns ch03-s2
for p in p-h1 l1 l2; do sudo ip -n ch03-s1 link set $p master br0 up; done
for p in p-h2 l1 l2; do sudo ip -n ch03-s2 link set $p master br0 up; done
sudo ip -n ch03-h1 addr add 10.5.0.1/24 dev eth0
sudo ip -n ch03-h2 addr add 10.5.0.2/24 dev eth0
for h in h1 h2; do sudo ip -n ch03-$h link set eth0 up; done
```

- `ip netns add` : un namespace par commutateur et par machine.
- `ip -n ch03-s1` : exécute la commande `ip` dans le namespace donné.
- `sysctl -qw … disable_ipv6=1 … ip_forward=0` : coupe IPv6 et le routage, pour que seules tes trames circulent.
- `type bridge` : un pont Linux, sans STP par défaut.
- `type veth peer name l1 netns ch03-s2` : un câble `l1` entre les deux commutateurs ; `l2` est le second câble, celui qui ferme la boucle.
- `master br0 up` : branche le port sur le pont et l'active.

Allume les deux ponts, vérifie l'état des ports, puis envoie une seule diffusion et lis le
compteur de `l1` deux fois, à une seconde d'intervalle.

```bash
sudo ip netns exec ch03-s1 ip link set br0 up
sudo ip netns exec ch03-s2 ip link set br0 up
sleep 2
sudo ip netns exec ch03-s1 bridge link
sudo ip netns exec ch03-h1 arping -c1 -I eth0 10.5.0.99
sudo ip netns exec ch03-s1 ip -s link show l1
sleep 1
sudo ip netns exec ch03-s1 ip -s link show l1
```

- `sleep 2` : laisse aux câbles le temps de passer à l'état actif ; une diffusion envoyée
  plus tôt arrive sur des ports encore `disabled` côté `ch03-s2` et la boucle ne démarre pas.
- `bridge link` : les ports du pont et leur état STP.
- `arping -c1 -I eth0` : une seule requête ARP, diffusée par `eth0`.
- `ip -s link show l1` : `-s` ajoute les compteurs de l'interface.

```console
7: p-h1@br0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
8: l1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
9: l2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
[…]
    RX:  bytes packets errors dropped  missed   mcast
       6532008  155524      0       0       0       0
[…]
    RX:  bytes packets errors dropped  missed   mcast
      10021032  238596      0       0       0       0
```

Coupe la boucle tout de suite, et vérifie que le compteur se stabilise.

```bash
sudo ip netns exec ch03-s1 ip link set l2 down
sleep 1
sudo ip netns exec ch03-s1 ip -s link show l1
```

- `ip link set l2 down` : désactive le second câble, ce qui ouvre la boucle.

```console
    RX:  bytes packets errors dropped  missed   mcast
      10036194  238957      0       0       0       0
```

Supprime ce montage avec le nettoyage de fin de section, remonte-le à l'identique, puis
active STP sur les deux ponts avant de les allumer. Prédis quel port sera bloqué.

```bash
sudo ip netns exec ch03-s1 ip link set br0 type bridge stp_state 1
sudo ip netns exec ch03-s1 ip link set br0 up
sudo ip netns exec ch03-s2 ip link set br0 type bridge stp_state 1
sudo ip netns exec ch03-s2 ip link set br0 up
sleep 3
sudo ip netns exec ch03-s2 bridge link
```

- `type bridge stp_state 1` : active le Spanning Tree sur le pont.
- `sleep 3` : regarde les ports trois secondes après l'allumage.

```console
7: p-h2@br0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state listening priority 32 cost 2
8: l1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state listening priority 32 cost 2
9: l2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state listening priority 32 cost 2
```

Trente-deux secondes plus tard, lis l'état des deux ponts et leurs identifiants.

```bash
sudo ip netns exec ch03-s1 bridge link
sudo ip netns exec ch03-s2 bridge link
sudo ip netns exec ch03-s2 ip -d link show br0 | grep -oE '(forward_delay|stp_state|priority|root_id|bridge_id|root_port|root_path_cost) [^ ]+'
sudo ip netns exec ch03-s1 ip -d link show br0 | grep -oE '(bridge_id|root_id) [^ ]+'
```

- `ip -d link show br0` : les paramètres détaillés du pont.
- `grep -oE` : `-o` n'affiche que les morceaux qui correspondent, `-E` active les expressions étendues pour les parenthèses et `|`.

```console
7: p-h1@br0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
8: l1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
9: l2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state blocking priority 32 cost 2

7: p-h2@br0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
8: l1: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
9: l2: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 master br0 state forwarding priority 32 cost 2
forward_delay 1500
stp_state 1
priority 32768
bridge_id 8000.6:e7:d4:c8:a6:6a
root_port 0
root_path_cost 0
bridge_id 8000.16:90:2c:97:20:7d
```

`ch03-s2` n'a pas de port racine et un coût nul vers la racine : c'est lui, la racine. Dans
un second terminal, écoute l'ARP chez `ch03-h2`, puis renvoie une diffusion et pinge à
travers l'arbre.

```bash
sudo ip netns exec ch03-h2 tcpdump -i eth0 -nn -e arp
```

- `-i eth0` : l'interface de `ch03-h2` ; `-nn` : sans noms ; `-e` : les MAC ; `arp` :
  seulement l'ARP.

```bash
sudo ip netns exec ch03-h1 arping -c1 -I eth0 10.5.0.99
sudo ip netns exec ch03-h1 ping -c1 10.5.0.2
```

- `arping -c1 -I eth0` : une seule requête ARP ; `ping -c1` : une requête d'écho vers
  `ch03-h2`.

```console
04:15:30.475210 ca:34:0a:1d:64:15 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.5.0.99 (ff:ff:ff:ff:ff:ff) tell 10.5.0.1, length 28
```

```console
64 bytes from 10.5.0.2: icmp_seq=1 ttl=64 time=0.059 ms
```

Une seule copie de la requête arrive chez `ch03-h2`, au lieu de cent cinquante mille
trames par seconde : la diffusion n'a fait qu'un passage. Le compteur de `l1` ne sert plus
de mesure ici, parce que la racine y envoie aussi un BPDU toutes les deux secondes.

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Deux câbles entre deux commutateurs doublent la bande passante et la redondance. » Sans
protocole, ils créent une boucle : une seule requête ARP a produit plus de 150 000 trames
en une seconde. Avec STP, l'un des câbles est bloqué et ne sert qu'en secours. Pour
additionner réellement deux liens, il faut les agréger en un lien logique, par exemple
avec le mode 802.3ad du pilote bonding de Linux.

## Relances probables

- **Comment choisis-tu quel commutateur devient racine ?** En baissant sa priorité, par
  exemple `ip link set br0 type bridge priority 4096`. On place la racine au cœur du
  réseau, jamais sur un équipement d'accès pris au hasard par sa MAC.
- **Pourquoi un serveur fraîchement branché reste-t-il muet une demi-minute ?** Parce que
  son port passe par `listening` puis `learning`, 15 secondes chacun par défaut, avant de
  transmettre. La sortie à 3 secondes le montre : tous les ports sont encore en
  `listening`.
- **Les VPC ont-ils besoin de STP ?** Non : le réseau virtuel ne transmet pas de diffusion
  et n'a pas de boucle de couche 2 exposée au client ; les questions de couche 2 y changent
  de nature, voir [[eth-proxy-arp]].

## Sources

- #link https://docs.kernel.org/networking/bridge.html#stp — Ethernet Bridging, section STP : états des ports, élection de la racine par le plus petit bridge ID (priorité, 32768 par défaut, et MAC), ports racine et désignés, et remplacement de STP par RSTP dans 802.1D-2004.
- #link https://docs.kernel.org/networking/bridge.html#stp-mode-selection — Ethernet Bridging, « STP mode selection » : le noyau délègue au besoin à un démon STP en espace utilisateur, comme mstpd.
- #link https://docs.kernel.org/networking/bridge.html#bridge-netlink-attributes — Ethernet Bridging, `IFLA_BR_FORWARD_DELAY` : temps passé en LISTENING puis en LEARNING, 15 × USER_HZ par défaut ; `IFLA_BR_STP_STATE` : STP désactivé par défaut.
- #link https://wiki.wireshark.org/Ethernet — Wireshark, « Packet format » : l'en-tête Ethernet ne contient que les deux adresses MAC et le champ type ou longueur, aucun champ de durée de vie.
- #link https://docs.kernel.org/networking/bonding.html — Linux Ethernet Bonding Driver, mode « 802.3ad or 4 » : agrégation dynamique de liens selon la norme 802.3ad, tous les liens actifs servent.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8), type bridge : `stp_state`, `priority` et `forward_delay`.
