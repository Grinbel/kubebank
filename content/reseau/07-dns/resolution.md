---
id: dns-resolution
titre: "Que se passe-t-il, côté DNS, quand tu tapes un nom dans un navigateur ?"
niveau: 1
tags: [dns, resolution, recursif, cache]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut entendre les rôles distincts : le programme, le résolveur local, le résolveur
récursif et les serveurs qui font autorité, de la racine jusqu'à la zone. Il attend aussi
le mot cache et la raison pour laquelle la deuxième requête est instantanée. La réponse qui
inquiète : « le navigateur demande au serveur DNS, qui répond », comme s'il n'existait qu'un
seul serveur qui sait tout.

## Réponse en 30 secondes

Le navigateur appelle la bibliothèque système, qui consulte d'abord le fichier
`/etc/hosts`, puis envoie une question récursive au résolveur configuré. Récursive veut dire
« donne-moi la réponse finale ». Si le résolveur ne l'a pas en cache, il interroge la
racine, qui le renvoie vers les serveurs du domaine de premier niveau, qui le renvoient
vers les serveurs de la zone. Seuls ces derniers font autorité sur le nom et donnent
l'adresse. Le résolveur garde chaque réponse en cache pendant sa durée de vie, le TTL, et
renvoie l'adresse au navigateur. La requête suivante pour le même nom ne quitte pas le
résolveur.

## Comprendre

Sur le banc du chapitre, le client `ch07-cli` demande `mail.example.test` au résolveur
récursif Unbound, 10.7.0.53, qui vient de démarrer et dont le cache est vide. Une capture
sur l'interface du résolveur montre cinq échanges, en un peu plus d'une milliseconde.

```diagram
type: sequence
caption: Une seule question du client déclenche trois questions du récursif, une par niveau de la hiérarchie. La deuxième question identique est servie par le cache.
actors: [client, récursif, racine, test., example.test]
steps:
  - "client => récursif: A mail.example.test ? (RD)"
  - "récursif -> racine: NS . ?"
  - "racine --> récursif: a.root.test, 10.7.0.1"
  - "récursif -> racine: A test. ?"
  - "racine --> récursif: renvoi : NS ns1.nic.test"
  - "récursif -> test.: A example.test. ?"
  - "test. --> récursif: renvoi : NS ns1.example.test"
  - "récursif -> example.test: A mail.example.test ?"
  - "example.test --> récursif: 10.7.0.25 (aa)"
  - "récursif --> client: 10.7.0.25, TTL 300"
  - == même question, juste après ==
  - "récursif --> client: 10.7.0.25, depuis le cache"
```

Le client pose une question récursive : il met à 1 le bit RD, pour « recursion desired »,
et attend une réponse finale. Le récursif, lui, pose des questions itératives. Chaque
serveur ne répond que de ce qu'il connaît. La racine ne sait rien de `mail.example.test`,
mais elle sait quels serveurs gèrent `test.` : elle renvoie un renvoi, une réponse sans
section de réponse, avec dans la section d'autorité les enregistrements NS du niveau
inférieur et leur adresse. Le récursif recommence un cran plus bas, jusqu'au serveur qui
fait autorité pour `example.test`. Celui-ci répond avec le drapeau `aa`, pour
« authoritative answer ».

Le point de départ est fixe : le récursif connaît l'adresse des serveurs racine par un
fichier livré avec lui, les « root hints ». Sur Internet, ce sont les treize noms
`a.root-servers.net` à `m.root-servers.net`. Sur le banc, c'est `a.root.test`, 10.7.0.1.

La capture montre un détail moderne. Le récursif demande `A test.` à la racine et
`A example.test.` au serveur de `test.`, jamais le nom complet. C'est la minimisation de
QNAME, décrite par la RFC 9156 : chaque serveur ne reçoit que la partie du nom dont il a
besoin pour faire son renvoi, donc la racine ignore quel site tu visites.

Le cache explique pourquoi le DNS tient la charge. Le récursif garde chaque réponse,
renvois compris, pendant le TTL indiqué par la zone. Le renvoi vers `test.` vaut deux
jours, la réponse finale cinq minutes. La deuxième question est servie en 0 ms sans aucun
paquet vers l'extérieur, et une question sur un autre nom de `example.test` sauterait
directement au dernier serveur.

Entre le navigateur et le récursif, il existe souvent un étage de plus. Sur un poste Ubuntu,
la bibliothèque C parle au résolveur local systemd-resolved, à 127.0.0.53, qui transmet au
récursif de la box ou de l'entreprise : voir [[dns-resolv-conf]]. Le navigateur lui-même
garde un petit cache, et peut parler en DoH à un résolveur de son choix. La chaîne
interactive « Du nom à l'adresse », dans la page Chaînes du domaine, déroule ce trajet
complet et ses pannes.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre, avec `sudo ./banc-dns.sh`, pour
partir d'un cache vide. Lance d'abord une capture sur l'interface du récursif, dans un
second terminal. Prédis le nombre de questions que le récursif va poser.

```bash
sudo ip netns exec ch07-rec tcpdump -ni eth0 -c 20 udp port 53
```

- `ip netns exec ch07-rec` : exécute la commande dans le netns du récursif.
- `-ni` : réunit deux options, `-n`, qui n'essaie pas de traduire les adresses en noms, et
  `-i eth0`, qui écoute l'interface `eth0`.
- `-c 20` : s'arrête après vingt paquets.
- `udp port 53` : ne garde que le DNS sur UDP.

Dans le premier terminal, pose deux fois la même question.

```bash
sudo ip netns exec ch07-cli dig mail.example.test +noall +answer +stats
sudo ip netns exec ch07-cli dig mail.example.test +noall +answer +stats
```

- `+noall` : masque toutes les sections de la sortie.
- `+answer` : réaffiche la section de réponse.
- `+stats` : réaffiche les statistiques, dont la durée de la requête.

```console
mail.example.test.	300	IN	A	10.7.0.25
;; Query time: 0 msec
[…]
mail.example.test.	300	IN	A	10.7.0.25
;; Query time: 0 msec
```

Vu du client, rien ne distingue les deux réponses. La capture, elle, montre la différence.

```console
03:41:26.494734 IP 10.7.0.100.60608 > 10.7.0.53.53: 12724+ [1au] A? mail.example.test. (58)
03:41:26.494866 IP 10.7.0.53.13114 > 10.7.0.1.53: 392% [1au] NS? . (28)
03:41:26.495033 IP 10.7.0.1.53 > 10.7.0.53.13114: 392*- 1/0/2 NS a.root.test. (68)
03:41:26.495082 IP 10.7.0.53.17797 > 10.7.0.1.53: 43330% [1au] A? test. (33)
03:41:26.495105 IP 10.7.0.1.53 > 10.7.0.53.17797: 43330- 0/1/2 (71)
03:41:26.495148 IP 10.7.0.53.41562 > 10.7.0.2.53: 26196% [1au] A? example.test. (41)
03:41:26.495439 IP 10.7.0.2.53 > 10.7.0.53.41562: 26196- 0/1/2 (75)
03:41:26.495488 IP 10.7.0.53.35038 > 10.7.0.3.53: 27428% [1au] A? mail.example.test. (46)
03:41:26.495816 IP 10.7.0.3.53 > 10.7.0.53.35038: 27428*- 1/1/2 A 10.7.0.25 (96)
03:41:26.495838 IP 10.7.0.53.53 > 10.7.0.100.60608: 12724 1/0/1 A 10.7.0.25 (62)
03:41:26.523916 IP 10.7.0.100.39604 > 10.7.0.53.53: 64253+ [1au] A? mail.example.test. (58)
03:41:26.523970 IP 10.7.0.53.53 > 10.7.0.100.39604: 64253 1/0/1 A 10.7.0.25 (62)
```

Le `+` après l'identifiant marque le bit RD de la question du client. Les renvois arrivent
avec `0/1/2` : zéro réponse, un enregistrement d'autorité, deux additionnels. L'étoile de
la réponse de 10.7.0.3 marque le drapeau `aa`. La deuxième question repart aussitôt, sans
aucun échange vers les serveurs.

Le même parcours se voit sans capture avec `dig +trace`, qui joue lui-même le rôle du
récursif.

```bash
sudo ip netns exec ch07-cli dig +trace www.example.test
```

- `+trace` : `dig` part de la racine et suit les renvois un par un, en affichant chaque
  étape et le serveur qui l'a donnée.

```console
.			86400	IN	NS	a.root.test.
;; Received 68 bytes from 10.7.0.53#53(10.7.0.53) in 17 ms

test.			172800	IN	NS	ns1.nic.test.
;; Received 83 bytes from 10.7.0.1#53(a.root.test) in 0 ms

example.test.		172800	IN	NS	ns1.example.test.
;; Received 79 bytes from 10.7.0.2#53(ns1.nic.test) in 0 ms

www.example.test.	300	IN	A	10.7.0.80
example.test.		300	IN	NS	ns1.example.test.
;; Received 95 bytes from 10.7.0.3#53(ns1.example.test) in 0 ms
```

## Idée reçue

« Le serveur DNS de mon FAI connaît toutes les adresses. » Il n'en connaît aucune par
avance. C'est un récursif : il ne fait autorité sur rien, il sait seulement où commencer,
la racine, et il garde en cache ce qu'il a appris. Les seuls serveurs qui savent vraiment
sont les autoritaires de chaque zone, et chacun ne sait que sa zone.

## Relances probables

- **Pourquoi la racine ne répond-elle pas directement ?** Parce qu'elle ne contient que les
  délégations des domaines de premier niveau. Chaque niveau délègue au suivant, ce qui
  répartit la charge et l'administration : voir [[dns-delegation]].
- **Combien de temps la réponse reste-t-elle en cache ?** Le TTL fixé par la zone, ici 300
  secondes, décompté dans chaque cache : voir [[dns-ttl-cache]].
- **Comment lire tous ces drapeaux ?** `qr`, `aa`, `rd`, `ra` et les sections se lisent dans
  [[dns-dig]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-4.3.1 — RFC 1034, section 4.3.1 « Queries and responses » : les modes récursif et itératif, et le bit RD qui demande la récursion.
- #link https://www.rfc-editor.org/rfc/rfc1034.html#section-5.3.3 — RFC 1034, section 5.3.3 « Algorithm » : le résolveur part des serveurs les plus proches qu'il connaît, suit les renvois et met les réponses en cache.
- #link https://www.rfc-editor.org/rfc/rfc9156.html#section-2 — RFC 9156, section 2 « Description of QNAME Minimisation » : n'envoyer à chaque serveur que le nom raccourci à un label de plus que la zone qu'il gère.
- #link https://www.iana.org/domains/root/servers — IANA, Root Servers : les treize serveurs racine, de a à m.root-servers.net.
- #link https://www.rfc-editor.org/rfc/rfc6761.html#section-6.2 — RFC 6761, section 6.2 : le domaine `test.` est réservé aux essais, ce qui permet au banc de monter sa propre hiérarchie.
