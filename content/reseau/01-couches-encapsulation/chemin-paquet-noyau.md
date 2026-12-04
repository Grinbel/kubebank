---
id: cou-chemin-paquet-noyau
titre: "Par où passe un paquet entrant dans le noyau Linux, de la carte jusqu'au socket ?"
niveau: 4
tags: [noyau, netfilter, napi, tcpdump]
verifie: labo
---

## Ce que l'intervieweur cherche

La question sépare celui qui utilise Linux de celui qui sait ce qui s'y passe. Le jury
attend les étapes dans l'ordre, du pilote au socket, et surtout leurs conséquences
pratiques : à quel moment `tcpdump` voit le paquet, où le pare-feu le jette, où se décide
la route. Le piège classique est de croire que `tcpdump` voit ce que le pare-feu laisse
passer.

## Réponse en 30 secondes

La carte dépose la trame en mémoire et signale son arrivée ; le pilote la ramasse par
NAPI, un mécanisme qui traite les paquets par lots plutôt qu'une interruption par paquet.
Le noyau fait alors une copie pour les captures comme `tcpdump`, puis passe dans tc
ingress et le crochet netfilter ingress. La couche IP vérifie l'en-tête, traverse le
crochet PREROUTING, où agissent conntrack et le DNAT, puis consulte la table de routage.
Un paquet pour la machine passe par INPUT puis est livré à TCP, qui le range dans la file
du socket ; l'application le lit par `recv`. Un paquet à relayer passe par FORWARD puis
POSTROUTING. Donc `tcpdump` voit même ce que le pare-feu jette.

## Comprendre

Le cas concret est une règle qui jette tout ce qui arrive sur le port 80 de `sb-b1`, dans
le crochet INPUT. Depuis `sb-a1`, `curl` échoue au bout de 2 secondes. Une capture lancée
au même moment sur `sb-b1` affiche pourtant le SYN, et le compteur de la règle indique
2 paquets jetés, le SYN et sa retransmission. Le paquet est donc bien arrivé dans la machine : `tcpdump` l'a vu avant
que netfilter ne le jette.

```diagram
type: blocks
caption: Un paquet entrant croise tcpdump avant tout crochet netfilter ; la décision de routage choisit ensuite entre la livraison locale et le relais.
nodes:
  - {id: nic, label: carte et pilote, sub: "interruption, puis lot NAPI", at: [1, 1], style: ext}
  - {id: tap, label: copie pour tcpdump, sub: "socket de type paquet", at: [2, 1], style: accent}
  - {id: ing, label: tc et nft ingress, sub: "avant la couche 3", at: [3, 1]}
  - {id: pre, label: PREROUTING, sub: "conntrack, DNAT", at: [4, 1]}
  - {id: rt, label: décision de routage, sub: "pour moi ou à relayer ?", at: [4, 2]}
  - {id: in, label: INPUT, sub: "filtre du trafic local", at: [3, 3]}
  - {id: fwd, label: FORWARD, sub: "filtre du trafic relayé", at: [4, 3]}
  - {id: sock, label: "TCP, file du socket", sub: "lu par recv()", at: [2, 3]}
  - {id: post, label: POSTROUTING, sub: "SNAT, puis sortie", at: [4, 4]}
edges:
  - nic -> tap
  - tap -> ing
  - ing -> pre
  - pre -> rt
  - rt -> in: local
  - rt -> fwd: relais
  - in -> sock
  - fwd -> post
```

Tout commence dans la carte. Elle dépose la trame dans une file en mémoire, puis lève une
interruption. Pour ne pas en lever une par paquet, Linux utilise NAPI : la
première interruption programme un traitement différé, et le pilote ramasse ensuite les
paquets par lots, dans le contexte d'interruption logicielle, tant qu'il en reste. C'est à
ce stade que le GRO peut recoller les segments d'un même flux.

Le noyau remet ensuite le paquet aux « taps », les écoutes réseau : chaque socket de type
paquet ouvert, comme celui de `tcpdump`, en reçoit une copie. La page de manuel de `nft`
le dit sans détour : le crochet ingress est invoqué après les taps réseau, c'est-à-dire
`tcpdump`, juste après tc ingress et avant les gestionnaires de couche 3. Le paquet passe
donc par la capture avant tout pare-feu, ce qui explique la capture du cas concret.

Vient ensuite la couche IP. Elle vérifie l'en-tête et appelle le crochet PREROUTING de
netfilter. Le suivi de connexion conntrack y rattache le paquet à une connexion, et une
règle de DNAT peut y changer l'adresse de destination, ce qui doit se faire avant la
décision de routage puisque celle-ci dépend de cette adresse. Le noyau consulte alors sa
table de routage. Si la destination est une adresse locale, le paquet traverse le crochet
INPUT, où la règle du cas concret l'a jeté, puis TCP le rattache au socket par ses
adresses et ses ports et le range dans sa file de réception. L'application le lit par
`recv` quand elle le décide. Si la destination est ailleurs et que le relais est activé,
le paquet traverse FORWARD, puis POSTROUTING, où agit le SNAT, avant de repartir par une
autre interface ; c'est le chemin que suivent les paquets dans `sb-r1`.

En émission, l'ordre s'inverse : le socket, la sortie de TCP, la route, le crochet
OUTPUT, POSTROUTING, puis la copie pour `tcpdump` juste avant le pilote. Une capture en
émission voit donc ce que netfilter a laissé passer, contrairement à une capture en
réception. Le labo le confirme : avec une règle OUTPUT qui jette les demandes d'écho sur
`sb-a1`, un `ping` n'apparaît pas dans la capture de sa propre interface, alors que le
compteur de la règle compte le paquet jeté.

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

Dans un autre terminal, pose une règle qui jette le port 80 dans le crochet INPUT de
`sb-b1`. Elle modifie ton labo ; la fin de la section la retire.

```bash
sudo ip netns exec sb-b1 nft add table ip filtre
sudo ip netns exec sb-b1 nft add chain ip filtre entree '{ type filter hook input priority filter; policy accept; }'
sudo ip netns exec sb-b1 nft add rule ip filtre entree tcp dport 80 counter drop
```

- `add table ip filtre` : crée une table nftables pour IPv4.
- `hook input` : la chaîne voit les paquets destinés à la machine elle-même.
- `priority filter` : la priorité habituelle des chaînes de filtrage.
- `policy accept` : laisse passer ce qu'aucune règle ne jette.
- `tcp dport 80 counter drop` : compte puis jette les segments vers le port 80.

Lance une capture sur `sb-b1`, puis la requête depuis `sb-a1`. Prédis si le SYN apparaîtra.

```bash
sudo ip netns exec sb-b1 tcpdump -i eth0 -nn -c 1 'tcp dst port 80'
```

- `-i eth0` : capture sur la carte du serveur.
- `-nn` : n'affiche ni noms d'hôtes ni noms de services.
- `-c 1` : s'arrête après un paquet.
- `'tcp dst port 80'` : ne garde que les segments vers le port 80.

```bash
sudo ip netns exec sb-a1 curl -s -o /dev/null --max-time 2 http://10.2.0.10/
```

- `-s` : mode silencieux.
- `-o /dev/null` : jette la réponse.
- `--max-time 2` : abandonne au bout de 2 secondes.

```console
IP 10.1.0.10.37112 > 10.2.0.10.80: Flags [S], seq 3615826395, win 64240, options [mss 1460,sackOK,TS val 1553478810 ecr 0,nop,wscale 7], length 0
```

`curl` sort avec le code 28, qui signale un dépassement du délai, alors que le SYN a bien
été capturé. Le compteur confirme que netfilter l'a jeté, avec sa retransmission une seconde plus tard :
deux SYN de 60 octets.

```bash
sudo ip netns exec sb-b1 nft list chain ip filtre entree
```

- `list chain ip filtre entree` : affiche la chaîne et ses compteurs.

```console
table ip filtre {
	chain entree {
		type filter hook input priority filter; policy accept;
		tcp dport 80 counter packets 2 bytes 120 drop
	}
}
```

Retire la règle, puis arrête le serveur avec Ctrl+C.

```bash
sudo ip netns exec sb-b1 nft delete table ip filtre
```

- `delete table` : supprime la table avec sa chaîne et sa règle.

## Idée reçue

« Si `tcpdump` voit le paquet arriver, le pare-feu de la machine l'a laissé passer. » En
réception, la capture a lieu avant tous les crochets netfilter. Un paquet visible dans
`tcpdump` et sans réponse doit faire regarder les compteurs des règles netfilter avant
d'accuser l'application.

## Relances probables

- **Pourquoi le DNAT se fait-il en PREROUTING et le SNAT en POSTROUTING ?** Parce que la
  décision de routage dépend de l'adresse de destination, qui doit donc être réécrite
  avant, alors que l'adresse source peut être choisie après, une fois l'interface de
  sortie connue.
- **Comment voir où un paquet est jeté ?** Avec des compteurs sur les règles, ou avec
  `nft monitor trace`, qui affiche le parcours des paquets marqués par une règle
  `meta nftrace set 1`, chaîne par chaîne.
- **Que fait NAPI quand le trafic baisse ?** Le pilote, n'ayant plus de paquets à
  ramasser, termine son tour de traitement et démasque l'interruption de la carte, qui
  signalera le prochain paquet. Les couches que traverse ce
  paquet sont résumées dans [[cou-ou-vit-chaque-couche]].

## Ce qui distingue une réponse senior

Le senior tire les conséquences opérationnelles. Une capture en réception ne prouve pas
qu'un paquet a franchi le pare-feu ; une capture en émission, si. Il sait que le DNAT a
lieu avant la route, ce qui explique qu'un Service Kubernetes ou une redirection de port
change le chemin d'un paquet sans que l'application le voie. Sous forte charge, il sait
que les pertes peuvent survenir avant toute règle, dans les files de la carte ou du
traitement NAPI, et qu'elles se lisent dans `ip -s link` et `ethtool -S`, pas dans les
compteurs de netfilter.

## Sources

- #link https://docs.kernel.org/networking/napi.html — NAPI : le mécanisme de traitement des paquets du noyau, déclenché par une interruption puis exécuté par lots en interruption logicielle, l'interruption n'étant démasquée qu'à la fin du traitement.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8), crochets de la famille netdev et ip : le crochet ingress est invoqué après les taps réseau, c'est-à-dire tcpdump, et avant les gestionnaires de couche 3 ; la liste des crochets prerouting, input, forward, output et postrouting, et `nft monitor trace` pour les paquets marqués `nftrace`.
- #link https://www.netfilter.org/documentation/HOWTO/netfilter-hacking-HOWTO-3.html — Linux netfilter Hacking HOWTO, section 3 : l'ordre PRE_ROUTING, décision de routage, LOCAL_IN ou FORWARD, puis POST_ROUTING, et la place du NAT de destination et de source.
- #link https://man7.org/linux/man-pages/man7/packet.7.html — packet(7) : les sockets de type paquet, qui reçoivent les trames au niveau du pilote.
