---
id: adr-double-pile
titre: "Double pile IPv4 et IPv6 : quels pièges en production ?"
niveau: 4
tags: [ipv6, double-pile, rfc6724, pare-feu]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu as exploité un service en double pile, pas seulement activé
IPv6. Il attend trois pièges concrets : le pare-feu écrit pour IPv4 seulement, la socket
IPv6 qui reçoit aussi l'IPv4, et le choix de l'adresse par le client, avec Happy Eyeballs
qui masque les pannes. Celui qui dit « IPv6 marche tout seul à côté » n'a jamais eu
l'incident.

## Réponse en 30 secondes

En double pile, chaque machine a une adresse IPv4 et une IPv6, et chaque flux choisit l'une
des deux. Le premier piège est le pare-feu : une règle `iptables` ou une table nftables de
famille `ip` ne filtre que l'IPv4, et le même port reste ouvert en IPv6. Le deuxième est
l'écoute : sous Linux, une socket IPv6 liée à `::` reçoit aussi l'IPv4 tant que
`bindv6only` vaut 0, et `ss` l'affiche comme `*:8080`. Le troisième est le choix du client :
la RFC 6724 classe les adresses et préfère l'IPv6, et Happy Eyeballs retombe sur l'IPv4 en
quelques centaines de millisecondes, ce qui cache une IPv6 cassée au lieu de la signaler.

## Comprendre

Le labo de cette question part d'un serveur minimal qui ouvre une socket IPv6 et la lie à
`::`, l'adresse « toutes les interfaces » d'IPv6, port 8080. On lui ajoute ensuite une
règle de pare-feu écrite comme on l'écrit depuis vingt ans, en IPv4. Le résultat surprend :
le port est fermé en IPv4 et grand ouvert en IPv6.

```diagram
type: blocks
caption: Une seule socket [::]:8080 sert les deux familles. La table nftables de famille ip ne voit que l'IPv4 ; la famille inet couvre les deux.
nodes:
  - {id: c4, label: client IPv4, sub: "127.0.0.1", at: [1, 1], style: ext}
  - {id: c6, label: client IPv6, sub: "::1", at: [1, 2], style: ext}
  - {id: fw4, label: "table ip filtre", sub: "tcp dport 8080 drop", at: [2, 1]}
  - {id: sock, label: "socket AF_INET6 [::]:8080", sub: "bindv6only = 0 : vue *:8080", at: [3, 1], style: accent}
  - {id: app, label: application, sub: "IPv4 vue en ::ffff:a.b.c.d", at: [4, 1]}
edges:
  - c4 -> fw4
  - fw4 --> sock: jeté
  - c6 -> sock: passe
  - sock -> app
```

Le premier piège tient à la façon dont Linux sépare les familles. Les commandes `iptables`
et `ip6tables` gèrent deux jeux de règles distincts. En nftables, une table de famille `ip`
ne voit que l'IPv4, une table `ip6` que l'IPv6, et seule la famille `inet` voit les deux.
Une politique de filtrage relue et validée pour l'IPv4 peut donc laisser l'IPv6 sans aucune
règle. Le risque grandit avec SLAAC, parce qu'une machine obtient une adresse IPv6 globale
dès qu'un routeur l'annonce, sans qu'on ait rien configuré.

Le deuxième piège est la socket double pile. Une socket IPv6 accepte aussi les connexions
IPv4, qui lui arrivent sous la forme d'adresses IPv4 mappées, ::ffff:127.0.0.1 par exemple.
C'est le comportement par défaut de Linux, réglé par le sysctl `net.ipv6.bindv6only`, qui
vaut 0, et modifiable socket par socket avec l'option `IPV6_V6ONLY`. Les journaux
d'application montrent alors des adresses ::ffff:, qui cassent les listes d'autorisation
écrites en 10.0.0.0/8. Et un service qui ouvre aussi une socket IPv4 sur le même port
échoue avec « address already in use », puisque IPv4 et IPv6 partagent l'espace des ports.

Le troisième piège est côté client. Quand un nom a des enregistrements A et AAAA, le
système trie les adresses selon la politique de la RFC 6724 : par défaut l'IPv6 globale
l'emporte sur l'IPv4. Si le chemin IPv6 est cassé, un client naïf attend l'expiration de
la connexion avant d'essayer l'IPv4. Happy Eyeballs, version 2 dans la RFC 8305, lance
l'IPv6 puis l'IPv4 avec un délai recommandé de 250 ms. L'utilisateur ne voit rien, mais la
panne IPv6 reste en place et seule une supervision par famille la révèle.

La politique de la RFC 6724 vient d'ailleurs de changer. La RFC 10076, publiée en novembre
2026, place les ULA, fc00::/7, au-dessus de l'IPv4, alors qu'elles étaient en dessous. Les
systèmes qui appliqueront cette mise à jour préféreront une adresse fd00:: à une adresse
privée IPv4 pour joindre un service interne, ce qui change le chemin réellement emprunté.

## Vérifie-le toi-même

Crée un namespace, active sa boucle locale et lance un serveur qui écoute en IPv6 sur
`::`, port 8080, pendant une minute.

```bash
sudo ip netns add adr-ds
sudo ip -n adr-ds link set lo up
sudo ip netns exec adr-ds python3 -c 'import socket,time; s=socket.socket(socket.AF_INET6); s.bind(("::",8080)); s.listen(); time.sleep(60)' &
```

- `ip netns add adr-ds` : crée un namespace réseau vide.
- `-n adr-ds link set lo up` : active l'interface de boucle locale du namespace.
- `python3 -c` : exécute le programme passé entre guillemets.
- `socket.AF_INET6` : une socket IPv6, sans toucher à l'option `IPV6_V6ONLY`.
- `&` : lance le serveur en arrière-plan.

Prédis si une connexion IPv4 à 127.0.0.1 aboutira, puis vérifie.

```bash
sudo ip netns exec adr-ds sysctl net.ipv6.bindv6only
sudo ip netns exec adr-ds ss -ltn
sudo ip netns exec adr-ds nc -zv -w1 127.0.0.1 8080
sudo ip netns exec adr-ds nc -zv -w1 ::1 8080
```

- `sysctl net.ipv6.bindv6only` : lit la valeur par défaut de `IPV6_V6ONLY`.
- `ss -ltn` : `-l` les sockets en écoute, `-t` en TCP, `-n` sans traduire les numéros.
- `nc -zv` : `-z` ouvre la connexion sans rien envoyer, `-v` affiche le résultat.
- `-w1` : abandonne au bout d'une seconde.

```console
net.ipv6.bindv6only = 0
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      128                *:8080            *:*          
Connection to 127.0.0.1 8080 port [tcp/http-alt] succeeded!
Connection to ::1 8080 port [tcp/http-alt] succeeded!
```

`*:8080` signale la socket double pile. Ferme maintenant le port avec une table nftables
de famille `ip`, comme on le ferait pour de l'IPv4.

```bash
sudo ip netns exec adr-ds nft add table ip filtre
sudo ip netns exec adr-ds nft add chain ip filtre entree '{ type filter hook input priority 0; }'
sudo ip netns exec adr-ds nft add rule ip filtre entree tcp dport 8080 drop
sudo ip netns exec adr-ds nc -zv -w1 127.0.0.1 8080
sudo ip netns exec adr-ds nc -zv -w1 ::1 8080
```

- `add table ip filtre` : une table de famille `ip`, qui ne voit que l'IPv4.
- `type filter hook input priority 0` : une chaîne de filtrage branchée sur le trafic
  entrant destiné à la machine.
- `tcp dport 8080 drop` : jette les segments TCP vers le port 8080.

```console
nc: connect to 127.0.0.1 port 8080 (tcp) timed out: Operation now in progress
Connection to ::1 8080 port [tcp/http-alt] succeeded!
```

L'IPv4 est bloquée, l'IPv6 passe. Remplace la table par une table de famille `inet`.

```bash
sudo ip netns exec adr-ds nft delete table ip filtre
sudo ip netns exec adr-ds nft add table inet filtre
sudo ip netns exec adr-ds nft add chain inet filtre entree '{ type filter hook input priority 0; }'
sudo ip netns exec adr-ds nft add rule inet filtre entree tcp dport 8080 drop
sudo ip netns exec adr-ds nc -zv -w1 ::1 8080
```

- `delete table ip filtre` : supprime la table et ses règles.
- `add table inet filtre` : une table de famille `inet`, qui voit l'IPv4 et l'IPv6.

```console
nc: connect to ::1 port 8080 (tcp) timed out: Operation now in progress
```

Arrête le serveur, retire la table, passe `bindv6only` à 1 et relance le même serveur.

```bash
kill %1
sudo ip netns exec adr-ds nft delete table inet filtre
sudo ip netns exec adr-ds sysctl -w net.ipv6.bindv6only=1
sudo ip netns exec adr-ds python3 -c 'import socket,time; s=socket.socket(socket.AF_INET6); s.bind(("::",8080)); s.listen(); time.sleep(60)' &
sudo ip netns exec adr-ds ss -ltn
sudo ip netns exec adr-ds nc -zv -w1 127.0.0.1 8080
sudo ip netns exec adr-ds nc -zv -w1 ::1 8080
```

- `kill %1` : arrête la tâche de fond numéro 1, le premier serveur.
- `sysctl -w net.ipv6.bindv6only=1` : les nouvelles sockets IPv6 n'acceptent plus l'IPv4.

```console
net.ipv6.bindv6only = 1
State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess
LISTEN 0      128             [::]:8080         [::]:*          
nc: connect to 127.0.0.1 port 8080 (tcp) failed: Connection refused
Connection to ::1 8080 port [tcp/http-alt] succeeded!
```

La socket s'affiche maintenant `[::]:8080` et refuse l'IPv4 : il faudrait une seconde
socket IPv4. Nettoie.

```bash
kill %1
sudo ip netns del adr-ds
```

- `kill %1` : arrête le serveur.
- `ip netns del adr-ds` : supprime le namespace.

## Idée reçue

« Nous n'avons pas déployé IPv6, donc il n'y a rien à filtrer. » Toute interface Linux
active a une adresse link-local, et SLAAC lui donne une adresse globale dès qu'un routeur
annonce un préfixe. Les services liés à `::` y répondent. Une politique de pare-feu qui ne
couvre pas l'IPv6 laisse donc une porte ouverte, même sur un réseau qu'on croit IPv4 seul.

## Relances probables

- **Comment forcer un client à utiliser l'IPv4 ou l'IPv6 ?** Par les options de l'outil,
  `curl -4` ou `-6`, ou globalement par la table de politique de la RFC 6724, que la glibc
  lit dans `/etc/gai.conf`. Changer la préférence globale est un pansement, la vraie
  correction est de réparer le chemin cassé.
- **D'où vient l'adresse IPv6 qu'un hôte utilise par défaut ?** De SLAAC ou de DHCPv6, et
  le choix de la source suit aussi la RFC 6724, qui préfère par exemple une adresse
  temporaire si elle est activée, voir [[adr-ipv6-autoconfig]].
- **Et dans un cluster Kubernetes ?** La double pile y concerne les Pods et les Services,
  avec une famille par adresse et des politiques réseau à écrire pour les deux. Le modèle
  réseau des Pods est présenté dans [[svc-modele-reseau-cni]].

## Ce qui distingue une réponse senior

Un senior supervise chaque famille séparément : une sonde en IPv4 et une en IPv6 vers le
même service, parce que Happy Eyeballs rend une moitié cassée invisible aux utilisateurs.
Il écrit ses règles de pare-feu en famille `inet` et ses listes d'autorisation en tenant
compte des adresses ::ffff:. Il sait aussi que la RFC 10076, toute récente, change l'ordre
de préférence des ULA face à l'IPv4, et que les systèmes ne l'appliqueront pas tous au même
rythme : pendant la transition, deux clients du même réseau peuvent choisir des chemins
différents vers le même nom.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc6724.html#section-2.1 — RFC 6724, section 2.1 « Policy Table » : la table de politique par défaut, où ::/0 a la priorité 40 et ::ffff:0:0/96, l'IPv4, 35.
- #link https://www.rfc-editor.org/rfc/rfc10076.html#section-3.1 — RFC 10076, section 3.1 « Policy Table Update » : fc00::/7 passe à 30 et ::ffff:0:0/96 à 20, ce qui place les ULA au-dessus de l'IPv4.
- #link https://www.rfc-editor.org/rfc/rfc8305.html#section-8 — RFC 8305, section 8 « Summary of Configurable Values » : délai de résolution de 50 ms et délai entre tentatives de connexion recommandé à 250 ms.
- #link https://man7.org/linux/man-pages/man7/ipv6.7.html — ipv6(7) : une socket IPv6 reçoit les connexions IPv4 sous forme d'adresses mappées, et IPv4 et IPv6 partagent l'espace des ports.
- #link https://man7.org/linux/man-pages/man2/IPV6_V6ONLY.2const.html — IPV6_V6ONLY(2const) : l'option qui restreint une socket IPv6 à l'IPv6.
- #link https://docs.kernel.org/networking/ip-sysctl.html — IP Sysctl, entrée `bindv6only` : valeur par défaut de `IPV6_V6ONLY`, 0 pour accepter les adresses IPv4 mappées.
- #link https://www.netfilter.org/projects/nftables/manpage.html — nft(8), section « IPv4/IPv6/Inet address families » : la famille `ip` pour l'IPv4, `ip6` pour l'IPv6, `inet` pour les deux.
- #link https://man7.org/linux/man-pages/man5/gai.conf.5.html — gai.conf(5) : le fichier où la glibc lit la table de politique utilisée par getaddrinfo pour trier les adresses.
