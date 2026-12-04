---
id: cld-sg-nacl
titre: "Groupes de sécurité et NACL : quelles règles écris-tu pour un serveur web ?"
niveau: 2
tags: [vpc, pare-feu, conntrack, ports]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais qu'un groupe de sécurité a un état et qu'une NACL n'en a pas,
et surtout ce que cela change dans les règles. La réponse qui inquiète est une NACL qui
ouvre le port 80 en entrée et en sortie, parce que le serveur ne répond jamais depuis le
port 80 vers le port 80.

## Réponse en 30 secondes

Le groupe de sécurité s'attache à l'interface de l'instance et garde l'état des connexions.
Pour un serveur web, une règle entrante qui autorise TCP 80 et 443 suffit : les réponses
sortent d'elles-mêmes. Il n'a que des règles d'autorisation. La NACL s'attache au
sous-réseau, n'a pas d'état, évalue ses règles numérotées dans l'ordre croissant et
connaît le refus explicite. Elle doit donc autoriser chaque sens séparément : TCP 80 et 443
en entrée, et en sortie les réponses vers les ports éphémères des clients, de 1024 à 65535
pour couvrir tous les systèmes. Si le serveur ouvre lui-même des connexions, il faut aussi
le retour en entrée vers ses propres ports éphémères.

## Comprendre

Une connexion TCP a deux sens. Le client choisit un port source éphémère, un port
temporaire tiré dans une plage propre à son système, et vise le port 80 du serveur. La
réponse part du port 80 vers ce port éphémère. Un filtre sans état voit ces deux paquets
comme deux flux sans rapport, et il faut une règle pour chacun.

Le laboratoire le montre avec deux namespaces : `ch10-web`, en 10.20.1.10, sert le port 80,
et `ch10-cli`, en 10.20.1.50, sert le port 443 pour jouer un dépôt de paquets que le
serveur interroge. Le filtre est nftables, le pare-feu du noyau Linux, posé dans
`ch10-web`.

```diagram
type: sequence
caption: Sans état, la réponse au serveur arrive sur son port éphémère, que seule une règle de retour laisse passer.
actors: [ch10-web, NACL de ch10-web, ch10-cli]
steps:
  - ch10-web -> NACL de ch10-web: SYN :37406 vers :443
  - NACL de ch10-web -> ch10-cli: sortie, dport 443 autorisé
  - ch10-cli --> NACL de ch10-web: SYN-ACK :443 vers :37406
  - note NACL de ch10-web: entrée, seul dport 80 est autorisé
  - NACL de ch10-web => ch10-web: passe avec sport 443, dport 1024-65535
```

Dans la version sans état, l'entrée n'autorise que le port de destination 80, et la sortie
le port source 80 et le port de destination 443. Le client obtient bien sa page : ses
paquets entrent vers 80, les réponses sortent depuis 80. En revanche, quand le serveur
contacte 10.20.1.50 sur le port 443, le SYN part, la réponse revient vers un port
éphémère du serveur, et l'entrée la rejette. `curl` abandonne au bout de trois secondes.
Il faut ajouter en entrée une règle de retour : port source 443, port de destination entre
1024 et 65535.

Dans la version avec état, deux règles changent tout : `ct state established,related
accept`, en entrée comme en sortie, laisse passer tout paquet qui appartient à une
connexion déjà acceptée. L'entrée n'ouvre alors que le port 80, la sortie que le port 443,
et les deux échanges réussissent. C'est le fonctionnement d'un groupe de sécurité.

Le choix de la plage de retour a une histoire. Le noyau Linux du laboratoire tire ses ports
éphémères entre 32768 et 60999. La documentation d'AWS donne 32768-61000 pour beaucoup de
noyaux Linux, 49152-65535 pour Windows Server 2008 et suivants, et 1024-65535 pour les
connexions qui viennent d'un répartiteur Elastic Load Balancing ou d'une passerelle NAT.
Une NACL derrière un répartiteur qui n'ouvrirait que 32768-65535 couperait donc une partie
des réponses. D'où la règle sûre : 1024-65535.

| Règle | Groupe de sécurité | NACL |
|---|---|---|
| Entrée TCP 80, 443 depuis 0.0.0.0/0 | oui | oui |
| Sortie vers les ports éphémères des clients | inutile, état | TCP 1024-65535 |
| Sortie TCP 443 vers les dépôts | oui, si la sortie a été restreinte | oui |
| Entrée retour des dépôts | inutile, état | TCP 1024-65535 |
| Refus explicite d'une adresse | impossible | oui, avec un numéro plus petit |

Un groupe de sécurité neuf n'a aucune règle entrante et une règle sortante qui autorise
tout. La NACL par défaut d'un VPC autorise tout dans les deux sens. Chaque NACL se termine
par une règle notée `*`, non modifiable, qui refuse ce qu'aucune règle numérotée n'a
accepté.

## Vérifie-le toi-même

Crée les deux namespaces, reliés par une paire veth, et lance les deux serveurs HTTP.

```bash
sudo ip netns add ch10-web
sudo ip netns add ch10-cli
sudo ip link add eth0 netns ch10-web type veth peer name eth0 netns ch10-cli
sudo ip -n ch10-web addr add 10.20.1.10/24 dev eth0
sudo ip -n ch10-cli addr add 10.20.1.50/24 dev eth0
sudo ip -n ch10-web link set eth0 up
sudo ip -n ch10-cli link set eth0 up
sudo ip netns exec ch10-web python3 -m http.server 80 --bind 10.20.1.10 >/dev/null 2>&1 &
sudo ip netns exec ch10-cli python3 -m http.server 443 --bind 10.20.1.50 >/dev/null 2>&1 &
sudo ip netns exec ch10-web sysctl net.ipv4.ip_local_port_range
```

- `ip netns add` : crée un namespace réseau vide.
- `ip link add eth0 netns ch10-web type veth peer name eth0 netns ch10-cli` : crée une paire
  veth et pose un bout dans chaque namespace.
- `-n ch10-web` : exécute la commande `ip` dans ce namespace.
- `ip netns exec ch10-web` : lance la commande qui suit dans ce namespace.
- `-m http.server 80` : lance le petit serveur HTTP de Python sur le port 80.
- `--bind 10.20.1.10` : n'écoute que sur cette adresse.
- `>/dev/null 2>&1 &` : jette les journaux du serveur et le lance en arrière-plan.
- `sysctl net.ipv4.ip_local_port_range` : affiche la plage des ports éphémères.

```console
net.ipv4.ip_local_port_range = 32768	60999
```

Pose la version sans état, puis teste les deux sens. Prédis lequel échoue.

```bash
sudo ip netns exec ch10-web nft -f - <<'EOF'
table inet nacl {
  chain entree {
    type filter hook input priority filter; policy drop;
    tcp dport 80 accept
  }
  chain sortie {
    type filter hook output priority filter; policy drop;
    tcp sport 80 accept
    tcp dport 443 accept
  }
}
EOF
sudo ip netns exec ch10-cli curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.20.1.10:80/
sudo ip netns exec ch10-web curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.20.1.50:443/
```

- `-f -` (de `nft`) : lit les règles sur l'entrée standard, entre les deux `EOF`.
- `policy drop` : ce qu'aucune règle n'accepte est jeté.
- `-s` (de `curl`) : n'affiche ni progression ni erreur.
- `-o /dev/null` : jette le corps de la réponse.
- `-w '%{http_code}\n'` : affiche seulement le code HTTP.
- `--max-time 3` : abandonne au bout de trois secondes.

```console
200
000
```

Le client obtient 200. Le serveur obtient 000, aucune réponse HTTP : son SYN est parti,
mais le SYN-ACK a été jeté en entrée. Ajoute la règle de retour et recommence.

```bash
sudo ip netns exec ch10-web nft add rule inet nacl entree tcp sport 443 tcp dport 1024-65535 accept
sudo ip netns exec ch10-web curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.20.1.50:443/
```

- `nft add rule inet nacl entree` : ajoute une règle à la fin de la chaîne `entree`.

```console
200
```

Remplace maintenant la table par la version avec état et rejoue les deux sens.

```bash
sudo ip netns exec ch10-web nft delete table inet nacl
sudo ip netns exec ch10-web nft -f - <<'EOF'
table inet sg {
  chain entree {
    type filter hook input priority filter; policy drop;
    ct state established,related accept
    tcp dport 80 accept
  }
  chain sortie {
    type filter hook output priority filter; policy drop;
    ct state established,related accept
    tcp dport 443 accept
  }
}
EOF
sudo ip netns exec ch10-cli curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.20.1.10:80/
sudo ip netns exec ch10-web curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://10.20.1.50:443/
sudo ip netns exec ch10-web conntrack -L -p tcp
```

- `nft delete table inet nacl` : supprime la table sans état.
- `ct state established,related accept` : accepte ce qui appartient à une connexion connue.
- `-L` (de `conntrack`) : liste la table des connexions ; `-p tcp` ne garde que TCP.

```console
200
200
conntrack v1.4.8 (conntrack-tools): 2 flow entries have been shown.
tcp      6 119 TIME_WAIT src=10.20.1.10 dst=10.20.1.50 sport=37406 dport=443 src=10.20.1.50 dst=10.20.1.10 sport=443 dport=37406 [ASSURED] mark=0 use=1
tcp      6 119 TIME_WAIT src=10.20.1.50 dst=10.20.1.10 sport=42100 dport=80 src=10.20.1.10 dst=10.20.1.50 sport=80 dport=42100 [ASSURED] mark=0 use=1
```

Les deux connexions sont mémorisées, avec leurs ports éphémères 37406 et 42100 : c'est cette
mémoire qui dispense des règles de retour. Nettoie.

```bash
sudo ip netns pids ch10-web | xargs -r sudo kill
sudo ip netns pids ch10-cli | xargs -r sudo kill
sudo ip netns del ch10-web
sudo ip netns del ch10-cli
```

- `ip netns pids` : liste les processus qui tournent dans le namespace.
- `-r` (de `xargs`) : ne lance pas `kill` si la liste est vide.

## Idée reçue

« Pour bloquer une adresse hostile, j'ajoute une règle de refus au groupe de sécurité. »
Un groupe de sécurité n'a que des règles d'autorisation. Le refus explicite se fait dans
la NACL, avec un numéro plus petit que la règle qui autorise, parce que la première règle
qui correspond l'emporte.

## Relances probables

- **Comment prouver que c'est la NACL qui bloque ?** Un flow log montre l'aller en ACCEPT
  et la réponse en REJECT, signe d'un filtre sans état, voir [[cld-flow-logs]].
- **Un groupe de sécurité peut-il viser un autre groupe de sécurité ?** Oui : une règle
  peut avoir pour source un groupe de sécurité plutôt qu'une plage d'adresses, ce qui suit
  les instances quand leurs adresses changent.
- **Pourquoi numéroter les règles de NACL de 10 en 10 ?** Parce que la première règle qui
  correspond l'emporte : laisser des trous permet d'insérer plus tard un refus avant une
  autorisation sans tout renuméroter.

## Sources

- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html — Security groups : ils ont un état, et la réponse à une requête autorisée passe quelles que soient les règles dans l'autre sens.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html — Security group rules : règles d'autorisation seulement, aucune règle entrante et une sortie ouverte à la création, et une règle peut viser un autre groupe de sécurité.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html — Network ACLs : règles numérotées d'autorisation ou de refus, évaluées dans l'ordre croissant, sans état.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/default-network-acl.html — Default network ACL : la NACL par défaut autorise tout, et la règle `*` refuse ce qu'aucune règle numérotée n'a traité.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.html#nacl-ephemeral-ports — Custom network ACLs, section « Ephemeral ports » : plages éphémères selon les systèmes, et 1024-65535 pour Elastic Load Balancing et les passerelles NAT.
- #link https://docs.kernel.org/networking/ip-sysctl.html — ip-sysctl : `ip_local_port_range` fixe la plage des ports locaux choisis par le noyau.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft(8), section « CONNTRACK EXPRESSIONS » : l'expression `ct state` et les états `established` et `related`.
