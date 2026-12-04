---
id: cou-ou-casse-t-on
titre: "Un service est injoignable : comment utilises-tu les couches pour réduire la recherche en cinq commandes ?"
niveau: 5
tags: [depannage, methode, couches, outils]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est la question de synthèse du chapitre. Le jury veut une méthode qui avance couche par
couche, une commande par étape, et qui s'arrête dès qu'une étape échoue. Il écoute surtout
la lecture des symptômes : un « connection refused » et un « timeout » ne mènent pas au
même endroit. Le candidat qui commence par redémarrer le service ou par relire la
configuration de l'application sans avoir vérifié le chemin réseau inquiète.

## Réponse en 30 secondes

Je pars du bas, parce que chaque couche dépend de celle du dessous, et je m'arrête à la
première qui échoue. D'abord le lien : l'interface est-elle `UP` et sans erreurs, avec
`ip -br link`. Ensuite le voisinage : la passerelle répond-elle à ARP, avec `ip neigh`.
Puis la route et l'accès IP : `ip route get` et un `ping` vers la machine. Puis le port :
une tentative TCP, dont la nature de l'échec est décisive, refus immédiat ou silence.
Enfin l'application, côté serveur : `ss -ltn` pour savoir qui écoute, et sur quelle
adresse. Cinq commandes, et chacune élimine une couche entière.

## Comprendre

Le cas concret est une panne posée dans le labo. Le serveur web de `sb-b1` répond
d'habitude sur 10.2.0.10 port 80 ; depuis `sb-a1`, `curl` répond maintenant `Failed to
connect to 10.2.0.10 port 80 after 0 ms: Couldn't connect to server`. Le message ne dit
rien de la cause. La méthode, elle, la trouve en cinq étapes, et le délai « 0 ms » donne
déjà un indice : un échec aussi rapide n'est pas un paquet perdu.

```diagram
type: blocks
caption: On remonte les couches et on s'arrête à la première qui échoue ; ici, les quatre premières passent et la panne est dans l'écoute de l'application.
nodes:
  - {id: l1, label: "1. lien", sub: "ip -br link : UP", at: [1, 1]}
  - {id: l2, label: "2. voisinage", sub: "ip neigh : MAC de 10.1.0.1", at: [2, 1]}
  - {id: l3, label: "3. route et IP", sub: "ip route get, ping : OK", at: [3, 1]}
  - {id: l4, label: "4. port", sub: "curl -v : Connection refused", at: [4, 1]}
  - {id: l7, label: "5. application", sub: "ss -ltn : 127.0.0.1:80", at: [4, 2], style: accent}
  - {id: to, label: "timeout au lieu de refus", sub: "pare-feu ou route retour", at: [3, 2], style: muted}
edges:
  - l1 -> l2
  - l2 -> l3
  - l3 -> l4
  - "l4 -> l7: RST reçu"
  - "l4 --> to: silence"
```

Les trois premières étapes passent. L'interface de `sb-a1` est `UP` avec `LOWER_UP`, donc
le lien existe. La table des voisins contient l'adresse MAC de la passerelle 10.1.0.1,
donc ARP fonctionne sur le LAN. `ip route get` choisit bien la passerelle, et `ping`
reçoit deux réponses avec un TTL de 62 : la machine 10.2.0.10 est joignable à travers les
deux routeurs, dans les deux sens. La couche 3 est hors de cause.

La quatrième étape est la plus riche. `curl -v` affiche `connect to 10.2.0.10 port 80 from
10.1.0.10 port 55392 failed: Connection refused`, et une capture montre la réponse de
`sb-b1` au SYN : un segment `RST`, la remise à zéro, en moins d'un dixième de
milliseconde. Un refus prouve que le paquet est arrivé jusqu'au noyau de la machine et
que celui-ci n'a trouvé aucun socket à l'écoute sur ce port et cette adresse. À
l'inverse, un dépassement de délai, comme le code 28 de `curl` quand un pare-feu jette le
SYN, signifie qu'aucune réponse n'est revenue : la cause est alors un filtrage ou une
route retour, et la suite de l'enquête se fait sur le chemin, pas sur le serveur.

La cinquième étape conclut. `ss -ltn` sur `sb-b1` montre un serveur à l'écoute sur
`127.0.0.1:80`, l'adresse de bouclage, au lieu de 10.2.0.10 ou de 0.0.0.0. Le service
tourne, répond en local, et refuse tout ce qui vient du réseau. C'est une des pannes les
plus fréquentes après un changement de configuration ou dans un conteneur, où une
application qui écoute sur 127.0.0.1 n'est joignable que depuis son propre espace de noms
réseau.

La méthode vaut par son ordre. Chaque étape suppose les précédentes vraies, donc un échec
désigne sa couche sans ambiguïté, et l'on évite de déboguer une configuration d'application
alors qu'un câble est débranché.

## Vérifie-le toi-même

Pose la panne : démarre le serveur web de `sb-b1` sur la mauvaise adresse, dans un premier
terminal.

```bash
mkdir -p /tmp/sb-www && echo bonjour > /tmp/sb-www/index.html
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 127.0.0.1 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-b1` : lance la commande dans l'espace de noms réseau `sb-b1`.
- `-m http.server` : le serveur web livré avec Python, sur le port `80`.
- `--bind 127.0.0.1` : écoute seulement sur l'adresse de bouclage, c'est la panne.
- `-d /tmp/sb-www` : sert ce dossier.

Dans un autre terminal, déroule les cinq étapes depuis `sb-a1`. Avant chacune, prédis si
elle passera.

```bash
sudo ip netns exec sb-a1 ip -br link show eth0
```

- `-br` : sortie brève, une ligne par interface avec son état.

```console
eth0@if1197      UP             66:09:af:87:b5:d2 <BROADCAST,MULTICAST,UP,LOWER_UP>
```

```bash
sudo ip netns exec sb-a1 ip neigh show dev eth0
```

- `neigh show dev eth0` : affiche la table des voisins, issue d'ARP, sur `eth0`. Si elle
  est vide, un `ping -c1 10.1.0.1` la remplit.

```console
10.1.0.1 lladdr 3a:49:43:3a:21:bf DELAY
```

```bash
sudo ip netns exec sb-a1 ip route get 10.2.0.10
sudo ip netns exec sb-a1 ping -c2 -W1 10.2.0.10
```

- `route get 10.2.0.10` : la route que prendrait le noyau.
- `-c2` : deux paquets.
- `-W1` : attend une seconde au plus chaque réponse.

```console
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0
    cache
PING 10.2.0.10 (10.2.0.10) 56(84) bytes of data.
64 bytes from 10.2.0.10: icmp_seq=1 ttl=62 time=0.049 ms
64 bytes from 10.2.0.10: icmp_seq=2 ttl=62 time=0.064 ms
[…]
```

```bash
sudo ip netns exec sb-a1 curl -sv --max-time 3 http://10.2.0.10/
```

- `-sv` : regroupe `-s`, sans barre de progression, et `-v`, qui détaille la connexion.
- `--max-time 3` : abandonne au bout de 3 secondes.

```console
*   Trying 10.2.0.10:80...
* connect to 10.2.0.10 port 80 from 10.1.0.10 port 55392 failed: Connection refused
* Failed to connect to 10.2.0.10 port 80 after 0 ms: Couldn't connect to server
```

Une capture sur `sb-a1` pendant cette commande, par `tcpdump -i eth0 -nn -c 2 'tcp port
80'`, montre le SYN puis la réponse `Flags [R.]`, 41 microsecondes plus tard. Termine
côté serveur.

```bash
sudo ip netns exec sb-b1 ss -ltn
```

- `-l` : seulement les sockets à l'écoute.
- `-t` : seulement TCP.
- `-n` : adresses et ports en chiffres.
- `-ltn` : les trois options regroupées.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      5          127.0.0.1:80        0.0.0.0:*
```

L'adresse locale est `127.0.0.1`. Arrête le serveur avec Ctrl+C et relance-le avec
`--bind 10.2.0.10` : `curl` répond de nouveau `bonjour`.

## Idée reçue

« Si le ping passe, le réseau va bien et c'est l'application. » Le ping prouve la couche 3,
pas le port : un pare-feu peut laisser passer ICMP et jeter TCP, et une route peut être
correcte pour ICMP comme pour TCP alors que le service écoute sur une autre adresse. À
l'inverse, un ping bloqué ne prouve pas que la machine est injoignable, puisque beaucoup
de pare-feu jettent l'ICMP écho. L'étape 4, une vraie tentative sur le port, est celle
qui tranche.

## Relances probables

- **Comment distingues-tu un pare-feu qui rejette d'un pare-feu qui jette ?** Une règle
  `reject` renvoie un RST ou un ICMP « port unreachable » ou « administratively
  prohibited », donc un échec immédiat ; une règle `drop` ne renvoie rien, donc un délai
  dépassé. Une capture des deux côtés montre où le paquet disparaît.
- **Et si la capture côté serveur voit le SYN mais qu'aucune réponse ne part ?** Le paquet
  a franchi le chemin aller ; il est jeté dans la machine, par une règle INPUT par exemple,
  ce que détaille [[cou-chemin-paquet-noyau]].
- **Et si tout passe sauf les gros transferts ?** C'est la signature d'un problème de
  taille, voir [[cou-pmtud-trou-noir]].

## Ce qui distingue une réponse senior

Le senior lit le symptôme avant de dérouler la liste : un refus immédiat l'envoie
directement vers l'écoute du service, un délai vers le chemin et les pare-feu, une panne
qui touche seulement les grosses réponses vers la MTU. Il capture des deux côtés pour
situer la perte au lieu de la supposer, et il garde la trace de chaque étape validée pour
ne pas la refaire quand quelqu'un relance « c'est sûrement le réseau ». Il sait enfin
qu'un service derrière un répartiteur ajoute des étapes, la vérification de santé et
l'adresse de l'instance, qui se diagnostiquent avec la même méthode.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.10.7.1 — RFC 9293, section 3.10.7.1 « CLOSED STATE » : un segment reçu pour une connexion qui n'existe pas provoque l'envoi d'un RST.
- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : les options `-l`, `-t` et `-n`.
- #link https://man7.org/linux/man-pages/man8/ip-neighbour.8.html — ip-neighbour(8) : la table des voisins et ses états, dont `DELAY`.
- #link https://man7.org/linux/man-pages/man8/ping.8.html — ping(8) : les options `-c` et `-W`.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8) : la différence entre les verdicts `drop` et `reject`, et les types de réponse de `reject`.
