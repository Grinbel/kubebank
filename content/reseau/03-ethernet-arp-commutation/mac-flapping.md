---
id: eth-mac-flapping
titre: "Les MAC « sautent » d'un port à l'autre et le trafic se perd : comment le diagnostiques-tu ?"
niveau: 5
tags: [commutateur, fdb, diagnostic, mac]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est une question de diagnostic. Le jury veut voir une méthode : lire la table du
commutateur dans le temps, relier le saut d'une MAC à une cause, et proposer l'enquête qui
départage les causes possibles. Il attend au moins trois causes : une boucle, deux
machines avec la même MAC, un agrégat de liens mal configuré. La réponse qui l'inquiète
accuse le câble ou redémarre le commutateur.

## Réponse en 30 secondes

Un commutateur apprend la position d'une MAC à chaque trame reçue. Si la même MAC source
arrive alternativement par deux ports, l'entrée de la table bascule à chaque trame, et le
trafic destiné à cette MAC part tantôt vers le bon port, tantôt vers l'autre : on perd
une partie des paquets, sans logique apparente. Je regarde d'abord sur quels ports la MAC
alterne, avec `bridge monitor fdb` ou les journaux du commutateur. Ensuite je départage :
si c'est entre deux liens entre commutateurs, c'est une boucle ou un agrégat mal monté ;
si ce sont deux ports d'accès, deux machines portent la même MAC, souvent un clone de
machine virtuelle ou une adresse virtuelle active sur deux serveurs à la fois.

## Comprendre

Le cas : sur le commutateur jetable, `ch03-a2` reçoit la même MAC que `ch03-a1`,
ee:88:9a:f9:d8:7e, comme une machine virtuelle clonée sans régénérer son adresse. Le
routeur `ch03-r1` envoie vingt pings rapides à `ch03-a1`, pendant que `ch03-a2` pinge le
routeur toutes les 300 ms. Résultat : `ch03-a2` ne perd rien, ou un seul paquet selon
l'essai, mais le ping du routeur vers `ch03-a1` perd 85 % des paquets, jusqu'à 95 % sur
d'autres essais. `bridge monitor fdb` montre la cause : l'entrée de ee:88:9a:f9:d8:7e passe de `p-a2` à `p-a1`, puis revient sur `p-a2`.

```diagram
type: blocks
caption: Deux ports émettent la même MAC source. Chaque trame déplace l'entrée de la table, et les pings du routeur vers a1 partent vers a2, qui les jette.
nodes:
  - {id: r1, label: ch03-r1, sub: "ping 10.1.0.10, 20 fois", at: [1, 1], style: ext}
  - {id: sw, label: "FDB du commutateur", sub: "ee:88:… : p-a1 puis p-a2", at: [2, 1], style: accent}
  - {id: a1, label: ch03-a1, sub: "10.1.0.10, MAC ee:88:…", at: [3, 1]}
  - {id: a2, label: ch03-a2, sub: "10.1.0.11, MAC ee:88:…", at: [3, 2]}
edges:
  - r1 -> sw: "vers ee:88:…"
  - sw -> a1: "si l'entrée dit p-a1"
  - sw => a2: "si l'entrée dit p-a2 : jeté"
  - a2 --> sw: "réapprend p-a2"
```

Le mécanisme est celui de [[eth-trame]], poussé à l'absurde. Le pont apprend que la MAC
source d'une trame se trouve derrière son port d'arrivée, et la dernière trame a toujours
raison. Chaque ping de `ch03-a2` réécrit l'entrée vers `p-a2`, et les réponses ou requêtes
de `ch03-a1` la ramènent vers `p-a1`. Entre-temps, le routeur, qui ne connaît qu'une MAC
pour 10.1.0.10, envoie ses trames à ee:88:9a:f9:d8:7e, et le commutateur les remet à
`ch03-a2`. Ce dernier n'a pas l'adresse 10.1.0.10 et ne route pas : il jette le paquet.
Le taux de perte dépend du rythme relatif des deux machines, ce qui donne une panne
intermittente, la pire à diagnostiquer. Ici, le routeur n'a reçu que 3 réponses sur 20.

Trois causes produisent le même symptôme, et la topologie les départage. Une boucle de
couche 2 fait revenir les trames d'une machine par un second chemin : la MAC alterne alors
entre deux ports qui mènent à d'autres commutateurs, et des milliers d'alternances par
seconde accompagnent une tempête de diffusion, comme dans [[eth-boucle-stp]]. Un agrégat
de liens monté d'un seul côté, ou mal reconnu par le commutateur, fait sortir les trames
d'une même machine par plusieurs câbles que le commutateur traite comme des ports
indépendants. Enfin, deux machines réellement dotées de la même MAC, sur deux ports
d'accès, donnent le cas du laboratoire : machine clonée, MAC fixée à la main, ou adresse
virtuelle et MAC virtuelle actives sur les deux nœuds d'un cluster après une partition,
le cas des deux maîtres.

L'enquête suit donc toujours la même séquence. Repérer la MAC qui saute et les deux ports
concernés. Identifier ce qu'il y a derrière chaque port, un commutateur ou une machine.
Chercher la MAC sur les machines candidates, avec `ip link`. Sur un réseau physique, les
commutateurs signalent souvent ces mouvements dans leur journal ; sous Linux, `bridge
monitor fdb` les affiche en direct, et la table lue deux fois de suite donne déjà
l'indice.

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

Donne à `ch03-a2` la MAC de `ch03-a1`.

```bash
MAC=$(sudo ip netns exec ch03-a1 cat /sys/class/net/eth0/address)
sudo ip netns exec ch03-a2 ip link set eth0 address $MAC
sudo ip netns exec ch03-a1 ip -br link show eth0
sudo ip netns exec ch03-a2 ip -br link show eth0
```

- `cat /sys/class/net/eth0/address` : lit la MAC de l'interface dans le namespace.
- `ip link set eth0 address $MAC` : remplace la MAC de `eth0`.
- `-br` : une ligne par interface.

```console
eth0@if7         UP             ee:88:9a:f9:d8:7e <BROADCAST,MULTICAST,UP,LOWER_UP>
eth0@if8         UP             ee:88:9a:f9:d8:7e <BROADCAST,MULTICAST,UP,LOWER_UP>
```

Surveille la table dans un terminal, puis lance les deux pings en même temps dans deux
autres. Prédis lequel perdra des paquets.

```bash
sudo ip netns exec ch03-sw bridge monitor fdb
```

- `bridge monitor fdb` : affiche chaque changement de la table de transmission au moment où il se produit.

```bash
sudo ip netns exec ch03-r1 ping -c20 -i0.1 10.1.0.10
```

- `-c20` : vingt requêtes ; `-i0.1` : une requête toutes les 100 ms.

```bash
sudo ip netns exec ch03-a2 ping -c6 -i0.3 10.1.0.1
```

- `-c6 -i0.3` : six requêtes, une toutes les 300 ms.

Le moniteur :

```console
ee:88:9a:f9:d8:7e dev p-a2 master br0
26:52:16:be:c0:28 dev p-r1 master br0
ee:88:9a:f9:d8:7e dev p-a1 master br0
ee:88:9a:f9:d8:7e dev p-a2 master br0
```

Le ping du routeur vers `ch03-a1`, puis celui de `ch03-a2` :

```console
20 packets transmitted, 3 received, 85% packet loss, time 1975ms
```

```console
6 packets transmitted, 6 received, 0% packet loss, time 1520ms
```

Les chiffres varient d'un essai à l'autre : sur cinq essais, le routeur a reçu 1 ou 3
réponses sur 20, et `ch03-a2` a parfois perdu une réponse, partie vers `ch03-a1` pendant
que l'entrée pointait vers `p-a1`.

Lis enfin le cache du routeur et la table du pont.

```bash
sudo ip netns exec ch03-r1 ip neigh show
sudo ip netns exec ch03-sw bridge fdb show br br0 dynamic
```

- `ip neigh show` : le cache ARP du routeur ; `dynamic` : seulement les MAC apprises.

```console
10.1.0.11 dev eth0 lladdr ee:88:9a:f9:d8:7e DELAY
10.1.0.10 dev eth0 lladdr ee:88:9a:f9:d8:7e REACHABLE
```

```console
ee:88:9a:f9:d8:7e dev p-a2 master br0
26:52:16:be:c0:28 dev p-r1 master br0
```

Deux adresses IP pour une seule MAC dans le cache du routeur, et une seule entrée dans la
table du pont, sur le port de `ch03-a2` : ce sont les deux indices à chercher en
production.

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Une perte de paquets intermittente sur un seul hôte, c'est un câble ou une carte
défaillante. » Le laboratoire perd 85 % des paquets avec des câbles virtuels parfaits. Une
perte qui dépend du trafic d'une autre machine est un signe de couche 2 : avant de changer
le câble, lis la table du commutateur deux fois de suite.

## Relances probables

- **Comment distingues-tu une boucle d'une MAC dupliquée ?** Par le rythme et les ports.
  Une boucle fait alterner la MAC des milliers de fois par seconde, entre des liens vers
  d'autres commutateurs, avec une diffusion qui explose. Une MAC dupliquée alterne au
  rythme du trafic des deux machines, entre deux ports d'accès.
- **Quel lien avec une adresse virtuelle haute disponibilité ?** Si les deux nœuds se
  croient maîtres, ils annoncent la même adresse, voire la même MAC virtuelle, et le
  commutateur alterne. [[eth-gratuitous-arp]] explique ces annonces.
- **Comment éviter les MAC dupliquées en virtualisation ?** En laissant l'hyperviseur ou
  l'outil de clonage générer une nouvelle MAC à chaque copie, et en évitant de figer une
  MAC dans une image.

## Ce qui distingue une réponse senior

Un senior a une méthode et des priorités. Il commence par la table, pas par le matériel. Il
sait qu'une boucle est une urgence qui peut faire tomber tout un domaine de diffusion, et
qu'on la coupe d'abord en désactivant un port, avant de chercher. Il pense aux causes
d'exploitation, les clones de machines virtuelles et les clusters en double maître après
une partition, et il cite le cache ARP du routeur, qui montre deux adresses IP pour une même
MAC, comme preuve rapide d'une MAC dupliquée.

## Sources

- #link https://man7.org/linux/man-pages/man8/bridge.8.html — bridge(8), « bridge monitor » : suit en continu les changements des objets `link`, `fdb`, `vlan` et `mdb` ; `bridge fdb show` lit la table.
- #link https://docs.kernel.org/networking/bridge.html#bridge-netlink-attributes — Ethernet Bridging, `IFLA_BR_AGEING_TIME` : une MAC reste dans la FDB un temps donné après la dernière trame reçue de cette adresse.
- #link https://docs.kernel.org/networking/bridge.html#stp — Ethernet Bridging, section STP : la boucle et la tempête de diffusion que le Spanning Tree prévient.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8) : `ip link set DEVICE address LLADDRESS` change la MAC d'une interface.
- #link https://man7.org/linux/man-pages/man8/ping.8.html — ping(8) : les options `-c` et `-i`.
