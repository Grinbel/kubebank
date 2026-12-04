---
id: eth-gratuitous-arp
titre: "À quoi sert un ARP gratuit, et quel lien avec la bascule d'une adresse virtuelle ?"
niveau: 2
tags: [arp, vrrp, haute-disponibilite, vip]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste si tu sais pourquoi une adresse IP qui change de machine reste injoignable
quelques dizaines de secondes, et ce qui corrige le problème. Il attend le lien entre le
cache ARP des voisins, l'annonce gratuite et les outils de haute disponibilité comme
keepalived. La réponse qui l'inquiète : « on déplace l'IP, et le trafic suit tout seul ».

## Réponse en 30 secondes

Un ARP gratuit est une annonce que personne n'a demandée : une machine diffuse une requête
ARP dont l'adresse IP émettrice et l'adresse IP cible sont la sienne, avec sa MAC. Tous
les voisins qui ont déjà cette IP dans leur cache mettent à jour la MAC associée. C'est
indispensable quand une adresse virtuelle, une VIP, passe d'un serveur à un autre lors
d'une bascule : sans annonce, les voisins continuent d'envoyer les trames à l'ancienne
MAC jusqu'à l'expiration de leur entrée, et le service reste muet. VRRP, le protocole
qu'implémente keepalived, impose donc au nouveau maître de diffuser un ARP gratuit. La
même annonce sert aussi à détecter un conflit d'adresse.

## Comprendre

Le cas : la VIP 10.1.0.100 est portée par `ch03-a2`. Le client `ch03-a1` la pinge, et son
cache associe 10.1.0.100 à la MAC de `ch03-a2`, 46:fc:e9:c1:f9:38. On simule une bascule :
la VIP est retirée de `ch03-a2` et posée sur `ch03-r1`, qui joue le serveur de secours.
Deux secondes plus tard, le ping échoue à 100 %, et le cache de `ch03-a1` affiche toujours
l'ancienne MAC, à l'état REACHABLE.

```diagram
type: sequence
caption: Sans annonce, a1 envoie à l'ancienne MAC, que a2 jette. L'ARP gratuit de r1 corrige le cache de a1 d'un seul coup.
actors: [ch03-a1, ch03-a2, ch03-r1]
steps:
  - "note ch03-a1: cache, 10.1.0.100 = MAC de a2"
  - "== bascule, la VIP passe sur r1 =="
  - ch03-a1 -> ch03-a2: ping 10.1.0.100
  - note ch03-a2: n'a plus l'adresse, jette
  - "ch03-r1 => ch03-a1: ARP gratuit, 10.1.0.100 = MAC de r1"
  - note ch03-a1: cache mis à jour, STALE
  - ch03-a1 -> ch03-r1: ping 10.1.0.100
  - ch03-r1 --> ch03-a1: réponse
```

Le client n'a aucune raison de redemander la MAC. Son entrée est REACHABLE, donc valide
pendant encore plusieurs secondes, puis STALE, et une entrée STALE sert telle quelle.
Elle ne sera revérifiée qu'en unicast, vers l'ancienne MAC, et seul l'échec de cette
vérification fera repartir une diffusion. La panne dure donc de quelques secondes à près
d'une minute, selon l'état du cache, pour chaque voisin. Pour une passerelle partagée par
des centaines de machines, c'est inacceptable.

L'ARP gratuit court-circuite cette attente. `arping -U` fait diffuser par `ch03-r1` une
requête « who-has 10.1.0.100 tell 10.1.0.100 » avec sa propre MAC en source. Tous les
voisins la reçoivent. Le noyau de `ch03-a1` voit une correspondance plus récente pour une
adresse qu'il connaît et remplace la MAC : son entrée pointe maintenant vers
8e:76:a7:ff:75:0e, à l'état STALE, et le ping suivant passe. La RFC 5227 appelle ce
message une « ARP Announcement » : une requête dont l'adresse émettrice et l'adresse
cible contiennent l'adresse annoncée.

Une nuance se demande souvent. Le réglage `arp_accept`, à 0 ici, interdit de créer une
entrée nouvelle à partir d'un ARP gratuit, mais la documentation du noyau précise qu'une
entrée existante est mise à jour quelle que soit sa valeur. C'est exactement le cas utile :
seuls les voisins qui parlaient déjà à la VIP ont besoin de la nouvelle MAC.

VRRP (Virtual Router Redundancy Protocol), dans sa version 3 décrite par la RFC 9568, fait
élire un maître parmi plusieurs routeurs pour une adresse virtuelle. Quand un routeur
devient maître, la RFC lui impose de diffuser un ARP gratuit pour chaque adresse IPv4
qu'il protège. keepalived, l'implémentation courante sous Linux, applique ce mécanisme.
L'autre usage est défensif : une machine qui démarre peut annoncer son adresse, et si une
autre machine répond ou annonce la même, le conflit se voit tout de suite.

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

Pose la VIP sur `ch03-a2`, note les MAC, et fais connaître la VIP au client.

```bash
sudo ip netns exec ch03-a2 ip addr add 10.1.0.100/24 dev eth0
sudo ip netns exec ch03-a2 ip -br link show eth0
sudo ip netns exec ch03-r1 ip -br link show eth0
sudo ip netns exec ch03-a1 ping -c1 -W1 10.1.0.100
sudo ip netns exec ch03-a1 ip neigh show 10.1.0.100
```

- `ip addr add 10.1.0.100/24` : ajoute la VIP comme seconde adresse de l'interface.
- `-br` : affichage bref ; `ping -c1 -W1` : une requête, une seconde d'attente au plus.
- `ip neigh show 10.1.0.100` : l'entrée du cache pour cette seule adresse.

```console
eth0@if8         UP             46:fc:e9:c1:f9:38 <BROADCAST,MULTICAST,UP,LOWER_UP>
eth0@if9         UP             8e:76:a7:ff:75:0e <BROADCAST,MULTICAST,UP,LOWER_UP>
1 packets transmitted, 1 received, 0% packet loss, time 0ms
10.1.0.100 dev eth0 lladdr 46:fc:e9:c1:f9:38 REACHABLE
```

Bascule la VIP sur `ch03-r1` sans annonce, attends deux secondes et pinge. Prédis le
résultat.

```bash
sudo ip netns exec ch03-a2 ip addr del 10.1.0.100/24 dev eth0
sudo ip netns exec ch03-r1 ip addr add 10.1.0.100/24 dev eth0
sleep 2
sudo ip netns exec ch03-a1 ping -c2 -W1 10.1.0.100
sudo ip netns exec ch03-a1 ip neigh show 10.1.0.100
```

- `ping -c2 -W1` : deux requêtes, une seconde d'attente au plus chacune.
- `addr del` puis `addr add` : la VIP quitte `ch03-a2` et arrive sur `ch03-r1`.
- `sleep 2` : laisse passer le délai minimal de verrouillage du cache, `locktime`, une seconde.

```console
2 packets transmitted, 0 received, 100% packet loss, time 1009ms
10.1.0.100 dev eth0 lladdr 46:fc:e9:c1:f9:38 REACHABLE
```

Le cache est faux et se croit valide. Ouvre une capture sur le pont, puis fais annoncer la
VIP par `ch03-r1`.

```bash
sudo ip netns exec ch03-sw tcpdump -i br0 -nn -e arp
```

- `-i br0` : écoute sur le pont ; `-nn` : sans noms ; `-e` : affiche les MAC ; `arp` : ne garde que l'ARP.

```bash
sudo ip netns exec ch03-r1 arping -U -c1 -I eth0 10.1.0.100
```

- `-U` : mode non sollicité, une annonce pour mettre à jour le cache des voisins, sans attendre de réponse.
- `-c1` : un seul envoi ; `-I eth0` : l'interface d'émission.

```console
ARPING 10.1.0.100 from 10.1.0.100 eth0
Sent 1 probes (1 broadcast(s))
Received 0 response(s)
```

```console
03:45:05.661253 8e:76:a7:ff:75:0e > ff:ff:ff:ff:ff:ff, ethertype ARP (0x0806), length 42: Request who-has 10.1.0.100 (ff:ff:ff:ff:ff:ff) tell 10.1.0.100, length 28
[…]
```

```bash
sudo ip netns exec ch03-a1 ip neigh show 10.1.0.100
sudo ip netns exec ch03-a1 ping -c1 -W1 10.1.0.100
sudo ip netns exec ch03-a1 sysctl net.ipv4.conf.eth0.arp_accept net.ipv4.neigh.eth0.locktime
```

- `sysctl` sans option : lit les valeurs ; `locktime` est en centièmes de seconde.

```console
10.1.0.100 dev eth0 lladdr 8e:76:a7:ff:75:0e STALE
1 packets transmitted, 1 received, 0% packet loss, time 0ms
net.ipv4.conf.eth0.arp_accept = 0
net.ipv4.neigh.eth0.locktime = 100
```

Supprime le LAN jetable.

```bash
for n in $(ip netns list | grep -o '^ch03-[a-z0-9]*'); do sudo ip netns del $n; done
```

- `ip netns list` : liste les namespaces ; `grep -o '^ch03-[a-z0-9]*'` ne garde que le nom des tiens.
- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

## Idée reçue

« Il suffit de déplacer l'adresse IP, les clients la retrouveront. » Les clients ne
cherchent rien tant que leur cache leur paraît bon : la sortie montre une entrée REACHABLE
vers une machine qui n'a plus l'adresse, et 100 % de pertes. C'est l'ARP gratuit, envoyé
par le nouveau porteur, qui déplace réellement le trafic.

## Relances probables

- **Que se passe-t-il si un commutateur ou un pare-feu bloque l'ARP gratuit ?** Les voisins
  gardent l'ancienne MAC jusqu'à l'échec de leur revérification, et la bascule prend des
  dizaines de secondes. C'est un classique des bascules lentes.
- **Pourquoi ne pas simplement déplacer aussi la MAC ?** VRRP le fait : il définit une MAC
  virtuelle partagée, et l'ARP gratuit sert alors surtout à rafraîchir la table des
  commutateurs. Le cas de deux machines qui émettent la même MAC est [[eth-mac-flapping]].
- **Et dans le cloud ?** Il n'y a pas de diffusion dans un VPC, donc pas d'ARP gratuit
  utile : la VIP se déplace par un appel d'API, comme l'explique [[eth-proxy-arp]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc5227.html#section-2.3 — RFC 5227, définitions : une « ARP Announcement » est une requête diffusée dont les adresses IP émettrice et cible contiennent l'adresse annoncée.
- #link https://www.rfc-editor.org/rfc/rfc9568.html#section-6.4.1 — RFC 9568 (VRRP version 3, qui rend obsolète la RFC 5798) : en devenant maître, le routeur diffuse un ARP gratuit pour chaque adresse IPv4 virtuelle.
- #link https://docs.kernel.org/networking/ip-sysctl.html — ip-sysctl, `arp_accept` : à 0, un ARP gratuit ne crée pas d'entrée, mais une entrée existante est mise à jour quelle que soit la valeur.
- #link https://man7.org/linux/man-pages/man7/arp.7.html — arp(7), `locktime` : durée minimale d'une entrée avant remplacement, une seconde par défaut.
- #link https://man7.org/linux/man-pages/man8/arping.8.html — arping(8) : `-U`, mode non sollicité pour mettre à jour le cache des voisins, et les options `-c` et `-I`.
