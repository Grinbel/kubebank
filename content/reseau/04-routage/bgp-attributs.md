---
id: rte-bgp-attributs
titre: "Comment BGP choisit-il une route, et comment influences-tu le trafic qui entre chez toi ?"
niveau: 5
tags: [routage, bgp, local-pref, ingenierie-de-trafic]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu connais l'ordre du processus de décision et, surtout, l'asymétrie
fondamentale : tu décides seul de ton trafic sortant, mais le trafic entrant dépend des
choix des autres. Il attend les leviers concrets pour chaque sens et leurs limites.
Croire qu'on peut imposer à Internet le lien par lequel il te joint est le signal d'alarme.

## Réponse en 30 secondes

Entre plusieurs routes vers le même préfixe, BGP prend d'abord celle de plus forte
préférence locale, `LOCAL_PREF`, fixée par ta propre politique. À égalité viennent, dans
l'ordre, l'`AS_PATH` le plus court, l'origine la plus basse, le `MED` le plus bas entre
routes du même voisin, eBGP plutôt qu'iBGP, le relais le plus proche en coût interne, puis
des départages par identifiant. Pour le trafic sortant, `LOCAL_PREF` suffit, car la
décision est chez toi. Pour le trafic entrant, tu ne peux que suggérer : allonger
l'`AS_PATH` d'un côté, envoyer un `MED` à un voisin qui te joint par deux liens, annoncer un
préfixe plus spécifique, ou poser des communautés que ton opérateur interprète.

## Comprendre

Prends une entreprise, AS 64500, qui annonce 198.51.100.0/24 à deux opérateurs : A, un
lien rapide, et B, un lien de secours. Elle veut que tout entre et sorte par A, et que B ne
serve qu'en cas de panne.

```diagram
type: blocks
caption: La sortie se règle chez soi par LOCAL_PREF ; l'entrée se négocie en rendant la route par B moins attirante pour les autres.
nodes:
  - {id: ent, label: AS 64500, sub: "198.51.100.0/24", at: [1, 2], style: accent}
  - {id: a, label: opérateur A, sub: "AS_PATH 64500", at: [2, 1]}
  - {id: b, label: opérateur B, sub: "AS_PATH 64500 64500 64500", at: [2, 3]}
  - {id: net, label: reste d'Internet, sub: "choisit l'AS_PATH court", at: [3, 2], style: ext}
edges:
  - ent -> a: LOCAL_PREF 200 en sortie
  - ent -> b: LOCAL_PREF 100
  - net => a: entrée préférée
  - net --> b: secours
```

Le processus de décision de la RFC 4271 se déroule en deux temps. D'abord, chaque route
reçoit un degré de préférence : pour une route apprise en iBGP, c'est la valeur de
`LOCAL_PREF` ; pour une route apprise en eBGP, c'est la politique locale qui le calcule,
et le résultat devient le `LOCAL_PREF` réannoncé à l'intérieur de l'AS. La plus forte
préférence gagne. Ensuite seulement, les égalités se départagent dans un ordre imposé :
le moins d'AS dans l'`AS_PATH`, l'origine la plus basse, le `MED` le plus bas, à comparer
seulement entre routes du même AS voisin, une route eBGP plutôt qu'iBGP, le plus faible
coût interne vers le relais, le plus petit identifiant BGP, la plus petite adresse de
voisin. Les implémentations ajoutent des critères propres : FRR, par exemple, regarde un
poids local avant `LOCAL_PREF`.

Pour le trafic sortant, l'entreprise donne un `LOCAL_PREF` de 200 aux routes reçues de A
et de 100 à celles de B. Comme ce critère passe avant tous les autres, tout sort par A
tant que A annonce quelque chose, quelle que soit la longueur des chemins.

Le trafic entrant est une autre affaire. Chaque réseau d'Internet applique sa propre
politique, et son `LOCAL_PREF` passe avant tout ce que tu peux envoyer, puisqu'il est
calculé avant le départage. Les leviers sont donc des suggestions. Le
prepending consiste à répéter ton propre numéro dans l'`AS_PATH` annoncé à B : la route
par B paraît plus longue, et les réseaux qui départagent sur ce critère choisissent A. Le
`MED` sert quand tu es relié deux fois au même voisin : il lui indique par quel lien
entrer, et il n'est comparé qu'entre routes de ce voisin. Le préfixe plus spécifique est
le levier le plus fort, puisque le plus long préfixe s'impose dans toutes les tables :
annoncer deux /25 par A et le /24 par B attire tout par A, à condition que les autres
réseaux acceptent des préfixes aussi longs. Il a un coût, car il grossit la table de
tous les routeurs d'Internet.

Les communautés, enfin, sont des étiquettes de 32 bits attachées à une route. Certaines
sont normalisées, comme `NO_EXPORT`, qui interdit de réannoncer hors de l'AS voisin.
D'autres sont définies par chaque opérateur pour que ses clients règlent eux-mêmes leur
`LOCAL_PREF` chez lui, ce que décrit la RFC 1998 ; c'est le levier le plus fiable sur le
trafic entrant quand l'opérateur le propose.

## Relances probables

- **Pourquoi le `MED` de deux opérateurs différents ne se compare-t-il pas ?** La RFC le
  limite aux routes du même AS voisin, parce que chaque AS fixe ses `MED` selon sa propre
  échelle ; les comparer n'aurait pas de sens.
- **Que se passe-t-il si je n'applique aucune politique sur une session eBGP ?** Selon la
  RFC 8212, une implémentation conforme n'accepte et n'annonce rien sans politique
  explicite ; FRR applique cette règle par défaut, avec `bgp ebgp-requires-policy`.
- **Annoncer un préfixe plus spécifique est-il sans risque ?** C'est exactement la
  technique d'un détournement de route, voir [[rte-bgp-incident]].
- **Comment obtenir plusieurs routes actives à la fois ?** En traitant comme égales les
  routes identiques jusqu'au coût interne, ce qui donne de l'ECMP ; voir [[rte-ecmp]].

## Ce qui distingue une réponse senior

Un senior dit franchement que le trafic entrant ne se pilote jamais au pourcentage près :
le prepending n'agit que sur les réseaux qui n'ont pas déjà décidé sur leur
`LOCAL_PREF`, donc répéter son numéro davantage n'y change rien. Il mesure l'effet de chaque changement depuis
l'extérieur au lieu de le supposer. Il préfère les communautés documentées de
l'opérateur, et garde le désagrégement en dernier recours, en l'accompagnant d'objets RPKI
couvrant les préfixes plus spécifiques, sans quoi ils seraient jugés invalides.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4271.html#section-9.1.1 — RFC 4271, section 9.1.1 : le degré de préférence vient de `LOCAL_PREF` en iBGP et de la politique locale en eBGP.
- #link https://www.rfc-editor.org/rfc/rfc4271.html#section-9.1.2.2 — RFC 4271, section 9.1.2.2 « Breaking Ties » : l'ordre AS_PATH, ORIGIN, MED entre routes du même AS voisin, eBGP avant iBGP, coût interne, identifiant BGP, adresse du voisin.
- #link https://www.rfc-editor.org/rfc/rfc1997.html — RFC 1997 : l'attribut communautés et les communautés normalisées NO_EXPORT, NO_ADVERTISE, NO_EXPORT_SUBCONFED.
- #link https://www.rfc-editor.org/rfc/rfc1998.html — RFC 1998 : des communautés définies par l'opérateur permettent au client de régler son `LOCAL_PREF` chez lui.
- #link https://www.rfc-editor.org/rfc/rfc8212.html — RFC 8212 : sans politique d'import ou d'export explicite, une session eBGP n'accepte ni n'annonce de routes.
- #link https://docs.frrouting.org/en/latest/bgp.html#route-selection — FRR, « Route Selection » : les critères de FRR, dont le poids local avant la préférence locale, la commande `set as-path prepend` et `bgp ebgp-requires-policy`, active par défaut.
- #link https://www.rfc-editor.org/rfc/rfc6811.html#section-2 — RFC 6811, section 2 : une route couverte par un ROA mais dont la longueur dépasse la longueur maximale ou dont l'origine diffère est invalide.
