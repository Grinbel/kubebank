---
id: adr-calcul-sous-reseau
titre: "Combien d'hôtes dans un /27, et quelles adresses sont utilisables ?"
niveau: 2
tags: [ipv4, sous-reseau, cidr, rfc3021]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend le calcul de tête, 2 puissance le nombre de bits hôtes moins deux, et la
première et la dernière adresse utilisables. Il relance ensuite sur les cas limites, le /31
d'un lien point à point et le /32 d'une adresse seule. Celui qui retire deux adresses d'un
/31 montre qu'il applique une formule sans en connaître la raison.

## Réponse en 30 secondes

Un /27 laisse 32 − 27 = 5 bits pour les hôtes, donc 2⁵ = 32 adresses. On en retire deux :
l'adresse du réseau, partie hôte à zéro, et l'adresse de diffusion, partie hôte à un. Il
reste 30 hôtes. Pour 192.0.2.32/27, ce sont 192.0.2.33 à 192.0.2.62, et la diffusion est
192.0.2.63. Deux exceptions comptent. Un /31 n'a que deux adresses et la RFC 3021 permet de
les utiliser toutes les deux sur un lien point à point, puisqu'il n'y a personne d'autre à
qui diffuser. Un /32 désigne une seule adresse, celle d'une boucle locale ou d'une IP
flottante.

## Comprendre

Le calcul part toujours du nombre de bits hôtes, h = 32 − n pour un préfixe /n. Le bloc
contient 2ʰ adresses, et ses frontières tombent sur des multiples de 2ʰ. Un /27 compte 32
adresses, donc ses blocs commencent à .0, .32, .64, .96 et ainsi de suite. 192.0.2.40/27
appartient au bloc 192.0.2.32/27, parce que 40 tombe entre 32 et 63.

Dans chaque bloc, deux valeurs de la partie hôte sont réservées par l'usage historique de
l'IPv4. Tous les bits à zéro désignent le réseau. Tous les bits à un désignent la diffusion
dirigée, qui atteint chaque hôte du lien. D'où la formule 2ʰ − 2. Pour un /24, cela donne
254 hôtes, pour un /27 30, pour un /30 deux.

Le /30 a longtemps été la taille des liens entre deux routeurs : quatre adresses pour deux
machines, soit la moitié perdue. Sur une liaison point à point, la diffusion n'a pas de
sens, puisqu'il n'existe qu'un seul voisin. La RFC 3021, publiée en 2000, en tire la
conséquence : sur un tel lien, un /31 se configure et ses deux adresses servent aux deux
extrémités. Linux l'accepte, comme le montre le labo plus bas, et le préfixe de transit de
nombreux réseaux d'opérateur l'emploie.

```diagram
type: blocks
caption: Le même lien entre deux routeurs, en /30 et en /31. Le /30 perd l'adresse du réseau et la diffusion ; le /31 utilise ses deux adresses.
nodes:
  - {id: a30, label: "routeur A", sub: "192.0.2.1/30", at: [1, 1]}
  - {id: b30, label: "routeur B", sub: "192.0.2.2/30", at: [3, 1]}
  - {id: lost, label: ".0 réseau, .3 diffusion", sub: "inutilisables", at: [4, 1], style: muted}
  - {id: a31, label: "routeur A", sub: "192.0.2.0/31", at: [1, 2]}
  - {id: b31, label: "routeur B", sub: "192.0.2.1/31", at: [3, 2], style: accent}
groups:
  - {label: "/30 : 4 adresses, 2 hôtes", from: [1, 1], to: [4, 1]}
  - {label: "/31 : 2 adresses, 2 hôtes (RFC 3021)", from: [1, 2], to: [3, 2]}
edges:
  - a30 <-> b30: lien
  - a31 <-> b31: lien
```

À l'autre bout, un /32 n'a ni réseau ni diffusion : c'est une adresse seule, sans voisin
sur le lien. On le rencontre sur l'interface de boucle d'un routeur, sur une adresse
virtuelle portée par un équilibreur, ou dans une règle de groupe de sécurité qui vise une
seule machine. Une route vers un /32 est la plus spécifique possible, donc elle l'emporte
toujours sur un préfixe plus court.

Dans le cloud, la formule change encore. AWS retire cinq adresses par sous-réseau : le
réseau, les trois suivantes pour son routeur, son DNS et un usage futur, et la dernière. Un
/27 n'y offre donc que 27 adresses, ce qui compte quand on dimensionne un sous-réseau de
Pods.

## Vérifie-le toi-même

Commence par le calcul. Prédis le nombre d'hôtes de chaque préfixe avant de lancer.

```bash
python3 -c "
import ipaddress as i
for p in (24, 27, 30, 31, 32):
    n = i.ip_network(f'192.0.2.0/{p}'); h = list(n.hosts())
    print(f'/{p}: {n.num_addresses} adresses, {len(h)} hôtes, de {h[0]} à {h[-1]}')"
```

- `python3 -c` : exécute le programme passé entre guillemets.
- `hosts()` : la liste des adresses attribuables du réseau ; Python applique la RFC 3021 au
  /31 et rend l'adresse unique d'un /32.

```console
/24: 256 adresses, 254 hôtes, de 192.0.2.1 à 192.0.2.254
/27: 32 adresses, 30 hôtes, de 192.0.2.1 à 192.0.2.30
/30: 4 adresses, 2 hôtes, de 192.0.2.1 à 192.0.2.2
/31: 2 adresses, 2 hôtes, de 192.0.2.0 à 192.0.2.1
/32: 1 adresses, 1 hôtes, de 192.0.2.0 à 192.0.2.0
```

Monte ensuite deux namespaces jetables reliés par une paire veth, un câble virtuel dont
chaque bout est une interface.

```bash
sudo ip netns add adr-a
sudo ip netns add adr-b
sudo ip link add veth-a netns adr-a type veth peer name veth-b netns adr-b
sudo ip -n adr-a link set veth-a up
sudo ip -n adr-b link set veth-b up
```

- `ip netns add adr-a` : crée un namespace réseau vide nommé `adr-a`.
- `type veth peer name veth-b` : crée une paire veth dont l'autre bout s'appelle `veth-b`.
- `netns adr-a` : place l'interface dans ce namespace dès sa création.
- `-n adr-a` : exécute la commande `ip` dans le namespace `adr-a`.
- `link set veth-a up` : active l'interface.

Donne aux deux bouts les deux adresses d'un /31 et teste le lien.

```bash
sudo ip -n adr-a addr add 192.0.2.0/31 dev veth-a
sudo ip -n adr-b addr add 192.0.2.1/31 dev veth-b
sudo ip -n adr-a -4 addr show dev veth-a
sudo ip netns exec adr-a ping -c1 192.0.2.1
```

- `addr add 192.0.2.0/31 dev veth-a` : pose l'adresse et son préfixe sur l'interface.
- `-4` : n'affiche que l'IPv4.
- `ip netns exec adr-a` : lance `ping` dans le namespace `adr-a`.
- `-c1` : un seul paquet.

```console
6: veth-a@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-b
    inet 192.0.2.0/31 scope global veth-a
       valid_lft forever preferred_lft forever
PING 192.0.2.1 (192.0.2.1) 56(84) bytes of data.
64 bytes from 192.0.2.1: icmp_seq=1 ttl=64 time=0.030 ms

--- 192.0.2.1 ping statistics ---
1 packets transmitted, 1 received, 0% packet loss, time 0ms
rtt min/avg/max/mdev = 0.030/0.030/0.030/0.000 ms
```

L'adresse 192.0.2.0, qui serait « l'adresse du réseau » ailleurs, sert ici d'hôte et
répond. Refais le même lien en /30, en demandant cette fois l'adresse de diffusion.

```bash
sudo ip -n adr-a addr flush dev veth-a
sudo ip -n adr-b addr flush dev veth-b
sudo ip -n adr-a addr add 192.0.2.1/30 brd + dev veth-a
sudo ip -n adr-b addr add 192.0.2.2/30 brd + dev veth-b
sudo ip -n adr-a -4 addr show dev veth-a
sudo ip -n adr-a route
```

- `addr flush dev veth-a` : retire toutes les adresses de l'interface.
- `brd +` : calcule l'adresse de diffusion en mettant les bits hôtes à 1.
- `route` : affiche la table de routage du namespace.

```console
6: veth-a@if6: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP group default qlen 1000 link-netns adr-b
    inet 192.0.2.1/30 brd 192.0.2.3 scope global veth-a
       valid_lft forever preferred_lft forever
192.0.2.0/30 dev veth-a proto kernel scope link src 192.0.2.1 
```

La diffusion vaut 192.0.2.3, la dernière adresse du bloc, et la route connectée couvre les
quatre adresses. Nettoie en supprimant les deux namespaces, ce qui détruit aussi la paire
veth.

```bash
sudo ip netns del adr-a
sudo ip netns del adr-b
```

- `ip netns del` : supprime le namespace et les interfaces qu'il contient.

Pour t'entraîner sans terminal, le simulateur réseau du site propose le module « Le binaire et l'adresse IPv4 », exercice « Réseau et diffusion ».

## Idée reçue

« Un /31 est inutilisable, puisqu'il ne reste aucune adresse une fois le réseau et la
diffusion retirés. » C'était vrai avant la RFC 3021. Sur un lien point à point, les deux
adresses sont attribuables, et Linux comme les routeurs courants l'acceptent. Le /31 ne
convient pas en revanche à un réseau à diffusion avec plus de deux machines.

## Relances probables

- **Quelle est la plus petite taille de sous-réseau dans un VPC AWS ?** Un /28, soit 16
  adresses dont 11 utilisables une fois les cinq réservées retirées. La question
  [[adr-epuisement-ipv4]] montre ce que cela coûte avec des Pods.
- **Comment découper un bloc pour des réseaux de tailles différentes ?** En allouant du
  plus grand au plus petit, chaque bloc aligné sur sa taille, c'est le VLSM de
  [[adr-vlsm]].
- **Comment savoir si deux adresses sont dans le même /27 ?** Applique le masque aux deux :
  si le ET donne le même réseau, elles partagent le lien. C'est la décision que prend
  l'hôte dans [[adr-meme-reseau]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc3021.html#section-2 — RFC 3021, section 2 « Considerations of 31-Bit Prefixes » et section 3 « Recommendations » : les deux adresses d'un /31 servent aux deux extrémités, sans adresse de diffusion.
- #link https://www.rfc-editor.org/rfc/rfc4632.html#section-3.1 — RFC 4632, section 3.1 : la longueur de préfixe et la taille du bloc qu'elle désigne.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html — Amazon VPC, « Subnet CIDR blocks » : les cinq adresses réservées par sous-réseau et la taille minimale /28.
- #link https://man7.org/linux/man-pages/man8/ip-address.8.html — ip-address(8) : `ip address add`, `flush`, et le symbole `+` de l'option `broadcast`.
