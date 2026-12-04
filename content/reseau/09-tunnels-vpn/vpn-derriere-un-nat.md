---
id: vpn-nat-traversal
titre: "Un VPN derrière un NAT : qu'est-ce qui casse, et quelles sont les parades ?"
niveau: 3
tags: [nat, wireguard, ipsec, conntrack]
verifie: labo
---

## Ce que l'intervieweur cherche

Presque tous les postes nomades et beaucoup de sites sont derrière un NAT. Le jury vérifie
que tu sais ce qu'un NAT garde en mémoire, pourquoi cette mémoire expire, et ce que chaque
VPN fait pour survivre. La réponse qui inquiète dit « ça marche dans un sens mais pas dans
l'autre » sans pouvoir l'expliquer.

## Réponse en 30 secondes

Un NAT réécrit l'adresse et le port source des paquets sortants, et il garde une entrée
de traduction pour laisser passer les réponses. Ce mécanisme casse les VPN de deux façons.
ESP, le protocole de chiffrement d'IPsec, n'a pas de port, donc un NAT ne sait pas le
traduire proprement : IPsec détecte le NAT pendant IKE et passe tout en UDP 4500, c'est
NAT-T. Ensuite, l'entrée de traduction expire après un silence, souvent 30 secondes à
deux minutes, et le pair extérieur ne peut plus joindre celui de l'intérieur. La parade
est un keepalive : 25 secondes en persistent keepalive pour WireGuard, 20 secondes par
défaut pour NAT-T.

## Comprendre

Le laboratoire de test place un client WireGuard, `ch09-c`, d'adresse privée 10.9.3.2,
derrière un routeur `ch09-nat` qui masque tout ce qui sort derrière son adresse
198.51.100.2. Le concentrateur `ch09-r2`, d'adresse 198.51.100.1, ne connaît pas
l'endpoint du client : il n'a que sa clé publique. Le client pingue le concentrateur et
tout fonctionne. `ch09-r2` a appris l'endpoint 198.51.100.2:35590, c'est-à-dire l'adresse
du NAT et le port de la traduction, pas l'adresse réelle du client.

```diagram
type: blocks
caption: Le concentrateur ne voit que l'adresse du NAT. Sans paquet sortant régulier, l'entrée conntrack expire et le chemin retour disparaît.
nodes:
  - {id: c, label: client ch09-c, sub: "10.9.3.2:35590, wg0 10.9.0.3", at: [1, 1]}
  - {id: nat, label: ch09-nat, sub: "masquerade vers 198.51.100.2", at: [2, 1], style: accent}
  - {id: r2, label: concentrateur ch09-r2, sub: "198.51.100.1:51820", at: [3, 1]}
  - {id: ct, label: entrée conntrack, sub: "UDP, 30 s puis 120 s si ASSURED", at: [2, 2], style: store}
edges:
  - c -> nat: UDP vers 51820
  - nat -> r2: source 198.51.100.2:35590
  - nat -- ct
  - r2 --> nat: retour si l'entrée vit
```

Le NAT garde l'état dans sa table de suivi des connexions, conntrack. Juste après le
premier échange, l'entrée UDP a 29 secondes à vivre : c'est le délai par défaut
`nf_conntrack_udp_timeout` de 30 secondes. Quand l'échange se prolonge au-delà de quelques
secondes avec des paquets dans les deux sens, l'entrée devient `[ASSURED]` et passe au délai de flux,
`nf_conntrack_udp_timeout_stream`, de 120 secondes. Les box et les NAT de fournisseurs
ont leurs propres délais, souvent plus courts, et tu ne les connais pas à l'avance.

Le test de panne coupe le keepalive et laisse le tunnel inactif deux minutes et demie. La
table conntrack du NAT est alors vide, et un ping du concentrateur vers le client se perd :
`ch09-r2` envoie toujours à 198.51.100.2:35590, mais le NAT n'a plus d'entrée et jette le
paquet. Le tunnel se rétablit seulement quand le client émet de nouveau. C'est le symptôme
classique : le nomade joint le serveur, mais le serveur ne joint plus le nomade.

WireGuard règle ce cas par deux mécanismes. L'endpoint d'un pair suit l'adresse source du
dernier paquet authentifié, donc un client qui change de NAT ou de réseau est retrouvé dès
son premier paquet. L'option `persistent-keepalive` fait envoyer un paquet authentifié vide
à intervalle fixe ; la page de manuel de `wg` suggère 25 secondes pour un pair derrière un
NAT. Avec ce réglage, l'entrée conntrack du test est restée vivante, à 115 secondes, et le
concentrateur a joint le client.

IPsec a un problème de plus. ESP est le protocole IP 50, sans numéro de port, donc un NAT ne
peut pas distinguer deux clients derrière la même adresse ; le RFC de IKEv2 juge la
traduction des paquets ESP et AH heuristique et peu fiable. IKEv2 détecte le NAT avec des hachages d'adresses et
de ports échangés pendant `IKE_SA_INIT`. S'il en trouve un, les pairs basculent IKE sur le
port UDP 4500 et emballent ESP dans ce même UDP, selon le RFC 3948. Le keepalive NAT-T est
un datagramme d'un octet, 0xFF, envoyé après 20 secondes sans trafic par défaut.

## Vérifie-le toi-même

Prédis l'endpoint que le concentrateur a appris pour le client derrière le NAT, puis lis-le.

```bash
sudo ip netns exec ch09-r2 wg show wg0 endpoints
```

- `ip netns exec ch09-r2` : exécute dans le netns du concentrateur de test.
- `wg show wg0 endpoints` : n'affiche que le point de terminaison connu de chaque pair.

```console
<clé publique de r1>	192.0.2.1:51820
<clé publique de c>	198.51.100.2:35590
```

Lis l'entrée de traduction dans le NAT et les délais qui la gouvernent.

```bash
sudo ip netns exec ch09-nat conntrack -L -p udp
```

- `ip netns exec ch09-nat` : exécute dans le routeur NAT de test.
- `-L` : liste les entrées de la table de suivi des connexions.
- `-p udp` : ne garde que les entrées UDP.

```console
udp      17 29 src=10.9.3.2 dst=198.51.100.1 sport=35590 dport=51820 src=198.51.100.1 dst=198.51.100.2 sport=51820 dport=35590 mark=0 use=1
```

```bash
sudo ip netns exec ch09-nat sysctl net.netfilter.nf_conntrack_udp_timeout net.netfilter.nf_conntrack_udp_timeout_stream
```

- `ip netns exec ch09-nat` : lit les valeurs propres à ce netns.
- `sysctl` suivi de deux noms : affiche ces deux paramètres du noyau.

```console
net.netfilter.nf_conntrack_udp_timeout = 30
net.netfilter.nf_conntrack_udp_timeout_stream = 120
```

Coupe le keepalive du client avec `wg set wg0 peer <clé de r2> persistent-keepalive off`,
attends deux minutes et demie sans trafic, puis relis la table et pingue le client depuis le
concentrateur. La marge couvre les 120 secondes du délai de flux et le keepalive passif
que WireGuard émet 10 secondes après le dernier paquet reçu.

```bash
sudo ip netns exec ch09-r2 ping -c2 -W1 10.9.0.3
```

- `ip netns exec ch09-r2` : exécute depuis le concentrateur.
- `-c2` : deux requêtes.
- `-W1` : une seconde d'attente au plus pour chacune.

```console
conntrack v1.4.8 (conntrack-tools): 0 flow entries have been shown.
PING 10.9.0.3 (10.9.0.3) 56(84) bytes of data.

--- 10.9.0.3 ping statistics ---
2 packets transmitted, 0 received, 100% packet loss, time 1036ms
```

La table est vide, donc le NAT jette le paquet du concentrateur. Avec `persistent-keepalive
25`, la même attente laisse l'entrée en place :

```console
udp      17 115 src=10.9.3.2 dst=198.51.100.1 sport=35590 dport=51820 src=198.51.100.1 dst=198.51.100.2 sport=51820 dport=35590 [ASSURED] mark=0 use=1
2 packets transmitted, 2 received, 0% packet loss, time 1036ms
```

Le labo partagé utilise le même réglage : `sb-inet` envoie un keepalive à `sb-gw` toutes
les 25 secondes, ce que montre `wg show wg0 persistent-keepalive` dans `sb-inet`.

## Idée reçue

« Il suffit d'ouvrir le port côté serveur. » Le problème n'est pas l'entrée du serveur
mais le retour vers un client dont seul le NAT connaît l'adresse. Aucune règle côté serveur
ne recrée une traduction expirée ; seul un paquet sortant du client le peut.

## Relances probables

**Pourquoi 25 secondes et pas 60 ?** Parce que beaucoup de NAT oublient une traduction UDP
en 30 secondes ; 25 reste en dessous du délai court le plus courant, au prix d'un petit
paquet par intervalle.

**Que se passe-t-il quand les deux pairs sont derrière un NAT ?** Aucun ne peut joindre
l'autre en premier ; il faut un pair public qui relaie, ou une technique de perçage
coordonnée par un tiers, hors du protocole WireGuard lui-même.

**Pourquoi IPsec utilise-t-il UDP 500 puis 4500 ?** IKE commence sur 500 ; s'il détecte un
NAT, il passe sur 4500 où IKE et ESP partagent le même flux UDP, voir [[vpn-ipsec]].

## Sources

- #link https://github.com/WireGuard/wireguard-tools/blob/master/src/man/wg.8 — wg(8), option `persistent-keepalive` : paquet authentifié vide pour garder valide une traduction NAT, 25 secondes suggérées, désactivé par défaut.
- #link https://www.wireguard.com/papers/wireguard.pdf — Livre blanc WireGuard, section 2.1 : l'endpoint d'un pair est mis à jour à l'adresse source du dernier paquet authentifié ; sections 6.1 et 6.5 : keepalive passif envoyé après Keepalive-Timeout, 10 s.
- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack sysctl : `nf_conntrack_udp_timeout` vaut 30 s par défaut, `nf_conntrack_udp_timeout_stream` 120 s pour un flux UDP détecté.
- #link https://www.rfc-editor.org/rfc/rfc3948.html#section-2.3 — RFC 3948, UDP Encapsulation of IPsec ESP Packets, section 2.3 : le keepalive NAT est un octet 0xFF ; section 4 : envoyé après 20 secondes sans trafic par défaut.
- #link https://www.rfc-editor.org/rfc/rfc7296.html#section-2.23 — RFC 7296, IKEv2, section 2.23 : détection du NAT par NAT_DETECTION_SOURCE_IP et NAT_DETECTION_DESTINATION_IP, traduction des paquets ESP et AH jugée heuristique et peu fiable, passage sur le port UDP 4500.
