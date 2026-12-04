---
id: dns-delegation
titre: "Comment délègue-t-on une sous-zone, et à quoi sert un enregistrement glue ?"
niveau: 3
tags: [dns, delegation, glue, zone]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce qui se passe au registre quand on « change les serveurs de
noms » d'un domaine, et pourquoi certains noms de serveurs exigent une adresse dans la zone
parente. Il attend la notion de coupure de zone, de renvoi, et le cas circulaire que la glue
résout. La réponse qui inquiète : « la glue, c'est le A du serveur de noms », sans savoir
quand elle est indispensable ni qui la publie.

## Réponse en 30 secondes

Déléguer une sous-zone, c'est publier dans la zone parente des enregistrements NS qui
désignent les serveurs de la sous-zone. La parente ne fait plus autorité sous cette
coupure : elle répond par un renvoi vers ces serveurs. Si un serveur porte un nom situé
dans la zone qu'il sert, par exemple `ns1.example.test` pour `example.test`, il faut son
adresse pour l'atteindre, et cette adresse est justement dans la zone à atteindre. La
parente publie donc aussi son adresse : c'est la glue, livrée dans la section additionnelle
du renvoi. Sans elle, la résolution tourne en rond et finit en SERVFAIL.

## Comprendre

Sur le banc du chapitre, la zone `test.`, servie par 10.7.0.2, délègue `example.test` au
serveur `ns1.example.test`, 10.7.0.3. Voici les deux lignes de la zone parente qui font la
délégation :

```text
example.test.    172800 IN NS ns1.example.test.
ns1.example.test. 172800 IN A 10.7.0.3
```

La première est la délégation, la seconde la glue. Interrogé sur `www.example.test`, le
serveur de `test.` ne répond pas : il renvoie la ligne NS dans la section d'autorité et la
ligne A dans la section additionnelle. Si l'on retire la glue, le renvoi ne contient plus
que le nom du serveur, et le récursif ne peut plus résoudre `www.example.test`.

```diagram
type: sequence
caption: Sans glue, le récursif doit connaître l'adresse de ns1.example.test pour interroger example.test, mais seul example.test peut la lui donner.
actors: [récursif, test., example.test]
steps:
  - "récursif -> test.: A www.example.test ?"
  - "test. --> récursif: NS ns1.example.test, sans adresse"
  - "note récursif: l'adresse de ns1 est sous la coupure"
  - "récursif -> récursif: abandon, SERVFAIL"
  - "== avec glue =="
  - "test. --> récursif: NS ns1.example.test + A 10.7.0.3"
  - "récursif => example.test: A www.example.test ?"
```

La coupure de zone est la frontière entre deux zones. Au-dessus, la parente détient les NS
de la délégation ; en dessous, la sous-zone détient ses propres NS, son SOA et toutes ses
données. Les deux jeux de NS doivent concorder : la RFC 1034 demande à l'administrateur de
les garder cohérents. Le récursif apprend ceux de la parente par le renvoi, puis ceux de la
sous-zone dans la réponse qui fait autorité.

La glue n'est nécessaire que si le nom du serveur est sous la coupure, ce que la RFC 1034
dit en toutes lettres. Un serveur nommé `ns.hebergeur.test` pour la zone `example.test`
n'en a pas besoin : le récursif résout son nom par une autre branche de l'arbre, au prix de
quelques requêtes de plus. À l'inverse, si tu déclares
`ns1.example.com` comme serveur de `example.com`, son adresse doit être publiée en glue
dans la zone `com`, donc transmise au registre.

La glue n'appartient pas à la zone parente au sens de l'autorité. C'est une copie, servie
seulement dans les renvois. Si l'adresse du serveur change, il faut la changer aux deux
endroits, chez soi et au registre ; sinon le renvoi continue d'envoyer les récursifs vers
l'ancienne adresse jusqu'à expiration de son TTL, ici deux jours. La RFC 9471 impose
désormais au serveur parent d'inclure toute la glue des serveurs situés dans la zone
déléguée, ou de tronquer la réponse pour forcer TCP si elle ne tient pas.

Une délégation peut aussi casser sans toucher à la glue. Si le serveur désigné ne sert pas
la zone, il répond REFUSED : c'est une délégation boiteuse, « lame delegation », que la
RFC 9499 définit, et le récursif finit en SERVFAIL : voir [[dns-servfail]].

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre. Demande au serveur de `test.` un nom
de la sous-zone, sans récursion. Prédis la section qui contient l'adresse 10.7.0.3.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.2 www.example.test +norecurse
```

- `ip netns exec ch07-cli` : exécute dans le netns du client.
- `@10.7.0.2` : interroge le serveur de la zone parente `test.`.
- `+norecurse` : demande sans récursion, comme le fait un récursif.

```console
[…]
;; AUTHORITY SECTION:
example.test.		172800	IN	NS	ns1.example.test.

;; ADDITIONAL SECTION:
ns1.example.test.	172800	IN	A	10.7.0.3
```

Retire la glue de la zone parente et fais-la relire.

```bash
sudo sed -i '/^ns1.example.test. 172800 IN A 10.7.0.3$/d' /run/banc-dns/test.zone
sudo kill -HUP "$(cat /run/banc-dns/tld/nsd.pid)"
sudo ip netns exec ch07-cli dig @10.7.0.2 www.example.test +norecurse
```

- `sed -i` : `-i` modifie le fichier sur place ; la commande `d` efface la ligne de glue.
- `kill -HUP` : `-HUP` fait relire sa zone au serveur de `test.`.

```console
;; flags: qr; QUERY: 1, ANSWER: 0, AUTHORITY: 1, ADDITIONAL: 1
[…]
;; AUTHORITY SECTION:
example.test.		172800	IN	NS	ns1.example.test.
```

La section additionnelle a disparu ; le compteur `ADDITIONAL: 1` ne compte plus que la
pseudo-section EDNS. Demande maintenant le nom au récursif, dont le cache est encore vide
pour cette zone. Prédis le statut.

```bash
sudo ip netns exec ch07-cli dig www.example.test
```

```console
;; ->>HEADER<<- opcode: QUERY, status: SERVFAIL, id: 16672
```

Relance `sudo ./banc-dns.sh` pour retrouver une zone parente intacte.

## Idée reçue

« Tout serveur de noms doit avoir une glue dans la zone parente. » La glue n'est utile que
pour un serveur dont le nom est sous la coupure qu'il sert. Un serveur nommé dans une autre
zone se résout par le chemin normal ; Route 53, par exemple, attribue à chaque zone des
serveurs nommés dans ses propres domaines `awsdns`, et ses clients n'ont aucune glue à
publier.

## Relances probables

- **Qu'est-ce qui change concrètement quand on change de serveurs de noms chez le
  registraire ?** Les NS de la délégation dans la zone du domaine de premier niveau, et la
  glue s'il y en a. Leur TTL, souvent de deux jours, fixe la durée de la bascule : voir
  [[dns-migration]].
- **Les NS de la parente et de l'enfant peuvent-ils différer ?** Ils ne le devraient pas ; un
  écart produit des comportements différents selon le récursif, et l'un des serveurs finit
  souvent boiteux.
- **Comment voir une délégation de bout en bout ?** `dig +trace` suit chaque renvoi depuis
  la racine : voir [[dns-resolution]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-4.2.1 — RFC 1034, section 4.2.1 « Technical considerations » : la délégation par NS dans la parente, la glue nécessaire seulement si le nom du serveur est sous la coupure, et utilisée seulement dans les renvois.
- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-4.2.2 — RFC 1034, section 4.2.2 « Administrative considerations » : les NS de la délégation et la glue des deux côtés de la coupure doivent rester cohérents.
- #link https://www.rfc-editor.org/rfc/rfc9471.html#section-3.1 — RFC 9471, section 3.1 « Glue for In-Domain Name Servers » : un serveur qui renvoie doit inclure toute la glue disponible des serveurs situés dans la zone déléguée, ou poser TC=1.
- #link https://www.rfc-editor.org/rfc/rfc9499.html#section-7 — RFC 9499, section 7 « Zones » : définitions de la glue, de la coupure de zone et de la délégation boiteuse.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/SOA-NSrecords.html — Route 53, « NS and SOA records » : les quatre serveurs de noms attribués à une zone portent des noms en `awsdns`.
- #link https://nsd.docs.nlnetlabs.nl/en/latest/manpages/nsd.html — nsd(8), section des signaux : SIGHUP met à jour les zones.
