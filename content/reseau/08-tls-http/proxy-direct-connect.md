---
id: tls-proxy-direct
titre: "Proxy direct, proxy inverse, méthode CONNECT : qui voit quoi ?"
niveau: 3
tags: [proxy, http, connect, tls]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais dans quel sens travaille chaque proxy, ce qu'un proxy d'entreprise
voit d'une connexion HTTPS, et comment les variables `HTTPS_PROXY` et `NO_PROXY` pilotent les
outils. La réponse qui inquiète affirme que le proxy « voit tout » en HTTPS, ou ignore que
c'est le proxy qui résout le nom.

## Réponse en 30 secondes

Un proxy direct agit pour des clients, souvent ceux d'une entreprise, qui sortent vers
Internet ; un proxy inverse agit pour des serveurs, devant lesquels il reçoit les clients.
Pour du HTTP en clair, le client envoie au proxy la requête avec l'URL complète, et le proxy
la lit et la relaie. Pour du HTTPS, le client envoie `CONNECT hôte:443` ; le proxy ouvre une
connexion TCP vers cet hôte, répond `200`, puis relaie des octets chiffrés. Il voit le nom et
le port demandés, pas le contenu, sauf s'il fait de l'inspection TLS avec une AC que les
postes ont été configurés pour croire. C'est le proxy qui résout le nom de destination.

## Comprendre

Sur le banc du chapitre, tinyproxy écoute en 10.8.0.3:3128 et le serveur HAProxy en
10.8.0.1. Le client envoie la même page de deux façons à travers le proxy, et le schéma
montre ce que le proxy lit dans chaque cas.

```diagram
type: sequence
caption: Avec CONNECT, le proxy ne lit que la ligne de demande, ouvre la connexion lui-même, puis relaie un flux TLS qu'il ne peut pas déchiffrer.
actors: [curl (ch08-cli), tinyproxy 10.8.0.3, HAProxy 10.8.0.1]
steps:
  - curl (ch08-cli) => tinyproxy 10.8.0.3: CONNECT 10.8.0.1:443 HTTP/1.1
  - tinyproxy 10.8.0.3 -> HAProxy 10.8.0.1: ouvre TCP vers 10.8.0.1:443
  - tinyproxy 10.8.0.3 --> curl (ch08-cli): 200 Connection established
  - == le proxy ne fait plus que relayer ==
  - curl (ch08-cli) -> HAProxy 10.8.0.1: poignée de main TLS de bout en bout
  - curl (ch08-cli) -> HAProxy 10.8.0.1: GET / HTTP/2, chiffré
  - HAProxy 10.8.0.1 --> curl (ch08-cli): 200, chiffré
```

En HTTP en clair, le client envoie au proxy une requête dont la cible est l'URL complète,
`GET http://10.8.0.1/ HTTP/1.1`, au lieu du seul chemin. Le proxy voit tout : la méthode,
l'URL, les en-têtes, les cookies, le corps. Il peut filtrer, mettre en cache, et il
s'annonce dans la réponse par l'en-tête `Via`.

En HTTPS, le client ne peut pas confier sa requête au proxy sans la dévoiler. Il utilise donc
la méthode `CONNECT`, définie par la RFC 9110, qui demande au proxy d'ouvrir un tunnel TCP
vers un hôte et un port. Le proxy répond `200`, puis transmet les octets dans les deux sens
sans les interpréter. La poignée de main TLS se fait de bout en bout : le certificat est
vérifié par le client et le proxy ne possède aucune clé. Il voit le nom et le port demandés,
le volume et la durée, et le SNI du `ClientHello`, mais rien du HTTP.

Le nom de destination est résolu par le proxy, pas par le client, puisque c'est le proxy qui
ouvre la connexion. Un nom connu seulement du client, par son `/etc/hosts` ou un DNS
interne, échoue donc au proxy. Les proxys d'entreprise filtrent souvent les ports permis
pour CONNECT, typiquement 443 seul, pour empêcher d'en faire un tunnel vers n'importe quel
service ; tinyproxy le fait avec `ConnectPort 443` sur le banc.

L'inspection TLS change tout. Un proxy d'inspection termine la session du client avec un
certificat qu'il fabrique à la volée pour le nom demandé, signé par une AC d'entreprise, et
ouvre sa propre session vers le serveur. Cela ne marche que si cette AC est dans le magasin
de confiance des postes. Un conteneur ou un outil qui a son propre magasin échoue alors avec
une erreur de chaîne, voir [[tls-chaine-confiance]].

Les outils lisent leur proxy dans des variables d'environnement. Pour curl, `https_proxy` ou
`HTTPS_PROXY` désigne le proxy des URL HTTPS, et `no_proxy` ou `NO_PROXY` liste les hôtes à
joindre directement. La forme en minuscules l'emporte, et `http_proxy` n'existe qu'en
minuscules. D'autres outils ont leurs propres règles, d'où les surprises dans les images de
conteneur.

## Vérifie-le toi-même

Prédis ce que verra le proxy dans chaque cas. Commence par du HTTP en clair.

```bash
sudo ip netns exec ch08-cli curl -sv --proxy http://10.8.0.3:3128 http://10.8.0.1/
```

- `ip netns exec ch08-cli` : lance curl dans le netns du client.
- `-sv` : `-s` retire la barre de progression, `-v` affiche l'échange.
- `--proxy http://10.8.0.3:3128` : passe par ce proxy, comme le ferait la variable `http_proxy`.

```console
> GET http://10.8.0.1/ HTTP/1.1
> Host: 10.8.0.1
> User-Agent: curl/8.5.0
> Accept: */*
> Proxy-Connection: Keep-Alive
> 
< HTTP/1.1 200 OK
< Via: 1.1 proxy (tinyproxy/1.11.1)
[…]
bonjour de 10.8.0.1 en HTTP/1.1
```

La cible est l'URL complète, et le proxy a ajouté `Via`. Passe maintenant en HTTPS.

```bash
sudo ip netns exec ch08-cli curl -sv --proxy http://10.8.0.3:3128 --cacert racine.crt https://10.8.0.1/
```

- `--cacert racine.crt` : la racine qui vérifie le certificat du serveur, de bout en bout.

```console
* Connected to 10.8.0.3 (10.8.0.3) port 3128
* CONNECT tunnel: HTTP/1.1 negotiated
* Establish HTTP proxy tunnel to 10.8.0.1:443
> CONNECT 10.8.0.1:443 HTTP/1.1
> Host: 10.8.0.1:443
[…]
< HTTP/1.0 200 Connection established
< Proxy-agent: tinyproxy/1.11.1
< 
* CONNECT phase completed
* CONNECT tunnel established, response 200
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519 / id-ecPublicKey
* ALPN: server accepted h2
> GET / HTTP/2
[…]
bonjour de 10.8.0.1 en HTTP/2.0
```

Le proxy n'a lu que la ligne `CONNECT`. Le certificat du serveur porte l'adresse 10.8.0.1
dans son SAN, ce qui permet cette vérification par adresse. Demande enfin un nom que seul le
client sait résoudre, grâce à `--resolve`.

```bash
sudo ip netns exec ch08-cli curl -sv --proxy http://10.8.0.3:3128 --cacert racine.crt --resolve www.lab.test:443:10.8.0.1 https://www.lab.test/
```

- `--resolve www.lab.test:443:10.8.0.1` : associe ce nom à cette adresse, mais pour curl seulement.

```console
* Connected to 10.8.0.3 (10.8.0.3) port 3128
> CONNECT www.lab.test:443 HTTP/1.1
< HTTP/1.1 500 Unable to connect
* CONNECT tunnel failed, response 500
```

curl a transmis le nom au proxy, qui ne sait pas le résoudre.

## Idée reçue

« Un proxy d'entreprise voit le contenu de mes requêtes HTTPS. » Un proxy qui relaie un
`CONNECT` ne voit que le nom, le port et le volume. Il ne lit le contenu que s'il fait de
l'inspection TLS, ce qui exige que ton poste fasse confiance à l'AC de l'entreprise : tu peux
le constater en regardant l'émetteur du certificat reçu.

## Relances probables

- **Pourquoi une requête vers un service interne passe-t-elle par le proxy et échoue ?**
  Parce que `NO_PROXY` ne contient pas ce nom ou ce domaine ; le proxy, à l'extérieur, ne le
  résout pas ou ne peut pas le joindre.
- **Un proxy inverse voit-il le contenu ?** Oui, s'il termine TLS, ce qui est son rôle
  habituel devant des serveurs ; voir [[tls-terminaison]].
- **Comment savoir si une connexion HTTPS est inspectée ?** En regardant l'émetteur du
  certificat reçu : s'il s'agit de l'AC de l'entreprise et non d'une AC publique, la session
  est terminée par le proxy.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9110.html#section-9.3.6 — RFC 9110, section 9.3.6 « CONNECT » : tunnel vers l'hôte et le port demandés, réponse 2xx, puis relais des octets ; restriction recommandée des ports.
- #link https://www.rfc-editor.org/rfc/rfc9112.html#section-3.2.2 — RFC 9112, section 3.2.2 « absolute-form » : la cible en URL complète pour une requête envoyée à un proxy.
- #link https://www.rfc-editor.org/rfc/rfc9110.html#section-7.6.3 — RFC 9110, section 7.6.3 « Via » : l'en-tête ajouté par les intermédiaires.
- #link https://man7.org/linux/man-pages/man1/curl.1.html — Manuel de curl, section ENVIRONMENT : https_proxy, NO_PROXY, priorité des minuscules, http_proxy en minuscules seulement ; options `--proxy` et `--resolve`.
