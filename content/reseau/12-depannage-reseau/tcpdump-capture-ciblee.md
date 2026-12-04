---
id: dep-tcpdump
titre: "Comment fais-tu une capture ciblée avec tcpdump, et comment la lis-tu ?"
niveau: 2
tags: [depannage, tcpdump, capture]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu captures au bon endroit, avec un filtre qui garde le trafic utile,
et si tu sais lire une poignée de main TCP dans la sortie. La réponse qui inquiète lance
`tcpdump` sans interface ni filtre sur un serveur chargé, ou ne sait pas dire ce que
signifient `[S]`, `[S.]` et `[R]`.

## Réponse en 30 secondes

Je choisis d'abord le point de capture : l'interface par laquelle le paquet doit passer, sur
la machine qui tranche mon hypothèse. Je lance `tcpdump -i` sur cette interface avec `-nn`
pour ne rien traduire, et un filtre BPF qui réduit la capture à l'hôte et au port concernés,
par exemple `tcp port 80 and host 10.1.0.10`. J'ajoute `-e` si je soupçonne la couche 2,
pour voir les adresses MAC. Pour une analyse plus longue, j'écris dans un fichier avec `-w`
et je relis avec `-r` ou Wireshark. Dans la sortie, je lis les drapeaux TCP : un SYN sans
SYN-ACK signale un filtre ou un retour cassé, un RST un port fermé.

## Comprendre

Sur le routeur `sb-r1`, une capture sur l'interface `lana`, côté LAN A, avec le filtre
`tcp port 80 and host 10.1.0.10`, montre les six premiers paquets d'une requête HTTP de
`sb-a1`. Les trois premiers forment la poignée de main TCP : `Flags [S]` est le SYN du
client, `Flags [S.]` le SYN-ACK du serveur, le point signifiant ACK, puis `Flags [.]` le
dernier ACK. Viennent ensuite `[P.]`, des données poussées vers l'application, ici
`GET / HTTP/1.1` puis la réponse `HTTP/1.0 200 OK`.

```diagram
type: sequence
caption: La capture sur sb-r1 montre la poignée de main, puis la requête et la réponse.
actors: [sb-a1, sb-r1, sb-b1]
steps:
  - sb-a1 -> sb-b1: Flags [S] seq 1099709148
  - sb-b1 --> sb-a1: Flags [S.] ack 1099709149
  - sb-a1 -> sb-b1: Flags [.] ack 1
  - sb-a1 => sb-b1: Flags [P.] GET / HTTP/1.1
  - sb-b1 --> sb-a1: Flags [P.] HTTP/1.0 200 OK
  - note sb-r1: capture sur lana, filtre tcp port 80
```

L'option `-e` ajoute l'en-tête Ethernet au début de chaque ligne. Le SYN va de
`02:00:00:00:12:01`, la carte de `sb-a1`, vers `3a:49:43:3a:21:bf`, la carte `lana` du
routeur. L'adresse IP de destination reste `10.2.0.10` alors que la trame vise le routeur :
c'est la passerelle par défaut au travail. Une MAC inattendue à cet endroit révèle une
usurpation ARP ou un mauvais voisin.

Le filtre suit la syntaxe pcap-filter, compilée en BPF, Berkeley Packet Filter, un petit
programme que le noyau exécute pour chaque paquet. Le tri se fait donc dans le noyau, avant
la copie vers tcpdump, ce qui garde la capture légère même sur une interface chargée. Les
primitives s'assemblent avec `and`, `or` et `not` : `host`, `net 10.2.0.0/24`, `port 53`,
`tcp`, `icmp`. On peut aussi viser des bits précis, comme
`tcp[tcpflags] & (tcp-syn|tcp-fin) != 0` qui ne garde que les ouvertures et les
fermetures de connexions.

Le choix de l'interface est la vraie décision. Capturer sur `sb-a1` prouve que le paquet
part ; capturer sur `lana` prouve qu'il atteint le routeur ; capturer sur `sb-b1` prouve
qu'il arrive. Deux captures simultanées, avant et après un équipement, désignent celui qui
jette ou modifie le paquet. Sur un hôte qui fait de la NAT ou un tunnel, capture des deux
côtés : les adresses changent entre l'entrée et la sortie.

Pour un incident, l'écriture en fichier avec `-w` est préférable. Le fichier pcap garde les
paquets bruts, se relit autant de fois que nécessaire avec d'autres filtres, et s'ouvre dans
Wireshark pour suivre un flux TCP. Le résumé « 0 packets dropped by kernel » en fin de
capture dit si tcpdump a suivi le rythme ; s'il a perdu des paquets, la capture ment par
omission.

## Vérifie-le toi-même

Capture sur `sb-r1` et, dans un second terminal, lance une requête depuis `sb-a1`. Prédis
les drapeaux des trois premières lignes.

```bash
sudo ip netns exec sb-r1 tcpdump -i lana -nn -e -c 6 'tcp port 80 and host 10.1.0.10'
sudo ip netns exec sb-a1 curl -s -o /dev/null http://10.2.0.10/
```

- `ip netns exec sb-r1` : lance la commande dans le netns du routeur `sb-r1`.
- `-i lana` : écoute l'interface côté LAN A.
- `-nn` : n'affiche que des adresses et des numéros de port, sans résolution.
- `-e` : affiche les adresses MAC et le type Ethernet.
- `-c 6` : s'arrête après six paquets.
- `'tcp port 80 and host 10.1.0.10'` : le filtre, entre apostrophes pour le shell.
- `-s` et `-o /dev/null` : curl reste muet et jette la page.

```console
03:49:46.819903 02:00:00:00:12:01 > 3a:49:43:3a:21:bf, ethertype IPv4 (0x0800), length 74: 10.1.0.10.42948 > 10.2.0.10.80: Flags [S], seq 1099709148, win 64240, options [mss 1460,sackOK,TS val 3529802264 ecr 0,nop,wscale 7], length 0
03:49:46.819937 3a:49:43:3a:21:bf > 02:00:00:00:12:01, ethertype IPv4 (0x0800), length 74: 10.2.0.10.80 > 10.1.0.10.42948: Flags [S.], seq 2046281781, ack 1099709149, win 65160, options [mss 1460,sackOK,TS val 293683352 ecr 3529802264,nop,wscale 7], length 0
03:49:46.819948 02:00:00:00:12:01 > 3a:49:43:3a:21:bf, ethertype IPv4 (0x0800), length 66: 10.1.0.10.42948 > 10.2.0.10.80: Flags [.], ack 1, win 502, options [nop,nop,TS val 3529802264 ecr 293683352], length 0
03:49:46.819984 02:00:00:00:12:01 > 3a:49:43:3a:21:bf, ethertype IPv4 (0x0800), length 138: 10.1.0.10.42948 > 10.2.0.10.80: Flags [P.], seq 1:73, ack 1, win 502, options [nop,nop,TS val 3529802264 ecr 293683352], length 72: HTTP: GET / HTTP/1.1
[…]
```

Les MAC de ton labo seront différentes. Écris maintenant dans un fichier, puis relis-le avec
un filtre sur les drapeaux.

```bash
sudo ip netns exec sb-r1 tcpdump -i lana -nn -w /tmp/cap.pcap 'tcp port 80'
sudo tcpdump -nn -r /tmp/cap.pcap 'tcp[tcpflags] & (tcp-syn|tcp-fin) != 0'
```

- `-w /tmp/cap.pcap` : écrit les paquets bruts dans ce fichier au lieu de les afficher ;
  arrête la capture avec Ctrl-C après une requête.
- `-r /tmp/cap.pcap` : relit le fichier ; le filtre s'applique à la relecture.
- `tcp[tcpflags] & (tcp-syn|tcp-fin) != 0` : garde les segments qui portent SYN ou FIN.

```console
reading from file /tmp/ch12-cap.pcap, link-type EN10MB (Ethernet), snapshot length 262144
03:39:39.128206 IP 10.1.0.10.57312 > 10.2.0.10.80: Flags [S], seq 2758931406, win 64240, options [mss 1460,sackOK,TS val 3795740014 ecr 0,nop,wscale 7], length 0
03:39:39.128237 IP 10.2.0.10.80 > 10.1.0.10.57312: Flags [S.], seq 171935351, ack 2758931407, win 65160, options [mss 1460,sackOK,TS val 3644778114 ecr 3795740014,nop,wscale 7], length 0
03:39:39.128930 IP 10.1.0.10.57312 > 10.2.0.10.80: Flags [F.], seq 73, ack 204, win 501, options [nop,nop,TS val 3795740015 ecr 3644778115], length 0
03:39:39.128951 IP 10.2.0.10.80 > 10.1.0.10.57312: Flags [F.], seq 204, ack 74, win 509, options [nop,nop,TS val 3644778115 ecr 3795740015], length 0
```

Le relevé a été fait avec un fichier nommé `/tmp/ch12-cap.pcap`, d'où son nom dans la
première ligne.

## Idée reçue

« tcpdump voit ce que le pare-feu laisse passer. » En réception, la capture se fait avant
les crochets netfilter : tcpdump voit un paquet que nftables jettera ensuite. Un SYN visible
dans la capture prouve donc qu'il est arrivé à l'interface, pas qu'il a atteint
l'application. C'est la porte d'entrée de [[dep-drops-noyau]].

## Relances probables

- **Pourquoi `-nn` et pas seulement `-n` ?** `-n` évite la résolution des adresses en noms,
  qui génère elle-même des requêtes DNS et ralentit l'affichage. Le second `n` évite aussi
  de traduire les ports en noms de services.
- **Comment capturer sur une longue durée sans remplir le disque ?** Avec une rotation de
  fichiers, `-C` et `-W`, décrite dans [[dep-intermittent]].
- **Que vois-tu si un pare-feu jette le SYN-ACK au retour ?** Côté client, le même SYN revient
  avec le même numéro de séquence, à une seconde d'intervalle : le noyau du labo garde un
  délai fixe pour les quatre premières retransmissions, réglage `tcp_syn_linear_timeouts`.
  Côté serveur, la capture montre les SYN-ACK partir.

## Sources

- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : options `-i`, `-n`, `-e`, `-c`, `-w`, `-r`, et le format des drapeaux TCP `[S]`, `[S.]`, `[P.]`, `[F.]`, `[R]`.
- #link https://www.tcpdump.org/manpages/pcap-filter.7.html — pcap-filter(7) : la syntaxe des filtres, primitives `host`, `net`, `port`, et l'accès aux bits avec `tcp[tcpflags]`.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5 — RFC 9293, section 3.5 « Establishing a Connection » : la poignée de main en trois segments SYN, SYN-ACK, ACK.
- #link https://docs.kernel.org/networking/ip-sysctl.html#tcp-variables — ip-sysctl, `tcp_syn_retries` et `tcp_syn_linear_timeouts` : six retransmissions du SYN, les quatre premières à intervalle fixe d'une seconde.
