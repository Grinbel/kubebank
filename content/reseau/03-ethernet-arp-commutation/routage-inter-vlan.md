---
id: eth-routage-inter-vlan
titre: "Comment deux VLAN communiquent-ils ?"
niveau: 3
tags: [vlan, routage, trunk, svi]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un VLAN est un domaine de diffusion fermé, et qu'il faut
une fonction de couche 3 pour en sortir. Il attend les deux montages courants, le routeur
sur un bâton et l'interface de VLAN d'un commutateur de niveau 3, avec leurs limites. La
réponse qui l'inquiète : « on met le port en trunk et les VLAN se voient ».

## Réponse en 30 secondes

Deux VLAN sont deux réseaux de couche 2 séparés, donc deux sous-réseaux IP, et seul un
routage les relie. Le montage le plus économe est le routeur sur un bâton : un seul lien
trunk entre le commutateur et le routeur, et sur le routeur une sous-interface par VLAN,
chacune avec l'adresse de passerelle de son sous-réseau. Une trame part étiquetée VLAN 10
vers le routeur, qui la route et la renvoie sur le même lien étiquetée VLAN 20. Le second
montage met le routage dans le commutateur lui-même : une interface virtuelle par VLAN,
une SVI, porte la passerelle, et le trafic ne quitte plus l'équipement. Dans les deux cas,
chaque hôte garde sa passerelle dans son propre VLAN.

## Comprendre

Le cas reprend le commutateur jetable de [[eth-vlan]] : `ch03-a1` sur un port d'accès du
VLAN 10, `ch03-a2` sur un port d'accès du VLAN 20, et le port du routeur `ch03-r1` en trunk
pour les deux. Chaque VLAN reçoit son sous-réseau : 10.10.0.0/24 pour le VLAN 10,
10.20.0.0/24 pour le VLAN 20. Sur le routeur, `ip link add link eth0 name eth0.10 type
vlan id 10` crée une sous-interface : une interface logique attachée à `eth0` qui
n'émet et ne reçoit que des trames étiquetées 10. Elle reçoit l'adresse 10.10.0.1, et
`eth0.20` reçoit 10.20.0.1.

```diagram
type: blocks
caption: Routeur sur un bâton. La même trame traverse deux fois le trunk, étiquetée 10 à l'aller vers r1, étiquetée 20 au retour vers a2.
nodes:
  - {id: a1, label: ch03-a1, sub: "VLAN 10, 10.10.0.10", at: [1, 1]}
  - {id: sw, label: commutateur, sub: "accès 10 | accès 20 | trunk", at: [2, 1]}
  - {id: r1, label: "ch03-r1", sub: "eth0.10 .1 | eth0.20 .1", at: [3, 1], style: accent}
  - {id: a2, label: ch03-a2, sub: "VLAN 20, 10.20.0.11", at: [1, 2]}
edges:
  - a1 -> sw: sans étiquette
  - sw <-> r1: "trunk : vlan 10 puis vlan 20"
  - sw -> a2: sans étiquette
```

La capture sur le trunk montre quatre trames pour un seul échange de ping. La requête
arrive au routeur avec l'étiquette `vlan 10`, en destination de la MAC du routeur.
Le routeur la reçoit sur `eth0.10`, consulte sa table, qui contient deux routes
connectées, une par sous-interface, et la renvoie par `eth0.20`. Elle repart donc sur le
même câble, étiquetée `vlan 20`, avec la MAC de `ch03-a2` en destination. La réponse
fait le chemin inverse. Le `traceroute` le confirme : un saut par 10.10.0.1, puis la
destination, et le TTL reçu vaut 63, preuve qu'un routeur l'a décrémenté.

Ce montage a une limite de débit évidente : tout le trafic entre VLAN passe deux fois
par le même lien, à l'aller et au retour. C'est pour cela que les commutateurs de niveau
3 routent eux-mêmes. Une SVI (Switch Virtual Interface) est une interface de couche 3
attachée à un VLAN à l'intérieur du commutateur. Le pont Linux fait la même chose : on
déclare le VLAN sur le pont lui-même, puis on crée `br0.10` et `br0.20` au-dessus de
`br0`, avec les adresses de passerelle. La seconde expérience retire le routeur du chemin,
et le ping comme le `traceroute` donnent le même résultat, mais les trames du ping ne quittent
plus le commutateur : une capture sur le port du routeur ne voit passer que les
diffusions ARP des deux VLAN, que le trunk reçoit toujours.

Deux erreurs reviennent en panne réelle. La première : le VLAN n'est pas autorisé sur le
trunk, et la sous-interface du routeur ne reçoit rien. `bridge vlan show` le montre
immédiatement. La seconde : un hôte a pour passerelle l'adresse de l'autre VLAN. Il fait
alors un ARP pour une adresse qui n'est pas dans son domaine de diffusion, ce que décrit
[[eth-arp-hors-reseau]], et n'obtient jamais de réponse. Dans un datacenter moderne, le
routage entre segments se fait souvent sur chaque commutateur d'accès, et les VLAN sont
transportés au-dessus d'un réseau routé par VXLAN, traité dans [[vpn-vxlan]].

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

Configure les VLAN comme dans [[eth-vlan]], puis un sous-réseau par VLAN avec sa passerelle.

```bash
for h in a1 a2 r1; do sudo ip netns exec ch03-$h ip addr flush dev eth0; done
sudo ip netns exec ch03-sw ip link set br0 type bridge vlan_filtering 1
sudo ip netns exec ch03-sw bridge vlan del dev p-a1 vid 1
sudo ip netns exec ch03-sw bridge vlan add dev p-a1 vid 10 pvid untagged
sudo ip netns exec ch03-sw bridge vlan del dev p-a2 vid 1
sudo ip netns exec ch03-sw bridge vlan add dev p-a2 vid 20 pvid untagged
sudo ip netns exec ch03-sw bridge vlan del dev p-r1 vid 1
sudo ip netns exec ch03-sw bridge vlan add dev p-r1 vid 10
sudo ip netns exec ch03-sw bridge vlan add dev p-r1 vid 20
sudo ip netns exec ch03-a1 ip addr add 10.10.0.10/24 dev eth0
sudo ip netns exec ch03-a2 ip addr add 10.20.0.11/24 dev eth0
```

- `ip addr flush dev eth0` : retire les adresses posées par le montage.
- `vlan_filtering 1` : le pont tient compte des VLAN.
- `bridge vlan del … vid 1` : retire le VLAN 1 par défaut ; `vid 10 pvid untagged` : port d'accès du VLAN 10 ; `vid 10` et `vid 20` seuls : port trunk.

Crée les sous-interfaces du routeur et les passerelles des hôtes.

```bash
sudo ip netns exec ch03-r1 ip link add link eth0 name eth0.10 type vlan id 10
sudo ip netns exec ch03-r1 ip link add link eth0 name eth0.20 type vlan id 20
sudo ip netns exec ch03-r1 ip addr add 10.10.0.1/24 dev eth0.10
sudo ip netns exec ch03-r1 ip addr add 10.20.0.1/24 dev eth0.20
sudo ip netns exec ch03-r1 ip link set eth0.10 up
sudo ip netns exec ch03-r1 ip link set eth0.20 up
sudo ip netns exec ch03-r1 sysctl -w net.ipv4.ip_forward=1
sudo ip netns exec ch03-a1 ip route add default via 10.10.0.1
sudo ip netns exec ch03-a2 ip route add default via 10.20.0.1
sudo ip netns exec ch03-r1 ip -d link show eth0.10
sudo ip netns exec ch03-r1 ip route
```

- `link eth0` : l'interface physique qui porte la sous-interface.
- `type vlan id 10` : la sous-interface ajoute et retire l'étiquette 10.
- `sysctl -w net.ipv4.ip_forward=1` : le routeur transmet entre ses interfaces.
- `ip -d link show` : affichage détaillé, avec le protocole et le numéro de VLAN.

```console
net.ipv4.ip_forward = 1
7: eth0.10@eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 9a:34:00:98:82:37 brd ff:ff:ff:ff:ff:ff promiscuity 0  allmulti 0 minmtu 0 maxmtu 65535
    vlan protocol 802.1Q id 10 <REORDER_HDR> […]
10.10.0.0/24 dev eth0.10 proto kernel scope link src 10.10.0.1
10.20.0.0/24 dev eth0.20 proto kernel scope link src 10.20.0.1
```

Ouvre une capture sur le trunk, côté routeur, puis pinge d'un VLAN à l'autre. Prédis le
nombre de trames.

```bash
sudo ip netns exec ch03-r1 tcpdump -i eth0 -nn -e icmp
```

- `-i eth0` : l'interface physique, où les trames portent leur étiquette.
- `-nn` : sans noms ; `-e` : affiche les MAC et l'étiquette ; `icmp` : seulement le ping.

```bash
sudo ip netns exec ch03-a1 ping -c1 10.20.0.11
sudo ip netns exec ch03-a1 traceroute -n 10.20.0.11
```

- `ping -c1` : une requête d'écho.
- `traceroute -n` : liste les routeurs traversés, sans résolution de noms.

```console
64 bytes from 10.20.0.11: icmp_seq=1 ttl=63 time=0.158 ms
```

```console
03:47:02.354456 4e:ed:96:df:a6:07 > 9a:34:00:98:82:37, ethertype 802.1Q (0x8100), length 102: vlan 10, p 0, ethertype IPv4 (0x0800), 10.10.0.10 > 10.20.0.11: ICMP echo request, id 32314, seq 1, length 64
03:47:02.354496 9a:34:00:98:82:37 > d6:93:ee:f3:22:89, ethertype 802.1Q (0x8100), length 102: vlan 20, p 0, ethertype IPv4 (0x0800), 10.10.0.10 > 10.20.0.11: ICMP echo request, id 32314, seq 1, length 64
03:47:02.354512 d6:93:ee:f3:22:89 > 9a:34:00:98:82:37, ethertype 802.1Q (0x8100), length 102: vlan 20, p 0, ethertype IPv4 (0x0800), 10.20.0.11 > 10.10.0.10: ICMP echo reply, id 32314, seq 1, length 64
03:47:02.354514 9a:34:00:98:82:37 > 4e:ed:96:df:a6:07, ethertype 802.1Q (0x8100), length 102: vlan 10, p 0, ethertype IPv4 (0x0800), 10.20.0.11 > 10.10.0.10: ICMP echo reply, id 32314, seq 1, length 64
```

```console
traceroute to 10.20.0.11 (10.20.0.11), 30 hops max, 60 byte packets
 1  10.10.0.1  0.034 ms  0.006 ms  0.006 ms
 2  10.20.0.11  0.018 ms  0.008 ms  0.008 ms
```

Pour la variante SVI, repars d'un LAN jetable neuf configuré jusqu'aux adresses et
passerelles des hôtes, sans sous-interfaces sur `ch03-r1`. Le pont porte les passerelles.

```bash
sudo ip netns exec ch03-sw bridge vlan add dev br0 vid 10 self
sudo ip netns exec ch03-sw bridge vlan add dev br0 vid 20 self
sudo ip netns exec ch03-sw ip link add link br0 name br0.10 type vlan id 10
sudo ip netns exec ch03-sw ip link add link br0 name br0.20 type vlan id 20
sudo ip netns exec ch03-sw ip addr add 10.10.0.1/24 dev br0.10
sudo ip netns exec ch03-sw ip addr add 10.20.0.1/24 dev br0.20
sudo ip netns exec ch03-sw ip link set br0.10 up
sudo ip netns exec ch03-sw ip link set br0.20 up
sudo ip netns exec ch03-sw sysctl -w net.ipv4.ip_forward=1
sudo ip netns exec ch03-sw bridge vlan show
```

- `bridge vlan add dev br0 vid 10 self` : `self` déclare le VLAN sur le pont lui-même, pour que le système puisse y émettre et y recevoir.
- `ip link add link br0 … type vlan id 10` : l'interface de VLAN au-dessus du pont, la SVI.
- `ip_forward=1` : le commutateur route entre ses SVI.

```console
net.ipv4.ip_forward = 1
port              vlan-id
br0               1 PVID Egress Untagged
                  10
                  20
p-a1              10 PVID Egress Untagged
p-a2              20 PVID Egress Untagged
p-r1              10
                  20
```

```bash
sudo ip netns exec ch03-a1 ping -c1 10.20.0.11
sudo ip netns exec ch03-a1 traceroute -n 10.20.0.11
```

```console
64 bytes from 10.20.0.11: icmp_seq=1 ttl=63 time=0.074 ms
```

```console
traceroute to 10.20.0.11 (10.20.0.11), 30 hops max, 60 byte packets
 1  10.10.0.1  0.022 ms  0.005 ms  0.005 ms
 2  10.20.0.11  0.018 ms  0.008 ms  0.008 ms
```

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Un port trunk fait communiquer les VLAN. » Un trunk transporte plusieurs VLAN sur un même
câble en gardant chaque trame dans le sien, grâce à l'étiquette ; il ne les mélange jamais.
La capture le montre : la requête ne passe du VLAN 10 au VLAN 20 qu'après avoir été
routée par `ch03-r1`, avec un TTL décrémenté.

## Relances probables

- **Où filtres-tu le trafic entre VLAN ?** Sur l'équipement qui route, puisque c'est le
  seul point de passage : règles de pare-feu sur la chaîne `forward` du routeur, comme dans
  [[nat-stateful]].
- **Le routeur sur un bâton est-il un goulet d'étranglement ?** Oui : tout le trafic entre
  VLAN traverse deux fois le même lien. On le réserve aux petits sites ; ailleurs, le
  commutateur route lui-même par ses SVI.
- **Comment le routeur répond-il à l'ARP dans chaque VLAN ?** Chaque sous-interface répond
  pour sa propre adresse, dans son VLAN, avec la même MAC : le domaine de diffusion est
  séparé par l'étiquette, pas par la MAC.

## Sources

- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8), type `vlan` : `ip link add link DEVICE name NAME type vlan id VLANID` crée une interface 802.1Q au-dessus d'une interface existante.
- #link https://man7.org/linux/man-pages/man8/bridge.8.html — bridge(8), `bridge vlan add` : les mots `pvid`, `untagged` et `self`, qui configure le VLAN sur le pont lui-même.
- #link https://docs.kernel.org/networking/bridge.html#vlan — Ethernet Bridging, section VLAN : chaque VLAN est un domaine de diffusion isolé, et le pont transmet selon la MAC et l'étiquette.
- #link https://man7.org/linux/man-pages/man8/traceroute.8.html — traceroute(8) : l'option `-n`, et la liste des passerelles traversées.
