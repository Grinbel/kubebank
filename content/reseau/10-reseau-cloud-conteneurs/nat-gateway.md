---
id: cld-nat-gateway
titre: "Comment une instance privée sort-elle sur Internet ?"
niveau: 2
tags: [vpc, nat, passerelle, cout]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend le chemin complet : la route du sous-réseau privé, la passerelle NAT posée
dans un sous-réseau public, puis la passerelle Internet. Il écoute aussi si tu connais le
prix et la portée d'une passerelle NAT. La réponse qui inquiète est « on lui donne une
adresse publique », qui expose l'instance au lieu de la faire sortir.

## Réponse en 30 secondes

L'instance privée envoie son trafic vers Internet selon la route 0.0.0.0/0 de son
sous-réseau, qui pointe vers une passerelle NAT. Cette passerelle, dans sa forme classique,
vit dans un sous-réseau public et porte une adresse Elastic IP. Elle remplace l'adresse
source privée par la sienne, garde la correspondance dans une table de connexions, et
renvoie les réponses à l'instance. Personne sur Internet ne peut ouvrir une connexion vers
l'instance, parce que rien ne correspond dans la table. Une passerelle NAT zonale ne sert
qu'une zone : on en met une par zone. Elle se paie à l'heure et au gigaoctet traité, ce qui
en fait un poste de coût réel.

## Comprendre

Le laboratoire de référence a exactement cette forme. L'hôte `sb-a1`, en 10.1.0.10, est
une instance privée. Le routeur `sb-r1` envoie tout ce qui n'est pas local vers `sb-gw`,
qui joue la passerelle NAT : son interface `to-inet` porte l'adresse 203.0.113.1, côté
Internet, et une seule règle de traduction s'applique à tout ce qui sort par là depuis
10.0.0.0/8. L'hôte `sb-inet`, en 203.0.113.10, représente Internet.

```diagram
type: blocks
caption: L'aller réécrit la source dans la passerelle NAT ; la réponse retrouve l'instance grâce à la table de connexions.
nodes:
  - {id: a1, label: sb-a1, sub: "10.1.0.10", at: [1, 1]}
  - {id: r1, label: sb-r1, sub: "route 0.0.0.0/0", at: [2, 1]}
  - {id: gw, label: sb-gw (NAT), sub: "source := 203.0.113.1", at: [3, 1], style: accent}
  - {id: ct, label: table conntrack, sub: "10.1.0.10 = 203.0.113.1", at: [3, 2], style: store}
  - {id: inet, label: sb-inet, sub: "203.0.113.10", at: [4, 1], style: ext}
edges:
  - a1 -> r1: "src 10.1.0.10"
  - r1 -> gw
  - gw -> inet: "src 203.0.113.1"
  - gw -- ct
```

Quand `sb-a1` envoie un ping à 203.0.113.10, le paquet part avec la source 10.1.0.10. Dans
`sb-gw`, la règle `masquerade` remplace cette source par l'adresse de l'interface de
sortie, 203.0.113.1. Le noyau note la correspondance dans sa table de suivi des connexions,
conntrack. Quand la réponse revient vers 203.0.113.1, le noyau retrouve l'entrée et remet
10.1.0.10 en destination. L'hôte d'Internet n'a jamais vu l'adresse privée.

Cette table explique aussi pourquoi l'instance n'est pas joignable de l'extérieur : un
paquet qui arrive sans correspondre à une connexion sortante n'a aucune entrée, donc
aucune destination privée vers laquelle être traduit.

Chez AWS, la passerelle NAT publique fait la même chose. Tu la crées dans un sous-réseau
public avec une Elastic IP, puis la table du sous-réseau privé reçoit 0.0.0.0/0 vers la
passerelle NAT, et la table du sous-réseau public garde 0.0.0.0/0 vers la passerelle
Internet. La passerelle NAT traduit vers son adresse privée, puis la passerelle Internet
traduit celle-ci en Elastic IP. Une passerelle NAT absorbe 5 Gbit/s et monte seule jusqu'à
100 Gbit/s. Chaque adresse IPv4 supporte 55 000 connexions simultanées vers une même
destination, définie par l'adresse, le port et le protocole de destination.

Une passerelle zonale appartient à une zone de disponibilité. Si la zone tombe, les
instances des autres zones qui passaient par elle perdent Internet ; on en crée donc une par
zone, avec une table de routage privée par zone. AWS propose aussi une
passerelle NAT régionale, qui s'étend seule aux zones où tu as des ressources et ne
demande pas de sous-réseau public.

Le coût se calcule en deux parts : chaque heure d'existence et chaque gigaoctet traité. Le
trafic vers S3 ou DynamoDB qui passe par la passerelle NAT se paie donc au gigaoctet, alors
qu'un endpoint de passerelle le ferait gratuitement.

## Vérifie-le toi-même

Lis la route de `sb-r1` et la règle de traduction de `sb-gw`. Prédis la source que verra
`sb-inet`.

```bash
sudo ip -n sb-r1 route
sudo ip netns exec sb-gw nft list table ip nat
```

- `-n sb-r1` : exécute la commande `ip` dans le namespace `sb-r1`.
- `ip netns exec sb-gw` : lance la commande qui suit dans le namespace `sb-gw`.
- `nft list table ip nat` : affiche la table `nat` de la famille `ip`.

```console
default via 10.0.13.2 dev to-gw 
10.0.12.0/30 dev to-r2 proto kernel scope link src 10.0.12.1 
10.0.13.0/30 dev to-gw proto kernel scope link src 10.0.13.1 
10.1.0.0/24 dev lana proto kernel scope link src 10.1.0.1 
10.2.0.0/24 via 10.0.12.2 dev to-r2 
table ip nat {
	chain postrouting {
		type nat hook postrouting priority srcnat; policy accept;
		oifname "to-inet" ip saddr 10.0.0.0/8 masquerade
	}
}
```

Capture côté Internet, puis envoie un ping depuis l'instance privée.

```bash
sudo ip netns exec sb-inet tcpdump -ni eth0 -c2 icmp &
sudo ip netns exec sb-a1 ping -c1 -W2 203.0.113.10
```

- `-ni eth0` (de `tcpdump`) : `-n` affiche les adresses sans chercher leurs noms, `-i eth0`
  écoute l'interface `eth0`.
- `-c2` : s'arrête après deux paquets ; `icmp` ne garde que l'ICMP.
- `&` : lance la capture en arrière-plan.
- `-c1` (de `ping`) : une seule requête ; `-W2` : attend deux secondes au plus.

```console
64 bytes from 203.0.113.10: icmp_seq=1 ttl=62 time=0.095 ms
03:40:11.316080 IP 203.0.113.1 > 203.0.113.10: ICMP echo request, id 8062, seq 1, length 64
03:40:11.316090 IP 203.0.113.10 > 203.0.113.1: ICMP echo reply, id 8062, seq 1, length 64
```

`sb-inet` a vu 203.0.113.1. Lis l'entrée que la passerelle a gardée.

```bash
sudo ip netns exec sb-gw conntrack -L -p icmp
```

- `-L` : liste les entrées de la table de suivi des connexions.
- `-p icmp` : ne garde que le protocole ICMP.

```console
conntrack v1.4.8 (conntrack-tools): 1 flow entries have been shown.
icmp     1 28 src=10.1.0.10 dst=203.0.113.10 type=8 code=0 id=8062 src=203.0.113.10 dst=203.0.113.1 type=0 code=0 id=8062 mark=0 use=1
```

La première moitié de la ligne est l'aller tel que l'instance l'a envoyé. La seconde est
la réponse attendue : elle viendra de 203.0.113.10 vers 203.0.113.1, et le noyau la
renverra à 10.1.0.10.

## Idée reçue

« Une passerelle NAT protège comme un pare-feu. » Elle empêche les connexions entrantes non
sollicitées, mais elle ne filtre rien en sortie : une instance compromise exfiltre ses
données par la passerelle NAT comme par n'importe quelle sortie. Le filtrage sortant se fait
avec les groupes de sécurité, les NACL ou un pare-feu dédié.

## Relances probables

- **Pourquoi une passerelle NAT par zone ?** Parce qu'une passerelle zonale vit dans une
  seule zone ; si elle tombe, les instances des autres zones qui en dépendaient perdent
  leur sortie, et le trafic entre zones se paie en plus.
- **Comment réduire la facture NAT ?** Envoyer S3 et DynamoDB par un endpoint de
  passerelle, voir [[cld-endpoints-privatelink]], et centraliser ou non la sortie selon le
  volume, voir [[cld-architecture-multi-vpc]].
- **Et pour IPv6 ?** Pas de traduction : une passerelle Internet de sortie seule, voir
  [[cld-ipv6-cloud]].

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html — NAT gateways : une passerelle NAT publique se crée dans un sous-réseau public avec une Elastic IP, et les instances privées ne reçoivent pas de connexions entrantes non sollicitées.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html — NAT gateway basics : 5 Gbit/s extensibles à 100 Gbit/s, et 55 000 connexions simultanées par adresse IPv4 vers une destination unique.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html — Regional NAT gateways : la passerelle régionale s'étend seule aux zones occupées et ne demande pas de sous-réseau public.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-pricing.html — Pricing for NAT gateways : facturation à l'heure d'existence et au gigaoctet traité.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft(8), section « NAT statements » : `masquerade` est une traduction de source vers l'adresse de l'interface de sortie.
- #link https://conntrack-tools.netfilter.org/conntrack.html — conntrack(8) : l'outil liste les entrées de la table de suivi des connexions du noyau.
