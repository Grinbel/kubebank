---
id: rte-passerelle
titre: "Qu'est-ce qu'une passerelle par défaut, et que se passe-t-il sans elle ?"
niveau: 1
tags: [routage, passerelle, ip-route]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une machine envoie directement ce qui est sur son réseau
local et confie tout le reste à un routeur. Il attend aussi le symptôme exact d'une
passerelle absente. La réponse qui inquiète : « sans passerelle, Internet ne marche plus »,
sans savoir ce qui continue de fonctionner ni quel message s'affiche.

## Réponse en 30 secondes

La passerelle par défaut est l'adresse du routeur à qui une machine confie tout paquet
dont la destination n'est couverte par aucune autre route. Elle s'écrit comme une route
vers 0.0.0.0/0, le préfixe qui contient toutes les adresses, et elle doit se trouver sur
un réseau directement connecté. Sans elle, la machine parle encore à ses voisins du même
sous-réseau, parce qu'une route connectée les couvre. Pour toute autre destination, le
noyau ne trouve aucune route et refuse d'envoyer : `ping` échoue aussitôt avec « Network
is unreachable », sans qu'aucun paquet ne sorte. Ce refus immédiat la distingue d'une
panne plus loin, qui se traduit par un délai d'attente.

## Comprendre

Prends l'hôte `sb-a1` du laboratoire, adresse 10.1.0.10 sur le réseau 10.1.0.0/24. Sa
table de routage tient en deux lignes. La première, `10.1.0.0/24 dev eth0 proto kernel`,
a été créée par le noyau quand l'adresse a été posée sur l'interface : c'est une route
connectée, qui dit que toute adresse de 10.1.0.0 à 10.1.0.255 se joint directement par
`eth0`. La seconde, `default via 10.1.0.1 dev eth0`, dit que tout le reste part vers le
routeur `sb-r1`, joignable à 10.1.0.1.

```diagram
type: blocks
caption: Le voisin 10.1.0.11 est couvert par la route connectée ; 10.2.0.10 n'est couvert que par la route par défaut, qui le confie au routeur.
nodes:
  - {id: a1, label: sb-a1, sub: "10.1.0.10", at: [1, 1], style: accent}
  - {id: a2, label: sb-a2, sub: "10.1.0.11", at: [1, 2]}
  - {id: r1, label: sb-r1 passerelle, sub: "10.1.0.1", at: [2, 1]}
  - {id: b1, label: sb-b1, sub: "10.2.0.10", at: [3, 1], style: ext}
groups:
  - {label: "LAN A 10.1.0.0/24", from: [1, 1], to: [2, 2]}
edges:
  - a1 -> a2: route connectée
  - a1 => r1: default via 10.1.0.1
  - r1 -> b1: décision de r1
```

Le mot « par défaut » a un sens précis. Pour chaque paquet, le noyau cherche dans la
table la route dont le préfixe contient la destination et qui est la plus spécifique.
La route par défaut a un préfixe de longueur zéro : elle contient toutes les adresses,
donc elle ne gagne que si aucune autre ne correspond. C'est un filet de sécurité, pas un
aiguillage prioritaire.

La passerelle doit être sur un réseau connecté, parce que la machine ne lui parle pas en
IP : elle cherche son adresse matérielle par ARP, le protocole qui traduit une adresse IP
voisine en adresse MAC, puis lui envoie la trame Ethernet. Le paquet garde la destination
finale 10.2.0.10 ; seule l'adresse MAC de destination désigne le routeur. Une passerelle
hors du sous-réseau est refusée par `ip route add` avec « Nexthop has invalid gateway ».

Sans route par défaut, la recherche échoue pour toute destination hors du LAN. Le noyau
ne sait pas à qui remettre le paquet, donc il le refuse dès l'appel système, et le
programme reçoit l'erreur `ENETUNREACH`, affichée « Network is unreachable ». Rien ne
part sur le câble. C'est un indice précieux en dépannage : une erreur immédiate vient de
la table locale, tandis qu'un délai d'attente sans réponse signifie que le paquet est
parti et s'est perdu plus loin.

Sur un serveur, la passerelle arrive le plus souvent par DHCP ou par la configuration du
réseau, et dans le cloud elle est fournie par le routeur virtuel du sous-réseau. Le
mécanisme reste le même : une ligne `default via` dans la table.

La chaîne « Un ping d'un LAN à l'autre, saut par saut », dans l'onglet Chaînes, rejoue
ce trajet nœud par nœud ; sa panne « sb-a1 n'a pas de route par défaut » montre ce que
devient le paquet quand cette ligne disparaît.

## Vérifie-le toi-même

Lis la table de `sb-a1`, retire la route par défaut, puis essaie de joindre un hôte de
l'autre LAN et un voisin. Prédis avant de lancer : lequel des deux pings échoue, et
est-ce immédiat ou après un délai ?

```bash
sudo ip netns exec sb-a1 ip route
```

- `sudo` : les commandes dans un netns demandent les droits root.
- `ip netns exec sb-a1` : exécute la commande qui suit dans le namespace réseau `sb-a1`.
- `ip route` : affiche la table de routage principale.

```console
default via 10.1.0.1 dev eth0 
10.1.0.0/24 dev eth0 proto kernel scope link src 10.1.0.10 
```

```bash
sudo ip netns exec sb-a1 ip route del default
sudo ip netns exec sb-a1 ping -c2 10.2.0.10
```

- `ip route del default` : supprime la route vers 0.0.0.0/0.
- `ping -c2` : `-c2` envoie deux requêtes d'écho puis s'arrête.

```console
ping: connect: Network is unreachable
```

L'erreur sort sans attendre et sans statistiques : `ping` n'a même pas pu préparer
l'envoi. Le voisin, lui, répond toujours.

```bash
sudo ip netns exec sb-a1 ping -c2 -W1 10.1.0.11
```

- `-W1` : attend au plus une seconde chaque réponse.

```console
64 bytes from 10.1.0.11: icmp_seq=1 ttl=64 time=0.056 ms
64 bytes from 10.1.0.11: icmp_seq=2 ttl=64 time=0.065 ms
[…]
2 packets transmitted, 2 received, 0% packet loss, time 1031ms
```

Remets la route, puis demande au noyau la décision qu'il prend pour chaque destination.

```bash
sudo ip netns exec sb-a1 ip route add default via 10.1.0.1
sudo ip netns exec sb-a1 ip route get 10.2.0.10
```

- `ip route add default via 10.1.0.1` : recrée la route par défaut vers le routeur.
- `ip route get 10.2.0.10` : affiche la route que le noyau choisirait pour cette adresse,
  sans rien envoyer.

```console
10.2.0.10 via 10.1.0.1 dev eth0 src 10.1.0.10 uid 0 
    cache 
```

Le mot `via` indique un relais : le paquet ira à la MAC de 10.1.0.1. Pour 10.1.0.11, la
même commande répond sans `via`, parce que le voisin se joint directement.

## Idée reçue

« La passerelle reçoit les paquets qui lui sont adressés. » L'adresse IP de destination
reste celle de la machine finale du début à la fin. La passerelle n'apparaît que dans
l'en-tête Ethernet, par son adresse MAC : c'est pour cela qu'elle doit être sur le même
lien, et c'est pour cela qu'une capture sur le LAN ne montre jamais 10.1.0.1 comme
destination IP d'un paquet transmis.

## Relances probables

- **Et si deux routes par défaut existent ?** Le noyau prend celle de plus petite
  métrique. À métrique égale, la seconde est refusée, sauf si tu la déclares en
  multichemin ; voir [[rte-plus-long-prefixe]] et [[rte-ecmp]].
- **Comment lis-tu le reste de la table ?** Chaque champ de `ip route` a un sens précis,
  détaillé dans [[rte-table]].
- **Le ping part mais rien ne revient, est-ce la passerelle ?** Pas forcément : l'aller
  peut être bon et le retour cassé sur un autre routeur, voir [[rte-retour]].

## Sources

- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : syntaxe de `ip route add`, `del` et `get`, et le préfixe `default` équivalent à 0/0.
- #link https://www.rfc-editor.org/rfc/rfc1812.html#section-5.2.4.3 — RFC 1812, section 5.2.4.3 : sélection de la route par le plus long préfixe, la route par défaut n'étant choisie qu'en dernier.
- #link https://man7.org/linux/man-pages/man3/errno.3.html — errno(3) : `ENETUNREACH`, « Network unreachable ».
