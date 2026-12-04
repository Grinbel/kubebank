---
id: eth-veth-bridge
titre: "veth, bridge, macvlan, ipvlan : quand utilises-tu chacun ?"
niveau: 3
tags: [veth, bridge, macvlan, ipvlan]
verifie: labo
---

## Ce que l'intervieweur cherche

La question vise ceux qui ont déjà branché des conteneurs ou des machines virtuelles à la
main. Le jury attend la mécanique de chaque interface virtuelle, ce que voit le réseau
physique, et le piège le plus connu de macvlan. La réponse qui l'inquiète récite quatre
noms sans dire lequel donne une MAC propre à chaque conteneur.

## Réponse en 30 secondes

Une paire veth est un câble virtuel : ce qui entre par un bout sort par l'autre, et l'on
place souvent un bout dans le namespace d'un conteneur et l'autre sur l'hôte. Un bridge
est un commutateur logiciel qui relie ces bouts entre eux ; c'est le montage par défaut de
Docker et de nombreux plugins réseau. macvlan crée, sur une carte existante, des
interfaces qui ont chacune leur propre adresse MAC : le conteneur apparaît sur le réseau
physique comme une machine à part, sans pont ni NAT. ipvlan fait de même mais toutes les
interfaces partagent la MAC de la carte parente, ce qui convient quand le commutateur
n'accepte qu'une MAC par port. Piège : l'hôte parent ne joint pas ses interfaces macvlan.

## Comprendre

Le cas : un hôte `ch03-hote` a deux cartes, `eth0` et `eth1`, branchées sur le même
commutateur qu'une machine voisine, `ch03-voisin` (10.6.0.2). Sur `eth0`, on crée une
interface macvlan `mv1` placée dans le namespace `ch03-c1` (10.6.0.11). Sur `eth1`, on crée
une interface ipvlan `iv1` placée dans `ch03-c2` (10.6.0.12). Les deux namespaces jouent
des conteneurs. Un même parent ne peut pas porter à la fois du macvlan et de l'ipvlan :
le noyau a refusé la tentative par « Device or resource busy », d'où les deux cartes.

```diagram
type: blocks
caption: macvlan donne une MAC neuve à c1 ; ipvlan fait parler c2 avec la MAC de eth1. Le commutateur apprend la MAC de mv1 comme celle d'une machine de plus.
nodes:
  - {id: c1, label: "ch03-c1 : mv1", sub: "macvlan, MAC da:7f:34:…", at: [1, 1], style: accent}
  - {id: c2, label: "ch03-c2 : iv1", sub: "ipvlan, MAC ea:99:a9:…", at: [1, 2]}
  - {id: e0, label: "eth0", sub: "MAC 7e:15:b9:…, 10.6.0.1", at: [2, 1]}
  - {id: e1, label: "eth1", sub: "MAC ea:99:a9:…", at: [2, 2]}
  - {id: sw, label: commutateur, sub: "apprend la MAC de mv1", at: [3, 1]}
  - {id: v, label: ch03-voisin, sub: "10.6.0.2", at: [4, 1], style: ext}
groups:
  - {label: ch03-hote, from: [2, 1], to: [2, 2]}
edges:
  - c1 -> e0
  - c2 -> e1
  - e0 -> sw
  - e1 -> sw
  - sw -> v
```

Les adresses relevées le confirment. `mv1` a une MAC à lui, da:7f:34:20:d9:36, différente
de celle de `eth0`. `iv1` affiche ea:99:a9:e4:16:21, exactement la MAC de `eth1`. Le cache
ARP du voisin le reflète : 10.6.0.11 y est associé à la MAC de `mv1`, et 10.6.0.12 à celle
de `eth1`. Pour le réseau physique, `ch03-c1` est une machine de plus ; `ch03-c2` est
une adresse IP de plus derrière une machine existante. La table du commutateur contient
la MAC de `mv1` sur le port de l'hôte, ce qui est le coût de macvlan : chaque conteneur
consomme une entrée dans la table, et une carte qui doit accepter beaucoup de MAC passe en
mode promiscuité. La documentation d'ipvlan cite ces deux raisons, plus la sécurité,
pour préférer ipvlan.

Le ping de `ch03-c1` vers son propre hôte, 10.6.0.1 sur `eth0`, échoue, alors que le voisin
et l'autre conteneur répondent. En mode `bridge`, macvlan relie directement les interfaces
macvlan d'un même parent entre elles, et envoie le reste vers l'extérieur ; le parent
lui-même n'est pas sur ce chemin, et un commutateur ne renvoie pas une trame sur le port
d'où elle vient. Le contournement courant est de donner aussi à l'hôte une interface
macvlan sur la même carte.

veth et bridge se combinent dans l'autre montage, celui de tout ce chapitre : chaque
conteneur reçoit un bout de paire veth, l'autre bout est branché sur un pont, et l'hôte
route ou fait du NAT pour sortir. C'est plus lent d'un saut et demande du NAT pour être
joint de l'extérieur, mais l'hôte voit et filtre tout. ipvlan existe aussi en mode `l3`,
où le parent route au lieu de commuter et où les conteneurs ne reçoivent plus de
diffusion. Le choix se résume ainsi : bridge et veth pour l'isolement et le contrôle par
l'hôte, macvlan pour être une machine du LAN, ipvlan quand le LAN limite le nombre de MAC.

## Vérifie-le toi-même

Monte le commutateur, l'hôte à deux cartes et le voisin.

```bash
for n in ch03-sw ch03-hote ch03-voisin ch03-c1 ch03-c2; do
  sudo ip netns add $n
  sudo ip netns exec $n sysctl -qw net.ipv6.conf.all.disable_ipv6=1 net.ipv6.conf.default.disable_ipv6=1 net.ipv4.ip_forward=0
done
sudo ip -n ch03-sw link add br0 type bridge
sudo ip -n ch03-sw link set br0 up
sudo ip link add eth0 netns ch03-hote type veth peer name p-hote netns ch03-sw
sudo ip link add eth1 netns ch03-hote type veth peer name p-hote2 netns ch03-sw
sudo ip link add eth0 netns ch03-voisin type veth peer name p-voisin netns ch03-sw
for p in p-hote p-hote2 p-voisin; do sudo ip -n ch03-sw link set $p master br0 up; done
sudo ip -n ch03-hote link set eth0 up
sudo ip -n ch03-hote link set eth1 up
sudo ip -n ch03-voisin link set eth0 up
sudo ip -n ch03-hote addr add 10.6.0.1/24 dev eth0
sudo ip -n ch03-voisin addr add 10.6.0.2/24 dev eth0
```

- `ip netns add` : un namespace par machine, par conteneur et pour le commutateur.
- `ip -n ch03-sw` : exécute la commande `ip` dans le namespace donné.
- `sysctl -qw … disable_ipv6=1 … ip_forward=0` : coupe IPv6 et le routage.
- `type veth peer name p-hote netns ch03-sw` : une paire veth, câble virtuel entre `eth0` de l'hôte et le port `p-hote` du commutateur.
- `master br0 up` : branche le port sur le pont et l'active.

Crée les deux interfaces virtuelles, déplace-les dans les conteneurs, et adresse-les.

```bash
sudo ip netns exec ch03-hote ip link add mv1 link eth0 type macvlan mode bridge
sudo ip netns exec ch03-hote ip link add iv1 link eth1 type ipvlan mode l2
sudo ip netns exec ch03-hote ip link set mv1 netns ch03-c1
sudo ip netns exec ch03-hote ip link set iv1 netns ch03-c2
sudo ip -n ch03-c1 addr add 10.6.0.11/24 dev mv1
sudo ip -n ch03-c1 link set mv1 up
sudo ip -n ch03-c2 addr add 10.6.0.12/24 dev iv1
sudo ip -n ch03-c2 link set iv1 up
```

- `link eth0 type macvlan mode bridge` : une interface macvlan sur `eth0` ; en mode `bridge`, les macvlan du même parent se joignent directement.
- `link eth1 type ipvlan mode l2` : une interface ipvlan sur `eth1`, qui commute à la couche 2 et reçoit les diffusions.
- `ip link set mv1 netns ch03-c1` : déplace l'interface dans le namespace du conteneur.

Prédis la MAC de chaque interface, puis lis-les.

```bash
sudo ip netns exec ch03-hote ip -br link
sudo ip netns exec ch03-c1 ip -br link show mv1
sudo ip netns exec ch03-c2 ip -br link show iv1
```

- `-br` : une ligne par interface.

```console
[…]
eth0@if7         UP             7e:15:b9:e8:55:e1 <BROADCAST,MULTICAST,UP,LOWER_UP>
eth1@if8         UP             ea:99:a9:e4:16:21 <BROADCAST,MULTICAST,UP,LOWER_UP>
mv1@if6          UP             da:7f:34:20:d9:36 <BROADCAST,MULTICAST,UP,LOWER_UP>
iv1@if7          UNKNOWN        ea:99:a9:e4:16:21 <BROADCAST,MULTICAST,UP,LOWER_UP>
```

Pinge le voisin depuis chaque conteneur, puis d'un conteneur à l'autre, puis de `ch03-c1`
vers son propre hôte.

```bash
sudo ip netns exec ch03-c1 ping -c1 -W1 10.6.0.2
sudo ip netns exec ch03-c2 ping -c1 -W1 10.6.0.2
sudo ip netns exec ch03-c1 ping -c1 -W1 10.6.0.12
sudo ip netns exec ch03-c1 ping -c1 -W1 10.6.0.1
```

- `-c1` : une requête ; `-W1` : une seconde d'attente au plus.

```console
1 packets transmitted, 1 received, 0% packet loss, time 0ms
1 packets transmitted, 1 received, 0% packet loss, time 0ms
1 packets transmitted, 1 received, 0% packet loss, time 0ms
1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

Regarde ce qu'ont appris le voisin et le commutateur.

```bash
sudo ip netns exec ch03-voisin ip neigh show
sudo ip netns exec ch03-sw bridge fdb show br br0 dynamic
```

- `ip neigh show` : le cache ARP du voisin.
- `bridge fdb show br br0 dynamic` : les MAC apprises par le pont.

```console
10.6.0.12 dev eth0 lladdr ea:99:a9:e4:16:21 DELAY
10.6.0.11 dev eth0 lladdr da:7f:34:20:d9:36 DELAY
```

```console
da:7f:34:20:d9:36 dev p-hote master br0
ea:99:a9:e4:16:21 dev p-hote2 master br0
4a:4b:6a:88:23:36 dev p-voisin master br0
```

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Avec macvlan, le conteneur est sur le même réseau que l'hôte, donc ils se parlent. » Il
est bien sur le même réseau que les autres machines, mais pas joignable depuis son parent :
le ping de `ch03-c1` vers 10.6.0.1 perd 100 % des paquets pendant que le voisin répond.
Il faut une interface macvlan supplémentaire sur l'hôte, ou un autre montage.

## Relances probables

- **Pourquoi la paire veth reste-t-elle le montage par défaut des conteneurs ?** Parce
  que l'hôte voit passer chaque paquet sur son propre bout, peut le filtrer et le
  translater, et que le réseau physique ne voit qu'une MAC. Le modèle réseau des Pods
  repose sur ce montage, voir [[svc-modele-reseau-cni]].
- **Que change le mode `l3` d'ipvlan ?** Le parent route les paquets au lieu de les
  commuter, et les conteneurs ne reçoivent plus de diffusion ni de multicast, ce qui
  supprime aussi ARP entre eux.
- **Comment retrouver le bout d'une paire veth dans un autre namespace ?** Le suffixe
  `@ifN` donne l'index de l'interface paire : on cherche `N:` dans `ip link` de l'autre
  namespace.

## Sources

- #link https://man7.org/linux/man-pages/man4/veth.4.html — veth(4) : les interfaces veth sont créées par paires reliées, et servent de tunnel entre namespaces réseau.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8), « MACVLAN and MACVTAP Type Support » : les modes `private`, `vepa`, `bridge` et `passthru` ; `bridge` relie directement les interfaces du même parent.
- #link https://docs.kernel.org/networking/ipvlan.html#what-to-choose-macvlan-vs-ipvlan — IPVLAN Driver HOWTO, « What to choose » : ipvlan quand le commutateur n'accepte qu'une MAC par port, quand le nombre de MAC met la carte en promiscuité, ou dans un namespace non fiable.
- #link https://docs.kernel.org/networking/ipvlan.html#l2-mode — IPVLAN Driver HOWTO, modes L2 et L3 : en L2 les esclaves reçoivent les diffusions, en L3 ils n'en reçoivent ni n'en envoient.
- #link https://docs.kernel.org/networking/bridge.html#what-does-a-bridge-do — Ethernet Bridging, FAQ : le pont relie plusieurs interfaces en un seul réseau Ethernet logique.
