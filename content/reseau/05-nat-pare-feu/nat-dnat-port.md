---
id: nat-dnat-port
titre: "Comment publies-tu le port 80 d'un serveur interne sur l'adresse publique de la passerelle ?"
niveau: 2
tags: [nat, dnat, nftables, publication]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend trois éléments, pas un : la règle DNAT, la règle de filtrage qui laisse
passer le trafic traduit, et une route retour qui ramène les réponses par la passerelle.
Il écoute surtout si tu sais quelle adresse voit la règle de filtrage. La réponse qui
inquiète s'arrête à la règle DNAT et ne comprend pas pourquoi « ça ne marche pas ».

## Réponse en 30 secondes

Je pose sur la passerelle une règle DNAT en prerouting : ce qui arrive par l'interface
publique sur le port 80 voit sa destination réécrite vers 10.2.0.10. Comme le DNAT a lieu
avant le routage, le paquet est ensuite routé vers le serveur interne, et il traverse la
chaîne forward avec sa destination déjà traduite : ma règle de filtrage autorise donc
10.2.0.10 port 80, pas l'adresse publique. Enfin, la réponse du serveur doit revenir par la
même passerelle, sinon personne ne fait la traduction inverse : le serveur ou ses routeurs
doivent avoir leur route par défaut vers elle. conntrack se charge du reste, la réponse
repart avec l'adresse publique comme source.

## Comprendre

Dans le laboratoire, `sb-inet` (203.0.113.10) joue un client d'Internet. Il veut joindre le
serveur web `sb-b1`, mais l'adresse 10.2.0.10 est privée et `sb-inet` n'a aucune route vers
10.0.0.0/8. La seule adresse qu'il peut joindre est celle de la passerelle, 203.0.113.1. Une
requête vers 203.0.113.1:80 échoue d'abord par un refus immédiat : rien n'écoute sur ce port
dans `sb-gw`, et le noyau répond par un RST, d'où le « Couldn't connect to server ».

```diagram
type: sequence
caption: La passerelle réécrit la destination à l'aller et la source au retour ; le serveur voit l'adresse réelle du client, et le client ne voit que l'adresse publique.
actors: [sb-inet, sb-gw, sb-b1]
steps:
  - "sb-inet -> sb-gw: SYN vers 203.0.113.1:80"
  - "note sb-gw: prerouting : DNAT vers 10.2.0.10"
  - "note sb-gw: routage, puis forward : dport 80 vers 10.2.0.10"
  - "sb-gw => sb-b1: SYN 203.0.113.10 vers 10.2.0.10:80"
  - "sb-b1 --> sb-gw: SYN-ACK vers 203.0.113.10, par r2 et r1"
  - "note sb-gw: conntrack : source remise à 203.0.113.1"
  - "sb-gw --> sb-inet: SYN-ACK depuis 203.0.113.1:80"
```

La règle DNAT vit dans une chaîne de type nat accrochée à prerouting. Elle porte une
condition sur l'interface d'entrée, `to-inet`, pour ne publier le service que vers
l'extérieur. Comme pour tout NAT, seul le premier paquet traverse cette chaîne : il crée
dans conntrack une entrée dont le tuple retour mentionne 10.2.0.10, et tous les paquets
suivants du flux sont traduits d'après cette entrée.

Le paquet traduit est ensuite routé. Sa destination est maintenant 10.2.0.10, donc la
passerelle l'envoie vers `sb-r1`, qui le passe à `sb-r2`, qui le livre. Sur la passerelle,
il a traversé la chaîne forward après la traduction. Une règle de filtrage écrite pour
203.0.113.1 ne correspondrait jamais : c'est l'adresse interne qu'il faut autoriser.

Le serveur voit l'adresse réelle du client, 203.0.113.10, parce que le DNAT ne touche pas la
source. C'est utile pour ses journaux, mais cela impose une condition : la réponse, adressée
à 203.0.113.10, doit repasser par `sb-gw`. Dans le labo, `sb-r2` a sa route par défaut vers
`sb-r1`, et `sb-r1` vers `sb-gw` : la réponse remonte la bonne chaîne. La passerelle
reconnaît le flux dans conntrack et remet 203.0.113.1 comme source. Si la réponse sortait
par un autre chemin, elle arriverait avec la source 10.2.0.10 et le client la rejetterait.

La chaîne « Publier un service interne avec une redirection de port (DNAT) » suit le même
flux pas à pas, avec un port public différent du port interne.

## Vérifie-le toi-même

Lance le serveur web de `sb-b1` si ce n'est pas fait, comme dans [[nat-stateful]], puis
tente une première requête depuis Internet.

```bash
sudo ip netns exec sb-inet curl -sS -m 3 http://203.0.113.1/
```

- `-sS` : sans barre de progression, mais avec les erreurs.
- `-m 3` : abandon après trois secondes.

```console
curl: (7) Failed to connect to 203.0.113.1 port 80 after 0 ms: Couldn't connect to server
```

Ajoute la chaîne et la règle DNAT dans la table `nat` qui existe déjà dans `sb-gw`.

```bash
sudo ip netns exec sb-gw nft add chain ip nat prerouting '{ type nat hook prerouting priority dstnat; policy accept; }'
sudo ip netns exec sb-gw nft add rule ip nat prerouting iifname to-inet tcp dport 80 dnat to 10.2.0.10
```

- `type nat hook prerouting` : chaîne de NAT sur le crochet d'entrée, avant le routage.
- `priority dstnat` : la priorité standard du NAT de destination, -100.
- `policy accept` : une chaîne de NAT laisse passer ce qu'elle ne traduit pas.
- `iifname to-inet` : seulement ce qui entre par l'interface publique.
- `tcp dport 80` : port de destination 80.
- `dnat to 10.2.0.10` : nouvelle destination, le port reste 80.

Pose ensuite un filtrage avec état sur forward, qui autorise l'adresse traduite.

```bash
sudo ip netns exec sb-gw nft add table ip filtre
sudo ip netns exec sb-gw nft add chain ip filtre forward '{ type filter hook forward priority filter; policy drop; }'
sudo ip netns exec sb-gw nft add rule ip filtre forward ct state established,related accept
sudo ip netns exec sb-gw nft add rule ip filtre forward iifname to-r1 accept
sudo ip netns exec sb-gw nft add rule ip filtre forward iifname to-inet ip daddr 10.2.0.10 tcp dport 80 counter accept
```

- `policy drop` : tout ce qui n'est pas accepté est jeté.
- `ct state established,related accept` : les réponses des flux suivis passent.
- `iifname to-r1 accept` : le trafic sortant du réseau interne reste libre.
- `ip daddr 10.2.0.10 tcp dport 80` : l'adresse interne, celle que voit forward après le DNAT.
- `counter` : compte les paquets acceptés.

Vide la table de suivi, relance la requête, puis lis l'entrée créée. Prédis les deux tuples
avant de regarder.

```bash
sudo ip netns exec sb-gw conntrack -F
sudo ip netns exec sb-inet curl -sS -m 3 http://203.0.113.1/
sudo ip netns exec sb-gw conntrack -L -p tcp
```

- `conntrack -F` : vide la table.
- `conntrack -L -p tcp` : liste les flux TCP suivis.

```console
conntrack v1.4.8 (conntrack-tools): connection tracking table has been emptied.
page de b1
conntrack v1.4.8 (conntrack-tools): 1 flow entries have been shown.
tcp      6 119 TIME_WAIT src=203.0.113.10 dst=203.0.113.1 sport=55308 dport=80 src=10.2.0.10 dst=203.0.113.10 sport=80 dport=55308 [ASSURED] mark=0 use=1
```

L'aller vise 203.0.113.1, le retour attendu vient de 10.2.0.10 : c'est la trace du DNAT.
Le compteur de la règle forward confirme qu'elle a vu le SYN, adressé à l'adresse interne.

```bash
sudo ip netns exec sb-gw nft list table ip filtre
```

- `list table ip filtre` : affiche la table avec ses compteurs.

```console
table ip filtre {
	chain forward {
		type filter hook forward priority filter; policy drop;
		ct state established,related accept
		iifname "to-r1" accept
		iifname "to-inet" ip daddr 10.2.0.10 tcp dport 80 counter packets 1 bytes 60 accept
	}
}
```

Une capture `tcpdump -nn -i eth0 tcp port 80` lancée dans `sb-b1` pendant la requête montre
`203.0.113.10.55308 > 10.2.0.10.80` : le serveur voit l'adresse réelle du client. Garde ces
règles pour [[nat-hairpin]], ou supprime la table `filtre` et la chaîne `prerouting` avec
`nft delete`.

## Idée reçue

« Le DNAT suffit à publier un service. » Il ne fait que réécrire une adresse. Sans règle
forward qui accepte l'adresse interne, une politique de refus jette le paquet ; sans route
retour par la passerelle, la réponse part avec la mauvaise source. Les trois éléments vont
ensemble, et l'oubli le plus fréquent est la route retour d'un serveur multi-interfaces.

## Relances probables

- **Le serveur peut-il voir l'adresse publique de la passerelle plutôt que celle du
  client ?** Oui, si on ajoute un SNAT au trafic publié. On gagne une route retour
  garantie, on perd l'adresse du client dans les journaux. C'est la correction du
  [[nat-hairpin]].
- **Peux-tu changer le port au passage ?** Oui : `dnat to 10.2.0.10:8080` publie le port 80
  public vers le port 8080 interne. La règle forward vise alors le port 8080.
- **Pourquoi la première requête a-t-elle été refusée et non expirée ?** Parce que le paquet
  visait une adresse locale de `sb-gw` où rien n'écoutait : le noyau répond par un RST, qui
  donne « Couldn't connect ». Un paquet jeté par un pare-feu donne une expiration.

## Sources

- #link https://www.netfilter.org/projects/nftables/manpage.html — Page de manuel nft, « NAT statements » : `dnat` n'est valide qu'en prerouting et output, la syntaxe `dnat to adresse:port`, et seul le premier paquet d'une connexion traverse une chaîne nat.
- #link https://www.netfilter.org/documentation/HOWTO/netfilter-hacking-HOWTO-3.html — Netfilter Hacking HOWTO, section 3 : le NAT de destination se fait en PRE_ROUTING, avant la décision de routage, et s'applique ensuite à tous les paquets de la connexion.
