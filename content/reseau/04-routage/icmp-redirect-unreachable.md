---
id: rte-icmp-redirect-unreachable
titre: "Quels messages ICMP le routage produit-il, et pourquoi ne faut-il pas tout filtrer ?"
niveau: 3
tags: [routage, icmp, redirect, pare-feu]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais ICMP comme le canal d'erreur d'IP, pas seulement comme
« le protocole du ping ». Il attend les trois messages du routage, qui les émet et vers
qui, et une position nuancée sur le filtrage. « On bloque tout l'ICMP pour la sécurité »
est la réponse qui inquiète, parce qu'elle casse silencieusement la découverte de la MTU.

## Réponse en 30 secondes

ICMP, Internet Control Message Protocol, transporte les messages d'erreur d'IP, toujours
envoyés à la source du paquet fautif. Le routage en produit trois. Destination
Unreachable, type 3, dit qu'un routeur n'a pas de route, qu'un hôte ne répond pas ou
qu'un port est fermé ; son code 4, « fragmentation needed », sert à découvrir la MTU du
chemin. Time Exceeded, type 11, dit que le TTL est tombé à zéro : c'est ce qu'exploite
traceroute. Redirect, type 5, dit à un hôte qu'un meilleur routeur existe sur son propre
réseau. On peut refuser les redirects, mais il faut laisser passer les messages d'erreur
liés aux connexions en cours, sinon les gros paquets disparaissent sans explication.

## Comprendre

Le laboratoire permet de voir naître un redirect. Sur `sb-r1`, ajoute une route qui envoie
10.5.0.0/24 vers `sb-a2`, 10.1.0.11, un hôte du LAN A qui porte l'adresse 10.5.0.1. Quand
`sb-a1` pinge 10.5.0.1, il envoie le paquet à sa passerelle `sb-r1`. Celui-ci constate
que le prochain saut est sur le réseau même d'où vient le paquet : il le transmet quand
même, puis prévient `sb-a1` qu'il aurait pu s'adresser directement à 10.1.0.11.

```diagram
type: sequence
caption: sb-r1 relaie la première requête et signale le raccourci ; sb-a1 l'enregistre et parle directement à sb-a2 ensuite.
actors: [sb-a1, sb-r1, sb-a2]
steps:
  - "sb-a1 -> sb-r1: echo vers 10.5.0.1 (passerelle)"
  - "sb-r1 => sb-a1: ICMP redirect : passe par 10.1.0.11"
  - "sb-r1 -> sb-a2: relaie quand même la requête"
  - "sb-a2 --> sb-a1: echo reply, en direct"
  - "== requête suivante =="
  - "sb-a1 -> sb-a2: echo, directement"
  - "sb-a2 --> sb-a1: echo reply"
```

Le redirect est de type 5, code 1, « Redirect for Host » : un routeur ne doit plus
envoyer les variantes pour un réseau entier, parce qu'un masque de sous-réseau les rend
ambiguës. L'hôte qui l'accepte ne modifie pas sa table : il crée une exception dans son
cache de routes, marquée `<redirected>`, qui expire au bout de quelques minutes.

Ce message a une face sombre. Un attaquant sur le même réseau peut forger un redirect et
détourner le trafic d'un hôte vers lui. C'est pourquoi Linux n'accepte les redirects que
sur un hôte, `accept_redirects` valant faux pour un routeur, et pourquoi on les désactive
souvent sur les serveurs. Un réseau propre n'en a d'ailleurs pas besoin : si un hôte
reçoit des redirects, c'est que sa route par défaut n'est pas la bonne pour une partie du
trafic.

Destination Unreachable est le plus riche. Le code 0, « net unreachable », vient d'un
routeur sans route ; le code 1, « host unreachable », d'un routeur dont la résolution ARP
échoue ou d'une route `unreachable` ; le code 3, « port unreachable », de l'hôte final
quand aucun programme n'écoute en UDP ; le code 13 d'un filtre qui interdit. Le code 4,
« fragmentation needed and DF set », est vital : il dit à l'émetteur que son paquet est
trop gros pour un lien et porte la MTU de ce lien. C'est ainsi que TCP réduit la taille de
ses segments. Si un pare-feu jette ce message, la connexion s'établit, les petits
échanges passent, et le premier gros transfert reste bloqué : c'est le trou noir de MTU.

Time Exceeded, type 11, signale un TTL épuisé en transit, code 0, ou un réassemblage de
fragments trop long, code 1. Il trahit les boucles et fait fonctionner traceroute.

La position défendable est donc de filtrer finement : accepter les messages d'erreur
liés à une connexion connue, ce que fait un pare-feu avec état par l'état `related`,
refuser les redirects entrants, et limiter le débit de ce qui reste plutôt que de tout
jeter. En IPv6, c'est encore plus strict, parce que la découverte des voisins et la MTU
reposent entièrement sur ICMPv6.

## Vérifie-le toi-même

Prépare le scénario. Les deux hôtes passent en mode hôte, ce qui remet aussi leur
acceptation des redirects à la valeur d'un hôte, et `sb-a2` reçoit l'adresse 10.5.0.1.

```bash
sudo ip netns exec sb-a1 sysctl -w net.ipv4.conf.all.forwarding=0
sudo ip netns exec sb-a2 sysctl -w net.ipv4.conf.all.forwarding=0
sudo ip netns exec sb-a2 ip addr add 10.5.0.1/32 dev lo
sudo ip netns exec sb-r1 ip route add 10.5.0.0/24 via 10.1.0.11
```

- `sudo ip netns exec sb-a1` : exécute dans le namespace de l'hôte `sb-a1`, en root.
- `sysctl -w net.ipv4.conf.all.forwarding=0` : désactive la transmission ; un namespace
  neuf hérite de la valeur de ta machine, qui peut être 1.
- `ip addr add 10.5.0.1/32 dev lo` : pose l'adresse sur l'interface de bouclage de `sb-a2`.
- `ip route add 10.5.0.0/24 via 10.1.0.11` : sur `sb-r1`, envoie ce réseau vers `sb-a2`.

Prédis : combien de messages redirect `ping` affichera-t-il pour deux requêtes ?

```bash
sudo ip netns exec sb-a1 ping -c2 10.5.0.1
```

- `-c2` : deux requêtes d'écho.

```console
PING 10.5.0.1 (10.5.0.1) 56(84) bytes of data.
From 10.1.0.1: icmp_seq=1 Redirect Host(New nexthop: 10.1.0.11)
64 bytes from 10.5.0.1: icmp_seq=1 ttl=64 time=0.057 ms
64 bytes from 10.5.0.1: icmp_seq=2 ttl=64 time=0.038 ms
```

Une capture sur `eth0` de `sb-a1` montre le même déroulé : la première requête, le
redirect de 10.1.0.1, puis les réponses qui viennent directement de `sb-a2`.

```console
03:40:53.560703 IP 10.1.0.10 > 10.5.0.1: ICMP echo request, id 10610, seq 1, length 64
03:40:53.560735 IP 10.1.0.1 > 10.1.0.10: ICMP redirect 10.5.0.1 to host 10.1.0.11, length 92
03:40:53.560754 IP 10.5.0.1 > 10.1.0.10: ICMP echo reply, id 10610, seq 1, length 64
```

```bash
sudo ip netns exec sb-a1 ip route get 10.5.0.1
```

- `ip route get 10.5.0.1` : la décision actuelle de `sb-a1`, cache compris.

```console
10.5.0.1 via 10.1.0.11 dev eth0 src 10.1.0.10 uid 0 
    cache <redirected> expires 295sec 
```

La table principale n'a pas changé ; l'exception vit dans le cache et expire. Nettoie.

```bash
sudo ip netns exec sb-r1 ip route del 10.5.0.0/24
sudo ip netns exec sb-a2 ip addr del 10.5.0.1/32 dev lo
sudo ip netns exec sb-a1 ip route flush cache
```

- `ip route flush cache` : vide le cache de routes, donc l'exception créée par le redirect.

## Idée reçue

« Bloquer l'ICMP rend la machine invisible et plus sûre. » La machine reste joignable par
TCP et UDP, donc le gain est faible, et la perte est réelle : sans « fragmentation
needed », la découverte de la MTU échoue et certaines connexions se figent dès qu'un gros
paquet passe.

## Relances probables

- **Pourquoi le client ne voit-il pas le « net unreachable » d'un retour cassé ?** Le
  message part vers la source du paquet jeté, ici le serveur ; voir [[rte-retour]].
- **Comment traceroute utilise-t-il Time Exceeded ?** En augmentant le TTL d'une sonde à
  l'autre, voir [[rte-ttl-traceroute]].
- **Qui jette un paquet sans émettre aucun ICMP ?** Le filtrage de chemin inverse, par
  exemple, qui jette en silence ; voir [[rte-rp-filter]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc792.html — RFC 792 : messages Destination Unreachable (type 3), Redirect (type 5), Time Exceeded (type 11) et leurs codes.
- #link https://www.iana.org/assignments/icmp-parameters — Registre IANA des paramètres ICMP : types et codes, dont le code 13 « Communication Administratively Prohibited » du type 3.
- #link https://www.rfc-editor.org/rfc/rfc1812.html#section-5.2.7.2 — RFC 1812, section 5.2.7.2 : un routeur ne doit plus générer de redirect pour un réseau, seulement pour un hôte.
- #link https://www.rfc-editor.org/rfc/rfc1191.html — RFC 1191 (Path MTU Discovery) : le message « fragmentation needed and DF set » (type 3, code 4) porte la MTU du prochain saut.
- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — IP Sysctl, `accept_redirects` et `send_redirects` : redirects acceptés par défaut sur un hôte, refusés sur un routeur.
- #link https://www.rfc-editor.org/rfc/rfc4890.html — RFC 4890 : recommandations de filtrage ICMPv6, dont les messages qui ne doivent pas être jetés.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `ip route flush cache` et le type de route `unreachable`.
