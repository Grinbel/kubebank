---
id: dns-anycast-geodns
titre: "Comment un même nom peut-il renvoyer chaque utilisateur vers un serveur proche de lui ?"
niveau: 4
tags: [dns, anycast, geodns, bgp]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut que tu sépares deux mécanismes que l'on confond : l'anycast, où la même
adresse est annoncée depuis plusieurs sites et où le routage choisit, et les réponses DNS
géographiques, où le serveur DNS choisit l'adresse. Il attend aussi la difficulté centrale
du second : le serveur ne voit pas l'utilisateur, il voit son résolveur. La réponse qui
inquiète : « le DNS regarde l'IP du client », sans savoir de quel client il s'agit.

## Réponse en 30 secondes

Il y a deux façons. Avec l'anycast, plusieurs sites annoncent le même préfixe en BGP, et le
routage d'Internet amène chaque paquet vers le site le plus proche au sens du routage ;
plusieurs opérateurs de serveurs racine répartissent ainsi leurs serveurs dans le monde.
Avec les
réponses géographiques, le serveur qui fait autorité renvoie une adresse différente selon
la provenance de la question, comme les politiques de géolocalisation ou de latence de
Route 53. Mais la question vient du résolveur, pas de l'utilisateur. L'option EDNS Client
Subnet permet au résolveur de transmettre un préfixe tronqué de l'adresse du client, en
général un /24, au prix d'une fuite d'information et d'un cache moins efficace.

## Comprendre

Un service tourne dans deux régions, Paris et Virginie. Une utilisatrice à Lyon résout
`app.example.com`. Selon le mécanisme, ce n'est pas le même acteur qui la dirige vers
Paris : dans un cas, ce sont les routeurs d'Internet ; dans l'autre, le serveur DNS qui fait
autorité, à partir de ce qu'il sait de l'origine de la question.

```diagram
type: blocks
caption: Avec l'anycast, une seule adresse et le routage choisit le site. Avec une réponse géographique, le serveur DNS choisit l'adresse, à partir de l'adresse du résolveur ou du préfixe client qu'il transmet.
nodes:
  - {id: u, label: utilisatrice à Lyon, sub: "adresse du client", at: [1, 1], style: ext}
  - {id: r, label: "résolveur", sub: "transmet un /24 par ECS", at: [2, 1]}
  - {id: auth, label: "autoritaire géographique", sub: "choisit Paris ou Virginie", at: [3, 1], style: accent}
  - {id: any, label: "même préfixe annoncé", sub: "en BGP par plusieurs sites", at: [2, 2], style: muted}
  - {id: site, label: "site le plus proche", sub: "choisi par le routage", at: [3, 2]}
edges:
  - u -> r: question
  - r -> auth: question + préfixe client
  - u -> any: paquets vers l'adresse anycast
  - any -> site
```

L'anycast est un mécanisme de routage, pas de DNS. Chaque site annonce le même préfixe à
ses voisins BGP ; un routeur qui reçoit plusieurs chemins choisit le meilleur selon ses
critères, souvent le plus court en systèmes autonomes. Le client ne sait rien : il parle à
une adresse unique. La RFC 4786, une bonne pratique de l'IETF, en décrit l'exploitation. Le
DNS s'y prête bien parce qu'une question tient souvent en un échange UDP : si le routage
change au milieu, la question suivante part simplement vers un autre site. Pour TCP, un
changement de chemin en cours de connexion la casse, ce que la RFC 4786 traite parmi ses
contraintes. Les plus proches au sens de BGP ne sont pas toujours les plus proches en
latence.

Les réponses géographiques sont une logique du serveur qui fait autorité. Route 53 propose
une politique de géolocalisation, fondée sur l'origine supposée de la question, et une
politique de latence, qui renvoie la région AWS offrant la meilleure latence mesurée. La
difficulté est que l'autoritaire ne reçoit que la question du résolveur. Si l'utilisatrice
de Lyon utilise un résolveur public dont l'instance la plus proche est à Francfort, ou le
résolveur de son entreprise sorti par la Virginie, la réponse est taillée pour ce résolveur,
pas pour elle.

EDNS Client Subnet, ECS, décrit par la RFC 7871, corrige ce défaut. Le résolveur ajoute à
sa question une option qui porte un préfixe de l'adresse du client. La RFC recommande de
tronquer à 24 bits en IPv4 et à 56 bits en IPv6, pour ne pas transmettre l'adresse exacte.
L'autoritaire répond pour ce préfixe et indique la portée de sa réponse ; le résolveur garde
alors une entrée de cache par préfixe, ce qui multiplie les entrées et réduit l'efficacité
du cache. Route 53 utilise ECS quand le résolveur l'envoie, et l'adresse du résolveur sinon.
La RFC elle-même signale ses défauts de confidentialité, et certains résolveurs publics
choisissent de ne pas l'envoyer.

Les deux mécanismes se combinent souvent : des autoritaires en anycast, joignables vite
de partout, qui renvoient des réponses géographiques vers des services eux-mêmes
régionaux.

## Idée reçue

« Le DNS géographique connaît la position de l'utilisateur. » Le serveur qui fait autorité
ne voit que l'adresse du résolveur, sauf si celui-ci transmet un préfixe client par ECS.
Un utilisateur derrière un résolveur public lointain, ou derrière le VPN de son entreprise,
reçoit la réponse prévue pour ce résolveur, ce qui explique bien des « pourquoi suis-je
envoyé aux États-Unis ».

## Relances probables

- **Pourquoi l'anycast convient-il mieux à UDP qu'à TCP ?** Un échange UDP isolé survit à un
  changement de route, une connexion TCP non, puisque le nouveau site ne connaît pas son
  état. Voir [[tcp-vs-udp]].
- **ECS pose-t-il un problème de vie privée ?** Oui : il transmet une partie de l'adresse du
  client à des serveurs qui n'en ont pas besoin, d'où la troncature recommandée.
- **Comment BGP choisit-il un chemin ?** Voir [[rte-bgp-attributs]].

## Ce qui distingue une réponse senior

Un senior choisit selon le besoin. Il réserve l'anycast aux services courts et sans état
lourd, comme le DNS ou l'entrée d'un CDN, et sait qu'il faut retirer l'annonce d'un site
malade, faute de quoi le routage continue d'y envoyer du trafic. Pour le DNS géographique,
il garde des TTL courts, prévoit la panne d'une région par des contrôles de santé, et sait
que la qualité du ciblage dépend des résolveurs de ses utilisateurs et de leur usage d'ECS.
Il mesure enfin depuis plusieurs points du monde, au lieu de supposer.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4786.html#section-1 — RFC 4786, section 1 : l'anycast ajoute de la redondance aux serveurs DNS, et plusieurs opérateurs de serveurs racine l'utilisent pour répartir leurs serveurs.
- #link https://www.rfc-editor.org/rfc/rfc4786.html#section-4.1 — RFC 4786, BCP 126, section 4.1 « Protocol Suitability » : le routage choisit le nœud ; un changement de chemin au milieu d'un échange avec état pose problème.
- #link https://www.rfc-editor.org/rfc/rfc7871.html#section-11.1 — RFC 7871, section 11.1 « Privacy » : les résolveurs sont encouragés à tronquer l'adresse à 24 bits en IPv4 et 56 bits en IPv6.
- #link https://www.rfc-editor.org/rfc/rfc7871.html#section-7.3 — RFC 7871, section 7.3 : le résolveur garde les réponses en cache selon la portée du préfixe indiquée par l'autoritaire.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy.html — Route 53, « Choosing a routing policy » : politiques de géolocalisation et de latence.
- #link https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy-geo.html — Route 53, géolocalisation : utilise edns-client-subnet quand le résolveur l'envoie, l'adresse du résolveur sinon.
