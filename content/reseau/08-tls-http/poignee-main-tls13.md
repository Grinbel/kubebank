---
id: tls-poignee-main-13
titre: "Comment se déroule une poignée de main TLS 1.3 ?"
niveau: 2
tags: [tls, handshake, openssl]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais nommer les messages dans l'ordre, dire lesquels passent en clair,
et expliquer pourquoi TLS 1.3 ne coûte qu'un aller-retour. La réponse qui inquiète récite
la poignée de main de TLS 1.2, avec un échange de clés séparé et un certificat en clair.

## Réponse en 30 secondes

Le client envoie un `ClientHello` qui contient les versions et les suites qu'il accepte, le
nom du serveur dans l'extension SNI, les protocoles applicatifs dans ALPN et, déjà, sa part
d'échange de clés Diffie-Hellman dans `key_share`. Le serveur répond par un `ServerHello`
avec sa propre part. À partir de là, les deux calculent le même secret, et tout le reste est
chiffré : `EncryptedExtensions`, le certificat, `CertificateVerify` qui prouve la possession
de la clé privée, et `Finished`. Le client renvoie son `Finished` et peut envoyer sa
requête. Il a fallu un seul aller-retour, contre deux en TLS 1.2.

## Comprendre

Pars de ce qu'OpenSSL affiche sur le banc du chapitre quand le client ouvre une session vers
`www.lab.test`. Les lignes `>>>` sont envoyées par le client, les lignes `<<<` reçues du
serveur. Six messages du serveur arrivent d'un bloc après le seul `ClientHello`.

```diagram
type: sequence
caption: En TLS 1.3, le client envoie sa part de clé dès le premier message ; tout ce qui suit le ServerHello est chiffré, et la requête HTTP part après un seul aller-retour.
actors: [client (ch08-cli), serveur (ch08-srv)]
steps:
  - "client (ch08-cli) => serveur (ch08-srv): ClientHello : SNI, ALPN, key_share"
  - "serveur (ch08-srv) --> client (ch08-cli): ServerHello : key_share du serveur"
  - note serveur (ch08-srv): les deux calculent le secret ; chiffré ensuite
  - serveur (ch08-srv) --> client (ch08-cli): EncryptedExtensions (ALPN h2)
  - serveur (ch08-srv) --> client (ch08-cli): Certificate, CertificateVerify
  - serveur (ch08-srv) --> client (ch08-cli): Finished
  - client (ch08-cli) -> serveur (ch08-srv): Finished, puis GET / HTTP/2
  - serveur (ch08-srv) --> client (ch08-cli): NewSessionTicket ×2
```

Le `ClientHello` part en clair, parce qu'aucune clé n'existe encore. Il annonce les versions
dans l'extension `supported_versions`, les suites de chiffrement, les groupes de courbes
acceptés et les algorithmes de signature. Il porte aussi le nom demandé dans `server_name`,
le SNI, et la liste ALPN, Application-Layer Protocol Negotiation, ici `h2` puis `http/1.1`.
Surtout, il contient déjà une part Diffie-Hellman éphémère dans `key_share` : le client parie
sur le groupe que le serveur choisira, X25519 en pratique.

Le `ServerHello` renvoie la part du serveur. Avec les deux parts, chaque côté calcule le même
secret sans jamais l'avoir transmis, c'est le principe de l'échange Diffie-Hellman. Tout ce
qui suit est donc chiffré, ce qui est la grande différence avec TLS 1.2 où le certificat
passait en clair. Le serveur envoie `EncryptedExtensions`, qui confirme notamment le
protocole ALPN choisi, puis `Certificate`, sa chaîne de certificats. `CertificateVerify` est
une signature, faite avec la clé privée du certificat, sur le résumé de tout l'échange
précédent : elle prouve que le serveur détient la clé et qu'aucun message n'a été modifié.
`Finished` est un code d'authentification sur l'ensemble de la poignée de main.

Le client vérifie la chaîne, le nom et la signature, envoie son propre `Finished`, et
envoie aussitôt ses données. Le `ChangeCipherSpec` qu'il envoie juste avant ne sert à rien
en TLS 1.3 : la RFC le garde seulement pour la compatibilité avec des équipements
intermédiaires qui attendent l'allure d'un TLS 1.2. Les deux `NewSessionTicket` qui arrivent
après permettent une reprise de session plus tard, avec une clé pré-partagée.

Si le serveur n'accepte pas le groupe deviné par le client, il répond par un
`HelloRetryRequest` qui indique le bon groupe, et la poignée de main coûte un aller-retour de
plus. Le cas inverse, envoyer des données dès le premier message sur une reprise, est le
mode 0-RTT, traité dans [[tls-pfs-suites]].

## Vérifie-le toi-même

Prédis l'ordre des messages et lesquels viennent du serveur, puis demande à OpenSSL de les
afficher.

```bash
sudo ip netns exec ch08-cli openssl s_client -connect 10.8.0.1:443 -servername www.lab.test -CAfile racine.crt -msg -quiet </dev/null 2>&1 | grep -E '^(<<<|>>>) TLS 1.3, (Handshake|ChangeCipherSpec|Alert)'
```

- `ip netns exec ch08-cli` : lance la commande dans le netns du client.
- `s_client` : le client TLS de test d'OpenSSL.
- `-connect 10.8.0.1:443` : l'adresse et le port du serveur.
- `-servername www.lab.test` : le nom placé dans l'extension SNI.
- `-CAfile racine.crt` : la racine de confiance utilisée pour vérifier la chaîne.
- `-msg` : affiche chaque message du protocole envoyé et reçu.
- `-quiet` : n'affiche ni le certificat ni le résumé de session.
- `</dev/null` : n'envoie rien, donc la session se ferme juste après la poignée de main.
- `2>&1` : fusionne la sortie d'erreur, où vont certaines lignes, avec la sortie normale.
- `grep -E` : garde les lignes de messages, en expression régulière étendue ; les lignes d'en-tête d'enregistrement sont écartées.

```console
>>> TLS 1.3, Handshake [length 0135], ClientHello
<<< TLS 1.3, Handshake [length 007a], ServerHello
<<< TLS 1.3, Handshake [length 000a], EncryptedExtensions
<<< TLS 1.3, Handshake [length 0367], Certificate
<<< TLS 1.3, Handshake [length 0050], CertificateVerify
<<< TLS 1.3, Handshake [length 0034], Finished
>>> TLS 1.3, ChangeCipherSpec [length 0001]
>>> TLS 1.3, Handshake [length 0034], Finished
<<< TLS 1.3, Handshake [length 0119], NewSessionTicket
<<< TLS 1.3, Handshake [length 0119], NewSessionTicket
<<< TLS 1.3, Alert [length 0002], warning close_notify
>>> TLS 1.3, Alert [length 0002], warning close_notify
```

Les longueurs sont en hexadécimal : le message `Certificate` fait 0x367, soit 871 octets,
parce qu'il porte deux certificats, la feuille et l'intermédiaire. `curl -v` résume le même
échange en une ligne : `SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519 /
id-ecPublicKey`, c'est-à-dire la version, la suite, le groupe Diffie-Hellman et le type de
clé du certificat.

## Idée reçue

« TLS chiffre les données avec la clé publique du certificat. » En TLS 1.3, la clé du
certificat ne chiffre rien : elle signe `CertificateVerify`. Le secret de session vient de
l'échange Diffie-Hellman éphémère. C'est ce qui rend inutile, pour déchiffrer une capture
passée, le vol ultérieur de la clé privée du serveur.

## Relances probables

- **Qu'est-ce qui reste visible pour un observateur du réseau ?** Le `ClientHello` entier,
  donc le SNI et la liste ALPN, et le `ServerHello`. Le certificat est chiffré en TLS 1.3, ce
  que montre la capture de [[tls-sni-san]].
- **Que se passe-t-il si la vérification du certificat échoue ?** Le client envoie une
  alerte fatale, par exemple `unknown_ca` ou `bad_certificate`, et ferme : c'est le sujet de
  [[tls-chaine-confiance]].
- **Combien d'allers-retours avant le premier octet utile, TCP compris ?** Un pour TCP, un
  pour TLS 1.3, donc deux ; TLS 1.2 en demandait trois en tout.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-2 — RFC 9846, section 2 « Protocol Overview » : la figure de la poignée de main complète, messages entre accolades chiffrés.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-1.3 — RFC 9846, section 1.3 « Major Differences from TLS 1.2 » : messages chiffrés après ServerHello, ChangeCipherSpec gardé seulement pour la compatibilité.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.2.4 — RFC 9846, section 4.2.4 « Hello Retry Request » : le serveur réclame une autre part de clé.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.3.8 — RFC 9846, section 4.3.8 « Key Share » : la part Diffie-Hellman envoyée dans ClientHello.
- #link https://www.rfc-editor.org/rfc/rfc7301.html#section-3 — RFC 7301, ALPN, section 3 « Application-Layer Protocol Negotiation » : la liste du client et le choix du serveur.
- #link https://docs.openssl.org/3.0/man1/openssl-s_client/ — Manuel d'openssl-s_client (OpenSSL 3.0) : options `-connect`, `-servername`, `-CAfile`, `-msg` et `-quiet`.
