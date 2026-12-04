---
id: tcp-fenetre-debit
titre: "Pourquoi un transfert entre deux régions plafonne-t-il bien en dessous du débit du lien ?"
niveau: 3
tags: [tcp, fenetre, debit, latence]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies le débit d'une connexion TCP à la latence, et pas seulement à
la bande passante. Il attend le produit débit × délai, le rôle de la fenêtre et de son
facteur d'échelle, et les réglages qui la bornent sous Linux. Répondre « il faut un plus gros
lien » ou « le réseau du fournisseur est lent » est la réponse qui l'inquiète.

## Réponse en 30 secondes

Une connexion TCP n'a jamais plus d'une fenêtre de données en vol sans acquittement. Elle
envoie donc au plus une fenêtre par aller-retour, et son débit maximal vaut la fenêtre
divisée par le RTT, le délai aller-retour. Pour remplir un lien, la fenêtre doit atteindre le
produit débit × délai : 1 Gbit/s sur 100 ms demande 12,5 Mo en vol. Le champ fenêtre de TCP
ne compte que 65 535 octets ; l'option de mise à l'échelle, négociée dans le SYN, permet
d'aller jusqu'à 1 Gio. Sous Linux, la fenêtre de réception est ensuite bornée par la valeur
maximale de `net.ipv4.tcp_rmem`. Avec une fenêtre de 64 Kio et 100 ms, on plafonne vers
5 Mbit/s quel que soit le lien.

## Comprendre

Dans le laboratoire, le lien entre le client et le serveur est virtuel et très rapide. On y
ajoute 50 ms de délai dans chaque sens avec `tc netem`, ce qui donne un RTT de 100 ms, comme entre deux
régions cloud éloignées. Trois mesures `iperf3` sur le même lien donnent trois
débits très différents :

| Fenêtre maximale | Débit mesuré |
|---|---|
| tampon imposé à 64 Kio par `iperf3 -w 64K` | 6,95 Mbit/s |
| `tcp_rmem` maximal réduit à 1 Mio sur le serveur | 52,9 Mbit/s |
| réglages par défaut, `tcp_rmem` maximal de 6 Mio | 292 Mbit/s |

Le lien n'a pas changé entre les trois essais : seule la fenêtre a changé, et le débit la suit
presque proportionnellement.

```diagram
type: sequence
caption: L'émetteur envoie une fenêtre, puis attend l'acquittement pendant un aller-retour ; le débit vaut la fenêtre divisée par le RTT.
actors: [émetteur, récepteur]
steps:
  - émetteur => récepteur: une fenêtre de segments, d'un coup
  - note émetteur: fenêtre pleine, il attend
  - récepteur --> émetteur: ACK, dès l'arrivée, après 50 ms
  - note émetteur: 100 ms après le premier envoi
  - émetteur => récepteur: la fenêtre suivante
```

Le mécanisme est celui du contrôle de flux. Le récepteur annonce dans chaque segment la place
libre dans son tampon, la fenêtre, et l'émetteur n'a pas le droit d'envoyer au-delà de ce qui
est acquitté plus cette fenêtre. Une fois la fenêtre envoyée, il attend : le premier
acquittement n'arrive qu'un RTT après le premier octet. Le débit maximal est donc la fenêtre
divisée par le RTT. Avec 64 Kio et 100 ms, cela fait 65 536 × 8 / 0,1, soit 5,2 Mbit/s. La
mesure donne un peu plus parce que le noyau double la taille de tampon demandée par
`setsockopt()`, comme le documente socket(7), et en réserve une partie à sa gestion interne.

Le produit débit × délai, ou BDP pour bandwidth-delay product, est la quantité de données qui
« tient » dans le tuyau. Pour un lien de 1 Gbit/s et 100 ms, c'est 10⁹ × 0,1 / 8, soit
12,5 Mo. Le champ fenêtre de l'en-tête TCP n'a que 16 bits, donc 65 535 octets au plus. La RFC
7323 ajoute l'option window scale : chaque côté annonce dans son SYN un décalage, jusqu'à 14,
qui multiplie la fenêtre par une puissance de 2 et la porte jusqu'à 1 Gio. Le `wscale 7` des deux SYN
capturés dans [[tcp-poignee-main]] veut dire que les deux côtés multiplient par 128. L'option n'existe que
si les deux SYN la portent : un équipement qui la retire du SYN condamne la connexion aux
65 535 octets.

Sous Linux, la fenêtre de réception grandit automatiquement entre les bornes de
`net.ipv4.tcp_rmem`, trois valeurs : minimum, valeur initiale, maximum. Le maximum de ce labo
est 6 Mio ; la documentation le dit compris entre 128 Kio et 32 Mio selon la mémoire. La mesure à 1 Mio montre qu'il borne bien le débit. Pour un lien long et rapide,
on relève ce maximum, sur le récepteur pour la fenêtre annoncée et dans `tcp_wmem` sur
l'émetteur. Une application qui fixe elle-même `SO_RCVBUF` désactive cet ajustement
automatique, et sa fenêtre reste alors à la valeur choisie.

Quand la fenêtre ne limite plus, le plafond suivant est la congestion : une perte sur un
long trajet fait chuter le débit bien plus fortement que sur un trajet court. La question
[[tcp-congestion]] le mesure.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2 : la question [[tcp-ports]] les crée. Ajoute 50 ms de délai à la sortie
de chaque interface, puis vérifie le RTT.

```bash
sudo ip netns exec ch06-c tc qdisc add dev veth-c root netem delay 50ms
sudo ip netns exec ch06-s tc qdisc add dev veth-s root netem delay 50ms
sudo ip netns exec ch06-c ping -c3 -q 10.6.0.2
```

- `tc qdisc add dev veth-c root` : installe une discipline de file à la racine de l'interface.
- `netem delay 50ms` : retarde chaque paquet sortant de 50 ms.
- `-c3` : trois requêtes.
- `-q` : n'affiche que le résumé.

```console
rtt min/avg/max/mdev = 100.054/100.066/100.083/0.012 ms
```

Lance le serveur `iperf3` en arrière-plan, puis un premier transfert avec un tampon de 64 Kio.
Calcule d'abord le débit attendu avec la formule fenêtre / RTT.

```bash
sudo ip netns exec ch06-s iperf3 -s -D
sudo ip netns exec ch06-c iperf3 -c 10.6.0.2 -t 8 -w 64K
```

- `-s` : mode serveur.
- `-D` : se détache et tourne en arrière-plan.
- `-c 10.6.0.2` : mode client vers ce serveur.
- `-t 8` : transfère pendant huit secondes.
- `-w 64K` : fixe la taille des tampons de socket à 64 Kio.

```console
[  5]   0.00-8.00   sec  6.62 MBytes  6.95 Mbits/sec    0             sender
[  5]   0.00-8.10   sec  6.62 MBytes  6.86 Mbits/sec                  receiver
```

Recommence sans `-w`, puis avec un plafond de réception réduit à 1 Mio sur le serveur.

```bash
sudo ip netns exec ch06-c iperf3 -c 10.6.0.2 -t 10
sudo ip netns exec ch06-s sysctl -w net.ipv4.tcp_rmem="4096 131072 1048576"
sudo ip netns exec ch06-c iperf3 -c 10.6.0.2 -t 8
```

- `-t 10` : transfère pendant dix secondes.
- `-w` (de `sysctl`) : écrit une nouvelle valeur, ici dans l'espace de noms du serveur seulement.
- `"4096 131072 1048576"` : minimum, valeur initiale et maximum du tampon de réception TCP.

```console
[  5]   0.00-10.00  sec   348 MBytes   292 Mbits/sec    0             sender
[  5]   0.00-10.10  sec   348 MBytes   289 Mbits/sec                  receiver
net.ipv4.tcp_rmem = 4096 131072 1048576
[  5]   0.00-8.00   sec  50.5 MBytes  52.9 Mbits/sec    0             sender
[  5]   0.00-8.10   sec  47.4 MBytes  49.1 Mbits/sec                  receiver
```

Remets la valeur par défaut et retire le délai.

```bash
sudo ip netns exec ch06-s sysctl -w net.ipv4.tcp_rmem="4096 131072 6291456"
sudo ip netns exec ch06-c tc qdisc del dev veth-c root
sudo ip netns exec ch06-s tc qdisc del dev veth-s root
```

- `tc qdisc del dev veth-c root` : retire la discipline `netem` de l'interface.

## Idée reçue

« Un lien de 10 Gbit/s permet de copier un fichier à 10 Gbit/s vers une autre région. » Une
seule connexion TCP est bornée par sa fenêtre divisée par le RTT. Sans fenêtre de plusieurs
dizaines de mégaoctets, elle n'utilise qu'une fraction du lien, d'où les outils de transfert
qui ouvrent plusieurs connexions en parallèle.

## Relances probables

**Comment vois-tu la fenêtre d'une connexion en cours ?** `ss -ti` affiche `wscale`,
`rcv_space`, `snd_wnd` et `cwnd`. La fenêtre de congestion `cwnd` est la seconde borne,
calculée par l'émetteur ; le débit suit la plus petite des deux.

**Pourquoi ouvrir plusieurs connexions accélère-t-il un transfert ?** Chaque connexion a sa
propre fenêtre, donc N connexions mettent N fenêtres en vol par aller-retour. C'est un
contournement : relever `tcp_rmem` et `tcp_wmem` traite la cause.

**Que change la latence pour un petit fichier ?** Un petit transfert ne dépend presque pas du
débit mais du nombre d'allers-retours : poignée de main TCP, négociation TLS, démarrage lent.
C'est l'un des arguments de QUIC, présenté dans [[tcp-quic]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc7323.html#section-2 — RFC 7323, section 2 « TCP Window Scale Option » : le décalage annoncé dans le SYN, limité à 14, pour des fenêtres jusqu'à 1 Gio.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.8.6 — RFC 9293, section 3.8.6 « Managing the Window » : l'émetteur ne dépasse pas la fenêtre annoncée par le récepteur.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_rmem` et `tcp_wmem` : minimum, valeur initiale et maximum des tampons TCP ; un `SO_RCVBUF` fixé par l'application désactive l'ajustement automatique.
- #link https://man7.org/linux/man-pages/man7/socket.7.html — socket(7), `SO_RCVBUF` : le noyau double la valeur demandée pour sa gestion interne.
- #link https://man7.org/linux/man-pages/man7/tcp.7.html — tcp(7), `tcp_moderate_rcvbuf` : l'ajustement automatique du tampon de réception, borné par le maximum de `tcp_rmem`.
- #link https://man7.org/linux/man-pages/man8/tc-netem.8.html — tc-netem(8) : l'option `delay` qui ajoute un délai fixe aux paquets sortants.
