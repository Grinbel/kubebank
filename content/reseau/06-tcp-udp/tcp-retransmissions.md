---
id: tcp-retransmissions
titre: "Comment repères-tu des pertes et des retransmissions avec ss et nstat ?"
niveau: 4
tags: [tcp, retransmission, nstat, ss]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais prouver une perte de paquets sur une machine Linux sans
capture, avec les compteurs du noyau. Il attend les deux façons dont TCP détecte une perte,
retransmission rapide et expiration du RTO, et les compteurs qui les distinguent. Répondre
« je lance Wireshark » sans savoir ce que `ss -ti` et `nstat` affichent déjà est la réponse
qui l'inquiète.

## Réponse en 30 secondes

TCP détecte une perte de deux façons. La retransmission rapide part quand des acquittements
sélectifs, les SACK, montrent que des segments suivants sont arrivés : on renvoie le trou sans
attendre. L'expiration du RTO, le délai de retransmission, est le dernier recours quand plus
rien ne revient, et elle fait retomber la fenêtre de congestion à presque rien. Pour une
connexion, `ss -ti` affiche `rto`, `retrans`, `lost` et `bytes_retrans`. Pour toute la
machine, `nstat` donne `TcpRetransSegs` à rapporter au total des segments émis, et des compteurs
`TcpExt` qui séparent les retransmissions rapides des expirations, comme `TCPFastRetrans` et
`TCPTimeouts`. Quelques dixièmes de pour cent de retransmission sont courants ; plusieurs pour
cent signalent un problème.

## Comprendre

Dans le laboratoire, le lien a un RTT de 100 ms et le client perd 5 % de ses paquets. Après un
transfert `iperf3` de dix secondes, `nstat` affiche 706 segments neufs et 41 retransmis, soit
5,5 % des 747 segments émis, et 41 retransmissions rapides, 16 épisodes de récupération par SACK et aucune
expiration de RTO : le compteur `TCPTimeouts`, resté à zéro, n'apparaît même pas.

```diagram
type: sequence
caption: Les SACK signalent ce qui est arrivé au-delà du trou ; l'émetteur renvoie le segment manquant sans attendre l'expiration du RTO.
actors: [émetteur, récepteur]
steps:
  - émetteur -> récepteur: segment 1
  - émetteur -> récepteur: segment 2, perdu
  - émetteur -> récepteur: segments 3, 4, 5
  - récepteur --> émetteur: ACK 2, SACK 3-5
  - note émetteur: trou détecté
  - émetteur => récepteur: retransmission rapide du segment 2
  - récepteur --> émetteur: ACK 6
  - == si plus rien ne revient ==
  - note émetteur: RTO expiré, cwnd à 1, RTO doublé
```

Un émetteur TCP garde chaque segment jusqu'à son acquittement. Pour décider qu'un segment est
perdu, il dispose d'abord d'indices rapides. Les acquittements sélectifs, ou SACK, négociés
dans le SYN, permettent au récepteur de dire « j'attends toujours le segment 2, mais j'ai reçu
3 à 5 ». L'émetteur en déduit la perte et renvoie le segment 2 en un aller-retour environ :
c'est la retransmission rapide, suivie d'une phase de récupération où la fenêtre de
congestion est réduite mais pas effondrée. Linux utilise aussi RACK, seule détection de perte
prise en charge selon la documentation de `tcp_recovery`, et décrit avec TLP par la RFC 8985, qui juge un segment perdu quand un segment envoyé après lui a été acquitté, et envoie
une sonde en fin de flux pour provoquer un SACK.

Le RTO est le filet de sécurité. Il est calculé à partir du RTT lissé et de sa variation,
selon la RFC 6298, avec une valeur initiale d'une seconde et un plancher de 200 ms sous Linux.
Le `rto:301` de `ss` dans le labo correspond à un RTT de 100 ms plus la marge. Quand il expire,
l'émetteur suppose le pire : il retransmet, ramène la fenêtre de congestion à un segment et
double le RTO pour la tentative suivante. Une connexion qui enchaîne les expirations passe
donc des secondes sans rien envoyer, ce que l'application vit comme un gel.

D'où la lecture des compteurs. `TcpOutSegs` exclut les retransmissions, comme le précise
la documentation du noyau : le taux de retransmission global est donc `TcpRetransSegs`
divisé par la somme `TcpOutSegs` plus `TcpRetransSegs`. Des `TCPFastRetrans` sans `TCPTimeouts` désignent des pertes isolées
que SACK répare vite. Des `TCPTimeouts` qui montent désignent des pertes en rafale ou un chemin
coupé, bien plus graves pour la latence. Côté connexion, `ss -ti` affiche `retrans:X/Y`, avec
X les segments retransmis en attente d'acquittement et Y le total de la connexion, `lost` les
segments jugés perdus, et `bytes_retrans` le volume renvoyé : 44 888 octets sur 725 485 dans
le labo, soit 6 %.

Un détail de `nstat` trompe souvent : par défaut, il affiche l'écart depuis son dernier appel
et cache les compteurs nuls. `nstat -n` remet la référence à zéro avant un test ; `nstat -az`
affiche les valeurs absolues, nulles comprises.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2 : la question [[tcp-ports]] les crée. Ajoute 50 ms de délai dans chaque
sens et 5 % de pertes à la sortie du client, lance le serveur `iperf3`, puis remets la
référence de `nstat` à zéro.

```bash
sudo ip netns exec ch06-c tc qdisc add dev veth-c root netem delay 50ms loss 5%
sudo ip netns exec ch06-s tc qdisc add dev veth-s root netem delay 50ms
sudo ip netns exec ch06-s iperf3 -s -D
sudo ip netns exec ch06-c nstat -n
```

- `netem delay 50ms loss 5%` : 50 ms de délai et 5 % des paquets jetés au hasard.
- `-s` : `iperf3` en mode serveur ; `-D` : en arrière-plan.
- `-n` (de `nstat`) : met à jour la référence sans rien afficher.

Prédis le taux de retransmission, puis lance un transfert et, pendant qu'il tourne, l'état
de la connexion.

```bash
sudo ip netns exec ch06-c iperf3 -c 10.6.0.2 -t 10
sudo ip netns exec ch06-c ss -tin 'dport = :5201'
```

- `-c 10.6.0.2` : client vers ce serveur ; `-t 10` : dix secondes.
- `-tin` : sockets TCP (`-t`) avec détails internes (`-i`) et numéros de port (`-n`).
- `'dport = :5201'` : seulement les connexions vers le port d'`iperf3`.

```console
ESTAB 0      273672      10.6.0.1:55560     10.6.0.2:5201
	 cubic wscale:7,7 rto:301 rtt:100.382/0.469 mss:1448 pmtu:1500 rcvmss:536 advmss:1448 cwnd:6 ssthresh:5 bytes_sent:725485 bytes_retrans:44888 bytes_acked:671910 segs_out:504 segs_in:168 data_segs_out:502 send 692395bps […] unacked:6 retrans:0/31 […]
[…]
[  5]   0.00-10.00  sec  1.12 MBytes   944 Kbits/sec   41             sender
[  5]   0.00-10.10  sec   896 KBytes   727 Kbits/sec                  receiver
```

Lis ensuite les compteurs de la machine cliente.

```bash
sudo ip netns exec ch06-c nstat TcpOutSegs TcpRetransSegs TcpExtTCPSackRecovery TcpExtTCPLossProbes TcpExtTCPTimeouts TcpExtTCPSackRecoveryFail TcpExtTCPFastRetrans
```

- `nstat` suivi de noms : n'affiche que ces compteurs, en écart depuis la référence.

```console
#kernel
TcpOutSegs                      706                0.0
TcpRetransSegs                  41                 0.0
TcpExtTCPSackRecovery           16                 0.0
TcpExtTCPFastRetrans            41                 0.0
```

Quatre des sept compteurs demandés manquent : ils sont restés à zéro, donc ni sonde de fin de
flux, ni expiration de RTO, ni échec de récupération. Retire les disciplines `netem` et arrête
le serveur.

```bash
sudo ip netns exec ch06-c tc qdisc del dev veth-c root
sudo ip netns exec ch06-s tc qdisc del dev veth-s root
sudo ip netns pids ch06-s | xargs -r sudo kill
```

- `tc qdisc del dev veth-c root` : retire la discipline de l'interface.
- `ip netns pids ch06-s` : liste les processus de l'espace de noms ; `xargs -r` les passe à `kill`.

## Idée reçue

« Toute retransmission est une perte réseau. » Une retransmission peut être inutile : un
paquet simplement retardé ou réordonné déclenche parfois un renvoi alors que l'original
arrive ensuite. Linux le détecte et compte ces cas à part, dans des compteurs comme
`TCPSpuriousRTOs` et `TCPDSACKRecv` : un taux de retransmission élevé avec beaucoup de DSACK
désigne du réordonnancement plutôt que des pertes.

## Relances probables

**Comment trouves-tu la connexion qui retransmet le plus ?** `ss -ti` sur la machine, trié sur
`retrans` ou `bytes_retrans`, puis on regroupe par adresse distante pour voir si une
destination ou un chemin concentre les pertes.

**Pourquoi un RTO expiré est-il si coûteux ?** La fenêtre de congestion retombe à un segment
et le RTO double à chaque nouvelle expiration, donc la connexion repart en slow start après
une attente d'au moins 200 ms, souvent bien plus. La question [[tcp-congestion]] montre l'effet
d'une perte sur le débit.

**Où se situe la perte, chez toi ou sur le chemin ?** Les compteurs de l'interface, `ip -s
link`, montrent les paquets jetés par la carte ou la file locale. S'ils restent à zéro alors que
TCP retransmet, la perte est plus loin sur le chemin.

## Ce qui distingue une réponse senior

Un senior lit un taux, pas un nombre : des retransmissions rapportées aux segments envoyés, et
séparées entre récupérations rapides et expirations. Il sait que `nstat` montre des écarts et
cache les zéros, et il compare avec les compteurs d'interface pour situer la perte. Enfin, il
relie le symptôme à son effet : une expiration de RTO coûte au moins 200 ms, ce qui se voit
directement dans les percentiles hauts de latence.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc6298.html#section-2 — RFC 6298, section 2 « The Basic Algorithm » : calcul du RTO à partir du RTT lissé et de sa variance, valeur initiale d'une seconde.
- #link https://www.rfc-editor.org/rfc/rfc8985.html — RFC 8985, « The RACK-TLP Loss Detection Algorithm for TCP » : détection de perte par l'ordre des envois et sonde de fin de flux.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.8.1 — RFC 9293, section 3.8.1 « Retransmission Timeout » : le doublement du RTO après expiration.
- #link https://github.com/torvalds/linux/blob/v6.8/include/net/tcp.h — Noyau Linux 6.8, `include/net/tcp.h` : `TCP_TIMEOUT_INIT` d'une seconde, `TCP_RTO_MIN` de 200 ms et `TCP_RTO_MAX` de 120 s.
- #link https://github.com/iproute2/iproute2/blob/main/misc/ss.c — iproute2, `misc/ss.c` : `retrans:%u/%u` affiche `tcpi_retrans` puis `tcpi_total_retrans`.
- #link https://man7.org/linux/man-pages/man8/nstat.8.html — nstat(8) : écarts depuis le dernier appel par défaut, `-n` pour mettre à jour la référence, `-a` pour les valeurs absolues, `-z` pour les compteurs nuls.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_recovery` : RACK est la seule détection de perte prise en charge.
- #link https://docs.kernel.org/networking/snmp_counter.html — SNMP counter : `TcpOutSegs` exclut les segments retransmis ; signification de `TCPFastRetrans`, `TCPLossProbes`, `TCPSpuriousRTOs` et `TCPDSACKRecv`.
