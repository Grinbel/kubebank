---
id: adr-ipv6-autoconfig
titre: "Comment un hôte IPv6 obtient-il son adresse sans DHCP ?"
niveau: 3
tags: [ipv6, slaac, ndp, dad]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend l'enchaînement complet : adresse link-local, vérification d'unicité, demande
au routeur, annonce du préfixe, construction de l'adresse globale. Il relance sur les
drapeaux qui orientent vers DHCPv6 et sur les adresses temporaires. Répondre « par DHCPv6 »
ou « le routeur lui donne une adresse » montre qu'on n'a jamais regardé le mécanisme.

## Réponse en 30 secondes

L'hôte se donne d'abord une adresse link-local en fe80:: et vérifie par la détection
d'adresse dupliquée, DAD, que personne d'autre ne l'utilise. Il envoie ensuite une
sollicitation de routeur à ff02::2. Le routeur répond par une annonce, RA, qui contient le
préfixe du lien, par exemple 2001:db8:1::/64, avec le drapeau « autonome ». L'hôte colle son
identifiant d'interface derrière ce préfixe, refait une DAD et obtient son adresse globale.
La route par défaut vient de la même annonce. C'est SLAAC, l'autoconfiguration sans état :
le routeur ne garde aucune trace de qui a pris quelle adresse.

## Comprendre

Le labo de cette question relie un hôte `adr-v6h` à un routeur `adr-v6r` qui annonce
2001:db8:1::/64, grâce à dnsmasq lancé en mode annonces seules. La capture faite au moment
où l'hôte active son interface montre tout le protocole en quatre paquets, et les adresses de
l'hôte changent d'état sous tes yeux.

Ces messages appartiennent à NDP, Neighbor Discovery Protocol, le protocole de découverte
des voisins d'IPv6. Il remplace ARP et une partie de DHCP, et voyage dans des messages
ICMPv6 envoyés avec une limite de sauts de 255, ce qui prouve au récepteur qu'ils viennent
du lien même.

```diagram
type: sequence
caption: L'autoconfiguration sans état vue sur le lien, telle que capturée dans le labo. Deux DAD encadrent l'échange avec le routeur.
actors: [adr-v6h, groupe sollicité, tous les routeurs, adr-v6r]
steps:
  - note adr-v6h: fe80::600f:… en état tentative
  - "adr-v6h -> groupe sollicité: NS vers ff02::1:ffd1:9ec1, DAD fe80::"
  - "adr-v6h -> tous les routeurs: RS vers ff02::2"
  - "adr-v6r => adr-v6h: RA : 2001:db8:1::/64, onlink, auto"
  - note adr-v6h: construit 2001:db8:1:0:600f:…
  - "adr-v6h -> groupe sollicité: NS, DAD de 2001:db8:1:0:600f:…"
  - == pas de réponse : l'adresse est à lui ==
```

Première étape, l'adresse link-local. Dès que l'interface est active, le noyau construit
fe80::600f:3aff:fed1:9ec1 et la marque `tentative`, ce qui veut dire qu'il ne l'utilise pas
encore. Il envoie une sollicitation de voisin, NS, avec l'adresse source `::`, puisqu'il
n'a encore aucune adresse valide. La destination n'est pas tout le lien mais l'adresse
multicast sollicitée, ff02::1:ff suivi des 24 derniers bits de l'adresse testée : seules
les machines dont l'adresse finit pareil écoutent ce groupe. Sans réponse, l'adresse
devient valide. Sous Linux, une seule sonde suffit par défaut, réglée par `dad_transmits`.

Deuxième étape, le routeur. L'hôte envoie une sollicitation de routeur, RS, à ff02::2, le
groupe de tous les routeurs du lien. Le routeur répond par une annonce, RA, qui contient
une option d'information de préfixe. Elle porte le préfixe, deux drapeaux et deux durées.
Le drapeau `onlink` dit que le préfixe est sur le lien, donc que le noyau crée la route
connectée. Le drapeau `auto` autorise l'hôte à s'y fabriquer une adresse. L'en-tête de
l'annonce porte aussi la durée de vie du routeur, 1 800 secondes ici, qui crée la route par
défaut vers son adresse link-local.

Troisième étape, l'adresse globale. L'hôte concatène le préfixe /64 et son identifiant
d'interface de 64 bits, puis refait une DAD sur la nouvelle adresse. Le préfixe doit donc
faire exactement 64 bits pour que SLAAC fonctionne sur Ethernet.

Deux drapeaux de l'en-tête de l'annonce, M et O, ici à zéro, orientent vers DHCPv6. M dit que
des adresses sont aussi disponibles par DHCPv6, O que d'autres informations le sont, comme
les serveurs DNS. Même dans ce cas, la passerelle vient toujours de l'annonce : parmi les
options définies par la RFC 9915, qui décrit DHCPv6 depuis 2026, aucune ne donne de
routeur.

Enfin, une adresse construite sur la MAC suit la machine partout. Les extensions de
confidentialité de la RFC 8981 ajoutent des adresses temporaires, aléatoires, qui
expirent et se renouvellent, et que l'hôte préfère pour ses connexions sortantes.

## Vérifie-le toi-même

Monte un commutateur, un routeur et un hôte, puis lance dnsmasq en mode annonces seules sur
le routeur. L'hôte reste éteint.

```bash
sudo bash -c '
for n in sw r h; do ip netns add adr-v6$n; done
ip -n adr-v6sw link add br0 type bridge
ip -n adr-v6sw link set br0 up
for n in r h; do
  ip link add eth0 netns adr-v6$n type veth peer name p-$n netns adr-v6sw
  ip -n adr-v6sw link set p-$n master br0 up
done
ip -n adr-v6r link set eth0 up
ip netns exec adr-v6r sysctl -qw net.ipv6.conf.all.forwarding=1
ip -n adr-v6r addr add 2001:db8:1::1/64 dev eth0
sleep 3
ip netns exec adr-v6r dnsmasq --port=0 --interface=eth0 --bind-interfaces --enable-ra --dhcp-range=::,constructor:eth0,ra-only --pid-file=/run/adr-ra.pid'
```

- `bash -c '…'` : lance tout le bloc dans un seul shell root.
- `link add br0 type bridge` : crée un pont, le commutateur virtuel du lien.
- `type veth peer name p-$n` : une paire veth, dont le bout `p-$n` se branche sur le pont.
- `master br0` : rattache le bout de câble au pont.
- `sysctl -qw net.ipv6.conf.all.forwarding=1` : `-w` écrit, `-q` se tait ; le namespace
  devient un routeur IPv6, condition pour émettre des annonces.
- `sleep 3` : laisse le temps au routeur de valider sa propre adresse link-local.
- `--port=0` : désactive la partie DNS de dnsmasq.
- `--interface=eth0` et `--bind-interfaces` : n'écoute que sur cette interface.
- `--enable-ra` : active l'envoi d'annonces de routeur.
- `--dhcp-range=::,constructor:eth0,ra-only` : annonce le préfixe des adresses de `eth0`,
  sans servir de DHCPv6.
- `--pid-file=/run/adr-ra.pid` : où écrire le numéro du processus, pour l'arrêter ensuite.

Dans un second terminal, écoute l'ICMPv6 sur le routeur pendant neuf secondes.

```bash
sudo timeout 9 ip netns exec adr-v6r tcpdump -nn -v -l -i eth0 icmp6
```

- `timeout 9` : arrête la capture au bout de neuf secondes.
- `-nn` : affiche adresses et ports en chiffres.
- `-v` : décode les options des messages NDP.
- `-l` : écrit chaque ligne dès qu'elle arrive.
- `-i eth0` : l'interface écoutée ; `icmp6` filtre l'ICMPv6.

Active l'hôte, lis aussitôt ses adresses, puis relis-les quelques secondes plus tard avec
ses routes. Prédis ce qui change.

```bash
sudo ip -n adr-v6h link set eth0 up
sudo ip -n adr-v6h -6 addr show dev eth0
```

- `-n adr-v6h` : exécute la commande dans le namespace de l'hôte.
- `-6` : n'affiche que l'IPv6.

```console
6: eth0@if8: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-v6sw
    inet6 fe80::600f:3aff:fed1:9ec1/64 scope link tentative 
       valid_lft forever preferred_lft forever
```

```bash
sudo ip -n adr-v6h -6 addr show dev eth0
sudo ip -n adr-v6h -6 route
```

- `-6 route` : affiche la table de routage IPv6.

```console
6: eth0@if8: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-v6sw
    inet6 2001:db8:1:0:600f:3aff:fed1:9ec1/64 scope global dynamic mngtmpaddr 
       valid_lft forever preferred_lft forever
    inet6 fe80::600f:3aff:fed1:9ec1/64 scope link 
       valid_lft forever preferred_lft forever
2001:db8:1::/64 dev eth0 proto kernel metric 256 pref medium
fe80::/64 dev eth0 proto kernel metric 256 pref medium
default via fe80::b0fc:95ff:fe81:365d dev eth0 proto ra metric 1024 expires 1794sec hoplimit 64 pref medium
```

L'adresse link-local a perdu `tentative`, une adresse globale `dynamic` est apparue, et la
route par défaut porte `proto ra` : c'est l'annonce qui l'a créée, pour 1 800 secondes. La
durée `forever` de l'adresse vient de dnsmasq, qui annonce ici des durées infinies. La
capture, raccourcie des sollicitations que le pont lui-même envoie, montre l'échange.

```console
03:54:31.908591 IP6 (hlim 255, next-header ICMPv6 (58) payload length: 32) :: > ff02::1:ffd1:9ec1: [icmp6 sum ok] ICMP6, neighbor solicitation, length 32, who has fe80::600f:3aff:fed1:9ec1
[…]
03:54:32.931668 IP6 (hlim 255, next-header ICMPv6 (58) payload length: 16) fe80::600f:3aff:fed1:9ec1 > ff02::2: [icmp6 sum ok] ICMP6, router solicitation, length 16
	  source link-address option (1), length 8 (1): 62:0f:3a:d1:9e:c1
03:54:32.931928 IP6 (class 0xc0, flowlabel 0x4fad9, hlim 255, next-header ICMPv6 (58) payload length: 64) fe80::b0fc:95ff:fe81:365d > fe80::600f:3aff:fed1:9ec1: [icmp6 sum ok] ICMP6, router advertisement, length 64
	hop limit 64, Flags [none], pref medium, router lifetime 1800s, reachable time 0ms, retrans timer 0ms
	  prefix info option (3), length 32 (4): 2001:db8:1::/64, Flags [onlink, auto], valid time infinity, pref. time infinity
	  mtu option (5), length 8 (1):  1500
	  source link-address option (1), length 8 (1): b2:fc:95:81:36:5d
03:54:33.115584 IP6 (hlim 255, next-header ICMPv6 (58) payload length: 32) :: > ff02::1:ffd1:9ec1: [icmp6 sum ok] ICMP6, neighbor solicitation, length 32, who has 2001:db8:1:0:600f:3aff:fed1:9ec1
[…]
```

`Flags [none]` dans l'en-tête de l'annonce : ni M ni O, donc aucun DHCPv6. Active enfin les
adresses temporaires et relance l'interface.

```bash
sudo ip netns exec adr-v6h sysctl -w net.ipv6.conf.eth0.use_tempaddr=2
sudo ip -n adr-v6h link set eth0 down
sudo ip -n adr-v6h link set eth0 up
sudo ip -n adr-v6h -6 addr show dev eth0
```

- `sysctl -w net.ipv6.conf.eth0.use_tempaddr=2` : crée des adresses temporaires et les
  préfère pour les connexions sortantes.
- `link set eth0 down` puis `up` : relance l'autoconfiguration.

```console
net.ipv6.conf.eth0.use_tempaddr = 2
6: eth0@if8: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-v6sw
    inet6 2001:db8:1:0:f48c:c3b3:66bf:4481/64 scope global temporary dynamic 
       valid_lft 604795sec preferred_lft 85887sec
    inet6 2001:db8:1:0:600f:3aff:fed1:9ec1/64 scope global dynamic mngtmpaddr 
       valid_lft forever preferred_lft forever
    inet6 fe80::600f:3aff:fed1:9ec1/64 scope link 
       valid_lft forever preferred_lft forever
```

L'adresse `temporary` a un identifiant aléatoire et des durées finies. Le noyau du labo, un
6.8, lui donne sept jours de validité, alors que la RFC 8981 et la documentation actuelle
du noyau recommandent deux jours : vérifie toujours la valeur sur ta machine. Nettoie.

```bash
sudo pkill -F /run/adr-ra.pid
sudo bash -c 'for n in sw r h; do ip netns del adr-v6$n; done'
```

- `pkill -F /run/adr-ra.pid` : arrête le processus dont le numéro est dans ce fichier.
- `ip netns del` : supprime chaque namespace et ses interfaces.

## Idée reçue

« En IPv6, c'est le routeur qui attribue les adresses. » Avec SLAAC, le routeur annonce
seulement un préfixe, et chaque hôte choisit son adresse lui-même. Le routeur ne sait pas
quelles adresses existent sur le lien. C'est pour cela qu'un inventaire des adresses IPv6
se fait à partir des tables de voisins ou des journaux, pas d'une base de baux comme en
DHCPv4.

## Relances probables

- **Que se passe-t-il si la DAD trouve un doublon ?** L'adresse n'est jamais utilisée et
  le noyau la marque en échec. Pour une adresse link-local construite sur la MAC, la RFC
  4862 demande de désactiver IP sur l'interface, puisqu'un doublon de MAC est probable.
- **Pourquoi l'hôte rejette-t-il une annonce qui viendrait d'une adresse globale ?** Parce
  que la RFC 4861 exige qu'une RA ait pour source une adresse link-local et une limite de
  sauts de 255. Une annonce routée depuis ailleurs ne passe pas ce contrôle.
- **Et le DHCPv4 dans tout ça ?** Il reste à état : un serveur attribue et retient chaque
  bail. Son échange en quatre messages est dans [[adr-dhcp]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4862.html#section-5.4 — RFC 4862, section 5.4 « Duplicate Address Detection » : l'adresse tentative, la sollicitation envoyée depuis `::` et l'échec en cas de doublon.
- #link https://www.rfc-editor.org/rfc/rfc4862.html#section-5.5.3 — RFC 4862, section 5.5.3 « Router Advertisement Processing » : le drapeau autonome, la construction de l'adresse à partir du préfixe et de l'identifiant d'interface.
- #link https://www.rfc-editor.org/rfc/rfc4861.html#section-4.2 — RFC 4861, section 4.2 « Router Advertisement Message Format » : les drapeaux M et O et la durée de vie du routeur.
- #link https://www.rfc-editor.org/rfc/rfc4861.html#section-6.1.2 — RFC 4861, section 6.1.2 « Validation of Router Advertisement Messages » : source link-local et limite de sauts de 255 exigées.
- #link https://www.rfc-editor.org/rfc/rfc8981.html#section-3.8 — RFC 8981, section 3.8 « Defined Protocol Parameters and Configuration Variables » : TEMP_VALID_LIFETIME de deux jours par défaut.
- #link https://www.rfc-editor.org/rfc/rfc9915.html#section-21 — RFC 9915, « Dynamic Host Configuration Protocol for IPv6 », section 21 : la liste des options de DHCPv6, qui remplace la RFC 8415.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl : `dad_transmits` à 1, `use_tempaddr`, `temp_valid_lft` à 172800 secondes dans la version actuelle de la documentation.
- #link https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html — dnsmasq(8) : les options `--enable-ra` et le mode `ra-only` de `--dhcp-range`.
