---
id: nat-traversee
titre: "Comment deux pairs placés chacun derrière un NAT arrivent-ils à se joindre ?"
niveau: 4
tags: [nat, stun, turn, udp]
verifie: docs
---

## Ce que l'intervieweur cherche

Le jury teste ta compréhension du comportement d'un NAT au-delà de « il traduit ». Il
attend la perforation UDP, le rôle d'un serveur tiers pour découvrir l'adresse publique, et
le relais quand rien d'autre ne marche. Il écoute surtout si tu sais pourquoi certains NAT
rendent la connexion directe impossible.

## Réponse en 30 secondes

Aucun des deux pairs ne peut recevoir une connexion entrante, puisque son NAT jette ce qui
ne répond à aucune sortie. La technique consiste à faire sortir les deux en même temps. Un
serveur STUN, sur Internet, dit à chaque pair sous quelle adresse et quel port public son
NAT le présente. Les pairs échangent ces adresses par un serveur de rendez-vous, puis
s'envoient des paquets UDP simultanément : la sortie de chacun ouvre dans son propre NAT
l'entrée attendue par l'autre. C'est la perforation UDP. Elle marche si le NAT garde la
même traduction quelle que soit la destination. Sinon, on passe par un relais TURN, qui
coûte de la bande passante. ICE orchestre ces essais, et un keepalive garde les traductions
ouvertes.

## Comprendre

Prends deux pairs, A derrière le NAT 198.51.100.7 et B derrière le NAT 203.0.113.5. Chacun
peut ouvrir une connexion vers Internet, aucun ne peut en recevoir. Le NAT de B jette un
paquet de A tant que B n'a rien envoyé vers A, parce qu'il ne trouve pas d'entrée de
traduction pour ce paquet. Le problème n'est donc pas l'adressage mais l'ordre des envois.

```diagram
type: sequence
caption: Chaque pair apprend son adresse publique auprès de STUN, puis les deux envoient en même temps ; la sortie de chacun ouvre dans son NAT le passage de l'autre.
actors: [A, NAT A, STUN, NAT B, B]
steps:
  - "A -> STUN: requête de liaison, via NAT A"
  - "STUN --> A: tu es 198.51.100.7:40000"
  - "B -> STUN: requête de liaison, via NAT B"
  - "STUN --> B: tu es 203.0.113.5:51000"
  - "== échange des adresses par un rendez-vous =="
  - "A -> NAT B: UDP vers 203.0.113.5:51000"
  - "note NAT B: jeté si B n'a pas encore envoyé"
  - "B -> NAT A: UDP vers 198.51.100.7:40000"
  - "note NAT A: A a déjà envoyé vers B : accepté"
  - "A => B: le chemin direct est ouvert"
```

STUN, Session Traversal Utilities for NAT, est un protocole simple. Le pair envoie une
requête à un serveur public, qui lui renvoie l'adresse et le port d'où la requête semblait
venir, dans l'attribut XOR-MAPPED-ADDRESS. Le pair apprend ainsi la traduction que son NAT
lui a attribuée. STUN n'est pas une solution à lui seul : c'est un outil de découverte et
de maintien des traductions.

La perforation repose sur une propriété précise du NAT, définie par la RFC 4787 : le
comportement de traduction. Un NAT à traduction indépendante de la destination,
« Endpoint-Independent Mapping », réutilise le même port public pour tous les envois d'un
même port privé, quelle que soit la destination. L'adresse apprise auprès de STUN reste
alors valable pour joindre B. Un NAT à traduction dépendante de l'adresse et du port
attribue un port neuf à chaque destination : l'adresse annoncée par STUN ne sert plus à
rien vers B. La RFC 4787 exige donc la traduction indépendante de la destination.

Le filtrage est l'autre moitié. Un NAT à filtrage indépendant accepte tout paquet entrant
vers un port déjà traduit. Les filtrages dépendants de l'adresse, ou de l'adresse et du
port, n'acceptent que ce qui vient d'une destination déjà contactée. C'est pour satisfaire
ces filtrages que les deux pairs envoient simultanément : chacun « contacte » l'autre, ce
qui ouvre son propre filtre.

Quand la perforation échoue, TURN, Traversal Using Relays around NAT, prend le relais. Le
pair réserve une adresse sur un serveur relais public, et tout le trafic passe par lui. La
connexion fonctionne toujours, mais chaque octet traverse le relais, ce qui coûte de la
latence et de la bande passante à celui qui l'opère.

ICE, Interactive Connectivity Establishment, assemble le tout. Chaque pair collecte ses
candidats : adresses locales, adresse découverte par STUN, adresse de relais TURN. Les deux
pairs testent les paires de candidats et retiennent la meilleure qui fonctionne, le relais
en dernier. Enfin, les traductions UDP expirent : la RFC 4787 impose
au moins deux minutes et recommande cinq. Un pair envoie donc un paquet périodique pour les
garder ouvertes, comme le `PersistentKeepalive` de 25 secondes de WireGuard dans la chaîne
« Un paquet dans un tunnel WireGuard ».

## Idée reçue

« Un serveur STUN fait passer le trafic. » STUN ne transporte jamais les données de
l'application. Il répond à une question, « sous quelle adresse me vois-tu ? », puis sort du
chemin. Le serveur qui transporte le trafic quand le direct échoue s'appelle TURN, et c'est
lui qui coûte cher.

## Relances probables

- **La perforation existe-t-elle en TCP ?** Oui, la RFC 5128 la décrit en section 3.4,
  sur les mêmes NAT à traduction indépendante. Chaque pair doit lancer une connexion vers
  l'autre depuis le port déjà traduit, ce qui demande plus de coordination qu'en UDP, où un
  simple envoi suffit.
- **Que se passe-t-il derrière un NAT de fournisseur, en plus du NAT de la box ?** Deux NAT
  en série doivent tous deux avoir une traduction indépendante de la destination. Il suffit
  qu'un des deux attribue un port par destination pour que seul TURN marche.
- **Comment garder une traduction ouverte sans gaspiller ?** Un keepalive plus court que
  le délai du NAT le plus strict. La RFC 4787 garantit deux minutes au moins, d'où des
  intervalles de quelques dizaines de secondes en pratique.

## Ce qui distingue une réponse senior

Un senior chiffre le coût du relais. Une part des sessions finit toujours sur TURN, et
c'est elle qui dimensionne l'infrastructure : chaque octet relayé entre puis ressort du
serveur, donc sa bande passante compte deux fois. Il sait aussi qu'un seul NAT à
traduction dépendante de la destination sur le chemin, chez le client ou chez son
fournisseur, suffit à envoyer la session sur le relais.

## Sources

- #link https://www.rfc-editor.org/rfc/rfc4787.html#section-4.1 — RFC 4787, section 4.1 : traductions indépendante de la destination, dépendante de l'adresse, dépendante de l'adresse et du port ; REQ-1, un NAT doit avoir une traduction indépendante de la destination.
- #link https://www.rfc-editor.org/rfc/rfc4787.html#section-4.3 — RFC 4787, section 4.3 « Mapping Refresh » : REQ-5, un délai de traduction UDP d'au moins deux minutes, cinq ou plus recommandées.
- #link https://www.rfc-editor.org/rfc/rfc4787.html#section-5 — RFC 4787, section 5 « Filtering Behavior » : filtrages indépendant, dépendant de l'adresse, dépendant de l'adresse et du port.
- #link https://www.rfc-editor.org/rfc/rfc5128.html#section-3.3 — RFC 5128, section 3.3 « UDP Hole Punching » : la perforation repose sur les NAT à traduction indépendante et les envois croisés des deux pairs ; la section 3.4 décrit la variante TCP.
- #link https://www.rfc-editor.org/rfc/rfc8489.html#section-14.2 — RFC 8489 (STUN), attribut XOR-MAPPED-ADDRESS : l'adresse et le port vus par le serveur ; STUN sert aussi de keepalive et n'est pas une solution complète.
- #link https://www.rfc-editor.org/rfc/rfc8656.html — RFC 8656 (TURN) : un relais public par lequel passe le trafic quand la communication directe est impossible.
- #link https://www.rfc-editor.org/rfc/rfc8445.html — RFC 8445 (ICE) : collecte de candidats et tests de connectivité, à l'aide de STUN et TURN.
