---
id: tls-terminaison
titre: "Où termines-tu TLS : au répartiteur, au service, ou aux deux ?"
niveau: 3
tags: [tls, repartiteur, haproxy, nginx]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut un arbitrage, pas une préférence : ce que le répartiteur peut faire selon qu'il
déchiffre ou non, ce que perd le service, et comment l'adresse du client survit au passage.
La réponse qui inquiète choisit le ré-chiffrement « pour la sécurité » sans savoir que nginx
ne vérifie pas le certificat de l'amont par défaut.

## Réponse en 30 secondes

Trois modes existent. En terminaison, le répartiteur déchiffre, lit le HTTP, route par chemin
ou par `Host`, et parle en clair au service ; il transmet l'adresse du client dans
`X-Forwarded-For` et le schéma d'origine dans `X-Forwarded-Proto`. En ré-chiffrement, il
déchiffre puis ouvre une nouvelle session TLS vers le service, ce qui protège le réseau
interne à condition de vérifier le certificat de l'amont. En passthrough, il ne déchiffre
rien, aiguille la connexion d'après le SNI et laisse le service terminer TLS ; il ne voit
alors aucun en-tête, et l'adresse du client passe par le PROXY protocol.

## Comprendre

Prends un cas typique : une API publique derrière HAProxy, trois instances applicatives
dans un réseau privé. Le client ouvre une connexion TLS vers l'adresse publique. La question
est de savoir où se trouve la clé privée du certificat public, et donc qui peut lire la
requête. Le schéma montre les trois réponses possibles.

```diagram
type: blocks
caption: Le répartiteur ne lit le HTTP que s'il termine TLS ; en passthrough, il ne voit que le SNI et la clé privée reste sur le service.
nodes:
  - {id: cli, label: client, sub: "TLS vers 203.0.113.10", at: [1, 2], style: ext}
  - {id: t, label: terminaison, sub: "déchiffre, route par Host", at: [2, 1], style: accent}
  - {id: r, label: ré-chiffrement, sub: "déchiffre, puis TLS amont", at: [2, 2]}
  - {id: p, label: passthrough, sub: "lit le SNI, ne déchiffre pas", at: [2, 3]}
  - {id: s1, label: service, sub: "HTTP en clair", at: [3, 1]}
  - {id: s2, label: service, sub: "TLS, cert interne", at: [3, 2]}
  - {id: s3, label: service, sub: "TLS, cert public", at: [3, 3]}
edges:
  - cli -> t
  - cli -> r
  - cli -> p
  - t -> s1: HTTP + X-Forwarded-For
  - r -> s2: HTTPS, vérifié ?
  - p -> s3: octets TLS + PROXY
```

La terminaison au répartiteur est le cas le plus courant, parce qu'elle donne au répartiteur
tout ce qu'un proxy HTTP sait faire. Il route selon le chemin ou le nom, ajoute des en-têtes,
applique des limites de débit, met en cache, et ne garde les certificats qu'à un seul
endroit. Le prix est double. Le trafic interne passe en clair, ce qui suppose un réseau de
confiance. Et le service ne voit plus le vrai client : la connexion TCP vient du
répartiteur. HAProxy ajoute donc, avec `option forwardfor`, un en-tête `X-Forwarded-For` qui
porte l'adresse du client ; la RFC 7239 a normalisé le même besoin sous le nom `Forwarded`.
Le service ne doit croire cet en-tête que s'il vient d'un répartiteur connu, sinon n'importe
quel client peut s'inventer une adresse.

Le ré-chiffrement ajoute une seconde session TLS entre le répartiteur et le service. Il
répond aux exigences de chiffrement de bout en bout et aux réseaux partagés, au prix d'une
deuxième poignée de main et d'une PKI interne. Son piège est la vérification. HAProxy
vérifie le certificat des serveurs par défaut, réglage global `ssl-server-verify required`,
mais nginx ne le fait pas : `proxy_ssl_verify` vaut `off` par défaut, tout comme
`proxy_ssl_server_name`, qui envoie le SNI à l'amont. Un ré-chiffrement non vérifié chiffre,
mais n'authentifie personne.

Le passthrough laisse le TLS intact jusqu'au service. Le répartiteur travaille en couche 4 :
il lit le SNI dans le `ClientHello`, qui est en clair, et choisit le serveur. nginx le fait
avec le module `ssl_preread` et la variable `$ssl_preread_server_name`. Le service garde seul
la clé privée, ce qui convient aux exigences strictes ou au mTLS de bout en bout. En contrepartie,
le répartiteur ne voit ni chemin ni en-tête, et ne peut rien ajouter à la requête. L'adresse
du client se transmet alors par le PROXY protocol, une courte entête ajoutée au début de la
connexion TCP, que le service doit être configuré pour attendre.

Le domaine Kubernetes reprend ces trois modes pour les contrôleurs Ingress et Gateway dans
[[net-tls-terminaison]].

## Idée reçue

« En ré-chiffrement, le trafic interne est authentifié. » Seulement si le proxy vérifie le
certificat de l'amont et le nom qu'il porte. Avec nginx et sa configuration par défaut, le
répartiteur accepte n'importe quel certificat, y compris celui d'un service usurpé. Il faut
activer `proxy_ssl_verify`, fournir `proxy_ssl_trusted_certificate` et envoyer le bon nom.

## Relances probables

- **Le service a besoin de savoir si la requête d'origine était en HTTPS : comment ?** Par
  `X-Forwarded-Proto: https` ou le paramètre `proto` de `Forwarded`, posé par le
  répartiteur ; sans cela, une application génère des redirections vers `http://`.
- **Peut-on faire du mTLS client avec un répartiteur qui termine ?** Oui, le répartiteur
  vérifie le certificat client et transmet son identité dans un en-tête, mais le service
  doit faire confiance au répartiteur ; voir [[tls-mtls]].
- **HTTP/2 côté client implique-t-il HTTP/2 vers le service ?** Non, en terminaison ce sont
  deux connexions distinctes, voir [[tls-http-versions]].

## Sources

- #link https://docs.haproxy.org/2.8/configuration.html#4.2-option%20forwardfor — HAProxy 2.8, « option forwardfor » : insertion de X-Forwarded-For avec l'adresse du client, puisque les serveurs voient l'adresse du répartiteur.
- #link https://docs.haproxy.org/2.8/configuration.html#3.1-ssl-server-verify — HAProxy 2.8, « ssl-server-verify » : vérification des certificats des serveurs, « required » par défaut.
- #link https://docs.haproxy.org/2.8/configuration.html#5.2-verify — HAProxy 2.8, paramètre de serveur « verify » : contrôle de la chaîne et du nom du certificat de l'amont.
- #link https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_ssl_verify — nginx, ngx_http_proxy_module : `proxy_ssl_verify` vaut `off` par défaut.
- #link https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_ssl_server_name — nginx : `proxy_ssl_server_name`, l'envoi du SNI à l'amont, vaut `off` par défaut.
- #link https://nginx.org/en/docs/stream/ngx_stream_ssl_preread_module.html — nginx, ngx_stream_ssl_preread_module : lecture du SNI sans déchiffrer, pour aiguiller une connexion TLS.
- #link https://www.rfc-editor.org/rfc/rfc7239.html#section-4 — RFC 7239, section 4 « Forwarded HTTP Header Field » : les paramètres for, by, host et proto.
- #link https://www.haproxy.org/download/2.8/doc/proxy-protocol.txt — Spécification du PROXY protocol, versions 1 et 2 : transmettre l'adresse du client en tête de connexion TCP.
