---
id: rte-ttl-traceroute
titre: "Comment fonctionne traceroute, et que veulent dire les étoiles ?"
niveau: 2
tags: [routage, traceroute, ttl, icmp]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre le mécanisme du TTL et des messages ICMP, pas seulement « ça liste
les routeurs ». Il vérifie surtout que tu sais lire une ligne d'étoiles : un routeur qui
ne répond pas n'est pas un routeur qui ne transmet pas. Conclure « la panne est au saut
où apparaissent les étoiles » est la réponse qui inquiète.

## Réponse en 30 secondes

Chaque paquet IP porte un TTL, un compteur que chaque routeur décrémente ; à zéro, le
routeur jette le paquet et renvoie à la source un message ICMP « time exceeded ».
Traceroute en tire parti : il envoie des sondes avec un TTL de 1, puis 2, puis 3, et
chaque routeur qui jette une sonde révèle son adresse par ce message. La destination,
elle, répond autrement, par exemple « port unreachable » pour une sonde UDP vers un port
fermé, ce qui marque la fin. Une étoile signifie qu'aucune réponse n'est arrivée dans le
délai. C'est souvent un routeur qui ne génère pas ou filtre ces messages, alors qu'il
transmet très bien le trafic : si les sauts suivants répondent, il n'y a pas de panne.

## Comprendre

Le TTL, pour Time To Live, est un champ de l'en-tête IPv4. Linux le règle à 64 pour les
paquets qu'il émet. Chaque routeur qui transmet un paquet retire 1 ; s'il obtient 0, il
ne transmet pas, il jette le paquet et renvoie à la source un ICMP de type 11, code 0,
« time exceeded in transit ». Ce mécanisme existe pour qu'un paquet pris dans une boucle
finisse par mourir, comme le montre [[rte-boucle]]. Traceroute le détourne pour
cartographier le chemin.

Voici la capture sur `lana`, l'interface de `sb-r1` côté LAN A, pendant un traceroute de
`sb-a1` vers `sb-b1` limité à une sonde par saut.

```console
03:39:39.279002 IP 10.1.0.10.49633 > 10.2.0.10.33434: UDP, length 32
03:39:39.279020 IP 10.1.0.1 > 10.1.0.10: ICMP time exceeded in-transit, length 68
03:39:39.279038 IP 10.1.0.10.48824 > 10.2.0.10.33435: UDP, length 32
03:39:39.279049 IP 10.0.12.2 > 10.1.0.10: ICMP time exceeded in-transit, length 68
03:39:39.279060 IP 10.1.0.10.44839 > 10.2.0.10.33436: UDP, length 32
03:39:39.279075 IP 10.2.0.10 > 10.1.0.10: ICMP 10.2.0.10 udp port 33436 unreachable, length 68
```

```diagram
type: sequence
caption: Chaque sonde va un saut plus loin ; le routeur qui la jette se nomme par un ICMP time exceeded, la destination par un port unreachable.
actors: [sb-a1, sb-r1, sb-r2, sb-b1]
steps:
  - "sb-a1 -> sb-r1: UDP 33434, TTL 1"
  - "sb-r1 --> sb-a1: ICMP time exceeded (10.1.0.1)"
  - "sb-a1 -> sb-r2: UDP 33435, TTL 2"
  - "sb-r2 --> sb-a1: ICMP time exceeded (10.0.12.2)"
  - "sb-a1 -> sb-b1: UDP 33436, TTL 3"
  - "sb-b1 => sb-a1: ICMP port 33436 unreachable"
```

La première sonde part avec un TTL de 1 vers le port UDP 33434. `sb-r1` le ramène à 0 et
répond depuis 10.1.0.1. La deuxième, TTL 2, passe `sb-r1` et meurt chez `sb-r2`, qui
répond depuis 10.0.12.2, son adresse sur le lien d'arrivée. La troisième atteint
`sb-b1`, qui n'écoute pas sur le port 33436 et répond « port unreachable » : traceroute
sait qu'il est arrivé. Le port change à chaque sonde pour que traceroute associe chaque
réponse, qui recopie l'en-tête de la sonde, à la sonde qui l'a provoquée.

L'adresse affichée est celle de l'interface par laquelle le routeur émet le message
d'erreur, en général celle d'arrivée de la sonde. Le chemin montré est celui de l'aller ;
le retour des messages peut prendre un autre chemin, qui n'apparaît nulle part.

Les étoiles viennent de trois causes. Un routeur peut limiter ou ne pas générer les
messages ICMP, ce qui est fréquent sur les équipements d'opérateur et dans le cloud. Un
pare-feu peut bloquer les sondes UDP, ou les ICMP qui reviennent. Enfin, le paquet peut
réellement se perdre. Seule la dernière cause est une panne, et elle se reconnaît à ce
que tous les sauts suivants restent muets. Quand un pare-feu bloque UDP, on change de
sonde : `-I` envoie des requêtes ICMP echo, `-T` des segments TCP SYN, ce qui passe
mieux vers un serveur web.

## Vérifie-le toi-même

Lance un traceroute de `sb-a1` vers `sb-b1`. Prédis le nombre de lignes et l'adresse
affichée au deuxième saut.

```bash
sudo ip netns exec sb-a1 traceroute -n 10.2.0.10
```

- `sudo ip netns exec sb-a1` : exécute dans le namespace de l'hôte `sb-a1`, en root.
- `-n` : affiche les adresses sans chercher les noms, donc sans attendre le DNS.

```console
traceroute to 10.2.0.10 (10.2.0.10), 30 hops max, 60 byte packets
 1  10.1.0.1  0.038 ms  0.012 ms  0.011 ms
 2  10.0.12.2  0.022 ms  0.019 ms  0.015 ms
 3  10.2.0.10  0.028 ms  0.019 ms  0.018 ms
```

Trois temps par ligne, parce que traceroute envoie trois sondes par saut ; `30 hops max`
est le TTL maximal essayé. Fais maintenant taire `sb-r1` : une règle nftables jette les
messages « time exceeded » qu'il émet, sans toucher au trafic qu'il transmet.

```bash
sudo ip netns exec sb-r1 nft add table ip filt
sudo ip netns exec sb-r1 nft add chain ip filt out '{ type filter hook output priority 0; }'
sudo ip netns exec sb-r1 nft add rule ip filt out icmp type time-exceeded drop
```

- `nft add table ip filt` : crée une table nommée `filt` pour la famille IPv4.
- `nft add chain ip filt out '{ … }'` : crée une chaîne `out` accrochée au point
  `output`, celui des paquets émis par la machine elle-même, avec la priorité 0.
- `nft add rule … icmp type time-exceeded drop` : jette les ICMP « time exceeded ».

```bash
sudo ip netns exec sb-a1 traceroute -n -w1 10.2.0.10
```

- `-w1` : attend une seconde au plus chaque réponse, au lieu de cinq par défaut.

```console
traceroute to 10.2.0.10 (10.2.0.10), 30 hops max, 60 byte packets
 1  * * *
 2  10.0.12.2  0.021 ms  0.015 ms  0.013 ms
 3  10.2.0.10  0.027 ms  0.019 ms  0.018 ms
```

Le premier saut n'est plus qu'étoiles, et pourtant les sondes suivantes le traversent :
`sb-r1` transmet très bien, il refuse seulement de se nommer. Retire la règle.

```bash
sudo ip netns exec sb-r1 nft delete table ip filt
```

- `nft delete table ip filt` : supprime la table et tout ce qu'elle contient.

## Idée reçue

« Les étoiles montrent où le paquet se perd. » Une ligne d'étoiles suivie de sauts qui
répondent prouve au contraire que le paquet passe. Seules des étoiles jusqu'à la fin
désignent une perte, et même alors elles disent seulement que plus rien ne répond au-delà
du dernier saut visible.

## Relances probables

- **Pourquoi un traceroute alterne-t-il entre deux adresses ?** C'est la signature d'une
  boucle de routage, où deux routeurs se renvoient le paquet ; voir [[rte-boucle]].
- **Quelle différence avec `mtr` ?** `mtr` envoie les mêmes sondes en continu et calcule
  la perte par saut. Une perte sur un saut intermédiaire mais pas sur les suivants vient
  de la limitation des ICMP de ce routeur, pas d'une perte réelle.
- **Faut-il bloquer les ICMP sur un pare-feu ?** Pas tous : les messages d'erreur servent
  au diagnostic et à la découverte de la MTU, voir [[rte-icmp-redirect-unreachable]].

## Sources

- #link https://man7.org/linux/man-pages/man8/traceroute.8.html — traceroute(8) : sondes UDP vers 33434 puis ports croissants, `-I` (ICMP echo), `-T` (TCP SYN), `-n`, `-m` (30 par défaut), `-q` (3 sondes) et `-w` (5 secondes par défaut).
- #link https://www.rfc-editor.org/rfc/rfc792.html — RFC 792 (ICMP) : messages Time Exceeded (type 11, code 0 en transit) et Destination Unreachable (type 3, code 3 port unreachable).
- #link https://docs.kernel.org/networking/ip-sysctl.html#proc-sys-net-ipv4-variables — IP Sysctl, `ip_default_ttl` : TTL de 64 par défaut pour les paquets émis.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8), section des chaînes de base : « Packets sent by local processes are processed by the output hook ».
