---
id: tcp-vs-udp
titre: "TCP ou UDP : que garantit chacun, et qui choisit UDP ?"
niveau: 1
tags: [tcp, udp, transport]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury vérifie que tu sais ce que TCP apporte vraiment, au lieu de répéter « TCP est
fiable, UDP est rapide ». Il attend aussi la raison pour laquelle des protocoles modernes,
QUIC ou WireGuard, choisissent UDP. Dire qu'UDP « perd des paquets » alors que c'est le
réseau qui les perd est la réponse qui l'inquiète.

## Réponse en 30 secondes

TCP offre à l'application un flux d'octets fiable et ordonné entre deux points : il établit
une connexion, numérote chaque octet, retransmet ce qui n'a pas été acquitté, remet les
octets dans l'ordre, et règle son débit selon la place chez le récepteur et l'état du réseau.
UDP ajoute presque rien à IP : des ports et une somme de contrôle, sans connexion, sans
retransmission ni ordre. On choisit UDP quand une retransmission arriverait trop tard, comme
pour la voix, quand l'échange tient en un aller-retour, comme une requête DNS, ou quand on
veut construire sa propre fiabilité au-dessus, comme QUIC ou un tunnel WireGuard.

## Comprendre

Prends deux échanges que tu fais chaque jour. Une requête DNS envoie une question de quelques
dizaines d'octets et attend une réponse : si rien ne revient, le client repose la question.
Un `git clone` transfère des centaines de mégaoctets qui doivent arriver tous, et dans
l'ordre. Le premier tient en un datagramme et tolère une perte, le second a besoin d'un flux
fiable. C'est exactement la ligne de partage entre UDP et TCP.

```diagram
type: blocks
caption: TCP fournit un flux fiable et ordonné ; UDP ne fournit que des ports et une somme de contrôle, et laisse le reste à l'application.
nodes:
  - {id: http, label: HTTP/1.1 et HTTP/2, sub: "SSH, bases de données", at: [1, 1]}
  - {id: dns, label: DNS, sub: "une question, une réponse", at: [2, 1]}
  - {id: quic, label: QUIC et HTTP/3, sub: "fiabilité refaite au-dessus", at: [3, 1]}
  - {id: wg, label: WireGuard, sub: "tunnel chiffré", at: [4, 1]}
  - {id: tcp, label: TCP, sub: "ordre, retransmission, débit", at: [1, 2], style: accent}
  - {id: udp, label: UDP, sub: "ports, longueur, somme de contrôle", at: [2, 2], w: 3}
  - {id: ip, label: IP, sub: "remise au mieux, sans garantie", at: [1, 3], w: 4, style: muted}
edges:
  - http -> tcp
  - dns -> udp
  - quic -> udp
  - wg -> udp
  - tcp -> ip
  - udp -> ip
```

Le point de départ est IP, qui livre « au mieux » : un paquet peut être perdu, dupliqué ou
arriver après le suivant. TCP, décrit aujourd'hui par la RFC 9293, construit au-dessus un
flux d'octets. Chaque octet reçoit un numéro de séquence, le récepteur acquitte le numéro du
prochain octet attendu, et l'émetteur retransmet ce qui n'est pas acquitté à temps : de là
viennent la fiabilité et l'ordre. Le récepteur annonce aussi une fenêtre, la place libre dans
son tampon, ce qui empêche l'émetteur de le noyer : c'est le contrôle de flux. Enfin,
l'algorithme de congestion réduit le débit quand le réseau perd des paquets. Tout cela a un
coût : un aller-retour pour ouvrir la connexion, et un blocage de tout le flux quand un seul
segment manque, parce que les octets suivants attendent le trou.

UDP, défini par la RFC 768 en trois pages, ajoute à IP un en-tête de huit octets : port
source, port destination, longueur et somme de contrôle. La RFC précise que la remise et la
protection contre les doublons ne sont pas garanties. UDP ne crée pas de pertes, il ne les
répare simplement pas, donc l'application voit le réseau tel qu'il est.

Ce dépouillement est précisément ce qui intéresse trois familles d'usages. La voix et la
vidéo en direct préfèrent perdre un fragment de son plutôt que l'attendre, parce qu'il
arriverait après le moment où il fallait le jouer. Le DNS fait tenir la plupart des échanges
en un datagramme de chaque côté, sans le coût d'une ouverture de connexion ; il bascule sur
TCP quand la réponse est trop grosse. Enfin, QUIC et WireGuard veulent maîtriser eux-mêmes
la fiabilité, le chiffrement ou le multiplexage. Ils prennent UDP comme simple enveloppe qui
traverse les pare-feux et les NAT, et refont au-dessus ce dont ils ont besoin.

## Idée reçue

« UDP est plus rapide que TCP. » Sur un lien sans perte, les deux transportent les données à
la même vitesse, parce que c'est le lien qui fixe le débit. UDP évite seulement l'ouverture
de connexion et l'attente des retransmissions. Une application qui envoie en UDP sans
contrôle de congestion peut même saturer un lien et perdre davantage qu'une connexion TCP.

## Relances probables

**Que se passe-t-il si un datagramme UDP est perdu ?** Rien côté transport : ni l'émetteur
ni le récepteur n'en sont informés. C'est l'application qui détecte l'absence de réponse et
réessaie, comme le fait un client DNS après son délai d'attente.

**Pourquoi QUIC n'est-il pas simplement un nouveau protocole au-dessus d'IP ?** Les pare-feux
et les NAT déployés ne laissent passer en pratique que TCP et UDP. Un nouveau numéro de
protocole IP serait bloqué presque partout, alors qu'UDP sur le port 443 passe. La question
[[tcp-quic]] détaille ce que QUIC refait au-dessus.

**Que veut dire « orienté flux » pour TCP ?** TCP ne conserve pas les frontières des
écritures : deux `send()` de 100 octets peuvent arriver en un seul `recv()` de 200. UDP
conserve les frontières, un datagramme envoyé est reçu entier ou pas du tout.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-2.2 — RFC 9293, section 2.2 « Key TCP Concepts » : TCP fournit un flux d'octets fiable et ordonné, avec contrôle de flux et de congestion.
- #link https://www.rfc-editor.org/rfc/rfc9293.html#section-3.8.6 — RFC 9293, section 3.8.6 « Managing the Window » : la fenêtre annoncée par le récepteur.
- #link https://www.rfc-editor.org/rfc/rfc768.html — RFC 768, User Datagram Protocol : l'en-tête de huit octets (ports, longueur, somme de contrôle) et la remise non garantie.
- #link https://www.rfc-editor.org/rfc/rfc1035.html#section-4.2.1 — RFC 1035, section 4.2.1 « UDP usage » : le DNS transporté en UDP, avec la limite historique de 512 octets.
- #link https://www.wireguard.com/protocol/ — WireGuard, « Protocol & Cryptography » : tous les paquets WireGuard sont envoyés en UDP.
- #link https://www.rfc-editor.org/rfc/rfc9000.html#section-1 — RFC 9000, section 1 « Overview » : QUIC, un transport sécurisé et multiplexé construit sur UDP.
