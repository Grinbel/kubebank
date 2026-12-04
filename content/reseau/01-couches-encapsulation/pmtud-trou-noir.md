---
id: cou-pmtud-trou-noir
titre: "Qu'est-ce qu'un trou noir PMTUD, et comment le reconnaître ?"
niveau: 3
tags: [pmtud, mtu, icmp, mss]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est une panne classique des VPN, des tunnels et des pare-feu trop zélés, et le jury veut
savoir si tu reconnais sa signature : la connexion s'établit, les petites requêtes
passent, les gros transferts restent bloqués. Il attend la cause, un ICMP filtré, et au
moins deux remèdes. Répondre « il faut ouvrir le pare-feu » sans dire quel ICMP montre
qu'on n'a pas compris le mécanisme.

## Réponse en 30 secondes

La découverte du MTU de chemin, PMTUD, repose sur un message : quand un paquet marqué DF
est trop gros pour un lien, le routeur le jette et renvoie un ICMP « fragmentation needed »
avec la MTU du lien. Si un pare-feu filtre cet ICMP, la source ne l'apprend jamais et
réémet sans fin le même gros paquet : c'est le trou noir. La signature est nette : la
poignée de main TCP passe, une petite page s'affiche, un gros fichier ou une réponse
volumineuse reste bloqué. Les remèdes sont de laisser passer l'ICMP nécessaire, de réduire
le MSS des SYN sur le routeur, ou d'activer le sondage de MTU par la couche transport.

## Comprendre

Le cas concret se monte en trois gestes. On baisse à 1 400 octets la MTU du lien entre
`sb-r1` et `sb-r2`, puis on empêche `sb-r2` d'émettre tout ICMP « destination unreachable ».
Depuis `sb-a1`, `curl` récupère sans peine une petite page de 8 octets sur `sb-b1`, mais le
fichier de 200 000 octets ne vient pas : au bout de 5 secondes, `curl` abandonne avec zéro
octet reçu. Avant le blocage, le même téléchargement prenait une milliseconde.

```diagram
type: sequence
caption: Le SYN et la petite requête passent ; les segments pleins de sb-b1 sont jetés par sb-r2, et l'ICMP qui l'aurait signalé n'est jamais émis.
actors: [sb-a1, sb-r1, sb-r2, sb-b1]
steps:
  - "sb-a1 -> sb-b1: SYN, mss 1460"
  - "sb-b1 --> sb-a1: SYN-ACK, mss 1460"
  - "sb-a1 -> sb-b1: GET /gros.bin, 81 octets"
  - "sb-b1 -> sb-r2: segment de 1 500 octets, DF"
  - "note sb-r2: lien vers sb-r1 : MTU 1 400"
  - "sb-r2 -> sb-r2: jette ; ICMP 3/4 filtré"
  - "sb-b1 -> sb-r2: retransmet, toujours 1 500"
  - "== curl abandonne au bout de 5 s =="
```

Le mécanisme se lit dans le schéma. La poignée de main passe, parce que les segments SYN
sont minuscules. La requête `GET` aussi, pour la même raison. Le serveur répond alors avec
des segments pleins, calés sur le MSS de 1 460 octets annoncé par `sb-a1`, donc des
paquets IP de 1 500 octets marqués DF. Le routeur `sb-r2` doit les envoyer sur un lien de
1 400 octets : il n'a pas le droit de les découper, il les jette, et l'ICMP qui aurait
prévenu `sb-b1` ne part jamais. `sb-b1` ne voit qu'un silence, qu'il interprète comme une
perte : il retransmet le même segment, de plus en plus lentement.

L'état du socket côté serveur raconte la même histoire. `ss -tni` y montre `pmtu:1500`,
puisque `sb-b1` n'a rien appris, un délai de retransmission `rto:3216` qui a déjà doublé
quatre fois (`backoff:4`), une fenêtre de congestion tombée à `cwnd:1` et `lost:11`. Le
compteur de la règle de `sb-r2` confirme que 7 ICMP ont été jetés. Dans la vraie vie, la
règle fautive est un pare-feu qui bloque « tout ICMP » par principe, ou un lien de tunnel
dont personne n'a ajusté la MTU.

Trois remèdes existent. Le premier est de laisser passer l'ICMP « fragmentation needed »,
type 3 code 4 en IPv4, et « Packet Too Big » en IPv6 ; c'est la seule correction de la
cause. Le deuxième, le MSS clamping, contourne la cause pour TCP : le routeur réécrit
l'option MSS des SYN qui le traversent d'après la MTU de sa route de sortie, et les deux
hôtes n'envoient plus de segments trop gros. Sur `sb-r1`, la règle nftables
`tcp flags syn tcp option maxseg size set rt mtu` fait passer le MSS du SYN à 1 360, et le
fichier arrive aussitôt. Le troisième est le sondage de MTU par la couche transport,
PLPMTUD, décrit par la RFC 4821 pour TCP puis par la RFC 8899 pour les transports en
datagrammes : l'émetteur teste lui-même des tailles croissantes sans compter sur l'ICMP.
Sous Linux, il se règle par `net.ipv4.tcp_mtu_probing`, qui vaut 0, désactivé, dans un
espace de noms neuf.

## Vérifie-le toi-même

Ces commandes modifient deux routeurs de ton labo ; la fin de la section les remet en état.
Démarre d'abord un serveur web dans `sb-b1`, avec une petite page et un gros fichier.

```bash
mkdir -p /tmp/sb-www && echo bonjour > /tmp/sb-www/index.html && head -c 200000 /dev/urandom > /tmp/sb-www/gros.bin
sudo ip netns exec sb-b1 python3 -m http.server 80 --bind 10.2.0.10 -d /tmp/sb-www
```

- `mkdir -p` : crée le dossier sans erreur s'il existe déjà.
- `head -c 200000 /dev/urandom` : écrit 200 000 octets aléatoires.
- `-m http.server` : le serveur web livré avec Python, sur le port `80`.
- `--bind 10.2.0.10` : écoute seulement sur cette adresse.
- `-d /tmp/sb-www` : sert ce dossier.

Dans un autre terminal, baisse la MTU du lien de transit et bloque l'ICMP émis par `sb-r2`.

```bash
sudo ip netns exec sb-r1 ip link set to-r2 mtu 1400
sudo ip netns exec sb-r2 ip link set to-r1 mtu 1400
sudo ip netns exec sb-r2 nft add table ip filtre
sudo ip netns exec sb-r2 nft add chain ip filtre sortie '{ type filter hook output priority filter; policy accept; }'
sudo ip netns exec sb-r2 nft add rule ip filtre sortie icmp type destination-unreachable counter drop
```

- `link set ... mtu 1400` : règle la MTU de l'interface à 1 400 octets.
- `add table ip filtre` : crée une table nftables `filtre` pour IPv4.
- `add chain ... hook output` : crée une chaîne qui voit les paquets émis par `sb-r2`
  lui-même ; `policy accept` laisse passer tout ce qu'aucune règle ne jette.
- `icmp type destination-unreachable` : vise les ICMP de type 3, dont le code 4.
- `counter drop` : compte puis jette les paquets visés.

Télécharge la petite page, puis le gros fichier. Prédis lequel échoue.

```bash
sudo ip netns exec sb-a1 curl -s -o /dev/null --max-time 5 -w "%{http_code} %{size_download} %{time_total}\n" http://10.2.0.10/gros.bin
```

- `-s` : mode silencieux.
- `-o /dev/null` : jette le contenu reçu.
- `--max-time 5` : abandonne au bout de 5 secondes.
- `-w "..."` : affiche à la fin le code HTTP, le nombre d'octets reçus et la durée.

```console
200 0 5.002239
```

Le code 200 est arrivé, dans l'en-tête de réponse assez petit pour passer, mais aucun
octet du fichier. La même commande sur `http://10.2.0.10/` affiche `200 8` sans attendre.
Le compteur de la règle montre les ICMP jetés.

```bash
sudo ip netns exec sb-r2 nft list chain ip filtre sortie
```

- `list chain ip filtre sortie` : affiche la chaîne et ses compteurs.

```console
table ip filtre {
	chain sortie {
		type filter hook output priority filter; policy accept;
		icmp type destination-unreachable counter packets 7 bytes 4032 drop
	}
}
```

Pose maintenant le MSS clamping sur `sb-r1`, dont la route vers `sb-b1` a une MTU de 1 400.

```bash
sudo ip netns exec sb-r1 nft add table ip mangle
sudo ip netns exec sb-r1 nft add chain ip mangle clamp '{ type filter hook forward priority mangle; policy accept; }'
sudo ip netns exec sb-r1 nft add rule ip mangle clamp tcp flags syn tcp option maxseg size set rt mtu
```

- `hook forward` : la chaîne voit les paquets qui traversent le routeur.
- `priority mangle` : la place parmi les chaînes qui modifient les paquets.
- `tcp flags syn` : vise les segments dont le drapeau SYN est levé.
- `tcp option maxseg size set rt mtu` : réécrit l'option MSS d'après la MTU de la route de
  sortie, moins les en-têtes.

```bash
sudo ip netns exec sb-a1 curl -s -o /dev/null --max-time 5 -w "%{http_code} %{size_download} %{time_total}\n" http://10.2.0.10/gros.bin
```

- Mêmes options que plus haut.

```console
200 200000 0.001443
```

Une capture sur `sb-b1` pendant ce téléchargement montre le SYN reçu avec `options [mss
1360,sackOK,...]` : 1 400 moins 40 octets d'en-têtes. Remets enfin le labo en état et
arrête le serveur avec Ctrl+C.

```bash
sudo ip netns exec sb-r1 nft delete table ip mangle
sudo ip netns exec sb-r2 nft delete table ip filtre
sudo ip netns exec sb-r1 ip link set to-r2 mtu 1500
sudo ip netns exec sb-r2 ip link set to-r1 mtu 1500
```

- `delete table` : supprime la table et toutes ses chaînes et règles.
- `mtu 1500` : rend au lien sa MTU d'origine.

## Idée reçue

« L'ICMP ne sert qu'au ping, on peut le bloquer sans risque. » Bloquer les demandes d'écho
est un choix défendable ; bloquer les messages d'erreur casse la découverte du MTU de
chemin, et en IPv6 la RFC 4890 demande explicitement de laisser passer « Packet Too Big ».
Un pare-feu bien réglé filtre l'ICMP par type, pas en bloc.

## Relances probables

- **Pourquoi la poignée de main TCP réussit-elle ?** Parce que les segments SYN et ACK
  font une soixantaine d'octets, bien sous n'importe quelle MTU. Seuls les paquets pleins
  dépassent la MTU du lien étroit.
- **Où poses-tu le MSS clamping ?** Sur le routeur qui connaît le lien étroit, souvent la
  passerelle VPN, pour les SYN qui sortent vers le tunnel et ceux qui en reviennent. Il ne
  protège que TCP ; UDP, et donc QUIC, doit gérer sa taille autrement.
- **Comment trouves-tu la MTU d'un chemin à la main ?** En envoyant des `ping -M do -s
  <taille>` de plus en plus gros jusqu'à l'échec, comme dans [[cou-fragmentation]]. La
  différence entre MTU et MSS est dans [[cou-mtu-mss]].

## Ce qui distingue une réponse senior

Le senior cite la signature avant la cause : « ça marche pour les petites réponses et ça
bloque pour les grosses, donc je pense à la MTU ». Il sait que le MSS clamping ne fait que
contourner le problème pour TCP et qu'il faut quand même corriger le filtrage ICMP ou la
MTU du tunnel. Il mentionne que les réseaux en overlay des conteneurs et les VPN ajoutent
des en-têtes, et que la MTU de leurs interfaces doit être réduite d'autant.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1191.html — RFC 1191, « Path MTU Discovery » : la découverte du MTU de chemin par le bit DF et le message ICMP « fragmentation needed ».
- #link https://www.rfc-editor.org/rfc/rfc4821.html — RFC 4821, « Packetization Layer Path MTU Discovery » : le sondage de MTU par TCP, sans dépendre de l'ICMP, et la détection des trous noirs.
- #link https://www.rfc-editor.org/rfc/rfc8899.html — RFC 8899, « Packetization Layer Path MTU Discovery for Datagram Transports » : la même méthode pour les transports en datagrammes, et la définition d'un trou noir.
- #link https://www.rfc-editor.org/rfc/rfc4890.html#section-4.3.1 — RFC 4890, section 4.3.1 « Traffic That Must Not Be Dropped » : Packet Too Big fait partie des messages ICMPv6 qu'un pare-feu ne doit pas jeter.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_mtu_probing` : 0 désactivé, 1 activé après détection d'un trou noir, 2 toujours actif.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8) : l'expression `tcp option maxseg size set rt mtu`, qui règle le MSS d'après la route.
