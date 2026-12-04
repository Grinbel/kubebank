---
id: rte-rp-filter
titre: "Qu'est-ce que le filtrage de chemin inverse, et quand casse-t-il un routage asymétrique ?"
niveau: 3
tags: [routage, rp-filter, asymetrie, sysctl]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais ce filtre anti-usurpation et, surtout, sa conséquence en
dépannage : des paquets jetés en silence, sans ICMP ni règle de pare-feu visible. Il
attend les modes strict et lâche, et le piège du maximum entre `all` et l'interface.
Chercher la panne dans nftables pendant une heure alors que `rp_filter` jette est le
scénario qui inquiète.

## Réponse en 30 secondes

Le filtrage de chemin inverse, reverse path filtering, vérifie la source d'un paquet
entrant : le noyau se demande par quelle interface il répondrait à cette source. En mode
strict, la valeur 1, cette interface doit être celle d'arrivée, sinon le paquet est jeté.
En mode lâche, la valeur 2, il suffit que la source soit joignable par une interface
quelconque. Il sert à bloquer les adresses usurpées. Il casse le routage asymétrique en
mode strict, puisque l'aller et le retour passent par des interfaces différentes. Le
paquet disparaît sans message ; seul le compteur `IPReversePathFilter` de `nstat` le
montre. Le noyau applique le maximum des réglages `all` et de l'interface.

## Comprendre

Fabrique une asymétrie sur `sb-r2`. Les paquets de `sb-a1` arrivent par `to-r1`, le lien
vers `sb-r1`. Ajoute sur `sb-r2` une route qui envoie 10.1.0.0/24 par `lanb`, vers
10.2.0.53. Pour `sb-r2`, la réponse à 10.1.0.10 partirait donc par `lanb`, alors que la
requête est entrée par `to-r1`.

```diagram
type: blocks
caption: La requête entre par to-r1, mais la route vers sa source sort par lanb ; en mode strict, sb-r2 la jette sans prévenir.
nodes:
  - {id: a1, label: sb-a1, sub: "source 10.1.0.10", at: [1, 1], style: ext}
  - {id: r2, label: sb-r2, sub: "rp_filter = 1", at: [2, 1], style: accent}
  - {id: b1, label: sb-b1, sub: "10.2.0.10", at: [3, 1]}
  - {id: dns, label: "10.2.0.53", sub: "relais vers 10.1.0.0/24", at: [2, 2]}
edges:
  - a1 -> r2: entre par to-r1
  - r2 --> b1: jeté, jamais transmis
  - r2 -> dns: route retour par lanb
```

À chaque paquet entrant, le noyau fait une recherche de route inversée : il prend la
source comme destination, et l'interface d'arrivée comme interface de sortie attendue. En
mode strict, si la meilleure route vers la source ne sort pas par cette interface, le
paquet échoue. En mode lâche, il suffit qu'une route existe vers la source, par n'importe
quelle interface. En mode 0, aucun contrôle. Le paquet refusé est jeté sans ICMP, et le
compteur `TcpExtIPReversePathFilter` augmente, malgré son préfixe trompeur : il compte tous
les protocoles.

Le but est défini par la RFC 3704 : refuser à l'entrée les paquets dont la source est
usurpée, ce qui limite les attaques par réflexion. Le mode strict est le plus sûr sur un
lien d'accès où un seul réseau doit arriver. Le mode lâche protège contre les sources qui
ne sont routées nulle part, et tolère l'asymétrie.

Deux pièges expliquent la plupart des surprises. Le premier : la valeur appliquée sur une
interface est le maximum de `conf/all/rp_filter` et de `conf/<interface>/rp_filter`. Sur
le laboratoire, mettre seulement `all` à 1 ne change rien, parce que `to-r1` vaut 2 et
que 2 est plus grand : le mode lâche s'applique et le paquet passe. Pour imposer le mode
strict, aucune des deux valeurs ne doit valoir 2 ; une seule à 2 suffit pour le mode lâche. Le second : la valeur du noyau
par défaut est 0, mais beaucoup de distributions activent le filtre au démarrage, et un
namespace neuf hérite des réglages IPv4 de l'hôte. Le laboratoire naît ainsi avec la
valeur 2 copiée de la machine.

Le cas réel le plus fréquent est un serveur à deux interfaces, une publique et une
d'administration, ou un routeur avec deux liens vers deux opérateurs. Les paquets
arrivent sur l'interface que la table ne choisirait pas pour répondre, et disparaissent.
Le diagnostic tient en une commande : lire le compteur avant et après un essai.

## Vérifie-le toi-même

Crée l'asymétrie et passe `sb-r2` en mode strict, globalement et sur `to-r1`.

```bash
sudo ip netns exec sb-r2 ip route add 10.1.0.0/24 via 10.2.0.53
sudo ip netns exec sb-r2 sysctl -w net.ipv4.conf.all.rp_filter=1 net.ipv4.conf.to-r1.rp_filter=1
sudo ip netns exec sb-r2 nstat -n
```

- `sudo ip netns exec sb-r2` : exécute dans le namespace du routeur `sb-r2`, en root.
- `ip route add 10.1.0.0/24 via 10.2.0.53` : la route retour sort désormais par `lanb`.
- `sysctl -w … rp_filter=1` : mode strict, sur `all` et sur l'interface d'entrée.
- `nstat -n` : met à jour l'historique des compteurs sans rien afficher, pour que le
  prochain appel montre seulement les écarts.

Capture sur `sb-b1` dans un second terminal, puis pinge depuis `sb-a1`. Prédis ce que
verra la capture.

```bash
sudo ip netns exec sb-b1 tcpdump -n -i eth0 'icmp[icmptype]=8'
```

- `-n` : sans résolution de noms ; `-i eth0` : écoute sur `eth0`.
- `'icmp[icmptype]=8'` : ne garde que les requêtes d'écho, de type 8.

```bash
sudo ip netns exec sb-a1 ping -c2 -W1 10.2.0.10
sudo ip netns exec sb-r2 nstat TcpExtIPReversePathFilter
```

- `ping -c2 -W1` : deux requêtes, une seconde d'attente au plus pour chacune.
- `nstat TcpExtIPReversePathFilter` : affiche l'écart de ce compteur depuis `nstat -n`.

```console
0 packets captured
```

```console
#kernel
TcpExtIPReversePathFilter       2                  0.0
```

Aucune requête n'atteint `sb-b1`, et les deux pertes sont comptées. Repasse `to-r1` en
mode lâche en laissant `all` à 1, et relance le même ping.

```bash
sudo ip netns exec sb-r2 sysctl -w net.ipv4.conf.to-r1.rp_filter=2
```

- `net.ipv4.conf.to-r1.rp_filter=2` : mode lâche sur l'interface d'entrée seulement.

```console
03:40:15.171748 IP 10.1.0.10 > 10.2.0.10: ICMP echo request, id 8219, seq 1, length 64
03:40:16.227683 IP 10.1.0.10 > 10.2.0.10: ICMP echo request, id 8219, seq 2, length 64
```

Les requêtes passent : le maximum de 1 et 2 vaut 2. Le ping échoue encore, mais pour une
autre raison, les réponses suivant la route par `lanb`. Rétablis le routeur.

```bash
sudo ip netns exec sb-r2 sysctl -w net.ipv4.conf.all.rp_filter=2
sudo ip netns exec sb-r2 ip route del 10.1.0.0/24
```

- `rp_filter=2` : la valeur que le laboratoire avait au départ ; relis la tienne avant
  l'essai, elle vient de ta machine.
- `ip route del 10.1.0.0/24` : supprime la route asymétrique.

## Idée reçue

« Si un paquet est jeté, c'est le pare-feu, et `nft list ruleset` le montrera. » Le
filtrage de chemin inverse agit dans le routage, avant toute règle de la chaîne forward,
sans compteur de règle ni journal. Seul `nstat` le révèle, ce qui en fait un suspect à
vérifier tôt sur toute machine à plusieurs interfaces.

## Relances probables

- **Quel mode choisir sur un routeur à deux opérateurs ?** Le mode lâche, recommandé par
  la documentation du noyau en cas de routage asymétrique ; le strict reste adapté aux
  interfaces d'accès d'un seul réseau.
- **Comment une asymétrie apparaît-elle sans le vouloir ?** Par une route retour qui
  passe ailleurs, voir [[rte-retour]], ou par une table choisie selon la source, voir
  [[rte-routage-politique]].
- **Pourquoi aucun message d'erreur ne revient-il ?** La documentation du noyau dit
  seulement que les paquets en échec sont écartés. C'est cohérent avec le but du filtre :
  une source jugée usurpée n'est pas l'émetteur réel, et lui répondre viserait une
  victime. Les messages que le routage émet sont décrits dans
  [[rte-icmp-redirect-unreachable]].

## Sources

- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — IP Sysctl, `rp_filter` : 0 sans contrôle, 1 strict, 2 lâche selon la RFC 3704 ; mode lâche recommandé en routage asymétrique ; maximum de `conf/all` et de l'interface ; 0 par défaut, souvent activé par les distributions.
- #link https://www.rfc-editor.org/rfc/rfc3704.html#section-2.2 — RFC 3704, section 2.2 « Strict Reverse Path Forwarding » : le paquet est accepté seulement si l'interface d'arrivée est celle de la meilleure route vers sa source.
- #link https://www.rfc-editor.org/rfc/rfc3704.html#section-2.4 — RFC 3704, section 2.4 « Loose Reverse Path Forwarding » : il suffit qu'une route vers la source existe.
- #link https://docs.kernel.org/admin-guide/sysctl/net.html — Documentation for /proc/sys/net/, `devconf_inherit_init_net` : un namespace neuf hérite des réglages IPv4 de l'hôte.
- #link https://man7.org/linux/man-pages/man8/nstat.8.html — nstat(8) : option `-n`, qui met à jour l'historique sans affichage.
