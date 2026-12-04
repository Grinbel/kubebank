---
id: cou-adresses-par-couche
titre: "MAC, IP, port : qui sert à quoi, et lesquelles changent en route ?"
niveau: 1
tags: [mac, ipv4, ports, routage]
verifie: labo
---

## Ce que l'intervieweur cherche

La question teste le modèle mental du trajet d'un paquet. Le jury attend que l'adresse MAC
change à chaque routeur alors que l'adresse IP reste la même de bout en bout, sauf NAT. Un
candidat qui croit que l'hôte « connaît la MAC du serveur distant » ne saura pas
diagnostiquer une passerelle mal configurée.

## Réponse en 30 secondes

Les trois adresses ont trois portées. L'adresse MAC désigne une carte réseau sur un seul
lien : elle ne sert qu'à franchir le saut en cours, donc chaque routeur réécrit les MAC
source et destination avant de renvoyer la trame. L'adresse IP désigne la machine
d'origine et la machine finale : elle traverse les routeurs sans changer, sauf quand un
NAT la réécrit. Le port désigne le programme dans la machine, par exemple 80 pour le
serveur web ; il ne change pas non plus en route. Un routeur lit l'IP de destination pour
choisir le prochain saut, puis fabrique une nouvelle trame pour ce saut-là.

## Comprendre

Le cas concret est un SYN TCP de `sb-a1` (10.1.0.10) vers le port 80 de `sb-b1`
(10.2.0.10), capturé à trois endroits : sur le LAN A, sur le lien entre les deux routeurs,
puis sur le LAN B. Le même paquet IP apparaît trois fois avec les mêmes adresses IP, les
mêmes ports et le même numéro de séquence 2840703477. Seules les deux adresses MAC
changent à chaque capture, et le TTL, la durée de vie du paquet, perd un à chaque routeur.

```diagram
type: blocks
caption: Le même paquet traverse trois liens ; les MAC changent à chaque saut, les adresses IP et les ports restent 10.1.0.10:60382 vers 10.2.0.10:80.
nodes:
  - {id: a1, label: sb-a1, sub: "eth0 66:09:af:87:b5:d2", at: [1, 1], style: ext}
  - {id: r1, label: sb-r1, sub: "lana 3a:49… to-r2 46:82…", at: [2, 1]}
  - {id: r2, label: sb-r2, sub: "to-r1 9a:5d… lanb b6:56…", at: [3, 1]}
  - {id: b1, label: sb-b1, sub: "eth0 d6:8b:fb:82:ad:60", at: [4, 1], style: accent}
  - {id: l1, label: trame sur le LAN A, sub: "66:09… → 3a:49…, TTL 64", at: [1, 2]}
  - {id: l2, label: trame sur le transit, sub: "46:82… → 9a:5d…, TTL 63", at: [2, 2], w: 2}
  - {id: l3, label: trame sur le LAN B, sub: "b6:56… → d6:8b…, TTL 62", at: [4, 2]}
edges:
  - a1 -> r1
  - r1 -> r2
  - r2 -> b1
```

Pourquoi les MAC changent-elles ? Parce qu'Ethernet ne sait livrer une trame qu'aux cartes
branchées sur le même lien. Quand `sb-a1` envoie vers 10.2.0.10, il compare cette adresse
à son propre réseau 10.1.0.0/24, voit qu'elle est dehors et consulte sa table de routage,
qui lui indique la passerelle 10.1.0.1. Il demande alors par ARP, le protocole qui traduit
une IP en MAC sur le lien local, la MAC de 10.1.0.1, et adresse la trame à cette MAC-là.
L'adresse IP de destination, elle, reste 10.2.0.10. Le routeur `sb-r1` retire l'en-tête
Ethernet, lit l'IP de destination, choisit sa route vers 10.2.0.0/24 via `sb-r2`, décrémente
le TTL et emballe le paquet dans une nouvelle trame, avec sa propre MAC de sortie comme
source et celle de `sb-r2` comme destination. Le même geste se répète jusqu'au dernier lien.

Pourquoi l'IP ne change-t-elle pas ? Parce qu'elle désigne les deux bouts de la
conversation, et que la réponse doit pouvoir revenir à l'expéditeur. L'exception est le
NAT, la traduction d'adresses, qu'une passerelle applique pour faire sortir un réseau privé
derrière une seule adresse publique : elle réécrit l'IP source, et souvent le port, puis
garde la correspondance en mémoire pour traduire les réponses.

Le port, enfin, n'intéresse ni le commutateur ni le routeur. Il sert au noyau de la
machine d'arrivée pour trouver le socket, c'est-à-dire le point d'écoute ouvert par un
programme. Le couple adresse IP et port, des deux côtés, identifie une connexion TCP.

## Vérifie-le toi-même

Démarre un serveur web dans `sb-b1` sur un dossier jetable, dans un premier terminal.

```bash
mkdir -p /tmp/sb-www && echo bonjour > /tmp/sb-www/index.html
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-b1` : lance la commande dans l'espace de noms réseau `sb-b1`.
- `-m http.server` : le serveur web livré avec Python, ici sur le port `80`.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier.

Ouvre trois captures, une par lien, chacune dans son terminal. Avant de lancer la requête,
prédis les MAC que tu verras sur le lien entre les routeurs.

```bash
sudo ip netns exec sb-r1 tcpdump -i lana -e -nn -v -c 1 'tcp port 80'
```

- `ip netns exec sb-r1` : capture depuis le routeur `sb-r1`.
- `-i lana` : son interface côté LAN A.
- `-e` : affiche les adresses MAC.
- `-nn` : n'affiche ni noms d'hôtes ni noms de services.
- `-v` : détaille l'en-tête IP, donc le TTL.
- `-c 1` : s'arrête après le premier paquet, le SYN.
- `'tcp port 80'` : ne garde que le trafic TCP sur le port 80.

```bash
sudo ip netns exec sb-r1 tcpdump -i to-r2 -e -nn -c 1 'tcp port 80'
```

- `-i to-r2` : l'interface de `sb-r1` sur le lien de transit vers `sb-r2` ; les autres
  options sont celles de la commande précédente.

```bash
sudo ip netns exec sb-b1 tcpdump -i eth0 -e -nn -v -c 1 'tcp port 80'
```

- `ip netns exec sb-b1` et `-i eth0` : capture sur la carte du serveur, côté LAN B.

Lance enfin la requête depuis `sb-a1`, puis arrête le serveur avec Ctrl+C.

```bash
sudo ip netns exec sb-a1 curl -s http://10.2.0.10/
```

- `-s` : mode silencieux, sans barre de progression.

```console
66:09:af:87:b5:d2 > 3a:49:43:3a:21:bf, ethertype IPv4 (0x0800), length 74: (tos 0x0, ttl 64, id 39323, offset 0, flags [DF], proto TCP (6), length 60)
    10.1.0.10.60382 > 10.2.0.10.80: Flags [S], cksum 0x1445 (incorrect -> 0x32f3), seq 2840703477, […]

46:82:d7:5d:d7:72 > 9a:5d:24:ba:5c:8a, ethertype IPv4 (0x0800), length 74: 10.1.0.10.60382 > 10.2.0.10.80: Flags [S], seq 2840703477, […]

b6:56:04:b1:d4:1d > d6:8b:fb:82:ad:60, ethertype IPv4 (0x0800), length 74: (tos 0x0, ttl 62, id 39323, offset 0, flags [DF], proto TCP (6), length 60)
    10.1.0.10.60382 > 10.2.0.10.80: Flags [S], cksum 0x1445 (incorrect -> 0x32f3), seq 2840703477, […]
```

Les trois sorties, raccourcies, se lisent dans l'ordre du trajet. Le numéro de séquence et
l'identifiant IP 39323 prouvent qu'il s'agit du même paquet. Les MAC sont chaque fois
celles des deux cartes du lien, et le TTL passe de 64 à 62 après deux routeurs. La mention
`cksum ... incorrect` n'est pas une panne : la somme de contrôle TCP est calculée plus
tard, au moment de l'émission, ce qu'explique [[cou-offloads]].

## Idée reçue

« Pour joindre un serveur distant, ma machine fait une requête ARP pour son adresse IP. »
Une machine ne fait d'ARP que pour une adresse de son propre réseau. Pour une destination
hors de son réseau, elle demande la MAC de sa passerelle. Une table ARP qui contient des
adresses lointaines signale une erreur de masque ou de route.

## Relances probables

- **Que se passe-t-il si le TTL arrive à zéro ?** Le routeur jette le paquet et renvoie à
  la source un message ICMP « time exceeded ». C'est ce mécanisme que `traceroute` exploite.
- **Le port change-t-il parfois en route ?** Oui, derrière un NAT qui traduit aussi les
  ports, comme le masquerade de Linux quand deux machines internes utilisent le même port
  source.
- **Comment la machine trouve-t-elle la MAC de sa passerelle ?** Par une requête ARP
  diffusée sur le lien, à laquelle la passerelle répond. Le contenu de chaque en-tête est
  détaillé dans [[cou-encapsulation]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1122.html#page-47 — RFC 1122, page 47, section 3.3.1 « Routing Outbound Datagrams » : un hôte envoie directement à une destination de son réseau, et à une passerelle sinon.
- #link https://www.rfc-editor.org/rfc/rfc791.html#section-3.1 — RFC 791, section 3.1 « Internet Header Format » : le champ Time to Live, décrémenté à chaque traitement, et le paquet détruit quand il atteint zéro.
- #link https://www.rfc-editor.org/rfc/rfc826.html — RFC 826, « An Ethernet Address Resolution Protocol » : la traduction d'une adresse IP en adresse Ethernet sur le lien local.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : les options `-e`, `-nn`, `-v` et `-c`.
