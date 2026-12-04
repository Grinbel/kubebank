---
id: tcp-keepalive
titre: "Une connexion inactive meurt après 350 secondes derrière une passerelle NAT : pourquoi, et quelle parade ?"
niveau: 3
tags: [tcp, keepalive, nat, cloud]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais qu'un équipement intermédiaire garde un état par connexion et
l'oublie après un temps d'inactivité, alors que les deux extrémités croient la connexion
vivante. Il attend la parade, keepalive TCP ou applicatif, avec des valeurs cohérentes. Dire
« TCP a un keepalive, donc c'est réglé » sans savoir qu'il est désactivé par défaut et qu'il
part après deux heures est la réponse qui l'inquiète.

## Réponse en 30 secondes

Une passerelle NAT garde une entrée par connexion pour traduire les adresses, et la supprime
après un délai d'inactivité : 350 secondes pour la passerelle NAT d'AWS. Les deux extrémités
n'en savent rien. Au prochain paquet, la passerelle ne reconnaît plus la connexion et renvoie
un RST, ou jette le paquet, selon l'équipement. La parade est d'envoyer du trafic avant
l'expiration. Le keepalive TCP le fait, mais il faut l'activer par socket et le régler :
Linux attend deux heures par défaut avant la première sonde. On fixe donc `TCP_KEEPIDLE`
nettement sous le délai le plus court du chemin, ou on utilise un ping applicatif, comme les
pools de connexions de base de données.

## Comprendre

Prends un pool de connexions vers une base de données hébergée hors du VPC, derrière une
passerelle NAT d'AWS. La nuit, une connexion du pool reste inutilisée pendant dix minutes.
Au matin, la première requête échoue avec « Connection reset by peer ». Ni le serveur de base
de données ni l'application n'ont fermé quoi que ce soit : c'est la passerelle qui a oublié
la connexion.

```diagram
type: sequence
caption: La passerelle oublie la connexion inactive ; au paquet suivant, elle renvoie un RST que l'application prend pour une fermeture du serveur.
actors: [application, passerelle NAT, serveur]
steps:
  - application -> passerelle NAT: requête
  - passerelle NAT -> serveur: requête, adresse traduite
  - serveur --> application: réponse
  - == 350 s sans aucun paquet ==
  - note passerelle NAT: entrée de traduction supprimée
  - application => passerelle NAT: requête suivante
  - passerelle NAT --> application: RST
  - note application: Connection reset by peer
```

La documentation d'AWS décrit exactement ce cas : une connexion qui passe par une passerelle
NAT et reste inactive 350 secondes ou plus expire, et la passerelle renvoie un RST, pas un
FIN, à toute ressource qui tente de la poursuivre. La parade conseillée est d'envoyer du
trafic ou d'activer le keepalive TCP avec une valeur inférieure à 350 secondes. Le même
mécanisme existe partout où un équipement suit les connexions : pare-feu à états, répartiteur
de charge, table conntrack d'un nœud Linux. Seuls les délais changent, d'où l'intérêt de
connaître le plus court du chemin. La chaîne « Sortir sur Internet derrière une passerelle
NAT » de la page Chaînes montre l'entrée conntrack que la passerelle crée, puis oublie.

Le keepalive TCP est une sonde : un segment sans données, dont le numéro de séquence est celui
du dernier octet déjà acquitté. Le pair répond par un simple ACK, ce qui prouve qu'il est
vivant et rafraîchit au passage l'état de chaque équipement intermédiaire. La RFC 9293 impose
qu'il soit désactivé par défaut, activable connexion par connexion, et qu'il n'attende pas
moins de deux heures d'inactivité par défaut. Linux suit ces règles : `SO_KEEPALIVE` l'active
sur une socket, et trois sysctl règlent les valeurs par défaut, `tcp_keepalive_time` à 7200
secondes, `tcp_keepalive_intvl` à 75 secondes entre deux sondes et `tcp_keepalive_probes` à
9 sondes sans réponse avant d'abandonner. Les options de socket `TCP_KEEPIDLE`,
`TCP_KEEPINTVL` et `TCP_KEEPCNT` les remplacent pour une socket donnée, sans toucher au reste
de la machine.

Dans le laboratoire, un client active le keepalive avec 5 secondes d'inactivité, 2 secondes
entre sondes et 3 sondes. La capture montre une sonde toutes les 5 secondes, chacune
acquittée. Puis une règle de pare-feu se met à jeter les paquets vers le serveur : les trois
sondes suivantes partent à 2 secondes d'intervalle sans réponse, le client envoie un RST et
l'application reçoit « Connection timed out », 22 secondes après son dernier échange. Le
keepalive sert donc deux fois : il maintient l'état des intermédiaires tant que le pair
répond, et il détecte un pair disparu au lieu d'attendre indéfiniment.

Le keepalive applicatif a un avantage : il traverse les proxys qui terminent TCP, comme un
répartiteur de charge applicatif, alors qu'une sonde TCP s'arrête au premier d'entre eux.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2, et un serveur d'écho sur le port 7000 de `ch06-s` : la question
[[tcp-ports]] crée les espaces de noms, et [[tcp-time-wait]] lance le serveur avec `socat`.
Lis d'abord les valeurs par défaut.

```bash
sudo ip netns exec ch06-c sysctl net.ipv4.tcp_keepalive_time net.ipv4.tcp_keepalive_intvl net.ipv4.tcp_keepalive_probes
```

- `sysctl` suivi de noms : affiche ces paramètres dans l'espace de noms du client.

```console
net.ipv4.tcp_keepalive_time = 7200
net.ipv4.tcp_keepalive_intvl = 75
net.ipv4.tcp_keepalive_probes = 9
```

Lance une capture sur le serveur dans un second terminal.

```bash
sudo ip netns exec ch06-s tcpdump -lni veth-s 'tcp port 7000'
```

- `-lni` : les trois options suivantes, groupées.
- `-l` : sortie ligne par ligne.
- `-n` : pas de résolution de noms.
- `-i veth-s` : l'interface du serveur.

Ouvre une connexion inactive avec un keepalive court. Le programme attend des données qui ne
viendront jamais et affiche l'erreur qui finit par arriver.

```bash
sudo ip netns exec ch06-c python3 - <<'EOF' &
import socket, time
s = socket.create_connection(("10.6.0.2", 7000))
s.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
s.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPIDLE, 5)
s.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPINTVL, 2)
s.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPCNT, 3)
t = time.time()
try:
    s.recv(10)
except OSError as e:
    print(f"après {time.time() - t:.0f} s :", e)
EOF
```

- `python3 -` : lit le programme sur l'entrée standard, entre les deux `EOF`.
- `SO_KEEPALIVE` : active le keepalive sur cette socket.
- `TCP_KEEPIDLE` : secondes d'inactivité avant la première sonde.
- `TCP_KEEPINTVL` : secondes entre deux sondes sans réponse.
- `TCP_KEEPCNT` : nombre de sondes sans réponse avant d'abandonner.

Une douzaine de secondes plus tard, coupe le chemin vers le serveur. Prédis combien de temps
le client mettra à s'en apercevoir.

```bash
sudo ip netns exec ch06-s nft add table inet ch06
sudo ip netns exec ch06-s nft add chain inet ch06 in '{ type filter hook input priority 0; }'
sudo ip netns exec ch06-s nft add rule inet ch06 in tcp dport 7000 drop
```

- `type filter hook input priority 0` : une chaîne qui filtre les paquets destinés au serveur.
- `tcp dport 7000 drop` : jette tout segment vers le port 7000.

```console
après 22 s : [Errno 110] Connection timed out
04:00:31.375616 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [S], seq 904824773, win 64240, options [mss 1460,sackOK,TS val 1685337619 ecr 0,nop,wscale 7], length 0
04:00:31.375629 IP 10.6.0.2.7000 > 10.6.0.1.37152: Flags [S.], seq 3031556034, ack 904824774, win 65160, options [mss 1460,sackOK,TS val 1123147446 ecr 1685337619,nop,wscale 7], length 0
04:00:31.375639 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [.], ack 1, win 502, options [nop,nop,TS val 1685337619 ecr 1123147446], length 0
04:00:36.772577 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [.], ack 1, win 502, options [nop,nop,TS val 1685343016 ecr 1123147446], length 0
04:00:36.772585 IP 10.6.0.2.7000 > 10.6.0.1.37152: Flags [.], ack 1, win 510, options [nop,nop,TS val 1123152843 ecr 1685337619], length 0
04:00:41.827586 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [.], ack 1, win 502, options [nop,nop,TS val 1685348071 ecr 1123152843], length 0
04:00:41.827592 IP 10.6.0.2.7000 > 10.6.0.1.37152: Flags [.], ack 1, win 510, options [nop,nop,TS val 1123157898 ecr 1685337619], length 0
04:00:46.884600 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [.], ack 1, win 502, options [nop,nop,TS val 1685353128 ecr 1123157898], length 0
04:00:48.931582 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [.], ack 1, win 502, options [nop,nop,TS val 1685355175 ecr 1123157898], length 0
04:00:50.979583 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [.], ack 1, win 502, options [nop,nop,TS val 1685357223 ecr 1123157898], length 0
04:00:53.027598 IP 10.6.0.1.37152 > 10.6.0.2.7000: Flags [R.], seq 1, ack 1, win 502, options [nop,nop,TS val 1685359271 ecr 1123157898], length 0
```

Les sondes de 04:00:36 et 04:00:41 sont des segments vides, acquittés par le serveur. Après
la coupure, celles de 04:00:46, 48 et 50 restent sans réponse ; la capture les voit parce
que `tcpdump` lit avant le pare-feu. Le RST final est envoyé par le client qui abandonne.
Retire la règle.

```bash
sudo ip netns exec ch06-s nft delete table inet ch06
```

- `delete table inet ch06` : supprime la table et sa règle.

## Idée reçue

« Il suffit de baisser `tcp_keepalive_time` sur la machine. » Ce sysctl ne s'applique qu'aux
sockets qui ont activé `SO_KEEPALIVE`, ce que beaucoup d'applications ne font pas. Il faut
vérifier dans le pilote ou la bibliothèque que l'option est activée, et de préférence fixer
`TCP_KEEPIDLE` par socket.

## Relances probables

**Quel délai choisir pour `TCP_KEEPIDLE` ?** Nettement moins que le plus court délai
d'inactivité du chemin, par exemple 60 à 120 secondes derrière une passerelle NAT d'AWS à 350
secondes. Une sonde par minute et par connexion ne coûte presque rien.

**Comment détectes-tu un pair mort quand des données attendent d'être acquittées ?** Le
keepalive ne part que sur une connexion inactive. Avec des données en vol, ce sont les
retransmissions qui jouent ce rôle, et l'option `TCP_USER_TIMEOUT` borne le temps pendant
lequel des données peuvent rester sans acquittement.

**Le RST de la passerelle ressemble-t-il à d'autres RST ?** Oui, l'application ne voit qu'un
« reset by peer ». La question [[tcp-reset-intermittent]] montre comment remonter à
l'équipement qui l'a émis.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-troubleshooting.html#nat-gateway-troubleshooting-timeout — Amazon VPC, « Internet connection drops after 350 seconds » : délai d'inactivité de 350 s, RST renvoyé par la passerelle, keepalive TCP inférieur à 350 s conseillé.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.8.4 — RFC 9293, section 3.8.4 « TCP Keep-Alives » : désactivé par défaut, activable par connexion, au moins deux heures d'inactivité par défaut.
- #link https://man7.org/linux/man-pages/man7/tcp.7.html — tcp(7) : `tcp_keepalive_time`, `tcp_keepalive_intvl`, `tcp_keepalive_probes`, les options `TCP_KEEPIDLE`, `TCP_KEEPINTVL`, `TCP_KEEPCNT` et `TCP_USER_TIMEOUT`.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_keepalive_time` (deux heures), `tcp_keepalive_probes` (9) et `tcp_keepalive_intvl` (75 s).
