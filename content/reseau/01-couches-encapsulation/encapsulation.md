---
id: cou-encapsulation
titre: "Que devient une requête HTTP quand elle descend la pile ?"
niveau: 1
tags: [encapsulation, ethernet, ipv4, tcp]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une requête n'est pas envoyée « telle quelle », mais
emballée par chaque couche dans un en-tête de plus, et que tu connais les noms et les
tailles de ces enveloppes. La réponse qui inquiète confond paquet, trame et segment, ou
ignore ce que pèsent les en-têtes.

## Réponse en 30 secondes

L'application écrit sa requête HTTP dans un socket. TCP la découpe en segments et ajoute à
chacun un en-tête d'au moins 20 octets, avec les ports et les numéros de séquence. IP
place chaque segment dans un paquet avec un en-tête de 20 octets qui porte les adresses
source et destination. Enfin la carte réseau met ce paquet dans une trame Ethernet de
14 octets d'en-tête, avec les adresses MAC et le type du contenu. À l'arrivée, chaque
couche retire son en-tête et passe le reste à la couche du dessus. On dit trame en couche
2, paquet en couche 3, segment pour TCP.

## Comprendre

Le cas concret est une requête `GET /` de `curl`, lancée depuis l'hôte `sb-a1`
(10.1.0.10) vers le serveur web de `sb-b1` (10.2.0.10), capturée sur l'interface de
`sb-a1` par `tcpdump`. La trame qui porte la requête mesure 138 octets. Les 72 derniers
sont le texte HTTP que `curl` a écrit, `GET / HTTP/1.1` suivi des en-têtes `Host`,
`User-Agent` et `Accept`. Les 66 premiers sont des en-têtes ajoutés par la pile du noyau,
sans que `curl` les voie jamais.

```diagram
type: blocks
caption: Chaque couche place la charge de la couche du dessus derrière son propre en-tête ; la trame capturée fait 14 + 20 + 32 + 72 = 138 octets.
nodes:
  - {id: eth, label: Ethernet, sub: "14 o : MAC dst, MAC src, 0x0800", at: [1, 1]}
  - {id: ip, label: IPv4, sub: "20 o : 10.1.0.10 → 10.2.0.10", at: [2, 1]}
  - {id: tcp, label: TCP, sub: "32 o : port 60382 → 80", at: [3, 1]}
  - {id: http, label: HTTP, sub: "72 o : GET / HTTP/1.1", at: [4, 1], style: accent}
  - {id: seg, label: segment TCP, sub: "en-tête TCP + données", at: [3, 2], w: 2}
  - {id: pkt, label: paquet IP, sub: "en-tête IP + segment", at: [2, 3], w: 3}
  - {id: frm, label: trame Ethernet, sub: "en-tête + paquet", at: [1, 4], w: 4}
edges:
  - seg --> pkt: devient la charge du paquet
  - pkt --> frm: devient la charge de la trame
```

L'encapsulation suit toujours le même geste : une couche reçoit des données de la couche
du dessus, les traite comme une charge opaque et place devant un en-tête qui ne sert qu'à
elle. TCP ajoute les ports source et destination, qui désignent les deux programmes, et
les numéros de séquence, qui permettent de remettre les octets dans l'ordre. Son en-tête
fait 20 octets au minimum ; il en fait 32 ici, parce que Linux ajoute l'option
d'horodatage à chaque segment. IP ajoute 20 octets avec les adresses des deux machines,
la durée de vie TTL et le numéro du protocole transporté, 6 pour TCP. Ethernet ajoute
14 octets : l'adresse MAC de destination, l'adresse MAC source et l'EtherType 0x0800, qui
annonce un paquet IPv4.

Le nom de l'unité change avec la couche, et le jury l'écoute. On parle de trame pour
Ethernet, de paquet pour IP et de segment pour TCP ; pour UDP, on dit plutôt datagramme.
Le récepteur fait le chemin inverse. La carte de `sb-b1` lit l'EtherType et passe le
paquet à IP, IP lit le numéro de protocole 6 et passe le segment à TCP, TCP lit le port 80
et livre les octets au socket du serveur web.

Ce mécanisme explique deux choses utiles au quotidien. D'abord, chaque en-tête coûte de la
place : sur un lien Ethernet dont le paquet IP ne dépasse pas 1 500 octets, une requête
TCP sans option peut transporter au plus 1 460 octets de données par segment, ce que
détaille [[cou-mtu-mss]]. Ensuite, un équipement ne peut agir que sur les en-têtes qu'il
lit : un commutateur s'arrête à Ethernet, un routeur à IP, un pare-feu L4 aux ports.
La chaîne « Une requête HTTPS, du navigateur au serveur derrière un répartiteur », dans
l'onglet Chaînes, suit le même trajet avec TLS en plus.

## Vérifie-le toi-même

Le serveur web n'est pas lancé par le labo. Démarre-en un dans `sb-b1`, sur un dossier
jetable, et laisse ce terminal ouvert.

```bash
mkdir -p /tmp/sb-www && echo bonjour > /tmp/sb-www/index.html
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-b1` : lance la commande dans l'espace de noms réseau `sb-b1`.
- `-m http.server` : lance le petit serveur web livré avec Python.
- `80` : le port d'écoute.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier, et non le dossier courant.

Dans un deuxième terminal, lance la capture sur `sb-a1`. Prédis d'abord la longueur de la
trame qui portera la requête : 14 + 20 + 20 octets d'en-têtes au minimum, plus le texte HTTP.

```bash
sudo ip netns exec sb-a1 tcpdump -i eth0 -e -nn -XX -c 4 'tcp port 80'
```

- `-i eth0` : capture sur l'interface `eth0`.
- `-e` : affiche l'en-tête Ethernet, donc les adresses MAC et l'EtherType.
- `-nn` : n'essaie de traduire ni les adresses en noms ni les ports en services.
- `-XX` : affiche toute la trame en hexadécimal et en texte, en-tête Ethernet compris.
- `-c 4` : s'arrête après quatre paquets.
- `'tcp port 80'` : ne garde que le trafic TCP dont un des ports est 80.

Dans un troisième terminal, envoie la requête.

```bash
sudo ip netns exec sb-a1 curl -s http://10.2.0.10/
```

- `-s` : mode silencieux, sans barre de progression.

```console
03:38:34.117635 66:09:af:87:b5:d2 > 3a:49:43:3a:21:bf, ethertype IPv4 (0x0800), length 138: 10.1.0.10.60382 > 10.2.0.10.80: Flags [P.], seq 1:73, ack 1, win 502, options [nop,nop,TS val 4132685884 ecr 768587498], length 72: HTTP: GET / HTTP/1.1
	0x0000:  3a49 433a 21bf 6609 af87 b5d2 0800 4500  :IC:!.f.......E.
	0x0010:  007c 999d 4000 4006 8cc8 0a01 000a 0a02  .|..@.@.........
	0x0020:  000a ebde 0050 a951 b1f6 df86 b549 8018  .....P.Q.....I..
	0x0030:  01f6 1485 0000 0101 080a f653 c83c 2dcf  ...........S.<-.
	0x0040:  b6ea 4745 5420 2f20 4854 5450 2f31 2e31  ..GET./.HTTP/1.1
	0x0050:  0d0a 486f 7374 3a20 3130 2e32 2e30 2e31  ..Host:.10.2.0.1
	0x0060:  300d 0a55 7365 722d 4167 656e 743a 2063  0..User-Agent:.c
	0x0070:  7572 6c2f 382e 352e 300d 0a41 6363 6570  url/8.5.0..Accep
	0x0080:  743a 202a 2f2a 0d0a 0d0a                 t:.*/*....
```

Les trois premiers paquets capturés, la poignée de main TCP, ne portent aucune donnée. Le
quatrième se lit par tranches. Les 14 premiers octets sont Ethernet : `3a49 433a 21bf` est
la MAC du routeur, `6609 af87 b5d2` celle de `sb-a1`, `0800` l'EtherType IPv4. Viennent
ensuite 20 octets d'IP : `45` dit version 4 et en-tête de 5 mots de 4 octets, `007c` donne
la longueur totale du paquet, 124 octets, `06` le protocole TCP, puis `0a01 000a` et
`0a02 000a` les deux adresses. TCP commence à `ebde`, le port source 60382, suivi de
`0050`, le port 80 ; l'octet `80` de la ligne `0x0020` annonce un en-tête de 8 mots, soit
32 octets. Le texte `GET` commence donc à l'octet 66, soit 14 + 20 + 32. Tu peux arrêter
le serveur avec Ctrl+C.

## Idée reçue

« Un paquet de 1 500 octets transporte 1 500 octets de mon fichier. » Chaque paquet porte
au moins 40 octets d'en-têtes IP et TCP, 52 avec les horodatages de Linux, et la trame en
ajoute 14. Sur de petits messages, comme une requête DNS ou un battement de cœur, les
en-têtes pèsent même davantage que les données.

## Relances probables

- **Pourquoi l'en-tête TCP fait-il 32 octets et non 20 ?** Parce que Linux ajoute l'option
  d'horodatage, 10 octets plus deux octets de remplissage, à chaque segment. Le champ de
  longueur de l'en-tête TCP l'annonce, et `tcpdump` affiche l'option sous la forme `TS val`.
- **Quelles adresses changent quand la trame traverse un routeur ?** Voir
  [[cou-adresses-par-couche]].
- **Comment sais-tu quelle couche lire après Ethernet ?** Chaque en-tête désigne le
  suivant : l'EtherType 0x0800 annonce IPv4, le champ protocole 6 d'IPv4 annonce TCP, et
  le port de destination désigne le programme.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc894.html — RFC 894, « A Standard for the Transmission of IP Datagrams over Ethernet Networks » : l'EtherType 0x0800 pour IP et une charge Ethernet de 1 500 octets au plus.
- #link https://www.rfc-editor.org/rfc/rfc791.html#section-3.1 — RFC 791, section 3.1 « Internet Header Format » : l'en-tête IPv4 de 20 octets sans option, ses champs longueur totale, protocole et adresses.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.1 — RFC 9293, section 3.1 « Header Format » : l'en-tête TCP de 20 octets au minimum, les ports et le champ Data Offset en mots de 32 bits.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : les options `-e`, `-nn`, `-XX` et `-c`.
