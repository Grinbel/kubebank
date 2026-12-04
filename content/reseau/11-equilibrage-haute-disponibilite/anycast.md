---
id: lb-anycast
titre: "Qu'est-ce que l'anycast, et pourquoi convient-il mieux à DNS qu'à une longue connexion TCP ?"
niveau: 3
tags: [anycast, bgp, routage, haute-disponibilite]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut savoir si tu comprends que l'anycast confie le choix du serveur au routage,
et ce que cela implique : « le plus proche » au sens de BGP, pas des kilomètres, et une
décision qui peut changer au milieu d'une connexion. Une réponse qui présente l'anycast
comme un répartiteur géographique précis inquiète.

## Réponse en 30 secondes

En anycast, plusieurs sites annoncent le même préfixe IP sur Internet, en BGP, et chaque
routeur envoie les paquets vers l'annonce qu'il préfère, en général le site le plus
proche au sens du routage. Une même adresse sert donc des clients du monde entier depuis
des sites différents, et si un site retire son annonce, le trafic part vers les autres
sans changer d'adresse. La limite vient de là : si le routage change pendant une
connexion TCP, les paquets suivants arrivent sur un autre site, qui ne connaît pas la
connexion. L'anycast convient très bien aux échanges courts comme DNS sur UDP, et demande
plus de précautions pour les longues connexions.

## Comprendre

Prends l'adresse de documentation 192.0.2.53, celle d'un service DNS, annoncée depuis
Paris et depuis Francfort. Le préfixe qui la contient est publié par les deux sites dans
BGP, le protocole par lequel les réseaux d'Internet échangent leurs routes. Un routeur
d'opérateur reçoit les deux annonces et en choisit une selon ses règles : chemin le plus
court en nombre de réseaux traversés, préférences commerciales, points d'échange. Un client
de Lyon peut ainsi être servi par Francfort si son opérateur y a un meilleur lien. Chaque
site a ses propres serveurs ; ils ne partagent que l'adresse.

```diagram
type: blocks
caption: Deux sites annoncent le même préfixe ; chaque client va vers l'annonce que préfère le routage de son opérateur, et le retrait d'une annonce renvoie ses clients vers l'autre site.
nodes:
  - {id: c1, label: "client A", sub: "opérateur 1", at: [1, 1], style: ext}
  - {id: c2, label: "client B", sub: "opérateur 2", at: [1, 2], style: ext}
  - {id: p, label: "site Paris", sub: "annonce 192.0.2.0/24", at: [2, 1], style: accent}
  - {id: f, label: "site Francfort", sub: "annonce 192.0.2.0/24", at: [2, 2]}
edges:
  - c1 -> p: "route préférée, opérateur 1"
  - c2 -> f: "route préférée, opérateur 2"
  - p -- f: "même adresse 192.0.2.53"
```

L'anycast résout deux problèmes en un. Il rapproche le service des clients sans DNS
géographique, puisque le routage fait le tri. Il donne aussi une haute disponibilité au
niveau du site : la RFC 4786, qui décrit les bonnes pratiques de l'anycast, recommande de
lier l'annonce de la route à la santé du service, pour que le nœud retire son annonce quand
le service tombe. Le trafic converge alors vers les autres sites, le temps que BGP propage le
retrait. Ce couplage est l'équivalent, à
l'échelle d'Internet, de la sonde de santé d'un répartiteur.

La limite tient en une phrase de la même RFC : la sélection d'un nœud par le routage doit
rester stable nettement plus longtemps que la durée d'une transaction. Une requête DNS sur
UDP tient en un paquet aller et un paquet retour, donc un changement de route n'affecte
que les requêtes suivantes. Une connexion TCP longue, un téléchargement ou un flux vidéo,
peut voir ses paquets changer de site au milieu, parce qu'un lien est tombé ou qu'un
opérateur a modifié ses préférences ; le nouveau site répond par une réinitialisation et la
connexion est perdue. La RFC signale aussi le cas de chemins à coût égal à l'intérieur d'un
réseau, qui peuvent envoyer les paquets d'une même transaction vers deux nœuds si le
hachage ne se fait pas par flux, voir [[lb-ecmp-maglev]].

Les grands fournisseurs combinent les deux mondes. Google Cloud présente ses répartiteurs
globaux, des mandataires répartis dans plus de 80 sites, derrière une seule adresse
anycast. La connexion du client se termine sur le mandataire, près de lui, puis le
fournisseur achemine la requête vers le serveur sur son propre réseau dans l'offre
Premium. La connexion longue vit alors entre le client et un site proche, et non à
travers tout Internet.

## Idée reçue

« L'anycast envoie chaque client vers le serveur géographiquement le plus proche. » Il
l'envoie vers l'annonce que préfère le routage de son opérateur, ce qui suit les accords
commerciaux et la topologie des réseaux plus que la carte. Deux voisins chez deux
opérateurs différents peuvent arriver sur deux continents différents.

## Relances probables

- **Comment vérifier depuis où tu es servi ?** Beaucoup de services DNS anycast répondent
  à une requête d'identification du serveur, comme `dig CH TXT id.server @adresse`, qui
  renvoie le nom du nœud qui a répondu.
- **Que se passe-t-il si un nœud est malade mais garde son annonce ?** Il attire toujours
  le trafic de sa zone et le perd, d'où le couplage de l'annonce avec la santé du service.
- **L'anycast remplace-t-il la répartition par DNS ?** Non, ils se complètent ; la
  répartition par DNS choisit selon la santé et la latence mesurées, avec ses propres
  limites, voir [[lb-gslb]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4786.html#section-4.1 — RFC 4786, Operation of Anycast Services, section 4.1 : la sélection du nœud par le routage doit rester stable bien plus longtemps que la transaction ; DNS sur UDP en un paquet contre transferts longs.
- #link https://www.rfc-editor.org/rfc/rfc4786.html#section-4.4.1 — RFC 4786, section 4.4.1 : coupler l'annonce de la route à la disponibilité et à la santé du service sur le nœud.
- #link https://www.rfc-editor.org/rfc/rfc4786.html#section-4.4.3 — RFC 4786, section 4.4.3 : chemins à coût égal et risque d'envoyer une même transaction TCP vers deux nœuds.
- #link https://www.rfc-editor.org/rfc/rfc4271.html#section-9.1.2.2 — RFC 4271, BGP-4, section 9.1.2.2 : départage entre routes, dont la longueur du chemin d'AS, après la préférence locale fixée par l'opérateur.
- #link https://docs.cloud.google.com/load-balancing/docs/load-balancing-overview#key-features — Google Cloud Load Balancing : mandataires globaux dans plus de 80 sites derrière une seule adresse anycast, connexions terminées près des utilisateurs, réseau dorsal de Google en offre Premium.
- #link https://www.rfc-editor.org/rfc/rfc4892.html — RFC 4892 : requirements for a mechanism identifying a name server instance, dont la requête `id.server` de la classe CHAOS.
