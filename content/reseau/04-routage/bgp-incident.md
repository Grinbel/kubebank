---
id: rte-bgp-incident
titre: "Fuite ou détournement de route : qu'est-ce qui protège, RPKI et filtres ?"
niveau: 5
tags: [routage, bgp, rpki, securite]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu distingues un détournement, où quelqu'un annonce un préfixe qui
n'est pas à lui, d'une fuite, où une route légitime est propagée là où elle n'aurait pas
dû aller. Il attend ce que RPKI prouve réellement, la validation de l'origine, et ce qu'il
ne prouve pas, le chemin. Présenter RPKI comme une protection complète de BGP est la
réponse qui inquiète.

## Réponse en 30 secondes

Un détournement survient quand un AS annonce un préfixe
qui ne lui appartient pas, souvent plus spécifique, ce qui attire le trafic par la règle
du plus long préfixe. Une fuite survient quand un AS réannonce à un opérateur ou à un pair
des routes qu'il n'aurait dû donner qu'à ses clients. RPKI permet au titulaire d'un
préfixe de signer un ROA, qui dit quel AS peut l'annoncer et jusqu'à quelle longueur.
Les routeurs qui valident jettent les annonces invalides. Cela arrête les erreurs
d'origine, mais pas un attaquant qui forge le bon AS d'origine dans le chemin, ni les
fuites. Contre celles-ci, il faut des filtres de préfixes par client et les rôles BGP.

## Comprendre

Prends un titulaire, AS 64500, qui annonce 198.51.100.0/24. Un autre réseau, AS 64511,
annonce par erreur ou par malveillance 198.51.100.0/25, la moitié de ce bloc. Tous les
routeurs qui acceptent cette annonce ont désormais deux routes : le /24 vers le titulaire
et le /25 vers l'intrus. Le plus long préfixe gagne partout, sans aucune considération de
politique, et la moitié du trafic destiné au titulaire part chez l'intrus.

```diagram
type: sequence
caption: Le ROA du titulaire rend le /25 de l'intrus invalide ; un opérateur qui valide le jette, et le plus long préfixe ne peut plus jouer.
actors: [AS 64500 titulaire, AS 64511 intrus, opérateur, cache RPKI]
steps:
  - "AS 64500 titulaire -> cache RPKI: ROA 198.51.100.0/24, max /24"
  - "cache RPKI -> opérateur: VRP 198.51.100.0/24-24, AS 64500"
  - "AS 64500 titulaire -> opérateur: annonce 198.51.100.0/24"
  - "note opérateur: Valid"
  - "AS 64511 intrus -> opérateur: annonce 198.51.100.0/25"
  - "note opérateur: Invalid : longueur > max"
  - "opérateur => opérateur: jette le /25"
```

RPKI, Resource Public Key Infrastructure, est une infrastructure à clés publiques adossée
aux registres d'adresses. Le titulaire d'un bloc y publie un ROA, Route Origin
Authorization : un objet signé qui autorise un AS à être l'origine d'un préfixe, avec une
longueur maximale. Des validateurs téléchargent et vérifient ces objets, puis transmettent
aux routeurs une liste simple, les VRP, Validated ROA Payloads. Pour chaque route reçue,
le routeur calcule un état : `Valid` si un VRP correspond au préfixe, à la longueur et à
l'AS d'origine, `Invalid` si un VRP couvre le préfixe sans correspondre, `NotFound` si
aucun ne le couvre. La politique courante est de jeter les `Invalid`.

Dans l'exemple, le ROA limite la longueur à /24. Le /25 de l'intrus est couvert mais ne
correspond pas, donc il est invalide et jeté par les réseaux qui valident. C'est pour
cela que la RFC 9319 recommande des ROA minimaux, sans longueur maximale large : un ROA
autorisant jusqu'au /24 sur un /16 laisse libres tous les /24 non annoncés.

La limite est essentielle. La validation ne regarde que le dernier AS du chemin,
l'origine. Un attaquant peut annoncer le préfixe exact en ajoutant l'AS du titulaire à la
fin de l'`AS_PATH` : l'origine paraît correcte, la route est `Valid`, et seul un chemin
plus court ou un préfixe non couvert lui fait gagner du trafic. La RFC 6811 précise
d'ailleurs que la vérification du chemin complet sort de son périmètre.

La fuite est un autre problème. La RFC 7908 la définit comme la propagation d'une route
au-delà de ce que prévoient les relations entre réseaux, par exemple un client qui
réannonce à son second opérateur les routes reçues du premier. Les origines sont toutes
légitimes, donc RPKI ne voit rien. Les parades sont des filtres de préfixes stricts sur
chaque session client, la RFC 8212 qui interdit d'annoncer quoi que ce soit sans
politique explicite, et les rôles BGP de la RFC 9234, où chaque session déclare
« client », « opérateur » ou « pair » et où l'attribut OTC, Only to Customer, marque les
routes qui ne doivent pas remonter.

## Relances probables

- **Pourquoi un détournement en préfixe exact attire-t-il moins de trafic ?** Parce qu'il
  ne bénéficie plus du plus long préfixe : chaque réseau compare alors les deux routes par
  ses propres critères, et seule une partie choisit l'intrus. Voir [[rte-plus-long-prefixe]].
- **Que se passe-t-il pour une route `NotFound` ?** Elle est acceptée par la plupart des
  politiques, puisque beaucoup de préfixes n'ont pas encore de ROA ; jeter les `NotFound`
  couperait une partie d'Internet.
- **Si mon validateur tombe, mes routes deviennent-elles invalides ?** Sans VRP, le
  routeur ne peut rien conclure et les routes passent en `NotFound`, donc acceptées ; c'est
  pourquoi on déploie plusieurs validateurs.
- **Comment BGP choisit-il entre deux routes de même préfixe ?** Voir [[rte-bgp-attributs]].

## Ce qui distingue une réponse senior

Un senior part de son propre réseau : il publie des ROA pour tous ses préfixes, avec la
longueur exacte de ce qu'il annonce, avant de penser à valider ceux des autres. Il
prévoit le cas d'un service anti-DDoS qui doit annoncer ses préfixes et crée le ROA à
l'avance, comme le discute la RFC 9319. Il sait que RPKI arrête les erreurs d'origine, accidentelles ou non, mais
pas un chemin forgé, et qu'il faut le compléter par des filtres sur chaque session client. Il cite enfin les rôles BGP comme la réponse normalisée aux fuites.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc6480.html — RFC 6480 : l'architecture RPKI et les ROA, qui autorisent un ou plusieurs AS à être l'origine de routes vers un bloc d'adresses.
- #link https://www.rfc-editor.org/rfc/rfc6811.html#section-2 — RFC 6811, section 2 : états Valid, Invalid et NotFound selon les VRP, et l'exclusion de la vérification du chemin complet.
- #link https://www.rfc-editor.org/rfc/rfc9319.html#section-3 — RFC 9319, section 3 « Forged-Origin Sub-Prefix Hijack » et section 5 : un ROA à longueur maximale large expose les sous-préfixes non annoncés, d'où les ROA minimaux.
- #link https://www.rfc-editor.org/rfc/rfc7908.html#section-2 — RFC 7908, section 2 : définition d'une fuite de route comme propagation au-delà de la portée prévue.
- #link https://www.rfc-editor.org/rfc/rfc9234.html#section-4 — RFC 9234, sections 4 et 5 : rôles BGP et attribut OTC pour empêcher les fuites.
- #link https://www.rfc-editor.org/rfc/rfc8212.html — RFC 8212 : pas d'import ni d'export eBGP sans politique explicite.
- #link https://www.rfc-editor.org/rfc/rfc5398.html — RFC 5398 : numéros d'AS réservés à la documentation, dont 64496 à 64511 utilisés dans l'exemple.
