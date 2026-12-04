---
id: rte-ip-forward
titre: "Qu'est-ce qui transforme une machine Linux en routeur ?"
niveau: 2
tags: [routage, sysctl, ip-forward, netns]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend le paramètre exact, `net.ipv4.ip_forward`, et ce qu'il fait réellement
d'un paquet qui ne vous est pas destiné. Il vérifie aussi que tu sais que le pare-feu a
son mot à dire, et que ce réglage vit dans un namespace réseau. Répondre « il faut
installer un logiciel de routage » montre une confusion entre transmettre et apprendre
des routes.

## Réponse en 30 secondes

Une machine Linux devient routeur quand elle accepte de transmettre les paquets qui ne
lui sont pas adressés, ce que commande le paramètre `net.ipv4.ip_forward`, à 0 par
défaut, et `net.ipv6.conf.all.forwarding` pour IPv6. À 0, un paquet reçu pour une autre
machine est jeté en silence, alors que la machine répond toujours à ses propres
adresses. À 1, le noyau consulte sa table de routage et réémet le paquet. Il faut
ensuite que le pare-feu laisse passer, dans la chaîne forward, et que la table contienne
les routes. Un démon comme FRR ne sert qu'à apprendre ces routes : il ne transmet rien
lui-même. Enfin, ce réglage est propre à chaque namespace réseau.

## Comprendre

Dans le laboratoire, `sb-r1` relie le LAN A au reste. Passe son `ip_forward` à 0 et lance
un ping de `sb-a1` vers `sb-b1` : 100 % de pertes, sans le moindre message d'erreur. Pourtant
`sb-a1` joint toujours 10.1.0.1, l'adresse de `sb-r1` sur son LAN, et même 10.0.12.1,
son adresse sur le lien vers `sb-r2`. Le routeur répond pour lui-même ; il refuse
seulement de relayer.

```diagram
type: blocks
caption: Le paquet pour une adresse locale est livré à la machine ; celui pour une autre adresse n'est relayé que si ip_forward vaut 1 et si la chaîne forward l'accepte.
nodes:
  - {id: in, label: paquet reçu, sub: "sur lana", at: [1, 1], style: ext}
  - {id: rt, label: décision de routage, sub: "table local puis main", at: [2, 1], style: accent}
  - {id: loc, label: livré à sb-r1, sub: "chaîne input", at: [3, 1]}
  - {id: fw, label: "ip_forward = 1 ?", sub: "sinon jeté", at: [2, 2]}
  - {id: fwd, label: chaîne forward, sub: "pare-feu", at: [3, 2]}
  - {id: out, label: réémis, sub: "vers to-r2", at: [4, 2], style: ext}
edges:
  - in -> rt
  - rt -> loc: adresse locale
  - rt -> fw: autre adresse
  - fw -> fwd: oui
  - fwd -> out: accept
```

Quand un paquet arrive, le noyau cherche d'abord sa destination dans la table `local`,
celle des adresses de la machine. S'il la trouve, le paquet est livré aux processus
locaux. Sinon, il s'agit d'un paquet à relayer, et le noyau vérifie que la transmission
est permise sur l'interface d'entrée. Si elle ne l'est pas, le paquet est jeté et le
compteur `IpInAddrErrors` augmente, parce que du point de vue d'un hôte, recevoir un
paquet pour une adresse qui n'est pas la sienne est une erreur d'adresse. Aucun message
ICMP ne part : le client attend jusqu'au délai d'expiration.

Ce comportement par défaut est voulu. Les exigences des hôtes, la RFC 1122, demandent
un interrupteur de la fonction de routage désactivé par défaut, et interdisent à un hôte
de devenir routeur parce qu'il a plusieurs interfaces : un serveur à deux cartes ne doit
pas devenir sans le savoir un pont entre un réseau public et un réseau privé.

Le paramètre a un effet de bord documenté : le modifier remet les autres réglages de
toutes les interfaces à leurs valeurs par défaut d'hôte ou de routeur. Sur le
laboratoire, passer `forwarding` à 0 sur un hôte a ainsi réactivé `accept_redirects`,
qui vaut vrai pour un hôte et faux pour un routeur.

Chaque namespace réseau a sa propre copie de ces paramètres, ce qui permet au
laboratoire d'avoir trois routeurs et cinq hôtes sur une seule machine. Mais la valeur
initiale d'un namespace neuf n'est pas toujours 0 : pour IPv4, elle est copiée depuis
l'hôte, tant que `net.core.devconf_inherit_init_net` vaut 0. Sur un hôte qui relaie
déjà, un namespace neuf naît donc avec `ip_forward` à 1 : c'est le cas de la machine du
laboratoire. Les conteneurs en sont la raison la plus courante, car leurs paquets
traversent l'hôte : la documentation de Kubernetes demande ainsi d'activer
`net.ipv4.ip_forward` sur chaque nœud.

La chaîne « Un ping d'un LAN à l'autre, saut par saut », dans l'onglet Chaînes, propose
la panne « Le routage est coupé sur sb-r2 (ip_forward = 0) », le même scénario sur
l'autre routeur.

## Vérifie-le toi-même

Coupe la transmission sur `sb-r1`. Prédis lesquels de ces trois pings répondent.

```bash
sudo ip netns exec sb-r1 sysctl -w net.ipv4.ip_forward=0
```

- `sudo ip netns exec sb-r1` : exécute dans le namespace du routeur `sb-r1`, en root.
- `sysctl -w net.ipv4.ip_forward=0` : écrit 0 dans le paramètre, pour ce namespace seulement.

```bash
sudo ip netns exec sb-a1 ping -c2 -W1 10.2.0.10
```

- `ping -c2` : deux requêtes d'écho ; `-W1` : une seconde d'attente au plus par réponse.

```console
PING 10.2.0.10 (10.2.0.10) 56(84) bytes of data.

--- 10.2.0.10 ping statistics ---
2 packets transmitted, 0 received, 100% packet loss, time 1035ms
```

Le même ping vers 10.1.0.1 puis vers 10.0.12.1 répond, parce que ces adresses
appartiennent à `sb-r1` :

```console
64 bytes from 10.1.0.1: icmp_seq=1 ttl=64 time=0.024 ms
64 bytes from 10.0.12.1: icmp_seq=1 ttl=64 time=0.015 ms
```

Lis les compteurs IP du routeur.

```bash
sudo ip netns exec sb-r1 nstat -az IpInAddrErrors IpForwDatagrams
```

- `nstat` : lit les compteurs réseau du noyau.
- `-az` : deux options réunies, `-a` et `-z`.
- `-a` : affiche les valeurs absolues depuis la création du namespace, pas l'écart depuis
  le dernier appel.
- `-z` : affiche aussi les compteurs à zéro.

```console
#kernel
IpInAddrErrors                  2                  0.0
IpForwDatagrams                 94                 0.0
```

Les deux requêtes jetées sont comptées dans `IpInAddrErrors`. `IpForwDatagrams` compte
les paquets relayés avant la coupure ; ton chiffre sera différent. Rétablis la transmission.

```bash
sudo ip netns exec sb-r1 sysctl -w net.ipv4.ip_forward=1
```

- `net.ipv4.ip_forward=1` : réactive la transmission entre interfaces.

## Idée reçue

« Activer `ip_forward` suffit pour qu'une machine route. » Il faut encore que le pare-feu
accepte les paquets dans la chaîne forward, que la table contienne une route vers la
destination, et que les machines de l'autre côté aient une route retour vers la source.
Le paramètre ouvre la porte ; il ne dit pas où aller.

## Relances probables

- **Où se règle-t-il de façon persistante ?** Dans un fichier lu au démarrage, comme
  `/etc/sysctl.d/*.conf`. `sysctl -w` ne modifie que le noyau en cours.
- **Que fait FRR ou BIRD, alors ?** Ils échangent des routes avec les voisins par OSPF ou
  BGP et les écrivent dans la table du noyau, qui transmet ; voir [[rte-ospf-bgp]].
- **Pourquoi les réponses ne reviennent-elles pas une fois `ip_forward` activé ?** La
  route retour manque souvent sur un autre routeur, voir [[rte-retour]].

## Sources

- #link https://docs.kernel.org/networking/ip-sysctl.html#proc-sys-net-ipv4-variables — IP Sysctl, `ip_forward` : transmission entre interfaces, 0 par défaut, et sa modification remet tous les paramètres à leurs valeurs d'hôte ou de routeur.
- #link https://docs.kernel.org/networking/ip-sysctl.html#ip-variables — IP Sysctl, `accept_redirects` : vrai pour un hôte, faux pour un routeur.
- #link https://docs.kernel.org/admin-guide/sysctl/net.html — Documentation for /proc/sys/net/, `devconf_inherit_init_net` : à 0, un nouveau namespace hérite des réglages IPv4 de l'hôte et remet les réglages IPv6 par défaut.
- #link https://www.rfc-editor.org/rfc/rfc1122.html#section-3 — RFC 1122, section 3.1 de la partie 3 : l'interrupteur de la fonction de passerelle doit être désactivé par défaut, et un hôte ne doit pas passer seul en mode passerelle parce qu'il a plusieurs interfaces.
- #link https://kubernetes.io/docs/setup/production-environment/container-runtimes/ — Container Runtimes, section des prérequis : activer `net.ipv4.ip_forward` sur chaque nœud.
- #link https://man7.org/linux/man-pages/man8/nstat.8.html — nstat(8) : options `-a` et `-z`.
