---
id: dep-ss-ip
titre: "Quelles sont les cinq commandes iproute2 à connaître pour un diagnostic ?"
niveau: 2
tags: [depannage, iproute2, ss]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as les bons réflexes sur une machine Linux inconnue, et si tu
sais lire ce que chaque commande affiche. Il attend iproute2 plutôt que `ifconfig`,
`netstat` ou `route`, souvent absents des images récentes. La réponse qui inquiète énumère des
commandes sans dire quelle question chacune tranche.

## Réponse en 30 secondes

J'en garde cinq, une par question. `ip -br a` me dit quelles interfaces sont montées et
quelles adresses elles portent. `ip route get` me dit quelle route le noyau choisira
vraiment pour une destination donnée, avec l'interface et l'adresse source. `ip neigh` me
montre si la passerelle ou le voisin a répondu à ARP. `ss -tlnp` me dit quels processus
écoutent sur quels ports et adresses. Enfin `ip -s link` me donne les compteurs d'erreurs et
de paquets jetés par interface. Ces cinq commandes couvrent les couches 2 à 4 de la machine,
dans l'ordre où je les remonte.

## Comprendre

Sur `sb-a1`, la commande `ip -br a` tient en une ligne utile : `eth0` est `UP` et porte
`10.1.0.10/24`. L'option `-br`, pour brief, retire tout le détail et laisse l'état et les
adresses. Une interface `DOWN`, une adresse absente ou un masque faux se voient ici en deux
secondes, et c'est la première couche à écarter.

```diagram
type: blocks
caption: Je remonte de l'interface jusqu'au processus ; ip -s link compte ce que la carte a jeté.
nodes:
  - {id: addr, label: "ip -br a", sub: "montée ? adressée ?", at: [1, 1]}
  - {id: neigh, label: "ip neigh", sub: "couche 2 : voisin", at: [2, 1]}
  - {id: route, label: "ip route get", sub: "couche 3 : route, source", at: [3, 1], style: accent}
  - {id: ss, label: "ss -tlnp", sub: "couche 4 : qui écoute", at: [4, 1]}
  - {id: stats, label: "ip -s link", sub: "erreurs, dropped", at: [1, 2], style: muted}
edges:
  - addr -> neigh
  - neigh -> route
  - route -> ss
  - addr -- stats: compteurs
```

`ip route get 10.2.0.10` ne lit pas la table : il pose la question au noyau, qui applique le
plus long préfixe, les règles de routage et le choix de l'adresse source. La réponse
`via 10.1.0.1 dev eth0 src 10.1.0.10` est donc exactement ce que fera le prochain paquet.
Sur un routeur, `from` et `iif` simulent un paquet arrivé par une interface :
`ip route get 10.2.0.10 from 10.1.0.10 iif lana` sur `sb-r1` montre le saut suivant
`10.0.12.2`. C'est l'outil qui tranche une question de routage asymétrique ou de règle de
politique, sans attendre de trafic.

`ip neigh` affiche la table des voisins, que remplit ARP, Address Resolution Protocol, le
protocole qui trouve l'adresse MAC d'une adresse IP du même réseau. L'état `REACHABLE`
indique une réponse récente. `INCOMPLETE` signale une requête ARP restée sans réponse :
après un ping vers `10.1.0.99`, absente du LAN, l'entrée reste bloquée dans cet état. Une
passerelle en `INCOMPLETE` ou `FAILED` explique à elle seule que plus rien ne sorte du
sous-réseau.

`ss` remplace `netstat`. Avec `-t` pour TCP, `-l` pour les sockets en écoute, `-n` pour ne
rien traduire et `-p` pour le processus, il montre `python3` sur `10.2.0.10:80`. L'adresse
locale compte autant que le port : un service lié à `127.0.0.1` n'est joignable que depuis
la machine elle-même, et c'est une cause classique de « ça marche en local ». La colonne
`Send-Q` d'une socket en écoute donne la taille maximale de sa file de connexions, 5 pour
le petit serveur Python, 4096 pour `openssl`.

`ip -s link` ajoute les compteurs par interface : octets, paquets, `errors`, `dropped`,
`missed`. Des `dropped` qui montent en réception désignent la carte ou sa file, pas
l'application. Pour descendre plus bas, dans les raisons de rejet du noyau, voir
[[dep-drops-noyau]].

## Vérifie-le toi-même

Lance les cinq commandes dans l'ordre. Le serveur web sur `sb-b1` doit tourner pour que
`ss` montre une écoute.

```bash
sudo ip netns exec sb-a1 ip -br a
```

- `ip netns exec sb-a1` : lance la commande dans le netns `sb-a1`.
- `-br` : sortie brève, une ligne par interface ; `a` abrège `address`.

```console
lo               UNKNOWN        127.0.0.1/8 ::1/128 
gre0@NONE        DOWN           
gretap0@NONE     DOWN           
erspan0@NONE     DOWN           
tunl0@NONE       DOWN           
eth0@if1215      UP             10.1.0.10/24 fe80::d48b:fbff:fe82:ad60/64 
```

Les interfaces `gre0` ou `tunl0` n'apparaissent que si les modules de tunnel sont chargés
sur l'hôte : elles sont créées dans chaque netns, éteintes.

```bash
sudo ip netns exec sb-a1 ip route get 10.2.0.10
sudo ip netns exec sb-r1 ip route get 10.2.0.10 from 10.1.0.10 iif lana
```

- `route get` : demande la route choisie pour cette destination.
- `from 10.1.0.10` : adresse source du paquet simulé.
- `iif lana` : interface d'entrée du paquet simulé, ici le côté LAN A de `sb-r1`.

```console
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0 
    cache 
10.2.0.10 from 10.1.0.10 via 10.0.12.2 dev to-r2 
    cache iif lana 
```

```bash
sudo ip netns exec sb-a1 ping -c1 -W1 10.1.0.99
sudo ip netns exec sb-a1 ip neigh
```

- `-c1` : une seule requête ; `-W1` : une seconde d'attente au plus.
- `neigh` : affiche la table des voisins.

```console
10.1.0.99 dev eth0 INCOMPLETE 
10.1.0.1 dev eth0 lladdr 3a:49:43:3a:21:bf REACHABLE 
```

```bash
sudo ip netns exec sb-b1 ss -tlnp
```

- `-tlnp` : les quatre options qui suivent, regroupées.
- `-t` : sockets TCP ; `-l` : seulement celles en écoute.
- `-n` : adresses et ports en chiffres ; `-p` : processus propriétaire.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess                              
LISTEN 0      5          10.2.0.10:80        0.0.0.0:*    users:(("python3",pid=2625073,fd=3))
LISTEN 0      4096       10.2.0.10:443       0.0.0.0:*    users:(("openssl",pid=2625077,fd=3))
```

```bash
sudo ip netns exec sb-b1 ip -s link show eth0
```

- `-s` : ajoute les statistiques ; `show eth0` : seulement cette interface.

```console
1222: eth0@if1221: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 02:00:00:00:12:03 brd ff:ff:ff:ff:ff:ff […]
    RX:   bytes packets errors dropped  missed   mcast           
    78780834201 1810314      0       0       0       0 
    TX:   bytes packets errors dropped carrier collsns           
      106141989 1605720      0       0       0       0 
```

Tes adresses MAC, numéros d'interface et compteurs seront différents.

## Idée reçue

« `ip route` suffit pour savoir par où part un paquet. » La table principale n'est qu'une
partie de la décision : des règles de politique, `ip rule`, peuvent envoyer un paquet vers
une autre table selon sa source ou une marque. `ip route get` applique tout et donne la
vraie réponse.

## Relances probables

- **Pourquoi `ss` plutôt que `netstat` ?** `ss` fait partie d'iproute2, installé partout, alors que
  `netstat` vient du paquet net-tools, souvent absent des images minimales. `ss` affiche
  aussi l'état interne de TCP avec `ss -ti` : fenêtre de congestion, RTT, retransmissions.
- **Une socket écoute sur `0.0.0.0:80` mais le client n'arrive pas : que regardes-tu ?** Le
  pare-feu de la machine, puis le chemin. L'écoute sur toutes les adresses écarte la cause
  de liaison, et il reste à prouver que le SYN arrive, voir [[dep-tcpdump]].
- **Que signifie `@if1215` ?** L'interface est une moitié de paire veth, et son autre
  moitié a l'index 1215 dans un autre netns.

## Sources

- #link https://man7.org/linux/man-pages/man8/ip-address.8.html — ip-address(8) : affichage des adresses ; l'option `-br` est décrite dans ip(8).
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `ip route get` avec `from` et `iif` simule le routage d'un paquet entrant.
- #link https://man7.org/linux/man-pages/man8/ip-neighbour.8.html — ip-neighbour(8) : la table des voisins et les états `REACHABLE`, `STALE`, `INCOMPLETE`, `FAILED`.
- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : options `-t`, `-l`, `-n`, `-p`.
- #link https://man7.org/linux/man-pages/man8/ip-link.8.html — ip-link(8) : `ip -s link` affiche les statistiques de l'interface.
