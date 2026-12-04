---
id: tcp-quic
titre: "Qu'apporte QUIC par rapport à TCP et TLS ?"
niveau: 4
tags: [quic, http3, udp, tls]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que QUIC change concrètement : un aller-retour de moins à
l'ouverture, des flux indépendants, la survie à un changement d'adresse, et ce que cela coûte
à l'exploitation. Il attend aussi l'impact sur les pare-feux et les répartiteurs. Résumer QUIC
à « HTTP en UDP, donc plus rapide » est la réponse qui l'inquiète.

## Réponse en 30 secondes

QUIC est un transport fiable et chiffré construit sur UDP, normalisé par la RFC 9000, et HTTP/3
est HTTP au-dessus de QUIC. Il fusionne la poignée de main de transport et celle de TLS 1.3 :
une connexion neuve envoie ses données après un aller-retour, contre deux pour TCP plus TLS 1.3.
Ses flux sont indépendants : un paquet perdu ne bloque que les siens, alors qu'en HTTP/2
sur TCP il bloque toutes les requêtes. Une
connexion est identifiée par un identifiant de connexion et non par les adresses, ce qui lui
permet de survivre au passage du Wi-Fi au réseau mobile. En contrepartie, il faut ouvrir UDP 443, et les
équipements ne lisent plus l'état de la connexion.

## Comprendre

Prends un navigateur qui ouvre une page en HTTPS sur un serveur à 100 ms. Avec TCP et TLS 1.3,
il lui faut un aller-retour pour la poignée de main TCP, puis un second pour la négociation TLS,
avant que la requête HTTP parte : 200 ms avant le premier octet utile. Avec QUIC, le premier
paquet du client porte déjà le ClientHello de TLS, et la requête part après un seul aller-retour.

```diagram
type: sequence
caption: TCP puis TLS 1.3 coûtent deux allers-retours avant la requête ; QUIC fusionne transport et chiffrement et n'en coûte qu'un.
actors: [client, serveur]
steps:
  - == TCP puis TLS 1.3 ==
  - client -> serveur: SYN
  - serveur --> client: SYN-ACK
  - client -> serveur: ACK et ClientHello
  - serveur --> client: ServerHello … Finished
  - client => serveur: Finished et requête, après 2 RTT
  - == QUIC et HTTP/3 ==
  - client -> serveur: Initial, ClientHello
  - serveur --> client: Initial et Handshake, ServerHello …
  - client => serveur: Finished et requête, après 1 RTT
```

La RFC 9000 décrit une poignée de main combinée : QUIC transporte les messages de TLS 1.3 dans
ses propres trames et protège le plus tôt possible le reste de l'échange. Le gain est d'un
aller-retour sur une connexion neuve, et la reprise d'une session connue permet même d'envoyer
des données dès le premier paquet, en 0-RTT, au prix d'un risque de rejeu que l'application
doit accepter.

Le second apport est l'absence de blocage en tête de ligne entre flux. HTTP/2 multiplexe déjà
plusieurs requêtes sur une connexion, mais TCP ne connaît qu'un flux d'octets : quand un
segment se perd, tous les octets suivants attendent sa retransmission, quelle que soit la
requête à laquelle ils appartiennent. La RFC 9114 le dit dans sa présentation de HTTP/2 : un
paquet perdu ou réordonné bloque toutes les transactions actives. QUIC connaît les flux, donc
une perte ne bloque que les flux dont le paquet transportait des données.

Troisième apport, la migration de connexion. Une connexion TCP est liée à son quadruplet
d'adresses et de ports : si le téléphone change de réseau, elle meurt. QUIC identifie la
connexion par un identifiant choisi par chaque extrémité, et la RFC 9000 décrit comment une
connexion valide un nouveau chemin et continue sur une nouvelle adresse.

L'exploitation change aussi. QUIC passe par UDP, en général sur le port 443, qu'un pare-feu
peut filtrer. Le client découvre HTTP/3 par l'en-tête `Alt-Svc` reçu sur une
première connexion TCP, donc un réseau qui bloque UDP 443 laisse simplement le client en HTTP/2
sur TCP. Les numéros de paquet sont masqués et les acquittements chiffrés : un pare-feu à états ou
une sonde ne peut plus mesurer le RTT ni voir les retransmissions comme il le fait en TCP. Un
répartiteur de charge doit router selon l'identifiant de connexion et non selon le quadruplet,
sous peine de casser la migration.

## Idée reçue

« QUIC est plus rapide parce qu'UDP est plus rapide. » UDP n'apporte que l'enveloppe ; QUIC
refait au-dessus la fiabilité, l'ordre par flux et le contrôle de congestion, décrit par la RFC
9002 sur le modèle de ceux de TCP. Le gain vient des allers-retours économisés et de
l'indépendance des flux, il est donc surtout visible sur les liens lointains ou qui perdent
des paquets.

## Relances probables

**Comment un client sait-il qu'un serveur parle HTTP/3 ?** Le serveur l'annonce dans une
réponse HTTP par l'en-tête `Alt-Svc`, avec le jeton `h3` et un port UDP. Le client tente alors
QUIC pour les requêtes suivantes, tout en gardant TCP en secours.

**Quel risque pose le 0-RTT ?** Les données envoyées en 0-RTT peuvent être rejouées par un
attaquant qui les a capturées. On ne l'autorise donc que pour des requêtes sans effet de bord,
comme un GET idempotent.

**Que deviennent les timeouts d'inactivité des NAT avec QUIC ?** Ils s'appliquent encore, puisque QUIC
passe par UDP. QUIC a son propre délai d'inactivité, négocié à l'ouverture, et peut envoyer
des trames PING pour garder le chemin ouvert, sur le même principe que [[tcp-keepalive]].

## Ce qui distingue une réponse senior

Un senior chiffre le gain, un aller-retour par connexion neuve, et sait qu'il compte surtout pour
les clients mobiles et lointains. Il cite le coût d'exploitation : UDP 443 à ouvrir, visibilité
perdue pour les sondes, répartiteurs à adapter à l'identifiant de connexion. Il
sait enfin que HTTP/3 se négocie à côté de HTTP/2 et ne le remplace pas d'un coup.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-7 — RFC 9000, section 7 « Cryptographic and Transport Handshake » : poignée de main combinée, avec TLS transporté dans des trames CRYPTO.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-7.1 — RFC 9000, section 7.1 « Example Handshake Flows » : la requête part après un aller-retour, ou dès le premier paquet en 0-RTT.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-13 — RFC 9000, section 13 « Packetization and Reliability » : un paquet perdu ne bloque que les flux dont il transportait des données.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-9 — RFC 9000, section 9 « Connection Migration » : l'identifiant de connexion permet de survivre à un changement d'adresse.
- #link https://www.rfc-editor.org/rfc/rfc9114.html#section-1.1 — RFC 9114, section 1.1 « Prior Versions of HTTP » : en HTTP/2 sur TCP, un paquet perdu bloque toutes les transactions actives.
- #link https://www.rfc-editor.org/rfc/rfc9114.html#section-3.1.1 — RFC 9114, section 3.1.1 « HTTP Alternative Services » : la découverte de HTTP/3 par `Alt-Svc` et le jeton `h3`.
- #link https://www.rfc-editor.org/rfc/rfc8446.html#section-2 — RFC 8446, section 2 « Protocol Overview » : la poignée de main complète de TLS 1.3 en un aller-retour.
- #link https://www.rfc-editor.org/rfc/rfc9002.html — RFC 9002, « QUIC Loss Detection and Congestion Control » : détection de perte et contrôle de congestion propres à QUIC.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-5.2.3 — RFC 9000, section 5.2.3 « Considerations for Simple Load Balancers » : un répartiteur qui ne regarde que les adresses et ports envoie les paquets au mauvais serveur après un changement d'adresse ; l'identifiant de connexion permet de les rediriger.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-10.1 — RFC 9000, section 10.1 « Idle Timeout » : délai d'inactivité négocié et paquets envoyés pour garder la connexion active.
- #link https://www.rfc-editor.org/rfc/rfc9001.html#section-5.4 — RFC 9001, section 5.4 « Header Protection » : le numéro de paquet est masqué, la charge utile, acquittements compris, est chiffrée.
- #link https://www.rfc-editor.org/rfc/rfc8446.html#section-8 — RFC 8446, section 8 « 0-RTT and Anti-Replay » : les données 0-RTT ne sont pas protégées contre le rejeu.
