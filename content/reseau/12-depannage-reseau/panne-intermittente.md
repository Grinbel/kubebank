---
id: dep-intermittent
titre: "Une panne réseau intermittente : comment la rends-tu observable ?"
niveau: 3
tags: [depannage, perte, mesure, capture]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste ta capacité à attraper un phénomène qui n'est pas là quand tu regardes. Il
attend une mesure continue et horodatée, une capture qui tourne en permanence sans remplir
le disque, et une corrélation avec les autres événements. La réponse qui inquiète consiste à
lancer un ping de temps en temps et à conclure « chez moi ça marche ».

## Réponse en 30 secondes

Une panne intermittente ne se diagnostique pas, elle se piège. Je pose d'abord une mesure
continue et horodatée sur le chemin suspect : un ping avec horodatage et signalement des
réponses manquantes, ou `mtr` en mode rapport, et côté application les erreurs et les
latences par minute. Je lance ensuite une capture en anneau, qui écrit dans quelques
fichiers de taille fixe et réécrit le plus ancien, pour garder les dernières minutes sans
saturer le disque. Quand l'incident revient, j'arrête la capture et je corrèle l'heure avec
les déploiements, les sauvegardes, les bascules et la charge. Je cherche enfin un motif :
une heure fixe, un seul serveur, un seul chemin.

## Comprendre

Dans le laboratoire, une perte aléatoire de 20 % est posée sur le lien `to-r2` du routeur
`sb-r1` avec `tc netem`, l'émulateur de réseau du noyau. Un ping toutes les 200 ms vers
`sb-b1` passe presque toujours. Sur quinze requêtes, deux manquent, signalées par `no answer
yet for icmp_seq=6` puis `icmp_seq=8`. Un humain qui pingue à la main de temps en temps ne verrait probablement rien,
et c'est exactement ce qui rend ces pannes si coûteuses en production.

Rendre la panne observable demande trois choses. La première est une mesure continue,
parce qu'un événement court échappe à un test ponctuel. La deuxième est l'horodatage, parce
qu'une perte isolée ne devient une piste qu'une fois placée sur une ligne de temps. Avec
`-D`, ping préfixe chaque ligne de l'heure Unix, et avec `-O` il écrit une ligne quand une
réponse manque au lieu de la passer sous silence. La troisième est la preuve au niveau des
paquets, pour savoir ce qui s'est passé pendant l'instant manqué.

```diagram
type: blocks
caption: On piège la panne avec une mesure continue et une capture en anneau, puis on recoupe les heures.
nodes:
  - {id: sonde, label: mesure continue, sub: "ping -D -O, mtr -r", at: [1, 1]}
  - {id: anneau, label: capture en anneau, sub: "tcpdump -C -W", at: [1, 2]}
  - {id: incident, label: incident à 03:41, sub: "perte, erreurs 5xx", at: [2, 1], style: accent}
  - {id: evts, label: événements datés, sub: "déploiement, sauvegarde, bascule", at: [3, 1], style: store}
  - {id: pcap, label: pcap des dernières minutes, at: [2, 2], style: store}
edges:
  - sonde -> incident: horodate
  - incident <-> evts: corrélation
  - anneau -> pcap: garde
  - pcap -- incident
```

La capture en anneau répond au problème de la durée. `tcpdump -C 1 -W 3` écrit des
fichiers d'un million d'octets au plus, numérotés de 0 à 2, puis recommence au premier en
l'écrasant. L'option `-s 128` ne garde que les 128 premiers octets de chaque paquet, ce qui
suffit pour les en-têtes et multiplie la durée couverte. Le disque consommé reste borné à
3 Mo, et quand l'incident survient, il suffit d'arrêter tcpdump pour conserver les dernières
minutes.

Le motif se cherche ensuite. Une perte à heure fixe désigne une tâche planifiée, une
sauvegarde ou une rotation de journaux. Une perte limitée à un serveur désigne sa carte ou
son voisin ; limitée à un chemin, un lien ou un équipement. Une perte qui accompagne la
charge évoque une file saturée, et les compteurs de `tc -s qdisc` ou `ip -s link` le
confirment. Dans le labo, `tc -s qdisc` sur `to-r2` avoue la cause directement :
`dropped 2`, exactement les deux requêtes perdues.

Il reste à dire honnêtement ce qu'on n'a pas vu. Un ping mesure ICMP, avec ses propres
limitations décrites dans [[dep-ping-limites]] ; une sonde HTTP, ou les métriques de
l'application, mesurent ce que vivent les utilisateurs. Les deux ensemble séparent une
perte réseau d'une erreur applicative.

## Vérifie-le toi-même

Pose une perte de 20 % sur `to-r2`. Relance `sudo lab/reseau/up.sh` à la fin pour retrouver
le labo d'origine.

```bash
sudo ip netns exec sb-r1 tc qdisc add dev to-r2 root netem loss 20%
sudo ip netns exec sb-a1 ping -D -O -i 0.2 -c 15 -W 1 10.2.0.10
```

- `tc qdisc add dev to-r2 root` : pose une discipline de file à la racine de `to-r2`.
- `netem loss 20%` : jette au hasard 20 % des paquets sortants.
- `-D` : préfixe chaque ligne de l'heure Unix en secondes.
- `-O` : signale une réponse manquante avant d'envoyer la requête suivante.
- `-i 0.2` : une requête toutes les 200 ms ; `-c 15` : quinze requêtes.
- `-W 1` : attend une seconde au plus chaque réponse.

```console
[…]
[1796352906.588699] 64 bytes from 10.2.0.10: icmp_seq=5 ttl=62 time=0.098 ms
[1796352907.003579] no answer yet for icmp_seq=6
[1796352907.003677] 64 bytes from 10.2.0.10: icmp_seq=7 ttl=62 time=0.064 ms
[1796352907.420588] no answer yet for icmp_seq=8
[1796352907.420688] 64 bytes from 10.2.0.10: icmp_seq=9 ttl=62 time=0.066 ms
[…]
15 packets transmitted, 13 received, 13.3333% packet loss, time 2907ms
```

Le tirage est aléatoire : ton nombre de pertes sera différent. Lis le compteur de la file,
puis retire la perte.

```bash
sudo ip netns exec sb-r1 tc -s qdisc show dev to-r2
sudo ip netns exec sb-r1 tc qdisc del dev to-r2 root
```

- `-s` : ajoute les statistiques, dont les paquets jetés.
- `qdisc del` : retire la discipline posée.

```console
qdisc netem 8009: root refcnt 17 limit 1000 loss 20%
 Sent 1274 bytes 13 pkt (dropped 2, overlimits 0 requeues 0) 
 backlog 0b 0p requeues 0
```

Lance maintenant une capture en anneau sur `to-r2` pendant un trafic UDP soutenu, puis
regarde les fichiers produits.

```bash
sudo ip netns exec sb-r1 tcpdump -i to-r2 -nn -Z root -s 128 -C 1 -W 3 -w /tmp/anneau.pcap 'port 5201'
sudo ip netns exec sb-a1 iperf3 -c 10.2.0.10 -u -b 50M -l 1200 -t 3
ls -l /tmp/anneau.pcap*
```

- `-i to-r2` : capture sur le lien vers `sb-r2` ; `-nn` : sans résolution de noms.
- `-Z root` : garde les droits root pour écrire les fichiers suivants.
- `-s 128` : ne conserve que les 128 premiers octets de chaque paquet.
- `-C 1` : ouvre un nouveau fichier tous les 1 000 000 octets.
- `-W 3` : trois fichiers au plus, puis réécrit le premier.
- `-w /tmp/anneau.pcap` : préfixe des fichiers, suivi de leur numéro.
- `iperf3 -c 10.2.0.10` : client vers le serveur iperf3 de `sb-b1`, lancé avant avec
  `iperf3 -s -D` dans son netns.
- `-u -b 50M -l 1200 -t 3` : UDP à 50 Mbit/s en datagrammes de 1200 octets pendant 3 s.
- `ls -l` : liste les fichiers avec leur taille.

```console
1000141 anneau.pcap0
1000104 anneau.pcap1
252012 anneau.pcap2
```

Le relevé ne garde que la taille et le nom de chaque fichier. Avec plus de trafic, tcpdump
reviendrait à `anneau.pcap0` et l'écraserait.

## Idée reçue

« Une perte de 1 % est négligeable. » Pour TCP, chaque perte coûte une retransmission et
réduit la fenêtre de congestion : quelques pourcents suffisent à diviser un débit et à
allonger les temps de réponse de façon visible. Une perte faible mais constante mérite donc
une enquête.

## Relances probables

- **Pourquoi `-O` et pas seulement la statistique de fin ?** La statistique donne un
  pourcentage sur toute la durée. `-O` donne l'heure exacte de chaque trou, qu'on peut
  rapprocher d'un journal.
- **Comment savoir sur quel saut se trouve la perte ?** Avec `mtr` sur la durée, en lisant
  correctement les pertes intermédiaires : voir [[dep-mtr]].
- **Et si la perte n'existe que sous charge ?** Mesure pendant la charge, et lis les
  compteurs de files et de cartes : `ip -s link`, `tc -s qdisc`, puis les compteurs du
  noyau décrits dans [[dep-drops-noyau]].

## Sources

- #link https://man7.org/linux/man-pages/man8/tc-netem.8.html — tc-netem(8) : `loss` jette un pourcentage aléatoire des paquets sortants.
- #link https://man7.org/linux/man-pages/man8/ping.8.html — ping(8) : options `-D` (horodatage Unix), `-O` (réponse manquante signalée), `-i`, `-c`, `-W`.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : `-C` en millions d'octets, `-W` pour le nombre de fichiers en rotation, `-s` pour la longueur capturée, `-Z` pour l'utilisateur après ouverture.
- #link https://github.com/esnet/iperf — iperf3, dépôt officiel d'ESnet : client et serveur de mesure TCP et UDP, options `-u`, `-b`, `-l`, `-t`.
- #link https://www.rfc-editor.org/rfc/rfc5681.html#section-3.1 — RFC 5681, section 3.1 : une perte détectée réduit la fenêtre de congestion de TCP.
