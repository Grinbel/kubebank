---
id: dep-dig-curl
titre: "Comment sépares-tu DNS, TCP, TLS et HTTP avec curl ?"
niveau: 2
tags: [depannage, curl, dns, tls]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut voir si tu sais découper une requête HTTPS en étapes et tester chacune
isolément. Il attend `curl -v` pour lire le déroulé, `--resolve` pour court-circuiter le DNS
et `-w` pour mesurer. La réponse qui inquiète dit « le site ne répond pas » sans savoir si
c'est le nom, la connexion, le certificat ou l'application.

## Réponse en 30 secondes

Une requête HTTPS enchaîne quatre étapes : la résolution du nom, la connexion TCP, la
négociation TLS, puis l'échange HTTP. `curl` permet de les séparer. `curl -v` affiche chaque
étape avec l'adresse obtenue, la connexion, la version TLS et le certificat présenté, puis
les en-têtes. L'option `--resolve` impose l'adresse d'un nom pour un port, ce qui retire le
DNS de l'équation tout en gardant le bon nom pour TLS et l'en-tête Host. Enfin `-w` affiche
des temps cumulés : fin du DNS, fin de la connexion, fin de TLS, premier octet. Le code de
sortie de curl dit aussi où ça a cassé : 6 pour le nom, 7 pour la connexion, 28 pour un
délai, 60 pour un certificat refusé.

## Comprendre

Dans le laboratoire, `sb-b1` sert HTTPS sur `10.2.0.10:443` avec un certificat autosigné pour
`web.lab.test`, et le serveur DNS `10.2.0.53` résout ce nom. Depuis `sb-a1`, `curl -v -k`
déroule tout : `Host web.lab.test:443 was resolved` puis `IPv4: 10.2.0.10` pour le DNS,
`Connected to web.lab.test (10.2.0.10) port 443` pour TCP, la poignée de main TLSv1.3 et
`subject: CN=web.lab.test` pour TLS, enfin `> GET / HTTP/1.1` pour HTTP. Chaque bloc de la
sortie correspond à une étape, et la dernière ligne affichée avant une erreur désigne celle
qui a échoué.

```diagram
type: sequence
caption: Les quatre étapes d'une requête HTTPS et le temps cumulé que curl -w relève à la fin de chacune.
actors: [curl sur sb-a1, sb-dns, sb-b1]
steps:
  - curl sur sb-a1 -> sb-dns: A? web.lab.test
  - sb-dns --> curl sur sb-a1: 10.2.0.10
  - note curl sur sb-a1: time_namelookup
  - curl sur sb-a1 -> sb-b1: SYN, SYN-ACK, ACK
  - note curl sur sb-a1: time_connect
  - curl sur sb-a1 -> sb-b1: TLS ClientHello ... Finished
  - note curl sur sb-a1: time_appconnect
  - curl sur sb-a1 => sb-b1: GET / HTTP/1.1
  - sb-b1 --> curl sur sb-a1: premier octet de la réponse
  - note curl sur sb-a1: time_starttransfer
```

L'option `--resolve web.lab.test:443:10.2.0.10` dit à curl d'utiliser cette adresse pour ce
nom et ce port, sans interroger le DNS. Le nom reste celui de l'URL, donc curl envoie le
bon SNI, Server Name Indication, le nom demandé au serveur pendant TLS, et le bon en-tête
`Host`. C'est l'outil pour tester un serveur précis derrière un répartiteur, un nouveau
serveur avant de basculer le DNS, ou pour prouver qu'une panne vient de la résolution :
si la requête passe avec `--resolve` et échoue sans, le coupable est le nom.

L'option `-w` affiche des variables après le transfert. Les temps sont cumulés depuis le
début, et c'est le piège classique : `time_connect` inclut déjà le DNS. Dans le relevé,
`dns=0.000598 tcp=0.000669 tls=0.002957` signifie que la connexion TCP a pris
0,07 ms et la négociation TLS 2,3 ms, obtenus par différence. La question
[[dep-latence]] se sert de ces différences pour trouver l'étape qui ralentit une requête.

Le code de sortie complète le tableau. Une erreur `(6) Could not resolve host` arrête tout
avant TCP, et on enquête sur le DNS avec `dig`. Un `(7)` immédiat signale un refus de
connexion, donc un port fermé, alors qu'un `(28)` signale un délai dépassé, souvent un
filtre qui jette en silence. Un échec de certificat, code 60 sans `-k`, signifie que le
réseau va bien jusqu'à TLS. La chaîne « Une requête HTTPS, du navigateur au serveur
derrière un répartiteur », dans l'onglet Chaînes, déroule ces mêmes étapes avec leurs
pannes typiques.

## Vérifie-le toi-même

Il faut un serveur HTTPS sur `sb-b1` et le fichier `/etc/netns/sb-a1/resolv.conf` avec la
ligne `nameserver 10.2.0.53`. Le relevé utilise `openssl s_server` avec un certificat
autosigné pour `web.lab.test`.

```bash
sudo ip netns exec sb-a1 curl -v -k -o /dev/null https://web.lab.test/
```

- `ip netns exec sb-a1` : lance curl dans le netns `sb-a1`.
- `-v` : affiche le déroulé de chaque étape et les en-têtes.
- `-k` : accepte le certificat autosigné du labo ; ne l'emploie jamais pour masquer un vrai
  problème de certificat.
- `-o /dev/null` : jette le corps de la réponse.

```console
* Host web.lab.test:443 was resolved.
* IPv6: (none)
* IPv4: 10.2.0.10
*   Trying 10.2.0.10:443...
* Connected to web.lab.test (10.2.0.10) port 443
* ALPN: curl offers h2,http/1.1
* TLSv1.3 (OUT), TLS handshake, Client hello (1):
* TLSv1.3 (IN), TLS handshake, Server hello (2):
[…]
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519 / id-ecPublicKey
* ALPN: server did not agree on a protocol. Uses default.
* Server certificate:
*  subject: CN=web.lab.test
[…]
*  SSL certificate verify result: self-signed certificate (18), continuing anyway.
[…]
> GET / HTTP/1.1
> Host: web.lab.test
> User-Agent: curl/8.5.0
> Accept: */*
```

Retire le DNS du chemin avec `--resolve`, puis mesure chaque étape. Prédis lequel des temps
est le plus long.

```bash
sudo ip netns exec sb-a1 curl -sk -o /dev/null -w '%{http_code} %{remote_ip}\n' --resolve web.lab.test:443:10.2.0.10 https://web.lab.test/
sudo ip netns exec sb-a1 curl -sk -o /dev/null -w 'dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' https://web.lab.test/
```

- `-sk` : `-s` rend curl muet, `-k` accepte le certificat autosigné.
- `-w '...'` : affiche ce gabarit après le transfert ; `%{http_code}` est le code HTTP,
  `%{remote_ip}` l'adresse réellement contactée.
- `--resolve web.lab.test:443:10.2.0.10` : utilise cette adresse pour ce nom et ce port.
- `%{time_namelookup}`, `%{time_connect}`, `%{time_appconnect}`, `%{time_starttransfer}`,
  `%{time_total}` : secondes écoulées depuis le début jusqu'à la fin du DNS, de TCP, de TLS,
  jusqu'au premier octet reçu, et jusqu'à la fin.

```console
200 10.2.0.10
dns=0.000598 tcp=0.000669 tls=0.002957 ttfb=0.003065 total=0.003089
```

Provoque enfin une erreur de nom et lis le code de sortie.

```bash
sudo ip netns exec sb-a1 curl -sSk -o /dev/null https://nexiste.lab.test/; echo "code=$?"
```

- `-sSk` : `-s` rend curl muet, `-S` affiche quand même l'erreur, `-k` accepte le certificat.
- `echo "code=$?"` : affiche le code de sortie de curl.

```console
curl: (6) Could not resolve host: nexiste.lab.test
code=6
```

## Idée reçue

« `time_connect` est la durée de la connexion TCP. » Tous les temps de `-w` partent du
début de la requête. La durée de la connexion vaut `time_connect` moins
`time_namelookup`, et celle de TLS `time_appconnect` moins `time_connect`.

## Relances probables

- **Pourquoi ne pas simplement remplacer le nom par l'adresse dans l'URL ?** Le serveur
  ne recevrait aucun SNI, car TLS interdit d'y mettre une adresse, et verrait l'adresse
  dans Host. Il présenterait alors son certificat ou son site par défaut, et le test ne
  prouverait plus rien sur le vrai site.
- **Comment tester sans curl, sur une image minimale ?** `openssl s_client -connect
  10.2.0.10:443 -servername web.lab.test` teste TCP et TLS, et `dig` teste le DNS. Le
  détail de TLS est traité dans [[tls-http-requete]].
- **Que vaut `time_appconnect` en HTTP clair ?** Zéro, puisqu'il n'y a pas de négociation
  TLS. Le premier octet se lit alors directement après `time_connect`.

## Sources

- #link https://man7.org/linux/man-pages/man1/curl.1.html — curl(1) : `--resolve` fournit une adresse pour un couple nom et port ; les variables `time_namelookup`, `time_connect`, `time_appconnect`, `time_starttransfer` de `-w` sont mesurées « from the start » ; liste des codes de sortie 6, 7, 28 et 60.
- #link https://www.rfc-editor.org/rfc/rfc6066.html#section-3 — RFC 6066, section 3 « Server Name Indication » : le client indique dans TLS le nom du serveur qu'il veut joindre, et une adresse IP littérale n'y est pas admise.
- #link https://www.rfc-editor.org/rfc/rfc9110.html#section-7.2 — RFC 9110, section 7.2 « Host and :authority » : l'en-tête Host porte le nom demandé dans l'URL.
