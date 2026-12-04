---
id: dns-udp-tcp
titre: "Le DNS passe-t-il par UDP ou par TCP, et que se passe-t-il quand la réponse est trop grosse ?"
niveau: 3
tags: [dns, udp, tcp, edns]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury teste une idée fausse tenace, « le DNS, c'est UDP 53 », qui fait encore ouvrir des
pare-feu en UDP seulement. Il attend le mécanisme de troncature, le rôle d'EDNS et une
taille chiffrée avec sa raison. La réponse qui inquiète : « TCP ne sert qu'aux transferts de
zone ».

## Réponse en 30 secondes

Le DNS utilise UDP par défaut, et TCP quand la réponse ne tient pas. À l'origine, une
réponse UDP était limitée à 512 octets. EDNS, une extension, permet au client d'annoncer
une taille plus grande ; depuis 2020, clients et serveurs annoncent en général 1232 octets,
pour qu'une réponse tienne dans un seul paquet IPv6 sans fragmentation. Une réponse plus
grande est envoyée tronquée, avec le drapeau TC, et le client repose la question en TCP.
Le support de TCP est obligatoire pour tout serveur depuis la RFC 7766, et c'est une bonne
pratique opérationnelle depuis la RFC 9210. Un pare-feu qui bloque TCP 53 casse donc les
grosses réponses, souvent celles de DNSSEC.

## Comprendre

Sur le banc du chapitre, on ajoute à la zone `example.test` un enregistrement TXT de
six chaînes de 240 caractères. La réponse complète fait 1538 octets. Interrogé en UDP, le
serveur NSD renvoie un message de 46 octets, sans réponse, avec le drapeau `tc` ; `dig`
recommence alors en TCP et obtient les 1538 octets.

```diagram
type: sequence
caption: La réponse dépasse la taille annoncée en UDP. Le serveur répond par un message tronqué, et le client repose la même question sur une connexion TCP.
actors: [client, serveur]
steps:
  - "client -> serveur: UDP : TXT gros.example.test ?, EDNS 1232"
  - "serveur --> client: UDP : 46 octets, drapeau tc, réponse vide"
  - "client => serveur: TCP 53 : poignée de main puis même question"
  - "serveur --> client: TCP : réponse complète, 1538 octets"
```

La limite de 512 octets vient de la RFC 1035, qui fixait la taille des messages UDP pour
que tout hôte puisse les recevoir. Au-delà, le serveur coupe et pose le bit TC, pour
« truncated ». Cette limite est devenue trop étroite avec IPv6, les longues listes de
serveurs et surtout DNSSEC, dont les clés et signatures alourdissent chaque réponse.

EDNS, « Extension Mechanisms for DNS », décrit par la RFC 6891, ajoute à la question une
pseudo-section OPT. Le client y annonce la plus grande réponse UDP qu'il accepte, et le
serveur répond dans la limite de cette taille et de la sienne. Annoncer trop grand a un
coût. Une réponse UDP de 4000 octets est fragmentée par IP, et les fragments se perdent
souvent : beaucoup de pare-feu les jettent, et un fragment perdu fait perdre tout le
message, sans que personne le signale. Le client attend alors sans rien recevoir.

La valeur 1232 est un compromis. IPv6 garantit qu'un paquet de 1280 octets passe partout ;
moins 40 octets d'en-tête IPv6 et 8 d'en-tête UDP, il reste 1232 octets. Le « DNS Flag
Day » de 2020 l'a retenue, et NSD comme Unbound l'utilisent par défaut, comme le montre le
banc : même quand `dig` annonce 4096, NSD tronque au-delà de 1232. La RFC 9715, publiée en
2025, recommande désormais au plus 1400 octets, avec des valeurs plus petites permises :
le principe est le même, éviter toute fragmentation.

TCP est donc un chemin normal, pas un secours exotique. La RFC 7766 rend son support
obligatoire pour toute implémentation, et la RFC 9210, une bonne pratique courante, demande
aux opérateurs de servir TCP aussi bien que UDP. TCP sert aussi aux transferts de zone, et
aux variantes chiffrées DoT et DoH. Une règle de pare-feu ou de groupe de sécurité qui
n'ouvre que UDP 53 fonctionne pour les petites réponses et casse au premier gros
enregistrement, ce qui en fait une panne intermittente difficile à relier à sa cause.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre, puis ajoute le gros enregistrement à
la zone et fais-la relire par NSD.

```bash
python3 -c "print('gros IN TXT ' + ' '.join(['\"' + 'x' * 240 + '\"'] * 6))" | sudo tee -a /run/banc-dns/example.zone > /dev/null
sudo sh -c 'kill -HUP "$(cat /run/banc-dns/auth/nsd.pid)"'
```

- `python3 -c` : `-c` exécute le programme donné en argument ; il écrit une ligne de zone
  avec six chaînes de 240 caractères.
- `tee -a` : `-a` ajoute la ligne à la fin du fichier de zone.
- `sh -c` : `-c` lance la commande entière, lecture du fichier de PID comprise, avec les
  droits root.
- `kill -HUP` : `-HUP` demande à NSD de relire ses zones.

Pose la question en UDP en interdisant à `dig` de passer en TCP. Prédis la taille reçue.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.3 gros.example.test TXT +norecurse +ignore
```

- `@10.7.0.3` : interroge directement le serveur de la zone.
- `+norecurse` : ne demande pas de récursion.
- `+ignore` : garde la réponse tronquée au lieu de réessayer en TCP.

```console
;; flags: qr aa tc; QUERY: 1, ANSWER: 0, AUTHORITY: 0, ADDITIONAL: 1
[…]
; EDNS: version: 0, flags:; udp: 1232
[…]
;; SERVER: 10.7.0.3#53(10.7.0.3) (UDP)
;; MSG SIZE  rcvd: 46
```

Recommence sans `+ignore`.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.3 gros.example.test TXT +norecurse
```

```console
;; Truncated, retrying in TCP mode.
[…]
;; flags: qr aa; QUERY: 1, ANSWER: 1, AUTHORITY: 1, ADDITIONAL: 2
[…]
;; SERVER: 10.7.0.3#53(10.7.0.3) (TCP)
;; MSG SIZE  rcvd: 1538
```

Annonce maintenant une grande taille, puis aucune extension EDNS.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.3 gros.example.test TXT +norecurse +bufsize=4096 +ignore
sudo ip netns exec ch07-cli dig @10.7.0.3 gros.example.test TXT +norecurse +noedns +ignore
```

- `+bufsize=4096` : annonce 4096 octets dans la pseudo-section OPT.
- `+noedns` : n'envoie pas de pseudo-section OPT, donc la limite historique de 512 octets
  s'applique.

```console
;; flags: qr aa tc; QUERY: 1, ANSWER: 0, AUTHORITY: 0, ADDITIONAL: 1
; EDNS: version: 0, flags:; udp: 1232
;; MSG SIZE  rcvd: 46
;; flags: qr aa tc; QUERY: 1, ANSWER: 0, AUTHORITY: 0, ADDITIONAL: 0
;; MSG SIZE  rcvd: 35
```

Même avec 4096 annoncés, NSD répond tronqué : il plafonne à sa propre taille, 1232. Une
petite réponse passe aussi en TCP si on le demande.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.3 www.example.test +norecurse +tcp
```

- `+tcp` : pose la question directement en TCP.

```console
;; SERVER: 10.7.0.3#53(10.7.0.3) (TCP)
;; MSG SIZE  rcvd: 95
```

## Idée reçue

« Le DNS, c'est UDP 53 ; TCP ne sert qu'aux transferts de zone. » Tout serveur doit
accepter TCP, et tout client doit savoir y basculer quand il reçoit TC. Fermer TCP 53 ne
se voit pas dans les tests simples, puis casse les réponses DNSSEC et les grosses listes
d'adresses. Il faut ouvrir les deux protocoles vers les résolveurs et les autoritaires.

## Relances probables

- **Pourquoi ne pas annoncer 4096 octets et éviter TCP ?** Une telle réponse est fragmentée
  par IP, et les fragments sont souvent filtrés : le client attend sans rien recevoir, ce
  qui est pire qu'un passage en TCP. Voir [[cou-fragmentation]].
- **Comment repérer un pare-feu qui bloque TCP 53 ?** `dig +tcp` vers le serveur échoue
  alors que la même question en UDP passe ; une grosse réponse finit en délai dépassé.
- **Quel lien avec la MTU ?** 1232 vient de la MTU minimale d'IPv6, 1280 octets : voir
  [[cou-mtu-mss]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-4.2.1 — RFC 1035, section 4.2.1 « UDP usage » : messages UDP limités à 512 octets ; au-delà, troncature et bit TC.
- #link https://www.rfc-editor.org/rfc/rfc6891.html#section-6.2.5 — RFC 6891, section 6.2.5 « Payload Size Selection » : la taille de charge UDP annoncée par EDNS et les risques de fragmentation.
- #link https://www.rfc-editor.org/rfc/rfc7766.html#section-5 — RFC 7766, section 5 : toute implémentation DNS généraliste doit supporter UDP et TCP.
- #link https://www.rfc-editor.org/rfc/rfc9210.html#section-3 — RFC 9210, BCP 235, section 3 : les serveurs doivent servir TCP comme UDP, et les clients doivent pouvoir questionner en TCP.
- #link https://www.rfc-editor.org/rfc/rfc9715.html#section-3 — RFC 9715, section 3 : taille de charge DNS/UDP recommandée de 1400 octets au plus ; son annexe A rappelle l'origine de 1232, la MTU IPv6 de 1280 moins 48 octets d'en-têtes.
- #link https://nsd.docs.nlnetlabs.nl/en/latest/manpages/nsd.conf.html — nsd.conf(5), `ipv4-edns-size` : taille EDNS préférée, 1232 par défaut.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound.conf.html#unbound-conf-edns-buffer-size — unbound.conf(5), `edns-buffer-size` : 1232 par défaut, recommandation du DNS Flag Day 2020.
