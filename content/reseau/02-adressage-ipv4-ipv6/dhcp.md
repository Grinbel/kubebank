---
id: adr-dhcp
titre: "Comment se déroule un échange DHCP, et que casse un changement de sous-réseau ?"
niveau: 3
tags: [dhcp, ipv4, relais, bail]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend les quatre messages dans l'ordre, et la raison pour laquelle le client les
diffuse. La relance porte sur le cas où le serveur n'est pas sur le même lien : celui qui
ignore le relais DHCP et le champ `giaddr` ne saura pas dépanner un nouveau VLAN dont les
machines restent sans adresse.

## Réponse en 30 secondes

DHCP se déroule en quatre messages, qu'on retient par DORA. Le client, qui n'a pas encore
d'adresse, diffuse un Discover depuis 0.0.0.0 vers 255.255.255.255, en UDP du port 68 au
port 67. Le serveur répond par un Offer qui propose une adresse, un masque, une passerelle
et une durée de bail. Le client diffuse un Request qui nomme le serveur choisi, et le
serveur confirme par un Ack. À mi-bail, le client renouvelle. La diffusion ne franchit pas
un routeur, donc un sous-réseau sans serveur a besoin d'un relais : le routeur reçoit la
diffusion, inscrit son adresse dans le champ `giaddr` et transmet au serveur en unicast. Un
relais oublié laisse les machines du nouveau réseau sans adresse.

## Comprendre

Dans le labo, un serveur dnsmasq en 10.50.0.1 distribue 10.50.0.100 à 10.50.0.150 pour une
heure, et un client BusyBox demande une adresse. La capture montre six paquets, et non
quatre, avec trois secondes d'écart entre le premier et le deuxième. Ce détail raconte
autant le protocole que les quatre messages eux-mêmes.

DHCP, Dynamic Host Configuration Protocol, part d'un problème de poule et d'œuf : pour
parler à un serveur, il faut une adresse. Le client émet donc depuis 0.0.0.0, l'adresse
« cette machine », vers 255.255.255.255, la diffusion limitée au lien. Il s'identifie par
sa MAC, recopiée dans le champ `chaddr` du message, et par un numéro de transaction, `xid`,
que toutes les réponses reprennent.

```diagram
type: sequence
caption: L'échange tel que capturé dans le labo. Le serveur vérifie par un ping que l'adresse est libre avant de l'offrir ; le client, lui, relance sa découverte au bout de trois secondes.
actors: [client udhcpc, "10.50.0.1 dnsmasq"]
steps:
  - "client udhcpc -> 10.50.0.1 dnsmasq: Discover, 0.0.0.0 vers 255.255.255.255"
  - "note 10.50.0.1 dnsmasq: ping de 10.50.0.132 : libre ?"
  - == 3 secondes ==
  - "10.50.0.1 dnsmasq --> client udhcpc: Offer 10.50.0.132, bail 3600 s"
  - "client udhcpc -> 10.50.0.1 dnsmasq: Discover relancé, secs 3"
  - "10.50.0.1 dnsmasq --> client udhcpc: seconde Offer, même adresse"
  - "client udhcpc -> 10.50.0.1 dnsmasq: Request 10.50.0.132, serveur .1"
  - "10.50.0.1 dnsmasq => client udhcpc: Ack, T1 1800 s, T2 3150 s"
```

L'écart de trois secondes vient du serveur. La RFC 2131 recommande à un serveur de vérifier
qu'une adresse est libre avant de l'offrir, par exemple avec un ping, et dnsmasq le fait par
défaut. Pendant ce temps, le client n'entend rien, et son propre délai de relance, trois
secondes chez BusyBox, expire au moment où l'offre arrive : il renvoie un Discover avec le
champ `secs` à 3, reçoit une seconde offre identique, puis envoie son Request. Relancé avec
`--no-ping`, le même échange tient en un seul Discover et moins d'un dixième de seconde.

Le Request est diffusé, alors que le client connaît déjà le serveur. C'est voulu : si
plusieurs serveurs ont fait une offre, le Request, qui porte l'option Server-ID, dit à
tous lequel est retenu. Les autres libèrent l'adresse qu'ils avaient réservée.

L'Ack porte trois durées. Le bail, 3 600 secondes, est la durée de validité de l'adresse.
T1, 1 800 secondes, est le moment où le client demande un renouvellement à son serveur, en
unicast. T2, 3 150 secondes, est celui où, sans réponse, il s'adresse à n'importe quel
serveur par diffusion. Ce sont les valeurs par défaut de la RFC 2131 : la moitié et les
sept huitièmes du bail.

Changer de sous-réseau casse ce mécanisme, parce que la diffusion s'arrête au routeur. Pour
servir un nouveau réseau depuis un serveur central, on configure sur son routeur un agent
relais DHCP. Il reçoit la diffusion, écrit son adresse côté
client dans le champ `giaddr` et transmet le message en unicast au serveur. Le serveur
choisit alors la plage qui contient `giaddr`. S'il n'en a aucune, il ne répond pas, et le
client diffuse dans le vide. Le relais peut ajouter l'option 82 de la RFC 3046, qui décrit
le port et l'équipement d'où vient la demande.

## Vérifie-le toi-même

Crée deux namespaces reliés par une paire veth et lance dnsmasq comme serveur DHCP.

```bash
sudo bash -c '
ip netns add adr-dsrv
ip netns add adr-dcli
ip link add eth0 netns adr-dsrv type veth peer name eth0 netns adr-dcli
ip -n adr-dsrv link set eth0 up
ip -n adr-dcli link set eth0 up
ip -n adr-dsrv addr add 10.50.0.1/24 dev eth0
ip netns exec adr-dsrv dnsmasq --port=0 --interface=eth0 --bind-interfaces --dhcp-range=10.50.0.100,10.50.0.150,255.255.255.0,1h --dhcp-option=option:router,10.50.0.1 --dhcp-leasefile=/run/adr-leases --pid-file=/run/adr-dhcp.pid'
```

- `bash -c '…'` : lance tout le bloc dans un seul shell root.
- `type veth peer name eth0` : une paire veth, un câble virtuel entre les deux namespaces.
- `-n adr-dsrv` : exécute la commande `ip` dans ce namespace.
- `--port=0` : désactive la partie DNS de dnsmasq.
- `--interface=eth0` et `--bind-interfaces` : n'écoute que sur cette interface.
- `--dhcp-range=10.50.0.100,10.50.0.150,255.255.255.0,1h` : la plage, le masque et la
  durée du bail.
- `--dhcp-option=option:router,10.50.0.1` : la passerelle annoncée aux clients.
- `--dhcp-leasefile=/run/adr-leases` : le fichier où dnsmasq note les baux.
- `--pid-file=/run/adr-dhcp.pid` : le fichier du numéro de processus, pour l'arrêter.

Dans un second terminal, capture le trafic DHCP sur le serveur.

```bash
sudo timeout 8 ip netns exec adr-dsrv tcpdump -nn -v -l -i eth0 udp port 67 or udp port 68
```

- `timeout 8` : arrête la capture au bout de huit secondes.
- `-nn` : affiche adresses et ports en chiffres.
- `-v` : décode les options DHCP.
- `-l` : écrit chaque ligne dès qu'elle arrive.
- `-i eth0` : l'interface écoutée.
- `udp port 67 or udp port 68` : le filtre, les ports du serveur et du client DHCP.

Prédis le nombre de paquets, puis demande une adresse avec le client DHCP de BusyBox.

```bash
sudo ip netns exec adr-dcli busybox udhcpc -i eth0 -n -q -f -s /bin/true
sudo cat /run/adr-leases
```

- `busybox udhcpc` : le client DHCP de BusyBox.
- `-i eth0` : l'interface à configurer.
- `-n` : abandonne au lieu de réessayer sans fin si aucun bail n'est obtenu.
- `-q` : quitte une fois le bail obtenu.
- `-f` : reste au premier plan.
- `-s /bin/true` : le script appelé avec le bail ; `/bin/true` ne fait rien, donc
  l'adresse n'est pas posée et l'essai reste sans effet.
- `cat /run/adr-leases` : affiche le bail enregistré par le serveur.

```console
udhcpc: started, v1.36.1
udhcpc: broadcasting discover
udhcpc: broadcasting discover
udhcpc: broadcasting select for 10.50.0.132, server 10.50.0.1
udhcpc: lease of 10.50.0.132 obtained from 10.50.0.1, lease time 3600
1796356612 c2:30:9d:a8:ac:f9 10.50.0.132 * 01:c2:30:9d:a8:ac:f9
```

La ligne du bail donne sa date d'expiration en secondes depuis 1970, la MAC, l'adresse et
l'identifiant du client. La capture, réduite aux lignes utiles, montre les six paquets.

```console
03:56:49.358603 IP (tos 0x0, ttl 64, id 0, offset 0, flags [none], proto UDP (17), length 328)
    0.0.0.0.68 > 255.255.255.255.67: BOOTP/DHCP, Request from c2:30:9d:a8:ac:f9, length 300, xid 0x97bb062a, Flags [none]
	    DHCP-Message (53), length 1: Discover
03:56:52.362117 IP (tos 0xc0, ttl 64, id 59564, offset 0, flags [none], proto UDP (17), length 328)
    10.50.0.1.67 > 10.50.0.132.68: BOOTP/DHCP, Reply, length 300, xid 0x97bb062a, Flags [none]
	  Your-IP 10.50.0.132
	    DHCP-Message (53), length 1: Offer
	    Server-ID (54), length 4: 10.50.0.1
	    Lease-Time (51), length 4: 3600
	    RN (58), length 4: 1800
	    RB (59), length 4: 3150
03:56:52.379590 IP (tos 0x0, ttl 64, id 0, offset 0, flags [none], proto UDP (17), length 328)
    0.0.0.0.68 > 255.255.255.255.67: BOOTP/DHCP, Request from c2:30:9d:a8:ac:f9, length 300, xid 0x97bb062a, secs 3, Flags [none]
	    DHCP-Message (53), length 1: Discover
[…]
	    DHCP-Message (53), length 1: Request
	    Requested-IP (50), length 4: 10.50.0.132
	    Server-ID (54), length 4: 10.50.0.1
[…]
	  Your-IP 10.50.0.132
	    DHCP-Message (53), length 1: ACK
	    Server-ID (54), length 4: 10.50.0.1
	    Lease-Time (51), length 4: 3600
	    RN (58), length 4: 1800
	    RB (59), length 4: 3150
6 packets captured
```

`RN` et `RB` sont les options 58 et 59, T1 et T2. L'Offer et l'Ack partent vers
10.50.0.132 au niveau IP, adressés à la MAC du client : dnsmasq peut livrer en unicast
une machine qui n'a pas encore son adresse. Nettoie.

```bash
sudo pkill -F /run/adr-dhcp.pid
sudo rm -f /run/adr-dhcp.pid /run/adr-leases
sudo ip netns del adr-dsrv
sudo ip netns del adr-dcli
```

- `pkill -F /run/adr-dhcp.pid` : arrête le processus dont le numéro est dans ce fichier.
- `rm -f` : supprime les fichiers sans erreur s'ils manquent.
- `ip netns del` : supprime le namespace et ses interfaces.

## Idée reçue

« Le client accepte la première offre et l'adresse est à lui. » L'adresse n'est acquise
qu'à l'Ack, et seulement pour la durée du bail. Entre l'Offer et l'Ack, le serveur ne fait
que la réserver, et un autre serveur peut avoir proposé autre chose. Un client qui
utiliserait l'adresse dès l'Offer risquerait un doublon.

## Relances probables

- **Pourquoi des machines gardent-elles leur ancienne adresse après un changement de
  plage ?** Parce qu'elles renouvellent leur bail à T1 auprès du même serveur, qui le leur
  accorde tant qu'il est valide. Il faut raccourcir le bail avant la bascule, ou attendre
  son expiration.
- **Comment IPv6 fait-il sans DHCP ?** Par les annonces de routeur et SLAAC, sans
  serveur qui retienne les baux, comme le montre [[adr-ipv6-autoconfig]].
- **Que vérifie le client après l'Ack ?** La RFC 2131 lui recommande de sonder l'adresse
  par ARP et d'envoyer un DHCPDECLINE si elle répond déjà, ce qui signale un doublon au
  serveur.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc2131.html#section-3.1 — RFC 2131, section 3.1 « Client-server interaction - allocating a network address » : les quatre messages, la diffusion du Request et la sonde ICMP facultative du serveur avant l'offre.
- #link https://www.rfc-editor.org/rfc/rfc2131.html#section-4.3.1 — RFC 2131, section 4.3.1 « DHCPDISCOVER message » : le choix de la plage selon l'interface de réception ou le champ `giaddr` du relais.
- #link https://www.rfc-editor.org/rfc/rfc2131.html#section-4.4.5 — RFC 2131, section 4.4.5 « Reacquisition and expiration » : T1 à la moitié du bail et T2 aux sept huitièmes par défaut.
- #link https://www.rfc-editor.org/rfc/rfc3046.html#section-2.0 — RFC 3046, section 2.0 « Relay Agent Information Option » : l'option 82 ajoutée par le relais.
- #link https://thekelleys.org.uk/dnsmasq/docs/dnsmasq-man.html — dnsmasq(8) : `--dhcp-range`, `--dhcp-option`, et `--no-ping`, qui désactive la vérification par ping faite par défaut avant d'attribuer une adresse.
