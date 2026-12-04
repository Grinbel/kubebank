---
id: eth-hub-switch-routeur
titre: "Domaine de collision, domaine de diffusion : qu'est-ce qui coupe l'un et l'autre ?"
niveau: 2
tags: [diffusion, commutateur, routeur, vlan]
verifie: labo
---

## Ce que l'intervieweur cherche

La question vérifie que tu sais quel équipement arrête quel trafic. Le jury attend deux
frontières distinctes : le commutateur sépare les segments, le routeur et le VLAN
arrêtent la diffusion. La réponse qui l'inquiète met le commutateur et le routeur dans le
même sac, ou croit qu'un commutateur filtre les diffusions.

## Réponse en 30 secondes

Un domaine de collision est l'ensemble des machines qui partagent le même support et ne
peuvent pas émettre en même temps. Avec un concentrateur, le hub d'autrefois, tout le
réseau en formait un seul, parce qu'il répétait chaque trame sur tous ses ports. Un
commutateur donne à chaque port son propre segment, donc il coupe les domaines de
collision. Un domaine de diffusion est l'ensemble des machines qui reçoivent une trame
envoyée à ff:ff:ff:ff:ff:ff. Le commutateur la transmet sur tous ses ports, donc il ne
coupe pas la diffusion. Seuls un routeur, qui ne relaie jamais une diffusion de couche 2,
ou un VLAN, qui découpe le commutateur en plusieurs commutateurs logiques, coupent un
domaine de diffusion.

## Comprendre

Pars du laboratoire jetable : `ch03-a1`, `ch03-a2` et le routeur `ch03-r1` sont branchés
sur le même commutateur, et `ch03-b1` est derrière le routeur, sur un autre réseau.
`ch03-a1` lance une requête ARP pour 10.1.0.99, une adresse que personne ne porte, ce qui
donne une diffusion qui ne reçoit aucune réponse. Trois captures écoutent en même temps,
chez `ch03-a2`, chez le routeur et chez `ch03-b1`.

```diagram
type: blocks
caption: La diffusion de a1 atteint tout le LAN, routeur compris, et s'arrête au routeur. b1, de l'autre côté, ne voit rien.
nodes:
  - {id: a1, label: ch03-a1, sub: "émet ff:ff:ff:ff:ff:ff", at: [1, 1], style: accent}
  - {id: sw, label: commutateur, sub: "inonde la diffusion", at: [2, 1]}
  - {id: a2, label: ch03-a2, sub: "reçoit", at: [2, 2]}
  - {id: r1, label: ch03-r1, sub: "reçoit, ne relaie pas", at: [3, 1]}
  - {id: b1, label: ch03-b1, sub: "ne reçoit rien", at: [4, 1], style: muted}
groups:
  - {label: "domaine de diffusion 10.1.0.0/24", from: [1, 1], to: [3, 2]}
edges:
  - a1 -> sw: requête ARP
  - sw -> a2
  - sw -> r1
  - r1 -- b1
```

Les deux premières captures montrent les deux requêtes ; celle de `ch03-b1` reste vide. Le
commutateur a inondé la trame parce que l'adresse de diffusion désigne, par définition,
toutes les machines du segment. Le routeur l'a reçue comme les autres, l'a examinée,
puis l'a gardée pour lui : il travaille à la couche 3, il ne transmet que des paquets IP
adressés à un autre réseau, et une trame de diffusion n'a pas de destination au-delà du
câble. Le domaine de diffusion s'arrête donc à son interface.

Les collisions se comprennent par contraste avec un concentrateur. Un hub est un simple
répéteur : il recopie chaque trame sur tous ses ports, si bien que toutes les machines
partagent le même support, et deux émissions simultanées se percutent. Le commutateur
lit l'adresse de destination et n'envoie une trame unicast que sur le port concerné, ce
que montre [[eth-trame]]. Chaque port devient un segment séparé, et sur un lien moderne
en duplex intégral les collisions n'existent tout simplement plus. C'est pour cela que la
notion paraît scolaire : elle reste juste, mais elle ne pose plus de problème sur un
réseau commuté.

La diffusion, elle, pose toujours problème, parce que chaque machine du domaine doit
recevoir et traiter chaque trame diffusée. Plus le domaine est grand, plus le bruit d'ARP
et des autres diffusions monte, et plus une boucle ou une machine bavarde touche de
monde. On réduit donc la taille des domaines de diffusion de deux façons. Un routeur les
sépare physiquement. Un VLAN les sépare logiquement dans un même commutateur, comme le
montre [[eth-vlan]] : deux machines branchées sur le même équipement, mais dans deux VLAN,
ne voient pas leurs diffusions respectives.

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

Ajoute `ch03-b1` derrière le routeur, sur le réseau 10.2.0.0/24.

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
- `ip_forward=1` : le routeur transmet les paquets IP entre ses interfaces, ce qui ne change rien pour les diffusions.

Ouvre trois captures, une par terminal, et prédis lesquelles verront la diffusion.

```bash
sudo ip netns exec ch03-a2 tcpdump -i eth0 -nn -e arp
sudo ip netns exec ch03-r1 tcpdump -i eth0 -nn -e arp
sudo ip netns exec ch03-b1 tcpdump -i eth0 -nn -e arp
```

- `-i eth0` : l'interface écoutée ; pour le routeur, celle du côté LAN A.
- `-nn` : sans traduction en noms ; `-e` : affiche les MAC ; `arp` : ne garde que l'ARP.

```bash
sudo ip netns exec ch03-a1 arping -c2 -I eth0 10.1.0.99
```

- `arping` : envoie des requêtes ARP et affiche les réponses.
- `-c2` : deux requêtes ; `-I eth0` : l'interface d'émission.

```console
ARPING 10.1.0.99 from 10.1.0.10 eth0
Sent 2 probes (2 broadcast(s))
Received 0 response(s)
```

Chez `ch03-a2`, et à l'identique chez `ch03-r1` :

```console
03:46:53.054479 62:87:6e:78:ef:11 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.99 (ff:ff:ff:ff:ff:ff) tell 10.1.0.10, length 28
03:46:54.054492 62:87:6e:78:ef:11 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.99 (ff:ff:ff:ff:ff:ff) tell 10.1.0.10, length 28
```

Chez `ch03-b1`, la capture reste vide.

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Un commutateur filtre les diffusions, il n'envoie à chacun que ce qui le concerne. »
C'est vrai pour l'unicast d'une destination connue, et faux pour la diffusion : la capture
de `ch03-a2` montre une requête qui ne le concerne en rien. Le commutateur l'inonde sur
tous ses ports, et seuls un routeur ou une frontière de VLAN l'arrêtent.

## Relances probables

- **Pourquoi la taille d'un domaine de diffusion est-elle limitée en pratique ?** Parce
  que chaque diffusion est traitée par toutes les machines, et qu'une boucle la multiplie
  à l'infini, comme le montre [[eth-boucle-stp]].
- **Comment deux VLAN se parlent-ils alors ?** Par un routeur, qui relie deux domaines de
  diffusion à la couche 3 : c'est [[eth-routage-inter-vlan]].
- **Et dans un VPC ?** Il n'y a pas de diffusion du tout : le réseau virtuel répond lui-même
  aux requêtes ARP, comme l'explique [[eth-proxy-arp]].

## Sources

- #link https://wiki.wireshark.org/CaptureSetup/Ethernet — Wireshark, « Shared Ethernet » et « Switched Ethernet » : avec un hub, chaque trame est reçue par toutes les machines ; un commutateur n'envoie à un port que le trafic qui le concerne, plus les diffusions.
- #link https://docs.kernel.org/networking/bridge.html#vlan — Ethernet Bridging, section VLAN : un VLAN découpe un réseau physique en plusieurs domaines de diffusion isolés.
- #link https://www.rfc-editor.org/rfc/rfc826.html — RFC 826 : la requête ARP est diffusée à toutes les machines du réseau local.
- #link https://man7.org/linux/man-pages/man8/arping.8.html — arping(8) : les options `-c` et `-I`.
