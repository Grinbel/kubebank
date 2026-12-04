---
id: eth-vlan
titre: "Qu'est-ce qu'un VLAN, un port d'accès et un port trunk ?"
niveau: 2
tags: [vlan, 802.1q, trunk, bridge]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais où vit l'étiquette VLAN : sur quels liens elle est présente,
qui l'ajoute et qui la retire. Il attend la différence entre un port d'accès et un port
trunk, et le piège du VLAN natif. La réponse qui l'inquiète présente un VLAN comme « un
sous-réseau IP ».

## Réponse en 30 secondes

Un VLAN découpe un commutateur en plusieurs commutateurs logiques : deux ports de VLAN
différents ne s'échangent aucune trame, diffusions comprises. Sur un lien qui transporte
plusieurs VLAN, chaque trame porte une étiquette 802.1Q de quatre octets, insérée après
les adresses MAC, avec l'EtherType 0x8100 et un numéro de VLAN sur douze bits. Un port
d'accès appartient à un seul VLAN et échange des trames sans étiquette avec la machine :
le commutateur ajoute l'étiquette à l'entrée et la retire à la sortie. Un port trunk
transporte plusieurs VLAN étiquetés, typiquement vers un routeur ou un autre commutateur.
Le VLAN natif est celui que le trunk transporte sans étiquette. Sur un pont Linux, tout
cela s'active avec `vlan_filtering`.

## Comprendre

Le cas : sur le commutateur jetable, `ch03-a1` est branché sur un port d'accès du VLAN 10,
`ch03-a2` sur un port d'accès du VLAN 20, et le port du routeur `ch03-r1` est un trunk
qui transporte les deux. Pour isoler l'effet du VLAN, donne aux deux machines des
adresses du même sous-réseau, 10.10.0.10 et 10.10.0.11 : du point de vue IP, elles
devraient se joindre directement. Le ping échoue pourtant à 100 %.

```diagram
type: blocks
caption: Le commutateur étiquette à l'entrée du port d'accès et n'envoie la trame que vers les ports du même VLAN. La diffusion de a1 atteint le trunk, étiquetée 10, jamais a2.
nodes:
  - {id: a1, label: ch03-a1, sub: "trame sans étiquette", at: [1, 1], style: accent}
  - {id: sw, label: "commutateur", sub: "p-a1 accès 10 | p-a2 accès 20", at: [2, 1]}
  - {id: r1, label: ch03-r1, sub: "trunk : vlan 10, vlan 20", at: [3, 1]}
  - {id: a2, label: ch03-a2, sub: "VLAN 20 : ne reçoit rien", at: [2, 2], style: muted}
edges:
  - a1 -> sw: "ARP, 42 octets"
  - sw -> r1: "802.1Q vlan 10, 46 octets"
  - sw --> a2: bloqué
```

Les trois captures racontent la même histoire. Chez `ch03-a1`, la requête ARP est une
trame ordinaire de 42 octets, sans étiquette : la machine ignore tout du VLAN. Chez le
routeur, la même requête arrive avec `ethertype 802.1Q (0x8100)`, `vlan 10`, et mesure 46
octets, quatre de plus. Chez `ch03-a2`, rien. Le commutateur a reçu la trame sur un port
d'accès du VLAN 10, l'a rangée dans ce VLAN, puis ne l'a inondée que vers les ports
membres du VLAN 10. Le port de `ch03-a2` n'en fait pas partie, et le trunk l'a reçue avec
l'étiquette pour que l'équipement d'en face sache à quel VLAN elle appartient.

L'étiquette 802.1Q se glisse entre l'adresse MAC source et l'EtherType d'origine. Ses deux
premiers octets valent 0x8100, ce qui signale une trame étiquetée ; les deux suivants
portent trois bits de priorité, un bit d'indicateur, et douze bits de numéro de VLAN, soit
4096 valeurs. L'EtherType d'origine suit, ici 0x0806 pour ARP. C'est un mécanisme de
couche 2 : il ne sait rien des adresses IP. On associe d'habitude un VLAN à un sous-réseau
IP par convention, mais rien ne l'impose, et l'expérience montre justement deux adresses
du même sous-réseau séparées par leurs VLAN.

Sur le pont Linux, `vlan_filtering 1` fait tenir compte des VLAN, et `bridge vlan`
configure chaque port. `pvid` désigne le VLAN donné aux trames qui arrivent sans
étiquette, et `untagged` demande de retirer l'étiquette en sortie : la paire `pvid
untagged` fait un port d'accès. Un port avec plusieurs `vid` sans ces mots est un trunk.
Le VLAN natif d'un trunk est le VLAN `pvid untagged` de ce port. Le piège classique est
un VLAN natif différent aux deux bouts d'un trunk : les trames sans étiquette changent de
VLAN en traversant le lien. Le VLAN 1, présent par défaut sur tous les ports, a été retiré
ici pour que l'isolement soit net.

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

Retire les adresses posées par le montage, active le filtrage des VLAN et configure les
ports : accès 10 pour `ch03-a1`, accès 20 pour `ch03-a2`, trunk 10 et 20 pour le routeur.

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
sudo ip netns exec ch03-sw bridge vlan show
```

- `ip addr flush dev eth0` : retire toutes les adresses de l'interface.
- `type bridge vlan_filtering 1` : le pont tient compte des VLAN pour transmettre.
- `bridge vlan del dev p-a1 vid 1` : retire le port du VLAN 1, présent par défaut.
- `vid 10` : le numéro de VLAN ; `pvid` : les trames reçues sans étiquette vont dans ce VLAN ; `untagged` : l'étiquette est retirée en sortie.
- `bridge vlan show` : les VLAN de chaque port.

```console
port              vlan-id
br0               1 PVID Egress Untagged
p-a1              10 PVID Egress Untagged
p-a2              20 PVID Egress Untagged
p-r1              10
                  20
```

Donne aux deux machines le même sous-réseau, ouvre une capture chez `ch03-a1`, chez
`ch03-a2` et chez le routeur, puis pinge. Prédis ce que verra chaque capture.

```bash
sudo ip netns exec ch03-a1 ip addr add 10.10.0.10/24 dev eth0
sudo ip netns exec ch03-a2 ip addr add 10.10.0.11/24 dev eth0
```

```bash
sudo ip netns exec ch03-r1 tcpdump -i eth0 -nn -e
```

- `-i eth0` : l'interface écoutée ; lance aussi cette capture dans `ch03-a1` et `ch03-a2`.
- `-nn` : sans traduction en noms ; `-e` : affiche l'en-tête Ethernet et l'étiquette VLAN.

```bash
sudo ip netns exec ch03-a1 ping -c2 -W1 10.10.0.11
```

- `-c2` : deux requêtes ; `-W1` : attend une seconde au plus chaque réponse.

```console
2 packets transmitted, 0 received, 100% packet loss, time 1016ms
```

Chez `ch03-a1` :

```console
03:47:06.540689 6e:fb:08:e3:79:b8 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.10.0.11 tell 10.10.0.10, length 28
[…]
```

Chez le routeur, sur le trunk :

```console
03:47:06.540711 6e:fb:08:e3:79:b8 > ff:ff:ff:ff:ff:ff, ethertype 802.1Q (0x8100), length 46: vlan 10, p 0, ethertype ARP (0x0806), Request who-has 10.10.0.11 tell 10.10.0.10, length 28
[…]
```

Chez `ch03-a2`, la capture reste vide.

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Un VLAN, c'est un sous-réseau IP. » Un VLAN est un domaine de diffusion de couche 2, et
le commutateur ne lit aucune adresse IP pour l'appliquer. L'expérience place deux
adresses du même /24 dans deux VLAN : elles ne se joignent pas. On fait correspondre un
VLAN et un sous-réseau par bonne pratique, pour que le routage entre VLAN reste lisible.

## Relances probables

- **Comment faire communiquer les VLAN 10 et 20 ?** Avec un routeur qui a une patte dans
  chacun, souvent par des sous-interfaces sur un seul trunk : c'est
  [[eth-routage-inter-vlan]].
- **Que devient la MTU avec l'étiquette ?** La charge utile reste de 1500 octets ; la
  trame grandit de quatre octets, et c'est le matériel qui doit les accepter.
  [[cou-mtu-mss]] traite la MTU en général.
- **Qu'est-ce que le QinQ ?** Une seconde étiquette, définie par 802.1ad, qui permet à un
  opérateur de transporter les VLAN d'un client dans son propre VLAN. Le pont Linux sait
  traiter les deux formats.

## Sources

- #link https://docs.kernel.org/networking/bridge.html#vlan — Ethernet Bridging, section VLAN : domaines de diffusion isolés, étiquetage 802.1Q et 802.1ad, filtrage des VLAN désactivé par défaut et fondé sur la MAC et l'étiquette.
- #link https://wiki.wireshark.org/VLAN — Wireshark, « Packet Format » et « VLAN Tag » : EtherType 0x8100, étiquette de quatre octets avec 3 bits de priorité, 1 bit CFI et 12 bits d'identifiant.
- #link https://man7.org/linux/man-pages/man8/bridge.8.html — bridge(8), `bridge vlan add` : les mots `vid`, `pvid` (VLAN des trames reçues sans étiquette) et `untagged` (étiquette retirée en sortie).
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8), options du type bridge : `vlan_filtering`.
- #link https://www.iana.org/assignments/ieee-802-numbers/ieee-802-numbers.xhtml#ieee-802-numbers-1 — Registre IANA des EtherTypes : 8100, étiquette VLAN client (C-Tag).
