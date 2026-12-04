---
id: adr-ip-et-masque
titre: "Que signifie 10.1.0.10/24, et à quoi sert le masque ?"
niveau: 1
tags: [ipv4, masque, cidr]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire une adresse avec son préfixe, et que tu relies le masque à
une décision concrète du système : qui est sur mon lien, qui ne l'est pas. Réciter
« 255.255.255.0 » sans savoir ce que le noyau en fait est la réponse qui inquiète.

## Réponse en 30 secondes

Une adresse IPv4 est un nombre de 32 bits. Le suffixe `/24` dit que les 24 premiers bits
désignent le réseau et que les 8 derniers désignent l'hôte dans ce réseau. Le masque est la
même information écrite autrement, 255.255.255.0 : vingt-quatre bits à 1 puis huit bits à 0.
Un ET binaire entre l'adresse et le masque donne l'adresse du réseau, ici 10.1.0.0. La
dernière adresse du bloc, 10.1.0.255, est l'adresse de diffusion. Le noyau se sert du masque
pour créer la route « connectée » : tout ce qui tombe dans 10.1.0.0/24 se joint directement
sur le lien, le reste part vers la passerelle.

## Comprendre

Dans le laboratoire, l'hôte `sb-a1` porte l'adresse 10.1.0.10/24 sur son interface `eth0`.
Cette notation s'appelle CIDR, pour Classless Inter-Domain Routing : l'adresse est suivie
d'une barre oblique et d'une longueur de préfixe, le nombre de bits de tête qui identifient
le réseau. Elle a remplacé dans les années 1990 les anciennes classes A, B et C, où la
taille du réseau se déduisait du premier octet.

Écris l'adresse en binaire et le masque dessous. Le masque d'un /24 aligne vingt-quatre 1
puis huit 0. Le ET binaire garde un bit de l'adresse là où le masque vaut 1 et met 0
ailleurs : il efface la partie hôte et laisse le numéro de réseau, 10.1.0.0.

```diagram
type: blocks
caption: Le masque /24 coupe l'adresse en deux. Le ET binaire garde la partie réseau et donne 10.1.0.0, le bloc compte 256 adresses.
nodes:
  - {id: ip, label: "adresse 10.1.0.10", sub: "00001010.00000001.00000000.00001010", at: [1, 1], w: 2}
  - {id: mask, label: "masque /24 = 255.255.255.0", sub: "11111111.11111111.11111111.00000000", at: [1, 2], w: 2}
  - {id: net, label: "réseau 10.1.0.0", sub: "partie réseau : 24 bits gardés", at: [3, 1], style: accent}
  - {id: host, label: "hôte n° 10", sub: "partie hôte : 8 bits", at: [3, 2]}
  - {id: bc, label: "diffusion 10.1.0.255", sub: "partie hôte tout à 1", at: [4, 1]}
  - {id: use, label: "hôtes .1 à .254", sub: "254 adresses", at: [4, 2]}
edges:
  - ip => net: ET masque
  - mask -> host: bits à 0
  - net -> bc
  - host -> use
```

Deux adresses du bloc sont particulières. Celle dont la partie hôte vaut zéro, 10.1.0.0,
nomme le réseau lui-même. Celle dont la partie hôte est entièrement à 1, 10.1.0.255, est
l'adresse de diffusion dirigée : un paquet envoyé là est destiné à tous les hôtes du lien.
Il reste donc 2⁸ − 2 = 254 adresses attribuables, de 10.1.0.1 à 10.1.0.254.

Le masque n'est pas une décoration, parce que le noyau en tire une route. Quand tu ajoutes
l'adresse, Linux crée automatiquement `10.1.0.0/24 dev eth0 proto kernel scope link` :
`proto kernel` signale une route posée par le noyau, `scope link` qu'elle ne passe par
aucune passerelle. Pour 10.1.0.11, le noyau émet donc une requête ARP sur `eth0` et parle
directement à la machine. Pour 10.2.0.10, aucune route connectée ne convient, donc le
paquet suit la route par défaut vers 10.1.0.1.

Un détail visible dans le labo surprend souvent. La sortie de `ip addr` ne montre pas de
`brd 10.1.0.255`, parce que le script a ajouté l'adresse sans l'option `brd +`. Linux ne
calcule pas l'adresse de diffusion de lui-même avec `ip addr add` : il faut la demander.
L'hôte joint ses voisins sans elle, puisque l'unicast n'en a pas besoin. Seuls les
programmes qui envoient vers l'adresse de diffusion du sous-réseau, rares aujourd'hui, en
dépendent.

## Vérifie-le toi-même

Avant de lancer la commande, prédis la route connectée que tu vas trouver sur `sb-a1`.

```bash
sudo ip netns exec sb-a1 ip -4 addr show dev eth0
sudo ip netns exec sb-a1 ip route
```

- `ip netns exec sb-a1` : exécute la commande dans le namespace réseau `sb-a1`, l'hôte .10
  du LAN A.
- `-4` : n'affiche que les adresses IPv4.
- `addr show dev eth0` : limite l'affichage à l'interface `eth0`.
- `ip route` : affiche la table de routage principale du namespace.

```console
1180: eth0@if1179: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns sb-swa
    inet 10.1.0.10/24 scope global eth0
       valid_lft forever preferred_lft forever
default via 10.1.0.1 dev eth0 
10.1.0.0/24 dev eth0 proto kernel scope link src 10.1.0.10 
```

La deuxième route est la conséquence directe du `/24`. Le numéro de l'interface, ici 1180,
dépend de l'ordre de création et sera différent chez toi. Fais maintenant le ET binaire
toi-même avec le module `ipaddress` de Python.

```bash
python3 -c "
import ipaddress as i
a=i.ip_address('10.1.0.10'); m=i.ip_address('255.255.255.0')
for x in (a, m, i.ip_address(int(a) & int(m))): print(f'{int(x):032b}  {x}')"
```

- `python3 -c` : exécute le programme passé entre guillemets au lieu d'un fichier.
- `int(a) & int(m)` : le ET binaire entre l'adresse et le masque, vus comme des entiers.
- `:032b` : écrit l'entier en binaire sur 32 chiffres, zéros de tête compris.

```console
00001010000000010000000000001010  10.1.0.10
11111111111111111111111100000000  255.255.255.0
00001010000000010000000000000000  10.1.0.0
```

```bash
python3 -c "import ipaddress as i; n=i.ip_interface('10.1.0.10/24'); print(n.network, n.netmask, n.network.broadcast_address, n.network.num_addresses)"
```

- `python3 -c` : exécute le programme donné en ligne de commande.
- `ip_interface` : un objet qui garde l'adresse et son préfixe, d'où l'on tire le réseau.

```console
10.1.0.0/24 255.255.255.0 10.1.0.255 256
```

Pour t'entraîner sans terminal, le simulateur réseau du site propose le module « Le binaire et l'adresse IPv4 », exercices « Le masque » et « Réseau et diffusion ».

## Idée reçue

« Un /24, c'est une classe C. » Les classes ont disparu en 1993 avec CIDR, décrit
aujourd'hui par la RFC 4632. 10.1.0.0/24 commence par 10, ce qui en aurait fait une classe A,
et pourtant c'est un /24 parfaitement valide. Parler de classe en entretien laisse croire que
la taille d'un réseau se lit dans son premier octet, ce qui est faux depuis trente ans.

## Relances probables

- **Pourquoi le noyau a-t-il besoin du masque si la passerelle connaît le chemin ?** Parce
  que c'est l'hôte qui décide, avant même d'émettre, s'il parle directement ou s'il passe
  par la passerelle. Un masque faux change cette décision, ce que montre
  [[adr-meme-reseau]].
- **Combien d'hôtes dans un /27 ?** 2⁵ − 2 = 30. Le calcul général, et les exceptions du
  /31 et du /32, sont dans [[adr-calcul-sous-reseau]].
- **Que vaut 10.1.0.10/24 en notation de masque à l'envers, le wildcard ?** 0.0.0.255,
  l'inverse bit à bit du masque. On le rencontre dans les listes d'accès de certains
  routeurs, jamais dans `ip`.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-3.1 — RFC 4632, section 3.1 « Basic Concept and Prefix Notation » : la notation adresse/longueur de préfixe et la fin des classes.
- #link https://www.rfc-editor.org/rfc/rfc1122.html — RFC 1122, section 3.3.6 « Broadcasts » : l'adresse de diffusion dirigée, partie hôte entièrement à 1.
- #link https://man7.org/linux/man-pages/man8/ip-address.8.html — ip-address(8) : l'option `broadcast`, abrégée `brd`, et le symbole `+` qui calcule l'adresse de diffusion en mettant les bits hôtes à 1.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : les champs `proto kernel` et `scope link` d'une route.
