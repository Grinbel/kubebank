---
id: adr-meme-reseau
titre: "Comment un hôte décide-t-il qu'une destination est sur son lien ?"
niveau: 2
tags: [ipv4, masque, arp, routage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre que la décision se prend sur l'hôte émetteur, avant tout envoi, par
une recherche dans sa table de routage. Il attend ensuite le symptôme d'un masque faux :
des requêtes ARP sans réponse et une destination injoignable alors que le réseau va bien.
Celui qui répond « le routeur s'en charge » n'a pas compris où la décision se prend.

## Réponse en 30 secondes

L'hôte cherche la destination dans sa table de routage et prend la route au préfixe le plus
long. Son adresse et son masque y ont créé une route connectée, par exemple 10.1.0.0/24 sur
`eth0`. Si la destination tombe dans ce préfixe, elle est sur le lien : l'hôte demande son
adresse MAC par ARP et lui envoie la trame directement. Sinon, il prend la route par défaut
et envoie la trame à la MAC de la passerelle. Avec un masque trop large, un /16 au lieu
d'un /24, l'hôte croit une machine distante voisine : il fait de l'ARP dans le vide et le
paquet ne part jamais vers le routeur.

## Comprendre

Le labo de cette question pose un piège réel. Deux hôtes partagent le même commutateur
virtuel : `adr-h1` a 10.1.0.10/24, `adr-h2` a 10.1.0.11/16 par erreur de saisie. Tous deux ont
la même passerelle, 10.1.0.1. Derrière ce routeur se trouve un autre réseau, 10.1.5.0/24,
avec un serveur en 10.1.5.20. Depuis `adr-h1`, le serveur répond. Depuis `adr-h2`, il ne
répond pas, alors que le câble, le routeur et le serveur fonctionnent.

```diagram
type: blocks
caption: Le même serveur vu par deux hôtes. Avec son /16, adr-h2 croit 10.1.5.20 sur son lien, le cherche par ARP et ne passe jamais par le routeur.
nodes:
  - {id: h1, label: adr-h1, sub: "10.1.0.10/24 : passe par .1", at: [1, 1]}
  - {id: h2, label: adr-h2, sub: "10.1.0.11/16 : ARP direct", at: [1, 3], style: accent}
  - {id: sw, label: commutateur, sub: "LAN 10.1.0.0/24", at: [2, 2]}
  - {id: r, label: routeur adr-r, sub: "10.1.0.1 | 10.1.5.1", at: [3, 2]}
  - {id: far, label: serveur adr-far, sub: "10.1.5.20/24", at: [4, 2], style: ext}
edges:
  - h1 -> sw: trame vers MAC de .1
  - h2 --> sw: "ARP : qui a 10.1.5.20 ?"
  - sw -> r
  - r -> far: routé
```

La décision se lit dans la table de routage de chaque hôte. Quand on ajoute une adresse
avec son préfixe, le noyau crée une route connectée qui couvre tout le préfixe. `adr-h1`
obtient 10.1.0.0/24, et `adr-h2` obtient 10.1.0.0/16, qui couvre 65 536 adresses, dont
10.1.5.20. Pour chaque paquet, le noyau cherche la route dont le préfixe correspond à la
destination et retient la plus longue, la règle du longest prefix match. Pour `adr-h1`,
seule la route par défaut, un /0, couvre 10.1.5.20, donc le paquet part vers 10.1.0.1. Pour
`adr-h2`, la route connectée /16 est plus longue que le /0, donc elle gagne, et le paquet
doit être remis directement.

Remettre directement veut dire connaître l'adresse MAC du destinataire. Sur Ethernet, l'hôte
la demande par ARP, l'Address Resolution Protocol : une diffusion « qui a 10.1.5.20 ? »
reçue par toutes les machines du lien. Le serveur est sur un autre lien, donc personne ne
répond. Le noyau pose sa question trois fois, à une seconde d'intervalle, puis marque l'entrée `FAILED` dans sa
table des voisins, et le paquet est jeté sans jamais quitter l'hôte.

L'erreur est asymétrique, ce qui la rend difficile à trouver. `adr-h2` joint sans problème
`adr-h1`, qui est réellement sur son lien, et la passerelle. Seules les destinations du /16
qui ne sont pas sur le /24 échouent. Le symptôme ressemble à une panne de routage, alors que
le routeur ne voit jamais passer le moindre paquet.

Un réglage du routeur peut masquer l'erreur. Si la passerelle a le proxy ARP activé, elle
répond aux requêtes ARP pour les adresses qu'elle sait router, en donnant sa propre MAC. Le
trafic de `adr-h2` passe alors par le routeur, avec un délai sur la première réponse. Le
réseau fonctionne, mais sur un masque faux qui ressurgira le jour où quelqu'un désactive le
proxy ARP.

## Vérifie-le toi-même

Monte la topologie dans des namespaces jetables : un commutateur `adr-sw`, un routeur
`adr-r`, deux hôtes et un serveur.

```bash
sudo bash -c '
for n in sw r h1 h2 far; do ip netns add adr-$n; done
ip -n adr-sw link add br0 type bridge
ip -n adr-sw link set br0 up
for n in r h1 h2; do
  ip link add eth0 netns adr-$n type veth peer name p-$n netns adr-sw
  ip -n adr-sw link set p-$n master br0 up
  ip -n adr-$n link set eth0 up
done
ip link add eth1 netns adr-r type veth peer name eth0 netns adr-far
ip -n adr-r link set eth1 up
ip -n adr-far link set eth0 up
ip netns exec adr-r sysctl -qw net.ipv4.ip_forward=1
ip -n adr-r addr add 10.1.0.1/24 dev eth0
ip -n adr-r addr add 10.1.5.1/24 dev eth1
ip -n adr-far addr add 10.1.5.20/24 dev eth0
ip -n adr-far route add default via 10.1.5.1
ip -n adr-h1 addr add 10.1.0.10/24 dev eth0
ip -n adr-h1 route add default via 10.1.0.1
ip -n adr-h2 addr add 10.1.0.11/16 dev eth0
ip -n adr-h2 route add default via 10.1.0.1'
```

- `bash -c '…'` : lance tout le bloc dans un seul shell root, ce qui évite un `sudo` par ligne.
- `ip netns add adr-$n` : crée un namespace réseau par rôle.
- `link add br0 type bridge` : crée un pont, le commutateur virtuel du LAN.
- `type veth peer name p-$n` : crée une paire veth, un câble virtuel ; `eth0` va dans l'hôte, `p-$n` dans le commutateur.
- `master br0` : branche ce bout de câble sur le pont.
- `-n adr-r` : exécute la commande `ip` dans le namespace nommé.
- `sysctl -qw net.ipv4.ip_forward=1` : `-w` écrit la valeur, `-q` n'affiche rien ; le
  namespace `adr-r` relaie alors les paquets entre ses interfaces.
- `route add default via 10.1.0.1` : la route par défaut vers la passerelle.

Prédis la route que chaque hôte choisit pour 10.1.5.20, puis lis les deux tables.

```bash
sudo ip -n adr-h1 route
sudo ip -n adr-h2 route
sudo ip -n adr-h1 route get 10.1.5.20
sudo ip -n adr-h2 route get 10.1.5.20
```

- `route` : affiche la table de routage.
- `route get 10.1.5.20` : demande au noyau la route qu'il choisirait pour cette destination.

```console
default via 10.1.0.1 dev eth0 
10.1.0.0/24 dev eth0 proto kernel scope link src 10.1.0.10 
default via 10.1.0.1 dev eth0 
10.1.0.0/16 dev eth0 proto kernel scope link src 10.1.0.11 
10.1.5.20 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0 
    cache 
10.1.5.20 dev eth0 src 10.1.0.11 uid 0 
    cache 
```

La première réponse contient `via 10.1.0.1`, la seconde non : `adr-h2` remettra le paquet
lui-même. Vérifie l'effet avec un ping depuis chaque hôte.

```bash
sudo ip netns exec adr-h1 ping -c1 -W1 10.1.5.20
sudo ip netns exec adr-h2 ping -c1 -W1 10.1.5.20
```

- `ip netns exec adr-h1` : lance `ping` dans le namespace de l'hôte.
- `-c1` : un seul paquet.
- `-W1` : attend la réponse une seconde au plus.

```console
PING 10.1.5.20 (10.1.5.20) 56(84) bytes of data.
64 bytes from 10.1.5.20: icmp_seq=1 ttl=63 time=0.068 ms

--- 10.1.5.20 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
rtt min/avg/max/mdev = 0.068/0.068/0.068/0.000 ms
PING 10.1.5.20 (10.1.5.20) 56(84) bytes of data.

--- 10.1.5.20 ping statistics ---
1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

Le TTL de 63 montre que la réponse à `adr-h1` a traversé un routeur. Pour voir ce que fait
`adr-h2`, écoute l'ARP sur le lien depuis `adr-h1` dans un second terminal, relance le ping
depuis `adr-h2` avec trois secondes d'attente, puis lis sa table des voisins.

```bash
sudo ip -n adr-h2 neigh flush all
sudo timeout 5 ip netns exec adr-h1 tcpdump -nn -l -i eth0 arp
```

- `neigh flush all` : vide la table des voisins de `adr-h2`, pour repartir de zéro.
- `timeout 5` : arrête la capture au bout de cinq secondes.
- `-nn` : n'essaie de traduire ni les adresses ni les ports en noms.
- `-l` : écrit chaque ligne dès qu'elle arrive.
- `-i eth0` : l'interface écoutée ; `arp` filtre les paquets ARP.

```bash
sudo ip netns exec adr-h2 ping -c1 -W3 10.1.5.20
sudo ip -n adr-h2 neigh show 10.1.5.20
```

- `-W3` : attend trois secondes, le temps des trois requêtes ARP.
- `neigh show 10.1.5.20` : l'entrée de la table des voisins pour cette adresse.

```console
03:47:09.654008 ARP, Request who-has 10.1.5.20 tell 10.1.0.11, length 28
03:47:10.691607 ARP, Request who-has 10.1.5.20 tell 10.1.0.11, length 28
03:47:11.715598 ARP, Request who-has 10.1.5.20 tell 10.1.0.11, length 28
10.1.5.20 dev eth0 INCOMPLETE 
```

Trois questions sans réponse, une par seconde, et une entrée `INCOMPLETE`, qui passe à
`FAILED` après le dernier essai. Active maintenant le proxy ARP sur le routeur et recommence.

```bash
sudo ip netns exec adr-r sysctl -w net.ipv4.conf.eth0.proxy_arp=1
sudo ip -n adr-h2 neigh flush all
sudo ip netns exec adr-h2 ping -c1 -W2 10.1.5.20
sudo ip -n adr-h2 neigh
sudo ip -n adr-r link show eth0
```

- `sysctl -w net.ipv4.conf.eth0.proxy_arp=1` : le routeur répond aux requêtes ARP pour les
  adresses qu'il sait router par une autre interface.
- `-W2` : attend la réponse deux secondes au plus, le temps du délai du proxy ARP.
- `neigh` : affiche toute la table des voisins.
- `link show eth0` : affiche l'interface du routeur, avec son adresse MAC.

```console
net.ipv4.conf.eth0.proxy_arp = 1
PING 10.1.5.20 (10.1.5.20) 56(84) bytes of data.
64 bytes from 10.1.5.20: icmp_seq=1 ttl=63 time=380 ms

--- 10.1.5.20 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
rtt min/avg/max/mdev = 380.372/380.372/380.372/0.000 ms
10.1.5.20 dev eth0 lladdr f6:74:b6:c8:3e:38 REACHABLE 
6: eth0@if7: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether f6:74:b6:c8:3e:38 brd ff:ff:ff:ff:ff:ff link-netns adr-sw
```

`adr-h2` associe 10.1.5.20 à la MAC du routeur, et le ping passe. Les 380 ms viennent du
délai aléatoire que le noyau ajoute avant une réponse proxy ARP, réglé par `proxy_delay`.
Nettoie.

```bash
sudo bash -c 'for n in sw r h1 h2 far; do ip netns del adr-$n; done'
```

- `ip netns del adr-$n` : supprime chaque namespace et ses interfaces.

Pour t'entraîner sans terminal, le simulateur réseau du site propose le module « Le binaire et l'adresse IPv4 », exercice « Même réseau ? ».

## Idée reçue

« Si le masque est faux, rien ne marche, donc on le voit tout de suite. » Le labo montre le
contraire : `adr-h2` joint ses voisins réels et sa passerelle, et seules certaines
destinations échouent. Avec le proxy ARP activé sur le routeur, tout fonctionne même, avec
une latence en plus sur la résolution. Un masque faux se trouve en lisant `ip route`, pas en
attendant qu'il casse tout.

## Relances probables

- **Qu'est-ce que le longest prefix match ?** La règle qui choisit, parmi les routes qui
  couvrent une destination, celle qui a le préfixe le plus long. Elle sert aussi aux
  routeurs qui agrègent, comme dans [[adr-agregation]].
- **Et si le masque est trop étroit, un /25 au lieu d'un /24 ?** L'hôte envoie alors à la
  passerelle le trafic destiné à des voisins réels de l'autre moitié du /24. Cela marche si
  le routeur le renvoie sur le même lien, souvent avec une redirection ICMP, mais double le
  trajet.
- **Comment fait IPv6 ?** Le même raisonnement s'applique avec NDP à la place d'ARP, et le
  préfixe on-link est annoncé par le routeur, ce que décrit [[adr-ipv6-autoconfig]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1122.html — RFC 1122, section 3.3.1.1 « Local/Remote Decision » : l'hôte compare l'adresse de destination à son masque pour décider s'il envoie directement ou par une passerelle.
- #link https://www.rfc-editor.org/rfc/rfc826.html — RFC 826, « An Ethernet Address Resolution Protocol » : la requête ARP diffusée et la réponse du propriétaire de l'adresse.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : la commande `ip route get`, qui affiche la route choisie pour une destination.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, entrées `proxy_arp` et `proxy_delay` : le proxy ARP et le délai aléatoire, 80 jiffies par défaut, avant une réponse.
- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-5.1 — RFC 4632, section 5.1 : la route la plus spécifique, au préfixe le plus long, l'emporte.
