---
id: lb-rate-limit
titre: "Comment limites-tu le débit des requêtes et protèges-tu les serveurs d'une surcharge, au bord du réseau ?"
niveau: 4
tags: [limitation, nginx, haproxy, surcharge]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut voir deux protections distinctes : limiter ce qu'un client a le droit
d'envoyer, et limiter ce que les serveurs acceptent de traiter en même temps. Il attend un
algorithme nommé, le bon code de réponse et la place de la file d'attente. Une réponse
qui ne parle que d'un compteur par adresse IP oublie la surcharge venue de clients
légitimes.

## Réponse en 30 secondes

La limitation de débit compte les requêtes par clé, souvent l'adresse ou le jeton du
client, avec un seau à jetons ou un seau percé : un débit moyen autorisé, plus une rafale
tolérée. Au-delà, on retarde ou on refuse, et un refus se signale par un 429 Too Many
Requests, avec un en-tête `Retry-After`. La protection contre la surcharge est différente :
on borne le nombre de requêtes simultanées par serveur, on met le surplus en file avec un
délai maximal, et on rejette rapidement ce qui ne sera pas servi à temps, c'est le
délestage. Mieux vaut refuser vite une partie des requêtes que les servir toutes trop
tard.

## Comprendre

Prends nginx avec `limit_req_zone $binary_remote_addr zone=one:10m rate=1r/s` et
`limit_req zone=one burst=5`. nginx applique un seau percé, ou leaky bucket : chaque
adresse a un seau qui se vide au rythme d'une requête par seconde, et chaque requête y
ajoute une goutte. Un client qui envoie dix requêtes d'un coup voit la première servie,
les cinq suivantes mises en attente et servies au rythme d'une par seconde, et les quatre
dernières refusées, parce que le seau de capacité cinq déborde. Avec `nodelay`, les
requêtes admises dans la rafale sont servies tout de suite au lieu d'être retardées.

```diagram
type: blocks
caption: La limitation par client filtre ce qu'un client a le droit d'envoyer ; la file par serveur protège ce que les serveurs peuvent traiter.
nodes:
  - {id: c, label: clients, sub: "requêtes HTTP", at: [1, 1], style: ext}
  - {id: rl, label: "limite par clé", sub: "1 r/s, rafale de 5", at: [2, 1], style: accent}
  - {id: q, label: "file du répartiteur", sub: "maxconn, timeout queue", at: [3, 1]}
  - {id: s, label: serveurs, sub: "N requêtes à la fois", at: [4, 1]}
  - {id: r429, label: "refus 429", sub: "Retry-After", at: [2, 2], style: muted}
  - {id: r503, label: "refus 503", sub: "trop attendu en file", at: [3, 2], style: muted}
edges:
  - c -> rl
  - rl -> q: "dans le débit"
  - q => s: "place libre"
  - rl -> r429: "seau plein"
  - q -> r503: "délai dépassé"
```

Le code de refus compte plus qu'il n'y paraît. Par défaut, nginx refuse par un 503,
`limit_req_status 503`, que le client et la supervision confondent avec une panne. Le 429,
défini par la RFC 6585, dit précisément « tu envoies trop de requêtes », et l'en-tête
`Retry-After` dit au client quand revenir. Un client bien écrit ralentit alors, au lieu de
réessayer aussitôt et d'aggraver la situation. Régler `limit_req_status 429` est donc le
premier geste.

La limitation par client ne protège pas d'une foule de clients honnêtes, un pic de
trafic ou un serveur ralenti. Pour cela, HAProxy borne le nombre de requêtes simultanées
envoyées à chaque serveur avec l'option `maxconn` du serveur. Au-delà, les requêtes
attendent dans une file. Si une requête y reste plus longtemps que `timeout queue`, HAProxy
considère qu'elle ne sera presque jamais servie et répond 503. Ce mécanisme garde les
serveurs dans leur zone de rendement : un serveur qui traite vingt requêtes à la fois les
finit toutes, alors qu'à deux cents il peut s'effondrer et n'en finir aucune.

Ces mécanismes se règlent à partir de mesures. Le débit autorisé par client vient de
l'usage normal observé, avec une rafale qui couvre le chargement d'une page. Le `maxconn`
d'un serveur vient d'un test de charge qui montre où son temps de réponse décroche. Le
délai de file reste court, quelques secondes, parce qu'au-delà l'utilisateur est déjà
parti et la réponse ne sert plus à personne. Une limite par adresse IP pénalise aussi
tous les clients derrière un même NAT ; une clé fondée sur le jeton d'authentification est
plus juste quand elle existe.

## Idée reçue

« Il suffit d'une limite par adresse IP pour se protéger d'une surcharge. » Elle arrête un
client trop bavard, pas mille clients normaux arrivés ensemble ni un serveur qui ralentit.
La protection de capacité se fait côté serveur, par une concurrence bornée et un délestage
rapide, et elle doit exister même quand chaque client respecte sa limite.

## Relances probables

- **Seau à jetons ou seau percé : quelle différence en pratique ?** Le seau à jetons
  accumule des jetons pendant le calme et autorise une rafale immédiate ; le seau percé
  lisse la sortie à débit constant.
- **Où placer la limite : au bord ou dans l'application ?** Au bord pour les limites
  grossières par adresse, qui coûtent peu ; dans l'application ou une passerelle d'API pour
  les quotas par utilisateur ou par client payant, qui demandent de connaître l'identité.
- **Plusieurs répartiteurs : comment partager les compteurs ?** Chacun compte de son côté,
  donc la limite effective est multipliée par leur nombre, sauf à synchroniser les
  compteurs, ce que nginx propose dans son offre commerciale avec le paramètre `sync` de
  `limit_req_zone`, ou à
  hacher les clients vers un même répartiteur comme dans [[lb-algorithmes]].

## Ce qui distingue une réponse senior

Un senior sépare clairement les deux problèmes, l'abus et la capacité, et les règle avec
des mesures. Il refuse en 429 avec `Retry-After` et surveille le taux de refus comme un
indicateur à part entière, distinct des erreurs. Il met une concurrence bornée et une file
courte devant chaque serveur, et il sait qu'un délestage qui rejette vite vaut mieux qu'un
service qui accepte tout et s'effondre. Il pense aussi aux clients : des réessais avec
attente croissante et aléatoire évitent qu'un refus général ne revienne en vague
synchronisée.

## Sources

- #link https://nginx.org/en/docs/http/ngx_http_limit_req_module.html#limit_req — nginx, `limit_req` : méthode du seau percé, `burst` vaut zéro par défaut, requêtes excédentaires retardées puis refusées, paramètre `nodelay`.
- #link https://nginx.org/en/docs/http/ngx_http_limit_req_module.html#limit_req_status — nginx, `limit_req_status` : code de refus, 503 par défaut.
- #link https://nginx.org/en/docs/http/ngx_http_limit_req_module.html#limit_req_zone — nginx, `limit_req_zone` : clé, taille de zone, débit, et paramètre `sync` réservé à l'offre commerciale.
- #link https://www.rfc-editor.org/rfc/rfc6585.html#section-4 — RFC 6585, section 4 : le code 429 Too Many Requests et l'en-tête `Retry-After` facultatif.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-maxconn — HAProxy 2.8, option de serveur `maxconn` : au-delà, les requêtes attendent dans une file.
- #link https://docs.haproxy.org/2.8/configuration.html#4.2-timeout%20queue — HAProxy 2.8, `timeout queue` : une requête restée trop longtemps en file est abandonnée avec un 503.
