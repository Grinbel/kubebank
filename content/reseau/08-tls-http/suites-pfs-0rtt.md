---
id: tls-pfs-suites
titre: "Suites de chiffrement, échange de clés éphémère, confidentialité persistante : qu'a changé TLS 1.3 ?"
niveau: 4
tags: [tls, chiffrement, pfs, 0-rtt]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais pourquoi TLS 1.3 a retiré l'échange de clés RSA statique, ce
que signifie la confidentialité persistante, et quel prix le mode 0-RTT fait payer. La
réponse qui inquiète récite des noms de suites de TLS 1.2 ou présente le 0-RTT comme un
gain gratuit.

## Réponse en 30 secondes

En TLS 1.2, une suite fixait tout à la fois : échange de clés, authentification,
chiffrement et hachage, ce qui donnait des dizaines de combinaisons dont certaines faibles.
TLS 1.3 n'en garde que cinq, toutes du chiffrement authentifié AEAD, comme
`TLS_AES_128_GCM_SHA256`, et négocie à part le groupe d'échange de clés et la signature.
Surtout, il retire l'échange RSA statique : toute session repose sur un Diffie-Hellman
éphémère, donc le vol futur de la clé privée du serveur ne permet pas de déchiffrer les
captures passées. C'est la confidentialité persistante. Seule exception, le mode 0-RTT :
ses données ne sont pas protégées contre le rejeu et n'ont pas cette garantie.

## Comprendre

Imagine qu'un attaquant enregistre tout le trafic chiffré d'un service pendant un an, puis
vole la clé privée de son certificat. Avec l'échange RSA statique de TLS 1.2, le client
chiffrait le secret de session avec la clé publique du serveur : la clé volée déchiffre
chaque secret enregistré, donc chaque session. Avec un échange éphémère, chaque session
utilise une paire Diffie-Hellman jetée après usage, et la clé du certificat n'a servi qu'à
signer. La clé volée ne déchiffre rien du passé. Cette propriété s'appelle la
confidentialité persistante, *forward secrecy* en anglais.

TLS 1.3 la rend obligatoire. La RFC 9846, qui décrit TLS 1.3, dit que les suites RSA et
Diffie-Hellman statiques ont été retirées et que tous les mécanismes d'échange à clé publique
offrent désormais la confidentialité persistante. Elle redéfinit aussi la notion de suite :
une suite ne désigne plus que l'algorithme de chiffrement symétrique et le hachage. Il en
reste cinq, dont `TLS_AES_128_GCM_SHA256` est obligatoire, `TLS_AES_256_GCM_SHA384` et
`TLS_CHACHA20_POLY1305_SHA256` recommandées. Toutes sont AEAD, Authenticated Encryption with
Associated Data : chiffrement et intégrité dans une seule opération, ce qui supprime les
constructions fragiles de TLS 1.2. Le groupe Diffie-Hellman, X25519 ou P-256, se négocie à
part, comme l'algorithme de signature.

La reprise de session réintroduit une nuance. Un client qui revient peut présenter une clé
pré-partagée, PSK, issue d'un `NewSessionTicket` reçu lors de la première connexion. Le mode
`psk_dhe_ke` ajoute un nouvel échange Diffie-Hellman et garde la confidentialité persistante,
le mode `psk_ke` s'en passe et ne la garde pas. Le client annonce les modes qu'il accepte.

Le 0-RTT pousse la reprise plus loin : le client envoie des données applicatives dès son
premier message, chiffrées avec une clé dérivée de la PSK, sans attendre la réponse du
serveur. Ces données n'ont pas les garanties ordinaires. Elles ne bénéficient pas de la
confidentialité persistante, et rien n'empêche un attaquant de rejouer le même premier
message vers le serveur.

```diagram
type: sequence
caption: En 0-RTT, la requête part avec le ClientHello ; un attaquant qui rejoue ce premier message peut la faire traiter une seconde fois.
actors: [client, attaquant, serveur]
steps:
  - "client => serveur: ClientHello, PSK, early_data : POST"
  - attaquant -> attaquant: copie le premier message
  - serveur --> client: ServerHello … Finished, réponse
  - attaquant => serveur: rejoue le même ClientHello + early_data
  - note serveur: sans anti-rejeu, traite le POST deux fois
```

La RFC impose au serveur une protection minimale : chaque instance n'accepte qu'une fois le
0-RTT d'une même poignée de main, et elle décrit des mécanismes partagés plus forts. Le client
ne doit envoyer en 0-RTT que des données qu'il juge sûres à rejouer. Pour HTTP, la RFC 8470
ajoute l'en-tête `Early-Data: 1`, posé par un intermédiaire qui transmet une requête reçue en
0-RTT, et le code 425 Too Early, qui demande au client de renvoyer la requête après la poignée
de main complète. En pratique, on n'active le 0-RTT que pour des requêtes idempotentes comme
`GET`.

## Idée reçue

« Il suffit de choisir des suites fortes pour avoir la confidentialité persistante. » En TLS
1.2, elle dépendait de l'échange de clés, pas de l'algorithme de chiffrement : une suite
`TLS_RSA_WITH_AES_256_GCM_SHA384` chiffre fort mais sans confidentialité persistante. En TLS
1.3, la question ne se pose plus pour les poignées de main complètes ; elle ne revient
qu'avec la reprise en `psk_ke` et le 0-RTT.

## Relances probables

- **Pourquoi le serveur peut-il servir une clé ECDSA tout en négociant X25519 ?** Parce que
  la clé du certificat signe, et que l'échange de clés est négocié à part ; la ligne de curl
  `TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519 / id-ecPublicKey` montre les quatre choix,
  voir [[tls-poignee-main-13]].
- **Faut-il encore régler une liste de suites en TLS 1.3 ?** Rarement : OpenSSL n'active par
  défaut que les trois suites AES-GCM et ChaCha20, toutes solides ; l'IANA marque seule
  `TLS_AES_128_CCM_8_SHA256`, à étiquette courte, comme non recommandée. La configuration utile porte sur les versions minimales et sur la
  liste de TLS 1.2 si on le garde.
- **Activerais-tu le 0-RTT sur une API de paiement ?** Non, ou seulement pour des lectures,
  avec une protection anti-rejeu partagée entre instances et le code 425 pour le reste.

## Ce qui distingue une réponse senior

Un senior met en balance le gain et le risque : le 0-RTT économise un aller-retour, ce qui
compte surtout sur les liaisons à forte latence, contre un risque de double exécution. Il
sait que les tickets de session sont eux-mêmes un secret à gérer : la RFC décrit des tickets
à usage unique, stockés côté serveur et effacés après usage, qui donnent à la fois
l'anti-rejeu et la confidentialité persistante. Et il rappelle que la confidentialité
persistante protège le passé, pas l'avenir : après un vol de clé, il faut quand même changer
de certificat.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-1.3 — RFC 9846, section 1.3 « Major Differences from TLS 1.2 » : suites réduites aux AEAD, suites RSA et DH statiques retirées, confidentialité persistante de tous les échanges à clé publique, 0-RTT.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#appendix-B.4 — RFC 9846, annexe B.4 « Cipher Suites » : les cinq suites de TLS 1.3.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-9.1 — RFC 9846, section 9.1 « Mandatory-to-Implement Cipher Suites » : AES-128-GCM obligatoire, AES-256-GCM et ChaCha20-Poly1305 recommandées.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.3.9 — RFC 9846, section 4.3.9 « Pre-Shared Key Exchange Modes » : psk_ke et psk_dhe_ke.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-2.3 — RFC 9846, section 2.3 « 0-RTT Data » : pas de confidentialité persistante ni de garantie contre le rejeu pour les données précoces.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-8 — RFC 9846, section 8 « 0-RTT and Anti-Replay » : acceptation au plus une fois par instance, données envoyées seulement si sûres à rejouer.
- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-8.1 — RFC 9846, section 8.1 « Single-Use Tickets » : tickets à usage unique, anti-rejeu et confidentialité persistante une fois la PSK effacée.
- #link https://www.iana.org/assignments/tls-parameters#tls-parameters-4 — IANA, registre « TLS Cipher Suites » : colonne Recommended à N pour TLS_AES_128_CCM_8_SHA256.
- #link https://www.rfc-editor.org/rfc/rfc8470.html#section-5.2 — RFC 8470, Using Early Data in HTTP, section 5.2 : le code 425 Too Early ; section 5.1 pour l'en-tête Early-Data.
