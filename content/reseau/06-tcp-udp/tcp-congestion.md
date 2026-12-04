---
id: tcp-congestion
titre: "Contrôle de congestion : que font CUBIC et BBR, et qu'observes-tu sur une connexion ?"
niveau: 4
tags: [tcp, congestion, cubic, bbr]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares la fenêtre du récepteur de la fenêtre de congestion, et que tu
sais pourquoi un algorithme fondé sur la perte s'effondre sur un lien qui perd des paquets
sans être saturé. Il attend une lecture de `ss -ti` et un avis nuancé sur BBR. Annoncer « BBR
est toujours meilleur, il faut l'activer partout » est la réponse qui l'inquiète.

## Réponse en 30 secondes

En plus de la fenêtre annoncée par le récepteur, l'émetteur tient une fenêtre de congestion,
`cwnd`, qui estime ce que le réseau supporte ; il n'a jamais plus de données en vol que la
plus petite des deux. Au démarrage, le slow start double `cwnd` à chaque aller-retour, puis
l'algorithme ajuste. CUBIC, l'algorithme par défaut de Linux, interprète toute perte comme de
la congestion et réduit `cwnd` de 30 %. BBR construit un modèle du chemin, débit du goulot et
RTT minimal, et ne réagit pas directement aux pertes. Sur un lien à 100 ms et 5 % de pertes
aléatoires, j'ai mesuré moins de 1 Mbit/s avec CUBIC et environ 100 Mbit/s avec BBR. `ss -ti`
affiche l'algorithme, `cwnd`, `ssthresh` et les retransmissions.

## Comprendre

Dans le laboratoire, le lien entre client et serveur a un RTT de 100 ms, et `tc netem` jette
au hasard 5 % des paquets du client. Ce n'est pas de la congestion : aucune file ne déborde,
les pertes sont aléatoires, comme sur un lien radio dégradé. Sur ce même lien, CUBIC transfère
1 Mo en dix secondes, soit 839 kbit/s, et BBR 123 Mo, soit 103 Mbit/s. Pendant le transfert,
`ss -ti` montre la cause : CUBIC tient une `cwnd` de 7 segments, BBR de 3106.

```diagram
type: blocks
caption: CUBIC lit chaque perte comme un signal de congestion et réduit sa fenêtre ; BBR règle son débit sur le débit et le RTT qu'il mesure.
nodes:
  - {id: cubic, label: CUBIC, sub: "perte : cwnd × 0,7", at: [1, 1]}
  - {id: em, label: émetteur, sub: "cwnd, pacing", at: [2, 1], style: accent}
  - {id: goulot, label: goulot du chemin, sub: "file, pertes", at: [3, 1]}
  - {id: rec, label: récepteur, sub: "fenêtre annoncée", at: [4, 1]}
  - {id: bbr, label: BBR, sub: "modèle débit et RTT min", at: [2, 2]}
edges:
  - cubic -> em: réduit
  - bbr -> em: rythme
  - em -> goulot: segments
  - goulot -> rec
  - rec --> em: ACK, SACK
```

Le contrôle de congestion répond à un problème que le contrôle de flux ignore : le récepteur
peut avoir de la place alors que le réseau entre les deux est saturé. L'émetteur tient donc
une seconde fenêtre, `cwnd`, et ne garde jamais en vol plus que le minimum des deux. Au
démarrage, il ne connaît rien du chemin : le slow start, décrit par la RFC 5681, augmente
`cwnd` d'un segment par acquittement, ce qui la double à chaque aller-retour, jusqu'à une
perte ou jusqu'au seuil `ssthresh`. Ensuite commence la phase d'évitement de congestion.

CUBIC, normalisé par la RFC 9438, est l'algorithme par défaut sous Linux. Après une perte, il
réduit `cwnd` et `ssthresh` par un facteur de 0,7, puis fait regrimper la fenêtre selon une
fonction cubique du temps écoulé, qui revient vite près du niveau d'avant la perte puis
sonde prudemment au-delà. Ce comportement suppose qu'une perte signale une file pleine. Sur
un lien qui perd au hasard, chaque perte coupe la fenêtre sans raison, et avec 5 % de pertes
la fenêtre n'a jamais le temps de remonter : le `cwnd:7 ssthresh:7` du labo l'illustre.

BBR, pour Bottleneck Bandwidth and Round-trip propagation time, part d'une autre idée. À
chaque acquittement, il mesure le débit livré et le RTT, garde le débit maximal récent et le
RTT minimal, et en déduit le rythme d'envoi et la quantité en vol. Le code du noyau le dit en
tête de `tcp_bbr.c` : l'algorithme ne réagit pas directement aux pertes ni au délai. D'où sa
résistance aux pertes aléatoires, mais aussi ses limites : il retransmet beaucoup plus,
4900 segments contre 35 dans le labo, et sa spécification n'est encore qu'un brouillon de
l'IETF, quand CUBIC est une RFC. Le
module `bbr` doit aussi être chargé avant de pouvoir être choisi, ce que montre la liste
`tcp_available_congestion_control`.

L'algorithme se choisit par machine avec `net.ipv4.tcp_congestion_control`, par espace de
noms réseau, ou par socket avec l'option `TCP_CONGESTION`, ce que fait `iperf3 -C`.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2 : la question [[tcp-ports]] les crée. Ajoute 50 ms dans chaque sens et 5 %
de pertes à la sortie du client, charge le module BBR, et lance le serveur `iperf3`.

```bash
sudo ip netns exec ch06-c tc qdisc add dev veth-c root netem delay 50ms loss 5%
sudo ip netns exec ch06-s tc qdisc add dev veth-s root netem delay 50ms
sudo modprobe tcp_bbr
sudo ip netns exec ch06-c sysctl net.ipv4.tcp_available_congestion_control
sudo ip netns exec ch06-s iperf3 -s -D
```

- `netem delay 50ms loss 5%` : retarde chaque paquet sortant de 50 ms et en jette 5 % au hasard.
- `modprobe tcp_bbr` : charge le module noyau de BBR, partagé par tous les espaces de noms.
- `sysctl net.ipv4.tcp_available_congestion_control` : liste les algorithmes disponibles.
- `-s` : mode serveur ; `-D` : en arrière-plan.

```console
net.ipv4.tcp_available_congestion_control = reno cubic bbr
```

Prédis l'ordre de grandeur de chaque débit, puis lance deux transferts de dix secondes.

```bash
sudo ip netns exec ch06-c iperf3 -c 10.6.0.2 -t 10 -C cubic
sudo ip netns exec ch06-c iperf3 -c 10.6.0.2 -t 10 -C bbr
```

- `-c 10.6.0.2` : client vers ce serveur.
- `-t 10` : dix secondes.
- `-C cubic` : choisit l'algorithme de congestion de la connexion, par l'option de socket `TCP_CONGESTION`.

```console
[  5]   0.00-10.00  sec  1.00 MBytes   839 Kbits/sec   35             sender
[  5]   0.00-10.10  sec   896 KBytes   727 Kbits/sec                  receiver
[…]
[  5]   0.00-10.00  sec   123 MBytes   103 Mbits/sec  4900             sender
[  5]   0.00-10.10  sec   123 MBytes   102 Mbits/sec                  receiver
```

La colonne qui suit le débit compte les retransmissions. Pendant un transfert, dans un second
terminal, regarde l'état interne de la connexion de données :

```bash
sudo ip netns exec ch06-c ss -tin 'dport = :5201'
```

- `-tin` : sockets TCP (`-t`), détails internes (`-i`), numéros de port (`-n`).
- `'dport = :5201'` : seulement les connexions vers le port d'`iperf3`.

```console
ESTAB 0      110048      10.6.0.1:59648     10.6.0.2:5201
	 cubic wscale:7,7 rto:302 rtt:101.139/1.606 mss:1448 […] cwnd:7 ssthresh:7 bytes_sent:390997 bytes_retrans:23168 […] retrans:1/16 lost:1 sacked:9 […]
ESTAB 0      4170240      10.6.0.1:50122     10.6.0.2:5201
	 bbr wscale:7,7 rto:302 rtt:101.099/0.037 mss:1448 […] cwnd:3106 ssthresh:1482 […] bbr:(bw:191169784bps,mrtt:100,pacing_gain:1,cwnd_gain:2) […] retrans:16/1832 lost:16 sacked:1845 […]
```

La première ligne vient du transfert CUBIC, la seconde du transfert BBR. `bbr:(bw:…,mrtt:100…)`
montre le modèle : environ 191 Mbit/s estimés et un RTT minimal de 100 ms. Retire ensuite les
disciplines `netem` et arrête le serveur.

```bash
sudo ip netns exec ch06-c tc qdisc del dev veth-c root
sudo ip netns exec ch06-s tc qdisc del dev veth-s root
sudo ip netns pids ch06-s | xargs -r sudo kill
```

- `tc qdisc del dev veth-c root` : retire la discipline de l'interface.
- `ip netns pids ch06-s` : liste les processus de l'espace de noms, que `xargs -r` passe à `kill`.

## Idée reçue

« Les pertes viennent toujours de la congestion. » C'est l'hypothèse de CUBIC et de Reno, et
elle est vraie dans un réseau filaire où une perte signale une file pleine. Un lien radio, un
câble défectueux ou un équipement qui jette au hasard produisent des pertes sans congestion,
et un algorithme fondé sur la perte y sous-utilise le lien d'un facteur cent.

## Relances probables

**Faut-il passer tous les serveurs à BBR ?** Pas sans mesure. Le brouillon de l'IETF annonce un gain sur
les goulots à petite file ou à pertes aléatoires, mais le labo montre aussi cent fois plus de
retransmissions. On le teste sur les serveurs qui servent des clients lointains, en mesurant
débit, retransmissions et effet sur les autres flux du même goulot.

**Que veulent dire `retrans:1/16` et `lost:1` ?** Le premier nombre compte les segments
actuellement retransmis et non acquittés, le second le total des retransmissions de la
connexion ; `lost` compte les segments jugés perdus. La question [[tcp-retransmissions]]
relie ces valeurs aux compteurs de `nstat`.

**Pourquoi le slow start pénalise-t-il les petites requêtes ?** Une réponse de quelques
centaines de kilooctets se termine souvent avant que `cwnd` ait fini de doubler, donc elle
dépend du nombre d'allers-retours plus que du débit. D'où l'intérêt de réutiliser les
connexions, et l'argument de latence de [[tcp-quic]].

## Ce qui distingue une réponse senior

Un senior distingue les deux plafonds, fenêtre du récepteur et fenêtre de congestion, et sait
les lire tous deux dans `ss -ti` avant de toucher à un réglage. Il donne un ordre de grandeur
mesuré plutôt qu'un slogan, et sait qu'un changement d'algorithme modifie le comportement des
autres flux qui partagent le goulot. Il cite aussi le statut : CUBIC est une RFC, BBR un
brouillon de l'IETF.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc5681.html#section-3.1 — RFC 5681, section 3.1 « Slow Start and Congestion Avoidance » : `cwnd`, `ssthresh` et la croissance du slow start.
- #link https://www.rfc-editor.org/rfc/rfc9438.html#section-4.6 — RFC 9438, section 4.6 « Multiplicative Decrease » : CUBIC réduit `cwnd` et `ssthresh` avec βcubic = 0,7 lors d'une perte.
- #link https://datatracker.ietf.org/doc/draft-ietf-ccwg-bbr/ — IETF, brouillon « BBR Congestion Control » : le modèle débit du goulot et RTT, et le gain annoncé sur les pertes aléatoires.
- #link https://github.com/torvalds/linux/blob/v6.8/net/ipv4/tcp_bbr.c — Noyau Linux 6.8, `net/ipv4/tcp_bbr.c` : en tête du fichier, l'algorithme ne réagit pas directement aux pertes ni au délai.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_congestion_control` et `tcp_available_congestion_control`.
- #link https://man7.org/linux/man-pages/man7/tcp.7.html — tcp(7), option `TCP_CONGESTION` : choisir l'algorithme pour une socket.
- #link https://man7.org/linux/man-pages/man8/tc-netem.8.html — tc-netem(8) : les options `delay` et `loss`.
