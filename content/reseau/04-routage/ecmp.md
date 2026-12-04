---
id: rte-ecmp
titre: "Plusieurs chemins de même coût : comment Linux répartit-il le trafic ?"
niveau: 4
tags: [routage, ecmp, hachage, multipath]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais que la répartition se fait par flux et non par paquet, et que
tu connais la conséquence : un gros flux reste sur un seul lien. Il attend le réglage du
hachage, couche 3 ou couche 4, et le comportement quand un chemin disparaît. Parler de
« tourniquet paquet par paquet » est l'erreur qui inquiète, car elle désordonnerait TCP.

## Réponse en 30 secondes

ECMP, Equal-Cost Multi-Path, est une route qui porte plusieurs relais au lieu d'un.
Linux ne distribue pas les paquets à tour de rôle : il calcule un hachage sur des champs
de l'en-tête et l'utilise pour choisir le relais, donc tous les paquets d'un même flux
prennent le même chemin et arrivent dans l'ordre. Le paramètre
`fib_multipath_hash_policy` fixe ces champs : 0, le défaut, ne hache que les adresses
source et destination ; 1 ajoute le protocole et les ports, ce qui répartit mieux le
trafic entre deux mêmes machines. La limite est qu'un flux énorme ne dépasse jamais un
lien. Quand un relais tombe, les flux sont redistribués, et certains changent de chemin.

## Comprendre

Sur `sb-r1`, ajoute une route vers 10.8.0.0/24 avec deux relais, `sb-r2` par `to-r2` et
`sb-gw` par `to-gw`, de poids égal. La table montre une seule route, suivie de ses deux
`nexthop`.

```console
10.8.0.0/24 
	nexthop via 10.0.12.2 dev to-r2 weight 1 
	nexthop via 10.0.13.2 dev to-gw weight 1 
```

```diagram
type: blocks
caption: Le hachage des champs du paquet choisit le relais ; tous les paquets d'un même flux donnent le même résultat et suivent le même chemin.
nodes:
  - {id: f, label: paquet, sub: "src, dst, proto, ports", at: [1, 1], style: ext}
  - {id: h, label: "hachage", sub: "fib_multipath_hash_policy", at: [2, 1], style: accent}
  - {id: n1, label: "relais 10.0.12.2", sub: "to-r2, poids 1", at: [3, 1]}
  - {id: n2, label: "relais 10.0.13.2", sub: "to-gw, poids 1", at: [3, 2]}
edges:
  - f -> h
  - h -> n1: une moitié des flux
  - h -> n2: l'autre moitié
```

Pourquoi un hachage plutôt qu'un tourniquet ? Parce que les deux chemins n'ont jamais
exactement le même délai. Si les paquets d'une connexion TCP alternaient entre eux, ils
arriveraient dans le désordre, et TCP prendrait ce désordre pour des pertes : il
retransmettrait et réduirait son débit. En hachant des champs constants pour tout le flux,
le routeur garantit que la connexion suit un seul chemin, sans garder aucun état.

Le choix des champs a des effets visibles. Avec la politique 0, seules les adresses
comptent : deux machines qui échangent mille connexions les envoient toutes sur le même
lien. Sur le laboratoire, six ports source différents depuis 10.1.0.10 donnent six fois
`to-gw`, alors que changer seulement l'adresse source fait basculer certains paquets sur
`to-r2`. Avec la politique 1, le protocole et les ports entrent dans le calcul, et les
connexions d'une même paire de machines se répartissent : un des six ports essayés part
alors par `to-r2`. Sur six essais, la répartition reste inégale, ce qui rappelle que le
hachage équilibre des grands nombres de flux, pas chaque petit échantillon.

Deux limites comptent en production. Un flux unique, une sauvegarde de plusieurs
téraoctets par exemple, ne profite jamais de plus d'un lien. Et quand un relais disparaît,
le noyau recalcule la répartition sur les relais restants : par défaut, des flux qui
passaient par un chemin encore vivant peuvent aussi changer de relais. Sans conséquence
pour un routeur sans état, c'est grave devant des équipements avec état, comme des
pare-feu ou des répartiteurs qui ne connaissent que leurs propres connexions. Les groupes
de relais résilients d'`ip nexthop` limitent ce brassage en affectant les flux à des cases
fixes.

Dans un datacenter, ECMP est la base des réseaux en Clos, des étages de commutateurs
tous reliés à l'étage du dessus : chaque commutateur répartit sur tous ses liens
montants. BGP, configuré pour accepter plusieurs routes égales, fournit ces relais
multiples ; la RFC 7938 décrit cette conception.

## Vérifie-le toi-même

Crée la route multichemin sur `sb-r1`.

```bash
sudo ip netns exec sb-r1 ip route add 10.8.0.0/24 nexthop via 10.0.12.2 weight 1 nexthop via 10.0.13.2 weight 1
```

- `sudo ip netns exec sb-r1` : exécute dans le namespace du routeur `sb-r1`, en root.
- `nexthop via 10.0.12.2` : déclare un relais de la route ; on en répète autant que de chemins.
- `weight 1` : poids du relais ; un poids 2 recevrait deux fois plus de flux.

Simule des flux UDP qui ne diffèrent que par le port source, avec la politique par
défaut. Prédis : les six réponses seront-elles identiques ?

```bash
sudo ip netns exec sb-r1 ip route get 10.8.0.5 from 10.1.0.10 iif lana ipproto udp sport 1000 dport 53
```

- `ip route get 10.8.0.5` : la décision pour cette destination, sans rien envoyer.
- `from 10.1.0.10 iif lana` : simule un paquet de `sb-a1` arrivant par `lana`, donc à relayer.
- `ipproto udp` : protocole du paquet simulé.
- `sport 1000 dport 53` : ports source et destination du paquet simulé.

```console
10.8.0.5 from 10.1.0.10 via 10.0.13.2 dev to-gw 
    cache iif lana 
```

Le relais exact dépend d'une graine interne au noyau, tirée au hasard tant que
`fib_multipath_hash_seed` vaut 0, sa valeur par défaut sur les noyaux récents : sur ta
machine, le port 1000 peut sortir par `to-r2`, et les sources ou ports qui basculent ne
seront pas les mêmes. La forme, elle, ne change pas : avec la politique 0, les six ports
donnent tous la même ligne.

Les ports 1001 à 1005 donnent la même ligne, `via 10.0.13.2 dev to-gw`. Change plutôt la
source.

```bash
sudo ip netns exec sb-r1 ip route get 10.8.0.5 from 10.1.0.13 iif lana
```

- `from 10.1.0.13` : une autre adresse source, ce qui change le hachage de couche 3.

```console
10.8.0.5 from 10.1.0.13 via 10.0.12.2 dev to-r2 
    cache iif lana 
```

Passe maintenant au hachage de couche 4, puis relance les six ports.

```bash
sudo ip netns exec sb-r1 sysctl -w net.ipv4.fib_multipath_hash_policy=1
```

- `sysctl -w` : écrit un paramètre du noyau, ici dans le seul namespace du routeur.
- `net.ipv4.fib_multipath_hash_policy=1` : inclut le protocole et les ports dans le hachage.

```console
10.8.0.5 from 10.1.0.10 via 10.0.13.2 dev to-gw 
10.8.0.5 from 10.1.0.10 via 10.0.13.2 dev to-gw 
10.8.0.5 from 10.1.0.10 via 10.0.13.2 dev to-gw 
10.8.0.5 from 10.1.0.10 via 10.0.12.2 dev to-r2 
10.8.0.5 from 10.1.0.10 via 10.0.13.2 dev to-gw 
10.8.0.5 from 10.1.0.10 via 10.0.13.2 dev to-gw 
```

Les six lignes sont, dans l'ordre, celles des ports 1000 à 1005 ; la ligne `cache`
de chaque réponse est retirée. Le port 1003 part désormais par `to-r2`. Remets le routeur dans son état.

```bash
sudo ip netns exec sb-r1 sysctl -w net.ipv4.fib_multipath_hash_policy=0
sudo ip netns exec sb-r1 ip route del 10.8.0.0/24
```

- `fib_multipath_hash_policy=0` : retour au hachage de couche 3, la valeur par défaut.
- `ip route del 10.8.0.0/24` : supprime la route multichemin.

## Idée reçue

« Avec deux liens de 10 Gbit/s en ECMP, j'ai 20 Gbit/s pour mon transfert. » Tu as
20 Gbit/s pour l'ensemble des flux, si leurs hachages se répartissent bien. Un transfert
unique reste sur un lien et plafonne à 10 Gbit/s ; il faut plusieurs connexions en
parallèle pour utiliser les deux.

## Relances probables

- **Comment BGP fournit-il plusieurs relais égaux ?** Il considère deux routes comme
  égales pour ECMP quand elles coïncident jusqu'à l'étape du coût interne du processus de
  décision ; voir [[rte-bgp-attributs]] et [[rte-ospf-bgp]].
- **Et si l'on veut une répartition 2 contre 1 ?** On donne des poids différents aux
  relais, avec `weight`.
- **Comment éviter qu'une panne de lien brasse tous les flux ?** Avec des groupes de
  relais résilients, créés par `ip nexthop` avec le type `resilient`.

## Ce qui distingue une réponse senior

Un senior parle de polarisation : quand deux étages de routeurs hachent les mêmes champs
avec la même fonction, le second étage reçoit des flux déjà triés et n'en utilise qu'une
partie de ses liens. Il sait aussi que le trafic encapsulé, comme un tunnel entre deux
mêmes extrémités, présente un seul couple d'adresses extérieures et se répartit mal sans
la politique 2, qui hache l'en-tête intérieur quand il existe. Enfin, il évite d'ajouter ou de retirer un
relais à chaud devant des équipements avec état sans groupes résilients.

## Sources

- #link https://docs.kernel.org/networking/ip-sysctl.html#proc-sys-net-ipv4-variables — IP Sysctl, `fib_multipath_hash_policy` : 0 couche 3 par défaut, 1 couche 4, 2 couche 3 ou en-tête intérieur, 3 champs personnalisés. `fib_multipath_hash_seed` : graine aléatoire par défaut, répartition non stable d'une version du noyau à l'autre.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `nexthop`, `weight`, et `ip route get` avec `ipproto`, `sport` et `dport`.
- #link https://man7.org/linux/man-pages/man8/ip-nexthop.8.html — ip-nexthop(8) : groupes de relais de type `resilient`, qui résistent à l'ajout et au retrait de relais.
- #link https://www.rfc-editor.org/rfc/rfc2992.html — RFC 2992, « Analysis of an Equal-Cost Multi-Path Algorithm » : répartition par hachage des flux et perturbation quand un chemin s'ajoute ou disparaît.
- #link https://www.rfc-editor.org/rfc/rfc7938.html#section-6.1 — RFC 7938, section 6.1 « Basic ECMP » : ECMP comme mécanisme de partage de charge d'un réseau en Clos, et la polarisation des flux quand l'entropie manque.
