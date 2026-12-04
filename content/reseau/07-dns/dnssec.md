---
id: dns-dnssec
titre: "Que prouve DNSSEC, et contre quoi ne te protège-t-il pas ?"
niveau: 4
tags: [dns, dnssec, securite, signature]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut la chaîne de confiance expliquée par ses enregistrements, DNSKEY, RRSIG et DS,
et la limite exacte du mécanisme. Il attend aussi le symptôme d'une signature cassée côté
client. La réponse qui inquiète : « DNSSEC chiffre le DNS », ou l'idée qu'un domaine signé
empêche l'espionnage des requêtes.

## Réponse en 30 secondes

DNSSEC prouve l'origine et l'intégrité des réponses : chaque ensemble d'enregistrements est
signé par la clé de la zone, publiée en DNSKEY, et la signature voyage dans un RRSIG. La
zone parente publie un DS, l'empreinte de la clé de la zone fille, et le signe à son tour.
Le résolveur qui valide remonte ainsi jusqu'à la clé de la racine, qu'il connaît d'avance :
c'est la chaîne de confiance. Une réponse falsifiée ou modifiée est rejetée, et le client
reçoit SERVFAIL. DNSSEC ne chiffre rien : les noms demandés circulent en clair. Il ne
protège pas non plus le dernier tronçon entre le poste et le résolveur, ni contre le déni
de service.

## Comprendre

Sur le banc du chapitre, on signe les trois zones, racine, `test.` et `example.test`, et on
donne au récursif l'empreinte de la clé de notre racine comme ancre de confiance. La
réponse pour `www.example.test` porte alors le drapeau `ad`, « authenticated data », et un
RRSIG. On modifie ensuite l'adresse de `www` dans la zone signée, sans re-signer : le
récursif répond SERVFAIL, alors que le serveur de la zone sert sans broncher la valeur
modifiée.

```diagram
type: blocks
caption: Chaque zone signe ses données avec sa propre clé ; la parente signe l'empreinte de cette clé, le DS. Le résolveur remonte jusqu'à l'ancre de confiance de la racine.
nodes:
  - {id: ancre, label: "ancre de confiance", sub: "DS de la racine, côté résolveur", at: [1, 1], style: ext}
  - {id: racine, label: "zone .", sub: "DNSKEY ; signe DS de test.", at: [2, 1]}
  - {id: tld, label: "zone test.", sub: "DNSKEY ; signe DS d'example.test", at: [3, 1]}
  - {id: ex, label: "zone example.test", sub: "DNSKEY ; un RRSIG par ensemble", at: [3, 2]}
  - {id: www, label: "www A 10.7.0.80", sub: "RRSIG A 13 … 26352", at: [2, 2], style: accent}
edges:
  - ancre -> racine: authentifie
  - racine -> tld: DS
  - tld -> ex: DS
  - ex -> www: signe
```

Trois types d'enregistrements font le travail. DNSKEY publie les clés publiques de la zone.
On en a en général deux : une clé de signature de clés, la KSK, de drapeau 257, qui ne
signe que l'ensemble des DNSKEY, et une clé de signature de zone, la ZSK, de drapeau 256,
qui signe tout le reste. RRSIG est la signature d'un ensemble d'enregistrements de même nom
et de même type ; elle porte l'algorithme, ici 13 pour ECDSA P-256 avec SHA-256, des dates
de début et de fin de validité, et l'identifiant de la clé qui a signé. DS, « delegation
signer », publié par la parente, est l'empreinte de la KSK de la fille : c'est le maillon
entre deux zones.

Le résolveur qui valide part de la réponse, vérifie le RRSIG avec la ZSK, vérifie l'ensemble
DNSKEY avec la KSK, compare la KSK au DS de la parente, puis recommence un niveau plus haut
jusqu'à l'ancre. Si un maillon casse, la réponse est dite bogus et le résolveur renvoie
SERVFAIL. Il ne renvoie pas la donnée sans le drapeau `ad`, parce qu'un attaquant
choisirait évidemment ce cas. L'absence d'un nom se prouve aussi, par des enregistrements
NSEC ou NSEC3 signés qui encadrent le trou.

Les limites sont aussi importantes que les garanties. DNSSEC ne chiffre pas : la RFC 4033
le dit, il n'apporte ni confidentialité ni contrôle d'accès, et ne protège pas contre le
déni de service. Les requêtes se lisent toujours en clair sur le réseau ; DoT et DoH
traitent ce problème : voir [[dns-doh-dot]]. Ensuite, la validation a lieu en général sur
le récursif. Le poste qui reçoit `ad` fait confiance au récursif et au chemin qui l'y relie,
ce que la RFC 4033 appelle le problème du dernier tronçon. Enfin, DNSSEC prouve que la
réponse est celle de la zone, pas que la zone est juste : une erreur de l'administrateur est
signée comme le reste.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre. Dans `/run/banc-dns`, génère deux
clés pour `example.test` et signe sa zone.

```bash
cd /run/banc-dns
sudo dnssec-keygen -K . -a ECDSAP256SHA256 -f KSK example.test
sudo dnssec-keygen -K . -a ECDSAP256SHA256 example.test
sudo dnssec-signzone -S -K . -o example.test example.zone
```

- `-K .` : lit et écrit les clés dans le dossier courant.
- `-a ECDSAP256SHA256` : l'algorithme, ECDSA sur la courbe P-256 avec SHA-256, numéro 13.
- `-f KSK` : marque la clé comme clé de signature de clés, drapeau 257.
- `-S` : signature automatique avec les clés trouvées, publiées en DNSKEY dans la zone.
- `-o example.test` : le nom de la zone, son origine.

```console
Kexample.test.+013+21777
Kexample.test.+013+26352
[…]
Zone fully signed:
Algorithm: ECDSAP256SHA256: KSKs: 1 active, 0 stand-by, 0 revoked
                            ZSKs: 1 active, 0 stand-by, 0 revoked
example.zone.signed
```

La signature a aussi écrit `dsset-example.test.`, le DS à publier chez la parente. Ajoute-le
à la zone `test.`, signe-la, puis fais de même pour la racine.

```bash
sudo sh -c 'cat dsset-example.test. >> test.zone'
sudo dnssec-keygen -K . -a ECDSAP256SHA256 -f KSK test.
sudo dnssec-keygen -K . -a ECDSAP256SHA256 test.
sudo dnssec-signzone -S -K . -o test. test.zone > /dev/null
sudo sh -c 'cat dsset-test. >> racine.zone'
sudo dnssec-keygen -K . -a ECDSAP256SHA256 -f KSK .
sudo dnssec-keygen -K . -a ECDSAP256SHA256 .
sudo dnssec-signzone -S -K . -o . racine.zone > /dev/null
```

- `sh -c` : `-c` exécute la redirection `>>` avec les droits root.

Fais servir les zones signées par les trois NSD, puis active la validation sur Unbound, avec
le DS de la racine comme ancre de confiance.

```bash
for m in racine tld auth; do sudo sed -i 's/zonefile: "\([a-z]*\)\.zone"/zonefile: "\1.zone.signed"/' $m/nsd.conf; sudo kill $(cat $m/nsd.pid); done
for m in racine tld auth; do sudo ip netns exec ch07-$m nsd -c /run/banc-dns/$m/nsd.conf; done
sudo sed -i 's/module-config: "iterator"/module-config: "validator iterator"\n  trust-anchor-file: "\/run\/banc-dns\/dsset-."/' rec/unbound.conf
sudo kill $(cat rec/unbound.pid)
sudo ip netns exec ch07-rec unbound -c /run/banc-dns/rec/unbound.conf
```

- `sed -i` : `-i` modifie le fichier sur place ; la première expression fait lire le fichier
  `.signed`, la seconde ajoute le module de validation et l'ancre.
- `nsd -c` et `unbound -c` : `-c` désigne le fichier de configuration.

Prédis les drapeaux de la réponse.

```bash
sudo ip netns exec ch07-cli dig www.example.test +dnssec
```

- `+dnssec` : pose le bit DO, qui demande les signatures avec la réponse.

```console
;; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 59886
;; flags: qr rd ra ad; QUERY: 1, ANSWER: 2, AUTHORITY: 0, ADDITIONAL: 1

;; OPT PSEUDOSECTION:
; EDNS: version: 0, flags: do; udp: 1232
[…]
;; ANSWER SECTION:
www.example.test.	300	IN	A	10.7.0.80
www.example.test.	300	IN	RRSIG	A 13 3 300 20270103015323 20261204015323 26352 example.test. Q2MmGoPuN7rXFZ7L4VcfSL2AACKakj/pe1fqqgvYdaAhTJXEMxUtOzCy 7zNr4pBS+UVjdf7JDOkUfuqGMFugwQ==
```

Le RRSIG a été produit par la clé 26352, la ZSK, et vaut un mois. Falsifie maintenant
l'adresse dans la zone signée, sans re-signer, relance le NSD et vide le cache du récursif.

```bash
sudo grep -n "10.7.0.80" example.zone.signed
sudo sed -i '/^www.example.test.*IN A/s/10.7.0.80/10.7.0.66/' example.zone.signed
sudo kill $(cat auth/nsd.pid)
sudo ip netns exec ch07-auth nsd -c /run/banc-dns/auth/nsd.conf
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf flush_zone example.test
```

- `grep -n` : `-n` affiche le numéro de ligne de chaque occurrence ; la ligne 21 est l'apex,
  l'autre est `www`. Le numéro varie d'une signature à l'autre.
- `sed -i '/^www.example.test.*IN A/s/…/…/'` : `-i` modifie sur place ; l'adresse
  `/^www…IN A/` limite le remplacement à la ligne du A de `www`.
- `unbound-control -c` : `-c` désigne la configuration ; `flush_zone` vide le cache de la zone.

```console
21:			300	A	10.7.0.80
89:www.example.test.	300	IN A	10.7.0.80
ok removed 5 rrsets, 2 messages and 1 key entries
```

Prédis la réponse du récursif, puis la même sans validation.

```bash
sudo ip netns exec ch07-cli dig www.example.test
sudo ip netns exec ch07-cli dig www.example.test +cd +noall +answer +comments
sudo ip netns exec ch07-cli dig @10.7.0.3 www.example.test +norecurse +short
```

- `+cd` : pose le bit CD, « checking disabled », qui demande au récursif de ne pas valider.
- `+noall`, `+answer`, `+comments` : n'affichent que l'en-tête et la réponse.
- `@10.7.0.3` et `+norecurse` : interrogent directement le serveur de la zone.

```console
;; ->>HEADER<<- opcode: QUERY, status: SERVFAIL, id: 25300
;; flags: qr rd ra; QUERY: 1, ANSWER: 0, AUTHORITY: 0, ADDITIONAL: 1
[…]
;; flags: qr rd ra cd; QUERY: 1, ANSWER: 1, AUTHORITY: 0, ADDITIONAL: 1
[…]
www.example.test.	60	IN	A	10.7.0.66
10.7.0.66
```

Le serveur de la zone sert la valeur falsifiée ; le récursif qui valide la refuse, et ne la
livre que si on lui demande de ne pas vérifier. Relance `sudo ./banc-dns.sh` pour revenir à
des zones non signées.

## Idée reçue

« Mon domaine est signé, donc les requêtes de mes utilisateurs sont protégées. » DNSSEC
signe les réponses, il ne les chiffre pas : un observateur sur le réseau lit toujours les
noms demandés, comme une capture le montre en clair, RRSIG compris. Et l'utilisateur dont
le résolveur ne valide pas ne bénéficie de rien. La confidentialité est le rôle de DoT et de
DoH, l'authenticité celui de DNSSEC.

## Relances probables

- **Pourquoi deux clés, KSK et ZSK ?** La ZSK signe souvent et change sans toucher à la
  parente ; seule la KSK est liée au DS, dont le changement passe par le registre.
- **Que se passe-t-il quand une signature expire ?** Les RRSIG portent une date de fin, ici
  un mois : une zone qui n'est plus re-signée devient bogus et tous les résolveurs qui
  valident renvoient SERVFAIL.
- **Que faire du DS lors d'un changement d'hébergeur DNS ?** Le retirer avant la bascule, ou
  préparer les nouvelles clés chez les deux : voir [[dns-migration]].

## Ce qui distingue une réponse senior

Un senior parle d'exploitation, pas de cryptographie. La plupart des pannes DNSSEC sont des
signatures expirées ou un DS qui ne correspond plus à la clé après un changement de
fournisseur, et elles se manifestent par un SERVFAIL massif chez les seuls utilisateurs de
résolveurs qui valident. Il sait les diagnostiquer avec `+cd`, il automatise la re-signature
et la supervision des dates d'expiration, et il traite le retrait du DS comme la première
étape de toute migration. Il sait aussi que le dernier tronçon reste ouvert si le poste
fait confiance à un récursif distant sans canal chiffré.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4033.html#section-4 — RFC 4033, section 4 « Services Not Provided by DNS Security » : ni confidentialité, ni contrôle d'accès, ni protection contre le déni de service.
- #link https://www.rfc-editor.org/rfc/rfc4033.html#section-5 — RFC 4033, section 5 : la question du dernier tronçon entre le résolveur qui valide et le poste.
- #link https://www.rfc-editor.org/rfc/rfc4034.html#section-2.1.1 — RFC 4034, section 2.1.1 : les drapeaux de DNSKEY, dont le bit SEP qui donne 257 pour une clé de signature de clés.
- #link https://www.rfc-editor.org/rfc/rfc4034.html#section-5 — RFC 4034, section 5 « The DS Resource Record » : l'empreinte de la clé de la zone fille, publiée par la parente.
- #link https://www.rfc-editor.org/rfc/rfc4035.html#section-5 — RFC 4035, section 5 « Authenticating DNS Responses » : l'authentification par le résolveur, de l'ancre de confiance jusqu'à la réponse.
- #link https://www.rfc-editor.org/rfc/rfc4035.html#section-4.3 — RFC 4035, section 4.3 : les états secure, insecure, bogus et indeterminate d'une donnée.
- #link https://www.iana.org/assignments/dns-sec-alg-numbers — IANA, « DNS Security Algorithm Numbers » : l'algorithme 13, ECDSAP256SHA256, recommandé pour signer, et dont l'implémentation est obligatoire pour valider ; depuis la RFC 9904 de novembre 2025, ces recommandations vivent dans ce registre.
- #link https://www.rfc-editor.org/rfc/rfc9904.html — RFC 9904 : remplace la RFC 8624 et transfère les recommandations d'algorithmes DNSSEC dans les registres de l'IANA.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound.conf.html#unbound-conf-trust-anchor-file — unbound.conf(5), `trust-anchor-file` : fichier d'ancres de confiance au format DS ou DNSKEY.
