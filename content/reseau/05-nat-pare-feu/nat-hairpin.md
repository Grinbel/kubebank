---
id: nat-hairpin
titre: "Pourquoi un client du réseau interne n'arrive-t-il pas à joindre le service publié sur l'adresse publique ?"
niveau: 3
tags: [nat, dnat, hairpin, conntrack]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est une panne réelle et fréquente : le site répond depuis Internet, mais pas depuis le
bureau qui héberge le serveur. Le jury veut voir si tu sais suivre les deux sens d'un flux
traduit et repérer la réponse qui contourne la passerelle. La réponse qui inquiète accuse
le DNS ou le serveur sans regarder une capture.

## Réponse en 30 secondes

Deux causes s'enchaînent. D'abord, la règle DNAT ne s'applique souvent qu'au trafic qui
entre par l'interface publique ; un client interne n'en profite pas et tombe sur la
passerelle elle-même. Ensuite, une fois la règle élargie, le paquet est bien traduit vers
le serveur, mais le serveur voit l'adresse réelle du client, qui est sur son propre
réseau : il lui répond directement, sans repasser par la passerelle. La réponse arrive
avec la source privée du serveur alors que le client attendait l'adresse publique, et le
client la rejette par un RST. La correction s'appelle le NAT en épingle, ou hairpin : la
passerelle masque aussi la source du trafic interne qu'elle renvoie vers l'intérieur,
pour forcer le retour par elle.

## Comprendre

Le service web de `sb-b1` est publié sur 203.0.113.1:80 par un DNAT sur `sb-gw`, comme dans
[[nat-dnat-port]]. Depuis Internet, tout fonctionne. Le client cette fois est `sb-dns`,
10.2.0.53, sur le même réseau que le serveur, et il utilise le nom public du site, donc
l'adresse 203.0.113.1.

Premier essai : refus immédiat. La règle DNAT porte la condition `iifname to-inet`, or le
paquet de `sb-dns` arrive sur la passerelle par l'interface interne `to-r1`. Il n'est pas
traduit, il vise une adresse locale de `sb-gw` où rien n'écoute, et le noyau renvoie un RST.
On retire donc la condition d'interface et on traduit tout ce qui vise 203.0.113.1:80.

```diagram
type: blocks
caption: Sans hairpin, la réponse de sb-b1, source 10.2.0.10, va directement au client par le réseau local, avec la mauvaise source ; le client attendait 203.0.113.1 et répond par un RST.
nodes:
  - {id: dns, label: sb-dns, sub: "client 10.2.0.53", at: [1, 1]}
  - {id: b1, label: sb-b1, sub: "serveur 10.2.0.10", at: [1, 3]}
  - {id: r, label: sb-r2 puis sb-r1, sub: "routeurs", at: [2, 2], style: muted}
  - {id: gw, label: sb-gw, sub: "DNAT 203.0.113.1 vers .10", at: [3, 2], style: accent}
edges:
  - dns -> r: 1. SYN vers 203.0.113.1
  - r -> gw: aller
  - gw -> r: 2. DNAT
  - r -> b1: vers 10.2.0.10
  - b1 => dns: 3. SYN-ACK
```

Deuxième essai : expiration. La capture sur `sb-dns` montre les trois temps. Le SYN part
vers 203.0.113.1. La passerelle le traduit vers 10.2.0.10 sans toucher la source, le
renvoie vers l'intérieur, et `sb-b1` le reçoit avec la source 10.2.0.53. Pour `sb-b1`, ce
client est sur son lien : sa table de routage le joint directement, sans passer par un
routeur. Le SYN-ACK part donc de 10.2.0.10 vers 10.2.0.53 par le pont du réseau B. La
passerelle ne le voit jamais et ne peut pas rétablir la source 203.0.113.1.

`sb-dns` reçoit un SYN-ACK venant de 10.2.0.10 alors que sa connexion en cours vise
203.0.113.1. Aucun socket ne correspond à ce couple d'adresses, et le noyau répond par un
RST, le paquet qui signale « je ne connais pas cette connexion ». Le client continue de
retransmettre son SYN jusqu'à l'expiration.

La correction force le retour par la passerelle. On ajoute en postrouting un masquerade
pour le trafic interne qui vient d'être traduit vers le serveur. Le serveur voit alors la
source 10.0.13.2, l'adresse de la passerelle côté interne, hors de son lien : il répond par
sa route par défaut, la réponse remonte jusqu'à `sb-gw`, et conntrack défait les deux
traductions. Le prix est connu : pour ce trafic interne, le serveur ne voit plus l'adresse
du client dans ses journaux.

L'autre correction courante évite le problème plutôt que de le traiter : un DNS à deux
vues, où le nom du service résout vers 10.2.0.10 pour les clients internes et vers
203.0.113.1 pour Internet. Elle demande de maintenir deux zones, mais supprime le détour.

## Vérifie-le toi-même

On part de l'état laissé par [[nat-dnat-port]] : la règle DNAT limitée à `to-inet` et le
serveur web de `sb-b1` lancé. Prédis d'abord le résultat depuis `sb-dns`.

```bash
sudo ip netns exec sb-dns curl -sS -m 3 http://203.0.113.1/
```

- `-sS` : sans barre de progression, avec les erreurs.
- `-m 3` : abandon après trois secondes.

```console
curl: (7) Failed to connect to 203.0.113.1 port 80 after 0 ms: Couldn't connect to server
```

Remplace la règle DNAT par une règle sans condition d'interface.

```bash
sudo ip netns exec sb-gw nft flush chain ip nat prerouting
sudo ip netns exec sb-gw nft add rule ip nat prerouting ip daddr 203.0.113.1 tcp dport 80 dnat to 10.2.0.10
```

- `flush chain` : vide la chaîne de ses règles sans la supprimer.
- `ip daddr 203.0.113.1 tcp dport 80` : tout ce qui vise l'adresse publique sur le port 80, quelle que soit l'interface d'entrée.
- `dnat to 10.2.0.10` : réécrit la destination.

Lance une capture dans `sb-dns` dans un second terminal, puis refais la requête.

```bash
sudo ip netns exec sb-dns tcpdump -nn -i eth0 tcp port 80
```

- `-nn` : n'interprète ni les adresses ni les ports en noms.
- `-i eth0` : l'interface écoutée.
- `tcp port 80` : seulement le trafic TCP du port 80.

```console
03:54:18.549876 IP 10.2.0.53.46304 > 203.0.113.1.80: Flags [S], seq 1951392370, win 64240, options [mss 1460,sackOK,TS val 2145565324 ecr 0,nop,wscale 7], length 0
03:54:18.549951 IP 10.2.0.10.80 > 10.2.0.53.46304: Flags [S.], seq 152038521, ack 1951392371, win 65160, options [mss 1460,sackOK,TS val 420460879 ecr 2145565324,nop,wscale 7], length 0
03:54:18.549960 IP 10.2.0.53.46304 > 10.2.0.10.80: Flags [R], seq 1951392371, win 0, length 0
03:54:19.555587 IP 10.2.0.53.46304 > 203.0.113.1.80: Flags [S], seq 1951392370, win 64240, options [mss 1460,sackOK,TS val 2145566330 ecr 0,nop,wscale 7], length 0
```

Le SYN-ACK vient de 10.2.0.10, le client répond `[R]`, puis retransmet son SYN une seconde
plus tard. `curl` finit par `Connection timed out`. Ajoute le masquerade d'épingle.

```bash
sudo ip netns exec sb-gw nft add rule ip nat postrouting ip saddr 10.0.0.0/8 ip daddr 10.2.0.10 tcp dport 80 ct status dnat masquerade
sudo ip netns exec sb-gw conntrack -F
sudo ip netns exec sb-dns curl -sS -m 3 http://203.0.113.1/
sudo ip netns exec sb-gw conntrack -L -p tcp
```

- `ip saddr 10.0.0.0/8` : seulement les clients internes.
- `ip daddr 10.2.0.10 tcp dport 80` : seulement le trafic envoyé vers le service publié.
- `ct status dnat` : seulement les flux dont la destination a déjà été traduite.
- `masquerade` : remplace la source par l'adresse de l'interface de sortie.
- `conntrack -F` puis `-L -p tcp` : vide la table, puis liste les flux TCP.

```console
conntrack v1.4.8 (conntrack-tools): connection tracking table has been emptied.
page de b1
conntrack v1.4.8 (conntrack-tools): 1 flow entries have been shown.
tcp      6 119 TIME_WAIT src=10.2.0.53 dst=203.0.113.1 sport=44474 dport=80 src=10.2.0.10 dst=10.0.13.2 sport=80 dport=44474 [ASSURED] mark=0 use=1
```

Le tuple retour montre la double traduction : le serveur répond à 10.0.13.2, l'adresse
interne de la passerelle, et non plus au client. Les requêtes depuis `sb-inet` passent
toujours, car leur source n'est pas en 10.0.0.0/8, et `sb-a1` passe désormais aussi.

## Idée reçue

« Si ça marche depuis Internet, la publication est correcte. » Un test depuis l'extérieur
ne parcourt qu'un des chemins possibles. Un client interne emprunte un autre trajet, avec
une autre interface d'entrée et une autre route de retour. Une publication se teste depuis
chaque zone qui doit y accéder.

## Relances probables

- **Pourquoi le client envoie-t-il un RST plutôt que d'ignorer la réponse ?** Parce qu'un
  segment TCP qui ne correspond à aucun socket reçoit un RST du noyau. Le client ne sait
  pas que 10.2.0.10 et 203.0.113.1 sont le même service.
- **Un client du réseau 10.1.0.0/24, plus loin du serveur, est-il épargné ?** Pas dans le
  labo : `sb-a1` échoue aussi sans la correction. La réponse de `sb-b1` remonte jusqu'à
  `sb-r1`, qui connaît 10.1.0.0/24 directement et la livre sans passer par `sb-gw`. Toute
  réponse dont le chemin retour évite la passerelle casse de la même façon.
- **Quel effet sur les journaux du serveur ?** Pour le trafic en épingle, il voit l'adresse
  de la passerelle. Un proxy HTTP placé en frontal transmettrait l'adresse réelle dans un
  en-tête, ce que le NAT ne sait pas faire.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4787.html#section-6 — RFC 4787, section 6 « Hairpinning Behavior » : quand un hôte interne envoie du trafic à l'adresse externe d'un autre hôte interne, le NAT doit le relayer vers l'intérieur ; c'est le hairpinning.
- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft : l'expression `ct status` et la valeur `dnat` ; le masquerade utilise l'adresse de l'interface de sortie.
- #link https://man7.org/linux/man-pages/man8/iptables-extensions.8.html — iptables-extensions(8), module conntrack : l'état virtuel DNAT, vrai quand la destination d'origine diffère de la source de la réponse.
