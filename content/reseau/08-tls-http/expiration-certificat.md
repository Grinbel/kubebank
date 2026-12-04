---
id: tls-expiration
titre: "Un certificat expire en production : comment l'éviter et le détecter à temps ?"
niveau: 3
tags: [tls, certificat, acme, supervision]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury cherche quelqu'un qui a automatisé le renouvellement et qui supervise ce que les
clients reçoivent vraiment, pas le fichier sur le disque. Il apprécie que tu saches que les
durées de vie raccourcissent et ce que cela impose. La réponse qui inquiète repose sur un
rappel dans un agenda.

## Réponse en 30 secondes

On l'évite en automatisant : un client ACME, le protocole de la RFC 8555, renouvelle le
certificat bien avant son terme, et le serveur recharge le nouveau fichier. On le détecte
en supervisant la date `notAfter` du certificat réellement servi, en se connectant au port
comme un client, avec une alerte à trente jours puis à sept. Il faut aussi surveiller les
intermédiaires et les certificats internes, souvent oubliés. Les durées raccourcissent : Let's
Encrypt passe ses certificats par défaut de 90 à 64 jours en février 2027, puis à 45 jours
en 2028, comme l'exigent les règles de l'industrie. Un renouvellement manuel n'est plus
tenable.

## Comprendre

Le cas classique est celui-ci. Le renouvellement automatique a bien produit un nouveau
certificat sur le disque, mais le serveur n'a jamais été rechargé, et il continue de servir
l'ancien, qui expire un dimanche. Une supervision qui lit le fichier est verte ; les clients
reçoivent une erreur `certificate has expired`. La leçon est de mesurer ce que le port sert,
pas ce que le disque contient.

Un certificat porte deux dates, `notBefore` et `notAfter`, et un client le refuse en dehors
de cet intervalle. OpenSSL lit `notAfter` sur un fichier avec `openssl x509 -enddate`, et
répond à la question « expire-t-il dans N secondes ? » avec `-checkend`, dont le code de
retour se prête à un script de supervision. Pour mesurer ce que le port sert, on chaîne
`openssl s_client`, qui récupère le certificat présenté, et `openssl x509`.

L'automatisation repose sur ACME, Automatic Certificate Management Environment. Le client
ACME prouve à l'autorité qu'il contrôle le domaine, en publiant un fichier sur HTTP ou un
enregistrement TXT dans le DNS, puis obtient le certificat. Let's Encrypt recommande de
renouveler vers les deux tiers de la durée de vie et propose ARI, ACME Renewal Information,
par lequel l'autorité indique elle-même au client quand renouveler. Le maillon souvent oublié est le dernier : le rechargement du serveur, par un crochet
de déploiement qui recharge nginx ou HAProxy après chaque renouvellement.

Les durées raccourcissent pour toute l'industrie, sous l'effet des exigences de base du
CA/Browser Forum, l'organisme qui fixe les règles des autorités publiques. Let's Encrypt a
publié son calendrier : son profil `tlsserver` délivre des certificats de 45 jours depuis
mai 2026, le profil par défaut passe à 64 jours le 10 février 2027, puis à 45 jours le 16
février 2028. Il propose aussi, depuis janvier 2026, des certificats de six jours. Une durée
courte limite la fenêtre pendant laquelle une clé volée sert, ce qui rend la révocation moins
critique, voir [[tls-revocation]].

Les certificats internes échappent souvent à cette discipline : AC d'entreprise, mTLS entre
services, certificats du control plane Kubernetes. Ils ont parfois des durées d'un an et
aucun renouvellement automatique. Un inventaire, et une sonde par point de terminaison,
couvrent ce risque ; le domaine Kubernetes traite le cas des composants dans
[[ops-certificats-control-plane]].

## Vérifie-le toi-même

Sur le banc du chapitre, le certificat `www.lab.test` est émis pour 90 jours. Prédis la
réponse à « expire-t-il dans 30 jours ? » puis « dans 100 jours ? ».

```bash
openssl x509 -in www.crt -noout -enddate
```

- `x509 -in www.crt` : lit ce certificat.
- `-noout` : n'affiche pas le certificat encodé.
- `-enddate` : affiche la date `notAfter`.

```console
notAfter=Mar  4 02:45:55 2027 GMT
```

```bash
openssl x509 -in www.crt -noout -checkend 2592000; echo "code $?"
openssl x509 -in www.crt -noout -checkend 8640000; echo "code $?"
```

- `-checkend 2592000` : teste si le certificat expire dans les 2 592 000 secondes, soit 30 jours ; `8640000` vaut 100 jours.
- `echo "code $?"` : affiche le code de retour de la commande précédente, 0 si le certificat sera encore valide.

```console
Certificate will not expire
code 0
Certificate will expire
code 1
```

Mesure maintenant ce que le serveur présente réellement, comme le ferait une sonde.

```bash
sudo ip netns exec ch08-cli openssl s_client -connect 10.8.0.1:443 -servername www.lab.test </dev/null 2>/dev/null | openssl x509 -noout -subject -enddate
```

- `ip netns exec ch08-cli` : se connecte depuis le netns du client.
- `s_client -connect 10.8.0.1:443` : récupère le certificat présenté sur ce port.
- `-servername www.lab.test` : le SNI, indispensable pour obtenir le bon certificat sur un serveur qui en héberge plusieurs.
- `</dev/null` et `2>/dev/null` : n'envoie rien, jette les diagnostics.
- `-subject` : affiche le sujet, pour vérifier qu'il s'agit du bon certificat.

```console
subject=CN = www.lab.test
notAfter=Mar  4 02:45:55 2027 GMT
```

Enfin, simule l'expiration en vérifiant la chaîne à une date future, le 1er janvier 2030.

```bash
openssl verify -CAfile racine.crt -untrusted inter.crt -attime 1893456000 www.crt
```

- `verify` : vérifie la chaîne du certificat.
- `-CAfile racine.crt` : la racine de confiance.
- `-untrusted inter.crt` : l'intermédiaire utilisé pour construire la chaîne.
- `-attime 1893456000` : fait la vérification à cette date, en secondes depuis le 1er janvier 1970.

```console
CN = www.lab.test
error 10 at 0 depth lookup: certificate has expired
error www.crt: verification failed
```

## Idée reçue

« Le renouvellement automatique est en place, donc le risque est réglé. » Le renouvellement
produit un fichier ; l'incident survient quand le serveur ne le recharge pas, quand le
crochet échoue en silence, ou quand la validation ACME casse après un changement DNS. Seule
une sonde qui se connecte au port détecte ces trois pannes.

## Relances probables

- **Pourquoi passer `-servername` à la sonde ?** Sans SNI, un serveur à plusieurs
  certificats présente son certificat par défaut, et la sonde mesure le mauvais. Voir
  [[tls-sni-san]].
- **Que faire si la validation HTTP-01 est impossible, serveur non joignable d'Internet ?**
  Utiliser la validation DNS-01, qui publie un enregistrement TXT ; chez Let's Encrypt,
  c'est aussi la seule qui permet les certificats joker.
- **Un intermédiaire peut-il expirer avant la feuille ?** La vérification exige que chaque
  maillon soit valide à la date de connexion. Une chaîne servie avec un vieil intermédiaire
  casse même si la feuille est neuve, d'où l'intérêt de sonder la chaîne entière.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc8555.html#section-8 — RFC 8555, ACME, section 8 « Identifier Validation Challenges » : validations HTTP-01 et DNS-01.
- #link https://letsencrypt.org/2025/12/02/from-90-to-45/ — Let's Encrypt, « Decreasing Certificate Lifetimes to 45 Days » : calendrier tlsserver 45 jours en mai 2026, défaut à 64 jours le 10 février 2027 puis 45 jours le 16 février 2028, exigence du CA/Browser Forum, ARI, renouvellement aux deux tiers.
- #link https://letsencrypt.org/2025/01/16/6-day-and-ip-certs/ — Let's Encrypt : certificats de six jours, disponibles pour tous depuis janvier 2026.
- #link https://letsencrypt.org/docs/challenge-types/ — Let's Encrypt, « Challenge Types » : HTTP-01 ne permet pas les jokers, DNS-01 les permet.
- #link https://www.rfc-editor.org/rfc/rfc5280.html#section-4.1.2.5 — RFC 5280, section 4.1.2.5 « Validity » : les dates notBefore et notAfter.
- #link https://docs.openssl.org/3.0/man1/openssl-x509/ — Manuel d'openssl-x509 : options `-enddate` et `-checkend`.
- #link https://docs.openssl.org/3.0/man1/openssl-verification-options/ — Options de vérification d'OpenSSL : `-attime` fixe la date de vérification.
