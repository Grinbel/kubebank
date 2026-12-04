---
id: dep-mtr
titre: "Comment lis-tu un rapport mtr sans te tromper ?"
niveau: 3
tags: [depannage, mtr, icmp, perte]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste un contresens très répandu : voir 50 % de perte sur un saut intermédiaire et
accuser ce routeur. Il attend que tu saches qu'un routeur répond aux sondes avec une
priorité basse et une limite de débit, et que seule une perte qui persiste jusqu'à la
destination compte. La réponse qui inquiète ouvre un ticket chez l'opérateur sur la foi
d'une seule ligne rouge.

## Réponse en 30 secondes

mtr combine traceroute et ping. Il envoie en continu des sondes avec un TTL croissant ;
chaque routeur où le TTL tombe à zéro renvoie un message ICMP « Time Exceeded », et mtr en
tire la perte et la latence de chaque saut. La règle de lecture est simple : une perte qui
n'apparaît que sur un saut intermédiaire, avec zéro perte sur les sauts suivants et sur la
destination, n'est pas une perte de trafic. Le routeur limite simplement les messages ICMP
qu'il fabrique. Une vraie perte commence à un saut et se retrouve sur tous les sauts
suivants, jusqu'à la destination. C'est la ligne de la destination qui dit ce que vit le
trafic.

## Comprendre

Le laboratoire montre les deux cas côte à côte. Dans le premier, `sb-r2`, le deuxième saut,
est réglé pour ne répondre qu'à une sonde sur deux par Time Exceeded. Le rapport affiche
`52.0%` de perte sur `10.0.12.2`, puis `0.0%` sur `10.2.0.10`, la destination. Dans le
second, une perte réelle de 20 % est posée sur le lien entre `sb-r1` et `sb-r2`. Le
rapport affiche `10.0%` sur le deuxième saut et `24.0%` sur la destination.

```diagram
type: blocks
caption: À gauche la perte ne concerne que les réponses ICMP du routeur ; à droite elle touche tout ce qui traverse le lien.
nodes:
  - {id: r1a, label: "saut 1 : 10.1.0.1", sub: "0 %", at: [1, 1]}
  - {id: r2a, label: "saut 2 : 10.0.12.2", sub: "52 %, ICMP limité", at: [1, 2], style: accent}
  - {id: b1a, label: "destination", sub: "0 %", at: [1, 3]}
  - {id: r1b, label: "saut 1 : 10.1.0.1", sub: "0 %", at: [3, 1]}
  - {id: r2b, label: "saut 2 : 10.0.12.2", sub: "10 %", at: [3, 2]}
  - {id: b1b, label: "destination", sub: "24 %, vraie perte", at: [3, 3]}
groups:
  - {label: "fausse perte", from: [1, 1], to: [1, 3]}
  - {label: "vraie perte", from: [3, 1], to: [3, 3]}
edges:
  - r1a -> r2a
  - r2a -> b1a: le trafic passe
  - r1b -> r2b: lien qui perd
  - r2b -> b1b: persiste
```

Le mécanisme explique la différence. Une sonde destinée au deuxième saut meurt sur `sb-r2`,
qui doit fabriquer une réponse ICMP : c'est un travail du processeur du routeur, que les
équipements traitent avec une priorité basse et limitent volontairement. Le RFC 1812, qui
fixe les exigences des routeurs IP, demande qu'un routeur puisse limiter le débit de ses
messages d'erreur ICMP. Linux le fait par défaut avec `icmp_ratelimit`, 1000 ms dans le
labo, appliqué aux types listés dans `icmp_ratemask`, dont Time Exceeded. Les paquets qui
traversent le routeur sans s'y arrêter ne sont pas touchés : la destination ne perd rien.

Une perte réelle sur un lien touche au contraire toutes les sondes qui le traversent, celles
qui vont au saut 2 comme celles qui vont plus loin. Elle apparaît donc au saut où elle
commence et se propage jusqu'en bas du rapport. Les pourcentages diffèrent d'une ligne à
l'autre, 10 % puis 24 %, parce que chaque ligne compte ses propres sondes et que la perte
est tirée au hasard ; sur 50 sondes par ligne, cet écart n'a rien d'anormal.

Deux précautions complètent la lecture. La latence d'un saut intermédiaire souffre du même
biais : un routeur lent à fabriquer son ICMP affiche une latence élevée sans retarder le
trafic qui le traverse. Et le chemin du retour peut différer de l'aller, alors que mtr ne
montre que l'aller : une perte sur le retour apparaît sur tous les sauts sans désigner le
bon. Le fonctionnement du TTL et de traceroute est détaillé dans [[rte-ttl-traceroute]].

## Vérifie-le toi-même

Limite d'abord les Time Exceeded de `sb-r2` à une réponse sur deux, puis lance mtr. La ligne
`HOST` affiche le nom de ta machine.

```bash
sudo ip netns exec sb-r2 nft add table ip lim
sudo ip netns exec sb-r2 nft add chain ip lim out '{ type filter hook output priority 0; policy accept; }'
sudo ip netns exec sb-r2 nft add rule ip lim out icmp type time-exceeded numgen random mod 2 == 0 counter drop
sudo ip netns exec sb-a1 mtr -n -r -c 50 10.2.0.10
```

- `ip netns exec sb-r2` : agit dans le netns du routeur `sb-r2`.
- `hook output` : la chaîne voit les paquets que `sb-r2` fabrique lui-même.
- `icmp type time-exceeded` : ne vise que les messages Time Exceeded.
- `numgen random mod 2 == 0` : tire 0 ou 1 au hasard, donc une réponse sur deux environ.
- `counter drop` : compte puis jette.
- `-n` : n'affiche que des adresses, sans résolution de noms.
- `-r` : mode rapport, affiche le résultat à la fin.
- `-c 50` : cinquante cycles de sondes.

```console
Start: 2026-12-04T03:44:13+0100
HOST: sb-a1                       Loss%   Snt   Last   Avg  Best  Wrst StDev
  1.|-- 10.1.0.1                   0.0%    50    0.1   0.1   0.0   0.1   0.0
  2.|-- 10.0.12.2                 52.0%    50    0.1   0.1   0.1   0.1   0.0
  3.|-- 10.2.0.10                  0.0%    50    0.1   0.1   0.1   0.1   0.0
```

Retire la limitation, pose une vraie perte sur le lien, et compare.

```bash
sudo ip netns exec sb-r2 nft delete table ip lim
sudo ip netns exec sb-r1 tc qdisc add dev to-r2 root netem loss 20%
sudo ip netns exec sb-a1 mtr -n -r -c 50 10.2.0.10
sudo ip netns exec sb-r1 tc qdisc del dev to-r2 root
```

- `delete table ip lim` : supprime la table et sa règle.
- `tc qdisc add dev to-r2 root netem loss 20%` : jette 20 % des paquets qui sortent de
  `sb-r1` vers `sb-r2`.
- `tc qdisc del dev to-r2 root` : retire la perte.

```console
Start: 2026-12-04T03:56:49+0100
HOST: sb-a1                       Loss%   Snt   Last   Avg  Best  Wrst StDev
  1.|-- 10.1.0.1                   0.0%    50    0.1   0.1   0.0   0.2   0.0
  2.|-- 10.0.12.2                 10.0%    50    0.1   0.1   0.1   0.2   0.0
  3.|-- 10.2.0.10                 24.0%    50    0.1   0.1   0.1   0.2   0.0
```

Pour obtenir `HOST: sb-a1` dans le relevé, mtr a été lancé dans un espace de noms UTS dont
le nom de machine valait `sb-a1`. Le tirage de la perte est aléatoire : tes
pourcentages seront différents.

## Idée reçue

« Le saut 2 perd la moitié des paquets, c'est lui le coupable. » Si la destination ne perd
rien, aucun paquet de trafic n'a été perdu à ce saut. Seules les réponses que le routeur
fabrique lui-même manquent, parce qu'il les limite.

## Relances probables

- **mtr envoie-t-il de l'ICMP, de l'UDP ou du TCP ?** De l'ICMP Echo par défaut. `-u` passe
  en UDP et `-T` en SYN TCP, avec `-P` pour le port, utile quand un pare-feu ne laisse passer que
  le port du service.
- **Pourquoi lancer mtr dans les deux sens ?** Parce que le retour peut emprunter un autre
  chemin. Un rapport depuis chaque extrémité désigne le côté où la perte commence.
- **Que fais-tu d'un saut qui affiche `???` ?** Il ne répond pas du tout aux sondes, par
  politique. Tant que les sauts suivants répondent, le trafic le traverse.

## Sources

- #link https://github.com/traviscross/mtr/blob/master/man/mtr.8.in — mtr(8), dépôt officiel : options `-n`, `-r`, `-c`, `-u`, `-T`, `-P`.
- #link https://www.rfc-editor.org/rfc/rfc1812.html#section-4.3.2.8 — RFC 1812, section 4.3.2.8 « Rate Limiting » : un routeur devrait pouvoir limiter le débit de ses messages d'erreur ICMP, Time Exceeded compris.
- #link https://docs.kernel.org/networking/ip-sysctl.html#proc-sys-net-ipv4-variables — ip-sysctl, `icmp_ratelimit` et `icmp_ratemask` : écart minimal entre deux réponses ICMP vers une même cible, 1000 ms par défaut, pour les types du masque, dont Time Exceeded.
- #link https://www.rfc-editor.org/rfc/rfc792.html — RFC 792 : le message Time Exceeded envoyé quand le TTL tombe à zéro.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8) : l'expression `numgen random mod`, le crochet `output` et l'instruction `counter`.
