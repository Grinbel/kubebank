---
id: cou-ou-vit-chaque-couche
titre: "Où vit chaque couche dans Linux ?"
niveau: 2
tags: [linux, noyau, socket, outils]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut vérifier que le modèle en couches correspond pour toi à des morceaux réels
du système : un pilote, du code noyau, un appel système, un programme. La réponse qui
inquiète laisse entendre que l'application fabrique elle-même ses paquets, ou ne sait pas
quel outil interroge quelle couche.

## Réponse en 30 secondes

Sous Linux, les couches basses vivent dans la carte réseau et son pilote : le signal, les
trames, les compteurs d'erreurs, que `ip -s link` et `ethtool` montrent. IP et TCP vivent
dans le noyau : routage, pare-feu, retransmissions, file d'attente des connexions, que
`ip route` et `ss` interrogent. La frontière avec l'application est le socket, un point
d'accès que le programme ouvre par un appel système. Au-dessus, la couche application est
du code ordinaire en espace utilisateur, comme `curl` ou un serveur web, que tu observes
avec ses propres journaux ou avec `curl -v`. Un programme ordinaire n'écrit pas d'en-tête TCP
ou IP : il écrit des octets dans un socket.

## Comprendre

Le cas concret est la requête `curl http://10.2.0.10/` lancée depuis `sb-a1` vers le serveur
web de `sb-b1`. `curl` ne fabrique aucun paquet. Il demande au noyau un socket TCP, lui
demande de se connecter à 10.2.0.10 port 80, puis y écrit le texte `GET / HTTP/1.1`. Tout
le reste, la poignée de main, les en-têtes TCP et IP, le choix de la route et la trame
Ethernet, est fait par le noyau et par le pilote de la carte.

```diagram
type: blocks
caption: Chaque couche correspond à un morceau de Linux, et chaque morceau a son outil d'observation.
nodes:
  - {id: l7, label: application, sub: "curl, serveur web, TLS", at: [1, 1], style: accent}
  - {id: s, label: socket, sub: "socket(), connect(), send()", at: [1, 2]}
  - {id: l4, label: "transport TCP, UDP", sub: "pile du noyau", at: [1, 3]}
  - {id: l3, label: "internet IP", sub: "routage, netfilter", at: [1, 4]}
  - {id: l2, label: "lien, physique", sub: "pilote et carte réseau", at: [1, 5]}
  - {id: o7, label: "curl -v", sub: "requête et réponse HTTP", at: [3, 1]}
  - {id: o4, label: ss, sub: "sockets, états, files", at: [3, 3]}
  - {id: o3, label: "ip route, nft", sub: "routes, règles", at: [3, 4]}
  - {id: o2, label: "ip -s link, ethtool", sub: "compteurs, pilote", at: [3, 5]}
groups:
  - {label: espace utilisateur, from: [1, 1], to: [1, 1]}
  - {label: noyau, from: [1, 3], to: [1, 5]}
edges:
  - o7 -- l7
  - o4 -- l4
  - o3 -- l3
  - o2 -- l2
```

Tout en bas, la carte réseau transforme des signaux en trames, et son pilote, un module du
noyau, les remet à la pile réseau. Dans le labo, les cartes sont des paires veth,
c'est-à-dire deux interfaces virtuelles reliées comme les deux bouts d'un câble, et
`ethtool -i` affiche le pilote `veth`. Sur un serveur physique, tu y lirais `ixgbe` ou
`mlx5_core`. Les compteurs de `ip -s link` (octets, paquets, erreurs, paquets perdus) sont
tenus à ce niveau : une carte qui compte des erreurs signale un problème de câble ou de
pilote avant toute question de route.

Le noyau porte ensuite IP et TCP. La page de manuel ip(7) le dit en une ligne : c'est
l'implémentation Linux du protocole IPv4. Le noyau décide de la route, applique le
pare-feu netfilter, découpe les données en segments, gère les accusés de réception et les
retransmissions, et range les connexions entrantes en file d'attente. `ip route get`
interroge la décision de routage pour une destination, et `ss` lit l'état des sockets
TCP et UDP, avec leurs files d'attente.

La frontière est le socket. La page socket(7) décrit cette interface utilisateur de
la couche socket de Linux : le programme appelle `socket`,
`connect`, `send` et `recv`, et ne voit que des octets. C'est pourquoi un programme
ordinaire ne peut pas choisir son TTL sans le demander au noyau par une option de socket,
et pourquoi `tcpdump`, qui veut voir les trames entières, doit ouvrir un socket spécial de
type paquet, réservé à root.

Au-dessus, la couche application est du code en espace utilisateur. HTTP, TLS et DNS y
vivent, dans `curl`, dans un serveur web ou dans une bibliothèque. `curl -v` affiche ce que
cette couche envoie et reçoit, ce que ni `ss` ni `ip` ne peuvent montrer. Le trajet précis
d'un paquet entrant dans le noyau, du pilote au socket, est détaillé dans
[[cou-chemin-paquet-noyau]].

## Vérifie-le toi-même

Démarre un serveur web dans `sb-b1`, dans un premier terminal.

```bash
mkdir -p /tmp/sb-www && echo bonjour > /tmp/sb-www/index.html
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-b1` : lance la commande dans l'espace de noms réseau `sb-b1`.
- `-m http.server` : le serveur web livré avec Python, sur le port `80`.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier.

Interroge ensuite chaque couche avec son outil, en descendant. Prédis pour chacune ce que
la sortie peut t'apprendre et ce qu'elle ne peut pas te dire.

```bash
sudo ip netns exec sb-a1 curl -sv -o /dev/null http://10.2.0.10/
```

- `-sv` : regroupe `-s`, qui retire la barre de progression, et `-v`, qui affiche les
  étapes de connexion et les en-têtes HTTP.
- `-o /dev/null` : jette le corps de la réponse.

```console
*   Trying 10.2.0.10:80...
* Connected to 10.2.0.10 (10.2.0.10) port 80
> GET / HTTP/1.1
> Host: 10.2.0.10
> User-Agent: curl/8.5.0
> Accept: */*
>
* HTTP 1.0, assume close after body
< HTTP/1.0 200 OK
< Server: SimpleHTTP/0.6 Python/3.12.3
[…]
```

```bash
sudo ip netns exec sb-b1 ss -ltnp
```

- `-l` : n'affiche que les sockets à l'écoute.
- `-t` : seulement TCP.
- `-n` : adresses et ports en chiffres.
- `-p` : affiche le processus propriétaire du socket.
- `-ltnp` : les quatre options regroupées.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      5          10.2.0.10:80        0.0.0.0:*    users:(("python3",pid=2623148,fd=3))
```

```bash
sudo ip netns exec sb-a1 ip route get 10.2.0.10
```

- `route get 10.2.0.10` : demande au noyau quelle route il prendrait pour cette adresse.

```console
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0
    cache
```

```bash
sudo ip netns exec sb-a1 ip -s link show eth0
```

- `-s` : ajoute les compteurs de l'interface.

```console
1198: eth0@if1197: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 66:09:af:87:b5:d2 brd ff:ff:ff:ff:ff:ff link-netns ch01-swa
    RX:  bytes packets errors dropped  missed   mcast
        619498     145      0       0       0       0
    TX:  bytes packets errors dropped carrier collsns
         12920     118      0       0       0       0
```

```bash
sudo ip netns exec sb-a1 ethtool -i eth0
```

- `-i` : affiche le pilote de l'interface et sa version.

```console
driver: veth
version: 1.0
firmware-version:
[…]
```

Chaque outil répond à une seule question. `curl -v` voit HTTP mais pas la route ; `ss`
voit que `python3` écoute sur 10.2.0.10:80, mais rien du contenu ; `ip route get` voit le prochain saut 10.1.0.1 ;
`ip -s link` et `ethtool` voient la carte, ses compteurs à zéro erreur et son pilote. Ces
relevés viennent d'une copie conforme du labo, d'où `ch01-swa` à la place de `sb-swa`.
Arrête le serveur avec Ctrl+C.

## Idée reçue

« Mon application envoie des paquets TCP. » L'application écrit un flux d'octets dans un
socket, et c'est le noyau qui décide de leur découpage en segments, de leur taille et du
moment de l'envoi. Deux appels `send` peuvent partir dans un seul segment, et un seul
appel peut en produire des dizaines.

## Relances probables

- **Pourquoi tcpdump a-t-il besoin de root ?** Parce qu'il ouvre un socket de type paquet,
  qui reçoit les trames entières de toutes les connexions. La page packet(7) réserve ce
  type de socket aux processus qui ont la capacité `CAP_NET_RAW`.
- **Où vit TLS ?** En espace utilisateur, dans une bibliothèque comme OpenSSL liée au
  programme. Linux sait aussi décharger le chiffrement dans le noyau avec kTLS, mais la
  poignée de main reste dans l'application.
- **Où regardes-tu en premier quand une machine ne répond plus du tout ?** En bas : l'état
  `UP` et `LOWER_UP` de l'interface et ses compteurs d'erreurs dans `ip -s link`. Si le
  lien est mort, aucune commande des couches du dessus ne t'apprendra quoi que ce soit.

## Sources

- #link https://man7.org/linux/man-pages/man7/ip.7.html — ip(7) : l'implémentation Linux du protocole IPv4, et les options de socket comme `IP_TTL`.
- #link https://man7.org/linux/man-pages/man7/socket.7.html — socket(7) : l'interface utilisateur de la couche socket de Linux, et les options de socket réglées par `setsockopt`.
- #link https://man7.org/linux/man-pages/man7/packet.7.html — packet(7) : les sockets de type paquet, qui reçoivent les trames au niveau du pilote, et la capacité `CAP_NET_RAW` exigée pour les ouvrir.
- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : les options `-l`, `-t`, `-n` et `-p`.
- #link https://man7.org/linux/man-pages/man8/ethtool.8.html — ethtool(8) : l'option `-i`, qui affiche le pilote associé à l'interface.
- #link https://docs.kernel.org/networking/tls.html — Kernel TLS : le socket passe au chiffrement dans le noyau une fois la poignée de main terminée par l'application.
