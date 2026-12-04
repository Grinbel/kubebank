---
id: dns-ttl-cache
titre: "Tu as changé un enregistrement DNS il y a dix minutes et certains clients voient encore l'ancienne valeur : pourquoi ?"
niveau: 2
tags: [dns, ttl, cache, migration]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury attend le mot TTL, mais surtout le mécanisme : chaque cache garde la réponse
pendant la durée reçue, et personne ne le prévient d'un changement. Il veut aussi entendre
parler du cache négatif, qui piège les créations de noms, et du geste préventif qui
consiste à baisser le TTL avant une bascule. La réponse qui inquiète : « il faut attendre
la propagation DNS », comme si les changements se diffusaient d'un serveur à l'autre.

## Réponse en 30 secondes

Rien ne se propage : le serveur qui fait autorité sert la nouvelle valeur tout de suite,
mais chaque résolveur qui avait l'ancienne la garde jusqu'à la fin de son TTL, la durée de
vie fixée par la zone. Si le TTL était d'une heure, certains clients verront l'ancienne
valeur pendant une heure au plus. Les réponses négatives sont aussi mises en cache : un nom
demandé avant sa création reste « inexistant » pendant le minimum du TTL du SOA et de son
dernier champ. Pour une bascule prévue, on baisse le TTL au moins un ancien TTL à l'avance,
on bascule, puis on le remonte. En urgence, on peut vider le cache des résolveurs que l'on
contrôle, jamais celui des autres.

## Comprendre

Sur le banc du chapitre, la zone `example.test` a un TTL de 300 secondes, et son SOA se
termine par 60. Le client demande `www.example.test`, qui vaut 10.7.0.80, et
`neuf.example.test`, qui n'existe pas encore. Puis la zone change : `www` passe à 10.7.0.81
et `neuf` est créé. Vingt secondes plus tard, le serveur qui fait autorité donne les
nouvelles valeurs, mais le récursif répond encore 10.7.0.80 avec un TTL de 280, et
NXDOMAIN pour `neuf` avec 40 secondes restantes.

```diagram
type: sequence
caption: Le récursif ne redemande rien tant que le TTL court. La zone a changé à la deuxième étape, mais le client ne le voit qu'à l'expiration de chaque entrée.
actors: [client, récursif, autoritaire]
steps:
  - "client -> récursif: www ? neuf ?"
  - "récursif -> autoritaire: www ? neuf ?"
  - "autoritaire --> récursif: 10.7.0.80 TTL 300 ; NXDOMAIN, SOA 60"
  - "note autoritaire: la zone change : www .81, neuf créé"
  - == 20 secondes plus tard ==
  - "client -> récursif: www ? neuf ?"
  - "récursif --> client: 10.7.0.80 TTL 280 ; NXDOMAIN TTL 40"
  - == 62 secondes après la première question ==
  - "récursif => autoritaire: neuf ? (cache négatif expiré)"
  - "récursif --> client: neuf 10.7.0.90 ; www toujours .80"
```

Le TTL, « time to live », est un nombre de secondes attaché à chaque enregistrement. Un
résolveur qui reçoit une réponse la garde ce temps-là, en décomptant, et la sert sans
recontacter personne. Le serveur qui fait autorité n'a aucun moyen de rappeler une réponse
déjà distribuée. C'est ce qui rend le DNS si peu coûteux, et c'est aussi ce qui rend un
changement lent : le temps de bascule est fixé par le TTL d'avant le changement, pas par
celui d'après.

Les réponses négatives suivent la même règle, décrite par la RFC 2308. Le serveur joint à
son NXDOMAIN le SOA de la zone, et la durée du cache négatif est le minimum entre le TTL de
ce SOA et son dernier champ, appelé MINIMUM pour des raisons historiques. Sur le banc, c'est
le minimum de 300 et de 60, soit 60 secondes. Ce piège frappe les déploiements : un
script qui teste un nom avant de le créer empoisonne le cache de son propre résolveur.
Unbound plafonne en plus ce cache négatif à une heure, par son option
`cache-max-negative-ttl`.

Plusieurs caches s'empilent. Le navigateur, le résolveur local du poste, le récursif de
l'entreprise et parfois un transitaire ont chacun le leur. Chaque étage reçoit le TTL
restant, pas le TTL d'origine, donc l'ensemble ne dépasse pas le TTL de la zone, sauf si un
résolveur impose une durée minimale de cache, comme le permet l'option `cache-min-ttl`
d'Unbound, ou sert des données expirées quand l'autoritaire ne répond plus, comme le décrit
la RFC 8767.

Le plan de bascule découle de ce mécanisme. Un jour avant, ou au moins un ancien TTL
avant, on baisse le TTL de l'enregistrement à 60 ou 300 secondes. Quand l'ancien TTL est
écoulé, plus aucun cache ne détient l'ancienne valeur avec une longue durée. On bascule :
le changement est vu en une minute ou cinq. On garde l'ancienne cible en service pendant ce
délai, puis on remonte le TTL. Les enregistrements NS de la zone parente ont leurs propres
TTL, souvent de deux jours : voir [[dns-migration]].

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre, pour partir d'un cache vide. Remplis
le cache avec une réponse positive et une réponse négative.

```bash
sudo ip netns exec ch07-cli dig +noall +answer www.example.test
sudo ip netns exec ch07-cli dig neuf.example.test +noall +comments +authority
```

- `+noall` : masque toute la sortie ; `+answer` réaffiche la réponse.
- `+comments` : réaffiche l'en-tête, avec le statut.
- `+authority` : réaffiche la section d'autorité, qui porte le SOA d'une réponse négative.

```console
www.example.test.	300	IN	A	10.7.0.80
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: 46367
[…]
example.test.		60	IN	SOA	ns1.example.test. hostmaster.example.test. 2026120401 3600 600 1209600 60
```

Modifie la zone sur le serveur qui fait autorité, puis demande à NSD de la relire.

```bash
echo 'neuf  IN A     10.7.0.90' | sudo tee -a /run/banc-dns/example.zone
sudo sed -i 's/^www   IN A     10.7.0.80/www   IN A     10.7.0.81/' /run/banc-dns/example.zone
sudo kill -HUP "$(cat /run/banc-dns/auth/nsd.pid)"
```

- `tee -a` : `-a` ajoute la ligne à la fin du fichier au lieu de l'écraser.
- `sed -i` : `-i` modifie le fichier sur place ; l'expression remplace l'adresse de `www`.
- `kill -HUP` : `-HUP` envoie le signal SIGHUP, qui fait relire ses zones à NSD.

Une vingtaine de secondes plus tard, compare l'autoritaire et le récursif. Prédis les TTL.

```bash
sudo ip netns exec ch07-cli dig +noall +answer @10.7.0.3 www.example.test neuf.example.test
sudo ip netns exec ch07-cli dig +noall +answer www.example.test
sudo ip netns exec ch07-cli dig neuf.example.test +noall +comments +authority
```

- `@10.7.0.3` : interroge directement le serveur de la zone ; `dig` accepte plusieurs noms.

```console
www.example.test.	300	IN	A	10.7.0.81
neuf.example.test.	300	IN	A	10.7.0.90
www.example.test.	280	IN	A	10.7.0.80
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: 48531
[…]
example.test.		40	IN	SOA	ns1.example.test. hostmaster.example.test. 2026120401 3600 600 1209600 60
```

Attends une quarantaine de secondes de plus, et redemande.

```bash
sudo ip netns exec ch07-cli dig +noall +answer neuf.example.test
sudo ip netns exec ch07-cli dig +noall +answer www.example.test
```

```console
neuf.example.test.	300	IN	A	10.7.0.90
www.example.test.	238	IN	A	10.7.0.80
```

Le cache négatif a expiré, le positif court encore pour quatre minutes. Sur un résolveur
que tu contrôles, tu peux vider l'entrée.

```bash
sudo ip netns exec ch07-rec unbound-control -c /run/banc-dns/rec/unbound.conf flush www.example.test
sudo ip netns exec ch07-cli dig +noall +answer www.example.test
```

- `unbound-control -c` : `-c` désigne le fichier de configuration du récursif, qui dit où
  trouver sa socket de contrôle.
- `flush` : retire de son cache les données de ce nom.

```console
ok
www.example.test.	300	IN	A	10.7.0.81
```

## Idée reçue

« Il faut attendre 24 à 48 heures de propagation DNS. » Le DNS ne propage rien : les
résolveurs oublient. La durée réelle est le TTL de l'ancien enregistrement, qui peut être
de cinq minutes. Les 48 heures viennent des TTL de deux jours que portent souvent les
enregistrements NS des domaines de premier niveau, qui ne concernent qu'un changement de
serveurs de noms.

## Relances probables

- **Mettre un TTL de zéro, est-ce une bonne idée ?** Cela supprime le cache, donc chaque
  connexion paie une résolution complète et charge les autoritaires ; et certains
  résolveurs imposent un minimum. On garde un TTL court pendant les bascules, pas en
  permanence.
- **Comment vérifier que la nouvelle valeur est en place partout ?** Interroger chaque
  autoritaire avec `@` et `+norecurse`, puis lire le TTL restant sur les récursifs.
- **Et le cache de l'application ?** Certains programmes gardent leurs propres résultats,
  avec leurs propres durées ; une application qui ne résout le nom qu'au démarrage ignore
  tout TTL et ne voit le changement qu'au redémarrage.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc2308.html#section-5 — RFC 2308, section 5 « Caching Negative Answers » : la durée du cache négatif est le minimum du champ MINIMUM du SOA et du TTL du SOA.
- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-3.2.1 — RFC 1035, section 3.2.1 : le TTL est le nombre de secondes pendant lequel un enregistrement peut être gardé en cache.
- #link https://www.rfc-editor.org/rfc/rfc8767.html#section-4 — RFC 8767, section 4 : servir des données expirées quand les autoritaires sont injoignables.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound.conf.html#unbound-conf-cache-max-negative-ttl — unbound.conf(5), `cache-max-negative-ttl` : plafond du cache négatif, 3600 secondes par défaut ; `cache-min-ttl` sur la même page impose une durée minimale.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound-control.html — unbound-control(8) : la commande `flush` retire un nom du cache.
- #link https://nsd.docs.nlnetlabs.nl/en/latest/manpages/nsd.html — nsd(8), section des signaux : SIGHUP rouvre le journal et met à jour les zones, ce que le banc confirme en servant aussitôt la nouvelle valeur.
