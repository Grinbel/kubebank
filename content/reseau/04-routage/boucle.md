---
id: rte-boucle
titre: "Comment naît une boucle de routage, et comment la vois-tu ?"
niveau: 3
tags: [routage, boucle, ttl, traceroute]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies trois choses : deux tables qui se contredisent, le TTL qui
s'épuise et la signature que cela laisse dans `ping` et `traceroute`. Il attend aussi une
parade concrète. Dire « le paquet tourne à l'infini » sans parler du TTL inquiète, parce
que c'est précisément ce qui n'arrive pas.

## Réponse en 30 secondes

Une boucle naît quand deux routeurs, ou plus, se désignent mutuellement comme prochain
saut pour une même destination. Chacun décide seul et de bonne foi, donc le paquet fait
des allers-retours. Il ne tourne pas à l'infini, parce que chaque routeur décrémente le
TTL : au bout de 64 passages pour un paquet émis par Linux, le dernier routeur le jette et
renvoie « time exceeded ». Côté client, `ping` affiche « Time to live exceeded » au lieu
d'un délai d'attente, et `traceroute` montre deux adresses qui alternent jusqu'au bout.
Le cas typique est une route par défaut qui renvoie vers le routeur d'où vient une route
plus large. La parade est une route `unreachable` ou `blackhole` pour le bloc concerné.

## Comprendre

Pose la situation sur le laboratoire. `sb-r1` reçoit une route statique fausse,
`10.9.0.0/24 via 10.0.12.2`, qui envoie ce réseau vers `sb-r2`. Or `sb-r2` ne connaît pas
10.9.0.0/24 : pour lui, c'est sa route par défaut qui s'applique, et elle pointe vers
`sb-r1`. Aucun des deux n'a tort selon sa propre table ; ensemble, ils forment une boucle.

```diagram
type: sequence
caption: Chaque passage retire 1 au TTL ; au 64e, sb-r2 tombe à zéro, jette le paquet et prévient la source.
actors: [sb-a1, sb-r1, sb-r2]
steps:
  - "sb-a1 -> sb-r1: echo vers 10.9.0.1, TTL 64"
  - "sb-r1 -> sb-r2: route 10.9.0.0/24, TTL 63"
  - "sb-r2 -> sb-r1: route par défaut, TTL 62"
  - "sb-r1 -> sb-r2: TTL 61"
  - "== 59 passages de plus =="
  - "note sb-r2: TTL 1, ramené à 0 : jeté"
  - "sb-r2 => sb-a1: ICMP time exceeded"
```

Une capture sur le lien entre les deux routeurs montre le même paquet, même
identifiant IP 1957, passer avec un TTL qui baisse de un à chaque traversée : 63, 62,
61, et ainsi de suite. Pour une seule requête, le filtre a vu 63 paquets sur ce lien.
Le premier passage chez `sb-r1` consomme le premier point de TTL, puis les deux routeurs
se partagent les 63 autres. Le 64e décrément tombe chez `sb-r2`, qui répond depuis
10.0.12.2.

Ce mécanisme protège le réseau, mais la boucle coûte quand même. Chaque paquet traverse
le lien jusqu'à 63 fois, donc un débit modeste vers la destination bouclée peut saturer
le lien et dégrader tout le trafic qui le partage. C'est pour cela qu'une boucle se
corrige vite, même quand le réseau concerné n'intéresse personne.

Les boucles statiques comme celle-ci viennent presque toujours d'une route par défaut qui
remonte vers le routeur annonçant un bloc plus large qu'il ne sait réellement servir. Les
protocoles dynamiques peuvent aussi en créer, pendant quelques centaines de
millisecondes : quand un lien tombe, les routeurs ne recalculent pas tous au même
instant, et deux d'entre eux peuvent brièvement se désigner l'un l'autre. On parle de
micro-boucle. La RFC 7938 décrit exactement notre cas dans un datacenter en BGP : un
commutateur perd un préfixe, sa route par défaut pointe vers le niveau supérieur, qui le
lui renvoie tant qu'il n'a pas mis à jour sa table.

La parade classique est de poser, sur le routeur dont la route par défaut remonte, une
route `unreachable` ou `blackhole` pour tout le bloc qu'il est censé servir. Le plus long préfixe fait le reste :
tout sous-réseau réellement présent a une route plus spécifique et passe, tandis qu'une
adresse inutilisée du bloc s'arrête là au lieu de suivre la route par défaut. C'est la
recommandation de la RFC 7938, qui parle de routes « discard » ou « null » résumant les
sous-réseaux servis. Une route
`unreachable` renvoie un ICMP à la source ; une route `blackhole` jette en silence.

## Vérifie-le toi-même

Ajoute la route fausse sur `sb-r1`, puis vérifie ce que `sb-r2` ferait d'un paquet pour ce
réseau.

```bash
sudo ip netns exec sb-r1 ip route add 10.9.0.0/24 via 10.0.12.2
sudo ip netns exec sb-r2 ip route get 10.9.0.1
```

- `sudo ip netns exec sb-r1` : exécute dans le namespace du routeur `sb-r1`, en root.
- `ip route add 10.9.0.0/24 via 10.0.12.2` : envoie ce réseau vers `sb-r2`.
- `ip route get 10.9.0.1` : la décision de `sb-r2` pour cette adresse.

```console
10.9.0.1 via 10.0.12.1 dev to-r1 src 10.0.12.2 uid 0 
    cache 
```

`sb-r2` renvoie vers 10.0.12.1, c'est-à-dire `sb-r1`. Prédis maintenant la sortie de
`ping` : délai d'attente ou message d'erreur ?

```bash
sudo ip netns exec sb-a1 ping -c1 -W1 10.9.0.1
```

- `-c1` : une seule requête ; `-W1` : une seconde d'attente au plus.

```console
PING 10.9.0.1 (10.9.0.1) 56(84) bytes of data.
From 10.0.12.2 icmp_seq=1 Time to live exceeded

--- 10.9.0.1 ping statistics ---
1 packets transmitted, 0 received, +1 errors, 100% packet loss, time 0ms
```

```bash
sudo ip netns exec sb-a1 traceroute -n -q1 -m8 10.9.0.1
```

- `-n` : sans résolution de noms.
- `-q1` : une seule sonde par saut, pour une sortie compacte.
- `-m8` : s'arrête au TTL 8 au lieu de 30.

```console
traceroute to 10.9.0.1 (10.9.0.1), 8 hops max, 60 byte packets
 1  10.1.0.1  0.017 ms
 2  10.0.12.2  0.009 ms
 3  10.1.0.1  0.008 ms
 4  10.0.12.2  0.009 ms
 5  10.1.0.1  0.008 ms
 6  10.0.12.2  0.012 ms
 7  10.1.0.1  0.010 ms
 8  10.0.12.2  0.012 ms
```

L'alternance de deux adresses est la signature d'une boucle. Pose la parade sur `sb-r2`,
puis relance le ping.

```bash
sudo ip netns exec sb-r2 ip route add unreachable 10.9.0.0/24
sudo ip netns exec sb-a1 ping -c1 -W1 10.9.0.1
```

- `ip route add unreachable 10.9.0.0/24` : une route qui ne mène nulle part et renvoie
  un ICMP « unreachable » à la source.

```console
PING 10.9.0.1 (10.9.0.1) 56(84) bytes of data.
From 10.0.12.2 icmp_seq=1 Destination Host Unreachable
[…]
```

Le paquet s'arrête au premier passage chez `sb-r2`, avec un message qui dit la vérité.
Retire les deux routes.

```bash
sudo ip netns exec sb-r2 ip route del unreachable 10.9.0.0/24
sudo ip netns exec sb-r1 ip route del 10.9.0.0/24
```

- `ip route del` : supprime la route décrite.

## Idée reçue

« Dans une boucle, le paquet tourne indéfiniment et finit par tout bloquer. » Le TTL
garantit qu'il meurt après au plus 255 sauts, 64 pour un paquet émis par Linux. Ce qui
sature le lien, c'est le flux continu de nouveaux paquets, chacun multiplié par le nombre
de passages, pas un paquet immortel.

## Relances probables

- **Pourquoi l'ICMP vient-il de `sb-r2` et pas de `sb-r1` ?** Le paquet part avec un TTL de
  64. `sb-r1` le décrémente au premier passage, puis les décréments alternent ; le 64e,
  celui qui atteint zéro, tombe chez `sb-r2`. Avec un TTL de départ impair, ce serait `sb-r1`.
- **Comment fonctionne traceroute ?** Il exploite exactement ce message, voir
  [[rte-ttl-traceroute]].
- **La route `unreachable` ne casse-t-elle pas les sous-réseaux du bloc ?** Non, parce
  qu'elle est moins spécifique qu'eux : un /24 réellement présent bat un /16 de rejet,
  voir [[rte-plus-long-prefixe]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc791.html#section-3.1 — RFC 791, section 3.1, champ Time to Live : chaque module qui traite le datagramme le décrémente, et le datagramme est détruit à zéro.
- #link https://www.rfc-editor.org/rfc/rfc792.html — RFC 792 : message Time Exceeded, code 0 « time to live exceeded in transit ».
- #link https://www.rfc-editor.org/rfc/rfc7938.html#section-7.5 — RFC 7938, section 7.5 « Routing Micro-Loops » : boucles transitoires pendant la convergence d'un réseau de datacenter.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : types de route `unreachable` (ICMP host unreachable renvoyé) et `blackhole` (paquets jetés en silence).
