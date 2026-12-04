---
id: tls-chaine-confiance
titre: "Pourquoi curl répond-il « unable to get local issuer certificate » ?"
niveau: 2
tags: [tls, certificat, chaine, curl]
verifie: labo
---

## Ce que l'intervieweur cherche

C'est la panne TLS la plus fréquente en production. Le jury veut entendre « il manque
l'intermédiaire dans ce que le serveur envoie », et que tu saches le prouver avec
`openssl s_client`. La réponse qui inquiète propose `curl -k` ou d'ajouter le certificat du
serveur au magasin de confiance.

## Réponse en 30 secondes

Le serveur doit envoyer sa feuille et les certificats intermédiaires, tout sauf la racine.
Le client possède seulement les racines. S'il manque l'intermédiaire, le client trouve un
certificat signé par un émetteur qu'il ne connaît pas et ne peut pas remonter jusqu'à une
racine : OpenSSL dit « unable to get local issuer certificate ». Un client qui garde
en cache des intermédiaires déjà vus peut afficher le site quand même, ce qui rend la panne
trompeuse. Le correctif est côté serveur : configurer le fichier de chaîne complet, feuille
d'abord puis intermédiaire.

## Comprendre

Le banc du chapitre expose le même certificat `www.lab.test` sur deux ports. Le port 443
envoie la feuille et l'intermédiaire, le port 8443 envoie la feuille seule, ce qui reproduit
une erreur de configuration courante. Le client a reçu la racine `Lab Racine` et rien
d'autre.

```diagram
type: blocks
caption: Le client doit relier la feuille à une racine qu'il possède ; sur le port 8443, le maillon du milieu n'est pas envoyé, et la chaîne se casse entre la feuille et la racine.
nodes:
  - {id: feuille, label: www.lab.test, sub: "feuille", at: [1, 1], style: accent}
  - {id: inter, label: Lab Intermediaire, sub: "absent sur le port 8443", at: [2, 1]}
  - {id: racine, label: Lab Racine, sub: "auto-signée", at: [3, 1], style: store}
  - {id: srv, label: Serveur, sub: "envoie feuille + intermédiaire", at: [1, 2]}
  - {id: magasin, label: Magasin du client, sub: "racine.crt seulement", at: [3, 2], style: store}
groups:
  - {label: "envoyé par le serveur", from: [1, 1], to: [2, 1]}
edges:
  - inter -> feuille: signe
  - racine -> inter: signe
  - srv -- feuille
  - magasin -- racine
```

Chaque certificat a un sujet, `s:`, et un émetteur, `i:`. Construire une chaîne consiste à
chercher, pour chaque certificat, celui dont le sujet est son émetteur, jusqu'à tomber sur
un certificat auto-signé présent dans le magasin. La feuille dit « émise par Lab
Intermediaire ». Sur 443, ce certificat est dans le message du serveur, et sa signature
mène à `Lab Racine`, que le client connaît. Sur 8443, le client cherche `Lab Intermediaire`
dans son magasin, ne le trouve pas, et s'arrête au premier maillon.

Le serveur n'a pas besoin d'envoyer la racine. Elle ne prouverait rien, puisque le client
doit déjà la posséder pour lui faire confiance, et la RFC 9846 permet de l'omettre. La même
RFC impose que la feuille vienne en premier ; pour les autres certificats, elle demande aux
implémentations de tolérer un ordre quelconque et des certificats en trop. Un ordre
désordonné passe donc, un maillon absent ne passe pas.

Ce défaut peut rester invisible depuis un poste de travail. Un certificat public contient en
général une extension AIA, Authority Information Access, qui indique où télécharger le
certificat de l'émetteur, et un client qui s'en sert ou qui a déjà vu l'intermédiaire sur un
autre site reconstruit la chaîne seul. curl, lui, ne vérifie qu'avec ce que le serveur
envoie et ce que contient son magasin, comme le montre le banc. Teste donc toujours avec un
client strict avant de conclure qu'un site « marche ».

Trois causes donnent des messages voisins, relevés avec `openssl verify` sur le banc.
Racine envoyée mais inconnue du client, par exemple une AC d'entreprise absente d'un
conteneur : « self-signed certificate in certificate chain ». Certificat auto-signé
isolé : « self-signed certificate ». Intermédiaire absent : le cas de cette question. Le diagnostic est le même : regarder ce que le serveur envoie
vraiment avec `-showcerts`. La chaîne « Une requête HTTPS, du navigateur au serveur derrière
un répartiteur », dans la page Chaînes, place cette vérification dans le trajet complet.

## Vérifie-le toi-même

Prédis le message de curl sur le port 8443, puis interroge le serveur.

```bash
sudo ip netns exec ch08-cli curl -sS --cacert racine.crt --resolve www.lab.test:8443:10.8.0.1 https://www.lab.test:8443/
```

- `ip netns exec ch08-cli` : lance curl dans le netns du client.
- `-sS` : `-s` retire la barre de progression, `-S` garde quand même les messages d'erreur.
- `--cacert racine.crt` : la seule racine de confiance du client.
- `--resolve www.lab.test:8443:10.8.0.1` : associe le nom et le port à l'adresse du serveur, sans DNS.

```console
curl: (60) SSL certificate problem: unable to get local issuer certificate
More details here: https://curl.se/docs/sslcerts.html
[…]
```

Regarde maintenant ce que chaque port envoie réellement.

```bash
sudo ip netns exec ch08-cli openssl s_client -connect 10.8.0.1:8443 -servername www.lab.test -CAfile racine.crt -showcerts </dev/null 2>/dev/null | grep -E '^ *[0-9] s:|^ *i:|Verify return'
```

- `s_client -connect 10.8.0.1:8443` : ouvre une session TLS vers ce port.
- `-servername www.lab.test` : le nom envoyé en SNI.
- `-CAfile racine.crt` : la racine utilisée pour vérifier.
- `-showcerts` : affiche tous les certificats envoyés par le serveur, dans son ordre.
- `</dev/null` : n'envoie rien et ferme après la poignée de main.
- `2>/dev/null` : jette les messages de diagnostic.
- `grep -E` : garde les lignes sujet, émetteur et résultat de vérification.

```console
 0 s:CN = www.lab.test
   i:CN = Lab Intermediaire
Verify return code: 21 (unable to verify the first certificate)
```

Le serveur n'envoie qu'un certificat. Sur le port 443, la même commande montre le maillon
manquant et une vérification réussie.

```console
 0 s:CN = www.lab.test
   i:CN = Lab Intermediaire
 1 s:CN = Lab Intermediaire
   i:CN = Lab Racine
Verify return code: 0 (ok)
```

Hors réseau, `openssl verify` confirme le diagnostic sur les fichiers.

```bash
openssl verify -CAfile racine.crt www.crt
openssl verify -CAfile racine.crt -untrusted inter.crt www.crt
```

- `verify` : vérifie la chaîne d'un certificat.
- `-CAfile racine.crt` : les certificats de confiance, ici la racine seule.
- `-untrusted inter.crt` : des intermédiaires utilisables pour construire la chaîne, sans leur faire confiance en tant que tels.

```console
CN = www.lab.test
error 20 at 0 depth lookup: unable to get local issuer certificate
error www.crt: verification failed
www.crt: OK
```

## Idée reçue

« Il suffit d'ajouter le certificat du serveur au magasin du client. » Cela fait taire
l'erreur sur ce poste seulement, et transforme une feuille en ancre de confiance : au
prochain renouvellement, la nouvelle feuille sera refusée. La réparation se fait une fois,
sur le serveur, en servant la chaîne complète.

## Relances probables

- **Que fait `curl -k` ?** Il désactive toute vérification du certificat, y compris le nom.
  Le chiffrement reste, mais l'authentification disparaît, donc un homme du milieu passe
  sans bruit.
- **Où se configure la chaîne sur nginx ou HAProxy ?** nginx lit feuille et intermédiaires
  dans le fichier de `ssl_certificate`, feuille en premier ; HAProxy lit un fichier PEM qui
  contient la feuille, les intermédiaires et la clé, comme `www-complet.pem` sur le banc.
- **Et si le nom ne correspond pas ?** Le message change : « no alternative certificate
  subject name matches target host name », voir [[tls-sni-san]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9846.html#section-4.5.1 — RFC 9846, section 4.5.1 « Certificate » : la feuille doit venir en premier, les autres certificats dans un ordre que les implémentations doivent tolérer, la racine peut être omise.
- #link https://www.rfc-editor.org/rfc/rfc5280.html#section-6.1 — RFC 5280, section 6.1 « Basic Path Validation » : construction et validation du chemin jusqu'à une ancre de confiance.
- #link https://www.rfc-editor.org/rfc/rfc5280.html#section-4.2.2.1 — RFC 5280, section 4.2.2.1 « Authority Information Access » : l'adresse où récupérer le certificat de l'émetteur.
- #link https://docs.openssl.org/3.0/man1/openssl-s_client/ — Manuel d'openssl-s_client : `-showcerts` affiche la liste telle qu'envoyée par le serveur, qui n'est pas une chaîne vérifiée.
- #link https://docs.openssl.org/3.0/man1/openssl-verification-options/ — Options de vérification d'OpenSSL 3.0 : `-CAfile`, `-untrusted` pour les intermédiaires non fiables, `-attime`.
- #link https://nginx.org/en/docs/http/configuring_https_servers.html#chains — nginx, « Configuring HTTPS servers », section « SSL certificate chains » : concaténer feuille puis intermédiaires dans le fichier de ssl_certificate.
