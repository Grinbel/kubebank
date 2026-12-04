---
id: eth-arp
titre: "Comment un hôte trouve-t-il l'adresse MAC de sa passerelle ?"
niveau: 1
tags: [arp, cache, ethernet]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre le mécanisme ARP en entier : la question diffusée, la réponse
directe, le cache et son vieillissement. Il écoute surtout si tu sais lire `ip neigh` et
dire ce que signifient REACHABLE et STALE. La réponse qui l'inquiète s'arrête à « il
envoie une requête ARP ».

## Réponse en 30 secondes

Avant d'émettre une trame vers sa passerelle, l'hôte a besoin de l'adresse MAC qui
correspond à son adresse IP. Il regarde d'abord son cache de voisins. S'il n'y trouve
rien, il diffuse une requête ARP à ff:ff:ff:ff:ff:ff : « qui a 10.1.0.1 ? Réponds à
10.1.0.10 ». Toutes les machines du LAN la reçoivent, et seule celle qui porte l'adresse
répond, directement à l'émetteur. L'hôte range la réponse dans son cache à l'état
REACHABLE. Sans confirmation pendant une trentaine de secondes, l'entrée passe à STALE :
elle sert encore, mais le noyau la revérifie au prochain usage par une requête adressée
directement, sans diffusion.

## Comprendre

Le cas : `ch03-a1` (10.1.0.10) pinge sa passerelle `ch03-r1` (10.1.0.1) avec un cache
vide. ARP (Address Resolution Protocol) est le protocole qui traduit une adresse IP en
adresse MAC sur un réseau Ethernet ; sans lui, l'hôte saurait à quelle IP parler mais pas
quelle trame construire. La capture sur le commutateur montre l'ordre exact des messages.

```diagram
type: sequence
caption: La première trame du ping attend la réponse ARP. La requête est diffusée, la réponse revient directement, et le routeur apprend a1 au passage.
actors: [ch03-a1, commutateur, ch03-a2, ch03-r1]
steps:
  - note ch03-a1: cache vide pour 10.1.0.1
  - ch03-a1 -> commutateur: qui a 10.1.0.1 ? vers ff:ff:ff:ff:ff:ff
  - commutateur -> ch03-a2: inondation
  - commutateur -> ch03-r1: inondation
  - note ch03-r1: retient 10.1.0.10 = MAC de a1
  - ch03-r1 => ch03-a1: 10.1.0.1 est à 52:98:2a:62:b4:11
  - ch03-a1 -> ch03-r1: ICMP echo request
  - ch03-r1 --> ch03-a1: ICMP echo reply
```

Trois détails de cet échange se demandent en entretien. D'abord, la requête est une
diffusion, donc `ch03-a2` la reçoit aussi : sa capture ne montre que cette trame, et ni
la réponse ni le ping, parce que le commutateur a appris où se trouvait `ch03-a1` et ne
les a envoyés que sur son port. Ensuite, la réponse est en unicast, adressée à la MAC de
l'émetteur, que la requête contenait. Enfin, le routeur n'a pas eu besoin de demander à
son tour la MAC de `ch03-a1` pour répondre au ping : la RFC 826 prévoit que le
destinataire d'une requête enregistre l'adresse de l'émetteur, puisqu'il va
vraisemblablement lui répondre.

Le cache, que Linux appelle la table des voisins, a des états. REACHABLE signifie que la
correspondance a été confirmée récemment, par une réponse ARP ou par un signe de vie d'un
protocole supérieur, comme un accusé de réception TCP. Cette confiance dure une valeur
tirée au hasard entre la moitié et une fois et demie de `base_reachable_time`, 30 secondes
par défaut. L'entrée passe ensuite à STALE : elle reste utilisable, parce que la MAC d'une
machine change rarement, mais elle est suspecte. Au premier paquet envoyé, elle passe à
DELAY ; si rien ne la confirme dans les 5 secondes de `delay_first_probe_time`, le noyau
envoie une requête ARP en unicast à l'ancienne MAC, l'état PROBE, puis revient à
REACHABLE dès la réponse. Une entrée qui ne répond plus finit à FAILED.

La capture faite après une minute le montre : l'entrée était STALE, le ping l'a fait
passer à DELAY, puis des requêtes adressées directement, sans ff:ff:ff:ff:ff:ff, l'ont
ramenée à REACHABLE. Le routeur, dont l'entrée pour `ch03-a1` avait aussi vieilli, a
revérifié la sienne de la même façon. Cette revérification en unicast épargne au LAN une
diffusion par machine et par minute. La chaîne « ARP et commutation » de ce domaine
reprend l'échange étape par étape.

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

Lance deux captures dans deux terminaux, l'une sur le pont, l'autre chez `ch03-a2`, puis
pinge la passerelle. Prédis ce que verra `ch03-a2`.

```bash
sudo ip netns exec ch03-sw tcpdump -i br0 -nn -e arp or icmp
```

- `-i br0` : écoute sur le pont ; `-nn` : sans traduction en noms.
- `-e` : affiche les MAC ; `arp or icmp` : ne garde que l'ARP et le ping.

```bash
sudo ip netns exec ch03-a2 tcpdump -i eth0 -nn -e arp or icmp
```

- `-i eth0` : écoute sur l'interface de `ch03-a2`.

```bash
sudo ip netns exec ch03-a1 ping -c2 10.1.0.1
sudo ip netns exec ch03-a1 ip neigh show
```

- `ping -c2` : deux requêtes d'écho.
- `ip neigh show` : le cache des voisins, avec l'état de chaque entrée.

Sur le pont :

```console
03:45:18.518659 6a:f5:6b:7d:32:f0 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.1 tell 10.1.0.10, length 28
03:45:18.518696 52:98:2a:62:b4:11 > 6a:f5:6b:7d:32:f0, ethertype ARP (0x0806), length 42: Reply 10.1.0.1 is-at 52:98:2a:62:b4:11, length 28
03:45:18.518707 6a:f5:6b:7d:32:f0 > 52:98:2a:62:b4:11, ethertype IPv4 (0x0800), length 98: 10.1.0.10 > 10.1.0.1: ICMP echo request, id 26351, seq 1, length 64
03:45:18.518718 52:98:2a:62:b4:11 > 6a:f5:6b:7d:32:f0, ethertype IPv4 (0x0800), length 98: 10.1.0.1 > 10.1.0.10: ICMP echo reply, id 26351, seq 1, length 64
[…]
```

Chez `ch03-a2`, une seule trame, la diffusion :

```console
03:45:18.518681 6a:f5:6b:7d:32:f0 > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.1 tell 10.1.0.10, length 28
```

Et le cache de `ch03-a1` :

```console
10.1.0.1 dev eth0 lladdr 52:98:2a:62:b4:11 REACHABLE
```

Attends une minute, relis le cache, pinge une fois, puis relis-le tout de suite et six
secondes plus tard, avec la capture du pont toujours ouverte.

```bash
sudo ip netns exec ch03-a1 ip neigh show
sudo ip netns exec ch03-a1 ping -c1 10.1.0.1
sudo ip netns exec ch03-a1 ip neigh show
sleep 6
sudo ip netns exec ch03-a1 ip neigh show
```

- `ping -c1` : une seule requête d'écho.
- `sleep 6` : attend six secondes, un peu plus que les 5 secondes de `delay_first_probe_time`.

```console
10.1.0.1 dev eth0 lladdr 52:98:2a:62:b4:11 STALE
10.1.0.1 dev eth0 lladdr 52:98:2a:62:b4:11 DELAY
10.1.0.1 dev eth0 lladdr 52:98:2a:62:b4:11 REACHABLE
```

La capture du pont montre la revérification, sans aucune diffusion :

```console
03:46:29.923576 52:98:2a:62:b4:11 > 6a:f5:6b:7d:32:f0, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.10 tell 10.1.0.1, length 28
03:46:29.923593 6a:f5:6b:7d:32:f0 > 52:98:2a:62:b4:11, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.1 tell 10.1.0.10, length 28
03:46:29.923623 6a:f5:6b:7d:32:f0 > 52:98:2a:62:b4:11, ethertype ARP (0x0806), length 42: Reply 10.1.0.10 is-at 6a:f5:6b:7d:32:f0, length 28
03:46:29.923628 52:98:2a:62:b4:11 > 6a:f5:6b:7d:32:f0, ethertype ARP (0x0806), length 42: Reply 10.1.0.1 is-at 52:98:2a:62:b4:11, length 28
```

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Une entrée STALE est périmée, l'hôte refait une diffusion ARP avant d'émettre. » Une
entrée STALE sert telle quelle : le paquet part immédiatement vers l'ancienne MAC, et la
vérification se fait ensuite, en unicast. La capture ci-dessus ne contient aucune trame
vers ff:ff:ff:ff:ff:ff après la première minute.

## Relances probables

- **Pour quelle adresse un hôte fait-il de l'ARP quand il joint un serveur distant ?**
  Pour sa passerelle, jamais pour le serveur, comme le montre [[eth-arp-hors-reseau]].
- **Comment vider ou corriger une entrée ?** `ip neigh flush dev eth0` vide le cache de
  l'interface, et `ip neigh replace` pose une entrée à la main. Une machine qui change de
  MAC sans prévenir est le cas de [[eth-gratuitous-arp]].
- **Et en IPv6 ?** ARP n'existe pas en IPv6. La découverte des voisins, NDP, utilise des
  messages ICMPv6 envoyés à une adresse multicast, avec les mêmes états de cache.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc826.html — RFC 826, « Packet Reception » : le destinataire d'une requête enregistre l'adresse de l'émetteur (Merge_flag), puis répond directement à l'émetteur.
- #link https://man7.org/linux/man-pages/man7/arp.7.html — arp(7) : `base_reachable_time_ms` (30 000 ms, validité tirée entre la moitié et une fois et demie), `delay_first_probe_time` (5 s), `mcast_solicit` (3 essais).
- #link https://man7.org/linux/man-pages/man8/ip-neighbour.8.html — ip-neighbour(8) : les états `reachable`, `stale`, `delay`, `probe`, `failed` et les commandes `show`, `flush`, `replace`.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : les options `-e`, `-nn` et `-i`.
