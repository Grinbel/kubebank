---
id: iso-net-namespace
titre: "Que contient le namespace réseau d'un conteneur, et que lui manque-t-il au départ ?"
niveau: 3
tags: [namespaces, reseau, netns, ip-netns]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que contient un namespace réseau et ce qu'il ne contient
pas au départ. Il attend la liste : interfaces, routes, sockets, ports, règles de pare-feu,
réglages `net.*`, et le fait qu'un namespace neuf est muet tant qu'on ne lui a pas donné
d'interface. Penser qu'un conteneur « partage la carte réseau » de l'hôte par défaut, au
niveau du noyau, est la réponse qui inquiète.

## Réponse en 30 secondes

Un namespace réseau est une copie complète et vide de la pile réseau du noyau : ses
propres interfaces, ses tables de routage, ses sockets et ses ports, ses règles netfilter,
son `/proc/net` et ses réglages `net.*`. À sa création, il ne contient qu'une interface
`lo`, éteinte, et aucune route. Un processus qui y vit ne voit donc ni la carte de l'hôte
ni ses ports en écoute, et ne joint rien. Pour le relier, le runtime crée une paire veth,
un câble virtuel dont un bout reste dans l'hôte et l'autre passe dans le namespace, puis
pose une adresse et une route. `lsns -t net` liste les namespaces réseau, `ip netns` ne
montre que ceux qu'on a nommés.

## Comprendre

Dans la VM de labo, l'hôte a deux interfaces, `lo` et `enp1s0`. Un `unshare --net` lancé à
côté ne voit qu'une interface `lo`, à l'état `DOWN`, et `ip route` n'affiche rien. Après
`ip link set lo up`, l'adresse 127.0.0.1 apparaît, mais un ping vers une adresse
extérieure échoue aussitôt avec `Network is unreachable`, et `ss -tln` ne montre aucun port
en écoute, alors que l'hôte en a plusieurs.

```diagram
type: blocks
caption: Un namespace réseau neuf n'a qu'une boucle locale éteinte et aucune route ; tant qu'aucune paire veth n'est créée, rien ne le relie à l'hôte.
nodes:
  - {id: nic, label: enp1s0, sub: "carte de la VM", at: [1, 1]}
  - {id: hlo, label: "lo, routes, ports", sub: "table main de l'hôte", at: [1, 2]}
  - {id: veth, label: paire veth, sub: "absente au départ", at: [2, 1], style: muted}
  - {id: nlo, label: lo, sub: "DOWN, sans adresse", at: [3, 1], style: accent}
  - {id: rien, label: aucune route, sub: "Network is unreachable", at: [3, 2]}
groups:
  - {label: "namespace réseau de l'hôte", from: [1, 1], to: [1, 2]}
  - {label: "namespace neuf", from: [3, 1], to: [3, 2]}
edges:
  - nic --> veth: pont, NAT
  - veth --> nlo: à créer
```

La page network_namespaces(7) dresse l'inventaire de ce qui est propre à chaque namespace :
périphériques réseau, piles IPv4 et IPv6, tables de routage, règles de pare-feu, le
répertoire `/proc/net`, `/sys/class/net`, une partie de `/proc/sys/net`, les numéros de
port et les sockets UNIX abstraites. C'est pour cela que deux conteneurs peuvent écouter
tous deux sur le port 80 : chacun a sa propre table de sockets. Une carte physique ne vit
que dans un namespace à la fois, et revient dans le namespace initial quand le sien
disparaît. Les réglages `net.*` suivent la même logique : un conteneur peut activer le
routage IPv4 dans son namespace sans que celui de l'hôte change, parce que chaque pile a
sa propre copie de ces paramètres.

Les namespaces réseau servent aussi hors des conteneurs. Sur la même VM, `lsns -t net`
trouve un deuxième namespace réseau, celui de `polkitd`, que systemd isole parce que son
unité porte `PrivateNetwork=yes`. Ce namespace n'a pas de nom : `ip netns list` ne
l'affiche pas. `ip netns` ne connaît que les namespaces qu'il a nommés lui-même, en les
retenant par un montage lié dans `/run/netns/`. C'est pourquoi un namespace créé par
`ip netns add` survit sans aucun processus : `lsns` l'affiche avec zéro processus et son
chemin dans la colonne `NSFS`.

Le câblage, la paire veth, le pont et le NAT vers l'extérieur sont le sujet de
[[cld-namespaces-linux]], dans le domaine Réseau. Côté Linux, retiens qu'un conteneur sans
réseau n'est pas un conteneur isolé « en plus » : c'est simplement un namespace réseau
auquel personne n'a donné d'interface.

## Vérifie-le toi-même

Liste les interfaces de l'hôte, puis prédis ce que verra un namespace réseau neuf.

```bash
ls /sys/class/net
```

- `/sys/class/net` : un répertoire par interface réseau du namespace courant.

```console
enp1s0
lo
```

```bash
sudo unshare --net sh -c "ip -br link; ip route; echo routes=\$?; ip link set lo up; ip -br addr; ping -c1 -W1 192.0.2.1 2>&1 | tail -1; ss -tln"
```

- `--net` : crée un namespace réseau.
- `-c` : `sh -c` exécute la chaîne qui suit comme une commande ; `ping -c` fixe le nombre de paquets.
- `ip -br link` : une ligne par interface, en format bref.
- `echo routes=\$?` : affiche le code de retour de `ip route`, qui réussit sans rien afficher.
- `ip link set lo up` : allume l'interface de boucle locale.
- `ping -c1 -W1` : un seul paquet, une seconde d'attente au plus.
- `ss -tln` : sockets TCP (`-t`) en écoute (`-l`), adresses en chiffres (`-n`).

```console
lo               DOWN           00:00:00:00:00:00 <LOOPBACK> 
routes=0
lo               UNKNOWN        127.0.0.1/8 ::1/128 
ping: connect: Network is unreachable
State Recv-Q Send-Q Local Address:Port Peer Address:Port
```

Cherche maintenant les namespaces réseau de la machine, puis crée un namespace nommé.

```bash
sudo ip netns add lr08-demo
sudo ip netns list
sudo lsns -t net
ls -l /run/netns/
sudo ip netns exec lr08-demo ip -br link
sudo ip netns delete lr08-demo
```

- `ip netns add` : crée un namespace réseau et le retient par un fichier dans `/run/netns/`.
- `lsns -t net` : liste les namespaces de type réseau, avec la colonne `NSFS` qui donne leur chemin quand ils sont montés.
- `ip netns exec lr08-demo` : exécute une commande dans ce namespace.
- `ip netns delete` : retire le montage, ce qui libère le namespace.

```console
lr08-demo
        NS TYPE NPROCS   PID USER       NETNSID NSFS                 COMMAND
4026531840 net     177     1 root    unassigned                      /sbin/init
4026532408 net       1   783 polkitd unassigned                      └─/usr/lib/polkit-1/polkitd --no-debug --log-level=notice
4026532464 net       0       root               /run/netns/lr08-demo 
total 0
-r--r--r-- 1 root root 0 Dec  4 08:47 lr08-demo
lo               DOWN           00:00:00:00:00:00 <LOOPBACK>
```

`ip netns list` ne cite que `lr08-demo`, alors que `lsns` montre aussi le namespace de
`polkitd`. Celui de `lr08-demo` n'a aucun processus : seul le fichier de `/run/netns` le
retient.

## Idée reçue

« `ip netns list` montre tous les namespaces réseau de la machine. » Il ne montre que ceux
qui ont un fichier dans `/run/netns`. Les namespaces des conteneurs et des services
systemd n'y sont pas, et seul `lsns -t net` les voit tous.

## Relances probables

- **Comment relier ce namespace au reste du réseau ?** Par une paire veth, un pont et du
  NAT ; voir [[cld-namespaces-linux]].
- **Comment lancer `tcpdump` dans le réseau d'un conteneur qui n'a pas l'outil ?** Avec
  `nsenter -t PID -n`, qui garde les binaires de l'hôte ; voir [[iso-nsenter]].
- **Les réglages `sysctl net.*` sont-ils propres au namespace ?** Une partie, oui :
  `net.ipv4.ip_forward` change dans un namespace sans toucher l'hôte, ce que montre
  [[iso-ce-qui-n-est-pas-isole]].

## Sources

- #link https://man7.org/linux/man-pages/man7/network_namespaces.7.html#DESCRIPTION — network_namespaces(7) : périphériques, piles IP, routes, pare-feu, `/proc/net`, `/sys/class/net`, une partie de `/proc/sys/net`, ports et sockets abstraites ; une carte physique dans un seul namespace à la fois, rendue au namespace initial quand le sien est libéré.
- #link https://man7.org/linux/man-pages/man8/ip-netns.8.html#DESCRIPTION — ip-netns(8) : un namespace nommé est un objet dans `/var/run/netns/NAME`, qui le garde vivant.
- #link https://man7.org/linux/man-pages/man8/lsns.8.html#OPTIONS — lsns(8), « OPTIONS » : `-t` pour filtrer par type.
- #link https://man7.org/linux/man-pages/man1/unshare.1.html#OPTIONS — unshare(1), `--net` : nouveau namespace réseau.
- #link https://www.freedesktop.org/software/systemd/man/257/systemd.exec.html#PrivateNetwork= — systemd.exec(5), version 257, `PrivateNetwork=` : namespace réseau neuf avec la seule interface `lo`.
