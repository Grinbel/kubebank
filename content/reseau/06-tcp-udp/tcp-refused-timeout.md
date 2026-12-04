---
id: tcp-refused-timeout
titre: "« Connection refused » ou « timed out » : qu'est-ce que chacun te dit ?"
niveau: 2
tags: [tcp, udp, depannage, pare-feu]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu tires un diagnostic du message d'erreur au lieu de tout essayer au
hasard. Il attend la différence entre un hôte qui répond « non » et un paquet qui disparaît,
puis l'équivalent en UDP. Traiter les deux messages comme « le serveur ne marche pas » est
la réponse qui l'inquiète.

## Réponse en 30 secondes

« Connection refused » veut dire que mon SYN est arrivé jusqu'à une pile TCP, et qu'elle a
répondu par un RST parce que personne n'écoute sur ce port : le chemin réseau fonctionne, le
problème est le service ou le port. « Timed out » veut dire que rien n'est revenu : le SYN
ou sa réponse a été jeté en route, par une règle de filtrage ou faute de route, et le client a retransmis jusqu'à abandonner. En UDP, il n'y a pas de RST : un
port fermé se signale par un message ICMP « port unreachable », et un paquet filtré ne
produit aucun retour du tout.

## Comprendre

Sur le serveur 10.6.0.2 du laboratoire, rien n'écoute sur le port 81, et une règle de
pare-feu jette en silence tout ce qui arrive sur le port 80. Depuis le client, les deux
tentatives donnent deux erreurs distinctes, et la capture montre pourquoi.

```diagram
type: sequence
caption: Un port fermé répond tout de suite par un RST ; un paquet jeté ne revient jamais et le client retransmet son SYN.
actors: [client, "pare-feu de ch06-s", "pile TCP de ch06-s"]
steps:
  - client -> pile TCP de ch06-s: SYN vers le port 81
  - pile TCP de ch06-s --> client: RST, ACK
  - note client: Connection refused, en 0 ms
  - == port 80, règle drop ==
  - client -> pare-feu de ch06-s: SYN vers le port 80
  - note pare-feu de ch06-s: jeté sans réponse
  - client -> pare-feu de ch06-s: SYN retransmis 1 s plus tard
  - client -> pare-feu de ch06-s: puis toutes les secondes
  - note client: timed out après 5 s (limite de curl)
```

Le premier cas est réglé par la RFC 9293 : quand un segment arrive pour une connexion qui
n'existe pas, la pile répond par un RST, sauf si le segment est lui-même un RST. Le client
reçoit ce RST et `connect()` échoue aussitôt avec l'erreur ECONNREFUSED. L'information est
précieuse : la machine est joignable, la route aller et retour fonctionne, et aucun
pare-feu sur le chemin n'a bloqué. Il reste à chercher pourquoi le service n'écoute pas :
processus arrêté, mauvais port, ou écoute sur 127.0.0.1 au lieu de toutes les adresses.

Le second cas ne laisse aucune trace chez le client. Le SYN part et rien ne revient. Le
client ne peut pas savoir si le paquet s'est perdu à l'aller, si la réponse s'est perdue au
retour, ou si une règle l'a jeté. Il retransmet donc le SYN. Sur ce noyau 6.8, les cinq
premières retransmissions partent à une seconde d'intervalle, puis l'intervalle double
(2 s, 4 s, 8 s…). Avec les réglages par défaut, `tcp_syn_retries` à 6 et
`tcp_syn_linear_timeouts` à 4, la documentation du noyau annonce la dernière
retransmission à 67 secondes et l'abandon à 131 secondes, si l'application n'a pas son
propre délai. Les coupables habituels sont une règle `drop` de
pare-feu, sur la machine ou dans le réseau, une route de retour manquante, ou une machine éteinte dont plus personne ne répond aux requêtes ARP.

Un pare-feu peut aussi refuser activement, avec une règle `reject` qui renvoie un RST ou un
message ICMP. Le client voit alors une erreur immédiate, comme si le port était fermé ; c'est
pourquoi un « refused » prouve que quelque chose a répondu, pas forcément le serveur.

En UDP, il n'y a ni connexion ni RST. Quand un datagramme arrive sur un port fermé, la pile
renvoie un message ICMP de type 3, code 3, « port unreachable ». Un client qui a appelé
`connect()` sur sa socket UDP reçoit alors ECONNREFUSED au prochain appel, ce que `dig`
affiche comme « connection refused ». Un datagramme filtré, lui, se traduit seulement par
l'expiration du délai de l'application.

Les deux pannes TCP se rejouent dans la chaîne « Une connexion TCP, de connect() à close() » de la page Chaînes : ses pannes sur le port fermé et
« Un pare-feu jette le SYN sans répondre » montrent où le trajet s'arrête dans chaque cas.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2, avec un serveur HTTP sur le port 80 de `ch06-s` : la question
[[tcp-ports]] les crée. Lance une capture sur le serveur dans un second terminal.

```bash
sudo ip netns exec ch06-s tcpdump -lni veth-s 'not arp'
```

- `-lni` : les trois options suivantes, groupées.
- `-l` : vide la sortie ligne par ligne, pour la lire en direct.
- `-n` : n'affiche pas de noms, seulement les adresses et les ports.
- `-i veth-s` : l'interface du serveur.
- `'not arp'` : filtre, cache les requêtes ARP.

Avant de lancer chaque commande, prédis le message de `curl` et le temps qu'il mettra.
D'abord un port où personne n'écoute :

```bash
sudo ip netns exec ch06-c curl -sS -m 5 http://10.6.0.2:81/
```

- `-sS` : les deux options suivantes, groupées.
- `-s` : mode silencieux.
- `-S` : affiche quand même l'erreur.
- `-m 5` : abandonne après cinq secondes au total.

```console
curl: (7) Failed to connect to 10.6.0.2 port 81 after 0 ms: Couldn't connect to server
```

Ajoute ensuite une règle qui jette le port 80 dans le serveur, puis recommence sur ce port.

```bash
sudo ip netns exec ch06-s nft add table inet ch06
sudo ip netns exec ch06-s nft add chain inet ch06 in '{ type filter hook input priority 0; }'
sudo ip netns exec ch06-s nft add rule inet ch06 in tcp dport 80 drop
sudo ip netns exec ch06-c curl -sS -m 5 http://10.6.0.2/
```

- `add table inet ch06` : crée une table nftables `ch06` pour IPv4 et IPv6.
- `type filter hook input priority 0` : la chaîne filtre les paquets destinés à la machine.
- `tcp dport 80 drop` : jette sans réponse tout segment TCP vers le port 80.

```console
curl: (28) Connection timed out after 5002 milliseconds
```

Enfin, une requête DNS en UDP vers un port 53 où rien n'écoute :

```bash
sudo ip netns exec ch06-c dig +tries=1 +time=2 @10.6.0.2 lab.test
```

- `+tries=1` : une seule tentative.
- `+time=2` : deux secondes d'attente au plus.
- `@10.6.0.2` : interroge ce serveur au lieu de celui du système.

```console
;; communications error to 10.6.0.2#53: connection refused
[…]
;; no servers could be reached
```

La capture du serveur résume les trois cas :

```console
03:39:37.239446 IP 10.6.0.1.56386 > 10.6.0.2.81: Flags [S], seq 1213001079, win 64240, options [mss 1460,sackOK,TS val 1533434915 ecr 0,nop,wscale 7], length 0
03:39:37.239457 IP 10.6.0.2.81 > 10.6.0.1.56386: Flags [R.], seq 0, ack 1213001080, win 0, length 0
03:39:37.285445 IP 10.6.0.1.41196 > 10.6.0.2.80: Flags [S], seq 2703682490, win 64240, options [mss 1460,sackOK,TS val 1505522887 ecr 0,nop,wscale 7], length 0
03:39:38.339663 IP 10.6.0.1.41196 > 10.6.0.2.80: Flags [S], seq 2703682490, win 64240, options [mss 1460,sackOK,TS val 1505523942 ecr 0,nop,wscale 7], length 0
03:39:39.363611 IP 10.6.0.1.41196 > 10.6.0.2.80: Flags [S], seq 2703682490, win 64240, options [mss 1460,sackOK,TS val 1505524966 ecr 0,nop,wscale 7], length 0
03:39:40.387617 IP 10.6.0.1.41196 > 10.6.0.2.80: Flags [S], seq 2703682490, win 64240, options [mss 1460,sackOK,TS val 1505525990 ecr 0,nop,wscale 7], length 0
03:39:41.412592 IP 10.6.0.1.41196 > 10.6.0.2.80: Flags [S], seq 2703682490, win 64240, options [mss 1460,sackOK,TS val 1505527015 ecr 0,nop,wscale 7], length 0
03:39:42.305047 IP 10.6.0.1.35490 > 10.6.0.2.53: 27096+ [1au] A? lab.test. (49)
03:39:42.305066 IP 10.6.0.2 > 10.6.0.1: ICMP 10.6.0.2 udp port 53 unreachable, length 85
```

Le RST `[R.]` répond en onze microsecondes. Le SYN vers le port 80 repart cinq fois avec le
même numéro de séquence, une fois par seconde, sans jamais de réponse. La capture voit ces
SYN parce que `tcpdump` lit les paquets avant le pare-feu. Retire la règle :

```bash
sudo ip netns exec ch06-s nft delete table inet ch06
```

- `delete table inet ch06` : supprime la table et toutes ses règles.

## Idée reçue

« Timed out, donc le serveur est trop lent. » Un serveur lent a déjà accepté la connexion :
la poignée de main est faite par le noyau, et c'est la réponse applicative qui tarde. Un
« connection timed out » au moment de la connexion veut dire qu'aucun SYN-ACK n'est revenu,
ce qui désigne le réseau ou un filtrage, pas la lenteur de l'application.

## Relances probables

**Comment distingues-tu un paquet perdu à l'aller d'une réponse perdue au retour ?** Je
capture des deux côtés. Si le SYN arrive sur le serveur et qu'un SYN-ACK en repart sans
atteindre le client, le problème est sur le chemin de retour, souvent une route asymétrique
ou un pare-feu à états qui n'a pas vu l'aller.

**Pourquoi choisir `reject` plutôt que `drop` dans un pare-feu ?** `reject` renvoie une
erreur immédiate, un message ICMP ou un RST TCP, donc le client échoue vite au
lieu d'attendre deux minutes. `drop` ne révèle rien à un attaquant, mais fait attendre les
clients légitimes jusqu'à leur délai d'expiration.

**Que se passe-t-il quand la file d'attente du serveur est pleine ?** Linux jette le SYN au
lieu de répondre, et le client voit des retransmissions comme pour un pare-feu. La question
[[tcp-backlog]] le montre.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5.2 — RFC 9293, section 3.5.2 « Reset Generation » : un segment destiné à une connexion inexistante reçoit un RST.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_syn_retries` et `tcp_syn_linear_timeouts` : délais de 1, 1, 1, 1, 1, 2, 4 secondes…, dernière retransmission à 67 s et abandon à 131 s avec les valeurs par défaut.
- #link https://www.iana.org/assignments/icmp-parameters — Registre IANA des paramètres ICMP : type 3 « Destination Unreachable », code 3 « Port Unreachable ».
- #link https://man7.org/linux/man-pages/man7/udp.7.html — udp(7) : les erreurs ICMP remontées sur une socket UDP connectée, dont ECONNREFUSED.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8), sections « REJECT STATEMENT » et « VERDICT STATEMENTS » : `reject` renvoie un message ICMP ou un RST puis jette le paquet, `drop` le jette sans rien renvoyer.
