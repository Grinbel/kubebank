---
id: dep-drops-noyau
titre: "Le paquet arrive à la carte mais pas à l'application : où le noyau l'a-t-il jeté ?"
niveau: 3
tags: [depannage, noyau, nftables, compteurs]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu peux descendre sous tcpdump. Il attend que tu connaisses les
étages qu'un paquet traverse après la carte, les compteurs qui avouent un rejet à chaque
étage, et l'outil qui donne la raison exacte d'un rejet. La réponse qui inquiète s'arrête à
« tcpdump voit le SYN, donc le problème est dans l'application ».

## Réponse en 30 secondes

tcpdump capture le paquet juste après la carte, avant le pare-feu et avant la pile TCP. Un
paquet visible dans la capture peut donc encore être jeté plus haut. Je remonte les étages
avec leurs compteurs. `ip -s link` montre les rejets de l'interface. `nstat` montre les
compteurs SNMP du noyau : un paquet compté en `IpInReceives` mais jamais en `TcpInSegs` a
disparu entre IP et TCP. Les compteurs des règles nftables désignent la règle qui jette.
Enfin, le point de trace `skb:kfree_skb`, lu avec perf, donne pour chaque paquet libéré une
raison explicite comme `NETFILTER_DROP` et la fonction du noyau qui l'a jeté.

## Comprendre

Dans le laboratoire, une règle nftables sur `sb-b1` jette le port 80. Depuis `sb-a1`, curl
attend trois secondes et abandonne. Une capture sur `sb-b1` montre pourtant le SYN arriver,
puis le même SYN retransmis une seconde plus tard. Le paquet est bien sur la machine ; il
reste à savoir où il meurt. Les compteurs de l'interface ne bougent pas en erreurs :
`errors 0`, `dropped 0`. La carte n'y est pour rien.

```diagram
type: blocks
caption: tcpdump voit le paquet en bas ; chaque étage au-dessus a son compteur de rejets.
nodes:
  - {id: carte, label: interface eth0, sub: "ip -s link : dropped", at: [1, 1]}
  - {id: tap, label: tcpdump, sub: "copie ici", at: [1, 2], style: ext}
  - {id: ip, label: couche IP, sub: "nstat : IpInReceives", at: [2, 1]}
  - {id: nft, label: nftables input, sub: "counter … drop", at: [3, 1], style: accent}
  - {id: tcp, label: pile TCP, sub: "nstat : TcpInSegs", at: [4, 1]}
  - {id: app, label: socket de l'appli, sub: "ss -tlnp", at: [4, 2], style: muted}
edges:
  - carte -> tap
  - carte -> ip
  - ip -> nft
  - nft -> tcp: jamais atteint
  - tcp -> app
```

`nstat` lit les compteurs SNMP du noyau, ceux de `/proc/net/snmp` et `/proc/net/netstat`, et
affiche par défaut ce qui a changé depuis son dernier appel. Après la requête, il affiche
`IpInReceives 3` et aucune ligne TCP : trois paquets sont entrés dans la couche IP, et aucun
n'a été remis à TCP. Le rejet se situe donc entre les deux, là où se trouvent le routage
d'entrée et les crochets netfilter. Le compteur de la règle confirme : `tcp dport 80
counter packets 3 bytes 180 drop`, trois SYN de 60 octets.

Quand aucune règle ne porte de compteur, ou que la cause est ailleurs, le noyau la donne
lui-même. Chaque paquet libéré sur un chemin d'échec passe par le point de trace
`skb:kfree_skb`, qui porte la fonction appelante et une raison. Enregistré avec `perf
record`, il affiche `location=nft_do_chain+0x3da reason: NETFILTER_DROP`, soit un rejet par
une chaîne nftables. D'autres raisons courantes désignent d'autres étages : `NO_SOCKET`
quand aucune socket n'attend ce port, `IP_RPFILTER` pour le filtrage du chemin de retour,
`TCP_CSUM` pour une somme de contrôle fausse. Le point de trace voit tout le système, pas
seulement un netns : sur une machine chargée, filtre sur l'heure ou sur le processus.

Un second cas montre un compteur parlant. Un datagramme UDP envoyé vers un port fermé de
`sb-b1` fait monter `UdpNoPorts`, et le noyau répond par un ICMP « port injoignable », visible
dans `IcmpOutDestUnreachs`. Les deux compteurs ensemble racontent l'histoire sans capture.

Retiens l'ordre : capture pour prouver l'arrivée, `ip -s link` pour la carte, `nstat` pour
situer l'étage, compteurs nftables pour la règle, `kfree_skb` pour la raison. La lecture des
règles nftables et de leurs compteurs est traitée dans le chapitre NAT et pare-feu, par
exemple dans [[cld-sg-nacl]] pour l'équivalent cloud.

## Vérifie-le toi-même

Pose la règle de rejet sur `sb-b1`, remets `nstat` à zéro, et garde le serveur web lancé.

```bash
sudo ip netns exec sb-b1 nstat -n
sudo ip netns exec sb-b1 nft add table inet filtre
sudo ip netns exec sb-b1 nft add chain inet filtre input '{ type filter hook input priority 0; policy accept; }'
sudo ip netns exec sb-b1 nft add rule inet filtre input tcp dport 80 counter drop
```

- `ip netns exec sb-b1` : agit dans le netns `sb-b1`.
- `nstat -n` : met à jour l'historique sans rien afficher ; le prochain appel ne montrera
  que les changements.
- `type filter hook input priority 0; policy accept;` : chaîne des paquets destinés à la
  machine, qui laisse passer par défaut.
- `tcp dport 80 counter drop` : compte puis jette tout segment vers le port 80.

Enregistre le point de trace pendant six secondes et lance la requête pendant ce temps.

```bash
sudo timeout 6 perf record -q -e skb:kfree_skb -a -o /tmp/ch12-perf.data
sudo ip netns exec sb-a1 curl -sS --max-time 3 http://10.2.0.10/
```

- `timeout 6` : arrête perf après six secondes.
- `-q` : perf reste silencieux.
- `-e skb:kfree_skb` : enregistre ce point de trace.
- `-a` : sur tous les processeurs, donc tout le système.
- `-o /tmp/ch12-perf.data` : fichier de sortie.
- `-sS` et `--max-time 3` : curl muet sauf l'erreur, abandon après trois secondes.

```console
curl: (28) Connection timed out after 3002 milliseconds
```

Lis maintenant les compteurs, puis la raison donnée par le noyau.

```bash
sudo ip netns exec sb-b1 ip -s link show eth0
sudo ip netns exec sb-b1 nft list chain inet filtre input
sudo ip netns exec sb-b1 nstat
sudo perf script -i /tmp/ch12-perf.data | grep -i netfilter | head -5
```

- `-s link show eth0` : statistiques de l'interface.
- `list chain inet filtre input` : la chaîne avec ses compteurs.
- `nstat` : les compteurs qui ont changé depuis `nstat -n`.
- `perf script -i` : relit l'enregistrement en texte.
- `grep -i netfilter` : garde les lignes qui contiennent ce mot, sans tenir compte de la casse.
- `head -5` : les cinq premières.

```console
[…]
    RX:  bytes packets errors dropped  missed   mcast           
         56162     549      0       0       0       0 
[…]
table inet filtre {
	chain input {
		type filter hook input priority filter; policy accept;
		tcp dport 80 counter packets 3 bytes 180 drop
	}
}
#kernel
IpInReceives                    3                  0.0
IpExtInOctets                   180                0.0
IpExtInNoECTPkts                3                  0.0
            curl 2648040 [002] 193182.001480: skb:kfree_skb: skbaddr=0xffff8da2905784e8 protocol=2048 location=nft_do_chain+0x3da reason: NETFILTER_DROP
[…]
         swapper       0 [002] 193183.003935: skb:kfree_skb: skbaddr=0xffff8da2905784e8 protocol=2048 location=nft_do_chain+0x3da reason: NETFILTER_DROP
         swapper       0 [002] 193184.026974: skb:kfree_skb: skbaddr=0xffff8da2905784e8 protocol=2048 location=nft_do_chain+0x3da reason: NETFILTER_DROP
```

Les trois lignes datées à une seconde d'intervalle sont le SYN et ses deux retransmissions.
La ligne retirée venait d'un autre netns de la machine. Retire la règle, puis envoie un
datagramme UDP vers un port fermé.

```bash
sudo ip netns exec sb-b1 nft delete table inet filtre
sudo ip netns exec sb-b1 nstat -n
sudo ip netns exec sb-a1 bash -c 'echo test > /dev/udp/10.2.0.10/9999'
sudo ip netns exec sb-b1 nstat
```

- `delete table inet filtre` : supprime la table et sa règle.
- `bash -c '...'` : lance la commande dans un bash ; `/dev/udp/10.2.0.10/9999` est un
  chemin spécial de bash qui envoie l'écriture en UDP vers cette adresse et ce port.

```console
#kernel
IpInReceives                    1                  0.0
IpInDelivers                    1                  0.0
IpOutRequests                   1                  0.0
IpOutTransmits                  1                  0.0
IcmpOutMsgs                     1                  0.0
IcmpOutDestUnreachs             1                  0.0
IcmpMsgOutType3                 1                  0.0
UdpNoPorts                      1                  0.0
IpExtInOctets                   33                 0.0
IpExtOutOctets                  61                 0.0
IpExtInNoECTPkts                1                  0.0
```

## Idée reçue

« Si tcpdump voit le paquet, le pare-feu l'a laissé passer. » La capture se fait avant les
crochets netfilter d'entrée. Dans le labo, tcpdump montre chaque SYN alors que la règle
nftables les jette tous les trois.

## Relances probables

- **Que regardes-tu si `ip -s link` montre des `dropped` qui montent ?** La carte ou sa
  file de réception déborde avant même la pile IP. `ethtool -S` donne alors les compteurs
  propres au pilote, et la cause est souvent un débit trop élevé pour le processeur qui
  traite les interruptions.
- **Comment voir un rejet par rp_filter ?** Le compteur `TcpExtIPReversePathFilter` de
  `nstat` monte, et `kfree_skb` affiche la raison `IP_RPFILTER`. Le cas est déroulé dans
  [[dep-asymetrie]].
- **Pourquoi `nstat` plutôt que `netstat -s` ?** `nstat` affiche les différences depuis son
  dernier appel, donc seulement ce que ton test a fait bouger, avec les noms exacts des
  compteurs du noyau.

## Sources

- #link https://man7.org/linux/man-pages/man8/nstat.8.html — nstat(8) : lit les compteurs SNMP du noyau et affiche les variations depuis le dernier appel ; `-n` met à jour l'historique sans rien afficher.
- #link https://docs.kernel.org/networking/statistics.html — Interface statistics : les compteurs d'interface, dont `rx_dropped`, et leur lecture par `ip -s link`.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8) : l'instruction `counter` et le verdict `drop`.
- #link https://man7.org/linux/man-pages/man1/perf-record.1.html — perf-record(1) : options `-e`, `-a`, `-o` et `-q`.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : la capture par l'interface de paquets du noyau.
