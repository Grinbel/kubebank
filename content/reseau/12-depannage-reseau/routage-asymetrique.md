---
id: dep-asymetrie
titre: "Pourquoi le routage asymétrique et un pare-feu avec état font-ils si mauvais ménage ?"
niveau: 4
tags: [depannage, routage, conntrack, rp-filter]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste une panne de production classique et sournoise : tout est routé, chaque
équipement semble sain, et pourtant les connexions TCP ne s'établissent pas. Il attend que
tu expliques pourquoi un pare-feu avec état, ou le filtrage du chemin de retour, jette un
paquet qui ne suit pas le même chemin que l'aller. La réponse qui inquiète ouvre le port
sur le pare-feu sans comprendre que le paquet est rejeté comme invalide.

## Réponse en 30 secondes

Le routage est asymétrique quand l'aller et le retour d'une connexion empruntent des chemins
différents. Ce n'est pas une erreur en soi, mais deux mécanismes le supportent mal. Un
pare-feu avec état suit chaque connexion à partir de son premier paquet : s'il ne voit que
le SYN-ACK, sans le SYN passé par un autre chemin, il ne connaît pas la connexion et le
classe invalide, donc le jette. Le filtrage du chemin de retour, `rp_filter` en mode strict
sous Linux, jette un paquet qui arrive par une interface autre que celle qui servirait à
lui répondre. Dans les deux cas, la correction consiste à rendre les chemins symétriques,
ou à placer le pare-feu là où passent les deux sens.

## Comprendre

Dans le laboratoire, ajoute un lien direct entre `sb-r2` et la passerelle `sb-gw`, et dis à
`sb-r2` de joindre le LAN A par ce lien. L'aller d'une connexion de `sb-a1` vers `sb-b1`
passe toujours par `sb-r1` puis `sb-r2`. Le retour, lui, part de `sb-r2` vers `sb-gw`, puis
revient à `sb-r1` par le lien `to-gw`. `ip route get` sur chaque routeur le confirme, et
curl reçoit `200` : sans filtre, l'asymétrie passe inaperçue.

```diagram
type: blocks
caption: Le SYN passe par r1 puis r2 ; le SYN-ACK revient par gw, qui n'a jamais vu le SYN.
nodes:
  - {id: a1, label: sb-a1, sub: "10.1.0.10", at: [1, 1], style: ext}
  - {id: r1, label: sb-r1, sub: "rp_filter", at: [2, 1]}
  - {id: r2, label: sb-r2, at: [3, 1]}
  - {id: b1, label: sb-b1, sub: "10.2.0.10:80", at: [4, 1]}
  - {id: gw, label: sb-gw, sub: "pare-feu avec état", at: [3, 2], style: accent}
edges:
  - a1 -> r1: SYN
  - r1 -> r2: SYN
  - r2 -> b1: SYN
  - r2 -> gw: SYN-ACK
  - gw --> r1: SYN-ACK par to-gw
```

Pose maintenant sur `sb-gw` un pare-feu avec état ordinaire : il accepte les paquets des
connexions établies et ceux qui viennent du LAN A, jette les invalides et tout le reste.
curl échoue après trois secondes. Une capture sur `sb-b1` montre le SYN arriver et le
SYN-ACK repartir, deux fois. Sur `sb-gw`, la règle `ct state invalid` a compté quatre
paquets, et la table de suivi des connexions est vide.

Le mécanisme est celui de conntrack, le suivi de connexions de netfilter. Pour TCP, il
reconstruit l'état de chaque connexion à partir des segments qu'il voit. Un SYN crée une
entrée, le SYN-ACK la fait avancer. Un SYN-ACK qui arrive sans SYN préalable ne correspond
à aucune entrée et ne peut pas en ouvrir une : conntrack le marque `INVALID`. Le réglage
`nf_conntrack_tcp_loose`, actif par défaut, permet de reprendre en cours de route une
connexion déjà établie, mais pas un SYN-ACK isolé. Les groupes de sécurité et pare-feu
managés des clouds, également avec état, se comportent de la même façon quand le routage
fait passer un seul sens par eux.

Le second mécanisme agit sur `sb-r1`. Le filtrage du chemin de retour, Reverse Path
Filtering, est défini par le RFC 3704 pour bloquer l'usurpation d'adresses source. En mode
strict, valeur 1, le noyau vérifie que la route vers l'adresse source du paquet repart par
l'interface où il est entré. Le SYN-ACK de `10.2.0.10` arrive par `to-gw`, alors que la
route vers `10.2.0.0/24` part par `to-r2` : il est jeté, et `nstat` le compte dans
`TcpExtIPReversePathFilter`. En mode souple, valeur 2, il suffit que la source soit
joignable par une interface quelconque, et le paquet passe.

Un détail piège souvent : le noyau applique le maximum entre `conf.all.rp_filter` et la
valeur de l'interface. Mettre `to-gw` à 1 ne change rien tant que `all` vaut 2. Et la
valeur par défaut varie : le noyau la fixe à 0, mais de nombreuses distributions l'activent
au démarrage, et le netns neuf du labo affiche 2.

## Vérifie-le toi-même

Crée le lien de retour entre `sb-gw` et `sb-r2`, puis la route qui l'utilise. Relance
`sudo lab/reseau/up.sh` à la fin pour retrouver le labo d'origine.

```bash
sudo ip link add tmp-a type veth peer name tmp-b
sudo ip link set tmp-a netns sb-gw
sudo ip link set tmp-b netns sb-r2
sudo ip -n sb-gw link set tmp-a name to-r2
sudo ip -n sb-r2 link set tmp-b name to-gw
sudo ip -n sb-gw addr add 10.0.23.1/30 dev to-r2
sudo ip -n sb-r2 addr add 10.0.23.2/30 dev to-gw
sudo ip -n sb-gw link set to-r2 up
sudo ip -n sb-r2 link set to-gw up
sudo ip -n sb-r2 route add 10.1.0.0/24 via 10.0.23.1
```

- `ip link add tmp-a type veth peer name tmp-b` : crée une paire veth, un câble virtuel à
  deux bouts.
- `link set tmp-a netns sb-gw` : déplace un bout dans le netns `sb-gw`.
- `ip -n sb-gw` : applique la commande dans le netns `sb-gw`.
- `link set tmp-a name to-r2` : renomme le bout.
- `addr add 10.0.23.1/30 dev to-r2` : adresse le lien.
- `link set to-r2 up` : active l'interface.
- `route add 10.1.0.0/24 via 10.0.23.1` : `sb-r2` joindra le LAN A par `sb-gw`, plus précis
  que sa route par défaut.

Prédis par où passent l'aller et le retour, puis vérifie.

```bash
sudo ip netns exec sb-r1 ip route get 10.2.0.10 from 10.1.0.10 iif lana
sudo ip netns exec sb-r2 ip route get 10.1.0.10 from 10.2.0.10 iif lanb
sudo ip netns exec sb-a1 curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.2.0.10/
```

- `ip netns exec sb-r1` : lance la commande dans le netns `sb-r1`.
- `route get … from … iif …` : simule la route d'un paquet de cette source entré par cette
  interface.
- `-s -o /dev/null -w '%{http_code}\n'` : curl muet, qui n'affiche que le code HTTP.
- `--max-time 3` : abandon après trois secondes.

```console
10.2.0.10 from 10.1.0.10 via 10.0.12.2 dev to-r2 
    cache iif lana 
10.1.0.10 from 10.2.0.10 via 10.0.23.1 dev to-gw 
    cache iif lanb 
200
```

Passe `sb-r1` en filtrage strict, sur `all` et sur l'interface, et compte les rejets.

```bash
sudo ip netns exec sb-r1 sysctl -w net.ipv4.conf.all.rp_filter=1 net.ipv4.conf.to-gw.rp_filter=1
sudo ip netns exec sb-r1 nstat -n
sudo ip netns exec sb-a1 curl -sS -o /dev/null --max-time 3 http://10.2.0.10/
sudo ip netns exec sb-r1 nstat -z TcpExtIPReversePathFilter
sudo ip netns exec sb-r1 sysctl -w net.ipv4.conf.all.rp_filter=2 net.ipv4.conf.to-gw.rp_filter=2
```

- `sysctl -w` : écrit un réglage du noyau, ici dans le netns seulement.
- `rp_filter=1` : mode strict ; `rp_filter=2` : mode souple.
- `nstat -n` : remet la référence des compteurs sans rien afficher.
- `-sS` : curl muet sauf l'erreur.
- `nstat -z` : affiche aussi les compteurs nuls ; le nom qui suit limite l'affichage à ce
  compteur.

```console
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.to-gw.rp_filter = 1
curl: (28) Connection timed out after 3002 milliseconds
#kernel
TcpExtIPReversePathFilter       5                  0.0
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.to-gw.rp_filter = 2
```

Pendant cet essai, le point de trace `skb:kfree_skb` décrit dans [[dep-drops-noyau]] a
affiché `location=ip_rcv_finish_core.isra.0+0x187 reason: IP_RPFILTER`. Pose maintenant un
pare-feu avec état sur `sb-gw`, et capture sur `sb-b1` depuis un second terminal.

```bash
sudo ip netns exec sb-gw nft -f - <<'EOF'
table inet filtre {
  chain forward {
    type filter hook forward priority filter; policy drop;
    ct state established,related accept
    ct state invalid counter drop
    ip saddr 10.1.0.0/24 counter accept
  }
}
EOF
sudo ip netns exec sb-b1 tcpdump -i eth0 -nn -c 4 'tcp port 80'
sudo ip netns exec sb-a1 curl -sS -o /dev/null --max-time 3 http://10.2.0.10/
sudo ip netns exec sb-gw nft list chain inet filtre forward
sudo ip netns exec sb-gw conntrack -L -p tcp
```

- `nft -f -` : charge les règles lues sur l'entrée standard, entre les deux `EOF`.
- `hook forward` et `policy drop` : la chaîne voit les paquets routés par `sb-gw` et jette
  par défaut.
- `ct state established,related accept` : accepte ce qui appartient à une connexion connue.
- `ct state invalid counter drop` : compte et jette les paquets que conntrack juge invalides.
- `ip saddr 10.1.0.0/24 counter accept` : accepte ce qui vient du LAN A.
- `-i eth0 -nn -c 4` : capture sur `eth0`, sans résolution, quatre paquets.
- `list chain` : affiche la chaîne avec ses compteurs.
- `conntrack -L -p tcp` : liste les connexions TCP suivies.

```console
03:59:40.697981 IP 10.1.0.10.49654 > 10.2.0.10.80: Flags [S], seq 2964756651, win 64240, options [mss 1460,sackOK,TS val 397645104 ecr 0,nop,wscale 7], length 0
03:59:40.697995 IP 10.2.0.10.80 > 10.1.0.10.49654: Flags [S.], seq 970445792, ack 2964756652, win 65160, options [mss 1460,sackOK,TS val 1846804674 ecr 397645104,nop,wscale 7], length 0
03:59:41.731650 IP 10.2.0.10.80 > 10.1.0.10.49654: Flags [S.], seq 970445792, ack 2964756652, win 65160, options [mss 1460,sackOK,TS val 1846805708 ecr 397645104,nop,wscale 7], length 0
03:59:41.731728 IP 10.1.0.10.49654 > 10.2.0.10.80: Flags [S], seq 2964756651, win 64240, options [mss 1460,sackOK,TS val 397646138 ecr 0,nop,wscale 7], length 0
curl: (28) Connection timed out after 3002 milliseconds
table inet filtre {
	chain forward {
		type filter hook forward priority filter; policy drop;
		ct state established,related accept
		ct state invalid counter packets 4 bytes 240 drop
		ip saddr 10.1.0.0/24 counter packets 0 bytes 0 accept
	}
}
conntrack v1.4.8 (conntrack-tools): 0 flow entries have been shown.
```

Rends le routage symétrique : le même pare-feu laisse alors tout passer, parce qu'il ne
voit plus aucun paquet de la connexion.

```bash
sudo ip -n sb-r2 route del 10.1.0.0/24 via 10.0.23.1
sudo ip netns exec sb-a1 curl -sS -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.2.0.10/
```

- `route del 10.1.0.0/24 via 10.0.23.1` : retire la route qui créait l'asymétrie.

```console
200
```

## Idée reçue

« Le SYN-ACK est une réponse, un pare-feu avec état le laisse toujours passer. » Il ne le
laisse passer que s'il a vu le SYN. Pour un pare-feu qui n'est que sur le chemin du retour,
ce SYN-ACK n'appartient à aucune connexion connue, il est invalide.

## Relances probables

- **Pourquoi ne pas simplement accepter les paquets invalides ?** Tu perdrais la protection
  qu'apporte le suivi d'état, et la connexion resterait mal suivie par tous les équipements
  à état du chemin. La bonne correction rend le chemin symétrique.
- **Où rencontre-t-on ce problème dans le cloud ?** Avec deux passerelles ou deux pare-feu
  virtuels en parallèle, sans répartition qui garde chaque flux sur le même équipement, ou
  quand une table de routage envoie le retour par une autre passerelle. Le retour est
  traité dans [[rte-retour]].
- **Faut-il désactiver rp_filter sur un routeur ?** Le mode souple, 2, est recommandé par la
  documentation du noyau en cas de routage asymétrique. Il garde une protection contre les
  sources totalement injoignables.

## Ce qui distingue une réponse senior

Une réponse senior sait que l'asymétrie apparaît souvent après un changement anodin : une
route plus précise ajoutée pour un autre besoin, une deuxième passerelle, un équipement de
secours qui reprend un seul sens après une bascule. Elle cherche d'abord avec
`ip route get` des deux côtés, capture aux deux extrémités pour constater un SYN sans
SYN-ACK vu côté client, puis lit les compteurs `invalid` des pare-feu à état. Elle sait
aussi qu'un équilibrage par flux, qui hache les adresses et les ports, garde les deux sens
sur le même équipement, et que c'est la condition pour mettre plusieurs pare-feu en
parallèle.

## Sources

- #link https://docs.kernel.org/networking/ip-sysctl.html#proc-sys-net-ipv4-variables — ip-sysctl, `rp_filter` : 0 sans contrôle, 1 strict, 2 souple ; valeur maximale entre `all` et l'interface ; défaut 0, souvent activé par les distributions ; mode souple recommandé en routage asymétrique.
- #link https://www.rfc-editor.org/rfc/rfc3704.html#section-2.2 — RFC 3704, section 2.2 « Strict Reverse Path Forwarding » : le paquet est accepté seulement s'il arrive par l'interface que prendrait la route vers sa source.
- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — nf_conntrack-sysctl, `nf_conntrack_tcp_loose` : la reprise des connexions déjà établies, active par défaut.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8) : l'expression `ct state` et ses valeurs `established`, `related`, `invalid`.
- #link https://www.netfilter.org/projects/conntrack-tools/index.html — conntrack-tools : l'outil `conntrack` pour lister la table de suivi des connexions.
