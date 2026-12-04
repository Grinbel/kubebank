---
id: rte-retour
titre: "Le ping part mais ne revient pas : pourquoi le chemin retour compte-t-il autant que l'aller ?"
niveau: 2
tags: [routage, retour, asymetrie, tcpdump]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que chaque routeur décide seul, pour chaque paquet, et que la
réponse refait donc tout le trajet avec d'autres décisions. Il attend une méthode : où
capturer pour savoir si l'aller arrive. Chercher la panne uniquement sur le chemin aller
est la réponse qui inquiète.

## Réponse en 30 secondes

Un routeur ne garde aucune trace du chemin suivi par un paquet : il regarde la
destination, consulte sa table et transmet. La réponse est un nouveau paquet, dont la
destination est l'ancienne source, et chaque routeur la traite avec sa propre table. Si
un seul routeur du retour n'a pas de route vers le réseau d'origine, la requête arrive,
le serveur répond, et la réponse meurt en route. Vu du client, c'est identique à une
requête perdue. Pour trancher, je capture sur le serveur avec tcpdump : si la requête
arrive et que la réponse part, l'aller est bon, et je remonte le chemin retour routeur
par routeur avec `ip route get`.

## Comprendre

Dans le laboratoire, `sb-a1` (10.1.0.10) joint `sb-b1` (10.2.0.10) en traversant
`sb-r1` puis `sb-r2`. À l'aller, `sb-r1` utilise sa route `10.2.0.0/24 via 10.0.12.2`.
Au retour, `sb-r2` n'a pas de route spécifique pour 10.1.0.0/24 : c'est sa route par
défaut, `default via 10.0.12.1`, qui ramène la réponse. Supprime cette route par défaut
sur `sb-r2`, et l'aller reste parfait alors que plus rien ne revient.

```diagram
type: sequence
caption: L'aller arrive jusqu'au serveur, qui répond ; c'est sb-r2 qui jette la réponse, faute de route vers 10.1.0.0/24.
actors: [sb-a1, sb-r1, sb-r2, sb-b1]
steps:
  - "sb-a1 -> sb-r1: echo request vers 10.2.0.10"
  - "sb-r1 -> sb-r2: route 10.2.0.0/24 via 10.0.12.2"
  - "sb-r2 -> sb-b1: réseau connecté"
  - "sb-b1 --> sb-r2: echo reply vers 10.1.0.10"
  - "note sb-r2: aucune route vers 10.1.0.10"
  - "sb-r2 => sb-b1: ICMP net 10.1.0.10 unreachable"
```

La capture sur `sb-b1` raconte toute l'histoire en trois lignes par ping : la requête
arrive, la réponse part, puis `sb-r2`, avec son adresse 10.2.0.1, renvoie à `sb-b1` un
message ICMP « net unreachable » à propos de 10.1.0.10. Le client, lui, n'en saura
jamais rien : ce message part vers le serveur, pas vers lui, et `ping` affiche
simplement 100 % de pertes.

La cause de fond tient au modèle d'IP. Chaque routeur prend une décision indépendante à
partir de la seule destination, sans état sur la conversation. Rien n'oblige donc le
retour à emprunter le chemin de l'aller : on parle de routage asymétrique quand ils
diffèrent, ce qui est courant et normal sur Internet. Cela devient une panne quand un
pare-feu avec état ne voit qu'un sens, ou quand un routeur du retour manque d'une route.

La situation la plus fréquente en production est un réseau ajouté d'un côté seulement :
un nouveau sous-réseau de VPN ou de conteneurs annoncé vers l'avant, mais oublié dans la
table d'un routeur ou d'une table de VPC sur le chemin retour. Une autre est un hôte à
deux interfaces, qui répond par sa route par défaut et non par l'interface où la
requête est entrée.

Un dernier piège se cache dans ce même scénario. Sur le laboratoire, la requête n'arrive
même pas à `sb-b1` tant que le filtrage de chemin inverse de `sb-r2` est actif : le noyau
vérifie qu'il saurait répondre à la source par l'interface d'entrée, et jette le paquet
s'il n'a aucune route vers elle. Le compteur `TcpExtIPReversePathFilter` le trahit, et
[[rte-rp-filter]] détaille ce mécanisme. Pour observer le retour seul, la démonstration
coupe donc ce filtrage sur `sb-r2`.

La chaîne « Un ping d'un LAN à l'autre, saut par saut », dans l'onglet Chaînes, contient
cette panne, « sb-r2 n'a pas de route de retour vers 10.1.0.0/24 » : un clic sur elle
montre quel lien disparaît et où capturer pour le prouver.

## Vérifie-le toi-même

Retire la route par défaut de `sb-r2` et désactive son filtrage de chemin inverse.

```bash
sudo ip netns exec sb-r2 ip route del default
sudo ip netns exec sb-r2 sysctl -w net.ipv4.conf.all.rp_filter=0 net.ipv4.conf.to-r1.rp_filter=0
```

- `sudo ip netns exec sb-r2` : exécute dans le namespace du routeur `sb-r2`, en root.
- `ip route del default` : supprime la route par défaut, seule route retour vers le LAN A.
- `sysctl -w` : écrit un paramètre du noyau, ici seulement dans ce namespace.
- `net.ipv4.conf.all.rp_filter=0 net.ipv4.conf.to-r1.rp_filter=0` : coupe le filtrage de
  chemin inverse globalement et sur l'interface d'entrée, car le noyau retient le maximum
  des deux.

Dans un second terminal, capture sur le serveur, puis lance le ping depuis `sb-a1`.
Prédis : combien de lignes verras-tu par requête ?

```bash
sudo ip netns exec sb-b1 tcpdump -l -n -i eth0 icmp
```

- `tcpdump` : affiche les paquets qui passent sur une interface.
- `-l` : vide la sortie à chaque ligne, pour la lire en direct.
- `-n` : n'essaie pas de traduire les adresses en noms.
- `-i eth0` : écoute sur l'interface `eth0`.
- `icmp` : filtre, ne garde que les paquets ICMP.

```bash
sudo ip netns exec sb-a1 ping -c2 -W1 10.2.0.10
```

- `-c2` : deux requêtes ; `-W1` : une seconde d'attente au plus par réponse.

```console
[…]
2 packets transmitted, 0 received, 100% packet loss, time 1059ms
```

```console
03:40:09.025460 IP 10.1.0.10 > 10.2.0.10: ICMP echo request, id 7921, seq 1, length 64
03:40:09.025488 IP 10.2.0.10 > 10.1.0.10: ICMP echo reply, id 7921, seq 1, length 64
03:40:09.025516 IP 10.2.0.1 > 10.2.0.10: ICMP net 10.1.0.10 unreachable, length 92
03:40:10.084605 IP 10.1.0.10 > 10.2.0.10: ICMP echo request, id 7921, seq 2, length 64
03:40:10.084616 IP 10.2.0.10 > 10.1.0.10: ICMP echo reply, id 7921, seq 2, length 64
03:40:10.084626 IP 10.2.0.1 > 10.2.0.10: ICMP net 10.1.0.10 unreachable, length 92
```

Le client voit 100 % de pertes alors que le serveur a répondu deux fois. Interroge le
routeur coupable sur la destination du retour.

```bash
sudo ip netns exec sb-r2 ip route get 10.1.0.10
```

- `ip route get 10.1.0.10` : la décision de `sb-r2` pour l'adresse du client.

```console
RTNETLINK answers: Network is unreachable
```

Rétablis le routeur dans son état d'origine.

```bash
sudo ip netns exec sb-r2 ip route add default via 10.0.12.1
sudo ip netns exec sb-r2 sysctl -w net.ipv4.conf.all.rp_filter=2 net.ipv4.conf.to-r1.rp_filter=2
```

- `ip route add default via 10.0.12.1` : remet la route par défaut vers `sb-r1`.
- `rp_filter=2` : la valeur que le labo hérite de l'hôte ; relis la tienne avant de la
  couper avec `sysctl net.ipv4.conf.all.rp_filter`, car un namespace neuf reprend celle
  de ta machine.

## Idée reçue

« Si le ping ne revient pas, la destination est injoignable. » La destination a peut-être
reçu et répondu. Sans capture du côté serveur, tu ne sais pas lequel des deux sens est
cassé, et tu risques de passer une heure sur un chemin aller parfaitement sain.

## Relances probables

- **Comment le vérifier sans accès au serveur ?** `traceroute` dans les deux sens si tu
  as une machine de l'autre côté, sinon les compteurs et captures sur chaque routeur ;
  voir [[rte-ttl-traceroute]].
- **Pourquoi un pare-feu avec état casse-t-il un routage asymétrique ?** Il ne voit que
  la moitié de la conversation et classe les réponses comme invalides, puisqu'il n'a pas
  vu la requête.
- **Que devient le message « net unreachable » ?** Il part vers la source du paquet jeté,
  ici le serveur. Les types ICMP du routage sont décrits dans [[rte-icmp-redirect-unreachable]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1812.html#section-5.2.7.1 — RFC 1812, section 5.2.7.1 : un routeur qui ne peut transmettre un paquet faute de route envoie un ICMP Destination Unreachable à la source.
- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — IP Sysctl, `rp_filter` : modes 0, 1 et 2, et le maximum de `conf/all` et de l'interface retenu.
- #link https://man7.org/linux/man-pages/man8/tcpdump.8.html — tcpdump(8) : options `-l`, `-n` et `-i`.
