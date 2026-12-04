---
id: cld-public-prive
titre: "Sous-réseau public contre privé : qu'est-ce qui fait la différence ?"
niveau: 1
tags: [vpc, sous-reseau, routage, nat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre que la différence tient à une route, pas à une case cochée ni à un
pare-feu. La réponse qui inquiète est « le sous-réseau public a des adresses publiques »,
parce que l'instance n'en voit jamais aucune et qu'une adresse publique sans route ne sert
à rien.

## Réponse en 30 secondes

Un sous-réseau est public quand sa table de routage contient une route directe vers la
passerelle Internet, en général 0.0.0.0/0. Il est privé quand cette route n'existe pas :
ses instances ont alors besoin d'un équipement de traduction d'adresse, une passerelle NAT,
pour sortir. Pour qu'une instance d'un sous-réseau public soit joignable, il faut en plus
qu'elle ait une adresse IPv4 publique ou une adresse Elastic IP. Cette adresse n'est
jamais configurée dans l'instance : la passerelle Internet traduit un pour un entre
l'adresse privée et l'adresse publique. Route vers la passerelle et adresse publique, il
n'y a rien d'autre.

## Comprendre

Le laboratoire reproduit un VPC en miniature dans des namespaces réseau Linux, des piles
réseau isolées qui jouent chacune le rôle d'une machine. Le namespace `ch10-vpc` est le
routeur du VPC, avec deux sous-réseaux : 10.0.1.0/24, dit public, où vit l'instance
`ch10-pub` en 10.0.1.10, et 10.0.2.0/24, dit privé, où vit `ch10-priv` en 10.0.2.10. Le
namespace `ch10-igw` joue la passerelle Internet : il traduit 10.0.1.10 en 203.0.113.50
dans les deux sens. Le namespace `ch10-wan` est un hôte d'Internet en 203.0.113.99.

```diagram
type: blocks
caption: Le même routeur, deux tables. Seule la table du sous-réseau public a une route vers la passerelle Internet.
nodes:
  - {id: pub, label: ch10-pub, sub: "10.0.1.10", at: [1, 1]}
  - {id: priv, label: ch10-priv, sub: "10.0.2.10", at: [1, 2]}
  - {id: vpc, label: routeur du VPC, sub: "tables 101 et 102", at: [2, 1], style: accent}
  - {id: igw, label: passerelle Internet, sub: "10.0.1.10 = 203.0.113.50", at: [3, 1]}
  - {id: wan, label: hôte Internet, sub: "203.0.113.99", at: [4, 1], style: ext}
edges:
  - pub -> vpc
  - priv -> vpc
  - vpc -> igw: "0.0.0.0/0 (table 101)"
  - igw -> wan
```

Un VPC donne à chaque sous-réseau sa propre table de routage. Linux n'a qu'une table
principale par namespace, mais il sait choisir une table selon l'interface d'arrivée grâce
aux règles de routage, `ip rule`. Le routeur `ch10-vpc` a donc deux tables : la 101 pour ce
qui arrive du sous-réseau public, la 102 pour le privé. Les deux contiennent les routes
locales du VPC, et seule la 101 a une route par défaut vers la passerelle.

Quand `ch10-priv` envoie un paquet vers 203.0.113.99, le routeur consulte la table 102, ne
trouve aucune route, et renvoie un message ICMP « Destination Net Unreachable ». Le paquet
n'atteint même pas la passerelle. Côté cloud, AWS ne renvoie pas ce message, mais la cause
est la même : aucune route ne mène à la sortie.

L'instance publique, elle, ne connaît que son adresse privée. La capture prise côté
Internet montre pourtant 203.0.113.50 comme source : la traduction a eu lieu dans la
passerelle, comme la passerelle Internet d'AWS le fait pour l'adresse publique d'une
instance. C'est aussi pour cela que l'hôte d'Internet peut joindre 203.0.113.50 : la
traduction marche dans les deux sens, et l'instance publique est donc exposée. Ce sont les
groupes de sécurité qui décident ensuite ce qui entre.

Une instance du sous-réseau privé à qui l'on attribuerait une adresse publique ne
sortirait pas davantage : sans route vers la passerelle Internet, l'adresse ne sert à rien.
Inversement, une instance du sous-réseau public sans adresse publique part bien vers la
passerelle, mais celle-ci n'a aucune adresse en laquelle la traduire.

## Vérifie-le toi-même

Monte d'abord le petit VPC : cinq namespaces, quatre paires veth, les adresses, les deux
tables du routeur et la traduction un pour un de la passerelle. Aucune commande n'affiche
rien.

```bash
for n in ch10-pub ch10-priv ch10-vpc ch10-igw ch10-wan; do sudo ip netns add "$n"; done
sudo ip link add eth0 netns ch10-pub type veth peer name sub-pub netns ch10-vpc
sudo ip link add eth0 netns ch10-priv type veth peer name sub-priv netns ch10-vpc
sudo ip link add to-igw netns ch10-vpc type veth peer name to-vpc netns ch10-igw
sudo ip link add wan netns ch10-igw type veth peer name eth0 netns ch10-wan
sudo ip -n ch10-pub addr add 10.0.1.10/24 dev eth0
sudo ip -n ch10-priv addr add 10.0.2.10/24 dev eth0
sudo ip -n ch10-vpc addr add 10.0.1.1/24 dev sub-pub
sudo ip -n ch10-vpc addr add 10.0.2.1/24 dev sub-priv
sudo ip -n ch10-vpc addr add 10.0.255.1/30 dev to-igw
sudo ip -n ch10-igw addr add 10.0.255.2/30 dev to-vpc
sudo ip -n ch10-igw addr add 203.0.113.1/24 dev wan
sudo ip -n ch10-igw addr add 203.0.113.50/32 dev wan
sudo ip -n ch10-wan addr add 203.0.113.99/24 dev eth0
for i in "ch10-pub eth0" "ch10-priv eth0" "ch10-vpc sub-pub" "ch10-vpc sub-priv" "ch10-vpc to-igw" "ch10-igw to-vpc" "ch10-igw wan" "ch10-wan eth0"; do set -- $i; sudo ip -n "$1" link set "$2" up; done
sudo ip -n ch10-pub route add default via 10.0.1.1
sudo ip -n ch10-priv route add default via 10.0.2.1
sudo ip -n ch10-igw route add 10.0.0.0/16 via 10.0.255.1
sudo ip netns exec ch10-vpc sysctl -qw net.ipv4.ip_forward=1
sudo ip netns exec ch10-igw sysctl -qw net.ipv4.ip_forward=1
for t in 101 102; do sudo ip -n ch10-vpc route add 10.0.1.0/24 dev sub-pub table "$t"; sudo ip -n ch10-vpc route add 10.0.2.0/24 dev sub-priv table "$t"; done
sudo ip -n ch10-vpc route add default via 10.0.255.2 table 101
sudo ip -n ch10-vpc rule add iif sub-pub table 101 pref 101
sudo ip -n ch10-vpc rule add iif sub-priv table 102 pref 102
sudo ip netns exec ch10-igw nft -f - <<'EOF'
table ip igw {
  chain pre {
    type nat hook prerouting priority dstnat;
    ip daddr 203.0.113.50 dnat to 10.0.1.10
  }
  chain post {
    type nat hook postrouting priority srcnat;
    ip saddr 10.0.1.10 snat to 203.0.113.50
  }
}
EOF
```

- `ip netns add` : crée un namespace réseau vide.
- `ip link add eth0 netns ch10-pub type veth peer name sub-pub netns ch10-vpc` : crée une
  paire veth, un câble virtuel, et pose chaque bout dans son namespace.
- `-n ch10-pub` : exécute la commande `ip` dans le namespace `ch10-pub`.
- `addr add` : attribue une adresse à une interface ; `link set … up` l'allume.
- `route add default via 10.0.1.1` : la route par défaut de l'instance vers son routeur.
- `-qw` (de `sysctl`) : écrit la valeur sans l'afficher ; `net.ipv4.ip_forward=1` fait du
  namespace un routeur.
- `table 101` : écrit la route dans la table 101 et non dans la table principale.
- `rule add iif sub-pub table 101 pref 101` : tout paquet arrivé par `sub-pub` est routé
  avec la table 101 ; `pref` fixe la priorité de la règle.
- `-f -` (de `nft`) : lit les règles sur l'entrée standard, ici le texte entre les deux
  `EOF` ; `dnat` réécrit la destination à l'entrée, `snat` la source à la sortie.

Lis d'abord les règles et les tables du routeur. Prédis ce que contient la table 102.

```bash
sudo ip -n ch10-vpc rule
sudo ip -n ch10-vpc route show table 101
sudo ip -n ch10-vpc route show table 102
```

- `-n ch10-vpc` : exécute la commande `ip` dans le namespace `ch10-vpc`.
- `rule` : affiche les règles qui choisissent la table de routage.
- `route show table 101` : affiche la table numéro 101 au lieu de la table principale.

```console
0:	from all lookup local
101:	from all iif sub-pub lookup 101
102:	from all iif sub-priv lookup 102
32766:	from all lookup main
32767:	from all lookup default
default via 10.0.255.2 dev to-igw 
10.0.1.0/24 dev sub-pub scope link 
10.0.2.0/24 dev sub-priv scope link 
10.0.1.0/24 dev sub-pub scope link 
10.0.2.0/24 dev sub-priv scope link 
```

La règle 101 envoie ce qui arrive par `sub-pub` vers la table 101, qui a une route par
défaut. La table 102 n'a que les routes locales. Lance maintenant une capture côté
Internet, puis un ping depuis chaque instance, et prédis l'adresse source que verra l'hôte
d'Internet.

```bash
sudo ip netns exec ch10-wan tcpdump -ni eth0 -c2 icmp &
sudo ip netns exec ch10-pub ping -c1 -W2 203.0.113.99
sudo ip netns exec ch10-priv ping -c1 -W2 203.0.113.99
```

- `ip netns exec ch10-wan` : lance la commande qui suit dans le namespace `ch10-wan`.
- `-ni eth0` (de `tcpdump`) : `-n` affiche les adresses sans chercher leurs noms, `-i eth0`
  écoute l'interface `eth0`.
- `-c2` : s'arrête après deux paquets.
- `icmp` : ne capture que les paquets ICMP.
- `&` : lance la capture en arrière-plan.
- `-c1` (de `ping`) : envoie une seule requête.
- `-W2` : attend la réponse deux secondes au plus.

```console
64 bytes from 203.0.113.99: icmp_seq=1 ttl=62 time=0.086 ms
03:46:03.447429 IP 203.0.113.50 > 203.0.113.99: ICMP echo request, id 28928, seq 1, length 64
03:46:03.447437 IP 203.0.113.99 > 203.0.113.50: ICMP echo reply, id 28928, seq 1, length 64
[…]
From 10.0.2.1 icmp_seq=1 Destination Net Unreachable
```

L'hôte d'Internet a vu 203.0.113.50, pas 10.0.1.10. L'instance privée reçoit un refus du
routeur 10.0.2.1, faute de route. Vérifie enfin que l'instance publique ne porte que son
adresse privée, et qu'elle est joignable depuis Internet.

```bash
sudo ip -n ch10-pub -4 addr show eth0
sudo ip netns exec ch10-wan ping -c1 -W2 203.0.113.50
```

- `-4` : n'affiche que les adresses IPv4.
- `addr show eth0` : affiche les adresses de l'interface `eth0`.

```console
6: eth0@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns ch10-vpc
    inet 10.0.1.10/24 scope global eth0
       valid_lft forever preferred_lft forever
64 bytes from 203.0.113.50: icmp_seq=1 ttl=62 time=0.051 ms
```

Supprime les namespaces à la fin.

```bash
for n in ch10-pub ch10-priv ch10-vpc ch10-igw ch10-wan; do sudo ip netns del "$n"; done
```

- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Un sous-réseau privé est protégé par un pare-feu. » Ce qui le rend privé est l'absence
de route vers la passerelle Internet, pas un filtre. Le jour où quelqu'un ajoute cette
route à la mauvaise table, les instances qui ont une adresse publique deviennent
joignables, et seuls leurs groupes de sécurité les protègent encore.

## Relances probables

- **Comment une instance privée télécharge-t-elle ses mises à jour ?** Par une passerelle
  NAT placée dans un sous-réseau public, voir [[cld-nat-gateway]].
- **Où l'instance voit-elle son adresse publique ?** Nulle part dans sa configuration
  réseau : la passerelle Internet fait la traduction, et l'instance ne connaît que son
  adresse privée.
- **Comment rendre un serveur web joignable sans le mettre dans un sous-réseau public ?**
  En plaçant un répartiteur de charge dans le sous-réseau public et le serveur derrière,
  dans un sous-réseau privé.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/configure-subnets.html — Subnets for your VPC, section « Subnet types » : un sous-réseau public a une route directe vers une passerelle Internet, un privé n'en a pas et demande un équipement NAT.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html — Internet gateways : l'instance doit avoir une adresse IPv4 publique ou une Elastic IP ; elle ne connaît que son adresse privée, et la passerelle fait la traduction un pour un.
- #link https://man7.org/linux/man-pages/man8/ip-rule.8.html — ip-rule(8) : les règles de politique choisissent la table de routage selon des critères comme l'interface d'arrivée (`iif`).
- #link https://man7.org/linux/man-pages/man7/network_namespaces.7.html — network_namespaces(7) : chaque namespace réseau a ses propres interfaces, tables de routage et règles de pare-feu.
