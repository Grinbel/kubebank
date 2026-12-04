---
id: rte-routage-politique
titre: "Comment routes-tu selon la source du paquet, avec `ip rule` et plusieurs tables ?"
niveau: 3
tags: [routage, ip-rule, politique, fwmark]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'une table de routage ne regarde que la destination, et
qu'il existe sous Linux une étape avant elle qui choisit la table. Il attend les trois
tables par défaut, l'ordre des règles et un cas d'usage réel, comme un serveur à deux
interfaces ou une sortie VPN pour une partie du trafic. Ne connaître que `ip route`
plafonne la réponse.

## Réponse en 30 secondes

Linux sélectionne une route en deux temps. D'abord, la base des règles de politique,
qu'on lit avec `ip rule`, est parcourue par priorité croissante ; chaque règle teste le
paquet, par sa source, son interface d'entrée ou une marque posée par le pare-feu, et
désigne une table. Ensuite, dans cette table, le plus long préfixe s'applique. Par
défaut, trois règles existent : la table `local` à la priorité 0, puis `main` à 32766,
puis `default` à 32767. Ajouter une règle « depuis 10.1.0.11, consulte la table 100 »
fait sortir ce client par un autre chemin que les autres, sans toucher à la table
principale. C'est la base des serveurs à deux opérateurs et des VPN partiels.

## Comprendre

Sur `sb-r1`, tout le trafic vers « Internet » sort par `sb-gw`, selon la route par défaut
de la table `main`. Imagine que le client `sb-a2`, 10.1.0.11, doive sortir par `sb-r2`,
par exemple parce que `sb-r2` mène à un second opérateur. La table `main` ne peut pas
l'exprimer : elle ne connaît que la destination, identique pour les deux clients. Il faut
donc choisir la table selon la source.

```diagram
type: blocks
caption: Les règles sont lues par priorité croissante ; la première qui correspond désigne la table où le plus long préfixe s'applique.
nodes:
  - {id: pkt, label: paquet entrant, sub: "src, iif, fwmark", at: [1, 1], style: ext}
  - {id: r0, label: "0 : local", sub: "toujours", at: [2, 1]}
  - {id: r1000, label: "1000 : from 10.1.0.11", sub: "lookup 100", at: [2, 2], style: accent}
  - {id: r32766, label: "32766 : main", sub: "toujours", at: [2, 3]}
  - {id: t100, label: table 100, sub: "default via 10.0.12.2", at: [3, 2]}
  - {id: tmain, label: table main, sub: "default via 10.0.13.2", at: [3, 3]}
edges:
  - pkt -> r0
  - r0 -> r1000: pas d'adresse locale
  - r1000 -> t100: source 10.1.0.11
  - r1000 -> r32766: autre source
  - r32766 -> tmain
```

Une règle a trois parties : une priorité, un sélecteur et une action. Le sélecteur peut
tester l'adresse source `from`, la destination `to`, l'interface d'entrée `iif`, la
marque `fwmark` posée par nftables ou iptables, et d'autres champs. L'action la plus
courante est `lookup`, qui désigne une table ; d'autres actions rejettent ou jettent le
paquet. Le noyau lit les règles dans l'ordre des priorités. Si la table désignée ne
contient aucune route qui correspond, il passe à la règle suivante, ce qui permet une
table partielle qui ne contient que des exceptions.

La règle de priorité 0 vers la table `local` passe avant tout : c'est elle qui livre à
la machine les paquets adressés à ses propres adresses. La table `main` est celle que
montre `ip route`. La table `default` est vide sur la plupart des systèmes et sert de
dernier recours.

Le cas d'usage le plus fréquent est le serveur à deux interfaces. Une requête arrive par
l'interface B, mais la route par défaut de `main` part par l'interface A : la réponse sort
par A, avec une source de B, et l'opérateur de A la jette, ou le filtrage de chemin
inverse la refuse en face. La correction est une table par interface et une règle
`from <adresse de B> lookup tableB`. Le second cas est la marque : nftables marque un
type de trafic, par exemple un port, et une règle `fwmark` l'envoie vers une table dont
la route par défaut passe par un tunnel. WireGuard utilise ce mécanisme dans `wg-quick`
pour faire passer tout le trafic dans le tunnel, sauf ses propres paquets chiffrés.

Les règles se combinent avec le reste du routage sans le remplacer. Dans la table
choisie, le plus long préfixe et la métrique s'appliquent exactement comme dans `main`,
et `ip route get` reste l'outil de vérification, à condition de lui donner la source,
l'interface d'entrée ou la marque.

## Vérifie-le toi-même

Lis d'abord les règles de `sb-r1`, puis crée la table 100 et deux règles.

```bash
sudo ip netns exec sb-r1 ip rule
```

- `sudo ip netns exec sb-r1` : exécute dans le namespace du routeur `sb-r1`, en root.
- `ip rule` : affiche la base des règles de politique, dans l'ordre des priorités.

```console
0:	from all lookup local
32766:	from all lookup main
32767:	from all lookup default
```

```bash
sudo ip netns exec sb-r1 ip route add default via 10.0.12.2 table 100
sudo ip netns exec sb-r1 ip rule add from 10.1.0.11 lookup 100 priority 1000
sudo ip netns exec sb-r1 ip rule add fwmark 0x1 lookup 100 priority 1001
```

- `table 100` : écrit la route dans la table numéro 100 au lieu de `main`.
- `from 10.1.0.11` : la règle s'applique aux paquets de cette source.
- `fwmark 0x1` : la règle s'applique aux paquets portant la marque 1.
- `lookup 100` : action, consulter la table 100.
- `priority 1000` : place la règle entre `local` et `main`.

Prédis la sortie choisie pour un paquet venant de `sb-a1`, puis de `sb-a2`.

```bash
sudo ip netns exec sb-r1 ip route get 203.0.113.10 from 10.1.0.10 iif lana
sudo ip netns exec sb-r1 ip route get 203.0.113.10 from 10.1.0.11 iif lana
```

- `from 10.1.0.10` : simule un paquet de cette source.
- `iif lana` : simule son arrivée par l'interface `lana`, comme un paquet à relayer.

```console
203.0.113.10 from 10.1.0.10 via 10.0.13.2 dev to-gw 
    cache iif lana 
203.0.113.10 from 10.1.0.11 via 10.0.12.2 dev to-r2 table 100 
    cache iif lana 
```

Le même destinataire, deux sorties : `table 100` apparaît dans la réponse quand la règle a
joué. La marque produit le même effet.

```bash
sudo ip netns exec sb-r1 ip route get 203.0.113.10 mark 0x1
```

- `mark 0x1` : simule un paquet marqué 1 par le pare-feu.

```console
203.0.113.10 via 10.0.12.2 dev to-r2 table 100 src 10.0.12.1 mark 1 uid 0 
    cache 
```

Retire les règles et vide la table.

```bash
sudo ip netns exec sb-r1 ip rule del priority 1000
sudo ip netns exec sb-r1 ip rule del priority 1001
sudo ip netns exec sb-r1 ip route flush table 100
```

- `ip rule del priority 1000` : supprime la règle de cette priorité.
- `ip route flush table 100` : supprime toutes les routes de la table 100.

## Idée reçue

« Pour faire sortir un serveur par la bonne interface, il suffit d'ajouter une seconde
route par défaut. » Deux routes par défaut dans `main` sont départagées par la métrique,
jamais par la source : tout le trafic sort par la même. Seule une règle de politique peut
faire dépendre la sortie de l'adresse source.

## Relances probables

- **Pourquoi `ip route` ne montre-t-il pas la table 100 ?** Il n'affiche que `main` ;
  `ip route show table 100` ou `table all` affiche les autres.
- **Quel rapport avec le filtrage de chemin inverse ?** Le contrôle utilise aussi les
  règles, et une asymétrie mal réglée le fait échouer ; voir [[rte-rp-filter]].
- **Et pour répartir sur deux sorties sans choisir par source ?** On utilise une route à
  plusieurs relais, voir [[rte-ecmp]].

## Sources

- #link https://man7.org/linux/man-pages/man8/ip-rule.8.html — ip-rule(8) : la base des règles de politique, les sélecteurs `from`, `iif`, `fwmark`, l'action `lookup`, les trois règles par défaut (0 local, 32766 main, 32767 default) et le passage à la règle suivante quand la table ne donne pas de route.
- #link https://man7.org/linux/man-pages/man8/ip-route.8.html — ip-route(8) : `table`, `ip route get` avec `from`, `iif` et `mark`, et `ip route flush`.
- #link https://www.wireguard.com/netns/ — WireGuard, « Routing & Network Namespace Integration » : l'usage de fwmark et de règles de politique pour faire passer tout le trafic dans le tunnel.
