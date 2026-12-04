---
id: vpn-allowedips
titre: "Le tunnel WireGuard est monté mais rien ne passe : par où commences-tu ?"
niveau: 3
tags: [wireguard, allowedips, routage, depannage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste un diagnostic, pas une définition. Il attend que tu sépares les trois
endroits où un paquet peut mourir : la table de routage du système, les `AllowedIPs` de
l'expéditeur, les `AllowedIPs` du récepteur. La réponse qui inquiète est « je redémarre le
tunnel » ou « je régénère les clés ».

## Réponse en 30 secondes

Je suis le paquet dans l'ordre. D'abord la route : si le système n'envoie pas la
destination vers `wg0`, WireGuard ne voit jamais le paquet, et le routeur répond « Net
Unreachable ». Ensuite les `AllowedIPs` de l'expéditeur : si aucun pair ne couvre la
destination, WireGuard refuse d'envoyer, avec l'erreur « Required key not available »
en local ou un « Host Unreachable » renvoyé par le routeur. Enfin les `AllowedIPs` du
récepteur : s'ils ne couvrent pas la source du paquet, il est déchiffré puis jeté sans
bruit, et seul le compteur d'erreurs en réception de `wg0` augmente. La poignée de main
réussit dans les trois cas, donc « latest handshake » récent ne prouve rien.

## Comprendre

Deux routeurs de test relient leurs LAN par WireGuard : `ch09-r1` porte 10.9.1.0/24,
`ch09-r2` porte 10.9.2.0/24, et l'hôte 10.9.1.10 pingue 10.9.2.10. On casse le tunnel de
trois façons, une à la fois, et chaque panne laisse une trace différente. C'est cette trace
qui dit où chercher.

```diagram
type: blocks
caption: Trois contrôles successifs, trois symptômes. Le tunnel chiffré au milieu fonctionne dans les trois cas.
nodes:
  - {id: a, label: hôte 10.9.1.10, sub: "ping 10.9.2.10", at: [1, 1], style: ext}
  - {id: rt, label: "1. route vers wg0 ?", sub: "sinon : Net Unreachable", at: [2, 1]}
  - {id: out, label: "2. AllowedIPs r1 : dest. ?", sub: "sinon : Host Unreachable", at: [2, 2]}
  - {id: inn, label: "3. AllowedIPs r2 : src ?", sub: "sinon : jeté, RX errors +1", at: [3, 2], style: accent}
  - {id: b, label: hôte 10.9.2.10, sub: "LAN de r2", at: [3, 1], style: ext}
groups:
  - {label: ch09-r1, from: [2, 1], to: [2, 2]}
edges:
  - a -> rt
  - rt -> out
  - out => inn: UDP chiffré
  - inn -> b
```

La première panne est la route absente. `wg set` configure les pairs et leurs
`AllowedIPs`, mais n'ajoute aucune route au système. Sans `ip route add 10.9.2.0/24 dev
wg0`, `ch09-r1` ne sait pas où envoyer le paquet et renvoie `Destination Net
Unreachable`. C'est la panne classique d'un tunnel monté à la main, alors que `wg-quick`
aurait ajouté la route à partir des `AllowedIPs`.

La deuxième panne est la destination absente des `AllowedIPs` de l'expéditeur. La route
existe, le paquet entre dans `wg0`, et WireGuard cherche le pair qui possède 10.9.2.10. Il
n'en trouve aucun, donc il n'a aucune clé avec laquelle chiffrer. Un ping lancé sur
`ch09-r1` lui-même reçoit l'erreur `sendmsg: Required key not available`, le message de
l'erreur système ENOKEY. Un paquet routé depuis le LAN reçoit à la place un ICMP
`Destination Host Unreachable` émis par le routeur.

La troisième panne est la plus traîtresse, car rien ne l'annonce. `ch09-r1` chiffre et
envoie, `ch09-r2` reçoit et déchiffre. Puis `ch09-r2` vérifie la source intérieure,
10.9.1.10, contre les `AllowedIPs` du pair qui l'a envoyée. Si 10.9.1.0/24 n'y est pas, le
livre blanc impose de jeter le paquet, sans message en retour. Le ping expire sans erreur,
et seule la colonne `errors` des compteurs en réception de `wg0` augmente. Ce contrôle
existe pour qu'un pair ne puisse pas usurper les adresses d'un autre : une source n'est
acceptée que du pair auquel on enverrait la réponse.

Dans les trois cas, `wg show` affiche une poignée de main récente, parce qu'elle ne dépend
que des clés et de l'endpoint. La méthode est donc de lire, dans l'ordre, `ip route get`,
les `AllowedIPs` des deux côtés, puis les compteurs, et de ne regarder les clés qu'en
dernier.

## Vérifie-le toi-même

Ces pannes se créent dans des netns de test, jamais sur le labo partagé. Prédis le
symptôme de la panne numéro 3 avant de la créer : un message d'erreur, ou rien ? Retire
d'abord le LAN de `ch09-r1` des `AllowedIPs` de `ch09-r2`.

```bash
sudo ip netns exec ch09-r2 wg set wg0 peer "$(cat r1.pub)" allowed-ips 10.9.0.1/32
```

- `ip netns exec ch09-r2` : exécute dans le netns de test `ch09-r2`.
- `wg set wg0` : modifie la configuration de l'interface `wg0`.
- `peer "$(cat r1.pub)"` : désigne le pair par sa clé publique, lue dans le fichier `r1.pub`.
- `allowed-ips 10.9.0.1/32` : remplace la liste du pair par cette seule adresse.

Lis le compteur, lance trois pings depuis l'hôte, puis relis-le.

```bash
sudo ip netns exec ch09-r2 ip -s link show wg0
```

- `ip netns exec ch09-r2` : exécute dans le netns `ch09-r2`.
- `-s` : ajoute les statistiques de l'interface, octets, paquets et erreurs.

```bash
sudo ip netns exec ch09-a ping -c3 -W1 10.9.2.10
```

- `ip netns exec ch09-a` : exécute depuis l'hôte de test 10.9.1.10.
- `-c3` : envoie trois requêtes.
- `-W1` : attend une seconde au plus chaque réponse.

```console
    RX:  bytes packets errors dropped  missed   mcast           
          6616      24      2       0       0       0 
3 packets transmitted, 0 received, 100% packet loss, time 2057ms

    RX:  bytes packets errors dropped  missed   mcast           
          6616      24      5       0       0       0 
```

Aucun message d'erreur, et le compteur `errors` passe de 2 à 5 : les trois requêtes ont
été déchiffrées puis refusées. Recrée maintenant la panne numéro 2, côté expéditeur, et
pingue depuis le routeur lui-même.

```bash
sudo ip netns exec ch09-r1 ping -c1 -W1 10.9.2.10
```

- `ip netns exec ch09-r1` : exécute sur le routeur `ch09-r1`, dont `wg0` n'a plus de pair pour 10.9.2.0/24.
- `-c1` : une seule requête.
- `-W1` : une seconde d'attente au plus.

```console
PING 10.9.2.10 (10.9.2.10) 56(84) bytes of data.
From 10.9.0.1 icmp_seq=1 Destination Host Unreachable
ping: sendmsg: Required key not available
```

Le même ping lancé depuis l'hôte 10.9.1.10 affiche seulement `From 10.9.1.1 icmp_seq=1
Destination Host Unreachable`. Remets les deux listes complètes avant de passer à la suite.

## Idée reçue

« La poignée de main est récente, donc le tunnel marche. » La poignée de main prouve que
les clés et l'endpoint sont bons, rien de plus. Les trois pannes de cette question laissent
toutes un « latest handshake » de quelques secondes.

## Relances probables

**Pourquoi WireGuard n'envoie-t-il pas d'erreur au pair dont il jette le paquet ?** Le
protocole reste silencieux pour ne rien révéler et ne pas créer d'état en réponse à un
paquet suspect ; le diagnostic se fait donc sur les compteurs locaux.

**Que change `AllowedIPs = 0.0.0.0/0` sur un poste ?** Tout le trafic part vers ce pair ;
`wg-quick` ajoute alors des règles de routage pour que les paquets chiffrés vers l'endpoint
ne retournent pas dans le tunnel. Les principes sont dans [[vpn-wireguard]].

**Et si le ping passe mais pas le HTTPS ?** Ce n'est plus un problème d'`AllowedIPs` mais
de taille de paquet, voir [[vpn-mtu]].

## Sources

- #link https://www.wireguard.com/papers/wireguard.pdf — Livre blanc WireGuard, section 2 : un paquet déchiffré dont la source ne correspond pas au pair dans la table de cryptokey routing est jeté ; même liste pour choisir le pair en sortie et contrôler la source en entrée.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg.8 — wg(8) : `allowed-ips` remplace par défaut la liste du pair ; `+` et `-` la modifient.
- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg-quick.8 — wg-quick(8) : les routes sont déduites des `AllowedIPs` et ajoutées à la table du système, avec des règles ip-rule pour une route par défaut.
- #link https://man7.org/linux/man-pages/man3/errno.3.html — errno(3) : ENOKEY, « Required key not available ».
