---
id: tcp-ports
titre: "Qu'est-ce qu'un port, et que veut dire « écouter sur 0.0.0.0:80 » ?"
niveau: 1
tags: [tcp, ports, socket, ss]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu relies un port à une socket et à un processus, et que tu sais lire
l'adresse d'écoute. La panne classique derrière la question est un service qui écoute sur
127.0.0.1 et que personne ne joint depuis l'extérieur. Confondre port et processus, ou
ignorer d'où vient le port du client, est la réponse qui l'inquiète.

## Réponse en 30 secondes

Un port est un numéro de 16 bits qui désigne, sur une machine, la socket à laquelle remettre
un segment. Une connexion TCP est identifiée par quatre valeurs : adresse et port du client,
adresse et port du serveur. Le serveur choisit un port connu, 80 ou 443 ; le client reçoit du
noyau un port éphémère, entre 32768 et 60999 par défaut sous Linux. « Écouter sur
0.0.0.0:80 » veut dire accepter les connexions vers le port 80 sur toutes les adresses IPv4
de la machine. Écouter sur 127.0.0.1 ne les accepte que depuis la machine elle-même. Je le
vérifie avec `ss -ltnp`, qui montre l'adresse d'écoute et le processus propriétaire.

## Comprendre

Sur le serveur `ch06-s` du laboratoire tournent deux petits serveurs HTTP. L'un a été lancé
avec l'adresse 0.0.0.0 et le port 80, l'autre avec 127.0.0.1 et le port 8080. Depuis le
client `ch06-c`, le port 80 répond et le port 8080 renvoie « Couldn't connect to server ». Le
second serveur tourne pourtant bien : il n'écoute simplement pas sur l'adresse que le client
vise.

```diagram
type: blocks
caption: Le noyau du serveur cherche une socket qui écoute sur le port et l'adresse visés ; 127.0.0.1 n'est joignable que de l'intérieur.
nodes:
  - {id: cli, label: client ch06-c, sub: "10.6.0.1, port 57026", at: [1, 1], style: ext}
  - {id: s80, label: "socket 0.0.0.0:80", sub: "toutes les adresses", at: [2, 1], style: accent}
  - {id: s8080, label: "socket 127.0.0.1:8080", sub: "boucle locale seulement", at: [2, 2]}
  - {id: loc, label: client local, sub: "dans ch06-s", at: [3, 2], style: ext}
groups:
  - {label: "serveur ch06-s, 10.6.0.2", from: [2, 1], to: [3, 2]}
edges:
  - cli -> s80: "vers 10.6.0.2:80"
  - loc -> s8080: "vers 127.0.0.1:8080"
```

Une socket est l'objet du noyau par lequel un programme envoie et reçoit des données sur le
réseau ; le programme la manipule comme un fichier ouvert. Un serveur crée une socket, la lie
à une adresse et à un port avec `bind()`, puis l'ouvre aux connexions avec `listen()`. Le
port n'appartient donc pas à un programme mais à une socket, et `ss -p` remonte de la socket
au processus qui la détient.

L'adresse liée décide d'où l'on peut se connecter. 0.0.0.0 est l'adresse « non précisée » :
la socket reçoit tout segment destiné au port 80, quelle que soit l'adresse IPv4 locale
visée. 127.0.0.1 est l'adresse de boucle locale, qui n'existe qu'à l'intérieur de la machine,
donc aucun paquet venu du réseau ne peut la viser. C'est le réglage par défaut prudent de
beaucoup de bases de données et de tableaux de bord, et la cause de nombreux « ça marche en
local mais pas depuis l'autre machine ». En IPv6, l'équivalent de 0.0.0.0 s'écrit `[::]`.

Le client, lui, ne choisit presque jamais son port. Au `connect()`, le noyau lui attribue un
port éphémère pris dans `net.ipv4.ip_local_port_range`, 32768 à 60999 par défaut, ce qui
donne 28 232 ports. L'IANA recommande une autre plage, 49152 à 65535, et d'autres systèmes la
suivent : la plage est donc un réglage local, pas une règle du protocole. Comme une
connexion est identifiée par le quadruplet complet, un serveur sur le port 80 accepte des
milliers de clients sans manquer de ports. C'est le client qui s'épuise quand il ouvre des
milliers de connexions vers une même adresse et un même port, cas typique d'un proxy ou d'une
passerelle NAT.

Les ports inférieurs à 1024, dits bien connus, sont attribués par l'IANA à des services
standard : 22 pour SSH, 53 pour DNS, 80 et 443 pour HTTP et HTTPS. Sous Linux, lier un port
de cette plage demande des droits d'administrateur ou la capacité `CAP_NET_BIND_SERVICE`.

## Vérifie-le toi-même

Crée deux espaces de noms réseau, un client et un serveur, reliés par une paire veth : deux
interfaces virtuelles qui se comportent comme les deux bouts d'un câble.

```bash
sudo ip netns add ch06-c && sudo ip netns add ch06-s
sudo ip link add veth-c netns ch06-c type veth peer name veth-s netns ch06-s
sudo ip -n ch06-c addr add 10.6.0.1/24 dev veth-c && sudo ip -n ch06-s addr add 10.6.0.2/24 dev veth-s
sudo ip -n ch06-c link set veth-c up && sudo ip -n ch06-s link set veth-s up && sudo ip -n ch06-s link set lo up
```

- `ip netns add ch06-c` : crée l'espace de noms réseau `ch06-c`, avec sa propre pile réseau.
- `type veth peer name veth-s` : crée la paire, `veth-c` d'un côté et `veth-s` de l'autre.
- `netns ch06-c` : place l'interface créée directement dans cet espace de noms.
- `-n ch06-c` : exécute la commande `ip` dans l'espace de noms `ch06-c`.
- `addr add 10.6.0.1/24 dev veth-c` : donne l'adresse et le masque à l'interface.
- `link set veth-c up` : active l'interface ; `lo` est la boucle locale, inactive à la création.

Lance les deux serveurs dans `ch06-s`, puis demande la liste des sockets en écoute. Prédis
d'abord la colonne « Local Address » de chaque ligne.

```bash
sudo ip netns exec ch06-s python3 -m http.server 80 --bind 0.0.0.0 &
sudo ip netns exec ch06-s python3 -m http.server 8080 --bind 127.0.0.1 &
sudo ip netns exec ch06-s ss -ltnp
```

- `ip netns exec ch06-s` : lance la commande qui suit dans l'espace de noms du serveur.
- `-m http.server 80` : lance le serveur HTTP de Python sur le port 80.
- `--bind 0.0.0.0` : l'adresse à laquelle le serveur lie sa socket.
- `-ltnp` : les quatre options suivantes, groupées.
- `-l` : n'affiche que les sockets en écoute.
- `-t` : seulement TCP.
- `-n` : affiche les numéros de port au lieu des noms de service.
- `-p` : affiche le processus propriétaire de chaque socket.

```console
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      5          127.0.0.1:8080      0.0.0.0:*    users:(("python3",pid=2624856,fd=3))
LISTEN 0      5            0.0.0.0:80        0.0.0.0:*    users:(("python3",pid=2624855,fd=3))
```

La colonne `Send-Q` d'une socket en écoute donne la taille de sa file d'attente, ici 5 : la
question [[tcp-backlog]] l'explique. Regarde maintenant la plage des ports éphémères, puis
connecte-toi aux deux ports depuis le client.

```bash
sudo ip netns exec ch06-c sysctl net.ipv4.ip_local_port_range
sudo ip netns exec ch06-c curl -s -o /dev/null -w '%{http_code} %{local_port}\n' http://10.6.0.2/
sudo ip netns exec ch06-c curl -sS -o /dev/null http://10.6.0.2:8080/
```

- `sysctl net.ipv4.ip_local_port_range` : affiche la plage des ports éphémères de l'espace de noms.
- `-sS` : les deux options suivantes, groupées.
- `-s` : mode silencieux, sans barre de progression.
- `-S` : affiche quand même le message d'erreur en mode silencieux.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '%{http_code} %{local_port}\n'` : affiche le code HTTP et le port source choisi par le noyau.

```console
net.ipv4.ip_local_port_range = 32768	60999
200 57026
curl: (7) Failed to connect to 10.6.0.2 port 8080 after 0 ms: Couldn't connect to server
```

Le port source 57026 tombe bien dans la plage. Le port 8080 est refusé immédiatement, alors
que le même serveur répond depuis `ch06-s` lui-même par `curl http://127.0.0.1:8080/`.

```bash
sudo ip netns exec ch06-s curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/
```

- `-w '%{http_code}\n'` : n'affiche que le code de la réponse HTTP.

```console
200
```

Termine en supprimant les deux espaces de noms, ce qui arrête aussi leurs processus réseau.

```bash
sudo ip netns pids ch06-s | xargs -r sudo kill; sudo ip netns del ch06-c; sudo ip netns del ch06-s
```

- `ip netns pids ch06-s` : liste les processus qui tournent dans l'espace de noms.
- `xargs -r` : passe cette liste à `kill`, et ne lance rien si elle est vide.
- `ip netns del` : supprime l'espace de noms et ses interfaces.

## Idée reçue

« Un serveur web est limité à 65 535 clients, parce qu'il n'y a que 65 535 ports. » Tous les
clients arrivent sur le même port 80 du serveur ; ce qui distingue leurs connexions est le
couple adresse et port du client. La limite des ports éphémères pèse sur le client, et
seulement vers une même destination.

## Relances probables

**Deux programmes peuvent-ils écouter sur le même port ?** Pas sur la même adresse et le même
port par défaut : le second `bind()` échoue avec « Address already in use ». L'option
`SO_REUSEPORT` permet à plusieurs sockets de partager un port pour répartir la charge entre
processus.

**Que vérifies-tu quand un service répond en local mais pas depuis une autre machine ?**
D'abord `ss -ltn` pour l'adresse d'écoute, puis le pare-feu de la machine, puis les groupes
de sécurité du cloud. La question [[tcp-refused-timeout]] montre comment le message
d'erreur oriente entre ces causes.

**Que se passe-t-il quand les ports éphémères manquent ?** Le `connect()` échoue avec
« Cannot assign requested address ». Les connexions en TIME-WAIT occupent aussi des ports,
ce que traite [[tcp-time-wait]].

## Sources

- #link https://man7.org/linux/man-pages/man8/ss.8.html — ss(8) : les options `-l`, `-t`, `-n`, `-p` et les colonnes affichées.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, `ip_local_port_range` : la plage des ports locaux choisis par TCP et UDP, 32768 à 60999 par défaut.
- #link https://www.rfc-editor.org/rfc/rfc6335.html#section-6 — RFC 6335, section 6 : les plages de ports système (0-1023), utilisateur (1024-49151) et dynamique (49152-65535).
- #link https://www.iana.org/assignments/service-names-port-numbers — Registre IANA des noms de service et numéros de port : 22, 53, 80, 443.
- #link https://man7.org/linux/man-pages/man7/ip.7.html — ip(7) : `INADDR_ANY` (0.0.0.0) lie la socket à toutes les adresses locales, et les ports inférieurs à 1024 demandent `CAP_NET_BIND_SERVICE`.
- #link https://man7.org/linux/man-pages/man7/socket.7.html — socket(7) : l'option `SO_REUSEPORT`.
