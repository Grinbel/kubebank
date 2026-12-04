---
id: vpn-gre-ipip
titre: "GRE et IPIP : comment ça marche, et pourquoi sans chiffrement ?"
niveau: 2
tags: [gre, ipip, tunnel, mtu]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu peux décrire un tunnel octet par octet : quels en-têtes sont
ajoutés, quel numéro de protocole les annonce, combien ils coûtent. Il vérifie aussi que tu
sais pourquoi ces tunnels existent encore alors qu'ils ne protègent rien. La réponse qui
inquiète confond GRE avec un VPN.

## Réponse en 30 secondes

IPIP colle un second en-tête IPv4 de 20 octets devant le paquet, avec le numéro de
protocole 4 ; il ne transporte que de l'IPv4. GRE, Generic Routing Encapsulation, ajoute
un en-tête IP avec le protocole 47 puis un petit en-tête GRE de 4 octets dont le champ
Protocol Type dit ce qui est transporté : IPv4, IPv6, ou même des trames Ethernet. Le
surcoût est donc de 20 octets pour IPIP et de 24 pour GRE, et la MTU du tunnel tombe à 1480
et 1476 sur un lien à 1500. Aucun des deux ne chiffre ni n'authentifie, parce qu'ils ont été
conçus pour router, pas pour protéger ; on les fait passer dans IPsec quand le chemin n'est
pas de confiance.

## Comprendre

Prends deux routeurs de test, `ch09-r1` et `ch09-r2`, reliés par un réseau de transit
192.0.2.0/24. Derrière chacun vit un LAN privé : 10.9.1.0/24 et 10.9.2.0/24. Le transit
ne connaît pas ces réseaux, donc le premier ping de l'hôte 10.9.1.10 vers 10.9.2.10
revient en `Destination Net Unreachable`. On crée alors une interface `gre1` sur chaque
routeur, avec pour extrémités les deux adresses de transit, et une route qui envoie le LAN
d'en face dans cette interface.

Un paquet routé vers `gre1` ne part pas tel quel. Le noyau le prend en entier, lui ajoute
devant un en-tête GRE de 4 octets, puis un nouvel en-tête IPv4 de 192.0.2.1 vers 192.0.2.2
dont le champ protocole vaut 47. La capture montre les deux couches : le paquet extérieur
fait 108 octets, le paquet intérieur 84, et la différence est exactement 20 plus 4. À
l'autre bout, `ch09-r2` reçoit un paquet pour lui-même, voit le protocole 47, retire les
deux en-têtes et route le ping d'origine vers son LAN.

```diagram
type: blocks
caption: Un même ping de 84 octets, emballé par GRE puis par IPIP. Le numéro de protocole de l'en-tête extérieur dit au récepteur quoi retirer.
nodes:
  - {id: gip, label: IP extérieur, sub: "proto 47, 20 o", at: [1, 1]}
  - {id: gre, label: en-tête GRE, sub: "Protocol Type 0x0800, 4 o", at: [2, 1], style: accent}
  - {id: gin, label: paquet d'origine, sub: "10.9.1.10 → 10.9.2.10, 84 o", at: [3, 1]}
  - {id: iip, label: IP extérieur, sub: "proto 4, 20 o", at: [1, 2]}
  - {id: iin, label: paquet d'origine, sub: "10.9.1.10 → 10.9.2.10, 84 o", at: [2, 2], w: 2}
groups:
  - {label: "GRE : 108 o sur le fil, MTU 1476", from: [1, 1], to: [3, 1]}
  - {label: "IPIP : 104 o sur le fil, MTU 1480", from: [1, 2], to: [3, 2]}
```

IPIP est le minimum possible. Le récepteur sait qu'un paquet IPv4 suit parce que le
protocole 4 le dit, donc aucun champ supplémentaire n'est nécessaire. La contrepartie est
qu'IPIP ne transporte que de l'IPv4. GRE paie 4 octets de plus pour un champ Protocol Type
qui reprend les valeurs EtherType : 0x0800 pour IPv4, 0x86DD pour IPv6. Une capture
lancée pendant la création de `gre1` montre d'ailleurs des paquets de type `86dd` : le
noyau envoie dans le tunnel une sollicitation de routeur IPv6. C'est cette généricité qui fait de GRE le tunnel des
routeurs, capable de porter de l'IPv6 sur un cœur IPv4 ou des protocoles de routage.

Le surcoût se paie en MTU, la taille maximale d'un paquet sur une interface. Le lien de
transit accepte 1500 octets, donc `gre1` n'en accepte que 1476 et `ipip1` 1480 : le noyau
fixe ces valeurs seul à la création. Un ping de 1449 octets de données donne un paquet de
1477 octets, trop gros pour `gre1`, et le routeur renvoie un `Frag needed and DF set` avec
la MTU 1476. Ce mécanisme est détaillé dans [[vpn-mtu]].

Rien dans ces en-têtes ne protège le contenu. GRE et IPIP datent d'une époque où le but
était de faire passer un trafic par un chemin qu'il ne pouvait pas prendre seul. Le
paquet intérieur reste lisible, et n'importe qui capable d'envoyer un paquet de protocole
47 vers le routeur peut injecter du trafic dans le LAN : c'est pourquoi on filtre le
protocole 47 aux extrémités ou on chiffre le tout avec IPsec.

## Vérifie-le toi-même

Ces commandes créent des interfaces : lance-les dans tes propres netns de test, jamais dans
le labo partagé. Sur `ch09-r1`, crée le tunnel, donne-lui une adresse et une route.

```bash
sudo ip netns exec ch09-r1 ip tunnel add gre1 mode gre local 192.0.2.1 remote 192.0.2.2 ttl 64
```

- `ip netns exec ch09-r1` : exécute dans le netns du routeur de test `ch09-r1`.
- `ip tunnel add gre1` : crée une interface de tunnel nommée `gre1`.
- `mode gre` : choisit l'encapsulation GRE ; `mode ipip` donnerait IPIP.
- `local 192.0.2.1` : l'adresse source des paquets extérieurs.
- `remote 192.0.2.2` : l'adresse de l'autre extrémité, destination des paquets extérieurs.
- `ttl 64` : le TTL de l'en-tête extérieur ; sans lui, il serait copié du paquet intérieur.

Fais de même sur `ch09-r2` en inversant `local` et `remote`, puis donne les adresses
10.9.0.1/30 et 10.9.0.2/30, active les interfaces et ajoute les routes vers le LAN d'en
face avec `ip route add 10.9.2.0/24 dev gre1`. Prédis la MTU de `gre1`, puis lis-la.

```bash
sudo ip netns exec ch09-r1 ip -d link show gre1
```

- `ip netns exec ch09-r1` : exécute dans le netns `ch09-r1`.
- `-d` : affiche les détails propres au type d'interface, ici les paramètres GRE.

```console
6: gre1@NONE: <POINTOPOINT,NOARP,UP,LOWER_UP> mtu 1476 qdisc noqueue state UNKNOWN mode DEFAULT group default qlen 1000
    link/gre 192.0.2.1 peer 192.0.2.2 promiscuity 0  allmulti 0 minmtu 68 maxmtu 65511 
    gre remote 192.0.2.2 local 192.0.2.1 ttl 64 addrgenmode eui64 […]
```

Capture sur le lien de transit pendant un ping de l'hôte 10.9.1.10 vers 10.9.2.10.

```bash
sudo ip netns exec ch09-r1 tcpdump -n -i wan -c2 -v
```

- `ip netns exec ch09-r1` : exécute dans le netns `ch09-r1`.
- `-n` : n'affiche pas de noms à la place des adresses.
- `-i wan` : écoute l'interface du réseau de transit.
- `-c2` : s'arrête après deux paquets.
- `-v` : affiche les champs des en-têtes IP, dont le protocole et la longueur.

```console
03:39:29.333166 IP (tos 0x0, ttl 64, id 55459, offset 0, flags [DF], proto GRE (47), length 108)
    192.0.2.1 > 192.0.2.2: GREv0, Flags [none], length 88
	IP (tos 0x0, ttl 63, id 58538, offset 0, flags [DF], proto ICMP (1), length 84)
    10.9.1.10 > 10.9.2.10: ICMP echo request, id 5766, seq 1, length 64
03:39:29.333234 IP (tos 0x0, ttl 64, id 4137, offset 0, flags [DF], proto GRE (47), length 108)
    192.0.2.2 > 192.0.2.1: GREv0, Flags [none], length 88
	IP (tos 0x0, ttl 63, id 38566, offset 0, flags [none], proto ICMP (1), length 84)
    10.9.2.10 > 10.9.1.10: ICMP echo reply, id 5766, seq 1, length 64
```

`tcpdump` décode le paquet intérieur en entier, ce qui prouve qu'il n'est pas chiffré. Le
TTL intérieur vaut 63 parce que `ch09-r1` l'a décrémenté en routant le paquet vers `gre1`.
Avec `mode ipip`, le même échange donne `proto IPIP (4), length 104` et une MTU de 1480.

## Relances probables

**Pourquoi GRE pour IPv6 sur IPv4 plutôt qu'IPIP ?** IPIP ne porte que de l'IPv4 ; GRE
annonce le protocole transporté dans son en-tête, donc il porte IPv6, et il existe aussi
un mode `gretap` qui porte des trames Ethernet entières.

**Un pare-feu doit-il ouvrir un port pour GRE ?** Non, GRE n'a pas de port : il faut
autoriser le protocole IP 47. C'est aussi pour cela qu'il traverse mal les NAT, voir
[[vpn-nat-traversal]].

**Quand choisir VXLAN plutôt que GRE ?** Quand il faut étendre un réseau de niveau 2 entre
de nombreux hôtes et isoler des milliers de segments, voir [[vpn-vxlan]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc2784.html#section-2 — RFC 2784, Generic Routing Encapsulation, section 2 : en-tête de 4 octets sans options, champ Protocol Type de 2 octets aux valeurs EtherType.
- #link https://www.rfc-editor.org/rfc/rfc2003.html#section-3.1 — RFC 2003, IP Encapsulation within IP, section 3.1 : l'en-tête extérieur porte le protocole 4 et l'adresse des deux extrémités du tunnel.
- #link https://www.iana.org/assignments/protocol-numbers/protocol-numbers.xhtml — IANA, Assigned Internet Protocol Numbers : 4 pour IPv4 encapsulé, 47 pour GRE.
- #link https://man7.org/linux/man-pages/man8/ip-tunnel.8.html — ip-tunnel(8) : les options `mode`, `local`, `remote` et `ttl` de la création d'un tunnel.
