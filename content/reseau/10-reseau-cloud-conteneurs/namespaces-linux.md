---
id: cld-namespaces-linux
titre: "Comment un conteneur a-t-il son propre réseau ?"
niveau: 2
tags: [conteneurs, netns, veth, nat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu vois les pièces du noyau derrière « le réseau Docker » : un
namespace réseau, une paire veth, un pont, une route et une traduction d'adresse. La
réponse qui inquiète est « Docker crée un réseau virtuel », qui ne permet de dépanner ni un
conteneur qui ne sort pas ni deux conteneurs qui ne se voient pas.

## Réponse en 30 secondes

Un conteneur a son propre namespace réseau : une pile réseau isolée, avec ses interfaces,
ses routes, ses règles de pare-feu et ses ports. Pour le brancher, le moteur crée une paire
veth, un câble virtuel à deux bouts : un bout devient le `eth0` du conteneur, l'autre reste
sur l'hôte et se branche sur un pont, un commutateur logiciel. Le conteneur reçoit une
adresse privée et une route par défaut vers l'adresse du pont. Pour sortir, l'hôte doit
transmettre les paquets entre interfaces, avec `ip_forward`, et traduire la source privée
en sa propre adresse, avec une règle `masquerade`. Sans l'un des deux, le conteneur ne
joint que ses voisins.

## Comprendre

Le laboratoire refait ce montage à la main. Le namespace `ch10-hote` joue l'hôte, avec son
interface `eth0` en 198.51.100.2 vers un réseau extérieur représenté par `ch10-net`, en
198.51.100.1. Deux conteneurs, `ch10-c1` et `ch10-c2`, reçoivent 10.88.0.2 et 10.88.0.3,
branchés sur un pont nommé `docker0` par analogie, qui porte 10.88.0.1.

```diagram
type: blocks
caption: Chaque conteneur est relié au pont par une paire veth ; l'hôte route vers l'extérieur et traduit la source privée.
nodes:
  - {id: c1, label: ch10-c1 eth0, sub: "10.88.0.2", at: [1, 1]}
  - {id: c2, label: ch10-c2 eth0, sub: "10.88.0.3", at: [1, 2]}
  - {id: br, label: pont docker0, sub: "10.88.0.1", at: [2, 1], style: accent}
  - {id: host, label: eth0 de l'hôte, sub: "masquerade, 198.51.100.2", at: [3, 1]}
  - {id: net, label: ch10-net, sub: "198.51.100.1", at: [4, 1], style: ext}
groups:
  - {label: "namespace ch10-hote", from: [2, 1], to: [3, 1]}
edges:
  - c1 -- br: veth-c1
  - c2 -- br: veth-c2
  - br -> host: ip_forward
  - host -> net: src 198.51.100.2
```

Un namespace réseau isole tout ce qui touche au réseau : interfaces, piles IPv4 et IPv6,
tables de routage, règles de pare-feu, ports. Un namespace neuf ne contient que
l'interface de boucle locale. Il faut donc lui amener une interface de l'extérieur, et
c'est le rôle de la paire veth : ce qui entre par un bout sort par l'autre, et chaque bout
peut vivre dans un namespace différent.

Une fois les deux conteneurs branchés sur le pont, `ch10-c1` joint `ch10-c2` : les deux
sont dans le même sous-réseau, et le pont commute les trames de l'un à l'autre, comme un
commutateur physique. En revanche, le ping vers 198.51.100.1 échoue, pour deux raisons
successives que le laboratoire sépare.

La première est que l'hôte ne transmet pas les paquets d'une interface à l'autre tant que
`net.ipv4.ip_forward` vaut 0. Un namespace neuf ne part pas forcément de 0 : par défaut,
il recopie les réglages IPv4 du namespace initial, et vaut donc 1 si la machine route déjà
(c'est le cas dès que Docker y tourne). Le laboratoire le force à 0 pour séparer les deux
causes. Une fois réglée à 1, le
paquet sort, et la capture prise sur `ch10-net` le montre avec la source 10.88.0.2. Le
ping échoue pourtant encore, parce que `ch10-net` ne sait pas où renvoyer une réponse vers
10.88.0.2 : il n'a aucune route vers ce réseau privé.

La seconde est donc la traduction d'adresse. La règle `masquerade` remplace la source
10.88.0.2 par l'adresse de l'interface de sortie, 198.51.100.2, que `ch10-net` sait
joindre. La table conntrack de l'hôte garde la correspondance et retraduit la réponse. Le
ping passe.

Un moteur de conteneurs automatise ces gestes. Dans Kubernetes, le même travail est
découpé : le container runtime crée le namespace, puis un plugin CNI pose la paire veth,
l'adresse et les routes ; la suite est décrite dans [[svc-modele-reseau-cni]].

## Vérifie-le toi-même

Crée les quatre namespaces et le lien de l'hôte vers l'extérieur.

```bash
for n in ch10-hote ch10-c1 ch10-c2 ch10-net; do sudo ip netns add "$n"; done
sudo ip link add eth0 netns ch10-hote type veth peer name eth0 netns ch10-net
sudo ip -n ch10-hote addr add 198.51.100.2/24 dev eth0
sudo ip -n ch10-net addr add 198.51.100.1/24 dev eth0
sudo ip -n ch10-hote link set eth0 up
sudo ip -n ch10-net link set eth0 up
sudo ip -n ch10-hote route add default via 198.51.100.1
sudo ip netns exec ch10-hote sysctl -qw net.ipv4.ip_forward=0
```

- `ip netns add` : crée un namespace réseau vide.
- `ip link add eth0 netns ch10-hote type veth peer name eth0 netns ch10-net` : crée une
  paire veth et pose un bout dans chaque namespace.
- `-n ch10-hote` : exécute la commande `ip` dans ce namespace.
- `route add default via 198.51.100.1` : la route par défaut de l'hôte.
- `sysctl -qw net.ipv4.ip_forward=0` : `-w` écrit une valeur du noyau, `-q` ne l'affiche
  pas ; la transmission est coupée dans ce seul namespace, quel que soit l'état de la machine.

Crée le pont, puis branche chaque conteneur avec sa paire veth.

```bash
sudo ip -n ch10-hote link add docker0 type bridge
sudo ip -n ch10-hote addr add 10.88.0.1/24 dev docker0
sudo ip -n ch10-hote link set docker0 up
for c in 1 2; do
  sudo ip link add veth-c$c netns ch10-hote type veth peer name eth0 netns ch10-c$c
  sudo ip -n ch10-hote link set veth-c$c master docker0 up
  sudo ip -n ch10-c$c addr add 10.88.0.$((c+1))/24 dev eth0
  sudo ip -n ch10-c$c link set eth0 up
  sudo ip -n ch10-c$c route add default via 10.88.0.1
done
```

- `type bridge` : crée un pont, un commutateur logiciel.
- `master docker0` : branche l'interface sur le pont.
- `$((c+1))` : calcul du shell, qui donne 2 puis 3.

Lis ce que voit le conteneur, et ce qui est branché sur le pont.

```bash
sudo ip -n ch10-c1 addr show eth0
sudo ip -n ch10-c1 route
sudo ip -n ch10-hote link show master docker0
```

- `addr show eth0` : les adresses de l'interface.
- `link show master docker0` : les interfaces branchées sur le pont.

```console
6: eth0@if8: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000
    link/ether ba:59:b1:00:e0:3f brd ff:ff:ff:ff:ff:ff link-netns ch10-hote
    inet 10.88.0.2/24 scope global eth0
[…]
default via 10.88.0.1 dev eth0 
10.88.0.0/24 dev eth0 proto kernel scope link src 10.88.0.2 
8: veth-c1@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue master docker0 state UP mode DEFAULT group default qlen 1000
    link/ether 02:4f:3a:1c:17:03 brd ff:ff:ff:ff:ff:ff link-netns ch10-c1
9: veth-c2@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue master docker0 state UP mode DEFAULT group default qlen 1000
    link/ether 72:af:fb:6b:32:72 brd ff:ff:ff:ff:ff:ff link-netns ch10-c2
```

`eth0@if8` dit que le bout du conteneur est relié à l'interface numéro 8 de l'autre côté,
et c'est bien `veth-c1`, numéro 8 sur l'hôte. Prédis maintenant le résultat de deux pings :
vers le voisin, puis vers l'extérieur.

```bash
sudo ip netns exec ch10-c1 ping -c1 -W2 10.88.0.3
sudo ip netns exec ch10-c1 ping -c1 -W2 198.51.100.1
```

- `ip netns exec ch10-c1` : lance la commande qui suit dans le namespace `ch10-c1`.
- `-c1` : une seule requête ; `-W2` : attend deux secondes au plus.

```console
64 bytes from 10.88.0.3: icmp_seq=1 ttl=64 time=0.050 ms
[…]
1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

Le voisin répond, l'extérieur non. Autorise la transmission, capture côté extérieur et
recommence.

```bash
sudo ip netns exec ch10-hote sysctl -w net.ipv4.ip_forward=1
sudo ip netns exec ch10-net tcpdump -ni eth0 -c1 icmp &
sudo ip netns exec ch10-c1 ping -c1 -W2 198.51.100.1
```

- `-w` (de `sysctl`) : écrit une valeur du noyau, ici dans le seul namespace de l'hôte.
- `-ni eth0` (de `tcpdump`) : `-n` affiche les adresses sans chercher leurs noms, `-i eth0`
  écoute l'interface `eth0` ; `-c1` s'arrête après un paquet ; `icmp` ne garde que l'ICMP.
- `&` : lance la capture en arrière-plan.

```console
net.ipv4.ip_forward = 1
03:49:42.472048 IP 10.88.0.2 > 198.51.100.1: ICMP echo request, id 41463, seq 1, length 64
[…]
1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

La requête arrive avec la source privée 10.88.0.2, et l'extérieur ne sait pas y répondre.
Ajoute la traduction de source.

```bash
sudo ip netns exec ch10-hote nft add table ip nat
sudo ip netns exec ch10-hote nft add chain ip nat postrouting '{ type nat hook postrouting priority srcnat; }'
sudo ip netns exec ch10-hote nft add rule ip nat postrouting oifname eth0 ip saddr 10.88.0.0/24 masquerade
sudo ip netns exec ch10-net tcpdump -ni eth0 -c2 icmp &
sudo ip netns exec ch10-c1 ping -c1 -W2 198.51.100.1
sudo ip netns exec ch10-hote conntrack -L
```

- `nft add table ip nat` : crée une table `nat` pour IPv4.
- `hook postrouting priority srcnat` : la chaîne s'applique au moment où le paquet sort.
- `oifname eth0 ip saddr 10.88.0.0/24 masquerade` : ce qui sort par `eth0` depuis le
  réseau des conteneurs prend l'adresse de `eth0` comme source.
- `-c2` (de `tcpdump`) : s'arrête après deux paquets.
- `-L` (de `conntrack`) : liste les connexions suivies.

```console
64 bytes from 198.51.100.1: icmp_seq=1 ttl=63 time=0.048 ms
03:49:46.522736 IP 198.51.100.2 > 198.51.100.1: ICMP echo request, id 41602, seq 1, length 64
03:49:46.522748 IP 198.51.100.1 > 198.51.100.2: ICMP echo reply, id 41602, seq 1, length 64
icmp     1 28 src=10.88.0.2 dst=198.51.100.1 type=8 code=0 id=41602 src=198.51.100.1 dst=198.51.100.2 type=0 code=0 id=41602 mark=0 use=1
```

L'extérieur voit 198.51.100.2 et répond ; l'entrée conntrack relie les deux adresses. Le
TTL vaut 63 et non 64 parce que l'hôte a routé le paquet. Nettoie.

```bash
for n in ch10-hote ch10-c1 ch10-c2 ch10-net; do sudo ip netns del "$n"; done
```

- `ip netns del` : supprime le namespace et ses interfaces.

## Idée reçue

« Deux conteneurs isolés ne peuvent pas se parler. » Deux conteneurs ont des namespaces
séparés, mais s'ils sont branchés sur le même pont et dans le même sous-réseau, ils se
joignent directement, comme deux machines sur un même commutateur. L'isolement réseau
demande un filtre, ou des ponts différents.

## Relances probables

- **Comment publier le port 80 d'un conteneur sur l'hôte ?** Avec une traduction de
  destination sur l'hôte : ce qui arrive sur un port de l'hôte est réécrit vers l'adresse et
  le port du conteneur.
- **Et dans un Pod Kubernetes ?** Les conteneurs d'un Pod partagent un seul namespace
  réseau, donc une adresse et des ports : voir [[svc-modele-reseau-cni]].
- **Comment les conteneurs de deux hôtes se joignent-ils ?** Par routage ou par
  encapsulation, voir [[cld-overlay-vs-routage-natif]].

## Sources

- #link https://man7.org/linux/man-pages/man7/network_namespaces.7.html — network_namespaces(7) : un namespace réseau isole interfaces, piles IPv4 et IPv6, tables de routage, règles de pare-feu et ports, et une paire veth relie deux namespaces.
- #link https://man7.org/linux/man-pages/man4/veth.4.html — veth(4) : les veth vont toujours par paires, et chaque bout peut être placé dans un namespace différent.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8) : création des interfaces `veth` et `bridge`, et option `master` pour brancher une interface sur un pont.
- #link https://docs.kernel.org/networking/ip-sysctl.html — ip-sysctl : `ip_forward` active la transmission des paquets entre interfaces.
- #link https://docs.kernel.org/admin-guide/sysctl/net.html — sysctl/net, `devconf_inherit_init_net` : par défaut, un namespace neuf hérite des réglages IPv4 du namespace initial et remet les réglages IPv6 à leurs valeurs par défaut.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft(8), section « NAT statements » : `masquerade` prend l'adresse de l'interface de sortie comme source.
- #link https://kubernetes.io/docs/concepts/extend-kubernetes/compute-storage-net/network-plugins/ — Network Plugins : dans Kubernetes, le container runtime charge le plugin CNI qui branche le Pod.
