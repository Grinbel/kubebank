---
id: adr-agregation
titre: "Qu'est-ce qu'agréger des routes, et quand est-ce que ça casse ?"
niveau: 2
tags: [ipv4, agregation, routage, cidr]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais résumer plusieurs préfixes en un seul, et surtout que tu
connais le risque : un agrégat couvre aussi des adresses qui n'existent pas. Il attend la
boucle de routage qui en découle et la route de rejet qui l'empêche. Celui qui dit
seulement « ça réduit la table de routage » s'arrête au premier étage.

## Réponse en 30 secondes

Agréger, c'est annoncer un préfixe court qui contient plusieurs préfixes longs, par exemple
10.1.0.0/16 au lieu de 10.1.0.0/24 et 10.1.5.0/24. La table des voisins rétrécit, et une
panne interne ne se propage pas. Le piège est que l'agrégat couvre aussi 10.1.7.0, qui
n'existe pas. Si le routeur qui annonce l'agrégat a lui-même une route par défaut vers son
voisin, un paquet pour 10.1.7.1 rebondit entre eux jusqu'à épuiser son TTL. La RFC 4632
impose donc d'installer l'agrégat sur une route de rejet, blackhole ou unreachable : les
préfixes plus longs, qui existent, l'emportent, et le reste est jeté au bord.

## Comprendre

Prends un routeur de site, `adr-r`, qui dessert deux réseaux, 10.1.0.0/24 et 10.1.5.0/24.
Il annonce à son voisin amont, `adr-up`, un seul préfixe, 10.1.0.0/16, ce qui est un
agrégat, aussi appelé supernet ou route résumée. Le voisin n'a qu'une ligne pour tout le
site, et si demain le site ajoute 10.1.9.0/24, rien ne change chez lui. C'est l'intérêt de
CIDR à l'échelle d'Internet : sans agrégation, chaque réseau d'entreprise serait une ligne
de la table de chaque routeur du monde.

L'agrégation repose sur la règle du préfixe le plus long, le longest prefix match. Un
routeur qui connaît 10.1.0.0/16 et 10.1.5.0/24 envoie 10.1.5.20 selon le /24, parce qu'il
est plus spécifique. Le /16 ne sert qu'aux adresses que rien de plus précis ne couvre.

```diagram
type: blocks
caption: L'agrégat 10.1.0.0/16 attire aussi 10.1.7.1, qui n'existe pas. Sans route de rejet, adr-r le renvoie par défaut vers adr-up, qui le lui rend, jusqu'à TTL 0.
nodes:
  - {id: h1, label: adr-h1, sub: "10.1.0.10 : ping 10.1.7.1", at: [1, 1], style: ext}
  - {id: r, label: adr-r, sub: "2 × /24, défaut via adr-up", at: [2, 1], style: accent}
  - {id: up, label: adr-up, sub: "10.1.0.0/16 via adr-r", at: [3, 1]}
  - {id: far, label: adr-far, sub: "10.1.5.20/24", at: [2, 2]}
edges:
  - h1 -> r
  - r <-> up: "10.1.7.1 : aller, retour, ×63"
  - r -> far: "10.1.5.20 : /24"
```

Le schéma montre ce qui casse. Un paquet pour 10.1.7.1 arrive sur `adr-up`, qui le donne à
`adr-r` selon le /16. `adr-r` ne connaît pas 10.1.7.0/24, donc sa meilleure route est la
route par défaut, qui pointe vers `adr-up`. Le paquet repart vers l'amont, revient, et
chaque passage retire 1 au TTL, le Time To Live, un compteur que chaque routeur décrémente
et qui fait jeter le paquet à zéro. Le labo capture le même paquet traversant 63 fois le
lien entre les deux routeurs, avant que `adr-up` envoie un ICMP « time exceeded ». Pendant
ce temps, le lien porte soixante fois le trafic utile, ce qui peut saturer une liaison
réelle sous une rafale.

La RFC 4632 traite exactement ce cas dans sa section 5.1. Un routeur qui génère un agrégat
doit jeter les paquets qui correspondent à l'agrégat sans correspondre à aucun préfixe plus
spécifique. Sous Linux, on pose pour cela une route de type `blackhole`, qui jette en
silence, ou `unreachable`, qui jette et renvoie un ICMP « destination injoignable ». Les
deux /24 réels restent joignables, puisqu'ils sont plus longs que le /16, et 10.1.7.1 est
rejeté dès `adr-r`.

L'agrégation casse d'une seconde façon, plus discrète : un agrégat trop large qui recouvre
le préfixe d'un autre. Si un site annonce 10.0.0.0/8 parce qu'il utilise quelques /24 de
10.1.0.0, il attire aussi le trafic de 10.2.0.0/24 partout où le vrai propriétaire n'annonce
pas une route plus spécifique. Le trafic disparaît dans la route de rejet du mauvais site,
et la panne apparaît chez un tiers.

## Vérifie-le toi-même

Monte quatre namespaces : un hôte `adr-h1`, le routeur de site `adr-r`, un serveur
`adr-far` et le routeur amont `adr-up`.

```bash
sudo bash -c '
for n in h1 r far up; do ip netns add adr-$n; done
ip link add eth0 netns adr-h1 type veth peer name eth0 netns adr-r
ip link add eth1 netns adr-r type veth peer name eth0 netns adr-far
ip link add eth2 netns adr-r type veth peer name eth0 netns adr-up
for p in h1:eth0 r:eth0 r:eth1 r:eth2 far:eth0 up:eth0; do ip -n adr-${p%:*} link set ${p#*:} up; done
ip netns exec adr-r sysctl -qw net.ipv4.ip_forward=1
ip netns exec adr-up sysctl -qw net.ipv4.ip_forward=1
ip -n adr-h1 addr add 10.1.0.10/24 dev eth0
ip -n adr-h1 route add default via 10.1.0.1
ip -n adr-r addr add 10.1.0.1/24 dev eth0
ip -n adr-r addr add 10.1.5.1/24 dev eth1
ip -n adr-r addr add 10.0.99.1/30 dev eth2
ip -n adr-r route add default via 10.0.99.2
ip -n adr-far addr add 10.1.5.20/24 dev eth0
ip -n adr-far route add default via 10.1.5.1
ip -n adr-up addr add 10.0.99.2/30 dev eth0
ip -n adr-up route add 10.1.0.0/16 via 10.0.99.1'
```

- `bash -c '…'` : lance tout le bloc dans un seul shell root.
- `ip netns add` : crée un namespace réseau par rôle.
- `type veth peer name eth0` : une paire veth, un câble virtuel entre deux namespaces.
- `${p%:*}` et `${p#*:}` : découpent `r:eth1` en namespace `r` et interface `eth1`.
- `-n adr-r` : exécute la commande `ip` dans ce namespace.
- `sysctl -qw net.ipv4.ip_forward=1` : `-w` écrit, `-q` se tait ; le namespace relaie les paquets.
- `route add 10.1.0.0/16 via 10.0.99.1` : l'agrégat que `adr-r` aurait annoncé à l'amont.

Lis les deux tables, puis prédis le sort d'un ping vers 10.1.5.20 et vers 10.1.7.1.

```bash
sudo ip -n adr-r route
sudo ip -n adr-up route
sudo ip netns exec adr-h1 ping -c1 -W1 10.1.5.20
sudo ip netns exec adr-h1 ping -c1 -W1 10.1.7.1
```

- `route` : affiche la table de routage du namespace.
- `-c1` : un seul paquet.
- `-W1` : attend la réponse une seconde au plus.

```console
default via 10.0.99.2 dev eth2 
10.0.99.0/30 dev eth2 proto kernel scope link src 10.0.99.1 
10.1.0.0/24 dev eth0 proto kernel scope link src 10.1.0.1 
10.1.5.0/24 dev eth1 proto kernel scope link src 10.1.5.1 
10.0.99.0/30 dev eth0 proto kernel scope link src 10.0.99.2 
10.1.0.0/16 via 10.0.99.1 dev eth0 
PING 10.1.5.20 (10.1.5.20) 56(84) bytes of data.
64 bytes from 10.1.5.20: icmp_seq=1 ttl=63 time=0.058 ms

--- 10.1.5.20 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
rtt min/avg/max/mdev = 0.058/0.058/0.058/0.000 ms
PING 10.1.7.1 (10.1.7.1) 56(84) bytes of data.
From 10.0.99.2 icmp_seq=1 Time to live exceeded

--- 10.1.7.1 ping statistics ---
1 packets transmitted, 0 received, +1 errors, 100% packet loss, time 0ms
```

C'est le routeur amont, 10.0.99.2, qui signale la mort du paquet par TTL. Pour voir la
boucle, capture le lien entre les deux routeurs dans un second terminal et relance le ping.

```bash
sudo timeout 3 ip netns exec adr-r tcpdump -nn -v -l -i eth2 icmp
```

- `timeout 3` : arrête la capture après trois secondes.
- `-nn` : affiche adresses et ports en chiffres.
- `-v` : affiche les champs de l'en-tête IP, dont le TTL.
- `-l` : écrit chaque ligne dès qu'elle arrive.
- `-i eth2` : écoute le lien vers `adr-up` ; `icmp` filtre les paquets ICMP.

```console
03:50:21.323848 IP (tos 0x0, ttl 63, id 7242, offset 0, flags [DF], proto ICMP (1), length 84)
    10.1.0.10 > 10.1.7.1: ICMP echo request, id 43415, seq 1, length 64
03:50:21.323854 IP (tos 0x0, ttl 62, id 7242, offset 0, flags [DF], proto ICMP (1), length 84)
    10.1.0.10 > 10.1.7.1: ICMP echo request, id 43415, seq 1, length 64
03:50:21.323856 IP (tos 0x0, ttl 61, id 7242, offset 0, flags [DF], proto ICMP (1), length 84)
    10.1.0.10 > 10.1.7.1: ICMP echo request, id 43415, seq 1, length 64
[…]
03:50:21.323916 IP (tos 0x0, ttl 1, id 7242, offset 0, flags [DF], proto ICMP (1), length 84)
    10.1.0.10 > 10.1.7.1: ICMP echo request, id 43415, seq 1, length 64
03:50:21.323923 IP (tos 0xc0, ttl 64, id 55769, offset 0, flags [none], proto ICMP (1), length 112)
    10.0.99.2 > 10.1.0.10: ICMP time exceeded in-transit, length 92
[…]
64 packets captured
```

Le même identifiant, `id 7242`, passe avec un TTL de 63, 62, 61 et ainsi de suite jusqu'à 1 :
c'est un seul paquet qui fait des allers-retours. Pose maintenant la route de rejet sur
`adr-r` et recommence.

```bash
sudo ip -n adr-r route add unreachable 10.1.0.0/16
sudo ip -n adr-r route
sudo ip -n adr-r route get 10.1.7.1
sudo ip -n adr-r route get 10.1.5.20
sudo ip netns exec adr-h1 ping -c1 -W1 10.1.7.1
```

- `route add unreachable 10.1.0.0/16` : une route qui rejette tout le /16 avec un ICMP
  « injoignable » ; `blackhole` jetterait sans rien répondre.
- `route get` : affiche la route que le noyau choisit pour l'adresse donnée.

```console
default via 10.0.99.2 dev eth2 
10.0.99.0/30 dev eth2 proto kernel scope link src 10.0.99.1 
10.1.0.0/24 dev eth0 proto kernel scope link src 10.1.0.1 
unreachable 10.1.0.0/16 
10.1.5.0/24 dev eth1 proto kernel scope link src 10.1.5.1 
RTNETLINK answers: No route to host
10.1.5.20 dev eth1 src 10.1.5.1 uid 0 
    cache 
PING 10.1.7.1 (10.1.7.1) 56(84) bytes of data.
From 10.1.0.1 icmp_seq=1 Destination Host Unreachable

--- 10.1.7.1 ping statistics ---
1 packets transmitted, 0 received, +1 errors, 100% packet loss, time 0ms
```

10.1.5.20 suit toujours son /24, plus long que le /16. 10.1.7.1 est rejeté immédiatement
par `adr-r`, qui répond lui-même, sans un seul aller-retour vers l'amont. Nettoie.

```bash
sudo bash -c 'for n in h1 r far up; do ip netns del adr-$n; done'
```

- `ip netns del` : supprime le namespace et ses interfaces.

## Idée reçue

« Une route par défaut couvre tout, donc l'agrégat n'a pas besoin de route de rejet. »
C'est précisément la route par défaut qui crée la boucle : elle renvoie vers l'amont les
adresses de l'agrégat que le site ne connaît pas. La route de rejet n'est pas une option de
propreté, c'est la règle 2 de la section 5.1 de la RFC 4632.

## Relances probables

- **Blackhole ou unreachable ?** `blackhole` jette en silence, ce qui ne donne aucun
  indice à l'émetteur, mais ne fabrique aucun paquet. `unreachable` renvoie un ICMP, plus
  lisible en dépannage, dans la limite du débit ICMP du noyau.
- **Comment trouves-tu l'agrégat de plusieurs préfixes ?** On garde les bits de tête
  communs à tous. 10.20.0.0/23, 10.20.2.0/24 et 10.20.3.0/26 partagent 22 bits, donc
  10.20.0.0/22, le bloc découpé dans [[adr-vlsm]].
- **Comment le longest prefix match choisit-il côté hôte ?** De la même façon, entre la
  route connectée et la route par défaut, ce que montre [[adr-meme-reseau]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-5.1 — RFC 4632, section 5.1 « Rules for Route Advertisement » : la transmission au préfixe le plus long, et la règle 2 qui impose de jeter au bord ce qui correspond à l'agrégat sans route plus spécifique, pour empêcher les boucles.
- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-4.1 — RFC 4632, section 4.1 « Aggregation Efficiency and Limitations » : ce que l'agrégation économise et ses limites.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : les types de route `unreachable` et `blackhole`, et la commande `ip route get`.
- #link https://www.rfc-editor.org/rfc/rfc791.html#section-3.1 — RFC 791, section 3.1 « Internet Header Format » : le champ Time to Live, décrémenté par chaque module qui traite le paquet, qui fait détruire le paquet à zéro.
