---
id: eth-arp-flux
titre: "Un hôte à deux interfaces répond à l'ARP sur la mauvaise : pourquoi ?"
niveau: 4
tags: [arp, sysctl, multihoming, linux]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais le modèle d'hôte faible de Linux et ses conséquences sur
ARP, un classique des serveurs à plusieurs cartes et des répartiteurs de charge en retour
direct. Il attend les réglages `arp_ignore` et `arp_announce`, ce qu'ils changent et
pourquoi ils ne sont pas actifs par défaut. La réponse qui l'inquiète : « c'est un bug du
pilote ».

## Réponse en 30 secondes

Sous Linux, une adresse IP appartient à la machine entière, pas à l'interface où elle est
configurée : c'est le modèle d'hôte faible. Par défaut, le noyau répond donc à une requête
ARP pour n'importe laquelle de ses adresses, quelle que soit l'interface qui l'a reçue.
Si deux cartes sont sur le même LAN, les deux répondent pour chaque adresse, avec leurs
MAC respectives, et le demandeur garde l'une ou l'autre : c'est le flux ARP, l'ARP flux.
`arp_ignore=1` limite la réponse à l'interface qui porte l'adresse demandée.
`arp_announce=2` fait le symétrique pour les requêtes émises : l'adresse source annoncée
est la meilleure adresse de l'interface de sortie. Ces réglages servent surtout derrière un répartiteur en retour direct.

## Comprendre

Le cas : `ch03-m` a deux cartes sur le même commutateur, `eth0` avec 10.1.0.20 et `eth1`
avec 10.1.0.21. `ch03-a1` envoie une requête ARP pour 10.1.0.21. Deux réponses arrivent :
« 10.1.0.21 is-at 0e:e2:3d:20:c9:32 », la MAC de `eth1`, et « 10.1.0.21 is-at
e2:89:d2:64:55:01 », la MAC de `eth0`. `eth0` a répondu pour une adresse qu'il ne porte
pas, parce qu'il a reçu la diffusion comme tout le monde.

```diagram
type: sequence
caption: m-eth0 porte 10.1.0.20 et m-eth1 porte 10.1.0.21. Avec arp_ignore=0, les deux cartes de m répondent pour 10.1.0.21. Avec arp_ignore=1, seule eth1, qui porte l'adresse, répond.
actors: [ch03-a1, m-eth0, m-eth1]
steps:
  - "ch03-a1 -> m-eth0: qui a 10.1.0.21 ? (diffusion)"
  - "ch03-a1 -> m-eth1: qui a 10.1.0.21 ? (diffusion)"
  - "m-eth1 --> ch03-a1: 10.1.0.21 est à 0e:e2:3d:…"
  - "m-eth0 --> ch03-a1: 10.1.0.21 est à e2:89:d2:…"
  - "== arp_ignore=1 =="
  - "ch03-a1 -> m-eth1: qui a 10.1.0.21 ?"
  - "m-eth1 => ch03-a1: 10.1.0.21 est à 0e:e2:3d:…"
```

La cause est un choix de conception documenté. La documentation du noyau, à propos de
`arp_filter`, le dit en toutes lettres : les adresses IP appartiennent à l'hôte complet sous
Linux, pas à une interface, et répondre depuis une autre carte augmente les chances de
communiquer. La valeur par défaut d'`arp_ignore`, 0, applique ce principe : répondre pour
toute adresse locale, configurée sur n'importe quelle interface. Sur un hôte à une seule
carte, cela ne change rien. Sur un hôte à deux cartes dans le même LAN, le demandeur reçoit
deux réponses, garde celle que son noyau accepte, et peut envoyer tout le trafic de
10.1.0.21 vers la carte `eth0`. Le service marche, mais le trafic ne passe pas où on le
croit, et le jour où `eth0` tombe, l'adresse de `eth1` devient muette pour ce client.

`arp_ignore=1` répond seulement si l'adresse cible est configurée sur l'interface qui a
reçu la requête : la seconde capture ne montre plus que la réponse de `eth1`. Les valeurs
supérieures resserrent encore, par exemple 2 exige en plus que l'émetteur soit dans le
sous-réseau de cette interface. `arp_announce` règle l'autre sens, l'adresse IP émettrice
que le noyau met dans ses propres requêtes ARP. À 0, il prend l'adresse source du paquet
qui déclenche la requête, même si elle appartient à une autre interface ; à 2, il choisit
la meilleure adresse de l'interface de sortie. `arp_filter=1` est une troisième voie :
répondre seulement si le noyau routerait la réponse par l'interface de réception, ce qui
suppose un routage par source.

Le cas de production est le répartiteur de charge en retour direct, qui transmet les
paquets aux serveurs sans changer leur adresse IP de destination. Chaque serveur réel porte l'adresse virtuelle sur `lo` pour accepter le
trafic, mais ne doit jamais répondre à l'ARP pour elle, sinon il volerait le trafic au
répartiteur. `arp_ignore=1` empêche la réponse, puisque l'adresse n'est pas sur l'interface
de réception, et `arp_announce=2` empêche le serveur d'annoncer l'adresse virtuelle dans
ses propres requêtes.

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

Ajoute `ch03-m`, avec deux cartes sur le même commutateur.

```bash
sudo ip netns add ch03-m
sudo ip netns exec ch03-m sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv4.ip_forward=0
for i in eth0 eth1; do
  sudo ip link add $i netns ch03-m type veth peer name p-m-$i netns ch03-sw
  sudo ip -n ch03-sw link set p-m-$i master br0 up
  sudo ip -n ch03-m link set $i up
done
sudo ip -n ch03-m addr add 10.1.0.20/24 dev eth0
sudo ip -n ch03-m addr add 10.1.0.21/24 dev eth1
```

- `type veth peer name p-m-$i netns ch03-sw` : un câble par carte, chacun sur un port du pont.
- `addr add` : une adresse par carte, dans le même sous-réseau.

Lis les cartes et les réglages, puis prédis combien de réponses `ch03-a1` va recevoir.

```bash
sudo ip netns exec ch03-m ip -br addr show
sudo ip netns exec ch03-m ip -br link show
sudo ip netns exec ch03-m sysctl net.ipv4.conf.all.arp_ignore net.ipv4.conf.all.arp_announce
```

- `-br` : une ligne par interface ; `sysctl` sans option lit les valeurs.

```console
eth0@if10        UP             10.1.0.20/24
eth1@if11        UP             10.1.0.21/24
[…]
eth0@if10        UP             e2:89:d2:64:55:01 <BROADCAST,MULTICAST,UP,LOWER_UP>
eth1@if11        UP             0e:e2:3d:20:c9:32 <BROADCAST,MULTICAST,UP,LOWER_UP>
net.ipv4.conf.all.arp_ignore = 0
net.ipv4.conf.all.arp_announce = 0
```

Ouvre une capture chez `ch03-a1`, puis demande la MAC de 10.1.0.21.

```bash
sudo ip netns exec ch03-a1 tcpdump -i eth0 -nn -e arp
```

- `-i eth0` : l'interface de `ch03-a1` ; `-nn` : sans noms ; `-e` : les MAC ; `arp` : seulement l'ARP.

```bash
sudo ip netns exec ch03-a1 arping -c1 -I eth0 10.1.0.21
```

- `-c1` : une requête ; `-I eth0` : l'interface d'émission.

```console
ARPING 10.1.0.21 from 10.1.0.10 eth0
Unicast reply from 10.1.0.21 [0E:E2:3D:20:C9:32]  0.572ms
Unicast reply from 10.1.0.21 [E2:89:D2:64:55:01]  0.581ms
Sent 1 probes (1 broadcast(s))
Received 2 response(s)
```

```console
03:49:22.814892 f6:42:6f:ce:3f:14 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.21 (ff:ff:ff:ff:ff:ff) tell 10.1.0.10, length 28
03:49:22.814947 0e:e2:3d:20:c9:32 > f6:42:6f:ce:3f:14, ethertype ARP (0x0806), length 42: Reply 10.1.0.21 is-at 0e:e2:3d:20:c9:32, length 28
03:49:22.814952 e2:89:d2:64:55:01 > f6:42:6f:ce:3f:14, ethertype ARP (0x0806), length 42: Reply 10.1.0.21 is-at e2:89:d2:64:55:01, length 28
```

Active `arp_ignore` et recommence.

```bash
sudo ip netns exec ch03-m sysctl -w net.ipv4.conf.all.arp_ignore=1
sudo ip netns exec ch03-a1 arping -c1 -I eth0 10.1.0.21
```

- `sysctl -w` : écrit la valeur ; `conf.all` s'applique à toutes les interfaces, la plus grande valeur entre `all` et l'interface l'emportant.

```console
net.ipv4.conf.all.arp_ignore = 1
ARPING 10.1.0.21 from 10.1.0.10 eth0
Unicast reply from 10.1.0.21 [0E:E2:3D:20:C9:32]  0.539ms
Sent 1 probes (1 broadcast(s))
Received 1 response(s)
```

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Une carte réseau ne répond que pour les adresses configurées sur elle. » C'est le modèle
d'hôte fort, celui que beaucoup imaginent, et ce n'est pas le comportement par défaut de
Linux : la première capture montre `eth0` répondre pour 10.1.0.21. Il faut `arp_ignore=1`
pour l'obtenir.

## Relances probables

- **Quel lien avec `rp_filter` ?** C'est le même modèle vu côté routage : avec deux cartes
  dans un réseau, les réponses peuvent sortir par une autre carte que celle d'arrivée, et
  le filtrage du chemin inverse peut alors jeter des paquets. [[rte-rp-filter]] le détaille.
- **Pourquoi ne pas mettre `arp_ignore=1` partout par défaut ?** Parce que certains montages
  comptent sur le modèle faible, par exemple une adresse portée par `lo` ou une interface
  sans lien qui doit rester joignable par une autre carte.
- **Comment régler cela durablement ?** Par un fichier dans `/etc/sysctl.d/`, avec la clé
  `conf.all` ou par interface, en sachant que pour `arp_ignore` c'est la plus grande des
  deux valeurs qui s'applique.

## Ce qui distingue une réponse senior

Un senior cite le cas où il l'a rencontré : un serveur réel derrière un répartiteur en
retour direct, qui répond à l'ARP pour l'adresse virtuelle et vole le trafic, ou une base
de données à deux cartes dont le trafic de réplication passe par la carte d'administration.
Il sait que le diagnostic se fait avec `tcpdump -e` côté client, en comptant les réponses
à une seule requête, et il préfère souvent supprimer la cause, deux cartes dans le même
sous-réseau, plutôt que de la masquer par des réglages.

## Sources

- #link https://docs.kernel.org/networking/ip-sysctl.html — ip-sysctl, `arp_ignore` : 0 par défaut, répondre pour toute adresse locale configurée sur n'importe quelle interface ; 1, seulement si l'adresse est sur l'interface de réception ; la valeur maximale entre `conf/all` et l'interface s'applique.
- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — ip-sysctl, `arp_announce` (0 par défaut, 2 « always use the best local address ») et `arp_filter` : « IP addresses are owned by the complete host on Linux, not by particular interfaces ».
- #link https://man7.org/linux/man-pages/man8/arping.8.html — arping(8) : les options `-c` et `-I`, et l'affichage de chaque réponse reçue.
- #link https://man7.org/linux/man-pages/man8/sysctl.8.html — sysctl(8) : lecture d'une clé, et écriture avec `-w`.
