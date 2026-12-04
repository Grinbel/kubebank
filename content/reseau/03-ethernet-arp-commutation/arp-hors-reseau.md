---
id: eth-arp-hors-reseau
titre: "Pourquoi un hôte ne fait-il jamais d'ARP pour une adresse hors de son réseau ?"
niveau: 2
tags: [arp, passerelle, masque, routage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies la table de routage à ARP : l'hôte décide d'abord du
prochain saut, puis demande la MAC de ce prochain saut. Il attend aussi le diagnostic de
la panne classique qui en découle, le masque trop large. La réponse qui l'inquiète :
« l'hôte demande la MAC du serveur distant à son routeur ».

## Réponse en 30 secondes

Une requête ARP est une diffusion de couche 2, et une diffusion ne traverse pas un routeur.
Demander la MAC d'une machine située sur un autre réseau n'aurait donc aucune réponse.
L'hôte consulte d'abord sa table de routage. Si la destination est sur un réseau
directement connecté, il demande sa MAC ; sinon, la route désigne une passerelle, et
c'est la MAC de la passerelle qu'il demande. La trame part alors avec la MAC du routeur en
destination et l'adresse IP du serveur distant dans le paquet. Quand un masque est trop
large, l'hôte croit le serveur sur son réseau, diffuse une requête pour lui, n'obtient
jamais de réponse, et le ping échoue sans qu'aucun routeur ne soit en cause.

## Comprendre

Le cas : `ch03-a1` (10.1.0.10/24) pinge `ch03-b1` (10.2.0.10), placé derrière le routeur
`ch03-r1`. Avant toute trame, le noyau cherche la destination dans sa table de routage :
`ip route get 10.2.0.10` répond `via 10.1.0.1 dev eth0`. Le mot `via` désigne une
passerelle, la machine qui relaie vers les autres réseaux. Le prochain saut est donc
10.1.0.1, et c'est sa MAC qu'il faut connaître.

```diagram
type: blocks
caption: La trame va au routeur, le paquet va au serveur. a1 n'a demandé que la MAC de 10.1.0.1 ; r1 refait une trame neuve de l'autre côté.
nodes:
  - {id: a1, label: ch03-a1, sub: "10.1.0.10/24", at: [1, 1]}
  - {id: r1, label: ch03-r1, sub: "10.1.0.1 | 10.2.0.1", at: [2, 1], style: accent}
  - {id: b1, label: ch03-b1, sub: "10.2.0.10", at: [3, 1]}
  - {id: t1, label: "trame 1", sub: "MAC dest = r1, IP dest = 10.2.0.10", at: [1, 2], w: 2, style: muted}
  - {id: t2, label: "trame 2", sub: "MAC dest = b1, même paquet", at: [3, 2], style: muted}
groups:
  - {label: "LAN 10.1.0.0/24", from: [1, 1], to: [1, 1]}
  - {label: "LAN 10.2.0.0/24", from: [3, 1], to: [3, 1]}
edges:
  - a1 -> r1: ARP pour 10.1.0.1
  - r1 -> b1: ARP pour 10.2.0.10
```

La capture sur le commutateur du LAN A le confirme. La seule requête ARP est « who-has
10.1.0.1 ». La trame du ping qui suit porte en destination la MAC du routeur,
46:9e:1b:ba:0f:af, alors que le paquet IP qu'elle contient est adressé à 10.2.0.10. Les
deux adresses n'ont pas le même rôle : l'adresse IP dit où va le paquet de bout en bout,
l'adresse MAC dit à quelle machine du câble la trame est remise. Le routeur retire
l'en-tête Ethernet, choisit son propre prochain saut, fait sa propre résolution ARP sur
l'autre réseau et construit une trame neuve. C'est pour cela que la MAC de `ch03-b1`
n'apparaît jamais dans le LAN A.

La règle tient en une phrase : un hôte ne fait d'ARP que pour une adresse de son propre
réseau, la destination elle-même ou une passerelle. La raison est physique. La requête
est envoyée à ff:ff:ff:ff:ff:ff, et un routeur ne relaie pas une diffusion de couche 2 :
elle reste dans le domaine de diffusion où elle est née.

Maintenant la panne. Donne à `ch03-a1` le masque /8 au lieu de /24. Sa route connectée
devient 10.0.0.0/8, qui couvre aussi 10.2.0.10, et `ip route get` ne répond plus `via` :
le noyau croit le serveur sur le même câble. Il diffuse « who-has 10.2.0.10 », personne
ne répond puisque `ch03-b1` est derrière le routeur, et l'entrée finit à l'état FAILED. Le
routeur est sain, la route par défaut est présente, et pourtant aucun paquet IP ne sort.
La capture d'une requête ARP sans réponse pour une adresse lointaine est la signature de
cette erreur de masque. Le symétrique existe : un masque trop étroit envoie au routeur du
trafic destiné à un voisin, ce qui marche souvent, mais par un détour.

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

Ajoute le second réseau : `ch03-b1` relié directement au routeur, qui doit maintenant
transmettre.

```bash
sudo ip netns add ch03-b1
sudo ip netns exec ch03-b1 sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv4.ip_forward=0
sudo ip link add eth1 netns ch03-r1 type veth peer name eth0 netns ch03-b1
sudo ip -n ch03-r1 link set eth1 up
sudo ip -n ch03-b1 link set eth0 up
sudo ip -n ch03-r1 addr add 10.2.0.1/24 dev eth1
sudo ip -n ch03-b1 addr add 10.2.0.10/24 dev eth0
sudo ip -n ch03-b1 route add default via 10.2.0.1
sudo ip netns exec ch03-r1 sysctl -qw net.ipv4.ip_forward=1
```

- `type veth peer name eth0 netns ch03-b1` : un câble direct entre `eth1` du routeur et `eth0` de `ch03-b1`.
- `ip_forward=1` : le routeur transmet les paquets d'une interface à l'autre.

Demande au noyau de `ch03-a1` le prochain saut, puis capture sur le pont pendant un ping.

```bash
sudo ip netns exec ch03-a1 ip route get 10.2.0.10
```

- `ip route get` : la route que le noyau choisirait pour cette destination.

```console
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0
    cache
```

```bash
sudo ip netns exec ch03-sw tcpdump -i br0 -nn -e arp or icmp
```

- `-i br0` : écoute sur le pont ; `-nn` : sans noms ; `-e` : affiche les MAC.
- `arp or icmp` : ne garde que l'ARP et le ping.

```bash
sudo ip netns exec ch03-a1 ping -c1 10.2.0.10
```

- `-c1` : une seule requête d'écho.

```console
03:46:33.758431 c2:ab:d8:06:cf:00 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.1 tell 10.1.0.10, length 28
03:46:33.758465 46:9e:1b:ba:0f:af > c2:ab:d8:06:cf:00, ethertype ARP (0x0806), length 42: Reply 10.1.0.1 is-at 46:9e:1b:ba:0f:af, length 28
03:46:33.758472 c2:ab:d8:06:cf:00 > 46:9e:1b:ba:0f:af, ethertype IPv4 (0x0800), length 98: 10.1.0.10 > 10.2.0.10: ICMP echo request, id 30265, seq 1, length 64
03:46:33.758498 46:9e:1b:ba:0f:af > c2:ab:d8:06:cf:00, ethertype IPv4 (0x0800), length 98: 10.2.0.10 > 10.1.0.10: ICMP echo reply, id 30265, seq 1, length 64
```

Pose maintenant le masque faux, et prédis la requête ARP que tu vas voir.

```bash
sudo ip netns exec ch03-a1 ip addr del 10.1.0.10/24 dev eth0
sudo ip netns exec ch03-a1 ip addr add 10.1.0.10/8 dev eth0
sudo ip netns exec ch03-a1 ip route add default via 10.1.0.1
sudo ip netns exec ch03-a1 ip route
sudo ip netns exec ch03-a1 ip route get 10.2.0.10
```

- `addr del` puis `addr add … /8` : remplace le préfixe /24 par /8. Retirer l'adresse a aussi retiré la route par défaut, qu'on remet.

```console
default via 10.1.0.1 dev eth0
10.0.0.0/8 dev eth0 proto kernel scope link src 10.1.0.10
10.2.0.10 dev eth0 src 10.1.0.10 uid 0
    cache
```

```bash
sudo ip netns exec ch03-a1 ping -c4 10.2.0.10
sudo ip netns exec ch03-a1 ip neigh show
```

- `-c4` : quatre requêtes d'écho.
- `ip neigh show` : le cache des voisins.

```console
4 packets transmitted, 0 received, 100% packet loss, time 3080ms
```

```console
03:46:38.811587 c2:ab:d8:06:cf:00 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.2.0.10 tell 10.1.0.10, length 28
03:46:39.843579 c2:ab:d8:06:cf:00 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.2.0.10 tell 10.1.0.10, length 28
03:46:40.867578 c2:ab:d8:06:cf:00 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.2.0.10 tell 10.1.0.10, length 28
```

```console
10.1.0.1 dev eth0 lladdr 46:9e:1b:ba:0f:af STALE
10.2.0.10 dev eth0 FAILED
```

Aucun paquet ICMP n'a quitté `ch03-a1` : le ping s'est arrêté à la couche 2.

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Le routeur répond à l'ARP pour le serveur distant. » Un routeur ordinaire ne répond qu'à
l'ARP pour ses propres adresses : la capture du masque faux montre trois requêtes pour
10.2.0.10 sans aucune réponse. Il existe un mode où le routeur répond à la place d'une
autre machine, le proxy ARP, mais il faut l'activer exprès ; c'est l'objet de
[[eth-proxy-arp]].

## Relances probables

- **Que voit-on si c'est la passerelle elle-même qui est fausse ?** Une requête ARP pour
  l'adresse de la passerelle sans réponse, ou une réponse d'une machine qui ne route pas.
  [[rte-passerelle]] traite la route par défaut absente.
- **Comment l'hôte sait-il que la destination est sur son réseau ?** Il applique le
  masque, ce qui revient à chercher la route connectée, comme l'explique
  [[adr-meme-reseau]].
- **Pourquoi la MAC source change-t-elle à chaque saut ?** Parce que chaque routeur
  construit une trame neuve avec sa propre MAC en source ; seules les adresses IP
  voyagent de bout en bout, hors NAT.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1122.html — RFC 1122, section 3.3.1 « Routing Outbound Datagrams » : l'hôte décide si la destination est sur un réseau connecté, sinon il choisit une passerelle comme prochain saut.
- #link https://www.rfc-editor.org/rfc/rfc826.html — RFC 826 : ARP traduit une adresse de protocole en adresse Ethernet sur le réseau local, par une requête diffusée.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `ip route get` renvoie la route choisie, avec `via` pour une passerelle.
- #link https://man7.org/linux/man-pages/man8/ip-neighbour.8.html — ip-neighbour(8) : l'état `failed` d'une entrée dont la résolution a échoué.
