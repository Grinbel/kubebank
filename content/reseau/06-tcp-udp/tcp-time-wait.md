---
id: tcp-time-wait
titre: "TIME-WAIT : pourquoi cet état existe-t-il, et faut-il le « régler » ?"
niveau: 3
tags: [tcp, time-wait, sysctl, ports]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais à quoi sert TIME-WAIT avant de vouloir le supprimer. Il attend
les deux raisons de la RFC, la durée sous Linux, et un avis argumenté sur `tcp_tw_reuse`.
Recommander `tcp_tw_recycle`, retiré du noyau depuis 2017, ou abaisser `tcp_fin_timeout` en
croyant raccourcir TIME-WAIT, sont les réponses qui l'inquiètent.

## Réponse en 30 secondes

TIME-WAIT est l'état où reste le côté qui a fermé la connexion en premier, après le dernier
ACK. Il a deux rôles : pouvoir renvoyer ce dernier ACK si le FIN de l'autre côté est
retransmis, et laisser mourir dans le réseau les segments en retard, pour qu'ils ne soient
pas pris pour des données d'une nouvelle connexion avec les mêmes adresses et ports. La RFC
demande deux fois la durée de vie maximale d'un segment ; Linux le fixe à 60 secondes, en
dur dans le code.
Le vrai risque est l'épuisement des ports éphémères d'un client qui ouvre beaucoup de
connexions courtes vers la même destination. La parade est de réutiliser les connexions ;
`tcp_tw_reuse` aide côté client, `tcp_tw_recycle` n'existe plus.

## Comprendre

Dans le laboratoire, un client ouvre une connexion vers un serveur d'écho, envoie un octet,
lit la réponse et ferme. Une seconde plus tard, `ss` montre la connexion côté client dans
l'état TIME-WAIT, avec un compte à rebours de 58 secondes. Côté serveur, il ne reste que la
socket en écoute : le serveur a fermé en second et n'a rien gardé.

Ce compte à rebours existe parce qu'une connexion est identifiée par son quadruplet :
adresse et port du client, adresse et port du serveur. Si le même client rouvrait tout de
suite une connexion avec le même port, un segment de l'ancienne connexion, retardé dans un
routeur, pourrait arriver dans la nouvelle et être accepté si son numéro de séquence tombait
dans la fenêtre.

```diagram
type: sequence
caption: Sans TIME-WAIT, un segment en retard de l'ancienne connexion peut tomber dans une nouvelle qui réutilise les mêmes adresses et ports.
actors: [client, réseau, serveur]
steps:
  - client -> réseau: segment de données, ancienne connexion
  - note réseau: retardé dans une file
  - client -> serveur: FIN, puis ACK final
  - note client: TIME-WAIT, quadruplet réservé
  - == sans TIME-WAIT ==
  - client -> serveur: nouvelle connexion, même port source
  - réseau => serveur: le vieux segment arrive enfin
  - note serveur: accepté si sa séquence est dans la fenêtre
```

La RFC 9293 impose de rester en TIME-WAIT pendant deux fois la MSL, la Maximum Segment
Lifetime, durée de vie maximale supposée d'un segment dans le réseau. Deux fois, parce
qu'il faut couvrir un aller et un retour. La RFC prend une MSL de deux minutes, ce qui
donnerait quatre minutes. Linux a choisi bien moins : la constante `TCP_TIMEWAIT_LEN` vaut 60
secondes dans le code du noyau, et aucun sysctl ne la change. Le second rôle est plus
simple : si le dernier ACK se perd, l'autre côté retransmet son FIN, et le côté en TIME-WAIT
peut l'acquitter à nouveau au lieu de répondre par un RST.

`tcp_fin_timeout` est souvent confondu avec cette durée. Il règle en réalité combien de temps
une connexion orpheline reste en FIN-WAIT-2, l'état précédent. L'abaisser ne raccourcit pas
TIME-WAIT.

Le coût d'une socket en TIME-WAIT est faible, puisqu'elle n'a plus de données à envoyer ni
d'application attachée, et `tcp_max_tw_buckets` en plafonne le nombre à 131 072 par défaut
sur ce labo. Le problème réel est côté client. Les 28 232 ports éphémères de la plage par
défaut, divisés par 60 secondes, limitent à environ 470 nouvelles connexions par seconde
vers une même adresse et un même port de destination. Un proxy, un job qui appelle une API
en boucle ou un test de charge atteint ce plafond, et `connect()` échoue alors avec
« Cannot assign requested address ».

La première réponse est de garder les connexions ouvertes : HTTP keep-alive, pool de
connexions vers la base de données. Ensuite vient `tcp_tw_reuse`, qui permet à un nouveau
`connect()` de reprendre un quadruplet en TIME-WAIT quand c'est sûr du point de vue du
protocole, selon les termes de la documentation du noyau. Sa valeur par défaut est 2, ce qui l'active seulement sur
la boucle locale ; 1 l'active partout. Il n'agit que sur les connexions sortantes.
`tcp_tw_recycle`, autrefois conseillé, cassait les clients situés derrière un NAT parce
qu'il exigeait des horodatages croissants par adresse source ; il a été retiré du noyau en
2017.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2 : la question [[tcp-ports]] les crée. Lance un serveur d'écho sur le
port 7000 de `ch06-s`, qui renvoie ce qu'il reçoit et ferme quand le client ferme.

```bash
sudo ip netns exec ch06-s socat TCP-LISTEN:7000,fork,reuseaddr EXEC:cat &
```

- `TCP-LISTEN:7000` : écoute en TCP sur le port 7000.
- `fork` : traite chaque connexion dans un processus fils, pour en accepter plusieurs.
- `reuseaddr` : permet de relancer l'écoute sans attendre.
- `EXEC:cat` : relie chaque connexion à `cat`, qui renvoie ce qu'il lit.

Depuis le client, ouvre une connexion, échange un octet et ferme. Prédis lequel des deux
côtés gardera une trace de la connexion, et pour combien de temps.

```bash
sudo ip netns exec ch06-c python3 -c '
import socket
s=socket.create_connection(("10.6.0.2",7000)); s.send(b"x"); s.recv(1); s.close()'
sudo ip netns exec ch06-c ss -tano state time-wait
```

- `-c` (de `python3`) : exécute le programme donné entre apostrophes.
- `-tano` : les quatre options suivantes, groupées.
- `-t` : seulement TCP.
- `-a` : toutes les sockets.
- `-n` : numéros de port, pas de noms.
- `-o` : affiche les minuteurs de chaque socket.
- `state time-wait` : ne garde que les sockets dans cet état.

```console
Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess
0      0           10.6.0.1:43962     10.6.0.2:7000 timer:(timewait,58sec,0)
```

Le compte à rebours part de 60 secondes. Côté serveur, la même commande lancée dans
`ch06-s` n'affiche que la ligne d'en-tête, puisque le serveur a fermé en second. Lis ensuite
les réglages.

```bash
sudo ip netns exec ch06-c sysctl net.ipv4.tcp_tw_reuse net.ipv4.tcp_max_tw_buckets net.ipv4.tcp_tw_recycle
```

- `sysctl` suivi de noms : affiche la valeur de chaque paramètre du noyau dans l'espace de noms.

```console
net.ipv4.tcp_tw_reuse = 2
net.ipv4.tcp_max_tw_buckets = 131072
sysctl: cannot stat /proc/sys/net/ipv4/tcp_tw_recycle: No such file or directory
```

Le dernier paramètre n'existe plus : un tutoriel qui le conseille date d'avant 2017.

## Idée reçue

« Des milliers de TIME-WAIT sur un serveur, c'est une fuite. » TIME-WAIT est un état normal
et borné à 60 secondes, chez celui qui ferme en premier. Un serveur HTTP qui ferme ses
connexions en voit beaucoup sans aucun dommage. La fuite, c'est le CLOSE-WAIT qui ne
disparaît jamais, décrit dans [[tcp-etats]].

## Relances probables

**Comment éviter les TIME-WAIT côté serveur ?** En laissant le client fermer en premier, ce que
font HTTP/1.1 avec keep-alive et la plupart des protocoles à connexion longue. Le serveur
n'a alors aucun TIME-WAIT, et ceux du client sont répartis sur toutes les machines clientes.

**Que fait `SO_REUSEADDR` par rapport à `tcp_tw_reuse` ?** `SO_REUSEADDR` permet à un serveur
de relancer `bind()` sur un port dont d'anciennes connexions sont encore en TIME-WAIT.
`tcp_tw_reuse` concerne un client qui veut réutiliser un quadruplet sortant.

**Pourquoi le NAT aggrave-t-il le problème ?** Tous les clients derrière une passerelle NAT
partagent son adresse publique, donc la même réserve de ports vers une destination donnée.
La question [[tcp-keepalive]] traite l'autre piège du NAT, les connexions inactives.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.6.1 — RFC 9293, section 3.6.1 « Half-Closed Connections » : rester en TIME-WAIT pendant 2 × MSL (MUST-13).
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.4.2 — RFC 9293, section 3.4.2 « Knowing When to Keep Quiet » : la MSL prise égale à deux minutes.
- #link https://github.com/torvalds/linux/blob/v6.8/include/net/tcp.h — Noyau Linux 6.8, `include/net/tcp.h` : `#define TCP_TIMEWAIT_LEN (60*HZ)`.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_tw_reuse` (0, 1, ou 2 pour la boucle locale seulement), `tcp_fin_timeout` (FIN_WAIT_2) et `tcp_max_tw_buckets`.
- #link https://github.com/torvalds/linux/commit/4396e46187ca5070219b81773c4e65088dac50cc — Commit « tcp: remove tcp_tw_recycle » (mars 2017) : retiré parce qu'il cassait les connexions derrière un NAT.
- #link https://man7.org/linux/man-pages/man2/connect.2.html — connect(2), erreur EADDRNOTAVAIL : tous les ports de la plage éphémère sont utilisés.
