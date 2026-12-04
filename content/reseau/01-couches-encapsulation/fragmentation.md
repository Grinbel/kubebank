---
id: cou-fragmentation
titre: "Quand un paquet est-il fragmenté, et pourquoi faut-il l'éviter ?"
niveau: 3
tags: [fragmentation, mtu, icmp, ipv6]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend le mécanisme complet : un paquet plus gros que la MTU du lien suivant est
soit découpé par le routeur, soit rejeté avec un message ICMP si le bit DF est levé. Il
veut aussi entendre pourquoi on évite la fragmentation et ce qui change en IPv6. Le
candidat qui pense que la fragmentation est « transparente et sans coût » n'a jamais
dépanné un tunnel.

## Réponse en 30 secondes

Quand un routeur doit transmettre un paquet IPv4 plus gros que la MTU du lien de sortie,
il regarde le bit DF, « ne pas fragmenter ». Si DF est à zéro, il découpe le paquet en
fragments qui portent la même identification et un décalage, et seul le destinataire les
recolle. Si DF est levé, il jette le paquet et renvoie à la source un ICMP type 3 code 4,
« fragmentation needed », avec la MTU du lien. Linux lève DF par défaut pour apprendre la
MTU du chemin. On évite la fragmentation parce qu'un fragment perdu fait perdre tout le
paquet, que les pare-feu voient mal les fragments sans ports, et qu'IPv6 interdit aux
routeurs de fragmenter.

## Comprendre

Le cas concret est un lien de transit dont on baisse la MTU. Entre `sb-r1` et `sb-r2`, on
règle `to-r2` et `to-r1` à 1 400 octets, puis `sb-a1` envoie un ping de 1 500 octets vers
`sb-b1`. Avec DF levé, le ping échoue et `sb-r1` répond `Frag needed and DF set (mtu =
1400)`. Le second essai échoue avant même de partir, sur `sb-a1` : le noyau a retenu la
MTU 1 400 pour cette destination. Avec DF à zéro, le ping passe, et une capture sur le
lien de transit montre deux fragments de 1 396 et 124 octets.

```diagram
type: sequence
caption: Le routeur dont le lien de sortie est trop petit découpe le paquet si DF est à zéro, et le refuse avec un ICMP s'il est levé.
actors: [sb-a1, sb-r1, sb-r2, sb-b1]
steps:
  - "sb-a1 -> sb-r1: ping 1 500 o, DF levé"
  - "sb-r1 --> sb-a1: ICMP 3/4, mtu = 1400"
  - "note sb-a1: retient pmtu 1400 pour 10.2.0.10"
  - "== DF à zéro =="
  - "sb-a1 -> sb-r1: ping 1 500 o, DF à zéro"
  - "sb-r1 => sb-r2: fragment 1 : 1 396 o, décalage 0"
  - "sb-r1 => sb-r2: fragment 2 : 124 o, décalage 1376"
  - "sb-r2 -> sb-b1: les deux fragments"
  - "sb-b1 -> sb-b1: réassemble le paquet"
```

La découpe obéit à quelques règles. Chaque fragment reçoit une copie de l'en-tête IP, avec
la même identification, ici 35028, et un décalage qui dit où placer ses données dans le
paquet d'origine. Le drapeau MF, « more fragments », est levé sur tous les fragments sauf
le dernier, ce que `tcpdump` affiche par `flags [+]`. Les données d'un fragment sont un
multiple de 8 octets : sur un lien de 1 400 octets, le premier porte 1 376 octets de
données après ses 20 octets d'en-tête, et le second les 104 restants. Seul le premier
fragment porte l'en-tête ICMP ou TCP ; les suivants n'ont ni type ni port, d'où le
`ip-proto-1` de la capture.

Pourquoi l'éviter ? D'abord, le réassemblage se fait chez le destinataire, qui doit garder
les fragments en mémoire jusqu'à avoir le paquet complet ; un seul fragment perdu oblige à
réémettre tout le paquet. Ensuite, un pare-feu ou un répartiteur qui décide selon les
ports ne peut pas classer les fragments suivants, puisqu'ils n'ont pas de port. Enfin, les
routeurs n'ont jamais à fragmenter un paquet marqué DF, ce qui est le cas de presque tout
le trafic TCP de Linux : c'est la source qui adapte sa taille, grâce au message ICMP. Ce
mécanisme s'appelle la découverte du MTU de chemin, PMTUD, et il casse quand l'ICMP est
filtré, ce que décrit [[cou-pmtud-trou-noir]].

IPv6 pousse cette logique au bout. La RFC 8200, à la section 4.5, réserve la fragmentation aux nœuds source :
un routeur IPv6 ne découpe jamais, il jette le paquet trop gros et renvoie un ICMPv6
« Packet Too Big ». IPv6 garantit en échange une MTU d'au moins 1 280 octets sur chaque
lien. Filtrer cet ICMPv6 casse donc IPv6 encore plus sûrement qu'IPv4.

## Vérifie-le toi-même

Baisse la MTU du lien de transit, des deux côtés. Ces deux commandes modifient ton labo ;
la fin de la section le remet en état.

```bash
sudo ip netns exec sb-r1 ip link set to-r2 mtu 1400
sudo ip netns exec sb-r2 ip link set to-r1 mtu 1400
```

- `ip netns exec sb-r1` : lance la commande dans l'espace de noms réseau du routeur.
- `link set to-r2 mtu 1400` : règle à 1 400 octets la MTU de l'interface `to-r2`.

Envoie un ping de 1 500 octets avec DF levé. Prédis qui répond.

```bash
sudo ip netns exec sb-a1 ping -c1 -M do -s 1472 10.2.0.10
```

- `-c1` : un seul paquet.
- `-M do` : lève le bit DF et interdit toute fragmentation.
- `-s 1472` : 1 472 octets de données ICMP, soit un paquet de 1 500 octets avec les 8
  octets d'en-tête ICMP et les 20 d'IP.

```console
PING 10.2.0.10 (10.2.0.10) 1472(1500) bytes of data.
From 10.1.0.1 icmp_seq=1 Frag needed and DF set (mtu = 1400)

--- 10.2.0.10 ping statistics ---
1 packets transmitted, 0 received, +1 errors, 100% packet loss, time 0ms
```

Relance la même commande : elle échoue cette fois sur `sb-a1`, avec `ping: local error:
message too long, mtu=1400`. Le noyau a gardé la MTU apprise, que `ip route get` affiche.

```bash
sudo ip netns exec sb-a1 ip route get 10.2.0.10
```

- `route get 10.2.0.10` : affiche la route choisie et son cache, dont la MTU apprise.

```console
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0
    cache expires 598sec mtu 1400
```

Vide ce cache, lance une capture sur le lien de transit dans un autre terminal, puis
envoie le même ping avec DF à zéro.

```bash
sudo ip netns exec sb-a1 ip route flush cache
```

- `route flush cache` : oublie les MTU apprises, pour que `sb-a1` émette de nouveau
  1 500 octets.

```bash
sudo ip netns exec sb-r1 tcpdump -i to-r2 -nn -v -c 2 icmp
```

- `-i to-r2` : capture sur le lien de transit, côté `sb-r1`.
- `-nn` : n'affiche ni noms d'hôtes ni noms de services.
- `-v` : détaille l'en-tête IP, dont l'identification, le décalage et les drapeaux.
- `-c 2` : s'arrête après deux paquets.
- `icmp` : ne garde que le protocole ICMP.

```bash
sudo ip netns exec sb-a1 ping -c1 -M dont -s 1472 10.2.0.10
```

- `-M dont` : laisse DF à zéro, donc autorise la fragmentation en route.

```console
IP (tos 0x0, ttl 63, id 35028, offset 0, flags [+], proto ICMP (1), length 1396)
    10.1.0.10 > 10.2.0.10: ICMP echo request, id 13737, seq 1, length 1376
IP (tos 0x0, ttl 63, id 35028, offset 1376, flags [none], proto ICMP (1), length 124)
    10.1.0.10 > 10.2.0.10: ip-proto-1
```

Une capture simultanée sur `eth0` de `sb-a1` montre un seul paquet de 1 500 octets, `flags
[none]` : c'est bien `sb-r1` qui a découpé. Le ping répond `1480 bytes from 10.2.0.10`,
car `sb-b1` a recollé les fragments. Remets enfin la MTU d'origine.

```bash
sudo ip netns exec sb-r1 ip link set to-r2 mtu 1500
sudo ip netns exec sb-r2 ip link set to-r1 mtu 1500
```

- `mtu 1500` : rend au lien sa MTU Ethernet habituelle.

## Idée reçue

« Le routeur fragmente toujours, donc une MTU trop petite ralentit mais ne casse rien. »
Le trafic TCP de Linux part avec DF levé, et IPv6 interdit la fragmentation en route. Dans
ces deux cas, un routeur n'a pas le droit de découper : il jette le paquet et compte sur
l'ICMP pour prévenir la source. Si l'ICMP n'arrive pas, le paquet disparaît en silence.

## Relances probables

- **Pourquoi `ping -s 1472` et pas 1500 ?** Parce que `-s` fixe les données ICMP. Il faut
  ajouter 8 octets d'en-tête ICMP et 20 d'en-tête IP pour obtenir la taille du paquet,
  1 500 octets.
- **Que contient le message ICMP « fragmentation needed » ?** Le type 3, le code 4, la MTU
  du lien suivant depuis la RFC 1191, et le début du paquet refusé, qui permet à la source
  de savoir de quelle connexion il s'agit.
- **Que fait UDP face à une MTU trop petite ?** UDP n'a pas de MSS : c'est l'application ou
  le noyau qui doit limiter la taille des datagrammes, sinon ils sont fragmentés ou
  rejetés. Voir [[cou-mtu-mss]] pour le cas de TCP.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc791.html#section-2.3 — RFC 791, section 2.3 « Function Description » : la fragmentation, l'identification commune, le décalage en unités de 8 octets et les drapeaux DF et MF.
- #link https://www.rfc-editor.org/rfc/rfc792.html — RFC 792, message Destination Unreachable : le code 4 « fragmentation needed and DF set ».
- #link https://www.rfc-editor.org/rfc/rfc1191.html#section-4 — RFC 1191, section 4 « Router specification » : le routeur place la MTU du lien suivant dans le message ICMP.
- #link https://www.rfc-editor.org/rfc/rfc8200.html#section-4.5 — RFC 8200, section 4.5 « Fragment Header » : en IPv6, la fragmentation n'est faite que par les nœuds source, jamais par les routeurs.
- #link https://www.rfc-editor.org/rfc/rfc8200.html#section-5 — RFC 8200, section 5 « Packet Size Issues » : la MTU minimale de 1 280 octets et le message Packet Too Big renvoyé par un nœud intermédiaire.
- #link https://man7.org/linux/man-pages/man8/ping.8.html — ping(8) : les options `-M do`, `-M dont`, `-s` et `-c`.
