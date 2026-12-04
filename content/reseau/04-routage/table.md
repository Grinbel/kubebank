---
id: rte-table
titre: "Que lis-tu dans la sortie de `ip route` de ce routeur ?"
niveau: 1
tags: [routage, ip-route, table]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury te tend une table et regarde si tu la lis comme une liste de décisions. Il attend
que tu distingues une route connectée d'une route statique, que tu saches ce que veulent
dire `via`, `dev`, `src`, `scope` et `metric`, et que tu en déduises un chemin. Réciter
« c'est la table de routage » sans lire une seule ligne inquiète.

## Réponse en 30 secondes

Chaque ligne associe un préfixe de destination à une façon de l'atteindre. Les lignes
marquées `proto kernel scope link` sont les routes connectées : le noyau les crée quand
une adresse est posée sur une interface, et elles disent que ce réseau se joint
directement. Les lignes avec `via` sont des routes vers un réseau distant : elles
nomment le routeur suivant et l'interface de sortie. `src` est l'adresse source préférée
pour les paquets émis par la machine elle-même, `metric` départage deux routes de même
préfixe, et `default` couvre tout ce qui reste. Pour un paquet précis, je ne lis pas la
table à l'œil, je demande au noyau avec `ip route get`.

## Comprendre

Voici la table principale du routeur `sb-r1`, qui relie le LAN A, le lien vers `sb-r2`
et le lien vers la passerelle NAT `sb-gw`.

```console
default via 10.0.13.2 dev to-gw 
10.0.12.0/30 dev to-r2 proto kernel scope link src 10.0.12.1 
10.0.13.0/30 dev to-gw proto kernel scope link src 10.0.13.1 
10.1.0.0/24 dev lana proto kernel scope link src 10.1.0.1 
10.2.0.0/24 via 10.0.12.2 dev to-r2 
```

```diagram
type: blocks
caption: Les trois routes connectées de sb-r1 décrivent ses interfaces ; les routes avec « via » renvoient vers un voisin joignable par l'une d'elles.
nodes:
  - {id: lana, label: lana, sub: "10.1.0.0/24 connecté", at: [1, 1]}
  - {id: r1, label: sb-r1, sub: "table main", at: [2, 1], style: accent}
  - {id: r2, label: sb-r2, sub: "10.0.12.2", at: [3, 1]}
  - {id: lanb, label: LAN B, sub: "10.2.0.0/24", at: [4, 1], style: ext}
  - {id: gw, label: sb-gw, sub: "10.0.13.2", at: [2, 2]}
  - {id: inet, label: tout le reste, sub: "default", at: [3, 2], style: ext}
edges:
  - r1 -- lana: dev lana
  - r1 -> r2: to-r2
  - r2 -> lanb: via 10.0.12.2
  - r1 -> gw: to-gw
  - gw -> inet: via 10.0.13.2
```

Lis les trois lignes `proto kernel` d'abord. `proto` dit qui a installé la route :
`kernel` signifie que le noyau l'a déduite d'une adresse, ici 10.1.0.1/24 sur `lana`,
10.0.12.1/30 sur `to-r2` et 10.0.13.1/30 sur `to-gw`. `scope link` dit que la destination
est sur le lien même : pas de relais, le noyau cherche directement l'adresse MAC du
destinataire. `src` donne l'adresse que le routeur mettra comme source s'il émet
lui-même un paquet vers ce réseau, par exemple un message d'erreur ICMP.

Viennent ensuite les routes avec `via`. `10.2.0.0/24 via 10.0.12.2 dev to-r2` a été
ajoutée à la main ou par un script : pas de `proto`, donc `proto boot` par défaut, qu'`ip`
n'affiche pas. Elle dit : pour le LAN B, remets le paquet à 10.0.12.2, qui est `sb-r2`,
par l'interface `to-r2`. Le relais doit être couvert par une route connectée, ce qui est
le cas grâce à `10.0.12.0/30`. La ligne `default` envoie tout le reste à `sb-gw`. Une
route posée par un démon de routage porterait `proto bgp`, `proto ospf` ou `proto dhcp`,
ce qui dit d'où vient chaque ligne quand tu dépannes.

Aucune ligne n'affiche `metric`, parce que ces routes IPv4 ont la métrique 0, qu'`ip`
masque. La métrique ne sert qu'à départager deux routes de même préfixe ; elle ne pèse
rien face à un préfixe plus long, comme le montre [[rte-plus-long-prefixe]].

Cette table n'est pas la seule. `ip route` montre la table `main`, mais le noyau consulte
d'abord la table `local`, qui contient les adresses de la machine et les adresses de
diffusion. C'est elle qui fait qu'un paquet vers 10.0.12.1 est livré à `sb-r1` au lieu
d'être relayé. L'ordre de consultation des tables est fixé par les règles de [[rte-routage-politique]].

## Vérifie-le toi-même

Prédis d'abord ce que contient la table `local` de `sb-r1` : combien de lignes par
adresse posée ?

```bash
sudo ip netns exec sb-r1 ip route show table local
```

- `sudo ip netns exec sb-r1` : exécute dans le namespace du routeur `sb-r1`, en root.
- `ip route show table local` : affiche la table `local` au lieu de la table `main`.

```console
local 10.0.12.1 dev to-r2 proto kernel scope host src 10.0.12.1 
broadcast 10.0.12.3 dev to-r2 proto kernel scope link src 10.0.12.1 
local 10.0.13.1 dev to-gw proto kernel scope host src 10.0.13.1 
broadcast 10.0.13.3 dev to-gw proto kernel scope link src 10.0.13.1 
local 10.1.0.1 dev lana proto kernel scope host src 10.1.0.1 
broadcast 10.1.0.255 dev lana proto kernel scope link src 10.1.0.1 
local 127.0.0.0/8 dev lo proto kernel scope host src 127.0.0.1 
local 127.0.0.1 dev lo proto kernel scope host src 127.0.0.1 
broadcast 127.255.255.255 dev lo proto kernel scope link src 127.0.0.1 
```

Chaque adresse IPv4 produit deux lignes : une route `local` de portée `host`, qui livre à
la machine, et une route `broadcast` pour l'adresse de diffusion du sous-réseau. Pose
maintenant la question au noyau pour un hôte du LAN B.

```bash
sudo ip netns exec sb-r1 ip route get 10.2.0.10
```

- `ip route get 10.2.0.10` : affiche la décision complète du noyau pour cette
  destination, avec l'adresse source choisie, sans envoyer de paquet.

```console
10.2.0.10 via 10.0.12.2 dev to-r2 src 10.0.12.1 uid 0 
    cache 
```

La source choisie est 10.0.12.1, le `src` de la route connectée qui couvre le relais
10.0.12.2. `uid 0` rappelle que la question a été posée en root, qui peut compter dans
certaines règles de politique.

## Idée reçue

« La métrique, c'est le nombre de sauts, la route la plus courte gagne. » Sous Linux, la
métrique d'une route est un simple nombre de priorité, choisi par celui qui installe la
route. Elle ne départage que des routes de même préfixe, et elle n'est jamais comparée à
la longueur du préfixe, qui passe avant. Le nombre de sauts est la métrique de RIP, un
protocole de routage, pas celle de la table.

## Relances probables

- **Que veut dire `scope` exactement ?** La distance de la destination : `host` pour une
  adresse de la machine, `link` pour un réseau joint directement, `global` pour une route
  avec relais. Quand tu ne le précises pas, `ip` choisit `global` pour une route avec `via`
  et ne l'affiche pas.
- **Comment trouver le chemin d'un paquet sans lire toute la table ?** `ip route get`
  applique tout l'algorithme, règles de politique comprises ; c'est l'outil de base de
  [[rte-plus-long-prefixe]].
- **Pourquoi une route statique disparaît-elle au redémarrage ?** `ip route add` n'écrit
  que dans le noyau. La persistance vient de la configuration réseau du système, et une
  interface qui tombe emporte ses routes connectées et celles qui en dépendent.

## Sources

- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : sens de `via`, `dev`, `src`, `metric`, `scope` (host, link, global) et `proto` (kernel, boot, static), les tables `local` et `main`, et `ip route get`.
- #link https://man7.org/linux/man-pages/man8/ip-rule.8.html — ip-rule(8) : les tables `local`, `main` et `default` consultées dans cet ordre au démarrage.
