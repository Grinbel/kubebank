---
id: dns-migration
titre: "Tu dois faire passer un domaine en production chez un nouvel hébergeur DNS sans coupure : quel est ton plan ?"
niveau: 5
tags: [dns, migration, ttl, dnssec]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut un plan ordonné, où chaque étape a sa raison dans un mécanisme du DNS : TTL
des enregistrements, TTL des NS chez la parente, période où les deux hébergeurs servent,
DNSSEC. Il écoute aussi la manière de vérifier et de revenir en arrière. La réponse qui
inquiète : « je change les serveurs de noms chez le registraire et j'attends la
propagation ».

## Réponse en 30 secondes

Je recopie d'abord toute la zone chez le nouvel hébergeur et je vérifie, serveur par
serveur, qu'il répond comme l'ancien. Je baisse ensuite le TTL des NS, chez l'ancien
hébergeur et si possible au registre, puis j'attends l'ancien TTL, souvent deux jours. Si
la zone est signée, je retire le DS au registre et j'attends son TTL, ou je prépare les
clés des deux côtés. Je change alors les NS au registre. Pendant la bascule, les deux
hébergeurs servent la même zone, et je gèle les modifications ou je les fais aux deux
endroits. Quand plus aucune requête n'arrive chez l'ancien, je remonte les TTL, je réactive
DNSSEC et seulement alors je ferme l'ancien.

## Comprendre

Le domaine `example.com` est servi par l'hébergeur A ; il doit passer chez B. Deux
générations de données vivent dans les caches du monde : les enregistrements de la zone,
avec leur TTL, et la délégation elle-même, c'est-à-dire les NS publiés par la zone `com`,
que les récursifs gardent aussi en cache. Le changement de NS au registre ne prend effet
pour un récursif que lorsque sa copie de la délégation expire.

```diagram
type: sequence
caption: Chaque étape attend l'expiration d'un TTL avant la suivante. Les deux hébergeurs servent la même zone pendant toute la période où des caches pointent encore vers l'ancien.
actors: [toi, hébergeur A, hébergeur B, registre]
steps:
  - "toi -> hébergeur B: recopie la zone, vérifie chaque nom"
  - "toi -> hébergeur A: baisse le TTL des NS"
  - "toi -> registre: retire le DS si la zone est signée"
  - == attendre l'ancien TTL des NS et du DS ==
  - "toi => registre: remplace les NS de A par ceux de B"
  - "note hébergeur A: sert encore, zone gelée ou synchronisée"
  - == attendre le TTL des NS de la parente ==
  - "toi -> hébergeur B: remonte les TTL, réactive DNSSEC"
  - "toi -> hébergeur A: ferme, quand il ne reçoit plus rien"
```

La première étape est la copie et sa vérification. On exporte la zone de A et on la
recrée chez B, en remplaçant les enregistrements propres à A, comme les alias d'apex qui
n'existent que chez un fournisseur : voir [[dns-cname-apex]]. On interroge ensuite chaque
serveur de B directement, avec `dig @serveur nom type +norecurse`, pour chaque nom
important, et on compare avec A. Une différence découverte après la bascule se paie au TTL
près.

La deuxième étape porte sur le TTL des NS, qui gouverne la durée de la bascule et celle
d'un retour arrière. La documentation de Route 53 rappelle que ce TTL vaut souvent 172 800
secondes, deux jours, et recommande de le baisser entre 60 et 900 secondes chez l'ancien et
le nouvel hébergeur. Elle note aussi que les résolveurs peuvent garder le TTL des NS de la
zone parente, celui que publie le registre : il faut donc le réduire aussi quand le
registre le permet, sinon le délai reste de deux jours. On attend que l'ancien TTL soit
écoulé avant de continuer, parce qu'un cache rempli juste avant la baisse garde l'ancienne
durée.

DNSSEC est le piège classique. Si le DS publié au registre correspond aux clés de A, et que
B signe avec d'autres clés, tout résolveur qui valide rejettera les réponses de B et
renverra SERVFAIL. La procédure de Route 53 retire le DS avant la migration, attend, puis
réactive la signature à la fin, au prix d'une période sans DNSSEC. L'autre voie est de
publier les clés des deux hébergeurs dans les deux zones pendant la transition, ce qui
suppose leur coopération ; la RFC 8901 décrit ces modèles à plusieurs signataires.

Vient ensuite la bascule elle-même, au registre. Pendant la durée du TTL des NS, certains
récursifs interrogent A et d'autres B : les deux doivent donner les mêmes réponses. On gèle
donc les changements de zone, ou on les applique aux deux. On surveille le trafic de
requêtes chez A ; quand il tombe à presque rien, on remonte le TTL des NS, puis on
réactive DNSSEC chez B en publiant le nouveau DS.

Le retour arrière tient en une phrase : remettre les NS de A au registre. Il n'est rapide
que si les TTL sont encore bas et si A sert toujours la zone, ce qui justifie de ne fermer
A qu'à la toute fin.

## Idée reçue

« Il suffit de baisser le TTL des enregistrements de la zone. » Le TTL des A et des CNAME
gouverne un changement d'adresse, pas un changement d'hébergeur. Une migration change la
délégation, dont la durée de vie est celle des NS, et pour une bonne part celle que publie
la zone parente. Sans action sur ces TTL, la bascule et le retour arrière prennent deux
jours, même avec des enregistrements à 60 secondes.

## Relances probables

- **Comment sais-tu que plus personne n'interroge l'ancien hébergeur ?** Par ses journaux ou
  métriques de requêtes ; tant qu'il en reçoit, des caches pointent vers lui.
- **Pourquoi ne pas fermer l'ancien dès la bascule ?** Les récursifs qui ont encore
  l'ancienne délégation en cache obtiendraient SERVFAIL ou un délai dépassé : voir
  [[dns-servfail]].
- **Que vérifier sur le nouvel hébergeur avant de basculer ?** Que chaque serveur répond en
  autorité, avec le drapeau `aa`, que le SOA et les NS de la zone sont ceux de B, et que les
  NS publiés dans la zone concordent avec ceux du registre : voir [[dns-delegation]].

## Ce qui distingue une réponse senior

Un senior raisonne en fenêtres de cache et en réversibilité. Il donne des durées chiffrées :
deux jours d'attente après la baisse des NS, puis quelques minutes de bascule. Il traite le
DS comme le risque principal, parce qu'une erreur y produit un SERVFAIL total chez les
utilisateurs de résolveurs qui valident, et invisible pour les autres. Il garde l'ancien
hébergeur en service jusqu'à la fin et prévoit le retour arrière avant de commencer. Il
vérifie enfin avec `dig +trace` et avec plusieurs récursifs publics, pas seulement avec
celui de son bureau, dont le cache ne représente personne.

## Sources

- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/migrate-dns-domain-in-use.html#migrate-dns-lower-ttl — Route 53, « Making Route 53 the DNS service for a domain that's in use », étape 4 : TTL des NS souvent de 172 800 secondes, à baisser entre 60 et 900 secondes, y compris chez la parente car les résolveurs peuvent garder son TTL.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/migrate-dns-domain-in-use.html#migrate-remove-ds — même page, étape 5 : retirer le DS de la zone parente avant la migration, DNSSEC ne pouvant être actif chez deux fournisseurs à la fois dans cette procédure.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/migrate-dns-domain-in-use.html#migrate-dns-wait-for-ttl — même page, étape 6 : attendre l'expiration de l'ancien TTL avant de changer les NS.
- #link https://www.rfc-editor.org/rfc/rfc8901.html — RFC 8901, « Multi-Signer DNSSEC Models » : plusieurs fournisseurs signent la même zone, chacun publiant les clés de l'autre.
- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-4.2.2 — RFC 1034, section 4.2.2 : les NS des deux côtés de la coupure doivent rester cohérents.
- #link https://www.rfc-editor.org/rfc/rfc2308.html#section-5 — RFC 2308, section 5 : les réponses négatives se gardent aussi en cache, pour la durée tirée du SOA.
