---
id: dns-dig
titre: "Comment lis-tu une réponse `dig` : drapeaux, sections, TTL et statut ?"
niveau: 2
tags: [dns, dig, depannage]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury te tend une sortie `dig` et regarde où tes yeux vont. Il attend le statut d'abord,
puis les drapeaux qui disent qui a répondu, puis la section où se trouve l'information. La
réponse qui inquiète lit seulement la ligne de réponse et ne voit pas qu'elle vient d'un
cache, ou qu'une section de réponse vide avec NOERROR n'est pas une erreur.

## Réponse en 30 secondes

Je lis d'abord `status` : NOERROR, NXDOMAIN si le nom n'existe pas, SERVFAIL si le serveur
n'a pas pu conclure. Ensuite les drapeaux : `qr` marque une réponse, `rd` dit que j'ai
demandé la récursion, `ra` que le serveur l'offre, et `aa` que la réponse vient d'un
serveur qui fait autorité sur la zone. Puis les sections : ANSWER contient la réponse,
AUTHORITY contient soit un renvoi vers d'autres serveurs, soit le SOA d'une réponse
négative, ADDITIONAL les adresses utiles. Le nombre après le nom est le TTL restant : s'il
est plus petit que celui de la zone, la réponse sort d'un cache. Enfin la ligne `SERVER`
dit qui a répondu.

## Comprendre

Le banc du chapitre permet de poser la même question à trois serveurs : le récursif, le
serveur qui fait autorité pour `example.test`, et la racine. Les trois sorties ont la même
forme, mais pas le même sens. Voici d'abord la réponse du serveur qui fait autorité,
interrogé sans demander de récursion.

```console
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 52965
;; flags: qr aa; QUERY: 1, ANSWER: 1, AUTHORITY: 1, ADDITIONAL: 2

;; OPT PSEUDOSECTION:
; EDNS: version: 0, flags:; udp: 1232
;; QUESTION SECTION:
;www.example.test.		IN	A

;; ANSWER SECTION:
www.example.test.	300	IN	A	10.7.0.80

;; AUTHORITY SECTION:
example.test.		300	IN	NS	ns1.example.test.

;; ADDITIONAL SECTION:
ns1.example.test.	300	IN	A	10.7.0.3

;; Query time: 0 msec
;; SERVER: 10.7.0.3#53(10.7.0.3) (UDP)
```

```diagram
type: blocks
caption: Un message DNS a la même structure dans les deux sens, et dig affiche ses parties dans cet ordre. L'en-tête porte le statut et les drapeaux ; les sections disent ce qui est la réponse, qui fait autorité et quelles adresses aident.
nodes:
  - {id: h, label: "en-tête", sub: "id, status, qr aa rd ra ad cd tc", at: [1, 1], w: 2, style: accent}
  - {id: q, label: QUESTION, sub: "nom, classe, type", at: [1, 2], w: 2}
  - {id: a, label: ANSWER, sub: "les enregistrements demandés", at: [1, 3], w: 2}
  - {id: au, label: AUTHORITY, sub: "NS d'un renvoi ou SOA négatif", at: [1, 4], w: 2}
  - {id: ad, label: ADDITIONAL, sub: "glue, adresses, OPT d'EDNS", at: [1, 5], w: 2}
edges:
  - h -- q
  - q -- a
  - a -- au
  - au -- ad
```

L'en-tête est la partie que l'on saute à tort. `status` est le code de réponse, le RCODE :
NOERROR veut dire que le nom existe, même si la section de réponse est vide. Une réponse
NOERROR sans enregistrement, appelée NODATA, signifie que le nom existe mais pas avec ce
type, par exemple un AAAA demandé pour un nom qui n'a qu'un A. NXDOMAIN veut dire que le nom
n'existe pas du tout. SERVFAIL et REFUSED sont des échecs du serveur : voir
[[dns-servfail]].

Les drapeaux disent qui a répondu et comment. `aa` n'apparaît que si le serveur fait
autorité ; un récursif qui répond de son cache ne le met pas. `rd` recopie ta demande de
récursion et `ra` dit que le serveur l'accepte. Sans `ra`, le serveur ne fera pas le
travail pour toi. `tc` signale une réponse tronquée, à redemander en TCP : voir
[[dns-udp-tcp]]. `ad` et `cd` concernent DNSSEC : voir [[dns-dnssec]].

La section AUTHORITY change de rôle selon la situation. Dans la réponse de la racine, il
n'y a aucune réponse, le statut est NOERROR, et l'autorité contient `test. NS ns1.nic.test` :
c'est un renvoi, qui dit « demande plutôt à ces serveurs ». Dans une réponse NXDOMAIN, elle
contient le SOA de la zone, dont le TTL fixe la durée du cache négatif. La section
ADDITIONAL ajoute les adresses des serveurs nommés, appelées glue dans un renvoi, et la
pseudo-section OPT d'EDNS, qui annonce la taille de réponse acceptée en UDP.

Le TTL se lit comme un compte à rebours. Le serveur qui fait autorité donne toujours la
valeur de la zone, 300. Un récursif donne la durée qui reste dans son cache : 289 signifie
que la réponse a été mise en cache onze secondes plus tôt. C'est le moyen le plus simple de
savoir si tu vois la zone ou un cache.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre et résous une fois `www.example.test`,
pour remplir le cache du récursif. Pose ensuite la même question au récursif. Prédis
lesquels des drapeaux `aa` et `ra` vont apparaître.

```bash
sudo ip netns exec ch07-cli dig www.example.test
```

- `ip netns exec ch07-cli` : exécute dans le netns du client, qui interroge le récursif
  10.7.0.53.

```console
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 63073
;; flags: qr rd ra; QUERY: 1, ANSWER: 1, AUTHORITY: 0, ADDITIONAL: 1
[…]
;; ANSWER SECTION:
www.example.test.	289	IN	A	10.7.0.80

;; Query time: 0 msec
;; SERVER: 10.7.0.53#53(10.7.0.53) (UDP)
```

Pas de `aa` : le récursif ne fait autorité sur rien. Le TTL de 289 trahit le cache.
Interroge maintenant directement le serveur de la zone, sans récursion ; la sortie est
celle de la section « Comprendre ».

```bash
sudo ip netns exec ch07-cli dig @10.7.0.3 www.example.test +norecurse
```

- `@10.7.0.3` : envoie la question à ce serveur plutôt qu'au récursif.
- `+norecurse` : met le bit RD à zéro, comme le fait un récursif qui interroge un
  autoritaire.

Pose la même question à la racine. Prédis ce que contiendra la section de réponse.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.1 www.example.test +norecurse
```

```console
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 23950
;; flags: qr; QUERY: 1, ANSWER: 0, AUTHORITY: 1, ADDITIONAL: 2
[…]
;; AUTHORITY SECTION:
test.			172800	IN	NS	ns1.nic.test.

;; ADDITIONAL SECTION:
ns1.nic.test.		172800	IN	A	10.7.0.2
```

Aucune réponse, aucun `aa`, et pourtant NOERROR : c'est un renvoi. Termine par un nom qui
n'existe pas.

```bash
sudo ip netns exec ch07-cli dig nexiste.example.test
```

```console
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: 16069
;; flags: qr rd ra; QUERY: 1, ANSWER: 0, AUTHORITY: 1, ADDITIONAL: 1
[…]
;; AUTHORITY SECTION:
example.test.		49	IN	SOA	ns1.example.test. hostmaster.example.test. 2026120401 3600 600 1209600 60
```

Le SOA dans l'autorité porte le TTL de la réponse négative : 60 secondes à la première
question, puis un compte à rebours tant que le récursif la garde en cache, ici 49.

## Idée reçue

« NOERROR avec une réponse vide, c'est un bug du serveur. » C'est une réponse NODATA,
parfaitement normale : le nom existe, mais pas avec le type demandé. Un client qui demande
A et AAAA en reçoit souvent une, et les traiter comme des erreurs fausse les tableaux de
bord. Une réponse vide est aussi la forme d'un renvoi : seule la section d'autorité, et
l'absence de `aa`, les distinguent.

## Relances probables

- **Comment savoir si la réponse vient d'un cache ?** Absence de `aa` et TTL inférieur à
  celui de la zone ; pour la valeur de référence, interroge un autoritaire avec `@` et
  `+norecurse`.
- **Que veut dire `udp: 1232` ?** C'est la taille maximale de réponse UDP annoncée par EDNS ;
  au-delà, le serveur tronque : voir [[dns-udp-tcp]].
- **`dig` et `getent` peuvent-ils répondre différemment ?** Oui : `dig` parle DNS
  directement, `getent` passe par la bibliothèque C et `/etc/hosts` : voir
  [[dns-resolv-conf]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-4.1.1 — RFC 1035, section 4.1.1 « Header section format » : les drapeaux QR, AA, TC, RD, RA et les codes de réponse, dont NXDOMAIN (3) et SERVFAIL (2).
- #link https://www.rfc-editor.org/rfc/rfc9499.html#section-3 — RFC 9499, section 3 « DNS Response Codes » : définitions de NOERROR, NXDOMAIN et NODATA ; le renvoi (« Referrals ») est défini à la section 4.
- #link https://www.rfc-editor.org/rfc/rfc2308.html#section-5 — RFC 2308, section 5 : le SOA placé dans la section d'autorité porte la durée de vie d'une réponse négative.
- #link https://www.rfc-editor.org/rfc/rfc6891.html#section-6.1.2 — RFC 6891, section 6.1.2 : la pseudo-section OPT d'EDNS porte la taille de charge UDP acceptée par l'émetteur.
- #link https://www.rfc-editor.org/rfc/rfc4035.html#section-3.2.3 — RFC 4035, section 3.2.3 : le bit AD, posé par un résolveur qui a validé les données.
