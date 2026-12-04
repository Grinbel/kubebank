---
id: cou-mtu-mss
titre: "Qu'est-ce que la MTU, et quelle différence avec le MSS ?"
niveau: 2
tags: [mtu, mss, tcp, ethernet]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre deux mesures à deux couches différentes et le lien arithmétique
entre elles. La réponse qui inquiète dit que « la MTU, c'est la taille des paquets TCP »,
ou ignore que le MSS se négocie dans la poignée de main, ce qui rend incompréhensibles les
pannes de taille des tunnels et des VPN.

## Réponse en 30 secondes

La MTU, Maximum Transmission Unit, est la taille maximale du paquet IP qu'un lien peut
transporter d'un seul tenant : 1 500 octets sur Ethernet, sans compter l'en-tête de la
trame. C'est une propriété de l'interface, que `ip link` affiche. Le MSS, Maximum Segment
Size, est la quantité maximale de données qu'un hôte accepte de recevoir dans un segment
TCP, en-têtes exclus. Chaque côté l'annonce dans son SYN, en partant de sa MTU moins
20 octets d'IP et 20 octets de TCP, soit 1 460 en IPv4 sur Ethernet. La MTU vit en
couche 2 et 3, le MSS en couche 4.

## Comprendre

Le cas concret se lit dans le labo. L'interface `eth0` de `sb-a1` affiche `mtu 1500`. Le
SYN que `sb-a1` envoie au serveur web de `sb-b1` porte l'option `mss 1460`, et la réponse
`SYN-ACK` porte aussi `mss 1460`. Pourtant, une fois la connexion établie, `ss` affiche
`mss:1448` : douze octets ont disparu entre l'annonce et l'usage.

```diagram
type: blocks
caption: Sur un lien Ethernet, le paquet IP fait 1 500 octets au plus ; le MSS annoncé est ce qui reste aux données une fois retirés les en-têtes IP et TCP.
nodes:
  - {id: eth, label: en-tête Ethernet, sub: "14 octets, hors MTU", at: [1, 1], style: muted}
  - {id: ip, label: en-tête IPv4, sub: "20 octets", at: [2, 1]}
  - {id: tcp, label: en-tête TCP, sub: "20 octets sans option", at: [3, 1]}
  - {id: data, label: données, sub: "MSS = 1 460 octets", at: [4, 1], style: accent}
  - {id: mtu, label: "MTU = 1 500 octets", sub: "le paquet IP entier", at: [2, 2], w: 3}
  - {id: ts, label: avec horodatage, sub: "TCP 32 octets, reste 1 448", at: [3, 3], w: 2}
```

La MTU appartient au lien. Elle dit combien d'octets la couche lien accepte de porter
dans une trame, et elle se règle par interface. Ethernet en porte 1 500 depuis toujours ;
un lien de tunnel en porte moins, parce que le tunnel ajoute ses propres en-têtes autour
du paquet ; un réseau configuré en jumbo frames en porte bien plus, par exemple 9 001 entre instances EC2 d'AWS. Les
14 octets de l'en-tête Ethernet ne comptent pas dans la MTU : c'est la taille du paquet IP
qui est limitée, pas celle de la trame.

Le MSS appartient à TCP et ne compte que les données. Chaque hôte l'annonce dans l'option
MSS de son SYN, en partant de la MTU de l'interface de sortie moins 40 octets d'en-têtes
IPv4 et TCP sans option, ou 60 en IPv6 dont l'en-tête fait 40 octets. Le MSS n'est pas
négocié au sens d'un accord : chaque côté dit ce qu'il accepte de recevoir, et l'autre ne
lui enverra jamais de segment plus gros. Sans option MSS, la RFC 9293 impose de supposer
536 octets en IPv4, une valeur prudente héritée des débuts d'Internet.

Les douze octets manquants viennent des options. Linux ajoute l'horodatage TCP à chaque
segment, qui occupe 12 octets d'en-tête ; sur 1 460 octets disponibles, il en reste donc
1 448 pour les données. C'est ce `mss:1448` que `ss` montre comme taille réelle des
segments envoyés, alors que `advmss:1448` reprend la même valeur côté réception.

Ce découplage explique un réglage courant. Quand un lien du chemin a une MTU plus petite
que celle des deux hôtes, par exemple un tunnel VPN, les deux annoncent 1 460 et envoient
des paquets trop gros pour ce lien. Un routeur peut alors réécrire l'option MSS des SYN
qui le traversent, ce qu'on appelle le MSS clamping : les deux hôtes croient l'autre
limité et restent sous la MTU du tunnel. Le chemin complet de ce problème est dans
[[cou-pmtud-trou-noir]].

## Vérifie-le toi-même

Lis d'abord la MTU de l'interface de `sb-a1`.

```bash
sudo ip netns exec sb-a1 ip link show eth0
```

- `ip netns exec sb-a1` : lance la commande dans l'espace de noms réseau `sb-a1`.
- `link show eth0` : affiche l'état de l'interface `eth0`, dont sa MTU.

```console
1198: eth0@if1197: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether 66:09:af:87:b5:d2 brd ff:ff:ff:ff:ff:ff link-netns ch01-swa
```

Ce relevé vient d'une copie conforme du labo dont les espaces de noms portent le préfixe `ch01-` ; chez toi, la fin de ligne nomme `sb-swa`. Démarre ensuite un serveur web dans
`sb-b1`, dans un autre terminal.

```bash
mkdir -p /tmp/sb-www && head -c 200000 /dev/urandom > /tmp/sb-www/gros.bin
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `head -c 200000 /dev/urandom` : écrit 200 000 octets aléatoires, un fichier assez gros
  pour que le transfert dure.
- `-m http.server` : le serveur web livré avec Python, sur le port `80`.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier.

Télécharge le fichier lentement, pour que la connexion reste ouverte, puis lis-la avec
`ss` dans un troisième terminal. Prédis le MSS affiché : 1 460, ou moins ?

```bash
sudo ip netns exec sb-a1 curl -s -o /dev/null --limit-rate 20k http://10.2.0.10/gros.bin
```

- `-s` : mode silencieux.
- `-o /dev/null` : jette le fichier reçu.
- `--limit-rate 20k` : plafonne le débit à 20 Ko par seconde, ce qui fait durer le
  transfert une dizaine de secondes.

```bash
sudo ip netns exec sb-a1 ss -tni dst 10.2.0.10
```

- `-tni` : regroupe les trois options qui suivent.
- `-t` : n'affiche que les sockets TCP.
- `-n` : affiche les adresses et les ports en chiffres.
- `-i` : ajoute les informations internes de TCP, dont le MSS et la MTU du chemin.
- `dst 10.2.0.10` : ne garde que les connexions vers cette adresse.

```console
State Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess
ESTAB 86744  0          10.1.0.10:35732    10.2.0.10:80
	 cubic wscale:7,7 rto:201 rtt:0.089/0.051 ato:80 mss:1448 pmtu:1500 rcvmss:1448 advmss:1448 cwnd:10 […]
```

`pmtu:1500` est la MTU de chemin connue du noyau, `mss:1448` la taille des données par
segment une fois l'horodatage compté. Le SYN capturé par `tcpdump` sur le même trajet porte
`options [mss 1460,sackOK,TS val … ecr 0,nop,wscale 7]` : l'annonce part bien de
1 500 − 40. Arrête le serveur avec Ctrl+C.

## Idée reçue

« Augmenter la MTU d'un serveur à 9 000 accélère tout. » La MTU utile est la plus petite du
chemin. Si un seul équipement entre deux hôtes reste à 1 500, les gros paquets sont
fragmentés ou rejetés, et une MTU incohérente entre deux machines d'un même réseau crée
des pannes de taille bien pires que le gain espéré.

## Relances probables

- **Quel MSS annonce un hôte IPv6 sur Ethernet ?** 1 440 octets, parce que l'en-tête IPv6
  fait 40 octets au lieu de 20. Le minimum garanti par IPv6 est une MTU de 1 280.
- **Que se passe-t-il si un paquet dépasse la MTU d'un lien en route ?** Il est fragmenté
  ou, si le bit DF est levé, rejeté avec un message ICMP. Voir [[cou-fragmentation]].
- **Pourquoi tcpdump montre-t-il des segments bien plus gros que le MSS ?** Parce que la
  capture voit les paquets avant leur découpage par la carte ou par le noyau. Voir
  [[cou-offloads]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.7.1 — RFC 9293, section 3.7.1 « Maximum Segment Size Option » : l'option MSS envoyée dans le SYN et la valeur de 536 octets supposée en IPv4 sans option.
- #link https://www.rfc-editor.org/rfc/rfc894.html — RFC 894 : la charge maximale d'une trame Ethernet, donc d'un paquet IP, est de 1 500 octets.
- #link https://www.rfc-editor.org/rfc/rfc8200.html#section-5 — RFC 8200, section 5 « Packet Size Issues » : la MTU minimale de 1 280 octets pour IPv6.
- #link https://www.rfc-editor.org/rfc/rfc7323.html#section-3 — RFC 7323, section 3 « TCP Timestamps Option » : l'option d'horodatage de 10 octets.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/network_mtu.html — Network maximum transmission unit (MTU) for your EC2 instance : toutes les instances acceptent 1 500 octets, et les jumbo frames vont jusqu'à 9 001.
- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : les options `-t`, `-n` et `-i` et les filtres d'adresse.
