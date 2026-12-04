---
id: tcp-reset-intermittent
titre: "Des « connection reset by peer » intermittents en production : comment mènes-tu l'enquête ?"
niveau: 5
tags: [tcp, rst, conntrack, depannage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une démarche, pas une liste de causes : qui a émis le RST, à quel moment de la vie
de la connexion, et quel état a été perdu. Il attend que tu penses aux équipements à états
entre les deux extrémités, pare-feu, NAT, répartiteur de charge, et à leurs délais
d'inactivité. Accuser d'emblée « le serveur qui plante » ou « le réseau instable » est la
réponse qui l'inquiète.

## Réponse en 30 secondes

Un RST veut dire qu'une pile TCP, ou un équipement qui parle à sa place, ne reconnaît pas la
connexion. Je cherche d'abord qui l'a émis : je capture des deux côtés, et je compare le TTL et
l'origine du RST à ceux des paquets normaux. Ensuite, quand il arrive : après une période
d'inactivité, c'est presque toujours un équipement à états qui a oublié la connexion, une
passerelle NAT, un répartiteur ou un pare-feu, et la parade est un keepalive plus court que son
délai. Sinon je regarde conntrack, où un segment classé INVALID peut être jeté ou rejeté par un
RST, la réutilisation de ports, et le routage asymétrique qui fait voir une moitié de
connexion à un pare-feu.

## Comprendre

Le laboratoire reproduit le mécanisme central. Le serveur filtre avec nftables et suit ses
connexions avec conntrack, la table du noyau qui garde l'état de chaque flux. Un client ouvre
une connexion, échange une ligne, puis reste inactif quatre secondes. Pendant ce temps, on
supprime son entrée dans conntrack, exactement ce que fait un équipement à états à
l'expiration de son délai d'inactivité. Quand le client reprend, son segment n'appartient plus à
aucune connexion connue : conntrack le classe INVALID.

```diagram
type: blocks
caption: Chaque équipement à états du chemin peut oublier une connexion et répondre par un RST ; l'enquête commence par trouver lequel.
nodes:
  - {id: cli, label: client, sub: "reçoit le RST", at: [1, 1], style: ext}
  - {id: nat, label: passerelle NAT, sub: "délai d'inactivité", at: [2, 1]}
  - {id: lb, label: répartiteur, sub: "délai d'inactivité", at: [3, 1]}
  - {id: srv, label: serveur, sub: "port fermé, appli tuée", at: [4, 1]}
  - {id: fw, label: pare-feu à états, sub: "conntrack : INVALID", at: [3, 2], style: accent}
edges:
  - cli -> nat: segment
  - nat -> lb
  - lb -> srv
  - fw --> cli: RST si reject
  - nat --> cli: RST après expiration
```

La règle `ct state invalid` décide de la suite. Avec `drop`, le segment est jeté en silence :
le client retransmet avec un intervalle qui double, environ 200 ms deux fois, puis
400, 860 et 1 660 ms, et finit par voir un délai expirer. Avec `reject with tcp reset`, le pare-feu répond par un RST forgé : l'application
reçoit « Connection reset by peer », alors que le serveur n'a jamais rien fermé. Le réglage
`nf_conntrack_tcp_loose`, à 1 par défaut, permet à conntrack de reprendre en cours de route une
connexion qu'il ne connaît pas ; le labo le met à 0 pour reproduire un équipement strict, comme
le sont beaucoup de pare-feux et de répartiteurs.

La démarche découle de ce mécanisme. Première question : qui a émis le RST ? Une capture côté
client et une côté serveur répondent souvent seules. Si le serveur n'a jamais envoyé de RST mais
que le client en reçoit un, il vient d'un intermédiaire. Le TTL du RST trahit sa distance,
parce qu'il est décrémenté à chaque routeur : un RST qui arrive avec un TTL différent des
segments du serveur a été forgé plus près.

Deuxième question : quand ? Un RST sur la première requête après un long silence désigne un
délai d'inactivité, 350 secondes pour une passerelle NAT d'AWS par exemple. On le corrige par un
keepalive TCP ou applicatif plus court, comme dans [[tcp-keepalive]]. Un RST au milieu d'un
échange actif oriente vers conntrack : une table pleine, des segments hors fenêtre après une perte, ou un routage asymétrique où le
pare-feu ne voit que l'aller.

Troisième question : quel côté a perdu l'état ? Un client qui réutilise trop vite un port
éphémère, derrière un NAT qui partage ses ports, peut tomber sur une connexion encore connue
d'un intermédiaire. Un pod ou une machine redémarré répond aussi par un RST aux segments des
connexions d'avant son redémarrage, puisqu'il ne les connaît plus.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2, et un serveur d'écho sur le port 7000 de `ch06-s` : la question
[[tcp-ports]] crée les espaces de noms et [[tcp-time-wait]] lance le serveur avec `socat`. Pose
dans le serveur une règle qui compte et jette les segments INVALID, et rends conntrack strict.

```bash
sudo ip netns exec ch06-s nft add table inet ch06
sudo ip netns exec ch06-s nft add chain inet ch06 in '{ type filter hook input priority 0; }'
sudo ip netns exec ch06-s nft add rule inet ch06 in ct state invalid counter drop
sudo ip netns exec ch06-s sysctl -w net.netfilter.nf_conntrack_tcp_loose=0
```

- `type filter hook input priority 0` : une chaîne qui filtre le trafic destiné au serveur.
- `ct state invalid` : sélectionne les paquets que conntrack ne rattache à aucune connexion valide.
- `counter drop` : compte ces paquets puis les jette.
- `-w net.netfilter.nf_conntrack_tcp_loose=0` : interdit de reprendre une connexion en cours.

Lance une capture sur le serveur, avec `tcpdump -lni veth-s 'tcp port 7000'` dans un second
terminal (`-l` sortie ligne par ligne, `-n` sans noms, `-i` l'interface). Puis lance un client
qui échange une ligne, attend quatre secondes et en envoie une seconde.

```bash
sudo ip netns exec ch06-c python3 - <<'EOF' &
import socket, time
s = socket.create_connection(("10.6.0.2", 7000))
s.send(b"un\n"); print("reçu :", s.recv(100))
time.sleep(4); s.settimeout(8)
try:
    s.send(b"deux\n"); print("reçu :", s.recv(100))
except OSError as e:
    print(type(e).__name__, e)
EOF
```

- `python3 -` : lit le programme sur l'entrée standard, entre les deux `EOF`.
- `settimeout(8)` : abandonne l'attente de la réponse après huit secondes.

Pendant les quatre secondes d'attente, affiche l'entrée conntrack puis supprime-la. Prédis ce
que le client affichera.

```bash
sudo ip netns exec ch06-s conntrack -L -p tcp --dport 7000
sudo ip netns exec ch06-s conntrack -D -p tcp --dport 7000
```

- `-L` : liste les entrées de la table de suivi.
- `-D` : supprime les entrées qui correspondent au filtre.
- `-p tcp --dport 7000` : filtre sur le protocole et le port de destination.

```console
conntrack v1.4.8 (conntrack-tools): 1 flow entries have been shown.
tcp      6 431998 ESTABLISHED src=10.6.0.1 dst=10.6.0.2 sport=33442 dport=7000 src=10.6.0.2 dst=10.6.0.1 sport=7000 dport=33442 [ASSURED] mark=0 use=1
conntrack v1.4.8 (conntrack-tools): 1 flow entries have been deleted.
tcp      6 431998 ESTABLISHED src=10.6.0.1 dst=10.6.0.2 sport=33442 dport=7000 src=10.6.0.2 dst=10.6.0.1 sport=7000 dport=33442 [ASSURED] mark=0 use=1
reçu : b'un\n'
TimeoutError timed out
```

Le 431998 est le temps restant en secondes : cinq jours, le délai par défaut d'une connexion
établie dans conntrack. Regarde le compteur de la règle et la fin de la capture.

```bash
sudo ip netns exec ch06-s nft list chain inet ch06 in
```

- `list chain inet ch06 in` : affiche la chaîne avec ses compteurs.

```console
table inet ch06 {
	chain in {
		type filter hook input priority filter; policy accept;
		ct state invalid counter packets 8 bytes 451 drop
	}
}
04:07:05.423860 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623134502 ecr 738262835], length 5
04:07:05.627584 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623134706 ecr 738262835], length 5
04:07:05.835579 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623134914 ecr 738262835], length 5
04:07:06.243604 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623135322 ecr 738262835], length 5
04:07:07.107601 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623136186 ecr 738262835], length 5
04:07:08.772580 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623137851 ecr 738262835], length 5
04:07:12.036590 IP 10.6.0.1.33442 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 623141115 ecr 738262835], length 5
```

Huit paquets INVALID jetés, et le même segment `seq 4:9` retransmis avec un intervalle qui
double. Remplace maintenant le verdict par un refus, en supprimant la table puis en relançant
les trois commandes `nft` avec cette dernière règle, et rejoue le client et la suppression
conntrack.

```bash
sudo ip netns exec ch06-s nft delete table inet ch06
sudo ip netns exec ch06-s nft add table inet ch06
sudo ip netns exec ch06-s nft add chain inet ch06 in '{ type filter hook input priority 0; }'
sudo ip netns exec ch06-s nft add rule inet ch06 in ct state invalid counter reject with tcp reset
```

- `reject with tcp reset` : répond au segment par un RST forgé, puis le jette.

```console
reçu : b'un\n'
ConnectionResetError [Errno 104] Connection reset by peer
[…]
		meta l4proto tcp ct state invalid counter packets 1 bytes 57 reject with tcp reset
[…]
04:07:32.963346 IP 10.6.0.1.56398 > 10.6.0.2.7000: Flags [P.], seq 4:9, ack 4, win 502, options [nop,nop,TS val 1828491395 ecr 3418921773], length 5
04:07:32.963366 IP 10.6.0.2.7000 > 10.6.0.1.56398: Flags [R], seq 3608069053, win 0, length 0
```

Le serveur d'écho tourne toujours et n'a rien fermé : le RST vient du pare-feu. Nettoie.

```bash
sudo ip netns exec ch06-s nft delete table inet ch06
sudo ip netns exec ch06-s sysctl -w net.netfilter.nf_conntrack_tcp_loose=1
```

- `delete table inet ch06` : retire la table et ses règles.
- `nf_conntrack_tcp_loose=1` : remet la valeur par défaut.

## Idée reçue

« Un RST vient forcément du serveur. » N'importe quel équipement qui suit les connexions peut
en forger un, et le client ne peut pas les distinguer : l'adresse source est celle du serveur.
Seules des captures des deux côtés, ou le TTL, montrent qui l'a réellement émis.

## Relances probables

**Comment vois-tu que la table conntrack sature ?** Je compare `conntrack -C`, ou le sysctl
`nf_conntrack_count`, à `nf_conntrack_max`, 262 144 sur ce labo. Une table pleine empêche de
créer de nouvelles entrées, et les connexions nouvelles échouent de façon intermittente. La question [[svc-dns-timeouts]] du domaine Kubernetes montre une course de
conntrack qui perd des paquets DNS.

**Pourquoi un routage asymétrique provoque-t-il des RST ?** Un pare-feu à états qui ne voit que
le SYN-ACK, sans le SYN, ne peut pas rattacher le segment à une connexion. Selon sa règle, il le
jette ou le rejette par un RST, ce qui ressemble à une panne intermittente quand une partie
seulement du trafic prend l'autre chemin.

**Que changes-tu côté application ?** Un pool de connexions qui valide ou renouvelle ses
connexions inactives avant usage, un keepalive plus court que le plus petit délai d'inactivité du
chemin, et des nouvelles tentatives idempotentes sur « reset by peer ».

## Ce qui distingue une réponse senior

Un senior établit d'abord l'émetteur du RST par des captures aux deux bouts, puis corrèle les
RST avec l'âge et l'inactivité des connexions. Il connaît les délais d'inactivité de chaque
équipement du chemin, NAT, répartiteur, pare-feu, et règle le keepalive sous le plus petit. Il
sait aussi qu'un `ct state invalid drop` transforme une perte d'état en délai d'expiration, et un
`reject` en RST, et choisit l'un ou l'autre en connaissance de cause.

## Sources

- #link https://docs.kernel.org/networking/nf_conntrack-sysctl.html — Netfilter Conntrack Sysfs variables : `nf_conntrack_tcp_loose` (1 par défaut, reprise des connexions déjà établies) `nf_conntrack_tcp_timeout_established` (432 000 s, cinq jours), `nf_conntrack_max` et `nf_conntrack_count`.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8), expression `ct state` (dont `invalid`) et instruction « REJECT STATEMENT » avec `tcp reset`.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5.2 — RFC 9293, section 3.5.2 « Reset Generation » : un segment pour une connexion inconnue reçoit un RST.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html#nat-gateway-troubleshooting-timeout — Amazon VPC : la passerelle NAT renvoie un RST après 350 s d'inactivité.
- #link https://conntrack-tools.netfilter.org/manual.html — conntrack-tools, manuel utilisateur : lister (`-L`) et supprimer (`-D`) des entrées, filtrer par `-p tcp --dport`.
