---
id: cou-offloads
titre: "Pourquoi tcpdump montre-t-il des paquets de plusieurs dizaines de kilo-octets alors que la MTU est 1 500 ?"
niveau: 3
tags: [offload, tso, gso, tcpdump]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as déjà lu une vraie capture et si tu sais pourquoi elle ment un
peu. Il attend la notion de déchargement : le noyau confie le découpage en segments et le
calcul des sommes de contrôle à la carte, ou les repousse au dernier moment, et `tcpdump`
voit les paquets avant ce travail. Conclure à une MTU cassée ou à des paquets corrompus
devant `length 18824` ou `cksum incorrect` est l'erreur attendue.

## Réponse en 30 secondes

Pour économiser du processeur, le noyau ne découpe pas lui-même les données en segments.
Il passe à l'interface un gros bloc, jusqu'à 64 Ko, et c'est la carte
qui le découpe, c'est le TSO ; si elle ne sait pas, le noyau le découpe juste avant de le
lui remettre, c'est le GSO. À l'arrivée, le GRO fait l'inverse et recolle les segments
d'un même flux. Les sommes de contrôle TCP sont aussi calculées par la carte. `tcpdump`
copie le bloc remis à une carte qui fait du TSO, avant son découpage, et en réception le
bloc recollé : il voit donc des « paquets » plus gros que la MTU et des sommes de contrôle
marquées fausses. Sur le câble, tout respecte la MTU.

## Comprendre

Le cas concret est un téléchargement de 200 000 octets depuis le serveur web de `sb-b1`,
capturé sur sa propre interface. `tcpdump` affiche des segments de 7 240, 10 136, puis
18 824 octets de données, sur un lien dont la MTU est 1 500. Ce sont des multiples exacts
du MSS effectif de 1 448 octets : 7 240 vaut 5 fois 1 448, et 18 824 vaut 13 fois 1 448.
Après `ethtool -K eth0 tso off` sur `sb-b1`, la même capture ne montre plus que des
segments de 1 448 octets.

```diagram
type: blocks
caption: Avec le TSO, tcpdump copie le bloc remis à la carte, et le découpage en segments de 1 448 octets se fait après, dans la carte.
nodes:
  - {id: app, label: serveur web, sub: "écrit 200 000 octets", at: [1, 1], style: ext}
  - {id: tcp, label: pile TCP, sub: "bloc de 13 × 1 448 octets", at: [2, 1]}
  - {id: cap, label: tcpdump, sub: "voit length 18824", at: [2, 2], style: accent}
  - {id: nic, label: "carte : TSO", sub: "découpe en 13 segments", at: [3, 1]}
  - {id: wire, label: câble, sub: "13 trames de 1 514 octets", at: [4, 1], style: muted}
edges:
  - app -> tcp
  - tcp -> nic
  - tcp --> cap: copie
  - nic -> wire
```

Pourquoi le noyau fait-il cela ? Parce que traverser la pile réseau a un coût fixe par
paquet : routage, pare-feu, files d'attente. Traiter un bloc de 64 Ko au lieu d'une quarantaine de
segments de 1 448 octets divise ce coût d'autant. Le TSO, TCP Segmentation Offload, confie
le découpage à la carte : la documentation du noyau dit qu'elle segmente une seule trame
en plusieurs, de la taille indiquée par le noyau. Le GSO, Generic Segmentation Offload,
fait la même chose en logiciel pour les cartes qui ne savent pas, le plus tard possible,
juste avant de remettre les segments au pilote. Le labo montre une conséquence pratique :
avec le TSO coupé et le GSO actif, `tcpdump` voit déjà des segments de 1 448 octets, parce
que le GSO découpe avant le point où la capture copie les paquets en émission. Le GRO, Generic Receive Offload, est son complément en
réception : il recolle les segments consécutifs d'un même flux en un gros paquet avant de
les remettre à la pile.

La somme de contrôle suit la même logique. Le noyau laisse la somme TCP incomplète et
indique à la carte où la calculer ; la carte la remplit au moment d'émettre. Une capture
en émission voit donc la valeur provisoire, que `tcpdump -v` signale par `cksum 0x1445
(incorrect -> 0x32f3)`. Ce n'est pas une corruption : c'est un paquet qui n'a pas encore
reçu sa somme définitive.

Cela compte en dépannage. Une capture prise sur le serveur ne dit pas exactement ce qui
passe sur le câble ; pour le savoir, capture sur un équipement du chemin, ou désactive
temporairement ces déchargements avec `ethtool -K`. Ces fonctions expliquent aussi
certaines pannes réelles : un pilote qui gère mal le TSO dans un tunnel, ou une MTU
réduite que le GSO doit respecter, se diagnostiquent en coupant un déchargement à la fois.
Dans le labo, les interfaces sont des veth, des cartes virtuelles sans matériel, mais
elles annoncent les mêmes fonctions et le noyau les traite de la même façon.

## Vérifie-le toi-même

Démarre un serveur web dans `sb-b1`, avec un fichier de 200 000 octets.

```bash
mkdir -p /tmp/sb-www && head -c 200000 /dev/urandom > /tmp/sb-www/gros.bin
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `head -c 200000 /dev/urandom` : écrit 200 000 octets aléatoires.
- `-m http.server` : le serveur web livré avec Python, sur le port `80`.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier.

Liste les déchargements actifs sur l'interface d'un hôte.

```bash
sudo ip netns exec sb-a1 ethtool -k eth0
```

- `-k` : affiche les fonctions de déchargement de l'interface et leur état.

```console
rx-checksumming: on
tx-checksumming: on
scatter-gather: on
[…]
tcp-segmentation-offload: on
[…]
generic-segmentation-offload: on
generic-receive-offload: off
large-receive-offload: off [fixed]
```

Lance une capture des gros segments émis par le serveur, puis télécharge le fichier
depuis `sb-a1`. Prédis la plus grande longueur affichée.

```bash
sudo ip netns exec sb-b1 tcpdump -i eth0 -nn -c 6 'tcp src port 80 and greater 1000'
```

- `-i eth0` : capture sur la carte du serveur.
- `-nn` : n'affiche ni noms d'hôtes ni noms de services.
- `-c 6` : s'arrête après six paquets.
- `'tcp src port 80 and greater 1000'` : ne garde que les paquets émis par le serveur web
  et longs de plus de 1 000 octets.

```bash
sudo ip netns exec sb-a1 curl -s -o /dev/null http://10.2.0.10/gros.bin
```

- `-s` : mode silencieux.
- `-o /dev/null` : jette le fichier reçu.

```console
IP 10.2.0.10.80 > 10.1.0.10.51718: Flags [P.], seq 1613359770:1613367010, ack 1129785215, win 509, options [nop,nop,TS val 457782009 ecr 3620410443], length 7240: HTTP
IP 10.2.0.10.80 > 10.1.0.10.51718: Flags [P.], seq 7240:14480, ack 1, win 509, options [nop,nop,TS val 457782009 ecr 3620410443], length 7240: HTTP
IP 10.2.0.10.80 > 10.1.0.10.51718: Flags [P.], seq 14480:24616, ack 1, win 509, options […], length 10136: HTTP
IP 10.2.0.10.80 > 10.1.0.10.51718: Flags [P.], seq 24616:43440, ack 1, win 509, options […], length 18824: HTTP
[…]
```

Désactive maintenant TSO et GSO sur le serveur, relance la capture et le téléchargement.

```bash
sudo ip netns exec sb-b1 ethtool -K eth0 tso off gso off
```

- `-K` : modifie des fonctions de déchargement.
- `tso off` : coupe le découpage TCP par la carte.
- `gso off` : coupe le découpage logiciel tardif.

```console
IP 10.2.0.10.80 > 10.1.0.10.39548: Flags [.], seq 3597880175:3597881623, ack 852120788, win 509, options […], length 1448: HTTP
IP 10.2.0.10.80 > 10.1.0.10.39548: Flags [.], seq 1448:2896, ack 1, win 509, options […], length 1448: HTTP
IP 10.2.0.10.80 > 10.1.0.10.39548: Flags [.], seq 2896:4344, ack 1, win 509, options […], length 1448: HTTP
[…]
```

Chaque segment fait désormais 1 448 octets de données, soit un paquet IP de 1 500 octets
avec les 52 octets d'en-têtes IP et TCP. Le même essai avec `tso off` seul donne aussi
des longueurs de 1 448 : le GSO, resté actif, découpe avant la capture. Remets les déchargements, puis arrête le serveur
avec Ctrl+C.

```bash
sudo ip netns exec sb-b1 ethtool -K eth0 tso on gso on
```

- `tso on`, `gso on` : rétablit les deux déchargements.

## Idée reçue

« `cksum incorrect` dans tcpdump prouve que des paquets sont corrompus. » En émission, la
somme de contrôle est calculée après le point de capture, par la carte. Une somme fausse sur une capture d'émission est normale ; une somme
fausse vue par un équipement du chemin, ou des compteurs d'erreurs dans `ip -s link`, le
serait beaucoup moins.

## Relances probables

- **Quelle différence entre TSO et GSO ?** Le TSO est fait par la carte, le GSO par le
  noyau, en logiciel, juste avant le pilote, pour les cartes qui ne savent pas segmenter.
  Le résultat sur le câble est le même, mais seul le TSO fait voir de gros paquets à une
  capture d'émission.
- **Et en réception ?** Le GRO recolle les segments d'un même flux avant la pile ; une
  capture sur le récepteur peut donc aussi montrer des paquets plus gros que la MTU.
- **Pourquoi ces paquets ne déclenchent-ils pas d'erreur de MTU ?** Parce que le noyau sait
  qu'ils seront découpés à la taille du MSS. La taille qui compte est celle de chaque
  segment produit, comparée à la MTU. Voir [[cou-mtu-mss]].

## Sources

- #link https://docs.kernel.org/networking/segmentation-offloads.html — Segmentation Offloads : le TSO, où la carte segmente une trame en plusieurs, le GSO, déchargement purement logiciel, et le GRO, son complément en réception.
- #link https://docs.kernel.org/networking/checksum-offloads.html — Checksum Offloads : le noyau indique à la carte où calculer et écrire la somme de contrôle (`csum_start`, `csum_offset`).
- #link https://man7.org/linux/man-pages/man8/ethtool.8.html — ethtool(8) : les options `-k`, pour afficher, et `-K`, pour modifier les fonctions de déchargement.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : l'option `-nn`, `-c` et les primitives de filtre `greater` et `src port`.
