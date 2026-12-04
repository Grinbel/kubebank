---
id: tcp-etats
titre: "Comment lis-tu les états TCP de ss : LISTEN, ESTAB, TIME-WAIT, CLOSE-WAIT ?"
niveau: 2
tags: [tcp, ss, etats, depannage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury te montre une sortie de `ss` avec des centaines de CLOSE-WAIT ou de TIME-WAIT et
attend que tu dises de quel côté vient le problème. Il vérifie que tu relies chaque état à
celui qui a fermé la connexion. Proposer de « régler un sysctl » contre des CLOSE-WAIT, qui
sont un bogue de l'application, est la réponse qui l'inquiète.

## Réponse en 30 secondes

Chaque côté d'une connexion TCP suit sa propre machine à états. LISTEN est une socket de
serveur qui attend des connexions, ESTAB une connexion établie où les données circulent. Le
côté qui ferme en premier envoie un FIN et passe par FIN-WAIT-1, FIN-WAIT-2, puis TIME-WAIT,
où il reste 60 secondes sous Linux. Le côté qui reçoit ce FIN passe en CLOSE-WAIT et y reste
tant que son application n'a pas appelé `close()`. Beaucoup de TIME-WAIT, c'est normal sur
une machine qui ferme beaucoup de connexions. Des CLOSE-WAIT qui s'accumulent désignent
une application qui oublie de fermer ses sockets : on corrige le code, pas le noyau.

## Comprendre

Dans le laboratoire, un petit serveur Python sur le port 9000 accepte les connexions et ne
les ferme jamais. Un client en ouvre deux, puis ferme la première. Voici ce que `ss -tan`
affiche une seconde plus tard, d'abord sur le serveur, puis sur le client.

```console
State      Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN     0      8            0.0.0.0:9000      0.0.0.0:*
[…]
CLOSE-WAIT 1      0           10.6.0.2:9000     10.6.0.1:56952
ESTAB      0      0           10.6.0.2:9000     10.6.0.1:56960
[…]
State      Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess
FIN-WAIT-2 0      0           10.6.0.1:56952     10.6.0.2:9000
ESTAB      0      0           10.6.0.1:56960     10.6.0.2:9000
```

La connexion 56960 est ESTAB des deux côtés. La connexion 56952 est asymétrique : le client
a envoyé son FIN, le noyau du serveur l'a acquitté et a passé la socket en CLOSE-WAIT, puis
le client attend en FIN-WAIT-2 un FIN qui ne vient pas, parce que l'application du serveur
n'a jamais appelé `close()`. Le `Recv-Q 1` du CLOSE-WAIT compte le FIN reçu et pas encore lu.

```diagram
type: sequence
caption: Le premier à fermer finit en TIME-WAIT ; l'autre reste en CLOSE-WAIT tant que son application n'a pas fermé.
actors: [client, serveur]
steps:
  - note client: ESTAB
  - note serveur: ESTAB
  - client => serveur: FIN (l'application client ferme)
  - note client: FIN-WAIT-1
  - serveur --> client: ACK, envoyé par le noyau
  - note client: FIN-WAIT-2
  - note serveur: CLOSE-WAIT, jusqu'au close()
  - == l'application serveur appelle close() ==
  - serveur -> client: FIN
  - note serveur: LAST-ACK
  - client --> serveur: ACK
  - note client: TIME-WAIT, 60 s
```

La machine à états est définie par la RFC 9293, et chaque côté y avance selon deux sources :
les appels de son application et les segments reçus. Le noyau acquitte un FIN tout seul,
mais il ne peut pas envoyer le FIN de l'application à sa place, parce que l'application a
peut-être encore des données à écrire : c'est la connexion à moitié fermée. CLOSE-WAIT est
donc l'état où le noyau attend l'application. Une socket qui y reste longtemps est presque
toujours une socket oubliée : un chemin d'erreur qui ne ferme pas, un pool de connexions
qui ne détecte pas les connexions fermées par le pair. Chaque CLOSE-WAIT garde un
descripteur de fichier ouvert, et le processus finit par atteindre sa limite et échouer avec
« Too many open files ».

FIN-WAIT-2 est l'état miroir, chez celui qui a fermé. Si son application a lâché la socket,
le noyau ne l'y garde pas indéfiniment : `tcp_fin_timeout`, 60 secondes par défaut, borne
la durée de vie d'une telle connexion orpheline.

TIME-WAIT arrive chez le premier à fermer, après le dernier ACK. Il protège contre les
segments en retard et garantit que le dernier ACK peut être renvoyé ; il dure 60 secondes
sous Linux, valeur fixée dans le code du noyau. La question [[tcp-time-wait]] le détaille.

Deux autres états se voient pendant l'ouverture. SYN-SENT est un client qui a envoyé son SYN
et attend la réponse : beaucoup de SYN-SENT désignent une destination injoignable ou une
file pleine. SYN-RECV est un serveur qui a répondu SYN-ACK et attend le dernier ACK.

Pour voir chaque état apparaître au fil d'une connexion, ouvre la chaîne « Une connexion TCP, de connect() à close() » de la page Chaînes ;
sa panne « L'application ne ferme pas : CLOSE-WAIT s'accumule » reprend le cas du serveur qui oublie de fermer.

## Vérifie-le toi-même

Il te faut deux espaces de noms réseau reliés par une paire veth, `ch06-c` en 10.6.0.1 et
`ch06-s` en 10.6.0.2 : la question [[tcp-ports]] les crée. Lance dans le serveur un programme
qui accepte des connexions et ne les ferme jamais.

```bash
sudo ip netns exec ch06-s python3 -c '
import socket
s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind(("0.0.0.0",9000)); s.listen(8)
k=[]
while True:
    c,_=s.accept(); k.append(c)
' &
```

- `-c` (de `python3`) : exécute le programme donné entre apostrophes.
- `SO_REUSEADDR` : permet de relancer le serveur sur le même port sans attendre.
- `listen(8)` : ouvre la socket aux connexions, avec une file de huit.

Dans le client, ouvre deux connexions, ferme la première après une seconde et garde le
processus en vie.

```bash
sudo ip netns exec ch06-c python3 -c '
import socket,time
a=socket.create_connection(("10.6.0.2",9000)); b=socket.create_connection(("10.6.0.2",9000)); time.sleep(1); a.close(); time.sleep(300)
' &
```

- `create_connection` : fait la poignée de main TCP vers l'adresse et le port donnés.
- `a.close()` : ferme la première connexion, ce qui envoie un FIN.

Prédis l'état de la connexion fermée, côté serveur puis côté client, avant de regarder.

```bash
sudo ip netns exec ch06-s ss -tan
sudo ip netns exec ch06-c ss -tan
```

- `-tan` : les trois options suivantes, groupées.
- `-t` : seulement les sockets TCP.
- `-a` : toutes les sockets, en écoute comme connectées.
- `-n` : numéros de port, pas de noms de service.

Le premier bloc vient du serveur, le second du client.

```console
State      Recv-Q Send-Q Local Address:Port Peer Address:Port Process
LISTEN     0      8            0.0.0.0:9000      0.0.0.0:*
[…]
CLOSE-WAIT 1      0           10.6.0.2:9000     10.6.0.1:56952
ESTAB      0      0           10.6.0.2:9000     10.6.0.1:56960
[…]
State      Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess
FIN-WAIT-2 0      0           10.6.0.1:56952     10.6.0.2:9000
ESTAB      0      0           10.6.0.1:56960     10.6.0.2:9000
```

En production, compte les états plutôt que de les lire un par un.

```bash
sudo ip netns exec ch06-s ss -tan state close-wait
```

- `state close-wait` : filtre de `ss`, ne garde que les sockets dans cet état.

```console
Recv-Q Send-Q Local Address:Port Peer Address:Port Process
1      0           10.6.0.2:9000     10.6.0.1:56952
```

## Idée reçue

« Les CLOSE-WAIT finiront par expirer, comme les TIME-WAIT. » Aucun minuteur du noyau ne
fait sortir une socket de CLOSE-WAIT : c'est l'application qui doit fermer. Les CLOSE-WAIT
durent donc jusqu'au redémarrage du processus, ce qui explique les fuites qui disparaissent
« toutes seules » à chaque déploiement.

## Relances probables

**Qui a fermé la connexion, si tu vois TIME-WAIT côté client ?** Le client, puisque TIME-WAIT
n'apparaît que chez le premier à envoyer un FIN. Un serveur HTTP qui ferme lui-même ses
connexions accumule donc les TIME-WAIT de son côté.

**Comment trouves-tu le processus qui garde des CLOSE-WAIT ?** `ss -tanp state close-wait`
affiche le processus et le descripteur. On compare ensuite avec `ls /proc/<pid>/fd | wc -l`
et la limite `ulimit -n` du processus.

**Que veut dire un SYN-SENT qui dure ?** Le client attend un SYN-ACK qui ne vient pas : paquet
filtré, hôte éteint ou file d'attente pleine. Les questions [[tcp-refused-timeout]] et
[[tcp-backlog]] distinguent ces cas.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.3.2 — RFC 9293, section 3.3.2 « State Machine Overview » : les onze états et le diagramme de transitions.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.6.1 — RFC 9293, section 3.6.1 « Half-Closed Connections » : un côté peut fermer son sens d'émission et continuer à recevoir.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `tcp_fin_timeout` : durée de vie d'une connexion orpheline en FIN_WAIT_2, 60 secondes par défaut.
- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : les options `-t`, `-a`, `-n`, `-p` et les filtres `state`.
- #link https://github.com/torvalds/linux/blob/v6.8/include/net/tcp.h — Noyau Linux 6.8, `include/net/tcp.h` : `TCP_TIMEWAIT_LEN` vaut 60 secondes.
