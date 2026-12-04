---
id: dns-enregistrements
titre: "A, AAAA, CNAME, MX, TXT, NS, SOA, PTR : à quoi sert chacun ?"
niveau: 1
tags: [dns, enregistrements, zone]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais les types courants par leur usage, avec un exemple concret
pour chacun, et non comme une liste de sigles. Il écoute surtout trois points : qu'un CNAME
remplace le nom et non l'adresse, qu'un MX désigne un nom et pas une IP, et que le PTR vit
dans une autre zone que le A. La réponse qui inquiète confond CNAME et redirection HTTP.

## Réponse en 30 secondes

Un enregistrement associe un nom, un type et une valeur, avec un TTL. A donne une adresse
IPv4 et AAAA une adresse IPv6. CNAME dit que le nom est un alias d'un autre nom, que le
résolveur va chercher à son tour. MX donne le serveur de messagerie d'un domaine, par son
nom, avec une priorité. TXT porte du texte libre, utilisé pour SPF ou les preuves de
propriété d'un domaine. NS désigne les serveurs qui font autorité sur une zone, et SOA
décrit la zone elle-même : serveur primaire, contact, numéro de série et durées. PTR fait
l'inverse du A : dans la zone `in-addr.arpa`, il associe une adresse à un nom.

## Comprendre

Sur le banc du chapitre, la zone `example.test` contient un exemplaire de chaque type. Voici
l'essentiel du fichier de zone ; chaque ligne est un enregistrement : un nom, un type,
une valeur. Le `@` désigne le nom de la zone lui-même, l'apex.

```text
@     IN SOA   ns1.example.test. hostmaster.example.test. 2026120401 3600 600 1209600 60
@     IN NS    ns1.example.test.
ns1   IN A     10.7.0.3
www   IN A     10.7.0.80
www   IN AAAA  2001:db8::80
app   IN CNAME www.example.test.
@     IN MX    10 mail.example.test.
mail  IN A     10.7.0.25
@     IN TXT   "v=spf1 mx -all"
```

```diagram
type: blocks
caption: Les types se répondent. MX et CNAME désignent des noms, qu'il faut ensuite résoudre en A ou AAAA ; PTR vit dans la zone inverse et refait le chemin dans l'autre sens.
nodes:
  - {id: app, label: "app CNAME", sub: "alias de www", at: [1, 1]}
  - {id: www, label: "www A et AAAA", sub: "10.7.0.80, 2001:db8::80", at: [2, 1], style: accent}
  - {id: ptr, label: "80.0.7.10.in-addr.arpa", sub: "PTR www.example.test", at: [3, 1]}
  - {id: mx, label: "example.test MX", sub: "10 mail.example.test", at: [1, 2]}
  - {id: mail, label: "mail A", sub: "10.7.0.25", at: [2, 2]}
  - {id: soa, label: "example.test SOA et NS", sub: "décrit la zone", at: [1, 3], style: muted}
edges:
  - app -> www: le résolveur suit
  - www <-> ptr: sens inverse
  - mx -> mail: nom à résoudre
```

Le CNAME est le type le plus mal compris. Il ne donne pas d'adresse : il dit « ce nom est
un autre nom ». Quand tu demandes l'adresse de `app.example.test`, le résolveur reçoit le
CNAME, puis cherche le A de `www.example.test`, et te renvoie les deux enregistrements. Le
client ne voit aucune redirection, et l'URL ne change pas. Parce qu'un alias remplace tout
le nom, la RFC 1034 interdit qu'un nom porte un CNAME et une autre donnée, ce qui a des
conséquences à l'apex : voir [[dns-cname-apex]].

Le MX pointe vers un nom pour la même raison : le serveur de messagerie peut changer
d'adresse sans que la zone de chaque domaine servi change. Le nombre, ici 10, est une
préférence ; le plus petit est essayé en premier. Le TXT sert de support aux politiques
de messagerie, comme SPF, et aux défis de vérification, comme ceux du protocole ACME des
autorités de certification.

Le SOA, « start of authority », est unique par zone. Ses champs sont le serveur primaire,
l'adresse du contact écrite avec un point à la place de l'arobase, le numéro de série que
les secondaires comparent pour savoir s'ils doivent recopier la zone, les délais de
rafraîchissement, de nouvel essai et d'expiration, puis le TTL des réponses négatives, ici
60 secondes : voir [[dns-ttl-cache]].

Le PTR est la résolution inverse. L'adresse 10.7.0.80 s'écrit à l'envers sous
`in-addr.arpa`, soit `80.0.7.10.in-addr.arpa`, parce que le DNS délègue de droite à gauche
et que les adresses se délèguent par leur début. C'est donc le propriétaire du bloc
d'adresses qui gère le PTR, souvent le fournisseur d'hébergement, et pas le propriétaire du
nom. Rien n'oblige un A et un PTR à être cohérents ; les serveurs de messagerie vérifient
pourtant souvent cette cohérence.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre. Pour chaque type, prédis la valeur
avant de lancer la commande.

```bash
sudo ip netns exec ch07-cli dig +noall +answer example.test SOA
sudo ip netns exec ch07-cli dig +noall +answer example.test NS
sudo ip netns exec ch07-cli dig +noall +answer example.test MX
sudo ip netns exec ch07-cli dig +noall +answer example.test TXT
sudo ip netns exec ch07-cli dig +noall +answer www.example.test AAAA
```

- `ip netns exec ch07-cli` : exécute dans le netns du client, qui utilise le récursif du
  banc.
- `+noall` puis `+answer` : masque toute la sortie, puis réaffiche la seule section de
  réponse.
- Le dernier mot est le type demandé ; sans lui, `dig` demande un A.

```console
example.test.		300	IN	SOA	ns1.example.test. hostmaster.example.test. 2026120401 3600 600 1209600 60
example.test.		300	IN	NS	ns1.example.test.
example.test.		300	IN	MX	10 mail.example.test.
example.test.		300	IN	TXT	"v=spf1 mx -all"
www.example.test.	300	IN	AAAA	2001:db8::80
```

Demande maintenant l'alias, d'abord son seul CNAME, puis son adresse.

```bash
sudo ip netns exec ch07-cli dig +noall +answer app.example.test CNAME
sudo ip netns exec ch07-cli dig +noall +answer app.example.test
```

```console
app.example.test.	300	IN	CNAME	www.example.test.
app.example.test.	300	IN	CNAME	www.example.test.
www.example.test.	300	IN	A	10.7.0.80
```

La seconde réponse contient deux lignes : le récursif a suivi l'alias pour toi. Termine par
la résolution inverse.

```bash
sudo ip netns exec ch07-cli dig +noall +answer -x 10.7.0.80
```

- `-x 10.7.0.80` : construit le nom inverse `80.0.7.10.in-addr.arpa` et demande son PTR.

```console
80.0.7.10.in-addr.arpa.	300	IN	PTR	www.example.test.
```

Le serveur DNS du laboratoire de référence, `sb-dns`, sert les mêmes types pour la zone
`lab.test`, avec dnsmasq.

```bash
sudo ip netns exec sb-a1 dig @10.2.0.53 +noall +answer www.lab.test
```

- `@10.2.0.53` : interroge ce serveur plutôt que celui de `/etc/resolv.conf`.

```console
www.lab.test.		0	IN	CNAME	web.lab.test.
web.lab.test.		0	IN	A	10.2.0.10
```

dnsmasq sert ses enregistrements locaux avec un TTL de zéro par défaut : aucun cache ne les
garde.

## Idée reçue

« Un CNAME redirige le navigateur vers l'autre site. » Le CNAME n'agit que dans le DNS. Le
navigateur demande toujours `app.example.test`, envoie ce nom dans l'en-tête `Host` et dans
le SNI de TLS, et le serveur doit savoir répondre pour ce nom, certificat compris. Une
redirection visible est une réponse HTTP 301 ou 302, sans rapport avec le DNS.

## Relances probables

- **Pourquoi un MX ne peut-il pas pointer vers une adresse IP ?** La RFC 1035 définit la
  valeur du MX comme un nom de domaine. Le serveur d'envoi résout ensuite ce nom en A ou
  AAAA.
- **Que se passe-t-il si un nom a un A et un CNAME ?** La zone est refusée par les serveurs
  sérieux : voir [[dns-cname-apex]].
- **Qui gère le PTR d'une adresse publique dans le cloud ?** Le fournisseur, propriétaire du
  bloc ; il offre une interface pour le personnaliser, souvent après vérification du A.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-3.3 — RFC 1035, section 3.3 « Standard RRs » : définition de CNAME, MX, NS, PTR, SOA et TXT, dont les champs du SOA et la valeur du MX, un nom de domaine précédé d'une préférence.
- #link https://www.rfc-editor.org/rfc/rfc3596.html#section-2.1 — RFC 3596, section 2.1 : le type AAAA, de valeur 28, porte une adresse IPv6.
- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-3.6.2 — RFC 1034, section 3.6.2 « Aliases and canonical names » : un CNAME désigne le nom canonique, et aucune autre donnée ne doit coexister avec lui.
- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-3.5 — RFC 1035, section 3.5 « IN-ADDR.ARPA domain » : les adresses s'écrivent à l'envers sous in-addr.arpa, et le PTR donne le nom.
- #link https://www.rfc-editor.org/rfc/rfc7208.html#section-3 — RFC 7208, section 3 : la politique SPF se publie dans un enregistrement TXT.
