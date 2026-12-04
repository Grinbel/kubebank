---
id: dep-ping-limites
titre: "Que prouve un ping, et que ne prouve-t-il pas ?"
niveau: 1
tags: [depannage, icmp, ping]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que mesure réellement un ping. Il attend que tu dises qu'un
ping réussi ne prouve rien sur un port TCP, et qu'un ping échoué ne prouve pas que la
machine est éteinte. La réponse qui inquiète conclut « le serveur est down » parce qu'il ne
répond pas au ping.

## Réponse en 30 secondes

Un ping envoie une requête ICMP Echo et attend une réponse Echo Reply. S'il réussit, il
prouve que la couche IP passe dans les deux sens entre les deux adresses, à cet instant, pour
ce protocole. Il donne aussi le temps aller-retour et, par le TTL de la réponse, une idée du
nombre de routeurs traversés. Il ne dit rien d'un port : le service peut être arrêté, ou un
pare-feu peut filtrer TCP 443 tout en laissant passer ICMP. À l'inverse, un ping qui échoue
peut simplement signifier qu'ICMP est filtré, très courant dans le cloud. Pour un service,
je teste donc le port lui-même, avec `curl` ou une connexion TCP.

## Comprendre

Dans le laboratoire, `sb-a1` pingue `sb-b1` et reçoit trois réponses. Chaque ligne affiche
`ttl=62` et un temps d'un dixième de milliseconde. Pourtant, une connexion vers le port 8080
de la même machine échoue immédiatement : rien n'y écoute. Le ping était juste, il répondait
simplement à une autre question.

ICMP, Internet Control Message Protocol, est le protocole de messages de contrôle d'IP. La
requête Echo, type 8, et sa réponse, type 0, servent à tester qu'une adresse répond. C'est
le noyau de la machine cible qui fabrique la réponse, sans aucune application. Un ping
réussi prouve donc trois choses : l'aller est routé, le retour est routé, et aucun filtre
sur le chemin ne bloque ICMP Echo. Il ne traverse ni le port, ni l'application, ni le DNS si
tu pingues une adresse.

```diagram
type: blocks
caption: Le ping et curl ne traversent pas les mêmes étages de la machine cible.
nodes:
  - {id: ping, label: ping, sub: "ICMP Echo", at: [1, 1], style: ext}
  - {id: curl, label: curl, sub: "TCP 8080", at: [1, 2], style: ext}
  - {id: noyau, label: noyau de sb-b1, sub: "répond seul à l'Echo", at: [2, 1], style: accent}
  - {id: port, label: port 8080, sub: "personne n'écoute", at: [2, 2]}
  - {id: app, label: application, at: [3, 2], style: muted}
edges:
  - ping -> noyau: Echo Request
  - noyau --> ping: Echo Reply
  - curl -> port: SYN
  - port --> curl: RST, refusé
  - port -- app
```

Le TTL, Time To Live, est un compteur de l'en-tête IP que chaque routeur diminue de un.
Linux envoie ses paquets avec un TTL de 64, valeur lue dans le labo par le réglage
`net.ipv4.ip_default_ttl`. Une réponse qui arrive avec 62 a donc traversé deux routeurs,
`sb-r2` puis `sb-r1`. Le passage de routeur en routeur est détaillé dans
[[rte-ttl-traceroute]]. Attention : cette lecture suppose de connaître le TTL initial de la
cible, et d'autres systèmes partent de 128 ou 255.

L'échec d'un ping se lit avec la même prudence. Pose un filtre nftables sur `sb-b1` qui jette
les requêtes Echo : le ping tombe à 100 % de perte, alors que la page web répond toujours. Le
compteur de la règle confirme que les trois requêtes sont arrivées puis ont été jetées. Les
groupes de sécurité des clouds jouent souvent ce rôle sans que tu le saches : un groupe
qui n'autorise que TCP 443 rend une instance muette au ping et parfaitement joignable en
HTTPS.

Retiens donc la règle : le ping est un bon test de la couche IP quand tu sais qu'ICMP est
autorisé, et un mauvais test de service. Pour un service, le test qui compte emprunte le
même protocole et le même port que le client réel.

## Vérifie-le toi-même

Pingue `sb-b1` puis tente le port 8080, où rien n'écoute. Prédis le TTL avant de lancer.

```bash
sudo ip netns exec sb-a1 ping -c3 10.2.0.10
sudo ip netns exec sb-a1 curl -sS --max-time 3 http://10.2.0.10:8080/
```

- `ip netns exec sb-a1` : lance la commande dans le netns `sb-a1`.
- `-c3` : envoie trois requêtes puis s'arrête.
- `-sS` : masque la progression mais affiche l'erreur.
- `--max-time 3` : abandonne après trois secondes.

```console
PING 10.2.0.10 (10.2.0.10) 56(84) bytes of data.
64 bytes from 10.2.0.10: icmp_seq=1 ttl=62 time=0.093 ms
64 bytes from 10.2.0.10: icmp_seq=2 ttl=62 time=0.118 ms
64 bytes from 10.2.0.10: icmp_seq=3 ttl=62 time=0.114 ms

--- 10.2.0.10 ping statistics ---
3 packets transmitted, 3 received, 0% packet loss, time 2065ms
rtt min/avg/max/mdev = 0.093/0.108/0.118/0.011 ms
curl: (7) Failed to connect to 10.2.0.10 port 8080 after 0 ms: Couldn't connect to server
```

La page web du labo n'existe que si tu lances un serveur sur `sb-b1`, par exemple
`python3 -m http.server 80 --bind 10.2.0.10` dans le netns. Filtre maintenant ICMP Echo sur
`sb-b1`, puis compare ping et HTTP.

```bash
sudo ip netns exec sb-b1 nft add table inet filtre
sudo ip netns exec sb-b1 nft add chain inet filtre input '{ type filter hook input priority 0; policy accept; }'
sudo ip netns exec sb-b1 nft add rule inet filtre input icmp type echo-request counter drop
sudo ip netns exec sb-a1 ping -c3 -W1 10.2.0.10
sudo ip netns exec sb-a1 curl -sS --max-time 3 http://10.2.0.10/
sudo ip netns exec sb-b1 nft list ruleset
```

- `add table inet filtre` : crée une table `filtre` pour IPv4 et IPv6.
- `type filter hook input priority 0` : la chaîne voit les paquets destinés à la machine.
- `policy accept` : ce que la règle ne jette pas passe.
- `icmp type echo-request counter drop` : compte puis jette les requêtes Echo.
- `-W1` : attend une seconde au plus chaque réponse.
- `list ruleset` : affiche toutes les règles avec leurs compteurs.

```console
PING 10.2.0.10 (10.2.0.10) 56(84) bytes of data.

--- 10.2.0.10 ping statistics ---
3 packets transmitted, 0 received, 100% packet loss, time 2054ms

bonjour depuis b1
table inet filtre {
	chain input {
		type filter hook input priority filter; policy accept;
		icmp type echo-request counter packets 3 bytes 252 drop
	}
}
```

Retire le filtre.

```bash
sudo ip netns exec sb-b1 nft delete table inet filtre
```

- `delete table` : supprime la table et toutes ses règles.

## Idée reçue

« Il ne répond pas au ping, donc il est éteint. » Une instance cloud sans règle ICMP
entrante, ou un serveur dont le pare-feu jette Echo, ne répond jamais au ping et sert
pourtant son trafic. Le seul test d'un service est une connexion à son port.

## Relances probables

- **Pourquoi « Couldn't connect » arrive-t-il en 0 ms ?** Le noyau de `sb-b1` répond par un
  segment TCP RST, un refus, parce qu'aucun processus n'écoute. Un pare-feu qui jette en
  silence produirait au contraire une attente jusqu'au délai maximal.
- **Faut-il bloquer tout ICMP pour la sécurité ?** Non. Les messages « destination
  injoignable, fragmentation nécessaire » portent la découverte de MTU du chemin ; les
  jeter crée des connexions qui se figent sur les gros paquets.
- **Que montre le temps affiché ?** Le temps aller-retour à l'instant de chaque requête, qui
  inclut le traitement par le noyau cible. La perte et la latence dans la durée se lisent
  plutôt avec `mtr`, voir [[dep-mtr]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc792.html — RFC 792, Internet Control Message Protocol : les messages Echo (type 8) et Echo Reply (type 0).
- #link https://docs.kernel.org/networking/ip-sysctl.html#proc-sys-net-ipv4-variables — ip-sysctl, `ip_default_ttl` : TTL des paquets émis, 64 par défaut.
- #link https://man7.org/linux/man-pages/man8/ping.8.html — ping(8) : options `-c` et `-W`, et le champ `ttl` des réponses.
- #link https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html — Security groups for your VPC : un groupe de sécurité n'autorise que ce que ses règles listent, ICMP compris.
- #link https://man7.org/linux/man-pages/man1/curl.1.html — curl(1) : options `-s`, `-S` et `--max-time`, code de sortie 7 quand la connexion échoue.
