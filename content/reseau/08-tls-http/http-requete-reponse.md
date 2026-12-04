---
id: tls-http-requete
titre: "Que contient une requête HTTP/1.1, et que contient la réponse ?"
niveau: 1
tags: [http, curl, codes-etat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais lire un échange HTTP brut, sans navigateur, et que tu connais le
sens des cinq familles de codes d'état. Un candidat qui confond un 404 avec une panne réseau,
ou qui ignore à quoi sert l'en-tête `Host`, inquiète.

## Réponse en 30 secondes

Une requête HTTP/1.1 est un texte : une ligne de requête avec la méthode, la cible et la
version, par exemple `GET /absent HTTP/1.1`, puis des en-têtes, dont `Host` qui est
obligatoire et nomme le site visé, puis une ligne vide et un corps éventuel. La réponse
commence par une ligne d'état avec la version, un code à trois chiffres et une phrase,
puis des en-têtes comme `content-length` et `content-type`, une ligne vide et le corps. Le
premier chiffre du code donne la famille : 1xx information, 2xx succès, 3xx redirection,
4xx erreur du client, 5xx erreur du serveur. Un 404 prouve que le réseau fonctionne : le
serveur a reçu la requête et a répondu.

## Comprendre

Pars d'un échange réel sur le banc du chapitre. Le client `ch08-cli` demande la page
`/absent` au serveur HAProxy de `ch08-srv`, en 10.8.0.1, et `curl -v` affiche les lignes
envoyées, préfixées par `>`, et les lignes reçues, préfixées par `<`.

```text
> GET /absent HTTP/1.1          ligne de requête : méthode, cible, version
> Host: www.lab.test            le site visé, obligatoire en HTTP/1.1
> User-Agent: curl/8.5.0
> Accept: */*
>                               ligne vide : fin des en-têtes
< HTTP/1.1 404 Not Found        ligne d'état : version, code, phrase
< content-length: 12            taille du corps en octets
< content-type: text/plain      nature du corps
<
introuvable                     le corps, 12 octets avec le saut de ligne
```

```diagram
type: sequence
caption: HTTP/1.1 passe sur une connexion TCP déjà ouverte ; la requête et la réponse sont deux blocs de texte séparés en en-têtes et corps par une ligne vide.
actors: [curl (ch08-cli), HAProxy (ch08-srv)]
steps:
  - curl (ch08-cli) -> HAProxy (ch08-srv): SYN, SYN-ACK, ACK vers 10.8.0.1:80
  - "curl (ch08-cli) => HAProxy (ch08-srv): GET /absent, en-tête Host www.lab.test"
  - note HAProxy (ch08-srv): cherche la ressource demandée
  - HAProxy (ch08-srv) --> curl (ch08-cli): HTTP/1.1 404 Not Found + corps
  - note curl (ch08-cli): connexion gardée ouverte (left intact)
```

La méthode dit ce que le client veut faire de la ressource. `GET` la lit, `HEAD` lit
seulement les en-têtes, `POST` envoie des données à traiter, `PUT` remplace la ressource et
`DELETE` la supprime. La sémantique de HTTP, commune à toutes ses versions, est fixée par la
RFC 9110 ; la forme du texte sur le fil en HTTP/1.1 est fixée par la RFC 9112.

L'en-tête `Host` existe parce qu'une seule adresse IP sert souvent des dizaines de sites.
Le serveur ne voit que l'adresse et le port de destination dans le paquet, donc c'est
`Host` qui lui dit quel site tu demandes. La RFC 9112 impose au serveur de répondre 400 à
une requête HTTP/1.1 sans `Host`, mais tous ne l'appliquent pas : le HAProxy du banc, avec
sa règle `http-request return`, répond quand même 200. Sur le banc, la même adresse répond `bonjour de
www.lab.test` ou `bonjour de api.lab.test` selon cet en-tête.

Le corps se délimite de deux façons. Soit `content-length` donne sa taille exacte, comme
ici, soit `transfer-encoding: chunked` le découpe en morceaux précédés de leur taille. Le
client sait ainsi où finit la réponse sans fermer la connexion, ce qui permet de la
réutiliser pour la requête suivante. C'est ce que dit la dernière ligne de curl, « left
intact » : en HTTP/1.1, une connexion reste ouverte par défaut.

Les codes d'état se lisent par leur premier chiffre, parce qu'un client qui ne connaît pas
un code précis doit le traiter comme le code x00 de sa famille. En exploitation, la
distinction qui compte est 4xx contre 5xx. Un 4xx accuse la requête : chemin absent (404),
authentification manquante (401), droits insuffisants (403). Un 5xx accuse le serveur ou ce
qui est derrière : erreur de l'application (500), amont injoignable pour un répartiteur
(502) ou trop lent (504), service indisponible (503).

## Vérifie-le toi-même

Prédis ce que curl affichera pour `/` puis pour `/absent`, en particulier la ligne d'état et
la taille du corps, puis lance la requête depuis le client.

```bash
sudo ip netns exec ch08-cli curl -sv --resolve www.lab.test:80:10.8.0.1 http://www.lab.test/absent
```

- `ip netns exec ch08-cli` : exécute curl dans le netns du client.
- `-sv` : deux options réunies ; `-s` rend curl silencieux, sans barre de progression.
- `-v` (dans `-sv`) : verbeux, affiche les lignes envoyées (`>`) et reçues (`<`).
- `--resolve www.lab.test:80:10.8.0.1` : associe ce nom et ce port à cette adresse, sans passer par le DNS.

```console
* Added www.lab.test:80:10.8.0.1 to DNS cache
* Hostname www.lab.test was found in DNS cache
*   Trying 10.8.0.1:80...
* Connected to www.lab.test (10.8.0.1) port 80
> GET /absent HTTP/1.1
> Host: www.lab.test
> User-Agent: curl/8.5.0
> Accept: */*
> 
< HTTP/1.1 404 Not Found
< content-length: 12
< content-type: text/plain
< 
{ [12 bytes data]
* Connection #0 to host www.lab.test left intact
introuvable
```

La connexion TCP a réussi, la requête est partie, le serveur a répondu : un 404 n'est pas
une panne réseau. Remplace `/absent` par `/` : la ligne d'état devient `HTTP/1.1 200 OK`, le
corps fait 36 octets et vaut `bonjour de www.lab.test en HTTP/1.1`.

## Idée reçue

« Une erreur 502 veut dire que le serveur est en panne. » Un 502 Bad Gateway est produit par
un intermédiaire, répartiteur ou proxy inverse, qui a bien reçu ta requête mais n'a pas
obtenu de réponse valide de l'amont. Le frontal fonctionne donc, et c'est derrière lui qu'il
faut chercher : application arrêtée, mauvais port, TLS refusé entre le frontal et
l'application.

## Relances probables

- **Quelle différence entre GET et POST du point de vue de la répétition ?** GET est sûr et
  idempotent : le rejouer ne change rien. POST ne l'est pas, donc un client ou un proxy ne
  doit pas le renvoyer seul après une coupure.
- **Comment le serveur sait-il quel certificat présenter en HTTPS, puisque `Host` est
  chiffré ?** Par l'extension SNI de la poignée de main TLS, envoyée avant tout en-tête
  HTTP : c'est le sujet de [[tls-sni-san]].
- **Qu'apportent HTTP/2 et HTTP/3 par rapport à ce texte ?** Les mêmes méthodes, en-têtes et
  codes, mais encodés en binaire et multiplexés sur une seule connexion, voir
  [[tls-http-versions]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9110.html#section-15 — RFC 9110, HTTP Semantics, section 15 « Status Codes » : les cinq familles et la règle qui fait traiter un code inconnu comme le x00 de sa classe.
- #link https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2 — RFC 9110, section 9.2 « Common Method Properties » : méthodes sûres et idempotentes.
- #link https://www.rfc-editor.org/rfc/rfc9112.html#section-3.2 — RFC 9112, HTTP/1.1, section 3.2 « Request Target » : `Host` obligatoire et réponse 400 en son absence.
- #link https://www.rfc-editor.org/rfc/rfc9112.html#section-9.3 — RFC 9112, section 9.3 « Persistence » : HTTP/1.1 garde la connexion ouverte par défaut.
- #link https://www.rfc-editor.org/rfc/rfc9112.html#section-6 — RFC 9112, section 6 « Message Body » : délimitation du corps par Content-Length ou Transfer-Encoding chunked.
