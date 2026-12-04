---
id: cld-ipv6-cloud
titre: "IPv6 dans le cloud : pourquoi une egress-only gateway, et comment joindre l'IPv4 ?"
niveau: 4
tags: [ipv6, vpc, nat64, dns64]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu ne transposes pas IPv4 tel quel. En IPv6, il n'y a pas de NAT pour
cacher les instances : le rôle de la passerelle NAT est repris par un filtre avec état.
Il attend aussi le couple NAT64 et DNS64 pour les services restés en IPv4. La réponse qui
inquiète est « on met une passerelle NAT IPv6 ».

## Réponse en 30 secondes

Une adresse IPv6 d'instance est globale, donc publique par nature. Pour qu'une instance
sorte sans être joignable, AWS ne traduit pas : il fournit une egress-only internet
gateway, une passerelle Internet de sortie seule, qui a un état. Elle laisse partir les
connexions ouvertes de l'intérieur et revenir leurs réponses, et rejette celles qui
viennent d'Internet. L'adresse de l'instance reste visible telle quelle. Pour joindre un
service qui n'a que de l'IPv4, DNS64 fabrique une adresse IPv6 en préfixant l'adresse IPv4
par 64:ff9b::/96, et NAT64, assuré par la passerelle NAT, traduit le paquet IPv6 en IPv4.

## Comprendre

Le laboratoire pose une instance `ch10-v6vm` en 2001:db8:1::10, une passerelle
`ch10-v6gw` et un hôte d'Internet `ch10-v6net` en 2001:db8:ff::10. Toutes les adresses
sont globales, prises dans la plage de documentation 2001:db8::/32. Sans filtre, l'hôte
d'Internet joint l'instance directement : aucune traduction ne la cache, contrairement au
sous-réseau privé IPv4 derrière une passerelle NAT.

```diagram
type: sequence
caption: La passerelle de sortie seule mémorise la connexion sortante ; une connexion venue d'Internet ne correspond à rien et tombe.
actors: [ch10-v6vm, ch10-v6gw, ch10-v6net]
steps:
  - ch10-v6vm -> ch10-v6gw: echo request vers 2001:db8:ff::10
  - ch10-v6gw -> ch10-v6net: source inchangée 2001:db8:1::10
  - ch10-v6net --> ch10-v6gw: echo reply
  - ch10-v6gw --> ch10-v6vm: established, accepté
  - == plus tard ==
  - ch10-v6net => ch10-v6gw: echo request vers 2001:db8:1::10
  - note ch10-v6gw: nouveau flux de wan vers lan, jeté
```

La passerelle reçoit donc un filtre à trois lignes : tout ce qui traverse est jeté par
défaut, ce qui appartient à une connexion connue passe, et ce qui va de `lan` vers `wan`
passe. C'est exactement le contrat de l'egress-only internet gateway : elle a un état, elle
transmet le trafic sortant et ramène les réponses, et elle empêche Internet d'ouvrir une
connexion. La capture côté Internet le confirme : la source est 2001:db8:1::10, l'adresse
réelle de l'instance. Rien n'a été traduit, et rien n'a besoin de l'être.

Cette absence de traduction change trois choses. Les journaux du service distant voient
l'adresse réelle de chaque instance. Il n'y a plus de table de ports à épuiser, contrairement
aux 55 000 connexions par adresse et par destination d'une passerelle NAT IPv4. Et la
passerelle de sortie seule ne coûte rien en elle-même, seul le transfert de données se
paie. Côté AWS, on n'attache pas de groupe de sécurité à cette passerelle ; on filtre avec
les groupes de sécurité des instances et les NACL.

Reste le monde IPv4. Une instance qui n'a que de l'IPv6 reçoit pour un nom une adresse
IPv4 qu'elle ne sait pas joindre. DNS64, activé par sous-réseau, fait répondre le
résolveur du VPC autrement : si le nom n'a pas d'adresse IPv6, il en synthétise une en
plaçant l'adresse IPv4 derrière le préfixe bien connu 64:ff9b::/96 défini par la RFC 6052.
L'instance envoie vers cette adresse, une route dirige 64:ff9b::/96 vers la passerelle
NAT, et celle-ci, qui fait NAT64 sans réglage, retire le préfixe, remplace la source par
sa propre adresse IPv4 et garde l'état de la connexion pour retraduire la réponse. Le
NAT64 avec état est décrit par la RFC 6146, DNS64 par la RFC 6147.

## Vérifie-le toi-même

Crée les trois namespaces, les adresses et les routes. L'option `nodad` évite d'attendre
la détection d'adresse dupliquée.

```bash
for n in ch10-v6vm ch10-v6gw ch10-v6net; do sudo ip netns add "$n"; done
sudo ip link add eth0 netns ch10-v6vm type veth peer name lan netns ch10-v6gw
sudo ip link add eth0 netns ch10-v6net type veth peer name wan netns ch10-v6gw
sudo ip -n ch10-v6vm addr add 2001:db8:1::10/64 dev eth0 nodad
sudo ip -n ch10-v6gw addr add 2001:db8:1::1/64 dev lan nodad
sudo ip -n ch10-v6gw addr add 2001:db8:ff::1/64 dev wan nodad
sudo ip -n ch10-v6net addr add 2001:db8:ff::10/64 dev eth0 nodad
sudo ip -n ch10-v6vm link set eth0 up
sudo ip -n ch10-v6gw link set lan up
sudo ip -n ch10-v6gw link set wan up
sudo ip -n ch10-v6net link set eth0 up
sudo ip -n ch10-v6vm route add default via 2001:db8:1::1
sudo ip -n ch10-v6net route add 2001:db8:1::/64 via 2001:db8:ff::1
sudo ip netns exec ch10-v6gw sysctl -qw net.ipv6.conf.all.forwarding=1
```

- `ip netns add` : crée un namespace réseau vide.
- `ip link add eth0 netns ch10-v6vm type veth peer name lan netns ch10-v6gw` : crée une
  paire veth et pose un bout dans chaque namespace.
- `-n ch10-v6vm` : exécute la commande `ip` dans ce namespace.
- `nodad` : l'adresse est utilisable tout de suite, sans détection de doublon.
- `-qw` (de `sysctl`) : écrit la valeur sans l'afficher ; `forwarding=1` fait de la
  passerelle un routeur IPv6.

Prédis d'abord si Internet joint l'instance, avant tout filtre.

```bash
sudo ip netns exec ch10-v6net ping -c1 -W2 2001:db8:1::10
```

- `ip netns exec ch10-v6net` : lance la commande qui suit dans ce namespace.
- `-c1` : une seule requête ; `-W2` : attend deux secondes au plus.

```console
64 bytes from 2001:db8:1::10: icmp_seq=1 ttl=63 time=0.072 ms
```

Pose le filtre de sortie seule, capture côté Internet, et teste les deux sens.

```bash
sudo ip netns exec ch10-v6gw nft -f - <<'EOF'
table ip6 egress_only {
  chain forward {
    type filter hook forward priority filter; policy drop;
    ct state established,related accept
    iifname "lan" oifname "wan" accept
  }
}
EOF
sudo ip netns exec ch10-v6net tcpdump -ni eth0 -c2 icmp6 and 'ip6[40] < 130' &
sudo ip netns exec ch10-v6vm ping -c1 -W2 2001:db8:ff::10
sudo ip netns exec ch10-v6net ping -c1 -W2 2001:db8:1::10
```

- `-f -` (de `nft`) : lit les règles sur l'entrée standard, entre les deux `EOF`.
- `hook forward` : la chaîne voit les paquets qui traversent la passerelle.
- `-ni eth0` (de `tcpdump`) : `-n` affiche les adresses sans chercher leurs noms, `-i eth0`
  écoute l'interface ; `-c2` s'arrête après deux paquets.
- `icmp6 and 'ip6[40] < 130'` : l'ICMPv6 dont le type est inférieur à 130, soit les
  requêtes et réponses d'écho sans les messages de découverte de voisins.
- `&` : lance la capture en arrière-plan.

```console
64 bytes from 2001:db8:ff::10: icmp_seq=1 ttl=63 time=0.042 ms
03:52:48.152049 IP6 2001:db8:1::10 > 2001:db8:ff::10: ICMP6, echo request, id 51900, seq 1, length 64
03:52:48.152060 IP6 2001:db8:ff::10 > 2001:db8:1::10: ICMP6, echo reply, id 51900, seq 1, length 64
PING 2001:db8:1::10 (2001:db8:1::10) 56 data bytes
[…]
1 packets transmitted, 0 received, 100% packet loss, time 0ms
```

L'instance sort avec son adresse réelle, et Internet ne la joint plus. Nettoie.

```bash
for n in ch10-v6vm ch10-v6gw ch10-v6net; do sudo ip netns del "$n"; done
```

- `ip netns del` : supprime le namespace et ses interfaces.

## Idée reçue

« Sans NAT, mes instances IPv6 sont exposées à Internet. » Elles le sont seulement si rien
ne filtre. Ce qui protégeait en IPv4 n'était pas la traduction mais l'état qu'elle
impose : une connexion entrante ne correspondait à aucune entrée. Un filtre avec état,
comme l'egress-only internet gateway, donne la même protection sans réécrire les adresses.

## Relances probables

- **Pourquoi pas de NAT66 ?** Parce que l'espace d'adresses IPv6 rend la traduction
  inutile pour économiser des adresses, et que le filtrage avec état suffit à empêcher
  l'entrée ; AWS fournit d'ailleurs la passerelle de sortie seule et non un NAT IPv6.
- **Qui fait le NAT64 chez AWS ?** La passerelle NAT, sans option à activer ; il faut
  activer DNS64 sur le sous-réseau et router 64:ff9b::/96 vers elle.
- **Que donne DNS64 pour un nom qui a déjà une adresse IPv6 ?** L'enregistrement réel :
  la synthèse ne se fait que si le nom n'a pas d'adresse IPv6.
- **Et la sortie IPv4 classique ?** Voir [[cld-nat-gateway]].

## Ce qui distingue une réponse senior

Un senior voit IPv6 comme une sortie de la pénurie d'adresses, notamment pour les Pods :
un réseau de Pods en IPv6 n'épuise plus les sous-réseaux. Il sait aussi ce que NAT64 ne
couvre pas : une application qui écrit une adresse IPv4 littérale dans sa configuration ne
passe pas par DNS64 et échoue. Il prévoit donc un inventaire des dépendances IPv4 avant de
passer des sous-réseaux en IPv6 seul, et il garde à l'esprit que le trafic NAT64 se paie
au gigaoctet comme tout trafic de passerelle NAT.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/egress-only-internet-gateway.html — Egress-only internet gateways : les adresses IPv6 sont globales, la passerelle a un état, empêche les connexions entrantes, ne prend pas de groupe de sécurité et n'est pas facturée en elle-même.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-nat64-dns64.html — DNS64 and NAT64 : DNS64 s'active par sous-réseau et synthétise une adresse dans 64:ff9b::/96 ; NAT64 est disponible d'office sur les passerelles NAT et traduit vers IPv4.
- #link https://www.rfc-editor.org/rfc/rfc6052.html#section-2.1 — RFC 6052, section 2.1 : le préfixe bien connu 64:ff9b::/96.
- #link https://www.rfc-editor.org/rfc/rfc6146.html — RFC 6146, Stateful NAT64 : traduction avec état de clients IPv6 vers des serveurs IPv4.
- #link https://www.rfc-editor.org/rfc/rfc6147.html — RFC 6147, DNS64 : synthèse d'enregistrements AAAA à partir d'enregistrements A.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html — NAT gateway basics : 55 000 connexions simultanées par adresse IPv4 vers une destination unique.
