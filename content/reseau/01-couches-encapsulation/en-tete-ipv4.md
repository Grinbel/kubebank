---
id: cou-en-tete-ipv4
titre: "Lis-moi un en-tête IPv4 : quels champs comptent en dépannage ?"
niveau: 2
tags: [ipv4, en-tete, ttl, tcpdump]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury ne demande pas de réciter les douze champs. Il veut savoir lesquels tu regardes
quand quelque chose ne va pas, et ce que chacun t'apprend : le TTL pour compter les sauts,
le bit DF pour la fragmentation, le protocole pour savoir ce qui est transporté. Celui qui
croit que la somme de contrôle IP reste la même de bout en bout n'a jamais comparé deux
captures.

## Réponse en 30 secondes

L'en-tête IPv4 fait 20 octets sans option. En dépannage, je regarde d'abord les adresses
source et destination, puis le TTL, la durée de vie, qui perd un à chaque routeur et me dit
combien de sauts le paquet a franchis. Le champ protocole dit ce que porte le paquet : 1
pour ICMP, 6 pour TCP, 17 pour UDP. La longueur totale et le bit DF, « ne pas fragmenter »,
servent dès qu'il y a un problème de taille ; l'identification et le décalage de fragment
servent à recoller les fragments. La somme de contrôle ne couvre que l'en-tête, et chaque
routeur la recalcule parce qu'il vient de modifier le TTL.

## Comprendre

Le cas concret est un SYN TCP de `sb-a1` vers `sb-b1`, capturé en hexadécimal au départ,
sur `sb-a1`, puis à l'arrivée, sur `sb-b1`, après deux routeurs. Les vingt octets de
l'en-tête IP sont identiques à deux octets près : le TTL, qui passe de `40` à `3e`, soit de
64 à 62, et la somme de contrôle, qui passe de `9234` à `9434`. Tout le reste, adresses
comprises, a traversé les routeurs sans changer.

```diagram
type: blocks
caption: Les cinq mots de 32 bits de l'en-tête capturé ; seuls le TTL et la somme de contrôle diffèrent entre le départ et l'arrivée.
nodes:
  - {id: v, label: "version 4, IHL 5", sub: "45", at: [1, 1]}
  - {id: tos, label: "DSCP / ECN", sub: "00", at: [2, 1]}
  - {id: len, label: longueur totale, sub: "003c = 60 octets", at: [3, 1], w: 2}
  - {id: id, label: identification, sub: "9471", at: [1, 2], w: 2}
  - {id: fl, label: "drapeaux, décalage", sub: "4000 : DF, décalage 0", at: [3, 2], w: 2}
  - {id: ttl, label: TTL, sub: "40 au départ, 3e à l'arrivée", at: [1, 3], style: accent}
  - {id: pr, label: protocole, sub: "06 = TCP", at: [2, 3]}
  - {id: ck, label: somme de contrôle, sub: "9234 puis 9434", at: [3, 3], w: 2}
  - {id: src, label: adresse source, sub: "0a01000a = 10.1.0.10", at: [1, 4], w: 4}
  - {id: dst, label: adresse destination, sub: "0a02000a = 10.2.0.10", at: [1, 5], w: 4}
```

Chaque champ utile en dépannage a une raison d'être. Le TTL, Time to Live, existe pour
qu'un paquet pris dans une boucle de routage finisse par mourir : chaque routeur le
décrémente et jette le paquet quand il atteint zéro, en prévenant la source par un message
ICMP « time exceeded ». Comme Linux part de 64, un TTL reçu de 62 t'apprend que deux
routeurs se trouvent sur le chemin ; un TTL qui diminue d'une capture à l'autre pour le
même flux révèle un changement de chemin.

Le champ protocole indique quelle couche lira la charge, ce qui explique qu'un pare-feu
puisse filtrer ICMP sans toucher à TCP. La longueur totale compte l'en-tête et les
données ; elle te dit si le paquet dépasse la MTU d'un lien. Les drapeaux contiennent le
bit DF, Don't Fragment : quand il est levé, comme sur presque tout le trafic TCP de Linux,
un routeur qui ne peut pas transmettre le paquet tel quel le jette et renvoie une erreur
au lieu de le découper. L'identification et le décalage de fragment servent seulement au
réassemblage des fragments, détaillé dans [[cou-fragmentation]].

La somme de contrôle de l'en-tête ne protège que l'en-tête, pas les données : TCP et UDP
ont la leur. Puisque le routeur modifie le TTL, il doit aussi la recalculer, sinon le saut
suivant jetterait le paquet comme corrompu. Ici, le TTL occupe l'octet de poids fort de
son mot de 16 bits ; en baissant de 2, il fait monter la somme de contrôle de `0x0200`,
d'où `9234` puis `9434`. Le champ DSCP, enfin, porte une classe de service que les
réseaux d'entreprise utilisent pour la qualité de service et que le cloud public ignore
souvent.

## Vérifie-le toi-même

Démarre un serveur web dans `sb-b1`, dans un premier terminal.

```bash
mkdir -p /tmp/sb-www && echo bonjour > /tmp/sb-www/index.html
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `ip netns exec sb-b1` : lance la commande dans l'espace de noms réseau `sb-b1`.
- `-m http.server` : le serveur web livré avec Python, sur le port `80`.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier.

Lance deux captures du seul SYN, une sur chaque hôte, dans deux autres terminaux. Prédis la
valeur hexadécimale du TTL à l'arrivée.

```bash
sudo ip netns exec sb-a1 tcpdump -i eth0 -nn -XX -c 1 'tcp[tcpflags] & tcp-syn != 0 and dst port 80'
```

- `-i eth0` : capture sur la carte de `sb-a1`.
- `-nn` : n'affiche ni noms d'hôtes ni noms de services.
- `-XX` : affiche toute la trame en hexadécimal.
- `-c 1` : s'arrête après un paquet.
- `'tcp[tcpflags] & tcp-syn != 0 and dst port 80'` : ne garde que les segments dont le
  drapeau SYN est levé et qui vont vers le port 80.

```bash
sudo ip netns exec sb-b1 tcpdump -i eth0 -nn -XX -c 1 'tcp[tcpflags] & tcp-syn != 0 and dst port 80'
```

- Mêmes options, cette fois sur la carte de `sb-b1`.

```bash
sudo ip netns exec sb-a1 curl -s -o /dev/null http://10.2.0.10/
```

- `-s` : mode silencieux.
- `-o /dev/null` : jette la page reçue.

```console
[sur sb-a1]
	0x0000:  3a49 433a 21bf 6609 af87 b5d2 0800 4500  :IC:!.f.......E.
	0x0010:  003c 9471 4000 4006 9234 0a01 000a 0a02  .<.q@.@..4......
	0x0020:  000a bb42 0050 0f71 a5e2 0000 0000 a002  ...B.P.q........
[…]
[sur sb-b1]
	0x0000:  d68b fb82 ad60 b656 04b1 d41d 0800 4500  .....`.V......E.
	0x0010:  003c 9471 4000 3e06 9434 0a01 000a 0a02  .<.q@.>..4......
	0x0020:  000a bb42 0050 0f71 a5e2 0000 0000 a002  ...B.P.q........
[…]
```

L'en-tête IP commence au quinzième octet, sur `4500`. Sur la deuxième ligne, compare
octet par octet : `003c` et `9471` sont identiques, `4000` aussi, puis `40` devient `3e` et
`9234` devient `9434`. Les adresses `0a01 000a` et `0a02 000a` n'ont pas bougé, alors que
les six premiers octets de chaque ligne `0x0000`, les MAC, sont tout autres. L'option
`-v` de `tcpdump` affiche ces champs déjà décodés ; pour un autre SYN capturé sur `sb-b1`,
elle donnait `(tos 0x0, ttl 62, id 39323, offset 0, flags [DF], proto TCP (6), length 60)`. Arrête le serveur avec Ctrl+C.

## Idée reçue

« Un TTL de 64 à l'arrivée veut dire que le paquet a fait 64 sauts. » Le TTL compte à
rebours à partir d'une valeur initiale choisie par le système d'origine : 64 pour Linux, et
d'autres valeurs pour d'autres systèmes. Le nombre de sauts se lit donc comme la
différence entre la valeur initiale probable et la valeur reçue.

## Relances probables

- **Et en IPv6 ?** L'en-tête de base fait 40 octets et ne contient plus de champ de
  somme de contrôle, donc un routeur n'a rien à recalculer. Le TTL y porte le nom de Hop
  Limit et joue le même rôle.
- **Que devient l'identification quand DF est levé ?** Elle ne sert plus au réassemblage,
  puisque le paquet ne sera jamais fragmenté ; la RFC 6864 assouplit d'ailleurs les règles
  de son unicité pour ces paquets.
- **Qu'apprends-tu du TTL d'une réponse ?** Le nombre de routeurs franchis par la réponse,
  qui peut différer de l'aller quand le routage est asymétrique. Les adresses qui changent
  ou non en route sont dans [[cou-adresses-par-couche]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc791.html#section-3.1 — RFC 791, section 3.1 « Internet Header Format » : la disposition des champs, le TTL décrémenté à chaque traitement, le drapeau DF et la somme de contrôle de l'en-tête recalculée à chaque point où l'en-tête change.
- #link https://www.iana.org/assignments/protocol-numbers — IANA, « Assigned Internet Protocol Numbers » : 1 pour ICMP, 6 pour TCP, 17 pour UDP.
- #link https://www.rfc-editor.org/rfc/rfc8200.html#section-3 — RFC 8200, section 3 « IPv6 Header Format » : l'en-tête IPv6, son champ Hop Limit et l'absence de somme de contrôle d'en-tête.
- #link https://www.rfc-editor.org/rfc/rfc6864.html — RFC 6864, « Updated Specification of the IPv4 ID Field » : l'identification des paquets atomiques, non fragmentés et marqués DF.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — tcpdump(1) : les options `-XX`, `-nn`, `-c` et la syntaxe des filtres `tcp[tcpflags]`.
