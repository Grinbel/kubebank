---
id: tls-http-versions
titre: "HTTP/1.1, HTTP/2, HTTP/3 : quelles différences comptent en production ?"
niveau: 2
tags: [http, http2, http3, alpn]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend trois différences concrètes, pas une liste de dates : comment chaque version
traite les requêtes parallèles, comment client et serveur choisissent la version, et sur quel
transport elle repose. Dire que HTTP/2 « est plus rapide » sans expliquer le multiplexage, ou
ignorer qu'HTTP/3 passe en UDP, inquiète.

## Réponse en 30 secondes

Les trois versions gardent la même sémantique : méthodes, en-têtes, codes. HTTP/1.1 envoie du
texte et ne traite qu'une requête à la fois par connexion, donc les clients ouvrent plusieurs
connexions en parallèle. HTTP/2 encode les messages en trames binaires, compresse les en-têtes
et multiplexe de nombreux flux sur une seule connexion TCP ; il se négocie dans la poignée de
main TLS par ALPN, avec le jeton `h2`. Mais un paquet TCP perdu bloque tous les flux. HTTP/3
passe sur QUIC, au-dessus d'UDP, qui gère la fiabilité flux par flux et intègre TLS 1.3. Il
se découvre par l'en-tête `Alt-Svc` ou par le DNS, et suppose qu'UDP 443 passe.

## Comprendre

Sur le banc du chapitre, HAProxy annonce `alpn h2,http/1.1` sur le port 443. Le même curl
obtient HTTP/2 ou HTTP/1.1 selon ce qu'il propose dans son `ClientHello`. Le serveur ne fait
qu'une chose : choisir, parmi les protocoles que le client propose, celui qu'il préfère
lui-même, et le renvoyer dans `EncryptedExtensions`. La version HTTP est donc fixée avant le premier octet de
la requête, sans aller-retour supplémentaire.

```diagram
type: blocks
caption: HTTP/1.1 sérialise les requêtes sur chaque connexion ; HTTP/2 multiplexe des flux sur une seule connexion TCP ; HTTP/3 fait de même sur QUIC, où une perte ne bloque que son propre flux.
nodes:
  - {id: h1, label: HTTP/1.1, sub: "texte, une requête à la fois", at: [1, 1]}
  - {id: tcp1, label: "plusieurs TCP + TLS", sub: "une par requête parallèle", at: [2, 1], style: muted}
  - {id: h2, label: HTTP/2, sub: "trames binaires, flux", at: [1, 2], style: accent}
  - {id: tcp2, label: "un seul TCP + TLS", sub: "ALPN h2 ; perte = tout bloque", at: [2, 2], style: muted}
  - {id: h3, label: HTTP/3, sub: "trames, flux QUIC", at: [1, 3]}
  - {id: quic, label: "QUIC sur UDP", sub: "TLS 1.3 intégré ; perte par flux", at: [2, 3], style: muted}
edges:
  - h1 -> tcp1
  - h2 -> tcp2
  - h3 -> quic
```

HTTP/1.1 est un format texte : la requête est une suite de lignes. Une connexion garde
l'ordre strict des réponses, donc une réponse lente retarde toutes les suivantes. Les
navigateurs ouvrent alors plusieurs connexions vers le même serveur, ce qui multiplie les
poignées de main et nuit au contrôle de congestion, puisque TCP ne le partage pas entre
connexions. La RFC 9114 rappelle précisément ce défaut.

HTTP/2 garde la sémantique mais change l'encodage. Chaque message est découpé en trames
binaires, `HEADERS` et `DATA`, rattachées à un flux numéroté. Des dizaines de flux se
partagent une seule connexion, et les en-têtes répétés sont compressés par HPACK. La RFC 9113
impose TLS 1.2 au minimum pour HTTP/2 sur TLS, et a déclaré obsolète l'ancien passage en
clair par l'en-tête `Upgrade: h2c`. En pratique, HTTP/2 vit dans TLS et se négocie par ALPN.

Le multiplexage d'HTTP/2 a une limite structurelle. TCP livre un flux d'octets ordonné, et
il ignore qu'il transporte plusieurs flux HTTP. Si un paquet se perd, TCP retient tout ce
qui suit jusqu'à la retransmission, et tous les flux attendent, même ceux dont les données
sont arrivées. C'est le blocage en tête de file au niveau du transport.

HTTP/3 déplace le multiplexage dans le transport. QUIC, défini par la RFC 9000, tourne sur
UDP, gère la fiabilité flux par flux et intègre TLS 1.3, ce qui fusionne les poignées de
main de transport et de chiffrement. Une perte ne retarde que son flux. Le client découvre
HTTP/3 par l'en-tête `Alt-Svc: h3=":443"` d'une première réponse obtenue sur TCP, ou par
un enregistrement DNS HTTPS. Si UDP est bloqué, la RFC demande au client de revenir à une
version sur TCP. Pour l'exploitation, cela signifie ouvrir UDP 443 dans les groupes de
sécurité et sur les répartiteurs, et accepter que certains réseaux d'entreprise le filtrent.

Le banc ne contient pas de client HTTP/3, car le curl de la distribution n'a pas été compilé
avec QUIC. La partie HTTP/3 de cette réponse repose donc sur les RFC.

## Vérifie-le toi-même

Prédis la version que curl obtiendra s'il propose `h2` puis s'il se limite à HTTP/1.1.

```bash
sudo ip netns exec ch08-cli curl -sv --cacert racine.crt --resolve www.lab.test:443:10.8.0.1 https://www.lab.test/
```

- `ip netns exec ch08-cli` : lance curl dans le netns du client.
- `-sv` : `-s` retire la barre de progression, `-v` affiche la négociation et les en-têtes.
- `--cacert racine.crt` : la racine de confiance du banc.
- `--resolve www.lab.test:443:10.8.0.1` : associe le nom à l'adresse du serveur, sans DNS.

```console
* ALPN: curl offers h2,http/1.1
[…]
* ALPN: server accepted h2
[…]
* using HTTP/2
* [HTTP/2] [1] OPENED stream for https://www.lab.test/
* [HTTP/2] [1] [:method: GET]
* [HTTP/2] [1] [:scheme: https]
* [HTTP/2] [1] [:authority: www.lab.test]
* [HTTP/2] [1] [:path: /]
[…]
< HTTP/2 200 
< content-length: 36
< content-type: text/plain
[…]
bonjour de www.lab.test en HTTP/2.0
```

La requête est le flux numéro 1. En HTTP/2, la ligne de requête devient des pseudo-en-têtes,
et `:authority` remplace `Host`. Relance en forçant HTTP/1.1.

```bash
sudo ip netns exec ch08-cli curl -sv --http1.1 --cacert racine.crt --resolve www.lab.test:443:10.8.0.1 https://www.lab.test/
```

- `--http1.1` : n'annonce que `http/1.1` dans ALPN.

```console
* ALPN: curl offers http/1.1
[…]
* ALPN: server accepted http/1.1
[…]
> GET / HTTP/1.1
> Host: www.lab.test
[…]
bonjour de www.lab.test en HTTP/1.1
```

## Idée reçue

« HTTP/2 supprime le blocage en tête de file. » Il le supprime au niveau HTTP, puisque les
réponses ne s'attendent plus les unes les autres, mais il le garde au niveau TCP : un paquet
perdu bloque tous les flux de la connexion, et plus le réseau perd de paquets, plus ce
défaut pèse. C'est ce problème qu'HTTP/3 règle en quittant TCP.

## Relances probables

- **Pourquoi un répartiteur parle-t-il HTTP/2 au client et HTTP/1.1 aux serveurs ?** Les
  deux côtés sont des connexions distinctes, chacune négociée séparément ; la version vers
  l'amont est un choix de configuration, souvent laissé en HTTP/1.1. La terminaison est
  traitée dans [[tls-terminaison]].
- **Comment le serveur sait-il qu'il doit parler HTTP/2 ?** Par ALPN, dans la poignée de
  main TLS, détaillée dans [[tls-poignee-main-13]].
- **Que faut-il ouvrir pour HTTP/3 ?** UDP sur le port annoncé, en général 443, en plus de
  TCP 443 qui reste nécessaire pour la première connexion et le repli.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9113.html#section-5 — RFC 9113, HTTP/2, section 5 « Streams and Multiplexing » : flux indépendants multiplexés sur une connexion.
- #link https://www.rfc-editor.org/rfc/rfc9113.html#section-3.1 — RFC 9113, section 3.1 « HTTP/2 Version Identification » : le jeton h2 sur TLS, et l'usage de h2c dans Upgrade déclaré obsolète.
- #link https://www.rfc-editor.org/rfc/rfc9113.html#section-9.2 — RFC 9113, section 9.2 « Use of TLS Features » : TLS 1.2 ou plus obligatoire pour HTTP/2 sur TLS.
- #link https://www.rfc-editor.org/rfc/rfc9114.html#section-1.1 — RFC 9114, HTTP/3, section 1.1 « Prior Versions of HTTP » : connexions multiples d'HTTP/1.1 et blocage de tous les flux HTTP/2 sur une perte TCP.
- #link https://www.rfc-editor.org/rfc/rfc9114.html#section-3.1 — RFC 9114, section 3.1 « Discovering an HTTP/3 Endpoint » : Alt-Svc avec h3, et repli sur TCP si UDP est bloqué.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-1 — RFC 9000, QUIC, section 1 « Overview » : transport sur UDP avec flux multiplexés et TLS intégré.
- #link https://www.rfc-editor.org/rfc/rfc7301.html#section-3.2 — RFC 7301, section 3.2 « Protocol Selection » : le serveur choisit un protocole dans la liste du client.
