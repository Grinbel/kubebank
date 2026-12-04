---
id: tls-sni-san
titre: "SNI et SAN : comment un serveur sert-il plusieurs domaines HTTPS sur une seule adresse IP ?"
niveau: 2
tags: [tls, sni, san, certificat]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sépares deux mécanismes que les candidats mélangent : le SNI, que le
client envoie pour dire quel nom il veut, et le SAN, la liste de noms que le certificat
couvre. Il attend aussi que tu saches que le SNI passe en clair, et que le champ CN ne sert
plus à la vérification.

## Réponse en 30 secondes

Le serveur doit choisir son certificat avant tout échange HTTP, donc avant de voir l'en-tête
`Host`. Le client lui donne le nom voulu dans l'extension SNI, Server Name Indication, du
`ClientHello`, et le serveur présente le certificat qui couvre ce nom. Le client vérifie
ensuite que le nom demandé figure dans le SAN, Subject Alternative Name, du certificat ;
depuis la RFC 9525, le CN, Common Name, ne compte plus. Le SNI voyage en clair, donc un
pare-feu ou un observateur voit le site visité, sauf si le client utilise ECH, Encrypted
Client Hello, publié en RFC 9849.

## Comprendre

Sur le banc du chapitre, HAProxy écoute sur 10.8.0.1:443 avec deux certificats,
`www.lab.test` et `api.lab.test`. Même adresse, même port, et pourtant le client reçoit un
certificat différent selon le nom qu'il annonce. Si le client n'annonce rien, HAProxy
présente le premier certificat de sa configuration, celui de `www.lab.test`.

```diagram
type: blocks
caption: Le serveur choisit le certificat d'après le SNI lu en clair dans le ClientHello ; le client contrôle ensuite que son nom figure dans le SAN du certificat reçu.
nodes:
  - {id: c1, label: client, sub: "SNI www.lab.test", at: [1, 1], style: ext}
  - {id: c2, label: client, sub: "SNI api.lab.test", at: [1, 2], style: ext}
  - {id: c3, label: client, sub: "sans SNI", at: [1, 3], style: ext}
  - {id: hap, label: HAProxy, sub: "10.8.0.1:443", at: [2, 2], style: accent}
  - {id: www, label: certificat www, sub: "SAN www.lab.test, lab.test", at: [3, 1]}
  - {id: api, label: certificat api, sub: "SAN api.lab.test", at: [3, 2]}
edges:
  - c1 -> hap
  - c2 -> hap
  - c3 -> hap
  - hap -> www: SNI www ou absent
  - hap -> api: SNI api
```

Le problème vient de l'ordre des couches. Le serveur reçoit d'abord une connexion TCP vers
une adresse et un port, puis une poignée de main TLS, et seulement ensuite la requête HTTP
chiffrée avec son `Host`. Il doit pourtant envoyer son certificat pendant la poignée de
main. La RFC 6066 a donc ajouté l'extension `server_name` au `ClientHello` : le client y met
le nom DNS complet qu'il veut joindre. Une adresse IP littérale y est interdite, ce qui
explique pourquoi un client qui se connecte par adresse n'envoie pas de SNI.

Le SAN est l'autre moitié. C'est une extension du certificat qui liste des noms DNS et des
adresses IP. Le client compare le nom qu'il a demandé à cette liste. Un joker n'est admis
que comme étiquette entière la plus à gauche, et il remplace exactement une étiquette :
`*.lab.test` couvre `api.lab.test`, mais ni `lab.test` ni `a.b.lab.test`. L'ancien usage,
qui consistait à lire le nom dans le CN du sujet, est abandonné par la RFC 9525 qui a
remplacé la RFC 6125 : un client conforme ne regarde plus que le SAN.

Les deux mécanismes se combinent de trois façons en production. Un certificat par nom,
choisi par SNI, comme sur le banc. Un seul certificat dont le SAN liste plusieurs noms,
pratique mais qui révèle tous les noms à quiconque le lit. Ou un certificat joker pour un
sous-domaine entier. Un répartiteur de couche 4 peut aussi lire le SNI sans déchiffrer,
pour aiguiller la connexion vers le bon serveur : c'est le passthrough, décrit dans
[[tls-terminaison]].

Le SNI en clair est une fuite. Le `ClientHello` n'est pas chiffré, donc le nom du site
visité est lisible par le réseau, même en TLS 1.3. ECH, Encrypted Client Hello, chiffre un
`ClientHello` intérieur, qui porte le vrai nom, avec une clé publique que le serveur annonce
dans un enregistrement DNS de type HTTPS. Un `ClientHello` extérieur, en clair, ne porte
plus qu'un nom de façade.

## Vérifie-le toi-même

Prédis le certificat reçu pour chaque nom, puis demande-le au serveur.

```bash
for n in www.lab.test api.lab.test; do sudo ip netns exec ch08-cli openssl s_client -connect 10.8.0.1:443 -servername $n </dev/null 2>/dev/null | openssl x509 -noout -subject -ext subjectAltName; done
```

- `for n in … ; do … ; done` : répète la commande pour chaque nom.
- `ip netns exec ch08-cli` : lance la commande dans le netns du client.
- `s_client -connect 10.8.0.1:443` : ouvre une session TLS vers le serveur.
- `-servername $n` : le nom envoyé en SNI.
- `</dev/null` et `2>/dev/null` : n'envoie rien et jette les messages de diagnostic.
- `x509 -noout` : lit le certificat reçu sans le réafficher en entier.
- `-subject` : affiche le sujet du certificat.
- `-ext subjectAltName` : affiche l'extension SAN.

```console
subject=CN = www.lab.test
X509v3 Subject Alternative Name: 
    DNS:www.lab.test, DNS:lab.test, IP Address:10.8.0.1
subject=CN = api.lab.test
X509v3 Subject Alternative Name: 
    DNS:api.lab.test
```

Demande maintenant un nom que le serveur ne connaît pas. Prédis ce qu'il présente, et ce
que curl en pense.

```bash
sudo ip netns exec ch08-cli curl -sS --cacert racine.crt --resolve mail.lab.test:443:10.8.0.1 https://mail.lab.test/
```

- `-sS` : `-s` retire la barre de progression, `-S` affiche quand même l'erreur.
- `--cacert racine.crt` : la racine de confiance du banc.
- `--resolve mail.lab.test:443:10.8.0.1` : associe ce nom à l'adresse du serveur, sans DNS.

```console
curl: (60) SSL: no alternative certificate subject name matches target host name 'mail.lab.test'
[…]
```

HAProxy a présenté son certificat par défaut, `www.lab.test`, dont la chaîne est valide :
c'est le nom qui ne figure pas dans le SAN. Enfin, observe le SNI en clair depuis le serveur.
Lance la capture dans un premier terminal :

```bash
sudo ip netns exec ch08-srv tcpdump -i ch08-s -n -A -c 4 'tcp port 443' | grep -a -o -E 'api\.lab\.test|h2|http/1\.1'
```

- `ip netns exec ch08-srv` : capture dans le netns du serveur.
- `tcpdump -i ch08-s` : écoute l'interface du serveur.
- `-n` : n'essaie pas de résoudre les adresses en noms.
- `-A` : affiche le contenu des paquets en ASCII.
- `-c 4` : s'arrête après quatre paquets, assez pour contenir le `ClientHello`.
- `grep -a -o -E` : traite la capture comme du texte (`-a`), n'affiche que les morceaux trouvés (`-o`), avec une expression étendue (`-E`).

Puis, dans un second terminal, fais contacter `api.lab.test` par le client.

```bash
sudo ip netns exec ch08-cli curl -s -o /dev/null --cacert racine.crt --resolve api.lab.test:443:10.8.0.1 https://api.lab.test/
```

- `-s` : silencieux.
- `-o /dev/null` : jette le corps de la réponse.
- `--cacert` et `--resolve` : la racine du banc et l'adresse du nom, comme plus haut.

La capture affiche :

```console
api.lab.test
h2
http/1.1
```

Le nom demandé et la liste ALPN se lisent sans aucune clé.

## Idée reçue

« Le nom du site est chiffré en HTTPS, seule l'adresse IP est visible. » Le chemin et les
en-têtes sont chiffrés, mais le SNI du `ClientHello` est en clair, comme la capture le
montre. Un pare-feu peut donc filtrer HTTPS par nom de domaine sans rien déchiffrer. Seul
ECH, quand client et serveur le prennent en charge, cache ce nom.

## Relances probables

- **Que se passe-t-il quand le client se connecte par adresse IP ?** Il n'envoie pas de
  SNI, puisqu'une adresse y est interdite, et le serveur présente son certificat par
  défaut. La vérification passe seulement si le SAN contient cette adresse, comme
  `IP Address:10.8.0.1` sur le banc.
- **Un certificat joker `*.lab.test` couvre-t-il `lab.test` ?** Non : le joker remplace
  exactement une étiquette, il faut ajouter `lab.test` au SAN.
- **Pourquoi la chaîne est-elle valide alors que curl refuse ?** Parce que la validation a
  deux étapes, la chaîne de signatures puis le nom, voir [[tls-chaine-confiance]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc6066.html#section-3 — RFC 6066, section 3 « Server Name Indication » : l'extension server_name porte un nom DNS complet, les adresses IP littérales y sont interdites.
- #link https://www.rfc-editor.org/rfc/rfc9525.html#section-6.3 — RFC 9525, section 6.3 « Matching the DNS Domain Name Portion » : le joker n'est admis que comme étiquette la plus à gauche et ne remplace qu'une étiquette.
- #link https://www.rfc-editor.org/rfc/rfc9525.html#appendix-A — RFC 9525, annexe A « Changes from RFC 6125 » : il n'est plus valide d'utiliser le CN (CN-ID) pour la vérification.
- #link https://www.rfc-editor.org/rfc/rfc9849.html#section-1 — RFC 9849, TLS Encrypted Client Hello, section 1 : le ClientHello intérieur chiffré et le ClientHello extérieur en clair.
- #link https://www.rfc-editor.org/rfc/rfc9848.html — RFC 9848 : annonce de la configuration ECH dans les enregistrements DNS SVCB et HTTPS.
- #link https://docs.openssl.org/3.0/man1/openssl-s_client/ — Manuel d'openssl-s_client : `-servername` fixe le SNI, `-noservername` le supprime.
- #link https://www.tcpdump.org/manpages/tcpdump.1.html — Manuel de tcpdump : options `-i`, `-n`, `-A` et `-c`.
