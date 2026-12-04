---
id: vpn-ipsec
titre: "IPsec : que font IKE et ESP, et quelle différence entre mode tunnel et mode transport ?"
niveau: 3
tags: [ipsec, ike, esp, xfrm]
verifie: labo
---

## Ce que l'intervieweur cherche

IPsec reste le VPN des équipements réseau et des clouds : tout VPN géré d'AWS, de Google
ou d'Azure en parle. Le jury vérifie que tu sépares le plan de contrôle, IKE, qui négocie
les clés, du plan de données, ESP, qui chiffre les paquets dans le noyau. La réponse qui
inquiète mélange les deux, ou parle de « phase 1 et phase 2 » sans savoir ce qu'elles
produisent.

## Réponse en 30 secondes

IPsec a deux étages. IKE, Internet Key Exchange, tourne en espace utilisateur sur UDP 500 :
dans sa version 2, l'échange `IKE_SA_INIT` négocie les algorithmes et fait un
Diffie-Hellman, puis `IKE_AUTH` authentifie les deux pairs et crée la première Child SA.
Une SA, association de sécurité, est un jeu de clés et d'algorithmes pour un sens du
trafic, repéré par un numéro de 32 bits, le SPI. ESP, le protocole IP 50, chiffre et
authentifie ensuite chaque paquet dans le noyau. En mode tunnel, ESP emballe le paquet IP
entier dans un nouvel en-tête, c'est le cas des VPN entre passerelles ; en mode transport,
il protège seulement la charge du paquet d'origine, entre deux hôtes.

## Comprendre

Le moyen le plus direct de voir ESP est de se passer d'IKE. Sur deux routeurs de test, on
pose à la main, avec `ip xfrm`, deux SA en mode tunnel : l'une de 192.0.2.1 vers 192.0.2.2
avec le SPI `0x1001`, l'autre en sens inverse avec le SPI `0x2002`, chiffrées en AES-GCM.
On ajoute des politiques qui disent « ce qui va de 10.9.1.0/24 vers 10.9.2.0/24 doit
passer par cette SA ». Il n'y a ni interface de tunnel ni route spéciale : la table de
routage envoie 10.9.2.0/24 vers 192.0.2.2 en clair, et c'est la politique qui intercepte le
paquet pour le chiffrer.

```diagram
type: sequence
caption: IKEv2 crée les SA en deux allers-retours sur UDP 500, puis le noyau chiffre les données en ESP. Les deux SA d'une Child SA ont chacune leur SPI.
actors: [passerelle A, passerelle B]
steps:
  - passerelle A -> passerelle B: IKE_SA_INIT, algorithmes, KE, nonce
  - passerelle B --> passerelle A: IKE_SA_INIT, choix, KE, nonce
  - note passerelle A: clés de l'IKE SA dérivées
  - passerelle A -> passerelle B: IKE_AUTH chiffré, identité, AUTH
  - passerelle B --> passerelle A: IKE_AUTH, identité, AUTH, Child SA
  - == le noyau prend le relais ==
  - passerelle A => passerelle B: ESP, SPI 0x1001
  - passerelle B --> passerelle A: ESP, SPI 0x2002
```

La capture du transit montre le résultat. Le ping de 84 octets devient un paquet de
protocole ESP de 140 octets, et `tcpdump` ne peut plus rien décoder au-delà du SPI et du
numéro de séquence. Le compte tombe juste : 20 octets d'IP extérieur, 8 d'en-tête ESP pour
le SPI et la séquence, 8 de vecteur d'initialisation propre à GCM, 84 de paquet d'origine,
2 octets de bourrage et 2 de remorque pour atteindre un multiple de 4, et 16 de valeur
de contrôle d'intégrité. Le numéro de séquence sert à refuser les paquets rejoués.

En production, personne ne pose les SA à la main, parce qu'il faudrait partager les clés
d'avance et ne jamais les changer. C'est le travail d'IKE, qu'implémente par exemple
strongSwan. Le premier échange, `IKE_SA_INIT`, se fait en clair : les pairs choisissent les
algorithmes et font un Diffie-Hellman, ce qui leur donne une clé commune sans l'avoir
transmise. Le second, `IKE_AUTH`, est déjà chiffré par cette clé : chaque pair prouve son
identité par certificat ou clé partagée, et les deux s'accordent sur les sélecteurs de
trafic et sur la première Child SA. IKE installe alors les SA dans le noyau, exactement
celles qu'on a posées à la main, et les renouvelle avant expiration avec des échanges
`CREATE_CHILD_SA`. IKEv1 appelait ces étapes phase 1 et phase 2.

Le mode change ce qu'ESP emballe. En mode tunnel, celui de la démonstration, le paquet
d'origine entier, avec ses adresses 10.9.x, devient la charge chiffrée, et l'en-tête
extérieur porte les adresses des passerelles. En mode transport, ESP s'insère entre
l'en-tête IP d'origine et sa charge : les adresses restent celles des deux hôtes, et rien
n'est ajouté devant. Le transport sert entre deux machines qui se parlent directement, ou
pour protéger un tunnel GRE déjà construit.

## Vérifie-le toi-même

Ces commandes modifient le noyau : uniquement dans tes netns de test. Sur chaque routeur,
pose les deux SA avec la même clé, ici dans la variable `K`.

```bash
sudo ip netns exec ch09-r1 ip xfrm state add src 192.0.2.1 dst 192.0.2.2 proto esp spi 0x00001001 mode tunnel aead 'rfc4106(gcm(aes))' "$K" 128
```

- `ip netns exec ch09-r1` : exécute dans le routeur de test `ch09-r1`.
- `ip xfrm state add` : ajoute une SA dans la base du noyau.
- `src 192.0.2.1 dst 192.0.2.2` : les extrémités de la SA, donc de l'en-tête extérieur.
- `proto esp` : le protocole IPsec utilisé.
- `spi 0x00001001` : l'index qui identifie cette SA à la réception.
- `mode tunnel` : emballe le paquet entier dans un nouvel en-tête IP.
- `aead 'rfc4106(gcm(aes))' "$K" 128` : chiffrement authentifié AES-GCM, la clé de 20 octets, dont 4 de sel, et un contrôle d'intégrité de 128 bits.

Ajoute ensuite la politique de sortie sur `ch09-r1`.

```bash
sudo ip netns exec ch09-r1 ip xfrm policy add src 10.9.1.0/24 dst 10.9.2.0/24 dir out tmpl src 192.0.2.1 dst 192.0.2.2 proto esp mode tunnel
```

- `ip netns exec ch09-r1` : exécute dans `ch09-r1`.
- `ip xfrm policy add` : ajoute une politique dans la base des politiques de sécurité.
- `src 10.9.1.0/24 dst 10.9.2.0/24` : le trafic concerné, les sélecteurs.
- `dir out` : s'applique aux paquets sortants ; `dir fwd` vise les paquets reçus puis routés.
- `tmpl src 192.0.2.1 dst 192.0.2.2 proto esp mode tunnel` : le modèle de SA à utiliser pour ce trafic.

Complète avec la SA retour, les politiques symétriques sur `ch09-r2` et une route
ordinaire vers le LAN d'en face via 192.0.2.2. Prédis la taille du paquet ESP pour un ping
de 84 octets, puis capture.

```bash
sudo ip netns exec ch09-r1 tcpdump -n -i wan -c2 -v esp
```

- `ip netns exec ch09-r1` : exécute dans `ch09-r1`.
- `-n` : sans résolution de noms.
- `-i wan` : l'interface de transit.
- `-c2` : deux paquets.
- `-v` : affiche le protocole et la longueur de l'en-tête IP.
- `esp` : ne garde que le protocole IP 50.

```console
03:52:52.050088 IP (tos 0x0, ttl 64, id 0, offset 0, flags [DF], proto ESP (50), length 140)
    192.0.2.1 > 192.0.2.2: ESP(spi=0x00001001,seq=0x2), length 120
03:52:52.050132 IP (tos 0x0, ttl 64, id 59872, offset 0, flags [none], proto ESP (50), length 140)
    192.0.2.2 > 192.0.2.1: ESP(spi=0x00002002,seq=0x2), length 120
```

Chaque sens a son SPI. La SA se lit avec `ip xfrm state`, ici côté `ch09-r1`, clé masquée.
La ligne `replay-window 0` dit que cette SA posée à la main ne contrôle pas le rejeu :
il faudrait l'option `replay-window` d'`ip xfrm state add`, qu'IKE règle de lui-même.

```console
src 192.0.2.1 dst 192.0.2.2
	proto esp spi 0x00001001 reqid 0 mode tunnel
	replay-window 0 
	aead rfc4106(gcm(aes)) <clé> 128
	lastused 2026-12-04 03:52:43
	anti-replay context: seq 0x0, oseq 0x1, bitmap 0x00000000
```

## Idée reçue

« IPsec, c'est un port à ouvrir. » IKE utilise UDP 500, et 4500 derrière un NAT, mais ESP
est un protocole IP sans port, le numéro 50 : un pare-feu qui n'ouvre que des ports UDP
laisse passer la négociation et bloque les données. Le tunnel semble monté et rien ne passe.

## Relances probables

**Pourquoi deux SA et pas une ?** Une SA ne sert qu'un sens ; une Child SA en contient
deux, une par sens, chacune avec son SPI, qui sert au récepteur à retrouver la bonne SA.

**Qu'est-ce qu'un VPN IPsec « basé sur les routes » ?** Au lieu de politiques par
sélecteurs, on crée une interface virtuelle et on route vers elle, comme pour WireGuard ;
c'est ce que font les VPN gérés du cloud avec BGP, voir [[vpn-routage-dynamique-tunnels]].

**Que se passe-t-il derrière un NAT ?** IKE détecte le NAT et emballe ESP dans UDP 4500,
voir [[vpn-nat-traversal]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc7296.html#section-1.2 — RFC 7296, IKEv2, section 1.2 : `IKE_SA_INIT` négocie les algorithmes, les nonces et un Diffie-Hellman ; `IKE_AUTH` authentifie, échange les identités et crée la première Child SA.
- #link https://www.rfc-editor.org/rfc/rfc7296.html#section-1.3 — RFC 7296, section 1.3 : l'échange `CREATE_CHILD_SA` crée et renouvelle les Child SA.
- #link https://www.rfc-editor.org/rfc/rfc4303.html#section-2 — RFC 4303, ESP, section 2 : SPI de 32 bits, numéro de séquence contre le rejeu, bourrage, remorque et valeur de contrôle d'intégrité.
- #link https://www.rfc-editor.org/rfc/rfc4106.html#section-3 — RFC 4106, GCM in IPsec ESP, section 3 : vecteur d'initialisation de 8 octets ; section 8.1 : clé suivie d'un sel de 4 octets.
- #link https://www.rfc-editor.org/rfc/rfc4301.html#section-4.1 — RFC 4301, Security Architecture for IP, section 4.1 : une SA est unidirectionnelle ; modes transport et tunnel.
- #link https://man7.org/linux/man-pages/man8/ip-xfrm.8.html — ip-xfrm(8) : `ip xfrm state` et `ip xfrm policy`, options `spi`, `mode`, `aead`, `dir` et `tmpl`.
- #link https://www.iana.org/assignments/protocol-numbers/protocol-numbers.xhtml — IANA, Assigned Internet Protocol Numbers : ESP est le protocole 50.
