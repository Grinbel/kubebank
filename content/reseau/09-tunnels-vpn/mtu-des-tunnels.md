---
id: vpn-mtu
titre: "Pourquoi un tunnel casse-t-il les gros paquets, et comment régler la MTU ?"
niveau: 3
tags: [mtu, mss, wireguard, pmtud]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est la panne de tunnel la plus fréquente et la plus mal comprise : le ping et SSH
passent, mais une page web reste blanche ou un `git clone` se fige. Le jury veut le calcul
du surcoût, le mécanisme qui devrait sauver la situation et la raison pour laquelle il
échoue. La réponse qui inquiète propose de « baisser la MTU partout » sans savoir de
combien ni pourquoi.

## Réponse en 30 secondes

Chaque paquet tunnelé reçoit des en-têtes en plus : 60 octets pour WireGuard sur IPv4,
80 sur IPv6. Sur un lien à 1500, le paquet intérieur ne peut donc dépasser 1440 ou 1420
octets, et WireGuard prend 1420 par défaut pour couvrir le pire cas. Un paquet trop gros
avec le bit DF reçoit un ICMP « fragmentation nécessaire » qui annonce la bonne taille :
c'est la découverte de la MTU du chemin. Quand un pare-feu bloque cet ICMP, la connexion
TCP se fige au premier gros segment. La parade est double : une MTU juste sur l'interface
du tunnel, et le MSS clamping, qui réécrit la taille de segment annoncée dans les SYN TCP
qui traversent le routeur.

## Comprendre

Deux routeurs de test, `ch09-r1` et `ch09-r2`, sont reliés par un lien à 1500 octets et
par un tunnel WireGuard dont l'interface `wg0` a la MTU par défaut, 1420. L'hôte 10.9.1.10
envoie des pings avec l'option qui interdit la fragmentation, en augmentant la taille. À
1392 octets de données, soit un paquet IP de 1420 octets, la réponse revient. À 1393, le
routeur répond `Frag needed and DF set (mtu = 1420)`. Le paquet de 1420 octets devient sur
le transit un datagramme de 1480 octets : 1420 plus 20 d'IP, 8 d'UDP et 32 de WireGuard,
soit 16 d'en-tête et 16 de tag d'authentification.

```diagram
type: sequence
caption: La découverte de la MTU du chemin. Si l'ICMP de l'étape 2 est filtré, l'émetteur ne l'apprend jamais et retransmet en vain.
actors: [hôte 10.9.1.10, ch09-r1, ch09-r2]
steps:
  - hôte 10.9.1.10 -> ch09-r1: paquet de 1421 octets, DF
  - ch09-r1 --> hôte 10.9.1.10: ICMP frag needed, mtu 1420
  - note hôte 10.9.1.10: retient 1420 pour cette destination
  - hôte 10.9.1.10 -> ch09-r1: paquet de 1420 octets, DF
  - ch09-r1 => ch09-r2: UDP chiffré, 1480 octets sur le fil
```

Le surcoût se calcule pour chaque type de tunnel, et il explique les MTU que le noyau
choisit seul : 1480 pour IPIP, 1476 pour GRE, 1450 pour VXLAN, 1420 pour WireGuard. Pour
WireGuard, 1500 moins 60 donnerait 1440 sur IPv4, mais le même tunnel peut passer par IPv6,
où l'en-tête IP fait 40 octets et le surcoût 80. Le script `wg-quick` retire d'ailleurs
80 à la MTU de l'interface de sortie, ce qui donne 1420 sur un lien à 1500.

Le mécanisme qui devrait suffire est la découverte de la MTU du chemin, PMTUD. TCP envoie
ses segments avec le bit DF, Don't Fragment. Un routeur qui ne peut pas les faire passer
les jette et renvoie un ICMP « fragmentation nécessaire » avec la MTU acceptable. L'émetteur
la mémorise pour cette destination : le deuxième ping trop gros échoue d'ailleurs en local,
avec `local error: message too long, mtu=1420`, sans même sortir de la machine. La panne
apparaît quand un pare-feu jette tout l'ICMP : l'émetteur n'apprend rien, retransmet le
même segment, et la connexion se fige après une poignée de main réussie, parce que les
SYN et les petits paquets passent.

Que se passe-t-il si on règle `wg0` à 1500 par erreur ? Le test du laboratoire répond. Le
ping de 1500 octets avec DF passe, parce que DF porte sur le paquet intérieur : le paquet
extérieur, 1500 plus 60 soit 1560 octets, n'a pas DF et le noyau le fragmente en deux
morceaux de 1500 et 80 octets. Cela marche mais coûte cher, et un seul morceau perdu fait perdre le
paquet entier.

La parade robuste est le MSS clamping. Le MSS, Maximum Segment Size, est la plus grande
charge TCP qu'un côté accepte de recevoir ; chacun l'annonce dans son SYN. Le routeur qui
envoie vers le tunnel réécrit cette option avec une valeur tirée de la MTU de la route : la
règle `tcp option maxseg size set rt mtu` fait passer le MSS de 1460 à 1380, soit 1420
moins 40 octets d'en-têtes IP et TCP. Les deux extrémités n'émettent alors jamais de
segment trop gros, même si l'ICMP est filtré. Le clamping ne protège que TCP : l'UDP, comme
le DNS avec EDNS ou QUIC, dépend toujours d'une MTU juste.

## Vérifie-le toi-même

Prédis la plus grande taille de données qui passe dans `wg0` à 1420 : 20 octets d'IP et 8
d'ICMP sont à retirer. Envoie un ping juste au-dessus.

```bash
sudo ip netns exec ch09-a ping -c1 -M do -s 1393 10.9.2.10
```

- `ip netns exec ch09-a` : exécute depuis l'hôte de test 10.9.1.10.
- `-c1` : une seule requête.
- `-M do` : pose le bit DF et interdit toute fragmentation, même locale.
- `-s 1393` : 1393 octets de données ICMP, donc un paquet IP de 1421 octets.

```console
PING 10.9.2.10 (10.9.2.10) 1393(1421) bytes of data.
From 10.9.1.1 icmp_seq=1 Frag needed and DF set (mtu = 1420)
```

Avec `-s 1392`, la réponse revient : `1400 bytes from 10.9.2.10`. Capture le transit
pendant ce ping de 1420 octets pour voir le paquet extérieur.

```bash
sudo ip netns exec ch09-r1 tcpdump -n -i wan -c1 -v udp
```

- `ip netns exec ch09-r1` : exécute dans le netns `ch09-r1`.
- `-n` : sans résolution de noms.
- `-i wan` : l'interface de transit, qui porte le trafic chiffré.
- `-c1` : un seul paquet.
- `-v` : affiche la longueur totale et les drapeaux de l'en-tête IP.
- `udp` : ne garde que l'UDP.

```console
03:40:07.616891 IP (tos 0x0, ttl 64, id 54125, offset 0, flags [none], proto UDP (17), length 1480)
    192.0.2.1.51820 > 192.0.2.2.51820: UDP, length 1452
```

Pose maintenant le clamping sur `ch09-r1`, dans une table à toi, et regarde le SYN d'une
connexion HTTP arriver chez le serveur 10.9.2.10.

```bash
sudo ip netns exec ch09-r1 nft -f - <<'EOF'
table inet clamp {
  chain mss {
    type filter hook forward priority mangle; policy accept;
    oifname "wg0" tcp flags syn tcp option maxseg size set rt mtu
  }
}
EOF
```

- `ip netns exec ch09-r1` : exécute dans le routeur de test.
- `nft -f -` : lit le jeu de règles sur l'entrée standard, ici le texte entre les deux `EOF`.

Dans la règle, `hook forward` vise les paquets traversés par le routeur, `oifname "wg0"`
ceux qui partent dans le tunnel, et `set rt mtu` remplace le MSS par la valeur déduite de
la MTU de la route. Capture côté serveur avant et après la règle.

```bash
sudo ip netns exec ch09-r2 tcpdump -n -i lan -c1 'tcp[tcpflags] & tcp-syn != 0 and tcp[tcpflags] & tcp-ack == 0'
```

- `ip netns exec ch09-r2` : exécute dans le routeur d'en face.
- `-n` : sans résolution de noms.
- `-i lan` : l'interface du LAN du serveur.
- `-c1` : un seul paquet.
- `'tcp[tcpflags] & …'` : ne garde que les SYN sans ACK, le premier paquet d'une connexion.

```console
03:40:37.408443 IP 10.9.1.10.39286 > 10.9.2.10.8080: Flags [S], seq 2114424258, win 64240, options [mss 1460,sackOK,TS val 3179409329 ecr 0,nop,wscale 7], length 0
[…]
03:40:51.485958 IP 10.9.1.10.53038 > 10.9.2.10.8080: Flags [S], seq 2450373492, win 64240, options [mss 1380,sackOK,TS val 4158596690 ecr 0,nop,wscale 7], length 0
```

Le premier SYN, sans la règle, annonce 1460 ; le second, avec la règle, 1380.

## Idée reçue

« Fixer la MTU à 1500 évite la fragmentation. » Sur `wg0`, une MTU de 1500 force au
contraire la fragmentation de chaque gros datagramme extérieur, que le laboratoire montre
en deux morceaux. La MTU d'un tunnel doit être celle du chemin moins le surcoût.

## Relances probables

**Pourquoi le ping passe-t-il et pas HTTPS ?** Le ping par défaut fait 84 octets ; la
poignée de main TLS envoie vite des segments pleins, ceux qui dépassent la MTU du tunnel.

**Que fait un VPN géré dans le cloud ?** AWS Site-to-Site VPN annonce une MTU maximale de
1446 octets et un MSS de 1406, et recommande de régler les deux sur l'équipement client,
voir [[vpn-routage-dynamique-tunnels]].

**Et pour VXLAN ?** Le surcoût est de 50 octets, d'où la MTU de 1450, ou des liens
physiques réglés au-dessus de 1500, voir [[vpn-vxlan]].

## Ce qui distingue une réponse senior

Un senior chiffre le surcoût de chaque couche empilée, par exemple VXLAN dans un tunnel
IPsec, et sait que la MTU minimale de tout le chemin compte. Il pose le clamping sur les
routeurs de bordure plutôt que sur chaque hôte, et il ne bloque jamais l'ICMP de type 3
code 4, celui de la découverte de MTU.

## Sources

- #link https://www.wireguard.com/papers/wireguard.pdf — Livre blanc WireGuard, section 5.4.6 : 16 octets d'en-tête et 16 octets de tag autour du paquet chiffré, bourrage plafonné par la MTU.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/wg-quick/linux.bash — wg-quick, fonction `set_mtu_up` : la MTU de l'interface vaut celle de la route vers l'endpoint moins 80.
- #link https://www.rfc-editor.org/rfc/rfc1191.html — RFC 1191, Path MTU Discovery : bit DF et message ICMP « fragmentation needed » qui porte la MTU du saut suivant.
- #link https://www.rfc-editor.org/rfc/rfc4459.html#section-3.2 — RFC 4459, MTU and Fragmentation Issues with In-the-Network Tunneling, section 3.2 : signaler la MTU réduite aux sources, et ses échecs quand l'ICMP est filtré.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8), section « Extension header statement » : `tcp flags syn tcp option maxseg size set rt mtu` règle le MSS d'après la MTU de la route.
- #link https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html — AWS Site-to-Site VPN quotas, section « Maximum transmission unit (MTU) » : MTU 1446 et MSS 1406.
