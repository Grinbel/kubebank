---
id: tls-debug-handshake
titre: "Une poignée de main TLS échoue chez un seul client : quelle est ta démarche ?"
niveau: 5
tags: [tls, depannage, openssl, curl]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury observe ta méthode : comparer le client qui échoue à celui qui réussit, lire le
message d'erreur exact, puis reproduire avec `openssl s_client` en faisant varier un seul
paramètre à la fois. Il attend les causes classiques, version, suite, SNI, chaîne, horloge,
certificat client. La réponse qui inquiète redémarre le serveur ou désactive la
vérification.

## Réponse en 30 secondes

Puisque d'autres clients réussissent, le serveur fonctionne : la différence est du côté du
client ou de son chemin. Je relève d'abord l'erreur exacte, avec `curl -v` ou les journaux,
et je la classe : alerte de version, chaîne non vérifiable, nom absent du SAN, certificat
expiré ou pas encore valide, certificat client exigé, ou coupure sans alerte. Puis je
reproduis depuis la machine du client avec `openssl s_client`, en fixant la version, le SNI
et le magasin de confiance un par un. Les causes typiques : un client trop ancien face à un
serveur TLS 1.3 seul, un magasin de confiance sans la bonne racine, une horloge décalée, un
SNI absent, ou un équipement intermédiaire qui coupe.

## Comprendre

Pars d'un cas réel du banc du chapitre. Le port 10443 n'accepte que TLS 1.3. Un curl
ordinaire passe ; un client limité à TLS 1.2, comme une bibliothèque ancienne ou un
équipement embarqué jamais mis à jour, échoue avec `tlsv1 alert protocol version`. Le message nomme une alerte
TLS envoyée par le serveur : il a lu le `ClientHello`, n'y a trouvé aucune version commune,
et a refusé. Ce simple mot, « protocol version », règle la moitié du diagnostic.

```diagram
type: blocks
caption: Le message d'erreur dit quel maillon a échoué ; chaque famille se reproduit avec openssl s_client en ne changeant qu'un paramètre.
nodes:
  - {id: ver, label: protocol version, sub: "versions, suites", at: [1, 1]}
  - {id: chaine, label: local issuer, sub: "chaîne, magasin", at: [2, 1]}
  - {id: nom, label: name mismatch, sub: "SNI, SAN", at: [3, 1]}
  - {id: err, label: erreur du client, sub: "curl -v, journaux", at: [2, 2], style: accent}
  - {id: date, label: expired, sub: "horloge, notAfter", at: [1, 3]}
  - {id: cert, label: certificate required, sub: "mTLS, cert client", at: [2, 3]}
  - {id: rien, label: coupure sans alerte, sub: "réseau : capture", at: [3, 3], style: muted}
edges:
  - err -> ver
  - err -> chaine
  - err -> nom
  - err -> date
  - err -> cert
  - err -> rien
```

La première étape est de comparer. Quelle version de bibliothèque TLS, quel système, quel
magasin de confiance, quelle horloge, quel chemin réseau ont le client qui échoue et celui
qui réussit ? Un conteneur construit sur une image minimale peut n'avoir aucun magasin de
confiance, ou un magasin sans l'AC d'entreprise. Un poste derrière un proxy d'inspection
reçoit un autre certificat que le reste du monde.

La deuxième étape est de classer l'erreur. Une alerte reçue, `protocol version` ou
`handshake failure`, signifie que le serveur a refusé ce qu'offrait le `ClientHello` :
versions ou suites sans intersection. `unable to get local issuer certificate` désigne la
chaîne ou le magasin. `no alternative certificate subject name matches` désigne le nom :
SNI absent ou erroné, ou SAN incomplet. `certificate has expired` ou `not yet valid` désigne
une date, celle du certificat ou celle du client : une machine dont l'horloge retarde voit
un certificat neuf comme pas encore valide. `certificate required` désigne le mTLS. Enfin,
une connexion qui se ferme ou reste muette sans aucune alerte oriente vers le réseau : un
pare-feu, un proxy ou un équipement qui inspecte le trafic, qu'une capture des deux côtés
permet de localiser.

La troisième étape est de reproduire depuis la machine du client avec `openssl s_client`,
en ne changeant qu'un paramètre à la fois : `-tls1_2` ou `-tls1_3` pour la version,
`-servername` pour le SNI, `-CAfile` pour le magasin, `-cert` et `-key` pour le mTLS.
`openssl verify -attime` teste une chaîne à une date donnée, ce qui démontre un problème
d'horloge sans toucher à celle de la machine. Chaque hypothèse se confirme ou s'écarte en
une commande.

## Vérifie-le toi-même

Prédis le résultat d'un client limité à TLS 1.2 face au port 10443, puis vérifie.

```bash
sudo ip netns exec ch08-cli curl -sS --tls-max 1.2 --cacert racine.crt --resolve www.lab.test:10443:10.8.0.1 https://www.lab.test:10443/
```

- `ip netns exec ch08-cli` : lance curl dans le netns du client.
- `-sS` : `-s` retire la barre de progression, `-S` affiche quand même l'erreur.
- `--tls-max 1.2` : interdit à curl de proposer une version supérieure à TLS 1.2, comme un client ancien.
- `--cacert racine.crt` : la racine de confiance du banc.
- `--resolve www.lab.test:10443:10.8.0.1` : associe le nom et le port à l'adresse du serveur.

```console
curl: (35) OpenSSL/3.0.13: error:0A00042E:SSL routines::tlsv1 alert protocol version
```

Reproduis avec OpenSSL, en fixant la version.

```bash
sudo ip netns exec ch08-cli openssl s_client -connect 10.8.0.1:10443 -servername www.lab.test -tls1_2 </dev/null
```

- `s_client -connect 10.8.0.1:10443` : session TLS de test vers ce port.
- `-servername www.lab.test` : le nom envoyé en SNI.
- `-tls1_2` : ne propose que TLS 1.2.
- `</dev/null` : n'envoie rien après la poignée de main.

```console
40D751B2A97B0000:error:0A00042E:SSL routines:ssl3_read_bytes:tlsv1 alert protocol version:../ssl/record/rec_layer_s3.c:1599:SSL alert number 70
CONNECTED(00000003)
[…]
```

L'alerte numéro 70 est `protocol_version` dans le registre des alertes TLS. Sans `-tls1_2`,
la même commande aboutit en TLS 1.3. Teste maintenant l'hypothèse d'une horloge décalée,
avec une date de vérification au 1er janvier 2026, avant l'émission de la racine du banc.

```bash
openssl verify -CAfile racine.crt -untrusted inter.crt -attime 1767225600 www.crt
```

- `verify` : vérifie la chaîne du certificat.
- `-CAfile racine.crt` : la racine de confiance.
- `-untrusted inter.crt` : l'intermédiaire pour construire la chaîne.
- `-attime 1767225600` : vérifie à cette date, en secondes depuis le 1er janvier 1970.

```console
CN = Lab Racine
error 9 at 2 depth lookup: certificate is not yet valid
error www.crt: verification failed
```

`at 2` désigne la profondeur 2, la racine : pour une machine qui croit être en janvier 2026,
même la racine n'est pas encore valide. Les autres familles se reproduisent sur le même banc,
avec le port 8443 pour la chaîne, un nom absent pour le SAN et le port 9443 pour le mTLS.

## Idée reçue

« Si ça marche avec `curl -k`, c'est un problème de certificat. » `-k` désactive la
vérification de la chaîne et du nom, mais pas la négociation de version ni de suite. Il
écarte donc la chaîne, le nom et les dates d'un coup, sans dire lequel était en cause. C'est
un test de tri, jamais un correctif.

## Relances probables

- **Le serveur est derrière un répartiteur géré : comment savoir qui refuse ?** En
  comparant le certificat et les paramètres reçus en passant par le répartiteur et en
  joignant directement un serveur, et en lisant les journaux de chaque côté ; voir
  [[tls-terminaison]].
- **Comment savoir quelles versions un serveur accepte ?** En répétant `openssl s_client`
  avec `-tls1_2` puis `-tls1_3` : chaque refus se lit comme une alerte `protocol version`.
- **Un seul client échoue, et seulement depuis un réseau précis ?** Le chemin change :
  proxy d'inspection, voir [[tls-proxy-direct]], ou pare-feu qui filtre selon le SNI.

## Ce qui distingue une réponse senior

Un senior part de la différence entre le client qui réussit et celui qui échoue, plutôt que
de la configuration du serveur. Il sait qu'un serveur qui passe à TLS 1.3 seul, ou qui
change d'intermédiaire, casse d'abord les clients oubliés : agents de supervision, appliances,
vieilles images de conteneur. Il demande donc un inventaire des versions de TLS observées
avant un tel changement, et il garde une commande `openssl s_client` prête par famille
d'erreur pour trancher en quelques minutes pendant un incident.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-6.2 — RFC 9846, section 6.2 « Error Alerts » : protocol_version, handshake_failure, bad_certificate, certificate_expired, unknown_ca, certificate_required.
- #link https://www.iana.org/assignments/tls-parameters#tls-parameters-6 — IANA, registre « TLS Alerts » : la valeur 70 correspond à protocol_version.
- #link https://docs.openssl.org/3.0/man1/openssl-s_client/ — Manuel d'openssl-s_client : `-tls1_2`, `-tls1_3`, `-servername`, `-CAfile`, `-cert` et `-key`.
- #link https://docs.openssl.org/3.0/man1/openssl-verification-options/ — Options de vérification d'OpenSSL : `-attime` pour vérifier à une date donnée.
- #link https://man7.org/linux/man-pages/man1/curl.1.html — Manuel de curl : `--tls-max` limite la version maximale proposée, `-k` désactive la vérification.
- #link https://docs.haproxy.org/2.8/configuration.html#5.1-ssl-min-ver — HAProxy 2.8, paramètre de bind « ssl-min-ver » : version minimale acceptée, ici TLSv1.3.
