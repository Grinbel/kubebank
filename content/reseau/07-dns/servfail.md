---
id: dns-servfail
titre: "NXDOMAIN, SERVFAIL, délai dépassé : trois pannes DNS, trois causes. Comment les distingues-tu ?"
niveau: 3
tags: [dns, depannage, servfail, nxdomain]
verifie: labo
---

## Ce que l'intervieweur cherche

Le jury veut une démarche de diagnostic, pas une liste de codes. Il attend que tu dises qui
produit chaque symptôme, où regarder ensuite, et que l'application, elle, ne voit souvent
qu'un « nom introuvable » dans les trois cas. La réponse qui inquiète : « SERVFAIL, c'est
que le nom n'existe pas ».

## Réponse en 30 secondes

NXDOMAIN est une réponse : un serveur qui fait autorité affirme que le nom n'existe pas.
Je vérifie l'orthographe, la liste `search` et la zone. SERVFAIL est un échec du récursif :
il n'a pas pu obtenir de réponse valable, parce que les autoritaires sont injoignables,
refusent la zone, ou parce que la validation DNSSEC a échoué. J'interroge alors moi-même
les autoritaires avec `dig +trace` ou `@serveur +norecurse`. Un délai dépassé signifie que
personne n'a répondu au client : récursif arrêté, route absente, pare-feu qui jette le
port 53. Je teste alors la joignabilité du récursif, en UDP et en TCP.

## Comprendre

Sur le banc du chapitre, on provoque les trois pannes l'une après l'autre. Le nom
`nexiste.example.test` reçoit NXDOMAIN en quelques millisecondes. Quand le serveur de
`example.test` ne sert plus la zone, le récursif répond SERVFAIL. Quand un pare-feu jette
l'UDP 53 devant le récursif, `dig` attend trois fois cinq secondes et abandonne. Pour
`getent`, donc pour une application, les trois finissent pareil : code de sortie 2,
« clé introuvable ».

```diagram
type: blocks
caption: Chaque symptôme désigne un tronçon. NXDOMAIN vient du bout de la chaîne, SERVFAIL du récursif qui n'a pas pu conclure, le délai dépassé d'un tronçon où rien ne revient.
nodes:
  - {id: cli, label: client, sub: "dig, getent", at: [1, 1], style: ext}
  - {id: rec, label: "récursif", sub: "10.7.0.53", at: [2, 1], style: accent}
  - {id: auth, label: "autoritaire", sub: "example.test", at: [3, 1]}
  - {id: t, label: "délai dépassé", sub: "rien ne revient au client", at: [1, 2], style: muted}
  - {id: s, label: SERVFAIL, sub: "le récursif n'a pas pu conclure", at: [2, 2], style: muted}
  - {id: n, label: NXDOMAIN, sub: "l'autoritaire dit : n'existe pas", at: [3, 2], style: muted}
edges:
  - cli -> rec
  - rec -> auth
  - t -- cli
  - s -- rec
  - n -- auth
```

NXDOMAIN est la seule des trois qui soit une information sur le nom. Elle vient de la zone,
porte son SOA dans la section d'autorité, et se met en cache pour la durée négative. Les
causes habituelles sont un nom mal écrit, un enregistrement pas encore créé, ou un nom
court complété par un mauvais domaine de la liste `search`.

SERVFAIL, « server failure », est le récursif qui avoue son échec. Il a essayé et n'a rien
obtenu de fiable. Trois causes dominent. Un serveur désigné par la délégation ne sert pas
la zone et répond REFUSED : c'est une délégation boiteuse, le cas provoqué sur le banc. Les
autoritaires sont tous injoignables : sur le banc, avec le NSD de `example.test` arrêté,
Unbound s'est tu pendant une trentaine de secondes, en réessayant de son côté, puis a
répondu SERVFAIL en 0 ms aux questions suivantes. Son option `discard-timeout`, de
1,9 seconde par défaut, explique le silence du début : passé ce délai, il laisse tomber la
réponse au client mais continue à chercher. Enfin, une signature DNSSEC invalide donne
SERVFAIL sur un résolveur qui valide : voir [[dns-dnssec]].

Le délai dépassé ne dit rien du nom. Aucune réponse n'est revenue : le récursif est arrêté,
une route manque, un pare-feu jette les paquets ou le récursif est saturé. Côté client, la
glibc attend `timeout` secondes, 5 par défaut, par essai et par serveur. Un message immédiat
« connection refused » de `dig`, provoqué par un ICMP « port injoignable », indique au
contraire qu'un hôte répond mais que rien n'écoute sur le port 53.

Ce qui rend le diagnostic difficile, c'est que les applications écrasent ces nuances. Sur
le banc, `ping` affiche « Name or service not known » aussi bien pour le nom inexistant que
pour le récursif injoignable derrière son pare-feu. Il faut donc toujours remonter au
récursif avec `dig`, puis aux autoritaires.

## Vérifie-le toi-même

Monte le banc décrit dans l'introduction du chapitre. Commence par le nom inexistant.

```bash
sudo ip netns exec ch07-cli dig nexiste.example.test
sudo ip netns exec ch07-cli getent ahosts nexiste.example.test; echo "rc=$?"
```

- `ip netns exec ch07-cli` : exécute dans le netns du client.
- `getent ahosts` : résout comme une application ; `$?` affiche son code de sortie.

```console
;; ->>HEADER<<- opcode: QUERY, status: NXDOMAIN, id: 16069
[…]
rc=2
```

Rends la délégation boiteuse : arrête le NSD de `example.test`, retire la zone de sa
configuration, et relance-le.

```bash
sudo kill "$(cat /run/banc-dns/auth/nsd.pid)"
sudo python3 -c "p='/run/banc-dns/auth/nsd.conf'; s=open(p).read(); s=s.replace('zone:\n  name: \"example.test.\"\n  zonefile: \"example.zone\"\n',''); open(p,'w').write(s)"
sudo ip netns exec ch07-auth nsd -c /run/banc-dns/auth/nsd.conf
```

- `python3 -c` : `-c` exécute le petit programme donné, qui retire le bloc de la zone.
- `nsd -c` : `-c` désigne le fichier de configuration à lire.

Prédis ce que répond le serveur, puis le récursif.

```bash
sudo ip netns exec ch07-cli dig @10.7.0.3 www.example.test +norecurse
sudo ip netns exec ch07-cli dig www.example.test
```

- `@10.7.0.3` : interroge directement le serveur désigné par la délégation.
- `+norecurse` : sans demander de récursion.

```console
;; ->>HEADER<<- opcode: QUERY, status: REFUSED, id: 33826
;; flags: qr; QUERY: 1, ANSWER: 0, AUTHORITY: 0, ADDITIONAL: 1
[…]
;; ->>HEADER<<- opcode: QUERY, status: SERVFAIL, id: 37047
[…]
;; Query time: 0 msec
```

Le serveur refuse, sans drapeau `aa` : il ne fait pas autorité. Le récursif traduit ce refus
en SERVFAIL. Relance `sudo ./banc-dns.sh`, puis bloque l'UDP 53 à l'entrée du récursif avec
nftables.

```bash
sudo ip netns exec ch07-rec nft add table inet filtre
sudo ip netns exec ch07-rec nft add chain inet filtre entree '{ type filter hook input priority 0; }'
sudo ip netns exec ch07-rec nft add rule inet filtre entree udp dport 53 drop
sudo ip netns exec ch07-cli dig www.example.test
sudo ip netns exec ch07-cli getent ahosts www.example.test; echo "rc=$?"
```

- `nft add table inet filtre` : crée une table pour IPv4 et IPv6.
- `type filter hook input priority 0` : la chaîne voit les paquets destinés au netns.
- `udp dport 53 drop` : jette sans réponse tout paquet UDP vers le port 53.

```console
;; communications error to 10.7.0.53#53: timed out
;; communications error to 10.7.0.53#53: timed out
;; communications error to 10.7.0.53#53: timed out

; <<>> DiG 9.18.39-0ubuntu0.24.04.9-Ubuntu <<>> www.example.test
;; global options: +cmd
;; no servers could be reached
rc=2
```

Le même code 2 que pour le nom inexistant : l'application ne fait pas la différence.
Retire la règle.

```bash
sudo ip netns exec ch07-rec nft delete table inet filtre
```

## Idée reçue

« SERVFAIL veut dire que le domaine n'existe pas. » Un nom inexistant donne NXDOMAIN, une
réponse sûre et mise en cache. SERVFAIL dit que le récursif n'a pas pu conclure : le nom
existe peut-être très bien, mais ses serveurs sont injoignables, mal configurés ou mal
signés. Chercher une faute de frappe devant un SERVFAIL fait perdre du temps ; il faut
interroger les autoritaires.

## Relances probables

- **Comment savoir si un SERVFAIL vient de DNSSEC ?** Repose la question avec `+cd`, qui
  demande au récursif de ne pas valider : si la réponse arrive, la validation est en cause.
- **Le récursif répond SERVFAIL tout de suite, même après réparation : pourquoi ?** Il garde
  en mémoire l'état des serveurs injoignables et certains échecs ; on vide son cache, ou on
  attend.
- **Délai dépassé seulement sur les grosses réponses ?** Le TCP 53 ou les fragments sont
  filtrés : voir [[dns-udp-tcp]].

## Sources

- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-4.1.1 — RFC 1035, section 4.1.1 : les codes de réponse, dont SERVFAIL (2), NXDOMAIN (3) et REFUSED (5).
- #link https://www.rfc-editor.org/rfc/rfc9499.html#section-7 — RFC 9499, section 7 : la délégation boiteuse, un serveur désigné par les NS qui ne sert pas la zone.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound.conf.html#unbound-conf-discard-timeout — unbound.conf(5), `discard-timeout` : 1900 ms par défaut ; passé ce délai, la réponse au client UDP est abandonnée tandis que la recherche continue.
- #link https://unbound.docs.nlnetlabs.nl/en/latest/manpages/unbound.conf.html#unbound-conf-infra-host-ttl — unbound.conf(5), `infra-host-ttl` : Unbound garde par serveur les temps de réponse et l'état boiteux, 900 secondes par défaut.
- #link https://man7.org/linux/man-pages/man5/resolv.conf.5.html — resolv.conf(5) : `timeout`, 5 secondes par défaut, et `attempts`, 2 par défaut.
- #link https://man7.org/linux/man-pages/man1/getent.1.html — getent(1) : le code de sortie 2 signale une clé introuvable dans la base.
- #link https://www.rfc-editor.org/rfc/rfc4035.html#section-3.2.2 — RFC 4035, section 3.2.2 : le bit CD demande au résolveur de ne pas valider.
