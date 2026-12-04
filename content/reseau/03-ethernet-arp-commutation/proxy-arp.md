---
id: eth-proxy-arp
titre: "Qu'est-ce que le proxy ARP, et où le croises-tu dans le cloud ?"
niveau: 4
tags: [arp, proxy-arp, cloud, vpc]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une réponse ARP ne vient pas forcément de la machine
demandée, et que tu fais le lien avec les réseaux cloud, qui n'ont pas de diffusion. Il
attend aussi les risques : un proxy ARP masque une erreur de masque et peut capter du
trafic. La réponse qui l'inquiète décrit un VPC comme un grand commutateur Ethernet.

## Réponse en 30 secondes

Le proxy ARP est un routeur qui répond aux requêtes ARP à la place d'une autre machine,
avec sa propre MAC, quand il sait joindre l'adresse demandée par une autre interface.
L'hôte qui demande croit parler directement à la destination, mais envoie en réalité ses
trames au routeur, qui les relaie. Sous Linux, il s'active par interface avec
`net.ipv4.conf.<interface>.proxy_arp`. On le croise dans le cloud sous une forme
généralisée : un VPC ne transporte pas de diffusion, donc une requête ARP n'atteint
jamais l'autre machine virtuelle. C'est le réseau virtuel qui l'intercepte et répond ;
Google Cloud documente qu'il répond même pour une adresse qu'aucune instance n'utilise.

## Comprendre

Le cas : `ch03-a1` a reçu par erreur le masque /8. Il croit donc 10.2.0.10 sur son propre
réseau, alors que `ch03-b1` est derrière le routeur `ch03-r1`. Comme dans
[[eth-arp-hors-reseau]], il diffuse une requête pour 10.2.0.10, personne ne répond, et le
ping perd 100 % des paquets. On active alors `proxy_arp` sur l'interface du routeur côté
LAN A, et le même ping passe.

```diagram
type: sequence
caption: r1 répond pour 10.2.0.10 avec sa propre MAC, après un délai aléatoire. a1 croit parler à b1 sur le câble et envoie en fait au routeur.
actors: [ch03-a1, ch03-r1, ch03-b1]
steps:
  - "note ch03-a1: masque /8, croit 10.2.0.10 voisin"
  - "ch03-a1 -> ch03-r1: qui a 10.2.0.10 ? (diffusion)"
  - "note ch03-r1: route vers 10.2.0.10 par eth1, attend jusqu'à 0,8 s"
  - "ch03-r1 => ch03-a1: 10.2.0.10 est à 36:d2:43:… (MAC de r1)"
  - "ch03-a1 -> ch03-r1: ping 10.2.0.10"
  - "ch03-r1 -> ch03-b1: ping relayé"
  - "ch03-b1 --> ch03-a1: réponse, par r1"
```

La capture montre la réponse « 10.2.0.10 is-at 36:d2:43:01:e6:6b », la MAC de l'interface
`eth0` du routeur, et le cache de `ch03-a1` l'enregistre pour 10.2.0.10. Le routeur répond
parce que trois conditions sont réunies : `proxy_arp` est actif sur l'interface de
réception, l'adresse demandée n'est pas la sienne, et sa table de routage la joint par une
autre interface. Le premier ping a mis 676 ms : le noyau retarde volontairement une réponse
de proxy d'une durée aléatoire, jusqu'à `proxy_delay`, 80 centièmes de seconde par défaut,
pour ne pas inonder le réseau.

L'usage historique est de relier des machines mal configurées, ou de faire croire à des
hôtes qu'ils partagent un réseau alors qu'un routeur les sépare. Le revers est visible dans
l'expérience : le proxy a masqué une erreur de masque, qui ressortira le jour où le routeur
changera. Un proxy ARP actif par erreur peut aussi capter du trafic, puisqu'il répond pour
des adresses qui ne sont pas les siennes.

Les réseaux cloud appliquent l'idée à tout. Google Cloud écrit que ses réseaux VPC ne
gèrent ni diffusion ni multicast, et Azure bloque le multicast et la diffusion dans ses
réseaux virtuels. Une requête ARP ne peut donc pas parvenir aux autres machines : chez
Google Cloud, la plateforme intercepte la requête et répond elle-même, avec une MAC, même
si aucune instance n'utilise l'adresse demandée. Par défaut, les instances Linux de
Google Cloud reçoivent même un masque /32, si bien qu'elles envoient tout, voisins compris,
à la MAC de la passerelle. Deux conséquences se demandent en entretien. Un ARP gratuit, décrit dans
[[eth-gratuitous-arp]], n'atteint aucune autre machine dans un VPC sans diffusion : il ne
peut pas y déplacer une adresse virtuelle. Et une capture ARP dans un VPC ne
prouve pas que la machine distante existe, puisque la réponse vient de la plateforme.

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

Ajoute `ch03-b1` derrière le routeur.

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

- `type veth peer name eth0 netns ch03-b1` : un câble direct entre le routeur et `ch03-b1`.
- `ip_forward=1` : le routeur transmet entre ses interfaces.

Donne à `ch03-a1` le masque /8 sans passerelle, lis la MAC et le réglage du routeur, puis
pinge.

```bash
sudo ip netns exec ch03-a1 ip addr flush dev eth0
sudo ip netns exec ch03-a1 ip addr add 10.1.0.10/8 dev eth0
sudo ip netns exec ch03-a1 ip route
sudo ip netns exec ch03-r1 ip -br link show eth0
sudo ip netns exec ch03-r1 sysctl net.ipv4.conf.eth0.proxy_arp
sudo ip netns exec ch03-a1 ping -c2 -W1 10.2.0.10
```

- `ip addr flush` puis `addr add … /8` : remplace l'adresse et son préfixe ; la route par défaut disparaît avec l'ancienne adresse.
- `-br` : une ligne par interface.
- `sysctl net.ipv4.conf.eth0.proxy_arp` : lit le réglage sur l'interface côté LAN A.
- `ping -c2 -W1` : deux requêtes, une seconde d'attente au plus.

```console
10.0.0.0/8 dev eth0 proto kernel scope link src 10.1.0.10
eth0@if9         UP             36:d2:43:01:e6:6b <BROADCAST,MULTICAST,UP,LOWER_UP>
net.ipv4.conf.eth0.proxy_arp = 0
[…]
2 packets transmitted, 0 received, 100% packet loss, time 1024ms
```

Active le proxy ARP, vide le cache de `ch03-a1`, ouvre une capture sur le pont et
recommence.

```bash
sudo ip netns exec ch03-r1 sysctl -w net.ipv4.conf.eth0.proxy_arp=1
sudo ip netns exec ch03-a1 ip neigh flush dev eth0
```

- `sysctl -w` : écrit la valeur.
- `ip neigh flush dev eth0` : vide le cache des voisins de l'interface, y compris l'entrée en échec.

```bash
sudo ip netns exec ch03-sw tcpdump -i br0 -nn -e arp
```

- `-i br0` : écoute sur le pont ; `-nn` : sans noms ; `-e` : les MAC ; `arp` : seulement l'ARP.

```bash
sudo ip netns exec ch03-a1 ping -c1 -W1 10.2.0.10
sudo ip netns exec ch03-a1 ip neigh show
sudo ip netns exec ch03-r1 sysctl net.ipv4.neigh.eth0.proxy_delay
```

- `ping -c1 -W1` : une requête, une seconde d'attente au plus.
- `ip neigh show` : le cache de `ch03-a1` ; `proxy_delay` : le délai maximal de réponse du proxy, en centièmes de seconde.

```console
net.ipv4.conf.eth0.proxy_arp = 1
64 bytes from 10.2.0.10: icmp_seq=1 ttl=63 time=676 ms
```

```console
03:49:41.695888 26:73:d6:dd:eb:33 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.2.0.10 tell 10.1.0.10, length 28
03:49:42.371576 36:d2:43:01:e6:6b > 26:73:d6:dd:eb:33, ethertype ARP (0x0806), length 42: Reply 10.2.0.10 is-at 36:d2:43:01:e6:6b, length 28
```

```console
10.2.0.10 dev eth0 lladdr 36:d2:43:01:e6:6b REACHABLE
net.ipv4.neigh.eth0.proxy_delay = 80
```

Le TTL de 63 trahit le routeur que `ch03-a1` ne voit pas, et les 676 ms séparent la requête
de la réponse dans la capture.

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Un VPC est un grand commutateur virtuel : un ARP y est diffusé comme dans un LAN. » Les
fournisseurs écrivent le contraire : pas de diffusion. La requête est interceptée et la
réponse vient de la plateforme, ce qui explique qu'un ARP gratuit ou une adresse virtuelle
partagée à la façon de VRRP ne fonctionne pas tel quel.

## Relances probables

- **Comment repères-tu un proxy ARP sur un LAN ?** Plusieurs adresses IP du cache ARP
  pointent vers la même MAC, celle d'un routeur. Un TTL réduit d'une unité sur un voisin
  supposé direct le confirme.
- **Pourquoi une instance Linux de Google Cloud a-t-elle un masque /32 ?** Pour qu'elle
  envoie tout, même vers ses voisins de sous-réseau, à la MAC de la passerelle. La
  documentation note le prix : la MAC des autres instances est cachée, ce qui gêne les
  applications qui comptent sur la découverte de couche 2.
- **Le routeur répond-il pour une adresse joignable par l'interface même de la requête ?**
  Pas avec `proxy_arp` seul. Le réglage voisin `proxy_arp_pvlan` autorise justement la
  réponse sur l'interface de réception, pour les VLAN privés où les hôtes d'un même segment
  ne doivent pas se parler directement.

## Ce qui distingue une réponse senior

Un senior sait que dans un VPC la couche 2 est une fiction gérée par la plateforme, et il en
tire les conséquences pratiques : pas de diffusion, donc pas d'ARP gratuit utile, des captures
ARP qui ne prouvent pas l'existence de la cible. Sur un réseau physique, il considère le
proxy ARP comme un outil de transition qui masque des erreurs de masque, et il le désactive
quand il ne sait pas pourquoi il est actif.

## Sources

- #link https://docs.kernel.org/networking/ip-sysctl.html — ip-sysctl, `proxy_arp` : active le proxy ARP sur l'interface si `conf/all` ou `conf/<interface>` le demande ; `proxy_arp_pvlan` : répond aussi sur l'interface de réception.
- #link https://man7.org/linux/man-pages/man7/arp.7.html — arp(7), `proxy_delay` : délai aléatoire, jusqu'à 0,8 seconde par défaut, avant de répondre pour une adresse en proxy ARP.
- #link https://docs.cloud.google.com/vpc/docs/vpc#supported_protocols — Google Cloud, VPC networks : « VPC networks do not support broadcast or multicast addresses within the network ».
- #link https://docs.cloud.google.com/vpc/docs/compute-instance-netmasks#how-arp-works-vpc — Google Cloud, Compute instance netmasks : masque /32 par défaut sous Linux ; Google Cloud intercepte les requêtes ARP et répond avec une MAC même si aucune instance n'utilise l'adresse.
- #link https://learn.microsoft.com/en-us/azure/virtual-network/virtual-networks-faq#do-virtual-networks-support-multicast-or-broadcast — Azure Virtual Network FAQ : multicast et diffusion ne sont pas pris en charge et sont bloqués dans les réseaux virtuels.
