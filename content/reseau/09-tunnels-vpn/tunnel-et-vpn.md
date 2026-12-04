---
id: vpn-quoi
titre: "Qu'est-ce qu'un tunnel, et qu'est-ce qui en fait un VPN ?"
niveau: 1
tags: [tunnel, vpn, encapsulation, wireguard]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares deux idées que le langage courant confond : l'encapsulation,
qui fait voyager un paquet dans un autre, et la protection cryptographique, qui empêche de
le lire ou de le modifier. La réponse qui inquiète est « un VPN, c'est un tunnel chiffré »
sans pouvoir dire ce qu'est le tunnel ni ce que le chiffrement ajoute.

## Réponse en 30 secondes

Un tunnel prend un paquet IP entier et le place comme charge utile dans un nouveau paquet,
adressé entre deux extrémités que le réseau de transit sait joindre. Le réseau du milieu ne
voit que le paquet extérieur ; à l'arrivée, l'extrémité retire l'emballage et route le
paquet d'origine comme s'il était arrivé par un câble. GRE ou IPIP font cela sans aucune
protection : n'importe qui sur le chemin lit le paquet intérieur. Un VPN, réseau privé
virtuel, est un tunnel qui ajoute trois garanties : le chiffrement pour la confidentialité,
l'authentification des deux extrémités, et l'intégrité de chaque paquet. WireGuard et IPsec
sont des VPN.

## Comprendre

Dans le laboratoire, la machine `sb-inet` joue « Internet », avec l'adresse 203.0.113.10.
Elle n'a aucune route vers le réseau privé 10.2.0.0/24, et aucun routeur d'Internet n'en
aurait : les adresses 10.0.0.0/8 sont privées, donc non routées publiquement. Pourtant
`sb-inet` joint le serveur web 10.2.0.10. Elle passe par un tunnel WireGuard vers la
passerelle `sb-gw`, dont l'adresse publique est 203.0.113.1. Capture le même ping aux deux
endroits, et tu vois les deux paquets de l'emballage.

Sur l'interface du tunnel, `wg0`, le paquet est un ping ordinaire de 10.99.0.2 vers
10.2.0.10, de 84 octets. Sur le câble vers Internet, `to-inet`, on ne voit plus qu'un
datagramme UDP de 203.0.113.10 vers 203.0.113.1, port 51820, de 128 octets de données.
L'adresse 10.2.0.10 n'apparaît nulle part dans le paquet extérieur. Le réseau du milieu
achemine donc un paquet entre deux adresses publiques qu'il connaît, et c'est tout ce qu'il
a besoin de savoir.

```diagram
type: blocks
caption: Le ping de 84 octets devient la charge chiffrée d'un datagramme UDP de 156 octets. Seul l'en-tête extérieur se lit en chemin.
nodes:
  - {id: ip, label: IP extérieur, sub: "203.0.113.10 → .1, 20 o", at: [1, 1]}
  - {id: udp, label: UDP, sub: "port 51820, 8 o", at: [2, 1]}
  - {id: hdr, label: en-tête WireGuard, sub: "type, index, compteur, 16 o", at: [3, 1]}
  - {id: tag, label: tag Poly1305, sub: "intégrité, 16 o", at: [4, 1]}
  - {id: inner, label: paquet intérieur chiffré, sub: "ping 10.99.0.2 → 10.2.0.10, 84 o + 12 o de bourrage", at: [1, 2], w: 4, style: accent}
edges:
  - hdr -> inner: protège
```

Le mot tunnel désigne l'encapsulation seule, c'est-à-dire le fait de mettre un paquet
dans un autre. Le tunnel le plus simple, IPIP, colle un second en-tête IPv4 de 20 octets
devant le paquet et rien d'autre. GRE (Generic Routing Encapsulation) ajoute 4 octets
d'en-tête qui disent quel protocole est transporté. Aucun des deux ne chiffre : un
`tcpdump` sur le chemin décode le paquet intérieur en clair, adresses et contenu compris.
Ils servent quand le chemin est déjà de confiance, par exemple entre deux routeurs d'un
même datacenter.

Un VPN ajoute ce qui manque. La confidentialité vient du chiffrement : dans la capture
hexadécimale ci-dessous, seuls les 16 premiers octets après UDP sont lisibles, le reste est
du bruit. L'intégrité vient d'un code d'authentification, le tag de 16 octets à la fin, qui
fait rejeter tout paquet modifié en chemin. L'authentification des extrémités vient des
clés : `sb-gw` n'accepte que les paquets chiffrés avec une clé de session issue d'une
poignée de main avec la clé publique qu'on lui a déclarée. Un VPN est donc un tunnel plus
une association de sécurité entre deux pairs.

La cause de cette conception tient au transit. Le paquet extérieur traverse des réseaux
que tu ne contrôles pas, donc tu dois supposer qu'on le lit et qu'on peut le rejouer ou le
modifier. Le compteur de 8 octets de l'en-tête WireGuard sert justement à refuser un paquet
rejoué. La chaîne « Un paquet dans un tunnel WireGuard » déroule le même trajet étape par
étape.

## Vérifie-le toi-même

Ouvre deux terminaux. Prédis d'abord : sur le câble vers Internet, verras-tu l'adresse
10.2.0.10 ? Dans le premier terminal, lance la capture sur l'interface extérieure de la
passerelle.

```bash
sudo ip netns exec sb-gw tcpdump -n -i to-inet -c1 -X udp port 51820
```

- `ip netns exec sb-gw` : exécute la commande dans le netns de la passerelle `sb-gw`.
- `-n` : n'essaie pas de traduire les adresses et les ports en noms.
- `-i to-inet` : écoute l'interface qui mène à « Internet ».
- `-c1` : s'arrête après un paquet.
- `-X` : affiche le contenu du paquet en hexadécimal et en ASCII.
- `udp port 51820` : ne garde que l'UDP vers ou depuis le port de WireGuard.

Dans le second terminal, envoie un ping depuis « Internet » vers le serveur web privé.

```bash
sudo ip netns exec sb-inet ping -c1 10.2.0.10
```

- `ip netns exec sb-inet` : exécute le ping depuis le netns `sb-inet`.
- `-c1` : envoie une seule requête.

```console
03:45:25.794035 IP 203.0.113.10.57241 > 203.0.113.1.51820: UDP, length 128
	0x0000:  4500 009c 8eaa 0000 4011 739a cb00 710a  E.......@.s...q.
	0x0010:  cb00 7101 df99 ca6c 0088 78a6 0400 0000  ..q....l..x.....
	0x0020:  efcd 8a59 0300 0000 0000 0000 d4b5 68cd  ...Y..........h.
	0x0030:  d0c1 294d a384 585e 2233 7c7e 6526 2664  ..)M..X^"3|~e&&d
[…]
	0x0090:  8c99 17cd 0467 bbfd 3fe5 cacf            .....g..?...
```

L'en-tête IP extérieur annonce `009c`, soit 156 octets : 20 d'IP, 8 d'UDP et 128 de
données. Les données commencent par `0400 0000`, le type 4 qui désigne un paquet de
données WireGuard, puis l'index du destinataire `efcd 8a59` et le compteur `0300…`,
qui vaut 3 en petit-boutiste. Tout ce qui suit est chiffré, et 10.2.0.10, soit `0a02 000a`,
n'y apparaît pas. Si la ligne affiche `UDP, length 32`, tu as capturé un keepalive que
`sb-inet` envoie toutes les 25 secondes : relance la capture et le ping. Lance maintenant la capture sur l'interface du tunnel, puis le même ping.

```bash
sudo ip netns exec sb-gw tcpdump -n -i wg0 -c2
```

- `ip netns exec sb-gw` : exécute la commande dans le netns `sb-gw`.
- `-n` : affiche les adresses sans les traduire en noms.
- `-i wg0` : écoute l'interface du tunnel, là où le paquet est déjà déchiffré.
- `-c2` : s'arrête après deux paquets, la requête et la réponse.

```console
listening on wg0, link-type RAW (Raw IP), snapshot length 262144 bytes
03:38:32.530073 IP 10.99.0.2 > 10.2.0.10: ICMP echo request, id 1874, seq 1, length 64
03:38:32.530119 IP 10.2.0.10 > 10.99.0.2: ICMP echo reply, id 1874, seq 1, length 64
```

Côté tunnel, le paquet est revenu en clair. `link-type RAW` signale qu'il n'y a pas
d'en-tête Ethernet : `wg0` transporte des paquets IP, pas des trames.

## Idée reçue

« Un tunnel est forcément chiffré. » GRE, IPIP et VXLAN sont des tunnels et ne chiffrent
rien ; c'est même pour cela qu'on fait souvent passer GRE dans IPsec. À l'inverse, IPsec en
mode transport protège un paquet sans l'emballer dans un second en-tête IP.

## Relances probables

**Pourquoi le paquet extérieur est-il en UDP et pas directement en IP ?** UDP donne des
ports, donc le paquet traverse les NAT et les pare-feu qui filtrent par port. Un protocole
IP sans port comme ESP ou GRE passe mal derrière un NAT, voir [[vpn-nat-traversal]].

**Un tunnel GRE peut-il devenir un VPN ?** Oui, en le faisant passer dans IPsec, ce qui
ajoute chiffrement et authentification. Le détail des en-têtes GRE est dans [[vpn-gre-ipip]].

**Que coûte l'emballage ?** Des octets à chaque paquet : 60 pour WireGuard sur IPv4, ce
qui fait baisser la taille utile et casse les gros paquets si on ne règle rien, voir
[[vpn-mtu]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc2003.html#section-3 — RFC 2003, IP Encapsulation within IP, section 3 : un en-tête IP extérieur est inséré devant l'en-tête du paquet d'origine, sans autre champ.
- #link https://www.rfc-editor.org/rfc/rfc2784.html#section-2 — RFC 2784, GRE, section 2 : l'en-tête GRE de 4 octets et son champ Protocol Type, sans aucun mécanisme de chiffrement.
- #link https://www.wireguard.com/protocol/ — WireGuard, Protocol & Cryptography : tous les paquets sont envoyés en UDP, chiffrés en ChaCha20 et authentifiés par Poly1305, avec un en-tête de type, d'index et de compteur.
- #link https://www.wireguard.com/papers/wireguard.pdf — Livre blanc WireGuard, section 5.4.6 : 16 octets d'en-tête avant le paquet chiffré, bourrage par des zéros jusqu'à un multiple de 16, compteur contre le rejeu.
- #link https://www.rfc-editor.org/rfc/rfc4301.html#section-4.1 — RFC 4301, Security Architecture for IP, section 4.1 : les modes transport et tunnel d'IPsec.
