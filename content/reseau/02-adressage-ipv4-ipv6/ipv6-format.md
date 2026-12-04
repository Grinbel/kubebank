---
id: adr-ipv6-format
titre: "Comment lis-tu une adresse IPv6 : abréviation, préfixe et portée ?"
niveau: 3
tags: [ipv6, link-local, ula, rfc5952]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu lis une adresse IPv6 sans hésiter : où commence l'identifiant
d'interface, ce que veut dire `::`, à quelle famille appartient le préfixe. Il attend aussi
qu'une interface porte toujours plusieurs adresses, dont une link-local. Celui qui dit
qu'IPv6 « c'est IPv4 en plus long » n'a pas vu ce qui change.

## Réponse en 30 secondes

Une adresse IPv6 fait 128 bits, écrits en huit groupes de quatre chiffres hexadécimaux. On
supprime les zéros de tête de chaque groupe, et une seule suite de groupes nuls, la plus
longue, se remplace par `::`. Sur un lien, le préfixe fait presque toujours /64 : les
64 premiers bits désignent le réseau, les 64 derniers l'interface. Le préfixe dit la
portée. fe80::/10 est le link-local, présent sur toute interface active et jamais routé.
fc00::/7, en pratique fd00::/8, est l'adresse unique locale, l'équivalent du privé. 2000::/3
est l'unicast global. ff00::/8 est le multicast, qui remplace la diffusion.

## Comprendre

Active une paire veth entre deux namespaces vides, sans rien configurer. Au bout d'une
seconde, chaque bout porte déjà une adresse IPv6, par exemple fe80::d4f8:86ff:fe53:cb12/64,
avec la mention `scope link`. Aucune adresse IPv4 n'est apparue. En IPv6, toute interface
active se donne elle-même une adresse link-local, parce que les protocoles du lien, la
découverte des voisins et des routeurs, en ont besoin avant toute configuration.

L'adresse se lit en deux moitiés de 64 bits. La première, fe80:0000:0000:0000, est le
préfixe link-local. La seconde, d4f8:86ff:fe53:cb12, est l'identifiant d'interface. Sous
Linux, il est dérivé par défaut de l'adresse MAC, d6:f8:86:53:cb:12, selon le format EUI-64
modifié : on insère ff:fe au milieu des six octets, et on inverse le septième bit du
premier octet, le bit universel ou local. d6 devient d4. Cette dérivation rend l'adresse
traçable d'un réseau à l'autre, c'est pourquoi la RFC 8064 recommande désormais des
identifiants stables mais opaques, et que les postes de travail utilisent des adresses
temporaires.

```diagram
type: blocks
caption: Une adresse link-local et sa construction. Le préfixe fixe la portée, l'identifiant d'interface vient ici de la MAC par EUI-64.
nodes:
  - {id: full, label: "fe80::d4f8:86ff:fe53:cb12/64", sub: "128 bits = préfixe /64 + identifiant 64 bits", at: [1, 1], w: 4, style: muted}
  - {id: pfx, label: "fe80:0000:0000:0000", sub: "préfixe link-local fe80::/10", at: [1, 2], w: 2, style: accent}
  - {id: iid, label: "d4f8:86ff:fe53:cb12", sub: "identifiant d'interface", at: [3, 2], w: 2}
  - {id: mac, label: "MAC d6:f8:86:53:cb:12", sub: "d6 -> d4, ff:fe inséré", at: [3, 3], w: 2, style: ext}
edges:
  - mac -> iid: EUI-64 modifié
```

L'écriture courte suit des règles précises, fixées par la RFC 5952 pour qu'une même adresse
ne s'écrive que d'une façon. Les zéros de tête disparaissent, `0db8` devient `db8`. `::`
remplace la plus longue suite de groupes nuls, une seule fois, sinon on ne saurait plus
combien de groupes il cache. À longueur égale, on raccourcit la première suite. On ne
l'utilise pas pour un groupe nul isolé. Les lettres s'écrivent en minuscules. Respecter
cette forme évite qu'une règle de pare-feu ou un `grep` dans un journal rate une adresse
écrite autrement.

Une interface IPv6 porte plusieurs adresses à la fois, et c'est normal. Ajoute
2001:db8:0:1::a/64 : l'interface garde son fe80:: et gagne une adresse de portée globale.
Le noyau crée une route connectée pour chacun des deux préfixes, 2001:db8:0:1::/64 et
fe80::/64. Comme chaque interface a la sienne, une adresse link-local ne désigne une
machine que sur un lien donné. On précise ce lien par une zone, `%eth0`, que `ping` affiche
dans ses réponses.

Les grands préfixes se retiennent par leur rôle. 2000::/3 couvre l'unicast global alloué
aujourd'hui. fc00::/7 est réservé aux adresses uniques locales, ULA, dont seule la moitié
fd00::/8 est définie : on y tire 40 bits au hasard pour obtenir un /48 propre, ce qui rend
improbable une collision lors d'une fusion. ff00::/8 est le multicast, qui fait le travail
de la diffusion IPv4. 2001:db8::/32 est réservé à la documentation.

## Vérifie-le toi-même

Crée deux namespaces reliés par une paire veth et active-la, sans poser d'adresse.

```bash
sudo ip netns add adr-v6a
sudo ip netns add adr-v6b
sudo ip link add eth0 netns adr-v6a type veth peer name eth0 netns adr-v6b
sudo ip -n adr-v6a link set eth0 up
sudo ip -n adr-v6b link set eth0 up
```

- `ip netns add` : crée un namespace réseau vide.
- `type veth peer name eth0` : crée une paire veth, un câble virtuel dont les deux bouts
  s'appellent ici `eth0`.
- `netns adr-v6a` : place le bout dans ce namespace dès sa création.
- `-n adr-v6a` : exécute la commande `ip` dans ce namespace.

Prédis l'identifiant d'interface à partir de la MAC, puis compare.

```bash
sudo ip -n adr-v6a link show eth0
sudo ip -n adr-v6a -6 addr show dev eth0
sudo ip -n adr-v6b -6 addr show dev eth0
```

- `link show eth0` : affiche l'interface et son adresse MAC.
- `-6` : n'affiche que les adresses IPv6.

```console
6: eth0@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP mode DEFAULT group default qlen 1000
    link/ether d6:f8:86:53:cb:12 brd ff:ff:ff:ff:ff:ff link-netns adr-v6b
6: eth0@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-v6b
    inet6 fe80::d4f8:86ff:fe53:cb12/64 scope link 
       valid_lft forever preferred_lft forever
6: eth0@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-v6a
    inet6 fe80::5421:bdff:fe65:8d21/64 scope link 
       valid_lft forever preferred_lft forever
```

La MAC est tirée au hasard à la création de la veth, donc tes valeurs différeront. Joins
le voisin par son adresse link-local, en nommant le lien.

```bash
sudo ip netns exec adr-v6a ping -c1 fe80::5421:bdff:fe65:8d21%eth0
```

- `ip netns exec adr-v6a` : lance `ping` dans ce namespace.
- `-c1` : un seul paquet.
- `%eth0` : la zone, qui indique sur quelle interface chercher l'adresse link-local.

```console
PING fe80::5421:bdff:fe65:8d21%eth0 (fe80::5421:bdff:fe65:8d21%eth0) 56 data bytes
64 bytes from fe80::5421:bdff:fe65:8d21%eth0: icmp_seq=1 ttl=64 time=0.026 ms

--- fe80::5421:bdff:fe65:8d21%eth0 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
rtt min/avg/max/mdev = 0.026/0.026/0.026/0.000 ms
```

Ajoute maintenant une adresse globale de documentation de chaque côté, puis lis les
adresses et les routes.

```bash
sudo ip -n adr-v6a addr add 2001:db8:0:1::a/64 dev eth0
sudo ip -n adr-v6b addr add 2001:db8:0:1::b/64 dev eth0
sudo ip -n adr-v6a -6 addr show dev eth0
sudo ip -n adr-v6a -6 route
```

- `addr add 2001:db8:0:1::a/64 dev eth0` : pose l'adresse et son préfixe /64.
- `-6 route` : affiche la table de routage IPv6.

```console
6: eth0@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-v6b
    inet6 2001:db8:0:1::a/64 scope global 
       valid_lft forever preferred_lft forever
    inet6 fe80::d4f8:86ff:fe53:cb12/64 scope link 
       valid_lft forever preferred_lft forever
2001:db8:0:1::/64 dev eth0 proto kernel metric 256 pref medium
fe80::/64 dev eth0 proto kernel metric 256 pref medium
```

Deux adresses, deux portées, deux routes connectées. Termine par les règles d'écriture, et
prédis la forme courte de chaque adresse avant de lancer.

```bash
python3 -c "
import ipaddress as i
for s in ('2001:0db8:0000:0001:0000:0000:0000:000a', '2001:db8:0:0:1:0:0:1', '2001:db8:0:1:0:0:0:1', 'FE80::D4F8:86FF:FE53:CB12'):
    a = i.ip_address(s); print(f'{s:42} -> {a.compressed:28} {a.exploded}')"
```

- `python3 -c` : exécute le programme passé entre guillemets.
- `compressed` : la forme courte de l'adresse ; `exploded` : les huit groupes complets.

```console
2001:0db8:0000:0001:0000:0000:0000:000a    -> 2001:db8:0:1::a              2001:0db8:0000:0001:0000:0000:0000:000a
2001:db8:0:0:1:0:0:1                       -> 2001:db8::1:0:0:1            2001:0db8:0000:0000:0001:0000:0000:0001
2001:db8:0:1:0:0:0:1                       -> 2001:db8:0:1::1              2001:0db8:0000:0001:0000:0000:0000:0001
FE80::D4F8:86FF:FE53:CB12                  -> fe80::d4f8:86ff:fe53:cb12    fe80:0000:0000:0000:d4f8:86ff:fe53:cb12
```

La deuxième ligne montre la règle d'égalité : deux suites de deux groupes nuls, et c'est la
première qui devient `::`. Nettoie.

```bash
sudo ip netns del adr-v6a
sudo ip netns del adr-v6b
```

- `ip netns del` : supprime le namespace et ses interfaces.

## Idée reçue

« fd00::/8 est le site-local d'IPv6, l'équivalent exact de 10.0.0.0/8. » Le site-local,
fec0::/10, a été abandonné. Les ULA de fd00::/8 l'ont remplacé avec une différence
décisive : chaque organisation tire un identifiant de 40 bits au hasard. Deux réseaux ULA
qui fusionnent ont donc très peu de chances de se recouvrir, alors que deux réseaux en
10.0.0.0/8 se recouvrent presque toujours.

## Relances probables

- **Pourquoi /64 et pas plus petit sur un lien ?** Parce que l'autoconfiguration sans état
  construit l'identifiant d'interface sur 64 bits. Un préfixe plus long casse SLAAC, décrit
  dans [[adr-ipv6-autoconfig]].
- **Où est la diffusion en IPv6 ?** Elle n'existe plus. Le multicast la remplace, par
  exemple ff02::1 pour tous les nœuds du lien, et la découverte des voisins utilise une
  adresse multicast sollicitée par adresse cible.
- **Comment une application écoute-t-elle en IPv4 et en IPv6 à la fois ?** Souvent par une
  seule socket IPv6 qui accepte aussi l'IPv4, un comportement réglable traité dans
  [[adr-double-pile]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4291.html#section-2.5.6 — RFC 4291, section 2.5.6 « Link-Local IPv6 Unicast Addresses » : le préfixe fe80::/10, qu'un routeur ne doit jamais relayer.
- #link https://www.rfc-editor.org/rfc/rfc4291.html — RFC 4291, annexe A « Creating Modified EUI-64 Format Interface Identifiers » : l'insertion de ff:fe et l'inversion du bit universel ou local.
- #link https://www.rfc-editor.org/rfc/rfc5952.html#section-4 — RFC 5952, section 4 : zéros de tête supprimés, `::` sur la plus longue suite, la première en cas d'égalité, jamais pour un groupe seul, minuscules.
- #link https://www.rfc-editor.org/rfc/rfc4193.html#section-3.1 — RFC 4193, section 3.1 « Format » : fc00::/7, le bit L à 1 pour les préfixes attribués localement et l'identifiant global de 40 bits tiré au hasard.
- #link https://www.iana.org/assignments/ipv6-address-space — IANA, Internet Protocol Version 6 Address Space : 2000::/3 Global Unicast, fc00::/7 Unique Local, fe80::/10 Link-Scoped, ff00::/8 Multicast.
- #link https://www.rfc-editor.org/rfc/rfc8064.html — RFC 8064, « Recommendation on Stable IPv6 Interface Identifiers » : la recommandation de ne plus dériver l'identifiant d'interface de l'adresse MAC.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, entrée `addr_gen_mode` : la valeur 0, par défaut, génère l'adresse à partir de l'EUI-64.
- #link https://www.rfc-editor.org/rfc/rfc3849.html — RFC 3849, « IPv6 Address Prefix Reserved for Documentation » : 2001:db8::/32 réservé aux exemples.
