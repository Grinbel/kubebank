---
id: dns-cname-apex
titre: "Pourquoi ne peux-tu pas mettre un CNAME sur `example.com` lui-même, et comment les fournisseurs contournent-ils la règle ?"
niveau: 2
tags: [dns, cname, apex, alias]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury pose la question parce que tout le monde a voulu un jour pointer son domaine nu
vers un répartiteur de charge cloud. Il attend la règle, sa cause dans la définition du
CNAME, et la parade des fournisseurs avec ses limites. La réponse qui inquiète : « c'est
une limitation de mon hébergeur DNS », sans savoir que la règle vient du protocole.

## Réponse en 30 secondes

Un CNAME dit que le nom est un alias, et la RFC 1034 interdit qu'un nom porteur d'un CNAME
ait une autre donnée. Or l'apex d'une zone, le nom de la zone lui-même, porte
obligatoirement un SOA et des enregistrements NS. Un CNAME à l'apex contredirait donc la
règle, et les serveurs refusent de charger la zone. Les fournisseurs contournent le
problème côté serveur : Route 53 propose des enregistrements alias, d'autres parlent
d'ALIAS, d'ANAME ou d'aplatissement de CNAME. Le serveur résout lui-même la cible et
répond par de simples A et AAAA, ce qui reste compatible avec tous les clients.

## Comprendre

Sur le banc du chapitre, on tente d'écrire une zone `example.test` dont l'apex est un alias
vers le répartiteur d'un fournisseur, `lb.fournisseur.test`. Les deux vérificateurs de zone
installés, celui de BIND et celui de NSD, la refusent avec le même motif : « CNAME and
other data ».

```diagram
type: blocks
caption: À l'apex, le SOA et les NS sont obligatoires. Un CNAME y ajouterait une donnée interdite, parce qu'un alias ne peut rien porter d'autre.
nodes:
  - {id: apex, label: "example.test", sub: "l'apex de la zone", at: [1, 1], w: 2, style: accent}
  - {id: soa, label: SOA, sub: "obligatoire", at: [1, 2]}
  - {id: ns, label: NS, sub: "obligatoire", at: [2, 2]}
  - {id: cname, label: "CNAME lb.fournisseur.test", sub: "refusé", at: [3, 2], style: muted}
  - {id: www, label: "www.example.test", sub: "nom ordinaire", at: [3, 1]}
edges:
  - apex -- soa
  - apex -- ns
  - www -> cname: autorisé ici
```

La cause est dans la définition de l'alias. Quand un résolveur reçoit un CNAME pour un nom,
il en déduit que toutes les données de ce nom sont celles de la cible, quel que soit le
type demandé. C'est ce qui permet de garder un CNAME en cache et de l'utiliser pour un MX ou
un TXT sans redemander. Si l'apex portait un CNAME, un résolveur qui demande les NS ou le
SOA de la zone suivrait l'alias et lirait ceux d'une autre zone. Le service de messagerie
du domaine, ses preuves de propriété en TXT et sa délégation seraient tous détournés. La
RFC 1034 le règle en une phrase : si un CNAME est présent sur un nom, aucune autre donnée
ne doit l'être.

Le besoin, lui, est réel. Un répartiteur de charge cloud a un nom stable mais des adresses
qui changent ; on veut que `example.test` le suive, comme `www.example.test` le suit par un
CNAME. Les fournisseurs ont donc ajouté un type de pseudo-enregistrement, propre à leur
plateforme. Route 53 l'appelle alias : on écrit à l'apex un enregistrement de type A dont la
valeur est une ressource AWS, et Route 53 répond par les adresses courantes de cette
ressource. Le client reçoit un A ordinaire et ne sait rien du mécanisme.

Ce contournement a des limites. Aucune norme ne le décrit : il ne vit que chez le
fournisseur qui l'a inventé, et une migration vers un autre hébergeur DNS impose de le
remplacer par l'équivalent maison du nouveau, ou par des A fixes. Sur Route 53, un alias
vers une ressource AWS n'a pas non plus de TTL réglable : Route 53 applique le TTL par
défaut de la ressource.

Un nom ordinaire, comme `www`, peut porter un CNAME sans problème, à condition de ne rien
porter d'autre. L'erreur symétrique existe : ajouter un TXT de vérification sur un nom qui
est déjà un CNAME est refusé pour la même raison.

## Vérifie-le toi-même

Écris la zone fautive dans un fichier. Prédis ce que diront les deux vérificateurs.

```bash
printf '$TTL 300\n@     IN SOA ns1.example.test. hostmaster.example.test. 1 3600 600 1209600 60\n@     IN NS    ns1.example.test.\nns1   IN A     10.7.0.3\n@     IN CNAME lb.fournisseur.test.\n' > apex.zone
cat apex.zone
```

- `printf` : écrit le texte ; chaque `\n` termine une ligne. Les guillemets simples
  empêchent le shell d'interpréter `$TTL`.

```console
$TTL 300
@     IN SOA ns1.example.test. hostmaster.example.test. 1 3600 600 1209600 60
@     IN NS    ns1.example.test.
ns1   IN A     10.7.0.3
@     IN CNAME lb.fournisseur.test.
```

```bash
named-checkzone example.test apex.zone
```

- `named-checkzone` : charge la zone comme le ferait le serveur BIND ; le premier argument
  est le nom de la zone, le second le fichier.

```console
dns_master_load: apex.zone:5: example.test: CNAME and other data
dns_master_load: apex.zone:5: example.test: CNAME and other data
zone example.test/IN: loading from master file apex.zone failed: CNAME and other data
zone example.test/IN: not loaded due to errors.
```

```bash
nsd-checkzone example.test apex.zone
```

- `nsd-checkzone` : même contrôle avec l'analyseur de NSD.

```console
[2026-12-04 03:44:35.917] nsd-checkzone[2645318]: error: apex.zone:5: CNAME and other data at the same name
zone example.test file apex.zone has 1 errors
```

Les deux outils sortent avec le code 1 : la zone ne serait pas servie.

## Idée reçue

« Avec un CNAME à l'apex, seul le A serait remplacé. » Un CNAME n'est pas un type
d'adresse : il remplace toutes les données du nom, pour tous les types. C'est précisément
pour cela qu'il ne peut cohabiter avec rien, et que les fournisseurs ont dû inventer un
mécanisme côté serveur qui ne renvoie que des adresses.

## Relances probables

- **Pourquoi un alias Route 53 n'a-t-il pas de TTL ?** Parce que Route 53 applique le TTL par
  défaut de la ressource visée ; pour un alias vers un autre enregistrement de la même
  zone, il reprend le TTL de cet enregistrement.
- **Que fait le type HTTPS, plus récent ?** L'enregistrement HTTPS, défini par la RFC 9460,
  peut désigner un autre nom à l'apex en mode alias, sans enfreindre la règle du CNAME,
  mais seulement pour les clients qui le lisent.
- **Quels autres types sont refusés à côté d'un CNAME ?** Tous, sauf les enregistrements de
  signature DNSSEC : voir [[dns-enregistrements]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-3.6.2 — RFC 1034, section 3.6.2 « Aliases and canonical names » : si un CNAME est présent sur un nom, aucune autre donnée ne doit y être, ce qui permet de suivre un CNAME en cache pour tout type.
- #link https://www.rfc-editor.org/rfc/rfc2181.html#section-10.1 — RFC 2181, section 10.1 « CNAME resource records » : un nom porteur d'un CNAME ne peut avoir d'autres données, à l'exception des enregistrements DNSSEC.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resource-record-sets-choosing-alias-non-alias.html — Route 53, « Choosing between alias and non-alias records » : contrairement à un CNAME, un alias peut se placer à l'apex ; le TTL d'un alias vers une ressource AWS n'est pas réglable, Route 53 applique celui de la ressource.
- #link https://www.rfc-editor.org/rfc/rfc9460.html#section-2.4.2 — RFC 9460, section 2.4.2 « AliasMode » : les enregistrements SVCB et HTTPS en mode alias peuvent servir à l'apex.
