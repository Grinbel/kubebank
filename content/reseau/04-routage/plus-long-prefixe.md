---
id: rte-plus-long-prefixe
titre: "Deux routes couvrent la destination : laquelle gagne ?"
niveau: 2
tags: [routage, prefixe, metrique, ip-route]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais l'ordre exact de la sélection : la longueur du préfixe
d'abord, la métrique seulement entre préfixes identiques. Il pose souvent le piège d'une
route large à faible métrique contre une route précise à forte métrique. Répondre « la
plus petite métrique » sans parler du préfixe est l'erreur attendue.

## Réponse en 30 secondes

Le routeur garde toutes les routes dont le préfixe contient la destination, puis choisit
celle dont le préfixe est le plus long, c'est-à-dire la plus spécifique. Un /32 bat un
/24, qui bat un /16, qui bat la route par défaut en /0, quelles que soient leurs
métriques. La métrique n'intervient qu'entre deux routes de même préfixe exact, et la
plus petite gagne. Cette règle permet de poser une exception précise par-dessus une
route générale sans la toucher. Pour connaître la décision réelle, je lance
`ip route get` avec l'adresse : le noyau applique l'algorithme et affiche la route retenue.

## Comprendre

Sur `sb-r1`, le LAN B 10.2.0.0/24 passe par `sb-r2`. Ajoute deux routes qui le
recouvrent et pointent vers `sb-gw` : un /16 qui contient tout 10.2.0.0 à 10.2.255.255,
et un /32 qui ne contient que l'hôte 10.2.0.10. La table compte alors quatre routes pour
une adresse comme 10.2.0.10 : la route par défaut, le /16, le /24 et le /32.

```console
default via 10.0.13.2 dev to-gw 
[…]
10.2.0.0/24 via 10.0.12.2 dev to-r2 
10.2.0.0/16 via 10.0.13.2 dev to-gw 
10.2.0.10 via 10.0.13.2 dev to-gw 
```

```diagram
type: blocks
caption: Chaque destination prend la route la plus spécifique qui la contient ; la route par défaut ne sert que lorsqu'aucune autre ne correspond.
nodes:
  - {id: d1, label: "10.2.0.10", at: [1, 1], style: accent}
  - {id: d2, label: "10.2.0.53", at: [1, 2]}
  - {id: d3, label: "10.2.7.7", at: [1, 3]}
  - {id: d4, label: "10.3.0.1", at: [1, 4]}
  - {id: r32, label: "10.2.0.10/32", sub: "vers sb-gw", at: [2, 1]}
  - {id: r24, label: "10.2.0.0/24", sub: "vers sb-r2", at: [2, 2]}
  - {id: r16, label: "10.2.0.0/16", sub: "vers sb-gw", at: [2, 3]}
  - {id: r0, label: "default /0", sub: "vers sb-gw", at: [2, 4]}
edges:
  - d1 => r32: 32 bits communs
  - d2 -> r24: 24 bits
  - d3 -> r16: 16 bits
  - d4 -> r0: aucun autre
```

Le noyau ne lit pas la table de haut en bas. Il range les préfixes dans un arbre et
descend bit par bit le long de l'adresse de destination ; la dernière route rencontrée
sur ce chemin est la plus longue qui correspond. L'ordre d'affichage d'`ip route` n'a
donc aucune importance, contrairement à l'ordre des règles d'un pare-feu.

Pourquoi le plus long gagne-t-il ? Parce qu'un préfixe plus long décrit un ensemble plus
petit, donc une information plus précise sur la destination. C'est la base de
l'agrégation d'Internet, appelée CIDR, pour Classless Inter-Domain Routing : un
fournisseur annonce un gros bloc, un client annonce un morceau, et le trafic vers ce
morceau suit l'annonce précise sans qu'on retire le gros bloc. C'est aussi l'arme d'un
détournement de route, qui annonce un préfixe plus spécifique que celui de la victime
pour attirer son trafic, comme le raconte [[rte-bgp-incident]].

La métrique n'arrive qu'ensuite. Ajoute une seconde route pour exactement 10.2.0.0/24,
vers `sb-gw`, avec la métrique 50. Les deux routes coexistent, et la première, de
métrique 0, reste choisie. Si elle disparaît, par exemple parce qu'on désactive l'interface `to-r2`
(`ip link set to-r2 down`), le noyau retire la route qui en dépend et celle de métrique 50
prend le relais : c'est ainsi qu'on pose une route de secours statique. Une simple perte de
porteuse ne suffit pas : la route reste, marquée `linkdown`, et reste utilisée tant que
`ignore_routes_with_linkdown` vaut 0. Un retour de l'interface ne recrée pas non plus une
route statique supprimée.

Le même raisonnement s'applique partout où une table de routage existe. Dans le cloud,
une table de VPC applique aussi le plus long préfixe : une route 10.2.0.0/24 vers un
peering l'emporte sur une route 0.0.0.0/0 vers une passerelle NAT. Kubernetes s'appuie
sur la même règle quand un nœud reçoit une route /24 par Pod CIDR.

## Vérifie-le toi-même

Ajoute les deux routes sur `sb-r1`, puis prédis la sortie pour quatre destinations
avant de lancer `ip route get`.

```bash
sudo ip netns exec sb-r1 ip route add 10.2.0.0/16 via 10.0.13.2
sudo ip netns exec sb-r1 ip route add 10.2.0.10/32 via 10.0.13.2
```

- `sudo ip netns exec sb-r1` : exécute dans le namespace du routeur `sb-r1`, en root.
- `ip route add 10.2.0.0/16 via 10.0.13.2` : ajoute une route vers le /16 par `sb-gw`.

```bash
sudo ip netns exec sb-r1 ip route get 10.2.0.10
```

- `ip route get` : affiche la route retenue pour l'adresse donnée, sans rien envoyer.

```console
10.2.0.10 via 10.0.13.2 dev to-gw src 10.0.13.1 uid 0 
    cache 
```

Répète la commande pour 10.2.0.53, 10.2.7.7 et 10.3.0.1 :

```console
10.2.0.53 via 10.0.12.2 dev to-r2 src 10.0.12.1 uid 0 
10.2.7.7 via 10.0.13.2 dev to-gw src 10.0.13.1 uid 0 
10.3.0.1 via 10.0.13.2 dev to-gw src 10.0.13.1 uid 0 
```

10.2.0.53 suit toujours le /24 vers `sb-r2`, parce que le /32 ne le couvre pas. 10.2.7.7
tombe hors du /24 et prend le /16 ; 10.3.0.1 n'est couvert que par la route par défaut.
Ajoute maintenant un second /24 avec une métrique.

```bash
sudo ip netns exec sb-r1 ip route add 10.2.0.0/24 via 10.0.13.2 metric 50
sudo ip netns exec sb-r1 ip route show 10.2.0.0/24
```

- `metric 50` : donne la priorité 50 à cette route ; la plus petite valeur gagne.
- `ip route show 10.2.0.0/24` : n'affiche que les routes de ce préfixe exact.

```console
10.2.0.0/24 via 10.0.12.2 dev to-r2 
10.2.0.0/24 via 10.0.13.2 dev to-gw metric 50 
```

`ip route get 10.2.0.53` répond toujours `via 10.0.12.2 dev to-r2` : la métrique 0 de la
première route bat 50. Retire les trois routes pour rendre le routeur dans son état.

```bash
sudo ip netns exec sb-r1 ip route del 10.2.0.0/24 via 10.0.13.2 metric 50
sudo ip netns exec sb-r1 ip route del 10.2.0.10/32
sudo ip netns exec sb-r1 ip route del 10.2.0.0/16
```

- `ip route del` : supprime la route décrite ; `via` et `metric` désignent laquelle des
  deux routes de même préfixe.

## Idée reçue

« La route par défaut est prioritaire, c'est elle qui décide. » Elle est la moins
prioritaire de toutes, parce que son préfixe a une longueur nulle. Elle ne sert que
quand aucune autre route ne correspond, ce qui explique qu'ajouter une route précise
vers un VPN ou un peering suffise à détourner un sous-réseau sans toucher au défaut.

## Relances probables

- **Et deux routes de même préfixe et même métrique ?** `ip route add` refuse la seconde
  avec « File exists ». Pour répartir le trafic sur les deux, on écrit une seule route à
  plusieurs relais, voir [[rte-ecmp]].
- **La source du paquet compte-t-elle ?** Pas dans la table `main`. Pour router selon la
  source ou une marque, on ajoute des règles qui choisissent la table, voir
  [[rte-routage-politique]].
- **Où est la route par défaut dans cet ordre ?** À la fin, comme le montre
  [[rte-passerelle]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-5.1 — RFC 4632 (CIDR), section 5.1 : l'acheminement sur Internet se fait par la correspondance la plus longue, et un préfixe plus spécifique l'emporte sur l'agrégat.
- #link https://www.rfc-editor.org/rfc/rfc1812.html#section-5.2.4.3 — RFC 1812, section 5.2.4.3 : les règles d'élagage du choix du prochain saut, dont la correspondance la plus longue.
- #link https://docs.kernel.org/networking/fib_trie.html — LC-trie implementation notes : la table IPv4 du noyau est un arbre de préfixes parcouru selon les bits de la destination.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/route-tables-priority.html — Amazon VPC, « Route priority » : une table de VPC choisit la route la plus spécifique, la correspondance du plus long préfixe.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `metric` (préférence de la route), `ip route show` et `ip route get`.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `ignore_routes_with_linkdown` : ignorer ou non, lors de la recherche, les routes dont le lien est tombé.
