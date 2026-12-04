---
id: tls-mtls
titre: "Qu'est-ce que le mTLS, et qui l'utilise ?"
niveau: 3
tags: [tls, mtls, certificat-client]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut savoir où se place l'authentification du client dans la poignée de main, ce
que le serveur doit configurer, et pourquoi le mTLS sert d'identité entre services. La
réponse qui inquiète confond mTLS et jeton d'API, ou croit que le client prouve son identité
en envoyant seulement son certificat.

## Réponse en 30 secondes

Le mTLS, TLS mutuel, est une poignée de main TLS où le client s'authentifie aussi. Le serveur
envoie un message `CertificateRequest` avec ses exigences ; le client répond par son
certificat, puis par `CertificateVerify`, une signature faite avec sa clé privée qui prouve
qu'il la détient. Le serveur vérifie la chaîne contre l'autorité qu'il a choisie pour ses
clients, puis extrait l'identité du certificat, par exemple le CN ou un SAN. On l'utilise
entre services, dans les maillages de services, pour l'API de Kubernetes et pour les
partenaires B2B. Sa difficulté est l'exploitation : émettre, renouveler et révoquer des
certificats pour chaque client.

## Comprendre

Sur le banc du chapitre, HAProxy écoute sur le port 9443 avec `verify required` et un
fichier `ca-file` qui contient l'intermédiaire et la racine du banc. Un client sans
certificat est refusé pendant la poignée de main, avant toute requête HTTP. Le client
`app-paiement`, dont le certificat a été émis par la même AC avec l'usage `clientAuth`, est
accepté, et HAProxy transmet son nom à l'application.

```diagram
type: sequence
caption: En mTLS, le serveur réclame un certificat dans CertificateRequest ; le client répond par son certificat et une signature qui prouve qu'il détient la clé privée.
actors: [client app-paiement, HAProxy port 9443]
steps:
  - client app-paiement -> HAProxy port 9443: ClientHello
  - HAProxy port 9443 --> client app-paiement: ServerHello, EncryptedExtensions
  - HAProxy port 9443 => client app-paiement: CertificateRequest
  - HAProxy port 9443 --> client app-paiement: Certificate, CertificateVerify, Finished
  - client app-paiement => HAProxy port 9443: Certificate (app-paiement)
  - client app-paiement => HAProxy port 9443: CertificateVerify, Finished
  - note HAProxy port 9443: vérifie la chaîne avec ca-file
  - HAProxy port 9443 --> client app-paiement: 200 client authentifié
```

La RFC 9846 place le `CertificateRequest` juste après `EncryptedExtensions`, donc chiffré.
Il contient notamment les algorithmes de signature acceptés et, en option, la liste des
autorités dont le serveur accepte les certificats, ce qui aide un client qui en possède
plusieurs à choisir. Le client répond après avoir vérifié le serveur. Son `Certificate`
seul ne prouve rien, puisqu'un certificat est public. C'est son `CertificateVerify`, une
signature sur le résumé de toute la poignée de main, qui prouve la possession de la clé.

Côté serveur, trois réglages comptent. L'autorité de confiance des clients, distincte du
magasin public : on n'accepte pas n'importe quel certificat signé par une AC publique, on
accepte ceux de sa propre AC. Le niveau d'exigence : obligatoire, ou facultatif pour
traiter les clients sans certificat autrement. Et la règle d'autorisation : une fois la
chaîne valide, qui a le droit de faire quoi, d'après le CN, un SAN ou une URI SPIFFE dans les
maillages de services.

Les usages se ressemblent : authentifier une machine plutôt qu'une personne. Dans un maillage
de services comme Istio ou Linkerd, chaque Pod reçoit un certificat de courte durée et les
mandataires des deux côtés font du mTLS sans que l'application le sache, ce que décrit
[[net-service-mesh]]. Kubernetes authentifie ainsi les kubelets et les composants auprès de
l'API server, voir [[acc-pki-certificats]].

La difficulté est la vie des certificats. Chaque client a une clé privée à protéger et un
certificat qui expire. Les déploiements qui réussissent automatisent l'émission et
choisissent des durées courtes, ce qui limite le besoin de révocation, traité dans
[[tls-revocation]].

## Vérifie-le toi-même

Prédis la réponse du serveur à un client sans certificat, puis avec.

```bash
sudo ip netns exec ch08-cli curl -sS --cacert racine.crt --resolve www.lab.test:9443:10.8.0.1 https://www.lab.test:9443/
```

- `ip netns exec ch08-cli` : lance curl dans le netns du client.
- `-sS` : `-s` retire la barre de progression, `-S` affiche quand même l'erreur.
- `--cacert racine.crt` : la racine qui sert à vérifier le serveur.
- `--resolve www.lab.test:9443:10.8.0.1` : associe le nom et le port à l'adresse du serveur.

```console
curl: (56) OpenSSL SSL_read: OpenSSL/3.0.13: error:0A00045C:SSL routines::tlsv13 alert certificate required, errno 0
```

Le serveur a envoyé l'alerte `certificate_required`, propre à TLS 1.3. Ajoute maintenant le
certificat et la clé du client, réunis dans `client.pem`.

```bash
sudo ip netns exec ch08-cli curl -sS --cacert racine.crt --cert client.pem --resolve www.lab.test:9443:10.8.0.1 https://www.lab.test:9443/
```

- `--cert client.pem` : le certificat client et sa clé privée, dans un seul fichier PEM.

```console
client authentifié : app-paiement
```

Pour voir le message qui fait la différence, demande la liste des messages à OpenSSL.

```bash
sudo ip netns exec ch08-cli openssl s_client -connect 10.8.0.1:9443 -servername www.lab.test -CAfile racine.crt -cert client.crt -key client.key -msg -quiet </dev/null 2>&1 | grep -E '^(<<<|>>>) TLS 1.3, (Handshake|ChangeCipherSpec)'
```

- `s_client -connect 10.8.0.1:9443` : session TLS de test vers le port mTLS.
- `-servername www.lab.test` : le nom envoyé en SNI.
- `-CAfile racine.crt` : la racine pour vérifier le serveur.
- `-cert client.crt` et `-key client.key` : le certificat client et sa clé privée.
- `-msg` : affiche chaque message du protocole.
- `-quiet` : n'affiche ni le certificat ni le résumé de session.
- `</dev/null` et `2>&1` : n'envoie rien, et fusionne les deux sorties pour le filtre.
- `grep -E` : garde les messages de la poignée de main, en expression étendue.

```console
>>> TLS 1.3, Handshake [length 0135], ClientHello
<<< TLS 1.3, Handshake [length 007a], ServerHello
<<< TLS 1.3, Handshake [length 000a], EncryptedExtensions
<<< TLS 1.3, Handshake [length 006c], CertificateRequest
<<< TLS 1.3, Handshake [length 0368], Certificate
<<< TLS 1.3, Handshake [length 004f], CertificateVerify
<<< TLS 1.3, Handshake [length 0034], Finished
>>> TLS 1.3, ChangeCipherSpec [length 0001]
>>> TLS 1.3, Handshake [length 01bf], Certificate
>>> TLS 1.3, Handshake [length 004f], CertificateVerify
>>> TLS 1.3, Handshake [length 0034], Finished
<<< TLS 1.3, Handshake [length 02c9], NewSessionTicket
<<< TLS 1.3, Handshake [length 02c9], NewSessionTicket
```

Par rapport à une poignée de main ordinaire, deux différences : le `CertificateRequest` du
serveur, et le couple `Certificate` plus `CertificateVerify` envoyé par le client.

## Idée reçue

« Avec le mTLS, plus besoin d'autorisation. » Le mTLS répond à la question « qui es-tu ? »,
pas à « as-tu le droit ? ». Sans règle d'autorisation, tout porteur d'un certificat signé par
l'AC accède à tout. Il faut une politique qui associe chaque identité aux opérations
permises.

## Relances probables

- **Le répartiteur termine TLS : comment le service connaît-il le client ?** Le répartiteur
  vérifie le certificat et transmet l'identité dans un en-tête, comme le CN renvoyé par le
  banc ; le service doit alors n'accepter que les connexions du répartiteur. Voir
  [[tls-terminaison]].
- **Pourquoi un `ca-file` à part plutôt que le magasin public ?** Parce qu'une AC publique
  délivre des certificats à n'importe qui ; ton serveur ne doit accepter que les clients que
  ton AC a émis.
- **Le certificat client est-il visible sur le réseau ?** Pas en TLS 1.3 : il est envoyé
  après l'établissement des clés, donc chiffré. En TLS 1.2, il passait en clair.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.4.2 — RFC 9846, section 4.4.2 « Certificate Request » : le serveur réclame un certificat client, avec les algorithmes et, en option, les autorités acceptées.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.5 — RFC 9846, section 4.5 « Authentication Messages » : Certificate, CertificateVerify et Finished, dans le même ordre pour le client et le serveur.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-6.2 — RFC 9846, section 6.2 « Error Alerts » : l'alerte certificate_required quand le client n'envoie pas de certificat.
- #link https://docs.haproxy.org/2.8/configuration.html#5.1-verify — HAProxy 2.8, paramètre de bind « verify » : none, optional ou required pour le certificat client, vérifié avec ca-file.
- #link https://docs.openssl.org/3.0/man1/openssl-s_client/ — Manuel d'openssl-s_client : `-cert` et `-key` pour présenter un certificat client.
