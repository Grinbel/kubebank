---
id: dep-perf-reseau
titre: "Comment mesures-tu un débit réseau sans te mentir ?"
niveau: 4
tags: [depannage, iperf3, debit, tcp]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu sais ce que mesure un test de débit et ce qui le limite vraiment.
Il attend iperf3, la comparaison entre un et plusieurs flux, la lecture du processeur, et le
lien entre fenêtre TCP, latence et débit. La réponse qui inquiète copie un fichier avec
`scp`, lit un chiffre et conclut sur la capacité du lien.

## Réponse en 30 secondes

Je mesure avec iperf3 entre les deux machines concernées, jamais avec une copie de fichier
qui mêle disque, chiffrement et réseau. Je lance un flux, puis plusieurs avec `-P` : si
quatre flux font beaucoup mieux qu'un, la limite n'est pas le lien mais un flux unique,
souvent sa fenêtre TCP ou le processeur qui le traite. Je lis l'usage processeur d'iperf3
avec `-V`, car à 100 % c'est le processeur qui plafonne. Enfin je relie débit, fenêtre et
latence : un flux TCP ne dépasse pas sa fenêtre divisée par l'aller-retour. Sur un chemin à
forte latence, une petite fenêtre suffit à brider un lien rapide.

## Comprendre

Dans le laboratoire, un flux iperf3 de `sb-a1` vers `sb-b1` atteint 29,4 Gbit/s pendant cinq
secondes. Ce chiffre ne dit rien d'un câble : les deux machines sont des netns reliés par
des paires veth, et tout se passe en mémoire. La sortie détaillée le dit d'ailleurs :
`local/sender 100.0%`, le processeur de l'émetteur est saturé. Avec quatre flux, le total
monte à 94,8 Gbit/s, parce que le travail se répartit sur plusieurs cœurs. Un flux unique
était donc limité par un cœur, pas par le « réseau ».

```diagram
type: blocks
caption: Le débit d'un flux est plafonné par le plus petit de trois goulets ; seul le dernier est le lien.
nodes:
  - {id: cpu, label: processeur, sub: "un cœur par flux", at: [1, 1]}
  - {id: fen, label: fenêtre / RTT, sub: "données en vol", at: [2, 1], style: accent}
  - {id: lien, label: lien, sub: "capacité, perte, MTU", at: [3, 1]}
  - {id: flux, label: débit mesuré, at: [2, 2], style: ext}
edges:
  - cpu -> flux
  - fen -> flux
  - lien -> flux
```

Le deuxième goulet est la fenêtre. TCP n'envoie pas plus de données non acquittées que la
fenêtre ne l'autorise, puis attend les accusés de réception, qui reviennent après un
aller-retour. Le débit d'un flux est donc borné par la fenêtre divisée par le RTT, Round
Trip Time, le temps d'aller-retour. Pose 20 ms de délai sur le lien `to-r2` : avec les
réglages automatiques du noyau, le flux tombe à 1,48 Gbit/s. Impose ensuite une petite
mémoire de socket avec `-w 64K` : le flux chute à 36,5 Mbit/s. Ce débit correspond à
environ 91 Ko en vol pendant 20 ms. Le noyau double la taille demandée pour sa propre
comptabilité, et seule une partie sert de fenêtre annoncée, d'où un ordre de grandeur et
non un calcul exact.

Le troisième goulet est le lien lui-même : sa capacité, sa perte et sa MTU, Maximum
Transmission Unit, la taille maximale d'un paquet. Une perte, même faible, fait réduire la
fenêtre de congestion, comme le montre la colonne `Retr` d'iperf3 qui compte les
retransmissions : 2852 avec quatre flux en concurrence, 0 avec un seul. Une MTU plus
petite que prévu, dans un tunnel par exemple, multiplie les paquets et le travail par
octet.

Mesurer sans se mentir revient donc à isoler chaque goulet. Un flux, puis plusieurs, pour
séparer la limite par flux de la limite du lien. Le processeur des deux côtés, pour écarter
la machine. La latence, pour savoir quelle fenêtre il faut. Les tests se font dans les
deux sens, avec `-R`, parce qu'un chemin peut être asymétrique, et sur une durée
suffisante pour dépasser la montée en régime de TCP. Le labo tourne en outre sur une
machine partagée : un autre processus peut changer le résultat d'un essai à l'autre.

## Vérifie-le toi-même

Lance un serveur iperf3 sur `sb-b1`, puis un flux unique en mode détaillé. Prédis si le
processeur ou le réseau plafonne.

```bash
sudo ip netns exec sb-b1 iperf3 -s -B 10.2.0.10 -D
sudo ip netns exec sb-a1 iperf3 -c 10.2.0.10 -t 5 -V
```

- `ip netns exec sb-b1` : lance la commande dans le netns `sb-b1`.
- `-s` : mode serveur ; `-B 10.2.0.10` : écoute sur cette adresse ; `-D` : passe en
  arrière-plan.
- `-c 10.2.0.10` : mode client vers ce serveur.
- `-t 5` : mesure pendant cinq secondes.
- `-V` : sortie détaillée, avec l'usage processeur des deux côtés.

```console
[ ID] Interval           Transfer     Bitrate         Retr
[  5]   0.00-5.00   sec  17.1 GBytes  29.4 Gbits/sec    0             sender
[  5]   0.00-5.00   sec  17.1 GBytes  29.4 Gbits/sec                  receiver
CPU Utilization: local/sender 100.0% (0.7%u/99.3%s), remote/receiver 86.1% (5.9%u/80.2%s)
snd_tcp_congestion cubic
rcv_tcp_congestion cubic
```

Passe à quatre flux parallèles.

```bash
sudo ip netns exec sb-a1 iperf3 -c 10.2.0.10 -t 5 -P 4
```

- `-P 4` : quatre flux TCP en parallèle ; la ligne `[SUM]` donne le total.

```console
[SUM]   0.00-5.00   sec  55.2 GBytes  94.8 Gbits/sec  2852             sender
[SUM]   0.00-5.00   sec  55.2 GBytes  94.8 Gbits/sec                  receiver
```

Ajoute 20 ms de latence sur le lien, puis compare les réglages automatiques et une petite
mémoire de socket.

```bash
sudo ip netns exec sb-r1 tc qdisc add dev to-r2 root netem delay 20ms limit 10000
sudo ip netns exec sb-a1 iperf3 -c 10.2.0.10 -t 5
sudo ip netns exec sb-a1 iperf3 -c 10.2.0.10 -t 5 -w 64K
sudo ip netns exec sb-r1 tc qdisc del dev to-r2 root
```

- `tc qdisc add dev to-r2 root netem delay 20ms` : retarde de 20 ms les paquets sortant de
  `sb-r1` vers `sb-r2`.
- `limit 10000` : agrandit la file de netem à 10 000 paquets, pour qu'elle ne déborde pas
  et ne crée pas de perte à la place du délai.
- `-w 64K` : demande une mémoire de socket de 64 Kio, ce qui borne la fenêtre TCP.
- `tc qdisc del` : retire le délai.

```console
[  5]   0.00-5.00   sec   881 MBytes  1.48 Gbits/sec   32             sender
[  5]   0.00-5.02   sec   881 MBytes  1.47 Gbits/sec                  receiver
[  5]   0.00-5.00   sec  21.8 MBytes  36.5 Mbits/sec    0             sender
[  5]   0.00-5.02   sec  21.6 MBytes  36.1 Mbits/sec                  receiver
```

Tes chiffres dépendront de ton processeur. Le rapport entre les essais, lui, se reproduit.

## Idée reçue

« J'ai copié un fichier à 80 Mo/s, donc le lien fait 640 Mbit/s. » Une copie mesure le
disque des deux côtés, le chiffrement de `scp` et un seul flux TCP avec sa fenêtre. Elle
donne une borne basse d'un ensemble, pas la capacité du lien.

## Relances probables

- **Pourquoi plusieurs flux font-ils mieux qu'un sur un lien long ?** Chaque flux a sa
  propre fenêtre et sa propre réaction aux pertes. Quatre flux mettent quatre fenêtres en
  vol, ce qui compense une fenêtre insuffisante pour le produit débit-délai.
- **Comment régler la fenêtre maximale sous Linux ?** Avec `net.ipv4.tcp_rmem` et
  `net.ipv4.tcp_wmem`, dont la troisième valeur borne l'ajustement automatique : 6291456
  et 4194304 octets dans le labo.
- **Comment tester UDP ?** Avec `-u` et un débit cible `-b`, en lisant la perte et la gigue
  côté serveur ; UDP n'a pas de contrôle de congestion, donc iperf3 envoie ce qu'on lui
  demande.

## Ce qui distingue une réponse senior

Une réponse senior relie toujours le chiffre à son goulet. Elle calcule le produit
débit-délai avant le test : 10 Gbit/s sur 50 ms d'aller-retour demandent environ 62 Mo en
vol, bien au-delà des réglages par défaut d'une machine non ajustée. Elle sait que les
clouds plafonnent souvent le débit d'un flux unique sous la capacité de l'instance : chez
AWS, 5 Gbit/s par flux entre instances hors d'un même groupe de placement en grappe. Elle
vérifie ce plafond dans la documentation du fournisseur avant d'accuser le réseau.
Elle mesure dans les deux sens, à plusieurs heures, et garde la sortie JSON d'iperf3 pour
comparer dans le temps.

## Sources

- #link https://github.com/esnet/iperf — iperf3, dépôt officiel d'ESnet : options `-s`, `-c`, `-B`, `-D`, `-t`, `-P`, `-w`, `-R`, `-V`, `-u`, `-b`, et sortie JSON avec `-J`.
- #link https://www.rfc-editor.org/rfc/rfc7323.html#section-1.1 — RFC 7323, section 1.1 « TCP Performance » : quand le produit débit-délai dépasse la fenêtre de réception, celle-ci limite le débit maximal de la connexion ; d'où l'option d'échelle de fenêtre.
- #link https://docs.kernel.org/networking/ip-sysctl.html#tcp-variables — ip-sysctl, `tcp_rmem` et `tcp_wmem` : les tailles minimale, par défaut et maximale des mémoires de socket TCP.
- #link https://man7.org/linux/man-pages/man7/socket.7.html — socket(7), `SO_RCVBUF` : le noyau double la valeur demandée pour sa propre comptabilité.
- #link https://man7.org/linux/man-pages/man8/tc-netem.8.html — tc-netem(8) : `delay` et `limit`.
- #link https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-network-bandwidth.html — Amazon EC2 instance network bandwidth, « Single-flow traffic » : hors d'un même cluster placement group, le débit d'un flux unique est limité à 5 Gbit/s.
